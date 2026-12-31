import { policyWorld, D } from "./test-world.mjs";

await policyWorld("session_runs", async ({ W1, W2, inW, sql, own, chk, scopes, mintToken, rest, callIt, define, ensureDefaultAgent, open, P }) => {
  const { observeInput, observeRestore, observeTransfer, applyNotice, sessionPurpose, recordEntry } = await import(D+"/agent-runtime/session-ledger.js");
  const { conversationPlan } = await import(D+"/agent-runtime/admission.js");
  const { readGuide } = await import(D+"/agent-runtime/guide-store.js");
  const { attachSessionAgent } = await import(D+"/v6/record/session-agent.js");
  const { sessionChoices } = await import(D+"/terminal/opening.js");
  const auth = async (id, w=W1) => (await inW(w,()=>mintToken({ userId:id, memberId:id, scopes, label:"device-cli" },"pgt"))).token;
  const [owner,other,there]=await Promise.all([auth("u1"),auth("u2"),auth("u1",W2)]);
  const me="u1", session="box-u1-12345678";
  const state={id:session,owner:me,harness:"claude",node_id:null,invites:[],project_id:null,kind:"human",app_id:null,incognito:false,read_only:false};
  const submit=(event,o={})=>inW(W1,()=>observeInput({...state,...o},event));
  const post=(notice)=>inW(W1,()=>applyNotice(session,me,notice));
  const runs=async(tok=owner,w=W1,where=session)=>{
    const r=await rest(tok,"GET","/api/ui/session-runs?session="+where,undefined,w);
    if(r.status!==200)throw Error("이력 조회 "+r.status+" "+JSON.stringify(r.json).slice(0,200));
    return r.json.runs;
  };
  const entry=async (sessionId,source,parent) => inW(W1,async()=>{
    const guide=await readGuide();
    const decision=conversationPlan({workspaceId:W1,sessionId,member:me,agentKey:null,source,harness:"claude",node:null,guide,revision:guide.revision});
    if(!decision.ok)throw Error(decision.code);
    await recordEntry(decision.plan,parent);
    return sessionPurpose(sessionId,me);
  });
  let bad=0;
  for(const raw of [{hooks:[""]},{identity:"admin"},{hooks:{list:["one"]}},{apps:[2]},null]){
    try{sessionChoices(raw);}catch{bad++;}
  }
  chk("세션 설정은 항목·빈 목록·미지정을 가른다",bad===5&&sessionChoices(undefined)===undefined&&sessionChoices({hooks:[]}).hooks.length===0);
  chk("도구를 고르지 않은 대화와 도구를 사용하지 않기로 한 대화를 나눈다",
    sessionChoices({tools:[]}).tools.length===0 && sessionChoices({tools:["run_settings"]}).tools[0]==="run_settings");
  let arbitrary=0;
  for(const v of [["*"],["session_*"],[""],["abc\n123"],[1]]) { try{sessionChoices({tools:v});}catch{arbitrary++;} }
  chk("목록 밖 도구를 포괄하는 이름이나 잘못된 입력은 거절한다",arbitrary===5);
  chk("세션별 최초 경로에서 목적 선택",await entry(session,"project")==="conversation");
  // 위탁은 실행기에 직접 넣은 안내와 세션 훅의 안내가 겹치지 않아야 한다.
  const delegated="box-u1-55aa44bb";
  await sql(W1,`INSERT INTO org_task(requester,prompt,harness,status,session_id) VALUES($1,'시험','claude','running',$2)`,[me,delegated]);
  chk("위탁을 실제로 맡긴 사람의 세션만 이미 받은 안내를 건너뛴다",
    await inW(W1,()=>sessionPurpose(delegated,me))===null &&
    await inW(W1,()=>sessionPurpose(delegated,"u2"))==="conversation" &&
    await inW(W2,()=>sessionPurpose(delegated,me))==="conversation");
  chk("프로젝트가 없는 직접 실행도 일반 대화의 안내를 받는다",
    await inW(W1,()=>sessionPurpose("cli-local-127355abc",me))==="conversation");
  await Promise.all([submit("no1",{incognito:true}),submit("no2",{read_only:true}),submit("no3",{harness:"shell"})]);
  chk("기록하지 않는 대화와 셸은 실행을 만들지 않는다",(await runs()).length===0);
  await Promise.all([submit("first"),submit("first"),submit("first")]);
  const a=await runs();
  chk("시작 판정의 출처와 목적만 남기고 안내 원문·도구 이름은 기록하지 않는다",
    a[0]?.settings?.purpose==="conversation" && a[0]?.settings?.sources?.harness==="session" &&
    a[0].settings.sources?.workspaceGuide==="product" && !/필요한 맥락|확인한 결과|knowledge_get/.test(JSON.stringify(a[0].settings)),a[0]?.settings);
  chk("실제 동시 요청 세 건은 실행 하나, 구간 하나",a.length===1&&a[0].segments.length===1&&a[0].source==="project"&&a[0].identity==="member"&&a[0].supplements===0);
  chk("같은 구성원 번호의 다른 웍스와 같은 웍스의 다른 구성원은 읽지 못한다",
    (await runs(other)).length===0&&(await runs(there,W2)).length===0);
  const m=await callIt(owner,"session_runs",{session});
  chk("API와 도구가 같은 실행을 응답하며 원문·계정·권한을 노출하지 않는다",m.ok&&m.json.runs[0].run===a[0].run&&!/prompt|account|credential|tools/.test(m.text));
  chk("실행 상세의 설정 출처도 두 입구에서 같다",!!a[0]?.settings && JSON.stringify(m.json?.runs?.[0]?.settings)===JSON.stringify(a[0].settings));
  await submit("supplement");await post({action:"phase",phase:"waiting",event:"supplement"});await submit("approved");
  let r=await runs();
  chk("승인·보충은 실행 수를 늘리지 않는다",r.length===1&&r[0].approvals===1&&r[0].supplements===1&&r[0].segments.length===1);
  await post({action:"move",event:"move1",node:"next",harness:"claude"});
  await post({action:"retry",event:"retry1",node:"next",harness:"codex"});
  await post({action:"phase",phase:"idle",event:"first"});
  r=await runs();
  chk("이동과 재시도는 구간만 늘리고 뒤늦은 종료를 버린다",r.length===1&&r[0].state==="running"&&r[0].segments.length===3&&r[0].segments[2].harness==="codex");
  await post({action:"phase",phase:"idle",event:"retry1",bg:0});
  await submit("first");
  r=await runs();
  chk("종료한 입력을 재전송해도 첫 실행을 다시 열지 않는다",r.length===1&&r[0].state==="done"&&r[0].segments.every(x=>x.ended_at));
  await submit("next"); await submit("new-audience",{invites:["u2"]});
  r=await runs();
  chk("독립 요청과 공개 대상이 바뀐 요청은 별개 실행이다",r.length===3&&r[1].state==="interrupted"&&r[2].run===a[0].run);
  await post({action:"cancel"}); await post({action:"failed"});
  chk("먼저 결정된 종료 사유를 유지한다",(await runs())[0].state==="cancelled");
  await define(W1,{key:"a2",name:"새 담당",sponsor_member:"sp",charter_md:"업무",requesters:[{kind:"all"}]});
  await inW(W1,()=>attachSessionAgent(session,me,"a2"));
  await submit("a2");
  const parent=(await runs())[0];
  const child="box-u1-90123456";
  await entry(child,"cli",session);await submit("fork",{id:child});
  const fork=(await runs(owner,W1,child))[0];
  chk("담당 변경은 과거 이력을 바꾸지 않고 분기는 부모 실행 번호를 유지한다",parent.agent==="a2"&&a[0].agent!=="a2"&&fork.parent===parent.run&&fork.run!==parent.run);
  const byAgent=await rest(owner,"GET","/api/ui/session-runs?agent=a2",undefined,W1);
  const byTool=await callIt(owner,"session_runs",{agent:"a2"});
  const byStranger=await rest(other,"GET","/api/ui/session-runs?agent=a2",undefined,W1);
  chk("실제 담당을 고르면 본인이 볼 수 있는 그 담당의 실행만 조회한다",
    byAgent.status===200 && byTool.ok && byAgent.json.runs.some(r=>r.run===parent.run) &&
    byAgent.json.runs.every(r=>r.agent==="a2") && byTool.json.runs.every(r=>r.agent==="a2") &&
    byStranger.status===200 && byStranger.json.runs.length===0);
  const moving = {workspace:W1,run:session,conversation:session,attempt:"1",identity:me,account:"own",
    audience:"private",harness:"claude",place:{kind:"central"}};
  const moved = {...moving,attempt:"2",place:{kind:"node",id:"best"}};
  const m1 = {from:moving,to:moved,id:"go",created:Date.now()+500,stage:"running"};
  const transfer = data => inW(W1,()=>observeTransfer(data));
  await transfer({...m1,stage:"starting"});await transfer({...m1,created:1});
  await transfer({...m1,to:{...moved,identity:"u2"}});
  chk("확정 전·과거의 이동·다른 사람의 이동을 현재 실행에 넣지 않는다",(await runs())[0].segments.length===1);
  await post({action:"phase",phase:"waiting",event:"a2"});
  await Promise.all([transfer(m1),transfer(m1)]);
  const moved1=(await runs())[0];
  chk("확정한 이동은 한 구간만 추가하고 대기 상태를 이어받는다",moved1.run===parent.run&&moved1.segments.length===2&&moved1.state==="waiting");
  // 같은 입력의 마지막 보고가 늦게 도착한다. 옛 판은 시도 번호가 없고 새 판은 이전 시도 번호를 보낸다.
  await post({action:"phase",phase:"idle",event:"a2"});
  await post({action:"phase",phase:"idle",event:"a2",attempt:"1"});
  await post({action:"phase",phase:"idle",attempt:"1"});
  chk("이동 전 기기의 같은 입력에 대한 마감은 새 구간에 적용하지 않는다",(await runs())[0].state==="waiting");
  await post({action:"phase",phase:"busy",event:"a2",attempt:"2"});
  chk("옮겨 간 기기에서 이어서 처리한 같은 입력의 보고는 받는다",(await runs())[0].state==="running");
  await post({action:"phase",phase:"waiting",event:"a2",attempt:"2"});
  const back={...m1,from:moved,to:{...moving,attempt:"3"},id:"back",created:Date.now()+500,lost:{at:Date.now()}};
  await transfer(back);await transfer(m1);
  await post({action:"phase",phase:"idle",event:"a2",attempt:"2"});
  await post({action:"phase",phase:"idle",event:"a2",attempt:"1"});
  const moved2=(await runs())[0];
  chk("같은 자리로 돌아와도 앞선 두 시도에서 마친 신호를 구분한다",moved2.state==="waiting");
  chk("연결 끊김과 중복 보고가 겹쳐도 실행은 한 건이다",moved2.run===parent.run&&moved2.segments.length===3&&moved2.segments[2].reason==="retry",moved2);
  const target="box-u1-98989901",foreign="box-u2-98989901",another="box-u1-98989902";
  await sql(W1,`INSERT INTO org_session_state(id,owner,harness,superseded_by,created) VALUES
    ($1,'u1','claude',$2,123),($2,'u1','claude',null,128),($3,'u2','claude',null,129),($4,'u1','claude',null,130)`,[session,target,foreign,another]);
  await inW(W1,()=>attachSessionAgent(target,me,"a2"));
  const restore=(a,b)=>inW(W1,()=>observeRestore(a,b));
  await restore(session,foreign);await restore(session,another);
  chk("같은 웍스에서도 소유자가 다르거나 승계가 확정되지 않은 세션을 섞지 않는다",
    !(await runs(other,W1,foreign)).length&&!(await runs(owner,W1,another)).length);
  await restore(session,target);await restore(session,target);
  await post({action:"cancel"});
  const restored=(await runs(owner,W1,target))[0];
  chk("새 번호로 복원을 두 번 보고하고 예전 번호로 종료해도 한 구간만 이어진다",
    restored?.run===parent.run&&restored.state==="waiting"&&restored.segments.length===4,restored);
  await submit("a2",{id:target});
  await submit("allow",{id:target});
  const answered=(await runs(owner,W1,target))[0];
  chk("승인 전에 재전송한 입력을 한 번만 세고 새 승인은 원래 실행에 이어진다",
    answered?.run===parent.run&&answered.approvals===1&&answered.supplements===0);
  await inW(W1,()=>applyNotice(target,me,{action:"phase",phase:"idle",event:"allow"}));
  await restore(target,target);
  chk("끝난 뒤 같은 번호를 다시 열어도 닫은 실행을 살리지 않는다",(await runs())[0].state==="done");
  await submit("later",{id:target});
  await restore(target,target);await restore(target,target);
  const again=(await runs(owner,W1,target))[0];
  chk("같은 번호의 재시작은 중복 구간을 만들지 않는다",again.run!==parent.run&&again.segments.length===2);
  await sql(W1,"UPDATE org_session_state SET superseded_by=$1 WHERE id=$2",[another,target]);
  await restore(target,another);
  chk("다른 담당이 복원할 때에는 이전 실행을 닫고 이력을 연결하지 않는다",
    (await runs())[0].state==="interrupted"&&!(await runs(owner,W1,another)).length);
  const w=await open({conv:"c314"});
  const switched=await inW(W1,()=>P.resolvePolicy({...w.input,audience:{...w.input.audience,hasExternal:!w.input.audience.hasExternal}}));
  chk("실제 정책 재확인에서도 공개 범위가 바뀌면 재개를 거절한다",w.r.ok&&!switched.ok);
  // 정책이 선택한 것과 실행기가 지원해 실제 전달한 것은 다를 수 있다.
  const { recordPreparedJob, confirmPreparedJob }=await import(D+"/agent-runtime/job-bridge.js");
  const [run]=await sql(W1,`INSERT INTO org_agent_run(id,conversation_id,requester,requester_key,requester_member,mode,audience,prompt)
    VALUES($1,314,$2::jsonb,'person:u1','u1','shared',$3::jsonb,'비공개 업무') RETURNING id`,
    [w.id.slice(1),JSON.stringify(w.input.requester),JSON.stringify(w.input.audience)]);
  const addSegment=async n=>{
    const [s]=await sql(W1,`INSERT INTO org_agent_run_segment(run_id,n,why,executor)
      VALUES($1,$2,'retry','job') RETURNING id`,[run.id,n]);
    const [j]=await sql(W1,`INSERT INTO org_agent_job(requester,cwd,prompt,timeout_sec,status,run_segment)
      VALUES('u1','/tmp','비공개 업무',600,'running',$1) RETURNING id`,[s.id]);
    return Number(j.id);
  };
  const j1=await addSegment(1);
  await sql(W1,`UPDATE org_agent_job SET model='sonnet',effort='medium',node_id='private-node' WHERE id=$1`,[j1]);
  const before=(await runs(owner,W1,"c314"))[0];
  chk("준비 전에는 선택한 자산을 전달된 것으로 표시하지 않는다",
    before?.settings?.settingsRevision && before.settings.applied.skills===undefined && before.settings.applied.hooks===undefined);
  const report={harness:"claude",timeoutSec:600,extra:"비공개",
    applied:{tools:2,skills:1,commands:1,subagents:0,hooks:1,secret:"비공개"}};
  const prepare=(ws,id,r)=>inW(ws,()=>recordPreparedJob(id,r));
  await prepare(W2,j1,{...report,timeoutSec:1200});
  chk("다른 웍스에서 같은 번호의 작업을 준비해도 이력이 섞이지 않는다",
    (await sql(W1,"SELECT applied_settings FROM org_agent_run_segment WHERE id=(SELECT run_segment FROM org_agent_job WHERE id=$1)",[j1]))[0]?.applied_settings===null);
  await prepare(W1,j1,report);
  await inW(W2,()=>confirmPreparedJob(j1));
  chk("다른 웍스가 수신을 확인해도 준비한 수량을 표시하지 않는다",!(await runs(owner,W1,"c314"))[0].segments[0].settings);
  await prepare(W1,j1,{...report,timeoutSec:900});
  await sql(W1,`UPDATE agent_run_policy SET settings=jsonb_set(settings,'{applied,skills}','55'::jsonb) WHERE run_id=$1`,[w.id]);
  chk("아직 응답이 없으면 구판의 배정 수와 준비 수량을 모두 숨긴다",
    (await runs(owner,W1,"c314"))[0].settings.applied.skills===undefined &&
    !(await runs(owner,W1,"c314"))[0].segments[0].settings);
  await inW(W1,()=>confirmPreparedJob(j1));
  const [prepared]=await runs(owner,W1,"c314");
  const preparedMcp=await callIt(owner,"session_runs",{session:"c314"});
  chk("처음 실행기에 넘긴 시간과 수량만 보존하고, 이름·내용과 추가 열은 저장하지 않는다",
    prepared.settings.timeoutSec===600 && prepared.settings.applied.tools===2 && prepared.settings.applied.hooks===1 &&
    prepared.segments[0]?.settings?.applied?.skills===1 && prepared.segments[0].settings.harness==="claude" &&
    !JSON.stringify((await sql(W1,"SELECT applied_settings FROM org_agent_run_segment WHERE run_id=$1",[run.id]))).includes("비공개"));
  chk("실행 이력의 화면과 도구에서 같은 자료만 응답한다",
    preparedMcp.ok && preparedMcp.json.runs[0].settings.applied.hooks===1 && !preparedMcp.text.includes("비공개")
    && !(await runs(other,W1,"c314")).length);
  const configured=prepared.segments[0]?.settings;
  chk("수신한 설정은 지정한 모델과 실행 위치 종류로 한정하고 계정과 노드 이름, 측정되지 않은 사용량은 숨긴다",
    configured?.configuredModel==="sonnet" && configured.effort==="medium" && configured.location==="node" &&
    configured.reportedModel===undefined && configured.tokensIn===undefined && !JSON.stringify(prepared).includes('private-node'));
  const { recordJobMeasurements }=await import(D+"/agent-runtime/job-bridge.js");
  const result={ model:"claude-sonnet-4-5", cost_usd:0, usage:{ input_tokens:42,output_tokens:7,extra:"비공개" } };
  await sql(W1,`UPDATE org_agent_job SET status='done',result=$2 WHERE id=$1`,[j1,result]);
  await inW(W1,()=>recordJobMeasurements({id:j1,result}));
  await inW(W1,()=>recordJobMeasurements({id:j1,result:{...result,cost_usd:900}}));
  const measured=(await runs(owner,W1,"c314"))[0].segments[0]?.settings;
  chk("인증한 구간의 첫 실측 결과와 지정 모델을 구별하고 실제 0을 유지한다",
    measured?.configuredModel==="sonnet" && measured.reportedModel==="claude-sonnet-4-5" && measured.tokensIn===42 &&
    measured.tokensOut===7 && measured.costUsd===0 && !JSON.stringify(measured).includes("비공개"));
  const j2=await addSegment(2);
  chk("재시도 준비 중에는 전 구간의 자산 수를 이번 구간에 표시하지 않는다",
    (await runs(owner,W1,"c314"))[0].settings.applied.skills===undefined);
  await prepare(W1,j2,{harness:"codex",timeoutSec:300,applied:{tools:1,skills:0,commands:0,subagents:0,hooks:0}});
  await inW(W1,()=>confirmPreparedJob(j2));
  const [retry]=await runs(owner,W1,"c314");
  chk("재시도에는 새 구간의 수량과 시간을 쓰고 앞 구간을 유지한다",
    retry.settings.timeoutSec===300 && retry.settings.applied.hooks===0 && retry.segments[0].settings.applied.hooks===1 &&
    retry.segments[1].settings.harness==="codex" && retry.settings.settingsRevision===before.settings.settingsRevision);
  const rows=await sql(W1,"SELECT id FROM session_run");
  chk("다른 웍스에 기록되지 않았다",rows.length===6&&(await sql(W2,"SELECT id FROM session_run")).length===0);

  // 구판 훅은 자리 번호를 모르므로, 새 구간에서 실제로 접수한 입력과 일치할 때만 마칠 수 있다.
  const mixed="box-u1-99999012", publicId="new-public-attempt";
  await submit("before-move",{id:mixed});
  await transfer({...m1,id:"new-move",created:Date.now()+500,
    from:{...moving,run:mixed,conversation:mixed},to:{...moved,run:mixed,conversation:mixed,attempt:publicId}});
  const [active]=await sql(W1,"SELECT attempt_ref FROM session_run_segment WHERE session_id=$1 AND ended_at IS NULL",[mixed]);
  const [current]=await runs(owner,W1,mixed);
  chk("공개 시도 번호도 원문은 보관하거나 응답에 싣지 않는다",/^[a-f0-9]{64}$/.test(active?.attempt_ref)
    && !JSON.stringify(current).includes(publicId) && !JSON.stringify(current).includes(active.attempt_ref));
  await submit("after-move",{id:mixed,node_id:"best"});
  await inW(W1,()=>applyNotice(mixed,me,{action:"phase",phase:"idle",event:"after-move"}));
  const [legacyHook]=await runs(owner,W1,mixed);
  chk("구판 훅도 이동 뒤 본인이 받은 입력을 마칠 수 있다",legacyHook.run===current.run && legacyHook.state==="done");

  await own.query("ALTER TABLE session_run_segment RENAME COLUMN attempt_ref TO old_attempt_ref");
  try {
    const previous="box-u1-99999013";
    await inW(W1,()=>observeInput({...state,id:previous},"previous",false,publicId));
    await inW(W1,()=>applyNotice(previous,me,{action:"phase",phase:"idle",event:"previous",attempt:publicId}));
    const [legacyDb]=await runs(owner,W1,previous);
    chk("구판 저장소에서도 새 훅의 입력과 마감을 남긴다",legacyDb?.state==="done" && legacyDb.segments.length===1);
  } finally {
    await own.query("ALTER TABLE session_run_segment RENAME COLUMN old_attempt_ref TO attempt_ref");
  }
  const {initV6AgentPolicy}=await import(D+"/v6/schema/agent-policy.js");
  await initV6AgentPolicy(own);
  chk("저장소를 다시 준비해도 시도 기록을 보존한다",(await sql(W1,
    "SELECT attempt_ref FROM session_run_segment WHERE session_id=$1 AND attempt_ref IS NOT NULL",[mixed]))[0]?.attempt_ref===active?.attempt_ref);
  const parallel="box-u1-1abc2345";
  await entry(parallel,"web");
  const independent=(event,request,kind)=>inW(W1,()=>observeInput({...state,id:parallel},event,false,undefined,{request,kind}));
  const reportTurn=(event,phase)=>inW(W1,()=>applyNotice(parallel,me,{action:"phase",event,phase}));
  await Promise.all([independent("a","first","request"),independent("a","first","request"),independent("b","second","request")]);
  let separate=await runs(owner,W1,parallel);
  chk("같은 대화의 독립 요청 둘과 재전송 하나는 두 번호로 기록한다",
    separate.length===2 && separate.every(r=>r.state==="running" && r.supplements===0),separate.length);
  await independent("a2","first","supplement");
  await reportTurn("b","waiting");
  await independent("b2","second","approval");
  await reportTurn("a2","idle");
  separate=await runs(owner,W1,parallel);
  chk("넣은 순서가 달라도 추가 지시와 승인은 원래 요청만 바꾼다",
    separate.some(r=>r.state==="done" && r.supplements===1 && r.approvals===0) &&
    separate.some(r=>r.state==="running" && r.supplements===0 && r.approvals===1));
  await reportTurn("b2","idle");
  await independent("a","first","request");
  separate=await runs(owner,W1,parallel);
  chk("대화 처리 구간마다 적용된 설정 판과 항목별 출처가 남고 입력·자격은 기록하지 않는다",
    separate.length===2 && separate.every(r=>r.state==="done" && r.segments[0].settings?.guideRevision==="0" &&
      r.segments[0].settings?.decisions?.[18]?.[0]==="session") &&
    !/first|second|account|credentials|prompt/.test(JSON.stringify(separate)));

  const once="box-u1-99999218";
  await entry(once,"web");
  await sql(W1,`INSERT INTO agent_run_settings(layer,subject,revision,settings,updated_by)
    VALUES('session',$1,1,$2,$3)`,[JSON.stringify([once,me]),JSON.stringify({response:"기본 답변 문구"}),me]);
  const responseRef="ab".repeat(32);
  await inW(W1,()=>observeInput({...state,id:once},"ask_1",false,undefined,{request:"q1",kind:"request",responseRef}));
  await inW(W1,()=>observeInput({...state,id:once},"ask_2",false,undefined,{request:"q2",kind:"request"}));
  const onceOnly=await runs(owner,W1,once);
  chk("일회 답변 방식의 출처는 그 요청에만 남고 다음 요청은 세션 기본값을 쓴다",
    onceOnly.length===2 && onceOnly[1].settings?.sources?.response==="request" &&
    onceOnly[1].segments[0].settings?.decisions?.[61]?.[0]==="request" && onceOnly[0].settings?.sources?.response==="session" &&
    onceOnly[0].settings?.settingsRevision!==onceOnly[1].settings?.settingsRevision &&
    !JSON.stringify(onceOnly).includes("기본 답변 문구") && !JSON.stringify(onceOnly).includes(responseRef));

  const together="box-u1-99999017";
  const request=(event,request)=>inW(W1,()=>observeInput({...state,id:together},event,false,undefined,{request}));
  await request("one","r1");
  await inW(W1,()=>applyNotice(together,me,{action:"phase",phase:"waiting",event:"one",request:"r1"}));
  await request("two","r2");
  const both=await runs(owner,W1,together);
  chk("승인 대기 중에도 별도 요청 번호를 받으면 독립적으로 실행한다",
    both.length===2 && both.some(r=>r.state==="waiting") && both.some(r=>r.state==="running"));
  const migrating={...m1,id:"two-moves",created:Date.now()+500,
    from:{...moving,run:together,conversation:together},to:{...moved,run:together,conversation:together}};
  await transfer(migrating);
  await transfer(migrating);
  const continued=await runs(owner,W1,together);
  chk("자리 이동은 각 요청마다 한 번씩 새 구간의 설정·담당을 기록한다",
    continued.length===2 && continued.every(r=>r.segments.length===2 &&
      r.segments[1]?.settings?.guideRevision==="0" && Object.keys(r.segments[1].settings?.decisions ?? {}).length===120));
  await inW(W1,()=>applyNotice(together,me,{action:"cancel"}));
  const cancelled=await runs(owner,W1,together);
  chk("대화를 끝내면 열린 요청을 모두 닫는다",
    cancelled.length===2 && cancelled.every(r=>r.state==="cancelled"));

  {
  const {deliverScheduled,reportScheduled,projectOpening,dispatchProject}=await import(D+"/agent-runtime/dispatched-turn.js");
  const managed="box-u1-99999018", setup={owner:me,id:managed,harness:"claude",flags:{"--model":"sonnet"}};
  const sent=[];
  const fire=()=>inW(W1,()=>deliverScheduled(setup,"예약한 일",async message=>{sent.push(message);}));
  const {withScheduleInvocation}=await import(D+"/agent-runtime/invocation.js");
  const [one,two]=await Promise.all([withScheduleInvocation(true,fire),withScheduleInvocation(false,fire)]);
  const pending=await runs(owner,W1,managed);
  chk("같은 상시 대화에 두 번 보낸 일정은 두 개이며 전달 성공은 작업 완료가 아니다",
    pending.length===2 && pending.every(r=>r.state==="running" && r.delivery==="delivered" && r.source==="schedule" &&
      r.settings.purpose==="schedule") && one.request_id!==two.request_id && sent.length===2 &&
      sent.every(s=>s.includes("예약한 일")) && !JSON.stringify(pending).includes("예약한 일"));
  chk("같은 일정의 지금 실행과 정시 실행은 권한과 안내문을 유지하고 시작 원인만 다르게 기록한다",
    pending.find(r=>r.run===one.run)?.invocation==="manual" && pending.find(r=>r.run===two.run)?.invocation==="schedule" &&
    pending.every(r=>r.authority==="schedule" && r.settings.purpose==="schedule"),pending.map(r=>[r.run,r.invocation,r.authority]));
  const report=(who,request,phase)=>inW(W1,()=>reportScheduled(managed,who,{request,phase,harness:"claude"}));
  await report("u2",two.request_id,"idle");
  await report(me,one.request_id,"busy");
  await report(me,one.request_id,"idle");
  const partial=await runs(owner,W1,managed);
  chk("실제 담당 계정의 마감 보고가 있는 요청만 끝낸다",partial.filter(r=>r.state==="done" && r.delivery==="received").length===1 &&
    partial.filter(r=>r.state==="running" && r.delivery==="delivered").length===1);
  const resumed="box-u1-99999020";
  await entry(managed,"web");
  await sql(W1,`INSERT INTO org_session_state(id,owner,harness,superseded_by,created) VALUES
    ($1,'u1','claude',$2,143),($2,'u1','claude',null,151)`,[managed,resumed]);
  await restore(managed,resumed);
  const oldAck=await report(me,two.request_id,"idle");
  const nowAck=await inW(W1,()=>reportScheduled(resumed,me,{request:two.request_id,phase:"idle",harness:"claude"}));
  const afterRestore=(await runs(owner,W1,resumed)).find(r=>r.run===two.run);
  chk("예약한 대화가 새 번호로 복원되면 같은 소유자의 최신 구간만 마감할 수 있다",
    !oldAck && nowAck && afterRestore?.state==="done" && afterRestore.delivery==="received" && afterRestore.segments.length===2);
  chk("다시 연 예약 구간은 일반 대화와 구분하고 시작 원인을 처음 그대로 남긴다",
    afterRestore?.segments[1]?.settings?.purpose==="schedule" && afterRestore.segments[1].settings.invocation==="schedule");
  await submit("ordinary-after-schedule",{id:resumed});
  const restoredManual=(await runs(owner,W1,resumed))[0];
  chk("복원 뒤 사람이 새로 보낸 부탁은 별도 대화 요청으로 남긴다",
    restoredManual?.run!==two.run && restoredManual?.source==="web" && restoredManual.settings.purpose==="conversation");
  const project = "box-u1-99999019", projectTask = "project-101-task-4";
  await entry(project,"project");
  await inW(W1,()=>attachSessionAgent(project,me,"a2"));
  const taskState={id:project,project_id:101,invites:["u2"]};
  await Promise.all([submit(projectTask,taskState),submit(projectTask,taskState)]);
  const requests=await runs(owner,W1,project), [activeProject]=requests;
  chk("프로젝트 과업 대화는 프로젝트의 경로와 담당을 확인하고 첫 입력을 한 번만 기록한다",
    requests.length===1 && activeProject?.source==="project" && activeProject?.settings?.purpose==="conversation" &&
      activeProject.identity==="member" && activeProject.state==="running" && activeProject.segments.length===1 && activeProject.agent==="a2");
  await inW(W1,()=>applyNotice(project,me,{action:"phase",phase:"idle",event:projectTask}));
  const [finishedProject]=await runs(owner,W1,project);
  chk("프로젝트 과업의 종료 보고를 첫 입력에 연결한다",finishedProject?.state==="done" && finishedProject.run===activeProject.run);
  const trial=await inW(W1,()=>projectOpening({member:me,projectId:101,turnId:"t1234567890abcdef",persona:"프로젝트 도우미"}));
  await inW(W1,()=>dispatchProject(trial,async()=>({sessionId:"box-u1-99999019"})));
  const [pr]=await runs(owner,W1,trial.sessionId);
  chk("별도 프로젝트 대화도 권한과 안내를 판정하고 실제 한 턴만 기록한다",
    trial.instructions.includes("프로젝트 도우미") && pr?.source==="project" && pr?.settings?.purpose==="conversation" &&
      pr.identity==="member" && pr.state==="running" && pr.segments.length===1 && pr.agent===trial.plan.agentKey);
  await inW(W1,()=>applyNotice(trial.sessionId,me,{action:"done",event:"t1234567890abcdef"}));
  const [ended]=await runs(owner,W1,trial.sessionId);
  chk("프로젝트 처리 결과를 원래 요청에만 저장한다",ended?.state==="done");
  }

  {
  // 코덱스는 턴마다 번호를 붙이지만, 사람이 끊은 턴은 끝났다고 알리지 않는다.
  const {lockAgentChange}=await import(D+"/agent-runtime/session-ledger.js");
  const {withTx}=await import(D+"/db/client.js");
  const {deliverScheduled}=await import(D+"/agent-runtime/dispatched-turn.js");
  const cx="box-u1-99999031";
  await entry(cx,"web");
  const turn=(n,o={})=>inW(W1,()=>observeInput({...state,id:cx,harness:"codex",...o},n,false,undefined,{request:n}));
  const told=(n,phase,o={})=>inW(W1,()=>applyNotice(cx,me,{action:"phase",phase,event:n,request:n,...o}));
  const free=()=>inW(W1,()=>withTx(db=>lockAgentChange(db,cx,me)));
  const list=async()=>(await runs(owner,W1,cx)).reverse();
  const states=async()=>(await list()).map(r=>r.state).join();
  await turn("t1");
  chk("답변하는 동안에는 담당을 바꾸지 않는다",!await free());
  await turn("t2");await told("t2","idle");
  chk("답변을 끊고 보낸 새 부탁을 마치면 앞 요청은 중단으로 닫히고 담당을 바꿀 수 있다",
    await states()==="interrupted,done" && (await list())[0].segments.every(s=>s.ended_at) && await free(),await states());
  await told("t1","idle");
  chk("끊긴 것으로 닫은 요청의 끝 보고가 늦게 오면 이력만 완료로 바로잡는다",await states()==="done,done",await states());
  // 이 판을 쓰기 전에 열린 채 남은 행이다.
  await sql(W1,"UPDATE session_run SET state='running',ended_at=NULL,settings=settings-'closed' WHERE session_id=$1",[cx]);
  await sql(W1,"UPDATE session_run_segment SET ended_at=NULL WHERE session_id=$1",[cx]);
  chk("구판이 남긴 행이 있으면 담당 변경이 막힌다",!await free());
  await turn("t3");await told("t3","idle");
  chk("여러 요청이 실행 중으로 남았어도 다음 부탁을 받을 때 모두 닫는다",
    await states()==="interrupted,interrupted,done" && await free(),await states());
  chk("끝 보고 없이 닫은 까닭을 이력에서 확인한다",(await list()).map(r=>r.closed ?? "").join()==="next_request,next_request,",await list());
  await turn("w1");await told("w1","waiting");
  await turn("b1");await told("b1","idle",{bg:1});
  await inW(W1,()=>deliverScheduled({owner:me,id:cx,harness:"codex"},"예약한 일",async()=>{}));
  await inW(W1,()=>observeInput({...state,id:cx,harness:"codex"},"apart",false,undefined,{request:"apart",kind:"request"}));
  const kept=(await list()).slice(3).map(r=>r.state+(r.delivery ? ":"+r.delivery : "")).join();
  chk("따로 보낸 독립 요청은 하던 턴을 닫지 않는다",kept==="waiting,finishing,running:delivered,running",kept);
  await turn("t4");
  const open=(await list()).slice(3).map(r=>r.state+(r.delivery ? ":"+r.delivery : "")).join();
  chk("새 턴이 시작돼도 승인을 기다리는 요청, 맡긴 작업이 남은 요청, 아직 받지 않은 예약은 닫지 않는다",
    open==="waiting,finishing,running:delivered,interrupted,running",open);
  const two="box-u1-99999032";
  await entry(two,"web");
  await inW(W1,()=>observeInput({...state,id:two,harness:"codex"},"moved",false,"seat-1",{request:"moved"}));
  await inW(W1,()=>observeInput({...state,id:two,harness:"codex"},"late",false,"seat-0",{request:"late"}));
  chk("떠난 자리에서 늦게 온 입력은 옮겨 간 자리의 턴을 닫지 않는다",
    (await runs(owner,W1,two)).map(r=>r.state).join()==="running");
  }

  {
  // 실행에서 그 대화로 돌아갈 수 있는지는 서버가 정한다.
  const seat=(id,who=me,next=null)=>sql(W1,"INSERT INTO org_session_state(id,owner,harness,root_key,subpath,superseded_by) VALUES($1,$2,'claude','shared','',$3)",[id,who,next]);
  const talk=async(n)=>{const id="box-u1-99990"+n;await entry(id,"web");await submit("talk-"+n,{id});return id;};
  const link=async(id,tok=owner)=>(await runs(tok,W1,id)).map(r=>r.open_session);
  const [mine,moved,binned,gone,always,handed]=await Promise.all([1,2,3,4,5,6].map(talk));
  await Promise.all([seat(mine),seat(moved,me,moved+"-b"),seat(moved+"-b",me,moved+"-c"),seat(moved+"-c"),seat(binned),seat(gone),seat(handed,me,"box-u2-secret01"),seat("box-u2-secret01","u2")]);
  await sql(W1,"INSERT INTO org_session_trash(session_id,owner) VALUES($1,$2)",[binned,me]);
  await sql(W1,"DELETE FROM org_session_state WHERE id=$1",[gone]);
  chk("본인 대화의 실행에는 열 수 있는 대화를 싣고, 이어진 대화가 있으면 지금 대화를 싣는다",
    (await link(mine)).join()===mine && (await link(moved)).join()===moved+"-c");
  const none=await Promise.all([binned,gone,always,handed].map(id=>runs(owner,W1,id)));
  chk("휴지통에 있거나 지운 대화, 화면이 없는 대화, 다른 사람의 대화로 이어진 실행에는 싣지 않는다",
    none.every(l=>l.length===1 && !("open_session" in l[0])) && !JSON.stringify(none).includes("box-u2"));
  const shown=await callIt(owner,"session_runs",{session:mine});
  chk("화면과 도구가 같은 대화를 싣고, 다른 구성원은 실행도 대화 번호도 보지 못한다",
    shown.ok && shown.json.runs[0].open_session===mine && !(await runs(other,W1,mine)).length);
  const work=(await runs(owner,W1,"c314"))[0];
  chk("업무 실행처럼 화면의 대화가 없는 실행에는 대화 번호를 싣지 않는다",!!work && !("open_session" in work) && !JSON.stringify(work).includes("box-"));
  }
});
