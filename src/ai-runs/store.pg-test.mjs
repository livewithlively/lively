// 앱 AI 실행 행(org_app_ai_run) · 프록시 계측(org_app_llm_call) PG 통합 테스트 — **실제 Postgres 필요**(기본 npm test 체인 밖 · CI 는 test.yml 의 pg 잡이 자동 수집) (#4488 앱 v2-9).
//    npm run build && ITEMS_DATABASE_URL=… node src/ai-runs/store.pg-test.mjs
//
// 왜 이 계층인가: 이 설계의 약속 — 한 번만 끝남 · 프록시 토큰은 열린 실행에만 · 사람당 동시 셈은 열린 실행만 · 하루 토큰은 오늘 · 그 앱 · 네 종류 합 ·
//  재시도는 열린 실행만 — 이 전부 **SQL 한 문장의 조건**이다. 가짜 저장소(service.test)는 그 조건을 흉내 낼 뿐이라 조건을 지워도 초록이다.
//  T1~T11 · #5081 T12~T16(설정 칸 잠금 · 감사는 같은 트랜잭션 · 공용 시트로 돈 실행은 시트 계정의 «내 실행» 이 아님 · 지정 도구 · 비활성 회수 · 실행 계정 설정 도구 · 처리기 단위 원자성).
//  T19 생각 깊이(effort — 준 실행만 칸에 적음 · COLS 밖 · 목록 · 롤 창에서 공용 시트 표시를 지키며 칸 하나씩 빼고 다시 읽기).
//  T20 에이전트에게 맡긴 일의 손잡이(agent_run — 대화 실행 번호를 한 번만 잇기 · 갈아 끼우기 · 거꾸로 찾기 · 정비 · 롤 창).
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { itemsPool } = await import(`${DIST}/db/client.js`);
const st = await import(`${DIST}/ai-runs/store.js`);
const jobs = await import(`${DIST}/agent-jobs/store.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const APP = "__airun_pg__";
const REQ = "__airun_req__";
const cleanup = async () => {
  await itemsPool.query(`DELETE FROM org_app_llm_call WHERE app_id LIKE $1`, [`${APP}%`]);
  await itemsPool.query(`DELETE FROM org_app_ai_run WHERE app_id LIKE $1`, [`${APP}%`]);
  await itemsPool.query(`DELETE FROM org_agent_job WHERE requester LIKE $1`, [`${REQ}%`]);
  await itemsPool.query(`DELETE FROM org_content_audit WHERE entity='org_runtime_config' AND (actor LIKE $1 OR before->>'member' LIKE $1 OR after->>'member' LIKE $1)`, [`${REQ}%`]);
  await itemsPool.query(`DELETE FROM org_member WHERE id LIKE $1`, [`${REQ}%`]);
};
//  이 시험이 남긴 설정 칸 감사 — 사람이 바꾼 것(actor)과 비활성 회수처럼 행위자가 없는 것(지정 줄의 member)을 함께 센다.
const audits = async (op) => Number((await itemsPool.query(
  `SELECT count(*)::int AS n FROM org_content_audit WHERE entity='org_runtime_config' AND op=$1
      AND (actor LIKE $2 OR before->>'member' LIKE $2 OR after->>'member' LIKE $2)`, [op, `${REQ}%`])).rows[0].n);
const J17 = JSON.stringify;
const row = async (id) => (await itemsPool.query(`SELECT * FROM org_app_ai_run WHERE id=$1`, [id])).rows[0];
const base = (extra = {}) => ({
  appId: APP, requester: `${REQ}a`, requesterKind: "member", source: "app-ui", jobName: null, kind: "single", accountKind: "api_key", accountMember: null,
  executor: "proxy", model: "m", label: "L", prompt: "지시 원문\n둘째 줄", systemPrompt: null, schema: null, status: "running", ...extra,
});
let savedPolicy, savedAccount;

try {
  await cleanup();

  // ── T1 접수 — 프록시는 running(started_at 있음) · 작업은 queued(started_at 없음) · 원문 그대로 ──
  const p1 = await st.insertAiRun(base());
  const j1 = await st.insertAiRun(base({ executor: "job", status: "queued", kind: "agent", schema: { type: "object" } }));
  chk("T1 프록시 running + started_at · 작업 queued · 지시 원문 그대로",
    p1.status === "running" && p1.started_at && j1.status === "queued" && j1.started_at === null && j1.prompt === "지시 원문\n둘째 줄" && j1.schema.type === "object",
    JSON.stringify([p1.status, !!p1.started_at, j1.status, j1.started_at]));

  // ── T1b 다음 계정의 작업으로 옮겨 간 실행은 옛 작업의 결과로 끝나지 않는다(#6745) ──
  {
    const m = await st.insertAiRun(base({ appId: `${APP}moved`, executor: "job", status: "queued", kind: "agent" })); await st.setAiRunJob(m.id, 990001);
    const late = await st.finishAiRun(m.id, { status: "failed", result: null, error: "옛 작업", job: 990000 }), mine = await st.finishAiRun(m.id, { status: "done", result: { text: "답" }, error: null, job: 990001 });
    chk("T1b ★ 가리키는 작업이 다르면 끝내지 않는다", late === null && mine?.status === "done", JSON.stringify([late?.status, mine?.status]));
  }

  // ── T2 한 번만 끝난다 — 두 번째 finish 는 null · 행은 첫 값 그대로 ──
  const f1 = await st.finishAiRun(p1.id, { status: "done", result: { text: "답" }, error: null, inputTokens: 3, outputTokens: 4, retries: 1 });
  const f2 = await st.finishAiRun(p1.id, { status: "failed", result: null, error: "늦은 실패" });
  const r2 = await row(p1.id);
  chk("T2 끝내기는 한 번 — 두 번째는 null · 결과 그대로 · retries 적힘", f1 && f1.status === "done" && f2 === null && r2.status === "done" && r2.result.text === "답" && r2.input_tokens === 3 && r2.retries === 1 && r2.ended_at, JSON.stringify(r2));

  // ── T3 프록시 토큰 → 열린 실행만 ──
  const j2 = await st.insertAiRun(base({ executor: "job", status: "queued", accountKind: "api_key" }));
  await st.setAiRunProxyToken(j2.id, "h2");
  const byTok = await st.getAiRunByToken("h2");
  await st.finishAiRun(j2.id, { status: "failed", result: null, error: "x" });
  const gone = await st.getAiRunByToken("h2");
  chk("T3 토큰 조회는 열린 실행만 — 끝나면 없는 토큰", byTok?.id === j2.id && gone === null, JSON.stringify([byTok?.id, gone]));

  // ── T4 markRunning 은 queued 에서만 · T5 재시도는 열린 실행만 ──
  await st.markAiRunRunning(j1.id);
  const r4 = await row(j1.id);
  await st.markAiRunRunning(p1.id);   // 끝난 행 — 바뀌지 않아야 한다
  const r4b = await row(p1.id);
  chk("T4 running 표시는 queued 에서만 · 끝난 행은 그대로", r4.status === "running" && r4.started_at && r4b.status === "done", JSON.stringify([r4.status, r4b.status]));
  await st.setAiRunJob(j1.id, 777);
  const re1 = await st.retryAiRun(j1.id, 778);
  const re2 = await st.retryAiRun(p1.id, 779);
  const r5 = await row(j1.id);
  chk("T5 재시도 — 열린 실행은 작업 갈아 끼우고 retries+1 · 끝난 실행은 false", re1 === true && re2 === false && Number(r5.job_id) === 778 && r5.retries === 1, JSON.stringify([re1, re2, r5.job_id, r5.retries]));

  // ── T6 사람당 열린 실행 셈 — 끝난 것 · 남의 것은 안 센다 ──
  await st.insertAiRun(base({ requester: `${REQ}b` }));
  const n6 = await st.openRunCountOf(`${REQ}a`);
  chk("T6 열린 실행 셈 — 그 사람 것만 · 끝난 것 제외", n6 === 1, String(n6));

  // ── T7 하루 토큰 — 네 종류 합 · 오늘 · 그 앱만 ──
  const call = (extra = {}) => st.insertLlmCall({ appId: APP, runId: null, caller: "run", member: null, model: "m", path: "/v1/messages", stream: false, status: 200,
    inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, durationMs: 5, error: null, ...extra });
  await call(); await call({ appId: `${APP}other` });
  await call(); await itemsPool.query(`UPDATE org_app_llm_call SET created_at = now() - interval '2 days' WHERE app_id=$1 AND id = (SELECT max(id) FROM org_app_llm_call WHERE app_id=$1)`, [APP]);
  const used = await st.tokensUsedTodayByApp(APP);
  chk("T7 하루 토큰 — 입력+출력+캐시 읽기·쓰기 · 오늘 · 그 앱만", used === 10, String(used));

  // ── T7b 앱 서버의 본인 구독이 쓴 토큰(#1639) — 앱 서버 · 구독 · 본인 · 공용 시트 아님 · 오늘 · 그 앱만 · 도는 중인 실행(값 없음)은 0 으로 ──
  const ownRun = async (over = {}, toks = [10, 20]) => {
    const r = await st.insertAiRun(base({ requester: `${REQ}own`, requesterKind: "app_server", accountKind: "subscription", accountMember: `${REQ}own`, executor: "job", status: "queued", ...over }));
    if (toks) await st.finishAiRun(r.id, { status: "done", result: { text: "답" }, error: null, inputTokens: toks[0], outputTokens: toks[1] });
    return r;
  };
  await ownRun();                                                                                   // 30 — 센다
  await ownRun({}, null);                                                                           // 도는 중 — 값 없음
  await ownRun({}, [5, null]);                                                                      //  5 — 한쪽만 있어도 센다
  await ownRun({ requesterKind: "member" });                                                        // 사람이 앱 화면에서 — 안 센다
  await ownRun({ requester: `${REQ}other` });                                                       // 남의 구독(앱 서버) — 안 센다
  await ownRun({ accountKind: "api_key", accountMember: null, requester: `${REQ}own` });            // API 키 — 안 센다(프록시 계측이 센다)
  await ownRun({ sharedSeat: true });                                                               // 공용 시트로 돈 실행 — 안 센다
  await ownRun({ appId: `${APP}other` });                                                           // 다른 앱 — 안 센다
  const oldOwn = await ownRun();                                                                    // 어제 — 안 센다
  await itemsPool.query(`UPDATE org_app_ai_run SET created_at = now() - interval '2 days' WHERE id=$1`, [oldOwn.id]);
  const ownUsed = await st.appServerOwnTokensToday(APP);
  chk("T7b 앱 서버의 본인 구독 토큰 — 입력+출력 · 앱 서버 · 구독 · 본인 · 공용 시트 아님 · 오늘 · 그 앱만", ownUsed === 35, String(ownUsed));
  chk("T7c 프록시 하루 토큰은 그대로 — 실행 행을 더하지 않는다", (await st.tokensUsedTodayByApp(APP)) === 10, String(await st.tokensUsedTodayByApp(APP)));
  await itemsPool.query(`DELETE FROM org_app_ai_run WHERE app_id LIKE $1 AND requester LIKE $2`, [`${APP}%`, `${REQ}o%`]);

  // ── T8 목록 — 앱 · 사람 · 상태 필터 · 요지 200자 · has_result ──
  const list = await st.listAiRuns({ appId: APP, requester: `${REQ}a`, status: null, limit: 10 });
  const done = await st.listAiRuns({ appId: APP, requester: null, status: "done", limit: 10 });
  //  T8b 사람 필터 = 보낸 사람 **또는** 그 구독의 주인(초대받은 사람이 보내 내 구독으로 도는 실행 — #4488 리뷰 반영). API 키 실행은 보낸 사람만.
  const inv = await st.insertAiRun(base({ requester: `${REQ}guest`, accountKind: "subscription", accountMember: `${REQ}owner`, executor: "job", status: "queued" }));
  const keyRun = await st.insertAiRun(base({ requester: `${REQ}guest2`, accountKind: "api_key", accountMember: null }));
  const byOwner = await st.listAiRuns({ appId: APP, requester: `${REQ}owner`, status: null, limit: 10 });
  const byGuest = await st.listAiRuns({ appId: APP, requester: `${REQ}guest`, status: null, limit: 10 });
  const byNobody = await st.listAiRuns({ appId: APP, requester: `${REQ}nobody`, status: null, limit: 10 });
  chk("T8b 목록 사람 필터 — 구독 주인도 · 보낸 사람도 · 제3자는 0 · API 키 실행은 주인 없음",
    byOwner.map((r) => r.id).join() === String(inv.id) && byGuest.map((r) => r.id).join() === String(inv.id) && byNobody.length === 0 && !byOwner.some((r) => r.id === keyRun.id),
    JSON.stringify([byOwner.map((r) => r.id), byGuest.map((r) => r.id), byNobody.length]));
  await st.finishAiRun(inv.id, { status: "canceled", result: null, error: "t8b" });   // 뒤 T9(열린 작업 실행만)에 끼지 않게 닫는다
  await st.finishAiRun(keyRun.id, { status: "done", result: { text: "t8b" }, error: null });
  chk("T8 목록 — 필터 · 요지(줄바꿈 공백) · has_result",
    list.length === 3 && list[0].id > list[1].id && list.every((r) => r.prompt_preview === "지시 원문 둘째 줄") && done.length === 1 && done[0].has_result === true && list.every((r) => r.prompt === undefined),
    JSON.stringify(list.map((r) => [r.id, r.status, r.prompt_preview, r.has_result])));

  // ── T9 정비 조회 — 열린 작업 실행만 · 오래 열린 프록시만 ──
  //  이 앱(APP) 행만 견준다 — 같은 DB 에 다른 열린 실행(끝단 시험 · 운영)이 있어도 판정이 흔들리지 않게.
  const open = (await st.openJobRuns()).filter((r) => r.app_id === APP);
  const stale0 = (await st.staleProxyRuns(3600)).filter((r) => r.app_id === APP);
  await itemsPool.query(`UPDATE org_app_ai_run SET started_at = now() - interval '2 hours' WHERE requester=$1 AND status='running' AND executor='proxy'`, [`${REQ}b`]);
  const stale1 = (await st.staleProxyRuns(3600)).filter((r) => r.app_id === APP);
  chk("T9 열린 작업 실행만 · 오래 열린 프록시만", open.length === 1 && open[0].id === j1.id && stale0.length === 0 && stale1.length === 1 && stale1[0].requester === `${REQ}b`,
    JSON.stringify([open.map((r) => r.id), stale0.length, stale1.length]));

  // ── T10 작업 행 → 실행 행(최신) · 이 앱이 만든 대화(작업 join · done · 대화 id 있음) ──
  const jr = await jobs.insertAgentJob({ requester: `${REQ}a`, accountKind: "api_key", accountMember: null, appId: APP, projectId: null, cwd: `/work/apps/${APP}`, harness: "claude",
    model: null, label: null, prompt: "p", resumeConversation: null, resumeJobId: null, timeoutSec: 60, bare: true }, { max_queued: 500, max_running: 20 });
  const jid = jr.row.id;
  chk("T10a 작업 행에 bare 가 적힌다", jr.row.bare === true, JSON.stringify(jr.row.bare));
  const c1 = await st.insertAiRun(base({ executor: "job", status: "queued" }));
  await st.setAiRunJob(c1.id, jid);
  const byJob = await st.getAiRunByJob(jid);
  const conv0 = await st.appConversations(APP, `${REQ}a`);
  await itemsPool.query(`UPDATE org_agent_job SET conversation_id='conv-x' WHERE id=$1`, [jid]);
  await st.finishAiRun(c1.id, { status: "done", result: { text: "t" }, error: null });
  const conv1 = await st.appConversations(APP, `${REQ}a`);
  const convOther = await st.appConversations(APP, `${REQ}b`);
  chk("T10 작업 → 실행 · 만든 대화는 끝난(done) 실행 + 대화 id 있는 작업만 · 그 사람 것만",
    byJob?.id === c1.id && conv0.length === 0 && conv1.length === 1 && conv1[0].conversation_id === "conv-x" && conv1[0].job_id === jid && convOther.length === 0,
    JSON.stringify([byJob?.id, conv0.length, conv1, convOther.length]));

  // ── T11 설정 칸 왕복 — 정책 · 실행 계정 ──
  savedPolicy = (await itemsPool.query(`SELECT app_ai_policy FROM org_runtime_config WHERE id=1`)).rows[0]?.app_ai_policy;
  savedAccount = (await itemsPool.query(`SELECT app_ai_account FROM org_runtime_config WHERE id=1`)).rows[0]?.app_ai_account;
  await st.writeAiRunPolicyRow({ max_inflight: 7 });
  await st.writeAiAccountRow({ default: { kind: "subscription", member: "alice" }, apps: { crm: { jobs: { s: { kind: "api_key" } } } } });
  const pol = await st.aiRunPolicyRow();
  const acc = await st.aiAccountRow();
  chk("T11 설정 칸 왕복", pol.max_inflight === 7 && acc.default.member === "alice" && acc.apps.crm.jobs.s.kind === "api_key", JSON.stringify([pol, acc]));

  // ── T12 설정 칸 고쳐 쓰기(#5081 updateAiAccountRow) — 행 잠금으로 동시 고치기가 서로를 지우지 않는다 · 던지면 아무것도 안 쓴다 ──
  //  관리자 승인과 본인 동의는 다른 사람이 거의 같이 적는다 — 읽고 → 쓰기 사이가 열려 있으면 한쪽이 사라진다(종전 writeAiAccountRow 는 그랬다).
  await st.writeAiAccountRow({});
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  await Promise.all(["admin", "member"].map((part, i) => st.updateAiAccountRow(async (cur) => {
    await sleepMs(i === 0 ? 150 : 0);   // 첫째가 읽고 오래 쥔다 — 잠금이 없으면 둘째가 같은 옛 값을 읽어 덮어쓴다
    const s = { ...(cur ?? {}) };
    s.service_seats = { ...(s.service_seats ?? {}), seat: { ...(s.service_seats?.seat ?? {}), [part]: part === "admin" ? { by: "root", at: "t" } : { at: "t" } } };
    return { next: s, out: null };
  })));
  const both = (await st.aiAccountRow()).service_seats?.seat ?? {};
  chk("T12 동시 고치기 — 관리자 승인과 본인 동의가 둘 다 남는다", !!both.admin && !!both.member, JSON.stringify(both));
  let threw = null;
  try { await st.updateAiAccountRow(() => { throw Object.assign(new Error("거절"), { status: 409 }); }); } catch (e) { threw = e; }
  const after = (await st.aiAccountRow()).service_seats?.seat ?? {};
  chk("T12b fn 이 던지면 쓰지 않는다(그 오류가 그대로 나온다)", threw?.status === 409 && !!after.admin && !!after.member, JSON.stringify({ status: threw?.status, after }));
  //  T12c next 가 null 이면 쓰지 않는다 — fn 이 돌려준 out 만 나온다(바뀐 것 없음).
  const bumpTo = { service_seats: { seat: { admin: { by: "root", at: "t" } } } };
  const nullOut = await st.updateAiAccountRow(() => ({ next: null, out: "그대로" }));
  const still = (await st.aiAccountRow()).service_seats?.seat ?? {};
  chk("T12c next null → 쓰지 않는다", nullOut === "그대로" && !!still.admin && !!still.member, JSON.stringify({ nullOut, still }));
  //  T12d 감사는 같은 트랜잭션 — fn 안에서 audit(…, c) 뒤 던지면 감사도 없다 · 끝까지 가면 감사와 쓰기가 함께 남는다.
  const { audit } = await import(`${DIST}/org/store/audit.js`);
  const OP = "__pg5081_probe__";
  try {
    await st.updateAiAccountRow(async (cur, c) => { await audit("org_runtime_config", "1", OP, cur, bumpTo, `${REQ}adm`, "pg-test", c); throw Object.assign(new Error("거절"), { status: 409 }); });
  } catch { /* 위에서 409 */ }
  const afterThrow = await audits(OP);
  await st.updateAiAccountRow(async (cur, c) => { await audit("org_runtime_config", "1", OP, cur, bumpTo, `${REQ}adm`, "pg-test", c); return { next: bumpTo, out: null }; });
  const afterOk = await audits(OP);
  const wrote = (await st.aiAccountRow()).service_seats?.seat ?? {};
  chk("T12d 감사는 쓰기와 한 트랜잭션 — 던지면 감사 0 · 끝까지 가면 감사 1 + 쓰기", afterThrow === 0 && afterOk === 1 && !!wrote.admin && !wrote.member,
    JSON.stringify({ afterThrow, afterOk, wrote }));
  //  T12e next 가 null 도 객체도 아니면(undefined) 던지고 쓰지 않는다 — 빈 설정으로 덮어 두 동의 · 기본 실행 계정이 한꺼번에 사라지지 않게.
  let undefErr = null;
  try { await st.updateAiAccountRow(() => ({ next: undefined, out: null })); } catch (e) { undefErr = e; }
  const kept = (await st.aiAccountRow()).service_seats?.seat ?? {};
  chk("T12e next undefined → 던짐 · 설정 그대로", /next/.test(String(undefErr?.message ?? "")) && !!kept.admin, JSON.stringify({ err: undefErr?.message, kept }));

  // ── T13 실행 목록(#5081) — 공용 시트로 돈 실행은 시트 계정(구독 주인)의 «내 실행» 이 아니다 · 보낸 사람에겐 표시와 함께 · 관리자 목록엔 표시 ──
  //  표시는 실행 행의 칸이다(store.RUN_SHARED_SEAT_COL) — 작업 행이 지워져도(보존 정리) · 작업 행이 없어도(접수 실패) 남는다(격리 리뷰).
  await cleanup();   // 앞 시험(T1~T10)이 같은 보낸 사람으로 넣은 실행이 목록에 섞이지 않게
  const SEAT = `${REQ}seat`;
  const JOBP = { max_queued: 500, max_running: 20 };
  const newJob = async (requester, sharedSeat) => (await jobs.insertAgentJob({
    requester, accountKind: "subscription", accountMember: SEAT, appId: "crm", projectId: null, cwd: "/work/apps/crm", harness: "claude", model: null, label: null,
    prompt: "pg", resumeConversation: null, resumeJobId: null, timeoutSec: 600, bare: true, homeless: false, sharedSeat,
  }, JOBP)).row;
  const seatRun = (requester, prompt, sharedSeat) => st.insertAiRun(base({ executor: "job", status: "queued", accountKind: "subscription", accountMember: SEAT, requester, prompt, sharedSeat }));
  const sharedJob = await newJob(`${REQ}a`, true);
  const plainJob = await newJob(`${REQ}b`, false);
  const sharedRun = await seatRun(`${REQ}a`, "앨리스 질문", true);
  const plainRun = await seatRun(`${REQ}b`, "밥 일", false);
  const orphanRun = await seatRun(`${REQ}a`, "앨리스 질문(작업 없음)", true);   // 접수 중 대기열이 차 실패한 꼴 — 작업 행이 없다
  await st.setAiRunJob(sharedRun.id, sharedJob.id);
  await st.setAiRunJob(plainRun.id, plainJob.id);
  const ids = (rows) => rows.map((r) => r.id).sort((x, y) => x - y);
  const sorted = (...xs) => JSON.stringify(xs.sort((x, y) => x - y));
  const seatList = await st.listAiRuns({ appId: APP, requester: SEAT, status: null, limit: 50 });
  const aList = await st.listAiRuns({ appId: APP, requester: `${REQ}a`, status: null, limit: 50 });
  const allList = await st.listAiRuns({ appId: APP, requester: null, status: null, limit: 50 });
  const flag = (rows, id) => rows.find((r) => r.id === id)?.shared_seat;
  chk("T13 시트 계정의 목록 — 공용 시트가 아닌 내 구독 실행만(작업 없는 공용 시트 실행도 뺌) · 보낸 사람은 제 것을 표시와 함께 · 관리자 목록은 표시대로",
    JSON.stringify(ids(seatList)) === JSON.stringify([plainRun.id]) && JSON.stringify(ids(aList)) === sorted(sharedRun.id, orphanRun.id) && flag(aList, sharedRun.id) === true
      && flag(aList, orphanRun.id) === true && flag(allList, sharedRun.id) === true && flag(allList, plainRun.id) === false,
    JSON.stringify({ seat: ids(seatList), a: ids(aList), all: allList.map((r) => [r.id, r.shared_seat]) }));
  //  보존 정리가 작업 행을 지워도 — 실행 행의 표시는 남는다.
  await itemsPool.query(`DELETE FROM org_agent_job WHERE id=$1`, [sharedJob.id]);
  const seatAfterPrune = await st.listAiRuns({ appId: APP, requester: SEAT, status: null, limit: 50 });
  const marks = [await st.aiRunSharedSeat(sharedRun.id), await st.aiRunSharedSeat(orphanRun.id), await st.aiRunSharedSeat(plainRun.id), await st.aiRunSharedSeat(2 ** 40)];
  const rowKeys = Object.keys(await st.getAiRun(sharedRun.id));
  chk("T13a 작업 행이 지워져도 시트 계정 목록에 안 뜸 · 표시 읽기 true · true · false · 없는 id false · 행 읽기(COLS)엔 그 칸이 없다",
    JSON.stringify(ids(seatAfterPrune)) === JSON.stringify([plainRun.id]) && JSON.stringify(marks) === JSON.stringify([true, true, false, false]) && !rowKeys.includes("shared_seat"),
    JSON.stringify({ seat: ids(seatAfterPrune), marks, rowKeys }));
  //  T13b 칸이 아직 없을 때(롤 창) — 목록 · 표시 읽기 · 보통 접수는 돈다(표시 false), 공용 시트 실행 접수만 «없는 칸» 으로 실패한다. 끝나면 칸을 되돌린다(같은 DDL).
  await itemsPool.query(`ALTER TABLE org_app_ai_run DROP COLUMN IF EXISTS shared_seat`);
  let rollList = null, rollErr = null, rollMark = null, plainInsert = null, sharedInsert = null;
  try {
    try { rollList = await st.listAiRuns({ appId: APP, requester: SEAT, status: null, limit: 50 }); } catch (e) { rollErr = e; }
    rollMark = await st.aiRunSharedSeat(sharedRun.id);
    plainInsert = await seatRun(`${REQ}b`, "칸 없을 때 보통 실행", false);
    try { await seatRun(`${REQ}a`, "칸 없을 때 공용 시트 실행", true); } catch (e) { sharedInsert = e; }
  } finally { await itemsPool.query(`ALTER TABLE org_app_ai_run ADD COLUMN IF NOT EXISTS shared_seat BOOLEAN NOT NULL DEFAULT false`); }
  chk("T13b shared_seat 칸이 없을 때 — 목록은 돈다(표시 false · 종전 «내 구독» 가지) · 표시 읽기 false · 보통 접수 됨 · 공용 시트 접수만 42703",
    rollErr === null && (rollList ?? []).length >= 3 && (rollList ?? []).every((r) => r.shared_seat === false) && rollMark === false && plainInsert?.id > 0 && sharedInsert?.code === "42703",
    JSON.stringify({ err: rollErr?.message, rows: (rollList ?? []).map((r) => [r.id, r.shared_seat]), rollMark, plain: plainInsert?.id, code: sharedInsert?.code }));

  // ── T20 에이전트에게 맡긴 일의 손잡이(#6667) — 대화 실행 번호를 한 번만 잇고, «다시» 는 앞 번호를 아는 쪽만 갈아 끼운다 · 끝난 손잡이는 그대로 ──
  const handle = () => st.insertAiRun(base({ executor: "agent", status: "queued", kind: "agent", prompt: "에이전트에게 맡긴 일" })), R19 = 6_667_000_000 + (Date.now() % 1_000_000) * 10;
  const runA = await handle(), first = await Promise.all([1, 2, 3, 4, 5, 6].map((k) => st.setAiRunAgentRun(runA.id, R19 + k, null))), won = R19 + 1 + first.indexOf(true), got = await st.aiRunAgentRun(runA.id);
  const swap = await st.setAiRunAgentRun(runA.id, R19 + 7, won), lateSwap = await st.setAiRunAgentRun(runA.id, R19 + 8, won), reopened = await st.setAiRunAgentRun(runA.id, R19 + 8, null), now19 = await st.getAiRun(runA.id);
  chk("T20 여섯이 함께 이어도 하나만 이어진다 · 앞 번호를 아는 쪽만 갈아 끼운다(늦은 쪽 · 처음인 척하는 쪽은 안 된다) · 다시 한 횟수가 남는다",
    runA.executor === "agent" && first.filter(Boolean).length === 1 && got === won && swap === true && lateSwap === false && reopened === false && (await st.aiRunAgentRun(runA.id)) === R19 + 7 && now19.retries === 1, JSON.stringify({ first, won, got, swap, lateSwap, reopened, now19 }));
  const back = await st.aiRunOfAgentRun(R19 + 7), runB = await handle(); let twin = null; try { await st.setAiRunAgentRun(runB.id, R19 + 7, null); } catch (e) { twin = e.code; }
  chk("T20b 실행 번호로 손잡이를 찾는다 · 갈아 끼운 앞 번호 · 없는 번호 · 이상한 번호는 null · 두 손잡이가 한 실행을 가리키지 못한다 · 행 읽기(COLS)엔 그 칸이 없다",
    back?.id === runA.id && (await st.aiRunOfAgentRun(won)) === null && (await st.aiRunOfAgentRun(R19 + 9)) === null && (await st.aiRunOfAgentRun(0)) === null && (await st.aiRunOfAgentRun(NaN)) === null && twin === "23505" && !Object.keys(now19).includes("agent_run"), JSON.stringify({ back: back?.id, twin }));
  const openIds = async () => (await st.openJobRuns()).filter((r) => r.app_id === APP).map((r) => r.id), open19 = await openIds();
  await st.finishAiRun(runB.id, { status: "canceled", result: null, error: "취소" });
  chk("T20c 정비가 도는 손잡이를 본다 · 끝난 손잡이는 보지 않고 새 번호도 잇지 않는다", open19.includes(runA.id) && open19.includes(runB.id) && !(await openIds()).includes(runB.id) && (await st.setAiRunAgentRun(runB.id, R19 + 5, null)) === false && (await st.aiRunAgentRun(runB.id)) === null, JSON.stringify(open19));
  await itemsPool.query(`ALTER TABLE org_app_ai_run RENAME COLUMN agent_run TO agent_run_gone`);
  let roll19; try { roll19 = [await st.aiRunAgentRun(runA.id), await st.aiRunOfAgentRun(R19 + 7), (await st.getAiRun(runA.id))?.id, (await st.listAiRuns({ appId: APP, requester: `${REQ}b`, status: null, limit: 5 })).length > 0, await st.setAiRunAgentRun(runA.id, R19 + 6, R19 + 7).catch((e) => e.code)]; } finally { await itemsPool.query(`ALTER TABLE org_app_ai_run RENAME COLUMN agent_run_gone TO agent_run`); }
  chk("T20d 칸이 아직 없는 롤 창 — 읽기는 null 로 돌고(보기 · 목록은 그대로) 잇기만 42703(접수가 503 «배포 중» 으로 바꾼다)", JSON.stringify(roll19) === JSON.stringify([null, null, runA.id, true, "42703"]), JSON.stringify(roll19));

  //  부른 앱의 하루 상한 — 프록시를 지난 호출(키)과 손잡이에 남은 토큰(구독)을 실행마다 큰 쪽 하나로 센다. 다른 앱 · 어제 · 보통 실행은 섞이지 않는다.
  const spent = async (o = {}) => { const h = await st.insertAiRun(base({ appId: o.app ?? `${APP}-tok`, executor: "agent", status: "queued", kind: "agent" })), ref = R19 + 100 + h.id; await st.setAiRunAgentRun(h.id, ref, null);
    if (o.calls) for (const n of o.calls) await st.insertLlmCall({ appId: "agent-record", runId: null, caller: "run_token", member: null, model: "m", path: "/v1/messages", stream: false, status: 200, inputTokens: n, outputTokens: 1, cacheReadTokens: 10, cacheWriteTokens: 0, durationMs: 1, error: null, agentRun: ref });
    if (o.left) await st.finishAiRun(h.id, { status: "done", result: {}, error: null, inputTokens: o.left, outputTokens: 5 }); if (o.old) await itemsPool.query(`UPDATE org_app_ai_run SET created_at = now() - interval '2 days' WHERE id = $1`, [h.id]); return h.id; };
  const none20 = await st.agentTokensToday(`${APP}-tok`); await spent({ calls: [100, 200], left: 50 }); await spent({ left: 1000 }); await spent({ calls: [7], app: `${APP}-other` }); await spent({ left: 9999, old: true }); await st.insertAiRun(base({ appId: `${APP}-tok`, executor: "job", status: "queued" }));
  chk("T20e 앱이 부른 에이전트가 오늘 쓴 토큰 — 실행마다 큰 쪽 하나 · 다른 앱과 어제 것은 빠진다", none20 === 0 && (await st.agentTokensToday(`${APP}-tok`)) === (100 + 1 + 10 + 200 + 1 + 10) + 1005 && (await st.agentTokensToday(`${APP}-other`)) === 18, JSON.stringify([none20, await st.agentTokensToday(`${APP}-tok`), await st.agentTokensToday(`${APP}-other`)]));
  await itemsPool.query(`DELETE FROM org_app_ai_run WHERE app_id LIKE $1`, [`${APP}-%`]);

  // ── T17 이어받기 줄(#5101) — 이어받은 실행만 넷을 적는다 · 따로 읽는다(COLS 밖) · 한 질문(root)의 이어받기를 갈래까지 센다 ──
  const q0 = await st.insertAiRun(base({ prompt: "처음 질문" }));
  const q1 = await st.insertAiRun(base({ prompt: "근거가 틀렸다", resume: { of: q0.id, root: q0.id, depth: 1, reason: "인용 불일치" } }));
  const q2 = await st.insertAiRun(base({ prompt: "또", resume: { of: q1.id, root: q0.id, depth: 2, reason: null } }));
  const q3 = await st.insertAiRun(base({ prompt: "갈래", resume: { of: q0.id, root: q0.id, depth: 1, reason: null } }));
  const other = await st.insertAiRun(base({ prompt: "다른 질문" }));
  const l1 = await st.aiRunResumeLink(q1.id), l2 = await st.aiRunResumeLink(q2.id);
  const r0 = await row(q0.id);
  chk("T17 이어받기 줄 — 넣은 그대로(of · root · depth · reason) · 새 질문은 null · depth 0 · 없는 id null · 행 읽기(COLS)엔 그 칸이 없다",
    JSON.stringify(l1) === JSON.stringify({ of: q0.id, root: q0.id, depth: 1, reason: "인용 불일치" }) && JSON.stringify(l2) === JSON.stringify({ of: q1.id, root: q0.id, depth: 2, reason: null })
      && (await st.aiRunResumeLink(q0.id)) === null && r0.resume_depth === 0 && r0.resume_of === null && (await st.aiRunResumeLink(2 ** 40)) === null
      && !Object.keys(await st.getAiRun(q1.id)).includes("resume_of") && !Object.keys(q1).includes("resume_root"),
    JSON.stringify({ l1, l2, depth0: r0.resume_depth }));
  chk("T17b 한 질문의 이어받기 수 — 갈래까지 셋 · 다른 질문 0 · 이어받은 실행을 root 로 물으면 0",
    (await st.resumeCountOfRoot(q0.id)) === 3 && (await st.resumeCountOfRoot(other.id)) === 0 && (await st.resumeCountOfRoot(q1.id)) === 0 && q3.id > 0);
  //  T17c 칸이 아직 없을 때(롤 창) — 줄 읽기 null · 세기 0(던지지 않음) · 보통 접수 · 행 읽기 · 끝내기는 돈다 · 이어받은 실행 접수만 42703. 끝나면 칸 · 색인을 되돌린다(같은 DDL).
  await itemsPool.query(`ALTER TABLE org_app_ai_run DROP COLUMN IF EXISTS resume_of, DROP COLUMN IF EXISTS resume_root, DROP COLUMN IF EXISTS resume_depth, DROP COLUMN IF EXISTS resume_reason`);
  let rl = null, rc = null, plainR = null, resumedR = null, finR = null;
  try {
    rl = await st.aiRunResumeLink(q1.id); rc = await st.resumeCountOfRoot(q0.id);
    plainR = await st.insertAiRun(base({ prompt: "칸 없을 때 새 질문" }));
    finR = await st.finishAiRun(plainR.id, { status: "done", result: { text: "답" }, error: null });
    try { await st.insertAiRun(base({ prompt: "칸 없을 때 이어받기", resume: { of: q0.id, root: q0.id, depth: 1, reason: null } })); } catch (e) { resumedR = e; }
  } finally {
    await itemsPool.query(`ALTER TABLE org_app_ai_run ADD COLUMN IF NOT EXISTS resume_of BIGINT`);
    await itemsPool.query(`ALTER TABLE org_app_ai_run ADD COLUMN IF NOT EXISTS resume_root BIGINT`);
    await itemsPool.query(`ALTER TABLE org_app_ai_run ADD COLUMN IF NOT EXISTS resume_depth INT NOT NULL DEFAULT 0`);
    await itemsPool.query(`ALTER TABLE org_app_ai_run ADD COLUMN IF NOT EXISTS resume_reason TEXT`);
    await itemsPool.query(`CREATE INDEX IF NOT EXISTS org_app_ai_run_resume_root_idx ON org_app_ai_run(resume_root) WHERE resume_root IS NOT NULL`);
  }
  chk("T17c 이어받기 칸이 없을 때 — 줄 null · 세기 0 · 새 질문 접수 · 끝내기 됨 · 이어받기 접수만 42703",
    rl === null && rc === 0 && plainR?.id > 0 && finR?.status === "done" && resumedR?.code === "42703",
    JSON.stringify({ rl, rc, plain: plainR?.id, fin: finR?.status, code: resumedR?.code }));

  // ── T18 넣는 순간의 셈(#5101 · 격리 리뷰) — 같은 질문을 동시에 여덟 번 이어도 상한(3)만큼만 들어간다 · 띄우지 못한 작업(작업 행 없이 실패)은 세지 않는다 ──
  const qc = await st.insertAiRun(base({ prompt: "동시 질문" }));
  const link = (reason) => ({ of: qc.id, root: qc.id, depth: 1, reason });
  const resumeRace = await Promise.all(Array.from({ length: 8 }, (_, i) => st.insertResumedAiRun(base({ prompt: `동시 ${i}`, resume: link(`r${i}`) }), 3)));
  const inRows = resumeRace.filter((r) => "row" in r), limited = resumeRace.filter((r) => "limit" in r);
  chk("T18 동시 여덟 번 — 셋만 들어가고(행 · 줄) 다섯은 상한(limit 3) · 센 수 3",
    inRows.length === 3 && limited.length === 5 && limited.every((r) => r.limit === 3) && (await st.resumeCountOfRoot(qc.id)) === 3
      && (await Promise.all(inRows.map((r) => st.aiRunResumeLink(r.row.id)))).every((l) => l?.root === qc.id && l?.of === qc.id),
    JSON.stringify(resumeRace.map((r) => ("row" in r ? `row ${r.row.id}` : `limit ${r.limit}`))));
  const qf = await st.insertAiRun(base({ prompt: "띄우기 실패 질문" }));
  const lf = { of: qf.id, root: qf.id, depth: 1, reason: null };
  const launchFail = (await st.insertResumedAiRun(base({ prompt: "대기열 꽉 참", executor: "job", status: "queued", kind: "agent", resume: lf }), 2)).row;
  await st.finishAiRun(launchFail.id, { status: "failed", result: null, error: "대기열이 찼습니다" });
  const queuedNoJob = (await st.insertResumedAiRun(base({ prompt: "띄우는 중", executor: "job", status: "queued", kind: "agent", resume: lf }), 2)).row;
  const afterQueued = await st.resumeCountOfRoot(qf.id);
  const ranFail = (await st.insertResumedAiRun(base({ prompt: "돌다 실패", executor: "job", status: "queued", kind: "agent", resume: lf }), 2));
  chk("T18b 작업 행 없이 실패한 이어받기는 세지 않는다 — 띄우는 중(작업 행 아직 없음)은 센다 · 셋째는 들어가 둘이 된다",
    launchFail?.id > 0 && queuedNoJob?.id > 0 && afterQueued === 1 && !("limit" in ranFail) && (await st.resumeCountOfRoot(qf.id)) === 2,
    JSON.stringify({ afterQueued, third: "row" in ranFail ? ranFail.row.id : ranFail }));
  await st.setAiRunJob(queuedNoJob.id, 778);
  await st.finishAiRun(queuedNoJob.id, { status: "failed", result: null, error: "돌다 실패" });
  const fourth = await st.insertResumedAiRun(base({ prompt: "넷째", resume: lf }), 2);
  chk("T18c 띄운 뒤 실패(작업 행 있음)는 센다 — 상한 2 에서 넷째는 limit",
    "limit" in fourth && fourth.limit === 2 && (await st.resumeCountOfRoot(qf.id)) === 2, JSON.stringify(fourth));

  // ── T19 생각 깊이(effort — 앱 AI 실행의 `claude -p --effort`) — 준 실행만 칸에 적는다 · 따로 읽는다(COLS 밖) · 목록 · 칸이 아직 없을 때(롤 창) ──
  //  이게 틀리면: 보기 · 목록이 준 깊이를 보여 주지 않거나, 이어받기와 함께 넣을 때 값 번호가 어긋나 엉뚱한 칸에 적히거나,
  //  롤 창에 effort 칸 하나 때문에 공용 시트 표시까지 버려 시트 계정의 «내 실행» 에 남의 실행이 섞인다.
  await cleanup();
  {
    const SEAT2 = `${REQ}seat2`;
    const agentRun = (extra = {}) => base({ executor: "job", status: "queued", kind: "agent", ...extra });
    const e1 = await st.insertAiRun(agentRun({ effort: "xhigh" }));
    const e0 = await st.insertAiRun(agentRun());
    const eNull = await st.insertAiRun(agentRun({ effort: null }));
    const eRes = await st.insertAiRun(agentRun({ effort: "max", resume: { of: e1.id, root: e1.id, depth: 1, reason: "깊이를 올려 다시" } }));
    const eLocked = await st.insertResumedAiRun(agentRun({ effort: "low", resume: { of: e1.id, root: e1.id, depth: 1, reason: null } }), 5);
    const r1 = await row(e1.id);
    chk("RE1 effort — 준 실행만 칸에 남고 읽기가 그대로 돌려준다 · 안 준 실행 · null 은 null · 없는 id · 0 은 null · 행 읽기(COLS)엔 그 칸이 없다",
      (await st.aiRunEffort(e1.id)) === "xhigh" && r1.effort === "xhigh" && (await st.aiRunEffort(e0.id)) === null && (await row(e0.id)).effort === null
        && (await st.aiRunEffort(eNull.id)) === null && (await row(eNull.id)).effort === null && (await st.aiRunEffort(2 ** 40)) === null && (await st.aiRunEffort(0)) === null
        && !Object.keys(e1).includes("effort") && !Object.keys(await st.getAiRun(e1.id)).includes("effort"),
      JSON.stringify({ e1: r1.effort, keys: Object.keys(e1) }));
    chk("RE1b 이어받기 줄과 함께 넣어도(값 번호 $20) 줄 · effort 가 각자 제자리 — 잠금 안 접수(insertResumedAiRun)도 같다",
      (await st.aiRunEffort(eRes.id)) === "max" && JSON.stringify(await st.aiRunResumeLink(eRes.id)) === JSON.stringify({ of: e1.id, root: e1.id, depth: 1, reason: "깊이를 올려 다시" })
        && "row" in eLocked && (await st.aiRunEffort(eLocked.row.id)) === "low" && (await st.aiRunResumeLink(eLocked.row.id))?.reason === null,
      JSON.stringify({ eRes: await st.aiRunEffort(eRes.id), link: await st.aiRunResumeLink(eRes.id), locked: "row" in eLocked ? eLocked.row.id : eLocked }));
    const listed = await st.listAiRuns({ appId: APP, requester: `${REQ}a`, status: null, limit: 50 });
    const eff = (rows, id) => rows.find((r) => r.id === id)?.effort;
    chk("RE2 목록 — 실행마다 effort(안 준 실행은 null)",
      eff(listed, e1.id) === "xhigh" && eff(listed, e0.id) === null && eff(listed, eNull.id) === null && eff(listed, eRes.id) === "max" && eff(listed, eLocked.row.id) === "low",
      JSON.stringify(listed.map((r) => [r.id, r.effort])));
    //  롤 창 — 공용 시트로 돈 남의 실행과, 시트 계정 구독으로 도는 공용 시트 아닌 실행을 하나씩 둔다. effort 칸만 없을 때 목록이 공용 시트 표시를 버리면
    //   시트 계정의 «내 실행» 에 남의 실행이 섞인다.
    const seatShared = await st.insertAiRun(agentRun({ accountKind: "subscription", accountMember: SEAT2, requester: `${REQ}b`, prompt: "남의 질문", sharedSeat: true }));
    const seatOwn = await st.insertAiRun(agentRun({ accountKind: "subscription", accountMember: SEAT2, requester: `${REQ}c`, prompt: "초대받은 사람의 일" }));
    const seatList = async () => (await st.listAiRuns({ appId: APP, requester: SEAT2, status: null, limit: 50 })).map((r) => r.id).sort((x, y) => x - y);
    const beforeRoll = await seatList();
    //  ⚠ 시험용 DB 전용 — 칸을 지웠다 되살리면 값은 NULL 로 돌아온다(깊이가 실린 실행 행이 있는 DB 에서 돌리면 그 기록이 사라진다).
    await itemsPool.query(`ALTER TABLE org_app_ai_run DROP COLUMN IF EXISTS effort`);
    let rollList = null, rollErr = null, rollRead = null, plain = null, effInsert = null, seatRoll = null;
    try {
      try { rollList = await st.listAiRuns({ appId: APP, requester: `${REQ}a`, status: null, limit: 50 }); } catch (e) { rollErr = e; }
      seatRoll = await seatList();
      rollRead = await st.aiRunEffort(e1.id);
      plain = await st.insertAiRun(base({ prompt: "칸 없을 때 보통 실행" }));
      try { await st.insertAiRun(agentRun({ prompt: "칸 없을 때 effort 실행", effort: "high" })); } catch (e) { effInsert = e; }
    } finally { await itemsPool.query(`ALTER TABLE org_app_ai_run ADD COLUMN IF NOT EXISTS effort TEXT`); }
    const effMade = (await itemsPool.query(`SELECT count(*)::int AS n FROM org_app_ai_run WHERE app_id=$1 AND prompt=$2`, [APP, "칸 없을 때 effort 실행"])).rows[0].n;
    chk("RE3 effort 칸이 없을 때 — 목록은 돈다(effort null) · 공용 시트 표시는 그대로 지킨다(시트 계정 목록 불변) · 읽기 null · 보통 접수 됨 · effort 접수만 42703(행 없음)",
      rollErr === null && (rollList ?? []).length >= 5 && (rollList ?? []).every((r) => r.effort === null)
        && JSON.stringify(beforeRoll) === JSON.stringify([seatOwn.id]) && JSON.stringify(seatRoll) === JSON.stringify([seatOwn.id]) && seatShared.id > 0
        && rollRead === null && plain?.id > 0 && effInsert?.code === "42703" && effMade === 0,
      JSON.stringify({ err: rollErr?.message, rows: (rollList ?? []).map((r) => [r.id, r.effort]), beforeRoll, seatRoll, rollRead, plain: plain?.id, code: effInsert?.code, effMade }));
    //  둘 다 없을 때(공용 시트 칸 이전의 DB) — 목록은 여전히 돈다(표시 false · effort null). 끝나면 두 칸을 되돌린다(같은 DDL).
    await itemsPool.query(`ALTER TABLE org_app_ai_run DROP COLUMN IF EXISTS effort, DROP COLUMN IF EXISTS shared_seat`);
    let bothList = null, bothErr = null;
    try {
      try { bothList = await st.listAiRuns({ appId: APP, requester: null, status: null, limit: 50 }); } catch (e) { bothErr = e; }
    } finally {
      await itemsPool.query(`ALTER TABLE org_app_ai_run ADD COLUMN IF NOT EXISTS shared_seat BOOLEAN NOT NULL DEFAULT false`);
      await itemsPool.query(`ALTER TABLE org_app_ai_run ADD COLUMN IF NOT EXISTS effort TEXT`);
    }
    chk("RE4 공용 시트 · effort 칸이 다 없을 때 — 목록은 돈다(표시 false · effort null)",
      bothErr === null && (bothList ?? []).length >= 8 && (bothList ?? []).every((r) => r.shared_seat === false && r.effort === null),
      JSON.stringify({ err: bothErr?.message, n: (bothList ?? []).length }));
  }
  await cleanup();

  // ── T14 공용 시트 지정 도구(app_ai_service_seat_set) — 실제 구성원 표 · 설정 칸 · 감사 ──
  const { upsertMember } = await import(`${DIST}/org/store/members.js`);
  const people = [["adm", ["items", "context", "memory", "admin"]], ["seat", ["items", "context", "memory"]], ["ali", ["items", "context", "memory"]], ["dev", ["items", "context", "memory", "code"]]];
  for (const [id, scopes] of people) await upsertMember({ id: `${REQ}${id}`, display_name: id, kind: "human", state: "active", email: `${id}@example.invalid`, scopes }, "pg-test", "migration");
  const caps = (await import(`${DIST}/capabilities/ai-runs.js`)).aiRunCapabilities;
  const seatSet = caps.find((c) => c.name === "app_ai_service_seat_set");
  const who = (id, scopes) => ({ userId: `${REQ}${id}`, email: "", scopes, projects: ["*"] });
  const ADM = who("adm", ["items", "context", "memory", "admin"]), ALI = who("ali", ["items", "context", "memory"]), SEATU = who("seat", ["items", "context", "memory"]);
  const ctx = { source: "pg-test" };
  const tryIt = async (input, user) => { try { return { r: await seatSet.handler(input, user, ctx) }; } catch (e) { return { status: e?.status, msg: String(e?.message ?? e) }; } };
  await st.writeAiAccountRow({});
  const before0 = await audits("app_ai_service_seat");
  const a1 = await tryIt({ member: SEAT, on: true }, ADM);
  const s1 = a1.r?.seats?.find((x) => x.member === SEAT);
  const a2 = await tryIt({ member: SEAT, on: false }, ALI);
  const a3 = await tryIt({ member: `${REQ}dev`, on: true }, ADM);
  const a4 = await tryIt({ member: SEAT, on: true }, SEATU);
  const s4 = a4.r?.seats?.find((x) => x.member === SEAT);
  const afterOn = await audits("app_ai_service_seat");
  chk("T14 승인(대기) → 남 403 → 높은 권한(code) 409 → 본인 동의로 켜짐 · 감사 두 줄(거절은 안 남음)",
    s1?.state === "member_pending" && a2.status === 403 && a3.status === 409 && /높은 권한/.test(a3.msg ?? "") && s4?.state === "on" && s4?.on === true && afterOn - before0 === 2,
    JSON.stringify({ s1: s1?.state, a2: a2.status, a3: [a3.status, a3.msg], s4: s4?.state, audits: afterOn - before0 }));
  const n1 = await tryIt({ member: `${REQ}ali`, on: false }, ADM);   // 없는 줄 끄기 — 바뀐 것 없음
  const afterNoop = await audits("app_ai_service_seat");
  await st.updateAiAccountRow((cur) => ({ next: { ...cur, service_seats: { ...(cur.service_seats ?? {}), [`${REQ}gone`]: { admin: { by: `${REQ}adm`, at: "t" } } } }, out: null }));
  const g1 = await tryIt({ member: `${REQ}gone`, on: false }, ADM);   // 구성원 표에 없는 계정의 남은 줄
  const g2 = await tryIt({ member: `${REQ}gone`, on: true }, ADM);
  const off = await tryIt({ member: SEAT, on: false }, SEATU);
  const left = (await st.aiAccountRow()).service_seats ?? null;
  const afterAll = await audits("app_ai_service_seat");
  chk("T14b 없는 줄 끄기는 쓰지도 남기지도 않음 · 지워진 계정의 줄은 관리자가 지운다(켜기는 404) · 본인 끄기 → 줄째 지움 · 감사는 실제로 바뀐 것만",
    !!n1.r && afterNoop === afterOn && !!g1.r && g2.status === 404 && !!off.r && left === null && afterAll - afterNoop === 2,
    JSON.stringify({ noop: [!!n1.r, afterNoop - afterOn], g1: !!g1.r, g2: g2.status, off: !!off.r, left, audits: afterAll - afterNoop }));
  //  T14c 다시 켜기는 바뀐 것 없음 — 같은 관리자 · 다른 관리자가 다시 승인해도 처음 승인이 남고 감사도 안 늘어난다.
  const ADM2 = who("adm2", ["items", "context", "memory", "admin"]);
  await upsertMember({ id: `${REQ}adm2`, display_name: "adm2", kind: "human", state: "active", email: "adm2@example.invalid", scopes: ADM2.scopes }, "pg-test", "migration");
  await tryIt({ member: SEAT, on: true }, ADM);
  const firstApproval = (await st.aiAccountRow()).service_seats?.[SEAT]?.admin;
  const beforeRe = await audits("app_ai_service_seat");
  const reApprove1 = await tryIt({ member: SEAT, on: true }, ADM);
  const reApprove2 = await tryIt({ member: SEAT, on: true }, ADM2);
  const afterRe = (await st.aiAccountRow()).service_seats?.[SEAT]?.admin;
  chk("T14c 다시 승인(같은 · 다른 관리자) — 처음 승인 그대로 · 감사 0",
    !!reApprove1.r && !!reApprove2.r && JSON.stringify(afterRe) === JSON.stringify(firstApproval) && firstApproval?.by === `${REQ}adm` && (await audits("app_ai_service_seat")) === beforeRe,
    JSON.stringify({ firstApproval, afterRe, audits: (await audits("app_ai_service_seat")) - beforeRe }));
  //  T14d 구성원 비활성 · 삭제 때 회수(apps/member-deactivation → ai-runs/live.dropServiceSeatOf) — 지정을 지우고 감사 · 없으면 아무것도 안 씀.
  await tryIt({ member: SEAT, on: true }, SEATU);
  const live = await import(`${DIST}/ai-runs/live.js`);
  const beforeDrop = await audits("app_ai_service_seat");
  const d1 = await live.dropServiceSeatOf(SEAT);
  const seatGone = (await st.aiAccountRow()).service_seats?.[SEAT] ?? null;
  const d2 = await live.dropServiceSeatOf(SEAT);
  const afterDrop = await audits("app_ai_service_seat");
  chk("T14d 비활성 · 삭제 회수 — 켜진 지정을 지움(true · 감사 1) · 다시 부르면 false · 감사 그대로",
    d1 === true && seatGone === null && d2 === false && afterDrop - beforeDrop === 1, JSON.stringify({ d1, seatGone, d2, audits: afterDrop - beforeDrop }));

  // ── T15 실행 계정 설정 도구(app_ai_account_set) — 감사(op app_ai_account) · 같은 값은 쓰지도 남기지도 않음 · 켜진 공용 시트는 관리자가 건다 ──
  const acctSet = caps.find((c) => c.name === "app_ai_account_set");
  const tryAcct = async (input, user) => { try { return { r: await acctSet.handler(input, user, ctx) }; } catch (e) { return { status: e?.status, msg: String(e?.message ?? e) }; } };
  await st.writeAiAccountRow({});
  const acct0 = await audits("app_ai_account");
  const k1 = await tryAcct({ kind: "api_key" }, ADM);
  const k2 = await tryAcct({ kind: "api_key" }, ADM);   // 같은 값
  const acct1 = await audits("app_ai_account");
  const notOn = await tryAcct({ kind: "subscription", member: SEAT }, ADM);   // 아직 공용 시트가 아님 → 본인만
  await tryIt({ member: SEAT, on: true }, ADM); await tryIt({ member: SEAT, on: true }, SEATU);
  const k3 = await tryAcct({ kind: "subscription", member: SEAT }, ADM);
  const byMember = await tryAcct({ kind: "subscription", member: SEAT }, ALI);   // 관리자 아님
  const acct2 = await audits("app_ai_account");
  const dflt = (await st.aiAccountRow()).default;
  chk("T15 실행 계정 설정 — 바꾸면 감사 1 · 같은 값은 0 · 안 켜진 남의 구독 403 · 켜진 시트는 관리자가 걸고 감사 1 · 관리자 아니면 403",
    !!k1.r && !!k2.r && acct1 - acct0 === 1 && notOn.status === 403 && !!k3.r && byMember.status === 403 && acct2 - acct1 === 1 && dflt?.member === SEAT,
    JSON.stringify({ k: [!!k1.r, !!k2.r], audits: [acct1 - acct0, acct2 - acct1], notOn: notOn.status, k3: k3.msg, byMember: byMember.status, dflt }));

  //  T15b 잠금 안 재확인 — 처리기가 잠금 밖에서 «켜진 공용 시트» 로 본 뒤, 잠금을 기다리는 사이 본인 동의가 풀리면 걸지 않는다(409 · 설정 그대로).
  //   다른 연결이 행을 쥐고 있는 동안 처리기를 시작하고(잠금 밖 판정은 지나간다), 그 연결이 동의를 지운 채 커밋하면 처리기가 이어진다.
  await tryAcct({ kind: "api_key" }, ADM);   // 기본 실행 계정을 시트가 아닌 것으로 되돌려 둔다
  const holder = await itemsPool.connect();
  let raced = null;
  try {
    await holder.query("BEGIN");
    const held = (await holder.query(`SELECT app_ai_account FROM org_runtime_config WHERE id=1 FOR UPDATE`)).rows[0].app_ai_account;
    const pending = tryAcct({ kind: "subscription", member: SEAT }, ADM);
    await sleepMs(700);
    const withdrawn = { ...held, service_seats: { ...(held.service_seats ?? {}) } };
    delete withdrawn.service_seats[SEAT];
    await holder.query(`UPDATE org_runtime_config SET app_ai_account=$1::jsonb WHERE id=1`, [JSON.stringify(withdrawn)]);
    await holder.query("COMMIT");
    raced = await pending;
  } catch (e) { await holder.query("ROLLBACK").catch(() => {}); throw e; } finally { holder.release(); }
  const afterRace = await st.aiAccountRow();
  chk("T15b 잠금을 기다리는 사이 지정이 풀리면 — 409 · 기본 실행 계정은 그대로(API 키)",
    raced?.status === 409 && /공용 시트 지정이 해제되었습니다/.test(raced?.msg ?? "") && afterRace.default?.kind === "api_key",
    JSON.stringify({ status: raced?.status, msg: raced?.msg, dflt: afterRace.default }));
  await tryIt({ member: SEAT, on: true }, ADM); await tryIt({ member: SEAT, on: true }, SEATU);   // T16 이 쓸 켜진 지정을 되돌린다

  // ── T17 정한 차례로 고른 계정(#6745) — 기록 · 다음 계정으로 옮기기 · 빌린 계정이 오늘 쓴 토큰 ──
  {
    const note = (id, o = {}) => ({ account: { kind: "login", provider: "anthropic", id }, why: "workspace", passed: [], asker: { kind: "person", memberId: `${REQ}n` }, keys: true, ...o }), lent = (o = {}) => base({ requester: `${REQ}n`, accountKind: "subscription", accountMember: "boss", executor: "job", status: "queued", kind: "agent", sharedSeat: true, ...o });
    const r = await st.insertAiRun(lent()), plain = await st.insertAiRun(base({ requester: `${REQ}n` })), was = await st.aiRunAccountNote(r.id); await st.setAiRunAccountNote(r.id, note("boss")); const got = await st.aiRunAccountNote(r.id);
    await itemsPool.query(`UPDATE org_app_ai_run SET job_id=901, status='running' WHERE id=$1`, [r.id]); const to = { accountKind: "subscription", accountMember: "u3", sharedSeat: true, note: note("u3", { jobs: [901] }) };
    const twice = await Promise.all([st.moveAiRunAccount(r.id, 901, to), st.moveAiRunAccount(r.id, 901, to)]), late = await st.moveAiRunAccount(r.id, 901, { ...to, accountMember: "u4" }), now = await row(r.id), after = await st.aiRunAccountNote(r.id);
    chk("T17a ★ 계정의 기록 — 적기 전에는 없고, 옮기기는 그 작업을 가리킬 때 한 번만 된다(두 곳에서 함께 봐도 새 작업은 하나다)", was === null && got.account.id === "boss" && twice.filter(Boolean).length === 1 && late === false && now.job_id === null && now.account_member === "u3" && after.account.id === "u3" && J17(after.jobs) === "[901]", J17({ was, twice, late, job: now.job_id, m: now.account_member }));
    await itemsPool.query(`UPDATE org_app_ai_run SET status='done', job_id=902 WHERE id=$1`, [r.id]); const ended = await st.moveAiRunAccount(r.id, 902, to); chk("T17b 끝난 실행은 옮기지 않는다", ended === false && (await row(r.id)).job_id !== null);
    const before = await st.lentTokensToday(r.app_id); await itemsPool.query(`UPDATE org_app_ai_run SET input_tokens=1000, output_tokens=200 WHERE id = ANY($1::bigint[])`, [[r.id, plain.id]]); const old = await st.insertAiRun(lent()); await itemsPool.query(`UPDATE org_app_ai_run SET input_tokens=7, output_tokens=7 WHERE id=$1`, [old.id]);
    chk("T17c 하루 한도에 세는 것 — 빌린 계정으로 돈 것만. API 키의 것과, 예전 공용 시트의 것(기록이 없다)은 저마다 세는 자가 따로다", (await st.lentTokensToday(r.app_id)) - before === 1200, J17([before, await st.lentTokensToday(r.app_id)]));
    const list = await st.listAiRuns({ appId: r.app_id, limit: 50 }), pickedOf = (id) => list.find((x) => x.id === id)?.picked; chk("T17d 목록은 정한 차례로 고른 실행인지 안다", pickedOf(r.id) === true && pickedOf(plain.id) === false && pickedOf(old.id) === false, J17(list.slice(0, 4).map((x) => [x.id, x.picked])));
  }

  // ── T16 처리기 단위 원자성 — 설정 칸 쓰기가 실패하면 처리기가 남긴 감사도 없다(감사를 따로 남기면 여기서 늘어난다) ──
  //  쓰기를 일부러 막는다(검사 제약 — 이 시험 동안만). 지정 도구 · 실행 계정 설정 도구 둘 다.
  const seatAuditT16 = await audits("app_ai_service_seat"), acctAuditT16 = await audits("app_ai_account");
  const settingsT16 = JSON.stringify(await st.aiAccountRow());
  await itemsPool.query(`ALTER TABLE org_runtime_config ADD CONSTRAINT t5081_block CHECK (false) NOT VALID`);
  let b1 = null, b2 = null, b3 = null;
  try {
    b1 = await tryIt({ member: SEAT, on: false }, ADM);
    b2 = await tryAcct({ kind: "none" }, ADM);   // 기본 실행 계정 지우기 — 지금 값(API 키)과 다르다(바뀐 것 없는 호출은 쓰지 않아 이 시험이 못 잰다)
    try { await live.dropServiceSeatOf(SEAT); b3 = { ok: true }; } catch (e) { b3 = { msg: String(e?.message ?? e) }; }   // 비활성 회수도 같은 규칙
  } finally { await itemsPool.query(`ALTER TABLE org_runtime_config DROP CONSTRAINT IF EXISTS t5081_block`); }
  chk("T16 쓰기가 막히면 — 두 처리기 · 비활성 회수 모두 실패 · 감사 0 · 설정 그대로(지정 줄도 남음)",
    !b1?.r && !b2?.r && !b3?.ok && (await audits("app_ai_service_seat")) === seatAuditT16 && (await audits("app_ai_account")) === acctAuditT16
      && JSON.stringify(await st.aiAccountRow()) === settingsT16 && !!(await st.aiAccountRow()).service_seats?.[SEAT],
    JSON.stringify({ b1: b1?.msg, b2: b2?.msg, b3: b3?.msg, seat: (await audits("app_ai_service_seat")) - seatAuditT16, acct: (await audits("app_ai_account")) - acctAuditT16 }));
} catch (e) {
  bad("예외", String((e && e.stack) || e));
} finally {
  await cleanup().catch(() => {});
  if (savedPolicy !== undefined) await itemsPool.query(`UPDATE org_runtime_config SET app_ai_policy=$1::jsonb WHERE id=1`, [JSON.stringify(savedPolicy ?? {})]).catch(() => {});
  if (savedAccount !== undefined) await itemsPool.query(`UPDATE org_runtime_config SET app_ai_account=$1::jsonb WHERE id=1`, [JSON.stringify(savedAccount ?? {})]).catch(() => {});
  await itemsPool.end().catch(() => {});
}

console.log(`ai-runs store.pg-test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
