// 계정 서버의 앱 창구 `/app/v1/*` (#5965) — 이 앱이 쓰는 것은 **둘**이다.
//
//  종전(#5965 1차): 초대 확인 · 가입 · 로그인 · 최초 승인까지 앱 화면에서 했다(이 파일이 그 흐름 전체였다).
//  이제(2026-12-07 «창은 하나»): 가입 · 초대 · 로그인은 **웹(브라우저)** 이 한다. 앱은 그 결과만 넘겨받는다 —
//   · exchange  브라우저의 로그인을 넘겨받는다. 웹의 «앱에서 열기» 가 `lively://open?…&code=<코드>` 로 준 코드를
//               계정 세션으로 바꾼다(한 번만 쓰이고 5분 뒤 죽는다). 앱은 그 세션을 자기 쿠키로 심는다.
//   · grant     워크스페이스 화면의 «이 컴퓨터 설정» 이 그 워크스페이스의 게이트웨이 주소와 멤버 토큰을 받는다(계정 세션 쿠키로).
//               새 워크스페이스가 아직 준비 중이면 기다린다.
//
//  서버 계약(lvly-cloud control/src/appfirst.ts · apphandoff.ts) — POST JSON, 실패는 { ok:false, reason, message }:
//   /app/v1/exchange  { code, code_verifier? }         → { account_session, session_cookie:"lvly_sid", expires_in, account:{email,name}, workspaces:[{id,name,state,last_entered_at}] }
//                                                        401 bad_code(틀림 · 이미 씀 · 기한 지남)
//   /app/v1/grant     (계정 세션 쿠키) { workspace_id } → { gateway_url, token, workspace }
//                                                        401 app_session · 404 workspace · 503 provisioning|error
//
//  ⚠ 넘겨받기 코드 · 계정 세션 · 멤버 토큰은 메인 프로세스 밖으로 나가지 않는다(화면 · 로그 · 오류 문장 어디에도 싣지 않는다).
//  ⚠ 순수 모듈이다(fetch · 시계 · 대기를 주입받는다) — 분기를 네트워크 없이 표로 시험한다(app-first.test.mjs).

import { normGateway } from "./device-login.mjs";

/** 계정 서버의 세션 쿠키 이름(lvly-cloud control/src/session.ts SESSION_COOKIE) — 앱이 읽고 심는 이름은 이것 하나다. */
export const ACCOUNT_COOKIE = "lvly_sid";

export const GRANT_POLL_MS = 4000;
export const GRANT_WAIT_MS = 8 * 60 * 1000;   // 새 워크스페이스 준비는 보통 1~3분 — 그보다 넉넉히 기다리고, 넘으면 [다시 시도] 를 준다
export const GRANT_GLITCH_MAX = 5;            // 준비 중이 아닌 실패(끊김 · 5xx)를 연달아 이만큼 넘기면 멈춘다
/** 서버가 계정 세션의 수명을 말하지 않았을 때 쿠키에 줄 수명 — 수명 없는 쿠키는 앱을 끄면 사라져 매번 다시 로그인하게 된다. */
export const SESSION_FALLBACK_S = 30 * 24 * 3600;
export const SESSION_MAX_S = 400 * 24 * 3600;  // 브라우저 엔진의 쿠키 수명 상한

/**
 * **순수** — 계정 세션 쿠키의 만료 시각(초). 언제나 유한하다(세션 쿠키로 심지 않는다).
 *  수명의 진짜 판정은 서버의 서명이 한다 — 여기 값은 «이 앱이 쿠키를 언제까지 들고 있나» 일 뿐이다.
 */
export function sessionCookieExpiry(expiresIn, nowMs) {
  const ttl = Number.isFinite(expiresIn) && expiresIn > 0 ? Math.min(Math.floor(expiresIn), SESSION_MAX_S) : SESSION_FALLBACK_S;
  return Math.floor(nowMs / 1000) + ttl;
}

const NET = "서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도하세요.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 넘겨받기 코드의 꼴 — deep-link.mjs 와 같은 한 벌(거기서 걸렀어도 서버로 보내기 직전에 한 번 더 본다). */
const HANDOFF_CODE = /^[A-Za-z0-9_-]{43}$/;

const str = (v, max = 400) => (typeof v === "string" ? v.slice(0, max) : "");

async function post(fetchImpl, url, body, headers) {
  let res, text;
  try {
    res = await fetchImpl(url, {
      method: "POST", headers: { "content-type": "application/json", ...(headers || {}) }, body: JSON.stringify(body),
      ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(20_000) } : {}),
    });
    text = await res.text();
  } catch { return { status: 0, body: null }; }
  let json = null;
  try { json = JSON.parse(text); } catch { /* 비-JSON(프록시 오류 화면 등) */ }
  return { status: res.status, body: json && typeof json === "object" && !Array.isArray(json) ? json : null };
}
const okBody = (r) => r.status === 200 && r.body && r.body.ok === true;

/**
 * 브라우저의 로그인을 넘겨받는다 — 코드 하나를 계정 세션으로 바꾼다.
 *  실패 사유: "bad_code"(틀림 · 이미 씀 · 기한 지남 · 꼴이 아님 — 서버에 보내지 않는다) · "network"(못 닿음 · 5xx) · "bad"(답이 계약과 다름).
 *  ⚠ 돌려주는 값 어디에도 코드가 없다 — 부른 쪽이 결과를 기록해도 코드가 새지 않는다.
 *  verifier 를 주면 함께 보낸다 — 앱의 [브라우저에서 로그인](#6004 browser-login.mjs)이 받은 코드는 그 challenge 에 묶여 있어 verifier 없이는 안 바뀐다.
 * @param {{ base:string, code:string, verifier?:string, fetchImpl:Function }} o
 * @returns {Promise<{ok:true, session:{name:string, value:string, expiresIn:number|null}, account:{email:string|null, name:string|null}, workspaces:Array<{id:string, name:string, state:string, last_entered_at:string|null}>} | {ok:false, reason:"bad_code"|"network"|"bad"}>}
 */
export async function exchangeCode({ base, code, verifier, fetchImpl }) {
  if (typeof code !== "string" || !HANDOFF_CODE.test(code)) return { ok: false, reason: "bad_code" };
  const root = String(base || "").replace(/\/+$/, "");
  const r = await post(fetchImpl, root + "/app/v1/exchange", typeof verifier === "string" && verifier ? { code, code_verifier: verifier } : { code });
  if (!okBody(r)) {
    if (r.status === 0 || r.status >= 500) return { ok: false, reason: "network" };
    return { ok: false, reason: r.status === 200 ? "bad" : "bad_code" };
  }
  const value = str(r.body.account_session, 4000);
  //  쿠키 이름은 이 앱이 읽는 이름과 같아야 한다 — 서버가 다른 이름을 말하면 계약이 어긋난 것이다(조용히 심으면 «로그인했는데 안 됨» 이 된다).
  const named = r.body.session_cookie;
  if (!value || /[\s;,]/.test(value) || (named !== undefined && named !== ACCOUNT_COOKIE)) return { ok: false, reason: "bad" };
  const acc = r.body.account && typeof r.body.account === "object" ? r.body.account : {};
  const list = Array.isArray(r.body.workspaces) ? r.body.workspaces : [];
  return {
    ok: true,
    session: { name: ACCOUNT_COOKIE, value, expiresIn: Number.isFinite(r.body.expires_in) ? r.body.expires_in : null },
    account: { email: str(acc.email, 320) || null, name: str(acc.name, 120) || null },
    workspaces: list.filter((w) => w && typeof w === "object" && UUID.test(str(w.id, 64)))
      .map((w) => ({ id: w.id.toLowerCase(), name: str(w.name, 120), state: str(w.state, 40), last_entered_at: isoOrNull(w.last_entered_at) })),
  };
}

/**
 * 계정 서버가 준 마지막 입장 시각(ISO 글) → ISO 글 또는 null. 글이 아니거나 읽을 수 없으면 null(옛 서버는 이 칸을 주지 않는다).
 *  이 값으로 넘겨받은 직후 «마지막에 들어간 곳» 을 고른다(account-workspace.pickWorkspace) — 계정 홈 화면이 없어진 뒤(2026-12-10)의 규칙이다.
 */
function isoOrNull(v) {
  if (typeof v !== "string" || !v || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * 그 워크스페이스의 게이트웨이 주소와 멤버 토큰을 받는다(계정 세션 쿠키로). 준비 중이면 기다린다.
 *  기다리는 사이 부른 쪽이 그만두면(o.cancelled — 로그아웃 · 다른 계정) reason "cancelled" 로 멈춘다 — 받은 토큰을 돌려주지 않는다.
 * @param {{ base:string, session:{name?:string, value:string}, workspaceId:string, fetchImpl:Function, sleep:(ms:number)=>Promise<void>, now?:()=>number, cancelled?:()=>boolean, onWait?:(why:"provisioning"|"retry")=>void }} o
 * @returns {Promise<{ok:true, gateway:string, token:string, workspace:string} | {ok:false, reason:"session"|"workspace"|"error"|"network"|"slow"|"bad"|"cancelled", error:string}>}
 */
export async function grantToken({ base, session, workspaceId, fetchImpl, sleep, now = Date.now, cancelled, onWait }) {
  const root = String(base || "").replace(/\/+$/, "");
  const dead = () => typeof cancelled === "function" && cancelled() === true;
  const CANCELLED = { ok: false, reason: "cancelled", error: "" };
  const wsId = str(workspaceId, 64);
  if (!session || !session.value || !UUID.test(wsId)) return { ok: false, reason: "session", error: "다시 로그인해 주세요." };
  const deadline = now() + GRANT_WAIT_MS;
  let glitches = 0;
  for (;;) {
    const r = await post(fetchImpl, root + "/app/v1/grant", { workspace_id: wsId }, { cookie: `${session.name || ACCOUNT_COOKIE}=${session.value}` });
    if (dead()) return CANCELLED;
    if (okBody(r)) {
      const gateway = normGateway(str(r.body.gateway_url, 400));
      if (!/^https?:\/\/[^\s"'`;|&$()<>\\]+$/i.test(gateway) || typeof r.body.token !== "string" || !r.body.token)
        return { ok: false, reason: "bad", error: "서버 응답이 올바르지 않습니다. 다시 시도해 주세요." };
      return { ok: true, gateway, token: r.body.token, workspace: str(r.body.workspace, 120) };
    }
    const reason = str(r.body && r.body.reason, 40);
    const message = str(r.body && r.body.message, 600);
    if (r.status === 401) return { ok: false, reason: "session", error: message || "다시 로그인해 주세요." };
    if (r.status === 403 || r.status === 404 || r.status === 410) return { ok: false, reason: "workspace", error: message || "그 워크스페이스를 열 수 없습니다." };
    if (r.status === 503 && reason === "error") return { ok: false, reason: "error", error: message || "워크스페이스에 문제가 있어 운영팀이 확인하고 있습니다." };
    const waiting = r.status === 503 && reason === "provisioning";
    if (waiting) glitches = 0;
    else if (++glitches > GRANT_GLITCH_MAX) return { ok: false, reason: "network", error: r.status === 0 ? NET : (message || `서버가 정상 응답하지 않습니다. (HTTP ${r.status})`) };
    if (now() >= deadline) return { ok: false, reason: "slow", error: "워크스페이스 준비가 예상보다 오래 걸립니다. 잠시 뒤 다시 시도해 주세요." };
    if (typeof onWait === "function") onWait(waiting ? "provisioning" : "retry");
    await sleep(GRANT_POLL_MS);
    if (dead()) return CANCELLED;
  }
}
