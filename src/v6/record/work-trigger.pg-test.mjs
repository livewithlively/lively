// 공개한 앱의 선언, 실제 에이전트 토큰, 강제 행 보안과 기존 업무 기록을 함께 지난다.
// 하네스만 대역으로 바꿔 업무를 실제로 실행하거나 외부에 보내지 않는다.
import { D, policyWorld } from "./test-world.mjs";
await policyWorld("app_triggers", async ({ W1, W2, inW, sql, chk, define, record, open, callIt, token, attempt, mintToken, rest, scopes, P }) => {
  const { enqueueSignal, deliverSignals, signalReceipt, validSignal, simulateSignal } = await import(`${D}/agent-runtime/event-queue.js`);
  const { parseAppManifest } = await import(`${D}/apps/manifest.js`);
  const { mintAppToken } = await import(D+"/apps/principal.js");
  const { workError } = await import(D+"/agent-runtime/contract.js");
  const key="editor", app="news", who="u1";
  const manifest = parseAppManifest({ id:app, version:"1.0.0", title:"소식", permissions:{tools:["app_signal"]},
    provides:{events:[{key:"post",title:"새 소식"}],requests:[{key:"brief",title:"요약"}]} });
  await sql(W1,"INSERT INTO org_app (id, version, manifest, status, title, content_hash) VALUES ($1,'1.0.0',$2,'active','소식','source')",[app,JSON.stringify(manifest)]);
  await sql(W1,"UPDATE org_app SET installed_at=date_trunc('second',installed_at) WHERE id=$1",[app]);
  await sql(W1,"INSERT INTO org_app_grant (app_id,member_id,tools) VALUES ($1,$2,$3)",[app,who,JSON.stringify(manifest.permissions.tools)]);
  const duties = ["digest","check"].map(id=>({key:id,title:id,cron:"",task_md:"공유 문서를 확인한다",enabled:true}));
  await define(W1,{key,name:"편집",sponsor_member:"sp",charter_md:"정보 관리",routines:duties,
    requesters:[{kind:"all"},{kind:"app",id:app}]});
  const run = await open({agent:key,conv:null,mode:"autonomous",requester:{
    actor:{system:"lively",externalId:"agent:"+key,kind:"automation",memberId:null,standing:"unknown",assurance:"none"},
    trigger:"schedule",createdBy:null,appId:null },audience:{scope:"group",placeKey:"lively:work:"+key,memberId:null,hasExternal:false}});
  const credential = await token(run.id);
  const act = (name,body) => callIt(credential,name,body);
  const rules = async () => (await act("agent_triggers",{ agent:key })).json;
  const make=(trigger,patch,revision=0,more={})=>act("agent_trigger_set",{agent:key,trigger,revision,patch,reason:"요청을 받을 때 실행한다",...more});
  const spec={kind:"event",app,name:"post",duty:"digest",delay_seconds:90,match:{tag:"work"}};
  const humanApply = (name) => attempt(() => inW(W1, () => record.call(name,
    {surface:"mcp",member:"sp"}, {agent:key,trigger:"post",revision:0,patch:spec,apply:true,reason:"시험"})));
  const rulePreview = await humanApply("agent_trigger_preview");
  const ruleWrite = await humanApply("agent_trigger_set");
  chk("호출의 바로 확정 거절은 미리보기와 저장에서 같다",
    rulePreview.code === "human_only" && ruleWrite.code === "human_only", [rulePreview.code,ruleWrite.code]);
  const preview=await act("agent_trigger_preview",{agent:key,trigger:"post",revision:0,patch:spec});
  {
    const {values:v,sources:s}=preview.json?.effective ?? {};
    chk("업무의 켬 상태와 사건의 출처·지연·재시도·만료가 같은 설정에서 계산된다",
      v?.dutyEnabled===true && s?.dutyEnabled==="duty" && v.triggerEnabled===true &&
      v.source===app && v.trigger==="event" && v.event==="post" && v.filter?.tag==="work" &&
      v.delaySeconds===90 && v.retries===2 && v.queueTimeoutSec===86400 && v.backoff===10 &&
      ["triggerEnabled","delaySeconds","trigger","source","event","filter","retries"].every(k=>s[k]==="trigger"),v);
    const later=await act("agent_trigger_preview",{agent:key,trigger:"post",revision:0,
      patch:{...spec,delay_seconds:91}});
    chk("지연 시간만 달라도 미리보기의 설정 판이 달라진다",
      !!later.json?.settings_revision && later.json.settings_revision!==preview.json?.settings_revision);
    const timed = {trigger:"post",revision:0,patch:{...spec,queue_timeout_sec:56,retry_seconds:9}};
    const tool = await act("agent_trigger_preview",{agent:key,...timed});
    const api = await rest(credential,"POST","/api/ui/record/agents/"+key+"/trigger/preview",timed);
    const effective = tool.json?.effective;
    chk("호출의 대기 기한과 재시도 간격을 API와 MCP에서 같은 값과 출처로 확인한다",
      tool.ok && api.status===200 && effective?.values.queueTimeoutSec===56 && effective.values.backoff===9 &&
      effective.sources.queueTimeoutSec==="trigger" && effective.sources.backoff==="trigger" &&
      s?.queueTimeoutSec==="product" && s?.backoff==="product" &&
      tool.json.settings_revision===api.json?.settings_revision && tool.json.settings_revision!==preview.json?.settings_revision &&
      JSON.stringify(effective)===JSON.stringify(api.json?.effective),[api.status,s?.queueTimeoutSec,s?.backoff]);
  }
  const before=await rules();
  const sample={event_id:"pretend-1",fields:{tag:"work",subject:"보고",extra:"비공개 입력"}};
  const tryRule=(field,event_id=sample.event_id)=>act("agent_trigger_preview",{agent:key,trigger:"mock",revision:0,
    patch:{...spec,mapping:{title:"subject"}},sample:{...sample,event_id,fields:{...sample.fields,tag:field}}});
  const positive=await tryRule("work"),negative=await tryRule("unrelated");
  chk("가상 사건은 일치·변환·남은 횟수를 계산하고 업무를 예약하거나 시작하지 않는다",
    positive.json?.simulation?.would_execute && positive.json.simulation.sender_check==="receipt_only" &&
    positive.json.simulation.duplicate===false && positive.json.simulation.daily_remaining===24 &&
    JSON.stringify(positive.json.simulation.fields)==='{"title":"보고"}' &&
    negative.json?.simulation?.matched===false && negative.json.simulation.reasons.length>0 &&
    !(await sql(W1,"SELECT id FROM agent_event_queue")).length,positive.text?.slice(0,160));
  chk("실제 앱의 사건·요청만 선택지에 있고 미리보기는 무효과",preview.ok && preview.json?.decision==="apply" &&
    before?.triggers.length===0 && before?.sources[0].app===app && before.sources[0].requests[0].key==="brief",preview.text?.slice(0,200));
  const created=await make("post",spec);
  const identical=await act("agent_trigger_preview",{agent:key,trigger:"post",revision:1,patch:spec});
  chk("바꾸지 않은 호출도 미리보기로 상속값과 이전 설정 판을 확인한다",
    identical.json?.decision==="unchanged" && identical.json.revision===1 &&
    !!preview.json?.settings_revision && identical.json?.settings_revision===preview.json.settings_revision &&
    JSON.stringify(identical.json.effective)===JSON.stringify(preview.json.effective),identical.json?.decision);
  const second=await make("other",{...spec,duty:"check"});
  const duplicate=await make("overlap",spec);
  chk("두 업무와 겹친 구독 모두 별도 승인 없이 등록한다", [created,second,duplicate].every(x=>x.json?.status==="applied"&&x.json?.revision===1),created.text?.slice(0,200));
  const bad = await Promise.all([make("post",{enabled:false}),make("new",{...spec,app:"another"}),make("bad",{...spec,member:"u2"}),make("missing",{...spec,name:"private"})]);
  chk("지난 판, 허용하지 않은 앱·수신자와 선언하지 않은 사건을 거절한다",bad.every(x=>!x.ok));
  const msg = { kind:"event",name:"post",event_id:"p1",fields:{tag:"work"} };
  const verifySender=async()=>{
    const [rule]=await sql(W1,`SELECT t.*,a.stage,a.routines,a.requesters,a.sponsor_member
      FROM agent_work_trigger t JOIN agent a ON a.key=t.agent_key
      WHERE t.agent_key=$1 AND t.key='overlap'`,[key]);
    return inW(W1,()=>simulateSignal(rule,who,{...msg,event_id:"sender-check"}));
  };
  const verified=await verifySender();
  const shadowed=await act("agent_trigger_preview",{agent:key,trigger:"post",revision:1,patch:{priority:-1},sample});
  chk("검증한 발신자의 규칙만 고르고 같은 업무의 다른 호출이 우선되면 실행하지 않는다",
    verified.would_execute && verified.sender_check==="verified" && shadowed.json?.simulation?.matched &&
    !shadowed.json.simulation.would_execute && shadowed.json.simulation.reasons.some(r=>r.includes("우선")) &&
    !(await sql(W1,"SELECT id FROM agent_event_queue")).length);
  {
    const loop={...msg,event_id:"from-agent"};
    const viaTool=await act("app_signal",loop);
    const viaApi=await rest(credential,"POST","/api/ui/app-signal",loop);
    const pending=await sql(W1,"SELECT id FROM agent_event_queue WHERE signal->>'event_id'=$1",[loop.event_id]);
    chk("업무 실행 자격으로 원래 앱의 사건을 다시 발행해 자기 자신을 호출할 수 없다",
      !viaTool.ok && [401,403].includes(viaApi.status) && !pending.length,[viaTool.ok,viaApi.status,pending.length]);
  }
  const emit = (event_id,props={})=>inW(W1,()=>enqueueSignal(app,who,{...msg,event_id,...props}));
  const appTicket=await inW(W1,()=>mintAppToken(who,app,who));
  const direct = await rest(appTicket.token,"POST","/api/ui/app-signal",{...msg,event_id:"two-paths"});
  const same = await callIt(appTicket.token,"app_signal",{...msg,event_id:"two-paths"});
  const replayed=(await tryRule("work","two-paths")).json?.simulation;
  chk("이미 받은 번호로 시험하면 중복이라고 표시하고 실행하지 않는다",replayed?.duplicate===true && !replayed.would_execute,replayed);
  chk("앱의 실제 사용자 동의와 토큰으로 API와 MCP를 함께 호출해도 중복되지 않는다",
    direct.status===200&&direct.json?.ids?.length===2&&same.ok&&same.json?.replayed&&same.json.ids[0]===direct.json.ids[0],
    [direct.status,JSON.stringify(direct.json)?.slice(0,100),same.text?.slice(0,100)]);
  for(const id of direct.json?.ids??[]) {
    const canceled = await callIt(appTicket.token,"app_signal_cancel",{id});
    const status=await rest(appTicket.token,"GET","/api/ui/app-signal?id="+encodeURIComponent(id));
    chk("앱이 직접 취소하고 다시 읽은 상태가 같다",canceled.json?.state==="canceled"&&status.json?.state==="canceled");
  }
  const a=await emit("p1");
  const again=await emit("p1");
  chk("같은 사건에 같은 업무는 한 번씩만 접수한다",a.ids.length===2 && again.replayed && JSON.stringify(a.ids)===JSON.stringify(again.ids));
  chk("다른 웍스·내용이 다른 재전달·다른 사용자의 요청을 거절한다",
    (await attempt(()=>inW(W2,()=>enqueueSignal(app,who,msg)))).threw &&
    (await attempt(()=>emit("p1",{fields:{tag:"changed"}}))).threw &&
    (await attempt(()=>inW(W1,()=>signalReceipt(app,"u2",a.ids[0])))).threw);
  const sent=[];
  const send=async request=>{sent.push(request);return {status:"accepted",runId:"r"+(100+sent.length),conversationId:"c1",ahead:0};};
  const sweep=(start=send)=>inW(W1,()=>deliverSignals(start));
  const ready=()=>sql(W1,"UPDATE agent_event_queue SET available_at=now()-interval '1 second' WHERE state='queued'");
  chk("시작 시각 전에는 대기한다",await sweep()===0);
  await ready();
  await Promise.all([sweep(),sweep()]);
  chk("독립 실행기 두 개에서 중복 없이 두 업무를 실행한다",sent.length===2 && new Set(sent.map(x=>x.routine)).size===2
    && sent.every(x=>x.requester.actor.memberId===null && x.requester.trigger==="event" && x.reply===null && x.handed===null));
  chk("받은 사건에 한해 다음 구간을 시작한다", await inW(W1,()=>validSignal(a.ids[0],key)));
  {
    const first=sent.find(s=>s.routine==="digest");
    const started=await inW(W1,()=>P.resolvePolicy({...run.input,runId:"r87900",requester:first.requester,dutyId:first.routine,eventId:first.eventId}));
    const [r]=await sql(W1,"SELECT settings FROM agent_run_policy WHERE run_id='r87900'");
    if (started.ok) {
      const eventToken = await token("r87900");
      const [duties,events]=await Promise.all(["agent_duties","agent_triggers"].map(name=>callIt(eventToken,name,{agent:key})));
      const previewDuty=await callIt(eventToken,"agent_duty_preview",{agent:key,duty:"digest",patch:{title:"사건을 검토한다"}});
      chk("앱 사건을 처리하는 독립 실행의 실제 토큰으로 자기 업무와 호출을 관리한다",
        [duties,events].every(x=>x.json?.management?.independent && x.json.management.requested_by===null && x.json.apply_allowed) &&
        previewDuty.json?.decision==="apply",[duties.ok,events.ok,previewDuty.ok]);
    }
    chk("실제 사건과 미리보기의 판이 같고 기록에는 조건 본문이 남지 않는다",
      started.ok && r?.settings?.settingsRevision===preview.json?.settings_revision &&
      r.settings.sources?.delaySeconds==="trigger" && r.settings.sources?.dutyEnabled==="duty" &&
      !JSON.stringify(r.settings).includes('"tag"'),[started.code,r?.settings?.sources]);
  }
  const call={kind:"request",app,name:"brief",duty:"digest"};
  const request=await make("answer",call);
  const conflict=await make("another-answer",{...call,duty:"check"});
  chk("결과가 필요한 업무 요청은 한 담당만 받는다",request.ok && !conflict.ok);
  {
    const memberToken = async userId => (await inW(W1, () => mintToken({ userId, memberId:userId, scopes, label:"device-cli" }, "pgt"))).token;
    const sponsor = await memberToken("sp"), colleague = await memberToken(who);
    const group = (info, kind) => info?.groups?.find(g => g.kind === kind)?.items ?? [];
    const rulesFor = info => group(info, "subscriptions");
    const detail = async tok => (await rest(tok, "GET", "/api/ui/app-properties?kind=installed&id=" + app)).json;
    const info = await detail(sponsor);
    const viaMcp = await callIt(sponsor, "app_properties", {kind:"installed",id:app});
    const visible = rulesFor(info);
    chk("앱 속성에서 책임자가 연결한 사건과 업무 요청은 선언과 구분하고 같은 업무의 규칙도 살린다",
      visible.length===4 && visible.filter(i=>i.name==="digest").length===3 &&
      visible.some(i=>i.reason==="업무 요청 · 요약") && visible.some(i=>i.reason==="사건 · 새 소식") &&
      group(info,"impact").some(i=>i.name.includes("업무 2개의 호출 규칙 4개")) &&
      !/공유 문서를 확인한다|delay_seconds|"match"|task_md/.test(JSON.stringify(info)),visible);
    chk("속성의 업무와 규칙은 화면과 도구에 같은 범위로 보인다",
      viaMcp.ok && visible.length>0 && JSON.stringify(visible)===JSON.stringify(rulesFor(viaMcp.json)));
    const hidden = await detail(colleague);
    chk("담당을 부를 수 있는 동료에게도 업무 열람 권한이 없으면 이름과 개수를 모두 숨긴다",
      group(hidden,"agents").some(i=>i.name==="편집") && !rulesFor(hidden).length &&
      !/digest|호출 규칙|overlap/.test(JSON.stringify(hidden)));
    const [{owner_member:maker}] = await sql(W1,"SELECT owner_member FROM org_app WHERE id=$1",[app]);
    const owned = async (member,tok) => { await sql(W1,"UPDATE org_app SET owner_member=$2 WHERE id=$1",[app,member]); return group(await detail(tok),"impact"); };
    const asSponsor = await owned("sp",sponsor), asColleague = await owned(who,colleague);
    await sql(W1,"UPDATE org_app SET owner_member=$2 WHERE id=$1",[app,maker]);
    const line = (items,name) => items.find(i=>i.name===name)?.reason;
    chk("앱을 끌 수 있는 책임자에게 멈추는 업무와 호출 규칙을 종류별로 알리고, 업무를 볼 수 없으면 건수만 알린다",
      /편집의/.test(line(asSponsor,"업무 2건")) && /편집의 .+ 3건/.test(line(asSponsor,"호출 규칙 4건")) &&
      !asSponsor.some(i=>i.name.includes("작동하지 않습니다")) &&
      line(asColleague,"업무 2건")==="볼 권한이 없는 항목 2건" && line(asColleague,"호출 규칙 4건")==="볼 권한이 없는 항목 4건" &&
      line(asColleague,"담당 에이전트 1건")==="편집", [asSponsor,asColleague]);
    await sql(W1,"UPDATE agent_work_trigger SET archived=true WHERE agent_key=$1 AND key='overlap'",[key]);
    const afterArchive = await detail(sponsor);
    await sql(W1,"UPDATE agent_work_trigger SET archived=false WHERE agent_key=$1 AND key='overlap'",[key]);
    chk("보관한 규칙은 실제 호출과 중지 영향에서 제외한다",rulesFor(afterArchive).length===3 &&
      group(afterArchive,"impact").some(i=>i.name.includes("업무 2개의 호출 규칙 3개")));
    await sql(W1,"UPDATE org_app SET installed_at=installed_at+interval '1 microsecond' WHERE id=$1",[app]);
    const reinstalled = await detail(sponsor);
    await sql(W1,"UPDATE org_app SET installed_at=installed_at-interval '1 microsecond' WHERE id=$1",[app]);
    chk("동일한 판으로 다시 설치한 앱에 이전 설치의 규칙과 업무 수가 보이지 않는다",
      reinstalled?.status==="active" && !rulesFor(reinstalled).length && !JSON.stringify(reinstalled).includes("호출 규칙"));
    const connection = (info,trigger) => info?.connections?.find(c=>c.key==="trigger:"+trigger);
    const offered = info => info?.sources?.find(s=>s.app===app);
    const publish = source=>sql(W1,"UPDATE org_app SET version=$2, manifest=$3 WHERE id=$1",[app,source.version,JSON.stringify(source)]);
    const extra = await make("temporary",{...spec,match:{tag:"temporary"}});
    const noSignal = { ...manifest, version:"1.0.1", permissions: {
      ...manifest.permissions, tools:manifest.permissions.tools.filter(name => name!=="app_signal"),
    } };
    await publish(noSignal);
    const noSender = await detail(sponsor);
    const rejected = await attempt(()=>emit("removed-signal"));
    chk("같은 설치의 새 판이 발신 도구를 뺐으면 사건과 요청은 남아도 규칙과 중지 영향에는 세지 않는다",
      rejected.threw && group(noSender,"events").length===1 && group(noSender,"jobs").length===1 &&
      !rulesFor(noSender).length && !JSON.stringify(noSender).includes("호출 규칙"));
    const stopped=await rules();
    const lost=connection(stopped,"post");
    chk("C06a 발신 도구를 뺀 앱은 선택지에서 빠지고 기존 연결은 저장값을 지킨 채 발신 중지 사유를 알린다",
      !offered(stopped) && stopped?.triggers?.find(t=>t.key==="post")?.spec.enabled &&
      lost?.enabled===true && lost.on===false && /발신 도구/.test(lost.reason) && connection(stopped,"answer")?.on===false &&
      connection(stopped,"answer")?.reason===lost.reason);
    const trial=await act("agent_trigger_preview",{agent:key,trigger:"post",revision:1,sample});
    const blocked=await make("missing-tool",{...spec,enabled:false});
    const denied=await verifySender();
    chk("C06b 발신 도구 없이 새 구독 등록과 양쪽 미리보기 및 실제 접수를 차단한다",
      !trial.ok && !blocked.ok && lost?.reason && trial.text.includes(lost.reason) && blocked.text.includes(lost.reason) &&
      !denied.would_execute && denied.reasons.includes(lost.reason) && rejected.status===403 &&
      !await inW(W1,()=>validSignal(a.ids[0],key)));
    const disable=await make("temporary",{enabled:false},1);
    const resume=await make("temporary",{enabled:true},2);
    const archive=await make("temporary",undefined,resume.ok ? 3 : 2,{remove:true});
    chk("C06c 발신 불가 규칙도 끄거나 보관할 수 있고 다시 켜기는 막는다",
      extra.ok && disable.json?.revision===2 && !resume.ok && archive.json?.revision===3);
    const reduced=provides=>parseAppManifest({id:app,version:"1.0.2",title:"소식",permissions:{tools:["app_signal"]},provides});
    await publish(reduced({requests:manifest.provides.requests}));
    const requestOnly=await rules(), noEvent=connection(requestOnly,"post");
    chk("C06d 사건만 없앤 판에서는 그 사건의 연결만 멈추고 업무 요청은 받는다",
      noEvent?.on===false && /사건/.test(noEvent.reason) && connection(requestOnly,"answer")?.on &&
      offered(requestOnly)?.events.length===0 && offered(requestOnly)?.requests[0]?.key==="brief" &&
      !(await tryRule("work")).ok && (await attempt(()=>emit("removed-event"))).status===403 &&
      rulesFor(await detail(sponsor)).length===1);
    await publish(reduced({events:manifest.provides.events}));
    const eventOnly=await rules(), noRequest=connection(eventOnly,"answer");
    chk("C06e 업무 요청만 없앤 판에서는 그 요청의 연결만 멈추고 사건은 유지한다",
      noRequest?.on===false && /업무 요청/.test(noRequest.reason) && connection(eventOnly,"post")?.on &&
      offered(eventOnly)?.requests.length===0 && offered(eventOnly)?.events[0]?.key==="post" &&
      (await attempt(()=>emit("removed-request",{kind:"request",name:"brief"}))).status===403);
    await publish(manifest);
    const restored=await rules();
    chk("C06f 같은 설치의 발신 도구와 선언을 복구하면 보관된 규칙을 제외하고 다시 작동한다",
      connection(restored,"post")?.on && connection(restored,"post")?.reason===null &&
      connection(restored,"answer")?.on && !connection(restored,"temporary") &&
      offered(restored)?.events.length===1 && offered(restored)?.requests.length===1 &&
      (await verifySender()).would_execute && await inW(W1,()=>validSignal(a.ids[0],key)));
  }
  const receipt=await emit("q1",{kind:"request",name:"brief"});
  await sweep();
  const got=sent.at(-1);
  chk("모든 앱 요청이 실제 실행기의 입력 검사를 통과한다",sent.every(x=>!workError(x)),sent.map(workError));
  chk("앱은 담당 이름 없이 업무 요청을 보내며 답할 자리를 바꿀 수 없다",receipt.ids.length===1 && got.requester.appId===app &&
    got.requester.actor.memberId===who && got.handed?.audience.scope==="group" && got.routine==="digest");
  const delayed=await emit("p2");
  const canceled=await inW(W1,()=>signalReceipt(app,who,delayed.ids[0],true));
  chk("보낸 앱의 동일 구성원이 대기 중에만 직접 취소한다",canceled.state==="canceled");
  const off=await make("post",{enabled:false},1);
  const againOn=await make("post",undefined,2,{undo:off.json?.change_request_id});
  chk("본인이 멈춘 호출은 같은 변경을 되돌릴 수 있다",off.json?.revision===2 && againOn.json?.revision===3,againOn.text?.slice(0,170));
  await emit("p3");
  await sql(W1,"UPDATE org_app_grant SET revoked_at=now() WHERE app_id=$1",[app]);
  const denied=await verifySender();
  chk("발행 권한을 철회한 사용자의 모의 호출도 실제 발송과 마찬가지로 거절한다",
    !denied.allowed && !denied.would_execute && denied.sender_check==="denied" && !denied.fields &&
    (await attempt(()=>emit("sender-check"))).status===403);
  await ready(); await sweep();
  chk("승인 회수 뒤 대기와 재개를 중단한다",sent.length===3 && !await inW(W1,()=>validSignal(a.ids[1],key)));
  await sql(W1,"UPDATE org_app_grant SET revoked_at=NULL WHERE app_id=$1",[app]);
  const retry=await emit("p4"); await ready();
  await sweep(async()=>({status:"busy",runId:"r123"}));
  const queued=await sql(W1,"SELECT * FROM agent_event_queue WHERE id=ANY($1)",[retry.ids]);
  chk("일시적인 혼잡은 같은 접수 번호로 재시도한다",queued.every(x=>x.state==="queued"&&x.attempts===1));
  await ready(); await sweep();
  chk("재시도는 최초 사건 번호 유지",sent.length===5 && sent.slice(3).every(x=>retry.ids.includes(x.eventId)));
  {
    const readDuties = async()=>(await act("agent_duties",{agent:key})).json;
    const status = async()=> (await sql(W1,`SELECT (SELECT count(*)::int FROM agent_work_trigger WHERE NOT archived AND spec->>'duty'='joined') AS triggers,
      (SELECT count(*)::int FROM org_cron WHERE id='agent:editor:joined') AS cron,
      (SELECT count(*)::int FROM change_request WHERE payload->>'duty'='joined') AS reviews`))[0];
    const start = await readDuties();
    const draft = { agent:key,duty:"joined",revision:start.revision,reason:"콘텐츠를 매주 확인하고 사건 때도 실행한다",
      patch:{title:"연결",task_md:"게시한 글을 훑는다",enabled:true,cron:"0 9 * * 3"},
      triggers:[{trigger:"joined-post",revision:0,patch:{kind:"event",app,name:"post",match:{tag:"books"},delay_seconds:12}}] };
    const preview = await act("agent_duty_preview",draft), beforeApply=await status();
    chk("업무·예약·호출을 함께 검토해도 변경안과 행을 만들지 않는다",
      preview.json?.decision==="apply" && preview.json?.triggers?.[0]?.after?.duty==="joined"
      && preview.json?.triggers?.[0]?.after?.delay_seconds===12 && !beforeApply.reviews && !beforeApply.cron && !beforeApply.triggers);
    const submit=(body={})=>act("agent_duty_set",{...draft,...body});
    const invalid=await submit({triggers:[...draft.triggers,{trigger:"bad-input",revision:0,patch:{...spec,duty:"check"}}]});
    const occupied=await submit({triggers:[...draft.triggers,{trigger:"old-request",revision:0,patch:{...call,duty:"joined"}}]});
    const afterFailed=await status();
    chk("묶은 업무에서 다른 업무를 바꾸거나 이미 담당이 있는 요청을 가져오지 않는다",
      !invalid.ok && !occupied.ok && (await readDuties()).revision===start.revision &&
      !afterFailed.triggers && !afterFailed.cron && !afterFailed.reviews);
    const added=await submit({op_key:"combined-join"}), repeated=await submit({op_key:"combined-join"});
    const inserted=await status();
    chk("기본은 무승인이고 한 변경 번호로 업무·일정·규칙을 같이 적용한다",
      added.json?.status==="applied" && added.json?.change_request_id===repeated.json?.change_request_id &&
      added.json?.triggers?.[0]?.revision===1 && inserted.reviews===1 && inserted.cron===1 && inserted.triggers===1,
      [added.json?.status,inserted]);
    if (added.json?.triggers?.length) {
       const repeated={trigger:"joined-post",revision:1,patch:{delay_seconds:12}};
       const sameTwice=await act("agent_duty_preview",{...draft,revision:(await readDuties()).revision,
         patch:{title:"중복 확인"},triggers:[repeated,{...repeated,patch:{delay_seconds:45}}]});
       chk("첫 변경이 기존 값과 같아도 한 업무 요청에서 같은 트리거를 두 번 쓰지 못한다",!sameTwice.ok,sameTwice.text.slice(0,125));
      const swap={...draft,patch:{title:"내용 변경"},triggers:[{trigger:"joined-post",revision:1,patch:{delay_seconds:25,execution:{readOnly:true}}}],
        revision:(await readDuties()).revision};
      const newer=await submit(swap);
      const reverse=async undo => act("agent_duty_set",{agent:key,duty:"joined",reason:"직전 설정 복구",revision:(await readDuties()).revision,undo});
      const back=await reverse(newer.json?.change_request_id);
      const restored=(await rules()).triggers.find(x=>x.key==="joined-post");
      chk("묶음 변경과 되돌리기가 같은 호출 규칙의 앞 판만 복원한다",newer.json?.status==="applied" &&
        back.json?.status==="applied" && restored?.revision===3 && restored.spec.delay_seconds===12 &&
        (await readDuties()).duties.find(x=>x.key==="joined")?.title==="연결");
      chk("업무와 함께 되돌려도 나중에 추가한 호출별 실행 설정은 남지 않는다",
        !!restored?.spec && !Object.hasOwn(restored.spec,"execution"),restored?.spec?.execution);
      const changed=await make("joined-post",{delay_seconds:20},restored.revision);
      const stale=await reverse(added.json.change_request_id);
      chk("먼저 바뀐 규칙이 있으면 업무 쪽만 되돌리지 않는다",changed.ok && !stale.ok && (await status()).cron===1);
      const current = (await readDuties()).revision;
      const limit = { agent:key, duty:"joined", revision:current, reason:"실행 시간 조정", patch:{ timeout_min:30 },
        triggers:[{ trigger:"joined-post", revision:4, patch:{ execution:{ timeoutSec:1200 } } }] };
      const setLimit = await act("agent_duty_set",limit);
      const smaller = { agent:key, duty:"joined", revision:(await readDuties()).revision, reason:"제한 변경", patch:{ timeout_min:10 } };
      const inspect = await act("agent_duty_preview",smaller);
      const alone = await act("agent_duty_set",smaller);
      chk("기존 호출보다 업무 시간을 줄이면 미리보기와 저장에서 같은 이유로 막는다",
        setLimit.json?.status==="applied" && !inspect.ok && !alone.ok &&
        (await readDuties()).revision===smaller.revision, [setLimit.json?.status,inspect.ok,alone.ok]);
      const together = await act("agent_duty_set",{ ...smaller, triggers:[
        { trigger:"joined-post", revision:5, patch:{ execution:{ timeoutSec:300 } } }] });
      chk("업무 시간과 호출 시간을 맞춰 함께 줄이면 적용한다", together.json?.status==="applied",together.text.slice(0,135));
    }
  }
  const restricted=await make("post",{execution:{readOnly:true,tools:[]}},3);
  const reverted=await make("post",undefined,4,{undo:restricted.json?.change_request_id});
  const revertedSpec=(await rules()).triggers.find(x=>x.key==="post")?.spec;
  chk("단독 되돌리기는 당시 없던 실행 설정을 지워 상속으로 복구한다",
    restricted.json?.revision===4 && reverted.json?.revision===5 && !!revertedSpec && !Object.hasOwn(revertedSpec,"execution"),
    [restricted.json?.status,reverted.json?.status,revertedSpec?.execution]);
  const pending=await emit("p5");
  const leased=await emit("p6");
  await sql(W1,"UPDATE agent_event_queue SET state='starting', attempts=1,lease_until=now()+interval '2 minutes' WHERE id=ANY($1) AND duty_key='digest'",[leased.ids]);
  const pause=async enabled=>act("agent_duty_set",{agent:key,duty:"digest",reason:"호출 대기 확인",
    revision:(await act("agent_duties",{agent:key})).json.revision,patch:{enabled}});
  const stop=await pause(false), resume=await pause(true);
  const states=await sql(W1,"SELECT duty_key,state FROM agent_event_queue WHERE id=ANY($1) ORDER BY duty_key",[pending.ids]);
  chk("맡은 일을 잠시 멈췄다가 재개해도 중지 당시의 요청은 다른 업무에 영향 없이 취소된다",
    stop.json?.status==="applied" && resume.json?.status==="applied" &&
    states.some(r=>r.duty_key==="digest"&&r.state==="canceled") && states.some(r=>r.duty_key==="check"&&r.state==="queued"),states);
  await sql(W1,"UPDATE agent_event_queue SET lease_until=now()-interval '5 seconds' WHERE id=ANY($1) AND state='starting'",[leased.ids]);
  await sweep();
  const leasedRow=(await sql(W1,"SELECT state,attempts FROM agent_event_queue WHERE id=ANY($1) AND duty_key='digest'",[leased.ids]))[0];
  chk("업무를 껐다 켠 뒤 처리 중이던 호출의 대기 시간이 끝나도 재시작하지 않는다",
    leasedRow?.state==="canceled" && leasedRow?.attempts===1 && !sent.some(r=>leased.ids.includes(r.eventId)),leasedRow);
  {
    const { createRuntime } = await import(D+"/agent-runtime/runtime.js");
    const { FixedPolicy, FakeExecutor } = await import(D+"/agent-runtime/examples.js");
    const policy = new FixedPolicy();
    policy.routines.set("digest",{title:"문서",text:"요약",timeoutMin:null,feedbackIds:[]});
    const runtime = createRuntime({policy:()=>policy,messenger:()=>null,executor:new FakeExecutor(),
      account:async()=>({use:{kind:"auto",provider:"anthropic"},availability:{available:true,code:"ready"}}),
      isManager:async()=>false,later:()=>{}});
    // 처리기가 규칙을 확인한 뒤 실제 접수 거래까지 잠시 멈췄다고 가정한다.
    const late=sent.find(r=>r.routine==="digest" && r.requester.trigger==="event");
    const rowFor=async (ref)=>(await sql(W1,"SELECT * FROM agent_event_queue WHERE id=ANY($1) AND duty_key='digest'",[ref.ids]))[0];
    const start=async (row)=>inW(W1,()=>runtime.startWork({...late,eventId:row.id,requester:{...late.requester,signalId:row.id}}));
    const stale=await start(await rowFor(leased));
    const previous=await sql(W1,"SELECT id FROM org_agent_run WHERE source_event=ANY($1)",[leased.ids]);
    chk("중지가 먼저 처리되면 기다리던 처리기가 나중에 실행을 만들어도 접수하지 않는다",stale.status==="refused" && previous.length===0,stale.status);
    const live=await emit("p7");
    await sql(W1,"UPDATE agent_event_queue SET state='starting',attempts=1,lease_until=now()+interval '2 minutes' WHERE id=ANY($1) AND duty_key='digest'",[live.ids]);
    const fresh=await start(await rowFor(live));
    await pause(false);
    const after=await rowFor(live);
    chk("실행이 먼저 접수되면 즉시 중지해도 접수 여부와 실행 번호가 일치한다",
      fresh.status==="accepted" && after.state==="accepted" && after.run_id===fresh.runId && !after.lease_until,
      [fresh.status,after.state]);
    await pause(true);
  }
  const human=(await inW(W1,()=>mintToken({userId:"u1",memberId:"u1",scopes,label:"device-cli"},"pgt"))).token;
  chk("사람이 앱 이름을 입력해서 대신 호출하지 못한다",(await rest(human,"POST","/api/ui/app-signal",msg)).status===403);
  {
    const phase=await make("post",{delay_seconds:12},5);
    const event=await emit("p8");
    const target=(await sql(W1,"SELECT id FROM agent_event_queue WHERE id=ANY($1) AND duty_key='digest'",[event.ids]))[0];
    await sql(W1,"UPDATE org_app SET installed_at=installed_at+interval '1 microsecond' WHERE id=$1",[app]);
    const prior=await attempt(()=>inW(W1,()=>signalReceipt(app,who,target.id)));
    const next=await emit("p9");
    const reset=await make("post",undefined,6,{undo:phase.json?.change_request_id});
    chk("같은 초에 같은 판을 다시 설치하면 이전 사건을 조회하거나 구독·되돌리기를 승계할 수 없다",
      phase.json?.revision===6 && !!prior.threw && next.ids.length===0 && !reset.ok,[phase.json?.revision,prior.threw,next.ids.length,reset.ok]);
    const detached = await act("agent_duty_preview", { agent:key, duty:"joined",
      revision:(await act("agent_duties",{agent:key})).json.revision, patch:{ timeout_min:1 } });
    chk("재설치 전의 구독이 현재 업무의 시간 변경을 막지 않는다",
      detached.ok && detached.json?.decision==="apply",detached.text?.slice(0,150));
    const reassigned=await make("new-answer",{...call,duty:"check"});
    const duplicate=await make("another-new",call);
    const picked=await emit("q-new",{kind:"request",name:"brief"});
    const assigned=await sql(W1,"SELECT duty_key FROM agent_event_queue WHERE id=ANY($1)",[picked.ids]);
    chk("재설치한 앱의 새 담당은 한 명만 등록되고 이전 설치의 요청 규칙은 받지 않는다",
      reassigned.ok && !duplicate.ok && assigned.length===1 && assigned[0].duty_key==="check",
      [reassigned.text?.slice(0,125),assigned]);
  }
  await define(W1,{key, routines:duties.slice(1)});
  chk("보관한 업무를 부르는 구독은 자동 중지한다",(await rules()).triggers.every(t=>t.spec.duty!=="digest"||!t.spec.enabled));
  {
    const { writeAgentJobPolicyRow }=await import(D+"/agent-jobs/store.js");
    const { invalidateAgentJobPolicyCache }=await import(D+"/org/policies/agent-job-policy.js");
    await inW(W1,async()=>{
      await writeAgentJobPolicyRow({max_timeout_min:30});
      invalidateAgentJobPolicyCache();
    });
    const revision=(await act("agent_duties",{agent:key})).json.revision;
    const duty=await act("agent_duty_set",{agent:key,duty:"check",revision,reason:"호출의 상속 설정을 확인한다",
      patch:{timeout_min:60,execution:{model:"gpt-5.4"}}});
    const inspect=execution=>act("agent_trigger_preview",{agent:key,trigger:"new-answer",revision:1,patch:{execution}});
    const capped=await inspect({timeoutSec:2400});
    const reduced=await inspect({timeoutSec:1200});
    chk("호출의 시간도 웍스 상한까지 줄이고 더 짧게 정한 시간은 그대로 둔다",
      duty.json?.status==="applied" && capped.json?.requested_timeout?.timeoutSec===2400 &&
      capped.json.requested_timeout.source==="trigger" && capped.json.effective.values.timeoutSec===1800 &&
      capped.json.effective.sources.timeoutSec==="workspace" && reduced.json?.effective?.values.timeoutSec===1200 &&
      reduced.json.effective.sources.timeoutSec==="trigger",[duty.json?.status,capped.json?.effective,reduced.json?.effective]);
    const invalid=await inspect({readOnly:true});
    const rejected=await make("new-answer",{execution:{readOnly:true}},1);
    chk("업무에서 물려받은 모델과 호출에서 정한 읽기 전용이 충돌하면 미리보기와 저장에서 모두 사유를 알린다",
      [invalid,rejected].every(r=>!r.ok && /읽기 전용/.test(r.text)) &&
      (await rules()).triggers.find(t=>t.key==="new-answer")?.revision===1);
  }
  {
    await sql(W1,`INSERT INTO decision_right(agent_id,area,tier,ratifier,basis_md,valid_from,created_by,created_at)
      SELECT id,'authority','pre_approval','sp2','승인 담당 분리',now(),'boss',now() FROM agent WHERE key=$1`,[key]);
    const web=(member,name,opts)=>inW(W1,()=>record.call(name,{surface:"web",member,admin:member==="boss"},
      {agent:key,reason:"담당자 대조",apply:true,...opts}));
    const duty={duty:"check",patch:{title:"제목 변경"},revision:(await act("agent_duties",{agent:key})).json.revision};
    const trigger={trigger:"new-answer",revision:1,patch:{enabled:false}};
    for (const [name,opts] of [["agent_duty",duty],["agent_trigger",trigger]]) {
      const preview=await web("sp",name+"_preview",opts);
      const submitted=await web("sp",name+"_set",opts);
      const admin=await web("boss",name+"_preview",opts);
      chk("화면 미리보기와 저장이 별도 판정자를 일치시킨다 "+name,
        preview.decision==="review" && submitted.status==="proposed" && submitted.judge==="sp2" && admin.decision==="apply",
        [preview.decision,submitted.status,submitted.judge,admin.decision]);
    }
  }
  {
    // 수습의 첫 줄이 실제 판정과 같은지 같은 실행 토큰으로 확인한다.
    const trainee="trainee",change=(name,body)=>callIt(own,name,{agent:trainee,reason:"수습 중 변경",...body});
    await define(W1,{key:trainee,name:"수습 담당",stage:"probation",sponsor_member:"sp",charter_md:"정보 관리",
      routines:[duties[0]],requesters:[{kind:"all"},{kind:"app",id:app}]});
    const work=await open({agent:trainee,conv:null,mode:"autonomous",
      requester:{...run.input.requester,actor:{...run.input.requester.actor,externalId:"agent:"+trainee}},
      audience:{...run.input.audience,placeKey:"lively:work:"+trainee}});
    const own=await token(work.id),text=work.r.policy?.instructions ?? "";
    const {revision}=(await callIt(own,"agent_duties",{agent:trainee})).json;
    const duty=await change("agent_duty_set",{duty:"digest",revision,patch:{task_md:"공유 문서의 바뀐 곳을 확인한다"}});
    const trigger=await change("agent_trigger_set",{trigger:"own",revision:0,patch:spec});
    chk("수습 담당도 자기 업무와 호출 규칙은 승인 없이 바꾸고, 시작 글도 그렇게 알린다",
      duty.json?.status==="applied" && trigger.json?.status==="applied" && text.includes("네 업무와 호출 규칙은 스스로 바꾼다") && !text.includes("제안만"),
      [duty.text?.slice(0,160),trigger.text?.slice(0,160),text.slice(0,240)]);
    const role=await callIt(own,"agent_define",{key:trainee,charter_md:"다른 역할",reason:"역할을 넓힌다"});
    const tools=await callIt(own,"agent_define",{key:trainee,tools_off:["knowledge_delete"],reason:"도구를 바꾼다"});
    const decision=await callIt(own,"decision_record",{state:"final",area:"ops",weight:"small_reversible",title:"정리 순서를 바꾼다",
      chosen_md:"새 자료부터 정리한다",rationale_md:"되돌리기 쉽다"});
    const [kept]=await sql(W1,"SELECT charter_md,tools_off FROM agent WHERE key=$1",[trainee]);
    chk("수습 담당의 역할·도구 변경과 결정권이 없는 결정은 책임자의 판정을 기다린다",
      [role,tools,decision].every(r=>r.json?.status==="proposed" && r.json.judge==="sp") &&
      kept.charter_md==="정보 관리" && !kept.tools_off?.length && /결정권을 받지 않은 결정과 역할·도구 변경은 제안하고 사람이 정한다/.test(text),
      [role.text?.slice(0,200),tools.text?.slice(0,200),decision.text?.slice(0,300)]);
  }
});
