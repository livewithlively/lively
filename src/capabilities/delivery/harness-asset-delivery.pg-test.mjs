// 하네스 자산 받은 판 추적 PG 통합 테스트 — 실제 Postgres 필요(기본 npm test 체인 밖).
//  로컬: npm run build && ITEMS_DATABASE_URL=… node src/capabilities/delivery/harness-asset-delivery.pg-test.mjs
//  판 번호 풀이 규칙은 순수 유닛(org/asset-delivery.test.ts)이 지킨다. 여기서 보는 것은 배선이다 — 구성원 보고(me_harness_report)가
//  받은 판을 저장하고, 대상 구성원 조회(org_asset_members)가 저장 이력(감사 기록)으로 그 판을 번호로 풀어 내주는가.
//  엣지 표: P1 현재 판 · P2 옛 판(감사 기록으로 풂) · P3 같은 이름의 구성원 파일 · P4 보고 없는 구성원은 빈 목록 ·
//   P5 16진수가 아닌 hash 는 저장하지 않음 · P6 종류가 다른 같은 이름 파일 · P7 감사 없이 올린 판 · P8 지웠다 다시 만든 자산 ·
//   P9 남의 컴퓨터(delivered)는 관리자 · 하네스 설정을 고치는 사람에게만.
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { harnessAssetsCapabilities } = await import(`${DIST}/capabilities/delivery/harness-assets.js`);
const { meSelfCapabilities } = await import(`${DIST}/capabilities/delivery/me-self.js`);
const { memberGrants } = await import(`${DIST}/auth/permissions.js`);
const { capAllowed } = await import(`${DIST}/capabilities/cap-permission.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const eq = (n, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(n) : bad(n, `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`));

const P = "hdeliv-pg-";
const ACTOR = "__hdeliv_pg_actor";
const ASSET = `${P}skill`;
const M1 = `${P}m1`, M2 = `${P}m2`;
const admin = { userId: ACTOR, email: "", scopes: ["admin"], projects: ["*"] };
const ctx = { source: "web" };
const hcap = (n) => harnessAssetsCapabilities.find((c) => c.name === n);
const report = (member, machine, assets) =>
  meSelfCapabilities.find((c) => c.name === "me_harness_report").handler(
    { harness: "claude", host: `${member}-host`, machine_id: machine, assets }, { userId: member, email: "", scopes: [], projects: [] }, ctx);
const members = () => hcap("org_asset_members").handler({ target_kind: "harness_asset", ref_id: ASSET }, admin, ctx);
const rowOf = (res, id) => res.members.find((m) => m.id === id);
const pick = (c) => ({ machine_id: c.machine_id, version: c.version, status: c.status });

async function cleanup() {
  await itemsPool.query(`DELETE FROM org_harness_asset WHERE left(id, $2) = $1`, [P, P.length]);
  await itemsPool.query(`DELETE FROM org_member WHERE left(id, $2) = $1`, [P, P.length]);
  await itemsPool.query(`DELETE FROM org_content_audit WHERE actor=$1`, [ACTOR]);
}

try {
  await cleanup();
  for (const id of [M1, M2]) await itemsPool.query(`INSERT INTO org_member(id, display_name, updated_by) VALUES($1, $1, 'pg-test')`, [id]);
  const upsert = (body) => hcap("org_harness_asset_upsert").handler({ id: ASSET, kind: "skill", description: "배달 시험", body }, admin, ctx);
  const v1 = (await upsert("# 첫 판")).asset;
  const v2 = (await upsert("# 둘째 판")).asset;
  if (v1.content_hash === v2.content_hash) throw new Error("두 판의 content_hash 가 같다 — 시험 전제가 깨졌다");

  await report(M1, "mach-a", [{ id: ASSET, kind: "skill", managed: true, hash: v2.content_hash }]);
  await report(M1, "mach-b", [{ id: ASSET, kind: "skill", managed: true, hash: v1.content_hash }]);
  await report(M2, "mach-c", [{ id: ASSET, kind: "skill", managed: false, hash: v2.content_hash }]);

  const res = await members();
  eq("현재 판 번호를 policy 에 싣는다", res.policy.version, v2.version);
  const m1 = Object.fromEntries(rowOf(res, M1).delivered.map((c) => [c.machine_id, pick(c)]));
  eq("P1 현재 판을 받은 컴퓨터", m1["mach-a"], { machine_id: "mach-a", version: v2.version, status: "current" });
  eq("P2 옛 판은 감사 기록으로 번호를 푼다", m1["mach-b"], { machine_id: "mach-b", version: v1.version, status: "older" });
  eq("P3 같은 이름의 구성원 파일", rowOf(res, M2).delivered.map(pick), [{ machine_id: "mach-c", version: null, status: "shadowed" }]);

  // P9 — delivered 는 구성원 컴퓨터 이름(host)·마지막 관측 시각을 싣는다. 종전엔 본인(me_harness_get)에게만 보이던 것이다.
  //  이 조회는 하네스 설정 «보기»(구성원 역할의 바탕)로도 열리므로, 구성원 역할에게는 남의 컴퓨터를 싣지 않는다.
  const as = (id, row) => ({ userId: id, email: "", scopes: [], grants: memberGrants(row), projects: ["*"] });
  const view = (u) => hcap("org_asset_members").handler({ target_kind: "harness_asset", ref_id: ASSET }, u, ctx);
  const hasDelivered = (r) => r.members.some((m) => "delivered" in m);
  const plain = as(M2, { role: "member" });
  eq("P9 전제 — 구성원 역할도 이 조회를 부를 수 있다(REST · MCP 가 같은 판정)", capAllowed(plain, hcap("org_asset_members")), true);
  const seenByPlain = await view(plain);
  eq("P9 구성원 역할에는 남의 컴퓨터(delivered)를 싣지 않는다", hasDelivered(seenByPlain), false);
  eq("P9a 구성원 역할도 현재 판 번호는 본다", seenByPlain.policy.version, v2.version);
  eq("P9b 관리자 역할은 delivered 를 본다", hasDelivered(await view(as(M2, { role: "admin" }))), true);
  eq("P9c 하네스 설정 고치기를 받은 구성원은 delivered 를 본다", hasDelivered(await view(as(M2, { role: "member", grants: { harness: "write" } }))), true);
  eq("P9d 옛 scope runtime 을 가진 주체는 종전처럼 본다", hasDelivered(await view({ userId: M2, email: "", scopes: ["runtime"], projects: ["*"] })), true);

  await itemsPool.query(`INSERT INTO org_member(id, display_name, updated_by) VALUES($1, $1, 'pg-test')`, [`${P}m3`]);
  eq("P4 보고 없는 구성원은 빈 목록", rowOf(await members(), `${P}m3`).delivered, []);

  await report(M2, "mach-c", [{ id: ASSET, kind: "skill", managed: true, hash: "not-a-hash!" }]);
  const stored = (await itemsPool.query(`SELECT harness_snapshot->'mach-c'->'assets' AS a FROM org_member WHERE id=$1`, [M2])).rows[0].a;
  eq("P5 16진수가 아닌 hash 는 저장하지 않는다", stored, [{ id: ASSET, kind: "skill", managed: true }]);

  await report(M2, "mach-c", [{ id: ASSET, kind: "command", managed: false }]);
  eq("P6 이름만 같고 종류가 다른 구성원 파일은 세지 않는다", rowOf(await members(), M2).delivered, []);

  // 감사를 남기지 않는 저장(기본 스킬 시드와 같은 꼴)으로 판을 올린 뒤 관리자가 한 번 더 저장한다.
  await itemsPool.query(`UPDATE org_harness_asset SET body='# 시드 판', content_hash=$2, version=version+1 WHERE id=$1`, [ASSET, "ab".repeat(32)]);
  const seeded = (await itemsPool.query(`SELECT version FROM org_harness_asset WHERE id=$1`, [ASSET])).rows[0].version;
  await upsert("# 넷째 판");
  await report(M1, "mach-a", [{ id: ASSET, kind: "skill", managed: true, hash: "ab".repeat(32) }]);
  eq("P7 감사 없이 올린 판은 다음 저장의 저장 전 판으로 푼다",
    pick(rowOf(await members(), M1).delivered.find((c) => c.machine_id === "mach-a")), { machine_id: "mach-a", version: seeded, status: "older" });

  await hcap("org_harness_asset_remove").handler({ id: ASSET }, admin, ctx);
  await upsert("# 다시 만든 첫 판");
  await upsert("# 다시 만든 둘째 판");
  await report(M1, "mach-b", [{ id: ASSET, kind: "skill", managed: true, hash: v1.content_hash }]);
  eq("P8 지웠다 다시 만든 자산은 지우기 전 판 이력으로 풀지 않는다",
    pick(rowOf(await members(), M1).delivered.find((c) => c.machine_id === "mach-b")), { machine_id: "mach-b", version: null, status: "unknown" });

} finally {
  await cleanup();
  await itemsPool.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
