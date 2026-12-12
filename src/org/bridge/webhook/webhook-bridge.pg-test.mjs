// 다리 — 웹훅 받는 코드 PG 통합 시험(spec-bridge-unify) — **실제 Postgres 필요**(기본 npm test 체인 밖 · node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/org/bridge/webhook/webhook-bridge.pg-test.mjs
//
// 왜 이 계층인가: 검증 비밀이 금고에만 있고 어디에도 안 남는다 · 한 번만 넘기기(열쇠 UNIQUE) · 신원 표 매핑 · 동의 관문 · 작업 행의 source/automation ·
//  다리 상태는 전부 DB 의 사실이다. 입구는 진짜 HTTP(express — index.ts 와 같은 순서: /hooks/bridge 다음에 전역 express.json)로 두드리고,
//  작업은 진짜 startAppJob(가짜 Lambda)으로 돈다.
//  엣지 표: S16 · S13 · L2 · L3 관리 / H1~H13 입구 / A1~A9 실행자 / 상태 · 지우기
//  · 격리 리뷰 반영 — H14 검증 실패는 진짜 보낸 쪽의 몫을 깎지 않는다 · H15 워크스페이스 상한(꼴이 틀린 id 는 세지 않는다) · H16 앱 작업 본문 상한은 열쇠 전에 413 ·
//    H4' · H9' 401 · 503 본문은 일반 글(자세한 까닭은 관리자 상태에만).
import "../../../../scripts/test-apps-root.mjs";
import pg from "pg";
import crypto from "node:crypto";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_webhook_bridge";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => { /* pgvector 없는 로컬 PG */ });
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
process.env.CONNECTOR_SECRET_KEY = "7e57".repeat(16);
for (const k of ["LIVELY_APP_SERVER_POLICY", "LIVELY_APP_SERVER_TENANTS", "LIVELY_APP_SERVER_PREFIX", "LIVELY_APP_DOMAIN", "AWS_REGION", "LIVELY_APP_SERVER_REGION", "LIVELY_APP_SERVER_HOST"]) delete process.env[k];
process.env.LIVELY_APP_SERVER_EXEC_ROLE = "arn:aws:iam::111122223333:role/lvly-app-exec";
const D = new URL("../../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertApp, upsertGrant } = await import(`${D}/org/store/apps.js`);
const { setMemberSecret, deleteMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
const svc = await import(`${D}/apps/app-jobs.js`);
const { appServerPolicy } = await import(`${D}/apps/app-server-store.js`);
const mgr = await import(`${D}/org/bridge/manager.js`);
const { bridgeWebhookRouter } = await import(`${D}/org/bridge/webhook/route.js`);
const { setWebhookRateForTest, setWebhookTenantRateForTest } = await import(`${D}/org/bridge/webhook/transport.js`);
const { registry } = await import(`${D}/capabilities/index.js`);
const express = (await import("express")).default;

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 4000, what = "조건") => {
  const end = Date.now() + ms;
  for (;;) { if (await cond()) return true; if (Date.now() > end) throw new Error(`기다림 초과 — ${what}`); await sleep(20); }
};
const J = JSON.stringify;

// ── 비밀(가짜) — 시험 끝에 DB 어디에도 없는지 본다. 조각으로(secret-scan) ──
const CT_TOKEN = ["ct", "hook", "TokenQ7"].join("-");
const GH_SECRET = ["gh", "hmac", "SecretK2"].join("-");
const TENANT_AUTH = ["router", "shared", "SecretZ"].join("-");   // 매니지드 라우터가 붙이는 x-lvly-tenant-auth 흉내 — 앱에 넘어가면 안 된다

// ── 가짜 Lambda ──
const invokes = [];
const jobDeps = {
  policy: () => appServerPolicy(),
  env: () => ({ region: "ap-northeast-2", execRoleArn: process.env.LIVELY_APP_SERVER_EXEC_ROLE, awsAccountId: "111122223333", layerArn: "x", prefix: "lvly-app-", runtime: "nodejs22.x", arch: "arm64", codeStorage: "REFERENCE" }),
  invokeAsync: async (_env, fn, qualifier, payload) => { invokes.push({ fn, qualifier, payload }); },
  domain: () => "lvly.test", slug: () => "ws", now: () => Date.now(),
};
mgr.setBridgeDepsForTest({
  api: { base: "http://127.0.0.1:9/api", fetch: () => { throw new Error("슬랙을 부르지 않는다"); } }, allowSocketUrl: () => false,
  startJob: (input, user, ctx) => svc.startAppJob(input, user, ctx, jobDeps),
  readSecret: mgr.readSecretOf, now: () => Date.now(), holder: "pgt-hook", delayMs: () => 30,
});

// ── 사람 · 앱 · 금고 · 신원 ──
for (const [id, email, scopes] of [
  ["alice", "alice@x.com", ["memory"]], ["bob", "bob@x.com", ["memory"]], ["carol", "carol@x.com", ["memory"]], ["dave", "dave@x.com", ["memory"]],
  ["runner", "", ["memory"]], ["boss", "boss@x.com", ["memory", "admin"]], ["octo", "octo@x.com", ["memory"]],
]) {
  await q(`INSERT INTO org_member(id, kind, display_name, email, state, scopes) VALUES($1,'human',$1,$2,'active',$3::jsonb)`, [id, email, J(scopes)]);
}
await q(`INSERT INTO person(id, display_name, kind) VALUES('alice','alice','human'), ('carol','carol','human'), ('dave','dave','human'), ('octo','octo','human') ON CONFLICT DO NOTHING`);
await q(`INSERT INTO person_identity(person_id, system, external_id, origin, state) VALUES
  ('alice','channeltalk','m-alice','manual','confirmed'), ('carol','channeltalk','m-carol','observed','proposed'), ('dave','channeltalk','m-dave','manual','confirmed'),
  ('octo','github','octocat','manual','confirmed'), ('alice','slack','m-bob','manual','confirmed')`);
const TOOLS = ["app_credential_call", "app_job_start", "store_query"];
//  매니지드의 앱 행처럼 파서가 판정에 쓰지 않는 꼴(제목 · 판 없음)로 둔다 — 예전 범위 판정(#1644)은 A9 에서만 켠다(슬랙 다리 시험 I12 와 같은 방식).
const MANIFEST = { id: "policy", web: { server: {} }, permissions: { tools: TOOLS } };
await upsertApp({ id: "policy", title: "정책 앱", version: "1.0.0", manifest: MANIFEST, source: { kind: "inline" }, content_hash: "h-policy", status: "active", enabled: true });
await q(`INSERT INTO org_app_server(app_id, function_name, cur_lambda_version, cur_token_hash, cur_guard, pub_lambda_version, pub_token_hash, pub_guard)
         VALUES ('policy', 'lvly-app-policy-ws', '3', 'th-policy', 4, '3', 'th-policy', 4)`);
for (const m of ["alice", "carol", "runner", "octo", "bob"]) await upsertGrant("policy", m, ["memory"], TOOLS);   // dave 는 동의하지 않았다
await q(`UPDATE org_profile SET gateway_url='https://gw.test'`).catch(() => {});
await setMemberSecret(GATEWAY_OWNER, "bridge_webhook", "ct", { secret: CT_TOKEN }, "t");
await setMemberSecret(GATEWAY_OWNER, "bridge_webhook", "gh", { secret: GH_SECRET }, "t");

const cap = (name) => registry.get(name);
const boss = { userId: "boss", email: "boss@x.com", scopes: ["memory", "admin"], projects: ["*"] };
const setBridge = (input) => cap("org_bridge_set").handler(input, boss, {});

// ── 입구(진짜 HTTP) — index.ts 와 같은 순서 ──
const web = express();
web.use("/hooks/bridge", bridgeWebhookRouter());
web.use(express.json({ limit: "1mb" }));
const hs = await new Promise((ok) => { const x = web.listen(0, "127.0.0.1", () => ok(x)); });
const port = hs.address().port;
const post = (path, body, headers = {}) => fetch(`http://127.0.0.1:${port}/hooks/bridge/${path}`, {
  method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" || Buffer.isBuffer(body) ? body : J(body),
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const ct = (body, token = CT_TOKEN, headers = {}) => post(`ct?token=${encodeURIComponent(token)}`, body, headers);
const ctMsg = (o = {}) => ({ event: "push", type: "message", entity: { id: `msg-${crypto.randomUUID().slice(0, 8)}`, chatId: "chat-1", personType: "user", personId: "u-9", plainText: "카드 해지하면 환불돼요?", ...o } });
const jobs = async () => (await q(`SELECT id, requester, route, source, body, unattended, automation, label FROM org_app_job ORDER BY id`)).map((j) => ({ ...j, b: JSON.parse(j.body) }));
const outcomes = async (bridge) => q(`SELECT event_key, outcome FROM org_slack_bridge_event WHERE bridge_id=$1 ORDER BY id`, [bridge]);
const settle = async (bridge, n) => { await until(async () => (await q(`SELECT count(*)::int AS n FROM org_slack_bridge_event WHERE bridge_id=$1 AND outcome IS NOT NULL`, [bridge]))[0].n >= n, 4000, `${bridge} 처리 ${n}건`); };

const CT_SHAPE = { system: "channeltalk", type: "type", key: "entity.id", actor: "entity.personId", actor_type: "entity.personType", member_types: ["manager"], bot_types: ["bot"], place: "entity.chatId", ignore_actors: ["bot-self"] };

try {
  // ── 관리(S · L) ──
  {
    const e1 = await errOf(setBridge({ id: "ct", transport: "webhook", app_id: "policy", route: "/api/ct", run_as: "runner", verify: { kind: "token_query", secret_ref: "bridge_webhook:missing" } }));
    chk("S-금고 칸이 비었으면 400(켠 웹훅 다리)", e1?.status === 400 && /값이 없습니다/.test(e1.message), String(e1?.message));
    const e2 = await errOf(setBridge({ id: "ct", transport: "webhook", app_id: "policy", route: "/api/ct", run_as: "runner", run_as_human: true, verify: { kind: "token_query", secret_ref: "bridge_webhook:ct" } }));
    chk("A7 웹훅 다리는 run_as_human 을 받지 않는다(400)", e2?.status === 400 && /run_as_human/.test(e2.message), String(e2?.message));
    const r = await setBridge({ id: "ct", transport: "webhook", app_id: "policy", route: "POST /api/ct", run_as: "runner",
      verify: { kind: "token_query", secret_ref: "bridge_webhook:ct" }, shape: CT_SHAPE, events: ["message"] });
    chk("S16 웹훅 다리 저장 — 주소(값 자리만) · 검증 · 모양 · 받을 준비 · 경고 없음",
      r.created === true && r.bridge.transport === "webhook" && r.bridge.route === "/api/ct" && r.bridge.webhook_url === "https://gw.test/hooks/bridge/ct?token=<금고에 넣은 값>"
        && r.bridge.verify.kind === "token_query" && r.bridge.verify.secret_ref.kind === "bridge_webhook" && r.bridge.shape.member_types[0] === "manager"
        && r.bridge.status.state === "listening" && !("connected" in r.bridge.status) && r.warnings.length === 0 && !("app_token_ref" in r.bridge), J(r));
    const w = await setBridge({ id: "noone", transport: "webhook", app_id: "policy", route: "/api/x", enabled: false, verify: { kind: "token_query", secret_ref: "bridge_webhook:ct" } });
    chk("S13 run_as 도 member_types 도 없으면 «넘길 사람이 없다» 경고 · 모양이 비었다는 경고", w.warnings.some((x) => /run_as 도 shape\.member_types 도 없습니다/.test(x)) && w.warnings.some((x) => /shape\.key/.test(x)), J(w.warnings));
    const e3 = await errOf(setBridge({ id: "ct", transport: "slack_socket" }));
    chk("S2 받는 방식은 바꾸지 못한다(400)", e3?.status === 400 && /바꾸지 못/.test(e3.message), String(e3?.message));
    const e4 = await errOf(cap("org_slack_bridge_set").handler({ id: "ct", note: "슬랙 이름으로" }, boss, {}));
    chk("L3a 슬랙 이름의 저장으로 웹훅 다리를 고치지 못한다(400)", e4?.status === 400, String(e4?.message));
    const e5 = await errOf(cap("org_slack_bridge_remove").handler({ id: "ct" }, boss, {}));
    chk("L3 슬랙 이름의 지우기로 웹훅 다리는 «없음»(404) · 다리는 그대로", e5?.status === 404 && !!(await q(`SELECT 1 FROM org_slack_bridge WHERE id='ct'`)).length, String(e5?.status));
    await setBridge({ id: "sl", transport: "slack_socket", app_id: "policy", route: "/api/sl", enabled: false, app_token_ref: "slack_bridge_app:sl", bot_token_ref: "slack_bridge_bot:sl" });
    const legacy = await cap("org_slack_bridges").handler({}, boss, {});
    chk("L2 슬랙 이름의 목록은 slack_socket 다리만(예전 칸 이름) · deprecated 표시", legacy.bridges.map((b) => b.id).join() === "sl" && "channels" in legacy.bridges[0] && !!legacy.deprecated, J(legacy.bridges.map((b) => b.id)));
    const srv = { userId: "alice", email: "", scopes: ["memory"], projects: ["*"], appId: "policy", appServer: true, appAddress: "pub" };
    const l4b = await errOf(cap("slack_bridge_call").handler({ bridge: "ct", method: "chat.postMessage", args: { channel: "C1", text: "x" } }, srv));
    chk("L4b slack_bridge_call 로 웹훅 다리를 부르면 «없음»(404) — 슬랙 봇 토큰이 없는 다리", l4b?.status === 404 && /다리 없음/.test(l4b.message), String(l4b?.status) + " " + String(l4b?.message));
  }

  // ── H 입구 ──
  {
    const h13 = await ct(ctMsg(), CT_TOKEN).then(() => post("CT?token=x", ctMsg()));
    const h1 = await post(`ghost?token=${CT_TOKEN}`, ctMsg());
    await setBridge({ id: "noone", enabled: false });
    const h2 = await post(`noone?token=${CT_TOKEN}`, ctMsg());
    //  H3 은 켠 슬랙 다리로 잰다(꺼진 다리는 «꺼짐» 으로 먼저 404 다) — 맞추기가 소켓을 붙이지 않게 그 순간만 DB 에서 켰다가 끈다.
    await q(`UPDATE org_slack_bridge SET enabled=true WHERE id='sl'`);
    const h3 = await post(`sl?token=${CT_TOKEN}`, ctMsg());
    await q(`UPDATE org_slack_bridge SET enabled=false WHERE id='sl'`);
    chk("H1 · H2 · H3 · H13 없는 · 꺼진 · 슬랙 다리 · 꼴이 틀린 id 는 똑같이 404(어느 id 가 있는지 알려 주지 않는다)",
      [h1, h2, h3, h13].every((x) => x.status === 404 && x.body?.error === "not found"), J([h1, h2, h3, h13].map((x) => x.status)));
    //  H13 의 맞는 배달(202 queued)은 작업을 뒤에서 넣는다 — 그 작업이 들어간 뒤에 센다(안 그러면 그 작업이 H4 사이에 들어와 «작업 없음» 이 거짓 실패한다).
    await settle("ct", 1);
    const before = (await jobs()).length;
    const h4 = await ct(ctMsg(), CT_TOKEN + "x");
    const h4b = await post("ct", ctMsg());
    chk("H4 검증 실패 401 — 틀린 토큰 · 토큰 없음 · 작업 없음", h4.status === 401 && h4b.status === 401 && (await jobs()).length === before, J([h4, h4b]));
    chk("H4' 401 본문은 일반 글(검증 방식 · 쿼리 이름을 알려 주지 않는다) · 자세한 까닭은 관리자 상태에만",
      h4b.body.error === "검증에 실패했습니다" && !/token/.test(J(h4b.body)) && /token/.test(mgr.liveBridgeStatus("ct")?.last_rejected ?? ""), J([h4b.body, mgr.liveBridgeStatus("ct")?.last_rejected]));

    const m1 = ctMsg({ id: "msg-h5" });
    const h5 = await ct(m1, CT_TOKEN, { "x-lvly-tenant-auth": TENANT_AUTH, "x-lively-session": "s1", "x-api-key": "k1", "x-channel-signature": "sig", "user-agent": "ChannelTalk-Webhook/1" });
    chk("H5 맞음 202 queued", h5.status === 202 && h5.body.queued === true, J(h5));
    await settle("ct", 2);
    const j5 = (await jobs()).at(-1);
    chk("A1 바깥 사람(고객) → run_as 구성원으로 · 자동화 표시 · source webhook-bridge · 라우트 · 이름표",
      j5.requester === "runner" && j5.automation === true && j5.unattended === true && j5.source === "webhook-bridge" && j5.route === "/api/ct" && j5.label === "웹훅 message", J(j5));
    chk("H5 작업 본문 — 종류 · 열쇠 · 자리 · actor · 본문 그대로",
      j5.b.kind === "webhook" && j5.b.transport === "webhook" && j5.b.bridge === "ct" && j5.b.event_type === "message" && j5.b.event_key === "k:message:msg-h5" && j5.b.place === "chat-1"
        && j5.b.actor.kind === "external" && j5.b.actor.external_id === "u-9" && j5.b.actor.member === "runner" && j5.b.actor.via === "run_as" && j5.b.body.entity.plainText === m1.entity.plainText, J(j5.b));
    chk("H5 앱에 넘긴 머리 — x-lvly-* · x-lively-* · 자격 · 서명 머리 없음 · 쿼리(토큰) 없음",
      !("x-lvly-tenant-auth" in j5.b.headers) && !("x-lively-session" in j5.b.headers) && !("x-api-key" in j5.b.headers) && !("x-channel-signature" in j5.b.headers)
        && j5.b.headers["user-agent"] === "ChannelTalk-Webhook/1" && !J(j5.b).includes(CT_TOKEN) && !J(j5.b).includes(TENANT_AUTH), J(j5.b.headers));

    const h6 = await ct(m1);
    chk("H6 같은 열쇠는 200 duplicate · 작업은 하나", h6.status === 200 && h6.body.duplicate === true && (await jobs()).filter((j) => j.b.event_key === "k:message:msg-h5").length === 1, J(h6));
    const h7 = await ct({ ...ctMsg(), type: "user" });
    chk("H7 고르지 않은 종류는 200 forwarded:false(보낸 쪽이 다시 보내지 않게) · 까닭", h7.status === 200 && h7.body.forwarded === false && /고르지 않은 종류/.test(h7.body.reason), J(h7));
    const big = J({ ...ctMsg(), pad: "x".repeat(1_000_100) });
    const h8 = await ct(big);
    chk("H8 1MB 넘는 본문은 413(짧은 JSON)", h8.status === 413 && /너무 큽니다/.test(h8.body?.error ?? ""), J(h8));
    const h12 = await post(`ct?token=${CT_TOKEN}`, "그냥 글 본문", { "content-type": "text/plain" });
    chk("H12 JSON 아닌 본문 — 종류 경로가 없으니 거름(200)", h12.status === 200 && h12.body.forwarded === false, J(h12));

    await deleteMemberSecret(GATEWAY_OWNER, "bridge_webhook", "ct");
    const h9 = await ct(ctMsg());
    chk("H9 · H9' 검증 비밀이 금고에서 사라지면 503(보낸 쪽이 다시 보낸다) · 본문은 일반 글 · 까닭은 상태에만", h9.status === 503 && !/검증 비밀/.test(J(h9.body))
      && /검증 비밀이 금고 칸/.test(mgr.liveBridgeStatus("ct")?.last_error ?? ""), J([h9, mgr.liveBridgeStatus("ct")?.last_error]));
    await setMemberSecret(GATEWAY_OWNER, "bridge_webhook", "ct", { secret: CT_TOKEN }, "t");

    //  H10 — 상한은 다리마다 1분 창이다. 앞의 요청이 ct 의 창을 채웠으므로 새 다리로 잰다.
    await setBridge({ id: "ratelim", transport: "webhook", app_id: "policy", route: "/api/ct", run_as: "runner", verify: { kind: "token_query", secret_ref: "bridge_webhook:ct" }, shape: CT_SHAPE });
    setWebhookRateForTest(2);
    try {
      const rl = (body) => post(`ratelim?token=${CT_TOKEN}`, body);
      const a = await rl(ctMsg()); const b = await rl(ctMsg()); const c = await rl(ctMsg());
      chk("H10 분당 상한을 넘으면 429(본문을 읽기 전에) · 앞의 둘은 받는다", J([a.status, b.status, c.status]) === J([202, 202, 429]), J([a.status, b.status, c.status]));
    } finally { setWebhookRateForTest(null); }
    await settle("ratelim", 2);   // 받은 둘의 작업이 끝난 뒤 다음 시험으로(작업 수를 세는 시험이 섞이지 않게)
    await cap("org_bridge_remove").handler({ id: "ratelim" }, boss, {});

    //  H14 검증 실패는 다리 몫을 깎지 않는다 — id 를 아는 남이 틀린 토큰으로 두드려도 진짜 보낸 쪽은 429 를 받지 않는다(격리 리뷰 막을 것 1).
    await setBridge({ id: "starve", transport: "webhook", app_id: "policy", route: "/api/ct", run_as: "runner", verify: { kind: "token_query", secret_ref: "bridge_webhook:ct" }, shape: CT_SHAPE });
    setWebhookRateForTest(3);
    try {
      const st = (token, body = ctMsg()) => post(`starve?token=${encodeURIComponent(token)}`, body).then((x) => x.status);
      const bad = [];
      for (let i = 0; i < 10; i++) bad.push(await st("wrong-" + i));
      const good = [await st(CT_TOKEN), await st(CT_TOKEN), await st(CT_TOKEN), await st(CT_TOKEN)];
      chk("H14 틀린 토큰 열 번(401) 뒤에도 진짜 보낸 쪽은 다리 몫(3)만큼 받는다 — 넷째만 429", bad.every((x) => x === 401) && J(good) === J([202, 202, 202, 429]), J({ bad, good }));
    } finally { setWebhookRateForTest(null); }
    await settle("starve", 3);
    await cap("org_bridge_remove").handler({ id: "starve" }, boss, {});

    //  H15 워크스페이스 실패 상한 — 세는 것은 실패(없는 다리 404 · 검증 실패 401)뿐. 꼴이 틀린 id 는 세지 않고(DB 에 닿지 않는다) 진짜 트래픽도 세지 않는다.
    //   실패가 상한에 닿으면 그 1분 동안 검증 전에 429(받아들인 위험 — transport.ts «상한» 머리말).
    setWebhookTenantRateForTest(3);
    try {
      const junk = [];
      for (let i = 0; i < 5; i++) junk.push((await post(`BAD!id${i}?token=x`, ctMsg())).status);
      const real = [];
      for (let i = 0; i < 4; i++) real.push((await ct(ctMsg({ id: `msg-h15-${i}` }))).status);
      const fails = [(await post(`nope-a?token=x`, ctMsg())).status, (await ct(ctMsg(), CT_TOKEN + "x")).status, (await post(`nope-b?token=x`, ctMsg())).status];
      const over = await ct(ctMsg());
      chk("H15 워크스페이스 실패 상한 — 꼴이 틀린 id 다섯 · 진짜 넷은 세지 않음 · 실패 셋(404 · 401 · 404) 뒤에는 진짜 다리도 429",
        junk.every((x) => x === 404) && real.every((x) => x === 202) && J(fails) === J([404, 401, 404]) && over.status === 429, J({ junk, real, fails, over: over.status }));
    } finally { setWebhookTenantRateForTest(null); }
    await until(async () => (await outcomes("ct")).filter((o) => o.event_key.startsWith("k:message:msg-h15-") && o.outcome).length === 4, 4000, "H15 작업");   // 다음 시험의 작업 수가 섞이지 않게

    //  H16 앱 작업 본문 상한(기본 256KB)을 넘는 본문은 열쇠를 쥐기 전에 413 — 202 를 주고 작업 시작에서 조용히 잃지 않는다.
    const f0 = mgr.liveBridgeStatus("ct")?.failed ?? 0;
    const hugeId = "msg-huge";
    const huge = await ct(ctMsg({ id: hugeId, plainText: "가".repeat(120_000) }));   // UTF-8 360KB 안팎 — 입구 상한(1MB) 안 · 작업 상한(256KB) 밖
    chk("H16 작업 상한을 넘는 본문 — 413 · 열쇠를 쥐지 않음(다시 보내면 다시 판정) · 작업 없음 · 실패로 셈",
      huge.status === 413 && !(await outcomes("ct")).some((o) => o.event_key === `k:message:${hugeId}`) && !(await jobs()).some((j) => j.b.event_key === `k:message:${hugeId}`)
        && (mgr.liveBridgeStatus("ct")?.failed ?? 0) === f0 + 1 && /작업 본문 상한/.test(mgr.liveBridgeStatus("ct")?.last_error ?? ""), J({ huge, st: mgr.liveBridgeStatus("ct")?.last_error }));
  }

  // ── A 실행자 ──
  {
    //  A4 구성원(manager) + 확인된 신원 → 그 사람으로 · 자동화 아님
    const n0 = (await jobs()).length;
    await ct(ctMsg({ id: "msg-a4", personType: "manager", personId: "m-alice" }));
    await until(async () => (await jobs()).length === n0 + 1, 4000, "A4 작업");
    const j4 = (await jobs()).at(-1);
    chk("A4 member + 확인된 신원(system channeltalk) → 그 구성원 · 자동화 아님 · via identity", j4.requester === "alice" && j4.automation === false && j4.unattended === false
      && j4.b.actor.via === "identity" && j4.b.actor.kind === "member", J({ r: j4.requester, a: j4.automation, actor: j4.b.actor }));
    //  A5 관찰로 제안된 신원만 / 다른 system 의 신원 → 매핑 없음
    //   열쇠는 정확히 고른다 — ctMsg 의 무작위 id(msg-<16진 8자>)가 a5 로 시작하면(CI 의 msg-a59100ea) /msg-a5/ 에 앞 시험의 열쇠가 섞여
    //   msg-a5b 를 처리하기 전에 기다림이 끝났다.
    await ct(ctMsg({ id: "msg-a5", personType: "manager", personId: "m-carol" }));
    await ct(ctMsg({ id: "msg-a5b", personType: "manager", personId: "m-bob" }));
    const A5_KEYS = ["k:message:msg-a5", "k:message:msg-a5b"];
    const a5 = async () => (await outcomes("ct")).filter((o) => A5_KEYS.includes(o.event_key));
    await until(async () => (await a5()).filter((o) => o.outcome).length === 2, 4000, "A5 처리");
    const o5 = await a5();
    chk("A5 제안된 신원만 · 다른 system 의 신원 → 작업 없음 · «구성원 매핑 없음»", o5.length === 2 && o5.every((o) => /filtered:구성원 매핑 없음/.test(o.outcome)) && (await jobs()).length === n0 + 1, J(o5));
    //  A8 신원은 있는데 앱에 동의하지 않음
    await ct(ctMsg({ id: "msg-a8", personType: "manager", personId: "m-dave" }));
    await until(async () => !!(await outcomes("ct")).find((o) => o.event_key === "k:message:msg-a8")?.outcome, 4000, "A8 처리");
    chk("A8 동의하지 않은 구성원 → 작업 없음 · 까닭 동의", /동의하지 않았습니다/.test((await outcomes("ct")).find((o) => o.event_key === "k:message:msg-a8").outcome) && (await jobs()).length === n0 + 1);
    //  A3 봇 — 꺼짐이면 거름 · 켜면 run_as · ignore_actors 는 늘 거름
    const off = await ct(ctMsg({ id: "msg-a3", personType: "bot", personId: "bot-other" }));
    chk("A3a bot_events 꺼짐 → 200 거름", off.status === 200 && off.body.forwarded === false && /bot_events/.test(off.body.reason), J(off));
    await setBridge({ id: "ct", bot_events: true });
    const self = await ct(ctMsg({ id: "msg-a3s", personType: "bot", personId: "bot-self" }));
    chk("A3b 앱 자신의 봇(ignore_actors)은 봇 이벤트를 켜도 거른다", self.status === 200 && /늘 거르는/.test(self.body.reason), J(self));
    const on = await ct(ctMsg({ id: "msg-a3b", personType: "bot", personId: "bot-other" }));
    await until(async () => (await jobs()).length === n0 + 2, 4000, "A3 작업");
    const j3 = (await jobs()).at(-1);
    chk("A3 bot_events 켜면 봇 이벤트도 run_as 로 · 자동화", on.status === 202 && j3.requester === "runner" && j3.automation === true && j3.b.actor.kind === "bot", J(j3.b.actor));
    await setBridge({ id: "ct", bot_events: false });
    //  A2 run_as 가 없으면 바깥 사람의 이벤트는 넘기지 않는다
    await setBridge({ id: "ct", run_as: null });
    await ct(ctMsg({ id: "msg-a2" }));
    await until(async () => !!(await outcomes("ct")).find((o) => o.event_key === "k:message:msg-a2")?.outcome, 4000, "A2 처리");
    chk("A2 run_as 없음 + 바깥 사람 → 작업 없음 · 까닭", /run_as/.test((await outcomes("ct")).find((o) => o.event_key === "k:message:msg-a2").outcome) && (await jobs()).length === n0 + 2);
    await setBridge({ id: "ct", run_as: "runner" });
    //  A9 예전 범위 동의 — 앱 판이 넓어지면(web.server = 작업 도구 넷) 앨리스의 동의가 덮지 못한다 → 시작하지 않는다
    await q(`UPDATE org_app SET manifest=$1::jsonb WHERE id='policy'`, [J({ id: "policy", title: "정책 앱", version: "1.0.0", web: { server: {} }, permissions: { tools: TOOLS } })]);
    try {
      await ct(ctMsg({ id: "msg-a9", personType: "manager", personId: "m-alice" }));
      await until(async () => !!(await outcomes("ct")).find((o) => o.event_key === "k:message:msg-a9")?.outcome, 4000, "A9 처리");
      const o9 = (await outcomes("ct")).find((o) => o.event_key === "k:message:msg-a9").outcome;
      chk("A9 예전 범위 동의 → 작업 없음 · 까닭에 덮지 못한 도구", /예전 범위/.test(o9) && /app_job_get/.test(o9) && (await jobs()).length === n0 + 2, o9);
    } finally {
      await q(`UPDATE org_app SET manifest=$1::jsonb WHERE id='policy'`, [J(MANIFEST)]);
    }
  }

  // ── HMAC(깃허브 꼴) · member_types ["*"] ──
  {
    await setBridge({ id: "gh", transport: "webhook", app_id: "policy", route: "/api/gh",
      verify: { kind: "hmac_sha256", name: "X-Hub-Signature-256", prefix: "sha256=", secret_ref: "bridge_webhook:gh" },
      shape: { system: "github", type: "header:x-github-event", key: "header:x-github-delivery", actor: "sender.login", member_types: ["*"] } });
    const raw = J({ action: "opened", issue: { number: 7 }, sender: { login: "octocat" } });
    const sig = `sha256=${crypto.createHmac("sha256", GH_SECRET).update(raw).digest("hex")}`;
    const n0 = (await jobs()).length;
    const ok = await post("gh", raw, { "x-hub-signature-256": sig, "x-github-event": "issues", "x-github-delivery": "d-1" });
    const bad = await post("gh", raw.replace("7", "8"), { "x-hub-signature-256": sig, "x-github-event": "issues", "x-github-delivery": "d-2" });
    await until(async () => (await jobs()).length === n0 + 1, 4000, "깃허브 작업");
    const jg = (await jobs()).at(-1);
    chk("H-HMAC 서명 맞음 202 · 본문이 바뀌면 401(본문은 일반 글 · 까닭 «서명» 은 상태에)", ok.status === 202 && bad.status === 401 && bad.body.error === "검증에 실패했습니다"
      && /서명이 맞지 않습니다/.test(mgr.liveBridgeStatus("gh")?.last_rejected ?? ""), J([ok, bad, mgr.liveBridgeStatus("gh")?.last_rejected]));
    chk("A-github member_types [\"*\"] + 신원(system github) → 그 구성원 · 종류 · 열쇠는 머리에서 · 서명 머리는 넘기지 않는다",
      jg.requester === "octo" && jg.b.event_type === "issues" && jg.b.event_key === "k:issues:d-1" && !("x-hub-signature-256" in jg.b.headers) && jg.b.headers["x-github-event"] === "issues", J(jg.b));
    const stranger = J({ action: "opened", sender: { login: "random-person" } });
    await post("gh", stranger, { "x-hub-signature-256": `sha256=${crypto.createHmac("sha256", GH_SECRET).update(stranger).digest("hex")}`, "x-github-event": "issues", "x-github-delivery": "d-3" });
    await until(async () => !!(await outcomes("gh")).find((o) => o.event_key === "k:issues:d-3")?.outcome, 4000, "모르는 사람");
    chk("A-github 신원 표에 없는 사람(member 후보) → 작업 없음 · run_as 로 돌지 않는다", /구성원 매핑 없음/.test((await outcomes("gh")).find((o) => o.event_key === "k:issues:d-3").outcome)
      && (await jobs()).length === n0 + 1);
  }

  // ── 상태 · 목록 · 비밀이 남지 않음 · 지우기 ──
  {
    await sleep(1300);   // 상태는 1초마다 한 번에 적는다
    const list = await cap("org_bridges").handler({}, boss, {});
    const v = list.bridges.find((b) => b.id === "ct");
    chk("상태 — 받은 · 넘긴 · 거른 · 같은 · 검증 실패 수가 org_bridges 에 · 받는 방식마다 만드는 순서",
      v.status.forwarded >= 3 && v.status.filtered >= 5 && v.status.duplicates >= 1 && v.status.rejected >= 2 && v.status.received >= 8 && v.status.failed >= 1 && v.status_from === "this_gateway"
        && Array.isArray(list.setup.webhook) && Array.isArray(list.setup.slack_socket) && list.webhook.verify_kinds.includes("hmac_sha256"), J(v.status));
    const saved = (await q(`SELECT status FROM org_slack_bridge WHERE id='ct'`))[0].status;
    chk("상태가 DB 에도 적힌다(다른 게이트웨이 · 화면이 본다)", saved.forwarded >= 3 && saved.rejected >= 2 && saved.holder === "pgt-hook", J(saved));
    const dump = J(await q(`SELECT * FROM org_slack_bridge`)) + J(await q(`SELECT * FROM org_slack_bridge_event`)) + J(await q(`SELECT body FROM org_app_job`)) + J(invokes)
      + J(await q(`SELECT args FROM mcp_call_log`).catch(() => []));
    chk("H11 검증 비밀 · 라우터 머리 값이 다리 행 · 열쇠 · 작업 · 함수 부르기 어디에도 없다", !dump.includes(CT_TOKEN) && !dump.includes(GH_SECRET) && !dump.includes(TENANT_AUTH));
    const rm = await cap("org_bridge_remove").handler({ id: "ct" }, boss, {});
    const after = await ct(ctMsg());
    chk("지우기 — 곧바로 404 · 열쇠 기록도 지움", rm.removed === true && after.status === 404 && !(await outcomes("ct")).length, J(after));
    const e = await errOf(cap("org_bridge_remove").handler({ id: "ct" }, boss, {}));
    chk("없는 다리 지우기 → 404", e?.status === 404);
  }
} catch (e) {
  fail++;
  console.error("FAIL (예외)", e);
} finally {
  mgr.stopAllBridges();
  mgr.setBridgeDepsForTest(null);
  await new Promise((ok) => hs.close(ok));
  await itemsPool.end().catch(() => {});
  await dbc.end();
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end();
}
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
