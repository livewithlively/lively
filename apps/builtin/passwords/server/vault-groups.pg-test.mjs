// 암호 관리(#5918) — **공유 그룹**의 서버 쪽 PG 통합 테스트. 실제 Postgres 필요(기본 npm test 체인 밖 — CI pg 잡이 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node apps/builtin/passwords/server/vault-groups.pg-test.mjs
//
//  원준 2026-12-06 «누구 맘대로 근로팀 금고라고 돼있어?» — 공유는 사람이 직접 만든 그룹으로만. 조직 팀에서 저절로 생기지 않는다.
//  순수 판정(이름 · 사람 목록 · scope)은 vault.test.ts P11–P13. 여기는 SQL · 길이 실제로 그렇게 착지하는지.
//   G1 만들기 — 만든 사람은 늘 든다 · 없는 사람 · AI 구성원 · 비활성 구성원은 400
//   G2 보이기 — 든 사람의 /state 에만 그룹이 있다
//   G3 그룹 칸 — 든 사람은 보고 값을 열고, 안 든 사람에게는 없는 것(404)
//   G4 조직 팀으로 새로 공유하는 길은 400
//   G5 고치기 — 든 사람 누구나 이름 · 사람을 고친다 · 안 든 사람은 404 · 같은 사람을 다시 넣어도 된다
//      (이 시험은 단일 테넌트다 — (tenant_id, …) PK 함정은 vault.test D1 이 글로 막는다)
//   G6 뺀 사람은 곧바로 못 본다(목록 · 값 · 고치기 · 지우기) · G7 나가기(마지막 사람은 못 나간다 · 둘이 동시에 나가도 한 사람은 남는다) · G8 지우기는 빈 그룹만
//   G9 옛 팀 공유 칸 → 공유 그룹으로 옮기기(그 팀 사람만 · /state 의 legacy_teams · 옮길 것이 없으면 409 이고 그룹도 안 생긴다)
//   G10 계정에 사람 이름 붙이기(#6567) — 볼 수 있는 사람만 · 컴퓨터에만 있는 로그인에도 · 없는 사람은 400 · 비활성이 된 사람이 있어도 나머지를 고친다 ·
//       볼 수 있는 사람은 바뀌지 않는다 · 컴퓨터가 메타를 다시 올려도 남는다 · 지우면 비운다
import pg from "pg";
import express from "express";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_vault_groups_5918";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
delete process.env.LIVELY_APP_DDL_DATABASE_URL;
delete process.env.LIVELY_OWNER_DATABASE_URL;
delete process.env.LIVELY_APP_DB_ROLE;
//  그룹 칸은 서버 보관(secret-box) — CI 의 pg 잡에는 시크릿 키가 없으니 이 시험만의 키를 둔다.
if (!process.env.CONNECTOR_SECRET_KEY) process.env.CONNECTOR_SECRET_KEY = (await import("node:crypto")).randomBytes(32).toString("hex");

const ROOT = new URL("../../../../", import.meta.url).href, D = `${ROOT}dist`;
let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok    ${name}`); } else { fail++; console.log(`FAIL  ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`); }
};

let server = null;
try {
  const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
  await initAllSchemas({ quiet: true });
  const { itemsPool } = await import(`${D}/db/client.js`);
  const S = await import(`${D}/builtin-apps/passwords/server/store.js`);
  const { setVaultEnabled } = await import(`${D}/vault/enabled.js`);
  const { mountAppBodies, mountAppRoutes } = await import(`${D}/apps/builtin-routes.js`);
  const { loadBuiltinServers } = await import(`${D}/apps/builtin-servers.js`);
  await setVaultEnabled(true, "pg-test", "test");

  //  구성원 — 사람 넷 · AI 하나 · 비활성 하나
  for (const [id, kind, state] of [["alice", "human", "active"], ["bob", "human", "active"], ["carol", "human", "active"], ["dave", "human", "active"], ["bot1", "agent", "active"], ["gone", "human", "inactive"]]) {
    await itemsPool.query(`INSERT INTO org_member(id, kind, display_name, state) VALUES ($1,$2,$1,$3)`, [id, kind, state]);
  }

  const app = express();
  const servers = await loadBuiltinServers();
  mountAppBodies(app, servers);
  app.use(express.json({ limit: "1mb" }));   // 게이트웨이의 전역 상한과 같다
  mountAppRoutes(app, servers, { auth: () => [], user: (req) => (req.headers["x-test-user"] ? { userId: String(req.headers["x-test-user"]), tokenSource: "session" } : undefined) });
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const GW = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, body, user = "alice") => {
    const r = await fetch(GW + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", "x-test-user": user }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, j: await r.json().catch(() => null) };
  };
  const groupsSeen = async (user) => ((await call("/api/ui/vault/state", undefined, user)).j?.groups ?? []).map((g) => g.id);
  const itemsSeen = async (user) => ((await call("/api/ui/vault/state", undefined, user)).j?.items ?? []).map((i) => i.id);

  // ── G1 만들기 ──
  const c1 = await call("/api/ui/vault/groups", { name: "  마케팅 계정 ", members: ["bob"] });
  const g = c1.j?.group;
  ok(c1.status === 200 && g?.name === "마케팅 계정" && JSON.stringify([...g.members].sort()) === '["alice","bob"]', "G1 만들기 — 이름을 다듬고 만든 사람(alice)이 든다", c1);
  for (const [who, label] of [["nobody", "없는 사람"], ["bot1", "AI 구성원"], ["gone", "비활성 구성원"]]) {
    const r = await call("/api/ui/vault/groups", { name: "x", members: [who] });
    ok(r.status === 400 && /넣을 수 없는 사람/.test(r.j?.error || ""), `G1 ${label}을 넣으면 400 — 그룹이 생기지 않는다`, r);
  }
  ok(Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_group`)).rows[0].n) === 1, "G1 거절된 만들기는 행을 남기지 않는다");

  // ── G2 보이기 ──
  ok((await groupsSeen("bob")).includes(g.id) && !(await groupsSeen("carol")).includes(g.id), "G2 든 사람(bob)에게만 보인다 — carol 에게는 없다");

  // ── G3 그룹 칸 ──
  const it = await call("/api/ui/vault/items", { scope: `group:${g.id}`, title: "인스타그램", hosts: "instagram.com", username: "brand", password: "grp-pw", ai_policy: "ask" });
  ok(it.status === 200 && it.j?.item?.owner === `group:${g.id}` && it.j?.item?.store === "server", "G3 그룹에 저장 — 서버 보관 칸(owner group:<id>)", it);
  const itemId = it.j?.item?.id;
  const rv = await call(`/api/ui/vault/items/${itemId}/reveal`, { field: "password" }, "bob");
  ok(rv.status === 200 && rv.j?.value === "grp-pw", "G3 든 사람(bob)은 값을 연다", rv.status);
  const rvc = await call(`/api/ui/vault/items/${itemId}/reveal`, { field: "password" }, "carol");
  ok(rvc.status === 404 && !(await itemsSeen("carol")).includes(itemId), "G3 안 든 사람(carol)에게는 없는 것(404 · 목록에도 없다)", rvc);
  const other = await call("/api/ui/vault/items", { scope: `group:${g.id}`, title: "x", hosts: "x.com", password: "p" }, "carol");
  ok(other.status === 403, "G3 안 든 사람은 그 그룹에 저장하지 못한다(403)", other);

  // ── G4 조직 팀 ──
  const tm = await call("/api/ui/vault/items", { scope: "team:1", title: "x", hosts: "x.com", password: "p" });
  ok(tm.status === 400 && /조직 팀으로 공유하는 길/.test(tm.j?.error || ""), "G4 조직 팀으로 새로 공유하는 길은 400", tm);

  // ── G5 고치기 ──
  const e1 = await call(`/api/ui/vault/groups/${g.id}`, { name: "브랜드 계정", members: ["alice", "bob", "carol"] }, "bob");
  ok(e1.status === 200 && e1.j?.group?.name === "브랜드 계정" && e1.j?.group?.members.includes("carol"), "G5 든 사람(bob)이 이름 · 사람을 고친다", e1);
  ok((await itemsSeen("carol")).includes(itemId), "G5 넣은 사람(carol)은 곧바로 그룹 칸을 본다");
  const e2 = await call(`/api/ui/vault/groups/${g.id}`, { members: ["alice", "bob", "carol", "carol"] });
  ok(e2.status === 200 && e2.j?.group?.members.length === 3, "G5 같은 사람을 다시 넣어도 된다(중복 없이)", e2);
  const e3 = await call(`/api/ui/vault/groups/${g.id}`, { name: "가로채기" }, "dave");
  ok(e3.status === 404 && (await S.getGroup(g.id)).name === "브랜드 계정", "G5 안 든 사람(dave)은 404 — 이름 그대로", e3);

  // ── G6 빼기 ──
  const e4 = await call(`/api/ui/vault/groups/${g.id}`, { members: ["alice", "bob"] });
  ok(e4.status === 200 && !(await itemsSeen("carol")).includes(itemId) && (await call(`/api/ui/vault/items/${itemId}/reveal`, { field: "password" }, "carol")).status === 404,
    "G6 뺀 사람(carol)은 곧바로 그룹 칸을 못 본다", e4);
  const ce = await call(`/api/ui/vault/items/${itemId}`, { title: "가로채기" }, "carol");
  const cd = await call(`/api/ui/vault/items/${itemId}/delete`, {}, "carol");
  const still = await S.getItem(itemId);
  ok(ce.status === 404 && cd.status === 404 && still?.title === "인스타그램" && !still?.deleted_at, "G6 뺀 사람(carol)은 고치지도 지우지도 못한다(404)", { ce: ce.status, cd: cd.status });
  const cv = await call(`/api/ui/vault/groups/${g.id}`, { name: "가로채기" }, "carol");
  ok(cv.status === 404, "G6 뺀 사람(carol)은 그룹도 못 고친다(404)", cv);

  // ── G7 나가기 ──
  const lv = await call(`/api/ui/vault/groups/${g.id}`, { leave: true }, "bob");
  ok(lv.status === 200 && JSON.stringify(lv.j?.group?.members) === '["alice"]' && !(await itemsSeen("bob")).includes(itemId), "G7 나가기 — bob 이 빠지고 칸을 못 본다", lv);
  const last = await call(`/api/ui/vault/groups/${g.id}`, { leave: true });
  ok(last.status === 400 && (await S.getGroup(g.id)).members.includes("alice"), "G7 마지막 사람은 나가지 못한다(400)", last);
  //  둘만 든 그룹에서 둘이 동시에 나가면 — 그룹 줄 잠금으로 한 줄로 서서, 한 사람은 나가고 남은 사람은 «마지막 사람» 이 된다.
  const pair = (await call("/api/ui/vault/groups", { name: "둘", members: ["bob"] })).j?.group;
  const both = await Promise.all([call(`/api/ui/vault/groups/${pair.id}`, { leave: true }, "alice"), call(`/api/ui/vault/groups/${pair.id}`, { leave: true }, "bob")]);
  const after = await S.getGroup(pair.id);
  ok(both.map((r) => r.status).sort().join(",") === "200,400" && after?.members.length === 1, "G7 둘이 동시에 나가도 한 사람은 남는다(빈 그룹이 되지 않는다)", { st: both.map((r) => r.status), after: after?.members });

  // ── G8 지우기 ──
  const d1 = await call(`/api/ui/vault/groups/${g.id}/delete`, {});
  ok(d1.status === 409 && (await S.getGroup(g.id)) !== null, "G8 로그인이 남은 그룹은 지우지 못한다(409)", d1);
  await call(`/api/ui/vault/items/${itemId}/delete`, {});
  const d2 = await call(`/api/ui/vault/groups/${g.id}/delete`, {});
  const leftover = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_group_member WHERE group_id=$1`, [g.id])).rows[0].n);
  ok(d2.status === 200 && (await S.getGroup(g.id)) === null && leftover === 0, "G8 빈 그룹은 지운다 — 사람 행도 남지 않는다", { d2, leftover });

  // ── G9 옛 팀 공유 칸 → 공유 그룹 ──
  const t = (await itemsPool.query(`INSERT INTO team(key, name) VALUES ('worker', '근로팀') RETURNING id`)).rows[0].id;
  await itemsPool.query(`INSERT INTO team_member(team_id, member_id) VALUES ($1,'alice'), ($1,'bob')`, [t]);
  const old = await S.createItem(`team:${t}`, { title: "옛 팀 칸", hosts: ["old.com"], password: "old-pw", ai_policy: "ask" }, "alice");
  ok((await itemsSeen("bob")).includes(old.id), "G9 옮기기 전 — 팀 사람(bob)은 옛 팀 칸을 본다");
  const lt = (await call("/api/ui/vault/state")).j?.legacy_teams ?? [];
  ok(lt.length === 1 && lt[0].id === t && lt[0].name === "근로팀" && JSON.stringify([...lt[0].members].sort()) === '["alice","bob"]',
    "G9 /state 의 legacy_teams — 옛 칸이 남은 팀 · 이름 · 그 팀 사람", lt);
  const mvx = await call(`/api/ui/vault/teams/${t}/move`, { name: "x", members: ["carol"] }, "carol");
  ok(mvx.status === 404 && (await S.getItem(old.id)).owner === `team:${t}`, "G9 그 팀이 아닌 사람(carol)은 옮기지 못한다(404)", mvx);
  const mv = await call(`/api/ui/vault/teams/${t}/move`, { name: "근로팀 공유", members: ["bob"] });
  const moved = await S.getItem(old.id);
  ok(mv.status === 200 && mv.j?.moved === 1 && moved.owner === `group:${mv.j?.group?.id}`, "G9 옮기기 — 칸이 새 공유 그룹으로 간다", mv);
  ok((await S.itemValue(old.id, "password")) === "old-pw", "G9 옮겨도 값은 그대로");
  const groupsBefore = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_group`)).rows[0].n);
  const again = await call(`/api/ui/vault/teams/${t}/move`, { name: "또", members: [] }, "bob");
  const groupsAfter = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_group`)).rows[0].n);
  ok(again.status === 409 && groupsAfter === groupsBefore, "G9 옮길 칸이 없으면 409 — 빈 그룹을 만들지 않는다", { again, groupsBefore, groupsAfter });
  ok(((await call("/api/ui/vault/state")).j?.legacy_teams ?? []).length === 0, "G9 옮긴 뒤 legacy_teams 는 비어 있다");
  await itemsPool.query(`DELETE FROM team_member WHERE member_id='bob'`);
  ok((await itemsSeen("bob")).includes(old.id), "G9 옮긴 뒤에는 팀이 아니라 그룹으로 본다(팀에서 빠져도 그룹 사람이면 본다)");
  const { owners } = await S.ownerKeysOf("alice");
  ok(owners.includes(`group:${mv.j?.group?.id}`) && owners.includes(`team:${t}`) && owners[0] === "member:alice", "G9 주인 열쇠 — 나 · 든 그룹 · 속한 팀(옛 칸)", owners);

  // ── G10 계정에 사람 이름 붙이기 ──
  const mk = await call("/api/ui/vault/groups", { name: "이름표", members: ["bob"] });
  const shared = (await call("/api/ui/vault/items", { scope: `group:${mk.j.group.id}`, title: "공용", hosts: ["github.com"], password: "pw" })).j.item;
  const meta = { id: "vl_people_1", key_id: "k".repeat(24), ts: Date.now(), title: "accounts.google.com", hosts: ["accounts.google.com"], fields: ["password"], ai_policy: "ask" };
  await S.putDeviceItem("member:alice", meta, "alice");
  ok(JSON.stringify(shared.people) === "[]", "G10 새 로그인에는 붙인 사람이 없다", shared);
  const p1 = await call(`/api/ui/vault/items/${shared.id}/people`, { people: ["member:carol", "name:회사 공용"] }, "bob");
  ok(p1.status === 200 && JSON.stringify(p1.j?.item?.people) === '["member:carol","name:회사 공용"]', "G10 그룹 사람 누구나 이름을 붙인다", p1);
  ok(p1.j?.item?.updated_by === shared.updated_by && p1.j?.item?.updated_at === shared.updated_at, "G10 이름을 붙여도 «누가 언제 고침» 은 그대로다(값을 고친 것이 아니다)", { before: shared, after: p1.j?.item });
  ok(!(await itemsSeen("carol")).includes(shared.id), "G10 이름을 붙여도 그 사람(carol)이 로그인을 볼 수 있게 되지는 않는다");
  ok((await call(`/api/ui/vault/items/${shared.id}/people`, { people: [] }, "carol")).status === 404, "G10 볼 수 없는 사람은 이름도 고치지 못한다(404)");
  const pd = await call(`/api/ui/vault/items/${meta.id}/people`, { people: ["member:bob"] });
  ok(pd.status === 200 && pd.j?.item?.store === "device", "G10 컴퓨터에만 있는 로그인에도 붙는다", pd);
  ok((await call(`/api/ui/vault/items/${meta.id}/people`, { people: [] }, "bob")).status === 404, "G10 이름이 붙은 사람(bob)도 남의 개인 로그인은 못 본다(404)");
  await S.putDeviceItem("member:alice", { ...meta, ts: meta.ts + 1, title: "구글" }, "alice");
  const again2 = await S.getItem(meta.id);
  ok(again2.title === "구글" && JSON.stringify(again2.people) === '["member:bob"]', "G10 컴퓨터가 이름 · 사이트를 다시 올려도 붙인 사람은 남는다", again2);
  for (const who of ["nobody", "bot1", "gone"]) ok((await call(`/api/ui/vault/items/${shared.id}/people`, { people: [`member:${who}`] })).status === 400, `G10 없는 사람 · AI · 비활성(${who})은 붙이지 못한다`);
  await itemsPool.query(`UPDATE org_member SET state='inactive' WHERE id='carol'`);
  const keep = await call(`/api/ui/vault/items/${shared.id}/people`, { people: ["member:carol", "member:dave"] });
  ok(keep.status === 200 && keep.j?.item?.people?.length === 2, "G10 전에 붙인 사람이 비활성이 됐어도 다른 사람을 더할 수 있다", keep);
  await S.tombstoneItem(meta.id, "alice");
  ok((await itemsPool.query(`SELECT cardinality(people) AS n FROM vault_item WHERE id=$1`, [meta.id])).rows[0].n === 0, "G10 지운 개인 로그인에는 붙인 사람도 남지 않는다");
} catch (e) {
  fail++;
  console.log("FAIL  (예외)", e?.stack || e);
} finally {
  if (server) await new Promise((r) => server.close(r));
  try { const { itemsPool } = await import(`${D}/db/client.js`); await itemsPool.end(); } catch { /* noop */ }
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => undefined);
  await su.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
