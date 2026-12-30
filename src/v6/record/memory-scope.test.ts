// #7052 검토 권한은 기본 대화나 붙인 에이전트에 따라가지 않는다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runMemoryScope } from "./memory-scope.js";
import type { RunRow } from "./run-store.js";

const place = { scope: "group" as const, placeKey: "lively:work:liv", memberId: null, hasExternal: false };
const task: RunRow = {
  runId: "run1", conversationId: null, agentId: 33, identity: { kind: "agent", memberId: "actor-liv" },
  mode: "autonomous", requester: { trigger: "schedule", createdBy: null, appId: null,
    actor: { system: "lively", externalId: "agent:liv", kind: "automation", memberId: null, standing: "unknown", assurance: "none" } },
  requesterKey: "clock", requesterMember: null, audience: place, output: place, privateOwner: null, version: "1", closed: false,
};
const person = { scope: "person" as const, placeKey: "dm1", memberId: "p", hasExternal: false };
const dm: RunRow = { ...task, mode: "personal", requesterMember: "p", audience: person, output: person,
  identity: { kind: "member", memberId: "p" }, requester: { ...task.requester, trigger: "message", actor: {
    system: "lively", externalId: "p", kind: "person", memberId: "p", standing: "member", assurance: "proven" } } };
const independent = (patch: Partial<RunRow> = {}) => runMemoryScope({ ...task, ...patch }, "liv", "actor-liv", null, true);
const personal = (patch: Partial<RunRow> = {}) => runMemoryScope({ ...dm, ...patch }, "liv", "p", "p", false);

test("원장·구성원·담당이 빠진 요청과 종료한 실행에는 기억이 없다", () => {
  assert.equal(runMemoryScope(null, "liv", "actor-liv", null, true), null);
  assert.equal(runMemoryScope(task, "", "actor-liv", null, true), null);
  assert.equal(runMemoryScope(task, "liv", "", null, true), null);
  assert.equal(independent({ closed: true }), null);
});
test("리더의 독립 업무와 일반 대화를 구분한다", () => {
  assert.equal(independent()?.review, true);
  assert.equal(independent()?.personal, "");
  assert.equal(personal()?.review, false);
  assert.equal(personal()?.personal, "p");
  assert.equal(runMemoryScope(task, "liv", "actor-liv", "p", true), null);
  assert.equal(runMemoryScope(task, "liv", "actor-liv", null, false)?.review, false);
  assert.equal(independent({ requester: { ...task.requester, actor: { ...task.requester.actor, externalId: "agent:else" } } })?.review, false);
});
test("다른 요청자·다른 수신자·미확인 상대에게 개인 기억을 넘기지 않는다", () => {
  assert.equal(personal({ requesterMember: "q" }), null);
  assert.equal(personal({ output: { ...person, memberId: "q" } }), null);
  assert.equal(personal({ privateOwner: "q" }), null);
  assert.equal(personal({ requester: { ...dm.requester, actor: { ...dm.requester.actor, assurance: "matched" } } }), null);
});
test("앱·공개 채널·외부인·실행 중 달라진 도착지를 차단한다", () => {
  assert.equal(independent({ requester: { ...task.requester, appId: "app" } }), null);
  assert.equal(independent({ mode: "shared" }), null);
  assert.equal(independent({ audience: { ...place, scope: "channel" } }), null);
  assert.equal(independent({ output: { ...place, hasExternal: true } }), null);
  assert.equal(independent({ output: { ...place, placeKey: "lively:work:writer" } }), null);
});
