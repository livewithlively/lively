// 저장 화면이 아닌 길로 한 건을 고친 것(제목 · 속성 · 실행 취소 · 다시 실행 · 이력 복원)이 구독한 업무로 이어지는지 본다. 실제 REST 와 MCP 로 부른다.
//  업무가 일으킨 변경은 그 실행을 원인으로 이어 받고, 다른 웍스에서 옮겨 온 묶음은 업무를 시작하지 않는다.
import { readFileSync } from "node:fs";
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("product_changes",async ({W1,W2,P,chk,sql,record,define,inW,mintToken,callIt,rest,scopes,token,itemsPool})=>{
  const here=fn=>inW(W1,fn), q=(t,p)=>sql(W1,t,p);
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const {createRuntime}=await import(D+"/agent-runtime/runtime.js");
  const {FakeExecutor}=await import(D+"/agent-runtime/examples.js");
  const {deliverSignals}=await import(D+"/agent-runtime/event-queue.js");
  const {upsertKnowledge}=await import(D+"/v6/knowledge-store.js");
  const {createCategory}=await import(D+"/v6/category-store.js");
  const {upsertSource}=await import(D+"/v6/source-store.js");
  const {exportBundle}=await import(D+"/transfer/export.js");
  const {stageImport,applyImport,undoImport}=await import(D+"/transfer/apply.js");
  const person=await here(()=>mintToken({userId:"u1",memberId:"u1",scopes,followMemberScopes:true,expiresInSec:600,label:"변경 시험"},"pgt")).then(x=>x.token);
  for(const app of ["projects","company-brain"]){
    const manifest=parseAppManifest(JSON.parse(readFileSync(new URL("../../apps/builtin/"+app+"/lively-app.json",import.meta.url),"utf8")));
    await q(`INSERT INTO org_app(id,version,title,manifest,status,content_hash,source,enabled)
      VALUES ($1,$2,$3,$4,'active','test','{"kind":"builtin"}',true)`,[app,manifest.version,manifest.title,JSON.stringify(manifest)]);
  }
  const subscribe=async(agent,...names)=>{
    await define(W1,{key:agent,name:agent,sponsor_member:"sp",charter_md:"바뀐 내용을 확인한다.",
      routines:[{key:"review",title:"변경 확인",task_md:"바뀐 내용을 확인한다.",enabled:true,cron:""}],
      requesters:[{kind:"all"},{kind:"app",id:"projects"},{kind:"app",id:"company-brain"}]});
    for(const name of names) await here(()=>record.call("agent_trigger_set",{surface:"web",member:"sp",asker:"sp"},
      {agent,trigger:name.replace(".","-"),revision:0,apply:true,reason:"바뀐 내용을 확인합니다.",
        patch:{app:name.startsWith("task") ? "projects" : "company-brain",kind:"event",name,duty:"review",delay_seconds:600}}));
  };
  await subscribe("worker","knowledge.saved","source.collected","task.updated","task.completed");
  /** 새로 접수한 사건. 부를 때마다 앞에서 본 것은 뺀다. */
  const seen=new Set();
  const added=async()=>(await q("SELECT id,agent_key,sender,signal,origin,chain_root FROM agent_event_queue ORDER BY created_at,id")).filter(r=>!seen.has(r.id) && seen.add(r.id));
  const label=r=>[r.signal.name,r.signal.fields.task_id ?? r.signal.fields.knowledge_id ?? r.signal.fields.source_id,r.signal.fields.version].filter(Boolean).join(" ");
  const told=async()=>(await added()).map(label).join();
  const outbox=async()=>(await q("SELECT 1 FROM agent_event_outbox")).length;
  const post=async(path,body)=>{
    const res=await rest(person,"POST",path,body);
    if(res.status!==200) throw new Error(path+" "+res.status+" "+res.text);
    return res.json;
  };
  const doc="/api/ui/knowledge/doc-open";

  await post(doc+"/title",{title:"고친 제목"});
  const [title]=await added();
  chk("제목만 고쳐도 새 판을 알린다",title && label(title)==="knowledge.saved doc-open 2" && title.sender==="u1" && !JSON.stringify(title).includes("고친 제목"),title);
  await post(doc+"/fields",{patch:{owner:"운영"}});
  chk("속성만 고쳐도 새 판을 알린다",await told()==="knowledge.saved doc-open 3");
  chk("속성이 그대로면 저장하지 않고 알리지 않는다",(await post(doc+"/fields",{patch:{owner:"운영"}})).changed===false && !await told());
  await post("/api/ui/knowledge/doc-u1/title",{title:"나만 보는 새 제목"});
  await q("INSERT INTO knowledge(name,title,body_md,lifecycle) VALUES('waiting','검토 전','본문','pending')");
  await post("/api/ui/knowledge/waiting/title",{title:"검토 전 새 제목"});
  chk("담당이 읽을 수 없는 문서와 검토 대기 문서의 제목은 알리지 않는다",!await told() && !await outbox() &&
    (await q("SELECT count(*)::int AS n FROM knowledge WHERE name IN ('doc-u1','waiting') AND title LIKE '%새 제목'"))[0].n===2);

  const [{id:audit}]=await q("SELECT id FROM org_content_audit WHERE entity='knowledge' AND entity_key='doc-open' AND op='set_title' ORDER BY id DESC LIMIT 1");
  await post(doc+"/revert",{audit_id:Number(audit),to:"before"});
  chk("이력에서 되돌리면 새 판을 알린다",await told()==="knowledge.saved doc-open 4" && (await q("SELECT title FROM knowledge WHERE name='doc-open'"))[0].title==="모두의 글");
  const {undone}=await post("/api/ui/undo",{});
  chk("지식의 실행 취소를 알린다",await told()==="knowledge.saved doc-open 5" && (await q("SELECT title FROM knowledge WHERE name='doc-open'"))[0].title==="고친 제목",undone);
  await post("/api/ui/undo",{reapply:undone.id});
  chk("지식의 다시 실행을 알린다",await told()==="knowledge.saved doc-open 6");

  const [{id:projectId}]=await q("INSERT INTO project(name,created_by,invite_only) VALUES('후속 검토','u1',false) RETURNING id");
  const {task}=await post(`/api/ui/v6/projects/${projectId}/tasks`,{name:"처음 이름"}), at="/api/ui/v6/tasks/"+task.id;
  await post(at,{name:"고친 이름"});
  chk("준비: 과업 수정을 알린다",await told()==="task.updated "+task.id);
  await post("/api/ui/undo",{});
  chk("과업 수정의 실행 취소를 알린다",await told()==="task.updated "+task.id && (await q("SELECT name FROM project WHERE id=$1",[task.id]))[0].name==="처음 이름");
  await post(at+"/status",{status:"done"});
  await added();
  const closed=(await post("/api/ui/undo",{})).undone;
  const reopened=await told();
  await post("/api/ui/undo",{reapply:closed.id});
  chk("완료의 실행 취소는 수정으로, 다시 실행은 완료로 알린다",reopened==="task.updated "+task.id && await told()==="task.completed "+task.id,reopened);
  await post(at+"/delete",{});
  await post("/api/ui/undo",{});
  await post("/api/ui/knowledge/waiting/lifecycle",{lifecycle:"active"});
  await added();
  await post("/api/ui/knowledge/waiting/delete",{});
  await post("/api/ui/undo",{});
  chk("지운 것을 되살리면 새 변경으로 알리지 않는다",!await told() &&
    (await q("SELECT (SELECT count(*) FROM project WHERE id=$1)+(SELECT count(*) FROM knowledge WHERE name='waiting') AS n",[task.id]))[0].n==="2");

  // 접수한 업무를 실제 실행기로 시작하고, 그 실행의 토큰으로 다른 문서를 고친다. 한 원인에서 같은 업무는 한 번이라 고칠 때마다 새 담당이 구독한다.
  await post(doc+"/title",{title:"업무를 시작할 제목"});
  const [row]=await added();
  await q("UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE id=$1",[row.id]);
  const quick=[],executor=new FakeExecutor(),account={kind:"workspace_key",provider:"anthropic"};
  const runtime=createRuntime({policy:()=>P,messenger:()=>null,executor,
    account:async()=>({account,use:account,availability:{available:true,code:"ready",message:"",fix:null,until:null}}),
    isManager:async()=>false,later:(fn,ms)=>{if(ms<=100)quick.push(fn);},now:Date.now});
  let run;
  const deliver=max=>here(async()=>{
    await deliverSignals(async r=>{ const started=await runtime.startWork(r); run ??= started.runId; return started; },max);
    while(quick.length) await quick.shift()();
  });
  await deliver(1);
  await q("INSERT INTO knowledge(name,title,body_md) VALUES('follow-up','후속','본문')");
  const by=await token(run);
  const follow=async(agent,tool,args,saved)=>{
    await subscribe(agent,"knowledge.saved");
    const res=await callIt(by,tool,{name:"follow-up",...args}), rows=(await added()).filter(r=>r.agent_key===agent);
    return res.ok && rows.length===1 && label(rows[0])==="knowledge.saved follow-up "+saved && rows[0].origin.parent===run &&
      rows[0].chain_root===row.chain_root && rows[0].origin.chain.path.length===2 ? null : [res.text.slice(0,200),rows];
  };
  const missed=[await follow("editor","knowledge_set_title",{title:"실행이 고친 제목"},2),await follow("checker","knowledge_set_fields",{patch:{checked:true}},3)];
  chk("실행이 고친 제목과 속성은 그 실행을 원인으로 이어 다른 담당에게 알린다",missed.every(m=>m===null),missed);
  const {blocked}=await here(()=>record.call("agent_triggers",{surface:"web",member:"sp",asker:"sp"},{agent:"worker"}));
  chk("같은 업무가 자기 변경으로 다시 시작되지 않고 그 사실을 남긴다",blocked.length===1 && blocked[0].trigger==="knowledge-saved" && blocked[0].count===2 &&
    blocked[0].reason==="같은 원인에서 이미 맡은 업무라 다시 시작하지 않았습니다.",blocked);

  await q("UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE agent_key='editor'");
  await deliver(2);
  const again=await callIt(by,"knowledge_set_title",{name:"follow-up",title:"실행이 다시 고친 제목"});
  const editor=await q("SELECT state,reason,run_id IS NOT NULL AS started,signal->'fields'->'version' AS version FROM agent_event_queue WHERE agent_key='editor' ORDER BY created_at,id");
  chk("한 실행이 같은 지식을 이어서 고치면 마지막 판으로 시작하고, 시작한 뒤에는 다시 시작하지 않는다",again.ok &&
    JSON.stringify(editor)===JSON.stringify([{state:"canceled",reason:"changed",started:false,version:2},{state:"accepted",reason:null,started:true,version:3}]),editor);
  await added();

  // 다른 웍스의 묶음 — 새 문서 · 덮어쓰기 · 속성 · 자료를 한 번에 들인다.
  await inW(W2,async()=>{
    await createCategory({key:"moving",name:"옮길 분류",should:"옮길 문서를 둔다."},{actor:"boss"});
    await upsertKnowledge({name:"moved",title:"옮길 문서",body_md:"옮길 본문",type:"reference",category:"moving"},{actor:"boss"});
    const source=await upsertSource({kind:"slack",title:"옮길 자료",body_md:"원문",external_system:"slack",external_instance:"W",external_id:"moved-1"},{actor:"boss"});
    await itemsPool.query("INSERT INTO knowledge_source(name,source_id,relation) VALUES('moved',$1,'cites')",[source.id]);
    await itemsPool.query("UPDATE knowledge SET fields='{\"owner\":\"보낸 쪽\"}' WHERE name='moved'");
  });
  const bundle=await inW(W2,()=>exportBundle({knowledge:["moved","doc-open"],include_sources:true},{actor:"boss",source:"web"}));
  const ctx={actor:"boss",source:"web",origin:{user:{userId:"boss"}}};
  const {batch}=await here(()=>stageImport(bundle.file,{fileName:"moved.zip",ctx}));
  const {result}=await here(()=>applyImport(batch.id,{knowledge:{"doc-open":"overwrite"},include_sources:true},ctx));
  chk("다른 웍스에서 옮겨 온 묶음은 업무를 시작하지 않는다",result.counts.created===1 && result.counts.updated===1 && result.sources_created.length===1 &&
    (await q("SELECT fields->>'owner' AS owner FROM knowledge WHERE name='moved'"))[0]?.owner==="보낸 쪽" && !await told() && !await outbox(),result);
  await post("/api/ui/knowledge/moved/title",{title:"옮긴 뒤 고친 제목"});
  chk("옮겨 온 문서도 그 뒤에 고치면 알린다",(await added()).filter(r=>r.agent_key==="worker" && r.signal.fields.knowledge_id==="moved").length===1);
  const {report}=await here(()=>undoImport(batch.id,ctx));
  chk("묶음을 되돌려도 업무를 시작하지 않는다",report.deleted===1 && report.restored===1 && !await told() && !await outbox(),report);
  chk("다른 웍스에는 아무것도 가지 않는다",!(await sql(W2,"SELECT 1 FROM agent_event_queue")).length);
});
