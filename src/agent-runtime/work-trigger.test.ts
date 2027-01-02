import { test } from "node:test";
import { strict as assert } from "node:assert";
import { editTrigger, matchTrigger, normalizedTiming, selectTargets, signalCatalog, signalSchema, type TriggerRow, type TriggerSpec } from "./work-trigger.js";

const mandatory = { kind:"event", app:"news", name:"posted", duty:"collect" } as const;
const m = { id:"news",version:"1.0.0",title:"소식",permissions:{tools:["app_signal"]},
  provides:{ events:[{key:"posted",title:"등록"}], requests:[{key:"digest",title:"요약"}] } };
const current = { app: { id:"news", installed_at:"today", enabled:true, status:"active", version:"1", manifest:m }, allowed:true,
  duties:[{ key:"collect", enabled:true }, { key:"audit", enabled:true }, { key:"off", enabled:false }] };
const make = (patch = {}) => editTrigger(null, { ...mandatory, ...patch }, current);
const source = (patch = {}) => signalSchema.parse({ kind:"event", name:"posted", event_id:"one", fields:{ channel:"공지", urgent:true }, ...patch });
const row = (spec: TriggerSpec, name: string): TriggerRow => ({ spec, key:name, revision:1, agent_key:"worker", locked:false, archived:false });
test("기간의 첫 순간은 포함하고 끝 순간과 웍스 시간대의 제외일에는 받지 않는다", async () => {
  const {triggerTimeIssue}=await import("./work-trigger.js");
  const start="2026-12-31T14:59:59.123Z", end="2027-01-01T15:00:00Z";
  const rule=make({active_window:{start,end},exceptions:["2027-01-01"],description:" 올해 마지막 검토 "});
  assert.equal(rule.description,"올해 마지막 검토");
  assert.equal(triggerTimeIssue(rule,Date.parse(start),"Asia/Seoul"),null);
  assert.match(triggerTimeIssue(rule,Date.parse(start)-1,"Asia/Seoul")!,/시작/);
  assert.match(triggerTimeIssue(rule,Date.parse(start)+877,"Asia/Seoul")!,/제외/);
  assert.equal(triggerTimeIssue(rule,Date.parse(start)+877,"UTC"),null);
  assert.match(triggerTimeIssue(rule,Date.parse(end),"Asia/Seoul")!,/종료/);
  const cleared=editTrigger(rule,{active_window:null,exceptions:null,description:null},current);
  assert.equal(triggerTimeIssue(cleared,Date.parse(end),"UTC"),null);
});

test("날짜·시간·제외일·설명과 사건 묶기 상한을 접수 전에 검사한다", () => {
  const t="2027-01-01T00:00:00Z";
  for(const patch of [{active_window:{}},{active_window:{start:t,end:t}},
    {active_window:{start:"2027-02-29T00:00:00Z"}},{active_window:{end:"2027-01-01T12:00:00"}},
    {exceptions:["2027-01-02","2027-01-02"]},{exceptions:["2027-02-29"]},{description:"가".repeat(501)},
    {debounce_seconds:0},{debounce_seconds:3601},{debounce_seconds:5,queue_timeout_sec:5},
    {debounce_seconds:3,depends_on:"audit"},{debounce_seconds:3,kind:"request",name:"digest"}]) {
    assert.throws(()=>make(patch));
  }
  assert.equal(make({debounce_seconds:3600,queue_timeout_sec:3601}).debounce_seconds,3600);
  assert.equal(make({kind:"request",name:"digest",active_window:{start:t}}).active_window?.start,t);
});

test("승인된 앱과 담당의 업무라면 추가 위임 없이 새 호출 규칙을 켤 수 있다", () => {
  const spec = make();
  assert.equal(spec.enabled,true);
  assert.equal(spec.delay_seconds,0);
  assert.equal(editTrigger(spec,{ enabled:false },{ ...current, app:null, allowed:false }).enabled,false);
  assert.equal(editTrigger(spec,{ delay_seconds:45 },current).delay_seconds,45);
  assert.equal(make({kind:"request",name:"digest"}).kind,"request");
});
test("사건과 요청은 앱 이름과 선언한 제목으로 읽히고 지금 선언에 없으면 원래 값을 그대로 준다", () => {
  const label = (kind: "event"|"request", name: string, patch = {}) => signalCatalog({ ...current.app, ...patch }).label({ kind, name });
  assert.equal(label("event","posted"),"소식 · 등록");
  assert.equal(label("request","digest"),"소식 · 요약");
  assert.equal(label("request","posted"),"news · posted");
  assert.equal(label("event","removed"),"news · removed");
  // 발신 도구를 빼거나 이름을 비운 앱에서도 선언한 제목은 읽는다.
  assert.equal(label("event","posted",{ manifest:{ ...m,title:" ",permissions:{} } }),"news · 등록");
  assert.equal(label("event","posted",{ manifest:null }),"news · posted");
});
test("앱에서 선언한 점 구분 이름을 받고 입력과 신원을 섞지 않는다", () => {
  assert.equal(source({name:"task.overdue"}).name,"task.overdue");
  for (const name of [".bad","bad..event","bad.","bad.a b","task.__proto__"]) {
    assert.throws(() => source({name}));
  }
  assert.throws(() => source({fields:{"task.id":34}}));
  assert.throws(() => source({origin:{member:"other"}}));
});
test("사건의 선행 업무·비용과 중복 조건을 확인한다", () => {
  assert.throws(()=>make({kind:"request",name:"digest",depends_on:"audit"}),/사건/);
  const prior = make({depends_on:"audit",dedupe_fields:["channel"],dedupe_seconds:86400,max_depth:2,priority:4});
  assert.ok(matchTrigger(prior,source()));
  assert.ok(!matchTrigger(prior,source({fields:{other:true}})));
  for (const invalid of [{ depends_on:"collect" }, {depends_on:"off"}, {depends_on:"missing"}, {dedupe_seconds:1},
    {dedupe_fields:[]}, {dedupe_fields:["x","x"],dedupe_seconds:1}, {max_depth:9}, {max_depth:0}, {priority:11},
    {mapping:{x:"constructor"}}, {mapping:{agent_key:"channel"}}, {dedupe_fields:["x"],dedupe_seconds:0}]) {
    assert.throws(()=>make(invalid),JSON.stringify(invalid));
  }
});
test("한 사건의 선행 업무가 서로 기다리는 순환에 빠져도 별개 업무는 받는다",()=>{
  const cycle=[row(make({depends_on:"audit"}),"first"),row(make({duty:"audit",depends_on:"collect"}),"second")];
  const other={...row(make(),"third"),agent_key:"other"};
  const chosen=selectTargets("w",current.app,source(),[...cycle,other]);
  assert.deepEqual(chosen.map(x=>x.target.key),["third"]);
  assert.equal(selectTargets("w",current.app,source(),[...cycle,row(make({priority:8}),"wins")]).length,2);
});
test("사건 입력은 정한 항목만 옮긴다. 연쇄 최대 깊이는 이전 업무에서 좁힌 값을 지킨다",async () => {
  const { mappedFields, chainDecision } = await import("./work-trigger.js");
  const first=make({mapping:{place:"channel"},max_depth:2});
  assert.deepEqual(mappedFields(first,source()),{place:"공지"});
  assert.ok(!matchTrigger(first,source({fields:{urgent:true}})));
  const once=chainDecision(null,"worker",first);
  assert.deepEqual(once,{path:[["worker","collect"]],limit:2});
  assert.equal(chainDecision(once,"worker",first),null);
  const next=chainDecision(once,"other",make({max_depth:8}));
  assert.deepEqual(next,{path:[["worker","collect"],["other","collect"]],limit:2});
  assert.equal(chainDecision(next,"other",make({duty:"audit"})),null);
  assert.equal(chainDecision(once,"other",make({max_depth:1})),null);
});
test("구판 규칙을 그대로 저장하거나 읽어도 새 대기·재시도 설정을 추가하지 않는다", () => {
  const old = { ...mandatory, enabled:true, delay_seconds:9, retries:0, daily_limit:4, match:{} };
  const edited = editTrigger(old,{ delay_seconds:9 },current);
  assert.deepEqual(normalizedTiming(edited),{ delaySeconds:9, queueTimeoutSec:86400, backoff:10, retries:0 });
  assert.deepEqual(edited,old);
});
test("대기 기한과 첫 재시도 간격은 한쪽만 지정해도 다른 쪽의 기본값을 유지한다", () => {
  const queueOnly = make({ queue_timeout_sec:1 });
  const retryOnly = make({ retry_seconds:1 });
  assert.deepEqual(normalizedTiming(queueOnly),{ delaySeconds:0, queueTimeoutSec:1, backoff:10, retries:2 });
  assert.deepEqual(normalizedTiming(retryOnly),{ delaySeconds:0, queueTimeoutSec:86400, backoff:1, retries:2 });
  assert.equal(Object.hasOwn(queueOnly,"retry_seconds"),false);
  assert.equal(Object.hasOwn(retryOnly,"queue_timeout_sec"),false);
});
test("대기와 첫 재시도 간격의 최댓값을 허용하고 일일 한도만 바꿔도 시간 설정을 보존한다", () => {
  const original = make({ delay_seconds:86400, queue_timeout_sec:86400, retry_seconds:300, retries:0 });
  const edited = editTrigger(original,{ daily_limit:1 },current);
  assert.equal(edited.daily_limit,1);
  assert.deepEqual(normalizedTiming(edited),{ delaySeconds:86400, queueTimeoutSec:86400, backoff:300, retries:0 });
});
test("대기와 첫 재시도 간격은 범위 안의 정수 초만 저장할 수 있다", () => {
  for (const [key,max] of Object.entries({ queue_timeout_sec:86400, retry_seconds:300 })) {
    for (const n of [-1,0,max+1,1.5,null,"","2",true]) {
      assert.throws(() => editTrigger(make(),{ [key]:n },current),key + "=" + n);
    }
  }
});
test("권한을 재확인하다 일시 장애가 나도 접수한 규칙의 재시도 금지와 간격을 지킨다", async t => {
  const { itemsPool } = await import("../db/client.js");
  const { deliverSignals } = await import("./event-queue.js");
  const rows = [
    { id:"none", attempts:1, trigger_spec:make({ retries:0 }) },
    { id:"later", attempts:2, trigger_spec:make({ retry_seconds:23 }) },
  ];
  const finishes: unknown[][] = [];
  let starts = 0, failures = 0;
  t.mock.method(itemsPool,"query",async (sql: string, params: unknown[]) => {
    if (sql.startsWith("WITH ready AS")) {
      const next = rows.shift();
      return { rows:next ? [{ ...next, app_id:"news", sender:"u1", signal:source(), expires_at:new Date(Date.now()+60000) }] : [] };
    }
    if (sql.startsWith("UPDATE agent_event_queue SET state=")) {
      finishes.push(params);
      return { rows:[] };
    }
    failures++;
    throw new Error("비공개 오류 원문");
  });
  assert.equal(await deliverSignals(async () => { starts++; throw new Error(); }),2);
  assert.ok(failures>0);
  assert.equal(starts,0);
  assert.deepEqual(finishes,[
    ["none",1,"failed","unavailable",null,0],
    ["later",2,"queued","unavailable",null,46],
  ]);
});
test("선언과 할당이 있는 호출만 허용한다. 비용·권한·수신자는 설정으로 우회할 수 없다", () => {
  for (const patch of [{ name:"typo" }, { duty:"absent" }, { duty:"off" }, { kind:"request" }, { delay_seconds:-1 }, { delay_seconds:86401 },
    { retries:6 }, { daily_limit: 25 }, { callback:"dm" }, { actor:"other" }, { app:"other" }, { tools:["db"] }, { match:{ bad:[1] } }]) {
    assert.throws(() => make(patch), JSON.stringify(patch));
  }
  for (const c of [{ ...current, allowed:false }, { ...current, app:null }, { ...current, app:{...current.app,enabled:false} }]) {
    assert.throws(() => editTrigger(null, mandatory, c));
  }
});
test("동일 사건은 업무 하나에 한 번만, 다른 업무와 다른 웍스의 사건은 독립 처리한다", () => {
  const r = [row(make(),"a"),row(make({ delay_seconds:10 }),"b"),row(make({ duty:"audit" }),"c")];
  const one = selectTargets("ws1",current.app,source(),r);
  assert.equal(one.length,2);
  assert.equal(one[0].target.key,"a");
  assert.equal(new Set(one.map(x=>x.id)).size,2);
  assert.deepEqual(selectTargets("ws1",current.app,source(),r),one);
  assert.notEqual(selectTargets("ws2",current.app,source(),r)[0].id,one[0].id);
  assert.notEqual(selectTargets("ws1",{ ...current.app,installed_at:"next" },source(),r)[0].id,one[0].id);
  assert.equal(selectTargets("ws1",current.app,source(),r.map(t => ({...t,archived:true}))).length,0);
});
test("C06g 사용자의 발신 도구가 없어도 제품이 직접 보내는 내장 사건은 받는다. 업무 요청은 받지 않는다",()=>{
  for(const id of ["projects","company-brain","news"]) {
    const app={...current.app,id,manifest:{...m,id,permissions:{tools:[]}}};
    const event={...mandatory,app:id};
    const ask={...event,kind:"request",name:"digest"};
    assert.throws(()=>editTrigger(null,ask,{...current,app}));
    if(id==="news") {
      assert.throws(()=>editTrigger(null,event,{...current,app}));
      assert.throws(()=>selectTargets("w",app,source(),[]));
    } else {
      const spec=editTrigger(null,event,{...current,app});
      assert.equal(selectTargets("w",app,source(),[row(spec,"product")]).length,1);
      assert.throws(()=>editTrigger(null,{...event,name:"missing"},{...current,app}));
    }
  }
  const missing={...current.app,manifest:{...m,permissions:undefined}};
  assert.throws(()=>editTrigger(null,mandatory,{...current,app:missing}));
});
test("값과 자료형이 모두 일치하는 사건만 전달한다", () => {
  const t = make({ match:{channel:"공지",urgent:true} });
  assert.ok(matchTrigger(t,source()));
  assert.ok(!matchTrigger(t,source({ fields:{ channel:"공지",urgent:"true" } })));
  assert.ok(!matchTrigger(t,source({ fields:{} })));
  assert.ok(!matchTrigger({ ...t, enabled:false },source()));
  assert.throws(()=>source({ fields:{constructor:"bad"} }));
  assert.throws(()=>source({ reply:"another" }));
  assert.throws(()=>source({ fields:{ text:"x".repeat(5000) } }));
});
test("답을 요청하는 업무는 담당이 한 명일 때만 시작한다", () => {
  const request = make({ kind:"request",name:"digest" });
  const call = source({ kind:"request",name:"digest" });
  assert.throws(()=>selectTargets("ws1",current.app,call,[]));
  assert.throws(()=>selectTargets("ws1",current.app,call,[row(request,"a"),row({...request,duty:"audit"},"b")]));
  assert.equal(selectTargets("ws1",current.app,call,[row(request,"a")]).length,1);
});
