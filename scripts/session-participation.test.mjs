// #7082 — 본인 화면에서 대화에 참여한 이력과 답변 요청을 함께 본다.
import assert from "node:assert/strict";
import { build } from "esbuild";
const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { createParticipation } from './web/v2/session-participation.ts';
  export { hiddenFromHome, isMachineOpened } from './web/lib/liv-work.ts';
` }, bundle: true, write: false, format: "esm" });
const { createParticipation, hiddenFromHome, isMachineOpened } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const opened = Date.parse("2026-12-23T05:37:15Z") / 1000;
const aux = (patch = {}) => ({ id: "a", owned: true, live: true, kind: "auxiliary", stateKey: "busy", raw: { lastPromptAt: opened + 1 }, ...patch });
const instance = (patch = {}) => ({ id: "mine", subject_ref: "a", status: "active", subject_kind: "session",
  created_at: new Date(opened * 1000).toISOString(), state: {}, ...patch });
const saved = [];
const tracker = createParticipation(async id => saved.push(id));
const visible = (s, rows, t = tracker) => { t.apply([s], rows); return !hiddenFromHome(s); };
const old = instance(), fresh = instance({ state: { sessionParticipated: false } });
for (const at of [undefined, 0, opened - 1, opened, Infinity]) {
  assert.equal(visible(aux({ raw: { lastPromptAt: at } }), [old]), false, "지시 시각이 없거나 처음 연 시각 이하면 숨긴다");
}
assert.equal(visible(aux(), [old]), true, "이전 판에서 연 뒤 지시한 보조 세션");
assert.equal(visible(aux(), [fresh]), false, "새 화면은 훅의 시각만으로 대화 참여를 추정하지 않는다");
assert.equal(visible(aux({ task: { id: 3 } }), [old]), false, "위탁 워커의 자동 첫 지시");
assert.equal(visible(aux({ owned: false }), [old]), false, "다른 사람의 지시");
for (const inst of [{ subject_ref: "other" }, { subject_state: "gone" }, { status: "closed" }, { created_at: "?" }]) {
  assert.equal(visible(aux(), [instance(inst)]), false);
}
const log = { id: "log", stateKey: "log", owned: true, live: false };
assert.equal(visible(log, [instance({ subject_ref: "log" })]), false);
tracker.setRequests(["a"]);
assert.equal(visible(aux(), []), true, "화면을 연 적 없어도 열린 요청은 보인다");
tracker.setRequests([]);
assert.equal(visible(aux(), []), false);
assert.deepEqual(saved, [], "열람·자동 요청만으로 참여 기록을 쓰지 않는다");
tracker.submit("a");
assert.equal(visible(aux(), []), true, "목록이 도착하기 전에 말을 보냈다");
const joined = aux();
assert.equal(visible(joined, [fresh]), true);
assert.equal(isMachineOpened(joined), true, "참여해도 연 주체는 보존한다");
assert.equal(visible(aux(), [fresh]), true);
assert.deepEqual(saved, ["mine"], "같은 인스턴스에는 한 번만 적는다");
const personal = instance({ state: { sessionParticipated: true } });
const next = createParticipation(async id => saved.push(id));
assert.equal(visible(aux({ raw: {} }), [personal], next), true, "다시 열어도 참여가 남는다");
assert.equal(visible(aux(), [fresh], next), false, "다른 사람 화면은 독립적이다");
assert.equal(visible(aux({ id: "b", altIds: ["a"] }), [personal, instance({ id: "new", subject_ref: "b" })], next), true);
assert.deepEqual(saved, ["mine", "new"]);
assert.equal(visible(aux({ id: "b", logId: "a" }), [personal], next), true, "대화 번호로 열었다");
console.log("세션 대화 참여, 이전 기록, 요청 대기, 사용자 분리, 이어 열기 통과");

// 실행 ID를 복원할 때 옛 행은 이미 닫혔다. 서버가 옮긴 내 표시를 새 행에서 읽는다.
const restored = aux({ id: "restored", raw: {}, altIds: [] });
assert.equal(visible(restored, [{ ...personal, status: "closed" }, { ...personal, id: "new", subject_ref: "restored" }], next), true);
const made = [], written = [];
const reply = createParticipation(async id => written.push(id), async s => { made.push(s.id); return fresh; });
reply.submit("a");
reply.apply([aux()], [], new Set(["a"]));
reply.apply([aux({ trashedAt: "now" })], [], new Set());
assert.deepEqual(made, [], "숨김과 휴지통을 풀지 않는다");
reply.apply([aux()], [], new Set());
reply.apply([aux()], [], new Set());
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(made, ["a"], "요청에 직접 답할 때 한 번만 등록한다");
assert.deepEqual(written, ["mine"], "세션을 먼저 열지 않아도 답변을 저장한다");
const failed = [];
const retry = createParticipation(async id => { failed.push(id); if (failed.length === 1) throw Error("network"); });
retry.submit("a");
retry.apply([aux({ kind: "human" })], [fresh]);
await new Promise(resolve => setImmediate(resolve));
retry.apply([aux({ kind: "human" })], [fresh]);
assert.deepEqual(failed, ["mine", "mine"], "저장 실패 후 다시 시도한다");

// 전체 터미널과 앱을 띄우지 않고 실제 입력 판정과 요청 비교 함수를 실행한다.
const { readFileSync } = await import('node:fs');
const { transform } = await import('esbuild');
const part = async (file, left, right) => {
  const src = readFileSync(file, 'utf8');
  const start = src.indexOf(left), end = src.indexOf(right, start);
  assert.ok(start >= 0 && end > start);
  const js = await transform(src.slice(start, end), { loader: 'ts' });
  return import("data:text/javascript;base64," + Buffer.from(js.code).toString("base64"));
};
const { submitsAnswer } = await part("web/standalone/terminal.ts", "export function submitsAnswer", "let submittedToShell");
for (const [value, count, expected] of [["\r", 0, true], ["\x1b\r", 2, false], ["1", 0, false], ["1", 2, true],
  ["2\r", 2, true], ["3", 2, false], ["\x1b[D", 1, false]]) assert.equal(submitsAnswer(value, count), expected);
const { asksDiff } = await part("web/asks/api.ts", "export const askSignature", "export function refreshAsks");
const q = { id: "ask", status: "open", session_id: "old", payload: {} };
assert.equal(asksDiff([q], [{ ...q, session_id: "new" }]).changed, true);
console.log("실행 복원, 미등록 세션 응답, 실패 후 재시도, 질문 승계, 직접 입력 판정 통과");
