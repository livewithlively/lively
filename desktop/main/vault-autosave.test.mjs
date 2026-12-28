// 암호 관리(#5918) — 사람이 라이블리 브라우저에서 **직접 로그인하면** «이 컴퓨터에 저장할까요?» 를 묻는가.
//  원준 2026-12-06 «방금 로그인 했는데 왜 암호 관리 관련한거 안띄워?» — 그 전에는 AI 가 vault_save_ask 를 부를 때만 물었다.
//  실행: node desktop/main/vault-autosave.test.mjs
//  엣지 표:
//   A1 preload 가 보낸 것의 모양(login · user · gone · page · 빈 비밀번호 · 1000자 넘음 · 줄바꿈 · 모르는 단계)
//   A2 물을지(묻지 않기 사이트 · 방금 넣은 값(3분 경계) · 같은 값 · 다른 비밀번호 = 바꾸기 · 대소문자 · 다른 아이디 · 아이디 없는 같은 비밀번호 · 앞 점 사이트)
//   A3 로그인이 «된 것 같을 때» 만 — 이동 + 새 페이지에 비밀번호 칸 없음 · 실패(칸 그대로)는 버림 · 60초/15초 경계 · 한 화면 앱의 gone ·
//      다른 저장 창이 떠 있으면 두기 · 한 탭 30초 · 앱 전체 10초 · [저장 안 함] 하루 · sweep 으로 값 지우기 · 두 화면 아이디 · 나라 도메인
//   A4 탭 preload(vm 으로 실제 파일) — 가짜 사건(isTrusted=false) 무시 · 눈 단추 · 찾기 · 링크는 안 보냄 · «다음» · 제출 단추 · 가입 단추 ·
//      칸만 비우면 gone 아님 · 비밀번호 칸 여럿(바꾸기 · 가입) · Enter · 한글 조합 · page 는 칸 유무만 · 페이지에 내놓는 것 없음
//   A7 (A2 · A4c 안) 아이디 칸 없는 재확인 창(#6921) — 칸만 사라졌고 그 사이트 로그인이 이미 있으면(아이디 없는 칸 포함) 묻지 않음 ·
//      다른 페이지로 갔으면 전처럼 물음 · 바꾼 화면이면 하나뿐인 칸을 고침 · 둘이면 새로
//   A8 비밀번호만 보이는 화면(#6921 · 마이크로소프트 가입) — 글로 적힌 메일 주소 읽기(하나뿐일 때 · 문의 주소 · 보기 주소 · 긴 글 제외) · 앞 화면 아이디와 맞추기 ·
//      아이디 없는 칸 채우기 · 같은 화면에 다시 넣은 비밀번호는 방금 저장한 칸 고치기(간격 무시) · 재확인 창 규칙은 그대로 · 같은 계정 두 개 만들지 않기 · 로그인 주소 채우기
//   A5 «이 사이트는 묻지 않기» 가 키체인 파일에 남는다(다시 열어도) · entries 는 이 사람 칸만
//   A6 배선 — 웹 칸 preload 하나 · 게스트 맨 위 프레임만 · 꺼졌으면 안 듦 · 창 떠 있으면 둠 · 거절 하루 · sweep · 채널 일치 · 메타만
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { ASK_GAP_MS, DECLINE_SNOOZE_MS, GLOBAL_GAP_MS, NAV_WAIT_MS, RECENT_FILL_MS, SEEN_TTL_MS, createLoginWatch, decide, existingFor, hostsToSave, mergeInto, normalizeSeen, sameSite } from "./vault-autosave.mjs";
import { createLocalVault } from "./vault-local.mjs";
import { IPC_WEB } from "./ipc-contract.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(HERE, "..", p), "utf8");
let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };

// ── A1 모양 ──
assert.deepEqual(normalizeSeen({ step: "login", username: " me@x.com ", password: "pw 1" }), { step: "login", username: "me@x.com", password: "pw 1" });
assert.deepEqual(normalizeSeen({ step: "user", username: "me@x.com" }), { step: "user", username: "me@x.com" });
assert.deepEqual(normalizeSeen({ step: "gone" }), { step: "gone" });
assert.deepEqual(normalizeSeen({ step: "page", password: true }), { step: "page", password: true });
assert.deepEqual(normalizeSeen({ step: "page", password: "yes" }), { step: "page", password: false }, "page 의 칸 유무는 true 만 참");
assert.equal(normalizeSeen({ step: "login", username: "", password: "n", change: true }).change, true);
assert.equal("change" in normalizeSeen({ step: "login", username: "", password: "n", change: "yes" }), false, "change 는 true 만 참");
assert.equal(normalizeSeen({ step: "login", username: "a", password: "" }), null);
assert.equal(normalizeSeen({ step: "login", username: "a", password: "x".repeat(1001) }), null);
assert.ok(normalizeSeen({ step: "login", username: "a", password: "x".repeat(1000) }));
assert.equal(normalizeSeen({ step: "login", username: "a", password: "a\nb" }), null);
assert.equal(normalizeSeen({ step: "user", username: "  " }), null);
assert.equal(normalizeSeen({ step: "steal", username: "a", password: "b" }), null);
assert.equal(normalizeSeen(null), null);
ok("A1 preload 가 보낸 것 — login · user · gone 만 · 빈 · 1000자 넘음 · 줄바꿈 비밀번호는 버린다(1000자는 받는다)");

// ── A2 물을지 ──
{
  const now = 1_000_000_000;
  const it = (id, hosts, username, password) => ({ id, hosts, title: id, ai_policy: "ask", values: { username, password } });
  const items = [it("g", [".google.com"], "Me@Gmail.com", "old"), it("n", ["notion.so"], "", "np")];
  const base = { host: "accounts.google.com", username: "me@gmail.com", password: "new", items, now };
  assert.deepEqual(decide({ ...base, never: ["accounts.google.com"] }), { ask: false, why: "never" });
  assert.deepEqual(decide({ ...base, recentFill: [{ host: "accounts.google.com", at: now - RECENT_FILL_MS + 1 }] }), { ask: false, why: "filled" });
  assert.equal(decide({ ...base, recentFill: [{ host: "accounts.google.com", at: now - RECENT_FILL_MS }] }).ask, true, "3분 지나면 다시 묻는다");
  assert.equal(decide({ ...base, recentFill: [{ host: "other.com", at: now }] }).ask, true, "다른 사이트에 넣은 것은 상관없다");
  assert.deepEqual(decide({ ...base, password: "old" }), { ask: false, why: "same" });
  const up = decide(base);
  assert.equal(up.mode, "update", "같은 아이디(대소문자 무시) · 다른 비밀번호 = 바꾸기");
  assert.equal(up.item.id, "g");
  assert.deepEqual(decide({ ...base, username: "other@gmail.com" }), { ask: true, mode: "new" });
  assert.deepEqual(decide({ ...base, host: "notion.so", username: "", password: "np" }), { ask: false, why: "same" });
  assert.equal(decide({ ...base, host: "notion.so", username: "", password: "zz" }).mode, "update", "아이디 없는 칸 · 아이디 못 본 로그인 · 다른 비밀번호 = 그 칸 바꾸기");
  assert.deepEqual(decide({ ...base, username: "", password: "old" }), { ask: false, why: "same" }, "아이디를 못 봤어도 그 사이트에 같은 비밀번호가 있으면 묻지 않는다");
  assert.deepEqual(decide({ ...base, username: "", password: "other" }), { ask: true, mode: "new" }, "아이디를 못 봤고 같은 비밀번호도 없으면 새로");
  assert.deepEqual(decide({ ...base, username: "", password: "other", via: "navigated" }), { ask: true, mode: "new" }, "다른 페이지로 간 로그인은 전처럼 묻는다");
  assert.deepEqual(decide({ ...base, username: "", password: "other", via: "gone" }), { ask: false, why: "confirm" }, "★ 아이디 칸 없는 재확인 창(#6921) — 이미 로그인이 있는 사이트면 묻지 않는다(틀린 값이 하나 더 저장된다)");
  assert.deepEqual(decide({ ...base, host: "notion.so", username: "", password: "zz", via: "gone" }), { ask: false, why: "confirm" }, "★ 아이디 없이 저장한 칸도 재확인 창의 값으로 덮자고 묻지 않는다(#6921)");
  assert.deepEqual(decide({ ...base, host: "first.io", username: "", password: "other", via: "gone" }), { ask: true, mode: "new" }, "저장한 것이 없는 사이트면 칸만 사라져도 묻는다");
  assert.equal(decide({ ...base, password: "zz", via: "gone" }).mode, "update", "아이디가 있는 한 화면 앱의 로그인은 전처럼 바꾸기를 묻는다");
  assert.deepEqual(decide({ ...base, host: "first.io", username: "", password: "other" }), { ask: true, mode: "new" }, "저장한 것이 없는 사이트면 아이디를 못 봤어도 새로 묻는다");
  const ch = decide({ ...base, username: "", password: "other", change: true });
  assert.deepEqual([ch.mode, ch.item?.id], ["update", "g"], "★ 비밀번호를 바꾼 화면 — 하나뿐인 그 사이트 칸을 고친다");
  assert.deepEqual(decide({ ...base, username: "", password: "other", change: true, items: [...items, it("g2", ["accounts.google.com"], "two@gmail.com", "p2")] }), { ask: true, mode: "new" }, "바꾼 화면인데 그 사이트 칸이 둘이면 어느 것인지 모른다 — 새로");
  assert.deepEqual(decide({ ...base, host: "evilgoogle.com" }), { ask: true, mode: "new" }, "앞 점 사이트 규칙 — evilgoogle.com 은 .google.com 이 아니다");
  assert.deepEqual(decide({ ...base, host: "" }), { ask: false, why: "no-host" });
  //  본 것부터 물을지까지 이어서 — 클릭업 토큰 만들기의 재확인 창이 거절되고 닫힌 경우(#6921).
  const W = createLoginWatch();
  W.seen(1, "accounts.google.com", normalizeSeen({ step: "login", username: "", password: "wrong" }), now);
  const gone = W.gone(1, now + 1500);
  assert.deepEqual(decide({ ...gone, via: gone.why, items, now }), { ask: false, why: "confirm" }, "재확인 창이 닫혀도 묻지 않는다");
  W.seen(2, "accounts.google.com", normalizeSeen({ step: "login", username: "", password: "new", change: true }), now);
  const changed = W.gone(2, now + 1500);
  assert.equal(decide({ ...changed, via: changed.why, items, now }).mode, "update", "바꾸기 표시가 물을지까지 전해진다");
  ok("A2 물을지 — 묻지 않기 · 방금 넣음(3분 경계) · 같은 값 · 바꾸기 · 새로 · 아이디 없는 같은 비밀번호 · 앞 점 규칙");
}

// ── A3 탭마다 — 로그인이 «된 것 같을 때» 만 꺼낸다 ──
{
  const t0 = 5_000_000;
  const login = (W, tab, host, password, username = "me", at = t0) => W.seen(tab, host, { step: "login", username, password }, at);
  {
    const W = createLoginWatch();
    login(W, 1, "github.com", "p");
    assert.equal(W.page(1, false, t0 + 100), null, "이동하지 않았는데 온 page 는 상관없다(로그인 전 페이지가 뜬 것)");
    W.navigated(1, t0 + 1000);
    assert.equal(W.page(1, true, t0 + 2000), null, "★ 이동한 페이지에 비밀번호 칸이 그대로 — 실패(같은 로그인 화면)라 묻지 않는다");
    assert.equal(W.holding(), 0, "실패한 값은 바로 버린다");
    login(W, 1, "github.com", "p2", "me", t0 + 3000);
    W.navigated(1, t0 + 4000);
    const c = W.page(1, false, t0 + 5000);
    assert.deepEqual(c, { host: "github.com", username: "me", password: "p2", why: "navigated" }, "이동 + 새 페이지에 비밀번호 칸 없음 = 묻는다");
    assert.equal(W.page(1, false, t0 + 5001), null, "한 번만 꺼낸다");
  }
  {
    const W = createLoginWatch();
    login(W, 1, "a.com", "p");
    W.navigated(1, t0 + SEEN_TTL_MS + 1);
    assert.equal(W.page(1, false, t0 + SEEN_TTL_MS + 2), null, "누르고 60초 넘어 이동 — 그 로그인과 상관없는 이동");
    login(W, 1, "a.com", "p");
    W.navigated(1, t0 + SEEN_TTL_MS);
    assert.ok(W.page(1, false, t0 + SEEN_TTL_MS + NAV_WAIT_MS), "60초 경계 · 이동 뒤 15초 경계는 묻는다");
    login(W, 2, "b.com", "p", "me", t0 + 100_000);
    W.navigated(2, t0 + 100_000);
    assert.equal(W.page(2, false, t0 + 100_000 + NAV_WAIT_MS + 1), null, "이동 뒤 15초 넘어 온 page 는 버린다");
  }
  {
    //  한 화면 앱 — 이동 없이 비밀번호 칸이 사라짐
    const W = createLoginWatch();
    login(W, 1, "app.io", "p");
    assert.deepEqual(W.gone(1, t0 + 1000), { host: "app.io", username: "me", password: "p", why: "gone" });
    login(W, 2, "app.io", "q", "me", t0 + 50_000);
    W.navigated(2, t0 + 50_500);
    assert.equal(W.gone(2, t0 + 51_000), null, "이동한 뒤의 gone 은 보지 않는다(새 페이지의 page 로 가른다)");
  }
  {
    //  다른 저장 창이 떠 있다 — 꺼내지 않고 둔다(사라지지 않는다), 창이 닫히면 다음 신호에 꺼낸다
    const W = createLoginWatch();
    login(W, 1, "a.com", "p");
    assert.equal(W.gone(1, t0 + 100, false), null);
    assert.equal(W.holding(), 1, "★ canAsk=false 면 버리지 않고 둔다");
    assert.equal(W.gone(1, t0 + 200, true)?.password, "p");
  }
  {
    //  간격 — 한 탭 30초 · 앱 전체 10초 · [저장 안 함] 한 사이트는 하루
    const W = createLoginWatch();
    login(W, 1, "a.com", "p"); assert.ok(W.gone(1, t0 + 1));
    login(W, 1, "a.com", "p1", "me", t0 + 2); assert.ok(W.gone(1, t0 + 2), "★ 꺼냈지만 묻지 않은 것(이미 같은 값 등)은 간격을 쓰지 않는다");
    W.asked(1, t0 + 3);
    login(W, 1, "a.com", "p2", "me", t0 + 4); assert.equal(W.gone(1, t0 + 2 + ASK_GAP_MS), null, "한 탭 30초 안 두 번째");
    login(W, 2, "b.com", "p", "me", t0 + 5); assert.equal(W.gone(2, t0 + 2 + GLOBAL_GAP_MS), null, "★ 다른 탭이어도 10초 안 두 번째는 묻지 않는다");
    login(W, 3, "c.com", "p", "me", t0 + GLOBAL_GAP_MS + 3); assert.ok(W.gone(3, t0 + GLOBAL_GAP_MS + 3), "10초 지나면 다른 탭은 묻는다");
    W.asked(3, t0 + GLOBAL_GAP_MS + 3);
    W.snooze("c.com", t0 + GLOBAL_GAP_MS + 2);
    login(W, 4, "c.com", "p9", "me", t0 + 200_000); assert.equal(W.gone(4, t0 + 200_000), null, "★ [저장 안 함] 한 사이트는 다시 묻지 않는다");
    const later = t0 + GLOBAL_GAP_MS + 2 + DECLINE_SNOOZE_MS;
    login(W, 4, "c.com", "p9", "me", later); assert.ok(W.gone(4, later), "하루 지나면 다시 묻는다");
  }
  {
    //  들고 있는 값을 오래 두지 않는다(sweep)
    const W = createLoginWatch();
    login(W, 1, "a.com", "p");
    W.seen(2, "accounts.google.com", { step: "user", username: "me@gmail.com" }, t0);
    W.sweep(t0 + SEEN_TTL_MS);
    assert.equal(W.holding(), 1, "60초 경계까지는 둔다");
    W.sweep(t0 + SEEN_TTL_MS + 1);
    assert.equal(W.holding(), 0, "★ 60초가 지나면 탭을 닫지 않아도 지운다");
    login(W, 3, "b.com", "p", "me", t0 + 1000);
    W.navigated(3, t0 + 2000);
    W.sweep(t0 + 2000 + NAV_WAIT_MS + 1);
    assert.equal(W.holding(), 0, "이동 뒤 page 가 안 오면 15초 뒤 지운다");
  }
  {
    //  두 화면 로그인(구글) — 첫 화면 아이디를 비밀번호 화면에 쓴다 · 다른 사이트 것은 쓰지 않는다
    const W = createLoginWatch();
    W.seen(2, "accounts.google.com", { step: "user", username: "me@gmail.com" }, t0);
    login(W, 2, "accounts.google.com", "gp", "", t0 + 5000);
    assert.equal(W.gone(2, t0 + 6000)?.username, "me@gmail.com");
    W.seen(3, "login.example.com", { step: "user", username: "a@x.com" }, t0);
    login(W, 3, "github.com", "q", "", t0 + 20_000);
    assert.equal(W.gone(3, t0 + 21_000)?.username, "");
    assert.ok(sameSite("accounts.google.com", "myaccount.google.com"));
    assert.ok(!sameSite("google.com.evil.io", "google.com") && !sameSite("bbc.co.uk", "evil.co.uk") && !sameSite("naver.co.kr", "evil.co.kr"), "나라 도메인 둘째 단계(co.uk · co.kr)는 세 마디까지");
    assert.ok(sameSite("nid.naver.co.kr", "www.naver.co.kr"));
    W.seen(4, "a.com", { step: "login", username: "u", password: "x" }, t0);
    W.forget(4);
    assert.equal(W.gone(4, t0 + 1), null, "닫힌 탭은 버린다");
  }
  ok("A3 탭마다 — 이동+새 페이지 칸 없음만 · 실패(칸 그대로)는 버림 · 60초/15초 경계 · gone · 창 떠 있으면 둠 · 30초/10초/하루 · sweep · 두 화면 아이디");
}

// ── A4 탭 preload — 실제 파일을 vm 으로 돌린다(가짜 DOM) ──
function runPreload({ readyState = "loading", inputs = [] } = {}) {
  const sent = [];
  const listeners = {};
  const docListeners = {};
  const timers = [];
  const el = (props) => ({ disabled: false, offsetWidth: 100, offsetHeight: 20, form: null, getAttribute: () => null, closest: () => null, ...props });
  const doc = { inputs, readyState, querySelectorAll: (sel) => (sel === "input" ? doc.inputs : []),
    addEventListener: (ev, fn, opt) => {
      assert.deepEqual(JSON.parse(JSON.stringify(opt)), { once: true }, "문서 사건은 한 번만");
      docListeners[ev] = fn;
    } };
  const ctx = {
    require: (m) => { assert.equal(m, "electron", "preload 는 electron 말고 아무것도 불러오지 않는다"); return { ipcRenderer: { send: (ch, p) => sent.push(JSON.parse(JSON.stringify([ch, p]))) } }; },
    window: { addEventListener: (ev, fn, opt) => {
      if (ev === "load") assert.deepEqual(JSON.parse(JSON.stringify(opt)), { once: true }, "load 는 캡처로 듣지 않는다(그림마다의 load 가 온다) · 한 번만");
      else assert.equal(opt, true, "캡처 단계로 듣는다(페이지가 막기 전에)");
      listeners[ev] = fn;
    } },
    document: doc, setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout: () => undefined, Date, Array, String, JSON,
  };
  vm.runInNewContext(read("preload/surface-login.cjs"), ctx, { filename: "surface-login.cjs" });
  const btn = (props) => { const b = el({ tagName: "BUTTON", ...props }); b.closest = (sel) => (/button/.test(sel) ? b : props.form && sel === "form" ? props.form : null); return b; };
  return { sent, listeners, docListeners, doc, el, timers, btn };
}
const T = (o) => ({ isTrusted: true, ...o });
{
  const P = runPreload();
  const email = P.el({ type: "email", name: "email", value: "me@x.com" });
  const pw = P.el({ type: "password", name: "pw", value: "secret" });
  P.doc.inputs = [email, pw];
  const go = P.btn({ type: "button", textContent: " 로그인 " });
  //  ★ 페이지 스크립트가 만든 가짜 사건(isTrusted=false)은 무엇도 보내지 않는다
  P.listeners.click({ isTrusted: false, target: go });
  P.listeners.submit({ isTrusted: false, target: go });
  P.listeners.keydown({ isTrusted: false, key: "Enter", isComposing: false, target: Object.assign(pw, { tagName: "INPUT" }) });
  assert.equal(P.sent.length, 0, "★ 가짜 click · submit · Enter 는 보내지 않는다");
  P.listeners.click(T({ target: go }));
  assert.deepEqual(P.sent, [["lively-surface:login-seen", { step: "login", username: "me@x.com", password: "secret" }]], "사람이 누른 [로그인] 은 보낸다");
  P.listeners.click(T({ target: go }));
  assert.equal(P.sent.length, 1, "3초 안 같은 것은 한 번만");
  //  사라짐 — 칸을 비우기만 하면(틀림) gone 이 아니다 · 칸이 화면에서 없어져야 gone
  pw.value = "";
  P.timers.shift()();
  assert.equal(P.sent.length, 1, "★ 틀려서 비밀번호 칸만 비운 것은 사라진 것이 아니다");
  P.doc.inputs = [];
  P.timers.shift()();
  assert.deepEqual(P.sent[1], ["lively-surface:login-seen", { step: "gone" }]);
  ok("A4a preload — 가짜 사건 무시 · 사람이 누른 [로그인] · 3초 중복 · 칸만 비우면 gone 아님 · 칸이 없어지면 gone");
}
{
  //  누른 것이 로그인 단추인가 — 비밀번호 보기 눈 · 링크 · 아무 단추는 보내지 않는다
  const P = runPreload();
  const form = { contains: () => true };
  const pw = P.el({ type: "password", value: "pw1", form });
  P.doc.inputs = [P.el({ type: "text", name: "username", value: "me", form }), pw];
  P.listeners.click(T({ target: P.btn({ type: "button", "aria-label": "비밀번호 표시", getAttribute: (k) => (k === "aria-label" ? "비밀번호 표시" : null) }) }));
  P.listeners.click(T({ target: P.btn({ type: "button", textContent: "Show password" }) }));
  P.listeners.click(T({ target: P.btn({ type: "button", textContent: "비밀번호 찾기" }) }));
  P.listeners.click(T({ target: P.el({ tagName: "A", closest: () => null }) }));
  assert.equal(P.sent.length, 0, "★ 눈 단추 · «비밀번호 찾기» · 링크는 보내지 않는다");
  P.listeners.click(T({ target: P.btn({ type: "button", textContent: "다음" }) }));
  assert.equal(P.sent.length, 1, "글이 «다음» 인 type=button(구글) 은 보낸다");
  const Q = runPreload();
  Q.doc.inputs = [Q.el({ type: "password", value: "pw2", form })];
  Q.listeners.click(T({ target: Q.btn({ textContent: "Go!", form }) }));
  assert.equal(Q.sent.length, 1, "form 안의 type 없는 단추(= 제출)는 글이 무엇이든 보낸다");
  const R = runPreload();
  R.doc.inputs = [R.el({ type: "password", value: "pw3" })];
  R.listeners.click(T({ target: R.btn({ type: "submit", textContent: "Show me" }) }));
  assert.equal(R.sent.length, 0, "제출 단추라도 글이 «보기 · show» 면 눈 단추로 본다");
  ok("A4b preload — 눈 단추 · 찾기 · 링크는 안 보냄 · «다음» 단추 · form 안 제출 단추는 보냄");
}
{
  //  가입 단추 — form 없이 type=button 으로 만든 가입 화면(조테로 «Register»)도 저장을 묻는다
  //  원준 2026-12-28 «야 근데 조테로 회원가입했는데 볼트 왜안떠»
  const press = (textContent) => {
    const P = runPreload();
    P.doc.inputs = [P.el({ type: "text", name: "username", value: "me" }), P.el({ type: "email", name: "email", value: "me@x.com" }), P.el({ type: "password", name: "password", value: "pw" })];
    P.listeners.click(T({ target: P.btn({ type: "button", textContent }) }));
    return P.sent.map(([, p]) => p);
  };
  for (const words of ["Register", "Sign up", "Signup", "Create account", "Create an account", "Create my account", "Create your account", "가입", "가입하기", "회원가입", "회원 가입하기", "계정 만들기", "계정 생성"])
    assert.deepEqual(press(words), [{ step: "login", username: "me@x.com", password: "pw" }], `★ 가입 단추 «${words}» 는 보낸다`);
  for (const words of ["Sign up with Google", "Google로 가입하기", "가입 약관", "Register a passkey", "아이디 중복 확인", "Show"])
    assert.deepEqual(press(words), [], `«${words}» 는 비밀번호를 보내는 가입 단추가 아니다`);
  ok("A4b-2 preload — 가입 단추(Register · Sign up · 가입하기 · 계정 만들기)는 보냄 · 다른 계정으로 가입 · 약관 · 중복 확인은 안 보냄");
}
{
  //  비밀번호 칸이 여럿 — 가입(새 + 확인) · 바꾸기(지금 + 새 + 확인) · 표시된 new-password
  const pick3 = (inputs, extra) => { const P = runPreload(); P.doc.inputs = inputs(P); P.listeners.submit(T({ target: P.el({}) })); return P.sent[0]?.[1]; };
  assert.equal(pick3((P) => [P.el({ type: "password", value: "old" }), P.el({ type: "password", value: "new1" }), P.el({ type: "password", value: "new1" })]).password, "new1", "★ 바꾸기 — 두 번 넣은 새 비밀번호");
  assert.equal(pick3((P) => [P.el({ type: "password", value: "old" }), P.el({ type: "password", value: "new2" })]).password, "new2", "칸 둘이 다르면 뒤의 것(새 비밀번호)");
  assert.equal(pick3((P) => [P.el({ type: "password", value: "new4" }), P.el({ type: "password", value: "new4" }), P.el({ type: "password", value: "cur4" })]).password, "new4", "★ 지금 비밀번호가 맨 뒤에 있어도 두 번 넣은 값이 새 비밀번호");
  assert.equal(pick3((P) => [P.el({ type: "password", value: "new3", autocomplete: "new-password" }), P.el({ type: "password", value: "cur", autocomplete: "current-password" })]).password, "new3", "new-password 표시가 먼저");
  assert.equal(pick3((P) => [P.el({ type: "password", value: "cur", autocomplete: "current-password" }), P.el({ type: "password", value: "x" }), P.el({ type: "password", value: "y" })]).password, "y");
  assert.equal(pick3((P) => [P.el({ type: "password", value: "old" }), P.el({ type: "password", value: "new2" })]).change, true, "★ 칸이 여럿이면 바꾼 화면이라고 알린다(#6921)");
  assert.equal("change" in pick3((P) => [P.el({ type: "password", value: "one" })]), false, "칸이 하나면(재확인 창 · 로그인) 알리지 않는다");
  ok("A4c preload — 비밀번호 칸이 여럿이면 새 비밀번호(표시 › 두 번 넣은 값 › 뒤의 칸) · 바꾼 화면 표시");
}
{
  const Q = runPreload();
  const id = Q.el({ type: "text", name: "identifier", value: "me@gmail.com", tagName: "INPUT" });
  Q.doc.inputs = [id];
  Q.listeners.keydown(T({ key: "Enter", isComposing: false, target: id }));
  assert.deepEqual(Q.sent, [["lively-surface:login-seen", { step: "user", username: "me@gmail.com" }]], "첫 화면 Enter — 아이디만");
  const hidden = Q.el({ type: "password", value: "x", offsetWidth: 0, offsetHeight: 0, getClientRects: () => [], tagName: "INPUT" });
  Q.doc.inputs = [hidden];
  Q.listeners.keydown(T({ key: "Enter", isComposing: false, target: hidden }));
  assert.equal(Q.sent.length, 1, "숨은 비밀번호 칸은 보내지 않는다");
  //  보이는 칸이면 같은 자리에서 보낸다 — 위 단언이 «아무 일도 안 일어나서» 통과한 것이 아님을 확인
  const seen = Q.el({ type: "password", value: "x", tagName: "INPUT" });
  Q.doc.inputs = [seen];
  Q.listeners.keydown(T({ key: "Enter", isComposing: false, target: seen }));
  assert.deepEqual(Q.sent[1], ["lively-surface:login-seen", { step: "login", username: "", password: "x" }]);
  const id2 = Q.el({ type: "email", name: "email", value: "other@x.com", tagName: "INPUT" });
  Q.doc.inputs = [id2];
  Q.listeners.keydown(T({ key: "a", isComposing: false, target: id2 }));
  Q.listeners.keydown(T({ key: "Enter", isComposing: true, target: id2 }));
  assert.equal(Q.sent.length, 2, "Enter 아닌 키 · 한글 조합 중 Enter 는 무시");
  const search = Q.el({ type: "search", name: "q", value: "날씨", tagName: "INPUT" });
  Q.doc.inputs = [search, Q.el({ type: "password", value: "elsewhere" })];
  Q.listeners.keydown(T({ key: "Enter", isComposing: false, target: search }));
  assert.equal(Q.sent.length, 2, "★ 검색창 Enter 는 다른 곳에 든 비밀번호를 보내지 않는다");
  Q.doc.inputs = [id2];
  Q.listeners.keydown(T({ key: "Enter", isComposing: false, target: id2 }));
  assert.deepEqual(Q.sent[2], ["lively-surface:login-seen", { step: "user", username: "other@x.com" }], "조합이 끝난 Enter 는 보낸다");
  //  페이지가 뜨면 비밀번호 칸이 있는지만 — 값은 보내지 않는다
  Q.doc.inputs = [Q.el({ type: "password", value: "typed-secret" })];
  Q.docListeners.DOMContentLoaded({});
  assert.deepEqual(Q.sent[3], ["lively-surface:login-seen", { step: "page", password: true }], "★ page 는 칸 유무만(값 없음)");
  ok("A4d preload — 첫 화면 아이디 · 숨은 칸 · Enter 만 · 조합 중 아님 · page 는 칸 유무만");
}
{
  //  A4f 새 페이지의 «비밀번호 칸 있음/없음» 은 무거운 페이지의 load 를 끝까지 기다리지 않는다(원준 2026-12-07 «팝업이 바로 안뜸»).
  //   표: 글이 다 읽힌 때(DOMContentLoaded) 칸 있음 → 곧바로 있음 · 없음 → load(+150ms) 와 1200ms 중 먼저 오는 때 다시 봐서 알림 ·
  //       그 사이 늦게 그린 로그인 화면(실패 뒤 다시 뜸)은 있음 → 묻지 않는다 · 한 페이지에 한 번 · 이미 읽힌 문서는 곧바로 · 시작할 땐 load 안 들음
  const pw = (P) => P.el({ type: "password", value: "" });
  const A = runPreload();
  assert.equal(A.listeners.load, undefined, "★ 시작할 땐 load 를 듣지 않는다 — 판정은 글이 다 읽힌 때 시작한다");
  assert.equal(typeof A.docListeners.DOMContentLoaded, "function", "★ 글이 다 읽힌 때(DOMContentLoaded) 본다");
  A.doc.inputs = [pw(A)];
  const ta = A.timers.length;
  A.docListeners.DOMContentLoaded({});
  assert.deepEqual(A.sent, [["lively-surface:login-seen", { step: "page", password: true }]], "칸이 보이면 기다리지 않고 «있음»");
  assert.equal(A.timers.length, ta, "«있음» 은 다시 볼 것이 없다");
  //  가벼운 페이지 — load 가 먼저 온다: load + 150ms 에 «없음», 뒤늦은 1200ms 시계는 두 번 보내지 않는다
  const B = runPreload();
  B.docListeners.DOMContentLoaded({});
  assert.equal(B.sent.length, 0, "칸이 안 보이면 곧바로 «없음» 이라 하지 않는다(스크립트가 그리는 중일 수 있다)");
  assert.equal(typeof B.listeners.load, "function", "그때부터 load 를 기다린다");
  assert.equal(B.timers.length, 1, "1200ms 시계 하나");
  B.listeners.load({});
  assert.equal(B.timers.length, 2, "load 뒤 150ms 시계");
  B.timers[1]();
  assert.deepEqual(B.sent, [["lively-surface:login-seen", { step: "page", password: false }]], "load 뒤에도 없으면 «없음» — 로그인 뒤 다른 페이지");
  B.timers[0]();
  assert.equal(B.sent.length, 1, "★ 한 페이지에 한 번만 알린다");
  //  무거운 페이지(지메일) — load 가 안 와도 1200ms 에 알린다
  const G = runPreload();
  G.docListeners.DOMContentLoaded({});
  G.timers[0]();
  assert.deepEqual(G.sent, [["lively-surface:login-seen", { step: "page", password: false }]], "★ load 가 늦어도 1200ms 에 «없음»");
  //  실패 뒤 다시 뜬 한 화면 앱 — 칸을 800ms 쯤 늦게 그린다(1200ms 전) → «있음» 이라 묻지 않는다
  const C = runPreload();
  C.docListeners.DOMContentLoaded({});
  C.doc.inputs = [pw(C)];
  C.timers[0]();
  assert.deepEqual(C.sent, [["lively-surface:login-seen", { step: "page", password: true }]], "★ 늦게 그린 로그인 화면은 «있음» — 틀린 비밀번호를 묻지 않는다");
  //  load 뒤 곧바로 그리는 앱 — load 시계(150ms) 전에 칸이 생기면 «있음»
  const H = runPreload();
  H.docListeners.DOMContentLoaded({});
  H.listeners.load({});
  H.doc.inputs = [pw(H)];
  H.timers[1]();
  assert.deepEqual(H.sent, [["lively-surface:login-seen", { step: "page", password: true }]], "load 직후 그린 칸도 «있음»");
  const D = runPreload({ readyState: "interactive" });
  assert.equal(D.docListeners.DOMContentLoaded, undefined, "이미 읽힌 문서면 사건을 기다리지 않는다");
  assert.equal(D.timers.length, 1, "이미 읽힌 문서 — 곧바로 판정을 시작한다");
  D.timers[0]();
  assert.deepEqual(D.sent, [["lively-surface:login-seen", { step: "page", password: false }]]);
  const F = runPreload({ readyState: "complete", inputs: [{ type: "password", value: "", disabled: false, offsetWidth: 100, offsetHeight: 20, getAttribute: () => null, closest: () => null }] });
  assert.deepEqual(F.sent, [["lively-surface:login-seen", { step: "page", password: true }]], "다 읽힌 문서에 칸이 있으면 곧바로 «있음»");
  ok("A4f preload — page 는 DOMContentLoaded 에 · 없으면 load+150ms 와 1200ms 중 먼저 · 늦게 그린 칸은 있음 · 한 번만 · load 를 끝까지 안 기다림");
}
{
  //  주석은 빼고 본다(주석에 «contextBridge 없음» 같은 설명이 있다).
  const src = read("preload/surface-login.cjs").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  assert.ok(!/contextBridge|exposeInMainWorld/.test(src), "★ 페이지에 아무것도 내놓지 않는다");
  assert.ok(!/ipcRenderer\.(invoke|sendSync)/.test(src), "메인에 묻지 않는다 — 보내기만");
  ok("A4e preload — 페이지에 내놓는 것 없음 · 보내기만");
}

// ── A5 묻지 않기 · entries ──
{
  let file = null;
  const io = () => ({ read: () => file, write: (s) => { file = s; }, encrypt: (s) => Buffer.from(s, "utf8"), decrypt: (b) => b.toString("utf8"), available: () => true });
  const who = { origin: "https://g.example", member: "alice", ws: "" };
  const other = { origin: "https://g.example", member: "bob", ws: "" };
  const V = createLocalVault(io());
  V.create({ title: "깃허브", hosts: ["github.com"], values: { username: "a", password: "p" }, ai_policy: "ask" }, who);
  V.create({ title: "남의 것", hosts: ["github.com"], values: { username: "b", password: "q" }, ai_policy: "ask" }, other);
  V.addNever("Accounts.Google.com", who);
  const again = createLocalVault(io());
  assert.deepEqual(again.neverHosts(who), ["accounts.google.com"], "다시 열어도 남는다(소문자로)");
  assert.deepEqual(again.neverHosts(other), [], "사람마다 따로");
  const es = again.entries(who);
  assert.equal(es.length, 1); assert.equal(es[0].values.password, "p");
  assert.equal(again.list(who).length, 1, "칸은 그대로");
  assert.deepEqual(Object.keys(JSON.parse(file)).sort(), ["blob", "updated_at", "v"], "묻지 않기 목록도 잠긴 덩어리 안에 둔다(파일 겉에 없다)");
  ok("A5 묻지 않기 — 키체인 파일 안에 사람마다 남는다 · entries 는 이 사람 칸만(값 포함)");
}

// ── A8 비밀번호만 보이는 화면(#6921) ──
{
  //  preload — 비밀번호 칸 둘레에 글로 적힌 계정
  const page = (texts, pwProps = {}) => {
    const P = runPreload();
    const boxes = texts.map((innerText) => ({ innerText }));
    boxes.forEach((b, i) => { b.parentElement = boxes[i + 1] || null; });
    P.doc.inputs = [P.el({ type: "password", value: "pw", parentElement: boxes[0] || null, ...pwProps })];
    P.listeners.click(T({ target: P.btn({ type: "button", textContent: "다음" }) }));
    return P.sent[0][1];
  };
  assert.equal(page(["암호 만들기", "lvlyapptest@outlook.com\n암호 만들기", "약관 other@x.com"]).shown, "lvlyapptest@outlook.com", "★ 가장 가까운 자리의 메일 주소");
  assert.equal("shown" in page(["a@x.com 과 b@x.com"]), false, "둘이면 어느 것인지 모른다");
  assert.equal(page(["Me@X.com me@x.com"]).shown, "me@x.com", "같은 주소가 두 번 적힌 것은 하나다");
  assert.equal("shown" in page(["문의 support@x.com", "예: name@example.com"]), false, "문의 주소 · 보기 주소는 계정이 아니다");
  assert.equal("shown" in page(["a".repeat(4001) + " me@x.com"]), false, "긴 글(메일함 등)에서는 찾지 않는다");
  assert.equal("shown" in page([]), false);
  {
    const P = runPreload();
    P.doc.inputs = [P.el({ type: "email", name: "email", value: "typed@x.com" }), P.el({ type: "password", value: "pw", parentElement: { innerText: "seen@x.com", parentElement: null } })];
    P.listeners.click(T({ target: P.btn({ type: "button", textContent: "다음" }) }));
    assert.deepEqual([P.sent[0][1].username, "shown" in P.sent[0][1]], ["typed@x.com", false], "사람이 넣은 아이디가 먼저다");
  }
  assert.equal(page([], { autocomplete: "new-password" }).fresh, true, "새로 정하는 비밀번호 칸이라고 알린다");
  assert.equal("fresh" in page([], { autocomplete: "current-password" }), false);
  {
    const P = runPreload();
    P.doc.inputs = [P.el({ type: "text", value: "lvlyapptest", getAttribute: (k) => (k === "aria-label" ? "새 메일" : null) })];
    P.listeners.click(T({ target: P.btn({ type: "button", textContent: "다음" }) }));
    assert.deepEqual(P.sent[0]?.[1], { step: "user", username: "lvlyapptest" }, "★ «새 메일» 칸도 아이디 칸이다");
  }
  //  모양 — 아이디를 넣었으면 글에서 읽은 것은 버린다
  assert.deepEqual(normalizeSeen({ step: "login", username: "", password: "p", shown: " me@x.com\n", fresh: true }), { step: "login", username: "", password: "p", fresh: true, shown: "me@x.com" });
  assert.equal("shown" in normalizeSeen({ step: "login", username: "a", password: "p", shown: "b@x.com" }), false);
  assert.equal("shown" in normalizeSeen({ step: "login", username: "", password: "p", shown: 7 }), false);

  //  앞 화면 아이디와 맞추기
  const T0 = 50_000_000, see = (first, shown) => {
    const w = createLoginWatch();
    if (first) w.seen(1, "signup.live.com", { step: "user", username: first }, T0);
    w.seen(1, "signup.live.com", { step: "login", username: "", password: "p", ...(shown ? { shown } : {}) }, T0 + 1000, "/signup");
    const c = w.gone(1, T0 + 2000); return [c.username, c.guess === true];
  };
  assert.deepEqual(see("lvlyapptest", "lvlyapptest@outlook.com"), ["lvlyapptest@outlook.com", false], "★ «@» 앞만 넣은 아이디는 적힌 주소로 채운다");
  assert.deepEqual(see("me@x.com", "other@x.com"), ["me@x.com", false], "사람이 넣은 온전한 주소가 먼저다");
  assert.deepEqual(see("lvly", "lvlyapptest@outlook.com"), ["lvly", false], "앞부분만 같은 것은 같은 계정이 아니다");
  assert.deepEqual(see("", "me@x.com"), ["me@x.com", true], "글에서만 읽은 것은 짐작으로 표시한다");
  assert.deepEqual(see("", ""), ["", false]);

  //  판정
  const now = 1_000_000_000, H = "signup.live.com";
  const it = (id, username, password, hosts = [H]) => ({ id, hosts, title: id, ai_policy: "ask", values: { username, password } });
  const d = (o) => { const r = decide({ host: H, username: "", password: "new", via: "gone", now, ...o }); return r.ask ? [r.mode, r.item?.id, r.reason] : r.why; };
  assert.deepEqual(d({ username: "me@x.com", items: [it("a", "", "old")] }), ["update", "a", "fill"], "★ 아이디 없이 저장된 칸에 아이디를 채운다 — 하나 더 만들지 않는다");
  assert.deepEqual(d({ username: "me@x.com", password: "old", items: [it("a", "", "old")] }), ["update", "a", "fill"], "비밀번호가 같아도 아이디가 비었으면 채울지 묻는다");
  assert.deepEqual(d({ username: "me@x.com", password: "new", items: [it("a", "", "old"), it("b", "you@x.com", "zz")] }), ["new", undefined, undefined], "★ 계정이 여럿인 사이트에서는 비밀번호가 다른 아이디 없는 칸을 덮자고 하지 않는다(다른 계정의 것일 수 있다)");
  assert.deepEqual(d({ username: "me@x.com", password: "old", items: [it("a", "", "zz"), it("c", "", "old"), it("b", "you@x.com", "yy")] }), ["update", "c", "fill"], "★ 계정이 여럿이어도 비밀번호가 같은 칸이면 거기에 채운다");
  assert.deepEqual(d({ username: "me@x.com", items: [it("a", "", "p1"), it("b", "", "p2")] }), ["new", undefined, undefined], "아이디 없는 칸이 둘이면 어느 것인지 모른다");
  assert.deepEqual(d({ username: "me@x.com", items: [it("a", "", "old"), it("b", "ME@x.com", "p2")] }), ["update", "b", undefined], "같은 아이디의 칸이 먼저다");
  assert.deepEqual(d({ username: "me@x.com", items: [it("a", "two@x.com", "old")] }), ["new", undefined, undefined], "다른 계정의 칸은 건드리지 않는다");
  assert.deepEqual(d({ retry: "a", items: [it("a", "me@x.com", "old")] }), ["update", "a", "retry"], "★ 같은 화면에 다시 넣은 비밀번호 — 방금 저장한 칸을 고친다");
  assert.equal(d({ retry: "a", password: "old", items: [it("a", "me@x.com", "old")] }), "same");
  assert.deepEqual(d({ retry: "a", username: "two@x.com", items: [it("a", "me@x.com", "old")] }), ["new", undefined, undefined], "다시 넣으며 다른 아이디를 적었으면 다른 계정이다");
  assert.equal(d({ retry: "gone", items: [it("a", "me@x.com", "old")] }), "confirm", "저장한 칸을 지웠으면 재확인 창 규칙으로 돌아간다");
  assert.equal(d({ username: "me@x.com", guess: true, items: [it("a", "me@x.com", "old")] }), "confirm", "★ 재확인 창에 메일 주소가 적혀 있어도 맞는 비밀번호를 덮자고 묻지 않는다");
  assert.equal(d({ username: "me@x.com", guess: true, items: [it("a", "", "old")] }), "confirm");
  assert.deepEqual(d({ username: "me@x.com", guess: true, fresh: true, items: [it("a", "me@x.com", "old")] }), ["update", "a", undefined], "새로 정하는 칸이면 재확인 창이 아니다");
  assert.deepEqual(d({ username: "me@x.com", guess: true, via: "navigated", items: [it("a", "me@x.com", "old")] }), ["update", "a", undefined], "다른 페이지로 간 로그인은 묻는다");
  assert.deepEqual(d({ username: "me@x.com", guess: true, items: [] }), ["new", undefined, undefined]);

  //  탭 — 저장한 화면에 다시 넣으면 간격(30초 · 10초)을 기다리지 않는다
  const L = (password) => ({ step: "login", username: "", password });
  const again = (o = {}) => {
    const w = createLoginWatch(); let t = T0;
    w.seen(1, H, L("p1"), t, "/signup"); assert.ok(w.gone(1, t += 1500)); w.asked(1, t);
    if (o.saved !== false) w.saved(1, H, "/signup", "a", t += 1000);
    w.seen(o.tab || 1, o.host || H, L("p2"), t += o.wait ?? 2000, o.page ?? "/signup");
    return w.gone(o.tab || 1, t + 1500);
  };
  assert.equal(again()?.retry, "a", "★ 저장하고 몇 초 뒤 같은 화면에 다시 넣은 것도 놓치지 않는다");
  assert.equal(again({ saved: false }), null, "저장하지 않았으면 간격을 지킨다");
  assert.equal(again({ page: "/settings/apps" }), null, "다른 화면이면 다시 넣은 것이 아니다");
  assert.equal(again({ tab: 2 }), null, "다른 탭이면 앱 전체 간격을 지킨다");
  assert.equal(again({ wait: 10 * 60_000 }) && "retry" in again({ wait: 10 * 60_000 }), false, "10분이 지나면 다시 넣은 것으로 보지 않는다");

  //  저장
  const items = [it("a", "Me@x.com", "p"), it("n", "", "p")];
  assert.equal(existingFor({ host: H, username: "me@X.com ", items })?.id, "a", "★ 사람이 적은 아이디가 이미 있으면 그 칸");
  assert.equal(existingFor({ host: H, username: "", items }), null, "아이디를 비웠으면 고르지 않는다");
  assert.equal(existingFor({ host: "x.com", username: "me@x.com", items }), null);
  const had = { id: "a", title: "회사 계정", hosts: [H, "login.other.com"], values: { username: "me@x.com", password: "old", otp: "SEED" }, ai_policy: "never" };
  assert.deepEqual(mergeInto(had, { title: H, hosts: [H], values: { username: "me@x.com", password: "new", otp: null }, ai_policy: "always" }),
    { title: "회사 계정", hosts: [H, "login.other.com"], values: { username: "me@x.com", password: "new", otp: "SEED" }, ai_policy: "never" },
    "★ 있던 칸에 합칠 때 2단계 인증 키 · 다른 주소 · 이름 · AI 권한을 잃지 않는다");
  assert.deepEqual(mergeInto(had, { title: H, hosts: [H], values: { password: "new", otp: "NEW" }, ai_policy: "ask" }).values, { username: "me@x.com", password: "new", otp: "NEW" }, "새로 적은 값은 들어간다");
  assert.deepEqual(hostsToSave(H), [H, "login.live.com"], "★ 가입 화면에서 저장해도 로그인 화면에서 쓸 수 있다");
  assert.deepEqual(hostsToSave(H, [H]), [H, "login.live.com"]);
  assert.deepEqual(hostsToSave(H, [".live.com"]), [".live.com"], "이미 덮는 주소면 더하지 않는다");
  assert.deepEqual(hostsToSave("github.com"), ["github.com"]);
  ok("A8 비밀번호만 보이는 화면 — 적힌 계정 읽기 · 아이디 없는 칸 채우기 · 다시 넣은 비밀번호는 그 칸 고치기 · 재확인 창은 그대로 · 같은 계정 하나 · 로그인 주소");
}

// ── A6 배선 ──
{
  const main = read("main/main.mjs");
  const at = main.indexOf('wc.on("will-attach-webview"');
  const seg = main.slice(at, main.indexOf("\n  });\n", at));
  const del = seg.indexOf("for (const k of WEBVIEW_DROPPED_PREFS) delete webPreferences[k]");
  const set = seg.indexOf("webPreferences.preload = SURFACE_LOGIN_PRELOAD");
  assert.ok(del >= 0 && set > del, "★ 페이지가 준 preload 를 지운 뒤에 앱의 로그인 감지 preload 하나만 붙인다");
  assert.match(main, /const SURFACE_LOGIN_PRELOAD = join\(HERE, "\.\.", "preload", "surface-login\.cjs"\)/);
  const on = main.indexOf('ipcMain.on("lively-surface:login-seen"');
  const onSeg = main.slice(on, main.indexOf("\n});\n", on));
  assert.match(onSeg, /isGuest = wc\.getType\(\) === "webview"/, "★ 웹 칸 게스트인지 본다");
  assert.ok(onSeg.indexOf("if (!isGuest) return;") >= 0 && onSeg.indexOf("if (!isGuest) return;") < onSeg.indexOf("normalizeSeen("), "★ 게스트가 아니면 읽기 전에 버린다");
  assert.match(onSeg, /siteOfTabUrl\(wc\.getURL\(\)\)/, "★ 사이트는 메인이 탭의 실제 주소로 정한다(페이지가 정하지 않는다)");
  const before = (seg, a, b) => seg.indexOf(a) >= 0 && seg.indexOf(b) >= 0 && seg.indexOf(a) < seg.indexOf(b);
  assert.ok(before(onSeg, "if (!frame || frame.parent) return;", "normalizeSeen("), "★ 맨 위 프레임에서 온 것만(안에 든 남의 iframe 이 아니다)");
  assert.ok(before(onSeg, "if (!on) { loginWatch.forget(wc.id); return; }", "loginWatch.seen("), "★ 암호 관리가 꺼졌으면 값을 들지도 않는다");
  assert.match(onSeg, /const canAsk = !vaultSave;[\s\S]*loginWatch\.gone\(wc\.id, Date\.now\(\), canAsk\)[\s\S]*loginWatch\.page\(wc\.id, p\.password, Date\.now\(\), canAsk\)/,
    "★ 다른 저장 창이 떠 있으면 꺼내지 않는다(잃지 않는다) · 로그인 됨은 gone · page 로만");
  const ask = main.slice(main.indexOf("function vaultAutosaveAsk("), main.indexOf("\n}\n", main.indexOf("function vaultAutosaveAsk(")));
  assert.ok(before(ask, "if (!cand || vaultSave) return;", "openVaultSaveWindow("), "저장 창은 한 번에 하나");
  assert.ok(before(ask, "if (!d.ask) return;", "loginWatch.asked(wc.id);") && before(ask, "loginWatch.asked(wc.id);", "openVaultSaveWindow("), "★ 간격은 실제로 묻는 때만 센다");
  assert.match(ask, /if \(out\.outcome === "declined"\) loginWatch\.snooze\(cand\.host\);/, "★ [저장 안 함] 한 사이트는 하루 묻지 않는다");
  const surf = main.slice(main.indexOf("if (isSurfaceContents(wc)) {"), main.indexOf("wc.setWindowOpenHandler(", main.indexOf("if (isSurfaceContents(wc)) {")));
  assert.match(surf, /wc\.on\("did-navigate", \(\) => \{ loginWatch\.navigated\(wc\.id\); \}\);/, "다른 페이지로 간 것은 적기만 한다(묻는 것은 page 뒤)");
  assert.ok(!/did-navigate-in-page/.test(surf), "★ 같은 페이지 안 주소 바꾸기로는 묻지 않는다");
  assert.match(main, /setInterval\(\(\) => \{ loginWatch\.sweep\(\); \}, 15_000\)/, "★ 들고 있는 값을 주기적으로 지운다");
  const ctxSeg = main.slice(main.indexOf("ipcMain.handle(IPC_WEB.VAULT_CONTEXT"), main.indexOf('ipcMain.on("lively-surface:login-seen"'));
  assert.match(ctxSeg, /if \(!fromGateway\(e\)\)/, "★ 게이트웨이 화면만 알린다");
  assert.match(main, /if \(after\?\.ok\) noteVaultFill\(d\.host\);/, "암호 관리가 넣은 로그인은 묻지 않게 적어 둔다");
  const web = read("preload/web.cjs");
  assert.ok(web.includes(`"${IPC_WEB.VAULT_CONTEXT}"`) && web.includes(`"${IPC_WEB.VAULT_SAVED}"`), "다리 채널이 계약과 같다");
  assert.match(main, /host\.send\(IPC_WEB\.VAULT_SAVED, \{ \.\.\.signedLocalMeta\(out\.item\)/, "저장 뒤 화면에는 서명 메타(값 없음)만");
  assert.match(main, /autosaveDecide\(\{[^}]*change: cand\.change === true, fresh: cand\.fresh === true, guess: cand\.guess === true, retry: cand\.retry \|\| "", via: cand\.why/, "화면 표시와 까닭을 판정에 넘긴다(#6921)");
  assert.match(ask, /const same = existingFor\(\{ host: cand\.host, username: input\.values\?\.username, items: lv\.entries\(who\) \}\);\s*return same \? lv\.update\(same\.id, mergeInto\(same, input\), who\) : lv\.create\(input, who\);/, "★ 새로 저장하는 창에서 적은 아이디가 이미 있으면 그 칸에 합친다(덮지 않는다)");
  assert.match(ask, /if \(out\.outcome === "saved" && !wc\.isDestroyed\(\)\) loginWatch\.saved\(wc\.id, cand\.host, cand\.page \|\| "", out\.item\.id\);/, "★ 저장한 칸을 적어 둔다(다시 넣으면 그 칸)");
  assert.match(read("renderer/vault-save.js"), /const first = auto \? \(v\.username \? "save" : "username"\)/, "아이디를 못 본 로그인은 저장 창이 아이디 칸부터 연다(#6921)");
  ok("A6 배선 — preload 하나 · 게스트 맨 위 프레임만 · 실제 주소 · 꺼졌으면 안 듦 · 창 떠 있으면 둠 · 거절은 하루 · sweep · 게이트웨이만 · 채널 · 메타만");
}

console.log(`\nvault-autosave: ${pass} 묶음 통과`);
