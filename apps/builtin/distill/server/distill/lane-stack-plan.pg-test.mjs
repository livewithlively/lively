// 상위 레인을 많이 쌓은 레인의 인박스·잔량, 그리고 방치 판정 — 실제 Postgres 필요(기본 유닛 체인 밖).
//    npm run build && ITEMS_DATABASE_URL=... node apps/builtin/distill/server/distill/lane-stack-plan.pg-test.mjs
//
//  왜 이 시험인가: 레인의 배타 배정은 앞선 레인들의 스코프를 부정해 붙인다. 그 부정을 레인마다 따로 이어 붙이면
//   (NOT COALESCE(h1) AND NOT COALESCE(h2) …) 플래너가 절마다 선택도를 0.5 로 보고 곱해, 상위 레인 k 개에서 후보를
//   0.5^k 로 추정한다. 상위 레인이 열 몇 개면 추정이 1행으로 무너지고, 그 추정 위에서 사전필터 조인(스레드 목록 ⋈
//   사전필터 집계)이 Nested Loop 가 되어 **사전필터 집계를 스레드마다 다시 돈다**(스레드 수 × 자료 수). 앱 역할에서
//   statement_timeout 으로 끊기는 계획이다. 유닛(distiller.test.ts X 절)은 SQL 모양만 보므로, 계획은 실 DB 로만 보인다.
//   방치 판정(strandedWhereSql)의 «어느 켜진 레인도 담당 안 함» 도 같은 곱셈 꼴이었다(NOT (COALESCE(a) OR COALESCE(b) …)).
//
//  사양 엣지 표(행마다 단언):
//   L1 결과 — 상위 16레인(채널 · 작성자 · 종류 담당, 꺼진 레인 하나)을 쌓은 catch-all 레인의 인박스·잔량이 사양 집합과 같다
//      · 켜진 상위 레인이 담당하는 자료는 빠진다 · 꺼진 레인의 담당 자료는 남는다
//      · 채널·작성자가 없는 자료는 그 칸으로 담당하는 상위 레인이 못 가져가 이 레인에 남는다(부재 흡수 — 3값 논리)
//      · 지식 링크·판정 기록이 자료 수정 뒤면 빠지고, 앞이면(수정분) 다시 들어온다 · 다른 레인의 판정 기록은 무관하다
//      · 사전필터를 켜도(모든 스레드 통과 규칙) 같은 집합이다
//   L2 계획 — RLS 가 걸린 비소유자 역할로 사전필터 레인의 인박스·잔량을 EXPLAIN ANALYZE 하면
//      · 사전필터 집계(source x 를 품은 집계 노드)가 한 번만 돈다(스레드마다 다시 돌지 않는다)
//      · 어느 노드도 source 행 수의 K 배보다 많은 행을 처리하지 않는다(처리 = 낸 행 + 필터·조인 필터로 버린 행, × loops)
//   L3 방치 — 같은 레인들이 켜져 있을 때 방치 판정의 이 시험 자료 몫이 사양 집합과 같다(부재 흡수 포함),
//      그리고 방치 집계(countStrandedSources 꼴)·배치(buildStrandedQuery) 계획도 L2 의 처리 상한 안이다
//
//  역할·정책은 prefilter-thread-index.pg-test.mjs P3 와 같은 모양으로 트랜잭션 안에서만 만들고 ROLLBACK 한다.
import assert from "node:assert/strict";
const DIST = new URL("../../../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
await (await import(`${DIST}/boot/schemas.js`)).initAllSchemas();
const { loadBuiltinServers } = await import(`${DIST}/apps/builtin-servers.js`);
await loadBuiltinServers();   // 증류 앱의 모듈은 앱이 뜬 뒤에 쓸 수 있다
const APP = `${DIST}/builtin-apps/distill/server`;
const { buildInboxQuery, buildBacklogQuery, buildStrandedQuery, strandedWhereSql, Params } = await import(`${APP}/distill/distiller.js`);

let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const q = async (sql, v = []) => (await itemsPool.query(sql, v)).rows;

const SYS = "lstack-pg-test";             // 이 시험의 자료만 대상 레인 스코프(match_system)에 든다
const KN = "lstack-pg-test-k";
const N = 600, PER_THREAD = 3;            // 자료 600건 · 스레드 200개(인박스 한 번에 다 담기게 스레드 상한 200 안)

const cleanup = async () => {
  await q(`DELETE FROM org_distiller WHERE key LIKE 'lstack-pg-test%'`);          // seen 은 FK CASCADE
  await q(`DELETE FROM org_stranded_seen WHERE source_id IN (SELECT id FROM source WHERE external_system=$1)`, [SYS]);
  await q(`DELETE FROM knowledge_source WHERE name = $1`, [KN]);
  await q(`DELETE FROM knowledge WHERE name = $1`, [KN]);
  await q(`DELETE FROM source WHERE external_system=$1`, [SYS]);
};
await cleanup();

// ── 준비 ──
//  자료 i(1..N): 스레드 t = ceil(i/3). 채널은 스레드마다 lc0..lc8, t%10==9 이면 채널 없음. 작성자는 i%5 → au0..au3, 4 면 없음.
const chOf = (t) => (t % 10 === 9 ? null : `lc${t % 10}`);
const auOf = (i) => (i % 5 === 4 ? null : `au${i % 5}`);
const superseded = (i) => i % 31 === 0;
const BASE = Date.parse("2003-03-03T00:00:00Z");
const whenOf = (t) => new Date(BASE - t * 60_000).toISOString();
const idOf = new Map();
for (let i = 1; i <= N; i++) {
  const t = Math.ceil(i / PER_THREAD);
  const f = { thread_ts: `lstack.${t}`, ts: `lstack.${t}.${i}` };
  if (chOf(t)) f.container_name = chOf(t);
  if (auOf(i)) f.author_name = auOf(i);
  const [r] = await q(
    `INSERT INTO source(kind, title, body_md, external_system, fields, lifecycle, occurred_at, updated_at)
     VALUES ('slack', $1, '본문', $2, $3::jsonb, $4, $5, $5) RETURNING id`,
    [`lstack ${i}`, SYS, JSON.stringify(f), superseded(i) ? "superseded" : "active", whenOf(t)]);
  idOf.set(i, Number(r.id));
}
const [lane0] = await q(`INSERT INTO org_distiller(key, enabled, priority, match_system) VALUES ('lstack-pg-test', true, 0, $1) RETURNING id`, [SYS]);
const [other] = await q(`INSERT INTO org_distiller(key, enabled, priority) VALUES ('lstack-pg-test-other', false, 0) RETURNING id`);
const LANE_ID = Number(lane0.id), OTHER_ID = Number(other.id);
await q(`INSERT INTO knowledge(name, title) VALUES ($1, 'lstack')`, [KN]);
//  지식 링크: i%4==0 → 수정 뒤(빠짐) · i%4==1 이고 i%3==0 → 수정 앞(수정분 — 남음)
//  판정 기록(이 레인): i%7==0 → 뒤(빠짐) · i%7==3 → 앞(남음). 다른 레인: 짝수 전부(무관해야)
//  방치 판정 기록: i%11==0 → 뒤(방치에서 빠짐) · i%11==5 → 앞(남음)
for (let i = 1; i <= N; i++) {
  const id = idOf.get(i), t = Math.ceil(i / PER_THREAD);
  const at = (min) => new Date(Date.parse(whenOf(t)) + min * 60_000).toISOString();
  if (i % 4 === 0) await q(`INSERT INTO knowledge_source(name, source_id, relation, created_at) VALUES ($1, $2, 'derived_from', $3)`, [KN, id, at(1)]);
  else if (i % 4 === 1 && i % 3 === 0) await q(`INSERT INTO knowledge_source(name, source_id, relation, created_at) VALUES ($1, $2, 'derived_from', $3)`, [KN, id, at(-1)]);
  if (i % 7 === 0) await q(`INSERT INTO org_distiller_seen(distiller_id, source_id, seen_at) VALUES ($1, $2, $3)`, [LANE_ID, id, at(1)]);
  else if (i % 7 === 3) await q(`INSERT INTO org_distiller_seen(distiller_id, source_id, seen_at) VALUES ($1, $2, $3)`, [LANE_ID, id, at(-1)]);
  if (i % 2 === 0) await q(`INSERT INTO org_distiller_seen(distiller_id, source_id, seen_at) VALUES ($1, $2, $3)`, [OTHER_ID, id, at(60)]);
  if (i % 11 === 0) await q(`INSERT INTO org_stranded_seen(source_id, seen_at) VALUES ($1, $2)`, [id, at(1)]);
  else if (i % 11 === 5) await q(`INSERT INTO org_stranded_seen(source_id, seen_at) VALUES ($1, $2)`, [id, at(-1)]);
}
await q(`ANALYZE source`); await q(`ANALYZE knowledge_source`); await q(`ANALYZE org_distiller_seen`); await q(`ANALYZE org_stranded_seen`);

// 증류기 행 — 상위 레인은 DB 에 저장하지 않는다(빌더는 순수 함수라 행 모양만 맞추면 된다 · distiller.test.ts 의 mk 와 같은 필드).
const row = (o) => ({
  key: "lstack", label: null, enabled: true, priority: 0,
  match_kinds: null, match_system: null, match_visibility: null,
  include_channels: null, exclude_channels: null, include_authors: null, exclude_authors: null,
  exclude_bots: false, min_chars: 0, lookback_days: null,
  criteria_md: null, format_md: null, target_category: null, default_type: null,
  name_prefix: null, thread_aware: false,
  prefilter_level: 0, prefilter_rules: null, prompt_sections: null,
  batch_size: 200, batch_max_msgs: 2000, mode: "headless", session_ref: null, harness: null, model: null, effort: null, requester: null,
  last_run_at: null, last_status: null, last_summary: null, note: null, updated_at: null,
  ...o,
});
const HIGHER = [
  row({ id: 990001, priority: 50, include_channels: ["lc0"] }),                          // 채널로 담당
  row({ id: 990002, priority: 49, include_authors: ["au1"] }),                           // 작성자로 담당(작성자 없는 자료엔 미결정)
  row({ id: 990003, priority: 48, include_channels: ["lc1"], include_authors: ["au2"] }), // 두 축 AND
  row({ id: 990004, priority: 47, match_kinds: ["email"] }),                             // 이 자료엔 거짓
  row({ id: 990005, priority: 46, include_channels: ["lc2"], enabled: false }),          // 꺼진 레인 — 담당하지 않는다
  ...Array.from({ length: 12 }, (_, k) => row({ id: 990010 + k, priority: 30 - k, include_channels: [`lstack-none-${k}`] })),
];
const ENABLED_HIGHER = HIGHER.filter((h) => h.enabled);
assert.ok(ENABLED_HIGHER.length >= 16, "상위 레인을 16개 이상 쌓아야 추정이 무너지는 자리다");
const PRE = { min_msgs: 1, min_decisive: 0, min_authors: 0, min_chars: 0 };   // 모든 스레드가 통과 — 결과는 같고 사전필터 조인만 생긴다
const lane = (prefilter) => row({ id: LANE_ID, key: "lstack-pg-test", priority: 0, match_system: SYS, prefilter_rules: prefilter ? PRE : null });
const ALL = (prefilter) => [lane(prefilter), ...HIGHER];

// 사양으로 계산한 기대 집합 — SQL 3값 논리 그대로: 칸이 없으면 그 칸 비교는 미결정이고, 미결정은 담당이 아니다.
const claimedBy = (i) => {
  const t = Math.ceil(i / PER_THREAD), ch = chOf(t), au = auOf(i);
  return (ch === "lc0") || (au === "au1") || (ch === "lc1" && au === "au2");
};
const want = [], wantStranded = [];
for (let i = 1; i <= N; i++) {
  if (superseded(i) || claimedBy(i) || i % 4 === 0) continue;
  if (i % 7 !== 0) want.push(idOf.get(i));
  if (i % 11 !== 0) wantStranded.push(idOf.get(i));
}
want.sort((a, b) => a - b); wantStranded.sort((a, b) => a - b);
assert.ok(want.length > 150 && wantStranded.length > 150, `기대 집합이 너무 작다(${want.length} · ${wantStranded.length})`);

// ── L1 ──
for (const prefilter of [false, true]) {
  const inbox = buildInboxQuery(lane(prefilter), ALL(prefilter), 200, null);
  const got = (await q(inbox.sql, inbox.values)).map((r) => Number(r.id)).sort((a, b) => a - b);
  assert.deepEqual(got, want, `L1 인박스(사전필터 ${prefilter ? "켬" : "끔"}) — 상위 레인 담당분·판정분이 빠지고, 부재·꺼진 레인·수정분은 남아야 한다`);
  const back = buildBacklogQuery(lane(prefilter), ALL(prefilter), prefilter);
  assert.equal(Number((await q(back.sql, back.values))[0].n), want.length, `L1 잔량(사전필터 ${prefilter ? "켬" : "끔"})이 인박스와 같은 집합을 세야 한다`);
}
ok("L1 결과 — 상위 16레인을 쌓은 레인의 인박스·잔량이 사양 집합과 같다(부재 흡수 · 꺼진 레인 · 수정분)");

// ── 앱 역할(RLS) ──
const ROLE = "lstack_pg_test_app";
const TABLES = ["source", "knowledge_source", "org_distiller_seen", "org_stranded_seen", "source_member", "knowledge_category", "category"];
const STRICT = "current_setting('app.tenant_id')::uuid";                  // activate.ts STRICT_EXPR 와 같은 식
const [{ tid }] = await q(`SELECT DISTINCT tenant_id::text AS tid FROM source WHERE external_system=$1`, [SYS]);
const asApp = async (fn) => {
  const c = await itemsPool.connect();
  try {
    await c.query("BEGIN");
    try {
      await c.query(`CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await c.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
      await c.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
      for (const t of TABLES) {
        if (!(await c.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [t])).rows[0].ok) continue;
        await c.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
        await c.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
        await c.query(`CREATE POLICY lstack_tenant_isolation ON ${t} FOR ALL TO ${ROLE} USING (tenant_id = ${STRICT})`);
      }
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tid]);
      await c.query(`SET LOCAL ROLE ${ROLE}`);
      //  작은 표에선 판정 기록 하위 쿼리가 행마다 표를 통째로 훑는 쪽(seqscan)이 싸다고 나와 처리 상한을 거짓으로 넘는다 —
      //   인덱스 경로를 쓸 수 있으면 쓰게 해 이 시험이 보는 것(추정이 무너져 생기는 다시 돌기)만 남긴다(P3 와 같은 이유).
      await c.query("SET LOCAL enable_seqscan = off");
      return await fn(c);
    } finally { await c.query("ROLLBACK"); }
  } finally { c.release(); }
};
const explain = async (c, sql, values) => (await c.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, values)).rows[0]["QUERY PLAN"];
const nodes = (plan) => {
  const out = [];
  const walk = (n) => { if (Array.isArray(n)) return n.forEach(walk); if (n && typeof n === "object") { if (n["Node Type"]) out.push(n); if (n.Plans) walk(n.Plans); if (n.Plan) walk(n.Plan); } };
  walk(plan);
  return out;
};
const hasX = (n) => nodes(n).some((m) => m["Relation Name"] === "source" && m.Alias === "x");
const work = (n) => (Number(n["Actual Rows"] ?? 0) + Number(n["Rows Removed by Filter"] ?? 0) + Number(n["Rows Removed by Join Filter"] ?? 0)
  + Number(n["Rows Removed by Index Recheck"] ?? 0)) * Number(n["Actual Loops"] ?? 1);
const label = (n) => `${n["Node Type"]}${n["Relation Name"] ? `(${n["Relation Name"]}${n.Alias && n.Alias !== n["Relation Name"] ? " " + n.Alias : ""})` : ""}`;
//  처리 상한 — 노드 하나가 source 전체 행 수의 K 배를 넘게 처리하면 무언가를 행마다·스레드마다 다시 돌고 있다는 뜻이다.
//  정상 계획에서 가장 많이 처리하는 노드는 source 를 한 번 훑는 스캔(= 전체 행)이다. 스레드마다 다시 집계하면 스레드 수 × 자료 수로 커진다.
const K = 3;
const [{ total }] = await q(`SELECT count(*)::int AS total FROM source`);
const checkWork = (name, plan) => {
  const worst = nodes(plan).map((n) => ({ n, w: work(n) })).sort((a, b) => b.w - a.w)[0];
  assert.ok(worst.w <= K * total,
    `${name} — 노드 하나가 ${Math.round(worst.w)}행을 처리했다(상한 ${K}×source ${total}행): ${label(worst.n)} loops=${worst.n["Actual Loops"]}. `
    + `후보 추정이 무너져 Nested Loop 안쪽이 행마다·스레드마다 다시 도는지 보라(배타 배정 술어가 레인마다 곱해지지 않는지 — distillerExclusiveSql)`);
};

// ── L2 ──
await asApp(async (c) => {
  for (const [name, qy] of [["인박스", buildInboxQuery(lane(true), ALL(true), 200, null)], ["잔량", buildBacklogQuery(lane(true), ALL(true), true)]]) {
    const plan = await explain(c, qy.sql, qy.values);
    const xs = nodes(plan).filter((n) => n["Relation Name"] === "source" && n.Alias === "x");
    assert.ok(xs.length > 0, `L2 ${name} — 계획에 사전필터의 source x 스캔이 없다(별칭이 바뀌었나?)`);
    const aggs = nodes(plan).filter((n) => n["Node Type"] === "Aggregate" && hasX(n));
    assert.ok(aggs.length > 0, `L2 ${name} — 사전필터 집계 노드를 못 찾았다`);
    for (const a of aggs) {
      assert.ok(Number(a["Actual Loops"] ?? 1) <= 1,
        `L2 ${name} — 사전필터 집계가 ${a["Actual Loops"]}번 돌았다(스레드마다 다시 집계). 후보 추정이 1행으로 무너져 스레드 목록과의 조인이 Nested Loop 가 됐는지 보라`);
    }
    checkWork(`L2 ${name}`, plan);
  }
});
ok("L2 계획 — RLS 앱 역할에서 상위 16레인 + 사전필터 레인의 사전필터 집계가 한 번만 돌고, 어느 노드도 source 행 수의 3배를 넘게 처리하지 않는다");

// ── L3 ──
{
  //  방치 판정 — 대상 레인 없이 상위 레인들만 켜져 있을 때(이 시험 자료는 그 레인들이 담당하지 않는 만큼 방치다).
  const enabled = HIGHER.filter((h) => h.enabled);
  const p = new Params();
  const where = strandedWhereSql(enabled, p, null);
  p.add(SYS);
  const mine = `SELECT s.id FROM source s WHERE ${where} AND s.external_system = $${p.values.length}`;
  const got = (await q(mine, p.values)).map((r) => Number(r.id)).sort((a, b) => a - b);
  assert.deepEqual(got, wantStranded, "L3 방치 판정 — 켜진 레인 담당분·판정분이 빠지고, 부재·꺼진 레인·수정분은 남아야 한다");
  await asApp(async (c) => {
    const pc = new Params();
    const countSql = `SELECT count(*)::int AS n FROM source s WHERE ${strandedWhereSql(enabled, pc, null)}`;
    checkWork("L3 방치 집계", await explain(c, countSql, pc.values));
    const b = buildStrandedQuery(enabled, null, 500);
    checkWork("L3 방치 배치", await explain(c, b.sql, b.values));
  });
}
ok("L3 방치 — 상위 16레인이 켜져 있을 때 방치 판정이 사양 집합과 같고, 집계·배치 계획이 처리 상한 안이다");

// ── 정리 ──
await cleanup();
console.log(`\nlane-stack-plan.pg-test: ${pass} passed`);
await itemsPool.end().catch(() => {});
process.exit(0);
