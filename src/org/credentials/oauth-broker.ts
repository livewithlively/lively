// per-member OAuth 브로커(#746 T2) — 호스팅형 remote MCP(Notion·Slack·Google 등 정적 bearer 불가, OAuth 필수)를
//  게이트웨이 프록시로 붙이기 위한 per-user OAuth 자격 관리. T1(정적토큰)의 vault 해소 체인을 OAuth 로 확장한다.
//
//  헤드리스 게이트웨이 특성상 동의(consent)는 out-of-band 2단계:
//   ① 멤버가 웹('내 자격'의 커넥트)에서 서버 X 연결 개시 → 게이트웨이가 PKCE + 서명된 state(멤버·서버·만료 포함) 로
//      authorization URL 생성 → 웹이 그 URL 을 멤버 브라우저로 오픈 → 인가.
//   ② 인가 서버가 게이트웨이 콜백으로 code+state 리다이렉트 → 게이트웨이가 state 검증(HMAC·만료) 후 code→token 교환 →
//      해당 멤버 vault 에 토큰 저장. 이후 호출 시 resolveMemberSecret 이 그 토큰을 준다(T1 과 동일 슬롯).
//
//  이 파일(T2 코어): 리뷰-독립·신규파일. 순수 프리미티브(PKCE·서명 state·토큰 코덱) + vault 백엔드 OAuthClientProvider.
//  다음(배선): SDK auth() 오케스트레이션 래퍼 + 콜백 라우트 + connectUpstream 의 authProvider 주입 + 관리 커넥트 capability.
import crypto from "node:crypto";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthTokens, OAuthClientMetadata, OAuthClientInformationMixed } from "@modelcontextprotocol/sdk/shared/auth.js";
import { getMemberSecret, setMemberSecret, deleteMemberSecret, memberOwner, GATEWAY_OWNER, CLIENT_SCOPE, PKCE_SCOPE } from "./member-secret-store.js";
import { getMcpServer, getRuntimeConfig, getOrgProfile } from "../store.js";
import { presetOAuthScope } from "../delivery/mcp-server-presets.js";
import { optionalAppGate } from "../../apps/optional-package-gate.js";
import { isConnectAccount } from "./connect-account.js";
import { makeSsrfFetch } from "../../net/mcp-ssrf-fetch.js";
import { withTx, type Db } from "../../db/client.js";
import { logger } from "../../log.js";
import { currentTenant, withTenant, type TenantContext } from "../tenant-context.js";
import { registryModeActive, managedMode } from "../tenancy/state.js";
import { lookupWorkspace } from "../tenancy/registry.js";
import { isSlackOAuthKind, buildSlackAuthorizeUrl, exchangeSlackCode, slackInstallToSlots, parseSlackAccessResponse, relayStartUrl, SLACK_BOT_KIND, type SlackInstall } from "./slack-oauth.js";
import { isNotionPublicServer, buildNotionAuthorizeUrl, exchangeNotionCode, parseNotionTokenResponse, refreshNotionToken, notionInstallToSlot, NOTION_PUBLIC_KIND, NOTION_PUBLIC_SERVER, type NotionInstall } from "./notion-oauth.js";
import {
  isGithubAppServer, buildGithubAuthorizeUrl, githubInstallUrl, exchangeGithubCode,
  parseGithubTokenResponse,
  GITHUB_APP_KIND, GITHUB_APP_KEY_SCOPE, GITHUB_APP_SERVER, GITHUB_INSTALL_KIND, type GithubUserTokens,
} from "./github-app.js";
import { resolveGoogleOAuthClient, googleVaultReader } from "./google-token-source.js";
import { isLinearAppServer, buildLinearAuthorizeUrl, exchangeLinearCode, parseLinearTokenResponse, LINEAR_APP_KIND, LINEAR_APP_SERVER } from "./linear-oauth.js";
import { isGoogleServer, buildGoogleAuthorizeUrl, exchangeGoogleCode, parseGoogleTokenResponse, refreshGoogleToken, mergeGoogleTokens, googleInstallToSlot, googleInstallFromBlob, googleTokenExpired, googleScopeString, GOOGLE_KIND, GOOGLE_SERVER, GOOGLE_DEFAULT_SERVICES, type GoogleInstall, type GoogleService } from "./google-oauth.js";
import {
  isMicrosoftServer, buildMicrosoftAuthorizeUrl, buildMicrosoftAdminConsentUrl, exchangeMicrosoftCode, parseMicrosoftTokenResponse,
  mergeMicrosoftTokens, microsoftInstallToSlot, microsoftInstallFromSlot, resolveMicrosoftOAuthClient, relayAdminConsentUrl,
  classifyMicrosoftAuthError, microsoftAuthErrorText, MICROSOFT_KIND, MICROSOFT_SERVER, type MicrosoftInstall,
} from "./microsoft-oauth.js";
import {
  buildFileAppAuthorizeUrl, exchangeFileAppCode, FILE_APPS, fileAppByServer, fileAppEmail, fileAppRelay, fileAppSlot, parseFileAppTokens, resolveFileAppClient,
  type FileAppId, type FileAppInstall, type FileAppOAuth,
} from "./file-app-oauth.js";

const STATE_KEY_ENV = "CONNECTOR_SECRET_KEY"; // 상태 서명키는 봉투암호화 키와 같은 마스터에서 도메인 분리 파생(신규 env 불요).
const STATE_INFO = "lively-oauth-state-v1";
const B64 = "base64url" as const;

// ── 마스터키 → state HMAC 키(HKDF, 도메인 분리) — secret-box 의 masterKey 파생과 동일 규약(hex64 그대로/그 외 sha256). ──
function masterIkm(): Buffer {
  const raw = process.env[STATE_KEY_ENV]?.trim();
  if (!raw) throw new Error(`${STATE_KEY_ENV} 미설정 — OAuth state 서명 불가(커넥터 암호화도 비활성).`);
  return /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : crypto.createHash("sha256").update(raw, "utf8").digest();
}
function stateKey(): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", masterIkm(), Buffer.alloc(0), Buffer.from(STATE_INFO), 32));
}

// ── PKCE(RFC 7636, S256) — verifier=32바이트 base64url, challenge=base64url(sha256(verifier)). ──
export interface Pkce { verifier: string; challenge: string; method: "S256" }
export function generatePkce(): Pkce {
  const verifier = crypto.randomBytes(32).toString(B64); // 43자 url-safe(무패딩)
  const challenge = crypto.createHash("sha256").update(verifier).digest().toString(B64);
  return { verifier, challenge, method: "S256" };
}

// ── 서명된 state — CSRF·위변조 방지 + 콜백 라우팅용 문맥 운반(멤버·서버·토큰scope·nonce·만료). HMAC-SHA256. ──
//  포맷: base64url(payloadJSON) "." base64url(hmac). nonce 는 pkce vault 슬롯 키에도 쓰인다(콜백이 verifier 를 찾음).
// m 은 계정을 저장할 구성원이다. 에이전트를 대신해 사람이 연결할 때만 시작한 사람(by)도 서명한다.
export interface StatePayload { chooseRepos?: true; by?: string; m: string; s: string; k: string; n: string; e: number; w?: string; wid?: string } // member, serverName(콜백 조회키), tokenScopeKey, nonce, expiryEpochSec, workspace slug, tenant id
function consentInitiator(member: string, actor?: string): { by?: string } {
  return actor && actor !== member ? { by: actor } : {};
}
export function signState(p: Omit<StatePayload, "e" | "w" | "wid">, ttlSec = 600): string {
  const tenant = currentTenant();
  // 주소는 삭제 후 다시 쓸 수 있다. 요청 본문에서 받은 값으로 번호를 덮어쓸 수 없게 한다.
  const payload: StatePayload = { ...p, e: Math.floor(Date.now() / 1000) + ttlSec, w: tenant?.slug, wid: tenant?.id };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(B64);
  const mac = crypto.createHmac("sha256", stateKey()).update(body).digest().toString(B64);
  return `${body}.${mac}`;
}
export function verifyState(token: string): StatePayload {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error("state 형식 오류");
  const expected = crypto.createHmac("sha256", stateKey()).update(parts[0]).digest();
  const got = Buffer.from(parts[1], B64);
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) throw new Error("state 서명 불일치(위변조/키 불일치)");
  let payload: StatePayload;
  try { payload = JSON.parse(Buffer.from(parts[0], B64).toString("utf8")); }
  catch { throw new Error("state 페이로드 파싱 실패"); }
  if (!payload || typeof payload.m !== "string" || typeof payload.s !== "string" || typeof payload.k !== "string" || typeof payload.n !== "string" || typeof payload.e !== "number"
      || (payload.by !== undefined && (typeof payload.by !== "string" || !payload.by.trim()))
      || (payload.w !== undefined && (typeof payload.w !== "string" || !payload.w.trim()))
      || (payload.wid !== undefined && (typeof payload.wid !== "string" || !payload.wid.trim() || !payload.w))) {
    throw new Error("state 페이로드 필드 누락");
  }
  if (Math.floor(Date.now() / 1000) > payload.e) throw new Error("state 만료");
  return payload;
}

function assertConsentWorkspace(p: StatePayload, tenant: TenantContext | null): void {
  if (p.w && !p.wid) throw new Error("연결을 시작한 뒤 라이블리가 업데이트됐습니다. 연결을 처음부터 다시 시작하세요.");
  if ((p.w ?? null) !== (tenant?.slug ?? null) || (p.wid ?? null) !== (tenant?.id ?? null)) {
    throw new Error("연결을 시작한 워크스페이스와 지금 요청의 워크스페이스가 다릅니다 — 연결을 처음부터 다시 시작하세요.");
  }
}

/**
 * 계정 서버가 중계해 준 완료의 state — 연결을 시작한 워크스페이스에서만 마칠 수 있다. 콜백을 직접 받는 길의 withConsentWorkspace 와 같은 판정이다.
 *  중계로 마치는 함수(complete…Install)는 모두 verifyState 가 아니라 이것으로 읽는다(시험: oauth-consent-workspace.test).
 */
export function verifyRelayState(stateToken: string): StatePayload {
  const p = verifyState(stateToken);
  assertConsentWorkspace(p, currentTenant());
  return p;
}

// ── 토큰 코덱 — OAuthTokens 는 통째로 암호화 secret 슬롯에 저장(meta 는 평문이라 토큰 금지). 비밀 아닌 만료/scope 만 meta 로. ──
export function encodeTokenBlob(tokens: OAuthTokens): string { return JSON.stringify(tokens); }
export function decodeTokenBlob(secret: string | null | undefined): OAuthTokens | null {
  if (!secret) return null;
  try {
    const t = JSON.parse(secret);
    return t && typeof t.access_token === "string" ? (t as OAuthTokens) : null;
  } catch { return null; }
}
export function tokenMeta(tokens: OAuthTokens): Record<string, unknown> {
  const m: Record<string, unknown> = {};
  if (typeof tokens.expires_in === "number") m.expires_at = Math.floor(Date.now() / 1000) + tokens.expires_in;
  if (typeof tokens.scope === "string") m.scope = tokens.scope;
  if (typeof tokens.token_type === "string") m.token_type = tokens.token_type;
  return m;
}

// ── OAuth 클라이언트 메타데이터 — public 클라이언트 + PKCE 기본(DCR 로 client_secret 받으면 SDK 가 사용). ──
export function buildClientMetadata(opts: { redirectUrl: string; clientName?: string; scope?: string }): OAuthClientMetadata {
  return {
    redirect_uris: [opts.redirectUrl],
    client_name: opts.clientName || "Lively Gateway",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...(opts.scope ? { scope: opts.scope } : {}),
  };
}

// vault 슬롯 키 — 토큰은 서버 설정 scope_key(resolveMemberSecret 이 읽는 슬롯), 클라정보/PKCE 는 예약 scope_key 로 분리.
//  정본은 member-secret-store(금고 슬롯의 예약 키니까). 여기서 재수출해 기존 import 경로를 유지한다 — 금고만
//  읽으면 되는 모듈이 이 무거운 파일을 끌어오다 import 순환이 났었다(#1881 G3).
//  · CLIENT_SCOPE — owner=gateway(조직 공용 DCR 등록). http_proxy 갱신 경로도 여기서 client_id/secret 을 읽는다(#1654).
//  · PKCE_SCOPE — owner=member, (member,kind)당 고정 슬롯(콜백까지 임시). 고정키라 재시도 시 덮어써 고아 누적 방지;
//    finishConsent 성공/실패/거부 모두 정리(try/finally + abandonConsent). listMemberSecretsPublic 는 이 슬롯을 숨긴다.
export { CLIENT_SCOPE, PKCE_SCOPE };

export interface VaultOAuthOpts {
  memberId: string;
  serverName: string;         // org_mcp_server.name — state 에 실려 콜백이 서버(url·authKind)를 조회.
  authKind: string;           // 서버 auth_kind(=vault kind). 토큰 슬롯의 kind.
  tokenScopeKey?: string;     // 서버 auth_scope_key(토큰 슬롯의 scope_key). 기본 "".
  redirectUrl: string;        // 게이트웨이 콜백 URL(고정 — start/finish 동일해야 OAuth 가 통과).
  clientName?: string;
  scope?: string;
  state?: string;             // 콜백 단계: 검증된 state 토큰을 넘겨 동일 nonce 로 PKCE verifier 를 찾게 함.
  actor?: string;
}

// per-member vault 백엔드 OAuthClientProvider — SDK auth() 가 이 인터페이스로 토큰/클라정보/PKCE 를 읽고 쓴다.
//  헤드리스: redirectToAuthorization 은 브라우저 리다이렉트 대신 URL 을 캡처(authorizationUrl) — 웹이 멤버에게 오픈.
export class VaultOAuthProvider implements OAuthClientProvider {
  authorizationUrl: URL | null = null; // redirectToAuthorization 이 채운다(헤드리스 캡처).
  private readonly o: VaultOAuthOpts;
  private readonly _state: string;
  private readonly _nonce: string;
  constructor(opts: VaultOAuthOpts) {
    this.o = opts;
    if (opts.state) { this._state = opts.state; this._nonce = verifyState(opts.state).n; }
    else {
      this._nonce = crypto.randomBytes(16).toString(B64);
      this._state = signState({ ...consentInitiator(opts.memberId, opts.actor), m: opts.memberId, s: opts.serverName, k: opts.tokenScopeKey ?? "", n: this._nonce });
    }
  }
  private owner(): string { return memberOwner(this.o.memberId); }
  private tokenScope(): string { return this.o.tokenScopeKey ?? ""; }

  get redirectUrl(): string { return this.o.redirectUrl; }
  get clientMetadata(): OAuthClientMetadata { return buildClientMetadata({ redirectUrl: this.o.redirectUrl, clientName: this.o.clientName, scope: this.o.scope }); }
  state(): string { return this._state; }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    const r = await getMemberSecret(GATEWAY_OWNER, this.o.authKind, CLIENT_SCOPE);
    if (!r?.secret) return undefined;
    try { return JSON.parse(r.secret) as OAuthClientInformationMixed; } catch { return undefined; }
  }
  async saveClientInformation(ci: OAuthClientInformationMixed): Promise<void> {
    await setMemberSecret(GATEWAY_OWNER, this.o.authKind, CLIENT_SCOPE,
      { secret: JSON.stringify(ci), meta: { client_id: (ci as { client_id?: string }).client_id ?? null } }, this.o.actor ?? "oauth");
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    const r = await getMemberSecret(this.owner(), this.o.authKind, this.tokenScope());
    return decodeTokenBlob(r?.secret) ?? undefined;
  }
  async saveTokens(tokens: OAuthTokens): Promise<void> {
    // 브라우저 동의 결과를 저장하는 경우만 다시 확인한다. 기존 수집의 자동 갱신에는 state가 없다.
    if (this.o.state && isConnectAccount(this.o.authKind, this.o.serverName)) await optionalAppGate.assertConnect();
    await setMemberSecret(this.owner(), this.o.authKind, this.tokenScope(),
      { secret: encodeTokenBlob(tokens), meta: tokenMeta(tokens) }, this.o.actor ?? "oauth");
  }

  redirectToAuthorization(authorizationUrl: URL): void { // 헤드리스: 캡처만
    // 구글은 refresh_token 을 access_type=offline (+ prompt=consent) 일 때만 발급한다(표준 OAuth2.1 밖 파라미터라 SDK 가 안 넣음).
    //  없으면 access_token(1h) 만 받아 만료 후 자동갱신 불가 → 구글 커넥터(gmail·drive·calendar) 전체가 1시간마다 재연결해야 함.
    //  prompt=consent 로 재연결 시에도 refresh_token 을 확실히 재발급(구글은 기존 grant 있으면 consent 없이는 refresh_token 생략).
    if (authorizationUrl.hostname === "accounts.google.com") {
      authorizationUrl.searchParams.set("access_type", "offline");
      authorizationUrl.searchParams.set("prompt", "consent");
    }
    this.authorizationUrl = authorizationUrl;
  }
  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    await setMemberSecret(this.owner(), this.o.authKind, PKCE_SCOPE, { secret: codeVerifier }, this.o.actor ?? "oauth");
  }
  async codeVerifier(): Promise<string> {
    const r = await getMemberSecret(this.owner(), this.o.authKind, PKCE_SCOPE);
    if (!r?.secret) throw new Error("PKCE code_verifier 없음(만료/미개시) — 동의를 다시 시작하세요.");
    return r.secret;
  }

  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): Promise<void> {
    if (scope === "tokens" || scope === "all") await deleteMemberSecret(this.owner(), this.o.authKind, this.tokenScope());
    if (scope === "verifier" || scope === "all") await deleteMemberSecret(this.owner(), this.o.authKind, PKCE_SCOPE);
    if (scope === "client" || scope === "all") await deleteMemberSecret(GATEWAY_OWNER, this.o.authKind, CLIENT_SCOPE);
    // 'discovery' — 캐시하지 않으므로 no-op.
  }
}

// ── 오케스트레이션(SDK auth() 래퍼) — 콜백 라우트/커넥트 capability 가 호출. OAuth 디스커버리·토큰교환도 SSRF-가드 fetch 로. ──
//  ⚠ 네트워크 경로 — 단위테스트 불가(빌드 타입검증만). 실 OAuth 서버 대상 통합검증은 콜백 라우트 배선 시.
//  TODO(T1 리뷰 후 DRY): connectUpstream(mcp-proxy.ts)와 동일한 ssrf-fetch 구성 — 공용 헬퍼로 추출.
export const GATEWAY_FETCH_TIMEOUT_MS = 15_000;
export async function gatewaySsrfFetch(): Promise<ReturnType<typeof makeSsrfFetch>> {
  const cfg = await getRuntimeConfig().catch(() => null);
  const selfHosts: string[] = [];
  try { const p = await getOrgProfile(); if (p.gateway_url) selfHosts.push(new URL(p.gateway_url).hostname.toLowerCase()); } catch { /* 프로필 없음 */ }
  return makeSsrfFetch({ allowedInternalHosts: cfg?.allowed_internal_hosts ?? [], selfHosts, timeoutMs: GATEWAY_FETCH_TIMEOUT_MS });
}
// 콜백 URL(고정) — org_profile.gateway_url + /oauth/callback. start/finish 가 동일 값을 써야 OAuth redirect_uri 검증 통과.
async function callbackUrl(): Promise<string> {
  const p = await getOrgProfile();
  if (!p.gateway_url) throw new Error("org_profile.gateway_url 미설정 — OAuth 콜백 URL 을 만들 수 없습니다(관리탭에서 게이트웨이 URL 설정).");
  return new URL("/oauth/callback", p.gateway_url).toString();
}
async function loadProxyServer(name: string): Promise<{ url: string; authKind: string; scopeKey: string; scope?: string; clientName: string }> {
  const s = await getMcpServer(name);
  if (!s || s.mode !== "proxy") throw new Error(`proxy MCP 서버 없음: ${name}`);
  if (!s.url) throw new Error("proxy url 미설정");
  if (!s.auth_kind) throw new Error(`'${name}' 은 auth_kind(OAuth) 설정이 없습니다`);
  // OAuth scope — 상류가 scopes_supported 를 요구할 때만 authorize 에 실린다(프리셋 default). 없으면 undefined=미요청(Notion·Linear 현행 유지).
  return { url: s.url, authKind: s.auth_kind, scopeKey: s.auth_scope_key ?? "", scope: presetOAuthScope(s.auth_kind), clientName: `Lively Gateway (${name})` };
}

// 호출/새로고침 경로용 provider 팩토리 — 이미 서버 행을 쥔 호출자(mcp-proxy)가 DB 왕복 없이 provider 를 얻는다.
//  토큰 해소/자동 refresh 는 SDK 가 이 provider 로 수행(tokens()/saveTokens()). state/consent 는 이 경로에선 미사용.
export async function providerForServer(
  memberId: string,
  server: { name: string; auth_kind: string | null; auth_scope_key?: string | null },
  actor?: string,
): Promise<VaultOAuthProvider> {
  if (!server.auth_kind) throw new Error(`'${server.name}' 은 auth_kind(OAuth) 설정이 없습니다`);
  const redirectUrl = await callbackUrl();
  return new VaultOAuthProvider({ memberId, serverName: server.name, authKind: server.auth_kind, tokenScopeKey: server.auth_scope_key ?? "", redirectUrl, actor });
}

/** 이 신원의 이름으로 그 서버에 로그인해 두었나 — 부를 때(providerForServer 의 tokens)와 같은 칸을 본다. 콜백 주소가 없어도 답한다(실행의 도구를 세는 자리가 그것 때문에 멈추지 않게). */
export async function hasServerLogin(memberId: string, server: { auth_kind: string | null; auth_scope_key?: string | null }): Promise<boolean> {
  return !!server.auth_kind && !!decodeTokenBlob((await getMemberSecret(memberOwner(memberId), server.auth_kind, server.auth_scope_key ?? ""))?.secret);
}

export interface ConsentStart { authorized: boolean; authorizationUrl?: string; state?: string }

// ── 슬랙 직결(#1881) — 표준 OAuth 2.1 디스커버리가 아니라 슬랙 설치 플로우(봇+유저 토큰 동시). 규칙은 slack-oauth.ts. ──
//  사전등록 client(관리탭 OAuth 클라이언트 → gateway 슬롯 oauth:client)가 없으면 시작하지 않는다 — 셀프호스팅은 매니페스트
//  링크로 자기 앱을 만들어 그 client 를 넣고, 매니지드는 CP 가 시딩한다(T5).
async function loadOAuthClient(authKind: string): Promise<{ client_id: string; client_secret?: string } | null> {
  const r = await getMemberSecret(GATEWAY_OWNER, authKind, CLIENT_SCOPE);
  if (!r?.secret) return null;
  try {
    const ci = JSON.parse(r.secret) as { client_id?: unknown; client_secret?: unknown };
    return typeof ci.client_id === "string" && ci.client_id ? { client_id: ci.client_id, ...(typeof ci.client_secret === "string" && ci.client_secret ? { client_secret: ci.client_secret } : {}) } : null;
  } catch { return null; }
}
/** 슬랙 앱 준비 — 다른 앱의 *Ready(githubAppReady·notionPublicReady·linearAppReady …)와 같은 모양(#4970 — 슬랙만 없어서
 *  «앱을 먼저 등록해야 하나»를 연결을 시작해 봐야(startSlackConsent 의 throw) 알 수 있었다).
 *  [연결](me_oauth_connect {server:"slack"})이 지나는 관문을 그대로 잰다: ① 조직 MCP 서버 행 `slack`(proxy · oauth · slack_oauth) —
 *  슬랙은 다른 앱과 달리 이 행이 있어야 동의를 시작한다(없으면 404 «proxy MCP 서버 없음»; 셀프호스트엔 자동으로 안 심긴다) ·
 *  ② 매니지드는 CP 릴레이, 셀프호스트는 금고의 Slack 앱 client(gateway 슬롯 <auth_kind> / oauth:client — 매니페스트로 만든 앱의 Client ID·Secret).
 *  콜백 주소(gateway_url)·금고 키는 모든 앱 공통 전제라 여기서 재지 않는다(org_connect_status 가 따로 싣는다). */
export async function slackAppReady(): Promise<boolean> {
  const srv = await getMcpServer("slack").catch(() => null);
  if (!srv || srv.mode !== "proxy" || srv.auth_mode !== "oauth" || !isSlackOAuthKind(srv.auth_kind)) return false;
  if (process.env.SLACK_OAUTH_RELAY_URL?.trim()) return true;
  const c = await loadOAuthClient(srv.auth_kind ?? "slack_oauth");
  return !!(c?.client_id && c.client_secret);
}
async function startSlackConsent(memberId: string, serverName: string, srv: { authKind: string; scopeKey: string }, redirectUrl: string, actor?: string): Promise<ConsentStart> {
  const existing = await getMemberSecret(memberOwner(memberId), srv.authKind, srv.scopeKey);
  if (decodeTokenBlob(existing?.secret)) return { authorized: true };
  const nonce = crypto.randomBytes(16).toString(B64);
  const state = signState({ ...consentInitiator(memberId, actor), m: memberId, s: serverName, k: srv.scopeKey, n: nonce });
  // 매니지드(#1881 T5): 라이블리 CP 가 슬랙 앱(client)을 쥐고 콜백을 받는다 — 이 게이트웨이는 client 를 모른다.
  //  서명 state 를 들고 CP 시작점으로 보내면 CP 가 슬랙 동의 → 교환 → 이 게이트웨이의 /api/ui/org/slack/oauth-complete 로
  //  결과를 넣어 준다(state 검증은 여기서 — CP 는 state 를 열어 보지 않는다). gw 는 CP 가 테넌트를 알아보는 열쇠.
  const relay = process.env.SLACK_OAUTH_RELAY_URL?.trim();
  if (relay) {
    const gatewayUrl = (await getOrgProfile()).gateway_url ?? "";
    return { authorized: false, state, authorizationUrl: relayStartUrl(relay, state, gatewayUrl) };
  }
  const client = await loadOAuthClient(srv.authKind);
  if (!client?.client_id || !client.client_secret) {
    throw new Error("Slack 앱이 아직 등록되지 않았습니다 — 관리자가 [AI 도구 ▸ 외부 도구 서버 ▸ Slack] 에 Slack 앱의 Client ID/Secret 을 넣어야 구성원이 연결할 수 있습니다.");
  }
  return { authorized: false, state, authorizationUrl: buildSlackAuthorizeUrl({ clientId: client.client_id, redirectUri: redirectUrl, state }) };
}
/**
 * (#5999 · 2026-12-12 상민 «기본 범위로 바로 수집 켜기로 가») 사람이 앱 연결을 **허용해서 토큰이 저장된 직후** 한 번 불리는 고리.
 *  전달 계층(capabilities/connect-autostart.ts)이 받아 그 사람의 수집을 기본 범위로 켠다 — 사람은 로그인만 하고 끝난다.
 *  ⚠ 토큰 **갱신**(refresh) 경로에서는 부르지 않는다 — 사람이 꺼 둔 수집을 갱신이 되살리면 안 된다. 사람의 허용이 끝난 두 길
 *   (직결 콜백 · 매니지드 중계 완료)에서만 부른다.
 *  ⚠ 저장을 막지 않는다 — 고리가 던져도 연결은 이미 저장됐고, 화면의 토글로 켤 수 있다(노션 · 아웃룩 고리와 같은 규약).
 *  방향을 뒤집어 고리로 받는 이유: 저장은 자격 계층, «그래서 수집을 켠다» 는 전달 계층이라 직접 부르면 순환 import 가 된다.
 */
export type ConnectedApp = "slack" | "linear" | "github" | "google" | "outlook" | FileAppId;
export type AppConnectedHook = (app: ConnectedApp, memberId: string, chooseRepos?: boolean) => Promise<void>;
let appConnectedHook: AppConnectedHook | null = null;
export function onAppConnected(fn: AppConnectedHook | null): void { appConnectedHook = fn; }
async function fireAppConnected(app: ConnectedApp, memberId: string, chooseRepos = false): Promise<void> {
  if (!appConnectedHook) return;
  await appConnectedHook(app, memberId, chooseRepos).catch((e) =>
    logger.warn({ err: (e as Error)?.message, app, member: memberId }, "연결 뒤 기본 수집 켜기 실패 — 연결은 저장됐습니다(화면의 토글로 켤 수 있습니다)"));
}

/**
 * (#6921) 사람이 **외부 도구 서버**(노션 · 리니어 · 깃랩 — 표준 OAuth MCP)에 로그인을 마친 직후 한 번 불리는 고리.
 *  받는 쪽(capabilities/connect-mcp-tools.ts)이 비어 있는 도구 목록을 그 사람의 로그인으로 받아 온다 — 목록이 비면 로그인해도 AI 에게 도구가 보이지 않는다.
 *  위 고리와 같은 규약: 갱신 길에서는 부르지 않고, 실패해도 로그인은 이미 저장됐다.
 */
export type ServerConsentedHook = (serverName: string, memberId: string) => Promise<void>;
let serverConsentedHook: ServerConsentedHook | null = null;
export function onServerConsented(fn: ServerConsentedHook | null): void { serverConsentedHook = fn; }
async function fireServerConsented(serverName: string, memberId: string): Promise<void> {
  if (!serverConsentedHook) return;
  await serverConsentedHook(serverName, memberId).catch((e) =>
    logger.warn({ err: (e as Error)?.message, server: serverName, member: memberId }, "로그인 뒤 도구 목록 받기 실패 — 로그인은 저장됐습니다"));
}

// 설치 결과 → 금고. 유저 토큰 → 그 사람의 금고(A/B 어댑터가 읽는 슬롯). 봇 토큰 → 조직 슬롯(수집기 봇 모드가 읽는다, team_id 로 구분).
async function saveSlackInstall(p: Pick<StatePayload, "m" | "k">, authKind: string, install: SlackInstall, actor?: string): Promise<void> {
  await optionalAppGate.assertConnect();
  const slots = slackInstallToSlots(install);
  await setMemberSecret(memberOwner(p.m), authKind, p.k, { secret: slots.user.secret, meta: slots.user.meta }, actor ?? "oauth");
  if (slots.bot) await setMemberSecret(GATEWAY_OWNER, SLACK_BOT_KIND, slots.bot.scopeKey, { secret: slots.bot.secret, meta: slots.bot.meta }, actor ?? "oauth");
  await fireAppConnected("slack", p.m);   // 직결 콜백 · 중계 완료 둘 다 이 함수로 온다(갱신 경로 없음)
}
/** 통합 설치의 개인 자료는 기존 슬랙 연결과 같은 저장 위치와 연결 알림을 사용한다. */
export async function prepareSlackDataInstall(member: string): Promise<(install: SlackInstall) => Promise<void>> {
  // 통합 설치에서 개인 자료 연결을 함께 요청한 경우만 이 함수를 거친다. 공용 봇 단독 설치는 유지한다.
  await optionalAppGate.assertConnect();
  const srv = await loadProxyServer("slack");
  if (!isSlackOAuthKind(srv.authKind)) throw new Error("슬랙 자료 연결 설정을 확인해 주세요.");
  return install => saveSlackInstall({ m: member, k: srv.scopeKey }, srv.authKind, install, member);
}

async function finishSlackConsent(p: StatePayload, srv: { authKind: string }, code: string, redirectUrl: string, actor?: string): Promise<void> {
  await optionalAppGate.assertConnect();
  const client = await loadOAuthClient(srv.authKind);
  if (!client?.client_id || !client.client_secret) throw new Error("Slack 앱 client 가 없어 토큰을 교환할 수 없습니다(연결 도중 설정이 지워졌습니다).");
  const install = await exchangeSlackCode({ clientId: client.client_id, clientSecret: client.client_secret, code, redirectUri: redirectUrl, fetchFn: await gatewaySsrfFetch() });
  await saveSlackInstall(p, srv.authKind, install, actor);
}

// ── GitHub App 직결(#1881 G5) — 예약 서버명(github-app)으로 콜백을 라우팅한다(서버 행 없음, 이유는 github-app.ts).
//  산출이 둘이다: user token 은 **그 사람의** `github_pat` 슬롯(도구 G4 가 읽는 그 자리 — 붙여넣기에서 연결로 조용히
//  승계된다), 설치 정보(installation_id·레포 선택 범위)는 **조직** 슬롯. installation token 자체는 1시간짜리라
//  저장하지 않는다 — 필요할 때 app_id + private key 로 찍는다(mintInstallationToken).
/** 앱 자격 — client 묶음(oauth:client)에 app_id·app_slug 를 meta 로 함께 둔다(설치 URL 을 만들려면 slug 가 필요하다). */
async function loadGithubApp(): Promise<{ client_id: string; client_secret: string; app_slug?: string } | null> {
  const r = await getMemberSecret(GATEWAY_OWNER, GITHUB_APP_KIND, CLIENT_SCOPE);
  if (!r?.secret) return null;
  try {
    const ci = JSON.parse(r.secret) as Record<string, unknown>;
    const id = typeof ci.client_id === "string" ? ci.client_id : "";
    const sec = typeof ci.client_secret === "string" ? ci.client_secret : "";
    if (!id || !sec) return null;
    const slug = typeof (r.meta as Record<string, unknown> | undefined)?.app_slug === "string"
      ? String((r.meta as Record<string, unknown>).app_slug) : "";
    return { client_id: id, client_secret: sec, ...(slug ? { app_slug: slug } : {}) };
  } catch { return null; }
}
/**
 * 앱 자격 저장(관리자) — client 묶음과 private key 를 **다른 행**에 둔다.
 *  왜 나누나: 수명과 취급이 다르다. client secret 은 OAuth 교환에만 쓰이고, private key 는 installation token
 *  (=clone 자격)을 찍는 열쇠라 매니지드에선 아예 테넌트에 두지 않는다(CP 가 대신 찍는다 — G7). 한 행에 섞으면
 *  "키만 빼고 나머지는 테넌트에" 라는 배치가 불가능해진다.
 */
export async function saveGithubAppCredentials(p: {
  clientId: string; clientSecret: string; appId: string | null; appSlug: string | null;
  privateKeyPem: string | null; actor?: string;
}): Promise<void> {
  await setMemberSecret(GATEWAY_OWNER, GITHUB_APP_KIND, CLIENT_SCOPE, {
    secret: JSON.stringify({ client_id: p.clientId, client_secret: p.clientSecret }),
    meta: { ...(p.appId ? { app_id: p.appId } : {}), ...(p.appSlug ? { app_slug: p.appSlug } : {}) },
  }, p.actor ?? "admin");
  if (p.privateKeyPem) {
    await setMemberSecret(GATEWAY_OWNER, GITHUB_APP_KIND, GITHUB_APP_KEY_SCOPE, {
      secret: p.privateKeyPem, meta: { ...(p.appId ? { app_id: p.appId } : {}) },
    }, p.actor ?? "admin");
  }
}
/**
 * installation token 을 찍을 재료 — app_id + private key. 없으면 null(그 조직은 clone 자격을 못 만든다).
 *  매니지드는 이 행이 비어 있고 CP 프록시가 대신 찍는다(G7) — 그래서 '없음'이 곧 오류는 아니다.
 */
export async function loadGithubAppSigner(): Promise<{ appId: string; privateKeyPem: string } | null> {
  const key = await getMemberSecret(GATEWAY_OWNER, GITHUB_APP_KIND, GITHUB_APP_KEY_SCOPE);
  if (!key?.secret) return null;
  const appId = String((key.meta as Record<string, unknown> | undefined)?.app_id ?? "").trim()
    || String(((await getMemberSecret(GATEWAY_OWNER, GITHUB_APP_KIND, CLIENT_SCOPE))?.meta as Record<string, unknown> | undefined)?.app_id ?? "").trim();
  if (!appId) return null;
  return { appId, privateKeyPem: key.secret };
}
export async function githubAppReady(): Promise<boolean> {
  if (process.env.GITHUB_OAUTH_RELAY_URL?.trim()) return true;
  return !!(await loadGithubApp());
}
/**
 * 연결 시작. **설치 화면을 먼저 보낸다** — 그 화면의 레포 선택기가 곧 접근 범위 선언이고, 이미 설치한 사람은
 *  GitHub 이 인가 단계로 바로 넘겨 준다(왕복이 늘지 않는다). slug 를 모르면 인가 URL 로 떨어뜨린다(설치는 GitHub 이 유도).
 */
export async function startGithubAppConsent(memberId: string, chooseRepos = false): Promise<ConsentStart> {
  await optionalAppGate.assertConnect();
  const nonce = crypto.randomBytes(16).toString(B64);
  const state = signState({ m: memberId, s: GITHUB_APP_SERVER, k: "", n: nonce, ...(chooseRepos ? { chooseRepos: true } : {}) });
  const relay = process.env.GITHUB_OAUTH_RELAY_URL?.trim();   // 매니지드는 CP가 최초 교환을 맡는다
  if (relay) {
    const gatewayUrl = (await getOrgProfile()).gateway_url ?? "";
    return { authorized: false, state, authorizationUrl: relayStartUrl(relay, state, gatewayUrl) };
  }
  const app = await loadGithubApp();
  if (!app) {
    throw new Error("GitHub 연결이 아직 준비되지 않았습니다 — 관리자가 라이블리 GitHub App 의 Client ID/Secret 을 조직 자격(kind github_app, scope_key oauth:client)에 넣어야 합니다.");
  }
  const authorizationUrl = app.app_slug
    ? githubInstallUrl(app.app_slug, state)
    : buildGithubAuthorizeUrl({ clientId: app.client_id, redirectUri: await callbackUrl(), state });
  return { authorized: false, state, authorizationUrl };
}
/** 설치 결과를 조직 슬롯에 기록 — 토큰이 아니라 **어디에 설치됐고 무엇을 골랐는가**만. */
async function saveGithubInstallation(installationId: string, connectedBy: string, actor?: string, db?: Db): Promise<void> {
  await setMemberSecret(GATEWAY_OWNER, GITHUB_INSTALL_KIND, installationId,
    { secret: installationId, meta: { installation_id: installationId, connected_by: connectedBy } }, actor ?? "oauth", db);
}
// 계정 전환과 기존 계정의 수집 일시 중지는 같은 트랜잭션에서 처리한다.
// 이전 설치의 «전체»가 새 개인 계정까지 자동으로 읽지 않게 한다. 같은 설치에 다시 로그인하면 그대로 둔다.
async function saveGithubAccount(p: StatePayload, bundle: OAuthTokens, inst: string | null, actor: string) {
  await optionalAppGate.assertConnect();
  const owner = memberOwner(p.m);
  const { pauseGithubCollectors, stopRunningCollectorRuns } = await import("../store/collectors.js");
  const paused = await withTx(async db => {
    const ids = await pauseGithubCollectors(db, owner, inst, p.m);
    await setMemberSecret(owner, "github_pat", "", { secret: encodeTokenBlob(bundle),
      meta: { ...tokenMeta(bundle), ...(inst ? { github_installation_id: inst } : {}) } }, actor, db);
    if (inst) await saveGithubInstallation(inst, p.m, actor, db);
    return ids;
  });
  const { resetConnectorConfigCache } = await import("../../connectors/config.js");
  resetConnectorConfigCache();
  for (const id of paused) await stopRunningCollectorRuns(id, p.m);
}

async function finishGithubAppConsent(p: StatePayload, code: string, installationId: string | null, actor?: string): Promise<void> {
  await optionalAppGate.assertConnect();
  const app = await loadGithubApp();
  if (!app) throw new Error("GitHub App client 가 없어 토큰을 교환할 수 없습니다(연결 도중 설정이 지워졌습니다).");
  const tokens: GithubUserTokens = await exchangeGithubCode({
    clientId: app.client_id, clientSecret: app.client_secret, code,
    redirectUri: await callbackUrl(), fetchFn: await gatewaySsrfFetch(),
  });
  // 도구(G4)가 읽는 슬롯과 **같은 자리**에 묶음으로 넣는다 — oauth-proxy-auth 가 묶음/정적을 알아서 가른다.
  const bundle: OAuthTokens = {
    access_token: tokens.access_token,
    token_type: tokens.token_type,
    ...(tokens.expires_in !== undefined ? { expires_in: tokens.expires_in } : {}),
    ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
    ...(tokens.scope !== undefined ? { scope: tokens.scope } : {}),
  };
  //  meta 에 expires_at 이 실려야 oauth-proxy-auth 의 만료 판정이 돈다 — 없으면 '만료 아님'으로 떨어져
  //  8시간 뒤 도구가 401 을 맞을 때까지 아무도 갱신하지 않는다(tokenMeta 가 그 계산을 한다).
  if (installationId) {
    // 직결 콜백의 설치 번호는 브라우저에서 온다. 실제로 접근이 허용된 설치인지 먼저 확인한다.
    const { installationRepos } = await import("./github-installation-repos.js");
    await installationRepos(installationId, tokens.access_token);
  }
  await saveGithubAccount(p, bundle, installationId, actor ?? "oauth");
  await fireAppConnected("github", p.m, p.chooseRepos);
}

// ── 노션 공개 통합 직결(#1881 N2) — org_mcp_server 행이 아니라 예약 서버명(notion-public)으로 콜백을 라우팅한다.
//  개인 MCP 연결(notion, DCR)과 별개: 이 플로우의 산출은 **조직 수집 슬롯**(gateway, notion_public, scope_key=workspace_id).
//  규칙(인가 URL·교환·슬롯 모양)은 notion-oauth.ts. 재동의(=[페이지 더 고르기])가 정상 경로라 기존 토큰이 있어도
//  항상 새 동의를 시작한다(노션은 인가마다 새 토큰쌍 — 덮어써도 안전).
export async function notionPublicReady(): Promise<boolean> {
  if (process.env.NOTION_OAUTH_RELAY_URL?.trim()) return true;
  const c = await loadOAuthClient(NOTION_PUBLIC_KIND);
  return !!(c?.client_id && c.client_secret);
}
export async function startNotionPublicConsent(memberId: string): Promise<ConsentStart> {
  const nonce = crypto.randomBytes(16).toString(B64);
  const state = signState({ m: memberId, s: NOTION_PUBLIC_SERVER, k: "", n: nonce });
  // 매니지드(N4): 라이블리 CP 가 노션 통합(client)을 쥐고 콜백을 받는다 — 슬랙 릴레이와 같은 규약(gw=테넌트 열쇠).
  const relay = process.env.NOTION_OAUTH_RELAY_URL?.trim();
  if (relay) {
    const gatewayUrl = (await getOrgProfile()).gateway_url ?? "";
    return { authorized: false, state, authorizationUrl: relayStartUrl(relay, state, gatewayUrl) };
  }
  const client = await loadOAuthClient(NOTION_PUBLIC_KIND);
  if (!client?.client_id || !client.client_secret) {
    throw new Error("Notion 연결이 아직 준비되지 않았습니다 — 관리자가 Lively Notion 통합의 Client ID/Secret 을 조직 자격(kind notion_public, scope_key oauth:client)에 넣어야 합니다.");
  }
  return { authorized: false, state, authorizationUrl: buildNotionAuthorizeUrl({ clientId: client.client_id, redirectUri: await callbackUrl(), state }) };
}
/**
 * 노션 연결이 저장된 직후에 부를 후처리 — **상위 계층이 꽂는다**(capabilities/notion-connect.ts).
 *
 *  왜 훅인가: 동의가 끝나면 사용자 입장에서 그 일은 **끝나야 한다.** 그런데 저장 자체는 자격 계층의 일이고
 *  "그래서 수집기를 켠다"는 수집 계층의 일이라, 여기서 직접 부르면 순환 import 가 된다(notion-connect 는
 *  이 모듈의 startNotionPublicConsent 를 쓴다). 그래서 방향을 뒤집어 훅으로 받는다.
 *
 *  ★ 이게 없으면 무슨 일이 나는가(2026-08-25 매니지드 실측): 토글을 켜면 동의 화면으로 갔다가 돌아오는데
 *   **체크박스가 풀린 채**다 — 연결은 저장됐지만 수집기는 아무도 안 켰기 때문이다. 사용자는 "안 됐나?" 하고
 *   한 번 더 누르고, 그제야 켜진다(그땐 이미 연결이 있으니 동의 화면도 안 뜬다). 두 번 누르게 만드는 UX 는
 *   컴맹 페르소나(#1881)에서 그대로 이탈 지점이다.
 */
export type NotionInstalledHook = (memberId: string) => Promise<void>;
let notionInstalledHook: NotionInstalledHook | null = null;
export function onNotionInstalled(fn: NotionInstalledHook): void { notionInstalledHook = fn; }

// 설치 결과 → 조직 슬롯. connected_by 로 '누가 연결했나'를 남긴다(이탈 시 "다른 관리자로 다시 연결" 안내의 근거).
async function saveNotionInstall(p: StatePayload, install: NotionInstall, actor?: string): Promise<void> {
  const slot = notionInstallToSlot(install);
  await setMemberSecret(GATEWAY_OWNER, NOTION_PUBLIC_KIND, slot.scopeKey,
    { secret: slot.secret, meta: { ...slot.meta, connected_by: p.m } }, actor ?? "oauth");
  // 후처리는 **연결 저장을 막지 않는다** — 수집기 준비가 실패해도 토큰은 이미 저장됐고, 화면에서 토글을
  //  한 번 더 켜면 된다(그때는 연결이 있으니 동의 없이 켜진다). 실패를 삼키되 로그로 남긴다.
  if (notionInstalledHook) {
    await notionInstalledHook(p.m).catch((e) =>
      logger.warn({ err: (e as Error)?.message }, "노션 연결 후 수집기 준비 실패 — 화면에서 토글로 켤 수 있습니다"));
  }
}
async function finishNotionPublicConsent(p: StatePayload, code: string, actor?: string): Promise<void> {
  const client = await loadOAuthClient(NOTION_PUBLIC_KIND);
  if (!client?.client_id || !client.client_secret) throw new Error("Notion 통합 client 가 없어 토큰을 교환할 수 없습니다(연결 도중 설정이 지워졌습니다).");
  const install = await exchangeNotionCode({ clientId: client.client_id, clientSecret: client.client_secret, code, redirectUri: await callbackUrl(), fetchFn: await gatewaySsrfFetch() });
  await saveNotionInstall(p, install, actor);
}
/**
 * 릴레이 완료(#1881 N4) — CP 가 노션과 교환한 /v1/oauth/token 응답 원문을 들고 온다. state 는 이 게이트웨이가
 *  서명한 것이라 위조·만료·멤버 귀속을 여기서 검증한다(CP 는 통과만 시킨다). 노션 공개 통합 state 가 아니면 거부.
 */
export async function completeNotionInstall(stateToken: string, tokenResponse: unknown, actor?: string): Promise<{ ok: true; memberId: string; workspace_id: string; workspace_name: string | null }> {
  const p = verifyRelayState(stateToken);
  if (!isNotionPublicServer(p.s)) throw new Error("이 state 는 노션 팀 자료 연결이 아닙니다");
  const install = parseNotionTokenResponse(tokenResponse);
  await saveNotionInstall(p, install, actor);
  return unlessRetired({ ok: true, memberId: p.m, workspace_id: install.workspace.id, workspace_name: install.workspace.name });
}
/**
 * 만료 갱신(직결 모드) — 노션은 회전형(이전 refresh_token 즉시 무효)이라 새 쌍을 **받는 즉시** 저장한다.
 *  refresh_token 이 없거나 client 가 없으면(매니지드 테넌트) null — 호출자가 "다시 연결" 실패 클래스로 안내한다.
 *  ⚠ 아직 호출부 없음: access_token 만료 여부가 미확정(N1 실측 대기 — 지식 §1③)이라 401 배선은 실측 후 잇는다.
 */
export async function refreshNotionPublicToken(workspaceId: string, actor?: string): Promise<string | null> {
  const cur = await getMemberSecret(GATEWAY_OWNER, NOTION_PUBLIC_KIND, workspaceId);
  const blob = decodeTokenBlob(cur?.secret);
  if (!blob?.refresh_token) return null;
  const client = await loadOAuthClient(NOTION_PUBLIC_KIND);
  if (!client?.client_id || !client.client_secret) return null;
  const install = await refreshNotionToken({ clientId: client.client_id, clientSecret: client.client_secret, refreshToken: blob.refresh_token, fetchFn: await gatewaySsrfFetch() });
  const connectedBy = typeof cur?.meta?.connected_by === "string" ? (cur.meta.connected_by as string) : "";
  await saveNotionInstall({ m: connectedBy, s: NOTION_PUBLIC_SERVER, k: "", n: "", e: 0 }, install, actor ?? "oauth-refresh");
  return install.access_token;
}
// ── 구글 직결(#1881 G2) — 드라이브·Gmail·캘린더를 **한 동의**로. 예약 서버명(google)으로 콜백을 라우팅한다.
//  org_mcp_server 행을 쓰지 않는다: 도구 호출은 이미 클래식 REST(http_proxy, #1652)로 내려가 있는데 인증 앵커만
//  Developer Preview 엔드포인트(`*mcp.googleapis.com`)에 남아 있었다 — 상류가 바뀌면 연결 개시가 통째로 죽는 구조였다.
//  구글 OAuth 엔드포인트는 고정이라 디스커버리할 이유가 없다. 규칙(인가 URL·교환·병합·슬롯)은 google-oauth.ts.
//  ★ 부수 효과: 연결 창구의 근거가 '서버 행'이 아니라 'http_proxy 도구'가 되어, 매니지드 개인 테넌트에서 구글이
//   아예 안 보이던 것(T10 #1993 이 `0/4` 로 남긴 자리)이 함께 풀린다.
/**
 * 구글 조직 OAuth 클라이언트. **구 kind 를 승계한다** — #1652 시절에 붙인 조직은 client 가
 *  `google_drive_oauth/oauth:client` 에 있고, 통합 kind 만 보면 연결이 돼 있는데도 googleReady()=false 가 되어
 *  [권한 넓히기]가 죽는다(화면은 "연결됨"이라 client 입력 폼도 안 뜬다 → 빠져나갈 길이 없다. dev 실측 2026-08-26).
 *  순서·근거는 google-token-source.ts GOOGLE_CLIENT_KINDS.
 */
async function loadGoogleClient(): Promise<{ client_id: string; client_secret: string } | null> {
  return resolveGoogleOAuthClient(googleVaultReader);
}
export async function googleReady(): Promise<boolean> {
  if (process.env.GOOGLE_OAUTH_RELAY_URL?.trim()) return true;
  return !!(await loadGoogleClient());
}
/** 현재 저장된 구글 설치 상태(병합·만료 판정의 prev). 없으면 null. */
async function loadGoogleInstall(memberId: string): Promise<GoogleInstall | null> {
  const cur = await getMemberSecret(memberOwner(memberId), GOOGLE_KIND, "");
  return googleInstallFromBlob(cur?.secret ?? null);
}
async function saveGoogleInstall(memberId: string, install: GoogleInstall, actor?: string): Promise<void> {
  const slot = googleInstallToSlot(install);
  await setMemberSecret(memberOwner(memberId), GOOGLE_KIND, slot.scopeKey, { secret: slot.secret, meta: slot.meta }, actor ?? "oauth");
}
/**
 * 동의 개시. **이미 토큰이 있어도 서비스를 더 켜려면 다시 동의해야 하므로** 슬랙처럼 조기 authorized:true 로 끊지 않는다
 *  — `include_granted_scopes=true` 라 재동의가 기존 권한을 보존하며 범위만 넓힌다(google-oauth.ts §인가 URL).
 */
export async function startGoogleConsent(
  memberId: string, services: readonly GoogleService[] = GOOGLE_DEFAULT_SERVICES, actor?: string,
): Promise<ConsentStart> {
  await optionalAppGate.assertConnect();
  const nonce = crypto.randomBytes(16).toString(B64);
  const state = signState({ ...consentInitiator(memberId, actor), m: memberId, s: GOOGLE_SERVER, k: "", n: nonce });
  // 매니지드(G4): 라이블리 CP 가 구글 클라이언트를 쥐고 콜백을 받는다 — 슬랙 T5·노션 N4 와 같은 규약(gw=테넌트 열쇠).
  //  ⚠ CP 의 **로그인용** 구글 클라이언트와 다른 자격이어야 한다 — 로그인 앱에 데이터 범위를 얹으면 그 앱이 통째로
  //   검증 대상 + 100명 한도가 되어 가입 자체가 막힌다(지식 google-single-connect-design-1881 §6②).
  const relay = process.env.GOOGLE_OAUTH_RELAY_URL?.trim();
  if (relay) {
    const gatewayUrl = (await getOrgProfile()).gateway_url ?? "";
    // ★ 구글은 릴레이에 **scope 도 실어 보낸다**(슬랙·노션과 다른 점). CP 는 그걸 그대로 인가 URL 에 옮길 뿐,
    //  기본값을 끼워 넣지 않는다 — 그래야 사용자가 고른 서비스만 요청된다(안 고른 제한범위가 섞이면
    //  되돌릴 수 없는 미검증 100명 한도를 한 칸 태운다).
    const u = new URL(relayStartUrl(relay, state, gatewayUrl));
    u.searchParams.set("scope", googleScopeString(services));
    return { authorized: false, state, authorizationUrl: u.toString() };
  }
  const client = await loadGoogleClient();
  if (!client?.client_id || !client.client_secret) {
    throw new Error("Google 연결이 아직 준비되지 않았습니다 — 관리자가 구글 OAuth 클라이언트의 Client ID/Secret 을 조직 자격(kind google_oauth, scope_key oauth:client)에 넣어야 합니다.");
  }
  // PKCE — 구글은 지원한다(슬랙·노션과 다른 점). verifier 는 표준 슬롯에 두고 콜백에서 1회 쓰고 지운다.
  const pkce = generatePkce();
  await setMemberSecret(memberOwner(memberId), GOOGLE_KIND, PKCE_SCOPE, { secret: pkce.verifier }, actor ?? "oauth");
  return {
    authorized: false, state,
    authorizationUrl: buildGoogleAuthorizeUrl({
      clientId: client.client_id, redirectUri: await callbackUrl(), state,
      scope: googleScopeString(services), codeChallenge: pkce.challenge,
    }),
  };
}
async function finishGoogleConsent(p: StatePayload, code: string, actor?: string): Promise<void> {
  await optionalAppGate.assertConnect();
  const client = await loadGoogleClient();
  if (!client?.client_id || !client.client_secret) throw new Error("Google OAuth 클라이언트가 없어 토큰을 교환할 수 없습니다(연결 도중 설정이 지워졌습니다).");
  const owner = memberOwner(p.m);
  const verifier = (await getMemberSecret(owner, GOOGLE_KIND, PKCE_SCOPE))?.secret ?? undefined;
  const install = await exchangeGoogleCode({
    clientId: client.client_id, clientSecret: client.client_secret, code,
    redirectUri: await callbackUrl(), codeVerifier: verifier, fetchFn: await gatewaySsrfFetch(),
  });
  // 최초 동의는 refresh_token 을 주지만, 구글이 생략하는 경로가 있어 병합을 항상 거친다(google-oauth.ts ★).
  await optionalAppGate.assertConnect();
  await saveGoogleInstall(p.m, mergeGoogleTokens(await loadGoogleInstall(p.m), install), actor);
  await fireAppConnected("google", p.m);   // saveGoogleInstall 은 갱신도 지나가므로 거기서 부르지 않는다
}
/**
 * 릴레이 완료(#1881 G4) — CP 가 구글과 교환한 토큰 응답 원문을 들고 온다. state 는 이 게이트웨이가 서명한 것이라
 *  위조·만료·멤버 귀속을 여기서 검증한다(CP 는 통과만 시킨다). 구글 직결 state 가 아니면 거부.
 */
export async function completeGoogleInstall(stateToken: string, tokenResponse: unknown, actor?: string): Promise<{ ok: true; memberId: string; email: string | null }> {
  const p = verifyRelayState(stateToken);
  if (!isGoogleServer(p.s)) throw new Error("이 state 는 구글 연결이 아닙니다");
  await optionalAppGate.assertConnect();
  const merged = mergeGoogleTokens(await loadGoogleInstall(p.m), parseGoogleTokenResponse(tokenResponse));
  await saveGoogleInstall(p.m, merged, actor);
  await fireAppConnected("google", p.m);
  return unlessRetired({ ok: true, memberId: p.m, email: merged.email });
}
/**
 * 만료 갱신 — 유효하면 그대로, 만료면 갱신 후 **병합해서** 되쓴다.
 *  ⚠ 구글은 갱신 응답에 refresh_token 을 **안 준다** — mergeGoogleTokens 없이 저장하면 1시간 뒤 영구 실패한다(#1652).
 *  refresh_token 이나 client 가 없으면 null — 호출자가 "다시 연결" 실패 클래스로 안내한다.
 *  매니지드(릴레이 모드)의 client 는 게이트웨이 env 의 **플랫폼 클라이언트**다(google-token-source.ts envGoogleOAuthClient, #4211).
 *   ⚠ 종전 이 자리엔 «매니지드는 CP 갱신 프록시(G4)» 라고 적혀 있었지만 그 프록시는 만들어진 적이 없다(2026-09-22 확인).
 */
export async function ensureGoogleAccessToken(memberId: string, actor?: string): Promise<string | null> {
  const cur = await loadGoogleInstall(memberId);
  if (!cur) return null;
  if (!googleTokenExpired(cur)) return cur.access_token;
  if (!cur.refresh_token) return null;
  const client = await loadGoogleClient();
  if (!client?.client_id || !client.client_secret) return null;
  const refreshed = await refreshGoogleToken({
    clientId: client.client_id, clientSecret: client.client_secret,
    refreshToken: cur.refresh_token, fetchFn: await gatewaySsrfFetch(),
  });
  const merged = mergeGoogleTokens(cur, refreshed);
  await saveGoogleInstall(memberId, merged, actor ?? "oauth-refresh");
  return merged.access_token;
}

// ── Linear 직결(#2247) — 라이블리 소유 Linear OAuth 앱. org_mcp_server 행 'linear'(MCP·DCR)와 **다른 슬롯**(linear_app).
//  client 는 gateway 슬롯(linear_app/oauth:client), 매니지드는 LINEAR_OAUTH_RELAY_URL 로 CP 가 대신 교환한다(슬랙 T5 규약).
export async function linearAppReady(): Promise<boolean> {
  if (process.env.LINEAR_OAUTH_RELAY_URL?.trim()) return true;
  return !!(await loadOAuthClient(LINEAR_APP_KIND))?.client_secret;
}
export async function startLinearAppConsent(memberId: string): Promise<ConsentStart> {
  await optionalAppGate.assertConnect();
  const nonce = crypto.randomBytes(16).toString(B64);
  const state = signState({ m: memberId, s: LINEAR_APP_SERVER, k: "", n: nonce });
  const relay = process.env.LINEAR_OAUTH_RELAY_URL?.trim();
  if (relay) {
    const gatewayUrl = (await getOrgProfile()).gateway_url ?? "";
    return { authorized: false, state, authorizationUrl: relayStartUrl(relay, state, gatewayUrl) };
  }
  const client = await loadOAuthClient(LINEAR_APP_KIND);
  if (!client?.client_id || !client.client_secret) {
    throw new Error("Linear 앱이 아직 등록되지 않았습니다 — 관리자가 Linear OAuth 앱의 Client ID/Secret 을 조직 자격(kind linear_app, scope_key oauth:client)에 넣어야 구성원이 연결할 수 있습니다.");
  }
  return { authorized: false, state, authorizationUrl: buildLinearAuthorizeUrl({ clientId: client.client_id, redirectUri: await callbackUrl(), state }) };
}
async function saveLinearAppInstall(memberId: string, tokens: OAuthTokens, actor?: string): Promise<void> {
  await optionalAppGate.assertConnect();
  await setMemberSecret(memberOwner(memberId), LINEAR_APP_KIND, "", { secret: encodeTokenBlob(tokens), meta: tokenMeta(tokens) }, actor ?? "oauth");
  await fireAppConnected("linear", memberId);   // 직결 콜백 · 중계 완료 둘 다 이 함수로 온다(갱신 경로 없음)
}
async function finishLinearAppConsent(p: StatePayload, code: string, actor?: string): Promise<void> {
  await optionalAppGate.assertConnect();
  const client = await loadOAuthClient(LINEAR_APP_KIND);
  if (!client?.client_id || !client.client_secret) throw new Error("Linear OAuth 클라이언트가 없어 토큰을 교환할 수 없습니다(연결 도중 설정이 지워졌습니다).");
  const tokens = await exchangeLinearCode({ clientId: client.client_id, clientSecret: client.client_secret, code, redirectUri: await callbackUrl(), fetchFn: await gatewaySsrfFetch() });
  await saveLinearAppInstall(p.m, tokens, actor);
}
// ── Microsoft 직결(#4211 Outlook) — 라이블리 소유 Entra 앱(멀티테넌트 + 개인 계정). 예약 서버명(microsoft)으로 콜백을 라우팅한다.
//  규칙(인가 URL·교환·병합·슬롯·관리자 허용)은 microsoft-oauth.ts. 매니지드는 MICROSOFT_OAUTH_RELAY_URL 로 CP 가 교환한다(슬랙 T5 규약).
/** 조직 Microsoft 앱 — 금고(gateway microsoft_oauth/oauth:client) 또는 플랫폼 env. 릴레이 모드면 플랫폼이 먼저(발급 앱으로만 갱신된다). */
async function loadMicrosoftClient(): Promise<{ client_id: string; client_secret: string } | null> {
  return resolveMicrosoftOAuthClient(() => loadOAuthClient(MICROSOFT_KIND));
}
/** 동의를 시작할 수 있는가 — 릴레이(CP 가 앱을 쥔다) 또는 이 게이트웨이가 앱을 안다. */
export async function microsoftReady(): Promise<boolean> {
  if (process.env.MICROSOFT_OAUTH_RELAY_URL?.trim()) return true;
  return !!(await loadMicrosoftClient());
}
/**
 * 연결 시작. 이미 토큰이 있어도 **항상 새 동의**를 연다([다시 연결]·계정 바꾸기가 정상 경로다 — 같은 슬롯을 덮어쓴다).
 *  prompt=select_account 라 이미 허용한 사람은 계정만 고르고 곧장 돌아온다(동의 화면이 다시 뜨지 않는다).
 */
export async function startMicrosoftConsent(memberId: string, actor?: string): Promise<ConsentStart> {
  await optionalAppGate.assertConnect();
  const nonce = crypto.randomBytes(16).toString(B64);
  const state = signState({ ...consentInitiator(memberId, actor), m: memberId, s: MICROSOFT_SERVER, k: "", n: nonce });
  const relay = process.env.MICROSOFT_OAUTH_RELAY_URL?.trim();
  if (relay) {
    const gatewayUrl = (await getOrgProfile()).gateway_url ?? "";
    return { authorized: false, state, authorizationUrl: relayStartUrl(relay, state, gatewayUrl) };
  }
  const client = await loadMicrosoftClient();
  if (!client) {
    throw new Error("Outlook 연결이 아직 준비되지 않았습니다 — 관리자가 Microsoft Entra 앱의 Client ID/Secret 을 조직 자격(kind microsoft_oauth, scope_key oauth:client)에 넣어야 합니다.");
  }
  return { authorized: false, state, authorizationUrl: buildMicrosoftAuthorizeUrl({ clientId: client.client_id, redirectUri: await callbackUrl(), state }) };
}
/**
 * ★ 관리자에게 보낼 «조직 전체 허용» 링크. 회사 계정은 Mail.Read·Calendars.Read 를 **본인이 허용할 수 없어서**
 *  (Microsoft 관리형 기본 동의 정책, 2025-11) 이 링크가 곧 «다음 한 걸음»이다. 연결을 누르기 **전부터** 화면에 둔다 —
 *  Microsoft 는 «관리자 승인 필요» 화면에서 사람을 멈춰 세우고 우리 콜백으로 안 돌려보내는 경우가 많다.
 *  · 매니지드: CP 의 고정 주소(`…/oauth/microsoft/admin-consent?gw=`) — 관리자는 라이블리 계정이 없어도 된다.
 *  · 직결: Microsoft adminconsent URL 을 바로 만든다(돌아오는 곳은 이 게이트웨이 콜백 — index.ts 가 admin_consent 를 받는다).
 *  null = 아직 앱이 없다(링크를 만들 수 없다). app 을 주면 그 파일 앱(원드라이브)의 권한을 허용하는 링크다 — 아웃룩과 권한이 다르다(#6921).
 */
export async function microsoftAdminConsentLink(tenant?: string | null, app?: "onedrive"): Promise<string | null> {
  const relay = process.env.MICROSOFT_OAUTH_RELAY_URL?.trim();
  if (relay) {
    const u = new URL(relayAdminConsentUrl(relay, (await getOrgProfile()).gateway_url ?? ""));
    if (tenant) u.searchParams.set("tenant", tenant);
    if (app) u.searchParams.set("app", app);
    return u.toString();
  }
  const client = await loadMicrosoftClient();
  if (!client) return null;
  //  state 는 **서명하지 않는다** — 돌아오는 쪽이 아무것도 저장하지 않고 «허용됐습니다» 한 장만 보여 주기 때문이다(부작용 0).
  //   관리자는 대개 이 워크스페이스 사람이 아니고, 링크는 며칠 뒤에 열릴 수도 있다(만료 state 로 막으면 안 된다).
  return buildMicrosoftAdminConsentUrl({ clientId: client.client_id, redirectUri: await callbackUrl(), state: MICROSOFT_ADMIN_STATE, tenant: tenant ?? undefined, scope: app && FILE_APPS[app].scopes.join(" ") });
}
/** 직결 관리자 허용의 state 표식 — 콜백이 «관리자 허용 복귀»를 알아본다(보안 경계 아님: 그 복귀는 아무것도 바꾸지 않는다). */
export const MICROSOFT_ADMIN_STATE = "lively-microsoft-admin-consent";

/**
 * 콜백이 error 로 돌아왔을 때 **Microsoft 연결이면** 사람에게 할 말과 다음 한 걸음(관리자 링크)을 만든다. 아니면 null(종전 문구).
 *  위조·만료 state 는 조용히 null — 그 경우엔 누구의 연결인지 모르니 특별한 안내를 할 근거가 없다.
 */
export async function describeMicrosoftConsentError(
  stateToken: string | null | undefined, error: string | null | undefined, description: string | null | undefined,
): Promise<{ text: string; adminLink: string | null } | null> {
  let p: StatePayload;
  try { p = verifyState(String(stateToken ?? "")); } catch { return null; }
  const oneDrive = p.s === FILE_APPS.onedrive.server;
  if (!isMicrosoftServer(p.s) && !oneDrive) return null;
  const kind = classifyMicrosoftAuthError(error, description);
  return {
    text: microsoftAuthErrorText(kind, description),
    adminLink: kind === "other" ? null : await microsoftAdminConsentLink(null, oneDrive ? "onedrive" : undefined).catch(() => null),
  };
}

/**
 * 연결이 저장된 직후 후처리 — **상위 계층이 꽂는다**(capabilities/outlook-connect.ts). 노션 onNotionInstalled 와 같은 이유:
 *  저장은 자격 계층의 일이고 «그래서 도구를 심는다»는 전달 계층의 일이라, 직접 부르면 순환 import 가 된다.
 *  ★ 도구(outlook_*)는 **첫 연결 때** 심는다 — 매니지드 CP 는 MCP 서버 행이 있는 묶음만 심어서(planPresetsToApply ⓑ)
 *   Outlook 도구가 저절로 생기지 않는다. 연결 전에 심으면 아무도 못 쓰는 도구가 AI 목록에 뜨는 것이고.
 */
export type MicrosoftInstalledHook = (memberId: string) => Promise<void>;
let microsoftInstalledHook: MicrosoftInstalledHook | null = null;
export function onMicrosoftInstalled(fn: MicrosoftInstalledHook): void { microsoftInstalledHook = fn; }

async function saveMicrosoftInstall(memberId: string, next: MicrosoftInstall, actor?: string): Promise<MicrosoftInstall> {
  await optionalAppGate.assertConnect();
  const owner = memberOwner(memberId);
  const cur = await getMemberSecret(owner, MICROSOFT_KIND, "");
  const merged = mergeMicrosoftTokens(microsoftInstallFromSlot(cur?.secret, cur?.meta), next);
  const slot = microsoftInstallToSlot(merged);
  await setMemberSecret(owner, MICROSOFT_KIND, slot.scopeKey, { secret: slot.secret, meta: slot.meta }, actor ?? "oauth");
  // 후처리는 **연결 저장을 막지 않는다** — 도구 심기가 실패해도 토큰은 저장됐고, 다음 연결·관리자 적용으로 풀린다.
  if (microsoftInstalledHook) {
    await microsoftInstalledHook(memberId).catch((e) =>
      logger.warn({ err: (e as Error)?.message }, "Outlook 연결 후 도구 준비 실패 — 연결은 저장됐습니다"));
  }
  await fireAppConnected("outlook", memberId);
  return merged;
}
async function finishMicrosoftConsent(p: StatePayload, code: string, actor?: string): Promise<void> {
  await optionalAppGate.assertConnect();
  const client = await loadMicrosoftClient();
  if (!client) throw new Error("Microsoft 앱이 없어 토큰을 교환할 수 없습니다(연결 도중 설정이 지워졌습니다).");
  const install = await exchangeMicrosoftCode({
    clientId: client.client_id, clientSecret: client.client_secret, code, redirectUri: await callbackUrl(), fetchFn: await gatewaySsrfFetch(),
  });
  await saveMicrosoftInstall(p.m, install, actor);
}
/** 릴레이 완료(#4211) — CP 가 Microsoft 와 교환한 토큰 응답 원문. state 검증·귀속·병합은 여기서(CP 는 통과만). */
export async function completeMicrosoftInstall(stateToken: string, tokenResponse: unknown, actor?: string): Promise<{ ok: true; memberId: string; email: string | null; account_type: string | null }> {
  const p = verifyRelayState(stateToken);
  if (!isMicrosoftServer(p.s)) throw new Error("이 state 는 Outlook 연결이 아닙니다");
  await optionalAppGate.assertConnect();
  const saved = await saveMicrosoftInstall(p.m, parseMicrosoftTokenResponse(tokenResponse), actor ?? "cp-relay");
  return unlessRetired({ ok: true, memberId: p.m, email: saved.email, account_type: (microsoftInstallToSlot(saved).meta.account_type as string | null) ?? null });
}

// ── 파일 앱 직결(#6921 원드라이브 · 드롭박스) — 앱마다 다른 것은 file-app-oauth.ts 의 표에 있고 여기는 한 벌이다.
const loadFileAppClient = (a: FileAppOAuth) => resolveFileAppClient(a, () => loadOAuthClient(a.clientKind));
/** 연결을 시작할 수 있는가 — 계정 서버가 중계하거나 이 게이트웨이가 앱을 안다. */
export async function fileAppReady(app: FileAppId): Promise<boolean> {
  const a = FILE_APPS[app];
  return !!fileAppRelay(a) || !!(await loadFileAppClient(a));
}
export async function startFileAppConsent(memberId: string, app: FileAppId): Promise<ConsentStart> {
  const a = FILE_APPS[app];
  const state = signState({ m: memberId, s: a.server, k: "", n: crypto.randomBytes(16).toString(B64) });
  const relay = fileAppRelay(a);
  if (relay) return { authorized: false, state, authorizationUrl: relayStartUrl(relay, state, (await getOrgProfile()).gateway_url ?? "") };
  const client = await loadFileAppClient(a);
  if (!client) throw new Error(`${a.label} 앱이 아직 등록되지 않았습니다. 관리자가 Client ID와 Secret을 조직 자격(kind ${a.clientKind}, scope_key oauth:client)에 넣어야 합니다.`);
  return { authorized: false, state, authorizationUrl: buildFileAppAuthorizeUrl(a, { clientId: client.client_id, redirectUri: await callbackUrl(), state }) };
}
/** 연결 직후 도구를 심는 고리 — 상위 계층이 꽂는다(onMicrosoftInstalled 와 같은 이유). */
let fileAppInstalledHook: ((app: FileAppId, memberId: string) => Promise<void>) | null = null;
export function onFileAppInstalled(fn: (app: FileAppId, memberId: string) => Promise<void>): void { fileAppInstalledHook = fn; }
async function saveFileAppInstall(a: FileAppOAuth, memberId: string, got: FileAppInstall, actor?: string): Promise<string | null> {
  const email = await fileAppEmail(a, got, await gatewaySsrfFetch());
  const slot = fileAppSlot({ ...got, email });
  //  이전 연결과 합치지 않는다 — 다른 계정으로 다시 연결했을 때 옛 계정의 갱신 토큰 · 표시가 섞이면 안 된다.
  await setMemberSecret(memberOwner(memberId), a.kind, "", slot, actor ?? "oauth");
  await fileAppInstalledHook?.(a.app, memberId).catch((e) => logger.warn({ err: (e as Error)?.message, app: a.app }, "파일 앱 연결 후 도구 준비 실패 — 연결은 저장됐습니다"));
  await fireAppConnected(a.app, memberId);
  return email;
}
async function finishFileAppConsent(a: FileAppOAuth, p: StatePayload, code: string, actor?: string): Promise<void> {
  const client = await loadFileAppClient(a);
  if (!client) throw new Error(`${a.label} 앱의 Client ID와 Secret이 없어 연결을 마칠 수 없습니다.`);
  await saveFileAppInstall(a, p.m, await exchangeFileAppCode(a, {
    clientId: client.client_id, clientSecret: client.client_secret, code, redirectUri: await callbackUrl(), fetchFn: await gatewaySsrfFetch(),
  }), actor);
}
/** 릴레이 완료 — 계정 서버가 교환한 토큰 응답 원문. 요청한 앱과 state 의 앱이 같아야 한다. */
export async function completeFileAppInstall(stateToken: string, tokenResponse: unknown, app: FileAppId, actor?: string): Promise<{ ok: true; memberId: string; email: string | null }> {
  const p = verifyRelayState(stateToken), a = FILE_APPS[app];
  if (fileAppByServer(p.s) !== a) throw new Error(`이 state 는 ${a.label} 연결이 아닙니다`);
  return unlessRetired({ ok: true, memberId: p.m, email: await saveFileAppInstall(a, p.m, parseFileAppTokens(a, tokenResponse), actor ?? "cp-relay") });
}

/**
 * 릴레이 완료(#2243 G) — CP 가 GitHub 과 교환한 토큰 응답 원문 + 설치 id. state 검증·귀속은 여기서.
 *
 *  ⚠ 슬랙·노션·Linear 와 다른 점: GitHub 은 **토큰과 설치가 서로 다른 것**이다.
 *   · 토큰(user token) → 그 사람 금고(github_pat). 도구 호출·자료 가져오기가 이걸 쓴다.
 *   · 설치(installation_id) → 조직 슬롯. «어느 저장소가 열렸나»가 여기서 나온다(clone·기본 범위).
 *  릴레이는 사용자가 고른 설치에 접근할 수 있음을 확인하고 두 값을 함께 보낸다.
 *  파싱·판정은 직결 경로와 **같은 함수**(parseGithubTokenResponse)를 쓴다. 두 경로가 갈리면 조용히 어긋난다.
 */
export async function completeGithubAppInstall(
  stateToken: string, tokenResponse: unknown, installationId: string | null, actor?: string,
): Promise<{ ok: true; memberId: string; saved: { token: boolean; installation: boolean } }> {
  const p = verifyRelayState(stateToken);
  if (!isGithubAppServer(p.s)) throw new Error("이 state 는 GitHub 연결이 아닙니다");
  // 설치만 하고 돌아온 콜백으로는 계정 연결도 수집도 시작할 수 없다.
  if (!tokenResponse) throw new Error("깃허브 계정 사용 승인이 필요합니다.");
  const tokens = parseGithubTokenResponse(tokenResponse);
  const inst = String(installationId ?? "").trim();
  if (!/^[1-9][0-9]*$/.test(inst)) throw new Error("깃허브에서 가져올 계정을 선택해 주세요.");
  const bundle: OAuthTokens = {
    access_token: tokens.access_token, token_type: tokens.token_type,
    ...(tokens.expires_in !== undefined ? { expires_in: tokens.expires_in } : {}),
    ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
    ...(tokens.scope !== undefined ? { scope: tokens.scope } : {}),
  };
  await saveGithubAccount(p, bundle, inst, actor ?? "cp-relay");
  await fireAppConnected("github", p.m, p.chooseRepos);
  return unlessRetired({ ok: true, memberId: p.m, saved: { token: true, installation: true } });
}

/** 릴레이 완료(#2247) — CP 가 Linear 와 교환한 토큰 응답 원문. state 검증·귀속은 여기서. */
export async function completeLinearAppInstall(stateToken: string, tokenResponse: unknown, actor?: string): Promise<{ ok: true; memberId: string }> {
  const p = verifyRelayState(stateToken);
  if (!isLinearAppServer(p.s)) throw new Error("이 state 는 Linear 연결이 아닙니다");
  await saveLinearAppInstall(p.m, parseLinearTokenResponse(tokenResponse), actor);
  return unlessRetired({ ok: true, memberId: p.m });
}

/**
 * 릴레이 완료(#1881 T5) — CP 가 슬랙과 교환한 `oauth.v2.access` 응답 원문을 들고 온다. state 는 이 게이트웨이가 서명한 것이라
 *  위조·만료·멤버 귀속을 여기서 검증한다(CP 는 통과만 시킨다). 슬랙 직결 서버가 아니면 거부.
 */
export async function completeSlackInstall(stateToken: string, access: unknown, actor?: string): Promise<{ ok: true; memberId: string; serverName: string; team_id: string | null }> {
  const p = verifyRelayState(stateToken);
  const srv = await loadProxyServer(p.s);
  if (!isSlackOAuthKind(srv.authKind)) throw new Error(`'${p.s}' 는 슬랙 연결 창구가 아닙니다`);
  const install = parseSlackAccessResponse(access);
  await saveSlackInstall(p, srv.authKind, install, actor);
  return unlessRetired({ ok: true, memberId: p.m, serverName: p.s, team_id: install.team?.id ?? null });
}

/** 로그인이 끝난 자리는 모두 이것을 지난다 — 로그인하는 사이에 물러난 에이전트면 방금 저장한 계정을 지우고 알린다(#6818). 사람의 로그인에는 하는 일이 없다. */
async function unlessRetired<T extends { memberId: string }>(done: T): Promise<T> {
  const { dropAccountsIfRetired } = await import("../../v6/record/agent-member.js");
  if (await dropAccountsIfRetired(done.memberId)) throw new Error("로그인하는 사이에 물러난 에이전트라 이 계정을 저장하지 않았습니다");
  return done;
}

// 동의 개시 — PKCE·서명 state 로 authorization URL 생성(브라우저 오픈용). 이미 토큰 있으면 authorized:true.
export async function startConsent(memberId: string, serverName: string, actor?: string): Promise<ConsentStart> {
  // #1881 G2 구글 직결 — MCP 서버 행이 없으므로 loadProxyServer 앞에서 갈라야 한다(노션 공개 통합과 같은 규약).
  if (isGoogleServer(serverName)) return startGoogleConsent(memberId, GOOGLE_DEFAULT_SERVICES, actor);
  if (isMicrosoftServer(serverName)) return startMicrosoftConsent(memberId, actor); // #4211 Outlook — 서버 행 없음(구글과 같은 규약)
  const fileApp = fileAppByServer(serverName);
  if (fileApp) return startFileAppConsent(memberId, fileApp.app); // #6921 원드라이브 · 드롭박스
  const srv = await loadProxyServer(serverName);
  if (isConnectAccount(srv.authKind, serverName)) await optionalAppGate.assertConnect();
  const redirectUrl = await callbackUrl();
  if (isSlackOAuthKind(srv.authKind)) return startSlackConsent(memberId, serverName, srv, redirectUrl, actor);
  const provider = new VaultOAuthProvider({ memberId, serverName, authKind: srv.authKind, tokenScopeKey: srv.scopeKey, redirectUrl, clientName: srv.clientName, scope: srv.scope, actor });
  const res = await auth(provider, { serverUrl: srv.url, scope: srv.scope, fetchFn: await gatewaySsrfFetch() });
  if (res === "AUTHORIZED") return { authorized: true }; // 유효 토큰 이미 있음
  if (!provider.authorizationUrl) throw new Error("authorization URL 생성 실패");
  return { authorized: false, authorizationUrl: provider.authorizationUrl.toString(), state: provider.state() };
}
// 콜백 완료 — state 검증 → code→token 교환 → 멤버 vault 저장. serverName·memberId·scopeKey 는 state 에서 복원.
export async function finishConsent(
  stateToken: string, code: string, actor?: string,
  //  extra — 상류가 code 말고 더 실어 보내는 값. GitHub 은 설치 직후 콜백에 installation_id 를 함께 준다
  //  (그 값이 있어야 나중에 installation token 을 찍을 수 있다). 다른 상류엔 없으므로 선택 인자로 둔다.
  extra?: { installationId?: string | null },
): Promise<{ ok: true; memberId: string; serverName: string }> {
  const p = verifyState(stateToken); // 위변조/만료 검증(HMAC)
  assertConsentWorkspace(p, currentTenant());
  if (isGithubAppServer(p.s)) { // #1881 G5 GitHub App — MCP 서버 행 없음(도구는 REST), 설치 정보도 함께 저장
    await finishGithubAppConsent(p, code, extra?.installationId ?? null, actor);
    return unlessRetired({ ok: true, memberId: p.m, serverName: p.s });
  }
  if (isNotionPublicServer(p.s)) { // #1881 N2 노션 공개 통합 — MCP 서버 행 없음, Basic 교환
    await finishNotionPublicConsent(p, code, actor);
    return unlessRetired({ ok: true, memberId: p.m, serverName: p.s });
  }
  if (isLinearAppServer(p.s)) { // #2247 Linear 직결(라이블리 앱) — MCP 서버 행 없음, form 교환, PKCE 없음
    await finishLinearAppConsent(p, code, actor);
    return unlessRetired({ ok: true, memberId: p.m, serverName: p.s });
  }
  if (isMicrosoftServer(p.s)) { // #4211 Outlook 직결 — MCP 서버 행 없음, form 교환(client_secret), PKCE 없음
    await finishMicrosoftConsent(p, code, actor);
    return unlessRetired({ ok: true, memberId: p.m, serverName: p.s });
  }
  const fileApp = fileAppByServer(p.s);
  if (fileApp) { // #6921 원드라이브 · 드롭박스
    await finishFileAppConsent(fileApp, p, code, actor);
    return unlessRetired({ ok: true, memberId: p.m, serverName: p.s });
  }
  if (isGoogleServer(p.s)) { // #1881 G2 구글 직결 — MCP 서버 행 없음, form 교환 + PKCE
    try {
      await finishGoogleConsent(p, code, actor);
    } finally {
      // 1회용 verifier 정리 — 실패·예외 경로에서도 고아를 남기지 않는다(표준 경로와 같은 규율).
      await deleteMemberSecret(memberOwner(p.m), GOOGLE_KIND, PKCE_SCOPE).catch(() => { /* best-effort */ });
    }
    return unlessRetired({ ok: true, memberId: p.m, serverName: p.s });
  }
  const srv = await loadProxyServer(p.s);
  const redirectUrl = await callbackUrl();
  if (isSlackOAuthKind(srv.authKind)) { // #1881 슬랙 직결 — PKCE 없음, 교환·저장은 finishSlackConsent
    await finishSlackConsent(p, srv, code, redirectUrl, actor);
    return unlessRetired({ ok: true, memberId: p.m, serverName: p.s });
  }
  const provider = new VaultOAuthProvider({ memberId: p.m, serverName: p.s, authKind: srv.authKind, tokenScopeKey: p.k, redirectUrl, state: stateToken, actor });
  try {
    if (isConnectAccount(srv.authKind, p.s)) await optionalAppGate.assertConnect();
    const res = await auth(provider, { serverUrl: srv.url, authorizationCode: code, fetchFn: await gatewaySsrfFetch() });
    if (res !== "AUTHORIZED") throw new Error("토큰 교환 실패");
    const done = await unlessRetired({ ok: true as const, memberId: p.m, serverName: p.s });
    await fireServerConsented(p.s, p.m);
    return done;
  } finally {
    // 성공/실패 무관 1회용 PKCE verifier 정리(리뷰 #1 — 실패·예외 경로에서도 고아 방지).
    await provider.invalidateCredentials("verifier").catch(() => { /* best-effort */ });
  }
}

/**
 * 콜백 처리(fn)를 연결을 시작한 워크스페이스(state 의 w) 문맥에서 돈다. 콜백은 브라우저가 고정 주소로 돌아오는 요청이라
 *  워크스페이스 신호가 없고, 그대로 두면 primary 에서 돌아 둘째 워크스페이스에만 있는 서버·프로필을 못 찾는다.
 *  등록부 모드가 아니면 등록부를 찾지 않는다 — 매니지드 배포에는 등록부 표가 없다.
 */
export async function withConsentWorkspace<T>(
  stateToken: string, fn: () => Promise<T>,
  deps: { lookup?: (slug: string) => Promise<{ id: string; slug: string } | null>; env?: NodeJS.ProcessEnv } = {},
): Promise<T> {
  let p: StatePayload;
  try { p = verifyState(stateToken); } catch { return fn(); }
  const w = p.w;
  const cur = currentTenant();
  if (!w) { assertConsentWorkspace(p, cur); return fn(); }
  if (cur) {
    assertConsentWorkspace(p, cur);
    return fn();
  }
  const env = deps.env ?? process.env;
  if (!registryModeActive(env) || managedMode(env)) return fn();
  const ws = await (deps.lookup ?? lookupWorkspace)(w);
  if (!ws) throw new Error(`연결을 시작한 워크스페이스 '${w}' 를 찾지 못했습니다 — 연결을 처음부터 다시 시작하세요.`);
  const t: TenantContext = { id: ws.id, slug: ws.slug };
  assertConsentWorkspace(p, t);
  return withTenant(t, fn);
}

// 동의 취소/거부/실패(콜백 error 경로 등) 시 임시 PKCE verifier 정리 — state 만으로. 위조/만료 state 는 조용히 무시(무해).
export async function abandonConsent(stateToken: string): Promise<void> {
  let p: StatePayload;
  try {
    p = verifyState(stateToken);
    assertConsentWorkspace(p, currentTenant());
  } catch { return; }
  if (isNotionPublicServer(p.s) || isLinearAppServer(p.s) || isMicrosoftServer(p.s) || fileAppByServer(p.s)) return; // 노션 공개 통합·Linear 앱·Microsoft — PKCE 슬롯이 없어 정리할 것도 없다
  if (isGoogleServer(p.s)) { // #1881 G2 구글 직결 — PKCE 를 쓰므로 취소 경로에서도 verifier 를 지운다
    await deleteMemberSecret(memberOwner(p.m), GOOGLE_KIND, PKCE_SCOPE).catch(() => { /* best-effort */ });
    return;
  }
  try {
    const srv = await loadProxyServer(p.s);
    const provider = new VaultOAuthProvider({ memberId: p.m, serverName: p.s, authKind: srv.authKind, tokenScopeKey: p.k, redirectUrl: await callbackUrl(), state: stateToken });
    await provider.invalidateCredentials("verifier");
  } catch { /* best-effort */ }
}
