// 공개한 앱의 선언, 실제 에이전트 토큰, 강제 행 보안과 기존 업무 기록을 함께 지난다.
// 하네스만 대역으로 바꿔 업무를 실제로 실행하거나 외부에 보내지 않는다.
import { D, policyWorld } from "./test-world.mjs";
await policyWorld("app_triggers", async ({ W1, W2, inW, sql, chk, define, open, callIt, token, attempt, mintToken, rest, scopes }) => {
  const { enqueueSignal, deliverSignals, signalReceipt, validSignal } = await import(`${D}/agent-runtime/event-queue.js`);
  const { parseAppManifest } = await import(`${D}/apps/manifest.js`);
  const { mintAppToken } = await import(D+"/apps/principal.js");
  const { workError } = await import(D+"/agent-runtime/contract.js");
  const key="editor", app="news", who="u1";
  const manifest = parseAppManifest({ id:app, version:"1.0.0", title:"소식", permissions:{tools:["app_signal"]},
    provides:{events:[{key:"post",title:"새 소식"}],requests:[{key:"brief",title:"요약"}]} });
  await sql(W1,"INSERT INTO org_app (id, version, manifest, status, title, content_hash) VALUES ($1,'1.0.0',$2,'active','소식','source')",[app,JSON.stringify(manifest)]);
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
  const preview=await act("agent_trigger_preview",{agent:key,trigger:"post",revision:0,patch:spec});
  const before=await rules();
  chk("실제 앱의 사건·요청만 선택지에 있고 미리보기는 무효과",preview.ok && preview.json?.decision==="apply" &&
    before?.triggers.length===0 && before?.sources[0].app===app && before.sources[0].requests[0].key==="brief",preview.text?.slice(0,200));
  const created=await make("post",spec);
  const second=await make("other",{...spec,duty:"check"});
  const duplicate=await make("overlap",spec);
  chk("두 업무와 겹친 구독 모두 별도 승인 없이 등록한다", [created,second,duplicate].every(x=>x.json?.status==="applied"&&x.json?.revision===1),created.text?.slice(0,200));
  const bad = await Promise.all([make("post",{enabled:false}),make("new",{...spec,app:"another"}),make("bad",{...spec,member:"u2"}),make("missing",{...spec,name:"private"})]);
  chk("지난 판, 허용하지 않은 앱·수신자와 선언하지 않은 사건을 거절한다",bad.every(x=>!x.ok));
  const msg = { kind:"event",name:"post",event_id:"p1",fields:{tag:"work"} };
  const emit = (event_id,props={})=>inW(W1,()=>enqueueSignal(app,who,{...msg,event_id,...props}));
  const appTicket=await inW(W1,()=>mintAppToken(who,app,who));
  const direct = await rest(appTicket.token,"POST","/api/ui/app-signal",{...msg,event_id:"two-paths"});
  const same = await callIt(appTicket.token,"app_signal",{...msg,event_id:"two-paths"});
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
  const call={kind:"request",app,name:"brief",duty:"digest"};
  const request=await make("answer",call);
  const conflict=await make("another-answer",{...call,duty:"check"});
  chk("결과가 필요한 업무 요청은 한 담당만 받는다",request.ok && !conflict.ok);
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
      const swap={...draft,patch:{title:"내용 변경"},triggers:[{trigger:"joined-post",revision:1,patch:{delay_seconds:25}}],
        revision:(await readDuties()).revision};
      const newer=await submit(swap);
      const reverse=async undo => act("agent_duty_set",{agent:key,duty:"joined",reason:"직전 설정 복구",revision:(await readDuties()).revision,undo});
      const back=await reverse(newer.json?.change_request_id);
      const restored=(await rules()).triggers.find(x=>x.key==="joined-post");
      chk("묶음 변경과 되돌리기가 같은 호출 규칙의 앞 판만 복원한다",newer.json?.status==="applied" &&
        back.json?.status==="applied" && restored?.revision===3 && restored.spec.delay_seconds===12 &&
        (await readDuties()).duties.find(x=>x.key==="joined")?.title==="연결");
      const changed=await make("joined-post",{delay_seconds:20},restored.revision);
      const stale=await reverse(added.json.change_request_id);
      chk("먼저 바뀐 규칙이 있으면 업무 쪽만 되돌리지 않는다",changed.ok && !stale.ok && (await status()).cron===1);
    }
  }
  const pending=await emit("p5");
  const pause=async enabled=>act("agent_duty_set",{agent:key,duty:"digest",reason:"호출 대기 확인",
    revision:(await act("agent_duties",{agent:key})).json.revision,patch:{enabled}});
  const stop=await pause(false), resume=await pause(true);
  const states=await sql(W1,"SELECT duty_key,state FROM agent_event_queue WHERE id=ANY($1) ORDER BY duty_key",[pending.ids]);
  chk("맡은 일을 잠시 멈췄다가 재개해도 중지 당시의 요청은 다른 업무에 영향 없이 취소된다",
    stop.json?.status==="applied" && resume.json?.status==="applied" &&
    states.some(r=>r.duty_key==="digest"&&r.state==="canceled") && states.some(r=>r.duty_key==="check"&&r.state==="queued"),states);
  const human=(await inW(W1,()=>mintToken({userId:"u1",memberId:"u1",scopes,label:"device-cli"},"pgt"))).token;
  chk("사람이 앱 이름을 입력해서 대신 호출하지 못한다",(await rest(human,"POST","/api/ui/app-signal",msg)).status===403);
  await define(W1,{key, routines:duties.slice(1)});
  chk("보관한 업무를 부르는 구독은 자동 중지한다",(await rules()).triggers.every(t=>t.spec.duty!=="digest"||!t.spec.enabled));
});
