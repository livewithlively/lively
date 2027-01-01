import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
import type { LivelyUser } from "../context.js";
import { itemsPool } from "../db/client.js";
import { withTenant } from "../org/tenant-context.js";
import { HttpError } from "../http-error.js";
import { parseAppManifest, signalGrant } from "../apps/manifest.js";
import { appSignalCapabilities } from "../capabilities/app-signal.js";
import { workBrief } from "../v6/record/work-brief.js";
import { workError, type WorkRequest, type WorkResult } from "./contract.js";
import { deliverSignals, enqueueSignal, scheduleNext, signalRule, signalReceipt, validSignal } from "./event-queue.js";
import { agentRuntime } from "./live.js";
import { currentWorkspaceId } from "./ports.js";
import type { Signal, TriggerSpec } from "./work-trigger.js";

const post: Signal = { kind:"event", name:"post", event_id:"p1", fields:{ category:"work", urgent:true } };
const ask: Signal = { ...post, kind:"request", name:"brief" };
const manifest = parseAppManifest({
  id:"news", title:"소식", version:"1.0.0", permissions:{ tools:["app_signal"] },
  provides:{ events:[{ key:"post", title:"새 소식" }], requests:[{ key:"brief", title:"요약" }] },
});
const person: LivelyUser = { appId:"news", userId:"u1", email:"", scopes:[], projects:[] };
const http = (status: number) => (e: unknown) => e instanceof HttpError && e.status === status;
const accepted: WorkResult = { status:"accepted", conversationId:"c7", runId:"r42", ahead:0 };
const send = (message = post) => enqueueSignal("news","u1",message);
const capability = (name: string) => {
  const c = appSignalCapabilities.find(c => c.name === name);
  assert.ok(c && c.expose.mcp && c.expose.rest && c.expose.rest.length === 1);
  const route = c.expose.rest[0];
  type Request = Parameters<typeof route.parse>[0];
  return { invoke:c.handler, method:route.method, parse:(req: Partial<Request>) => route.parse(req as Request) };
};
function rule(message = post, options: Partial<TriggerSpec> = {}) {
  const spec: TriggerSpec = {
    app:"news", kind:message.kind, name:message.name, duty:"digest", match:{ category:"work" },
    enabled:true, retries:2, daily_limit:3, delay_seconds:17, ...options,
  };
  return {
    spec, key:"rule", agent_key:"editor", revision:3, archived:false, locked:false, stage:"working",
    app_install:"10.123456", sponsor_member:"sponsor",
    requesters:[{ kind:"app", id:"news" }, { kind:"team", id:"7" }],
    routines:[{ key:spec.duty, title:"소식 요약", cron:"", task_md:"요약해 주세요.", enabled:true }],
  };
}

// 실제 접수 때 저장한 값으로 배달하고, 실행기가 받는 요청과 큐에 돌려쓰는 결과를 검사한다.
// 잠금과 동시 소비가 실제로 동작하는지는 work-trigger.pg-test.mjs에서 검증한다.
type Queued = {
  id: string; app_id: string; app_install: string; app_version: string; sender: string;
  agent_key: string; trigger_key: string; trigger_revision: number; duty_key: string; duty_version: string;
  source_ref: string; signal: Signal; delay: number; attempts: number; expires_at: Date;
  origin:{source:"app"|"change"; actor:string; chain:{path:[string,string][]; limit:number}}; chain_root:string;
  state: string; reason: string | null; run_id: string | null;
};
function queue(t: TestContext, target = rule()) {
  const f = {
    app:{ id:"news", version:"1.0.0", enabled:true, status:"active", visibility:"all", installation:"10.123456", manifest },
    member:{ id:"u1", kind:"human", state:"active" }, tools:[...manifest.permissions.tools], teams:["7"], enabled:true,
    candidates:[target], spent:0, feedbackReads:0, prior:[] as Queued[], saved:[] as Queued[], ready:[] as Queued[],
    transaction:[] as string[], finishes:[] as unknown[][], runReads:[] as unknown[][], run:null as Record<string, unknown> | null,
    wakeAfter:[] as (number|Error)[], blocked:[] as unknown[],
  };
  const rows = (...rows: unknown[]) => ({ rows, rowCount:rows.length });
  const unexpected: string[] = [];
  const query = async (sql: string, p: unknown[] = []) => {
    const q = sql.trim().replace(/\s+/g," ");
    if (["BEGIN","COMMIT","ROLLBACK"].includes(q)) { f.transaction.push(q); return rows(); }
    if (q.startsWith("SELECT pg_advisory_xact_lock")) return rows();
    if (q.startsWith("SELECT 1 FROM pg_attribute ")) return rows({});
    if (q.startsWith("SELECT a.org_grant")) return rows();
    if (q.includes("FROM org_app_grant ")) return rows({ app_id:p[0], member_id:p[1], tools:f.tools });
    if (q.includes("FROM org_app ")) return rows(f.app);
    if (q.includes("FROM org_member ")) return rows(f.member);
    if (q.includes("FROM agent WHERE key")) return rows({ ...target, key:target.agent_key, id:1 });
    if (q.includes("FROM agent_feedback ")) {
      f.feedbackReads++;
      return rows({ id:13, author:"담당자", author_member:"sponsor", created_at:new Date(), body_md:"제목을 붙여 주세요." });
    }
    if (q.includes("FROM org_runtime_config ")) return rows({ agent_record:f.enabled });
    if (q.includes("FROM team_member ")) return rows(...f.teams.map(id => ({ id })));
    if (q.startsWith("SELECT id,sender,signal,origin ")) return rows(...f.prior.filter(r => r.app_id === p[0] && r.source_ref === p[1]));
    if (q.startsWith("SELECT agent_key,duty_key, run_id IS NULL AND (state='canceled' OR ")) {
      return rows(...f.prior.filter(r=>r.chain_root===p[0]).slice(0,Number(p[1])).map(r=>({ ...r,missed:!r.run_id && r.state==="canceled" })));
    }
    if (q.includes("FROM agent_work_trigger t ")) {
      if (q.includes("ORDER BY t.agent_key, t.key")) return rows(...f.candidates);
      return rows(...f.candidates.filter(r => r.agent_key === p[0] && r.key === p[1] && r.revision === p[2]));
    }
    if (q.startsWith("SELECT count(*)")) return rows({ n:f.spent });
    if (q.startsWith("INSERT INTO agent_event_queue ")) {
      const [id,app_id,app_install,app_version,sender,agent_key,trigger_key,trigger_revision,duty_key,duty_version,source_ref,json,delay,
        timeout,origin,chain_root] =
        p as [string,string,string,string,string,string,string,number,string,string,string,string,number,number,string,string];
      f.saved.push({ id,app_id,app_install,app_version,sender,agent_key,trigger_key,trigger_revision,duty_key,duty_version,
        source_ref, signal:JSON.parse(json), delay, attempts:1, expires_at:new Date(Date.now()+(delay+timeout)*1000),
        origin:JSON.parse(origin),chain_root,state:"starting",run_id:null,reason:null });
      return rows();
    }
    if (q.startsWith("INSERT INTO agent_event_blocked ")) { f.blocked.push(...JSON.parse(String(p[0])) as unknown[]); return rows(); }
    if (q.startsWith("DELETE FROM agent_event_blocked ")) return rows();
    if (q.startsWith("WITH ready AS")) return f.ready.length ? rows(f.ready.shift()) : rows();
    if (q.startsWith("SELECT ceil(extract(epoch FROM (available_at-clock_timestamp()")) {
      const ms = f.wakeAfter.shift();
      if (ms instanceof Error) throw ms;
      return ms == null ? rows() : rows({ ms });
    }
    if (q.startsWith("UPDATE agent_event_queue SET state=$3")) {
      f.finishes.push(p);
      return p[2] === "queued" ? rows({ ms:Number(p[5])*1000 }) : rows();
    }
    const r = f.saved.find(r => r.id === p[0]);
    if (q.startsWith("SELECT t.* FROM agent_event_queue")) {
      return r && r.agent_key === p[1] && r.duty_key === p[2] ? rows(target) : rows();
    }
    if (q.startsWith("SELECT * FROM agent_event_queue")) {
      if (q.includes("AND agent_key=")) return r && r.agent_key === p[1] ? rows(r) : rows();
      return r && r.sender === p[1] && r.app_id === p[2] && r.app_install === p[3] ? rows(r) : rows();
    }
    if (q.startsWith("UPDATE agent_event_queue SET state='canceled'")) return r?.state === "queued" ? rows(r) : rows();
    if (q.includes("FROM org_agent_run ")) { f.runReads.push(p); return f.run ? rows(f.run) : rows(); }
    unexpected.push(q);
    throw new Error(q);
  };
  t.mock.method(itemsPool,"query",query);
  t.mock.method(itemsPool,"connect",async () => ({ query, release() {} }));
  // 배달은 일시적인 저장소 오류도 재시도 대상으로 잡으므로 잘못된 대역이 시험을 통과하지 못하게 한다.
  t.after(() => assert.deepEqual(unexpected,[]));
  return f;
}

test("같은 사건은 업무마다 한 번만 보관하고, 조건과 담당이 맞는 업무의 가장 이른 시각에 깨운다", async t => {
  const f = queue(t);
  f.teams = []; // 사건은 앱 권한만으로 전달한다.
  f.candidates.push(
    { ...rule(post,{ delay_seconds:1, priority:-1 }), key:"also" },
    { ...rule(post,{ duty:"review", delay_seconds:8 }), key:"review" },
    { ...rule(), agent_key:"other", requesters:[{ kind:"member", id:"u1" }] },
    { ...rule(), agent_key:"old", app_install:"10.123455" },
    { ...rule(), agent_key:"away", stage:"retired" },
    { ...rule(), agent_key:"missing", routines:[] },
    { ...rule(post,{ match:{ urgent:"true" } }), agent_key:"wrong" },
  );
  const result = await send();
  assert.deepEqual(f.saved.map(r => [r.agent_key,r.trigger_key,r.duty_key,r.delay]),
    [["editor","review","review",8],["editor","rule","digest",17]]);
  for (const row of f.saved) {
    assert.equal(row.chain_root,row.source_ref);
    assert.deepEqual(row.origin,{source:"app",actor:"member",chain:{path:[[row.agent_key,row.duty_key]],limit:8}});
  }
  assert.deepEqual(result,{ ids:f.saved.map(r => r.id).sort(), replayed:false, delay:8 });
  assert.equal(new Set(result.ids).size,2);
  assert.equal(f.saved[0].source_ref,f.saved[1].source_ref);
  assert.deepEqual(f.transaction,["BEGIN","COMMIT"]);
  assert.deepEqual(await send({ ...post, event_id:"p2", fields:{} }),{ ids:[], replayed:false, delay:null });
});

test("이미 보낸 번호는 같은 사람과 같은 원문만 다시 조회하며 규칙이나 일일 한도가 바뀌어도 재접수하지 않는다", async t => {
  const f = queue(t);
  const { ids } = await send();
  f.prior = [...f.saved];
  f.spent = 3;
  f.candidates[0].revision++;
  assert.deepEqual(await send({ ...post, fields:{ urgent:true, category:"work" } }),{ ids, replayed:true, delay:null });
  await assert.rejects(send({ ...post, fields:{ ...post.fields, urgent:false } }),http(409));
  f.prior = [{ ...f.saved[0],origin:{ ...f.saved[0].origin,source:"change" } }];
  await assert.rejects(send(),http(409));
  f.prior = [{ ...f.saved[0], sender:"u2" }];
  await assert.rejects(send(),http(409));
  assert.deepEqual(f.blocked,[]);
  await assert.rejects(send({ ...post, event_id:"p2" }),http(429));
  assert.deepEqual(f.blocked,[{ agent:"editor", rule:"rule", revision:4, reason:"daily" }]);
  assert.equal(f.saved.length,1);
  assert.deepEqual(f.transaction.slice(-6),["BEGIN","ROLLBACK","BEGIN","ROLLBACK","BEGIN","ROLLBACK"]);
});

test("앱 공개 상태, 구성원 상태, 도구 및 사건별 동의, 웍스 설정이 모두 유효해야 접수한다", async t => {
  const f = queue(t);
  f.app.visibility = "me";
  await assert.rejects(send(),http(403));
  f.app.visibility = "all";
  f.member.kind = "agent";
  await assert.rejects(send(),http(403));
  f.member.kind = "human";
  f.member.state = "inactive";
  await assert.rejects(send(),http(403));
  f.member.state = "active";
  for (const missing of ["app_signal",signalGrant("event","post")]) {
    f.tools = manifest.permissions.tools.filter(tool => tool !== missing);
    await assert.rejects(send(),http(403));
  }
  f.tools = [...manifest.permissions.tools,signalGrant("event","other")];
  await assert.rejects(send({ ...post, name:"other" }),http(403));
  f.enabled = false;
  await assert.rejects(send(),http(403));
  assert.deepEqual(f.transaction,[]);
  f.enabled = true;
  assert.equal((await send()).ids.length,1);
});

test("앱 호출은 인증된 사람과 앱에서만 받고 웹과 도구 양쪽에서 신원 덮어쓰기를 거절한다", async t => {
  const f = queue(t,rule(ask));
  const { invoke, method, parse } = capability("app_signal");
  assert.equal(method,"POST");
  assert.deepEqual(parse({ body:ask }),ask);
  for (const patch of [{ appId:"" },{ userId:"" },{ appAddress:"draft" },{ toolCeiling:[] },{ appCallId:3 },{ appJobId:4 }] as Partial<LivelyUser>[]) {
    await assert.rejects(invoke(ask,{ ...person, ...patch }),http(403));
  }
  for (const extra of [{ appId:"other" },{ sender:"spoof" },{ event_id:" " },{ fields:{ urgent:["true"] } }]) {
    const body = { ...ask, ...extra };
    assert.throws(() => parse({ body }),http(400));
    await assert.rejects(invoke(body,person),http(400));
  }
  f.teams = [];
  await assert.rejects(invoke(ask,person),http(409));
  f.teams = ["7"];
  f.candidates.push({ ...rule(ask), agent_key:"other" });
  await assert.rejects(invoke(ask,person),http(409));
  assert.deepEqual(f.saved,[]);
});

test("도구로 보낸 사건은 지정한 초가 지난 뒤 한 번만 실행하며 사람 신원을 빌리지 않는다", async t => {
  const f = queue(t);
  const calls: WorkRequest[] = [];
  t.mock.method(await agentRuntime(),"startWork",async (req: WorkRequest) => { calls.push(req); return accepted; });
  t.mock.timers.enable({ apis:["setTimeout"] });
  const { invoke } = capability("app_signal");
  f.wakeAfter.push(17000);
  const result = await invoke(post,person);
  const row = f.saved[0];
  assert.deepEqual(result,{ ids:[row.id], replayed:false });
  f.ready.push(row);
  f.prior.push(row);
  assert.deepEqual(await invoke(post,person),{ ids:[row.id], replayed:true });
  t.mock.timers.tick(16999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length,0);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length,1);
  const req = calls[0];
  assert.equal(workError(req),null);
  assert.equal(req.workspaceId,currentWorkspaceId());
  assert.deepEqual([req.eventId,req.agentKey,req.routine,req.handed,req.reply],[row.id,"editor","digest",null,null]);
  assert.deepEqual([req.requester.trigger,req.requester.appId,req.requester.signalId],["event",null,row.id]);
  assert.deepEqual([req.requester.actor.kind,req.requester.actor.externalId,req.requester.actor.memberId],["automation","agent:editor",null]);
  assert.deepEqual(JSON.parse(req.text),{ source:"news", name:"post", fields:post.fields });
  assert.deepEqual(f.finishes,[[row.id,1,"accepted",null,"r42",0]]);
});

test("접수 중에 지난 시간은 한 번만 기다리고 다음 예약 조회가 실패해도 현재 업무를 처리한다", async t => {
  const f = queue(t);
  const calls: string[] = [];
  t.mock.method(await agentRuntime(),"startWork",async (req: WorkRequest) => { calls.push(req.eventId); return accepted; });
  t.mock.timers.enable({ apis:["setTimeout"] });
  f.wakeAfter.push(1500,new Error("다음 시각 조회 실패"));
  await capability("app_signal").invoke(post,person);
  const row = f.saved[0];
  f.ready.push(row);
  t.mock.timers.tick(1499);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length,0);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls,[row.id]);
  assert.deepEqual(f.finishes,[[row.id,1,"accepted",null,"r42",0]]);
});

test("접수 직후 예약 조회가 끊기면 같은 사건을 다시 보내 한 업무만 깨운다", async t => {
  const f = queue(t);
  const calls: string[] = [];
  t.mock.method(await agentRuntime(),"startWork",async (req: WorkRequest) => { calls.push(req.eventId); return accepted; });
  t.mock.timers.enable({ apis:["setTimeout"] });
  const { invoke } = capability("app_signal");
  f.wakeAfter.push(new Error("일시 장애"),3500);
  await assert.rejects(invoke(post,person),/일시 장애/);
  const row = f.saved[0];
  f.prior.push(row);
  f.ready.push(row);
  assert.deepEqual(await invoke(post,person),{ ids:[row.id], replayed:true });
  assert.equal(f.saved.length,1);
  t.mock.timers.tick(3500);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls,[row.id]);
  assert.deepEqual(f.finishes,[[row.id,1,"accepted",null,"r42",0]]);
});

test("첫 업무의 재시도를 다른 업무의 접수 완료까지 미루지 않는다", async t => {
  const f = queue(t,rule(post,{ retry_seconds:1 }));
  await send();
  await send({ ...post,event_id:"p2" });
  const [first,slow] = f.saved;
  f.ready.push(first,slow);
  const pending: Array<{ run:()=>Promise<unknown>; ms:number }> = [];
  const calls: string[] = [];
  let scheduled = false;
  const n = await deliverSignals(async req => {
    calls.push(req.eventId);
    if (calls.length === 1) return { status:"busy",runId:"r7" };
    if (req.eventId === slow.id && pending.length) {
      scheduled = pending[0].ms === 1000;
      f.ready.push({ ...first,attempts:2 });
      await pending[0].run();
    }
    return accepted;
  },12,(run,ms) => { pending.push({ run,ms }); });
  assert.equal(n,2);
  assert.equal(scheduled,true);
  assert.deepEqual(calls,[first.id,slow.id,first.id]);
  assert.deepEqual(f.finishes.map(x=>[x[0],x[2]]),[[first.id,"queued"],[first.id,"accepted"],[slow.id,"accepted"]]);
});

test("두 웍스의 예약은 서로 덮지 않으며 같은 웍스에서는 가까운 시각만 남긴다", async t => {
  const f = queue(t);
  const later: Array<{ run:()=>Promise<unknown>; delay:number; signal?:AbortSignal }> = [];
  const inWorkspace = (id:string, fn:()=>Promise<unknown>) => withTenant({id,slug:id},fn);
  const calls: string[] = [];
  const arm = (workspace:string, delay:number) => inWorkspace(workspace,async () => {
    f.wakeAfter.push(delay);
    await scheduleNext(async req => { calls.push(req.workspaceId); return accepted; },
      (run,ms,signal)=>{ later.push({run,delay:ms,signal}); });
  });
  await arm("alpha",4000);
  await arm("beta",2000);
  await arm("alpha",5000);
  await arm("alpha",1000);
  assert.deepEqual(later.map(x=>[x.delay,x.signal?.aborted]),[[4000,true],[2000,false],[1000,false]]);
  await inWorkspace("beta",()=>send());
  f.ready.push(f.saved[0]);
  await inWorkspace("alpha",later[0].run); // 교체된 예약은 호출돼도 무효다.
  await inWorkspace("beta",later[2].run);  // 실행 문맥이 바뀐 예약도 소비하지 않는다.
  assert.deepEqual(calls,[]);
  await inWorkspace("beta",later[1].run);
  assert.deepEqual(calls,["beta"]);
  assert.equal(f.finishes.length,1);
});

test("한 묶음의 한도에 걸려 남은 업무와 예약 실패 후의 업무를 다시 처리한다", async t => {
  const f = queue(t);
  await send();
  await send({...post,event_id:"next"});
  f.ready.push(...f.saved);
  const calls:string[] = [], pending:Array<()=>Promise<unknown>> = [];
  const start = async (req: WorkRequest) => { calls.push(req.eventId); return accepted; };
  f.wakeAfter.push(3000);
  await assert.rejects(scheduleNext(start,async()=>{ throw new Error("예약 실패"); }),/예약 실패/);
  f.wakeAfter.push(5000,0);
  assert.equal(await deliverSignals(start,1,(run)=>{ pending.push(run); }),1);
  assert.equal(pending.length,2);
  assert.equal(f.ready.length,1);
  await pending[1]();
  await pending[0]();
  assert.deepEqual(calls,f.saved.map(s=>s.id));
});

test("요청은 사람의 업무로 접수하고, 같은 앱의 같은 호출에서만 읽을 수 있도록 전달한다", async t => {
  const f = queue(t,rule(ask,{ execution:{ timeoutSec:120, readOnly:true } }));
  const { ids:[id] } = await send(ask);
  f.ready.push(f.saved[0]);
  const calls: WorkRequest[] = [];
  assert.equal(await deliverSignals(async req => {
    calls.push(req);
    return { status:"duplicate", runId:"r42", conversationId:"c7" };
  }),1);
  assert.equal(calls.length,1);
  const req = calls[0];
  assert.equal(workError(req),null);
  assert.deepEqual([req.requester.trigger,req.requester.appId,req.requester.signalId],["app_call","news",id]);
  assert.deepEqual([req.requester.actor.kind,req.requester.actor.assurance,req.requester.actor.memberId],["person","proven","u1"]);
  assert.deepEqual(req.handed?.audience,{ scope:"group", placeKey:"app:news:"+id, memberId:null, hasExternal:false });
  assert.equal(req.reply,null);
  assert.deepEqual(f.finishes,[[id,1,"accepted",null,"r42",0]]);
  assert.equal(await validSignal(id,"editor"),true);
  assert.equal(await validSignal(id,"other"),false);
  const activeRule = await signalRule(id,"editor","digest");
  assert.deepEqual(activeRule.execution,{ timeoutSec:120, readOnly:true });
  assert.equal(activeRule.delay_seconds,17);
  await assert.rejects(signalRule(id,"other","digest"),http(403));
  await assert.rejects(signalRule(id,"editor","other"),http(403));
  f.teams = [];
  assert.equal(await validSignal(id,"editor"),false);
  f.tools = [];
  assert.equal(await validSignal(id,"editor"),false);
});

test("호출에서 피드백을 꺼도 같은 업무의 다른 실행에는 아직 전달하지 않은 의견이 남는다", async t => {
  const f = queue(t,rule(post,{ execution:{ feedback:false } }));
  const { ids:[signalId] } = await send();
  const duty = { agentKey:"editor", routine:"digest", wokenBy:null };
  const event = await workBrief({ ...duty, trigger:"event", signalId });
  assert.ok(event.ok);
  assert.equal(event.brief.text,"요약해 주세요.");
  assert.deepEqual(event.brief.feedbackIds,[]);
  assert.equal(f.feedbackReads,0);
  const manual = await workBrief({ ...duty, trigger:"manual", wokenBy:"sponsor" });
  assert.ok(manual.ok);
  assert.match(manual.brief.text,/제목을 붙여 주세요/);
  assert.deepEqual(manual.brief.feedbackIds,[13]);
  assert.equal(f.feedbackReads,1);
});

test("재시도 횟수와 지연은 해당 규칙을 따르고, 영구 거절과 일시 장애는 구분해 기록한다", async t => {
  const f = queue(t,rule(post,{ retries:3 }));
  const { ids:[id] } = await send();
  const row = f.saved[0];
  const busy: WorkResult = { status:"busy", runId:"r9" };
  const cases: [number, WorkResult | Error, string, string, number][] = [
    [1,busy,"queued","busy",10],
    [3,busy,"queued","busy",40],
    [4,busy,"failed","busy",0],
    [2,{ status:"refused", code:"policy_unavailable", message:"정책 조회 오류" },"queued","policy_unavailable",20],
    [1,{ status:"refused", code:"account_unavailable", message:"계정 조회 오류" },"queued","account_unavailable",10],
    [1,{ status:"refused", code:"limit", message:"한도 도달" },"queued","limit",10],
    [1,{ status:"refused", code:"policy_denied", message:"비공개 원문" },"failed","policy_denied",0],
    [1,{ status:"recorded", conversationId:"c7", runId:"r9" },"failed","not_accepted",0],
    [1,new Error("비공개 원문"),"queued","unavailable",10],
    [4,new Error("비공개 원문"),"failed","unavailable",0],
  ];
  for (const [attempts] of cases) f.ready.push({ ...row, attempts });
  let calls = 0;
  const start = async () => {
    const outcome = cases[calls++][1];
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  assert.equal(await deliverSignals(start,2),2);
  assert.equal(calls,2);
  assert.equal(await deliverSignals(start),cases.length-2);
  assert.equal(calls,cases.length);
  assert.deepEqual(f.finishes,cases.map(([attempts,,state,reason,delay]) => [id,attempts,state,reason,null,delay]));
});

test("시작을 확인하는 도중 기한이 지나면 실제 접수는 남기고 거절은 만료로 기록한다", async t => {
  const f = queue(t);
  const { ids:[id] } = await send();
  let now = Date.now();
  t.mock.method(Date,"now",() => now);
  for (const result of [accepted,{ status:"refused",code:"not_allowed",message:"기한 경과" } as const,new HttpError(403,"기한 경과")]) {
    f.ready.push({ ...f.saved[0], expires_at:new Date(now+1) });
    await deliverSignals(async () => {
      now++;
      if (result instanceof Error) throw result;
      return result;
    });
  }
  assert.deepEqual(f.finishes,[
    [id,1,"accepted",null,"r42",0],
    [id,1,"canceled","expired",null,0],
    [id,1,"canceled","expired",null,0],
  ]);
});

test("기한 만료, 재설치, 담당·업무 변경과 권한 회수는 실행기를 부르지 않고 취소한다", async t => {
  const target = rule(ask);
  const f = queue(t,target);
  const { ids:[id] } = await send(ask);
  const row = f.saved[0];
  let starts = 0;
  const canceled = async (reason: string, patch: Partial<Queued> = {}) => {
    f.ready.push({ ...row, ...patch });
    assert.equal(await deliverSignals(async () => { starts++; return accepted; }),1);
    assert.deepEqual(f.finishes.pop(),[id,1,"canceled",reason,null,0]);
  };
  await canceled("expired",{ expires_at:new Date(0) });
  await canceled("changed",{ app_install:"10.123455" });
  await canceled("changed",{ app_version:"0.9.0" });
  await canceled("changed",{ trigger_revision:2 });
  f.teams = [];
  await canceled("changed");
  f.teams = ["7"];
  f.candidates = [{ ...target, stage:"retired" }];
  await canceled("changed");
  f.candidates = [target];
  target.routines[0].enabled = false;
  await canceled("changed");
  target.routines[0].enabled = true;
  target.routines[0].task_md = "다른 업무입니다.";
  await canceled("changed");
  f.tools = [];
  await canceled("access");
  assert.equal(starts,0);
});

test("요청한 사람·호출과 공개 범위가 일치하는 완료 답변만 돌려주며 중간 결과와 실패 원문은 감춘다", async t => {
  const f = queue(t,rule(ask));
  const { ids:[id] } = await send(ask);
  const row = f.saved[0];
  const { method, parse, invoke } = capability("app_signal_get");
  assert.equal(method,"GET");
  const input = parse({ query:{ id } });
  const read = () => invoke(input,person);
  await assert.rejects(invoke({ id:"r42" },person),http(400));
  assert.deepEqual(await read(),{ id, state:"starting", reason:null });
  row.state = "accepted";
  row.run_id = "r42";
  await assert.rejects(read(),http(403));
  const audience = { scope:"group", placeKey:"app:news:"+id, memberId:null, hasExternal:false };
  const requester = { actor:{ memberId:"u1" }, signalId:id };
  const done = { state:"done", result_text:"답변", audience, visible_to:{ ...audience }, requester };
  f.run = done;
  assert.deepEqual(await read(),{ id, state:"done", reason:null, result:"답변" });
  assert.deepEqual(f.runReads.at(-1),[42,id,"news"]);
  const other = { ...audience, placeKey:"app:news:other" };
  for (const patch of [{ state:"running" },{ state:"failed" },{ visible_to:null },
    { visible_to:{ ...audience, hasExternal:true } },{ audience:other, visible_to:other }]) {
    f.run = { ...done, ...patch };
    assert.deepEqual(await read(),{ id, state:f.run.state, reason:null, result:null });
  }
  for (const patch of [{ actor:{ memberId:"u2" } },{ signalId:"other" }]) {
    f.run = { ...done, requester:{ ...requester, ...patch } };
    await assert.rejects(read(),http(403));
  }
  f.run = done;
  f.teams = [];
  await assert.rejects(read(),http(403));
  f.teams = ["7"];
  f.app.installation = "10.123457";
  await assert.rejects(read(),http(404));
});

test("답이 없는 사건은 상태만 보이며, 다른 발신자와 동의를 거둔 사람은 조회·취소하지 못한다", async t => {
  const f = queue(t);
  const { ids:[id] } = await send();
  Object.assign(f.saved[0],{ state:"accepted", run_id:"r42" });
  assert.deepEqual(await signalReceipt("news","u1",id),{ id, state:"accepted", reason:null });
  assert.deepEqual(f.runReads,[]);
  for (const cancel of [false,true]) await assert.rejects(signalReceipt("news","u2",id,cancel),http(404));
  f.tools = ["app_signal",signalGrant("event","post")];
  for (const cancel of [false,true]) await assert.rejects(signalReceipt("news","u1",id,cancel),http(403));
});

test("대기 중 취소는 반복할 수 있고, 접수 중에는 충돌을 알리며, 실행 중에는 정확한 실행만 멈춘다", async t => {
  const f = queue(t,rule(ask));
  const { ids:[id] } = await send(ask);
  const row = f.saved[0];
  const stopped: string[] = [];
  t.mock.method(await agentRuntime(),"stopWork",async (runId: string) => {
    stopped.push(runId);
    return { status:"recorded", conversationId:"c7", runId };
  });
  const { method, parse, invoke } = capability("app_signal_cancel");
  assert.equal(method,"POST");
  const input = parse({ body:{ id } });
  await assert.rejects(invoke({ id, run_id:"r99" },person),http(400));
  const cancel = () => invoke(input,person);
  for (const state of ["queued","canceled"]) {
    row.state = state;
    assert.deepEqual(await cancel(),{ id, state:"canceled" });
  }
  row.state = "starting";
  await assert.rejects(cancel(),http(409));
  assert.deepEqual(stopped,[]);
  row.state = "accepted";
  row.run_id = "r42";
  assert.deepEqual(await cancel(),{ id, state:"accepted", cancellation:"recorded" });
  assert.deepEqual(stopped,["r42"]);
});
