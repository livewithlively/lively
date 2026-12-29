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
  // 버전·수정 시각이 같아도 검사한 담당과 지금 저장된 담당이 다른 경우.
  await sql("UPDATE org_cron SET created_by='other' WHERE id=$1");
  const stale = await claimCron(done, true);
  await stale?.release();
  assert.equal(stale, null, "권한을 확인한 뒤 다른 사람이 만든 일정으로 바뀌면 점유하지 않는다");
  await sql("UPDATE org_cron SET created_by=$2 WHERE id=$1", [done.created_by]);
  // 표 소유자로 접속한 자체 설치에서도 다른 웍스의 동명 일정은 건드리지 않는다.
  const foreign = randomUUID();
  try {
    const { rows: [other] } = await sql(
      "INSERT INTO org_cron(id,tenant_id,action,enabled,run_once) VALUES($1,$2,'metric_measure',false,true) RETURNING *", [foreign]);
    const wrong = await claimCron(other, true);
    await wrong?.release();
    assert.ok(!wrong, "다른 웍스의 실제 행을 가져와도 이 웍스의 일정으로 실행할 수 없다");
    const { recordCronTaskOutcome, buildCronNodeActionUpdate } = await import("../../dist/scheduler/cron-task-feedback.js");
    await sql("UPDATE org_cron SET updated_at = now() - interval '1 minute' WHERE id=$1 AND tenant_id=$2",[done.tenant_id]);
    const beforeFeedback = (await sql("SELECT * FROM org_cron WHERE id=$1 AND tenant_id=$2",[done.tenant_id])).rows[0];
    // 권한을 확인한 뒤 앞선 배치가 끝나면 표시와 수정 시각만 달라진다. 새 수동 실행은 유실되면 안 된다.
    await recordCronTaskOutcome({ jobId:id, taskId:9, ok:false, error:"이전 배치" });
    const detail=buildCronNodeActionUpdate({jobId:id,taskId:9,nodeAction:{done:1}});
    await itemsPool.query(detail.sql,detail.params);
    const accepted = await claimCron(beforeFeedback, true);
    await accepted?.release();
    assert.ok(accepted, "앞선 실행의 종료 보고와 다음 실행이 겹쳐도 한 번 시작한다");
    assert.equal((await sql("SELECT last_summary FROM org_cron WHERE id=$1 AND tenant_id=$2",[foreign])).rows[0].last_summary, null,
      "다른 웍스의 같은 번호에는 종료 결과를 기록하지 않는다");
    const updated = (await sql("SELECT last_summary FROM org_cron WHERE id=$1 AND tenant_id=$2",[done.tenant_id])).rows[0].last_summary;
    assert.deepEqual([updated.task_status,updated.node_action],["failed",{done:1}]);
  } finally {
    await sql("DELETE FROM org_cron WHERE id=$1 AND tenant_id=$2", [foreign]);
  }
  await sql("UPDATE org_cron SET interval_sec=interval_sec+1 WHERE id=$1");
  assert.equal(await claimCron(done, true), null, "판 번호가 같아도 실행 간격이 바뀌면 이전 요청은 실행하지 않는다");
  await sql("UPDATE org_cron SET interval_sec=$2 WHERE id=$1", [done.interval_sec]);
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
  // 실행·수정·삭제 권한을 검사한 직후 같은 번호의 예약 담당을 바꾼다. 새 예약은 다른 사람이 요청한 것이다.
  const { cronCapabilities } = await import("../../dist/capabilities/cron.js");
  const { appScheduleCapabilities } = await import("../../dist/capabilities/app-schedule.js");
  const { getCronJobState, updateCronJob, upsertCronJob } = await import("../../dist/org/cron-store.js");
  // 일정이 돌고 있는 동안 설명만 고쳐도 완료한 일을 다음 시계가 다시 시작하면 안 된다.
  for (const edit of ["label", "note", "reapply", "change"]) {
    const target = id + "-" + edit;
    try {
      const job = { id:target, label:"기존", action:"metric_measure", params:"{}", note:"기존", actor:"owner",
        interval_sec:600, cron_expr:null, enabled:true, run_once:true };
      await upsertCronJob(job);
      const checked = await getCronJobState(target);
      def.run = async () => {
        if (edit === "reapply") await upsertCronJob({ ...job, label:"다시" });
        else await updateCronJob({ id:target, actor:"owner", label:edit==="label"?"이름":null,
          note:edit==="note"?"메모":null, action:null, params:edit==="change"?'{"new":true}':null,
          interval_sec:null, cron_expr:null, cron_provided:false, enabled:null, run_once:null }, checked);
        return { status:"ok", summary:{ from:"started" } };
      };
      assert.equal((await left.runCronById(target)).status,"ok");
      const { rows:[row] } = await itemsPool.query("SELECT * FROM org_cron WHERE id=$1",[target]);
      if (edit === "change") {
        assert.notEqual(row.version, checked.version);
        assert.equal(row.last_run_at,null,"바뀐 작업에 앞선 실행의 결과를 섞지 않는다");
        assert.equal(row.enabled,true);
      } else {
        assert.ok(row.last_run_at && !row.enabled && row.last_summary.from==="started",edit);
        assert.equal(await claimCron(row,false),null);
      }
    } finally {
      await itemsPool.query("DELETE FROM org_cron WHERE id=$1",[target]);
    }
  }
  def.run = async () => { calls++; return { status:"ok", summary:{} }; };
  console.log("1회 작업 실행 중 이름·메모·같은 설정 저장은 완료를 보존하고 실제 작업 변경은 구분한다");
  const oldQuery = itemsPool.query;
  const outcomes = [];
  const jobId = "app:current:" + id;
  const race = async (action, target, input, match) => {
    const start = calls;
    let changed = false, status;
    try {
      itemsPool.query = async function (...args) {
        const result = await oldQuery.apply(this, args);
        if (!changed && args[1]?.[0] === target && match.test(args[0])) {
          changed = true;
          await oldQuery.call(this, `UPDATE org_cron SET action='metric_measure', params='{"requester":"other"}'::jsonb,
            created_by='other', version=version+1, updated_at=clock_timestamp() WHERE id=$1`, [target]);
        }
        return result;
      };
      const cap = [...cronCapabilities, ...appScheduleCapabilities].find(c => c.name === action);
      await cap.handler(input, {userId:"self",scopes:["admin","memory"]}, {actor:"self"});
    } catch (e) { status = e.status; }
    finally { itemsPool.query = oldQuery; }
    const newest = await getCronJobState(target);
    outcomes.push({changed, status, started:calls-start, owner:newest?.params?.requester, enabled:newest?.enabled});
  };
  const read = /SELECT[\s\S]+FROM org_cron WHERE id=\$1/;
  for (const action of ["cron_run_now","cron_set","cron_delete"]) {
    await sql(`UPDATE org_cron SET created_by='self',params='{"requester":"self"}'::jsonb WHERE id=$1`);
    await race(action, id, action === "cron_set" ? { id, enabled: true } : { id }, read);
  }
  try {
    for (const change of [false,true]) {
      await itemsPool.query(`INSERT INTO org_cron(id,action,enabled) VALUES($1,'app_server_job',true)
        ON CONFLICT (tenant_id,id) DO UPDATE SET action='app_server_job',enabled=true`,[jobId]);
      await race("org_app_job_set", jobId, {app_id:"current",job:id,run_now:true,...(change?{enabled:false}:{})},
        change ? /UPDATE org_cron SET[\s\S]+RETURNING/ : read);
    }
  } finally { await itemsPool.query("DELETE FROM org_cron WHERE id=$1",[jobId]); }
  assert.deepEqual(outcomes, [false,false,false,true,false].map(enabled =>
    ({changed:true,status:409,started:0,owner:"other",enabled})),
    "검사와 실제 변경 사이 예약이 교체되면 새 예약을 실행·수정·삭제하지 않는다");
  const missing = "missing-" + id;
  const runNow = cronCapabilities.find(c => c.name === "cron_run_now").handler;
  const actor = { userId:"self", scopes:["admin","memory"] };
  assert.deepEqual(await runNow({id:missing}, actor, {actor:"self"}),
    { status:"error", summary:{ error:"no such cron job: " + missing } }, "없는 일정의 기존 응답을 유지한다");
  await assert.rejects(() => runNow({id:missing,lanes_only:true}, actor, {actor:"self"}), { status:404 });
  await afterCollectionRaces(actor, runNow);
  console.log("예약 담당 교체 중 즉시 실행·수정·삭제·앱 실행 중단 확인");
  console.log("독립 시계 중복 방지, 만료 후 재시작, 이전 실행의 늦은 응답 차단, 점유 반환 확인");
} finally {
  paused.resolve();
  await active?.catch(() => {});
  def.run = original;
  await sql("DELETE FROM org_cron WHERE id=$1");
  await itemsPool.end();
}

// 수집이 끝난 뒤에는 저장한 번호의 내용을 다시 읽는다. 첫 규칙을 고른 뒤 담당이 바뀌어도
// 두 번째 규칙은 실행돼야 한다. 두 번째 점유가 반환될 때까지 기다려 비동기 호출까지 검증한다.
async function afterCollectionRaces(actor, runNow) {
  const { collectorsCapabilities } = await import("../../dist/capabilities/delivery/collectors.js");
  const { nudgeDistillNow } = await import("../../dist/scheduler/actions/connector.js");
  const pipeline = collectorsCapabilities.find(c => c.name === "org_pipeline_run_now");
  const last = "last-" + id, seen = [];
  const distill = CRON_ACTIONS.find(d => d.key === "distill_sources");
  const oldRun = distill.run, oldQuery = itemsPool.query;
  distill.run = async (params, job) => {
    seen.push({ id:job.id, requester:params.requester, lanes:params.lanes_only===true });
    return { status:"ok", summary:{} };
  };
  try {
    await itemsPool.query("INSERT INTO org_cron(id,action) VALUES($1,'distill_sources')", [last]);
    const owner = `params='{"requester":"other"}'::jsonb,created_by='other'`;
    const changes = [[true, owner], [false, owner], [false, "run_once=true"], [false, "cron_expr='0 23 * * *'"]];
    for (const [manual, change] of changes) {
      await sql(`UPDATE org_cron SET action='distill_sources', enabled=true, run_once=false, cron_expr=NULL,
        params='{"requester":"self"}'::jsonb, created_by='self' WHERE id IN ($1,$2)`, [last]);
      let selected = false;
      const finished = Promise.withResolvers();
      const timeout = setTimeout(() => finished.reject(Error("수집 뒤 다음 예약이 끝나지 않았다")), 20000);
      try {
        itemsPool.query = async function (...args) {
          const result = await oldQuery.apply(this, args);
          if (!selected && /FROM org_cron/.test(args[0]) && result.rows.some(row => row.id===last)) {
            selected = true;
            // 자동 수집에서는 시험 대상 두 건만 선택한다. 기본 내장 예약을 깨우지 않는다.
            if (!manual) result.rows = [id,last].map(key => result.rows.find(row => row.id===key));
            await oldQuery.call(this, `UPDATE org_cron SET ${change} WHERE id=$1`, [id]);
          }
          if (args[1]?.[0]===last && /SET claim_id=NULL/.test(args[0])) finished.resolve();
          return result;
        };
        if (manual) {
          const out = await pipeline.handler({collector_ids:[],distill_job_ids:[id,last],lanes_only:true}, actor, {});
          assert.deepEqual(out.distill_after,[id,last], "응답에는 기존과 같이 번호만 노출한다");
        } else await nudgeDistillNow();
        await finished.promise;
        assert.ok(selected);
      } finally {
        clearTimeout(timeout);
        itemsPool.query = oldQuery;
      }
    }
    assert.deepEqual(seen, changes.map(([manual]) => ({id:last,requester:"self",lanes:manual})),
      "수동·자동 수집 뒤 바뀐 담당의 권한을 쓰지 않고 바뀐 시각도 지킨다");
    await sql("UPDATE org_cron SET cron_expr=NULL WHERE id=$1");
    const result = await runNow({id, lanes_only:true}, actor, {actor:"self"});
    assert.equal(result.status, "ok");
    assert.deepEqual(seen.at(-1),{id,requester:"self",lanes:true});
    assert.deepEqual((await state()).params,{requester:"self"}, "이번 실행의 업무용 선택을 예약 설정에 쓰지 않는다");
    console.log("수동·자동 수집 뒤 담당·시각이 바뀐 예약은 건너뛰고 이어지는 정상 예약만 실행");
  } finally {
    distill.run = oldRun;
    await itemsPool.query("DELETE FROM org_cron WHERE id=$1",[last]);
  }
}
