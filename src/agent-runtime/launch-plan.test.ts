import assert from "node:assert/strict";
import test from "node:test";
import { launchDecision, workEventKey, type LaunchRequest, type LaunchPolicy, type LaunchPlan } from "./launch-plan.js";

const chat: LaunchRequest = {
  v: 1, workspaceId: "one", installationId: "lively", eventId: "e1", sessionId: "s1", source: "web", action: "start",
  requester: { actor: { memberId: "me", kind: "person", system: "lively", externalId: "me", assurance: "proven", standing: "member" }, trigger: "message", createdBy: null, appId: null },
  audience: { scope: "person", placeKey: "dm", hasExternal: false, memberId: "me" }, authority: "conversation",
};
const policy: LaunchPolicy = {
  workspaceId: "one", identity: { kind: "member", memberId: "me" }, defaultAgent: "liv",
  agents: ["liv", "work"].map(key => ({ key, memberId: key + "-member", active: true, mayRequest: true })),
  apps: ["read", "publish"].map(id => ({ id, enabled: true, mayUse: true, mayRequest: false, version: "2" })),
  revision: "r1", layers: { workspace: { model: "standard" } },
};
const accepted = (r: LaunchRequest, p: LaunchPolicy): LaunchPlan => {
  const decision = launchDecision(r, p);
  assert.equal(decision.ok, true);
  return decision.plan;
};
const reject = (r: LaunchRequest, p: LaunchPolicy, code: string) => assert.deepEqual(launchDecision(r, p), { ok: false, code });

test("앱 없는 대화와 명시한 담당은 사람의 권한·공개 범위로 연다", () => {
  const p = accepted(chat, policy);
  assert.deepEqual(p.apps, []);
  assert.equal(p.agentKey, "liv");
  assert.deepEqual(p.identity, { kind: "member", memberId: "me" });
  assert.deepEqual(p.audience, chat.audience);
  assert.equal(accepted({ ...chat, agentKey: "work" }, policy).agentKey, "work");
  reject({ ...chat, workspaceId: "other" }, policy, "wrong_workspace");
  reject({ ...chat, v: 2 }, policy, "bad_input");
  reject({ ...chat, audience: { ...chat.audience, hasExternal: true } }, policy, "not_allowed");
  reject({ ...chat, requester: { ...chat.requester, actor: { ...chat.requester.actor, assurance: "matched" } } }, policy, "not_allowed");
});

test("기존 담당이 다르면 당사자의 것만 쓰고, 애매하면 멈춘다", () => {
  const a = { memberId: "me", key: "work" }, b = { memberId: "you", key: "liv" };
  assert.equal(accepted(chat, { ...policy, participantAgents: [a, b] }).agentKey, "work");
  reject(chat, { ...policy, participantAgents: [a, { ...b, memberId: "me" }] }, "conflict");
  reject(chat, { ...policy, participantAgents: [{ ...a, memberId: "other" }, b] }, "conflict");
});

test("명시한 담당이 없거나 중지·은퇴·거절이면 기본값으로 넘기지 않는다", () => {
  reject({ ...chat, agentKey: "gone" }, policy, "no_agent");
  const work = { ...chat, agentKey: "work" };
  reject(work, { ...policy, agents: [policy.agents[0], { ...policy.agents[1], active: false }] }, "inactive");
  reject(work, { ...policy, agents: [policy.agents[0], { ...policy.agents[1], mayRequest: false }] }, "not_allowed");
  assert.equal(accepted({ ...chat, authority: "legacy" }, policy).agentKey, null);
});

const task: LaunchRequest = { ...chat, source: "delegate", authority: "autonomous", agentKey: "work", dutyId: "review", apps: [{ id: "read" }, { id: "publish", version: "2" }] };
const worker: LaunchPolicy = { ...policy, identity: { kind: "agent", memberId: "work-member" } };

test("두 앱을 쓰는 독립 위임은 에이전트 권한으로만 처리한다. 앱이 부를 수 있는지는 따로 본다", () => {
  const run = accepted(task, worker);
  assert.equal(run.identity.memberId, "work-member");
  assert.equal(run.apps.length, 2);
  reject({ ...task, agentKey: undefined }, worker, "no_agent");
  reject(task, policy, "not_allowed");
  reject(task, { ...worker, identity: { kind: "agent", memberId: "liv-member" } }, "not_allowed");
  const call = { ...task, source: "app_call" as const, requester: { ...task.requester, appId: "read", trigger: "app_call" as const } };
  reject(call, worker, "not_allowed");
  accepted(call, { ...worker, apps: worker.apps.map(a => ({ ...a, mayRequest: true })) });
  reject(call, { ...worker, apps: worker.apps.map(a => ({ ...a, mayRequest: true, mayUse: false })) }, "not_allowed");
});

test("같은 사건의 재전달과 다른 업무·설치·웍스로의 전달을 구분한다", () => {
  const id = accepted(task, worker).eventKey;
  assert.equal(accepted({ ...task, apps: [...task.apps!].reverse() }, worker).eventKey, id);
  assert.notEqual(accepted({ ...task, dutyId: "report" }, worker).eventKey, id);
  assert.notEqual(accepted({ ...task, installationId: "another" }, worker).eventKey, id);
  assert.notEqual(workEventKey("a", "b:c", "d", null, null), workEventKey("a:b", "c", "d", null, null));
});

test("승인·보충·계정 교체는 원래 실행을 잇는다. 중지·판 변경·권한 회수 후에는 이어가지 않는다", () => {
  const previous = { ...accepted(task, worker), runId: "r7", ended: false };
  const next = { ...task, eventId: "e2", previous };
  assert.equal(accepted(next, worker).resumeRunId, null);
  for (const action of ["approval", "supplement", "move", "retry"] as const) {
    const r = { ...next, action };
    assert.equal(accepted(r, worker).resumeRunId, "r7");
    reject(r, { ...worker, apps: worker.apps.map(a => ({ ...a, enabled: false })) }, "app_unavailable");
    reject(r, { ...worker, apps: worker.apps.map(a => ({ ...a, version: "3" })) }, "expired");
    reject({ ...r, previous: { ...previous, ended: true } }, worker, "closed");
    reject({ ...r, audience: { ...r.audience, scope: "channel" } }, worker, "new_session");
    reject({ ...r, previous: { ...previous, identity: policy.identity } }, worker, "new_session");
    reject({ ...r, dutyId: "other" }, worker, "conflict");
  }
  reject({ ...next, action: "fork" }, worker, "new_session");
  assert.equal(accepted({ ...next, action: "fork", sessionId: "s2" }, worker).parentRunId, "r7");
});

test("계산할 때는 설정을 쓰지 않고 만료된 판과 허용하지 않은 입력을 거절한다", () => {
  const before = structuredClone(policy);
  assert.equal(accepted(chat, policy).settings.values.model, "standard");
  assert.deepEqual(policy, before);
  reject({ ...chat, revision: "old" }, policy, "expired");
  assert.deepEqual(launchDecision(chat, { ...policy, layers: { trigger: { model: "forbidden" } } }), { ok: false, code: "settings", field: "model" });
});
