// 쓰고 있는 pg 연결이 예고 없이 끊겨도 그 일만 실패하고 프로세스는 산다 — 실 Postgres 필요.
//  실행: npm run build && ITEMS_DATABASE_URL=postgres://... node src/db/connection-loss.pg-test.mjs
//
//  pg 는 연결이 끊기면 돌던 문장을 거절하면서 클라이언트에 'error' 도 낸다. 받을 곳이 없으면 Node 가 그걸 throw 로 바꾸고
//  게이트웨이는 uncaughtException 으로 재기동한다. 유휴 연결은 pg-pool 이 받지만 빌려 간 동안에는 그 리스너가 없다.
//  모든 연결은 이 파일의 TCP 중계를 거친다 — 정해 둔 글이 든 문장이 지나가면 서버의 안내 없이 양쪽 소켓을 닫는다.
//
//  사양 엣지표(행마다 «그 일만 실패 · 프로세스를 죽일 오류 없음 · 다음번엔 됨»):
//   L1 외부 DB 소스 조회 — 문장이 도는 중
//   L2 외부 DB 소스 — 빌린 채 문장과 문장 사이. 그 연결은 풀로 돌아가지 않는다
//   L3 외부 DB 소스 스키마 읽기 — 표 목록 · 칸 목록
//   L4 앱 SQL
//   L5 앱 표 DDL 연결 · 워크스페이스 격리 검증 연결(한 번 쓰고 닫는 pg.Client)
//   L6 끊긴 까닭이 소스 이름과 함께 로그에 남는다
//   L7 빌렸다 돌려주기를 되풀이해도 연결에 리스너가 쌓이지 않는다
//   L8 격리 검증의 마지막 조회(거절돼야 통과)에서 끊기면 통과로 보지 않는다
import crypto from "node:crypto";
import net from "node:net";

const REAL = process.env.ITEMS_DATABASE_URL;
if (!REAL) { console.error("ITEMS_DATABASE_URL 이 필요하다"); process.exit(1); }
const real = new URL(REAL);

// ── 중계 ────────────────────────────────────────────────────────────────────
let cutOn = null, cuts = 0;
const live = new Set();
const relay = net.createServer((down) => {
  const up = net.connect(Number(real.port || 5432), real.hostname);
  const close = () => { live.delete(close); down.destroy(); up.destroy(); };
  live.add(close);
  down.on("data", (b) => { if (cutOn && b.includes(cutOn)) { cuts++; close(); } else up.write(b); });
  up.on("data", (b) => down.write(b));
  for (const s of [down, up]) { s.on("error", close); s.on("close", close); }
});
await new Promise((r) => relay.listen(0, "127.0.0.1", r));
const via = new URL(REAL);
via.hostname = "127.0.0.1";
via.port = String(relay.address().port);

const SRC = "pgt_conn_loss", PW_ENV = "PGT_CONN_LOSS_PW", ACTOR = "pgt-conn-loss", ISO = "pgt_conn_loss_iso";
process.env.ITEMS_DATABASE_URL = via.toString();
process.env[PW_ENV] = decodeURIComponent(real.password);
const ddl = new URL(via);
ddl.searchParams.set("application_name", "pgt-conn-loss-ddl");   // 본체 풀과 다른 주소여야 전용 연결을 연다
process.env.LIVELY_APP_DDL_DATABASE_URL = ddl.toString();

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${D}/db/client.js`);
const { logger } = await import(`${D}/log.js`);
const { refreshSources } = await import(`${D}/db/sources.js`);
const { getPool, invalidatePool } = await import(`${D}/db/pool.js`);
const { runPgReadQuery } = await import(`${D}/db/query-exec.js`);
const { listTableNames, listColumnsMeta } = await import(`${D}/db/catalog.js`);
const { runAppSql, closeAppSqlPool } = await import(`${D}/apps/app-sql-exec.js`);
const { withOwnerConn } = await import(`${D}/apps/store-schema.js`);
const { verifyAppIsolation } = await import(`${D}/org/tenancy/activate.js`);
const store = await import(`${D}/org/store.js`);

const logs = [];
logger.warn = (...a) => { logs.push(a); };

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errOf = (p) => p.then(() => null, (e) => e);
const fatal = [];
process.on("uncaughtException", (e) => { fatal.push(e.message); });

/** op 이 보내는 문장에 mark 가 들어 있으면 그 순간 끊는다. 다음번의 기대가 성공이 아니면 again 으로 준다. */
async function lose(name, mark, op, again = (e) => e === null) {
  fatal.length = 0; cuts = 0; cutOn = mark;
  const err = await errOf(op());
  cutOn = null;
  await sleep(50);
  chk(`${name} — 끊긴 그 일은 오류로 끝난다`, cuts === 1 && err !== null, `끊은 횟수 ${cuts} · ${err ? err.message : "오류 없이 끝났다"}`);
  chk(`${name} — 프로세스를 죽일 오류가 없다`, fatal.length === 0, fatal.join(" / "));
  const next = await errOf(op());
  chk(`${name} — 다음번에는 된다`, again(next), next?.message);
}

const rc0 = await store.getRuntimeConfig();
try {
  await store.updateRuntimeConfig({
    allowed_db_hosts: [...rc0.allowed_db_hosts, "127.0.0.1"], allowed_db_secret_refs: [...rc0.allowed_db_secret_refs, PW_ENV],
  }, ACTOR, "test");
  const bare = new URL(via);
  bare.password = "";
  await store.upsertDbSource({ name: SRC, driver: "postgres", url: bare.toString(), auth_ref: PW_ENV, enabled: true }, ACTOR, "test");
  await refreshSources(true);
  const pool = await getPool(SRC);

  await lose("L1 외부 DB 조회", "L1-mark", () => runPgReadQuery(pool, { rls: null, timeoutMs: 5000, maxRows: 10 }, "u", "SELECT 1 AS x /* L1-mark */", null));

  {
    fatal.length = 0;
    const c = await pool.connect();
    await c.query("SELECT 1");
    for (const close of [...live]) close();
    await sleep(50);
    const err = await errOf(c.query("SELECT 1"));
    c.release();
    chk("L2 빌린 채 쉬는 연결 — 프로세스를 죽일 오류가 없고 다음 문장은 거절된다", fatal.length === 0 && err !== null, `${fatal.join(" / ")} · ${err ? err.message : "오류 없이 끝났다"}`);
    chk("L2 그 연결은 풀로 돌아가지 않는다", pool.totalCount === 0, `풀 연결 ${pool.totalCount}`);
    chk("L2 다음 조회는 새 연결로 된다", (await pool.query("SELECT 2 AS two")).rows[0].two === 2);
  }

  await lose("L3 표 목록", "information_schema.tables", () => listTableNames(SRC));
  await lose("L3 칸 목록", "information_schema.columns", () => listColumnsMeta(SRC, "knowledge"));

  const role = (await itemsPool.query("SELECT current_user AS u")).rows[0].u;
  const plan = { sql: "SELECT 1 AS x /* L4-mark */", kind: "select", tables: [], writes: false, locks: false, returning: false };
  await lose("L4 앱 SQL", "L4-mark", () => runAppSql({ plan, params: [], role, appId: "pgt", schema: "app", physicalPrefix: "pgt__" }));

  await lose("L5 앱 표 DDL 연결", "L5-mark", () => withOwnerConn((db) => db.query("SELECT 1 /* L5-mark */")));
  // 시험 DB 의 역할은 슈퍼유저라 연결이 멀쩡하면 «슈퍼유저» 로 거절된다 — 연결이 다시 된다는 뜻이다.
  await lose("L5 격리 검증 연결", "rolbypassrls", () => verifyAppIsolation(ddl.toString()), (e) => /슈퍼유저/.test(e?.message ?? ""));

  const said = logs.find(([o, m]) => o?.source === SRC && /사용 중 연결 오류/.test(m ?? ""));
  chk("L6 끊긴 까닭이 소스 이름과 함께 로그에 남는다", said?.[0]?.err instanceof Error, JSON.stringify(logs.map(([, m]) => m)));

  const heard = [];
  for (let i = 0; i < 3; i++) { const c = await pool.connect(); heard.push(c.listenerCount("error")); c.release(); }
  chk("L7 빌릴 때마다 리스너는 하나다", heard.join() === "1,1,1", heard.join());

  // 행 격리가 살아 있는 작은 org_profile — 앱 역할로 붙으면 검증 셋을 모두 지난다.
  const isoPw = crypto.randomBytes(12).toString("hex");
  await itemsPool.query(`CREATE SCHEMA ${ISO}`);
  await itemsPool.query(`CREATE TABLE ${ISO}.org_profile AS SELECT gen_random_uuid() AS tenant_id`);
  await itemsPool.query(`ALTER TABLE ${ISO}.org_profile ENABLE ROW LEVEL SECURITY`);
  await itemsPool.query(`CREATE POLICY own ON ${ISO}.org_profile USING (tenant_id = current_setting('app.tenant_id')::uuid)`);
  await itemsPool.query(`CREATE ROLE ${ISO} LOGIN PASSWORD '${isoPw}'`);
  await itemsPool.query(`GRANT USAGE ON SCHEMA ${ISO} TO ${ISO}`);
  await itemsPool.query(`GRANT SELECT ON ${ISO}.org_profile TO ${ISO}`);
  const iso = new URL(via);
  iso.username = ISO; iso.password = isoPw;
  iso.searchParams.set("options", `-c search_path=${ISO}`);
  await lose("L8 격리 검증의 마지막 조회", "count(*) FROM org_profile", () => verifyAppIsolation(iso.toString()));
} catch (e) {
  chk("예상 못 한 예외", false, e?.stack ?? String(e));
} finally {
  invalidatePool(SRC);
  await store.removeDbSource(SRC, ACTOR, "test").catch(() => {});
  await store.updateRuntimeConfig({ allowed_db_hosts: [...rc0.allowed_db_hosts], allowed_db_secret_refs: [...rc0.allowed_db_secret_refs] }, ACTOR, "test").catch(() => {});
  await itemsPool.query(`DELETE FROM org_content_audit WHERE actor=$1`, [ACTOR]).catch(() => {});
  await itemsPool.query(`DROP SCHEMA IF EXISTS ${ISO} CASCADE`).catch(() => {});
  await itemsPool.query(`DROP ROLE IF EXISTS ${ISO}`).catch(() => {});
  await closeAppSqlPool();
  await itemsPool.end().catch(() => {});
  relay.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
