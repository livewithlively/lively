// #6578 「확인할 것」(inbox)을 앱에서 뺀다 — 시더의 은퇴 회수가 **알림 이력을 한 건도 지우지 않는지** 실제 Postgres 에서 잰다.
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/apps/seed-retire-inbox.pg-test.mjs
//
//  화면(#/inbox) · 종 · 안 읽은 수 · 배너 · me_notifications 는 앱이 아니라 알림 표(org_app_notification)를 읽는다. 그래서 앱 행을 지워도
//   그 표 · 알림 설정(member_notify_pref) · 다른 앱의 행은 그대로여야 한다. 유닛(seed-retire*.test.ts)은 «무엇을 회수하나» 와 배선만 잡고,
//   회수 코어(remove-run.ts removeInstalledApp)가 실제로 무엇을 지우는지는 여기서 본다.
//
//  I1 옛 판(패키지가 있던 게이트웨이)의 시딩 → inbox 가 builtin 으로 깔린다 · 워크스페이스가 꺼 둔다(enabled false) · 인스턴스 · 알림 · 설정을 심는다
//  I2 새 판(패키지 없음 · 은퇴 목록에 inbox)의 시딩 → inbox 앱 행 · 그 인스턴스가 회수된다
//  I3 알림 이력은 한 건도 사라지지 않는다 — app_id 가 inbox 인 행(외래키가 없어 앱과 무관하게 산다) · 다른 앱 · 세션 · 댓글 알림 · 읽음 상태까지
//  I4 알림 설정 · 다른 앱(행 · 인스턴스)은 그대로 · 안 읽은 수 · 목록 조회가 그대로 돈다
//  I5 두 번째 새 판 시딩은 아무것도 안 한다(멱등)
//  I6 배포가 겹치는 동안 옛 판이 다시 심어도 → 다음 새 판 시딩이 다시 회수하고 알림은 여전히 그대로다
import "../../scripts/test-apps-root.mjs";   // #4778 앱 폴더 자리를 임시 폴더로 — 앱을 지우는 시험이 실제 ~/apps 를 옮기지 않게
import pg from "pg";
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_seed_retire_inbox_6578";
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
const { seedBuiltinApps, RETIRED_BUILTIN_APPS } = await import(`${D}/apps/seed.js`);
const { setAppEnabled, getApp } = await import(`${D}/org/store/apps.js`);
const { createAppInstance, listAppInstances } = await import(`${D}/org/store/app-instances.js`);
const notes = await import(`${D}/org/store/app-notifications.js`);
const { itemsPool } = await import(`${D}/db/client.js`);
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;
const ME = "pgt-6578-me", YOU = "pgt-6578-you";

// 옛 판의 제품 폴더 — inbox 패키지(이 변경 전의 apps/builtin/inbox/lively-app.json 과 같은 선언)와 다른 기본 앱 하나(지워지면 안 되는 이웃).
const OLD = mkdtempSync(path.join(tmpdir(), "pgt-6578-old-"));
const NEW = mkdtempSync(path.join(tmpdir(), "pgt-6578-new-"));   // 새 판 — inbox 패키지가 없다(이웃만 있다)
const INBOX_MANIFEST = {
  id: "inbox", title: "확인할 것", version: "0.1.0", publisher: { name: "Lively" },
  instances: { project: "global", multiplicity: "single" },
  system: { renderer: "inbox", route: "#/inbox" },
  permissions: { scopes: [], tools: ["me_notifications", "me_notifications_read"] },
};
mkdirSync(path.join(OLD, "inbox"));
writeFileSync(path.join(OLD, "inbox", "lively-app.json"), JSON.stringify(INBOX_MANIFEST, null, 2));
const FIX = new URL("../../scripts/fixtures/apps/hello", import.meta.url).pathname;
const neighbour = (root) => {
  cpSync(FIX, path.join(root, "neighbour"), { recursive: true });
  const m = { id: "neighbour", title: "이웃 앱", version: "1.0.0", publisher: { name: "Lively" },
    permissions: { scopes: [], tools: [] }, ui: { pages: [{ key: "main", title: "이웃", entry: "ui/index.html" }] } };
  writeFileSync(path.join(root, "neighbour", "lively-app.json"), JSON.stringify(m, null, 2));
};
neighbour(OLD); neighbour(NEW);

try {
  chk("전제 — 은퇴 목록에 inbox 가 있다", RETIRED_BUILTIN_APPS.includes("inbox"), JSON.stringify(RETIRED_BUILTIN_APPS));

  // ── I1 옛 판 시딩 · 꺼 두기 · 인스턴스 · 알림 · 설정 ──
  const r1 = await seedBuiltinApps(OLD);
  chk("I1 옛 판 시딩이 inbox · 이웃을 builtin 으로 깐다", r1.seeded.includes("inbox") && r1.seeded.includes("neighbour"), JSON.stringify(r1));
  await setAppEnabled("inbox", false, { actor: "pgt-admin", source: "mcp" });
  chk("I1 워크스페이스가 inbox 를 꺼 두었다", (await getApp("inbox"))?.enabled === false);
  await createAppInstance({ appId: "inbox", owner: ME, projectId: null, subjectKind: "singleton", subjectRef: "inbox", title: "확인할 것" });
  await createAppInstance({ appId: "neighbour", owner: ME, projectId: null, title: "이웃" });
  const seeds = [
    { appId: "inbox", memberId: ME, title: "inbox 앱 이름으로 남은 알림", kind: "app" },
    { appId: "neighbour", memberId: ME, title: "이웃 앱이 보낸 알림", kind: "app" },
    { appId: "comment", memberId: ME, title: "댓글", kind: "comment", actor: YOU },
    { appId: "comment", memberId: ME, title: "언급", kind: "mention", actor: YOU },
    { appId: "ai-session", memberId: ME, title: "답을 기다려요", kind: "session" },
    { appId: "inbox", memberId: YOU, title: "다른 사람의 알림", kind: "app" },
  ];
  for (const s of seeds) await notes.insertNotification({ body: null, href: null, dedupeKey: null, ...s });
  const [readOne] = await q(`SELECT id FROM org_app_notification WHERE member_id=$1 AND kind='comment'`, [ME]);
  await notes.markRead(ME, [readOne.id]);
  await q(`INSERT INTO member_notify_pref(member_id, prefs) VALUES ($1, '{"comment":false}'::jsonb)`, [ME]);
  const before = await q(`SELECT id, app_id, member_id, title, kind, read_at FROM org_app_notification ORDER BY id`);
  const unreadBefore = await notes.unreadCount(ME);
  chk("I1 알림 6건 · 하나는 읽음", before.length === 6 && before.filter((r) => r.read_at).length === 1, JSON.stringify(before));

  // ── I2 새 판 시딩 → 회수 ──
  const r2 = await seedBuiltinApps(NEW);
  chk("I2 새 판 시딩이 inbox 를 회수한다(꺼 둔 앱도)", r2.retired.includes("inbox"), JSON.stringify(r2));
  chk("I2 inbox 앱 행이 없다", !(await getApp("inbox")));
  chk("I2 inbox 의 인스턴스도 회수됐다", (await q(`SELECT 1 FROM org_app_instance WHERE app_id='inbox'`)).length === 0);

  // ── I3 알림 이력은 그대로 ──
  const after = await q(`SELECT id, app_id, member_id, title, kind, read_at FROM org_app_notification ORDER BY id`);
  chk("I3 알림 이력이 한 건도 사라지지 않았다(읽음 상태까지 같다)", JSON.stringify(after) === JSON.stringify(before),
    `before ${before.length} · after ${after.length}`);
  chk("I3 app_id 가 inbox 인 알림도 남는다(알림 표는 org_app 에 외래키가 없다)", after.filter((r) => r.app_id === "inbox").length === 2);

  // ── I4 설정 · 이웃 · 조회 ──
  chk("I4 알림 설정이 그대로다", JSON.stringify((await q(`SELECT prefs FROM member_notify_pref WHERE member_id=$1`, [ME]))[0]?.prefs) === JSON.stringify({ comment: false }));
  chk("I4 다른 기본 앱(행 · 인스턴스)은 그대로다", !!(await getApp("neighbour")) && (await listAppInstances(ME, { appId: "neighbour" })).length === 1);
  chk("I4 안 읽은 수가 같다(종의 배지)", (await notes.unreadCount(ME)) === unreadBefore, `${unreadBefore} → ${await notes.unreadCount(ME)}`);
  const lens = await notes.listNotifications(ME, { scope: "inbox" });
  chk("I4 「확인할 것」 렌즈 목록이 그대로 돈다(세션 알림은 빠진다)", lens.length === 4 && !lens.some((r) => r.kind === "session"), JSON.stringify(lens.map((r) => r.title)));

  // ── I5 멱등 ──
  const r3 = await seedBuiltinApps(NEW);
  chk("I5 두 번째 새 판 시딩은 회수할 것이 없다", r3.retired.length === 0 && !r3.seeded.includes("inbox"), JSON.stringify(r3));

  // ── I6 배포가 겹치는 동안 옛 판이 다시 심는다 → 다음 새 판 시딩이 다시 회수 ──
  const r4 = await seedBuiltinApps(OLD);
  chk("I6 옛 판이 다시 심을 수 있다(겹치는 동안)", r4.seeded.includes("inbox"), JSON.stringify(r4));
  const r5 = await seedBuiltinApps(NEW);
  chk("I6 다음 새 판 시딩이 다시 회수한다", r5.retired.includes("inbox") && !(await getApp("inbox")), JSON.stringify(r5));
  const again = await q(`SELECT id, app_id, member_id, title, kind, read_at FROM org_app_notification ORDER BY id`);
  chk("I6 그 왕복에도 알림 이력은 그대로다", JSON.stringify(again) === JSON.stringify(before));
} finally {
  await itemsPool.end().catch(() => {});
  await dbc.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
  rmSync(OLD, { recursive: true, force: true });
  rmSync(NEW, { recursive: true, force: true });
}
console.log(`\nseed-retire-inbox: ${pass} passed · ${fail} failed`);
if (fail) process.exit(1);
