// 암호 관리(#5918) — 사람이 라이블리 브라우저에서 **직접 로그인하면** «이 컴퓨터에 저장할까요?» 를 묻는가.
//  원준 2026-12-06 «방금 로그인 했는데 왜 암호 관리 관련한거 안띄워?» — 그 전에는 AI 가 vault_save_ask 를 부를 때만 물었다.
//  실행: node desktop/main/vault-autosave.test.mjs
//  엣지 표:
//   A1 preload 가 보낸 것의 모양(login · user · gone · 빈 비밀번호 · 1000자 넘음 · 줄바꿈 · 모르는 단계)
//   A2 물을지(묻지 않기 사이트 · 방금 넣은 값(3분 경계) · 같은 값 · 다른 비밀번호 = 바꾸기 · 대소문자 · 다른 아이디 · 아이디 없는 같은 비밀번호 · 앞 점 사이트)
//   A3 탭마다 잠시 든다(60초 경계 · 한 번만 · 두 화면 로그인의 아이디 · 다른 사이트 아이디는 안 씀 · 30초 안 두 번 안 묻기 · 탭 닫힘)
//   A4 탭 preload(vm 으로 실제 파일을 돌린다) — 비밀번호 + 앞 아이디 · Enter · 첫 화면 아이디 · 숨은 칸 · 3초 안 중복 · 페이지에 내놓는 것 없음
//   A5 «이 사이트는 묻지 않기» 가 키체인 파일에 남는다(다시 열어도) · entries 는 이 사람 칸만
//   A6 배선 — 웹 칸에 붙는 preload 는 이것 하나 · 게스트에서 온 것만 · 화면이 켰다고 알린 때만 묻는다 · 다리 채널 일치
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { ASK_GAP_MS, RECENT_FILL_MS, SEEN_TTL_MS, createLoginWatch, decide, normalizeSeen, sameSite } from "./vault-autosave.mjs";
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
  assert.deepEqual(decide({ ...base, host: "evilgoogle.com" }), { ask: true, mode: "new" }, "앞 점 사이트 규칙 — evilgoogle.com 은 .google.com 이 아니다");
  assert.deepEqual(decide({ ...base, host: "" }), { ask: false, why: "no-host" });
  ok("A2 물을지 — 묻지 않기 · 방금 넣음(3분 경계) · 같은 값 · 바꾸기 · 새로 · 아이디 없는 같은 비밀번호 · 앞 점 규칙");
}

// ── A3 탭마다 ──
{
  const W = createLoginWatch();
  const t0 = 5_000_000;
  W.seen(1, "github.com", { step: "login", username: "me", password: "p" }, t0);
  assert.equal(W.ready(1, "navigated", t0 + SEEN_TTL_MS + 1), null, "60초 넘으면 로그인이 안 된 것");
  W.seen(1, "github.com", { step: "login", username: "me", password: "p" }, t0);
  const c = W.ready(1, "navigated", t0 + SEEN_TTL_MS);
  assert.equal(c?.host, "github.com"); assert.equal(c?.password, "p"); assert.equal(c?.why, "navigated");
  assert.equal(W.ready(1, "navigated", t0 + SEEN_TTL_MS + 10), null, "한 번만 꺼낸다");
  W.seen(1, "github.com", { step: "login", username: "me", password: "p2" }, t0 + 1000);
  assert.equal(W.ready(1, "gone", t0 + 2000), null, "30초 안에 두 번 묻지 않는다");
  W.seen(1, "github.com", { step: "login", username: "me", password: "p3" }, t0 + SEEN_TTL_MS + ASK_GAP_MS);
  assert.equal(W.ready(1, "gone", t0 + SEEN_TTL_MS + ASK_GAP_MS + 1)?.password, "p3", "30초 지나면 다시 묻는다");

  //  두 화면 로그인(구글) — 첫 화면 아이디를 비밀번호 화면에 쓴다
  W.seen(2, "accounts.google.com", { step: "user", username: "me@gmail.com" }, t0);
  W.seen(2, "accounts.google.com", { step: "login", username: "", password: "gp" }, t0 + 5000);
  assert.equal(W.ready(2, "navigated", t0 + 6000)?.username, "me@gmail.com");
  //  다른 사이트의 첫 화면 아이디는 쓰지 않는다
  W.seen(3, "login.example.com", { step: "user", username: "a@x.com" }, t0);
  W.seen(3, "github.com", { step: "login", username: "", password: "q" }, t0 + 1000);
  assert.equal(W.ready(3, "navigated", t0 + 2000)?.username, "");
  assert.ok(sameSite("accounts.google.com", "myaccount.google.com") && !sameSite("google.com.evil.io", "google.com"));
  //  닫힌 탭은 버린다
  W.seen(4, "a.com", { step: "login", username: "u", password: "x" }, t0);
  W.forget(4);
  assert.equal(W.ready(4, "navigated", t0 + 1), null);
  ok("A3 탭마다 — 60초 경계 · 한 번만 · 30초 간격 · 두 화면 아이디(같은 사이트만) · 닫힌 탭은 버림");
}

// ── A4 탭 preload — 실제 파일을 vm 으로 돌린다(가짜 DOM) ──
function runPreload() {
  const sent = [];
  const listeners = {};
  const timers = [];
  const el = (props) => ({ disabled: false, offsetWidth: 100, offsetHeight: 20, form: null, getAttribute: () => null, closest: () => null, ...props });
  const doc = { inputs: [], querySelectorAll: (sel) => (sel === "input" ? doc.inputs : []) };
  const ctx = {
    require: (m) => { assert.equal(m, "electron", "preload 는 electron 말고 아무것도 불러오지 않는다"); return { ipcRenderer: { send: (ch, p) => sent.push(JSON.parse(JSON.stringify([ch, p]))) } }; },
    window: { addEventListener: (ev, fn, cap) => { assert.equal(cap, true, "캡처 단계로 듣는다(페이지가 막기 전에)"); listeners[ev] = fn; } },
    document: doc, setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout: () => undefined, Date, Array, String, JSON,
  };
  vm.runInNewContext(read("preload/surface-login.cjs"), ctx, { filename: "surface-login.cjs" });
  return { sent, listeners, doc, el, timers };
}
{
  const P = runPreload();
  const email = P.el({ type: "email", name: "email", value: "me@x.com" });
  const pw = P.el({ type: "password", name: "pw", value: "secret" });
  P.doc.inputs = [email, pw];
  const btn = P.el({ tagName: "BUTTON" });
  btn.closest = (sel) => (sel.includes("button") ? btn : null);
  P.listeners.click({ target: btn });
  assert.deepEqual(P.sent, [["lively-surface:login-seen", { step: "login", username: "me@x.com", password: "secret" }]]);
  P.listeners.click({ target: btn });
  assert.equal(P.sent.length, 1, "3초 안 같은 것은 한 번만");
  //  사라짐 — 비밀번호 칸이 없어지면 gone
  P.doc.inputs = [];
  P.timers.shift()();
  assert.deepEqual(P.sent[1], ["lively-surface:login-seen", { step: "gone" }]);

  const Q = runPreload();
  const id = Q.el({ type: "text", name: "identifier", value: "me@gmail.com", tagName: "INPUT" });
  Q.doc.inputs = [id];
  Q.listeners.keydown({ key: "Enter", isComposing: false, target: id });
  assert.deepEqual(Q.sent, [["lively-surface:login-seen", { step: "user", username: "me@gmail.com" }]], "첫 화면 Enter — 아이디만");
  const hidden = Q.el({ type: "password", value: "x", offsetWidth: 0, offsetHeight: 0, getClientRects: () => [], tagName: "INPUT" });
  Q.doc.inputs = [hidden];
  Q.listeners.keydown({ key: "Enter", isComposing: false, target: hidden });
  assert.equal(Q.sent.length, 1, "숨은 비밀번호 칸은 보내지 않는다");
  //  보이는 칸이면 같은 자리에서 보낸다 — 위 단언이 «아무 일도 안 일어나서» 통과한 것이 아님을 확인
  const seen = Q.el({ type: "password", value: "x", tagName: "INPUT" });
  Q.doc.inputs = [seen];
  Q.listeners.keydown({ key: "Enter", isComposing: false, target: seen });
  assert.deepEqual(Q.sent[1], ["lively-surface:login-seen", { step: "login", username: "", password: "x" }]);
  const id2 = Q.el({ type: "email", name: "email", value: "other@x.com", tagName: "INPUT" });
  Q.doc.inputs = [id2];
  Q.listeners.keydown({ key: "a", isComposing: false, target: id2 });
  Q.listeners.keydown({ key: "Enter", isComposing: true, target: id2 });
  assert.equal(Q.sent.length, 2, "Enter 아닌 키 · 한글 조합 중 Enter 는 무시");
  Q.listeners.keydown({ key: "Enter", isComposing: false, target: id2 });
  assert.deepEqual(Q.sent[2], ["lively-surface:login-seen", { step: "user", username: "other@x.com" }], "조합이 끝난 Enter 는 보낸다");

  //  주석은 빼고 본다(주석에 «contextBridge 없음» 같은 설명이 있다).
  const src = read("preload/surface-login.cjs").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  assert.ok(!/contextBridge|exposeInMainWorld/.test(src), "★ 페이지에 아무것도 내놓지 않는다");
  assert.ok(!/ipcRenderer\.(invoke|sendSync)/.test(src), "메인에 묻지 않는다 — 보내기만");
  ok("A4 탭 preload — 비밀번호 + 앞 아이디 · 중복 3초 · 사라짐 · 첫 화면 아이디 · 숨은 칸 · Enter 만 · 페이지에 내놓는 것 없음");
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
  const rd = main.indexOf("function vaultAutosaveReady(");
  const rdSeg = main.slice(rd, main.indexOf("\n}\n", rd));
  assert.ok(rdSeg.indexOf("vaultContexts.get(") >= 0 && rdSeg.indexOf("if (!ctx) return;") >= 0 && rdSeg.indexOf("if (!ctx) return;") < rdSeg.indexOf("openVaultSaveWindow("),
    "★ 화면이 «암호 관리 켜짐» 을 알린 때만 묻는다");
  assert.ok(rdSeg.indexOf("if (vaultSave) return;") >= 0, "저장 창은 한 번에 하나");
  const ctxSeg = main.slice(main.indexOf("ipcMain.handle(IPC_WEB.VAULT_CONTEXT"), main.indexOf('ipcMain.on("lively-surface:login-seen"'));
  assert.match(ctxSeg, /if \(!fromGateway\(e\)\)/, "★ 게이트웨이 화면만 알린다");
  assert.match(main, /if \(after\?\.ok\) noteVaultFill\(d\.host\);/, "암호 관리가 넣은 로그인은 묻지 않게 적어 둔다");
  const web = read("preload/web.cjs");
  assert.ok(web.includes(`"${IPC_WEB.VAULT_CONTEXT}"`) && web.includes(`"${IPC_WEB.VAULT_SAVED}"`), "다리 채널이 계약과 같다");
  assert.match(main, /host\.send\(IPC_WEB\.VAULT_SAVED, \{ \.\.\.signedLocalMeta\(out\.item\)/, "저장 뒤 화면에는 서명 메타(값 없음)만");
  ok("A6 배선 — preload 하나 · 게스트만 · 실제 주소 · 켜짐 알린 때만 · 게이트웨이만 · 넣은 값 적기 · 채널 일치 · 메타만");
}

console.log(`\nvault-autosave: ${pass} 묶음 통과`);
