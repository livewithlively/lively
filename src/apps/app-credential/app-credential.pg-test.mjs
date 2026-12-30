// 앱 자격 PG 통합 시험 — **실제 Postgres 필요**(기본 npm test 체인 밖 · node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/apps/app-credential/app-credential.pg-test.mjs
//
// 왜 이 계층인가: 자격의 주인(앱) · 금고 값 읽기 · 호출 기록 · «값이 어디에도 안 남는다» 는 DB 의 사실이다. 바깥 서버는 가짜(fetch 를 바꿔 끼운다 —
//  로컬 서버는 사설 IP 라 safeFetch 가 막는다). 능력 핸들러 · 저장소 · 금고는 진짜로 돈다.
//  엣지 표(spec-app-credential): N1~N5 관리자 저장 · C1~C12 앱의 호출 · G1 앱 동의 관문 · S1 비밀.
import "../../../scripts/test-apps-root.mjs";
import pg from "pg";
import { mock } from "node:test";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_app_credential";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => { /* pgvector 없는 로컬 PG */ });
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
process.env.CONNECTOR_SECRET_KEY = "a9c7".repeat(16);
const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertApp, upsertGrant } = await import(`${D}/org/store/apps.js`);
const { setMemberSecret, deleteMemberSecret, GATEWAY_OWNER, memberOwner } = await import(`${D}/org/credentials/member-secret-store.js`);
const { setAppCredentialFetchForTest } = await import(`${D}/apps/app-credential/call.js`);
const { requireAppTool } = await import(`${D}/apps/principal.js`);
const { SsrfError } = await import(`${D}/net/ssrf.js`);
const { registry } = await import(`${D}/capabilities/index.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };

// ── 비밀(가짜) — 조각으로 이어 만든다(secret-scan). 끝에 DB · 응답 어디에도 없는지 본다 ──
const KEY = ["ak", "live", "7f3c9a1b2d4e"].join("_");
const SECRET = ["as", "live", "9e8d7c6b5a40"].join("_");
const BEARER = ["ntn", "tok", "a1b2c3d4e5f6g7"].join("_");
const ALL = [KEY, SECRET, BEARER];

// ── 가짜 바깥 서버 — safeFetch 와 같은 꼴로 받는다(url, { method, headers, body, allowlist, sensitiveHeaders … }) ──
const reqs = [];
let respond = () => ({ status: 200, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ ok: true }), truncated: false });
setAppCredentialFetchForTest(async (url, opts) => { reqs.push({ url, ...opts }); return respond(url, opts); });

// ── 사람 · 앱 · 금고 ──
for (const [id, scopes] of [["alice", ["memory"]], ["boss", ["memory", "admin"]], ["mallory", ["memory"]]]) {
  await q(`INSERT INTO org_member(id, kind, display_name, email, state, scopes) VALUES($1,'human',$1,$2,'active',$3::jsonb)`, [id, `${id}@x.com`, JSON.stringify(scopes)]);
}
const TOOLS = ["app_credential_call", "store_query"];
const mkApp = async (id, tools = TOOLS) => upsertApp({ id, title: id, version: "1.0.0", manifest: { id, web: { server: {} }, permissions: { tools } }, source: { kind: "inline" }, content_hash: `h-${id}`, status: "active", enabled: true });
await mkApp("cx");
await mkApp("other");
await mkApp("nodecl", ["store_query"]);
await upsertGrant("cx", "alice", ["memory"], TOOLS);
await upsertGrant("other", "alice", ["memory"], TOOLS);
await upsertGrant("cx", "mallory", ["memory"], ["store_query"]);   // 앱 자격 도구에 동의하지 않은 사람
await setMemberSecret(GATEWAY_OWNER, "channeltalk_key", "prod", { secret: KEY }, "t");
await setMemberSecret(GATEWAY_OWNER, "channeltalk_secret", "prod", { secret: SECRET }, "t");
await setMemberSecret(GATEWAY_OWNER, "notion_api", "", { secret: BEARER }, "t");
await setMemberSecret(memberOwner("mallory"), "stolen", "", { secret: "mallory-own-secret-value" }, "t");

const cap = (name) => registry.get(name);
const boss = { userId: "boss", email: "boss@x.com", scopes: ["memory", "admin"], projects: ["*"] };
const setCred = (input) => cap("org_app_credential_set").handler(input, boss, {});
const call = (input, user) => cap("app_credential_call").handler(input, user, {});
const srv = (app = "cx", member = "alice", extra = {}) => ({ userId: member, email: "", scopes: ["memory"], projects: ["*"], appId: app, appServer: true, appAddress: "pub", ...extra });
const CT = { id: "channeltalk", app_id: "cx", hosts: ["api.channel.io"], headers: [{ name: "x-access-key", secret_ref: "channeltalk_key:prod" }, { name: "x-access-secret", secret_ref: "channeltalk_secret:prod" }] };

try {
  // ── N 관리자 저장 ──
  {
    const ok = await setCred(CT);
    chk("N1 채널톡 자격 저장 — 헤더 둘 · 값 없이 참조만 · 경고 없음", ok.created === true && ok.credential.headers.length === 2 && ok.warnings.length === 0
      && ok.credential.headers[0].secret_ref.kind === "channeltalk_key" && !JSON.stringify(ok).includes(KEY), JSON.stringify(ok));
    const e1 = await errOf(setCred({ ...CT, id: "empty", headers: [{ name: "x-access-key", secret_ref: "channeltalk_key:missing" }] }));
    chk("N2 켠 채 비어 있는 금고 칸 → 400(값은 말하지 않는다)", e1?.status === 400 && /값이 없습니다/.test(e1.message), String(e1?.message));
    const off = await setCred({ ...CT, id: "later", headers: [{ name: "x-access-key", secret_ref: "channeltalk_key:missing" }], enabled: false });
    chk("N3 끈 자격은 금고 칸이 비어도 저장된다", off.created === true && off.credential.enabled === false);
    const e2 = await errOf(setCred({ ...CT, id: "ghost", app_id: "nope-app" }));
    chk("N4 없는 앱 → 400", e2?.status === 400 && /앱 없음/.test(e2.message), String(e2?.message));
    const w = await setCred({ ...CT, id: "nodecl", app_id: "nodecl" });
    chk("N5 앱이 app_credential_call 을 선언하지 않았으면 경고", w.warnings.some((x) => /app_credential_call/.test(x)), JSON.stringify(w.warnings));
    const e3 = await errOf(setCred({ ...CT, id: "steal", headers: [{ name: "Authorization", secret_ref: { owner: "member:mallory", kind: "stolen" } }] }));
    chk("N6 남의 개인 금고 칸 → 400", e3?.status === 400 && /본인/.test(e3.message), String(e3?.message));
    await setCred({ id: "notion", app_id: "cx", hosts: [".notion.com"], headers: [{ name: "Authorization", secret_ref: "notion_api", prefix: "Bearer " }] });
  }

  // ── C1~C3 누가 부르나 ──
  {
    const c1 = await errOf(call({ credential: "channeltalk", url: "https://api.channel.io/open/v5/x" }, { userId: "alice", email: "", scopes: ["memory"], projects: ["*"] }));
    const c1b = await errOf(call({ credential: "channeltalk", url: "https://api.channel.io/open/v5/x" }, { userId: "alice", email: "", scopes: ["memory"], projects: ["*"], appId: "cx" }));
    chk("C1 앱 아닌 사람 · 앱 화면(서버 아님) → 403", c1?.status === 403 && c1b?.status === 403);
    const c2 = await errOf(call({ credential: "channeltalk", url: "https://api.channel.io/open/v5/x" }, srv("other")));
    const c2b = await errOf(call({ credential: "ghost", url: "https://api.channel.io/open/v5/x" }, srv()));
    chk("C2 남의 앱 자격 · 없는 자격 → 똑같이 404", c2?.status === 404 && c2b?.status === 404 && /자격 없음/.test(c2.message) && /자격 없음/.test(c2b.message));
    //  금고 칸이 찬 채로 끈 자격 — 꺼짐 검사가 없으면 실제로 나간다(빈 칸의 409 와 섞이지 않게).
    await setCred({ ...CT, id: "paused", enabled: false });
    const c3 = await errOf(call({ credential: "paused", url: "https://api.channel.io/x" }, srv()));
    chk("C3 꺼진 자격 → 409(꺼짐)", c3?.status === 409 && /꺼져/.test(c3.message), String(c3?.message));
    chk("C1~C3 바깥으로 나간 요청 없음", reqs.length === 0, String(reqs.length));
  }

  // ── C4 정상 호출 — 자격 헤더(앞붙임) · 앱 헤더 · 쿼리 · JSON 응답 ──
  {
    respond = () => ({ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "99", "set-cookie": "s=1" }, body: JSON.stringify({ userChats: [{ id: "c1" }] }), truncated: false });
    const r = await call({ credential: "channeltalk", url: "https://api.channel.io/open/v5/user-chats", query: { state: "opened", limit: 25 }, headers: { Accept: "application/json" } }, srv("cx", "alice", { appJobId: 7 }));
    const sent = reqs.at(-1);
    chk("C4 자격 헤더 둘이 금고 값으로 실렸다 · 앱 헤더 · UA · 쿼리 · 허용 호스트 · 자격 헤더는 리디렉트에서 뗄 목록에",
      sent.headers["x-access-key"] === KEY && sent.headers["x-access-secret"] === SECRET && sent.headers.Accept === "application/json" && /lively-app-credential/.test(sent.headers["User-Agent"])
        && sent.url === "https://api.channel.io/open/v5/user-chats?state=opened&limit=25" && sent.method === "GET" && JSON.stringify(sent.allowlist) === JSON.stringify(["api.channel.io:443"])
        && sent.sensitiveHeaders.includes("x-access-key") && sent.sensitiveHeaders.includes("x-access-secret") && sent.maxBytes === 2 * 1024 * 1024,
      JSON.stringify({ url: sent.url, h: Object.keys(sent.headers), sens: sent.sensitiveHeaders }));
    chk("C4 답 — ok · status · JSON 은 객체로 · 쿠키 헤더는 빼고 나머지 헤더", r.ok === true && r.status === 200 && r.body.userChats[0].id === "c1"
      && r.headers["x-ratelimit-remaining"] === "99" && !("set-cookie" in r.headers) && r.truncated === false, JSON.stringify(r));
    const nb = await call({ credential: "notion", method: "POST", url: "https://api.notion.com/v1/pages", headers: { "Notion-Version": "2022-06-28" }, json: { parent: { page_id: "p" } } }, srv());
    const ns = reqs.at(-1);
    chk("C4b Bearer 앞붙임 · 앞 점 호스트(.notion.com) · JSON 본문 · Content-Type", nb.ok === true && ns.headers.Authorization === `Bearer ${BEARER}`
      && ns.method === "POST" && ns.body === '{"parent":{"page_id":"p"}}' && ns.headers["Content-Type"] === "application/json; charset=utf-8" && ns.headers["Notion-Version"] === "2022-06-28");
  }

  // ── C5 받은 쪽의 실패는 던지지 않는다 ──
  {
    respond = () => ({ status: 404, headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "not found" }), truncated: false });
    const r404 = await call({ credential: "channeltalk", url: "https://api.channel.io/open/v5/user-chats/none" }, srv());
    respond = () => ({ status: 500, headers: { "content-type": "text/plain" }, body: "boom", truncated: false });
    const r500 = await call({ credential: "channeltalk", url: "https://api.channel.io/open/v5/x" }, srv());
    chk("C5 404 · 500 → ok:false · status · body 그대로(글은 글로)", r404.ok === false && r404.status === 404 && r404.body.message === "not found" && r500.ok === false && r500.status === 500 && r500.body === "boom");
  }

  // ── C6 받은 쪽이 금고 값을 그대로 돌려줘도 가린다 ──
  {
    respond = (_u, o) => ({ status: 401, headers: { "content-type": "application/json", "x-echo": o.headers["x-access-key"] }, body: JSON.stringify({ error: `bad key ${o.headers["x-access-key"]} / ${o.headers["x-access-secret"]}` }), truncated: false });
    const r = await call({ credential: "channeltalk", url: "https://api.channel.io/open/v5/x" }, srv());
    chk("C6 응답 본문 · 헤더의 금고 값은 [REDACTED]", r.body.error === "bad key [REDACTED] / [REDACTED]" && r.headers["x-echo"] === "[REDACTED]" && !JSON.stringify(r).includes(KEY) && !JSON.stringify(r).includes(SECRET), JSON.stringify(r));
  }

  // ── C7 기록 ──
  {
    respond = () => ({ status: 200, headers: { "content-type": "application/json" }, body: "{}", truncated: false });
    await call({ credential: "channeltalk", method: "POST", url: "https://api.channel.io/open/v5/user-chats/c1/messages?botName=raon", json: { blocks: [{ type: "text", value: "비밀 상담 내용" }] } }, srv("cx", "alice", { appJobId: 42 }));
    const log = (await q(`SELECT * FROM org_app_credential_call WHERE credential_id='channeltalk' ORDER BY id DESC LIMIT 1`))[0];
    chk("C7 기록 — 메서드 · 호스트 · 경로(쿼리 없음) · 상태 · 사람 · 작업 · 걸린 시간 · 본문 없음",
      log.method === "POST" && log.host === "api.channel.io" && log.path === "/open/v5/user-chats/c1/messages" && log.status === 200 && log.ok === true
        && log.member === "alice" && Number(log.job_id) === 42 && log.ms !== null && !JSON.stringify(log).includes("비밀 상담") && !JSON.stringify(log).includes("botName"), JSON.stringify(log));
    const list = await cap("org_app_credentials").handler({}, boss, {});
    const ct = list.credentials.find((c) => c.id === "channeltalk");
    chk("C7b 목록 — 자격 · 최근 호출 · 만드는 순서 · app_id 로 좁히기", ct && ct.recent_calls.length >= 1 && ct.recent_calls[0].path === "/open/v5/user-chats/c1/messages" && list.setup.length >= 3
      && (await cap("org_app_credentials").handler({ app_id: "nodecl" }, boss, {})).credentials.every((c) => c.app_id === "nodecl"));
  }

  // ── C12 허용 호스트 밖 → 403 · 나가지 않음 ──
  {
    const n0 = reqs.length;
    const e = await errOf(call({ credential: "channeltalk", url: "https://api.notion.com/v1/pages" }, srv()));
    const e2 = await errOf(call({ credential: "channeltalk", url: "https://api.channel.io/x", headers: { "x-access-key": "앱이 바꾼 값" } }, srv()));
    chk("C12 자격의 hosts 밖 → 403 · 자격 헤더를 앱이 바꾸려 하면 400 · 둘 다 나가지 않음", e?.status === 403 && e2?.status === 400 && reqs.length === n0, `${e?.status} ${e2?.status}`);
  }

  // ── C11 닿지 못함 → 502(값 없는 글) · 기록 ──
  {
    respond = () => { throw new SsrfError(`허용 목록(url_allowlist)에 없는 호스트: evil.io (key=${KEY})`); };
    const e = await errOf(call({ credential: "channeltalk", url: "https://api.channel.io/redirect-me" }, srv()));
    const log = (await q(`SELECT * FROM org_app_credential_call WHERE credential_id='channeltalk' ORDER BY id DESC LIMIT 1`))[0];
    chk("C11 리디렉트가 hosts 밖 등 닿지 못함 → 502 · 오류 글에 금고 값 없음 · 실패 기록", e?.status === 502 && !e.message.includes(KEY) && /\[REDACTED\]/.test(e.message)
      && log.ok === false && log.path === "/redirect-me" && !String(log.error).includes(KEY), String(e?.message) + " / " + String(log?.error));
  }

  // ── C10 응답이 상한을 넘음 ──
  {
    respond = () => ({ status: 200, headers: { "content-type": "application/json" }, body: '{"part":"abc', truncated: true });
    const r = await call({ credential: "channeltalk", url: "https://api.channel.io/open/v5/big" }, srv());
    chk("C10 상한을 넘은 응답 → truncated:true · 본문은 앞부분 글", r.truncated === true && typeof r.body === "string" && r.body.startsWith('{"part"'));
  }

  // ── C13 글이 아닌 응답 — 본문을 글로 바꾸지 않는다 ──
  {
    respond = () => ({ status: 200, headers: { "content-type": "image/png" }, body: "\u0089PNG\r\n", truncated: false });
    const r = await call({ credential: "channeltalk", url: "https://api.channel.io/open/v5/file.png" }, srv());
    chk("C13 글이 아닌 응답(image/png) → body null · binary:true", r.ok === true && r.body === null && r.binary === true, JSON.stringify(r));
  }

  // ── C9 금고 칸을 비우면 409 ──
  {
    await deleteMemberSecret(GATEWAY_OWNER, "notion_api", "");
    const n0 = reqs.length;
    const e = await errOf(call({ credential: "notion", url: "https://api.notion.com/v1/users" }, srv()));
    chk("C9 켠 자격의 금고 칸이 비었으면 409 · 나가지 않음", e?.status === 409 && reqs.length === n0, String(e?.message));
  }

  // ── G1 앱 동의 관문 — REST 는 web.ts requireAppTool 이 이 이름을 그 사람의 동의로 좁힌다 ──
  {
    const okAlice = await errOf(requireAppTool(srv("cx", "alice"), "app_credential_call"));
    const noMallory = await errOf(requireAppTool(srv("cx", "mallory"), "app_credential_call"));
    chk("G1 동의한 사람은 통과 · app_credential_call 에 동의하지 않은 사람은 403", okAlice === null && noMallory?.status === 403, `${okAlice?.message} / ${noMallory?.status}`);
  }

  // ── C8 분당 상한 ──
  {
    respond = () => ({ status: 200, headers: { "content-type": "application/json" }, body: "{}", truncated: false });
    await setCred({ id: "rate", app_id: "cx", hosts: ["api.channel.io"], headers: [{ name: "x-access-key", secret_ref: "channeltalk_key:prod" }] });
    let okCount = 0, limited = null;
    // 느린 DB에서도 요청 301건이 한 분 안에 들어오도록 시계만 고정한다. DB·권한·호출 기록은 그대로 사용한다.
    mock.timers.enable({ apis: ["Date"], now: Date.now() });
    try {
      for (let i = 0; i < 305 && !limited; i++) {
        try { await call({ credential: "rate", url: "https://api.channel.io/x" }, srv()); okCount++; } catch (e) { limited = e; }
      }
    } finally { mock.timers.reset(); }
    chk("C8 자격마다 분당 300번 · 301번째 429", okCount === 300 && limited?.status === 429, `${okCount} ${limited?.status}`);
  }

  // ── 지우기 ──
  {
    const rm = await cap("org_app_credential_remove").handler({ id: "rate" }, boss, {});
    const again = await errOf(cap("org_app_credential_remove").handler({ id: "rate" }, boss, {}));
    const after = await errOf(call({ credential: "rate", url: "https://api.channel.io/x" }, srv()));
    chk("지우기 — 지운 뒤 호출 404 · 다시 지우면 404 · 기록은 남김", rm.removed === true && again?.status === 404 && after?.status === 404
      && (await q(`SELECT count(*)::int AS n FROM org_app_credential_call WHERE credential_id='rate'`))[0].n === 300);
  }

  // ── S1 비밀 ──
  {
    const dump = JSON.stringify(await q(`SELECT * FROM org_app_credential`)) + JSON.stringify(await q(`SELECT * FROM org_app_credential_call`))
      + JSON.stringify(await cap("org_app_credentials").handler({}, boss, {}));
    const leaked = ALL.filter((s) => dump.includes(s));
    chk("S1 금고 값이 자격 표 · 호출 기록 · 목록 응답 어디에도 없다", leaked.length === 0, leaked.join(","));
  }
} catch (e) {
  fail++;
  console.error("FAIL (예외)", e);
} finally {
  setAppCredentialFetchForTest(null);
  await itemsPool.end().catch(() => {});
  await dbc.end();
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end();
}
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
