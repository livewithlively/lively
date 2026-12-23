// db_query 의 PG 실행 — 행을 흘려 받아도 필드의 출처(tableID·columnID)가 남는지, 오류가 호출자에게 닿는지, 잘린 조회의
//  연결이 풀로 돌아가지 않는지 실 Postgres 로 본다. 출처가 사라지면 개인정보 마스킹이 대상 컬럼을 못 찾고, 오류가 안 닿으면
//  그 조회는 영영 끝나지 않고, 잘린 연결이 돌아가면 남은 행이 계속 메모리에 쌓인다. 목으로는 볼 수 없다.
// 실행: ITEMS_DATABASE_URL=… node src/db/query-exec.pg-test.mjs (dist 필요)
import assert from "node:assert/strict";
import net from "node:net";
import pg from "pg";
const { runPgReadQuery } = await import("../../dist/db/query-exec.js");

const WIDE = "SELECT g AS id, repeat('x', 1000) AS body FROM generate_series(1, 200000) g -- 끝 주석";
const cfg = { rls: null, timeoutMs: 5000, maxRows: 1000 };

// query_timeout 유무 둘 다 — pg 는 이 값이 있으면 조회의 오류 통로를 바꾼다(items 풀은 있고 등록 소스 풀은 없다).
for (const query_timeout of [undefined, 10_000]) {
  const pool = new pg.Pool({ connectionString: process.env.ITEMS_DATABASE_URL, max: 1, query_timeout });
  const run = (sql, scope = null) => runPgReadQuery(pool, cfg, "u", sql, scope);
  const backend = async () => (await pool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  try {
    await pool.query("DROP TABLE IF EXISTS cap_t, cap_scope");
    await pool.query("CREATE TABLE cap_t(id int, ssn text)");
    await pool.query("CREATE TABLE cap_scope(pid int)");
    await pool.query("INSERT INTO cap_t VALUES (1, 'a'), (2, 'b')");
    const oid = (await pool.query("SELECT 'cap_t'::regclass::oid::int AS o")).rows[0].o;
    const role = (await pool.query("SELECT current_user AS u")).rows[0].u;
    const scope = {
      role,
      plant: async (c) => { await c.query("INSERT INTO cap_scope VALUES (pg_backend_pid())"); },
      clear: async (db, pid) => { await db.query("DELETE FROM cap_scope WHERE pid = $1", [pid]); },
    };
    const planted = async () => (await pool.query("SELECT count(*)::int AS n FROM cap_scope")).rows[0].n;

    const small = await run("WITH q AS (SELECT ssn AS a FROM cap_t) SELECT a, 1 AS n FROM q;", scope);
    assert.deepEqual([small.rowCount, small.truncated], [2, false]);
    assert.deepEqual(small.fields.map((f) => [f.name, f.tableID, f.columnID]), [["a", oid, 2], ["n", 0, 0]]);
    assert.equal(await planted(), 0);

    const pid = await backend();
    const used = () => process.memoryUsage().arrayBuffers + process.memoryUsage().heapUsed;
    const before = used();
    const wide = await run(WIDE, scope);
    assert.deepEqual([wide.rowCount, wide.truncated, wide.rows[999][0]], [1000, true, 1000]);
    assert.notEqual(await backend(), pid, "잘린 조회의 연결이 풀로 돌아왔다");
    assert.ok(used() - before < 60e6, "상한 뒤의 행까지 메모리에 올렸다");
    assert.equal(await planted(), 0, "버린 연결의 스코프가 남았다");

    const empty = await run("SELECT id FROM cap_t WHERE false");
    assert.deepEqual([empty.rowCount, empty.columns], [0, ["id"]]);

    await assert.rejects(run("SELECT nope FROM cap_t", scope), /nope/);
    assert.equal(await planted(), 0);
    assert.equal((await run("SELECT 1 AS ok")).rows[0][0], 1); // 오류 뒤에도 연결 하나뿐인 풀이 계속 돈다
  } finally {
    await pool.query("DROP TABLE IF EXISTS cap_t, cap_scope");
    await pool.end();
  }
}

// 응답이 끊긴 연결(소켓은 열려 있는데 답이 안 온다) — 응답 상한을 한 번만 기다리고 돌려준다. 그 연결에 ROLLBACK · 스코프 지우기를 더 보내면
//  앞 문장 뒤에 줄만 서서 문장마다 상한을 다시 기다린다. 중계가 전달을 멈춰 그 상태를 만든다.
{
  const real = new URL(process.env.ITEMS_DATABASE_URL);
  let frozen = false;
  const sockets = new Set();
  const relay = net.createServer((down) => {
    const up = net.connect(Number(real.port || 5432), real.hostname);
    for (const [from, to] of [[down, up], [up, down]]) {
      sockets.add(from);
      from.on("data", (b) => { if (!frozen) to.write(b); });
      from.on("error", () => {});
      from.on("close", () => to.destroy());
    }
  });
  await new Promise((r) => relay.listen(0, "127.0.0.1", r));
  const through = new URL(real);
  through.hostname = "127.0.0.1";
  through.port = String(relay.address().port);
  const query_timeout = 1000;
  const pool = new pg.Pool({ connectionString: through.toString(), max: 1, query_timeout });
  const role = (await pool.query("SELECT current_user AS u")).rows[0].u;
  const scope = { role, plant: async () => { setTimeout(() => { frozen = true; }, 200); }, clear: async (db, pid) => { await db.query("SELECT $1::int", [pid]).catch(() => {}); } };
  const started = performance.now();
  await assert.rejects(runPgReadQuery(pool, cfg, "u", "SELECT pg_sleep(3)", scope), /Query read timeout/);
  const took = performance.now() - started;
  assert.ok(took < query_timeout * 1.8, `응답 상한 ${query_timeout}ms 인데 ${Math.round(took)}ms 만에 돌아왔다`);
  assert.equal(pool.totalCount, 0, "응답이 끊긴 연결이 풀에 남았다");
  frozen = false;
  assert.equal((await runPgReadQuery(pool, cfg, "u", "SELECT 1 AS ok", null)).rows[0][0], 1);
  await pool.end();
  for (const s of sockets) s.destroy();
  relay.close();
}
console.log("ok  query-exec pg");
