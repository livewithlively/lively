// 암호 관리(#5918) — 사람이 라이블리 브라우저에서 **직접 로그인하면** «이 컴퓨터에 저장할까요?» 를 묻는 판정. 메인 프로세스만 쓴다.
//  원준 2026-12-06 «방금 로그인 했는데 왜 암호 관리 관련한거 안띄워?» — 그 전에는 AI 가 vault_save_ask 를 부를 때만 물었다.
//
//  흐름: 탭의 preload(desktop/preload/surface-login.cjs)가 사람이 [로그인] · Enter · 제출한 순간 아이디 · 비밀번호를 메인에 보낸다(seen) →
//   메인은 탭마다 잠시 들고 있다가 **로그인이 된 것 같을 때만** 묻는다:
//    · 그 탭이 다른 페이지로 갔고(did-navigate) 새 페이지에 비밀번호 칸이 없다(page) — 같은 로그인 화면이 다시 뜨면 실패로 보고 버린다
//    · 주소는 그대로인데(한 화면 앱) 비밀번호 칸이 화면에서 사라졌다(gone) — 틀려서 칸만 비운 것은 사라진 것이 아니다
//   값은 메인 메모리 → 앱 창(renderer/vault-save.html) → 키체인 파일로만 간다. 들고 있는 값은 시간이 지나면 sweep 이 지운다.
//  묻지 않는 때: 암호 관리가 꺼진 워크스페이스 · 이미 같은 값 · 사람이 «이 사이트는 묻지 않기» 를 골랐다 · 방금 [저장 안 함] 한 사이트(하루) ·
//   방금 암호 관리가 넣은 값(AI 의 넣기) · 다른 저장 창이 떠 있다 · 한 탭 30초 · 앱 전체 10초 안의 두 번째.
import { hostAllowed } from "./vault-device.mjs";

export const SEEN_TTL_MS = 60_000;          // 비밀번호를 보고 60초 안에 이동 · 사라짐이 없으면 로그인이 안 된 것으로 본다
export const NAV_WAIT_MS = 15_000;          // 다른 페이지로 간 뒤 그 페이지가 «비밀번호 칸 있음/없음» 을 알려 오기를 기다리는 시간
export const USER_TTL_MS = 10 * 60_000;     // 두 화면 로그인의 첫 화면 아이디를 기억하는 시간
export const RECENT_FILL_MS = 3 * 60_000;   // 암호 관리가 넣은 직후의 로그인은 묻지 않는다
export const ASK_GAP_MS = 30_000;           // 한 탭에서 30초 안에 두 번 묻지 않는다
export const GLOBAL_GAP_MS = 10_000;        // 앱 전체에서 10초 안에 두 번 묻지 않는다(탭을 여러 개 열어 창을 쏟지 못하게)
export const DECLINE_SNOOZE_MS = 24 * 60 * 60_000;   // [저장 안 함] 한 사이트는 하루 동안 다시 묻지 않는다

const CTRL = /[\u0000-\u001f\u007f]/g;

/** preload 가 보낸 것 — 모양이 틀리면 null(묻지 않는다). */
export function normalizeSeen(raw) {
  if (!raw || typeof raw !== "object") return null;
  const step = String(raw.step || "");
  if (step === "gone") return { step };
  if (step === "page") return { step, password: raw.password === true };
  const username = typeof raw.username === "string" ? raw.username.replace(CTRL, "").trim().slice(0, 200) : "";
  if (step === "user") return username ? { step, username } : null;
  if (step !== "login") return null;
  const password = typeof raw.password === "string" ? raw.password : "";
  if (!password || password.length > 1000 || /[\r\n]/.test(password)) return null;
  const shown = !username && typeof raw.shown === "string" ? raw.shown.replace(CTRL, "").trim().slice(0, 200) : "";
  return { step, username, password, ...(raw.change === true ? { change: true } : {}), ...(raw.fresh === true ? { fresh: true } : {}), ...(shown ? { shown } : {}) };
}

const sameUser = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

//  가입 화면과 로그인 화면의 주소가 다른 곳 — 가입하며 저장한 것을 로그인 화면에서도 쓰게 함께 적는다(#6921).
const LOGIN_HOST_OF = { "signup.live.com": "login.live.com" };
/** 이 사이트에서 저장할 때 적을 주소 — 있던 칸(hosts)을 고칠 때도 빠진 로그인 주소를 채운다. */
export function hostsToSave(host, hosts = []) {
  const out = hosts.length ? [...hosts] : [host];
  const login = LOGIN_HOST_OF[host];
  if (login && !hostAllowed(login, out)) out.push(login);
  return out;
}

/** 사람이 저장 창에서 적은 아이디가 이 사이트에 이미 있으면 그 칸 — 같은 계정이 두 개 생기지 않게 그것을 고친다(#6921). */
export function existingFor({ host, username, items }) {
  if (!host || !String(username || "").trim()) return null;
  return (items || []).find((it) => Array.isArray(it.hosts) && hostAllowed(host, it.hosts) && sameUser(it.values?.username, username)) || null;
}

/**
 * 새로 저장하는 창의 입력을 이미 있는 칸에 합친다. 사람은 그 칸의 내용을 보지 못했으므로, 입력한 것만 바꾸고 나머지(2단계 인증 키 · 다른 주소 · AI 권한)는 그대로 둔다.
 *  이름과 AI 권한은 창이 미리 채워 둔 값이라 사람이 이 칸에 대해 정한 것인지 알 수 없다 — 있던 것을 지킨다.
 */
export function mergeInto(item, input) {
  const typed = Object.fromEntries(Object.entries(input.values || {}).filter(([, v]) => v !== undefined && v !== null && v !== ""));
  return {
    title: item.title || input.title,
    hosts: [...new Set([...(item.hosts || []), ...(input.hosts || [])])],
    values: { ...(item.values || {}), ...typed },
    ai_policy: item.ai_policy,
  };
}

/**
 * 물을지 — { ask: false, why } | { ask: true, mode: "new" } | { ask: true, mode: "update", item, reason? }.
 *  reason = 저장 창이 까닭을 말할 때 쓴다: "retry"(같은 화면에 비밀번호를 다시 넣었다) | "fill"(아이디 없이 저장된 칸에 아이디를 채운다).
 *  items = 이 컴퓨터의 칸(값 포함 — 메인 안에서만) · never = 묻지 않기로 한 호스트 · recentFill = { host, at } 목록.
 *  guess = 아이디를 사람이 넣은 것이 아니라 비밀번호 화면의 글에서 읽었다 · fresh = 새로 정하는 비밀번호 칸 · retry = 이 화면에서 방금 저장한 칸의 id.
 *  change = 비밀번호 칸이 둘 이상이던 화면(비밀번호 바꾸기) · via = 로그인이 된 것으로 본 까닭("navigated" 다른 페이지로 감 | "gone" 칸만 사라짐).
 */
export function decide({ host, username, password, change = false, fresh = false, guess = false, retry = "", via = "", items, never = [], recentFill = [], now = Date.now() }) {
  if (!host) return { ask: false, why: "no-host" };
  if (never.includes(host)) return { ask: false, why: "never" };
  if (recentFill.some((f) => f && f.host === host && now - Number(f.at) < RECENT_FILL_MS)) return { ask: false, why: "filled" };
  const here = (items || []).filter((it) => Array.isArray(it.hosts) && hostAllowed(host, it.hosts));
  //  아이디 없이 비밀번호만 묻던 창이 같은 페이지에서 닫혔고 이 사이트의 로그인이 이미 있다(#6921 · 클릭업 토큰 만들기) — 로그인이 아니라 비밀번호 재확인이다.
  //   틀려도 창을 닫는 사이트가 있어 맞았는지 모른다. 물으면 틀린 값이 하나 더 저장되거나 맞는 비밀번호를 덮는다.
  //   같은 화면에 비밀번호를 다시 넣은 것은 재확인이 아니다 — 방금 저장한 것이 거절됐다(마이크로소프트 가입은 생년월일까지 받은 뒤 거절한다). 그 칸을 고친다.
  const again = retry ? here.find((it) => it.id === retry) : null;
  if (again && (!username || guess || !again.values?.username || sameUser(again.values.username, username))) {
    if (again.values?.password === password) return { ask: false, why: "same" };
    return { ask: true, mode: "update", item: again, reason: "retry" };
  }
  if ((!username || guess) && !change && !fresh && via === "gone" && here.length) return { ask: false, why: "confirm" };
  const same = here.find((it) => sameUser(it.values?.username, username));
  if (same) {
    if (same.values?.password === password) return { ask: false, why: "same" };
    return { ask: true, mode: "update", item: same };
  }
  //  아이디를 알았는데 이 사이트에 아이디 없이 저장된 칸이 있다 — 하나 더 만들지 않고 그 칸에 아이디를 채운다(#6921).
  //   비밀번호가 같은 칸이거나, 이 사이트의 로그인이 그것 하나뿐일 때만. 계정이 여럿인 사이트에서는 다른 계정의 비밀번호를 덮을 수 있다.
  const nameless = username ? here.filter((it) => !String(it.values?.username || "").trim()) : [];
  const fill = nameless.find((it) => it.values?.password === password) || (here.length === 1 ? nameless[0] : null);
  if (fill) return { ask: true, mode: "update", item: fill, reason: "fill" };
  //  아이디 없이 비밀번호만 본 곳에 같은 비밀번호가 이미 있으면 묻지 않는다(아이디 칸을 못 찾은 사이트에서 매번 묻지 않게).
  if (!username && here.some((it) => it.values?.password === password)) return { ask: false, why: "same" };
  //  비밀번호를 바꾼 화면에는 아이디가 없다 — 그 사이트의 로그인이 하나뿐이면 그 칸을 고친다(둘 이상이면 어느 것인지 몰라 새로 묻는다).
  if (!username && change && here.length === 1) return { ask: true, mode: "update", item: here[0] };
  return { ask: true, mode: "new" };
}

/** 앞 화면에서 넣은 아이디(remembered)와 비밀번호 화면에 적힌 메일 주소(shown) — 앞 화면이 «@» 앞만 받았으면 적힌 주소가 온전하다. */
function accountOf(remembered, shown) {
  if (!remembered) return shown || "";
  if (shown && !remembered.includes("@") && shown.toLowerCase().startsWith(`${remembered.toLowerCase()}@`)) return shown;
  return remembered;
}

/**
 * 탭마다 본 것을 잠시 든다. 값은 이 객체 안(메인 메모리)에만 — 묻고 나면 · 시간이 지나면(sweep) · 탭이 닫히면 버린다.
 *  seen → (navigated → page) | gone 이 물을 것을 내준다. canAsk 가 false(다른 저장 창이 떠 있다)면 꺼내지 않고 그대로 둔다(시간이 지나면 버려진다).
 */
export function createLoginWatch() {
  const tabs = new Map();
  const snoozed = new Map();   // 호스트 → 다시 물어도 되는 때
  let lastAskAt = -Infinity;
  const of = (tab) => { let t = tabs.get(tab); if (!t) { t = { user: null, cand: null, saved: null, askedAt: -Infinity }; tabs.set(tab, t); } return t; };
  const alive = (c, now) => (c.navAt != null ? now - c.navAt <= NAV_WAIT_MS && c.navAt - c.at <= SEEN_TTL_MS : now - c.at <= SEEN_TTL_MS);
  function take(t, why, now, canAsk) {
    const c = t.cand;
    if (!alive(c, now)) { t.cand = null; return null; }
    if (!canAsk) return null;
    t.cand = null;
    //  이 화면에서 방금 저장했는데 비밀번호를 다시 넣었다 — 저장한 것이 거절된 것이라 간격을 기다리지 않는다(놓치면 틀린 값이 남는다).
    const retry = t.saved && t.saved.host === c.host && t.saved.page === c.page && now - t.saved.at < USER_TTL_MS ? t.saved.id : "";
    if (!retry && (now - t.askedAt < ASK_GAP_MS || now - lastAskAt < GLOBAL_GAP_MS)) return null;
    if ((snoozed.get(c.host) ?? -Infinity) > now) return null;
    t.user = null;
    return { host: c.host, username: c.username, password: c.password, why, ...(c.page ? { page: c.page } : {}), ...(c.change ? { change: true } : {}), ...(c.fresh ? { fresh: true } : {}), ...(c.guess ? { guess: true } : {}), ...(retry ? { retry } : {}) };
  }
  return {
    /** page = 그 탭의 주소에서 경로 — 같은 화면에 다시 넣은 것인지 가른다(메인이 탭의 실제 주소로 준다). */
    seen(tab, host, p, now = Date.now(), page = "") {
      if (!p) return;
      const t = of(tab);
      if (p.step === "user") { t.user = host ? { host, username: p.username, at: now } : null; return; }
      if (p.step !== "login" || !host) return;
      //  두 화면 로그인 — 비밀번호 화면에 아이디 칸이 없으면 같은 사이트의 첫 화면 아이디를 쓴다.
      const remembered = t.user && now - t.user.at < USER_TTL_MS && sameSite(t.user.host, host) ? t.user.username : "";
      const username = p.username || accountOf(remembered, p.shown);
      t.cand = { host, page, username, password: p.password, change: p.change === true, fresh: p.fresh === true, guess: !p.username && !remembered && !!username, at: now, navAt: null };
    },
    /** 그 탭이 다른 페이지로 갔다 — 새 페이지가 비밀번호 칸이 있는지 알려 올 때(page)까지 기다린다. */
    navigated(tab, now = Date.now()) {
      const t = tabs.get(tab);
      if (t && t.cand && t.cand.navAt == null) t.cand.navAt = now;
    },
    /** 이동한 뒤 새 페이지 — 비밀번호 칸이 그대로면 로그인이 안 된 것(틀림 · 다시 로그인 화면)이라 버린다. */
    page(tab, hasPassword, now = Date.now(), canAsk = true) {
      const t = tabs.get(tab);
      if (!t || !t.cand || t.cand.navAt == null) return null;
      if (hasPassword) { t.cand = null; return null; }
      return take(t, "navigated", now, canAsk);
    },
    /** 같은 페이지에서 비밀번호 칸이 사라졌다(한 화면 앱의 로그인 성공). */
    gone(tab, now = Date.now(), canAsk = true) {
      const t = tabs.get(tab);
      if (!t || !t.cand || t.cand.navAt != null) return null;
      return take(t, "gone", now, canAsk);
    },
    /** 실제로 물었다(창을 띄웠다) — 간격은 여기서부터 센다. «이미 같은 값» 처럼 조용히 끝난 것은 간격을 쓰지 않는다. */
    asked(tab, now = Date.now()) { of(tab).askedAt = now; lastAskAt = now; },
    /** 저장했다 — 같은 화면에 비밀번호를 다시 넣으면 이 칸을 고친다. */
    saved(tab, host, page, id, now = Date.now()) { of(tab).saved = { host, page, id, at: now }; },
    /** 사람이 [저장 안 함] — 그 사이트는 하루 동안 다시 묻지 않는다(앱을 다시 켜면 풀린다). */
    snooze(host, now = Date.now()) { if (host) snoozed.set(host, now + DECLINE_SNOOZE_MS); },
    /** 오래된 값을 지운다 — 메인이 주기적으로 부른다. */
    sweep(now = Date.now()) {
      for (const [tab, t] of tabs) {
        if (t.cand && !alive(t.cand, now)) t.cand = null;
        if (t.user && now - t.user.at >= USER_TTL_MS) t.user = null;
        if (t.saved && now - t.saved.at >= USER_TTL_MS) t.saved = null;
        if (!t.cand && !t.user && !t.saved && now - t.askedAt >= ASK_GAP_MS) tabs.delete(tab);
      }
      for (const [h, until] of snoozed) if (until <= now) snoozed.delete(h);
    },
    forget(tab) { tabs.delete(tab); },
    /** 시험용 — 비밀번호를 들고 있는 탭 수. */
    holding() { let n = 0; for (const t of tabs.values()) if (t.cand) n++; return n; },
  };
}

//  끝 두 마디가 «co.kr · co.uk · com.au» 처럼 나라 도메인의 둘째 단계면 세 마디까지 본다(bbc.co.uk 와 evil.co.uk 는 다른 사이트).
const SECOND_LEVEL = /^(co|com|net|org|or|go|ac|ne|gov|edu|re|pe|ltd|plc)$/;
function siteKey(h) {
  const parts = String(h).toLowerCase().split(".");
  const n = parts.length >= 3 && parts[parts.length - 1].length === 2 && SECOND_LEVEL.test(parts[parts.length - 2]) ? 3 : 2;
  return parts.slice(-n).join(".");
}
/** 같은 사이트인가 — 호스트가 같거나 등록 가능한 이름이 같다(accounts.google.com · myaccount.google.com 처럼 한 곳에서 두 화면). */
export function sameSite(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  return siteKey(a) === siteKey(b);
}
