// 브라우저와 도구의 모의 요청에 실제 신원·업무·도구 제한을 대고 접수나 피드백 처리는 금지한다.
import assert from "node:assert/strict";
import { D, policyWorld } from "../v6/record/test-world.mjs";
await policyWorld("work_preview", async ({W1, inW,sql,P,itemsPool,mintToken,rest,callIt,chk,scopes,define,open,token,at:baseUrl})=>{
  const auth=async id=>(await inW(W1,()=>mintToken({userId:id,memberId:id,scopes:id==="boss" ? [...scopes,"admin"]:scopes,label:"device-cli"},"pgt"))).token;
  const boss=await auth("boss"), other=await auth("u1");
  const duty={key:"daily",title:"오늘 할 일",task_md:"본문은 이 실행에서만",enabled:true,execution:{response:"세 줄",tools:[],groupBy:"duty",resultTarget:"sponsor",resources:{memoryMb:512}},timeout_min:6};
  const scheduledDuty={...duty,cron:"0 9 * * *",asked_by:"boss"};
  await sql(W1,"UPDATE agent SET routines=$1 WHERE key='plain'",[JSON.stringify([scheduledDuty])]);
  await sql(W1,`INSERT INTO org_cron(id,label,action,params,interval_sec,cron_expr,enabled,created_by,updated_by,last_run_at)
    VALUES ('agent:plain:daily','정기 확인','agent_routine',$1,600,$2,true,'boss','boss',now())`,
    [{agent_key:"plain",routine:"daily"},scheduledDuty.cron]);
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const app="news",key="editor",who="sp";
  const manifest=parseAppManifest({id:app,version:"1.0.0",title:"소식",permissions:{tools:["app_signal"]},
    provides:{events:[{key:"post",title:"새 소식"}],requests:[{key:"brief",title:"요약"}]}});
  await sql(W1,"INSERT INTO org_app(id,version,manifest,status,title,content_hash,installed_at) VALUES ($1,'1.0.0',$2,'active','소식','source',date_trunc('second',now()))",[app,JSON.stringify(manifest)]);
  await sql(W1,"INSERT INTO org_app_grant(app_id,member_id,tools) VALUES ($1,$2,$3)",[app,who,JSON.stringify(manifest.permissions.tools)]);
  await define(W1,{key,name:"편집",sponsor_member:who,charter_md:"공개 정보 관리",routines:[duty],
    requesters:[{kind:"all"},{kind:"app",id:app}]});
  const run=await open({run:"r700001",agent:key,conv:null,mode:"autonomous",requester:{
    actor:{system:"lively",externalId:"agent:"+key,kind:"automation",memberId:null,standing:"unknown",assurance:"none"},
    trigger:"schedule",createdBy:null,appId:null},audience:{scope:"group",placeKey:"lively:work:"+key,memberId:null,hasExternal:false}});
  const credential=await token(run.id);
  for(const [name,kind] of [["post","event"],["brief","request"]]) {
    const rule=await callIt(credential,"agent_trigger_set",{agent:key,trigger:name,revision:0,
      patch:{kind,app,name,duty:"daily",delay_seconds:90,match:{tag:"work"},execution:{response:"표로 보고"},
        ...(kind==="event" ? {description:"새 소식 검토",active_window:{start:"2020-01-01T00:00:00Z",end:"2099-01-01T00:00:00Z"},
          exceptions:["2001-11-27"],debounce_seconds:17,queue_timeout_sec:600} : {})},
      reason:"요청을 받을 때 실행한다"});
    chk("사건 모의 실행을 위한 호출을 등록한다 "+name,rule.ok,rule.text?.slice(0,150));
  }
  const sponsor=await auth(who);
  const counts=async()=>await sql(W1,`SELECT (SELECT count(*) FROM agent_run_policy) policies,
    (SELECT count(*) FROM org_agent_run) runs,(SELECT count(*) FROM org_agent_inbound) inbound,
    (SELECT count(*) FROM agent_event_queue) signals,(SELECT count(*) FROM org_member) members,(SELECT count(*) FROM agent_feedback WHERE delivered_run IS NOT NULL) sent`);
  const before=await counts();
  const query={agent_key:key,duty:"daily",trigger:"post",fields:true};
  const url="/api/ui/run-settings?agent_key=editor&duty=daily&trigger=post&fields=1";
  const stored=await rest(sponsor,"GET",url);
  const storedTool=await callIt(sponsor,"run_settings",query);
  const saved=stored.json?.work;
  chk("설정 조회는 같은 담당의 업무와 호출 규칙을 합치고 원본·적용 판과 실제 시간 제한은 API와 MCP가 같다",
    stored.status===200 && storedTool.ok && saved?.settings?.length===120 && saved.settings_revision &&
    saved.settings_revision===storedTool.json?.work?.settings_revision && saved.duty_revision && saved.trigger_revision===1 &&
    saved.settings.find(s=>s.key==="timeoutSec")?.value===360 && saved.settings.find(s=>s.key==="delaySeconds")?.value===90 &&
    saved.settings.find(s=>s.key==="response")?.source==="trigger" && !JSON.stringify(saved).includes(duty.task_md),
    [stored.status,storedTool.ok,saved?.settings_revision,saved?.trigger_revision]);
  const fields=stored.json?.fields;
  const changes=k=>fields?.find(f=>f.key===k)?.changes ?? [];
  chk("각 항목에 저장 경로 또는 비적용 이유가 있고, 업무와 호출은 지정한 입력에서만 변경한다",
    fields?.length===120 && fields.every(f=>f.consumer && (f.changes.length || f.reason)) &&
    changes("timeoutSec").some(x=>x.operation==="agent_duty_set" && x.path==="patch.timeout_min") &&
    changes("timeoutSec").some(x=>x.operation==="agent_trigger_set" && x.path==="patch.execution.timeoutSec") &&
    changes("identity").length===0 && changes("account").length===0,
    changes("timeoutSec"));
  const {fields:_all,...brief}=query, short=await callIt(sponsor,"run_settings",brief), shortWeb=await rest(sponsor,"GET",url.replace("&fields=1",""));
  const chosen=short.json?.work?.settings ?? [], offered=(short.json?.changes ?? []).flatMap(g=>g.settings.map(s=>g.operation+"."+s.path));
  chk("따로 요청하지 않으면 적용된 값과 바꿀 수 있는 항목만 받는다. API와 MCP가 같고 값은 전체 조회와 같다",
    short.ok && shortWeb.status===200 && JSON.stringify(shortWeb.json.work.settings)===JSON.stringify(chosen) && JSON.stringify(shortWeb.json.changes)===JSON.stringify(short.json.changes) &&
    chosen.length>5 && chosen.length<40 && chosen.every(s=>s.status!=="absent" && s.status!=="separate" && JSON.stringify(saved.settings.find(x=>x.key===s.key))===JSON.stringify(s)) &&
    chosen.length===saved.settings.filter(s=>!["absent","separate"].includes(s.status)).length && short.json.fields===undefined && short.json.layers===undefined &&
    offered.length===fields.flatMap(f=>f.changes).length && offered.includes("agent_trigger_set.patch.delay_seconds") && short.text.length*2<storedTool.text.length,
    [short.ok,shortWeb.status,chosen.length,offered.length,short.text?.length,storedTool.text?.length]);
  const limited=await (await fetch(baseUrl+url,{headers:{authorization:"Bearer "+sponsor,"x-lively-mode":"readonly"}})).json();
  chk("읽기 전용으로 조회한 업무와 호출에는 변경 단추를 제공하지 않는다",
    limited.work?.settings_revision===saved?.settings_revision && Object.values(limited.work.editable).every(v=>!v) &&
    !limited.fields.some(f=>f.changes.length));
  const { upsertTool,getTool,removeTool }=await import(D+"/org/store/tools.js");
  const name="agent_trigger_set", prior=await inW(W1,()=>getTool(name));
  await inW(W1,()=>upsertTool({name,kind:"builtin",enabled:false}));
  try {
    const web=await rest(sponsor,"GET",url), tool=await callIt(sponsor,"run_settings",query);
    chk("호출 변경 도구만 끄면 화면은 유지하고 도구에서 호출 설정 변경만 막는다",
      web.json?.work?.editable?.trigger && tool.ok && !tool.json?.work?.editable?.trigger && tool.json?.work?.editable?.duty &&
      !tool.json.fields.some(f=>f.changes.some(c=>c.operation===name)));
  } finally {
    await inW(W1,()=>prior ? upsertTool({name,kind:"builtin",enabled:prior.enabled}) : removeTool(name));
  }
  const blocked=await rest(other,"GET",url);
  const noAgent=await rest(sponsor,"GET","/api/ui/run-settings?duty=daily");
  const conflict=await rest(sponsor,"GET",url+"&session_id=box-conflict");
  const wrongDuty=await rest(sponsor,"GET",url.replace("daily","unknown"));
  chk("타인의 업무 설정, 소유자를 섞은 요청과 다른 업무의 호출은 조회할 수 없다",
    blocked.status===403 && !JSON.stringify(blocked).includes(duty.task_md) && noAgent.status===400 &&
    conflict.status===400 && wrongDuty.status===404,[blocked.status,noAgent.status,conflict.status,wrongDuty.status]);
  // 전환을 기다리는 옛 구독 한 줄과 전환 시각·감사·새 계정 표를 함께 대조한다.
  const oldAccount={id:"shared-claude-dcba4321",name:"PRIVATE_OLD_SUBSCRIPTION",by:"boss",at:"2026-01-01T00:00:00.000Z"};
  await sql(W1,"INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING");
  await sql(W1,"UPDATE org_runtime_config SET app_ai_account=$1 WHERE id=1",[{shared_subscriptions:[oldAccount]}]);
  const accountState=async()=>JSON.stringify((await sql(W1,`SELECT
    (SELECT app_ai_account FROM org_runtime_config WHERE id=1) AS previous,
    (SELECT count(*) FROM org_ai_account) AS accounts,
    (SELECT count(*) FROM org_content_audit WHERE entity='org_ai_account' AND op='import_shared') AS moves`))[0]);
  const untouched=await accountState();
  assert.equal(JSON.parse(untouched).previous.shared_subscriptions[0].id,oldAccount.id);
  assert.equal(JSON.parse(untouched).previous.shared_moved_at,undefined);
  // 실행기는 가용 상태로만 흉내 낸다. 실제 로그인 파일·실행기에는 접근하지 않는다.
  const {agentAccounts}=await import(D+"/agent-runtime/live.js");
  const {liveAgentJobDeps}=await import(D+"/agent-jobs/live.js");
  const {logins}=await import(D+"/ai-accounts/logins.js");
  const jobs=await liveAgentJobDeps(),accounts=await agentAccounts();
  const initial={judge:accounts.judge,available:jobs.available,homeless:jobs.homeless,loggedIn:logins.loggedIn,refOf:logins.refOf};
  let judged=0,checked=0;
  jobs.available=async()=>true;
  jobs.homeless=true;
  logins.loggedIn=async()=>{ checked++;return true; };
  logins.refOf=async()=>{ checked++;return null; };
  accounts.judge=async (...args)=>{judged++;return initial.judge(...args);};
  const input={purpose:"manual",simulation:{agent_key:"plain",duty:"daily",event_id:"test-preview"}};
  const periodic={purpose:"schedule",simulation:{agent_key:"plain",duty:"daily"}};
  try {
    const viaWeb=await rest(boss,"POST","/api/ui/run-settings/preview",input);
    const viaTool=await callIt(boss,"run_settings_preview",input);
    const d=viaWeb.json?.decision;
    const screen=await (await fetch(baseUrl+"/api/ui/run-settings/preview",{
      method:"POST",headers:{authorization:"Bearer "+boss,"content-type":"application/json","x-lively-client":"web-ui"},
      body:JSON.stringify(input)})).json();
    chk("수동 업무의 규칙을 보더라도 시작 권한은 사람의 화면에서만 인정한다",
      [d,viaTool.json?.decision].every(r=>r?.ok===false && /사람이 에이전트 화면/.test(r.message)) &&
      screen.decision?.revision===d?.revision && !/사람이 에이전트 화면/.test(screen.decision?.message),
      [d?.ok,viaTool.json?.decision?.ok,screen.decision?.ok,screen.decision?.message]);
    chk("미리보기에서 실행 판정과 계정 확인 시점·비용을 함께 안내한다",viaWeb.status===200 &&
      d?.identity==="agent" && d?.cost && d.duplicate===false && d.recipient && d.settings?.length===120 &&
      viaWeb.json?.text?.includes(duty.task_md) && viaWeb.json?.text?.includes("세 줄"),[viaWeb.status,d?.message,d?.identity]);
    chk("도구와 화면에 같은 담당·시간·공개 범위를 표시한다",viaTool.ok && !!d &&
      d?.settings?.find(s=>s.key==="timeoutSec")?.value===360 &&
      JSON.stringify(viaTool.json?.decision?.tools)===JSON.stringify(d?.tools) &&
      viaTool.json?.decision?.revision===d?.revision, [viaTool.ok,d?.revision,viaTool.json?.decision?.revision]);
    chk("모의 실행은 업무 대화 묶음과 결과 알림 수신자, 적용할 메모리 상한을 보여준다",
      d?.settings?.find(s=>s.key==="resources")?.value?.memoryMb===512 &&
      d?.settings?.find(s=>s.key==="groupBy")?.value==="duty" && d?.settings?.find(s=>s.key==="resultTarget")?.value==="sponsor");
    const schedule=await callIt(boss,"run_settings_preview",periodic);
    chk("업무를 읽을 수 있는 요청자는 정기 실행의 등록된 지시를 확인",schedule.ok &&
      schedule.json?.text?.includes(duty.task_md) && schedule.json?.decision?.source==="schedule",
      [schedule.ok,schedule.json?.decision?.message,schedule.json?.decision?.source]);
    const {orgTimezone}=await import(D+"/org/timezone.js"), zone=await inW(W1,orgTimezone);
    const clock=x=>{const s=x?.settings?.find(v=>v.key==="timezone"); return [s?.status,s?.value ?? null].join();};
    const [routine,asked]=await Promise.all([{agent_key:"plain",duty:"daily",fields:true},{...query,trigger:"brief"}].map(q=>callIt(boss,"run_settings",q)));
    chk("일정이나 제외일을 정한 실행은 그 시각을 읽는 웍스의 시간대가 적용된다고 적고, 사람이나 앱이 바로 시작한 실행에는 없다고 적는다",
      [schedule.json?.decision,routine.json?.work,saved].every(x=>clock(x)==="enforced,"+zone) && [d,asked.json?.work].every(x=>clock(x)==="absent,"),
      [zone,...[schedule.json?.decision,routine.json?.work,saved,d,asked.json?.work].map(clock),routine.text?.slice(0,160)]);
    chk("실행 계정·비용은 실제 접수 때 확인하며 시험에서 특정 계정을 확정하지 않는다",
      [d,viaTool.json?.decision,screen.decision,schedule.json?.decision].every(x=>x?.account_pending===true &&
        x.limitations.some(s=>s.includes("계정") && s.includes("도구") && s.includes("하네스"))) &&
        !JSON.stringify([viaWeb.json,viaTool.json,screen,schedule.json]).includes(oldAccount.name));

    // 실제 세션에서 미리보기만 고른다. 기본 도구를 끈 경우와 발급된 대화의 상한을 각각 검사한다.
    const {mintSessionMcpToken,mintSessionHookToken}=await import(D+"/terminal/profiles.js");
    const {prepareSessionAssets}=await import(D+"/agent-runtime/session-assets.js");
    const {sessionAgentState}=await import(D+"/v6/record/session-agent.js");
    const sid="box-boss-b1234567";
    await sql(W1,"INSERT INTO org_session_state(id,owner,label,dir,harness) VALUES($1,'boss',$1,'/tmp','claude')",[sid]);
    const narrowed=await inW(W1,async()=>{
      const preissued={id:sid,hookToken:await mintSessionHookToken("boss",sid),mcpToken:await mintSessionMcpToken("boss",sid)};
      const agentKey=(await sessionAgentState(sid,"boss")).key;
      const plan={sessionId:sid,revision:"0",workspaceId:W1,agentKey,settings:{values:{tools:["run_settings_preview"]}}};
      await prepareSessionAssets({plan,memberId:"boss",harness:"claude",preissued,runId:"session:"+sid});
      return preissued.mcpToken;
    });
    const deniedReport=x=>x?.decision?.ok===false && /도구|권한/.test(x.decision.message) &&
      !x.text && !x.parts.length && !x.decision.tools.length && !JSON.stringify(x).includes(duty.task_md);
    const narrowTool=await callIt(narrowed,"run_settings_preview",periodic);
    const narrowWeb=await rest(narrowed,"POST","/api/ui/run-settings/preview",periodic);
    chk("업무 읽기가 빠진 세션 자격으로는 정기 업무 지시를 조회할 수 없다",
      narrowTool.ok && deniedReport(narrowTool.json) && narrowWeb.status===200 && deniedReport(narrowWeb.json),
      [narrowWeb.status,narrowTool.ok,narrowTool.json?.decision?.ok,narrowWeb.json?.decision?.ok]);
    const turn=await callIt(narrowed,"run_settings_preview",{purpose:"schedule",simulation:{session_id:sid,prompt:"예약문만 시험"}});
    chk("본인 대화로 보내는 예약문에는 독립 업무 읽기 권한이 필요하지 않다",
      turn.ok && turn.json?.decision?.ok && turn.json.text.includes("예약문만 시험") && !turn.json.text.includes(duty.task_md),
      [turn.ok,turn.json?.decision?.message]);
    const oldDuties=await inW(W1,()=>getTool("agent_duties"));
    await inW(W1,()=>upsertTool({name:"agent_duties",kind:"builtin",enabled:false}));
    try {
      const hidden=await callIt(boss,"run_settings_preview",periodic);
      const hiddenManual=await callIt(boss,"run_settings_preview",input);
      const hiddenEvent=await callIt(sponsor,"run_settings_preview",{purpose:"event",simulation:{agent_key:key,
        trigger:"post",sample:{event_id:"hidden-preview",fields:{tag:"work",headline:"시험 소식"}}}});
      chk("읽기 제한은 등록 업무를 사용하는 수동 요청과 앱 사건에도 적용",hiddenManual.ok &&
        deniedReport(hiddenManual.json) && hiddenEvent.ok && deniedReport(hiddenEvent.json));
      const visible=await rest(boss,"POST","/api/ui/run-settings/preview",periodic);
      chk("웍스의 업무 도구를 끄면 일반 웹 화면은 유지하고 MCP로 정기 업무 조회 거절",
        hidden.ok && deniedReport(hidden.json) && visible.status===200 && visible.json?.text?.includes(duty.task_md));
    } finally {
      await inW(W1,()=>oldDuties ? upsertTool({name:"agent_duties",kind:"builtin",enabled:oldDuties.enabled}) : removeTool("agent_duties"));
    }
    const deny=await rest(other,"POST","/api/ui/run-settings/preview",input);
    const refused=await callIt(other,"run_settings_preview",input);
    chk("다른 구성원은 업무 내용과 책임자 번호를 볼 수 없다",deny.status===403 && !refused.ok &&
      [JSON.stringify(deny),refused.text].every(s=>!s.includes(duty.task_md) && !s.includes("책임자(sp)")),deny.status);
    for(const [purpose,trigger] of [["event","post"],["app","brief"]]) {
      const ask=tag=>({purpose,simulation:{agent_key:key,trigger,sample:{event_id:"example",fields:{tag,headline:"시험 소식"}}}});
      const sample=await rest(sponsor,"POST","/api/ui/run-settings/preview",ask("work"));
      const outcome=sample.json?.decision;
      chk("등록한 앱의 조건과 출처·수신처·비용·최종 입력을 한꺼번에 검사한다 "+trigger,
        sample.status===200 && outcome?.identity==="agent" && outcome?.cost && outcome?.duplicate===false &&
        outcome?.settings?.find(s=>s.key==="delaySeconds")?.value===90 &&
        outcome?.source===(purpose==="app"?"app_call":"event") &&
        sample.json?.text?.includes("시험 소식") && sample.json?.text?.includes("표로 보고"),
        [sample.status,outcome?.message,sample.json?.error]);
      if (purpose==="app") {
        chk("앱 요청은 원래 수신처를 유지하여 업무 대화와 섞이지 않는다",
          outcome?.settings?.find(s=>s.key==="resultTarget")?.value==="source" &&
          outcome?.settings?.find(s=>s.key==="groupBy")?.value==="request");
      }
      const fail=await callIt(sponsor,"run_settings_preview",ask("private"));
      chk("조건이 맞지 않으면 업무 원문을 전달하지 않는다 "+trigger,fail.ok &&
        fail.json?.decision?.ok===false && !fail.text?.includes("시험 소식") && !fail.text?.includes(duty.task_md));
    }
    chk("미전환 공유 계정·이전 시각·새 계정·감사 기록을 그대로 유지",untouched===await accountState());
    // 전환 완료 표시가 있는 웍스는 이전할 필요가 없다. 저장된 제약만 대조하며 로그인은 확인하지 않는다.
    await sql(W1,"UPDATE org_runtime_config SET app_ai_account=$1 WHERE id=1",
      [{shared_subscriptions:[oldAccount],shared_moved_at:"2026-06-01T00:00:00.000Z"}]);
    const store=await import(D+"/ai-accounts/store.js");
    await inW(W1,()=>store.setKeys(itemsPool,"plain",false,"boss"));
    const afterMove=await accountState();
    const loginsOfBoss=["anthropic","openai"].map(provider=>({kind:"login",provider,id:"boss"}));
    for (const account of loginsOfBoss) await inW(W1,()=>store.setBlock(account,{limitedUntil:Date.now()+3_600_000,refusedAt:null}));
    const limited=await callIt(boss,"run_settings_preview",periodic);
    for (const account of loginsOfBoss) await inW(W1,()=>store.setBlock(account,null));
    const available=await callIt(boss,"run_settings_preview",periodic);
    chk("전환 뒤 정기 업무의 요청자 계정 한도가 모두 소진되면 거절하고 해제하면 확인을 기다림",
      limited.ok && limited.json?.decision?.ok===false && limited.json.decision.account_pending===false &&
        /계정/.test(limited.json.decision.message) && available.ok && available.json?.decision?.ok &&
        available.json.decision.account_pending===true, [limited.json?.decision?.message,available.json?.decision?.message]);
    chk("전환 이후에도 공유 계정 설정·감사·이전 시각은 바뀌지 않음",afterMove===await accountState());
  } finally {
    jobs.available=initial.available;
    jobs.homeless=initial.homeless;
    accounts.judge=initial.judge;
    logins.loggedIn=initial.loggedIn;
    logins.refOf=initial.refOf;
  }
  chk("수동·정기·사건·앱 요청을 모두 시험해도 계정 선택·로그인을 실행하지 않음",judged===0 && checked===0,[judged,checked]);
  assert.deepEqual(await counts(),before);
  const {enqueueSignal,deliverSignals}=await import(D+"/agent-runtime/event-queue.js");
  const send=(event_id,headline="새 소식")=>inW(W1,()=>enqueueSignal(app,who,{kind:"event",name:"post",event_id,fields:{tag:"work",headline}}));
  const queryWindow=await callIt(sponsor,"run_settings_preview",{purpose:"event",simulation:{agent_key:key,
    trigger:"post",sample:{event_id:"example",fields:{tag:"work",headline:"새 소식"}}}});
  const visibleWindow=k=>queryWindow.json?.decision?.settings?.find(s=>s.key===k);
  chk("미리보기와 저장값에 실제 기간·제외일·묶음 시간을 표시한다",
    visibleWindow("debounce")?.value===17 && visibleWindow("activeWindow")?.value?.end==="2099-01-01T00:00:00Z" &&
    visibleWindow("exceptions")?.value?.[0]==="2001-11-27" && visibleWindow("description")?.source==="trigger" &&
    saved?.settings?.find(s=>s.key==="debounce")?.value===17);
  const e0=await send("event-0"),e1=await send("event-1"),e2=await send("event-2","별도 사건");
  const ids=[...e0.ids,...e1.ids,...e2.ids];
  const pending=await sql(W1,`SELECT id,state,reason,available_at,expires_at FROM agent_event_queue WHERE id=ANY($1)`,[ids]);
  const at=event=>pending.find(e=>e.id===event.ids[0]);
  chk("같은 발행자와 내용의 사건은 마지막 것만 기다리고 첫 수신의 만료 시각과 다른 내용의 사건을 보존한다",
    ids.length===3 && e0.delay===107 && e1.delay===107 && at(e0)?.reason==="debounced" && at(e0)?.state==="canceled" &&
    at(e1)?.state==="queued" && at(e2)?.state==="queued" && +new Date(at(e1).expires_at)===+new Date(at(e0).expires_at),pending);
  const replay=await send("event-0");
  chk("묶인 사건의 번호를 다시 보내도 최신 대기를 취소하거나 시간을 늘리지 않는다",replay.replayed && replay.ids[0]===e0.ids[0]);
  await sql(W1,"UPDATE agent_event_queue SET available_at=now() WHERE id=$1",[e1.ids[0]]);
  const received=[];
  const pump=()=>inW(W1,()=>deliverSignals(async req=>{
    received.push(req); return {status:"accepted",runId:"r88501",conversationId:"c1",ahead:0};
  }));
  await pump();
  chk("최신 사건을 원래 입력과 한 번만 전달한다",received.length===1 && received[0].eventId===e1.ids[0]);
  // 저장한 규칙의 판과 권한은 그대로 둔다. 시간이 흐른 상황만 재현한다.
  await sql(W1,`UPDATE agent_work_trigger SET spec=jsonb_set(spec,'{active_window,end}','"2021-01-01T00:00:00Z"')
    WHERE agent_key=$1 AND key='post'`,[key]);
  await sql(W1,"UPDATE agent_event_queue SET available_at=now() WHERE id=$1",[e2.ids[0]]);
  const again=await callIt(sponsor,"run_settings_preview",{purpose:"event",simulation:{agent_key:key,
    trigger:"post",sample:{event_id:"example",fields:{tag:"work",headline:"새 소식"}}}});
  const deniedTime=await send("event-3");
  await pump();
  const stopped=(await sql(W1,"SELECT state,reason FROM agent_event_queue WHERE id=$1",[e2.ids[0]]))[0];
  chk("기간 만료 뒤 새 접수와 모의 요청은 거절하고 대기하던 업무도 중단한다",
    received.length===1 && stopped?.state==="canceled" && stopped.reason==="window" && !deniedTime.ids.length &&
    again.json?.decision?.ok===false && again.json?.decision.message.includes("종료"),stopped);
  const {segmentMemoryLimit}=await import(D+"/agent-runtime/job-memory.js");
  const [segment]=await sql(W1,"INSERT INTO org_agent_run_segment(run_id,n,why,executor) VALUES ($1,1,'start','job') RETURNING id",[Number(run.id.slice(1))]);
  await sql(W1,"UPDATE agent_run_policy SET execution=$1 WHERE run_id=$2",[JSON.stringify({memoryMb:512}),run.id]);
  for(const [limit,actual] of [[0,512],[4096,512],[256,256]]) {
    assert.equal(await inW(W1,()=>segmentMemoryLimit(segment.id,limit)),actual);
  }
  await sql(W1,"UPDATE org_agent_run_segment SET ended_at=now() WHERE id=$1",[segment.id]);
  await assert.rejects(inW(W1,()=>segmentMemoryLimit(segment.id,4096)),/실행 구간/);
  console.log("ok  이미 종료된 실행의 승인값을 재사용하지 않고 현재 웍스와 승인한 한도를 모두 지킨다");
  console.log("ok  모의 실행 뒤 계정·처리 이력·접수 번호와 피드백 상태를 유지한다");
  // 실제 접수·저장·권한은 그대로 쓰고, 작업 프로세스를 띄우기 직전의 계정과 시간을 고정한다.
  const {createRuntime}=await import(D+"/agent-runtime/runtime.js");
  const {agentWorkRequest}=await import(D+"/agent-runtime/work.js");
  const {getRun,endRun,withTx}=await import(D+"/agent-runtime/store.js");
  const {notifyWorkResult}=await import(D+"/agent-runtime/work-delivery.js");
  const {setNotifyPrefs}=await import(D+"/v6/notify-pref-store.js");
  const appManifest=parseAppManifest({id:"ai-session",title:"대화",version:"1.0.0",permissions:{notifications:true}});
  await sql(W1,`INSERT INTO org_app(id,version,manifest,status,title,content_hash,installed_at,source)
    VALUES ('ai-session','1.0.0',$1,'active','대화','builtin',now(),'{"kind":"builtin"}') ON CONFLICT DO NOTHING`,[JSON.stringify(appManifest)]);
  const runtime=createRuntime({policy:()=>P,account:async()=>({availability:{available:true}}),later:()=>{},now:Date.now});
  const submit=async(member,eventId)=>inW(W1,async()=>{
    const compared=member===who ? (await callIt(sponsor,"run_settings_preview",{purpose:"manual",simulation:{
      agent_key:key,duty:"daily",prompt:"개인 입력",event_id:eventId}})).json?.decision : null;
    const req=agentWorkRequest({agentKey:key,routine:"daily",trigger:"manual",eventId:"wake:"+eventId,member:{id:member},text:"개인 입력"});
    const r=await runtime.startWork(req);
    assert.equal(r.status,"accepted",JSON.stringify(r));
    const run=await getRun(itemsPool,Number(r.runId.slice(1)));
    assert.equal(run.work.delivery.resultMember,who);
    const decision=await P.resolvePolicy({workspaceId:W1,runId:r.runId,conversationId:r.conversationId,agentKey:key,
      dutyId:"daily",requester:run.requester,audience:run.audience,mode:run.mode,eventId:req.eventId,delivery:run.work.delivery,
      input:{prompt:req.text,attachments:[]}});
    assert.equal(decision.ok,true,decision.message);
    if(member===who) {
      const [actual]=await sql(W1,"SELECT settings FROM agent_run_policy WHERE run_id=$1",[r.runId]);
      chk("같은 요청을 미리 보고 실행하면 대화가 바뀌어도 적용한 업무 설정판이 일치한다 "+eventId,
        !!compared?.revision && compared.revision===actual.settings.settingsRevision,
        [compared?.revision,actual.settings?.settingsRevision]);
    }
    await withTx(c=>endRun(c,run,"completed",{text:"기록에만 남기는 본문",visibleTo:run.audience,files:[]}));
    return r;
  });
  const first=await submit(who,"test:one"),second=await submit(who,"test:two"),foreign=await submit("u1","test:three");
  chk("반복 업무는 같은 대화를 잇고 다른 구성원의 대화는 분리한다",
    first.conversationId===second.conversationId && first.conversationId!==foreign.conversationId);
  const notifications=()=>sql(W1,"SELECT title,href,body,member_id FROM org_app_notification WHERE app_id='ai-session'");
  await inW(W1,()=>Promise.all([notifyWorkResult(first.runId),notifyWorkResult(first.runId)]));
  const notes=await notifications();
  chk("완료 알림은 실행 이력만 연결하고 같은 실행을 중복 알리지 않는다",notes.length===1 &&
    notes[0].href==="#/agents/editor?tab=work&run="+first.runId && notes[0].member_id===who &&
    !/개인 입력|본문|오늘 할 일/.test(JSON.stringify(notes)));
  await inW(W1,async()=>{
    await setNotifyPrefs(who,{session_done:false});
    await notifyWorkResult(second.runId);
    await setNotifyPrefs(who,{session_done:true});
    await sql(W1,"UPDATE agent SET sponsor_member='u1' WHERE key=$1",[key]);
    await notifyWorkResult(foreign.runId);
  });
  chk("종료 알림을 끈 사람과 바뀐 책임자에게는 보내지 않는다",(await notifications()).length===1);

});
