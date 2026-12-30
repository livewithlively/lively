import test from "node:test";
import assert from "node:assert/strict";
import { initialAgentKey, checkAgentSession, withInitialAgent } from "./initial-agent.js";
import type { CreateInput } from "./catalog.js";
const input: CreateInput = {
  agentKey: "writing", harness: "codex", flags: {}, kind: "human", autoApprove: false, label: "", rootKey: "", subpath: "",
  preissued: { id: "box-demo-abcd1234", hookToken: "mock", mcpToken: "mock" },
};
const user = { userId: "me", email: "", projects: [], scopes: [] };

test("생략은 허용한다. 명시한 빈 값과 40자를 넘긴 담당은 거절한다", () => {
  assert.equal(initialAgentKey(undefined), undefined);
  assert.equal(initialAgentKey(null), undefined);
  for (const raw of ["", "   ", "a".repeat(41), [], 42, "x\ny"]) assert.throws(() => initialAgentKey(raw), { status: 400 });
  assert.equal(initialAgentKey("x".repeat(40)), "x".repeat(40));
  assert.equal(initialAgentKey("  a-b  "), "a-b");
});

test("다른 권한이 있는 앱·기존 세션과 라이블리를 쓰지 않는 세션에는 새 담당을 붙이지 않는다", () => {
  checkAgentSession(user, input);
  for (const changed of [{ appId: "test" }, { incognito: true }, { loginFor: "test" }, { harness: "shell" }, { resume: "old" }, { reuseId: "old" }]) {
    assert.throws(() => checkAgentSession(user, { ...input, ...changed }), { status: 400 });
  }
  assert.throws(() => checkAgentSession({ ...user, appId: "test" }, input), { status: 403 });
});

function simulate() {
  const calls: string[] = [];
  const deps = {
    whyNot: async (k: string, member: string) => { calls.push(`check-${member}-${k}`); return null; },
    reserve: async (s: string, m: string, k: string) => { calls.push(`bind-${s}-${m}-${k}`); },
    release: async (s: string) => { calls.push("release-" + s); },
  };
  const launch = async () => { calls.push("start"); return { id: input.preissued!.id }; };
  const stop = async (id: string) => { calls.push("stop-" + id); };
  return { calls, deps, launch, stop };
}

for (const node of [null, "remote"]) test("첫 대화 전에 담당을 예약한다 " + (node ?? "central"), async () => {
  const { calls, deps, launch, stop } = simulate();
  await withInitialAgent(input, "me", node, launch, stop, deps);
  assert.deepEqual(calls, ["check-me-writing", "bind-box-demo-abcd1234-me-writing", "start"]);
});

test("미지정 요청은 추가 조회가 없고 권한 거절이나 신원 누락이면 시작하지 않는다", async () => {
  const { calls, deps, launch, stop } = simulate();
  await withInitialAgent({ ...input, agentKey: undefined }, "me", null, launch, stop, deps);
  await assert.rejects(withInitialAgent({ ...input, preissued: undefined }, "me", null, launch, stop, deps), { status: 503 });
  await assert.rejects(withInitialAgent(input, "me", null, launch, stop, { ...deps, whyNot: async () => "retired" }), { status: 403 });
  assert.deepEqual(calls, ["start"]);
});

test("노드 실패와 잘못된 응답은 시작 때 만든 연결만 되돌린다", async () => {
  const { calls, deps, stop } = simulate();
  await assert.rejects(withInitialAgent(input, "me", "node", async () => { throw new Error("offline"); }, stop, deps), /offline/);
  assert.equal(calls.at(-1), "release-box-demo-abcd1234");
  await assert.rejects(withInitialAgent(input, "me", "node", async () => ({ id: "old" }), stop, deps), { status: 409 });
  assert.deepEqual(calls.slice(-2), ["stop-old", "release-box-demo-abcd1234"]);
});
