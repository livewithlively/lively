// 상한과 순환으로 시작하지 못한 호출의 기록. 실제 발행 경로로 막고, 화면과 도구가 읽는 목록에서 확인한다.
import { D,policyWorld } from "./test-world.mjs";
await policyWorld("blocked_calls",async ({ W1,W2,sql,inW,record,chk,define,attempt,open,token,callIt,mintToken,rest,scopes,own })=>{
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const {publishAppEvent,enqueueSignal}=await import(D+"/agent-runtime/event-queue.js");
  const {isSystemDeniedTable}=await import(D+"/db/firewall.js");
  const app="publisher", key="editor";
  const manifest=parseAppManifest({id:app,version:"1.0.0",title:"게시판",permissions:{tools:["app_signal"]},
    provides:{events:[{key:"published",title:"게시 완료"},{key:"reviewed",title:"검토 완료"}],requests:[{key:"brief",title:"요약"}]}});
  for (const ws of [W1,W2]) {
    await sql(ws,"INSERT INTO org_app(id,version,manifest,status,title,content_hash) VALUES($1,'1.0.0',$2,'active','게시판','test')",[app,JSON.stringify(manifest)]);
    await define(ws,{key,name:"편집",sponsor_member:"sp",charter_md:"검토",requesters:[{kind:"all"},{kind:"app",id:app}],
      routines:["digest","check","answer"].map(id=>({key:id,title:id,task_md:"새 글을 확인한다",enabled:true,cron:""}))});
  }
  await sql(W1,"INSERT INTO org_app_grant(app_id,member_id,tools) VALUES ($1,'u1',$2)",[app,JSON.stringify(manifest.permissions.tools)]);
  const web=(name,input,ws=W1)=>inW(ws,()=>record.call(name,{surface:"web",member:"sp",asker:"sp"},{agent:key,...input}));
  const revisions={};
  const set=async(trigger,patch,more={},ws=W1)=>{
    const out=await web("agent_trigger_set",{trigger,revision:revisions[ws+trigger]??0,patch,apply:true,reason:"호출 조정",...more},ws);
    revisions[ws+trigger]=out.revision;
    return out;
  };
  const listed=async(ws=W1)=>(await web("agent_triggers",{},ws)).blocked;
  const of=async(trigger,ws)=>(await listed(ws)).filter(b=>b.trigger===trigger);
  const event=(name,event_id)=>({name,kind:"event",event_id,fields:{item:1}});
  const emit=(id,name="published",ws=W1)=>inW(ws,()=>publishAppEvent(app,event(name,id),{scheduled:true}));
  const queued=async(trigger)=>(await sql(W1,"SELECT count(*)::int AS n FROM agent_event_queue WHERE trigger_key=$1",[trigger]))[0].n;
  const base={app,kind:"event",name:"published",duty:"digest"};

  await set("incoming",{...base,daily_limit:2});
  await set("incoming",{...base,daily_limit:2},{},W2);
  chk("막힌 적이 없으면 빈 목록이다",(await listed()).length===0);
  const first=[];
  for (let i=1;i<=5;i++) first.push(await emit("post-"+i));
  const daily=await of("incoming");
  chk("하루 실행 상한을 넘은 앱의 변경을 규칙별 이유와 횟수로 남긴다",
    first.filter(r=>r.ids.length).length===2 && await queued("incoming")===2 && daily.length===1 && daily[0].count===3 &&
    daily[0].reason==="하루 실행 상한에 도달해 시작하지 않았습니다." && !Number.isNaN(+new Date(daily[0].last_at)) &&
    Object.keys(daily[0]).sort().join()==="count,last_at,reason,trigger",daily);
  const again=await Promise.all(["post-3","post-4","post-5","post-3"].map(id=>emit(id)));
  chk("같은 사건을 다시 보내도 횟수가 늘지 않는다",again.every(r=>!r.ids.length) && (await of("incoming"))[0].count===3);
  const burst=await Promise.all(Array.from({length:8},(_,i)=>emit("burst-"+i)));
  chk("동시에 막힌 사건도 빠짐없이 한 줄에 모은다",burst.every(r=>!r.ids.length) && (await of("incoming"))[0].count===11 &&
    (await sql(W1,"SELECT 1 FROM agent_event_blocked")).length===1,await of("incoming"));
  await set("incoming",{daily_limit:3});
  const [more,over]=[await emit("after-1"),await emit("after-2")];
  chk("시작하지 못한 건은 하루 실행 횟수에 들지 않고, 상한만 조정한 규칙은 기록을 이어 간다",
    more.ids.length===1 && !over.ids.length && await queued("incoming")===3 && (await of("incoming"))[0].count===12);
  chk("다른 웍스에는 같은 이름의 담당과 규칙이 있어도 보이지 않는다",
    !(await listed(W2)).length && !(await sql(W2,"SELECT 1 FROM agent_event_blocked")).length);

  // 앱이 직접 보낸 호출은 거절을 받고 거래도 취소되지만, 담당을 관리하는 사람에게는 기록이 남아야 한다.
  await set("answer",{app,kind:"request",name:"brief",duty:"answer",daily_limit:1});
  const ask=id=>attempt(()=>inW(W1,()=>enqueueSignal(app,"u1",{name:"brief",kind:"request",event_id:id,fields:{}})));
  const asked=[await ask("ask-1"),await ask("ask-2"),await ask("ask-2"),await ask("ask-3")];
  const refused=await of("answer");
  chk("앱의 직접 호출이 상한으로 거절되면 앱에는 이유를 알리고 사건마다 한 번 기록한다",
    asked[0].out?.ids.length===1 && asked.slice(1).every(r=>r.status===429) && refused.length===1 && refused[0].count===2,
    [asked.map(r=>r.status),refused]);

  // 정상적으로 묶은 중복과 되풀이한 전송은 시작하지 못한 호출이 아니다.
  await set("folded",{...base,duty:"check",dedupe_fields:["item"],dedupe_seconds:600});
  const folded=[await emit("fold-1"),await emit("fold-2"),await emit("fold-1")];
  chk("중복을 묶거나 같은 사건을 다시 받은 경우는 남기지 않는다",
    folded[0].ids.length===1 && !folded[1].ids.length && folded[2].replayed && !(await of("folded")).length);

  // 관리하는 사람의 화면과 담당 자신의 도구가 같은 값을 읽고, 권한이 없는 동료는 읽지 못한다.
  const run=await open({agent:key,conv:null,mode:"autonomous",requester:{
    actor:{system:"lively",externalId:"agent:"+key,kind:"automation",memberId:null,standing:"unknown",assurance:"none"},
    trigger:"schedule",createdBy:null,appId:null },audience:{scope:"group",placeKey:"lively:work:"+key,memberId:null,hasExternal:false}});
  const viaTool=(await callIt(await token(run.id),"agent_triggers",{agent:key})).json;
  const person=async id=>(await inW(W1,()=>mintToken({userId:id,memberId:id,scopes,label:"device-cli"},"pgt"))).token;
  const viaApi=await rest(await person("sp"),"GET","/api/ui/record/agents/"+key+"/triggers");
  const colleague=await rest(await person("u1"),"GET","/api/ui/record/agents/"+key+"/triggers");
  chk("화면과 도구에 같은 기록을 주고 업무를 볼 수 없는 동료에게는 주지 않는다",
    viaApi.status===200 && viaApi.json.blocked.length===2 && JSON.stringify(viaTool?.blocked)===JSON.stringify(viaApi.json.blocked) &&
    colleague.status===403 && !/blocked|상한/.test(colleague.text),[viaApi.status,viaTool?.blocked,colleague.status]);
  chk("자유 조회로는 이 표를 읽을 수 없다",isSystemDeniedTable("agent_event_blocked"));

  // 최근 7일만 보이고, 지난 줄은 다음 기록 때 지운다.
  const today=(await of("incoming"))[0].count;
  await sql(W1,`INSERT INTO agent_event_blocked(agent_key,trigger_key,reason,day,events)
    SELECT $1,'incoming','daily',(now() AT TIME ZONE 'Asia/Seoul')::date-n,ARRAY['old'] FROM unnest(ARRAY[6,7,40]) n`,[key]);
  const window=(await of("incoming"))[0].count;
  await emit("after-3");
  chk("오늘을 포함한 7일만 더하고 그 전 줄은 남겨 두지 않는다",window===today+1 && (await of("incoming"))[0].count===today+2 &&
    (await sql(W1,"SELECT 1 FROM agent_event_blocked WHERE trigger_key='incoming'")).length===2,[today,window]);

  // 보관했다가 되살린 규칙과 다른 사건을 받는 규칙은 새로 센다.
  const removed=await set("incoming",undefined,{remove:true});
  const kept=await sql(W1,"SELECT 1 FROM agent_event_blocked WHERE trigger_key='incoming'");
  await set("incoming",undefined,{undo:removed.change_request_id});
  chk("보관한 규칙을 되살리면 이전 기록이 이어지지 않는다",!kept.length && !(await of("incoming")).length &&
    (await of("answer"))[0].count===2);
  await emit("after-4");
  const fresh=(await of("incoming"))[0]?.count;
  await set("incoming",{name:"reviewed"});
  chk("되살린 뒤 막힌 건은 1건부터 세고, 받는 사건을 바꾸면 다시 비운다",fresh===1 && !(await of("incoming")).length,fresh);
  await set("incoming",{name:"published"});

  // 물러난 담당이 돌아와도 물러나기 전 기록은 섞이지 않는다.
  await emit("after-5");
  const beforeLeave=(await listed()).length;
  await define(W1,{key,stage:"retired"});
  await define(W1,{key,stage:"working"});
  await set("incoming",{enabled:true},{revision:(await web("agent_triggers",{})).triggers.find(t=>t.key==="incoming").revision});
  chk("물러났다 돌아온 담당의 규칙은 기록을 새로 시작한다",beforeLeave===2 && !(await listed()).length,beforeLeave);

  // 새 판이 표를 만들기 전에도 접수·조회·보관은 그대로 되어야 한다.
  await own.query("ALTER TABLE agent_event_blocked RENAME TO agent_event_blocked_later");
  await set("other",{...base,name:"reviewed",duty:"check"});
  const early=await emit("early-1");
  const open2=await emit("early-2","reviewed");
  const archived=await set("other",undefined,{remove:true});
  chk("표가 아직 없으면 기록만 건너뛰고 접수와 조회, 보관을 막지 않는다",
    !early.ids.length && open2.ids.length===1 && !(await listed()).length && archived.status==="applied",[early.ids,open2.ids,archived.status]);
  await own.query("ALTER TABLE agent_event_blocked_later RENAME TO agent_event_blocked");
});
