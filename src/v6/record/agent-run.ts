// 에이전트의 리듬 · 피드백 · 실행 기록 — 설정과 실행을 잇는 DB 쪽(#5827 · #6667). 실행 자체는 대화 실행 코어(agent-runtime)가 돌리고, 지시 · 도구는 정책(policy)이, 할 일은 work-brief 가 짓는다.
//  · markFeedbackDelivered: 실린 피드백에 그 실행 번호를 적는다(전달됨).
//  · syncRoutineCrons: 리듬을 정기 작업 행(org_cron 'agent:<key>:<리듬>')에 맞춘다 — 에이전트 변경안이 반영될 때(service.applyChange) 같은 트랜잭션에서.
//  · runsOfAgent: 그 에이전트의 실행 기록(한눈에 보기의 «행동»).
import { dataStores } from "../../db/data-stores.js";
import { noteNames, noteView } from "../../ai-accounts/note.js";
import { itemsPool, type Db } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import { redactTaskText } from "../../node/task-secrets.js";
import { effectiveRequesters, personMayRequest, sameExecution, type Routine } from "./agent-spec.js";
import { feedbackVis, type Q, type Row } from "./service.js";

/** 리듬 행의 id — 앱 설치의 'app:<앱>:<key>' 와 같은 앵커. 일반 크론 도구(cron_set)는 콜론 id 를 받지 않는다. */
export const routineCronId = (agentKey: string, routine: string): string => `agent:${agentKey}:${routine}`;
/** 리듬이 도는 단계 — 멈춤 · 물러남은 돌지 않는다(행은 남기고 끈다). */
const RUNS_IN: ReadonlySet<string> = new Set(["learning", "probation", "working"]);

/** 그 사람이 든 팀(보관하지 않은 팀) — 요청 관계의 팀 판정. */
export async function teamsOfMember(member: string, db: Db = itemsPool): Promise<string[]> {
  const rows = (await db.query(
    `SELECT tm.team_id::text AS id FROM team_member tm JOIN team t ON t.id = tm.team_id WHERE tm.member_id = $1 AND t.state <> 'archived'`, [member])).rows as Array<{ id: string }>;
  return rows.map((r) => r.id);
}
/** 그 사람이 이 에이전트에게 일을 맡길 수 있나(요청 관계 · 책임자). */
export async function mayRequest(db: Db, a: Row, member: string): Promise<boolean> {
  return personMayRequest(effectiveRequesters(a.requesters), member, await teamsOfMember(member, db), String(a.sponsor_member));
}

/** 아직 실행에 전하지 않은 피드백 한 건. */
export interface PendingFeedback { id: number; author: string; author_member: string; at: Date; body_md: string; bySponsor: boolean }
/**
 * 아직 전하지 않았고 전해도 되는 피드백(들어온 차례) — 실행의 할 일 · 미리보기 · agent_brief · 대화의 시작 글이 함께 쓴다.
 *  지금도 이 에이전트에게 말할 수 있는 사람의 것만 싣는다. 질문의 답과 결정을 뒤집은 이유는 서버가 물음 · 판정을 확인하고 적은 것이라 그 관계를 보지 않는다.
 *  거른 것은 남겨 둔다(관계를 다시 넓히면 실린다). viewer 를 주면 그 사람이 볼 수 없는 것을 빼고 hidden 으로 센다. last 는 최근 것부터 볼 줄 수.
 */
export async function pendingFeedback(db: Db, a: Row, o: { viewer?: string | null; last?: number } = {}): Promise<{ rows: PendingFeedback[]; hidden: number }> {
  const { rows } = await db.query(
    `SELECT f.id, f.body_md, f.created_at, f.author_member, COALESCE(m.display_name, f.author_member) AS author,
            coalesce(to_jsonb(f)->>'question_id', to_jsonb(f)->>'decision_id') IS NOT NULL AS owed${o.viewer != null ? `, ${feedbackVis("f", 2)} AS seen` : ""}
       FROM agent_feedback f LEFT JOIN org_member m ON m.id = f.author_member WHERE f.agent_id = $1 AND f.delivered_run IS NULL ORDER BY f.id DESC${o.last ? ` LIMIT ${o.last}` : ""}`,
    o.viewer != null ? [a.id, o.viewer] : [a.id]) as { rows: Array<{ id: string; body_md: string; created_at: Date; author: string; author_member: string; owed?: boolean; seen?: boolean }> };
  const ok = new Map<string, boolean>(), out: PendingFeedback[] = [];
  let hidden = 0;
  for (const f of rows) {
    if (!f.owed && !ok.has(f.author_member)) ok.set(f.author_member, await mayRequest(db, a, f.author_member));
    if (!f.owed && !ok.get(f.author_member)) continue;
    if (f.seen === false) { hidden += 1; continue; }
    out.push({ id: Number(f.id), author: f.author, author_member: f.author_member, at: new Date(f.created_at), body_md: f.body_md, bySponsor: f.author_member === a.sponsor_member });
  }
  return { rows: out.sort((x, y) => x.id - y.id), hidden };
}

/** 실린 피드백에 그 실행 번호를 적는다 — 이미 다른 실행에 실린 것은 건드리지 않는다(동시에 두 실행이 실었으면 먼저 적은 쪽). */
export async function markFeedbackDelivered(ids: readonly number[], runId: number): Promise<number> {
  if (!ids.length) return 0;
  const r = await dataStores.agents(itemsPool).query(`UPDATE agent_feedback SET delivered_run = $2, delivered_at = now() WHERE id = ANY($1::bigint[]) AND delivered_run IS NULL`, [ids, runId]);
  return r.rowCount ?? 0;
}

/**
 * 칸 · 표가 아직 없는 롤 창의 읽기 — 그 오류(42703 · 42P01)면 저장점으로 되돌리고 대신 값을 쓴다(트랜잭션을 깨지 않는다). 그 밖은 던진다.
 *  ⚠ 기록 서비스의 트랜잭션 안(q — wrap(tx))에서만 부른다. SAVEPOINT 는 트랜잭션 밖에서는 오류다.
 */
export async function readOr<T>(q: Q, name: string, read: () => Promise<T>, fallback: () => Promise<T> | T): Promise<T> {
  await q.all(`SAVEPOINT ${name}`);
  try {
    const out = await read();
    await q.all(`RELEASE SAVEPOINT ${name}`);
    return out;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code !== "42703" && code !== "42P01") throw e;
    await q.all(`ROLLBACK TO SAVEPOINT ${name}`);
    return fallback();
  }
}

/** 일정만 바꾸는 반영(#6802) — before = 바뀌기 전의 리듬. self 면 에이전트가 스스로 바꾼 것, 아니면 책임자가 시킨 것이다. */
export interface ScheduleOnly { before: readonly Routine[]; self: boolean; duty?: string }
/**
 * 때 · 켬 · 끔만 바뀐 리듬의 행만 맞춘다 — 할 일을 정한 사람은 그대로이므로 고친 쪽(updated_by)을 바꾸지 않는다. 바꾸면 그 사람의 권한과 계정으로 돌던 일이
 *  판정 없이 다른 권한과 계정으로 돌고, 떠난 사람이 만들어 멈춰 있던 일이 되살아난다(scheduler/actions/agent-routine 의 createdBy).
 *  스스로 바꾼 것이면 ① 고장으로 멈춘 행(auto_disabled_at)은 되살리지 않는다 ② 마지막으로 일을 시작한 때에서 한 시간이 지난 뒤의 첫 매치부터 돈다 —
 *   돌 때마다 «1분 뒤» 로 바꾸면 한 시간에 한 번이라는 때를 지키면서도 쉬지 않고 돌 수 있다. last_run_at 이 앞날이면 그 뒤의 첫 매치에 돈다(scheduler/cron-due).
 */
async function syncScheduleOnly(q: Q, agent: Row, own: ScheduleOnly): Promise<number> {
  const live = RUNS_IN.has(String(agent.stage)), was = new Map(own.before.map((r) => [r.key, r]));
  let n = 0;
  for (const r of (Array.isArray(agent.routines) ? agent.routines : []) as Routine[]) {
    const old = was.get(r.key), on = r.enabled !== false;
    if (!old || (old.cron === r.cron && (old.enabled !== false) === on)) continue;
    const from = own.self
      ? `GREATEST(now(), (SELECT date_trunc('minute', max(x.created_at)) + interval '59 minutes' FROM org_agent_run x WHERE x.work IS NOT NULL AND x.work->>'agentKey' = $4))` : `now()`;
    await q.all(`UPDATE org_cron SET cron_expr = $2,
                        enabled = $3 AND ($5 IS FALSE OR auto_disabled_at IS NULL),
                        last_run_at = CASE WHEN cron_expr IS DISTINCT FROM $2 THEN ${from} ELSE last_run_at END,
                        last_status = CASE WHEN cron_expr IS DISTINCT FROM $2 THEN NULL ELSE last_status END,
                        last_summary = CASE WHEN cron_expr IS DISTINCT FROM $2 THEN NULL ELSE last_summary END,
                        fail_streak = CASE WHEN $3 AND $5 IS FALSE THEN 0 ELSE fail_streak END,
                        auto_disabled_at = CASE WHEN $3 AND $5 IS FALSE THEN NULL ELSE auto_disabled_at END,
                        version = version + 1, updated_at = now()
                  WHERE id = $1 AND $4::text IS NOT NULL`, [routineCronId(String(agent.key), r.key), r.cron, live && on, String(agent.key), own.self]);
    n++;
  }
  return n;
}

/**
 * 리듬을 정기 작업 행에 맞춘다(같은 트랜잭션) — 리듬마다 'agent:<key>:<리듬>' 행 하나. 없는 리듬의 행은 지운다. 멈춤 · 물러남이면 끈다.
 *  새 행과 시각이 바뀐 행은 last_run_at 을 지금으로 둔다 — 정기 작업은 «마지막 실행 뒤 첫 매치» 에 돈다(scheduler/cron-due). 비워 두면 저장하자마자 한 번 돈다.
 *   시각이 바뀌면 지난 결과(last_status · last_summary)도 지운다 — 예전 시각의 결과를 새 시각의 «지난번» 으로 보이지 않게(routineStatusOf).
 */
export async function syncRoutineCrons(q: Q, agent: Row, actor: string, own?: ScheduleOnly): Promise<{ upserted: number; removed: number }> {
  if (own && !own.duty) return { upserted: await syncScheduleOnly(q, agent, own), removed: 0 };
  const prefix = `agent:${agent.key}:`;
  const routines = Array.isArray(agent.routines) ? (agent.routines as Routine[]) : [];
  const live = RUNS_IN.has(String(agent.stage));
  const existing = await q.all(`SELECT id, cron_expr FROM org_cron WHERE id LIKE $1`, [`${prefix}%`]) as Array<{ id: string; cron_expr: string | null }>;
  //  리듬 행을 넣기 — 정기 작업의 액션 제약(org_cron_action_chk)에 agent_routine 이 아직 없는 롤 창(23514)이면 «준비 중» 으로 말한다
  //   (기록 서비스의 마지막 그물은 «표의 제약에 걸렸다» 로만 말해 까닭이 보이지 않는다). 트랜잭션은 통째로 되돌려진다(리듬과 행이 어긋나지 않게).
  const insertRow = async (args: unknown[]): Promise<void> => {
    await q.all(`SAVEPOINT routine_row`);
    try {
      await q.all(`INSERT INTO org_cron(id, label, action, params, interval_sec, cron_expr, enabled, note, created_by, updated_by, last_run_at)
                   VALUES($1, $2, 'agent_routine', $3::jsonb, 600, $4, $5, $6, $7, $7, now())`, args);
      await q.all(`RELEASE SAVEPOINT routine_row`);
    } catch (e) {
      if ((e as { code?: string; constraint?: string })?.code === "23514" && /action/.test(String((e as { constraint?: string }).constraint ?? ""))) {
        await q.all(`ROLLBACK TO SAVEPOINT routine_row`);
        throw new HttpError(503, "새 버전을 적용하는 중이라 리듬을 저장할 수 없습니다. 잠시 뒤 다시 저장해 주세요.", { body: { code: "not_ready" } });
      }
      throw e;
    }
  };
  //  정해 둔 때가 없는 리듬(cron 빈 글 — 바깥 앱 신호 · 지금 깨우기로만)은 정기 작업 행을 두지 않는다(있던 행은 지운다).
  const scheduled = routines.filter((r) => (!own?.duty || own.duty === r.key) && typeof r.cron === "string" && r.cron.trim() !== "");
  const targetId = own?.duty ? routineCronId(String(agent.key), own.duty) : null;
  const want = new Set(scheduled.map((r) => routineCronId(String(agent.key), r.key)));
  let removed = 0;
  for (const row of existing) if ((!targetId || row.id === targetId) && !want.has(row.id)) { await q.all(`DELETE FROM org_cron WHERE id = $1`, [row.id]); removed++; }
  for (const r of scheduled) {
    const id = routineCronId(String(agent.key), r.key);
    const prev = existing.find((x) => x.id === id);
    const params = JSON.stringify({ agent_key: agent.key, routine: r.key });
    const label = `에이전트 ${agent.name} · ${r.title}`.slice(0, 200);
    const enabled = live && r.enabled !== false;
    const prior = own?.before.find(d => d.key === r.key);
    if (prev && own?.self && prior) {
      // 일정을 바꾸는 동안 사용자가 멈춘 행과 연속 실패는 되살리지 않는다.
      const bodyChanged = prior.asked_by !== r.asked_by || prior.task_md !== r.task_md || prior.timeout_min !== r.timeout_min || !sameExecution(prior.execution, r.execution);
      await q.all(`UPDATE org_cron SET label=$2, cron_expr=$3,
                      enabled=$4 AND auto_disabled_at IS NULL AND (enabled OR $5),
                      last_run_at=CASE WHEN cron_expr IS DISTINCT FROM $3 THEN
                        GREATEST(now(), (SELECT date_trunc('minute', max(x.created_at)) + interval '59 minutes'
                          FROM org_agent_run x WHERE x.work IS NOT NULL AND x.work->>'agentKey'=$6)) ELSE last_run_at END,
                      last_status=CASE WHEN cron_expr IS DISTINCT FROM $3 THEN NULL ELSE last_status END,
                      last_summary=CASE WHEN cron_expr IS DISTINCT FROM $3 THEN NULL ELSE last_summary END,
                      updated_by=CASE WHEN $7 THEN $8 ELSE updated_by END,
                      version=version+1, updated_at=now()
                   WHERE id=$1 AND action='agent_routine'`, [id, label, r.cron, enabled, prior.enabled === false, String(agent.key), bodyChanged, actor]);
      continue;
    }
    if (!prev) {
      await insertRow([id, label, params, r.cron, enabled, "에이전트의 리듬 — 「에이전트」 화면의 설정에서 바꾼다", actor]);
      if (own?.self) await q.all(`UPDATE org_cron SET last_run_at = GREATEST(last_run_at,
        (SELECT date_trunc('minute', max(created_at)) + interval '59 minutes' FROM org_agent_run WHERE work->>'agentKey'=$2))
        WHERE id=$1`, [id, String(agent.key)]);
    } else {
      //  연속 실패로 멈춘 것(브레이커)은 시각이 바뀌거나 꺼진 것을 켤 때만 되살린다 — 이름만 고친 저장이 멈춘 리듬을 다시 켜지 않게(격리 리뷰 2026-12-01).
      await q.all(`UPDATE org_cron SET label = $2, params = $3::jsonb, cron_expr = $4, enabled = $5,
                          last_run_at = CASE WHEN cron_expr IS DISTINCT FROM $4 THEN now() ELSE last_run_at END,
                          last_status = CASE WHEN cron_expr IS DISTINCT FROM $4 THEN NULL ELSE last_status END,
                          last_summary = CASE WHEN cron_expr IS DISTINCT FROM $4 THEN NULL ELSE last_summary END,
                          fail_streak = CASE WHEN $5 AND (NOT enabled OR cron_expr IS DISTINCT FROM $4) THEN 0 ELSE fail_streak END,
                          auto_disabled_at = CASE WHEN $5 AND (NOT enabled OR cron_expr IS DISTINCT FROM $4) THEN NULL ELSE auto_disabled_at END,
                          version = version + 1, updated_at = now(), updated_by = $6
                    WHERE id = $1`, [id, label, params, r.cron, enabled, actor]);
    }
  }
  return { upserted: scheduled.length, removed };
}

/**
 * 옛 길(앱 AI 실행)로 돈 기록 — 실행 행(org_app_ai_run)의 record_agent 로 찾는다.
 *  담당이 없는 옛 실행은 원래 앱 실행 목록에서 기존 열람 권한으로 확인한다.
 *  지금 앱에 남은 담당 수로 과거 실행의 담당을 추정하지 않는다.
 */
async function oldRunsOf(q: Q, agent: Row, limit: number): Promise<Row[]> {
  //  대화 실행 코어로 돈 일의 손잡이(executor 'agent' · #6667)는 뺀다 — 실제 실행이 coreRunsOf 에 있다. 코어가 받지 않아 실행이 없는 것만 남긴다(왜 돌지 않았는지 볼 자리가 여기뿐이다).
  //   to_jsonb — agent_run 칸이 아직 없는 롤 창에서도 읽힌다.
  const own = `(r.executor <> 'agent' OR (r.status = 'failed' AND to_jsonb(r)->>'agent_run' IS NULL))`;
  const cols = `r.id, r.executor, r.label, r.status, r.source, r.job_name, r.created_at, r.started_at, r.ended_at, r.error, r.input_tokens, r.output_tokens,
                r.result->>'cost_usd' AS cost_usd, r.result->>'num_turns' AS turns`;
  let rows: Row[];
  try {
    await q.all(`SAVEPOINT runs_of_agent`);
    rows = await q.all(
      `SELECT ${cols} FROM org_app_ai_run r
        WHERE ${own} AND r.record_agent = $1
        ORDER BY r.id DESC LIMIT $2`, [agent.key, limit]);
    await q.all(`RELEASE SAVEPOINT runs_of_agent`);
  } catch (e) {
    if ((e as { code?: string })?.code !== "42703") throw e;
    await q.all(`ROLLBACK TO SAVEPOINT runs_of_agent`);
    await q.all(`RELEASE SAVEPOINT runs_of_agent`);
    rows = [];
  }
  return rows.map((r) => ({
    //  손잡이의 이름표는 부탁한 사람의 말일 수 있다 — 에이전트 화면에는 싣지 않는다.
    id: Number(r.id), label: r.executor === "agent" ? "받지 못한 부탁" : r.label, status: r.status, source: r.source, routine: r.job_name, at: r.created_at, ended_at: r.ended_at,
    error: r.error ? String(r.error).slice(0, 300) : null,
    tokens: r.input_tokens == null && r.output_tokens == null ? null : Number(r.input_tokens ?? 0) + Number(r.output_tokens ?? 0),
    cost_usd: r.cost_usd == null || r.cost_usd === "" ? null : Number(r.cost_usd),
  }));
}

/** 실행 코어(#6667)의 상태를 화면이 아는 말로 — 사람의 답을 기다리는 것은 도는 중과 가른다. */
const RUN_STATE: Readonly<Record<string, string>> = { queued: "queued", starting: "running", running: "running", resuming: "running", waiting: "waiting", done: "done", failed: "failed", cancelled: "canceled" };
//  쓴 토큰과 비용 — 그 실행의 구간마다 돈 작업의 결과에서 더한다(이어 돌면 구간이 여럿이다). 작업 기록이 없거나(보관 기간이 지남 · 아직 안 띄움) 값이 수가 아니면 비운다.
//  입력은 캐시를 뺀 것이다. 코덱스만 캐시를 더해 적으므로 그 칸이 있으면 뺀다(agent-runtime/execution-evidence 의 runnerMeasurements 와 같다).
const spentNumber = (path: string): string => `CASE WHEN jsonb_typeof(j.result #> '${path}') = 'number' THEN (j.result #>> '${path}')::numeric END`;
const spentSum = (path: string): string => `sum(${spentNumber(path)})`;
const FRESH_INPUT = `${spentNumber("{usage,input_tokens}")} - COALESCE(${spentNumber("{usage,cached_input_tokens}")}, 0) - COALESCE(${spentNumber("{usage,cache_write_input_tokens}")}, 0)`;
const SPENT = `SELECT sum(${FRESH_INPUT}) FILTER (WHERE ${FRESH_INPUT} >= 0) AS tokens_in, ${spentSum("{usage,output_tokens}")} AS tokens_out, ${spentSum("{cost_usd}")} AS cost_usd FROM org_agent_run_segment s JOIN org_agent_job j ON j.run_segment = s.id WHERE s.run_id = r.id`;
/**
 * 실행 코어로 돈 기록 — 대화와 맡긴 일(정기 업무 · 깨우기 · 신호)이 한 표(org_agent_run)에 있다. 표나 칸이 아직 없는 DB(롤 창)면 빈 목록이다.
 *  ★ 대화는 그 사람의 것이다 — 무엇을 물었고 뭐라고 답했는지, 왜 실패했는지는 싣지 않는다(어디서 돈 대화였고 어떻게 끝났는지까지만). 맡긴 일의 결과와 실패한 까닭은 그 에이전트를 책임지는 사람과 관리자가 본다.
 *  쓴 토큰과 비용은 맡긴 일이면 화면을 보는 누구에게나 보이고(옛 길과 같다), 대화면 책임자와 관리자에게만 보인다.
 */
async function coreRunsOf(q: Q, agent: Row, limit: number, viewer: { member?: string | null; admin?: boolean }): Promise<Row[]> {
  try {
    await q.all(`SAVEPOINT core_runs_of_agent`);
    const rows = await q.all(
      `SELECT r.id, r.state, r.mode, r.audience->>'scope' AS scope, r.audience->>'placeKey' LIKE 'lively:work:%' AS own_place, r.work, r.created_at, r.ended_at, r.error_message, left(r.result_text, 2000) AS result_text, u.*,
              (SELECT s.account FROM org_agent_run_segment s WHERE s.run_id = r.id AND s.account IS NOT NULL ORDER BY s.n DESC LIMIT 1) AS picked
         FROM (SELECT * FROM org_agent_run WHERE COALESCE(agent->>'key', asked_agent, work->>'agentKey') = $1 AND work->>'delegated' IS NULL ORDER BY id DESC LIMIT $2) r LEFT JOIN LATERAL (${SPENT}) u ON true ORDER BY r.id DESC`, [agent.key, limit]);
    await q.all(`RELEASE SAVEPOINT core_runs_of_agent`);
    const responsible = viewer.admin === true || (!!viewer.member && viewer.member === String(agent.sponsor_member));
    const spent = (r: Row): { tokens: number | null; cost_usd: number | null } => (r.work || responsible
      ? { tokens: r.tokens_in == null && r.tokens_out == null ? null : Number(r.tokens_in ?? 0) + Number(r.tokens_out ?? 0), cost_usd: r.cost_usd == null ? null : Number(r.cost_usd) } : { tokens: null, cost_usd: null });
    //  #6745 어느 계정으로 왜 — 책임자와 관리자에게만. 대화에서는 계정의 주인이 곧 말을 건 사람일 수 있다.
    const names = responsible ? await noteNames(rows.map((r) => r.picked)) : null;
    return rows.map((r) => ({ id: Number(r.id), ref: `conversation:r${r.id}`, ...(names && r.picked ? { account: noteView(r.picked, names) } : {}), label: r.work ? String(r.work.title ?? "맡긴 일") : r.scope === "person" ? "1:1 대화" : "채널 대화", status: RUN_STATE[String(r.state)] ?? "running", source: r.work ? "work" : "conversation", routine: r.work?.routine ?? null, at: r.created_at, ended_at: r.ended_at,
      error: r.work && responsible && r.error_message ? String(r.error_message).slice(0, 300) : null, ...spent(r), ...(r.work && r.own_place === true && responsible && r.result_text ? { result: String(r.result_text) } : {}) }));
  } catch (e) {
    if (!["42703", "42P01"].includes((e as { code?: string })?.code ?? "")) throw e;
    await q.all(`ROLLBACK TO SAVEPOINT core_runs_of_agent`);
    return [];
  }
}
const firstLine = (s: unknown): string => String(s ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
/**
 * 그 에이전트가 맡은 위탁(#6830) — 구성원의 세션이나 정기 작업이 맡긴 일이다. 정리 업무(증류 …) · 노드 작업 · 앱의 실행은 제 화면이 따로 있어 싣지 않는다.
 *  ★ 위탁은 시킨 사람의 일이다. 무엇을 시켰고 어떻게 끝났는지는 그 사람과 관리자만 보고, 비용은 책임자도 본다. 그 밖에는 언제 돌았고 어떻게 끝났는지뿐이다.
 */
async function taskRunsOf(q: Q, agent: Row, limit: number, viewer: { member?: string | null; admin?: boolean }): Promise<Row[]> {
  const num = (v: unknown): number | null => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const rows = await readOr(q, "task_runs_of_agent", () => q.all(
    `SELECT t.id, t.requester, t.status, t.created_at, t.finished_at, left(t.prompt, 400) AS prompt, left(t.error, 2000) AS error, left(t.result->>'summary', 2000) AS summary,
            t.result#>>'{metrics,input_tokens}' AS tokens_in, t.result#>>'{metrics,output_tokens}' AS tokens_out, t.result#>>'{metrics,cost_usd}' AS cost_usd,
            t.requester_session LIKE 'cron:%' AS scheduled, c.label AS job
       FROM (SELECT * FROM org_task WHERE agent_key = $1 AND exec_profile IS NULL ORDER BY id DESC LIMIT $2) t
       LEFT JOIN org_cron c ON t.requester_session LIKE 'cron:%' AND c.id = split_part(substr(t.requester_session, 6), '#', 1) ORDER BY t.id DESC`, [agent.key, limit]), () => [] as Row[]);
  return rows.map((r) => {
    const own = viewer.admin === true || (!!viewer.member && viewer.member === r.requester), pays = own || (!!viewer.member && viewer.member === String(agent.sponsor_member));
    const tokens = [num(r.tokens_in), num(r.tokens_out)];
    return { id: Number(r.id), ref: `node:${r.id}`, source: "delegate", routine: null, status: r.status, at: r.created_at, ended_at: r.finished_at,
      label: r.scheduled ? (own && r.job) || "예약 작업" : (own && redactTaskText(firstLine(r.prompt)).slice(0, 80)) || "맡긴 일",
      error: own && r.error ? redactTaskText(r.error).slice(0, 300) : null, ...(own && r.status === "done" && r.summary ? { result: redactTaskText(r.summary) } : {}),
      tokens: pays && tokens.some((n) => n !== null) ? (tokens[0] ?? 0) + (tokens[1] ?? 0) : null, cost_usd: pays ? num(r.cost_usd) : null };
  });
}
/** 그 에이전트의 실행 기록(최근 것부터) — 실행 코어 · 위탁 · 옛 길의 것을 때로 섞는다. */
export async function runsOfAgent(q: Q, agent: Row, limit = 20, viewer: { member?: string | null; admin?: boolean } = {}): Promise<Row[]> {
  const all = [...await coreRunsOf(q, agent, limit, viewer), ...await taskRunsOf(q, agent, limit, viewer), ...await oldRunsOf(q, agent, limit)];
  return all.sort((a, b) => +new Date(b.at) - +new Date(a.at)).slice(0, limit);
}

/** 그 에이전트에게 남긴 피드백 가운데 viewer 가 볼 수 있는 것(최근 것부터) — 누가 · 언제 · 전달됐나 · 어느 질문의 답이거나 어느 결정의 이유인가. */
export async function feedbackOf(q: Q, agentId: number, viewer: string | null, limit = 30): Promise<Row[]> {
  //  표가 아직 없는 롤 창(42P01)에는 빈 목록 — 깨어날 때 받는 글 · 한눈에 보기가 그 몇 분 동안 깨지지 않게(저장점으로 트랜잭션을 지킨다).
  const rows = await readOr(q, "feedback_of", () => q.all(`SELECT f.id, f.author_member AS author, COALESCE(m.display_name, f.author_member) AS author_name, f.body_md, f.created_at, f.delivered_run, f.delivered_at,
                           (to_jsonb(f)->>'question_id')::bigint AS question_id, (to_jsonb(f)->>'decision_id')::bigint AS decision_id
                         FROM agent_feedback f LEFT JOIN org_member m ON m.id = f.author_member WHERE f.agent_id = $1 AND ${feedbackVis("f", 3)} ORDER BY f.id DESC LIMIT $2`, [agentId, limit, viewer]), () => [] as Row[]);
  return rows.map((f) => ({ id: Number(f.id), author: f.author, author_name: f.author_name, body_md: f.body_md, at: f.created_at, delivered: f.delivered_run != null,
      delivered_run: f.delivered_run == null ? null : Number(f.delivered_run), delivered_at: f.delivered_at, 
      question_id: f.question_id == null ? null : Number(f.question_id), decision_id: f.decision_id == null ? null : Number(f.decision_id) }));
}

/**
 * 그 사람이 이 앱을 쓰겠다고 동의했나 — ok(지금 선언을 덮는다) · stale(예전 범위 — 다시 동의가 필요하다) · none(동의 없음).
 *  #5827 1단계 뒤로는 롤 창(에이전트 구성원이 아직 없음)의 지금 깨우기만 본다 — 그때는 종전대로 책임자 ∩ 그 앱의 동의로 돈다(capabilities/record-run).
 */
export async function consentOf(appId: string, member: string): Promise<"ok" | "stale" | "none"> {
  const [{ consentCoverage }, { grantGapEmpty }, { getActiveGrant }] = await Promise.all([
    import("../../apps/app-consent-gap.js"), import("../../apps/grant.js"), import("../../org/store/apps.js")]);
  const cov = await consentCoverage(appId, member).catch(() => null);
  if (cov) return grantGapEmpty(cov.gap) ? "ok" : "stale";
  return (await getActiveGrant(appId, member).catch(() => null)) ? "ok" : "none";
}

/**
 * 리듬마다 정기 작업 행의 지금 상태 — 다음 때(조직 시간대) · 지난번 결과(ok · skipped · error)와 그 까닭 한 줄 · 꺼짐(사람이 · 연속 실패로).
 *  화면의 «설정 ▸ 리듬» 이 줄마다 보인다. 행이 아직 없으면(반영 전) 빈 꼴.
 */
export async function routineStatusOf(q: Q, agentKey: string, now: Date = new Date()): Promise<Record<string, Row>> {
  const [{ parseCron, nextCronTime }, { orgTimezone }] = await Promise.all([import("../../scheduler/cron-expr.js"), import("../../org/timezone.js")]);
  const tz = await orgTimezone().catch(() => "Asia/Seoul");
  const rows = await q.all(`SELECT id, cron_expr, enabled, last_run_at, last_status, last_summary, auto_disabled_at FROM org_cron WHERE id LIKE $1`, [`agent:${agentKey}:%`]);
  const out: Record<string, Row> = {};
  for (const r of rows) {
    const key = String(r.id).slice(`agent:${agentKey}:`.length);
    let next: Date | null = null;
    //  스스로 정한 때는 한 시간을 띄우려고 last_run_at 이 앞날일 수 있다(syncScheduleOnly) — 정기 작업은 그 뒤의 첫 때에 돈다(cron-due). 그대로 보인다.
    try { next = r.enabled && r.cron_expr ? nextCronTime(parseCron(String(r.cron_expr)), new Date(Math.max(+now, +new Date(r.last_run_at ?? now))), tz) : null; } catch { next = null; }
    const s = r.last_summary;
    const note = s == null ? null : typeof s === "string" ? s : typeof s.reason === "string" ? s.reason : null;
    //  last_run_at 은 저장할 때도 적는다(저장하자마자 돌지 않게 — syncRoutineCrons). 정기 작업이 실제로 돈 적이 있을 때(last_status)만 «지난번» 이다.
    out[key] = { next_at: next, last_at: r.last_status ? r.last_run_at ?? null : null, last_status: r.last_status ?? null, last_note: note ? String(note).slice(0, 200) : null,
      run: s && typeof s === "object" && s.run != null ? Number(s.run) : null, stopped: r.auto_disabled_at != null };
  }
  return out;
}
