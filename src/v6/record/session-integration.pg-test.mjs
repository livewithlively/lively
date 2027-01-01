// 같은 사람이 연 두 대화에서 앱 설치·연결·자격·실행을 구분한다.
// 실행 컴퓨터와 설치 앱의 마지막 처리만 대역으로 두고 실제 토큰과 두 호출 경로를 사용한다.
import "../../../scripts/test-apps-root.mjs";
import { createHash } from "node:crypto";
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("app_session_integration", async w => {
  const { W1, W2, sql, chk, attempt, define, inW, scopes, callIt, rest, mcp, mintToken, verifyDbToken } = w;
  const { appCapabilities } = await import(D + "/capabilities/apps.js");
  const { registerAppMcpExecutor } = await import(D + "/apps/app-mcp-executors.js");
  const { openConversationSession } = await import(D + "/terminal/opening.js");
  const { mintSessionHookToken, mintSessionMcpToken } = await import(D + "/terminal/profiles.js");
  const { sessionProjectContext } = await import(D + "/terminal/session-project-routes.js");
  const { sessionHooks, endSessionAssets, resumeSessionAssets } = await import(D + "/agent-runtime/session-assets.js");
  const { setAgileEnabled } = await import(D + "/v6/record/enabled.js");
  const member = "u1", app = "minutes", hookId = "minutes-check", skillId = "minutes-write";
  const code = "process.exit(0)", bodyHash = createHash("sha256").update(code).digest("hex");
  const viewer = id => ({ userId:id, email:id+"@example.test", scopes:[...scopes,...(id==="boss"?["admin","runtime"]:[])] });
  const capability = (id, name, data) => appCapabilities.find(c=>c.name===name).handler(data,viewer(id),{source:"mcp"});
  const executed = [];
  const unregister = registerAppMcpExecutor({ kind:"minutesqa", call:async c => {
    executed.push({ name:c.tool.name, member:c.caller.userId, session:c.caller.session });
    return {data:{result:"회의 결정 두 건"}};
  } });
  try {
    const manifest = { id:app, version:"1.0.0",title:"회의 기록",
      mcp_tools:[{name:"minutes_find",level:"L0",description:"결정 사항을 찾습니다.",run:{kind:"minutesqa"}}],
      provides:{ hooks:[{key:hookId,title:"회의 기록 형식 확인",version:1,content_hash:bodyHash}] } };
    await define(W1,{key:"minutes-editor",name:"정리 담당",sponsor_member:"sp",charter_md:"조치 사항과 담당을 요약합니다.",
      instructions_md:"회의마다 합의한 내용을 먼저 적습니다.",requesters:[{kind:"all"}]});
    await inW(W1,async()=>{
      await setAgileEnabled(true,"boss","pgt");
      await capability("boss","org_app_install",{source:{kind:"inline",files:[{path:"lively-app.json",content:JSON.stringify(manifest)}]}});
      await capability(member,"me_app_grant",{app_id:app});
    });
    // 관리자가 지정한 훅, 사람이 검토한 파일. 앱의 임의 실행 코드를 설치·실행하지 않는다.
    await sql(W1,`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled,version,app_id,app_enabled,app_installed_at)
      SELECT $1,$1,'PreToolUse','all',$2,$3,false,1,id,true,installed_at FROM org_app WHERE id=$4`,[hookId,code,bodyHash,app]);
    await sql(W1,`INSERT INTO org_harness_asset(id,description,harness,body,content_hash)
      VALUES ($1,'회의 기록 작성','all','이번 회의의 결정을 표에 씁니다.','v1')`,[skillId]);
    await sql(W1,"INSERT INTO org_app_component(app_id,kind,ref,orig_name) VALUES($1,'harness_asset',$2,'minutes')",[app,skillId]);
    const owner = await inW(W1, () => mintToken({userId:member,memberId:member,scopes},"pgt").then(r=>r.token));
    const common = ["project_list_v6","plan_board","app_properties","session_agent","session_apps","app_operations","app_operation_read"];
    const open = (id, attached) => inW(W1, async()=>{
      const preissued={id,hookToken:await mintSessionHookToken(member,id),mcpToken:await mintSessionMcpToken(member,id)};
      const agentKey=attached ? "minutes-editor" : "plain";
      const input={kind:"human",harness:"claude",preissued,agentKey,sessionAssets:{
        apps:attached?[app]:[],tools:attached?[...common,"minutes_find"]:common,
        hooks:attached?["app:"+app+"/"+hookId]:[],skills:attached?["app:"+app+"/"+skillId]:[],
      }};
      let role;
      await openConversationSession(input,member,null,async()=>{
        // 실제 실행기가 만든 소유 기록을 대역에서도 같은 시점에 남긴다.
        await sql(W1,"INSERT INTO org_session_state(id,owner,label,dir) VALUES ($1,$2,$1,'/tmp')",[id,member]);
        role = (await sessionProjectContext(viewer(member),id,-1)).agent_context;
        return {id};
      },async()=>{throw new Error("예정하지 않은 중단입니다.");});
      const hook=await verifyDbToken(preissued.hookToken), scope={...input.assetScope,harness:"claude"};
      return {id,role,scope,hook,hookToken:preissued.hookToken,token:preissued.mcpToken};
    });
    const [one,two]=await Promise.all([open("box-u1-a010c001",true),open("box-u1-a010c002",false)]);
    {
      const q=new URLSearchParams({ harness:"claude", event:"PreToolUse", run_id:one.scope.runId, revision:one.scope.revision });
      const response=await rest(one.hookToken,"GET","/api/ui/org/runner/hooks?"+q,null,W1,one.id);
      const input={name:"session-asset-should-stay-empty",title:"범위 확인",body_md:"이 대화에 저장 도구가 없다."};
      const rejected=[];
      for (const auth of [two.hookToken,two.token]) {
        rejected.push((await rest(auth,"POST","/api/ui/knowledge",input,W1,two.id)).status);
        rejected.push((await rest(auth,"GET","/api/ui/knowledge/doc-open",null,W1,two.id)).status);
      }
      const recall=await rest(two.hookToken,"POST","/api/ui/knowledge/recall",{query:"남은 할 일",session_id:two.id},W1,two.id);
      chk("소환을 고르지 않은 대화의 훅으로 지식을 소환할 수 없다",recall.status===403,recall.status);
      const read=await rest(two.hookToken,"GET","/api/ui/knowledge/doc-open",null,W1,one.id);
      chk("훅은 선택한 코드를 읽지만 도구에 없는 지식 저장과 읽기는 어느 자격으로도 허용하지 않는다",
        rejected.every(status=>status===403) && read.status===403 &&
        response.status===200 && response.json?.hooks?.some(h=>h.id===hookId)
          && !(await sql(W1,"SELECT 1 FROM knowledge WHERE name=$1",[input.name])).length, [rejected,read.status,response.status]);
      chk("스킬을 명시하면 선택 목록이 비어도 일반 홈과 구분한다",
        [one,two].every(s=>s.scope.fileKinds?.length===1 && s.scope.fileKinds[0]==="skill"));
      chk("앱 훅을 같은 이름의 공용 훅으로 보지 않는다",
        [one,two].every(s=>s.scope.activeHookIds?.length===0));
    }
    const hooks=(s,scope=s.scope)=>inW(W1,async()=>(await sessionHooks(s.hook,scope)).hooks.map(h=>h.id));
    const hasFile=scope=>scope?.files?.some(f=>f.body.includes("이번 회의의 결정"));
    chk("첫 입력 전에 담당별 역할과 지시가 갈린다",one.role?.includes("회의마다 합의") && !two.role?.includes("회의마다 합의"),[one.role,two.role]);
    chk("앱 훅과 스킬은 앱에 연결한 쪽에만 전달된다",(await hooks(one)).includes(hookId) &&
      !(await hooks(two)).includes(hookId) && hasFile(one.scope) && !hasFile(two.scope));
    chk("다른 대화의 훅 자격으로 첫 대화를 흉내 내지 못한다",(await attempt(()=>hooks(two,one.scope))).status===403);
    const list = async s=>{
      const r=await mcp(s.token,"tools/list",{});
      if (!r.result?.tools) throw new Error("도구 목록을 받지 못했습니다. "+r.status+" "+r.text.slice(0,125));
      return r.result.tools.map(t=>t.name);
    };
    const [a,b]=await Promise.all([list(one),list(two)]);
    chk("같은 기본 프로젝트 도구를 쓰고 연결한 쪽에서만 추가 도구가 보인다",
      a.includes("project_list_v6") && b.includes("project_list_v6") && a.includes("minutes_find") && !b.includes("minutes_find"),[a,b]);
    const board = await callIt(one.token,"plan_board",{});
    chk("애자일과 프로젝트는 같은 패키지에서 조회할 수 있다",board.ok && a.includes("plan_board") && b.includes("plan_board"),board.text.slice(0,160));
    const appState=s=>callIt(s.token,"session_apps",{session_id:s.id});
    const [connected,empty]=await Promise.all([appState(one),appState(two)]);
    const active=connected.json?.session_assets;
    chk("화면용 연결 정보도 두 대화의 실제 설정과 같다",active?.apps?.some(a=>a.id===app && a.state==="connected") &&
      active.tools?.includes("minutes_find") && active.active?.some(a=>a.source==="app:"+app && a.id===skillId) &&
      empty.json?.session_assets?.apps.length===0 && !empty.json.session_assets.tools?.includes("minutes_find"),connected.text.slice(0,170));
    const {observeInput}=await import(D+"/agent-runtime/session-ledger.js");
    const input=async s=>{
      await inW(W1,()=>observeInput({id:s.id,owner:member,harness:"claude",node_id:null,invites:[],
        project_id:null,kind:"human",app_id:null,incognito:false,read_only:false},"first-input"));
      const {json}=await rest(owner,"GET","/api/ui/session-runs?session="+s.id,undefined,W1);
      return json?.runs?.[0]?.settings;
    };
    const [first,second]=await Promise.all([input(one),input(two)]);
    chk("적용한 앱·스킬·훅의 개수와 출처를 대화별로 남기되 이름과 내용을 다시 노출하지 않는다",
      first?.applied?.apps===1 && second?.applied?.apps===0 &&
      first.applied.skills>second.applied.skills && first.applied.hooks>second.applied.hooks &&
      first.sources.apps==="session" && first.sources.tools==="session" &&
      !/minutes_find|회의 기록|이번 회의/.test(JSON.stringify(first)),[first,second]);
    const project = await callIt(two.token,"project_list_v6",{});
    chk("앱을 고르지 않은 쪽에서도 기본 프로젝트를 실제 조회한다",project.ok,project.text);
    const details=await callIt(one.token,"app_operations",{name:"minutes_find"});
    const operation=details.json?.operations?.[0];
    chk("허용한 선언의 주소·현재 버전과 입력을 함께 받는다",operation?.consent && operation.release && operation.contract && operation.api[0]==="POST /api/ui/operations/apps/read",details.text);
    const request={app,name:"minutes_find",release:operation?.release,contract:operation?.contract};
    const api=s=>rest(s.token,"POST","/api/ui/operations/apps/read",request,W1,s.id);
    const direct=s=>callIt(s.token,"minutes_find",{});
    const [m1,m2,r1,r2]=await Promise.all([direct(one),direct(two),api(one),api(two)]);
    chk("연결한 대화의 두 입구만 실행기에 닿는다",m1.ok && m1.text.includes("회의 결정") && !m2.ok && r1.status===200 && r1.text.includes("회의 결정") &&
      r2.status===404 && r2.json?.code==="tool_unavailable" && executed.length===2 && executed.every(c=>c.member===member && c.session===one.id),[m1.ok,m2.ok,r1.status,r2.status,r2.json?.code,executed]);
    chk("연결이 없는 쪽의 검색 결과에서도 앱 도구가 빠진다",
      (await callIt(two.token,"app_operations",{name:"minutes_find"})).json?.total===0);
    const stolen=await rest(one.token,"POST","/api/ui/operations/apps/read",request,W1,two.id);
    const other=await rest(one.token,"POST","/api/ui/operations/apps/read",request,W2,one.id);
    chk("세션 번호를 바꾸거나 다른 웍스로 보내면 거절한다",stolen.status===403 && [401,403].includes(other.status) && executed.length===2,[stolen.status,other.status]);
    const props=await callIt(one.token,"app_properties",{id:app,kind:"installed",session_id:one.id});
    chk("앱 속성에서 실제 제공 도구를 확인한다",props.ok && props.text.includes("minutes_find"),props.text);
    const inspect = async s => {
      const response = await rest(owner,"GET","/api/ui/app-properties?kind=installed&id="+app+"&session_id="+s.id,undefined,W1);
      return response.json?.groups?.find(g => g.kind==="mcp")?.items?.find(row => row.name==="minutes_find");
    };
    const [applied, omitted] = await Promise.all([inspect(one),inspect(two)]);
    chk("같은 사람에게 허용해도 고른 대화에서만 설치 앱의 도구가 적용된다",
      applied?.provided && applied.allowed && applied.selected && applied.applied &&
      omitted?.allowed && omitted.selected===false && omitted.applied===false && !!omitted.reason,[applied,omitted]);
    const reconnect = () => inW(W1,async()=>{
      await endSessionAssets(one.id,one.scope.runId);
      return resumeSessionAssets(one.id,member,"claude");
    });
    chk("다시 시작한 뒤에도 연결된 대화만 같은 파일과 도구를 받는다",hasFile(await reconnect()) && (await direct(one)).ok && !(await direct(two)).ok,executed);
    const n=executed.length;
    await inW(W1,()=>capability(member,"me_app_revoke",{app_id:app}));
    chk("권한 회수 즉시 두 입구·훅·다음 시작 파일이 모두 닫힌다",!(await direct(one)).ok && (await api(one)).status!==200 &&
      !(await hooks(one)).includes(hookId) && !hasFile(await reconnect()) && executed.length===n);
    const revoked = await inspect(one);
    chk("동의를 거두면 선택 기록과 제공 표시가 남아도 사용할 수 없다",
      revoked?.provided && revoked.selected && revoked.allowed===false && revoked.applied===false && !!revoked.reason,revoked);
    await inW(W1,()=>capability(member,"me_app_grant",{app_id:app}));
    await sql(W1,"UPDATE org_app SET enabled=false WHERE id=$1",[app]);
    const off=await rest(owner,"GET","/api/ui/app-properties?kind=installed&id="+app);
    chk("꺼진 앱의 속성은 확인하되 실행은 차단한다",off.status===200 && !(await direct(one)).ok && !(await list(one)).includes("minutes_find") && executed.length===n,off);
    await sql(W1,"UPDATE org_app SET enabled=true WHERE id=$1",[app]);
    const detached=await rest(owner,"POST","/api/ui/terminal/sessions/"+one.id+"/apps/detach",{app_id:app});
    const cut=(await appState(one)).json?.session_assets;
    const excluded=await inspect(one);
    chk("권한이 남아도 대화에서 뗀 도구는 속성과 실제 처리에서 사라진다",
      excluded?.allowed && excluded.selected && excluded.applied===false && !!excluded.reason,excluded);
    chk("연결 해제 뒤에는 끊긴 이유와 재시작 필요 여부가 화면에 남는다",cut?.restartRequired===true &&
      cut.excluded.some(x=>x.id===skillId && x.reason==="disconnected"),cut?.excluded);
    chk("연결을 끊으면 다음 재시작에도 되살아나지 않는다",detached.status===200 && !hasFile(await reconnect()) &&
      !(await direct(one)).ok && !(await list(one)).includes("minutes_find") && executed.length===n,detached);
  } finally { unregister(); }
},{withBuiltinTools:true});
