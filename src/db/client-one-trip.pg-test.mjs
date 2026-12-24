// 바인딩이 켜진 풀의 문장 하나가 왕복 한 번으로 끝나고, 네 번에 나눠 보내던 때와 같은 결과 · 격리 · 되돌리기를 준다(#6820). 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=<버려도 되는 DB> node src/db/client-one-trip.pg-test.mjs
//
//  풀은 이 파일의 TCP 중계를 거쳐 일반 역할(행 단위 보안을 넘지 못한다)로 붙는다. 왕복은 서버가 보낸 ReadyForQuery 의 수로 센다.
//  BoundQuery 가 기대는 pg 내부(prepare · handleDataRow · handleCommandComplete · utils.prepareValue)가 바뀌면 여기서 드러난다.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";
import net from "node:net";
import pg from "pg";

const REAL = process.env.ITEMS_DATABASE_URL;
if (!REAL) { console.error("ITEMS_DATABASE_URL 이 필요하다"); process.exit(1); }
const real = new URL(REAL);
const T = "pgt_one_trip", ROLE = `pgt_one_trip_${randomBytes(3).toString("hex")}`, PW = randomBytes(12).toString("hex");
const A = randomUUID(), B = randomUUID();

const admin = new pg.Client({ connectionString: REAL });
await admin.connect();
await admin.query(`DROP TABLE IF EXISTS ${T}, ${T}_open`);
await admin.query(`CREATE ROLE ${ROLE} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${PW}'`);
await admin.query(`ALTER ROLE ${ROLE} SET statement_timeout = '700ms'`);   // 풀의 문장 상한은 끄고(응답 상한을 짧게 줄 수 있다) 서버 쪽에서 건다
await admin.query(`CREATE TABLE ${T}_open(id int)`);
await admin.query(`CREATE TABLE ${T}(
  tenant_id uuid NOT NULL DEFAULT current_setting('app.tenant_id')::uuid, id int, v text, parent int, PRIMARY KEY (tenant_id, id),
  CONSTRAINT ${T}_parent FOREIGN KEY (tenant_id, parent) REFERENCES ${T}(tenant_id, id) DEFERRABLE INITIALLY DEFERRED)`);
await admin.query(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY`);
await admin.query(`CREATE POLICY own ON ${T} USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid)`);
await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${T}, ${T}_open TO ${ROLE}`);

// ── 중계: 서버가 보낸 ReadyForQuery('Z')를 센다. cutOn 이 든 문장이 지나가면 양쪽을 끊고, loseOn 이 든 문장은 전하지 않는다(답이 오지 않는 연결). ──
let ready = 0, cutOn = null, loseOn = null;
const relay = net.createServer((down) => {
  const up = net.connect(Number(real.port || 5432), real.hostname), close = () => { down.destroy(); up.destroy(); };
  let rest = Buffer.alloc(0);
  up.on("data", (b) => {
    rest = Buffer.concat([rest, b]);
    while (rest.length >= 5 && rest.length >= 1 + rest.readInt32BE(1)) {
      if (rest[0] === 0x5a) ready++;
      rest = rest.subarray(1 + rest.readInt32BE(1));
    }
    down.write(b);
  });
  down.on("data", (b) => {
    if (cutOn && b.includes(cutOn)) { cutOn = null; close(); } else if (loseOn && b.includes(loseOn)) loseOn = null; else up.write(b);
  });
  for (const s of [down, up]) { s.on("error", close); s.on("close", close); }
});
await new Promise((r) => relay.listen(0, "127.0.0.1", r));
const via = new URL(REAL);
Object.assign(via, { hostname: "127.0.0.1", port: String(relay.address().port), username: ROLE, password: PW });
process.env.ITEMS_DATABASE_URL = via.toString();
process.env.LIVELY_DB_STATEMENT_TIMEOUT_MS = "0";
process.env.LIVELY_DB_QUERY_TIMEOUT_MS = "2000";

const { itemsPool, installTenantResolver, clearTenantResolver } = await import("../../dist/db/client.js");
const who = new AsyncLocalStorage();
installTenantResolver(() => who.getStore() ?? null);
const as = (id, fn) => who.run(id, fn);
const db = (id, ...args) => as(id, () => itemsPool.query(...args));
/** 비어 있는 연결 하나로만 돌게 하고 왕복을 센다. */
const trips = async (fn) => { await db(A, "SELECT 1"); const from = ready; const out = await fn(); return [ready - from, out]; };
const within = (ms, p, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Error(`${ms}ms 안에 끝나지 않았다: ${what}`)), ms))]);
const code = (p) => p.then(() => "됨", (e) => e.code ?? e.message);
/** 같은 문장을 종전 길로 보낸다 — 주석으로 시작하면 한 묶음으로 보내지 않는다. */
const old = (id, sql, ...rest) => db(id, `/* 종전 */ ${sql}`, ...rest);

const cases = {
  "조회와 쓰기 문장 하나는 왕복 한 번이다": async () => {
    for (const args of [
      ["SELECT $1::int AS n", [7]], ["SELECT count(*) AS n FROM " + T], ["  select 1 AS n ;  "], ["WITH x AS (SELECT 1 AS n) SELECT n FROM x"],
      [`INSERT INTO ${T}(id, v) VALUES ($1, $2) RETURNING id`, [1, "a"]], [`UPDATE ${T} SET v='b' WHERE id=1`], [`DELETE FROM ${T} WHERE id=$1`, [1]],
    ]) assert.equal((await trips(() => db(A, ...args)))[0], 1, args[0]);
  },
  "여러 문장이나 다른 꼴의 문장은 종전대로 트랜잭션 블록에서 돈다": async () => {
    const [n, both] = await trips(() => db(A, "SELECT 1 AS a; SELECT current_setting('app.tenant_id') AS t"));
    assert.equal(n, 4); assert.deepEqual(both.map((r) => r.rows[0]), [{ a: 1 }, { t: A }]);
    assert.deepEqual((await db(A, "SELECT 'a;b' AS s")).rows, [{ s: "a;b" }]);
    assert.equal(await code(db(A, `LOCK TABLE ${T} IN ROW SHARE MODE`)), "됨", "트랜잭션 블록을 요구하는 문장");
    assert.deepEqual((await as(A, () => new Promise((yes, no) => { void itemsPool.query({ text: "SELECT $1::int AS n", values: [3] }).then(yes, no); }))).rows, [{ n: 3 }], "설정 객체 꼴");
  },
  "동시에 섞여 돌아도 제 워크스페이스의 값과 행만 보고, 쓴 행도 제 것이 된다": async () => {
    await Promise.all([...Array(200)].map((_, i) => db(i % 2 ? A : B, `INSERT INTO ${T}(id, v) VALUES ($1, $2)`, [1000 + i, i % 2 ? "A" : "B"])));
    const seen = await Promise.all([...Array(300)].map((_, i) => db(i % 2 ? A : B, `SELECT current_setting('app.tenant_id') AS t, count(*)::int AS n, array_agg(DISTINCT v) AS v FROM ${T} WHERE id >= 1000`)));
    seen.forEach((r, i) => assert.deepEqual(r.rows, [{ t: i % 2 ? A : B, n: 100, v: [i % 2 ? "A" : "B"] }]));
    assert.ok(itemsPool.totalCount > 1 && itemsPool.totalCount <= 20, "여러 연결에서 돌았다");
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM ${T} WHERE id >= 1000 AND (v='A') <> (tenant_id=$1)`, [A])).rows[0].n, 0);
  },
  "끝난 연결에 워크스페이스가 남지 않고, 워크스페이스 없이 읽으면 오류다": async () => {
    await Promise.all([...Array(40)].map(() => db(A, "SELECT pg_sleep(0.01)")));
    const left = await Promise.all([...Array(20)].map(() => itemsPool.query("SELECT coalesce(current_setting('app.tenant_id', true), '') AS t")));
    assert.deepEqual([...new Set(left.map((r) => r.rows[0].t))], [""]);
    assert.notEqual(await code(itemsPool.query(`SELECT * FROM ${T}`)), "됨", "행 단위 보안이 빈 값을 거절한다");
  },
  "오류는 같은 코드로 오고, 그 문장이 쓴 것은 남지 않으며, 연결은 그대로 다시 쓴다": async () => {
    await db(A, `INSERT INTO ${T}(id) VALUES (1)`);
    const had = itemsPool.totalCount;
    for (const [sql, values, want] of [
      ["SELECT nope FROM nowhere", undefined, "42P01"], ["SELECT 1 +", undefined, "42601"], [`INSERT INTO ${T}(id) VALUES ($1)`, [1], "23505"],
      [`WITH x AS (INSERT INTO ${T}(id) VALUES (77) RETURNING id) SELECT 1/(id-77) FROM x`, undefined, "22012"],
      [`INSERT INTO ${T}(tenant_id, id) VALUES ($1, 5)`, [B], "42501"], ["SELECT $1::int", ["글자"], "22P02"],
      ["SELECT pg_sleep(1.5)", undefined, "57014"],
    ]) { assert.equal(await code(db(A, sql, ...(values ? [values] : []))), want, sql); assert.equal((await db(A, "SELECT 1 AS n")).rows[0].n, 1, sql + " 다음"); }
    assert.deepEqual((await db(A, `SELECT id FROM ${T} WHERE id IN (5, 77)`)).rows, []);
    assert.equal(itemsPool.totalCount, had, "SQL 오류로 연결을 버리지 않는다");
    assert.equal(await code(db(A, "SELECT $1::int", [1, 2])), "08P01", "값의 수가 틀리면");
    assert.equal(itemsPool.totalCount, had - 1, "프로토콜 오류(08)면 그 연결만 버린다 — 종전 규칙");
  },
  "워크스페이스를 지정하지 못하면 본문도 돌지 않는다": async () => {
    assert.equal(await code(db("a\0b", `INSERT INTO ${T}_open(id) VALUES (1)`)), "22021");
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM ${T}_open`)).rows[0].n, 0);
    assert.equal((await db(A, "SELECT 1 AS n")).rows[0].n, 1);
  },
  "커밋할 때 드러나는 위반도 성공으로 답하지 않는다": async () => {
    assert.equal(await code(db(A, `INSERT INTO ${T}(id, parent) VALUES (6, 999)`)), "23503");
    assert.deepEqual((await db(A, `SELECT id FROM ${T} WHERE id = 6`)).rows, []);
  },
  "옮길 수 없는 값이면 그 조회만 실패하고 연결은 풀린다": async () => {
    const bad = { toJSON() { throw Error("옮길 수 없는 값"); } };
    for (let i = 0; i < 25; i++) assert.equal(await within(2_000, code(db(A, "SELECT $1::jsonb", [bad])), "옮길 수 없는 값"), "옮길 수 없는 값");
    assert.equal((await within(2_000, db(A, "SELECT 1 AS n"), "그다음 조회")).rows[0].n, 1);
  },
  "결과의 모양과 값의 형이 종전 길과 같다": async () => {
    await db(A, `INSERT INTO ${T}(id, v) VALUES (11, 'x'), (12, NULL)`);
    for (const args of [
      [`SELECT id, v, tenant_id FROM ${T} WHERE id IN (11, 12) ORDER BY id`], [`SELECT id FROM ${T} WHERE id < $1`, [0]],
      ["SELECT 1::bigint AS b, 1.50::numeric AS n, true AS t, NULL AS z, now()::date AS d, '2026-01-02 03:04:05+09'::timestamptz AS ts, '{\"a\":[1]}'::jsonb AS j, '\\x0102'::bytea AS y, ARRAY['a','b'] AS arr, 'x' AS u"],
      ["SELECT $1::text[] AS a, $2::jsonb AS j, $3::timestamptz AS ts, $4::text AS z, $5::bytea AS y", [["a", null], { k: "값" }, new Date(0), undefined, Buffer.from([1, 2])]],
      [`UPDATE ${T} SET v = 'y' WHERE id = 11`], [`UPDATE ${T} SET v = 'y' WHERE id = 11 RETURNING id, v`],
    ]) {
      const pick = (r) => ({ rows: r.rows, count: r.rowCount, command: r.command, fields: r.fields.map((f) => [f.name, f.dataTypeID]) });
      assert.deepEqual(pick(await db(A, ...args)), pick(await old(A, ...args)), args[0]);
    }
  },
  "오류의 스택이 부른 자리를 가리킨다": async () => {
    const e = await db(A, "SELECT nope").catch((x) => x);
    assert.match(e.stack, /client-one-trip\.pg-test/);
  },
  "조회 도중 연결이 끊기면 그 조회만 실패하고 그 연결은 버린다": async () => {
    cutOn = "끊길 문장";
    assert.notEqual(await within(5_000, code(db(A, "SELECT '끊길 문장'")), "끊긴 조회"), "됨");
    assert.equal((await within(5_000, db(A, "SELECT 1 AS n"), "끊긴 다음")).rows[0].n, 1);
  },
  "답이 오지 않는 연결이면 응답 상한에서 실패하고, 그 연결을 풀에 돌려놓지 않는다": async () => {
    await db(A, "SELECT 1");
    const had = itemsPool.totalCount;
    loseOn = "답 없는 문장";
    assert.equal(await within(5_000, code(db(A, "SELECT '답 없는 문장'")), "답 없는 조회"), "Query read timeout");
    assert.equal(itemsPool.totalCount, had - 1);
    assert.equal((await within(5_000, db(A, "SELECT 1 AS n"), "답 없는 조회 다음")).rows[0].n, 1);
  },
  "바인딩을 끄면 아무 문장도 더하지 않는다": async () => {
    clearTenantResolver();
    try {
      await itemsPool.query("SELECT 1"); const from = ready;
      assert.deepEqual((await itemsPool.query("SELECT coalesce(current_setting('app.tenant_id', true), '') AS t")).rows, [{ t: "" }]);
      assert.equal(ready - from, 1);
    } finally { installTenantResolver(() => who.getStore() ?? null); }
  },
};

process.on("uncaughtException", (e) => { console.error("FAIL 프로세스를 죽일 오류", e); process.exitCode = 1; });
let failed = 0;
try {
  for (const [name, run] of Object.entries(cases)) {
    await admin.query(`TRUNCATE ${T}`);
    try { await run(); console.log("ok  " + name); } catch (e) { failed++; console.error("FAIL " + name + "\n", e.message ?? e); }
  }
} finally {
  await within(3_000, itemsPool.end(), "풀 닫기").catch((e) => { failed++; console.error("FAIL", e.message); });
  relay.close();
  await admin.query(`DROP TABLE IF EXISTS ${T}, ${T}_open`); await admin.query(`DROP ROLE IF EXISTS ${ROLE}`); await admin.end();
}
console.log(`${Object.keys(cases).length - failed}/${Object.keys(cases).length} 통과`);
process.exit(failed ? 1 : process.exitCode ?? 0);
