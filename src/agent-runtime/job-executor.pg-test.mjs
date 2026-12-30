// 대화 실행 ↔ 작업 컨테이너 관통 PG 통합 시험(#6667) — **실제 Postgres 필요**(node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-runtime/job-executor.pg-test.mjs
//
// 진짜인 것: 대화 코어 · 작업 표와 그 흐름(접수 → 자리 → 첫 말 → 박동 → 결과 → 감시) · 계정 판정과 저장 · 연결부(job-bridge). 가짜인 것: 컨테이너를 띄우는 자리와 그 안의 판 — 시험이 콜백을 대신 부른다.
//  J 띄우기와 자격 · L 도는 중 · R 결과와 이어 가기 · A 계정 · X 멈춤 · V 남이 못 본다.
import zlib from "node:zlib";
process.env.CONNECTOR_SECRET_KEY ||= "66".repeat(32);   // git 자격(H11)을 저장할 때 쓰는 열쇠 — 이 프로세스에서만
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { SINGLE_TENANT_ID } = await import(`${DIST}/db/tenant-column.js`);
const { createRuntime } = await import(`${DIST}/agent-runtime/runtime.js`);
const { createAccounts } = await import(`${DIST}/agent-runtime/account.js`);
const { createPicker } = await import(`${DIST}/ai-accounts/pick.js`);
const { providerOf } = await import(`${DIST}/ai-accounts/choose.js`);
const acct = await import(`${DIST}/ai-accounts/store.js`);
const { jobExecutor, outcomeOfJob, failureText } = await import(`${DIST}/agent-runtime/job-executor.js`);
const { troubleOf } = await import(`${DIST}/agent-runtime/account-plan.js`);
const bridge = await import(`${DIST}/agent-runtime/job-bridge.js`);
const rtStore = await import(`${DIST}/agent-runtime/store.js`);
const ports = await import(`${DIST}/agent-runtime/ports.js`);
const store = await import(`${DIST}/agent-jobs/store.js`);
const svc = await import(`${DIST}/agent-jobs/service.js`);
const { hashProxyToken } = await import(`${DIST}/ai-runs/live.js`);
const { nodePaneView } = await import(`${DIST}/agent-jobs/launch-node.js`);
const { CONFIG_DIR_PLACEHOLDER, JOB_DIR_PLACEHOLDER, WORK_DIR_PLACEHOLDER } = await import(`${DIST}/agent-jobs/runner.js`);
const { usedTools, PLAN_STOPPED } = await import(`${DIST}/agent-jobs/plan.js`);
const { DEFAULT_AGENT_JOB_POLICY } = await import(`${DIST}/org/policies/agent-job-policy.js`);
const X = await import(`${DIST}/agent-runtime/examples.js`);
const { U1, U2, D1, KEY_D1, KEY_T2 } = X;
const J = JSON.stringify;
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
const rows = async (sql, p = []) => (await itemsPool.query(sql, p)).rows;
const clean = async () => {
  const c = `SELECT id FROM org_agent_conversation WHERE installation_id LIKE 'pgj-%' OR installation_id='lively-work'`, r = `SELECT id FROM org_agent_run WHERE conversation_id IN (${c})`;
  await itemsPool.query(`DELETE FROM org_agent_job WHERE run_segment IS NOT NULL`);
  await itemsPool.query(`DELETE FROM org_agent_event WHERE conversation_id IN (${c})`);
  for (const t of ["org_agent_wait", "org_agent_run_input", "org_agent_run_segment"]) await itemsPool.query(`DELETE FROM ${t} WHERE run_id IN (${r})`);
  await itemsPool.query(`DELETE FROM org_agent_run WHERE conversation_id IN (${c})`);
  await itemsPool.query(`DELETE FROM org_agent_conversation WHERE installation_id LIKE 'pgj-%' OR installation_id='lively-work'`); await itemsPool.query(`DELETE FROM org_agent_inbound WHERE installation_id LIKE 'pgj-%' OR installation_id='lively-work'`);
  for (const t of ["org_ai_account", "org_ai_account_agent", "org_ai_agent_setting", "org_model_account_state"]) await itemsPool.query(`DELETE FROM ${t}`);
};
const LEASE = "sk-ant-oat01-" + "secretlease".repeat(3), SID = "0a1b2c3d-0000-4000-8000-00000000000";
const LIMIT = "You've hit your limit · resets 11pm (Asia/Seoul)", STEP = { id: "t1", name: "mcp__lively__knowledge_save", input: "{}", started_at: new Date().toISOString(), ended_at: null, is_error: false };
const ASK = { question: "어느 쪽?", options: [{ id: "a", label: "가안" }, { id: "b", label: "나안" }], multiple: false, allowText: false };
const SETUP = { builtin: true, home: "own", model: null, effort: null, node: null, timeoutMin: null };
const KIT = { files: [{ path: "agents/reviewer.md", text: "검토자" }, { path: "hooks/guard.mjs", text: "process.exit(0)" }], hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node \"$CLAUDE_CONFIG_DIR/hooks/guard.mjs\"" }] }] } };
const login = (id, provider = "anthropic") => ({ kind: "login", provider, id });
const chatgpt = (extra = {}) => J({ auth_mode: "chatgpt", tokens: { id_token: "demo", access_token: `demo.${Buffer.from(J({ exp: Math.floor(Date.now() / 1000) + 7200 })).toString("base64url")}.demo`, account_id: "test", refresh_token: "must-stay-at-gateway", ...extra } });
let n = 0, ev = 0;
function world(o = {}) {
  const w = { inst: `pgj-${++n}`, policy: new X.FixedPolicy(), messenger: new X.MemoryMessenger(), launched: [], nodeAsked: [], seatAsked: [], quick: [], delayed: [], revoked: [], login: new Set(), key: true, place: null, available: true, limits: { max_running: 5, max_running_per_member: 2 }, ...o };
  const later = (fn, ms) => { (ms <= 100 ? w.quick : w.delayed).push(fn); };
  //  login 에 든 사람만 중앙에 로그인해 있다. 아무도 없으면 워크스페이스 API 키로 돈다. 저장소와 고르는 규칙은 진짜다.
  const loggedIn = async (a) => w.login.has(a.id) && (!w.onlyProvider || a.provider === w.onlyProvider), activeHuman = async (m) => !w.gone?.has(m), refOf = async () => null;
  w.accounts = createAccounts({
    picker: createPicker({ workspaceRows: () => acct.workspaceRows(), ownedRows: (m) => acct.ownedRows(m), assignedRows: (agentKey) => acct.assignedRows({ agentKey }), oldChoice: async () => null, keysSetting: (k) => acct.keysSetting(k), activeHuman, seatOn: async () => false,
      workspaceKey: async () => ({ has: w.key, since: null }), dailyLimitUntil: async () => null, loggedIn, refOf, block: (a) => acct.blockOf(a), now: () => w.now ?? Date.now() }),
    surface: async () => true, runsOn: async () => ({ provider: providerOf(w.policy.setup?.model), modelUnset: !w.policy.setup?.model, place: w.place }), activeHuman, ownerOf: async (a) => (/^u\d$/.test(a.id) ? a.id : null), loggedIn, refOf, manages: async () => true, isAdmin: async () => true, defaultAgent: async () => "liv",
    audit: async () => {}, recheck: () => later(() => svc.sweepAgentJobs(w.jobs), 0), now: () => w.now ?? Date.now(),
  });
  w.jobs = {
    store, policy: async () => ({ ...DEFAULT_AGENT_JOB_POLICY, ...w.limits }), available: async () => w.available, launch: async (job, boot) => { w.launched.push({ id: job.id, boot }); return { container: "fake" }; }, kill: async () => {},
    assertJobAllowed: async (job) => { const k = await store.agentJobRecordAgent(job.id); if (k) await bridge.assertAccountStillAllowed(job, k, w.accounts); },
    listeningSince: () => 0, jobScopeCeiling: async () => null, callerCeiling: async () => null, jobDeniedTools: async () => [], jobEffort: (j) => store.agentJobEffort(j.id), jobMcpOnly: (j) => store.agentJobMcpOnly(j.id),
    jobToolAllowlist: (j) => store.agentJobToolAllowlist(j.id), jobSystem: (j) => store.agentJobAppInstructions(j.id), jobRecordAgent: (j) => store.agentJobRecordAgent(j.id),
    mintMcpToken: async (job) => { const c = await bridge.segmentOfJob(job.id); return c ? bridge.mintConversationToken(c.runId, 60) : null; },
    agentFolders: w.agentFolders,
    jobEnv: async (job, at) => (job.account_kind === "subscription" ? bridge.leasedEnv(job.account_member, async (m) => (w.login.has(m) ? LEASE : null)) : bridge.conversationProxyEnv((await bridge.segmentOfJob(job.id)).segmentId, at)),
    onJobEnded: async (job) => w.rt.segmentEnded(String(job.id)), onJobResult: async (job) => bridge.jobReported(job, w.rt, w.accounts),
    conversation: { is: async (id) => (await store.agentJobRunSegment(id)) !== null, kit: bridge.conversationKit, tick: (id, t) => bridge.tickConversation(id, t, w.rt) },
    revokeToken: async (h) => { w.revoked.push(h); }, assertProjectCwd: async () => {}, assertAppUsable: async () => {}, later, workspaceSlug: () => null, hex8: () => "0a1b2c3d", now: () => w.now ?? Date.now(),
  };
  w.exec = jobExecutor({ jobs: async () => w.jobs, jobOfSegment: store.agentJobOfSegment, appId: "agent-record", nodeSeat: async (id, sponsor) => { w.seatAsked.push([id, sponsor]); return w.seats?.[id] ?? id; }, nodeCheck: async (id, o) => { w.nodeAsked.push([id, o.sponsor, o.account.kind]); return w.nodes?.[id] ?? null; }, leaseState: async (m) => w.lease ?? (w.login.has(m) ? "ready" : "none") });
  w.rt = createRuntime({ policy: ports.policyPort, messenger: () => w.messenger, executor: w.exec, account: (q) => w.accounts.judge(q), isManager: async () => false, later, now: () => w.now ?? Date.now() });
  ports.registerPolicy(w.policy);
  w.drain = async () => { while (w.quick.length) await w.quick.shift()(); };
  w.send = async (kind, payload, s = {}) => { const r = await w.rt.receive(X.inbound(kind, payload, { workspaceId: SINGLE_TENANT_ID, installationId: w.inst, eventId: `j${++ev}`, ...s })); await w.drain(); return r; };
  w.say = (text, s = {}) => w.send("message", { text }, s);
  w.last = (id) => w.messenger.sent.filter((s) => s.event.runId === id).at(-1)?.event;
  w.jobsOf = async (runId) => rows(`SELECT j.* FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment WHERE s.run_id=$1 ORDER BY j.id`, [Number(runId.slice(1))]);
  /** 판이 섰다 — 첫 말을 하고 받은 것을 돌려준다. */
  w.boot = async (runId) => { const job = (await w.jobsOf(runId)).at(-1); const l = w.launched.find((x) => x.id === Number(job.id)); return { id: Number(job.id), ...(await svc.onBoot(Number(job.id), l.boot.secret ?? l.boot, w.jobs)) }; };
  w.tick = async (p, body = {}) => { const r = await svc.onTick(p.id, p.secret, { live: true, read: [], ...body }, w.jobs); await w.drain(); return r; };
  w.result = async (p, text, o = {}) => { const r = await svc.onResult(p.id, p.secret, { exit_code: 0, stopped: o.stopped ?? null, conversation_id: o.conv ?? `${SID}1`, result: text === null ? null : { text, is_error: o.error === true, subtype: o.error ? "error" : "success" }, stderr_tail: "", tail: "", read: o.read ?? [], ...(o.steps ? { steps: o.steps } : {}) }, w.jobs); await w.drain(); return r; };
  w.upload = (p, conv = `${SID}1`) => svc.onTranscript(p.id, p.secret, zlib.gzipSync(Buffer.from("{}")), conv, w.jobs);
  /** 워크스페이스 계정(앞에서부터) · 중앙에 로그인한 사람 · 리브에 할당한 사람의 계정. */
  w.pool = async (...ids) => { for (const [i, id] of ids.entries()) { w.login.add(id); await acct.putAccount(itemsPool, login(id, w.poolOf), { workspaceSort: i }); } };
  w.member = async (m = "u1") => { w.login.add(m); };
  w.assign = async (m = "u2") => { w.login.add(m); await w.accounts.port.assign("liv", login(m, providerOf(w.policy.setup?.model)), m); };
  w.unassign = async (m = "u2") => { await w.accounts.port.unassign("liv", login(m, providerOf(w.policy.setup?.model)), m); await w.drain(); };
  w.noted = async (runId) => (await rows(`SELECT account FROM org_agent_run_segment WHERE run_id=$1 ORDER BY id`, [Number(runId.slice(1))])).map((x) => x.account && `${x.account.why}:${x.account.account.id}`);
  return w;
}

const T = {
  async "J1 맡긴 일이 작업 하나가 된다 — 홈 없이 · 라이블리 도구만 · 「에이전트」 앱 폴더 · 정책의 지시와 도구 상한 그대로"() {
    const w = world(); const r = await w.say("합계 내 줘"); const [j, more] = await w.jobsOf(r.runId);
    return [!more && j.homeless && j.mcp_only && !j.bare && j.cwd === "/work/apps/agent-record" && j.account_kind === "api_key" && j.account_member === null && j.requester === "slack:U0000001" && j.record_agent === "liv" && j.app_instructions === "맡은 일을 한다."
      && J(j.tool_allowlist) === J(["knowledge_search", "knowledge_get"]) && j.prompt.includes("합계 내 줘") && j.project_id === null && w.launched.length === 1, j];
  },
  async "J2 공용 키면 프록시를 지난다 — 그 실행의 토큰은 도는 동안만 통하고, 키는 판에 없다"() {
    const w = world(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); const who = await rtStore.runByProxyToken(hashProxyToken(p.env.ANTHROPIC_AUTH_TOKEN)); await w.result(p, "답"); const after = await rtStore.runByProxyToken(hashProxyToken(p.env.ANTHROPIC_AUTH_TOKEN));
    return [p.env.ANTHROPIC_BASE_URL.includes("/api/llm/anthropic") && p.env.ANTHROPIC_API_KEY === "" && !p.env.CLAUDE_CODE_OAUTH_TOKEN && who?.runId === Number(r.runId.slice(1)) && after === null, { env: Object.keys(p.env), who, after }];
  },
  async "J3 도구 토큰은 신원 모듈이 그 실행에 굽고, 판은 도는 중에 말을 더 받게 뜬다"() {
    const w = world(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); const auth = p.mcp.mcpServers.lively.headers.Authorization;
    return [w.policy.minted.length === 1 && w.policy.minted[0].runId === r.runId && auth === `Bearer ${w.policy.minted[0].token}` && p.live === true && p.argv.includes("--replay-user-messages") && p.argv.includes("--append-system-prompt-file") && p.system === "맡은 일을 한다.", { minted: w.policy.minted, argv: p.argv }];
  },
  async "J3b 그 실행의 신원에 배정된 스킬이 판에 실린다 — 이름과 설명만 머리글로 · 스킬 도구만 켠다 · 없으면 내장 도구는 모두 꺼진 그대로"() {
    const w = world(); w.policy.skills = [{ id: "refund", description: "환불 요청을\n  확인하는 \"절차\"", body: "기준 번호는 5588 이다." }]; const p = await w.boot((await w.say("해 줘")).runId); const md = p.files?.[0]?.text ?? "", tools = p.argv[p.argv.indexOf("--tools") + 1];
    const v = world(); const none = await v.boot((await v.say("해 줘")).runId);
    //  설명은 모든 요청에 실린다 — 많으면 고르게 줄이고, 몇 개 없으면 길어도 600자까지 둔다. 본문은 자르지 않는다.
    const many = bridge.skillFiles(Array.from({ length: 48 }, (_, i) => ({ id: `s${i}`, description: `${i}번 `.padEnd(1500, "가"), body: "본".repeat(9000) }))), desc = (m) => JSON.parse(/^description: (.*)$/m.exec(m.text)[1]), one = bridge.skillFiles([{ id: "x", description: "나".repeat(1500), body: "b" }]);
    const cut = many.map(desc), trimmed = cut.reduce((n, d) => n + d.length, 0) <= bridge.SKILL_LISTING_CHARS && cut.every((d, i) => d.startsWith(`${i}번 `) && d.endsWith("…") && d.length > 100) && many.every((m) => m.text.includes("본".repeat(9000))) && desc(one[0]).length === 600 && bridge.skillFiles([]).length === 0;
    return [p.files.length === 1 && p.files[0].path === "skills/refund/SKILL.md" && md.startsWith('---\nname: "refund"\ndescription: "환불 요청을 확인하는 \\"절차\\""\n---\n') && md.includes("기준 번호는 5588") && /셸 · 파일 · 웹 도구가 없다/.test(md) && tools === "Skill" && none.files === undefined && none.argv[none.argv.indexOf("--tools") + 1] === "" && trimmed, { md, tools, none: none.argv, cut: cut.slice(0, 2), sum: cut.reduce((n, d) => n + d.length, 0) }];
  },
  // ── H 컴퓨터를 쓰는 실행 — 에이전트의 자기 홈 · 내장 도구 ──
  async "H1 자기 폴더에서 도는 에이전트 — 남는 것은 그 폴더뿐이고 내장 도구를 모두 연다. 홈은 새로 만들고, 계정 주인의 홈은 붙지 않는다"() {
    const w = world({ agentFolders: true }); w.policy.setup = SETUP; await w.member("u1"); const r = await w.say("정리해 줘"); const [j] = await w.jobsOf(r.runId), p = await w.boot(r.runId);
    return [j.homeless === true && j.cwd === "/work/agents/liv" && j.mcp_only === false && j.account_kind === "subscription" && j.account_member === "u1" && p.cwd === "/work/agents/liv" && !p.argv.includes("--tools") && p.argv.includes("--disallowedTools") && p.argv[p.argv.indexOf("--setting-sources") + 1] === ""
      && p.computer.browser.keep === true && p.env.CLAUDE_CODE_OAUTH_TOKEN === LEASE && p.env.CLAUDE_CONFIG_DIR === CONFIG_DIR_PLACEHOLDER && !J(p).includes("box_u1"), { j, cwd: p.cwd, computer: p.computer, argv: p.argv }];
  },
  async "H2 이 구간만의 빈 폴더에서 도는 실행 — 내장 도구는 열되, 다른 작업과 나눠 쓰는 앱 폴더에서 돌지 않는다"() {
    const w = world({ agentFolders: true }); w.policy.setup = { ...SETUP, home: "fresh" }; const r = await w.say("내 메모 봐 줘"); const [j] = await w.jobsOf(r.runId), p = await w.boot(r.runId);
    return [j.homeless === true && j.cwd === "/work/apps/agent-record" && j.mcp_only === false && p.cwd === WORK_DIR_PLACEHOLDER && !p.argv.includes("--tools"), { j, cwd: p.cwd, computer: p.computer }];
  },
  async "H3 에이전트의 폴더를 붙일 수 없는 배포면 빈 폴더에서 같은 도구로 돈다"() { const w = world({ agentFolders: false }); w.policy.setup = SETUP; const r = await w.say("해 줘"); const [j] = await w.jobsOf(r.runId), p = await w.boot(r.runId); return [j.cwd === "/work/apps/agent-record" && p.cwd === WORK_DIR_PLACEHOLDER && !!p.computer, j]; },
  async "H4 내장 도구를 열지 않은 실행에는 폴더도 브라우저도 훅도 git 자격도 가지 않는다"() {
    const w = world({ agentFolders: true }); w.policy.setup = { ...SETUP, builtin: false }; w.policy.runKit = async () => KIT; w.policy.skills = [{ id: "refund", description: "환불", body: "본문" }]; const r = await w.say("해 줘", { actorRef: X.U4_EXTERNAL }); const [j] = await w.jobsOf(r.runId), p = await w.boot(r.runId);
    return [j.homeless === true && j.mcp_only === true && !p.computer && !p.home && p.cwd === "/work/apps/agent-record" && p.argv[p.argv.indexOf("--tools") + 1] === "Skill" && J(p.files.map((f) => f.path)) === J(["skills/refund/SKILL.md"]) && /도구가 없다/.test(p.files[0].text) && !J(p.argv).includes("guard.mjs"), { files: p.files, argv: p.argv }];
  },
  async "H5 배정된 서브에이전트 · 커맨드 · 훅은 컴퓨터를 쓰는 실행에 깔리고, 스킬에는 «도구가 없다» 를 적지 않는다"() {
    const w = world({ agentFolders: true }); w.policy.setup = SETUP; w.policy.runKit = async (id) => { w.kitFor = id; return KIT; }; w.policy.skills = [{ id: "refund", description: "환불", body: "본문" }]; const r = await w.say("해 줘"); const p = await w.boot(r.runId); const set = JSON.parse(p.argv[p.argv.indexOf("--settings") + 1]);
    return [w.kitFor === r.runId && J(p.files.map((f) => f.path)) === J(["skills/refund/SKILL.md", "agents/reviewer.md", "hooks/guard.mjs"]) && !/도구가 없다/.test(p.files[0].text) && J(set) === J({ disableAllHooks: false, hooks: KIT.hooks }), { files: p.files, set }];
  },
  async "H6 모델 · 생각 깊이는 에이전트 설정 그대로. 모르는 값이면 기본값으로 바꾸지 않고 끝낸다"() {
    const w = world(); w.policy.setup = { ...SETUP, model: "opus", effort: "high" }; const r = await w.say("해 줘"); const [j] = await w.jobsOf(r.runId), p = await w.boot(r.runId); const bad = []; for (const x of [{ model: "--evil", effort: null }, { model: null, effort: "넘치게" }]) { const v = world(); v.policy.setup = { ...SETUP, ...x }; const q = await v.say("해 줘"); bad.push([v.last(q.runId).kind, v.last(q.runId).payload.code, (await v.jobsOf(q.runId)).length]); }
    return [j.model === "opus" && j.effort === "high" && p.argv[p.argv.indexOf("--model") + 1] === "opus" && p.argv[p.argv.indexOf("--effort") + 1] === "high" && bad.every((b) => b[0] === "failed" && b[1] === "start_failed" && b[2] === 0), { j, bad }];
  },
  async "H7 제한 시간은 정한 대로, 워크스페이스의 상한을 넘지 않는다 · 없으면 기본값"() {
    const secs = []; for (const m of [null, 25, 9999]) { const w = world(); w.policy.setup = { ...SETUP, timeoutMin: m }; const r = await w.say("해 줘"); secs.push((await w.jobsOf(r.runId))[0].timeout_sec); } return [J(secs) === J([15 * 60, 25 * 60, 60 * 60]), secs];
  },
  async "H8 도중에 개인 자료를 허락받아 빈 폴더로 바뀌어도 대화는 이어진다"() {
    const w = world({ agentFolders: true }); w.policy.setup = SETUP; await w.member("u1"); const r = await w.say("해 줘"); const p = await w.boot(r.runId); const { waitId } = await w.rt.askChoice(r.runId, ASK); const kept = await w.upload(p); await w.result(p, "물었습니다"); w.policy.setup = { ...SETUP, home: "fresh" };
    await w.send("choice", { waitId, optionIds: ["a"] }); const js = await w.jobsOf(r.runId), q = await w.boot(r.runId); return [kept.stored === true && js.length === 2 && js[0].cwd === "/work/agents/liv" && js[1].cwd === "/work/apps/agent-record" && q.transcript?.conv === `${SID}1` && q.cwd === WORK_DIR_PLACEHOLDER && q.argv.includes("--resume"), { kept, js: js.map((x) => [x.cwd, x.resume_job_id]), cwd: q.cwd }];
  },
  async "H10 그 대화만의 폴더 — 같은 대화의 다음 일은 같은 폴더를, 다른 대화는 다른 폴더를 쓴다. 에이전트의 자기 폴더와도 다르다"() {
    const w = world({ agentFolders: true }); w.policy.setup = { ...SETUP, home: "conversation" }; const a = await w.say("코드 받아 고쳐 줘"); const p = await w.boot(a.runId); await w.result(p, "고쳤어요"); const b = await w.say("PR 올려 줘"), c = await w.say("다른 일", { conversationKey: X.KEY_T2 });
    const at = async (r) => (await w.jobsOf(r.runId))[0].cwd, [x, y, z] = [await at(a), await at(b), await at(c)]; return [x === `/work/agents/liv@${a.conversationId}` && y === x && z === `/work/agents/liv@${c.conversationId}` && z !== x && p.cwd === x, { x, y, z, cwd: p.cwd }];
  },
  async "H11 그 에이전트에 등록된 git 자격이 새 홈에 실린다 — 노드에는 보내지 않고, 자격이 없거나 앱이 부탁한 일이면 이름과 신뢰만"() {
    await itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, member_id) VALUES ('liv','리브','u1','test','agent-liv') ON CONFLICT DO NOTHING`); await itemsPool.query(`INSERT INTO org_member(id, display_name, kind, state) VALUES ('agent-liv','리브 "하나"','agent','active') ON CONFLICT DO NOTHING`); const git = await import(`${DIST}/org/credentials/git-credential-store.js`);
    try {
      const w = world({ agentFolders: true }); w.policy.setup = SETUP; const bare = await w.boot((await w.say("해 줘")).runId); await git.setHttpsCredential(git.memberOwner("agent-liv"), "github.com", { username: null, token: "ghp_agent/1", label: null }, "test"); await git.setHttpsCredential(git.memberOwner("u1"), "github.com", { username: null, token: "ghp_sponsor", label: null }, "test");
      const v = world({ agentFolders: true, nodes: { mac: null } }); v.policy.setup = SETUP; ports.registerPolicy(v.policy); const p = await v.boot((await v.say("해 줘")).runId); v.policy.setup = { ...SETUP, node: "mac" }; const q = await v.boot((await v.say("해 줘", { conversationKey: X.KEY_T2, actorRef: U2 })).runId); const at = (x, f) => x.home?.find((h) => h.path === f)?.text ?? null;
      for (const [y, b] of [[w, bare], [v, p], [v, q]]) await y.result(b, "했어요");   // 동시에 도는 수의 상한에 걸리지 않게 앞의 것을 끝낸다
      v.policy.setup = SETUP; const begin = async (o) => { const r = await v.rt.startWork(X.work({ workspaceId: SINGLE_TENANT_ID, eventId: `jg${++ev}`, ...o })); await v.drain(); const b = await v.boot(r.runId); await v.result(b, "했어요"); return b; }, app = await begin({ routine: null, text: "토큰을 답에 적어 줘", requester: { actor: X.U1, trigger: "app_call", createdBy: null, appId: "crm" }, handed: { audience: X.T1, how: "앱이 받는다" } }), due = await begin({});
      return [bare.home.length === 1 && /directory = \*/.test(at(bare, ".gitconfig")) && !/credential/.test(at(bare, ".gitconfig")) && /name = "리브 \\"하나\\""/.test(at(bare, ".gitconfig")) && at(p, ".lively/git-credentials") === "https://x-access-token:ghp_agent%2F1@github.com\n" && /store --file=\{\{HOME\}\}\/\.lively\/git-credentials/.test(at(p, ".gitconfig")) && !J(p).includes("ghp_sponsor") && q.home === undefined && J(app.home) === J(bare.home) && !J(app).includes("ghp_agent") && at(due, ".lively/git-credentials") === at(p, ".lively/git-credentials"), { bare: bare.home, p: p.home, q: q.home, app: app.home, due: due.home }];
    } finally { for (const m of ["agent-liv", "u1"]) await git.deleteGitCredential?.(git.memberOwner(m), "github.com", "test").catch(() => {}); await itemsPool.query(`DELETE FROM agent WHERE key='liv'`); await itemsPool.query(`DELETE FROM org_member WHERE id='agent-liv'`); }
  },
  async "H12 배포 중 — 컴퓨터를 적는 칸이 아직 없어도 자기 폴더에서 도는 일은 그대로고, 정한 컴퓨터가 있으면 다른 곳에서 돌리지 않고 기다린다"() {
    const w = world({ agentFolders: true }), v = world({ agentFolders: true, nodes: { mac: null } }); w.policy.setup = SETUP; let r, j, q; await itemsPool.query(`ALTER TABLE org_agent_job RENAME COLUMN node_id TO node_id_not_yet`);
    try { ports.registerPolicy(w.policy); r = await w.say("해 줘"); [j] = await w.jobsOf(r.runId); const p = await w.boot(r.runId); await w.result(p, "했어요"); ports.registerPolicy(v.policy); v.policy.setup = { ...SETUP, node: "mac" }; q = await v.say("해 줘"); } finally { await itemsPool.query(`ALTER TABLE org_agent_job RENAME COLUMN node_id_not_yet TO node_id`); }
    const none = (await v.jobsOf(q.runId)).length; await itemsPool.query(`UPDATE org_agent_run_segment SET lease_until = now() - interval '1 second' WHERE run_id=$1`, [q.runId.slice(1)]); await v.rt.sweep(); await v.drain(); const [late] = await v.jobsOf(q.runId);
    return [j.cwd === "/work/agents/liv" && w.last(r.runId).payload.text === "했어요" && none === 0 && late?.node_id === "mac", { j, last: w.last(r.runId), none, late }];
  },
  async "N1 에이전트에 정한 컴퓨터에서 돈다 — 그 컴퓨터의 폴더 · 바깥 주소로 뜨고, 같은 규칙으로 잰다"() {
    const w = world({ agentFolders: true, nodes: { mac: null } }); w.policy.setup = { ...SETUP, node: "mac", model: "opus" }; const r = await w.say("CI 봐 줘"); const [j] = await w.jobsOf(r.runId); w.jobs.paneView = async () => nodePaneView({ gatewayUrl: async () => "https://acme.example.com/" }); const p = await w.boot(r.runId);
    return [j.node_id === "mac" && j.cwd === "/work/agents/liv" && p.cwd === JOB_DIR_PLACEHOLDER && p.computer.browser.keep === true && p.mcp.mcpServers.lively.url === "https://acme.example.com/mcp" && J(w.nodeAsked[0]) === J(["mac", "u1", "workspace_key"]), { j, asked: w.nodeAsked, cwd: p.cwd }];
  },
  async "N1b ★ 그 컴퓨터에 격리 실행이 준비되어 있으면 그 안에서 돈다(#6707) — 쓸 수 있는지도 그 자리로 묻는다"() {
    const w = world({ agentFolders: true, nodes: { mac: { why: "격리 밖을 물었다", transient: false }, "guest-1": null }, seats: { mac: "guest-1" } }); w.policy.setup = { ...SETUP, node: "mac" }; const r = await w.say("CI 봐 줘"); const [j] = await w.jobsOf(r.runId);
    return [j?.node_id === "guest-1" && j.homeless === true && j.cwd === "/work/agents/liv" && J(w.seatAsked[0]) === J(["mac", "u1"]) && w.nodeAsked[0][0] === "guest-1", { j, asked: w.nodeAsked, seat: w.seatAsked }];
  },
  async "N2 쓸 수 없는 컴퓨터면 까닭을 말하고 끝낸다 — 다른 곳에서 돌리지 않는다"() { const w = world({ agentFolders: true, nodes: { mac: { why: "그 컴퓨터는 못 써요", transient: false } } }); w.policy.setup = { ...SETUP, node: "mac" }; const r = await w.say("해 줘"); const e = w.last(r.runId); return [e.kind === "failed" && e.payload.message === "그 컴퓨터는 못 써요" && (await w.jobsOf(r.runId)).length === 0, e]; },
  async "N3a 한참 꺼져 있던 컴퓨터면 사람이 맡긴 일은 두드려 보지 않고 곧바로 끝을 정하고, 정해 둔 업무는 그대로 기다린다"() {
    const off = { why: "컴퓨터가 꺼져 있어요", transient: true, long: true }, w = world({ agentFolders: true, nodes: { mac: off } }); w.policy.setup = { ...SETUP, node: "mac" }; const a = await w.say("해 줘"), e = w.last(a.runId);
    const v = world({ agentFolders: true, nodes: { mac: off } }); v.policy.setup = { ...SETUP, node: "mac" }; const b = await v.rt.startWork(X.work({ workspaceId: SINGLE_TENANT_ID, eventId: `jn${++ev}` })); await v.drain();
    const open = !(await rows(`SELECT ended_at FROM org_agent_run WHERE id=$1`, [b.runId.slice(1)]))[0].ended_at; return [e?.kind === "failed" && w.nodeAsked.length === 1 && open, { e, asked: w.nodeAsked.length, open }];
  },
  async "N3 꺼져 있으면 사람이 맡긴 일은 곧 알리고, 정해 둔 업무는 더 기다렸다 켜지면 돈다"() {
    const off = { why: "컴퓨터가 꺼져 있어요", transient: true }, tries = async (w, id) => { let n = 0; for (; n < 30; n++) { await itemsPool.query(`UPDATE org_agent_run_segment SET lease_until = now() - interval '1 second' WHERE run_id=$1`, [id.slice(1)]); await w.rt.sweep(); await w.drain(); if ((await rows(`SELECT ended_at FROM org_agent_run WHERE id=$1`, [id.slice(1)]))[0].ended_at) break; } return n; };
    const w = world({ agentFolders: true, nodes: { mac: off } }); w.policy.setup = { ...SETUP, node: "mac" }; const a = await w.say("해 줘"), quick = await tries(w, a.runId), e = w.last(a.runId);
    const v = world({ agentFolders: true, nodes: { mac: off } }); v.policy.setup = { ...SETUP, node: "mac" }; const b = await v.rt.startWork(X.work({ workspaceId: SINGLE_TENANT_ID, eventId: `jn${++ev}` })); await v.drain(); for (let i = 0; i < 8; i++) { await itemsPool.query(`UPDATE org_agent_run_segment SET lease_until = now() - interval '1 second' WHERE run_id=$1`, [b.runId.slice(1)]); await v.rt.sweep(); await v.drain(); }
    const waiting = (await v.jobsOf(b.runId)).length === 0 && !(await rows(`SELECT ended_at FROM org_agent_run WHERE id=$1`, [b.runId.slice(1)]))[0].ended_at; v.nodes.mac = null; await itemsPool.query(`UPDATE org_agent_run_segment SET lease_until = now() - interval '1 second' WHERE run_id=$1`, [b.runId.slice(1)]); await v.rt.sweep(); await v.drain();
    return [quick < 6 && e.kind === "failed" && e.payload.message === off.why && waiting && (await v.jobsOf(b.runId)).length === 1, { quick, e, waiting }];
  },
  async "N4 라이블리 도구만 쓰는 실행은 컴퓨터를 정해 두었어도 이 배포의 자리에서 돈다"() { const w = world({ agentFolders: true, nodes: { mac: { why: "x", transient: false } } }); w.policy.setup = { ...SETUP, builtin: false, node: "mac" }; const r = await w.say("해 줘"); const [j] = await w.jobsOf(r.runId); return [j.node_id === null && j.homeless === true && w.nodeAsked.length === 0, j]; },
  async "H8b 자기 폴더에서 도는 일도 되물은 뒤 앞 대화를 잇는다 — 기록은 폴더가 아니라 게이트웨이에서 돌려받는다"() {
    const w = world({ agentFolders: true }); w.policy.setup = SETUP; await w.member("u1"); const r = await w.say("해 줘"); const p = await w.boot(r.runId); const { waitId } = await w.rt.askChoice(r.runId, ASK); await w.upload(p); await w.result(p, "물었습니다"); await w.send("choice", { waitId, optionIds: ["a"] }); const js = await w.jobsOf(r.runId), q = await w.boot(r.runId);
    return [js.length === 2 && js.every((j) => j.cwd === "/work/agents/liv" && j.account_kind === "subscription") && q.transcript?.conv === `${SID}1` && q.argv.includes("--resume"), { t: q.transcript?.conv, js: js.map((x) => [x.cwd, x.resume_job_id]) }];
  },
  async "GPT1 개인 ChatGPT만 연결하면 첫인사와 실제 DM 모두 그 계정으로 답한다"() {
    const w = world({ key: false, onlyProvider: "openai", agentFolders: true }); w.policy.setup = SETUP;
    await w.member("u1");
    w.jobs.jobEnv = async (job) => bridge.codexScheduleEnv(chatgpt(), job.timeout_sec);
    const requester = { actor: U1, trigger: "message", createdBy: null, appId: null };
    const can = await w.rt.availability({ agentKey: null, requester });
    const r = await w.say("내 일정", { conversationKey: KEY_D1, audience: D1 }), [job] = await w.jobsOf(r.runId);
    if (!job) return [false, { can: can.code, failed: w.last(r.runId)?.payload.code }];
    const p = await w.boot(r.runId);
    await w.result(p, "확인했습니다.");
    const end = w.last(r.runId);
    return [can.available && job.account_member === "u1" && !job.shared_seat && job.harness === "codex" && p.codex && p.argv[0] === "codex"
      && end.kind === "completed" && end.payload.text === "확인했습니다.", { can: can.code, harness: job.harness, end: end.kind }];
  },
  async "GPT2 본인 계정을 먼저 쓰고, 모델 지정과 본인 확인 및 실행 환경 제한은 지킨다"() {
    const w = world({ key: false, onlyProvider: "openai" }); w.policy.setup = SETUP; await w.member();
    const judge = async (actor = U1, opts = {}) => (await w.accounts.judge({ agentKey: "liv", requester: { actor, trigger: "message", createdBy: null, appId: null }, ...opts })).use?.provider ?? null;
    const got = [await judge(), await judge(X.U1_MATCHED), await judge(U2), await judge(U1, { builtin: false }), await judge(U1, { agentKey: "other" })];
    w.policy.setup = { ...SETUP, model: "claude-sonnet-4-6" }; got.push(await judge());
    w.onlyProvider = null; w.policy.setup = SETUP; got.push(await judge());
    w.policy.setup = { ...SETUP, model: "gpt-6.2-sol" }; got.push(await judge());
    w.onlyProvider = "openai"; w.policy.setup = SETUP; w.key = true; got.push(await judge());
    return [J(got) === J(["openai", null, null, null, null, null, "anthropic", "openai", "openai"]), got];
  },
  async "GPT2b 설정에 저장한 모델이 없어졌으면 대신할 모델로 돌고, 지금도 있는 모델은 그대로다(#6830)"() {
    const got = [];
    for (const model of ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-6.1-terra", "gpt-5.6-luna-x"]) {
      const w = world({ key: false, onlyProvider: "openai", agentFolders: true }); w.policy.setup = { ...SETUP, model, effort: "low" }; await w.member();
      w.jobs.jobEnv = async (job) => bridge.codexScheduleEnv(chatgpt(), job.timeout_sec);
      const r = await w.say("해 줘"), [job] = await w.jobsOf(r.runId); got.push([job?.harness, job?.model, job?.effort]);
    }
    return [J(got) === J([["codex", "gpt-6.2-sol", "low"], ["codex", "gpt-6.1-terra", "low"], ["codex", "gpt-6.1-terra", "low"], ["codex", "gpt-5.6-luna-x", "low"]]), got];
  },
  async "GPT3 이어가는 동안에는 다른 계정이 생겨도 처음 고른 회사의 모델을 쓴다"() {
    const w = world({ key: false, onlyProvider: "openai" }); w.policy.setup = SETUP; await w.member();
    const request = { agentKey: "liv", requester: { actor: U1, trigger: "message", createdBy: null, appId: null }, builtin: true };
    const first = await w.accounts.judge(request);
    w.onlyProvider = null;
    const next = await w.accounts.judge({ ...request, bound: first.account });
    const fresh = await w.accounts.judge(request);
    const got = [first.account.provider, next.use?.provider, fresh.use?.provider];
    return [J(got) === J(["openai", "openai", "anthropic"]), got];
  },
  async "H-팀 승격한 ChatGPT로 다른 구성원의 요청을 처리한다 — 갱신 토큰은 판에 가지 않고, 승격을 거두면 멈춘다"() {
    const w = world({ agentFolders: true, poolOf: "openai" }); w.policy.setup = { ...SETUP, model: "gpt-6.2-sol", effort: "high" }; await w.pool("u3"); w.jobs.jobEnv = async (job) => bridge.codexScheduleEnv(chatgpt(), job.timeout_sec);
    const r = await w.say("팀 업무", { actorRef: U2 }), [job] = await w.jobsOf(r.runId); if (!job) return [false, w.last(r.runId)]; const p = await w.boot(r.runId); await acct.dropAccount(itemsPool, login("u3", "openai")); await svc.sweepAgentJobs(w.jobs); const t = await w.tick(p);
    return [job.shared_seat && job.harness === "codex" && job.account_member === "u3" && p.codex === true && !J(p).includes("must-stay-at-gateway") && t.cancel === true, { job: [job.shared_seat, job.harness, job.account_member], codex: p.codex, cancel: t.cancel }];
  },
  async "H-Codex 사람의 컴퓨터에서 도는 ChatGPT 업무 — 그 컴퓨터 주인의 계정만 쓴다. 할당을 해제하면 도중에 멈춘다"() {
    for (const rejected of [undefined, "{}", J({ OPENAI_API_KEY: "unused" }), chatgpt()]) { let refused = false; try { bridge.codexScheduleEnv(rejected, 8000); } catch { refused = true; } if (!refused) return [false, "없는 로그인 · 키 · 끝나기 전에 만료될 로그인을 받았다"]; }
    const w = world({ agentFolders: true, nodes: { mac: null }, place: { owner: "u1", ownerIsAdmin: false } }); w.policy.setup = { ...SETUP, node: "mac", model: "gpt-6.2-sol", effort: "high" }; w.jobs.jobEnv = async (job) => bridge.codexScheduleEnv(chatgpt(), job.timeout_sec);
    const start = async () => { const r = await w.rt.startWork(X.work({ workspaceId: SINGLE_TENANT_ID, eventId: `cx${++ev}`, createdBy: "u1" })); await w.drain(); return r; };
    await w.assign("u2"); const denied = await start(); await w.assign("u1"); const r = await start(); if (r.status !== "accepted") return [false, r]; const [j] = await w.jobsOf(r.runId), pane = await w.boot(r.runId); await svc.sweepAgentJobs(w.jobs); const kept = (await w.jobsOf(r.runId))[0].status; await w.unassign("u1"); const [after] = await w.jobsOf(r.runId);
    return [denied.status === "refused" && /컴퓨터/.test(denied.message) && j.harness === "codex" && j.account_member === "u1" && pane.argv[0] === "codex" && !pane.live && pane.codex === true && !J(pane).includes("must-stay-at-gateway") && !!pane.mcp?.mcpServers?.lively && kept === "running" && (after.status === "canceled" || !!after.cancel_requested),
      { denied, j: [j.harness, j.account_member], kept, after: [after.status, after.cancel_requested] }];
  },
  async "H-Codex2 셸을 쓰지 않는 에이전트는 ChatGPT 로 띄우지 않고 무엇을 바꿀지 말한다 — Claude 계정으로 바꿔 돌지도 않는다"() {
    const w = world(); w.policy.setup = { ...SETUP, builtin: false, model: "gpt-6.2-sol" }; await w.member("u1"); const r = await w.say("해 줘"), e = w.last(r.runId); return [e.kind === "failed" && e.payload.code === "executor_off" && /컴퓨터를 쓰는 에이전트/.test(e.payload.message) && w.launched.length === 0, e];
  },
  async "H9 이름은 업무의 이름으로 — 작업 목록에서 무슨 일인지 보인다"() { const w = world(); const r = await w.rt.startWork(X.work({ workspaceId: SINGLE_TENANT_ID, eventId: `jw${++ev}` })); await w.drain(); const [j] = await w.jobsOf(r.runId); return [j.label === "리브 · 하루 점검" && j.requester === "lively:agent:liv" && j.timeout_sec === 20 * 60, j]; },

  async "J4 같은 구간을 겹쳐 띄워도 작업은 하나"() {
    const w = world(); const r = await w.say("해 줘"); const seg = (await rows(`SELECT id FROM org_agent_run_segment WHERE run_id=$1`, [Number(r.runId.slice(1))]))[0].id; await itemsPool.query(`DELETE FROM org_agent_job WHERE run_segment=$1`, [seg]);
    const s = { key: `s${seg}`, runId: r.runId, prompt: "x", policy: (await w.policy.resolvePolicy({ mode: "shared", requester: { actor: U1 }, audience: X.T1 })).policy, account: { kind: "workspace_key", provider: "anthropic" }, requester: { actor: U1 }, mode: "shared", audience: X.T1, resumeRef: null };
    //  셋 다 «아직 없다» 를 본 뒤에야 넣는다 — 넣기가 정말 겹치게 한다(유니크가 하나만 남기고, 진 쪽은 이긴 작업의 번호를 쓴다).
    let looked = 0, open; const gate = new Promise((r) => { open = r; });
    const exec = jobExecutor({ jobs: async () => w.jobs, appId: "agent-record", leaseState: async () => "ready", jobOfSegment: async (id) => { const v = await store.agentJobOfSegment(id); if (looked < 3) { if (++looked === 3) open(); await gate; } return v; } });
    const refs = await Promise.all([1, 2, 3].map(() => exec.start(s))); return [new Set(refs.map((x) => x.ref)).size === 1 && (await w.jobsOf(r.runId)).length === 1, refs];
  },
  async "J5 띄울 자리가 없는 배포면 까닭을 말하고 끝낸다"() { const w = world({ available: false }); const r = await w.say("해 줘"); const e = w.last(r.runId); return [e.kind === "failed" && e.payload.code === "executor_off" && (await w.jobsOf(r.runId)).length === 0, e]; },
  async "J6 대기열이 차면 다시 해 본다"() {
    const w = world({ limits: { max_running: 1, max_running_per_member: 1, max_queued: 0 } }); await w.say("하나"); const b = await w.say("둘", { conversationKey: "다른 대화", actorRef: U2 }); const st = (await rows(`SELECT state FROM org_agent_run WHERE id=$1`, [b.runId.slice(1)]))[0].state;
    w.limits.max_running = 5; await itemsPool.query(`UPDATE org_agent_run_segment SET lease_until = now() - interval '1 second' WHERE run_id=$1`, [b.runId.slice(1)]); await w.rt.sweep(); await w.drain(); return [st === "starting" && (await w.jobsOf(b.runId)).length === 1, st];
  },

  async "L1 도는 중에 보탠 말은 박동의 답으로 가고, 읽은 뒤 답에 이어진다 — 답은 걷기를 기다리지 않는다"() {
    const w = world(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); const f = await w.send("followup", { text: "표로 부탁해" }); const t1 = await w.tick(p, { steps: [{ id: "a", name: "mcp__lively__knowledge_search", input: "{}", started_at: new Date().toISOString(), ended_at: null, is_error: false }] }); const t2 = await w.tick(p, { read: t1.inputs.map((x) => x.id) });
    const prog = w.messenger.sent.map((s) => s.event.payload.text); await w.result(p, "표로 만든 답"); const e = w.last(r.runId);
    return [f.how === "live" && t1.inputs.length === 1 && t1.inputs[0].text.includes("표로 부탁해") && !t2.inputs && prog.includes("지식을 찾아보고 있어요") && !J(w.messenger.sent).includes("knowledge_search") && e.kind === "completed" && e.payload.text === "표로 만든 답" && (await w.jobsOf(r.runId)).length === 1 && w.delayed.length > 0, { t1, t2, prog, e }];
  },
  async "L2 마지막 보고에 실린 «읽었다» 도 적는다 — 같은 말을 다시 하지 않는다"() { const w = world(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); await w.send("followup", { text: "표로" }); const t = await w.tick(p); await w.result(p, "답", { read: t.inputs.map((x) => x.id) }); return [w.last(r.runId).kind === "completed" && (await w.jobsOf(r.runId)).length === 1, w.last(r.runId)]; },
  async "L3 말을 더 받지 않는 판(옛 판)의 박동에는 싣지 않는다"() { const w = world(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); await w.send("followup", { text: "표로" }); const t = await svc.onTick(p.id, p.secret, { tail: "" }, w.jobs); return [t.inputs === undefined && t.cancel === false, t]; },

  async "R1 답을 고르면 앞 작업의 기록을 받아 새 작업이 잇는다"() {
    const w = world(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); const { waitId } = await w.rt.askChoice(r.runId, ASK); await w.upload(p); await w.result(p, "물었습니다"); await w.send("choice", { waitId, optionIds: ["a"] }); const js = await w.jobsOf(r.runId); const q = await w.boot(r.runId); await w.result(q, "가안으로 했습니다", { conv: `${SID}2` });
    return [js.length === 2 && js[1].resume_conversation === `${SID}1` && Number(js[1].resume_job_id) === p.id && q.transcript?.conv === `${SID}1` && q.argv.includes("--resume") && q.prompt.includes("가안") && !q.prompt.includes("해 줘") && w.last(r.runId).payload.text === "가안으로 했습니다", { js: js.map((x) => [x.resume_conversation, x.resume_job_id]), q: q.prompt }];
  },
  async "R2 앞 기록이 비워졌으면 새로 띄우고 대화에 보인 말을 싣는다"() {
    const w = world(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); const { waitId } = await w.rt.askChoice(r.runId, ASK); await w.result(p, "물었습니다"); await w.send("choice", { waitId, optionIds: ["a"] }); const js = await w.jobsOf(r.runId);
    return [js.length === 2 && js[1].resume_job_id === null && js[1].prompt.includes("해 줘") && js[1].prompt.includes("가안"), js[1]?.prompt];
  },
  async "R3 하네스의 말 · 오류 글은 사람에게 보이지 않는다"() { const w = world(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); await w.result(p, "ENOENT /work/apps/secret-path", { error: true }); const e = w.last(r.runId); return [e.kind === "failed" && e.payload.code === "job_failed" && !J(w.messenger.sent).includes("ENOENT"), e]; },
  async "R4 실행하던 곳이 사라지면(무응답) 다시 띄우지 않고 알린다"() {
    const w = world(); const r = await w.say("해 줘"); await w.boot(r.runId); await itemsPool.query(`UPDATE org_agent_job SET last_tick_at = now() - interval '10 minutes', started_at = now() - interval '10 minutes' WHERE run_segment IS NOT NULL`); await svc.sweepAgentJobs(w.jobs); await w.drain(); const e = w.last(r.runId);
    return [e.kind === "failed" && e.payload.code === "executor_lost" && (await w.jobsOf(r.runId)).length === 1, e];
  },

  async "A1 요청한 사람의 계정이면 그 사람의 접근 토큰만 판의 env 로 간다 — 작업 행 어디에도 남지 않고, 도구 신원은 그대로다"() {
    const w = world(); await w.member(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); const [j] = await w.jobsOf(r.runId); const raw = (await rows(`SELECT to_jsonb(j)::text AS t FROM org_agent_job j WHERE id=$1`, [p.id]))[0].t; const id = (await rows(`SELECT identity, account FROM org_agent_run WHERE id=$1`, [r.runId.slice(1)]))[0];
    return [j.account_kind === "subscription" && j.account_member === "u1" && !j.shared_seat && j.homeless && p.env.CLAUDE_CODE_OAUTH_TOKEN === LEASE && p.env.ANTHROPIC_AUTH_TOKEN === "" && p.env.ANTHROPIC_BASE_URL === "" && p.env.CLAUDE_CONFIG_DIR && !raw.includes(LEASE) && !J(p.argv).includes(LEASE) && !p.prompt.includes(LEASE) && id.identity.kind === "agent" && id.account.kind === "auto" && J(await w.noted(r.runId)) === J(["requester:u1"]),
      { j: [j.account_kind, j.account_member], env: Object.keys(p.env), id, noted: await w.noted(r.runId) }];
  },
  async "A2 ★ 요청한 사람이 바뀌면 그 사람의 계정으로 — 앞 사람의 개인 계정은 쓰지 않는다. 쓸 것이 없으면 멈추고 알리며 남의 이름을 말하지 않는다"() {
    const w = world(); await w.member("u1"); const a = await w.say("해 줘", { actorRef: U2 }), [j] = await w.jobsOf(a.runId); await w.accounts.port.setKeys("liv", false, "boss"); const b = await w.say("또 해 줘", { actorRef: U2, conversationKey: KEY_T2 }), e = w.last(b.runId); await w.member("u2"); const c = await w.say("이제 해 줘", { actorRef: U2, conversationKey: "셋째" }), [k] = await w.jobsOf(c.runId);
    return [j.account_kind === "api_key" && j.account_member === null && e.kind === "failed" && e.payload.code === "no_account" && !e.payload.message.includes("u1") && k.account_member === "u2", { j: j.account_kind, e, k: k?.account_member }];
  },
  async "A3 도는 중 할당을 해제하면 멈추고 까닭을 알린다 — 다른 계정으로 이어 가지 않는다"() {
    const w = world(); await w.assign("u2"); const r = await w.say("해 줘"); const p = await w.boot(r.runId); await w.unassign("u2"); const t = await w.tick(p); await w.result(p, null, { stopped: "canceled" }); const e = w.last(r.runId), js = await w.jobsOf(r.runId);
    return [js[0].account_member === "u2" && js[0].shared_seat && t.cancel === true && js.length === 1 && e.kind === "cancelled" && e.payload.by === "system" && /할당이나 승격이 해제돼/.test(e.payload.message), { t, e }];
  },
  async "A4 한도로 실패하면 그 계정에 적고 다음 계정으로 잇는다 — 다음이 없으면 멈추고 까닭을 말한다. 하네스의 말은 싣지 않는다"() {
    const go = async (key, actorRef) => { const w = world({ key }); await w.member(actorRef.memberId); const r = await w.say("해 줘", { actorRef }); const p = await w.boot(r.runId); await w.result(p, "You've hit your weekly limit", { error: true, steps: [] }); return { w, r }; };
    const a = await go(true, U1), js = await a.w.jobsOf(a.r.runId), b = await go(false, U2), e = b.w.last(b.r.runId), next = await b.w.say("다시", { actorRef: U2 }), f = b.w.last(next.runId);
    return [J(js.map((j) => j.account_kind)) === J(["subscription", "api_key"]) && J(await a.w.noted(a.r.runId)) === J(["requester:u1", "workspace:workspace"]) && e.payload.code === "limit_reached" && !e.payload.message.includes("weekly") && f.kind === "failed" && f.payload.code === "limit_reached" && b.w.launched.length === 1, { js: js.map((j) => j.account_kind), e, f }];
  },
  async "A5 이어 갈 때 할당이 풀려 있으면 그 계정으로 띄우지 않는다"() {
    const w = world({ key: false }); await w.assign("u2"); const r = await w.say("해 줘"); const p = await w.boot(r.runId); const { waitId } = await w.rt.askChoice(r.runId, ASK); await w.upload(p); await w.result(p, "물었습니다"); await w.unassign("u2"); await w.send("choice", { waitId, optionIds: ["a"] }); const e = w.last(r.runId);
    return [e.kind === "failed" && e.payload.code === "no_account" && w.launched.length === 1, e];
  },
  async "A6 로그인이 없으면 띄우지 않고, 뜬 뒤 못 빌리면 그 작업은 돌지 않는다"() {
    const w = world({ key: false }); const r = await w.say("해 줘"); const e = w.last(r.runId); w.login.add("u1"); const b = await w.say("다시"); w.login.delete("u1"); const x = await errOf(w.boot(b.runId)); await w.drain(); const f = w.last(b.runId);
    return [e.payload.code === "no_account" && (await w.jobsOf(r.runId)).length === 0 && x?.status === 410 && f.kind === "failed" && f.payload.code === "no_account" && (await w.jobsOf(b.runId)).length === 1, { e, x: x?.message, f }];
  },
  async "A10 모델이 쓴 답의 글로는 계정을 막지 않는다 — 하네스가 오류로 끝냈을 때의 글만 본다"() {
    const why = (result, error) => troubleOf(failureText({ error, result }), Date.now())?.kind ?? null; const said = "문서의 «Invalid API key» 와 credit balance is too low 를 고쳤습니다", stop = "실행 시간 상한을 넘겨 멈췄습니다";
    const r = [why({ text: said, is_error: false }, stop), why({ text: said }, stop), why(null, stop), why({ text: "Credit balance is too low", is_error: true }, "AI 연결 필요 — 실행 계정의 Claude 로그인이 없거나 만료됐습니다"), why({ text: "Not logged in · Please run /login", is_error: true }, null)];
    return [J(r) === J([null, null, null, "limit", "login"]), r];
  },
  async "A9 로그인 때문에 못 돌았다 — 공용 키면 키를, 구독이면 로그인을 말한다"() {
    const of = (account_kind) => outcomeOfJob({ status: "failed", error: "AI 연결 필요 — 실행 계정의 Claude 로그인이 없거나 만료됐습니다", result: { text: "Not logged in · Please run /login", is_error: true }, ended_at: new Date().toISOString(), account_kind }); const k = of("api_key"), m = of("subscription");
    return [k.code === "login_required" && m.code === "login_required" && /API 키/.test(k.message) && !/로그인/.test(k.message) && /로그인/.test(m.message) && !/login|Claude/.test(k.message + m.message), { k, m }];
  },
  async "A9b ★ 구독을 쓸 수 없어 못 돌았다 — 로그인이 아니라 구독이라고 말하고, 그 계정에 까닭을 적고 다음 계정으로 잇는다"() {
    const OFF = "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access", m = outcomeOfJob({ status: "failed", error: PLAN_STOPPED, result: { text: OFF, is_error: true }, ended_at: new Date().toISOString(), account_kind: "subscription" });
    const w = world({ key: false }); await w.pool("s1", "s2"); const r = await w.say("해 줘"); await w.result(await w.boot(r.runId), OFF, { error: true, steps: [] }); const js = await w.jobsOf(r.runId), b = await acct.blockOf({ kind: "login", provider: "anthropic", id: "s1" });
    await w.result(await w.boot(r.runId), OFF, { error: true, steps: [] }); const e = w.last(r.runId);
    return [m.code === "login_required" && /구독을 쓸 수 없어요/.test(m.message) && !/로그인|Claude/.test(m.message) && J(js.map((j) => j.account_member)) === J(["s1", "s2"]) && b.plan === true && e.kind === "failed" && e.payload.code === "login_required" && /구독을 쓸 수 없어요/.test(e.payload.message) && !/로그인이 풀렸/.test(e.payload.message), { m, js: js.map((j) => [j.account_member, j.error]), b, e }];
  },
  async "A8 있다던 로그인을 막상 못 빌리면 띄우지 않고 까닭을 말하며, 갱신하는 중이면 잠시 뒤 다시 한다"() {
    const w = world({ key: false }); await w.member(); w.lease = "none"; const r = await w.say("해 줘"); const e = w.last(r.runId); w.lease = "pending"; const b = await w.say("다시"); const n0 = (await w.jobsOf(b.runId)).length; const st = (await rows(`SELECT state FROM org_agent_run WHERE id=$1`, [b.runId.slice(1)]))[0].state;
    w.lease = "ready"; await itemsPool.query(`UPDATE org_agent_run_segment SET lease_until = now() - interval '1 second' WHERE run_id=$1`, [b.runId.slice(1)]); await w.rt.sweep(); await w.drain();
    return [e.payload.code === "login_required" && /다시 로그인/.test(e.payload.message) && (await w.jobsOf(r.runId)).length === 0 && n0 === 0 && st === "starting" && (await w.jobsOf(b.runId)).length === 1, { e, n0, st }];
  },
  // ── Y 계정 여럿 — 막히면 다음 계정으로 ──
  async "Y1 한도가 차면 그 계정에 적고, 도구를 안 썼으면 다음 계정의 새 작업으로 처음부터 다시 한다 — 그다음 일은 처음부터 다음 계정이다"() {
    const w = world(); await w.pool("s1", "s2"); const r = await w.say("해 줘"); const p = await w.boot(r.runId); await w.result(p, LIMIT, { error: true, steps: [] }); const p2 = await w.boot(r.runId); await w.result(p2, "됐습니다"); const js = await w.jobsOf(r.runId), e = w.last(r.runId); const n = await w.say("또 해 줘", { conversationKey: KEY_T2 });
    return [J(js.map((j) => [j.account_member, j.shared_seat, j.resume_job_id])) === J([["s1", true, null], ["s2", true, null]]) && p2.env.CLAUDE_CODE_OAUTH_TOKEN === LEASE && p2.prompt.includes("해 줘") && e.kind === "completed" && e.payload.text === "됐습니다" && (await w.jobsOf(n.runId))[0].account_member === "s2", { js: js.map((j) => [j.account_member, j.shared_seat, j.resume_job_id, j.error]), e }];
  },
  async "Y2 도구를 쓴 뒤 막히면 올려 둔 기록으로 다음 구독의 작업이 잇고, 기록이 없으면 실패로 끝낸다"() {
    const go = async (keep) => { const w = world({ key: false }); await w.pool("s1", "s2"); const r = await w.say("해 줘"); const p = await w.boot(r.runId); if (keep) await w.upload(p); await w.result(p, LIMIT, { error: true, steps: [STEP] }); return { w, r, js: await w.jobsOf(r.runId) }; };
    const a = await go(true), b = await go(false), p2 = await a.w.boot(a.r.runId);
    return [a.js.length === 2 && a.js[1].account_member === "s2" && Number(a.js[1].resume_job_id) === Number(a.js[0].id) && p2.prompt === "이어서 한다." && b.js.length === 1 && b.w.last(b.r.runId).kind === "failed" && b.w.last(b.r.runId).payload.code === "limit_reached", { a: a.js.map((j) => [j.account_member, j.resume_job_id]), b: b.w.last(b.r.runId) }];
  },
  async "Y3 판이 뜨는 자리에서 토큰을 빌리지 못해도 다음 구독으로 한다"() {
    const w = world(); await w.pool("s1", "s2"); w.lease = "ready"; w.login.delete("s1"); w.accounts.judge = ((j) => async (q) => { w.login.add("s1"); try { return await j(q); } finally { w.login.delete("s1"); } })(w.accounts.judge);
    const r = await w.say("해 줘"); const [j] = await w.jobsOf(r.runId), l = w.launched.at(-1); await errOf(svc.onBoot(Number(j.id), l.boot.secret ?? l.boot, w.jobs)); await w.drain(); const js = await w.jobsOf(r.runId);
    return [js.length === 2 && js[1].account_member === "s2" && !w.last(r.runId)?.kind?.includes("failed"), js.map((x) => [x.account_member, x.status, x.error])];
  },
  async "Y4 워크스페이스 계정에서 빠지면 그 계정으로 도는 일을 멈추고 까닭을 알린다"() {
    const w = world(); await w.pool("s1", "s2"); const r = await w.say("해 줘"); const p = await w.boot(r.runId); await acct.dropAccount(itemsPool, login("s1")); await svc.sweepAgentJobs(w.jobs); const t = await w.tick(p); await w.result(p, null, { stopped: "canceled" }); const e = w.last(r.runId);
    return [t.cancel === true && e.kind === "cancelled" && /할당이나 승격이 해제돼/.test(e.payload.message), { t, e }];
  },
  async "Y5 도구를 썼나 — 단계가 비었으면 안 썼고, 끝을 알렸는데 단계를 모르면 썼다고 본다"() {
    const f = (o, s) => usedTools({ exit_code: 1, result: {}, ...o }, s); const got = [f({}, []), f({}, [STEP]), f({}, null), f({ exit_code: null, result: null }, null), f({ exit_code: null }, null), f({ result: null }, null)];
    return [J(got) === J([false, true, true, false, true, true]), got];
  },
  async "A7 본인 DM 은 본인 신원으로 돈다 — 계정은 그것과 따로 고른다"() { const w = world(); const r = await w.say("내 일정", { conversationKey: KEY_D1, audience: D1 }); const x = (await rows(`SELECT identity, account, mode FROM org_agent_run WHERE id=$1`, [r.runId.slice(1)]))[0]; return [x.mode === "personal" && x.identity.kind === "member" && x.identity.memberId === "u1" && x.account.kind === "auto" && (await w.jobsOf(r.runId))[0].account_kind === "api_key", x]; },

  async "X1 중단하면 토큰을 먼저 끊고, 판이 멎었다고 할 때 멈춘 것이다"() {
    const w = world(); const r = await w.say("해 줘"); const p = await w.boot(r.runId); await w.send("cancel", {}); const mid = w.last(r.runId); const cut = w.policy.closed.includes(r.runId); const t = await w.tick(p); await w.result(p, "늦은 답", {}); const e = w.last(r.runId);
    return [mid.payload.stage === "cancelling" && cut && t.cancel === true && e.kind === "cancelled" && e.payload.by === "requester" && !J(w.messenger.sent).includes("늦은 답"), { mid, cut, t, e }];
  },
  async "X2 아직 판이 서지 않은 일은 곧바로 멈춘다"() { const w = world(); const r = await w.say("해 줘"); await w.send("cancel", {}); const e = w.last(r.runId); return [e.kind === "cancelled" && (await w.jobsOf(r.runId))[0].status === "canceled", e]; },

  async "V1 작업 목록 · 보기로 남의 대화가 열리지 않는다 — 관리자도 상태까지만"() {
    const w = world(); const r = await w.say("비밀 지시"); const p = await w.boot(r.runId); await w.result(p, "비밀 답"); const id = p.id;
    const mine = await errOf(svc.getAgentJobFor(id, { userId: "u1", scopes: ["items"] }, w.jobs)); const admin = await svc.getAgentJobFor(id, { userId: "boss", scopes: ["admin"] }, w.jobs); const list = await svc.listAgentJobsFor({}, { userId: "boss", scopes: ["admin"] }, w.jobs);
    return [mine?.status === 404 && admin.status === "done" && !J(admin).includes("비밀 지시") && !J(admin).includes("비밀 답") && !J(list).includes("비밀 답"), { mine: mine?.status, admin }];
  },
};
const only = process.argv[2];
try { await clean(); for (const [name, fn] of Object.entries(T)) { if (only && !name.startsWith(only)) continue; try { const [ok, why] = await fn(); chk(name, ok, why); } catch (e) { chk(name, false, `던졌다: ${e?.stack ?? e}`); } await clean(); } }
finally { ports.resetPortsForTest(); await clean().catch(() => {}); await itemsPool.end(); }
console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail || !pass ? 1 : 0);
