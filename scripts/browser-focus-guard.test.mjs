// #5577 — AI 의 클릭이 사람의 키보드 초점을 가져가지 않게 (web/v2/browser-focus-guard.ts) — 사양·엣지 표.
//
//  원준 2026-11-30: «너가 웹브라우저 조작중일 때 내가 여기 뭘 타이핑해도 간섭 안되게 … 다만 내가 원한다면 웹브라우저 쪽 클릭해서
//   간섭하는건 가능하도록». 실측(Electron 43.3): AI 의 mouseDown 을 받은 게스트가 셸의 activeElement 를 <webview> 로 가져가
//   사람이 치던 글이 그 페이지로 들어갔다. 지킴이는 AI 가 누르는 동안(+꼬리)만 그 초점을 사람 자리로 돌려준다.
//  문서·요소·시계·타이머는 가짜다 — 사건 순서와 시간만 재현한다(실제 Electron 경로는 지식 browser-ai-click-steals-human-focus-5577 의 하네스).
//
//  | 행  | 상황                                                        | 기대 |
//  |-----|-------------------------------------------------------------|------|
//  | G1  | 사람이 입력칸에 초점 · AI 클릭이 웹 칸에 초점을 가져감        | 입력칸으로 돌려준다(preventScroll) |
//  | G2  | 아무 데도 초점 없음(body) · AI 클릭이 가져감                  | 웹 칸만 놓는다(blur) |
//  | G3  | 사람이 웹 칸을 눌러 쥐고 있다                                 | 지키지 않는다 — AI 클릭 뒤에도 웹 칸 그대로(같이 쓰기) |
//  | G4  | 돌려줄 자리가 그새 사라졌다(다시 그려진 입력칸)               | 웹 칸만 놓는다 |
//  | G5  | 초점이 손 뗀 뒤 늦게 온다(꼬리 안) — focusout 다음 박자로 봄    | 돌려준다 |
//  | G6  | 꼬리가 지난 뒤 웹 칸을 누른다(사람의 클릭)                    | 건드리지 않는다 |
//  | G7  | 사람이 막 치는 중 → 마지막 키에서 TYPING_LULL_MS 쉴 때까지 미룬다 | 쉰 뒤 누른다 · waitedMs 보고 |
//  | G8  | 쉬지 않고 친다                                               | TYPING_WAIT_MAX_MS 에서 그냥 누른다 |
//  | G9  | 초점이 글 칸이 아니다(단추)                                   | 미루지 않는다(돌려주기는 한다) |
//  | G10 | 미루는 사이 사람이 웹 칸을 눌렀다                             | 그 뒤로는 사람 것 — 지키지 않는다 |
//  | G11 | 다른 AI 탭이 막 초점을 돌려주는 중(active = 그 웹 칸)          | 그 탭이 돌려줄 사람 자리를 지킨다 |
//  | G12 | 누르기가 던진다                                               | 오류는 그대로 · 꼬리 지킴은 건다 |
//  | G13 | 지킴 중 사람이 다른 입력칸을 눌렀다                           | 건드리지 않는다 |
//  | G14 | 지킴 중이 아닐 때의 focusin·focusout                           | 아무것도 안 한다 |
//  | G15 | 같은 웹 칸 연속 클릭 — 앞 클릭이 가져간 초점을 돌려주기 전에 다음 클릭 | 다음 클릭도 지킨다(«사람이 쥠» 으로 오판 안 함) |
//  | G16 | 꼬리가 지났는데 정리 타이머가 아직 안 돈 지킴(숨은 창)          | 지킴으로 안 친다 — 사람이 쥔 웹 칸이다 |
//  | G17 | settle — 자리를 잡기 전에 쉬기를 기다린다 · 뒤이은 press 는 안 기다린다 | |
//  | W1  | 배선 — browser-host 는 누를 자리(point)를 잡기 전에 settle      | |
//  | H1  | ★ 숨은 웹 칸(#6106) — 꼬리가 지난 뒤 늦게 가져간 초점              | 사람 자리로 돌려준다 |
//  | H2  | 숨은 웹 칸 · 초점 흉내 — focus 사건 없이 사람 자리의 focusout 만   | 다음 박자에 돌려준다 |
//  | H3  | 숨은 웹 칸 · 사람이 머문 자리가 없었다                           | 웹 칸만 놓는다 |
//  | H4  | ★ 보이는 웹 칸 — 꼬리 밖 사람 클릭                               | 그대로 둔다(같이 쓰기) |
//  | H5  | 숨은 웹 칸에 남은 초점(보일 때 사람이 눌렀다)                     | «사람이 쥔 칸» 아님 — AI 누르기를 지킨다 |
//  | H6  | 숨은 웹 칸 · 돌려줄 자리가 사라졌다                               | 웹 칸만 놓는다 |
//  | W2  | 배선(#6106) — browser-host 가 viewOf(웹 칸 · 보이나)를 넘긴다       | |
//  | T*  | isTextEntry 표 — 글 칸만 «치는 자리»                          | |
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { createFocusGuard, guardPlan, focusAction, isTextEntry, FOCUS_TAIL_MS, TYPING_LULL_MS, TYPING_WAIT_MAX_MS, TYPING_POLL_MS } =
  await import(join(root, "public/app/v2/browser-focus-guard.js"));

let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log(`ok  ${name}`); };

/** 가짜 셸 — 초점은 문서 한 칸, 시계·타이머는 손으로 돌린다. */
function world(extraEnv = {}) {
  let clock = 1_000;
  const timers = [];
  const listeners = new Map();
  const doc = {
    activeElement: null, body: null, focusLog: [],
    addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, []).get(type)).push(fn); },
  };
  const fire = (type) => { for (const fn of listeners.get(type) || []) fn(); };
  const setFocus = (el) => {
    const prev = doc.activeElement;
    if (prev === el) return;
    if (prev && prev !== doc.body) fire("focusout");
    doc.activeElement = el;
    if (el && el !== doc.body) fire("focusin");
  };
  const el = (name, extra = {}) => ({
    name, isConnected: true, tagName: "DIV", ...extra,
    focus(opts) { doc.focusLog.push([name, opts]); setFocus(this); },
    blur() { if (doc.activeElement === this) setFocus(doc.body); },
  });
  doc.body = el("body", { tagName: "BODY" });
  doc.activeElement = doc.body;
  const run = (ms) => {
    const end = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const h = timers[0];
      if (!h || h.at > end) break;
      timers.shift();
      clock = Math.max(clock, h.at);
      h.fn();
    }
    clock = end;
  };
  /** 타이머를 안 돌리고 시간만 보낸다(숨은 창 — 타이머가 묶였다). */
  const skip = (ms) => { clock += ms; };
  const env = { doc, now: () => clock, later: (fn, ms) => { timers.push({ fn, at: clock + ms }); }, ...extraEnv };
  const guard = createFocusGuard(env);
  guard.install();
  /** 사람이 키를 친다(셸 문서의 keydown). */
  const key = () => fire("keydown");
  /** 게스트가 앱 창 초점을 가져간다(실측: AI 의 mouseDown 처리 직후 activeElement = webview). */
  const steal = (view) => setFocus(view);
  const wait = async (ms) => run(ms);
  return { doc, el, run, skip, guard, key, steal, wait, setFocus, now: () => clock, fire };
}

// ── 판정 함수 ──────────────────────────────────────────────────────────────
await ok("P1 guardPlan — 웹 칸이 쥐었으면 owned · body/없음이면 prev=null · 그 밖은 그 자리", () => {
  const v = {}, b = {}, a = {};
  assert.equal(guardPlan(v, v, b, () => undefined), "owned");
  assert.deepEqual(guardPlan(b, v, b, () => undefined), { prev: null });
  assert.deepEqual(guardPlan(null, v, b, () => undefined), { prev: null });
  assert.deepEqual(guardPlan(a, v, b, () => undefined), { prev: a });
  assert.deepEqual(guardPlan(v, v, b, (el) => (el === v ? a : undefined)), { prev: a }, "지킴 중인 이 칸이 쥔 초점은 AI 것이다");
  assert.deepEqual(guardPlan(v, v, b, (el) => (el === v ? null : undefined)), { prev: null });
});
await ok("P2 focusAction — 웹 칸이 아니면 none · 돌려줄 자리가 살아 있으면 restore · 없거나 죽었거나 자기 자신이면 release", () => {
  const v = {}, a = { isConnected: true, focus() {} };
  assert.equal(focusAction(a, v, a), "none");
  assert.equal(focusAction(v, v, a), "restore");
  assert.equal(focusAction(v, v, null), "release");
  assert.equal(focusAction(v, v, { isConnected: false, focus() {} }), "release");
  assert.equal(focusAction(v, v, { isConnected: true }), "release", "focus 가 없는 것은 돌려줄 수 없다");
  assert.equal(focusAction(v, v, v), "release");
});

// ── 지킴 ───────────────────────────────────────────────────────────────────
await ok("G1 ★ 입력칸에서 치는 중이 아닐 때 AI 클릭 → 웹 칸이 가져간 초점을 입력칸으로 돌려준다(preventScroll)", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  w.doc.focusLog.length = 0;
  const r = await w.guard.press(view, async () => { w.steal(view); return 7; }, w.wait);
  assert.equal(r.value, 7);
  assert.equal(r.waitedMs, 0);
  assert.equal(w.doc.activeElement, comp, "사람의 입력칸으로 안 돌아왔다 — 사람이 치는 글이 그 페이지로 간다");
  assert.deepEqual(w.doc.focusLog, [["comp", { preventScroll: true }]], "돌려줄 때 화면을 굴리면 안 된다");
});

await ok("G2 아무 데도 초점이 없었다 → 웹 칸만 놓는다(사람이 안 누른 웹 칸이 키를 먹지 않게)", async () => {
  const w = world();
  const view = w.el("view");
  await w.guard.press(view, async () => { w.steal(view); }, w.wait);
  assert.equal(w.doc.activeElement, w.doc.body);
});

await ok("G3 ★ 사람이 웹 칸을 눌러 쥐고 있으면 지키지 않는다 — 사람이 원한 같이 쓰기", async () => {
  const w = world();
  const view = w.el("view");
  view.focus();   // 사람의 클릭(지킴 밖)
  await w.guard.press(view, async () => { w.steal(view); }, w.wait);
  w.run(FOCUS_TAIL_MS + 100);
  assert.equal(w.doc.activeElement, view, "사람이 쥔 웹 칸을 빼앗았다");
});

await ok("G4 돌려줄 입력칸이 그새 사라졌다(다시 그려짐) → 웹 칸만 놓는다", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  await w.guard.press(view, async () => { comp.isConnected = false; w.steal(view); }, w.wait);
  assert.equal(w.doc.activeElement, w.doc.body);
});

await ok("G5 초점이 손 뗀 뒤 늦게 와도(꼬리 안) 돌려준다 — focusout 다음 박자 · 50ms 재확인", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  await w.guard.press(view, async () => {}, w.wait);
  w.run(30);
  //  흉내가 걸린 게스트는 webview 의 focus(→focusin) 없이 초점만 옮긴다(실측) — 사람 자리의 focusout 만 온다.
  w.fire("focusout");
  w.doc.activeElement = view;
  w.run(1);
  assert.equal(w.doc.activeElement, comp, "focusout 다음 박자에 안 봤다");
  // 50ms 재확인 경로: 사건 없이 바뀐 초점
  const w2 = world();
  const c2 = w2.el("comp", { tagName: "TEXTAREA" }), v2 = w2.el("view");
  c2.focus();
  await w2.guard.press(v2, async () => {}, w2.wait);
  w2.doc.activeElement = v2;   // 사건 없이
  w2.run(60);
  assert.equal(w2.doc.activeElement, c2, "50ms 재확인이 없다");
});

await ok("G6 ★ 꼬리가 지난 뒤 사람이 웹 칸을 누르면 그대로 둔다 — 끼어들기는 된다", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  await w.guard.press(view, async () => { w.steal(view); }, w.wait);
  w.run(FOCUS_TAIL_MS + 50);
  view.focus();   // 사람의 클릭
  w.run(1_000);
  assert.equal(w.doc.activeElement, view, "꼬리 밖 사람 클릭을 되돌렸다");
  // 그 뒤 AI 클릭은 사람이 쥔 웹 칸을 건드리지 않는다(G3)
  await w.guard.press(view, async () => { w.steal(view); }, w.wait);
  w.run(1_000);
  assert.equal(w.doc.activeElement, view);
});

await ok("G7 ★ 사람이 막 치는 중이면 마지막 키에서 쉴 때까지 미룬 뒤 누른다(한글 조합이 안 끊기게) · waitedMs 보고", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  w.key();
  const t0 = w.now();
  let pressedAt = -1;
  const r = await w.guard.press(view, async () => { pressedAt = w.now(); w.steal(view); }, w.wait);
  assert.ok(pressedAt - t0 >= TYPING_LULL_MS, `쉬기 전에 눌렀다(${pressedAt - t0}ms)`);
  assert.ok(pressedAt - t0 < TYPING_LULL_MS + TYPING_POLL_MS + 1, "필요 이상 기다렸다");
  assert.equal(r.waitedMs, pressedAt - t0);
  assert.equal(w.doc.activeElement, comp);
});

await ok("G8 쉬지 않고 쳐도 최대 TYPING_WAIT_MAX_MS 에서 그냥 누른다(AI 가 영영 멈추지 않게)", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  w.key();
  const t0 = w.now();
  let pressedAt = -1;
  const typing = async (ms) => { w.run(ms); w.key(); };
  await w.guard.press(view, async () => { pressedAt = w.now(); }, typing);
  assert.ok(pressedAt - t0 >= TYPING_WAIT_MAX_MS && pressedAt - t0 <= TYPING_WAIT_MAX_MS + TYPING_POLL_MS, `${pressedAt - t0}ms`);
});

await ok("G9 초점이 글 칸이 아니면(단추) 미루지 않는다 — 돌려주기는 한다", async () => {
  const w = world();
  const btn = w.el("btn", { tagName: "BUTTON" }), view = w.el("view");
  btn.focus();
  w.key();
  const r = await w.guard.press(view, async () => { w.steal(view); }, w.wait);
  assert.equal(r.waitedMs, 0);
  assert.equal(w.doc.activeElement, btn);
});

await ok("G10 미루는 사이 사람이 웹 칸을 눌렀다 → 그 뒤로는 사람 것(지키지 않는다)", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  w.key();
  let n = 0;
  const humanClicks = async (ms) => { w.run(ms); if (++n === 2) view.focus(); };
  await w.guard.press(view, async () => { w.steal(view); }, humanClicks);
  w.run(1_000);
  assert.equal(w.doc.activeElement, view);
});

await ok("G11 다른 AI 탭이 막 돌려주는 중(active = 그 웹 칸) → 그 탭이 돌려줄 사람 자리를 지킨다", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), v1 = w.el("v1"), v2 = w.el("v2");
  comp.focus();
  let release = null;
  const gate = new Promise((r) => { release = r; });
  let inner = null;
  await w.guard.press(v1, async () => {
    w.doc.activeElement = v1;   // v1 이 가져갔고 아직 못 돌려줬다(사건 없이) — 이 순간 v2 의 AI 가 누르기 시작한다
    inner = w.guard.press(v2, async () => { await gate; w.steal(v2); }, w.wait);
  }, w.wait);
  w.run(FOCUS_TAIL_MS + 100);   // v1 의 지킴은 끝났다 — v2 가 v1 을 «사람 자리» 로 잡았다면 이제 v1 으로 돌려주고 거기 남는다
  release();
  await inner;
  w.run(100);
  assert.equal(w.doc.activeElement, comp, "다른 AI 탭을 사람 자리로 착각했다 — 사람의 글이 그 탭 페이지로 간다");
});

await ok("G12 누르기가 던지면 오류는 그대로 · 꼬리 지킴은 건다", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  await assert.rejects(w.guard.press(view, async () => { w.steal(view); throw new Error("탭이 바뀌는 중"); }, w.wait), /탭이 바뀌는 중/);
  assert.equal(w.doc.activeElement, comp);
  w.run(10);
  w.doc.activeElement = view;
  w.run(50);
  assert.equal(w.doc.activeElement, comp, "던진 뒤 꼬리 지킴이 없다");
});

await ok("G13 지킴 중 사람이 다른 입력칸을 눌렀다 → 건드리지 않는다", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), addr = w.el("addr", { tagName: "INPUT", type: "text" }), view = w.el("view");
  comp.focus();
  await w.guard.press(view, async () => { addr.focus(); }, w.wait);
  w.run(FOCUS_TAIL_MS + 50);
  assert.equal(w.doc.activeElement, addr);
});

await ok("G14 지킴 중이 아니면 focusin·focusout 에 아무것도 안 한다 · install 은 한 번만", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  w.guard.install();   // 두 번째 — 듣개를 또 달지 않는다
  view.focus();
  w.run(1_000);
  assert.equal(w.doc.activeElement, view);
  // 꼬리가 끝나면 지킴 목록에서 빠진다(그 뒤 사람 클릭은 G6)
  const w2 = world();
  const c2 = w2.el("comp", { tagName: "TEXTAREA" }), v2 = w2.el("view");
  c2.focus();
  await w2.guard.press(v2, async () => {}, w2.wait);
  w2.run(FOCUS_TAIL_MS + 100);
  v2.focus();
  w2.guard.check();
  assert.equal(w2.doc.activeElement, v2);
});

await ok("G15 ★ 같은 웹 칸 연속 클릭 — 앞 클릭이 가져간 초점을 돌려주기 전에 시작한 다음 클릭도 지킨다", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  await w.guard.press(view, async () => {}, w.wait);
  w.doc.activeElement = view;   // 앞 클릭의 초점이 늦게(사건 없이) 왔고 아직 못 돌려줬다 — 이 순간 다음 클릭이 시작한다
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const second = w.guard.press(view, async () => { await gate; w.steal(view); }, w.wait);
  w.run(FOCUS_TAIL_MS + 100);   // 앞 클릭의 꼬리는 끝났다
  release();
  await second;
  w.run(100);
  assert.equal(w.doc.activeElement, comp, "다음 클릭을 «사람이 쥔 웹 칸» 으로 보고 지키지 않았다");
});

await ok("G16 꼬리가 지났는데 정리가 아직 안 된 지킴은 지킴이 아니다 — 그 사이 사람이 쥔 웹 칸은 사람 것", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  await w.guard.press(view, async () => {}, w.wait);
  // 숨은 창: 타이머가 묶여 정리가 안 돈 채로 시간만 간다 — 그 사이 사람이 웹 칸을 눌렀다(사건이 늦게 와 check 도 안 돌았다)
  w.skip(FOCUS_TAIL_MS + 500);
  w.doc.activeElement = view;
  await w.guard.press(view, async () => { w.steal(view); }, w.wait);
  w.run(1_000);
  assert.equal(w.doc.activeElement, view, "끝난 지킴의 옛 자리로 사람의 웹 칸을 빼앗았다");
});

await ok("G17 settle — 자리를 잡기 전에 쉬기를 기다린다 · 지킬 게 없으면 0 · 뒤이은 press 는 다시 안 기다린다", async () => {
  const w = world();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  comp.focus();
  w.key();
  const waited = await w.guard.settle(view, w.wait);
  assert.ok(waited >= TYPING_LULL_MS && waited < TYPING_LULL_MS + TYPING_POLL_MS + 1, `${waited}`);
  const r = await w.guard.press(view, async () => { w.steal(view); }, w.wait);
  assert.equal(r.waitedMs, 0);
  assert.equal(w.doc.activeElement, comp);
  w.run(FOCUS_TAIL_MS + 100);   // 꼬리 안의 사람 클릭은 돌려준다(머리말 «한계») — 꼬리가 지난 뒤
  view.focus();   // 사람이 쥠
  w.key();
  assert.equal(await w.guard.settle(view, w.wait), 0, "사람이 쥔 웹 칸인데 기다렸다");
});

await ok("W1 배선 — browser-host 는 누르는 동작의 자리(point)를 잡기 전에 settle · 누르기는 press 안에서", () => {
  const src = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  const act = src.slice(src.indexOf("async function opAct("));
  const iSettle = act.indexOf("focusGuard.settle(");
  const iPoint = act.indexOf("const p = await point(a.ref, a.x, a.y);");
  assert.ok(iSettle > 0 && iPoint > iSettle, "자리를 잡은 뒤에 기다린다 — 기다리는 동안 페이지가 굴러가면 옛 좌표를 누른다");
  assert.match(act.slice(iSettle - 200, iSettle), /act === 'click' \|\| act === 'double_click' \|\| act === 'drag' \|\| \(act === 'type' && a\.ref\)/);
  //  mouseDown 은 전부 press(pressing) 안에서 보낸다
  const downs = [...act.matchAll(/type: 'mouseDown'/g)].map((m) => m.index);
  assert.equal(downs.length, 2);
  const blocks = [];
  for (let i = act.indexOf("await pressing(async () => {"); i >= 0; i = act.indexOf("await pressing(async () => {", i + 1)) {
    const indent = act.slice(act.lastIndexOf("\n", i) + 1, i);
    blocks.push([i, act.indexOf("\n" + indent + "});", i)]);
  }
  assert.equal(blocks.length, 2, "누르기 블록이 클릭·끌기 둘이 아니다");
  for (const d of downs) assert.ok(blocks.some(([b, e]) => b < d && d < e), "지킴(pressing) 밖에서 mouseDown 을 보낸다");
});

// ── 숨은 웹 칸 (#6106) ────────────────────────────────────────────────────────
//  상민 2026-12-11: 다른 세션 프롬프트에 치던 중 AI 가 안 보이는 웹 칸(warm)의 슬랙 시각 칸을 눌렀다 — 슬랙이 누르기를 꼬리보다 늦게 처리해
//   초점을 가져갔고, 지킴이 끝나 있어 치던 글이 그 칸으로 들어갔다. 안 보이는 웹 칸은 사람이 누를 수 없다 → 그 칸의 초점은 언제든 돌려준다.
/** viewOf 를 준 셸 — views = AI 웹 칸, hidden = 그 가운데 사람에게 안 보이는 칸. */
function worldV() {
  const views = new Set(), hidden = new Set();
  const w = world({ viewOf: (el) => (views.has(el) ? (hidden.has(el) ? "hidden" : "shown") : null) });
  return { ...w, views, hidden };
}

await ok("H1 ★ 숨은 웹 칸 — 꼬리가 지난 뒤 늦게 가져간 초점도 사람 자리로 돌려준다(#6106 · 다른 세션에 치던 글이 슬랙 칸으로 샜다)", async () => {
  const w = worldV();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  w.views.add(view); w.hidden.add(view);
  comp.focus();
  await w.guard.press(view, async () => {}, w.wait);   // 무거운 페이지 — 누르는 동안엔 아직 초점이 안 왔다
  w.run(FOCUS_TAIL_MS + 700);                           // 지킴(꼬리)이 끝났다
  w.steal(view);                                        // 이제야 게스트가 앱 창 초점을 가져간다
  w.run(100);
  assert.equal(w.doc.activeElement, comp, "숨은 웹 칸이 꼬리 밖에서 쥔 초점을 그대로 두었다 — 사람이 치던 글이 그 페이지로 간다");
  assert.deepEqual(w.doc.focusLog.at(-1), ["comp", { preventScroll: true }]);
});

await ok("H2 숨은 웹 칸 · 초점 흉내 — webview 의 focus 사건 없이 사람 자리의 focusout 만 와도 다음 박자에 돌려준다", async () => {
  const w = worldV();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  w.views.add(view); w.hidden.add(view);
  comp.focus();
  w.run(5_000);                                         // AI 누르기와 상관없는 때
  w.doc.activeElement = view; w.fire("focusout");       // 실측: 초점 흉내가 걸린 게스트는 사람 자리의 focusout 만 준다
  w.run(60);
  assert.equal(w.doc.activeElement, comp);
});

await ok("H3 숨은 웹 칸 · 사람이 머문 자리가 없었다 → 웹 칸만 놓는다(키가 안 보이는 페이지로 가지 않게)", async () => {
  const w = worldV();
  const view = w.el("view");
  w.views.add(view); w.hidden.add(view);
  w.steal(view);
  w.run(60);
  assert.equal(w.doc.activeElement, w.doc.body);
});

await ok("H4 ★ 보이는 웹 칸 — 꼬리 밖 사람 클릭은 그대로 둔다(같이 쓰기 · 종전 G6)", async () => {
  const w = worldV();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  w.views.add(view);
  comp.focus();
  await w.guard.press(view, async () => { w.steal(view); }, w.wait);
  w.run(FOCUS_TAIL_MS + 50);
  view.focus();   // 사람의 클릭
  w.run(1_000);
  assert.equal(w.doc.activeElement, view, "보이는 웹 칸을 사람이 눌렀는데 되돌렸다");
});

await ok("H5 숨은 웹 칸에 남은 초점은 «사람이 쥔 칸» 이 아니다 — AI 누르기를 지키고 사람이 마지막에 있던 자리로 돌려준다", async () => {
  const w = worldV();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  w.views.add(view);
  comp.focus();
  view.focus();          // 보일 때 사람이 눌렀다(같이 쓰기)
  w.hidden.add(view);    // 그 뒤 칸이 숨었다 — 초점은 사건 없이 남았다
  assert.equal(w.doc.activeElement, view);
  await w.guard.press(view, async () => { w.steal(view); }, w.wait);
  w.run(100);
  assert.equal(w.doc.activeElement, comp, "숨은 웹 칸을 «사람이 쥔 칸» 으로 보고 AI 누르기를 지키지 않았다");
});

await ok("H6 숨은 웹 칸 · 돌려줄 자리가 그새 사라졌다 → 웹 칸만 놓는다", async () => {
  const w = worldV();
  const comp = w.el("comp", { tagName: "TEXTAREA" }), view = w.el("view");
  w.views.add(view); w.hidden.add(view);
  comp.focus();
  comp.isConnected = false;
  w.steal(view);
  w.run(60);
  assert.equal(w.doc.activeElement, w.doc.body);
});

await ok("W2 배선(#6106) — browser-host 는 viewOf 를 넘긴다: data-bt-key 가 있는 webview 만 웹 칸 · tabVisible 이면 shown, 아니면 hidden", () => {
  const src = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  assert.match(src, /const focusGuard = createFocusGuard\(\{.*\bviewOf \}\);/);
  const fn = src.slice(src.indexOf("const viewOf = "), src.indexOf("const focusGuard = "));
  assert.match(fn, /dataset\?\.btKey/);
  assert.match(fn, /'WEBVIEW'/);
  assert.match(fn, /tabVisible\(t\) \? 'shown' : 'hidden'/);
});

// ── 글 칸 ──────────────────────────────────────────────────────────────────
await ok("T1 isTextEntry — textarea · 글 input · contenteditable 만 «치는 자리»", () => {
  const rows = [
    [{ tagName: "TEXTAREA" }, true],
    [{ tagName: "textarea" }, true],
    [{ tagName: "INPUT", type: "text" }, true],
    [{ tagName: "INPUT", type: "" }, true],
    [{ tagName: "INPUT" }, true],
    [{ tagName: "INPUT", type: "search" }, true],
    [{ tagName: "INPUT", type: "password" }, true],
    [{ tagName: "INPUT", type: "checkbox" }, false],
    [{ tagName: "INPUT", type: "button" }, false],
    [{ tagName: "INPUT", type: "text", readOnly: true }, false],
    [{ tagName: "TEXTAREA", disabled: true }, false],
    [{ tagName: "DIV", isContentEditable: true }, true],
    [{ tagName: "BUTTON" }, false],
    [null, false],
  ];
  for (const [el, want] of rows) assert.equal(isTextEntry(el), want, JSON.stringify(el));
});

console.log(`\n${pass} passed`);
