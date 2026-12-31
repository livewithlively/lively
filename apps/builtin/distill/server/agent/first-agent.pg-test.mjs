// 새 웍스의 증류를 누가 맡고 시작하나(#6933). **실제 Postgres 필요**.
//  실행: npm run build && ITEMS_DATABASE_URL=…(슈퍼유저) node apps/builtin/distill/server/agent/first-agent.pg-test.mjs
//  이게 틀리면: 새 웍스의 증류가 담당 없이 돌거나, 이미 증류하던 웍스의 담당과 결과가 저절로 바뀐다.
import assert from "node:assert/strict";
process.env.LIVELY_CENTRAL_TASK_CAP = "0";   // 이 기계에서 진짜 판을 띄우지 않는다
process.env.LIVELY_TASK_SANDBOX = "off";
process.env.LIVELY_MEMBER_TASK_CAP = "100";
const { D, policyWorld } = await import("../../../../../src/v6/record/test-world.mjs");

await policyWorld("distill_first_agent", async ({ W1, W2, chk, define, inW, own, setAgentRecordEnabled, sql }) => {
  const { emitToApps } = await import(`${D}/apps/builtin-servers.js`);
  const { cronCapabilities } = await import(`${D}/capabilities/cron.js`);
  const { joinAppTools } = await import(`${D}/apps/builtin-tools.js`);
  await joinAppTools();
  const { registry } = await import(`${D}/capabilities/index.js`);
  const { personaOf } = await import(`${D}/v6/record/task-agent.js`);
  const { markFinished } = await import(`${D}/node/task-store.js`);
  const user = { userId: "boss", scopes: ["admin", "runtime", "items", "context", "memory"] };
  const step = async (name, fn) => { let why = null; try { await fn(); } catch (e) { why = String(e?.stack ?? e).slice(0, 900); } chk(name, why === null, why); };
  const upkeep = (ws) => inW(ws, () => emitToApps("workspace.upkeep", null));
  const charge = async (ws) => (await sql(ws, `SELECT agent_key, set_by FROM org_distill_agent`))[0] ?? null;
  const owners = async (ws) => Object.fromEntries((await sql(ws, `SELECT key, agent_key, requester FROM org_distiller UNION ALL SELECT key, agent_key, requester FROM org_classifier`)).map((r) => [r.key, [r.agent_key, r.requester]]));
  const job = (ws, id, action, enabled = true) => sql(ws, `INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES($1,$1,$2,'{"harness":"claude"}'::jsonb,600,$3,'boss')`, [id, action, enabled]);
  const source = (ws, id) => sql(ws, `INSERT INTO source(id, name, kind, title, body_md, provenance, external_system, external_instance, external_id, fields, occurred_at, visibility)
    VALUES($1, 'src-' || $1::int, 'slack', '자료', '본문', 'observed', 'slack', 'default', 'x-' || $1::int, '{"container_name":"가"}'::jsonb, now(), 'open')`, [id]);
  /** 정기 작업을 돌리고 나간 배치를 준다. 배치는 실패로 끝내 자료를 제자리로 돌린다. */
  const run = async (ws, id) => {
    await inW(ws, () => cronCapabilities.find((c) => c.name === "cron_run_now").handler({ id }, { userId: "boss" }, {}));
    const rows = await sql(ws, `SELECT id, requester, requester_session, agent_key, agent_binding, exec_profile FROM org_task WHERE status IN ('queued','running') ORDER BY id`);
    const texts = [];
    for (const t of rows) { texts.push(await inW(ws, () => personaOf(t))); await inW(ws, () => markFinished(t.id, false, { summary: "끝" }, "시험용 실패")); }
    return { rows, texts };
  };
  /** 증류한 적이 없던 때로 되돌린다. */
  const fresh = async (ws) => { for (const t of ["org_distill_agent", "org_distiller_seen", "org_stranded_seen", "org_classifier_seen", "knowledge_source"]) await sql(ws, `DELETE FROM ${t}`); await sql(ws, `DELETE FROM org_task WHERE exec_profile = 'context'`); };

  await step("1 증류가 없거나 정기 작업이 꺼진 웍스에는 담당을 적지 않는다", async () => {
    await upkeep(W1);
    assert.equal(await charge(W1), null);
    await job(W1, "distill-sources-headless", "distill_sources_headless", false);
    await upkeep(W1);
    assert.equal(await charge(W1), null);
    await sql(W1, `UPDATE org_cron SET enabled = true WHERE id = 'distill-sources-headless'`);
  });
  await step("★ 2 새 웍스의 증류는 기본 에이전트가 맡고, 실행 계정과 업무의 기준은 그대로다", async () => {
    await sql(W1, `INSERT INTO org_distiller(key, label, enabled, thread_aware, batch_size, requester) VALUES('default','기본 증류',true,false,5,NULL)`);
    await sql(W1, `INSERT INTO org_classifier(key, label, enabled) VALUES('cat','붙이기',true)`);
    const was = await sql(W1, `SELECT key, enabled, criteria_md, requester FROM org_distiller`);
    await upkeep(W1);
    assert.deepEqual(await charge(W1), { agent_key: "liv", set_by: "system" });
    assert.deepEqual(await owners(W1), { default: ["liv", null], cat: ["liv", null] });
    assert.deepEqual(await sql(W1, `SELECT key, enabled, criteria_md, requester FROM org_distiller`), was);
    assert.equal((await sql(W1, `SELECT count(*)::int AS n FROM agent`))[0].n, (await sql(W1, `SELECT count(*)::int AS n FROM agent WHERE key NOT LIKE 'knowledge-keeper%'`))[0].n, "새 에이전트를 만들지 않는다");
  });
  await step("★ 3 배치는 그 담당의 일로 나가고, 제품의 기본 글은 증류에 싣지 않는다", async () => {
    await source(W1, 9001);
    const { rows, texts } = await run(W1, "distill-sources-headless");
    assert.deepEqual(rows.map((t) => [t.requester, t.agent_key, t.agent_binding]), [["boss", "liv", "collect"]]);
    assert.equal(texts[0]?.md, "# 수집 담당 · " + (await sql(W1, `SELECT name FROM agent WHERE key = 'liv'`))[0].name);
    await sql(W1, `UPDATE agent SET charter_md = '계약 자료를 먼저 정리한다.' WHERE key = 'liv'`);
    assert.match((await run(W1, "distill-sources-headless")).texts[0].md, /계약 자료를 먼저 정리한다\./, "웍스가 정한 역할은 싣는다");
  });
  await step("4 관리자가 고른 담당은 정비가 바꾸지 않는다", async () => {
    await define(W1, { key: "keeper", name: "정리 담당", sponsor_member: "boss", charter_md: "자료를 정리한다" });
    await inW(W1, () => registry.get("org_distill_agent_set").handler({ key: "keeper" }, user, { source: "web", actor: "boss" }));
    await fresh(W1).then(() => sql(W1, `INSERT INTO org_distill_agent(id, agent_key, set_by) VALUES(1, 'keeper', 'boss')`));
    await upkeep(W1);
    assert.deepEqual(await charge(W1), { agent_key: "keeper", set_by: "boss" });
    await sql(W1, `UPDATE org_distill_agent SET agent_key = NULL`);
    await upkeep(W1);
    assert.equal((await charge(W1)).agent_key, null, "비워 둔 담당도 정한 것이다");
  });

  // ── 이미 증류하던 웍스 ──
  await job(W2, "all", "distill_sources_headless"); await source(W2, 9101);
  for (const [what, mark] of [["읽은 자료", `INSERT INTO org_stranded_seen(source_id) VALUES(9999)`], ["자료에서 만든 지식", null], ["지난 배치", null]]) {
    await step(`★ 5 이미 증류하던 웍스(${what})의 담당은 비워 둔 채 그대로 돈다`, async () => {
      await fresh(W2);
      if (mark) await sql(W2, mark);
      else if (what === "지난 배치") await sql(W2, `INSERT INTO org_task(requester, prompt, harness, exec_profile, status) VALUES('boss','지난 일','claude','context','done')`);
      else { await sql(W2, `INSERT INTO knowledge(name, title, body_md) VALUES('made','만든 지식','본문') ON CONFLICT DO NOTHING`); await sql(W2, `INSERT INTO knowledge_source(name, source_id) VALUES('made', 9101)`); }
      await upkeep(W2);
      assert.equal(await charge(W2), null);
      await sql(W2, `DELETE FROM knowledge_source`);
      if (what !== "자료에서 만든 지식") assert.deepEqual((await run(W2, "all")).rows.map((t) => t.agent_key), [null]);
      assert.equal(await charge(W2), null);
    });
  }
  await step("★ 6 정비보다 먼저 나가는 첫 배치도 기본 에이전트의 일이다", async () => {
    await fresh(W2);
    assert.deepEqual((await run(W2, "all")).rows.map((t) => t.agent_key), ["liv"]);
    assert.deepEqual(await charge(W2), { agent_key: "liv", set_by: "system" });
  });
  await step("7 기본 에이전트가 멈췄거나 에이전트 기능을 끈 웍스에서는 담당 없이 그대로 돈다", async () => {
    await fresh(W2);
    await own.query(`UPDATE agent SET stage = 'paused' WHERE key = 'liv' AND tenant_id = $1`, [W2]);
    await upkeep(W2);
    assert.deepEqual([await charge(W2), (await run(W2, "all")).rows.map((t) => t.agent_key)], [null, [null]]);
    await own.query(`UPDATE agent SET stage = 'working' WHERE key = 'liv' AND tenant_id = $1`, [W2]);
    await fresh(W2);
    await inW(W2, () => setAgentRecordEnabled(false, "pgt", "pgt"));
    await upkeep(W2);
    assert.deepEqual([await charge(W2), (await run(W2, "all")).rows.map((t) => t.agent_key)], [null, [null]]);
    await inW(W2, () => setAgentRecordEnabled(true, "pgt", "pgt"));
  });
});
