// 정리 업무(증류 · 카테고리 · 관리기)를 에이전트의 실행으로 돌리는 길 — 중앙 샌드박스의 판을 띄우고 지켜보고 걷는 일을 진짜 저장소와 진짜 스케줄러로(#6830).
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-runtime/delegated-sandbox.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  가짜는 판을 띄우는 창구 하나다(node/fake-sandbox). 셀프호스팅의 정리 업무는 구성원의 컴퓨터나 그 박스에서 위탁과 같이 돈다 — delegated-live.pg-test 가 본다.
//  이게 틀리면: 같은 배치가 두 번 돌거나, 멈춘 정리 업무가 «실행 중» 으로 남아 다음 차례가 모두 건너뛰어지거나, 아무도 보지 않는 판이 남의 AI 계정으로 계속 돈다.
//  번호는 설계의 엣지 표(지식 delegate-as-agent-run-design-6830)의 행이다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../../scripts/test-apps-root.mjs";
import { flowTest, J } from "../messenger/test-world.mjs";
import { fakeSandbox } from "../node/fake-sandbox.mjs";
import { fakeRelay } from "../terminal/test-relay.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "boxrun-")), BIN = path.join(TMP, "bin"), ROOT = path.join(TMP, "tasks"), SOCK = path.join(TMP, "op.sock"); process.on("exit", () => fs.rmSync(TMP, { recursive: true, force: true }));
fs.mkdirSync(BIN); for (const b of ["claude", "codex"]) fs.writeFileSync(path.join(BIN, b), "#!/bin/sh\n", { mode: 0o755 });
Object.assign(process.env, { LIVELY_HARNESS_BIN_DIR: BIN, LIVELY_TASK_OP_SOCK: SOCK, LIVELY_TASK_DATA_ROOT: ROOT, PUBLIC_URL: "https://w1.app.lvly.io", LIVELY_CENTRAL_TASK_CAP: "0", LIVELY_PROFILES_ROOT: path.join(TMP, "profiles") });
delete process.env.LIVELY_TASK_SANDBOX;
const relay = fakeRelay(), box = await fakeSandbox({ sock: SOCK, root: ROOT });

await flowTest("boxrun", async ({ chk, owner, T1, withTenant }) => {
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), at = (p) => import(`${D}/${p}`), inT = (fn) => withTenant(T1, fn);
  const { itemsPool } = await at("db/client.js"), store = await at("ai-accounts/store.js"), manage = await at("ai-accounts/manage.js"), { logins } = await at("ai-accounts/logins.js"), sched = await at("node/task-scheduler.js"), tasks = await at("node/task-store.js");
  const { enqueueHeadlessTask } = await at("scheduler/actions/_headless.js"), { setMemberSecret, getMemberSecret, memberOwner } = await at("org/credentials/member-secret-store.js"), { upsertMember } = await at("org/store/members.js");
  const { delegateCapabilities } = await at("capabilities/delegate.js"), svc = await at("agent-jobs/service.js"), { listTokens } = await at("org/store/tokens.js"), sandboxed = await at("agent-runtime/delegated-sandbox.js"), live = await at("agent-runtime/delegated-live.js");
  { const { currentTenant } = await at("org/tenant-context.js"); (await at("terminal/catalog.js")).installTenantSlugResolver(() => currentTenant()?.slug ?? null); }
  const deps = await inT(() => at("agent-jobs/live.js").then((m) => m.liveAgentJobDeps()));

  const H = 3_600_000, tok = (n) => `sk-ant-oat01-${String(n).repeat(90)}`, acct = (id, provider = "anthropic") => ({ kind: "login", provider, id }), jwt = (o) => `x.${Buffer.from(J(o)).toString("base64url")}.y`;
  const chatgpt = (a, when = "2026-12-01T00:00:00Z") => J({ auth_mode: "chatgpt", tokens: { account_id: a, id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: a } }), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 9 * 86400 }), refresh_token: `rt-${a}-${when}` }, last_refresh: when });
  const claudeIn = (id, n) => inT(() => setMemberSecret(memberOwner(id), "claude_setup_token", "", { secret: tok(n), meta: {} }, "pgt")), codexIn = (id, file) => inT(() => setMemberSecret(memberOwner(id), "codex_auth_json", "", { secret: file, meta: {} }, "pgt"));
  const codexOf = async (id) => (await inT(() => getMemberSecret(memberOwner(id), "codex_auth_json", "")))?.secret ?? null;
  const sql = (s, p = []) => inT(() => itemsPool.query(s, p)), rows = async (s, p) => (await sql(s, p)).rows, task = async (id) => (await rows(`SELECT * FROM org_task WHERE id=$1`, [id]))[0], count = async (t) => (await rows(`SELECT count(*)::int AS n FROM ${t}`))[0].n;
  const block = (a, b) => inT(() => store.setBlock(a, b)), blockOf = (a) => inT(() => store.blockOf(a)), tick = () => inT(() => sched.tickTasksAllTenants());
  const runOf = async (t) => (await rows(`SELECT r.*, (SELECT json_agg(s ORDER BY s.n) FROM org_agent_run_segment s WHERE s.run_id=r.id) AS segs FROM org_agent_run r WHERE r.id=(SELECT agent_run FROM org_task WHERE id=$1)`, [t.id]))[0];
  const jobs = (t) => rows(`SELECT j.* FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment WHERE s.run_id=(SELECT agent_run FROM org_task WHERE id=$1) ORDER BY j.id`, [t.id]), job = async (t) => (await jobs(t)).at(-1);
  const cronOn = async () => (await rows(`SELECT enabled FROM org_cron WHERE id='t-distill'`))[0].enabled, notices = async (m) => (await rows(`SELECT count(*)::int AS n FROM org_app_notification WHERE member_id=$1`, [m]))[0].n;
  /** 그 세션에 준 라이블리 토큰이 모두 거둬졌나. null = 준 적이 없다. */
  const revoked = async (session) => { const mine = (await inT(() => listTokens())).filter((x) => x.label?.includes(session)); return mine.length ? mine.every((x) => x.revoked_at) : null; };
  const cap = (name, input, who = "won") => inT(() => delegateCapabilities.find((c) => c.name === name).handler(input, { userId: who, scopes: ["items", "context", "memory"] }));

  await inT(async () => {
    const scopes = ["items", "context", "memory"], admin = [...scopes, "admin", "runtime"];
    for (const [id, s] of [["won", admin], ["boss", admin], ["kim", scopes], ["sang", scopes], ["lee", scopes]]) await upsertMember({ id, display_name: id, state: "active", identities: [{ system: "lvly_account", external_id: `boxrun-${id}` }], scopes: s }, "pgt");
    await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING`);
    await itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES ('keeper', '지식 정리', 'boss', 'boss', 'working')`);
    await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES ('t-distill', 'd', 'distill_sources_headless', '{}', 600, true)`);
    await itemsPool.query(`INSERT INTO org_distiller(key, label, enabled) VALUES ('a', 'a', true)`);
    await (await at("apps/seed.js")).seedBuiltinApps(undefined, undefined, { only: ["ai-session"] });
  });
  await claudeIn("won", 1); await codexIn("won", chatgpt("acct-won")); await claudeIn("kim", 2); await claudeIn("sang", 3);
  await inT(() => store.assignAccount(itemsPool, acct("kim"), { agentKey: "keeper", owner: "kim", ref: null })); await inT(() => manage.shareAccount("sang", "login:anthropic:sang"));
  const KIM = "login:anthropic:kim", SANG = "login:anthropic:sang", WON = "login:anthropic:won";

  // ── 도구 ──
  let lane = 0; const RULES = { mcpTools: ["knowledge_save"], harnessArgs: { claude: ["--strict-mcp-config"] }, save: { label: "증류 배치", requireSource: true } };
  /** 정기 작업이 정리 업무를 하나 낸다. */
  const give = async (o = {}) => { const { lane: l = `l${++lane}`, ...x } = o, r = await inT(() => enqueueHeadlessTask({ prompt: "자료를 정리해", requester: "won", jobId: "t-distill", marker: `cron:t-distill#${l}`, execProfile: "context", agentKey: "keeper", ...x })); const id = r.summary?.task_id; return { r, t: id ? await task(id) : null, u: id ? box.last(id) : null }; };
  /** 시간 상한을 정한 정리 업무 — 정기 작업이 내는 것과 같은 꼴로 곧바로 접수한다. */
  const timed = async (timeoutSec) => { const { id } = await inT(() => tasks.createTask({ requester: "won", requesterSession: `cron:t-distill#l${++lane}`, prompt: "자료를 정리해", harness: "claude", execProfile: "context", agentKey: "keeper", aiAccount: KIM, timeoutSec })); await inT(async () => sched.tryAssignNow(await tasks.getTask(id))); return { t: await task(id), u: box.last(id) }; };
  const says = (result, is_error = false) => ({ type: "result", is_error, result }), LIMIT = says("You've hit your weekly limit · resets Dec 30, 9am (UTC)", true), GONE = says("Failed to authenticate. API Error: 401 OAuth access token has been revoked.", true), OFF = says("Your organization has disabled Claude subscription access for Claude Code", true);
  const USED = { type: "assistant", message: { id: "m1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }], usage: { input_tokens: 1, output_tokens: 1 } } }, INIT = { type: "system", subtype: "init", session_id: "0199aa00-0000-7000-8000-000000000001" };
  /** 판이 그만큼 전에 떴던 것으로 한다. */
  const aged = (t, sec) => sql(`UPDATE org_agent_job SET started_at = now() - make_interval(secs => $2) WHERE run_segment IN (SELECT id FROM org_agent_run_segment WHERE run_id=(SELECT agent_run FROM org_task WHERE id=$1))`, [t.id, sec]);
  /** 답을 기다리는 시간이 지났다. */
  const lapse = (t) => sql(`UPDATE org_agent_run_segment SET lease_until = now() - interval '1 second' WHERE state='starting' AND run_id=(SELECT agent_run FROM org_task WHERE id=$1)`, [t.id]);
  /** 다시 띄울 때가 됐다. */
  const due = (t) => sql(`UPDATE org_task SET result = jsonb_set(result, '{relaunch,next}', to_jsonb($2::text)) WHERE id=$1`, [t.id, new Date(Date.now() - 1000).toISOString()]);
  const sweep = () => inT(() => svc.sweepAgentJobs({ ...deps, listeningSince: () => 0 }));
  /** 걷기를 다시 할 때가 됐다 — 살아 있던 판은 첫 번에 멈추고 다음 번에 걷는다. */
  const rereap = async () => { for (let i = 0; i < 2; i++) { await sql(`UPDATE org_agent_job SET ended_at = ended_at - interval '20 seconds' WHERE NOT reaped`); await sweep(); } };
  const free = async () => { for (const a of [acct("kim"), acct("sang"), acct("won"), acct("won", "openai")]) await block(a, null); };
  /** 그 표를 그렇게 바꾸는 동안만 DB 가 거절한다. */
  const refusing = async (table, when, fn) => { await owner(`CREATE FUNCTION refuse_it() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'DB 가 거절했다'; END $$`); await owner(`CREATE TRIGGER refuse_it BEFORE UPDATE ON ${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION refuse_it()`); try { return await fn(); } finally { await owner(`DROP TRIGGER refuse_it ON ${table}`); await owner(`DROP FUNCTION refuse_it()`); } };
  /** 끝까지 어긋난 것이 없나 — 닫힌 위탁의 실행은 닫혀 있고, 걷지 않은 작업과 살아 있는 판이 없다. */
  const tidy = async () => ({ open: (await rows(`SELECT r.id FROM org_agent_run r JOIN org_task t ON t.agent_run=r.id WHERE r.ended_at IS NULL AND t.status IN ('done','failed','canceled')`)).length, jobs: (await rows(`SELECT id, status, reaped FROM org_agent_job WHERE NOT reaped`)).length, live: box.left().length });
  const clean = async (why) => { const left = await tidy(); if (J(left) !== J({ open: 0, jobs: 0, live: 0 })) chk(`${why} — 남은 것이 없다`, false, left); await free(); };

  // ── S1 이관이 아직인 DB · 앞 버전에서 접수한 것 ──
  const legacy = async ({ harness = "claude", account = KIM, running = false } = {}) => { const t = (await rows(`INSERT INTO org_task(requester, requester_session, prompt, harness, exec_profile, agent_key, ai_account, max_attempts) VALUES ('won', $1, '앞 버전의 정리', $2, 'context', 'keeper', $3, 1) RETURNING *`, [`cron:t-distill#l${++lane}`, harness, account]))[0];
    if (running) await sql(`UPDATE org_task SET status='running', node_id='central', session_id=$2, task_dir=$3, attempt=1, started_at=now() WHERE id=$1`, [t.id, `box-won-${String(t.id).padStart(8, "0")}`, path.join(ROOT, T1.slug, `${t.id}-a1`, "out")]); return task(t.id); };
  { await owner(`ALTER TABLE org_task DROP COLUMN agent_run`); const a = await give().then((x) => x.r, (e) => ({ status: e.status, message: e.message })), n = await count("org_task");
    chk("S1 ★ 이관이 아직인 DB — 정리 업무를 받지 않고 까닭을 말한다. 기록이 남지 않아 다음 차례가 다시 낸다", /업데이트/.test(J(a)) && n === 0 && (await cronOn()) === true, { a, n });
    await owner(`ALTER TABLE org_task ADD COLUMN agent_run BIGINT`); await owner(`CREATE UNIQUE INDEX IF NOT EXISTS org_task_agent_run_uniq ON org_task(agent_run) WHERE agent_run IS NOT NULL`);
    const b = await legacy(); await tick(); const t = await task(b.id), u = box.last(b.id), run = await runOf(b); box.exit(u, [says("끝")]); await tick(); const x = await task(b.id);
    chk("B2 ★ 앞 버전에서 접수해 줄에 있던 정리 업무도 고른 계정으로 중앙 샌드박스에서 같은 길로 돈다", t.status === "running" && Number(run.work.delegated) === Number(b.id) && run.requester.trigger === "schedule" && u.creds.anthropic === tok(2) && x.status === "done" && x.result.summary === "끝" && x.attempt === 1 && (await runOf(b)).state === "done", { t, x }); await clean("B2"); }

  // 앞 서버가 이미 띄운 격리 작업을 재현한다. 도는 동안 새 서버로 교대한다.
  const launchOld = async (t) => {
    const { spawnSandboxTask } = await at("node/sandbox-task.js");
    const env = t.harness === "claude" ? { CLAUDE_CODE_OAUTH_TOKEN: tok(2) } : { CODEX_AUTH_JSON: await codexOf("won") };
    await inT(() => spawnSandboxTask({ user: { userId: t.requester }, taskId: Number(t.id), prompt: t.prompt, harness: t.harness, flags: {}, env, gatewayUrl: process.env.PUBLIC_URL, tenantSlug: T1.slug, attempt: t.attempt, timeoutSec: t.timeout_sec, sessionId: t.session_id }));
    return box.last(t.id);
  };
  {
    const t = await legacy({ running: true }), u = await launchOld(t);
    box.slow = true;
    await cap("delegate_cancel", { id: Number(t.id) }); await tick();
    const mid = await job(t); box.slow = false; box.die(u); await tick();
    chk("B2' ★ 첫 확인 전에 취소해도 앞 서버가 띄운 격리 작업을 멈추고 실제로 끝난 뒤 거둔다",
      box.did("stop", u).length === 1 && mid?.status === "running" && mid.cancel_requested && (await job(t)).reaped && (await runOf(t)).state === "cancelled" && await revoked(t.session_id), { status: mid?.status });
    await clean("B2'");
    const a = await legacy({ running: true }), v = await launchOld(a);
    box.say(v, INIT, USED); await sql("UPDATE org_task SET started_at = now() - interval '601 seconds', timeout_sec=600 WHERE id=$1", [a.id]);
    await tick(); await tick();
    chk("B2″ 이전 서버에서 시작한 때부터 시간 상한을 잰다", box.did("stop", v).length === 1 && (await job(a))?.status === "timeout" && (await task(a.id)).status === "failed", { stops: box.did("stop", v).length });
    await clean("B2″");
  }

  // ── S2 · S3 처음부터 끝까지 ──
  const useGuide=on=>sql("UPDATE org_runtime_config SET use_run_guide=$1 WHERE id=1",[on]);
  await useGuide(false); // 기존 웍스는 이전과 같은 본문

  { const { r, t, u } = await give({ runRules: RULES }), run = await runOf(t), j = await job(t), dir = path.join(ROOT, T1.slug, `${t.id}-a1`, "out");
    chk("S2 ★ 접수 기록 · 실행 · 작업 · 판이 같은 폴더와 세션을 가리킨다", r.status === "ok" && t.status === "running" && t.attempt === 1 && t.task_dir === dir && u.dir === dir && j.cwd === dir && t.session_id === j.session_id && u.env.LIVELY_SESSION_ID === t.session_id && /^box-won-[0-9a-f]{8}$/.test(t.session_id) && Number(run.work.delegated) === Number(t.id), { r, t, j });
    chk("S2a 격리한 중앙 실행기가 떠야 실제 전송한 시간 제한·안내 판·하네스를 확정한다",
      run.segs[0].applied_settings?.kind === "delegated" && run.segs[0].applied_settings.received &&
      run.segs[0].applied_settings.harness === t.harness && run.segs[0].applied_settings.timeoutSec === t.timeout_sec &&
      run.segs[0].applied_settings.purpose === "collect" && run.segs[0].applied_settings.roleIncluded === false &&
      [55,56].every(n => run.segs[0].applied_settings.decisions[n][0] === "absent"),run.segs[0].applied_settings);
    chk("S2' ★ 접수할 때 고른 계정의 토큰으로 돌고, 실행과 작업이 도는 것으로 적힌다", t.ai_account === KIM && u.creds.anthropic === tok(2) && run.state === "running" && run.segs.length === 1 && run.segs[0].state === "running" && run.segs[0].why === "start" && run.segs[0].lease_until === null && j.status === "running" && j.boot_hash === null && j.node_id === "central", { run, j });
    chk("S2'' 지시와 실행 인자는 종전대로 간다 — 실행과 작업의 행에는 지시가 없다", u.files["prompt.txt"] === "자료를 정리해" && u.files["run.sh"].includes("--strict-mcp-config") && u.limits.runtime_sec === t.timeout_sec + 60 && !J([run, j]).includes("자료를 정리해"), { limits: u.limits, run: u.files["run.sh"].slice(-900) });
    chk("S2''' ★ 그 판의 라이블리 호출이 이 워크스페이스로 온다", (await rows(`SELECT workspace_id FROM gw_session_map WHERE session_id=$1`, [t.session_id]))[0]?.workspace_id === T1.id && (await revoked(t.session_id)) === false);
    box.say(u, INIT); await tick(); const log = await cap("delegate_logs", { id: Number(t.id) });
    chk("S2⁗ 도는 동안은 그대로 두고, 로그를 읽을 수 있다", (await task(t.id)).status === "running" && log.done === false && log.chunk.includes("init"), log);
    await sql(`INSERT INTO org_stranded_seen(source_id, task_id) VALUES (2, $1)`, [t.id]);
    box.exit(u, [says("지식 3건")]); await tick(); const x = await task(t.id), rx = await runOf(t), jx = await job(t);
    chk("S3 ★ 잘 끝나면 접수 기록에 종전과 같은 모양으로 남고 실행도 닫힌다", x.status === "done" && x.error === null && x.result.summary === "지식 3건" && x.result.exit === 0 && x.result.node === "central" && x.result.session === t.session_id && x.result.task_dir === dir && x.result.metrics && rx.state === "done" && rx.ended_at && rx.segs[0].state === "ended" && rx.segs[0].outcome.status === "done" && jx.status === "done", { x, rx, jx });
    chk("S3' ★ 걷는다 — 토큰을 거두고 폴더를 지운다", jx.reaped && (await revoked(t.session_id)) === true && !fs.existsSync(u.base) && (await tidy()).jobs === 0, jx);
    chk("S3‴ 잘 끝난 배치의 «판정함» 기록은 남는다", (await rows(`SELECT 1 FROM org_stranded_seen WHERE task_id=$1`, [t.id])).length === 1); await clean("S3");
    await useGuide(true);
    const n = await give(); box.exit(n.u, [says("끝\u0000났다 \ud83d")]); await tick(); const nx = await task(n.t.id);
    chk("S3'' ★ 저장할 수 없는 글자(NUL · 반쪽 이모지)가 섞여도 끝을 적는다", nx.status === "done" && nx.result.summary.startsWith("끝났다"), nx); await clean("S3''"); }

  { // 증류 앱이 현재 지정한 담당의 승인된 역할만 넣는다. 예전 수집 위탁에는 위의 원문을 유지한다.
    await sql("INSERT INTO org_distill_agent(id,agent_key) VALUES(1,'keeper') ON CONFLICT (tenant_id,id) DO UPDATE SET agent_key='keeper'");
    await sql("UPDATE agent SET charter_md='출처를 검토하고 원문과 판단을 구분한다.' WHERE key='keeper'");
    const {t,u}=await give({agentBinding:"collect",runRules:RULES});
    const run=await runOf(t);
    chk("S3a 격리 수집 위탁은 확인한 담당의 역할과 원래 업무를 함께 전하고 수신 뒤에만 기록한다",
      t.agent_key==="keeper" && t.agent_binding==="collect" && !!u &&
      u.files["prompt.txt"].includes("출처를 검토하고 원문과 판단을 구분한다.") && u.files["prompt.txt"].endsWith("자료를 정리해") &&
      run.segs[0].applied_settings.roleIncluded && run.segs[0].applied_settings.received && run.segs[0].applied_settings.decisions[55][0]==="enforced",
      {state:t.status,key:t.agent_key,binding:t.agent_binding,role:run.segs[0].applied_settings?.roleIncluded});
    if (u) {box.exit(u,[says("끝")]); await tick();}
    await clean("S3a");
    const {PRODUCT_CHARTERS:[stock]}=await at("v6/record/default-agent-spec.js");
    await sql("UPDATE agent SET charter_md=$1,instructions_md=NULL WHERE key='keeper'",[stock]);
    const plain=await give({agentBinding:"collect",runRules:RULES}), told=(await runOf(plain.t)).segs[0].applied_settings;
    chk("★ S3c 담당의 역할이 제품의 기본 글이면 지시에는 이름만 가고, 이력도 역할을 전달했다고 적지 않는다",
      plain.u.files["prompt.txt"].includes("# 수집 담당 · ") && !plain.u.files["prompt.txt"].includes(stock) && told.received && told.roleIncluded===false &&
      told.decisions[55][0]==="absent" && told.decisions[56][0]==="absent" && told.decisions[34][0]==="separate",
      {role:told.roleIncluded,rows:[34,55,56].map(n=>told.decisions[n])});
    box.exit(plain.u,[says("끝")]); await tick();
    await clean("S3c");
    await sql("UPDATE org_distill_agent SET agent_key=NULL WHERE id=1");
    const stale=await give({agentBinding:"collect",runRules:RULES});
    chk("S3b 증류 담당 권한을 잃으면 같은 입력을 다시 띄우지 않는다",
      !stale.u && stale.t?.status==="failed",{state:stale.t?.status,reason:stale.r?.summary?.error});
    await clean("S3b");
  }

  // ── S4 실패 ──
  { const { t, u } = await give(); await sql(`INSERT INTO org_stranded_seen(source_id, task_id) VALUES (1, $1)`, [t.id]);
    box.exit(u, [INIT, USED, says("자료를 읽지 못했다", true)], { code: 1, err: "Error: 읽기 실패\n" }); await tick(); const x = await task(t.id), run = await runOf(t);
    chk("S4 ★ 실패하면 닫고, 유닛은 비우되 폴더는 남긴다", x.status === "failed" && x.result.exit === 1 && /exit 1 \(exit-code\) — Error: 읽기 실패/.test(x.error) && run.state === "failed" && (await job(t)).reaped && fs.existsSync(u.dir) && box.did("reap", u).at(-1).keep_dir === true && (await revoked(t.session_id)) === true && (await cronOn()), { x, run });
    chk("S4' ★ 실패한 배치의 «판정함» 기록이 되돌아간다 — 자료가 다음 차례로 돌아온다", (await rows(`SELECT 1 FROM org_stranded_seen WHERE task_id=$1`, [t.id])).length === 0); await clean("S4"); }

  // ── S5 · S6 띄우지 못했다 ──
  { box.mode = "busy"; const { r, t } = await give(), run = await runOf(t); box.mode = "ok"; await tick(); const early = await task(t.id); await due(t); await tick(); const x = await task(t.id), u = box.last(t.id);
    chk("S5 ★ 자리가 없으면 계정을 지닌 채 줄에 있다가 다시 뜬다 — 정기 작업에는 «줄에 있다» 로 답한다", r.status === "ok" && r.summary.queued === true && t.status === "queued" && t.ai_account === KIM && t.task_dir === null && t.session_id === null && run.state === "queued" && early.status === "queued" && x.status === "running" && x.attempt === 2 && x.ai_account === KIM && u.attempt === 2 && !x.result.relaunch, { r, t, run, early, x });
    box.exit(u, [says("끝")]); await tick(); chk("S5' 두 번째 구간으로 끝난다", (await task(t.id)).status === "done" && (await runOf(t)).segs.length === 2, await runOf(t)); await clean("S5");
    box.mode = "fail"; box.error = `ANTHROPIC ${tok(2)} 로 띄우지 못했다`; const f = await give(); box.mode = "ok"; const fj = await job(f.t);
    chk("S6 ★ 띄우지 못한 까닭을 남기고 다시 띄운다 — 까닭에 섞인 토큰은 어디에도 남지 않는다", f.r.status !== "ok" && f.t.status === "queued" && f.t.result.relaunch.n === 1 && /spawn_failed/.test(f.t.result.last_assign.reason) && !J([f.t, fj, f.r, await runOf(f.t)]).includes(tok(2)) && (await revoked(fj.session_id)) === true, { f, fj });
    await due(f.t); await tick(); box.exit(box.last(f.t.id), [says("끝")]); await tick(); chk("S6' 다시 떠서 끝난다", (await task(f.t.id)).status === "done"); await clean("S6"); }

  // ── S7 · S8 · S9 답을 듣지 못했다 ──
  { box.mode = "drop"; const { r, t, u } = await give(); box.mode = "ok"; const j0 = await job(t), hold = new Date((await runOf(t)).segs[0].lease_until) - Date.now(); await tick(); const early = await job(t); await lapse(t); await tick(); const j1 = await job(t), run = await runOf(t);
    chk("S7 ★ 답을 듣지 못했지만 떠 있는 판 — 다시 띄우지 않고 되찾는다", r.status === "ok" && t.status === "running" && Math.abs(hold - 180_000) < 5000 && j0.status === "starting" && early.status === "starting" && j1.status === "running" && run.state === "running" && box.of(t.id).length === 1 && (await revoked(t.session_id)) === false, { r, t, j0, j1 });
    box.exit(u, [says("끝")]); await tick(); chk("S7' 그 판의 결과로 끝난다", (await task(t.id)).status === "done" && (await task(t.id)).attempt === 1); await clean("S7");
    box.mode = "drop"; const q = await give(); box.mode = "ok"; box.exit(q.u, [says("벌써 끝")]); await lapse(q.t); await tick(); if ((await task(q.t.id)).status === "running") await tick();
    chk("S7'' ★ 답을 듣지 못한 사이 이미 끝난 판도 되찾는다 — 두 번 돌지 않는다", (await task(q.t.id)).status === "done" && (await task(q.t.id)).result.summary === "벌써 끝" && box.of(q.t.id).length === 1, await task(q.t.id)); await clean("S7''");
    box.mode = "lost"; const l = await give(); box.mode = "ok"; await tick(); const before = await task(l.t.id); await lapse(l.t); await tick(); const mid = await task(l.t.id); await due(l.t); await tick(); const x = await task(l.t.id);
    chk("S8 ★ 답도 없고 뜨지도 않았으면 기다린 뒤 다시 띄운다", l.r.status === "ok" && before.status === "running" && mid.status === "queued" && x.status === "running" && x.attempt === 2 && box.of(l.t.id).length === 1 && (await revoked(l.t.session_id)) === true, { before, mid, x });
    box.exit(box.last(l.t.id), [says("끝")]); await tick(); await clean("S8");
    box.mode = "drop"; const v = await give(); box.mode = "ok"; box.say(v.u, INIT, USED); box.vanish(v.u); await lapse(v.t); await tick(); await tick(); const vx = await task(v.t.id);
    chk("S8' ★ 떠서 일하던 판이 기록되기 전에 사라졌으면(박스가 다시 떴다) 실패로 닫는다 — 뜨지 않은 것으로 보고 처음부터 또 돌리지 않는다", vx.status === "failed" && /종료 기록 없이 사라졌다/.test(vx.error) && box.of(v.t.id).length === 1 && vx.attempt === 1, vx); await clean("S8'");
    box.mode = "drop"; const n = await give(); box.mode = "ok"; await lapse(n.t); box.deaf = true; await tick(); const [s] = (await runOf(n.t)).segs, nj = await job(n.t); await tick(); box.deaf = false; const asked = box.did("status", n.u).length; await tick(); const still = await job(n.t); await lapse(n.t); await tick();
    chk("S9 ★ 떴는지 볼 수도 없으면 그대로 두고 30초 뒤에 다시 본다", nj.status === "starting" && Math.abs(new Date(s.lease_until) - Date.now() - 30_000) < 5000 && asked === 1 && still.status === "starting" && (await job(n.t)).status === "running", { s, asked, still });
    chk("S9' 시간 상한은 뒤늦게 안 때가 아니라 부탁한 때부터 잰다", +new Date((await job(n.t)).started_at) === +new Date(nj.created_at) && +new Date((await task(n.t.id)).started_at) === +new Date(nj.created_at), nj); box.exit(n.u, [says("끝")]); await tick(); await clean("S9");
    box.mode = "drop"; const e = await give(); box.mode = "ok"; await lapse(e.t); await refusing("org_agent_job", "NEW.status='running'", tick); const kept = await job(e.t); await tick();
    chk("S9‴ ★ 떠 있는 판을 적다가 오류가 났으면 그대로 두고 다음 틱에 다시 한다 — 못 뜬 것으로 닫으면 둘이 함께 돈다", kept.status === "starting" && (await job(e.t)).status === "running" && box.of(e.t.id).length === 1, kept); box.exit(e.u, [says("끝")]); await tick(); await clean("S9‴");
    box.mode = "lost"; const w = await give(); box.mode = "ok"; box.deaf = true; const back = (sec) => sql(`UPDATE org_agent_job SET created_at = now() - make_interval(secs => $2) WHERE id = (SELECT max(j.id) FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment WHERE s.run_id=(SELECT agent_run FROM org_task WHERE id=$1))`, [w.t.id, sec]);
    await back(3600 + 299); await lapse(w.t); await tick(); const wait = await job(w.t); await back(3600 + 301); await lapse(w.t); await tick(); const over = await job(w.t), wx = await task(w.t.id); box.deaf = false;
    chk("S9'' ★ 창구가 내내 답하지 않아도 끝이 있다 — 남긴 글도 없이 시간 상한에서 5분이 지나면 뜨지 못한 것으로 닫고 다시 띄운다", wait.status === "starting" && over.status === "failed" && wx.status === "queued", { wait, over, wx }); await sql(`UPDATE org_agent_job SET ended_at = ended_at - interval '20 seconds' WHERE NOT reaped`); await sweep(); await due(w.t); await tick(); box.exit(box.last(w.t.id), [says("끝")]); await tick(); await clean("S9''"); }

  // ── S10 · S11 취소 ──
  { const { t, u } = await give(); box.say(u, INIT); box.slow = true; await cap("delegate_cancel", { id: Number(t.id) }); await tick(); await tick(); const mid = await job(t), midRun = await runOf(t); box.die(u); box.slow = false; await tick(); const x = await job(t), run = await runOf(t);
    chk("S10 ★ 도는 판을 취소하면 멈추라고 하고, 종료 줄이 있어도 유닛이 사라질 때까지 작업을 열어 둔다", (await task(t.id)).status === "canceled" && box.did("stop", u).length >= 1 && mid.status === "running" && mid.cancel_requested && midRun.ended_at === null && x.status === "canceled" && x.reaped && run.state === "cancelled" && (await revoked(t.session_id)) === true, { mid, x, run }); await clean("S10");
    chk("S10' ★ 취소한 판의 폴더는 남긴다 — 그때까지 한 일을 볼 수 있다. 유닛은 비운다", fs.existsSync(u.dir) && (await cap("delegate_logs", { id: Number(t.id) })).chunk.includes("init"));
    const k = await give(), wrote = (msAgo) => fs.utimesSync(path.join(k.u.dir, "stream.jsonl"), new Date(Date.now() - msAgo), new Date(Date.now() - msAgo)); box.say(k.u, INIT); box.slow = true; await cap("delegate_cancel", { id: Number(k.t.id) }); await tick(); box.deaf = true; await tick(); const k0 = await job(k.t); wrote(100_000); await tick(); const k1 = await job(k.t); wrote(121_000); await tick(); const k2 = await job(k.t); box.deaf = box.slow = false; box.die(k.u); await rereap();
    chk("S10'' ★ 남은 것이 있는지 창구가 답하지 않으면 곧바로 닫지 않는다. 내내 답하지 않으면 종료 줄이 적힌 지 2분 뒤에 닫는다", k0.status === "running" && k1.status === "running" && k2.status === "canceled" && !k2.reaped && (await job(k.t)).reaped, { k0, k1, k2 }); await clean("S10''");
    box.mode = "drop"; const a = await give(); box.mode = "ok"; await cap("delegate_cancel", { id: Number(a.t.id) }); const aj = await job(a.t); await lapse(a.t); for (let i = 0; i < 3; i++) await tick(); const ax = await job(a.t);
    chk("S11 ★ 답을 기다리는 사이 취소 — 뒤늦게 떠 있는 것을 알아도 멈춘다", aj.status === "starting" && aj.cancel_requested && ax.status === "canceled" && ax.reaped && (await runOf(a.t)).state === "cancelled" && !a.u.state && (await task(a.t.id)).status === "canceled", { aj, ax }); await clean("S11");
    box.mode = "lost"; const b = await give(); box.mode = "ok"; await cap("delegate_cancel", { id: Number(b.t.id) }); await lapse(b.t); await tick(); await tick();
    chk("S11' 취소했고 뜨지도 않았으면 닫기만 한다 — 다시 띄우지 않는다", (await runOf(b.t)).state === "cancelled" && (await task(b.t.id)).status === "canceled" && box.of(b.t.id).length === 0 && (await job(b.t)).reaped, await runOf(b.t)); await clean("S11'");
    box.onLaunch = async (u) => { box.onLaunch = null; await cap("delegate_cancel", { id: u.task }); }; const c = await give(), cj = await job({ id: box.all.at(-1).task }), cu = box.all.at(-1); await tick(); await tick();
    chk("S11'' ★ 띄우는 도중 취소 — 뜬 판을 도는 것으로 적고 나서 멈춘다. 아무도 보지 않는 판이 남지 않는다", cj.status === "running" && cj.cancel_requested && !cu.state && (await job({ id: cu.task })).status === "canceled" && (await runOf({ id: cu.task })).state === "cancelled", { c: c.r, cj }); await clean("S11''"); }

  // ── S12 · S13 · S14 · S15 시간 상한 · 무출력 · 늦게 봄 · 사라짐 ──
  { const { t, u } = await timed(600); box.say(u, INIT, USED); await aged(t, 599); await tick(); const early = box.did("stop", u).length; await aged(t, 601); await tick(); await tick(); const x = await task(t.id), jx = await job(t);
    chk("S12 ★ 시간 상한이 지나면 멈추고 그 까닭으로 닫는다 — 다시 돌리지 않는다", early === 0 && box.did("stop", u).length === 1 && x.status === "failed" && x.error === "timeout(600s)" && jx.status === "timeout" && x.result.metrics?.tool_calls === 1 && x.result.account_moves === undefined && fs.existsSync(u.dir), { early, x, jx }); await clean("S12");
    const h = await timed(600); box.say(h.u, INIT); box.deaf = true; await aged(h.t, 600 + 299); await tick(); const wait = await task(h.t.id), n1 = box.did("stop", h.u).length; await tick(); const n2 = box.did("stop", h.u).length; await aged(h.t, 600 + 301); await tick(); const hx = await task(h.t.id), hj = await job(h.t);
    chk("S12' ★ 상한이 지나도록 창구가 답하지 않으면 유닛이 멈췄을 때를 넘겨 닫는다 — 닫지 않으면 그 정기 작업의 차례가 모두 건너뛰어진다", wait.status === "running" && hx.status === "failed" && hx.error === "timeout(600s)" && hj.status === "timeout" && !hj.reaped && (await runOf(h.t)).state === "failed", { wait, hx, hj });
    chk("S12'' ★ 답이 없는 창구에 틱마다 멈추라고 하지 않는다", n1 === 1 && n2 === 1, { n1, n2 }); box.deaf = false;
    await rereap(); chk("S12‴ 창구가 돌아오면 남은 판을 멈추고 걷는다", !h.u.state && (await job(h.t)).reaped); await clean("S12'");
    const e = await timed(600); box.say(e.u, INIT); box.slow = true; await aged(e.t, 601); await tick(); await aged(e.t, 600 + 299); await tick(); const e1 = await task(e.t.id); await aged(e.t, 600 + 301); await tick(); const e2 = await task(e.t.id), ej = await job(e.t); box.slow = false; box.die(e.u); await rereap();
    chk("S12⁵ ★ 멈추라고 한 유닛이 끝내 사라지지 않아도 상한에서 5분이 지나면 닫는다", e1.status === "running" && e2.status === "failed" && e2.error === "timeout(600s)" && ej.status === "timeout" && !ej.reaped && (await job(e.t)).reaped, { e1, e2, ej }); await clean("S12⁵");
    const o = await give(); box.exit(o.u, [says("절반만 정리했다")], { code: 0, result: "oom-kill" }); await tick(); const ox = await task(o.t.id); chk("S12⁗ ★ 종료 코드가 0 이어도 systemd 가 실패로 본 판은 실패다", ox.status === "failed" && ox.result.exit === null && /oom-kill/.test(ox.error), ox); await clean("S12⁗");
    const a = await give(); await aged(a.t, 301); await tick(); await tick(); const ax = await task(a.t.id), b = await give(); box.say(b.u, INIT); await aged(b.t, 301); await tick();
    chk("S13 ★ 한 줄도 내지 않은 판만 무출력으로 끊는다", ax.status === "failed" && /무출력 stall\(300s\)/.test(ax.error) && /중앙 샌드박스/.test(ax.error) && (await task(b.t.id)).status === "running" && box.did("stop", b.u).length === 0, { ax }); box.exit(b.u, [says("끝")]); await tick(); await clean("S13");
    const c = await timed(600); await aged(c.t, 5000); box.exit(c.u, [says("제때 끝났다")], { at: Date.now() - 4500_000 }); await tick();
    chk("S14 ★ 제때 끝난 판을 늦게 봤으면(게이트웨이가 내려가 있었다) 그 결과를 쓴다", (await task(c.t.id)).status === "done" && (await task(c.t.id)).result.summary === "제때 끝났다", await task(c.t.id)); await clean("S14");
    const d = await give(); box.say(d.u, INIT); box.vanish(d.u); await tick(); const dx = await task(d.t.id); await tick();
    chk("S15 ★ 종료 기록 없이 사라진 판 — 실패로 닫고 다시 띄우지 않는다", dx.status === "failed" && /종료 기록 없이 사라졌다/.test(dx.error) && dx.result.exit === null && box.of(d.t.id).length === 1 && box.did("stop", d.u).length === 0, dx); await clean("S15"); }

  // ── S16 · S17 · S18 · S19 계정 ──
  const guide=(await at("agent-runtime/guidance.js")).defaultGuide(true);
  const instructions="## 공통 안내\n"+guide.common+"\n\n## 이번 실행 안내\n"+guide.purposes.collect+"\n\n자료를 정리해";
  for (const fresh of [false,true]) for (const [why, line, code] of [["한도", LIMIT, "limit"], ["로그인", GONE, "login"], ["구독", OFF, "plan"]]) {
    await useGuide(fresh);
    const expected=fresh ? instructions : "자료를 정리해";
    const n = [await notices("won"), await notices("kim"), await notices("boss")], { t, u } = await give(); box.exit(u, [line], { code: 1 }); await tick(); const x = await task(t.id), u2 = box.last(t.id), run = await runOf(t), b = await blockOf(acct("kim"));
    chk(`S16 ${fresh?'새':'기존'} 웍스 ★ 시작도 못 하고 ${why} 때문에 끝났으면 같은 실행에서 다음 계정으로 잇는다`, x.status === "running" && x.attempt === 2 && x.ai_account === SANG && x.result.account_from === "workspace" && x.result.account_moves.length === 1 && x.result.account_moves[0].code === code && !J(x.result.account_moves).includes("kim") && u2.creds.anthropic === tok(3) && u.files["prompt.txt"] === expected && u2.files["prompt.txt"] === expected && Number(run.id) === Number(t.agent_run) && run.segs.length === 2 && run.segs[1].why === "continue" && run.segs[1].account?.account?.id === "sang" && run.segs[1].account.why === "workspace" && (b.limitedUntil !== null || b.refusedAt !== null), { x, run, b });
    chk(`S16' 앞 판은 걷고, 정기 작업은 켜져 있고, 아무에게도 알리지 않는다(${why})`, !fs.existsSync(u.base) && (await revoked(t.session_id)) === true && (await revoked(x.session_id)) === false && (await cronOn()) && J([await notices("won"), await notices("kim"), await notices("boss")]) === J(n));
    box.exit(u2, [says("이어서 끝냈다")]); await tick(); const y = await task(t.id); chk(`S16'' 다음 계정으로 끝난 것으로 남는다(${why})`, y.status === "done" && y.result.summary === "이어서 끝냈다" && y.result.account_moves.length === 1 && (await runOf(t)).state === "done", y); await clean("S16"); }
  { await claudeIn("lee", 4); await inT(() => store.assignAccount(itemsPool, acct("lee"), { agentKey: "keeper", owner: "lee", ref: null })); const { t, u } = await give(); box.exit(u, [LIMIT], { code: 1 }); await tick(); const x = await task(t.id);
    chk("S16⁵ ★ 맡은 에이전트에 할당된 계정이 더 있으면 워크스페이스 계정보다 먼저 쓴다 — 접수할 때와 같은 차례다", x.ai_account === "login:anthropic:lee" && x.result.account_from === "assigned" && box.last(t.id).creds.anthropic === tok(4), x); box.exit(box.last(t.id), [says("끝")]); await tick(); await inT(() => store.unassignAccount(itemsPool, acct("lee"), "keeper")); await clean("S16⁵"); }
  { const { t, u } = await give(); box.exit(u, [INIT], { code: 1, err: "Failed to authenticate. API Error: 401 OAuth access token has been revoked.\n" }); await tick();
    chk("S16‴ 스트림에 까닭이 없고 stderr 에만 있어도 잇는다", (await task(t.id)).ai_account === SANG, await task(t.id)); box.exit(box.last(t.id), [says("끝")]); await tick(); await clean("S16‴"); }
  { const { t, u } = await give(); box.exit(u, [], { code: 1, err: "Failed to authenticate. API Error: 401 OAuth access token has been revoked.\n" }); await tick(); const b = await blockOf(acct("kim"));
    chk("S16⁗ ★ 한 줄도 내지 못한 거절도 그 계정에 적고 잇는다 — 종료 줄을 판이 한 말로 읽으면 일을 한 판이 된다", (await task(t.id)).ai_account === SANG && b.refusedAt !== null, { t: await task(t.id), b }); box.exit(box.last(t.id), [says("끝")]); await tick(); await clean("S16⁗"); }
  { const { t, u } = await give(); box.exit(u, [INIT, USED, LIMIT], { code: 1 }); await tick(); const x = await task(t.id);
    chk("S17 ★ 일을 하다 한도에 닿은 판은 잇지 않고 닫는다 — 계정에는 한도를 적는다", x.status === "failed" && x.result.account_moves === undefined && box.of(t.id).length === 1 && (await blockOf(acct("kim"))).limitedUntil !== null && (await cronOn()), x); await clean("S17"); }
  { const BLOCKED = { limitedUntil: Date.now() + H, refusedAt: null }; for (const a of [acct("sang"), acct("won")]) await block(a, BLOCKED); const n = [await notices("won"), await notices("kim"), await notices("boss")], { t, u } = await give(); box.exit(u, [GONE], { code: 1 }); await tick(); const x = await task(t.id);
    chk("S18 ★ 같은 AI 로 이을 계정이 없으면 닫는다 — 정기 작업을 끄지 않고 여기서는 알리지 않는다", x.status === "failed" && x.result.account_moves === undefined && !/이어서 쓸/.test(x.error) && (await cronOn()) && J([await notices("won"), await notices("kim"), await notices("boss")]) === J(n), { x }); await clean("S18");
    const real = logins.sourceOf, y = await give(); logins.sourceOf = async () => { throw new Error("자리에 닿지 않는다"); }; box.exit(y.u, [GONE], { code: 1 }); await tick(); logins.sourceOf = real; const yx = await task(y.t.id);
    chk("S18'' 이을 계정을 확인하지 못했으면 닫는다 — 다음 차례가 다시 고른다", yx.status === "failed" && box.of(y.t.id).length === 1 && (await cronOn()) && (await blockOf(acct("kim"))).refusedAt !== null, yx); await clean("S18''");
    const m = await give(); await sql(`UPDATE org_task SET result = COALESCE(result,'{}'::jsonb) || $2::jsonb WHERE id=$1`, [m.t.id, J({ account_moves: Array.from({ length: 4 }, () => ({ account: SANG, code: "limit", until: null, said: null })) })]); box.exit(m.u, [LIMIT], { code: 1 }); await tick();
    chk("S18' 네 번 이었으면 더 잇지 않는다 — 알리는 것도 다음 접수의 몫이다", (await task(m.t.id)).status === "failed" && !/이어 가서/.test((await task(m.t.id)).error) && box.of(m.t.id).length === 1 && (await cronOn()), await task(m.t.id)); await clean("S18'"); }
  { const t0 = await inT(() => tasks.createTask({ requester: "won", requesterSession: "cron:t-distill#own", prompt: "p", harness: "claude", execProfile: "context" })), n = await notices("won"); await inT(() => sched.tryAssignNow(t0)); const t = await task(t0.id), u = box.last(t.id); box.exit(u, [GONE], { code: 1 }); await tick(); const x = await task(t.id);
    chk("S19 ★ 고른 계정이 없는 판(의뢰자의 자격)이 거절되면 종전 그대로다 — 잇지 않고, 정기 작업을 멈추고 의뢰자에게 알린다", t.ai_account === null && t.agent_run !== null && u.creds.anthropic === tok(1) && x.status === "failed" && x.result.auth_failure && !(await cronOn()) && (await notices("won")) > n, { t, x }); await sql(`UPDATE org_cron SET enabled=true WHERE id='t-distill'`); await sql(`UPDATE org_distiller SET enabled=true`); await sql(`UPDATE org_task SET finished_at = now() - interval '9 days' WHERE id=$1`, [t.id]); await clean("S19");
    const z = await inT(() => tasks.createTask({ requester: "sang", requesterSession: "cron:t-distill#none", prompt: "p", harness: "codex", execProfile: "context" })), said = await inT(() => sched.tryAssignNow(z)); await tick();
    chk("S19' ★ 자격이 없으면 띄우지 않고 그 자리에서 닫는다 — 실행도 닫힌다", said.code === "no_credential" && (await task(z.id)).status === "failed" && (await task(z.id)).result.reason === "no_credential" && (await runOf(z)).state === "failed" && box.of(z.id).length === 0 && (await jobs(z)).length === 0, { said, z: await task(z.id), run: await runOf(z) }); await clean("S19'");
    //  접수할 때 고른 계정이 줄에 있는 사이 쓸 수 없게 됐다.
    box.mode = "busy"; const q0 = await give(); box.mode = "ok"; await sql(`DELETE FROM member_secret WHERE owner=$1 AND kind='claude_setup_token'`, [memberOwner("kim")]); await due(q0.t); await tick(); await tick(); const qx = await task(q0.t.id), qr = await runOf(q0.t); await claudeIn("kim", 2);
    chk("S19'' ★ 줄에 있는 사이 고른 계정의 로그인이 풀리면 띄우지 않고 닫는다 — 실행도 닫힌다", q0.t.status === "queued" && q0.t.ai_account === KIM && qx.status === "failed" && qx.result.reason === "account_lost" && qr.state === "failed" && box.of(q0.t.id).length === 0 && (await cronOn()), { q: q0.t, qx, qr }); await clean("S19''"); }

  // ── S20 같은 ChatGPT 로그인 ──
  { const DONE = [{ type: "item.completed", item: { type: "agent_message", text: "끝" } }], fresh = chatgpt("acct-won", "2026-12-20T00:00:00Z"), a = await give({ harness: "codex" }), b = await give({ harness: "codex" });
    chk("S20 ★ 갱신 토큰까지 준 로그인으로는 한 번에 하나만 돈다 — 둘째는 자리도 잡지 않고 줄에 있다", a.t.ai_account === "login:openai:won" && a.t.status === "running" && b.r.summary.queued === true && b.t.status === "queued" && b.t.attempt === 0 && (await jobs(b.t)).length === 0 && !b.u, { a: a.t, b: b.r });
    //  끝이 적히는 순간 저장된 로그인을 적어 둔다 — 적힌 뒤에 거두면 다른 게이트웨이가 그 사이에 낡은 로그인으로 다음 판을 띄운다.
    const SECRET = `(SELECT m.secret_enc::text FROM member_secret m WHERE m.owner='${memberOwner("won")}' AND m.kind='codex_auth_json' AND m.scope_key='')`, was = (await rows(`SELECT ${SECRET} AS v`))[0].v;
    await owner(`CREATE TABLE probe(v text)`); await owner(`CREATE FUNCTION probe_end() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN INSERT INTO probe SELECT ${SECRET}; RETURN NEW; END $$`); await owner(`CREATE TRIGGER probe_end AFTER UPDATE ON org_agent_job FOR EACH ROW WHEN (NEW.status='done' AND OLD.status='running') EXECUTE FUNCTION probe_end()`);
    box.exit(a.u, DONE, { ret: fresh }); await tick(); const bx = await task(b.t.id), bu = box.last(b.t.id), seen = (await owner(`SELECT v FROM probe`)).map((x) => x.v); await owner(`DROP TRIGGER probe_end ON org_agent_job`); await owner(`DROP FUNCTION probe_end()`); await owner(`DROP TABLE probe`);
    chk("S20⁗ ★ 갱신한 로그인을 먼저 거두고 끝을 적는다", !!was && seen.length === 1 && !!seen[0] && seen[0] !== was, { n: seen.length, was: !!was, now: !!seen[0], same: seen[0] === was });
    chk("S20' ★ 앞의 것이 갱신한 로그인을 거둔 뒤에 둘째가 그것으로 뜬다", (await codexOf("won")) === fresh && bx.status === "running" && bu.creds["codex-auth"] === fresh, { bx }); box.exit(bu, DONE); await tick(); await clean("S20");
    //  두 게이트웨이가 함께 고르면 읽었을 때는 둘 다 자리가 있다 — 자리를 잡는 거래가 다시 본다.
    const [c, d] = await Promise.all(["c", "d"].map((l) => inT(() => tasks.createTask({ requester: "won", requesterSession: `cron:t-distill#${l}`, prompt: "p", harness: "codex", execProfile: "context", aiAccount: "login:openai:won" })))), pick = { id: "central", running: 0, capacity: 4 };
    const got = await Promise.all([c, d].map((t) => inT(() => sandboxed.startSandboxed(t, pick))));
    chk("S20'' ★ 두 게이트웨이가 함께 띄워도 하나만 자리를 잡는다", J(got.map((r) => r.assigned).sort()) === "[false,true]" && got.find((r) => !r.assigned).code === "capacity" && box.of(c.id).length + box.of(d.id).length === 1, got);
    { const x = box.last(c.id) ?? box.last(d.id), y = x.task === Number(c.id) ? d : c; box.slow = true; await cap("delegate_cancel", { id: x.task }); await tick(); await tick(); const held = await task(y.id); box.slow = false; box.die(x); await tick(); const after = await task(y.id);
      chk("S20‴ ★ 취소한 판이 아직 멈추지 않았으면 같은 로그인의 다음 판을 띄우지 않는다", held.status === "queued" && /멈추는 중/.test(held.result?.last_assign?.reason ?? "") && after.status === "running", { held, after }); }
    const first = box.last(c.id)?.state ? box.last(c.id) : box.last(d.id); box.exit(first, DONE); await tick(); const second = [c, d].map((t) => box.last(t.id)).find((u) => u && u !== first); if (second) box.exit(second, DONE); await tick(); await clean("S20''");
    //  앞 버전이 띄운 판이 아직 돈다 — 고를 때 읽은 뒤에 떴으면 자리를 잡는 거래만 본다.
    const old = await legacy({ harness: "codex", account: "login:openai:won", running: true }), n = await inT(() => tasks.createTask({ requester: "won", requesterSession: "cron:t-distill#n", prompt: "p", harness: "codex", execProfile: "context", aiAccount: "login:openai:won" })), held = await inT(() => sandboxed.startSandboxed(n, pick));
    chk("S20⁵ ★ 앞 버전이 띄운 같은 로그인의 판도 센다", old.status === "running" && old.agent_run === null && !held.assigned && held.code === "capacity" && box.of(n.id).length === 0, { old, held });
    const prev = await launchOld(old), newer = chatgpt("acct-won", "2026-12-25T00:00:00Z");
    box.exit(prev, DONE, { ret: newer }); await tick();
    const next = box.last(n.id), done = await task(old.id);
    chk("S20⁷ ★ 앞 서버의 판을 다시 띄우지 않고 종료를 받아 갱신된 로그인으로 다음 일을 시작한다",
      done.status === "done" && done.attempt === 1 && done.result.summary === "끝" && box.of(old.id).length === 1 && (await job(old))?.reaped && await revoked(old.session_id) && (await codexOf("won")) === newer && next?.creds["codex-auth"] === newer, { status: done.status, started: !!next });
    if (next) box.exit(next, DONE); await tick(); await clean("S20⁵");
    //  남의 로그인에는 접근 토큰만 준다. 판이 갱신하지 못하니 함께 돌아도 풀리지 않는다.
    await codexIn("kim", chatgpt("acct-kim")); await inT(() => store.assignAccount(itemsPool, acct("kim", "openai"), { agentKey: "keeper", owner: "kim", ref: null })); const x = await give({ harness: "codex" }), y = await give({ harness: "codex" }), file = JSON.parse(x.u.creds["codex-auth"]);
    chk("S20⁶ ★ 접근 토큰만 준 로그인으로는 둘이 함께 돈다", x.t.ai_account === "login:openai:kim" && y.t.ai_account === "login:openai:kim" && [x, y].every((v) => v.t.status === "running") && file.tokens.account_id === "acct-kim" && !J(file).includes("rt-"), { x: x.t, y: y.t }); box.exit(x.u, DONE); box.exit(y.u, DONE); await tick(); await inT(() => store.unassignAccount(itemsPool, acct("kim", "openai"), "keeper")); await clean("S20⁶"); }

  // ── S21 · S22 · S24 도는 동안 바뀌는 것 ──
  { const { t, u } = await give(); box.say(u, INIT); await sql(`UPDATE org_agent_job SET last_tick_at = now() - interval '91 seconds', started_at = now() - interval '91 seconds' WHERE status='running'`); await sweep(); chk("S22 ★ 말이 없는 판을 답이 끊긴 것으로 보지 않는다", (await job(t)).status === "running" && !(await job(t)).cancel_requested);
    await inT(async () => { const s = ["items", "context", "memory", "admin", "runtime"]; await upsertMember({ id: "won", display_name: "won", state: "inactive", identities: [{ system: "lvly_account", external_id: "boxrun-won" }], scopes: s }, "pgt"); });
    await sweep(); const asked = await job(t); await tick(); await tick(); const x = await task(t.id); await inT(() => upsertMember({ id: "won", display_name: "won", state: "active", identities: [{ system: "lvly_account", external_id: "boxrun-won" }], scopes: ["items", "context", "memory", "admin", "runtime"] }, "pgt"));
    chk("S21 ★ 도는 사이 의뢰자가 비활성이 되면 멈추고 그 까닭으로 닫는다", asked.cancel_requested && !u.state && x.status === "failed" && x.result.reason === "stopped" && /활성 구성원이 아닙니다/.test(x.error) && (await runOf(t)).ended_at, { asked, x }); await clean("S21");
    const w = await give(); box.exit(w.u, [LIMIT], { code: 1 }); await inT(() => Promise.all([live.sweepDelegated(), live.sweepDelegated(), live.sweepDelegated()])); await tick(); const wx = await task(w.t.id), wr = await runOf(w.t);
    chk("S24 ★ 두 게이트웨이가 함께 봐도 한 번만 끝나고 한 번만 잇는다", wx.attempt === 2 && wx.result.account_moves.length === 1 && wr.segs.length === 2 && box.of(w.t.id).length === 2, { wx, wr }); box.exit(box.last(w.t.id), [says("끝")]); await tick(); await clean("S24");
    box.mode = "drop"; const g = await give(); box.mode = "ok"; await lapse(g.t); await inT(() => Promise.all([sandboxed.watchSandboxed(), sandboxed.watchSandboxed()])); const gj = await job(g.t); chk("S24' 떴는지를 함께 확인해도 한 번만 적는다", gj.status === "running" && gj.reaped === false && (await runOf(g.t)).segs.length === 1, gj); box.exit(g.u, [says("끝")]); await tick(); await clean("S24'");
    box.mode = "busy"; const s = await give(); box.mode = "ok"; await due(s.t); await tick(); const old = await inT(() => sandboxed.startSandboxed({ ...s.t, status: "queued", attempt: 0 }, { id: "central", running: 0, capacity: 4 }));
    chk("S24'' ★ 낡은 행을 든 게이트웨이는 자리를 잡지 못한다", old.assigned === false && old.code === "in_flight" && box.of(s.t.id).length === 1, old); box.exit(box.last(s.t.id), [says("끝")]); await tick(); await clean("S24''"); }

  { const { t, u } = await give(); box.exit(u, [says("끝")]); const j = await job(t), at0 = { exit: 0, stop: null, summary: "끝", failure: "", said: "", conversation: null, error: "", metrics: null, tz: "UTC" };
    await sql(`UPDATE org_agent_job SET status='done', result=$2, exit_code=0, ended_at=now() - interval '9 seconds' WHERE id=$1`, [j.id, J({ work: at0 })]); await tick(); const early = await task(t.id); await sql(`UPDATE org_agent_job SET ended_at = now() - interval '11 seconds' WHERE id=$1`, [j.id]); await tick(); const x = await task(t.id);
    chk("S24‴ ★ 끝을 적고 접수 기록을 맞추기 전에 게이트웨이가 내려갔으면 틱이 맞춘다", early.status === "running" && x.status === "done" && x.result.summary === "끝" && (await runOf(t)).state === "done", { early, x }); await sweep(); await clean("S24‴");
    const two = [await give(), await give()]; for (const v of two) { box.exit(v.u, [says("끝")]); await sql(`UPDATE org_agent_job SET status='done', result=$2, exit_code=0, ended_at=now() - interval '11 seconds' WHERE id=$1`, [(await job(v.t)).id, J({ work: at0 })]); }
    const seg = (await runOf(two[0].t)).segs[0].id; await refusing("org_agent_run_segment", `NEW.id=${seg}`, tick); const got = await Promise.all(two.map((v) => task(v.t.id))); await tick();
    chk("S24⁗ ★ 하나를 맞추지 못해도 나머지는 맞춘다", got[0].status === "running" && got[1].status === "done" && (await task(two[0].t.id)).status === "done", got.map((g) => g.status)); await sweep(); await clean("S24⁗");
    //  다른 게이트웨이 — 같은 코드지만 제 기억(settling)을 따로 지닌다. 한 프로세스 안의 겹침은 그 기억이 막으므로 여기서는 저장소의 자물쇠만 남는다.
    const other = await at("agent-runtime/delegated-live.js?other"), mark = (await rows(`SELECT result FROM org_agent_job WHERE status='failed' AND result::text LIKE '%weekly limit%' ORDER BY id DESC LIMIT 1`))[0].result, w = await give(), wj = await job(w.t); box.exit(w.u, [LIMIT], { code: 1 });
    await sql(`UPDATE org_agent_job SET status='failed', result=$2, exit_code=1, ended_at=now() WHERE id=$1`, [wj.id, J(mark)]); await inT(() => Promise.all([live.delegatedEnded(Number(wj.id)), other.delegatedEnded(Number(wj.id))])); const wx = await task(w.t.id), wr = await runOf(w.t); await tick(); const again = await task(w.t.id); box.exit(box.last(w.t.id), [says("끝")]); await tick();
    chk("S24⁵ ★ 두 게이트웨이가 같은 끝을 함께 맞춰도 한 번만 잇는다", wx.status === "queued" && wx.result.account_moves.length === 1 && wr.segs.length === 1 && wr.segs[0].state === "ended" && wr.state === "resuming" && wr.ended_at === null && again.attempt === 2 && box.of(w.t.id).length === 2 && (await task(w.t.id)).status === "done" && (await runOf(w.t)).state === "done", { wx, wr, again }); await sql(`UPDATE org_agent_job SET ended_at = ended_at - interval '20 seconds' WHERE NOT reaped`); await sweep(); await clean("S24⁵"); }

  // ── 걷기 ──
  { const { t, u } = await give(); box.exit(u, [says("끝")]); box.deaf = true; await tick(); const mid = await job(t); box.deaf = false; await sweep(); const early = await job(t); await sql(`UPDATE org_agent_job SET ended_at = ended_at - interval '20 seconds' WHERE NOT reaped`); await sweep();
    chk("C1 ★ 창구가 답하지 않아 걷지 못했으면 다음 감시가 다시 걷는다 — 접수 기록은 이미 닫혔다", (await task(t.id)).status === "done" && mid.status === "done" && !mid.reaped && !early.reaped && (await job(t)).reaped && !fs.existsSync(u.base), { mid, early }); await clean("C1");
    //  닫은 뒤에야 떴다고 알게 된 판 — 띄워 달라는 부탁의 답이 임대보다 늦게 왔다.
    box.before = async (h) => { box.before = null; await lapse({ id: h.task_id }); await tick(); }; const renewed = chatgpt("acct-won", "2026-12-27T00:00:00Z"), g = await give({ harness: "codex" }), late = box.all.at(-1), gj = (await jobs({ id: late.task }))[0]; fs.writeFileSync(path.join(late.dir, "ret"), renewed); chk("C2 ★ 닫은 뒤에야 뜬 판은 다시 걷을 것으로 적는다", gj.status === "failed" && gj.reaped === false && late.state === "active", { g: g.r, gj });
    await sql(`UPDATE org_agent_job SET ended_at = ended_at - interval '20 seconds' WHERE NOT reaped`); await sweep(); await sweep(); chk("C2' ★ 그 판을 멈추고, 갱신한 로그인을 거두고, 치운다", !late.state && (await jobs({ id: late.task }))[0].reaped && !fs.existsSync(late.base) && (await codexOf("won")) === renewed, { late: late.state }); await due({ id: late.task }); await tick(); box.exit(box.last(late.task), [says("끝")]); await tick(); chk("C2'' 위탁은 다시 뜬 판으로 끝난다", (await task(late.task)).status === "done", await task(late.task)); await clean("C2"); }
  { const { t, u } = await give(); await aged(t, 200); box.exit(u, [LIMIT], { code: 1, at: Date.now() - 121_000 }); box.deaf = true; await tick(); box.deaf = false; const u2 = box.last(t.id); box.exit(u2, [INIT, USED, says("읽지 못했다", true)], { code: 1 }); await tick(); const left = (await jobs(t))[0]; await sql(`UPDATE org_agent_job SET ended_at = ended_at - interval '20 seconds' WHERE NOT reaped`); await sweep();
    chk("C3 ★ 넘어가기 전의 판을 뒤늦게 걷을 때는 위탁이 실패했어도 폴더를 지운다 — 마지막 판의 것만 남긴다", (await task(t.id)).status === "failed" && u2 !== u && !left.reaped && (await jobs(t))[0].reaped && !fs.existsSync(u.base) && fs.existsSync(u2.dir), { left }); await clean("C3"); }
  chk("Z 끝까지 어긋난 것이 없다", J(await tidy()) === J({ open: 0, jobs: 0, live: 0 }), await tidy());
});
await box.close(); relay.end();
