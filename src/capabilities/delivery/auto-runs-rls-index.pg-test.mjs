// 「자동 실행」 두 집계 쿼리(collectorRunsSql · DAILY_AUDIT_SQL)가 행 수준 보안(RLS)이 걸린 앱 역할에서도 인덱스로 좁혀 읽는지,
//  그리고 세는 값이 사양대로인지 — 실제 Postgres 필요(기본 유닛 체인 밖).
//    npm run build && ITEMS_DATABASE_URL=... node src/capabilities/delivery/auto-runs-rls-index.pg-test.mjs
//
//  사양 엣지 표(행마다 단언):
//   A0 값 — 수집 실행 줄의 inserted/updated 는 그 실행 구간 [started_at, finished_at] 안의 같은 계열 감사 행 수다.
//      구간 밖(웹훅 등)·다른 계열·다른 entity 는 세지 않는다. 날짜별 합계는 같은 계열 실행 구간에 든 감사 행만,
//      겹친 두 실행에 든 행도 한 번만 센다.
//   A1 계획 — 앱 역할로 수집 실행 줄을 EXPLAIN ANALYZE 하면 감사 표를 읽은 행의 합이 (실행 수 + 감사 행 수)의 작은 배수다.
//      상한이 인덱스 조건이 못 되면 실행마다 시작 시각부터 표 끝까지 읽어 실행 수 × 감사 행 수로 커진다.
//   A2 계획 — 날짜별 합계는 감사 행마다 그 계열의 12시간 안 실행만 읽는다. EXISTS 가 세미조인으로 풀리거나 하위 쿼리 조건이
//      인덱스 조건이 못 되면 감사 행 × 그 계열 실행 전체만큼 읽는다.
//
//  역할·정책은 prefilter-thread-index.pg-test.mjs P3 와 같은 방식으로 트랜잭션 안에서만 만들고 ROLLBACK 한다.
//  시험 행은 2001년에 둔다 — 같은 DB 를 쓰는 다른 시험이 지금 시각에 남긴 행이 창에 들지 않게.
import assert from "node:assert/strict";
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
await (await import(`${DIST}/boot/schemas.js`)).initAllSchemas();
const { collectorRunsSql, DAILY_AUDIT_SQL } = await import(`${DIST}/capabilities/delivery/auto-runs.js`);

let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const q = async (sql, v = []) => (await itemsPool.query(sql, v)).rows;

const SA = "arpg-a", SB = "arpg-b";
const T0 = Date.parse("2001-02-03T00:00:00Z");
const at = (min) => new Date(T0 + min * 60_000).toISOString();
const SINCE = at(-60), UNTIL = at(130 * 60);

const cleanup = async () => {
  await q(`DELETE FROM connector_run WHERE system = ANY($1::text[])`, [[SA, SB]]);
  await q(`DELETE FROM org_content_audit WHERE actor = ANY($1::text[])`, [[`connector:${SA}`, `connector:${SB}`]]);
};
await cleanup();

// ── 준비 ──
const runs = [];      // { system, start, end } (분)
const audits = [];    // { actor, op, entity, at } (분)
const addRun = (system, start, end) => runs.push({ system, start, end });
const addAudit = (system, op, minute, entity = "source") => audits.push({ actor: `connector:${system}`, op, entity, at: minute });
// SA: 1시간마다 2분짜리 실행 120회(5일). 실행마다 새로 2 · 바뀜 1 · 지식 아닌 entity 1(안 셈), 실행 사이에 웹훅 1(안 셈).
for (let i = 0; i < 120; i++) {
  const s = i * 60;
  addRun(SA, s, s + 2);
  addAudit(SA, "insert", s + 0.5); addAudit(SA, "insert", s + 1, "knowledge"); addAudit(SA, "update", s + 1.5);
  addAudit(SA, "insert", s + 1.2, "task");
  addAudit(SA, "insert", s + 5);
}
// SB: 겹친 두 실행 [600, 640] · [620, 660] — 630 의 행은 두 실행 줄 모두에 잡히지만 날짜별 합계에는 한 번만 든다.
addRun(SB, 600, 640); addRun(SB, 620, 660);
addAudit(SB, "insert", 610); addAudit(SB, "insert", 630); addAudit(SB, "update", 650); addAudit(SB, "update", 700);
// 끝나지 않은 실행(finished_at NULL) — 끝 시각은 지금이다. 지금까지 읽으므로 같은 DB 의 다른 시험 행에 닿아 계획 상한(A1·A2)
//  창 밖(RUN_OPEN)에 두고 값만 단언한다.
const RUN_OPEN = 20 * 24 * 60;
const OPEN_SINCE = at(RUN_OPEN - 60), OPEN_UNTIL = at(RUN_OPEN + 60);
const openRun = { system: SB, start: RUN_OPEN, end: Infinity };
const openAudits = [{ actor: `connector:${SB}`, op: "insert", entity: "source", at: RUN_OPEN + 10 },
  { actor: `connector:${SB}`, op: "update", entity: "source", at: RUN_OPEN + 20 }];

for (const r of runs) {
  await q(`INSERT INTO connector_run(system, status, started_at, finished_at) VALUES ($1, 'ok', $2, $3)`, [r.system, at(r.start), at(r.end)]);
}
await q(`INSERT INTO connector_run(system, status, started_at, finished_at) VALUES ($1, 'running', $2, NULL)`, [openRun.system, at(openRun.start)]);
for (const a of openAudits) {
  await q(`INSERT INTO org_content_audit(at, entity, entity_key, op, actor) VALUES ($1, $2, 'k', $3, $4)`, [at(a.at), a.entity, a.op, a.actor]);
}
for (const a of audits) {
  await q(`INSERT INTO org_content_audit(at, entity, entity_key, op, actor) VALUES ($1, $2, 'k', $3, $4)`, [at(a.at), a.entity, a.op, a.actor]);
}
await q(`ANALYZE connector_run`); await q(`ANALYZE org_content_audit`);

// 사양으로 계산한 기대값
const counted = (a) => a.entity === "source" || a.entity === "knowledge";
const inRun = (a, r) => a.actor === `connector:${r.system}` && a.at >= r.start && a.at <= r.end;
const wantRows = runs.map((r) => ({
  key: `${r.system}@${r.start}`,
  inserted: audits.filter((a) => counted(a) && a.op === "insert" && inRun(a, r)).length,
  updated: audits.filter((a) => counted(a) && a.op === "update" && inRun(a, r)).length,
})).sort((x, y) => x.key.localeCompare(y.key));
const wantDaily = {};
for (const a of audits) {
  if (!counted(a) || !runs.some((r) => inRun(a, r) && a.at - r.start < 12 * 60)) continue;
  const k = `${at(a.at).slice(0, 10)}/${a.op}`;
  wantDaily[k] = (wantDaily[k] ?? 0) + 1;
}

// ── 앱 역할(RLS) 트랜잭션 ──
const ROLE = "arpg_pg_test_app";
const TABLES = ["connector_run", "org_content_audit", "org_collector"];
const STRICT = "current_setting('app.tenant_id')::uuid";
const RELS = new Set(["connector_run", "org_content_audit"]);
const work = (node, acc = { read: 0, joinRemoved: 0 }) => {
  if (Array.isArray(node)) { for (const v of node) work(v, acc); return acc; }
  if (node && typeof node === "object") {
    const loops = Number(node["Actual Loops"] ?? 1);
    if (RELS.has(node["Relation Name"])) {
      acc.read += (Number(node["Actual Rows"] ?? 0) + Number(node["Rows Removed by Filter"] ?? 0)
        + Number(node["Rows Removed by Index Recheck"] ?? 0)) * loops;
    }
    acc.joinRemoved += Number(node["Rows Removed by Join Filter"] ?? 0) * loops;
    if (node.Plans) work(node.Plans, acc);
    if (node.Plan) work(node.Plan, acc);
  }
  return acc;
};
const asApp = async (fn) => {
  const [{ tid }] = await q(`SELECT DISTINCT tenant_id::text AS tid FROM connector_run WHERE system=$1`, [SA]);
  const c = await itemsPool.connect();
  try {
    await c.query("BEGIN");
    try {
      await c.query(`CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await c.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
      await c.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
      for (const t of TABLES) {
        await c.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
        await c.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
        await c.query(`CREATE POLICY arpg_tenant_isolation ON ${t} FOR ALL TO ${ROLE} USING (tenant_id = ${STRICT})`);
      }
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tid]);
      await c.query(`SET LOCAL ROLE ${ROLE}`);
      await c.query("SET LOCAL enable_seqscan = off");
      return await fn(c);
    } finally { await c.query("ROLLBACK"); }
  } finally { c.release(); }
};
const plan = async (c, sql, v) => (await c.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, v)).rows[0]["QUERY PLAN"];
const BOUND = 4 * (runs.length + audits.length);
// 감사 행마다 같은 계열에서 12시간 안에 시작한 실행 수의 합 — 새 형태가 많아야 읽는 양이다.
const LOOKBACK = audits.reduce((n, a) => n + runs.filter((r) => `connector:${r.system}` === a.actor && r.start <= a.at && a.at - r.start < 12 * 60).length, 0);
const BOUND2 = 2 * (LOOKBACK + runs.length + audits.length);

try {
await asApp(async (c) => {
  // A0
  const got = (await c.query(collectorRunsSql(5000), [SINCE, UNTIL])).rows
    .map((x) => ({ key: `${x.system}@${Math.round((Date.parse(new Date(x.started_at).toISOString()) - T0) / 60_000)}`, inserted: x.inserted, updated: x.updated }))
    .sort((x, y) => x.key.localeCompare(y.key));
  assert.deepEqual(got, wantRows, "A0 실행 줄의 새로·바뀜은 그 실행 구간 안의 같은 계열 source·knowledge 감사 행 수다");
  const daily = {};
  for (const x of (await c.query(DAILY_AUDIT_SQL, [SINCE, UNTIL, "UTC"])).rows) daily[`${x.day}/${x.op}`] = x.n;
  assert.deepEqual(daily, wantDaily, "A0 날짜별 합계는 실행 구간에 든 감사 행만, 겹친 실행에 든 행은 한 번만 센다");
  const openRows = (await c.query(collectorRunsSql(5000), [OPEN_SINCE, OPEN_UNTIL])).rows;
  assert.deepEqual(openRows.map((x) => [x.system, x.inserted, x.updated]), [[SB, 1, 1]],
    "A0 끝나지 않은 실행은 지금까지 들어온 감사 행을 센다(finished_at 만 쓰면 0 이 된다)");
  const openDaily = {};
  for (const x of (await c.query(DAILY_AUDIT_SQL, [OPEN_SINCE, OPEN_UNTIL, "UTC"])).rows) openDaily[`${x.day}/${x.op}`] = x.n;
  const openDay = at(RUN_OPEN).slice(0, 10);
  assert.deepEqual(openDaily, { [`${openDay}/insert`]: 1, [`${openDay}/update`]: 1 },
    "A0 날짜별 합계도 끝나지 않은 실행 구간의 감사 행을 센다");
  ok("A0 값 — 실행 줄·날짜별 합계가 사양대로 센다");

  // A1
  const w1 = work(await plan(c, collectorRunsSql(5000), [SINCE, UNTIL]));
  assert.ok(w1.read + w1.joinRemoved <= BOUND,
    `A1 수집 실행 줄 — 앱 역할에서 ${w1.read}행 읽고 조인 필터로 ${w1.joinRemoved}행 버렸다(상한 ${BOUND}). `
    + `실행 끝 시각이 하위 쿼리 안에서 now() 로 계산되면 상한이 인덱스 조건이 못 된다`);
  ok("A1 계획 — 수집 실행 줄이 실행마다 감사 표 끝까지 읽지 않는다");

  // A2
  const w2 = work(await plan(c, DAILY_AUDIT_SQL, [SINCE, UNTIL, "UTC"]));
  assert.ok(w2.read + w2.joinRemoved <= BOUND2,
    `A2 날짜별 합계 — 앱 역할에서 ${w2.read}행 읽고 조인 필터로 ${w2.joinRemoved}행 버렸다(상한 ${BOUND2}). `
    + `EXISTS 가 세미조인으로 풀렸거나 계열·하한이 하위 쿼리 안에서 계산되는지 보라`);
  ok("A2 계획 — 날짜별 합계가 감사 행마다 그 계열 실행만 인덱스로 찾는다");
});
} finally {
  await cleanup();
}
console.log(`\nauto-runs-rls-index.pg-test: ${pass} passed`);
await itemsPool.end().catch(() => {});
process.exit(0);
