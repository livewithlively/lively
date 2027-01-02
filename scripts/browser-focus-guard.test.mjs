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
//  | A*  | holdAction 표(#6540) — 붙드는 동안 셸 초점을 보고 할 일             | |
//  | K1  | ★ AI 의 Tab(#6540) · 셸 초점 없음 · Tab 이 셸 칸으로 옮김            | 그 칸을 놓는다(BODY) |
//  | K2  | ★ 사람이 입력칸에 · Tab 이 다른 셸 칸으로                          | 입력칸으로 돌려준다(preventScroll) |
//  | K3  | 사람이 웹 칸을 쥐고 있다 · Tab 이 셸 칸으로                         | 웹 칸으로 돌려준다 |
//  | K4  | 초점이 보낸 뒤 늦게 옮겨 감(꼬리 안)                                | 돌려준다 |
//  | K5  | 꼬리가 지난 뒤의 초점 이동                                          | 건드리지 않는다 |
//  | K6  | 붙드는 사이 사람이 셸을 누름(pointerdown · mousedown)               | 건드리지 않는다 |
//  | K7  | 붙드는 사이 사람이 Tab · ⌘/Ctrl/Alt 조합을 침                        | 건드리지 않는다 |
//  | K8  | 붙드는 사이 사람이 글자를 침(수식 없음)                              | 여전히 돌려준다 |
//  | K9  | 초점이 웹 칸으로 들어감                                              | 건드리지 않는다 |
//  | K10 | 돌려줄 자리가 그새 사라짐                                            | 옮겨 간 칸만 놓는다 |
//  | K11 | 숨은 웹 칸이 쥔 초점에서 시작                                        | 사람이 마지막에 있던 자리로 |
//  | K12 | 초점이 BODY 로 떨어짐(prev = 입력칸)                                 | 입력칸으로 돌려준다 |
//  | K13 | 보내기가 던진다                                                      | 오류는 그대로 · 꼬리 붙들기는 산다 |
//  | K14 | 붙들기 밖의 초점 이동                                                | 아무것도 안 한다 |
//  | K15 | 사람이 붙들기 시작 «전»에 Tab 을 쳤다                                | 붙들기는 산다 |
//  | K16 | 붙드는 사이 사람이 Esc · 글 칸 밖의 Enter·Space·화살표·Page·Home/End 를 침 → 사람 것 · 글 칸에서 친 것은 아님 | |
//  | K17 | ★ Tab 이 옮긴 셸 칸을 보이게 굴린 스크롤 → 그 박자에 한 번 조상 스크롤을 굴리기 전 자리로(mark → undo) · 뒤 박자엔 다시 안 함 · 안 옮겼으면 안 부른다 | |
//  | K18 | 붙드는 사이 사람이 휠 · 터치 → 사람 것(초점 · 스크롤 둘 다 손대지 않는다) | |
//  | K19 | 같은 웹 칸 붙들기가 겹친다(Tab 여러 번) — 시작 때 자리를 다시 잡지 않는다 | |
//  | K20 | 누르기 지킴 중인 웹 칸이 쥔 초점에서 시작 → 그 칸이 돌려줄 사람 자리를 지킨다 | |
//  | S1  | createScrollKeeper — 처음 한 번 훑어 굴러 있던 칸 · 그 뒤는 scroll 사건으로 적고 · mark 는 옮겨 간 칸의 조상만(적히지 않으면 0) | |
//  | K21 | ★ 붙드는 사이 웹 칸이 숨었다(#6106) — 숨은 칸으로 돌려주지 않고 사람 자리로(두 규칙이 주고받지 않는다) | |
//  | K22 | 다른 무엇(앱)이 계속 셸 칸으로 초점을 옮긴다 — MAX_HOLD_ACTS 뒤 손을 뗀다(끝없이 다투지 않는다) | |
//  | W3  | 배선(#6540) — browser-host 는 Tab 만 holdFocus 안에서 보낸다          | |
//  | W4  | 배선(#6540) — browser-host 는 지킴이에 scroll(createScrollKeeper(document))을 넘긴다 | |
//  | T*  | isTextEntry 표 — 글 칸만 «치는 자리»                          | |
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { createFocusGuard, createScrollKeeper, guardPlan, focusAction, holdAction, isTextEntry, MAX_HOLD_ACTS, FOCUS_TAIL_MS, TYPING_LULL_MS, TYPING_WAIT_MAX_MS, TYPING_POLL_MS } =
  await import(pathToFileURL(join(root, "public/app/v2/browser-focus-guard.js")).href);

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
  const fire = (type, ev) => { for (const fn of listeners.get(type) || []) fn(ev); };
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
    //  (#6540) 상한 — 지킴끼리(또는 지킴과 앱이) 초점을 끝없이 주고받으면 같은 시각의 타이머가 끝없이 쌓여 시험이 멈춘다(실측). 멈추지 말고 실패한다.
    for (let n = 0; ; n++) {
      if (n > 10_000) throw new Error("타이머가 끝나지 않는다 — 초점을 끝없이 주고받는다");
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

await ok("W5 새 내 차례를 띄울 때 그 웹 칸의 클릭만 넘긴다", () => {
  const src = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  assert.match(src, /focusGuard\.handoff\(t\.view\);\s*p = requestHandoff\(t, msg\)/);
});

await ok("G3a 내 차례 직후의 클릭은 사람이 잡는다. 다른 탭의 지킴은 유지된다", async () => {
  const w = world(), input = w.el("input"), a = w.el("a"), b = w.el("b");
  input.focus();
  for (const view of [a, b]) await w.guard.press(view, async () => w.steal(view), w.wait);
  w.guard.handoff(a);
  w.steal(b);
  assert.equal(w.doc.activeElement, input);
  w.steal(a);
  w.run(50);
  assert.equal(w.doc.activeElement, a);
});

await ok("G3b 아직 초점이 안 왔거나 누르는 중이면 넘겨도 지킨다", async () => {
  const w = world(), input = w.el("input"), view = w.el("view");
  input.focus();
  await w.guard.press(view, async () => {}, w.wait);
  w.guard.handoff(view);
  w.steal(view);
  assert.equal(w.doc.activeElement, input);
  await w.guard.press(view, async () => {
    w.steal(view);
    w.guard.handoff(view);
    w.steal(view);
    assert.equal(w.doc.activeElement, input);
  }, w.wait);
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
  assert.match(src, /const focusGuard = createFocusGuard\(\{.*\bviewOf\b.*\}\);/);
  const fn = src.slice(src.indexOf("const viewOf = "), src.indexOf("const focusGuard = "));
  assert.match(fn, /dataset\?\.btKey/);
  assert.match(fn, /'WEBVIEW'/);
  assert.match(fn, /tabVisible\(t\) \? 'shown' : 'hidden'/);
});

// ── AI 의 Tab 붙들기 (#6540) ──────────────────────────────────────────────────
//  상민 2026-12-17 «어 고쳐»: Tab 이 페이지의 마지막 칸을 넘으면 Chromium 이 초점을 셸의 다음 칸으로 옮긴다(실측 Electron 43.3).
//   가짜 셸에선 «셸 칸.focus()» 가 그 옮김이다. 사람의 입력은 셸 문서 사건(pointerdown · keydown)이다 — AI 의 입력은 셸에 사건이 없다.
await ok("A holdAction 표 — 같은 자리 none · 셸 칸이면 돌려주거나(살아 있는 자리) 놓는다 · BODY 면 자리가 있을 때만 · 웹 칸은 건드리지 않는다", () => {
  const body = { name: "body" }, prev = { isConnected: true, focus() {} }, x = { name: "x" }, pane = { name: "pane" };
  const isPane = (el) => el === pane;
  const rows = [
    ["A1", prev, prev, "none"], ["A1b", null, null, "none"],
    ["A2", x, prev, "restore"],
    ["A3", x, null, "release"],
    ["A4", x, { isConnected: false, focus() {} }, "release"],
    ["A5", x, { isConnected: true }, "release"],
    ["A6", body, prev, "restore"],
    ["A7", body, null, "none"],
    ["A8", null, prev, "restore"],
    ["A9", pane, prev, "none"],
    ["A10", pane, null, "none"],
  ];
  for (const [id, active, p, want] of rows) assert.equal(holdAction(active, p, body, isPane), want, id);
});

/** 셸 칸 셋 — 사람 입력칸 · 웹 칸 · 웹 칸 «다음» 셸 칸(Tab 이 페이지 끝을 넘으면 초점이 여기로 온다). */
const shellOf = (w) => ({ comp: w.el("comp", { tagName: "TEXTAREA" }), view: w.el("view"), next: w.el("next", { tagName: "BUTTON" }) });

await ok("K1 ★ 셸 초점 없음(BODY) · AI 의 Tab 이 셸 칸으로 초점을 옮김 → 그 칸을 놓는다(셸 단추가 초점을 쥐고 남지 않는다)", async () => {
  const w = world();
  const { view, next } = shellOf(w);
  await w.guard.holdFocus(view, async () => { next.focus(); });
  assert.equal(w.doc.activeElement, w.doc.body, "AI 의 Tab 이 옮긴 셸 칸이 초점을 쥔 채 남았다");
});

await ok("K2 ★ 사람이 입력칸에 있다 · AI 의 Tab 이 다른 셸 칸으로 → 입력칸으로 돌려준다(preventScroll)", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  await w.guard.holdFocus(view, async () => { next.focus(); });
  assert.equal(w.doc.activeElement, comp, "사람이 치던 입력칸에서 초점이 빠졌다 — 이어 친 글이 엉뚱한 칸으로 간다");
  assert.deepEqual(w.doc.focusLog.at(-1), ["comp", { preventScroll: true }]);
});

await ok("K3 사람이 웹 칸을 쥐고 있다(같이 쓰기) · AI 의 Tab 이 셸 칸으로 → 웹 칸으로 돌려준다", async () => {
  const w = world();
  const { view, next } = shellOf(w);
  view.focus();
  await w.guard.holdFocus(view, async () => { next.focus(); });
  assert.equal(w.doc.activeElement, view);
});

await ok("K4 초점이 보낸 뒤 늦게 옮겨 감(꼬리 안) → focusin 에서 돌려준다", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  await w.guard.holdFocus(view, async () => {});
  w.run(FOCUS_TAIL_MS - 100);
  next.focus();
  assert.equal(w.doc.activeElement, comp);
});

await ok("K5 꼬리가 지난 뒤의 초점 이동은 건드리지 않는다(사람 · 앱의 이동)", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  await w.guard.holdFocus(view, async () => {});
  w.run(FOCUS_TAIL_MS + 50);
  next.focus();
  w.run(1_000);
  assert.equal(w.doc.activeElement, next);
});

await ok("K6 붙드는 사이 사람이 셸을 누르면(pointerdown · mousedown) 그 뒤 초점 이동은 사람 것이다", async () => {
  for (const ty of ["pointerdown", "mousedown"]) {
    const w = world();
    const { comp, view, next } = shellOf(w);
    comp.focus();
    await w.guard.holdFocus(view, async () => { w.run(5); w.fire(ty); next.focus(); });
    w.run(FOCUS_TAIL_MS + 100);
    assert.equal(w.doc.activeElement, next, `${ty} 뒤 사람이 옮긴 초점을 되돌렸다`);
  }
});

await ok("K7 붙드는 사이 사람이 Tab · ⌘/Ctrl/Alt 조합을 치면 그 뒤 초점 이동은 사람 것이다", async () => {
  for (const ev of [{ key: "Tab" }, { key: "k", metaKey: true }, { key: "k", ctrlKey: true }, { key: "f", altKey: true }]) {
    const w = world();
    const { comp, view, next } = shellOf(w);
    comp.focus();
    await w.guard.holdFocus(view, async () => { w.run(5); w.fire("keydown", ev); next.focus(); });
    w.run(FOCUS_TAIL_MS + 100);
    assert.equal(w.doc.activeElement, next, `${JSON.stringify(ev)} 뒤 사람이 옮긴 초점을 되돌렸다`);
  }
});

await ok("K8 붙드는 사이 사람이 글자를 쳐도(수식 없음) AI 의 Tab 이 옮긴 초점은 돌려준다", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  await w.guard.holdFocus(view, async () => { w.run(5); w.fire("keydown", { key: "a" }); w.fire("keydown", { key: "Backspace" }); next.focus(); });
  assert.equal(w.doc.activeElement, comp, "글자 치기를 «사람이 초점을 옮김» 으로 보고 붙들기를 놓았다");
});

await ok("K9 초점이 웹 칸으로 들어가면 건드리지 않는다(사람이 그 칸을 누른 것일 수 있다)", async () => {
  const w = worldV();
  const { comp, view } = shellOf(w);
  const pane2 = w.el("pane2");
  w.views.add(view); w.views.add(pane2);
  comp.focus();
  await w.guard.holdFocus(view, async () => { pane2.focus(); });
  assert.equal(w.doc.activeElement, pane2);
  const w2 = world();
  const s2 = shellOf(w2);
  s2.comp.focus();
  await w2.guard.holdFocus(s2.view, async () => { s2.view.focus(); });
  assert.equal(w2.doc.activeElement, s2.view, "붙드는 그 웹 칸으로 들어간 초점을 되돌렸다");
});

await ok("K10 돌려줄 자리가 그새 사라졌다 → 옮겨 간 셸 칸만 놓는다", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  await w.guard.holdFocus(view, async () => { comp.isConnected = false; next.focus(); });
  assert.equal(w.doc.activeElement, w.doc.body);
});

await ok("K11 숨은 웹 칸이 쥔 초점에서 시작 → 사람이 마지막에 있던 자리로 돌려준다(#6106 과 같은 규칙)", async () => {
  const w = worldV();
  const { comp, view, next } = shellOf(w);
  w.views.add(view);
  comp.focus();
  view.focus();          // 보일 때 사람이 웹 칸을 눌렀다
  w.hidden.add(view);    // 그 뒤 숨었다 — 초점은 사건 없이 남았다
  const mark = w.doc.focusLog.length;
  await w.guard.holdFocus(view, async () => { next.focus(); });
  assert.equal(w.doc.activeElement, comp);
  assert.ok(w.doc.focusLog.slice(mark).every(([n]) => n !== "view"), "숨은 웹 칸으로 초점을 한 번 돌려줬다 — 그 사이 키가 안 보이는 페이지로 갈 수 있다");
});

await ok("K12 초점이 BODY 로 떨어졌다(prev = 입력칸) → 입력칸으로 돌려준다", async () => {
  const w = world();
  const { comp, view } = shellOf(w);
  comp.focus();
  await w.guard.holdFocus(view, async () => { comp.blur(); });
  assert.equal(w.doc.activeElement, comp);
});

await ok("K13 보내기가 던지면 오류는 그대로 · 꼬리 붙들기는 산다", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  await assert.rejects(w.guard.holdFocus(view, async () => { throw new Error("boom"); }), /boom/);
  w.run(FOCUS_TAIL_MS - 100);
  next.focus();
  assert.equal(w.doc.activeElement, comp);
});

await ok("K14 붙들기 밖의 초점 이동은 아무것도 안 한다", async () => {
  const w = world();
  const { comp, next } = shellOf(w);
  comp.focus();
  next.focus();
  w.run(1_000);
  assert.equal(w.doc.activeElement, next);
});

await ok("K15 사람이 붙들기 시작 «전»에 Tab 을 쳤어도 붙들기는 산다(이전 입력은 상관없다)", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  w.fire("keydown", { key: "Tab" });
  w.run(10);
  await w.guard.holdFocus(view, async () => { next.focus(); });
  assert.equal(w.doc.activeElement, comp);
});

await ok("K16 붙드는 사이 사람이 Esc · 글 칸 밖의 Enter·Space 를 치면 사람 것 · 글 칸에서 친 Enter·Space 는 아니다", async () => {
  const rows = [["Escape", false, true], ["Enter", true, true], [" ", true, true], ["Enter", false, false], [" ", false, false]];
  for (const k of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "PageDown", "PageUp", "Home", "End"]) rows.push([k, true, true], [k, false, false]);
  for (const [key, onButton, human] of rows) {
    const w = world();
    const { comp, view, next } = shellOf(w);
    const btn = w.el("btn", { tagName: "BUTTON" });
    (onButton ? btn : comp).focus();
    await w.guard.holdFocus(view, async () => { w.run(5); w.fire("keydown", { key }); next.focus(); });
    w.run(FOCUS_TAIL_MS + 100);
    const want = human ? next : onButton ? btn : comp;
    assert.equal(w.doc.activeElement, want, `${JSON.stringify(key)} ${onButton ? "단추" : "글 칸"}에서 — ${human ? "사람 것인데 되돌렸다" : "글 칸에서 친 키를 사람 이동으로 봤다"}`);
  }
});

/** env.scroll 가짜 — prime 은 센다, mark 는 표식을 돌려주며 적고, undo 는 받은 표식을 적는다. */
function scrollSpy() {
  const log = [];
  let primes = 0;
  return {
    log, primes: () => primes,
    scroll: { prime: () => { primes++; }, mark: (el) => { log.push(["mark", el.name]); return { of: el.name }; }, undo: (m) => log.push(["undo", m.of]) },
  };
}

await ok("K17 ★ Tab 이 옮긴 셸 칸을 보이게 굴린 스크롤 — 그 박자에 한 번 조상 스크롤을 굴리기 전 자리로 · 뒤 박자엔 다시 안 함 · 안 옮겼으면 안 부른다", async () => {
  const sp = scrollSpy();
  const w = world({ scroll: sp.scroll });
  const { comp, view, next } = shellOf(w);
  comp.focus();
  await w.guard.holdFocus(view, async () => { next.focus(); });
  assert.equal(sp.primes(), 1, "붙들기를 시작할 때 스크롤 적기를 준비하지 않았다");
  assert.equal(w.doc.activeElement, comp);
  assert.deepEqual(sp.log, [["mark", "next"], ["undo", "next"]], "옮겨 간 칸(next)의 조상 자리를 뜨고 그 박자에 되돌려야 한다");
  w.run(FOCUS_TAIL_MS + 100);
  assert.deepEqual(sp.log, [["mark", "next"], ["undo", "next"]], "뒤 박자에 또 되돌렸다 — 그새 사람 · 앱이 굴린 스크롤까지 되돌린다");
  const sp2 = scrollSpy();
  const w2 = world({ scroll: sp2.scroll });
  const s2 = shellOf(w2);
  s2.comp.focus();
  await w2.guard.holdFocus(s2.view, async () => {});
  w2.run(FOCUS_TAIL_MS + 100);
  assert.deepEqual(sp2.log, [], "Tab 이 셸 초점을 안 옮겼는데 스크롤을 건드렸다");
  const sp3 = scrollSpy();
  const w3 = world({ scroll: sp3.scroll });
  const s3 = shellOf(w3);
  s3.comp.focus();
  await w3.guard.holdFocus(s3.view, async () => { s3.comp.blur(); });   // 초점이 BODY 로만 떨어졌다 — 옮겨 간 셸 칸이 없다
  assert.equal(w3.doc.activeElement, s3.comp);
  assert.deepEqual(sp3.log, [], "옮겨 간 셸 칸이 없는데 스크롤을 건드렸다");
});

await ok("K18 붙드는 사이 사람이 휠 · 터치로 굴리면 사람 것 — 초점도 스크롤도 손대지 않는다", async () => {
  for (const ty of ["wheel", "touchstart"]) {
    const sp = scrollSpy();
    const w = world({ scroll: sp.scroll });
    const { comp, view, next } = shellOf(w);
    comp.focus();
    await w.guard.holdFocus(view, async () => { w.run(5); w.fire(ty); next.focus(); });
    w.run(FOCUS_TAIL_MS + 100);
    assert.equal(w.doc.activeElement, next, `${ty} 뒤 초점을 되돌렸다`);
    assert.deepEqual(sp.log, [], `${ty} 뒤 스크롤을 되돌렸다`);
  }
});

await ok("K19 같은 웹 칸 붙들기가 겹친다(Tab 여러 번) — 시작 때 자리를 다시 잡지 않고 마지막 것이 끝난 뒤 꼬리까지 지킨다", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  let releaseA;
  const a = w.guard.holdFocus(view, () => new Promise((r) => { releaseA = r; }));
  comp.blur();   // 첫 Tab 을 보내는 중 초점이 잠깐 BODY 로 떨어졌다 — 여기서 자리를 다시 잡으면 «자리 없음» 이 된다
  await w.guard.holdFocus(view, async () => { next.focus(); });   // 겹친 두 번째 — 초점이 셸 칸으로
  assert.equal(w.doc.activeElement, comp, "겹친 붙들기가 시작 때 자리를 잃었다");
  w.run(FOCUS_TAIL_MS + 100);   // 두 번째는 끝났지만 첫 번째가 아직 보내는 중 — 꼬리가 지나도 산다
  next.focus();
  assert.equal(w.doc.activeElement, comp, "아직 보내는 중인 붙들기를 꼬리로 끝냈다");
  releaseA(); await a;
  w.run(FOCUS_TAIL_MS - 100);
  next.focus();
  assert.equal(w.doc.activeElement, comp, "마지막 붙들기의 꼬리 안인데 놓았다");
  w.run(200);
  next.focus();
  assert.equal(w.doc.activeElement, next, "꼬리가 지났는데 붙들었다");
});

await ok("K20 누르기 지킴 중인 웹 칸이 쥔 초점에서 시작 → 그 칸이 돌려줄 사람 자리를 지킨다", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  const mark = w.doc.focusLog.length;
  let hold;
  await w.guard.press(view, async () => {
    w.doc.activeElement = view;   // 게스트가 앱 창 초점을 막 가져갔다(사건은 아직)
    hold = w.guard.holdFocus(view, async () => { next.focus(); });
    await hold;
  }, w.wait);
  w.run(FOCUS_TAIL_MS + 100);
  assert.equal(w.doc.activeElement, comp, "누르기 지킴 중인 웹 칸을 «사람 자리» 로 붙들었다");
  assert.ok(w.doc.focusLog.slice(mark).every(([n]) => n !== "view"), "붙들기가 누르기 지킴 중인 웹 칸으로 초점을 돌려줬다 — 두 지킴이 초점을 주고받는다");
});

await ok("K21 ★ 붙드는 사이 웹 칸이 숨었다(#6106) — 숨은 칸으로 초점을 돌려주지 않고 사람 자리로(두 규칙이 주고받지 않는다)", async () => {
  const w = worldV();
  const { comp, view, next } = shellOf(w);
  w.views.add(view);
  comp.focus();                 // 사람 자리
  view.focus();                 // 사람이 웹 칸을 쥠(같이 쓰기)
  const mark = w.doc.focusLog.length;
  await w.guard.holdFocus(view, async () => {
    w.hidden.add(view);         // 그 사이 사람이 다른 세션으로 — 웹 칸이 숨었다
    next.focus();               // AI 의 Tab 이 셸 칸으로
  });
  w.run(FOCUS_TAIL_MS + 100);
  assert.equal(w.doc.activeElement, comp);
  assert.ok(w.doc.focusLog.slice(mark).every(([n]) => n !== "view"), "숨은 웹 칸으로 초점을 돌려줬다 — 숨은 칸 규칙과 초점을 주고받는다");
});

await ok("K22 다른 무엇(앱)이 계속 셸 칸으로 초점을 옮긴다 — 붙들기는 MAX_HOLD_ACTS 번 뒤 손을 뗀다(끝없이 다투지 않는다)", async () => {
  const w = world();
  const { comp, view, next } = shellOf(w);
  comp.focus();
  w.doc.addEventListener("focusin", () => { if (w.doc.activeElement !== next) next.focus(); });   // 앱 코드 흉내 — 사람 입력 없이 늘 next 로
  await w.guard.holdFocus(view, async () => { next.focus(); });
  w.run(FOCUS_TAIL_MS + 100);
  assert.equal(w.doc.activeElement, next);
  const restores = w.doc.focusLog.filter(([n, o]) => n === "comp" && o && o.preventScroll).length;
  assert.ok(restores >= 1 && restores <= MAX_HOLD_ACTS, `붙들기가 ${restores}번 되돌렸다(1~${MAX_HOLD_ACTS} 여야)`);
});

await ok("S1 createScrollKeeper — 처음 한 번 훑어 굴러 있던 칸 · 그 뒤는 scroll 사건으로 적고 · mark 는 옮겨 간 칸의 조상만(적히지 않으면 0)", () => {
  const mk = (name, top, left, parent) => ({ name, scrollTop: top, scrollLeft: left, parentElement: parent });
  const html = mk("html", 0, 0, null);
  const side = mk("side", 200, 0, html);         // 붙들기 전부터 굴러 있던 목록
  const other = mk("other", 300, 0, html);       // 다른 칸 — Tab 과 상관없다
  const wrap = mk("wrap", 0, 0, side);
  const first = mk("first", 0, 0, wrap);         // Tab 이 옮겨 간 칸
  const all = [html, side, other, wrap, first];
  let scans = 0, onScroll = null;
  const doc = {
    scrollingElement: html,
    querySelectorAll: (sel) => { assert.equal(sel, "*"); scans++; return all; },
    addEventListener: (type, fn, opts) => { assert.equal(type, "scroll"); assert.equal(opts?.capture, true); onScroll = fn; },
  };
  const k = createScrollKeeper(doc);
  k.prime(); k.prime();
  assert.equal(scans, 1, "문서 훑기는 처음 한 번만이어야 한다(AI 의 Tab 마다 훑으면 큰 문서에서 수십 ms)");
  assert.equal(typeof onScroll, "function", "scroll 사건 듣기를 걸지 않았다");
  side.scrollTop = 600; onScroll({ target: side });   // 그 뒤 사람이 600 까지 굴렸다 — 사건이 적는다
  html.scrollTop = 30; onScroll({ target: doc });     // 창 자체 스크롤은 target 이 문서다 — scrollingElement 로 적는다
  side.scrollTop = 0; wrap.scrollTop = 40; html.scrollTop = 99; other.scrollTop = 999;   // Chromium 이 first 를 보이게 굴렸다(사건은 아직) + 다른 칸
  const m = k.mark(first);
  k.undo(m);
  assert.deepEqual([side.scrollTop, wrap.scrollTop, html.scrollTop, other.scrollTop], [600, 0, 30, 999],
    "조상은 굴리기 전 자리(사건으로 적힌 자리 · 적히지 않았으면 0) · 다른 칸은 그대로");
  k.undo(undefined);   // 뜬 자리가 없으면 아무것도 안 한다 — 예외 없이
  assert.equal(side.scrollTop, 600);
});

await ok("W4 배선(#6540) — browser-host 는 지킴이에 scroll: createScrollKeeper(document) 를 넘긴다", () => {
  const src = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  assert.match(src, /const focusGuard = createFocusGuard\(\{.*\bscroll: createScrollKeeper\(document\) \}\);/, "셸 스크롤 되돌리기를 안 넘긴다 — Tab 이 굴린 셸 목록이 그대로 남는다");
});

await ok("W3 배선(#6540) — browser-host 는 Tab 만 holdFocus 안에서 보내고 그 밖의 키는 그냥 · keyDown 은 stroke 안에서만", () => {
  const src = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
  const keyBlock = /\} else if \(act === 'key'\) \{[\s\S]*?\} else if \(act === 'scroll'\) \{/.exec(src)?.[0] ?? "";
  assert.ok(keyBlock.length > 0, "key 동작 덩어리를 못 찾았다");
  assert.match(keyBlock, /if \(code === 'Tab'\) await focusGuard\.holdFocus\(v as HTMLElement, stroke\);\s*else await stroke\(\);/,
    "★ AI 의 Tab 을 붙들기 밖에서 보낸다 — 페이지 끝을 넘으면 셸 초점이 다른 칸으로 옮겨 간다");
  const downs = [...keyBlock.matchAll(/type: 'keyDown'/g)].map((m) => m.index);
  assert.equal(downs.length, 1);
  const iStroke = keyBlock.indexOf("const stroke = async ()");
  const iEnd = keyBlock.indexOf("\n          };", iStroke);
  assert.ok(iStroke >= 0 && iStroke < downs[0] && downs[0] < iEnd, "keyDown 을 stroke 밖에서 보낸다");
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
