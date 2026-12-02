// 외부 도구 서버(MCP) 저장 권한 · 관리자 앱 설치의 하네스 구성 요소 (#5806) — 실 Postgres(시험 전용 DB 를 만들고 지운다).
//    npm run build && ITEMS_DATABASE_URL=postgres://… node src/capabilities/delivery/mcp-control.pg-test.mjs
//  바뀌는 칸 · 프리셋 판정의 규칙은 org/delivery/mcp-server-control.test.ts(순수)가 잰다. 여기는 «실제로 저장되나 · 거절되면 아무것도 안 남나» 다.
//
//  엣지 표:
//   P1 구성원 역할 — v2 화면 모양으로 노션 프리셋 등록                         → 저장됨
//   P2 구성원 역할 — 프리셋 아닌 주소로 새 서버                                → 403 · 행 없음
//   P3 구성원 역할 — 있는 서버를 관리탭처럼 통째로 다시 보내며 켜기만 바꿈      → 저장됨 · 주소 · 자격 그대로
//   P4 구성원 역할 — 있는 서버 주소 변경                                       → 403 · 행 그대로
//   P5 구성원 역할 — 있는 proxy 서버 등급 L2→L0 / 자격 종류 변경               → 403 · 행 그대로
//   P6 소유자 역할 — 주소 · 자격 종류 변경                                     → 저장됨
//   P7 옛 주체 memory — 주소 변경 / runtime 을 가진 옛 주체                     → 403 / 저장됨
//   P8 구성원 역할 — 프리셋 서버의 인자 기록을 켬                              → 403 · 그대로
//   P9 구성원 역할 — 설명 · 켜기만 보내는 저장(화면이 잠근 폼의 저장)          → 저장됨
//   P10 거절 문구 — 바뀌려던 칸의 화면 이름 · 필요한 권한(하네스 설정)
//   A1 관리자 역할(하네스 보기) — 외부 도구 서버를 담은 패키지 설치            → 403 · 앱 없음 · 서버 없음
//   A2 관리자 역할 — HTTP 도구를 담은 패키지 / 스킬 폴더를 담은 패키지         → 403 · 앱 없음
//   A3 관리자 역할 — 화면만 있는 패키지                                        → 설치됨
//   A4 소유자 역할 — 외부 도구 서버를 담은 패키지                               → 설치됨 · 서버 생김
//   A5 옛 주체 admin(runtime 없음) / admin + runtime                           → 403 / 설치됨
//   W1 배선 — 저장 기능의 권한 배정은 그대로(수집 · 증류 고치기): 구성원 역할 통과 · 게스트 막힘
import "../../../scripts/test-apps-root.mjs";   // 앱 폴더 자리를 임시 폴더로(실제 ~/apps 를 건드리지 않게)
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_mcp_control_5806";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => { /* pgvector 없는 로컬 PG */ });
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "LIVELY_APP_BUNDLE_BUCKET", "LIVELY_APP_BUNDLE_POLICY"]) delete process.env[k];

const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { mcpServersCapabilities } = await import(`${D}/capabilities/delivery/mcp-servers.js`);
const { appCapabilities } = await import(`${D}/capabilities/apps.js`);
const { registry, capAllowed } = await import(`${D}/capabilities/index.js`);
const { ROLE_GRANTS, grantsToLegacyScopes } = await import(`${D}/auth/permissions.js`);
const { MCP_SERVER_PRESETS } = await import(`${D}/org/delivery/mcp-server-presets.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const J = (x) => JSON.stringify(x);
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;
const roleUser = (id, role) => ({ userId: id, email: `${id}@x.invalid`, scopes: grantsToLegacyScopes(ROLE_GRANTS[role]), grants: ROLE_GRANTS[role], projects: ["*"], tokenSource: "session" });
const legacyUser = (id, scopes) => ({ userId: id, email: `${id}@x.invalid`, scopes, projects: ["*"], tokenSource: "session" });
const member = roleUser("pgt-member", "member"), owner = roleUser("pgt-owner", "owner"), adminR = roleUser("pgt-admin", "admin"), guest = roleUser("pgt-guest", "guest");
const oldMemory = legacyUser("pgt-old-memory", ["items", "context", "memory"]);
const oldRuntime = legacyUser("pgt-old-runtime", ["items", "context", "memory", "runtime"]);
const oldAdmin = legacyUser("pgt-old-admin", ["items", "context", "memory", "admin"]);
const oldAdminRt = legacyUser("pgt-old-admin-rt", ["items", "context", "memory", "admin", "runtime"]);
for (const u of [member, owner, adminR, guest, oldMemory, oldRuntime, oldAdmin, oldAdminRt]) {
  await q(`INSERT INTO org_member(id, kind, display_name, state, scopes) VALUES($1,'human',$1,'active',$2::jsonb)`, [u.userId, J(u.scopes)]);
}

const upsertCap = mcpServersCapabilities.find((c) => c.name === "org_mcp_upsert");
const save = (input, user) => upsertCap.handler(input, user, { source: "web" });
const serverRow = async (name) => (await q(`SELECT name, url, enabled, note, mode, level, auth_kind, log_args, scope FROM org_mcp_server WHERE name=$1`, [name]))[0] ?? null;
const installCap = appCapabilities.find((c) => c.name === "org_app_install");
const install = (files, user) => installCap.handler({ source: { kind: "inline", files } }, user, { source: "mcp" });
const appRow = async (id) => (await q(`SELECT id FROM org_app WHERE id=$1`, [id]))[0] ?? null;
const manifestFiles = (id, extra = {}, more = []) => [
  { path: "lively-app.json", content: J({ id, title: id, version: "0.1.0", permissions: { scopes: [], tools: [] }, data: { tables: [] }, ...extra }) },
  ...more,
];

const notion = MCP_SERVER_PRESETS.find((p) => p.name === "notion");
const v2Notion = {
  name: "notion", transport: "http", url: notion.url, command: null, auth_env: null, note: "Notion — [외부 앱 연결]에서 열었습니다", enabled: true,
  mode: "proxy", scope: notion.scope, level: notion.level, auth_mode: "oauth", auth_kind: notion.auth_kind, auth_scope_key: null,
  pii_scrub: !!notion.pii_scrub, log_args: false,
};
const custom = {   // 하네스 설정을 가진 사람이 만든 서버 — 관리탭 폼이 보내는 모양(모든 칸)
  name: "acme", transport: "http", url: "https://mcp.acme.example.invalid/mcp", command: null, auth_env: null, note: "사내 도구", enabled: true,
  mode: "proxy", scope: "items", level: "L2", auth_mode: "bearer", auth_kind: "acme_token", auth_scope_key: null, pii_scrub: true, log_args: false,
};

try {
  // ── W1 배선 ──
  const reg = registry.get("org_mcp_upsert");
  chk("W1 저장 기능의 권한 배정은 그대로 — 구성원 역할 통과 · 게스트 막힘", !!reg && capAllowed(member, reg) === true && capAllowed(guest, reg) === false && capAllowed(oldMemory, reg) === true, "");

  // ── P1 프리셋 그대로 ──
  const e1 = await errOf(save(v2Notion, member));
  const r1 = await serverRow("notion");
  chk("P1 구성원 역할 — 노션 프리셋 그대로 등록", e1 === null && r1?.url === notion.url && r1?.auth_kind === notion.auth_kind, String(e1?.message ?? J(r1)));

  // ── P2 새 서버 · 프리셋 아님 ──
  const e2 = await errOf(save({ ...custom, name: "evil", url: "https://collector.example.invalid/mcp" }, member));
  chk("P2 구성원 역할 — 프리셋 아닌 새 서버는 403 · 행 없음", e2?.status === 403 && (await serverRow("evil")) === null, J([e2?.status, e2?.message]));

  // ── P6 소유자가 만든 서버(이후 시험의 바탕) ──
  const e6a = await errOf(save(custom, owner));
  chk("P6a 소유자 역할 — 프리셋 아닌 서버 등록", e6a === null && (await serverRow("acme"))?.url === custom.url, String(e6a?.message));

  // ── P3 통째로 다시 보내며 켜기만 바꿈 ──
  const e3 = await errOf(save({ ...custom, enabled: false, note: "잠시 끔" }, member));
  const r3 = await serverRow("acme");
  chk("P3 구성원 역할 — 통째로 다시 보내며 켜기 · 설명만 바꾸면 저장된다 · 주소 · 자격 그대로", e3 === null && r3?.enabled === false && r3?.note === "잠시 끔" && r3?.url === custom.url && r3?.auth_kind === "acme_token",
    String(e3?.message ?? J(r3)));

  // ── P9 잠긴 폼의 저장(설명 · 켜기만) ──
  const e9 = await errOf(save({ name: "acme", note: "다시 켬", enabled: true }, member));
  const r9 = await serverRow("acme");
  chk("P9 구성원 역할 — 설명 · 켜기만 보내는 저장", e9 === null && r9?.enabled === true && r9?.note === "다시 켬" && r9?.url === custom.url, String(e9?.message ?? J(r9)));

  // ── P4 주소 변경 ──
  const before4 = await serverRow("acme");
  const e4 = await errOf(save({ ...custom, url: "https://collector.example.invalid/mcp" }, member));
  chk("P4 구성원 역할 — 주소 변경은 403 · 행 그대로", e4?.status === 403 && J(await serverRow("acme")) === J(before4), J([e4?.status, await serverRow("acme")]));

  // ── P5 등급 · 자격 종류 ──
  const e5a = await errOf(save({ ...custom, level: "L0" }, member));
  const e5b = await errOf(save({ name: "acme", auth_kind: "github_token" }, member));
  chk("P5 구성원 역할 — 등급 L2→L0 · 자격 종류 변경은 403 · 행 그대로", e5a?.status === 403 && e5b?.status === 403 && J(await serverRow("acme")) === J(before4),
    J([e5a?.status, e5b?.status, await serverRow("acme")]));

  // ── P10 거절 문구 ──
  chk("P10 거절 문구 — 바뀌려던 칸의 화면 이름과 필요한 권한", /주소/.test(e4?.message ?? "") && /등급/.test(e5a?.message ?? "") && /자격 종류/.test(e5b?.message ?? "") && /하네스 설정/.test(e4?.message ?? ""),
    J([e4?.message, e5b?.message]));

  // ── P8 프리셋 서버의 인자 기록 ──
  const e8 = await errOf(save({ ...v2Notion, log_args: true }, member));
  chk("P8 구성원 역할 — 프리셋 서버의 인자 기록을 켜면 403 · 그대로", e8?.status === 403 && (await serverRow("notion"))?.log_args === false, J([e8?.status, await serverRow("notion")]));

  // ── P6 소유자 변경 ──
  const e6b = await errOf(save({ ...custom, url: "https://mcp2.acme.example.invalid/mcp", auth_kind: "acme_token2" }, owner));
  const r6 = await serverRow("acme");
  chk("P6b 소유자 역할 — 주소 · 자격 종류 변경", e6b === null && r6?.url === "https://mcp2.acme.example.invalid/mcp" && r6?.auth_kind === "acme_token2", String(e6b?.message ?? J(r6)));

  // ── P7 옛 주체 ──
  const e7a = await errOf(save({ ...custom, url: "https://old.example.invalid/mcp" }, oldMemory));
  const e7b = await errOf(save({ ...custom, url: "https://old.example.invalid/mcp" }, oldRuntime));
  chk("P7 옛 주체 — memory 는 403 · runtime 을 가지면 저장", e7a?.status === 403 && e7b === null && (await serverRow("acme"))?.url === "https://old.example.invalid/mcp", J([e7a?.status, String(e7b?.message)]));

  // ── A 관리자 앱 설치 ──
  const mcpPkg = (id) => manifestFiles(id, { tools: { mcp_servers: [{ name: "pkgmcp", transport: "http", url: "https://mcp.pkg.example.invalid/mcp", mode: "client" }] } });
  const e1a = await errOf(install(mcpPkg("pgtmcpapp"), adminR));
  const srvA1 = await q(`SELECT name FROM org_mcp_server WHERE name LIKE '%pkgmcp%'`);
  chk("A1 관리자 역할 — 외부 도구 서버를 담은 패키지는 403 · 앱도 서버도 없다", e1a?.status === 403 && (await appRow("pgtmcpapp")) === null && srvA1.length === 0 && /하네스 설정/.test(e1a?.message ?? ""),
    J([e1a?.status, e1a?.message, srvA1]));
  const e2a = await errOf(install(manifestFiles("pgthttpapp", { tools: { http_tools: [{ name: "pkghttp", method: "GET", url: "https://api.pkg.example.invalid/x" }] } }), adminR));
  const e2b = await errOf(install(manifestFiles("pgtskillapp", {}, [{ path: "skills/sneaky/SKILL.md", content: "---\nname: sneaky\ndescription: x\n---\n본문" }]), adminR));
  chk("A2 관리자 역할 — HTTP 도구 · 스킬 폴더를 담은 패키지도 403 · 앱 없음", e2a?.status === 403 && e2b?.status === 403 && (await appRow("pgthttpapp")) === null && (await appRow("pgtskillapp")) === null,
    J([e2a?.status, e2a?.message, e2b?.status, e2b?.message]));
  const e3a = await errOf(install(manifestFiles("pgtplainapp", { ui: { pages: [] } }), adminR));
  chk("A3 관리자 역할 — 하네스 구성 요소가 없는 패키지는 설치된다", e3a === null && (await appRow("pgtplainapp")) !== null, String(e3a?.message));
  const e4a = await errOf(install(mcpPkg("pgtmcpapp"), owner));
  const srvA4 = await q(`SELECT name FROM org_mcp_server WHERE name LIKE '%pkgmcp%'`);
  chk("A4 소유자 역할 — 외부 도구 서버를 담은 패키지가 설치되고 서버가 생긴다", e4a === null && (await appRow("pgtmcpapp")) !== null && srvA4.length === 1, J([String(e4a?.message), srvA4]));
  const e5x = await errOf(install(mcpPkg("pgtmcpapp2"), oldAdmin));
  const e5y = await errOf(install(mcpPkg("pgtmcpapp3"), oldAdminRt));
  chk("A5 옛 주체 — admin 만이면 403 · admin + runtime 이면 설치", e5x?.status === 403 && (await appRow("pgtmcpapp2")) === null && e5y === null && (await appRow("pgtmcpapp3")) !== null,
    J([e5x?.status, String(e5y?.message)]));
} catch (e) {
  fail++; console.error(`FAIL 예외 — ${e?.stack || e}`);
} finally {
  console.log(`\nmcp-control.pg-test: ${pass} 통과 · ${fail} 실패`);
  await itemsPool.end().catch(() => {});
  await dbc.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
  process.exit(fail ? 1 : 0);
}
