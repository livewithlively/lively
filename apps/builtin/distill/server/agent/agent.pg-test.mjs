// 증류를 에이전트에게 맡기기(#6744) — 업데이트한 뒤의 10분 정비가 하는 일과, 에이전트를 멈추고 물러나게 할 때. **실제 Postgres 필요**.
//  실행: npm run build && ITEMS_DATABASE_URL=…(슈퍼유저) node apps/builtin/distill/server/agent/agent.pg-test.mjs
//  준비는 test-world(매니지드와 같은 조건 — 비특권 앱 역할 · 강제 행 보안 · 워크스페이스 둘). 이은 뒤에도 나가는 배치가 같은지는 distill-parity 의 둘째 바퀴가 전부 본다.
//  이게 틀리면: 업데이트한 고객의 증류가 멈추거나 달라지고, 멈춘 에이전트의 자료가 다른 기준으로 정리되고, 물러난 에이전트의 업무가 갈 곳을 잃는다.
import assert from "node:assert/strict";
process.env.LIVELY_CENTRAL_TASK_CAP = "0";   // 이 기계에서 진짜 판을 띄우지 않는다
process.env.LIVELY_TASK_SANDBOX = "off";
process.env.LIVELY_MEMBER_TASK_CAP = "100";
const { D, policyWorld } = await import("../../../../../src/v6/record/test-world.mjs");

await policyWorld("distill_agent", async ({ W1, W2, access, ask, callIt, chk, decide, define, inW, lively, mcp, mintToken, open, own, setAgentRecordEnabled, setHarnessRule, sql, upsertMember }) => {
  const { askApp, emitToApps } = await import(`${D}/apps/builtin-servers.js`);
  const { cronCapabilities } = await import(`${D}/capabilities/cron.js`);
  const { joinAppTools } = await import(`${D}/apps/builtin-tools.js`);
  await joinAppTools();
  const { buildToolCandidates, registry } = await import(`${D}/capabilities/index.js`);
  (await import(`${D}/mcp/mcp-surface.js`)).setToolCandidates(buildToolCandidates());
  const user = { userId: "boss", scopes: ["admin", "runtime", "items", "context", "memory"] };
  const call = (name, input, ws = W1) => inW(ws, () => registry.get(name).handler(input, user, { userId: "boss", actor: "boss", source: "user" }));
  const step = async (name, fn) => { let why = null; try { await fn(); } catch (e) { why = String(e?.stack ?? e).slice(0, 900); } chk(name, why === null, why); };

  const upkeep = (ws = W1) => inW(ws, () => emitToApps("workspace.upkeep", null));
  const setup = (ws = W1) => inW(ws, () => registry.get("org_distill_agent_set")
    .handler({initial_setup:true}, {...user,tokenSource:"session"}, {source:"web",actor:"boss"}));
  const charge = async (ws = W1) => (await sql(ws, `SELECT agent_key, joined FROM org_distill_agent`))[0] ?? null;
  const lanes = async (ws = W1) => Object.fromEntries((await sql(ws, `SELECT key, enabled, agent_key AS agent, requester, last_summary->'auto_disabled' AS held FROM org_distiller UNION ALL
    SELECT key, enabled, agent_key, requester, last_summary->'auto_disabled' FROM org_classifier`)).map(({ key, ...r }) => [key, r]));
  const agents = async (ws = W1) => (await sql(ws, `SELECT key, name, stage, sponsor_member AS sponsor, requesters, routines FROM agent WHERE key LIKE 'knowledge-keeper%' ORDER BY id`));
  const job = (ws, id, o = {}) => sql(ws, `INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES($1,$1,$2,$3::jsonb,600,$4,'boss')`,
    [id, o.action ?? "distill_sources_headless", JSON.stringify({ harness: "claude", ...(o.params ?? {}) }), o.enabled ?? true]);
  const lane = (ws, key, o = {}) => sql(ws, `INSERT INTO org_distiller(key, label, enabled, priority, thread_aware, batch_size, include_channels, match_system, requester, last_summary) VALUES($1,$1,$2,$3,false,5,$4,$5,$6,$7::jsonb)`,
    [key, o.enabled ?? true, o.priority ?? 0, o.channel ? [o.channel] : null, o.system ?? null, o.requester ?? null, o.summary ? JSON.stringify(o.summary) : null]);
  const source = (ws, id, channel) => sql(ws, `INSERT INTO source(id, name, kind, title, body_md, provenance, external_system, external_instance, external_id, fields, occurred_at, visibility)
    VALUES($1, 'src-' || $1::int, 'slack', '자료', '본문', 'observed', 'slack', 'default', 'x-' || $1::int, jsonb_build_object('container_name', $2::text), now(), 'open')`, [id, channel]);
  /** 정기 작업을 돌리고 나간 배치를 { 표식: [자료 번호] } 로 준다. 나간 위탁은 실패로 끝내 자료를 제자리로 돌린다. */
  const { markFinished } = await import(`${D}/node/task-store.js`);
  const sent = async (id, ws = W1) => {
    const r = await inW(ws, () => cronCapabilities.find((c) => c.name === "cron_run_now").handler({ id }, { userId: "boss" }, {}));
    const rows = await sql(ws, `SELECT id, requester_session AS marker, prompt FROM org_task WHERE status IN ('queued','running') ORDER BY id`);
    for (const t of rows) await inW(ws, () => markFinished(t.id, false, { summary: "끝" }, "시험용 실패"));
    return { status: r.status, summary: r.summary, out: Object.fromEntries(rows.map((t) => [t.marker, [...new Set([...t.prompt.matchAll(/\b(9\d{3})\b/g)].map((m) => Number(m[1])))].sort()])) };
  };

  //  이미 증류하던 두 웍스다. 처음 증류하는 웍스는 first-agent.pg-test.mjs 가 본다.
  for (const ws of [W1, W2]) await sql(ws, `INSERT INTO org_stranded_seen(source_id) VALUES(1)`);

  // ── 맡길 것이 없거나 맡길 수 없는 곳 ──
  await step("★ 증류기도 증류 정기 작업도 없는 곳에는 에이전트를 만들지 않는다", async () => {
    await upkeep();
    const cap = registry.get("org_distill_agent_set");
    for (const [caller,ctx] of [[user,{source:"mcp"}],[user,{source:"web",tokenHashPrefix:"token"}],
        [{...user,tokenSource:"surface"},{source:"web"}],[{...user,tokenSource:"static"},{source:"web"}],
        [{...user,appId:"distill"},{source:"web"}],[{...user,run:{run:"1"}},{source:"web"}]]) {
      await assert.rejects(inW(W1,() => cap.handler({initial_setup:true},caller,ctx)), e => e.status === 403);
    }
    assert.deepEqual([await agents(), await charge()], [[], null]);
  });
  await source(W1, 9001, "가"); await source(W1, 9002, "나"); await source(W1, 9003, "다");
  await lane(W1, "a", { priority: 3, channel: "가" }); await lane(W1, "off", { priority: 2, channel: "나", enabled: false });
  await lane(W1, "login", { priority: 1, channel: "라", enabled: false, requester: "u1", summary: { auto_disabled: true, auto_disabled_reason: "위탁 #1 자격 실패", error: "x" } });
  await sql(W1, `INSERT INTO org_classifier(key, label, enabled) VALUES('cat','붙이기',true)`);
  await job(W1, "all"); await job(W1, "cat", { action: "classify_knowledge_headless" });
  const plain = await sent("all");
  await step("에이전트 기능을 끈 곳은 그대로 돈다 — 에이전트도 담당도 없다", async () => {
    await inW(W1, () => setAgentRecordEnabled(false, "pgt", "pgt"));
    await upkeep();
    assert.deepEqual([await agents(), await charge(), (await lanes()).a.agent], [[], null, null]);
    assert.deepEqual((await sent("all")).out, plain.out);
    await inW(W1, () => setAgentRecordEnabled(true, "pgt", "pgt"));
  });
  await step("책임질 관리자가 없으면 다음 정비로 미룬다 — 증류는 그대로 돈다", async () => {
    await own.query(`UPDATE org_member SET state = 'inactive' WHERE id = 'boss'`);
    await upkeep();
    assert.deepEqual([await agents(), (await lanes()).a.agent], [[], null]);
    assert.deepEqual((await sent("all")).out, plain.out);
    await own.query(`UPDATE org_member SET state = 'active' WHERE id = 'boss'`);
  });

  // ── 잇기 ──
  await step("★ 정비만으로 담당이 생기지 않는다. 관리자가 생성을 확인하면 여럿이 정비해도 업무와 담당은 한 벌이다", async () => {
    const was = await lanes();
    await upkeep();
    assert.deepEqual([await agents(),await charge()],[[],null]);
    const answers = await Promise.allSettled([setup(),setup()]);
    assert.ok(answers.some(r=>r.status==="fulfilled"), String(answers[0]?.reason));
    await Promise.all([upkeep(), upkeep(), upkeep()]);
    const [a, ...more] = await agents();
    assert.deepEqual([more.length, a.stage, a.sponsor, a.requesters, a.routines ?? []], [0, "working", "boss", [], []]);
    const now = await lanes();
    for (const [key, l] of Object.entries(now)) assert.deepEqual(l, { ...was[key], agent: a.key }, key);
    assert.deepEqual([(await charge()).agent_key, (await charge()).joined.ok], [a.key, true]);
    assert.deepEqual((await sent("all")).out, plain.out);
  });
  await step("할 일이 없는 정비는 아무것도 바꾸지 않는다", async () => {
    const at = await charge();
    await upkeep();
    assert.deepEqual(await charge(), at);
  });
  await step("다른 워크스페이스에는 손대지 않고, 거기서는 거기 에이전트를 세운다", async () => {
    await lane(W2, "w2"); await job(W2, "all-w2");
    assert.deepEqual([await agents(W2), await charge(W2)], [[], null]);
    await setup(W2);
    await upkeep(W2);
    const [a] = await agents(W2);
    assert.equal((await lanes(W2)).w2.agent, a.key);
    const ids = (await own.query(`SELECT tenant_id::text AS ws, id FROM agent WHERE key = $1`, [a.key])).rows;
    assert.deepEqual([ids.length, new Set(ids.map((r) => r.ws)).size], [2, 2]);
  });
  await step("★ 새로 저장한 업무에는 바로, 옛 버전이 만든 업무에는 다음 정비가 담당을 적는다", async () => {
    await call("org_distill_duty_upsert", { key: "fresh", include_channels: ["마"], enabled: false });
    await call("org_distill_duty_category_upsert", { key: "fresh-cat", enabled: false });
    await lane(W1, "old", { channel: "바", enabled: false });
    let l = await lanes();
    assert.deepEqual([!!l.fresh.agent, !!l["fresh-cat"].agent, l.old.agent], [true, true, null]);
    await upkeep();
    l = await lanes();
    assert.equal(l.old.agent, l.a.agent);
  });

  // ── 멈춤 ──
  const KEY = (await charge()).agent_key;
  await step("★ 에이전트를 멈추면 켜진 업무가 바로 쉬고, 그 자료도 남은 자료도 나가지 않는다", async () => {
    await define(W1, { key: KEY, stage: "paused" });
    const l = await lanes();
    assert.deepEqual([l.a.enabled, l.a.held, l.cat.enabled, l.cat.held], [false, true, false, true]);
    assert.deepEqual([l.off.enabled, l.off.held], [false, null], "사람이 끈 업무에는 표식을 남기지 않는다");
    const r = await sent("all");
    assert.deepEqual([r.status, r.out], ["ok", {}]);
    assert.match(r.summary.skipped, /«지식 정리» 가 멈춰 있어/);
    assert.deepEqual((await sent("cat")).out, {});
  });
  await step("화면은 멈춘 에이전트를 기다리는 업무만 기다린다고 말한다 — 사람이 끈 업무와 로그인이 끊긴 업무는 아니다", async () => {
    const said = async () => { const l = await call("org_distill_duty_list"); return [l.agent.stage, l.agent.member, [...l.distillers, ...l.knowledge_lanes].filter((d) => d.waiting).map((d) => d.key).sort()]; };
    assert.deepEqual(await said(), ["paused", "agent-" + KEY, ["a", "cat"]]);
    const duties = async () => Object.fromEntries((await call("agent_overview", { agent: KEY })).duties.map((d) => [d.key.split(":")[1] ?? d.key, [d.on, d.href]]));
    const d = await duties();
    assert.deepEqual([d.a, d.cat, d.off], [[true, "#/context/distill/a"], [true, "#/context/distill"], [false, "#/context/distill/off"]]);
  });
  await step("멈춘 동안 업무를 켜 저장해도 돌지 않고 기다린다. 정비가 돌아도 그대로다", async () => {
    await call("org_distill_duty_upsert", { key: "fresh", enabled: true });
    await upkeep();
    const l = await lanes();
    assert.deepEqual([l.fresh.enabled, l.fresh.held], [false, true]);
    const { distiller: row } = await call("org_distill_duty_upsert", { key: "fresh", enabled: true, note: "x" });
    assert.equal(row.enabled, false, "저장한 답도 쉬는 상태다");
  });
  await step("★ 다시 일하게 하면 쉬던 업무만 켜지고, 멈추기 전과 같은 배치가 나간다", async () => {
    await call("org_distill_duty_upsert", { key: "a", enabled: false, priority: 3 });   // 저장 화면은 바꾸지 않은 «꺼짐» 도 보낸다
    await call("org_distill_duty_upsert", { key: "fresh", enabled: false });
    await call("org_distill_duty_category_upsert", { key: "fresh-cat", enabled: true });
    assert.equal((await lanes())["fresh-cat"].held, true);
    const { computePipelineOverview } = await import(`${D}/org/store/pipeline.js`);
    const { distill } = (await inW(W1, () => computePipelineOverview())).stages;
    assert.deepEqual([distill.held, distill.knowledge.held], [true, true], "현황이 «꺼짐» 이 아니라 «기다린다» 고 말할 수 있게 알린다");
    await call("org_distill_duty_category_upsert", { key: "fresh-cat", enabled: false });
    await define(W1, { key: KEY, stage: "working" });
    const l = await lanes();
    assert.deepEqual([l.a.enabled, l.a.held, l.cat.enabled, l.off.enabled], [true, null, true, false]);
    assert.deepEqual([l.fresh.enabled, l.fresh.held, l["fresh-cat"].enabled, l["fresh-cat"].held], [false, null, false, null], "멈춘 동안 사람이 끈 업무는 켜지 않는다");
    assert.deepEqual([l.login.enabled, l.login.held], [false, true], "로그인이 끊겨 멈춘 업무는 그대로 기다린다");
    assert.deepEqual((await sent("all")).out, plain.out);
  });
  await step("멈춘 채로 에이전트 기능을 끄면 다시 돈다 — 거기에는 다시 일하게 할 화면이 없다", async () => {
    await define(W1, { key: KEY, stage: "paused" });
    await inW(W1, () => setAgentRecordEnabled(false, "pgt", "pgt"));
    await upkeep();
    assert.equal((await lanes()).a.enabled, true);
    assert.deepEqual((await sent("all")).out, plain.out);
    await inW(W1, () => setAgentRecordEnabled(true, "pgt", "pgt"));
    await upkeep();
    assert.equal((await lanes()).a.enabled, false, "다시 켜면 멈춘 에이전트의 업무는 쉰다");
    await define(W1, { key: KEY, stage: "working" });
  });
  await step("앱을 끈 동안 에이전트를 멈췄으면, 앱을 다시 켜도 첫 배치부터 쉰다", async () => {
    const power = (on) => own.query(`UPDATE org_app SET enabled = $2 WHERE id = 'distill' AND tenant_id = $1`, [W1, on]);
    await sql(W1, `INSERT INTO org_app(id, title, version, enabled, source) VALUES('distill','증류','0.1.0',false,'{"kind":"builtin"}')`);
    await define(W1, { key: KEY, stage: "paused" });
    await power(true);
    assert.deepEqual((await sent("all")).out, {}, "설치가 끝나지 않은 앱에서는 실행하지 않는다.");
    await sql(W1, "UPDATE org_app SET status='active' WHERE id='distill'");
    assert.deepEqual((await sent("all")).out, {});
    await define(W1, { key: KEY, stage: "working" });
    assert.deepEqual((await sent("all")).out, plain.out);
  });

  // ── 담당 바꾸기 ──
  const hand = (key) => call("org_distill_agent_set", { key });
  const refused = (key, status, re) => assert.rejects(hand(key), (e) => { assert.deepEqual([e.status, re.test(e.message)], [status, true], e.message); return true; });
  await step("★ 다른 에이전트에게 넘기면 맡은 업무가 모두 넘어가고 배치는 그대로다. 정비가 되돌리지 않는다", async () => {
    await define(W1, { key: "raon", name: "라온", sponsor_member: "sp", charter_md: "지식을 돌본다" });
    const was = await lanes();
    await lane(W1, "loose", { channel: "사", enabled: false });
    const out = await hand("raon");
    assert.deepEqual([out.agent.key, (await call("org_distill_duty_list")).agent.name], ["raon", "라온"]);
    await upkeep();
    const now = await lanes();
    for (const [key, l] of Object.entries(was)) assert.deepEqual(now[key], { ...l, agent: "raon" }, key);
    assert.deepEqual([now.loose.agent, (await charge()).agent_key, (await agents()).length], ["raon", "raon", 1]);
    assert.deepEqual((await sent("all")).out, plain.out);
  });
  await step("멈춘 에이전트에서 일하는 에이전트로 넘기면 쉬던 업무가 다시 돈다", async () => {
    await define(W1, { key: "raon", stage: "paused" });
    assert.deepEqual([(await lanes()).a.enabled, (await sent("all")).out], [false, {}]);
    await hand(KEY);
    assert.deepEqual([(await lanes()).a.enabled, (await lanes()).a.agent], [true, KEY]);
    assert.deepEqual((await sent("all")).out, plain.out);
  });
  await step("★ 정비가 차례를 기다리는 사이 사람이 담당을 바꿨으면 그 담당에게 잇는다", async () => {
    const { withDistillDispatch } = await import(`${D}/builtin-apps/distill/server/distill/dispatch-lock.js`);
    const soon = () => new Promise((r) => setTimeout(r, 400));
    await define(W1, { key: "raon", stage: "working" });
    await lane(W1, "waits", { channel: "아", enabled: false });
    let free; const busy = inW(W1, () => withDistillDispatch(() => new Promise((r) => { free = r; })));
    const handed = hand("raon"); await soon();
    const kept = upkeep(); await soon();
    assert.equal((await charge()).agent_key, KEY, "배치를 고르는 중에는 바꾸지 않고 차례를 기다린다");
    free(); await Promise.all([busy, handed, kept]);
    const l = await lanes();
    assert.deepEqual([(await charge()).agent_key, l.a.agent, l.waits.agent], ["raon", "raon", "raon"]);
    await hand(KEY); await sql(W1, `DELETE FROM org_distiller WHERE key = 'waits'`); await define(W1, { key: "raon", stage: "paused" });
  });
  await step("관리자가 아니면 담당을 바꾸지 못하고, 업무 목록을 볼 수 없는 사람에게는 맡은 업무가 보이지 않는다", async () => {
    const as = (grants, scopes = ["items", "memory"]) => (name, input) => inW(W1, () => registry.get(name).handler(input, { userId: "u1", scopes, grants }, { userId: "u1", actor: "u1", source: "user" }));
    assert.equal(registry.get("org_distill_agent_set").scope, "admin");
    const seen = async (grants) => (await as(grants)("agent_overview", { agent: KEY })).duties.length;
    assert.deepEqual([await seen({ content: "read" }), await seen({ content: "read", pipeline: "read" }) > 0], [0, true]);
  });
  await step("멈췄거나 물러났거나 없는 에이전트, 에이전트 기능을 끈 곳에서는 받지 않고 아무것도 바꾸지 않는다", async () => {
    const was = [await charge(), await lanes()];
    await refused("raon", 409, /멈춰/); await refused("nobody", 404, /없습니다/); await refused(" ", 400, /key/);
    await define(W1, { key: "raon", stage: "retired" });
    await refused("raon", 409, /물러난/);
    await inW(W1, () => setAgentRecordEnabled(false, "pgt", "pgt"));
    await refused(KEY, 409, /에이전트 기능/);
    assert.equal((await call("org_distill_duty_list")).agent, null);
    await inW(W1, () => setAgentRecordEnabled(true, "pgt", "pgt"));
    assert.deepEqual([await charge(), await lanes()], was);
  });

  await step("우리가 심은 정기 작업의 설명은 새 말로 바꾸고, 사람이 고친 설명은 그대로 둔다", async () => {
    const { OLD_JOB_NOTES, migrateJobNotes } = await import(`${D}/builtin-apps/distill/server/distill/preset-text-migrate.js`);
    const { itemsPool } = await import(`${D}/db/client.js`);
    const mine = OLD_JOB_NOTES[0] + " 월요일에 볼 것";
    await sql(W1, `UPDATE org_cron SET note = $1, label = '자료 증류 — 켜진 레인 전부' WHERE id = 'all'`, [OLD_JOB_NOTES[0]]); await sql(W1, `UPDATE org_cron SET note = $1 WHERE id = 'cat'`, [mine]);
    assert.deepEqual([await inW(W1, () => migrateJobNotes(itemsPool)), await inW(W1, () => migrateJobNotes(itemsPool))], [2, 0]);
    for (const was of OLD_JOB_NOTES) {
      await sql(W1, `UPDATE org_cron SET note = $1 WHERE id = 'cat'`, [was]);
      await inW(W1, () => migrateJobNotes(itemsPool));
      assert.doesNotMatch((await sql(W1, `SELECT note FROM org_cron WHERE id = 'cat'`))[0].note, /증류기/, was);
    }
    await sql(W1, `UPDATE org_cron SET note = $1 WHERE id = 'cat'`, [mine]);
    const rows = await sql(W1, `SELECT id, label, note FROM org_cron`), notes = Object.fromEntries(rows.map((r) => [r.id, r.note]));
    assert.equal(rows.find((r) => r.id === "all").label, "자료 증류 — 켜진 업무 전부");
    assert.deepEqual([/증류기/.test(notes.all), notes.all.startsWith("증류 업무를 켤 때 자동 등록"), notes.cat], [false, true, mine]);
  });

  // ── 옛 도구 이름 — 관리자의 진짜 토큰으로 /mcp 를 부른다 ──
  const boss = (await inW(W1, () => mintToken({ userId: "boss", memberId: "boss", scopes: ["admin", "runtime", "items", "context", "memory"], label: "device-cli" }, "pgt"))).token;
  await step("★ 옛 이름으로 불러도 같은 도구가 답하고, 도구 목록에는 새 이름만 있다", async () => {
    const { tools } = (await mcp(boss, "tools/list", {})).result, names = tools.map((x) => x.name);
    assert.deepEqual(names.filter((n) => n.startsWith("org_distiller_")), []);
    assert.ok(names.includes("org_distill_duty_list") && names.includes("org_distill_duty_category_upsert"));
    for (const [old, now] of [["org_distiller_list", "org_distill_duty_list"], ["org_distiller_preview", "org_distill_duty_preview"]]) {
      const [a, b] = [await callIt(boss, old, { key: "a" }), await callIt(boss, now, { key: "a" })];
      assert.ok(a.json && !a.json.error, a.text); assert.deepEqual(Object.keys(a.json), Object.keys(b.json), old);
    }
  });
  await step("★ 옛 이름으로 꺼 두었거나 금지한 도구는 새 이름으로도 꺼져 있다. 새 이름으로 다시 정하면 그것을 따른다", async () => {
    const seen = async () => (await mcp(boss, "tools/list", {})).result.tools.some((x) => x.name === "org_distill_duty_tune");
    const works = async (name = "org_distill_duty_tune") => { const r = await callIt(boss, name, { key: "a" }); return !!r.json && !r.json.error; };
    assert.deepEqual([await seen(), await works(), await works("org_distiller_tune")], [true, true, true]);
    await sql(W1, `INSERT INTO org_tool(name, kind, enabled, auto_approve) VALUES('org_distiller_tune', 'builtin', false, false)`);
    assert.deepEqual([await seen(), await works(), await works("org_distiller_tune")], [false, false, false]);
    const shown = (await call("org_tools")).tools.filter((x) => /_tune$/.test(x.name));
    assert.deepEqual(shown.map((x) => [x.name, x.enabled]), [["org_distill_duty_tune", false]]);
    await call("org_tool_upsert", { name: "org_distill_duty_tune", kind: "builtin", enabled: true });
    assert.deepEqual([await seen(), await works()], [true, true]);
    assert.equal((await sql(W1, `SELECT auto_approve FROM org_tool WHERE name = 'org_distill_duty_tune'`))[0].auto_approve, false, "함께 정해 둔 값은 이어받는다");
    await call("org_tool_upsert", { name: "org_distiller_tune", kind: "builtin", enabled: false });
    assert.deepEqual([await seen(), await works()], [false, false], "옛 이름으로 저장해도 새 이름의 설정이다");
    await call("org_tool_remove", { name: "org_distill_duty_tune" });
    assert.deepEqual(await sql(W1, `SELECT name FROM org_tool WHERE name ~ '_tune$'`), [], "기본으로 되돌리면 옛 이름의 설정도 지운다");

    const rule = (id, to) => inW(W1, () => setHarnessRule({ kind: "tool", id, subject: { kind: "all", id: "" } }, to, null, {}));
    await rule("org_distill_duty_tune", "forbid");
    await sql(W1, `UPDATE org_harness_rule SET asset_id = 'org_distiller_tune' WHERE asset_id = 'org_distill_duty_tune'`);
    assert.deepEqual([await seen(), await works(), await works("org_distiller_tune")], [false, false, false]);
    await rule("org_distiller_tune", null);
    assert.deepEqual([await seen(), await works()], [true, true]);
  });
  //  구성원의 기본 도구에는 이 도구가 이미 들어 있다(#6818) — 고른 손발과 허락만 보려고 기본값을 꺼 두고, 끝나면 되돌린다.
  await step("에이전트의 손발에 옛 이름이 적혀 있으면 새 도구를 쥔 것이다. 뺀 도구에 옛 이름이 적혀 있으면 새 도구를 뺀 것이다", async () => {
    const has = async () => {
      const { r } = await open({ agent: KEY, actor: lively("boss", "관리자") });
      assert.ok(r.ok, JSON.stringify(r));
      return ["org_distill_duty_list", "org_distiller_list", "org_distill_duty_preview"].map((n) => r.policy.tools.includes(n));
    };
    await sql(W1, `UPDATE agent SET like_member = false, tools = '["org_distiller_list"]'::jsonb WHERE key = $1`, [KEY]);
    assert.deepEqual(await has(), [true, false, false]);
    await sql(W1, `UPDATE agent SET like_member = NULL, tools = '["knowledge_search"]'::jsonb WHERE key = $1`, [KEY]);
    assert.deepEqual(await has(), [true, false, true], "기본값이면 고르지 않아도 있다");
    await sql(W1, `UPDATE agent SET tools_off = '["org_distiller_list"]'::jsonb WHERE key = $1`, [KEY]);
    assert.deepEqual(await has(), [false, false, true]);
    await sql(W1, `UPDATE agent SET like_member = false, tools_off = NULL WHERE key = $1`, [KEY]);
  });

  await step("★ 이름이 바뀌기 전에 청하고 허락한 권한은 새 이름에도 듣는다", async () => {
    const me = lively("boss", "관리자"), { id, r } = await open({ agent: KEY, actor: me });
    assert.ok(r.ok, JSON.stringify(r));
    const o = { actor: me }, first = await ask(id, "org_distiller_list", "*", o);
    assert.equal(first.effect, "approval_required", JSON.stringify(first));
    await own.query(`UPDATE agent_access_request SET capability = 'org_distiller_list' WHERE run_id = $1`, [id]);
    assert.equal((await ask(id, "org_distill_duty_list", "*", o)).approvalId, first.approvalId, "같은 요청이 두 장이 되지 않는다");
    assert.equal((await decide(first.approvalId, me, "conversation")).status, "granted");
    await own.query(`UPDATE agent_access_grant SET capability = 'org_distiller_list' WHERE run_id = $1 OR conversation_id = 'c1'`, [id]);
    assert.deepEqual([(await ask(id, "org_distill_duty_list", "*", o)).effect, (await ask(id, "org_distiller_list", "*", o)).effect], ["allow", "allow"]);
    const run = await inW(W1, async () => (await import(`${D}/v6/record/run-store.js`)).loadRun(id));
    assert.deepEqual([(await inW(W1, () => access.liveGrants(run))).map((g) => g.capability), !!(await inW(W1, () => access.findGrant(run, "org_distill_duty_list", "*")))], [["org_distill_duty_list"], true]);
    const again = await open({ agent: KEY, actor: me });
    assert.ok(again.r.policy.tools.includes("org_distill_duty_list"), JSON.stringify(again.r.policy.tools));
    await sql(W1, `UPDATE agent SET like_member = NULL WHERE key = $1`, [KEY]);
  });
  await step("앱은 옛 이름으로도 제 도구를 만들지 못한다 — 부르면 새 이름의 도구로 바뀌는 이름이다", async () => {
    const { assertToolName } = await import(`${D}/org/asset-id.js`);
    for (const n of ["org_distiller_remove", "org_distill_duty_remove"]) assert.throws(() => assertToolName(n, "app_mcp"), /기본 도구가 쓰는 이름/, n);
  });

  // ── 물러남 ──
  await step("★ 맡은 일이 켜져 있으면 물러나지 못하고, 무엇이 남았는지 말한다", async () => {
    await assert.rejects(define(W1, { key: KEY, stage: "retired" }), /맡은 일이 \d+개 있다\(.*a.*붙이기/);
    assert.equal((await agents())[0].stage, "working");
  });
  await step("업무를 다시 켜도 은퇴를 되돌리거나 다른 담당을 만들지 않는다. 직접 후임을 정해야 이어진다", async () => {
    await call("org_distill_duty_upsert", { key: "a", enabled: false }); await call("org_distill_duty_upsert", { key: "login", enabled: true }); await call("org_distill_duty_upsert", { key: "login", enabled: false });
    await call("org_distill_duty_category_upsert", { key: "cat", enabled: false });
    //  카테고리 붙이기 정기 작업은 켜 둔다 — 새 워크스페이스에서 기본으로 켜져 있고, 맡은 업무로 세지 않는다.
    await sql(W1, `UPDATE org_cron SET enabled = false WHERE action <> 'classify_knowledge_headless'`);
    await define(W1, { key: KEY, stage: "retired" });
    await upkeep();
    assert.equal((await agents()).filter((a) => a.stage !== "retired").length, 0);
    await sql(W1, `UPDATE org_cron SET enabled = true`); await call("org_distill_duty_upsert", { key: "a", enabled: true });
    await upkeep();
    assert.equal((await agents()).filter(a => a.stage !== "retired").length, 0);
    assert.equal((await charge()).agent_key, KEY);
    assert.deepEqual((await sent("all")).out, {});
    const {agent:next} = await setup();
    await upkeep();
    assert.notEqual(next.key, KEY);
    assert.deepEqual([(await charge()).agent_key, (await lanes()).a.agent, (await lanes()).off.agent], [next.key, next.key, next.key]);
    assert.deepEqual((await sent("all")).out, plain.out);
  });

  // ── 메일을 맡긴 사람 ──
  const clear = async (ws) => { for (const t of ["org_task", "org_cron", "org_classifier", "org_distiller", "org_distill_agent"]) await sql(ws, `DELETE FROM ${t}`); };
  const mailOwner = async (jobs) => {
    await clear(W1);
    await lane(W1, "gmail-threads", { system: "gmail" });
    for (const [i, o] of jobs.entries()) await job(W1, `mail-${i}`, o);
    await upkeep();
    assert.equal((await charge()).joined.ok, true);
    return (await lanes())["gmail-threads"].requester;
  };
  await step("★ 계정을 비워 둔 메일 업무는 그 회차를 돌리던 사람이 맡긴 일이 된다", async () => {
    assert.equal(await mailOwner([{ params: { requester: "u1" } }]), "u1");
    assert.equal(await mailOwner([{ params: { requester: "u1", distiller: "gmail-threads" } }, { params: { requester: "u2", distiller: "다른 업무" } }]), "u1");
  });
  await step("★ 돌리는 사람이 여럿이거나 상시 세션에도 넣는 곳은 비워 둔다", async () => {
    assert.equal(await mailOwner([{ params: { requester: "u1" } }, { params: { requester: "u2" } }]), null);
    assert.equal(await mailOwner([{ params: { requester: "u1" } }, { action: "distill_sources", params: { session: "s" } }]), null);
  });

  await step("★ 채운 뒤에 상시 세션에 넣는 작업이 생겨도, 그 세션에는 잠긴 메일을 넣지 않는다", async () => {
    assert.equal(await mailOwner([{ params: { requester: "u1" } }]), "u1");
    await sql(W1, `INSERT INTO source(id, name, kind, title, body_md, provenance, external_system, external_instance, external_id, fields, occurred_at, visibility)
      VALUES(9100, 'src-9100', 'gmail_thread', '메일', '본문', 'observed', 'gmail', 'default', 'm-9100', '{"container_name":"받은편지함"}', now(), 'members')`);
    await sql(W1, `INSERT INTO source_member(source_id, subject_kind, member_id) VALUES(9100, 'member', 'u1')`);
    const plan = (action, params) => inW(W1, () => askApp("distill.runPlan", { action, params, createdBy: "boss" })).then((p) => p.lanes);
    assert.deepEqual([(await plan("distill_sources_headless", { requester: "u1" })).map((l) => [l.distiller, l.sources]), await plan("distill_sources", { session: "s" })], [[["gmail-threads", 1]], []]);
    await sql(W1, `UPDATE org_distiller SET requester = 'boss' WHERE key = 'gmail-threads'`);   // 사람이 다른 사람으로 정한 것은 그대로 듣는다
    await sql(W1, `INSERT INTO source_member(source_id, subject_kind, member_id) VALUES(9100, 'member', 'boss')`);
    assert.equal((await plan("distill_sources", { session: "s" })).length, 1);
    await sql(W1, `DELETE FROM source WHERE id = 9100`);
  });
  await step("★ 적기만 하고 견주기 전에 게이트웨이가 꺼졌으면, 다음 정비가 적기 전으로 되돌리고 다시 잰다", async () => {
    await clear(W1);
    await lane(W1, "gmail-threads", { system: "gmail", requester: "u2" }); await job(W1, "mail", { params: { requester: "u1" } });
    const [{ key }] = (await agents()).filter((a) => a.stage === "working"), [{ id }] = await sql(W1, `UPDATE org_distiller SET agent_key = $1, mail_owner = 'u2' RETURNING id`, [key]);
    await sql(W1, `INSERT INTO org_distill_agent(id, agent_key, joined) VALUES(1, $1, $2::jsonb)`, [key,
      JSON.stringify({ ok: false, at: new Date().toISOString(), duties: 1, doing: { was: null, duties: [{ table: "org_distiller", id: Number(id), key: "gmail-threads", was: null, requester: "u2" }] } })]);
    await upkeep();
    const c = await charge(), l = (await lanes())["gmail-threads"];
    assert.deepEqual([c.agent_key, c.joined.ok, c.joined.doing, l.agent, l.requester], [key, true, undefined, key, "u1"]);
  });

  // ── 이은 뒤가 다를 때 — 담당을 적는 순간 업무나 자료가 바뀌는 고장을 데이터베이스가 흉내 낸다 ──
  const trap = (body) => own.query(`CREATE OR REPLACE FUNCTION trap() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} RETURN NEW; END $$;
    DROP TRIGGER IF EXISTS trap ON org_distiller; CREATE TRIGGER trap BEFORE UPDATE OF agent_key ON org_distiller FOR EACH ROW EXECUTE FUNCTION trap()`);
  await step("★ 잇자 증류가 달라지면 되돌리고, 하루가 지나야 다시 해 본다. 증류는 전처럼 돈다", async () => {
    await clear(W1);
    await lane(W1, "a", { priority: 3, channel: "가" }); await lane(W1, "b", { priority: 2, channel: "나" }); await job(W1, "all");
    const before = await sent("all");
    await trap(`IF NEW.key = 'a' THEN NEW.criteria_md := CASE WHEN NEW.agent_key IS NULL THEN NULL ELSE '달라진 기준' END; END IF;`);
    await upkeep();
    const c = await charge();
    assert.deepEqual([c.agent_key, c.joined.ok, c.joined.differs], [null, false, ["a"]]);
    assert.deepEqual([(await lanes()).a.agent, (await lanes()).b.agent], [null, null]);
    assert.deepEqual((await sent("all")).out, before.out);
    await own.query(`DROP TRIGGER trap ON org_distiller`);
    await upkeep();
    assert.equal((await charge()).agent_key, null, "하루가 안 지났다");
    await sql(W1, `UPDATE org_distill_agent SET joined = jsonb_set(joined, '{at}', to_jsonb((now() - interval '25 hours')::text))`);
    await upkeep();
    assert.deepEqual([(await charge()).joined.ok, !!(await lanes()).a.agent], [true, true]);
  });
  await step("재는 동안 다른 쪽이 되돌렸으면(게이트웨이가 바뀌는 중) 이었다고 적지 않고, 다음 정비가 다시 잇는다", async () => {
    await lane(W1, "twice", { priority: 1, channel: "타", enabled: false });
    await own.query(`CREATE OR REPLACE FUNCTION undone() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.joined->'doing' IS NOT NULL THEN NEW.joined := NULL; END IF; RETURN NEW; END $$`);
    await own.query(`CREATE TRIGGER undone BEFORE INSERT OR UPDATE ON org_distill_agent FOR EACH ROW EXECUTE FUNCTION undone()`);
    await upkeep();
    assert.equal((await charge()).joined, null);
    await own.query(`DROP TRIGGER undone ON org_distill_agent`);
    await sql(W1, `UPDATE org_distiller SET agent_key = NULL WHERE key = 'twice'`);
    await upkeep();
    assert.deepEqual([(await charge()).joined.ok, (await lanes()).twice.agent], [true, (await charge()).agent_key]);
    await sql(W1, `DELETE FROM org_distiller WHERE key = 'twice'`);
  });
  await step("★ 멈춘 에이전트에 이을 때 달라져 되돌려도, 그 에이전트는 그대로 담당이고 증류는 쉰다", async () => {
    const key = (await charge()).agent_key;
    await define(W1, { key, stage: "paused" });
    await lane(W1, "late", { priority: 1, channel: "다" });
    await trap(`IF NEW.key = 'late' THEN NEW.criteria_md := CASE WHEN NEW.agent_key IS NULL THEN NULL ELSE '달라진 기준' END; END IF;`);
    await upkeep();
    await own.query(`DROP TRIGGER trap ON org_distiller`);
    assert.deepEqual([(await charge()).agent_key, (await charge()).joined.ok, (await lanes()).a.enabled, (await lanes()).late.agent], [key, false, false, null]);
    await sql(W1, `UPDATE org_distill_agent SET joined = NULL`);
    await upkeep();
    const l = await lanes();
    assert.deepEqual([l.late.agent, l.late.enabled, l.late.held], [key, false, true], "이은 업무는 바로 쉰다");
    assert.deepEqual((await sent("all")).out, {});
    await define(W1, { key, stage: "working" });
  });
  await step("재는 사이 새 자료가 들어온 것이면 다시 재어 잇는다", async () => {
    await clear(W1);
    await lane(W1, "a", { priority: 3, channel: "가" }); await job(W1, "all");
    await trap(`INSERT INTO source(id, name, kind, title, body_md, provenance, external_system, external_instance, external_id, fields, occurred_at, visibility, tenant_id)
      VALUES(9050, 'src-9050', 'slack', '자료', '본문', 'observed', 'slack', 'default', 'x-9050', '{"container_name":"가"}', now(), 'open', NEW.tenant_id) ON CONFLICT DO NOTHING;`);
    await upkeep();
    await own.query(`DROP TRIGGER trap ON org_distiller`);
    assert.deepEqual([(await charge()).joined.ok, !!(await lanes()).a.agent], [true, true]);
    assert.ok(Object.values((await sent("all")).out).flat().includes(9050));
  });
});
