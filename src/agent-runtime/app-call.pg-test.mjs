// 앱 → 앱 호출 PG 통합 시험(#6667) — **실제 Postgres 필요**(node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/agent-runtime/app-call.pg-test.mjs
// 왜 이 계층인가: «이 앱이 선언했고 이 사람이 동의했나» 는 설치된 판 · 동의 행 · 토큰을 겹쳐 읽는 판정이라, 진짜 문(능력 REST · 앱 서버 토큰 · 서명된 사람 신원)에서 재야 앱이 겪는 그대로다.
//  받는 기능만 가짜다(받은 것을 적어 두는 messenger.send). 다른 앱의 동의 · 남의 결과가 새면 이 시험이 빨갛다.
import "../../scripts/test-apps-root.mjs";   // 앱 폴더 자리를 임시 폴더로
import pg from "pg";
import http from "node:http";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = `lively_pgt_app_call_6667_${process.pid}`;
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`CREATE DATABASE ${DB}`);
{ const u = new URL(BASE); u.pathname = "/" + DB; process.env.ITEMS_DATABASE_URL = u.toString(); }
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "PUBLIC_URL"]) delete process.env[k];

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const ID = await import(`${D}/apps/app-identity.js`);
const KEY = ID.ed25519FromSeed(Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex"));
process.env.LIVELY_APP_IDENTITY_PUBKEYS = JSON.stringify({ "test-1": KEY.publicKeyB64 });
await (await import(`${D}/boot/schemas.js`)).initAllSchemas({ quiet: true });
const express = (await import("express")).default;
const { registerWebUi } = await import(`${D}/web.js`);
const { BearerVerifier } = await import(`${D}/auth/bearer.js`);
const { HttpError } = await import(`${D}/http-error.js`);
const { appCapabilities } = await import(`${D}/capabilities/apps.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { mintToken } = await import(`${D}/org/store/tokens.js`);
const { mintAppServerToken } = await import(`${D}/apps/app-server-auth.js`);
const { _clearAppToolCache } = await import(`${D}/apps/principal.js`);
const { registerAppFunction, currentWorkspaceId } = await import(`${D}/agent-runtime/ports.js`);
const { callApp, getAppCall, APP_CALLS_PER_MIN, APP_CALL_LOST_SEC } = await import(`${D}/agent-runtime/app-call.js`);
const { itemsPool } = await import(`${D}/db/client.js`);

let pass = 0, fail = 0;
const J = JSON.stringify;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { for (const t = Date.now(); Date.now() - t < ms;) { const v = await f(); if (v) return v; await sleep(15); } return null; };
const nowS = () => Math.floor(Date.now() / 1000);
const SC = ["memory", "context", "items"], P = (id) => ({ userId: id, email: `${id}@x.invalid`, scopes: id === "admin" ? ["admin", ...SC] : SC, projects: ["*"] });
const cap = (n) => appCapabilities.find((c) => c.name === n).handler;
const install = (id, perms) => cap("org_app_install")({ source: { kind: "inline", files: [{ path: "lively-app.json", content: J({ id, title: id, version: "0.1.0", permissions: { scopes: ["memory"], ...perms } }) }] } }, P("admin"), { source: "mcp" });
const grant = async (who, app, only) => { await cap("me_app_grant")({ app_id: app, ...(only ?? {}) }, P(who), { source: "mcp" }); _clearAppToolCache(); };

//  받는 기능 — 부름마다 받은 것을 적는다. text 로 행동을 고른다.
const got = []; let slow = 0;
const send = { appId: "messenger", capability: "send", title: "메신저로 보내기", sideEffect: true, input: { type: "object", additionalProperties: false, required: ["to", "text"], properties: { to: { type: "string" }, text: { type: "string" }, thread: { type: "string" } } },
  handle: async (ctx, input) => {
    got.push({ ctx, input }); if (slow) await sleep(slow);
    if (input.text === "거절") throw new HttpError(502, "메신저가 받지 않았습니다", { body: { code: "messenger_refused" } });
    if (input.text === "고장") throw new Error("connect ECONNREFUSED 10.0.0.7:5432 비밀");
    return { output: { ok: true, n: got.length } };
  } };
let srv;
try {
  for (const id of ["admin", "alice", "bob"]) await upsertMember({ id, display_name: id, state: "active", scopes: P(id).scopes }, "pgt");
  registerAppFunction(send); registerAppFunction({ ...send, appId: "taken" }); registerAppFunction({ ...send, appId: "crm" });
  await install("crm", { app_calls: ["messenger.send", "taken.send", "crm.send", "messenger.nope"] }); await install("other", { app_calls: ["messenger.send"] });
  await install("plain", { tools: ["app_*"] }); await install("taken", {});
  for (const [who, app] of [["alice", "crm"], ["bob", "crm"], ["alice", "other"], ["alice", "plain"]]) await grant(who, app);
  const token = {}; for (const app of ["crm", "other", "plain"]) token[app] = (await mintAppServerToken(app, "admin")).token;
  const gw = express(); gw.use(express.json({ limit: "1mb" })); registerWebUi(gw, new BearerVerifier());
  srv = http.createServer(gw); await new Promise((r) => srv.listen(0, "127.0.0.1", r)); const GW = `http://127.0.0.1:${srv.address().port}`; process.env.PUBLIC_URL = GW;
  const rest = async (method, path, headers, body) => { const r = await fetch(GW + path, { method, headers: { "content-type": "application/json", ...headers }, ...(body ? { body: J(body) } : {}) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const as = (who, app = "crm") => ({ authorization: `Bearer ${token[app]}`, "x-lively-identity": ID.signAppIdentity({ ws: currentWorkspaceId(), app, var: "pub", sub: who, name: who, iat: nowS(), exp: nowS() + 600 }, KEY.privateKey, "test-1") });
  let seq = 0; const id = () => `req-${++seq}`;
  const call = (who, o = {}, app = "crm") => rest("POST", "/api/ui/app-calls", as(who, app), { app_id: "messenger", capability: "send", input: { to: "bob", text: "안녕" }, request_id: id(), ...o });
  const count = async (rid) => Number((await itemsPool.query(`SELECT count(*) AS n FROM org_app_function_call WHERE request_id=$1`, [rid])).rows[0].n);

  // ── A. 선언 · 동의 ──
  { const n = got.length; const r = await call("alice", {}, "plain"); chk("A1 선언하지 않은 기능은 부르지 못한다(글롭 도구 app_* 를 받은 앱이어도)", r.status === 403 && r.body?.code === "not_declared" && got.length === n, r); }
  { const n = got.length; const before = (await itemsPool.query(`SELECT tools FROM org_app_grant WHERE app_id='crm' AND member_id='bob'`)).rows[0].tools;
    const set = async (tools) => { await itemsPool.query(`UPDATE org_app_grant SET tools=$1::jsonb WHERE app_id='crm' AND member_id='bob'`, [J(tools)]); _clearAppToolCache(); };
    await set(before.filter((t) => t !== "app_call__messenger__send")); const r = await call("bob");
    chk("A2 선언했지만 이 사람이 동의하지 않았으면 부르지 않고 동의할 곳을 준다", r.status === 403 && r.body?.code === "consent_required" && String(r.body?.consent_url).startsWith(`${GW}/ui/#/app-grant/crm`) && got.length === n, r);
    await set(["app_*"]); const g = await call("bob"); chk("A3 도구 글롭으로 받은 동의는 세지 않는다", g.status === 403 && g.body?.code === "consent_required" && got.length === n, g); await set(before); }
  { const r = await call("alice", { request_id: "one", input: { to: "bob", text: "안녕", thread: "1.2" } }); const last = got.at(-1);
    chk("A4 선언하고 동의했으면 부르고, 부른 앱 · 사람 · 워크스페이스는 토큰의 것이다", r.status === 200 && r.body.status === "done" && r.body.output?.ok === true && r.body.error === null && last.ctx.callerAppId === "crm" && last.ctx.requesterMemberId === "alice" && last.ctx.workspaceId === currentWorkspaceId() && last.ctx.callId === r.body.call_id && J(last.input) === J({ to: "bob", text: "안녕", thread: "1.2" }), { r, last });
    // ── B. 한 번만 ──
    const n = got.length; const b = await call("alice", { request_id: "one", input: { thread: "1.2", text: "안녕", to: "bob" } });
    chk("B1 같은 번호로 다시 부르면 다시 보내지 않고 같은 결과를 준다(칸 차례가 달라도 같은 입력)", b.status === 200 && b.body.call_id === r.body.call_id && J(b.body.output) === J(r.body.output) && got.length === n, b);
    const c = await call("alice", { request_id: "one", input: { to: "bob", text: "다른 글" } }); chk("B3 같은 번호로 다른 것을 부르면 거절한다", c.status === 409 && c.body?.code === "request_reused" && got.length === n, c);
    const d = await call("bob", { request_id: "one", input: { to: "bob", text: "안녕", thread: "1.2" } }); chk("B4 같은 앱을 쓰는 다른 사람의 같은 번호는 따로 센다 — 앞 사람의 결과를 받지도, 앞 사람 때문에 막히지도 않는다", d.status === 200 && d.body.status === "done" && d.body.call_id !== r.body.call_id && got.length === n + 1 && got.at(-1).ctx.requesterMemberId === "bob", d);
    const e = await call("alice", { request_id: "one" }, "other"); chk("B5 다른 앱의 같은 번호는 다른 부름이다", e.status === 200 && e.body.call_id !== r.body.call_id && got.length === n + 2 && got.at(-1).ctx.callerAppId === "other", e);
    // ── F1. 조회 ──
    const own = await rest("GET", `/api/ui/app-calls/${r.body.call_id}`, as("alice")); const others = [await rest("GET", `/api/ui/app-calls/${r.body.call_id}`, as("bob")), await rest("GET", `/api/ui/app-calls/${r.body.call_id}`, as("alice", "other")), await rest("GET", "/api/ui/app-calls/a999999", as("alice")), await rest("GET", "/api/ui/app-calls/1%20or%201", as("alice"))];
    chk("F1 부른 앱에서 부른 사람만 결과를 본다", own.status === 200 && own.body.output?.ok === true && others.every((x) => x.status === 404), { own, others: others.map((x) => x.status) }); }
  { slow = 120; const n = got.length; const rs = await Promise.all([1, 2, 3, 4, 5].map(() => call("alice", { request_id: "race" }))); slow = 0; const again = await until(async () => { const x = await call("alice", { request_id: "race" }); return x.body.status === "done" ? x : null; });
    chk("B2 같은 번호가 동시에 다섯 번 와도 한 번만 부른다", rs.every((r) => r.status === 200 && ["done", "running"].includes(r.body.status)) && got.length === n + 1 && new Set(rs.map((r) => r.body.call_id)).size === 1 && !!again && (await count("race")) === 1, rs.map((r) => r.body)); }

  // ── C. 받을 수 없는 부름 — 행도 남지 않는다 ──
  { const n = got.length; const bad = [];
    for (const [why, o, status, code] of [["모르는 기능", { capability: "nope" }, 404, "no_such_function"], ["자기 자신", { app_id: "crm" }, 400, "bad_input"], ["같은 id 로 설치된 앱", { app_id: "taken" }, 409, "name_taken"], ["빠진 칸", { input: { to: "bob" } }, 400, "bad_input"], ["모르는 칸", { input: { to: "bob", text: "x", as: "admin" } }, 400, "bad_input"],
      ["너무 큰 입력", { input: { to: "bob", text: "가".repeat(30_000) } }, 413, "bad_input"], ["빈 번호", { request_id: "" }, 400, "bad_input"], ["번호에 빈칸", { request_id: "a b" }, 400, "bad_input"], ["본문에 부른 사람을 적음", { requester: "admin" }, 400, "bad_input"], ["남의 자리로 통지", { notify_route: "https://evil.example/x" }, 400, "bad_input"]]) {
      const o2 = { request_id: id(), ...o }; const r = await call("alice", o2); if (r.status !== status || r.body?.code !== code || (await count(o2.request_id)) !== 0) bad.push([why, r]);
    }
    chk("C1·C2 모르는 기능 · 자기 자신 · 겹친 id · 틀린 입력은 부르지 않고 흔적도 없다", bad.length === 0 && got.length === n, bad); }

  // ── D. 받는 쪽이 거절 · 고장 ──
  { const n = got.length; const a = await call("alice", { request_id: "no", input: { to: "bob", text: "거절" } }); const b = await call("alice", { request_id: "no", input: { to: "bob", text: "거절" } });
    chk("D1 받는 쪽의 거절은 그 까닭으로 돌려주고, 같은 번호로는 다시 부르지 않는다", a.status === 200 && a.body.status === "failed" && a.body.error?.code === "messenger_refused" && a.body.output === null && J(a.body) === J(b.body) && got.length === n + 1, { a, b });
    const c = await call("alice", { input: { to: "bob", text: "고장" } }); chk("D2 받는 쪽이 그냥 던지면 안쪽 글을 밖에 내지 않는다", c.body.status === "failed" && c.body.error?.code === "failed" && !/ECONN|10\.0|비밀/.test(J(c.body)), c); }

  // ── E. 오래 걸림 · 멈춤 — 기다리는 시간을 짧게 두고 코어를 직접 부른다 ──
  { const told = []; const who = { appId: "crm", memberId: "alice", workspaceId: currentWorkspaceId() }; const go = (requestId, o = {}) => callApp(who, { appId: "messenger", capability: "send", input: { to: "bob", text: o.text ?? "느림" }, requestId, notifyRoute: o.route ?? "/api/hooks/sent" }, { find: () => send, shadowed: async () => false, assertAllowed: async () => undefined, notify: async (route, view) => { told.push([route, view]); }, waitMs: o.wait ?? 60 });
    slow = 250; const n = got.length; const a = await go("late"); const mid = await go("late"); const done = await until(async () => { const v = await getAppCall(who, a.callId); return v.status === "done" ? v : null; }); await until(() => told.length); slow = 0;
    chk("E1 기다리는 사이 끝나지 않으면 «도는 중» 이고, 조회하면 결과가 있고, 고른 자리로 한 번 알린다", a.status === "running" && mid.status === "running" && got.length === n + 1 && done?.output?.ok === true && told.length === 1 && told[0][0] === "/api/hooks/sent" && told[0][1].status === "done" && told[0][1].callId === a.callId, { a, mid, done, told });
    const b = await go("quick", { wait: 2000 }); await sleep(30); chk("E2 기다리는 동안 끝났으면 따로 알리지 않는다", b.status === "done" && told.length === 1, told);
    const stop = async (rid, sec) => (await itemsPool.query(`INSERT INTO org_app_function_call(caller_app, member_id, target_app, capability, request_id, input_hash, started_at) SELECT caller_app, member_id, target_app, capability, $1, input_hash, now() - make_interval(secs => $2) FROM org_app_function_call WHERE request_id='late' RETURNING id`, [rid, sec])).rows[0].id;
    const dead = `a${await stop("dead", APP_CALL_LOST_SEC)}`, live = `a${await stop("live", APP_CALL_LOST_SEC - 20)}`; const n2 = got.length;
    const seen = await getAppCall(who, dead), still = await getAppCall(who, live); const l = await go("live", { wait: 2000 }); const kept = got.length; const rs = await Promise.all([go("dead", { wait: 2000 }), go("dead", { wait: 2000 }), go("dead", { wait: 2000 })]);
    chk("E3 부르던 프로세스가 죽었으면 «확인하지 못했다» 로 보이고, 같은 번호로 다시 부르면 같은 부름으로 한 번만 더 부른다", seen.status === "failed" && seen.error.code === "lost" && got.length === n2 + 1 && got.at(-1).ctx.callId === dead && rs.some((r) => r.status === "done") && rs.every((r) => r.callId === dead && r.status !== "failed") && (await getAppCall(who, dead)).status === "done", { seen, rs });
    chk("E4 아직 도는 것일 수 있으면(기한 전) 다시 부르지 않는다", still.status === "running" && l.status === "running" && kept === n2, { still, l }); }

  // ── F. 앱의 자격 · 사람 · 상한 ──
  { const n = got.length; const human = (await mintToken({ userId: "alice", memberId: "alice", scopes: SC, label: "t" }, "pgt")).token; const body = { app_id: "messenger", capability: "send", input: { to: "bob", text: "x" }, request_id: id() };
    const a = await rest("POST", "/api/ui/app-calls", { authorization: `Bearer ${human}` }, body); const b = await rest("POST", "/api/ui/app-calls", { authorization: `Bearer ${token.crm}` }, body);
    chk("F2 사람의 토큰으로도, 사람 없는 앱 서버 자신으로도 부르지 못한다", a.status === 403 && a.body?.code === "app_only" && b.status === 401 && got.length === n, { a, b });
    const f = await rest("GET", "/api/ui/app-functions", { authorization: `Bearer ${human}` }); chk("F4 무엇을 부를 수 있는지는 누구나 본다(이름 · 하는 일 · 입력 모양)", f.status === 200 && f.body.functions.some((x) => x.name === "messenger.send" && x.title === "메신저로 보내기" && x.input.required.includes("to")), f); }
  { await itemsPool.query(`INSERT INTO org_app_function_call(caller_app, member_id, target_app, capability, request_id, input_hash, status) SELECT 'crm','alice','x','y','fill-' || g, 'h', 'done' FROM generate_series(1, $1::int - (SELECT count(*)::int FROM org_app_function_call WHERE caller_app='crm' AND member_id='alice' AND created_at > now() - interval '1 minute') - 1) g`, [APP_CALLS_PER_MIN]);
    const n = got.length; const last = await call("alice"); const over = await call("alice"); const other = await call("alice", {}, "other"), bob = await call("bob"); const same = await call("alice", { request_id: "race" });
    chk("F3 1분 상한까지는 되고 하나 더는 거절 · 다른 앱과 같은 앱의 다른 사람은 상관없고 이미 부른 것은 그대로 본다", last.status === 200 && over.status === 429 && other.status === 200 && bob.status === 200 && same.status === 200 && got.length === n + 3, { last: last.status, over, other: other.status, bob: bob.status, same: same.status }); }
} catch (e) { fail++; console.error("FAIL (예외)", e?.stack ?? e); }
finally {
  srv?.close(); await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {}); await su.end().catch(() => {});
}
console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
