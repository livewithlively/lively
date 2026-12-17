// #4794 — 터미널 액자가 «하네스가 처음 그렸다» 를 언제 알리나 · 숨은 액자인가 — 순수 판정과 배선.
//
//  세션 화면은 말을 보낸 직후 액자를 숨긴 채 먼저 붙여 두고, 액자가 lively-term-painted 를 알리면 터미널로 넘긴다
//   (web/session-chat.ts termWarm · 런타임은 term-warm-runtime.test.mjs). 여기는 그 신호의 판정 표다:
//   U1 빈 글 · 공백·줄바꿈만 · NBSP 만 → «안 그렸다»      U2 글자 하나라도 → «그렸다»(상자 선 글자도)
//   U3 처음 그린 직후 → 멎기를 기다린다(0.3초)              U4 상한까지 0.3초 미만 남음 → 남은 만큼만
//   U5 정확히 상한 · 상한 지남 → 0(음수 아님)              U6 액자 밖(액자 요소를 못 읽음) → «숨지 않았다»(종전처럼 초점)
//   U7 액자 요소가 inert 조상 아래 · visibility:hidden → «숨었다» · 둘 다 아니면 «보인다»
//   U8 (#6458) 상자 0(display:none 조상 — 숨은 탭) → «숨었다» · 상자를 잴 수 없는 환경은 종전대로
//   U9 (#6458) 연결이 열릴 때 초점 판정 — 첫 연결 · [화면 복구] 만 · 숨음 · 비치는 카드 · 폰 입력 줄 · 다른 칸에 쓰는 중이면 안 준다
//   U10·U11 (#6458) «다른 칸에 쓰는 중» — 액자 안(폰 입력 줄 · 검색) · 부모 셸(대화 입력칸 · 홈 입력칸 · 다른 액자)
//  배선(무엇이 무엇을 부르는가)은 소스 텍스트로 본다 — 순수 함수 시험으로는 못 잡는 자리(terminal-restore-gate 와 같은 규율).
// 실행: npm run build && node scripts/term-first-paint.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { importTerminalModule } from "./standalone-terminal-env.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "web/standalone/terminal.ts"), "utf8");
const mod = await importTerminalModule();
for (const k of ["screenHasInk", "firstPaintDelay", "frameHiddenNow", "watchFirstPaint", "focusOnOpenOk", "typingInFrame", "typingInParent"]) {
  assert.equal(typeof mod[k], "function", `${k} 가 모듈에서 노출돼야 한다`);
}
const { screenHasInk, firstPaintDelay, frameHiddenNow, focusOnOpenOk, typingInFrame, typingInParent, FIRST_PAINT_QUIET_MS: QUIET, FIRST_PAINT_MAX_MS: MAX } = mod;

let pass = 0;
const ok = (m) => { pass++; console.log(`ok  ${m}`); };

// U1·U2 — «그렸나»
for (const [s, want, why] of [
  ["", false, "빈 글"],
  [null, false, "글 없음(null)"],
  ["   \n  \n\t", false, "공백·줄바꿈·탭만"],
  ["  \n", false, "NBSP 만"],
  ["\n\n          >", true, "글자 하나(입력줄 표식)"],
  ["╭───╮", true, "상자 선 글자"],
  ["안녕", true, "한글"],
]) assert.equal(screenHasInk(s), want, `screenHasInk(${JSON.stringify(s)}) — ${why}`);
ok("U1·U2 «그렸나» — 공백·줄바꿈·NBSP 만은 아니다 · 글자 하나라도(상자 선·한글 포함) 그렇다");

// 상수 자체 — 이 값이 바뀌면 런타임 시험의 시간 창과 세션 화면 상한(25초)도 함께 봐야 한다
assert.equal(QUIET, 300); assert.equal(MAX, 1500);
ok("상수 — 멎기 0.3초 · 처음 그린 때부터 상한 1.5초");

// U3·U4·U5 — 기다릴 시간
const t = 10_000;
assert.equal(firstPaintDelay(t, t), QUIET, "처음 그린 직후 → 멎기만큼");
assert.equal(firstPaintDelay(t, t + 600), QUIET, "중간 → 멎기만큼(그 사이 출력이 오면 다시 잰다)");
assert.equal(firstPaintDelay(t, t + MAX - QUIET), QUIET, "상한까지 정확히 멎기만큼 남음(경계) → 멎기만큼");
assert.equal(firstPaintDelay(t, t + MAX - QUIET + 1), QUIET - 1, "상한까지 멎기보다 1ms 덜 남음 → 남은 만큼");
assert.equal(firstPaintDelay(t, t + MAX - 1), 1, "상한 1ms 전 → 1");
assert.equal(firstPaintDelay(t, t + MAX), 0, "정확히 상한 → 0");
assert.equal(firstPaintDelay(t, t + MAX + 5000), 0, "상한 지남 → 0(음수 아님)");
assert.equal(firstPaintDelay(t, t, 100, 1000), 100, "멎기·상한을 넘겨 줄 수 있다");
ok("U3·U4·U5 기다릴 시간 — 멎기(0.3초) · 상한(1.5초) 경계 · 음수 없음");

// U6 — 액자 밖이면 «숨지 않았다»(종전처럼 붙자마자 초점)
assert.equal(frameHiddenNow(), false, "frameElement 가 없다(단독 창 · 노드)");
globalThis.frameElement = null;
assert.equal(frameHiddenNow(), false, "frameElement 가 null(다른 출처라 못 읽음)");
Object.defineProperty(globalThis, "frameElement", { configurable: true, get() { throw new Error("SecurityError"); } });
assert.equal(frameHiddenNow(), false, "frameElement 를 읽다 던진다");
delete globalThis.frameElement;
ok("U6 액자 밖·못 읽는 액자 → 숨지 않았다(종전 동작)");

// U7 — 숨겨 붙인 액자(세션 화면의 .sc-term-warm: inert · visibility:hidden)는 «숨었다»
//  boxes = getClientRects() 의 상자 수(0 = display:none 조상 · 떨어져 나감). noRects = getClientRects 가 없는 옛 환경.
const fakeFrame = (inertAncestor, vis, boxes = 1, noRects = false) => ({
  closest: (sel) => (sel === "[inert]" && inertAncestor ? {} : null), __vis: vis,
  ...(noRects ? {} : { getClientRects: () => Array.from({ length: boxes }, () => ({})) }),
});
globalThis.getComputedStyle = (el) => ({ visibility: el.__vis });
try {
  globalThis.frameElement = fakeFrame(true, "visible");
  assert.equal(frameHiddenNow(), true, "inert 조상 아래 → 숨었다");
  globalThis.frameElement = fakeFrame(false, "hidden");
  assert.equal(frameHiddenNow(), true, "visibility:hidden → 숨었다");
  globalThis.frameElement = fakeFrame(false, "visible");
  assert.equal(frameHiddenNow(), false, "둘 다 아니면 → 보인다");
  ok("U7 inert 조상 · visibility:hidden 이면 숨었다 · 아니면 보인다");
  // U8 — #6458 숨은 탭(셸 .v2-tabpane[hidden] = display:none)의 액자도 숨었다. 웹킷이 그 안의 focus() 를 막는다고 장담 못 한다.
  globalThis.frameElement = fakeFrame(false, "visible", 0);
  assert.equal(frameHiddenNow(), true, "상자가 없다(display:none 조상) → 숨었다");
  globalThis.frameElement = fakeFrame(false, "visible", 2);
  assert.equal(frameHiddenNow(), false, "상자가 있다 → 보인다");
  globalThis.frameElement = fakeFrame(false, "visible", 0, true);
  assert.equal(frameHiddenNow(), false, "getClientRects 가 없는 환경 → 종전대로 보인다");
  ok("U8 display:none 조상 아래(상자 0) 면 숨었다 · 상자가 있거나 잴 수 없으면 종전대로");
} finally { delete globalThis.frameElement; delete globalThis.getComputedStyle; }

// U9 — #6458 연결이 열릴 때 초점을 줄까: 첫 연결(또는 [화면 복구])이고 · 비치는 카드 아니고 · 숨지 않았고 · 폰 입력 줄이 꺼져 있고 · 다른 칸에 안 쓸 때만
{
  const base = { first: true, glassIdle: false, hidden: false, mobileDock: false, typing: false };
  assert.equal(focusOnOpenOk(base), true, "첫 연결 · 아무도 안 쓴다 → 준다(종전 동작)");
  for (const [k, why] of [
    ["first", "재연결(롤 · 망 흔들림) — 초점은 제자리에 있다"],
    ["glassIdle", "비치는(고르지 않은) 카드"],
    ["hidden", "숨겨 붙인 액자 · 숨은 탭"],
    ["mobileDock", "폰 입력 줄 — xterm 글 상자는 readonly 라 자판만 내린다"],
    ["typing", "사람이 다른 칸에 쓰는 중"],
  ]) {
    const s = { ...base, [k]: k === "first" ? false : true };
    assert.equal(focusOnOpenOk(s), false, `${k} → 안 준다(${why})`);
  }
  assert.equal(focusOnOpenOk({ first: false, glassIdle: false, hidden: false, mobileDock: true, typing: true }), false, "재연결 · 폰 · 쓰는 중 → 안 준다(신고된 조합)");
  ok("U9 초점 판정 — 첫 연결만 · 비치는 카드 · 숨음 · 폰 입력 줄 · 쓰는 중이면 안 준다");
}

// U10 — #6458 이 문서 안에서 터미널이 아닌 칸에 쓰는 중인가(폰 입력 줄 · 검색). readonly · 단추 · 꺼진 칸 · 바탕은 아니다.
const field = (tagName, o = {}) => ({ tagName, readOnly: false, disabled: false, isContentEditable: false, type: tagName === "INPUT" ? "text" : undefined, ...o });
{
  const doc = globalThis.document;
  const was = Object.getOwnPropertyDescriptor(doc, "activeElement");
  try {
    for (const [a, want, why] of [
      [null, false, "초점 없음"],
      [field("BODY"), false, "문서 바탕"],
      [field("TEXTAREA"), true, "폰 입력 줄(textarea)"],
      [field("TEXTAREA", { readOnly: true }), false, "readonly textarea(폰의 xterm 글 상자)"],
      [field("INPUT", { type: "search" }), true, "검색 칸"],
      [field("INPUT", { type: "checkbox" }), false, "체크 칸"],
      [field("INPUT", { disabled: true }), false, "꺼진 칸"],
      [field("DIV", { isContentEditable: true }), true, "contenteditable"],
    ]) {
      Object.defineProperty(doc, "activeElement", { configurable: true, value: a });
      assert.equal(typingInFrame(), want, `typingInFrame — ${why}`);
    }
    //  데스크톱 — 초점이 xterm 제 글 상자(readonly 아님)에 있으면 «다른 칸» 이 아니다. 다른 textarea 면 쓰는 중이다.
    const xtermBox = field("TEXTAREA");
    Object.defineProperty(doc, "activeElement", { configurable: true, value: xtermBox });
    assert.equal(typingInFrame(xtermBox), false, "typingInFrame — xterm 제 글 상자(데스크톱)는 다른 칸이 아니다");
    assert.equal(typingInFrame(field("TEXTAREA")), true, "typingInFrame — 다른 textarea 는 쓰는 중");
  } finally { if (was) Object.defineProperty(doc, "activeElement", was); else delete doc.activeElement; }
  ok("U10 액자 안 — 폰 입력 줄 · 검색 · contenteditable 은 쓰는 중 · readonly · 단추 · 꺼진 칸 · 바탕은 아니다");
}

// U11 — #6458 같은 출처 부모(셸)의 칸에 쓰는 중인가 — 대화 입력칸 · 홈의 지시 · 프로젝트 이름 칸 · 다른 액자
{
  assert.equal(typingInParent(), false, "액자 밖(frameElement 없음) → 아니다(종전)");
  const fe = { tagName: "IFRAME", ownerDocument: { activeElement: null } };
  try {
    globalThis.frameElement = fe;
    for (const [a, want, why] of [
      [null, false, "부모에 초점 없음"],
      [field("BODY"), false, "부모 문서 바탕"],
      [fe, false, "부모의 초점이 바로 이 액자(사람이 터미널을 골랐다)"],
      [field("TEXTAREA"), true, "홈의 지시 · 대화 입력칸"],
      [field("INPUT"), true, "홈의 프로젝트 이름 칸"],
      [field("A"), false, "링크(사이드바에서 세션을 눌렀다)"],
      [field("BUTTON"), false, "단추([화면 복구])"],
      [{ tagName: "IFRAME" }, true, "다른 액자(다른 세션 터미널 · 앱) — 안을 못 보니 쓰는 중으로 본다"],
    ]) {
      fe.ownerDocument.activeElement = a;
      assert.equal(typingInParent(), want, `typingInParent — ${why}`);
    }
    Object.defineProperty(globalThis, "frameElement", { configurable: true, get() { throw new Error("SecurityError"); } });
    assert.equal(typingInParent(), false, "다른 출처라 못 읽음 → 아니다(종전)");
  } finally { delete globalThis.frameElement; }
  ok("U11 부모 — 입력칸 · 다른 액자는 쓰는 중 · 바탕 · 이 액자 · 링크 · 단추 · 못 읽음은 아니다");
}

// 배선 — boot() 가 터미널을 만든 뒤 신호를 걸고, onopen 의 초점은 숨은 액자에서 멈춘다
const boot = src.slice(src.indexOf("export async function boot()"));
const at = (s) => boot.indexOf(s);
assert.ok(at("term = new Terminal(") > 0 && at("watchFirstPaint();") > at("term = new Terminal("), "boot() 가 터미널을 만든 뒤 watchFirstPaint() 를 건다");
//  onopen 안의 **모든** 초점 호출이 판정(focusOnOpenOk)을 거친다 — 나중에 한 줄 더 붙어도 숨은 액자 · 재연결 · 쓰는 중에 초점을 가져가면 안 된다.
{
  const open = src.slice(src.indexOf("sock.onopen = () => {"), src.indexOf("sock.onmessage = (e) => {"));
  const focusLines = open.split("\n").filter((l) => /term\.focus\(\)/.test(l) && !/^\s*\/\//.test(l));
  assert.ok(open.length > 200 && focusLines.length >= 1, "onopen 본문을 못 찾았다(배선 시험이 헛돈다)");
  assert.ok(focusLines.every((l) => /if \(focusOnOpenOk\(\{/.test(l)), "onopen 에 판정 없는 term.focus() 가 있다: " + focusLines.join(" | "));
  const call = focusLines.join("\n");
  //  #6458 — 판정에 넘기는 값이 실제 상태여야 한다(상수를 넘기면 판정 시험이 헛돈다).
  for (const [re, why] of [
    [/first: firstOpen\b/, "첫 연결 여부"], [/glassIdle\b/, "비치는 카드"], [/hidden: frameHiddenNow\(\)/, "숨은 액자"],
    [/mobileDock: mobileDockOn\(\)/, "폰 입력 줄"], [/typing: typingInFrame\(\) \|\| typingInParent\(\)/, "쓰는 중(액자 안 · 부모)"],
  ]) assert.match(call, re, `onopen 초점 판정에 ${why} 를 넘긴다`);
  assert.match(open, /const firstOpen = focusOnNextOpen;\s*\n\s*focusOnNextOpen = false;/, "첫 연결 표식은 한 번 쓰고 내린다(다음 재연결은 초점을 안 준다)");
}
//  첫 연결 표식은 처음에 서 있고, 사람이 누른 [화면 복구](softReconnect)만 다시 세운다 — 자동 재연결 갈래(scheduleReconnect · connectNow)는 안 세운다.
assert.match(src, /^let focusOnNextOpen = true;/m, "첫 연결 표식은 처음에 서 있다");
{
  const sets = src.split("\n").filter((l) => /focusOnNextOpen = true/.test(l) && !/^\s*\/\//.test(l) && !/^let /.test(l));
  const soft = src.slice(src.indexOf("function softReconnect() {"), src.indexOf("\n}\n", src.indexOf("function softReconnect() {")));
  assert.equal(sets.length, 1, "표식을 다시 세우는 자리는 하나뿐이다: " + sets.join(" | "));
  assert.match(soft, /focusOnNextOpen = true;/, "그 자리는 softReconnect([화면 복구])다");
}
//  새 판 다시 싣기도 폰 입력 줄 · 검색 칸에 쓰는 중이면 미룬다(다시 실으면 자판이 내려간다).
{
  const rl = src.slice(src.indexOf("export async function reloadIfNewBuild("), src.indexOf("function setupEmbedBridge()"));
  const guard = rl.indexOf("if (typingInFrame()) return;");
  assert.ok(guard > 0 && guard < rl.indexOf("location.reload();"), "reloadIfNewBuild 가 쓰는 중이면 다시 싣기 전에 멈춘다");
  assert.ok(guard < rl.indexOf("sessionStorage.setItem(GEN_RELOADED_KEY"), "미룰 때는 «이 세대로 실었다» 표식을 남기지 않는다(다음 기회에 다시 묻는다)");
}
assert.match(src, /postMessage\(\{ type: 'lively-term-painted', id: SESSION_ID \}, location\.origin\)/, "신호는 같은 출처의 부모에게 세션 id 를 실어 간다");
assert.match(src, /if \(!\(EMBED && window\.parent !== window\)\) return;\s*\n\s*let inkAt = 0;/, "신호는 액자 안(embed=1)에서만");
ok("배선 — boot 순서 · onopen 초점 판정(첫 연결 · 숨음 · 폰 · 쓰는 중) · [화면 복구]만 다시 세움 · 다시 싣기 미룸 · 신호 모양 · 액자 안에서만");

console.log(`\nterm-first-paint: ${pass} 통과`);
