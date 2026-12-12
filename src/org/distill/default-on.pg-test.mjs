// 기본 증류기 켜기(#5999) PG 통합 테스트 — **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=… node src/org/distill/default-on.pg-test.mjs
//
// 사양(상민님 2026-12-10):
//  G1 수집을 켤 때 그 앱의 증류기가 아직 없으면 **켠 채로** 만든다 · 실행 계정은 적지 않는다(null)
//     — 그래야 워크스페이스 실행 계정이 등록돼 있으면 그 계정으로 돈다(레인이 적은 계정은 워크스페이스 계정보다 앞선다).
//  G2 이미 있는 증류기는 꺼져 있어도 건드리지 않는다(사람이 끈 것을 되살리지 않는다) · 사람이 정한 실행 계정도 그대로다.
//  G3 실행 계정을 정하는 순서 — 증류기에 적은 계정 → 워크스페이스 실행 계정 → 잡을 만든 사람(resolveJobRunner).
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { ensureDistillerDefaultOn } = await import(`${DIST}/org/distill/default-on.js`);
const { ensureGithubIssuesDistiller, GITHUB_DISTILLER_KEY, GITHUB_DISTILL_JOB_ID } = await import(`${DIST}/org/distill/github-preset.js`);
const { resolveJobRunner, explicitRunner } = await import(`${DIST}/scheduler/actions/_headless.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why || ""}`); } };
const row = async () => (await itemsPool.query(`SELECT enabled, requester FROM org_distiller WHERE key=$1`, [GITHUB_DISTILLER_KEY])).rows[0];
const cleanup = async () => {
  await itemsPool.query(`DELETE FROM org_distiller WHERE key=$1`, [GITHUB_DISTILLER_KEY]);
  await itemsPool.query(`DELETE FROM org_cron WHERE id=$1`, [GITHUB_DISTILL_JOB_ID]);
};
const on = (actor) => ensureDistillerDefaultOn(GITHUB_DISTILLER_KEY, ensureGithubIssuesDistiller, { actor, source: "pgtest-default-on" });

try {
  await cleanup();
  await on("__don_a__");
  const r1 = await row();
  const job = (await itemsPool.query(`SELECT enabled FROM org_cron WHERE id=$1`, [GITHUB_DISTILL_JOB_ID])).rows[0];
  chk("G1 아직 없으면 켠 채로 만든다 · 실행 계정은 적지 않는다 · 돌릴 잡도 켜진다",
    r1?.enabled === true && r1.requester == null && job?.enabled === true, JSON.stringify({ r1, job }));

  await itemsPool.query(`UPDATE org_distiller SET enabled=false, requester='__don_human__' WHERE key=$1`, [GITHUB_DISTILLER_KEY]);
  await on("__don_b__");
  const r2 = await row();
  chk("G2 이미 있는 증류기는 꺼져 있어도 건드리지 않는다 — 다른 사람이 수집을 켜도 되살아나지 않고 사람이 정한 실행 계정도 그대로다",
    r2?.enabled === false && r2.requester === "__don_human__", JSON.stringify({ r2 }));

  const ws = async () => "__ws_runner__", none = async () => null;
  chk("G3 실행 계정 순서 — 증류기에 적은 계정 → 워크스페이스 실행 계정 → 잡을 만든 사람",
    (await resolveJobRunner(explicitRunner(r1.requester, undefined), "__don_a__", ws)) === "__ws_runner__"
    && (await resolveJobRunner(explicitRunner(r1.requester, undefined), "__don_a__", none)) === "__don_a__"
    && (await resolveJobRunner(explicitRunner("__don_human__", undefined), "__don_a__", ws)) === "__don_human__");
} catch (e) {
  fail++; console.error("FAIL 예외 —", e?.stack ?? String(e));
} finally {
  try { await cleanup(); } catch (e) { console.error("cleanup 실패", e?.message); }
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
