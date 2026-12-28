// 암호 관리(#5918) — 라이블리 브라우저 탭(웹 칸 `<webview>` 게스트)에서 **사람이 로그인하는 순간**을 알아채는 preload.
//  원준 2026-12-06 «방금 로그인 했는데 왜 암호 관리 관련한거 안띄워?» — 크롬의 «비밀번호를 저장할까요?» 자리.
//
//  하는 일(값은 메인에만 보낸다 — 저장할지는 메인이 앱 창으로 사람에게 묻는다 · desktop/main/vault-autosave.mjs):
//   · 사람이 직접 한 [제출] · [로그인]/[다음] 누르기 · Enter 때 — 비밀번호 칸에 값이 있으면 아이디 · 비밀번호(login),
//     비밀번호 칸이 없는 첫 화면(구글 · 마이크로소프트)이면 아이디만(user).
//   · 페이지 글이 다 읽히면(DOMContentLoaded — 무거운 페이지의 load 를 끝까지 기다리지 않는다) 비밀번호 칸이 있는지(page) — 로그인 뒤 다른 페이지로 갔을 때
//     «같은 로그인 화면이 다시 떴나(= 실패)» 를 메인이 가른다.
//   · 보낸 뒤 비밀번호 칸이 **화면에서 아예** 사라지면(gone) — 주소를 바꾸지 않는 한 화면 앱의 로그인 성공. 틀려서 칸만 비운 것은 아니다.
//  ⚠ 사람이 한 것만 — 페이지 스크립트가 만든 가짜 사건(isTrusted=false)은 무시한다. 남의 사이트가 저장 창을 띄우지 못하게.
//  ⚠ 페이지에 아무것도 내놓지 않는다(격리된 세계 · 전역 없음) — 남의 사이트 스크립트는 이 파일의 변수 · ipcRenderer 를 못 본다.
//  ⚠ sandbox preload 는 CommonJS 로만 로드되고 다른 파일을 require 하지 못한다 — 판정은 이 파일 안에 둔다(시험: desktop/main/vault-autosave.test.mjs 가 vm 으로 돌린다).
"use strict";
const { ipcRenderer } = require("electron");

const CHANNEL = "lively-surface:login-seen";
const USER_HINT = /user|login|email|e-?mail|identifier|account|^id$|_id$|userid|아이디|메일|계정|phone|tel/i;
//  로그인을 보내는 단추로 읽히는 말 — 이것 말고 type=button 단추(비밀번호 보기 눈 · 비밀번호 찾기 등)는 보내지 않는다.
const GO_WORD = /^(로그인|로그인하기|다음|계속|확인|sign ?in|log ?in|login|next|continue|submit|verify|done)$/i;
//  계정을 만드는 단추 — 조테로처럼 form 없이 type=button 으로 만든 가입 화면은 글로만 알 수 있다.
//   글 전체가 맞을 때만 — «Sign up with Google» · «가입 약관» 은 이 화면의 비밀번호를 보내는 단추가 아니다.
const JOIN_WORD = /^((회원 ?)?가입(하기)?|계정 ?(만들기|생성)|register|sign ?up|create (an |my |your )?account)$/i;
const TOGGLE_WORD = /show|hide|reveal|toggle|보기|표시|숨기|가리기/i;
const MAX = 1000;

function shown(el) {
  try {
    if (!el || el.disabled || el.type === "hidden") return false;
    if (el.offsetWidth > 0 || el.offsetHeight > 0) return true;
    return typeof el.getClientRects === "function" && el.getClientRects().length > 0;
  } catch { return false; }
}
const val = (el) => (el && typeof el.value === "string" ? el.value : "");
const attr = (el, k) => String((el && (el[k] || (typeof el.getAttribute === "function" && el.getAttribute(k)))) || "");
const isPassword = (el) => String((el && el.type) || "").toLowerCase() === "password";
const isUserField = (el) => {
  const t = String(el.type || "text").toLowerCase();
  if (!["text", "email", "tel", ""].includes(t)) return false;
  if (/username|email/i.test(attr(el, "autocomplete"))) return true;
  return USER_HINT.test(`${el.name || ""} ${el.id || ""} ${attr(el, "aria-label")} ${el.placeholder || ""}`) || t === "email";
};
const visiblePasswords = (doc) => Array.from(doc.querySelectorAll("input")).filter((i) => isPassword(i) && shown(i));

/** 비밀번호 칸이 여럿일 때(가입 · 비밀번호 바꾸기) 저장할 것 — new-password 표시 › 두 번 넣은 값(새 비밀번호 + 확인) › 마지막 칸. */
function choosePassword(pws) {
  if (pws.length === 1) return pws[0];
  const marked = pws.find((i) => /new-password/i.test(attr(i, "autocomplete")));
  if (marked) return marked;
  const twice = pws.find((i, k) => pws.some((j, m) => m !== k && val(j) === val(i)));
  if (twice) return twice;
  const notCurrent = pws.filter((i) => !/current-password/i.test(attr(i, "autocomplete")));
  return (notCurrent.length ? notCurrent : pws)[(notCurrent.length ? notCurrent : pws).length - 1];
}

//  비밀번호 화면에 글로 적힌 계정(#6921) — 마이크로소프트처럼 메일 주소를 앞 화면에서 받고 비밀번호 화면에는 글로만 보이는 곳.
//   비밀번호 칸에서 바깥으로 넓혀 가며 처음 나온 메일 주소가 하나뿐일 때만 쓴다. 둘 이상이면 어느 것인지 모른다. 문의 주소 · 보기로 적은 주소는 세지 않는다.
const MAIL = /[a-z0-9._%+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const NOT_MINE = /^(support|help|info|contact|privacy|no-?reply|admin|security|legal|cs|hello|webmaster|sales|service)@|@example\./i;
const SHOWN_TEXT_MAX = 4000;
function shownAccount(pw) {
  let box = pw && pw.parentElement;
  for (let depth = 0; box && depth < 20; depth++, box = box.parentElement) {
    const text = String(box.innerText || "");
    if (text.length > SHOWN_TEXT_MAX) return "";
    const mails = new Set((text.match(MAIL) || []).filter((m) => !NOT_MINE.test(m)).map((m) => m.toLowerCase()));
    if (mails.size) return mails.size === 1 ? [...mails][0].slice(0, 200) : "";
  }
  return "";
}

/** 지금 화면에서 보낼 것을 고른다 — { step: "login", username, password, shown?, fresh?, change? } | { step: "user", username } | null. */
function pick(doc, target) {
  const all = Array.from(doc.querySelectorAll("input"));
  const form = target && typeof target.closest === "function" ? target.closest("form") : null;
  const scope = form ? all.filter((i) => i.form === form || (typeof form.contains === "function" && form.contains(i))) : all;
  const pool = scope.length ? scope : all;
  const pws = pool.filter((i) => isPassword(i) && val(i) && shown(i));
  if (pws.length) {
    const pw = choosePassword(pws);
    const first = pws[0];
    const before = pool.slice(0, pool.indexOf(first)).filter((i) => isUserField(i) && val(i).trim() && shown(i));
    const named = pool.filter((i) => isUserField(i) && val(i).trim() && /username|email/i.test(attr(i, "autocomplete")));
    const user = named[0] || before[before.length - 1] || null;
    const p = { step: "login", username: user ? val(user).trim().slice(0, 200) : "", password: val(pw).slice(0, MAX) };
    if (!p.username) { const shownAs = shownAccount(pw); if (shownAs) p.shown = shownAs; }
    if (/new-password/i.test(attr(pw, "autocomplete"))) p.fresh = true;   // 새로 정하는 비밀번호 — 이미 쓰는 것을 다시 묻는 창이 아니다
    return pws.length > 1 ? { ...p, change: true } : p;   // 비밀번호 칸이 여럿 — 바꾸기 · 가입 화면
  }
  //  비밀번호 칸이 없는 첫 화면(구글 · 마이크로소프트 등) — 아이디만.
  const users = pool.filter((i) => isUserField(i) && val(i).trim() && shown(i));
  if (users.length === 1) return { step: "user", username: val(users[0]).trim().slice(0, 200) };
  return null;
}

/** 누른 것이 로그인을 보내는 단추인가 — 제출 단추이거나, 글이 «로그인 · 다음 · 가입» 같은 단추. 비밀번호 보기 눈 · 링크는 아니다. */
function isGoButton(el) {
  const tag = String(el.tagName || "").toUpperCase();
  const type = String(el.type || attr(el, "type") || "").toLowerCase();
  const words = `${attr(el, "aria-label")} ${el.textContent || ""} ${tag === "INPUT" ? val(el) : ""}`.replace(/\s+/g, " ").trim();
  if (TOGGLE_WORD.test(words)) return false;
  if (tag === "INPUT") return type === "submit" || type === "image";
  if (tag === "BUTTON" && (type === "submit" || (!type && typeof el.closest === "function" && el.closest("form")))) return true;
  return GO_WORD.test(words) || JOIN_WORD.test(words);
}

let last = { key: "", at: 0 };
let watching = null;
function send(p) {
  const key = `${p.step}\u0000${p.username}\u0000${p.password || ""}`;
  const now = Date.now();
  if (key === last.key && now - last.at < 3000) return;
  last = { key, at: now };
  try { ipcRenderer.send(CHANNEL, p); } catch { /* 메인이 듣지 않는 판 */ }
  if (p.step === "login") watchGone();
}
//  보낸 뒤 비밀번호 칸이 화면에서 아예 없어지면 — 한 화면 앱이 주소를 바꾸지 않고 로그인을 끝낸 것.
function watchGone() {
  if (watching) clearTimeout(watching);
  let tries = 0;
  const check = () => {
    tries += 1;
    if (!visiblePasswords(document).length) { try { ipcRenderer.send(CHANNEL, { step: "gone" }); } catch { /* noop */ } watching = null; return; }
    watching = tries < 6 ? setTimeout(check, 1500) : null;
  };
  watching = setTimeout(check, 1500);
}
function onAction(target) {
  let p = null;
  try { p = pick(document, target); } catch { p = null; }
  if (p) send(p);
}
const BUTTONISH = 'button, input[type="submit"], input[type="image"], [role="button"]';
window.addEventListener("submit", (e) => { if (e.isTrusted) onAction(e.target); }, true);
window.addEventListener("click", (e) => {
  if (!e.isTrusted) return;
  const t = e.target && typeof e.target.closest === "function" ? e.target.closest(BUTTONISH) : null;
  if (t && isGoButton(t)) onAction(t);
}, true);
window.addEventListener("keydown", (e) => {
  if (!e.isTrusted || e.key !== "Enter" || e.isComposing) return;
  const t = e.target;
  //  비밀번호 · 아이디 칸에서 친 Enter 만 — 검색창 Enter 가 다른 곳에 든 비밀번호를 보내지 않게.
  if (t && String(t.tagName || "").toUpperCase() === "INPUT" && (isPassword(t) || isUserField(t))) onAction(t);
}, true);
//  새 페이지에 비밀번호 칸이 있는지만 알린다(값은 보내지 않는다) — 메인이 «로그인 뒤 다른 페이지로 갔다» 를 이걸로 가른다.
//  ⚠ load 를 기다리지 않는다 — 지메일처럼 무거운 페이지는 load 가 몇 초 · 십몇 초 뒤라 «저장할까요?» 가 한참 늦었다
//   (원준 2026-12-07 «팝업이 바로 안뜸. 딜레이 너무 심함»). 글(DOM)이 다 읽힌 때(DOMContentLoaded) 본다:
//   · 비밀번호 칸이 보이면 곧바로 «있음»(실패 — 같은 로그인 화면).
//   · 안 보이면 load(+LOAD_GRACE_MS) 와 PAGE_SETTLE_MS 중 **먼저 오는 때** 한 번 더 보고 알린다 — 스크립트가 늦게 그리는 로그인
//     화면(실패 뒤 다시 뜬 한 화면 앱)을 «없음» 으로 잘못 알려 틀린 비밀번호를 묻지 않게. 가벼운 페이지는 load 가 먼저라 빠르고,
//     지메일처럼 load 가 몇 초 뒤인 페이지도 PAGE_SETTLE_MS 를 넘기지 않는다. 한 페이지에 한 번만 알린다.
const PAGE_SETTLE_MS = 1200;
const LOAD_GRACE_MS = 150;
function reportPage() {
  const has = () => visiblePasswords(document).length > 0;
  let told = false;
  const tell = (password) => { if (told) return; told = true; try { ipcRenderer.send(CHANNEL, { step: "page", password }); } catch { /* noop */ } };
  if (has()) { tell(true); return; }
  const settle = () => { tell(has()); };
  window.addEventListener("load", () => { setTimeout(settle, LOAD_GRACE_MS); }, { once: true });
  setTimeout(settle, PAGE_SETTLE_MS);
}
if (document.readyState && document.readyState !== "loading") reportPage();
else document.addEventListener("DOMContentLoaded", reportPage, { once: true });
