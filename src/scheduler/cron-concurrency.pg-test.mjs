// 크론 동시 실행 상한(CRON_MAX_CONCURRENCY)을 실제 엔진 틱으로 잰다 — 실제 Postgres 필요(기본 유닛 체인 밖).
//  CI 의 services:postgres 잡에서(run-tests --pg 가 자동 수집), 또는 로컬에서 수동 실행:
//    npm run build && ITEMS_DATABASE_URL=… node src/scheduler/cron-concurrency.pg-test.mjs
//
//  왜 이 계층인가: 고르는 규칙(cron-concurrency.ts pickCronRunnable)은 유닛이 고정하지만, 엔진이 그 규칙에 **무엇을 넘기고**
//   (실행 중 수) **고른 것만 띄우는지**(미룬 잡은 실행 기록을 안 남긴다)는 틱(engine.ts) 안에 있다 — 그 배선을 바꿔도 유닛은
//   초록이었다. 여기서는 **다시 읽은 잡 행**(last_run_at · last_status · enabled), 액션이 실제로 불린 순서, /readyz 가 싣는
//   스냅샷(cronConcurrencySnapshot)으로 단언한다.
//   C1~C3 상한만큼만 · 오래 기다린 잡부터 · 미룬 잡은 기록이 그대로   C4 실행 중 = 상한이면 더 안 띄운다
//   C5 수동 실행은 상한 밖에서 돌고 실행 중 수에 든다   C6 이미 도는 잡만큼 덜 띄운다   C7 예외로 끝난 잡도 자리를 돌려준다
//   C8 미뤄진 매일 잡(그 분을 넘겼다)이 자리가 나면 돈다   C9 상한 0(기본)이면 실행 중 수와 무관하게 전부 띄운다
//
//  액션: org_cron.action 은 허용목록(CHECK)이라 시험용 키를 못 넣는다 — 허용 키 하나(metric_measure)의 run 을 **이 프로세스
//   안에서만** 시험이 붙잡았다 놓는 가짜로 바꿔 끼운다(외부 효과 없음 · 이 시험의 잡이 아니면 원래 run 으로 넘긴다). 끝나면 되돌린다.
//  ⚠ 격리를 위해 켜진 잡을 모두 끄고(시드 잡 포함) 끝나면 되돌린다 — DB 이름이 `_test` 로 끝나지 않으면 시작하지 않는다.
//  ⚠ 틱이 곁들여 띄우는 지속 수집 트리거는 끈다(LIVELY_COLLECT_SCHEDULE=off) — 수집 실행을 띄우지 않게. 바꾼 env 는 끝에 되돌린다.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");

const ENV_KEYS = ["CRON_MAX_CONCURRENCY", "CRON_STAGGER_SEC", "LIVELY_COLLECT_SCHEDULE"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const restoreEnv = () => { for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; } };
process.env.LIVELY_COLLECT_SCHEDULE = "off";
delete process.env.CRON_STAGGER_SEC;           // 시각형 잡의 고정 지연 끔 — 매치 분 그대로 due
process.env.CRON_MAX_CONCURRENCY = "2";

const { itemsPool } = await import(`${DIST}/db/client.js`);
const { CRON_ACTIONS } = await import(`${DIST}/scheduler/registry.js`);
const { runSchedulerTickOnce, runCronById, cronConcurrencySnapshot } = await import(`${DIST}/scheduler/engine.js`);
const { orgTimezone } = await import(`${DIST}/org/timezone.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const T = "tcap";                                // 이 시험만의 접두 — 남의 잡과 안 섞인다
const ACTION = "metric_measure";
const ONCE = `${T}-once`, OLD_A = `${T}-old-a`, OLD_B = `${T}-old-b`, DAILY = `${T}-daily`, MINUTE = `${T}-minute`, NOT_DUE = `${T}-not-due`;

// ── 가짜 액션 — 불린 순서를 적고, 시험이 끝내 줄 때까지 붙잡는다 ──
const def = CRON_ACTIONS.find((a) => a.key === ACTION);
const realRun = def.run;
const calls = [];                                // 엔진이 실제로 띄운 잡(가짜 액션이 불린 순서)
const held = new Map();                          // 잡 id → 아직 안 끝난 실행의 resolve/reject
def.run = (params, job) => {
  if (!String(job.id).startsWith(`${T}-`)) return realRun(params, job);
  calls.push(job.id);
  return new Promise((resolve, reject) => { held.set(job.id, { resolve, reject }); });
};

const snap = () => cronConcurrencySnapshot();
/** 실행 중 수가 want 가 될 때까지 — executeAndRecord 가 기록을 마치고 자리를 돌려주는 데 걸리는 만큼만 기다린다. */
async function settle(want) {
  for (let i = 0; i < 500 && snap().running !== want; i++) await sleep(10);
  return snap().running;
}
/** 붙잡은 실행 하나를 끝낸다(성공 또는 예외) — 실행 중 수가 하나 줄 때까지 기다린다. */
async function finish(id, { throwing = false } = {}) {
  const h = held.get(id);
  if (!h) throw new Error(`붙잡힌 실행이 없다: ${id}`);
  held.delete(id);
  const before = snap().running;
  if (throwing) h.reject(new Error("시험이 일부러 낸 실패")); else h.resolve({ status: "ok", summary: { test: id } });
  return settle(before - 1);
}
const row = async (id) => (await itemsPool.query(`SELECT id, last_run_at, last_status, enabled FROM org_cron WHERE id=$1`, [id])).rows[0];
const ms = (v) => (v == null ? null : new Date(v).getTime());
const ins = (id, o) => itemsPool.query(
  `INSERT INTO org_cron(id, label, action, interval_sec, cron_expr, last_run_at, run_once, enabled) VALUES($1,$2,$3,$4,$5,$6,$7,true)`,
  [id, `${T} 시험 잡`, ACTION, o.interval ?? 600, o.cron ?? null, o.last ?? null, o.once ?? false]);
const dropJobs = () => itemsPool.query(`DELETE FROM org_cron WHERE id LIKE $1`, [`${T}-%`]);

let parked = { tenants: [], ids: [] };
async function cleanup() {
  for (const [, h] of held) h.resolve({ status: "ok", summary: { cleanup: true } });   // 붙잡힌 실행을 풀어 기록을 마치게
  held.clear();
  await settle(0);
  await dropJobs();
  if (parked.ids.length) {
    await itemsPool.query(
      `UPDATE org_cron SET enabled=true WHERE (tenant_id, id) IN (SELECT * FROM unnest($1::uuid[], $2::text[]))`, [parked.tenants, parked.ids]);
  }
  parked = { tenants: [], ids: [] };
  def.run = realRun;
  restoreEnv();
}

const dbName = (await itemsPool.query(`SELECT current_database() AS n`)).rows[0].n;
if (!/_test$/.test(dbName)) {
  console.error(`이 시험은 켜진 잡을 끄고 되돌린다 — DB '${dbName}' 은(는) 시험용이 아니라 시작하지 않습니다(이름이 _test 로 끝나야 한다)`);
  def.run = realRun; restoreEnv();
  await itemsPool.end().catch(() => {});
  process.exit(1);
}

try {
  await dropJobs();
  const p = (await itemsPool.query(`UPDATE org_cron SET enabled=false WHERE enabled RETURNING tenant_id, id`)).rows;
  parked = { tenants: p.map((r) => r.tenant_id), ids: p.map((r) => r.id) };

  // 매일 잡 — 조직 시간대로 «2분 전» 시각에 맞춘다. 마지막 실행은 어제 그 시각 직후 → 오늘 그 분은 이미 지났다.
  const tz = await orgTimezone();
  const now = Date.now();
  const twoMinAgo = new Date(now - 2 * 60_000);
  const hm = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "numeric", hourCycle: "h23" })
    .formatToParts(twoMinAgo).map((x) => [x.type, x.value]));
  const days3 = new Date(now - 3 * 86_400_000).toISOString();
  await ins(ONCE, { once: true });                                               // 한 번도 안 돈 1회성
  await ins(OLD_A, { last: days3 });                                             // 3일 전 — OLD_B 와 같은 시각(id 순)
  await ins(OLD_B, { last: days3 });
  await ins(DAILY, { cron: `${Number(hm.minute)} ${Number(hm.hour)} * * *`, last: new Date(twoMinAgo.getTime() - 86_400_000 + 5_000).toISOString() });
  await ins(MINUTE, { cron: "* * * * *", last: new Date(now - 3 * 60_000).toISOString() });
  await ins(NOT_DUE, { last: new Date(now).toISOString() });                     // 아직 때가 아니다
  const before = Object.fromEntries(await Promise.all([OLD_B, DAILY, MINUTE].map(async (id) => [id, ms((await row(id)).last_run_at)])));
  const d0 = snap().deferralsTotal;

  // ═══ 틱 1 — 상한 2, 실행 중 0, due 5 ═══
  await runSchedulerTickOnce();
  chk("C1 한 틱은 상한만큼만 띄운다(due 5 · 상한 2)", calls.length === 2, JSON.stringify(calls));
  chk("C2 오래 기다린 잡부터 — 안 돈 1회성, 그다음 가장 오래된 잡(같은 시각은 id 순)", JSON.stringify(calls) === JSON.stringify([ONCE, OLD_A]), JSON.stringify(calls));
  {
    const after = Object.fromEntries(await Promise.all([OLD_B, DAILY, MINUTE].map(async (id) => [id, ms((await row(id)).last_run_at)])));
    chk("C3 미룬 잡은 실행 기록(last_run_at)이 그대로다", JSON.stringify(after) === JSON.stringify(before), `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    chk("C3b 때가 아닌 잡은 띄우지 않는다", !calls.includes(NOT_DUE), JSON.stringify(calls));
    const s = snap();
    chk("C3c /readyz 스냅샷 — 실행 중 2 · 상한 2 · 미룸 3", s.running === 2 && s.cap === 2 && s.deferralsTotal - d0 === 3, JSON.stringify(s));
  }

  // ═══ 틱 2 — 실행 중이 상한과 같다(경계) ═══
  await runSchedulerTickOnce();
  chk("C4 실행 중 = 상한이면 더 띄우지 않는다", calls.length === 2, JSON.stringify(calls));
  chk("C4b 그 틱의 due 3개는 다시 미뤘다", snap().deferralsTotal - d0 === 6, JSON.stringify(snap()));

  // ═══ 수동 실행 — 상한 밖 ═══
  const manual = runCronById(MINUTE);
  const r5 = await settle(3);
  chk("C5 수동 실행은 상한을 거치지 않고 돌며 실행 중 수에 든다", calls.includes(MINUTE) && r5 === 3, `${JSON.stringify(calls)} running=${r5}`);

  // ═══ 예외로 끝난 잡 · 정상으로 끝난 1회성 ═══
  await finish(ONCE);
  const r7 = await finish(OLD_A, { throwing: true });
  const [rowOnce, rowOldA] = [await row(ONCE), await row(OLD_A)];
  chk("C7 예외로 끝난 잡도 자리를 돌려준다(실행 중 3 → 1)", r7 === 1, `running=${r7}`);
  chk("C7b 그 실행은 error 로 기록된다", rowOldA.last_status === "error" && ms(rowOldA.last_run_at) > now - 60_000, JSON.stringify(rowOldA));
  chk("C7c 1회성은 돌고 꺼진다", rowOnce.enabled === false && !!rowOnce.last_run_at, JSON.stringify(rowOnce));

  // ═══ 틱 3 — 실행 중 1(수동), 상한 2, due 2(OLD_B · DAILY) ═══
  await runSchedulerTickOnce();
  chk("C6 이미 도는 잡만큼 덜 띄운다 — 자리 1개에 가장 오래 기다린 잡 하나", JSON.stringify(calls.slice(3)) === JSON.stringify([OLD_B]), JSON.stringify(calls));
  chk("C6b 남은 매일 잡은 아직 기록이 그대로다", ms((await row(DAILY)).last_run_at) === before[DAILY], JSON.stringify(await row(DAILY)));

  await finish(MINUTE);
  await manual;

  // ═══ 틱 4 — 자리가 났다 ═══
  await runSchedulerTickOnce();
  chk("C8 그 분을 넘겨 두 번 미뤄진 매일 잡이 자리가 나면 돈다", JSON.stringify(calls.slice(4)) === JSON.stringify([DAILY]), JSON.stringify(calls));
  await finish(DAILY);
  await finish(OLD_B);
  chk("C8b 매일 잡의 last_run_at 이 이번 실행으로 찍혔다", ms((await row(DAILY)).last_run_at) > now - 60_000, JSON.stringify(await row(DAILY)));
  chk("C8c 다 끝나면 실행 중 0", snap().running === 0, JSON.stringify(snap()));

  // ═══ 틱 5 — 상한 0(기본) — 실행 중 1, due 4 ═══
  delete process.env.CRON_MAX_CONCURRENCY;
  await itemsPool.query(`UPDATE org_cron SET last_run_at=$2, last_status=NULL WHERE id = ANY($1::text[])`, [[OLD_A, OLD_B, DAILY, MINUTE], days3]);
  const manual2 = runCronById(NOT_DUE);
  await settle(1);
  const d9 = snap().deferralsTotal;
  const n9 = calls.length;
  await runSchedulerTickOnce();
  const fresh = calls.slice(n9).sort();
  chk("C9 상한 0(기본)이면 실행 중 잡이 있어도 due 를 전부 띄운다", JSON.stringify(fresh) === JSON.stringify([DAILY, MINUTE, OLD_A, OLD_B].sort()), JSON.stringify(fresh));
  chk("C9b 스냅샷 — 상한 0 · 실행 중 5 · 미룸 없음", snap().cap === 0 && snap().running === 5 && snap().deferralsTotal === d9, JSON.stringify(snap()));
  for (const id of [...held.keys()]) await finish(id);
  await manual2;
} catch (e) {
  bad("예외", String(e?.stack ?? e));
} finally {
  await cleanup().catch((e) => bad("정리", String(e)));
  const left = (await itemsPool.query(`SELECT count(*)::int AS n FROM org_cron WHERE id LIKE $1`, [`${T}-%`]).catch(() => ({ rows: [{ n: -1 }] }))).rows[0].n;
  chk("Z 시험 잡을 남기지 않는다", left === 0, `남은 시험 잡 ${left}`);
  console.log(`${pass} passed, ${fail} failed`);
  await itemsPool.end().catch(() => {});
  process.exit(fail ? 1 : 0);
}
