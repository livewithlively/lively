// 설치 앱이 도구를 받고 서버가 확인한 호출·작업 신원으로 돌아오는 과정. 실제 외부 배차는 하지 않는다.
import "../../../scripts/test-app-isolation.mjs";
import "../../../scripts/test-apps-root.mjs";
import { D,policyWorld } from "./test-world.mjs";

await policyWorld("app_dispatch",async ({W1,inW,sql,chk,attempt,define,open,token,callIt,scopes,at})=>{
  const here=fn=>inW(W1,fn);
  const q=(text,values)=>sql(W1,text,values);
  const {registry}=await import(D+"/capabilities/index.js");
  const {registerAppMcpExecutor}=await import(D+"/apps/app-mcp-executors.js");
  const {agentAppsForAdmin,setAgentApp}=await import(D+"/apps/agent-assignment.js");
  const cs=await import(D+"/apps/app-server-call-store.js");
  const js=await import(D+"/apps/app-jobs-store.js");
  const calls=await import(D+"/apps/app-server-call.js");
  const jobs=await import(D+"/apps/app-jobs.js");
  const {appServerUserId}=await import(D+"/apps/app-server-id.js");
  const {enqueueSignal,deliverSignals}=await import(D+"/agent-runtime/event-queue.js");
  const agent="publisher",appId="bulletin",tool="bulletin_send";
  let caller;
  const off=registerAppMcpExecutor({kind:"bookmarks",call:async c=>{caller=c.caller;return {data:{received:true}};}});
  try {
    const manifest={id:appId,title:"검토할 글",version:"1.0.0",
      permissions:{scopes:["memory"],tools:["app_signal","task_set_status_v6","task_update_v6"]},
      provides:{events:[{key:"published",title:"글 등록"}]},
      mcp_tools:[{name:tool,description:"검토할 글의 등록을 확인합니다.",level:"L1",run:{kind:"bookmarks"}}]};
    const boss={userId:"boss",email:"",scopes:[...scopes,"admin","runtime"],tokenSource:"session"};
    await here(()=>registry.get("org_app_install").handler({source:{kind:"inline",
      files:[{path:"lively-app.json",content:JSON.stringify(manifest)}]}},boss,{source:"rest"}));
    await define(W1,{key:agent,name:"발행인",sponsor_member:"sp",charter_md:"글을 등록합니다."});
    await define(W1,{key:"editor",name:"편집인",sponsor_member:"sp",charter_md:"새 글을 봅니다.",
      routines:[{key:"review",title:"글 검토",cron:"",enabled:true,task_md:"글을 검토하세요."}],
      requesters:[{kind:"all"},{kind:"app",id:appId}]});
    const record=await import(D+"/v6/record/service.js");
    await here(()=>record.call("agent_trigger_set",{surface:"web",member:"sp",asker:"sp"},
      {agent:"editor",trigger:"received",revision:0,apply:true,reason:"글을 검토합니다.",
        patch:{app:appId,name:"published",kind:"event",duty:"review",delay_seconds:300}}));
    const set=async allow=>{
      const state=await here(()=>agentAppsForAdmin(agent));
      const {release}=state.apps.find(a=>a.id===appId);
      return here(()=>setAgentApp(agent,{app:appId,allow,revision:state.revision,release,reason:"새 글을 등록합니다."},"boss"));
    };
    await set(true);
    const requester={trigger:"schedule",createdBy:null,appId:null,
      actor:{system:"lively",externalId:"agent:"+agent,kind:"automation",standing:"unknown",assurance:"none",memberId:null}};
    const [{id:project}]=await q("INSERT INTO project(name,created_by,invite_only) VALUES('검토','sp',false) RETURNING id");
    const [linked,otherTask]=await q(`INSERT INTO project(name,level,parent_id,status,created_by)
      VALUES ('연계 과업','task',$1,'todo','sp'),('별도 과업','task',$1,'todo','sp') RETURNING id`,[project]);
    const start=async ()=>{
      const [parent]=await q(`INSERT INTO org_agent_run(conversation_id,state,requester,requester_key,mode,audience,asked_agent,prompt,work)
      VALUES(1,'running',$1,'k','autonomous','{}',$2,'글을 등록합니다.',$3) RETURNING id`,
      [JSON.stringify(requester),agent,JSON.stringify({agentKey:agent,routine:"publish",taskId:linked.id})]);
      return open({agent,conv:null,mode:"autonomous",run:"r"+parent.id,requester,
        audience:{scope:"group",placeKey:"lively:work:"+agent,memberId:null,hasExternal:false}});
    };
    const run=await start();
    const invoked=await callIt(await token(run.id),tool,{lively_request_id:"first-post"});
    chk("공개 앱의 도구에는 승인 번호·판과 실행 원인을 따로 전달한다",
      invoked.ok && !!caller?.assignment?.id && !!caller.assignment.release && caller.originRun===run.id);
    const requesterId=caller?.userId ?? run.r.policy.identity.memberId;
    const shared={appId,requester:requesterId,variant:"pub",alias:"cur",functionName:"f",
      timeoutS:600,unattended:true,originRun:run.id,assignment:caller?.assignment};
    const create=extra=>here(()=>cs.insertAppCall({...shared,purpose:"mcp_tool",tool,requesterName:agent,level:"L1",scopes:[],...extra}));
    const claim=entry=>here(()=>calls.onCallClaim(entry.row.id,{appId},entry.secret));
    const made=await create({});
    const active=await attempt(()=>claim(made));
    const limited=await attempt(async()=>claim(await create({assignment:undefined})));
    const other=await attempt(async()=>claim(await create({assignment:{...caller?.assignment,release:"different"}})));
    chk("기존 실행 원인만 있거나 다른 판이면 배차할 수 없다",limited.threw && other.threw);
    const caps={workspace:1,app:1};
    // 서로 다른 두 발행을 검증하려면 실행 원인도 달라야 한다. 같은 원인의 같은 업무는 아래에서 한 번만 받는다.
    const jobRun=await start();
    await here(()=>js.insertAppJob({...shared,originRun:jobRun.id,lambdaVersion:"1",tokenHash:null,route:"/submit",body:"{}",bodyBytes:2,
      label:null,source:"mcp-tool",parentId:null,depth:0,scopeCeiling:[]},()=>null,caps));
    const [queued]=await here(()=>js.claimDispatchable(caps));
    const job=await attempt(()=>here(()=>jobs.onJobClaim(queued.row.id,{appId},queued.secret)));
    chk("같은 담당·승인·판에 한해 서버 호출과 작업을 시작할 수 있고 승인 번호를 공개하지 않는다",
      !!active.out?.run && !!job.out?.run && !("agent_assignment" in made.row) && !("agent_assignment" in queued.row));
    if (!active.out?.run || !job.out?.run) return;
    const srv={userId:appServerUserId(W1,appId),appId};
    const principals=[()=>here(()=>calls.resolveCallRunPrincipal(srv,active.out.run)),()=>here(()=>jobs.resolveJobRunPrincipal(srv,job.out.run))];
    const [inCall,inJob]=await Promise.all(principals.map(f=>f()));
    chk("후속 호출의 신원은 담당 본인이며 처음 허용한 빈 권한 범위를 넓히지 않는다",
      [inCall,inJob].every(p=>p.userId===requesterId && !p.scopes.length && !p.run));
    const {appServerPolicy}=await import(D+"/apps/app-server-store.js");
    const {parseJobCredential}=await import(D+"/apps/app-jobs-plan.js");
    await q(`INSERT INTO org_app_server(app_id,function_name,cur_lambda_version,cur_guard)
      VALUES ($1,'local-test','1',6)`,[appId]);
    const dispatched=[];
    const deps={policy:async()=>({...await appServerPolicy(),jobs_running_app:3,jobs_running_workspace:4}),
      env:()=>({}),domain:()=>"local.test",slug:()=>"ws",now:Date.now,
      invokeAsync:async (_env,_fn,_version,body)=>{dispatched.push(parseJobCredential(body.headers["x-lively-identity"]));}};
    const input={route:"/api/jobs/publish",body:{}};
    const forged=await attempt(()=>here(()=>jobs.startAppJob({...input,app_id:appId,assignment:caller.assignment},
      {userId:requesterId,scopes:[]},{},deps)));
    chk("요청 본문에 승인 번호를 적어도 배차 근거가 되지 않는다",
      [400,403].includes(forged.status) && !dispatched.length);
    const nested=await here(()=>jobs.startAppJob(input,inCall,{},deps));
    const handoff=dispatched.find(d=>d?.id===nested.id);
    const next=await here(()=>jobs.onJobClaim(nested.id,{appId},handoff.secret));
    const nextPrincipal=()=>here(()=>jobs.resolveJobRunPrincipal(srv,next.run));
    const nextOwner=await nextPrincipal();
    principals.push(nextPrincipal);
    chk("서버가 다시 시작한 작업도 같은 승인 범위와 실행 원인만 잇는다",
      nextOwner.userId===requesterId && !nextOwner.scopes.length && !nextOwner.run &&
      (await q("SELECT origin_run FROM org_app_job WHERE id=$1",[nested.id]))[0]?.origin_run===run.id);
    const event={name:"published",kind:"event",event_id:"registered",fields:{post:1}};
    const {mintAppServerFunctionToken}=await import(D+"/apps/app-server-auth.js");
    const {getActiveGrant,upsertGrant,revokeGrant}=await import(D+"/org/store/apps.js");
    const {appToolAllowed}=await import(D+"/apps/principal.js");
    const fn=await here(()=>mintAppServerFunctionToken(appId,"boss"));
    const send=async (identity,path,input)=>{
      const res=await fetch(at+path,{method:"POST",
        headers:{authorization:"Bearer "+fn.token,"x-lively-identity":identity,"content-type":"application/json"},
        body:JSON.stringify(input)});
      const body=await res.text();
      let data;
      try { data=JSON.parse(body); } catch { /* 오류 본문은 출력하지 않는다. */ }
      return {status:res.status,ids:data?.ids,private:!body.includes(caller.assignment.id) && !body.includes(caller.assignment.release),
        linked:body.includes("실행 결과와 완료 기준")};
    };
    const post=(identity,id)=>send(identity,"/api/ui/app-signal",{...event,event_id:id});
    chk("에이전트에게 따로 개인 동의를 부여하지 않았다",!await here(()=>getActiveGrant(appId,requesterId)));
    const posts=[await post(active.out.run,event.event_id),await post(job.out.run,"http-job")];
    chk("개인 동의가 없어도 배정한 서버 호출과 작업에서 HTTP로 사건을 전달하고 승인 번호는 노출하지 않는다",
      posts.every(p=>p.status===200 && p.ids?.length===1 && p.private) && posts[0].ids[0]!==posts[1].ids[0],
      posts.map(p=>p.status));
    const gate=(p,name="app_signal")=>here(()=>appToolAllowed(p,name));
    chk("배정된 도구여도 상한·다른 신원·다른 앱·중복 경로를 넘지 못하며 미배정 도구와 세션 배관도 막는다",
      !await gate({...inJob,toolCeiling:[]}) && !await gate({...inCall,userId:"sp"}) &&
      !await gate({...inCall,appId:"other"}) && !await gate({...inCall,appId:undefined}) &&
      !await gate({...inCall,appJobId:inJob.appJobId}) &&
      !await gate(inCall,"knowledge_get") && !await gate(inJob,"whoami"));
    const receipt=await here(()=>enqueueSignal(appId,requesterId,event,undefined,inCall.appCallId));
    const repeat=await post(active.out.run,"same-origin");
    chk("같은 사건의 재접수는 같은 번호를 반환하고 같은 원인으로 같은 일을 반복하지 않는다",
      receipt.replayed && receipt.ids.length===1 && receipt.ids[0]===posts[0].ids?.[0] && repeat.status===200 && repeat.ids?.length===0);
    // 과업 쓰기 권한을 갖춘 별도 호출과 그 호출이 시작한 작업도 최초 실행의 완료 절차를 따른다.
    const editCall=await claim(await create({scopes:["memory"]}));
    const editAs=await here(()=>calls.resolveCallRunPrincipal(srv,editCall.run));
    const editJob=await here(()=>jobs.startAppJob(input,editAs,{},deps));
    const dispatchedJob=dispatched.find(d=>d?.id===editJob.id);
    const editRun=await here(()=>jobs.onJobClaim(editJob.id,{appId},dispatchedJob.secret));
    const change=(identity,id,path,status)=>send(identity,"/api/ui/v6/tasks/"+id+path,{status,reason:"원문을 확인했습니다."});
    const taskStatus=async id=>(await q("SELECT status FROM project WHERE id=$1",[id]))[0].status;
    const limitedEdit=await change(active.out.run,linked.id,"/status","done");
    chk("도구를 허용해도 호출의 빈 권한 상한을 넘어 과업을 수정하지 못한다",limitedEdit.status===403,limitedEdit.status);
    const edited=await change(editCall.run,linked.id,"","in_progress");
    chk("허용받은 서버 호출은 연계 과업의 진행 상태를 바꿀 수 있다",edited.status===200 && await taskStatus(linked.id)==="in_progress",edited.status);
    const guarded=[];
    for (const identity of [editCall.run,editRun.run]) for (const path of ["/status",""])
      guarded.push(await change(identity,linked.id,path,"done"));
    chk("서버와 하위 작업 모두 최초 과업을 증빙 없이 완료할 수 없다",
      guarded.every(x=>x.status===409 && x.linked && x.private) && await taskStatus(linked.id)==="in_progress",guarded.map(x=>x.status));
    const regular=await change(editRun.run,otherTask.id,"/status","done");
    chk("같은 작업에서 원래 편집할 수 있는 별도 과업의 완료는 유지한다",
      regular.status===200 && await taskStatus(otherTask.id)==="done",regular.status);
    await q("UPDATE org_app SET installed_at=installed_at+interval '1 second' WHERE id=$1",[appId]);
    chk("앱 이름과 도구가 같아도 다른 설치에 이전 배정을 재사용할 수 없다",!await gate(inCall) && !await gate(inJob));
    await q("UPDATE org_app SET installed_at=installed_at-interval '1 second' WHERE id=$1",[appId]);
    await here(()=>upsertGrant(appId,"sp",[],["app_signal"]));
    const human=await create({requester:"sp",assignment:undefined,originRun:undefined});
    const asPerson={appServer:true,appId,userId:"sp",appCallId:human.row.id};
    chk("배정이 없는 사람의 서버 호출은 당사자 동의와 도구 상한을 지킨다",
      await gate(asPerson) && !await gate(asPerson,"knowledge_get") && !await gate({...asPerson,toolCeiling:[]}));
    await here(()=>revokeGrant(appId,"sp"));
    chk("배정이 없는 사람의 동의 철회도 즉시 반영한다",!await gate(asPerson));
    await set(false);await set(true);
    const beforeDenied=(await q("SELECT id FROM agent_event_queue")).length;
    const denied=[await post(active.out.run,"stale-call"),await post(job.out.run,"stale-job")];
    chk("재승인해도 이전 HTTP 호출과 작업의 권한이 되살아나지 않는다",denied.every(p=>p.status===403 && p.private) &&
      !await gate(inCall) && !await gate(inJob) && (await q("SELECT id FROM agent_event_queue")).length===beforeDenied,
      denied.map(p=>p.status));
    const stale=await Promise.all(principals.map(f=>attempt(f)));
    const reissue=await attempt(()=>here(()=>enqueueSignal(appId,requesterId,{...event,event_id:"new"},inJob.appJobId)));
    const waiting=posts.flatMap(p=>p.ids??[]);
    await q("UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE id=ANY($1)",[waiting]);
    let starts=0;
    await here(()=>deliverSignals(async ()=>{starts++;return {status:"accepted",runId:"r123"};}));
    const queuedEvents=await q("SELECT state FROM agent_event_queue WHERE id=ANY($1)",[waiting]);
    chk("회수 후 다시 승인해도 이전 호출·작업·대기 사건은 되살리지 않는다",
      stale.every(r=>r.status===403) && reissue.status===403 && !starts && queuedEvents.length===2 && queuedEvents.every(e=>e.state==="canceled"));
  } finally {off();}
});
