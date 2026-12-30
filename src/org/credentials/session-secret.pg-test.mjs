// 비밀값(#6811)의 저장과 입구 — PG 통합 시험. **실제 Postgres 필요**(node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/org/credentials/session-secret.pg-test.mjs
//
// 왜 이 계층인가: 약속이 «값은 이 전용 칸에만 있고, 나가는 길은 샌드박스의 도우미 하나다» 라서 금고 표와 도구들이 진짜로 돌아야 잰다.
// 이름과 값의 규칙은 session-secret-rules.test.ts, 카드의 순수 판정은 liv-secret.test.ts 가 본다. 여기서는 그 규칙이 저장 길에 걸려 있는지만 본다.
//
// 사양(«상태 × 기대»):
//  S1 저장한다(종류 없음 · 파일)            → 표에는 암호문만 · 주인은 본인 · 목록에 이름과 종류
//  S2 같은 이름을 다시 저장                 → 값과 종류가 바뀐다 · 칸은 하나
//  S3 틀린 이름 · 세션이 쓰는 이름 · 빈 값 · 너무 긴 값 · 모르는 종류  → 400 · 저장되지 않는다
//  S4 경계(64자 이름 · 8192자 · 65536자)     → 저장되고 그대로 나온다
//  S5 50개가 찼다                        → 새 이름은 400 · 있던 이름은 바뀐다
//  S6 암호화 키가 없는 서버                 → 503 · 저장되지 않는다
//  S7 세션의 열쇠 · 앱 · 외부 연결로 저장      → 403 · 저장되지 않는다
//  S8 앞뒤에 빈칸이나 빈 줄이 붙은 값          → 잘려서 저장된다. 안의 줄바꿈과 빈칸은 그대로
//  S9 새 이름으로 추가(add)                 → 없던 이름은 저장된다. 있던 이름은 400 · 값도 종류도 그대로
//  R1 받는다(본인의 회수할 수 있는 열쇠)       → 이름 · 종류 · 값. 로그에는 이름만
//  R2 받는다(웹 로그인 · 앱 · 작업 토큰 · 외부 연결 · 고정 열쇠 · 신원 없음)  → 403 · 401
//  R3 저장한 것이 없다 · 남의 것만 있다        → 빈 목록
//  R4 값을 풀지 못한다(암호화 키가 바뀜)       → 그 이름만 빠지고 이름을 알린다
//  D1 지운다 / 없는 이름 · 남의 이름 · 이름이 아닌 것  → 목록과 받기에서 사라진다 / false · 그대로. 저장한 뒤에 막은 이름은 세션에 넣지 않고, 지울 수 있다
//  H1 세션에 넣을 것이 있나                  → 없음 · AI 계정과 겹치는 이름뿐이면 아니오, 하나라도 있으면 예. 남의 것은 보지 않는다
//  A1 회사 AWS 역할(#6813)이 없다             → 빈 목록 · 세션에 넣을 것이 없다
//  A2 조직의 역할이 있다                      → 구분 이름과 리전만 나간다(ARN · ExternalId 는 없다). 비밀값이 없어도 세션에 넣을 것이 있다
//  A3 같은 구분 이름의 구성원 역할              → 그 사람에게는 그것이, 남에게는 조직 것이 나간다. 그 사람만의 역할은 남에게 없다
//  A4 ARN 이나 리전이 빈 등록                 → 빠진다. 구성원 것이 비었으면 조직 것으로 넘어가지 않는다(발급도 그렇게 거절한다)
//  A5 등록을 지운다                          → 목록에서 사라진다
//  G1 금고의 일반 길(본인 · 조직 · 외부 도구 인증)  → 쓰기 · 지우기 400 · 목록에 없음 · 읽히지 않는다
//  C1 입력칸 — 걸고, 사람이 화면에서 답한다      → 그 이름으로 저장 · 요청이 끝난다 · 응답과 요청 행에 값이 없다
//  C2 입력칸 — 세션의 열쇠로 스스로 답한다       → 403 · 저장되지 않는다 · 요청은 열린 채
//  C3 입력칸 — 건 뒤 다른 화면에서 저장했다       → 닫힌다. 걸기 전부터 있던 값이면 열려 있다
//  L1 끝                                 → 값이 응답 · 오류 · 로그 · 표 어디에도 없다(받기의 답은 뺀다)
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_session_secret";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => { /* pgvector 없는 로컬 PG */ });
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
const MASTER = "6b11".repeat(16);
process.env.CONNECTOR_SECRET_KEY = MASTER;
const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { logger } = await import(`${D}/log.js`);
const SS = await import(`${D}/org/credentials/session-secret.js`);
const MS = await import(`${D}/org/credentials/member-secret-store.js`);
const { runHttpProxyTool } = await import(`${D}/mcp/dynamic-tools.js`);
const { registry } = await import(`${D}/capabilities/index.js`);

const logs = [];
for (const lvl of ["trace", "debug", "info", "warn", "error", "fatal"]) logger[lvl] = (...a) => { logs.push(JSON.stringify(a)); };

let pass = 0, fail = 0;
const J = (v) => JSON.stringify(v);
const eq = (n, got, want) => { if (J(got) === J(want)) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n}\n   얻음 ${J(got)}\n   기대 ${J(want)}`); } };
const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;
/** 응답과 오류 문장을 모아 둔다 — 끝에 값이 없는지 본다. */
const seen = [];
const cap = (name) => { const c = registry.get(name); if (!c) throw new Error(`기능 없음: ${name}`); return c; };
const raw = (name, input, user, ctx = {}) => cap(name).handler(input, user, ctx);
const call = async (name, input, user, ctx) => { const r = await raw(name, input, user, ctx); seen.push(J(r)); return r; };
/** 거절된 상태 코드. 거절되지 않았으면 0. */
const refused = async (p) => { try { await p; return 0; } catch (e) { seen.push(String(e?.message)); return e?.status ?? -1; } };

for (const id of ["ann", "bob", "cho", "dan"]) await q(`INSERT INTO org_member(id, kind, display_name, email, state, scopes) VALUES($1,'human',$1,$2,'active','["memory","admin"]'::jsonb)`, [id, `${id}@x.com`]);
const who = (userId, over) => ({ userId, email: `${userId}@x.com`, scopes: ["memory", "admin"], projects: ["*"], ...over });
//  사람의 화면(웹 로그인) · 샌드박스 세션의 열쇠.
const screen = (id) => who(id, { tokenSource: "session" }), key = (id) => who(id, { tokenSource: "db", tokenHashPrefix: "ab".repeat(8) });
const set = (id, name, value, type) => call("me_session_secret_set", { name, value, ...(type ? { type } : {}) }, screen(id));
const list = async (id) => (await call("me_session_secrets", {}, key(id))).secrets.map((s) => [s.name, s.type, s.auto]);
const lease = async (id) => raw("me_session_secret_lease", {}, key(id));
const values = async (id) => (await lease(id)).secrets.map((s) => [s.name, s.type, s.auto, s.value]);
const rows = () => q(`SELECT owner, scope_key, secret_enc FROM member_secret WHERE kind='session_secret' ORDER BY owner, scope_key`);

// ── 비밀(가짜) — 조각으로 이어 만든다(secret-scan). ──
const v = (n) => ["val", n, "6b1c9e42"].join("-");
const [V1, V2, V3, V4, V5, VX] = ["one", "two", "file", "bob", "card", "must-not-land"].map(v);

try {
  eq("R3 저장한 것이 없으면 빈 목록이다", [await list("ann"), await lease("ann")], [[], { secrets: [], unreadable: [], aws: [] }]);
  eq("H1 저장한 것이 없으면 세션에 넣을 것도 없다", await SS.hasSessionSecrets("ann"), false);
  await set("ann", "OPENAI_API_KEY", V1);
  eq("H1 AI 계정과 겹치는 이름뿐이면 세션에 넣을 것이 없다", [await SS.hasSessionSecrets("ann"), await list("ann")], [false, [["OPENAI_API_KEY", "env", false]]]);

  await set("ann", "NPM_TOKEN", V1); await set("ann", "GCP_KEY", `${V3}\n둘째 줄`, "file"); await set("bob", "NPM_TOKEN", V4);
  eq("S1 저장한 이름과 종류가 목록에 있다", await list("ann"), [["GCP_KEY", "file", true], ["NPM_TOKEN", "env", true], ["OPENAI_API_KEY", "env", false]]);
  eq("S1 표에는 암호문만 있고 주인은 본인이다", (await rows()).map((r) => [r.owner, r.scope_key, String(r.secret_enc).startsWith("gcm$")]),
    [["member:ann", "GCP_KEY", true], ["member:ann", "NPM_TOKEN", true], ["member:ann", "OPENAI_API_KEY", true], ["member:bob", "NPM_TOKEN", true]]);
  eq("H1 하나라도 있으면 넣을 것이 있다. 남의 것은 보지 않는다", [await SS.hasSessionSecrets("ann"), await SS.hasSessionSecrets("bob"), await SS.hasSessionSecrets("cho")], [true, true, false]);

  logs.length = 0;
  eq("R1 본인의 열쇠로 값까지 받는다", await values("ann"), [["GCP_KEY", "file", true, `${V3}\n둘째 줄`], ["NPM_TOKEN", "env", true, V1], ["OPENAI_API_KEY", "env", false, V1]]);
  eq("R1 내준 이름과 열쇠를 로그에 남긴다", logs.map((l) => JSON.parse(l)[0]).filter((l) => l.audit === "session_secret_lease").map((l) => [l.user, l.names]), [["ann", ["GCP_KEY", "NPM_TOKEN", "OPENAI_API_KEY"]]]);
  eq("R3 남의 것은 나오지 않는다", [await values("bob"), await values("cho"), await list("cho")], [[["NPM_TOKEN", "env", true, V4]], [], []]);
  {
    const no = [screen("ann"), key("ann"), key("ann"), key("ann"), who("ann", { tokenSource: "static" }), who("ann"), null];
    Object.assign(no[1], { appId: "app" }); Object.assign(no[2], { toolCeiling: [] }); Object.assign(no[3], { oauthClientId: "c" });
    const got = []; for (const u of no) got.push(await refused(raw("me_session_secret_lease", {}, u)));
    eq("R2 웹 로그인 · 앱 · 작업 토큰 · 외부 연결 · 고정 열쇠는 403, 신원이 없으면 401", got, [403, 403, 403, 403, 403, 403, 401]);
    eq("R2 받기는 AI 의 도구가 아니다. 저장도 아니다", ["me_session_secret_lease", "me_session_secret_set", "me_session_secrets", "me_session_secret_delete"].map((n) => cap(n).expose.mcp), [false, false, true, true]);
  }

  await set("ann", "NPM_TOKEN", V2, "file");
  eq("S2 다시 저장하면 값과 종류가 바뀌고 칸은 하나다", (await values("ann")).filter((s) => s[0] === "NPM_TOKEN"), [["NPM_TOKEN", "file", true, V2]]);

  {
    const add = (name, value, type) => refused(raw("me_session_secret_set", { name, value, type, add: true }, screen("bob")));
    eq("S9 추가는 없던 이름만 저장하고, 있던 이름은 바꾸지 않는다", [await add("FRESH", V1), await add("FRESH", VX, "file"), (await values("bob"))[0]], [0, 400, ["FRESH", "env", true, V1]]);
    await call("me_session_secret_delete", { name: "FRESH" }, key("bob"));
  }

  const before = J(await rows());
  {
    const bad = [["1A", VX], ["토큰", VX], ["", VX], ["A".repeat(65), VX], ["PATH", VX], ["lively_token", VX], ["NEW", ""], ["NEW", "  "], ["NEW", "x".repeat(8193)], ["NEW", "x".repeat(65537), "file"], ["NEW", VX, "dir"]];
    const got = []; for (const [name, value, type] of bad) got.push(await refused(raw("me_session_secret_set", { name, value, type }, screen("ann"))));
    eq("S3 저장할 수 없는 이름 · 값 · 종류는 400", got, bad.map(() => 400));
    const others = [key("ann"), Object.assign(screen("ann"), { appId: "app" }), Object.assign(screen("ann"), { oauthClientId: "c" })];
    const by = []; for (const u of others) by.push(await refused(raw("me_session_secret_set", { name: "NEW", value: VX }, u)));
    by.push(await refused(raw("me_session_secret_set", { name: "NEW", value: VX }, screen("ann"), { source: "mcp" })));
    eq("S7 세션의 열쇠 · 앱 · 외부 연결 · AI 의 도구로는 저장할 수 없다", by, [403, 403, 403, 403]);
    delete process.env.CONNECTOR_SECRET_KEY;
    const off = await refused(raw("me_session_secret_set", { name: "NEW", value: VX }, screen("ann")));
    process.env.CONNECTOR_SECRET_KEY = MASTER;
    eq("S6 암호화 키가 없으면 503", off, 503);
    eq("S3 S6 S7 거절된 것은 저장되지 않았다", J(await rows()), before);
  }

  {
    const n64 = "N".repeat(64), big = "y".repeat(65536), env = "z".repeat(8192);
    await SS.saveSessionSecret("cho", { name: n64, value: env }, "cho"); await SS.saveSessionSecret("cho", { name: "BIG", type: "file", value: big }, "cho");
    eq("S4 상한까지는 그대로 저장되고 나온다", (await values("cho")).map((s) => [s[0].length, s[3] === big || s[3] === env]), [[3, true], [64, true]]);
    for (let i = 3; i <= 50; i++) await SS.saveSessionSecret("cho", { name: `K${i}`, value: "v" }, "cho");
    eq("S5 50개가 차면 새 이름은 거절하고, 있던 이름은 바꾼다", [(await list("cho")).length, await refused(raw("me_session_secret_set", { name: "ONE_MORE", value: VX }, screen("cho"))), await refused(raw("me_session_secret_set", { name: "K3", value: "w" }, screen("cho"))),
      (await list("cho")).length, (await values("cho")).find((s) => s[0] === "K3")[3]], [50, 400, 0, 50, "w"]);
  }

  for (const type of ["env", "file"]) {
    await set("bob", "EDGES", `\n  ${V2}  \n 가운데 \n\n끝\n\n`, type);
    eq(`S8 앞뒤 빈칸과 빈 줄만 잘린다(${type})`, (await values("bob")).find((s) => s[0] === "EDGES"), ["EDGES", type, true, `${V2}  \n 가운데 \n\n끝`]);
  }
  await call("me_session_secret_delete", { name: "EDGES" }, key("bob"));

  // ── 금고의 일반 길 ──
  {
    const K = "session_secret", at = J(await rows());
    const w = [
      ["me_credential_set", { kind: K, scope_key: "NPM_TOKEN", secret: VX }], ["me_credential_set", { kind: " Session_Secret ", scope_key: "NPM_TOKEN", secret: VX }],
      ["org_credential_set", { kind: K, scope_key: "NPM_TOKEN", secret: VX, member: "ann" }], ["me_credential_delete", { kind: K, scope_key: "NPM_TOKEN" }],
      ["org_credential_delete", { kind: K, scope_key: "NPM_TOKEN", member: "ann" }], ["org_credentials", { kind: K }],
    ];
    const got = []; for (const [n, i] of w) got.push(await refused(raw(n, i, screen("ann"))));
    eq("G1 금고의 일반 길로는 쓰지도 지우지도 못한다", [got, J(await rows()) === at], [w.map(() => 400), true]);
    const shown = J([await call("me_credentials", {}, screen("ann")), await call("org_credentials", {}, screen("ann"))]);
    eq("G1 금고의 일반 목록에 없고, 일반 조회로 읽히지 않는다", [shown.includes(K), await MS.getMemberSecret("member:ann", K, "NPM_TOKEN"), await MS.resolveMemberSecret("ann", K, { scopeKey: "NPM_TOKEN", allowFallback: true })], [false, null, null]);
    let why = ""; await runHttpProxyTool({ name: "t", url: "https://127.0.0.1:9/never", method: "GET", auth_kind: K, auth_scope_key: "NPM_TOKEN", level: "L0" }, {}, "ann").catch((e) => { why = String(e?.message); });
    eq("G1 외부 도구의 인증에 실리지 않는다", /자격 없음/.test(why), true);
  }

  // ── 지우기 ──
  eq("D1 지우면 true, 없는 이름 · 남의 것만 있는 이름은 false", [
    (await call("me_session_secret_delete", { name: "GCP_KEY" }, key("ann"))).deleted, (await call("me_session_secret_delete", { name: "GCP_KEY" }, key("ann"))).deleted,
    (await call("me_session_secret_delete", { name: "K3" }, key("ann"))).deleted, (await call("me_session_secret_delete", { name: "bad name" }, key("ann"))).deleted], [true, false, false, false]);
  {
    const got = []; for (const name of ["", "a\tb", "x".repeat(201), 3, undefined]) got.push((await call("me_session_secret_delete", { name }, key("ann"))).deleted);
    eq("D1 이름이 아닌 것도 false 다", got, [false, false, false, false, false]);
  }
  await set("bob", "WAS_FINE", V2); await q(`UPDATE member_secret SET scope_key='PATH' WHERE owner='member:bob' AND scope_key='WAS_FINE'`);
  eq("D1 저장한 뒤에 막은 이름은 세션에 넣지 않는다", (await values("bob")).filter((s) => s[2]).map((s) => s[0]), ["NPM_TOKEN"]);
  eq("D1 저장한 뒤에 막은 이름도 지울 수 있다", [(await call("me_session_secret_delete", { name: "PATH" }, key("bob"))).deleted, (await list("bob")).map((s) => s[0])], [true, ["NPM_TOKEN"]]);
  eq("D1 지운 것은 목록과 받기에 없고, 남의 것은 그대로다", [(await list("ann")).map((s) => s[0]), (await values("ann")).map((s) => s[0]), (await list("cho")).length], [["NPM_TOKEN", "OPENAI_API_KEY"], ["NPM_TOKEN", "OPENAI_API_KEY"], 50]);

  // ── 입력칸 ──
  {
    const ask = async (input) => (await call("session_ask_secret", input, key("ann"), { source: "mcp", session: "box-a" })).ask;
    const answer = (id, value, user) => call("session_ask_submit", { id, value, env: "OTHER" }, user);
    const open = async () => (await call("session_ask_list", {}, screen("ann"))).asks.map((a) => a.id);
    const a = await ask({ env: "DEPLOY_KEY", env_file: true, why: "배포" });
    eq("C2 세션의 열쇠로는 스스로 답하지 못한다. 요청은 열려 있다", [await refused(answer(a.id, VX, key("ann"))), (await list("ann")).map((s) => s[0]), await open()], [403, ["NPM_TOKEN", "OPENAI_API_KEY"], [a.id]]);
    const done = await answer(a.id, `${V5}\n끝`, screen("ann"));
    eq("C1 사람이 화면에서 답하면 그 이름과 종류로 저장되고 요청이 끝난다", [done.ask.status, done.ask.result.env, (await values("ann")).filter((s) => s[0] === "DEPLOY_KEY"), await open()], ["done", "DEPLOY_KEY", [["DEPLOY_KEY", "file", true, `${V5}\n끝`]], []]);
    const b = await ask({ env: "NPM_TOKEN" }), c = await ask({ env: "LATER" });
    eq("C3 걸기 전부터 있던 값이면 열려 있고, 저장 위치가 «바꿉니다» 를 말한다", [(await open()).sort(), b.payload.dest.endsWith("이미 저장된 값을 바꿉니다."), c.payload.dest.includes("바꿉니다")], [[b.id, c.id].sort(), true, false]);
    // 앱의 시계가 DB의 앞이나 뒤에 있어도 채워 둔 값과 새로 입력한 값을 구별해야 한다.
    await q(`UPDATE org_session_ask SET payload=jsonb_set(payload,'{at}',to_jsonb(
      created_at + CASE WHEN id=$1 THEN interval '-1 day' ELSE interval '1 day' END
    )) WHERE id IN ($1,$2)`,[b.id,c.id]);
    eq("C3 앱 시각이 DB보다 빠르거나 느려도 요청 전 저장은 교체를 기다린다", (await open()).sort(), [b.id, c.id].sort());
    await set("ann", "LATER", V2);
    eq("C3 건 뒤 다른 화면에서 저장하면 닫힌다", await open(), [b.id]);
    eq("C3 저장할 수 없는 이름은 요청이 생기지 않는다", [await refused(ask({ env: "PATH" })), (await q(`SELECT count(*)::int AS n FROM org_session_ask`))[0].n], [400, 3]);
  }

  // ── 회사 AWS 역할 ── dan 은 저장한 비밀값이 없는 사람이다.
  {
    const arn = (n) => `arn:aws:iam::123456789012:role/${n}`, aws = async (id) => (await lease(id)).aws;
    const role = (scope_key, meta, member) => call("org_credential_set", { kind: "aws_role_arn", scope_key, meta, member }, screen("ann"));
    const drop = (scope_key, member) => call("org_credential_delete", { kind: "aws_role_arn", scope_key, member }, screen("ann"));
    eq("A1 등록된 역할이 없으면 빈 목록이고, 세션에 넣을 것도 없다", [await aws("dan"), await SS.hasSessionSecrets("dan")], [[], false]);
    await role("", { role_arn: arn("read"), region: "us-east-1", external_id: "ext", service: "aws-mcp" }); await role("prod", { role_arn: arn("prod"), region: "us-west-2" });
    const org = [{ scope: "", region: "us-east-1" }, { scope: "prod", region: "us-west-2" }];
    eq("A2 조직의 역할은 구분 이름과 리전만 나간다. 그것만으로도 세션에 넣을 것이 있다", [await aws("dan"), await SS.hasSessionSecrets("dan")], [org, true]);
    await role("prod", { role_arn: arn("write"), region: "eu-west-1" }, "bob"); await role("own", { role_arn: arn("own"), region: "eu-west-3" }, "bob");
    eq("A3 같은 구분 이름이면 구성원 것이 이기고, 남에게는 조직 것만 나간다", [await aws("bob"), await aws("dan")], [[org[0], { scope: "prod", region: "eu-west-1" }, { scope: "own", region: "eu-west-3" }], org]);
    await role("no-region", { role_arn: arn("x") }); await role("no-arn", { region: "us-east-1" }); await role("", { region: "us-east-1" }, "bob");
    process.env.AWS_ACCESS_KEY_ID = process.env.AWS_SECRET_ACCESS_KEY = "fake";
    eq("A4 덜 채운 등록은 빠지고, 발급도 거절한다", [await aws("dan"), (await aws("bob")).map((r) => r.scope), await refused(raw("me_aws_credentials", {}, key("bob"))), await refused(raw("me_aws_credentials", { scope_key: "no-region" }, key("dan")))], [org, ["prod", "own"], 400, 400]);
    delete process.env.AWS_ACCESS_KEY_ID; delete process.env.AWS_SECRET_ACCESS_KEY;
    for (const s of ["", "no-region", "no-arn"]) await drop(s); const less = await aws("dan"); await drop("prod");
    eq("A5 등록을 지우면 목록에서 사라진다", [less, await aws("dan"), await SS.hasSessionSecrets("dan")], [[org[1]], [], false]);
  }

  // ── 암호화 키가 바뀐 서버 ──
  {
    process.env.CONNECTOR_SECRET_KEY = "7c22".repeat(16);
    await SS.saveSessionSecret("bob", { name: "FRESH", value: V2 }, "bob");
    const r = await lease("bob");
    process.env.CONNECTOR_SECRET_KEY = MASTER;
    eq("R4 풀지 못한 이름만 빠지고 그 이름을 알린다", [r.secrets.map((s) => [s.name, s.value]), r.unreadable], [[["FRESH", V2]], ["NPM_TOKEN"]]);
  }

  // ── 값이 어디에도 없다 ──
  {
    const hay = { 응답: seen.join("\n"), 로그: logs.join("\n") };
    for (const t of ["member_secret", "org_session_ask", "org_content_audit"]) hay[t] = J(await q(`SELECT * FROM ${t}`));
    const leaks = Object.entries(hay).flatMap(([where, text]) => [V1, V2, V3, V4, V5, VX].filter((x) => text.includes(x)).map((x) => `${where}:${x}`));
    eq("L1 값이 응답 · 오류 · 로그 · 표 어디에도 없다", [leaks, seen.length > 40, logs.length > 5, hay.member_secret.includes("gcm$")], [[], true, true, true]);
  }
} catch (e) { fail++; console.error("FAIL (예외)", e); } finally {
  await itemsPool.end().catch(() => {});
  await dbc.end();
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end();
}
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
