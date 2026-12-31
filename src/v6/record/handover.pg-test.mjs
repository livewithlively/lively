// 실제 변경안 판정, 호출 잠금, 후임 이관과 감사 기록까지 같은 트랜잭션에서 확인한다.
import { D, policyWorld } from "./test-world.mjs";
await policyWorld("handover",async ({W1, W2, inW, sql, chk, define, record, attempt})=>{
  const app="publishing";
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const manifest=parseAppManifest({id:app,version:"1.0.0",title:"게시판",permissions:{tools:["app_signal"]},
    provides:{events:[{key:"post",title:"새 글"}]}});
  await sql(W1,"INSERT INTO org_app(id,version,manifest,status,title,content_hash) VALUES($1,'1.0.0',$2,'active','게시판','test')",[app,JSON.stringify(manifest)]);
  const req=[{kind:"all"},{kind:"app",id:app}];
  const work={key:"follow",title:"새 글 확인",task_md:"첫 문의를 확인한다",enabled:true,cron:"3 8 * * *"};
  for (const key of ["author","other","editor","clerk"]) {
    await define(W1,{key,name:key,sponsor_member:key==="other"?"u1":"sp",charter_md:"검토",
      routines:key==="author"?[work]:[],requesters:key==="clerk"?[{kind:"all"}]:req});
  }
  const go=(name,input={},actor={})=>inW(W1,()=>record.call(name,{surface:"web",member:"sp",asker:"sp",...actor},
    {agent:"author",...input}));
  await go("agent_trigger_set",{trigger:"new-post",patch:{kind:"event",app,name:"post",duty:"follow"},
    revision:0,reason:"원본 변경을 확인한다",apply:true});
  const plan=()=>go("agent_retirement");
  const transfer=(revision,successor,connections=["duty:follow"],actor={})=>go("agent_handover",
    {revision,successor,connections,reason:"업무를 넘긴다"},actor);
  await sql(W1,`INSERT INTO org_session_state(id,owner,incognito,label) VALUES
    ('my-chat','sp',false,'진행 중인 대화'),('hidden-owner','u1',false,'비공개 제목'),
    ('hidden-incognito','sp',true,'비공개 제목'),('hidden-member','sp',false,'비공개 제목'),
    ('always-on','sp',false,'상시'),('always-off','sp',false,'상시')`);
  await sql(W1,`INSERT INTO org_session_agent(session_id,member_id,agent_key)
    SELECT id,CASE WHEN id='hidden-member' THEN 'u1' ELSE 'sp' END,'author' FROM org_session_state
    WHERE id IN ('my-chat','hidden-owner','hidden-incognito','hidden-member','always-on','always-off')`);
  await sql(W1,`INSERT INTO org_managed_session(id,session_id,enabled,label)
    VALUES('maintain','always-on',true,'상시 점검'),('hold','always-off',false,'상시 보류')`);
  await sql(W1,`INSERT INTO org_task(requester,requester_session,prompt,agent_key) VALUES
    ('sp','my-chat','위탁 내용','author'),('u1','hidden-owner','위탁 내용','author'),
    ('sp','hidden-incognito','위탁 내용','author'),('sp','hidden-owner','위탁 내용','author')`);
  const before=await plan();
  const links=before.connections.filter(row=>row.kind==="session" || row.kind==="delegation");
  chk("대화·위탁은 본인이 소유한 일반 대화에서만 직접 열며 이관할 수 없다",
    ["session","delegation"].every(kind=>links.filter(row=>row.kind===kind && row.href==="#/s/my-chat").length===1) &&
    links.every(row=>!row.handover && (!row.href || row.href==="#/s/my-chat")));
  chk("타인·시크릿 세션의 제목·주소와 위탁 본문은 관리 화면에도 노출하지 않는다",
    !/hidden-|비공개 제목|위탁 내용/.test(JSON.stringify((await go("agent_retirement",{},{admin:true})).connections)));
  const managed=before.connections.filter(row=>row.kind==="managed");
  const managedAdmin=(await go("agent_retirement",{},{admin:true})).connections.filter(row=>row.kind==="managed");
  chk("상시 세션은 중단 이유도 구분하고 관리자에게만 원래 편집 화면을 제공한다",
    managed.some(row=>row.on) && managed.some(row=>!row.on && row.reason) &&
    managed.every(row=>!row.href) && managedAdmin.length===2 &&
    managedAdmin.every(row=>!row.handover && row.href==="#/automation/sessions"));
  chk("일정·앱 호출과 업무를 한 판으로 확인한다",["duty","schedule","event"].every(kind=>before.connections.some(r=>r.kind===kind && r.on)));
  const rows=(view,kind)=>view.connections.filter(row=>row.kind===kind);
  const eventLabel=async (surface="web")=>rows(await go("agent_triggers",{},{surface}),"event").map(row=>row.label).join();
  const shown=[rows(before,"event")[0].label,await eventLabel(),await eventLabel("mcp")];
  await sql(W1,"UPDATE org_app SET enabled=false WHERE id=$1",[app]);
  const gone=rows(await plan(),"event")[0];
  await sql(W1,"UPDATE org_app SET enabled=true WHERE id=$1",[app]);
  chk("앱 호출은 앱 이름과 선언한 제목으로 보이고 앱을 쓸 수 없으면 원래 값을 둔다",
    shown.every(label=>label==="게시판 · 새 글") && gone.label==="publishing · post" && !gone.on &&
    (await plan()).revision===before.revision,[shown,gone]);
  chk("독립 실행과 타인의 화면에서 이관할 수 없다",
    (await attempt(()=>transfer(before.revision,"editor",undefined,{surface:"mcp",agent:"author",self_run:true}))).code==="human_only" &&
    (await attempt(()=>transfer(before.revision,"editor",undefined,{member:"u2"}))).code==="forbidden");
  chk("후임 관리권, 후임의 앱 호출권과 대화 이전을 모두 검사한다",
    (await attempt(()=>transfer(before.revision,"other"))).code==="forbidden" &&
    (await attempt(()=>transfer(before.revision,"clerk"))).code==="forbidden" &&
    (await attempt(()=>transfer(before.revision,"editor",["session:active"]))).threw);
  chk("거절한 이관은 원래 업무와 호출을 바꾸지 않는다",(await plan()).revision===before.revision);
  await sql(W1,"UPDATE agent_work_trigger SET revision=revision+1 WHERE agent_key='author'");
  chk("영향을 확인한 뒤 호출을 수정하면 거절한다",(await attempt(()=>transfer(before.revision,"editor"))).code==="stale");
  // 담당을 고르지 않은 요청은 기본 담당의 시작 원인이고, 열린 과업과 검토 리더는 물러날 때만 확인한다.
  const liv=await go("agent_retirement",{agent:"liv"}), livList=await go("agent_triggers",{agent:"liv"});
  const unassigned={kind:"default",key:"default",label:"담당을 고르지 않은 대화와 메신저 요청",
    on:true,reason:null,handover:false,blocks_retirement:false};
  chk("기본 담당에게만 담당을 고르지 않은 대화와 메신저 요청을 읽기 전용으로 보인다",
    [liv,livList].every(view=>JSON.stringify(rows(view,"default").map(row=>Object.entries(row).sort()))===JSON.stringify([Object.entries(unassigned).sort()])) &&
    !rows(before,"default").length && !rows(await go("agent_triggers",{agent:"liv"},{surface:"mcp"}),"default").length &&
    rows(await inW(W2,()=>record.call("agent_retirement",{surface:"web",member:"boss",asker:"boss",admin:true},{agent:"liv"})),"default").length===1,
    [rows(liv,"default"),rows(livList,"default")]);
  const seen=await plan();
  const [{member_id:me}]=await sql(W1,"SELECT member_id FROM agent WHERE key='author'");
  const add=async (row,ws=W1)=>{
    const o={name:"과업",level:"task",status:"todo",created_by:"sp",...row}, keys=Object.keys(o);
    return (await sql(ws,`INSERT INTO project(${keys.join()}) VALUES(${keys.map((_,i)=>"$"+(i+1)).join()}) RETURNING id`,Object.values(o)))[0].id;
  };
  const project={level:"project",status:"active"}, root=await add(project), away=await add({...project,trashed_at:new Date()});
  const single=await add({parent_id:root,assignee:me});
  await add({parent_id:root,assignee:JSON.stringify(["u1",me]),status:"in_progress",status_category:"started"});
  await add({parent_id:single,level:"subtask",assignee:me});
  // 외부에서 가져온 과업은 담당 칸에 바깥 이름이 남고 연결된 구성원은 별도 표에만 있다.
  await sql(W1,"INSERT INTO task_assignee(task_id,member_id) VALUES($1,$2)",[await add({parent_id:root,assignee:"바깥 이름"}),me]);
  for (const closed of [{status:"done"},{status:"done",status_category:"canceled"},{trashed_at:new Date()},{archived_at:new Date()},
    {parent_id:away},{assignee:me+"-2"},{assignee:"u1"}]) await add({parent_id:root,assignee:me,...closed});
  await add({parent_id:await add(project,W2),assignee:me},W2);
  const {setLeaderSettings}=await import(D+"/v6/record/memory-review.js");
  await inW(W1,()=>setLeaderSettings("boss",{leader:"author",targets:null,version:0}));
  const impact=await plan(), list=await go("agent_triggers"), byAdmin=await go("agent_retirement",{},{admin:true});
  chk("물러날 때 맡은 열린 과업의 수와 기억 검토 리더 지정을 함께 보인다",
    !rows(before,"task").length && rows(impact,"task").map(row=>row.label).join()==="담당으로 지정된 열린 과업 4건" &&
    rows(liv,"memory_review").length===1 && !rows(before,"memory_review").length &&
    rows(impact,"memory_review").map(row=>row.label).join()==="기억 검토 리더" && !rows(await go("agent_retirement",{agent:"liv"}),"memory_review").length &&
    [...rows(impact,"task"),...rows(impact,"memory_review")].every(row=>row.on && !row.href && !row.handover && !row.blocks_retirement) &&
    rows(byAdmin,"memory_review")[0].href==="#/agents?tab=defaults",impact.connections);
  chk("과업과 검토 리더는 시작 원인이 아니며 바뀌어도 확인한 판은 그대로다",
    !rows(list,"task").length && !rows(list,"memory_review").length &&
    impact.revision===seen.revision && list.connection_revision===seen.revision && livList.connection_revision===liv.revision);
  const refused=[];
  for (const key of ["task:open","memory_review"]) refused.push(await attempt(()=>transfer(seen.revision,"editor",["duty:follow",key])));
  refused.push(await attempt(()=>go("agent_handover",{agent:"liv",revision:liv.revision,successor:"editor",connections:["default"],reason:"업무를 넘긴다"})));
  chk("안내로 보인 줄은 이관 대상으로 고를 수 없다",refused.every(r=>r.code==="forbidden" && /이전할 수 있는 연결만/.test(r.msg)),refused);
  const changed=await transfer(seen.revision,"editor");
  const recipient=await go("agent_retirement",{agent:"editor"});
  chk("업무를 넘겨도 과업의 담당과 검토 리더는 바꾸지 않는다",
    ["task","memory_review"].every(kind=>!rows(recipient,kind).length) &&
    rows(await plan(),"task")[0]?.label===rows(impact,"task")[0].label && rows(await plan(),"memory_review").length===1);
  const events=await sql(W1,"SELECT agent_key,archived,spec->>'enabled' AS enabled FROM agent_work_trigger ORDER BY agent_key");
  chk("한 번의 이관으로 후임의 현재 권한에서만 규칙·일정이 유효하다",changed.moved.includes("trigger:new-post") &&
    recipient.connections.filter(e=>e.on && e.duty==="follow").length===3 && events.length===2 &&
    (events[0].archived||events[0].enabled==="false") && events[1].enabled==="true" &&
    (await sql(W1,"SELECT id FROM org_cron WHERE action='agent_routine' AND id=ANY($1) AND enabled",[["agent:author:follow","agent:editor:follow"]]))[0]?.id==="agent:editor:follow");
  chk("승인한 사람과 이관 내역을 감사에 남긴다",
    (await sql(W1,"SELECT actor FROM org_content_audit WHERE entity='agent_handover' AND entity_key='author'"))[0]?.actor==="sp");
  await sql(W1,"INSERT INTO org_slack_bridge(id,app_id,route) VALUES('team','publishing','/team')");
  await sql(W1,`INSERT INTO org_bridge_agent_route(bridge_id,seq,agent_key,match,external,enabled)
    VALUES('team',1,'author','{"on":"mention"}',false,false),('team',2,'author','{"on":"dm"}',true,true)`);
  await sql(W1,`INSERT INTO org_cron(id,action,params,created_by,enabled)
    VALUES('mine','agent_headless','{"agent_key":"author","requester":"sp","prompt":"원본 업무"}','sp',false),
      ('someone','agent_headless','{"agent_key":"author","requester":"u1"}','sp',true),
      ('pinned','agent_headless','{"agent_key":"author","requester":"sp","session":"private"}','sp',true)`);
  const admin={admin:true};
  const listed=await go("agent_triggers",{},admin);
  const switchRule=(revision,connection,enabled,actor=admin)=>go("agent_connection_set",
    {revision,connection,enabled,reason:"담당자와 호출 조건을 확인했습니다."},actor);
  const listRevision=listed.connection_revision;
  const inside=listed.connections.find(x=>x.key==="slack:team:1");
  const outsideRoute=listed.connections.find(x=>x.key==="slack:team:2");
  chk("승인할 판에서만 외부 허용 여부와 호출 조건을 확인한다",
    inside?.external===false && inside.match?.on==="mention" &&
    outsideRoute?.external===true && outsideRoute.match?.on==="dm");
  chk("슬랙 호출 변경은 관리자 화면에서만 가능하고 현재 담당과 연결 판을 확인한다",
    listRevision && (await go("agent_retirement",{},admin)).revision===listRevision &&
    listed.connections.find(x=>x.key==="slack:team:1")?.editable &&
    (await attempt(()=>switchRule(listRevision,"slack:team:1",true,{}))).code==="forbidden" &&
    (await attempt(()=>switchRule(listRevision,"slack:team:1",true,{admin:true,surface:"mcp"}))).threw &&
    (await attempt(()=>switchRule(listRevision,"cron:mine",true))).code==="forbidden");
  const enabled=await switchRule(listRevision,"slack:team:1",true);
  chk("관리한 규칙 하나만 켜고 이전 판으로는 같은 규칙을 끌 수 없다",
    enabled.enabled && enabled.connections.some(x=>x.key==="slack:team:1" && x.on) &&
    (await attempt(()=>switchRule(listRevision,"slack:team:1",false))).code==="stale" &&
    (await sql(W1,"SELECT 1 FROM org_bridge_agent_route WHERE bridge_id='team' AND enabled")).length===2);
  const disabled=await switchRule(enabled.revision,"slack:team:1",false);
  await sql(W1,"UPDATE org_slack_bridge SET enabled=false WHERE id='team'");
  const stopped=await go("agent_triggers",{},admin);
  chk("공용 봇 자체가 꺼져 있으면 표시를 갱신하고 재시작할 수 없다",
    (await attempt(()=>switchRule(disabled.revision,"slack:team:1",true))).code==="stale" &&
    !stopped.connections.find(x=>x.key==="slack:team:1")?.editable &&
    (await attempt(()=>switchRule(stopped.connection_revision,"slack:team:1",true))).code==="forbidden");
  await sql(W1,"UPDATE org_slack_bridge SET enabled=true WHERE id='team'");
  const outside=await switchRule((await go("agent_triggers",{},admin)).connection_revision,"slack:team:2",false);
  chk("꺼진 외부 호출은 담당에게 외부 요청 허용이 없으면 다시 켤 수 없다",
    (await attempt(()=>switchRule(outside.revision,"slack:team:2",true))).code==="forbidden" &&
    (await sql(W1,"SELECT 1 FROM org_content_audit WHERE entity='agent_connection' AND actor='sp'")).length===3);
  await sql(W1,"UPDATE org_bridge_agent_route SET enabled=true WHERE bridge_id='team' AND seq=2");
  const normal=await plan(), elevated=await go("agent_retirement",{},admin);
  const canMove=(v)=>v.connections.filter(x=>x.handover).map(x=>x.key).sort();
  chk("본인 소유 예약만 넘기며 세션, 타인 소유 예약, 슬랙 연결은 넘기지 않는다",
    JSON.stringify(canMove(normal))==='["cron:mine"]' && !JSON.stringify(normal).includes("원본 업무"),normal);
  chk("관리자가 슬랙을 넘기더라도 후임의 외부 호출 권한은 상속되지 않는다",
    (await attempt(()=>transfer(elevated.revision,"editor",["cron:mine","slack:team:2"],admin))).code==="forbidden" &&
    (await sql(W1,"SELECT params->>'agent_key' AS agent FROM org_cron WHERE id='mine'"))[0].agent==="author");
  await transfer(elevated.revision,"editor",["cron:mine","slack:team:1"],admin);
  chk("꺼진 상태와 예약 소유자는 유지하고 지명한 연결의 담당만 바꾼다",
    (await sql(W1,"SELECT 1 FROM org_cron WHERE id='mine' AND NOT enabled AND params->>'agent_key'='editor' AND params->>'requester'='sp'")).length===1 &&
    (await sql(W1,"SELECT 1 FROM org_bridge_agent_route WHERE bridge_id='team' AND ((seq=1 AND agent_key='editor' AND NOT enabled) OR (seq=2 AND agent_key='author' AND enabled))")).length===2);
  await sql(W1,`INSERT INTO org_cron(id,action,params,created_by) VALUES('old','agent_headless','{"agent_key":"author","requester":12}','sp')`);
  chk("옛 예약의 소유자 형식이 잘못되면 확인은 가능해도 담당을 바꿀 수 없다",
    (await plan()).connections.some(x=>x.key==="cron:old" && !x.handover));
  // 업무와 호출 규칙의 이름은 화면이 담당마다 r1, signal-1 처럼 같은 차례로 붙인다. 두 담당의 이름이 겹쳐도 넘길 수 있어야 하고, 이름만 같은 다른 업무와 섞이지 않아야 한다.
  const duty=(key,title,more={})=>({key,title,task_md:title+" 업무를 한다",enabled:true,cron:"",...more});
  for (const [key,routines] of [["alpha",[duty("r1","접수"),duty("r2","회신")]],["beta",[duty("r1","보고",{cron:"5 9 * * *"})]]])
    await define(W1,{key,name:key,sponsor_member:"sp",charter_md:"검토",requesters:req,routines});
  const call=(agent,trigger,patch)=>go("agent_trigger_set",{agent,trigger,patch:{kind:"event",app,name:"post",...patch},revision:0,reason:"이름이 겹치는 규칙",apply:true});
  await call("alpha","signal-1",{duty:"r1"});
  await call("alpha","signal-2",{duty:"r2",depends_on:"r1"});
  await call("beta","signal-1",{duty:"r1"});
  await sql(W1,`INSERT INTO org_bridge_agent_route(bridge_id,seq,agent_key,match,external,enabled,routine) VALUES('team',3,'alpha','{"on":"mention"}',false,true,'r1')`);
  const has=async (agent)=>(await sql(W1,"SELECT routines FROM agent WHERE key=$1",[agent]))[0].routines.map(d=>d.key+":"+d.title).sort().join();
  // 업무를 넘기면 원래 담당의 규칙은 꺼진 채 남는다. 켜진 것만 센다.
  const live=async (agent)=>(await sql(W1,"SELECT key,spec->>'duty' AS duty,spec->>'depends_on' AS first FROM agent_work_trigger WHERE agent_key=$1 AND NOT archived AND spec->>'enabled'='true'",[agent]))
    .map(t=>`${t.key}:${t.duty}${t.first ? "<"+t.first : ""}`).sort().join();
  const route=async()=>(await sql(W1,"SELECT agent_key,routine,enabled FROM org_bridge_agent_route WHERE bridge_id='team' AND seq=3")).map(r=>[r.agent_key,r.routine,r.enabled].join())[0];
  const give=async (from,to,connections)=>go("agent_handover",{agent:from,revision:(await go("agent_retirement",{agent:from},admin)).revision,successor:to,connections,reason:"업무를 넘긴다"},admin);
  const kept=[await has("alpha"),await has("beta"),await live("alpha"),await live("beta"),await route()];
  const half=await attempt(()=>give("alpha","beta",["duty:r2"])), alone=await attempt(()=>give("alpha","beta",["slack:team:3"]));
  chk("앞선 업무를 두고 넘기거나, 이름만 같은 다른 업무로 슬랙 호출을 이으려 하면 까닭을 알리고 거절한다",
    half.code==="invalid" && /앞선 업무도 함께/.test(half.msg) && alone.code==="invalid" && /슬랙 호출의 업무/.test(alone.msg) &&
    JSON.stringify([await has("alpha"),await has("beta"),await live("alpha"),await live("beta"),await route()])===JSON.stringify(kept),[half,alone]);
  const all=await attempt(()=>give("alpha","beta",["duty:r1","duty:r2","slack:team:3"]));
  chk("후임에게 같은 이름의 업무와 호출 규칙이 있어도 둘 다 남기고 넘긴다",!all.threw && await has("alpha")==="" && await has("beta")==="r1-2:접수,r1:보고,r2:회신" &&
    (await sql(W1,"SELECT enabled FROM org_cron WHERE id='agent:beta:r1'"))[0]?.enabled===true,[all,await has("beta")]);
  chk("옮긴 규칙과 슬랙 호출은 새 이름의 업무를 부르고, 후임의 규칙은 그대로다",await live("alpha")==="" && await live("beta")==="signal-1-2:r1-2,signal-1:r1,signal-2:r2<r1-2" &&
    await route()==="beta,r1-2,true",[await live("beta"),await route()]);
  chk("바뀐 이름을 감사에 남긴다",(await sql(W1,"SELECT after->'renamed' AS renamed FROM org_content_audit WHERE entity='agent_handover' AND entity_key='alpha'"))[0]?.renamed?.r1==="r1-2");
  const back=await attempt(()=>give("beta","alpha",["duty:r1-2","duty:r2","slack:team:3"]));
  chk("다시 넘겨받을 때는 꺼진 채 남은 옛 규칙의 이름을 피한다",!back.threw && await has("beta")==="r1:보고" && await has("alpha")==="r1-2:접수,r2:회신" &&
    await live("beta")==="signal-1:r1" && await live("alpha")==="signal-1-2:r1-2,signal-2-2:r2<r1-2" && await route()==="alpha,r1-2,true",[back,await has("alpha"),await live("alpha"),await route()]);
  await sql(W1,"UPDATE agent SET stage='paused' WHERE key IN ('author','liv')");
  const halted=[...["task","memory_review"].map(kind=>[kind,"author"]),["default","liv"]];
  const idle=await Promise.all(halted.map(async ([kind,agent])=>rows(await go("agent_retirement",{agent}),kind)[0]));
  chk("담당이 멈춰도 물러날 때의 영향은 남고 지금 중지된 이유를 보인다",idle.every(row=>row && !row.on && row.reason==="담당이 멈췄습니다."),idle);
});
