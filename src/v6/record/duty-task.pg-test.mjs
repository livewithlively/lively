// 사용자와 담당의 과업 접근, 원본 권한 변경, 실사건 및 업무 결과의 근거를 확인한다.
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("duty_task", async ({W1, inW, sql, define, chk, record, attempt})=>{
  const {workBrief}=await import(D+"/v6/record/work-brief.js");
  const {canReceiveProductEvent,canRequestProductReview}=await import(D+"/apps/product-events.js");
  const {publishAppEvent,deliverSignals,sourceTaskForRun}=await import(D+"/agent-runtime/event-queue.js");
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const key="reader", app="projects";
  const manifest=parseAppManifest({id:app,version:"1.0.0",title:"프로젝트",permissions:{tools:["app_signal"]},
    provides:{events:[{key:"task.overdue",title:"기한 경과"}]}});
  await sql(W1,"INSERT INTO org_app(id,version,manifest,status,title,content_hash) VALUES($1,'1.0.0',$2,'active','프로젝트','test')",[app,JSON.stringify(manifest)]);
  await define(W1,{key,name:"과업 담당",sponsor_member:"sp",charter_md:"확인한다.",requesters:[{kind:"all"},{kind:"app",id:app}]});
  const [{member_id}]=await sql(W1,"SELECT member_id FROM agent WHERE key=$1",[key]);
  const [p]=await sql(W1,"INSERT INTO project(level,name,status,created_by,invite_only) VALUES('project','초대제','active','u1',true) RETURNING id");
  const [t]=await sql(W1,"INSERT INTO project(level,name,status,created_by,parent_id) VALUES('task','할 일','todo','u1',$1) RETURNING id",[p.id]);
  const fields={project_id:Number(p.id),task_id:Number(t.id)};
  const canRead=(who)=>inW(W1,()=>canRequestProductReview(app,fields,who));
  const canReceive=()=>inW(W1,()=>canReceiveProductEvent(app,fields,key));
  const invite=(member)=>sql(W1,"INSERT INTO project_member(project_id,member_id) VALUES($1,$2)",[p.id,member]);
  const revoke=(member)=>sql(W1,"DELETE FROM project_member WHERE project_id=$1 AND member_id=$2",[p.id,member]);
  const call=(name,args={})=>inW(W1,()=>record.call(name,{surface:"web",member:"sp",admin:false},{agent:key,...args}));
  const save=async (tool="agent_duty_set")=>call(tool,{revision:(await call("agent_duties")).revision,duty:"review",
    patch:{title:"과업 검토",task_md:"담당 과업의 상태를 확인한다",task_id:fields.task_id,enabled:true},reason:"과업 연결",apply:true});
  await invite(member_id);
  chk("초대제 과업의 요청자와 담당은 자신의 권한만 쓴다",await canReceive() && !await canRead("sp") && await canRead("u1"));
  chk("담당만 볼 수 있는 비공개 과업을 사람이 권한 없이 연결할 수 없다",
    (await attempt(()=>save("agent_duty_preview"))).code==="forbidden" && (await attempt(()=>save())).code==="forbidden");
  await invite("sp");
  await revoke(member_id);
  chk("요청자만 볼 수 있어도 확인과 저장을 막는다",await canRead("sp") && !await canReceive() &&
    (await attempt(()=>save("agent_duty_preview"))).code==="forbidden" && (await attempt(()=>save())).code==="forbidden");
  await invite(member_id);
  const result=await save();
  const brief=()=>inW(W1,()=>workBrief({agentKey:key,routine:"review",trigger:"manual",wokenBy:"sp"}));
  chk("둘 다 볼 수 있는 과업만 승인된 업무와 실행 사본에 연결한다",result.status==="applied" &&
    (await brief()).brief.taskId===fields.task_id);
  await call("agent_trigger_set",{trigger:"late",revision:0,reason:"기한을 확인한다",apply:true,
    patch:{app,kind:"event",name:"task.overdue",duty:"review",mapping:{project:"project_id"}}});
  // 구독한 뒤 기한을 넘긴 과업만 실제 발행 대상이다. 원본의 기한과 구독 시각도 함께 맞춘다.
  const [{due_date}]=await sql(W1,`UPDATE project SET due_date=to_char((now() AT TIME ZONE 'Asia/Seoul')::date-1,'YYYY-MM-DD')
    WHERE id=$1 RETURNING due_date`,[t.id]);
  await sql(W1,"UPDATE agent_work_trigger SET updated_at=now()-interval '2 days' WHERE agent_key=$1 AND key='late'",[key]);
  const previewLate=patch=>call("agent_trigger_preview",{trigger:"late",revision:1,patch,
    sample:{event_id:"late-preview",fields:{...fields,due_date}}});
  const current=await previewLate({}), revised=await previewLate({priority:1});
  chk("기한 경과 시험에서 기존 규칙은 원래 구독일, 새 판은 저장할 날짜로 검사한다",
    current.simulation?.would_execute && current.simulation.sender_check==="product_event" &&
    revised.simulation?.matched===false && !revised.simulation.would_execute &&
    revised.simulation.reasons.some(r=>r.includes("구독")) &&
    !(await sql(W1,"SELECT 1 FROM agent_event_queue WHERE signal->>'event_id'='late-preview'")).length,
    [current.simulation?.would_execute,revised.simulation?.would_execute]);
  const emit=(event_id)=>inW(W1,()=>publishAppEvent(app,{kind:"event",name:"task.overdue",event_id,fields:{...fields,due_date}},{scheduled:true}));
  const take=async id=>{
    let run=null;
    await sql(W1,"UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE id=$1",[id]);
    await inW(W1,()=>deliverSignals(async r=>{
      if (r.eventId!==id) throw new Error("다른 사건");
      const [row]=await sql(W1,`INSERT INTO org_agent_run(conversation_id,state,requester,requester_key,mode,audience,asked_agent,prompt,work,source_event)
        VALUES(1,'running',$1::jsonb,'k','autonomous','{}',$2,'업무',$3::jsonb,$4) RETURNING id`,
        [JSON.stringify(r.requester),key,JSON.stringify({agentKey:key,routine:r.routine}),id]);
      run="r"+row.id;
      return {status:"accepted",runId:run};
    },1));
    return run;
  };
  const sent=await emit("late-1");
  const accepted=await take(sent.ids[0]);
  chk("입력에서 과업 번호를 제외해도 서버가 확인한 원본 사건에 연결한다",sent.ids.length===1 &&
    await inW(W1,()=>sourceTaskForRun(accepted))===fields.task_id);
  const next=await emit("late-2");
  await revoke(member_id);
  chk("접수 뒤 담당 권한을 회수하면 예약·수동 실행, 새 사건과 대기 중인 사건을 모두 보류한다",
    next.ids.length===1 && !(await brief()).ok && !(await emit("late-3")).ids.length && !await take(next.ids[0]));
});
