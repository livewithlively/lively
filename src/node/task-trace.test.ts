// 일을 하다 끊긴 위탁의 기록 읽기(#6830) — 대화의 번호와, 하네스가 판을 실패로 끝내며 한 말. 틀리면: 다른 일로 끝난 판을 계정 탓으로 읽어 이미 한 일을 되풀이하거나, 기록에서 나온 글이 그대로 명령이 된다.
import test from "node:test";
import assert from "node:assert/strict";
import { readTrace } from "./headless.js";

const ID = "0199f0e1-aaaa-7bbb-8ccc-000000000001", lines = (...x: unknown[]): string => x.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join("\n") + "\n";
const read = (text: string, harness = "codex"): ReturnType<typeof readTrace> => readTrace({ head: text, tail: text }, harness);

test("T1 ★ Codex — 대화 번호는 thread.started, 끝낸 말은 마지막 turn.failed", () => {
  assert.deepEqual(read(lines({ type: "thread.started", thread_id: ID }, { type: "turn.failed", error: { message: "첫 번째" } }, { type: "turn.failed", error: { message: " 401 Unauthorized " } })), { conversation: ID, stop: "401 Unauthorized" });
});
test("T2 ★ Codex 의 error 줄과 AI 의 말은 끝낸 말이 아니다 — 스스로 되살아난 끊김도 error 로 적힌다", () => {
  assert.equal(read(lines({ type: "error", message: "401 Unauthorized" }, { type: "item.completed", item: { type: "agent_message", text: "401 Unauthorized" } })).stop, "");
});
test("T3 ★ Claude — 끝낸 말은 result 줄이다. 실패로 끝내지 않았다고 적혀 있으면 AI 의 말이다", () => {
  const init = { type: "system", subtype: "init", session_id: ID };
  assert.deepEqual(read(lines(init, { type: "result", is_error: true, result: "You've hit your limit" }), "claude"), { conversation: ID, stop: "You've hit your limit" });
  assert.equal(read(lines(init, { type: "result", result: "Failed to authenticate" }), "claude").stop, "Failed to authenticate", "표시가 없는 옛 판");
  assert.equal(read(lines(init, { type: "result", is_error: false, result: "401 을 고쳤다" }), "claude").stop, "");
  assert.equal(read(lines(init, { type: "result", is_error: true, subtype: "error_max_turns" }), "claude").stop, "", "말이 없다");
});
test("T4 ★ 번호로 쓸 수 없는 글은 버린다 — 그대로 명령에 들어간다", () => {
  for (const id of ["$(touch /tmp/x)", "a b", "../../etc/passwd", "`id`", "short", "x".repeat(65), "", 7, null, "-rf-aaaaaaaa"]) assert.equal(read(lines({ type: "thread.started", thread_id: id })).conversation, null, String(id));
  assert.equal(read(lines({ type: "thread.started", thread_id: "bad id" }, { type: "thread.started", thread_id: ID })).conversation, ID, "쓸 수 있는 첫 번호");
});
test("T5 깨진 줄 · 빈 기록 · 이어 갈 수 없는 하네스는 비운다", () => {
  assert.deepEqual(read("{\"type\":\"thread.sta\nnot json\n\n"), { conversation: null, stop: "" }); assert.deepEqual(read(""), { conversation: null, stop: "" });
  for (const h of ["grok", "antigravity", "action", "없는것"]) assert.deepEqual(read(lines({ type: "thread.started", thread_id: ID, session_id: ID }, { type: "result", is_error: true, result: "x" }), h), { conversation: null, stop: "" }, h);
});
test("T6 끝낸 말은 천 자까지만 싣는다", () => { assert.equal(read(lines({ type: "turn.failed", error: { message: "가".repeat(3000) } })).stop.length, 1000); });
