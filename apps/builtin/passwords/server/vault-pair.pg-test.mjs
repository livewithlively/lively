// 암호 관리(#5918) — 다른 컴퓨터 승인 · 믿는 컴퓨터끼리의 우편의 서버 쪽 PG 통합 테스트. 실제 Postgres 필요(CI pg 잡이 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node apps/builtin/passwords/server/vault-pair.pg-test.mjs
//  원준 2026-12-06 «다른 컴퓨터 접근 … 코드 보고 확인 가능한 방식으로». 서버는 나르기만 한다 — 번호 · 값은 오지 않는다.
//  계산 · 잠그기 규칙은 desktop/main/vault-pair*.test.mjs. 여기는 상태 넘김 · 누가 무엇을 보나 · 끊긴 컴퓨터 · 만료 · 우편함이 SQL 로 그렇게 착지하는지.
//   P1 새 컴퓨터가 부탁 → 다른 컴퓨터의 /state · /mail 에만 «기다림» 이 보인다(부탁한 컴퓨터 자신에게는 아니다)
//   P2 부탁한 컴퓨터는 제 요청을 승인하지 못한다 · 원래 컴퓨터만 offer · 새 컴퓨터만 answer · 서명 없는 요청은 401(본문을 읽기 전) · 403
//   P3 누가 무엇을 보나 — B 는 Y_a · 꾸러미 / A 는 Y_b · 확인값 · 꾸러미는 끝난 뒤 B 만 · finish 뒤 서버에 남지 않는다
//   P4 [아니요](abort) 뒤 · 만료 뒤 · 상대 컴퓨터 연결 끊김 뒤에는 더 나아가지 않는다(410) · 같은 단계를 두 번 못 한다
//   P5 한 시간 10번까지 부탁(11번째 429) · 새 부탁은 같은 컴퓨터의 열린 요청을 끝낸다
//   M1 우편 — 연결된 컴퓨터 앞으로만 쌓인다(끊긴 컴퓨터 앞은 버림) · 보낸 컴퓨터 = 서명한 컴퓨터 · 내 앞으로 온 것만 읽고 지운다
//   M2 꽉 찬 컴퓨터(5000) 앞 것만 빼고 나머지는 쌓인다 · 우편에 서버가 받은 때(at) · 30일 지난 우편은 읽을 때 지운다
//      · 건너뛴 · 지운 컴퓨터는 «우편을 놓침»(/mail behind · /state mail_behind) — 새 컴퓨터로서 꾸러미를 넣으면(finish received) 지운다
//        (꾸러미가 올라온 뒤에 놓친 것은 남긴다) · 연결을 끊으면 그 컴퓨터 앞 우편 · 표시를 지운다
import pg from "pg";
import express from "express";
import { createHash } from "node:crypto";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_vault_pair_5918";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
delete process.env.LIVELY_APP_DDL_DATABASE_URL;
delete process.env.LIVELY_OWNER_DATABASE_URL;
delete process.env.LIVELY_APP_DB_ROLE;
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
  const DV = await import(`${ROOT}desktop/main/vault-device.mjs`);
  const VP = await import(`${ROOT}desktop/main/vault-pair.mjs`);
  await setVaultEnabled(true, "pg-test", "test");

  const memIo = () => { let f = null; return { read: () => f, write: (s) => { f = s; }, encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString(), available: () => true }; };
  const computer = async (member, label) => {
    const keys = DV.createVaultKeys(memIo()), id = keys.identity();
    const dev = await S.addDevice({ member_id: member, key_id: id.key_id, label, enc_pub: id.enc_pub, sign_pub: id.sign_pub });
    return { member, label, keys, id, dev };
  };
  const A = await computer("alice", "앨리스 맥북"), B = await computer("alice", "앨리스 사무실"), C = await computer("alice", "앨리스 집");
  const X = await computer("bob", "밥 맥북");

  const app = express();
  const servers = await loadBuiltinServers();
  mountAppBodies(app, servers);
  app.use(express.json({ limit: "1mb" }));   // 게이트웨이의 전역 상한과 같다
  mountAppRoutes(app, servers, { auth: () => [], user: (req) => (req.headers["x-test-user"] ? { userId: String(req.headers["x-test-user"]), tokenSource: "session" } : undefined) });
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const GW = `http://127.0.0.1:${server.address().port}`;
  /** 그 컴퓨터가 서명한 요청(데스크톱 앱 화면이 하는 것과 같다 — web/v2/vault-api.ts vapi). c = null 이면 서명 없이(웹 브라우저). */
  const call = async (c, path, body, user) => {
    const method = body === undefined ? "GET" : "POST";
    const text = method === "GET" ? "" : JSON.stringify(body);
    const headers = { "content-type": "application/json", "x-test-user": user || (c ? c.member : "alice") };
    if (c) {
      const ts = Date.now();
      const sig = c.keys.signRequest({ method, path: path.replace(/\?.*$/, ""), ts, body_sha: createHash("sha256").update(text).digest("hex") });
      headers["x-lively-vault-sig"] = `${c.id.key_id}.${ts}.${sig}`;
    }
    const r = await fetch(GW + path, { method, headers, body: method === "GET" ? undefined : text });
    return { status: r.status, j: await r.json().catch(() => null) };
  };
  const Y = () => Buffer.alloc(32, 7).toString("base64url");

  // ── P1 ──
  const s1 = await call(B, "/api/ui/vault/pair/start", {});
  ok(s1.status === 200 && s1.j.pair.state === "waiting" && /^vp_/.test(s1.j.pair.id), "P1 새 컴퓨터가 부탁한다", s1);
  const pid = s1.j.pair.id;
  const stA = await call(A, "/api/ui/vault/state");
  const wA = (stA.j.waiting_pairs || []).find((p) => p.id === pid);
  ok(!!wA && wA.new_device?.key_id === B.id.key_id && wA.new_device?.label === "앨리스 사무실" && wA.y_a === undefined, "P1 원래 컴퓨터의 /state 에 «기다림» · 새 컴퓨터 이름 · 열쇠", wA);
  const stB = await call(B, "/api/ui/vault/state");
  ok(!(stB.j.waiting_pairs || []).some((p) => p.id === pid), "P1 부탁한 컴퓨터 자신에게는 보이지 않는다", stB.j.waiting_pairs);
  const stWeb = await call(null, "/api/ui/vault/state");
  ok(stWeb.status === 200 && (stWeb.j.waiting_pairs || []).length === 0, "P1 웹 브라우저(서명 없음)에는 보이지 않는다", stWeb.j?.waiting_pairs);
  const stBob = await call(X, "/api/ui/vault/state");
  ok((stBob.j.waiting_pairs || []).length === 0, "P1 다른 사람에게는 보이지 않는다", stBob.j?.waiting_pairs);
  const mA = await call(A, "/api/ui/vault/mail");
  ok(mA.status === 200 && mA.j.waiting.some((w) => w.id === pid && w.label === "앨리스 사무실") && mA.j.active_keys.includes(B.id.key_id), "P1 /mail 에도 «기다림» 과 연결된 컴퓨터", mA.j);

  // ── P2 ──
  ok((await call(null, "/api/ui/vault/pair/start", {})).status === 401, "P2 서명 없는 요청(웹 브라우저)은 큰 본문을 읽기 전에 401");
  ok((await call(null, `/api/ui/vault/pair/${pid}`)).status === 403, "P2 본문 없는 요청은 서명이 없으면 403");
  ok((await call(B, `/api/ui/vault/pair/${pid}/offer`, { y_a: Y() })).status === 404, "P2 부탁한 컴퓨터는 제 요청을 승인하지 못한다");
  ok((await call(X, `/api/ui/vault/pair/${pid}/offer`, { y_a: Y() })).status === 404, "P2 다른 사람의 컴퓨터는 승인하지 못한다(없는 것과 같다)");
  ok((await call(B, `/api/ui/vault/pair/${pid}/answer`, { y_b: Y(), mac_b: Y() })).status === 410, "P2 승인 전에는 답할 수 없다");
  ok((await call(A, `/api/ui/vault/pair/${pid}/offer`, { y_a: "짧음" })).status === 400, "P2 Y_a 모양");

  // ── P3 — 실제 CPace 로 끝까지 ──
  const code = VP.newCode();
  const cpA = VP.cpace("A", code, VP.channelInfo(A.id, B.id), pid);
  const off = await call(A, `/api/ui/vault/pair/${pid}/offer`, { y_a: cpA.Y });
  ok(off.status === 200 && off.j.pair.state === "offered" && off.j.pair.y_b === undefined, "P3 원래 컴퓨터가 승인 → offered", off);
  ok((await call(C, `/api/ui/vault/pair/${pid}/offer`, { y_a: Y() })).status === 410, "P3 세 번째 컴퓨터는 이미 받은 승인을 다시 승인하지 못한다");
  ok((await call(C, `/api/ui/vault/pair/${pid}`)).status === 404, "P3 세 번째 컴퓨터는 받은 승인을 보지 못한다");
  const rb = await call(B, `/api/ui/vault/pair/${pid}`);
  ok(rb.j.pair.y_a === cpA.Y && rb.j.pair.old_device?.key_id === A.id.key_id && rb.j.pair.old_device?.label === "앨리스 맥북", "P3 새 컴퓨터는 Y_a · 원래 컴퓨터 열쇠를 본다", rb.j.pair);
  ok((await call(A, `/api/ui/vault/pair/${pid}/answer`, { y_b: Y(), mac_b: Y() })).status === 404, "P3 원래 컴퓨터는 답하지 못한다");
  const cpB = VP.cpace("B", code, VP.channelInfo(rb.j.pair.old_device, B.id), pid);
  const kB = cpB.finish(rb.j.pair.y_a);
  const an = await call(B, `/api/ui/vault/pair/${pid}/answer`, { y_b: cpB.Y, mac_b: kB.macB() });
  ok(an.status === 200 && an.j.pair.state === "answered" && an.j.pair.y_b === undefined && an.j.pair.mac_b === undefined, "P3 새 컴퓨터가 답 → answered(새 컴퓨터는 Y_b 를 다시 받지 않는다)", an.j);
  ok((await call(B, `/api/ui/vault/pair/${pid}/answer`, { y_b: cpB.Y, mac_b: kB.macB() })).status === 410, "P4 같은 단계를 두 번 못 한다");
  const ra = await call(A, `/api/ui/vault/pair/${pid}`);
  const kA = cpA.finish(ra.j.pair.y_b);
  ok(ra.j.pair.y_b === cpB.Y && kA.checkMacB(ra.j.pair.mac_b), "P3 원래 컴퓨터는 Y_b · 확인값을 받아 번호가 맞음을 안다", ra.j.pair);
  const box = VP.sealBundle(kA.bundleKey, pid, { v: 1, items: [], tombs: {}, peers: [] });
  ok((await call(A, `/api/ui/vault/pair/${pid}/bundle`, { bundle: { v: 1, iv: "!!", ct: "x", tag: "y" } })).status === 400, "P3 꾸러미 모양");
  ok((await call(A, `/api/ui/vault/pair/${pid}/bundle`, { bundle: { v: 1, iv: "!!", ct: "x".repeat(1_500_000), tag: "y" } })).status === 400, "P3 1MB 를 넘는 본문도 라우트까지 온다(413 이 아니다)");
  ok((await call(B, `/api/ui/vault/pair/${pid}/bundle`, { bundle: box })).status === 404, "P3 새 컴퓨터는 꾸러미를 올리지 못한다");
  const bd = await call(A, `/api/ui/vault/pair/${pid}/bundle`, { bundle: box });
  ok(bd.status === 200, "P3 원래 컴퓨터가 꾸러미를 올린다", bd);
  const ra2 = await call(A, `/api/ui/vault/pair/${pid}`);
  ok(ra2.j.pair.state === "done" && ra2.j.pair.bundle === undefined, "P3 원래 컴퓨터는 꾸러미를 다시 받지 않는다", ra2.j.pair);
  const rb2 = await call(B, `/api/ui/vault/pair/${pid}`);
  ok(rb2.j.pair.state === "done" && JSON.stringify(VP.openBundle(kB.bundleKey, pid, rb2.j.pair.bundle)) === JSON.stringify({ v: 1, items: [], tombs: {}, peers: [] }), "P3 새 컴퓨터가 꾸러미를 받아 연다", rb2.j.pair);
  ok((await call(B, `/api/ui/vault/pair/${pid}/finish`, {})).status === 200, "P3 finish");
  const row = (await itemsPool.query(`SELECT bundle, state FROM vault_pair WHERE id=$1`, [pid])).rows[0];
  ok(row.bundle === null && row.state === "done", "P3 finish 뒤 서버에 꾸러미가 남지 않는다", row);

  // ── P4 ──
  const s2 = (await call(B, "/api/ui/vault/pair/start", {})).j.pair.id;
  ok((await call(A, `/api/ui/vault/pair/${s2}/abort`, { reason: "원래 컴퓨터에서 [아니요]" })).status === 200, "P4 원래 컴퓨터의 [아니요]");
  const ab = await call(B, `/api/ui/vault/pair/${s2}`);
  ok(ab.j.pair.state === "aborted" && ab.j.pair.reason === "원래 컴퓨터에서 [아니요]", "P4 새 컴퓨터는 «멈춤» 과 까닭을 본다", ab.j.pair);
  ok((await call(A, `/api/ui/vault/pair/${s2}/offer`, { y_a: Y() })).status === 410, "P4 멈춘 승인은 더 나아가지 않는다");
  const s3 = (await call(B, "/api/ui/vault/pair/start", {})).j.pair.id;
  await itemsPool.query(`UPDATE vault_pair SET expires_at = now() - interval '1 second' WHERE id=$1`, [s3]);
  ok((await call(B, `/api/ui/vault/pair/${s3}`)).j.pair.state === "expired", "P4 10분이 지나면 expired 로 보인다");
  ok((await call(A, `/api/ui/vault/pair/${s3}/offer`, { y_a: Y() })).status === 410, "P4 만료 뒤에는 승인하지 못한다");
  ok(!((await call(A, "/api/ui/vault/state")).j.waiting_pairs || []).some((p) => p.id === s3), "P4 만료된 요청은 «기다림» 에서 빠진다");
  const s4 = (await call(B, "/api/ui/vault/pair/start", {})).j.pair.id;
  await call(A, `/api/ui/vault/pair/${s4}/offer`, { y_a: Y() });
  await S.revokeDevice("alice", A.dev.id, "alice");
  ok((await call(B, `/api/ui/vault/pair/${s4}/answer`, { y_b: Y(), mac_b: Y() })).status === 410, "P4 원래 컴퓨터 연결이 끊기면 더 나아가지 않는다");
  ok((await call(A, "/api/ui/vault/mail")).status === 403, "P4 연결이 끊긴 컴퓨터는 우편함도 못 본다");

  // ── P5 ──
  const s5 = (await call(C, "/api/ui/vault/pair/start", {})).j.pair.id;
  const s6 = (await call(C, "/api/ui/vault/pair/start", {})).j.pair.id;
  const r5 = (await itemsPool.query(`SELECT state, reason FROM vault_pair WHERE id=$1`, [s5])).rows[0];
  ok(r5.state === "aborted" && s6 !== s5, "P5 새 부탁은 같은 컴퓨터의 열린 요청을 끝낸다", r5);
  const n = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_pair WHERE member_id='alice' AND created_at > now() - interval '1 hour'`)).rows[0].n);
  for (let i = n; i < 10; i++) await call(C, "/api/ui/vault/pair/start", {});
  ok((await call(C, "/api/ui/vault/pair/start", {})).status === 429, "P5 한 시간 10번 넘으면 429");

  // ── M1 ──
  const from = (c) => ({ key_id: c.id.key_id, signText: (s) => c.keys.signMail(s) });
  const toC = VP.sealMail(C.id, from(B), { op: "put", item: { id: "vi_x" } });
  const toA = VP.sealMail(A.id, from(B), { op: "put" });   // A 는 끊겼다
  const pm = await call(B, "/api/ui/vault/mail", { boxes: [toC, toA] });
  ok(pm.status === 200 && pm.j.posted === 1, "M1 연결된 컴퓨터 앞으로만 쌓인다(끊긴 컴퓨터 앞은 버림)", pm);
  ok((await call(C, "/api/ui/vault/mail", { boxes: [toC] })).status === 400, "M1 보낸 컴퓨터(from)는 서명한 컴퓨터여야 한다");
  ok((await call(B, "/api/ui/vault/mail", { boxes: [VP.sealMail(B.id, from(B), {})] })).status === 400, "M1 자기 앞으로는 보내지 않는다");
  ok((await call(X, "/api/ui/vault/mail", { boxes: [VP.sealMail(C.id, from(X), {})] })).j.posted === 0, "M1 다른 사람의 컴퓨터 앞으로는 쌓이지 않는다");
  const rcB = await call(B, "/api/ui/vault/mail");
  ok(rcB.j.mail.length === 0, "M1 남의 앞 우편은 읽지 못한다", rcB.j.mail);
  const rcC = await call(C, "/api/ui/vault/mail");
  ok(rcC.j.mail.length === 1 && rcC.j.mail[0].box.from === B.id.key_id && rcC.j.mail[0].box.sig === toC.sig, "M1 받는 컴퓨터는 그대로 받는다(서버는 열지 못한다)", rcC.j.mail);
  const mid = rcC.j.mail[0].id;
  ok((await call(B, "/api/ui/vault/mail/ack", { ids: [mid] })).j.acked === 0, "M1 남의 우편은 지우지 못한다");
  ok((await call(C, "/api/ui/vault/mail/ack", { ids: [mid] })).j.acked === 1, "M1 받은 컴퓨터가 지운다");
  ok((await call(C, "/api/ui/vault/mail/ack", { ids: ["vm_bad"] })).status === 400, "M1 우편 번호 모양");

  // ── M2 ──
  const Dd = await computer("alice", "앨리스 노트북");
  await itemsPool.query(`INSERT INTO vault_mail(id, member_id, to_key, from_key, box) SELECT 'vm_fill_' || g, 'alice', $1, $2, '{}'::jsonb FROM generate_series(1, 5000) g`, [C.id.key_id, B.id.key_id]);
  await itemsPool.query(`INSERT INTO vault_mail(id, member_id, to_key, from_key, box, created_at) VALUES ('vm_old_ttl', 'alice', $1, $2, '{}'::jsonb, now() - interval '31 days')`, [Dd.id.key_id, B.id.key_id]);
  const pm2 = await call(B, "/api/ui/vault/mail", { boxes: [VP.sealMail(C.id, from(B), { op: "put" }), VP.sealMail(Dd.id, from(B), { op: "put" })] });
  ok(pm2.status === 200 && pm2.j.posted === 1 && pm2.j.skipped === 1, "M2 꽉 찬 컴퓨터 앞 것만 빼고 나머지는 쌓인다(한 대 때문에 다 막히지 않는다)", pm2);
  const rd = await call(Dd, "/api/ui/vault/mail");
  const at0 = Date.parse(String(rd.j.mail?.[0]?.at));
  ok(rd.status === 200 && rd.j.mail.length === 1 && Math.abs(Date.now() - at0) < 120_000, "M2 우편에 서버가 받은 때(at)", rd.j);
  const left = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_mail WHERE id='vm_old_ttl'`)).rows[0].n);
  ok(left === 0, "M2 30일 지난 우편은 읽을 때 지운다");
  ok(rd.j.behind === true, "M2 30일 지나 지운 컴퓨터는 «우편을 놓침»", rd.j.behind);
  const rcFull = await call(C, "/api/ui/vault/mail");
  ok(rcFull.j.behind === true && (await call(C, "/api/ui/vault/state")).j.mail_behind === true, "M2 건너뛴 컴퓨터는 «우편을 놓침»(/mail · /state)", rcFull.j.behind);
  ok((await call(B, "/api/ui/vault/mail")).j.behind === false && (await call(B, "/api/ui/vault/state")).j.mail_behind === false, "M2 놓치지 않은 컴퓨터는 아니다");
  ok((await call(null, "/api/ui/vault/state")).j.mail_behind === false, "M2 웹 브라우저(서명 없음)에는 없다");
  //  Dd 가 새 컴퓨터로서 B 의 승인을 끝까지 받으면 지운다 — 꾸러미 없이 finish 만(received)으로는 지우지 않는다
  await itemsPool.query(`UPDATE vault_pair SET created_at = now() - interval '2 hours' WHERE member_id='alice'`);   // P5 가 채운 한 시간 10번을 비운다
  const g1 = (await call(Dd, "/api/ui/vault/pair/start", {})).j.pair.id;
  ok((await call(Dd, `/api/ui/vault/pair/${g1}/finish`, { received: true })).status === 200 && (await call(Dd, "/api/ui/vault/mail")).j.behind === true, "M2 끝나지 않은 승인의 finish 로는 지우지 않는다");
  const gc = VP.newCode();
  const gA = VP.cpace("A", gc, VP.channelInfo(B.id, Dd.id), g1);
  await call(B, `/api/ui/vault/pair/${g1}/offer`, { y_a: gA.Y });
  const gB = VP.cpace("B", gc, VP.channelInfo(B.id, Dd.id), g1);
  const gk = gB.finish(gA.Y);
  await call(Dd, `/api/ui/vault/pair/${g1}/answer`, { y_b: gB.Y, mac_b: gk.macB() });
  const gkA = gA.finish(gB.Y);
  await call(B, `/api/ui/vault/pair/${g1}/bundle`, { bundle: VP.sealBundle(gkA.bundleKey, g1, { v: 1, items: [], tombs: {}, peers: [] }) });
  ok((await call(Dd, `/api/ui/vault/pair/${g1}/finish`, {})).status === 200 && (await call(Dd, "/api/ui/vault/mail")).j.behind === true, "M2 received 없이 끝내면(못 넣음) 지우지 않는다");
  ok((await call(Dd, `/api/ui/vault/pair/${g1}/finish`, { received: true })).status === 200 && (await call(Dd, "/api/ui/vault/mail")).j.behind === false, "M2 꾸러미를 넣으면(finish received) «우편을 놓침» 을 지운다");
  await itemsPool.query(`INSERT INTO vault_mail_gap(member_id, to_key, since) VALUES ('alice', $1, now() + interval '1 minute')`, [Dd.id.key_id]);
  ok((await call(Dd, `/api/ui/vault/pair/${g1}/finish`, { received: true })).status === 200 && (await call(Dd, "/api/ui/vault/mail")).j.behind === true, "M2 꾸러미가 올라온 뒤에 놓친 것은 그 꾸러미로 지우지 않는다");
  await S.revokeDevice("alice", C.dev.id, "alice");
  const cLeft = (await itemsPool.query(`SELECT (SELECT count(*)::int FROM vault_mail WHERE member_id='alice' AND to_key=$1) AS m, (SELECT count(*)::int FROM vault_mail_gap WHERE member_id='alice' AND to_key=$1) AS g`, [C.id.key_id])).rows[0];
  ok(cLeft.m === 0 && cLeft.g === 0, "M2 연결을 끊으면 그 컴퓨터 앞 우편 · 표시를 지운다", cLeft);
} catch (err) {
  fail++;
  console.error(err);
} finally {
  if (server) await new Promise((r) => server.close(r));
  try { const { itemsPool } = await import(`${D}/db/client.js`); await itemsPool.end(); } catch { /* noop */ }
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => undefined);
  await su.end();
}
console.log(`\nvault-pair pg: ${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
