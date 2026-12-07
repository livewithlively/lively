// 바깥 계정으로 구성원 찾기(org_member_by_identity) PG 통합 시험 — **실제 Postgres 필요**(CI 의 pg 잡이 run-tests --pg 로 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/capabilities/delivery/member-by-identity.pg-test.mjs
//
// 왜 이 계층인가: «확인된 신원 · 활성 구성원 · 정확히 한 명» 은 신원 표(person_identity)와 구성원 표를 겹쳐 읽는 DB 의 사실이고, 앱 주체가 부를 수
//  있는가는 진짜 문(능력 REST 의 scope 문 · 앱 도구 게이트)에서 갈린다. 그래서 신원은 실제 저장 길(upsertMember 의 identities)로 잇고, 앱은
//  진짜 게이트웨이 REST(registerWebUi · 앱 서버 토큰 · 서명된 사람 신원)에 앱 서버처럼 부른다.
//
//  엣지 표:
//   M1 확인된 신원 · 활성 구성원 한 명            → member {id, display_name}
//   M2 신원 표에 없는 바깥 id                     → null
//   M3 같은 바깥 id 에 구성원이 둘                → null(누구인지 고르지 않는다 — 다른 워크스페이스에 남은 짝이 이 워크스페이스의 구성원 id 와 겹친 경우)
//   M4 비활성 구성원                              → null
//   M5 확인 안 된 신원(proposed)                  → null
//   M6 system 이 다르면                           → null(같은 바깥 id 라도)
//   M7 입력 차례 그대로 · 같은 id 를 두 번 적으면 두 번 답한다 · REST 의 쉼표 글
//   M8 돌려주는 것은 id · 표시 이름뿐             → 이메일 · 다른 신원 · 권한이 응답 어디에도 없다
//   M9 instance — 적힌 신원은 같을 때만 · 안 적힌 신원은 그대로 · 안 주면 가르지 않는다
//   V1 50개는 받고 51개는 거절(400) · 빈 목록 · system 없음 · 글이 아닌 값 → 400(질의 전에)
//   A1 비관리자(권한 하나도 없는 구성원) — 능력 판정 통과 · REST 200
//   A2 앱 주체(앱 서버 토큰 + 서명된 사람 신원) — 동의한 도구에 있으면 200 · 없으면 403 «앱 권한 밖»
//   A3 로그인 없이 → 401
//   B1 다리의 실행자 찾기(resolveActor)가 같은 규칙으로 답한다 — 한 명이면 그 구성원 · 둘 · 비활성 · 확인 안 됨이면 «구성원 매핑 없음»
import "../../../scripts/test-apps-root.mjs";   // 앱 폴더 자리를 임시 폴더로(실제 ~/apps 를 건드리지 않게)
import pg from "pg";
import http from "node:http";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_member_by_identity";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "PUBLIC_URL"]) delete process.env[k];

const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const ID = await import(`${D}/apps/app-identity.js`);
const KEY = ID.ed25519FromSeed(Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex"));
process.env.LIVELY_APP_IDENTITY_PUBKEYS = JSON.stringify({ "test-1": KEY.publicKeyB64 });

const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const express = (await import("express")).default;
const { registerWebUi } = await import(`${D}/web.js`);
const { BearerVerifier } = await import(`${D}/auth/bearer.js`);
const { registry, capAllowed, capMutates } = await import(`${D}/capabilities/index.js`);
const { MEMBER_BY_IDENTITY_MAX } = await import(`${D}/capabilities/delivery/members.js`);
const { upsertMember, membersByIdentity } = await import(`${D}/org/store/members.js`);
const { upsertApp, upsertGrant } = await import(`${D}/org/store/apps.js`);
const { mintToken } = await import(`${D}/org/store/tokens.js`);
const { mintAppServerToken } = await import(`${D}/apps/app-server-auth.js`);
const { _clearAppToolCache } = await import(`${D}/apps/principal.js`);
const { resolveActor } = await import(`${D}/org/bridge/core.js`);
const { itemsPool } = await import(`${D}/db/client.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const J = (x) => JSON.stringify(x);
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
const SINGLE = "00000000-0000-0000-0000-000000000000";
const OTHER_WS = "11111111-2222-4333-8444-555555555555";   // 다른 워크스페이스 — 접기가 남긴 짝을 흉내 낸다
const nowS = () => Math.floor(Date.now() / 1000);
const identity = (sub, app) => ID.signAppIdentity({ ws: SINGLE, app, var: "pub", sub, name: sub, iat: nowS(), exp: nowS() + 600 }, KEY.privateKey, "test-1");
const servers = [];
const listen = (app) => new Promise((resolve) => { const s = http.createServer(app); servers.push(s); s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${s.address().port}`)); });

//  시험 값 — 다른 시험과 겹치지 않게 머리말을 붙인다(한 DB 를 같이 쓰는 로컬 실행에서도 서로 안 밟게).
const P = "pgt-mbi-";
const U = (x) => `U0PGTMBI${x}`;
const SYS = "slack";
const cap = registry.get("org_member_by_identity");
const nobody = { userId: `${P}guest`, email: "", scopes: [], projects: ["*"] };
const call = (input, user = nobody) => cap.handler(input, user, { source: "mcp" });
const memberOf = async (ext, extra = {}) => (await call({ system: SYS, external_ids: [ext], ...extra })).matches[0].member;

try {
  chk("W0 배선 — 능력이 등록돼 있다(로그인만 · 조회 · MCP · GET /api/ui/org/member/by-identity)",
    !!cap && cap.scope === null && cap.expose.mcp === true && capMutates(cap) === false
      && J(cap.expose.rest.map((m) => `${m.method} ${m.paths.join(",")}`)) === J(["GET /api/ui/org/member/by-identity"]), J(cap && { scope: cap.scope, mcp: cap.expose.mcp }));

  // ── 사람 · 신원 — 관리자가 구성원 화면에서 잇는 길 그대로(upsertMember 의 identities → person_identity confirmed) ──
  await upsertMember({ id: `${P}alice`, display_name: "앨리스", email: "pgt-mbi-alice@x.invalid", state: "active", scopes: ["memory"],
    identities: [{ system: SYS, external_id: U("ALICE") }, { system: "clickup", external_id: "pgt-mbi-cu-alice", email: "pgt-mbi-alice@cu.invalid" }] }, "pgt");
  await upsertMember({ id: `${P}bob`, display_name: "밥", state: "active", scopes: ["memory"], identities: [{ system: SYS, external_id: U("BOB"), instance: "T0PGTONE" }] }, "pgt");
  await upsertMember({ id: `${P}carol`, display_name: "캐롤", state: "active", scopes: ["memory"], identities: [{ system: SYS, external_id: U("DUP") }] }, "pgt");
  await upsertMember({ id: `${P}dave`, display_name: "데이브", state: "active", scopes: ["memory"], identities: [{ system: SYS, external_id: U("DAVE") }] }, "pgt");
  await upsertMember({ id: `${P}dave`, state: "inactive" }, "pgt");
  await upsertMember({ id: `${P}erin`, display_name: "에린", state: "active", scopes: ["memory"] }, "pgt");
  await upsertMember({ id: `${P}guest`, display_name: "권한 없는 사람", state: "active", scopes: [] }, "pgt");
  await upsertMember({ id: `${P}admin`, display_name: "관리자", state: "active", scopes: ["admin", "memory"] }, "pgt");
  //  확인 안 된 신원 — 수집기가 본 사람을 구성원으로 «제안» 만 한 행(관리자가 확인하기 전).
  await itemsPool.query(`INSERT INTO person(id, display_name, kind) VALUES($1,'에린','human') ON CONFLICT DO NOTHING`, [`${P}erin`]);
  await itemsPool.query(`INSERT INTO person_identity(person_id, system, external_id, origin, state) VALUES($1,$2,$3,'observed','proposed')`, [`${P}erin`, SYS, U("PROP")]);
  //  같은 바깥 id 에 구성원이 둘 — 한 워크스페이스 안에서는 (system, external_id)가 하나뿐이라, 다른 워크스페이스에 남은 짝이 이 워크스페이스의
  //   구성원 id(밥)와 겹친 경우에만 생긴다. 캐롤의 신원 U…DUP 가 그 짝과 같은 바깥 id 다.
  await itemsPool.query(`INSERT INTO person(tenant_id, id, display_name, kind) VALUES($1,$2,'남은 짝','human')`, [OTHER_WS, `${P}bob`]);
  await itemsPool.query(`INSERT INTO person_identity(tenant_id, person_id, system, external_id, origin, state) VALUES($1,$2,$3,$4,'manual','confirmed')`, [OTHER_WS, `${P}bob`, SYS, U("DUP")]);

  // ── M 규칙 ──
  const m1 = await call({ system: SYS, external_ids: [U("ALICE")] });
  chk("M1 확인된 신원 · 활성 구성원 한 명 → 그 구성원의 id 와 표시 이름",
    J(m1) === J({ system: SYS, matches: [{ external_id: U("ALICE"), member: { id: `${P}alice`, display_name: "앨리스" } }] }), J(m1));
  chk("M2 신원 표에 없는 바깥 id → null", (await memberOf(U("NOBODY"))) === null);
  const dupRows = (await itemsPool.query(
    `SELECT DISTINCT om.id FROM person_identity pi JOIN org_member om ON om.id = pi.person_id WHERE pi.system=$1 AND pi.external_id=$2 AND pi.state='confirmed' AND om.state='active' ORDER BY 1`, [SYS, U("DUP")])).rows.map((r) => r.id);
  chk("M3a 배선 — 같은 바깥 id 에 활성 구성원 둘이 실제로 걸려 있다(캐롤 · 밥)", J(dupRows) === J([`${P}bob`, `${P}carol`]), J(dupRows));
  chk("M3 같은 바깥 id 에 구성원이 둘 → null(고르지 않는다)", (await memberOf(U("DUP"))) === null);
  chk("M4 비활성 구성원 → null", (await memberOf(U("DAVE"))) === null);
  chk("M5 확인 안 된 신원(proposed) → null", (await memberOf(U("PROP"))) === null);
  chk("M6 system 이 다르면 같은 바깥 id 라도 null", (await call({ system: "clickup", external_ids: [U("ALICE")] })).matches[0].member === null
    && (await call({ system: "clickup", external_ids: ["pgt-mbi-cu-alice"] })).matches[0].member?.id === `${P}alice`);

  const order = [U("DAVE"), U("BOB"), U("NOBODY"), U("ALICE"), U("BOB"), U("DUP"), U("PROP")];
  const m7 = await call({ system: SYS, external_ids: order });
  chk("M7 입력 차례 그대로 · 같은 id 를 두 번 적으면 두 번 답한다",
    J(m7.matches.map((x) => x.external_id)) === J(order)
      && J(m7.matches.map((x) => x.member?.id ?? null)) === J([null, `${P}bob`, null, `${P}alice`, `${P}bob`, null, null]), J(m7));
  const m7b = await call({ system: ` ${SYS} `, external_ids: ` ${U("BOB")}, ${U("ALICE")},, ` });
  chk("M7b 쉼표로 이은 글(REST 꼴)도 받는다 — 빈 조각 · 앞뒤 공백은 버린다",
    m7b.system === SYS && J(m7b.matches.map((x) => [x.external_id, x.member?.id ?? null])) === J([[U("BOB"), `${P}bob`], [U("ALICE"), `${P}alice`]]), J(m7b));

  const flat = J(m7);
  chk("M8 돌려주는 것은 id · 표시 이름뿐 — 응답의 열쇠가 정해진 것뿐이고 이메일 · 다른 신원이 어디에도 없다",
    J(Object.keys(m1).sort()) === J(["matches", "system"]) && m7.matches.every((x) => J(Object.keys(x).sort()) === J(["external_id", "member"])
      && (x.member === null || J(Object.keys(x.member).sort()) === J(["display_name", "id"])))
      && !/x\.invalid|cu\.invalid|pgt-mbi-cu-alice|scopes|identities|email/.test(flat), flat);

  chk("M9a instance 를 안 주면 가르지 않는다 — instance 가 적힌 신원도 찾는다", (await memberOf(U("BOB")))?.id === `${P}bob`);
  chk("M9b instance 가 적힌 신원은 같은 instance 일 때만", (await memberOf(U("BOB"), { instance: "T0PGTONE" }))?.id === `${P}bob`
    && (await memberOf(U("BOB"), { instance: "T0PGTTWO" })) === null);
  chk("M9c instance 가 안 적힌 신원은 어느 instance 를 줘도 그대로 찾는다", (await memberOf(U("ALICE"), { instance: "T0PGTTWO" }))?.id === `${P}alice`);

  // ── V 입력 검사 — 질의 전에 막는다 ──
  const many = (n) => Array.from({ length: n }, (_, i) => U(`N${i}`));
  const v50 = await call({ system: SYS, external_ids: [...many(MEMBER_BY_IDENTITY_MAX - 1), U("ALICE")] });
  chk("V1a 50개는 받는다 — 마지막 것까지 답한다", MEMBER_BY_IDENTITY_MAX === 50 && v50.matches.length === 50 && v50.matches[49].member?.id === `${P}alice`, J(v50.matches.length));
  const v51 = await errOf(call({ system: SYS, external_ids: many(51) }));
  chk("V1b 51개는 거절(400)", v51?.status === 400 && /50개까지/.test(v51?.message ?? ""), J({ s: v51?.status, m: v51?.message }));
  const v51s = await errOf(call({ system: SYS, external_ids: many(51).join(",") }));
  chk("V1c 쉼표 글로 51개도 거절(400)", v51s?.status === 400, J({ s: v51s?.status, m: v51s?.message }));
  for (const [name, input] of [["빈 배열", { system: SYS, external_ids: [] }], ["빈 글", { system: SYS, external_ids: " , " }], ["external_ids 없음", { system: SYS }],
    ["system 없음", { external_ids: [U("ALICE")] }], ["system 빈 글", { system: "  ", external_ids: [U("ALICE")] }], ["글이 아닌 id", { system: SYS, external_ids: [42] }],
    ["글이 아닌 system", { system: 7, external_ids: [U("ALICE")] }], ["글이 아닌 instance", { system: SYS, external_ids: [U("ALICE")], instance: 3 }]]) {
    const e = await errOf(call(input));
    chk(`V2 ${name} → 400`, e?.status === 400, J({ s: e?.status, m: e?.message }));
  }
  const zin = (await import("zod")).z.object(cap.input);
  chk("V3 MCP 입력 스키마도 같은 상한이다 — 50개 통과 · 51개 · 0개 거절 · instance 는 생략할 수 있다",
    zin.safeParse({ system: SYS, external_ids: many(50) }).success && !zin.safeParse({ system: SYS, external_ids: many(51) }).success
      && !zin.safeParse({ system: SYS, external_ids: [] }).success && zin.safeParse({ system: SYS, external_ids: [U("A")], instance: "T" }).success);

  // ── A 누가 부를 수 있나 — 진짜 문(REST) ──
  chk("A1a 권한이 하나도 없는 구성원도 능력 판정을 통과한다(로그인만)", capAllowed(nobody, cap) === true);
  //  앱 — 한 앱은 이 도구에 동의를 받았고(yes), 다른 앱은 다른 도구만 받았다(no). 매니페스트는 파서가 판정에 쓰지 않는 꼴(다리 시험과 같은 방식).
  for (const [id, tools] of [[`${P}yes`, ["org_member_by_identity"]], [`${P}no`, ["store_tables"]]]) {
    await upsertApp({ id, title: id, version: "1.0.0", manifest: { id, web: { server: {} }, permissions: { tools } }, source: { kind: "inline" }, content_hash: `h-${id}`, status: "active", enabled: true });
    await upsertGrant(id, `${P}guest`, [], tools);
  }
  _clearAppToolCache();
  const gw = express();
  gw.use(express.json({ limit: "1mb" }));
  registerWebUi(gw, new BearerVerifier());
  const GW = await listen(gw);
  const get = async (path, headers = {}) => { const r = await fetch(GW + path, { headers }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const PATH = `/api/ui/org/member/by-identity?system=${SYS}&external_ids=${U("ALICE")},${U("DAVE")},${U("BOB")}`;
  const WANT = J({ system: SYS, matches: [{ external_id: U("ALICE"), member: { id: `${P}alice`, display_name: "앨리스" } }, { external_id: U("DAVE"), member: null },
    { external_id: U("BOB"), member: { id: `${P}bob`, display_name: "밥" } }] });

  const guestTok = (await mintToken({ userId: `${P}guest`, memberId: `${P}guest`, scopes: [], label: "pgt-mbi" }, "pgt", "pgt")).token;
  const a1 = await get(PATH, { authorization: `Bearer ${guestTok}` });
  chk("A1 비관리자(권한 없는 구성원)의 토큰으로 REST 200 — 쉼표 글 그대로", a1.status === 200 && J(a1.body) === WANT, J(a1));
  const a1b = await get(`/api/ui/org/member/by-identity?system=${SYS}&external_ids=${U("ALICE")}&external_ids=${U("BOB")}&instance=T0PGTTWO`, { authorization: `Bearer ${guestTok}` });
  chk("A1b 같은 이름을 여러 번 적은 꼴 + instance — 앨리스는 그대로 · 밥은 instance 가 달라 null",
    a1b.status === 200 && J(a1b.body?.matches?.map((x) => x.member?.id ?? null)) === J([`${P}alice`, null]), J(a1b));
  const members = await get(`/api/ui/org/members`, { authorization: `Bearer ${guestTok}` });
  chk("A1c 견줌 — 같은 사람에게 명부(org_members)는 신원을 가린다(그래서 이 능력이 필요하다)",
    members.status === 200 && members.body?.members?.find((m) => m.id === `${P}alice`)?.identities?.length === 0, J(members.status));

  const { token: yesTok } = await mintAppServerToken(`${P}yes`, `${P}admin`);
  const { token: noTok } = await mintAppServerToken(`${P}no`, `${P}admin`);
  const a2 = await get(PATH, { authorization: `Bearer ${yesTok}`, "x-lively-identity": identity(`${P}guest`, `${P}yes`) });
  chk("A2 앱 주체(앱 서버 토큰 + 서명된 사람 신원) — 동의한 도구에 있으면 200 · 같은 답", a2.status === 200 && J(a2.body) === WANT, J(a2));
  const a2b = await get(PATH, { authorization: `Bearer ${noTok}`, "x-lively-identity": identity(`${P}guest`, `${P}no`) });
  chk("A2b 앱 주체 — 동의한 도구에 없으면 403 «앱 권한 밖»(로그인만인 능력이어도 앱은 선언 · 동의가 있어야 한다)",
    a2b.status === 403 && /앱 권한 밖/.test(a2b.body?.error ?? ""), J(a2b));
  const a2c = await get(PATH, { authorization: `Bearer ${yesTok}` });
  chk("A2c 앱 서버 토큰만(사람 신원 없이)으로는 못 부른다", a2c.status === 401 || a2c.status === 403, J(a2c));
  const a3 = await get(PATH);
  chk("A3 로그인 없이 → 401", a3.status === 401, J(a3));
  const v51r = await get(`/api/ui/org/member/by-identity?system=${SYS}&external_ids=${many(51).join(",")}`, { authorization: `Bearer ${guestTok}` });
  chk("V1d REST 로 51개 → 400", v51r.status === 400 && /50개까지/.test(v51r.body?.error ?? ""), J(v51r));

  // ── B 다리의 실행자 찾기가 같은 질의를 쓴다 ──
  const actorOf = (ext) => resolveActor({ bridge: { run_as: null }, hooks: { identitySystem: () => SYS } }, { verdict: { actor: { kind: "member", external_id: ext, type: "user" } } });
  const b1 = await actorOf(U("ALICE"));
  chk("B1 다리 — 한 명이면 그 구성원(via identity)", b1.member === `${P}alice` && b1.via === "identity", J(b1));
  const b2 = await Promise.all([U("DUP"), U("DAVE"), U("PROP"), U("NOBODY")].map(actorOf));
  chk("B2 다리 — 둘 · 비활성 · 확인 안 됨 · 없음은 «구성원 매핑 없음»", b2.every((x) => x.error === "구성원 매핑 없음"), J(b2));
  const direct = await membersByIdentity(SYS, [U("ALICE"), U("ALICE"), U("DUP")]);
  chk("B3 공유 질의 — 겹친 입력은 한 번만 묻고 · 둘인 id 는 싣지 않는다", direct.size === 1 && direct.get(U("ALICE"))?.id === `${P}alice`, J([...direct]));
  chk("B4 공유 질의 — 빈 목록은 DB 를 묻지 않고 빈 답", (await membersByIdentity(SYS, [])).size === 0);
} catch (e) {
  fail++;
  console.error("FAIL (예외)", e?.stack ?? e);
} finally {
  for (const s of servers) s.close();
  //  전용 DB 를 지우지만, 한 DB 를 같이 쓰는 로컬 실행(DB 를 따로 못 만드는 Postgres 흉내)에도 흔적이 남지 않게 만든 행을 먼저 지운다.
  for (const sql of [
    `DELETE FROM auth_token WHERE user_id LIKE '${P}%' OR member_id LIKE '${P}%' OR label LIKE 'app-server:${P}%'`,
    `DELETE FROM org_app_grant WHERE app_id LIKE '${P}%'`, `DELETE FROM org_app WHERE id LIKE '${P}%'`,
    `DELETE FROM person_identity WHERE person_id LIKE '${P}%'`, `DELETE FROM person WHERE id LIKE '${P}%'`, `DELETE FROM org_member WHERE id LIKE '${P}%'`,
  ]) await itemsPool.query(sql).catch(() => {});
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\nmember-by-identity: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
