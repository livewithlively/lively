// 앱 AI 실행 행(org_app_ai_run) · 프록시 계측(org_app_llm_call) · 워크스페이스 설정 칸 — 읽고 쓰기만 한다 (#4488 앱 v2-9).
//  ⚠ 모든 조회는 요청 컨텍스트(RLS)의 테넌트로 좁혀진다. 상태를 바꾸는 쓰기는 «지금 상태가 이것일 때만» 조건을 단다(청/녹 두 슬롯 · 정비가 겹쳐도 한 번만).
import { dataStores } from "../db/data-stores.js";
import type pg from "pg";
import { itemsPool, withTx } from "../db/client.js";
import type { AiAccountSettings, AiRunStatus, Executor, ResumeLink, RunKind } from "./plan.js";
import type { Effort } from "../agent-jobs/runner.js";
import { AGENT_RECORD_APP_ID } from "../v6/record/enabled.js";
import type { RunAccountNote } from "./account.js";

export interface AiRunRow {
  id: number;
  status: AiRunStatus;
  app_id: string;
  requester: string;
  requester_kind: "member" | "app_server";
  source: string | null;
  job_name: string | null;
  kind: RunKind;
  account_kind: "api_key" | "subscription";
  account_member: string | null;
  executor: Executor;
  job_id: number | null;
  model: string | null;
  label: string | null;
  prompt: string;
  system_prompt: string | null;
  schema: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  error: string | null;
  session_note: string | null;
  proxy_token_hash: string | null;
  retries: number;
  input_tokens: number | null;
  output_tokens: number | null;
  created_at: Date;
  started_at: Date | null;
  ended_at: Date | null;
  updated_at: Date;
}

const COLS = `id, status, app_id, requester, requester_kind, source, job_name, kind, account_kind, account_member, executor, job_id, model, label, prompt,
  system_prompt, schema, result, error, session_note, proxy_token_hash, retries, input_tokens, output_tokens, created_at, started_at, ended_at, updated_at`;

const norm = (r: Record<string, unknown> | undefined): AiRunRow | null =>
  r ? ({ ...r, id: Number(r.id), job_id: r.job_id == null ? null : Number(r.job_id) } as unknown as AiRunRow) : null;

export interface NewAiRun {
  appId: string; requester: string; requesterKind: "member" | "app_server"; source: string | null; jobName: string | null;
  kind: RunKind; accountKind: "api_key" | "subscription"; accountMember: string | null; executor: Executor;
  model: string | null; label: string | null; prompt: string; systemPrompt: string | null; schema: Record<string, unknown> | null;
  /** 프록시 실행은 곧바로 running(기다리는 줄이 없다) · 작업 실행은 queued(작업 행이 자리를 받으면 running). */
  status: "queued" | "running";
  /**
   * #5081 공용 시트로 도는 실행 — 시트 계정(구독 주인)의 «내 실행» 이 아니다(service.isOwnRun). 필수다 — 접수하는 자리가 빠뜨리면 물은 사람의
   *  지시 · 답이 시트 계정에게 보인다. 실행 행에 남긴다(RUN_SHARED_SEAT_COL 머리말 — 작업 행이 없거나 지워져도 그대로 남게).
   */
  sharedSeat: boolean;
  /** #5101 이어받은 실행이면 그 줄(어느 실행 · 처음 실행 · 몇 번째 · 까닭) — 없으면(새 질문) 생략 · null. RUN_RESUME_COLS 머리말(롤 창). */
  resume?: ResumeLink | null;
  /** 하네스 생각 깊이(작업 컨테이너 실행만 — 실행에 쓰는 값은 작업 행의 것이고 이것은 기록) — 없으면 생략 · null. RUN_EFFORT_COL 머리말(롤 창). */
  effort?: Effort | null;
  /** #5827 이 실행의 에이전트(agent.key) — 앱 실행이면 생략 · null. RUN_RECORD_AGENT_COL 머리말(롤 창). */
  recordAgent?: string | null;
}

/** 실행 행 하나를 넣는 SQL(insertAiRun · insertResumedAiRun 이 같은 글을 쓴다). */
function insertRunSql(n: NewAiRun): { sql: string; args: unknown[] } {
  //  #5081 shared_seat 칸은 공용 시트 실행일 때만 적는다 — RUN_SHARED_SEAT_COL 머리말(롤 창에서 다른 실행의 접수가 «없는 칸» 으로 깨지지 않게).
  //  #5101 이어받기 칸 넷도 같은 까닭으로 이어받은 실행일 때만 적는다(RUN_RESUME_COLS 머리말). effort 칸도 값을 준 실행일 때만(RUN_EFFORT_COL 머리말).
  const shared = n.sharedSeat === true;
  const rs = n.resume ?? null;
  const effort = n.effort ?? null;
  const args: unknown[] = [n.status, n.appId, n.requester, n.requesterKind, n.source, n.jobName, n.kind, n.accountKind, n.accountMember, n.executor, n.model, n.label, n.prompt,
    n.systemPrompt, n.schema ? JSON.stringify(n.schema) : null, ...(rs ? [rs.of, rs.root, rs.depth, rs.reason] : [])];
  //  effort 의 자리 번호는 앞 값들 뒤다(이어받기 칸이 있으면 $20, 없으면 $16).
  if (effort != null) args.push(effort);
  const effortRef = effort != null ? `$${args.length}` : null;
  const recordAgent = typeof n.recordAgent === "string" && n.recordAgent ? n.recordAgent : null;
  if (recordAgent != null) args.push(recordAgent);
  const agentRef = recordAgent != null ? `$${args.length}` : null;
  const extraCols = `${shared ? `, ${RUN_SHARED_SEAT_COL}` : ""}${rs ? `, ${RUN_RESUME_COLS.join(", ")}` : ""}${effortRef ? `, ${RUN_EFFORT_COL}` : ""}${agentRef ? `, ${RUN_RECORD_AGENT_COL}` : ""}`;
  const extraVals = `${shared ? ", true" : ""}${rs ? ", $16, $17, $18, $19" : ""}${effortRef ? `, ${effortRef}` : ""}${agentRef ? `, ${agentRef}` : ""}`;
  return {
    sql: `INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, source, job_name, kind, account_kind, account_member, executor, model, label, prompt,
                                system_prompt, schema, started_at${extraCols})
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, CASE WHEN $1='running' THEN now() ELSE NULL END${extraVals}) RETURNING ${COLS}`,
    args,
  };
}

export async function insertAiRun(n: NewAiRun): Promise<AiRunRow> {
  const { sql, args } = insertRunSql(n);
  const r = await dataStores.agents(itemsPool).query(sql, args);
  return norm(r.rows[0])!;
}

/**
 * #5101 이어받기 칸(org_app_ai_run.resume_of · resume_root · resume_depth · resume_reason)도 COLS 에 넣지 않고 따로 읽는다 — RUN_SHARED_SEAT_COL 과
 *  같은 까닭(롤 창: 새 게이트웨이가 공용 DB 마이그레이션보다 먼저 받는다). 이어받은 실행을 넣을 때만 적고(insertAiRun), 읽을 때 칸이 아직 없으면(42703)
 *  «이어받은 실행이 아니다» 다 — 칸이 없으면 그 칸을 단 행도 없다. ★ 롤 창에 이어받기를 보내면 «없는 칸» 으로 접수가 실패한다 — 부르는 쪽
 *  (service.submitRun)이 503 으로 다시 보내라고 한다.
 */
export const RUN_RESUME_COLS = ["resume_of", "resume_root", "resume_depth", "resume_reason"] as const;
const isUndefinedColumn = (e: unknown): boolean => (e as { code?: string })?.code === "42703";

/** 이 실행이 이어받은 줄 — 새 질문(처음 실행)이면 null. */
export async function aiRunResumeLink(id: number): Promise<ResumeLink | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  try {
    const r = await itemsPool.query(`SELECT resume_of, resume_root, resume_depth, resume_reason FROM org_app_ai_run WHERE id=$1`, [id]);
    const x = r.rows[0];
    if (!x || x.resume_of == null) return null;
    return { of: Number(x.resume_of), root: Number(x.resume_root ?? x.resume_of), depth: Number(x.resume_depth ?? 1), reason: (x.resume_reason as string | null) ?? null };
  } catch (e) {
    if (isUndefinedColumn(e)) return null;   // 마이그레이션 전(머리말)
    throw e;
  }
}

/**
 * 한 질문(처음 실행)을 이어받은 수를 세는 조건 — 갈래까지 다 센다. 띄우지도 못한 시도(작업 실행인데 작업 행 없이 실패 — 대기열이 참 · 작업 컨테이너가
 *  없는 배포)는 뺀다 — 한 번도 돌지 않은 시도가 앱의 다시 묻기 몫을 깎지 않게(격리 리뷰). 아직 작업을 달기 전인 열린 시도는 센다(동시에 보내도 넘지 않게).
 */
const RESUME_COUNTED = `resume_root=$1 AND NOT (executor='job' AND job_id IS NULL AND status='failed')`;

/** 한 질문(처음 실행 rootId)을 이어받은 수(RESUME_COUNTED) — 접수 전 미리 보기(plan.resumeRefusal). 끝을 막는 것은 insertResumedAiRun 이다. */
export async function resumeCountOfRoot(rootId: number): Promise<number> {
  try {
    const r = await itemsPool.query(`SELECT count(*)::int AS n FROM org_app_ai_run WHERE ${RESUME_COUNTED}`, [rootId]);
    return Number(r.rows[0]?.n ?? 0);
  } catch (e) {
    if (isUndefinedColumn(e)) return 0;   // 마이그레이션 전 — 칸이 없으면 이어받은 실행도 없다
    throw e;
  }
}

/**
 * 이어받은 실행을 넣는다 — 그 질문(root)의 잠금 안에서 세고(RESUME_COUNTED) 상한 아래일 때만 넣는다. 같은 질문을 동시에 여럿 이어도 상한을 넘지 않는다
 *  (세고 → 넣기가 따로면 동시에 보낸 만큼 다 받는다 — 격리 리뷰 실측 8/8). 상한에 닿았으면 { limit: 센 수 }.
 *  ⚠ 칸이 아직 없으면(롤 창) 42703 을 그대로 던진다 — 부르는 쪽이 503 으로 바꾼다.
 */
export async function insertResumedAiRun(n: NewAiRun & { resume: ResumeLink }, maxResumes: number): Promise<{ row: AiRunRow } | { limit: number }> {
  return withTx(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('lvly-ai-resume:' || $1::text, 0))`, [String(n.resume.root)]);
    const counted = Number((await c.query(`SELECT count(*)::int AS n FROM org_app_ai_run WHERE ${RESUME_COUNTED}`, [n.resume.root])).rows[0]?.n ?? 0);
    if (counted >= maxResumes) return { limit: counted };
    const { sql, args } = insertRunSql(n);
    return { row: norm((await dataStores.agents(c).query(sql, args)).rows[0])! };
  });
}

export async function getAiRun(id: number): Promise<AiRunRow | null> {
  const r = await itemsPool.query(`SELECT ${COLS} FROM org_app_ai_run WHERE id=$1`, [id]);
  return norm(r.rows[0]);
}

/**
 * #5081 공용 시트 표시(org_app_ai_run.shared_seat)는 COLS 에 넣지 않고 따로 읽는다(aiRunSharedSeat · listAiRuns).
 *  ★ 매니지드 롤은 새 게이트웨이를 먼저 띄우고 공용 DB 마이그레이션을 맨 끝에 돌린다(agent-jobs/store.SHARED_SEAT_COL 머리말과 같은 까닭) —
 *   COLS 에 새 칸을 넣으면 그 몇 분 동안 모든 실행 행 읽기 · 쓰기(RETURNING)가 «없는 칸» 으로 깨진다. 칸이 아직 없으면(42703) false 다 —
 *   칸이 없으면 그 칸을 단 행도 있을 수 없으니 그 답이 맞다.
 *  표시를 실행 행에 두는 까닭: 작업 행(org_agent_job.shared_seat)만 보면 작업 행이 없는 실행(접수 중 대기열이 차 실패 · 작업 컨테이너가 없는 배포)과
 *   보존 정리(#4828 — 끝난 작업 행을 90일 뒤 지운다)를 지난 실행에서 표시가 사라져, 시트 계정이 남의 지시 · 답을 다시 본다(격리 리뷰).
 */
export const RUN_SHARED_SEAT_COL = "shared_seat";
export async function aiRunSharedSeat(id: number): Promise<boolean> {
  if (!Number.isSafeInteger(id) || id < 1) return false;
  try {
    const r = await itemsPool.query(`SELECT ${RUN_SHARED_SEAT_COL} AS shared FROM org_app_ai_run WHERE id=$1`, [id]);
    return r.rows[0]?.shared === true;
  } catch (e) {
    if ((e as { code?: string })?.code === "42703") return false;   // undefined_column — 마이그레이션 전(머리말)
    throw e;
  }
}

/**
 * 하네스 생각 깊이(org_app_ai_run.effort)도 COLS 에 넣지 않고 따로 읽는다(aiRunEffort · listAiRuns) — RUN_SHARED_SEAT_COL 과 같은 까닭(롤 창).
 *  값을 준 실행을 넣을 때만 적고(insertAiRun), 읽을 때 칸이 아직 없으면(42703) null 이다 — 칸이 없으면 그 칸을 단 행도 없다.
 *  ★ 롤 창에 effort 를 실은 실행을 넣으려 하면 «없는 칸» 으로 접수가 실패한다 — 부르는 쪽(service.submitRun)이 503 으로 다시 보내라고 한다
 *   (작업 행의 effort 와 같다 — 받은 깊이를 기록 없이 · 기본 깊이로 돌리지 않는다).
 *  이 칸은 보기 · 목록에 싣는 기록이다 — 하네스가 받는 값은 작업 행(agent-jobs/store.EFFORT_COL)에서 읽는다. 그래서 적힌 글을 그대로 돌려준다.
 */
export const RUN_EFFORT_COL = "effort";
/**
 * #5827 이 실행의 에이전트(org_app_ai_run.record_agent)도 COLS 에 넣지 않는다 — RUN_EFFORT_COL 과 같은 까닭(롤 창). 에이전트 실행을 넣을 때만 적고,
 *  읽는 쪽(v6/record/agent-run.runsOfAgent)은 칸이 아직 없으면(42703) 옛 실행만 본다. ★ 롤 창에 에이전트 실행을 넣으려 하면 «없는 칸» 으로 접수가 실패한다
 *  — 부르는 쪽(service.submitRun)이 503 으로 다시 보내라고 한다(누구의 실행인지 적지 않은 채 돌리지 않는다).
 */
export const RUN_RECORD_AGENT_COL = "record_agent";
export async function aiRunEffort(id: number): Promise<string | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  try {
    const r = await itemsPool.query(`SELECT ${RUN_EFFORT_COL} AS e FROM org_app_ai_run WHERE id=$1`, [id]);
    const e = r.rows[0]?.e;
    return typeof e === "string" && e !== "" ? e : null;
  } catch (e) {
    if (isUndefinedColumn(e)) return null;   // 마이그레이션 전(머리말)
    throw e;
  }
}

/**
 * #6745 정한 차례대로 고른 계정의 기록(org_app_ai_run.account_note) — COLS 에 넣지 않고 따로 읽고 쓴다(RUN_SHARED_SEAT_COL 과 같은 까닭).
 *  칸이 아직 없으면(롤 창) 적지 않는다 — 그 실행은 고른 계정 하나로 끝난다(막혀도 다음 계정으로 옮기지 않는다).
 */
export async function aiRunAccountNote(id: number): Promise<RunAccountNote | null> {
  try { return ((await itemsPool.query(`SELECT account_note FROM org_app_ai_run WHERE id=$1`, [id])).rows[0]?.account_note as RunAccountNote | null | undefined) ?? null; }
  catch (e) { if (isUndefinedColumn(e)) return null; throw e; }
}
export async function setAiRunAccountNote(id: number, note: RunAccountNote): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_app_ai_run SET account_note=$2::jsonb WHERE id=$1`, [id, JSON.stringify(note)]).catch((e) => { if (!isUndefinedColumn(e)) throw e; });
}
/**
 * 계정이 막혀 끝난 작업에서 다음 계정으로 옮긴다 — 가리키던 작업을 비우고 계정을 바꿔 적는다. 열린 실행이 아직 그 작업을 가리킬 때 한 번만 된다(두 프로세스가 함께 봐도 하나만 새 작업을 보낸다).
 */
export async function moveAiRunAccount(id: number, fromJob: number, to: { accountKind: "api_key" | "subscription"; accountMember: string | null; sharedSeat: boolean; note: RunAccountNote }): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_app_ai_run SET job_id=NULL, account_kind=$3, account_member=$4, ${RUN_SHARED_SEAT_COL}=$5, account_note=$6::jsonb, updated_at=now()
      WHERE id=$1 AND job_id=$2 AND status IN ('queued','running') RETURNING id`, [id, fromJob, to.accountKind, to.accountMember, to.sharedSeat, JSON.stringify(to.note)]);
  return (r.rowCount ?? 0) > 0;
}
/** 오늘(UTC) 이 앱이 빌린 계정(보낸 사람의 홈이 아닌 자리에서 토큰만 빌린 로그인)으로 쓴 토큰 — appServerOwnTokensToday 와 같은 셈이다. */
export async function lentTokensToday(appId: string): Promise<number> {
  try {
    const r = await itemsPool.query(
      `SELECT COALESCE(sum(COALESCE(input_tokens, 0)::bigint + COALESCE(output_tokens, 0)::bigint), 0)::bigint AS n
         FROM org_app_ai_run
        WHERE app_id=$1 AND account_kind='subscription' AND ${RUN_SHARED_SEAT_COL} AND account_note IS NOT NULL
          AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`, [appId]);
    return Number(r.rows[0]?.n ?? 0);
  } catch (e) { if (isUndefinedColumn(e)) return 0; throw e; }
}

/** 프록시 토큰(sha256) → 열린 실행 행. 끝난 실행의 토큰은 없는 토큰이다. */
export async function getAiRunByToken(tokenHash: string): Promise<AiRunRow | null> {
  const r = await itemsPool.query(`SELECT ${COLS} FROM org_app_ai_run WHERE proxy_token_hash=$1 AND status IN ('queued','running')`, [tokenHash]);
  return norm(r.rows[0]);
}

/** 작업 행 id → 실행 행(한 작업엔 실행 하나 — 재시도 작업은 job_id 를 갈아 끼운다). */
export async function getAiRunByJob(jobId: number): Promise<AiRunRow | null> {
  const r = await itemsPool.query(`SELECT ${COLS} FROM org_app_ai_run WHERE job_id=$1 ORDER BY id DESC LIMIT 1`, [jobId]);
  return norm(r.rows[0]);
}

export async function setAiRunJob(id: number, jobId: number): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_app_ai_run SET job_id=$2, updated_at=now() WHERE id=$1`, [id, jobId]);
}

export async function setAiRunProxyToken(id: number, tokenHash: string | null): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_app_ai_run SET proxy_token_hash=$2, updated_at=now() WHERE id=$1`, [id, tokenHash]);
}

/** 작업 행에서 읽은 상태를 반영한다(queued ↔ running 사이만 · 끝난 행은 건드리지 않는다). */
export async function markAiRunRunning(id: number): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_app_ai_run SET status='running', started_at=COALESCE(started_at, now()), updated_at=now() WHERE id=$1 AND status='queued'`, [id]);
}

/** «형식에 맞게 다시» — 재시도 작업 행으로 갈아 끼우고 횟수를 센다(열린 실행만). */
export async function retryAiRun(id: number, newJobId: number | null): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_app_ai_run SET job_id=$2, retries=retries+1, updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING id`, [id, newJobId]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * #6667 이 손잡이가 가리키는 대화 실행(org_app_ai_run.agent_run · 없으면 null). COLS 에 넣지 않고 따로 읽는다 — RUN_SHARED_SEAT_COL 과 같은 까닭(롤 창: 칸이 없으면 그 칸을 단 행도 없다).
 */
export async function aiRunAgentRun(id: number): Promise<number | null> {
  try { const v = (await itemsPool.query(`SELECT agent_run FROM org_app_ai_run WHERE id=$1`, [id])).rows[0]?.agent_run; return v == null ? null : Number(v); }
  catch (e) { if (isUndefinedColumn(e)) return null; throw e; }
}
/** 그 대화 실행을 가리키는 손잡이(없으면 null — 대화 · 정기 업무에는 손잡이가 없다). */
export async function aiRunOfAgentRun(agentRun: number): Promise<AiRunRow | null> {
  if (!Number.isSafeInteger(agentRun) || agentRun < 1) return null;
  try { return norm((await itemsPool.query(`SELECT ${COLS} FROM org_app_ai_run WHERE agent_run=$1`, [agentRun])).rows[0]); }
  catch (e) { if (isUndefinedColumn(e)) return null; throw e; }
}
/** 손잡이를 실행에 잇는다 — from 이 null 이면 처음(번호가 비어 있을 때만), 아니면 «형식에 맞게 다시» 로 갈아 끼우기(횟수를 센다). 이미 끝났거나 남이 먼저 바꿨으면 false. */
export async function setAiRunAgentRun(id: number, agentRun: number, from: number | null): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_app_ai_run SET agent_run=$2, retries=retries + CASE WHEN $3::bigint IS NULL THEN 0 ELSE 1 END, updated_at=now()
      WHERE id=$1 AND status IN ('queued','running') AND agent_run IS NOT DISTINCT FROM $3::bigint RETURNING id`, [id, agentRun, from]);
  return (r.rowCount ?? 0) > 0;
}

export interface FinishAiRun {
  status: "done" | "failed" | "canceled";
  result: Record<string, unknown> | null;
  error: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** 프록시 실행의 «형식에 맞게 다시» 횟수 — 작업 실행은 retryAiRun 이 센다. */
  retries?: number | null;
  /** 이 작업의 결과로 끝낸다 — 그 사이 다른 작업으로 옮겨 갔으면 끝내지 않는다. */
  job?: number;
}
/** 한 번만 끝난다 — 열린 실행일 때만. 끝낸 행을 돌려준다(이미 끝났거나 다른 작업으로 옮겨 갔으면 null). */
export async function finishAiRun(id: number, f: FinishAiRun): Promise<AiRunRow | null> {
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_app_ai_run SET status=$2, result=$3::jsonb, error=$4, input_tokens=COALESCE($5, input_tokens), output_tokens=COALESCE($6, output_tokens),
            retries=COALESCE($7, retries), ended_at=now(), updated_at=now()
      WHERE id=$1 AND status IN ('queued','running') AND ($8::bigint IS NULL OR job_id=$8) RETURNING ${COLS}`,
    [id, f.status, f.result ? JSON.stringify(f.result) : null, f.error, f.inputTokens ?? null, f.outputTokens ?? null, f.retries ?? null, f.job ?? null]);
  return norm(r.rows[0]);
}

/** 작업 컨테이너 · 에이전트에 붙은 열린 실행(정비가 본다). */
export async function openJobRuns(limit = 500): Promise<AiRunRow[]> {
  const r = await itemsPool.query(`SELECT ${COLS} FROM org_app_ai_run WHERE status IN ('queued','running') AND executor IN ('job','agent') ORDER BY id LIMIT $1`, [limit]);
  return r.rows.map((x) => norm(x)!);
}

/** 프록시 실행이 오래 열려 있다(게이트웨이가 죽어 끝맺음을 못 한 것) — 정비가 끝낸다. */
export async function staleProxyRuns(olderThanSec: number, limit = 200): Promise<AiRunRow[]> {
  const r = await itemsPool.query(
    `SELECT ${COLS} FROM org_app_ai_run WHERE status IN ('queued','running') AND executor='proxy' AND started_at < now() - make_interval(secs => $1) ORDER BY id LIMIT $2`,
    [olderThanSec, limit]);
  return r.rows.map((x) => norm(x)!);
}

/** 이 사람이 지금 열어 둔 실행 수(사람당 동시 상한). */
export async function openRunCountOf(requester: string): Promise<number> {
  const r = await itemsPool.query(`SELECT count(*)::int AS n FROM org_app_ai_run WHERE requester=$1 AND status IN ('queued','running')`, [requester]);
  return Number(r.rows[0]?.n ?? 0);
}

export interface AiRunListFilter { appId: string | null; requester: string | null; status: string | null; limit: number }
/**
 * shared_seat = 공용 시트로 돈 실행인가(#5081 — 실행 행의 표시 · RUN_SHARED_SEAT_COL). 내 실행 판정(service.isOwnRun)이 쓴다.
 *  effort = 그 실행에 준 하네스 생각 깊이(RUN_EFFORT_COL · 없으면 null) — 목록이 model 옆에 싣는다.
 */
export type AiRunSummaryRow = Omit<AiRunRow, "prompt" | "result" | "schema" | "system_prompt" | "proxy_token_hash"> & { prompt_preview: string; has_result: boolean; shared_seat: boolean; effort: string | null; /** 정한 차례대로 고른 계정인가(#6745 account_note). */ picked: boolean };
/**
 * 실행 목록 — requester 를 주면 «내 실행»(보낸 것 + 내 구독으로 도는 것 · 공용 시트로 돈 실행은 빼고 — service.isOwnRun 과 한 뜻).
 *  #5081 공용 시트 표시와 effort 는 실행 행의 칸이다(RUN_SHARED_SEAT_COL · RUN_EFFORT_COL). 칸이 아직 없으면(롤 창) 새 칸부터 하나씩 빼고 다시 읽는다 —
 *   먼저 effort(가장 새 칸)만 빼고, 그래도 없으면 공용 시트 표시까지 뺀다(false). 칸이 없으면 그 칸을 단 실행도 없으니 빈 값이 맞다.
 *   ⚠ 한 번에 둘 다 빼지 않는다 — 공용 시트 칸이 있는데 effort 칸 하나 때문에 표시를 false 로 읽으면 시트 계정의 «내 실행» 에 남의 실행이 섞인다.
 */
export async function listAiRuns(f: AiRunListFilter): Promise<AiRunSummaryRow[]> {
  const sql = (seat: string, effort: string, picked: string): string =>
    `SELECT * FROM (
       SELECT r.id, r.status, r.app_id, r.requester, r.requester_kind, r.source, r.job_name, r.kind, r.account_kind, r.account_member, r.executor, r.job_id, r.model,
              r.label, left(regexp_replace(r.prompt, '\\s+', ' ', 'g'), 200) AS prompt_preview, (r.result IS NOT NULL) AS has_result, r.error, r.session_note, r.retries,
              r.input_tokens, r.output_tokens, r.created_at, r.started_at, r.ended_at, r.updated_at, ${seat} AS shared_seat, ${effort} AS effort, ${picked} AS picked
         FROM org_app_ai_run r
        WHERE ($1::text IS NULL OR r.app_id=$1) AND ($3::text IS NULL OR r.status=$3)
     ) x
      WHERE ($2::text IS NULL OR requester=$2 OR (account_kind='subscription' AND account_member=$2 AND NOT shared_seat))
      ORDER BY id DESC LIMIT $4`;
  const args = [f.appId, f.requester, f.status, f.limit];
  const shapes: ReadonlyArray<readonly [string, string, string]> = [
    [`r.${RUN_SHARED_SEAT_COL}`, `r.${RUN_EFFORT_COL}`, "(r.account_note IS NOT NULL)"], [`r.${RUN_SHARED_SEAT_COL}`, `r.${RUN_EFFORT_COL}`, "false"], [`r.${RUN_SHARED_SEAT_COL}`, "NULL::text", "false"], ["false", "NULL::text", "false"],
  ];
  const read = (i: number): Promise<pg.QueryResult> => itemsPool.query(sql(...shapes[i]!), args).catch((e) => {
    if (isUndefinedColumn(e) && i + 1 < shapes.length) return read(i + 1);   // undefined_column — 마이그레이션 전(머리말)
    throw e;
  });
  const r = await read(0);
  return r.rows.map((x) => ({
    ...x, id: Number(x.id), job_id: x.job_id == null ? null : Number(x.job_id), shared_seat: x.shared_seat === true, picked: x.picked === true,
    effort: typeof x.effort === "string" && x.effort !== "" ? x.effort : null,
  } as unknown as AiRunSummaryRow));
}

/** 이 앱이 만든 대화(이어받기용) — 끝난 작업 실행 중 대화 id 가 남은 것(작업 행 join). */
export async function appConversations(appId: string, requester: string, limit = 20): Promise<Array<{ run_id: number; job_id: number; conversation_id: string; label: string | null; ended_at: Date | null }>> {
  const r = await itemsPool.query(
    `SELECT r.id AS run_id, j.id AS job_id, j.conversation_id, r.label, r.ended_at
       FROM org_app_ai_run r JOIN org_agent_job j ON j.id = r.job_id
      WHERE r.app_id=$1 AND r.requester=$2 AND r.status='done' AND j.conversation_id IS NOT NULL
      ORDER BY r.id DESC LIMIT $3`, [appId, requester, limit]);
  return r.rows.map((x) => ({ run_id: Number(x.run_id), job_id: Number(x.job_id), conversation_id: String(x.conversation_id), label: (x.label as string | null) ?? null, ended_at: (x.ended_at as Date | null) ?? null }));
}

// ── 프록시 계측 ──
export interface NewLlmCall {
  appId: string; runId: number | null; caller: "run" | "run_token" | "app_server"; member: string | null; model: string | null; path: string; stream: boolean;
  status: number | null; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; durationMs: number | null; error: string | null;
  /** #6667 대화 실행이 부른 호출이면 그 실행(org_agent_run.id). 칸은 값이 있을 때만 적는다(롤 창 — 대화 실행은 이관 뒤에만 생긴다). */
  agentRun?: number;
}
export async function insertLlmCall(c: NewLlmCall): Promise<void> {
  const own = c.agentRun != null;
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_app_llm_call(app_id, run_id, caller, member, model, path, stream, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, duration_ms, error${own ? ", agent_run" : ""})
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14${own ? ",$15" : ""})`,
    [c.appId, c.runId, c.caller, c.member, c.model, c.path.slice(0, 200), c.stream, c.status, c.inputTokens, c.outputTokens, c.cacheReadTokens, c.cacheWriteTokens, c.durationMs, c.error ? c.error.slice(0, 600) : null, ...(own ? [c.agentRun] : [])]);
}

/** 오늘(UTC) 이 앱이 프록시로 쓴 토큰(입력 + 출력 + 캐시 읽기·쓰기). */
export async function tokensUsedTodayByApp(appId: string): Promise<number> {
  const r = await itemsPool.query(
    `SELECT COALESCE(sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens), 0)::bigint AS n
       FROM org_app_llm_call WHERE app_id=$1 AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`, [appId]);
  return Number(r.rows[0]?.n ?? 0);
}
/**
 * 오늘(UTC) 앱 서버가 본인 구독으로 보낸 실행이 쓴 토큰(#1639 · plan.isAppServerOwn · 공용 시트로 돈 실행은 뺀다) — 구독 작업은 프록시를 지나지 않아 org_app_llm_call 에
 *  안 남는다. 실행 행의 입력 + 출력 칸만 센다 — 캐시 토큰(result.usage 안) · 도는 중인 실행 · 보고 없이 끝난 실행(시간 초과 · 취소)은 안 들어가 프록시 합(네 종류)보다 적게
 *  센다. 구독은 워크스페이스 돈이 아니라서 앱이 뒤에서 쓰는 양의 바깥 끝만 잡는다.
 */
export async function appServerOwnTokensToday(appId: string): Promise<number> {
  const r = await itemsPool.query(
    `SELECT COALESCE(sum(COALESCE(input_tokens, 0)::bigint + COALESCE(output_tokens, 0)::bigint), 0)::bigint AS n
       FROM org_app_ai_run
      WHERE app_id=$1 AND requester_kind='app_server' AND account_kind='subscription' AND account_member=requester AND NOT shared_seat
        AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`, [appId]);
  return Number(r.rows[0]?.n ?? 0);
}

/**
 * 오늘(UTC) 이 앱이 부른 등록 에이전트가 쓴 토큰(#6667) — 모델 호출은 「에이전트」 앱의 몫으로 적힌다. 부른 앱의 하루 상한에도 들게 손잡이가 가리키는 실행의 호출을 더한다.
 *  구독으로 돈 실행은 프록시를 지나지 않아 손잡이에 남은 입력 + 출력으로 센다(끝난 것만). 다시 맡긴 실행은 마지막 것만 센다.
 */
export async function agentTokensToday(appId: string): Promise<number> {
  const today = `date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;
  try {
    const r = await itemsPool.query(
      `SELECT COALESCE(sum(GREATEST(COALESCE(r.input_tokens, 0)::bigint + COALESCE(r.output_tokens, 0)::bigint, COALESCE(c.n, 0))), 0)::bigint AS n
         FROM org_app_ai_run r
         LEFT JOIN (SELECT agent_run, sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens)::bigint AS n FROM org_app_llm_call
                     WHERE app_id=$2 AND agent_run IS NOT NULL AND created_at >= ${today} GROUP BY agent_run) c ON c.agent_run = r.agent_run
        WHERE r.app_id=$1 AND r.executor='agent' AND r.created_at >= ${today}`, [appId, AGENT_RECORD_APP_ID]);
    return Number(r.rows[0]?.n ?? 0);
  } catch (e) { if (isUndefinedColumn(e)) return 0; throw e; }   // 배포 중 — 칸이 없으면 손잡이도 없다
}

// ── 워크스페이스 설정 칸(org_runtime_config.app_ai_policy · app_ai_account) — 관리 도구만 쓴다(agent_job_policy 와 같은 꼴). 읽기 실패는 던진다. ──
export async function aiRunPolicyRow(): Promise<Record<string, unknown>> {
  const r = await itemsPool.query(`SELECT app_ai_policy FROM org_runtime_config WHERE id=1`);
  const row = r.rows[0]?.app_ai_policy;
  return row && typeof row === "object" && !Array.isArray(row) ? row as Record<string, unknown> : {};
}
export async function writeAiRunPolicyRow(next: Record<string, number>): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_runtime_config SET app_ai_policy=$1::jsonb WHERE id=1`, [JSON.stringify(next)]);
}
export async function aiAccountRow(): Promise<unknown> {
  const r = await itemsPool.query(`SELECT app_ai_account FROM org_runtime_config WHERE id=1`);
  return r.rows[0]?.app_ai_account ?? {};
}
/** 시험 준비용 — 칸을 통째로 덮는다. 제품 코드는 updateAiAccountRow 로 고친다(읽고 → 쓰기 사이를 잠근다). */
export async function writeAiAccountRow(next: unknown): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_runtime_config SET app_ai_account=$1::jsonb WHERE id=1`, [JSON.stringify(next ?? {})]);
}
/**
 * 설정 칸을 읽고 고쳐 쓴다 — 한 트랜잭션 · 행 잠금(FOR UPDATE)으로(#5081). 실행 계정 설정과 공용 시트 지정(관리자 승인 · 본인 동의)은 다른 사람이
 *  같은 칸을 거의 같이 고친다 — 읽고 → 쓰기 사이가 열려 있으면 한쪽 동의가 조용히 사라진다.
 *  fn 은 읽은 값과 그 트랜잭션(c — 감사를 audit(…, c) 로 같은 트랜잭션에 넣는다)을 받아 쓸 값을 돌려준다. next 가 null 이면 쓰지 않는다(바뀐 것 없음).
 *  ⚠ next 가 null 도 객체도 아니면(undefined 등) 던진다 — 빈 설정으로 덮으면 기본 실행 계정 · 앱별 설정 · 공용 시트의 두 동의가 한꺼번에 사라진다.
 *  던지면 아무것도 안 쓴다(감사도). 돌려주는 것: fn 이 돌려준 out.
 */
export async function updateAiAccountRow<T>(
  fn: (cur: unknown, c: pg.PoolClient) => { next: AiAccountSettings | null; out: T } | Promise<{ next: AiAccountSettings | null; out: T }>,
): Promise<T> {
  return withTx(async (c) => {
    const r = await c.query(`SELECT app_ai_account FROM org_runtime_config WHERE id=1 FOR UPDATE`);
    const { next, out } = await fn(r.rows[0]?.app_ai_account ?? {}, c);
    if (next === null) return out;
    if (!next || typeof next !== "object" || Array.isArray(next)) throw new Error("updateAiAccountRow: 쓸 설정(next)이 없습니다 — 바꾸지 않으려면 null 을 돌려주세요");
    await dataStores.agents(c).query(`UPDATE org_runtime_config SET app_ai_account=$1::jsonb WHERE id=1`, [JSON.stringify(next)]);
    return out;
  });
}
