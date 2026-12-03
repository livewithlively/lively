// 앱 자격의 워크스페이스 격리 PG 통합 시험 — **실제 Postgres(pgvector) 필요**(기본 npm test 체인 밖 · node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/apps/app-credential/app-credential-tenancy.pg-test.mjs
//
// 왜 이 계층인가: 자격 한 줄이 «어느 앱이 어느 호스트를 부르나» 를 정한다 — 그 줄이 다른 워크스페이스에서 보이면 남의 서비스 자격으로 바깥을 부르게 된다.
//  매니지드와 같은 조건(비특권 앱 역할 · ensureTenantPolicies 가 건 강제 행 보안 · 워크스페이스 둘)에서 진짜 능력 핸들러 · 저장소로 돈다.
//  리졸버는 셀프호스트 등록부 모드처럼 «컨텍스트가 없으면 primary» — 워크스페이스를 잃으면 primary 로 조용히 새는 쪽이라, primary 에 아무것도 안 생기는지로 잡는다.
//  엣지 표(spec-app-credential T): T1 같은 자격 id 를 두 워크스페이스가 써도 각자의 앱 · 호스트 · 헤더로 · T2 남의 워크스페이스 자격은 «없음»
//   · T3 자격 · 호출 기록이 제 워크스페이스에만, primary 에는 없다 · T4 한쪽을 지워도 다른 쪽은 산다.
import pg from "pg";
import { execFileSync } from "node:child_process";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_app_credential_rls";
const ROLE = `lvly_app_${DB}`;            // org/tenancy/activate.ts appRoleName(current_database()) 과 같은 이름 — 정책이 이 역할에 걸린다
const ROLE_PW = "pgt-appcred";
const dsnFor = (db, role) => { const u = new URL(BASE); u.pathname = "/" + db; if (role) { u.username = role.name; u.password = role.pw; } return u.toString(); };
const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const J = JSON.stringify;
const TA = { id: "aaaaaaaa-a9c7-4000-8000-00000000000a", slug: "wa" };
const TB = { id: "bbbbbbbb-a9c7-4000-8000-00000000000b", slug: "wb" };

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
const KEY_A = ["ka", "live", "aaaa1111bbbb"].join("_");
const KEY_B = ["kb", "live", "cccc2222dddd"].join("_");

const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`DROP ROLE IF EXISTS ${ROLE}`);
let dbc = null, itemsPool = null, setFetch = null;
try {
  await su.query(`CREATE DATABASE ${DB}`);
  await su.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  const OWNER = dsnFor(DB);
  dbc = new pg.Client({ connectionString: OWNER }); await dbc.connect();
  await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => { /* pgvector 없는 로컬 PG */ });
  const childEnv = { ...process.env, ITEMS_DATABASE_URL: OWNER };
  for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "LIVELY_TENANT_BINDING", "LIVELY_TENANT_ID", "EMBEDDINGS_PROVIDER"]) delete childEnv[k];
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", `
    const { initAllSchemas } = await import(${J(`${D}/boot/schemas.js`)});
    await initAllSchemas({ quiet: true });
    const { ensureTenantPolicies } = await import(${J(`${D}/org/tenancy/activate.js`)});
    const r = await ensureTenantPolicies();
    const { itemsPool } = await import(${J(`${D}/db/client.js`)});
    await itemsPool.end();
    process.stdout.write("\\n@@policies " + JSON.stringify(r) + "\\n");
    process.exit(0);`], { env: childEnv, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 300_000 });
  const policies = JSON.parse(/^@@policies (.+)$/m.exec(out)?.[1] ?? "null");
  await dbc.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
  await dbc.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
  await dbc.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);
  const owner = async (sql, params = []) => (await dbc.query(sql, params)).rows;
  const pol = await owner(`SELECT tablename FROM pg_policies WHERE policyname='tenant_isolation' AND tablename IN ('org_app_credential','org_app_credential_call')`);
  chk("배선 — 자격 표 둘에 워크스페이스 정책이 걸렸다(새 표가 정책 도입부에 자동으로 잡힌다)", pol.length === 2 && policies?.tables > 0, J(pol));

  process.env.ITEMS_DATABASE_URL = dsnFor(DB, { name: ROLE, pw: ROLE_PW });
  process.env.CONNECTOR_SECRET_KEY = "a9c7".repeat(16);
  for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER"]) delete process.env[k];
  const client = await import(`${D}/db/client.js`);
  itemsPool = client.itemsPool;
  const { currentTenant, withTenant } = await import(`${D}/org/tenant-context.js`);
  const { SINGLE_TENANT_ID } = await import(`${D}/db/tenant-column.js`);
  client.installTenantResolver(() => currentTenant()?.id ?? SINGLE_TENANT_ID);
  const inT = (t, fn) => withTenant(t, fn);
  const { upsertApp } = await import(`${D}/org/store/apps.js`);
  const { setMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
  const call = await import(`${D}/apps/app-credential/call.js`);
  setFetch = call.setAppCredentialFetchForTest;
  const { registry } = await import(`${D}/capabilities/index.js`);
  const cap = (n) => registry.get(n);

  const reqs = [];
  setFetch(async (url, opts) => { reqs.push({ url, headers: opts.headers, tenant: currentTenant()?.id ?? null }); return { status: 200, headers: { "content-type": "application/json" }, body: "{}", truncated: false }; });

  for (const tid of [TA.id, TB.id, SINGLE_TENANT_ID]) {
    for (const [id, scopes] of [["alice", ["memory"]], ["boss", ["memory", "admin"]]]) {
      await owner(`INSERT INTO org_member(tenant_id, id, kind, display_name, email, state, scopes) VALUES($1,$2,'human',$2,$3,'active',$4::jsonb)`, [tid, id, `${id}@x.com`, JSON.stringify(scopes)]);
    }
  }
  await setMemberSecret(GATEWAY_OWNER, "svc_key", "a", { secret: KEY_A }, "t");
  await setMemberSecret(GATEWAY_OWNER, "svc_key", "b", { secret: KEY_B }, "t");
  const boss = { userId: "boss", email: "boss@x.com", scopes: ["memory", "admin"], projects: ["*"] };
  const srv = (app) => ({ userId: "alice", email: "", scopes: ["memory"], projects: ["*"], appId: app, appServer: true, appAddress: "pub" });
  for (const t of [TA, TB]) {
    await inT(t, () => upsertApp({ id: `app-${t.slug}`, title: t.slug, version: "1.0.0", manifest: { id: `app-${t.slug}`, web: { server: {} }, permissions: { tools: ["app_credential_call"] } }, source: { kind: "inline" }, content_hash: `h-${t.slug}`, status: "active", enabled: true }));
  }
  //  T1 같은 자격 id(svc)를 둘이 쓴다 — 앱 · 호스트 · 금고 칸이 다르다.
  await inT(TA, () => cap("org_app_credential_set").handler({ id: "svc", app_id: "app-wa", hosts: ["api.a.example.com"], headers: [{ name: "x-key", secret_ref: "svc_key:a" }] }, boss, {}));
  await inT(TB, () => cap("org_app_credential_set").handler({ id: "svc", app_id: "app-wb", hosts: ["api.b.example.com"], headers: [{ name: "x-key", secret_ref: "svc_key:b" }] }, boss, {}));
  const ra = await inT(TA, () => cap("app_credential_call").handler({ credential: "svc", url: "https://api.a.example.com/v1/x" }, srv("app-wa"), {}));
  const rb = await inT(TB, () => cap("app_credential_call").handler({ credential: "svc", url: "https://api.b.example.com/v1/y" }, srv("app-wb"), {}));
  const [qa, qb] = reqs.slice(-2);
  chk("T1 같은 자격 id — 각자의 호스트 · 각자의 금고 값으로 나간다", ra.ok && rb.ok && qa.url.startsWith("https://api.a.example.com/") && qa.headers["x-key"] === KEY_A
    && qb.url.startsWith("https://api.b.example.com/") && qb.headers["x-key"] === KEY_B, J(reqs.map((r) => r.url)));
  //  T2 B 의 앱 서버가 A 의 호스트를 부르면 B 의 자격으로는 hosts 밖(403) · B 에서 A 의 앱으로 부르면 «없음»(404).
  const crossHost = await inT(TB, () => errOf(cap("app_credential_call").handler({ credential: "svc", url: "https://api.a.example.com/v1/x" }, srv("app-wb"), {})));
  const crossApp = await inT(TB, () => errOf(cap("app_credential_call").handler({ credential: "svc", url: "https://api.a.example.com/v1/x" }, srv("app-wa"), {})));
  chk("T2 남의 워크스페이스 자격으로는 못 부른다 — 호스트 밖 403 · 남의 앱 이름 404", crossHost?.status === 403 && crossApp?.status === 404, `${crossHost?.status} ${crossApp?.status}`);
  const listA = await inT(TA, () => cap("org_app_credentials").handler({}, boss, {}));
  chk("T2' 목록도 제 워크스페이스 것만", listA.credentials.length === 1 && listA.credentials[0].app_id === "app-wa", J(listA.credentials.map((c) => c.app_id)));
  //  T3 표의 행이 제 워크스페이스에만 · primary 없음.
  const byTenant = async (table) => Object.fromEntries((await owner(`SELECT tenant_id::text AS t, count(*)::int AS n FROM ${table} GROUP BY 1`)).map((r) => [r.t, r.n]));
  const credT = await byTenant("org_app_credential");
  const callT = await byTenant("org_app_credential_call");
  chk("T3 자격 행 — 워크스페이스마다 하나 · primary 없음", credT[TA.id] === 1 && credT[TB.id] === 1 && !credT[SINGLE_TENANT_ID], J(credT));
  //  남의 호스트(403) · 남의 앱(404)은 나가기 전에 막혀 기록이 없다 — 나간 호출만 남는다.
  chk("T3 호출 기록 — 나간 호출이 제 워크스페이스에만 · primary 없음", callT[TA.id] === 1 && callT[TB.id] === 1 && !callT[SINGLE_TENANT_ID], J(callT));
  //  T5 분당 상한은 워크스페이스마다 — A 가 같은 이름(svc)의 상한을 다 써도 B 는 부른다(격리 리뷰 막을 것).
  let used = 0, hit = null;
  for (let i = 0; i < 305 && !hit; i++) {
    try { await inT(TA, () => cap("app_credential_call").handler({ credential: "svc", url: "https://api.a.example.com/v1/x" }, srv("app-wa"), {})); used++; } catch (e) { hit = e; }
  }
  const bStill = await inT(TB, () => errOf(cap("app_credential_call").handler({ credential: "svc", url: "https://api.b.example.com/v1/y" }, srv("app-wb"), {})));
  chk("T5 A 가 분당 상한에 걸려도 같은 이름의 B 자격은 부른다", hit?.status === 429 && used === 299 && bStill === null, `${used} ${hit?.status} ${bStill?.status}`);

  //  T4 A 를 지워도 B 는 산다.
  await inT(TA, () => cap("org_app_credential_remove").handler({ id: "svc" }, boss, {}));
  const afterB = await inT(TB, () => cap("app_credential_call").handler({ credential: "svc", url: "https://api.b.example.com/v1/z" }, srv("app-wb"), {}));
  const goneA = await inT(TA, () => errOf(cap("app_credential_call").handler({ credential: "svc", url: "https://api.a.example.com/v1/x" }, srv("app-wa"), {})));
  chk("T4 A 를 지우면 A 는 404 · B 는 그대로 돈다", goneA?.status === 404 && afterB.ok === true, `${goneA?.status} ${afterB.ok}`);
} catch (e) {
  fail++;
  console.error("FAIL (예외)", e);
} finally {
  try { setFetch?.(null); } catch { /* */ }
  await itemsPool?.end().catch(() => {});
  await dbc?.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.query(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => {});
  await su.end();
}
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
