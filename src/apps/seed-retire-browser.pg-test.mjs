// #6690 「웹 브라우저」(browser) 앱을 없앤다 — 시더의 은퇴 회수가 **앱 표의 행(북마크 · 방문 기록)을 지우지 않는지** 실제 Postgres 에서 잰다.
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/apps/seed-retire-browser.pg-test.mjs
//
//  기본 앱의 표는 공유 스키마(app)에 한 벌이고 모든 워크스페이스의 행이 함께 있다. 떠 두기(app-snapshot.ts)는 기본 앱을 건너뛴다.
//   그래서 회수가 표를 지우면 다른 워크스페이스의 행까지 되돌릴 길 없이 사라진다.
//  D1 옛 판 시딩 → browser 가 깔리고 표 두 개가 생긴다 · 행을 심는다
//  D2 새 판 시딩 → 앱 행이 회수된다
//  D3 ★ 표와 행은 그대로다
//  D4 두 번째 새 판 시딩은 아무것도 안 한다(멱등) · 행은 여전히 그대로다
import "../../scripts/test-apps-root.mjs";   // 앱 폴더 자리를 임시 폴더로 — 실제 ~/apps 를 옮기지 않게
import pg from "pg";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_seed_retire_browser_6690";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => { /* pgvector 없는 로컬 PG — 렉시컬 폴백 */ });
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
delete process.env.LIVELY_APP_DDL_DATABASE_URL;
delete process.env.LIVELY_OWNER_DATABASE_URL;
delete process.env.LIVELY_APP_DB_ROLE;
delete process.env.LIVELY_APP_TABLE_FUSE;
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { seedBuiltinApps } = await import(`${D}/apps/seed.js`);
const { getApp } = await import(`${D}/org/store/apps.js`);
const { itemsPool } = await import(`${D}/db/client.js`);
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };

// 옛 판의 제품 폴더 — 없애기 전 apps/builtin/browser/lively-app.json 의 표 선언 그대로. 새 판에는 그 폴더가 없다.
const OLD = mkdtempSync(path.join(tmpdir(), "pgt-6690-old-")), NEW = mkdtempSync(path.join(tmpdir(), "pgt-6690-new-"));
const columns = [{ name: "title", type: "text" }, { name: "url", type: "text" }];
mkdirSync(path.join(OLD, "browser"));
writeFileSync(path.join(OLD, "browser", "lively-app.json"), JSON.stringify({
  id: "browser", title: "웹 브라우저", version: "0.1.0", publisher: { name: "Lively" },
  instances: { project: "optional", multiplicity: "multiple" },
  system: { renderer: "browser", home: "https://www.google.com/" },
  permissions: { scopes: [], tools: ["store_insert", "store_query", "store_update", "store_delete", "store_tables"] },
  data: { tables: [{ name: "bookmarks", columns }, { name: "visits", columns }] },
}, null, 2));
const TABLES = ["bookmarks", "visits"];
//  표를 직접 읽는다(슈퍼유저 연결 — 행 보안과 무관하게 «표에 무엇이 남았나» 를 본다). 표가 없으면 null.
const rowsOf = async (t) => {
  const there = (await dbc.query("SELECT to_regclass($1) AS r", [`app.browser__${t}`])).rows[0].r;
  return there ? (await dbc.query(`SELECT title, url FROM app.browser__${t} ORDER BY title`)).rows : null;
};

try {
  const r1 = await seedBuiltinApps(OLD);
  chk("D1 옛 판 시딩이 browser 를 깐다", r1.seeded.includes("browser") && !!(await getApp("browser")), JSON.stringify(r1));
  for (const t of TABLES) {
    chk(`D1 표 ${t} 가 생겼다`, (await rowsOf(t)) !== null);
    await dbc.query(`INSERT INTO app.browser__${t}(title, url) VALUES ('가', 'https://a.example/'), ('나', 'https://b.example/')`);
  }
  const r2 = await seedBuiltinApps(NEW);
  chk("D2 새 판 시딩이 browser 를 회수한다", r2.retired.includes("browser") && !(await getApp("browser")), JSON.stringify(r2));
  for (const t of TABLES) chk(`D3 ★ ${t} 의 행이 그대로다`, (await rowsOf(t))?.length === 2, JSON.stringify(await rowsOf(t)));
  const r3 = await seedBuiltinApps(NEW);
  chk("D4 두 번째 새 판 시딩은 회수할 것이 없다", r3.retired.length === 0, JSON.stringify(r3));
  for (const t of TABLES) chk(`D4 ${t} 의 행은 여전히 그대로다`, (await rowsOf(t))?.length === 2);
} finally {
  await itemsPool.end().catch(() => {});
  await dbc.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
  rmSync(OLD, { recursive: true, force: true });
  rmSync(NEW, { recursive: true, force: true });
}
console.log(`\nseed-retire-browser: ${pass} passed · ${fail} failed`);
if (fail) process.exit(1);
