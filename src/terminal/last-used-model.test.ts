import assert from "node:assert/strict";
import test from "node:test";
import { rememberUsedModel, usedModelFlags, type LastUsedModels } from "./last-used-model.js";

test("성공한 사람 세션의 생성값과 전환값을 회원·하네스별로 기억한다", async () => {
  const members: Record<string, LastUsedModels> = {};
  const save = async (member: string, h: "claude" | "codex", flags: NonNullable<LastUsedModels["codex"]>) => {
    (members[member] ||= {})[h] = flags;
  };
  const session = { owner: "alice", kind: "human", harness: "codex", flags: { "--model": "gpt-6.2-sol", "--effort": "ultra" } };
  await rememberUsedModel("alice", session, save);
  await rememberUsedModel("alice", { ...session, harness: "claude", flags: { "--model": "sonnet", "--effort": "high" } }, save);
  assert.deepEqual(members.alice, { codex: session.flags, claude: { "--model": "sonnet", "--effort": "high" } });
  await rememberUsedModel("alice", { ...session, flags: { "--model": "gpt-6-luna", "--effort": "low" } }, save);
  await rememberUsedModel("bob", { ...session, owner: "bob" }, save);
  assert.equal(members.alice.codex?.["--model"], "gpt-6-luna");
  assert.equal(members.alice.claude?.["--model"], "sonnet");
  assert.equal(members.bob.codex?.["--model"], "gpt-6.2-sol");
});

for (const kind of ["task", "managed", "app", "login", "collect", null, undefined, "unknown"]) {
  test(`${kind} 세션은 개인 기본값을 쓰지 않는다(리브·위탁·자동화 포함)`, async () => {
    let calls = 0;
    await rememberUsedModel("alice", { owner: "alice", kind, harness: "codex", flags: { "--model": "gpt-6-sol" } }, async () => { calls++; });
    assert.equal(calls, 0);
  });
}
test("남의 세션·셸·빈 회원은 개인 기본값을 쓰지 않는다", async () => {
  let calls = 0;
  for (const [actor, owner, harness] of [["alice", "bob", "codex"], ["alice", "alice", "shell"], ["", "", "claude"]]) {
    await rememberUsedModel(actor, { owner, kind: "human", harness, flags: {} }, async () => { calls++; });
  }
  assert.equal(calls, 0);
});
test("명시한 빈 값도 직전 기억을 지운다(하네스 자체 설정 사용)", async () => {
  let got: unknown;
  await rememberUsedModel("alice", { owner: "alice", kind: "human", harness: "claude", flags: {} }, async (_m, _h, flags) => { got = flags; });
  assert.deepEqual(got, { "--model": "", "--effort": "" });
});
test("모델 슬러그 경계값과 깨진 값", () => {
  assert.equal(usedModelFlags({ "--model": "a".repeat(64) })?.["--model"].length, 64);
  for (const bad of ["a".repeat(65), "a;echo", 1, {}, []]) assert.equal(usedModelFlags({ "--model": bad }), null);
});
test("기억 저장 실패가 이미 성공한 실행을 실패로 바꾸지 않는다", async () => {
  await assert.doesNotReject(rememberUsedModel("alice", { owner: "alice", kind: "human", harness: "codex", flags: {} }, async () => { throw new Error("storage offline"); }));
});
