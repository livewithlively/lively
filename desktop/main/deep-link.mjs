// 앱을 여는 주소 `lively://…` (#5965) — 웹의 «앱에서 열기» 가 초대·재설정·워크스페이스를 앱으로 넘기는 길.
//
//  모양은 계정 서버(lvly-cloud control/src/appgate.ts appLink)와 **같은 한 벌**이다 — 두 곳이 갈리면 버튼이 조용히 아무 일도 안 한다:
//   lively://invite/<초대 코드>      초대 확인 화면으로
//   lively://reset?t=<재설정 표>     새 비밀번호 화면으로
//   lively://open[?ws=<워크스페이스>] 앱만 연다(ws 가 있으면 그 워크스페이스로)
//
//  ⚠ 이 주소는 **아무 웹 페이지나 만들 수 있다**. 그래서 여기서 하는 일은 «읽어서 모양을 강제» 까지다:
//   · 값은 정해진 꼴(초대 코드 · 서명 표 글자 · UUID)만 통과시킨다 — 그 밖은 통째로 버린다(null).
//   · 주소가 스스로 무언가를 승인하지 못한다. 초대는 확인 화면을 띄울 뿐이고, 합류는 사람이 앱에서 [승인하고 계속] 을 눌러야 일어난다.
//  ⚠ 순수 모듈이다(Electron·네트워크 없음) — main.mjs 는 받은 문자열을 여기 넘기고 결과로 화면만 고른다.

export const DEEP_LINK_SCHEME = "lively";

/** 초대 코드의 정본 꼴 — `lvi-xxxx-xxxx-xxxx-xxxx`(혼동 문자 0·1 없음). 계정 서버 invites.ts 와 같다. */
const INVITE_CODE = /^lvi-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/;
/** 사람이 붙여 넣은 글(메일 링크 · 앱 링크 · 코드만 · 띄어 쓴 코드)에서 코드를 찾는다. 뒤에 글자가 더 붙었으면 코드가 아니다. */
const INVITE_IN_TEXT = /lvi[-\s]*([a-z2-9]{4})[-\s]*([a-z2-9]{4})[-\s]*([a-z2-9]{4})[-\s]*([a-z2-9]{4})(?![a-z2-9])/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 서명 표(`<값>.<만료>.<서명>`)에 올 수 있는 글자만. 길이는 서버가 받는 상한(800)에 맞춘다. */
const TOKEN = /^[A-Za-z0-9._-]{16,800}$/;
const MAX_LINK = 2000;

/** 붙여 넣은 글 → 초대 코드(소문자 정본) 또는 null. 서버의 parseInviteInput 과 같은 판정이다. */
export function parseInviteInput(raw) {
  if (typeof raw !== "string") return null;
  const m = INVITE_IN_TEXT.exec(raw.slice(0, MAX_LINK));
  return m ? `lvi-${m[1]}-${m[2]}-${m[3]}-${m[4]}`.toLowerCase() : null;
}

/**
 * `lively://…` 한 줄을 읽는다.
 * @returns {{kind:"invite", code:string} | {kind:"reset", token:string} | {kind:"open", ws:string|null} | null}
 */
export function parseDeepLink(raw) {
  if (typeof raw !== "string" || raw.length > MAX_LINK) return null;
  const s = raw.trim();
  if (!s.toLowerCase().startsWith(DEEP_LINK_SCHEME + "://")) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== DEEP_LINK_SCHEME + ":" || u.username || u.password || u.port) return null;
  const where = u.hostname.toLowerCase();
  const path = u.pathname.replace(/\/+$/, "");
  if (where === "invite") {
    let code;
    try { code = decodeURIComponent(path.replace(/^\//, "")).toLowerCase(); } catch { return null; }
    return INVITE_CODE.test(code) ? { kind: "invite", code } : null;
  }
  if (path) return null;   // reset · open 은 경로가 없다 — 모르는 꼴은 버린다
  if (where === "reset") {
    const t = u.searchParams.get("t") || "";
    return TOKEN.test(t) ? { kind: "reset", token: t } : null;
  }
  if (where === "open") {
    const ws = u.searchParams.get("ws");
    if (ws === null || ws === "") return { kind: "open", ws: null };
    return UUID.test(ws) ? { kind: "open", ws: ws.toLowerCase() } : null;
  }
  return null;
}

/**
 * 실행 인자에서 앱 주소를 찾는다(Windows·Linux — OS 가 주소를 인자로 붙여 앱을 띄운다. 두 번째 실행도 같다).
 *  읽을 수 있는 첫 주소 하나만 — 인자에 섞인 다른 글은 보지 않는다.
 */
export function deepLinkFromArgv(argv) {
  for (const a of Array.isArray(argv) ? argv : []) {
    if (typeof a !== "string" || !a.toLowerCase().startsWith(DEEP_LINK_SCHEME + "://")) continue;
    const link = parseDeepLink(a);
    if (link) return link;
  }
  return null;
}
