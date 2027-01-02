// 직접 받은 스킬(#7117)의 워크스페이스 격리 PG 통합 시험 — **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=postgres://… node src/capabilities/delivery/me-skills-tenancy.pg-test.mjs
// 매니지드와 같은 조건(비특권 앱 역할 · 강제 행 보안 · 워크스페이스 둘)에서 같은 사람 · 같은 이름의 스킬이 섞이지 않는지 본다.
//  T1 새 표에 정책이 걸린다 · T2 같은 사람이 두 워크스페이스에 같은 이름으로 저장한다 · T3 공유 · 받기가 넘어가지 않는다
//  · T4 지우기와 메모가 넘어가지 않는다 · T5 컴퓨터 상태도 각자 · T6 팀 스킬로 올린 파일도 각자 · T7 primary 로 샌 행이 없다
import pg from "pg";
import { execFileSync } from "node:child_process";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = `lively_pgt_me_skills_${process.pid}`, ROLE = `lvly_app_${DB}`, ROLE_PW = "pgt-me-skills";
const D = new URL("../../../dist", import.meta.url).href;
const J = JSON.stringify;
const dsn = (role) => { const u = new URL(BASE); u.pathname = `/${DB}`; if (role) { u.username = ROLE; u.password = ROLE_PW; } return u.toString(); };
let pass = 0, fail = 0;
const chk = (n, got, want) => { if (J(got) === J(want)) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — got ${J(got)} want ${J(want)}`); } };

const su = new pg.Client({ connectionString: BASE }); await su.connect();
const drop = async () => { await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.query(`DROP ROLE IF EXISTS ${ROLE}`); };
let owner = null, itemsPool = null;
try {
  await drop(); await su.query(`CREATE DATABASE ${DB}`);
  await su.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  owner = new pg.Client({ connectionString: dsn() }); await owner.connect();
  await owner.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => {});
  const env = { ...process.env, ITEMS_DATABASE_URL: dsn() };
  for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_TENANT_BINDING", "LIVELY_TENANT_ID", "EMBEDDINGS_PROVIDER"]) delete env[k];
  execFileSync(process.execPath, ["--input-type=module", "-e", `const { initAllSchemas } = await import(${J(`${D}/boot/schemas.js`)}); await initAllSchemas({ quiet: true });
    const { ensureTenantPolicies } = await import(${J(`${D}/org/tenancy/activate.js`)}); await ensureTenantPolicies(); process.exit(0);`], { env, stdio: ["ignore", "ignore", "inherit"], timeout: 120_000 });
  for (const g of [`USAGE ON SCHEMA public`, `SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public`, `USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public`]) await owner.query(`GRANT ${g} TO ${ROLE}`);
  const all = async (sql, p = []) => (await owner.query(sql, p)).rows;
  for (const id of ["sk-a", "sk-b"]) await owner.query(`INSERT INTO org_member(id, display_name, updated_by) VALUES($1,$1,'pg-test')`, [id]);

  process.env.ITEMS_DATABASE_URL = dsn(true);
  const db = await import(`${D}/db/client.js`); itemsPool = db.itemsPool;
  const { SINGLE_TENANT_ID } = await import(`${D}/db/tenant-column.js`);
  const { currentTenant, withTenant } = await import(`${D}/org/tenant-context.js`);
  db.installTenantResolver(() => currentTenant()?.id ?? SINGLE_TENANT_ID);
  const { meSkillsCapabilities: caps } = await import(`${D}/capabilities/delivery/me-skills.js`);
  const { listAssetFiles, getOrgHarnessAsset } = await import(`${D}/org/store/harness-assets.js`);
  const W = [{ id: "11111111-1111-4111-8111-111111111111", slug: "wa" }, { id: "22222222-2222-4222-8222-222222222222", slug: "wb" }];
  const call = (w, name, who, input = {}) => withTenant(W[w], () => caps.find((c) => c.name === name).handler(input, { userId: who, email: "", scopes: ["runtime"], projects: [] }, { source: "web" }));
  const status = (p) => p.then(() => "ok", (e) => e.status ?? String(e));
  const files = (v) => [{ path: "SKILL.md", data: Buffer.from(`---\nname: x\ndescription: ${v}\n---\n\n${v}\n`).toString("base64") }, { path: "a.md", data: Buffer.from(v).toString("base64") }];
  const up = (w, who, v) => call(w, "me_skills_upload", who, { id: "sk-x", base: null, machine_id: "pc", host: v, files: files(v) });
  const desc = async (w, who) => (await call(w, "me_skills", who)).skills.map((s) => [s.description, s.memo]);

  chk("T1 새 표 둘에 워크스페이스 정책이 걸렸다", (await all(`SELECT p.tablename, c.relforcerowsecurity f FROM pg_policies p JOIN pg_class c ON c.relname = p.tablename WHERE p.policyname = 'tenant_isolation' AND p.tablename LIKE 'member_skill%' ORDER BY 1`)).map((r) => [r.tablename, r.f]), [["member_skill", true], ["member_skill_device", true]]);

  await up(0, "sk-a", "가"); await up(1, "sk-a", "나");
  chk("T2 같은 사람 · 같은 이름이어도 워크스페이스마다 제 내용", [await desc(0, "sk-a"), await desc(1, "sk-a")], [[["가", "가"]], [["나", "나"]]]);

  await call(0, "me_skill_update", "sk-a", { id: "sk-x", shared: true });
  chk("T3 공유한 것이 다른 워크스페이스에 안 보이고 받을 수도 없다", [(await call(0, "me_skills", "sk-b")).shared.length, (await call(1, "me_skills", "sk-b")).shared.length, await status(call(1, "me_skill_take", "sk-b", { id: "sk-x", owner: "sk-a" })), await status(call(0, "me_skill_take", "sk-b", { id: "sk-x", owner: "sk-a" }))], [1, 0, 404, "ok"]);

  await call(1, "me_skills_state", "sk-a", { machine_id: "pc", host: "나-컴퓨터", items: { "sk-x": { s: "ok" } }, removed: [], restored: [] });
  await call(0, "me_skills_state", "sk-a", { machine_id: "pc", host: "가-컴퓨터", items: {}, removed: [], restored: [] });
  const host = async (w) => (await call(w, "me_skills", "sk-a")).devices.map((d) => [d.host, d.items]);
  chk("T5 컴퓨터가 알린 상태도 워크스페이스마다", [await host(0), await host(1)], [[["가-컴퓨터", {}]], [["나-컴퓨터", { "sk-x": { s: "ok" } }]]]);

  await call(0, "me_skill_promote", "sk-a", { id: "sk-x" });
  const team = (w) => withTenant(W[w], async () => { const a = await getOrgHarnessAsset("sk-x"); return a && (await listAssetFiles(["sk-x"])).get("sk-x")?.map((f) => f.path); });
  chk("T6 팀 스킬로 올린 것과 딸린 파일은 그 워크스페이스에만", [await team(0), await team(1)], [["a.md"], null]);

  await call(1, "me_skill_update", "sk-a", { id: "sk-x", memo: "나만" }); await call(0, "me_skill_update", "sk-a", { id: "sk-x", deleted: true });
  chk("T4 한쪽에서 지우고 메모해도 다른 쪽은 그대로", [await desc(0, "sk-a"), await desc(1, "sk-a")], [[], [["나", "나만"]]]);

  const stray = []; for (const t of ["member_skill", "member_skill_device"]) stray.push(...(await all(`SELECT '${t}' AS t FROM ${t} WHERE tenant_id = $1`, [SINGLE_TENANT_ID])));
  chk("T7 primary 로 샌 행이 없다", stray, []);
} catch (e) { chk("던지지 않는다", e?.stack ?? String(e), ""); }
finally { await itemsPool?.end().catch(() => {}); await owner?.end().catch(() => {}); await drop().catch(() => {}); await su.end(); }
console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail || !pass ? 1 : 0);
