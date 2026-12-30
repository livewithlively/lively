// 세션 생성은 실제 계정·권한·도구·저장소와 등록된 노드 중계를 거친다.
// 기기에서 create를 받는 지점만 대신한다. 외부 하네스 자체의 실행 검증과는 별개다.
import "../../scripts/test-apps-root.mjs";
import { flowTest } from "../messenger/test-world.mjs";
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
    await (await at("apps/seed.js")).seedBuiltinApps(undefined,undefined,{only:["ai-session","agent-record"]});
  });

  const {add,close,OPS}=await fakeComputers({at,inT,T1});
  try {
    const node=await add("station","alpha");
    const old=await add("outdated","alpha",OPS.filter(op=>op!=="sessionAssetsV2"));
    const openings=[];
    const receive=async({input,invites})=>{
      const id=input.preissued.id;
      const [agent,stored,prefs]=await inT(()=>Promise.all([
        effectiveSessionAgentOf(id,user.userId),getStored(id),readPreferences(id,user.userId),
      ]));
      openings.push({id,agent,harness:input.harness,tools:stored?.selection?.tools,notes:prefs.values.notes,label:input.label,projectName:input.projectName,
        once:prefs.values.response,prompt:input.initialPrompt,invites,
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
  } finally {await close();}
});
