// 기본 앱에서 뺀 앱(#6805 · 「장표 수정」)을 거두는 규칙 — 실제 Postgres 에서 «손댄 적이 있나» 를 끝까지 잰다.
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/apps/seed-withdrawn.pg-test.mjs
//
//  유닛(seed-withdrawn.test.ts)은 시더의 배선만 본다(답을 가짜로 준다). 저장 · 되돌리기 · 초안이 실제 행에 어떻게 남고 그것을 읽어 거두지 않는지는 여기서 본다.
//
//  E1 새 워크스페이스 — 깔지 않는다
//  E2 깔려 있고 손댄 적 없음 — 거둔다 · 공유 표는 남는다
//  E3 문서 행이 있음 — 남는다 · 릴리스가 오르면 따라간다
//  E4 고쳐서 공개해 둔 것을 한 사람이 원본으로 되돌려 봄(공개하지 않음) — 남는다 · 모두가 쓰던 고친 판도 그대로
//  E5 원본으로 되돌려 공개까지 함 — 남는다 · 고친 판이 이력에 있어 다시 돌아갈 수 있다
import "../../scripts/test-apps-root.mjs";   // #4778 앱 폴더 자리를 임시 폴더로 — 앱을 지우는 시험이 실제 ~/apps 를 옮기지 않게
import pg from "pg";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_seed_withdrawn_6805";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => { /* pgvector 없는 로컬 PG — 렉시컬 폴백 */ });
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE"]) delete process.env[k];
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { appCapabilities } = await import(`${D}/capabilities/apps.js`);
const { seedBuiltinApps } = await import(`${D}/apps/seed.js`);
const { installLoadedApp } = await import(`${D}/apps/install-run.js`);
const { loadAppPackage } = await import(`${D}/apps/loader.js`);
const { setBuiltinAppsRootForTest } = await import(`${D}/apps/builtin-root.js`);
const { itemsPool } = await import(`${D}/db/client.js`);
const call = (n, input) => appCapabilities.find((c) => c.name === n).handler(input, { userId: "pgt-bob", email: "b@x", scopes: ["memory", "admin"], projects: ["*"] }, { source: "mcp" });
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;

const ID = "deck-edit", ROOT = mkdtempSync(path.join(tmpdir(), "pgt-seed-withdrawn-")), PKG = path.join(ROOT, ID);
const manifest = (version) => JSON.stringify({ id: ID, title: "장표 수정", version, publisher: { name: "Lively" }, permissions: { scopes: [], tools: ["store_query"] },
  data: { tables: [{ name: "docs", columns: [{ name: "doc", type: "text" }] }] }, ui: { pages: [{ key: "main", title: "장표 수정", entry: "ui/index.html" }] } }, null, 2);
const release = (version) => { mkdirSync(path.join(PKG, "ui"), { recursive: true }); writeFileSync(path.join(PKG, "lively-app.json"), manifest(version)); writeFileSync(path.join(PKG, "ui/index.html"), `<p>릴리스 ${version}</p>`); };
const row = async () => (await q(`SELECT version, source, draft_by, published_version_no FROM org_app WHERE id = $1`, [ID]))[0] ?? null;
/** 이 변경 전의 게이트웨이가 깔아 둔 상태로 — 지금 릴리스를 기본 앱으로 설치한다. */
const asShipped = async () => { await installLoadedApp(await loadAppPackage(PKG, { builtin: true }), { kind: "builtin" }, { actor: "system", source: "migration" }); };
const saveEdited = () => call("app_save", { files: [{ path: "lively-app.json", content: manifest("9.0.0") }, { path: "ui/index.html", content: "<p>우리가 고친 판</p>" }], publish: true });
const originNo = async () => (await q(`SELECT version_no FROM org_app_version WHERE app_id = $1 AND origin = 'builtin' ORDER BY version_no LIMIT 1`, [ID]))[0]?.version_no;
const memberVersions = async () => (await q(`SELECT count(*)::int AS n FROM org_app_version WHERE app_id = $1 AND origin = 'member'`, [ID]))[0].n;
setBuiltinAppsRootForTest(ROOT);
release("1.0.0");

try {
  const e1 = await seedBuiltinApps(ROOT);
  chk("E1 새 워크스페이스에는 깔지 않는다", e1.skipped.includes(ID) && !(await row()), JSON.stringify(e1));

  await asShipped();
  const e2 = await seedBuiltinApps(ROOT);
  chk("E2 깔려 있으나 손댄 적이 없으면 거둔다 — 공유 표는 남는다", e2.retired.includes(ID) && !(await row())
    && (await q(`SELECT to_regclass('app.deck_edit__docs') AS r`))[0].r !== null, JSON.stringify(e2));

  await asShipped();
  await q(`INSERT INTO app.deck_edit__docs(doc) VALUES ('고객의 장표')`);
  release("1.1.0");
  const e3 = await seedBuiltinApps(ROOT), r3 = await row();
  chk("E3 ★ 문서가 있으면 남고 릴리스를 따라간다", e3.retired.length === 0 && e3.updated.includes(ID) && r3?.version === "1.1.0" && (await q(`SELECT doc FROM app.deck_edit__docs`)).length === 1, JSON.stringify({ e3, r3 }));
  await q(`DELETE FROM app.deck_edit__docs`);   // 아래는 데이터 없이 «고친 적» 만으로 남는지 본다

  await saveEdited();
  const origin = await originNo();
  await call("app_revert", { app_id: ID, version_no: origin });
  const before4 = await row(), e4 = await seedBuiltinApps(ROOT), r4 = await row();
  chk("E4 전제 — 되돌린 설치 상태에는 덮어쓰기 표식이 없고 초안 표식만 있다", before4?.source?.kind === "builtin" && !before4.source.overrides_builtin && before4.draft_by === "pgt-bob", JSON.stringify(before4));
  chk("E4 ★ 한 사람이 원본으로 되돌려 본 것뿐이면 거두지 않는다 — 모두가 쓰던 고친 판도 그대로", e4.retired.length === 0 && r4?.published_version_no === before4?.published_version_no && (await memberVersions()) === 1, JSON.stringify({ e4, r4 }));

  await call("app_visibility_set", { app_id: ID, visibility: "all" });
  const before5 = await row(), e5 = await seedBuiltinApps(ROOT);
  chk("E5 전제 — 원본 판을 공개해 초안도 표식도 없다", !before5?.draft_by && !before5?.source?.overrides_builtin, JSON.stringify(before5));
  chk("E5 ★ 원본으로 돌아간 곳도 고친 판이 이력에 있으면 거두지 않는다", e5.retired.length === 0 && !!(await row()) && (await memberVersions()) === 1, JSON.stringify(e5));
} catch (e) {
  fail++; console.error("FAIL 예외 —", e);
} finally {
  setBuiltinAppsRootForTest(null);
  rmSync(ROOT, { recursive: true, force: true });
  await itemsPool.end().catch(() => {});
  await dbc.end();
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await su.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
