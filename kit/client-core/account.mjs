// 계정 서버(lvly-cloud) 와 앱 사이의 계약 — 데스크톱 앱 · 휴대폰 앱이 함께 쓴다 (#5430 → #6197).
//
//  앱의 로그인 주체는 **계정**이다(#5430 원준님: «앱을 계정이랑 연결해야지 특정 워크스페이스에 연결하는 게 아니라»).
//  로그인 뒤 어느 워크스페이스를 열지 · 계정 서버의 어떤 주소를 앱 창에서 받아 줄지 · 로그인이 풀렸다는 신호는 무엇인지 —
//  이 판정은 데스크톱이든 휴대폰이든 같아야 한다. 종전엔 desktop/main/account-workspace.mjs 에만 있었고 거기서 옮겨 왔다
//  (그 파일은 이제 여기를 다시 내보낸다).
//
//  ⚠ 순수 함수 · 상수만. 브라우저를 열고 · 쿠키를 심고 · HTTP 를 부르는 일은 각 앱(Electron · Capacitor)이 한다.

// ── 워크스페이스 입장 (#5430) ───────────────────────────────────────────────────

const WS_PATH_RE = /^\/ws\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/enter$/i;

// 계정 서버가 확인한 워크스페이스 입장만 앱 창으로 보낸다.
// 일반 외부 링크와 계정 서버의 다른 경로는 기존 브라우저 규칙을 따른다.
export function workspaceEnterRequest(raw, cloudOrigin) {
  let u;
  try { u = new URL(String(raw || "")); } catch { return null; }
  if (u.origin !== cloudOrigin || u.username || u.password || u.hash) return null;
  const m = WS_PATH_RE.exec(u.pathname);
  if (!m) return null;
  const to = u.searchParams.get("to");
  return { id: m[1], hash: to && to.length <= 500 && /^#\/[A-Za-z0-9_./?:=&%+-]+$/.test(to) ? to : null };
}

export function workspaceExchange(raw, cloudOrigin) {
  let u, cloud;
  try { u = new URL(String(raw || "")); cloud = new URL(cloudOrigin); } catch { return null; }
  if (u.protocol !== cloud.protocol || u.username || u.password || u.pathname !== "/api/ui/session/exchange" || !u.searchParams.get("code")) return null;
  // 운영: 테넌트는 <slug>.app.lvly.io. 개발: 같은 로컬 호스트의 별도 포트 허용.
  const local = cloud.hostname === "localhost" || cloud.hostname === "127.0.0.1";
  if (local ? u.hostname !== cloud.hostname :
    (u.port !== cloud.port || !u.hostname.endsWith(`.${cloud.hostname}`) ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(u.hostname.slice(0, -(cloud.hostname.length + 1))))) return null;
  return { exchangeUrl: u.href, gatewayUrl: u.origin, uiUrl: `${u.origin}/ui/` };
}

export function accountHomeNavigation(raw, cloudOrigin) {
  try {
    const u = new URL(String(raw || ""));
    return u.origin === cloudOrigin && !u.username && !u.password && u.pathname === "/home";
  } catch { return false; }
}

/**
 * 워크스페이스 창이 **계정 서버의 로그인 화면**에 다다랐나 — 계정 세션이 죽었다는 신호다(만료 · 웹에서 로그아웃).
 *  앱에는 그 화면을 쓰지 않는다(로그인은 브라우저에서 한다 — #5965 2026-12-07). 앱은 이걸 보고 자기 로그인 화면으로 바꾼다.
 *  @param {string} raw 창이 싣는 주소
 *  @param {string|string[]} cloudOrigins 계정 서버 출처 — 하나(데스크톱: 기계 주소) 또는 여럿(휴대폰: 기계 주소 · 계정 주소, #6051 으로 나뉜 뒤 로그아웃은 계정 주소에 떨어질 수 있다)
 */
export function accountLoginNavigation(raw, cloudOrigins) {
  const origins = Array.isArray(cloudOrigins) ? cloudOrigins : [cloudOrigins];
  try {
    const u = new URL(String(raw || ""));
    return origins.includes(u.origin) && !u.username && !u.password && u.pathname === "/login";
  } catch { return false; }
}

const WS_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wsId = (v) => (typeof v === "string" && WS_ID.test(v) ? v.toLowerCase() : null);

/**
 * **순수** — 로그인 뒤 어느 워크스페이스를 열지. 차례: 지정한 곳(wanted) → 지난번에 쓰던 곳(last) → 하나뿐인 곳 →
 *  여럿이면 계정 서버가 «마지막에 들어간 곳» 으로 적어 둔 곳(recent) → 없음(null — 워크스페이스가 없거나 목록을 못 물었다).
 *
 *  · list 는 계정 서버가 준 내 워크스페이스 목록이다. **모르면 null**(못 물었다) — 그땐 지난번 곳을 그대로 믿는다(틀렸으면 입장이 거절한다).
 *  · 목록을 아는데 지난번 곳이 거기 없으면(그 팀에서 빠졌다 · 다른 계정으로 바꿨다) 지난번 곳을 쓰지 않는다 — 남의 워크스페이스를 두드리지 않는다.
 *  · 여럿이면 `last_entered_at`(계정 서버가 입장 때마다 적는 시각 — lvly-cloud workspace_members)이 가장 늦은 곳, 그 기록이 하나도 없으면
 *    목록의 첫째. 2026-12-10 까지는 여기서 null 을 주고 계정 서버의 계정 홈(웹 화면 `/home`)을 창에 띄워 고르게 했다. 그 화면이 없어졌다 —
 *    계정 서버도 로그인 뒤 같은 규칙으로 보낸다(lvly-cloud signup.afterPasswordLogin). 다른 곳으로 옮기는 길은 워크스페이스 안의 전환 목록에 있다.
 *  · 꼴이 UUID 가 아닌 값은 없는 것으로 친다(파일 · 서버 응답이 깨졌어도 주소에 아무 글이나 싣지 않는다).
 * @param {{ wanted?:string|null, last?:string|null, list?:Array<{id:string, last_entered_at?:string|null}>|null }} o
 * @returns {{ id:string, from:"wanted"|"last"|"only"|"recent" } | null}
 */
export function pickWorkspace({ wanted = null, last = null, list = null } = {}) {
  const w = wsId(wanted);
  if (w) return { id: w, from: "wanted" };
  const rows = Array.isArray(list) ? list.map((x) => ({ id: wsId(x && x.id), at: enteredAt(x && x.last_entered_at) })).filter((r) => r.id) : null;
  const ids = rows ? [...new Set(rows.map((r) => r.id))] : null;
  const l = wsId(last);
  if (l && (!ids || ids.includes(l))) return { id: l, from: "last" };
  if (!ids || ids.length === 0) return null;
  if (ids.length === 1) return { id: ids[0], from: "only" };
  let best = rows[0];
  for (const r of rows) if (r.at > best.at) best = r;
  return { id: best.id, from: "recent" };
}

/** 입장 시각(ISO 글) → 밀리초. 없거나 읽을 수 없으면 -Infinity(기록 없음 — 어떤 기록보다 앞선다). */
function enteredAt(v) {
  if (typeof v !== "string" || !v) return -Infinity;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : -Infinity;
}

/** 지난번에 쓰던 워크스페이스 파일의 글 → { id, gateway } 또는 null. 손상된 파일은 «없음» 이다(비밀 없음 — id 와 주소뿐). */
export function parseLastWorkspace(text) {
  try {
    const j = JSON.parse(String(text || ""));
    const id = wsId(j && j.id);
    if (!id) return null;
    const gw = typeof j.gateway === "string" && /^https?:\/\/[^\s"'`;|&$()<>\\]+$/i.test(j.gateway) ? j.gateway.replace(/\/+$/, "") : null;
    return { id, gateway: gw };
  } catch { return null; }
}

/**
 * 계정 서버의 워크스페이스 입장 주소(순수) — `<계정 서버>/ws/<id>/enter[?to=<해시>]`.
 *  입장은 계정 서버가 멤버십을 확인하고 그 워크스페이스의 세션을 만들어 넘기는 문이다(#5430). 앱은 다른 워크스페이스로 갈 때
 *  늘 이 문을 지난다 — 워크스페이스 주소를 직접 열면 그곳 세션이 없을 때 로그인 화면에서 멈춘다.
 * @returns {string|null} id · 해시가 모양이 아니면 null(해시만 틀렸으면 해시 없이)
 */
export function enterUrl(base, id, hash = null) {
  const root = String(base || "").replace(/\/+$/, "");
  const w = wsId(id);
  if (!/^https?:\/\/[^\s/]+$/i.test(root) || !w) return null;
  const h = typeof hash === "string" && hash.length <= 500 && /^#\/[A-Za-z0-9_./?:=&%+-]+$/.test(hash) ? hash : null;
  return `${root}/ws/${w}/enter${h ? `?to=${encodeURIComponent(h)}` : ""}`;
}

// ── 휴대폰 앱 로그인 (#6197) ───────────────────────────────────────────────────
//  구글은 앱 안 웹뷰의 로그인을 막는다(disallowed_useragent — embed-real-browser-in-app-xfo-measured 실측). 그래서 휴대폰 앱도
//  데스크톱 앱의 [브라우저에서 로그인](#6004)과 같은 길을 간다 — 시스템 브라우저에서 로그인하고, 계정 서버가 PKCE challenge 에
//  묶은 한 번 쓰는 코드를 앱 주소(`lively://auth`)로 돌려보낸다. 데스크톱은 그 코드를 127.0.0.1 의 포트로 받고, 휴대폰은 앱 주소로 받는다 —
//  다른 것은 그 한 칸뿐이다(계정 서버 apphandoff.ts 의 코드 · REDEEM_SQL 을 그대로 쓴다).
//   ① 앱: verifier · challenge = S256(verifier) · state 를 만들고 시스템 브라우저로 `<계정 서버>/app/mobile-login?challenge=&state=` 를 연다.
//   ② 계정 서버: 로그인돼 있으면 곧장, 아니면 로그인 뒤 — challenge 에 묶인 코드를 만들어 `lively://auth?code=&state=` 로 보낸다.
//   ③ 앱: state 가 맞으면 웹뷰에서 `<계정 서버>/app/v1/mobile-session` 으로 폼을 보낸다(code · code_verifier · 이 설치의 신원).
//      계정 서버는 코드를 앱 세션으로 바꿔 **웹뷰에 쿠키로 심고**(HttpOnly — 스크립트가 못 읽는다), 이 설치를 그 계정에 묶고,
//      고른 워크스페이스의 입장 주소로 넘긴다(pickWorkspace 와 같은 차례).
//  ⚠ 코드는 verifier 없이 못 쓴다 — `lively://` 를 다른 앱이 가로채도 쓸모가 없다(RFC 8252 §8.1). verifier 는 앱 밖으로 나가지 않는다.

/** 앱 주소의 스킴 — 데스크톱 앱과 같은 값(계정 서버 appgate.appLinkScheme 의 운영값). 한 기기에 두 앱이 함께 깔리지 않는다. */
export const APP_LINK_SCHEME = "lively";
/** 계정 서버가 시스템 브라우저에서 받는 휴대폰 로그인 입구(lvly-cloud appdl.ts). */
export const MOBILE_LOGIN_PATH = "/app/mobile-login";
/** 웹뷰가 코드를 앱 세션 쿠키로 바꾸는 자리(폼 POST · lvly-cloud). */
export const MOBILE_SESSION_PATH = "/app/v1/mobile-session";
/** 이 설치의 푸시 열쇠를 바꾸는 자리 · 이 설치를 지우는 자리(설치 비밀로 부른다 — 로그인 쿠키가 없어도 된다). */
export const INSTALL_TOKEN_PATH = "/app/v1/installations/token";
export const INSTALL_REMOVE_PATH = "/app/v1/installations/remove";

const CODE_RE = /^[A-Za-z0-9_-]{43}$/;
const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
/** 설치 id — 앱이 처음 켜질 때 만든 UUID(v4 꼴). */
export const INSTALLATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** 설치 비밀 — 32바이트 base64url(43자). 계정 서버는 해시만 둔다. */
export const INSTALLATION_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

/** 시스템 브라우저로 여는 로그인 주소(순수). challenge · state 꼴이 아니면 null. */
export function mobileLoginUrl({ base, challenge, state }) {
  const root = String(base || "").replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+$/i.test(root) || !CHALLENGE_RE.test(String(challenge || "")) || !STATE_RE.test(String(state || ""))) return null;
  return `${root}${MOBILE_LOGIN_PATH}?${new URLSearchParams({ challenge, state })}`;
}

/**
 * 앱 주소(`lively://…`) 판정(순수).
 *  · `lively://auth?code=&state=` — 휴대폰 로그인의 ②. 코드 · state 꼴이 맞을 때만.
 *  · `lively://open[?ws=<id>]` — 브라우저의 «앱에서 열기». ⚠ 여기 실린 코드(code=)는 **쓰지 않는다** — challenge 에 묶이지 않은 코드라
 *    남이 만든 링크 하나로 이 휴대폰이 남의 계정에 로그인될 수 있다(로그인 위조). 앱을 앞으로 띄우고 그 워크스페이스로 갈 뿐이다.
 * @returns {{type:"auth", code:string, state:string} | {type:"open", ws:string|null} | null}
 */
export function parseAppLink(raw, scheme = APP_LINK_SCHEME) {
  //  `<스킴>://<자리>[/][?값]` 만 받는다 — `lively:auth`(// 없음) · 경로가 붙은 꼴 · 사용자 정보(`a@auth`)는 받지 않는다.
  //  ★ URL 에 맡기지 않고 직접 자른다: 비특수 스킴의 // 뒤를 호스트로 읽는 것은 URL 표준이지만, 옛 안드로이드 시스템 웹뷰(Chromium 124
  //   실측, 2026-12-14)는 host 를 빈 글로 · pathname 을 «//auth» 로 준다. 그 웹뷰에서 앱이 로그인 돌아오기를 말없이 버렸다(#6197).
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#@]*)\/?(\?[^#]*)?(?:#.*)?$/i.exec(String(raw || ""));
  if (!m || m[1].toLowerCase() !== scheme) return null;
  const where = m[2].toLowerCase();
  const q = new URLSearchParams((m[3] || "").slice(1));
  if (where === "auth") {
    const code = q.get("code") || "", state = q.get("state") || "";
    return CODE_RE.test(code) && STATE_RE.test(state) ? { type: "auth", code, state } : null;
  }
  if (where === "open") return { type: "open", ws: wsId(q.get("ws")) };
  return null;
}

/**
 * 두 글이 같은가 — 길이가 같으면 끝까지 다 견준다(state 비교가 앞부분만 맞춰 보는 시간 차로 새지 않게).
 *  Node 의 timingSafeEqual 이 없는 휴대폰 웹뷰에서도 같은 판정을 쓰려고 순수 JS 로 둔다.
 */
export function sameText(a, b) {
  const x = String(a ?? ""), y = String(b ?? "");
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}
