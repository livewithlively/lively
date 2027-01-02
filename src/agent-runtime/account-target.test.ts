// 구간에서 계정을 빌리기 전에 정책이 정한 모델의 제공사와 배치 장소를 대조한다.
import assert from "node:assert/strict";
import test from "node:test";
import { providerOf } from "../ai-accounts/choose.js";
import { createAccounts, type AccountDeps } from "./account.js";
import type { AccountTarget, Requester } from "./contract.js";
import { SegmentStartError, type SegmentStart } from "./executor.js";
import { jobExecutor, type JobExecutorDeps } from "./job-executor.js";

test("도커가 없는 설치형도 컴퓨터에서 실행하는 업무는 계정을 고른다", async () => {
  const accounts = createAccounts({
    surface: async (remote: boolean) => remote,
    runsOn: async () => ({ provider:"anthropic", modelUnset:false, place:{owner:"owner",ownerIsAdmin:false} }),
    picker: { pick: async () => ({ use: { account: { kind:"login", id:"assigned", provider:"anthropic" }, why:"assigned" } }) },
  } as unknown as AccountDeps);
  const ask = { agentKey:"analyst", requester:null };
  assert.equal((await accounts.judge({ ...ask, builtin:true })).availability.available,true);
  assert.equal((await accounts.judge({ ...ask, builtin:false })).availability.available,false);
});

test("업무 모델과 컴퓨터가 에이전트의 기본값과 다르면 적용한 설정으로만 계정을 찾는다", async () => {
  const seen: unknown[] = [];
  const accounts = createAccounts({
    surface: async () => true,
    runsOn: async (_key: string, target?: AccountTarget) => {
      const { node, model } = target ?? { node: "mac", model: "gpt-6.2-sol" };
      return { provider: providerOf(model), modelUnset: !model, place: node ? { owner:"owner", ownerIsAdmin:false } : null };
    },
    picker: { pick: async (q: { provider: string; place: unknown }) => {
      seen.push([q.provider, q.place]);
      return { use: { account: { kind: "login", id: "assigned", provider: q.provider }, why: "assigned" } };
    } },
  } as unknown as AccountDeps);
  const input = { agentKey:"analyst", requester:null };
  await accounts.judge(input);
  const first = await accounts.judge({ ...input, target:{ model:"claude-opus-5-5", node:null, builtin:true } });
  await accounts.judge({ ...input, bound:first.account, target:{ model:null, node:"mac", builtin:false } });
  const refusal = await accounts.judge({ ...input, bound:first.account, target:{ model:"gpt-6.2-sol", node:"mac", builtin:true } });
  const old = await accounts.judge({ ...input, bound:{kind:"shared", provider:"anthropic"}, target:{model:"gpt-6.2-sol", node:null, builtin:true} });
  assert.equal(old.use, null);
  assert.deepEqual(seen, [["openai", { owner:"owner", ownerIsAdmin:false }], ["anthropic", null], ["anthropic", null]]);
  assert.equal(refusal.availability.available, false);
  assert.equal(refusal.use, null);
});

test("실행기에 잘못된 계정과 모델이 넘어와도 양쪽 모두 로그인 전에 거절한다", async () => {
  let leases = 0;
  const executor = jobExecutor({
    jobs: async () => ({ available:async () => true }),
    jobOfSegment: async () => null,
    leaseState: async () => { leases++; return "none"; },
  } as unknown as JobExecutorDeps);
  for (const [provider, model] of [["anthropic","gpt-6.2-sol"], ["openai","claude-opus-5-5"]]) {
    await assert.rejects(executor.start({
      key: "s1", account: { kind:"member", memberId:"owner", provider },
      policy: { setup: { builtin:true, model } },
    } as unknown as SegmentStart), e => e instanceof SegmentStartError && e.code === "start_failed" && !e.retry);
  }
  assert.equal(leases, 0);
});

test("개인용 리브의 질문과 새 대화 확인은 본인이 고른 구독으로만 실행한다", async () => {
  for (const trigger of ["manual", "event"] as const) for (const provider of ["openai","anthropic"] as const) {
    let owner = "ua", assigned = false;
    const accounts = createAccounts({
      surface: async (remote: boolean) => !remote,
      runsOn: async () => ({provider: provider === "openai" ? "anthropic" : "openai",modelUnset:false,place:null}),
      picker: { pick: async (q: {provider:string; asker:unknown; usable:(login:unknown)=>boolean}) => {
        assert.deepEqual(q.asker,{kind:"person",memberId:"ua"});
        assert.equal(q.provider,provider);
        assert.equal(q.usable({kind:"login",id:"ua",provider}),true);
        assert.equal(q.usable({kind:"login",id:"ub",provider}),false);
        assert.equal(q.usable({kind:"key",id:"ua",provider}),false);
        return {use:{account:{kind:"login",id:owner,provider},why:assigned?"assigned":"requester"}};
      } },
    } as unknown as AccountDeps);
    const requester = { trigger, personalLiv: {member:"ua",channel:"CONE",provider} } as Requester;
    const input = {agentKey:"liv",requester,builtin:false};
    assert.deepEqual((await accounts.judge(input)).use,{kind:"member",memberId:"ua",provider});
    owner = "ub";
    assert.equal((await accounts.judge(input)).use,null);
    owner = "ua"; assigned = true;
    assert.equal((await accounts.judge(input)).use,null);
  }
});
