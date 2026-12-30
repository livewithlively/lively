// 가져오기를 꺼도 기존 읽기 위치·자료·일정을 지우지 않으며 수집 재개는 같은 외부 좌표에 기록한다.
import { D, policyWorld } from "../v6/record/test-world.mjs";
await policyWorld("os_collect_toggle",async ({W1,W2,inW,sql,chk})=>{
  const { startConnectorRun }=await import(`${D}/connectors/run-tracker.js`);
  const { ingestItems }=await import(`${D}/items/store.js`);
  const { CRON_ACTIONS }=await import(`${D}/scheduler/registry.js`);
  const { registerWebhookRoutes }=await import(`${D}/connectors/generic/webhook-routes.js`);
  const { collectScheduleTick }=await import(`${D}/org/collect/collect-schedule.js`);
  const { optionalAppGate }=await import(`${D}/apps/optional-package-gate.js`);
  const q=(text,p)=>sql(W1,text,p);
  const inOne=fn=>inW(W1,fn);
  const set=enabled=>q("UPDATE org_app SET status=$1,enabled=$2 WHERE id='connect'",[enabled?"active":"disabled",enabled]);
  for(const w of [W1,W2]) await sql(w,`INSERT INTO org_app(id,title,source,manifest,status,enabled,content_hash)
    VALUES('connect','가져오기','{"kind":"builtin"}','{}','active',true,'1')
    ON CONFLICT (tenant_id,id) DO UPDATE SET enabled=true,status='active'`);
  const captures=[{type:"message",provenance:{category:"messenger",system:"slack",instance:"os-test",external_id:"stable-1"},
    title:"기존 자료",body:"보관할 원문",container_ref:"os-check"}];
  const sync=()=>inOne(()=>ingestItems(captures,{onError:(_item,e)=>{throw e}}));
  const data=()=>q("SELECT id,body_md AS body FROM source WHERE external_id='stable-1'");
  const [{id:runId}]=await q(`INSERT INTO connector_run(system,mode,trigger,started_by,status,heartbeat_at)
    VALUES('__os_sample','incremental','manual','u1','running',now()) RETURNING id`);
  await sync();
  const before=await data();
  chk("01 기존 웍스의 원문이 수집됐다",before.length===1 && before[0].body.includes("보관할 원문"),before);
  await set(false);
  const [a,b]=await Promise.all([inOne(()=>optionalAppGate.connectOn()),inW(W2,()=>optionalAppGate.connectOn())]);
  chk("02 끈 웍스와 다른 웍스의 상태를 섞지 않는다",!a&&b,[a,b]);
  const start=()=>inOne(()=>startConnectorRun("__os_sample",{trigger:"manual",startedBy:"u1"}));
  const blocked=await start().then(()=>0,e=>e.status);
  chk("03 수동·첫 수집이 기존 실행을 받기 전 차단된다",blocked===409,blocked);
  const scheduled=await inOne(()=>CRON_ACTIONS.find(a=>a.key==="connector_sync").run({system:"__os_sample"},
    {id:"check",action:"connector_sync",interval_sec:60,run_once:true}));
  chk("04 정기 수집을 보류하고 기존 예약을 유지한다",scheduled.status==="deferred" && scheduled.summary.app==="connect",scheduled);
  let receive;
  registerWebhookRoutes({post:(_route,_raw,fn)=>{receive=fn}});
  let status;
  await inOne(()=>receive({params:{id:"1"},rawBody:"{}"},{status(code){status=code;return this;},json(){}}));
  chk("05 수신한 자료를 적재하지 않고 다시 보낼 수 있게 알린다",status===503,status);
  const tick=await inOne(()=>collectScheduleTick({force:true,policy:async()=>"allowed"}));
  chk("06 구성원 연결의 주기도 외부 호출을 시작하지 않는다",["off","policy"].includes(tick.skipped)&&!tick.started.length,tick);
  chk("07 기존 실행과 보관된 원문의 식별자가 유지된다",JSON.stringify(before)===JSON.stringify(await data()) &&
    (await q("SELECT status FROM connector_run WHERE id=$1",[runId]))[0]?.status==="running",before);
  await set(true);
  const resume=await start();
  chk("08 재개할 때 진행 중인 수집을 복제하지 않는다",resume.alreadyRunning && Number(resume.runId)===Number(runId),resume);
  await sync();
  chk("09 동일한 원문을 다시 수집해도 한 건을 유지한다",JSON.stringify(before)===JSON.stringify(await data()),await data());
});
