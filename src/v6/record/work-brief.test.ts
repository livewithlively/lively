import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { PLAIN_SETUP, type Requester, type WorkBriefInput } from "../../agent-runtime/contract.js";
import { agentItself, personHere } from "../../agent-runtime/work.js";
import { itemsPool } from "../../db/client.js";
import type { Routine } from "./agent-spec.js";
import { scheduleRevision, workBrief, workTaken } from "./work-brief.js";

const key = "editor";
const routine: Routine = { key:"digest", title:"소식 정리", task_md:"  소식을 읽는다.  ", cron:"0 9 * * *", enabled:true };
const manual: WorkBriefInput = { agentKey:key, routine:null, trigger:"manual", wokenBy:"manager" };
const requester: Requester = { trigger:"schedule", actor:agentItself(key), createdBy:"manager", appId:null };
const request = { requester, eventId:"routine:1",
  audience:{ scope:"group" as const, placeKey:"lively:work:editor", memberId:null, hasExternal:false } };
const schedule: WorkBriefInput = { ...manual, wokenBy:null, trigger:"schedule", routine:routine.key, request };

function stub(t: TestContext) {
  const f = {
    agent:{ key, id:42, name:"편집", stage:"working", sponsor_member:"manager",
      routines:[{ ...routine }] as Routine[] | null, requesters:[{kind:"team",id:"7"}], run_setup:{ model:"claude-opus-5-5", node:"home" } },
    enabled:true, missing:false, votes:[] as Array<{id:string;author:string;author_member:string;body_md:string;created_at:Date}>,
    delivered:[] as unknown[][], teams:[] as string[], feedbackReads:0, feedbackError:"",
    cron:null as { version:string; author:string }|null, claims:[] as unknown[][],
  };
  const rows = (...rows: unknown[]) => ({ rows,rowCount:rows.length });
  const unexpected: string[] = [];
  t.mock.method(itemsPool,"query",async (raw: string, args:unknown[]=[]) => {
    const sql=raw.trim().replace(/\s+/g," ");
    if (sql.includes("FROM org_runtime_config")) return rows({agent_record:f.enabled,agent_job_policy:{}});
    if (sql.includes("FROM agent WHERE")) return f.missing ? rows() : rows(f.agent);
    if (sql.includes("FROM org_cron ")) {
      f.claims.push(args);
      return f.cron ? rows(f.cron) : rows();
    }
    if (sql.includes("FROM agent_feedback ")) {
      f.feedbackReads++;
      if (f.feedbackError) throw Object.assign(new Error("의견을 읽을 수 없습니다"),{code:f.feedbackError});
      return rows(...f.votes);
    }
    if (sql.includes("FROM team_member ")) {
      f.teams.push(String(args[0]));
      return args[0]==="reader" ? rows({ id:"7" }) : rows();
    }
    if (sql.startsWith("UPDATE agent_feedback") && sql.includes("delivered_run IS NULL")) {
      f.delivered.push(args);
      return rows({});
    }
    unexpected.push(sql);
    throw new Error("예상하지 않은 조회");
  });
  t.after(()=>assert.deepEqual(unexpected,[]));
  return f;
}

test("미설치·담당 없음·정지·은퇴는 업무와 의견을 읽기 전에 거절한다",async t=>{
  const f=stub(t);
  const denied = async (input:WorkBriefInput, code:string) => {
    const r=await workBrief(input);
    assert.ok(!r.ok);
    assert.equal(r.code,code);
    return r.message;
  };
  f.enabled=false;
  await denied(manual,"off");
  f.enabled=true;
  f.missing=true;
  await denied(manual,"policy_denied");
  f.missing=false;
  f.agent.stage="paused";
  assert.match(await denied(manual,"policy_denied"),/멈춰/);
  f.agent.stage="retired";
  assert.match(await denied(manual,"policy_denied"),/물러나/);
  f.agent.stage="learning";
  const missing={ ...manual,routine:"missing" };
  assert.match(await denied(missing,"bad_input"),/digest/);
  f.agent.routines=null;
  assert.match(await denied(missing,"bad_input"),/없음/);
  f.agent.routines=[{ ...routine,enabled:false }];
  await denied(schedule,"policy_denied");
  f.agent.routines=[{ ...routine,execution:{model:"gpt-6.2-sol",readOnly:true} }];
  await denied({ ...manual,routine:"digest" },"policy_denied");
  assert.equal(f.feedbackReads,0);
});

test("사람이 정한 한 번의 부탁과 단순 깨우기, 중지한 일정의 수동 점검을 구분한다", async t=>{
  const f=stub(t);
  f.agent.routines=[{ ...routine,enabled:false,timeout_min:12,execution:{feedback:false} }];
  const run=await workBrief({ ...manual,routine:"digest" });
  assert.ok(run.ok);
  assert.deepEqual(run.brief,{title:"소식 정리",text:"소식을 읽는다.",feedbackIds:[],timeoutMin:12});
  assert.equal(f.feedbackReads,0);
  const wake=await workBrief(manual), words=await workBrief({...manual,asked:true});
  assert.ok(wake.ok && words.ok);
  assert.equal(wake.brief.title,"지금 깨움");
  assert.equal(words.brief.title,"요청");
  assert.match(words.brief.text,/부탁/);
  assert.notEqual(wake.brief.text,words.brief.text);
  for (const trigger of ["app_call","event","schedule"] as const) {
    const result=await workBrief({ ...manual,trigger,asked:true });
    assert.ok(result.ok && result.brief.text.length && result.brief.text!==words.brief.text);
  }
});

test("현재도 부탁할 수 있는 작성자의 의견만 인용하고 실제로 실린 번호만 접수 시 표시한다",async t=>{
  const f=stub(t);
  const vote=(id:string,author:string,body_md:string)=>({ id,author,author_member:author,body_md,created_at:new Date("2026-12-29T16:20:00Z") });
  f.votes=[vote("1","former","공개 금지"),vote("2","reader","소식\n분류"),vote("3","reader","검토"),vote("4","manager","짧게")];
  const r=await workBrief({ ...manual,routine:"digest" });
  assert.ok(r.ok);
  assert.deepEqual(r.brief.feedbackIds,[2,3,4]);
  assert.deepEqual(f.teams,["former","reader","manager"]);
  assert.doesNotMatch(r.brief.text,/공개 금지/);
  assert.match(r.brief.text,/2026-12-30/);
  assert.match(r.brief.text,/> 소식\n  > 분류/);
  assert.match(r.brief.text,/\[책임자\] manager/);
  await workTaken("other",r.brief);
  await workTaken("r2",{ ...r.brief,feedbackIds:[] });
  assert.deepEqual(f.delivered,[]);
  await workTaken("r9",r.brief);
  assert.deepEqual(f.delivered,[[[2,3,4],9]]);
  f.feedbackError="42P01";
  const old=await workBrief(manual);
  assert.ok(old.ok && !old.brief.feedbackIds.length);
  f.feedbackError="08006";
  await assert.rejects(workBrief(manual),/의견/);
});

test("예약의 부탁자와 작성자를 대조하고 접수 때만 점유 인자를 넘긴다",async t=>{
  const f=stub(t);
  const claim={ cron:routine.cron, token:"first", version:2 };
  const input={ ...schedule,request:{ ...request,scheduleClaim:claim } };
  const absent=await workBrief(input);
  assert.ok(!absent.ok && absent.code==="not_allowed");
  f.cron={author:"manager",version:"2"};
  const original=await workBrief(input);
  assert.ok(original.ok && original.dutyRevision);
  assert.deepEqual(original.target,{model:"claude-opus-5-5",node:"home",builtin:true});
  assert.deepEqual(f.claims.at(-1)?.slice(1),[routine.cron,key,"digest",2,"first"]);
  const resume=await workBrief(schedule);
  assert.ok(resume.ok && resume.dutyRevision===original.dutyRevision);
  assert.deepEqual(f.claims.at(-1)?.slice(-2),[null,null]);
  f.cron.version="3";
  const changed=await workBrief(schedule);
  assert.ok(changed.ok && original.dutyRevision!==changed.dutyRevision);
  f.cron.author="agent:editor";
  const replaced=await workBrief(schedule);
  assert.ok(!replaced.ok && replaced.code==="not_allowed");
  const own=await workBrief({...schedule,request:{...request,requester:{...requester,createdBy:null}}});
  assert.ok(own.ok && own.dutyRevision);
  const count=f.claims.length;
  for (const invalid of [
    { ...request,eventId:"" },
    { ...request,scheduleClaim:{ ...claim,cron:"0 8 * * *" } },
    { ...request,requester:{ ...requester,asker:"reader" } },
    { ...request,requester:{ ...requester,actor:personHere("manager") } },
    { ...request,requester:{ ...requester,trigger:"event" as const } },
  ]) assert.equal(await scheduleRevision(f.agent,routine,invalid,PLAIN_SETUP,async()=>true),null);
  assert.equal(f.claims.length,count);
});

test("관리자 깨우기는 현재 관리자일 때만 허용하고 예약 작성자를 섞지 않는다",async t=>{
  const f=stub(t);
  const wake={...request,eventId:"wake:7",requester:{ ...requester,createdBy:null,asker:"manager" }};
  const input={ ...schedule,routine:null,request:wake };
  const ok=await workBrief(input,async id=>id==="manager");
  assert.ok(ok.ok && ok.dutyRevision);
  for (const requester of [wake.requester,{...wake.requester,asker:null},{...wake.requester,createdBy:"reader"}]) {
    const result=await workBrief({ ...input,request:{ ...wake,requester } },async()=>requester!==wake.requester);
    assert.ok(!result.ok && result.code==="not_allowed");
  }
  assert.deepEqual(f.claims,[]);
});
