// 독립적으로 동작하는 두 시계가 같은 DB를 쓰는 경우. 실제 저장된 결과와 점유를 확인한다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { claimCron } from "../../dist/scheduler/cron-claim.js";
import { itemsPool } from "../../dist/db/client.js";
import { CRON_ACTIONS } from "../../dist/scheduler/registry.js";
if (!process.env.ITEMS_DATABASE_URL) throw Error("시험용 ITEMS_DATABASE_URL이 필요합니다.");
const left = await import("../../dist/scheduler/engine.js?clock-a");
const right = await import("../../dist/scheduler/engine.js?clock-b");
const def = CRON_ACTIONS.find((d) => d.key === "metric_measure");
const original = def.run;
const child = process.argv[2] === "--hold" && !!process.send;
const id = child ? process.argv[3] : "clock-" + randomUUID();
const sql = (s, extra = []) => itemsPool.query(s, [id, ...extra]);
const state = async () => (await sql("SELECT * FROM org_cron WHERE id=$1")).rows[0];
if (child) {
  const lease = await claimCron(await state(), true);
  if (!lease) throw Error("자식 실행에서 일정을 점유하지 못했습니다.");
  process.send("ready");
  setInterval(() => {}, 60_000);
  await new Promise(() => {});
}
const paused = Promise.withResolvers(), entered = Promise.withResolvers();
let active, calls = 0;
try {
  await sql("INSERT INTO org_cron(id,action,enabled,run_once) VALUES($1,'metric_measure',false,true)");
  def.run = async () => {
    calls++;
    if (calls === 1) {
      entered.resolve();
      await paused.promise;
      return { status: "error", summary: { from: "first" } };
    }
    return { status: "ok", summary: { from: "second" } };
  };
  active = left.runCronById(id);
  await Promise.race([entered.promise, active.then(result => { throw Error(JSON.stringify(result)); })]);
  assert.equal((await right.runCronById(id)).status, "skipped", "두 시계가 같은 작업을 시작했습니다.");
  assert.equal(calls, 1);
  const first = await state();
  assert.ok(first.claim_id && first.claim_until);
  assert.equal(first.last_run_at, null);
  // 중단으로 갱신이 끊긴 뒤의 시각. 원래 실행에서 온 늦은 응답은 새 결과를 덮을 수 없다.
  await sql("UPDATE org_cron SET claim_until=now()-interval '1 second' WHERE id=$1");
  assert.equal((await right.runCronById(id)).status, "ok");
  paused.resolve();
  await active;
  const done = await state();
  assert.equal(calls, 2);
  assert.equal(done.last_status, "ok");
  assert.deepEqual(done.last_summary, { from: "second" });
  assert.equal(done.fail_streak, 0);
  assert.equal(done.claim_id, null);
  assert.equal(done.claim_until, null);
  assert.equal(done.enabled, false);
  assert.equal(left.cronConcurrencySnapshot().running + right.cronConcurrencySnapshot().running, 0);
  assert.equal(await claimCron(first, true), null, "이미 끝난 틱이 늦게 와도 다시 시작하지 않는다");
  assert.equal(await claimCron(done, false), null, "꺼진 일정은 시계가 시작하지 않는다");
  assert.equal(await claimCron({ ...done, tenant_id: randomUUID() }, true), null, "다른 웍스의 같은 번호는 점유하지 않는다");
  // 표 소유자로 접속한 자체 설치에서도 다른 웍스의 동명 일정은 건드리지 않는다.
  const foreign = randomUUID();
  try {
    const { rows: [other] } = await sql(
      "INSERT INTO org_cron(id,tenant_id,action,enabled,run_once) VALUES($1,$2,'metric_measure',false,true) RETURNING *", [foreign]);
    const wrong = await claimCron(other, true);
    await wrong?.release();
    assert.ok(!wrong, "다른 웍스의 실제 행을 가져와도 이 웍스의 일정으로 실행할 수 없다");
  } finally {
    await sql("DELETE FROM org_cron WHERE id=$1 AND tenant_id=$2", [foreign]);
  }
  const renewed = await claimCron(done, true);
  assert.ok(renewed);
  await sql("UPDATE org_cron SET claim_until=now()+interval '2 seconds' WHERE id=$1");
  const short = await state();
  await renewed.renew();
  assert.ok(+new Date((await state()).claim_until) > +new Date(short.claim_until) + 60_000);
  assert.equal(await claimCron(done, true), null);
  await renewed.release();
  // 독립 프로세스가 아무 정리도 하지 못한 상황. 시한이 지날 때까지 다른 시계가 시작하지 않는다.
  const holder = fork(new URL(import.meta.url), ["--hold", id]);
  const exit = once(holder, "exit");
  try {
    const ready = await Promise.race([once(holder, "message"), exit]);
    assert.equal(ready[0], "ready");
  } finally {
    holder.kill("SIGKILL");
    await exit;
  }
  assert.equal(await claimCron(done, true), null);
  await sql("UPDATE org_cron SET claim_until=now()-interval '1 second' WHERE id=$1");
  const reclaimed = await claimCron(done, true);
  assert.ok(reclaimed);
  await renewed.release();
  assert.equal((await state()).claim_id, reclaimed.token, "앞선 실행의 중복 반환이 새 점유를 풀면 안 된다");
  await reclaimed.release();
  assert.equal((await state()).claim_id, null);
  console.log("독립 시계 중복 방지, 만료 후 재시작, 이전 실행의 늦은 응답 차단, 점유 반환 확인");
} finally {
  paused.resolve();
  await active?.catch(() => {});
  def.run = original;
  await sql("DELETE FROM org_cron WHERE id=$1");
  await itemsPool.end();
}
