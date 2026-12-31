// 앱 하나를 등록하고 빼면 코어를 고치지 않고 예약의 목록 · 실행 · 초기 행이 따라온다(#6933 A08).
//  앱을 넣은 판과 뺀 판을 각각 새 프로세스로 켠다. 선언은 providers/jobs 에만 더하고, 부팅 · 시계 · 목록 · 현황은 제품의 것을 그대로 부른다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
if (!process.env.ITEMS_DATABASE_URL) throw Error("시험용 ITEMS_DATABASE_URL이 필요합니다.");
const at = (path) => import(new URL("../../../dist/" + path, import.meta.url));
const ID = "fake-daily", NEW = "fake-new", MINE = "fake-mine";

async function phase(installed) {
  const { jobs, registerJobs } = await at("apps/providers/jobs.js"), ran = [];
  const run = async (_params, job) => { ran.push(job.id); return { status: "ok", summary: { by: "fake" } }; };
  const seed = { interval_sec: 600, enabled: true, note: "시험 앱이 깐다" };
  if (installed) jobs.push(...registerJobs({ core: [{ key: "fake_sweep", order: 900, label: "시험 앱의 정리", params: [], stage: "manage", serverOnly: true, teamRunner: true, system: { ids: [ID] }, run,
    seeds: [{ ...seed, id: ID, on: "boot", label: "시험 앱의 하루 정리" }, { ...seed, id: NEW, on: "workspace", order: 9, label: "새 워크스페이스의 정리" }, { ...seed, id: "fake-clock", on: "clock", label: "조건이 맞을 때만", when: async () => true }, { ...seed, id: "fake-never", on: "clock", label: "조건이 맞지 않음", when: async () => false }] }] }));
  const { itemsPool, q } = await at("db/client.js"), { initSessionsInfra } = await at("org/schema/sessions-infra.js"), { cronCapabilities } = await at("capabilities/cron.js");
  const { runSchedulerTickOnce, runCronById, seedClockJobs, cronConcurrencySnapshot } = await at("scheduler/engine.js"), { seedDefaultContextJobs } = await at("org/pipeline/default-jobs.js");
  const { computePipelineOverview } = await at("org/store/pipeline.js"), { SERVER_JOBS } = await at("v6/record/agent-limits.js"), { CONTEXT_JOB_ACTIONS } = await at("org/credentials/headless-connect.js");
  const row = async (id) => (await q(itemsPool, `SELECT * FROM org_cron WHERE id=$1`, [id]))[0];
  const list = (view) => cronCapabilities.find((c) => c.name === "cron_list").handler({ view }, { userId: "kim" }), set = (input) => cronCapabilities.find((c) => c.name === "cron_set").handler(input, { userId: "kim" }, { actor: "kim" });
  const tick = async () => { await runSchedulerTickOnce(); for (let i = 0; i < 200; i++) { await new Promise((ok) => setTimeout(ok, 25)); if (!cronConcurrencySnapshot().running && i > 8) break; } };
  await initSessionsInfra(itemsPool); await seedClockJobs();
  const born = await row(ID);
  if (installed) {
    assert.deepEqual([born.label, born.action, born.interval_sec, born.enabled, born.note], ["시험 앱의 하루 정리", "fake_sweep", 600, true, "시험 앱이 깐다"], "부팅이 선언한 행을 심는다");
    assert.ok(await row("fake-clock") && !(await row("fake-never")), "조건이 맞는 행만 심는다");
    const made = []; await seedDefaultContextJobs("maker", async (v) => { made.push(v.id); return { id: v.id }; });
    assert.deepEqual(made, ["distill-sources-headless", "classify-knowledge-headless", NEW], "새 워크스페이스의 초기 예약에 들어간다");
    assert.ok(SERVER_JOBS.has("fake_sweep") && CONTEXT_JOB_ACTIONS.includes("fake_sweep"));
    //  사람이 바꾼 주기와 끔은 다시 켜도 그대로다.
    await itemsPool.query(`UPDATE org_cron SET interval_sec=1200, enabled=false WHERE id='fake-clock'`); await initSessionsInfra(itemsPool); await seedClockJobs();
    assert.deepEqual([(await row("fake-clock")).interval_sec, (await row("fake-clock")).enabled], [1200, false]);
    const system = await list("system"), all = await list("all");
    assert.deepEqual(system.jobs.find((j) => j.id === ID)?.automation, { kind: "system", definition: ID, binding: ID });
    assert.equal(all.actions.find((a) => a.key === "fake_sweep")?.label, "시험 앱의 정리");
    assert.equal((await computePipelineOverview()).stages.manage.job?.id, ID, "현황의 단계가 선언을 따른다");
    await assert.rejects(set({ view: "workspace", id: ID, enabled: false }), /시스템이 사용하는 이름/);
    await set({ id: MINE, action: "fake_sweep", interval_sec: 600 });
    assert.deepEqual((await list("workspace")).jobs.find((j) => j.id === MINE)?.automation, { kind: "workspace", id: MINE }, "같은 종류를 직접 만든 예약은 워크스페이스 것이다");
    await tick();
    assert.deepEqual([...new Set(ran)].sort(), [ID, MINE].sort()); assert.deepEqual([(await row(ID)).last_status, (await row(ID)).last_summary], ["ok", { by: "fake" }]);
  } else {
    assert.ok(born, "뺀 판도 켜지고 남은 행을 지우지 않는다");
    await itemsPool.query(`UPDATE org_cron SET last_run_at=now()-interval '1 day' WHERE id<>ALL($1)`, [[ID, MINE]]);
    const was = [await row(ID), await row(MINE)];
    await tick();
    assert.deepEqual([await row(ID), await row(MINE)], was, "실행기가 없는 행은 돌리지도 고치지도 않는다");
    assert.match(JSON.stringify(await runCronById(ID)), /실행하는 앱이 없습니다/);
    assert.ok(!(await list("all")).actions.some((a) => a.key === "fake_sweep") && !SERVER_JOBS.has("fake_sweep") && !CONTEXT_JOB_ACTIONS.includes("fake_sweep"));
    await assert.rejects(set({ id: "fake-again", action: "fake_sweep" }), /allowlist/);
    const made = []; await seedDefaultContextJobs("maker", async (v) => { made.push(v.id); return { id: v.id }; });
    assert.deepEqual(made, ["distill-sources-headless", "classify-knowledge-headless"]);
    await set({ id: "after-recall", action: "refresh_repo", params: { repo: "x" }, enabled: false });
    assert.ok(await row("after-recall"), "다른 예약은 그대로 만든다");
    await set({ id: MINE, enabled: false });
    assert.equal((await row(MINE)).enabled, false, "남은 예약은 사람이 끌 수 있다");
  }
  await itemsPool.end();
}

const which = process.argv[2];
if (which) { await phase(which === "with"); process.exit(0); }
const start = (name) => { const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name], { env: process.env, encoding: "utf8", timeout: 120_000 }); if (r.status !== 0) throw Error(`${name} 판이 실패했습니다\n${(r.stderr + r.stdout).slice(-4000)}`); };
const { itemsPool } = await at("db/client.js");
const BOOT = {   // 지금까지 모든 웍스에 심은 행. 번호 · 종류 · 주기 · 켬이 바뀌면 기존 웍스와 새 웍스가 갈린다.
  "refresh-all-domainmap": ["도메인맵 is 신선화 (전 repo)", "refresh_all", {}, 600, true], "refresh-provision-bases": ["작업 base 레포 확보·최신화 (워크트리 원본)", "refresh_bases", {}, 1800, true],
  "map-unmapped-domains": ["미매핑 코드유닛 LLM 분류 (상시 세션 주입)", "map_unmapped", {}, 1800, false], "classify-unmapped-knowledge": ["카테고리 붙이기 (상시 세션 주입, #982)", "classify_knowledge", {}, 3600, false],
  "keepalive-managed-sessions": ["상시 세션 keep-alive", "ensure_managed_sessions", {}, 120, true], "push-clickup": ["ClickUp 내보내기", "connector_push", { system: "clickup" }, 120, false],
  "push-wiki-notion": ["노션 내보내기", "wiki_push", {}, 600, false], "sync-clickup": ["ClickUp 가져오기", "connector_sync", { system: "clickup" }, 240, false],
};
try {
  const seeded = Object.fromEntries((await itemsPool.query(`SELECT id, label, action, params, interval_sec, enabled FROM org_cron WHERE id=ANY($1) ORDER BY id`, [Object.keys(BOOT)])).rows.map((r) => [r.id, [r.label, r.action, r.params, r.interval_sec, r.enabled]]));
  assert.deepEqual(seeded, BOOT); console.log("ok  새 웍스의 기본 예약은 종전과 같다");
  // 기존 웍스에는 옛 기본 이름으로 심은 행이 있다. 그 글자 그대로일 때만 새 이름으로 바꾸고, 사람이 고친 이름과 설정은 둔다.
  const OLD = { "push-clickup": "ClickUp 아웃바운드 푸시 (우리 편집→ClickUp)", "push-wiki-notion": "위키 아웃바운드 푸시 (산출 지식→노션 피드, #976)", "sync-clickup": "우리가 고친 이름",
    "distill-sources-headless": "자료 증류 (수집된 원본→지식, 헤드리스)", "classify-knowledge-headless": "카테고리 붙이기 (미분류 지식→카테고리, 헤드리스)", "sync-notion-full": "Notion 일일 전체 스윕(아카이브·완결성)" };
  const NOW = { "push-clickup": "ClickUp 내보내기", "push-wiki-notion": "노션 내보내기", "sync-clickup": "우리가 고친 이름", "distill-sources-headless": "자료 증류", "classify-knowledge-headless": "카테고리 붙이기", "sync-notion-full": "노션 하루 한 번 전체 확인" };
  const added = Object.keys(OLD).filter((id) => !BOOT[id]);
  for (const id of added) await itemsPool.query(`INSERT INTO org_cron(id, label, action, interval_sec, enabled) VALUES ($1,'',$2,86400,false)`, [id, id === "sync-notion-full" ? "connector_sync" : id.replaceAll("-", "_")]);
  for (const [id, label] of Object.entries(OLD)) await itemsPool.query(`UPDATE org_cron SET label=$2, enabled=true WHERE id=$1`, [id, label]);
  await (await at("org/schema/sessions-infra.js")).initSessionsInfra(itemsPool);
  const named = (await itemsPool.query(`SELECT id, label, enabled FROM org_cron WHERE id=ANY($1)`, [Object.keys(OLD)])).rows;
  await itemsPool.query(`DELETE FROM org_cron WHERE id=ANY($1)`, [added]);
  for (const id of Object.keys(OLD).filter((x) => BOOT[x])) await itemsPool.query(`UPDATE org_cron SET label=$2, enabled=$3 WHERE id=$1`, [id, BOOT[id][0], BOOT[id][4]]);
  assert.deepEqual(Object.fromEntries(named.map((r) => [r.id, r.label])), NOW); assert.ok(named.every((r) => r.enabled)); console.log("ok  옛 기본 이름만 새 이름으로 바뀌고 고친 이름과 켬은 그대로다");
  start("with"); console.log("ok  앱을 넣으면 초기 행 · 목록 · 실행 · 현황이 따라온다");
  start("without"); console.log("ok  앱을 빼면 서버는 켜지고, 남은 행은 지우지 않은 채 돌리지 않는다");
} finally {
  await itemsPool.query(`DELETE FROM org_cron WHERE id=ANY($1)`, [[ID, NEW, MINE, "fake-clock", "fake-again", "after-recall"]]);
  await itemsPool.end();
}
