// 서버가 글자만으로 돌려준 오류 화면을 앱이 스스로 다시 연다 (#6707) — server-late.mjs 와 그 배선.
//  실행: node --test desktop/main/server-late.test.mjs   (scripts/run-tests.mjs 가 desktop/**/*.test.mjs 를 모은다)
//
//  단언은 «몇 번 · 얼마 뒤에 다시 열었나 · 사람에게 말했나» 로 한다. 문서의 모양(종류 · 글이 있나)은 Electron 43.10 에서 잰 값이다:
//   글자만인 504 = text/plain · 글 있음 / 빈 502 = text/plain · 글 없음 / JSON 503 = application/json / 안내 화면 502 = text/html · 글 있음
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServerLate, LATE_DELAYS, LATE_TEXT } from "./server-late.mjs";

const PLAIN = { html: false, text: true }, EMPTY = { html: false, text: false }, PAGE = { html: true, text: true }, BLANK = { html: true, text: false };
/** 시계와 화면을 손으로 움직이는 창. doc 은 지금 실린 문서, ran 은 화면에 넣은 스크립트다. */
function win() {
  const x = { doc: PLAIN, ran: [], again: 0, gave: [], waits: [], timers: new Map(), id: 0, read: null };
  x.wc = { executeJavaScript: async (js) => { x.ran.push(js); if (js.includes("document.contentType")) { await x.read?.(); if (x.doc instanceof Error) throw x.doc; return x.doc; } } };
  x.late = createServerLate({ again: () => x.again++, giveUp: (s) => x.gave.push(s),
    setTimeout: (f, ms) => { x.waits.push(ms); x.timers.set(++x.id, f); return x.id; }, clearTimeout: (i) => x.timers.delete(i) });
  x.load = (status, doc = x.doc) => { x.doc = doc; x.late.navigated(status); return x.late.finished(x.wc); };
  x.fire = () => { const f = [...x.timers.values()]; x.timers.clear(); for (const g of f) g(); };
  return x;
}

test("★ 글자만인 오류 · 빈 답 · JSON · 빈 HTML 은 잠시 뒤 스스로 다시 연다", async () => {
  for (const [status, doc] of [[504, PLAIN], [502, EMPTY], [503, { html: false, text: true }], [502, BLANK], [500, PLAIN]]) {
    const w = win(); assert.equal(await w.load(status, doc), "again", `${status}`); assert.equal(w.again, 0, "기다리지 않고 바로 열었다"); assert.deepEqual(w.waits, [LATE_DELAYS[0]]);
    w.fire(); assert.equal(w.again, 1); assert.deepEqual(w.gave, []);
  }
});
test("★ 서버가 사람에게 보이려고 만든 안내 화면은 건드리지 않는다(스스로 다시 부른다)", async () => {
  const w = win(); assert.equal(await w.load(502, PAGE), "page"); assert.equal(w.timers.size, 0); assert.equal(w.ran.length, 1, "안내 화면의 글을 지웠다");
});
test("서버 오류가 아니면 아무것도 하지 않는다 — 경계 499 · 500", async () => {
  for (const status of [200, 304, 401, 404, 499, -1, 0, undefined]) { const w = win(); assert.equal(await w.load(status, PLAIN), "ok", String(status)); assert.equal(w.ran.length, 0); assert.equal(w.timers.size, 0); }
  const w = win(); assert.equal(await w.load(500, PLAIN), "again");
});
test("★ 다시 여는 간격은 늘어나고, 다 해 보면 한 번만 사람에게 말한다 · 그 뒤의 오류는 처음부터 센다", async () => {
  const w = win(); for (let i = 0; i < LATE_DELAYS.length; i++) { assert.equal(await w.load(504), "again"); w.fire(); }
  assert.deepEqual(w.waits, LATE_DELAYS); assert.equal(w.again, LATE_DELAYS.length); assert.deepEqual(w.gave, []);
  assert.equal(await w.load(504), "gave-up"); assert.deepEqual(w.gave, [504]); assert.equal(w.timers.size, 0, "사람에게 말한 뒤에도 다시 연다");
  assert.equal(await w.load(502), "again"); assert.equal(w.waits.at(-1), LATE_DELAYS[0]);
  assert.ok(LATE_DELAYS.every((d, i) => !i || d > LATE_DELAYS[i - 1])); const all = LATE_DELAYS.reduce((a, b) => a + b); assert.ok(all >= 30_000 && all <= 60_000, `모두 ${all}ms`);
});
test("열리면 센 것을 지운다 — 다음에 또 늦어도 짧게 기다린다", async () => {
  const w = win(); await w.load(504); w.fire(); await w.load(504); w.fire(); assert.equal(await w.load(200, PAGE), "ok"); await w.load(504, PLAIN); assert.equal(w.waits.at(-1), LATE_DELAYS[0]);
});
test("★ 기다리는 사이 사람이 새로고침하거나 다른 곳으로 가면 예약한 것을 버린다", async () => {
  const w = win(); await w.load(504); assert.equal(w.timers.size, 1); w.late.navigated(200); assert.equal(w.timers.size, 0); w.fire(); assert.equal(w.again, 0);
});
test("문서를 읽는 사이에 화면이 바뀌었거나 사라졌으면 다시 열지 않는다", async () => {
  const w = win(); w.read = () => w.late.navigated(200); w.late.navigated(504); assert.equal(await w.late.finished(w.wc), "gone"); assert.equal(w.timers.size, 0);
  const v = win(); assert.equal(await v.load(504, new Error("창이 사라졌다")), "gone"); assert.equal(v.timers.size, 0);
});
test("창이 닫혔거나 못 실었으면 멈춘다", async () => {
  const w = win(); await w.load(504); w.late.stop(); assert.equal(w.timers.size, 0); w.fire(); assert.equal(w.again, 0); assert.equal(await w.late.finished(w.wc), "ok", "멈춘 뒤 옛 응답 번호로 판정했다");
});
test("기다리는 동안 오류 글자 대신 기다린다고 말한다", async () => {
  const w = win(); await w.load(504); assert.ok(w.ran.at(-1).includes(JSON.stringify(LATE_TEXT))); assert.match(w.ran.at(-1), /replaceChildren/); assert.match(LATE_TEXT, /다\.$/);
});

test("배선 — 응답 번호를 듣고, 다 실리면 재고, 닫히거나 못 실으면 멈춘다", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8"), cw = main.slice(main.indexOf("function createAppWindow"), main.indexOf("function showApp"));
  assert.match(cw, /on\("did-navigate", \(_e, navUrl, status\) => \{\n\s+serverLate\.navigated\(status\);/, "응답 번호를 듣지 않는다");
  assert.match(cw, /on\("did-finish-load"[\s\S]{0,400}?void serverLate\.finished\(appWin\.webContents\);/, "다 실린 화면을 재지 않는다");
  assert.match(cw, /appWin\.on\("closed", [^\n]*serverLate\.stop\(\)/); assert.match(cw, /if \(!isMainFrame \|\| code === -3\) return;\n\s+serverLate\.stop\(\);/);
  const at = main.slice(main.indexOf("const serverLate = createServerLate("), main.indexOf("let loadFailAsking"));
  assert.match(at, /if \(!id\) \{ appWin\.webContents\.reload\(\); return; \}/, "보통 화면을 다시 싣지 않는다");
  assert.match(at, /appLoginArmed = appLoginGateway === at\.gatewayUrl;\n\s+void enterWorkspaceInApp\(id, /, "한 번만 쓰는 교환 주소를 다시 부르거나, 첫 로그인의 표시를 잃는다");
  assert.match(at, /shownUrl\(appWin\?\.webContents\.getURL\(\)\)/, "교환 주소의 코드가 기록과 대화상자에 샌다"); assert.match(at, /void loadFailed\(line\);/);
});
