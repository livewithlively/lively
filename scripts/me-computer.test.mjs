#!/usr/bin/env node
// #5965 «창은 하나» — 설정 «이 컴퓨터»(web/v2/me-computer.ts · web/lib/computer-rules.ts).
//
//  데스크톱 앱이 따로 띄우던 창(AI 도구 연결 · 웹에서 이 컴퓨터 쓰기 · 점검)을 없애고 그 일을 설정 칸이 한다. 앱은 상태를 주고
//  이름 붙은 고정 동작만 받는다(window.livelyDesktop.computer). 여기서는 ① 상태를 읽고 무엇을 말할지 정하는 판정(순수 — 표),
//  ② 그 칸이 다리의 어떤 동작을 몇 번 · 무슨 값으로 부르는지(헤드리스 크롬 — 부작용)를 잰다. 문구는 단언하지 않는다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  C. 머리말 — 겹치면 먼저 풀 것부터
//   C1  도는 작업이 있다(다른 문제가 겹쳐도)              → busy · 버튼 없음
//   C2  도구를 못 찾음                                    → warn · 설정
//   C3  도구가 손상됨(C2 와 말이 다르다)                  → warn · 설정
//   C4  설정 전                                           → todo · 설정
//   C5  설정을 미뤄 둠(C4 와 말이 다르다)                 → todo · 설정
//   C6  설정 끝 · 다른 워크스페이스에 매임                → warn · 설정 · 그 주소를 말한다
//   C7  설정 끝 · 같은 워크스페이스 · 도구가 낡음         → warn · 업데이트
//   C8  설정 끝 · 도는 중 · 연결됨                        → ok · 버튼 없음
//   C9  설정 끝 · 도는 중 · 연결 아님(false · 모름)       → todo · 버튼 없음
//   C10 설정 끝 · 꺼짐                                    → todo · 켜기
//   C11 순서 — 도구 없음 > 설정 전 > 다른 워크스페이스 > 낡음
//  B. 다른 워크스페이스에 매였나 — 매인 곳 모름 · 깨진 주소 → 아니다 / 같은 출처(경로만 다름) → 아니다 / 호스트 · 포트가 다름 → 그렇다
//  S. 상태 읽기 — 객체 아님 · 도구 목록 없음 → null / 빠진 칸은 «아니다 · 모른다» / id 없는 도구는 버림 / 참이 아닌 값("true")은 거짓
//  K. 미리 고를 도구 — 이 컴퓨터에 있거나 이미 연결된 것 / 하나도 없으면 빈 목록
//  G. 도구 꼬리표 — 연결됨 > 있음 > 못 찾음
//  A. 동작 결과 — ok · 실패(error/text) · 그만둠(cancelled — 실패가 아니다) · 모양 아님
//  D. 설정 칸(런타임)
//   D1  다리가 없다 → 다룰 수 없다고 본다 / 다리가 있다 → 처음 펼 때 상태를 한 번 읽는다
//   D2  [설정 시작] → setupApply 1회 · 이 컴퓨터에 있는 도구만 · 화면 순서대로
//   D3  도구를 다 끄고 [설정 시작] → 부르지 않는다
//   D4  도는 동안 버튼이 잠긴다 — 같은 버튼을 또 눌러도 한 번만 부른다 · 잠금이 풀린 버튼이 눌려도 더 부르지 않는다(문이 둘)
//   D5  꺼짐 → [켜기] = nodeStart 1회 / 켜짐 → [끄기] = nodeStop 1회
//   D6  자동 시작 스위치 → setAutolaunch 에 boolean 그대로
//   D7  사람이 그만둔 동작(cancelled) → 실패로 알리지 않는다
//   D8  앱이 알려 온 변화(onChange)로 다시 그린다 · 칸이 문서에서 떨어지면 구독을 푼다
//   D9  [점검] → doctor 1회 · 그 글이 보인다 / 진행(onProgress)의 글이 기록에 쌓인다
//   D10 앱 메뉴 «이 컴퓨터 설정…» — section=computer 일 때만 콜백 · 다리가 없으면 조용히
//   D11 [기록 보기] → logTail 1회 · 다리가 준 글(계약: 문자열 한 덩어리)이 그대로 보인다 / 빈 글이면 그 글 대신 «없다» 는 말(빈 칸이 아니다)
//  크롬이 없는 면에서는 런타임 행(D)을 건너뛴다 — 순수 행은 늘 돈다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const HERE = path.resolve(import.meta.dirname, "..");
const ROOT = process.env.SRC_ROOT || HERE;
const out = mkdtempSync(path.join(tmpdir(), "computer-rules-"));
execFileSync(path.join(HERE, "node_modules/.bin/tsc"),
  [path.join(ROOT, "web/lib/computer-rules.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const { actionResult, boundElsewhere, computerHead, defaultToolPicks, readComputerState, toolBadge } = await import(path.join(out, "computer-rules.js"));

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

const HERE_URL = "https://acme.example.test";
const TOOLS = [
  { id: "claude", label: "Claude Code", detected: true, installed: true },
  { id: "codex", label: "Codex", detected: true, installed: false },
  { id: "cursor", label: "Cursor", detected: false, installed: false },
];
const st = (o = {}) => ({
  appVersion: "0.1.500", kitVersion: "0.1.500", cli: { found: true, outdated: false, broken: false }, setup: { done: true, skipped: false },
  tools: TOOLS, node: { running: true, connected: true }, autolaunch: true, gatewayUrl: HERE_URL, account: "me@example.test", busy: null, ...o,
});
const head = (o) => computerHead(st(o), HERE_URL);

t("C1 ★ 도는 작업이 있으면 그것만 말한다 — 다른 문제가 겹쳐도 버튼을 권하지 않는다", () => {
  const h = head({ busy: "이 컴퓨터 설정", cli: { found: false, outdated: true, broken: true }, setup: { done: false, skipped: false } });
  assert.equal(h.tone, "busy"); assert.equal(h.action, null); assert.equal(h.body, "이 컴퓨터 설정");
});
t("C2·C3 도구를 못 찾았거나 손상됐다 — 고쳐야 한다 · 설정을 권한다 · 두 경우의 말이 다르다", () => {
  const none = head({ cli: { found: false, outdated: false, broken: false } });
  const broken = head({ cli: { found: true, outdated: false, broken: true } });
  for (const h of [none, broken]) { assert.equal(h.tone, "warn"); assert.equal(h.action, "setup"); }
  assert.notEqual(none.title, broken.title);
});
t("C4·C5 ★ 설정 전 · 미뤄 둠 — 할 일이 남았다 · 설정을 권한다 · 두 경우의 말이 다르다", () => {
  const fresh = head({ setup: { done: false, skipped: false } });
  const later = head({ setup: { done: false, skipped: true } });
  for (const h of [fresh, later]) { assert.equal(h.tone, "todo"); assert.equal(h.action, "setup"); }
  assert.notEqual(fresh.title, later.title);
});
t("C6 ★ 다른 워크스페이스에 매여 있다 — 고쳐야 한다 · 그 주소를 말한다", () => {
  const h = head({ gatewayUrl: "https://other.example.test/ui/" });
  assert.equal(h.tone, "warn"); assert.equal(h.action, "setup");
  assert.ok(h.body.includes("other.example.test"), `매인 곳을 말하지 않는다: ${h.body}`);
  assert.ok(!h.body.includes("https://"), "주소에 프로토콜까지 적는다");
});
t("C7 도구가 낡았다 — 업데이트를 권한다", () => {
  const h = head({ cli: { found: true, outdated: true, broken: false } });
  assert.equal(h.tone, "warn"); assert.equal(h.action, "kit-update");
});
t("C8 ★ 다 됐다 — 도는 중이고 연결됐다 · 권할 버튼이 없다", () => {
  const h = head(); assert.equal(h.tone, "ok"); assert.equal(h.action, null);
});
t("C9 도는데 아직 연결이 아니다(false · 모름) — 다 됐다고 하지 않는다", () => {
  for (const connected of [false, null]) { const h = head({ node: { running: true, connected } }); assert.equal(h.tone, "todo"); assert.equal(h.action, null); }
});
t("C10 ★ 꺼져 있다 — 켜기를 권한다(연결 표시가 남아 있어도)", () => {
  for (const connected of [false, null, true]) { const h = head({ node: { running: false, connected } }); assert.equal(h.tone, "todo"); assert.equal(h.action, "node-start"); }
});
t("C11 순서 — 도구 없음 > 설정 전 > 다른 워크스페이스 > 낡음", () => {
  const all = { cli: { found: false, outdated: true, broken: false }, setup: { done: false, skipped: false }, gatewayUrl: "https://other.example.test" };
  assert.match(head(all).title, /설치되지/);
  assert.equal(head({ ...all, cli: { found: true, outdated: true, broken: false } }).tone, "todo");                       // 설정 전
  assert.ok(head({ ...all, cli: { found: true, outdated: true, broken: false }, setup: { done: true, skipped: false } }).body.includes("other.example.test"));
  assert.equal(head({ cli: { found: true, outdated: true, broken: false } }).action, "kit-update");
});

t("B ★ 다른 워크스페이스에 매였나 — 모르면 아니다 · 같은 출처면 아니다 · 호스트나 포트가 다르면 그렇다", () => {
  assert.equal(boundElsewhere(null, HERE_URL), false);
  assert.equal(boundElsewhere("", HERE_URL), false);
  assert.equal(boundElsewhere("not a url", HERE_URL), false);
  assert.equal(boundElsewhere(HERE_URL, "not a url"), false);
  assert.equal(boundElsewhere(`${HERE_URL}/ui/#/x`, HERE_URL), false);
  assert.equal(boundElsewhere("https://other.example.test", HERE_URL), true);
  assert.equal(boundElsewhere("https://acme.example.test:8443", HERE_URL), true);
  assert.equal(boundElsewhere("http://acme.example.test", HERE_URL), true);
});

t("S ★ 상태 읽기 — 모양이 아니면 null, 빠진 칸은 «아니다 · 모른다», 참이 아닌 값은 거짓", () => {
  for (const bad of [null, undefined, "x", 3, [], {}, { tools: "claude" }]) assert.equal(readComputerState(bad), null, JSON.stringify(bad));
  assert.deepEqual(readComputerState({ tools: [] }), {
    appVersion: "", kitVersion: null, cli: { found: false, outdated: false, broken: false }, setup: { done: false, skipped: false },
    tools: [], node: { running: false, connected: null }, autolaunch: false, gatewayUrl: null, account: null, busy: null,
  });
  const s = readComputerState({
    tools: [{ id: "claude", detected: "true", installed: 1 }, { label: "이름만" }, null, { id: "codex", label: "Codex", detected: true, installed: true }],
    setup: { done: "yes" }, node: { running: true, connected: "true" }, autolaunch: "on", busy: "", cli: null,
  });
  assert.deepEqual(s.tools, [{ id: "claude", label: "claude", detected: false, installed: false }, { id: "codex", label: "Codex", detected: true, installed: true }]);
  assert.equal(s.setup.done, false); assert.equal(s.node.connected, null); assert.equal(s.autolaunch, false); assert.equal(s.busy, null);
  assert.deepEqual(readComputerState(st()), st(), "온전한 상태는 그대로 읽힌다");
});
t("K 미리 고를 도구 — 이 컴퓨터에 있거나 이미 연결된 것. 하나도 없으면 고르지 않는다", () => {
  assert.deepEqual(defaultToolPicks(st()), ["claude", "codex"]);
  assert.deepEqual(defaultToolPicks(st({ tools: [{ id: "a", label: "A", detected: false, installed: true }, { id: "b", label: "B", detected: false, installed: false }] })), ["a"]);
  assert.deepEqual(defaultToolPicks(st({ tools: [] })), []);
});
t("G 도구 꼬리표 — 연결됨이 먼저, 그다음 있음, 아니면 못 찾음", () => {
  assert.equal(toolBadge(TOOLS[0]).tone, "ok");
  assert.notEqual(toolBadge(TOOLS[0]).text, toolBadge(TOOLS[1]).text);
  assert.notEqual(toolBadge(TOOLS[1]).text, toolBadge(TOOLS[2]).text);
  assert.equal(toolBadge({ id: "x", label: "X", detected: false, installed: true }).tone, "ok");
});
t("A2 ★ 상태로 답하는 동작 — ok 칸이 없고 상태 꼴(tools 목록)이면 해낸 것이다 · 상태 꼴도 아니면 실패", () => {
  assert.deepEqual(actionResult(st()), { ok: true, cancelled: false, text: "" });
  assert.deepEqual(actionResult({ tools: "x" }), { ok: false, cancelled: false, text: "" });
  assert.deepEqual(actionResult({ ok: false, tools: [] }), { ok: false, cancelled: false, text: "" }, "ok 칸이 있으면 그 값을 따른다");
  assert.deepEqual(actionResult([]), { ok: false, cancelled: false, text: "" });
});
t("A ★ 동작 결과 — 사람이 그만둔 것은 실패가 아니다 · 모양이 아니면 실패", () => {
  assert.deepEqual(actionResult({ ok: true, text: "끝" }), { ok: true, cancelled: false, text: "끝" });
  assert.deepEqual(actionResult({ ok: false, error: "안 됨" }), { ok: false, cancelled: false, text: "안 됨" });
  assert.deepEqual(actionResult({ ok: false, cancelled: true }), { ok: false, cancelled: true, text: "" });
  assert.deepEqual(actionResult({ ok: "true" }), { ok: false, cancelled: false, text: "" });
  for (const bad of [null, undefined, "ok", 1]) assert.deepEqual(actionResult(bad), { ok: false, cancelled: false, text: "" });
});

// ── 런타임 ──
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 런타임 행(D)을 건너뜁니다(CHROME_BIN 으로 지정)"); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }
const CSS = ["01-base.css", "03-components.css", "46-v2-me.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "export { computerPane, computerBridge, onOpenComputerSettings } from './web/v2/me-computer.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "MC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const MC = (new Function(document.getElementById("src").textContent + "\n;return MC;"))();
  const TOOLS = [
    { id: "claude", label: "Claude Code", detected: true, installed: true },
    { id: "codex", label: "Codex", detected: true, installed: false },
    { id: "cursor", label: "Cursor", detected: false, installed: false },
  ];
  const base = (o) => Object.assign({
    appVersion: "0.1.500", kitVersion: "0.1.500", cli: { found: true, outdated: false, broken: false }, setup: { done: false, skipped: false },
    tools: TOOLS, node: { running: false, connected: null }, autolaunch: false, gatewayUrl: location.origin, account: "me@example.test", busy: null,
  }, o || {});
  const pane = (title, hint, ...kids) => { const d = document.createElement("div"); d.className = "v2me-pane"; for (const k of kids) if (k) d.appendChild(k); return d; };
  //  오류 알림만 센다(web/lib/overlay.ts toast — 오류는 .coral). 알림은 쌓이므로 행마다 앞뒤의 차이를 본다.
  const toasts = () => document.querySelectorAll("#toasts > .toast.coral").length;

  // D1 — 다리가 없다
  R.d1 = { none: MC.computerBridge() === null };
  let settingsCb = 0;
  const offNone = MC.onOpenComputerSettings(() => { settingsCb++; });
  R.d10 = { offNoneIsFn: typeof offNone === "function" };

  //  가짜 다리 — 부른 것을 적고, 답은 행마다 갈아 끼운다.
  const calls = []; let state = base(); let hold = null; let answer = {};
  const subs = { change: new Set(), progress: new Set(), settings: new Set() }; const offs = { change: 0, progress: 0 };
  //  답의 꼴은 계약 그대로다(desktop/main/ipc-contract.mjs IPC_WEB) — 켜기 · 끄기 · 자동 시작 · 나중에는 **상태**로 답하고(ok 칸 없음),
  //   설정은 { ok, error?, cancelled?, state }, 점검 · 키트 업데이트는 { ok, text, cancelled? } 로, 기록 보기(logTail)는 **글 한 덩어리**로 답한다.
  const STATE_ANSWER = new Set(["nodeStart", "nodeStop", "setAutolaunch", "setupSkip"]);
  const answerOf = (name) => name in answer ? answer[name] : (STATE_ANSWER.has(name) ? state : name === "setupApply" ? { ok: true, state } : name === "logTail" ? "" : { ok: true, text: "" });
  const reply = (name, arg) => { calls.push(arg === undefined ? [name] : [name, arg]); if (hold) return hold.then(() => answerOf(name)); return Promise.resolve(answerOf(name)); };
  window.livelyDesktop = {
    computer: {
      state: () => { calls.push(["state"]); return Promise.resolve(state); },
      nodeStart: () => reply("nodeStart"), nodeStop: () => reply("nodeStop"),
      setAutolaunch: (on) => reply("setAutolaunch", on),
      setupApply: (o) => reply("setupApply", o), setupSkip: () => reply("setupSkip"),
      doctor: () => reply("doctor"), kitUpdate: () => reply("kitUpdate"), checkUpdate: () => reply("checkUpdate"), logTail: () => reply("logTail"),
      onChange: (cb) => { subs.change.add(cb); return () => { subs.change.delete(cb); offs.change++; }; },
      onProgress: (cb) => { subs.progress.add(cb); return () => { subs.progress.delete(cb); offs.progress++; }; },
    },
    onOpenSettings: (cb) => { subs.settings.add(cb); return () => subs.settings.delete(cb); },
  };
  const count = (n) => calls.filter((c) => c[0] === n).length;
  const argsOf = (n) => calls.filter((c) => c[0] === n).map((c) => c[1]);
  const host = document.getElementById("root");
  let P = null;
  const mount = async () => { host.replaceChildren(); P = MC.computerPane(pane); host.appendChild(P.node); P.init(); await sleep(30); };
  const btn = (text) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent.trim() === text);
  const headCls = () => (host.querySelector(".v2mc-head") || {}).className;
  const tools = () => Array.from(host.querySelectorAll(".v2mc-tool-in"));

  // D1 — 다리가 있다
  await mount();
  R.d1.has = MC.computerBridge() !== null; R.d1.stateCalls = count("state"); R.d1.head = headCls(); R.d1.checked = tools().map((b) => b.checked);

  // D2 — 설정 시작(머리말의 주된 버튼)
  host.querySelector(".v2mc-head .btn-primary").click(); await sleep(40);
  R.d2 = { applies: argsOf("setupApply") };

  // D3 — 도구를 다 끄고
  for (let i = 0; i < 3; i++) { const b = tools()[i]; if (b.checked) { b.click(); await sleep(5); } }   // 누를 때마다 다시 그려진다 — 매번 새로 찾는다
  const a3 = count("setupApply"), t3 = toasts();
  host.querySelector(".v2mc-head .btn-primary").click(); await sleep(40);
  R.d3 = { applies: count("setupApply") - a3, told: toasts() - t3, checked: tools().map((b) => b.checked) };

  // D4 — 도는 동안 잠긴다
  await mount();
  let release; hold = new Promise((z) => { release = z; });
  const a4 = count("setupApply");
  host.querySelector(".v2mc-head .btn-primary").click(); await sleep(20);
  const disabledAll = Array.from(host.querySelectorAll("button, input")).every((b) => b.disabled);
  //  잠긴 버튼은 눌러도 아무 일이 없다. 그 잠금을 걷고 눌러도(다시 그리기 전의 버튼이 눌린 경우) 더 부르지 않아야 한다 — 문이 둘이다.
  const again = host.querySelector(".v2mc-head .btn-primary"); if (again) { again.click(); again.disabled = false; again.click(); }
  const dr = btn("점검"); if (dr) { dr.click(); dr.disabled = false; dr.click(); }
  await sleep(20);
  R.d4 = { disabledAll, applies: count("setupApply") - a4, doctor: count("doctor") };
  release(); hold = null; await sleep(40);
  R.d4.after = Array.from(host.querySelectorAll("button")).some((b) => !b.disabled);

  // D5 — 켜기 / 끄기
  const t5 = toasts();
  state = base({ setup: { done: true, skipped: false } }); await mount();
  R.d5 = { headOff: headCls() };
  host.querySelector(".v2mc-head .btn-primary").click(); await sleep(30);
  R.d5.start = count("nodeStart");
  state = base({ setup: { done: true, skipped: false }, node: { running: true, connected: true } }); await mount();
  R.d5.headOn = headCls(); R.d5.headBtn = !!host.querySelector(".v2mc-head .btn");
  btn("끄기").click(); await sleep(30);
  R.d5.stop = count("nodeStop");

  // D6 — 자동 시작
  const sw = host.querySelector('input[role="switch"]');
  sw.click(); await sleep(30);
  R.d6 = { args: argsOf("setAutolaunch") };

  // D5b — 상태로 답하는 동작이 해냈으면 오류로 알리지 않는다(켜기 · 끄기 · 자동 시작 — 위 D5 · D6 에서 이미 눌렀다)
  R.d5.toldAfterOk = toasts() - t5;

  // D7 — 그만둔 동작(확인 창의 [취소]) · 진짜 실패
  answer = { kitUpdate: { ok: false, cancelled: true, text: "취소했습니다." } };
  const t7 = toasts();
  btn("라이블리 도구 업데이트").click(); await sleep(30);
  R.d7 = { told: toasts() - t7, kit: count("kitUpdate"), report: (host.querySelector(".v2mc-report") || {}).hidden === false ? host.querySelector(".v2mc-report").textContent : "" };
  answer = { kitUpdate: { ok: false, text: "" } };
  btn("라이블리 도구 업데이트").click(); await sleep(30);
  R.d7.toldOnFail = toasts() - t7;
  answer = {};

  // D9 — 점검 · 진행
  answer = { doctor: { ok: true, text: "✓ 연결 — 정상" } };
  btn("점검").click(); await sleep(30);
  R.d9 = { doctor: count("doctor"), report: (host.querySelector(".v2mc-report") || {}).textContent, reportShown: !(host.querySelector(".v2mc-report") || {}).hidden };
  for (const cb of subs.progress) cb({ step: "x", text: "도구 연결 — 완료" });
  await sleep(10);
  R.d9.log = (host.querySelector(".v2mc-log") || {}).textContent;
  answer = {};

  // D11 — 기록 보기(계약: 글 한 덩어리)
  const report = () => { const r = host.querySelector(".v2mc-report"); return r && !r.hidden ? r.textContent : null; };
  answer = { logTail: "노드 시작\n연결됨" };
  const l11 = count("logTail");
  btn("기록 보기").click(); await sleep(30);
  R.d11 = { calls: count("logTail") - l11, text: report() };
  answer = { logTail: "" };
  btn("기록 보기").click(); await sleep(30);
  R.d11.empty = report();
  answer = {};

  // D8 — 앱이 알려 온 변화 · 떨어지면 구독을 푼다
  R.d8 = { subs: subs.change.size };
  for (const cb of subs.change) cb(base({ setup: { done: true, skipped: false }, node: { running: false, connected: null } }));
  await sleep(20);
  R.d8.head = headCls(); R.d8.offBtn = !!btn("끄기");
  const o0 = Object.assign({}, offs);   // 앞 행들이 세웠다 걷은 칸의 해제는 빼고 센다
  host.replaceChildren(); await sleep(5);
  for (const cb of [...subs.change]) cb(base());
  await sleep(10);
  R.d8.after = { change: subs.change.size, progress: subs.progress.size, offs: { change: offs.change - o0.change, progress: offs.progress - o0.progress } };

  // D10 — 앱 메뉴
  const off = MC.onOpenComputerSettings(() => { settingsCb++; });
  for (const cb of subs.settings) { cb({ section: "profile" }); cb(null); cb({ section: "computer" }); }
  R.d10.cb = settingsCb; R.d10.offIsFn = typeof off === "function";

  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "me-computer-", virtualTimeBudget: 30000, timeoutMs: 90000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);

t("D1 ★ 다리가 없으면 다룰 수 없다고 본다 / 있으면 처음 펼 때 상태를 한 번 읽고 그린다", () => {
  assert.equal(R.d1.none, true, "★ 다리가 없는데 «이 컴퓨터» 를 다룰 수 있다고 한다");
  assert.equal(R.d1.has, true);
  assert.equal(R.d1.stateCalls, 1);
  assert.match(R.d1.head, /\bv2mc-todo\b/);
  assert.deepEqual(R.d1.checked, [true, true, false], "이 컴퓨터에 있는 도구만 미리 고른다");
});
t("D2 ★ [설정 시작] → 설정을 한 번 청한다 — 이 컴퓨터에 있는 도구만, 화면 순서대로", () => {
  assert.deepEqual(R.d2.applies, [{ tools: ["claude", "codex"] }]);
});
t("D3 ★ 도구를 하나도 고르지 않았으면 청하지 않고 알린다", () => {
  assert.deepEqual(R.d3.checked, [false, false, false]);
  assert.equal(R.d3.applies, 0, "★ 고른 도구 없이 설정을 청했다");
  assert.ok(R.d3.told >= 1, "왜 안 되는지 알리지 않는다");
});
t("D4 ★ 도는 동안은 잠긴다 — 같은 버튼 · 다른 버튼을 눌러도 더 부르지 않는다. 끝나면 풀린다", () => {
  assert.equal(R.d4.disabledAll, true, "도는 동안 누를 수 있는 것이 남아 있다");
  assert.equal(R.d4.applies, 1, `★ 설정을 ${R.d4.applies}번 청했다`);
  assert.equal(R.d4.doctor, 0, "도는 동안 점검이 돌았다");
  assert.equal(R.d4.after, true, "끝났는데 잠긴 채다");
});
t("D5b ★ 상태로 답하는 동작(켜기 · 끄기 · 자동 시작)이 해냈으면 오류로 알리지 않는다 — 계약의 답에는 ok 칸이 없다", () => {
  assert.equal(R.d5.toldAfterOk, 0, `알림 ${R.d5.toldAfterOk}개 — 해낸 동작을 실패로 알렸다`);
});
t("D5 ★ 꺼져 있으면 [켜기] 가 켜고, 켜져 있으면 [끄기] 가 끈다", () => {
  assert.match(R.d5.headOff, /\bv2mc-todo\b/);
  assert.equal(R.d5.start, 1);
  assert.match(R.d5.headOn, /\bv2mc-ok\b/);
  assert.equal(R.d5.headBtn, false, "다 됐는데 머리말에 버튼을 권한다");
  assert.equal(R.d5.stop, 1);
});
t("D6 자동 시작 스위치 — 켬/끔을 boolean 그대로 넘긴다", () => assert.deepEqual(R.d6.args, [true]));
t("D7 ★ 사람이 그만둔 동작은 실패로 알리지 않는다 — 진짜 실패는 알린다", () => {
  assert.equal(R.d7.kit, 1, "버튼이 키트 업데이트를 부르지 않았다(관측 장치가 죽어 있다)");
  assert.equal(R.d7.told, 0, "★ 그만둔 것을 실패라고 알렸다");
  assert.equal(R.d7.report, "", "★ 그만둔 것의 글(«취소했습니다»)을 결과로 보였다");
  assert.ok(R.d7.toldOnFail >= 1, "실패를 알리지 않는다");
});
t("D8 ★ 앱이 알려 온 변화로 다시 그린다 · 칸이 문서에서 떨어지면 구독을 푼다(리스너가 쌓이지 않는다)", () => {
  assert.equal(R.d8.subs, 1);
  assert.match(R.d8.head, /\bv2mc-todo\b/); assert.equal(R.d8.offBtn, false, "꺼졌다고 알려 왔는데 [끄기] 가 남아 있다");
  assert.deepEqual(R.d8.after, { change: 0, progress: 0, offs: { change: 1, progress: 1 } });
});
t("D9 [점검] → 한 번 돌리고 그 결과를 보인다 / 진행 글이 기록에 쌓인다", () => {
  assert.equal(R.d9.doctor, 1); assert.equal(R.d9.report, "✓ 연결 — 정상"); assert.equal(R.d9.reportShown, true);
  assert.equal(R.d9.log, "도구 연결 — 완료");
});
t("D11 [기록 보기] → 한 번 부르고 다리가 준 글을 그대로 보인다 · 빈 글이면 «없다» 는 말", () => {
  assert.equal(R.d11.calls, 1, `logTail 부른 수: ${R.d11.calls}`);
  assert.equal(R.d11.text, "노드 시작\n연결됨", `★ 앱이 준 기록이 안 보인다: ${JSON.stringify(R.d11.text)}`);
  assert.ok(R.d11.empty && R.d11.empty !== "노드 시작\n연결됨", `빈 기록일 때 보인 것: ${JSON.stringify(R.d11.empty)}`);
});
t("D10 앱 메뉴 «이 컴퓨터 설정…» — 그 칸을 가리킬 때만 연다 · 다리가 없어도 조용하다", () => {
  assert.equal(R.d10.offNoneIsFn, true); assert.equal(R.d10.offIsFn, true);
  assert.equal(R.d10.cb, 1, `연 횟수: ${R.d10.cb}`);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
