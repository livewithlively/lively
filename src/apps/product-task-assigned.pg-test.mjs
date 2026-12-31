// 과업을 에이전트에게 맡기면 그 담당만 한 번 시작하고 결과가 그 과업에 남는지 본다. 담당 지정 · 하위 과업 · 실행 취소는 실제 도구와 REST 로 하고 실행기만 대역이다.
import { readFileSync } from "node:fs";
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("task_assigned",async ({W1,W2,P,chk,sql,record,define,inW,own,mintToken,callIt,rest,scopes,token})=>{
  const here=fn=>inW(W1,fn), q=(t,p)=>sql(W1,t,p);
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const {createRuntime}=await import(D+"/agent-runtime/runtime.js");
  const {FakeExecutor}=await import(D+"/agent-runtime/examples.js");
  const {deliverSignals,sourceTaskForRun}=await import(D+"/agent-runtime/event-queue.js");
  const {canReceiveProductEvent}=await import(D+"/apps/product-events.js");
  const {flushProductEvent,stageProductEvent}=await import(D+"/apps/product-outbox.js");
  const {setTaskCompletionRule}=await import(D+"/apps/task-results.js");
  const {itemsPool}=await import(D+"/db/client.js");
  const person=await here(()=>mintToken({userId:"u1",memberId:"u1",scopes,followMemberScopes:true,expiresInSec:600,label:"담당 시험"},"pgt")).then(x=>x.token);
  const manifest=parseAppManifest(JSON.parse(readFileSync(new URL("../../apps/builtin/projects/lively-app.json",import.meta.url),"utf8")));
  for(const ws of [W1,W2]) await sql(ws,`INSERT INTO org_app(id,version,title,manifest,status,content_hash,source,enabled)
    VALUES ('projects',$1,$2,$3,'active','test','{"kind":"builtin"}',true)`,[manifest.version,manifest.title,JSON.stringify(manifest)]);
  const member={};
  const join=async(ws,agent,...names)=>{
    await define(ws,{key:agent,name:agent,sponsor_member:"sp",charter_md:"맡은 과업을 처리한다.",
      routines:[{key:"handle",title:"과업 처리",task_md:"맡은 과업을 처리한다.",enabled:true,cron:""}],requesters:[{kind:"all"},{kind:"app",id:"projects"}]});
    if(ws===W1) member[agent]=(await q("SELECT member_id FROM agent WHERE key=$1",[agent]))[0].member_id;
    for(const name of names){
      const saved=await inW(ws,()=>record.call("agent_trigger_set",{surface:"web",member:"sp",asker:"sp"},
        {agent,trigger:name.replace(".","-"),revision:0,apply:true,reason:"맡은 과업을 처리합니다.",
          patch:{app:"projects",kind:"event",name,duty:"handle",delay_seconds:600}}));
      if(saved.status!=="applied") throw new Error("구독 실패 "+JSON.stringify(saved));
    }
  };
  await join(W1,"worker","task.assigned");
  await join(W1,"helper","task.assigned");
  await join(W1,"watcher","task.created","task.updated");
  await join(W2,"worker","task.assigned");
  const [{id:projectId}]=await q("INSERT INTO project(name,created_by,invite_only) VALUES('분기 준비','u1',false) RETURNING id");
  // 발행 기록은 접수하면 지워진다. 남긴 적이 있는지 보려고 이름과 받을 담당만 옮겨 적는다.
  await own.query(`CREATE TABLE test_published(name text,agents jsonb); GRANT ALL ON test_published TO PUBLIC;
    CREATE FUNCTION test_published() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      INSERT INTO test_published SELECT NEW.signal->>'name',jsonb_agg(r->>0) FROM jsonb_array_elements(NEW.recipients) r; RETURN NEW; END $$;
    CREATE TRIGGER test_published AFTER INSERT ON agent_event_outbox FOR EACH ROW EXECUTE FUNCTION test_published()`);
  const published=async()=>{ const rows=(await own.query("SELECT name,agents FROM test_published")).rows; await own.query("DELETE FROM test_published"); return rows.filter(r=>r.name==="task.assigned").map(r=>r.agents.join()); };
  /** 새로 접수한 사건을 «받은 담당 사건 과업» 으로 준다. 부를 때마다 앞에서 본 것은 뺀다. */
  const seen=new Set();
  const added=async()=>(await q("SELECT * FROM agent_event_queue ORDER BY created_at,id")).filter(r=>!seen.has(r.id) && seen.add(r.id));
  const told=rows=>rows.map(r=>[r.agent_key,r.signal.name,r.signal.fields.task_id].join(" ")).sort().join();
  const tool=async(name,args,by=person)=>{
    const res=await callIt(by,name,args);
    if(!res.ok) throw new Error(name+" "+res.text.slice(0,300));
    return res.json.task;
  };
  const create=(name,assignees,extra={})=>tool("task_create_v6",{projectId,name,assignees,...extra});
  const assign=(id,assignees,by)=>tool("task_update_v6",{id,assignees},by);
  const participants=async id=>(await q("SELECT member_id FROM task_assignee WHERE task_id=$1 ORDER BY sort",[id])).map(r=>r.member_id).join();

  const task=await create("자료 정리",["u1"]);
  chk("01 사람만 담당이면 만든 사실만 알리고 맡았다는 사건은 발행하지 않는다",
    told(await added())==="watcher task.created "+task.id && !(await published()).length);
  await assign(task.id,["u1",member.worker]);
  const rows=await added(), first=rows.find(r=>r.signal.name==="task.assigned");
  chk("02 담당에 에이전트를 더하면 수정과 함께 그 에이전트에게만 한 번 알린다",
    told(rows)===["watcher task.updated "+task.id,"worker task.assigned "+task.id].join() && (await published()).join(";")==="worker" && first.sender==="u1" &&
    JSON.stringify(Object.entries(first.signal.fields).sort())===JSON.stringify(Object.entries({task_id:task.id,project_id:projectId,status:"todo",assignee:member.worker}).sort()) &&
    !JSON.stringify(first).includes("자료 정리"),rows.map(r=>r.signal));
  await assign(task.id,["u1",member.worker]);
  await tool("task_update_v6",{id:task.id,assignees:[member.worker,"u1"],priority:"high"});
  const repeated=told(await added());
  await here(async()=>flushProductEvent(await stageProductEvent(itemsPool,"projects",first.signal,{user:{userId:"u1"}})));
  chk("03 같은 담당을 다시 저장하거나 순서만 바꾸거나 같은 사건을 다시 보내도 더 시작하지 않는다",
    !repeated.includes("task.assigned") && !(await added()).length,repeated);

  // 접수만 실패시킨다. 담당은 저장되고 다음 정비가 같은 번호로 한 번만 접수한다.
  const quick=[],executor=new FakeExecutor(),account={kind:"workspace_key",provider:"anthropic"};
  const runtime=createRuntime({policy:()=>P,messenger:()=>null,executor,
    account:async()=>({account,use:account,availability:{available:true,code:"ready",message:"",fix:null,until:null}}),
    isManager:async()=>false,later:(fn,ms)=>{if(ms<=100)quick.push(fn);},now:Date.now});
  const settle=()=>here(async()=>{while(quick.length)await quick.shift()();});
  await own.query("ALTER TABLE agent_event_queue ADD CONSTRAINT reject_test_receipt CHECK (false) NOT VALID");
  const delayed=await create("접수가 늦은 과업",[member.worker]).finally(()=>own.query("ALTER TABLE agent_event_queue DROP CONSTRAINT reject_test_receipt"));
  const waiting=(await added()).length;
  for(let i=0;i<2;i++){ await q("UPDATE agent_event_outbox SET available_at=now()-interval '1 second'"); await here(()=>runtime.sweep()); await settle(); }
  chk("04 접수에 실패해도 담당은 남고 정비가 한 번만 이어서 알린다",!waiting && await participants(delayed.id)===member.worker &&
    told(await added())===["watcher task.created "+delayed.id,"worker task.assigned "+delayed.id].join() && !(await q("SELECT 1 FROM agent_event_outbox")).length);
  await published();

  const started=[];
  const deliver=async row=>{
    await q("UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE id=$1",[row.id]);
    await here(()=>deliverSignals(async r=>{ const s=await runtime.startWork(r); started.push(r.agentKey ?? r.agent); return s; },1));
    await settle();
    return (await q("SELECT state,reason,run_id FROM agent_event_queue WHERE id=$1",[row.id]))[0];
  };
  const may=agent=>here(()=>canReceiveProductEvent("projects",first.signal.fields,agent));
  chk("05 같은 사건을 구독한 다른 에이전트는 받을 수 없다",await may("worker")===true && await may("helper")===false && await may("watcher")===false);
  const begun=await deliver(first), run=begun.run_id;
  chk("06 맡은 에이전트가 시작하고 그 실행은 맡은 과업으로 이어진다",begun.state==="accepted" && started.length===1 &&
    await here(()=>sourceTaskForRun(run))===task.id,[begun,started]);

  await assign(delayed.id,["u1"]);
  await added();
  const [pending]=await q("SELECT * FROM agent_event_queue WHERE signal->>'name'='task.assigned' AND (signal->'fields'->>'task_id')::int=$1",[delayed.id]);
  const skipped=await deliver(pending);
  chk("07 시작하기 전에 담당에서 빠지면 시작하지 않는다",skipped.state==="canceled" && skipped.reason==="changed" && !skipped.run_id && started.length===1,skipped);
  await assign(delayed.id,["u1",member.worker]);
  const back=(await added()).filter(r=>r.signal.name==="task.assigned");
  chk("08 뺐다가 다시 넣으면 새 사건이다",told(back)==="worker task.assigned "+delayed.id && back[0].signal.event_id!==pending.signal.event_id);
  // 실행 취소는 화면에서 한 변경만 되돌린다.
  const web=await rest(person,"POST","/api/ui/v6/tasks/"+delayed.id,{assignees:["u1"]});
  const removed=told(await added());
  const undo=await rest(person,"POST","/api/ui/undo",{}), restored=(await added()).filter(r=>r.signal.name==="task.assigned");
  chk("09 담당에서 뺀 것을 실행 취소하면 다시 맡은 것으로 알린다",web.status===200 && undo.status===200 && !removed.includes("task.assigned") &&
    (await participants(delayed.id))==="u1,"+member.worker && told(restored)==="worker task.assigned "+delayed.id,undo.text.slice(0,200));

  const sub=await create("하위 자료",[member.helper],{parentTaskId:task.id});
  const child=(await added()).filter(r=>r.signal.name==="task.assigned");
  chk("10 하위 과업은 하위 과업 번호와 최상위 프로젝트 번호로 알린다",told(child)==="helper task.assigned "+sub.id && child[0].signal.fields.project_id===projectId,child.map(r=>r.signal));
  const done=await create("끝난 과업",["u1"]);
  await tool("task_set_status_v6",{id:done.id,status:"done",reason:"확인했습니다."});
  await published(); await added();
  await assign(done.id,["u1",member.worker]);
  chk("11 끝난 과업의 담당으로 넣은 것은 알리지 않는다",await participants(done.id)==="u1,"+member.worker && !(await published()).length && !told(await added()).includes("task.assigned"));

  await q("UPDATE agent SET stage='paused' WHERE key='helper'");
  const rejected=[await callIt(person,"task_update_v6",{id:done.id,status:"todo",assignees:["u1",member.helper]}),await callIt(person,"task_create_v6",{projectId,name:"멈춘 담당",assignees:[member.helper]})];
  chk("12 멈춘 에이전트는 담당으로 지정할 수 없고 사건도 없다",rejected.every(r=>!r.ok && r.text.includes("활동 중")) && !(await published()).length && !(await added()).length &&
    await participants(done.id)==="u1,"+member.worker && !(await q("SELECT 1 FROM project WHERE name='멈춘 담당'")).length,rejected.map(r=>r.text.slice(0,120)));
  await q("UPDATE agent SET stage='working' WHERE key='helper'");

  // 실행 중인 담당이 자기 자신과 다른 담당에게 맡긴다. 같은 원인에서 같은 업무로 돌아오면 멈춘다.
  const own1=await create("다음 자료",["u1"]), handed=await create("검토할 자료",["u1"]);
  await added();
  const by=await token(run);
  await assign(own1.id,[member.worker],by);
  await assign(handed.id,[member.helper],by);
  const relayed=(await added()).filter(r=>r.signal.name==="task.assigned");
  chk("13 실행이 다른 담당에게 맡긴 과업은 그 실행을 원인으로 이어 알리고 자기 자신에게 맡긴 것은 다시 시작하지 않는다",told(relayed)==="helper task.assigned "+handed.id &&
    relayed[0].origin.parent===run && relayed[0].chain_root===first.chain_root && relayed[0].origin.chain.path.length===2,relayed.map(r=>[r.agent_key,r.signal,r.origin]));
  const second=await deliver(relayed[0]);
  await assign(handed.id,[member.worker],await token(second.run_id));
  const {blocked}=await here(()=>record.call("agent_triggers",{surface:"web",member:"sp",asker:"sp"},{agent:"worker"}));
  chk("14 두 담당이 서로 넘겨도 처음 담당으로 돌아오지 않고 막은 사실을 남긴다",second.state==="accepted" && !told(await added()).includes("task.assigned") &&
    blocked.length===1 && blocked[0].trigger==="task-assigned" && blocked[0].count===2 && blocked[0].reason==="같은 원인에서 이미 맡은 업무라 다시 시작하지 않았습니다.",blocked);
  const finish=async runId=>{
    const {ref}=executor.of(runId).at(-1);
    executor.end(ref,{status:"done",text:"정리한 결과입니다."});
    await here(()=>runtime.segmentEnded(ref));
    await settle();
  };
  const outcome=async id=>({...(await callIt(person,"task_work_results_v6",{id})).json?.results?.[0],status:(await q("SELECT status FROM project WHERE id=$1",[id]))[0].status});
  await finish(run);
  const review=await outcome(task.id);
  const [{id:list}]=await q("INSERT INTO task_checklist(task_id,name) VALUES($1,'점검') RETURNING id",[delayed.id]);
  await q("INSERT INTO task_checklist_item(checklist_id,name,done) VALUES($1,'원문 확인',true)",[list]);
  await here(()=>setTaskCompletionRule(delayed.id,"checklist",{userId:"u1"},false));
  const last=await deliver(restored[0]);
  await finish(last.run_id);
  const completed=await outcome(delayed.id);
  chk("15 실행 결과가 맡은 과업의 증빙으로 남고 완료 조건을 만족한 과업만 완료한다",review.run_id===run && review.proof==="review" && review.status==="todo" &&
    completed.run_id===last.run_id && completed.proof==="completed" && completed.status==="done" && !JSON.stringify([review,completed]).includes("정리한 결과"),[review,completed]);
  chk("16 다른 웍스의 같은 담당과 구독에는 아무것도 가지 않는다",!(await sql(W2,"SELECT 1 FROM agent_event_queue UNION ALL SELECT 1 FROM agent_event_outbox")).length);
});
