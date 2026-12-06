// 암호 관리(#5918) — 라이블리 브라우저 탭(웹 칸 `<webview>` 게스트)에서 **사람이 로그인하는 순간**을 알아채는 preload.
//  원준 2026-12-06 «방금 로그인 했는데 왜 암호 관리 관련한거 안띄워?» — 크롬의 «비밀번호를 저장할까요?» 자리.
//
//  하는 일은 하나: 비밀번호 칸에 값이 든 채로 [제출] · [로그인] 누르기 · Enter 가 일어나면 그 아이디 · 비밀번호를 **메인에만** 보낸다.
//   · 저장할지는 메인이 앱 창으로 사람에게 묻는다(desktop/main/vault-autosave.mjs) — 값은 그 컴퓨터의 키체인에만 간다. 서버 · AI 로 가지 않는다.
//   · 구글처럼 아이디와 비밀번호를 두 화면으로 나눠 받는 곳은 첫 화면의 아이디를 따로 보낸다(step: "user") — 메인이 탭마다 잠시 기억한다.
//   · 비밀번호를 보낸 뒤 그 칸이 사라지면(한 화면 앱의 로그인 성공) "gone" 을 보낸다 — 메인은 이동(did-navigate)이나 이것을 보고 묻는다.
//  ⚠ 페이지에 아무것도 내놓지 않는다(contextBridge 없음 · 격리된 세계) — 남의 사이트 스크립트는 이 파일의 변수 · ipcRenderer 를 못 본다.
//  ⚠ sandbox preload 는 CommonJS 로만 로드되고 다른 파일을 require 하지 못한다 — 판정은 이 파일 안에 둔다(시험: desktop/main/vault-autosave.test.mjs 가 vm 으로 돌린다).
"use strict";
const { ipcRenderer } = require("electron");

const CHANNEL = "lively-surface:login-seen";
const USER_HINT = /user|login|email|e-?mail|identifier|account|^id$|_id$|userid|아이디|이메일|phone|tel/i;
const MAX = 1000;

function shown(el) {
  try {
    if (!el || el.disabled || el.type === "hidden") return false;
    if (el.offsetWidth > 0 || el.offsetHeight > 0) return true;
    return typeof el.getClientRects === "function" && el.getClientRects().length > 0;
  } catch { return false; }
}
const val = (el) => (el && typeof el.value === "string" ? el.value : "");
const isUserField = (el) => {
  const t = String(el.type || "text").toLowerCase();
  if (!["text", "email", "tel", ""].includes(t)) return false;
  const ac = String(el.autocomplete || el.getAttribute?.("autocomplete") || "").toLowerCase();
  if (/username|email/.test(ac)) return true;
  return USER_HINT.test(`${el.name || ""} ${el.id || ""} ${el.getAttribute?.("aria-label") || ""} ${el.placeholder || ""}`) || t === "email";
};

/** 지금 화면에서 보낼 것을 고른다 — { step: "login", username, password } | { step: "user", username } | null. */
function pick(doc, target) {
  const all = Array.from(doc.querySelectorAll("input"));
  const form = target && typeof target.closest === "function" ? target.closest("form") : null;
  const scope = form ? all.filter((i) => i.form === form || (typeof form.contains === "function" && form.contains(i))) : all;
  const pool = scope.length ? scope : all;
  const pws = pool.filter((i) => String(i.type).toLowerCase() === "password" && val(i) && shown(i));
  if (pws.length) {
    //  새 비밀번호 칸이 있으면(가입 · 비밀번호 바꾸기) 그것을 — 아니면 첫 칸.
    const pw = pws.find((i) => /new-password/i.test(String(i.autocomplete || i.getAttribute?.("autocomplete") || ""))) || pws[0];
    const before = pool.slice(0, pool.indexOf(pw)).filter((i) => isUserField(i) && val(i).trim() && shown(i));
    const named = pool.filter((i) => isUserField(i) && val(i).trim() && /username|email/i.test(String(i.autocomplete || "")));
    const user = (named[0] || before[before.length - 1] || null);
    return { step: "login", username: user ? val(user).trim().slice(0, 200) : "", password: val(pw).slice(0, MAX) };
  }
  //  비밀번호 칸이 없는 첫 화면(구글 · 마이크로소프트 등) — 아이디만.
  const users = pool.filter((i) => isUserField(i) && val(i).trim() && shown(i));
  if (users.length === 1) return { step: "user", username: val(users[0]).trim().slice(0, 200) };
  return null;
}

let last = { key: "", at: 0 };
let watching = null;
function send(p) {
  const key = `${p.step}\u0000${p.username}\u0000${p.password || ""}`;
  const now = Date.now();
  if (key === last.key && now - last.at < 3000) return;
  last = { key, at: now };
  try { ipcRenderer.send(CHANNEL, p); } catch { /* 메인이 듣지 않는 판 */ }
  if (p.step === "login") watchGone(p.password);
}
//  비밀번호를 보낸 뒤 그 값이 든 칸이 화면에서 사라지면 — 한 화면 앱이 주소를 바꾸지 않고 로그인을 끝낸 것.
function watchGone(pw) {
  if (watching) clearTimeout(watching);
  let tries = 0;
  const check = () => {
    tries += 1;
    const still = Array.from(document.querySelectorAll("input")).some((i) => String(i.type).toLowerCase() === "password" && val(i) === pw && shown(i));
    if (!still) { try { ipcRenderer.send(CHANNEL, { step: "gone" }); } catch { /* noop */ } watching = null; return; }
    if (tries < 6) watching = setTimeout(check, 1500);
    else watching = null;
  };
  watching = setTimeout(check, 1500);
}
function onAction(target) {
  let p = null;
  try { p = pick(document, target); } catch { p = null; }
  if (p) send(p);
}
const BUTTONISH = 'button, input[type="submit"], input[type="button"], input[type="image"], [role="button"], a[href="#"]';
window.addEventListener("submit", (e) => onAction(e.target), true);
window.addEventListener("click", (e) => {
  const t = e.target && typeof e.target.closest === "function" ? e.target.closest(BUTTONISH) : null;
  if (t) onAction(t);
}, true);
window.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing) return;
  const t = e.target;
  if (t && String(t.tagName || "").toUpperCase() === "INPUT") onAction(t);
}, true);
