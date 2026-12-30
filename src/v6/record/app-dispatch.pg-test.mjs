// 설치 앱이 도구를 받고 서버가 확인한 호출·작업 신원으로 돌아오는 과정. 실제 외부 배차는 하지 않는다.
import "../../../scripts/test-app-isolation.mjs";
import "../../../scripts/test-apps-root.mjs";
import { D,policyWorld } from "./test-world.mjs";

await policyWorld("app_dispatch",async ({W1,inW,sql,chk,attempt,define,open,token,callIt,scopes})=>{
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
    const manifest={id:appId,title:"검토할 글",version:"1.0.0",permissions:{tools:["app_signal"]},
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
    const [parent]=await q(`INSERT INTO org_agent_run(conversation_id,state,requester,requester_key,mode,audience,asked_agent,prompt,work)
      VALUES(1,'running',$1,'k','autonomous','{}',$2,'글을 등록합니다.',$3) RETURNING id`,
      [JSON.stringify(requester),agent,JSON.stringify({agentKey:agent,routine:"publish"})]);
    const run=await open({agent,conv:null,mode:"autonomous",run:"r"+parent.id,requester,
      audience:{scope:"group",placeKey:"lively:work:"+agent,memberId:null,hasExternal:false}});
    const invoked=await callIt(await token(run.id),tool,{});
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
    await here(()=>js.insertAppJob({...shared,lambdaVersion:"1",tokenHash:null,route:"/submit",body:"{}",bodyBytes:2,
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
    const receipt=await here(()=>enqueueSignal(appId,requesterId,event,undefined,inCall.appCallId));
    chk("해당 판에 허용한 사건을 실제 담당의 신원으로 등록한다",receipt.ids.length===1);
    await set(false);await set(true);
    const stale=await Promise.all(principals.map(f=>attempt(f)));
    const reissue=await attempt(()=>here(()=>enqueueSignal(appId,requesterId,{...event,event_id:"new"},inJob.appJobId)));
    await q("UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE id=ANY($1)",[receipt.ids]);
    let starts=0;
    await here(()=>deliverSignals(async ()=>{starts++;return {status:"accepted",runId:"r123"};}));
    const [queuedEvent]=await q("SELECT state FROM agent_event_queue WHERE id=ANY($1)",[receipt.ids]);
    chk("회수 후 다시 승인해도 이전 호출·작업·대기 사건은 되살리지 않는다",
      stale.every(r=>r.status===403) && reissue.status===403 && !starts && queuedEvent?.state==="canceled");
  } finally {off();}
});
