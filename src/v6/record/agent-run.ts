// 에이전트의 리듬 · 피드백 · 실행 기록 — 설정과 실행을 잇는 DB 쪽(#5827 · #6667). 실행 자체는 대화 실행 코어(agent-runtime)가 돌리고, 지시 · 도구는 정책(policy)이, 할 일은 work-brief 가 짓는다.
//  · markFeedbackDelivered: 실린 피드백에 그 실행 번호를 적는다(전달됨).
//  · syncRoutineCrons: 리듬을 정기 작업 행(org_cron 'agent:<key>:<리듬>')에 맞춘다 — 에이전트 변경안이 반영될 때(service.applyChange) 같은 트랜잭션에서.
//  · runsOfAgent: 그 에이전트의 실행 기록(한눈에 보기의 «행동»).
import { noteNames, noteView } from "../../ai-accounts/note.js";
import { itemsPool } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import type { Routine } from "./agent-spec.js";
import { toolMeta, type Q, type Row } from "./service.js";
import { toolCandidates } from "../../mcp/mcp-surface.js";

/** 리듬 행의 id — 앱 설치의 'app:<앱>:<key>' 와 같은 앵커. 일반 크론 도구(cron_set)는 콜론 id 를 받지 않는다. */
export const routineCronId = (agentKey: string, routine: string): string => `agent:${agentKey}:${routine}`;
/** 리듬이 도는 단계 — 멈춤 · 물러남은 돌지 않는다(행은 남기고 끈다). */
const RUNS_IN: ReadonlySet<string> = new Set(["learning", "probation", "working"]);

/** 그 사람이 든 팀(보관하지 않은 팀) — 요청 관계의 팀 판정. */
export async function teamsOfMember(member: string): Promise<string[]> {
  const rows = (await itemsPool.query(
    `SELECT tm.team_id::text AS id FROM team_member tm JOIN team t ON t.id = tm.team_id WHERE tm.member_id = $1 AND t.state <> 'archived'`, [member])).rows as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/** 실린 피드백에 그 실행 번호를 적는다 — 이미 다른 실행에 실린 것은 건드리지 않는다(동시에 두 실행이 실었으면 먼저 적은 쪽). */
export async function markFeedbackDelivered(ids: readonly number[], runId: number): Promise<number> {
  if (!ids.length) return 0;
  const r = await itemsPool.query(`UPDATE agent_feedback SET delivered_run = $2, delivered_at = now() WHERE id = ANY($1::bigint[]) AND delivered_run IS NULL`, [ids, runId]);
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
export interface ScheduleOnly { before: readonly Routine[]; self: boolean }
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
  if (own) return { upserted: await syncScheduleOnly(q, agent, own), removed: 0 };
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
        throw new HttpError(503, "리듬을 받을 준비가 아직 안 됐습니다(배포 중) — 잠시 뒤 다시 저장하세요", { body: { code: "not_ready" } });
      }
      throw e;
    }
  };
  //  정해 둔 때가 없는 리듬(cron 빈 글 — 바깥 앱 신호 · 지금 깨우기로만)은 정기 작업 행을 두지 않는다(있던 행은 지운다).
  const scheduled = routines.filter((r) => typeof r.cron === "string" && r.cron.trim() !== "");
  const want = new Set(scheduled.map((r) => routineCronId(String(agent.key), r.key)));
  let removed = 0;
  for (const row of existing) if (!want.has(row.id)) { await q.all(`DELETE FROM org_cron WHERE id = $1`, [row.id]); removed++; }
  for (const r of scheduled) {
    const id = routineCronId(String(agent.key), r.key);
    const prev = existing.find((x) => x.id === id);
    const params = JSON.stringify({ agent_key: agent.key, routine: r.key });
    const label = `에이전트 ${agent.name} · ${r.title}`.slice(0, 200);
    const enabled = live && r.enabled !== false;
    if (!prev) {
      await insertRow([id, label, params, r.cron, enabled, "에이전트의 리듬 — 「에이전트」 화면의 설정에서 바꾼다", actor]);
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
  return { upserted: routines.length, removed };
}

/**
 * 옛 길(앱 AI 실행)로 돈 기록 — 실행 행(org_app_ai_run)의 record_agent 로 찾는다.
 *  record_agent 가 생기기 전의 실행(옛 실행)은 그 앱에 에이전트가 하나뿐일 때만 그 앱의 실행으로 센다(여럿이면 누구의 실행인지 모른다).
 *  칸이 아직 없는 DB(롤 창 — 42703)는 옛 실행만 본다.
 */
async function oldRunsOf(q: Q, agent: Row, limit: number): Promise<Row[]> {
  //  대화 실행 코어로 돈 일의 손잡이(executor 'agent' · #6667)는 뺀다 — 실제 실행이 coreRunsOf 에 있다. 코어가 받지 않아 실행이 없는 것만 남긴다(왜 돌지 않았는지 볼 자리가 여기뿐이다).
  //   to_jsonb — agent_run 칸이 아직 없는 롤 창에서도 읽힌다.
  const own = `(r.executor <> 'agent' OR (r.status = 'failed' AND to_jsonb(r)->>'agent_run' IS NULL))`;
  const cols = `r.id, r.executor, r.label, r.status, r.source, r.job_name, r.created_at, r.started_at, r.ended_at, r.error, r.input_tokens, r.output_tokens,
                r.result->>'cost_usd' AS cost_usd, r.result->>'num_turns' AS turns`;
  const soleAgent = agent.app_id
    ? Number((await q.one(`SELECT count(*)::int AS n FROM agent WHERE app_id = $1 AND stage <> 'retired'`, [agent.app_id]))?.n ?? 0) === 1
    : false;
  let rows: Row[];
  try {
    await q.all(`SAVEPOINT runs_of_agent`);
    rows = await q.all(
      `SELECT ${cols} FROM org_app_ai_run r
        WHERE ${own} AND (r.record_agent = $1 OR ($2::text IS NOT NULL AND r.app_id = $2 AND r.record_agent IS NULL AND $3::boolean))
        ORDER BY r.id DESC LIMIT $4`, [agent.key, agent.app_id ?? null, soleAgent, limit]);
    await q.all(`RELEASE SAVEPOINT runs_of_agent`);
  } catch (e) {
    if ((e as { code?: string })?.code !== "42703") throw e;
    await q.all(`ROLLBACK TO SAVEPOINT runs_of_agent`);
    rows = soleAgent ? await q.all(`SELECT ${cols} FROM org_app_ai_run r WHERE r.app_id = $1 ORDER BY r.id DESC LIMIT $2`, [agent.app_id, limit]) : [];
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
const spentSum = (path: string): string => `sum(CASE WHEN jsonb_typeof(j.result #> '${path}') = 'number' THEN (j.result #>> '${path}')::numeric END)`;
const SPENT = `SELECT ${spentSum("{usage,input_tokens}")} AS tokens_in, ${spentSum("{usage,output_tokens}")} AS tokens_out, ${spentSum("{cost_usd}")} AS cost_usd FROM org_agent_run_segment s JOIN org_agent_job j ON j.run_segment = s.id WHERE s.run_id = r.id`;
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
         FROM (SELECT * FROM org_agent_run WHERE COALESCE(agent->>'key', asked_agent, work->>'agentKey') = $1 ORDER BY id DESC LIMIT $2) r LEFT JOIN LATERAL (${SPENT}) u ON true ORDER BY r.id DESC`, [agent.key, limit]);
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
/** 그 에이전트의 실행 기록(최근 것부터) — 옛 길과 실행 코어의 것을 때로 섞는다. */
export async function runsOfAgent(q: Q, agent: Row, limit = 20, viewer: { member?: string | null; admin?: boolean } = {}): Promise<Row[]> {
  const all = [...await coreRunsOf(q, agent, limit, viewer), ...await oldRunsOf(q, agent, limit)];
  return all.sort((a, b) => +new Date(b.at) - +new Date(a.at)).slice(0, limit);
}

/**
 * 고를 수 있는 손발 — 그 에이전트를 돌리는 앱이 동의받은 도구(매니페스트 permissions.tools) 가운데 기록 도구가 아닌 것.
 *  기록 도구는 늘 켜져 있어(ceiling.ts) 고르지 않는다. 그 앱 밖의 도구는 여기 보이지 않는다.
 *  이름 · 설명은 도구 후보(mcp-surface)에서 — 지금 이 게이트웨이에 없는 도구는 빠진다.
 */
/**
 * 앱 문맥이 있어야 도는 도구(#5827 1단계) — 앱 토큰의 appId 로 «어느 앱의 표 · 알림 · 자격 · 작업» 인지 정한다. 에이전트는 자기 신원(구성원 토큰 · appId 없음)으로
 *  일하므로 이 도구들은 부르면 실패한다. 손발 후보에서도, 손발을 정하지 않은 에이전트의 호환 상한(그 앱 작업의 선언)에서도 뺀다(격리 리뷰 R1 F9).
 *  앱의 표를 에이전트가 쓰는 길(신원–앱 매핑)은 4단계에서 연다.
 */
export function isAppContextTool(name: string): boolean {
  return name.startsWith("store_") || APP_CONTEXT_TOOL_SET.has(name);
}
const APP_CONTEXT_TOOL_SET: ReadonlySet<string> = new Set(["app_notify", "app_credential_call", "slack_bridge_call", "slack_bridge_file",
  "app_job_start", "app_job_get", "app_jobs", "app_job_cancel", "session_app_attach", "session_app_detach", "session_apps"]);

/** 손발 후보의 묶음 — 화면이 묶어 보인다. */
export function toolGroupOf(name: string): string {
  const pre: Array<[RegExp, string]> = [[/^knowledge_|^category_/, "지식"], [/^source_/, "자료"], [/^(project|task|board)_/, "프로젝트 · 태스크"],
    [/^activity_/, "활동"], [/^repo_/, "코드 저장소"], [/^db_/, "데이터"], [/^nas_|^file_/, "파일 · 공유 폴더"], [/^team_|^whoami$/, "사람 · 팀"], [/^bridge_/, "바깥 앱"],
    [WORKSPACE_READ_RE, "워크스페이스 설정 보기"]];
  return pre.find(([re]) => re.test(name))?.[1] ?? "그 밖";
}

/**
 * 손발로 고를 수 있는 도구인가(#5827 1단계 · 격리 리뷰 R2 S5) — **허용 목록**이다. 에이전트는 자기 신원으로 일하고, 그 신원의 권한(관리자가 정한다)이
 *  할 수 있는 일의 끝이다. 그런데 어떤 도구는 그 끝을 넘는 일을 한다 — 그래서 묶음으로 열고, 묶음 안에서도 막는다.
 *  연다: 라이블리 안에서 읽고 일하는 묶음(지식 · 자료 · 프로젝트 · 태스크 · 활동 · 데이터 조회 · 코드 읽기 · 팀 · 파일 주소 · 공유 폴더 읽기).
 *  막는다(묶음 밖이라 안 열린다): 자기 계정 · 연결 · 동의(me_*) · 워크스페이스 연결 · 승격 · 초대(workspace_*) · 정기 작업(cron_*) · 실행 띄우기(agent_job_run ·
 *   app_ai_run · delegate_* · broker_run) · 세션(session_* 중 실행 토큰으로 자기 작업만 조정하는 session_resources 제외) · 앱 만들기 · 앱 문맥(app_* · store_* — 4단계) · 바깥 전송 · 바깥 읽기(browser_* · link_preview ·
 *   슬랙 · 깃허브 … — 2단계에서 앱마다 범위와 함께) · 관리(org_*).
 *  묶음 안에서도 막는다: 지우기 · 비우기 · 되살리기(사람의 일) · 공개범위 · 구성원 바꾸기(누가 보는지를 바꾼다) · 저장소 만들기 · 이름 바꾸기 · 카테고리 고치기(조직의 틀).
 *  읽기만 연다(#6666): 워크스페이스가 어떻게 돌아가는지 — 수집 · 증류 · 정기 작업 · 하네스 · 사람 목록. 일반 구성원이면 누구나 보는 것이다. 바꾸는 것은 위와 같이 막는다.
 */
const AGENT_TOOL_FAMILIES: readonly string[] = ["knowledge_", "source_", "project_", "task_", "board_", "activity_", "repo_", "team_", "file_", "nas_", "category_"];
//  bridge_post — 바깥 앱에 쓰기(#5827 2단계). 손발로 골라도 그 에이전트의 쓰기 범위(agent.writes) 밖에는 쓰지 못한다.
const AGENT_TOOL_SINGLES: ReadonlySet<string> = new Set(["db_query", "db_schema", "db_sources", "whoami", "context_overview", "debt_list", "list_unmapped", "bridge_post", "session_move", "session_resources"]);
const AGENT_TOOL_DENY: readonly RegExp[] = [
  /(_delete|_purge|_trash|_restore|_remove)(_v6)?$/,
  /^project_(set_access|set_members|list_set_members|list_set_teams|list_set_settings|list_delete|folder_delete)(_v6)?$/,
  /^repo_(create|delete|rename|deprecate|set_source|refresh)$/,
  /^category_(create|update|edge_set|group_upsert|set_repos)$/,
  /^nas_manage$/, /^shared_folder_acl_set$/,
];
const WORKSPACE_READ_RE = /^(org|cron|collect|feed_target)_|^(shared_folder_acl_get|deleted_list)$/;
//  부르는 사람 자신의 연결 · 실행을 보거나, 사람이 누를 링크 · 화면을 돌려주는 것 — 에이전트에게는 뜻이 없다.
const WORKSPACE_READ_SKIP: ReadonlySet<string> = new Set(["org_app_ui", "org_slack_app_manifest", "org_outlook_admin_consent", "org_connect_registration", "org_collect_scope_options", "org_github_connect_status",
  "org_liv_answers", "org_mcp_server_presets", "org_http_tool_presets", "org_asset_prefs", "collect_claude_run_get", "collect_unit_find", "org_app_activity", "org_classifier_list",
  //   상태와 목록이 아니라 담긴 내용이 나온다(실행 로그 · 자료 표본 · 채널 이름 · 사람의 외부 계정) — 에이전트의 답은 그 채널에 있는 사람이 모두 본다.
  "org_connector_run_log", "org_auto_run_detail", "org_distill_duty_preview", "org_distill_duty_category_preview", "org_source_channels", "org_manager_findings", "org_connector_members"]);
/** reads 는 읽기만 하는 도구인가(mcp-surface 의 mutates === false). 모르면 넘기지 않는다 — 워크스페이스 설정 묶음은 읽기로 확인된 것만 연다. */
export function agentToolAllowed(name: string, reads = false): boolean {
  if (isAppContextTool(name)) return false;
  if (WORKSPACE_READ_RE.test(name)) return reads && !WORKSPACE_READ_SKIP.has(name);
  if (!(AGENT_TOOL_SINGLES.has(name) || AGENT_TOOL_FAMILIES.some((p) => name.startsWith(p)))) return false;
  return !AGENT_TOOL_DENY.some((re) => re.test(name));
}

/**
 * 에이전트가 고를 수 있는 손발(#5827 1단계 · 대표 결정 2026-12-02) — 돌리는 앱의 동의 목록이 아니라 게이트웨이 도구 가운데 허용 목록(agentToolAllowed) 안에서 고른다.
 *  빼는 것: 기록 도구(늘 켜져 있다) · 메타 도구 · 관리자 · 실행 환경 범위 도구(에이전트 구성원은 관리자가 될 수 없다).
 */
export async function agentToolChoices(base: readonly string[] = []): Promise<Array<{ name: string; title: string; description: string; group: string }>> {
  const baseSet = new Set(base);
  const out: Array<{ name: string; title: string; description: string; group: string }> = [];
  for (const c of toolCandidates()) {
    //  기록 도구(늘 켜짐)는 기록 서비스의 등록(toolMeta)으로 뺀다 — base 를 주면 그것도 뺀다(실행 접수는 능력 층의 이름 목록을 준다).
    if (baseSet.has(c.name) || toolMeta(c.name) || !agentToolAllowed(c.name, c.mutates === false)) continue;
    if (c.scope === "admin" || c.scope === "runtime" || c.need?.perm === "admin" || c.need?.perm === "secrets") continue;
    out.push({ name: c.name, title: c.title, description: String(c.description ?? "").split("\n")[0].slice(0, 160), group: toolGroupOf(c.name) });
  }
  return out.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

/** 손발로 받을 수 있는 이름(agent_define 이 본다). */
export async function agentToolNames(base: readonly string[] = []): Promise<Set<string>> {
  return new Set((await agentToolChoices(base)).map((c) => c.name));
}

/** 그 에이전트에게 남긴 피드백(최근 것부터) — 누가 · 언제 · 전달됐나. */
export async function feedbackOf(q: Q, agentId: number, limit = 30): Promise<Row[]> {
  //  표가 아직 없는 롤 창(42P01)에는 빈 목록 — 깨어날 때 받는 글 · 한눈에 보기가 그 몇 분 동안 깨지지 않게(저장점으로 트랜잭션을 지킨다).
  const rows = await readOr(q, "feedback_of", () => q.all(`SELECT f.id, f.author_member AS author, COALESCE(m.display_name, f.author_member) AS author_name, f.body_md, f.created_at, f.delivered_run, f.delivered_at
                         FROM agent_feedback f LEFT JOIN org_member m ON m.id = f.author_member WHERE f.agent_id = $1 ORDER BY f.id DESC LIMIT $2`, [agentId, limit]), () => [] as Row[]);
  return rows.map((f) => ({ id: Number(f.id), author: f.author, author_name: f.author_name, body_md: f.body_md, at: f.created_at, delivered: f.delivered_run != null,
      delivered_run: f.delivered_run == null ? null : Number(f.delivered_run), delivered_at: f.delivered_at }));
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
