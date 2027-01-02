// 작업 컨테이너 작업 행(org_agent_job) PG 통합 테스트 — **실제 Postgres 필요**(기본 npm test 체인 밖) (#4490 앱 v2-11).
//  CI 의 services:postgres 잡에서, 또는 로컬에서 수동 실행:
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-jobs/store.pg-test.mjs
//
// 왜 이 계층인가: 이 설계의 약속 — 워크스페이스 동시 상한 · 대기열 상한 · 일회용 부트 · 한 번만 끝남 · 무응답 재확인 · 일시 실패 되돌리기 —
//  이 전부 **SQL 한 문장의 조건이거나 테넌트 잠금 안의 셈**이다. 가짜 저장소(service.test)는 그 조건을 흉내 낼 뿐이라 조건을 지워도 초록이다
//  (격리 리뷰 blocking). «청/녹 두 슬롯이 같은 작업을 본다» 는 전제를 여기서 잰다 — 병렬로 부르고, 행을 되읽어 판정한다.
//  행 번호(A~J)는 지식 agent-job-container-research-4490 의 엣지 표다.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { itemsPool } = await import(`${DIST}/db/client.js`);
const st = await import(`${DIST}/agent-jobs/store.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const REQ = "__agentjob_pg__";
const cleanup = () => itemsPool.query(`DELETE FROM org_agent_job WHERE requester LIKE $1`, [`${REQ}%`]);
const row = async (id) => (await itemsPool.query(`SELECT * FROM org_agent_job WHERE id=$1`, [id])).rows[0];
const job = (who, extra = {}) => ({
  requester: `${REQ}${who}`, accountKind: "subscription", accountMember: `${REQ}${who}`, appId: null, projectId: 1,
  cwd: "/work/shared/project/1", harness: "claude", model: null, label: null, prompt: "pg-test", resumeConversation: null,
  resumeJobId: null, timeoutSec: 900, ...extra,
});
const ROOMY = { max_queued: 500, max_running: 20 };
const add = async (who) => {
  const r = await st.insertAgentJob(job(who), ROOMY);
  if (!r.row) throw new Error(`접수가 막혔다: ${JSON.stringify(r)}`);
  return r.row.id;
};
let seq = 0;
const mint = (id) => ({ sessionId: `job-${id}-${(++seq).toString(16).padStart(8, "0")}`, boot: st.newJobSecret() });
const WIDE = { max_running: 20, max_running_per_member: 20 };
const claimAll = () => st.claimAgentJobs(WIDE, mint);
const byStatus = async () => (await itemsPool.query(
  `SELECT status, account_member, count(*)::int AS c FROM org_agent_job WHERE requester LIKE $1 GROUP BY 1, 2`, [`${REQ}%`])).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let savedPolicy;   // J 블록이 건드리기 전의 워크스페이스 설정(agent_job_policy)
/** 저장소 함수가 쓰는 것과 같은 테넌트 잠금 열쇠(테넌트 GUC 가 없으면 상수). */
const LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('lvly-agent-job:' || COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), '-'), 0))`;
const running = async (who) => {
  const id = await add(who);
  const got = await claimAll();
  const c = got.find((x) => x.row.id === id);
  await st.bootAgentJob(id, c.row.boot_hash, "a".repeat(64));
  return id;
};

try {
  await cleanup();
  //  셈(대기·동시)은 표 전체를 본다 — 남의 행이 있으면 이 시험은 판정할 수 없다.
  const others = (await itemsPool.query(`SELECT count(*)::int AS n FROM org_agent_job WHERE requester NOT LIKE $1 AND status IN ('queued','starting','running')`, [`${REQ}%`])).rows[0].n;
  if (others > 0) throw new Error(`이 DB 에 시험 밖의 열린 작업이 ${others}건 있다 — 빈 DB 에서 돌린다`);

  {
    const id = await running("standalone");
    const { confirmPreparedJob } = await import(`${DIST}/agent-runtime/job-bridge.js`);
    const { defaultGuide } = await import(`${DIST}/agent-runtime/guidance.js`);
    const { standaloneOpening } = await import(`${DIST}/agent-runtime/standalone-job.js`);
    const first = standaloneOpening(await st.getAgentJob(id), {
      guide: defaultGuide(true), system: null, mcpOnly: false, effort: null, toolCeiling: null, recordAgent: null,
    }).report;
    await st.recordStandaloneJob(id, first);
    chk("A0 독립 작업은 가짜 실행 구간을 만들지 않고 원래 작업에 준비한 설정을 보관한다",
      !(await st.agentJobRunSegment(id)) && (await st.standaloneJobReport(id))?.received == null && (await st.standaloneJobReport(id))?.purpose === "manual");
    await Promise.all([confirmPreparedJob(id), confirmPreparedJob(id)]);
    await st.recordStandaloneJob(id, { ...first, purpose:"app" });
    const got = await st.standaloneJobReport(id);
    chk("A0 첫 응답 뒤 받은 기록은 다시 적거나 다른 설정으로 고칠 수 없다",
      got?.received === true && got.purpose === "manual" && Object.keys(got?.decisions ?? {}).length === 120);
    const lost = await running("lost");
    await st.recordStandaloneJob(lost, first);
    await st.finishAgentJob(lost, { status:"failed", error:"응답 없음", from:["running"] });
    await confirmPreparedJob(lost);
    chk("A0 시작 응답을 받기 전 끝난 경우 뒤늦은 통지로 수신 표시를 붙이지 않는다",
      !(await st.standaloneJobReport(lost))?.received);
    await cleanup();
  }
  {
    const app = await add("app");
    const remote = (await st.insertAgentJob(job("remote", {runSegment:70001, nodeId:"mini"}), ROOMY)).row.id;
    const central = (await st.insertAgentJob(job("central", {runSegment:70002}), ROOMY)).row.id;
    const first = await st.claimAgentJobs(WIDE, mint, {only:"nodes"});
    const second = await st.claimAgentJobs(WIDE, mint, {only:"agents"});
    chk("자동 설정은 연결한 컴퓨터의 작업과 중앙의 에이전트 작업만 고르고 앱 작업은 그대로 둔다",
      first.length === 1 && first[0].row.id === remote && second.length === 1 && second[0].row.id === central && (await row(app)).status === "queued");
    await cleanup();
  }

  // ── A. 셈은 테넌트 잠금 안에서 ─────────────────────────────────────────────
  // A1 — 같은 열쇠를 쥔 트랜잭션이 있으면 자리 주기·접수가 그 트랜잭션이 끝날 때까지 기다린다(셈과 넘기기가 한 줄로 선다).
  for (const [label, call] of [
    ["자리 주기", () => st.claimAgentJobs(WIDE, mint)],
    ["접수", () => st.insertAgentJob(job("lock"), ROOMY)],
  ]) {
    await cleanup(); await add("a1");
    const side = await itemsPool.connect();
    await side.query("BEGIN");
    await side.query(LOCK);
    let done = false;
    const p = call().then((x) => { done = true; return x; });
    await sleep(500);
    chk(`A1 잠금을 쥔 트랜잭션이 있으면 ${label}가 기다린다`, done === false, "기다리지 않았다");
    await side.query("COMMIT"); side.release();
    await p;
    chk(`A1 잠금이 풀리면 ${label}가 끝난다`, done === true);
  }

  // A2 — 병렬 자리 주기 8개 × 15판: 워크스페이스 상한 · 사람당 상한을 넘지 않는다.
  {
    let worst = 0, worstPer = 0;
    for (let round = 0; round < 15; round++) {
      await cleanup();
      for (let i = 0; i < 12; i++) await add(`m${i % 6}`);
      await Promise.all(Array.from({ length: 8 }, () => st.claimAgentJobs({ max_running: 3, max_running_per_member: 1 }, mint)));
      const live = (await byStatus()).filter((r) => r.status === "starting");
      worst = Math.max(worst, live.reduce((a, r) => a + r.c, 0));
      worstPer = Math.max(worstPer, 0, ...live.map((r) => r.c));
    }
    chk("A2 병렬 자리 주기 — 워크스페이스 동시 상한(3)을 넘지 않는다", worst === 3, `최대 ${worst}`);
    chk("A2 병렬 자리 주기 — 사람당 상한(1)을 넘지 않는다", worstPer === 1, `최대 ${worstPer}`);
  }

  // A3 — 병렬 접수 20건: 대기열 상한(5)만큼만 들어간다.
  {
    await cleanup();
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => st.insertAgentJob(job(`q${i}`), { max_queued: 5, max_running: 2 })));
    const took = res.filter((r) => r.row).length;
    const queued = (await byStatus()).filter((r) => r.status === "queued").reduce((a, r) => a + r.c, 0);
    chk("A3 병렬 접수 — 대기열 상한(5)만큼만 받고 나머지는 «참»(full)", took === 5 && queued === 5 && res.filter((r) => r.full).length === 15, `받음 ${took} · 대기 ${queued}`);
  }

  // A4 — 대기열 0: 자리가 있고 대기가 비었을 때만 받는다.
  {
    await cleanup();
    const a = await st.insertAgentJob(job("z1"), { max_queued: 0, max_running: 1 });
    const b = await st.insertAgentJob(job("z2"), { max_queued: 0, max_running: 1 });
    chk("A4 대기열 0 — 첫 건은 받고, 대기가 생기면 거절", !!a.row && !!b.full, JSON.stringify({ a: !!a.row, b }));
  }

  // A4b — 대기열 0 에서 «띄우는 중» 은 실행으로 센다(자리가 없으면 대기가 비어도 거절).
  {
    await cleanup();
    const a = await st.insertAgentJob(job("z3"), { max_queued: 0, max_running: 1 });
    await claimAll();                                           // 그 작업이 자리를 받아 띄우는 중이 됐다
    const b = await st.insertAgentJob(job("z4"), { max_queued: 0, max_running: 1 });
    chk("A4b 대기열 0 — 띄우는 중인 작업이 자리를 차지하면 다음 접수는 거절", !!a.row && !!b.full && b.full.running === 1 && b.full.queued === 0, JSON.stringify(b));
  }

  // A5 — 끝난 작업은 대기열 셈에 들지 않는다(셈이 열린 작업만 본다).
  {
    await cleanup();
    for (const id of [await add("e1"), await add("e2")]) await st.finishAgentJob(id, { status: "failed", error: "x" });
    const r = await st.insertAgentJob(job("e3"), { max_queued: 1, max_running: 2 });
    chk("A5 끝난 작업은 대기열 셈에 안 든다", !!r.row, JSON.stringify(r));
  }

  // A6 — 사람당 상한에 걸린 앞줄 뒤의 남의 작업도 자리를 받는다(배차가 대기열을 끝까지 본다).
  {
    await cleanup();
    for (let i = 0; i < 230; i++) await add("hog");
    const tail = await add("late");
    const got = await st.claimAgentJobs({ max_running: 3, max_running_per_member: 1 }, mint);
    chk("A6 앞줄 230건이 한 사람 것이어도 그 뒤의 남의 작업이 선다", got.some((x) => x.row.id === tail) && got.length === 2, JSON.stringify(got.map((x) => x.row.account_member)));
  }

  // ── B. 일회용 부트 ─────────────────────────────────────────────────────────
  {
    await cleanup();
    const id = await add("b1");
    const [c] = await claimAll();
    const wrong = await st.bootAgentJob(id, "0".repeat(64), "f".repeat(64));
    chk("B1 부트 해시가 다르면 아무것도 안 바꾼다", wrong === null && (await row(id)).status === "starting");
    const first = await st.bootAgentJob(id, c.row.boot_hash, "a".repeat(64));
    const second = await st.bootAgentJob(id, c.row.boot_hash, "b".repeat(64));
    const r = await row(id);
    chk("B1 첫 부트만 running 으로 넘기고 부트 비밀을 지운다", first?.status === "running" && r.boot_hash === null && r.secret_hash === "a".repeat(64), JSON.stringify({ s: r.status, b: r.boot_hash }));
    chk("B1 두 번째 부트는 null — 콜백 비밀을 덮지 않는다", second === null && r.secret_hash === "a".repeat(64));
    const id2 = await add("b2");
    const c2 = (await claimAll()).find((x) => x.row.id === id2);
    const both = await Promise.all([st.bootAgentJob(id2, c2.row.boot_hash, "c".repeat(64)), st.bootAgentJob(id2, c2.row.boot_hash, "d".repeat(64))]);
    chk("B2 같은 비밀로 두 판이 겹쳐 물어도 하나만 선다", both.filter(Boolean).length === 1, JSON.stringify(both.map((x) => !!x)));
  }

  // ── C. 한 번만 끝난다 ──────────────────────────────────────────────────────
  {
    await cleanup();
    const q = await add("f1");
    const e1 = await st.finishAgentJob(q, { status: "canceled", error: "x" });
    const e2 = await st.finishAgentJob(q, { status: "failed", error: "y" });
    chk("C1 대기 중 끝내기 — 걷을 것이 없으니 바로 걷음 · 두 번째 끝내기는 null", e1?.reaped === true && e2 === null && (await row(q)).status === "canceled");
    const s = await add("f2");
    await claimAll();
    const e3 = await st.finishAgentJob(s, { status: "failed", error: "z", from: ["starting"] });
    chk("C2 띄우는 중 끝내기 — 컨테이너가 있으니 아직 안 걷음 · 부트 비밀은 지운다", e3?.reaped === false && e3?.boot_hash === null, JSON.stringify(e3 && { r: e3.reaped, b: e3.boot_hash }));
    const r1 = await running("f3");
    const ends = await Promise.all([
      st.finishAgentJob(r1, { status: "done", error: null, from: ["running"] }),
      st.finishAgentJob(r1, { status: "failed", error: "감시", from: ["running"] }),
    ]);
    chk("C3 결과 보고와 감시가 겹쳐도 한 번만 끝난다", ends.filter(Boolean).length === 1, JSON.stringify(ends.map((x) => x?.status ?? null)));
    const f = await add("f4");
    chk("C4 from 이 맞지 않으면 끝내지 않는다(대기 작업을 «도는 중» 조건으로)", (await st.finishAgentJob(f, { status: "failed", from: ["running"] })) === null && (await row(f)).status === "queued");
  }

  // ── D. 취소 × 자리 주기 ────────────────────────────────────────────────────
  {
    await cleanup();
    const a = await add("c1"); const b = await add("c2");
    await st.requestCancelAgentJob(a);
    const got = await claimAll();
    chk("D1 취소 요청된 대기 작업은 자리를 받지 않는다", got.length === 1 && got[0].row.id === b, JSON.stringify(got.map((x) => x.row.id)));
    const c = await add("c3");
    const [claimed, ended] = await Promise.all([claimAll(), st.finishAgentJob(c, { status: "canceled", error: "취소", from: ["queued"] })]);
    const won = (claimed.some((x) => x.row.id === c) ? 1 : 0) + (ended ? 1 : 0);
    chk("D2 취소(대기 → 끝)와 자리 주기가 겹쳐도 한쪽만 이긴다", won === 1, JSON.stringify({ claimed: claimed.map((x) => x.row.id), ended: !!ended }));
    const d = await add("c4");
    chk("D3 끝난 작업엔 취소 요청을 달지 않는다", (await st.finishAgentJob(d, { status: "failed" })) !== null && (await st.requestCancelAgentJob(d)) === null);
    //  D4 — 결정적으로: 자리 주기가 그 행을 고른 **뒤** 다른 쪽(취소 · 감시 — 테넌트 잠금 밖)이 끝내면, 자리 주기는 그 행을 넘기지 않는다.
    //   다른 트랜잭션이 행을 끝내 놓고(아직 커밋 전) 쥐고 있으면 자리 주기의 UPDATE 가 그 행에서 기다렸다가, 커밋 뒤의 행으로 조건을 다시 본다.
    await cleanup();
    const e = await add("c5");
    const side = await itemsPool.connect();
    await side.query("BEGIN");
    await side.query(`UPDATE org_agent_job SET status='canceled', ended_at=now(), error='취소' WHERE id=$1`, [e]);
    let claimedRows = null;
    const pc = claimAll().then((x) => { claimedRows = x; });
    await sleep(400);
    await side.query("COMMIT"); side.release();
    await pc;
    const er = await row(e);
    chk("D4 고른 뒤 끝난 행은 넘기지 않는다(끝난 작업이 띄워지지 않는다)", claimedRows.length === 0 && er.status === "canceled" && er.session_id === null,
      JSON.stringify({ claimed: claimedRows.map((x) => x.row.id), status: er.status, sid: er.session_id }));
    //  D5 — 고른 뒤 취소 요청이 걸리면(끝내기 전) 넘기지 않는다 — 취소된 작업의 컨테이너·하네스가 첫 박동까지 도는 틈을 닫는다.
    await cleanup();
    const f5 = await add("c6");
    const side2 = await itemsPool.connect();
    await side2.query("BEGIN");
    await side2.query(`UPDATE org_agent_job SET cancel_requested=true WHERE id=$1`, [f5]);
    let claimed5 = null;
    const pc5 = claimAll().then((x) => { claimed5 = x; });
    await sleep(400);
    await side2.query("COMMIT"); side2.release();
    await pc5;
    const fr = await row(f5);
    chk("D5 고른 뒤 취소 요청이 걸린 행은 넘기지 않는다", claimed5.length === 0 && fr.status === "queued" && fr.cancel_requested === true,
      JSON.stringify({ claimed: claimed5.map((x) => x.row.id), status: fr.status }));
  }

  // ── E. 무응답은 쓰는 순간 다시 잰다 ────────────────────────────────────────
  {
    await cleanup();
    const id = await running("s1");
    await itemsPool.query(`UPDATE org_agent_job SET last_tick_at = now() - interval '120 seconds' WHERE id=$1`, [id]);
    await st.tickAgentJob(id, { tail: "살아 있다", conversationId: null });       // 감시가 읽은 뒤 박동이 왔다
    const no = await st.finishAgentJob(id, { status: "failed", error: "조용", from: ["running"], silentSec: 60 });
    chk("E1 방금 박동한 작업은 무응답으로 끝내지 않는다", no === null && (await row(id)).status === "running");
    await itemsPool.query(`UPDATE org_agent_job SET last_tick_at = now() - interval '61 seconds' WHERE id=$1`, [id]);
    const yes = await st.finishAgentJob(id, { status: "failed", error: "조용", from: ["running"], silentSec: 60 });
    chk("E2 마지막 박동이 상한을 넘었으면 끝낸다", yes?.status === "failed");
    const id2 = await running("s2");
    await itemsPool.query(`UPDATE org_agent_job SET last_tick_at = NULL, started_at = now() - interval '61 seconds' WHERE id=$1`, [id2]);
    chk("E3 박동이 한 번도 없으면 시작 시각으로 잰다", (await st.finishAgentJob(id2, { status: "failed", from: ["running"], silentSec: 60 }))?.status === "failed");
    const id3 = await running("s3");
    chk("E4 silentSec 를 주지 않으면(결과·취소·시간 초과) 시각과 무관하게 끝낸다", (await st.finishAgentJob(id3, { status: "done", from: ["running"] }))?.status === "done");
    chk("E5 박동은 도는 작업에만", (await st.tickAgentJob(id3, { tail: "x", conversationId: null })) === null);
  }

  // ── F. 일시 실패 되돌리기 ─────────────────────────────────────────────────
  {
    await cleanup();
    const id = await add("r1");
    await claimAll();
    const back = await st.requeueAgentJob(id, "띄우기 실패 — 다시 기다립니다: x", 5);
    const r = await row(id);
    chk("F1 띄우는 중이면 대기열로 되돌리고 세션·부트 비밀·자리 받은 시각을 지운다",
      back === true && r.status === "queued" && r.session_id === null && r.boot_hash === null && r.claimed_at === null && /다시 기다립니다/.test(r.error),
      JSON.stringify({ back, s: r.status, sid: r.session_id }));
    chk("F2 대기 중이면 되돌릴 것이 없다(false)", (await st.requeueAgentJob(id, "x", 5)) === false);
    await claimAll();
    await st.requestCancelAgentJob(id);
    chk("F3 취소 요청이 있으면 되돌리지 않는다", (await st.requeueAgentJob(id, "x", 5)) === false && (await row(id)).status === "starting");
    //  F4 — 다시 자리를 받으면 지난 실패 사유를 비우고 시도 횟수를 센다 · F5 — 시도 상한에 닿으면 되돌리지 않는다.
    await cleanup();
    const r2 = await add("r2");
    await claimAll();
    await st.requeueAgentJob(r2, "띄우기 실패 — 다시 기다립니다: y", 5);
    await claimAll();
    const again = await row(r2);
    chk("F4 다시 자리를 받으면 지난 실패 사유를 비우고 시도 횟수가 2", again.status === "starting" && again.error === null && again.attempts === 2,
      JSON.stringify({ s: again.status, e: again.error, a: again.attempts }));
    chk("F5 시도 상한(2)에 닿았으면 되돌리지 않는다(부르는 쪽이 실패로 끝낸다)", (await st.requeueAgentJob(r2, "z", 2)) === false && (await row(r2)).status === "starting");
    chk("F5 상한 밑이면 되돌린다", (await st.requeueAgentJob(r2, "z", 3)) === true && (await row(r2)).status === "queued");
    //  F6 — 되돌린 작업은 쉬는 동안(retryGapSec) 다시 받지 않는다 — 그 자리는 뒤 작업이 쓴다 · 쉬고 나면 다시 받는다.
    const behind = await add("r3");
    const during = await st.claimAgentJobs({ max_running: 5, max_running_per_member: 5 }, mint, { retryGapSec: 30 });
    chk("F6 쉬는 동안엔 되돌린 작업을 건너뛰고 뒤 작업을 받는다", !during.some((x) => x.row.id === r2) && during.some((x) => x.row.id === behind),
      JSON.stringify(during.map((x) => x.row.id)));
    await itemsPool.query(`UPDATE org_agent_job SET updated_at = now() - interval '31 seconds' WHERE id=$1`, [r2]);
    const after = await st.claimAgentJobs({ max_running: 5, max_running_per_member: 5 }, mint, { retryGapSec: 30 });
    chk("F6 쉬고 나면 다시 받는다(시도 3)", after.some((x) => x.row.id === r2) && (await row(r2)).attempts === 3, JSON.stringify(after.map((x) => x.row.id)));
  }

  // ── G·H. 작업 토큰 ────────────────────────────────────────────────────────
  {
    await cleanup();
    const id = await running("t1");
    const h = "0123456789abcdef".repeat(4);
    chk("G1 작업 토큰 해시는 도는 작업에 단다", (await st.setAgentJobMcpToken(id, h)) === true);
    chk("H1 작업 토큰 판별 — 걷지 않은 작업의 토큰 앞자리면 참", (await st.isAgentJobToken(h.slice(0, 12))) === true);
    chk("H2 LIKE 꼴 글자 · 짧은 앞자리 · 대문자는 받지 않는다",
      (await st.isAgentJobToken("%")) === false && (await st.isAgentJobToken("_".repeat(12))) === false && (await st.isAgentJobToken("0123")) === false && (await st.isAgentJobToken("0123456789AB")) === false);
    await st.finishAgentJob(id, { status: "done" });
    chk("H3 끝났지만 아직 안 걷은 작업의 토큰도 작업 토큰이다", (await st.isAgentJobToken(h.slice(0, 12))) === true);
    await st.markAgentJobReaped(id);
    chk("H4 걷은 작업의 토큰은 아니다(이미 폐기됐다)", (await st.isAgentJobToken(h.slice(0, 12))) === false);
    chk("G2 끝난 작업엔 토큰을 달지 않는다(false)", (await st.setAgentJobMcpToken(id, "f".repeat(64))) === false && (await row(id)).mcp_token_hash === h);
  }

  // ── I. 읽는 칸 ─────────────────────────────────────────────────────────────
  {
    await cleanup();
    const id = await running("l1");
    await st.finishAgentJob(id, { status: "done", result: { text: "가".repeat(1000) }, tail: "꼬리", from: ["running"] });
    const a = await st.getAgentJobAuth(id);
    chk("I1 콜백 대조는 여덟 칸만 읽는다(비밀 셋 — 부트 · 실패 보고 #4829 · 콜백 · 실행 계정 종류 #5101 · 홈 없음 #6667 · 세션 번호 #6704 — 기록 받는 문이 본문 전에 본다)", a && Object.keys(a).sort().join(",") === "account_kind,boot_hash,fail_hash,homeless,id,secret_hash,session_id,status", JSON.stringify(a && Object.keys(a)));
    chk("I1 없는 작업은 null", (await st.getAgentJobAuth(987654321)) === null);
    const [l] = await st.listAgentJobs({ requester: `${REQ}l1`, limit: 5 });
    const leaked = ["prompt", "result", "output_tail", "boot_hash", "fail_hash", "secret_hash", "mcp_token_hash"].filter((k) => k in l);
    chk("I2 목록은 요약만 — 프롬프트·결과 전문·꼬리·비밀 해시 없음 · 답 앞머리 280자", leaked.length === 0 && l.result_preview.length === 280 && l.has_result === true,
      JSON.stringify({ leaked, len: l.result_preview?.length }));
    await itemsPool.query(`UPDATE org_agent_job SET reaped=false, error=$2 WHERE id=$1`, [id, "e".repeat(5000)]);
    const open = (await st.openAgentJobs(50)).find((x) => x.id === id);
    chk("I3 감시가 읽는 행엔 프롬프트·결과가 없고 오류는 600자까지", open && !("prompt" in open) && !("result" in open) && open.error.length === 600, JSON.stringify(open && Object.keys(open)));
  }

  // ── K. 멈춘 사유 ──────────────────────────────────────────────────────────
  {
    await cleanup();
    const a = await running("k1");
    await st.requestCancelAgentJob(a, "앱을 더 쓸 수 없게 돼 멈췄습니다");
    const ea = await st.finishAgentJob(a, { status: "canceled", error: "취소했습니다", from: ["running"] });
    chk("K1 사람이 아닌 쪽이 멈춘 작업은 그 사유로 끝난다", ea?.error === "앱을 더 쓸 수 없게 돼 멈췄습니다", JSON.stringify(ea?.error));
    const b = await running("k2");
    await st.requestCancelAgentJob(b);
    const eb = await st.finishAgentJob(b, { status: "canceled", error: "취소했습니다", from: ["running"] });
    chk("K2 사람이 누른 취소는 «취소했습니다»", eb?.error === "취소했습니다", JSON.stringify(eb?.error));
    const c = await running("k3");
    await st.requestCancelAgentJob(c, "사유");
    const ec = await st.finishAgentJob(c, { status: "done", error: null, from: ["running"] });
    chk("K3 취소가 걸렸어도 답을 내고 끝났으면(done) 사유를 오류로 적지 않는다", ec?.status === "done" && ec?.error === null, JSON.stringify(ec && { s: ec.status, e: ec.error }));
  }

  // ── BF. 시작 실패 보고(#4829) — 실패 보고 비밀(fail_hash = 부트 비밀) · 첫 박동 전까지만 ──────────────────
  //  «박동 전» 은 데이터다 — 부트는 실패 보고 비밀을 남기고 첫 박동 · 되돌리기 · 끝내기가 지운다. 그 쓰기들이 SQL 조건이라 가짜 저장소로는 못 잰다.
  {
    await cleanup();
    const id = await add("bf1");
    const [c] = await claimAll();
    chk("BF1 자리를 주면 실패 보고 비밀을 부트 비밀과 같은 값으로 단다", c.row.fail_hash === c.row.boot_hash && /^[0-9a-f]{64}$/.test(c.row.fail_hash ?? ""));
    chk("BF2 해시가 다르면 아무것도 안 바꾼다", (await st.failBootAgentJob(id, "0".repeat(64), "x")) === null && (await row(id)).status === "starting");
    const e1 = await st.failBootAgentJob(id, c.row.fail_hash, "작업 컨테이너가 게이트웨이에 닿지 못했습니다");
    const r1 = await row(id);
    chk("BF3 띄우는 중 — 그 사유로 failed · 끝난 때 · 두 비밀을 지운다 · 컨테이너가 있으니 아직 안 걷음",
      e1?.status === "failed" && r1.error === "작업 컨테이너가 게이트웨이에 닿지 못했습니다" && r1.ended_at !== null
        && r1.fail_hash === null && r1.boot_hash === null && r1.reaped === false,
      JSON.stringify({ s: r1.status, f: r1.fail_hash, b: r1.boot_hash, reaped: r1.reaped }));
    chk("BF3 한 번만 — 두 번째 보고는 null", (await st.failBootAgentJob(id, c.row.fail_hash, "y")) === null && (await row(id)).error === "작업 컨테이너가 게이트웨이에 닿지 못했습니다");

    //  부트는 받았는데(부트 비밀은 지워졌다) 응답이 판에 못 닿은 판 — 도는 중이지만 박동 전.
    const id2 = await add("bf2");
    const c2 = (await claimAll()).find((x) => x.row.id === id2);
    await st.bootAgentJob(id2, c2.row.boot_hash, "a".repeat(64));
    const b2 = await row(id2);
    chk("BF4 부트는 부트 비밀만 지우고 실패 보고 비밀은 남긴다",
      b2.status === "running" && b2.boot_hash === null && b2.fail_hash === c2.row.boot_hash,
      JSON.stringify({ s: b2.status, b: b2.boot_hash, f: b2.fail_hash }));
    const e2 = await st.failBootAgentJob(id2, c2.row.boot_hash, "응답 못 받음");
    chk("BF5 도는 중이라도 박동 전이면 실패로 끝낸다", e2?.status === "failed" && (await row(id2)).fail_hash === null);

    const id3 = await add("bf3");
    const c3 = (await claimAll()).find((x) => x.row.id === id3);
    await st.bootAgentJob(id3, c3.row.boot_hash, "b".repeat(64));
    await st.tickAgentJob(id3, { tail: "도는 중", conversationId: null });
    chk("BF6 첫 박동이 실패 보고 비밀을 지운다 — 박동이 온 판(살아 있다)은 실패 보고로 끝낼 수 없다",
      (await row(id3)).fail_hash === null && (await st.failBootAgentJob(id3, c3.row.boot_hash, "x")) === null && (await row(id3)).status === "running");
    await st.finishAgentJob(id3, { status: "done", error: null, from: ["running"] });
    chk("BF7 끝내면 실패 보고 비밀도 지운다", (await row(id3)).fail_hash === null);

    const id4 = await add("bf4");
    const c4 = (await claimAll()).find((x) => x.row.id === id4);
    await st.requeueAgentJob(id4, "띄우기 실패 — 다시 기다립니다: x", 5);
    chk("BF8 대기열로 되돌리면 앞 컨테이너의 실패 보고 비밀을 지운다(그 비밀로는 못 끝낸다)",
      (await row(id4)).fail_hash === null && (await st.failBootAgentJob(id4, c4.row.boot_hash, "x")) === null && (await row(id4)).status === "queued");

    const id5 = await add("bf5");
    const c5 = (await claimAll()).find((x) => x.row.id === id5);
    const race = await Promise.all([
      st.failBootAgentJob(id5, c5.row.boot_hash, "판 보고"),
      st.finishAgentJob(id5, { status: "failed", error: "감시", from: ["starting"] }),
      st.failBootAgentJob(id5, c5.row.boot_hash, "판 보고 2"),
    ]);
    chk("BF9 실패 보고 둘과 감시가 겹쳐도 한 번만 끝난다", race.filter(Boolean).length === 1, JSON.stringify(race.map((x) => x?.error ?? null)));

    //  끝내는 길은 모두 비밀을 지운다 — 그래도 상태 조건이 마지막 울타리다: 비밀이 남은 끝난 행(앞으로 생길 다른 끝내기 길)을 덮어쓰지 않는다.
    const id6 = await add("bf6");
    const c6 = (await claimAll()).find((x) => x.row.id === id6);
    await itemsPool.query(`UPDATE org_agent_job SET status='done', error=NULL, ended_at=now() WHERE id=$1`, [id6]);
    chk("BF10 끝난 작업은 비밀이 남아 있어도 실패 보고로 덮어쓰지 않는다",
      (await st.failBootAgentJob(id6, c6.row.boot_hash, "x")) === null && (await row(id6)).status === "done" && (await row(id6)).error === null);
  }

  // ── HL. 홈 없는 작업(#4891) — 접수가 그 표시를 그대로 적고(기본 false) 행 · 목록 요약에 실린다 ──────────────────
  {
    await cleanup();
    const plain = await add("hl-plain");
    const put = await st.insertAgentJob(job("hl-app", {
      accountKind: "api_key", accountMember: null, appId: "crm", projectId: null, cwd: "/work/apps/crm", homeless: true,
    }), ROOMY);
    const hid = put.row?.id;
    chk("HL1 접수 — 표시를 안 주면 false · 주면 true 로 적는다(되읽기) · 접수 응답에도 실린다",
      (await row(plain)).homeless === false && put.row?.homeless === true && (await row(hid)).homeless === true,
      JSON.stringify({ plain: (await row(plain)).homeless, put: put.row?.homeless, read: hid && (await row(hid)).homeless }));
    const [l] = await st.listAgentJobs({ requester: `${REQ}hl-app`, limit: 5 });
    chk("HL2 목록 요약에도 실린다", l?.homeless === true, JSON.stringify(l && { id: l.id, homeless: l.homeless }));
  }

  // ── P. 보존 정리(#4828) — 끝났고 걷은 작업 가운데 끝난 지 보존 일수가 지난 행만 지운다 ──────────────────
  //  조건이 SQL 한 문장(store.pruneAgentJobs)이라 가짜 저장소로는 못 잰다 — 여기서 행을 되읽어 판정한다.
  {
    await cleanup();
    //  남의 오래된 끝난 행이 있으면 «지운 수» 를 판정할 수 없다 — 빈 DB 에서 돌린다(CI 가 그렇다).
    const foreign = (await itemsPool.query(
      `SELECT count(*)::int AS n FROM org_agent_job WHERE requester NOT LIKE $1 AND reaped AND ended_at < now() - interval '1 day'`, [`${REQ}%`])).rows[0].n;
    if (foreign > 0) throw new Error(`이 DB 에 시험 밖의 끝난 작업이 ${foreign}건 있다 — 빈 DB 에서 돌린다`);
    const mk = async (who, status, reaped, endedAgoDays) => {
      const id = await add(who);
      await itemsPool.query(
        `UPDATE org_agent_job SET status=$2, reaped=$3, ended_at = CASE WHEN $4::int IS NULL THEN NULL ELSE now() - make_interval(days => $4::int) END WHERE id=$1`,
        [id, status, reaped, endedAgoDays]);
      return id;
    };
    const old = await mk("p-old", "done", true, 91);
    const older = await mk("p-older", "canceled", true, 400);
    const fresh = await mk("p-fresh", "failed", true, 89);
    const unreaped = await mk("p-unreaped", "timeout", false, 400);
    const openOld = await mk("p-open", "running", false, null);
    await itemsPool.query(`UPDATE org_agent_job SET created_at = now() - interval '400 days' WHERE id=$1`, [openOld]);
    //  있어선 안 되는 모양(열린 작업인데 끝난 때 · 걷음 표시가 있다)이어도 열린 작업은 지우지 않는다 — 상태 조건이 마지막 울타리다.
    const openOdd = await mk("p-open-odd", "running", true, 400);
    const exists = async (id) => !!(await row(id));
    chk("P1 0(무기한)은 아무것도 지우지 않는다", (await st.pruneAgentJobs(0)) === 0 && (await exists(old)) && (await exists(older)));
    //  1 일 아래 소수 · 음수 · 숫자 아님도 무기한 — 버림 뒤 0 일(make_interval(days => 0))로 돌면 걷은 행을 다 지운다(격리 리뷰).
    chk("P1b 1 일 아래(0.5 · -3 · NaN)도 아무것도 지우지 않는다",
      (await st.pruneAgentJobs(0.5)) === 0 && (await st.pruneAgentJobs(-3)) === 0 && (await st.pruneAgentJobs(NaN)) === 0 && (await exists(old)) && (await exists(older)));
    const n1 = await st.pruneAgentJobs(90, 1);
    //  «가장 오래된 것부터» 는 ORDER BY 가 약속하고 부분 인덱스(ended_at)도 같은 순서로 읽는다 — ORDER BY 를 지워도 이 시험은 초록이다(격리 리뷰).
    chk("P2 한 판의 상한(batch) — batch 행까지만 · 끝난 때가 오래된 것이 먼저", n1 === 1 && !(await exists(older)) && (await exists(old)), JSON.stringify({ n1 }));
    const n2 = await st.pruneAgentJobs(90);
    chk("P3 보존 일수(90)가 지난 «끝났고 걷은» 행만 — 89일 · 걷기 전 · 열린 작업(끝난 때가 잘못 적혔어도)은 남긴다",
      n2 === 1 && !(await exists(old)) && (await exists(fresh)) && (await exists(unreaped)) && (await exists(openOld)) && (await exists(openOdd)),
      JSON.stringify({ n2, fresh: await exists(fresh), unreaped: await exists(unreaped), openOld: await exists(openOld), openOdd: await exists(openOdd) }));
    chk("P4 다시 돌리면 지울 것이 없다(멱등)", (await st.pruneAgentJobs(90)) === 0);
  }

  // ── S. 공용 시트(#5081) — 표시는 넣을 때만 적고 따로 읽는다 · 실 SQL 자리 주기 · 칸이 아직 없을 때(롤 창) ──────────────────
  {
    await cleanup();
    const seat = `${REQ}seat`;
    const shared = (who) => job(who, { accountMember: seat, appId: "crm", projectId: null, cwd: "/work/apps/crm", sharedSeat: true });
    const s1 = await st.insertAgentJob(shared("alice"), ROOMY);
    const s0 = await st.insertAgentJob(job("plain"), ROOMY);
    chk("S1 공용 시트 표시 — 넣으면 true · 보통 작업은 false · 없는 id 는 false",
      (await st.agentJobSharedSeat(s1.row.id)) === true && (await row(s1.row.id)).shared_seat === true
        && (await st.agentJobSharedSeat(s0.row.id)) === false && (await row(s0.row.id)).shared_seat === false && (await st.agentJobSharedSeat(2 ** 40)) === false);
    chk("S1b 행 읽기(COLS)는 그 칸을 싣지 않는다 — 롤 창에서 «없는 칸» 으로 깨지지 않게", !("shared_seat" in s1.row) && !("shared_seat" in (await st.getAgentJob(s1.row.id))),
      JSON.stringify(Object.keys(s1.row)));
    await cleanup();
    //  S2 실 SQL 자리 주기 — 시트 묶음에 든 주인의 구독 작업은 보낸 사람당 1 · 시트 전체 2 · 다른 계정 작업은 따로.
    for (const who of ["a", "b", "c"]) await st.insertAgentJob(shared(who), ROOMY);
    await st.insertAgentJob(job("d"), ROOMY);
    const P2 = { max_running: 10, max_running_per_member: 1, max_running_per_service_seat: 2 };
    const got = await st.claimAgentJobs(P2, mint, { sharedSeats: new Set([seat]) });
    const reqs = got.map((g) => g.row.requester.slice(REQ.length)).sort();
    chk("S2 실 SQL — 시트 작업은 둘만(사람 셋 중) · 다른 계정 작업은 선다", JSON.stringify(reqs) === JSON.stringify(["a", "b", "d"]), JSON.stringify(reqs));
    const more = await st.claimAgentJobs(P2, mint, { sharedSeats: new Set([seat]) });
    chk("S2b 경계 — 시트에 이미 2(상한)가 돌면 셋째는 기다린다", more.length === 0, JSON.stringify(more.map((g) => g.row.id)));
    await cleanup();
    for (const who of ["a", "b"]) await st.insertAgentJob(shared(who), ROOMY);
    const plainClaim = await st.claimAgentJobs(P2, mint);
    chk("S2c 시트 묶음을 안 주면 — 구독 주인 하나로 센다(종전 · 하나만)", plainClaim.length === 1, String(plainClaim.length));
    await cleanup();
    //  S3 칸이 아직 없을 때(매니지드 롤이 새 게이트웨이를 마이그레이션보다 먼저 띄우는 몇 분) — 표시 읽기는 false(던지지 않음),
    //   보통 접수 · 자리 주기 · 행 읽기는 그대로 돈다, 공용 시트 접수만 «없는 칸» 으로 실패한다. 끝나면 칸을 되돌린다(같은 DDL).
    await itemsPool.query(`ALTER TABLE org_agent_job DROP COLUMN IF EXISTS shared_seat`);
    try {
      const p0 = await st.insertAgentJob(job("roll"), ROOMY);
      const read = await st.agentJobSharedSeat(p0.row.id);
      let sharedInsert = null;
      try { await st.insertAgentJob(shared("x"), ROOMY); } catch (e) { sharedInsert = e; }
      const claimed = await st.claimAgentJobs(WIDE, mint, { sharedSeats: new Set([seat]) });
      const again = await st.getAgentJob(p0.row.id);
      chk("S3 칸이 없을 때 — 표시 읽기 false · 보통 접수 · 자리 주기 · 행 읽기는 돈다 · 공용 시트 접수만 42703",
        read === false && claimed.some((g) => g.row.id === p0.row.id) && again?.id === p0.row.id && sharedInsert?.code === "42703",
        JSON.stringify({ read, claimed: claimed.map((g) => g.row.id), again: again?.id, code: sharedInsert?.code }));
    } finally {
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS shared_seat BOOLEAN NOT NULL DEFAULT false`);
    }
    await cleanup();
  }

  // ── O. 앱 서버의 본인 구독(#1639) — 표시는 그 작업일 때만 적고 따로 읽는다 · 칸이 아직 없을 때(롤 창) ───────────────────────
  {
    await cleanup();
    const own = (who) => job(who, { accountMember: `${REQ}${who}`, appId: "crm", projectId: null, cwd: "/work/apps/crm", appServerOwn: true });
    const o1 = await st.insertAgentJob(own("alice"), ROOMY);
    const o0 = await st.insertAgentJob(job("plain"), ROOMY);
    chk("O1 표시 — 넣으면 true · 보통 작업은 false · 없는 id 는 false",
      (await st.agentJobAppServerOwn(o1.row.id)) === true && (await row(o1.row.id)).app_server_own === true
        && (await st.agentJobAppServerOwn(o0.row.id)) === false && (await row(o0.row.id)).app_server_own === false && (await st.agentJobAppServerOwn(2 ** 40)) === false);
    chk("O1b 행 읽기(COLS)는 그 칸을 싣지 않는다 — 롤 창에서 «없는 칸» 으로 깨지지 않게", !("app_server_own" in o1.row) && !("app_server_own" in (await st.getAgentJob(o1.row.id))),
      JSON.stringify(Object.keys(o1.row)));
    await cleanup();
    //  O2 칸이 아직 없을 때 — 표시 읽기는 false(던지지 않음) · 보통 접수 · 자리 주기 · 행 읽기는 그대로 · 표시를 단 접수만 «없는 칸». 끝나면 같은 DDL 로 되돌린다.
    await itemsPool.query(`ALTER TABLE org_agent_job DROP COLUMN IF EXISTS app_server_own`);
    try {
      const p0 = await st.insertAgentJob(job("roll"), ROOMY);
      const read = await st.agentJobAppServerOwn(p0.row.id);
      let ownInsert = null;
      try { await st.insertAgentJob(own("x"), ROOMY); } catch (e) { ownInsert = e; }
      const claimed = await st.claimAgentJobs(WIDE, mint);
      const again = await st.getAgentJob(p0.row.id);
      chk("O2 칸이 없을 때 — 표시 읽기 false · 보통 접수 · 자리 주기 · 행 읽기는 돈다 · 표시를 단 접수만 42703",
        read === false && claimed.some((g) => g.row.id === p0.row.id) && again?.id === p0.row.id && ownInsert?.code === "42703",
        JSON.stringify({ read, claimed: claimed.map((g) => g.row.id), again: again?.id, code: ownInsert?.code }));
    } finally {
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS app_server_own BOOLEAN NOT NULL DEFAULT false`);
    }
    await cleanup();
  }

  // ── TR. API 키 작업의 대화 기록(#5101) — 도는 API 키 작업만 적힌다 · 바이트 그대로 · 정리는 끝난 지 N일 지난 기록만(행은 남음) · 칸이 아직 없을 때(롤 창) ──
  {
    await cleanup();
    const CONV = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const bytes = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0x00, 0x01, 0x02]);   // 아무 바이트(저장소는 내용을 보지 않는다 — 풀어 보기는 서비스 몫)
    const keyRunning = async (who) => {
      const r = await st.insertAgentJob(job(who, { accountKind: "api_key", accountMember: null }), ROOMY);
      const c = (await claimAll()).find((x) => x.row.id === r.row.id);
      await st.bootAgentJob(r.row.id, c.row.boot_hash, "a".repeat(64));
      return r.row.id;
    };
    const k1 = await keyRunning("tr1");
    const s1 = await running("tr2");                                   // 구독 작업(도는 중)
    const q1 = (await st.insertAgentJob(job("tr3", { accountKind: "api_key", accountMember: null }), ROOMY)).row.id;   // 기다리는 API 키 작업
    chk("TR1 도는 API 키 작업만 적힌다 — 구독 작업 · 기다리는 작업은 false · 한 작업에 한 번만(두 번째 보고는 false · 첫 기록 그대로 — 격리 리뷰)",
      (await st.setAgentJobTranscript(k1, CONV, bytes, 123)) === true && (await st.setAgentJobTranscript(s1, CONV, bytes, 1)) === false
        && (await st.setAgentJobTranscript(q1, CONV, bytes, 1)) === false && (await st.agentJobTranscript(s1)) === null
        && (await st.setAgentJobTranscript(k1, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", Buffer.from("두 번째"), 7)) === false
        && (await st.agentJobTranscriptConv(k1)) === CONV && Buffer.compare((await st.agentJobTranscript(k1)).gz, bytes) === 0);
    //  #5082 도커 실행면 — 부르는 쪽이 o.subscription 을 실으면 도는 구독 작업도 적는다(그 실행면은 projects/ 를 작업마다 덮어 대화가 홈에 남지 않는다).
    //   기다리는 작업 · 두 번째 보고는 그대로 false.
    const s2 = await running("tr2b");
    const q2 = (await st.insertAgentJob(job("tr3b"), ROOMY)).row.id;   // 기다리는 구독 작업
    chk("TR1b 구독 작업은 o.subscription 일 때만 적힌다 — 도는 작업만 · 한 번만 · 실지 않으면 false(종전)",
      (await st.setAgentJobTranscript(s2, CONV, bytes, 9, { subscription: false })) === false
        && (await st.setAgentJobTranscript(s2, CONV, bytes, 9, { subscription: true })) === true && (await st.agentJobTranscriptConv(s2)) === CONV
        && (await st.setAgentJobTranscript(s2, CONV, Buffer.from("두 번째"), 7, { subscription: true })) === false
        && (await st.setAgentJobTranscript(q2, CONV, bytes, 9, { subscription: true })) === false);
    const got = await st.agentJobTranscript(k1);
    const r1 = await row(k1);
    chk("TR2 읽기 — 대화 id · 바이트 그대로 · 풀린 크기 칸 · 대화 id 만 읽기 · 없는 id 는 null",
      got?.conv === CONV && Buffer.compare(got.gz, bytes) === 0 && r1.transcript_bytes === 123 && (await st.agentJobTranscriptConv(k1)) === CONV
        && (await st.agentJobTranscriptConv(2 ** 40)) === null && (await st.agentJobTranscript(2 ** 40)) === null,
      JSON.stringify({ conv: got?.conv, bytes: r1.transcript_bytes }));
    chk("TR2b 행 읽기(COLS)는 기록 칸을 싣지 않는다 — 감시 · 목록이 큰 본문을 읽지 않게 · 롤 창에서 «없는 칸» 으로 깨지지 않게",
      !("transcript" in (await st.getAgentJob(k1))) && !("transcript_conv" in (await st.getAgentJob(k1))));
    await st.finishAgentJob(k1, { status: "done", error: null, from: ["running"] });
    chk("TR3 끝난 작업엔 더 적히지 않는다(늦은 보고) · 앞 기록은 그대로", (await st.setAgentJobTranscript(k1, CONV, Buffer.from("늦은 것"), 9)) === false
      && Buffer.compare((await st.agentJobTranscript(k1)).gz, bytes) === 0);
    //  정리 — 끝난 지 20일 · 3일 · 도는 중(기록 있음) 셋에 14일로.
    const k2 = await keyRunning("tr4");
    await st.setAgentJobTranscript(k2, CONV, bytes, 8);
    const k3 = await keyRunning("tr5");
    await st.setAgentJobTranscript(k3, CONV, bytes, 8);
    await st.finishAgentJob(k2, { status: "done", error: null, from: ["running"] });
    await itemsPool.query(`UPDATE org_agent_job SET ended_at = now() - interval '20 days' WHERE id=$1`, [k1]);
    await itemsPool.query(`UPDATE org_agent_job SET ended_at = now() - interval '3 days' WHERE id=$1`, [k2]);
    const cleared = await st.pruneAgentJobTranscripts(14);
    const after1 = await row(k1);
    chk("TR4 정리 — 끝난 지 14일 지난 기록만 비운다(세 칸 모두) · 행은 남는다 · 3일 된 것 · 도는 작업의 기록은 그대로",
      cleared === 1 && after1 && after1.transcript === null && after1.transcript_conv === null && after1.transcript_bytes === null
        && (await st.agentJobTranscript(k2)) !== null && (await st.agentJobTranscript(k3)) !== null,
      JSON.stringify({ cleared, row: !!after1, t: after1?.transcript }));
    const negative = await st.pruneAgentJobTranscripts(-1);
    const zero = await st.pruneAgentJobTranscripts(0);
    chk("TR4b 정리 — 음수 일수는 아무것도 안 한다 · 0(보관 안 함)은 끝난 작업의 기록을 모두 비운다(3일 된 것도) · 도는 작업의 기록은 그대로",
      negative === 0 && zero === 1 && (await st.agentJobTranscript(k2)) === null && (await st.agentJobTranscript(k3)) !== null,
      JSON.stringify({ negative, zero }));
    //  TR6 이어받을 대화가 있나(ai-runs/live.resumeTargetOf) — 작업 행의 대화 · 게이트웨이가 보관한 기록으로 판정한다(실제 DB · 격리 리뷰 «시험 없음»).
    const { resumeTargetOf } = await import(`${DIST}/ai-runs/live.js`);
    const CONV2 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const endWith = (id, conv) => st.finishAgentJob(id, { status: "done", error: null, conversationId: conv, from: ["running"] });
    const kOk = await keyRunning("tr6a"); await st.setAgentJobTranscript(kOk, CONV, bytes, 8); await endWith(kOk, CONV);
    const kNone = await keyRunning("tr6b"); await endWith(kNone, CONV);
    const kOther = await keyRunning("tr6c"); await st.setAgentJobTranscript(kOther, CONV2, bytes, 8); await endWith(kOther, CONV);
    const kSub = await running("tr6d"); await endWith(kSub, CONV);
    const kNoConv = await keyRunning("tr6e"); await endWith(kNoConv, null);
    const [tOk, tNone, tOther, tSub, tNoConv, tGone] = await Promise.all([kOk, kNone, kOther, kSub, kNoConv, 2 ** 40].map((id) => resumeTargetOf(id)));
    chk("TR6 이어받을 대화 — API 키 작업은 보관한 기록의 대화가 그 작업의 대화일 때만 · 구독 작업은 기록 없이 · 대화 없는 작업은 안 됨 · 없는 작업은 null",
      tOk?.resumable === true && tOk.conversation === CONV && tOk.projectId === 1 && tOk.why === null
        && tNone?.resumable === false && /transcript_keep_days/.test(String(tNone.why)) && tOther?.resumable === false
        && tSub?.resumable === true && tSub.conversation === CONV && tNoConv?.resumable === false && tNoConv.conversation === null && tGone === null,
      JSON.stringify({ tOk, tNone: tNone?.resumable, tOther: tOther?.resumable, tSub: tSub?.resumable, tNoConv: tNoConv?.resumable, tGone }));
    //  TR6b(#5082) 구독 작업의 기록 자리를 덮는 실행면(도커) — 구독 작업도 보관한 기록의 대화가 그 작업의 대화일 때만 잇는다(홈에 남지 않는다).
    //   실행면 판정은 o.subscriptionTranscripts 로 준다(이 시험 박스는 도커 실행면이 아니다 — 격리 리뷰 «도커 갈래를 시험이 못 본다»).
    const kSubKept = await running("tr6f"); await st.setAgentJobTranscript(kSubKept, CONV, bytes, 8, { subscription: true }); await endWith(kSubKept, CONV);
    const kSubOther = await running("tr6g"); await st.setAgentJobTranscript(kSubOther, CONV2, bytes, 8, { subscription: true }); await endWith(kSubOther, CONV);
    const dk = { subscriptionTranscripts: true };
    const [dSub, dKept, dOther, dKey, dKeyNone] = await Promise.all([kSub, kSubKept, kSubOther, kOk, kNone].map((id) => resumeTargetOf(id, dk)));
    const [hKept] = await Promise.all([kSubKept].map((id) => resumeTargetOf(id, { subscriptionTranscripts: false })));
    chk("TR6b 도커 실행면의 구독 작업 — 보관한 기록의 대화가 그 작업의 대화일 때만 · 기록 없음 · 다른 대화는 안 됨 / API 키 작업은 그대로 / 다른 실행면은 기록 없이",
      dSub?.resumable === false && /transcript_keep_days/.test(String(dSub.why)) && dKept?.resumable === true && dKept.conversation === CONV
        && dOther?.resumable === false && dKey?.resumable === true && dKeyNone?.resumable === false && hKept?.resumable === true,
      JSON.stringify({ dSub: dSub?.resumable, dKept: dKept?.resumable, dOther: dOther?.resumable, dKey: dKey?.resumable, dKeyNone: dKeyNone?.resumable, hKept: hKept?.resumable }));

    //  TR7 기록 받는 입구(POST /api/agent-jobs/:id/transcript) — 게이트웨이와 같은 꼴(전역 JSON 파서 1MB 뒤에 이 경로)로 띄워 진짜 요청으로 두드린다.
    const express = (await import("express")).default;
    const http = await import("node:http");
    const { registerAgentJobRoutes } = await import(`${DIST}/agent-jobs/routes.js`);
    const { TRANSCRIPT_GZ_MAX } = await import(`${DIST}/agent-jobs/plan.js`);
    const zlib = await import("node:zlib");
    const app = express();
    app.use(express.json({ limit: "1mb" }));
    registerAgentJobRoutes(app);
    const srv = await new Promise((res) => { const x = app.listen(0, "127.0.0.1", () => res(x)); });
    const port = srv.address().port;
    //  declare 를 주면 본문을 그만큼이라고 밝히고 일부만 보낸다(끝내지 않는다) — 입구가 본문을 읽기 전에 답하면 답이 오고, 본문을 기다리면 3초 뒤 «timeout».
    //  답이 안 오면 o.wait(기본 3초) 뒤 우리가 끊는다(«timeout») · 게이트웨이가 먼저 끊으면 «reset».
    const post = (id, o) => new Promise((resolve) => {
      const body = o.body ?? Buffer.alloc(0);
      let done = false;
      const fin = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
      const req = http.request({ host: "127.0.0.1", port: o.port ?? port, method: "POST", path: `/api/agent-jobs/${id}/transcript`, headers: {
        ...(o.secret ? { authorization: `Bearer ${o.secret}` } : {}), "content-type": o.type ?? "application/gzip",
        ...(o.conv ? { "x-lively-conversation": o.conv } : {}), "content-length": String(o.declare ?? body.length) } }, (res) => {
        let b = ""; res.setEncoding("utf8"); res.on("data", (c) => { b += c; });
        res.on("end", () => { req.destroy(); let j = null; try { j = JSON.parse(b); } catch { /* 글 */ } fin({ status: res.statusCode, json: j }); });
      });
      const timer = setTimeout(() => { fin({ status: "timeout" }); req.destroy(); }, o.wait ?? 3000);
      req.on("error", () => fin({ status: "reset" }));
      if (o.declare) req.write(body); else req.end(body);
    });
    const keyWith = async (who, accountKind = "api_key") => {
      const r = await st.insertAgentJob(job(who, accountKind === "api_key" ? { accountKind, accountMember: null } : {}), ROOMY);
      const c = (await claimAll()).find((x) => x.row.id === r.row.id);
      const cb = st.newJobSecret();
      await st.bootAgentJob(r.row.id, c.row.boot_hash, cb.hash);
      return { id: r.row.id, secret: cb.secret };
    };
    try {
      const a = await keyWith("tr7a"), sub7 = await keyWith("tr7b", "subscription"), big = await keyWith("tr7c"), js = await keyWith("tr7d"), fin = await keyWith("tr7e");
      const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ v: 1, cfg: "/x/cfg", files: [] })));
      const before = await post(a.id, { secret: "wrong-secret", body: Buffer.alloc(1024), declare: TRANSCRIPT_GZ_MAX });
      const noId = await post(2 ** 40, { secret: a.secret, body: Buffer.alloc(1024), declare: TRANSCRIPT_GZ_MAX });
      const subR = await post(sub7.id, { secret: sub7.secret, body: Buffer.alloc(1024), declare: TRANSCRIPT_GZ_MAX });
      const okR = await post(a.id, { secret: a.secret, body: gz, conv: CONV });
      const again = await post(a.id, { secret: a.secret, body: Buffer.alloc(1024), declare: TRANSCRIPT_GZ_MAX });
      const tooBig = await post(big.id, { secret: big.secret, body: Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.alloc(TRANSCRIPT_GZ_MAX)]), conv: CONV });
      const jsonR = await post(js.id, { secret: js.secret, type: "application/json", body: Buffer.from(JSON.stringify({ v: 1 })), conv: CONV });
      await st.finishAgentJob(fin.id, { status: "done", error: null, from: ["running"] });
      const endedR = await post(fin.id, { secret: fin.secret, body: gz, conv: CONV });
      const stored = await st.agentJobTranscript(a.id);
      chk("TR7 기록 받는 입구 — 비밀 틀림 · 없는 작업은 본문을 읽기 전에 401 · 구독 작업 · 이미 받은 작업은 본문 전에 200 stored:false · 정상은 stored:true(바이트 그대로)",
        before.status === 401 && noId.status === 401 && subR.status === 200 && subR.json?.stored === false
          && okR.status === 200 && okR.json?.stored === true && stored?.conv === CONV && Buffer.compare(stored.gz, gz) === 0
          && again.status === 200 && again.json?.stored === false,
        JSON.stringify({ before, noId, subR, okR, again }));
      chk("TR7b 상한(8MiB)을 넘는 본문 413 · JSON 본문(전역 파서가 읽음)은 400 · 끝난 작업 410 · 그 작업들엔 아무것도 안 적힘",
        tooBig.status === 413 && jsonR.status === 400 && endedR.status === 410
          && (await st.agentJobTranscript(big.id)) === null && (await st.agentJobTranscript(js.id)) === null && (await st.agentJobTranscript(fin.id)) === null,
        JSON.stringify({ tooBig: tooBig.status, jsonR, endedR }));
      //  TR7c 같은 작업의 보고가 겹치면(격리 리뷰 — 저장 전에 8MiB 를 N 개 겹쳐 메모리를 쥐게 하기) — 먼저 온 것이 본문을 받는 동안 둘째는 본문 전에
      //   200 stored:false · 먼저 것이 끊기면(연결 닫힘) 다시 받는다.
      const c7 = await keyWith("tr7f");
      const hold = post(c7.id, { secret: c7.secret, body: Buffer.alloc(1024), declare: TRANSCRIPT_GZ_MAX, wait: 4000 });   // 본문을 다 보내지 않고 쥔다(4초 뒤 끊음)
      await new Promise((r) => setTimeout(r, 1000));   // 먼저 것이 문을 지나 본문을 기다릴 때까지(느린 CI 를 넉넉히)
      const second = await post(c7.id, { secret: c7.secret, body: gz, conv: CONV });
      const held = await hold;
      await new Promise((r) => setTimeout(r, 300));
      const third = await post(c7.id, { secret: c7.secret, body: gz, conv: CONV });
      chk("TR7c 겹친 보고 — 먼저 것이 본문을 받는 동안 둘째는 200 stored:false(본문을 안 읽음) · 먼저 것이 끊긴 뒤엔 받는다(stored:true)",
        held.status === "timeout" && second.status === 200 && second.json?.stored === false && third.status === 200 && third.json?.stored === true
          && Buffer.compare((await st.agentJobTranscript(c7.id))?.gz ?? Buffer.alloc(0), gz) === 0,
        JSON.stringify({ held, second, third }));
      //  TR7d 문을 기다리는 사이 끊긴 보고(격리 리뷰 — 잡으면 close 가 이미 지나가 자리가 영영 남는다) — 문이 표를 읽는 동안 옆 연결이 표를 잠가 붙잡아 두고,
      //   그 사이 끊는다. 잠금이 풀려 문이 마저 돌아도 끊긴 요청은 자리를 잡지 않는다 → 다음 보고는 받는다.
      const d7 = await keyWith("tr7g");
      const locker = await itemsPool.connect();
      let dropped = null;
      try {
        await locker.query("BEGIN");
        await locker.query("LOCK TABLE org_agent_job IN ACCESS EXCLUSIVE MODE");
        dropped = await post(d7.id, { secret: d7.secret, body: Buffer.alloc(1024), declare: TRANSCRIPT_GZ_MAX, wait: 300 });
        await new Promise((r) => setTimeout(r, 200));
      } finally { await locker.query("COMMIT").catch(() => undefined); locker.release(); }
      await new Promise((r) => setTimeout(r, 500));   // 붙잡혔던 문이 마저 돈다
      const afterDrop = await post(d7.id, { secret: d7.secret, body: gz, conv: CONV });
      chk("TR7d 문을 기다리는 사이 끊긴 보고는 자리를 잡지 않는다 — 다음 보고는 받는다(stored:true)",
        dropped?.status === "timeout" && afterDrop.status === 200 && afterDrop.json?.stored === true, JSON.stringify({ dropped, afterDrop }));
      //  TR7e 멈춘 본문 — 본문 상한 시간(시험 0.5초 · 운영 120초)이 지나면 게이트웨이가 끊고 자리를 푼다 → 다음 보고는 받는다.
      const app2 = express();
      app2.use(express.json({ limit: "1mb" }));
      registerAgentJobRoutes(app2, { transcriptBodyMs: 500 });
      const srv2 = await new Promise((res) => { const x = app2.listen(0, "127.0.0.1", () => res(x)); });
      try {
        const e7 = await keyWith("tr7h");
        const t0 = Date.now();
        const stalled = await post(e7.id, { port: srv2.address().port, secret: e7.secret, body: Buffer.alloc(1024), declare: TRANSCRIPT_GZ_MAX, wait: 5000 });
        const ms = Date.now() - t0;
        const next = await post(e7.id, { port: srv2.address().port, secret: e7.secret, body: gz, conv: CONV });
        chk("TR7e 멈춘 본문은 상한 시간 뒤 게이트웨이가 끊는다(우리 5초 전에) · 자리를 풀어 다음 보고는 받는다",
          stalled.status === "reset" && ms < 3000 && next.status === 200 && next.json?.stored === true, JSON.stringify({ stalled, ms, next }));
        //  TR7f 느려도 오고 있으면 끊지 않는다(조각마다 다시 잰다 · 격리 리뷰) — 상한 0.5초에 0.2초마다 조각을 보내 1초 넘게 걸려도 받는다.
        const f7 = await keyWith("tr7i");
        const step = Math.ceil(gz.length / 7);
        const parts = [];
        for (let i = 0; i < gz.length; i += step) parts.push(gz.subarray(i, i + step));
        const t1 = Date.now();
        const slow = await new Promise((resolve) => {
          const req = http.request({ host: "127.0.0.1", port: srv2.address().port, method: "POST", path: `/api/agent-jobs/${f7.id}/transcript`,
            headers: { authorization: `Bearer ${f7.secret}`, "content-type": "application/gzip", "x-lvly-conversation": CONV, "content-length": String(gz.length) } }, (res) => {
            let b = ""; res.setEncoding("utf8"); res.on("data", (c) => { b += c; });
            res.on("end", () => { let j = null; try { j = JSON.parse(b); } catch { /* 글 */ } resolve({ status: res.statusCode, json: j }); });
          });
          req.on("error", (e) => resolve({ status: "reset", err: e.message }));
          let i = 0;
          const tick = () => { if (i < parts.length - 1) { req.write(parts[i++]); setTimeout(tick, 200); } else req.end(parts[i]); };
          tick();
        });
        const took = Date.now() - t1;
        chk("TR7f 느린 업로드(0.2초마다 조각 · 상한 0.5초)는 끊지 않는다 — 받는다(stored:true)",
          parts.length >= 5 && took > 800 && slow.status === 200 && slow.json?.stored === true, JSON.stringify({ parts: parts.length, took, slow }));
      } finally { await new Promise((r) => srv2.close(r)); }
    } finally { await new Promise((r) => srv.close(r)); }
    await cleanup();
    //  TR5 칸이 아직 없을 때(롤 창) — 적기 false · 읽기 null · 정리 0(던지지 않음) · 보통 접수 · 자리 주기 · 행 읽기 · 끝내기는 돈다. 끝나면 칸을 되돌린다(같은 DDL).
    await itemsPool.query(`ALTER TABLE org_agent_job DROP COLUMN IF EXISTS transcript, DROP COLUMN IF EXISTS transcript_conv, DROP COLUMN IF EXISTS transcript_bytes`);
    try {
      const k = await keyRunning("roll");
      const wrote = await st.setAgentJobTranscript(k, CONV, bytes, 8);
      const read = await st.agentJobTranscript(k), readConv = await st.agentJobTranscriptConv(k), pruned = await st.pruneAgentJobTranscripts(14);
      const fin = await st.finishAgentJob(k, { status: "done", error: null, from: ["running"] });
      chk("TR5 칸이 없을 때 — 적기 false · 읽기 null · 정리 0 · 접수 · 자리 주기 · 끝내기는 돈다",
        wrote === false && read === null && readConv === null && pruned === 0 && fin?.status === "done",
        JSON.stringify({ wrote, read, readConv, pruned, fin: fin?.status }));
    } finally {
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS transcript BYTEA`);
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS transcript_conv TEXT`);
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS transcript_bytes INT`);
    }
    await cleanup();
  }

  // ── I. 앱 판 지시(#5082) — 지시가 있을 때만 적고 따로 읽는다 · 칸이 아직 없을 때(롤 창) ──────────────────
  {
    await cleanup();
    const withInstr = (who, t) => job(who, { appId: "crm", projectId: null, cwd: "/work/apps/crm", appInstructions: t });
    const i1 = await st.insertAgentJob(withInstr("alice", "정책 표만 근거로 답한다"), ROOMY);
    const i0 = await st.insertAgentJob(job("plain"), ROOMY);
    const iEmpty = await st.insertAgentJob(withInstr("empty", ""), ROOMY);
    chk("AI1 앱 판 지시 — 넣은 글 그대로 읽힌다 · 보통 작업 · 빈 글 · 없는 id 는 null(빈 글은 칸에 적지도 않는다)",
      (await st.agentJobAppInstructions(i1.row.id)) === "정책 표만 근거로 답한다" && (await row(i1.row.id)).app_instructions === "정책 표만 근거로 답한다"
        && (await st.agentJobAppInstructions(i0.row.id)) === null && (await row(i0.row.id)).app_instructions === null
        && (await st.agentJobAppInstructions(iEmpty.row.id)) === null && (await row(iEmpty.row.id)).app_instructions === null
        && (await st.agentJobAppInstructions(2 ** 40)) === null);
    chk("AI1b 행 읽기(COLS)는 지시 칸을 싣지 않는다 — 롤 창에서 «없는 칸» 으로 깨지지 않게", !("app_instructions" in i1.row) && !("app_instructions" in (await st.getAgentJob(i1.row.id))),
      JSON.stringify(Object.keys(i1.row)));
    const both = await st.insertAgentJob(job("both", { accountMember: `${REQ}seat`, appId: "crm", projectId: null, cwd: "/work/apps/crm", sharedSeat: true, appInstructions: "공용 시트 지시" }), ROOMY);
    chk("AI1c 공용 시트 표시와 지시를 함께 넣어도 자리(값 번호)가 맞는다", (await st.agentJobSharedSeat(both.row.id)) === true && (await st.agentJobAppInstructions(both.row.id)) === "공용 시트 지시");
    await cleanup();
    await itemsPool.query(`ALTER TABLE org_agent_job DROP COLUMN IF EXISTS app_instructions`);
    try {
      const p0 = await st.insertAgentJob(job("roll"), ROOMY);
      const read = await st.agentJobAppInstructions(p0.row.id);
      let instrInsert = null;
      try { await st.insertAgentJob(withInstr("x", "지시"), ROOMY); } catch (e) { instrInsert = e; }
      const claimed = await st.claimAgentJobs(WIDE, mint);
      chk("AI2 칸이 없을 때 — 지시 읽기 null · 보통 접수 · 자리 주기는 돈다 · 지시를 실은 접수만 42703",
        read === null && claimed.some((g) => g.row.id === p0.row.id) && instrInsert?.code === "42703",
        JSON.stringify({ read, claimed: claimed.map((g) => g.row.id), code: instrInsert?.code }));
    } finally {
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS app_instructions TEXT`);
    }
    await cleanup();
  }

  // ── I2. «라이블리 MCP 만»(ai.mcp_only) — MCP 만 쓰는 작업일 때만 적고 따로 읽는다 · 칸이 아직 없을 때(롤 창) ──────────
  {
    await cleanup();
    const appJob = (who, extra = {}) => job(who, { appId: "crm", projectId: null, cwd: "/work/apps/crm", ...extra });
    const m1 = await st.insertAgentJob(appJob("alice", { mcpOnly: true }), ROOMY);
    const m0 = await st.insertAgentJob(job("plain"), ROOMY);
    chk("MO1 «MCP 만» — 넣은 값 그대로 읽힌다 · 보통 작업은 false(칸 기본값) · 없는 id 는 false",
      (await st.agentJobMcpOnly(m1.row.id)) === true && (await row(m1.row.id)).mcp_only === true
        && (await st.agentJobMcpOnly(m0.row.id)) === false && (await row(m0.row.id)).mcp_only === false
        && (await st.agentJobMcpOnly(2 ** 40)) === false);
    chk("MO1b 행 읽기(COLS)는 «MCP 만» 칸을 싣지 않는다 — 롤 창에서 «없는 칸» 으로 깨지지 않게", !("mcp_only" in m1.row) && !("mcp_only" in (await st.getAgentJob(m1.row.id))),
      JSON.stringify(Object.keys(m1.row)));
    const all = await st.insertAgentJob(job("all", { accountMember: `${REQ}seat`, appId: "crm", projectId: null, cwd: "/work/apps/crm", sharedSeat: true, appInstructions: "공용 시트 지시", mcpOnly: true }), ROOMY);
    chk("MO1c 공용 시트 표시 · 지시 · «MCP 만» 을 함께 넣어도 자리(값 번호)가 맞는다",
      (await st.agentJobSharedSeat(all.row.id)) === true && (await st.agentJobAppInstructions(all.row.id)) === "공용 시트 지시" && (await st.agentJobMcpOnly(all.row.id)) === true);
    await cleanup();
    await itemsPool.query(`ALTER TABLE org_agent_job DROP COLUMN IF EXISTS mcp_only`);
    try {
      const p0 = await st.insertAgentJob(job("roll"), ROOMY);
      const read = await st.agentJobMcpOnly(p0.row.id);
      let mcpInsert = null;
      try { await st.insertAgentJob(appJob("x", { mcpOnly: true }), ROOMY); } catch (e) { mcpInsert = e; }
      const claimed = await st.claimAgentJobs(WIDE, mint);
      chk("MO2 칸이 없을 때 — 읽기 false · 보통 접수 · 자리 주기는 돈다 · «MCP 만» 접수만 42703(내장 도구를 연 채 넣지 않는다)",
        read === false && claimed.some((g) => g.row.id === p0.row.id) && mcpInsert?.code === "42703",
        JSON.stringify({ read, claimed: claimed.map((g) => g.row.id), code: mcpInsert?.code }));
    } finally {
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS mcp_only BOOLEAN NOT NULL DEFAULT false`);
    }
    await cleanup();
  }

  // ── I3. 도구 허용 목록(ai.tools · 도구 허용 목록 사양 T30) — 목록이 있는 작업은 행에 남고 따로 읽는다 · 손상 · 칸이 아직 없을 때(롤 창) ──────────
  //  이게 틀리면: 판이 뜰 때 상한을 못 읽어 목록을 둔 작업이 앱 동의 전체를 쥔 토큰으로 돌거나(목록 유실), 손상된 칸이 «좁히지 않음» 으로 읽히거나,
  //  롤 창에서 목록 없는 작업까지 «없는 칸» 으로 막히거나, 목록을 둔 작업이 목록 없이 들어간다.
  {
    await cleanup();
    const appJob = (who, extra = {}) => job(who, { appId: "crm", projectId: null, cwd: "/work/apps/crm", ...extra });
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const listed = await st.insertAgentJob(appJob("alice", { toolAllowlist: ["store_sql", "knowledge_search"] }), ROOMY);
    const empty = await st.insertAgentJob(appJob("bob", { toolAllowlist: [] }), ROOMY);
    const none = await st.insertAgentJob(appJob("carol", { toolAllowlist: null }), ROOMY);
    const rd = {
      listed: await st.agentJobToolAllowlist(listed.row.id), empty: await st.agentJobToolAllowlist(empty.row.id), none: await st.agentJobToolAllowlist(none.row.id),
      rawListed: (await row(listed.row.id)).tool_allowlist, rawEmpty: (await row(empty.row.id)).tool_allowlist, rawNone: (await row(none.row.id)).tool_allowlist,
    };
    chk("TA1 T30 목록이 있는 작업 — 그 목록이 작업 행에 남고 읽기가 그대로 돌려준다 · 빈 목록은 빈 목록 · null 은 null",
      same(rd.listed, ["store_sql", "knowledge_search"]) && same(rd.rawListed, ["store_sql", "knowledge_search"])
        && same(rd.empty, []) && same(rd.rawEmpty, []) && rd.none === null && rd.rawNone === null,
      JSON.stringify(rd));
    const plain = await st.insertAgentJob(job("plain"), ROOMY);   // 목록 칸을 아예 주지 않은 종전 접수(옛 호출)
    chk("TA1b T30 목록 칸을 주지 않은 종전 접수도 null 로 읽힌다", (await st.agentJobToolAllowlist(plain.row.id)) === null && (await row(plain.row.id)).tool_allowlist === null);
    const odd = {};
    for (const id of [2 ** 40, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      try { odd[String(id)] = await st.agentJobToolAllowlist(id); } catch (e) { odd[String(id)] = `던짐: ${e?.message ?? e}`; }
    }
    chk("TA2 T30 없는 작업 id · 0 · 음수 · 정수가 아닌 id 는 null(던지지 않는다)", Object.values(odd).every((v) => v === null), JSON.stringify(odd));
    //  손상 — 칸의 값이 문자열 배열이 아니면 빈 목록(아무것도 허락하지 않음). 좁히지 않음(null)으로 읽히면 안 된다.
    const broken = {};
    for (const [i, bad] of ['"store_sql"', '{"answer":["store_sql"]}', "[1]", '["store_sql", 2]', '[["store_sql"]]', "[null]", "true", "3"].entries()) {
      const b = await st.insertAgentJob(appJob(`broken${i}`, { toolAllowlist: ["store_sql"] }), ROOMY);
      await itemsPool.query(`UPDATE org_agent_job SET tool_allowlist=$2::jsonb WHERE id=$1`, [b.row.id, bad]);
      try { broken[bad] = await st.agentJobToolAllowlist(b.row.id); } catch (e) { broken[bad] = `던짐: ${e?.message ?? e}`; }
    }
    chk("TA3 T30 칸의 값이 문자열 배열이 아니면(손상) 빈 목록으로 읽는다", Object.values(broken).every((v) => same(v, [])), JSON.stringify(broken));
    const all = await st.insertAgentJob(job("all", { accountMember: `${REQ}seat`, appId: "crm", projectId: null, cwd: "/work/apps/crm", sharedSeat: true,
      appInstructions: "공용 시트 지시", mcpOnly: true, toolAllowlist: ["knowledge_get"] }), ROOMY);
    chk("TA4 T30 공용 시트 표시 · 지시 · «MCP 만» · 목록을 함께 넣어도 각자 제자리에 남는다",
      (await st.agentJobSharedSeat(all.row.id)) === true && (await st.agentJobAppInstructions(all.row.id)) === "공용 시트 지시"
        && (await st.agentJobMcpOnly(all.row.id)) === true && same(await st.agentJobToolAllowlist(all.row.id), ["knowledge_get"]));
    await cleanup();
    //  롤 창 — 새 코드가 마이그레이션보다 먼저 받는 동안 작업 행에 목록 칸이 아직 없다.
    //  ⚠ 시험용 DB 전용 — 칸을 지웠다 되살리면 값은 NULL 로 돌아온다(목록이 실린 작업 행이 있는 DB 에서 돌리면 그 목록이 사라진다).
    await itemsPool.query(`ALTER TABLE org_agent_job DROP COLUMN IF EXISTS tool_allowlist`);
    try {
      let p0 = null, p0err = null;
      try { p0 = await st.insertAgentJob(appJob("roll", { toolAllowlist: null }), ROOMY); } catch (e) { p0err = e; }
      let pOld = null, pOldErr = null;
      try { pOld = await st.insertAgentJob(job("rollold"), ROOMY); } catch (e) { pOldErr = e; }
      let read = "읽지 않음";
      try { read = p0?.row ? await st.agentJobToolAllowlist(p0.row.id) : "접수 실패"; } catch (e) { read = `던짐: ${e?.message ?? e}`; }
      chk("TA5 T30 칸이 없을 때 — 목록 없는 작업의 접수는 종전처럼 되고(null · 칸을 안 준 옛 호출 모두) 읽기는 null",
        !!p0?.row && !!pOld?.row && read === null, JSON.stringify({ p0: !!p0?.row, p0err: p0err?.message, pOld: !!pOld?.row, pOldErr: pOldErr?.message, read }));
      const tries = {};
      for (const [what, list] of [["목록", ["store_sql"]], ["빈 목록", []]]) {
        const who = `rolllist${what === "목록" ? 1 : 0}`;
        let err = null;
        try { await st.insertAgentJob(appJob(who, { toolAllowlist: list }), ROOMY); } catch (e) { err = e; }
        const made = (await itemsPool.query(`SELECT count(*)::int AS n FROM org_agent_job WHERE requester=$1`, [`${REQ}${who}`])).rows[0].n;
        tries[what] = { code: err?.code ?? null, made };
      }
      chk("TA6 T30 칸이 없을 때 — 목록이 있는 작업(빈 목록 포함)의 접수는 «없는 칸»(42703)으로 실패하고 그 작업은 만들어지지 않는다",
        Object.values(tries).every((x) => x.code === "42703" && x.made === 0), JSON.stringify(tries));
      let claimed = [], claimErr = null;
      try { claimed = await st.claimAgentJobs(WIDE, mint); } catch (e) { claimErr = e; }
      chk("TA7 T30 칸이 없을 때 — 받은 목록 없는 작업은 종전처럼 자리를 받는다(무회귀)",
        !!p0?.row && claimed.some((g) => g.row.id === p0.row.id), JSON.stringify({ claimed: claimed.map((g) => g.row.id), err: claimErr?.message }));
    } finally {
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS tool_allowlist JSONB`);
    }
    await cleanup();
  }

  // ── I4. 생각 깊이(effort — 앱 AI 실행의 `claude -p --effort`) — 값을 준 작업만 행에 남고 따로 읽는다 · 손상 · 칸이 아직 없을 때(롤 창) ──────────
  //  이게 틀리면: 판이 뜰 때 깊이를 못 읽어 앱이 준 깊이가 기본 깊이로 바뀌거나, 손상된 칸이 말없이 기본 깊이로 읽히거나,
  //  롤 창에서 깊이 없는 작업까지 «없는 칸» 으로 막히거나, 깊이를 준 작업이 깊이 없이 들어간다.
  {
    await cleanup();
    const appJob = (who, extra = {}) => job(who, { appId: "crm", projectId: null, cwd: "/work/apps/crm", ...extra });
    const levels = ["low", "medium", "high", "xhigh", "max"];
    const made = {};
    for (const lv of levels) made[lv] = await st.insertAgentJob(appJob(`ef-${lv}`, { effort: lv }), ROOMY);
    const none = await st.insertAgentJob(appJob("ef-null", { effort: null }), ROOMY);
    const plain = await st.insertAgentJob(job("ef-plain"), ROOMY);   // effort 칸을 아예 주지 않은 종전 접수(옛 호출)
    const rd = {};
    for (const lv of levels) rd[lv] = [await st.agentJobEffort(made[lv].row.id), (await row(made[lv].row.id)).effort];
    chk("EF1 값을 준 작업 — 그 값이 작업 행에 남고 읽기가 그대로 돌려준다(다섯 값) · null · 칸을 주지 않은 종전 접수는 null",
      levels.every((lv) => rd[lv][0] === lv && rd[lv][1] === lv)
        && (await st.agentJobEffort(none.row.id)) === null && (await row(none.row.id)).effort === null
        && (await st.agentJobEffort(plain.row.id)) === null && (await row(plain.row.id)).effort === null,
      JSON.stringify(rd));
    chk("EF1b 행 읽기(COLS)는 effort 칸을 싣지 않는다 — 롤 창에서 «없는 칸» 으로 깨지지 않게",
      !("effort" in made.max.row) && !("effort" in (await st.getAgentJob(made.max.row.id))), JSON.stringify(Object.keys(made.max.row)));
    const odd = {};
    for (const id of [2 ** 40, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      try { odd[String(id)] = await st.agentJobEffort(id); } catch (e) { odd[String(id)] = `던짐: ${e?.message ?? e}`; }
    }
    chk("EF2 없는 작업 id · 0 · 음수 · 정수가 아닌 id 는 null(던지지 않는다)", Object.values(odd).every((v) => v === null), JSON.stringify(odd));
    const broken = {};
    for (const [i, bad] of ["ultra", "HIGH", " high", "", "--dangerously-skip-permissions"].entries()) {
      const b = await st.insertAgentJob(appJob(`ef-broken${i}`, { effort: "high" }), ROOMY);
      await itemsPool.query(`UPDATE org_agent_job SET effort=$2 WHERE id=$1`, [b.row.id, bad]);
      try { broken[JSON.stringify(bad)] = await st.agentJobEffort(b.row.id); } catch (e) { broken[JSON.stringify(bad)] = /effort/.test(String(e?.message)) ? "던짐" : `다른 오류: ${e?.message}`; }
    }
    chk("EF3 칸의 값이 다섯 값 밖이면(손상 · 이 판이 모르는 값) 던진다 — 기본 깊이(null)로 읽지 않는다", Object.values(broken).every((v) => v === "던짐"), JSON.stringify(broken));
    const all = await st.insertAgentJob(job("ef-all", { accountMember: `${REQ}seat`, appId: "crm", projectId: null, cwd: "/work/apps/crm", sharedSeat: true,
      appInstructions: "공용 시트 지시", mcpOnly: true, toolAllowlist: ["knowledge_get"], effort: "xhigh" }), ROOMY);
    const instrOnly = await st.insertAgentJob(appJob("ef-instr", { appInstructions: "지시만", effort: "low" }), ROOMY);
    chk("EF4 공용 시트 표시 · 지시 · «MCP 만» · 목록 · effort 를 함께 넣어도(값 번호가 이어져도) 각자 제자리에 남는다",
      (await st.agentJobSharedSeat(all.row.id)) === true && (await st.agentJobAppInstructions(all.row.id)) === "공용 시트 지시"
        && (await st.agentJobMcpOnly(all.row.id)) === true && JSON.stringify(await st.agentJobToolAllowlist(all.row.id)) === JSON.stringify(["knowledge_get"])
        && (await st.agentJobEffort(all.row.id)) === "xhigh"
        && (await st.agentJobAppInstructions(instrOnly.row.id)) === "지시만" && (await st.agentJobEffort(instrOnly.row.id)) === "low");
    await cleanup();
    //  롤 창 — 새 코드가 마이그레이션보다 먼저 받는 동안 작업 행에 effort 칸이 아직 없다.
    //  ⚠ 시험용 DB 전용 — 칸을 지웠다 되살리면 값은 NULL 로 돌아온다(깊이가 실린 작업 행이 있는 DB 에서 돌리면 그 값이 사라진다).
    await itemsPool.query(`ALTER TABLE org_agent_job DROP COLUMN IF EXISTS effort`);
    try {
      let p0 = null, p0err = null;
      try { p0 = await st.insertAgentJob(appJob("ef-roll", { effort: null }), ROOMY); } catch (e) { p0err = e; }
      let pOld = null, pOldErr = null;
      try { pOld = await st.insertAgentJob(job("ef-rollold"), ROOMY); } catch (e) { pOldErr = e; }
      let read = "읽지 않음";
      try { read = p0?.row ? await st.agentJobEffort(p0.row.id) : "접수 실패"; } catch (e) { read = `던짐: ${e?.message ?? e}`; }
      chk("EF5 칸이 없을 때 — 깊이 없는 작업의 접수는 종전처럼 되고(null · 칸을 안 준 옛 호출 모두) 읽기는 null",
        !!p0?.row && !!pOld?.row && read === null, JSON.stringify({ p0: !!p0?.row, p0err: p0err?.message, pOld: !!pOld?.row, pOldErr: pOldErr?.message, read }));
      let err = null;
      try { await st.insertAgentJob(appJob("ef-rollmax", { effort: "max" }), ROOMY); } catch (e) { err = e; }
      const madeRoll = (await itemsPool.query(`SELECT count(*)::int AS n FROM org_agent_job WHERE requester=$1`, [`${REQ}ef-rollmax`])).rows[0].n;
      chk("EF6 칸이 없을 때 — 깊이를 준 작업의 접수는 «없는 칸»(42703)으로 실패하고 그 작업은 만들어지지 않는다(기본 깊이로 들어가지 않는다)",
        err?.code === "42703" && madeRoll === 0, JSON.stringify({ code: err?.code, made: madeRoll }));
      let claimed = [], claimErr = null;
      try { claimed = await st.claimAgentJobs(WIDE, mint); } catch (e) { claimErr = e; }
      chk("EF7 칸이 없을 때 — 받은 깊이 없는 작업은 종전처럼 자리를 받는다(무회귀)",
        !!p0?.row && claimed.some((g) => g.row.id === p0.row.id), JSON.stringify({ claimed: claimed.map((g) => g.row.id), err: claimErr?.message }));
    } finally {
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS effort TEXT`);
    }
    await cleanup();
  }

  // ── I5. 도구 호출 단계(steps) — 도는 작업에만 따로 적고 따로 읽는다 · 실 jsonb · 칸이 아직 없을 때(롤 창) ──────────
  //  이게 틀리면: 끝난 작업의 단계가 뒤늦은 보고로 바뀌거나, 칸이 jsonb 로 받지 못하는 글에 박동 · 결과가 500 이 되거나,
  //  롤 창에서 작업 행의 모든 읽기 · 쓰기가 «없는 칸» 으로 깨져 그 사이 끝난 작업의 답이 사라진다(SHARED_SEAT_COL 머리말).
  {
    await cleanup();
    const { parseSteps } = await import(`${DIST}/agent-jobs/plan.js`);
    const { isDeepStrictEqual: same } = await import("node:util");
    const s1 = { id: "toolu_1", name: "mcp__lively__knowledge_search", input: "{\"q\":\"검색어\"}", started_at: "2026-11-02T08:00:00.000Z", ended_at: null, is_error: false };
    const id = await running("st");
    chk("ST1 아직 안 적은 작업의 단계는 null", (await st.agentJobSteps(id)) === null);
    const wrote = await st.setAgentJobSteps(id, [s1]);
    chk("ST2 도는 작업 — 적고 그대로 읽는다", wrote === true && same(await st.agentJobSteps(id), [s1]), JSON.stringify({ wrote, got: await st.agentJobSteps(id) }));
    chk("ST2b 행 읽기(COLS)는 단계 칸을 싣지 않는다 — 롤 창에서 «없는 칸» 으로 깨지지 않게 · 감시 · 자리 주기가 큰 칸을 읽지 않게",
      !("steps" in (await st.getAgentJob(id))), JSON.stringify(Object.keys(await st.getAgentJob(id))));
    const s2 = { ...s1, ended_at: "2026-11-02T08:00:01.250Z" };
    await st.tickAgentJob(id, { tail: "진행", conversationId: null });
    chk("ST3 박동은 단계를 건드리지 않는다", same(await st.agentJobSteps(id), [s1]));
    chk("ST4 다시 적으면 덮는다(판은 늘 전체를 보낸다)", (await st.setAgentJobSteps(id, [s2])) === true && same(await st.agentJobSteps(id), [s2]));
    const fin = await st.finishAgentJob(id, { status: "done", result: { text: "답" }, from: ["running"] });
    const late = await st.setAgentJobSteps(id, [s1]);
    chk("ST5 끝난 작업엔 적지 않는다 · 적힌 단계는 남는다", fin?.status === "done" && late === false && same(await st.agentJobSteps(id), [s2]), JSON.stringify({ late }));
    const q0 = await add("st-queued");
    chk("ST6 아직 안 도는 작업 · 없는 작업엔 적지 않는다", (await st.setAgentJobSteps(q0, [s1])) === false && (await st.setAgentJobSteps(2 ** 40, [s1])) === false);
    const odd = {};
    for (const x of [2 ** 40, 0, -1, 1.5, Number.NaN]) { try { odd[String(x)] = await st.agentJobSteps(x); } catch (e) { odd[String(x)] = `던짐: ${e?.message ?? e}`; } }
    chk("ST7 없는 작업 id · 0 · 음수 · 정수가 아닌 id 는 null(던지지 않는다)", Object.values(odd).every((v) => v === null), JSON.stringify(odd));
    const rough = await running("st-rough");
    const nasty = parseSteps([{ id: "x\u0000y", name: "도구\u0000", input: `${"\u{1F600}".repeat(79)}\ud83d`, started_at: s1.started_at, ended_at: "2026-11-02T17:00:02+09:00" }]);
    let roughErr = null;
    try { await st.setAgentJobSteps(rough, nasty); } catch (e) { roughErr = e; }
    const back = await st.agentJobSteps(rough);
    chk("ST8 판이 보낸 값(NUL · 잘린 대리쌍)도 parseSteps 를 지나면 jsonb 가 받는다 — 박동 · 결과가 500 이 되지 않게",
      roughErr === null && back?.[0]?.name === "도구" && back?.[0]?.id === "xy" && !/[\ud800-\udbff](?![\udc00-\udfff])/.test(back?.[0]?.input ?? "\ud800"), JSON.stringify({ err: roughErr?.message, back }));
    await cleanup();
    //  롤 창 — 새 코드가 마이그레이션보다 먼저 받는 동안 작업 행에 단계 칸이 아직 없다. 작업 한 건의 길(접수 → 자리 → 부트 → 박동 → 끝)을 다 지나 본다.
    //  ⚠ 시험용 DB 전용 — 칸을 지웠다 되살리면 값이 사라진다.
    await itemsPool.query(`ALTER TABLE org_agent_job DROP COLUMN IF EXISTS steps`);
    try {
      let rid = null, path = "접수 전";
      const steps = {};
      try {
        rid = await running("st-roll"); path = "부트까지";
        steps.tick = await st.tickAgentJob(rid, { tail: "진행", conversationId: null }); path = "박동까지";
        steps.write = await st.setAgentJobSteps(rid, [s1]);
        steps.read = await st.agentJobSteps(rid);
        steps.row = (await st.getAgentJob(rid))?.id === rid;
        steps.fin = (await st.finishAgentJob(rid, { status: "done", result: { text: "답" }, from: ["running"] }))?.status; path = "끝까지";
        steps.list = (await st.listAgentJobs({ requester: `${REQ}st-roll`, appId: null, status: null, limit: 5 })).length;
      } catch (e) { steps.err = `${e?.code ?? ""} ${e?.message ?? e}`; }
      chk("ST9 칸이 없을 때 — 접수 · 자리 주기 · 부트 · 박동 · 행 읽기 · 끝내기 · 목록이 종전처럼 돌고 · 적기는 false · 읽기는 null(답이 사라지지 않는다)",
        path === "끝까지" && steps.tick?.cancel === false && steps.write === false && steps.read === null && steps.row === true && steps.fin === "done" && steps.list === 1 && !steps.err,
        JSON.stringify({ path, ...steps }));
    } finally {
      await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS steps JSONB`);
    }
    await cleanup();
  }

  // ── J. 상한 고치기(관리자 도구 agent_job_limits_set) — 실제 DB 의 그 칸으로 ──────────────────
  {
    const caps = (await import(`${DIST}/capabilities/agent-jobs.js`)).agentJobCapabilities;
    const set = caps.find((c) => c.name === "agent_job_limits_set");
    const admin = { userId: `${REQ}admin`, email: "", scopes: ["admin"], projects: ["*"] };
    const ctx = { source: "pg-test" };
    const orig = (await itemsPool.query(`SELECT agent_job_policy FROM org_runtime_config WHERE id=1`)).rows[0];
    if (!orig) throw new Error("org_runtime_config 에 id=1 행이 없다(스키마 준비가 덜 됐다)");
    savedPolicy = orig.agent_job_policy;   // 끝나면 이 값으로 되돌린다(빈 DB 가 아닌 곳에서 돌려도 설정을 잃지 않게)
    await set.handler({ reset: true }, admin, ctx);
    const r1 = await set.handler({ max_running: 4 }, admin, ctx);
    const r2 = await set.handler({ max_queued: 7 }, admin, ctx);
    chk("J1 준 값만 바꾸고 이미 적힌 값은 남긴다", r1.policy.max_running === 4 && r2.workspace_setting.max_running === 4 && r2.workspace_setting.max_queued === 7,
      JSON.stringify(r2.workspace_setting));
    let rejected = null;
    try { await set.handler({ max_running_per_member: 9 }, admin, ctx); } catch (e) { rejected = e; }
    const stored = (await itemsPool.query(`SELECT agent_job_policy FROM org_runtime_config WHERE id=1`)).rows[0].agent_job_policy;
    //  jsonb 는 키 순서를 제 식으로 저장한다 — 칸별로 견준다.
    chk("J2 어긋난 조합(사람당 9 > 동시 4)은 400 으로 거절하고 저장값은 그대로",
      rejected?.status === 400 && Object.keys(stored).length === 2 && stored.max_running === 4 && stored.max_queued === 7,
      JSON.stringify({ status: rejected?.status, stored }));
    let ranged = null;
    try { await set.handler({ max_queued: 501 }, admin, ctx); } catch (e) { ranged = e; }
    chk("J3 범위 밖 값은 400", ranged?.status === 400);
    const r4 = await set.handler({ reset: true }, admin, ctx);
    chk("J4 reset 은 워크스페이스 값을 비운다", JSON.stringify(r4.workspace_setting) === "{}" && r4.source !== "db", JSON.stringify(r4.workspace_setting));
    //  #4828 보존 일수 — 기본 90 · 0(무기한)도 받는다 · 범위 밖(3651)은 400.
    const r5 = await set.handler({ keep_days: 0 }, admin, ctx);
    let tooLong = null;
    try { await set.handler({ keep_days: 3651 }, admin, ctx); } catch (e) { tooLong = e; }
    chk("J5 보존 일수(keep_days)를 고친다 — 기본 90 · 0(무기한)은 받고 3651 은 400",
      r4.policy.keep_days === 90 && r5.policy.keep_days === 0 && r5.workspace_setting.keep_days === 0 && tooLong?.status === 400,
      JSON.stringify({ before: r4.policy.keep_days, after: r5.workspace_setting, status: tooLong?.status }));
    //  J6 #5081 — 공용 시트 칸이 생기기 전에 동시 1 로 적어 둔 워크스페이스. 다른 칸을 고쳐도 «공용 시트 기본 5 > 동시 1» 로 거절하지 않고,
    //   읽을 때 동시 1 로 접는다. 공용 시트 칸을 직접 2 로 적으면 그때는 거절한다.
    await set.handler({ reset: true }, admin, ctx);
    await itemsPool.query(`UPDATE org_runtime_config SET agent_job_policy=$1::jsonb WHERE id=1`, [JSON.stringify({ max_running: 1, max_running_per_member: 1 })]);
    let j6err = null, r6 = null;
    try { r6 = await set.handler({ keep_days: 30 }, admin, ctx); } catch (e) { j6err = e; }
    let j6seat = null;
    try { await set.handler({ max_running_per_service_seat: 2 }, admin, ctx); } catch (e) { j6seat = e; }
    chk("J6 옛 설정(동시 1)에서 다른 칸 고치기는 된다 · 공용 시트 상한은 읽을 때 1 · 직접 2 로 적으면 400",
      j6err === null && r6?.workspace_setting.keep_days === 30 && r6?.policy.max_running_per_service_seat === 1 && j6seat?.status === 400,
      JSON.stringify({ err: j6err?.message, setting: r6?.workspace_setting, seat: r6?.policy.max_running_per_service_seat, status: j6seat?.status }));
    //  J7 #6830 — 매니지드의 동시 실행 수는 라이블리가 정한다. 틀리면: 고객이 AI 에게 시켜 우리 서버의 자리를 마음대로 늘리거나, «기본값으로» 한 번에 우리가 정해 둔 값이 사라진다.
    const boss = { ...admin, userId: "admin" }, tryset = async (i, who, op = false) => { try { return { r: await set.handler(i, who, op ? { ...ctx, operator: true } : ctx) }; } catch (e) { return { status: e.status, code: e.body?.code }; } };
    const now = async () => (await itemsPool.query(`SELECT agent_job_policy FROM org_runtime_config WHERE id=1`)).rows[0].agent_job_policy, same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
    await set.handler({ reset: true }, admin, ctx); const self = await tryset({ max_running: 6 }, boss), SEATS = { max_running: 8, max_running_per_member: 3, max_running_per_service_seat: 8 };
    const was = process.env.LIVELY_TENANT_HEADER_SECRET; process.env.LIVELY_TENANT_HEADER_SECRET = "pg-test";
    try {
      const op = await tryset(SEATS, boss, true), stored8 = await now();
      const no = [await tryset({ max_running: 20 }, admin), await tryset({ max_running: 20 }, boss), await tryset({ max_running_per_member: null }, admin), await tryset({ keep_days: 30, max_running_per_service_seat: 1 }, admin)], untouched = same(await now(), SEATS);
      const keep = await tryset({ keep_days: 30 }, admin), kept = await now(), back = await tryset({ reset: true }, admin), left = await now(), clear = await tryset({ max_running: null, max_running_per_member: null, max_running_per_service_seat: null }, boss, true);
      chk("J7 ★ 매니지드 — 계정 서버가 정하고, 워크스페이스 관리자는 세 칸 중 하나도 바꾸거나 비우지 못한다 — 운영 계정의 이름으로 만든 토큰으로도(함께 보낸 다른 칸도 저장하지 않는다)",
        self.r?.seats_by === "workspace" && op.r?.seats_by === "lively" && op.r.policy.max_running === 8 && same(stored8, SEATS) && no.every((x) => x.status === 403 && x.code === "seats_by_lively") && untouched, JSON.stringify({ op: op.status, no, stored8 }));
      chk("J8 ★ 매니지드 — 다른 칸은 고치고 되돌릴 수 있고, 그래도 라이블리가 정한 값은 남는다 · 계정 서버는 한 칸씩 비울 수 있다",
        !!keep.r && same(kept, { ...SEATS, keep_days: 30 }) && !!back.r && same(left, SEATS) && !!clear.r && same(await now(), {}), JSON.stringify({ kept, left, now: await now() }));
    } finally { if (was === undefined) delete process.env.LIVELY_TENANT_HEADER_SECRET; else process.env.LIVELY_TENANT_HEADER_SECRET = was; }
  }
} catch (e) {
  bad("예외", String((e && e.stack) || e));
} finally {
  await cleanup().catch(() => {});
  if (savedPolicy !== undefined) {
    await itemsPool.query(`UPDATE org_runtime_config SET agent_job_policy=$1::jsonb WHERE id=1`, [JSON.stringify(savedPolicy ?? {})]).catch(() => {});
  }
  await itemsPool.end().catch(() => {});
}

console.log(`agent-job store.pg-test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
