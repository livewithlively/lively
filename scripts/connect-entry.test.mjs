#!/usr/bin/env node
// 가져오기 앱의 입구(apps/builtin/connect/ui/main.ts)와 연결을 세션에 맡기는 길(ui/drive.ts) — #6760.
//  화면(app.ts)은 흉내로 바꾸고, 입구가 주소를 읽어 무엇을 시키는지만 본다. 화면 자체는 connect-hub-runtime 이 눌러 본다.
//
// ── 엣지 표 ──
//  E1 처음 열면 주소의 칸 · 로그인으로 화면을 하나 세운다
//  E2 서 있는데 다시 열면(asked) 칸만 바꾼다 · 새 판만 온 것(asked 아님)이면 아무것도 안 한다
//  E3 ★ ?take= — 주소에서 걷고 새로 세운다(이미 서 있어도) · 다른 창이 앞이면 브라우저 주소는 두고 창의 주소만 걷는다
//  E4 ★ ?helper= — 주소에서 걷는다 · 서 있으면 도우미만 보인다(칸을 건드리지 않는다) · 옛 번호는 지금 세션 번호로 바꾼다
//  E5 처음 설정이 남았으면 평소 주소에서도 잠근다(화면이 알릴 때마다 다시 묻는다)
//  E6 ★ #/welcome — 처음 설정 모드 · 높이를 채우는 자리(.cnh-host) · 바로 잠근다 · 다시 열면 새로 세운다
//  E7 #/welcome 에서 #/connect 로 옮기면 평소 화면으로 바뀌고 잠금이 풀린다
//  E8 떠나면 화면을 치우고 잠금을 풀고 듣기를 멈춘다
//  E9 창 이름 — 가져오기 · 앱 연결 · 코드 저장소 · 데이터베이스
//  D1 ★ AI 가 조작할 브라우저가 없으면 세션에 맡기는 길이 없다
//  D2 ★ 세션이 되살아나면 새 번호를 화면에 알린다(세션 화면이 스스로 주소를 바꾸지 않는다)
//  D3 목록에 아직 없는 세션은 목록을 한 번 읽고 세운다 · 그 사이 치웠으면 세우지 않는다
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";

const ROOT = path.join(import.meta.dirname, "..");
const SHELL = `export { findSessIn } from './web/lib/sess-find.ts';
export const state = { me: null };
export const readCentralLogin = (p) => (p.get('login') ? { ai: p.get('login') } : null);
export const renderSession = (host, data, sid, o) => { T.calls.push(['session', sid]); T.session = o; return { destroy: () => T.calls.push(['session.destroy', sid]) }; };
export const onTabEvent = () => () => {}, onUnheardHandoff = () => () => {}, pickHelper = () => null, tabsOfSession = () => [];`;
const load = async (file, stubs) => {
  const { outputFiles } = await build({ entryPoints: [path.join(ROOT, "apps/builtin/connect/ui", file)], bundle: true, format: "esm", write: false, logLevel: "silent", loader: { ".css": "empty" },
    plugins: [{ name: "stub", setup(b) {
      b.onResolve({ filter: /^(@lively\/|\.\/)/ }, (a) => (a.path in stubs ? { path: a.path, namespace: "stub" } : undefined));
      b.onLoad({ filter: /./, namespace: "stub" }, (a) => ({ contents: stubs[a.path], loader: "js", resolveDir: ROOT }));
    } }] });
  return import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
};
const UI = "export const el = (tag, a = {}, ...kids) => ({ tag, class: a.class, kids });";
const T = globalThis.T = { calls: [] };
const main = await load("main.ts", { "@lively/shell": SHELL, "@lively/ui": UI,
  "./app.js": `export const renderConnectHub = (host, o) => { T.calls.push(['세움', o.mode, o.pane ?? null, o.take ?? null, o.noticeSid ?? '', o.login?.ai ?? null, host.class ?? 'root']); T.opts = o;
    return { select: (p) => T.calls.push(['칸', p]), showLogin: (l) => T.calls.push(['로그인', l?.ai ?? null]), revealHelper: (s) => T.calls.push(['도우미', s]), firstRun: () => T.first, destroy: () => T.calls.push(['치움']) }; };
    export const welcomeSteps = 1, markSetupDone = 2;`,
  "./drive.js": "export const hubDrive = () => 'drive';" });
const { hubDrive } = await load("drive.ts", { "@lively/shell": SHELL, "@lively/ui": UI,
  "./browser.js": "export const mountConnectBrowser = 0, primeConnectTab = 0, resetConnectTabs = 0;", "./run.js": "export const openConnectRun = 0;" });

/** 창 하나를 연다. at — 창의 주소 · shown — 이 창이 앞에 있나(브라우저 주소가 같은가). */
function open(at, { shown = true } = {}) {
  const w = { at, hear: null, back: () => true, root: { replaceChildren: (k) => { w.host = k; } } };
  globalThis.location = { hash: shown ? at : "#/", pathname: "/ui/", search: "" };
  globalThis.history = { state: null, replaceState: (_s, _t, u) => { globalThis.location.hash = u.slice(u.indexOf("#")); } };
  T.calls = []; T.first = false;
  const desk = { data: () => ({ sessions: [{ id: "new-1", raw: {} }], hidden: [{ id: "h-2", altIds: ["old-2"], raw: {} }] }), back: w.back, helperBrowser: true,
    onData: (f) => { w.hear = f; return () => { w.hear = null; }; }, refresh: async (k) => { T.calls.push(["다시 읽기", k]); }, setRoute: (r) => { w.at = r; }, lock: (on) => { T.calls.push(["잠금", on]); } };
  w.off = main.mount(w.root, { app: "connect", shell: { route: () => w.at, desk } });
  w.go = (r) => { w.at = globalThis.location.hash = r; T.calls = []; w.hear(true); };
  return w;
}

test("E1 · E2 처음 열면 하나 세우고, 다시 열면 칸만 바꾼다", () => {
  const w = open("#/connect/slack?login=codex");
  assert.deepEqual(T.calls, [["잠금", false], ["세움", "normal", "slack", null, "", "codex", "root"]]);
  assert.equal(T.opts.drive, "drive"); assert.equal(T.opts.returnToSource, w.back, "로그인한 뒤 온 자리로 돌아간다");
  w.go("#/connect"); assert.deepEqual(T.calls, [["칸", null], ["로그인", null]]);
  w.go("#/connect/_git"); assert.deepEqual(T.calls, [["칸", "_git"], ["로그인", null]]);
  T.calls = []; w.hear(false); assert.deepEqual(T.calls, []);
  T.opts.onDone(); assert.deepEqual(T.calls, [["다시 읽기", "sessions"]]);
});

test("E3 ?take= 는 한 번만 쓴다", () => {
  const w = open("#/connect?take=slack,notion");
  assert.deepEqual(T.calls.at(-1), ["세움", "normal", null, ["slack", "notion"], "", null, "root"]);
  assert.equal(w.at, "#/connect"); assert.equal(location.hash, "#/connect");
  w.go("#/connect?take=figma"); assert.deepEqual(T.calls, [["치움"], ["잠금", false], ["세움", "normal", null, ["figma"], "", null, "root"]]);
  const back = open("#/connect?take=slack", { shown: false });
  assert.equal(back.at, "#/connect"); assert.equal(location.hash, "#/", "앞에 있는 다른 창의 주소를 바꾸지 않는다");
});

test("E4 ?helper= 는 도우미만 보인다", () => {
  const w = open("#/connect?helper=old-2");
  assert.deepEqual(T.calls.at(-1), ["세움", "normal", null, null, "h-2", null, "root"]); assert.equal(w.at, "#/connect");
  w.go("#/connect?helper=new-1"); assert.deepEqual(T.calls, [["도우미", "new-1"]]); assert.equal(w.at, "#/connect");
  w.go("#/connect/slack?helper=none"); assert.deepEqual(T.calls, [["칸", "slack"], ["로그인", null], ["도우미", "none"]]); assert.equal(w.at, "#/connect/slack");
});

test("E5 처음 설정이 남았으면 평소 주소에서도 잠근다", () => {
  open("#/connect"); T.calls = [];
  T.first = true; T.opts.onFirstRun(); T.first = false; T.opts.onFirstRun();
  assert.deepEqual(T.calls, [["잠금", true], ["잠금", false]]);
});

test("E6 · E7 · E8 처음 설정", () => {
  const w = open("#/welcome");
  assert.deepEqual(T.calls, [["잠금", true], ["세움", "onboarding", null, null, "", null, "cnh-host"]]);
  assert.equal(w.host.class, "cnh-host");
  assert.equal(T.opts.drive, "drive", "처음 설정에서도 AI 에게 연결을 맡길 수 있다");
  //  (#6783) 떠날 때만 풀면 마친 사람의 홈 이동을 셸이 뒤로 가기로 보고 되돌린다(main.ts setupHolds) — 마치는 순간에도 푼다.
  T.calls = []; T.first = true; T.opts.onFirstRun(); T.first = false; T.opts.onFirstRun(); assert.deepEqual(T.calls, [["잠금", true], ["잠금", false]], "남았으면 잠그고 마치면 푼다"); T.calls = [];
  w.go("#/welcome"); assert.deepEqual(T.calls.map((c) => c[0]), ["치움", "잠금", "세움"]);
  w.go("#/connect"); assert.deepEqual(T.calls, [["치움"], ["잠금", false], ["세움", "normal", null, null, "", null, "root"]]);
  T.calls = []; w.off(); assert.deepEqual(T.calls, [["치움"], ["잠금", false]]); assert.equal(w.hear, null);
});

test("E9 창 이름", () => {
  assert.deepEqual(["#/connect", "#/connect?take=a", "#/connect/slack", "#/connect/_git", "#/connect/_db?x=1"].map(main.titleOf), ["가져오기", "가져오기", "앱 연결", "코드 저장소", "데이터베이스"]);
  assert.deepEqual(main.functions, { setupSteps: 1, finishSetup: 2 });
});

test("D1 ~ D3 세션에 맡기는 길", async () => {
  assert.equal(hubDrive({ helperBrowser: false }), null);
  const data = { loadedAt: 1, sessions: [{ id: "s1", raw: {} }], hidden: [] }; let read;
  const drive = hubDrive({ helperBrowser: true, data: () => data, refresh: () => new Promise((r) => { read = r; }) });
  const host = { isConnected: true, closest: () => null, replaceChildren() {} }; const moved = [];
  T.calls = []; drive.session(host, "s1", (id) => moved.push(id)); T.session.onResumed("s1b");
  assert.deepEqual(moved, ["s1b"]); assert.deepEqual(T.calls, [["session", "s1"]]);
  T.calls = []; drive.session(host, "s2", () => {}); assert.deepEqual(T.calls, []); read(); await null; await null; assert.deepEqual(T.calls, [["session", "s2"]]);
  T.calls = []; drive.session(host, "s3", () => {}).destroy(); read(); await null; await null; assert.deepEqual(T.calls, [], "치운 뒤에는 세우지 않는다");
  assert.equal(drive.exists("s1"), true); assert.equal(drive.exists("s9"), false); data.loadedAt = 0; assert.equal(drive.exists("s1"), null);
});
