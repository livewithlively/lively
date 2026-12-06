// 암호 관리(#5918) — 사람이 라이블리 브라우저에서 **직접 로그인하면** «이 컴퓨터에 저장할까요?» 를 묻는 판정. 메인 프로세스만 쓴다.
//  원준 2026-12-06 «방금 로그인 했는데 왜 암호 관리 관련한거 안띄워?» — 그 전에는 AI 가 vault_save_ask 를 부를 때만 물었다.
//
//  흐름: 탭의 preload(desktop/preload/surface-login.cjs)가 [로그인] 누르는 순간 아이디 · 비밀번호를 메인에 보낸다(seen) →
//   메인은 탭마다 잠시 들고 있다가 그 탭이 다른 주소로 가거나(did-navigate) 비밀번호 칸이 사라지면(gone) — 로그인이 된 것으로 보고 —
//   decide() 로 묻을지 정해 앱 창(renderer/vault-save.html)을 띄운다. 값은 메인 메모리 → 앱 창 → 키체인 파일로만 간다.
//  묻지 않는 때: 암호 관리가 꺼진 워크스페이스 · 이미 같은 값이 있다 · 사람이 «이 사이트는 묻지 않기» 를 골랐다 ·
//   방금 암호 관리가 넣은 값(AI 의 넣기) · https 가 아닌 곳 · 60초 안에 로그인이 끝난 것 같지 않다.
import { hostAllowed } from "./vault-device.mjs";

export const SEEN_TTL_MS = 60_000;          // 비밀번호를 보고 60초 안에 이동 · 사라짐이 없으면 로그인이 안 된 것으로 본다
export const USER_TTL_MS = 10 * 60_000;     // 두 화면 로그인의 첫 화면 아이디를 기억하는 시간
export const RECENT_FILL_MS = 3 * 60_000;   // 암호 관리가 넣은 직후의 로그인은 묻지 않는다
export const ASK_GAP_MS = 30_000;           // 한 탭에서 30초 안에 두 번 묻지 않는다

const CTRL = /[\u0000-\u001f\u007f]/g;

/** preload 가 보낸 것 — 모양이 틀리면 null(묻지 않는다). */
export function normalizeSeen(raw) {
  if (!raw || typeof raw !== "object") return null;
  const step = String(raw.step || "");
  if (step === "gone") return { step };
  const username = typeof raw.username === "string" ? raw.username.replace(CTRL, "").trim().slice(0, 200) : "";
  if (step === "user") return username ? { step, username } : null;
  if (step !== "login") return null;
  const password = typeof raw.password === "string" ? raw.password : "";
  if (!password || password.length > 1000 || /[\r\n]/.test(password)) return null;
  return { step, username, password };
}

const sameUser = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

/**
 * 물을지 — { ask: false, why } | { ask: true, mode: "new" } | { ask: true, mode: "update", item }.
 *  items = 이 컴퓨터의 칸(값 포함 — 메인 안에서만) · never = 묻지 않기로 한 호스트 · recentFill = { host, at } 목록.
 */
export function decide({ host, username, password, items, never = [], recentFill = [], now = Date.now() }) {
  if (!host) return { ask: false, why: "no-host" };
  if (never.includes(host)) return { ask: false, why: "never" };
  if (recentFill.some((f) => f && f.host === host && now - Number(f.at) < RECENT_FILL_MS)) return { ask: false, why: "filled" };
  const here = (items || []).filter((it) => Array.isArray(it.hosts) && hostAllowed(host, it.hosts));
  const same = here.find((it) => sameUser(it.values?.username, username));
  if (same) {
    if (same.values?.password === password) return { ask: false, why: "same" };
    return { ask: true, mode: "update", item: same };
  }
  //  아이디 없이 비밀번호만 본 곳에 같은 비밀번호가 이미 있으면 묻지 않는다(아이디 칸을 못 찾은 사이트에서 매번 묻지 않게).
  if (!username && here.some((it) => it.values?.password === password)) return { ask: false, why: "same" };
  return { ask: true, mode: "new" };
}

/**
 * 탭마다 본 것을 잠시 든다. 값은 이 객체 안(메인 메모리)에만 — 묻고 나면 · 60초가 지나면 · 탭이 닫히면 버린다.
 *  seen(tab, host, p) — preload 가 보낸 것(p = normalizeSeen) · 이동(navigated) · 사라짐(gone) 때 ready() 가 물을 것을 내준다.
 */
export function createLoginWatch() {
  const tabs = new Map();
  const of = (tab) => { let t = tabs.get(tab); if (!t) { t = { user: null, cand: null, askedAt: 0 }; tabs.set(tab, t); } return t; };
  return {
    seen(tab, host, p, now = Date.now()) {
      if (!p) return;
      const t = of(tab);
      if (p.step === "user") { t.user = { host, username: p.username, at: now }; return; }
      if (p.step !== "login" || !host) return;
      //  두 화면 로그인 — 비밀번호 화면에 아이디 칸이 없으면 같은 사이트(또는 같은 상위 이름)의 첫 화면 아이디를 쓴다.
      const remembered = t.user && now - t.user.at < USER_TTL_MS && sameSite(t.user.host, host) ? t.user.username : "";
      t.cand = { host, username: p.username || remembered, password: p.password, url: null, at: now };
    },
    /** 로그인이 끝난 것 같다(다른 주소로 갔다 · 비밀번호 칸이 사라졌다) — 물을 것이 있으면 꺼내 준다(한 번만). */
    ready(tab, why, now = Date.now()) {
      const t = tabs.get(tab);
      if (!t || !t.cand) return null;
      if (now - t.cand.at > SEEN_TTL_MS) { t.cand = null; return null; }
      if (now - t.askedAt < ASK_GAP_MS) { t.cand = null; return null; }
      const c = t.cand;
      t.cand = null;
      t.user = null;
      t.askedAt = now;
      return { ...c, why };
    },
    forget(tab) { tabs.delete(tab); },
    /** 시험용 — 들고 있는 탭 수. */
    size() { return tabs.size; },
  };
}

/** 같은 사이트인가 — 호스트가 같거나 등록 가능한 이름(끝 두 마디)이 같다(accounts.google.com · login.microsoftonline.com 처럼 한 곳에서 두 화면). */
export function sameSite(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const tail = (h) => String(h).split(".").slice(-2).join(".");
  return tail(a) === tail(b);
}

/** 묻는 창의 말 — 사람에게 보이는 글. */
export function askMessage(mode, host, username) {
  return mode === "update"
    ? `«${host}» 에 ${username ? `${username} 으로 ` : ""}방금 다른 비밀번호로 로그인했습니다 — 이 컴퓨터에 저장한 비밀번호를 바꿀까요?`
    : `«${host}» 에 방금 로그인했습니다 — 이 로그인을 이 컴퓨터에 저장하면 다음부터 AI 가 대신 로그인할 수 있습니다(값은 이 컴퓨터의 키체인에만 둡니다).`;
}
