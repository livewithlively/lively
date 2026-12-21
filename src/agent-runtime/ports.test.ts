// 꽂는 자리(#6647) — 꽂기 전에는 닫혀 있고, 꽂은 것만 쓴다.
//  이게 틀리면: 신원 · 승인 모듈이 안 붙은 배포에서 에이전트가 판정 없이 돈다.
//
//  사양 엣지 표
//   P1 정책을 꽂기 전 — 실행 · 도구 · 승인이 모두 막히고 토큰은 구워지지 않는다. 닫기는 조용하다
//   P2 정책을 꽂으면 그것을 쓴다
//   P3 메신저 — 모르는 종류는 null · 다시 꽂으면 바뀐다
//   P4 공개 기능 — 앱과 이름이 둘 다 맞아야 찾는다 · 같은 것을 두 번 꽂으면 던진다
//   P5 워크스페이스 id — 문맥이 없으면 고정값 · 있으면 그 워크스페이스
import assert from "node:assert/strict";
import { SINGLE_TENANT_ID } from "../db/tenant-column.js";
import { withTenant } from "../org/tenant-context.js";
import type { AppFunction, PolicyInput } from "./contract.js";
import { FixedPolicy, MemoryMessenger, T1, U1, W1, W2 } from "./examples.js";
import { appFunction, appFunctions, currentWorkspaceId, messengerFor, policyPort, registerAppFunction, registerMessenger, registerPolicy, resetPortsForTest } from "./ports.js";

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
  resetPortsForTest();
  try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
const input: PolicyInput = {
  workspaceId: W1, conversationId: "c1", runId: "r1", agentKey: null, audience: T1, mode: "shared",
  requester: { actor: U1, trigger: "message", createdBy: null, appId: null },
};

await t("P1 정책을 꽂기 전에는 전부 막는다", async () => {
  const p = policyPort();
  const r = await p.resolvePolicy(input);
  assert.deepEqual([r.ok, r.ok ? "" : r.code], [false, "policy_unavailable"]);
  assert.equal((await p.authorize({ runId: "r1", actorRef: U1, capability: "knowledge_get", resource: "k", audience: T1 })).effect, "deny");
  assert.equal((await p.decide("p1", U1, "once")).status, "not_allowed");
  await assert.rejects(() => p.mintRunToken({ runId: "r1", ttlSec: 60 }));
  await p.closeRun("r1", "끝");
});

await t("P2 꽂은 정책을 쓴다", async () => {
  const mine = new FixedPolicy();
  registerPolicy(mine);
  assert.equal((await policyPort().resolvePolicy(input)).ok, true);
  assert.equal(mine.seen.length, 1);
});

await t("P3 메신저는 종류로 찾고, 다시 꽂으면 바뀐다", () => {
  assert.equal(messengerFor("slack"), null);
  const a = new MemoryMessenger(), b = new MemoryMessenger();
  registerMessenger(a);
  assert.equal(messengerFor("slack"), a);
  registerMessenger(b);
  assert.equal(messengerFor("slack"), b);
  assert.equal(messengerFor("teams"), null);
});

await t("P4 공개 기능은 앱과 이름이 둘 다 맞아야 하고, 겹치면 던진다", () => {
  const f = (appId: string, capability: string): AppFunction => ({ appId, capability, title: "보내기", input: {}, sideEffect: true, handle: async () => ({ output: null }) });
  registerAppFunction(f("message", "send"));
  assert.equal(appFunction("message", "send")?.title, "보내기");
  assert.equal(appFunction("message", "delete"), null);
  assert.equal(appFunction("crm", "send"), null);
  assert.throws(() => registerAppFunction(f("message", "send")), /이미/);
  registerAppFunction(f("crm", "send"));
  assert.equal(appFunctions().length, 2);
});

await t("P5 워크스페이스 id 는 문맥에서 오고, 없으면 고정값이다", () => {
  assert.equal(currentWorkspaceId(), SINGLE_TENANT_ID);
  assert.equal(withTenant({ id: W1, slug: "w1" }, () => currentWorkspaceId()), W1);
  assert.equal(withTenant({ id: W1, slug: "w1" }, () => withTenant({ id: W2, slug: "w2" }, () => currentWorkspaceId())), W2);
});

console.log(`\n${pass} passed`);
