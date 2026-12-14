// 토큰으로 열린 앱 창을 **사람 로그인**으로 바꾸는 길(#6238 · 상민 2026-12-14 «1번 ㄱㄱ»).
//
//  왜: 앱 창이 `~/.lively/token` 으로 열리면 서버는 그 요청을 AI 와 가르지 못한다(같은 파일을 CLI · MCP 가 쓴다).
//   그래서 «사람만» 하는 일 — 이 컴퓨터를 암호 관리에 등록하기(src/vault/gate.ts REGISTER_NEEDS_SESSION) — 이 막힌다.
//   앱 창은 사람 로그인으로 열고, 토큰은 AI 도구용으로만 남긴다. 사람 로그인을 받는 곳은 둘이다:
//   · account — 매니지드(계정 서버 아래의 워크스페이스): 계정 서버의 [Lively 앱 열기](#6004 browser-login.mjs 그대로).
//               앱은 계정 판이 된다(계정의 모든 워크스페이스 — #5430).
//   · gateway — 셀프호스팅(회사 서버): 그 서버의 넘겨받기 입구(src/auth/desktop-login.ts). 브라우저 한 판은 browser-login.mjs 를
//               경로만 바꿔 쓴다. 받은 웹 세션(lively_sess)을 그 서버 주소의 쿠키로 심고, 앱 창은 토큰 없이 그 세션으로 연다.
//  ⚠ 회사 서버 입구는 언제나 브라우저의 [계속] 한 번을 거친다 — 앱이 연 탭과 이 컴퓨터의 다른 프로그램(AI 포함)이 연 탭이 똑같이 보여서다.
//  ⚠ 세션 값은 메인 프로세스 밖으로 나가지 않는다(화면 · 로그 · 오류 문장 어디에도 싣지 않는다).
//  ⚠ 순수 모듈이다(fetch 주입) — 갈림과 교환을 네트워크 없이 표로 시험한다(gateway-login.test.mjs).

/** 회사 서버의 넘겨받기 입구 — src/auth/desktop-login.ts DESKTOP_LOGIN_PATH 와 같은 값. */
export const GATEWAY_LOGIN_PATH = "/api/ui/desktop-login";
export const GATEWAY_EXCHANGE_PATH = "/api/ui/desktop-login/exchange";
/** 그 서버의 웹 세션 쿠키 이름(src/auth/sessions.ts COOKIE) — 앱이 심고 읽는 이름은 이것 하나다. */
export const GATEWAY_SESSION_COOKIE = "lively_sess";

const hostOf = (u) => { try { return new URL(String(u || "")).hostname.toLowerCase(); } catch { return ""; } };

/**
 * **순수** — 토큰으로 열린 앱의 사람 로그인을 어디서 받나. 계정 서버이거나 그 아래의 주소면 "account"(매니지드), 아니면 "gateway".
 *  주소를 읽을 수 없으면 null. 판정은 dropCloudCookies(main.mjs)의 «계정 서버와 그 아래 워크스페이스» 와 같은 규칙이다.
 */
export function upgradeRoute({ gatewayUrl, cloudUrl }) {
  const gw = hostOf(gatewayUrl);
  if (!gw) return null;
  const cloud = hostOf(cloudUrl);
  if (cloud && (gw === cloud || gw.endsWith(`.${cloud}`))) return "account";
  return "gateway";
}

const SESSION_RE = /^[^\s;,]{8,4000}$/;

/**
 * 회사 서버의 코드 + verifier → 그 서버의 웹 세션. 실패 사유: "bad_code"(틀림 · 이미 씀 · 기한 지남) · "network"(못 닿음 · 5xx) ·
 *  "not_here"(그 서버가 이 입구를 쓰지 않는다 — 옛 서버 · 매니지드) · "bad"(답이 계약과 다름).
 *  ⚠ 돌려주는 값 어디에도 코드가 없다.
 * @param {{ gateway:string, code:string, verifier:string, fetchImpl:Function }} o
 * @returns {Promise<{ok:true, session:{name:string, value:string, expiresIn:number|null}} | {ok:false, reason:string}>}
 */
export async function exchangeGatewayCode({ gateway, code, verifier, fetchImpl }) {
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(code)) return { ok: false, reason: "bad_code" };
  if (typeof verifier !== "string" || !verifier) return { ok: false, reason: "bad_code" };
  const root = String(gateway || "").replace(/\/+$/, "");
  let res, body = null;
  try {
    res = await fetchImpl(root + GATEWAY_EXCHANGE_PATH, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, code_verifier: verifier }),
      ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(20_000) } : {}),
    });
    try { const j = JSON.parse(await res.text()); body = j && typeof j === "object" && !Array.isArray(j) ? j : null; } catch { body = null; }
  } catch { return { ok: false, reason: "network" }; }
  if (res.status === 404) return { ok: false, reason: "not_here" };
  if (res.status >= 500) return { ok: false, reason: "network" };
  if (res.status !== 200 || !body || body.ok !== true) return { ok: false, reason: res.status === 200 ? "bad" : "bad_code" };
  const value = typeof body.session === "string" ? body.session : "";
  if (!SESSION_RE.test(value)) return { ok: false, reason: "bad" };
  return { ok: true, session: { name: GATEWAY_SESSION_COOKIE, value, expiresIn: Number.isFinite(body.expires_in) ? body.expires_in : null } };
}

/** 사람에게 보일 실패 문장 — 사유별로 한 줄. 값(코드 · 세션)은 싣지 않는다. */
export function upgradeErrorText(reason) {
  if (reason === "not_here") return "이 서버는 아직 이 로그인을 지원하지 않습니다. 관리자에게 서버를 최신 버전으로 올려 달라고 요청하세요.";
  if (reason === "network") return "서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도하세요.";
  if (reason === "port") return "이 컴퓨터에서 브라우저 로그인을 기다릴 수 없습니다. 앱을 다시 켠 뒤 시도하세요.";
  return "로그인 정보를 받지 못했습니다. 다시 시도하세요.";
}

/**
 * 그 회사 서버가 이 입구를 아나 — 브라우저를 열기 **전에** 본다(옛 서버면 탭에 404 만 남고 앱은 10분을 기다린다).
 *  GET /api/ui/auth-config 의 desktop_login 이 true 일 때만 true. 못 닿으면 "network".
 * @returns {Promise<true | "not_here" | "network">}
 */
export async function probeGatewayLogin({ gateway, fetchImpl }) {
  const root = String(gateway || "").replace(/\/+$/, "");
  try {
    const res = await fetchImpl(root + "/api/ui/auth-config", {
      method: "GET", headers: { accept: "application/json" },
      ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(10_000) } : {}),
    });
    if (res.status >= 500) return "network";
    let j = null;
    try { j = JSON.parse(await res.text()); } catch { j = null; }
    return res.status === 200 && j && j.desktop_login === true ? true : "not_here";
  } catch { return "network"; }
}
