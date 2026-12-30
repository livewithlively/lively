// 데이터베이스 자동 수집(#6921) — 구조 · 줄 · 정책 · 공개 대상 · 비우기. 실 Postgres 필요(같은 서버에 데이터베이스 하나를 만들었다 지운다).
//  실행: npm run build && ITEMS_DATABASE_URL=postgres://... node src/connectors/database.pg-test.mjs
//
//  엣지 표:
//   D1 조회할 수 있는 사람이 없으면 모으지 않는다                        D2 구조만 — 허용된 표마다 한 건과 요약 한 건, 줄의 값은 없다
//   D3 막은 표는 이름 · 외래키까지 어디에도 없다                         D4 가린 칸은 표시만 하고 열거값을 쓰지 않는다
//   D5 볼 수 있는 사람이 조회 대상과 같다(바꾸면 바로 따라간다 · 0명까지)   D6 달라진 것이 없으면 다시 모아도 바뀜이 0건
//   D7 줄 — 고른 표와 저장한 조회만, 상한 · 가림 · 잘렸다는 표시            D8 칸 추가 → 그 표만 바뀜
//   D9 지운 표의 자료는 비고, 이미 빈 자료는 다시 바뀌지 않는다. 다시 만들면 같은 자료가 이어진다
//   D10 접속 실패 · 보이는 표 0개 → 실패로 끝나고 아무것도 비우지 않는다      D11 저장한 조회 하나가 실패해도 나머지는 갱신 · 실패로 끝남 · 옛 결과 유지
//   D12 표를 막거나 칸을 가리면 수집을 기다리지 않고 비운다                 D13 관리자가 아니면 범용 수집기 길로 만들 수 없다 · 미리보기 없음
//   D14 막힌 표를 읽는 조회는 저장되지 않는다                            D15 공개 제한이 꺼져 있고 못 보는 사람이 있으면 모으지 않는다
//   D16 소스를 지우면 수집이 꺼지고 자료는 남는다
import pg from "pg";

const REAL = process.env.ITEMS_DATABASE_URL;
if (!REAL) { console.error("ITEMS_DATABASE_URL 이 필요하다"); process.exit(1); }
const real = new URL(REAL);
const SRC = "pgt-dbcollect", DBN = "pgt_dbcollect", PW = "PGT_DBCOLLECT_PW", P = "pgt_dbc_";
process.env[PW] = decodeURIComponent(real.password) || "x";

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool, ingestItems } = await import(`${D}/items/store.js`);
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
const { loadEnterprise } = await import(`${D}/enterprise/load.js`);
await loadEnterprise();
await initAllSchemas({ quiet: true });
const store = await import(`${D}/org/store.js`);
const { registry } = await import(`${D}/capabilities/index.js`);
const { databaseConnector } = await import(`${D}/connectors/database.js`);
const { withCollector, resetConnectorConfigCache } = await import(`${D}/connectors/config.js`);
const { invalidatePool } = await import(`${D}/db/pool.js`);
const { setVisAxes, visAxes } = await import(`${D}/v6/visibility-axes.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why)}`); } };
const errOf = async (f) => { try { await f(); return ""; } catch (e) { return String(e?.message ?? e); } };
const root = { userId: `${P}root`, email: "", scopes: ["items", "context", "memory", "db", "code", "admin", "runtime"], projects: ["*"] };
const worker = { ...root, userId: `${P}worker`, scopes: ["items", "context", "memory", "db"] };
const call = (name, input, user = root) => registry.get(name).handler(input, user, { source: "web" });

const adminPool = new pg.Client({ connectionString: REAL }); await adminPool.connect();
const srcUrl = new URL(REAL); srcUrl.pathname = `/${DBN}`;
let src = null;
const sql = (q) => src.query(q);
async function cleanup() {
  await src?.end().catch(() => {});
  invalidatePool(SRC);
  await itemsPool.query(`DELETE FROM org_cron WHERE id IN (SELECT 'collector-' || id FROM org_collector WHERE preset_key='database' AND instance_key=$1)`, [SRC]);
  await itemsPool.query(`DELETE FROM org_collector WHERE preset_key='database' AND instance_key=$1`, [SRC]);
  await itemsPool.query(`DELETE FROM source WHERE external_system='database' AND external_instance=$1`, [SRC]);
  for (const t of ["org_db_source_grant", "org_db_table_policy", "org_db_column_mask"]) await itemsPool.query(`DELETE FROM ${t} WHERE source=$1`, [SRC]);
  await itemsPool.query(`DELETE FROM org_db_source WHERE name=$1`, [SRC]);
  await itemsPool.query(`DELETE FROM member_credential WHERE member_id LIKE $1`, [`${P}%`]).catch(() => {});
  await itemsPool.query(`DELETE FROM org_member WHERE id LIKE $1`, [`${P}%`]);
  await adminPool.query(`DROP DATABASE IF EXISTS ${DBN} WITH (FORCE)`);
}

const cfgBefore = await store.getRuntimeConfig();
const axesBefore = await visAxes();
const items = async () => (await itemsPool.query(
  `SELECT id, external_id, title, body_md, fields, visibility, updated_at::text AS at, ARRAY(SELECT member_id FROM source_member WHERE source_id=source.id ORDER BY 1) AS who
     FROM source WHERE external_system='database' AND external_instance=$1 ORDER BY id`, [SRC])).rows;
const of = (rows, kind, t) => rows.find((r) => r.fields.db_item === kind && (!t || r.fields.tables?.[0] === t));
/** 수집 한 번 — run-sync 처럼 받은 것은 적재하고, 실패했으면 그 글을 돌려준다. */
async function run() {
  resetConnectorConfigCache();
  const c = (await itemsPool.query(`SELECT id, instance_key FROM org_collector WHERE preset_key='database' AND instance_key=$1`, [SRC])).rows[0];
  const got = [];
  const err = await errOf(() => withCollector({ id: Number(c.id), presetKey: "database", instanceKey: c.instance_key, outputMode: "preset" }, async () => {
    try { for await (const it of databaseConnector.backfill()) got.push(it); } finally { await ingestItems(got, { onError: (_i, e) => { throw e; } }); }
  }));
  return { err, n: got.length };
}
const changed = (a, b) => b.filter((x) => a.find((y) => y.id === x.id)?.at !== x.at).map((x) => (x.fields.db_item ? `${x.fields.db_item}:${x.fields.db_item === "summary" ? "" : x.fields.tables?.[0] ?? ""}` : "비움"));
/** 켤 때 뒤에서 시작되는 첫 수집을 막고 시험이 직접 돌린다. */
async function setCollect(extra = {}) {
  const c = (await itemsPool.query(`SELECT id FROM org_collector WHERE preset_key='database' AND instance_key=$1`, [SRC])).rows[0];
  const r = await call("org_db_source_collect_set", { source: SRC, enabled: !!c && extra.enabled === true, ...extra });
  return r;
}

await cleanup();
try {
  await adminPool.query(`CREATE DATABASE ${DBN}`);
  src = new pg.Client({ connectionString: srcUrl.toString() }); await src.connect();
  await store.updateRuntimeConfig({ allowed_db_hosts: [...cfgBefore.allowed_db_hosts, real.hostname], allowed_db_secret_refs: [...cfgBefore.allowed_db_secret_refs, PW] }, "pgt");
  await store.upsertMember({ id: `${P}alice`, display_name: "alice", role: "member" }, "pgt");
  await store.upsertMember({ id: `${P}bob`, display_name: "bob", role: "member" }, "pgt");
  for (const m of ["alice", "bob"]) await itemsPool.query(`INSERT INTO member_credential(member_id, password_hash) VALUES($1,'x') ON CONFLICT DO NOTHING`, [`${P}${m}`]);
  const noPw = new URL(srcUrl); noPw.password = "";
  await store.upsertDbSource({ name: SRC, driver: "postgres", auth_mode: "password", url: noPw.toString(), auth_ref: PW, enabled: true }, "pgt", "test");
  // 이 데이터베이스의 다른 구성원(옛 방식 db 권한)은 전부 볼 수 있으므로, 비교는 alice · bob 만 본다.
  const mine = (r) => r.who.filter((w) => w.startsWith(P));

  const denied = await call("org_db_source_collect_set", { source: SRC, enabled: true });
  const legacy = (await itemsPool.query(`SELECT count(*)::int AS n FROM org_member WHERE state='active'`)).rows[0].n > 2;
  if (legacy) console.log("--  D1 건너뜀 — 이 데이터베이스에 다른 활성 구성원이 있다");
  else chk("D1 조회할 수 있는 사람이 없으면 켜지지 않는다", denied.ok === false && denied.needs_access === true && /조회할 수 있는 사람/.test(denied.message), denied);
  await call("org_db_source_access_set", { name: SRC, members: [`${P}alice`] });

  // 수집기 행을 꺼진 채 만들어 두고 시험이 직접 돌린다(켜면 다른 프로세스가 첫 수집을 시작한다).
  await store.upsertCollector({ preset_key: "database", instance_key: SRC, label: "t", enabled: false, config: { source: SRC }, sync_interval_sec: 86400 }, "pgt");
  const empty = await run();
  chk("D10a 보이는 표가 없으면 실패로 끝난다", /보이는 표가 없습니다/.test(empty.err) && empty.n === 0, empty);

  await sql(`CREATE TYPE grade AS ENUM ('일반','특별');
    CREATE TABLE route(id int PRIMARY KEY, name text); COMMENT ON TABLE route IS '배송 노선';
    CREATE TABLE secret_pay(id int PRIMARY KEY, who text); INSERT INTO secret_pay VALUES(1,'홍길동 급여');
    CREATE TABLE customer(id int PRIMARY KEY, name text NOT NULL, email text, grade grade, hidden grade, route_id int REFERENCES route(id), pay_id int REFERENCES secret_pay(id));
    COMMENT ON COLUMN customer.name IS '회사 이름 | 상호';
    CREATE TABLE promo(id int PRIMARY KEY, title text); INSERT INTO promo VALUES(1,'초콜릿 분수');
    INSERT INTO route VALUES(1,'강남'); INSERT INTO customer SELECT i, '고객'||i, 'person'||i||'@example.com', '일반', '특별', 1, 1 FROM generate_series(1,12) i;
    CREATE VIEW top_customer AS SELECT id, name FROM customer`);
  await store.upsertTablePolicy({ source: SRC, table_name: "secret_pay", mode: "deny" }, "pgt");
  await store.upsertColumnMask({ source: SRC, table_name: "customer", column_name: "email", style: "full" }, "pgt");
  await store.upsertColumnMask({ source: SRC, table_name: "customer", column_name: "hidden", style: "null" }, "pgt");

  const first = await run(); let a = await items(); const all = () => JSON.stringify(a);
  chk("D2a 허용된 표 · 뷰마다 한 건과 요약 한 건", !first.err && a.length === 5 && !!of(a, "summary") && ["route", "customer", "promo", "top_customer"].every((t) => of(a, "table", t)), { first, t: a.map((x) => x.title) });
  chk("D2b 줄의 값은 없다", !/고객1|person1|초콜릿|강남/.test(all()), all().slice(0, 300));
  chk("D3 막은 표는 이름도 없다", !/secret_pay|pay_id →|급여/.test(all()), all().match(/.{60}secret_pay.{20}/)?.[0]);
  const cust = of(a, "table", "customer")?.body_md ?? "";
  chk("D2c 설명 · 기본키 · 관계가 적힌다", /기본키/.test(cust) && /회사 이름 \\\| 상호/.test(cust) && /- route_id → route\(id\)/.test(cust), cust);
  chk("D4 가린 칸은 표시만, 열거값은 안 가린 칸에만", /\| email .*가린 칸/.test(cust) && /\| grade .*값: 일반, 특별/.test(cust) && !/\| hidden .*값:/.test(cust), cust);
  chk("D5a 조회할 수 있는 사람에게만 보인다", a.every((r) => r.visibility === "members" && mine(r).join() === `${P}alice`), a.map(mine));

  const again = await run(); let b = await items();
  chk("D6 다시 모아도 바뀐 것이 없다", !again.err && changed(a, b).length === 0, changed(a, b));

  await call("org_db_source_access_set", { name: SRC, members: [`${P}bob`] });
  chk("D5b 조회 대상을 바꾸면 이미 모은 자료도 바로 따라간다", (await items()).every((r) => mine(r).join() === `${P}bob`), (await items()).map(mine));
  await call("org_db_source_access_set", { name: SRC, members: [] });
  chk("D5c 아무도 없으면 아무도 못 본다(열리지 않는다)", (await items()).every((r) => r.visibility === "members" && mine(r).length === 0), (await items()).map(mine));
  await call("org_db_source_access_set", { name: SRC, members: [`${P}alice`] });

  const badQ = await errOf(() => setCollect({ queries: [{ title: "급여", sql: "SELECT who FROM secret_pay" }] }));
  chk("D14 막힌 표를 읽는 조회는 저장되지 않는다", /급여/.test(badQ) && !!badQ, badQ);
  const wr = await errOf(() => setCollect({ queries: [{ title: "지우기", sql: "DELETE FROM promo" }] }));
  chk("D14b 쓰는 문장도 저장되지 않는다", !!wr, wr);
  await setCollect({ row_tables: ["customer"], row_limit: 5, queries: [{ title: "노선별 고객 수", sql: "SELECT route_id, count(*) AS n FROM customer GROUP BY route_id" }] });
  const rows = await run(); a = await items();
  const rc = of(a, "rows", "customer")?.body_md ?? "", rq = of(a, "query")?.body_md ?? "";
  chk("D7a 고른 표의 줄 — 상한까지, 최근 것부터, 잘렸다고 적는다", !rows.err && /5줄만 담았습니다/.test(rc) && /고객12/.test(rc) && /고객8/.test(rc) && !/고객7 /.test(rc), rows.err || rc);
  chk("D7b 가린 칸의 값은 없다", rc.length > 0 && !/person\d+@/.test(rc) && !/특별/.test(rc), rc);
  chk("D7c 저장한 조회의 결과 · 고르지 않은 표의 줄은 없다", /\| 1 \| 12 \|/.test(rq) && !/초콜릿/.test(all()), rq);
  const log = (await itemsPool.query(`SELECT count(*)::int AS n FROM db_access_log WHERE source=$1 AND user_id LIKE 'collector:%'`, [SRC]).catch(() => ({ rows: [{ n: -1 }] }))).rows[0].n;
  chk("D7d 접근 기록이 수집기 이름으로 남는다", log > 0, log);

  await sql(`DROP TABLE promo; ALTER TABLE route ADD COLUMN depot text; COMMENT ON COLUMN route.depot IS '출발 창고'`);
  const ch = await run(); b = await items();
  chk("D8 칸을 더한 표가 바뀐다", !ch.err && /출발 창고/.test(of(b, "table", "route").body_md) && !changed(a, b).some((x) => /customer/.test(x)), changed(a, b));
  const gone = b.find((x) => x.id === of(a, "table", "promo").id);
  chk("D9a 지운 표의 자료는 비고 이름이 남지 않는다", gone.fields.retired === true && !/promo/.test(JSON.stringify(gone)) && !/promo/.test(of(b, "summary").body_md), gone);
  await run(); a = await items();
  chk("D9b 이미 빈 자료는 다시 바뀌지 않는다", changed(b, a).length === 0, changed(b, a));
  await sql(`CREATE TABLE promo(id int PRIMARY KEY, title text)`); await run(); a = await items();
  chk("D9c 다시 만들면 같은 자료가 이어진다", of(a, "table", "promo")?.id === gone.id, of(a, "table", "promo"));

  await sql(`ALTER TABLE customer RENAME COLUMN route_id TO rid`); await sql(`ALTER TABLE route ADD COLUMN extra int`);
  const part = await run(); b = await items();
  chk("D11 조회 하나가 실패해도 나머지는 갱신하고, 옛 결과는 두고, 실패로 끝난다", /노선별 고객 수/.test(part.err) && /extra/.test(of(b, "table", "route").body_md) && of(b, "query")?.body_md === rq, part);
  await setCollect({ queries: [] });

  await sql(`ALTER DATABASE ${DBN} ALLOW_CONNECTIONS false`).catch(() => {});
  const before = await items();
  await store.upsertDbSource({ name: SRC, driver: "postgres", auth_mode: "password", url: noPw.toString().replace(DBN, `${DBN}_none`), auth_ref: PW, enabled: true }, "pgt", "test"); invalidatePool(SRC);
  const down = await run();
  chk("D10b 접속하지 못하면 실패로 끝나고 아무것도 비우지 않는다", !!down.err && changed(before, await items()).length === 0, down);
  await sql(`ALTER DATABASE ${DBN} ALLOW_CONNECTIONS true`).catch(() => {});
  await store.upsertDbSource({ name: SRC, driver: "postgres", auth_mode: "password", url: noPw.toString(), auth_ref: PW, enabled: true }, "pgt", "test"); invalidatePool(SRC);
  const back = await run(); if (back.err) console.log("  ", back.err);

  await call("org_db_column_mask_set", { source: SRC, table: "customer", column: "name", style: "full" }); b = await items();
  chk("D12a 칸을 가리면 그 표를 담은 자료가 바로 빈다(다른 표는 그대로)", !of(b, "rows", "customer") && !of(b, "table", "customer") && !!of(b, "table", "promo") && !/고객12/.test(JSON.stringify(b)), b.map((x) => x.title));
  await run();
  await call("org_db_table_policy_set", { source: SRC, table: "route", mode: "deny" }); b = await items();
  chk("D12b 표를 막으면 그 표를 가리키던 자료까지 빈다", !/\broute\b|강남|배송 노선/.test(JSON.stringify(b)), JSON.stringify(b).match(/.{80}route.{40}/)?.[0]);
  await run(); b = await items();
  chk("D12c 다음 수집도 막은 표를 빼고 돈다", !/\broute\b|배송 노선/.test(JSON.stringify(b)) && !!of(b, "table", "customer"), b.map((x) => x.title));

  chk("D13a 관리자가 아니면 범용 길로 만들 수 없다", /관리자만/.test(await errOf(() => call("org_collector_upsert", { preset_key: "database", config: { source: SRC, queries: "[]" } }, worker))));
  const cid = Number((await itemsPool.query(`SELECT id FROM org_collector WHERE preset_key='database' AND instance_key=$1`, [SRC])).rows[0].id);
  chk("D13b 관리자가 아니면 고칠 수도 없다", /관리자만/.test(await errOf(() => call("org_collector_upsert", { id: cid, config: { row_tables: "customer" } }, worker))));
  chk("D13d 관리자가 아니면 지울 수도 없다", /관리자만/.test(await errOf(() => call("org_collector_remove", { id: cid }, worker))));
  chk("D13c 미리보기로 줄을 볼 수 없다", /미리보기가 없습니다/.test(await errOf(() => call("org_collector_preview", { id: cid }, worker))));

  await setVisAxes({ source: false });
  const off = await run();
  chk("D15 공개 제한이 꺼져 있고 못 보는 사람이 있으면 모으지 않는다", /공개 제한/.test(off.err) && off.n === 0, off);
  await setVisAxes({ source: axesBefore.source });

  await itemsPool.query(`UPDATE org_collector SET enabled=true WHERE id=$1`, [cid]);
  const n = (await items()).length;
  await call("org_db_source_remove", { name: SRC });
  chk("D16 소스를 지우면 수집이 꺼지고 자료는 남는다", (await itemsPool.query(`SELECT enabled FROM org_collector WHERE id=$1`, [cid])).rows[0].enabled === false && (await items()).length === n && n > 0, n);
} catch (e) { fail++; console.error("FAIL 예외", e); }
finally {
  await setVisAxes(axesBefore).catch(() => {});
  await store.updateRuntimeConfig({ allowed_db_hosts: cfgBefore.allowed_db_hosts, allowed_db_secret_refs: cfgBefore.allowed_db_secret_refs }, "pgt").catch(() => {});
  await cleanup().catch((e) => console.error("정리 실패", e.message));
  await adminPool.end();
}
console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
