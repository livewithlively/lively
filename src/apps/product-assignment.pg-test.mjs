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
  const off=await current();
  chk("09a 제외한 앱도 다시 고를 수 있는 상태로 돌려준다",off.available && !off.disabled && !off.allowed && !off.inherited && !off.stale &&
    off.tools.some(t=>t.name==="knowledge_get") && off.selected_tools.length===0,{disabled:off.disabled,reason:off.reason});
  await set(only);
  chk("10 재허용도 이전 실행의 권한을 되살리지 않는다",!(await get()).ok);
  const fresh=await start();
  chk("11 재허용은 새 실행에 적용한다",fresh.r.ok && fresh.r.policy.tools.includes("knowledge_get"));
  const held=await token(fresh.id);
  await q("UPDATE org_app SET content_hash='v2' WHERE id=$1",[app]);
  const after=await current(), next=await start();
  chk("12 앱의 판이 바뀌어도 고른 기능은 이어서 쓰고 고르지 않은 기능은 늘지 않는다",after.allowed && !after.stale && !after.disabled &&
    after.selected_tools.join()==="knowledge_get" && next.r.policy.tools.includes("knowledge_get") && !next.r.policy.tools.includes("knowledge_save"),
    {allowed:after.allowed,stale:after.stale,reason:after.reason});
  chk("12a 판이 바뀌기 전에 시작한 실행도 고른 기능을 이어서 쓴다",(await callIt(held,"knowledge_get",{name:"doc-open"})).ok);
  // 저장할 때 없던 기능, 그때는 읽기였던 기능, 지금은 없는 기능을 저장한 기록에서 재현한다.
  const edit=(field,how)=>q(`UPDATE org_agent_app_grant SET agent_assignment=jsonb_set(agent_assignment,$2::text[],(agent_assignment->$3::text)${how})
    WHERE app_id=$1 AND revoked_at IS NULL`,[app,[field],field]);
  await edit("left","-'knowledge_save'");
  const added=await current(), addedRun=await start();
  chk("12b 새로 생긴 기능은 고른 기능을 막지 않고 확인 전까지 빠진다",added.allowed && added.stale && !added.disabled &&
    added.review?.added.join()==="knowledge_save" && added.reason?.includes("새로 쓸 수 있는 기능이 1개") &&
    addedRun.r.policy.tools.includes("knowledge_get") && !addedRun.r.policy.tools.includes("knowledge_save"),{review:added.review,reason:added.reason});
  await set({allow:true,tools:["knowledge_get","knowledge_save"],assets:[]});
  const agreed=await current();
  chk("12c 확인하고 저장하면 새 기능까지 쓴다",!agreed.stale && !agreed.review && (await start()).r.policy.tools.includes("knowledge_save"),agreed.review);
  await edit("reads","||'\"knowledge_save\"'::jsonb");
  await edit("tools","||'\"knowledge_gone\"'::jsonb");
  const changed=await current(), changedRun=await start();
  chk("12d 쓰기로 바뀐 기능은 확인 전까지 막고 없어진 기능과 구분한다",changed.allowed && changed.stale &&
    changed.review?.changed.join()==="knowledge_save" && changed.review.removed.join()==="knowledge_gone" && !changed.review.added.length &&
    changed.selected_tools.join()==="knowledge_get" && changedRun.r.policy.tools.includes("knowledge_get") &&
    !changedRun.r.policy.tools.includes("knowledge_save"),changed.review);
  await set(only);
  await q("UPDATE org_app SET installed_at=installed_at+interval '1 second' WHERE id=$1",[app]);
  const again=await current();
  chk("12e 다시 설치한 앱에는 이전 선택을 적용하지 않고 다시 확인받는다",again.stale && !again.allowed && !again.disabled && !again.inherited &&
    !(await start()).r.policy?.tools.includes("knowledge_get"),again.reason);
  await set(only);
  chk("12f 다시 확인한 선택은 바로 적용한다",(await current()).allowed && (await start()).r.policy.tools.includes("knowledge_get"));
  await set({allow:false,inherit:true});
  chk("13 상속을 되돌리면 원래 허용 범위만 돌아온다",(await current()).inherited && (await start()).r.policy?.tools.includes("knowledge_get"));

  // 웍스에서 가져오기를 끄면 서비스를 직접 부르는 도구만 닫는다. 연결 관리와 공용 봇은 남는다. 담당에서 뺀 앱은 전부 닫는다.
  const {productToolOwner}=await import(`${D}/apps/provider.js`);
  const connectTools=async()=>(await start()).r.policy.tools.filter(t=>productToolOwner(t)==="connect").sort();
  const connectApp=on=>q("UPDATE org_app SET enabled=$1 WHERE id='connect'",[on]);
  const connectOn=await connectTools();
  await connectApp(false);
  const connectOff=await connectTools();
  chk("13a 가져오기를 끈 웍스에서도 담당의 실행은 연결 관리를 계속 쓴다",connectOff.includes("org_connect_status") && connectOff.includes("me_credentials") &&
    JSON.stringify(connectOff)===JSON.stringify(connectOn),{on:connectOn,off:connectOff});
  await connectApp(true);
  const pickConnect=async options=>{const {revision,apps}=await query();const {release}=apps.find(a=>a.id==="connect");
    return here(()=>setAgentApp("plain",{app:"connect",revision,release,reason:"이 담당에서는 쓰지 않습니다.",...options},"boss"));};
  await pickConnect({allow:false});
  chk("13b 담당에서 가져오기를 빼면 연결 관리까지 모두 닫는다",(await connectTools()).length===0,await connectTools());
  await pickConnect({allow:false,inherit:true});
  chk("13c 되돌리면 처음 범위로 돌아온다",JSON.stringify(await connectTools())===JSON.stringify(connectOn));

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
  const hooksWith=async(options)=>(await here(()=>allowedAssets({memberId:member,harness:"claude",agentKey:"plain",selection:{apps:[]},...options}))).catalog.map(a=>a.id);
  const empty=await hooksWith();
  chk("설치 앱을 하나도 고르지 않아도 기본 앱의 소환은 남는다",empty.includes("knowledge-recall") && empty.includes("session-apps-inject"),empty);
  const without=await hooksWith({off:[app]});
  chk("이 대화에서 앱을 끄면 소환은 빠지고 공통 보호는 남는다",
    !without.includes("knowledge-recall") && without.includes("session-apps-inject"),without);
  const connected=await read();
  chk("14 세션에서 앱을 직접 골라도 켜진 다른 기본 앱의 도구를 계속 쓴다",connected("knowledge_get") && connected("task_detail_v6") && connected("whoami"));
  const kept=["bridge_post","me_oauth_disconnect","org_connect_status"], calls=["google_drive_search","slack_send_message",...kept];
  const usable=allows=>calls.filter(name=>allows(name)).join();
  await connectApp(false);
  const stopped=await read();
  await connectApp(true);
  chk("14d 가져오기를 끈 웍스의 대화는 서비스 직접 호출만 멈추고 공용 봇, 연결 관리, 자격 회수는 그대로 쓴다",
    usable(connected)===calls.join() && usable(stopped)===kept.join(),{on:usable(connected),off:usable(stopped)});
  const exclude=async options=>{const {revision,apps}=await query();const {release}=apps.find(a=>a.id==="projects");
    return here(()=>setAgentApp("plain",{app:"projects",revision,release,reason:"이 담당에서는 쓰지 않습니다.",...options},"boss"));};
  await exclude({allow:false});
  const limited=await read();
  chk("14c 담당 설정에서 뺀 기본 앱은 대화에서 고르지 않아도 계속 빠진다",limited("knowledge_get") && !limited("task_detail_v6"));
  await exclude({allow:false,inherit:true});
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

  // 열린 대화의 속성에서 담당 제외, 고르지 않음, 미지원, 시작한 뒤의 판 변경은 서로 다른 이유로 보인다.
  const {DEFAULT_HOOKS,DEFAULT_SKILLS}=await import(`${D}/org/delivery/default-content.js`);
  const live="box-u1-4cf0f3aa",hookId="knowledge-recall",skillId="source-citation",editedId="liv-distill";
  await q("INSERT INTO org_session_state(id,owner) VALUES($1,$2)",[live,member]);
  await here(()=>attachSessionAgent(live,member,"plain"));
  await q("UPDATE org_harness_asset SET enabled=true WHERE id=ANY($1)",[[skillId,editedId]]);
  await q("UPDATE org_harness_asset SET body='우리 팀의 정리 방법',content_hash='ours',updated_by='boss' WHERE id=$1",[editedId]);
  const stored=async()=>Object.fromEntries((await q(`SELECT id,label,version,content_hash,'hook' AS kind FROM org_hook WHERE id=$1
    UNION ALL SELECT id,label,version,content_hash,kind FROM org_harness_asset WHERE id=ANY($2)`,[hookId,[skillId,editedId]]))
    .map(r=>[r.id,{...r,label:r.label||r.id,stamp:r.version+":"+r.content_hash}]));
  const begun=await stored();
  const active=Object.values(begun).map(r=>({kind:r.kind,id:r.id,harness:"all",source:"workspace",version:r.stamp,...(r.kind==="hook"?{event:"UserPromptSubmit"}:{})}));
  const seen=async(selection,ran)=>{
    await q(`INSERT INTO org_session_assets(session_id,member_id,run_id,revision,harness,agent_key,selection,applied) VALUES($1,$2,'demo','rev','claude','plain',$3,$4)
      ON CONFLICT (tenant_id,session_id) DO UPDATE SET selection=EXCLUDED.selection,applied=EXCLUDED.applied`,
      [live,member,JSON.stringify(selection),JSON.stringify({active:ran,excluded:[],installations:{}})]);
    const {groups}=await here(()=>detail.handler({id:app,kind:"installed",session_id:live},{userId:member,scopes},{viewer:member,source:"web"}));
    const of=id=>{const i=groups.find(g=>g.kind===(id===hookId?"hooks":"skills"))?.items.find(x=>x.name===begun[id].label);
      return i && {applied:i.applied,selected:i.selected,assigned:i.assigned,reason:i.reason??null,restart:!!i.restart_required};};
    return {hook:of(hookId),skill:of(skillId),edited:of(editedId)};
  };
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const picked={skills:[skillId,editedId]};
  const using=await seen(picked,active);
  chk("18 시작할 때와 같은 판을 쓰면 적용 중이다",[using.hook,using.skill,using.edited].every(i=>i?.applied===true && !i.reason && !i.restart),using);
  await set({allow:false});
  const leftOut=await seen(picked,active);
  chk("18a 담당에서 제외한 앱의 자산은 그 이유로 빠진다",[leftOut.hook,leftOut.skill].every(i=>
    same(i,{applied:false,selected:null,assigned:false,reason:"담당 에이전트 설정에서 제외했습니다.",restart:false})),leftOut);
  await set({allow:false,inherit:true});
  const unpicked=await seen({hooks:[],skills:[]},[]);
  chk("18b 이 대화에서 고르지 않은 자산은 그 이유로 빠진다",[unpicked.hook,unpicked.skill].every(i=>
    i.applied===false && i.selected===false && i.reason==="이 대화에서 선택하지 않았습니다."),unpicked);
  const later=await seen({skills:[skillId]},[]), follows=await seen({},[]);
  chk("18d 시작한 뒤에 켠 훅은 지원하지 않는 것으로 적지 않는다",later.hook.applied===null && later.hook.reason==="이 대화에서 해당 판을 받았는지 확인되지 않았습니다.",later.hook);
  chk("18e 고른 것이 없는 대화에는 시작한 뒤에 켠 훅도 바로 적용된다",follows.hook.applied===true && !follows.hook.reason && !follows.hook.restart,follows.hook);
  await q("UPDATE org_hook SET harness='codex' WHERE id=$1",[hookId]);
  await q("UPDATE org_harness_asset SET harness='codex' WHERE id=$1",[skillId]);
  const otherAi=await seen({},[]);
  chk("18c 이 하네스가 지원하지 않는 자산은 그 이유로 빠진다",[otherAi.hook,otherAi.skill].every(i=>
    i.applied===false && i.reason==="이 하네스에서 지원하지 않습니다."),otherAi);
  await q("UPDATE org_hook SET harness='all' WHERE id=$1",[hookId]);
  await q("UPDATE org_harness_asset SET harness='all' WHERE id=$1",[skillId]);

  // 새 릴리스가 본문을 고치면 판과 해시가 함께 바뀐다. 조직이 고친 스킬은 그대로 둔다.
  const nextRelease=[DEFAULT_HOOKS.find(h=>h.id===hookId),...DEFAULT_SKILLS.filter(s=>s.id===skillId||s.id===editedId)];
  for(const a of nextRelease) if(a.source_code) a.source_code+="\n// 새 판"; else a.body+="\n새 판";
  await here(()=>seedDefaultContent());
  const shipped=await stored();
  const moved=id=>shipped[id].version===begun[id].version+1 && shipped[id].content_hash!==begun[id].content_hash;
  chk("19 기본 자산의 본문이 바뀌면 판이 오르고 조직이 고친 것은 오르지 않는다",moved(hookId) && moved(skillId) && shipped[editedId].stamp===begun[editedId].stamp,
    {begun:Object.values(begun).map(r=>r.stamp.slice(0,12)),shipped:Object.values(shipped).map(r=>r.stamp.slice(0,12))});
  await here(()=>seedDefaultContent());
  chk("19a 본문이 그대로면 다시 심어도 판이 오르지 않는다",same(await stored(),shipped));
  const outdated=await seen(picked,active);
  chk("19b 시작한 뒤에 판이 바뀐 자산은 다시 시작해야 한다고 알리고 바뀌지 않은 것은 적용 중으로 남는다",[outdated.hook,outdated.skill].every(i=>
    i.applied===false && i.restart && i.reason==="시작한 뒤에 등록한 판이 달라졌습니다.") && outdated.edited.applied===true,outdated);
},{withBuiltinTools:true});
