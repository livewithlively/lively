// 외부 동기화로 들어온 과업과 지식이 구독한 업무로 이어지는지 본다. 실제 적재 경로(ingestItems)와 두 수집 실행기를 쓰고,
//  바깥은 응답을 정해 둔 ClickUp 과 임시 폴더의 위키다. 처음 읽는 자료 · 되돌아온 값 · 같은 변경의 재수집은 업무를 시작하지 않아야 한다.
import { spawnSync } from "node:child_process";
import { mkdirSync,mkdtempSync,readFileSync,rmSync,utimesSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { D,policyWorld } from "../record/test-world.mjs";
await policyWorld("mirror_events",async ({ W1,W2,sql,inW,record,chk,define,itemsPool,own })=>{
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const {ingestItems}=await import(D+"/items/store.js");
  const {drainProductEvents}=await import(D+"/apps/product-outbox.js");
  const {mirrorProjectV6}=await import(D+"/v6/mirror/mirror-project.js");
  const {deliverSignals}=await import(D+"/agent-runtime/event-queue.js");
  const {updateTask,createTask}=await import(D+"/v6/project-store.js");
  const {setKnowledgeLifecycle}=await import(D+"/v6/knowledge-store.js");
  const q=(text,params)=>sql(W1,text,params), here=fn=>inW(W1,fn);
  const key="worker", names=["task.created","task.updated","task.completed","task.assigned","knowledge.saved"];
  for (const ws of [W1,W2]) {
    for (const app of ["projects","company-brain"]) {
      const manifest=parseAppManifest(JSON.parse(readFileSync(new URL("../../../apps/builtin/"+app+"/lively-app.json",import.meta.url),"utf8")));
      await sql(ws,`INSERT INTO org_app(id,version,title,manifest,status,content_hash,source,enabled)
        VALUES ($1,$2,$3,$4,'active','test','{"kind":"builtin"}',true)`,[app,manifest.version,manifest.title,JSON.stringify(manifest)]);
    }
    await sql(ws,`INSERT INTO org_app(id,title,source,manifest,status,enabled,content_hash)
      VALUES('connect','가져오기','{"kind":"builtin"}','{}','active',true,'1') ON CONFLICT (tenant_id,id) DO NOTHING`);
    await define(ws,{key,name:"담당",sponsor_member:"sp",charter_md:"바뀐 내용을 확인한다.",
      routines:[{key:"review",title:"변경 확인",task_md:"바뀐 내용을 확인한다.",enabled:true,cron:""}],
      requesters:[{kind:"all"},{kind:"app",id:"projects"},{kind:"app",id:"company-brain"}]});
    for (const name of names) await inW(ws,()=>record.call("agent_trigger_set",{surface:"web",member:"sp",asker:"sp"},
      {agent:key,trigger:name.replace(".","-"),revision:0,apply:true,reason:"바뀐 내용을 확인합니다.",
        patch:{app:name.startsWith("task") ? "projects" : "company-brain",kind:"event",name,duty:"review",delay_seconds:600}}));
  }
  // 이 시각 앞뒤로 구독 · 수집 · 바깥의 변경을 놓는다. 지난 수집은 구독보다 10분 앞서 읽었다.
  const base=Date.now(), at=seconds=>new Date(base+seconds*1000).toISOString();
  const read=base-600_000;
  /** 새로 접수된 사건 — 이름과 대상. 부를 때마다 앞에서 본 것은 뺀다. */
  const seen=new Set();
  const fresh=async(ws=W1)=>(await sql(ws,"SELECT id,signal,sender,origin,agent_key FROM agent_event_queue ORDER BY created_at,id"))
    .filter(r=>!seen.has(r.id) && seen.add(r.id));
  const told=async()=>(await fresh()).map(r=>r.signal.name+" "+(r.signal.fields.task_id ?? r.signal.fields.knowledge_id)).sort();
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify([...b].sort());
  const failed=[];
  const sync=(items,since=read)=>here(()=>ingestItems([items].flat(),
    {onError:(it,e)=>failed.push(it.provenance.external_id+" "+e.message),eventsSince:()=>since ?? undefined}));
  const task=(id,o={})=>({type:"task",level:o.level ?? "task",parent_external_id:o.level==="project" ? undefined : o.parent ?? "P",
    provenance:{category:"pm_tool",system:"clickup",instance:"T1",external_id:id,external_url:"https://app.clickup.com/t/"+id},
    title:o.title ?? "과업 "+id,body:o.body ?? "내용",occurred_at:o.created ?? at(-86_400*90),updated_at:o.updated ?? at(-86_400*30),
    fields:{status:o.status ?? "to do",status_category:o.category ?? "unstarted",assignees:o.assignees ?? []}});
  const doc=(id,o={})=>({type:"doc",provenance:{category:"collab_tool",system:"notion",instance:"ws",external_id:id,external_url:"https://www.notion.so/"+id},
    title:o.title ?? "문서 "+id,body:o.body ?? "본문 "+id,occurred_at:o.created ?? at(-86_400*90),updated_at:o.updated ?? at(-86_400*30),
    fields:{icon:o.icon ?? null},raw:{edited:o.updated ?? null}});
  const taskId=async id=>Number((await q("SELECT id FROM project WHERE external_system='clickup' AND external_id=$1",[id]))[0]?.id);
  const page=async id=>(await q("SELECT name,version,body_md,lifecycle FROM knowledge WHERE external_system='notion' AND external_id=$1",[id]))[0];
  const outbox=async()=>(await q("SELECT event_id FROM agent_event_outbox")).length;

  // ── 과업 ──
  await sync([task("P",{level:"project"}),task("A"),task("B",{category:"done",status:"complete"}),task("NEW-AT-FIRST",{created:at(1),updated:at(1)}),
    doc("n1"),doc("n2",{created:at(1),updated:at(1)})],null);
  chk("처음 읽는 목록의 과업과 문서는 바깥에서 막 만든 것이어도 업무를 시작하지 않는다",
    (await taskId("A"))>0 && (await page("n1")).version===1 && !(await told()).length && !await outbox());
  const [a,b]=[await taskId("A"),await taskId("B")];

  await sync(task("C",{created:at(2),updated:at(2)}));
  const c=await taskId("C"), projectId=await taskId("P");
  const [created]=await fresh();
  chk("이미 읽던 목록에 바깥에서 새로 만든 과업을 한 번 알린다",created?.signal.name==="task.created" && created.sender==="schedule:projects" &&
    JSON.stringify(Object.entries(created.signal.fields).sort())===JSON.stringify(Object.entries({task_id:c,project_id:projectId,status:"todo"}).sort()) &&
    !JSON.stringify(created).includes("과업 C"),created?.signal);
  await sync([task("C",{created:at(2),updated:at(2)}),task("C",{created:at(2),updated:at(2)})]);
  chk("같은 변경을 다시 읽어도 더 시작하지 않는다",!(await told()).length);

  await sync(task("A",{title:"과업 A 수정",updated:at(3)}));
  chk("바뀐 과업을 알린다",same(await told(),["task.updated "+a]));
  await sync([task("A",{title:"과업 A 수정",updated:at(3)}),task("A",{title:" 과업 A 수정 ",updated:at(4)})]);
  chk("같은 값이거나 갱신 시각과 앞뒤 공백만 다른 갱신은 알리지 않는다",!(await told()).length);
  await sync(task("A",{title:"과업 A 수정",updated:at(5),assignees:[{id:1,email:"first@example.com"},{id:2,email:"second@example.com"}]}));
  chk("담당이 바뀌면 알린다",same(await told(),["task.updated "+a]));
  await sync(task("A",{title:"과업 A 수정",updated:at(6),assignees:[{id:2,email:"second@example.com"},{id:1,email:"first@example.com"}]}));
  chk("담당의 순서만 바뀐 갱신은 알리지 않는다",!(await told()).length);
  await q("INSERT INTO person(id,display_name) SELECT member_id,name FROM agent WHERE key=$1 ON CONFLICT DO NOTHING",[key]);
  await q("INSERT INTO person_identity(person_id,system,external_id,origin,state) SELECT member_id,'clickup','77','manual','confirmed' FROM agent WHERE key=$1",[key]);
  const withAgent=o=>task("A",{title:"과업 A 수정",assignees:[{id:77}],...o});
  await sync(withAgent({updated:at(6.5)}));
  const handed=await told();
  await sync([withAgent({updated:at(6.5)}),withAgent({updated:at(6.6)}),task("ASSIGNED-LATE",{updated:at(6.6),assignees:[{id:77}]})]);
  chk("바깥에서 에이전트를 담당으로 넣으면 그 담당에게 맡은 것을 한 번 알리고 뒤늦게 들어온 과거 과업의 담당은 알리지 않는다",
    same(handed,["task.assigned "+a,"task.updated "+a]) && (await taskId("ASSIGNED-LATE"))>0 && !(await told()).length,handed);
  await sync([task("A",{title:"과업 A 수정",updated:at(7),category:"done",status:"complete"}),task("C",{created:at(2),updated:at(7),category:"canceled",status:"취소"})]);
  chk("완료는 완료로, 취소는 수정으로 알린다",same(await told(),["task.completed "+a,"task.updated "+c]));
  await sync(task("D",{created:at(8),updated:at(9),category:"done",status:"complete"}));
  const d=await taskId("D");
  chk("읽기 전에 이미 끝난 새 과업은 생성과 완료를 함께 알린다",same(await told(),["task.completed "+d,"task.created "+d]));

  await sync([task("OLD-1",{updated:at(10)}),task("OLD-2",{created:at(-3600),updated:at(10)})]);
  chk("수집 범위가 넓어져 뒤늦게 들어온 과거 과업은 알리지 않는다",(await taskId("OLD-1"))>0 && !(await told()).length);
  await sync(task("OLD-1",{title:"이제 고친 제목",updated:at(11)}));
  chk("뒤늦게 들어온 과업도 그 뒤에 바뀌면 알린다",same(await told(),["task.updated "+await taskId("OLD-1")]));
  await sync([task("B",{title:"구독 전에 고친 제목",category:"done",status:"complete",updated:at(-120)}),task("EARLY",{created:at(-120),updated:at(-120)})]);
  chk("구독을 만들기 전에 바깥에서 생기거나 바뀐 것은 보내지 않는다",(await taskId("EARLY"))>0 && !(await told()).length && !await outbox());

  // 우리가 만든 과업을 내보낸 뒤 저쪽이 상태 이름과 제 방식의 본문을 붙여 돌려준다. 내보내기가 남기는 좌표와 마지막 합의값을 그대로 만든다.
  const mine=await here(()=>createTask({projectId,name:"여기서 만든 과업",description:"- 항목 <확인>",assignees:["u1"]},{actor:"u1",origin:{user:{userId:"u1"}}}));
  await here(()=>updateTask(mine.id,{description:"- 항목 <다시 확인>"},{actor:"u1",origin:{user:{userId:"u1"}}}));
  chk("준비: 여기서 만들고 고친 과업은 저장할 때 알린다",same(await told(),["task.created "+mine.id,"task.updated "+mine.id]));
  await q(`UPDATE project SET external_system='clickup',external_instance='T1',external_id='MINE',external_base=$2::jsonb WHERE id=$1`,
    [mine.id,JSON.stringify({name:"여기서 만든 과업",description:"- 항목 <다시 확인>",status_category:"unstarted",priority:null,start_date:null,due_date:null,
      description_echo:"*  항목 \\<다시 확인>"})]);
  await q("UPDATE external_outbox SET done_at=now() WHERE entity_id=$1",[mine.id]);
  const echo=(o={})=>task("MINE",{title:"여기서 만든 과업",body:"*  항목 \\<다시 확인>",created:at(12),updated:at(13),...o});
  await sync(echo());
  const back=(await q("SELECT status_raw,description,assignee FROM project WHERE id=$1",[mine.id]))[0];
  chk("우리가 내보낸 값이 되돌아온 것은 새 변경이 아니다",!(await told()).length && back.status_raw==="to-do" &&
    back.description==="- 항목 <다시 확인>" && back.assignee?.includes("u1"),back);
  await sync(echo({status:"in progress",category:"started",updated:at(14)}));
  chk("되돌아온 뒤 저쪽에서 바꾼 상태는 알린다",same(await told(),["task.updated "+mine.id]));

  // ── 지식 ──
  await sync(doc("n3",{created:at(20),updated:at(20)}));
  const n3=await page("n3");
  chk("이미 읽던 곳의 새 문서를 알린다",same(await told(),["knowledge.saved "+n3.name]));
  await sync(doc("n3",{created:at(20),updated:at(20)}));
  chk("같은 문서를 다시 읽으면 판과 사건이 그대로다",(await page("n3")).version===1 && !(await told()).length);
  await sync(doc("n3",{created:at(20),updated:at(21),body:"고친 본문"}));
  const [saved]=await fresh();
  chk("고친 문서를 새 판 번호로 알린다",saved?.signal.name==="knowledge.saved" && Number(saved.signal.fields.version)===2 && saved.sender==="schedule:company-brain",saved?.signal);
  await sync(doc("n3",{created:at(20),updated:at(22),body:"고친 본문",icon:"📌"}));
  chk("제목과 본문이 같으면 알리지 않는다",(await page("n3")).version===3 && !(await told()).length);
  await sync(doc("n1",{body:"변환 방식이 바뀌어 다르게 읽힌 본문"}));
  chk("바깥에서 바뀐 때가 지난번에 읽기 전이면 알리지 않는다",(await page("n1")).version===2 && !(await told()).length);
  await sync([doc("n1",{body:"늦게 도착한 수정",updated:at(30)}),doc("late",{created:at(30),updated:at(30)})],base+3_600_000);
  chk("바깥 색인이 늦어 읽은 위치보다 앞서는 수정도 그 문서를 읽은 뒤의 것이면 알린다",same(await told(),["knowledge.saved "+(await page("n1")).name]));
  await q("UPDATE knowledge SET visibility='members' WHERE name=$1",[n3.name]);
  await q("INSERT INTO knowledge_member(name,subject_kind,member_id) VALUES ($1,'member','u2')",[n3.name]);
  await sync(doc("n3",{created:at(20),updated:at(31),body:"비공개로 바꾼 뒤의 본문"}));
  chk("담당이 읽을 수 없는 문서는 접수하지 않는다",(await page("n3")).version===4 && !(await told()).length && !await outbox());
  await q("UPDATE knowledge SET lifecycle='pending' WHERE name=$1",[(await page("n2")).name]);
  await sync(doc("n2",{created:at(1),updated:at(32),body:"검토 전 수정"}));
  const waiting=await page("n2");
  chk("검토 대기 문서는 알리지 않는다",waiting.lifecycle==="pending" && waiting.version===2 && !(await told()).length);
  await here(()=>setKnowledgeLifecycle(waiting.name,"active",{actor:"u1",origin:{user:{userId:"u1"}}}));
  chk("승인하면 그때 한 번 알린다",same(await told(),["knowledge.saved "+waiting.name]));

  // ── 저장과 발행 ──
  chk("준비: 여기까지 적재에 실패한 항목이 없다",!failed.length,failed);
  await here(async()=>{
    const client=await itemsPool.connect(), staged=[];
    try {
      await client.query("BEGIN");
      await mirrorProjectV6(client,task("ROLLED",{created:at(40),updated:at(40)}),"clickup","ROLLED",{since:read,staged});
      await client.query("ROLLBACK");
    } finally { client.release(); }
    chk("저장을 되돌리면 남긴 사건도 함께 사라진다",staged.length===1 && !await outbox() && !(await q("SELECT 1 FROM project WHERE external_id='ROLLED'")).length,staged);
  });
  await own.query("ALTER TABLE agent_event_queue ADD CONSTRAINT test_no_queue CHECK (false) NOT VALID");
  let count=0;
  try { count=await sync(task("KEPT",{created:at(41),updated:at(41)})); }
  finally { await own.query("ALTER TABLE agent_event_queue DROP CONSTRAINT test_no_queue"); }
  const kept=await taskId("KEPT");
  chk("접수가 실패해도 수집은 성공하고 사건을 보관한다",count===1 && kept>0 && !failed.length && await outbox()===1 && !(await told()).length);
  await q("UPDATE agent_event_outbox SET available_at=now()");
  await here(()=>drainProductEvents());
  await sync(task("KEPT",{created:at(41),updated:at(41)}));
  chk("보관한 사건은 다음 정비에서 한 번 접수한다",same(await told(),["task.created "+kept]) && !await outbox());
  await own.query("ALTER TABLE agent_event_outbox RENAME TO outbox_not_yet");
  let early, both=0;
  try {
    both=await sync([task("BEFORE-TABLE",{created:at(42),updated:at(42)}),doc("before-table",{created:at(42),updated:at(42)})]);
    early=await here(()=>createTask({projectId,name:"표가 생기기 전 과업"},{actor:"u1",origin:{user:{userId:"u1"}}})).catch(e=>e);
  } finally { await own.query("ALTER TABLE outbox_not_yet RENAME TO agent_event_outbox"); }
  chk("새 판이 발행 표를 만들기 전이어도 수집과 저장은 된다",both===2 && early?.id>0 && !failed.length && !(await told()).length,[both,early?.message,failed]);
  chk("같은 담당과 구독이 있는 다른 웍스에는 아무것도 가지 않는다",!(await fresh(W2)).length && !(await sql(W2,"SELECT 1 FROM agent_event_outbox")).length);

  // ── ClickUp 수집 실행기 ──
  {
    process.env.CLICKUP_API_TOKEN="test-token";
    const {runClickupSync}=await import(D+"/connectors/clickup/sync.js");
    const states=[{status:"to do",type:"open",orderindex:0},{status:"doing",type:"custom",orderindex:1},{status:"complete",type:"closed",orderindex:2}];
    const card=(id,o={})=>({id,name:"카드 "+id,parent:o.parent,top_level_parent:o.parent,markdown_description:"내용",list:{id:"L1"},assignees:[],
      status:states[o.state ?? 0],date_created:String(base+(o.created ?? 0)*1000),date_updated:String(base+(o.updated ?? o.created ?? 0)*1000)});
    let cards=[card("top",{created:-86_400}),card("one",{parent:"top",created:50}),card("two",{parent:"top",created:51,updated:60})];
    const real=globalThis.fetch;
    globalThis.fetch=async input=>{
      const url=new URL(String(input)), where=url.pathname.replace("/api/v2",""), after=Number(url.searchParams.get("date_updated_gt") ?? 0);
      const open=url.searchParams.get("archived")!=="true";
      const found=cards.filter(t=>open && Number(t.date_updated)>after);
      const body=where==="/team" ? {teams:[{id:"T9",members:[]}]} : where==="/team/T9/space" ? {spaces:[{id:"S1",name:"공간"}]}
        : where==="/space/S1" ? {id:"S1",name:"공간"} : where==="/space/S1/list" ? {lists:open ? [{id:"L1",name:"연결한 목록",statuses:states}] : []}
        : where==="/list/L1" ? {id:"L1",name:"연결한 목록",statuses:states} : where==="/team/T9/task" || where==="/list/L1/task" ? {tasks:found,last_page:true}
        : /^\/task\/[^/]+$/.test(where) ? cards.find(t=>"/task/"+t.id===where) : {};
      return new Response(JSON.stringify(body),{status:200,headers:{"content-type":"application/json"}});
    };
    try {
      const run=(fullFlag=false)=>here(()=>runClickupSync({fullFlag}));
      const first=await run();
      const [one,two]=[await taskId("one"),await taskId("two")];
      chk("ClickUp 첫 수집은 업무를 시작하지 않는다",!first && one>0 && two>0 && !(await told()).length);
      cards=[cards[0],{...card("one",{parent:"top",created:50,updated:70}),name:"고친 카드"},card("two",{parent:"top",created:51,updated:71,state:2}),
        card("three",{parent:"top",created:72}),card("moved-in",{parent:"top",created:-86_400*9,updated:73})];
      const second=await run();
      const three=await taskId("three");
      chk("ClickUp 다음 수집은 새 과업 · 수정 · 완료만 알린다",!second && (await taskId("moved-in"))>0 &&
        same(await told(),["task.created "+three,"task.updated "+one,"task.completed "+two]));
      chk("ClickUp 전체를 다시 읽어도 더 시작하지 않는다",!await run() && !await run(true) && !(await told()).length);
      cards.push(card("old",{parent:"top",created:-86_400*9,updated:-86_400*8}),card("four",{parent:"top",created:80}));
      const full=await run(true);
      chk("ClickUp 전체를 다시 읽을 때 새로 보인 과거 과업은 빼고 새 과업만 알린다",!full && (await taskId("old"))>0 && same(await told(),["task.created "+await taskId("four")]));
    } finally { globalThis.fetch=real; }
  }

  // ── 그 밖의 수집 실행기 — 매번 모든 문서를 다시 읽는 위키로 본다 ──
  {
    const dir=mkdtempSync(path.join(tmpdir(),"mirror-events-")), content=path.join(dir,"content");
    mkdirSync(content);
    const write=(name,body,seconds)=>{ const file=path.join(content,name+".md"); writeFileSync(file,"# "+name+"\n\n"+body+"\n"); utimesSync(file,new Date(at(seconds)),new Date(at(seconds))); };
    const run=()=>spawnSync(process.execPath,[D.replace("file://","")+"/connectors/run-sync.js","domain-wiki"],{encoding:"utf8",timeout:120_000,
      env:{...process.env,LIVELY_SKIP_SCHEMA_INIT:"1",LIVELY_TENANT_BINDING:"rls",LIVELY_TENANT_ID:W1,DOMAIN_WIKI_PATH:dir}});
    const version=async name=>(await q("SELECT version FROM knowledge WHERE name=$1",[name]))[0]?.version;
    try {
      write("wiki-one","처음 본문",90); write("wiki-two","처음 본문",91);
      const first=run();
      chk("위키 첫 수집은 업무를 시작하지 않는다",first.status===0 && await version("wiki-one")===1 && !(await told()).length,first.stdout.slice(-300)+first.stderr.slice(-600));
      write("wiki-two","고친 본문",100); write("wiki-three","새 문서",101); write("wiki-old","오래전에 쓴 문서",-86_400*9);
      const second=run();
      const rows=await fresh();
      chk("위키 다음 수집은 새 문서와 고친 문서만 알린다",second.status===0 && await version("wiki-old")===1 &&
        same(rows.map(r=>r.signal.fields.knowledge_id).sort(),["wiki-two","wiki-three"]),[rows.map(r=>r.signal.fields),second.stderr.slice(-600)]);
      const third=run();
      chk("바뀐 것이 없으면 판을 올리지 않는다",third.status===0 && await version("wiki-one")===1 && await version("wiki-two")===2 && !(await told()).length);
      const ids=rows.map(r=>r.id), started=[];
      await q("UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE id=ANY($1)",[ids]);
      await here(()=>deliverSignals(async request=>{ started.push(JSON.parse(request.text).fields.knowledge_id); return {status:"accepted",runId:"r"+(9000+started.length)}; },2));
      chk("다시 수집한 뒤에도 대기하던 업무가 그 문서로 시작된다",same(started.sort(),["wiki-two","wiki-three"]),
        [started,await q("SELECT state,reason FROM agent_event_queue WHERE id=ANY($1)",[ids])]);
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
});
