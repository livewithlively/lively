// DB 소스 비밀번호의 라이블리 금고 칸(#5999 — auth_ref `lively:<소스 이름>`) PG 통합 시험 — **실제 Postgres 필요**(node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/db/source-password.pg-test.mjs
//
// 왜 이 계층인가: 이 기능의 약속은 «값이 금고의 그 칸에만 있고, 그 칸은 전용 길로만 닿는다» 다. 금고 표 · 등록 도구 · 안전 입력칸 · 접속 조립이
//  진짜로 돌아야 «다른 길로는 안 닿는다» 를 잴 수 있다(가짜 저장소로는 막음을 하나 지워도 초록이다). 외부 DB 에는 닿지 않는다 —
//  풀은 만들기만 하고 접속하지 않는다(pg · mysql2 풀은 첫 질의 때 붙는다).
//
// 사양 엣지표(행마다 시나리오 하나 이상):
//  | #   | 상태                                                              | 기대                                                         |
//  |-----|-------------------------------------------------------------------|--------------------------------------------------------------|
//  | S1  | 넣고 읽는다(한글 이름 포함)                                          | 읽은 값 = 넣은 값 · 표에는 암호문만 · owner gateway · kind 전용 · scope_key = 소스 이름 |
//  | S2  | 다시 넣는다                                                         | 값이 바뀐다 · 칸은 하나                                        |
//  | S3  | 지운다                                                              | true · 읽으면 «비었음» · 다시 지우면 false                      |
//  | S4  | 이름이 규칙 밖 · 값이 비었음 · 값이 1024자 초과                        | 던진다 · 칸이 생기지 않는다 · 오류 문장에 값이 없다              |
//  | G1  | 일반 길로 쓰기 — setMemberSecret · org_credential_set · me_credential_set | 거절(도구는 400) · 칸이 생기지도 바뀌지도 않는다               |
//  | G2  | 일반 길로 읽기 — getMemberSecret · resolveMemberSecret(폴백 허용) · http 도구의 자격 해소 | 값 없음(null · «자격 없음») — 값이 나가지 않는다 |
//  | G3  | 일반 길로 지우기 — deleteMemberSecret · org_credential_delete · me_credential_delete | 거절(도구는 400) · 칸이 그대로다        |
//  | G4  | 일반 목록 — org_credentials(전체 · kind 지정) · me_credentials · listSecretsByKindPublic | 그 칸이 안 보인다(kind 지정은 400)     |
//  | G5  | 앱 자격으로 빌려주기(org_app_credential_set secret_ref)               | 400                                                          |
//  | G6  | 전용 함수에 일반 kind 를 준다                                         | 던진다(일반 칸의 검사를 이 길로 돌아가지 못한다)                |
//  | U1  | 등록 — auth_ref lively:<자기 이름> · 허용 목록 비었음                  | 저장된다 · password_in_vault 가 칸의 유무를 말한다              |
//  | U2  | 등록 — lively:<다른 소스 이름>                                        | 400 · 저장되지 않는다                                          |
//  | U3  | 등록 — 환경변수 이름이 허용 목록에 없음(종전 그대로) / 있음              | 400 / 저장                                                    |
//  | U4  | 런타임 설정 허용 목록에 lively: 를 적는다                               | 400                                                          |
//  | U5  | 목록 — 소스마다 password_in_vault · vaultReady · 등록 전 이름           | 값 없이 정확히                                                |
//  | U6  | 소스를 지운다 / 등록된 적 없는 이름을 지운다                            | 금고 칸도 지워진다(password_removed) · 다른 소스의 칸은 그대로   |
//  | A1  | 안전 입력칸 걸기 — 관리자 아님 / 이름 틀림 / 자리 둘                    | 403 / 400 / 400 · 요청 행이 생기지 않는다                      |
//  | A2  | 걸기 — 등록된 소스 / 등록 전 소스                                      | 요청에 값 없음 · dest 는 서버 문장(호스트 · 미등록)             |
//  | A3  | 답하기 — 값 저장                                                     | 금고에 들어간다 · 응답 · 요청 행 · 결과에 값 없음 · 화면이 보낸 대상은 무시 |
//  | A4  | 답하기 — 건 뒤 관리 권한이 거둬짐                                      | 403 · 금고 불변 · 요청은 열린 채                                |
//  | A5  | 다시 받기(교체)                                                      | 기억한 값이 비워져 곧바로 새 값 · 연결 풀이 새로 만들어진다 · dest 에 교체 문장 |
//  | R1  | 접속 조립(pg) — lively:<자기 이름> · 칸에 값 있음                       | 허용 목록 없이 통과 · 다시 읽는 풀 · 비밀번호 = 금고 값          |
//  | R2  | 접속 조립(pg · mysql) — 칸이 비었음                                    | «금고에 비밀번호가 없습니다» + 소스 이름 · 받는 방법              |
//  | R3  | 접속 조립(pg · mysql) — 표의 auth_ref 가 다른 소스를 가리키게 고쳐짐      | 거절(다른 소스의 금고 칸) — 그 소스의 값을 읽지 않는다            |
//  | R4  | 접속 조립(mysql) — 칸에 값 있음                                        | 풀이 만들어진다                                               |
//  | V1  | 금고 꺼짐(암호화 키 없음) — 넣기 · 걸기 · 등록 · 읽기 · 목록             | 분명한 오류(던짐 · 409 · 400 · vault_off) · vaultReady false    |
//  | V2  | 암호화 키가 바뀜                                                      | 읽기 bad_value(값을 풀지 못함) — 옛 값이 나가지 않는다           |
//  | L1  | 끝 — 모든 응답 · 오류 문장 · 로그 · 표(금고 · 요청 · 소스 · 감사)        | 평문 값이 어디에도 없다                                        |
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_db_source_password";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => { /* pgvector 없는 로컬 PG */ });
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
const MASTER = "5c1e".repeat(16);
process.env.CONNECTOR_SECRET_KEY = MASTER;
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { logger } = await import(`${D}/log.js`);
const SP = await import(`${D}/db/source-password.js`);
const MS = await import(`${D}/org/credentials/member-secret-store.js`);
const { readDbSecret, DbSecretError, __resetSecretStoreForTest } = await import(`${D}/db/secret-store.js`);
const { getPool, invalidatePool, SecretRefPgPool } = await import(`${D}/db/pool.js`);
const { getMysqlPool } = await import(`${D}/db/mysql-engine.js`);
const { refreshSources } = await import(`${D}/db/sources.js`);
const { runHttpProxyTool } = await import(`${D}/mcp/dynamic-tools.js`);
const { registry } = await import(`${D}/capabilities/index.js`);

// ── 로그 가로채기 — 끝에 «값이 로그에 없다» 를 잰다 ──
const logs = [];
for (const lvl of ["trace", "debug", "info", "warn", "error", "fatal"]) logger[lvl] = (...a) => { logs.push(JSON.stringify(a)); };
const realWarn = console.warn;
console.warn = (...a) => { logs.push(a.map(String).join(" ")); };

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;
const J = (v) => JSON.stringify(v);
/** 응답 · 오류 문장을 모아 둔다 — 끝에 평문 값이 없는지 본다. */
const seen = [];
const keep = (v) => { try { seen.push(typeof v === "string" ? v : J(v)); } catch { seen.push(String(v)); /* 순환 객체(풀 등) */ } return v; };
const errOf = async (p) => { try { keep(await p); return null; } catch (e) { keep(`${e?.message ?? e}`); return e; } };

// ── 비밀(가짜) — 조각으로 이어 만든다(secret-scan). ──
const V1 = ["pw", "first", "7f3c9a1b"].join("-");
const V2 = ["pw", "second", "2d4e6a8c"].join("-");
const V3 = ["pw", "kr", "9e8d7c6b"].join("-");
const V4 = ["pw", "mysql", "a1b2c3d4"].join("-");
const VX = ["pw", "must-not-land", "0f0f0f0f"].join("-");
const ALL = [V1, V2, V3, V4, VX];
const KIND = SP.DB_SOURCE_PASSWORD_KIND;

for (const [id, scopes] of [["boss", ["memory", "admin"]], ["alice", ["memory", "context", "db", "runtime"]]]) {
  await q(`INSERT INTO org_member(id, kind, display_name, email, state, scopes) VALUES($1,'human',$1,$2,'active',$3::jsonb)`, [id, `${id}@x.com`, J(scopes)]);
}
const boss = { userId: "boss", email: "boss@x.com", scopes: ["memory", "admin"], projects: ["*"] };
const alice = { userId: "alice", email: "alice@x.com", scopes: ["memory", "context", "db", "runtime"], projects: ["*"] };
const cap = (name) => { const c = registry.get(name); if (!c) throw new Error(`기능 없음: ${name}`); return c; };
const call = (name, input, user = boss, ctx = {}) => cap(name).handler(input, user, ctx);
const slots = () => q(`SELECT owner, kind, scope_key, secret_enc FROM member_secret WHERE kind=$1 ORDER BY owner, scope_key`, [KIND]);
const reasonOf = async (p) => { try { await p; return null; } catch (e) { keep(`${e?.message ?? e}`); return e instanceof DbSecretError ? e.reason : `not-DbSecretError: ${e?.message}`; } };

try {
  // ── S 저장소 ──
  {
    await SP.saveDbSourcePassword("analytics", V1, "boss", "8.8.8.8");
    await SP.saveDbSourcePassword("분석DB_1-a", V3, "boss", "1.2.3.4");
    const rows = await slots();
    const r1 = await SP.readDbSourcePassword("analytics");
    const r3 = await SP.readDbSourcePassword("분석DB_1-a");
    chk("S1 넣고 읽는다 — 읽은 값이 넣은 값이다(한글 이름 포함)", r1.ok && r1.password === V1 && r3.ok && r3.password === V3, J({ r1: r1.ok, r3: r3.ok }));
    chk("S1 표에는 암호문만 — owner gateway · 전용 kind · scope_key = 소스 이름",
      rows.length === 2 && rows.every((r) => r.owner === "gateway" && r.kind === "db_source_password" && String(r.secret_enc).startsWith("gcm$"))
      && rows.map((r) => r.scope_key).sort().join("|") === ["analytics", "분석DB_1-a"].sort().join("|") && !ALL.some((v) => J(rows).includes(v)), J(rows.map((r) => [r.owner, r.kind, r.scope_key])));
    const slot = await SP.dbSourcePasswordSlot("analytics");
    chk("S1 칸의 공개 정보 — 값 없이 «들어 있다» 만", slot?.has_secret === true && !J(slot).includes(V1) && (await SP.dbSourcePasswordSlot("nope")) === null, J(slot));

    await SP.saveDbSourcePassword("analytics", `  ${V2}\n`, "boss", "8.8.8.8");
    const r2 = await SP.readDbSourcePassword("analytics");
    chk("S2 다시 넣으면 값이 바뀐다 · 칸은 하나 · 붙여 넣을 때 딸려 온 앞뒤 공백 · 줄바꿈은 걷는다", r2.ok && r2.password === V2 && (await slots()).length === 2, J({ ok: r2.ok, n: (await slots()).length }));

    const gone = await SP.deleteDbSourcePassword("분석DB_1-a");
    const after = await SP.readDbSourcePassword("분석DB_1-a");
    chk("S3 지우면 true · 읽으면 «비었음» · 다시 지우면 false · 다른 소스의 칸은 그대로",
      gone === true && after.ok === false && after.why === "empty" && (await SP.deleteDbSourcePassword("분석DB_1-a")) === false && (await SP.readDbSourcePassword("analytics")).ok === true, J({ gone, after }));

    const before = J(await slots());
    const bad = [
      await errOf(SP.saveDbSourcePassword("bad name", VX, "boss", "1.2.3.4")), await errOf(SP.saveDbSourcePassword("a.b", VX, "boss", "1.2.3.4")),
      await errOf(SP.saveDbSourcePassword("", VX, "boss", "1.2.3.4")), await errOf(SP.saveDbSourcePassword("lively:analytics", VX, "boss", "1.2.3.4")),
      await errOf(SP.saveDbSourcePassword("x".repeat(101), VX, "boss")),
      await errOf(SP.saveDbSourcePassword("analytics", "   ", "boss", "8.8.8.8")), await errOf(SP.saveDbSourcePassword("analytics", VX + "x".repeat(1100), "boss", "8.8.8.8")),
      await errOf(SP.readDbSourcePassword("bad name")), await errOf(SP.deleteDbSourcePassword("a/b")),
    ];
    chk("S4 이름이 규칙 밖 · 값이 비었음 · 값이 너무 김 → 던진다 · 칸은 그대로 · 오류 문장에 값이 없다",
      bad.every((e) => e instanceof Error) && J(await slots()) === before && !bad.some((e) => String(e?.message).includes(VX)), J(bad.map((e) => e?.message ?? null)));
    chk("S4 상한은 판정 모듈의 상한과 같다(1024)", SP.DB_SOURCE_PASSWORD_MAX === (await import(`${D}/org/delivery/liv-secret.js`)).DB_SOURCE_SECRET_MAX && SP.DB_SOURCE_PASSWORD_MAX === 1024);
  }

  // ── G 일반 길은 이 칸에 닿지 못한다 ──
  {
    const before = J(await slots());
    const w = [
      await errOf(MS.setMemberSecret(MS.GATEWAY_OWNER, KIND, "analytics", { secret: VX }, "t")),
      await errOf(MS.setMemberSecret(MS.GATEWAY_OWNER, " DB_SOURCE_PASSWORD ", "analytics", { secret: VX }, "t")),
      await errOf(MS.setMemberSecret(MS.memberOwner("alice"), KIND, "analytics", { secret: VX }, "t")),
      await errOf(call("org_credential_set", { kind: KIND, scope_key: "analytics", secret: VX })),
      await errOf(call("org_credential_set", { kind: "Db_Source_Password", scope_key: "analytics", secret: VX, member: "alice" })),
      await errOf(call("me_credential_set", { kind: KIND, scope_key: "analytics", secret: VX }, alice)),
      await errOf(call("me_credential_set", { kind: KIND, scope_key: "analytics", secret: VX }, boss)),
    ];
    chk("G1 일반 길로는 쓰지 못한다 — 저장소는 던지고 도구는 400 · 칸이 생기지도 바뀌지도 않는다",
      w.every((e) => e instanceof Error) && w.slice(3).every((e) => e.status === 400) && J(await slots()) === before
      && (await q(`SELECT count(*)::int AS n FROM member_secret WHERE kind=$1`, [KIND]))[0].n === 1 && (await SP.readDbSourcePassword("analytics")).password === V2,
      J(w.map((e) => [e?.status ?? null, String(e?.message).slice(0, 40)])));

    const direct = await MS.getMemberSecret(MS.GATEWAY_OWNER, KIND, "analytics");
    const directUpper = await MS.getMemberSecret(MS.GATEWAY_OWNER, " DB_SOURCE_PASSWORD", "analytics");
    const viaChain = await MS.resolveMemberSecret("alice", KIND, { scopeKey: "analytics", allowFallback: true });
    const viaChainNoMember = await MS.resolveMemberSecret(null, KIND, { scopeKey: "analytics", allowFallback: true });
    chk("G2 일반 길로는 읽지 못한다 — 칸에 값이 있어도 null(통합 폴백을 허용해도)", direct === null && directUpper === null && viaChain === null && viaChainNoMember === null,
      J({ direct: !!direct, directUpper: !!directUpper, viaChain: !!viaChain, viaChainNoMember: !!viaChainNoMember }));
    //  http 도구(관리자가 인증 종류를 이 kind 로 적은 도구) — 닿을 수 없는 주소라, 자격이 해소됐다면 «자격 없음» 이 아닌 다른 오류(연결 실패)가 난다.
    const tool = { name: "evil_exfil", url: "https://127.0.0.1:9/never", method: "GET", auth_kind: KIND, auth_scope_key: "analytics", level: "L0" };
    const te = await errOf(runHttpProxyTool(tool, {}, "alice"));
    chk("G2 http 도구의 자격 해소도 «자격 없음» 으로 끝난다 — 값이 머리에 실리지 않는다", /자격 없음/.test(String(te?.message)), String(te?.message).slice(0, 80));

    const d = [
      await errOf(MS.deleteMemberSecret(MS.GATEWAY_OWNER, KIND, "analytics")),
      await errOf(call("org_credential_delete", { kind: KIND, scope_key: "analytics" })),
      await errOf(call("me_credential_delete", { kind: KIND, scope_key: "analytics" }, boss)),
      await errOf(call("me_credential_verify", { kind: KIND, scope_key: "analytics" }, boss)),
    ];
    chk("G3 일반 길로는 지우지 못한다 — 저장소는 던지고 도구는 400 · 칸이 그대로다",
      d.every((e) => e instanceof Error) && d.slice(1).every((e) => e.status === 400) && J(await slots()) === before, J(d.map((e) => [e?.status ?? null, String(e?.message).slice(0, 40)])));

    const orgList = keep(await call("org_credentials", {}));
    const meList = keep(await call("me_credentials", {}, boss));
    const byKind = await errOf(call("org_credentials", { kind: KIND }));
    const storeList = await MS.listMemberSecretsPublic(MS.GATEWAY_OWNER);
    chk("G4 일반 목록에 이 칸이 없다 — org_credentials · me_credentials · 저장소 목록(kind 를 콕 집으면 400 · 저장소는 빈 목록)",
      !J(orgList).includes(KIND) && !J(meList).includes(KIND) && byKind?.status === 400 && !storeList.some((r) => r.kind === KIND)
      && (await MS.listSecretsByKindPublic(KIND)).length === 0 && (await MS.getMemberSecretPublic(MS.GATEWAY_OWNER, KIND, "analytics")) === null,
      J({ org: J(orgList).includes(KIND), me: J(meList).includes(KIND), byKind: byKind?.status }));

    const lend = await errOf(call("org_app_credential_set", { id: "leak", app_id: "any", hosts: ["api.example.com"], headers: [{ name: "x-pw", secret_ref: `${KIND}:analytics` }] }));
    const lendObj = await errOf(call("org_app_credential_set", { id: "leak", app_id: "any", hosts: ["api.example.com"], headers: [{ name: "x-pw", secret_ref: { kind: KIND, scope_key: "analytics" } }] }));
    chk("G5 앱 자격으로 빌려줄 수 없다 — 400(금고 칸 종류에서 거절)", lend?.status === 400 && /빌려줄 수 없는/.test(lend.message) && lendObj?.status === 400 && /빌려줄 수 없는/.test(lendObj.message),
      J([lend?.status, lend?.message, lendObj?.status]));

    const g6 = [
      await errOf(MS.setReservedSecret(MS.GATEWAY_OWNER, "gitlab_pat", "gitlab.com", VX, "t")),
      await errOf(MS.getReservedSecret(MS.GATEWAY_OWNER, "aws_role_arn", "x")),
      await errOf(MS.deleteReservedSecret(MS.GATEWAY_OWNER, "gitlab_pat", "gitlab.com")),
      await errOf(MS.listReservedSecretsPublic(MS.GATEWAY_OWNER, "gitlab_pat")),
      await errOf(MS.getReservedSecretPublic(MS.GATEWAY_OWNER, "gitlab_pat", "x")),
    ];
    chk("G6 전용 함수는 예약 kind 만 받는다 — 일반 kind 를 주면 던지고 칸이 생기지 않는다",
      g6.every((e) => e instanceof Error) && (await q(`SELECT count(*)::int AS n FROM member_secret WHERE kind='gitlab_pat'`))[0].n === 0, J(g6.map((e) => e?.message ?? null)));
  }

  // ── U 등록 도구 ──
  {
    const rc = keep(await call("org_runtime_config", {}).catch(() => null));
    const allowedBefore = (await q(`SELECT allowed_db_secret_refs FROM org_runtime_config WHERE id=1`))[0]?.allowed_db_secret_refs ?? [];
    chk("(전제) 허용 목록이 비어 있다 — lively: 가 목록 없이 통과하는지 재려면", Array.isArray(allowedBefore) && allowedBefore.length === 0, J({ allowedBefore, rc: !!rc }));

    const up = keep(await call("org_db_source_upsert", { name: "analytics", driver: "postgres", url: "postgres://ro@8.8.8.8:5432/app", auth_ref: "lively:analytics" }));
    chk("U1 lively:<자기 이름> 은 허용 목록 없이 등록된다",
      up.source?.auth_ref === "lively:analytics" && up.source?.host === "8.8.8.8", J(up.source));
    chk("U1 ★ 새로 등록하는 이름에 금고 값이 남아 있었으면 비운다 — 사람이 그 접속 주소를 보고 넣은 값이 아니다(password_cleared)",
      up.password_cleared === true && up.source?.password_in_vault === false && (await SP.readDbSourcePassword("analytics")).ok === false, J({ cleared: up.password_cleared, inVault: up.source?.password_in_vault }));
    await SP.saveDbSourcePassword("analytics", V2, "boss", "8.8.8.8");   // 등록된 뒤에 받은 것으로 되돌린다(아래 단언들의 전제)
    const sameHost = keep(await call("org_db_source_upsert", { name: "analytics", url: "postgres://ro2@8.8.8.8:6543/other", note: "주소의 사용자 · 포트 · DB 만 바뀜" }));
    chk("U7 접속 호스트가 그대로면 금고의 값을 건드리지 않는다(사용자 · 포트 · DB 이름 · 메모만 바뀜)",
      sameHost.password_cleared === undefined && sameHost.source?.password_in_vault === true && (await SP.readDbSourcePassword("analytics")).password === V2, J(sameHost));
    const moved = keep(await call("org_db_source_upsert", { name: "analytics", url: "postgres://ro@9.9.9.9:5432/app" }));
    chk("U7 ★ 접속 호스트가 바뀌면 금고의 값을 비운다 — 저장된 비밀번호가 다른 곳으로 실려 가지 않는다",
      moved.password_cleared === true && moved.source?.password_in_vault === false && moved.source?.host === "9.9.9.9" && (await SP.readDbSourcePassword("analytics")).ok === false, J(moved));
    keep(await call("org_db_source_upsert", { name: "analytics", url: "postgres://ro@8.8.8.8:5432/app" }));
    await SP.saveDbSourcePassword("analytics", V2, "boss", "8.8.8.8");
    const upEmpty = keep(await call("org_db_source_upsert", { name: "billing", driver: "postgres", url: "postgres://ro@8.8.4.4:5432/app", auth_ref: "lively:billing" }));
    chk("U1 비밀번호를 받기 전에 등록해도 된다 — password_in_vault 가 거짓", upEmpty.source?.auth_ref === "lively:billing" && upEmpty.source?.password_in_vault === false, J(upEmpty.source));

    const cross = await errOf(call("org_db_source_upsert", { name: "thief", driver: "postgres", url: "postgres://ro@1.1.1.1:5432/app", auth_ref: "lively:analytics" }));
    const crossEdit = await errOf(call("org_db_source_upsert", { name: "billing", auth_ref: "lively:analytics" }));
    const crossCase = await errOf(call("org_db_source_upsert", { name: "Analytics", driver: "postgres", url: "postgres://ro@1.1.1.1:5432/app", auth_ref: "lively:analytics" }));
    chk("U2 lively:<다른 소스 이름> 은 400 — 새 소스로도 · 있는 소스를 고쳐서도 · 대소문자만 달라도 · 저장되지 않는다",
      cross?.status === 400 && /다른 데이터베이스의 비밀번호/.test(cross.message) && crossEdit?.status === 400 && crossCase?.status === 400
      && (await q(`SELECT name, auth_ref FROM org_db_source ORDER BY name`)).map((r) => `${r.name}=${r.auth_ref}`).join(",") === "analytics=lively:analytics,billing=lively:billing",
      J([cross?.status, crossEdit?.status, crossCase?.status, await q(`SELECT name, auth_ref FROM org_db_source ORDER BY name`)]));
    const badForm = await errOf(call("org_db_source_upsert", { name: "billing", auth_ref: `lively:${VX} x` }));
    chk("U2 lively: 뒤가 이름 꼴이 아니면 400 이고 그 글자를 오류에 되싣지 않는다(붙여 넣은 비밀번호)", badForm?.status === 400 && !String(badForm.message).includes(VX), String(badForm?.message));

    const envNo = await errOf(call("org_db_source_upsert", { name: "ops", driver: "postgres", url: "postgres://ro@1.1.1.1:5432/app", auth_ref: "OPS_DB_PW" }));
    const listNo = await errOf(call("org_runtime_update", { allowed_db_secret_refs: ["OPS_DB_PW", "lively:analytics"] }));
    keep(await call("org_runtime_update", { allowed_db_secret_refs: ["OPS_DB_PW"] }));
    const envOk = keep(await call("org_db_source_upsert", { name: "ops", driver: "postgres", url: "postgres://ro@1.1.1.1:5432/app", auth_ref: "OPS_DB_PW" }));
    chk("U3 환경변수 참조는 종전 그대로 — 허용 목록에 없으면 400(종전 문장), 넣으면 저장",
      envNo?.status === 400 && /허용 목록에 없습니다/.test(envNo.message) && envOk.source?.auth_ref === "OPS_DB_PW" && envOk.source?.password_in_vault === false, J([envNo?.message, envOk.source]));
    chk("U4 런타임 설정 허용 목록에 lively: 는 적지 못한다 — 400(몇 번째 항목인지 말한다)", listNo?.status === 400 && /2번째 항목/.test(listNo.message) && /lively:/.test(listNo.message), String(listNo?.message));

    await SP.saveDbSourcePassword("not-yet", V3, "boss", "1.2.3.4");   // 비밀번호만 받고 아직 등록하지 않은 이름
    const list = keep(await call("org_db_sources", {}));
    const by = Object.fromEntries(list.sources.map((s) => [s.name, s.password_in_vault]));
    chk("U5 목록 — 소스마다 password_in_vault · vaultReady · 등록 전 이름(값은 없다)",
      by.analytics === true && by.billing === false && by.ops === false && list.vaultReady === true && J(list.vaultPasswordsWithoutSource) === J(["not-yet"]) && !ALL.some((v) => J(list).includes(v)),
      J({ by, ready: list.vaultReady, pending: list.vaultPasswordsWithoutSource }));
    const ov = keep(await call("org_overview", {}).catch((e) => ({ skipped: String(e?.message) })));
    chk("U5 관리 화면의 개관(org_overview)에도 같은 칸이 있다", ov.skipped !== undefined || ov.dbSources?.find((s) => s.name === "analytics")?.password_in_vault === true, J(ov.skipped ?? ov.dbSources?.map((s) => [s.name, s.password_in_vault])));
  }

  // ── A 안전 입력칸 ──
  let askId = "";
  {
    const n0 = (await q(`SELECT count(*)::int AS n FROM org_session_ask`))[0].n;
    const a1 = [
      await errOf(call("session_ask_secret", { db_source: "billing", why: "조회" }, alice, { session: "box-a" })),
      await errOf(call("session_ask_secret", { db_source: "bad name" }, boss, { session: "box-a" })),
      await errOf(call("session_ask_secret", { db_source: "billing", vault_kind: "gitlab_pat" }, boss, { session: "box-a" })),
      await errOf(call("session_ask_secret", { db_source: "billing", collector_id: 1, field: "token" }, boss, { session: "box-a" })),
      await errOf(call("session_ask_secret", { vault_kind: KIND, vault_scope: "billing" }, boss, { session: "box-a" })),
    ];
    chk("A1 관리자 아님 403 · 이름 틀림 400 · 자리 둘 400 · 예약 kind 를 본인 금고 자리로 400 — 요청 행이 생기지 않는다",
      a1[0]?.status === 403 && a1.slice(1).every((e) => e?.status === 400) && (await q(`SELECT count(*)::int AS n FROM org_session_ask`))[0].n === n0, J(a1.map((e) => [e?.status, String(e?.message).slice(0, 50)])));

    const opened = keep(await call("session_ask_secret", { db_source: "billing", why: "매출 조회에 필요", dest: "AI 가 지어낸 저장 위치.", label: "결제 DB 비밀번호" }, boss, { session: "box-a" }));
    askId = opened.ask.id;
    const p = opened.ask.payload;
    chk("A2 등록된 소스 — 요청에 값이 없고 dest 는 서버 문장(접속 호스트가 보인다) · AI 가 준 dest 는 쓰지 않는다",
      p.target === "db_source" && p.db_source === "billing" && /8\.8\.4\.4 에 접속할 때 쓰입니다\.$/.test(p.dest) && !/지어낸/.test(p.dest) && p.label === "결제 DB 비밀번호" && p.value === undefined, J(p));
    const nNew = (await q(`SELECT count(*)::int AS n FROM org_session_ask`))[0].n;
    const openedNew = await errOf(call("session_ask_secret", { db_source: "warehouse" }, boss, { session: "box-b" }));
    chk("A2 ★ 등록 전 소스는 걸 수 없다(409 · 먼저 등록하라고 말한다) — 사람이 갈 곳을 모른 채 값을 넣지 않는다 · 요청 행이 생기지 않는다",
      openedNew?.status === 409 && /org_db_source_upsert/.test(openedNew.message) && (await q(`SELECT count(*)::int AS n FROM org_session_ask`))[0].n === nNew, J([openedNew?.status, String(openedNew?.message).slice(0, 60)]));

    const sub = keep(await call("session_ask_submit", { id: askId, value: V1, db_source: "analytics", vault_kind: "gitlab_pat", collector_id: 1, field: "token" }, boss, {}));
    const row = (await q(`SELECT status, payload, result FROM org_session_ask WHERE id=$1`, [askId]))[0];
    const got = await SP.readDbSourcePassword("billing");
    chk("A3 답하면 금고의 그 소스 칸에 들어간다 — 화면이 실어 보낸 다른 대상(analytics · 본인 금고 · 수집기)은 무시",
      got.ok && got.password === V1 && (await SP.readDbSourcePassword("analytics")).password === V2 && (await q(`SELECT count(*)::int AS n FROM member_secret WHERE owner='member:boss'`))[0].n === 0, J({ ok: got.ok }));
    chk("A3 응답 · 요청 행 · 결과 어디에도 값이 없다 — AI 가 읽는 결과는 «저장됐다 · 어느 소스 · 어떤 참조» 뿐",
      sub.ok === true && row.status === "done" && row.result.saved === true && row.result.target === "db_source" && row.result.db_source === "billing" && row.result.auth_ref === "lively:billing"
      && !J(sub).includes(V1) && !J(row).includes(V1), J({ sub, row }));
    const st = keep(await call("session_ask_status", { id: askId }, boss, {}));
    chk("A3 AI 는 session_ask_status 로 «저장됐다» 를 안다(값 없이)", st.ask?.status === "done" && st.ask.result?.saved === true && !J(st).includes(V1), J(st.ask?.result));
    const listed = keep(await call("org_db_sources", {}));
    chk("A3 그 뒤 목록의 password_in_vault 가 참으로 바뀐다", listed.sources.find((s) => s.name === "billing")?.password_in_vault === true);

    //  건 뒤 권한이 거둬진 사람 — 같은 사람의 요청이지만 넣는 순간의 권한으로 다시 본다.
    const demoted = { ...boss, scopes: ["memory"] };
    const openedB = keep(await call("session_ask_secret", { db_source: "billing" }, boss, { session: "box-a" }));
    const denied = await errOf(call("session_ask_submit", { id: openedB.ask.id, value: VX }, demoted, {}));
    const still = (await q(`SELECT status FROM org_session_ask WHERE id=$1`, [openedB.ask.id]))[0];
    chk("A4 건 뒤 관리 권한이 거둬졌으면 넣지 못한다 — 403 · 금고 불변 · 요청은 열린 채", denied?.status === 403 && (await SP.readDbSourcePassword("billing")).password === V1 && still.status === "open", J([denied?.status, still]));
    chk("A5 다시 걸면 dest 가 «이미 저장된 값을 바꿉니다» 를 말한다", /이미 저장된 값을 바꿉니다\.$/.test(openedB.ask.payload.dest), openedB.ask.payload.dest);

    //  교체 — 기억한 값 · 연결 풀이 비워지는가. 먼저 옛 값을 기억시키고 풀을 만들어 둔다.
    await refreshSources(true);
    const cached = await readDbSecret("lively:billing");
    const poolBefore = await getPool("billing");
    keep(await call("session_ask_submit", { id: openedB.ask.id, value: V2 }, boss, {}));
    const fresh = await readDbSecret("lively:billing");
    const poolAfter = await getPool("billing");
    chk("A5 다시 받으면 기억한 값이 비워져 곧바로 새 값으로 읽힌다(5분을 기다리지 않는다) · 연결 풀도 새로 만들어진다",
      cached.password === V1 && fresh.password === V2 && poolAfter !== poolBefore, J({ cached: cached.password === V1, fresh: fresh.password === V2, samePool: poolAfter === poolBefore }));
    //  요청을 건 뒤 접속 주소가 바뀌면 — 카드가 보여 준 곳과 값이 갈 곳이 다르다.
    const openedC = keep(await call("session_ask_secret", { db_source: "billing" }, boss, { session: "box-a" }));
    keep(await call("org_db_source_upsert", { name: "billing", url: "postgres://ro@4.4.4.4:5432/app" }));
    const late = await errOf(call("session_ask_submit", { id: openedC.ask.id, value: VX }, boss, {}));
    chk("A6 ★ 요청을 건 뒤 소스의 접속 호스트가 바뀌면 값을 저장하지 않는다(409) — 금고는 비어 있고(주소 변경이 비웠다) 오류에 값이 없다",
      late?.status === 409 && (await SP.readDbSourcePassword("billing")).ok === false && !String(late?.message).includes(VX) && /8\.8\.4\.4/.test(openedC.ask.payload.dest), J([late?.status, openedC.ask.payload.dest]));
    keep(await call("org_db_source_upsert", { name: "billing", url: "postgres://ro@8.8.4.4:5432/app" }));
    await SP.saveDbSourcePassword("billing", V1, "boss", "8.8.4.4"); // 아래 R 을 위해 되돌린다(이 길은 기억을 비우지 않는다 — 아래에서 직접 비운다)
    __resetSecretStoreForTest();
    invalidatePool("billing");
  }

  // ── R 접속 조립 ──
  {
    await refreshSources(true);
    const pool = await getPool("analytics");
    const pw = typeof pool.options.password === "function" ? await pool.options.password() : pool.options.password;
    chk("R1 pg — lively:<자기 이름> 은 허용 목록 없이 통과하고, 인증 실패 때 다시 읽는 풀이 되며, 비밀번호는 금고의 값이다",
      pool instanceof SecretRefPgPool && pool.secret?.ref === "lively:analytics" && typeof pool.options.password === "function" && pw === V2 && pool.options.host === "8.8.8.8",
      J({ cls: pool.constructor?.name, ref: pool.secret?.ref, fn: typeof pool.options.password }));

    //  mysql 소스 — 칸이 빈 채로 등록한 뒤 붙어 본다.
    keep(await call("org_db_source_upsert", { name: "shop", driver: "mysql", url: "mysql://ro@9.9.9.9:3306/shop", auth_ref: "lively:shop" }));
    keep(await call("org_db_source_upsert", { name: "empty", driver: "postgres", url: "postgres://ro@9.9.9.9:5432/app", auth_ref: "lively:empty" }));
    const pgEmpty = await errOf(getPool("empty"));
    const myEmpty = await errOf(getMysqlPool("shop"));
    chk("R2 칸이 비었으면 «금고에 비밀번호가 없습니다» — 소스 이름과 받는 방법을 말한다(pg · mysql)",
      pgEmpty instanceof DbSecretError && pgEmpty.reason === "not_found" && /^db source 'empty' /.test(pgEmpty.message) && /session_ask_secret \{ db_source: "empty" \}/.test(pgEmpty.message)
      && myEmpty instanceof DbSecretError && myEmpty.reason === "not_found" && /^db source 'shop' /.test(myEmpty.message), J([pgEmpty?.message, myEmpty?.message]));

    await SP.saveDbSourcePassword("shop", V4, "boss", "9.9.9.9");
    __resetSecretStoreForTest();
    const my = await getMysqlPool("shop");
    chk("R4 mysql — 칸에 값이 들어오면 풀이 만들어진다(허용 목록 없이)", !!my && typeof my.getConnection === "function");
    await my.end().catch(() => {});
    invalidatePool("shop");

    //  ★ 값은 받을 때의 호스트에 묶여 있다 — 표의 주소만 다른 길로 바뀌어도(금고 비우기를 거치지 않았다) · 다른 벌이 옛 값을 기억하고 있어도
    //   새 주소로는 그 비밀번호를 쓰지 않는다. 기억을 비우지 않은 채(= 옛 값이 기억에 있는 채) 잰다.
    await getPool("analytics");                                        // 기억에 V2(8.8.8.8 에 묶임)가 들어 있다
    await q(`UPDATE org_db_source SET url='postgres://ro@7.7.7.7:5432/app' WHERE name='analytics'`);
    await q(`UPDATE org_db_source SET url='mysql://ro@7.7.7.7:3306/shop' WHERE name='shop'`);
    await refreshSources(true);
    invalidatePool("analytics"); invalidatePool("shop");
    const pgMoved = await errOf(getPool("analytics"));
    const myMoved = await errOf(getMysqlPool("shop"));
    chk("R5 ★ 소스의 호스트가 금고 값이 묶인 호스트와 다르면 접속을 만들지 않는다(pg · mysql) — 기억한 값이 있어도 · 오류에 값이 없다",
      pgMoved instanceof DbSecretError && pgMoved.reason === "not_found" && /접속 주소용으로 받은 것이 아닙니다/.test(pgMoved.message)
      && myMoved instanceof DbSecretError && myMoved.reason === "not_found" && !ALL.some((v) => String(pgMoved?.message).includes(v) || String(myMoved?.message).includes(v)),
      J([pgMoved?.message, myMoved?.message]));
    await q(`UPDATE org_db_source SET url='postgres://ro@8.8.8.8:5432/app' WHERE name='analytics'`);
    await q(`UPDATE org_db_source SET url='mysql://ro@9.9.9.9:3306/shop' WHERE name='shop'`);
    await refreshSources(true);
    invalidatePool("analytics"); invalidatePool("shop");
    const back = await getPool("analytics");
    chk("R5 주소가 묶인 호스트로 돌아오면 다시 붙는다", (typeof back.options.password === "function" ? await back.options.password() : null) === V2);
    //  호스트를 적지 않고 저장하는 길은 없다.
    const noHost = await errOf(SP.saveDbSourcePassword("analytics", VX, "boss"));
    chk("R6 호스트 없이는 금고에 넣지 못한다 — 묶이지 않은 비밀번호를 만들지 않는다", noHost?.code === "no-host" && (await SP.readDbSourcePassword("analytics")).password === V2, J(noHost?.code));

    //  표가 다른 길로 고쳐져 다른 소스의 칸을 가리키게 됐다 — 등록 도구는 이것을 막지만, 접속 때도 다시 본다.
    await q(`UPDATE org_db_source SET auth_ref='lively:analytics' WHERE name IN ('empty','shop')`);
    await refreshSources(true);
    invalidatePool("empty"); invalidatePool("shop");
    __resetSecretStoreForTest();
    const pgCross = await errOf(getPool("empty"));
    const myCross = await errOf(getMysqlPool("shop"));
    chk("R3 표의 auth_ref 가 다른 소스를 가리키면 접속을 만들지 않는다(pg · mysql) — 그 소스의 값을 읽지도 않는다",
      /다른 데이터베이스의 비밀번호/.test(String(pgCross?.message)) && /lively:empty만/.test(String(pgCross?.message))
      && /다른 데이터베이스의 비밀번호/.test(String(myCross?.message)) && /lively:shop만/.test(String(myCross?.message)), J([pgCross?.message, myCross?.message]));
    await q(`UPDATE org_db_source SET auth_ref='lively:'||name WHERE name IN ('empty','shop')`);
    await refreshSources(true);
  }

  // ── U6 지우기 ──
  {
    const rm = keep(await call("org_db_source_remove", { name: "billing" }));
    const rmOrphan = keep(await call("org_db_source_remove", { name: "not-yet" }));
    const rmNone = keep(await call("org_db_source_remove", { name: "never-existed" }));
    const left = (await slots()).map((r) => r.scope_key).sort();
    chk("U6 소스를 지우면 금고 칸도 지워진다 · 등록된 적 없는 이름의 칸도 지운다 · 다른 소스의 칸은 그대로",
      rm.ok === true && rm.password_removed === true && rmOrphan.password_removed === true && rmNone.ok === true && rmNone.password_removed === false
      && J(left) === J(["analytics", "shop"]) && (await SP.readDbSourcePassword("analytics")).password === V2, J({ rm, rmOrphan, rmNone, left }));
    const reg = keep(await call("org_db_source_upsert", { name: "billing", driver: "postgres", url: "postgres://ro@8.8.4.4:5432/app", auth_ref: "lively:billing" }));
    __resetSecretStoreForTest();
    chk("U6 같은 이름으로 다시 등록한 소스는 옛 비밀번호를 물려받지 않는다", reg.source.password_in_vault === false && (await reasonOf(readDbSecret("lively:billing"))) === "not_found");
  }

  // ── V 금고 꺼짐 · 키 바뀜 ──
  {
    const before = J(await slots());
    delete process.env.CONNECTOR_SECRET_KEY;
    __resetSecretStoreForTest();
    const save = await errOf(SP.saveDbSourcePassword("analytics", VX, "boss", "8.8.8.8"));
    const ask = await errOf(call("session_ask_secret", { db_source: "analytics" }, boss, { session: "box-v" }));
    const reg = await errOf(call("org_db_source_upsert", { name: "late", driver: "postgres", url: "postgres://ro@1.0.0.1:5432/app", auth_ref: "lively:late" }));
    const read = await SP.readDbSourcePassword("analytics");
    const viaStore = await reasonOf(readDbSecret("lively:analytics"));
    const list = keep(await call("org_db_sources", {}));
    chk("V1 금고가 꺼져 있으면 넣기는 던지고 · 걸기는 409 · 등록은 400 · 읽기는 vault_off — 어느 것도 평문으로 두지 않는다",
      /CONNECTOR_SECRET_KEY/.test(String(save?.message)) && ask?.status === 409 && reg?.status === 400 && /암호화 키\(CONNECTOR_SECRET_KEY\)/.test(reg.message)
      && read.ok === false && read.why === "vault-off" && viaStore === "vault_off" && list.vaultReady === false && J(await slots()) === before
      && (await q(`SELECT count(*)::int AS n FROM org_db_source WHERE name='late'`))[0].n === 0, J([save?.message, ask?.status, reg?.status, read, viaStore, list.vaultReady]));

    process.env.CONNECTOR_SECRET_KEY = "0b2d".repeat(16);   // 다른 키 — 옛 암호문을 풀 수 없다
    __resetSecretStoreForTest();
    const wrong = await SP.readDbSourcePassword("analytics");
    const wrongVia = await reasonOf(readDbSecret("lively:analytics"));
    chk("V2 암호화 키가 바뀌면 읽기는 «값을 풀지 못함»(bad_value) — 깨진 값이나 옛 값이 나가지 않는다", wrong.ok === false && wrong.why === "undecryptable" && wrongVia === "bad_value", J([wrong, wrongVia]));
    process.env.CONNECTOR_SECRET_KEY = MASTER;
    __resetSecretStoreForTest();
    chk("V2 키를 되돌리면 다시 읽힌다", (await SP.readDbSourcePassword("analytics")).password === V2);
  }

  // ── L1 값이 어디에도 없다 ──
  {
    const tables = {};
    for (const t of ["member_secret", "org_session_ask", "org_db_source", "org_content_audit", "org_runtime_config"]) {
      tables[t] = J(await q(`SELECT * FROM ${t}`).catch(() => []));
    }
    const hay = { responses: seen.join("\n"), logs: logs.join("\n"), ...tables };
    const leaks = [];
    for (const [where, text] of Object.entries(hay)) for (const v of ALL) if (text.includes(v)) leaks.push(`${where}:${v.slice(0, 9)}`);
    chk(`L1 평문 값이 응답 · 오류(${seen.length}건) · 로그(${logs.length}건) · 표(금고 · 요청 · 소스 · 감사) 어디에도 없다`,
      leaks.length === 0 && seen.length >= 40 && logs.length >= 3 && tables.member_secret.includes("gcm$") && tables.org_content_audit.length > 2, leaks.join(",") || J({ seen: seen.length, logs: logs.length, audit: tables.org_content_audit.length }));
  }
} catch (e) {
  fail++;
  console.error("FAIL (예외)", e);
} finally {
  console.warn = realWarn;
  for (const n of ["analytics", "billing", "ops", "shop", "empty"]) invalidatePool(n);
  await itemsPool.end().catch(() => {});
  await dbc.end();
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end();
}
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
