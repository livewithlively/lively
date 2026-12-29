// http_proxy(B 어댑터)가 per-member OAuth 자격을 쓰게 하는 조각 (#1654).
//
//  왜 필요한가 — 금고 슬롯은 이미 맞다. OAuth 브로커도 `setMemberSecret(member:<id>, auth_kind, scope_key)` 로 저장하고
//  http_proxy 의 `resolveMemberSecret` 도 같은 키로 읽는다. 어긋나는 건 **꺼내 쓰는 방식** 둘뿐이다:
//   ① 저장 형식 — OAuth 는 토큰 묶음(OAuthTokens)을 통째로 JSON 으로 넣는다(encodeTokenBlob). 그대로 헤더에 실으면
//      `Authorization: Bearer {"access_token":…}` 이 나가 상류가 전부 거부한다. → access token 하나만 뽑아 싣는다.
//   ② 만료 — access token 은 보통 1시간이다. A 경로(MCP 프록시)는 SDK auth() 가 알아서 갱신하지만 B 엔 그 경로가 없다.
//      상류가 MCP 서버가 아니라 그냥 REST API 라(www.googleapis.com/drive/v3) 디스커버리할 곳도 없다.
//      → 발급처는 auth_kind 프리셋에서 얻고, 갱신 결과는 **금고에 다시 쓴다**(다음 호출이 또 만료 토큰을 쓰지 않게).
//
//  설계 원칙: 정적 토큰 경로는 한 글자도 바뀌지 않는다. 묶음으로 해석되지 않으면 그대로 통과시킨다(무회귀).
import crypto from "node:crypto";
import type { OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { decodeTokenBlob, encodeTokenBlob, tokenMeta, CLIENT_SCOPE, gatewaySsrfFetch } from "./oauth-broker.js";
import { listMemberSecretsPublic, memberOwner, updateGithubGrant, getMemberSecret, setMemberSecret, resolveMemberSecret, type MemberSecretResolved, type ResolveOpts } from "./member-secret-store.js";
import { presetOAuthTokenUrl } from "../delivery/mcp-server-presets.js";
import { GOOGLE_KIND, GOOGLE_LEGACY_KINDS, GOOGLE_TOKEN_URL, googleUnifiedKindFor } from "./google-oauth.js";
import { resolveGoogleOAuthClient, googleVaultReader } from "./google-token-source.js";
import { LINEAR_APP_KIND, LINEAR_TOKEN_URL } from "./linear-oauth.js";
import { relayOAuthClient, resolveOAuthAppClient } from "./platform-oauth-client.js";
import { GITHUB_APP_KIND, GITHUB_TOKEN_URL } from "./github-app.js";
import { MICROSOFT_KIND, MICROSOFT_TOKEN_URL, resolveMicrosoftOAuthClient } from "./microsoft-oauth.js";
import { FILE_APP_LIST, fileAppByKind, resolveFileAppClient } from "./file-app-oauth.js";
import { refreshUnderSlotLock, type SlotLockDeps } from "./oauth-refresh-lock.js";
import { logger } from "../../log.js";

/** 만료 여유(초) — 호출이 나가는 동안 만료돼 상류가 401 을 주는 것까지 막는다. */
export const EXPIRY_SKEW_SEC = 60;

/**
 * 이 자격이 만료됐는가. 판정 근거는 meta.expires_at(브로커의 tokenMeta 가 저장하는 epoch 초).
 *  ⚠ 판정 불가(필드 없음·숫자 아님)는 **만료 아님**이다 — 모르는 걸 만료로 단정하면 멀쩡한 토큰을 매 호출 갱신하고,
 *  갱신 수단이 없는 정적 토큰 커넥터까지 실패로 밀어낸다. 만료를 놓치면 상류가 401 로 알려주지만 그 반대는 자해다.
 */
export function isTokenExpired(meta: Record<string, unknown> | undefined, nowSec: number, skewSec = EXPIRY_SKEW_SEC): boolean {
  const raw = meta?.expires_at;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return false;
  //  ms 로 적힌 값도 받는다(#4211) — [Google 연결] 슬롯이 한동안 ms 를 적었다(google-oauth.googleInstallToSlot). 그 값을 초로 읽으면
  //   «만료 아님»이 영원히 참이라 갱신을 한 번도 안 한다. 1e11 초는 서기 5138년이라, 그보다 크면 ms 가 틀림없다(이미 연결한 사람 무재연결 구제).
  const sec = raw > 1e11 ? Math.floor(raw / 1000) : raw;
  return sec <= nowSec + skewSec;
}

/**
 * 갱신 응답을 기존 묶음에 병합. 구글은 refresh 응답에 refresh_token 을 **안 준다**(기존 것을 계속 쓰라는 뜻) —
 *  덮어쓰면 갱신 토큰이 사라져 1시간 뒤 영구 실패한다. 그래서 상류가 준 값만 얹고, 안 준 필드는 기존 값을 지킨다.
 */
export function mergeRefreshedTokens(prev: OAuthTokens, next: Partial<OAuthTokens>): OAuthTokens {
  return {
    ...prev,
    ...next,
    access_token: (next.access_token as string) ?? prev.access_token,
    refresh_token: next.refresh_token ?? prev.refresh_token,
  } as OAuthTokens;
}

/**
 * 토큰 발급처 해소 — 먼저 MCP 서버 프리셋(auth_kind 축의 SoT), 없으면 **직결 kind** 표(#1881).
 *  직결 kind 는 org_mcp_server 행이 없어 프리셋에서 못 찾는다. 구글 G2 가 첫 사례다: 도구 면은 이미 클래식 REST 인데
 *  인증 앵커만 Developer Preview 엔드포인트에 남아 있어 MCP 행 의존을 끊었기 때문이다.
 *  (슬랙 `slack_oauth`·노션 `notion_public` 은 이 경로를 안 탄다 — 슬랙은 토큰 회전 off 라 만료가 없고, 노션 갱신은 CP 프록시.)
 */
/** [GitHub 연결]이 남기는 사용자 토큰 묶음의 슬롯 kind — 8시간 만료·refresh 회전(github-app.ts). 갱신 발급처와 client 는 GitHub App 의 것. */
export const GITHUB_USER_TOKEN_KIND = "github_pat";
const DIRECT_OAUTH_TOKEN_URLS: Record<string, string> = {
  [GOOGLE_KIND]: GOOGLE_TOKEN_URL, [LINEAR_APP_KIND]: LINEAR_TOKEN_URL, [GITHUB_USER_TOKEN_KIND]: GITHUB_TOKEN_URL,
  [MICROSOFT_KIND]: MICROSOFT_TOKEN_URL, // #4211 — /common 끝점(회사·개인 계정 모두). 갱신마다 새 refresh_token 이 올 수 있다 → mergeRefreshedTokens 가 덮어쓴다
  ...Object.fromEntries(FILE_APP_LIST.map((a) => [a.kind, a.tokenUrl])),   // #6921 원드라이브 · 드롭박스
};
/** 갱신에 쓸 OAuth 클라이언트가 **다른 kind 의 슬롯**에 사는 경우 — github_pat 묶음은 GitHub App(github_app/oauth:client)이 발급한 것이라 그 client 로 갱신한다.
 *  ⚠ 이 표가 없으면 [GitHub 연결] 8시간 뒤 도구·수집기가 전부 «발급처를 모릅니다» 로 죽는다(2026-08-28 dev 실측, #2247 GitHub 수집기 첫 run). */
export const CLIENT_KIND_FOR: Record<string, string> = { [GITHUB_USER_TOKEN_KIND]: GITHUB_APP_KIND, ...Object.fromEntries(FILE_APP_LIST.map((a) => [a.kind, a.clientKind])) };
export function clientKindFor(authKind: string): string { return CLIENT_KIND_FOR[authKind] ?? authKind; }

export function oauthTokenUrlFor(authKind: string | null | undefined): string | undefined {
  if (!authKind) return undefined;
  return presetOAuthTokenUrl(authKind) ?? DIRECT_OAUTH_TOKEN_URLS[authKind];
}


/**
 * ★ 구글은 **구 kind 끼리도 서로 폴백한다**(2026-08-27 dev 실측이 만든 확장).
 *  종전엔 [자기 kind → 통합] 뿐이라, `google_drive_oauth` 로 붙어 있는 사람이 캘린더 도구를 부르면
 *  "자격 없음"이 났다 — 슬롯은 있는데 **다른 구 kind** 라서. "[Google 연결] 한 번으로 셋"이라는 약속이
 *  정작 기존 사용자에게만 성립하지 않던 자리다.
 *  구글이 아닌 kind 는 **추가 조회를 하지 않는다** — 엉뚱한 kind 를 뒤지면 자격 혼선이 난다.
 */
function googleAliasChain(authKind: string): string[] {
  const k = String(authKind ?? "").toLowerCase();
  const isGoogle = k === GOOGLE_KIND || !!googleUnifiedKindFor(k);
  if (!isGoogle) return [];
  return [GOOGLE_KIND, ...GOOGLE_LEGACY_KINDS].filter((x) => x !== k);
}

/**
 * OAuth 자격 해소 + 별칭 폴백. `resolveMemberSecret` 의 얇은 래퍼라 폴백 정책(allowFallback)은 그대로 따른다.
 *  ⚠ 반환된 `resolved.kind` 는 **실제로 잡힌 슬롯의 kind** 다 — 호출자는 갱신·클라이언트 조회에
 *   `tool.auth_kind` 가 아니라 이 값을 넘겨야 한다(안 그러면 구 클라이언트로 새 토큰을 갱신하려 든다).
 */
export type SecretResolver = (
  memberId: string | null | undefined, kind: string, opts: ResolveOpts,
) => Promise<MemberSecretResolved | null>;

export async function resolveOAuthMemberSecret(
  memberId: string | null | undefined, authKind: string, opts: ResolveOpts = {},
  resolve: SecretResolver = resolveMemberSecret,
): Promise<MemberSecretResolved | null> {
  // 기본 깃허브 도구는 선택한 앱 → 개인 호스트 토큰 → 개인 기본 칸 → 허용된 공용 칸 순서다.
  if (memberId && authKind === GITHUB_USER_TOKEN_KIND && !opts.scopeKey) {
    const mine = await resolve(memberId, authKind, { scopeKey: "", allowFallback: false });
    if (mine?.secret && mine.meta?.github_installation_id) return mine;
    const host = await resolve(memberId, authKind, { scopeKey: "github.com", allowFallback: false });
    if (host?.secret) return host;
    if (resolve === resolveMemberSecret) {
      const alias = (await listMemberSecretsPublic(memberOwner(memberId)))
        .find(r => r.kind === authKind && r.has_secret && r.scope_key.toLowerCase() === "github.com");
      if (alias) return resolve(memberId, authKind, { scopeKey: alias.scope_key, allowFallback: false });
    }
    if (mine?.secret || !opts.allowFallback) return mine;
  }
  const direct = await resolve(memberId, authKind, opts);
  if (direct?.secret) return direct;
  for (const kind of googleAliasChain(authKind)) {
    const via = await resolve(memberId, kind, { ...opts, scopeKey: "" });
    if (via?.secret) return via;
  }
  return direct;
}

/** 깃랩 도구 묶음이 부르는 곳 — 개인 토큰은 수집 때문에 이 이름의 칸에 저장된다(연결 스킬 · 브라우저 저장이 호스트를 칸 이름으로 쓴다). */
export const GITLAB_HOST = "gitlab.com";
/**
 * 도구 한 줄이 쓸 자격(#6921) — resolveOAuthMemberSecret 에 **깃랩의 칸 이름**을 더한다. 온보딩은 깃랩 토큰을 «gitlab.com» 칸에 넣는데 도구는
 *  이름 없는 칸을 보아, 토큰을 넣고도 «자격 없음» 이었다. 이름 없는 칸이 먼저이고(쓰던 사람의 동작 그대로), 없을 때만 그 칸을 본다.
 *  ⚠ 도구 주소의 호스트가 정확히 gitlab.com 일 때만 — 관리자가 주소를 회사 깃랩으로 바꾼 도구에 gitlab.com 토큰을 실어 보내지 않는다.
 */
export async function resolveToolSecret(
  memberId: string | null | undefined, tool: { auth_kind: string; auth_scope_key?: string | null; url?: string | null }, allowFallback: boolean,
  resolve: SecretResolver = resolveMemberSecret,
): Promise<MemberSecretResolved | null> {
  const scopeKey = tool.auth_scope_key ?? "";
  if (memberId && tool.auth_kind === "gitlab_pat" && !scopeKey && gitlabCom(tool.url)) {
    const mine = await resolve(memberId, tool.auth_kind, { scopeKey: "", allowFallback: false });
    if (mine?.secret) return mine;
    const host = await resolve(memberId, tool.auth_kind, { scopeKey: GITLAB_HOST, allowFallback: false });
    if (host?.secret) return host;
  }
  return resolveOAuthMemberSecret(memberId, tool.auth_kind, { scopeKey, allowFallback }, resolve);
}
export function gitlabCom(url: string | null | undefined): boolean {
  //  주소에 {인자} 가 든 도구가 있다 — 호스트 자리에는 없으므로 URL 이 그대로 읽는다. 못 읽으면 아니다.
  try { const u = new URL(String(url ?? "")); return u.protocol === "https:" && u.hostname.toLowerCase() === GITLAB_HOST && !u.port; } catch { return false; }
}

export interface OAuthClientInfo { client_id: string; client_secret?: string }

/** 갱신 경로의 부수효과 — 테스트가 갈아끼운다(네트워크·DB 없이 J 표를 전수 검증하려고). */
export interface ProxyAuthDeps {
  nowSec?: () => number;
  tokenUrlOf?: (authKind: string) => string | undefined;
  loadClient?: (authKind: string) => Promise<OAuthClientInfo | null>;
  postRefresh?: (tokenUrl: string, form: URLSearchParams) => Promise<{ status: number; ok: boolean; text: string }>;
  persist?: (owner: string, kind: string, scopeKey: string, tokens: OAuthTokens, prevMeta?: Record<string, unknown>) => Promise<void>;
  slotLock?: SlotLockDeps;
}

async function vaultClient(authKind: string): Promise<OAuthClientInfo | null> {
  const r = await getMemberSecret("gateway", clientKindFor(authKind), CLIENT_SCOPE);
  if (!r?.secret) return null;
  try {
    const ci = JSON.parse(r.secret) as OAuthClientInfo;
    return typeof ci?.client_id === "string" && ci.client_id ? ci : null;
  } catch { return null; }
}

/**
 * 갱신에 쓸 클라이언트. 대개 금고(gateway `<kind>/oauth:client`)지만 **플랫폼 소유 앱**으로 발급된 토큰은 다르다(#4211):
 *  매니지드는 CP 릴레이가 동의·교환을 대신해 테넌트 금고에 클라이언트가 **없다** — 그 kind 는 공유 게이트웨이 env 의
 *  플랫폼 클라이언트로 갱신해야 한다. 안 그러면 연결 1시간 뒤 «OAuth 클라이언트 정보가 없습니다» 로 도구가 전멸한다.
 *  규칙(릴레이면 플랫폼 먼저 · 직결이면 금고 먼저)은 kind 별 해소기가 갖는다.
 */
export function githubRefreshClient(env: NodeJS.ProcessEnv): OAuthClientInfo | null {
  return relayOAuthClient("GITHUB", env);
}

async function defaultLoadClient(authKind: string): Promise<OAuthClientInfo | null> {
  if (authKind === GITHUB_USER_TOKEN_KIND) return githubRefreshClient(process.env) ?? vaultClient(authKind);
  if (authKind === MICROSOFT_KIND) return resolveMicrosoftOAuthClient(() => vaultClient(authKind));
  //  [Linear 모아 두기](linear_app) — 액세스 토큰이 24시간이다. 이 줄이 없어 매니지드에서는 연결 다음 날 수집이 끊겼다(#6921).
  if (authKind === LINEAR_APP_KIND) return resolveOAuthAppClient("LINEAR", () => vaultClient(authKind));
  const fileApp = fileAppByKind(authKind);
  if (fileApp) return resolveFileAppClient(fileApp, () => vaultClient(authKind));
  //  [Google 연결](google_oauth) — 릴레이면 플랫폼 클라이언트(GOOGLE_OAUTH_CLIENT_*)가 먼저다(#4211). 종전엔 금고만 봐서 매니지드에선
  //   «OAuth 클라이언트 정보가 없습니다» 로 1시간 뒤 구글 도구가 끊겼다(플랫폼 클라이언트는 수집기 해소에만 걸려 있었다).
  //   구 kind(google_drive_oauth 등)는 그 kind 의 금고 client 로 발급된 토큰이라 종전대로 제 kind 를 본다.
  if (authKind === GOOGLE_KIND) return resolveGoogleOAuthClient(googleVaultReader);
  return vaultClient(authKind);
}

async function defaultPostRefresh(tokenUrl: string, form: URLSearchParams): Promise<{ status: number; ok: boolean; text: string }> {
  const f = await gatewaySsrfFetch(); // 토큰 교환도 SSRF 가드를 지난다(브로커 경로와 동일 구성)
  const res = await f(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form.toString(),
  });
  return { status: res.status, ok: res.ok, text: await res.text().catch(() => "") };
}

/**
 * 갱신 결과를 금고에 되쓴다. meta 는 **이전 meta 위에** 새 만료·범위를 얹는다(#4211) — setMemberSecret 은 meta 를 병합하지
 *  않고 통째로 바꾸므로, tokenMeta 만 넘기면 연결 때 적어 둔 표시 정보(어느 계정으로 붙었나·회사/개인)가 첫 갱신에 사라진다.
 *  토큰은 meta 에 없으므로(평문 금지 규약) 이전 meta 를 물려도 새는 것은 없다.
 */
export function refreshedMeta(prevMeta: Record<string, unknown> | undefined, tokens: OAuthTokens): Record<string, unknown> {
  return { ...(prevMeta ?? {}), ...tokenMeta(tokens) };
}
async function defaultPersist(owner: string, kind: string, scopeKey: string, tokens: OAuthTokens, prevMeta?: Record<string, unknown>): Promise<void> {
  await setMemberSecret(owner, kind, scopeKey, { secret: encodeTokenBlob(tokens), meta: refreshedMeta(prevMeta, tokens) }, "oauth-refresh");
}

/**
 * 만료된 묶음을 갱신한다. 실패는 전부 **명시적 에러** — 조용히 옛 토큰으로 진행하지 않는다(상류에서 401 로 터지면
 *  원인이 '자격 만료'인지 '권한 변경'인지 구분이 안 되고, 그 혼동이 이번 구글 403 진단을 몇 달 늦춘 것과 같은 종류다).
 */
async function refreshBlob(
  resolved: MemberSecretResolved, authKind: string, tokens: OAuthTokens, deps: ProxyAuthDeps,
): Promise<OAuthTokens> {
  const reconnect = "'내 자격'에서 이 커넥터를 다시 연결하세요.";
  if (!tokens.refresh_token) {
    // access_type=offline 픽스(#746, 2026-07-22) 이전 연결분 — 갱신 토큰 자체가 없다. 이미 죽은 연결이다.
    throw new Error(`자격이 만료됐고 갱신 토큰이 없습니다 — ${reconnect}`);
  }
  const tokenUrl = (deps.tokenUrlOf ?? oauthTokenUrlFor)(authKind);
  if (!tokenUrl) throw new Error(`자격이 만료됐는데 '${authKind}' 의 토큰 발급처를 모릅니다 — 관리자에게 프리셋 설정을 요청하세요.`);
  const client = await (deps.loadClient ?? defaultLoadClient)(authKind);
  if (!client) throw new Error(`자격이 만료됐는데 '${authKind}' 의 OAuth 클라이언트 정보가 없습니다 — 관리자에게 등록을 요청하세요.`);

  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
  if (client.client_secret) form.set("client_secret", client.client_secret);
  const res = await (deps.postRefresh ?? defaultPostRefresh)(tokenUrl, form);
  if (!res.ok) {
    if (authKind === GITHUB_USER_TOKEN_KIND) throw new Error(`깃허브 계정 갱신 실패(${res.status}) — ${reconnect}`);
    // 본문을 통째로 싣지 않는다 — 토큰 교환 실패 응답에 자격이 되비쳐 오는 상류가 있다. invalid_grant 면 갱신 토큰 폐기(재연결).
    throw new Error(`자격 갱신 실패(${res.status}) — ${res.text.slice(0, 160)}${res.text.length > 160 ? "…" : ""} / ${reconnect}`);
  }
  let next: Partial<OAuthTokens>;
  try { next = JSON.parse(res.text) as Partial<OAuthTokens>; }
  catch { throw new Error(`자격 갱신 응답을 해석할 수 없습니다 — ${reconnect}`); }
  if (typeof next.access_token !== "string" || !next.access_token) throw new Error(`자격 갱신 응답에 access_token 이 없습니다 — ${reconnect}`);

  const merged = mergeRefreshedTokens(tokens, next);
  if (authKind === GITHUB_USER_TOKEN_KIND && !deps.persist) {
    await updateGithubGrant(resolved, encodeTokenBlob(merged), refreshedMeta(resolved.meta, merged));
    return merged;
  }
  // 저장 실패는 호출을 막지 않는다 — 방금 받은 토큰은 유효하므로 이번 호출은 성공시키고, 다음 호출이 다시 갱신할 뿐이다.
  await (deps.persist ?? defaultPersist)(resolved.owner, resolved.kind, resolved.scope_key, merged, resolved.meta)
    .catch((err) => logger.warn({ err, kind: resolved.kind }, "갱신된 OAuth 토큰 저장 실패 — 이번 호출은 진행(다음 호출이 재갱신)"));
  return merged;
}

// 같은 갱신 토큰으로 갱신을 두 번 보내지 않는다. 갱신 토큰을 회전시키는 상류는 이미 쓴 갱신 토큰이 다시 오면 탈취로 보고 연결을
//  통째로 회수한다(갱신 토큰 회전의 재사용 탐지). 도구를 병렬로 부르면 만료된 묶음 하나로 갱신이 동시에 나가고,
//  갱신이 끝난 직후 옛 묶음을 읽은 호출도 같은 갱신 토큰을 들고 온다. 그래서 진행 중인 갱신을 나눠 쓰고, 성공한 결과는 잠시 기억한다.
//  프로세스 사이(blue-green 두 색)는 oauth-refresh-lock.ts 의 칸 잠금이 묶는다.
const REFRESH_REUSE_MS = 60_000;
const refreshFlights = new Map<string, Promise<OAuthTokens>>();

function refreshOnce(resolved: MemberSecretResolved, authKind: string, tokens: OAuthTokens, deps: ProxyAuthDeps): Promise<OAuthTokens> {
  if (!tokens.refresh_token) return refreshBlob(resolved, authKind, tokens, deps);
  const rt = crypto.createHash("sha256").update(tokens.refresh_token).digest("base64url");
  const key = [resolved.owner, resolved.kind, resolved.scope_key, rt].join("\u0000");
  const hit = refreshFlights.get(key);
  if (hit) return hit;
  const nowOf = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));
  const flight = refreshUnderSlotLock(resolved, tokens, (meta) => isTokenExpired(meta, nowOf()),
    (latest, latestTokens) => refreshBlob(latest, authKind, latestTokens, deps), deps.slotLock).then(
    (r) => { setTimeout(() => { if (refreshFlights.get(key) === flight) refreshFlights.delete(key); }, REFRESH_REUSE_MS).unref(); return r; },
    (e) => { refreshFlights.delete(key); throw e; },
  );
  refreshFlights.set(key, flight);
  return flight;
}

/** 시험 전용 — 갱신 묶음을 비운다. */
export function resetRefreshFlightsForTest(): void { refreshFlights.clear(); }

/**
 * 금고 해소 결과 → **헤더에 실제로 실을 값**. http_proxy 의 자격 해소 구간이 부른다.
 *  · 묶음이 아니면 그대로(정적 토큰 무회귀).
 *  · 묶음이면 access token 만. 만료면 갱신하고 금고에 다시 쓴다.
 */
export async function resolveProxyBearer(
  resolved: MemberSecretResolved, authKind: string, deps: ProxyAuthDeps = {},
): Promise<string> {
  const secret = resolved.secret ?? "";
  const tokens = decodeTokenBlob(secret);
  if (!tokens) return secret; // 정적 토큰(또는 묶음으로 해석 불가) — 종전 동작 그대로
  const nowSec = (deps.nowSec ?? (() => Math.floor(Date.now() / 1000)))();
  const fresh = isTokenExpired(resolved.meta, nowSec) ? await refreshOnce(resolved, authKind, tokens, deps) : tokens;
  const access = fresh.access_token;
  // 묶음으로 해석됐는데 access token 이 비어 있으면 빈 Bearer 가 나간다 — 상류는 401 로만 답하고 원인을 못 알려준다.
  if (typeof access !== "string" || !access) throw new Error(`'${authKind}' 자격에 access token 이 없습니다 — '내 자격'에서 다시 연결하세요.`);
  return access;
}
