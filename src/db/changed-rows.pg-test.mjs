// 바뀐 줄만 다시 받는 읽기(db/changed-rows)가 전부 읽은 것과 늘 같은지 실제 Postgres 로 잰다 (#6887).
//    npm run build && ITEMS_DATABASE_URL=<버려도 되는 DB> node src/db/changed-rows.pg-test.mjs
//
//  이게 틀리면 목록이 낡은 채로 굳는다. 이름을 바꿔도 옛 이름이 남고, 지운 세션이 계속 보이고, 다른 워크스페이스의 줄이 섞인다.
//  풀은 일반 역할(행 단위 보안을 넘지 못한다)로 붙는다. 매니지드가 그렇게 붙고, xmin 을 읽을 수 있어야 하기 때문이다.
//
//   F1 처음은 고른 줄 전부, 고르지 않은 줄은 없다          F2 바뀐 줄이 없으면 같은 Map, 다시 받은 줄 0
//   C1 updated_at 을 안 건드린 수정도 보인다               C2 한 줄을 고치면 그 묶음만 다시 받는다
//   C3 지움 · 조건에서 빠짐 · 조건에 들어옴 · 새 줄          C4 모두 지우면 빈 목록
//   T1 먼저 시작해 늦게 커밋된 수정도 보인다                 T2 지문과 줄 사이에 끼어든 수정이 굳지 않는다(되돌린 값까지)
//   T3 지문과 줄 사이에 들어온 줄도 지우면 사라진다            T4 그 사이 조건에 들어온 줄도 빠지면 사라진다
//   S1 params 가 다른 목록은 섞이지 않는다                  S2 같은 id 를 가진 두 워크스페이스가 섞이지 않는다
//   O1 같은 내용이면 늘 같은 차례                           R1 무작위 변경 300판이 매번 전부 읽은 것과 같다
//   R2 여럿이 읽는 도중에 줄이 들고 나도, 멎은 뒤에는 전부 읽은 것과 같다
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";

const REAL = process.env.ITEMS_DATABASE_URL;
if (!REAL) { console.error("ITEMS_DATABASE_URL 이 필요하다"); process.exit(1); }
const T = "pgt_changed_rows", ROLE = `${T}_${randomBytes(3).toString("hex")}`, PW = randomBytes(12).toString("hex");
const A = randomUUID(), B = randomUUID();

const admin = new pg.Client({ connectionString: REAL });
await admin.connect();
await admin.query(`DROP TABLE IF EXISTS ${T}`);
await admin.query(`CREATE ROLE ${ROLE} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${PW}'`);
await admin.query(`CREATE TABLE ${T}(
  tenant_id uuid NOT NULL DEFAULT current_setting('app.tenant_id')::uuid, id text, owner text NOT NULL, gone boolean NOT NULL DEFAULT false, v text,
  PRIMARY KEY (tenant_id, id))`);
await admin.query(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY`);
await admin.query(`CREATE POLICY own ON ${T} USING (tenant_id = current_setting('app.tenant_id')::uuid)`);
await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${T} TO ${ROLE}`);

const via = new URL(REAL);
Object.assign(via, { username: ROLE, password: PW });
process.env.ITEMS_DATABASE_URL = via.toString();
const { itemsPool, installTenantResolver, clearTenantResolver } = await import("../../dist/db/client.js");
const { changedRowsCache } = await import("../../dist/db/changed-rows.js");
const who = new AsyncLocalStorage();
installTenantResolver(() => who.getStore() ?? null);
const as = (id, fn) => who.run(id, fn);

// 받은 줄을 센다 — map 이 불린 횟수가 곧 DB 에서 받은 줄이다.
let got = 0;
const read = changedRowsCache({ table: T, where: "owner=$1 AND NOT gone", id: "id", cols: "id, v", map: (r) => { got++; return r.v; } });
const list = async (tenant, owner) => { got = 0; const rows = await as(tenant, () => read(`${tenant}|${owner}`, [owner])); return { rows, got }; };
const truth = async (tenant, owner) => Object.fromEntries((await admin.query(`SELECT id, v FROM ${T} WHERE tenant_id=$1 AND owner=$2 AND NOT gone`, [tenant, owner])).rows.map((r) => [r.id, r.v]));
const same = async (name, tenant = A, owner = "kim") => {
  const r = await list(tenant, owner);
  assert.deepEqual(Object.fromEntries([...r.rows].sort()), Object.fromEntries(Object.entries(await truth(tenant, owner)).sort()), name);
  return r;
};
const put = (id, v, owner = "kim", tenant = A, gone = false) => admin.query(
  `INSERT INTO ${T}(tenant_id, id, owner, gone, v) VALUES($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, id) DO UPDATE SET owner=EXCLUDED.owner, gone=EXCLUDED.gone, v=EXCLUDED.v`, [tenant, id, owner, gone, v]);
let pass = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };

try {
  const N = 2000;
  await admin.query(`INSERT INTO ${T}(tenant_id, id, owner, v) SELECT $1, 's' || i, 'kim', 'v' || i FROM generate_series(1, $2::int) i`, [A, N]);
  await put("hidden", "x", "kim", A, true);
  let r = await same("F1");
  assert.equal(r.got, N); assert.ok(!r.rows.has("hidden")); ok("F1 처음은 고른 줄 전부");
  const first = r.rows;
  r = await same("F2");
  assert.equal(r.rows, first); assert.equal(r.got, 0); ok("F2 바뀐 줄이 없으면 같은 Map · 다시 받은 줄 0");

  await admin.query(`UPDATE ${T} SET v='고침' WHERE tenant_id=$1 AND id='s7'`, [A]);
  r = await same("C1");
  assert.equal(r.rows.get("s7"), "고침"); ok("C1 고친 값이 보인다");
  assert.ok(r.got > 0 && r.got < N / 20, `다시 받은 줄 ${r.got}`); ok(`C2 한 줄을 고치면 그 묶음만 다시 받는다(${N}줄 중 ${r.got}줄)`);
  await admin.query(`DELETE FROM ${T} WHERE tenant_id=$1 AND id='s8'`, [A]);
  await put("s9", "v9", "kim", A, true); await put("hidden", "보임"); await put("new", "새 줄");
  r = await same("C3");
  assert.deepEqual([r.rows.has("s8"), r.rows.has("s9"), r.rows.get("hidden"), r.rows.get("new")], [false, false, "보임", "새 줄"]);
  ok("C3 지움 · 조건에서 빠짐 · 조건에 들어옴 · 새 줄");

  // T1 — 먼저 시작한 트랜잭션이 다른 수정보다 늦게 커밋된다.
  const slow = new pg.Client({ connectionString: REAL }); await slow.connect();
  await slow.query("BEGIN"); await slow.query(`UPDATE ${T} SET v='늦은 커밋' WHERE tenant_id=$1 AND id='s20'`, [A]);
  await admin.query(`UPDATE ${T} SET v='먼저 커밋' WHERE tenant_id=$1 AND id='s21'`, [A]);
  r = await same("T1 전"); assert.deepEqual([r.rows.get("s20"), r.rows.get("s21")], ["v20", "먼저 커밋"]);
  await slow.query("COMMIT"); await slow.end();
  r = await same("T1 뒤"); assert.equal(r.rows.get("s20"), "늦은 커밋"); ok("T1 먼저 시작해 늦게 커밋된 수정도 보인다");

  // 지문을 받은 뒤 줄을 받기 전에, 다른 연결이 work 를 끝낸다.
  const q0 = pg.Client.prototype.query;
  const between = async (reader, work) => {
    let armed = true;
    pg.Client.prototype.query = function (...a) {
      const text = typeof a[0] === "string" ? a[0] : String(a[0]?.text ?? "");
      if (!armed || this === admin || !text.includes("AS _bucket")) return q0.apply(this, a);
      armed = false;
      work().then(() => q0.apply(this, a));
      return undefined;
    };
    try { return await reader(); } finally { pg.Client.prototype.query = q0; assert.equal(armed, false, "끼어들 자리를 지났다"); }
  };
  await admin.query(`UPDATE ${T} SET v='하나' WHERE tenant_id=$1 AND id='s30'`, [A]);
  r = await between(() => list(A, "kim"), () => admin.query(`UPDATE ${T} SET v='둘' WHERE tenant_id=$1 AND id='s30'`, [A]));
  assert.equal(r.rows.get("s30"), "둘");
  await admin.query(`UPDATE ${T} SET v='하나' WHERE tenant_id=$1 AND id='s30'`, [A]);
  r = await same("T2"); assert.equal(r.rows.get("s30"), "하나"); ok("T2 지문과 줄 사이에 끼어든 수정이 굳지 않는다");
  // 들어온 줄이 다시 나가면 묶음의 줄이 앞에서 물은 때와 같아진다 — 그때의 지문을 적어 두었으면 지운 줄이 남는다.
  for (const [name, enter, leave] of [
    ["T3 지문과 줄 사이에 들어온 줄도 지우면 사라진다", () => put("ghost", "막 생긴 줄"), () => admin.query(`DELETE FROM ${T} WHERE tenant_id=$1 AND id='ghost'`, [A])],
    ["T4 그 사이 조건에 들어온 줄도 빠지면 사라진다", () => put("s9", "돌아온 줄"), () => put("s9", "돌아온 줄", "kim", A, true)],
  ]) {
    const first = changedRowsCache({ table: T, where: "owner=$1 AND NOT gone", id: "id", cols: "id, v", map: (x) => x.v });
    const reading = () => as(A, () => first("처음", ["kim"])), id = name.startsWith("T3") ? "ghost" : "s9";
    assert.ok((await between(reading, enter)).has(id), name);
    await leave();
    assert.equal((await reading()).has(id), false, name); ok(name);
  }

  await put("s40", "이씨 것", "lee");
  const [kim, lee] = await Promise.all([same("S1 kim"), as(A, () => read(`${A}|lee`, ["lee"]))]);
  assert.ok(!kim.rows.has("s40")); assert.deepEqual([...lee], [["s40", "이씨 것"]]); ok("S1 params 가 다른 목록은 섞이지 않는다");
  await put("s1", "다른 워크스페이스", "kim", B);
  const [a, b] = await Promise.all([list(A, "kim"), list(B, "kim")]);
  assert.equal(a.rows.get("s1"), "v1"); assert.deepEqual([...b.rows], [["s1", "다른 워크스페이스"]]);
  // 한 문장이 두 워크스페이스에 같은 id 로 쓴 줄은 xmin 까지 같다 — 지문이 같아도 기억이 나뉘어 있어야 한다.
  await admin.query(`INSERT INTO ${T}(tenant_id, id, owner, v) VALUES($1,'twin','park','A 것'),($2,'twin','park','B 것')`, [A, B]);
  assert.deepEqual([(await list(A, "park")).rows.get("twin"), (await list(B, "park")).rows.get("twin")], ["A 것", "B 것"]); ok("S2 두 워크스페이스가 섞이지 않는다");

  const fresh = changedRowsCache({ table: T, where: "owner=$1 AND NOT gone", id: "id", cols: "id, v", map: (x) => x.v });
  assert.deepEqual([...(await as(A, () => fresh("새로", ["kim"]))).keys()], [...(await list(A, "kim")).rows.keys()]); ok("O1 같은 내용이면 늘 같은 차례");

  // R1 — 무작위 변경. 씨를 고정해 실패하면 그대로 다시 볼 수 있다.
  let seed = 6887; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 300; round++) {
    const sql = [];
    for (let i = rnd(6); i >= 0; i--) {
      const id = `s${1 + rnd(N + 200)}`, kind = rnd(5);
      sql.push(kind === 0 ? `DELETE FROM ${T} WHERE tenant_id='${A}' AND id='${id}'`
        : kind === 1 ? `UPDATE ${T} SET gone=NOT gone WHERE tenant_id='${A}' AND id='${id}'`
        : kind === 2 ? `UPDATE ${T} SET owner=CASE owner WHEN 'kim' THEN 'lee' ELSE 'kim' END WHERE tenant_id='${A}' AND id='${id}'`
        : `INSERT INTO ${T}(tenant_id, id, owner, v) VALUES('${A}','${id}','kim','r${round}') ON CONFLICT (tenant_id, id) DO UPDATE SET v=EXCLUDED.v`);
    }
    await admin.query(sql.join(";"));
    await same(`R1 ${round}판`);
  }
  ok("R1 무작위 변경 300판이 매번 전부 읽은 것과 같다");
  // R2 — 여럿이 함께 읽는 도중에 들고 난다. 도중의 답은 앞뒤 어느 쪽이어도 되지만, 멎은 뒤의 답은 맞아야 한다.
  for (let round = 0; round < 200; round++) {
    const id = `t${rnd(40)}`;
    await Promise.all([list(A, "kim"), put(id, `들어옴 ${round}`), list(A, "kim"), put(`s${1 + rnd(N)}`, `고침 ${round}`)]);
    await Promise.all([list(A, "kim"), admin.query(`DELETE FROM ${T} WHERE tenant_id=$1 AND id=$2`, [A, id])]);
    await same(`R2 ${round}판`);
  }
  ok("R2 읽는 도중에 들고 난 뒤에도 전부 읽은 것과 같다");
  await admin.query(`DELETE FROM ${T} WHERE tenant_id=$1`, [A]);
  r = await same("C4"); assert.equal(r.rows.size, 0); ok("C4 모두 지우면 빈 목록");
  console.log(`changed-rows: ${pass} ok`);
} finally {
  clearTenantResolver();
  await itemsPool.end();
  await admin.query(`DROP TABLE IF EXISTS ${T}`);
  await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
  await admin.end();
}
