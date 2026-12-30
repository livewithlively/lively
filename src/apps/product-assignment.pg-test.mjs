// 기본 앱 배정·회수와 같은 대화에서의 재검사. 앱 데이터 접근과 업무 요청은 별도 권한이다.
import { D, policyWorld } from "../v6/record/test-world.mjs";
await policyWorld("os_app_pick",async ({W1,inW,open,callIt,chk,attempt,sql,token,scopes})=>{
  const q=(t,p)=>sql(W1,t,p);
  const here=fn=>inW(W1,fn);
  const {registry,buildToolCandidates}=await import(`${D}/capabilities/index.js`);
  (await import(`${D}/mcp/mcp-surface.js`)).setToolCandidates(buildToolCandidates());
  const {upsertGrant,revokeGrant}=await import(`${D}/org/store/apps.js`);
  const {appPropertiesCapability}=await import(`${D}/capabilities/app-properties.js`);
  const {agentAppsForAdmin,setAgentApp,activeAssignments}=await import(`${D}/apps/agent-assignment.js`);
  const {runAssetsOf}=await import(`${D}/v6/record/run-assets.js`);
  const {sessionToolFilter,allowedAssets,liveAssets}=await import(`${D}/agent-runtime/session-assets.js`);
  const {attachAppRow,detachAppRow}=await import(`${D}/apps/session-apps.js`);
  const {seedDefaultContent}=await import(`${D}/org/delivery/seed-content.js`);
  if (seedDefaultContent) await here(()=>seedDefaultContent());
  for(const key of ["company-brain","projects","connect"]) {
    await q(`INSERT INTO org_app(id,title,manifest,source,status,enabled,content_hash)
      VALUES($1,$1,'{}','{"kind":"builtin"}','active',true,'test')
      ON CONFLICT (tenant_id,id) DO UPDATE SET enabled=true,status='active',content_hash='test'`,[key]);
  }
  const app="company-brain";
  const query=()=>here(()=>agentAppsForAdmin("plain"));
  const current=async()=>{ const {revision,apps}=await query(); return {revision,...apps.find(a=>a.id===app)} };
  const set=async (options,check)=>{const {revision,release}=check??await current();return here(()=>setAgentApp("plain",{app,revision,release,reason:"해당 업무에 한해 허용합니다.",...options},"boss"))};
  const act={system:"lively",externalId:"agent:plain",kind:"automation",memberId:null,standing:"unknown",assurance:"none"};
  const start=()=>open({conv:null,agent:"plain",requester:{actor:act,trigger:"schedule",createdBy:null,appId:null},
    audience:{scope:"group",placeKey:"lively:work:plain",memberId:null,hasExternal:false},mode:"autonomous"});
  const first=await current();
  chk("01 기본 앱과 소환 훅이 관리자의 선택지에 함께 나온다",first.builtin && first.inherited && first.tools.some(t=>t.name==="knowledge_get")
    && first.assets.some(a=>a.id==="knowledge-recall"),{id:first.id,tools:first.tools?.length});
  const initial=await start();
  chk("02 이전 웍스의 기본 설정을 유지한다",initial.r.ok && initial.r.policy.tools.includes("knowledge_get"),initial.r.ok);
  const invalid=await attempt(()=>set({allow:true,tools:["project_get_v6"],assets:[]}));
  chk("03 다른 앱의 도구를 이 앱 권한으로 지정할 수 없다",invalid.status===400,invalid);
  const only={allow:true,tools:["knowledge_get"],assets:[]};
  await set(only);
  const stale=await attempt(()=>set({allow:false},first));
  chk("04 같은 판에서 먼저 저장한 사람의 선택을 덮지 않는다",stale.status===409,stale);
  const selection=await current();
  const job=await start();
  const tools=job.r.policy?.tools??[];
  chk("05 허용된 읽기는 살고 제외한 쓰기는 빠진다",selection.allowed && !selection.inherited &&
    tools.includes("knowledge_get") && tools.includes("task_detail_v6") && !tools.includes("knowledge_save"),{ok:job.r.ok,selection:selection.selected_tools});
  const main=await token(job.id);
  const get=()=>callIt(main,"knowledge_get",{name:"doc-open"});
  chk("06 허용한 도구로 실제 지식을 불러온다",(await get()).ok);
  const assets=await here(()=>runAssetsOf("plain",null));
  chk("07 선택에서 뺀 앱의 스킬·훅은 실행에 남지 않는다",!assets.some(a=>a.id==="knowledge-recall"||a.id==="liv-distill"));
  const identity=job.r.policy.identity.memberId;
  chk("08 기본 앱 선택으로 앱의 별도 자격이 생기지 않는다",!(await here(()=>activeAssignments(identity))).some(g=>g.app_id===app));
  await set({allow:false});
  chk("09 회수 전의 실행과 토큰으로 즉시 재시도해도 차단한다",!(await get()).ok);
  await set(only);
  chk("10 재허용도 이전 실행의 권한을 되살리지 않는다",!(await get()).ok);
  const fresh=await start();
  chk("11 재허용은 새 실행에 적용한다",fresh.r.ok && fresh.r.policy.tools.includes("knowledge_get"));
  await q("UPDATE org_app SET content_hash='v2' WHERE id=$1",[app]);
  const after=await current();
  chk("12 변경된 판에는 이전 판으로 허용한 선택을 적용하지 않는다",after.stale && !after.allowed && !(await start()).r.policy?.tools.includes("knowledge_get"));
  await set({allow:false,inherit:true});
  chk("13 상속을 되돌리면 원래 허용 범위만 돌아온다",(await current()).inherited && (await start()).r.policy?.tools.includes("knowledge_get"));

  const sid="box-u1-39aab593",member="u1";
  await q("INSERT INTO org_session_state(id,owner) VALUES($1,$2)",[sid,member]);
  const {attachSessionAgent}=await import(`${D}/v6/record/session-agent.js`);
  await here(()=>attachSessionAgent(sid,member,"plain"));
  const session={userId:member,scopes,sessionCredential:{purpose:"mcp",workspaceId:W1,sessionId:sid}};
  const read=()=>here(()=>sessionToolFilter(session));
  await here(()=>upsertGrant(app,member,["memory"],["knowledge_get"],{actor:member,source:"web"}));
  await here(()=>attachAppRow(sid,app,member));
  await q(`INSERT INTO org_session_assets(session_id,member_id,run_id,revision,harness,agent_key,selection,applied)
    SELECT $1,$2,'demo','rev','claude','plain',jsonb_build_object('apps',jsonb_build_array(id)),
    jsonb_build_object('active','[]'::jsonb,'excluded','[]'::jsonb,'installations',jsonb_build_object(id,extract(epoch FROM installed_at)::text))
    FROM org_app WHERE id=$3`,[sid,member,app]);
  await q("UPDATE org_hook SET enabled=true WHERE id=ANY($1)",[["knowledge-recall","session-apps-inject"]]);
  const {getStored}=await import(`${D}/agent-runtime/session-asset-access.js`);
  const row=await here(()=>getStored(sid));
  const catalog=()=>here(()=>allowedAssets(row));
  const firstSet=await catalog();
  const recall=firstSet.catalog.find(a=>a.kind==="hook" && a.id==="knowledge-recall");
  chk("소환 훅의 제품 제공자를 확인한다",recall?.provider===app,firstSet.catalog.map(a=>a.id));
  if(recall) row.applied.active=[recall];
  const empty=await here(()=>allowedAssets({memberId:member,harness:"claude",agentKey:"plain",selection:{apps:[]}}));
  chk("선택한 앱이 없으면 소환은 빠지고 공통 보호는 남는다",
    !empty.catalog.some(a=>a.id==="knowledge-recall") && empty.catalog.some(a=>a.id==="session-apps-inject"),empty.catalog.map(a=>a.id));
  const connected=await read();
  chk("14 세션에서 직접 고른 앱과 다른 앱의 기본 도구가 구분된다",connected("knowledge_get") && !connected("task_detail_v6") && connected("whoami"));
  // 구판에서 배정만 반영되고 이전 담당의 자산 행이 남은 경우를 재현한다.
  const {sessionFolderAppIds,requireSessionAssetAccess}=await import(`${D}/agent-runtime/session-asset-access.js`);
  await here(()=>attachSessionAgent(sid,member,"closed"));
  const staleCall=await read();
  const staleRest=await here(()=>sessionToolFilter(session,"rest","knowledge_get"));
  const folders=await here(()=>sessionFolderAppIds(sid,member));
  const refused=await here(()=>requireSessionAssetAccess(session,sid,app)).then(()=>false,e=>e.status===403);
  chk("14a 저장된 담당과 실제 담당이 어긋나면 이전 담당의 도구·앱과 폴더를 차단한다",
    !staleCall("knowledge_get") && !staleRest("knowledge_get") && folders?.length===0 && refused);
  await here(()=>attachSessionAgent(sid,member,"plain"));
  chk("14b 권한을 가진 담당과 자산이 다시 일치하면 정상으로 돌아온다",(await read())("knowledge_get"));
  await here(()=>detachAppRow(sid,app));
  chk("연결을 해제하면 같은 세션의 소환 훅도 사라진다",recall && !liveAssets(row,await catalog()).some(a=>a.id==="knowledge-recall"));
  chk("15 앱을 떼면 다음 호출부터 앱에서만 온 기능이 빠진다",!(await read())("knowledge_get"));
  await here(()=>attachAppRow(sid,app,member));
  await here(()=>revokeGrant(app,member));
  chk("동의를 취소하면 같은 세션의 소환 훅도 사라진다",recall && !liveAssets(row,await catalog()).some(a=>a.id==="knowledge-recall"));
  chk("16 동의를 거둬도 같은 세션의 다음 호출에서 차단한다",!(await read())("knowledge_get"));
  const detail=appPropertiesCapability(()=>registry);
  const show=who=>here(()=>detail.handler({id:app,kind:"installed"},{userId:who,scopes}, {viewer:who,source:"web"}));
  const history=(await show("u1")).groups.find(g=>g.kind==="permissions_history");
  chk("17 본인의 동의·회수 기록만 보인다",history?.total===2 && history.items[0].allowed===false && !(await show("u2")).groups.some(g=>g.kind==="permissions_history"),history);
},{withBuiltinTools:true});
