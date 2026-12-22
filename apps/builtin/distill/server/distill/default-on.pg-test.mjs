// 기본 증류기 켜기(#5999) PG 통합 테스트 — **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=… node apps/builtin/distill/server/distill/default-on.pg-test.mjs
//
// 사양(상민님 2026-12-10):
//  G1 수집을 켤 때 그 앱의 증류기가 아직 없으면 **켠 채로** 만든다 · 실행 계정은 적지 않는다(null)
//     — 그래야 워크스페이스 실행 계정이 등록돼 있으면 그 계정으로 돈다(레인이 적은 계정은 워크스페이스 계정보다 앞선다).
//  G2 이미 있는 증류기는 꺼져 있어도 건드리지 않는다(사람이 끈 것을 되살리지 않는다) · 사람이 정한 실행 계정도 그대로다.
//  G3 실행 계정을 정하는 순서 — 증류기에 적은 계정 → 워크스페이스 실행 계정 → 잡을 만든 사람(resolveJobRunner).
const DIST = new URL("../../../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { loadBuiltinServers } = await import(`${DIST}/apps/builtin-servers.js`);
await loadBuiltinServers();   // 증류 앱의 모듈은 앱이 뜬 뒤에 쓸 수 있다
const APP = `${DIST}/builtin-apps/distill/server`;
const { ensureImportDistiller } = await import(`${APP}/distill/default-on.js`);
const { GITHUB_DISTILLER_KEY } = await import(`${APP}/distill/github-preset.js`);
const { ALL_LANES_JOB_ID } = await import(`${APP}/distill/ensure-job.js`);
const { resolveJobRunner, explicitRunner } = await import(`${DIST}/scheduler/actions/_headless.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why || ""}`); } };
const row = async () => (await itemsPool.query(`SELECT enabled, requester FROM org_distiller WHERE key=$1`, [GITHUB_DISTILLER_KEY])).rows[0];
const db = (await itemsPool.query("SELECT current_database() AS name")).rows[0].name;
if (!db.endsWith("_test")) throw new Error("시험 데이터베이스에서만 실행하세요.");
const jobs = async () => (await itemsPool.query("SELECT * FROM org_cron WHERE action='distill_sources_headless'")).rows;
const keys = ["issue-threads", "slack-threads", "gmail-threads", "outlook-threads", "gdrive-documents", "notion-documents", "figma-comments", "zotero-papers"];
const byKey = async () => (await itemsPool.query("SELECT * FROM org_distiller WHERE key=ANY($1::text[])", [keys])).rows;
if ((await jobs()).length || (await byKey()).length) throw new Error("기존 증류기 또는 실행 예약이 없는 전용 시험 DB가 필요합니다.");
const cleanup = async () => {
  await itemsPool.query("DELETE FROM org_distiller WHERE key=ANY($1::text[]) AND created_by=$2", [keys, "__don_a__"]);
  await itemsPool.query("DELETE FROM org_cron WHERE action='distill_sources_headless' AND id=$1", [ALL_LANES_JOB_ID]);
};
const on = (app, via = "collector") => ensureImportDistiller(app, "__don_a__", "pgtest-default-on", via);
try {
  const results = await Promise.all(["github", "gitlab", "linear"].map(app => on(app)));
  const r1 = await row();
  const running = await jobs();
  chk("G1 동시 연결해도 증류기와 예약은 각 하나이며 실행 계정은 상속한다",
    results.every(r => r?.enabled) && r1?.enabled && r1.requester == null && running.length === 1
      && running[0].enabled && running[0].id === ALL_LANES_JOB_ID, JSON.stringify(results));

  await itemsPool.query("UPDATE org_distiller SET enabled=false, requester='__don_human__', criteria_md='custom' WHERE key=$1", [GITHUB_DISTILLER_KEY]);
  await itemsPool.query("UPDATE org_cron SET enabled=false WHERE id=$1", [ALL_LANES_JOB_ID]);
  await on("linear");
  const r2 = (await byKey())[0];
  chk("G2 꺼 둔 증류기와 기준·실행 계정 보존", r2?.enabled === false && r2.requester === "__don_human__" && r2.criteria_md === "custom");
  chk("지식·프로젝트 직행은 증류기 없음", await on("notion") === null && await on("clickup") === null);
  for (const app of ["slack", "gmail", "outlook", "gdrive", "figma", "zotero"]) await on(app);
  for (const app of ["notion", "gmail", "slack"]) await on(app, "member_ai");
  const lanes = await byKey(), stopped = await jobs();
  chk("앱별 자동 생성과 경로 간 재사용", lanes.length === keys.length && lanes.filter(d => d.enabled && d.requester == null).length === keys.length - 1);
  chk("꺼 둔 전체 예약을 보존하며 별도 예약을 추가하지 않는다", stopped.length === 1 && !stopped[0].enabled);

  chk("기존에 켠 규칙도 꺼진 예약을 건드리지 않고 안내한다", (await on("gmail")).job_plan?.uncovered === true);
  const ws = async () => "__ws_runner__", none = async () => null;
  chk("G3 실행 계정 순서 — 증류기에 적은 계정 → 워크스페이스 실행 계정 → 잡을 만든 사람",
    (await resolveJobRunner(explicitRunner(r1.requester, undefined), "__don_a__", ws)) === "__ws_runner__"
    && (await resolveJobRunner(explicitRunner(r1.requester, undefined), "__don_a__", none)) === "__don_a__"
    && (await resolveJobRunner(explicitRunner("__don_human__", undefined), "__don_a__", ws)) === "__don_human__");
} catch (e) {
  fail++; console.error("FAIL 예외 —", e?.stack ?? String(e));
} finally {
  try { await cleanup(); } catch (e) { fail++; console.error("cleanup 실패", e?.message); }
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
