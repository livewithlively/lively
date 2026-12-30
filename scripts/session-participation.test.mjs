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
const aux = (patch = {}) => ({ id: "a", owned: true, kind: "auxiliary", stateKey: "busy", raw: { lastPromptAt: opened + 1 }, ...patch });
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
