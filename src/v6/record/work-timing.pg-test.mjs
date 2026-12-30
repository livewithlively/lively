// 실제 접수·재시도 시각을 비교한다. 대기열의 다음 처리 시각만 당겨서 실행기를 대신 호출한다.
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("work_timing", async ({ W1, inW, sql, chk, define, record }) => {
  const { enqueueSignal, deliverSignals } = await import(D+"/agent-runtime/event-queue.js");
  const { parseAppManifest } = await import(D+"/apps/manifest.js");
  const agent="editor", duty="digest", app="news", member="u1";
  const manifest = parseAppManifest({ id:app, version:"1.0.0", title:"소식", permissions:{ tools:["app_signal"] },
    provides:{ events:[{ key:"post", title:"새 소식" }] } });
  await sql(W1,`INSERT INTO org_app (id,version,manifest,status,title,content_hash)
    VALUES ($1,'1.0.0',$2,'active','소식','source')`,[app,JSON.stringify(manifest)]);
  await sql(W1,"INSERT INTO org_app_grant (app_id,member_id,tools) VALUES ($1,$2,$3)",
    [app,member,JSON.stringify(manifest.permissions.tools)]);
  await define(W1,{ key:agent, name:"편집", sponsor_member:"sp", charter_md:"소식을 관리한다",
    routines:[{ key:duty, title:"소식", cron:"", task_md:"소식을 확인한다", enabled:true },
      { key:"review", title:"검토", cron:"", task_md:"소식을 검토한다", enabled:true }],
    requesters:[{ kind:"all" },{ kind:"app", id:app }] });
  const change = (revision,patch) => inW(W1,()=>record.call("agent_trigger_set",{ surface:"web", member:"boss", admin:true },
    { agent, trigger:"post", revision, patch, apply:true, reason:"호출 대기 시간을 정한다" }));
  const send = async event_id => {
    const result = await inW(W1,()=>enqueueSignal(app,member,{ kind:"event", name:"post", event_id, fields:{} }));
    chk("한 업무만 접수한다 "+event_id,result.ids.length===1 && !result.replayed);
    return result.ids[0];
  };
  const read = async id => (await sql(W1,`SELECT state,reason,attempts,
      extract(epoch FROM available_at-created_at)::int AS delay,
      extract(epoch FROM expires_at-available_at)::int AS remaining,
      extract(epoch FROM available_at-updated_at)::int AS wait
    FROM agent_event_queue WHERE id=$1`,[id]))[0];
  const ready = id => sql(W1,"UPDATE agent_event_queue SET available_at=now() WHERE id=$1 AND state='queued'",[id]);
  let calls=0;
  const sweep = () => inW(W1,()=>deliverSignals(async () => { calls++; return { status:"busy", runId:"r42" }; },1));

  await change(0,{ app, duty, kind:"event", name:"post", delay_seconds:70 });
  const same = await change(1,{ delay_seconds:70 });
  const [{spec}] = await sql(W1,"SELECT spec FROM agent_work_trigger WHERE agent_key=$1 AND key='post'",[agent]);
  chk("기존 규칙을 다시 저장해도 시간 기본값을 쓰거나 판을 올리지 않는다",
    same.status==="unchanged" && same.revision===1 && !("queue_timeout_sec" in spec) && !("retry_seconds" in spec));
  const old = await send("original"), first = await read(old);
  chk("구판 규칙은 지연이 끝난 뒤 하루 동안 유효하다",first.delay===70 && first.remaining===86400,first);
  await ready(old);
  await sweep();
  const retried = await read(old);
  chk("기본 재시도 간격은 10초다",retried.state==="queued" && retried.wait===10,retried);

  await change(1,{ queue_timeout_sec:1200, retry_seconds:95, retries:3 });
  const id = await send("custom"), queue = await read(id);
  chk("기존 지연과 새 대기 기한은 따로 적용한다",queue.delay===70 && queue.remaining===1200,queue);
  for (const [index,wait] of [95,190,300,0].entries()) {
    await ready(id);
    await sweep();
    const after = await read(id);
    chk("지정한 간격부터 두 배씩 늘려 300초를 넘지 않고 3회까지만 재시도한다 "+(index+1),
      after.attempts===index+1 && after.reason==="busy" && after.state===(wait ? "queued":"failed") && after.wait===wait,after);
  }

  await change(2,{ queue_timeout_sec:60, retry_seconds:300 });
  const soon = await send("short");
  await ready(soon);
  await sweep();
  const capped = await read(soon);
  chk("다음 재시도보다 대기 기한이 빠르면 만료 시각에 다시 확인한다",
    capped.state==="queued" && capped.remaining===0 && capped.wait>0,capped);
  await sql(W1,"UPDATE agent_event_queue SET available_at=now()-interval '1 second', expires_at=now()-interval '1 second' WHERE id=$1",[soon]);
  const previous=calls;
  await sweep();
  const expired = await read(soon);
  chk("만료된 업무는 실행기를 부르지 않는다",calls===previous && expired.state==="canceled" && expired.reason==="expired",expired);

  await change(3,{ retries:0 });
  const once = await send("once");
  await ready(once);
  await inW(W1,()=>deliverSignals(async () => { throw new Error("검사용 비공개 원문"); },1));
  const failed = await read(once);
  chk("재시도를 끄면 일시 장애도 한 번으로 끝내고 오류 원문은 보관하지 않는다",
    failed.attempts===1 && failed.state==="failed" && failed.reason==="unavailable" && failed.wait===0,failed);

  // 실제 앱 호출에서는 별도 정비를 부르거나 DB 시각을 당기지 않는다.
  const { appSignalCapabilities } = await import(D+"/capabilities/app-signal.js");
  const { agentRuntime } = await import(D+"/agent-runtime/live.js");
  const runtime = await agentRuntime(), original = runtime.startWork;
  const starts = [];
  runtime.startWork = async req => {
    starts.push({ duty:req.routine, at:Date.now(), workspace:req.workspaceId });
    return req.routine===duty && starts.filter(x=>x.duty===duty).length===1
      ? { status:"busy", runId:"r7" } : { status:"accepted", runId:"r8", conversationId:"c8", ahead:0 };
  };
  try {
    await change(4,{ delay_seconds:0, retry_seconds:1, queue_timeout_sec:8, retries:1 });
    await inW(W1,()=>record.call("agent_trigger_set",{ surface:"web", member:"boss", admin:true },
      { agent, trigger:"review", revision:0, patch:{ app, kind:"event", name:"post", duty:"review", delay_seconds:2, queue_timeout_sec:8 },
        apply:true, reason:"다른 시각에 소식을 검토한다" }));
    const started = Date.now();
    const { ids } = await inW(W1,()=>appSignalCapabilities.find(c=>c.name==="app_signal").handler(
      { kind:"event", name:"post", event_id:"automatic", fields:{} },{ appId:app, userId:member }));
    let rows;
    do {
      await new Promise(resolve=>setTimeout(resolve,80));
      rows=await sql(W1,"SELECT duty_key,state,attempts FROM agent_event_queue WHERE id=ANY($1) ORDER BY duty_key",[ids]);
    } while (rows.some(r=>r.state!=="accepted") && Date.now()-started<6500);
    const first=starts.filter(s=>s.duty===duty), second=starts.filter(s=>s.duty==="review");
    chk("같은 사건에서 재시도와 두 번째 업무를 정비 전에 각각 실행한다",
      rows.length===2 && rows.every(r=>r.state==="accepted") && rows[0].attempts===2 && rows[1].attempts===1 &&
      starts.every(s=>s.workspace===W1) && first.length===2 && second.length===1 &&
      first[1].at-first[0].at>=990 && second[0].at-started>=1990, { rows,starts });
  } finally { runtime.startWork = original; }
});
