// 실제 변경안 판정, 호출 잠금, 후임 이관과 감사 기록까지 같은 트랜잭션에서 확인한다.
import { D, policyWorld } from "./test-world.mjs";
await policyWorld("handover",async ({W1, inW, sql, chk, define, record, attempt})=>{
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
  const changed=await transfer((await plan()).revision,"editor");
  const recipient=await go("agent_retirement",{agent:"editor"});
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
});
