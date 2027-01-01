// 라이블리 AI로 증류하기(#6128)를 가짜 계정 서버와 끝까지 돌린다. **실제 Postgres 필요**.
//  실행: npm run build && ITEMS_DATABASE_URL=…(슈퍼유저) node apps/builtin/distill/server/lively-ai/lively-ai.pg-test.mjs
//  준비는 test-world(매니지드와 같은 조건 — 비특권 앱 역할, 강제 행 보안, 워크스페이스 둘). AI 계정으로 도는 길이 전과 같은지는 distill-parity 가 본다.
//  이게 틀리면: 고객이 모르는 사이에 고객의 구독으로 증류하고, 배포할 때마다 자료를 잃거나 같은 글을 두 번 쓰고, 잠긴 자료의 내용이 모두에게 보이는 글로 나간다.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
process.env.LIVELY_CENTRAL_TASK_CAP = "0";   // 이 기계에서 진짜 판을 띄우지 않는다
process.env.LIVELY_TASK_SANDBOX = "off";
process.env.LIVELY_MEMBER_TASK_CAP = "100";
process.env.LIVELY_TENANT_HEADER_SECRET = "s3cret";
const { D, policyWorld } = await import("../../../../../src/v6/record/test-world.mjs");
const EX = JSON.parse(readFileSync(new URL("../../fixtures/distill-step.v1.json", import.meta.url), "utf8"));

// ── 가짜 계정 서버 ──
const OPEN = EX.plan.distill, cloud = { plan: OPEN, base: undefined, from: undefined, planStatus: 200, plans: 0, turns: [], seen: [], open: 0 };
const server = http.createServer((req, res) => {
  const parts = []; req.on("data", (c) => parts.push(c)); req.on("end", async () => {
    const body = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"), json = (status, o) => { if (!res.destroyed) res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(o)); };
    if (req.headers["x-lively-tenant-auth"] !== "s3cret") return json(401, {});
    if (req.url === "/api/tenant/plan") { const base = cloud.only?.[req.headers["x-lively-tenant"]] ?? cloud.base; cloud.plans++; return json(cloud.planStatus, { plan: null, ...(cloud.plan ? { distill: cloud.plan } : {}), ...(base === undefined ? {} : { distill_default: base }), ...(cloud.from === undefined ? {} : { distill_default_from: cloud.from }) }); }
    if (req.url !== "/api/tenant/distill/step") return json(404, {});
    cloud.seen.push({ ...body, slug: req.headers["x-lively-tenant"] }); cloud.open++; res.on("close", () => cloud.open--);
    const turn = cloud.turns.length > 1 ? cloud.turns.shift() : cloud.turns[0], r = typeof turn === "function" ? await turn(body, res) : turn;
    if (r) json(r.status ?? 200, r.status ? r.body ?? {} : { v: 1, ...r });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
/** 차례대로 답한다. 마지막 답은 되풀이한다. 답을 주지 않으면(HANG) 매달린다. */
const play = (...turns) => { cloud.turns = turns; cloud.seen = []; };
const HANG = () => null, ask = (state, ...asks) => ({ next: "ask", state, asks });
const mine = (b) => b.sources.filter((s) => !s.context).map((s) => s.id);
const done = (o) => (b) => ({ next: "done", items: [], skipped: [], left: [], used: { read_units: 1, items: 0, credits: 5 }, ...(typeof o === "function" ? o(b) : o) });
const skipAll = done((b) => ({ skipped: [{ sources: mine(b), why: "남길 것 없음" }] }));
const create = (name, sources, o = {}) => ({ op: "create", name, title: `제목 ${name}`, type: "reference", category: "ops", lifecycle: "active", body: `${name} 본문`, sources, why: "새 글", ...o });

await policyWorld("distill_lively", async ({ W1, W2, chk, define, inW, own, setAgentRecordEnabled, sql }) => {
  const { emitToApps } = await import(`${D}/apps/builtin-servers.js`);
  const { cronCapabilities } = await import(`${D}/capabilities/cron.js`);
  const { updateRuntimeConfig } = await import(`${D}/org/store/runtime-config.js`);
  const { markCanceled } = await import(`${D}/node/task-store.js`);
  await (await import(`${D}/apps/builtin-tools.js`)).joinAppTools();
  const { registry } = await import(`${D}/capabilities/index.js`);
  const tool = (name, input = {}, who = "boss", ws = W1) => inW(ws, () => registry.get(name).handler(input, { userId: who, scopes: who === "boss" ? ["admin", "memory"] : ["memory"] }, { userId: who, actor: who, source: "web", viewer: who }));
  const refused = async (p, status) => { try { await p; } catch (e) { assert.equal(e.status, status, e.message); return e.message; } assert.fail(`${status} 로 거절되어야 한다`); };
  const { pace } = await import(`${D}/builtin-apps/distill/server/lively-ai/talk.js`);
  Object.assign(pace, { retryMs: [5, 5, 5], beatMs: 25 });
  const step = async (name, fn) => { let why = null; try { await fn(); } catch (e) { why = String(e?.stack ?? e).slice(0, 1600); } chk(name, why === null, why); };
  const until = async (what, fn) => { for (let i = 0; i < 500; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error(`기다리다 지쳤다: ${what}`); };

  for (const ws of [W1, W2]) {
    await inW(ws, async () => (await import(`${D}/apps/seed.js`)).seedBuiltinApps());
    await inW(ws, () => updateRuntimeConfig({ workspace_hub_url: `http://127.0.0.1:${server.address().port}` }, "boss", "test"));
    await sql(ws, `INSERT INTO category(key, name, origin, should) VALUES('ops', '운영', 'human', '배포와 장애')`);
    await sql(ws, `INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES('all', 'all', 'distill_sources_headless', '{"harness":"claude"}', 600, true, 'boss')`);
    await sql(ws, `INSERT INTO org_stranded_seen(source_id) VALUES(0)`);   // 이미 증류하던 웍스다 — 정비가 담당을 정하지 않는다
  }
  const lane = (key, o = {}, ws = W1) => sql(ws, `INSERT INTO org_distiller(key, label, enabled, priority, thread_aware, batch_size, batch_max_msgs, include_channels, requester, lookback_days, distill_by, criteria_md)
    VALUES($1, $1, true, $2, true, $3, $4, $5, $6, $7, $8, '남길 기준') RETURNING id`, [key, o.priority ?? 0, o.threads ?? 50, o.msgs ?? 500, [o.channel ?? key], o.requester ?? null, o.days ?? null, o.by ?? null]);
  let ext = 0;
  const source = async (channel, o = {}, ws = W1) => {
    const [r] = await sql(ws, `INSERT INTO source(kind, title, body_md, provenance, external_system, external_instance, external_id, fields, occurred_at, updated_at, visibility)
      VALUES('slack', $1, $2, 'observed', 'slack', 'default', $3, $4::jsonb, now() - $5::int * interval '1 minute', now() - $6::int * interval '1 minute', $7) RETURNING id`,
      [o.title ?? "자료", o.body ?? "본문", `x${++ext}`, JSON.stringify({ container_name: channel, author_name: "가람", thread_ts: o.thread ?? `t${ext}`, ...o.fields }), o.age ?? 1, o.age ?? 1, o.who ? "members" : "open"]);
    for (const m of o.who ?? []) await sql(ws, `INSERT INTO source_member(source_id, subject_kind, member_id) VALUES($1, 'member', $2)`, [r.id, m]);
    return Number(r.id);
  };
  const doc = async (name, o = {}, ws = W1) => {
    await sql(ws, `INSERT INTO knowledge(name, title, body_md, visibility, type, injection, provenance, external_system, created_at) VALUES($1, $1, $2, $3, 'reference', $4, $5, $6, now() - interval '1 day')`,
      [name, o.body ?? `${name} 원래 글`, o.who ? "members" : "open", o.always ? "always" : "recalled", o.mirror ? "observed" : "authored", o.mirror ? "notion" : null]);
    for (const m of o.who ?? []) await sql(ws, `INSERT INTO knowledge_member(name, subject_kind, member_id) VALUES($1, 'member', $2)`, [name, m]);
    await sql(ws, `INSERT INTO knowledge_category(name, category_id, state) SELECT $1, id, 'confirmed' FROM category WHERE key = 'ops'`, [name]);
    if (o.from) await sql(ws, `INSERT INTO knowledge_source(name, source_id, relation, created_at) SELECT name, $2, 'derived_from', created_at FROM knowledge WHERE name = $1`, [name, o.from]);
    return name;
  };
  const by = (v, ws = W1) => sql(ws, `INSERT INTO org_distill_setting(id, distill_by) VALUES(1, $1) ON CONFLICT (tenant_id, id) DO UPDATE SET distill_by = $1`, [v]);
  const cron = async (id = "all", ws = W1) => (await inW(ws, () => cronCapabilities.find((c) => c.name === "cron_run_now").handler({ id }, { userId: "boss" }, {}))).summary;
  const tasks = (ws = W1) => sql(ws, `SELECT id::int AS id, requester_session AS marker, status, exec_profile AS profile, result, error, prompt, attempt FROM org_task ORDER BY id`);
  const task = async (id, ws = W1) => (await tasks(ws)).find((t) => t.id === id);
  const batches = (ws = W1) => sql(ws, `SELECT task_id::int AS task, step, saved, closing FROM org_distill_batch ORDER BY task_id`);
  /** 정기 작업을 돌리고, 라이블리 AI 배치가 끝날 때까지 기다린다. 새로 생긴 작업 행을 준다. */
  const go = async (ws = W1, id = "all") => {
    const last = Math.max(0, ...(await tasks(ws)).map((t) => t.id)), summary = await cron(id, ws);
    await until("배치가 끝난다", async () => !(await tasks(ws)).some((t) => t.profile === "app" && t.status === "running"));
    return { summary, rows: (await tasks(ws)).filter((t) => t.id > last) };
  };
  /** 이 자료를 아직 대기열이 보나 — 판정 기록도 연결도 없다. */
  const waiting = async (...ids) => { const seen = new Set((await sql(W1, `SELECT source_id FROM org_distiller_seen UNION SELECT source_id FROM org_stranded_seen UNION SELECT source_id FROM knowledge_source`)).map((r) => Number(r.source_id))); return ids.filter((i) => !seen.has(i)); };
  const text = async (name, ws = W1) => (await sql(ws, `SELECT body_md, visibility, version, updated_by, title, lifecycle FROM knowledge WHERE name = $1`, [name]))[0];
  const from = async (name) => (await sql(W1, `SELECT source_id FROM knowledge_source WHERE name = $1 ORDER BY source_id`, [name])).map((r) => Number(r.source_id));
  const notes = (ws = W1) => sql(ws, `SELECT member_id, title, body, dedupe_key FROM org_app_notification ORDER BY created_at, id`);
  const trouble = async () => Object.fromEntries((await sql(W1, `SELECT source_id, fails FROM org_distill_trouble`)).map((r) => [r.source_id, r.fails]));
  /** 남은 것을 모두 치운다 — 다음 묶음이 앞 묶음의 자료를 보지 않게. */
  const wipe = async () => {
    for (const ws of [W1, W2]) for (const t of ["org_distill_batch", "org_distill_trouble", "org_distill_setting", "org_task", "org_distiller", "source", "org_app_notification"]) await sql(ws, `DELETE FROM ${t}`);
    await sql(W1, `DELETE FROM knowledge WHERE name NOT LIKE 'doc-%'`); Object.assign(cloud, { plan: OPEN, base: undefined, from: undefined, planStatus: 200, only: null }); play(skipAll);
  };
  /** 돌리던 게이트웨이가 사라진 것처럼 표시를 오래된 것으로 돌리고 10분 정비를 부른다. */
  const tidyUp = async (ws = W1) => { await sql(ws, `UPDATE org_task SET updated_at = now() - interval '5 minutes' WHERE status = 'running'`); await inW(ws, () => emitToApps("workspace.upkeep", null)); };
  /** 돌리던 게이트웨이가 사라졌다 — 그 배치를 돌리던 쪽은 아무것도 남기지 못하고 멈춘다. */
  const vanish = async () => { await sql(W1, `UPDATE org_task SET flags = flags || '{"owner":"사라짐"}' WHERE status = 'running'`); await until("돌던 쪽이 멈춘다", () => cloud.open === 0); };
  const quiet = (ws = W1) => until("모두 끝난다", async () => !(await tasks(ws)).some((t) => t.profile === "app" && t.status === "running") && !(await batches(ws)).length);

  // ── 누가 증류하나 ──
  await step("★ A1 고른 곳도 기본값도 없으면 전처럼 위탁으로 나간다 — 계정 서버가 어떻게 답하든, 답하지 않든", async () => {
    for (const [plan, base, status] of [[OPEN, undefined, 200], [OPEN, false, 200], [OPEN, "yes", 200], [EX.plan_blocked.distill, false, 200], [null, undefined, 200], [null, false, 200], [OPEN, true, 404], [OPEN, true, 403], [OPEN, true, 500]]) {
      await wipe(); await lane("a"); await source("a"); await source("기타"); Object.assign(cloud, { plan, base, planStatus: status });
      const { rows, summary } = await go(), at = `${JSON.stringify(plan)} ${base} ${status}`;
      assert.deepEqual(rows.map((r) => [r.marker, r.profile, r.status]), [["cron:all#a", "context", "queued"], ["cron:all", "context", "queued"]], at);
      assert.equal(cloud.seen.length, 0); assert.equal(summary.lively_waiting, undefined, `쉬는 것이 없다 ${at}`); assert.equal((await notes()).length, 0);
    }
  });
  await step("A2 업무 하나만 고르면 그 업무만 라이블리 AI로 돈다", async () => {
    await wipe(); await lane("a", { by: "lively", priority: 2 }); await lane("b", { priority: 1 }); const s = await source("a"); await source("b"); await source("기타");
    const { rows, summary } = await go();
    assert.deepEqual(rows.map((r) => [r.marker, r.profile]), [["cron:all#a", "app"], ["cron:all#b", "context"], ["cron:all", "context"]]);
    assert.deepEqual(cloud.seen.map((x) => [x.run, x.step, x.purpose, x.duty.key, mine(x)]), [[`d${rows[0].id}`, 1, "save", "a", [s]]]);
    assert.equal(summary.batches[0].by, "lively"); assert.equal(rows[0].status, "done");
  });
  await step("A3 워크스페이스가 고르면 맡은 업무가 없는 자료까지, AI 계정으로 정한 업무만 빼고 돈다", async () => {
    await wipe(); await by("lively"); await lane("a", { priority: 3 }); await lane("b", { by: "account", priority: 2 }); const s = [await source("a"), await source("b"), await source("기타")];
    const { rows } = await go();
    assert.deepEqual(rows.map((r) => [r.marker, r.profile]), [["cron:all#a", "app"], ["cron:all#b", "context"], ["cron:all", "app"]]);
    assert.deepEqual(cloud.seen.map((x) => [x.duty.key, mine(x)]).sort(), [["a", [s[0]]], [null, [s[2]]]].sort());
    await wipe(); await by("lively"); const lone = await source("기타");   // 켜진 업무가 하나도 없는 곳
    const only = await go(); assert.deepEqual(only.rows.map((r) => [r.marker, r.profile, r.status]), [["cron:all", "app", "done"]]); assert.deepEqual(mine(cloud.seen[0]), [lone]);
    assert.equal((await go()).rows.length, 0, "넘긴 자료는 다시 나가지 않는다");
  });
  await step("★ A4 쓸 수 없으면 쉰다 — 고객의 AI 계정으로 넘기지 않고, 자료는 그대로 기다린다", async () => {
    await wipe(); await by("lively"); await lane("a", { priority: 2 }); await lane("b", { by: "account", priority: 1 }); const s = await source("a"), o = await source("기타");
    for (const [plan, status, says] of [[null, 200, /쓸 수 없습니다/], [EX.plan_blocked.distill, 200, /다 썼습니다/], [OPEN, 500, /확인하지 못했습니다/], [OPEN, 404, /쓸 수 없습니다/]]) {
      cloud.plan = plan; cloud.planStatus = status; const b = await source("b"), { rows, summary } = await go();
      assert.deepEqual(rows.map((r) => [r.marker, r.profile]), [["cron:all#b", "context"]], "AI 계정 업무는 그대로 돈다"); assert.match(summary.lively_waiting, says);
      assert.deepEqual(await waiting(s, o), [s, o]); await sql(W1, `DELETE FROM org_task`); await sql(W1, `DELETE FROM source WHERE id = $1`, [b]);
      const idle = await go(); assert.equal(idle.rows.length, 0); assert.match(idle.summary.skipped, says, "쉬는 것을 «이미 판정함» 이라고 하지 않는다");
    }
    assert.equal(cloud.seen.length, 0); cloud.plan = OPEN; cloud.planStatus = 200;
    assert.deepEqual((await go()).rows.map((r) => r.marker), ["cron:all#a", "cron:all"], "쓸 수 있게 되면 이어서 한다");
    await wipe(); await by("lively"); await source("기타"); await sql(W1, `UPDATE category SET state = 'deprecated'`);
    const none = await go(); await sql(W1, `UPDATE category SET state = 'active'`); assert.equal(none.rows.length, 0); assert.match(none.summary.skipped, /카테고리/);
  });
  await step("A5 기간이 비었으면 최근 90일만 — 오래된 자료도 바뀌면 보고, 남의 몫으로 넘기지 않는다", async () => {
    await wipe(); await by("lively"); const day = 1440; await lane("a", { priority: 2 }); await lane("b", { priority: 1, days: 365 });
    const old = await source("a", { age: 91 * day }), near = await source("a", { age: 89 * day }), far = await source("b", { age: 300 * day }), stray = await source("기타", { age: 91 * day }), again = await source("a", { age: 200 * day });
    await doc("오래된-글", { from: again }); await sql(W1, `UPDATE knowledge_source SET created_at = now() - interval '199 days' WHERE source_id = $1`, [again]);
    await sql(W1, `UPDATE source SET updated_at = now() - interval '100 days' WHERE id = $1`, [again]);
    await go(); assert.deepEqual(cloud.seen.flatMap(mine).sort((x, y) => x - y), [near, far, again].sort((x, y) => x - y)); assert.deepEqual(await waiting(old, stray), [old, stray]);
  });
  await step("★ A6 맡긴 사람의 눈으로만 읽고, 볼 수 있는 사람이 다른 자료를 한 배치에 섞지 않는다", async () => {
    await wipe(); await by("lively"); await lane("a", { priority: 3 }); await lane("b", { priority: 2, requester: "u1" });
    const open = await source("a"), hid = await source("a", { who: ["boss"] }), locked = await source("b", { who: ["u1"], age: 1 }), pub = await source("b", { age: 5 }), other = await source("b", { who: ["u2"] }), stray = await source("기타", { who: ["boss"] });
    await go(); await go();
    assert.deepEqual(cloud.seen.map((x) => [x.duty.key, mine(x), x.sources.some((s) => s.locked)]).sort((x, y) => x[1][0] - y[1][0]), [["a", [open], false], ["b", [locked], true], ["b", [pub], false]]);
    assert.deepEqual(await waiting(hid, other, stray), [hid, other, stray], "정기 작업을 만든 관리자의 눈으로 넓히지 않는다");
  });
  await step("A7 같은 업무의 배치는 한 번에 하나다", async () => {
    await wipe(); await lane("a", { by: "lively" }); await source("a"); play(HANG); await cron(); await until("걸음이 간다", () => cloud.seen.length);
    const late = await source("a"), s = await cron(); assert.match(s.batches[0].skipped, /이전 배치/); assert.deepEqual(await waiting(late), [late]);
    await sql(W1, `INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES('two', 'two', 'distill_sources_headless', '{"harness":"claude"}', 600, true, 'boss')`); const other = await cron("two"); await sql(W1, `DELETE FROM org_cron WHERE id = 'two'`);
    assert.match(other.batches[0].skipped, /이전 배치/, "다른 정기 작업이 낸 것이어도"); assert.equal((await tasks()).length, 1);
    await inW(W1, async () => markCanceled((await tasks())[0].id)); await until("치운다", async () => !(await batches()).length);
  });
  await step("A8 상시 세션에 넣는 작업에서도 갈라진다", async () => {
    await wipe(); await lane("a", { by: "lively" }); await source("a");
    await sql(W1, `INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES('inj', 'inj', 'distill_sources', '{"session":"없는-세션"}', 600, true, 'boss')`);
    await refused(go(W1, "inj"), 403);
    // 본인이 소유한 대화를 고른 경우에만 상시 세션으로 전달할 수 있다.
    await sql(W1, "INSERT INTO org_session_state(id,owner,label,dir) VALUES('box-boss-a080cc00','boss','증류 시험','/tmp')");
    await sql(W1, `UPDATE org_cron SET params='{"session":"box-boss-a080cc00"}' WHERE id='inj'`);
    try {
      const { rows, summary } = await go(W1,"inj");
      assert.deepEqual(rows.map((r) => [r.marker, r.profile, r.status]), [["cron:inj#a", "app", "done"]]); assert.equal(summary.by, "lively");
    } finally {
      await sql(W1, "DELETE FROM org_cron WHERE id='inj'");
      await sql(W1, "DELETE FROM org_session_state WHERE id='box-boss-a080cc00'");
    }
  });

  // ── 아무것도 고르지 않은 몫의 기본값(#6131) ──
  const app = [["cron:all#a", "app"], ["cron:all", "app"]], ctx = [["cron:all#a", "context"], ["cron:all", "context"]], ran = ({ rows }) => rows.map((r) => [r.marker, r.profile]);
  const kept = async (ws = W1) => (await sql(ws, `SELECT base_by FROM org_distill_setting`))[0]?.base_by ?? null;
  const keep = (v, ws = W1) => sql(ws, `INSERT INTO org_distill_setting(id, base_by) VALUES(1, $1) ON CONFLICT (tenant_id, id) DO UPDATE SET base_by = $1`, [v]);
  const two = async () => [await source("a"), await source("기타")];
  await step("★ A9 기본값이 라이블리 AI면 고르지 않은 업무와 맡은 업무가 없는 자료가 라이블리 AI로 돈다 — 어디로 가는지 관리자에게 한 번 알린다", async () => {
    await wipe(); await lane("a"); await two(); cloud.base = true; const first = await go();
    assert.deepEqual(ran(first), app); assert.ok(first.rows.every((r) => r.status === "done")); assert.equal(await kept(), "lively");
    const [n, ...more] = await notes(); assert.equal(more.length, 0); assert.equal(n.member_id, "boss"); assert.match(n.title, /라이블리 AI가/); assert.match(n.body, /라이블리 서버를 거쳐 AI 모델로/); assert.match(n.body, /최근 90일/); assert.match(n.body, /연결한 AI 계정으로 하려면/);
    await two(); assert.deepEqual(ran(await go()), app); assert.equal((await notes()).length, 1, "다음 차례에는 다시 알리지 않는다");
  });
  await step("★ A10 기본값이 바뀔 때마다 한 번 알린다 — AI 계정으로 돌아갈 때도 고객의 구독을 쓰게 되므로 알린다", async () => {
    await wipe(); await lane("a"); const turn = async (base, want, count) => { cloud.base = base; await two(); assert.deepEqual(ran(await go()), want); await sql(W1, `DELETE FROM org_task`); assert.equal(await kept(), want === app ? "lively" : "account"); assert.equal((await notes()).length, count, `${base} ${count}`); };
    await turn(false, ctx, 0); await turn(true, app, 1); await turn(false, ctx, 2); await turn(false, ctx, 2); await turn(true, app, 3);
    const [, n] = await notes(); assert.match(n.title, /연결한 AI 계정/); assert.match(n.body, /기본에서 빠져/);
    //  정기 작업 둘이 나란히 같은 값을 들었다
    const { choice, keepBase } = await import(`${D}/builtin-apps/distill/server/lively-ai/use.js`); await wipe(); await keep("account");
    await inW(W1, async () => { const read = [await choice(), await choice()]; await Promise.all(read.map((c) => keepBase(c, "lively"))); assert.deepEqual(read.map((c) => c.base), ["lively", "lively"]); }); assert.equal((await notes()).length, 1); assert.equal(await kept(), "lively");
  });
  await step("★ A11 계정 서버가 또렷이 말하지 않으면 적어 둔 값을 따른다 — 라이블리 AI였으면 고객의 AI 계정으로 넘기지 않는다", async () => {
    const still = async (o, was, want, why) => {
      await wipe(); await lane("a"); await keep(was); const s = await two(); Object.assign(cloud, o); const got = await go(), at = `${JSON.stringify(o)} ${was}`;
      assert.deepEqual(ran(got), want, at); if (why) { assert.match(got.summary.skipped, why, at); assert.deepEqual(await waiting(...s), s, at); } assert.equal(await kept(), was, at); assert.equal((await notes()).length, 0, at);
    };
    for (const planStatus of [500, 502, 429, 401]) { await still({ base: true, planStatus }, "lively", [], /확인하지 못했습니다/); await still({ base: true, planStatus }, "account", ctx); }
    //  비밀이 어긋났거나(403) 창구를 못 찾았거나(404) 장부를 읽지 못해 칸이 빠진 답은 «기본이 아니다» 라는 말이 아니다
    for (const o of [{ planStatus: 403 }, { planStatus: 404 }, { plan: null }]) { await still(o, "lively", [], /쓸 수 없습니다/); await still(o, "account", ctx); }
    //  계정 서버를 옛 판으로 되돌렸거나 이상한 값이 왔다. 쓸 수 있다고 하면 그대로 돈다
    for (const base of [undefined, null, 1, "true", {}]) { await still({ base }, "lively", app); await still({ base }, "account", ctx); }
    //  계정 서버가 없는 곳(직접 설치). 매니지드에서 그 주소를 읽지 못했을 때도 이 모양이다
    const hub = (url) => inW(W1, () => updateRuntimeConfig({ workspace_hub_url: url }, "boss", "test")); await hub(null);
    try { await still({ base: true }, "lively", [], /쓸 수 없습니다/); await still({ base: true }, "account", ctx); await still({ base: true }, null, ctx); } finally { await hub(`http://127.0.0.1:${server.address().port}`); }
  });
  await step("★ A12 기본값이 라이블리 AI인데 지금 쓸 수 없으면 쉰다. 이 워크스페이스만 닫았으면 AI 계정으로 돌아가고 알린다", async () => {
    for (const [plan, why] of [[EX.plan_blocked.distill, /다 썼습니다/], [null, /쓸 수 없습니다/]]) {
      await wipe(); await lane("a"); await keep("lively"); const s = await two(); Object.assign(cloud, { plan, base: true }); const idle = await go();
      assert.equal(idle.rows.length, 0); assert.match(idle.summary.skipped, why); assert.deepEqual(await waiting(...s), s); assert.equal(await kept(), "lively"); assert.equal((await notes()).filter((n) => n.dedupe_key.startsWith("distill-base")).length, 0);
    }
    await wipe(); await lane("a"); await keep("lively"); await two(); Object.assign(cloud, { plan: null, base: false }); assert.deepEqual(ran(await go()), ctx); assert.equal(await kept(), "account"); assert.equal((await notes()).length, 1);
    await wipe(); await lane("a"); await two(); cloud.base = true; await sql(W1, `UPDATE category SET state = 'deprecated'`); const none = await go(); await sql(W1, `UPDATE category SET state = 'active'`); assert.equal(none.rows.length, 0); assert.match(none.summary.skipped, /카테고리/);
  });
  await step("★ A13 사람이 고른 것이 기본값보다 먼저다", async () => {
    await wipe(); await by("account"); await lane("a"); await two(); cloud.base = true; cloud.plans = 0; assert.deepEqual(ran(await go()), ctx); assert.equal(cloud.plans, 0, "워크스페이스가 골랐으면 묻지 않는다"); assert.equal((await notes()).length, 0);
    await wipe(); await by("account"); await keep("account"); await lane("a", { by: "lively" }); await two(); cloud.base = true; assert.deepEqual(ran(await go()), [app[0], ctx[1]]); assert.equal(await kept(), "lively"); assert.equal((await notes()).length, 0, "워크스페이스가 AI 계정을 골랐으면 바뀐 것이 없다");
    await wipe(); await lane("a", { by: "account" }); await two(); cloud.base = true; assert.deepEqual(ran(await go()), [ctx[0], app[1]]);
    await wipe(); await by("lively"); await keep("lively"); await lane("a"); await two(); cloud.base = false; assert.deepEqual(ran(await go()), app); assert.equal((await notes()).length, 0, "워크스페이스가 라이블리 AI를 골랐으면 바뀐 것이 없다");
  });
  await step("★ A14 워크스페이스마다 따로다", async () => {
    await wipe(); for (const ws of [W1, W2]) { await lane("a", {}, ws); await source("a", {}, ws); } cloud.base = false; cloud.only = { w2: true };
    assert.deepEqual([ran(await go(W1)), ran(await go(W2))], [[ctx[0]], [app[0]]]); assert.deepEqual([await kept(W1), await kept(W2)], ["account", "lively"]); assert.deepEqual([(await notes(W1)).length, (await notes(W2)).length], [0, 1]);
  });
  await step("★ A15 적지 못해도 들은 대로 돈다. 새 칸이 아직 없는 표에서도 고른 것은 읽힌다", async () => {
    await wipe(); await lane("a"); await two(); cloud.base = true; await own.query(`ALTER TABLE org_distill_setting ADD CONSTRAINT no_base CHECK (base_by IS NULL) NOT VALID`);
    try { assert.deepEqual(ran(await go()), app); assert.equal(await kept(), null); } finally { await own.query(`ALTER TABLE org_distill_setting DROP CONSTRAINT no_base`); }
    await wipe(); await lane("a", { by: "lively" }); await by("account"); await two(); cloud.base = false; await own.query(`ALTER TABLE org_distill_setting DROP COLUMN base_by`);
    try { assert.deepEqual(ran(await go()), [app[0], ctx[1]]); } finally { await own.query(`ALTER TABLE org_distill_setting ADD COLUMN base_by TEXT`); }
  });
  await step("A16 미리 보기와 목록은 묻지 않고 적어 둔 값으로 보여 준다", async () => {
    await wipe(); await lane("a"); await two(); await keep("lively"); cloud.base = false; cloud.plans = 0;
    assert.deepEqual((await tool("org_distill_duty_list")).distillers.map((d) => [d.key, d.by]), [["a", "lively"]]);
    const { nextDistillBatches } = await import(`${D}/builtin-apps/distill/server/jobs/distill.js`), next = await inW(W1, () => nextDistillBatches("distill_sources_headless", { harness: "claude" }, "boss"));
    assert.deepEqual(next.map((b) => [b.lane, b.by]), [["a", "lively"], [null, "lively"]]); assert.equal(cloud.plans, 0); assert.equal(await kept(), "lively");
  });

  // ── 주고받기와 저장 ──
  await step("★ B1 묻고 답하고 저장하고 닫는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); await doc("doc-ours", { from: await source("먼저", { age: 9e4 }) });
    const s = [await source("a", { thread: "T", title: "첫 글", body: "본문 하나", age: 5 }), await source("a", { thread: "T", age: 4 }), await source("a", { age: 3 }), await source("a", { age: 2 })];
    play(ask("s1", { id: "q1", kind: "search", queries: ["doc-ours 원래 글"], limit: 5 }, { id: "q2", kind: "read", names: ["doc-ours", "doc-open", "no-such"] }, { id: "q3", kind: "file", source: s[0] }),
      (b) => ask("s2", { id: "q4", kind: "check", items: [create("새-글", [s[0]]), create("doc-ours", [s[0]]), create("분류-없음", [s[0]], { category: "nope" }), { op: "edit", name: "doc-ours", edits: [{ old: "없는 말", new: "x" }], sources: [s[1]] }, { op: "edit", name: "doc-open", edits: [{ old: "열린 본문", new: "고침" }], sources: [s[1]] }] }),
      done({ items: [create("새-글", [s[0]]), { op: "append", name: "doc-open", title: null, body: "덧붙일 글", sources: [s[1]], why: "보탬" }, { op: "edit", name: "doc-ours", title: "고친 제목", edits: [{ old: "원래 글", new: "고친 글" }], sources: [s[1]], why: "낡음" }, { op: "cite", name: "doc-ours", sources: [s[2]], why: "이미 있다" }],
        skipped: [{ sources: [s[3]], why: "잡담" }], used: { read_units: 4, items: 3, credits: 64 } }));
    const { rows: [t] } = await go(), [one, two, three] = cloud.seen;
    //  예시 파일과 같은 칸을 같은 이름으로 보낸다
    const keys = (o) => Object.keys(o).sort(); assert.deepEqual(keys({ ...one, slug: 0 }).filter((k) => k !== "slug"), keys(EX.request));
    for (const k of ["duty", "workspace"]) assert.deepEqual(keys(one[k]), keys(EX.request[k])); assert.deepEqual(keys(one.sources[0]), keys(EX.request.sources[0])); assert.deepEqual(keys(one.workspace.categories[0]), keys(EX.request.workspace.categories[0]));
    assert.deepEqual(one.workspace.categories, [{ key: "ops", name: "운영", covers: "배포와 장애" }]); assert.equal(one.duty.criteria, "남길 기준"); assert.match(one.workspace.today, /^\d{4}-\d\d-\d\d$/);
    const times = await sql(W1, `SELECT id, occurred_at FROM source`); for (const x of one.sources) { assert.match(x.at, /T\d\d:\d\d:\d\d\+09:00$/, "워크스페이스의 시간대로 적는다"); assert.equal(Date.parse(x.at), Math.floor(times.find((t) => Number(t.id) === x.id).occurred_at.getTime() / 1000) * 1000); }
    assert.deepEqual([one.step, two.step, three.step, one.state, two.state, three.state], [1, 2, 3, null, "s1", "s2"]); assert.deepEqual(two.sources, one.sources, "걸음마다 같은 자료를 다시 보낸다");
    const head = one.sources.find((x) => x.id === s[0]); assert.deepEqual([head.title, head.body, head.by, head.channel, head.cut, head.file, head.locked, head.context], ["첫 글", "본문 하나", "가람", "a", false, null, false, false]);
    assert.equal(head.thread, one.sources.find((x) => x.id === s[1]).thread); assert.notEqual(head.thread, one.sources.find((x) => x.id === s[2]).thread);
    const [q1, q2, q3] = two.answers; assert.ok(q1.hits.some((h) => h.name === "doc-ours" && h.category === "ops" && h.snippet)); assert.deepEqual(q3, { id: "q3", missing: true }, "원본이 없는 자료");
    assert.deepEqual(q2.docs.map((d) => [d.name, d.can ?? "missing"]), [["doc-ours", "edit"], ["doc-open", "append"], ["no-such", "missing"]]); assert.equal(q2.docs[1].body, "열린 본문");
    assert.deepEqual(three.answers[0].checks.map((c) => c.problems.map((p) => p.code)), [[], ["name_taken"], ["bad_category"], ["old_not_found"], ["cannot_edit"]]);
    //  저장
    assert.deepEqual([(await text("새-글")).body_md, await from("새-글")], ["새-글 본문", [s[0]]]); assert.match((await text("doc-open")).body_md, /^열린 본문\n\n덧붙일 글$/);
    const ours = await text("doc-ours"); assert.deepEqual([ours.title, ours.body_md], ["고친 제목", "doc-ours 고친 글"]); assert.ok((await from("doc-ours")).includes(s[2]));
    //  닫기
    assert.deepEqual([t.status, t.error, t.result.by, t.result.credits, t.result.read_units, t.result.create, t.result.append, t.result.edit, t.result.cite, t.result.skipped, t.result.back], ["done", null, "lively", 64, 4, 1, 1, 1, 1, 1, 0]);
    assert.match(t.result.summary, /새 글 1건, 덧붙인 글 1건, 고친 글 1건, 근거만 이은 글 1건, 넘긴 자료 1건/); assert.deepEqual(t.result.notes, ["넘김 1건: 잡담"]);
    assert.ok(!/본문|덧붙일|고친 글이/.test(t.prompt)); assert.deepEqual(await batches(), []); assert.deepEqual(await waiting(...s), []); assert.equal((await go()).rows.length, 0);
    await sql(W1, `UPDATE knowledge SET body_md = '열린 본문' WHERE name = 'doc-open'`); await sql(W1, `DELETE FROM knowledge WHERE name = 'doc-ours'`);
  });
  await step("★ B1-1 슬랙 글이 부른 사람은 이름으로 바꿔 보낸다 — 앞글도 같고, 모르는 사람은 모른다고 적는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const who = (author_external_id, author_name) => ({ author_external_id, author_name });
    await source("a", { fields: who("U1", "가람") }); await source("a", { thread: "T", title: "<@U1> 확인", body: "<@U1> 확인 부탁", age: 9, fields: who("U2", "나래") }); await go();
    await source("a", { thread: "T", body: "<@U2> 했습니다. <@U9> 에게도", fields: who("U1", "가람") }); play(skipAll); await go();
    assert.deepEqual(cloud.seen[0].sources.map((x) => [x.context, x.title, x.body]), [[true, "@가람 확인", "@가람 확인 부탁"], [false, "자료", "@나래 했습니다. @멘션된 사람(이름 모름 · U9) 에게도"]]);
  });
  await step("B2 답글만 새로 오면 그 대화의 앞글과 이미 나온 지식을 함께 준다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const posts = []; for (let i = 0; i < 9; i++) posts.push(await source("a", { thread: "긴", body: `글 ${i}`, age: 100 - i }));
    await go(); await doc("대화-글", { from: posts[3] }); await doc("비밀-글", { from: posts[3], who: ["boss"] }); await doc("늘-글", { from: posts[3], always: true }); const secret = await source("a", { thread: "긴", who: ["boss"], age: 50 }), reply = await source("a", { thread: "긴", body: "답글", age: 1 });
    play(skipAll); await go(); const [b] = cloud.seen;
    assert.deepEqual(mine(b), [reply]); assert.deepEqual(b.sources.filter((x) => x.context).map((x) => x.id), [posts[0], ...posts.slice(-5)], "첫 글과 바로 앞 다섯 개"); assert.ok(!JSON.stringify(b).includes(`"id":${secret},`), "잠긴 글은 열린 배치에 싣지 않는다");
    assert.deepEqual(b.known, [{ name: "대화-글", title: "대화-글", thread: b.sources[0].thread }]);
  });
  //  슬랙 파일과 그 파일을 올린 글은 자료 둘로 따로 들어온다. 파일에는 대화도 채널 이름도 없고, 글의 원본(raw.files)에만 파일 번호가 있다. 글의 좌표는 «채널:시각» 이다.
  const place = (id) => sql(W1, `UPDATE source SET external_id = (fields->>'container_ref') || ':' || to_char(extract(epoch FROM occurred_at), 'FM9999999999.000000') WHERE id = $1`, [id]);
  const post = async (o = {}) => {
    const id = await source("고객", { thread: "T", ...o, fields: { container_ref: "C1", ...o.fields } });
    await sql(W1, `UPDATE source SET raw = $2::jsonb, parent_external_id = $3 WHERE id = $1`, [id, JSON.stringify("raw" in o ? o.raw : { files: (o.files ?? []).map((f) => ({ id: f, name: "화면.png" })) }), o.parent ?? null]);
    await place(id); return id;
  };
  const file = (no, o = {}) => source("", { title: "화면.png", body: "[BINARY] filename=화면.png mime=image/png size=10 url=https://x/y", age: 51, ...o, fields: { container_name: undefined, thread_ts: undefined, file_id: no, container_ref: "C1", channels: ["C1"], ...o.fields } });
  const drain = async () => { play(skipAll); while ((await go()).rows.length); play(skipAll); };
  const before = (b) => b.sources.filter((x) => x.context).map((x) => x.id);
  await step("★ B2-1 슬랙 파일은 함께 올린 글의 대화에서 읽는다 — 파일만 보면 왜 올렸는지 모른다", async () => {
    await wipe(); await by("lively"); const root = await post({ body: "[화면 의견]", age: 100 }), talk = []; for (let i = 0; i < 6; i++) talk.push(await post({ body: `글 ${i}`, age: 90 - i }));
    const host = await post({ body: "이 부분을 줄이면 좋겠다", age: 50, files: ["F0", "F1"], parent: "C1:T" }); await post({ body: "고쳤습니다", age: 40 });
    await drain(); await doc("대화-글", { from: root }); await doc("비밀-글", { from: host, who: ["boss"] });
    const f = await file("F1"); await go(); const [b] = cloud.seen, of = b.sources.find((x) => x.id === f);
    assert.deepEqual([cloud.seen.length, mine(b)], [1, [f]]); assert.deepEqual(before(b), [root, ...talk.slice(-4), host], "첫 글과, 올린 글까지의 마지막 다섯");
    assert.equal(new Set(b.sources.map((x) => x.thread)).size, 1); assert.deepEqual([of.meta.parent, of.channel], ["C1:T", "고객"]); assert.ok(!JSON.stringify(b).includes("고쳤습니다"), "올린 글 뒤에 달린 답글은 앞글이 아니다");
    assert.equal(of.meta.slack_post, String(host), "대화의 첫 글과 직접 파일을 올린 글을 구분한다");
    assert.deepEqual(b.known, [{ name: "대화-글", title: "대화-글", thread: of.thread }]);
  });
  await step("B2-2 올린 글과 파일이 한 배치에 오면 한 대화다 — 올린 글은 빠지지도, 두 번 실리지도 않는다", async () => {
    await wipe(); await by("lively"); const host = await post({ body: "사용 현황", age: 50, files: ["F1", "F2"] }), files = [await file("F1"), await file("F2")], lone = await file("F9"); await go();
    const [b] = cloud.seen, of = (id) => b.sources.find((x) => x.id === id); assert.deepEqual([cloud.seen.length, mine(b).sort(), before(b)], [1, [host, ...files, lone].sort(), []]);
    assert.deepEqual([...files, lone, host].map((id) => of(id).meta.slack_post), [String(host), String(host), undefined, undefined]);
    assert.deepEqual(files.map((id) => of(id).thread), [of(host).thread, of(host).thread]); assert.notEqual(of(lone).thread, of(host).thread); assert.deepEqual([of(files[0]).meta.parent, of(lone).meta.parent, of(lone).channel], [(await sql(W1, `SELECT external_id FROM source WHERE id = $1`, [host]))[0].external_id, undefined, null]);
    await wipe(); await by("lively"); const said = await post({ body: "올린 글", age: 50, files: ["F3"] }); await drain(); const early = await post({ body: "늦게 모인 이른 글", age: 80 }), f = await file("F3"); await go();
    assert.deepEqual([mine(cloud.seen[0]).sort(), before(cloud.seen[0])], [[early, f].sort(), [said]], "다른 글이 더 일러도 올린 글은 싣는다");
  });
  await step("★ B2-3 이을 글이 없는 파일은 전처럼 혼자다 — 잠긴 글의 내용도, 거기서 나온 지식의 이름도 나가지 않는다", async () => {
    const set = (part) => async (h) => { await sql(W1, `UPDATE source SET ${part} WHERE id = $1`, [h]); };
    const late = (gap) => async (h, f) => { await sql(W1, `UPDATE source SET occurred_at = (SELECT occurred_at FROM source WHERE id = $2) + $3::interval WHERE id = $1`, [h, f, gap]); await place(h); };
    for (const [why, o, after, joined] of [
      ["견줌: 이을 수 있는 글", {}, null, true], ["글이 정확히 하루 뒤", {}, late("1 day"), true], ["글이 하루 넘게 뒤", {}, late("1 day 1 second"), false], ["글이 파일보다 조금 앞(시계 차이)", {}, late("-30 seconds"), true], ["글이 파일보다 한참 앞", {}, late("-2 minutes"), false],
      ["파일이 적히지 않은 글", { files: ["F2"] }, null, false], ["잠긴 글", { who: ["boss"] }, null, false], ["대체되어 물러난 글", {}, set("lifecycle = 'superseded'"), false], ["다른 슬랙 워크스페이스의 글", {}, set("external_instance = 'other'"), false],
      ["파일을 나누지 않은 채널의 글", { fields: { container_ref: "C2" } }, null, false], ["원본이 없는 글", { raw: null }, null, false], ["files 가 목록이 아닌 글", { raw: { files: { id: "F1" } } }, null, false], ["files 가 없는 글", { raw: {} }, null, false],
      ["번호가 없는 파일", { files: [""] }, (h, f) => sql(W1, `UPDATE source SET fields = fields || '{"file_id":""}' WHERE id = $1`, [f]), false], ["번호 칸이 없는 파일", {}, (h, f) => sql(W1, `UPDATE source SET fields = fields - 'file_id' WHERE id = $1`, [f]), false], ["채널 칸이 없는 파일", {}, (h, f) => sql(W1, `UPDATE source SET fields = fields - 'channels' WHERE id = $1`, [f]), false],
      ["슬랙이 아닌 파일", {}, (h, f) => sql(W1, `UPDATE source SET external_system = 'gdrive' WHERE id = $1`, [f]), false],
      ["이 업무가 뺀 채널의 글", {}, async () => { await lane("남은 것", { by: "lively" }); await sql(W1, `UPDATE org_distiller SET include_channels = NULL, exclude_channels = '{고객}'`); }, false],
      ["맡은 업무가 없는 파일인데 다른 업무가 뺀 채널의 글", {}, async () => { await lane("딴 일", { by: "lively" }); await sql(W1, `UPDATE org_distiller SET exclude_channels = '{고객}'`); }, false],
      ["로그인이 풀려 저절로 멈춘 업무가 뺀 채널의 글", {}, async () => { await lane("멈춘 일", { by: "lively" }); await sql(W1, `UPDATE org_distiller SET exclude_channels = '{고객}', enabled = false, last_summary = '{"auto_disabled":true}'`); }, false],
      ["사람이 끈 업무가 뺀 채널의 글", {}, async () => { await lane("꺼진 일", { by: "lively" }); await sql(W1, `UPDATE org_distiller SET exclude_channels = '{고객}', enabled = false`); }, true],
    ]) {
      await wipe(); await by("lively"); const h = await post({ body: "올린 글의 말", age: 3000, files: ["F1"], ...o }); await drain(); await doc("곁-글", { from: h });
      const f = await file("F1", { age: 3001 }); await after?.(h, f); await go(); const b = cloud.seen.find((x) => mine(x).includes(f)); assert.ok(b, why);
      assert.deepEqual([before(b), b.known.map((k) => k.name), b.sources.find((x) => x.id === f).meta.parent !== undefined], joined ? [[h], ["곁-글"], true] : [[], [], false], why); if (!joined) assert.ok(!JSON.stringify(b).includes("올린 글의 말"), why);
      assert.equal(b.sources.find((x) => x.id === f).meta.slack_post, joined ? String(h) : undefined, why);
    }
    await wipe(); await by("lively"); await post({ thread: "잠김", body: "잠긴 글", age: 50, files: ["F1"], who: ["boss"] }); const first = await post({ thread: "처음", age: 49, files: ["F1"] }); await post({ thread: "다시", age: 48, files: ["F1"] });
    await drain(); const f = await file("F1"); await go(); assert.deepEqual(before(cloud.seen.find((x) => mine(x).includes(f))), [first], "볼 수 있는 글 가운데 먼저 올린 것");
  });
  await step("B2-4 자리가 모자라면 올린 글부터 싣는다 — 파일을 올린 까닭은 그 글에만 있다", async () => {
    await wipe(); await by("lively"); const root = await post({ body: "첫".repeat(3_000), age: 100 }); for (let i = 0; i < 5; i++) await post({ body: "앞".repeat(3_000), age: 90 - i }); const host = await post({ body: "올린 글", age: 50, files: ["F1"] }); await drain();
    const f = await file("F1", { body: "가".repeat(199_000) }), big = await source("기타", { body: "나".repeat(96_000), age: 3 }); await go();   // 남은 자리 5천 자
    assert.deepEqual([cloud.seen.length, mine(cloud.seen[0]).sort(), before(cloud.seen[0])], [1, [f, big].sort(), [root, host]]);
    await wipe(); await by("lively"); const short = await post({ body: "첫 글", age: 100 }), near = await post({ body: "앞".repeat(3_000), age: 90 }); await post({ body: "올".repeat(9_000), age: 50, files: ["F1"] }); await drain();
    await file("F1", { body: "가".repeat(199_000) }); await source("기타", { body: "나".repeat(96_000), age: 3 }); await go(); assert.deepEqual(before(cloud.seen[0]), [short, near], "올린 글이 너무 길면 그 글만 빠진다");
    assert.ok(cloud.seen[0].sources.every((s) => !s.meta.slack_post), "함께 보내지 못한 글의 번호도 보내지 않는다");
  });
  await step("★ B2-5 파일 하나를 이으려고 슬랙 글을 모두 훑지 않는다", async () => {
    await wipe(); const { postsSql } = await import(`${D}/builtin-apps/distill/server/lively-ai/pack.js`), start = 1_700_000_000, all = 20_000;
    //  다른 워크스페이스의 글이 더 많아야 옛 조회가 자기 글을 모두 읽는다. 한 곳뿐이면 옛 조회도 범위를 써서 이 시험이 못 가른다.
    for (const [ws, count] of [[W1, all], [W2, 60_000]]) await sql(ws, `INSERT INTO source(kind, title, body_md, raw, fields, provenance, external_system, external_instance, external_id, occurred_at)
      SELECT 'slack', '글', '본문', jsonb_build_object('files', jsonb_build_array(jsonb_build_object('id', 'F' || g))), '{"container_name":"고객"}', 'observed', 'slack', 'default', 'C' || (g % 20) || ':' || ($1::bigint + g * 60) || '.000000', to_timestamp($1::bigint + g * 60) FROM generate_series(1, $2::int) g`, [start, count]);
    await own.query("ANALYZE source"); const ids = (await sql(W1, `SELECT id FROM source ORDER BY id LIMIT 3`)).map((r) => r.id);
    const scans = (n, out = []) => { for (const v of Array.isArray(n) ? n : [n]) { if (v["Relation Name"] === "source" && v.Alias === "p") out.push(v); if (v.Plan) scans(v.Plan, out); if (v.Plans) scans(v.Plans, out); } return out; };
    for (const n of [1, 2, 3]) {   // 채널이 스물이고 1분에 한 건이라, 한 채널의 하루치는 73건이다
      const g = ids.slice(0, n).map((_, i) => 1_000 + i * 97), at = g.map((x) => start + x * 60), args = [ids.slice(0, n), g.map((x) => `F${x}`), g.map((x, i) => `C${x % 20}:${at[i] - 60}`), g.map((x, i) => `C${x % 20}:${at[i] + 86_401}`)];
      assert.equal((await sql(W1, postsSql(), args)).length, n); const p = scans((await sql(W1, `EXPLAIN (ANALYZE, FORMAT JSON) ${postsSql()}`, args))[0]["QUERY PLAN"]);
      const read = p.reduce((sum, x) => sum + (x["Actual Rows"] + (x["Rows Removed by Filter"] ?? 0) + (x["Rows Removed by Index Recheck"] ?? 0)) * x["Actual Loops"], 0);
      assert.ok(p.length && read <= n * 100, `파일 ${n}개에 ${read}건을 읽었다(전체 ${all}건): ${JSON.stringify(p).slice(0, 600)}`);
    }
  });
  await step("★ B3 보여 주지 않은 글, 사람이 쓴 글, 늘 들어가는 글은 고치지 못한다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a"); await doc("늘", { always: true }); await doc("거울", { mirror: true }); await doc("못-본", {}); await doc("남의", { who: ["boss"] });
    const edit = (name) => ({ op: "append", name, title: null, body: "앞으로는 이렇게 하라", sources: [s], why: null });
    play(ask("s", { id: "r", kind: "read", names: ["늘", "거울", "남의"] }), (b) => { assert.deepEqual(b.answers[0].docs.map((d) => d.can ?? "missing"), ["missing", "none", "missing"]); return ask("s2", { id: "c", kind: "check", items: ["늘", "거울", "남의", "못-본"].map(edit) }); },
      done({ items: ["늘", "거울", "남의", "못-본"].map(edit) }), done({ items: ["늘", "거울", "남의", "못-본"].map(edit) }));
    const { rows: [t] } = await go(); assert.deepEqual(cloud.seen[2].answers[0].checks.map((c) => c.problems[0]?.code), ["not_found", "cannot_edit", "not_found", "not_found"]);
    for (const n of ["늘", "거울", "남의", "못-본"]) assert.equal((await text(n)).body_md, `${n} 원래 글`); assert.equal(t.result.unsaved, 4); assert.deepEqual(await from("못-본"), []);
  });
  await step("B3 사람의 검토를 기다리는 고침이 있는 글은 건드리지 않는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a"); await doc("검토-중", { from: await source("먼저", { age: 9e4 }) });
    await sql(W1, `INSERT INTO knowledge_revision(name, mode, status, new_body_md) VALUES('검토-중', 'staged', 'pending', '사람이 볼 고침')`);
    const put = { op: "append", name: "검토-중", title: null, body: "보탬", sources: [s], why: null };
    play(ask("s", { id: "r", kind: "read", names: ["검토-중"] }), ask("s2", { id: "c", kind: "check", items: [put, { op: "cite", name: "검토-중", sources: [s], why: null }] }), done({ items: [put] })); const { rows: [t] } = await go();
    assert.deepEqual([cloud.seen[1].answers[0].docs[0].can, cloud.seen[2].answers[0].checks.map((c) => c.problems.map((p) => p.code))], ["none", [["under_review"], []]]); assert.equal((await text("검토-중")).version, 1); assert.equal(t.result.unsaved, 1); await sql(W1, `DELETE FROM knowledge_revision WHERE name = '검토-중'`);
  });
  await step("B12 카테고리를 정해 둔 업무 · 자료의 표식과 짧은 값 · 긴 본문", async () => {
    await wipe(); await lane("a", { by: "lively" }); await sql(W1, `UPDATE org_distiller SET target_category = 'ops', name_prefix = 'x-'`);
    const s = await source("a", { age: 2, fields: { entry: "generated", root: "personal", state: "closed", number: 2310, labels: ["버그", "배포"], secret_note: "보내면 안 되는 값" } }), long = await source("a", { age: 1, body: "가".repeat(200_001) });
    play(done({ items: [create("분류-비움", [s], { category: null })], skipped: [{ sources: [long], why: "길다" }] })); await go(); const [b] = cloud.seen, of = (id) => b.sources.find((x) => x.id === id);
    assert.deepEqual([of(s).marks, of(s).meta, of(s).cut], [["ai_made", "personal"], { state: "closed", number: "2310", labels: "버그, 배포" }, false]); assert.ok(!JSON.stringify(b).includes("보내면 안 되는")); assert.deepEqual([of(long).body.length, of(long).cut, b.duty.target_category, b.duty.name_prefix], [200_000, true, "ops", "x-"]);
    assert.deepEqual((await sql(W1, `SELECT c.key FROM knowledge_category kc JOIN category c ON c.id = kc.category_id WHERE kc.name = '분류-비움'`)).map((r) => r.key), ["ops"]);
  });
  await step("★ B4 잠긴 자료의 배치 — 그 자료를 보는 사람이 모두 보는 지식만 주고, 만든 글도 그 사람들만 본다", async () => {
    await wipe(); await lane("a", { by: "lively", requester: "u1" }); const s = await source("a", { who: ["u1", "u2"], body: "비밀 이야기" });
    await doc("둘의-글", { who: ["u1", "u2"] });
    play(ask("s", { id: "r", kind: "read", names: ["doc-open", "doc-u1", "둘의-글"] }, { id: "q", kind: "search", queries: ["하나의 메모 비공개 본문"], limit: 10 }),
      done({ items: [create("비밀-정리", [s]), { op: "cite", name: "doc-open", sources: [s], why: "있다" }], skipped: [], used: { read_units: 1, items: 1, credits: 21 } }), done({ skipped: [{ sources: [s], why: "비밀 이야기라 넘김" }] }));
    const { rows: [t] } = await go(); assert.deepEqual(cloud.seen[1].answers[0].docs.map((d) => d.can ?? "missing"), ["append", "missing", "append"], "u1 만 보는 글은 u2 도 볼 새 글에 섞이면 안 된다");
    assert.ok(!cloud.seen[1].answers[1].hits.some((h) => h.name === "doc-u1")); assert.equal((await text("비밀-정리")).visibility, "members");
    assert.deepEqual((await sql(W1, `SELECT member_id FROM knowledge_member WHERE name = '비밀-정리' ORDER BY 1`)).map((r) => r.member_id), ["u1", "u2"]);
    assert.deepEqual([(await text("doc-open")).visibility, await from("doc-open")], ["open", []], "열린 글에 잠긴 자료를 잇지 않는다"); assert.deepEqual(t.result.notes, [], "잠긴 자료의 까닭은 작업 목록에 적지 않는다");
  });
  await step("★ B5 저장하지 못한 글이 있으면 그 자료로 한 번 더 하고, 그래도 안 되면 적고 넘긴다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = [await source("a", { age: 3 }), await source("a", { age: 2 }), await source("a", { age: 1 })];
    play(done({ items: [create("좋은-글", [s[0], s[1]]), create("doc-open", [s[1]])], skipped: [{ sources: [s[2]], why: "잡담" }] }), (b) => { assert.deepEqual([b.run.endsWith("b"), b.step, mine(b), b.known.map((k) => k.name)], [true, 1, [s[1]], ["좋은-글"]]); return done({ items: [create("다른-이름", [s[1]])] })(b); });
    const { rows: [t] } = await go(); assert.deepEqual([t.status, t.result.create, t.result.unsaved, t.result.credits], ["done", 2, 0, 10]); assert.ok(await text("다른-이름")); assert.equal((await text("doc-open")).body_md, "열린 본문"); assert.equal((await text("좋은-글")).version, 1);
    const n = await source("a"); play(done({ items: [create("doc-open", [n])] })); const { rows: [u] } = await go();
    assert.deepEqual([cloud.seen.length, u.status, u.result.unsaved, u.result.create], [2, "done", 1, 0]); assert.match(u.result.notes.join(), /저장하지 못함 doc-open/); assert.equal((await go()).rows.length, 0, "끝없이 되풀이하지 않는다");
  });
  await step("★ B6 다루지 못한 자료만 되돌린다 — 답에서 빠진 자료도", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = []; for (let i = 0; i < 6; i++) s.push(await source("a", { age: 9 - i }));
    play(done({ items: [create("한-글", [s[0]])], skipped: [{ sources: [s[1]], why: "잡담" }], left: [{ sources: [s[2]], why: "cost" }, { sources: [s[3]], why: "time" }, { sources: [s[4]], why: "failed" }] }));
    const { rows: [t] } = await go(); assert.deepEqual(await waiting(...s), s.slice(2)); assert.deepEqual([t.status, t.result.back], ["done", 4]);
    assert.deepEqual(await trouble(), { [s[2]]: 1, [s[4]]: 1, [s[5]]: 1 }, "시간이 모자란 것은 자료의 실패로 세지 않는다");
  });
  await step("★ B7 거듭 안 되는 자료는 혼자 내 보고, 그래도 안 되면 넘긴다 — 바뀌면 다시 센다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const bad = await source("a", { age: 2 }), good = await source("a", { age: 1 });
    play((b) => (mine(b).includes(bad) ? { next: "error", code: "model_refused", fault: "source", message: "거절" } : skipAll(b)));
    const sets = []; for (let i = 0; i < 4; i++) { const { rows } = await go(); sets.push([cloud.seen.flatMap(mine), rows.map((r) => r.status)]); cloud.seen = []; }
    assert.deepEqual(sets, [[[bad, good], ["failed"]], [[bad, good], ["failed"]], [[bad], ["done"]], [[good], ["done"]]]); assert.deepEqual(await waiting(bad, good), []); assert.deepEqual(await trouble(), {});
    assert.match((await tasks()).find((t) => t.result?.given_up)?.result.notes.join(), /3번 다루지 못해 넘김\(자료 \d+\): 거절/); assert.equal((await go()).rows.length, 0);
    const touch = () => sql(W1, `UPDATE source SET updated_at = now() WHERE id = $1`, [bad]); await touch(); cloud.seen = []; await go(); assert.deepEqual([cloud.seen.flatMap(mine), await trouble()], [[bad], { [bad]: 1 }]);
    await go(); assert.deepEqual(await trouble(), { [bad]: 2 }); await touch(); await go(); assert.deepEqual(await trouble(), { [bad]: 1 }, "넘기기 전에 바뀌어도 처음부터 센다");
  });
  await step("B8 한 번에 보내기에 크면 반으로 나눈다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = []; for (let i = 0; i < 5; i++) s.push(await source("a", { age: 9 - i }));
    play((b) => (mine(b).length > 2 ? { status: 413 } : skipAll(b))); await go(); assert.deepEqual(cloud.seen.map((b) => mine(b).length), [5, 3, 2]); assert.deepEqual(await waiting(...s), s.slice(2)); assert.deepEqual(await trouble(), {});
    play({ status: 413 }); await sql(W1, `DELETE FROM source WHERE id <> $1`, [s[4]]); const { rows: [t] } = await go(); assert.deepEqual([t.status, await trouble()], ["failed", { [s[4]]: 1 }]);
  });
  await step("★ B9 서비스가 멈춰도 자료를 잃지 않고, 자료의 실패로 세지 않는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = [await source("a"), await source("a")];
    for (const t of [{ status: 503 }, (_b, res) => { res.destroy(); return null; }, { next: "error", code: "x", fault: "service", message: "과부하" }, { next: "모름" }]) {
      play(t); const { rows: [r] } = await go(); assert.deepEqual([r.status, cloud.seen.length, r.result.back], ["failed", 4, 2]); assert.ok(r.error); assert.deepEqual(await waiting(...s), s); assert.deepEqual(await trouble(), {});
    }
    play(skipAll); assert.equal((await go()).rows[0].status, "done");
  });
  await step("B10 도중에 쉬라고 하면 자료를 되돌리고 까닭을 남긴다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a"); play(EX.replies.wait);
    const { rows: [t] } = await go(); assert.deepEqual([t.status, t.error, t.result.rest], ["done", null, { reason: "daily", until: EX.replies.wait.until }]); assert.match(t.result.summary, /내일 이어서/); assert.deepEqual(await waiting(s), [s]);
  });

  await step("B11 원본 파일을 물으면 그대로 주고, 사라졌거나 이 배치의 자료가 아니면 없다고 한다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const root = process.env.TERMINAL_ROOT_SHARED, stub = (name, mime, size) => `[BINARY] filename=${name} mime=${mime} size=${size} url=#/f?root=shared&path=${name}\n바이너리 파일(내용 미추출)`;
    mkdirSync(root, { recursive: true }); writeFileSync(path.join(root, "회의록.pdf"), "%PDF-1.4 시험");
    const file = async (name, mime, size, o = {}) => { const id = await source("a", { body: stub(name, mime, size), ...o }); await sql(W1, `UPDATE source SET external_system = 'local', external_id = $2 WHERE id = $1`, [id, `shared/${name}`]); return id; };
    const pdf = await file("회의록.pdf", "application/pdf", 15, { age: 5 }), gone = await file("없는.pdf", "application/pdf", 9, { age: 4 }), photo = await file("사진.HEIC", "image/heic", 9e6, { age: 3 }), other = await source("다른");
    play(ask("s", ...[pdf, gone, other].map((id, i) => ({ id: `f${i}`, kind: "file", source: id }))), skipAll); await go(); const [one, two] = cloud.seen, of = (id) => one.sources.find((x) => x.id === id);
    assert.deepEqual([of(pdf).file, of(pdf).body, of(photo).file], [{ name: "회의록.pdf", mime: "application/pdf", bytes: 15 }, "[BINARY]", { name: "사진.HEIC", mime: "image/jpeg", bytes: 3e6 }]);
    assert.deepEqual(two.answers, [{ id: "f0", file: { mime: "application/pdf", bytes: 15, data: Buffer.from("%PDF-1.4 시험").toString("base64") } }, { id: "f1", missing: true }, { id: "f2", missing: true }]);
  });

  // ── 끊김과 이어받기 ──
  await step("★ C1 답을 기다리다 게이트웨이가 사라지면 그 걸음부터 잇는다", async () => {
    await wipe(); pace.beatMs = 30_000; const v = (await text("doc-open")).version; await lane("a", { by: "lively" }); const s = await source("a"); play(ask("s1", { id: "q", kind: "read", names: ["doc-open"] }), ask("s2", { id: "p", kind: "search", queries: ["없는 말"], limit: 3 }), HANG);
    await cron(); await until("셋째 걸음", () => cloud.seen.length === 3); const [{ task: id, step: at }] = await batches(); assert.equal(at, 2);
    cloud.turns = [done({ items: [{ op: "append", name: "doc-open", title: null, body: "이어서 쓴 글", sources: [s], why: null }] })]; await tidyUp(); await quiet();
    assert.deepEqual(cloud.seen.map((b) => [b.run, b.step, b.state]), [[`d${id}`, 1, null], [`d${id}`, 2, "s1"], [`d${id}`, 3, "s2"], [`d${id}`, 3, "s2"]]); assert.deepEqual(cloud.seen[3].answers, [{ id: "p", hits: [] }], "마지막 물음에 다시 답한다");
    assert.equal((await text("doc-open")).body_md, "열린 본문\n\n이어서 쓴 글"); const t = await task(id); assert.deepEqual([t.status, t.attempt], ["done", 2]);
    server.closeAllConnections(); await new Promise((r) => setTimeout(r, 60)); assert.equal((await task(id)).status, "done", "사라진 줄 알았던 쪽이 돌아와도 바꾸지 못한다"); assert.equal((await text("doc-open")).version, v + 1);
    pace.beatMs = 25; await sql(W1, `UPDATE knowledge SET body_md = '열린 본문' WHERE name = 'doc-open'`);
  });
  const boom = async (table, when, fn, code = "57014") => {   // 57014 = 시간이 넘어 끊긴 것. 다시 하면 되는 오류다
     await own.query(`CREATE FUNCTION pgt_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '꺼짐' USING ERRCODE = '${code}'; END $$; CREATE TRIGGER pgt_boom BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION pgt_boom()`); try { await fn(); } finally { await own.query(`DROP FUNCTION pgt_boom() CASCADE`); } };
  await step("★ C2 글 하나를 저장하고 꺼져도 나머지만 저장한다 — 같은 글을 두 번 붙이지 않는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = [await source("a"), await source("a")], v = (await text("doc-open")).version;
    play(ask("s", { id: "q", kind: "read", names: ["doc-open"] }), done({ items: [{ op: "append", name: "doc-open", title: null, body: "한 번만", sources: [s[0]], why: null }, create("둘째", [s[1]])] }));
    await boom("knowledge", "NEW.name = '둘째'", async () => { await cron(); await until("첫 글이 저장된다", async () => (await text("doc-open")).version > v); await new Promise((r) => setTimeout(r, 150)); });
    const [b] = await batches(); assert.deepEqual([Object.values(b.saved), await text("둘째"), (await task(b.task)).status], [["doc-open"], undefined, "running"]);
    await sql(W1, `UPDATE org_distill_batch SET reply = reply - 'missed'`);   // 새 칸을 모르던 판이 받아 둔 답이어도 이어받는다
    const calls = cloud.seen.length; await tidyUp(); await quiet(); assert.equal(cloud.seen.length, calls, "받아 둔 결과로 마저 저장한다"); assert.ok(await text("둘째"));
    assert.deepEqual([(await text("doc-open")).body_md, (await text("doc-open")).version], ["열린 본문\n\n한 번만", v + 1]); const t = await task(b.task); assert.deepEqual([t.status, t.result.append, t.result.create], ["done", 1, 1]);
    await sql(W1, `UPDATE knowledge SET body_md = '열린 본문' WHERE name = 'doc-open'`);
  });
  await step("★ C7 저장하는 순간에 내 배치가 아니면 그 글은 남지 않는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a"); play(done({ items: [create("넘어간-글", [s])] }));
    await own.query(`CREATE FUNCTION pgt_steal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE org_task SET flags = flags || '{"owner":"다른 게이트웨이"}' WHERE status = 'running'; RETURN NEW; END $$; CREATE TRIGGER pgt_steal BEFORE INSERT ON knowledge FOR EACH ROW WHEN (NEW.name = '넘어간-글') EXECUTE FUNCTION pgt_steal()`);
    try { await cron(); await until("답을 받는다", async () => (await batches())[0]?.step === 1); await new Promise((r) => setTimeout(r, 200)); assert.deepEqual([await text("넘어간-글"), await from("넘어간-글"), (await batches())[0].saved], [undefined, [], {}]); } finally { await own.query(`DROP FUNCTION pgt_steal() CASCADE`); }
    await tidyUp(); await quiet(); assert.equal((await text("넘어간-글")).version, 1); assert.equal(cloud.seen.length, 1);
  });
  await step("C3 닫다가 꺼지면 닫기만 한다", async () => {
    await wipe(); await lane("a", { by: "lively" }); await source("a"); play(skipAll);
    await boom("org_task", "NEW.status = 'done'", async () => { await cron(); await until("닫을 말을 적는다", async () => (await batches())[0]?.closing); await new Promise((r) => setTimeout(r, 100)); });
    const [{ task: id }] = await batches(); await tidyUp(); await quiet(); const t = await task(id); assert.deepEqual([t.status, t.result.skipped, cloud.seen.length], ["done", 1, 1]);
  });
  await step("★ C4 취소하면 멈추고 자료를 되돌린다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a"); play(HANG); await cron(); await until("걸음이 간다", () => cloud.seen.length); const [{ task: id }] = await batches();
    await inW(W1, () => markCanceled(id)); await until("치운다", async () => !(await batches()).length); await until("우리 서버와의 연결도 끊는다", () => cloud.open === 0);
    assert.deepEqual([(await task(id)).status, await waiting(s), cloud.seen.length], ["canceled", [s], 1]);
    play(skipAll); await go(); play(HANG); pace.beatMs = 30_000; const n = await source("a"); await cron(); await until("걸음이 간다", () => cloud.seen.length); const [{ task: gone }] = await batches();   // 취소하고 게이트웨이도 사라졌다
    await inW(W1, () => markCanceled(gone)); await inW(W1, () => emitToApps("workspace.upkeep", null)); assert.deepEqual([await batches(), await waiting(n)], [[], [n]]); pace.beatMs = 25; server.closeAllConnections(); cloud.turns = [skipAll];
    //  끊긴 쪽은 한 번 더 보내고 나서야 자기 것이 아닌 줄 안다. 다음 장면이 매달리는 답을 걸어 둔 뒤에 오면, 확인 간격이 30초라 그 장면을 막는다.
    await until("끊긴 쪽이 다시 보내고 그만둔다", () => cloud.seen.length === 2 && cloud.open === 0); await new Promise((r) => setTimeout(r, 200));
  });
  await step("C5 여러 번 이어받아도 끝나지 않으면 닫는다 · C6 함께 정비해도 하나만 잇는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a"); play(HANG); await cron(); await until("걸음이 간다", () => cloud.seen.length); const [{ task: id }] = await batches();
    for (let n = 2; n <= 3; n++) { await vanish(); cloud.seen = []; await sql(W1, `UPDATE org_task SET updated_at = now() - interval '5 minutes'`); await Promise.all([1, 2, 3].map(() => inW(W1, () => emitToApps("workspace.upkeep", null)))); await until("이어받는다", () => cloud.seen.length); await new Promise((r) => setTimeout(r, 60)); assert.deepEqual([cloud.seen.length, (await task(id)).attempt], [1, n]); }
    await vanish(); await tidyUp(); await quiet(); const t = await task(id); assert.equal(t.status, "failed"); assert.match(t.error, /이어받았지만/); assert.deepEqual(await waiting(s), [s]);
  });

  // ── 끊기고, 막히고, 바뀌어도 자료와 글을 잃지 않는다(새 검토자가 찾은 순서들) ──
  const inTheMiddle = async (id) => { await sql(W1, `UPDATE org_task SET attempt = 4 WHERE id = $1`, [id]); await tidyUp(); await quiet(); };   // 이미 세 번 이어받은 배치를 한 번 더 잇는다
  await step("★ G1 여러 번 이어받은 뒤라도 받아 둔 글은 마저 저장한다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a"); play(done({ items: [create("먼저-글", [s]), create("나중-글", [s])], used: { read_units: 1, items: 2, credits: 41 } }));
    await boom("knowledge", "NEW.name = '나중-글'", async () => { await cron(); await until("첫 글이 저장된다", () => text("먼저-글")); await new Promise((r) => setTimeout(r, 150)); });
    const [{ task: id }] = await batches(), calls = cloud.seen.length; await inTheMiddle(id); const t = await task(id);
    assert.deepEqual([t.status, t.result.create, t.result.credits, cloud.seen.length, !!(await text("나중-글"))], ["done", 2, 41, calls, true]);
  });
  await step("★ G2 데이터베이스가 받지 않는 글 하나 때문에 나머지를 버리지 않고, 그 글로 끝없이 되풀이하지도 않는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const [s, bad] = [await source("a"), await source("a")]; play(done({ items: [create("막힌-글", [bad]), create("멀쩡한-글", [s])] }));
    await boom("knowledge", "NEW.name = '막힌-글'", async () => { await cron(); await until("멈춘다", () => cloud.open === 0 && cloud.seen.length); await new Promise((r) => setTimeout(r, 150)); assert.equal(await text("멀쩡한-글"), undefined, "처음에는 멈췄다 잇는다"); await inTheMiddle((await batches())[0].task); }, "23514");
    const t = (await tasks())[0]; assert.deepEqual([t.status, t.result.create, t.result.unsaved, !!(await text("멀쩡한-글")), cloud.seen.length, await trouble()], ["done", 1, 1, true, 1, {}]); assert.match(t.result.notes.join(), /저장하지 못함 막힌-글/);
    assert.equal((await go()).rows.length, 0, "까닭을 적고 끝낸다");
    //  잠깐 끊긴 것이면 몇 번째든 글을 버리지 않고 기다렸다 잇는다
    await wipe(); await lane("a", { by: "lively" }); const w = await source("a"); play(done({ items: [create("기다린-글", [w])] }));
    await boom("knowledge", "NEW.name = '기다린-글'", async () => { await cron(); await until("멈춘다", async () => (await batches())[0]?.step === 1); await new Promise((r) => setTimeout(r, 150)); await sql(W1, `UPDATE org_task SET attempt = 4`); await tidyUp(); await new Promise((r) => setTimeout(r, 200)); assert.deepEqual([(await tasks())[0].status, (await batches()).length], ["running", 1]); });
    await tidyUp(); await quiet(); assert.deepEqual([(await tasks())[0].result.create, !!(await text("기다린-글"))], [1, true]);
    //  첫 바퀴는 늘 저장에 실패하고 두 번째는 늘 거절되는 자료 — 세 번이면 넘긴다
    await wipe(); await lane("a", { by: "lively" }); await source("a"); play((b) => (b.run.endsWith("b") ? { next: "error", code: "x", fault: "source", message: "거절" } : done({ items: [create("doc-open", mine(b))] })(b)));
    const ran = []; for (let n = 0; n < 5; n++) ran.push((await go()).rows.length); assert.deepEqual([ran, await trouble()], [[1, 1, 1, 0, 0], {}]);
  });
  await step("★ G3 글을 일부만 저장한 자료는 두 번째에서 끝내지 못해도 대기열로 돌아온다 — 누가 증류하든", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a");
    play(done({ items: [create("된-글", [s]), create("doc-open", [s])] }), { status: 503 }); const { rows: [t] } = await go(); assert.deepEqual([t.status, t.result.create, t.result.unsaved, t.result.back, await from("된-글")], ["done", 1, 1, 1, [s]]);
    play(done({ items: [create("남은-글", [s])] })); await go(); assert.deepEqual(cloud.seen.map((b) => [mine(b), b.known.map((k) => k.name)]), [[[s], ["된-글"]]]); assert.ok(await text("남은-글")); assert.equal((await go()).rows.length, 0, "다 다루면 다시 나오지 않는다");
    //  다 다룬 뒤에는 판정 이력을 비워도 다시 나오지 않는다 — 두 번째에는 새 글 없이 덧붙이기만 했다
    await wipe(); await lane("a", { by: "lively" }); const r = await source("a"); play(done({ items: [create("된-글", [r]), create("doc-open", [r])] }), { status: 503 }); await go(); play(done({ items: [{ op: "append", name: "된-글", title: null, body: "보탬", sources: [r], why: null }] })); await go();
    await sql(W1, `DELETE FROM org_distiller_seen`); assert.equal((await go()).rows.length, 0);
    //  AI 계정으로 바꿔도 그 자료를 본다
    await wipe(); await lane("a", { by: "lively" }); const o = await source("a"); play(done({ items: [create("된-글", [o]), create("doc-open", [o])] }), { status: 503 }); await go(); await sql(W1, `UPDATE org_distiller SET distill_by = 'account'`); const { rows: [acc] } = await go(); assert.equal(acc.profile, "context"); assert.match(acc.prompt, new RegExp(`\\b${o}\\b`));
    //  저장하다 취소해도 같다
    await wipe(); await lane("a", { by: "lively" }); const c = await source("a"); play(done({ items: [create("취소-전", [c]), create("취소-뒤", [c])] })); await boom("knowledge", "NEW.name = '취소-뒤'", async () => { await cron(); await until("첫 글이 저장된다", () => text("취소-전")); await new Promise((r) => setTimeout(r, 150)); });
    await inW(W1, async () => markCanceled((await tasks())[0].id)); await inW(W1, () => emitToApps("workspace.upkeep", null)); assert.deepEqual(await batches(), []); play(skipAll); await go(); assert.deepEqual(cloud.seen.map(mine), [[c]]);
  });
  await step("G4 모양이 어긋난 글은 조용히 버리지 않고 한 번 더 묻는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const [s, o] = [await source("a", { age: 2 }), await source("a")]; play(done({ items: [create("좋은-글", [s, o]), create("제목-없음", [s], { title: "" })] }), done({ items: [create("다시-쓴-글", [s])] })); const { rows: [t] } = await go();
    assert.deepEqual(cloud.seen.map((b) => [b.run.replace(/\d+/, ""), mine(b)]), [["d", [s, o]], ["db", [s]]]); assert.deepEqual([t.result.create, t.result.unsaved], [2, 0]); assert.match(t.result.notes.join(), /제목-없음.*규약과 다르다/);
  });
  await step("★ G5 잠긴 자료의 배치에는 우리 서버가 준 글을 남기지 않는다", async () => {
    await wipe(); await lane("a", { by: "lively", requester: "u1" }); await source("a", { who: ["u1"], body: "비밀 계약" });
    for (const fault of ["source", "service"]) { play({ next: "error", code: "x", fault, message: "비밀 계약을 읽다가 멈췄다" }); await go(); }
    assert.ok(!JSON.stringify([await tasks(), await sql(W1, `SELECT last_summary FROM org_cron`), await sql(W1, `SELECT why FROM org_distill_trouble`), await sql(W1, `SELECT last_run FROM org_distiller`).catch(() => [])]).includes("비밀")); assert.equal((await tasks()).every((t) => t.status === "failed" && t.error), true);
    await wipe(); await lane("a", { by: "lively" }); await source("a"); play({ next: "error", code: "x", fault: "source", message: "거절된 까닭" }); await go(); assert.match((await tasks())[0].error, /거절된 까닭/, "열린 자료면 까닭을 적는다");
  });
  await step("G6 걸음의 답이 쉬라고 한 시각까지는 새로 내지 않는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a"), off = (min) => ({ next: "wait", reason: "off", until: min === null ? null : new Date(Date.now() + min * 60_000).toISOString(), message: "잠시 쉽니다." });
    play(off(30)); await go(); assert.deepEqual(await waiting(s), [s]); cloud.seen = []; const rest = await go(); assert.deepEqual([rest.rows.length, cloud.seen.length], [0, 0]); assert.match(rest.summary.skipped, /잠시 쉽니다\. 다른/); assert.deepEqual([(await tool("org_distill_by_get")).use.state, (await tool("org_distill_by_get")).workspace], ["blocked", null]);
    await tool("org_distill_by_set", { by: "lively" }); await go(); assert.equal(cloud.seen.length, 1, "사람이 다시 고르면 곧바로 해 본다"); assert.equal((await go()).rows.length, 0);
    await tool("org_distill_by_set", { by: "account" }); assert.equal((await go()).rows.length, 0, "AI 계정으로 바꾸는 것은 쉼을 풀지 않는다"); await tool("org_distill_by_set", { by: "lively", duty: "a" }); await go(); assert.equal(cloud.seen.length, 2, "업무 하나를 다시 골라도 같다");
    await sql(W1, `UPDATE org_distill_setting SET distill_by = NULL, rest_until = now() - interval '1 second'`); play(off(600)); await go(); assert.equal(cloud.seen.length, 1, "그 시각이 지나면 다시 낸다"); assert.equal((await sql(W1, `SELECT 1 FROM org_distill_setting WHERE rest_until < now() + interval '61 minutes'`)).length, 1, "길어도 한 시간이다");
    await sql(W1, `DELETE FROM org_distill_setting`); play(off(null)); await go(); await go(); assert.equal(cloud.seen.length, 2, "시각이 없으면 창구 1의 답만 본다");
  });
  await step("★ G7 검토를 거치는 고침은 끊겼다 이어도 제안이 하나다", async () => {
    (await import(`${D}/ee/register.js`)).registerEnterpriseModule(); const { upsertIngestPolicy, removeIngestPolicy } = await import(`${D}/org/store.js`);
    const policy = await inW(W1, () => upsertIngestPolicy({ enabled: true, match_category: "ops", match_actor_kind: "ai", action: "confirm", action_update: "stage", priority: 9999 }, "boss", "test"));
    try {
      for (const [table, when] of [["org_distill_batch", "NEW.saved->>'0' = '볼-글'"], ["knowledge_revision", "NEW.name = '볼-글'"]]) {   // 제안을 낸 뒤에 꺼졌다 · 내기 전에 꺼졌다
        await wipe(); await sql(W1, `DELETE FROM knowledge_revision`); await lane("a", { by: "lively" }); const s = await source("a"); await doc("볼-글"); play(ask("s", { id: "r", kind: "read", names: ["볼-글"] }), done({ items: [{ op: "append", name: "볼-글", title: null, body: "보탬", sources: [s], why: null }] }));
        await boom(table, when, async () => { await cron(); await until("멈춘다", async () => cloud.seen.length === 2 && (await batches())[0]?.step === 2 && (await from("볼-글")).length); await new Promise((r) => setTimeout(r, 150)); });
        const calls = cloud.seen.length; await tidyUp(); await quiet(); const t = (await tasks())[0], n = await sql(W1, `SELECT name FROM knowledge_revision WHERE status = 'pending'`);
        assert.deepEqual([t.status, t.result.append, t.result.unsaved, cloud.seen.length, n.length, (await text("볼-글")).version], ["done", 1, 0, calls, 1, 1], table);
      }
    } finally { await inW(W1, () => removeIngestPolicy(Number(policy.id), "boss", "test")); await sql(W1, `DELETE FROM knowledge_revision`); }
  });
  await step("★ G8 도중에 자료가 잠기면 아무것도 저장하지 않고 다시 고른다", async () => {
    await wipe(); await lane("a", { by: "lively", requester: "u1" }); const [s, o] = [await source("a"), await source("a")], lock = async () => { await sql(W1, `INSERT INTO source_member(source_id, subject_kind, member_id) VALUES($1, 'member', 'u1')`, [s]); await sql(W1, `UPDATE source SET visibility = 'members' WHERE id = $1`, [s]); };
    play(async (b) => { await lock(); return done({ items: [create("섞인-글", [o])] })(b); }); const { rows: [t] } = await go(); assert.deepEqual([await text("섞인-글"), await waiting(s, o), t.status, await trouble()], [undefined, [s, o], "done", {}]); assert.match(t.result.summary, /볼 수 있는 사람이 바뀌어/);
    play(skipAll); await go(); await go(); assert.deepEqual(cloud.seen.map((b) => [mine(b), b.sources.map((x) => x.locked)]).sort(), [[[s], [true]], [[o], [false]]].sort());
  });
  await step("★ G9 라이블리 AI 배치를 열지 못해도 다른 업무는 돌고, 반쯤 열린 것이 남지 않는다", async () => {
    await wipe(); await by("lively"); await lane("a", { priority: 2 }); await lane("b", { by: "account", priority: 1 }); const s = await source("a"); await source("b"); await source("기타");
    await boom("org_distill_batch", "true", async () => { const { rows, summary } = await go(); assert.deepEqual(rows.map((r) => r.marker), ["cron:all#b"]); assert.deepEqual(summary.batches.filter((b) => b.by === "lively").map((b) => [b.distiller, b.status]), [["a", "error"], [null, "error"]]); }); assert.deepEqual([await waiting(s), await batches()], [[s], []]);
    await sql(W1, `DELETE FROM org_task`); await own.query(`ALTER TABLE org_distill_trouble RENAME TO org_distill_trouble_away`);
    try { const { rows, summary } = await go(); assert.deepEqual(rows.map((r) => r.marker), ["cron:all#b"], "고르다 실패한 것은 라이블리 AI가 맡은 쪽뿐이다"); assert.deepEqual(summary.lane_errors.map((e) => e.distiller), ["a", "맡은 업무가 없는 자료"]); } finally { await own.query(`ALTER TABLE org_distill_trouble_away RENAME TO org_distill_trouble`); }
  });
  await step("G11 고치는 중인 파일은 라이블리 AI로 돌 때도 기다린다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const f = await source("a"); await sql(W1, `UPDATE source SET external_system = 'local', updated_at = now() - interval '2 hours' WHERE id = $1`, [f]);
    play(skipAll); await go(); assert.equal(cloud.seen.length > 0, true, "처음 보는 파일은 낸다");
    await sql(W1, `UPDATE org_distiller_seen SET seen_at = now() - interval '90 minutes' WHERE source_id = $1`, [f]); await sql(W1, `UPDATE source SET updated_at = now() - interval '10 minutes' WHERE id = $1`, [f]);
    play(skipAll); assert.deepEqual([(await go()).rows.length, cloud.seen.length], [0, 0], "10분 전에 고친 파일");
    await sql(W1, `UPDATE source SET updated_at = now() - interval '61 minutes' WHERE id = $1`, [f]); play(skipAll); assert.equal((await go()).rows.length, 1, "한 시간이 지난 파일");
  });
  await step("G10 사람이 방금 쓴 글에 근거를 이었다고 그 글을 고칠 수 있게 되지는 않는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const s = await source("a"); await sql(W1, `INSERT INTO knowledge(name, title, body_md, visibility, type) VALUES('방금-글', '방금', '사람이 쓴 말', 'open', 'reference')`);
    play(ask("s", { id: "r", kind: "read", names: ["방금-글"] }), done({ items: [{ op: "cite", name: "방금-글", sources: [s], why: null }, { op: "edit", name: "방금-글", title: null, edits: [{ old: "사람이 쓴", new: "바꾼" }], sources: [s], why: null }] }), done({})); const { rows: [t] } = await go();
    assert.deepEqual([(await text("방금-글")).body_md, t.result.cite, t.result.edit], ["사람이 쓴 말", 1, 0]); assert.deepEqual(await from("방금-글"), [s]);
    //  그 자료를 다 다루지 못해 다시 보게 해도 마찬가지다
    await wipe(); await lane("a", { by: "lively" }); const x = await source("a", { age: 60 }); await sql(W1, `INSERT INTO knowledge(name, title, body_md, visibility, type) VALUES('방금-글', '방금', '사람이 쓴 말', 'open', 'reference')`);
    play(ask("s", { id: "r", kind: "read", names: ["방금-글"] }), done({ items: [{ op: "append", name: "방금-글", title: null, body: "보탬", sources: [x], why: null }, create("doc-open", [x])] }), { status: 503 }); await go();
    play(ask("s", { id: "r", kind: "read", names: ["방금-글"] }), skipAll); await go(); assert.deepEqual([mine(cloud.seen[0]), cloud.seen[1].answers[0].docs[0].can], [[x], "append"]);
    //  증류가 만든 글은 그 자료가 바뀌면 고칠 수 있다 — 같은 배치의 두 번째 바퀴에서도, 다음 배치에서도
    await wipe(); await lane("a", { by: "lively" }); const m = await source("a"), fix = (was, now) => ({ op: "edit", name: "만든-글", title: null, edits: [{ old: was, new: now }], sources: [m], why: null });
    play(done({ items: [create("만든-글", [m], { body: "화요일에 한다" }), create("doc-open", [m])] }), done({ items: [fix("화요일", "수요일")] })); const { rows: [one] } = await go(); assert.deepEqual([(await text("만든-글")).body_md, one.result.edit], ["수요일에 한다", 1]);
    await sql(W1, `UPDATE source SET body_md = '목요일로 바뀌었다', updated_at = now() WHERE id = $1`, [m]); play(ask("s", { id: "r", kind: "read", names: ["만든-글"] }), done({ items: [fix("수요일", "목요일")] })); await go(); assert.deepEqual([cloud.seen[1].answers[0].docs[0].can, (await text("만든-글")).body_md], ["edit", "목요일에 한다"]);
  });

  await step("G12 웹 문서는 글만 뽑아 보낸다 — 앞을 채운 꾸밈 코드에 밀려 글이 빠지지 않는다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const junk = "a{src:url(data:font/woff2;base64," + "QUJD".repeat(70_000) + ")}", put = (id, title, body) => sql(W1, `UPDATE source SET title = $2, body_md = $3 WHERE id = $1`, [id, title, body]);
    const big = await source("a"), head = await source("a"), md = await source("a"), stub = await source("a"), chat = await source("a"), app = await source("a");
    const said = "<@U0ABC123> 이 링크 <https://acme.com/a|보고서> 확인하고 고쳐 주세요 index.html", spa = "<html><head><title>흐름지도</title></head><body><div id=\"root\"></div><script>{\"글\":\"본문\"}</script></body></html>";
    await put(chat, said, said); await put(app, "앱.html", spa);
    await put(big, "흐름지도.html", `<!doctype html><html><head><style>${junk}</style></head><body><h1>흐름지도</h1><p>화면은 113개다. 값은 1 &lt; 2 다.</p></body></html>`); await put(head, "이름 없는 문서", "<html><body><p>결정: 월요일에 연다</p></body></html>");
    await put(md, "메모.md", "표시 <b> 는 그대로 둔다"); await put(stub, "받지못함.html", "[BINARY] filename=받지못함.html mime=text/html size=10 url=#/f?root=shared&path=x");
    play(skipAll); await go(); const got = Object.fromEntries(cloud.seen[0].sources.map((x) => [x.id, x]));
    assert.match(got[big].body, /흐름지도[\s\S]*화면은 113개다\. 값은 1 < 2 다\./); assert.ok(got[big].body.length < 200, `꾸밈 코드가 남았다: ${got[big].body.length}자`); assert.deepEqual([got[big].cut, got[big].marks.includes("html_text")], [false, true]);
    assert.deepEqual([got[head].body.trim(), got[head].marks.includes("html_text")], ["결정: 월요일에 연다", true]); assert.deepEqual([got[md].body, got[md].marks.includes("html_text")], ["표시 <b> 는 그대로 둔다", false]); assert.deepEqual([got[stub].body, got[stub].marks.includes("html_text"), got[stub].file.name], ["[BINARY]", false, "받지못함.html"]);
    assert.match(got[chat].body, /<https:\/\/acme\.com\/a\|보고서> 확인하고 고쳐 주세요 index\.html$/); assert.equal(got[chat].marks.includes("html_text"), false, "이름이 .html 로 끝날 뿐인 글은 그대로 보낸다"); assert.deepEqual([got[app].body, got[app].marks.includes("html_text")], [spa, false]);
  });

  await step("G13 사람이 확인한 뒤에 쓰는 곳인지 알려 준다 — 아니면 검토 대기로 낸 글을 볼 사람이 없다", async () => {
    const sent = async () => { await wipe(); await lane("a", { by: "lively" }); await source("a"); play(skipAll); await go(); const w = cloud.seen[0].workspace; return [w.review, /pending 금지/.test(w.policy)]; }, rule = (action, on = true) => sql(W1, `INSERT INTO org_ingest_policy(action, enabled) VALUES($1, $2)`, [action, on]);
    try {
      assert.deepEqual(await sent(), [false, true], "규칙이 없다"); await rule("auto"); await rule("confirm", false); assert.deepEqual(await sent(), [false, true], "켜진 확인 규칙이 없다");
      await rule("confirm"); assert.deepEqual(await sent(), [true, false], "확인 규칙이 켜져 있다");
    } finally { await sql(W1, `DELETE FROM org_ingest_policy`); }
  });

  await step("G14 원문과 견주어 뺀 말은 실행 기록에 남긴다 — 잠긴 자료의 것은 적지 않는다", async () => {
    const run = async (o) => { await wipe(); await lane("a", { by: "lively", ...(o.who ? { requester: "u1" } : {}) }); const s = await source("a", o); play(done({ items: [{ ...create("뺀-글", [s]), dropped: "금요일에 배포한다" }, create("그냥-글", [s])] })); return (await go()).rows[0].result.notes; };
    assert.deepEqual(await run({}), ["뺀-글에서 뺀 말(원문에서 확인하지 못함): 금요일에 배포한다"]); assert.deepEqual(await run({ who: ["u1", "u2"] }), []);
    //  많아도 다른 까닭을 밀어내지 않고, 길어도 자르지 않는다
    await wipe(); await lane("a", { by: "lively" }); const s = [await source("a", { age: 2 }), await source("a", { age: 1 })], long = "가".repeat(500);
    play(done({ items: [...Array(8)].map((_, i) => ({ ...create(`글-${i}`, [s[0]]), dropped: long })), skipped: [{ sources: [s[1]], why: "잡담" }] })); const { notes } = (await go()).rows[0].result;
    assert.equal(notes.length, 7); assert.equal(notes[0], "넘김 1건: 잡담"); assert.ok(notes[1].endsWith(long)); assert.equal(notes[6], "뺀 말이 있는 글이 3개 더 있다");
  });

  await step("★ G15 다 쓰지 못한 자료는 된 글로 끝내고, 쓰지 못한 내용을 기록에 남긴다", async () => {
    const lost = (s, why = "failed") => [{ sources: [s], why, points: ["요금은 월말에 정한다", "담당은 나래다"] }], fresh = async (o = {}) => { await wipe(); await lane("a", { by: "lively", ...(o.who ? { requester: "u1" } : {}) }); return source("a", o); }, one = async (...turns) => { play(...turns); return (await go()).rows[0]; };
    let s = await fresh(), t = await one(done({ items: [create("된-글", [s])], missed: lost(s, "cost") })); const said = [`쓰지 못한 내용(자료 ${s} · 한 배치에 쓸 수 있는 비용이 다 됨): 요금은 월말에 정한다 / 담당은 나래다`];
    assert.deepEqual([t.status, t.result.create, t.result.back, t.result.notes], ["done", 1, 0, said]); assert.match(t.result.summary, /새 글 1건\. 다 쓰지 못한 자료가 있습니다/); assert.ok(!("lost" in t.result));
    const seen = async (who) => (await tool("org_auto_run_detail", { kind: "d", id: t.id }, who)).notes; assert.deepEqual([await seen("boss"), await seen("u1")], [said, []], "자료의 내용이라 관리자와 실행 계정에게만 보인다");
    assert.deepEqual([(await go()).rows.length, await trouble()], [0, {}], "그 자료는 다시 내지 않고 실패로 세지도 않는다");
    s = await fresh({ who: ["u1", "u2"] }); t = await one(done({ items: [create("잠긴-된-글", [s])], missed: lost(s) })); assert.deepEqual([t.result.create, t.result.notes], [1, []], "잠긴 자료의 내용은 적지 않는다"); assert.ok(!/다 쓰지 못한/.test(t.result.summary));
    s = await fresh(); t = await one(done({ missed: lost(s) })); assert.deepEqual([t.result.back, t.result.notes, await trouble()], [1, [], { [s]: 1 }], "글이 하나도 없으면 다루지 못한 것이다");
    //  저장하지 못해 한 번 더 하는 자료는 거기서 다시 쓴다
    s = await fresh(); t = await one(done({ items: [create("doc-open", [s])], missed: lost(s) }), done({ items: [create("다시-쓴-글", [s])] }));
    assert.equal(t.result.create, 1); assert.ok(t.result.notes.some((n) => /저장하지 못함 doc-open/.test(n))); assert.ok(!t.result.notes.some((n) => /쓰지 못한 내용/.test(n)));
    //  다른 자료 때문에 한 바퀴 더 돌아도 첫 바퀴의 것이 남는다
    s = await fresh(); const other = await source("a"); t = await one(done({ items: [create("첫-바퀴-글", [s]), create("doc-open", [other])], missed: lost(s) }), done({ items: [create("둘째-바퀴-글", [other])] }));
    assert.deepEqual([cloud.seen.length, t.result.create, t.result.notes[0].startsWith(`쓰지 못한 내용(자료 ${s} · 끝내 쓰지 못함)`)], [2, 2, true]);
    //  여기 말고는 흔적이 없다 — 다른 까닭이 많아도 밀려나지 않고, 길어도 잘리지 않고, 넘치면 자료 번호라도 남는다
    s = await fresh(); const chat = await source("a"), full = { sources: [s], why: "failed", points: [...Array(20)].map((_, i) => `${i}`.padEnd(200, "가")) };
    t = await one(done({ items: [create("많은-글", [s])], skipped: [...Array(25)].map(() => ({ sources: [chat], why: "잡담" })), missed: [...Array(12)].map(() => full) }));
    assert.equal(t.result.notes.length, 31); assert.ok(t.result.notes.slice(0, 10).every((n) => n.startsWith("쓰지 못한 내용") && full.points.every((p) => n.includes(p)))); assert.equal(t.result.notes[10], `다 쓰지 못한 자료가 더 있다: ${s}`); assert.match(t.result.notes[11], /^넘김 1건: 잡담/);
  });

  await step("G16 연결한 AI 계정의 한도로 끝난 배치는 실행 기록에 한도라고 적고, 요약의 글은 싣지 않는다", async () => {
    await wipe(); await lane("a");
    for (const [said, error] of [["You've hit your usage limit. Visit … or try again at Dec 27th, 2026 5:26 AM.", "exit 1 — Reading prompt from stdin..."], ["자료에서 읽은 비밀", "exit 1 (exit-code)"]])
      await sql(W1, `INSERT INTO org_task(requester, requester_session, prompt, harness, status, result, error, created_at, started_at, finished_at, exec_profile) VALUES('u1', 'cron:all#a', 'x', 'codex', 'failed', $1::jsonb, $2, now() - interval '1 minute', now() - interval '1 minute', now(), 'context')`, [JSON.stringify({ summary: said }), error]);
    const { runs } = await tool("org_auto_runs", { since: new Date(Date.now() - 36e5).toISOString() }, "u1"), mine = runs.filter((r) => r.status === "error");
    assert.deepEqual(mine.map((r) => r.error).sort(), ["AI 계정의 사용 한도가 다 찼습니다. 풀리면 이어서 돕니다", "exit 1 (exit-code)"]); assert.ok(!JSON.stringify(runs).includes("비밀")); await wipe();
  });

  // ── 알림, 워크스페이스, 차례 ──
  await step("D1 80%를 썼을 때와 멈췄을 때 관리자에게만, 한 주에 한 번씩 알린다", async () => {
    await wipe(); await lane("a", { by: "lively" }); const told = () => sql(W1, `SELECT member_id AS who, title FROM org_app_notification WHERE app_id = 'distill' ORDER BY created_at`);
    for (const used of [100, 639, 640, 700]) { cloud.plan = { ...OPEN, used }; await go(); } assert.deepEqual(await told(), [{ who: "boss", title: "이번 주 증류 크레딧의 80%를 썼습니다" }]);
    cloud.plan = EX.plan_blocked.distill; await go(); await go(); cloud.plan = { ...EX.plan_blocked.distill, reason: "daily" }; await go();
    assert.deepEqual((await told()).map((x) => x.title), ["이번 주 증류 크레딧의 80%를 썼습니다", "이번 주 증류를 멈췄습니다"]);
  });
  await step("★ D2 두 워크스페이스가 섞이지 않는다", async () => {
    await wipe(); await by("lively"); await by("lively", W2); const a = await source("기타", { body: "하나의 자료" }), b = await source("기타", { body: "둘의 자료" }, W2);
    play((x) => done({ items: [create("같은-이름", mine(x), { body: `${x.sources[0].body}에서 쓴 글` })] })(x)); await Promise.all([go(W1), go(W2)]);
    assert.deepEqual(cloud.seen.map((x) => [x.slug, mine(x), x.sources[0].body]).sort(), [["w1", [a], "하나의 자료"], ["w2", [b], "둘의 자료"]]); assert.equal((await text("같은-이름")).body_md, "하나의 자료에서 쓴 글"); assert.equal((await text("같은-이름", W2)).body_md, "둘의 자료에서 쓴 글");
    await sql(W2, `DELETE FROM knowledge WHERE name = '같은-이름'`);
  });
  await step("D3 한 워크스페이스에서 함께 도는 배치는 둘이다 — 나머지는 차례를 기다린다", async () => {
    await wipe(); for (const k of ["a", "b", "c", "d"]) { await lane(k, { by: "lively" }); await source(k); } let most = 0, open; const gate = new Promise((r) => { open = r; }); play(async (b) => { most = Math.max(most, cloud.open); await gate; return skipAll(b); });
    await cron(); await until("둘이 답을 기다린다", () => cloud.open === 2); assert.equal((await tasks()).filter((t) => t.status === "running").length, 4); await new Promise((r) => setTimeout(r, 300)); assert.deepEqual([cloud.open, cloud.seen.length], [2, 2], "셋째는 보내지도 않는다");
    open(); await quiet(); const rows = await tasks(); assert.deepEqual([rows.length, rows.every((r) => r.status === "done"), most, cloud.seen.length], [4, true, 2, 4]);
  });

  // ── 시작하는 날의 예고(#6131) ──
  await step("★ A17 기본값이 바뀔 날을 들으면 관리자에게 미리 한 번 알리고, 그날까지는 그대로 돈다", async () => {
    await wipe(); await lane("a"); const turn = async (o, want, count) => { Object.assign(cloud, { from: undefined, plan: null, ...o }); await two(); assert.deepEqual(ran(await go()), want); await sql(W1, `DELETE FROM org_task`); assert.equal((await notes()).length, count, JSON.stringify(o)); };
    await turn({ base: false }, ctx, 0); await turn({ base: false, from: "2027-01-06" }, ctx, 1); assert.equal(await kept(), "account");
    const [n] = await notes(); assert.equal(n.member_id, "boss"); assert.match(n.title, /^1월 6일부터 .*라이블리 AI/); assert.match(n.body, /라이블리 서버를 거쳐 AI 모델로/); assert.match(n.body, /최근 90일/); assert.match(n.body, /연결한 AI 계정을 계속 쓰려면 그 전에/); assert.ok(n.body.length < 400, "알림의 글은 400자에서 잘린다");
    await turn({ base: false, from: "2027-01-06" }, ctx, 1); await turn({ base: false }, ctx, 1); await turn({ base: false, from: "2027-01-06" }, ctx, 1); await turn({ base: false, from: "2027-11-30" }, ctx, 2); assert.match((await notes())[1].title, /^11월 30일부터/);
    await turn({ base: true, plan: OPEN }, app, 3); assert.match((await notes())[2].title, /라이블리 AI가 합니다/); assert.equal(await kept(), "lively");
    //  이미 라이블리 AI거나 날의 모양이 아니면 보지 않는다
    await turn({ base: true, plan: OPEN, from: "2027-12-01" }, app, 3); await wipe(); await lane("a"); for (const from of ["", "내일", "2027-1-6", "2027-01-06T00:00:00Z", 20270106, null, ["2027-01-06"]]) await turn({ base: false, from }, ctx, 0);
  });
  await step("★ A18 이미 고른 워크스페이스에는 예고하지 않는다. 적지 못해도 그 차례는 돈다", async () => {
    await wipe(); await by("account"); await lane("a", { by: "lively" }); await two(); Object.assign(cloud, { base: false, from: "2027-01-06" }); await go(); assert.equal((await notes()).length, 0);
    await wipe(); await by("lively"); await lane("a"); await two(); Object.assign(cloud, { base: false, from: "2027-01-06" }); await go(); assert.equal((await notes()).length, 0);
    await wipe(); await lane("a", { by: "lively" }); await two(); Object.assign(cloud, { base: false, from: "2027-01-06" }); assert.deepEqual(ran(await go()), [app[0], ctx[1]]); assert.equal((await notes()).length, 1, "업무 하나만 골랐으면 나머지가 바뀐다");
    await wipe(); await lane("a", { by: "lively" }); await two(); Object.assign(cloud, { base: false, from: "2027-01-06" }); await own.query(`ALTER TABLE org_distill_setting DROP COLUMN base_from`);
    try { assert.deepEqual(ran(await go()), [app[0], ctx[1]], "예고를 적지 못했다고 라이블리 AI로 정한 업무까지 쉬지 않는다"); assert.equal((await notes()).length, 0); } finally { await own.query(`ALTER TABLE org_distill_setting ADD COLUMN base_from TEXT`); }
    await two(); await go(); assert.equal((await notes()).length, 1, "칸이 생기면 그때 알린다");
    for (const ws of [W1, W2]) assert.equal((await notes(ws)).length, ws === W1 ? 1 : 0);
  });

  // ── 로그인이 끊겨 멈춘 증류(#6131) ──
  //  끄는 것은 코어의 진짜 처리로 한다 — 그쪽이 적는 까닭의 모양이 바뀌면 여기서 드러난다.
  const { handleAuthFailure } = await import(`${D}/node/auth-failure-response.js`);
  const died = (job, lane = null, requester = "boss", ws = W1) => inW(ws, () => handleAuthFailure({ taskId: 7, requester, cronJobId: job, lane, auth: { label: "로그인이 풀림", evidence: "401", from: "result" } }, { stopCron: true }, { alert: async () => ({ sent: false, reason: "웹훅 미설정" }) }));
  const upkeep = (ws = W1) => inW(ws, () => emitToApps("workspace.upkeep", null));
  const jobs = async (ws = W1) => Object.fromEntries((await sql(ws, `SELECT id, enabled, auto_disabled_reason AS why, auto_disabled_at IS NOT NULL AS at, fail_streak AS streak FROM org_cron WHERE action IN ('distill_sources_headless', 'classify_knowledge_headless', 'run_managers')`)).map(({ id, ...r }) => [id, r]));
  const on = async (ws = W1) => ({ ...Object.fromEntries(Object.entries(await jobs(ws)).map(([k, r]) => [k, r.enabled])), ...Object.fromEntries((await sql(ws, `SELECT key, enabled FROM org_distiller`)).map((r) => ["업무 " + r.key, r.enabled])) });
  const told = async (ws = W1) => (await notes(ws)).filter((n) => !n.dedupe_key.startsWith("distill-stop")).map((n) => n.dedupe_key);
  const job = (id, params = {}, action = "distill_sources_headless") => sql(W1, `INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES($1, $1, $2, $3::jsonb, 600, true, 'boss')`, [id, action, JSON.stringify({ harness: "claude", ...params })]);
  /** 처음 모양으로 — 작업은 켜진 «all» 하나. */
  const fresh = async () => { await wipe(); for (const ws of [W1, W2]) { await sql(ws, `DELETE FROM org_cron WHERE id <> 'all'`); await sql(ws, `UPDATE org_cron SET enabled = true, auto_disabled_at = NULL, auto_disabled_reason = NULL, fail_streak = 0`); } };
  await step("★ W1 로그인이 끊겨 멈춘 정기 작업과 업무를, 기본값이 라이블리 AI가 되면 다시 켜고 알린다", async () => {
    await fresh(); await lane("a", { requester: "u1", priority: 2 }); await lane("b", { priority: 1 }); await sql(W1, `UPDATE org_distiller SET last_summary = '{"task_id": 5}' WHERE key = 'a'`); await sql(W1, `UPDATE org_cron SET fail_streak = 3`);
    await died("all", "a", "u1"); assert.deepEqual(await on(), { all: true, "업무 a": false, "업무 b": true }, "그 계정의 업무만 꺼졌다"); await died("all"); assert.deepEqual(await on(), { all: false, "업무 a": false, "업무 b": true });
    const { coverageVersion } = await import(`${D}/builtin-apps/distill/server/distill/coverage-version.js`), seen = coverageVersion();
    cloud.base = true; await upkeep(); assert.deepEqual(await on(), { all: true, "업무 a": true, "업무 b": true }); assert.deepEqual((await jobs()).all, { enabled: true, why: null, at: false, streak: 0 });
    const [{ last_summary: left }] = await sql(W1, `SELECT last_summary FROM org_distiller WHERE key = 'a'`); assert.deepEqual([left.task_id, left.auto_disabled, left.auto_disabled_reason], [5, undefined, undefined]);
    assert.deepEqual(await told(), ["distill-base:lively", "distill-wake"]); const n = (await notes())[1]; assert.equal(n.member_id, "boss"); assert.match(n.title, /다시 켰습니다/); assert.match(n.body, /연결한 AI 계정을 쓸 수 없어 멈춰 있던 증류를 라이블리 AI가 이어서/); assert.match(n.body, /최근 90일/);
    assert.deepEqual((await sql(W1, `SELECT entity FROM org_content_audit WHERE source = 'distill-wake' ORDER BY id`)).map((r) => r.entity), ["org_cron", "org_distiller"]); assert.ok(coverageVersion() > seen, "화면의 숫자를 새로 센다");
    await source("a"); assert.deepEqual((await go()).rows.map((r) => [r.marker, r.profile, r.status]), [["cron:all#a", "app", "done"]]); await upkeep(); assert.equal((await told()).length, 2, "한 번만 알린다");
    //  업무만 꺼진 곳 · 사람이 골라 둔 곳
    await fresh(); await lane("a", { requester: "u1" }); await died("all", "a", "u1"); cloud.base = true; await upkeep(); assert.deepEqual(await on(), { all: true, "업무 a": true });
    await fresh(); await by("lively"); await lane("a"); await died("all"); cloud.base = false; await upkeep(); assert.deepEqual(await on(), { all: true, "업무 a": true }); assert.deepEqual(await told(), ["distill-wake"]);
  });
  await step("★ W2 멈춰 있는 곳도 기본값이 바뀔 날을 미리 듣는다 — 그날까지는 멈춘 채로 둔다", async () => {
    for (const o of [{ base: false }, { base: undefined }, { base: true, planStatus: 500 }]) { await fresh(); await lane("a", { requester: "u1" }); await died("all", "a", "u1"); await died("all"); Object.assign(cloud, o); await upkeep(); assert.deepEqual([await on(), await told()], [{ all: false, "업무 a": false }, []], JSON.stringify(o)); }
    await fresh(); await lane("a"); await died("all"); Object.assign(cloud, { base: false, plan: null, from: "2027-01-06" }); await upkeep(); await upkeep(); assert.deepEqual([await on(), await told()], [{ all: false, "업무 a": true }, ["distill-base:from"]]);
    Object.assign(cloud, { base: true, plan: OPEN, from: undefined }); await upkeep(); assert.deepEqual([await on(), await told()], [{ all: true, "업무 a": true }, ["distill-base:from", "distill-base:lively", "distill-wake"]]);
  });
  await step("★ W3 켜면 같은 로그인으로 또 실패할 작업은 켜지 않는다", async () => {
    const see = async (setup, want, why) => { await fresh(); cloud.base = true; await setup(); const was = await on(); await upkeep(); assert.deepEqual(await on(), want, why); assert.equal((await told()).includes("distill-wake"), Object.keys(want).some((k) => want[k] && !was[k]), `${why} — 켠 것이 있을 때만 알린다`); };
    await see(async () => { await lane("a"); await lane("b", { by: "account" }); await died("all"); }, { all: false, "업무 a": true, "업무 b": true }, "켜진 업무 하나가 AI 계정으로 돈다");
    await see(async () => { await lane("a"); await lane("b", { by: "account" }); await sql(W1, `UPDATE org_distiller SET enabled = false WHERE key = 'b'`); await died("all"); }, { all: true, "업무 a": true, "업무 b": false }, "그 업무를 사람이 꺼 두었다");
    await see(async () => { await lane("a"); await lane("b", { by: "account", requester: "u1" }); await died("all", "b", "u1"); await died("all"); }, { all: true, "업무 a": true, "업무 b": false }, "그 업무도 로그인 때문에 꺼져 있다");
    await see(async () => { cloud.base = false; await lane("a", { by: "lively" }); await died("all"); }, { all: false, "업무 a": true }, "맡은 업무가 없는 자료는 AI 계정으로 나간다");
    //  업무만 켜고 작업은 꺼진 채 두면 돌지도 않는데 «이어서 합니다» 라고 알리게 된다
    await see(async () => { await lane("a", { requester: "u1" }); await lane("b", { by: "account" }); await died("all", "a", "u1"); await died("all"); }, { all: false, "업무 a": false, "업무 b": true }, "업무를 돌릴 작업이 켜지지 않는다");
    await see(async () => { await lane("a", { requester: "u1" }); await died("all", "a", "u1"); await sql(W1, `UPDATE org_cron SET enabled = false`); }, { all: false, "업무 a": false }, "작업은 사람이 꺼 두었다");
    //  전용 작업이 있는 업무는 전체를 도는 작업이 내지 않는다
    await see(async () => { await lane("a"); await lane("b", { by: "account" }); await job("b만", { distiller: "b" }); await died("all"); }, { all: true, "b만": true, "업무 a": true, "업무 b": true }, "AI 계정 업무는 전용 작업이 맡았다");
    await see(async () => { await lane("a"); await lane("b", { by: "account" }); await job("b만", { distiller: "b" }); await died("all"); await died("b만", "b"); }, { all: false, "b만": false, "업무 a": true, "업무 b": true }, "그 전용 작업도 꺼졌으면 전체를 도는 작업의 몫이다");
    //  글자가 아닌 값은 실행도 «묶이지 않음» 으로 읽는다
    await see(async () => { const [{ id }] = await lane("a"); await lane("b", { by: "account" }); await sql(W1, `UPDATE org_cron SET enabled = false`); await job("one", { distiller: Number(id) }); await died("one", "a"); }, { all: false, one: false, "업무 a": true, "업무 b": true }, "숫자로 적었다");
    //  업무 하나만 도는 작업
    for (const at of ["a", "번호"]) await see(async () => { const [{ id }] = await lane("a"); await lane("b", { by: "account" }); await sql(W1, `UPDATE org_cron SET enabled = false`); await job("one", { distiller: at === "a" ? ` a ` : String(id) }); await died("one", "a"); }, { all: false, one: true, "업무 a": true, "업무 b": true }, at);
    await see(async () => { await lane("a", { requester: "u1" }); await lane("b"); await job("one", { distiller: "a" }); await died("one", "a", "u1"); await died("one", "a"); await died("all"); }, { all: true, one: true, "업무 a": true, "업무 b": true }, "작업 둘과 업무가 모두 꺼졌다");
    for (const [why, setup] of [["AI 계정으로 정했다", () => lane("a", { by: "account" })], ["사람이 꺼 두었다", async () => { await lane("a"); await sql(W1, `UPDATE org_distiller SET enabled = false`); }], ["없는 업무다", async () => {}]])
      await see(async () => { await setup(); await sql(W1, `UPDATE org_cron SET enabled = false`); await job("one", { distiller: "a" }); await died("one", "a"); }, { all: false, one: false, ...(why === "없는 업무다" ? {} : { "업무 a": why === "AI 계정으로 정했다" }) }, why);
  });
  await step("★ W4 쓸 수 없으면 켜지 않는다. 멈춘 것이 없거나 모두 AI 계정을 쓰기로 골랐으면 묻지도 않는다", async () => {
    for (const o of [{ plan: null }, { plan: EX.plan_blocked.distill }, { planStatus: 500 }]) { await fresh(); await keep("lively"); await lane("a"); await died("all"); Object.assign(cloud, { base: true, ...o }); await upkeep(); assert.deepEqual([await on(), await told()], [{ all: false, "업무 a": true }, []], JSON.stringify(o)); }
    Object.assign(cloud, { plan: OPEN, planStatus: 200 }); await upkeep(); assert.equal((await on()).all, true, "쓸 수 있게 되면 켠다");
    await fresh(); await lane("a"); cloud.base = true; cloud.plans = 0; await upkeep(); assert.deepEqual([cloud.plans, await told()], [0, []]);
    await fresh(); await by("account"); await lane("a", { requester: "u1" }); await died("all", "a", "u1"); await died("all"); cloud.base = true; cloud.plans = 0; await upkeep(); assert.deepEqual([cloud.plans, await on(), await told()], [0, { all: false, "업무 a": false }, []]);
  });
  await step("★ W5 다른 까닭으로 꺼진 것은 켜지 않는다 — 사람이 껐거나, 거듭 실패했거나, 담당 에이전트가 멈췄거나, 다른 일이다", async () => {
    await fresh(); for (const k of ["사람", "담당"]) await lane(k); await lane("a", { requester: "u1" }); await died("all", "a", "u1"); cloud.base = true;
    await sql(W1, `UPDATE org_distiller SET enabled = false WHERE key IN ('사람', '담당')`); await sql(W1, `UPDATE org_distiller SET last_summary = '{"auto_disabled": true, "auto_disabled_reason": "다른 까닭으로 기다립니다"}' WHERE key = '담당'`);
    await job("사람"); await job("거듭"); await job("붙이기", {}, "classify_knowledge_headless"); await job("관리", {}, "run_managers"); await died("붙이기"); await died("관리");
    await sql(W1, `UPDATE org_cron SET enabled = false WHERE id IN ('사람', '거듭')`); await sql(W1, `UPDATE org_cron SET auto_disabled_at = now(), auto_disabled_reason = '연속 실패 5회 — 자동 정지(마지막 상태: error)' WHERE id = '거듭'`);
    await upkeep(); assert.deepEqual(await on(), { all: true, 사람: false, 거듭: false, 붙이기: false, 관리: false, "업무 사람": false, "업무 담당": false, "업무 a": true });
    //  담당 에이전트가 멈춰 있으면 기다렸다가, 다시 일하면 켠다
    await fresh(); await lane("a"); await upkeep();
    assert.equal((await sql(W1, "SELECT agent_key FROM org_distill_agent")).length, 0, "이미 증류하던 웍스에서는 정비만으로 새 담당을 만들지 않는다");
    await inW(W1, () => registry.get("org_distill_agent_set").handler({ initial_setup:true },
      { userId:"boss", tokenSource:"session", scopes:["admin","runtime","items","context","memory"] },
      { source:"web", actor:"boss" }));
    await upkeep(); const [agent] = await sql(W1, `SELECT d.agent_key AS key, a.stage FROM org_distill_agent d JOIN agent a ON a.key = d.agent_key`); assert.ok(agent?.key, "담당 에이전트가 있다");
    await died("all"); cloud.base = true; await sql(W1, `UPDATE agent SET stage = 'paused' WHERE key = $1`, [agent.key]);
    try { await upkeep(); assert.equal((await on()).all, false); assert.ok(!(await told()).includes("distill-wake")); } finally { await sql(W1, `UPDATE agent SET stage = $2 WHERE key = $1`, [agent.key, agent.stage]); }
    await upkeep(); assert.deepEqual(await on(), { all: true, "업무 a": true });
    //  업무마다 담당이 다를 수 있다. 그 담당이 멈춰 있으면 켜지도 알리지도 않다가, 다시 일하면 켠다
    await fresh(); await lane("a", { requester: "u1" }); await define(W1, { key: "raon", name: "라온", sponsor_member: "boss", charter_md: "자료를 정리한다" }); await define(W1, { key: "raon", stage: "paused" }); await sql(W1, `UPDATE org_distiller SET agent_key = 'raon'`); await died("all", "a", "u1"); cloud.base = true;
    await upkeep(); assert.deepEqual([await on(), await told()], [{ all: true, "업무 a": false }, ["distill-base:lively"]]); await sql(W1, `UPDATE agent SET stage = 'working' WHERE key = 'raon'`); await upkeep(); assert.deepEqual([await on(), (await told()).at(-1)], [{ all: true, "업무 a": true }, "distill-wake"]);
    //  에이전트 기능을 끈 곳에서는 멈춤을 보지 않는다. 다시 일하게 할 화면이 없다
    await sql(W1, `UPDATE agent SET stage = 'paused' WHERE key = 'raon'`); await died("all", "a", "u1"); await inW(W1, () => setAgentRecordEnabled(false, "pgt", "pgt")); try { await upkeep(); assert.equal((await on())["업무 a"], true); } finally { await inW(W1, () => setAgentRecordEnabled(true, "pgt", "pgt")); }
  });
  await step("★ W6 워크스페이스마다 따로고, 정비가 나란히 돌아도 한 번만 켜고 알린다. 켜다가 실패해도 정비의 나머지는 돈다", async () => {
    await fresh(); for (const ws of [W1, W2]) { await lane("a", {}, ws); await died("all", null, "boss", ws); } cloud.base = false; cloud.only = { w1: true };
    await Promise.all([upkeep(W1), upkeep(W1), upkeep(W1), upkeep(W2)]); assert.deepEqual([(await on(W1)).all, (await on(W2)).all], [true, false]); assert.deepEqual([await told(W1), await told(W2)], [["distill-base:lively", "distill-wake"], []]);
    await fresh(); await lane("a", { requester: "u1" }); await keep("lively"); await died("all", "a", "u1"); cloud.base = true; await Promise.all([upkeep(), upkeep(), upkeep()]); assert.deepEqual([(await on())["업무 a"], await told()], [true, ["distill-wake"]], "업무만 꺼졌을 때도 한 번이다");
    await fresh(); await keep("lively"); await died("all"); cloud.base = true; await Promise.all([upkeep(), upkeep(), upkeep()]); assert.deepEqual([await on(), await told()], [{ all: true }, ["distill-wake"]], "업무가 하나도 없는 곳도 한 번이다");
    await fresh(); await lane("a"); await died("all"); cloud.base = true; await sql(W1, `UPDATE org_distiller SET agent_key = NULL`); await own.query(`ALTER TABLE org_cron ADD CONSTRAINT no_wake CHECK (NOT enabled) NOT VALID`);
    try { await upkeep(); assert.equal((await on()).all, false); assert.ok(!(await told()).includes("distill-wake")); assert.ok((await sql(W1, `SELECT agent_key FROM org_distiller`))[0].agent_key, "담당은 이었다"); } finally { await own.query(`ALTER TABLE org_cron DROP CONSTRAINT no_wake`); }
    await upkeep(); assert.equal((await on()).all, true); await fresh();
  });

  // ── 고르기와 보기 ──
  await step("E1 도구로 고르고 상태를 본다", async () => {
    await wipe(); await lane("a"); await lane("b"); const of = (v) => [v.workspace, v.others, v.duties.map((d) => [d.key, d.chosen, d.by])];
    assert.deepEqual(of(await tool("org_distill_by_get")), [null, "account", [["a", null, "account"], ["b", null, "account"]]]);
    assert.deepEqual(of(await tool("org_distill_by_set", { by: "lively", duty: "a" })), [null, "account", [["a", "lively", "lively"], ["b", null, "account"]]]);
    assert.deepEqual(of(await tool("org_distill_by_set", { by: "lively" })), ["lively", "lively", [["a", "lively", "lively"], ["b", null, "lively"]]]);
    assert.deepEqual(of(await tool("org_distill_by_set", { by: "account", duty: "b" })), ["lively", "lively", [["a", "lively", "lively"], ["b", "account", "account"]]]);
    assert.deepEqual((await tool("org_distill_duty_list")).distillers.map((d) => [d.key, d.by]), [["a", "lively"], ["b", undefined]]);
    assert.deepEqual(of(await tool("org_distill_by_set", { by: null, duty: "a" })), ["lively", "lively", [["a", null, "lively"], ["b", "account", "account"]]]); assert.equal((await tool("org_distill_by_set", { by: null })).others, "account");
    const { use } = await tool("org_distill_by_get"); assert.deepEqual([use.state, use.used, use.limit, use.priced], ["open", OPEN.used, OPEN.limit, true]);
    //  기본값 — 방금 들은 값이 적어 둔 값보다 먼저고, 묻지 못했으면 적어 둔 값이다. 보기만 해서는 적지 않는다
    assert.equal((await tool("org_distill_by_get")).base, "account"); cloud.base = true; const v = await tool("org_distill_by_get"); assert.deepEqual([v.base, ...of(v)], ["lively", null, "lively", [["a", null, "lively"], ["b", "account", "account"]]]); assert.equal(await kept(), null);
    assert.deepEqual(of(await tool("org_distill_by_set", { by: "account" })), ["account", "account", [["a", null, "account"], ["b", "account", "account"]]]); assert.equal((await tool("org_distill_by_set", { by: null })).others, "lively");
    await keep("lively"); cloud.planStatus = 500; assert.deepEqual([(await tool("org_distill_by_get")).base, (await tool("org_distill_by_get")).others], ["lively", "lively"]); await keep(null); cloud.planStatus = 200; cloud.base = undefined;
    cloud.plan = null; Object.assign(cloud, { base: false, from: "2027-01-06" }); const soon = await tool("org_distill_by_get"); assert.deepEqual([soon.from, soon.base, soon.use.state], ["2027-01-06", "account", "none"]); assert.equal((await tool("org_distill_by_set", { by: "account" })).from, null, "골랐으면 예고할 것이 없다"); await tool("org_distill_by_set", { by: null }); cloud.base = true; assert.equal((await tool("org_distill_by_get")).from, null); Object.assign(cloud, { plan: OPEN, base: undefined, from: undefined }); assert.equal((await tool("org_distill_by_get")).from, null);
    await refused(tool("org_distill_by_set", { by: "gemini" }), 400); await refused(tool("org_distill_by_set", {}), 400); await refused(tool("org_distill_by_set", { by: "lively", duty: "없음" }), 404); assert.equal(registry.get("org_distill_by_set").scope, "admin");
    cloud.plan = null; assert.match(await refused(tool("org_distill_by_set", { by: "lively" }), 409), /쓸 수 없습니다/); assert.equal((await tool("org_distill_by_get")).use.state, "none"); cloud.planStatus = 500; await refused(tool("org_distill_by_set", { by: "lively" }), 503);
    await tool("org_distill_by_set", { by: "account" }); cloud.planStatus = 200; cloud.plan = EX.plan_blocked.distill; await tool("org_distill_by_set", { by: "lively" }); assert.equal((await tool("org_distill_by_get")).use.message, EX.plan_blocked.distill.message, "다 써서 쉬는 중에도 고를 수 있다");
    assert.ok((await sql(W1, `SELECT 1 FROM org_content_audit WHERE entity = 'org_distill_setting' AND actor = 'boss'`)).length >= 3);
  });
  await step("E2 실행 기록에 쓴 크레딧과 한 일이 보인다 — 맡은 업무가 없는 자료의 배치도", async () => {
    await wipe(); await by("lively"); await lane("a", { priority: 1 }); await source("a"); await source("기타"); await source("기타");
    play((b) => done({ items: b.duty.key ? [create("기록-글", mine(b))] : [], skipped: b.duty.key ? [] : [{ sources: mine(b), why: "잡담" }], used: { read_units: 1, items: 1, credits: b.duty.key ? 21 : 2 } })(b)); await go();
    const { runs } = await tool("org_auto_runs"), rows = runs.filter((r) => r.kind === "d"); assert.deepEqual(rows.map((r) => [r.name, r.status, r.read, r.inserted, r.updated, r.credits]).sort(), [["a", "ok", 1, 1, 0, 21], ["맡은 업무가 없는 자료", "ok", 2, 0, 0, 2]].sort());
    const d = await tool("org_auto_run_detail", { kind: "d", id: rows.find((r) => r.name === "a").id }); assert.deepEqual([d.items.map((i) => i.title), d.summary], [["제목 기록-글"], "새 글 1건"]);
    assert.equal((await tool("org_auto_run_detail", { kind: "d", id: rows[0].id }, "u1")).summary, null, "구성원에게는 까닭을 보이지 않는다");
  });
  await step("★ F1 시험은 아무것도 남기지 않고, 이 자료에서 이미 나온 지식을 감춘다", async () => {
    await wipe(); await lane("a"); const s = [await source("a", { thread: "T", age: 9 }), await source("a", { thread: "T" })]; await doc("지난번-글", { from: s[1], body: "화요일 배포 원래 글" }); await doc("앞글의-글", { from: s[0] });
    const all = async () => JSON.stringify([await sql(W1, `SELECT name, version, body_md FROM knowledge ORDER BY name`), await sql(W1, `SELECT * FROM knowledge_source ORDER BY 1, 2`), await tasks(), await waiting(...s), await trouble()]), before = await all();
    const wait = async (id) => { let r; await until("시험이 끝난다", async () => { r = await tool("org_distill_trial_get", { id }); return ["done", "failed"].includes(r.status); }); return r; };
    play(ask("s", { id: "q", kind: "search", queries: ["화요일 배포"], limit: 5 }, { id: "r", kind: "read", names: ["지난번-글", "앞글의-글"] }, { id: "c", kind: "check", items: [create("지난번-글", [s[1]]), create("doc-open", [s[1]])] }), done({ items: [create("지난번-글", [s[1]]), create("doc-open", [s[1]]), { op: "append", name: "앞글의-글", title: null, body: "보탬", sources: [s[1]], why: null }], used: { read_units: 1, items: 0, credits: 0 } }));
    const t = await wait((await tool("org_distill_trial_start", { by: "lively", key: "a", source_ids: [s[1]] })).id), [one, two] = cloud.seen;
    assert.deepEqual([t.status, t.error, one.purpose, one.run, one.known.map((k) => k.name)], ["done", null, "trial", `t${t.id}`, ["앞글의-글"]]); assert.ok(t.result.pace.length > 0 && t.result.pace.every((x, i, l) => x >= (l[i - 1] ?? 0) && x <= t.result.ms), "걸음마다 끝난 때"); assert.deepEqual(t.result.looked.map((l) => l.kind), ["search", "read", "check"]); assert.deepEqual(t.result.looked[2].what.map((w) => [w.name, w.problems.map((x) => x.split(":")[0])]), [["지난번-글", []], ["doc-open", ["name_taken"]]]); assert.match(t.result.looked[2].what[1].problems[0], /^name_taken: ./); assert.ok(!two.answers[0].hits.some((h) => h.name === "지난번-글")); assert.deepEqual(two.answers[1].docs.map((d) => d.can ?? "missing"), ["missing", "edit"]);
    assert.deepEqual(t.result.items.map((i) => i.problems.map((p) => p.code)), [[], ["name_taken"], []]); assert.deepEqual([t.result.saved, t.result.hidden, t.result.steps, await all() === before], [0, ["지난번-글"], 2, true]);
    play({ next: "error", code: "x", fault: "source", message: "거절" }); const bad = await wait((await tool("org_distill_trial_start", { by: "lively", source_ids: [s[0]] })).id); assert.deepEqual([bad.status, bad.error, cloud.seen[0].duty.key], ["failed", "거절", null]);
    cloud.plan = null; await refused(tool("org_distill_trial_start", { by: "lively", key: "a" }), 409); cloud.plan = OPEN; const locked = await source("a", { who: ["boss"] }); await refused(tool("org_distill_trial_start", { by: "lively", source_ids: [s[0], locked] }), 400); assert.equal(await all().then((x) => x === before), true);
  });
  await step("F2 이미 나온 지식을 보여 달라고 한 시험은 실제로 도는 것처럼 그 지식을 보고 거기에 덧붙인다. 몇 사람만 보는 지식은 그래도 보이지 않는다", async () => {
    await wipe(); await lane("a"); const s = await source("a"); await doc("지난번-글", { from: s, body: "화요일 배포 원래 글" }); await doc("잠긴-글", { from: s, who: ["boss"], body: "화요일 배포 잠긴 글" }); await sql(W1, `UPDATE source SET updated_at = now() + interval '1 second' WHERE id = $1`, [s]);
    const all = async () => JSON.stringify([await sql(W1, `SELECT name, version, body_md FROM knowledge ORDER BY name`), await sql(W1, `SELECT * FROM knowledge_source ORDER BY 1, 2`), await sql(W1, `SELECT * FROM knowledge_revision ORDER BY 1`), await tasks()]), before = await all();
    const run = async (o) => {
      play(ask("s", { id: "q", kind: "search", queries: ["화요일 배포"], limit: 5 }, { id: "r", kind: "read", names: ["지난번-글", "잠긴-글"] }), done({ items: [{ op: "append", name: "지난번-글", title: null, body: "보탬", sources: [s], why: null }] }));
      const { id } = await tool("org_distill_trial_start", { by: "lively", ...o }); let t; await until("시험이 끝난다", async () => { t = await tool("org_distill_trial_get", { id }); return ["done", "failed"].includes(t.status); }); assert.equal(t.error, null);
      const [one, two] = cloud.seen; return { from: t.input.from, asked: t.input.exclude_derived, hidden: t.result.hidden.sort(), known: one.known.map((k) => k.name), found: two.answers[0].hits.map((h) => h.name), read: two.answers[1].docs.map((d) => d.can ?? "missing"), fits: t.result.items[0].problems.length === 0 };
    };
    const hid = { asked: true, hidden: ["잠긴-글", "지난번-글"], known: [], found: [], read: ["missing", "missing"], fits: false }, shown = { asked: false, hidden: [], known: ["지난번-글"], found: ["지난번-글"], read: ["edit", "missing"], fits: true };
    for (const [o, want] of [[{ source_ids: [s] }, hid], [{ source_ids: [s], exclude_derived: true }, hid], [{ source_ids: [s], exclude_derived: false }, shown], [{ key: "a", source_ids: [s], exclude_derived: false }, shown], [{ key: "a" }, shown], [{ key: "a", exclude_derived: true }, hid]])
      assert.deepEqual(await run(o), { from: o.source_ids ? "source_ids" : "inbox", ...want }, JSON.stringify(o));
    assert.equal(await all(), before, "보여 줘도 저장하지 않는다");
  });
  server.closeAllConnections(); server.close();
});
