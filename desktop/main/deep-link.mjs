// 앱을 여는 주소 `lively://…` (#5965) — 웹의 «앱에서 열기» 가 초대·재설정·워크스페이스를 앱으로 넘기는 길.
//
//  모양은 계정 서버(lvly-cloud control/src/appgate.ts appLink)와 **같은 한 벌**이다 — 두 곳이 갈리면 버튼이 조용히 아무 일도 안 한다:
//   lively://invite/<초대 코드>      브라우저의 초대 화면으로 넘긴다(가입 · 수락은 웹이 한다 — 2026-12-07 «창은 하나»)
//   lively://reset?t=<재설정 표>     브라우저의 새 비밀번호 화면으로 넘긴다
//   lively://open[?ws=<워크스페이스>][&code=<넘겨받기 코드>][&take=<a,b,c>]
//                                    앱을 연다. ws 가 있으면 그 워크스페이스로. code 가 있으면 브라우저의 로그인을 이 앱이 넘겨받는다
//                                    (계정 서버 /app/v1/exchange — 한 번만 쓰이고 5분 뒤 죽는 43자 코드).
//                                    take 가 있으면 워크스페이스 화면이 뜬 뒤 연결 화면(`#/connect?take=…`)으로 간다(#6065 — 웹에서 고른
//                                    가져올 것들을 앱이 이어받는다). 열쇠는 하나씩 꼴을 보고 틀린 것만 버린다(주소 전체를 버리지 않는다).
//
//  ⚠ 이 주소는 **아무 웹 페이지나 만들 수 있다**. 그래서 여기서 하는 일은 «읽어서 모양을 강제» 까지다:
//   · 값은 정해진 꼴(초대 코드 · 서명 표 글자 · UUID · 43자 base64url)만 통과시킨다 — 그 밖은 통째로 버린다(null) 또는 그 값만 버린다(code).
//   · 주소가 스스로 무언가를 승인하지 못한다. 코드는 계정 서버가 확인한 것만 로그인이 되고(추측으로 못 만든다), 초대 · 재설정은 브라우저로 갈 뿐이다.
//  ⚠ 넘겨받기 코드는 **기록하지도 화면에 보이지도 않는다**(로그 · 오류 문장 · 대화상자 어디에도). 이 모듈은 값을 거르기만 한다.
//  ⚠ 순수 모듈이다(Electron·네트워크 없음) — main.mjs 는 받은 문자열을 여기 넘기고 결과로 할 일만 고른다.

import { CHANNEL } from "./channel.mjs";

//  스킴은 채널이 정한다(#6074) — 운영 번들은 `lively`, 시험용 번들은 그 빌드에 박힌 스킴(운영 앱 옆에 깔려도 서로의 주소를 받지 않는다).
//   아래 주석 · 문서의 `lively://` 는 운영 스킴으로 적은 것이다.
export const DEEP_LINK_SCHEME = CHANNEL.scheme;

/** 초대 코드의 정본 꼴 — `lvi-xxxx-xxxx-xxxx-xxxx`(혼동 문자 0·1 없음). 계정 서버 invites.ts 와 같다. */
const INVITE_CODE = /^lvi-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/;
/** 사람이 붙여 넣은 글(메일 링크 · 앱 링크 · 코드만 · 띄어 쓴 코드)에서 코드를 찾는다. 뒤에 글자가 더 붙었으면 코드가 아니다. */
const INVITE_IN_TEXT = /lvi[-\s]*([a-z2-9]{4})[-\s]*([a-z2-9]{4})[-\s]*([a-z2-9]{4})[-\s]*([a-z2-9]{4})(?![a-z2-9])/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 서명 표(`<값>.<만료>.<서명>`)에 올 수 있는 글자만. 길이는 서버가 받는 상한(800)에 맞춘다. */
const TOKEN = /^[A-Za-z0-9._-]{16,800}$/;
/** 넘겨받기 코드(계정 서버 apphandoff.ts) — 32바이트의 base64url = 정확히 43자. 그 밖의 꼴은 서버에 보내지도 않는다. */
const HANDOFF_CODE = /^[A-Za-z0-9_-]{43}$/;
const MAX_LINK = 2000;
/** take 의 열쇠 하나(#6065) — 웹의 연결 화면이 아는 이름 꼴. 화면 주소(해시)로 들어가므로 이 글자만 통과시킨다. */
const TAKE_KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const TAKE_MAX = 12;
/** 로그인 · 계정 홈을 거치는 동안 take 를 들고 있는 시간 — 그 뒤엔 버린다(한참 뒤 엉뚱한 입장에서 연결 화면이 뜨지 않게). */
export const TAKE_TTL_MS = 10 * 60_000;

/** take 글 → 열쇠 목록. 꼴이 아닌 열쇠만 버리고, 중복은 한 번, 앞에서부터 TAKE_MAX 개. 없으면 []. */
export function parseTake(raw) {
  if (typeof raw !== "string" || !raw) return [];
  const out = [];
  for (const k of raw.split(",")) {
    const v = k.trim();
    if (TAKE_KEY.test(v) && !out.includes(v)) out.push(v);
    if (out.length >= TAKE_MAX) break;
  }
  return out;
}
/** 열쇠 목록 → 연결 화면 해시(`#/connect?take=a,b`). 열쇠를 다시 걸러서 만든다 — 비면 null(갈 곳 없음). */
export function takeHash(keys) {
  const ok = parseTake(Array.isArray(keys) ? keys.filter((k) => typeof k === "string" && !k.includes(",")).join(",") : "");
  return ok.length ? `#/connect?take=${ok.join(",")}` : null;
}

/** 붙여 넣은 글 → 초대 코드(소문자 정본) 또는 null. 서버의 parseInviteInput 과 같은 판정이다. */
export function parseInviteInput(raw) {
  if (typeof raw !== "string") return null;
  const m = INVITE_IN_TEXT.exec(raw.slice(0, MAX_LINK));
  return m ? `lvi-${m[1]}-${m[2]}-${m[3]}-${m[4]}`.toLowerCase() : null;
}

/**
 * `lively://…` 한 줄을 읽는다.
 * @returns {{kind:"invite", code:string} | {kind:"reset", token:string} | {kind:"open", ws:string|null, code:string|null, take:string[]} | null}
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
    //  코드는 꼴이 맞을 때만 싣는다 — 틀린 코드는 «코드 없음» 이다(주소 전체를 버리지 않는다: 워크스페이스 열기는 그대로 한다).
    const raw = u.searchParams.get("code");
    const code = typeof raw === "string" && HANDOFF_CODE.test(raw) ? raw : null;
    const take = parseTake(u.searchParams.get("take"));
    const ws = u.searchParams.get("ws");
    if (ws === null || ws === "") return { kind: "open", ws: null, code, take };
    return UUID.test(ws) ? { kind: "open", ws: ws.toLowerCase(), code, take } : null;
  }
  return null;
}

/**
 * **순수** — 초대 · 재설정 주소가 가리키는 브라우저 화면. 앱 안에는 그 화면이 없다(가입 · 수락 · 비밀번호는 웹이 한다).
 *  열기(open)나 모르는 꼴이면 null — 부른 쪽이 브라우저를 열지 않는다. 값은 parseDeepLink 가 이미 꼴을 강제한 것만 온다.
 * @returns {string|null}
 */
export function externalLinkUrl(link, cloud) {
  const base = String(cloud || "").replace(/\/+$/, "");
  if (!link || !/^https?:\/\//i.test(base)) return null;
  if (link.kind === "invite" && INVITE_CODE.test(String(link.code || ""))) return `${base}/invite/${link.code}`;
  if (link.kind === "reset" && TOKEN.test(String(link.token || ""))) return `${base}/reset?t=${encodeURIComponent(link.token)}`;
  return null;
}

/**
 * **순수** — `lively://open` 을 받았을 때 할 일(코드 교환을 **시도한 뒤**의 판정).
 *
 *  | 코드 | 교환   | 로그인(전)        | ws   | 할 일 |
 *  |------|--------|-------------------|------|-------|
 *  | 있음 | 성공   | 무관              | 있음 | 그 워크스페이스로("enter") |
 *  | 있음 | 성공   | 무관              | 없음 | 지난번 워크스페이스 → 하나뿐인 워크스페이스 → 계정 홈("home") — pick 이 고른다 |
 *  | 있음 | 실패   | 계정 로그인       | 있음 | 그 워크스페이스로(이미 로그인돼 있다 — 죽은 코드는 버린다) |
 *  | 있음 | 실패   | 로그인(계정 아님 포함) | 없음 | 앱만 연다("main") |
 *  | 있음 | 실패   | 회사 서버 로그인만 | 있음 | 앱만 연다(계정 세션이 없어 그 워크스페이스에 못 들어간다) |
 *  | 있음 | 실패   | 로그인 안 됨      | 무관 | 로그인 창 + 브라우저 로그인 자동 시작("signin", auto) — ws 는 로그인 뒤에 열게 들고 간다 |
 *  | 없음 | —      | 계정 로그인       | 있음 | 그 워크스페이스로(종전) |
 *  | 없음 | —      | 그 밖             | 무관 | 앱만 연다(종전 — 로그인 안 됐으면 로그인 창이 뜬다) |
 *
 *  take(#6065)는 이 판정에 들지 않는다 — 어느 줄이든 워크스페이스 화면이 뜨면 연결 화면(takeHash)으로 간다. 계정 홈 · 로그인 창을
 *  거치면 고른 워크스페이스에 들어갈 때까지(TAKE_TTL_MS 안) 들고 간다(main.mjs routeDeepLink).
 *
 * @param {{ hasCode:boolean, exchanged:boolean, ws:string|null, account:boolean, signedIn:boolean, pick:{id:string}|null }} o
 *   account = 계정 세션이 있나(교환이 성공했으면 그 뒤의 값) · signedIn = signedInOf · pick = ws 가 없을 때 고른 워크스페이스(account-workspace.pickWorkspace)
 * @returns {{do:"enter", id:string} | {do:"home"} | {do:"main"} | {do:"signin", ws:string|null, auto:true}}
 */
export function openLinkPlan({ hasCode, exchanged, ws, account, signedIn, pick }) {
  if (hasCode && exchanged) {
    if (ws) return { do: "enter", id: ws };
    return pick && pick.id ? { do: "enter", id: pick.id } : { do: "home" };
  }
  if (hasCode && !signedIn) return { do: "signin", ws: ws || null, auto: true };
  if (ws && account) return { do: "enter", id: ws };
  return { do: "main" };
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

/**
 * 넘겨받은 계정으로 이 앱의 로그인을 바꿔도 되나(#5965 격리 리뷰 — 로그인 고정).
 *  누구나 자기 계정으로 만든 `lively://open?code=…` 을 남에게 보낼 수 있다. 그 링크 하나로 **이미 다른 계정으로 로그인된 앱**이
 *  조용히 계정을 바꾸면, 그 사람의 파일 · 지시 · «이 컴퓨터 설정» 이 남의 워크스페이스로 간다. 그래서 바뀔 때는 사람에게 묻는다.
 *   "go"  그대로 심는다 — 계정 로그인이 없다(처음 로그인: 웹의 [라이블리 앱 열기] → 곧장 워크스페이스) · 지금 계정과 같은 이메일(대소문자 무시)
 *   "ask" 사람에게 묻는다 — 로그인돼 있는데 지금 계정을 모른다 · 다르다 · 새 계정의 이메일이 없다
 * @param {{ signedIn:boolean, current:string|null|undefined, next:string|null|undefined }} o  signedIn = 계정 세션이 있나
 * @returns {"go"|"ask"}
 */
export function accountSwitchPlan({ signedIn, current, next } = {}) {
  if (!signedIn) return "go";
  return sameAccount(current, next) ? "go" : "ask";
}

/** 두 이메일이 같은 계정인가(앞뒤 공백 · 대소문자 무시). 하나라도 모르면 같다고 하지 않는다. */
export function sameAccount(a, b) {
  const norm = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");
  return !!norm(a) && norm(a) === norm(b);
}
