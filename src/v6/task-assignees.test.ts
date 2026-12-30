import assert from "node:assert/strict";
import { test } from "node:test";
import { assigneeIds, assignmentOf, taskParticipants } from "./task-assignees.js";

test("예전 단일 담당과 화면에서 저장한 배열을 개인별로 읽는다", () => {
  assert.deepEqual(assigneeIds(null), []);
  assert.deepEqual(assigneeIds("one"), ["one"]);
  assert.deepEqual(assigneeIds('["one","two","one"]'), ["one", "two"]);
  assert.deepEqual(assigneeIds('[보관] 외부 구성원'), ["[보관] 외부 구성원"]);
  assert.deepEqual(assigneeIds('["clickup:22 외부","one"]'), ["clickup:22 외부", "one"]);
});

test("주 담당자와 커넥터가 따로 넣은 공동 담당자를 순서대로 합친다", () => {
  assert.deepEqual(taskParticipants({ assignee: '["one","two"]', assignees: ["two", "external"] }),
    ["one", "two", "external"]);
  assert.deepEqual(taskParticipants({ assignee: null, assignees: ["two"] }), ["two"]);
});

test("생략·해제·단일·공동 담당과 화면의 배열 형식을 보존한다", () => {
  assert.equal(assignmentOf({}), undefined);
  assert.deepEqual(assignmentOf({ assignees: [] }), { ids: [], saved: null });
  assert.deepEqual(assignmentOf({ assignee: "one" }), { ids: ["one"], saved: "one" });
  assert.deepEqual(assignmentOf({ assignee: '["one"]' }), { ids: ["one"], saved: '["one"]' });
  assert.deepEqual(assignmentOf({ assignees: ["one", "two", "one"] }), { ids: ["one", "two"], saved: '["one","two"]' });
  for (const input of [{ assignees: [" "] }, { assignee: null, assignees: ["one"] }, { assignees: ['["one"]'] }])
    assert.throws(() => assignmentOf(input), /담당/);
});
