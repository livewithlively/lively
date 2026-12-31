// #7056. 관리자가 웍스의 기본 담당을 바꿔도 열려 있는 대화는 열 때의 담당으로 계속 일하고, 새 대화부터 바뀐 담당이 맡는다.
// 다시 열 때 문답을 넘기는 절차는 agent-runtime/reopen-in-place.pg-test.mjs(N64)가 실제 복원 경로로 확인한다.
import "../../scripts/test-apps-root.mjs";
import { flowTest } from "../messenger/test-world.mjs";
import { fakeComputers } from "../node/fake-computer.mjs";

await flowTest("agentchanged", async ({ chk,T1,withTenant }) => {
  const at = p => import("../../dist/"+p), inT = fn => withTenant(T1,fn);
  const {itemsPool}=await at("db/client.js"), {upsertMember}=await at("org/store/members.js");
  const {runSettingsCapabilities}=await at("capabilities/run-settings.js");
  const {sessionAgentCapabilities}=await at("capabilities/session-agent.js");
  const {effectiveSessionAgentOf,sessionAgentSection}=await at("v6/record/session-agent.js");
  const {setDefaultAgent}=await at("v6/record/default-agent-choice.js");
  const {getStored}=await at("agent-runtime/session-asset-access.js");
  const {sessionToolFilter,endSessionAssets,resumeSessionAssets}=await at("agent-runtime/session-assets.js");
  const {scheduledOpening}=await at("agent-runtime/dispatched-turn.js");
  const {followDefaultAgent}=await at("agent-runtime/session-settings.js");
  const {verifyDbToken}=await at("org/store/tokens.js");
  const {mintSessionMcpToken}=await at("terminal/profiles.js");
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
    const open=async(agent,more={})=>(await inT(()=>create.handler({node:node.id,subpath:"work",harness:"claude",
      ...(agent ? {agent_key:agent} : {}),...more},user))).session.id;
    const look=async id=>inT(async()=>{
      const tools=await sessionToolFilter(await verifyDbToken(issued.get(id)));
      return {agent:await effectiveSessionAgentOf(id,"alpha"),stored:(await getStored(id)).agentKey,knowledge:tools("knowledge_get"),project:tools("project_get_v6"),
        role:/질문에 답한다|시장을 조사한다/.exec(await sessionAgentSection(id,"alpha"))?.[0] ?? null};
    });
    const show=id=>inT(()=>sessionAgentCapabilities.find(c=>c.name==="session_agent").handler({session:id},user,{source:"web",session:id}));
    const schedule=id=>inT(()=>scheduledOpening({owner:"alpha",id,harness:"claude"},"request-"+Math.random().toString(36).slice(2))).then(()=>200,e=>e.status ?? String(e));
    const choose=(agent,was)=>inT(()=>setDefaultAgent("beta",{agent,was}));
    const follow=(id,who=user)=>inT(()=>followDefaultAgent(who,id));

    const mine=await open(), picked=await open("liv"), quiet=await open(undefined,{readOnly:true});
    chk("바꾸기 전 — 일반 대화는 리브로 열린다",(await look(mine)).agent==="liv" && !(await show(mine)).next_agent && await follow(mine)===null);
    await choose("survey","liv");
    const kept=await look(mine);
    chk("★ 기본 담당을 바꿔도 열려 있는 대화는 열 때의 담당과 도구로 계속 일한다",
      kept.agent==="liv" && kept.stored==="liv" && kept.knowledge && kept.project && kept.role==="질문에 답한다",kept);
    chk("그 대화에 예약한 요청이 전달된다",await schedule(mine)===200);
    const seen=await show(mine);
    chk("담당 창에 지금 담당과 다시 열 때 이어받을 담당을 함께 알린다",
      seen.agent.key==="liv" && seen.default===true && seen.next_agent?.key==="survey" && seen.next_agent.name==="조사 담당",seen);
    const fresh=await open(), born=await look(fresh);
    chk("새 대화는 바뀐 담당이 맡는다",born.agent==="survey" && born.stored==="survey" && born.role==="시장을 조사한다",born);
    const pinned=await show(picked);
    chk("리브를 직접 고른 대화는 다시 열어도 리브가 맡는다",pinned.agent.key==="liv" && !pinned.default && !pinned.next_agent && await follow(picked)===null,pinned);
    chk("읽기 전용 대화는 문답을 옮기지 않으므로 담당이 바뀐다고 알리지 않는다",!(await show(quiet)).next_agent && await follow(quiet)===null);

    // 컴퓨터를 옮기거나 정비가 다시 여는 것은 사람이 다시 연 것이 아니다. 같은 담당이 잇는다.
    await inT(()=>endSessionAssets(mine));
    await inT(()=>resumeSessionAssets(mine,"alpha","claude"));
    issued.set(mine,await inT(()=>mintSessionMcpToken("alpha",mine)));
    chk("정비나 컴퓨터 이동으로 다시 열면 열 때의 담당이 그대로 잇는다",(await look(mine)).agent==="liv");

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

    // 전하지 못한 말이 있으면 다음에 다시 열 때 넘긴다.
    await sql("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES($1,1,'아직 전하지 못한 말','queued')",[mine]);
    chk("전하지 못한 말이 있으면 이번에는 넘기지 않고 열 때의 담당이 잇는다",await follow(mine)===null && (await look(mine)).agent==="liv");
    await sql("DELETE FROM org_session_outbox WHERE session_id=$1",[mine]);

    // 이 사람이 새 기본 담당에게 요청할 수 없으면 열 때의 담당이 계속 맡고, 그 담당도 멈추면 본인 권한으로 이어간다.
    await choose("closed","survey");
    chk("새 기본 담당에게 요청할 수 없는 사람의 대화는 열 때의 담당이 계속 맡는다",await follow(mine)===null && (await look(mine)).agent==="liv" && !(await show(mine)).next_agent);
    const alone=await open(), plain=await look(alone);
    chk("그 사람의 새 대화는 담당 없이 본인 권한으로 열린다",plain.agent===null && plain.stored===null && plain.knowledge && plain.project,plain);
    await choose("survey","closed");
    await sql("UPDATE agent SET stage='retired' WHERE key='liv'");
    const left=await look(mine), leftView=await show(mine);
    chk("★ 종전 담당이 물러나도 열려 있는 대화의 도구는 이어지고 담당의 역할만 빠진다",
      left.agent===null && left.knowledge && left.project && left.role===null && leftView.usable===false && leftView.next_agent?.key==="survey",{left,leftView});
    chk("그 대화에 예약한 요청도 전달된다",await schedule(mine)===200);
    chk("다시 열면 바뀐 담당에게 넘긴다",!!await follow(mine) && (await inT(()=>getStored(mine))).agentKey==="survey");
  } finally { await close(); }
});
