// 실제 웍스 두 곳에 설치한 앱의 쓰기, 구독, 승인, 업무 접수, 결과와 과업 상태까지 잇는다.
// 외부 계정과 하네스는 사용하지 않는다. 시험 큐의 대기 시각만 앞당기고 전용 실행기로 직접 꺼낸다.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("product_work",async ({W1,W2,P,chk,sql,record,define,inW,own,mintToken,callIt,scopes,token})=>{
  const here=fn=>inW(W1,fn), q=(t,p)=>sql(W1,t,p);
  const {createRuntime}=await import(D+"/agent-runtime/runtime.js");
  const {FakeExecutor}=await import(D+"/agent-runtime/examples.js");
  const {deliverSignals,sourceTaskForRun}=await import(D+"/agent-runtime/event-queue.js");
  const {checkOverdueTasks,eventForTask}=await import(D+"/apps/product-events.js");
  const {flushProductEvent,stageProductEvent}=await import(D+"/apps/product-outbox.js");
  const {itemsPool}=await import(D+"/db/client.js");
  const {setTaskCompletionRule}=await import(D+"/apps/task-results.js");
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const person=await here(()=>mintToken({userId:"u1",memberId:"u1",scopes,
    followMemberScopes:true,expiresInSec:600,label:"과업 증빙 시험"},"pgt")).then(x=>x.token);
  for(const app of ["projects","company-brain"]){
    const manifest=parseAppManifest(JSON.parse(readFileSync(new URL("../../apps/builtin/"+app+"/lively-app.json",import.meta.url),"utf8")));
    await q(`INSERT INTO org_app(id,version,title,manifest,status,content_hash,source,enabled)
      VALUES ($1,$2,$3,$4,'active','test','{"kind":"builtin"}',true)`,[app,manifest.version,manifest.title,JSON.stringify(manifest)]);
  }
  const key="worker";
  await define(W1,{key,name:"담당",sponsor_member:"sp",charter_md:"확인 항목을 검토한다.",
    routines:[{key:"review",title:"변경 점검",task_md:"변경 내용을 확인한다.",enabled:true,cron:""}],
    requesters:[{kind:"all"},{kind:"app",id:"projects"},{kind:"app",id:"company-brain"}]});
  const [{member_id}]=await q("SELECT member_id FROM agent WHERE key=$1",[key]);
  const [{id:projectId}]=await q("INSERT INTO project(name,created_by,invite_only) VALUES('후속 검토','u1',false) RETURNING id");
  const subscribe=(trigger,name,app="projects",mapping={project:"project_id"},extra={})=>here(()=>
    record.call("agent_trigger_set",{surface:"web",member:"sp",asker:"sp"},
      {agent:key,trigger,revision:0,apply:true,reason:"변경 내용을 확인합니다.",
        patch:{app,kind:"event",name,duty:"review",delay_seconds:600,mapping,...extra}}));
  await subscribe("newtask","task.created");
  const queued=async name=>q("SELECT * FROM agent_event_queue WHERE signal->>'name'=$1 ORDER BY created_at,id",[name]);
  const quick=[],executor=new FakeExecutor(),account={kind:"workspace_key",provider:"anthropic"};
  const runtime=createRuntime({policy:()=>P,messenger:()=>null,executor,
    account:async()=>({account,use:account,availability:{available:true,code:"ready",message:"",fix:null,until:null}}),
    isManager:async()=>false,later:(fn,ms)=>{if(ms<=100)quick.push(fn);},now:Date.now});
  const drain=()=>here(async()=>{while(quick.length)await quick.shift()();});
  const create=async title=>{
    const res=await callIt(person,"task_create_v6",{projectId,name:title,assignees:[member_id]});
    if(!res.ok || !res.json?.task) throw new Error("과업 생성 실패 "+res.text.slice(0,240));
    return res.json.task;
  };
  const start=async (id,name="task.created")=>{
    const row=(await queued(name)).find(r=>r.signal.fields.task_id===id);
    if(!row) throw new Error("접수한 사건이 없습니다.");
    await q("UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE id=$1",[row.id]);
    let launched;
    await here(()=>deliverSignals(async r=>(launched=await runtime.startWork(r)),1));
    await drain();
    return launched?.runId;
  };
  const finish=async(runId,out={status:"done",text:"검토 자료는 원래 실행에서만 엽니다."})=>{
    const last=executor.of(runId).at(-1);
    if(!last){
      const result=await q("SELECT state,work->>'agentKey' AS agent FROM org_agent_run WHERE id=$1",[runId?.slice(1)]);
      throw new Error("업무가 시작되지 않았습니다. "+JSON.stringify(result));
    }
    executor.end(last.ref,out);
    await here(()=>runtime.segmentEnded(last.ref));
    await drain();
  };
  const proof=async id=>callIt(person,"task_work_results_v6",{id}).then(r=>r.json?.results?.[0]);
  const status=async id=>(await q("SELECT status FROM project WHERE id=$1",[id]))[0].status;
  const addChecks=async task=>{
    const [{id:list}]=await q("INSERT INTO task_checklist(task_id,name) VALUES($1,'점검') RETURNING id",[task]);
    const [{id}]=await q("INSERT INTO task_checklist_item(checklist_id,name,done) VALUES($1,'원문 확인',true) RETURNING id",[list]);
    await here(()=>setTaskCompletionRule(task,"checklist",{userId:"u1"},false));
    return id;
  };
  const task=await create("회의 변경 사항");
  await here(async()=>flushProductEvent(await stageProductEvent(itemsPool,"projects",
    eventForTask(null,task,projectId),{user:{userId:"u1"}})));
  const events=await queued("task.created");
  chk("01 공개 과업을 만들면 재전송해도 제목 없는 사건 한 건을 접수한다",events.length===1 &&
    events[0].signal.fields.task_id===task.id && !JSON.stringify(events[0]).includes(task.name),events.map(r=>r.signal));
  chk("02 다른 웍스에는 같은 사건을 만들지 않는다",!(await sql(W2,"SELECT id FROM agent_event_queue")).length);
  const run=await start(task.id);
  chk("03 변환한 입력에서 제외한 과업 번호도 원래 사건을 통해 확인한다",
    !!run && await here(()=>sourceTaskForRun(run))===task.id,run);
  if(!run) { console.error((await queued("task.created")).map(r=>[r.state,r.reason])); return; }
  const close=await callIt(await token(run),"task_set_status_v6",{id:task.id,status:"done",reason:"업무 수행 중"});
  chk("04 접수한 담당이 자기 실행을 완료 기준으로 대신할 수 없다",!close.ok && await status(task.id)==="todo",close.text.slice(0,140));
  await finish(run);
  const recorded=await proof(task.id);
  chk("05 결과와 담당을 남겨도 수동 검토 과업을 완료하지 않고 본문을 공개하지 않는다",recorded?.proof==="review" &&
    recorded.run_id===run && await status(task.id)==="todo" && !JSON.stringify(recorded).includes("검토 자료"),recorded);
  const auto=await create("자동 점검");
  await q("UPDATE project SET status_raw='검수 대기' WHERE id=$1",[auto.id]);
  await addChecks(auto.id);
  const approved=await start(auto.id);
  await finish(approved);
  const completed=await proof(auto.id);
  chk("06 지정한 내용과 담당과 권한과 증빙이 모두 맞을 때에만 완료한다",await status(auto.id)==="done" &&
    completed?.proof==="completed" && completed.checks===1 && completed.total===1,completed);
  const [closed]=await q("SELECT status,status_raw,status_category,completed_at FROM project WHERE id=$1",[auto.id]);
  chk("06a 자동 완료한 과업에 앞서 쓰던 사용자 지정 상태가 남지 않는다",closed.status==="done" &&
    closed.status_raw===null && closed.completed_at!=null,closed);
  const changed=await create("변경 항목 검토");
  const item=await addChecks(changed.id);
  const pending=await start(changed.id);
  await q("UPDATE task_checklist_item SET name='추가 원문 두 건' WHERE id=$1",[item]);
  await finish(pending);
  chk("07 실행 중 확인 항목을 바꾸면 체크된 수가 같아도 다시 검토한다",await status(changed.id)==="todo" && (await proof(changed.id))?.proof==="review");
  // 실행하는 동안 과업에 일어난 일. 맡긴 내용과 완료 기준이 그대로일 때만 저절로 완료한다.
  const during=async(title,act)=>{
    const job=await create(title), check=await addChecks(job.id), run=await start(job.id);
    const said=await act({id:job.id,run,check,agent:await token(run)});
    await finish(run);
    return {status:await status(job.id),proof:(await proof(job.id))?.proof,said};
  };
  const ok=r=>{ if(!r.ok) throw new Error(r.text.slice(0,240)); return r.text.slice(0,60); };
  const moved=await during("진행 표시와 기한",async({id,agent})=>[
    ok(await callIt(agent,"task_update_v6",{id,status:"in_progress"})),
    ok(await callIt(person,"task_update_v6",{id,due_date:"2027-03-01",priority:"high"})),
    await q("UPDATE project SET sort=5,updated_at=now() WHERE id=$1",[id])]);
  chk("07a 실행 중에 진행 상태와 기한과 순서가 바뀌어도 확인을 마친 과업은 완료한다",moved.status==="done" && moved.proof==="completed",moved);
  const noted=await during("결과를 본문에 적기",async({id,agent})=>[
    ok(await callIt(agent,"task_update_v6",{id,append_description:"확인한 원문은 두 건입니다."})),
    ok(await callIt(agent,"task_update_v6",{id,append_description:"세 번째 원문도 확인했습니다."}))]);
  chk("07b 담당이 같은 실행에서 본문에 결과를 적은 것은 맡긴 내용의 변경이 아니다",noted.status==="done" && noted.proof==="completed",noted);
  const asked=await during("추가 요청",async({id})=>ok(await callIt(person,"task_update_v6",{id,append_description:"영문 자료도 확인해 주세요."})));
  chk("07c 실행 중에 사람이 본문을 고치면 사람이 다시 검토한다",asked.status==="todo" && asked.proof==="review",asked);
  const mixed=await during("추가 요청 뒤 결과",async({id,agent})=>[
    ok(await callIt(person,"task_update_v6",{id,append_description:"영문 자료도 확인해 주세요."})),
    ok(await callIt(agent,"task_update_v6",{id,append_description:"확인한 원문은 두 건입니다."}))]);
  chk("07d 사람이 고친 뒤 담당이 결과를 적어도 앞의 변경을 가리지 않는다",mixed.status==="todo" && mixed.proof==="review",mixed);
  const ruled=await during("완료 기준 변경",async({id})=>{
    await here(()=>setTaskCompletionRule(id,"review",{userId:"u1"},false));
    await here(()=>setTaskCompletionRule(id,"checklist",{userId:"u1"},false));
    const [{id:list}]=await q("SELECT id FROM task_checklist WHERE task_id=$1",[id]);
    await q("INSERT INTO task_checklist_item(checklist_id,name,done) VALUES($1,'번역 확인',true)",[list]);
    await here(()=>setTaskCompletionRule(id,"checklist",{userId:"u1"},false));
  });
  chk("07e 실행 중에 완료 기준을 바꾸면 새 기준이 모두 체크돼 있어도 사람이 검토한다",ruled.status==="todo" && ruled.proof==="review",ruled);
  // 완료 권한을 확인하는 조회가 끊긴다. 권한이 없다는 답과 구분해야 한다. 같은 조회를 실행 쪽에서도 하므로 부른 자리를 본다.
  const cutOff=async(times,title)=>{
    const ask=pg.Client.prototype.query, depth=Error.stackTraceLimit;
    let cuts=0;
    try {
      const out=await during(title,async({id})=>{
        Error.stackTraceLimit=80;
        pg.Client.prototype.query=function(...sent) {
          if (cuts>=times || !/FROM org_tool WHERE kind='builtin'/.test(String(sent[0]?.text ?? sent[0])) || !/task-results/.test(new Error().stack)) return ask.apply(this,sent);
          cuts++;
          const gone=Object.assign(new Error("연결이 끊겼습니다."),{code:"08006"}), told=sent.findLast(v=>typeof v==="function") ?? sent[0]?.callback;
          if (told) { setImmediate(told,gone); return; }
          return Promise.reject(gone);
        };
        return id;
      });
      return {...out,cuts};
    } finally { pg.Client.prototype.query=ask; Error.stackTraceLimit=depth; }
  };
  const blink=await cutOff(1,"잠깐 끊긴 연결");
  chk("★ 07f 권한을 확인하는 조회가 잠깐 끊겨도 다시 확인하고 과업을 완료한다",blink.cuts===1 && blink.status==="done" && blink.proof==="completed",blink);
  const dark=await cutOff(3,"계속 끊긴 연결");
  await here(()=>runtime.sweep());
  await drain();
  const settled=await proof(dark.said);
  chk("★ 07g 끝내 확인하지 못한 채 실행이 닫히면 권한 제한으로 적지 않고 사람이 검토하게 남긴다",dark.cuts===3 && !dark.proof &&
    settled?.proof==="review" && settled.checks===1 && await status(dark.said)==="todo",{dark,settled});
  const lost=await create("담당 변경");
  await addChecks(lost.id);
  const former=await start(lost.id);
  await q("UPDATE project SET assignee=NULL WHERE id=$1",[lost.id]);
  await q("DELETE FROM task_assignee WHERE task_id=$1",[lost.id]);
  await finish(former);
  chk("08 담당에서 제외된 뒤 결과가 와도 완료하지 않는다",await status(lost.id)==="todo" && (await proof(lost.id))?.proof==="restricted");
  const retry = await create("증빙 저장 중 연결 끊김");
  await addChecks(retry.id);
  const delayed = await start(retry.id);
  const { loadRun } = await import(D+"/v6/record/run-store.js");
  // 일회용 시험 DB에서 증빙 쓰기만 실패시켜 실제 트랜잭션이 함께 취소되는지 본다.
  await own.query("ALTER TABLE org_agent_run ADD CONSTRAINT test_task_proof CHECK (NOT (work ? 'taskProof')) NOT VALID");
  try {
    await finish(delayed);
  } finally {
    await own.query("ALTER TABLE org_agent_run DROP CONSTRAINT test_task_proof");
  }
  chk("08a 증빙을 쓰지 못해도 허용은 종료되며 과업 변경은 남지 않는다", (await here(()=>loadRun(delayed))).closed && await status(retry.id)==="todo" && !(await proof(retry.id)));
  await here(()=>runtime.sweep());
  await drain();
  const recovered = await proof(retry.id);
  chk("★ 08b 정비가 증빙을 다시 연결할 때 종료된 실행 권한으로 완료하지 않고 사람이 검토하게 남긴다",
    recovered?.proof==="review" && await status(retry.id)==="todo", recovered);
  await subscribe("late","task.overdue");
  await q("UPDATE project SET due_date=to_char((now() AT TIME ZONE 'Asia/Seoul')::date-1,'YYYY-MM-DD') WHERE id=$1",[task.id]);
  await here(()=>checkOverdueTasks());
  chk("09 구독 전에 지난 기한으로 새 업무를 시작하지 않는다",!(await queued("task.overdue")).length);
  await q("UPDATE agent_work_trigger SET updated_at=now()-interval '2 days' WHERE key='late'");
  await define(W1,{key:"newworker",name:"새 담당",sponsor_member:"sp",charter_md:"기한을 확인합니다.",
    routines:[{key:"review",title:"기한 점검",task_md:"지난 기한을 확인합니다.",enabled:true,cron:""}],
    requesters:[{kind:"app",id:"projects"}]});
  const recent=await here(()=>record.call("agent_trigger_set",{surface:"web",member:"sp",asker:"sp"},
    {agent:"newworker",trigger:"late",revision:0,apply:true,reason:"기한을 확인합니다.",
      patch:{app:"projects",kind:"event",name:"task.overdue",duty:"review",delay_seconds:600}}));
  await here(()=>checkOverdueTasks(Date.now()+70000));
  await here(()=>checkOverdueTasks(Date.now()+140000));
  const overdue=await queued("task.overdue");
  chk("10 같은 기한을 여러 번 검사해도 한 번만 받는다",overdue.length===1);
  chk("10a 기한이 지나고 합류한 담당은 같은 사건을 받지 않는다",
    recent.status==="applied" && overdue.length===1 && overdue[0].agent_key===key);
  // 기한이 지난 과업을 찾아 맡기고, 그 실행의 결과가 같은 과업의 증빙과 완료로 돌아오는 데까지 잇는다.
  const due=await create("기한이 지난 점검");
  await addChecks(due.id);
  const [{day}]=await q("SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date-1,'YYYY-MM-DD') AS day");
  await callIt(person,"task_update_v6",{id:due.id,due_date:day});
  await here(()=>checkOverdueTasks(Date.now()+210000));
  const lateRun=await start(due.id,"task.overdue"), lateSource=await here(()=>sourceTaskForRun(lateRun));
  await finish(lateRun);
  const lateProof=await proof(due.id);
  chk("10b 기한이 지난 과업으로 시작한 실행의 결과를 그 과업의 증빙으로 남기고 완료 조건을 만족하면 완료한다",lateSource===due.id &&
    lateProof?.run_id===lateRun && lateProof.proof==="completed" && await status(due.id)==="done",lateProof);
  const reviewRun=await start(task.id,"task.overdue");
  await finish(reviewRun);
  const reviewProof=await proof(task.id);
  chk("10c 완료 조건이 없는 과업은 증빙만 남기고 검토를 기다린다",reviewRun!==run && reviewProof?.run_id===reviewRun &&
    reviewProof.proof==="review" && await status(task.id)==="todo",reviewProof);
  await here(()=>checkOverdueTasks(Date.now()+280000));
  chk("10d 결과를 남긴 뒤 다시 검사해도 같은 기한으로 더 시작하지 않는다",(await queued("task.overdue")).length===2);
  await subscribe("note","knowledge.saved","company-brain",{doc:"knowledge_id"});
  await subscribe("collected","source.collected","company-brain",{item:"source_id"});
  await q("INSERT INTO category(key,name) VALUES ('work-docs','업무 문서') ON CONFLICT DO NOTHING");
  const doc="brain-work-6933";
  const saved=await callIt(person,"knowledge_save",{name:doc,category:"work-docs",type:"reference",title:"검토용 지식",body_md:"검토할 지식 본문"});
  const notes=await queued("knowledge.saved");
  chk("11 지식 저장 도구를 쓰면 문서 이름과 판만 구독자에게 알린다",saved.ok && notes.length===1 &&
    notes[0].signal.fields.knowledge_id===doc && !JSON.stringify(notes).includes("검토할 지식 본문"),[saved.text.slice(0,150),notes.map(n=>n.signal)]);
  const source=await callIt(person,"source_save",{name:"source-6933",title:"신규 자료",body_md:"공개하지 않을 원문"});
  const collected=await queued("source.collected");
  chk("12 원문 저장 도구를 쓰면 원본 번호만 알려준다",source.ok && collected.length===1 &&
    collected[0].signal.fields.source_id===source.json?.source?.id && !JSON.stringify(collected).includes("공개하지 않을 원문"),[source.text.slice(0,150),collected.map(n=>n.signal)]);
  if(source.json?.source?.id) {
    const edited=await callIt(person,"source_save",{id:source.json.source.id,title:"수정한 자료",body_md:"새 본문"});
    chk("13 수집한 자료를 고쳐도 새 수집으로 세지 않는다",edited.ok && (await queued("source.collected")).length===1,edited.text.slice(0,150));
  }
  if(notes.length) {
    await q("UPDATE knowledge SET visibility='members' WHERE name=$1",[doc]);
    await q("UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE id=$1",[notes[0].id]);
    let requested=false;
    await here(()=>deliverSignals(async()=>{requested=true;throw new Error("고친 권한을 확인하지 않았습니다.");},1));
    chk("14 전달되기 전에 지식의 권한이 바뀌면 원본을 볼 수 없는 담당에게 전달하지 않는다",!requested);
  }
  // 원본 저장 직후 앱 접수만 실패시킨다. 업무나 원본 저장을 다시 시도하지 않는다.
  await subscribe("done","task.completed");
  const next=await create("접수 중단 시험");
  await own.query("ALTER TABLE agent_event_queue ADD CONSTRAINT reject_test_receipt CHECK (false) NOT VALID");
  let result,source2,doc2;
  try {
    result=await callIt(person,"task_set_status_v6",{id:next.id,status:"done",reason:"확인했습니다."});
    source2=await callIt(person,"source_save",{name:"source-retry",title:"지연 자료",body_md:"이 본문은 대기열에 남기지 않습니다."});
    doc2=await callIt(person,"knowledge_save",{name:"doc-retry",category:"work-docs",type:"reference",title:"지연 지식",body_md:"지식 비공개 본문"});
  } finally {
    await own.query("ALTER TABLE agent_event_queue DROP CONSTRAINT reject_test_receipt");
  }
  const completions=async()=> (await queued("task.completed")).filter(r=>r.signal.fields.task_id===next.id);
  chk("15 전송이 중단돼도 원본을 다시 저장하지 않는다", result.ok && source2.ok && doc2.ok &&
    await status(next.id)==="done" && !(await completions()).length);
  const hasLog=!!(await q("SELECT to_regclass('agent_event_outbox') IS NOT NULL AS ready"))[0].ready;
  const staged=hasLog ? await q("SELECT * FROM agent_event_outbox") : [];
  chk("16 호출할 번호와 원인만 보존하고 본문과 실행 자격은 저장하지 않는다",staged.length===3 &&
    !/이 본문|지식 비공개|접수 중단 시험|tokenHash|tokenSource|scopes/.test(JSON.stringify(staged)),staged.length);
  if(hasLog) {
    await q("UPDATE agent_event_outbox SET available_at=now()-interval '1 second'");
    // 같은 이름으로 규칙을 바꿔도 이전 사건을 소급해서 받지 않는다.
    await q("UPDATE agent_work_trigger SET revision=revision+1 WHERE key='collected'");
    // 별도 프로세스가 접수를 완료하고 대기 기록을 치우기 직전에 끊긴다.
    // 이전 프로세스의 메모리나 타이머 없이 같은 사건 번호를 쓰는지 확인한다.
    const interrupted=spawnSync(process.execPath,["--input-type=module","-e",`
      const root=process.argv[1], workspace=process.argv[2], id=process.argv[3];
      const {itemsPool,installTenantResolver}=await import(root+"/db/client.js");
      const {currentTenant,withTenant}=await import(root+"/org/tenant-context.js");
      installTenantResolver(()=>currentTenant()?.id);
      const {publishAppEvent}=await import(root+"/agent-runtime/event-queue.js");
      await withTenant({id:workspace,slug:"w1"},async()=>{
        const {rows:[pending]}=await itemsPool.query(
          "UPDATE agent_event_outbox SET attempts=attempts+1,available_at=now()+interval '2 minutes' WHERE event_id=$1 RETURNING *",[id]);
        const ack=await publishAppEvent(pending.app_id,pending.signal,pending.cause,pending.recipients);
        process.exit(ack.ids.length===1 && !ack.replayed ? 87 : 1);
      });
    `, D, W1, staged.find(row=>row.signal.name==="task.completed")?.event_id ?? ""],
    {timeout:45000,stdio:"ignore"});
    const posted=(await completions()).map(r=>r.id);
    chk("16a 다른 프로세스가 업무를 접수한 직후 꺼져도 대기 기록이 남는다",
      interrupted.status===87 && posted.length===1 && (await q("SELECT * FROM agent_event_outbox")).length===3,interrupted.status);
    await q("UPDATE agent_event_outbox SET available_at=now()-interval '1 second'");
    await here(()=>runtime.sweep());
    chk("16b 복구해도 같은 번호의 업무만 남는다",posted.length===1 && (await completions())[0]?.id===posted[0]);
  }
  await here(()=>runtime.sweep());
  await drain();
  await here(()=>runtime.sweep());
  await drain();
  chk("17 재시작 후 이전에 접수하지 못한 같은 판의 후속 업무를 정확히 한 번 받는다",
    (await completions()).length===1 && (await queued("knowledge.saved")).filter(n=>n.signal.fields.knowledge_id==="doc-retry").length===1);
  chk("18 대상이 바뀐 구독은 보내지 않고 완료한 발행 기록을 비운다",hasLog &&
    !(await q("SELECT 1 FROM agent_event_outbox")).length && (await queued("source.collected")).length===1);
  // 저장과 같은 순간에 프로젝트 열람 대상이 결정돼야 한다.
  const reviewer="private-reviewer";
  await define(W1,{key:reviewer,name:"비공개 자료 담당",sponsor_member:"sp",charter_md:"정리합니다.",
    routines:[{key:"read",title:"내부 정리",task_md:"공유된 지식만 정리합니다.",enabled:true,cron:""}],
    requesters:[{kind:"app",id:"company-brain"}]});
  await here(()=>record.call("agent_trigger_set",{surface:"web",member:"sp",asker:"sp"},
    {agent:reviewer,trigger:"note",revision:0,apply:true,reason:"업무 문서를 확인합니다.",
      patch:{app:"company-brain",kind:"event",name:"knowledge.saved",duty:"read",delay_seconds:600}}));
  const [{id:list}]=await q("INSERT INTO project_list(name, visibility) VALUES('내부','members') RETURNING id");
  await q(`INSERT INTO project_list_member(list_id,member_id)
    SELECT $1::integer,member_id FROM agent WHERE key=$2 UNION ALL SELECT $1::integer,'u1'`,[list,reviewer]);
  const [{id:folder}]=await q("INSERT INTO project(name,list_id) VALUES('내부 정리',$1) RETURNING id",[list]);
  const session="box-u1-ab12093d";
  await q("INSERT INTO session_project(session_id,project_id) VALUES($1,$2)",[session,folder]);
  const {knowledgeSave}=await import(D+"/capabilities/knowledge/authoring.js");
  const save=(name,sid)=>here(()=>knowledgeSave.handler({name,category:"work-docs",type:"reference",title:"지식 검토",body_md:"배정 확인"},
    {userId:"u1",scopes,projects:["*"]},{actor:"u1",viewer:"u1",session:sid,source:"web"}));
  const docEvents=async name=>(await queued("knowledge.saved")).filter(r=>r.signal.fields.knowledge_id===name).map(r=>r.agent_key);
  const locked=await save("private-saved",session);
  const watch=await docEvents("private-saved");
  chk("19 원본 연결이 없어도 비공개 목록의 지식 저장은 그 목록을 읽는 담당에게만 접수된다",
    Number(locked?.visibility?.via_project_list)===Number(list) && watch.length===1 && watch[0]===reviewer,watch);
  // 업무 설명만 바꾼 이전 구독에는 지연된 사건을 넘기지 않는다.
  await own.query("ALTER TABLE agent_event_queue ADD CONSTRAINT delayed_duty CHECK(false) NOT VALID");
  try {
    await save("old-duties");
  } finally { await own.query("ALTER TABLE agent_event_queue DROP CONSTRAINT delayed_duty"); }
  await q(`UPDATE agent SET routines=jsonb_set(routines,'{0,task_md}','"변경된 업무 본문"') WHERE key=$1`,[reviewer]);
  await q("UPDATE agent_event_outbox SET available_at=now()-interval '1 second'");
  await here(()=>runtime.sweep());
  const previous=await docEvents("old-duties");
  chk("20 접수 전에 업무가 바뀌면 이전 사건을 소급해서 보내지 않는다",previous.length===1 && previous[0]===key,previous);
  await save("new-duties");
  const current=await docEvents("new-duties");
  chk("21 변경 뒤 생긴 사건은 두 담당에게 모두 보낸다",current.length===2 && current.includes(key) && current.includes(reviewer),current);
});
