// 꺼진 앱의 정기 작업이 시계에서 어떻게 남는가(#6933) — 시계는 실제 틱(runSchedulerTickOnce)이고 앱의 켜짐은 실제 org_app 을 읽는다. 실행기만 센다.
//  반복 작업을 «미룸» 으로 두면 마지막 실행 시각이 안 써져 30초마다 다시 시도한다. 한 번 실행하는 예약을 «건너뜀» 으로 적으면 돌지도 않고 꺼진다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { itemsPool } from "../../dist/db/client.js";
import { cronConcurrencySnapshot, runSchedulerTickOnce } from "../../dist/scheduler/engine.js";
import { CRON_ACTIONS, jobDefinition, registeredAction } from "../../dist/scheduler/registry.js";
if (!process.env.ITEMS_DATABASE_URL) throw Error("시험용 ITEMS_DATABASE_URL이 필요합니다.");
const id = "app-off-" + randomUUID(), once = id + "-once";
const row = async (key) => (await itemsPool.query("SELECT * FROM org_cron WHERE id=$1", [key])).rows[0];
const power = (on) => itemsPool.query(`INSERT INTO org_app(id, title, version, enabled, status, source)
  VALUES('connect','가져오기','0.1.0',$1,'active','{"kind":"builtin"}') ON CONFLICT (tenant_id, id) DO UPDATE SET enabled=EXCLUDED.enabled, status='active'`, [on]);
const add = (key, runOnce) => itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, run_once, last_run_at, fail_streak)
  VALUES($1,$1,'connector_sync','{}',600,true,$2,$3,2)`, [key, runOnce, runOnce ? null : new Date(Date.now() - 86_400_000).toISOString()]);
async function tick() {
  await runSchedulerTickOnce();
  for (let i = 0; i < 200 && cronConcurrencySnapshot().running; i++) await new Promise(ok => setTimeout(ok, 25));
  assert.equal(cronConcurrencySnapshot().running, 0, "실행이 끝나지 않았습니다");
}
const def = CRON_ACTIONS.find(a => a.key === "connector_sync"), original = def.run;
const others = (await itemsPool.query("UPDATE org_cron SET enabled=false WHERE enabled RETURNING id")).rows.map(r => r.id);   // 이 시험의 두 줄만 돈다
const calls = [];
def.run = registeredAction({ ...jobDefinition("connector_sync"), run: async (_params, job) => { calls.push(job.id); return { status: "ok", summary: {} }; } }).run;
try {
  await power(false);
  await add(id, false);
  await add(once, true);

  const before = Date.now();
  await tick();
  const skipped = await row(id);
  assert.deepEqual(calls, []);
  assert.equal(skipped.last_status, "skipped", "반복 작업은 건너뜀으로 적는다");
  assert.deepEqual(skipped.last_summary, { reason: "앱이 꺼져 있습니다", app: "connect" });
  assert.ok(+new Date(skipped.last_run_at) >= before - 1000, "이번 차례를 지난 것으로 적는다");
  assert.ok(+new Date(skipped.next_run_at) >= before + 590_000, "다음 차례는 한 주기 뒤다");
  assert.equal(skipped.enabled, true);
  assert.equal(skipped.fail_streak, 2, "앱이 꺼진 것은 실패로 세지도, 실패 횟수를 지우지도 않는다");
  const waiting = await row(once);
  assert.deepEqual([waiting.enabled, waiting.last_run_at, waiting.last_status], [true, null, null], "한 번 실행하는 예약은 쓰지 않는다");

  await tick();
  assert.equal(+new Date((await row(id)).last_run_at), +new Date(skipped.last_run_at), "다음 틱이 바로 다시 시도하지 않는다");

  //  켜자마자 밀린 만큼 돌지 않는다. 기다리던 한 번 실행은 곧바로, 반복 작업은 다음 차례에 한 번 돈다.
  await power(true);
  await tick();
  assert.deepEqual(calls, [once]);
  assert.deepEqual([(await row(once)).enabled, (await row(once)).last_status], [false, "ok"]);
  await itemsPool.query("UPDATE org_cron SET last_run_at = now() - interval '3 days' WHERE id=$1", [id]);
  await tick();
  await tick();
  assert.deepEqual(calls, [once, id], "여러 주기가 지났어도 한 번만 돈다");
  assert.equal((await row(id)).fail_streak, 0);
  console.log("ok  꺼진 앱의 반복 작업은 한 주기에 한 번 건너뛰고, 다시 켜면 다음 차례부터 한 번씩 돈다");
} finally {
  def.run = original;
  await itemsPool.query("DELETE FROM org_cron WHERE id=ANY($1)", [[id, once]]);
  await itemsPool.query("UPDATE org_cron SET enabled=true WHERE id=ANY($1)", [others]);
  await itemsPool.query("DELETE FROM org_app WHERE id='connect' AND version='0.1.0' AND title='가져오기'");
  await itemsPool.end();
}
