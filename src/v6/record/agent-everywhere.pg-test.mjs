// 모든 워크스페이스에 에이전트(#6666 · 대표 결정 2026-12-21)와 「애자일」(#6805 · 대표 결정 2026-12-24)을 켠다 — 기존 워크스페이스의 이전과, 새 워크스페이스가 생기는 자리에서 리브가 서는가. 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/agent-everywhere.pg-test.mjs
//  이게 틀리면: 관리자가 끈 워크스페이스가 다시 켜지거나, 어떤 워크스페이스에는 기본 앱인 애자일이 없거나, 새 워크스페이스에 리브가 없거나, 리브의 책임자가 사람이 아닌 운영 계정이 된다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   M1  이전 기본값(꺼짐)으로 서 있던 워크스페이스 → 에이전트도 애자일도 켜진다
//   M2  앞서 켜서 쓰던 워크스페이스 → 둘 다 그대로 켜짐
//   M3  켰다가 관리자가 에이전트를 끈 워크스페이스 → 꺼진 채로 둔다 · 애자일도 보이지 않는다 · 에이전트를 다시 켜면 함께 선다
//   M4  다른 설정만 고친 적 있는 워크스페이스 → «직접 끈 것» 이 아니다: 켜진다
//   M5  설정 행이 없는 워크스페이스 → 켜짐 · 이전 뒤에 행이 생겨도 켜짐
//   M6  두 게이트웨이가 함께 떠서 이전이 겹침 → 한 번 한 것과 같다
//   M7  이전 뒤에 관리자가 끔 · 애자일을 끔 → 다음 부팅이 되돌리지 않는다
//   M8  관리자가 애자일만 끈 워크스페이스 → 애자일만 꺼진 채로 둔다
//   M9  옛 기본값으로 서 있던 DB 에 새 판이 뜬다 → 부팅이 이 이전을 부른다(다른 줄은 이전을 곧장 부른다)
//   N1  매니지드의 새 워크스페이스 — 운영 계정이 먼저 «사람 · 관리자» 로 생긴다 → 리브를 세우지 않는다(정비가 먼저 돌아도)
//   N2  이어서 만든 사람이 관리자로 들어온다 → 그 자리에서 리브가 서고 책임자는 그 사람이다 · 신원(구성원)도 생긴다
//   N3  다른 관리자가 더 들어오거나 같은 사람이 다시 저장된다 → 하나 그대로 · 책임자 그대로
//   N4  관리자가 아닌 사람이 먼저 들어온 워크스페이스 → 세우지 않는다
//   N5  에이전트를 끈 워크스페이스에 관리자가 들어온다 → 세우지 않는다 · 구성원 저장은 된다
//   N6  리브를 세우다 실패해도 구성원 저장은 된다 · 정비가 다시 세운다
//  셀프호스트에서 사람이 워크스페이스를 만드는 길은 default-agent.pg-test 의 D18 이 잰다(구성원 표가 박스 전체의 것이라 조건이 다르다).
import "../../../scripts/test-apps-root.mjs";
import "../../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_agent_everywhere_6666", ROLE = `lvly_app_${DB}`, ROLE_PW = "pgt-everywhere";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6666-ae-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
const dsn = (role) => { const u = new URL(BASE); u.pathname = "/" + DB; if (role) { u.username = role; u.password = ROLE_PW; } return u.toString(); };
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "LIVELY_TENANT_BINDING", "LIVELY_TENANT_ID", "LIVELY_TENANT_HEADER_SECRET", "EMBEDDINGS_PROVIDER"]) delete process.env[k];
const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
process.env.ITEMS_DATABASE_URL = dsn(ROLE);   // 제품 모듈을 하나라도 부르기 전에 — 첫 모듈이 이 주소로 접속을 잡는다
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.query(`DROP ROLE IF EXISTS ${ROLE}`);
await su.query(`CREATE DATABASE ${DB}`); await su.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PW}' NOSUPERUSER NOBYPASSRLS`);
/** 게이트웨이의 부팅 — 표의 주인으로 스키마를 올린다(이전도 여기서 돈다). */
const boot = () => execFileSync(process.execPath, ["--input-type=module", "-e", `const { initAllSchemas } = await import(${JSON.stringify(`${D}/boot/schemas.js`)}); await initAllSchemas({ quiet: true }); const { ensureTenantPolicies } = await import(${JSON.stringify(`${D}/org/tenancy/activate.js`)}); await ensureTenantPolicies(); process.exit(0);`],
  { env: { ...process.env, ITEMS_DATABASE_URL: dsn() }, stdio: ["ignore", "ignore", "inherit"], timeout: 200_000 });
const own = new pg.Pool({ connectionString: dsn(), max: 6 });
own.on("error", () => {});   // 끝낼 때 DB 를 지우며 끊기는 쉬는 접속
await own.query("CREATE EXTENSION IF NOT EXISTS vector"); boot();
//  매니지드는 구성원 표도 워크스페이스마다 따로다 — 계정 서버가 걸어 두는 격리를 여기서 똑같이 건다.
const { TENANT_DEFAULT_EXPR } = await import(`${D}/db/tenant-column.js`);
for (const t of ["org_member", "member_credential"]) await own.query(`ALTER TABLE ${t} ALTER COLUMN tenant_id SET DEFAULT ${TENANT_DEFAULT_EXPR}; ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${t} FORCE ROW LEVEL SECURITY; CREATE POLICY tenant_isolation ON ${t} USING (tenant_id = ${TENANT_DEFAULT_EXPR}) WITH CHECK (tenant_id = ${TENANT_DEFAULT_EXPR})`);
await own.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}; GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);

const { itemsPool, installTenantResolver } = await import(`${D}/db/client.js`);
const { currentTenant, withTenant } = await import(`${D}/org/tenant-context.js`);
const { SINGLE_TENANT_ID } = await import(`${D}/db/tenant-column.js`);
const { migrateAgentRecordDefault, migrateAgileDefault } = await import(`${D}/org/schema/runtime-config.js`);
const { agentRecordEnabled, agileEnabled, setAgentRecordEnabled, setAgileEnabled } = await import(`${D}/v6/record/enabled.js`);
const { readDefaultAgent, sweepDefaultAgent } = await import(`${D}/v6/record/default-agent.js`);
const { updateRuntimeConfig } = await import(`${D}/org/store/runtime-config.js`);
const { buildToolCandidates, registry } = await import(`${D}/capabilities/index.js`);
const { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`);
setToolCandidates(buildToolCandidates());

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.stack ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const id = (n) => `66660000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const inW = (ws, fn) => withTenant({ id: ws, slug: `w${ws.slice(-3)}` }, fn);
/** 표의 주인으로 본다 — 모든 워크스페이스의 행이 보인다(앱의 접속은 제 워크스페이스만 본다). */
const sql = async (text, params = []) => (await own.query(text, params)).rows;
const cap = (name) => registry.get(name) ?? (() => { throw new Error(`능력 ${name} 이 없다`); })();
const scopes = ["items", "context", "memory"], all = [...scopes, "admin", "runtime", "db", "code"];

try {
  installTenantResolver(() => currentTenant()?.id ?? SINGLE_TENANT_ID);
  // ══════════ 이전 — 옛 DB 를 만든다: 기본값이 꺼짐이고, 워크스페이스마다 지나온 일이 다르다 ══════════
  const [LEGACY, USING, CLOSED, TUNED, NOROW, LATER, DROPPED, OLD] = [1, 2, 3, 4, 5, 6, 7, 8].map(id);
  await sql(`ALTER TABLE org_runtime_config ALTER COLUMN agent_record SET DEFAULT false, ALTER COLUMN agile SET DEFAULT false`);
  await sql(`UPDATE org_runtime_config SET agent_record = false, agile = false`);
  for (const w of [LEGACY, USING, CLOSED, TUNED, LATER, DROPPED]) await sql(`INSERT INTO org_runtime_config(tenant_id) VALUES ($1)`, [w]);
  const use = async () => { await setAgentRecordEnabled(true, "boss", "pgt"); await setAgileEnabled(true, "boss", "pgt"); };
  await inW(USING, use);
  await inW(DROPPED, async () => { await use(); await setAgileEnabled(false, "boss", "pgt"); });
  await inW(CLOSED, async () => { await setAgentRecordEnabled(true, "boss", "pgt"); await setAgentRecordEnabled(false, "boss", "pgt"); });
  await inW(TUNED, () => updateRuntimeConfig({ workspace_kind: "team" }, "boss", "pgt"));
  const state = (w) => inW(w, async () => [await agentRecordEnabled(), await agileEnabled()].join());
  chk("준비 — 옛 DB 의 모습(기본값 꺼짐 · 한 곳만 켜짐)", (await sql(`SELECT column_default FROM information_schema.columns WHERE table_name = 'org_runtime_config' AND column_name IN ('agent_record', 'agile')`)).every((c) => c.column_default === "false") && (await inW(LEGACY, agentRecordEnabled)) === false && (await inW(USING, agentRecordEnabled)) === true);

  const migrate = async () => { await migrateAgentRecordDefault(own); await migrateAgileDefault(own); };   // 부팅(boot/schemas)이 부르는 차례
  await Promise.all([migrate(), migrate(), migrate()]);
  const s1 = Object.fromEntries(await Promise.all(Object.entries({ LEGACY, USING, CLOSED, TUNED, NOROW, DROPPED }).map(async ([k, w]) => [k, await state(w)])));
  chk("★ M1 쓰지 않던 워크스페이스에 에이전트도 애자일도 켜진다", s1.LEGACY === "true,true", s1);
  chk("★ M2 · M6 앞서 쓰던 워크스페이스는 애자일까지 그대로다 — 이전이 겹쳐도 같다", s1.USING === "true,true", s1);
  chk("★ M3 관리자가 에이전트를 끈 워크스페이스는 꺼진 채다 — 애자일도 보이지 않는다", s1.CLOSED === "false,false", s1);
  chk("★ M8 관리자가 애자일만 끈 워크스페이스는 애자일만 꺼진 채다", s1.DROPPED === "true,false", s1);
  chk("M4 다른 설정을 고친 기록은 «직접 끈 것» 이 아니다", s1.TUNED === "true,true", s1);
  await sql(`INSERT INTO org_runtime_config(tenant_id) VALUES ($1)`, [NOROW]);
  chk("M5 설정 행이 없어도 · 뒤에 생겨도 켜짐이다", s1.NOROW === "true,true" && (await state(NOROW)) === "true,true", s1);
  await inW(LATER, () => setAgentRecordEnabled(false, "boss", "pgt")); await inW(USING, () => setAgileEnabled(false, "boss", "pgt"));
  boot();
  chk("★ M7 이전 뒤에 끈 것을 다음 부팅이 되돌리지 않는다", (await state(LATER)) === "false,false" && (await state(USING)) === "true,false" && (await state(CLOSED)) === "false,false" && (await state(DROPPED)) === "true,false" && (await state(LEGACY)) === "true,true", [await state(LATER), await state(USING), await state(DROPPED), await state(LEGACY)]);
  await inW(CLOSED, () => setAgentRecordEnabled(true, "boss", "pgt"));
  chk("M3 에이전트를 다시 켜면 애자일도 함께 선다", (await state(CLOSED)) === "true,true", await state(CLOSED));
  await sql(`ALTER TABLE org_runtime_config ALTER COLUMN agent_record SET DEFAULT false, ALTER COLUMN agile SET DEFAULT false`);
  await sql(`INSERT INTO org_runtime_config(tenant_id) VALUES ($1)`, [OLD]);
  const asleep = await state(OLD);
  boot();
  chk("★ M9 부팅이 이전을 부른다 — 옛 기본값으로 서 있던 워크스페이스가 켜지고, 직접 끈 곳은 그대로다", asleep === "false,false" && (await state(OLD)) === "true,true" && (await state(LATER)) === "false,false" && (await state(DROPPED)) === "true,false", [asleep, await state(OLD), await state(LATER), await state(DROPPED)]);

  // ══════════ 새 워크스페이스 — 매니지드 ══════════
  const save = (ws, input) => inW(ws, () => cap("org_member_upsert").handler(input, { userId: "admin", scopes: all, projects: ["*"] }, { source: "web" }));
  const livOf = (ws) => inW(ws, async () => { const a = await readDefaultAgent(); return a ? { name: a.name, sponsor: a.sponsor, n: (await sql(`SELECT count(*)::int AS n FROM agent WHERE tenant_id = $1`, [ws]))[0].n, member: (await sql(`SELECT count(*)::int AS n FROM org_member WHERE kind = 'agent' AND tenant_id = $1`, [ws]))[0].n } : null; });
  const [NEW, MATES, OFF, ROUGH] = [11, 12, 13, 14].map(id), person = (n) => ({ kind: "human", email: `${n}@example.com`, display_name: n, state: "active", identities: [{ system: "lvly_account", external_id: `acct-${n}` }] });
  process.env.LIVELY_TENANT_HEADER_SECRET = "pgt-managed";
  try {
    await save(NEW, { id: "admin", kind: "human", email: "ops@example.com", display_name: "운영 계정", scopes: all, state: "active" });
    const early = await inW(NEW, sweepDefaultAgent);
    chk("★ N1 운영 계정만 있는 동안에는 세우지 않는다 — 저장할 때도 · 정비가 먼저 돌아도", (await livOf(NEW)) === null && early.agent === null && early.why === "no_sponsor", early);
    const owner = (await save(NEW, { ...person("hana"), scopes: all })).member.id, first = await livOf(NEW);
    chk("★ N2 만든 사람이 들어오는 그 자리에서 리브가 서고 책임자는 그 사람이다", first?.name === "리브" && first.sponsor === owner && first.n === 1 && first.member === 1, [first, owner]);
    await save(NEW, { ...person("duri"), scopes: all }); await save(NEW, { id: owner, display_name: "하나", scopes: all });
    chk("N3 관리자가 더 들어오거나 다시 저장돼도 하나 그대로다", JSON.stringify(await livOf(NEW)) === JSON.stringify(first), await livOf(NEW));
    await save(MATES, { ...person("mate"), scopes });
    chk("N4 관리자가 아닌 사람만 있으면 세우지 않는다", (await livOf(MATES)) === null);
    await inW(OFF, () => setAgentRecordEnabled(false, "boss", "pgt"));
    const offSaved = await save(OFF, { ...person("sera"), scopes: all });
    chk("N5 에이전트를 끈 워크스페이스에는 세우지 않는다 · 구성원은 저장된다", !!offSaved.member?.id && (await livOf(OFF)) === null);
    //  세우는 걸음만 깨뜨린다 — 기본 에이전트를 적는 표를 잠시 치운 것과 같은 꼴(제약으로 거절한다).
    await sql(`ALTER TABLE agent_default ADD CONSTRAINT pgt_refuse CHECK (tenant_id <> '${ROUGH}')`);
    const rough = await save(ROUGH, { ...person("noa"), scopes: all }); await sql(`ALTER TABLE agent_default DROP CONSTRAINT pgt_refuse`);
    const after = await livOf(ROUGH), healed = await inW(ROUGH, sweepDefaultAgent);
    chk("★ N6 세우지 못해도 구성원 저장은 된다 · 정비가 다시 세운다", !!rough.member?.id && after === null && healed.done === "created" && healed.agent.sponsor === rough.member.id, [after, healed]);
  } finally { delete process.env.LIVELY_TENANT_HEADER_SECRET; }

} catch (e) { fail++; console.error("FAIL 예외 —", e?.stack || e); }
finally {
  await itemsPool.end().catch(() => {}); await own.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {}); await su.query(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => {}); await su.end().catch(() => {});
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
