// 토큰 · 로그인 세션의 «마지막 사용 시각»은 요청마다가 아니라 1분에 한 번만 적는다(#6820). 실제 Postgres 필요:
//    npm run build && ITEMS_DATABASE_URL=<버려도 되는 DB> node src/auth/last-used.pg-test.mjs
//  몇 번 적었는지는 트리거로 센다 — 코드가 아니라 DB 에 닿은 갱신의 수다.
import assert from "node:assert/strict";
import { mock } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다"); process.exit(1); }
const DIST = new URL("../../dist", import.meta.url).href;
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { mintToken, verifyDbToken } = await import(`${DIST}/org/store/tokens.js`);
const { createSession, userFromSession } = await import(`${DIST}/auth/sessions.js`);
const ID = "__last_used_pg_test__", T = "pgt_last_used";

const clean = async () => {
  for (const t of ["auth_token", "web_session"]) await itemsPool.query(`DROP TRIGGER IF EXISTS ${T} ON ${t}`);
  await itemsPool.query(`DROP FUNCTION IF EXISTS ${T}()`);
  await itemsPool.query(`DROP TABLE IF EXISTS ${T}, ${T}_broken`);
  await itemsPool.query(`DELETE FROM web_session WHERE member_id=$1`, [ID]);
  await itemsPool.query(`DELETE FROM auth_token WHERE member_id=$1`, [ID]);
  await itemsPool.query(`DELETE FROM org_content_audit WHERE actor=$1`, [ID]);
  await itemsPool.query(`DELETE FROM org_member WHERE id=$1`, [ID]);
};
/** 이 표에 지금까지 적힌 횟수. 기다리지 않는 기록이라 want 에 닿은 뒤에도 잠깐 더 보고, 넘치면 넘친 수를 준다. */
const writes = async (table, want) => {
  const n = async () => (await itemsPool.query(`SELECT count(*)::int AS n FROM ${T} WHERE t=$1`, [table])).rows[0].n;
  for (let i = 0; i < 100 && (await n()) < want; i++) await sleep(20);
  await sleep(150);
  return n();
};

let failed = 0;
const check = async (name, run) => { try { await run(); console.log(`ok  ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); } };

await clean();
try {
  await itemsPool.query(`INSERT INTO org_member(id, kind, display_name, email, state, scopes) VALUES($1,'human','마지막 사용 시각 시험',$2,'active','["items"]'::jsonb)`, [ID, `${ID}@example.invalid`]);
  await itemsPool.query(`CREATE TABLE ${T}(t text)`);
  await itemsPool.query(`CREATE TABLE ${T}_broken(id int)`);
  await itemsPool.query(`CREATE FUNCTION ${T}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
    IF EXISTS (SELECT 1 FROM ${T}_broken) THEN RAISE EXCEPTION '시험이 막은 갱신'; END IF;
    INSERT INTO ${T}(t) VALUES (TG_TABLE_NAME); RETURN NULL; END $f$`);
  for (const t of ["auth_token", "web_session"]) await itemsPool.query(`CREATE TRIGGER ${T} AFTER UPDATE OF last_used_at ON ${t} FOR EACH ROW WHEN (NEW.member_id = '${ID}') EXECUTE FUNCTION ${T}()`);
  mock.timers.enable({ apis: ["Date"], now: Date.now() });

  const mint = async () => (await mintToken({ userId: ID, scopes: ["items"], label: "시험", memberId: ID }, ID, "pgtest")).token;
  const doors = {
    auth_token: { open: mint, use: async (t) => (await verifyDbToken(t))?.userId },
    web_session: { open: async () => (await createSession(ID)).sessionId, use: async (s) => (await userFromSession(s))?.userId },
  };
  for (const [table, { open, use }] of Object.entries(doors)) {
    const key = await open(), before = await writes(table, 0);
    await check(`${table}: 한꺼번에 온 요청 여덟 개는 모두 통과하고 한 번만 적힌다`, async () => {
      assert.deepEqual(await Promise.all(Array.from({ length: 8 }, () => use(key))), Array(8).fill(ID));
      assert.equal(await writes(table, before + 1), before + 1);
    });
    await check(`${table}: 1분 안의 다음 요청은 적지 않고, 1분이 지나면 다시 적는다`, async () => {
      mock.timers.tick(59_000); await use(key);
      assert.equal(await writes(table, before + 1), before + 1);
      mock.timers.tick(2_000); await use(key);
      assert.equal(await writes(table, before + 2), before + 2);
    });
    await check(`${table}: 다른 것은 따로 센다`, async () => {
      assert.equal(await use(await open()), ID);
      assert.equal(await writes(table, before + 3), before + 3);
    });
    await check(`${table}: 기록이 실패해도 통과하고, 다음 요청이 다시 적는다`, async () => {
      mock.timers.tick(61_000);
      await itemsPool.query(`INSERT INTO ${T}_broken VALUES (1)`);
      assert.equal(await use(key), ID);
      await sleep(200);
      await itemsPool.query(`DELETE FROM ${T}_broken`);
      assert.equal(await use(key), ID);
      assert.equal(await writes(table, before + 4), before + 4);
    });
  }
} finally {
  mock.timers.reset();
  await clean();
  await itemsPool.end();
}
console.log(failed ? `실패 ${failed}건` : "모두 통과"); process.exit(failed ? 1 : 0);
