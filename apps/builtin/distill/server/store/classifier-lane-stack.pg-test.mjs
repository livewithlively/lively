// 카테고리 붙이기 레인을 많이 쌓았을 때 맨 뒤 레인의 인박스·잔량과 사각지대 — 실제 Postgres 필요(기본 유닛 체인 밖).
//    npm run build && ITEMS_DATABASE_URL=... node apps/builtin/distill/server/store/classifier-lane-stack.pg-test.mjs
//
//  왜 이 시험인가: 레인의 배타 배정은 앞선 레인들의 스코프를 부정해 붙인다. 레인마다 NOT (스코프) 를 이어 붙이면 플래너가
//   부정 절마다 추정을 곱해, 기본 선택도로 재는 축(최소 길이 · 기간 — 식에 통계가 없어 1/3)을 쓰는 레인이 쌓일수록 후보를
//   1행으로 무너뜨린다. 그 추정 위에서 미분류 · 판정 기록 anti-join 이 Nested Loop 가 되어 후보마다 안쪽 표를 다시 훑는다.
//   유닛(classifier-scope.test.ts)은 SQL 모양만 보므로 계획은 실 DB 로만 보인다. 앱 역할(RLS)에서 잰다.
//   칸이 빈 지식(출처 · 종류 NULL)이 사라지던 의미 결함은 classifier-lanes.pg-test.mjs ③-d 가 본다.
//
//  사양 엣지 표(행마다 단언):
//   G1 결과 — 앞선 24레인(종류 2 · 출처 2 · 최소 길이 20)이 있을 때 맨 뒤 catch-all 레인의 잔량이 사양 수와 같다
//      (사양 = 미분류 · 이 레인이 안 봄 · 앞선 어느 레인 스코프도 참이 아님 — 칸이 빈 지식은 그 칸으로 맡는 레인 몫이 아니다),
//      인박스가 그 집합에서 나오고, 사각지대가 사양 수와 같다(맨 뒤 레인을 뺀 경우)
//   G2 추정 — 앱 역할에서 그 잔량·인박스·사각지대를 EXPLAIN ANALYZE 하면 지식 스캔의 추정 행이 실제의 1/20 아래로 무너지지 않는다
//   G3 처리량 — 어느 노드도 지식 행 수의 K 배를 넘게 처리하지 않는다(처리 = 낸 행 + 필터 · 조인 필터로 버린 행, × loops)
//
//  역할·정책은 distill/prefilter-thread-index.pg-test.mjs P3 와 같은 모양으로 트랜잭션 안에서만 만들고 ROLLBACK 한다.
//  seqscan 은 끄지 않는다 — 무너진 추정이 고르는 계획(안쪽 표를 다시 훑는 Nested Loop)이 바로 순차 스캔이라 끄면 못 본다.
//   대신 자료를 작은 표 특유의 계획(안쪽이 너무 작아 다시 훑는 쪽이 싸게 나오는 것)이 안 나올 만큼 둔다.
import assert from "node:assert/strict";
const DIST = new URL("../../../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/items/store.js`);
await (await import(`${DIST}/boot/schemas.js`)).initAllSchemas();
const { loadBuiltinServers } = await import(`${DIST}/apps/builtin-servers.js`);
await loadBuiltinServers();   // 증류 앱의 모듈은 앱이 뜬 뒤에 쓸 수 있다
const APP = `${DIST}/builtin-apps/distill/server`;
const cls = await import(`${APP}/store/classifiers.js`);

let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const q = async (sql, v = []) => (await itemsPool.query(sql, v)).rows;

const TAG = "__clsstack__";
const N = 2400;
const cleanup = async () => {
  await q(`DELETE FROM org_classifier WHERE key LIKE $1`, [TAG + "%"]);          // 판정 기록은 FK CASCADE
  await q(`DELETE FROM knowledge_category WHERE name LIKE $1`, [TAG + "%"]);
  await q(`DELETE FROM knowledge WHERE name LIKE $1`, [TAG + "%"]);
  await q(`DELETE FROM category WHERE key LIKE $1`, [TAG + "%"]);
};

try {
  await cleanup();
  //  전제: 남의 «맡은» 레인이 없다 — 있으면 맨 뒤 레인 앞에 끼어 이 시험의 레인 순서가 아니게 된다.
  const foreign = Number((await q(
    `SELECT count(*)::int AS n FROM org_classifier WHERE enabled AND target <> 'low_confidence' AND key NOT LIKE $1`, [TAG + "%"]))[0].n);
  if (foreign) throw new Error(`테스트 DB 에 남의 켜진 레인 ${foreign}개 — 이 시험은 레인이 없는 상태에서 시작해야 한다`);

  // ── 준비 ──
  //  지식 i(1..N): 출처 — i%10<3 이면 없음(직접 쓴 지식) · 나머지 sys(i%6). 종류 — i%7==6 이면 없음 · 나머지 6종 순환.
  //   짝수는 카테고리가 있다(미분류 아님). 본문은 짧다(최소 길이 레인은 아무것도 못 맡는다 — 추정만 깎는다).
  //   갱신 시각은 지금 — 인박스(최근 갱신순 상한 500)에서 같은 DB 의 남의 미분류 지식보다 앞에 오게.
  await q(`INSERT INTO knowledge(name, title, body_md, provenance, lifecycle, external_system, type, updated_at)
    SELECT '${TAG}'||i, 't'||i, '본문', CASE WHEN i%10<3 THEN 'authored' ELSE 'observed' END, 'active',
           CASE WHEN i%10<3 THEN NULL ELSE '${TAG}sys'||(i%6) END,
           (ARRAY['decision','concept','how-to','reference','research','entity',NULL])[1 + i%7],
           now() - i * interval '1 second'
      FROM generate_series(1, $1::int) i`, [N]);
  const [{ id: cat }] = await q(`INSERT INTO category(key, name, origin) VALUES('${TAG}cat', 'c', 'agent') RETURNING id`);
  await q(`INSERT INTO knowledge_category(name, category_id, state) SELECT '${TAG}'||i, $1, 'confirmed' FROM generate_series(2, $2::int, 2) i`, [cat, N]);

  const lane = (o) => cls.upsertClassifier({ enabled: true, ...o }, "test", "test");
  const ahead = [
    await lane({ key: TAG + "t-dec", priority: 900, match_types: ["decision"] }),
    await lane({ key: TAG + "t-how", priority: 899, match_types: ["how-to"] }),
    await lane({ key: TAG + "s0", priority: 898, match_systems: [TAG + "sys0"] }),
    await lane({ key: TAG + "s1", priority: 897, match_systems: [TAG + "sys1"] }),
  ];
  for (let k = 0; k < 20; k++) ahead.push(await lane({ key: `${TAG}len${k}`, priority: 800 - k, min_chars: 1000 + k }));
  const last = await lane({ key: TAG + "z", priority: 100 });
  //  맨 뒤 레인이 홀수 i 중 i%10 ∈ {1,3,5} 를 이미 봤다(판정 기록).
  await q(`INSERT INTO org_classifier_seen(classifier_id, knowledge_name)
    SELECT $1, '${TAG}'||i FROM generate_series(1, $2::int) i WHERE i%2=1 AND i%10 IN (1,3,5)`, [last.id, N]);
  await q(`ANALYZE knowledge`); await q(`ANALYZE knowledge_category`); await q(`ANALYZE org_classifier_seen`);

  // 사양 — 앞선 레인이 «맡는» 것은 스코프가 참인 것뿐이다(칸이 없으면 미결정 = 안 맡음). 최소 길이 레인은 본문이 짧아 아무것도 못 맡는다.
  const typeOf = (i) => [ "decision", "concept", "how-to", "reference", "research", "entity", null ][i % 7];
  const sysOf = (i) => (i % 10 < 3 ? null : `${TAG}sys${i % 6}`);
  const claimed = (i) => ["decision", "how-to"].includes(typeOf(i)) || [`${TAG}sys0`, `${TAG}sys1`].includes(sysOf(i));
  const want = new Set(), uncoveredMine = new Set();
  for (let i = 1; i <= N; i += 2) {                         // 홀수 = 미분류
    if (claimed(i)) continue;
    uncoveredMine.add(`${TAG}${i}`);
    if (!(i % 10 === 1 || i % 10 === 3 || i % 10 === 5)) want.add(`${TAG}${i}`);
  }
  assert.ok(want.size > 100 && uncoveredMine.size > want.size, `사양 집합이 너무 작다(${want.size} · ${uncoveredMine.size})`);

  // ── G1 ──
  {
    //  잔량·사각지대는 표 전체를 센다 — 남의 미분류 지식이 있어도 판정되게 같은 사양을 독립 SQL 로 센다(classifier-lanes 의 unmappedWhere 와 같은 방식).
    //   남의 지식은 우리 레인 축(우리 출처 · 종류 decision/how-to · 본문 1000자 이상)으로만 맡겨진다.
    const foreignOnly = `k.name NOT LIKE '${TAG}%' AND k.lifecycle='active' AND NOT EXISTS (SELECT 1 FROM knowledge_category kc WHERE kc.name=k.name)
      AND k.type IS DISTINCT FROM 'decision' AND k.type IS DISTINCT FROM 'how-to'
      AND k.external_system IS DISTINCT FROM '${TAG}sys0' AND k.external_system IS DISTINCT FROM '${TAG}sys1'
      AND char_length(COALESCE(k.body_md,'')) < 1000`;
    const [{ n: foreignN }] = await q(`SELECT count(*)::int AS n FROM knowledge k WHERE ${foreignOnly}`);
    assert.equal(await cls.classifierBacklog(last), want.size + foreignN,
      "G1 맨 뒤 레인 잔량 — 앞선 레인이 맡지 않은 미분류(칸이 빈 것 포함) 중 이 레인이 안 본 것이어야 한다");
    const inbox = await cls.classifierInbox(last, 500);
    const mine = inbox.map((x) => x.name).filter((x) => x.startsWith(TAG));
    assert.ok(mine.length > 0 && mine.every((x) => want.has(x)), `G1 맨 뒤 레인 인박스가 사양 집합 밖의 지식을 담았다: ${mine.filter((x) => !want.has(x)).slice(0, 5)}`);
    const uq = cls.uncoveredQuery(ahead);
    assert.equal(Number((await q(uq.sql, uq.params))[0].n), uncoveredMine.size + foreignN,
      "G1 사각지대(맨 뒤 레인 없이) — 앞선 레인이 맡지 않은 미분류 전부(칸이 빈 것 포함)를 센다");
  }
  ok("G1 결과 — 앞선 24레인 뒤 catch-all 레인의 잔량·인박스·사각지대가 사양과 같다(칸이 빈 지식 포함)");

  // ── 앱 역할(RLS) ──
  const ROLE = "clsstack_pg_test_app";
  const TABLES = ["knowledge", "knowledge_category", "org_classifier_seen", "category"];
  const STRICT = "current_setting('app.tenant_id')::uuid";
  const [{ tid }] = await q(`SELECT DISTINCT tenant_id::text AS tid FROM knowledge WHERE name LIKE $1`, [TAG + "%"]);
  const asApp = async (fn) => {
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
          await c.query(`CREATE POLICY clsstack_tenant_isolation ON ${t} FOR ALL TO ${ROLE} USING (tenant_id = ${STRICT})`);
        }
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tid]);
        await c.query(`SET LOCAL ROLE ${ROLE}`);
        return await fn(c);
      } finally { await c.query("ROLLBACK"); }
    } finally { c.release(); }
  };
  const nodes = (plan) => {
    const out = [];
    const walk = (n) => { if (Array.isArray(n)) return n.forEach(walk); if (n && typeof n === "object") { if (n["Node Type"]) out.push(n); if (n.Plans) walk(n.Plans); if (n.Plan) walk(n.Plan); } };
    walk(plan);
    return out;
  };
  const work = (n) => (Number(n["Actual Rows"] ?? 0) + Number(n["Rows Removed by Filter"] ?? 0) + Number(n["Rows Removed by Join Filter"] ?? 0)
    + Number(n["Rows Removed by Index Recheck"] ?? 0)) * Number(n["Actual Loops"] ?? 1);
  const label = (n) => `${n["Node Type"]}${n["Relation Name"] ? `(${n["Relation Name"]})` : ""}`;
  const K = 3;
  const [{ total }] = await q(`SELECT count(*)::int AS total FROM knowledge`);

  // ── G2 · G3 ──
  const { where, params } = await cls.inboxWhere(last);
  const inboxQ = { sql: `SELECT k.name, k.title, k.type, k.provenance FROM knowledge k WHERE ${where} ORDER BY k.updated_at DESC LIMIT $${params.length + 1}`, params: [...params, 50] };
  const backlogQ = { sql: `SELECT count(*)::int AS n FROM knowledge k WHERE ${where}`, params };
  const uq = cls.uncoveredQuery(ahead);
  await asApp(async (c) => {
    for (const [name, qy] of [["인박스", inboxQ], ["잔량", backlogQ], ["사각지대", uq]]) {
      const plan = (await c.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${qy.sql}`, qy.params)).rows[0]["QUERY PLAN"];
      const scan = nodes(plan).find((n) => n["Relation Name"] === "knowledge");
      assert.ok(scan, `G2 ${name} — 계획에 지식 스캔이 없다`);
      const est = Number(scan["Plan Rows"]), act = Number(scan["Actual Rows"]) * Number(scan["Actual Loops"] ?? 1);
      assert.ok(est * 20 >= act,
        `G2 ${name} — 지식 스캔 추정 ${est}행 · 실제 ${act}행. 앞선 레인 스코프의 부정이 레인마다 곱해져 추정이 무너졌는지 보라(inboxWhere · uncoveredQuery)`);
      const worst = nodes(plan).map((n) => ({ n, w: work(n) })).sort((a, b) => b.w - a.w)[0];
      assert.ok(worst.w <= K * total,
        `G3 ${name} — 노드 하나가 ${Math.round(worst.w)}행을 처리했다(상한 ${K}×지식 ${total}행): ${label(worst.n)} loops=${worst.n["Actual Loops"]}. `
        + `무너진 추정 위에서 미분류 · 판정 기록 anti-join 이 Nested Loop 가 되어 후보마다 안쪽 표를 다시 훑는지 보라`);
    }
  });
  ok("G2 추정 — 앱 역할에서 앞선 24레인 뒤 레인의 인박스·잔량·사각지대 추정이 실제의 1/20 아래로 무너지지 않는다");
  ok("G3 처리량 — 어느 노드도 지식 행 수의 3배를 넘게 처리하지 않는다");
} finally {
  await cleanup().catch(() => {});
}
console.log(`\nclassifier-lane-stack.pg-test: ${pass} passed`);
await itemsPool.end().catch(() => {});
process.exit(0);
