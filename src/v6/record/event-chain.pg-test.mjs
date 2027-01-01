// 실제 공개 앱, 저장된 호출 규칙과 실행 원장을 지난다. 외부 실행 대신 접수기에 실행 원장 결과를 쓴다.
import { D,policyWorld } from "./test-world.mjs";
await policyWorld("event_chain",async ({ W1,W2,sql,inW,record,chk,define,attempt })=>{
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const {publishAppEvent,deliverSignals,enqueueSignal,sourceTaskForRun}=await import(D+"/agent-runtime/event-queue.js");
  const app="publisher";
  const manifest=parseAppManifest({id:app,version:"1.0.0",title:"게시판",permissions:{tools:["app_signal"]},
    provides:{events:[{key:"published",title:"게시 완료"},{key:"reviewed",title:"검토 완료"},{key:"confirmed",title:"판정 완료"}]}});
  await sql(W1,"INSERT INTO org_app(id,version,manifest,status,title,content_hash) VALUES($1,'1.0.0',$2,'active','게시판','test')",[app,JSON.stringify(manifest)]);
  const duties=["collect","check","approve"].map(key=>({key,title:key,task_md:"새 글을 검토한다",enabled:true,cron:""}));
  for (const key of ["editor","reviewer"]) await define(W1,{key,name:key,sponsor_member:"sp",charter_md:"검토",
    routines:duties,requesters:[{kind:"all"},{kind:"app",id:app}]});
  const add=(agent,trigger,duty,name,patch)=>inW(W1,()=>record.call("agent_trigger_set",
    {surface:"web",member:"sp",asker:"sp"},{agent,trigger,revision:0,apply:true,reason:"앱 사건을 구독한다",
      patch:{app,kind:"event",name,duty,delay_seconds:300,...patch}}));
  await add("editor","incoming","collect","published",{priority:4,mapping:{subject:"item"},dedupe_fields:["item"],dedupe_seconds:60,max_depth:2});
  await add("editor","waiting","check","published",{priority:8,depends_on:"collect",retries:0,dedupe_fields:["item"],dedupe_seconds:60});
  await add("reviewer","next","check","reviewed",{priority:3});
  await add("editor","loop","collect","reviewed",{});
  await add("reviewer","end","approve","confirmed",{});
  const msg=(name,event_id,item=11)=>({name,kind:"event",event_id,fields:{item,task_id:13,private_note:"업무에 보내지 않는 필드"}});
  const emit=(name,id,parent,item)=>inW(W1,()=>publishAppEvent(app,msg(name,id,item),parent?{runId:parent}:{scheduled:true}));
  const read=async ids=>sql(W1,"SELECT * FROM agent_event_queue WHERE id=ANY($1) ORDER BY priority DESC",[ids]);
  const due=async ids=>sql(W1,"UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE id=ANY($1)",[ids]);
  const seed=await emit("published","post-1");
  const again=await emit("published","post-1");
  const overlap=await emit("published","post-2");
  chk("예약에서 발생한 한 사건의 구독 둘을 접수하고 중복 키·시간 및 같은 사건을 다시 검사한다",
    seed.ids.length===2 && again.replayed && again.ids.join()===seed.ids.join() && !overlap.ids.length && !(await sql(W2,"SELECT id FROM agent_event_queue")).length);
  const forged=await attempt(()=>inW(W1,()=>enqueueSignal("projects","sp",msg("task.created","fake"))));
  const noRun=await attempt(()=>emit("reviewed","made-up","r99999999"));
  chk("직접 발행한 제품 사건과 존재하지 않는 부모 실행을 받지 않는다",forged.status===403 && noRun.status===403);
  const calls=[];
  const start=async request=>{
    const {agentKey,routine,eventId,requester}=request;
    calls.push(request);
    const [row]=await sql(W1,`INSERT INTO org_agent_run(conversation_id,state,requester,requester_key,mode,audience,asked_agent,prompt,work,source_event)
      VALUES(1,'running',$1::jsonb,'k','autonomous','{}',$2,'업무',$3::jsonb,$4) RETURNING id`,
      [JSON.stringify(requester),agentKey,JSON.stringify({agentKey,routine}),eventId]);
    return {status:"accepted",runId:"r"+row.id};
  };
  const drain=async(max)=>inW(W1,()=>deliverSignals(start,max));
  await due(seed.ids);
  await drain(1);
  const first=await read(seed.ids);
  chk("우선순위가 높은 후속 업무부터 보되 선행 업무가 끝나기 전에는 재시도를 쓰지 않는다",
    first[0].state==="queued" && first[0].reason==="prerequisite" && !first[0].attempts && !calls.length,first.map(r=>[r.state,r.reason,r.attempts]));
  await drain(1);
  const [,accepted]=await read(seed.ids);
  const parent=accepted.run_id;
  chk("선행 업무는 필요한 입력만 받아 독립 실행하며 앱 임의 필드를 과업으로 인정하지 않는다",
    parent && calls.length===1 && calls[0].routine==="collect" && calls[0].requester.trigger==="event" &&
    JSON.stringify(JSON.parse(calls[0].text).fields)==='{"subject":11}' && !await inW(W1,()=>sourceTaskForRun(parent)));
  await sql(W1,"UPDATE org_agent_run SET state='done',ended_at=now() WHERE id=$1",[parent.slice(1)]);
  await due(seed.ids);
  await drain(1);
  chk("선행 실행 이후 후속 업무가 정확히 한 번 시작된다",calls.length===2 && calls[1].routine==="check");
  const follow=await emit("reviewed","review-1",parent);
  const children=await read(follow.ids);
  chk("다른 담당으로 연쇄하되 처음 맡았던 같은 업무로 돌아가지 않는다",children.length===1 &&
    children[0].agent_key==="reviewer" && children[0].origin.parent===parent && children[0].origin.chain.limit===2 &&
    children[0].chain_root===accepted.chain_root && children[0].origin.chain.path.length===2);
  await due(follow.ids);
  await drain(1);
  const [child]=await read(follow.ids);
  const more=await emit("confirmed","final-1",child.run_id);
  chk("아래 업무가 상위 원인의 깊이 상한을 넘지 못한다",!more.ids.length && calls.length===3);
  // 앱 도구가 동기로 처리하거나 서버 작업으로 넘겨도 최초 원인과 같은 한도다.
  const {insertAppCall}=await import(D+"/apps/app-server-call-store.js");
  const {insertAppJob}=await import(D+"/apps/app-jobs-store.js");
  const request={appId:app,requester:"sp",variant:"pub",alias:"pub",functionName:"f",timeoutS:30,
    unattended:true,originRun:child.run_id};
  const call=await inW(W1,()=>insertAppCall({...request,purpose:"tool",tool:"complete",requesterName:"sp",level:"L1",scopes:[]}));
  const job=await inW(W1,()=>insertAppJob({...request,lambdaVersion:"1",tokenHash:null,route:"/done",body:"{}",bodyBytes:2,
    label:null,source:"mcp-tool",parentId:null,depth:0},()=>null,{workspace:1,app:1}));
  const via=(event_id,ref)=>inW(W1,()=>publishAppEvent(app,msg("confirmed",event_id),
    {user:{appServer:true,appId:app,userId:"sp",...ref}}));
  const byCall=await via("via-server",{appCallId:call.row.id});
  const byJob=await via("via-job",{appJobId:job.row.id});
  chk("앱 서버·서버 작업을 거쳐도 최초 실행의 한도를 지키고 공개 반환값에 실행 번호를 추가하지 않는다",
    !byCall.ids.length && !byJob.ids.length && !("origin_run" in call.row) && !("origin_run" in job.row));
  chk("다른 사람의 작업 번호를 원인으로 삼을 수 없다",
    (await attempt(()=>via("wrong-job",{appJobId:job.row.id,userId:"u1"}))).status===403);
  {
    const { appSignalCapabilities }=await import(D+"/capabilities/app-signal.js");
    const send=(id,fields={},kind="event")=>attempt(()=>inW(W1,()=>appSignalCapabilities[0].handler(
      {...msg("confirmed",id),kind},{appServer:true,appAddress:"pub",appId:app,userId:"sp",appCallId:call.row.id,...fields})));
    const noConsent=await send("no-consent");
    await sql(W1,"INSERT INTO org_app_grant(app_id,member_id,tools) VALUES ($1,'sp',$2)",[app,JSON.stringify(manifest.permissions.tools)]);
    const fromServer=await send("custom-call");
    const fromJob=await send("custom-job",{appCallId:undefined,appJobId:job.row.id});
    chk("공개 앱의 서버가 동의받은 사건을 직접 보내도 부모 실행의 깊이 제한을 지킨다",
      fromServer.out?.ids.length===0 && fromJob.out?.ids.length===0);
    const denied=await Promise.all([send("draft",{appAddress:"draft"}),send("not-server",{appServer:false}),
      send("multiple",{appJobId:job.row.id}),send("unknown",{appCallId:999999}),send("request",{},"request")]);
    chk("호출 원인이 불분명하거나 사용자 동의가 없으면 거절하고 서버가 요청으로 결과를 받지는 못한다",
      [noConsent,...denied].every(r=>r.status===403));
  }
  // 원인마다 받을 수 있는 업무가 다 찬 상황은 같은 원인의 행으로 만든다.
  await sql(W1,`INSERT INTO agent_event_queue(id,app_id,app_install,app_version,sender,agent_key,trigger_key,trigger_revision,duty_key,
      source_ref,signal,duty_version,available_at,expires_at,state,chain_root)
    SELECT 'full-'||n,'publisher','x','1.0.0','sp','filler','filler',1,'work-'||n,'full-'||n,'{}','x',now(),now(),'canceled',$1
    FROM generate_series(1,32) n`,[accepted.chain_root]);
  const full=await emit("confirmed","full-1",parent);
  const blocked=async agent=>Object.fromEntries((await inW(W1,()=>record.call("agent_triggers",{surface:"web",member:"sp",asker:"sp"},{agent})))
    .blocked.map(b=>[b.trigger+" "+b.reason,b.count]));
  const [editorBlocked,reviewerBlocked]=[await blocked("editor"),await blocked("reviewer")];
  chk("순환, 연쇄 단계, 한 원인의 건수로 시작하지 못한 호출을 이유별로 남긴다",!full.ids.length &&
    JSON.stringify(editorBlocked)===JSON.stringify({"loop 같은 원인에서 이미 맡은 업무라 다시 시작하지 않았습니다.":1}) &&
    Object.keys(reviewerBlocked).length===2 && reviewerBlocked["end 최대 연쇄 단계를 넘어 시작하지 않았습니다."]===5 &&
    reviewerBlocked["end 한 원인에서 시작할 수 있는 업무 32건이 모두 차서 시작하지 않았습니다."]===1,[editorBlocked,reviewerBlocked]);
  await sql(W1,"UPDATE agent_event_queue SET created_at=created_at-interval '65 seconds' WHERE id=ANY($1)",[seed.ids]);
  const later=await emit("published","post-3");
  chk("중복 금지 시간이 지난 별도 사건을 받는다",later.ids.length===2);
  await sql(W1,"UPDATE agent SET requesters='[]' WHERE key='editor'");
  await due(later.ids);
  await drain(2);
  chk("실행 직전 앱 요청권을 회수하면 접수한 작업도 시작하지 않는다",calls.length===3 && (await read(later.ids)).every(r=>r.state==="canceled"));
});
