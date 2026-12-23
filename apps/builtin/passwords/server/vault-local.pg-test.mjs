// 암호 관리(#5918) — **개인 로그인은 이 컴퓨터에만**의 서버 쪽 PG 통합 테스트. 실제 Postgres 필요(기본 npm test 체인 밖 — CI pg 잡이 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node apps/builtin/passwords/server/vault-local.pg-test.mjs
//
//  순수 규칙(서명 · 모양 · 사이트 · 넣기 판정 · 컴퓨터 파일)은 scripts/vault-local.test.mjs. 여기는 SQL 이 실제로 그렇게 착지하는지.
//   E5 이미 있는 id — 같은 사람 · 같은 컴퓨터는 고침 / 다른 사람 · 서버 보관 · 다른 컴퓨터는 충돌 / 무덤표는 충돌 · 동시에 두 번 올려도 하나
//      옛 서명(ts 가 이른 것)은 지금 것을 덮지 않는다
//   E8 서버 길 — 개인(scope me) 값 저장 거절(personal_on_device) · 컴퓨터 보관 칸의 reveal · 값 고치기 거절(device_item)
//   I1 컴퓨터 보관 칸의 행에는 값 칸(_enc)이 비어 있고, 값을 읽는 길(itemValue)은 그런 행을 읽지 않는다
//   I4 메타는 그 사람의 끊기지 않은 그 컴퓨터 서명일 때만(/local-items 403) · I8 지운 칸은 /local-items 로 되살아나지 않는다
import pg from "pg";
import express from "express";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_vault_local_5918";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
delete process.env.LIVELY_APP_DDL_DATABASE_URL;
delete process.env.LIVELY_OWNER_DATABASE_URL;
delete process.env.LIVELY_APP_DB_ROLE;
//  팀 공용(서버 보관) 칸을 하나 만들어 비교한다 — CI 의 pg 잡에는 시크릿 키가 없으니 이 시험만의 키를 둔다.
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
  const { askApp, loadBuiltinServers } = await import(`${D}/apps/builtin-servers.js`);
  const L = await import(`${ROOT}desktop/main/vault-local.mjs`);
  const DV = await import(`${ROOT}desktop/main/vault-device.mjs`);
  await setVaultEnabled(true, "pg-test", "test");

  const memIo = () => { let f = null; return { read: () => f, write: (s) => { f = s; }, encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString(), available: () => true }; };
  const keysA = DV.createVaultKeys(memIo()), keysB = DV.createVaultKeys(memIo());
  const idA = keysA.identity(), idB = keysB.identity();
  await S.addDevice({ member_id: "alice", key_id: idA.key_id, label: "앨리스 맥북", enc_pub: idA.enc_pub, sign_pub: idA.sign_pub });
  await S.addDevice({ member_id: "alice", key_id: idB.key_id, label: "앨리스 집", enc_pub: idB.enc_pub, sign_pub: idB.sign_pub });
  const meta = (id, patch = {}) => ({ v: 1, op: "put", id, member: "alice", key_id: idA.key_id, ts: Date.now(), title: "깃허브", hosts: ["github.com"], fields: ["username", "password"], ai_policy: "ask", ...patch });
  const signed = (m, keys = keysA) => ({ meta: m, sig: keys.signLocalMeta(L.localMetaMessage(m)) });
  const uuid = () => `vi_${crypto.randomUUID()}`;
  const rowOf = async (id) => (await itemsPool.query(`SELECT * FROM vault_item WHERE id=$1`, [id])).rows[0];

  // ── E5 · I1 store ──
  const id1 = uuid();
  const m1 = meta(id1);
  const p1 = await S.putDeviceItem("member:alice", m1, "alice");
  ok(p1.created === true && p1.item.store === "device" && p1.item.device_key === idA.key_id, "E5 새 메타 → 컴퓨터 보관 칸이 생긴다", p1);
  const r1 = await rowOf(id1);
  ok(r1.username_enc === null && r1.password_enc === null && r1.otp_enc === null && r1.note === null, "I1 그 행의 값 칸(_enc · 메모)은 비어 있다", r1);
  ok(JSON.stringify(p1.item.fields) === '["username","password"]', "E5 칸 종류는 컴퓨터가 알려 준 것", p1.item.fields);
  const p1b = await S.putDeviceItem("member:alice", m1, "alice");
  ok(p1b.created === false && p1b.item.title === "깃허브", "E5 같은 메타를 다시 올리면 고침(새로 생기지 않는다)", p1b);
  const newer = meta(id1, { ts: m1.ts + 1000, title: "깃허브 회사", ai_policy: "never" });
  await S.putDeviceItem("member:alice", newer, "alice");
  const older = meta(id1, { ts: m1.ts + 500, title: "옛 이름", ai_policy: "always" });
  await S.putDeviceItem("member:alice", older, "alice");
  const after = await S.getItem(id1);
  ok(after.title === "깃허브 회사" && after.ai_policy === "never", "E5 옛 서명(이른 ts)은 지금 것을 덮지 않는다 — 권한이 느슨해지지 않는다", after);
  const staleR = await S.putDeviceItem("member:alice", meta(id1, { ts: m1.ts + 200, title: "또 옛 것" }), "alice");
  ok(staleR.stale === true && staleR.item.title === "깃허브 회사", "E5 옛 서명은 stale 로 알린다(서버의 지금 것을 돌려준다)", staleR);

  const idC = uuid();
  const mc = meta(idC);
  const both = await Promise.all([S.putDeviceItem("member:alice", mc, "alice"), S.putDeviceItem("member:alice", mc, "alice")]);
  const cnt = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_item WHERE id=$1`, [idC])).rows[0].n);
  ok(both.every((x) => !("conflict" in x)) && both.filter((x) => x.created).length === 1 && cnt === 1, "E5 화면 · AI 도구가 동시에 올려도 하나만 생기고 둘 다 성공", both);

  ok("conflict" in (await S.putDeviceItem("member:bob", { ...m1, ts: m1.ts + 5000 }, "bob")), "E5 다른 사람이 같은 id → 충돌");
  //  같은 사람의 다른 컴퓨터(다른 컴퓨터 승인으로 값을 받은 곳)가 같은 id 를 올리면 — 충돌이 아니라 값을 가진 컴퓨터(holders)에 더한다(#5918 승인).
  const viaB = await S.putDeviceItem("member:alice", { ...m1, key_id: idB.key_id, ts: m1.ts + 5000 }, "alice");
  ok(!("conflict" in viaB) && viaB.item.device_key === idA.key_id && JSON.stringify(viaB.item.holders) === JSON.stringify([idA.key_id, idB.key_id]), "E5 같은 사람의 다른 컴퓨터가 같은 id → 값을 가진 컴퓨터에 더한다(처음 컴퓨터는 그대로)", viaB);
  await S.putDeviceItem("member:alice", { ...m1, key_id: idB.key_id, ts: m1.ts + 6000 }, "alice");
  ok(JSON.stringify((await S.getItem(id1)).holders) === JSON.stringify([idA.key_id, idB.key_id]), "E5 다시 올려도 겹쳐 더하지 않는다");
  const team = await S.createItem("team:1", { title: "팀 공용", hosts: ["x.com"], password: "team-pw", ai_policy: "ask" }, "alice");
  ok("conflict" in (await S.putDeviceItem("member:alice", meta(team.id), "alice")), "E5 서버 보관 칸의 id → 충돌");
  ok((await S.itemValue(team.id, "password")) === "team-pw", "E5 팀 공용(서버 보관)은 종전대로 값을 읽는다");

  await itemsPool.query(`UPDATE vault_item SET password_enc=(SELECT password_enc FROM vault_item WHERE id=$2) WHERE id=$1`, [id1, team.id]);
  ok((await S.itemValue(id1, "password")) === null, "I1 · E11 컴퓨터 보관 행에 값 칸이 어쩌다 차 있어도 itemValue 는 읽지 않는다");
  await itemsPool.query(`UPDATE vault_item SET password_enc=NULL WHERE id=$1`, [id1]);

  ok(await S.tombstoneItem(idC, "alice"), "I8 컴퓨터 보관 칸 지우기 = 무덤표");
  const tomb = await rowOf(idC);
  ok(tomb.deleted_at && tomb.hosts.length === 0 && tomb.device_fields.length === 0, "I8 무덤표 행에는 사이트 · 칸 종류가 남지 않는다", tomb);
  ok((await S.getItem(idC)) === null && !(await S.listItems(["member:alice"])).some((i) => i.id === idC), "I8 무덤표 칸은 목록 · 조회에서 빠진다");
  ok((await S.tombstonesFor("member:alice", idA.key_id)).includes(idC) && !(await S.tombstonesFor("member:alice", idB.key_id)).includes(idC), "I8 그 컴퓨터에만 «지웠다» 가 간다");
  ok("conflict" in (await S.putDeviceItem("member:alice", meta(idC, { ts: Date.now() + 10 }), "alice")), "I8 · E5 무덤표 id 를 다시 올리면 충돌(되살리지 않는다)");
  ok(!(await S.tombstoneItem(team.id, "alice")), "I8 서버 보관 칸은 무덤표 길로 지우지 않는다");

  // ── E8 · I4 routes ──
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

  const before = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_item`)).rows[0].n);
  const mine = await call("/api/ui/vault/items", { scope: "me", title: "개인", hosts: "github.com", password: "should-not-land" });
  const afterN = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_item`)).rows[0].n);
  ok(mine.status === 400 && mine.j?.code === "personal_on_device" && afterN === before, "E8 개인(scope me) 값을 서버에 저장하는 길은 막혔다 — 행도 생기지 않는다", mine);
  const leaked = await itemsPool.query(`SELECT count(*)::int AS n FROM vault_item WHERE title='개인'`);
  ok(Number(leaked.rows[0].n) === 0, "E8 거절된 값은 DB 어디에도 없다");

  //  옛 개인 칸(서버 보관 — 이 변경 전에 만든 것): 새 값은 거절 · 권한 · 지우기(null)는 된다.
  const legacy = await S.createItem("member:alice", { title: "옛 개인", hosts: ["old.example.com"], username: "u", password: "old-pw", ai_policy: "ask" }, "alice");
  const lp = await call(`/api/ui/vault/items/${legacy.id}`, { password: "typed-new-pw" });
  ok(lp.status === 400 && lp.j?.code === "personal_on_device" && (await S.itemValue(legacy.id, "password")) === "old-pw", "E8 옛 개인 칸에 새 값(비밀번호)을 넣는 길도 막혔다 — 서버 값 그대로", lp);
  const lu = await call(`/api/ui/vault/items/${legacy.id}`, { username: "new-user" });
  ok(lu.status === 400 && lu.j?.code === "personal_on_device", "E8 옛 개인 칸의 아이디도 새로 넣지 않는다", lu);
  const lpol = await call(`/api/ui/vault/items/${legacy.id}`, { ai_policy: "never" });
  ok(lpol.status === 200 && (await S.getItem(legacy.id)).ai_policy === "never", "E8 옛 개인 칸의 권한은 바꿀 수 있다", lpol);
  const lclr = await call(`/api/ui/vault/items/${legacy.id}`, { password: null });
  ok(lclr.status === 200 && (await S.itemValue(legacy.id, "password")) === null, "E8 옛 개인 칸의 값을 지우는 것(null)은 된다", lclr);
  const tp = await call(`/api/ui/vault/items/${team.id}`, { password: "team-pw-2" });
  ok(tp.status === 404 && (await S.itemValue(team.id, "password")) === "team-pw", "E8 팀원이 아닌 사람에게 팀 칸은 없는 것(404) — 값 그대로", tp);

  const rv = await call(`/api/ui/vault/items/${id1}/reveal`, { field: "password" });
  ok(rv.status === 400 && rv.j?.code === "device_item", "E8 컴퓨터 보관 칸 reveal 거절", rv);
  const ed = await call(`/api/ui/vault/items/${id1}`, { password: "new" });
  ok(ed.status === 400 && ed.j?.code === "device_item", "E8 컴퓨터 보관 칸에 서버로 값 넣기 거절", ed);
  ok((await rowOf(id1)).password_enc === null, "E8 그 거절 뒤에도 값 칸은 비어 있다");

  const id2 = uuid();
  const good = signed(meta(id2));
  const tampered = { ...good, meta: { ...good.meta, hosts: ["evil.com"] } };
  ok((await call("/api/ui/vault/local-items", tampered)).status === 403 && (await S.getItem(id2)) === null, "I4 본문을 바꾼 메타는 403 · 칸이 생기지 않는다");
  ok((await call("/api/ui/vault/local-items", good, "bob")).status === 403, "I4 다른 사람이 올린 메타는 403");
  const stale = signed(meta(uuid(), { ts: Date.now() - 6 * 60_000 }));
  ok((await call("/api/ui/vault/local-items", stale)).status === 403, "I4 5분 넘은 서명은 403");
  const put = await call("/api/ui/vault/local-items", good);
  ok(put.status === 200 && put.j?.created === true && put.j?.item?.store === "device", "I4 그 컴퓨터가 서명한 메타는 받는다", put);
  const st = await call("/api/ui/vault/state");
  const seen = st.j?.items?.find((i) => i.id === id2);
  ok(st.status === 200 && seen && seen.username === null && seen.device_label === "앨리스 맥북", "E8 /state — 컴퓨터 보관 칸은 아이디도 없이 · 어느 컴퓨터인지와 함께", seen);
  ok(!JSON.stringify(st.j).includes("team-pw"), "E8 /state 에 값이 실리지 않는다");

  const del = await call(`/api/ui/vault/items/${id2}/delete`, {});
  ok(del.status === 200 && del.j?.ok === true && (await rowOf(id2))?.deleted_at, "I8 화면의 지우기 = 무덤표(행은 남는다)", del);
  const again = await call("/api/ui/vault/local-items", signed(meta(id2, { ts: Date.now() + 1 })));
  ok(again.status === 409 && (await S.getItem(id2)) === null, "I8 지운 칸은 컴퓨터가 다시 올려도 되살아나지 않는다(409)", again);

  await S.revokeDevice("alice", (await S.deviceByKey("alice", idB.key_id)).id, "alice");
  const fromRevoked = await call("/api/ui/vault/local-items", signed(meta(uuid(), { key_id: idB.key_id }), keysB));
  ok(fromRevoked.status === 403, "I4 연결을 끊은 컴퓨터의 메타는 403", fromRevoked);

  // ── 다른 자리가 묻는 것: 이 주소의 로그인이 있나(사람에게 화면을 넘긴 뒤의 저장 안내) ──
  const savedFor = (member, url) => askApp("loginSavedFor", { member, url });
  ok((await savedFor("alice", "https://github.com/login")) === true, "Q1 컴퓨터에만 둔 로그인도 «있다»");
  ok((await savedFor("alice", "https://github.com.evil.io/")) === false && (await savedFor("alice", "https://gitlab.com/")) === false, "Q1 다른 사이트는 «없다»");
  ok((await savedFor("bob", "https://github.com/login")) === false, "Q1 남의 로그인은 세지 않는다");
  await setVaultEnabled(false, "pg-test", "test");
  ok((await savedFor("alice", "https://github.com/login")) === null, "Q1 끈 워크스페이스는 모름(null)");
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
