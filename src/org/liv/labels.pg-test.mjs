// 저장된 리브 세션의 옛 이름이 서버가 뜰 때 지금 이름으로 바뀌는지 실제 Postgres 로 본다 (#6915).
//    npm run build && ITEMS_DATABASE_URL=<버려도 되는 DB, 슈퍼유저> node src/org/liv/labels.pg-test.mjs
//   M1 서버가 붙인 옛 이름 둘이 세션과 세션 창에서 모두 바뀐다   M2 사람이 지은 이름과 세션이 아닌 창은 그대로다   M3 다시 떠도 같다
import assert from "node:assert/strict";
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_liv_labels_6915";
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const url = new URL(BASE); url.pathname = "/" + DB; process.env.ITEMS_DATABASE_URL = url.toString();
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "EMBEDDINGS_PROVIDER"]) delete process.env[k];

const D = new URL("../../../dist", import.meta.url).href;
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
const { itemsPool } = await import(`${D}/db/client.js`);
const db = new pg.Client({ connectionString: process.env.ITEMS_DATABASE_URL });
try {
  await initAllSchemas({ quiet: true });
  await db.connect();
  const names = ["리브 — 처음 설정 점검", "리브 — 대화", "리브 — 내가 지은 이름", "리브 — 대화 정리"];
  const want = ["리브의 처음 설정 점검", "리브와 대화", "리브 — 내가 지은 이름", "리브 — 대화 정리"];
  for (const [i, name] of names.entries()) {
    await db.query("INSERT INTO org_session_state(id, owner, label, harness) VALUES ($1,'u1',$2,'claude')", [`box-u1-${i}`, name]);
    await db.query("INSERT INTO org_app_instance(id, app_id, owner_member, subject_kind, subject_ref, title) VALUES ($1,'ai-session','u1','session',$2,$3)", [`i${i}`, `box-u1-${i}`, name]);
  }
  await db.query("INSERT INTO org_app_instance(id, app_id, owner_member, title) VALUES ('page','notes','u1',$1)", [names[1]]);
  for (const round of [1, 2]) {
    await initAllSchemas({ quiet: true });
    assert.deepEqual((await db.query("SELECT label FROM org_session_state ORDER BY id")).rows.map((r) => r.label), want, `세션 ${round}`);
    assert.deepEqual((await db.query("SELECT title FROM org_app_instance WHERE subject_kind='session' ORDER BY id")).rows.map((r) => r.title), want, `세션 창 ${round}`);
    assert.equal((await db.query("SELECT title FROM org_app_instance WHERE id='page'")).rows[0].title, names[1], `다른 창 ${round}`);
  }
  console.log("ok  M1 M2 M3");
} finally {
  await db.end().catch(() => {}); await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.end();
}
