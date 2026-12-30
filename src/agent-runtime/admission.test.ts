import test from "node:test";
import assert from "node:assert/strict";
import { admittedWork, conversationPlan, entrySource, type AdmittedWork, type ConversationStart } from "./admission.js";
import { defaultGuide } from "./guidance.js";
import { PLAIN_SETUP, type Requester } from "./contract.js";

const chat: ConversationStart = {
  workspaceId: "a", sessionId: "session-1", member: "owner", source: "web", agentKey: "liv",
  harness: "codex", node: null, guide: defaultGuide(true), revision: "1",
};
const actor: Requester["actor"] = {
  externalId: "U123", memberId: "owner", kind: "person", standing: "member", assurance: "proven", system: "slack",
};
const sample: AdmittedWork = {
  i: { workspaceId: "a", conversationId: "c1", runId: "r1", agentKey: "liv",
    audience: { placeKey: "slack:dm:x", hasExternal: false, memberId: "owner", scope: "person" }, mode: "personal",
    requester: { actor, trigger: "message", appId: null, createdBy: null } },
  workspaceId: "a", key: "liv", agentMember: "m-liv", tools: ["read", "project_list"],
  identity: { kind: "member", memberId: "owner" }, guide: defaultGuide(true),
  setup: { ...PLAIN_SETUP, model: "m", effort: "high", timeoutMin: 5 }, revision: "v1",
};

test("웹·노드·프로젝트의 첫 요청은 구성원 신원과 담당, 업무·앱과 별개의 세션 번호를 쓴다", () => {
  const a = conversationPlan({ ...chat, node: "node-1", session: { skills: ["s"], hooks: [] } });
  assert.ok(a.ok);
  assert.equal(a.plan.identity.kind, "member");
  assert.equal(a.plan.identity.memberId, "owner");
  assert.equal(a.plan.agentKey, "liv");
  assert.equal(a.plan.settings.values.node, "node-1");
  assert.equal(a.plan.settings.values.purpose, "conversation");
  assert.deepEqual(a.plan.settings.values.skills, ["s"]);
  assert.deepEqual(a.plan.settings.values.hooks, []);
  const b = conversationPlan({ ...chat, eventId: "ask-2", source: "project" });
  assert.ok(b.ok && b.plan.eventKey !== a.plan.eventKey && b.plan.sessionId === a.plan.sessionId);
  const c = conversationPlan({ ...chat, agentKey: null, source: "cli" });
  assert.ok(c.ok && c.plan.agentKey === null);
});
test("이전 개인 위탁에서 예약·위탁 업무를 분리하고 계정 주인 권한을 유지한다", () => {
  const d = conversationPlan({ ...chat, source: "delegate", agentKey: null });
  const s = conversationPlan({ ...chat, source: "schedule" });
  assert.ok(d.ok && d.plan.identity.memberId === chat.member && d.plan.settings.values.purpose === "delegate");
  assert.ok(s.ok && s.plan.settings.values.purpose === "schedule");
  assert.equal(entrySource({ kind: "human", projectId: 8 }), "project");
  assert.equal(entrySource({ kind: "human", local: true }), "local");
  assert.equal(entrySource({ kind: "human", viaToken: true }), "cli");
  assert.equal(entrySource({ kind: "managed" }), "schedule");
  assert.equal(entrySource({ kind: "onboarding" }), "onboarding");
  assert.equal(entrySource({ kind: "collect" }), "collect");
});
test("실제 배정과 다른 사용자 설정으로 담당·공통 안내·도구 범위를 바꿀 수 없다", () => {
  for (const session of [{ sessionAgent: "other" }, { workspaceGuide: "x" }, { identity: "agent" }, { tools: ["admin"] }]) {
    assert.equal(conversationPlan({ ...chat, session }).ok, false);
  }
  assert.equal(conversationPlan({ ...chat, session: { hooks: ["s"] }, ceilings: { hooks: { allowed: [] } } }).ok, false);
  const choose = (tools:string[]) => conversationPlan({ ...chat, session:{ tools }, ceilings:{ tools:{ allowed:["read"] } } });
  const some=choose(["read"]), none=choose([]);
  assert.ok(some.ok && none.ok);
  assert.deepEqual(some.plan.settings.values.tools,["read"]);
  assert.deepEqual(none.plan.settings.values.tools,[]);
  assert.equal(choose(["admin"]).ok,false);
});
test("슬랙용 개인 대화의 실제 권한·도구 상한·모델·시간을 적용한다", () => {
  const result = admittedWork(sample);
  assert.ok(result.ok);
  const { values, sources } = result.plan.settings;
  assert.equal(result.plan.source, "messenger");
  assert.equal(values.purpose, "slack");
  assert.equal(values.timeoutSec, 300);
  assert.equal(sources.model, "agent");
  assert.equal(values.model, "m");
  assert.equal(values.effort, "high");
  assert.deepEqual(values.tools, sample.tools);
  assert.equal(admittedWork({ ...sample, workspaceId: "other" }).ok, false);
  assert.equal(admittedWork({ ...sample, identity: { kind: "member", memberId: "other" } }).ok, false);
});
test("권한·수신자가 바뀐 재개는 차단하고, 같은 업무의 구간 변경은 허용한다", () => {
  const previous = { runId: sample.i.runId, conversationId: sample.i.conversationId, closed: false, execution: {}, identity: sample.identity, audience: sample.i.audience, requester: sample.i.requester, version: "v0" };
  const r = admittedWork({ ...sample, previous });
  assert.ok(r.ok && r.plan.resumeRunId === sample.i.runId);
  assert.equal(admittedWork({ ...sample, previous: { ...previous, audience: { ...sample.i.audience, hasExternal: true } } }).ok, false);
  assert.equal(admittedWork({ ...sample, previous: { ...previous, identity: { kind: "agent", memberId: "m-liv" } } }).ok, false);
  assert.equal(admittedWork({ ...sample, previous: { ...previous, requester: { ...sample.i.requester, appId: "other" } } }).ok, false);
  for (const changed of [
    {runId:"r2"}, {conversationId:"other"}, {closed:true}, {execution:{dutyId:"other"}},
  ]) assert.equal(admittedWork({...sample, previous:{...previous,...changed}}).ok, false);
  const i={...sample.i, dutyId:"daily"};
  assert.equal(admittedWork({...sample, i, previous}).ok, false);
  assert.equal(admittedWork({...sample, i, previous:{...previous,execution:{dutyId:"daily"}}}).ok, true);
  // 아직 실행 선택 칸이 없던 구판 기록은 첫 판정 뒤에만 고정한다.
  const {execution: _unused, ...legacy}=previous;
  assert.equal(admittedWork({...sample, i, previous:legacy}).ok, true);
});
test("독립 실행의 앱 요청·수집·수동·사건·예약에서 목적별 원본을 하나만 고른다", () => {
  for (const [trigger, appId, purpose] of [["app_call","reports","app"], ["app_call","distill","collect"], ["manual",null,"manual"], ["event",null,"event"], ["schedule",null,"schedule"]] as const) {
    const requester = { ...sample.i.requester, trigger, appId };
    const r = admittedWork({ ...sample, identity: { kind: "agent", memberId: "m-liv" }, i: { ...sample.i, requester, mode: "autonomous", dutyId: "daily" } });
    assert.ok(r.ok && r.plan.dutyId === "daily" && r.plan.settings.values.purpose === purpose);
    assert.equal(admittedWork({ ...sample, i: { ...sample.i, mode: "autonomous", requester } }).ok, false);
  }
});

test("업무와 호출의 적용값 출처를 지키고 금지한 도구는 되살리지 않는다", () => {
  const capped = admittedWork({...sample,overrides:{workspace:{timeoutSec:300}}});
  assert.ok(capped.ok);
  assert.equal(capped.plan.settings.sources.timeoutSec,"workspace");
  assert.equal(capped.plan.settings.values.timeoutSec,300);
  const shorter = admittedWork({...sample,overrides:{workspace:{timeoutSec:600}}});
  assert.ok(shorter.ok);
  assert.equal(shorter.plan.settings.sources.timeoutSec,"agent");
  assert.equal(shorter.plan.settings.values.timeoutSec,300);
  const duty = {purpose:"manual",readOnly:true,tools:["read","blocked"],apps:["a","b"],goals:["분류"]};
  const base = {...sample,overrides:{duty}};
  const r = admittedWork(base);
  assert.ok(r.ok);
  assert.equal(r.plan.settings.values.purpose,"manual");
  assert.equal(r.plan.settings.sources.purpose,"duty");
  assert.equal(r.plan.settings.sources.readOnly,"duty");
  assert.deepEqual(r.plan.settings.values.tools,sample.tools);
  const t = admittedWork({...base,overrides:{duty,trigger:{purpose:"event",apps:["a"],tools:["read"]}}});
  assert.ok(t.ok);
  assert.equal(t.plan.settings.values.purpose,"event");
  assert.equal(t.plan.settings.sources.purpose,"trigger");
  assert.deepEqual(t.plan.settings.values.apps,["a"]);
  assert.deepEqual(t.plan.settings.values.tools,sample.tools);
  assert.equal(admittedWork({...base,overrides:{duty,trigger:{apps:["c"]}}}).ok,false);
});
