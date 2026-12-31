// #7056. 관리자가 웍스의 기본 담당을 바꿔도 이미 연 대화는 지금까지의 담당이 계속 일하고, 새 대화부터 바뀐 담당이 맡는다.
// 다시 열 때 문답을 넘기는 절차는 agent-runtime/reopen-in-place.pg-test.mjs(N65~N68)가 실제 복원 경로로 확인한다.
import "../../scripts/test-apps-root.mjs";
import { flowTest } from "../messenger/test-world.mjs";
import { fakeComputers } from "../node/fake-computer.mjs";

await flowTest("agentchanged", async ({ chk,T1,withTenant,owner }) => {
  const at = p => import("../../dist/"+p), inT = fn => withTenant(T1,fn);
  const {itemsPool}=await at("db/client.js"), {upsertMember}=await at("org/store/members.js");
  const {runSettingsCapabilities}=await at("capabilities/run-settings.js");
  const {sessionAgentCapabilities}=await at("capabilities/session-agent.js");
  const {effectiveSessionAgentOf,sessionAgentSection,keepsSessionSelection,carrySessionAgents,carryHeldAgent,detachSessionAgent}=await at("v6/record/session-agent.js");
  const {setDefaultAgent}=await at("v6/record/default-agent-choice.js");
  const {getStored}=await at("agent-runtime/session-asset-access.js");
  const {sessionToolFilter,endSessionAssets,resumeSessionAssets}=await at("agent-runtime/session-assets.js");
  const {scheduledOpening}=await at("agent-runtime/dispatched-turn.js");
  const {followDefaultAgent,currentSessionSettings,updateSessionSettings}=await at("agent-runtime/session-settings.js");
  const {openConversationSession}=await at("terminal/opening.js");
  const {verifyDbToken}=await at("org/store/tokens.js");
  const {mintSessionMcpToken,mintSessionHookToken}=await at("terminal/profiles.js");
  const {currentTenant}=await at("org/tenant-context.js");
  (await at("terminal/catalog.js")).installTenantSlugResolver(()=>currentTenant()?.slug ?? null);

  const scopes=["items","context","memory"], user={userId:"alpha",email:"alpha@example.test",scopes,projects:[],tokenSource:"session"};
  const sql=(s,p=[])=>inT(async()=> (await itemsPool.query(s,p)).rows);
  await inT(async()=>{
    for(const id of ["alpha","beta"]) await upsertMember({id,display_name:id,state:"active",scopes,
      identities:[{system:"lvly_account",external_id:"changed-"+id}]},"test");
    await itemsPool.query("INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING");
    await itemsPool.query(`INSERT INTO agent(key,name,sponsor_member,created_by,stage,charter_md) VALUES
      ('liv','리브','beta','beta','working','질문에 답한다'),('survey','조사 담당','beta','beta','working','시장을 조사한다'),
      ('closed','비공개 담당','beta','beta','working','제한된 일을 한다')`);
    await itemsPool.query(`UPDATE agent SET requesters='[{"kind":"member","id":"beta"}]'::jsonb WHERE key='closed'`);
    await itemsPool.query("INSERT INTO agent_default(id,agent_id,source,set_by) SELECT 1,id,'created','beta' FROM agent WHERE key='liv'");
    await (await at("apps/seed.js")).seedBuiltinApps(undefined,undefined,{only:["ai-session","agent-record","projects","company-brain"]});
  });
  const {add,close}=await fakeComputers({at,inT,T1});
  try {
    const node=await add("station","alpha"), issued=new Map();
    node.onCreate=async({input})=>{
      issued.set(input.preissued.id,input.preissued.mcpToken);
      return {id:input.preissued.id,owner:"alpha",dir:"/work",harness:input.harness,label:"제목",flags:{},created:Math.floor(Date.now()/1000)};
    };
    const create=runSettingsCapabilities.find(c=>c.name==="session_create");
    const heard=async id=>{ await sql("UPDATE org_session_state SET claude_session_id=gen_random_uuid() WHERE id=$1",[id]); return id; };
    /** 하네스는 뜨면서 대화 번호를 알린다. silent는 번호를 아직 알리지 않은 대화다. */
    const open=async(agent,{silent,...more}={})=>{
      const {id}=(await inT(()=>create.handler({node:node.id,subpath:"work",harness:"claude",...(agent ? {agent_key:agent} : {}),...more},user))).session;
      return silent ? id : heard(id);
    };
    const look=async id=>inT(async()=>{
      const tools=await sessionToolFilter(await verifyDbToken(issued.get(id))), row=await getStored(id);
      return {agent:await effectiveSessionAgentOf(id,"alpha"),stored:row?.agentKey ?? null,saved:!!row,knowledge:tools("knowledge_get"),project:tools("project_get_v6"),
        role:/질문에 답한다|시장을 조사한다/.exec(await sessionAgentSection(id,"alpha"))?.[0] ?? null};
    });
    const show=id=>inT(()=>sessionAgentCapabilities.find(c=>c.name==="session_agent").handler({session:id},user,{source:"web",session:id}));
    const schedule=id=>inT(()=>scheduledOpening({owner:"alpha",id,harness:"claude"},"request-"+Math.random().toString(36).slice(2))).then(()=>200,e=>e.status ?? String(e));
    const choose=(agent,was)=>inT(()=>setDefaultAgent("beta",{agent,was}));
    const follow=(id,who=user)=>inT(()=>followDefaultAgent(who,id));

    const stage=(key,value)=>sql("UPDATE agent SET stage=$2 WHERE key=$1",[key,value]);
    const heldIn=async id=>(await sql("SELECT held_agent FROM org_session_state WHERE id=$1",[id]))[0]?.held_agent ?? null;
    /** 스킬을 고른 대화는 담당을 실행 설정과 함께 저장한다. 고른 것이 없는 대화는 저장하지 않는다. */
    const chosen={session_assets:{skills:[]}};
    /** 이 대화를 이어 새 번호로 연다(복제 · AI 바꾸기와 같은 입구). */
    const copy=async from=>{
      const id="box-alpha-"+Math.random().toString(16).slice(2,10);
      const preissued={id,mcpToken:await inT(()=>mintSessionMcpToken("alpha",id)),hookToken:await inT(()=>mintSessionHookToken("alpha",id))};
      issued.set(id,preissued.mcpToken);
      await inT(()=>openConversationSession({harness:"claude",kind:"human",preissued},"alpha",node.id,async()=>{
        await itemsPool.query("INSERT INTO org_session_state(id,owner,harness,dir,created) VALUES($1,'alpha','claude','/work',1)",[id]); return {id};
      },async()=>{},"web",from));
      await inT(()=>carrySessionAgents(from,id)); // 노드에서 연 대화는 부르는 쪽이 상태를 적은 뒤에 담당을 넘긴다
      return id;
    };

    const mine=await open(undefined,chosen), picked=await open("liv",chosen), quiet=await open(undefined,{readOnly:true}), silent=await open(undefined,{silent:true});
    const old=await open(), oldPicked=await open("liv"), grok=await open(undefined,{harness:"grok"});
    // 담당이 멈춘 동안 담당 없이 열렸다가 담당이 돌아온 대화.
    await stage("liv","paused");
    const joined=await open(undefined,chosen);
    await stage("liv","working");
    // 라이블리 밖의 터미널에서 직접 연 대화.
    await sql("INSERT INTO org_session_state(id,owner,harness,dir,created,discovered) VALUES('box-alpha-direct01','alpha','claude','/work',1,true)");
    chk("바꾸기 전 — 일반 대화는 리브로 열린다",(await look(mine)).agent==="liv" && !(await show(mine)).next_agent && await follow(mine)===null);
    chk("바꾸기 전 — 실행 설정을 저장하지 않은 대화와 담당 없이 열린 대화도 리브가 맡는다",
      !(await look(old)).saved && !(await look(grok)).saved && (await look(joined)).stored===null &&
      (await Promise.all([old,grok,joined,"box-alpha-direct01"].map(id=>inT(()=>effectiveSessionAgentOf(id,"alpha"))))).every(a=>a==="liv"));

    // 새 판이 표를 고치기 전에는 누가 맡던 대화인지 적을 수 없다. 적지 못한 채 바꾸지 않는다.
    await owner("ALTER TABLE org_session_state RENAME COLUMN held_agent TO held_agent_later");
    const early=await choose("survey","liv").then(()=>null,e=>e);
    chk("★ 표를 고치기 전에는 기본 담당을 바꾸지 않고 잠시 뒤 다시 하라고 답한다",early?.status===503 &&
      (await sql("SELECT a.key FROM agent_default d JOIN agent a ON a.id=d.agent_id"))[0].key==="liv" && (await look(old)).agent==="liv",early?.message);
    await owner("ALTER TABLE org_session_state RENAME COLUMN held_agent_later TO held_agent");

    await choose("survey","liv");
    const kept=await look(mine);
    chk("★ 기본 담당을 바꿔도 열려 있는 대화는 열 때의 담당과 도구로 계속 일한다",
      kept.agent==="liv" && kept.stored==="liv" && kept.knowledge && kept.project && kept.role==="질문에 답한다",kept);
    chk("그 대화에 예약한 요청이 전달된다",await schedule(mine)===200);
    const seen=await show(mine);
    chk("담당 창에 지금 담당과 다시 열 때 이어받을 담당을 함께 알린다",
      seen.agent.key==="liv" && seen.default===true && seen.next_agent?.key==="survey" && seen.next_agent.name==="조사 담당",seen);
    const oldNow=await look(old), oldView=await show(old);
    chk("★ 실행 설정을 저장하지 않은 대화도 리브가 계속 맡고 다시 열 때 이어받을 담당을 알린다",
      oldNow.agent==="liv" && oldNow.role==="질문에 답한다" && oldNow.knowledge && oldView.agent.key==="liv" && oldView.default===true && oldView.next_agent?.key==="survey",{oldNow,oldView});
    const joinedNow=await look(joined);
    chk("★ 담당 없이 열렸다가 리브가 맡은 대화도 리브가 계속 맡는다",joinedNow.agent==="liv" && joinedNow.stored===null && joinedNow.role==="질문에 답한다" && joinedNow.project,joinedNow);
    const grokNow=await look(grok), grokView=await show(grok);
    chk("★ 문답만 넘길 수 없는 하네스의 대화도 리브가 계속 맡고 담당이 바뀐다고 알리지 않는다",
      grokNow.agent==="liv" && grokNow.role==="질문에 답한다" && !grokView.next_agent && await follow(grok)===null,{grokNow,grokView});
    const silentNow=await look(silent);
    chk("★ 대화 번호를 알리지 않은 대화도 리브가 계속 맡고, 문답을 찾아갈 수 없으므로 담당이 바뀐다고 알리지 않는다",
      silentNow.agent==="liv" && !(await show(silent)).next_agent && await follow(silent)===null && (await heard(silent),(await show(silent)).next_agent?.key==="survey"),silentNow);
    chk("터미널에서 직접 연 대화는 다음 요청부터 바뀐 담당이 맡는다",
      await inT(()=>effectiveSessionAgentOf("box-alpha-direct01","alpha"))==="survey" && await heldIn("box-alpha-direct01")===null);
    chk("담당을 직접 고른 대화에는 기본 담당을 적지 않는다",(await look(oldPicked)).agent==="liv" && await heldIn(oldPicked)===null && await heldIn(old)==="liv");
    await inT(()=>detachSessionAgent(oldPicked,"alpha"));
    chk("그래서 직접 고른 담당을 떼면 지금의 기본 담당을 따른다",(await look(oldPicked)).agent==="survey");
    const born=await look(await open(undefined,chosen)), light=await look(await open());
    chk("새 대화는 바뀐 담당이 맡는다",[born,light].every(v=>v.agent==="survey" && v.role==="시장을 조사한다") && born.stored==="survey" && !light.saved,{born,light});
    const pinned=await show(picked);
    chk("리브를 직접 고른 대화는 다시 열어도 리브가 맡는다",pinned.agent.key==="liv" && !pinned.default && !pinned.next_agent && await follow(picked)===null,pinned);
    chk("읽기 전용 대화는 문답을 옮기지 않으므로 담당이 바뀐다고 알리지 않는다",!(await show(quiet)).next_agent && await follow(quiet)===null);

    // 컴퓨터를 옮기거나 정비가 다시 여는 것은 사람이 다시 연 것이 아니다. 같은 담당이 잇는다.
    await inT(()=>endSessionAssets(mine));
    await inT(()=>resumeSessionAssets(mine,"alpha","claude"));
    issued.set(mine,await inT(()=>mintSessionMcpToken("alpha",mine)));
    chk("정비나 컴퓨터 이동으로 다시 열면 열 때의 담당이 그대로 잇는다",(await look(mine)).agent==="liv");
    chk("★ 고른 것이 없는 대화는 범위 없이 다시 열리고 열 때의 담당이 그대로 잇는다",
      await inT(()=>resumeSessionAssets(old,"alpha","claude"))===undefined && !(await look(old)).saved && (await look(old)).agent==="liv");

    // 이어 연 대화는 원래 대화의 담당이 잇는다. 그사이 바뀐 기본 담당에게 원문을 넘기지 않는다.
    const twin=await copy(mine), twinNow=await look(twin);
    chk("★ 대화를 복제하면 원래 대화를 맡은 리브가 이어 맡는다",twinNow.agent==="liv" && twinNow.stored==="liv" && twinNow.role==="질문에 답한다",twinNow);
    const oldTwin=await copy(old), oldTwinNow=await look(oldTwin);
    chk("★ 실행 설정을 저장하지 않은 대화를 복제해도 리브가 이어 맡고 새 대화에도 저장하지 않는다",oldTwinNow.agent==="liv" && oldTwinNow.role==="질문에 답한다" && !oldTwinNow.saved,oldTwinNow);
    await sql("INSERT INTO org_session_state(id,owner,harness,dir,created) VALUES('box-alpha-moved001','alpha','claude','/work',1),('box-alpha-moved002','beta','claude','/work',1)");
    await inT(async()=>{ await carrySessionAgents(old,"box-alpha-moved001"); await carrySessionAgents(old,"box-alpha-moved002"); });
    chk("★ 새 번호로 다시 연 대화도 리브가 맡고, 주인이 다른 대화에는 넘기지 않는다",
      await heldIn("box-alpha-moved001")==="liv" && await inT(()=>effectiveSessionAgentOf("box-alpha-moved001","alpha"))==="liv" && await heldIn("box-alpha-moved002")===null);

    // 중앙의 복원은 새 번호의 행이 서기 전에 붙인 앱과 담당을 넘긴다. 적을 자리가 없던 담당은 행이 선 자리에서 적는다.
    await inT(()=>carrySessionAgents(old,"box-alpha-moved003"));
    await sql("INSERT INTO org_session_state(id,owner,harness,dir,created) VALUES('box-alpha-moved003','alpha','claude','/work',1)");
    const noRow=await heldIn("box-alpha-moved003");
    await inT(()=>carryHeldAgent(old,"box-alpha-moved003"));
    chk("새 번호의 행이 선 뒤에 맡아 온 담당을 적는다",noRow===null && await heldIn("box-alpha-moved003")==="liv");

    // 문답을 넘길 준비와 되돌리기.
    const ai=await follow(mine,{...user,sessionCredential:{sessionId:mine}});
    chk("대화 안의 AI 는 담당을 넘기지 못한다",ai===null && (await look(mine)).stored==="liv");
    const undo=await follow(mine), waiting=await inT(()=>getStored(mine));
    chk("대화를 연 사람이 다시 열면 바뀐 담당에게 문답을 넘길 준비를 한다",
      !!undo && waiting.agentKey==="survey" && waiting.applied.agentHandoff.from==="liv" && waiting.applied.agentHandoff.followedDefault===true,waiting);
    const undone=await inT(undo), back=await look(mine);
    chk("★ 문답을 옮기지 못하면 준비를 되돌리고 열 때의 담당과 도구로 돌아온다",
      undone===true && back.agent==="liv" && back.stored==="liv" && back.knowledge && back.project && !(await inT(()=>getStored(mine))).applied.agentHandoff,back);
    chk("되돌린 준비를 한 번 더 되돌리지 않는다",await inT(undo)===false);
    const oldUndo=await follow(old), oldWaiting=await inT(()=>getStored(old));
    chk("★ 실행 설정을 저장하지 않은 대화도 다시 열면 바뀐 담당에게 넘길 준비를 한다",
      !!oldUndo && oldWaiting.agentKey==="survey" && oldWaiting.applied.agentHandoff.from==="liv",oldWaiting);
    const oldUndone=await inT(oldUndo), oldBack=await look(old);
    chk("넘기지 못하면 저장한 설정을 지우고 리브로 돌아온다",oldUndone===true && !oldBack.saved && oldBack.agent==="liv",oldBack);

    // 꺼진 대화에 쌓인 말은 다시 연 담당이 받는다. 전하는 중인 말은 누가 받았는지 알 수 없으므로 이번에는 넘기지 않는다.
    await sql("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES($1,1,'아직 전하지 않은 말','queued')",[mine]);
    const queued=await follow(mine);
    chk("★ 아직 보내지 않은 말이 있어도 바뀐 담당에게 넘긴다",!!queued && await inT(queued)===true && (await look(mine)).agent==="liv");
    await sql("UPDATE org_session_outbox SET status='sending' WHERE session_id=$1",[mine]);
    chk("전하는 중인 말이 있으면 이번에는 넘기지 않고 지금까지의 담당이 잇는다",await follow(mine)===null && (await look(mine)).agent==="liv");
    await sql("DELETE FROM org_session_outbox WHERE session_id=$1",[mine]);

    // 이 사람이 새 기본 담당에게 요청할 수 없으면 열 때의 담당이 계속 맡고, 그 담당도 멈추면 본인 권한으로 이어간다.
    await choose("closed","survey");
    chk("새 기본 담당에게 요청할 수 없는 사람의 대화는 열 때의 담당이 계속 맡는다",await follow(mine)===null && (await look(mine)).agent==="liv" && !(await show(mine)).next_agent);
    const alone=await open(), plain=await look(alone);
    chk("그 사람의 새 대화는 담당 없이 본인 권한으로 열린다",plain.agent===null && plain.stored===null && plain.knowledge && plain.project,plain);
    await choose("survey","closed");

    // 맡은 담당이 멈춘 동안 정비가 다시 열거나 설정을 고쳐도 그 대화는 그 담당의 것이다.
    await stage("liv","paused");
    const pausedTwin=await copy(mine), pausedRow=await inT(()=>getStored(pausedTwin));
    chk("★ 맡은 담당이 멈춘 대화를 복제하면 담당 없이 열고 바뀐 기본 담당에게 넘기지 않는다",
      (await look(pausedTwin)).agent===null && pausedRow.agentKey===null && pausedRow.applied.heldBy==="liv",pausedRow);
    const oldPausedTwin=await copy(old), oldPausedNow=await look(oldPausedTwin);
    chk("★ 고른 것이 없는 대화를 복제해도 바뀐 기본 담당에게 넘기지 않고 도구가 이어진다",
      oldPausedNow.agent===null && oldPausedNow.role===null && !oldPausedNow.saved && oldPausedNow.knowledge && oldPausedNow.project,oldPausedNow);
    await inT(()=>endSessionAssets(joined));
    await inT(()=>resumeSessionAssets(joined,"alpha","claude"));
    issued.set(joined,await inT(()=>mintSessionMcpToken("alpha",joined)));
    await inT(()=>endSessionAssets(twin));
    await inT(()=>resumeSessionAssets(twin,"alpha","claude"));
    issued.set(twin,await inT(()=>mintSessionMcpToken("alpha",twin)));
    for (const [id,name] of [[joined,"담당 없이 열렸던 대화"],[twin,"리브로 열었던 대화"]]) {
      const now=await look(id), row=await inT(()=>getStored(id));
      chk("★ "+name+" · 멈춘 동안 정비가 다시 열어도 바뀐 기본 담당에게 넘어가지 않고 도구가 이어진다",
        now.agent===null && now.role===null && now.knowledge && now.project && row.agentKey===null && row.applied.heldBy==="liv" && await inT(()=>keepsSessionSelection(id,"alpha",row.agentKey)),{now,row});
    }
    const {view}=await inT(()=>currentSessionSettings(user,twin));
    await inT(()=>updateSessionSettings(user,{session_id:twin,revision:view.revision,session_assets:{skills:[]}}));
    const edited=await inT(()=>getStored(twin));
    chk("멈춘 동안 대화 설정을 고쳐도 맡은 담당은 그대로다",edited.applied.heldBy==="liv" && Array.isArray(edited.selection.skills),edited);
    await stage("liv","working");
    chk("★ 담당이 돌아오면 같은 대화를 이어 맡는다",(await Promise.all([joined,twin,pausedTwin,old,oldPausedTwin].map(look))).every(v=>v.agent==="liv" && v.role==="질문에 답한다"));
    await inT(()=>endSessionAssets(twin));
    await inT(()=>resumeSessionAssets(twin,"alpha","claude"));
    const restored=await inT(()=>getStored(twin));
    chk("돌아온 뒤 다시 열면 그 담당으로 저장한다",restored.agentKey==="liv" && !restored.applied.heldBy,restored);

    await stage("liv","retired");
    const left=await look(mine), leftView=await show(mine);
    chk("★ 종전 담당이 물러나도 열려 있는 대화의 도구는 이어지고 담당의 역할만 빠진다",
      left.agent===null && left.knowledge && left.project && left.role===null && leftView.usable===false && leftView.next_agent?.key==="survey",{left,leftView});
    chk("그 대화에 예약한 요청도 전달된다",await schedule(mine)===200);
    chk("다시 열면 바뀐 담당에게 넘긴다",!!await follow(mine) && (await inT(()=>getStored(mine))).agentKey==="survey");
  } finally { await close(); }
});
