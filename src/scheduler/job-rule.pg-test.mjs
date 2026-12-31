// 시계가 부른 차례에 예약의 제외일이 실제로 걸리는가(#6933) — 시계는 실제 틱(runSchedulerTickOnce)이고 실행기도 실제 것이다. 걸린 차례에는 위탁을 만들지 않는다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { itemsPool } from "../../dist/db/client.js";
import { orgTimezone } from "../../dist/org/timezone.js";
import { cronConcurrencySnapshot, runSchedulerTickOnce } from "../../dist/scheduler/engine.js";
if (!process.env.ITEMS_DATABASE_URL) throw Error("시험용 ITEMS_DATABASE_URL이 필요합니다.");
const id = "job-rule-" + randomUUID();
const others = (await itemsPool.query("UPDATE org_cron SET enabled=false WHERE enabled RETURNING id")).rows.map(r => r.id);
try {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: await orgTimezone() }).format(new Date());
  await itemsPool.query(`INSERT INTO org_app(id, title, version, enabled, status, source) VALUES('agent-record','에이전트','0.1.0',true,'active','{"kind":"builtin"}') ON CONFLICT (tenant_id, id) DO UPDATE SET enabled=true, status='active'`);
  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, last_run_at, fail_streak, created_by) VALUES($1,$1,'agent_headless',$2::jsonb,600,true,now()-interval '1 day',2,'kim')`,
    [id, JSON.stringify({ prompt: "밤새 온 일을 확인한다", requester: "kim", exceptions: [today] })]);
  const before = Date.now();
  await runSchedulerTickOnce();
  for (let i = 0; i < 200 && cronConcurrencySnapshot().running; i++) await new Promise(ok => setTimeout(ok, 25));
  const row = (await itemsPool.query("SELECT * FROM org_cron WHERE id=$1", [id])).rows[0];
  assert.equal(row.last_status, "skipped");
  assert.match(row.last_summary.reason, /제외/);
  assert.ok(+new Date(row.last_run_at) >= before - 1000 && +new Date(row.next_run_at) >= before + 590_000, "다음 차례로 넘긴다");
  assert.deepEqual([row.enabled, row.fail_streak], [true, 2], "실패로 세지 않는다");
  assert.equal((await itemsPool.query("SELECT count(*)::int AS n FROM org_task WHERE requester_session=$1", ["cron:" + id])).rows[0].n, 0, "위탁을 만들지 않는다");
  console.log("ok  제외한 날에는 까닭을 적고 다음 차례로 넘긴다");
} finally {
  await itemsPool.query("DELETE FROM org_cron WHERE id=$1", [id]);
  await itemsPool.query("UPDATE org_cron SET enabled=true WHERE id=ANY($1)", [others]);
  await itemsPool.query("DELETE FROM org_app WHERE id='agent-record' AND version='0.1.0' AND title='에이전트'");
  await itemsPool.end();
}
