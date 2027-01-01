// 위탁을 맡은 에이전트 — 누가 맡나 · 그 에이전트로 일하나 · 누가 무엇을 보나를 진짜 저장소와 진짜 스케줄러로(#6830).
//    npm run build && ITEMS_DATABASE_URL=… node src/v6/record/task-agent.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  가짜는 구성원의 컴퓨터(노드)와 그 위의 판뿐이다. 무엇을 받았는지 적어 둔다.
//  이게 틀리면: 붙인 에이전트가 시킨 일을 다른 에이전트가 하거나, 멈춘 에이전트가 계속 일하거나, 남이 시킨 지시와 결과가 에이전트 화면에서 새거나, 담당을 확인하지 못해도 위탁이 실행된다.
//
//  사양 엣지 표
//   A 누가 맡나 — 1 붙인 에이전트  2 멈췄거나 요청 관계에서 빠지면 실행 거부  3 붙인 것이 없거나 세션 밖이면 기본 에이전트  4 정기 작업은 기본 에이전트
//     5 기능을 끈 워크스페이스는 그대로 실행 · 6 지정 확인 실패는 실행 거부  7 정리 업무는 부르는 쪽이 정한 대로  8 기본 에이전트가 없으면 적지 않는다  9 남이 붙인 것은 내 것이 아니다
//   B 그 에이전트로 — 1 글이 앞, 지시가 뒤 · 새 세션에 붙는다  2 기본 에이전트가 맡았으면 지시 그대로  3 그 사이 떼거나 멈추면 지시 그대로  4 명령 인자 상한  5 글을 짓다 실패
//     6 정기 작업 · 정리 업무  7 다음 계정으로 다시 떠도(delegate.pg-test N14)  8 행의 지시는 그대로  9 붙이다 실패해도 돈다
//   C 실행 목록 — 1 나온다  2 시킨 사람 · 관리자  3 책임자  4 그 밖  5 정기 작업의 이름  6 정리 업무 · 노드 작업 · 앱 · 다른 에이전트는 없다  7 칸이 없는 DB  8 차례(세 갈래를 때 순서로) · 상한
//   F 맡은 에이전트를 보인다 — 1 이름  2 계정과 안쪽 칸은 없다  3 지워진 에이전트  4 이름을 읽다 실패
//   G 한 컴퓨터가 한꺼번에 맡는 수 — 1 기본값  2 정한 수 · 0  3 잘못된 값  4 주인과 관리자만  5 칸이 없는 DB  6 되돌리기
//   H 정기 작업에 맡을 에이전트를 정한다 — 1 그 에이전트로 돌고 그 에이전트의 화면에 남는다  2 멈추면 쉬고(1회성은 미룬다) 다시 일하면 돈다  3 없거나 물러났거나 맡길 수 없는 사람이면 고장으로 적는다
//     4 기능을 끄면 담당 없이 실행 · 5 지정 확인 실패는 보류  6 맡긴 뒤 바꿨다  7 정하고 고치고 빼고 지금 돌릴 수 있는 사람  8 맡은 업무로 보이고, 켜져 있으면 물러나지 못한다  9 그 에이전트에 할당된 계정(delegate.pg-test)
//   J 정기 작업의 실행 기간 · 제외일 · 하루 상한 — 1 거른 차례는 까닭을 남긴다  2 지금 실행은 막지 않는다  3 최근 24시간을 센다  4 저장할 때 확인한다
//   I 정기 작업의 시간 상한 — 1 정한 분이 위탁의 상한이 된다(경계 1 · 360)  2 비우면 60분  3 저장된 값이 깨졌어도 60분으로 돈다  4 받을 수 없는 값은 저장하지 않는다  5 글자로 온 값과 비운 값  6 다른 칸과 켬 · 끔은 그대로
//   M 미리보기의 설정 표 — 1 예약의 시각 · 켬 · 시간대  2 주기로 도는 예약(하루 · 일 · 시간 · 분 · 초)과 한 번만 도는 예약  3 기간 · 제외일이 있을 때와 없을 때, 꺼 둔 예약  4 담당의 정보 · 글과 지시(원문은 없다)  5 위탁  6 담당 없는 위탁  7 없는 담당 · 글을 싣지 않은 실행
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../../../scripts/test-apps-root.mjs";
import { flowTest, J } from "../../messenger/test-world.mjs";
import { fakeComputers } from "../../node/fake-computer.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "taskagent-"));
//  중앙 tmux 자리는 0 — 진짜 세션이 뜨지 않게 한다.
Object.assign(process.env, { PUBLIC_URL: "https://w1.app.lvly.io", LIVELY_CENTRAL_TASK_CAP: "0", LIVELY_PROFILES_ROOT: path.join(TMP, "profiles"), LIVELY_TASK_SANDBOX: "off" });
for (const k of ["LIVELY_MEMBER_TASK_CAP", "LIVELY_WORKER_TASK_CAP"]) delete process.env[k];

await flowTest("taskagent", async ({ chk, owner, T1, withTenant }) => {
  const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, ""), at = (p) => import(`${D}/${p}`), inT = (fn) => withTenant(T1, fn);
  const { itemsPool } = await at("db/client.js"), sched = await at("node/task-scheduler.js"), tasks = await at("node/task-store.js"), nodes = await at("node/store.js"), { delegateCapabilities } = await at("capabilities/delegate.js");
  const { enqueueHeadlessTask } = await at("scheduler/actions/_headless.js"), { connectDefaultAgent } = await at("agent-runtime/live.js"), { setAgentRecordEnabled } = await at("v6/record/enabled.js"), record = await at("v6/record/index.js");
  const { runAgentHeadless } = await at("scheduler/actions/agent.js"), { runCronById } = await at("scheduler/engine.js"), { cronCapabilities } = await at("capabilities/cron.js"), { getCronJobState } = await at("org/cron-store.js");
  const { attachSessionAgent, detachSessionAgent, sessionAgentOf } = await at("v6/record/session-agent.js"), { upsertMember } = await at("org/store/members.js"), { setMemberSecret, memberOwner } = await at("org/credentials/member-secret-store.js");
  { const { currentTenant } = await at("org/tenant-context.js"); (await at("terminal/catalog.js")).installTenantSlugResolver(() => currentTenant()?.slug ?? null); }
  let dflt = "liv"; connectDefaultAgent(async () => dflt); sched.armTaskDoneHook();

  const sql = (s, p = []) => inT(() => itemsPool.query(s, p)), task = async (id) => (await sql(`SELECT * FROM org_task WHERE id=$1`, [id])).rows[0], role = (await sql(`SELECT current_user AS r`)).rows[0].r;
  /** 그 표의 권한을 잠깐 거둔다 — 저장소가 고장 난 자리. */
  const without = async (right, table, fn) => { await owner(`REVOKE ${right} ON ${table} FROM "${role}"`); try { return await fn(); } finally { await owner(`GRANT ${right} ON ${table} TO "${role}"`); } };
  await inT(async () => {
    const scopes = ["items", "context", "memory"];
    for (const [id, name, s] of [["boss", "관리자", [...scopes, "admin", "runtime"]], ["lead", "책임자", scopes], ["kim", "김", scopes], ["lee", "이", scopes]]) await upsertMember({ id, display_name: name, state: "active", identities: [{ system: "lvly_account", external_id: `ta-${id}` }], scopes: s }, "pgt");
    await itemsPool.query(`INSERT INTO org_runtime_config(id,use_run_guide) VALUES (1,false)
      ON CONFLICT DO NOTHING`);
    await itemsPool.query(`UPDATE org_runtime_config SET use_run_guide=false WHERE id=1`);
    await itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage, charter_md, instructions_md, requesters) VALUES
      ('liv', '리브', 'boss', 'boss', 'working', '팀의 기본 에이전트', NULL, NULL), ('scout', '조사원', 'lead', 'boss', 'working', '시장을 조사한다', '숫자 먼저 보고한다', '[{"kind":"member","id":"kim"}]'::jsonb), ('writer', '글쓴이', 'lead', 'boss', 'working', '글을 쓴다', NULL, NULL)`);
    await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES ('daily', '아침 점검', 'agent_headless', '{}', 86400, true)`);
    for (const m of ["kim", "lee", "boss", "lead"]) await setMemberSecret(memberOwner(m), "claude_setup_token", "", { secret: `sk-ant-oat01-${m.repeat(30)}`, meta: {} }, "pgt");
  });
  const { add, runs, close } = await fakeComputers({ at, inT, T1 }, { talks: true }), box = await add("box", "kim"), spare = await add("spare", "lee");
  await inT(() => nodes.setNodeTaskSlots("box", 16));

  const cap = (n) => delegateCapabilities.find((c) => c.name === n), user = (id, scopes = ["items", "context"]) => ({ userId: id, scopes }), S = (n) => `box-kim-0000000${n}`;
  const attach = (n, member, key) => inT(() => attachSessionAgent(S(n), member, key)), detach = (n, member) => inT(() => detachSessionAgent(S(n), member));
  /** 그 세션에서 위탁한다(대기하지 않는다). */
  const ask = async (o = {}) => { const { by = "kim", session = null, prompt = "경쟁사 가격을 표로 정리해", node = "box", ...x } = o, r = await inT(() => cap("delegate_run").handler({ prompt, node, harness: "claude", wait: false, queue: true, ...x }, user(by), { session })); return { r, t: await task(r.task.id) }; };
  const prompts = (id) => runs(box, id).map((r) => r.prompt), clear = () => sql(`UPDATE org_task SET status='done', finished_at=now() WHERE status IN ('queued', 'running')`);
  const attached = (id) => inT(async () => { const t = (await itemsPool.query(`SELECT session_id, requester FROM org_task WHERE id=$1`, [id])).rows[0]; return sessionAgentOf(t.session_id, t.requester); });

  // ── A 누가 맡나 · B 그 에이전트로 일하나 ──
  await attach(1, "kim", "scout");
  { const { r, t } = await ask({ session: S(1) }), [p = ""] = prompts(t.id);
    chk("A1 ★ 시킨 세션에 붙인 에이전트가 맡는다", t.agent_binding === "session" && t.agent_key === "scout" && t.requester_session === S(1) && t.status === "running", t);
    chk("B1 ★ 그 에이전트의 글이 앞에, 받은 지시 전문이 뒤에 간다", p.startsWith("# 이 세션은 에이전트 «조사원»(scout)로 일한다") && p.includes("시장을 조사한다") && p.includes("숫자 먼저 보고한다") && p.includes("이 판은 위탁이다") && p.endsWith("\n\n경쟁사 가격을 표로 정리해"), p);
    chk("B1' ★ 새로 뜬 세션에 그 에이전트가 시킨 사람 이름으로 붙는다", (await attached(t.id)) === "scout", await attached(t.id));
    chk("B8 ★ 행에는 받은 지시만 남는다", t.prompt === "경쟁사 가격을 표로 정리해", t.prompt);
    chk("F1 · F2 ★ 응답에 맡은 에이전트가 이름으로 오고, 계정과 안쪽 칸은 오지 않는다", J(r.task.agent) === J({ key: "scout", name: "조사원" }) && !("agent_key" in r.task) && !("ai_account" in r.task), r.task); }
  { const { t } = await ask({ session: S(9) }), { t: u } = await ask();
    chk("A3 · B2 ★ 붙인 에이전트가 없거나 세션 밖이면 기본 에이전트가 맡고, 지시는 그대로 간다 — 붙이지도 않는다", [t, u].every((x) => x.agent_key === "liv" && x.status === "running") && [t, u].every((x) => J(prompts(x.id)) === J(["경쟁사 가격을 표로 정리해"])) && (await attached(t.id)) === null, [t, prompts(t.id)]); }
  { const { t } = await ask({ by: "boss", session: S(1) }); chk("A9 ★ 같은 세션이라도 남이 붙인 에이전트는 내 것이 아니다", t.agent_key === "liv" && J(prompts(t.id)) === J(["경쟁사 가격을 표로 정리해"]), t); }
  {
    const total = async () => Number((await sql(`SELECT count(*) n FROM org_task`)).rows[0].n);
    const before = await total();
    const refuse = async (params) => ask(params).then(() => 0, (e) => e.status);
    await attach(2, "lee", "scout");
    const denied = await refuse({ by:"lee", session:S(2) });
    chk("A2 ★ 지정한 담당에게 맡길 권한이 없으면 등록하지 않는다", denied === 409 && await total() === before, denied);
    await sql(`UPDATE agent SET stage='paused' WHERE key='scout'`);
    const paused = await refuse({ session: S(1) });
    await sql(`UPDATE agent SET stage='retired' WHERE key='scout'`);
    const retired = await refuse({ session: S(1) });
    await sql(`UPDATE agent SET stage='working' WHERE key='scout'`);
    chk("A2' ★ 멈추거나 물러난 담당의 업무를 리브가 이어받지 않는다", paused === 409 && retired === 409 && await total() === before, [paused,retired]);
  }
  { await attach(3, "kim", "liv"); const { t } = await ask({ session: S(3) }); chk("B1'' 기본 에이전트를 일부러 붙인 세션이면 그 에이전트의 글이 간다", t.agent_key === "liv" && /«리브»\(liv\)/.test(prompts(t.id)[0]) && (await attached(t.id)) === "liv", prompts(t.id)); }
  { //  맡긴 뒤 자리가 나기 전에 떼거나 멈췄다.
    const late = async (change, back) => { const t = await inT(() => tasks.createTask({ requester: "kim", requesterSession: S(1), agentKey: "scout", prompt: "지시", harness: "claude", nodePref: "box" })); await change(); await inT(() => sched.tryAssignNow(t)); await back(); return { t: await task(t.id), p: prompts(t.id), on: await attached(t.id) }; };
    const a = await late(() => detach(1, "kim"), () => attach(1, "kim", "scout")), b = await late(() => sql(`UPDATE agent SET stage='paused' WHERE key='scout'`), () => sql(`UPDATE agent SET stage='working' WHERE key='scout'`)), c = await late(() => attach(1, "kim", "writer"), () => attach(1, "kim", "scout"));
    chk("B3 ★ 맡긴 뒤에 떼거나 멈추거나 바꿨으면 그 에이전트로 일하게 하지 않는다", [a, b, c].every((x) => x.t.status === "running" && J(x.p) === J(["지시"]) && x.on === null), [a, b, c]); }
  {
    for (const change of ["detach","paused","retired","replace"]) {
      const t = await inT(() => tasks.createTask({ requester:"kim", requesterSession:S(1), agentKey:"scout", agentBinding:"session", prompt:"지시", harness:"claude", nodePref:"box" }));
      if (change === "detach") await detach(1,"kim");
      else if (change === "replace") await attach(1,"kim","writer");
      else await sql(`UPDATE agent SET stage=$1 WHERE key='scout'`,[change]);
      await inT(() => sched.tryAssignNow(t));
      await sql(`UPDATE agent SET stage='working' WHERE key='scout'`);
      await attach(1,"kim","scout");
      const after = await task(t.id);
      chk("B3' ★ 명시한 담당이 대기 중 바뀌면 지시를 보내지 않는다 · " + change,
        after.status === "failed" && after.result?.reason === "binding_changed" && prompts(t.id).length === 0, after);
    }
  }
  {
    await sql(`UPDATE org_runtime_config SET use_run_guide=true WHERE id=1`);
    const { t } = await ask({session:S(1)}), [p = ""] = prompts(t.id);
    const { defaultGuide } = await at("agent-runtime/guidance.js"), g = defaultGuide(true);
    chk("B10 새 웍스의 위탁은 공통 안내, 위탁 안내, 지정한 역할과 지시를 한 번씩 받는다",
      [g.common,g.purposes.delegate,"숫자 먼저 보고한다",t.prompt].every(s => p.split(s).length === 2) &&
        !p.includes(g.purposes.conversation) && p.endsWith(t.prompt), p);
    await sql(`UPDATE org_runtime_config SET use_run_guide=false WHERE id=1`);
  }
  await clear();
  { const big = "가".repeat(33_000), t = await inT(() => tasks.createTask({ requester: "kim", requesterSession: S(1), agentKey: "scout", prompt: big, harness: "antigravity", nodePref: "box" })); await inT(() => sched.tryAssignNow(t));
    const u = await inT(() => tasks.createTask({ requester: "kim", requesterSession: S(1), agentKey: "scout", prompt: big, harness: "claude", nodePref: "box" })); await inT(() => sched.tryAssignNow(u));
    chk("B4 ★ 지시를 명령 인자로 받는 하네스에서 상한을 넘으면 글을 싣지 않는다 — 넘긴 채 띄우면 실행조차 되지 않는다", (await task(t.id)).status === "running" && prompts(t.id)[0] === big && (await attached(t.id)) === null && prompts(u.id)[0].length > big.length, [prompts(t.id)[0]?.length, prompts(u.id)[0]?.length]); }
  { const t = await inT(() => tasks.createTask({ requester: "kim", requesterSession: S(1), agentKey: "scout", prompt: "지시", harness: "claude", nodePref: "box" })); await without("SELECT", "agent", () => inT(() => sched.tryAssignNow(t)));
    chk("B5 ★ 에이전트의 글을 짓다 실패해도 위탁은 받은 지시로 돈다", (await task(t.id)).status === "running" && J(prompts(t.id)) === J(["지시"]), await task(t.id)); }
  { const { r, t } = await without("INSERT", "org_session_agent", () => ask({ session: S(1) })); chk("B9 ★ 세션에 붙이다 실패해도 위탁은 돌고, 시킨 쪽은 «시작했다»고 듣는다 — 배치에 실패했다고 하면 대기하지 않는 위탁은 도는 채로 취소된다", !r.queued && /실행 시작/.test(r.hint) && t.status === "running" && t.agent_key === "scout" && /조사원/.test(prompts(t.id)[0]) && (await attached(t.id)) === null, t); }
  // #6933 이전에는 조회 오류도 담당 없음으로 처리했다. 지정한 담당의 관계·중단 검사를 건너뛰지 않는다.
  {
    const count = async () => Number((await sql("SELECT count(*) n FROM org_task")).rows[0].n);
    const before = await count();
    const blocked = await without("SELECT", "org_session_agent", () => ask({ session: S(1) }).then(() => 0, e => e.status));
    chk("A6 ★ 담당 지정 여부를 읽지 못하면 위탁을 등록하지 않는다", blocked === 503 && await count() === before, blocked);
    const blockedBar = await without("SELECT", "agent", () => ask({ session: S(1) }).then(() => 0, e => e.status));
    chk("A6a ★ 지정한 담당의 권한을 확인하지 못하면 위탁을 등록하지 않는다", blockedBar === 503 && await count() === before, blockedBar);
    const { t } = await without("SELECT", "org_session_agent", () => ask());
    chk("A6b ★ 세션 밖의 위탁은 세션 담당 조회 장애와 관계없이 돈다",
      t.status === "running" && t.agent_key === "liv" && J(prompts(t.id)) === J(["경쟁사 가격을 표로 정리해"]), t.id);
    const { taskAssignment, agentOfJob } = await at("v6/record/task-agent.js");
    const check = () => inT(() => taskAssignment({ session: S(1), requester: "kim" }));
    await owner("ALTER TABLE org_session_agent RENAME TO before_session_agent");
    try {
      const current = await check();
      chk("A6c ★ 세션 담당을 지정할 수 없던 구판은 기본 담당을 유지한다", current.agentKey === "liv" && !current.agentBinding, current);
    } finally { await owner("ALTER TABLE before_session_agent RENAME TO org_session_agent"); }
    await owner("ALTER TABLE org_runtime_config RENAME COLUMN agent_record TO before_agent_record");
    try {
      const current = await inT(() => taskAssignment({session:S(8),requester:"kim"}));
      const fixed = await check().then(()=>0,err=>err.status);
      const job = await inT(() => agentOfJob("scout","kim"));
      chk("A6d ★ 구판의 미지정 위탁은 유지하고 지정된 담당을 확인할 수 없으면 중지한다",
        current.agentKey===null && !current.agentBinding && fixed===409 && job.key===null && !!job.rest && !job.broken,[current,fixed,job]);
    } finally { await owner("ALTER TABLE org_runtime_config RENAME COLUMN before_agent_record TO agent_record"); }
  }
  {
    await inT(() => setAgentRecordEnabled(false, "pgt"));
    try {
      const count=async()=>Number((await sql("SELECT count(*)::int AS n FROM org_task")).rows[0].n);
      const before=await count();
      const fixed=await ask({session:S(1)}).then(()=>null,err=>err);
      chk("A5 ★ 에이전트 앱을 끄면 지정한 담당을 빼고 위탁을 넣지 않는다",
        fixed?.status===409 && /에이전트/.test(fixed.message) && await count()===before);
      const {r,t}=await ask({session:S(8)});
      chk("A5' ★ 처음부터 담당을 지정하지 않은 위탁은 원래의 사람 요청으로 실행한다",
        t.agent_key===null && t.status==="running" && J(prompts(t.id))===J(["경쟁사 가격을 표로 정리해"]) && r.task.agent===null,t);
    } finally { await inT(() => setAgentRecordEnabled(true, "pgt")); }
  }
  { dflt = null; const { t } = await ask(); dflt = "liv"; chk("A8 기본 에이전트가 없으면 적지 않는다", t.agent_key === null && t.status === "running", t); }
  await clear();

  // ── 정기 작업 · 정리 업무 ──
  const cron = (o = {}) => inT(() => enqueueHeadlessTask({ prompt: "점검해", requester: "kim", jobId: "daily", harness: "claude", nodePref: "box", ...o })).then(async (r) => ({ r, t: await task(r.summary.task_id) }));
  { const { t } = await cron(); chk("A4 · B6 ★ 정기 작업은 기본 에이전트가 맡고 지시는 그대로다", t.agent_key === "liv" && J(prompts(t.id)) === J(["점검해"]) && (await attached(t.id)) === null, t); await clear();
    //  표식과 같은 이름의 세션에 누가 에이전트를 붙여 두었어도 정기 작업의 것이 아니다.
    await inT(() => attachSessionAgent("cron:daily", "kim", "scout")); const { t: u } = await cron(); chk("A4' ★ 정기 작업의 표식을 세션으로 읽지 않는다", u.agent_key === "liv" && J(prompts(u.id)) === J(["점검해"]), u); await clear();
    const { t: v } = await cron({ execProfile: "context", agentKey: "writer" }), w = (await clear(), await cron({ execProfile: "context" })).t; chk("A7 ★ 정리 업무는 부르는 쪽이 정한 에이전트 그대로다 — 정하지 않았으면 비운다", v.agent_key === "writer" && w.agent_key === null && J(prompts(v.id)) === J(["점검해"]), [v, w]); await clear(); }

  // ── C 에이전트 화면의 실행 목록 ──
  { await sql(`DELETE FROM org_task`); const put = async (o) => (await sql(`INSERT INTO org_task(requester, prompt, harness, status, agent_key, exec_profile, requester_session, error, result, created_at, finished_at) VALUES ($1,$2,'claude',$3,$4,$5,$6,$7,$8::jsonb, now() - make_interval(mins => $9::int), CASE WHEN $3 IN ('done','failed') THEN now() END) RETURNING id`,
      [o.by ?? "kim", o.prompt ?? "비밀 조사\n둘째 줄", o.status ?? "done", "agent" in o ? o.agent : "scout", o.profile ?? null, o.session ?? null, o.error ?? null, o.result ? J(o.result) : null, o.ago ?? 0])).rows[0].id;
    const ok = await put({ ago: 5, result: { summary: "결과는 42", metrics: { input_tokens: 1000, output_tokens: 200, cost_usd: 0.5 } } }), bad = await put({ ago: 4, status: "failed", error: "비밀 때문에 실패", result: { summary: "반쯤" } }), run = await put({ ago: 3, status: "running" }), job = await put({ ago: 2, session: "cron:daily", prompt: "정기 지시문" });
    await put({ profile: "context" }); await put({ profile: "action" }); await put({ profile: "app" }); await put({ agent: "writer" }); await put({ agent: null });
    const see = async (member, admin = false, key = "scout") => (await inT(() => record.call("agent_overview", { surface: "web", member, admin }, { agent: key }))).runs, pick = (r) => [r.ref, r.label, r.status, r.error, r.result ?? null, r.tokens, r.cost_usd], N = (id) => `node:${id}`;
    const mine = await see("kim"), adm = await see("boss", true), lead = await see("lead"), other = await see("lee");
    chk("C1 · C6 ★ 맡은 위탁만 최근 것부터 나온다 — 정리 업무 · 노드 작업 · 앱의 실행 · 다른 에이전트의 것은 없다", J(mine.map((r) => r.ref)) === J([job, run, bad, ok].map(N)) && mine.every((r) => r.source === "delegate"), mine);
    chk("C2 ★ 시킨 사람과 관리자는 무엇을 시켰고 어떻게 끝났는지 본다", [mine, adm].every((l) => J(pick(l[3])) === J([N(ok), "비밀 조사", "done", null, "결과는 42", 1200, 0.5]) && J(pick(l[2])) === J([N(bad), "비밀 조사", "failed", "비밀 때문에 실패", null, null, null]) && l[1].status === "running"), [mine, adm]);
    chk("C3 ★ 책임자는 비용까지만 본다 — 지시 · 까닭 · 결과는 시킨 사람의 것이다", J(pick(lead[3])) === J([N(ok), "맡긴 일", "done", null, null, 1200, 0.5]) && J(pick(lead[2])) === J([N(bad), "맡긴 일", "failed", null, null, null, null]) && !/비밀|결과는|반쯤/.test(J(lead)), lead);
    chk("C4 ★ 그 밖의 사람은 언제 돌았고 어떻게 끝났는지만 본다", J(pick(other[3])) === J([N(ok), "맡긴 일", "done", null, null, null, null]) && other.every((r) => r.tokens === null && r.cost_usd === null) && !/비밀|결과는|반쯤|kim/.test(J(other)), other);
    chk("C5 정기 작업은 볼 수 있는 사람에게만 그 작업의 이름으로 나온다", mine[0].label === "아침 점검" && lead[0].label === "예약 작업" && other[0].label === "예약 작업" && !/정기 지시문/.test(J([mine, lead, other])), [mine[0], lead[0]]);
    const l = (await inT(() => record.call("agent_list", { surface: "web", member: "lee" }, {}))).agents.find((a) => a.key === "scout"); chk("C4' ★ 에이전트 목록의 마지막 실행에도 지시가 새지 않는다", l.last_run?.label === "예약 작업" && l.last_run.status === "done", l.last_run);
    //  대화 실행 코어로 돈 것과 옛 길로 돈 것도 있다 — 셋을 이어 붙이지 않고 때 순서로 섞는다.
    { const conv = (await sql(`INSERT INTO org_agent_conversation(system, installation_id, conversation_key, audience) VALUES ('lively','ta','mix','{}'::jsonb) RETURNING id`)).rows[0].id;
      const core = (await sql(`INSERT INTO org_agent_run(conversation_id, state, requester, requester_key, audience, mode, prompt, asked_agent, created_at, ended_at, policy_closed) VALUES ($1,'done','{}'::jsonb,'ta','{"scope":"person"}'::jsonb,'shared','일','scout', now() - interval '210 seconds', now(), true) RETURNING id`, [conv])).rows[0].id;
      const old = (await sql(`INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, kind, account_kind, executor, prompt, record_agent, created_at) VALUES ('done','crm','kim','member','agent','api_key','job','일','scout', now() - interval '150 seconds') RETURNING id`)).rows[0].id;
      const mix = await see("kim"); chk("C8' ★ 세 갈래의 실행이 때 순서로 섞인다", J(mix.map((r) => r.ref ?? `old:${r.id}`)) === J([N(job), `old:${old}`, N(run), `conversation:r${core}`, N(bad), N(ok)]), mix.map((r) => [r.ref, r.id, r.at]));
      await sql(`DELETE FROM org_agent_run WHERE id=$1`, [core]); await sql(`DELETE FROM org_app_ai_run WHERE id=$1`, [old]); }
    await sql(`UPDATE org_task SET created_at = created_at - interval '1 day' WHERE agent_key='scout'`); const later = []; for (let i = 25; i > 0; i--) later.unshift(await put({ ago: i + 5 }));
    const extra = (await sql(`INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, kind, account_kind, executor, prompt, record_agent) VALUES ('done','crm','kim','member','agent','api_key','job','일','scout') RETURNING id`)).rows[0].id;
    const many = await see("kim"); chk("C8 ★ 갈래를 모두 합쳐 스무 개까지다", J(many.map((r) => r.ref ?? `old:${r.id}`)) === J([`old:${extra}`, ...later.slice(0, 19).map(N)]), many.map((r) => [r.ref, r.at])); await sql(`DELETE FROM org_app_ai_run WHERE id=$1`, [extra]); await sql(`DELETE FROM org_task WHERE id = ANY($1)`, [later]);
    await owner(`ALTER TABLE org_task RENAME COLUMN agent_key TO agent_key_gone`); const none = await see("kim").catch((e) => e); await owner(`ALTER TABLE org_task RENAME COLUMN agent_key_gone TO agent_key`);
    chk("C7 ★ 칸이 아직 없는 DB 에서도 화면은 열린다", Array.isArray(none) && none.length === 0, String(none));

    // ── F 도구가 보이는 이름 ──
    const status = (id, by = "kim") => inT(() => cap("delegate_status").handler({ id: Number(id) }, user(by))).then((r) => r.task), list = () => inT(() => cap("delegate_list").handler({ limit: 200 }, user("kim"))).then((r) => r.tasks);
    const a = await status(ok), li = await list(); chk("F1' ★ 상태와 목록에 맡은 에이전트의 이름이 온다. 모르면 null", J(a.agent) === J({ key: "scout", name: "조사원" }) && J([...new Set(li.map((x) => x.agent?.name ?? null))].sort()) === J(["글쓴이", "조사원", null].sort()) && li.every((x) => !("agent_key" in x) && !("ai_account" in x)), li.slice(0, 3));
    await sql(`UPDATE org_task SET agent_key='gone' WHERE id=$1`, [ok]); chk("F3 지워진 에이전트는 key 로 보인다", J((await status(ok)).agent) === J({ key: "gone", name: "gone" }));
    const blind = await without("SELECT", "agent", list); chk("F4 ★ 이름을 읽다 실패해도 목록은 나온다", blind.length === li.length && blind.some((x) => x.agent?.name === "scout"), blind.length); await sql(`DELETE FROM org_task`); }

  // ── G 한 컴퓨터가 한꺼번에 맡는 수 ──
  { const express = (await import("express")).default, app = express(); app.use(express.json()); app.use((_q, _s, next) => inT(async () => next()));
    (await at("node/routes.js")).registerNodeRoutes(app, { verifyAccessToken: async (token) => ({ token, clientId: "pg", scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 600, extra: { userId: token, scopes: token === "boss" ? ["admin"] : [] } }) }); app.use((e, _q, res, _n) => res.status(e.status ?? 500).json({ error: String(e.message) }));
    const srv = await new Promise((ok) => { const x = app.listen(0, "127.0.0.1", () => ok(x)); }), base = `http://127.0.0.1:${srv.address().port}/api/ui/nodes`, H = (t) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
    const set = async (id, slots, by = "kim") => { const r = await fetch(`${base}/${id}/task-slots`, { method: "POST", headers: H(by), body: J({ slots }) }); return [r.status, (await r.json()).task_slots]; }, saw = async (id, by = "kim") => { const n = (await (await fetch(base, { headers: H(by) })).json()).nodes.find((x) => x.id === id); return [n?.task_slots ?? null, n?.task_slots_default]; }, of = async (id) => (await sql(`SELECT task_slots FROM org_node WHERE id=$1`, [id])).rows[0].task_slots;
    /** 그 컴퓨터로 n 번 보내 몇이 도는지 본다. */
    const fits = async (n, node = "box", by = "kim") => { const out = []; for (let i = 0; i < n; i++) out.push((await ask({ node, by })).t.status); await sql(`DELETE FROM org_task`); return out.join(" "); };
    chk("G6 ★ 비우면 기본값으로 돌아간다 — 구성원의 컴퓨터는 하나다", J(await set("box", null)) === J([200, null]) && J(await saw("box")) === J([null, 1]) && (await fits(2)) === "running queued", await saw("box"));
    chk("G2 ★ 정한 수만큼 한꺼번에 돈다", J(await set("box", 3)) === J([200, 3]) && J(await saw("box")) === J([3, 1]) && (await fits(4)) === "running running running queued", await saw("box"));
    chk("G2' ★ 0 이면 받지 않는다", J(await set("box", 0)) === J([200, 0]) && (await fits(1)) === "queued");
    await set("box", 2); const bad = []; for (const v of [-1, 17, 1.5, "3", undefined, true]) bad.push((await set("box", v))[0]); chk("G3 받을 수 없는 값은 400 이고 전의 값이 남는다", bad.every((x) => x === 400) && (await of("box")) === 2, bad);
    chk("G4 ★ 주인과 관리자만 바꾼다 — 공유받아 쓰는 사람은 못 바꾼다", (await set("spare", 5, "kim"))[0] === 403 && (await of("spare")) === null && (await set("spare", 5, "boss"))[0] === 200 && (await of("spare")) === 5 && (await set("없는것", 1, "boss"))[0] === 404, await of("spare"));
    chk("G1 다른 컴퓨터의 수는 서로 상관없다", (await fits(3, "spare", "lee")) === "running running running");
    await owner(`ALTER TABLE org_node RENAME COLUMN task_slots TO task_slots_gone`); const roll = [(await set("box", 4))[0], await fits(2), await saw("box")]; await owner(`ALTER TABLE org_node RENAME COLUMN task_slots_gone TO task_slots`);
    chk("G5 ★ 칸이 아직 없는 DB 에서는 기본값으로 돌고, 저장은 잠시 뒤에 하라고 한다", J(roll) === J([503, "running queued", [null, 1]]), roll);
    await new Promise((ok) => srv.close(ok)); }

  // ── H 정기 작업에 맡을 에이전트를 정한다 ──
  { const PARAMS = { prompt: "밤새 온 일을 확인해", node: "box", harness: "claude", requester: "kim", agent_key: "scout" }, stage = (v) => sql(`UPDATE agent SET stage=$1 WHERE key='scout'`, [v]);
    /** 정기 작업을 그 설정으로 두고 한 번 돌린다. */
    const fire = async (over = {}) => { await clear(); const params = { ...PARAMS, ...over }; await sql(`DELETE FROM org_cron WHERE id='watch'`); await sql(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES ('watch', '밤 점검', 'agent_headless', $1::jsonb, 86400, true, 'kim')`, [J(params)]);
      const r = await inT(() => runAgentHeadless(params, "watch", "kim")), n = (await sql(`SELECT count(*)::int AS n FROM org_task WHERE status='running'`)).rows[0].n; return { r, n, t: r.summary?.task_id && !r.summary.skipped ? await task(r.summary.task_id) : null }; };
    const a = await fire(), [p = ""] = prompts(a.t?.id), view = async (member) => inT(() => record.call("agent_overview", { surface: "web", member }, { agent: "scout" }));
    chk("H1 ★ 정해 둔 에이전트가 맡는다 — 그 에이전트의 글이 앞에, 정기 작업의 지시가 뒤에 가고, 세션에 그 에이전트가 붙는다", a.r.status === "ok" && a.r.summary.agent === "scout" && a.t.agent_key === "scout" && a.t.agent_binding === "schedule" && p.startsWith("# 이 세션은 에이전트 «조사원»(scout)로 일한다") && p.endsWith("\n\n밤새 온 일을 확인해") && (await attached(a.t.id)) === "scout", { a, p });
    const seen = await view("kim"); chk("H1' ★ 실행이 그 에이전트의 화면에 정기 작업의 이름으로 남는다", seen.runs[0]?.ref === `node:${a.t.id}` && seen.runs[0].label === "밤 점검", seen.runs[0]);
    await stage("paused"); const b = await fire(); await stage("working"); const c = await fire();
    chk("H2 ★ 그 에이전트를 멈추면 쉰다 — 고장으로 세지 않고, 다시 일하면 돈다", b.r.status === "skipped" && /멈춰 있습니다/.test(b.r.summary.skipped) && b.n === 0 && c.t?.status === "running" && c.t.agent_key === "scout", { b, c });
    await stage("retired"); const d = await fire(); await stage("working"); const e = await fire({ agent_key: "gone" }), f = await fire({ requester: "lee", node: "spare" });
    chk("H3 ★ 물러났거나 없거나, 돌리기로 정한 사람이 맡길 수 없으면 까닭과 함께 고장으로 적는다 — 다른 에이전트가 대신 하지 않는다", [d, e, f].every((x) => x.r.status === "error" && x.n === 0) && /물러났습니다/.test(d.r.summary.error) && /없습니다/.test(e.r.summary.error) && /맡길 수 없습니다/.test(f.r.summary.error), [d, e, f]);
    //  엔진으로 돌린다 — 무엇이 org_cron 에 남나.
    const again = async () => { const r = await inT(() => runCronById("watch")); return { r, row: (await sql(`SELECT enabled, last_run_at, last_status, fail_streak FROM org_cron WHERE id='watch'`)).rows[0] }; };
    const engine = async (once) => { await clear(); await sql(`DELETE FROM org_cron WHERE id='watch'`); await sql(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, run_once, created_by) VALUES ('watch', '밤 점검', 'agent_headless', $1::jsonb, 86400, true, $2, 'kim')`, [J(PARAMS), once]); return again(); };
    await stage("paused"); const rest = await engine(false), wait = await engine(true); await stage("working"); const went = await again(); await stage("retired"); const bad = await engine(false), badOnce = await engine(true); await stage("working");
    chk("H2' ★ 1회성은 에이전트가 멈춰 있는 동안 미룬다 — 한 번도 돌지 못하고 꺼지지 않고, 다시 일하면 한 번 돌고 꺼진다", wait.row.enabled === true && wait.row.last_run_at === null && went.r.status === "ok" && went.row.enabled === false, { wait, went });
    chk("H3' ★ 멈춘 것은 연속 실패로 세지 않고, 사람이 고쳐야 하는 것은 센다 — 쉰 것으로 적으면 아무도 모른 채 영영 돌지 않는다", J([rest.row.last_status, Number(rest.row.fail_streak)]) === J(["skipped", 0]) && J([bad.row.last_status, Number(bad.row.fail_streak)]) === J(["error", 1]) && badOnce.row.last_status === "error" && badOnce.row.enabled === false, { rest, bad, badOnce });
    await inT(() => setAgentRecordEnabled(false, "pgt"));
    try {
      const g=await fire(), personal=await fire({agent_key:undefined});
      chk("H4 ★ 에이전트 앱이 꺼졌으면 지정된 업무를 다른 신원으로 실행하지 않고 사유를 적는다",
        g.r.status==="skipped" && g.n===0 && !g.t && /에이전트/.test(g.r.summary.skipped) && g.r.summary.agent==="scout",g);
      chk("H4' ★ 담당 미지정 개인 일정은 원래 요청자와 지시를 유지한다",
        personal.t?.status==="running" && personal.t.requester==="kim" && personal.t.agent_key===null &&
        J(prompts(personal.t.id))===J([PARAMS.prompt]),personal);
      const later=await engine(true);
      chk("H4'' ★ 담당이 필요했던 일회 일정은 앱을 다시 켤 때까지 실행을 미룬다",
        later.row.enabled && later.row.last_run_at===null && Number(later.row.fail_streak)===0,later);
    } finally { await inT(() => setAgentRecordEnabled(true, "pgt")); }
    const restored=await again();
    chk("H4''' ★ 앱을 다시 켜면 미룬 일정이 원래 담당으로 한 번 실행된다",
      restored.r.status==="ok" && restored.r.summary.agent==="scout" && !restored.row.enabled,restored);
    // #6933 담당을 확인하지 못한 예약을 무담당으로 대신 실행하지 않는다. 1회성은 다음 확인 때까지 보류한다.
    const h = await without("SELECT", "agent", fire);
    chk("H5 ★ 지정한 담당을 읽지 못하면 정기 작업을 시작하지 않는다", h.r.status === "skipped" && h.n === 0 && !h.t, h);
    const pendingOnce = await without("SELECT", "agent", () => engine(true)), resumed = await again();
    chk("H5' ★ 일시적 장애로 보류한 1회성은 담당을 확인한 뒤 실행한다",
      pendingOnce.row.enabled === true && pendingOnce.row.last_run_at === null && resumed.r.status === "ok" && resumed.row.enabled === false,
      { pendingOnce, resumed });
    await fire(); await clear(); const late = await inT(() => tasks.createTask({ requester: "kim", requesterSession: "cron:watch", agentKey: "scout", prompt: "지시", harness: "claude", nodePref: "box" })); await sql(`UPDATE org_cron SET params = params || '{"agent_key":"writer"}' WHERE id='watch'`); await inT(() => sched.tryAssignNow(late));
    chk("H6 맡긴 뒤 자리가 나기 전에 다른 에이전트로 바꿨으면 앞 에이전트로 일하게 하지 않는다", (await task(late.id)).status === "running" && J(prompts(late.id)) === J(["지시"]) && (await attached(late.id)) === null, prompts(late.id)); await clear();
    const pending = await inT(() => tasks.createTask({requester:"kim",requesterSession:"cron:watch",agentKey:"scout",agentBinding:"schedule",prompt:"전달하면 안 되는 지시",harness:"claude",nodePref:"box"}));
    await inT(() => sched.tryAssignNow(pending));
    chk("H6' ★ 예약 업무의 새 담당은 이전 담당에게 맡긴 지시를 넘겨받지 않는다", (await task(pending.id)).status === "failed" && prompts(pending.id).length === 0);

    const cron = async (name, by, input) => { try { return await inT(() => cronCapabilities.find((x) => x.name === name).handler(input, user(by, by === "boss" ? ["items", "context", "memory", "admin"] : undefined), { actor: by })); } catch (err) { return err.status ?? String(err); } };
    const set = async (by, input) => { const r = await cron("cron_set", by, input); return r.job ?? r; }, state = () => inT(() => getCronJobState("watch"));
    await sql(`DELETE FROM org_cron WHERE id='watch'`); const NEW = { id: "watch", label: "밤 점검", action: "agent_headless", params: { prompt: "p", agent_key: "scout" }, interval_sec: 86400 };
    const no = [await set("lee", NEW), await set("kim", { ...NEW, params: { prompt: "p", agent_key: "gone" } })], none = await state(), ok = await set("kim", NEW), edit = await set("lee", { id: "watch", params: { prompt: "남이 바꾼 지시", agent_key: "scout" } }), kept = await state(), off = await set("lee", { id: "watch", enabled: false }), on = await set("lee", { id: "watch", enabled: true }), was = await state();
    chk("H7 ★ 그 에이전트에게 일을 맡길 수 있는 사람만 정한다 — 그 에이전트의 이름과 할당된 계정으로 돌기 때문이다. 없는 에이전트는 정하지 못한다", no[0] === 403 && no[1] === 400 && !none && ok?.params?.agent_key === "scout", { no, none, ok });
    chk("H7' ★ 남은 그 작업의 지시를 고치거나 다시 켜지 못한다 — 끄는 것은 된다", edit === 403 && kept.params.prompt === "p" && off?.enabled === false && on === 403 && was.enabled === false, { edit, kept, off, on, was });
    chk("H7'' 멈춘 에이전트도 미리 정해 둘 수 있다", (await stage("paused"), await set("kim", { id: "watch", enabled: true }))?.enabled === true); await stage("working");
    const MINE = { prompt: "p", agent_key: "scout" }, BOUND = { ...MINE, requester: "kim" }, sly = []; for (const x of [{ params: { prompt: "남이 바꾼 지시" } }, { params: { prompt: "남이 바꾼 지시", agent_key: "writer" } }, { action: "agent_inject", params: { session: "s", prompt: "남이 바꾼 지시" } }]) sly.push(await set("lee", { id: "watch", ...x })); const same = await state();
    chk("H7‴ ★ 정해 둔 에이전트를 빼거나, 다른 에이전트나 다른 할 일로 바꾸는 길로도 고치지 못한다", J(sly) === "[403,403,403]" && same.action === "agent_headless" && J(same.params) === J(BOUND), { sly, same });
    const count = async () => (await sql(`SELECT count(*)::int AS n FROM org_task`)).rows[0].n, n0 = await count(), r1 = await cron("cron_run_now", "lee", { id: "watch" }), n1 = await count(), r2 = await cron("cron_run_now", "kim", { id: "watch" }), n2 = await count(); await clear();
    chk("H7⁗ ★ 지금 돌리기도 그 에이전트에게 일을 맡길 수 있는 사람만 한다", r1 === 403 && n1 === n0 && r2.status === "ok" && n2 === n0 + 1, { r1, r2, n: [n0, n1, n2] });
    const put = async (key, by = "kim") => { await sql(`UPDATE org_cron SET params = $1::jsonb, created_by = $2 WHERE id='watch'`, [J({ prompt: "p", ...(key ? { agent_key: key } : {}) }), by]); };
    const drop = by => set(by, { id: "watch", params: { prompt: "p" } });
    const foreignBoss = await drop("boss"), unchanged = await state();
    const move = (by, prompt) => set(by, { id: "watch", params: { prompt, agent_key: "liv" } });
    await put("scout", "boss"); const bossDrop = await drop("boss"), boss = await move("boss", "p");
    await put("gone"); const foreignLost = await move("lee", "새 지시");
    await put("gone", "lee"); const lostDrop = await drop("lee"), lost = await move("lee", "새 지시");
    chk("H7⁗' ★ 관리자도 타인 계정의 예약은 바꾸지 않는다. 자기 예약에서는 관리자가 담당을 바꾸고 구성원이 삭제된 담당을 다른 에이전트로 바꾼다. 담당을 비우지는 못한다",
      foreignBoss === 403 && J(unchanged.params) === J(BOUND) && bossDrop === 400 && boss.params?.agent_key === "liv" && boss.params?.requester === "boss"
      && foreignLost === 403 && lostDrop === 400 && lost.params?.prompt === "새 지시" && lost.params?.agent_key === "liv" && lost.params?.requester === "lee",
      { foreignBoss, unchanged, bossDrop, boss, foreignLost, lostDrop, lost });
    await put("scout", "lee");
    const ownNoAsk = await drop("lee"), direct = await cron("cron_run_now", "lee", { id: "watch" });
    chk("H7⁗-1 자기 계정이어도 맡길 수 없는 담당을 빼거나 지금 돌리지 못한다",
      ownNoAsk === 403 && direct === 403 && (await state()).params.agent_key === "scout", { ownNoAsk, direct });
    await put(null, "lee"); const byLee = await set("kim", { id: "watch", params: MINE });
    const forbidden = await set("lee", { id: "watch", params: MINE });
    await put(null); const asLee = await set("kim", { id: "watch", params: { ...MINE, requester: "lee" } }), mine = await set("kim", { id: "watch", params: MINE });
    chk("H7⁗'' ★ 맡길 수 없는 담당자를 자기 예약에 넣거나 타인 계정으로 돌리지 못한다",
      byLee === 403 && asLee === 403 && forbidden === 403 && J(mine.params) === J(BOUND), { byLee, asLee, forbidden, mine });
    const wide = await set("kim", { id: "watch", params: { ...MINE, agent_key: "\n scout\t" } });
    chk("H7⁗‴ ★ 이름 앞뒤 빈칸을 떼고 실행 계정을 유지한다", J(wide.params) === J(BOUND), wide);

    //  ── I 시간 상한 ──
    const runs1 = async (over) => { const x = await fire(over); return [x.r.status, x.t?.status, x.t?.timeout_sec]; };
    const caps = [await runs1({ timeout_min: 1 }), await runs1({ timeout_min: 90 }), await runs1({ timeout_min: 360 }), await runs1({ timeout_min: "120" })];
    chk("I1 ★ 정한 분이 그 작업이 시킨 일의 상한이 된다 — 1분과 360분도", J(caps) === J([60, 5400, 21600, 7200].map((s) => ["ok", "running", s])), caps);
    const plain = [await runs1({}), await runs1({ timeout_min: "" }), await runs1({ timeout_min: null })], broken = [await runs1({ timeout_min: 361 }), await runs1({ timeout_min: "한 시간" })];
    chk("I2 ★ 정하지 않으면 60분이다", plain.every((x) => J(x) === J(["ok", "running", 3600])), plain); chk("I3 ★ 저장된 값이 깨져 있어도 서지 않고 60분으로 돈다", broken.every((x) => J(x) === J(["ok", "running", 3600])), broken); await clear();
    await sql(`DELETE FROM org_cron WHERE id='watch'`); await set("kim", { ...NEW, params: { ...MINE, timeout_min: 90 } }); const nope = []; for (const v of [0, 361, 1.5, "한 시간"]) nope.push(await set("kim", { id: "watch", params: { ...MINE, timeout_min: v } }));
    const fresh = await set("kim", { ...NEW, id: "watch2", params: { ...MINE, timeout_min: 361 } }); chk("I4 ★ 받을 수 없는 값은 저장하지 않는다 — 전의 값이 남고, 새 작업은 만들어지지 않는다", J(nope) === "[400,400,400,400]" && (await state()).params.timeout_min === 90 && fresh === 400 && !(await inT(() => getCronJobState("watch2"))), { nope, fresh, now: await state() });
    const text = await set("kim", { id: "watch", params: { ...MINE, agent_key: " scout ", timeout_min: " 120 " } }), toggled = await set("kim", { id: "watch", enabled: false }), blank = await set("kim", { id: "watch", enabled: true, params: { ...MINE, timeout_min: "" } });
    chk("I5 ★ 화면이 보낸 글자는 수로 저장하고, 비우면 칸을 지운다", text.params.timeout_min === 120 && J(blank.params) === J(BOUND), { text, blank }); chk("I6 켜고 끄는 것과 다른 칸은 그대로다", toggled.params.timeout_min === 120 && toggled.params.agent_key === "scout" && toggled.params.prompt === "p", toggled);

    //  ── J 실행 기간 · 제외일 · 하루 상한(#6933) — 앱 호출 규칙과 같은 항목 ──
    const { withScheduleInvocation } = await at("agent-runtime/invocation.js"), { orgTimezone } = await at("org/timezone.js");
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: await inT(orgTimezone) }).format(new Date()), timed = (over) => withScheduleInvocation(false, () => fire(over)), old = () => sql(`UPDATE org_task SET created_at = created_at - interval '2 days' WHERE requester_session = 'cron:watch'`);
    const shut = [await timed({ exceptions: [today] }), await timed({ active_window: { start: "2099-01-01T00:00:00Z" } }), await timed({ active_window: { end: "2026-01-01T00:00:00Z" } })], free = await timed({ exceptions: ["2026-01-01"], active_window: { start: "2026-01-01T00:00:00Z", end: "2099-01-01T00:00:00Z" } });
    chk("J1 ★ 제외한 날과 정한 기간 밖의 차례는 까닭을 적고 건너뛴다", shut.every((x) => x.r.status === "skipped" && x.n === 0) && /제외/.test(shut[0].r.summary.reason) && /시작되지 않았/.test(shut[1].r.summary.reason) && /종료/.test(shut[2].r.summary.reason) && free.r.status === "ok" && free.t?.status === "running", { shut, free });
    const byHand = await fire({ exceptions: [today], daily_limit: 1 }); chk("J2 ★ 사람이 누른 [지금 실행]은 막지 않는다", byHand.r.status === "ok" && byHand.t?.status === "running", byHand);
    await old(); const daily = []; for (let i = 0; i < 3; i++) daily.push((await timed({ daily_limit: 2 })).r); await old(); const next = await timed({ daily_limit: 2 }); await clear();
    chk("J3 ★ 하루 상한을 채우면 최근 24시간이 지날 때까지 건너뛴다", J(daily.map((r) => r.status)) === J(["ok", "ok", "skipped"]) && /한도/.test(daily[2].summary.reason) && next.r.status === "ok", { daily, next });
    const RULE = { active_window: { start: "2027-01-04T00:00:00Z" }, exceptions: ["2027-01-05"], daily_limit: 3 }, saved = await set("kim", { id: "watch", params: { ...MINE, ...RULE, daily_limit: "3" } });
    const refused = []; for (const x of [{ exceptions: ["2027-02-30"] }, { active_window: { start: "내일" } }, { daily_limit: 0 }, { tools: ["knowledge_get"] }]) refused.push(await set("kim", { id: "watch", params: { ...MINE, ...x } })); refused.push(await set("kim", { id: "watch", run_once: true }));
    const now = await state(), cleared = await set("kim", { id: "watch", params: { ...MINE, active_window: null, exceptions: "", daily_limit: "" } });
    chk("J4 ★ 받을 수 없는 값과 지킬 수 없는 도구 선택은 저장하지 않고, 한 번만 실행하는 예약에는 걸지 않는다", J(refused) === "[400,400,400,400,400]" && Object.entries(RULE).every(([k, v]) => J(saved.params?.[k]) === J(v) && J(now.params[k]) === J(v)) && now.run_once === false && J(cleared.params) === J(BOUND), { saved, refused, now, cleared });

    const duty = async () => (await view("kim")).duties, retire = async () => { try { return (await inT(() => record.call("agent_define", { surface: "web", member: "lead", admin: true }, { key: "scout", stage: "retired", reason: "시험", apply: true }))).status; } catch (err) { return String(err.message); } };
    const held = await duty(), stay = await retire(); await set("kim", { id: "watch", enabled: false }); const idle = await duty(), go = await retire();
    chk("H8 ★ 맡은 정기 작업이 그 에이전트의 «맡은 업무»에 보인다", J(held.map((x) => [x.key, x.label, x.on])) === J([["cron:watch", "밤 점검", true]]) && idle.length === 1 && idle[0].on === false, { held, idle });
    chk("H8' ★ 켜진 정기 작업을 맡은 채로는 물러나지 못한다 — 끄면 물러난다", /맡은 일이 1개/.test(stay) && go === "applied", { stay, go });

    //  ── K 새 반복 예약의 담당 ──
    { await stage("working"); await sql(`DELETE FROM org_cron WHERE id='watch'`); await clear();
    const told = async (input) => { try { await inT(() => cronCapabilities.find((x) => x.name === "cron_set").handler(input, user("kim"), { actor: "kim" })); return null; } catch (err) { return [err.status, err.message]; } };
    const loose = { ...NEW, params: { prompt: "p" } }, bare = await told(loose), nothing = await state(), onceJob = await set("kim", { ...loose, run_once: true }), again2 = await set("kim", { id: "watch", run_once: false });
    chk("K1 ★ 담당 없는 새 반복 예약은 저장하지 않고 무엇을 정할지 기본 에이전트와 함께 알린다. 한 번만 실행하는 일정은 그대로 만든다", bare?.[0] === 400 && /agent_key.*liv/.test(bare[1]) && !nothing && onceJob?.run_once === true && !onceJob.params.agent_key && again2 === 400, { bare, nothing, onceJob, again2 });
    await sql(`DELETE FROM org_cron WHERE id='watch'`); await sql(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES ('watch', '옛 점검', 'agent_headless', '{"prompt":"p"}'::jsonb, 86400, true, 'kim')`);
    const old = await set("kim", { id: "watch", params: { prompt: "고친 지시" }, interval_sec: 7200 }), ran = await cron("cron_run_now", "kim", { id: "watch" }), oldTask = await task(ran.summary?.task_id);
    chk("K2 ★ 담당 없이 이미 돌던 예약은 그대로 고치고 돌린다. 실행 신원과 지시도 그대로다", old?.params?.prompt === "고친 지시" && !old.params.agent_key && old.interval_sec === 7200 && oldTask.requester === "kim" && oldTask.agent_key === "liv" && J(prompts(oldTask.id)) === J(["고친 지시"]), { old, ran, oldTask }); await clear();
    await inT(() => setAgentRecordEnabled(false, "pgt")); const without2 = await set("kim", { ...loose, id: "no-agents" }); await inT(() => setAgentRecordEnabled(true, "pgt")); await sql(`DELETE FROM org_cron WHERE id='no-agents'`);
    chk("K3 에이전트 앱을 끈 워크스페이스에는 고를 담당이 없으므로 종전대로 저장한다", without2?.id === "no-agents", without2);

    //  코드 분류도 코드를 읽고 판단하는 일이라 같은 규칙이다.
    await sql(`INSERT INTO repo(name) VALUES('app')`); await sql(`INSERT INTO code_unit(repo_id, kind, path) SELECT id, 'dir', 'src/pay' FROM repo WHERE name='app'`);
    const { runMapHeadless } = await at("scheduler/actions/map-bootstrap.js"), CODE = { id: "code", label: "코드 분류", action: "map_unmapped_headless", interval_sec: 86400 }, mapRun = async (params, once) => { await clear(); const r = await inT(() => runMapHeadless(params, "code", "kim", once)); return { r, t: r.summary?.task_id && !r.summary.skipped ? await task(r.summary.task_id) : null }; };
    const noOne = await told({ ...CODE, params: { repo: "app" } }), codeJob = await set("kim", { ...CODE, params: { repo: "app", harness: "claude", agent_key: "scout" } });
    const by = await mapRun(codeJob.params), persona = prompts(by.t?.id)[0] ?? "", duties2 = await duty(); await stage("paused"); const rest2 = await mapRun(codeJob.params), rest1 = await mapRun(codeJob.params, true); await stage("working"); const legacy = await mapRun({ repo: "app", harness: "claude" });
    chk("K4 ★ 코드 분류의 새 반복 예약도 담당을 정한다. 그 에이전트로 일하고 멈추면 쉰다. 담당 없는 옛 예약은 종전대로 돈다", noOne?.[0] === 400 && by.t?.agent_key === "scout" && persona.includes("조사원") && persona.includes("app") && rest2.r.status === "skipped" && !rest2.t && rest1.r.status === "deferred" && legacy.t?.agent_key === "liv" && !(prompts(legacy.t?.id)[0] ?? "").includes("조사원"), { noOne, codeJob, by, rest2, rest1, legacy, persona: persona.slice(0, 200) });
    chk("K4' ★ 그 예약도 «맡은 업무»에 보이고, 켜 둔 채로는 물러나지 못한다", duties2.some((x) => x.key === "cron:code" && x.on) && /맡은 일이 1개/.test(await retire()), duties2);
    const kept2 = await told({ id: "old-way", action: "agent_inject", params: { session: "s", prompt: "p" }, interval_sec: 3600 }), sessions = (await sql(`SELECT count(*)::int AS n FROM org_cron WHERE id='old-way'`)).rows[0].n;
    chk("K5 항상 켜 둔 세션에 지시를 넣는 예약은 새로 만들지 않는다", (kept2?.[0] === 400 || kept2?.[0] === 403) && sessions === 0, kept2); }

    //  ── L 모의 실행(#6933) — 예약과 같은 판정으로 답하고, 저장하거나 보내지 않는다 ──
    { const { runSettingsCapabilities } = await at("capabilities/run-settings.js"), preview = runSettingsCapabilities.find((c) => c.name === "run_settings_preview"), { sessionToolNames } = await at("capabilities/operation-catalog.js");
    const member = (id) => ({ userId: id, email: `${id}@example.test`, projects: [], scopes: ["items", "context", "memory"], tokenSource: "session" });
    const dry = (id = "watch", by = "kim", more = {}) => inT(() => preview.handler({ purpose: "schedule", simulation: { cron_id: id, ...more } }, member(by), {})).catch((err) => err.status);
    //  무엇이든 새로 적히거나 컴퓨터로 나가면 달라지는 값.
    const trace = async () => J([(await sql(`SELECT (SELECT count(*) FROM org_task) t, (SELECT count(*) FROM org_agent_run) r, (SELECT count(*) FROM org_agent_job) j, (SELECT count(*) FROM org_agent_event) e, (SELECT count(*) FROM org_app_notification) n,
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM org_cron c) c`)).rows, box.got.length, spare.got.length]);
    const put = async (over = {}, on = true) => { await clear(); await sql(`DELETE FROM org_cron WHERE id='watch'`); await sql(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES ('watch', '밤 점검', 'agent_headless', $1::jsonb, 86400, $2, 'kim')`, [J({ ...PARAMS, ...over }), on]); };
    const quiet = async (fn) => { const was = await trace(), r = await fn(); return { r, same: was === await trace() }; };
    await stage("working"); await put({ timeout_min: 90 });
    const plan = await quiet(dry), d = plan.r?.decision, told2 = await quiet(() => dry("watch", "lee")), ran2 = await cron("cron_run_now", "kim", { id: "watch" }), real = await task(ran2.summary?.task_id), mine2 = await inT(() => sessionToolNames(member("kim"), false));
    const applied = (key) => d?.settings.find((x) => x.key === key);
    chk("L1 ★ 정기 위탁을 미리 보면 실제로 맡길 지시와 담당 · 시간 · 도구 · 비용 · 받는 곳을 말하고, 아무것도 저장하거나 보내지 않는다", plan.same && d?.ok === true && d.agent === "scout" && real.agent_key === "scout" && plan.r.text === prompts(real.id)[0] && real.timeout_sec === 5400
      && applied("timeoutSec")?.value === 5400 && applied("node")?.status === "resolved" && real.node_id === "box" && d.duplicate === false && mine2.length > 0 && J(d.tools) === J([...mine2].sort()) && /사람이 등록한 AI 계정/.test(d.cost) && !!d.recipient && d.settings.length === 120, { same: plan.same, d: d && { ...d, settings: [applied("timeoutSec"), applied("node")], tools: d.tools.length, tool_sources: 0 }, text: plan.r?.text?.slice(0, 80), real });
    const busy = await quiet(dry); await clear();
    chk("L2 ★ 앞선 실행이 남아 있으면 겹친다고 말한다", busy.same && busy.r?.decision?.ok === false && busy.r.decision.duplicate === true && /끝나지 않아/.test(busy.r.decision.message), busy);
    const stops = {}; for (const [name, over] of [["day", { exceptions: [today] }], ["used", { daily_limit: 1 }], ["empty", { prompt: " " }], ["gone", { agent_key: "gone" }]]) { await put(over); if (name === "used") { await cron("cron_run_now", "kim", { id: "watch" }); await clear(); } stops[name] = await quiet(dry); }
    await put(); await stage("paused"); stops.paused = await quiet(dry); await stage("working");
    chk("L3 ★ 제외한 날 · 하루 상한 · 비어 있는 지시 · 없거나 멈춘 담당이면 실제로 도는 때와 같은 까닭으로 막힌다", Object.values(stops).every((x) => x.same && x.r?.decision?.ok === false && !x.r.text && !x.r.decision.tools.length)
      && [["day", /제외/], ["used", /한도/], ["empty", /지시 내용/], ["gone", /없습니다/], ["paused", /멈춰/]].every(([k, re]) => re.test(stops[k].r.decision.message)), Object.fromEntries(Object.entries(stops).map(([k, x]) => [k, x.same, x.r?.decision?.message])));
    await put({}, false); const off = await quiet(dry), mixed = await quiet(() => dry("watch", "kim", { prompt: "다른 지시" })), none = await quiet(() => dry("no-such")), notMine = await quiet(() => dry("daily", "kim"));
    chk("L4 ★ 남의 예약은 볼 수 없고, 저장된 지시를 바꿔 넣을 수 없다. 꺼 둔 예약은 켜야 돈다고 알린다", told2.r === 403 && told2.same && off.r?.decision?.ok === true && off.r.decision.limitations.some((x) => /꺼 둔 예약/.test(x)) && mixed.r?.decision?.ok === false && none.r === 404 && notMine.r?.decision?.ok === false && [off, mixed, none, notMine].every((x) => x.same), { told2, off: off.r?.decision?.limitations, mixed: mixed.r?.decision?.message, none, notMine: notMine.r?.decision?.message ?? notMine.r });
    await put({ requester: "", harness: "" }); await sql(`UPDATE org_cron SET params = params - 'node' WHERE id='watch'`); const guess = await quiet(dry);
    chk("L5 ★ AI를 정하지 않았고 로그인을 확인하지 못했으면 가정한 값이라고 알린다. 확인하려고 세션을 열지 않는다", guess.same && guess.r?.decision && (guess.r.decision.ok === false || guess.r.decision.limitations.some((x) => /로그인을 확인하지 못해/.test(x))), { same: guess.same, m: guess.r?.decision?.message, l: guess.r?.decision?.limitations }); await clear();

    //  ── M 미리보기의 설정 표 — 이 실행에 실제로 쓰는 값을 «없음» 으로 적지 않는다 ──
    { const row = (r, key) => { const x = r?.decision?.settings?.find((s) => s.key === key); return x && [x.status, x.source ?? null, x.value ?? null]; }, why = (r, k) => r?.decision?.settings?.find((s) => s.key === k)?.reason ?? "", OWN = ["profile", "lifecycle", "reviewers", "role", "workingStyle"], ON = "enforced", NONE = ["absent", null, null];
      const { invalidateOrgTimezone } = await at("org/timezone.js"), { assignedSettings } = await at("v6/record/guidance-memory.js");
      const zone = async (v) => { if (!(await sql(`UPDATE org_profile SET timezone=$1 WHERE id=1`, [v])).rowCount) await sql(`INSERT INTO org_profile(id, timezone) VALUES (1, $1)`, [v]); await inT(async () => invalidateOrgTimezone()); }, was = (await sql(`SELECT timezone FROM org_profile WHERE id=1`)).rows[0]?.timezone ?? null;
      const timed = async (expr, sec = 86400, once = false) => { await sql(`UPDATE org_cron SET cron_expr=$1, interval_sec=$2, run_once=$3 WHERE id='watch'`, [expr, sec, once]); return dry(); };
      await stage("working"); await zone("America/New_York"); await put(); const at9 = await timed("0 9 * * 1-5"), words = []; for (const a of [[null], [null, 172800], [null, 7200], [null, 5400], [null, 45], ["0 9 * * 1-5", 86400, true], [null, 600, true]]) words.push(row(await timed(...a), "schedule")?.[2]);
      chk("M1 ★ 예약의 실행 시각과 켬, 그 시각을 읽는 시간대를 보인다", J(row(at9, "schedule")) === J(["resolved", "trigger", "0 9 * * 1-5"]) && J(row(at9, "triggerEnabled")) === J(["resolved", "trigger", true]) && row(at9, "timezone")?.[0] === ON && row(at9, "timezone")[2] === "America/New_York", ["schedule", "triggerEnabled", "timezone"].map((k) => row(at9, k)));
      chk("M2 주기로 도는 예약과 한 번만 도는 예약은 예약 목록과 같은 말로 적는다", J(words) === J(["하루에 한 번", "2일마다", "2시간마다", "90분마다", "45초마다", "한 번만 · 0 9 * * 1-5", "한 번만"]), words);
      await put({ active_window: { start: "2020-01-01T00:00:00Z", end: "2999-01-01T00:00:00Z" }, exceptions: ["2999-12-31"] }); const limited = await dry(); await put({}, false); const offed = await dry();
      chk("M3 ★ 기간과 제외일이 있으면 보이고, 정하지 않았으면 없다고 적는다. 꺼 둔 예약은 끔이다", row(limited, "activeWindow")?.[2]?.end === "2999-01-01T00:00:00Z" && J(row(limited, "exceptions")?.[2]) === J(["2999-12-31"]) && J([row(offed, "activeWindow"), row(offed, "exceptions")]) === J([NONE, NONE]) && row(offed, "triggerEnabled")?.[2] === false, [row(limited, "activeWindow"), row(limited, "exceptions"), row(offed, "triggerEnabled")]);
      chk("M4 ★ 담당의 이름 · 단계 · 책임자 · 역할 · 일하는 방식과 지시를 싣는다고 적는다. 단계만 값을 보이고 원문은 보이지 않는다", [...OWN, "prompt"].every((k) => row(at9, k)?.[0] === ON) && row(at9, "lifecycle")[2] === "working" && OWN.filter((k) => k !== "lifecycle").every((k) => row(at9, k)[2] === null)
        && at9.text.includes("시장을 조사한다") && !/시장을 조사한다|숫자 먼저|조사원/.test(J(at9.decision.settings)), OWN.map((k) => row(at9, k)));
      const give = () => inT(() => preview.handler({ purpose: "delegate", simulation: { prompt: "경쟁사 가격을 정리해", harness: "claude", delegate: { node: "box" } } }, member("kim"), {}));
      const livWas = (await sql(`SELECT charter_md, instructions_md FROM agent WHERE key='liv'`)).rows[0]; await sql(`UPDATE agent SET instructions_md='차례대로 한다' WHERE key='liv'`); const byLiv = await give(); await inT(() => setAgentRecordEnabled(false, "pgt")); const alone = await give(); await inT(() => setAgentRecordEnabled(true, "pgt"));
      chk("M5 ★ 기본 담당을 따른 위탁은 담당의 정보와 요청문을 적용으로 적는다. 역할은 시작 글에 실을지 그때 정하고 일하는 방식은 싣지 않는다고 적는다", byLiv.decision?.agent === "liv" && ["profile", "lifecycle", "reviewers", "prompt"].every((k) => row(byLiv, k)?.[0] === ON) && !byLiv.text.includes("팀의 기본 에이전트")
        && row(byLiv, "role")[0] === "separate" && /시작할 때.*그때 정합니다/.test(why(byLiv, "role")) && row(byLiv, "workingStyle")[0] === "absent" && /싣지 않습니다/.test(why(byLiv, "workingStyle")) && ["timezone", "schedule", "triggerEnabled"].every((k) => J(row(byLiv, k)) === J(NONE)), [...OWN, "prompt", "schedule"].map((k) => row(byLiv, k)));
      chk("M6 담당이 없는 위탁은 담당의 줄만 없고 요청문은 있다", alone.decision?.ok === true && !alone.decision.agent && OWN.every((k) => J(row(alone, k)) === J(NONE)) && row(alone, "prompt")?.[0] === ON, OWN.map((k) => row(alone, k)));
      chk("M7 없는 담당을 물으면 빈 값이다", J(await inT(() => assignedSettings("no-such"))) === "{}" && J(await inT(() => assignedSettings(null))) === "{}");

      //  담당의 글이 간 곳 — 실제 위탁의 이력과 미리보기가 같은 판정을 적는다.
      const SAID = ["role", "workingStyle"];
      const kept = async (t) => { const s = (await sql(`SELECT seg.applied_settings AS s FROM org_task t JOIN org_agent_run_segment seg ON seg.run_id = t.agent_run WHERE t.id = $1 ORDER BY seg.n LIMIT 1`, [t.id])).rows[0]?.s; return s && [s.decisions?.[55]?.[0], s.decisions?.[56]?.[0], s.roleIncluded]; };
      //  같은 예약을 미리 보고 나서 실제로 돌린다.
      const both = (r) => SAID.map((k) => row(r, k)?.[0]), was2 = (await sql(`SELECT charter_md FROM agent WHERE key='scout'`)).rows[0].charter_md;
      const pair = async (over = {}) => { await put(over); const shown = await dry(), t = await task((await cron("cron_run_now", "kim", { id: "watch" })).summary?.task_id); return { shown, plan: both(shown), said: prompts(t?.id)[0] ?? "", kept: t && await kept(t) }; };
      const full = await pair();
      chk("M8 ★ 역할과 일하는 방식을 실은 위탁은 이력과 미리보기가 둘 다 적용으로 적는다", J(full.kept) === J([ON, ON, true]) && J(full.plan) === J([ON, ON]) && full.said.includes("시장을 조사한다"), [full.kept, full.plan]);
      const blank = []; for (const v of [null, "  \n"]) { await sql(`UPDATE agent SET charter_md=$1 WHERE key='scout'`, [v]); const r = await pair(); blank.push([r.kept, r.plan, r.said.includes("(적지 않음)")]); } await sql(`UPDATE agent SET charter_md=$1 WHERE key='scout'`, [was2]);
      chk("M9 ★ 역할이 비었거나 빈칸뿐인 담당의 위탁은 역할을 적용으로 적지 않는다. 있는 일하는 방식만 적는다", blank.every((x) => J(x) === J([["absent", ON, false], ["absent", ON], true])), blank);
      const big2 = "가".repeat(33_000), tight = await pair({ prompt: big2, harness: "antigravity" });
      chk("M10 ★ 지시가 길어 담당의 글을 뺀 위탁은 시작할 때 싣는다고 적지 않고, 길이 때문이라고 알린다", tight.said === big2 && J(tight.kept) === J(["absent", "absent", false]) && tight.shown.text === big2 && J(tight.plan) === J(["absent", "absent"])
        && SAID.every((k) => /길어/.test(why(tight.shown, k))) && tight.shown.decision.limitations.some((x) => /크기 제한으로 담당의 역할/.test(x)), [tight.said.length, tight.kept, tight.plan, why(tight.shown, "role"), tight.shown.decision?.message, tight.shown.decision?.limitations]);
      const { memberStartContext } = await at("org/delivery/publish.js"); await sql(`INSERT INTO agent_default(id, agent_id, source, set_by) SELECT 1, id, 'chosen', 'pgt' FROM agent WHERE key='liv' ON CONFLICT DO NOTHING`); const opens = (await inT(() => memberStartContext("", "kim"))).full;
      chk("M12 ★ 그 판정은 실제 시작 글과 같다. 기본 담당의 역할만 있고 일하는 방식은 없다", opens.includes(livWas.charter_md) && livWas.charter_md.length > 5 && !opens.includes("차례대로 한다"), [livWas.charter_md, opens.length]);
      await clear(); const { t: free } = await ask({}); await sql(`UPDATE agent SET charter_md='' WHERE key='liv'`); const bare = await give(); await sql(`UPDATE agent SET charter_md=$1, instructions_md=$2 WHERE key='liv'`, [livWas.charter_md, livWas.instructions_md]);
      chk("M11 ★ 기본 담당을 따른 위탁의 이력도 역할만 별도 판정이다. 역할이 비어 있으면 미리보기에도 없다고 적는다", J(await kept(free)) === J(["separate", "absent", false]) && J(both(bare)) === J(["absent", "absent"]), [await kept(free), both(bare)]);
      await clear();
      await zone(was); } } }
  await close();
});
fs.rmSync(TMP, { recursive: true, force: true });
