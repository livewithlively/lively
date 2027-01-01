import assert from "node:assert/strict";
import test from "node:test";
import { agentFolder, appFolderCwd } from "../agent-jobs/plan.js";
import type { AgentJobDeps } from "../agent-jobs/service.js";
import type { NewAgentJob } from "../agent-jobs/store.js";
import { DEFAULT_AGENT_JOB_POLICY } from "../org/policies/agent-job-policy.js";
import { PLAIN_SETUP, type RunSetup } from "./contract.js";
import { SegmentStartError, type SegmentStart } from "./executor.js";
import { jobExecutor } from "./job-executor.js";
import { NODE_WAIT_ATTEMPTS } from "./plan.js";
import { agentItself } from "./work.js";

function input(setup?: Partial<RunSetup>): SegmentStart {
  const audience = { scope:"group" as const, placeKey:"lively:work:editor",memberId:null,hasExternal:false };
  return {
    key:"s7",runId:"r9",conversationId:"c3",prompt:"소식을 확인한다",title:null,mode:"autonomous",audience,
    account:{ kind:"member",memberId:"editor-account",provider:"anthropic" },
    requester:{ trigger:"schedule",actor:agentItself("editor"),createdBy:null,appId:null },
    policy:{
      agent:{ key:"editor",name:"편집",memberId:"editor-member",sponsor:"sponsor" },
      identity:{ kind:"agent",memberId:"editor-member" }, version:"first", output:audience,
      instructions:"검토 후 답한다",assets:[],tools:["knowledge_get"],
      ...(setup ? { setup:{ ...PLAIN_SETUP,...setup } } : {}),
    },
    resumeRef:null,at:null,timeoutMin:5,
  };
}

// 계정·노드와 저장소 응답만 바꾼다. 예약한 실행 함수를 호출하지 않으므로 실제 컨테이너는 뜨지 않는다.
function world() {
  const f = {
    available:true,lease:"ready" as "ready"|"pending"|"none",leases:[] as string[],
    inserted:[] as NewAgentJob[], scheduled:0,full:false, conflict:false, jobs:[] as number[],
    segments:[] as number[], stops:[] as [number,string][],
    at:null as number|null, concurrent:null as number|null, blocked:new Map<string,{ why:string;transient:boolean;long?:boolean }>(),
    checked:[] as string[], transcript:"prior", steps:[] as string[]|null,
    row:null as Record<string,unknown>|null,
  };
  const deps = {
    available:async()=>f.available, policy:async()=>DEFAULT_AGENT_JOB_POLICY,agentFolders:true,
    store:{
      insertAgentJob:async(job:NewAgentJob)=>{
        f.inserted.push(job);
        if (f.full) return {full:{queued:20,running:5}};
        if (f.conflict) { f.at=f.concurrent; throw Object.assign(new Error("이미 접수됨"),{code:"23505"}); }
        return {row:{id:42}};
      },
      getAgentJob:async(id:number)=>{ f.jobs.push(id); return f.row; },
      requestCancelAgentJob:async(id:number,why:string)=>{ f.stops.push([id,why]); return null; },
      agentJobTranscriptConv:async()=>f.transcript,
      agentJobSteps:async()=>f.steps,
    },
    later:()=>{ f.scheduled++; },
  } as unknown as AgentJobDeps;
  const executor = jobExecutor({
    jobs:async()=>deps, appId:"agent-record",
    jobOfSegment:async id=>{ f.segments.push(id); assert.equal(id,7); return f.at; },
    nodeSeat:async(node,sponsor)=>{ assert.equal(sponsor,"sponsor"); return node+"-guest"; },
    nodeCheck:async(node,options)=>{ assert.equal(options.sponsor,"sponsor"); f.checked.push(node); return f.blocked.get(node)??null; },
    leaseState:async(id,provider)=>{ f.leases.push(id+":"+provider); return f.lease; },
  });
  return { f,executor,deps };
}
const refused = (code:string,retry=false,attempts:number|null=null) => (e:unknown) =>
  e instanceof SegmentStartError && e.code===code && e.retry===retry && e.attempts===attempts;

test("설치형에서 도커에 닿지 않으면 연결한 컴퓨터가 명시된 실행만 보낸다",async()=>{
  const { f,executor,deps }=world();
  Object.assign(deps,{autoDocker:true});
  f.available=false;
  await assert.rejects(executor.start(input()),refused("executor_off"));
  await assert.rejects(executor.start(input({builtin:false,node:"mini"})),refused("executor_off"));
  await assert.rejects(executor.start(input({builtin:true,node:null})),refused("executor_off"));
  await executor.start(input({builtin:true,node:"mini"}));
  assert.deepEqual(f.inserted.map(j=>j.nodeId),["mini-guest"]);
  assert.deepEqual(f.checked,["mini-guest"]);
  f.available=true;
  await executor.start(input());
  assert.deepEqual(f.inserted.map(j=>j.nodeId),["mini-guest",null]);
});

test("같은 구간은 기존 작업을 쓰고 경합으로 접수가 겹치면 승자의 번호를 확인한다",async()=>{
  const { f,executor }=world();
  f.at=12;
  f.available=false;
  assert.deepEqual(await executor.start(input()),{ref:"12"});
  f.at=null;
  await assert.rejects(executor.start(input()),refused("executor_off"));
  assert.deepEqual(f.leases,[]);
  f.available=true;
  f.full=true;
  await assert.rejects(executor.start(input()),refused("start_failed",true));
  f.full=false;
  f.conflict=true;
  await assert.rejects(executor.start(input()),{code:"23505"});
  f.concurrent=99;
  assert.deepEqual(await executor.start(input()),{ref:"99"});
  assert.equal(f.scheduled,0);
});

test("계정 확인이 끝난 뒤에도 잘못된 설정은 실행하지 않으며 로그인 상태에 따라 재시도를 구별한다",async()=>{
  const { f,executor }=world();
  f.lease="pending";
  await assert.rejects(executor.start(input()),refused("login_required",true));
  f.lease="none";
  await assert.rejects(executor.start(input()),refused("login_required"));
  f.lease="ready";
  for (const change of [{model:"claude ?"}, {effort:"unknown"}]) {
    await assert.rejects(executor.start(input(change)),refused("start_failed"));
  }
  const request=input({builtin:true,model:"gpt-6.2-sol"});
  request.account={kind:"member",provider:"openai",memberId:"editor-account"};
  await assert.rejects(executor.start({...request,resumeRef:"5"}),refused("executor_off"));
  await assert.rejects(executor.start({...request,policy:{ ...request.policy,setup:PLAIN_SETUP }}),refused("executor_off"));
  assert.equal(f.inserted.length,0);
  assert.equal(f.scheduled,0);
  await executor.start(request);
  assert.equal(f.inserted[0].harness,"codex");
  assert.equal(f.leases.at(-1),"editor-account:openai");
});

test("개인용 리브는 연결한 본인 구독 하나로만 새 작업을 열고 도구를 주지 않는다", async () => {
  for (const provider of ["anthropic", "openai"] as const) {
    const { f, executor } = world(), s = input({ builtin: false, home: "fresh" });
    s.account = { kind: "member", provider, memberId: "author" };
    s.requester = { ...s.requester, trigger: "event", createdBy: "author", personalLiv: { member: "author", provider, channel: "C1" } };
    s.policy.tools = [];
    for (const change of [
      { account: { ...s.account, memberId: "other" } }, { resumeRef: "4" },
      { policy: { ...s.policy, tools: ["knowledge_get"] } },
      { policy: { ...s.policy, setup: { ...PLAIN_SETUP, builtin: true } } },
    ]) await assert.rejects(executor.start({ ...s, ...change }), refused("executor_off"));
    assert.equal(f.inserted.length, 0);
    await executor.start(s);
    const job = f.inserted[0];
    assert.equal(job.harness, provider === "anthropic" ? "claude" : "codex");
    assert.equal(job.bare, true);
    assert.equal(job.mcpOnly, true);
    assert.equal(job.homeless, true);
    assert.deepEqual(job.toolAllowlist, []);
    assert.equal(job.accountMember, "author");
  }
});
test("메모리 제한이 있는 업무는 옮긴 컴퓨터에서도 상한을 보장할 수 없으면 접수하지 않는다",async()=>{
  const {f,executor}=world(),request=input({builtin:true,memoryMb:512});
  await assert.rejects(executor.start({...request,at:{node:"moved",attempt:"move-2"}}),refused("executor_off"));
  assert.equal(f.inserted.length,0);
  await executor.start(request);
  assert.equal(f.inserted.length,1);
});

test("일정은 잠든 컴퓨터를 더 기다리고 직접 요청은 오래 꺼진 컴퓨터에서 바로 멈춘다",async()=>{
  const { f,executor }=world();
  const request=input({builtin:true,node:"local"});
  f.blocked.set("local-guest",{why:"잠드는 중",transient:true,long:true});
  await assert.rejects(executor.start(request),refused("executor_off",true,NODE_WAIT_ATTEMPTS));
  const manual={...request,requester:{...request.requester,trigger:"manual" as const}};
  await assert.rejects(executor.start(manual),refused("executor_off"));
  f.blocked.set("local-guest",{why:"다시 켜는 중",transient:true});
  await assert.rejects(executor.start(manual),refused("executor_off",true));
  f.blocked.set("local-guest",{why:"배정 철회",transient:false});
  await assert.rejects(executor.start(request),refused("executor_off",false,NODE_WAIT_ATTEMPTS));
  assert.deepEqual(f.inserted,[]);
});

test("이동 직후의 실행과 다음 실행은 대체할 수 있는 자리가 다르며 대화 별 폴더를 유지한다",async()=>{
  const { f,executor }=world();
  const request=input({builtin:true,home:"conversation",node:"local",model:"claude-opus-5-5",effort:"high"});
  f.blocked.set("moved",{why:"꺼짐",transient:false});
  await assert.rejects(executor.start({...request,at:{node:"moved",attempt:"move-1"}}),refused("executor_off",false,NODE_WAIT_ATTEMPTS));
  assert.deepEqual(f.checked,["moved"]);
  f.row={id:2,conversation_id:"prior"};
  const result=await executor.start({...request,at:{node:"moved"},resumeRef:"2",title:"확인"});
  assert.deepEqual(result,{ref:"42"});
  assert.deepEqual(f.checked,["moved","moved","local-guest"]);
  const job=f.inserted[0];
  assert.equal(job.nodeId,"local-guest");
  assert.equal(job.cwd,agentFolder("editor","c3"));
  assert.equal(job.requester,"lively:agent:editor");
  assert.equal(job.label,"확인");
  assert.equal(job.effort,"high");
  assert.equal(job.resumeConversation,"prior");
  assert.equal(job.resumeJobId,2);
  assert.equal(job.timeoutSec,300);
  assert.deepEqual(job.toolAllowlist,request.policy.tools);
  assert.equal(job.mcpOnly,false);
  assert.equal(job.runSegment,7);
  assert.equal(f.scheduled,1);
});

test("웍스 계정·도구 전용 실행에는 개인 계정과 노드가 붙지 않고 공용 시트는 담당 폴더에서 실행한다",async()=>{
  const { f,executor }=world();
  const request=input();
  await executor.start({...request,at:{node:"other"},account:{kind:"workspace_key",provider:"anthropic"}});
  assert.deepEqual(f.leases,[]);
  const first=f.inserted[0];
  assert.equal(first.accountKind,"api_key");
  assert.equal(first.accountMember,null);
  assert.equal(first.nodeId,null);
  assert.equal(first.cwd,appFolderCwd("agent-record"));
  assert.equal(first.mcpOnly,true);
  assert.deepEqual(f.checked,[]);
  await executor.start({...input({builtin:true,home:"own"}),account:{kind:"service_seat",provider:"anthropic",memberId:"shared"}});
  assert.equal(f.inserted[1].sharedSeat,true);
  assert.equal(f.inserted[1].cwd,agentFolder("editor"));
  assert.equal(f.inserted[1].accountMember,"shared");
});

test("이어갈 기록 일치와 사라짐, 진행, 완료, 도구 사용 후 실패를 구분한다",async()=>{
  const { f,executor }=world();
  assert.equal(await executor.resumable("2"),false);
  assert.deepEqual(await executor.look("2"),{state:"gone"});
  f.row={id:2,status:"running",conversation_id:"prior"};
  assert.equal(await executor.resumable("2"),true);
  f.transcript="other";
  assert.equal(await executor.resumable("2"),false);
  assert.deepEqual(await executor.look("2"),{state:"running"});
  Object.assign(f.row,{status:"done",result:{text:"완료",answers:["하나","둘"]}});
  assert.deepEqual(await executor.look("2"),{state:"ended",outcome:{status:"done",text:"완료",answers:["하나","둘"]}});
  Object.assign(f.row,{status:"failed",error:"AI 연결 필요",account_kind:"subscription",account_member:"editor-account"});
  for (const steps of [[],["tool"],null]) {
    f.steps=steps;
    const result=await executor.look("2");
    assert.ok(result.state==="ended" && result.outcome.status==="failed" && result.outcome.seat);
    assert.equal(result.outcome.touched,steps===null||steps.length>0);
  }
});

test("취소는 유효한 작업에, 포기는 구간에 연결된 작업에만 보낸다",async()=>{
  const { f,executor }=world();
  await executor.cancel("invalid","유효하지 않은 번호");
  await executor.abandon("s7");
  assert.deepEqual(f.segments,[7]);
  assert.deepEqual(f.stops,[]);
  await executor.cancel("42","요청을 거둡니다");
  f.at=56;
  await executor.abandon("s7");
  assert.deepEqual(f.segments,[7,7]);
  assert.deepEqual(f.stops,[[42,"요청을 거둡니다"],[56,"시작하지 못해 거뒀어요."]]);
  assert.deepEqual(f.jobs,[42,56]);
});
