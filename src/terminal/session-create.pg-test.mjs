// 세션 생성은 실제 계정·권한·도구·저장소와 등록된 노드 중계를 거친다.
// 기기에서 create를 받는 지점만 대신한다. 외부 하네스 자체의 실행 검증과는 별개다.
import "../../scripts/test-apps-root.mjs";
import { flowTest, until } from "../messenger/test-world.mjs";
import { fakeComputers } from "../node/fake-computer.mjs";

await flowTest("sessioncreate", async ({ chk,T1,withTenant }) => {
  const at = p => import("../../dist/"+p), inT = fn => withTenant(T1,fn);
  const {itemsPool}=await at("db/client.js"), {upsertMember}=await at("org/store/members.js");
  const {runSettingsCapabilities}=await at("capabilities/run-settings.js");
  const {createMemberSession}=await at("terminal/routes.js");
  const {effectiveSessionAgentOf}=await at("v6/record/session-agent.js");
  const {getStored}=await at("agent-runtime/session-asset-access.js");
  const {readPreferences}=await at("agent-runtime/conversation-settings.js");
  const {currentTenant}=await at("org/tenant-context.js");
  (await at("terminal/catalog.js")).installTenantSlugResolver(()=>currentTenant()?.slug ?? null);

  const scopes=["items","context","memory"], user={userId:"alpha",email:"alpha@example.test",scopes,projects:[],tokenSource:"session"};
  const create=runSettingsCapabilities.find(c=>c.name==="session_create"), route=create.expose.rest[0];
  const sql=(s,p=[])=>inT(async()=> (await itemsPool.query(s,p)).rows);
  await inT(async()=>{
    for(const id of ["alpha","beta"]) await upsertMember({id,display_name:id,state:"active",scopes,
      identities:[{system:"lvly_account",external_id:"opens-"+id}]},"test");
    await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING`);
    await itemsPool.query(`INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES
      ('liv','리브','alpha','alpha','working'),('away','자리 비움','alpha','alpha','paused')`);
    await itemsPool.query(`INSERT INTO agent_default(id,agent_id,source,set_by)
      SELECT 1,id,'created','alpha' FROM agent WHERE key='liv'`);
    await (await at("apps/seed.js")).seedBuiltinApps(undefined,undefined,{only:["ai-session","agent-record","projects"]});
  });

  const {add,close,OPS}=await fakeComputers({at,inT,T1});
  try {
    const node=await add("station","alpha");
    const old=await add("outdated","alpha",OPS.filter(op=>!/^sessionAssetsV/.test(op)));
    const {resolveSessionTmux,injectToSession}=await at("scheduler/actions/_headless.js");
    const {scheduledSeat}=await at("agent-runtime/dispatched-turn.js");
    const {nodeSessionRow}=await at("node/registry.js");
    const pinned="box-alpha-managed";
    await sql("INSERT INTO org_managed_session(id,account,session_id) VALUES('daily','alpha',$1)",[pinned]);
    async function snapshot(patch={}) {
      const row={id:pinned,owner:"alpha",harness:"claude",kind:"managed",managed:"daily",
        flags:{"--model":"registered"},autoApprove:false,invites:["beta"],...patch};
      node.ws.send(JSON.stringify({t:"state",sessions:[row]}));
      if (!await until(()=>inT(()=>{
        const current=nodeSessionRow(node.id,pinned);
        return current && ["owner","harness","managed","livelyMode"].every(k=>current[k]===row[k]);
      }))) throw Error("상시 대화 보고를 받지 못했습니다.");
    }
    await snapshot();
    const schedule=await inT(()=>scheduledSeat(pinned));
    chk("등록된 원격 상시 세션의 실제 노드와 소유자를 확인한다",
      schedule.node===node.id && schedule.owner==="alpha",schedule);
    chk("상시 대화의 실제로 공유한 사람과 실행 옵션을 확인한다",
      schedule.invites?.join()==="beta" && schedule.flags?.["--model"]==="registered" && schedule.autoApprove===false,schedule);
    for (const [name,patch] of [["다른 소유자",{owner:"beta"}],["다른 하네스",{harness:"codex"}],
      ["등록 해제",{managed:"other"}],["읽기 전용",{livelyMode:"readonly"}]]) {
      await snapshot(patch);
      const denied=await inT(()=>scheduledSeat(pinned)).then(()=>0,e=>e.status);
      chk("상시 대화의 예약 요청을 보류한다 "+name,denied===409,denied);
    }
    await snapshot();
    {
      const seat=await inT(()=>resolveSessionTmux("daily"));
      await inT(()=>injectToSession(seat,"예약한 내용"));
      const sends=node.got.filter(m=>m.op==="sendKeys");
      chk("원격에서 살아 있는 상시 대화를 다시 열지 않고 그 컴퓨터에 한 번만 보낸다",
        seat===pinned && sends.length===1 && sends[0].args.id===pinned &&
        sends[0].args.harness==="claude" && sends[0].args.text.endsWith("예약한 내용"),{seat,count:sends.length});
    }
    await sql("UPDATE org_managed_session SET enabled=false WHERE id='daily'");
    await sql("INSERT INTO org_session_state(id,owner,harness,node_id,created) VALUES($1,'alpha','claude',$2,1)",[pinned,node.id]);
    const stopped=await inT(()=>scheduledSeat(pinned)).then(()=>0,e=>e.status);
    chk("상시 대화를 꺼 두면 같은 번호의 일반 세션으로 바꾸어 보내지 않는다",stopped===409,stopped);
    const openings=[];
    const receive=async({input,invites})=>{
      const id=input.preissued.id;
      const [agent,stored,prefs]=await inT(()=>Promise.all([
        effectiveSessionAgentOf(id,user.userId),getStored(id),readPreferences(id,user.userId),
      ]));
      openings.push({id,agent,harness:input.harness,tools:stored?.selection?.tools,notes:prefs.values.notes,label:input.label,projectName:input.projectName,
        once:prefs.values.response,prompt:input.initialPrompt,invites,subpath:input.subpath,restrictRead:input.restrictRead,
        repeated:!!input.requestSettings || !!input.sessionSettings});
      if(input.label==="실패") throw new Error("실패");
      return {id,owner:user.userId,dir:"/work",harness:input.harness,label:"제목",flags:{},created:Math.floor(Date.now()/1000)};
    };
    node.onCreate=receive;
    old.onCreate=receive;
    const body={node:node.id,subpath:"work",harness:"claude",initialPrompt:"첫 요청",invites:["beta"],
      session_settings:{notes:"작업 메모",response:"기본"},request_settings:{response:"한 번만"},
      session_assets:{tools:[]}};
    const ask=(patch={},as=user)=>inT(()=>create.handler({...body,...patch},as));
    const ui=await inT(()=>createMemberSession({headers:{},auth:{extra:user},body}));
    const rest=await inT(()=>create.handler(route.parse({body:{...body,agent_key:"liv"}}),user));
    const mcp=await ask({agent_key:"liv",harness:"codex"},{...user,tokenSource:"db"});
    chk("화면·API·MCP에서 첫 지시를 받기 전에 세션 번호와 기본/직접 선택한 담당이 확정된다",
      openings.length===3 && [ui,rest,mcp].every(({session},i)=>openings[i].id===session.id && openings[i].agent==="liv"),openings);
    chk("실제 지시와 초대는 한 번만 전달하고 영구 설정에는 이번 요청 문구가 섞이지 않는다",
      openings.every(o=>o.prompt.split("첫 요청").length===2 && o.prompt.split("한 번만").length===2 &&
        !o.repeated && o.invites.join()==="beta" && o.notes==="작업 메모" && o.once==="기본"),openings);
    chk("기본·명시 리브와 두 실행기 모두 선택한 도구만 받는다",
      openings.every(o=>o.tools?.length===0) && openings.map(o=>o.harness).join()==="claude,claude,codex",openings);
    for (const [label,patch,status] of [["중지한 담당",{agent_key:"away"},403],["미지원 기기",{node:old.id},409]]) {
      const code=await ask(patch).then(()=>200,e=>e.status);
      chk(label+" 상태에서는 세션을 띄우기 전에 중단한다",code===status && openings.length===3,code);
    }
    for(const harness of ["opencode","antigravity","cursor","grok"]) {
      const code=await ask({harness}).then(()=>200,e=>e.status);
      chk(harness+"는 권한을 제한할 수 없을 때 시작 전에 거절한다",code===400 && openings.length===3,code);
    }
    const failed=await ask({label:"실패",agent_key:"liv"}).then(()=>false,()=>true);
    const lost=openings[3]?.id, saved=lost && await inT(()=>readPreferences(lost,user.userId));
    const reserved=lost && await sql(`SELECT 1 FROM session_entry WHERE session_id=$1
      UNION ALL SELECT 1 FROM org_session_agent WHERE session_id=$1 AND detached_at IS NULL`,[lost]);
    chk("노드가 시작을 거절하면 이 요청이 예약한 담당·이력·세션 메모를 함께 해제한다",
      failed && lost && saved.revision==="0" && reserved.length===0,{failed,lost,saved,reserved});
    const large=await ask({label:"가".repeat(201),projectName:"나".repeat(201)});
    const last=openings.at(-1);
    chk("긴 대화 제목과 프로젝트 이름은 알려 주고 줄이며 본문과 이번 요청을 한 번만 전달한다",
      large.capped?.label?.limit===80 && large.capped?.projectName?.limit===60 && large.capped_note &&
      last.label.length===80 && last.projectName.length===60 && last.projectName.endsWith("…") &&
      last.prompt.split("첫 요청").length===2 && last.prompt.split("한 번만").length===2);
    for(const [field,max] of [["rootKey",128],["subpath",4096],["node",128],["agent_key",40]]) {
      const code=await ask({[field]:"a".repeat(max+1)}).then(()=>200,e=>e.status);
      chk("실행 위치·담당 식별자는 자르지 않고 시작 전에 거부한다 "+field,code===400 && openings.length===5);
    }
    for (const [name, patch] of [
      ["과업 한 개", {taskId:1}], ["과업 여러 개", {taskIds:[1,2]}], ["프로젝트 읽기 제한", {restrictRead:true}],
      ["개인 폴더", {projectId:1,rootKey:"home"}], ["프로젝트 이름", {projectId:1,projectName:"다른 프로젝트"}],
      ["과업 번호 중복 입력", {projectId:1,taskId:1,taskIds:[1]}],
    ]) {
      const code=await ask(patch).then(()=>200,e=>e.status);
      chk(name+" 설정은 프로젝트 번호와 맞지 않으면 시작하지 않는다",code===400 && openings.length===5);
    }
    const project=Number((await sql(`INSERT INTO project(level,name,status,created_by)
      VALUES('project','첫 과업 연결 시험','active','alpha') RETURNING id`))[0].id);
    const folder="project/"+project;
    await sql("UPDATE project SET folder=$1 WHERE id=$2",[folder,project]);
    const task=async (title,body,trashed=false)=>Number((await sql(`INSERT INTO project(level,parent_id,name,status,created_by,assignee,description,trashed_at)
      VALUES('task',$1,$2,'in_progress','alpha','alpha',$3,CASE WHEN $4::boolean THEN now() END) RETURNING id`,
      [project,title,body,trashed]))[0].id);
    const a=await task("먼저","첫 번째 본문"), b=await task("나중","두 번째 본문"), removed=await task("폐기","휴지통의 본문",true);
    const target={projectId:project,subpath:folder};
    const outside=await ask({...target,subpath:folder+"9"}).then(()=>200,e=>e.status);
    const gone=await ask({...target,taskId:removed,initialPrompt:undefined,request_settings:undefined}).then(()=>200,e=>e.status);
    chk("프로젝트 밖 경로와 휴지통의 과업을 거부하고 첫 지시를 전달하지 않는다",
      outside===400 && gone===400 && openings.length===5,{outside,gone});
    const projectSession=await ask({...target,taskIds:[a,b,a],restrictRead:true,agent_key:"liv"});
    const created=openings.at(-1), id=projectSession.session.id;
    const [linked]=await sql(`SELECT s.owner,s.desired_project_id,s.task_id,e.source,
      ARRAY(SELECT task_id FROM execution_session_task q WHERE q.session_id=s.id ORDER BY q.pos) AS ids
      FROM execution_session s JOIN session_entry e ON e.session_id=s.id WHERE s.id=$1`,[id]);
    const instructions=node.got.filter(m=>m.op==="injectFirstPrompt" && m.args.id===id).map(m=>m.args.text);
    const first=instructions[0] ?? "";
    chk("프로젝트와 과업을 확인한 요청은 같은 프로젝트 안에서 본인이 고른 순서로 연결된다",
      linked?.owner==="alpha" && Number(linked.desired_project_id)===project && Number(linked.task_id)===a &&
      linked.source==="project" && linked.ids.map(Number).join()===a+","+b,linked);
    chk("원격 생성 전에 담당·초대·작업 폴더·도구가 확정되고 과업을 연결한 뒤 첫 지시를 한 번만 받는다",
      created.id===id && created.agent==="liv" && created.invites.join()==="beta" && created.tools?.length===0 &&
      created.subpath===folder && created.restrictRead===true && !created.prompt && instructions.length===1 &&
      first.includes("1. #"+a+" «먼저»") && first.includes("2. #"+b+" «나중»") && first.includes("첫 번째 본문") &&
      !first.includes("두 번째 본문") && first.split("첫 요청").length===2 && first.split("한 번만").length===2 &&
      !first.includes("휴지통의 본문"),{created,count:instructions.length});
    const {sessionAgentCapabilities}=await at("capabilities/session-agent.js");
    const {updateSessionSettings}=await at("agent-runtime/session-settings.js");
    await sql(`INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES ('agent-b','기록 담당','alpha','alpha','working')`);
    await sql("INSERT INTO org_app(id,status,content_hash) VALUES ('project-files','active','v1')");
    await sql(`INSERT INTO org_app_grant(app_id,member_id,tools) VALUES ('project-files','alpha','["store_*"]')`);
    const revoke=flag=>sql(`UPDATE org_app_grant SET revoked_at=CASE WHEN $1::boolean THEN now() END
      WHERE member_id='alpha' AND app_id='project-files'`,[flag]);
    // 초대받은 사람이 먼저 붙인 앱이다. 대화를 연 사람이 같은 앱을 골라도 대화 설정이 저장되어야 한다.
    await sql("INSERT INTO org_session_app(session_id,app_id,member_id,instruction_receipt) VALUES($1,'project-files','beta','앞사람에게 전달함')",[id]);
    await inT(async()=>updateSessionSettings(user,{session_id:id,revision:(await readPreferences(id,"alpha")).revision,
      session_assets:{apps:["project-files"]}}));
    const joinedApp=(await sql("SELECT member_id,detached_at,instruction_receipt AS told FROM org_session_app WHERE session_id=$1 AND app_id='project-files'",[id]))[0];
    chk("★ 초대받은 사람이 붙인 앱을 대화를 연 사람이 고르면 설정이 저장되고 안내를 새로 받는다",
      joinedApp?.member_id==="alpha" && joinedApp.detached_at===null && joinedApp.told===null,joinedApp);
    /** 하네스는 말을 주고받으면 대화 번호를 알린다. 번호가 없으면 담당을 바꿀 수 없다. */
    const numbered=on=>sql("UPDATE org_session_state SET claude_session_id=CASE WHEN $2::boolean THEN gen_random_uuid() END WHERE id=$1",[id,on]);
    const unnumbered=await inT(()=>sessionAgentCapabilities.find(c=>c.name==="session_agent_attach").handler({session:id,agent:"agent-b"},user,{source:"web",session:id})).then(()=>null,e=>e);
    chk("★ 문답을 찾아갈 번호가 없는 대화는 담당을 바꾸기 전에 까닭과 할 일을 알린다",unnumbered?.status===409 && unnumbered.body?.code==="handoff_history" && /말을 한 번 주고받은 뒤/.test(unnumbered.message),unnumbered?.message);
    await numbered(true);
    const change=agent=>inT(()=>sessionAgentCapabilities.find(c=>c.name===(agent?"session_agent_attach":"session_agent_detach"))
      .handler({session:id,agent},user,{source:"web",session:id}));
    const assignment=async()=>({preferences:(await inT(()=>readPreferences(id,"alpha"))).revision,
      ...(await sql(`SELECT a.agent_key AS asset,s.desired_revision::int AS revision,
      (SELECT count(*)::int FROM org_session_agent WHERE session_id=s.id AND member_id='alpha') AS changes,
      (SELECT agent_key FROM org_session_agent WHERE session_id=s.id AND member_id='alpha' AND detached_at IS NULL) AS active
      FROM execution_session s JOIN org_session_assets a ON a.session_id=s.id WHERE s.id=$1`,[id]))[0]});
    const before=await assignment();
    const {observeInput,applyNotice,requireHandoffReclaim}=await at("agent-runtime/session-ledger.js");
    const {acceptPrompt,getSessionState}=await at("sessions/session-state.js");
    const accepting=await inT(()=>acceptPrompt(id,()=>change("agent-b").then(()=>200,e=>e.status)));
    chk("노드에 직접 보내는 요청을 접수 중이면 큐가 비어 있어도 담당을 바꾸지 않는다",
      accepting===409 && JSON.stringify(await assignment())===JSON.stringify(before),{accepting});
    const pendingRequest=await sql("INSERT INTO org_session_outbox(session_id,seq,text,kind) VALUES($1,909,'예정 요청','prompt') RETURNING id",[id]);
    const delivering=await change("agent-b").then(()=>200,e=>e.status);
    await sql("DELETE FROM org_session_outbox WHERE id=$1 AND session_id=$2",[pendingRequest[0].id,id]);
    await inT(async()=>observeInput(await getSessionState(id),"request-during-assignment"));
    const busy=await change("agent-b").then(()=>200,e=>e.status);
    chk("보내는 중이거나 처리 중인 요청이 있으면 담당과 권한을 유지한다",
      delivering===409 && busy===409 && JSON.stringify(await assignment())===JSON.stringify(before),{delivering,busy});
    await inT(()=>applyNotice(id,"alpha",{action:"cancel"}));
    // 동의 취소를 먼저 시작하고 담당 쓰기가 권한 재검사에 도달할 때 확정한다.
    // 대화 설정 저장 실패가 이미 쓴 담당 이력까지 되돌리는지 확인한다.
    const pending=await inT(async()=>{
      const hold=await itemsPool.connect();
      try {
        await hold.query("BEGIN");
        const revoking=await hold.query(`UPDATE org_app_grant SET revoked_at=now() WHERE member_id='alpha'
          AND app_id='project-files' RETURNING pg_backend_pid() AS pid`);
        let finished=false;
        const switchResult=change("agent-b").then(()=>200,e=>e.status).finally(()=>{finished=true;});
        const waiting=await until(async()=>finished || (await sql(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,[revoking.rows[0].pid])).length>0,15000);
        const blocked=waiting && !finished;
        await hold.query("COMMIT");
        return {blocked,code:await switchResult};
      } catch (error) {
        await hold.query("ROLLBACK");
        throw error;
      } finally { hold.release(); }
    });
    const rolledBack=await assignment();
    chk("담당 쓰기 중 동의를 취소하면 이미 기록한 담당 이력과 실행 설정 모두 원래대로 돌아간다",
      pending.blocked && pending.code===403 && JSON.stringify(rolledBack)===JSON.stringify(before),{pending,before,rolledBack});
    const deniedAttach=await change("agent-b").then(()=>200,e=>e.status);
    const failedAttach=await assignment();
    chk("앱 동의를 회수한 뒤 담당 교체가 거절되면 담당·권한·안내문 판이 모두 유지된다",
      deniedAttach===403 && before.active==="liv" && JSON.stringify(failedAttach)===JSON.stringify(before),{before,failedAttach,deniedAttach});
    await revoke(false);
    // 사람이 답변을 멈춰 끝났다는 보고 없이 남은 요청이다. 하네스가 쉬는 것이 보이면 닫고 담당을 바꾼다.
    await inT(async()=>observeInput(await getSessionState(id),"stopped-by-person"));
    await sql("UPDATE session_run SET updated_at=now()-interval '1 minute' WHERE session_id=$1 AND ended_at IS NULL",[id]);
    const reports=async phase=>{
      node.ws.send(JSON.stringify({t:"state",sessions:[{id,owner:"alpha",harness:"claude",kind:"human",invites:[],agentState:"offline",
        working:phase==="busy",lastReport:{phase,at:Math.floor(Date.now()/1000),bg:0,wake:0,cron:0}}]}));
      if (!await until(()=>inT(()=>nodeSessionRow(node.id,id)?.lastReport?.phase===phase))) throw Error("단계 보고를 받지 못했습니다.");
    };
    await reports("busy");
    const working=await change("agent-b").then(()=>200,e=>e.status);
    await reports("idle");
    const switched=await change("agent-b"), next=await assignment();
    const left=await sql("SELECT state,settings->>'closed' AS why FROM session_run WHERE session_id=$1 ORDER BY id DESC LIMIT 1",[id]);
    chk("끝났다는 보고 없이 남은 요청은 하네스가 쉴 때만 중단으로 닫고 담당을 바꾼다",
      working===409 && left[0]?.state==="interrupted" && left[0].why==="quiet",{working,left});
    let sent=false;
    const lateInput=await inT(()=>acceptPrompt(id,async()=>{sent=true;})).then(()=>200,e=>e.status);
    const reclaimAs=agent=>inT(()=>requireHandoffReclaim(id,"alpha",agent)).then(()=>200,e=>e.status);
    const stale=await reclaimAs("liv"), current=await reclaimAs("agent-b");
    chk("전환이 먼저 확정되면 이전 탭의 입력과 보관을 거절하고 새 담당만 재개할 수 있다",
      lateInput===409 && !sent && stale===409 && current===200,{lateInput,sent,stale,current});
    const restartAs=owner=>inT(()=>requireHandoffReclaim(id,owner,undefined,true)).then(()=>200,e=>e.status);
    const [mine,other]=[await restartAs("alpha"),await restartAs("beta")];
    chk("바꾼 설정을 적용하는 재개는 대화를 연 사람만 요청할 수 있다",mine===200 && other===409,{mine,other});
    const {sessionAgentSection}=await at("v6/record/session-agent.js");
    const pendingCopy=()=>inT(async()=>(await getStored(id)).applied.agentHandoff);
    chk("대기 중에는 이전 담당에게 다음 담당의 안내를 응답이나 맥락 훅으로 전달하지 않는다",
      switched.handoff_pending && !switched.context_md && !!await pendingCopy() &&
      !await inT(()=>sessionAgentSection(id,"alpha")));
    chk("담당 교체가 성공하면 권한과 안내문 판이 한 번에 바뀐다",switched.attached && switched.restart_required &&
      next.active==="agent-b" && next.asset===next.active && next.revision===before.revision+1 &&
      Number(next.preferences)===Number(before.preferences)+1,{before,next});
    await revoke(true);
    const deniedDetach=await change().then(()=>200,e=>e.status), failedDetach=await assignment();
    chk("앱 동의를 회수한 뒤 담당 해제가 거절되면 이전 담당·권한·안내문 판을 유지한다",
      deniedDetach===403 && JSON.stringify(failedDetach)===JSON.stringify(next),{next,failedDetach,deniedDetach});
    await revoke(false);
    const cleared=await change(), restored=await assignment();
    chk("담당 해제가 성공하면 기본 리브의 권한으로 돌아가고 안내문 판이 한 번 바뀐다",
      cleared.detached && cleared.restart_required && restored.active===null && restored.asset==="liv" &&
      restored.revision===next.revision+1 && Number(restored.preferences)===Number(next.preferences)+1,{next,restored});
    chk("다시 열기 전에 교체를 취소하면 원래 대화를 이어간다",!cleared.handoff_pending && !await pendingCopy());
    const explicit=await change("liv"), same=await assignment();
    const follow=await change(), final=await assignment();
    chk("기본 리브와 지정한 리브 사이에는 자산과 권한을 다시 저장하지 않는다",
      explicit.attached && follow.detached && !await pendingCopy() && same.active==="liv" && final.active===null &&
      [same,final].every(row=>row.asset==="liv" && row.preferences===restored.preferences),{restored,same,final});
    const staleUpdate=await inT(()=>updateSessionSettings(user,{session_id:id,revision:before.preferences,session_assets:{apps:[]}}))
      .then(()=>200,e=>e.status);
    chk("교체 전 열어 둔 설정으로 새 담당의 권한을 덮어쓰지 못한다",
      staleUpdate===409 && JSON.stringify(await assignment())===JSON.stringify(final),{staleUpdate});
    const {setAgentRecordEnabled}=await at("v6/record/enabled.js");
    const {sha256}=await at("org/store/audit.js");
    const probe='process.stdout.write("검사")';
    await sql(`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled,version)
      VALUES('resume-check','다시 열기 확인','PreToolUse','all',$1,$2,true,1)`,[probe,sha256(probe)]);
    await inT(()=>updateSessionSettings(user,{session_id:id,revision:final.preferences,
      session_assets:{tools:null,hooks:["resume-check"]}}));
    const toggle=enabled=>inT(()=>setAgentRecordEnabled(enabled,"alpha","test"));
    const effective=()=>inT(()=>effectiveSessionAgentOf(id,"alpha"));
    await change("agent-b");
    const assigned=await assignment();
    await toggle(false);
    const inactive=await effective();
    const detached=await change().catch(error=>({status:error.status})), off=await assignment();
    await toggle(true);
    const resumed=await assignment();
    chk("기본 리브가 있어도 기능을 끈 동안 담당을 뗄 수 있고 다시 켜면 기본 리브를 따른다",
      assigned.active==="agent-b" && inactive===null && detached.detached && off.active===null && off.asset===null &&
      resumed.active===null && resumed.changes===assigned.changes && await effective()==="liv",
      {assigned,inactive,detached,off,resumed});
    const {endSessionAssets,resumeSessionAssets,sessionHooks,sessionToolFilter}=await at("agent-runtime/session-assets.js");
    const {mintSessionHookToken,mintSessionMcpToken}=await at("terminal/profiles.js");
    const {verifyDbToken}=await at("org/store/tokens.js");
    await numbered(false); // 번호가 있으면 문답부터 옮기는 길로 간다. 여기서는 같은 담당으로 돌아온 대화를 그대로 다시 연다
    const afterRestart=await inT(async()=>{
      await endSessionAssets(id);
      const scope=await resumeSessionAssets(id,"alpha","claude");
      const hook=await verifyDbToken(await mintSessionHookToken("alpha",id));
      const mcp=await verifyDbToken(await mintSessionMcpToken("alpha",id));
      const hookAllowed=await sessionToolFilter(hook,"rest","org_runner_hooks");
      const allowed=await sessionToolFilter(mcp);
      const delivery=await sessionHooks(hook,{...scope,harness:"claude"});
      return {agent:(await getStored(id)).agentKey,fetch:hookAllowed("org_runner_hooks"),
        hooks:delivery.hooks.map(h=>h.id),own:allowed("store_query","project-files"),other:allowed("store_query","other")};
    });
    chk("기능을 다시 켜고 시작하면 기본 리브의 허용된 훅과 연결한 앱 도구만 돌아온다",
      afterRestart.agent==="liv" && afterRestart.fetch && afterRestart.hooks.includes("resume-check") &&
      afterRestart.own && !afterRestart.other,afterRestart);
    await numbered(true);
    {
      const showAgent=()=>inT(()=>sessionAgentCapabilities.find(c=>c.name==="session_agent")
        .handler({session:id,skill:"비공개"},user,{source:"web",session:id}));
      await change("agent-b");
      const pendingView=await showAgent();
      chk("담당 교체 대기는 이전 담당과 복귀 가능 여부만 제공하고 새 안내문·스킬은 주지 않는다",
        pendingView.previous_agent===null && pendingView.can_restore_agent && !pendingView.archived &&
        pendingView.handoff_pending && !pendingView.context_md && !pendingView.skill);
      const {withTx}=await at("db/client.js");
      const {tryLockPromptChange}=await at("sessions/session-state.js");
      const busyUndo=await inT(()=>withTx(async db=>{
        if (!await tryLockPromptChange(db,id)) throw new Error("입력 잠금을 먼저 잡지 못했습니다.");
        return change("liv").then(()=>200,e=>e.body?.code);
      }));
      chk("수신이 끝나기 전에는 이전 담당으로도 되돌리지 않는다",busyUndo==="agent_busy" && !!await pendingCopy());
      await inT(()=>endSessionAssets(id));
      await sql("UPDATE org_session_state SET exited_at=now() WHERE id=$1",[id]);
      await sql("UPDATE agent SET stage='paused' WHERE key='agent-b'");
      const pausedView=await showAgent();
      chk("다시 열지 못한 새 담당이 멈춘 뒤에도 대화 소유자가 이전 담당을 볼 수 있다",
        pausedView.agent.key==="agent-b" && !pausedView.usable && pausedView.archived && pausedView.previous_agent===null &&
        pausedView.can_restore_agent && !pausedView.context_md && !pausedView.skill);
      const {requireAgentReady}=await at("agent-runtime/session-agent-handoff.js");
      const stopped=await inT(()=>requireAgentReady(id,"alpha")).then(()=>null,e=>e.body);
      chk("옛 탭으로 보관한 대화에 입력하면 초안을 유지하며 다시 열 수 있다",
        stopped?.stopped && stopped.canRevive && stopped.moved===false);
      await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES ('agent-c','다른 담당','alpha','alpha','working')");
      const deniedNew=await change("agent-c").then(()=>200,e=>e.status);
      chk("보관 중에는 이전 담당으로만 복귀할 수 있다",deniedNew===403 && !!await pendingCopy());
      await sql("UPDATE org_session_state SET superseded_by='another' WHERE id=$1",[id]);
      const deniedMoved=await change("liv").then(()=>200,e=>e.status);
      chk("이미 다른 대화로 이어진 경우에는 이전 연결을 되살릴 수 없다",deniedMoved===403 && !!await pendingCopy());
      await sql("UPDATE org_session_state SET superseded_by=NULL WHERE id=$1",[id]);
      const undo=await change();
      const kept=await inT(()=>getStored(id));
      chk("복귀는 담당만 되돌리고 보관 상태와 권한을 유지한다",
        undo.detached && !undo.handoff_pending && kept.ended && kept.agentKey==="liv" && !kept.applied.agentHandoff && !undo.context_md);
      await sql("UPDATE agent SET stage='working' WHERE key='agent-b'");
      chk("복귀를 마친 보관 세션에 일반 변경을 다시 허용하지 않는다",await change("agent-b").then(()=>false,e=>e.status===403));
    }
    {
      const {listProductsOff}=await at("apps/session-apps.js");
      const inside=async session=>inT(async()=>verifyDbToken(await mintSessionMcpToken("alpha",session)));
      const toolsOf=async session=>{const caller=await inside(session);return inT(()=>sessionToolFilter(caller));};
      const pick={apps:["project-files"]};
      await ask({session_assets:pick});
      const usual=await toolsOf(openings.at(-1).id);
      chk("설치 앱을 골라 연 새 대화에서도 켜진 기본 앱의 도구를 쓴다",
        usual("knowledge_get") && usual("project_get_v6") && usual("store_query","project-files") && !usual("store_query","other"));
      const parsed=route.parse({body:{...body,session_assets:{...pick,apps_off:["projects"]}}});
      await inT(()=>create.handler(parsed,user));
      const narrowed=openings.at(-1).id, limited=await toolsOf(narrowed);
      chk("새 대화를 열 때 끈 기본 앱만 그 대화에서 빠진다",
        limited("knowledge_get") && !limited("project_get_v6") && limited("store_query","project-files") &&
        (await inT(()=>listProductsOff(narrowed))).join()==="projects");
      const parent=await inside(narrowed);
      await inT(()=>create.handler({...body,session_assets:pick},parent,{session:narrowed}));
      const child=openings.at(-1).id;
      chk("그 대화의 AI가 연 새 대화에서도 끈 앱은 꺼져 있다",child!==narrowed && !(await toolsOf(child))("project_get_v6") &&
        (await inT(()=>listProductsOff(child))).join()==="projects");
      const total=openings.length;
      const rejected=await ask({harness:"cursor",session_assets:{apps_off:["projects"]}}).then(()=>200,e=>e.status);
      chk("대화별로 도구를 제한할 수 없는 실행 도구에서는 끈 앱을 무시하고 열지 않는다",rejected===400 && openings.length===total,rejected);
    }
  } finally {await close();}
});
