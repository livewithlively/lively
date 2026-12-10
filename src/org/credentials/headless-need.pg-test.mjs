// 자료 정리 승인이 필요한가(#5999 결정 8) PG 통합 테스트 — **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=… node src/org/credentials/headless-need.pg-test.mjs
//
// 사양: 워크스페이스 실행 계정이 다른 사람이어도, 나를 실행 계정으로 **명시한** 켜진 레인이나 예약 작업이 있으면 내 승인이 필요하다
//  (그 명시가 워크스페이스 실행 계정보다 앞선다 — scheduler/actions/_headless).
//  N1 실행 계정이 다른 사람이고 나를 적은 것이 없다          → 필요 없음(runner 가 덮거나 · 준비 전)
//  N2 예약 작업의 params.requester 가 나(켜짐)              → 필요(lane_names_me) ★ 레인만 세면 놓친다
//  N3 그 작업이 꺼져 있다                                   → 필요 없음
//  N4 증류기 requester 가 나(앞뒤 공백 포함 · 켜짐)          → 필요
//  N5 실행 계정이 없다                                      → 필요(no_runner)
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { headlessStatusFor } = await import(`${DIST}/org/credentials/headless-connect.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why || ""}`); } };
const ME = "pgtest-hn-me", BOSS = "pgtest-hn-boss", JOB = "pgtest-hn-job", LANE = "pgtest-hn-lane";
const saved = (await itemsPool.query(`SELECT context_job_policy FROM org_runtime_config WHERE id=1`)).rows[0]?.context_job_policy ?? null;
const claude = async () => (await headlessStatusFor({ memberId: ME, isAdmin: false })).harnesses.find((h) => h.key === "claude");
const setRunner = (m) => itemsPool.query(`UPDATE org_runtime_config SET context_job_policy=$1::jsonb WHERE id=1`, [JSON.stringify(m ? { runner_member: m } : { runner_member: null })]);
const cleanup = async () => {
  await itemsPool.query(`DELETE FROM org_cron WHERE id=$1`, [JOB]);
  await itemsPool.query(`DELETE FROM org_distiller WHERE key=$1`, [LANE]);
};

try {
  await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES(1) ON CONFLICT DO NOTHING`);
  await cleanup();
  await setRunner(BOSS);
  const n1 = await claude();
  chk("N1 실행 계정이 다른 사람이고 나를 적은 것이 없으면 내 승인은 필요 없다", n1.needed === false && ["runner_covers", "runner_not_ready"].includes(n1.need_reason), JSON.stringify(n1));

  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, enabled) VALUES($1,'t','distill_sources_headless',$2::jsonb,true)`, [JOB, JSON.stringify({ requester: ME })]);
  const n2 = await claude();
  chk("N2 켜진 예약 작업이 나를 실행 계정으로 적었으면 내 승인이 필요하다 — 워크스페이스 실행 계정이 따로 있어도", n2.needed === true && n2.need_reason === "lane_names_me", JSON.stringify(n2));

  await itemsPool.query(`UPDATE org_cron SET enabled=false WHERE id=$1`, [JOB]);
  const n3 = await claude();
  chk("N3 꺼진 작업은 세지 않는다", n3.needed === false, JSON.stringify(n3));

  await itemsPool.query(`INSERT INTO org_distiller(key, label, enabled, requester) VALUES($1,'t',true,$2)`, [LANE, ` ${ME} `]);
  const n4 = await claude();
  chk("N4 켜진 증류기가 나를 실행 계정으로 적었으면(앞뒤 공백이 있어도) 내 승인이 필요하다", n4.needed === true && n4.need_reason === "lane_names_me", JSON.stringify(n4));
  await itemsPool.query(`DELETE FROM org_distiller WHERE key=$1`, [LANE]);

  await setRunner(null);
  const n5 = await claude();
  chk("N5 실행 계정이 없으면 내 승인이 필요하다(잡을 만든 사람 계정으로 돈다)", n5.needed === true && n5.need_reason === "no_runner", JSON.stringify(n5));
} catch (e) {
  fail++; console.error("FAIL 예외 —", e?.stack ?? String(e));
} finally {
  try { await cleanup(); await itemsPool.query(`UPDATE org_runtime_config SET context_job_policy=$1::jsonb WHERE id=1`, [saved == null ? null : JSON.stringify(saved)]); } catch (e) { console.error("cleanup 실패", e?.message); }
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
