// #6933. 일반 대화는 기본 담당을 따라 연다. 관리자가 그 담당을 멈추거나 담당 기능을 꺼도 열린 대화의 도구와 예약은 본인 권한으로 이어져야 한다.
// 실제 생성, 세션 자격, 도구 판정, 다시 열기를 거친다. 기기에서 create를 받는 지점만 대신한다.
import "../../scripts/test-apps-root.mjs";
import { flowTest } from "../messenger/test-world.mjs";
import { fakeComputers } from "../node/fake-computer.mjs";

await flowTest("agentpaused", async ({ chk,T1,withTenant }) => {
  const at = p => import("../../dist/"+p), inT = fn => withTenant(T1,fn);
  const {itemsPool}=await at("db/client.js"), {upsertMember}=await at("org/store/members.js");
  const {runSettingsCapabilities}=await at("capabilities/run-settings.js");
  const {effectiveSessionAgentOf,sessionAgentSection}=await at("v6/record/session-agent.js");
  const {getStored}=await at("agent-runtime/session-asset-access.js");
  const {sessionToolFilter,sessionHooks,endSessionAssets,resumeSessionAssets}=await at("agent-runtime/session-assets.js");
  const {scheduledOpening}=await at("agent-runtime/dispatched-turn.js");
  const {setAgentRecordEnabled}=await at("v6/record/enabled.js");
  const {setHarnessRule}=await at("org/store/harness-rules.js");
  const {sha256}=await at("org/store/audit.js");
  const {agentAppsForAdmin,setAgentApp}=await at("apps/agent-assignment.js");
  const {verifyDbToken}=await at("org/store/tokens.js");
  const {mintSessionHookToken,mintSessionMcpToken}=await at("terminal/profiles.js");
  const {currentTenant}=await at("org/tenant-context.js");
  (await at("terminal/catalog.js")).installTenantSlugResolver(()=>currentTenant()?.slug ?? null);

  const scopes=["items","context","memory"], user={userId:"alpha",email:"alpha@example.test",scopes,projects:[],tokenSource:"session"};
  const sql=(s,p=[])=>inT(async()=> (await itemsPool.query(s,p)).rows);
  await inT(async()=>{
    for(const id of ["alpha","beta"]) await upsertMember({id,display_name:id,state:"active",scopes,
      identities:[{system:"lvly_account",external_id:"paused-"+id}]},"test");
    await itemsPool.query("INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING");
    for (const [id,name] of [["liv-member","리브"],["survey-member","조사 담당"]]) await upsertMember({id,display_name:name,state:"active",kind:"agent",scopes,identities:[]},"test");
    await itemsPool.query(`INSERT INTO agent(key,name,sponsor_member,created_by,stage,member_id) VALUES
      ('liv','리브','beta','beta','working','liv-member'),('survey','조사 담당','alpha','alpha','working','survey-member')`);
    await itemsPool.query("INSERT INTO agent_default(id,agent_id,source,set_by) SELECT 1,id,'created','beta' FROM agent WHERE key='liv'");
    await (await at("apps/seed.js")).seedBuiltinApps(undefined,undefined,{only:["ai-session","agent-record","projects","company-brain"]});
    // 모두가 받는 훅 하나와, 리브에게만 꼭 실리게 한 훅 하나.
    const code="process.exit(0)";
    for (const [id,agent] of [["everyone",null],["liv-only","liv"]]) await itemsPool.query(`INSERT INTO org_hook
      (id,label,event,harness,source_code,content_hash,enabled,version,agent_key) VALUES($1,$1,'PreToolUse','all',$2,$3,true,1,$4)`,[id,code,sha256(code),agent]);
    await setHarnessRule({kind:"hook",id:"liv-only",subject:{kind:"agent",id:"liv"}},"require",null,{actor:"beta",source:"web"});
  });

  const {add,close}=await fakeComputers({at,inT,T1});
  try {
    const node=await add("station","alpha");
    const issued=new Map();
    node.onCreate=async({input})=>{
      issued.set(input.preissued.id,{...input.preissued,scope:input.assetScope});
      return {id:input.preissued.id,owner:"alpha",dir:"/work",harness:input.harness,label:"제목",flags:{},created:Math.floor(Date.now()/1000)};
    };
    const create=runSettingsCapabilities.find(c=>c.name==="session_create");
    const open=async(agent,more={})=>(await inT(()=>create.handler({node:node.id,subpath:"work",harness:"claude",
      ...(agent ? {agent_key:agent} : {}),...more},user))).session.id;
    const code=fn=>inT(fn).then(()=>200,e=>e.status ?? String(e));
    /** 그 대화가 지금 받는 것. 자격은 대화를 열 때 받은 것을 그대로 쓴다. */
    const look=async id=>{
      const {mcpToken,hookToken,scope}=issued.get(id);
      return inT(async()=>{
        const [mcp,hook]=await Promise.all([verifyDbToken(mcpToken),verifyDbToken(hookToken)]);
        const [tools,routes]=await Promise.all([sessionToolFilter(mcp),sessionToolFilter(hook,"rest","org_runner_hooks")]);
        const delivered=await sessionHooks(hook,{sessionId:id,harness:"claude",...(scope ? {runId:scope.runId,revision:scope.revision} : {})})
          .then(r=>r.hooks.map(h=>h.id).filter(h=>["everyone","liv-only"].includes(h)).join(),e=>e.status);
        return {agent:await effectiveSessionAgentOf(id,"alpha"),asset:(await getStored(id))?.agentKey ?? null,knowledge:tools("knowledge_get"),
          project:tools("project_get_v6"),start:routes("org_runner_hooks"),hooks:delivered,text:await sessionAgentSection(id,"alpha")};
      });
    };
    const schedule=id=>code(()=>scheduledOpening({owner:"alpha",id,harness:"claude"},"request-"+Math.random().toString(36).slice(2)));
    const stage=(key,value)=>sql("UPDATE agent SET stage=$2 WHERE key=$1",[key,value]);
    const relation=value=>sql("UPDATE agent SET requesters=$1::jsonb WHERE key='liv'",[JSON.stringify(value)]);
    const toggle=on=>inT(()=>setAgentRecordEnabled(on,"beta","test"));
    const works=v=>v.knowledge && v.project && v.start;

    // 리브의 대화에는 꼭 실행할 훅이 있어 실행 설정을 저장한다. 조사 담당의 대화는 스킬을 고른 것만 저장한다.
    const mine=await open(), picked=await open("survey"), chosen=await open("survey",{session_assets:{skills:[]}});
    const before=await look(mine);
    chk("일반 대화는 기본 담당 리브로 열리고 리브의 필수 훅까지 받는다",
      before.agent==="liv" && before.asset==="liv" && works(before) && before.hooks==="everyone,liv-only" && before.text,before);
    for (const id of [picked,chosen]) chk("고른 담당의 대화에는 리브의 훅이 실리지 않는다",(await look(id)).hooks==="everyone");
    chk("고른 것이 없는 대화는 실행 설정을 저장하지 않는다",!(await inT(()=>getStored(picked))) && (await look(chosen)).asset==="survey");

    for (const [name,stop,back] of [
      ["리브를 멈춤",()=>stage("liv","paused"),()=>stage("liv","working")],
      ["나를 요청할 수 있는 사람에서 뺌",()=>relation([{kind:"member",id:"beta"}]),()=>relation([{kind:"all"}])],
      ["담당 기능을 끔",()=>toggle(false),()=>toggle(true)],
    ]) {
      await stop();
      const during=await look(mine), sent=await schedule(mine);
      chk(name+" · 열린 대화의 도구와 시작 보고가 이어진다",during.agent===null && works(during),during);
      chk(name+" · 담당의 역할과 기억은 싣지 않는다",!during.text,during);
      chk(name+" · 그 대화에 예약한 요청이 전달된다",sent===200,sent);
      await back();
      const after=await look(mine);
      chk(name+" · 되돌리면 같은 대화를 리브가 이어서 맡는다",after.agent==="liv" && works(after) && after.hooks==="everyone,liv-only",after);
    }

    // 직접 고른 담당이 멈추면 그 담당과 함께 고른 도구를 계속 쓰지 않는다. 고른 것이 없는 대화는 본인 권한으로 이어지고 담당의 일만 멈춘다.
    // 기능 전체를 끄면 다시 고를 자리가 없으므로 본인 대화로 이어간다.
    await inT(async()=>{
      const {revision,apps}=await agentAppsForAdmin("survey"), app=apps.find(a=>a.id==="projects");
      await setAgentApp("survey",{app:"projects",revision,release:app.release,allow:false,reason:"프로젝트는 맡기지 않는다."},"beta");
    });
    await stage("survey","paused");
    const halted=await look(chosen), held=await schedule(chosen);
    chk("직접 고른 담당이 멈추면 도구를 고른 대화의 도구와 예약을 거절한다",!halted.knowledge && !halted.start && held===409,{halted,held});
    const usual=await look(picked), waiting=await schedule(picked);
    chk("★ 고른 것이 없는 대화는 직접 고른 담당이 멈춰도 도구와 훅이 본인 권한으로 이어지고, 그 담당에서 뺀 앱은 계속 빠진다",
      usual.agent===null && usual.knowledge && usual.start && usual.hooks==="everyone" && !usual.project,usual);
    chk("그 대화에는 담당이 일하지 않는다고 알리고 예약한 요청은 보류한다",/지금 일하지 않는다/.test(usual.text) && waiting===409,{text:usual.text.slice(0,80),waiting});
    await stage("survey","working");
    await inT(async()=>{
      const {revision,apps}=await agentAppsForAdmin("survey"), app=apps.find(a=>a.id==="projects");
      await setAgentApp("survey",{app:"projects",revision,release:app.release,allow:false,inherit:true,reason:"다시 맡긴다."},"beta");
    });
    await toggle(false);
    for (const id of [picked,chosen]) {
      const alone=await look(id), delivered=await schedule(id);
      chk("담당 기능을 끈 웍스에서는 담당을 골랐던 대화도 본인 권한으로 이어진다",alone.agent===null && works(alone) && delivered===200,{alone,delivered});
    }
    await toggle(true);
    for (const id of [picked,chosen]) chk("기능을 다시 켜면 골랐던 담당으로 돌아온다",(await look(id)).agent==="survey");

    // 리브에게만 필수인 훅은 리브가 없을 때 받을 수 없다. 다시 열면 담당 없이 판정해 그 훅을 요구하지 않는다.
    const reopen=async id=>inT(async()=>{
      await endSessionAssets(id);
      const scope=await resumeSessionAssets(id,"alpha","claude");
      issued.set(id,{id,scope,mcpToken:await mintSessionMcpToken("alpha",id),hookToken:await mintSessionHookToken("alpha",id)});
      return scope;
    });
    await stage("liv","paused");
    const scope=await reopen(mine), opened=await look(mine);
    chk("리브가 멈춘 동안 다시 열면 담당 없이 열리고 리브의 필수 훅을 요구하지 않는다",
      opened.asset===null && works(opened) && opened.hooks==="everyone" && scope===undefined,{opened,scope});

    // 담당 없이 연 대화에 리브가 돌아와도 도구가 끊기지 않는다. 그때부터는 리브에게서 뺀 앱도 빠진다.
    await stage("liv","working");
    const joined=await look(mine);
    chk("담당 없이 연 대화는 리브가 돌아와도 도구를 그대로 쓰고 리브의 훅까지 받는다",joined.agent==="liv" && joined.asset===null && works(joined) && joined.hooks==="everyone,liv-only",joined);
    chk("돌아온 뒤에도 그 대화에 예약한 요청이 전달된다",await schedule(mine)===200);
    await inT(async()=>{
      const {revision,apps}=await agentAppsForAdmin("liv"), app=apps.find(a=>a.id==="projects");
      await setAgentApp("liv",{app:"projects",revision,release:app.release,allow:false,reason:"프로젝트는 맡기지 않는다."},"beta");
    });
    const narrowed=await look(mine);
    chk("리브에게서 뺀 앱은 담당 없이 연 대화에서도 리브가 맡는 동안 쓰지 않는다",narrowed.knowledge && !narrowed.project,narrowed);
    await reopen(mine);
    const again=await look(mine);
    chk("다시 열면 리브로 열리고 리브의 필수 훅을 받는다",again.asset==="liv" && again.knowledge && !again.project && again.hooks==="everyone,liv-only",again);
  } finally { await close(); }
});
