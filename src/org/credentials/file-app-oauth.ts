// 파일 앱 직결 OAuth(#6921) — 원드라이브 · 드롭박스. 앱마다 다른 것은 아래 표 한 줄이고, 시작 · 교환 · 저장 · 갱신은 함께 쓴다.
//  새 파일 앱을 붙일 때 이 표에 한 줄을 더하면 연결(oauth-broker) · 갱신(oauth-proxy-auth) · 수집기의 토큰(resumable/member-token)이 함께 된다.
//
//  · 권한은 읽기만이다. 매니지드는 계정 서버(lvly-cloud control/src/fileapprelay.ts)가 동의 화면을 여는데, 그쪽이 **같은 범위**를 따로 갖고 있다 —
//    여기를 바꾸면 거기도 바꾼다(중계는 테넌트가 보낸 범위를 받지 않는다).
//  · 원드라이브는 아웃룩과 같은 Microsoft 앱을 쓰지만 **칸(kind)과 범위가 따로다.** 아웃룩의 범위에 파일 권한을 더하면 이미 연결한 사람의
//    갱신이 새 권한 때문에 막히고, 메일 권한의 관리자 허용을 못 받는 회사는 파일도 못 붙인다. 그래서 아웃룩의 칸은 건드리지 않는다.
//  · PKCE 는 쓰지 않는다 — 두 앱 모두 client_secret 으로 교환한다(microsoft-oauth 머리말과 같은 판단).
import type { FetchLike } from "./slack-oauth.js";
import { decodeMicrosoftIdToken, MICROSOFT_AUTHORIZE_URL, MICROSOFT_KIND, MICROSOFT_TOKEN_URL } from "./microsoft-oauth.js";

export type FileAppId = "onedrive" | "dropbox";
export interface FileAppOAuth {
  app: FileAppId;
  label: string;
  /** 구성원 금고의 칸. */
  kind: string;
  /** state.s 에 실리는 예약 이름 — MCP 서버 행이 아니다(드롭박스의 AI 커넥터 «dropbox» 와 겹치지 않게 -app 을 붙인다). */
  server: string;
  /** 앱의 Client ID/Secret 이 사는 칸(gateway 소유 oauth:client). */
  clientKind: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: readonly string[];
  /** 인가 주소에 더 붙는 값. */
  authorizeParams: Readonly<Record<string, string>>;
  /** 토큰 교환에도 범위를 보내나(Microsoft 는 요구, 드롭박스는 받지 않는다). */
  scopeInExchange: boolean;
  env: { clientId: string; clientSecret: string; relay: string };
}

export const FILE_APPS: Readonly<Record<FileAppId, FileAppOAuth>> = {
  onedrive: {
    app: "onedrive", label: "원드라이브", kind: "onedrive_oauth", server: "onedrive-app", clientKind: MICROSOFT_KIND,
    authorizeUrl: MICROSOFT_AUTHORIZE_URL, tokenUrl: MICROSOFT_TOKEN_URL,
    scopes: ["openid", "profile", "email", "offline_access", "https://graph.microsoft.com/User.Read", "https://graph.microsoft.com/Files.Read"],
    authorizeParams: { response_mode: "query", prompt: "select_account" },   // consent 를 강제하면 관리자가 허용한 회사에서 막힌다
    scopeInExchange: true,
    env: { clientId: "MICROSOFT_OAUTH_CLIENT_ID", clientSecret: "MICROSOFT_OAUTH_CLIENT_SECRET", relay: "ONEDRIVE_OAUTH_RELAY_URL" },
  },
  dropbox: {
    app: "dropbox", label: "드롭박스", kind: "dropbox_oauth", server: "dropbox-app", clientKind: "dropbox_oauth",
    authorizeUrl: "https://www.dropbox.com/oauth2/authorize", tokenUrl: "https://api.dropboxapi.com/oauth2/token",
    scopes: ["account_info.read", "files.metadata.read", "files.content.read"],
    authorizeParams: { token_access_type: "offline" },   // 없으면 4시간 뒤 끊긴다(갱신 토큰이 오지 않는다)
    scopeInExchange: false,
    env: { clientId: "DROPBOX_OAUTH_CLIENT_ID", clientSecret: "DROPBOX_OAUTH_CLIENT_SECRET", relay: "DROPBOX_OAUTH_RELAY_URL" },
  },
};
export const FILE_APP_LIST: readonly FileAppOAuth[] = Object.values(FILE_APPS);
export const fileAppByServer = (server: string | null | undefined): FileAppOAuth | undefined => FILE_APP_LIST.find((a) => a.server === String(server ?? "").toLowerCase());
export const fileAppByKind = (kind: string | null | undefined): FileAppOAuth | undefined => FILE_APP_LIST.find((a) => a.kind === kind);
export const fileAppRelay = (a: FileAppOAuth, env: NodeJS.ProcessEnv = process.env): string | null => env[a.env.relay]?.trim() || null;

export function buildFileAppAuthorizeUrl(a: FileAppOAuth, p: { clientId: string; redirectUri: string; state: string }): string {
  const u = new URL(a.authorizeUrl);
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("scope", a.scopes.join(" "));
  for (const [k, v] of Object.entries(a.authorizeParams)) u.searchParams.set(k, v);
  u.searchParams.set("state", p.state);
  return u.toString();
}

/** AI 도구가 자격을 못 찾았을 때 할 말 — 누를 단추를 말한다(microsoftToolAuthHint 와 같은 역할). */
export function fileAppToolAuthHint(authKind: string | null | undefined): string | null {
  const a = fileAppByKind(authKind);
  return a ? `${a.label} 연결이 없습니다. [가져오기 ▸ ${a.label}]에서 연결하세요.` : null;
}

export interface FileAppInstall { access_token: string; refresh_token: string; expires_at: number | null; scope: string; email: string | null; account_id: string | null }
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** 토큰 응답 → 저장할 것. 갱신 토큰이 없으면 실패다 — 몇 시간 뒤 말없이 끊기는 연결을 만들지 않는다. */
export function parseFileAppTokens(a: FileAppOAuth, j: unknown, nowSec = Math.floor(Date.now() / 1000)): FileAppInstall {
  const r = (j ?? {}) as Record<string, unknown>;
  const err = str(r.error);
  if (err) {
    const code = /AADSTS\d+/.exec(String(r.error_description ?? ""))?.[0];
    throw new Error(err === "invalid_grant" ? `${a.label} 로그인 시간이 지났습니다. 다시 연결하세요.` : `${a.label} 토큰 교환 실패: ${err}${code ? ` (${code})` : ""}`);
  }
  const access = str(r.access_token), refresh = str(r.refresh_token);
  if (!access) throw new Error(`${a.label}에서 토큰을 받지 못했습니다. 다시 연결하세요.`);
  if (!refresh) throw new Error(`${a.label}에서 갱신 토큰을 받지 못했습니다. 다시 연결하세요.`);
  const ttl = Number(r.expires_in);
  return {
    access_token: access, refresh_token: refresh, scope: str(r.scope) ?? "",
    expires_at: Number.isFinite(ttl) && ttl > 0 ? nowSec + Math.floor(ttl) : null,
    email: decodeMicrosoftIdToken(str(r.id_token)).email, account_id: str(r.account_id),
  };
}

export async function exchangeFileAppCode(a: FileAppOAuth, p: { clientId: string; clientSecret: string; code: string; redirectUri: string; fetchFn?: FetchLike }): Promise<FileAppInstall> {
  const res = await (p.fetchFn ?? fetch)(a.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code", client_id: p.clientId, client_secret: p.clientSecret, code: p.code, redirect_uri: p.redirectUri,
      ...(a.scopeInExchange ? { scope: a.scopes.join(" ") } : {}),
    }).toString(),
  });
  let j: unknown;
  try { j = await res.json(); } catch { throw new Error(`${a.label} 토큰 응답을 읽지 못했습니다(HTTP ${res.status})`); }
  return parseFileAppTokens(a, j);
}

/** 연결한 계정의 이메일 — 화면이 «어느 계정으로 붙었나» 를 보여 준다. Microsoft 는 id_token 에 들어 있고 드롭박스는 물어야 한다. 실패해도 연결은 된다. */
export async function fileAppEmail(a: FileAppOAuth, i: FileAppInstall, fetchFn: FetchLike = fetch as FetchLike): Promise<string | null> {
  if (i.email || a.app !== "dropbox") return i.email;
  try {
    const res = await fetchFn("https://api.dropboxapi.com/2/users/get_current_account", { method: "POST", headers: { authorization: `Bearer ${i.access_token}`, "content-type": "application/json" }, body: "null" });
    return res.ok ? str(((await res.json()) as { email?: unknown }).email) : null;
  } catch { return null; }
}

/** 금고에 넣을 모양 — 토큰은 암호문(secret)에만, meta 에는 만료(epoch 초) · 범위 · 계정 표시만. */
export function fileAppSlot(i: FileAppInstall): { secret: string; meta: Record<string, unknown> } {
  return {
    secret: JSON.stringify({ access_token: i.access_token, token_type: "Bearer", scope: i.scope, refresh_token: i.refresh_token }),
    meta: { ...(i.expires_at ? { expires_at: i.expires_at } : {}), scope: i.scope, account_email: i.email, account_id: i.account_id, via: "file_app_oauth" },
  };
}

/** 앱의 클라이언트 — 중계(매니지드)면 플랫폼 것이 먼저다(발급한 앱으로만 갱신된다). 직결이면 금고가 먼저. */
export async function resolveFileAppClient(
  a: FileAppOAuth, vaultClient: () => Promise<{ client_id: string; client_secret?: string } | null>, env: NodeJS.ProcessEnv = process.env,
): Promise<{ client_id: string; client_secret: string } | null> {
  const id = env[a.env.clientId]?.trim(), secret = env[a.env.clientSecret]?.trim();
  const platform = id && secret ? { client_id: id, client_secret: secret } : null;
  if (platform && fileAppRelay(a, env)) return platform;
  const v = await vaultClient().catch(() => null);
  return v?.client_id && v.client_secret ? { client_id: v.client_id, client_secret: v.client_secret } : platform;
}
