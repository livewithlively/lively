// 자기 업무와 호출의 판단을 도구 등록부부터 시험한다.
// 실제 저장과 경합은 self-duty.pg-test, work-trigger.pg-test가 같은 도구로 확인한다.
import assert from "node:assert/strict";
import test from "node:test";
import { parseAppManifest } from "../../apps/manifest.js";
import { effectiveAgentJobPolicy, invalidateAgentJobPolicyCache, normalizeAgentJobPolicy } from "../../org/policies/agent-job-policy.js";
import { settingsRevision } from "../../agent-runtime/settings-report.js";
import { workSettings } from "./work-brief.js";
import { registerWrites } from "./tools-write.js";
import { checkAgentModels } from "./work-limits.js";
import { applyChange, humanMayApply, RecordError, OWN_SCHEDULE_REVIEWER, type Q, type Row, type RecordCtx, type ToolFn } from "./service.js";
import { dutyRevision, managedAgent, registerDutyTools, turnedOffByItself } from "./self-duty.js";
import { applyDutyTriggers, applyTriggerChange, checkDutyLimits, planDutyTriggers, publishedSource,
  registerTriggerTools, suspendTriggers } from "./self-trigger.js";

const agentKey = "writer", app = "news";
const job = { key:"digest", title:"새 소식", enabled:true, task_md:"미완료 항목을 점검한다", cron:"0 8 * * 1" };
const self: RecordCtx = { surface:"mcp", agent:{ key:agentKey, id:7 }, member:null, self_run:true, admin:false, now:"2026-12-21", after:[] };
const owner: RecordCtx = { ...self, surface:"web", agent:null, member:"sponsor", self_run:false, asker:"sponsor" };
const spec = { kind:"event", app, name:"post", duty:job.key, enabled:true, delay_seconds:90, match:{ tag:"work" } };
const request = { kind:"request", app, name:"brief", duty:job.key, enabled:true };
const appInstall = "1798345015.012345";
const row = { key:"new-post", archived:false, locked:false, spec, app_install:appInstall, revision:2 };
const denied = (code:string) => (err:unknown) => err instanceof RecordError && err.code === code;

function fixture() {
  const agent:Row = { id:7, key:agentKey, updated_at:self.now, sponsor_member:"sponsor", stage:"working",
    requesters:[{kind:"all"},{kind:"app",id:app}], routines:[{ ...job }] };
  const installed:Row = { id:app, visibility:"all", status:"active", version:"1.0.0", enabled:true,
    installation:appInstall, manifest:parseAppManifest({ id:app, title:"소식",version:"1.0.0",permissions:{tools:["app_signal"]},
      provides:{ events:[{key:"post", title:"새 소식"}], requests:[{key:"brief",title:"요약"},{key:"verify",title:"검증"}] } }) };
  const state = { right:null as Row|null, history:[] as Row[], stored:null as Row|null, undo:null as Row|null,
    paused:false, locked:false, assigned:false, ready:true };
  const locks:string[] = [], saves:unknown[][] = [], canceled:unknown[][] = [], cleared:unknown[][] = [], reads:string[] = [];
  const tx = { query: async (sql:string, args:unknown[]) => {
    assert.match(sql,/FROM org_app WHERE/);
    assert.deepEqual(args,[[app]]);
    reads.push(sql);
    return { rows:[installed] };
  } } as unknown as Q["tx"];
  const unexpected = () => { throw new Error("허용하지 않은 저장 요청"); };
  const q:Q = {
    tx, note:unexpected, ins:unexpected, upd:unexpected, del:unexpected,
    async one(sql, args = []) {
      reads.push(sql);
      if (sql.startsWith("SELECT * FROM agent WHERE")) return [agent.key,agent.id].includes(args[0]) ? agent : null;
      if (sql.startsWith("SELECT 1 AS ok FROM org_member WHERE id=$1")) return args[0]==="sponsor" ? {ok:1} : null;
      if (sql.includes("FROM decision_right")) return state.right;
      if (sql.includes("FROM org_runtime_config")) return { agent_job_policy:{} };
      if (sql.includes("to_regclass")) return { ready:state.ready };
      if (sql.includes("FROM org_cron")) return state.paused ? {} : null;
      if (sql.includes("SELECT payload FROM change_request")) return state.undo;
      if (sql.startsWith("SELECT * FROM agent_work_trigger")) return state.stored?.key === args[1] ? state.stored : null;
      if (sql.startsWith("SELECT 1 FROM agent_work_trigger")) return (sql.includes("AND locked") ? state.locked : state.assigned) ? {} : null;
      if (sql.startsWith("INSERT INTO agent_work_trigger")) {
        saves.push(args);
        return { key:args[1], revision:args[2], spec:JSON.parse(String(args[3])), locked:args[5], archived:args[6] };
      }
      throw Error("예상하지 않은 단일 조회 " + sql);
    },
    async all(sql,args = []) {
      if (sql.includes("FROM org_cron") && sql.includes("params->>'agent_key'")) return [];
      if (sql.includes("FROM org_cron WHERE id LIKE")) return [];   // 업무별 다음 예약과 지난 결과는 self-duty.pg-test 가 실제 표로 잰다
      if (sql.includes("FROM org_bridge_agent_route")) return [];   // 배정된 슬랙 호출은 slack-rule.pg-test 가 실제 표로 잰다
      reads.push(sql);
      if (sql.includes("FROM change_request")) return state.history;
      if (sql.includes("FROM agent_work_trigger")) return state.stored ? [state.stored] : [];
      if (sql.startsWith("SELECT pg_advisory_xact_lock")) locks.push(String(args[0]));
      else if (sql.startsWith("UPDATE agent_event_queue")) canceled.push(args);
      else if (sql.startsWith("DELETE FROM agent_event_blocked")) cleared.push(args);
      else if (!sql.includes("FROM agent_event_blocked")) throw Error("예상하지 않은 목록 조회 " + sql);
      return [];
    },
  };
  const tools = new Map<string,ToolFn>();
  for (const define of [registerDutyTools,registerTriggerTools])
    define((name, meta, fn) => {
      assert.deepEqual(meta.surfaces,["agent_retirement","agent_connection_set","agent_handover"].includes(name) ? ["web"] : ["mcp","web"]);
      tools.set(name, fn);
    });
  const run = async (key:string, input:Row = {}, ctx:RecordCtx = self) => await tools.get(key)!(q,ctx,input) as Row;
  const duty = (change:Row, ctx?:RecordCtx) => run("agent_duty_preview",{ duty:job.key,...change },ctx);
  const trigger = (change:Row) => run("agent_trigger_preview",{ trigger:row.key,revision:0,...change });
  return { q, agent, installed, state, locks, saves, canceled, cleared, reads, run, duty, trigger };
}

test("대화에서 사용한 신원과 본인의 정기 실행, 책임자의 승인을 구분한다", async () => {
  const { agent,q,run,reads } = fixture();
  const listing = await run("agent_duties");
  assert.deepEqual(listing.duties,[job]);
  assert.equal(listing.apply_allowed,true);
  assert.deepEqual(listing.management,{independent:true,requested_by:null});
  const sponsored=await run("agent_duties",{},{...self,self_run:false,asker:"sponsor"});
  assert.deepEqual(sponsored.management,{independent:false,requested_by:"sponsor"});
  assert.equal(reads.some(s=>s.includes("FOR NO KEY UPDATE")),false);
  for (const c of [{ ...self,agent:{ key:agentKey,id:70 } }, { ...self,steered_by:"someone" },
    { ...self,self_run:false },{ ...owner,member:"other" }])
    await assert.rejects(managedAgent(q,c,agentKey,"write"),denied("forbidden"));
  await assert.rejects(managedAgent(q,self,"else","read"),denied("forbidden"));
  await assert.rejects(managedAgent(q,owner,null,"write"),denied("incomplete"));
  assert.equal(await managedAgent(q,{ ...self,self_run:false,asker:owner.member },agentKey,"write"),agent);
  assert.ok(reads.some(s=>s.includes("FOR NO KEY UPDATE")));
  for (agent.stage of ["paused","retired"]) {
    assert.equal((await run("agent_duties")).editable,false);
    await assert.rejects(managedAgent(q,self,agentKey,"preview"),denied("agent_stopped"));
    await assert.rejects(managedAgent(q,self,agentKey,"write"),denied("agent_stopped"));
  }
});

test("관리자가 직접 요청한 대화와 온보딩만 관리자 세션의 바로 확정을 사용할 수 있다",async()=>{
  const admin:RecordCtx={...owner,surface:"mcp",admin:true};
  // 온보딩에서 조직의 스위치 검사를 생략할 때에도 요청자 본인 확인은 생략하지 않는다.
  assert.equal(await humanMayApply(admin,"sponsor",true),true);
  assert.equal(await humanMayApply({...admin,asker:undefined,team_onboarding:true},"sponsor",true),true);
  for(const caller of [{...admin,asker:null},{...admin,asker:"other"},{...admin,agent_job_id:1},{...admin,self_run:true}]) {
    await assert.rejects(humanMayApply(caller,"sponsor",true),denied("human_only"));
  }
});

test("예약을 부탁한 본인만 계정을 지정하고, 독립 실행은 요청자의 계정 지정이나 해제를 대신하지 않는다",async()=>{
  const {agent,duty,saves}=fixture();
  const preview=(patch:Row,context=owner)=>duty({agent:agentKey,patch},context);
  assert.equal((await preview({asked_by:"me"})).after.asked_by,"sponsor");
  await assert.rejects(preview({asked_by:"other"}),denied("invalid"));
  await assert.rejects(preview({asked_by:"me",cron:""}),denied("invalid"));
  for(const caller of [self,{...self,asker:"sponsor"},{...self,self_run:false,asker:"sponsor"},
    {...owner,asker:null},{...owner,asker:"other"}]) {
    await assert.rejects(preview({asked_by:"me"},caller),denied("forbidden"));
    await assert.rejects(preview({asked_by:null},caller),denied("forbidden"));
  }
  agent.routines=[{...job,asked_by:"sponsor"}];
  const admin={...owner,admin:true,member:"boss",asker:"boss"};
  assert.equal((await preview({title:"이름 변경"},admin)).after.asked_by,"sponsor");
  assert.equal((await preview({asked_by:"me"},admin)).after.asked_by,"boss");
  assert.equal((await preview({asked_by:null},admin)).after.asked_by,undefined);
  assert.equal((await preview({cron:""})).after.asked_by,undefined);
  assert.equal((await preview({task_md:"주기 점검"},admin)).after.asked_by,undefined);
  assert.equal((await preview({task_md:"주기 점검"})).after.asked_by,"sponsor");
  assert.equal((await preview({cron:"0 9 * * 1"},self)).after.asked_by,undefined);
  assert.equal(agent.routines[0].asked_by,"sponsor");
  assert.equal(saves.length,0);
});

test("업무 미리보기에서 새 업무의 실행 조건을 계산하고 원본을 바꾸지 않는다", async () => {
  const { agent, duty, run, state, saves } = fixture();
  const revision=dutyRevision(agent), patch={ title:"주간 회고",task_md:"미완료 항목을 읽고 요약한다",enabled:true,
    cron:"0 10 * * 1",execution:{ model:"model-1", readOnly:true, tools:["agent_duties"] } };
  const added=await duty({ duty:"weekly",patch });
  assert.equal(added.decision,"apply");
  assert.equal(added.before,null);
  assert.equal(added.after.key,"weekly");
  assert.equal(added.after.execution.readOnly,true);
  assert.ok(added.settings_revision);
  assert.equal(added.revision,revision);
  assert.deepEqual(agent.routines,[job]);
  assert.equal((await duty({patch:{title:job.title}})).decision,"unchanged");
  for (const bad of [{patch:[]},{patch:{}},{patch:{cron:12}},{patch:{key:"admin"}},{patch:{cron:"!"}},
    {patch,remove:true},{undo:0},{undo:1,patch},{duty:"A",patch},{remove:true,triggers:[]}])
    await assert.rejects(duty(bad),denied("invalid"));
  await assert.rejects(duty({duty:"gone",remove:true}),denied("not_found"));
  await assert.rejects(duty({revision:"other",patch}),denied("stale"));
  await assert.rejects(run("agent_duty_set",{duty:job.key,patch,revision}),denied("reason_required"));
  assert.equal((await duty({patch:{cron:"*/10 * * * *"}})).decision,"review");
  state.paused=true;
  assert.match((await duty({remove:true})).reason,/예약/);
  state.right={tier:"pre_approval"};
  assert.equal((await duty({patch})).decision,"review");
  state.right={tier:"forbidden"};
  await assert.rejects(duty({patch}),denied("forbidden"));
  assert.equal(saves.length,0);
});

test("업무와 호출의 미리보기는 설정한 시간과 웍스에서 허용한 시간을 구분해 실행과 같은 판을 돌려준다",async t=>{
  const {agent,duty,trigger}=fixture();
  invalidateAgentJobPolicyCache();
  t.after(invalidateAgentJobPolicyCache);
  await effectiveAgentJobPolicy(async()=>normalizeAgentJobPolicy({max_timeout_min:30,default_timeout_min:12}));
  const compare=async (preview:Row,timeoutSec:number,source:string,condition?:{timeoutSec:number})=>{
    if (condition) assert.deepEqual(preview.after.execution,condition);
    const work=await workSettings(agent,agent.routines[0],condition ? preview.after : undefined,{
      actor:{kind:"person",system:"lively",externalId:"sp",memberId:"sp",standing:"member",assurance:"proven"},
      trigger:"manual",createdBy:null,appId:null,
    },{scope:"person",memberId:"sp",placeKey:"lively:work:writer",hasExternal:false},"agent",false);
    assert.equal(preview.effective.values.timeoutSec,timeoutSec);
    assert.equal(preview.effective.sources.timeoutSec,source);
    assert.equal(preview.settings_revision,settingsRevision(work.effective));
    assert.deepEqual(preview.effective,work.effective);
    assert.equal(work.setup.timeoutMin,agent.routines[0].timeout_min ? timeoutSec/60 : null);
    assert.deepEqual(preview.requested_timeout,work.requestedTimeout);
  };
  const view=await duty({patch:{timeout_min:60},triggers:[{trigger:row.key,revision:0,patch:{...spec,execution:{timeoutSec:2400}}}]});
  assert.equal(view.after.timeout_min,60);
  agent.routines=[view.after];
  await compare(view,1800,"workspace");
  assert.deepEqual(view.requested_timeout,{timeoutSec:3600,source:"duty"});
  await compare(view.triggers[0],1800,"workspace",{timeoutSec:2400});
  assert.deepEqual(view.triggers[0].requested_timeout,{timeoutSec:2400,source:"trigger"});
  for (const timeoutSec of [1200,1800,2400]) {
    const execution={timeoutSec},call=await trigger({patch:{...spec,execution}});
    assert.deepEqual(call.after.execution,execution);
    await compare(call,Math.min(timeoutSec,1800),timeoutSec>1800?"workspace":"trigger",execution);
  }
  await assert.rejects(trigger({patch:{...spec,execution:{timeoutSec:4200}}}),denied("invalid"));
  agent.routines=[job];
  await compare(await duty({patch:{title:job.title}}),720,"workspace");
});

test("에이전트를 등록할 때 잘못된 모델이나 읽기 전용 충돌이 있으면 변경안을 만들기 전에 거절한다",async()=>{
  const {q}=fixture();
  let define:ToolFn | undefined;
  registerWrites((name,_meta,fn)=>{if (name==="agent_define") define=fn;});
  for (const execution of [{model:"gpt-5.4",readOnly:true},{model:"GPT-5.4"},{model:"gpt-5[1m]"}]) {
    const create={key:"new-writer",name:"작성자",sponsor_member:"sponsor",stage:"learning",
      charter_md:"모은 문서를 정리한다",routines:[{...job,execution}]};
    const invalid=(e:unknown)=>e instanceof RecordError && e.code==="invalid" && /읽기 전용|모델 이름/.test(e.message);
    await assert.rejects(async()=>define!(q,owner,{...create,reason:"등록"}),invalid);
    // 검증이 없던 판에서 이미 올라온 변경안도 확정 직전에 걸러야 한다.
    await assert.rejects(applyChange(q,owner,{kind:"agent_change",payload:{create}},"boss",{},null),invalid);
  }
});

test("구판의 모델 충돌은 다른 업무 변경을 막지 않고, 다시 켜거나 모델을 바꾸면 재검사한다",async()=>{
  const {q,agent,state,trigger}=fixture();
  const bad={...job,execution:{model:"GPT-5.4"}};
  const old={...agent,routines:[bad]};
  const stopped={...old,routines:[{...bad,enabled:false}]};
  const another={...old,routines:[bad,{...job,key:"weekly"}]};
  assert.throws(()=>checkAgentModels(old),denied("invalid"));
  assert.throws(()=>checkAgentModels({...agent,run_setup:{model:"gpt-5[1m]"},routines:[]}),denied("invalid"));
  assert.throws(()=>checkAgentModels({...agent,run_setup:{model:"gpt-5.4"},routines:[{...job,execution:{readOnly:true}}]}),denied("invalid"));
  checkAgentModels(another,old);
  await checkDutyLimits(q,another,undefined,[],old);
  checkAgentModels(stopped,old);
  assert.throws(()=>checkAgentModels(old,stopped),denied("invalid"));
  checkAgentModels(agent,old);
  const base={...agent,run_setup:{model:"gpt-5.4"}};
  state.stored={...row,spec:(await trigger({patch:{...spec,execution:{readOnly:true}}})).after};
  await checkDutyLimits(q,base,undefined,[],base);
  await assert.rejects(checkDutyLimits(q,base,undefined,[],agent),denied("invalid"));
  state.stored.spec.execution.timeoutSec=600;
  await assert.rejects(checkDutyLimits(q,{...base,routines:[{...job,timeout_min:5}]},undefined,[],base),denied("invalid"));
});

test("중지하거나 은퇴한 에이전트를 다시 켜면 구판의 기본 모델과 업무·호출의 충돌을 모두 재검사한다",async()=>{
  const {q,agent,state,trigger}=fixture();
  state.stored={...row,spec:(await trigger({patch:{...spec,execution:{readOnly:true}}})).after};
  const base={...agent,run_setup:{model:"gpt-5.4"}};
  const direct={...agent,run_setup:{model:"GPT-5.4"},routines:[]};
  const inherited={...base,routines:[{...job,execution:{readOnly:true}}]};
  for (const stage of ["paused","retired"]) {
    assert.throws(()=>checkAgentModels(direct,{...direct,stage}),denied("invalid"));
    assert.throws(()=>checkAgentModels(inherited,{...inherited,stage}),denied("invalid"));
    await assert.rejects(checkDutyLimits(q,base,undefined,[],{...base,stage}),denied("invalid"));
    checkAgentModels(agent,{...inherited,stage});
    await checkDutyLimits(q,agent,undefined,[],{...base,stage});
  }
});

test("실행할 수 없는 훅을 직접 고르면 업무와 호출의 미리보기·저장·다시 켜기를 거절한다",async()=>{
  const {agent,duty,trigger,run,saves,q}=fixture();
  const invalid=(e:unknown)=>e instanceof RecordError && e.code==="invalid" && /훅/.test(e.message);
  const hooks=["review"], model="gpt-5.4";
  for (const execution of [{model,hooks},{readOnly:true as const,hooks},{model:"claude-sonnet",readOnly:true as const,hooks}]) {
    await assert.rejects(duty({patch:{execution}}),invalid);
    await assert.rejects(run("agent_duty_set",{duty:job.key,revision:dutyRevision(agent),patch:{execution},reason:"확인"}),invalid);
    assert.throws(()=>checkAgentModels({...agent,routines:[{...job,execution}]}),invalid);
  }
  agent.run_setup={model};
  const changed={...agent,routines:[{...job,execution:{hooks}}]};
  assert.throws(()=>checkAgentModels(changed,agent),invalid);
  await assert.rejects(checkDutyLimits(q,changed,undefined,[],agent),invalid);
  checkAgentModels(changed,changed);
  assert.throws(()=>checkAgentModels(changed,{...changed,stage:"paused"}),invalid);
  const patch={...spec,execution:{hooks}};
  await assert.rejects(trigger({patch}),invalid);
  await assert.rejects(run("agent_trigger_set",{trigger:row.key,revision:0,patch,reason:"확인"}),invalid);
  assert.equal(saves.length,0);
  assert.equal((await duty({patch:{execution:{hooks:[]}}})).decision,"apply");
});
test("코덱스 모델과 읽기 전용을 함께 설정하면 업무와 호출의 미리보기·저장 모두에서 이유를 알린다",async()=>{
  const {agent,duty,trigger,run,saves,state,q}=fixture();
  const invalid=(e:unknown)=>e instanceof RecordError && e.code==="invalid" && /읽기 전용/.test(e.message);
  const model="gpt-5.4",readOnly=true;
  for (const badName of ["GPT-5.4","gpt-5[1m]"]) {
    const wrong=(e:unknown)=>e instanceof RecordError && e.code==="invalid" && /모델 이름/.test(e.message);
    const patch={execution:{model:badName}};
    await assert.rejects(duty({patch}),wrong);
    await assert.rejects(run("agent_duty_set",{duty:job.key,revision:dutyRevision(agent),patch,reason:"확인"}),wrong);
    agent.run_setup={model:badName};
    await assert.rejects(trigger({patch:spec}),wrong);
    await assert.rejects(run("agent_trigger_set",{trigger:row.key,revision:0,patch:spec,reason:"확인"}),wrong);
    assert.equal((await duty({patch:{execution:{model}}})).decision,"apply");
    agent.run_setup=null;
  }
  const patch={execution:{model,readOnly}};
  await assert.rejects(duty({patch}),invalid);
  await assert.rejects(run("agent_duty_set",{duty:job.key,revision:dutyRevision(agent),patch,reason:"확인"}),invalid);
  assert.equal((await duty({patch:{execution:{readOnly}}})).decision,"apply");
  agent.run_setup={model};
  await assert.rejects(duty({patch:{execution:{readOnly}}}),invalid);
  await assert.rejects(checkDutyLimits(q,{...agent,routines:[{...job,execution:{readOnly}}]},job.key),invalid);
  assert.equal((await duty({patch:{execution:{model:"claude-sonnet",readOnly}}})).decision,"apply");
  assert.equal((await duty({patch:{execution:{model}}})).decision,"apply");
  const call={...spec,execution:{readOnly}};
  await assert.rejects(trigger({patch:call}),invalid);
  await assert.rejects(run("agent_trigger_set",{trigger:row.key,revision:0,patch:call,reason:"확인"}),invalid);
  agent.run_setup=null;
  await assert.rejects(duty({patch:{execution:{model}},triggers:[{trigger:row.key,revision:0,patch:call}]}),invalid);
  state.stored={...row,spec:(await trigger({patch:call})).after};
  await assert.rejects(duty({patch:{execution:{model}}}),invalid);
  agent.routines=[{...job,...patch}];
  assert.equal((await duty({patch:{enabled:false}})).after.enabled,false);
  assert.equal((await duty({remove:true})).after,null);
  assert.equal((await trigger({patch:{enabled:false},revision:row.revision})).after.enabled,false);
  assert.equal((await trigger({remove:true,revision:row.revision})).after,null);
  assert.equal(saves.length,0);
});

test("사람이 멈춘 지시를 비슷한 글이나 다른 업무로 다시 켤 수 없고, 본인이 멈춘 이력은 따로 인정한다",async()=>{
  const {state,agent,q,duty}=fixture();
  const off={...job,enabled:false};
  agent.routines=[off];
  assert.equal((await duty({patch:{task_md:"다른 일을 한다"}})).decision,"review");
  assert.equal((await duty({patch:{enabled:true}})).decision,"review");
  const duplicate={title:job.title,enabled:true,task_md:"  미완료    항목을 점검한다 ",cron:""};
  assert.equal((await duty({duty:"copy",patch:duplicate})).decision,"review");
  state.history=[{before:[off],after:[off],reviewed_by:OWN_SCHEDULE_REVIEWER},{before:[job],after:[off],reviewed_by:"human"}];
  assert.equal(await turnedOffByItself(q,agent,job.key),false);
  state.history[1].reviewed_by=OWN_SCHEDULE_REVIEWER;
  assert.equal((await duty({patch:{enabled:true}})).decision,"apply");
});

test("업무 되돌리기는 실제 마지막 변경에만 적용하며 새로 만든 업무는 보관으로 돌아간다",async()=>{
  const {state,duty}=fixture();
  await assert.rejects(duty({undo:12}),denied("not_found"));
  const payload={before:{routines:[{...job,title:"이전 이름"}] as Row[]},patch:{routines:[{...job,title:"다른 이름"}]}};
  state.undo={payload};
  await assert.rejects(duty({undo:12}),denied("stale"));
  payload.patch.routines=[job];
  assert.equal((await duty({undo:12})).after.title,"이전 이름");
  payload.before.routines=[];
  assert.equal((await duty({undo:12})).after,null);
});

test("트리거의 앱 공개 범위와 설치 시각, 호출 허용과 책임자 중지 여부를 적용한다",async()=>{
  const { state,q,installed,agent,trigger,run,reads }=fixture();
  const list=await run("agent_triggers");
  assert.deepEqual(list.schedules,[{ duty:job.key, cron:job.cron,enabled:true }]);
  assert.equal(list.sources[0].app,app);
  assert.equal(list.sources[0].title,"소식");
  assert.equal(list.sources[0].events[0].title,"새 소식");
  assert.equal(list.sources[0].requests[0].title,"요약");
  assert.equal((await publishedSource(app,q))?.installed_at,appInstall);
  for(const attrs of [{visibility:"me"},{enabled:false},{status:"stopped"}]){
    const original={...installed};
    Object.assign(installed,attrs);
    assert.equal(await publishedSource(app,q),null);
    assert.deepEqual((await run("agent_triggers")).sources,[]);
    await assert.rejects(trigger({patch:spec}),denied("invalid"));
    Object.assign(installed,original);
  }
  const first=await trigger({patch:spec});
  assert.equal(first.decision,"apply");
  assert.equal(first.after.delay_seconds,90);
  assert.ok(first.effective && first.settings_revision);
  state.locked=true;
  assert.equal((await trigger({patch:spec})).decision,"review");
  state.locked=false;
  state.assigned=true;
  await assert.rejects(trigger({patch:request}),denied("exists"));
  state.assigned=false;
  agent.requesters=[];
  const n=reads.length;
  await assert.rejects(trigger({patch:spec}),denied("invalid"));
  assert.ok(!reads.slice(n).some(s=>s.includes("FROM org_app WHERE")));
  agent.requesters=[{kind:"app",id:app}];
  state.right={tier:"forbidden"};
  await assert.rejects(trigger({patch:spec}),denied("forbidden"));
  assert.equal((await run("agent_triggers")).editable,false);
  state.right={tier:"pre_approval"};
  assert.equal((await run("agent_triggers")).apply_allowed,false);
  assert.equal((await trigger({patch:spec})).decision,"review");
  await assert.rejects(run("agent_trigger_set",{trigger:row.key,revision:0,patch:spec}),denied("reason_required"));
});

test("보관된 호출은 변경 이력, 판, 설치 시각이 모두 같을 때만 이전 설정을 복구한다",async()=>{
  const { trigger,state }=fixture();
  await assert.rejects(trigger({remove:true}),denied("invalid"));
  await assert.rejects(trigger({trigger:"Invalid",patch:spec}),denied("invalid"));
  state.stored={...row,archived:true,spec:{...spec,enabled:false}};
  await assert.rejects(trigger({patch:spec}),denied("stale"));
  await assert.rejects(trigger({revision:2,patch:spec}),denied("bad_state"));
  await assert.rejects(trigger({revision:2,undo:3,patch:spec}),denied("invalid"));
  await assert.rejects(trigger({revision:2,undo:3}),denied("stale"));
  const prior={ ...row,revision:1,app_install:"old" };
  state.undo={payload:{work_trigger:{revision:1},before:{work_trigger:prior}}};
  await assert.rejects(trigger({revision:2,undo:3}),denied("stale"));
  prior.app_install=appInstall;
  const restored=await trigger({revision:2,undo:3});
  assert.equal(restored.after.enabled,true);
  assert.equal(restored.after.delay_seconds,spec.delay_seconds);
  state.stored={...row,spec:restored.after};
  assert.equal((await trigger({revision:2,patch:restored.after})).decision,"unchanged");
  state.stored.locked=true;
  const removed=await trigger({revision:2,remove:true});
  assert.equal(removed.after,null);
  assert.equal(removed.decision,"review");
});

test("업무와 호출을 묶을 때 중복 이름·이중 담당·다른 업무·빈 요청을 거절하고 변경분만 저장한다",async()=>{
  const {q,agent,saves,state,locks,canceled}=fixture();
  const one={ trigger:"summary",revision:0,patch:request };
  const group=(items:unknown)=>planDutyTriggers(q,agent,job.key,items,true,false);
  for (const bad of [null,[],[null],[{...one,extra:true}],[one,one],Array(25).fill(one),
    [{...one,patch:{...request,duty:"other"}}]]) {
    await assert.rejects(group(bad),denied("invalid"));
  }
  await assert.rejects(group([one,{...one,trigger:"other"}]),denied("exists"));
  state.stored={...row,spec:{...spec,duty:"other"}};
  await assert.rejects(group([{trigger:row.key,revision:2,patch:spec}]),denied("invalid"));
  state.stored=null;
  const second={...one,trigger:"checker",patch:{...request,name:"verify"}};
  const {changes,preview}=await group([second,one]);
  assert.equal(changes.length,2);
  assert.equal(preview[0].revision,0);
  assert.equal(preview[0].changed,true);
  assert.deepEqual(saves,[]);
  assert.deepEqual(locks,[]);
  const cr={payload:{duty:job.key,duty_triggers:changes},proposed_by:"agent:writer"};
  const result=await applyDutyTriggers(q,agent,cr,OWN_SCHEDULE_REVIEWER);
  assert.deepEqual(locks.slice(0,2),["app-request:news:brief","app-request:news:verify"]);
  assert.deepEqual(result.before,[]);
  assert.deepEqual(result.after.map(a=>[a.key,a.revision]),[["checker",1],["summary",1]]);
  assert.deepEqual(canceled,[[agentKey,"checker"],[agentKey,"summary"]]);
  assert.equal(saves[0][4],appInstall);
  assert.equal(saves[0][5],false);
  cr.payload.duty="other";
  await assert.rejects(applyDutyTriggers(q,agent,cr,"owner"),denied("invalid"));
});

test("승인하는 순간 업무와 호출 판·재설치·담당 중지를 재검사하고, 사람이 끈 호출만 잠근다",async()=>{
  const {q,agent,state,installed,saves,cleared}=fixture();
  const cr={ target_id:agent.id,proposed_by:"agent:writer",payload:{duty_revision:dutyRevision(agent),work_trigger:row} };
  await assert.rejects(applyTriggerChange(q,cr,"owner"),denied("stale"));
  state.stored=row;
  installed.installation="1234.4321";
  await assert.rejects(applyTriggerChange(q,cr,"owner"),denied("stale"));
  installed.installation=appInstall;
  agent.stage="paused";
  await assert.rejects(applyTriggerChange(q,cr,"owner"),denied("agent_stopped"));
  agent.stage="working";
  agent.updated_at="new";
  await assert.rejects(applyTriggerChange(q,cr,"owner"),denied("stale"));
  assert.deepEqual(saves,[]);
  cr.payload.duty_revision=dutyRevision(agent);
  cr.payload.work_trigger={...row,archived:true,spec:{...spec,enabled:false}};
  for(const [by,locked] of [["owner",true],[OWN_SCHEDULE_REVIEWER,false]] as const) {
    const saved=await applyTriggerChange(q,cr,by);
    assert.ok(saved.before, "고친 트리거에는 변경 전 설정이 있어야 합니다.");
    assert.equal(saved.before.key,row.key);
    assert.equal(saved.after.revision,3);
    assert.equal(saved.after.locked,locked);
    assert.equal(saved.after.archived,true);
  }
  assert.deepEqual(cleared,[[agentKey,[row.key]],[agentKey,[row.key]]]);
  // 값만 조정한 규칙은 시작하지 못한 기록을 잇고, 다른 호출이 된 규칙과 복구한 규칙은 새로 센다.
  const full={...spec,retries:2,daily_limit:24};
  for (const [stored,change,expected] of [
    [row,{...full,delay_seconds:5},0],[row,{...full,daily_limit:3},0],
    [row,{...full,...request,match:{}},1],[{...row,archived:true},full,1],[{...row,app_install:"1.2"},full,1],
  ] as const) {
    cleared.length=0;
    state.stored=stored;
    cr.payload.work_trigger={...row,spec:change as typeof spec};
    await applyTriggerChange(q,cr,"owner");
    assert.equal(cleared.length,expected,JSON.stringify(change));
  }
});

test("호출 상한 변경과 은퇴는 활성 업무만 남기며, 구판에서 없는 표만 건너뛴다",async()=>{
  const {q,agent,state}=fixture();
  const { changes }=await planDutyTriggers(q,agent,job.key,[{trigger:row.key,revision:0,patch:spec}],true,false);
  state.stored={...row,spec:{...spec,duty:"missing"}};
  await assert.rejects(checkDutyLimits(q,agent),denied("invalid"));
  await checkDutyLimits(q,agent,job.key,changes);
  state.ready=false;
  await checkDutyLimits(q,agent);
  const calls:Array<[string,unknown[]]>=[];
  let error="";
  q.all=async(sql,args=[])=>{
    calls.push([sql,args]);
    if(error && sql.startsWith("UPDATE agent_event_queue")) throw Object.assign(new Error("queue"),{code:error});
    return [];
  };
  agent.routines.push({...job,key:"hold",enabled:false});
  await suspendTriggers(q,agent,false);
  assert.deepEqual(calls[1][1],[agentKey,false,["digest","hold"]]);
  assert.deepEqual(calls[2][1],[agentKey,false,["digest"]]);
  assert.match(calls.at(-1)![0],/^RELEASE/);
  calls.length=0;
  agent.stage="retired";
  error="42P01";
  await suspendTriggers(q,agent,true);
  assert.deepEqual(calls[2][1],[agentKey,true,[]]);
  assert.match(calls.at(-1)![0],/^ROLLBACK TO/);
  error="42501";
  await assert.rejects(suspendTriggers(q,agent,true),{code:error});
  error="";
  state.ready=true;
  await suspendTriggers(q,agent,false);
  assert.match(calls.at(-1)![0],/^RELEASE/);
  await suspendTriggers(q,agent,true);
  assert.match(calls.at(-1)![0],/^DELETE FROM agent_event_blocked/);
  assert.deepEqual(calls.at(-1)![1],[agentKey,null]);
});
