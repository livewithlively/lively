// npm run build 뒤 시험용 PostgreSQL에서 node src/org/collect/personal-rooms.pg-test.mjs.
// 프로젝트 공용 검사기는 ITEMS_DATABASE_URL, 단독 검사는 LVLY_TEST_PG를 쓴다.
// 임시 표 한 세트와 연결 하나만 사용한다. 실제 앱이나 외부 계정은 호출하지 않는다.
import assert from "node:assert/strict";
import { mock } from "node:test";
import pg from "pg";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const connectionString=process.env.LVLY_TEST_PG || process.env.ITEMS_DATABASE_URL;
if (!connectionString) throw new Error("시험용 DB가 필요합니다.");
if (typeof mock.module !== "function") {
  // Node 22의 모듈 대역은 이 시험에서만 사용한다.
  const flag="--experimental-test-module-mocks";
  if (process.execArgv.includes(flag)) throw new Error("시험용 모듈 대역을 지원하지 않는 Node 버전입니다.");
  const run=spawnSync(process.execPath,[flag,fileURLToPath(import.meta.url)],{stdio:"inherit"});
  if(run.error)throw run.error;
  process.exit(run.status??1);
}
const conn = new pg.Client({ connectionString });
const dist = new URL("../../../dist/", import.meta.url);
const moduleUrl = name => new URL(name+".js",dist);
const stub = (path,namedExports) => mock.module(moduleUrl(path),{namedExports});
const query = (sql,params) => conn.query(sql,params);
const itemsPool = {connect:async()=>({query,release:()=>{}}),query};
const unused=()=>{throw new Error("예정에 없는 외부 조회")};
const changes=[];
stub("db/client",{itemsPool});
stub("v6/content-audit",{auditOrgContent:async (...args)=>{changes.push(args)}});
stub("v6/mirror/mirror-source",{mirrorSourceV6:unused});
stub("v6/source-vis-policy",{pickRule:unused,sourceVisRules:unused});
stub("v6/visibility-axes",{axisOn:async()=>true});
stub("v6/derived-visibility",{derivedEnforced:unused,reconcileDerivedVisibility:unused});
const connection={provider:"chatgpt",scan:{ok:true},connectors:[{app:"slack",status:"connected"}]};
stub("org/store/member-ai-connectors",{
  chatgptCollectEnabled:async()=>true,memberAiConnectorsAllowed:async()=>true,
  listMemberAiConnectors:async({provider})=>provider==="chatgpt"?[connection]:[],
});
stub("org/store/connect-pref",{loadAiOffRows:unused,lockAiCollectionAllowed:unused});
stub("org/tenant-context",{currentTenant:()=>({id:"TEST"}),perTenantState:init=>{const v=init();return ()=>v}});
stub("org/collect/collect-schedule",{memberUser:id=>({userId:id})});
stub("org/store/members",{listMembers:async()=>(await query("SELECT * FROM org_member")).rows});
stub("terminal/direct-collect-seat",{directCollectionAvailable:()=>true});
stub("terminal/member-ai-connector-probe",{probeMemberAiConnectors:async()=>({record:connection})});
const runs=[];
stub("terminal/collect-run",{
  startCollectRun:async(user,options)=>{
    assert.equal(user.userId,"me");
    runs.push(options);
    if(options.mode==="listing") await query("UPDATE collect_unit_member SET verified_at=now(),seen_at=now()");
    return {runId:12,model:"direct"};
  },
  readCollectRun:async()=>({state:"done",ingest:{state:"done",mode:"listing",listed:6}}),
});
const calls=[];
let link={phase:"idle"},offline=false;
stub("capabilities/delivery/managed-cp",{
  resolveCpTarget:async({userId})=>({userId}),
  callCp:async(target,path,b)=>{
    calls.push(b.action);
    assert.equal(path,"/api/tenant/personal");
    if(offline)throw Error("unreachable");
    if(b.action==="invite")link={phase:"waiting",direct:true};
    if(b.action==="disconnect")link={phase:"idle"};
    return {on:true,...link};
  },
});
stub("log",{logger:{warn:unused}});
const {commitRooms}=await import(moduleUrl("org/collect/personal-room-store"));
const {roomChoices}=await import(moduleUrl("org/collect/personal-scope"));
const {loadUnits,storeUnitItems}=await import(moduleUrl("org/collect/unit-store"));
await conn.connect();
try {
  await query(`
    SET search_path=pg_temp;
    CREATE TEMP TABLE org_runtime_config (
      id int PRIMARY KEY, collect_chatgpt_enabled boolean, visibility_axes jsonb, personal_liv_member text, personal_liv_provider text,
      personal_liv_source_provider text, personal_liv_sources int[] DEFAULT '{}',personal_liv_added int[] DEFAULT '{}',
      personal_liv_cursor bigint DEFAULT 0,personal_liv_checked timestamptz,personal_liv_rule text,
      personal_liv_saved_rule text,personal_liv_channel text,personal_liv_scope_id uuid
    );
    CREATE TEMP TABLE org_member(id text PRIMARY KEY,kind text DEFAULT 'human',state text DEFAULT 'active');
    CREATE TEMP TABLE source(id bigint PRIMARY KEY, external_system text);
    CREATE TEMP TABLE collect_unit(
      id int PRIMARY KEY, app text DEFAULT 'slack', instance text DEFAULT 'T01',ref text,
      name text,kind text DEFAULT 'channel',parent_id int, route text DEFAULT 'member_ai',collector_id int,
      connector text DEFAULT 'Slack',state text DEFAULT 'candidate',cursor jsonb,read_at timestamptz,read_by text,
      last_item_at timestamptz,interval_sec int,description text,meta jsonb,visibility text DEFAULT 'all',owner_member text,
      next_at timestamptz,interval_auto boolean DEFAULT true,sched jsonb,created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),updated_by text
    );
    CREATE TEMP TABLE collect_unit_member(
      unit_id int,member_id text,priority int DEFAULT 1,via text DEFAULT 'listing',
      added_at timestamptz DEFAULT now(),seen_at timestamptz DEFAULT now(),verified_at timestamptz DEFAULT now(),
      ai boolean DEFAULT true,seen_via text[] DEFAULT '{chatgpt}'
    );
    CREATE TEMP TABLE collect_unit_reader (unit_id int,collector_id int,priority int,added_at timestamptz,verified_at timestamptz);
    CREATE TEMP TABLE collect_unit_source(unit_id int,source_id bigint,audience boolean);
    INSERT INTO org_runtime_config(id, personal_liv_provider) VALUES(1,'chatgpt');
    INSERT INTO source VALUES(11,'slack'),(12,'gmail');
    INSERT INTO org_member(id) VALUES('me');
    INSERT INTO collect_unit(id,ref,name,kind) VALUES
      (1,'C000001','출시','channel'),(2,'G000002','일정','private_channel'),(3,'C000003','기존','channel'),
      (4,'C000004','liv-00000000','channel'),(5,'D000005','개인 메시지','dm'),(6,'C000006','다른 사람','channel');
    UPDATE collect_unit SET visibility='me',owner_member='me',state='active',interval_sec=700 WHERE id=3;
    INSERT INTO collect_unit_member(unit_id,member_id) SELECT id,CASE WHEN id=6 THEN 'other' ELSE 'me' END FROM collect_unit;
  `);
  const since=new Date(0);
  const rooms=()=>loadUnits(itemsPool);
  const shown=roomChoices(await rooms(),"me","chatgpt",since);
  assert.deepEqual(shown.map(u=>u.id).sort(),[1,2,3]);
  const choose=(ids,extra={})=>commitRooms("me",{ids,shown,since,expires:Date.now()+60000,provider:"chatgpt",direct:true,...extra});
  const active=async()=> (await rooms()).filter(u=>u.state==="active").map(u=>u.id).sort();
  const cfg=async()=>(await query("SELECT * FROM org_runtime_config WHERE id=1")).rows[0];
  for (const ids of [[],[1,1],[1,4],[2,5],[1,6]]) assert.equal(await choose(ids),false);
  for (const extra of [{provider:"claude"},{expires:Date.now()-1}]) assert.equal(await choose([1],extra),false);
  await query("UPDATE collect_unit_member SET verified_at=NULL WHERE unit_id=2");
  assert.equal(await choose([1,2]),false);
  await query("UPDATE collect_unit_member SET verified_at=now() WHERE unit_id=2; UPDATE collect_unit SET name='변경' WHERE id=2");
  assert.equal(await choose([1,2]),false);
  await query("UPDATE collect_unit SET name='일정' WHERE id=2; INSERT INTO org_member(id) VALUES('other')");
  assert.equal(await choose([1,2]),false);
  await query("UPDATE org_member SET state='inactive' WHERE id='other'");
  assert.deepEqual(await active(),[3]);
  assert.equal(changes.length,0);
  console.log("PASS expired review, participant, provider, DM, revoked access and membership changes");
  // 읽기 설정의 늦은 오류로 앞서 쓴 동의 기록까지 되돌아가는지 확인한다.
  await query("ALTER TABLE collect_unit ADD CONSTRAINT partial_write CHECK(id<>2 OR state='candidate')");
  await assert.rejects(choose([1,2]),{code:"23514"});
  assert.deepEqual((await cfg()).personal_liv_sources,[]);
  assert.deepEqual(await active(),[3]);
  await query("ALTER TABLE collect_unit DROP CONSTRAINT partial_write");
  console.log("PASS transaction rollback after a late write failure");
  assert.ok(await choose([2,1,3]));
  const units=await rooms();
  assert.deepEqual(await active(),[1,2,3]);
  for (const r of units.filter(u=>[1,2].includes(u.id)))
    assert.deepEqual([r.visibility,r.owner_member,r.interval_sec,r.interval_auto],["me","me",300,false]);
  assert.equal(units.find(u=>u.id===3).interval_sec,700);
  assert.deepEqual((await cfg()).personal_liv_added.sort(),[1,2]);
  assert.equal(Number((await cfg()).personal_liv_cursor),11);
  const originalScope=(await cfg()).personal_liv_scope_id;
  assert.ok(originalScope,"자료 수집 동의마다 이전 대화를 구별할 번호가 필요하다");
  await query("INSERT INTO source VALUES(15,'slack')");
  assert.ok(await choose([2]));
  assert.deepEqual(await active(),[2,3]);
  assert.notEqual((await cfg()).personal_liv_scope_id,originalScope);
  assert.deepEqual((await cfg()).personal_liv_sources,[2]);
  assert.equal(Number((await cfg()).personal_liv_cursor),11);
  console.log("PASS selected channels private, cadence, history and cursor across channel changes");
  await query("UPDATE org_runtime_config SET personal_liv_member='me', personal_liv_channel='channel'");
  assert.equal(await choose([1]),false);
  assert.equal(await commitRooms("other",null),false);
  assert.ok(await commitRooms("me",null));
  assert.deepEqual((await cfg()).personal_liv_sources,[]);
  assert.deepEqual(await active(),[3]);
  assert.equal(changes.length,3);
  console.log("PASS disconnect stops only newly enabled rooms and retains prior settings");
  //  실제 화면이 주고받는 차례대로 실행한다. 외부 AI와 계정 서버만 대역으로 둔다.
  const {personalAction,personalEvidence}=await import(moduleUrl("terminal/personal-liv"));
  const act=(action,more={})=>personalAction("me",{action,provider:"chatgpt",consent:true,...more});
  assert.equal((await personalAction("other",{action:"status"})).on,false);
  assert.equal((await act("prepare")).provider,"chatgpt");
  assert.ok((await act("invite")).error);
  assert.equal(calls.includes("invite"),false);
  const start=await act("findRooms");
  assert.equal(start.listing.phase,"checking");
  let listed;
  for (let i=0;i<65;i++){
    await new Promise(r=>setTimeout(r,100));
    listed=(await act("roomStatus")).listing;
    if(!["checking","listing"].includes(listed.phase))break;
  }
  assert.equal(listed.phase,"choose",listed.error);
  assert.deepEqual(listed.rooms.map(r=>r.id).sort(),[1,2,3]);
  assert.deepEqual(runs,[{provider:"chatgpt",app:"slack",mode:"listing",channelsOnly:true}]);
  const selection={ids:[1,2],review:listed.review};
  assert.ok((await act("selectRooms",{...selection,consent:false})).error);
  assert.ok((await act("selectRooms",{...selection,review:"stale"})).error);
  assert.equal((await act("selectRooms",selection)).sourceCount,2);
  assert.equal((await act("invite")).phase,"waiting");
  assert.equal((await cfg()).personal_liv_member,"me");
  assert.deepEqual(runs[1],{provider:"chatgpt",app:"slack",mode:"collect",dueOnly:true});
  link={phase:"active",channel:"CAPPROVED",sender:"UAPPROVED"};
  assert.equal((await act("status")).phase,"active");
  assert.equal((await cfg()).personal_liv_channel,"CAPPROVED");
  console.log("PASS provider, listing, consent, first collect, invite and confirmation via personalAction");
  // 선택 내역과 실제 원문에 표시된 회사·채널이 모두 같을 때만 질문과 제안의 근거로 쓴다.
  stub("v6/source-store",{sourceVisWhere: async() => "s.id<>108"});
  await query(`
    ALTER TABLE source ADD COLUMN external_id text, ADD COLUMN parent_external_id text, ADD COLUMN external_instance text DEFAULT 'T01',
      ADD COLUMN fields jsonb DEFAULT '{}', ADD COLUMN lifecycle text DEFAULT 'active',
      ADD COLUMN occurred_at timestamptz DEFAULT now(), ADD COLUMN updated_at timestamptz DEFAULT now(),
      ADD COLUMN body_md text DEFAULT '홍보는 이번 금요일이에요.';
    INSERT INTO source(id,external_system,external_id) SELECT n,'slack','C000001:'||n FROM generate_series(101,109) n;
    INSERT INTO collect_unit_source SELECT 1,n,true FROM generate_series(101,109) n;
    UPDATE source SET external_instance='T02' WHERE id=102;
    UPDATE source SET external_id='C000003:103' WHERE id=103;
    UPDATE source SET fields='{"container_ref":"C000003"}' WHERE id=104;
    UPDATE source SET fields='{"author_is_bot":true}' WHERE id=105;
    UPDATE source SET fields='{"container_name":"liv-12ab34cd"}' WHERE id=106;
    UPDATE source SET lifecycle='removed' WHERE id=107;
    UPDATE source SET fields='{"container_ref":"C000001","container_name":"출시","author_external_id":"UAPPROVED"}' WHERE id=109;
  `);
  await query("UPDATE source SET external_id='C000001:1798760000.001001' WHERE id=101");
  const { replyRooms, confirmReplyRead } = await import(moduleUrl("org/collect/personal-refresh"));
  const request = {member:"me",provider:"chatgpt",expiresAt:Date.now()+25000,scope:(await cfg()).personal_liv_scope_id, channel:"CAPPROVED"};
  const clicked = {...request, sources:[101]};
  const idsNow = async input => (await replyRooms(conn,input)).map(x=>x.id).sort();
  assert.deepEqual(await idsNow(request),[1,2]);
  assert.deepEqual(await idsNow(clicked),[1]);
  for (const diff of [
    {member:"other"}, {provider:"claude"}, {scope:originalScope}, {channel:"COTHER"},
    {sources:[]}, {sources:[101,102]}, {sources:[103]}, {sources:[104]}, {sources:[101,999]},
  ]) assert.deepEqual(await idsNow({...request,...diff}),[],JSON.stringify(diff));
  const { replyPlan } = await import(moduleUrl("org/collect/personal-refresh"));
  const now = Date.now();
  const assigned = (await rooms()).map(u=>({...u,from_collector:false,next_at:new Date(now+144000).toISOString()}));
  const guards = new Map(assigned.map(u => [u.id, false]));
  const target = await replyRooms(conn,clicked);
  const immediate = replyPlan(clicked,target,assigned,guards,now);
  assert.deepEqual(immediate.units.map(u=>[u.id,u.noLinks,!!u.proof]),[[1,true,false]]);
  const originals=[{thread:"1798760000.001001",ts:"1798760000.001001"}];
  assert.deepEqual(immediate.units[0].originals,originals);
  assert.deepEqual(immediate.links,[]);
  assert.equal(immediate.units[0].previousCheckSec, Math.floor(now/1000)+144);
  assert.doesNotMatch(immediate.prompt,/G000002|C000003|C000004|D000005|C000006/);
  const behind = assigned.map(u=>({...u,cursor:{ts:String(Math.floor(now/1000)-8*86400)+".000000",span:86400}}));
  assert.equal(replyPlan(clicked,target,behind,guards,now),null,"지난주 구간의 완료를 오늘까지 확인한 것으로 보지 않는다");
  const candidates = Array.from({length:7}, (_,i)=>({
    ...(i<6?behind:assigned).find(u=>u.id===1), id:i+1,ref:"C10000"+i,ready:true,
  }));
  const many = replyPlan(request,candidates,candidates,new Map(candidates.map(u=>[u.id,false])),now);
  assert.deepEqual(many?.units.map(u=>u.id),[7],"지난 구간만 볼 수 있는 여섯 곳이 일곱 번째 채널을 가리지 않는다");
  assert.equal(replyPlan(clicked,target,assigned,new Map(),now),null);
  assert.equal(replyPlan(clicked,target,assigned,new Map([[1,true]]),now),null);
  assert.equal(replyPlan(clicked,target.map(r=>({...r,ready:false})),assigned,guards,now),null);
  assert.equal(replyPlan(clicked,target,assigned.map(u=>({...u,instance:"T02"})),guards,now),null);
  assert.deepEqual(replyPlan(request,await replyRooms(conn,request),assigned,guards,now).units.map(u=>u.id).sort(),[1,2]);
  const room = {id:1,ref:"C000001",app:"slack",instance:"T01",kind:"channel",noLinks:true,until:null,originals};
  assert.equal(await confirmReplyRead(conn,clicked,[room]),true);
  assert.equal(await confirmReplyRead(conn,request,[room]),false);
  assert.equal(await confirmReplyRead(conn,clicked,[{...room,originals:undefined}]),false);
  assert.equal(await confirmReplyRead(conn,clicked,[{...room,originals:[{thread:"1798760000.003210",ts:"1798760000.003210"}]}]),false);
  assert.equal(await confirmReplyRead(conn,clicked,[room,room]),false);
  for (const patch of ["external_id='C000001:xx'", "external_id='C000001:1798760000.003210'",
                       "parent_external_id='C000002:1798750000.003210'","fields='{\"thread_ts\":\"bad\"}'"]) {
    await query("BEGIN");
    await query("UPDATE source SET "+patch+" WHERE id=101");
    assert.equal(await confirmReplyRead(conn,clicked,[room]),false,patch);
    await query("ROLLBACK");
  }
  await query("BEGIN");
  await query("UPDATE source SET parent_external_id='C000001:1798750000.003210' WHERE id=101");
  const replies=replyPlan(clicked,await replyRooms(conn,clicked),assigned,guards,now);
  assert.deepEqual(replies.units[0].originals,[{thread:"1798750000.003210",ts:originals[0].ts}]);
  await query("ROLLBACK");
  assert.equal(await confirmReplyRead(conn,{...clicked,expiresAt:Date.now()-1},[room]),false);
  for(const diff of [{ref:"C000003"},{instance:"T02"},{app:"gmail"},{kind:"private_channel"},{proof:true},{noLinks:false},{until:Math.floor(now/1000)-600}])
    assert.equal(await confirmReplyRead(conn,clicked,[{...room,...diff}]),false);
  await query("BEGIN");
  await query("UPDATE collect_unit SET next_at=now()+interval '120 seconds',sched='{ \"why\": \"interval\" }' WHERE id=1");
  assert.equal((await replyRooms(conn,clicked))[0].ready,true);
  const {leaseUnits,releaseRunLeases}=await import(moduleUrl("org/collect/unit-schedule"));
  assert.equal(await leaseUnits([1],"failed-start",Date.now()+900000),1);
  assert.equal((await replyRooms(conn,clicked))[0].ready,false);
  assert.equal(await releaseRunLeases("failed-start"),1);
  assert.equal((await replyRooms(conn,clicked))[0].ready,false,"실행 거절 직후에는 다시 요청하지 않는다");
  await query("UPDATE collect_unit SET sched='{ \"why\": \"retry\" }' WHERE id=1");
  assert.equal((await replyRooms(conn,clicked))[0].ready,false);
  await query("UPDATE collect_unit SET sched='{ \"why\": \"interval\", \"lease\":{} }' WHERE id=1");
  assert.equal((await replyRooms(conn,clicked))[0].ready,false);
  assert.equal(await confirmReplyRead(conn,clicked,[room]),true,"시작 직전에는 자기 실행이 잡은 예약이 있다");
  await query("ROLLBACK");
  for (const sql of [
    "UPDATE org_runtime_config SET personal_liv_scope_id=gen_random_uuid()",
    "UPDATE org_runtime_config SET personal_liv_sources='{2}'",
    "UPDATE org_runtime_config SET visibility_axes='{ \"source\":false }'",
    "UPDATE collect_unit SET name='liv-abcdef01' WHERE id=1",
    "UPDATE collect_unit SET state='excluded' WHERE id=1",
    "UPDATE collect_unit SET visibility='all' WHERE id=1",
    "UPDATE collect_unit_member SET ai=false WHERE unit_id=1",
    "UPDATE collect_unit_member SET seen_via='{claude}' WHERE unit_id=1",
    "UPDATE collect_unit_source SET audience=false WHERE source_id=101",
    "INSERT INTO org_member(id) VALUES('another-person')",
  ]) {
    await query("BEGIN");
    await query(sql);
    assert.equal(await confirmReplyRead(conn,clicked,[room]),false,sql);
    await query("ROLLBACK");
  }
  await query("UPDATE source SET external_id='C000001:101' WHERE id=101");
  console.log("PASS pre-reply refresh confines source channels and rechecks membership and consent before launch");
  const evidence = async (...args) => (await personalEvidence("me", "CAPPROVED", 0, ...args)).map(r=>r.id).sort((a,b)=>a-b);
  assert.deepEqual(await evidence(),[101,109]);
  assert.deepEqual(await evidence([101,102,103,104,105,106,107,108,109]),[101,109]);
  assert.deepEqual(await evidence(undefined,"홍보"),[101,109]);
  const own=await personalEvidence("me","CAPPROVED",0,[101,109],undefined,"UAPPROVED");
  assert.equal(own[1].mine,true);
  assert.ok(!own[0].mine);
  assert.ok(!JSON.stringify(own).includes("UAPPROVED"));
  assert.ok(!(await personalEvidence("me","CAPPROVED",0,[109],undefined,"UOTHER"))[0].mine);
  // 첫 묶음을 기다리는 동안 그 뒤에 해결 소식이 와도 가장 최근 글을 같이 본다.
  await query(`INSERT INTO source(id,external_system,external_id) SELECT n,'slack','C000001:'||n FROM generate_series(201,250) n;
    INSERT INTO collect_unit_source SELECT 1,n,true FROM generate_series(201,250) n;`);
  const range=await evidence();
  assert.ok(range.includes(101)&&range.includes(250));
  assert.ok(range.length<=36);
  console.log("PASS owner, channel, organization, source metadata, visibility, latest context and active version agree");
  // 제안 다음에 도착한 글을 작성 시각으로 찾는다. 저장 순서와 채널 이름은 판단에 쓰지 않는다.
  await query(`
    BEGIN;
    UPDATE source SET occurred_at=now()-interval '2 hours' WHERE id IN (101,109);
    UPDATE source SET occurred_at=now()-interval '3 hours' WHERE id>=201;
    INSERT INTO source(id,external_system,external_id,fields,occurred_at) VALUES
      (90,'slack','C000001:90','{"container_name":"출시"}',now()-interval '1 hour'),
      (110,'slack','G000002:110','{"container_name":"출시"}',now()-interval '2 hours'),
      (111,'slack','G000002:111','{"container_name":"출시"}',now()-interval '1 hour');
    INSERT INTO collect_unit_source VALUES (1,90,true),(2,110,true),(2,111,true);
  `);
  const updates=ids=>evidence({proposal:ids});
  assert.deepEqual(await evidence([101,109]),[101,109]);
  assert.deepEqual(await updates([101,109]),[90,101,109]);
  assert.deepEqual(await updates([110]),[110,111]);
  assert.deepEqual(await updates([101,109,110]),[90,101,109,110,111]);
  assert.deepEqual(await updates([107]),[]);
  // 두 근거 사이에 쓴 답글이 늦게 도착하거나 밀리초까지 같은 경우도 반영한다.
  await query("UPDATE source SET parent_external_id='C000001:101' WHERE id=90");
  await query("UPDATE source SET occurred_at=now() WHERE id=109");
  assert.deepEqual(await updates([101,109]),[90,101,109]);
  await query("UPDATE source SET occurred_at=now()-interval '1 hour' WHERE id IN (101,109)");
  assert.deepEqual(await updates([101,109]),[90,101,109]);
  await query("UPDATE source SET occurred_at=now()-interval '2 hours' WHERE id IN (101,109)");
  await query(`UPDATE source SET parent_external_id='C000001:109' WHERE id=90;
    UPDATE source SET occurred_at=now()+id*interval '1 second' WHERE id>=201;`);
  const busy=await updates([101,109]);
  assert.equal(busy.length,10);
  assert.ok(busy.includes(90)&&busy.includes(250)&&!busy.includes(201));
  // 최근에 채널에 따로 올린 취소 공지가 다른 글의 답글이나 긴 논의에 밀리지 않는다.
  await query("UPDATE source SET parent_external_id='C000001:999' WHERE id BETWEEN 201 AND 249");
  const otherReplies=await updates([101,109]);
  assert.ok(otherReplies.includes(250)&&otherReplies.includes(90));
  await query("UPDATE source SET parent_external_id='C000001:109' WHERE id BETWEEN 201 AND 249");
  const ownReplies=await updates([101,109]);
  assert.ok(ownReplies.includes(250)&&ownReplies.includes(249));
  await query("UPDATE collect_unit_member SET verified_at=NULL WHERE unit_id=1");
  assert.deepEqual(await updates([101,109,110]),[110,111]);
  await query("ROLLBACK");
  console.log("PASS button includes recent updates and thread corrections only in authorized original rooms");
  const late=async (unitId,ref,provider="chatgpt")=>storeUnitItems(unitId,
    [{provenance:{external_id:ref+":123.456"},container_ref:ref,body:"변경 뒤 도착한 글"}],
    {member:"me",personalProvider:provider});
  assert.equal((await late(1,"C000001","claude")).refused,1);
  await query("UPDATE collect_unit_member SET verified_at=NULL WHERE unit_id=1");
  assert.equal((await late(1,"C000001")).refused,1);
  await query("UPDATE collect_unit_member SET verified_at=now() WHERE unit_id=1");
  const startEdit=await act("findRooms");
  assert.equal(startEdit.listing?.phase,"checking");
  for (let i=0;i<65;i++){
    await new Promise(r=>setTimeout(r,100));
    listed=(await act("roomStatus")).listing;
    if(!["checking","listing"].includes(listed.phase))break;
  }
  assert.equal(listed.phase,"choose",listed.error);
  const update={ids:[2,3],review:listed.review};
  link.channel="CDIFFERENT";
  assert.ok((await act("selectRooms",update)).error);
  assert.deepEqual((await cfg()).personal_liv_sources,[1,2]);
  link.channel="CAPPROVED";
  await query("UPDATE org_runtime_config SET personal_liv_rule='기한 바뀔 때'");
  const changed=await act("selectRooms",update);
  assert.equal(changed.phase,"active");
  assert.deepEqual(changed.selected,[2,3]);
  assert.equal((await cfg()).personal_liv_rule,"기한 바뀔 때");
  assert.equal((await cfg()).personal_liv_channel,"CAPPROVED");
  assert.deepEqual(await active(),[2,3]);
  assert.deepEqual((await cfg()).personal_liv_added,[2]);
  assert.equal(calls.filter(c=>c==="invite").length,1);
  assert.ok((await act("selectRooms",update)).error);
  assert.deepEqual(await evidence(),[]);
  assert.equal((await late(1,"C000001")).refused,1);
  console.log("PASS change consent on active channel, reject late reads and stale saves, retain rules, never reinvite");
  await query("INSERT INTO org_member(id) VALUES('second')");
  assert.equal((await late(2,"G000002")).refused,1);
  assert.equal((await personalAction("second",{action:"disconnect"})).on,false);
  assert.equal((await act("status")).statusUnavailable,true);
  await query("DELETE FROM org_member WHERE id='second'");
  offline=true;
  assert.equal((await act("status")).statusUnavailable,true);
  await query("INSERT INTO org_member(id) VALUES('second')");
  const stopped=await act("disconnect");
  await query("DELETE FROM org_member WHERE id='second'");
  assert.equal(stopped.phase,"blocked");
  assert.equal((await cfg()).personal_liv_member,null);
  assert.deepEqual(await active(),[3]);
  offline=false;
  for(const action of ["status","code","status"]) {
    assert.equal((await act(action)).phase,"blocked");
    assert.equal((await cfg()).personal_liv_member,null);
  }
  assert.equal((await act("disconnect")).phase,"idle");
  assert.equal((await act("status")).phase,"idle");
  assert.equal((await late(2,"G000002")).refused,1);
  // 3번은 사용자가 원래 쓰던 다른 연결이 있어 active인 상태다. 해제한 리브의 읽기는 받지 않는다.
  assert.equal((await late(3,"C000003")).refused,1);
  console.log("PASS disconnect without network stops local reads and old links cannot reactivate");
} finally {
  await conn.end();
}
