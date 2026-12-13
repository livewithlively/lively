// 휴대폰 푸시 알림의 계약 (#6197) — **서버가 짓고 · 계정 서버가 옮기고 · 휴대폰 앱이 읽는** 한 통의 모양.
//
// ── 흐름 ─────────────────────────────────────────────────────────────────────
//   워크스페이스 게이트웨이(src/push)  →  계정 서버(lvly-cloud push*.ts)  →  APNs · FCM  →  휴대폰 앱(mobile/src)
//   ① 게이트웨이가 사건을 고른다 — 데스크톱 배너와 **같은 함수**(notify.mjs 의 streamEvent · pickPersonEvents)로.
//   ② 같은 사건을 이 파일의 pushAlertOf 가 «알림 한 통» 으로 짓는다. 문구도 데스크톱 배너와 같은 함수(bannerFor)다 —
//      애플(부제 칸이 있다)과 안드로이드(없다)의 모양을 **둘 다** 지어 보낸다. 계정 서버는 문구를 고치지 않고 옮기기만 한다.
//   ③ 계정 서버는 target(화면 해시)을 그 워크스페이스의 입장 주소에 붙여 `url` 로 싣는다(입장 주소의 모양은 계정 서버만 안다).
//   ④ 휴대폰 앱은 눌린 알림의 data 에서 pushTapUrl 로 열 주소를 고른다 — 앱 안에서 열어도 되는 주소일 때만.
//
// ── 판(v) ───────────────────────────────────────────────────────────────────
//  모양을 바꾸면 PUSH_CONTRACT 를 올린다. 계정 서버와 앱은 모르는 판을 받으면 아는 칸만 쓴다(칸을 지우지 않고 더한다).
import { bannerFor, wsLabelOf, sessionHash, personLink, HASH_RE, NOTIFY } from "./notify.mjs";
import { isInAppUrl } from "./app-links.mjs";

export const PUSH_CONTRACT = 1;

/** 알림 한 통의 key 상한 — 계정 서버가 중복 억제 열쇠로 쓴다(사건마다 같은 값이어야 한다). */
export const PUSH_KEY_MAX = 200;

/**
 * 데스크톱 배너가 쓰는 사건(streamEvent · pickPersonEvents · diffSessions 의 결과) → 푸시 알림 한 통.
 *  묶음(planBanners 의 event:null)은 푸시로 보내지 않는다 — 푸시는 사건마다 한 통이고, 묶는 일은 휴대폰 OS 가 스레드로 한다.
 * @param {object} event `{kind, id?, key, name?, link?, title?, body?, ws?}`
 * @returns {null | {v:number, key:string, kind:string, target:string|null, thread:string|null,
 *   apple:{title:string, subtitle?:string, body:string}, android:{title:string, body:string}}}
 */
export function pushAlertOf(event) {
  if (!event || typeof event !== "object") return null;
  const kind = event.kind;
  if (kind !== NOTIFY.WAITING && kind !== NOTIFY.DONE && kind !== NOTIFY.PERSON) return null;
  const key = String(event.key || "").slice(0, PUSH_KEY_MAX);
  if (!key) return null;                                   // 열쇠가 없으면 계정 서버가 같은 사건을 두 번 보낼 수 있다
  //  세션 사건은 그 세션 화면 · 사람 알림은 서버가 준 화면(없으면 null — 앱은 그 워크스페이스만 연다. 가짜 링크를 만들지 않는다)
  const target = kind === NOTIFY.PERSON ? personLink(event.link) : sessionHash(event.id);
  const ws = wsLabelOf(event.ws);
  return {
    v: PUSH_CONTRACT,
    key,
    kind,
    target: target || null,
    thread: ws ? ws.slug : null,                             // 같은 워크스페이스의 알림을 휴대폰 알림센터에서 한 묶음으로
    apple: bannerFor(event, "ios"),
    android: bannerFor(event, "android"),
  };
}

/**
 * 계정 서버가 받은 알림을 **다시 본다**(순수) — 게이트웨이가 보낸 값이라도 모양이 아니면 보내지 않는다.
 *  문구는 줄이고(알림센터는 어차피 자른다 · APNs 한 통 4KB), 해시는 화면 해시 모양만 남긴다.
 * @returns {object|null}
 */
export function cleanPushAlert(raw) {
  if (!raw || typeof raw !== "object") return null;
  const key = typeof raw.key === "string" ? raw.key.trim().slice(0, PUSH_KEY_MAX) : "";
  if (!key) return null;
  const kind = raw.kind === NOTIFY.WAITING || raw.kind === NOTIFY.DONE || raw.kind === NOTIFY.PERSON ? raw.kind : null;
  if (!kind) return null;
  const text = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const a = raw.apple && typeof raw.apple === "object" ? raw.apple : {};
  const g = raw.android && typeof raw.android === "object" ? raw.android : {};
  const apple = { title: text(a.title, 120), body: text(a.body, 400) };
  const sub = text(a.subtitle, 120);
  if (sub) apple.subtitle = sub;
  const android = { title: text(g.title, 120), body: text(g.body, 400) };
  if (!apple.title && !apple.body) return null;
  if (!android.title && !android.body) return null;
  const target = typeof raw.target === "string" && HASH_RE.test(raw.target) ? raw.target : null;
  const thread = typeof raw.thread === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(raw.thread) ? raw.thread : null;
  return { v: PUSH_CONTRACT, key, kind, target, thread, apple, android };
}

/**
 * 휴대폰 앱 — 눌린 알림의 data → 앱 웹뷰가 열 주소(없으면 null: 앱은 지금 화면을 그대로 둔다).
 *  계정 서버가 싣는 `url` 만 본다. 앱 안에서 열어도 되는 주소(계정 서버 · 워크스페이스)일 때만 돌려준다 —
 *  알림이 위조돼도 앱 웹뷰가 남의 사이트를 우리 화면처럼 열지 않게.
 * @param {object} data  APNs userInfo 또는 FCM data
 * @param {{cloudUrl:string, accountUrl?:string}} cfg
 */
export function pushTapUrl(data, cfg) {
  const url = data && typeof data === "object" ? data.url : null;
  if (typeof url !== "string" || url.length > 2048) return null;
  return isInAppUrl(url, cfg) ? url : null;
}
