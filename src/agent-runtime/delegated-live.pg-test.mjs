// 위탁을 에이전트의 실행으로 돌리는 길 — 접수 · 배정 · 판의 말 · 끝을 진짜 저장소와 진짜 스케줄러로(#6830).
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-runtime/delegated-live.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  가짜는 구성원의 컴퓨터(노드)와 그 위의 판뿐이다. 판이 하는 말(첫 말 · 박동 · 결과)을 시험이 대신 한다. 진짜 판은 node/work-pane.test 와 agent-jobs/work-runner.test 가 본다.
//  이게 틀리면: 위탁이 두 번 돌거나, 취소한 것이 되살아나거나, 끝났는데 끝나지 않은 것으로 남거나, 남의 자격이 다른 사람의 컴퓨터로 나간다.
//  번호는 설계의 엣지 표(지식 delegate-as-agent-run-design-6830)의 행이다.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import "../../scripts/test-apps-root.mjs";
import { flowTest, J, until } from "../messenger/test-world.mjs";
import { fakeComputers } from "../node/fake-computer.mjs";
import { fakeRelay } from "../terminal/test-relay.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "delegrun-")); process.on("exit", () => fs.rmSync(TMP, { recursive: true, force: true }));
Object.assign(process.env, { PUBLIC_URL: "https://w1.app.lvly.io", LIVELY_CENTRAL_TASK_CAP: "0", LIVELY_MEMBER_TASK_CAP: "3", LIVELY_PROFILES_ROOT: path.join(TMP, "profiles"), LIVELY_TASK_OFFLINE_GRACE_MS: "3000", LIVELY_TASK_SANDBOX: "off" });
const relay = fakeRelay();

await flowTest("delegrun", async ({ chk, owner, T1, withTenant }) => {
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), at = (p) => import(`${D}/${p}`), inT = (fn) => withTenant(T1, fn);
  const { itemsPool } = await at("db/client.js"), store = await at("ai-accounts/store.js"), manage = await at("ai-accounts/manage.js"), { logins } = await at("ai-accounts/logins.js");
  const sched = await at("node/task-scheduler.js"), tasks = await at("node/task-store.js"), { enqueueHeadlessTask } = await at("scheduler/actions/_headless.js"), core = await at("agent-runtime/store.js");
  const { setMemberSecret, memberOwner } = await at("org/credentials/member-secret-store.js"), { upsertMember } = await at("org/store/members.js"), { delegateCapabilities } = await at("capabilities/delegate.js");
  const { connectDefaultAgent } = await at("agent-runtime/live.js"), svc = await at("agent-jobs/service.js"), { invalidateDelegatePolicyCache } = await at("org/policies/delegate-policy.js"), live = await at("agent-runtime/delegated-live.js");
  { const { currentTenant } = await at("org/tenant-context.js"); (await at("terminal/catalog.js")).installTenantSlugResolver(() => currentTenant()?.slug ?? null); }
  connectDefaultAgent(async () => "liv"); sched.armTaskDoneHook();
  const deps = await inT(() => at("agent-jobs/live.js").then((m) => m.liveAgentJobDeps()));

  const H = 3_600_000, tok = (n) => `sk-ant-oat01-${String(n).repeat(90)}`, acct = (id, provider = "anthropic") => ({ kind: "login", provider, id }), jwt = (o) => `x.${Buffer.from(J(o)).toString("base64url")}.y`;
  const chatgpt = (a, sec = 9 * 86400) => J({ auth_mode: "chatgpt", tokens: { account_id: a, id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: a } }), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + sec, a }), refresh_token: `rt-${a}` } });
  const claudeIn = (id, n) => inT(() => setMemberSecret(memberOwner(id), "claude_setup_token", "", { secret: tok(n), meta: {} }, "pgt")), codexIn = (id, file) => inT(() => setMemberSecret(memberOwner(id), "codex_auth_json", "", { secret: file, meta: {} }, "pgt"));
  const block = (a, b) => inT(() => store.setBlock(a, b)), sql = (s, p = []) => inT(() => itemsPool.query(s, p)), rows = async (s, p) => (await sql(s, p)).rows, task = async (id) => (await rows(`SELECT * FROM org_task WHERE id=$1`, [id]))[0], tick = () => inT(() => sched.tickTasksAllTenants());
  /** 정책을 새로 읽게 한다 — 저장한 값이나 환경 변수를 바꾼 뒤에 부른다. */
  const reread = () => inT(async () => invalidateDelegatePolicyCache());
  const count = async (t) => (await rows(`SELECT count(*)::int AS n FROM ${t}`))[0].n;

  await inT(async () => {
    const scopes = ["items", "context", "memory"], admin = [...scopes, "admin", "runtime"];
    for (const [id, s] of [["won", admin], ["sang", admin], ["kim", scopes], ["out", scopes]]) await upsertMember({ id, display_name: id, state: "active", identities: [{ system: "lvly_account", external_id: `delegrun-${id}` }], scopes: s }, "pgt");
    await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING`);
    await itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES ('liv', '리브', 'won', 'won', 'working'), ('scout', '조사', 'won', 'won', 'working')`);
    await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES ('keeper', 'k', 'agent_headless', '{}', 86400, true)`);
    await (await at("apps/seed.js")).seedBuiltinApps(undefined, undefined, { only: ["ai-session"] });
  });

  // ── 가짜 컴퓨터와 그 위의 판 ──
  const { add: computer, join, works, close, OPS } = await fakeComputers({ at, inT, T1 });
  const mini = await computer("mini", "sang"), wons = await computer("wons", "won"), old = await computer("old", "sang", OPS.filter((x) => x !== "runWork" && x !== "stopWork"));
  const M = (n) => ({ v: 1, harness: "codex", totals_from: null, model: null, tool_calls: n, tool_errors: 0, tools: {} });
  const LIMIT = { exit: 1, summary: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 27th, 2099 2:26 PM.", metrics: M(0) }, OK = { exit: 0, summary: "끝", metrics: M(3) };
  const create = (o = {}) => { const { node = "mini", harness = "codex", by = "sang", prompt = "p", ...x } = o; return inT(() => tasks.createTask({ requester: by, prompt, harness, nodePref: node, requesterSession: null, ...x })); };
  const give = async (o = {}) => { const t = await create(o), r = await inT(() => sched.tryAssignNow(t)); return { ...(await task(t.id)), said: r }; };
  const last = (n, t) => works(n, t.id).at(-1);
  /** 판의 첫 말 → 그 판에 준 일. */
  const boot = (p, dir = `/w/${p.sessionId}`) => inT(() => svc.onBoot(p.jobId, p.boot, deps, { task_dir: dir, workspace: "/w" }));
  const beat = (p, w, body = {}) => inT(() => svc.onTick(p.jobId, w.secret, body, deps));
  const report = (p, w, work, d = deps) => inT(() => svc.onResult(p.jobId, w.secret, { exit_code: work.exit, conversation_id: work.conversation ?? null, work }, d));
  /** 판이 시작해 돌고 있는 위탁. */
  const running = async (o = {}, n = mini) => { const t = await give(o), p = last(n, t); if (!p) throw new Error(`위탁 ${t.id} 이 뜨지 않았다: ${J(t.said)}`); const w = await boot(p); return { t: await task(t.id), p, w, n }; };
  /** 줄을 다시 선 위탁을 띄워 돌게 한다. */
  const again = async (r) => { await tick(); const p = last(r.n, r.t); if (p.jobId === r.p.jobId) return { ...r, t: await task(r.t.id), same: true }; const w = await boot(p); return { ...r, t: await task(r.t.id), p, w }; };
  const settled = async (r, was = "running") => { if (!(await until(async () => (await task(r.t.id)).status !== was))) throw new Error(`위탁 ${r.t.id} 이 바뀌지 않았다`); return task(r.t.id); };
  const end = async (r, work) => { await report(r.p, r.w, work); return settled(r); };
  const runOf = async (t) => (await rows(`SELECT r.*, (SELECT json_agg(s ORDER BY s.n) FROM org_agent_run_segment s WHERE s.run_id=r.id) AS segs FROM org_agent_run r WHERE r.id=(SELECT agent_run FROM org_task WHERE id=$1)`, [t.id]))[0];
  const { visibleSessionRuns } = await at("capabilities/session-runs.js");
  const history = (t) => inT(async () => (await visibleSessionRuns({userId:t.requester},{run:"r"+t.agent_run})).runs[0]);
  const job = async (id) => (await rows(`SELECT * FROM org_agent_job WHERE id=$1`, [id]))[0];
  /** 걷을 때가 지난 것으로 하고 감시를 한 판 돌린다. */
  const sweep = async () => { await sql(`UPDATE org_agent_job SET ended_at = ended_at - interval '20 seconds' WHERE ended_at IS NOT NULL AND NOT reaped`); return inT(() => svc.sweepAgentJobs({ ...deps, listeningSince: () => 0 })); };
  const TALK = "01970000-0000-7000-8000-0000000000ab", stops = (n) => n.got.filter((m) => m.op === "stopWork").map((m) => m.args.sessionId);
  const hush = (t) => sql(`UPDATE org_agent_job SET last_tick_at = now() - interval '91 seconds', started_at = now() - interval '91 seconds' WHERE id=$1`, [last(mini, t).jobId]);
  const free = async () => { for (const a of [acct("sang", "openai"), acct("won", "openai"), acct("kim", "openai"), acct("sang"), acct("won"), acct("kim")]) await block(a, null); };
  const clear = async () => { await sql(`UPDATE org_task SET status='canceled', finished_at=now() - interval '9 days', result=NULL, error=NULL WHERE status IN ('queued','running')`); await tick(); await sql(`UPDATE org_agent_job SET status='canceled', ended_at=now(), reaped=true WHERE NOT reaped OR status IN ('starting','running')`); await tick(); await free(); };

  /** 앞 버전이 적어 둔 위탁 — 에이전트의 실행이 없다. on = 그때 띄워 아직 도는 컴퓨터. */
  let nth = 0; const legacy = async ({ on = null, by = "sang", harness = "codex", marker = null, secs = 3600, account = null, session = `box-${by}-${String(++nth).padStart(8, "0")}`, dir = "/w/old" } = {}) => (await rows(
    `INSERT INTO org_task(requester, requester_session, prompt, harness, timeout_sec, node_pref, ai_account, status, node_id, session_id, task_dir, attempt, started_at)
     VALUES ($1, $2, '앞 버전의 일', $3, $4, 'mini', $5, $6, $7, $8, $9, $10, $11) RETURNING *`, [by, marker, harness, secs, account, ...(on ? ["running", on, session, dir, 1, new Date()] : ["queued", null, null, null, 0, null])]))[0];
  const asked = (n, t) => n.got.filter((m) => Number(m.args?.taskId) === Number(t.id)).map((m) => m.op), over = async (t) => { if (!(await until(async () => !["queued", "running"].includes((await task(t.id)).status)))) throw new Error(`위탁 ${t.id} 이 끝나지 않았다`); return task(t.id); };

  // ── 실행할 수 없는 서버 — 받아 두지 않고 까닭을 말한다. 앞 버전에서 접수해 줄에 있던 것도 같은 까닭으로 기다린다 ──
  { const refused = (o) => create(o).then(() => "받았다", (e) => `${e.status} ${e.message}`), empty = async () => (await count("org_task")) === 0 && (await count("org_agent_run")) === 0;
    const real = fs.promises.readFile; fs.promises.readFile = (u, ...a) => (String(u).endsWith("/work-runner.js") ? Promise.reject(new Error("없다")) : real.call(fs.promises, u, ...a)); syncBuiltinESMExports();
    const a = await refused(), none = await empty(), b = await legacy(), b0 = await inT(() => sched.tryAssignNow(b)), b1 = await task(b.id), sent = asked(mini, b); fs.promises.readFile = real; syncBuiltinESMExports();
    chk("E1 ★ 판의 본체가 묶이지 않은 서버는 위탁을 받지 않고 까닭을 말한다 — 기록도 남지 않는다", /^503 .*dist\/work-runner\.js/.test(a) && none, a);
    chk("E1' ★ 그런 서버는 앞 버전에서 줄에 있던 위탁도 보내지 않고 까닭을 말한다", !b0.assigned && /dist\/work-runner\.js/.test(b0.reason) && b1.status === "queued" && b1.agent_run === null && sent.length === 0, { b0, b1 }); await sql(`DELETE FROM org_task`);
    await owner(`ALTER TABLE org_task DROP COLUMN agent_run`); const c = await refused(), none1 = await empty(), d = await legacy(); await tick(); const d1 = await task(d.id);
    chk("2 ★ 이관이 아직인 DB — 받지 않고 잠시 뒤 다시 맡기라고 한다. 줄에 있던 것은 기다린다", /^503 .*업데이트/.test(c) && none1 && d1.status === "queued" && /업데이트/.test(d1.result?.last_assign?.reason ?? "") && asked(mini, d).length === 0, { c, d1 });
    await owner(`ALTER TABLE org_task ADD COLUMN agent_run BIGINT`); await owner(`CREATE UNIQUE INDEX IF NOT EXISTS org_task_agent_run_uniq ON org_task(agent_run) WHERE agent_run IS NOT NULL`);
    const d2 = await inT(async () => sched.tryAssignNow(await tasks.getTask(d.id))); chk("2' 이관이 끝나면 줄에 있던 것이 시작한다", d2.assigned && J(asked(mini, d)) === '["runWork"]', d2); await clear(); await sql(`DELETE FROM org_task`);
    const runs0 = await count("org_agent_run"), e = await refused({ harness: "없는것" }), n = await count("org_task"); chk("A5 ★ 실행할 줄 모르는 하네스는 까닭을 말하며 거절한다 — 기록도 남지 않는다", /^400 .*없는것.*claude/.test(e) && n === 0 && (await count("org_agent_run")) === runs0, e);
    const f = await inT(() => tasks.createTask({ requester: "sang", prompt: "p", nodePref: "없음" })); chk("A6 하네스를 적지 않으면 claude 다", f.harness === "claude" && Number(f.agent_run) > 0, f); await clear(); }

  // ── 스위치는 없다 ──
  { process.env.LIVELY_DELEGATE_AGENT_RUNS = "0"; await sql(`UPDATE org_runtime_config SET delegate_policy = '{"agent_runs": false, "stall_ms": 120000}'`); await reread(); const a = await running();
    chk("A3 ★ 앞 버전에서 꺼 둔 설정이 남아 있어도 위탁은 에이전트의 실행이다 — 함께 저장한 다른 값은 그대로 듣는다", Number(a.t.agent_run) > 0 && J(asked(mini, a.t)) === '["runWork"]' && a.w.work.stallMs === 120_000, a.t);
    const cfg = (await at("capabilities/delivery/runtime-config.js")).runtimeConfigCapabilities, call = (name, input) => inT(() => cfg.find((c) => c.name === name).handler(input, { userId: "won", scopes: ["items", "context", "memory", "admin", "runtime"] }, {}));
    await call("org_runtime_update", { delegate_policy: { agent_runs: false, stall_ms: 180_000 } }); const kept = (await rows(`SELECT delegate_policy AS p FROM org_runtime_config`))[0].p, shown = (await call("org_runtime_config", {})).config.delegate_policy;
    chk("A4 ★ 옛 화면이 그 칸을 보내도 다른 값만 저장하고, 설정을 읽어도 그 칸은 없다", kept.stall_ms === 180_000 && !("agent_runs" in kept) && shown.stall_ms === 180_000 && !("agent_runs" in shown), { kept, shown });
    delete process.env.LIVELY_DELEGATE_AGENT_RUNS; await sql(`UPDATE org_runtime_config SET delegate_policy = '{}'`); await reread(); await clear(); }

  // ── 3 위탁이 아닌 것 ──
  { const n = await count("org_agent_run"), a = await inT(() => tasks.createActionTask({ requester: "sang", requesterSession: "node-action:x", nodeId: "mini", action: "storage.evict", params: {} })), b = await inT(async () => (await at("node/app-task.js")).openAppTask({ requester: "sang", marker: "cron:x", label: "라이블리 AI", owner: "o" }));
    chk("3 ★ 노드 작업과 라이블리 AI 의 묶음은 에이전트의 실행이 아니다", a.agent_run === null && (await task(b.id)).agent_run === null && (await count("org_agent_run")) === n, { a, b }); await sql(`DELETE FROM org_task WHERE exec_profile IN ('action','app')`); await clear(); }

  // ── 앞 버전에서 접수해 줄에 있던 위탁 ──
  { const a = await legacy({ marker: "cron:keeper#z" }), n = await count("org_agent_run"); await tick(); const t = await task(a.id), r = await runOf(a), p = last(mini, a), w = await boot(p), x = await end({ t, p, w, n: mini }, OK);
    chk("B1 ★ 배정할 때 실행을 만들어 새로 접수한 것과 같은 길로 돈다", t.status === "running" && Number(r.work.delegated) === Number(a.id) && r.requester.trigger === "schedule" && r.policy_closed && (await count("org_agent_run")) === n + 1 && J(asked(mini, a)) === '["runWork"]' && w.work.prompt.endsWith("앞 버전의 일"), { t, r });
    chk("B1' ★ 끝도 같은 곳에서 맺는다", x.status === "done" && x.result.summary === "끝" && x.attempt === 1 && (await runOf(a)).state === "done", x); await clear();
    const pick = { id: "mini", central: false, capacity: 4, running: 0, harnesses: ["codex"], caps: OPS, res: null };
    const b = await legacy(), m = await count("org_agent_run"); await inT(() => tasks.markCanceled(b.id));
    const said = await inT(() => live.startDelegated(b, pick, null));
    chk("B3 ★ 집는 사이 취소했으면 실행도 부탁도 없다", !said.assigned && (await count("org_agent_run")) === m && asked(mini, b).length === 0 && (await task(b.id)).status === "canceled", said);
    const c = await legacy(), other = await import(`${D}/agent-runtime/delegated-live.js?adopt`), k = await count("org_agent_run");
    const both = await Promise.all([live, other, live, other].map((g) => inT(() => g.startDelegated(c, pick, null))));
    chk("B4 ★ 여러 게이트웨이가 함께 집어도 실행과 부탁은 하나다", both.filter(r => r.assigned).length === 1 && (await count("org_agent_run")) === k + 1 && Number((await task(c.id)).agent_run) > 0 && J(asked(mini, c)) === '["runWork"]', both); await clear();
    const old = await legacy(), before = await count("org_agent_run");
    for (let i = 0; i < 3; i++) await legacy({ on: "mini" });
    const busy = await inT(() => sched.tryAssignNow(old)), pending = await task(old.id);
    const won = await rows("UPDATE org_task SET status='running', node_id='mini', attempt=1, started_at=now(), session_id='box-sang-11111111', task_dir='/w/old' WHERE id=$1 AND status='queued' RETURNING *", [old.id]);
    const stale = await inT(() => live.startDelegated(old, pick, null));
    chk("B4' ★ 자리가 없을 때는 실행을 붙이지 않는다. 앞 버전이 먼저 잡으면 새 버전은 물러난다", !busy.assigned && pending.agent_run === null && won.length === 1 && won[0].agent_run === null && !stale.assigned && (await count("org_agent_run")) === before && !asked(mini, old).length, { busy, stale, run: pending.agent_run }); await clear();
    const d = await legacy(), e = await legacy(); await sql(`UPDATE org_task SET created_at = now() - interval '10 minutes 1 second' WHERE id=$1`, [d.id]); await sql(`UPDATE org_task SET created_at = now() - interval '9 minutes 50 seconds' WHERE id=$1`, [e.id]); await tick(); const y = await task(d.id);
    chk("B5 대기 상한을 넘긴 것은 종전대로 까닭과 함께 끝난다", y.status === "failed" && y.result.reason === "no_capacity_timeout" && asked(mini, d).length === 0 && (await task(e.id)).status === "running", y); await clear(); }

  // ── 앞 버전이 띄워 아직 도는 위탁 — 끝날 때까지 지켜본다 ──
  { const done = (t, o) => mini.ws.send(J({ t: "taskdone", taskId: Number(t.id), sessionId: t.session_id, ok: false, exit: 1, summary: "", ...o }));
    const a = await legacy({ on: "mini" }); done(a, { ok: true, exit: 0, summary: "앞 버전의 답", metrics: M(2), sessionId: "box-sang-다른판" }); await tick(); const a0 = (await task(a.id)).status; done(a, { ok: true, exit: 0, summary: "앞 버전의 답", metrics: M(2) }); const x = await over(a);
    chk("C1 ★ 그 컴퓨터가 끝났다고 알리면 그 결과로 닫는다 — 다른 판의 보고는 받지 않는다", a0 === "running" && x.status === "done" && x.result.summary === "앞 버전의 답" && x.result.metrics?.tool_calls === 2 && x.agent_run === null && x.attempt === 1, { a0, x });
    const b = await legacy({ on: "mini", secs: 60 }); await sql(`UPDATE org_task SET started_at = now() - interval '59 seconds' WHERE id=$1`, [b.id]); await tick(); const b0 = (await task(b.id)).status; await sql(`UPDATE org_task SET started_at = now() - interval '61 seconds' WHERE id=$1`, [b.id]); await tick(); const y = await over(b), cut = mini.got.filter((m) => m.op === "kill" && m.args.id === b.session_id);
    chk("C2 ★ 시간 상한을 넘기면 세션을 끊고 닫는다", b0 === "running" && y.status === "failed" && y.error === "timeout(60s)" && cut.length === 1, { b0, y });
    const c = await legacy({ on: "mini" }), kin = await running(); done(kin.t, { ok: true, exit: 0, summary: "아니다", sessionId: kin.p.sessionId }); done(c, { summary: LIMIT.summary, metrics: M(0) }); const z = await over(c);
    chk("C4 ★ 계정의 한도로 끝나도 다음 계정으로 잇지 않는다 — 까닭과 함께 닫는다", z.status === "failed" && z.exit !== 0 && z.result.summary === LIMIT.summary && !z.result.account_moves, z);
    chk("C1' ★ 지금 버전의 판에는 그런 보고가 듣지 않는다", (await task(kin.t.id)).status === "running", await task(kin.t.id)); await clear();
    const d = await legacy({ on: "mini" }); mini.ws.terminate(); await until(async () => { await tick(); return !!(await task(d.id)).node_lost_at; }); const d0 = await task(d.id); await sql(`UPDATE org_task SET node_lost_at = now() - interval '4 seconds' WHERE id=$1`, [d.id]); await tick(); const v = await over(d); await join(mini);
    chk("C3 ★ 컴퓨터가 끊기면 돌아오기를 기다렸다가 닫는다 — 처음부터 다시 돌리지 않는다", d0.status === "running" && v.status === "failed" && v.error === "node-lost(mini)" && v.attempt === 1 && v.agent_run === null, { d0, v });
    const e = await legacy({ on: "mini" }); mini.ws.terminate(); await until(async () => { await tick(); return !!(await task(e.id)).node_lost_at; }); await join(mini); await tick(); const back = await task(e.id);
    chk("C3' ★ 제때 돌아오면 그 판을 다시 지켜보라고 한다", back.status === "running" && back.node_lost_at === null && asked(mini, e).includes("watchTask"), back);
    const dir = path.join(TMP, "here"); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, "stream.jsonl"), `${J({ type: "item.completed", item: { type: "agent_message", text: "중앙의 답" } })}\n`); const f = await legacy({ on: "central", dir }); await tick(); const f0 = (await task(f.id)).status; fs.writeFileSync(path.join(dir, "exit"), "0\n"); await tick(); const g = await over(f);
    chk("C5 셀프호스팅의 중앙 컴퓨터에서 돌던 것은 남긴 파일로 끝을 안다", f0 === "running" && g.status === "done" && g.result.summary === "중앙의 답", { f0, g }); await clear(); }

  { // 미리보기는 위탁 권한·담당과 실행할 컴퓨터를 확인하지만 접수·예약·발송하지 않는다.
    const {runSettingsCapabilities}=await at("capabilities/run-settings.js");
    const user={userId:"sang",email:"sang@example.test",projects:[],scopes:["items","context","memory"],tokenSource:"session"};
    const simulate=(simulation,as=user)=>inT(()=>runSettingsCapabilities.find(c=>c.name==="run_settings_preview").handler(
      {purpose:"delegate",simulation},as,{}));
    const prompt="이 요청의 결과를 한 줄로 정리해 주세요.";
    const input={prompt,harness:"codex",delegate:{node:"mini",timeout_sec:60,subpath:"a/b"}};
    const read=async()=>J([await count("org_task"),await count("org_agent_run"),await count("org_agent_job"),mini.got.length]);
    const before=await read(), offset=mini.got.length;
    const denied=await simulate(input,{...user,scopes:["memory"]}).then(()=>false,e=>e.status===403);
    const busy=await simulate({...input,delegate:{node:"mini",need_cpu:64}});
    const invalid=await simulate({...input,harness:"cursor"});
    const dry=await simulate(input), after=await read();
    chk("위탁 모의 실행은 권한·가용량·미지원 도구를 검사하고 작업과 실행을 만들지 않는다",
      denied && busy.decision.ok===false && invalid.decision.ok===false && dry.decision.ok===true &&
      dry.decision.identity==="member" && dry.decision.settings.length===120 && dry.decision.duplicate===null &&
      !!dry.decision.cost && !!dry.decision.recipient && before===after && !J(dry).includes("rt-acct"),
      {denied,busy:busy.decision.message,invalid:invalid.decision.message,dry:dry.decision.message,before,after,identity:dry.decision.identity,added:mini.got.slice(offset).map(m=>m.op)});
    const {sessionToolNames}=await at("capabilities/operation-catalog.js");
    const own=await inT(()=>sessionToolNames(user,false));
    chk("위탁은 맡긴 사람의 도구를 쓴다. 미리보기도 같은 목록과 근거를 보인다",
      own.length>0 && J(dry.decision.tools)===J([...own].sort()) &&
      dry.decision.tool_sources.every(t=>t.source==="member") && busy.decision.tools.length===0,
      {own:own.length,shown:dry.decision.tools.length});
    const reply=await inT(()=>delegateCapabilities.find(c=>c.name==="delegate_run").handler(
      {prompt,harness:input.harness,...input.delegate,wait:false},user,{}));
    const t=await task(reply.task.id), p=last(mini,t), w=await boot(p), run=await runOf(t);
    const actual=run.segs[0].applied_settings;
    chk("실제 위탁이 받은 문구·실행 위치·60초 제한·적용 판이 모의 실행과 같다",
      dry.text===w.work.prompt && actual.settingsRevision===dry.decision.revision &&
      actual.timeoutSec===60 && t.node_id===input.delegate.node && dry.decision.settings.find(s=>s.key==="node")?.status==="resolved",
      {revision:dry.decision.revision,actual:actual.settingsRevision});
    await end({t,p,w,n:mini},OK); await clear();
  }

  // ── 처음부터 끝까지 ──
  { const t = await give({ prompt: "할 일", subpath: "a/b", timeoutSec: 60 }), p = last(mini, t), r0 = await runOf(t), j0 = await job(p.jobId);
    chk("A1 ★ 접수 기록과 실행이 함께 생기고, 고른 컴퓨터에 판을 부탁한다", t.status === "running" && t.node_id === "mini" && t.session_id === null && t.task_dir === null && t.attempt === 0 && Number(r0.work.delegated) === Number(t.id) && r0.state === "starting" && r0.policy_closed && r0.segs.length === 1 && r0.segs[0].state === "starting" && r0.segs[0].executor === "work", { t, r0 });
    chk("A2 ★ 그 컴퓨터에는 지시도 인자도 자격도 보내지 않는다 — 첫 말의 답으로만 간다", p.prompt === undefined && p.flags === undefined && p.env === undefined && !J(p).includes("할 일") && p.subpath === "a/b" && p.taskId === Number(t.id) && p.report === "https://w1.app.lvly.io" && p.tenantSlug === "w1" && p.borrowed === false && /^box-sang-[0-9a-f]{8}$/.test(p.sessionId), p);
    chk("A3 실행과 작업의 행에도 지시가 없다 — 접수 기록에만 있다", r0.prompt === "" && j0.prompt === "" && !J(r0).includes("할 일") && !J(j0).includes("할 일") && j0.requester === "lively:sang" && j0.node_id === "mini" && j0.status === "starting", { r0, j0 });
    chk("10 ★ 받았다고 한 컴퓨터는 저장소를 받을 동안 기다린다 — 90초에 끊지 않는다", new Date(r0.segs[0].lease_until) - Date.now() > 9 * 60_000, r0.segs[0]);
    await sql(`UPDATE org_task SET started_at = now() - interval '5 minutes' WHERE id=$1`, [t.id]); const dirs = []; for (const d of ["", "w/x", "/w/x\ny", { a: 1 }]) dirs.push(await boot(p, d).catch((e) => e.status));
    chk("A14 작업 폴더의 꼴이 아니면 받지 않는다 — 부트 비밀은 남아 있다", J(dirs) === "[400,400,400,400]", dirs);
    const bad = await boot({ ...p, boot: "x".repeat(64) }).catch((e) => e.status), w = await boot(p, "/w/x/t1"), t1 = await task(t.id), r1 = await runOf(t), j1 = await job(p.jobId);
    chk("A4 ★ 첫 말 — 할 일을 받고, 그때부터 도는 것으로 적는다", bad === 401 && w.work.harness === "codex" && w.work.prompt.endsWith("할 일") && w.work.timeoutMs === 60_000 && w.work.stallMs === 300_000 && w.code.length > 1000 && J(w.work.env) === "{}" && !w.work.codex && !w.work.claude && t1.session_id === p.sessionId && t1.task_dir === "/w/x/t1" && t1.attempt === 1 && r1.state === "running" && r1.segs[0].state === "running" && r1.segs[0].exec_ref === String(p.jobId) && r1.segs[0].lease_until === null && j1.status === "running", { t1, r1, w: { ...w, code: 0 } });
    const g = (await at("agent-runtime/guidance.js")).defaultGuide(true);
    chk("A4a 위탁의 공통·전용 안내가 한 번씩만 들어가고 원문은 별도 보관한다",
      [g.common,g.purposes.delegate].every(s => w.work.prompt.split(s).length === 2) && t1.prompt === "할 일" && !J(r1).includes("할 일"), r1.work);
    chk("A4b 실행과 구간에는 실제 요청자의 신원과 안내 판을 남긴다",
      r1.identity.kind === "member" && r1.identity.memberId === t1.requester && r1.work.opening?.source === "delegate" &&
      r1.work.opening.guide && J(r1.segs[0].identity) === J(r1.identity) && String(r1.segs[0].policy_version) === g.revision, r1.work);
    const ready = await history(t1);
    chk("A4c 실행기에 보낸 설정은 첫 인증을 받기 전까지 수신 이력으로 보이지 않는다",
      r1.segs[0].applied_settings?.kind === "delegated" && !r1.segs[0].applied_settings.received &&
      ready?.segments.length === 1 && !ready.segments[0].settings && !ready.settings, ready);
    chk("A4' 시간 상한은 하네스가 뜬 때부터 잰다 — 저장소를 받는 데 걸린 시간은 세지 않는다", Date.now() - new Date(t1.started_at) < 30_000, t1.started_at);
    chk("A12 ★ 그 판의 라이블리 호출이 이 워크스페이스로 오게 묶는다", (await rows(`SELECT workspace_id FROM gw_session_map WHERE session_id=$1`, [p.sessionId]))[0]?.workspace_id === T1.id);
    chk("A5 부트 비밀은 한 번뿐이다", (await boot(p).catch((e) => e.status)) === 401 && (await task(t.id)).attempt === 1);
    chk("A6 박동 — 살아 있다고 적는다", J(await beat(p, w, {})) === J({ cancel: false }));
    const received = await history(t1);
    chk("A6a 수신한 실행기의 실제 안내 판·시간 제한·하네스가 구간과 실행에 남는다",
      received?.settings?.guideRevision === g.revision && received.settings.timeoutSec === 60 &&
      received.settings.harness === "codex" && received.settings.guideIncluded && received.settings.purpose === "delegate" &&
      received.settings.settingsRevision && J(received.segments[0].settings) === J(received.settings) && !J(received).includes("할 일"), received);
    const x = await end({ t, p, w, n: mini }, { ...OK, conversation: TALK }), r2 = await runOf(t), j2 = await job(p.jobId);
    chk("A7 ★ 결과가 접수 기록에 종전과 같은 모양으로 남고 실행도 닫힌다", x.status === "done" && x.error === null && x.result.summary === "끝" && x.result.exit === 0 && x.result.node === "mini" && x.result.session === p.sessionId && x.result.task_dir === "/w/x/t1" && x.result.metrics?.tool_calls === 3 && r2.state === "done" && r2.ended_at && r2.segs[0].state === "ended" && r2.segs[0].outcome.status === "done" && j2.status === "done", { x, r2 });
    chk("A8 위탁의 실행은 사건을 남기지 않는다 — 답할 자리가 없다", (await rows(`SELECT 1 FROM org_agent_event WHERE run_id=$1`, [r2.id])).length === 0);
    await sweep(); chk("27 ★ 잘 끝난 판은 닫는다", stops(mini).includes(p.sessionId) && (await job(p.jobId)).reaped);
    chk("21 ★ 끝난 판이 또 말하면 받지 않는다 — 접수 기록은 그대로다", (await report(p, w, { exit: 1, summary: "또" }).catch((e) => e.status)) === 410 && (await task(t.id)).status === "done");
    chk("19c ★ 취소하는 사이 끝난 위탁은 끝난 채다", !(await inT(() => tasks.markCanceled(t.id))) && (await task(t.id)).status === "done"); }

  // ── 실패 · 시간 상한 · 무출력 ──
  { const r = await running(), x = await end(r, { exit: 2, summary: "빌드가 깨졌다", error: "exit 2", metrics: M(4) }); await sweep(); const run = await runOf(r.t);
    chk("27' ★ 실패한 판의 세션은 남긴다 — 사람이 열어 볼 수 있다", x.status === "failed" && x.error === "exit 2" && x.result.exit === 2 && run.state === "failed" && run.segs[0].outcome.status === "failed" && !stops(mini).includes(r.p.sessionId) && (await job(r.p.jobId)).reaped, { x, run });
    const b = await running({ timeoutSec: 21600 }), y = await end(b, { exit: 143, stop: "timeout", summary: "여기까지", metrics: M(9) });
    chk("15 ★ 시간 상한에 끊긴 판은 다시 돌리지 않는다. 그때까지의 요약은 남는다", b.w.work.timeoutMs === 6 * H && y.status === "failed" && y.error === "timeout(21600s)" && y.result.summary === "여기까지" && y.result.exit === null, y);
    const q = await running(), v = await end(q, { ...LIMIT, exit: 143, stop: "timeout" }); chk("15' ★ 시간 상한에 끊긴 판의 요약에 한도라는 말이 있어도 다음 계정으로 잇지 않는다", v.status === "failed" && !v.result.account_moves && v.error === "timeout(3600s)", v);
    process.env.LIVELY_TASK_STALL_MS = "0"; await reread(); const c = await running(); delete process.env.LIVELY_TASK_STALL_MS; await reread(); const z = await end(c, { exit: 143, stop: "stall", summary: "" });
    chk("16 무출력 상한은 설정을 따르고(0 이면 보지 않는다), 끊기면 까닭을 적는다", c.w.work.stallMs === 0 && z.status === "failed" && /^무출력 stall/.test(z.error) && !/LIVELY_TASK_STALL_MS/.test(z.error), z); await clear(); }

  // ── 5 · 6 · 8 · 9 자리 ──
  { const a = await running(), b = await running(), c = await running(), d = await give();
    chk("5 ★ 자리가 다 찼으면 줄을 서고 까닭이 남는다", d.status === "queued" && !d.said.assigned && d.said.code === "capacity" && works(mini, d.id).length === 0 && (await runOf(d)).state === "queued", d);
    await tick(); chk("5' 까닭이 접수 기록에 있다", /만석/.test((await task(d.id)).result?.last_assign?.reason ?? ""), await task(d.id));
    await end(a, OK); await tick(); chk("5'' ★ 앞의 것이 끝나면 시작한다", (await task(d.id)).status === "running" && works(mini, d.id).length === 1); await clear();
    const many = await Promise.all(Array.from({ length: 20 }, () => create())); await Promise.all(many.map((t) => inT(() => sched.tryAssignNow(t)))); const now = await Promise.all(many.map((t) => task(t.id)));
    chk("6 ★ 스무 건을 함께 접수해도 자리만큼만 시작한다", now.filter((t) => t.status === "running").length === 3 && now.filter((t) => t.status === "queued").length === 17, now.map((t) => t.status)); await clear();
    await sql(`INSERT INTO org_session_agent(session_id, member_id, agent_key) VALUES ('box-s1', 'won', 'scout')`); const s = await create({ by: "won", node: "wons", requesterSession: "box-s1", agentKey: "scout", prompt: "시장 조사" }); await inT(() => sched.tryAssignNow(s)); const sw = await boot(last(wons, s));
    chk("A13 ★ 시킨 세션에 붙인 에이전트로 일한다 — 그 글이 지시 앞에 가고 판의 세션에도 붙는다", s.agent_key === "scout" && /«조사»\(scout\)/.test(sw.work.prompt) && sw.work.prompt.endsWith("시장 조사") && (await rows(`SELECT agent_key FROM org_session_agent WHERE session_id=$1`, [last(wons, s).sessionId]))[0]?.agent_key === "scout", { s, p: sw.work.prompt }); await clear();
    // 첫 인사 전에 담당이 바뀌면 새 실행기에 업무나 로그인을 줄 수 없다.
    const pending = await give({ by: "won", node: "wons", requesterSession: "box-s1", agentKey: "scout", agentBinding: "session" });
    const first = last(wons, pending);
    await sql(`UPDATE org_session_agent SET agent_key='liv' WHERE session_id='box-s1' AND member_id='won'`);
    const denied = await boot(first).then(() => 200, e => e.status);
    const blocked = await settled({ t: pending });
    chk("A13b 배정과 첫 인사 사이에 담당이 바뀌면 시작하지 않는다",
      pending.agent_binding === "session" && denied === 410 && blocked.status === "failed" && blocked.result?.reason === "stopped" &&
      blocked.attempt === 0 && !(await rows(`SELECT 1 FROM org_session_agent WHERE session_id=$1`, [first.sessionId])).length,
      { denied, status: blocked.status, attempt: blocked.attempt });
    await clear();
    await legacy({ on: "mini" }); await legacy({ on: "mini" }); const e = await give(), f = await give();
    chk("31 ★ 앞 버전이 띄워 아직 도는 위탁과 자리를 함께 센다", e.status === "running" && f.status === "queued" && works(mini, e.id).length === 1 && works(mini, f.id).length === 0, [e, f].map((t) => t.status)); await clear();
    const call = (name, input, who = "sang") => inT(() => delegateCapabilities.find((x) => x.name === name).handler(input, { userId: who, scopes: ["items", "context"] }, {}));
    const g = [await running(), await running(), await running()], n0 = await count("org_task"), h = await call("delegate_run", { prompt: "p", harness: "codex", node: "mini", queue: false }), made = (await rows(`SELECT * FROM org_task ORDER BY id DESC LIMIT 1`))[0]; await tick();
    chk("8 ★ 줄을 서지 않는 위탁은 자리가 없으면 까닭과 함께 취소된다 — 실행도 닫힌다", h.no_capacity === true && /만석/.test(h.reason) && (await count("org_task")) === n0 + 1 && made.status === "canceled" && (await runOf(made)).state === "cancelled" && works(mini, made.id).length === 0, { h, made }); await clear(); void g;
    const i = await give({ node: "old" }); chk("9 ★ 새 연산을 모르는 옛 컴퓨터에는 보내지 않고 그렇게 말한다", i.status === "queued" && /오래되어/.test(i.said.reason) && works(old, i.id).length === 0 && works(mini, i.id).length === 0, i.said);
    const k = await give({ node: "꺼진것" }); chk("9' 꺼진 컴퓨터를 지정했으면 다른 컴퓨터로 가지 않는다", k.status === "queued" && !/오래되어/.test(k.said.reason) && works(mini, k.id).length === 0, k.said); await clear();
    const z = await legacy({ on: "mini" }), z1 = await inT(async () => live.startDelegated(await create(), { id: "mini", central: false, capacity: 1, running: 0, harnesses: ["codex"], caps: OPS, res: null }, null));
    chk("36' ★ 고른 뒤 다른 위탁이 먼저 자리를 가져갔으면 물러난다 — 앞 버전이 띄운 것도 센다", z.agent_run === null && !z1.assigned && z1.code === "capacity", { z, z1 }); await clear();
    const m = await create(), pick = { id: "mini", central: false, capacity: 5, running: 5, harnesses: ["codex"], caps: OPS, res: null };
    const full = await inT(() => live.startDelegated(m, pick, null)), room = await inT(() => live.startDelegated(m, { ...pick, running: 4 }, null));
    chk("36 ★ 다른 워크스페이스가 그 컴퓨터에서 돌리는 것까지 세어 자리를 잡는다", !full.assigned && full.code === "capacity" && room.assigned, { full, room });
    chk("33 이미 띄운 위탁을 또 띄우지 않는다", J(await inT(() => live.startDelegated(m, { ...pick, running: 0 }, null))).includes("in_flight") && works(mini, m.id).length === 1); await clear(); }

  // ── 7 대기 상한 ──
  { const a = await create({ node: "없음" }), b = await create({ node: "없음" }); await sql(`UPDATE org_task SET created_at = now() - interval '9 minutes 50 seconds' WHERE id=$1`, [a.id]); await sql(`UPDATE org_task SET created_at = now() - interval '10 minutes 1 second' WHERE id=$1`, [b.id]); await tick(); await tick();
    const x = await task(a.id), y = await task(b.id); chk("7 ★ 10분을 넘긴 것만 까닭과 함께 끝난다 — 실행도 닫힌다", x.status === "queued" && y.status === "failed" && y.result.reason === "no_capacity_timeout" && (await runOf(b)).state === "failed" && (await runOf(a)).state === "queued", { x, y }); await clear();
    //  줄을 읽은 뒤 다른 게이트웨이가 띄웠다 — 앞의 것을 띄우는 사이 뒤의 것이 돌기 시작한다.
    const c = await create(), d = await create({ node: "없음" }); await sql(`UPDATE org_task SET created_at = now() - interval '11 minutes' WHERE id=$1`, [d.id]); mini.onWork = async () => { await sql(`UPDATE org_task SET status='running', node_id='mini' WHERE id=$1`, [d.id]); }; await tick(); mini.onWork = null;
    chk("7'' ★ 줄을 읽은 뒤 다른 게이트웨이가 띄운 위탁은 닫지 않는다", works(mini, c.id).length === 1 && (await task(d.id)).status === "running", await task(d.id)); await clear(); }

  // ── 11 · 18 못 띄움 ──
  { const fail = (p, status, message) => inT(() => svc.onBootFailed(p.jobId, p.boot, { stage: "prepare", status, message }, deps));
    const a = await give(), p = last(mini, a); await fail(p, 401, "저장소 인증 실패"); const x = await settled({ t: a }), xr = await runOf(a);
    chk("11 ★ 자격 탓에 저장소를 받지 못했으면 다시 하지 않는다", x.status === "failed" && x.result.reason === "start_failed" && x.error === "저장소 인증 실패" && xr.state === "failed" && x.attempt === 0, x);
    const cron = await inT(() => enqueueHeadlessTask({ prompt: "p", requester: "sang", jobId: "keeper", harness: "codex", nodePref: "mini" })), ct = await task(cron.summary.task_id); await fail(last(mini, ct), 401, "remote: Invalid username or token. Authentication failed"); await settled({ t: ct });
    chk("11' ★ 저장소의 401 을 AI 로그인 실패로 읽어 정기 작업을 끄지 않는다", (await rows(`SELECT enabled FROM org_cron WHERE id='keeper'`))[0].enabled === true);
    const b = await give(), q = last(mini, b); await fail(q, 502, "저장소를 받지 못했다"); await settled({ t: b }); const y = await task(b.id), yr = await runOf(b); await tick(); const y1 = await task(b.id);
    chk("18 ★ 못 띄운 것은 시도 수를 쓰지 않고, 간격을 두고 다시 선다", y.status === "queued" && y.attempt === 0 && y.max_attempts === 2 && y.result.relaunch.n === 1 && /받지 못했다/.test(y.result.last_assign?.reason) && yr.state === "queued" && yr.segs[0].state === "ended" && y1.status === "queued" && works(mini, b.id).length === 1, { y, y1 });
    chk("18' 간격은 15초부터다", Math.abs(Date.parse(y.result.relaunch.next) - Date.now() - 15_000) < 5_000, y.result.relaunch);
    const due = () => sql(`UPDATE org_task SET result = jsonb_set(result, '{relaunch,next}', to_jsonb((now() - interval '1 second')::text)) WHERE id=$1`, [b.id]);
    await due(); await tick(); const q2 = last(mini, b); await fail(q2, 0, "tmux 가 없다"); await until(async () => (await task(b.id)).status === "queued"); const y2 = await task(b.id);
    chk("18'' ★ 때가 되면 다시 띄운다. 잇따라 못 띄우면 간격이 는다", q2.jobId !== q.jobId && y2.result.relaunch.n === 2 && Date.parse(y2.result.relaunch.next) - Date.now() > 20_000 && (await runOf(b)).segs.length === 2, y2);
    await due(); await tick(); await boot(last(mini, b)); await hush(b); await sweep(); await until(async () => (await task(b.id)).status === "queued"); const y4 = await task(b.id); chk("18b 한 번 뜬 뒤에는 잇따라 못 띄운 수를 처음부터 센다", y4.attempt === 1 && !y4.result.relaunch, y4.result); await tick(); await fail(last(mini, b), 0, "tmux 가 없다"); await until(async () => (await task(b.id)).status === "queued"); chk("18b'", (await task(b.id)).result.relaunch.n === 1);
    await sql(`UPDATE org_task SET result = jsonb_set(result, '{requeued_at}', to_jsonb((now() - interval '11 minutes')::text)) WHERE id=$1`, [b.id]); await tick(); await tick(); const y3 = await task(b.id);
    chk("18‴ 10분이 지나면 마지막 까닭과 함께 끝난다", y3.status === "failed" && /tmux 가 없다/.test(y3.error) && (await runOf(b)).state === "failed", y3);
    mini.onWork = () => ({ error: "디스크가 가득 찼다" }); const c = await give(); mini.onWork = null; await until(async () => (await task(c.id)).result?.relaunch); const z = await task(c.id);
    chk("18⁗ ★ 컴퓨터가 거절하면 그 자리에서 줄로 돌아간다", !c.said.assigned && c.said.code === "spawn_error" && /디스크가 가득/.test(c.said.reason) && z.status === "queued" && z.attempt === 0 && (await job(last(mini, c).jobId)).status === "failed", { said: c.said, z });
    const key = `sk-ant-oat01-${"Z".repeat(90)}`; mini.onWork = (m) => ({ error: `git clone https://x-access-token:ghp_${"Q".repeat(36)}@github.com/a/b 실패 ${m.args.boot} ${key}` }); const s = await give(); mini.onWork = null; await until(async () => (await task(s.id)).result?.relaunch); const seen = J([s.said, await task(s.id), await runOf(s), await job(last(mini, s).jobId)]);
    chk("S5 ★ 컴퓨터가 알린 까닭에 실린 비밀은 어디에도 남지 않는다", /실패/.test(seen) && !seen.includes("ghp_Q") && !seen.includes(last(mini, s).boot) && !seen.includes(key), seen);
    mini.onWork = () => { setImmediate(() => mini.ws.terminate()); return {}; }; const d = await give(); mini.onWork = null; const w0 = await runOf(d);
    chk("17a ★ 보냈는데 답을 못 들었으면 띄우고 있을 수 있다 — 첫 말을 기다린다", d.said.assigned === true && d.status === "running" && new Date(w0.segs[0].lease_until) - Date.now() < 91_000, { said: d.said, seg: w0.segs[0] });
    await join(mini); await tick(); const keep = (await task(d.id)).status; await sql(`UPDATE org_agent_run_segment SET lease_until = now() - interval '1 second' WHERE run_id=$1 AND state='starting'`, [w0.id]); await tick(); await until(async () => (await task(d.id)).status === "queued"); const v = await task(d.id);
    chk("18a ★ 끝내 첫 말이 없으면 줄로 돌아간다 — 그 판이 뒤늦게 물으면 받지 않는다", keep === "running" && v.status === "queued" && v.attempt === 0 && v.result.relaunch.n === 1 && (await boot(last(mini, d)).catch((e) => e.status)) >= 400 && (await task(d.id)).status === "queued", v); await clear();
    //  그 컴퓨터가 받았다고 한 뒤 11분째 첫 말이 없다 — 저장소를 받다가 꺼졌다.
    const e = await give(), stuck = async (to) => { await sql(`UPDATE org_task SET created_at = now() - interval '12 minutes', started_at = now() - interval '11 minutes' WHERE id=$1`, [e.id]); await sql(`UPDATE org_agent_run_segment SET lease_until = now() - interval '1 second' WHERE run_id=$1 AND state='starting'`, [e.agent_run]); await tick(); await until(async () => (await task(e.id)).status === to); return task(e.id); };
    const e1 = await stuck("queued"); await sql(`UPDATE org_task SET result = jsonb_set(result, '{relaunch,next}', to_jsonb((now() - interval '1 second')::text)) WHERE id=$1`, [e.id]); await tick(); const e2 = await task(e.id);
    chk("18c ★ 저장소를 받는 데 10분을 넘겨도 다시 띄운다 — 띄우는 데 쓴 시간은 대기 상한에 넣지 않는다", e1.status === "queued" && e2.status === "running" && works(mini, e.id).length === 2, { e1, e2 });
    const e3 = await stuck("failed"); chk("18d ★ 그렇게 20분을 쓰면 더 띄우지 않고 까닭을 적어 닫는다", e3.status === "failed" && e3.result.reason === "start_failed" && /시작되지 않았습니다.*2번/.test(e3.error) && e3.attempt === 0 && (await runOf(e)).state === "failed", e3); await clear(); }

  // ── 17 답이 끊김 ──
  { const r = await running(); await hush(r.t); await sweep(); const x = await settled(r), sent = works(mini, r.t.id).length, run = await runOf(r.t);
    chk("17 ★ 90초 넘게 답이 없으면 처음부터 다시 돈다", x.status === "queued" && x.session_id === null && x.result.orphan_session?.session === r.p.sessionId && sent === 1 && run.state === "queued", { x, run });
    const b = await again(r); chk("17' ★ 되살아난 옛 판은 410 을 받고 끝난다", b.t.status === "running" && b.t.attempt === 2 && (await beat(r.p, r.w).catch((e) => e.status)) === 410 && (await report(r.p, r.w, OK).catch((e) => e.status)) === 410 && (await task(r.t.id)).status === "running", b.t);
    await hush(r.t); await sweep(); const y = await settled(b); chk("17'' ★ 두 번째도 끊기면 실패다", y.status === "failed" && y.error === "node-lost(mini)" && (await runOf(r.t)).state === "failed", y); await clear(); }

  // ── 실행 목록 — 위탁은 위탁의 번호(node:)로만 보이고 멈춘다. 그 뒤에 있는 실행을 대화처럼 멈추면 접수 기록만 열린 채 남는다 ──
  { const r = await running(), { runsCapabilities } = await at("capabilities/runs.js"), run = Number(r.t.agent_run), stop = await inT(() => runsCapabilities.find((c) => c.name === "run_cancel").handler({ ref: `conversation:r${run}` }, { userId: "won", scopes: ["items", "context", "memory", "admin", "runtime"] })).then(() => 200, (e) => e.status);
    const { seenRuns } = await at("agent-runtime/store.js"), seen = await inT(() => seenRuns("sang", { admin: true, open: false, limit: 100 })); chk("L1 ★ 위탁의 실행은 대화 목록에 없고 그 번호로 멈출 수도 없다", run > 0 && stop === 404 && seen.length === 0 && (await task(r.t.id)).status === "running" && (await runOf(r.t)).cancel_requested_at === null, { stop, seen: seen.length }); await end(r, OK); await clear(); }

  // ── S25 · S26 셀프호스팅의 정리 업무 — 중앙 샌드박스가 없는 곳. 중앙 샌드박스의 것은 delegated-sandbox.pg-test 가 본다 ──
  { const duty = (o = {}) => running({ by: "won", node: "wons", harness: "claude", execProfile: "context", requesterSession: "cron:keeper#a", ...o }, wons);
    const a = await duty({ runRules: { harnessArgs: { claude: ["--strict-mcp-config"] } } }), dirs = await inT(() => tasks.openTaskDirsOn("wons")), x = await end(a, OK), run = await runOf(a.t);
    chk("S25 ★ 정리 업무도 위탁과 같은 길로 간다 — 적어 둔 실행 인자가 판까지 가고, 접수 기록 하나에 실행 하나가 남는다", Number(a.t.agent_run) > 0 && a.w.work.flags.includes("--strict-mcp-config") && x.status === "done" && x.result.summary === "끝" && run.state === "done" && run.requester.trigger === "schedule", { a: a.t, x });
    chk("S26 ★ 그 컴퓨터의 저장소를 정리할 때 도는 정리 업무의 폴더도 알려 준다", J(dirs) === J([a.t.task_dir]) && J(await inT(() => tasks.openTaskDirsOn("wons"))) === "[]", dirs);
    const b = await duty(); await sql(`UPDATE org_agent_job SET last_tick_at = now() - interval '91 seconds', started_at = now() - interval '91 seconds' WHERE id=$1`, [b.p.jobId]); await sweep(); const y = await settled(b);
    chk("S25' ★ 답이 끊긴 정리 업무는 처음부터 다시 돌리지 않는다 — 이미 만든 지식을 또 만든다", y.status === "failed" && y.error === "node-lost(wons)" && y.attempt === 1 && works(wons, b.t.id).length === 1 && (await runOf(b.t)).state === "failed", y); await clear(); }

  // ── 19 · 30 취소 ──
  { const call = (name, input, who = "sang") => inT(() => delegateCapabilities.find((x) => x.name === name).handler(input, { userId: who, scopes: ["items", "context"] }, {}));
    const a = await create({ node: "없음" }); await call("delegate_cancel", { id: Number(a.id) }); chk("19 기다리는 위탁을 취소하면 실행도 닫힌다", (await task(a.id)).status === "canceled" && (await runOf(a)).state === "cancelled");
    const b = await give(), bp = last(mini, b); await call("delegate_cancel", { id: Number(b.id) }); const bj = await job(bp.jobId);
    chk("19' ★ 자리를 준비하는 위탁을 취소하면 곧바로 끝나고, 그 판은 시작하지 못한다", (await task(b.id)).status === "canceled" && bj.status === "canceled" && (await until(async () => (await runOf(b)).state === "cancelled")) && (await boot(bp).catch((e) => e.status)) >= 400 && (await until(() => stops(mini).includes(bp.sessionId))), bj);
    const c = await running(); await call("delegate_cancel", { id: Number(c.t.id) }); const said = await beat(c.p, c.w); chk("19'' ★ 도는 위탁을 취소하면 다음 박동에 멈추라고 전한다", (await task(c.t.id)).status === "canceled" && said.cancel === true, said);
    await report(c.p, c.w, { exit: 143, stop: "canceled" }); await until(async () => (await runOf(c.t)).state === "cancelled"); chk("19‴ 멈춘 판이 끝나면 실행이 닫힌다 — 취소된 채로 남는다", (await runOf(c.t)).state === "cancelled" && (await task(c.t.id)).status === "canceled" && (await job(c.p.jobId)).status === "canceled");
    chk("19⁗ 끝난 위탁은 취소할 수 없다", (await call("delegate_cancel", { id: Number(c.t.id) }).catch((e) => e.status)) === 409);
    const q0 = await legacy(), q1 = await legacy({ on: "mini" }); await call("delegate_cancel", { id: Number(q0.id) }); await call("delegate_cancel", { id: Number(q1.id) }); await tick();
    chk("19e ★ 앞 버전의 위탁도 취소된다 — 줄에 있던 것은 보내지 않고, 돌던 것은 그 세션을 끊는다", (await task(q0.id)).status === "canceled" && (await task(q0.id)).agent_run === null && asked(mini, q0).length === 0 && (await task(q1.id)).status === "canceled" && mini.got.some((m) => m.op === "kill" && m.args.id === q1.session_id), await task(q1.id));
    chk("19a 남의 위탁은 취소할 수 없다", (await call("delegate_cancel", { id: Number((await create({ node: "없음" })).id) }, "kim").catch((e) => e.status)) === 403);
    const d = await running(); await sql(`UPDATE org_task SET status='canceled', finished_at=now() WHERE id=$1`, [d.t.id]); await tick(); const heard = await beat(d.p, d.w);
    chk("30 ★ 다른 코드가 접수 기록만 닫아도 판을 멈춘다", heard.cancel === true && (await job(d.p.jobId)).cancel_reason === null, heard); await report(d.p, d.w, OK); await until(async () => !!(await runOf(d.t)).ended_at);
    chk("30' ★ 그 사이 잘 끝났어도 취소된 것은 취소된 채다", (await task(d.t.id)).status === "canceled" && (await runOf(d.t)).state === "cancelled"); await clear(); }

  // ── 12 · 13 · 14 다음 계정 ──
  await codexIn("sang", chatgpt("acct-sang")); await inT(() => manage.shareAccount("sang", "login:openai:sang"));
  // 두 번째 실행기에서 계정을 확인하는 도중에만 담당 또는 구성원 상태를 바꾼다.
  for (const changeAgent of [true, false]) {
    const session = "box-lease-test";
    if (changeAgent) await sql(`INSERT INTO org_session_agent(session_id, member_id, agent_key) VALUES ($1, 'sang', 'liv')`, [session]);
    const r = await running(changeAgent ? { requesterSession: session, agentKey: "liv", agentBinding: "session" } : {});
    if (changeAgent) chk("A13a 담당을 지정한 위탁은 그 담당으로 시작한다",
      r.t.agent_binding === "session" && (await rows(`SELECT agent_key FROM org_session_agent WHERE session_id=$1`, [r.p.sessionId]))[0]?.agent_key === "liv");
    await end(r, LIMIT);
    await tick();
    const p = last(mini, r.t), lease = logins.lease;
    let changed = false;
    try {
      logins.lease = async (...args) => {
        const next = await lease(...args);
        if (changeAgent) await sql(`UPDATE org_session_agent SET agent_key='scout' WHERE session_id=$1 AND member_id='sang'`, [session]);
        else await inT(() => upsertMember({ id: "sang", state: "inactive" }, "pgt"));
        changed = true;
        return next;
      };
      const code = await boot(p).then(() => 200, e => e.status);
      const t = code === 410 ? await settled(r) : await task(r.t.id);
      chk(changeAgent ? "A13c 새 계정을 확인하는 사이 담당이 바뀌면 다음 판에 지시를 주지 않는다"
        : "A13d 새 계정을 확인하는 사이 요청자가 비활성이 되면 다음 판에 지시를 주지 않는다",
        p.jobId !== r.p.jobId && changed && code === 410 && t.status === "failed" && t.result?.reason === "stopped" &&
        t.attempt === 1 && !(await rows(`SELECT 1 FROM org_session_agent WHERE session_id=$1`, [p.sessionId])).length,
        { changed, code, status: t.status, attempt: t.attempt });
    } finally {
      logins.lease = lease;
      if (changeAgent) await sql(`DELETE FROM org_session_agent WHERE session_id=$1 AND member_id='sang'`, [session]);
      else await inT(() => upsertMember({ id: "sang", state: "active" }, "pgt"));
      await clear(); await free();
    }
  }
  { const r = await running(), x = await end(r, LIMIT), run = await runOf(r.t);
    chk("12 ★ 한도로 아무것도 못 하고 끝나면 같은 컴퓨터에서 다음 계정으로 잇는다 — 위탁은 하나다", x.status === "queued" && x.result.account_moves?.length === 1 && x.result.retry_on === "mini" && run.state === "resuming" && !run.ended_at, { x, run });
    const b = await again(r), file = b.w.work.codex; chk("12' ★ 다음 계정의 접근 토큰은 첫 말의 답으로만 간다 — 갱신 토큰은 나가지 않는다", b.t.ai_account === "login:openai:sang" && b.t.attempt === 2 && J(b.w.work.env) === "{}" && JSON.parse(file.login).tokens.account_id === "acct-sang" && !file.login.includes("rt-") && b.w.work.flags.join(" ").includes('cli_auth_credentials_store="file"') && b.p.borrowed === false && !J(b.p).includes("acct-sang"), { t: b.t, flags: b.w.work.flags });
    const flags = b.w.work.flags;
    chk("12″ 계정을 바꾼 Codex는 파일에만 로그인하고 앱 연결을 끈다", ['cli_auth_credentials_store="file"', 'features.apps=false'].every(v => flags[flags.indexOf(v) - 1] === "-c"), flags);
    const run2 = await runOf(r.t); chk("12'' 어느 계정으로 왜 돌았는지 구간에 남는다", run2.segs.length === 2 && run2.segs[1].why === "continue" && run2.segs[1].account?.account?.id === "sang", run2.segs[1]);
    const switching=await history(b.t);
    chk("12a 다음 계정이 수신하기 전에는 직전 구간의 설정을 복사하지 않는다", switching?.segments[0].settings?.harness === "codex" &&
      !switching.segments[1].settings && !switching.settings, switching);
    await sweep(); chk("27'' 넘어간 위탁의 앞 판은 닫는다", stops(mini).includes(r.p.sessionId) && !stops(mini).includes(b.p.sessionId));
    const y = await end(b, OK);
    const switched=await history(b.t);
    chk("12b 박동 전 종료와 계정 전환도 해당 구간에만 수신 기록이 남고 계정 번호는 내보내지 않는다",
      switched?.segments.length === 2 && switched.segments.every(s => s.settings?.settingsRevision) &&
      switched.segments[1].account === "login" && !J(switched).includes("acct-sang") && !J(switched).includes("login:openai:sang"), switched);
    chk("12‴ ★ 이어 간 판이 끝나면 넘어간 까닭이 남는다", y.status === "done" && y.result.account_moves.length === 1 && y.result.account_from && y.ai_account === "login:openai:sang", y.result); await free(); }
  { const r = await running({ prompt: "고칠 것" }), x = await end(r, { exit: 1, summary: "반쯤 했다", said: LIMIT.summary, conversation: TALK, metrics: M(12) }), b = await again(r);
    chk("13 ★ 일하다 한도에 끊겼으면 이어서 하라는 안내를 지시 앞에 붙여 새 대화로 돈다", x.status === "queued" && x.result.account_moves[0].midway && b.w.work.prompt.endsWith("고칠 것") && b.w.work.prompt.length > "고칠 것".length + 50 && b.w.work.prompt.includes(TALK) && b.t.prompt === "고칠 것", b.w.work.prompt); await end(b, OK); await free();
    const c = await running(); await end(c, LIMIT); const d = await again(c), z = await end(d, LIMIT);
    chk("14 ★ 이을 계정이 없으면 마지막 까닭으로 실패다", z.status === "failed" && z.result.account_moves.length === 1 && /이어서 쓸 다른 AI 계정이 없습니다/.test(z.error) && (await runOf(c.t)).state === "failed", z); await free();
    await claudeIn("sang", 2); const e = await running(); await sql(`UPDATE org_task SET result = $2::jsonb WHERE id=$1`, [e.t.id, J({ account_moves: Array.from({ length: 4 }, () => ({ code: "limit", said: "한도", at: new Date().toISOString() })) })]); const v = await end(e, LIMIT);
    chk("14' ★ 네 번 넘겼으면 다섯 번째는 없다", v.status === "failed" && v.result.account_moves.length === 4, v); await free(); }
  { await inT(() => store.assignAccount(itemsPool, acct("sang", "openai"), { agentKey: "scout", owner: "sang", ref: null })); const r = await running({ execProfile: "context", agentKey: "scout", requesterSession: "cron:keeper#b" }); await end(r, { exit: 1, summary: "반쯤 했다", said: LIMIT.summary, metrics: M(3) }); const b = await again(r), x = await end(b, OK);
    chk("S25'' ★ 셀프호스팅의 정리 업무는 정해 둔 사람의 자격으로 시작하고, 한도에 닿으면 맡은 에이전트에 할당된 계정부터 잇는다 — 일하다 끊긴 것도 위탁처럼 잇는다", r.t.ai_account === null && b.t.ai_account === "login:openai:sang" && b.t.result.account_from === "assigned" && b.w.work.prompt.length > r.w.work.prompt.length && x.status === "done" && x.result.account_moves.length === 1 && x.result.account_moves[0].midway && (await runOf(r.t)).segs.length === 2, { r: r.t, b: b.t, x }); await inT(() => store.unassignAccount(itemsPool, acct("sang", "openai"), "scout")); await free(); }
  { const r = await running(); await end(r, LIMIT); await sql(`UPDATE org_task SET created_at = now() - interval '1 hour' WHERE id=$1`, [r.t.id]); const b = await again(r); chk("7' 계정을 넘긴 직후에는 그때부터 잰다", b.t.status === "running", b.t);
    await clear(); }

  { const r = await running(); await end(r, LIMIT); await free(); const b = await again(r); await hush(b.t); await sweep(); const x = await settled(b);
    chk("17‴ ★ 다음 계정으로 돌다 컴퓨터를 잃으면 처음부터다 — 넘어간 기록과 고른 계정을 비운다", b.t.ai_account !== null && x.status === "queued" && x.ai_account === null && !x.result.account_moves && !x.result.retry_on, x); await clear();
    const c = await running(); await end(c, LIMIT); await free(); await tick(); const p = last(mini, c.t), lease = logins.lease; logins.lease = async () => ({ state: "pending" }); const wait = await boot(p).catch((e) => e.status), mid = await task(c.t.id); logins.lease = lease; const w = await boot(p);
    chk("A15 ★ 토큰을 새로 받는 중이면 잠시 뒤 다시 묻게 한다 — 부트 비밀을 쓰지 않아 다시 물으면 시작한다", p.jobId !== c.p.jobId && wait === 503 && mid.status === "running" && mid.session_id === null && !!w.work.codex, { wait, mid }); await clear(); }

  // ── 28 토큰 갈기 ──
  { await claudeIn("kim", 1); await inT(() => manage.shareAccount("sang", "login:anthropic:sang")); const CL = { exit: 1, summary: `You've hit your weekly limit · resets ${new Date(Date.now() + 40 * H).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", timeZone: "UTC" })} (UTC)`, metrics: M(0) };
    const r = await running({ by: "kim", harness: "claude" }); chk("A9 ★ 시킨 사람이 등록해 둔 Claude 토큰은 첫 말의 답으로만 간다", r.p.borrowed === true && r.w.work.claude.token === tok(1) && r.w.work.claude.until === null && J(r.w.work.env).includes("sk-ant") === false && !J(r.p).includes("sk-ant"), r.w.work.claude);
    chk("28 첫 판의 토큰은 갈지 않는다 — 시킨 사람이 등록해 둔 것이다", J(await beat(r.p, r.w, { renew: true })) === J({ cancel: false }));
    await end(r, CL); const b = await again(r); chk("28' 남의 계정으로 도는 동안 그 계정에 연결해 둔 앱은 뜨지 않는다", b.t.ai_account === "login:anthropic:sang" && b.w.work.claude.token === tok(2) && b.w.work.env.ENABLE_CLAUDEAI_MCP_SERVERS === "false", { t: b.t, env: b.w.work.env });
    const next = await beat(b.p, b.w, { renew: true }); chk("28'' ★ 도는 판이 청하면 같은 계정의 토큰을 다시 준다", next.token === tok(2) && !next.token_gone, next);
    //  다시 뜨는 사이 그 계정의 승격이 풀렸다 — 다른 계정을 고르게 줄로 돌아간다.
    const c = await running({ by: "kim", harness: "claude" }); await end(c, CL); await block(acct("sang"), null); await tick(); const p = last(mini, c.t); await inT(() => manage.unshareAccount("sang", "login:anthropic:sang")); const code = await boot(p).then(() => "떴다", (e) => e.status); await until(async () => (await task(c.t.id)).status === "queued"); const v = await task(c.t.id);
    chk("12⁗ ★ 자리를 준비하는 사이 그 계정을 쓸 수 없게 됐으면 토큰을 주지 않고 다시 고른다", p.jobId !== c.p.jobId && code === 410 && v.status === "queued" && v.ai_account === null && v.result.account_moves.length === 1 && v.result.last_assign.code === "no_credential", { code, v });
    chk("28‴ ★ 그 계정의 승격이 풀렸으면 더 주지 않고 그렇게 말한다", (await beat(b.p, b.w, { renew: true })).token_gone === true);
    const leaked = J(await rows(`SELECT to_jsonb(t) AS t FROM org_task t`)) + J(await rows(`SELECT to_jsonb(j) - 'mcp_token_hash' AS j FROM org_agent_job j`)) + J(await rows(`SELECT to_jsonb(r) AS r FROM org_agent_run r`)) + J(await rows(`SELECT to_jsonb(s) AS s FROM org_agent_run_segment s`)); chk("S1 ★ 어느 행에도 토큰이 없다", !/sk-ant-oat|refresh_token|access_token/.test(leaked)); await clear(); }

  // ── 자리를 준비하는 사이 바뀐 것 ──
  { await claudeIn("kim", 1);
    const r = await give({ by: "kim", harness: "claude" }), p = last(mini, r); await inT(async () => { const s = await at("org/credentials/member-secret-store.js"); await s.deleteMemberSecret(s.memberOwner("kim"), "claude_setup_token", ""); }); const code = await boot(p).catch((e) => e.status); await until(async () => (await task(r.id)).status === "queued");
    chk("A10 ★ 자격이 사라진 사이 남의 공유 컴퓨터에서 그 컴퓨터 주인의 로그인으로 돌지 않는다", code === 410 && (await task(r.id)).status === "queued" && (await task(r.id)).session_id === null, { code, t: await task(r.id) }); await clear();
    const o = await give({ by: "sang" }); await inT(() => upsertMember({ id: "sang", state: "inactive" }, "pgt")); const c2 = await boot(last(mini, o)).catch((e) => e.status); await until(async () => (await task(o.id)).status !== "running"); const v = await task(o.id);
    chk("25 ★ 시킨 사람이 비활성이 됐으면 시작하지 않는다", c2 === 410 && v.status === "failed" && v.result.reason === "stopped" && /활성 구성원이 아닙니다/.test(v.error), { c2, v }); await inT(() => upsertMember({ id: "sang", state: "active" }, "pgt"));
    const q = await running({ by: "sang" }); await inT(() => upsertMember({ id: "sang", state: "inactive" }, "pgt")); await sweep(); const said = await beat(q.p, q.w); await report(q.p, q.w, { exit: 143, stop: "canceled" }); const y = await settled(q); await inT(() => upsertMember({ id: "sang", state: "active" }, "pgt"));
    chk("25' ★ 도는 것은 멈춘다 — 사람이 취소한 것이 아니라 서버가 멈춘 것으로 적는다", said.cancel === true && y.status === "failed" && y.result.reason === "stopped" && (await runOf(q.t)).state === "failed", y); await clear(); }

  // ── 20 · 21 게이트웨이가 다시 뜸 · 겹친 끝맺기 ──
  { const r = await running(); await report(r.p, r.w, OK, { ...deps, later: () => undefined }); const mid = (await task(r.t.id)).status; await sweep(); const x = await settled(r);
    chk("20 ★ 결과를 받은 직후 게이트웨이가 내려가도 감시가 접수 기록을 맞춘다", mid === "running" && x.status === "done" && (await runOf(r.t)).state === "done", x);
    const c = await inT(() => enqueueHeadlessTask({ prompt: "p", requester: "sang", jobId: "keeper", harness: "codex", nodePref: "mini" })), ct = await task(c.summary.task_id), p = last(mini, ct), w = await boot(p), other = await import(`${D}/agent-runtime/delegated-live.js?other`);
    chk("A11 정기 작업이 낸 위탁의 실행은 정해 둔 때에 시작한 것으로 남는다", (await runOf(ct)).requester.trigger === "schedule", (await runOf(ct)).requester);
    await report(p, w, { exit: 1, summary: "깨짐", error: "exit 1", metrics: M(2) }, { ...deps, later: () => undefined }); const before = await rows(`SELECT last_summary, last_status FROM org_cron WHERE id='keeper'`);
    await Promise.all([inT(() => live.delegatedEnded(p.jobId)), inT(() => live.delegatedEnded(p.jobId)), inT(() => other.delegatedEnded(p.jobId)), inT(() => other.delegatedEnded(p.jobId))]);
    const y = await task(ct.id), after = await rows(`SELECT last_summary, last_status, enabled FROM org_cron WHERE id='keeper'`), yr = await runOf(ct);
    chk("21' ★ 두 게이트웨이가 함께 끝맺어도 한 번만 바뀐다 — 정기 작업에도 결과가 남는다", y.status === "failed" && y.error === "exit 1" && yr.state === "failed" && yr.segs.length === 1 && after[0].last_status === "error" && after[0].enabled === true, { y, before, after });
    await inT(() => live.delegatedEnded(p.jobId)); chk("21'' 또 불러도 그대로다", J(await task(ct.id)) === J(y)); await clear(); }
  { //  다음 계정을 고르는 사이 걷을 때가 됐다 — 걷기가 앞질러 판을 닫지 않는다.
    const r = await running(), lease = logins.lease; let go; const gate = new Promise((ok) => { go = ok; }); let asked = false; logins.lease = async (...x) => { asked = true; await gate; return lease(...x); };
    await report(r.p, r.w, LIMIT); await until(() => asked); const sw = sweep(); await new Promise((ok) => setTimeout(ok, 300)); const early = stops(mini).includes(r.p.sessionId); go(); await sw; logins.lease = lease; await until(async () => (await task(r.t.id)).status !== "running");
    chk("21‴ ★ 끝맺는 중에 걷기가 와도 함께 기다린다", !early && stops(mini).includes(r.p.sessionId) && (await job(r.p.jobId)).reaped && (await task(r.t.id)).result?.account_moves?.length === 1, early); await clear(); }
  { //  다음 계정을 고르는 사이 사람이 취소했다.
    const r = await running(), lease = logins.lease; let went = false; logins.lease = async (...x) => { if (!went) { went = true; await inT(() => tasks.markCanceled(r.t.id)); } return lease(...x); }; await report(r.p, r.w, LIMIT); await until(async () => !!(await runOf(r.t)).ended_at); logins.lease = lease; await tick();
    chk("19b ★ 다음 계정을 고르는 사이 취소했으면 취소된 채다 — 다시 뜨지 않는다", went && (await task(r.t.id)).status === "canceled" && (await runOf(r.t)).state === "cancelled" && works(mini, r.t.id).length === 1); await clear(); }

  { //  두 게이트웨이가 함께 끝맺는다 — 느린 쪽이 다음 계정을 고르는 사이 빠른 쪽이 넘겨서 다시 떴다.
    const r = await running(), lease = logins.lease, other = await import(`${D}/agent-runtime/delegated-live.js?slow`); let go, held = 0; const gate = new Promise((ok) => { go = ok; }); logins.lease = async (...x) => { if (!held++) await gate; return lease(...x); };
    await report(r.p, r.w, LIMIT, { ...deps, later: () => undefined }); const slow = inT(() => other.delegatedEnded(r.p.jobId)); await until(() => held > 0); await inT(() => live.delegatedEnded(r.p.jobId)); await free(); const b = await again(r); go(); await slow; logins.lease = lease; const x = await task(r.t.id);
    chk("21⁗ ★ 뒤늦게 끝맺는 게이트웨이가 다시 뜬 판을 건드리지 않는다", !b.same && x.status === "running" && x.session_id === b.p.sessionId && x.result.account_moves.length === 1 && works(mini, r.t.id).length === 2 && (await runOf(r.t)).state === "running", x); await clear(); }
  { //  끝을 적으려고 줄을 선 사이 사람이 취소했다.
    const r = await running(), c = await inT(() => itemsPool.connect()), cq = (s, p) => inT(() => c.query(s, p)); await cq("BEGIN"); const held = (await cq(`SELECT 1 FROM org_agent_conversation WHERE id=(SELECT conversation_id FROM org_agent_run WHERE id=$1) FOR UPDATE`, [r.t.agent_run])).rowCount === 1; await report(r.p, r.w, { exit: 1, summary: "깨짐", error: "exit 1", metrics: M(1) });
    const waits = await until(async () => (await rows(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`))[0].n > 0); await inT(() => tasks.markCanceled(r.t.id)); await cq("COMMIT"); c.release(); await until(async () => !!(await runOf(r.t)).ended_at); const x = await task(r.t.id);
    chk("19d ★ 끝을 적으려는 사이 취소했으면 취소된 채다", held && waits && x.status === "canceled" && x.error === null && (await runOf(r.t)).state === "cancelled", { held, waits, x }); await clear(); }

  // ── 29 밖에서 닫힌 판 ──
  { const r = await running(); await report(r.p, r.w, { exit: 143, stop: "closed", summary: "" }); await sweep(); const x = await settled(r); chk("29 ★ 컴퓨터는 붙어 있는데 판이 닫혔으면 사람이 닫은 것이다", x.status === "failed" && x.error === "세션이 닫혀 끝났습니다", x);
    const b = await running(); await report(b.p, b.w, { exit: 143, stop: "closed", summary: "" }); mini.ws.terminate(); await until(async () => { await sweep().catch(() => undefined); return (await task(b.t.id)).status !== "running"; }); const y = await task(b.t.id); await join(mini);
    chk("29' ★ 컴퓨터가 꺼지면서 닫힌 판은 처음부터 다시 돈다", y.status === "queued" && y.result.orphan_session?.session === b.p.sessionId, y); await clear(); }

  // ── 22 · 31 · 32 ──
  { const long = "가".repeat(120_000), r = await running({ prompt: long }); chk("22 ★ 지시가 10만 자를 넘어도 그대로 간다", r.w.work.prompt.endsWith(long)); await clear();
    const c = await running(); mini.ws.terminate(); await sql(`UPDATE org_task SET node_lost_at = now() - interval '1 hour', started_at = now() - interval '9 hours' WHERE id=$1`, [c.t.id]); await tick(); await tick(); const x = await task(c.t.id); await join(mini);
    chk("31' ★ 앞 버전의 위탁과 노드 작업을 지켜보는 곳은 이 위탁을 건드리지 않는다", x.status === "running" && x.attempt === 1 && !(await inT(() => tasks.runningTasks())).some((t) => t.id === c.t.id), x); await end(c, OK);
    const call = (name, input) => inT(() => delegateCapabilities.find((y) => y.name === name).handler(input, { userId: "sang", scopes: ["items", "context"] }, {}));
    const d = await running(); mini.tail = { chunk: "앞 판의 끝\n", next: 20, done: true, exit: 1 }; await end(d, LIMIT); await tick(); const mid = await call("delegate_logs", { id: Number(d.t.id) }), st = await call("delegate_status", { id: Number(d.t.id) }); mini.tail = { chunk: "", next: 0, done: false, exit: null };
    chk("32 ★ 두 번째 판을 준비하는 동안 앞 판의 끝을 새 판의 끝으로 보이지 않는다", !mid.done && !String(mid.chunk ?? "").includes("앞 판의 끝"), { mid, st }); await clear(); }

  // ── 23 · 24 다른 화면과 셈 ──
  { await claudeIn("kim", 1);
    const r = await running({ by: "kim", harness: "claude", prompt: "비밀스러운 지시", agentKey: "scout" }); await end(r, { ...OK, summary: "비밀스러운 결과" });
    const { runsOfAgent } = await at("v6/record/agent-run.js"), agent = (await rows(`SELECT * FROM agent WHERE key='scout'`))[0];
    const seen = await inT(async () => { const c = await itemsPool.connect(); try { await c.query("BEGIN"); const q = { all: async (s, p) => (await c.query(s, p)).rows, one: async (s, p) => (await c.query(s, p)).rows[0] }; return await runsOfAgent(q, agent, 20, { member: "won" }); } finally { await c.query("ROLLBACK").catch(() => undefined); c.release(); } });
    chk("23 ★ 책임자의 실행 목록에 위탁은 한 번만 보이고 내용은 없다", seen.filter((x) => x.id === Number(r.t.id) || x.id === Number(r.t.agent_run) && x.source !== "delegate").length === 1 && !J(seen).includes("비밀스러운"), seen);
    for (let i = 0; i < 60; i++) await create({ by: "sang", node: "없음" }); const n = await inT(() => core.withTx((c) => core.newRunsLastHour(c, "lively:sang"))); await running(); chk("24 ★ 위탁을 한 시간에 60건 맡겨도 그 사람의 대화 횟수로 세지 않는다", n === 0 && (await count("org_agent_run")) > 60, n);
    const stuck = await inT(() => core.stalledConversations()), open = await inT(() => core.openSegments("agent-job")), mine = await inT(() => core.openSegments("work")); chk("24' ★ 실행 코어의 정비는 위탁의 실행을 줍지 않는다", stuck.length === 0 && open.length === 0 && mine.length === 1, { stuck, open, mine }); await clear(); }

  // ── 작업 컨테이너의 자리 · 그 컴퓨터의 정리 작업 ──
  { await running(); await running(); const p1 = { max_queued: 0, max_running: 1, max_running_per_member: 1, max_running_per_service_seat: 1 }, jobs = await at("agent-jobs/store.js"), ask = { requester: "sang", accountKind: "subscription", accountMember: "sang", appId: null, projectId: null, cwd: "box", harness: "claude", model: null, label: "x", prompt: "x", resumeConversation: null, resumeJobId: null, timeoutSec: 60 };
    const put = await inT(() => jobs.insertAgentJob(ask, p1)), got = await inT(() => jobs.claimAgentJobs(p1, (id) => ({ sessionId: `job-${id}-0a1b2c3d`, boot: jobs.newJobSecret() }))), list = await inT(() => jobs.listAgentJobs({ limit: 100 }));
    chk("S3 ★ 위탁은 작업 컨테이너의 자리를 쓰지 않고 그 목록에도 없다", !!put.row && got.length === 1 && list.length === 1 && list[0].id === put.row.id, { put, got: got.length, list: list.map((x) => x.id) }); await clear();
    const sweeper = await computer("sweeper", "sang", [...OPS, "runAction", "action:storage.evict@1"]), r = await running({ node: "sweeper" }, sweeper), z = await inT(() => tasks.createActionTask({ requester: "sang", requesterSession: null, nodeId: "sweeper", action: "storage.evict", params: { v: 1, mode: "auto" } })), said = await inT(() => sched.tryAssignNow(z));
    chk("S4 ★ 정리 작업에 도는 위탁의 폴더를 실어 보낸다 — 다시 뜬 노드 에이전트는 무엇이 도는지 모른다", said.assigned && J(sweeper.got.find((m) => m.op === "runAction")?.args.taskDirs) === J([r.t.task_dir]), { said, got: sweeper.got.at(-1) }); await clear(); }

  // ── 노드 작업 — AI 를 쓰지 않는다. 스케줄러가 곧바로 띄우고 지켜본다 ──
  { const pc = await computer("cleaner", "sang", [...OPS, "runAction", "action:storage.evict@1"]); let nth = 0, up; pc.onAction = () => (up = { sessionId: `box-sang-ac${String(++nth).padStart(6, "0")}`, taskDir: "/w/act" });
    const act = () => inT(() => tasks.createActionTask({ requester: "sang", requesterSession: null, nodeId: "cleaner", action: "storage.evict", params: { v: 1, mode: "auto" }, timeoutSec: 900 })), going = async () => { const a = await act(); await tick(); return task(a.id); };
    const ago = (t, s) => sql(`UPDATE org_task SET started_at = now() - make_interval(secs => $2) WHERE id=$1`, [t.id, s]), cuts = (t) => pc.got.filter((m) => m.op === "kill" && m.args.id === t.session_id).length, told = async () => (await rows(`SELECT dedupe_key AS k FROM org_app_notification WHERE member_id='sang' AND dedupe_key LIKE 'node-action:cleaner:%' ORDER BY k`)).map((r) => r.k.split(":").at(-1));
    const n0 = await count("org_agent_run"), a = await going(), m = pc.got.find((x) => x.op === "runAction").args; pc.ws.send(J({ t: "taskdone", taskId: Number(a.id), sessionId: a.session_id, ok: true, exit: 0, summary: J({ type: "result", outcome: "done", ok: true }) })); const a1 = await over(a); await until(async () => cuts(a) > 0);
    chk("D1 ★ 그 컴퓨터에 작업과 값을 보내고 도는 것으로 적는다 — 에이전트의 실행은 생기지 않는다", a.status === "running" && a.node_id === "cleaner" && a.session_id === up.sessionId && a.task_dir === "/w/act" && a.attempt === 1 && a.agent_run === null && (await count("org_agent_run")) === n0 && J([m.action, m.params, m.gatewayUrl, m.tenantSlug]) === J(["storage.evict", { v: 1, mode: "auto" }, "https://w1.app.lvly.io", "w1"]), { a, m });
    chk("D4 ★ 끝났다고 알리면 그 결과로 닫고 판을 걷는다", a1.status === "done" && JSON.parse(a1.result.summary).outcome === "done" && cuts(a) === 1 && (await told()).length === 0, a1);
    const no = async (error) => { pc.onAction = () => ({ error }); const t = await act(), r = await inT(() => sched.tryAssignNow(t)); await tick(); return { r, t: await task(t.id), sent: asked(pc, t).length }; }, k = await no("kit_outdated: 이 컴퓨터에 lively CLI 가 없습니다"), f = await no("disk_full: 쓰지 못했습니다(ENOSPC)"), o = await no("그 밖의 까닭"); await until(async () => (await told()).length === 3);
    chk("D2 ★ 거절하면 곧바로 까닭과 함께 닫고 다시 보내지 않는다 — 줄에 남으면 그 컴퓨터의 다음 정리까지 막힌다", J([k, f, o].map((x) => [x.r.assigned, x.t.status, x.t.result.reason, x.sent])) === J([[false, "failed", "kit_outdated", 1], [false, "failed", "disk_full", 1], [false, "failed", "spawn_error", 1]]) && k.t.error.includes("lively CLI"), [k, f, o]);
    chk("D2' ★ 그 컴퓨터의 주인에게 까닭마다 알린다", J(await told()) === J(["disk_full", "failed", "kit_outdated"]), await told());
    let late; pc.onAction = async (x) => { await inT(() => tasks.markCanceled(Number(x.args.taskId))); return (late = { sessionId: "box-sang-acffffff", taskDir: "/w/act" }); }; const c = await act(), cr = await inT(() => sched.tryAssignNow(c)), c1 = await task(c.id);
    chk("D3 ★ 보내는 사이 취소했으면 방금 뜬 판을 거둔다", !cr.assigned && c1.status === "canceled" && c1.session_id === null && cuts({ session_id: late.sessionId }) === 1, { cr, c1 });
    pc.onAction = () => (up = { sessionId: `box-sang-ac${String(++nth).padStart(6, "0")}`, taskDir: "/w/act" }); pc.tail = { chunk: "", next: 0, done: false, exit: null };
    const q = await going(); await ago(q, 298); await tick(); const q0 = (await task(q.id)).status; await ago(q, 301); await tick(); const q1 = await over(q);
    chk("H1 ★ 5분 동안 한 줄도 내지 않으면 끊고, 시작되지 않았다고 말한다 — AI 로그인을 고치라고 하지 않는다", q0 === "running" && q1.status === "failed" && /노드 작업이 시작되지 않았습니다/.test(q1.error) && !/로그인|setup-token|claude|codex/i.test(q1.error) && cuts(q) === 1, { q0, q1 });
    pc.tail = { chunk: "{}", next: 2, done: false, exit: null }; const l = await going(); await ago(l, 301); await tick(); const l0 = (await task(l.id)).status; await ago(l, 899); await tick(); const l1 = (await task(l.id)).status; await ago(l, 901); await tick(); const l2 = await over(l);
    chk("D4' ★ 한 줄이라도 냈으면 시간 상한까지 두고, 넘기면 끊는다", l0 === "running" && l1 === "running" && l2.status === "failed" && l2.error === "timeout(900s)" && cuts(l) === 1, { l0, l1, l2 });
    const lost = async (t) => { pc.ws.terminate(); if (!(await until(async () => { await tick(); return !!(await task(t.id)).node_lost_at; }))) throw new Error("끊긴 것을 알지 못했다"); }, b = await going(); await lost(b); await join(pc); await tick(); const b1 = await task(b.id), w = asked(pc, b);
    chk("D5 ★ 끊겼던 컴퓨터가 제때 돌아오면 그 판을 다시 지켜보라고 한다 — 새로 띄우지 않는다", b1.status === "running" && b1.node_lost_at === null && w.includes("watchTask") && w.filter((x) => x === "runAction").length === 1, { b1, w });
    await lost(b); await sql(`UPDATE org_task SET node_lost_at = now() - interval '4 seconds' WHERE id=$1`, [b.id]); await tick(); const b2 = await over(b); await join(pc);
    chk("D5' ★ 돌아오지 않으면 실패로 닫는다", b2.status === "failed" && b2.error === "node-lost(cleaner)" && b2.attempt === 1, b2); await clear(); }

  // ── 사람의 세션 ──
  { await sql(`INSERT INTO org_agent_job(status, requester, account_kind, cwd, harness, prompt, timeout_sec, session_id, node_id) VALUES ('done','lively:sang','subscription','.','claude','', 60, 'box-sang-ffffffff', 'mini')`); const n = stops(mini).length; await inT(() => live.closePane("box-sang-ffffffff")); await inT(() => live.closePane("box-sang-없는것"));
    chk("S2 ★ 위탁의 실행에 이어지지 않은 세션은 닫지 않는다", stops(mini).length === n); await clear(); }

  await close();
});
