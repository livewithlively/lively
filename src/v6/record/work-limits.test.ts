import test from "node:test";
import assert from "node:assert/strict";
import { PLAIN_SETUP } from "../../agent-runtime/contract.js";
import { applyWorkSettings } from "../../agent-runtime/work-settings.js";
import { effectiveAgentJobPolicy, invalidateAgentJobPolicyCache, resolveAgentJobPolicy } from "../../org/policies/agent-job-policy.js";
import { limitedWorkSettings,previewSettings } from "./work-limits.js";
import type {Q} from "./service.js";

test("실행기에 지정한 메모리 상한은 하위 설정으로 넓히지 못하며 시간 예산은 호출별 제한도 적용한다",async t=>{
  invalidateAgentJobPolicyCache();
  t.after(invalidateAgentJobPolicyCache);
  await effectiveAgentJobPolicy(async()=>resolveAgentJobPolicy({memory_max_mb:2048,max_timeout_min:37,default_timeout_min:10}));
  const work=applyWorkSettings(PLAIN_SETUP,"daily",{resources:{memoryMb:1024}},25,{timeoutSec:960,resources:{memoryMb:512}});
  const {effective:{values,sources},setup}=await limitedWorkSettings(work);
  assert.equal(setup.memoryMb,512);
  assert.deepEqual(values.resources,{memoryMb:512});
  assert.equal(sources.resources,"trigger");
  assert.equal((values.budget as Record<string,number>).timeoutSec,960);
  assert.equal(sources.budget,"trigger");
  await assert.rejects(limitedWorkSettings(applyWorkSettings(PLAIN_SETUP,"daily",{resources:{memoryMb:4096}})),/resources/);
});

test("실행기의 한도와 사건 대기 한도는 별도로 적용하며 설정 목록과 실행 판이 같다",async t=>{
  invalidateAgentJobPolicyCache();
  t.after(invalidateAgentJobPolicyCache);
  const policy=resolveAgentJobPolicy({max_running:4,queue_wait_min:17,transcript_keep_days:13,
    memory_max_mb:2048,max_timeout_min:37,default_timeout_min:10});
  await effectiveAgentJobPolicy(async()=>policy);
  const work=applyWorkSettings(PLAIN_SETUP,"daily",{readOnly:true},20);
  const {effective:{values,sources},setup}=await limitedWorkSettings(work);
  assert.equal(values.concurrency,4);
  assert.equal(values.retention,13);
  assert.equal(values.queueTimeoutSec,1020);
  assert.deepEqual(values.resources,{memoryMb:2048});
  assert.equal((values.budget as Record<string,number>).timeoutSec,1200);
  assert.equal(sources.budget,"duty");
  assert.equal(sources.concurrency,"workspace");
  assert.equal(sources.timeoutSec,"duty");
  assert.equal(setup.timeoutMin,20);
  const view=await previewSettings({} as Q,work);
  assert.deepEqual(view.effective?.values,values);
  const signal={...work,layers:{...work.layers,trigger:{queueTimeoutSec:60}}};
  const next=await limitedWorkSettings(signal);
  assert.equal(next.effective.values.queueTimeoutSec,60);
  assert.equal(next.effective.sources.queueTimeoutSec,"trigger");
  assert.equal((next.effective.values.budget as Record<string,number>).queueTimeoutSec,1020);
  assert.deepEqual(work.layers.agent,{});
});
