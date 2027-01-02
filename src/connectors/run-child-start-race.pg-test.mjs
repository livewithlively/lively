// 자식 길(판 꺼짐)에서 같은 범위의 동시 시작 둘이 run 을 하나만 세우는지 — 앞선 «이미 도는가» 확인은 락 밖이라 둘 다 통과할 수 있다.
//  실행: npm run build && ITEMS_DATABASE_URL=… node src/connectors/run-child-start-race.pg-test.mjs
const DIST = new URL("../../dist", import.meta.url).pathname.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
process.env.LIVELY_TASK_SANDBOX = "off";
process.env.LIVELY_SKIP_SCHEMA_INIT = "1";

const { itemsPool } = await import(`${DIST}/db/client.js`);
const tracker = await import(`${DIST}/connectors/run-tracker.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const SYS = "local";                    // 수집할 것이 없는 커넥터 — 외부 호출 없이 끝난다
const TAG = "__run_child_race_pg__";
const cleanup = () => itemsPool.query(`DELETE FROM connector_run WHERE started_by=$1`, [TAG]);

try {
  await tracker.listConnectorRuns();   // 표 보장
  await cleanup();
  await itemsPool.query(`UPDATE connector_run SET status='error', finished_at=now() WHERE system=$1 AND collector_id IS NULL AND status='running'`, [SYS]);

  //  두 시작을 같은 자리(유령 정리 UPDATE)에 세워 두었다가 한 번에 푼다 — 그냥 띄우면 앞 시작이 행을 먼저 만들어 경쟁이 가끔만 난다.
  const gate = await itemsPool.connect();
  let runs;
  try {
    await gate.query("BEGIN");
    await gate.query("LOCK TABLE connector_run IN SHARE MODE");
    const starting = Promise.all([
      tracker.startConnectorRun(SYS, { trigger: "cron", startedBy: TAG }),
      tracker.startConnectorRun(SYS, { trigger: "manual", startedBy: TAG }),
    ]);
    let waiting = 0;
    for (let i = 0; i < 100 && waiting < 2; i++) {
      await new Promise((r) => setTimeout(r, 50));
      // 같은 트랜잭션에서는 첫 통계 스냅샷이 남는다. 두 시작이 실제로 이 잠금을 기다리는지 매번 확인한다.
      await gate.query("SELECT pg_stat_clear_snapshot()");
      waiting = Number((await gate.query(
        `SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid)) AND wait_event_type='Lock' AND query LIKE '%UPDATE connector_run SET status=''error''%'`)).rows[0].n);
    }
    chk("R0 두 시작이 같은 자리에서 기다린다", waiting === 2, `waiting=${waiting}`);
    await gate.query("COMMIT");
    runs = await starting;
  } finally { await gate.query("ROLLBACK").catch(() => {}); gate.release(); }
  const rows = (await itemsPool.query(`SELECT id FROM connector_run WHERE started_by=$1`, [TAG])).rows;
  chk("R1 ★ 동시 시작 둘에 run 행은 하나", rows.length === 1, `rows=${JSON.stringify(rows)}`);
  chk("R2 새로 띄운 쪽은 하나뿐(나머지는 alreadyRunning)", runs.filter((r) => !r.alreadyRunning).length === 1, JSON.stringify(runs.map((r) => ({ runId: r.runId, alreadyRunning: r.alreadyRunning }))));
  chk("R3 둘 다 같은 runId 를 돌려준다", runs[0].runId === runs[1].runId, `${runs[0].runId} / ${runs[1].runId}`);
  await Promise.all(runs.filter((r) => !r.alreadyRunning).map((r) => r.done));
  // 한 프로세스에서 여러 예약 수집이 몰려도 공용 게이트웨이는 대화에 쓸 메모리를 남겨야 한다.
  // PostgreSQL과 부모의 자식 실행·종료 추적은 실제 경로로, 외부 앱을 읽는 자식만 짧은 로컬 작업으로 대신한다.
  const { mkdtemp, mkdir, writeFile, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { randomUUID } = await import("node:crypto");
  const original = process.cwd(), temp = await mkdtemp(join(tmpdir(), "sync-slots-"));
  const header = process.env.LIVELY_TENANT_HEADER_SECRET;
  try {
    await mkdir(join(temp, "dist/connectors"), { recursive: true });
    await writeFile(join(temp, "dist/connectors/run-sync.js"), `
      const fs = require("node:fs");
      fs.appendFileSync("activity", "+");
      setTimeout(() => { fs.appendFileSync("activity", "-"); process.exit(0); }, 350);`);
    process.chdir(temp);
    process.env.LIVELY_TENANT_HEADER_SECRET = randomUUID();
    const results = await Promise.allSettled(Array.from({length: 9}, async (_, index) => {
      const run = await tracker.startConnectorRun("local" + index, {trigger:"cron",startedBy:TAG});
      if (run.alreadyRunning) throw Error("서로 다른 동기화가 합쳐졌습니다.");
      return (await run.done).ok;
    }));
    chk("R4 예약 수집 아홉 건을 빠짐없이 마쳤다",
      results.every(r=>r.status==="fulfilled" && r.value), String(results.find(r=>r.status==="rejected")?.reason?.name));
    const activity = await readFile(join(temp, "activity"), "utf8");
    let active = 0, peak = 0;
    for (const step of activity) {
      active += step === "+" ? 1 : -1;
      peak = Math.max(peak, active);
    }
    chk("R5 공용 서버에서 직접 도는 수집은 한 번에 최대 세 건이다",
      activity.length === 18 && active === 0 && peak === 3, "activity=" + activity);

    // 긴 수집으로 세 자리를 채워도 수동 요청은 곧 돌아오며, 대기 중 사라진 수집기는 시작하지 않는다.
    await writeFile(join(temp, "dist/connectors/run-sync.js"), `
      const fs = require("node:fs");
      setInterval(() => { if (fs.existsSync("resume")) process.exit(0); }, 20);
      setTimeout(() => process.exit(1), 10000);`);
    const { mock } = await import("node:test");
    const { WorkSlots } = await import(`${DIST}/util/work-slots.js`);
    const key = TAG + randomUUID();
    const collector = (await itemsPool.query(
      "INSERT INTO org_collector(key,preset_key,instance_key,enabled) VALUES($1,'local',$1,true) RETURNING id", [key])).rows[0];

    const blockers = [];
    try {
      for (let n=0; n<3; n++) {
        blockers.push(await tracker.startConnectorRun("busy"+n, {trigger:"cron",startedBy:TAG}));
      }
      const originalTake = WorkSlots.prototype.take;
      let entered;
      const queued = new Promise(resolve => { entered = resolve; });
      const observed = mock.method(WorkSlots.prototype, "take", function (...args) {
        const result = originalTake.apply(this, args);
        entered(true);
        return result;
      });
      const waiting = Promise.allSettled([tracker.startConnectorRun("local", {
        trigger:"cron", startedBy:TAG, collectorId:Number(collector.id),
      })]);
      const sawQueue = await Promise.race([queued, waiting.then(() => false)]);
      observed.mock.restore();
      await itemsPool.query("UPDATE org_collector SET enabled=false WHERE id=$1", [collector.id]);
      const [manual] = await Promise.allSettled([tracker.startConnectorRun("manual", { trigger:"manual", startedBy:TAG })]);
      await writeFile(join(temp, "resume"), "");
      const [scheduled] = await waiting;
      const late = [manual,scheduled].filter(r=>r.status==="fulfilled").map(r=>r.value.done);
      await Promise.all(late);
      const extra = await itemsPool.query(
        "SELECT count(*)::int AS n FROM connector_run WHERE started_by=$1 AND (system='manual' OR collector_id=$2)", [TAG,collector.id]);
      chk("R6 대기 기한을 넘긴 수동 수집은 자리 부족으로 응답한다",
        manual.status==="rejected" && manual.reason instanceof tracker.RunCapacityError);
      chk("R7 대기 중 중지한 수집기는 시작하지 않으며 두 요청 모두 실행 기록을 만들지 않는다",
        sawQueue && scheduled.status==="rejected" && scheduled.reason.status===409 && extra.rows[0].n===0);
    } finally {
      mock.restoreAll();
      await writeFile(join(temp, "resume"), "");
      await Promise.allSettled(blockers.map(r=>r.done));
      await itemsPool.query("DELETE FROM org_collector WHERE id=$1 AND key=$2", [collector.id,key]);
    }

  } finally {
    process.chdir(original);
    if (header === undefined) delete process.env.LIVELY_TENANT_HEADER_SECRET;
    else process.env.LIVELY_TENANT_HEADER_SECRET = header;
    await rm(temp, { recursive:true, force:true });
  }
} catch (e) {
  bad("예외", e?.stack ?? String(e));
} finally {
  await cleanup().catch(() => {});
  await itemsPool.end?.().catch?.(() => {});
}

console.log(`\n${pass} passed, ${fail} failed (run child start race PG)`);
process.exit(fail ? 1 : 0);
