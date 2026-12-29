// #6759 — 기본 앱 등록부를 진짜 Postgres 로: 앱이 부팅 때 만든 표에 워크스페이스 칸이 붙는지, 켜고 끄는 것을 바로 따르는지.
//  실행: ITEMS_DATABASE_URL=<버려도 되는 DB> node src/apps/builtin-servers.pg-test.mjs (빌드 뒤)
import assert from "node:assert/strict";
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL 이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_builtin_servers_6759";
const D = new URL("../../dist", import.meta.url).href;
const su = new pg.Client({ connectionString: BASE });
await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const url = new URL(BASE); url.pathname = `/${DB}`;
process.env.ITEMS_DATABASE_URL = url.toString();

let pool;
try {
  const { itemsPool } = await import(`${D}/db/client.js`);
  pool = itemsPool;
  await itemsPool.query("CREATE EXTENSION IF NOT EXISTS vector");
  const { appIsOn, askApp, emitToApps, setBuiltinServersForTest } = await import(`${D}/apps/builtin-servers.js`);
  const ran = [];
  setBuiltinServersForTest([{ id: "notes", server: {
    boot: {
      schema: async () => { ran.push("schema"); await itemsPool.query("CREATE TABLE IF NOT EXISTS notes_item(id text PRIMARY KEY, body text)"); },
      migrate: async () => {
        const c = await itemsPool.query("SELECT 1 FROM information_schema.columns WHERE table_name='notes_item' AND column_name='tenant_id'");
        ran.push(`migrate:${c.rowCount}`);
      },
    },
    events: { made: async () => "들었다" }, functions: { count: async () => 7 },
  } }]);

  const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
  await initAllSchemas({ quiet: true });
  assert.deepEqual(ran, ["schema", "migrate:1"], "표를 먼저 만들고, 옮기기는 워크스페이스 칸이 붙은 뒤에 돈다");
  await initAllSchemas({ quiet: true });
  assert.equal(ran.length, 4, "다시 떠도 같다");
  console.log("ok  앱의 표에 워크스페이스 칸이 붙고, 옮기기는 그 뒤에 돈다");

  assert.equal(await appIsOn("notes"), true, "설치 기록이 없으면 켜진 것");
  await itemsPool.query(`INSERT INTO org_app(id, title, version, enabled, source) VALUES('notes','메모','1.0.0',true,'{"kind":"builtin"}')`);
  assert.equal(await appIsOn("notes"), false, "등록 중에는 실행하지 않는다");
  await itemsPool.query("UPDATE org_app SET status='failed' WHERE id='notes'");
  assert.equal(await appIsOn("notes"), false, "설치 실패 후에는 실행하지 않는다");
  await itemsPool.query("UPDATE org_app SET status='active' WHERE id='notes'");
  assert.equal(await appIsOn("notes"), true);
  await itemsPool.query("UPDATE org_app SET enabled=false WHERE id='notes'");
  assert.deepEqual([await askApp("count", null), await emitToApps("made", null)], [null, []]);
  await itemsPool.query("UPDATE org_app SET enabled=true WHERE id='notes'");
  assert.deepEqual([await askApp("count", null), await emitToApps("made", null)], [7, ["들었다"]]);
  console.log("ok  켜고 끄면 다시 띄우지 않아도 바로 따른다");
  await itemsPool.query(`UPDATE org_app SET enabled=false, source='{"kind":"inline"}' WHERE id='notes'`);
  assert.equal(await appIsOn("notes"), true, "워크스페이스가 같은 id 로 직접 만든 앱을 끈 것이다 — 기본 앱은 켜져 있다");
  console.log("ok  같은 id 의 다른 앱은 기본 앱의 스위치가 아니다");
} catch (e) { console.error("FAIL", e); process.exitCode = 1; }
finally {
  await pool?.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await su.end();
}
process.exit(process.exitCode ?? 0);
