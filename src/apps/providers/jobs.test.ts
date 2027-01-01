import { strict as assert } from "node:assert";
import { test } from "node:test";
import { registerJobs,jobs } from "./jobs.js";
import { registeredAction,jobDefinition,CRON_ACTIONS } from "../../scheduler/registry.js";
import { CRON_ACTION_ALLOWLIST } from "../../org/schema/sessions-infra.js";

test("업무를 제공하는 앱이 직접 실행기를 등록하며 다른 앱이 이름을 가릴 수 없다",()=>{
  const sync=jobs.find(j=>j.key==="connector_sync")!;
  assert.equal(sync.owner,"company-brain");
  assert.equal(jobDefinition("project_gc")?.owner,"projects");
  assert.equal(jobDefinition("agent_routine")?.claim,true);
  assert.ok(jobDefinition("agent_routine")?.reserved);
  assert.deepEqual(CRON_ACTION_ALLOWLIST,CRON_ACTIONS.map(a=>a.key));
  assert.equal(registerJobs({first:[sync]})[0].owner,"first");
  assert.throws(()=>registerJobs({first:[sync],second:[sync]}),/이름/);
  assert.throws(()=>registerJobs({first:[{...sync,key:"invalid name"}]}),/이름/);
});
test("수집을 꺼도 기존 잡이 소비되지 않으며 다시 켠 후 같은 등록 절차가 실행된다",async()=>{
  const off=new Set(["connect"]);
  let runs=0;
  const sync=jobDefinition("connector_sync")!;
  const action=registeredAction({...sync,run:async()=>({status:"ok",summary:++runs})},async id=>!off.has(id));
  const row={id:"collector",interval_sec:60,run_once:true,action:sync.key};
  assert.deepEqual(await action.run({},row),{status:"deferred",summary:{reason:"앱이 꺼져 있습니다",app:"connect"}});
  // 반복 작업까지 미루면 마지막 실행 시각이 남지 않아 시계가 30초마다 다시 시도한다.
  assert.deepEqual(await action.run({},{...row,run_once:false}),{status:"skipped",summary:{reason:"앱이 꺼져 있습니다",app:"connect"}});
  assert.equal(runs,0);
  off.clear();
  assert.deepEqual(await action.run({},row),{status:"ok",summary:1});
  off.add(sync.owner);
  assert.equal((await action.run({},row)).status,"deferred");
  assert.equal(runs,1);
});
