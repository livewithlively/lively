// 위탁 태스크 스토어(P2 #869) — org_task CRUD + 리소스-적합 노드 매칭(순수 함수, 테스트 대상).
import { dataStores } from "../db/data-stores.js";
import type { TaskRules } from "./task-rules.js";
import { itemsPool, q, type Db } from "../db/client.js";
import { nodeSupportsAction, type NodeResources } from "./protocol.js";
import { redactTaskResult, redactTaskText } from "./task-secrets.js";   // #4422 저장 직전 가림
import { movesOf, type Move } from "../ai-accounts/delegate.js";   // #6830 다음 AI 계정으로 넘어간 기록(순수)

export type DelegateStatus = "queued" | "running" | "done" | "failed" | "canceled";

export interface DelegateTask {
  id: number; requester: string; requester_session: string | null;
  prompt: string; harness: string; subpath: string; repo: string | null; git_ref: string | null; flags: Record<string, string>;
  need_cpu: number | null; need_ram_mb: number | null; need_disk_mb: number | null;
  needs_docker: boolean; node_pref: string | null; env_lease: boolean;
  /** #4012 T3 — 실행 프로필('context' = 기본 제공 맥락 잡). 없으면 종전 위탁. 구 스키마 행은 undefined 다. */
  exec_profile?: string | null;
  /** #6744 — 이 위탁의 판에 거는 규칙(task-rules.ts 의 TaskRules). 없으면 NULL. */
  run_rules?: unknown;
  /** #6830 — 이 판이 쓰는 AI 계정의 id(ai-accounts/choose.accountId). 없으면 의뢰자 자신의 자격으로 돈다. 정리 업무는 접수할 때, 계정을 넘어간 위탁은 다시 띄울 때 적는다. */
  ai_account?: string | null;
  /** #6830 — 이 위탁을 맡은 에이전트(v6/record/task-agent.agentOfTask). 모르면 없다. */
  agent_key?: string | null;
  agent_binding?: "session" | "schedule" | "collect" | null;
  /** #6830 — 이 위탁을 하는 에이전트의 실행(org_agent_run.id · pg 는 문자열로 준다). 있으면 띄우기 · 지켜보기 · 끝내기를 agent-runtime/delegated-live.ts 가 한다. */
  agent_run?: number | string | null;
  status: DelegateStatus; node_id: string | null; session_id: string | null; task_dir: string | null;
  attempt: number; max_attempts: number; timeout_sec: number;
  node_lost_at: string | null; result: Record<string, unknown> | null; error: string | null;
  created_at: string; started_at: string | null; finished_at: string | null; updated_at: string;
}

export interface NewTask {
  requester: string; requesterSession?: string | null; prompt: string; subpath?: string;
  // 실행 하네스(#1884) — 헤드리스 규약을 아는 키(tasks.ts HEADLESS). 비우면 **DB 기본('claude')** — 구 호출자 무회귀.
  //  값 검증은 호출자(headless-harness.resolveHeadlessHarness · delegate_run 의 400)와 실행 직전 spawnTaskSession 이 한다.
  harness?: string | null;
  repo?: string | null; gitRef?: string | null;
  flags?: Record<string, string>; needCpu?: number | null; needRamMb?: number | null; needDiskMb?: number | null;
  needsDocker?: boolean; nodePref?: string | null; timeoutSec?: number; maxAttempts?: number;
  // #4012 T3 — 실행 프로필('context'). 비우면 컬럼을 안 쓴다(harness 와 같은 규율 — 구 호출자 SQL 무변경).
  execProfile?: string | null;
  // #6744 — 이 위탁의 판에 거는 규칙(task-rules.ts). 비우면 컬럼을 안 쓴다. 게이트웨이 코드만 싣는다 — 사용자 입력을 여기로 넘기지 않는다.
  runRules?: TaskRules | null;
  // #6830 — 이 판이 쓸 AI 계정. 비우면 컬럼을 안 쓴다. 게이트웨이가 고른 것만 싣는다 — 사용자 입력을 여기로 넘기지 않는다.
  aiAccount?: string | null;
  /** #6830 — 이 위탁을 맡은 에이전트. 비우면 컬럼을 안 쓴다. */
  agentKey?: string | null;
  agentBinding?: DelegateTask["agent_binding"];
}

/** 접수 전에도 저장과 같은 시간·자원·배정 조건을 계산한다. 번호나 실행 상태는 만들지 않는다. */
export function taskDraft(input:NewTask) {
  return {
    requester:input.requester,requester_session:input.requesterSession ?? null,prompt:input.prompt,
    subpath:input.subpath ?? "",repo:input.repo ?? null,git_ref:input.gitRef ?? null,flags:input.flags ?? {},
    need_cpu:input.needCpu ?? null,need_ram_mb:input.needRamMb ?? null,need_disk_mb:input.needDiskMb ?? null,
    needs_docker:!!input.needsDocker,node_pref:input.nodePref ?? null,
    timeout_sec:Math.min(Math.max(60,input.timeoutSec ?? 3600),6*3600),max_attempts:Math.min(Math.max(1,input.maxAttempts ?? 2),5),
    harness:(input.harness ?? "").trim() || "claude",exec_profile:(input.execProfile ?? "").trim() || null,
    agent_key:input.agentKey ?? null,agent_binding:input.agentKey ? input.agentBinding ?? null : null,
  };
}
export type TaskDraft=ReturnType<typeof taskDraft>;

export async function createTask(input:NewTask):Promise<DelegateTask> {
  const draft=taskDraft(input);
  const harness = (input.harness ?? "").trim();   // 빈 값은 컬럼을 아예 안 써서 DB DEFAULT 가 살아 있게 한다
  const execProfile = (input.execProfile ?? "").trim();
  const extraCols = [...(harness ? ["harness"] : []), ...(execProfile ? ["exec_profile"] : []), ...(input.runRules ? ["run_rules"] : []), ...(input.aiAccount ? ["ai_account"] : []), ...(input.agentKey ? ["agent_key"] : []), ...(input.agentBinding && input.agentKey ? ["agent_binding"] : [])];
  const extraVals = [...(harness ? [harness] : []), ...(execProfile ? [execProfile] : []), ...(input.runRules ? [JSON.stringify(input.runRules)] : []), ...(input.aiAccount ? [input.aiAccount] : []), ...(input.agentKey ? [input.agentKey] : []), ...(input.agentBinding && input.agentKey ? [input.agentBinding] : [])];
  const insert = async (db: Db): Promise<DelegateTask> => (await q(dataStores.agents(db),
    `INSERT INTO org_task(requester, requester_session, prompt, subpath, repo, git_ref, flags, need_cpu, need_ram_mb, need_disk_mb,
                          needs_docker, node_pref, timeout_sec, max_attempts${extraCols.map((c) => `, ${c}`).join("")})
       VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14${extraVals.map((_, i) => `,$${15 + i}`).join("")}) RETURNING *`,
    [draft.requester, draft.requester_session, draft.prompt, draft.subpath, draft.repo, draft.git_ref,
     JSON.stringify(draft.flags), draft.need_cpu, draft.need_ram_mb, draft.need_disk_mb,
     draft.needs_docker, draft.node_pref, draft.timeout_sec, draft.max_attempts,
     ...extraVals],
  ))[0] as DelegateTask;
  //  위탁과 정리 업무는 에이전트의 실행으로 돈다(#6830). 접수 기록과 실행을 한 거래로 만든다 — 실행 없는 접수 기록이 남으면 아무도 끝내지 않는다. 노드 작업과 앱의 실행은 이 길이 아니다.
  if (!execProfile || execProfile === "context") {
    const live = await import("../agent-runtime/delegated-live.js");
    if (await live.takesDelegated(harness || "claude")) return live.acceptDelegated(insert);
  }
  return insert(itemsPool);
}

export async function getTask(id: number): Promise<DelegateTask | undefined> {
  const r = await itemsPool.query(`SELECT * FROM org_task WHERE id=$1`, [id]);
  return r.rows[0] as DelegateTask | undefined;
}

export async function listTasks(opts: { requester?: string; status?: DelegateStatus; limit?: number }): Promise<DelegateTask[]> {
  const cond: string[] = []; const args: unknown[] = [];
  if (opts.requester) { args.push(opts.requester); cond.push(`requester=$${args.length}`); }
  if (opts.status) { args.push(opts.status); cond.push(`status=$${args.length}`); }
  args.push(Math.min(opts.limit ?? 50, 200));
  const r = await itemsPool.query(
    `SELECT * FROM org_task ${cond.length ? "WHERE " + cond.join(" AND ") : ""} ORDER BY id DESC LIMIT $${args.length}`, args);
  return r.rows as DelegateTask[];
}

/** 끝나지 않은 위탁의 상태 — 그 밖(done·failed·canceled)은 종결이다(org_task.status CHECK). */
export const OPEN_TASK_STATUSES: readonly DelegateStatus[] = ["queued", "running"];

/** #6128 앱이 게이트웨이 안에서 스스로 돌리는 작업의 실행 프로필(app-task.ts). 배정하거나 지켜볼 것이 없어 아래 조회들이 뺀다. */
export const APP_PROFILE = "app";
const NOT_APP = `COALESCE(exec_profile,'') <> '${APP_PROFILE}'`;

/**
 * 그 위탁 행 + 끝나지 않은 위탁 행 전부 — 위탁 워크트리 회수가 «같은 작업 폴더를 쓰는 끝나지 않은 다른 위탁» 을
 *  가르는 재료다(task-worktree-reclaim.openTaskSharingWorkspace). 판정은 호출부가 한다 — 여기서 경로를 비교하지 않는다.
 *  ⚠ queued 행은 task_dir 이 비어 있다(createTask·requeue 는 안 채운다 — 배정 중인 위탁이 바로 그 상태다).
 *  id 는 문자열로 준다(BIGSERIAL — pg 는 어차피 문자열로 준다. 숫자·문자열이 섞인 비교를 호출부가 한 모양으로 하게).
 */
export async function workspaceTaskRows(selfId: number | string): Promise<Array<{ id: string; status: DelegateStatus; subpath: string; task_dir: string | null }>> {
  const r = await itemsPool.query(
    `SELECT id::text AS id, status, subpath, task_dir FROM org_task WHERE id = $1 OR (status = ANY($2::text[]) AND ${NOT_APP})`,
    [String(selfId), [...OPEN_TASK_STATUSES]]);
  return r.rows as Array<{ id: string; status: DelegateStatus; subpath: string; task_dir: string | null }>;
}

export async function queuedTasks(): Promise<DelegateTask[]> {
  const r = await itemsPool.query(`SELECT * FROM org_task WHERE status='queued' AND ${NOT_APP} ORDER BY id LIMIT 20`);
  return r.rows as DelegateTask[];
}
/** 스케줄러가 곧바로 띄우고 지켜보는 판. 에이전트의 실행으로 도는 위탁은 그쪽(agent-runtime/delegated-live)이 끝을 맞추므로 뺀다(#6830 — 칸이 아직 없을 수 있어 to_jsonb 로 읽는다). */
export async function runningTasks(): Promise<DelegateTask[]> {
  const r = await itemsPool.query(`SELECT * FROM org_task WHERE status='running' AND ${NOT_APP} AND to_jsonb(org_task)->>'agent_run' IS NULL ORDER BY id`);
  return r.rows as DelegateTask[];
}
/** 그 컴퓨터에서 도는 위탁의 작업 폴더 — 정리 작업에 실어 보낸다(#6830). 노드 에이전트가 다시 뜨면 제가 띄운 판의 목록이 비어, 도는 위탁의 저장소 폴더를 지울 수 있다. */
export async function openTaskDirsOn(nodeId: string): Promise<string[]> {
  return (await q(itemsPool, `SELECT task_dir FROM org_task WHERE status='running' AND node_id=$1 AND task_dir IS NOT NULL AND COALESCE(exec_profile,'') NOT IN ('action','app')`, [nodeId])).map((r) => String(r.task_dir));
}
// 노드별 점유 슬롯(스케줄 시 용량 계산) — running + 이번 tick 에 막 배정된 것 포함(호출부 인메모리 가산).
//  #6097 — 노드 작업(exec_profile='action')은 **세지 않는다**. 하네스 위탁과 슬롯을 따로 쓴다: 멤버 노드 슬롯은 1 이라 같이 세면
//   디스크가 찰 때(대개 LLM 위탁이 돌고 있다) 정리가 10분 대기 뒤 실패하고, 반대로 정리가 위탁을 막는다. 노드 작업의 상한(노드당 1)은
//   DB 부분 유니크 인덱스가 지킨다(org_task_action_node_uniq).
export async function runningCountByNode(): Promise<Map<string, number>> {
  const r = await itemsPool.query(`SELECT node_id, count(*)::int AS n FROM org_task WHERE status='running' AND COALESCE(exec_profile,'') <> 'action' AND ${NOT_APP} GROUP BY node_id`);
  return new Map((r.rows as Array<{ node_id: string; n: number }>).map((x) => [x.node_id, x.n]));
}

/**
 * 실행 중인 태스크 수 — 쓰는 AI 계정·하네스·작업 폴더 접두로 좁힌다(#4012 T2: 같은 로그인의 codex 샌드박스 판은 한 번에 하나).
 *  계정을 적지 않은 판은 의뢰자의 ChatGPT 로그인으로 돈다(#6830) — 둘이 같은 로그인이면 함께 센다.
 *  `except` 는 지금 배정하려는 태스크 자신(재시도 중인 행이 자기를 세지 않게).
 */
export async function runningCountFor(o: { account: string; harness: string; taskDirPrefix: string; except?: number }, db: Db = itemsPool): Promise<number> {
  const like = `${o.taskDirPrefix.replace(/[\\%_]/g, "\\$&")}/%`;
  const r = await db.query(
    `SELECT count(*)::int AS n FROM org_task
      WHERE status='running' AND COALESCE(ai_account, 'login:openai:' || requester)=$1 AND harness=$2 AND task_dir LIKE $3 ESCAPE '\\' AND id <> $4`,
    [o.account, o.harness, like, o.except ?? 0]);
  return Number((r.rows[0] as { n?: number } | undefined)?.n ?? 0);
}

/**
 * 배정한 판을 running 으로 기록한다. **행이 아직 queued 일 때만** 쓰고, 썼는지를 돌려준다.
 *  false = 다른 게이트웨이 프로세스가 먼저 running 으로 기록했거나 그 사이 취소됐다 — 호출부가 방금 띄운 판을 거둔다.
 *  ⚠ 조건 없이 쓰면 두 번째 기록이 첫 판의 좌표를 덮어 그 판이 고아가 되고, 취소된 행이 running 으로 뒤집힌다.
 */
export async function markRunning(id: number, nodeId: string, sessionId: string, taskDir: string, use: { account: string; from: string } | null = null): Promise<boolean> {
  //  use(#6830) = 다음 AI 계정으로 넘어간 판이 쓰는 계정과, 그것이 어느 자리의 것인지. 배포 중에는 칸이 아직 없을 수 있어 있을 때만 쓴다.
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_task SET status='running', node_id=$2, session_id=$3, task_dir=$4,${use ? " ai_account=$5, result=COALESCE(result,'{}'::jsonb) || $6::jsonb," : ""}
        attempt=attempt+1, started_at=now(), node_lost_at=NULL, updated_at=now() WHERE id=$1 AND status='queued'
      RETURNING tenant_id`,
    [id, nodeId, sessionId, taskDir, ...(use ? [use.account, JSON.stringify({ account_from: use.from })] : [])]);
  if (!r.rows.length) return false;
  // #1631 — 위탁 세션을 **그 태스크의 워크스페이스에 묶는다.** 사람 세션은 라우트(recordSessionTenant)가 묶지만 위탁은
  //  노드가 띄우고 여기서 처음 세션 id 를 알게 된다. 안 묶으면 그 세션의 MCP 호출(x-lively-session → gw_session_map)이
  //  primary 로 떨어져, 증류 배치가 **다른 워크스페이스의 자료 id·분류 key 를 보고 저장을 거부**한다
  //  (실측 2026-08-30 dev: 페르소나 워크스페이스의 distill 잡 #78 — 지식 본문은 뽑았는데 "원래 대상 워크스페이스에서 돌려 달라"로 차단).
  //  primary 는 묶지 않는다(행 없음 = primary 가 이미 규약). 실패는 로그만 — 태스크는 이미 돌고 있다.
  const tenantId = String((r.rows[0] as { tenant_id?: string } | undefined)?.tenant_id ?? "");
  if (tenantId) {
    const { PRIMARY_TENANT_ID, setSessionWorkspace } = await import("../org/tenancy/registry.js");
    if (tenantId !== PRIMARY_TENANT_ID) {
      await setSessionWorkspace(sessionId, tenantId)
        .catch((e) => console.warn(`[task-store] 위탁 세션 워크스페이스 바인딩 실패(task ${id}, ${sessionId}): ${(e as Error)?.message ?? e}`));
    }
  }
  return true;
}
/** #6097 노드 작업 행의 실행 프로필 값. */
export const ACTION_PROFILE = "action";

/**
 * 노드 작업 행을 넣는다(#6097). 같은 노드에 queued/running 노드 작업이 이미 있으면 **넣지 않고 null** —
 *  부분 유니크 인덱스(org_task_action_node_uniq)가 원자적으로 가른다(메모리 카운터·잡당 SELECT→INSERT 가드는 수동 [정리]·자동 잡·
 *  청/녹 이중 발사를 서로 못 본다). 대상 없는 ON CONFLICT DO NOTHING — `ON CONFLICT (node_pref)` 는 tenant_id 가 붙은 인덱스를
 *  추론하지 못한다(db/tenant-column.ts 머리말).
 */
export async function createActionTask(input: {
  requester: string; requesterSession: string | null; nodeId: string; action: string; params: Record<string, unknown>;
  timeoutSec?: number;
}): Promise<DelegateTask | null> {
  const r = await dataStores.agents(itemsPool).query(
    `INSERT INTO org_task(requester, requester_session, prompt, harness, subpath, flags, node_pref, timeout_sec, max_attempts, exec_profile)
       VALUES($1, $2, $3, 'action', '', $4::jsonb, $5, $6, 1, $7)
     ON CONFLICT DO NOTHING RETURNING *`,
    [input.requester, input.requesterSession, JSON.stringify(input.params), JSON.stringify({ action: input.action }),
     input.nodeId, Math.min(Math.max(60, input.timeoutSec ?? 900), 3600), ACTION_PROFILE]);
  return (r.rows[0] as DelegateTask | undefined) ?? null;
}

/** (순수) 노드 작업 결과 줄(요약 문자열 = 러너의 마지막 result JSON)에서 크론·화면에 실을 수치만 뽑는다. 못 읽으면 null. */
export function nodeActionFeedback(summary: unknown): Record<string, unknown> | null {
  if (typeof summary !== "string" || !summary.trim().startsWith("{")) return null;
  try {
    const j = JSON.parse(summary) as Record<string, unknown>;
    if (j?.type !== "result") return null;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const out: Record<string, unknown> = { outcome: typeof j.outcome === "string" ? j.outcome.slice(0, 40) : null, ok: j.ok === true };
    for (const k of ["need_bytes", "picked_bytes", "freed_bytes", "shortfall_bytes", "total_bytes", "free_bytes"]) if (num(j[k]) != null) out[k] = num(j[k]);
    if (j.cached === true) out.cached = true;
    return out;
  } catch { return null; }
}

/** 행이 아직 이 모습일 때만 닫는다 — owner = 이 프로세스가 맡은 앱 작업 · run = 이 세션으로 도는 판 · "queued" = 줄에 있는 위탁. 그 사이 취소됐거나 다른 쪽이 이어받았으면 손대지 않는다. */
export type OnlyWhile = { owner: string } | { run: string | null } | "queued";
/** 닫았으면 true. only 를 주지 않으면 지금 상태를 보지 않고 닫는다. */
export async function markFinished(id: number, ok: boolean, result: Record<string, unknown>, error?: string | null, only?: OnlyWhile): Promise<boolean> {
  const closed = await closeTask(itemsPool, id, ok, result, error, only);
  if (closed) await afterClosed(closed);
  return !!closed;
}
/** 닫은 위탁 — 뒤따르는 일(afterClosed)에 넘긴다. */
export interface ClosedTask { id: number; ok: boolean; result: Record<string, unknown>; error: string | null; session: string | null; profile: string | null }
/** 행만 닫는다. 거래 안에서 닫았으면 뒤따르는 일은 그 거래가 끝난 뒤에 한다. null = 이미 끝났거나(취소) only 가 맞지 않아 손대지 않았다. */
export async function closeTask(db: Db, id: number, ok: boolean, result: Record<string, unknown>, error?: string | null, only?: OnlyWhile): Promise<ClosedTask | null> {
  //  저장 직전 가림(#4422) — 결과·실패 문장은 delegate_status·delegate_list·크론 화면으로 그대로 읽힌다. 배정 실패 기록(last_assign)을
  //   옮겨 싣는 자리(대기 상한)도 여기를 지나므로, 가림이 들어가기 전에 쌓인 옛 행의 원문도 이 겹에서 걸러진다.
  //   규칙은 redactTaskResult 한 곳 — last_assign 은 전체, AI 가 쓴 요약은 토큰 모양만(산문을 망가뜨리지 않게).
  const safeError = error == null ? null : redactTaskText(error);
  const [and, arg] = !only ? [" AND status IN ('queued','running')", []] : only === "queued" ? [" AND status='queued'", []]
    : "owner" in only ? [" AND status='running' AND flags->>'owner' = $5", [only.owner]] : [" AND status='running' AND session_id IS NOT DISTINCT FROM $5", [only.run]];
  const [row] = await q(dataStores.agents(db),
    `UPDATE org_task SET status=$2, result=$3::jsonb, error=$4, finished_at=now(), updated_at=now()
      WHERE id=$1${and}
      RETURNING requester_session, exec_profile`,
    [id, ok ? "done" : "failed", JSON.stringify(redactTaskResult(result)), safeError, ...arg]) as Array<{ requester_session?: string | null; exec_profile?: string | null }>;
  if (!row) return null;   // 그 사이 취소됐거나 남이 이어받았다(node/app-task.ts) — 결과도 되돌리기도 그쪽의 일이다
  return { id, ok, result, error: safeError, session: row.requester_session ?? null, profile: row.exec_profile ?? null };
}
/** 닫은 뒤의 일 — 그 위탁을 낸 정기 작업에 결과를 알리고, 실패한 배치의 판정 기록을 되돌린다. */
export async function afterClosed({ id, ok, result, error: safeError, session, profile }: ClosedTask): Promise<void> {
  // 크론 되먹임 — 이 태스크를 낸 잡이 있으면 **실제 결과**를 org_cron 에 적는다(cron-task-feedback 머리말:
  //  헤드리스 액션은 «접수 성공»을 ok 로 반환하므로, 이 되먹임이 없으면 죽은 잡이 계속 정상으로 보인다).
  //  이 자리인 이유: 종결 경로(정상·타임아웃·무출력 stall·노드 유실·자격 없음·대기 초과)가 전부 여길 지난다.
  //  동적 import — 스케줄러는 게이트웨이 쪽 모듈이고 이 파일은 노드 경계 가까이에 있다(같은 파일의 관례).
  //  ⚠ 실패 문장은 **가린 것**(safeError)만 넘긴다 — 되먹임은 org_cron.last_summary(크론 화면)와 경보 웹훅(조직 밖 채널)으로
  //   나간다. 원문을 넘기면 위 #4422 가림을 이 길로 우회해 토큰이 새어 나간다.
  try {
    const { cronJobIdOf, recordCronTaskOutcome, recordCronNodeAction } = await import("../scheduler/cron-task-feedback.js");
    const jobId = cronJobIdOf(session);
    if (jobId) await recordCronTaskOutcome({ jobId, taskId: id, ok, error: safeError });
    //  #6097 노드 작업이면 결과 수치(outcome · 확보 · 부족)를 별도 키(node_action)로 덧댄다 — 기존 `summary.skipped` 는
    //   «이번 회차 건너뜀» 문자열 뜻이라 쓰지 않는다. 노드 화면이 이 값을 읽는다. 수치만이라 가림과 무관하다.
    const nodeAction = profile === ACTION_PROFILE ? nodeActionFeedback(result?.summary) : null;
    if (jobId && nodeAction) await recordCronNodeAction({ jobId, taskId: id, nodeAction });
  } catch { /* 되먹임은 관측일 뿐 — 실패해도 태스크 종결은 유효하다 */ }
  // #1289 증류 배치가 실패하면 '판정함' 기록을 되돌린다 — 안 그러면 그 자료들이 아무도 안 본 채로 인박스에서
  //  영구히 빠진다(유실). 배치를 낸 시점에 기록하는 대가로 여기서 되돌려 균형을 맞춘다.
  //  증류와 무관한 위탁이면 지울 행이 없어 no-op. 테이블 부재(구버전 스키마)는 삼킨다.
  if (!ok) {
    try { await dataStores.brain(itemsPool).query(`DELETE FROM org_distiller_seen WHERE task_id=$1`, [id]); }
    catch { /* 테이블 없음 등 — 무해 */ }
    //  방치 배치의 기록도 같은 이유로 되돌린다 — 레인이 없어 별 테이블에 남기므로 위 DELETE 가 못 지운다.
    try { await dataStores.brain(itemsPool).query(`DELETE FROM org_stranded_seen WHERE task_id=$1`, [id]); }
    catch { /* 테이블 없음 등 — 무해 */ }
    //  분류기 표식도 같은 축이다(#3994 T5 · #968) — 종전엔 이 되돌리기가 없어서, 실패한 분류 배치의
    //   지식이 «봤음» 으로 남아 인박스에서 영구히 빠졌다(실측 942건이 미분류인데 backlog 0).
    try { await dataStores.brain(itemsPool).query(`DELETE FROM org_classifier_seen WHERE task_id=$1`, [id]); }
    catch { /* 테이블 없음 등 — 무해 */ }
  }
}

/** 다음 배정을 기다리게 한 원인도 같은 거래에 기록할 수 있도록 작성과 저장을 나눈다. */
export function assignmentFailure(code:string|null,reason:string|null) {
  return {last_assign:{code,reason:reason==null ? null : redactTaskText(reason),at:new Date().toISOString()}};
}

/**
 * 배정이 왜 안 됐는지를 그 태스크에 적어 둔다(#3994 T5 · #968).
 *
 * 대기 상한으로 죽을 때 사람이 보는 문장은 «적합 노드 없음» 한 줄이었다 — 정작 마지막 시도가
 *  «하네스를 보고한 노드 없음» 이었는지 «스폰 예외» 였는지는 **어디에도 안 남았다**. 실패 문장이
 *  원인을 못 담으면 사람은 10분마다 같은 추측을 반복한다.
 *
 * queued 인 동안만 덮어쓴다 — 이미 끝난 태스크의 결과를 뒤늦은 시도 기록으로 덮지 않는다.
 */
export async function noteAssignFailure(id: number, code: string | null, reason: string | null): Promise<void> {
  //  in_flight 는 다른 경로가 이 태스크를 띄우는 중이라 못 간 이유가 아니다 — 적으면 이미 running 인 행의 result 에 미배정 사유가 끼어든다.
  if (code === "in_flight") return;
  //  #4422 — 이 문장은 스폰 오류 원문이다(Node execFile 의 "Command failed: <argv 전체>"). 스폰 쪽이 이미 가렸어도 **저장 직전에
  //   한 번 더** 가린다: 구 번들 노드는 가리지 않은 원문을 RPC 로 돌려준다(2026-09-22 윈도우 노드 — 토큰이 여기 평문으로 저장됐다).
  const mark = JSON.stringify(assignmentFailure(code,reason));
  try {
    await dataStores.agents(itemsPool).query(
      `UPDATE org_task SET result = COALESCE(result,'{}'::jsonb) || $2::jsonb, updated_at=now()
       WHERE id=$1 AND status='queued'`, [id, mark]);
  } catch { /* 비치명 — 배정 자체를 막지 않는다 */ }
}
/**
 * 재큐 — 노드 유실 등으로 다른 노드에 다시 배정한다.
 *
 * ⚠ `session_id` 를 비우므로 **직전 시도의 세션 좌표가 사라진다.** 그 노드가 돌아왔을 때 세션이 살아 있으면
 *  아무도 그것을 그 태스크와 잇지 못한다(영구 고아). 중앙은 오프라인 노드의 세션을 지울 수단이 없으므로
 *  최소한 **좌표를 결과에 남겨** 나중에 추적할 수 있게 한다(#1675 리뷰 후속).
 */
export async function requeue(id: number, orphan?: { node: string | null; session: string | null }, o: { dropAccount?: boolean } = {}, db: Db = itemsPool): Promise<void> {
  //  처음부터 다시 도는 것이라 앞에서 다음 AI 계정으로 넘어간 기록도 비운다(#6830). dropAccount = 그때 적은 계정도 비운다(배포 중에는 칸이 아직 없을 수 있어 있을 때만 쓴다).
  const mark = JSON.stringify({ requeued_at: new Date().toISOString(), ...orphanMark(orphan) });
  await dataStores.agents(db).query(
    `UPDATE org_task SET status='queued', node_id=NULL, session_id=NULL, task_dir=NULL, node_lost_at=NULL,${o.dropAccount ? " ai_account=NULL," : ""}
        result = (COALESCE(result,'{}'::jsonb) - '{account_moves,account_from,retry_on}'::text[]) || $2::jsonb,
        updated_at=now() WHERE id=$1`, [id, mark]);
}
const orphanMark = (o?: { node: string | null; session: string | null } | null): Record<string, unknown> => (o?.session ? { orphan_session: { node: o.node, session: o.session } } : {});

/**
 * 계정 탓에 끝난 판을 거두고, 같은 컴퓨터에서 다음 AI 계정으로 돌게 다시 줄을 세운다(#6830). 넘어간 까닭은 결과(account_moves)에 쌓인다.
 *  어느 계정으로 돌지는 다시 띄울 때 고른다(use = 여기서 정해 두는 것 — 중앙 샌드박스의 정리 업무는 접수할 때처럼 미리 고른다). 노드를 잃고 다시 해 볼 횟수(max_attempts)는 쓰지 않는다. orphan = 걷지 못한 앞 판의 세션.
 *  false = 그 사이 취소됐거나 다른 쪽이 먼저 닫았다.
 */
export async function requeueOnAccount(id: number, o: { session: string | null; node: string; move: Move; use?: { account: string; from: string } | null; orphan?: { node: string | null; session: string | null } | null }, db: Db = itemsPool): Promise<boolean> {
  const r = await dataStores.agents(db).query(
    `UPDATE org_task SET status='queued', node_id=NULL, session_id=NULL, task_dir=NULL, node_lost_at=NULL, ai_account=$5, max_attempts=max_attempts+1,
        result = (COALESCE(result,'{}'::jsonb) - '{last_assign,account_from}'::text[]) || $3::jsonb
          || jsonb_build_object('account_moves', CASE WHEN jsonb_typeof(result->'account_moves')='array' THEN result->'account_moves' ELSE '[]'::jsonb END || $4::jsonb),
        updated_at=now() WHERE id=$1 AND status='running' AND session_id IS NOT DISTINCT FROM $2`,
    [id, o.session, JSON.stringify({ retry_on: o.node, requeued_at: new Date().toISOString(), ...(o.use ? { account_from: o.use.from } : {}), ...orphanMark(o.orphan) }), JSON.stringify([o.move]), o.use?.account ?? null]);
  return !!r.rowCount;
}
/** 줄을 선 때 — 다시 선 줄이면 그때부터다(대기 상한은 줄마다 잰다). */
export const queuedAt = (t: Pick<DelegateTask, "created_at" | "result">): number => {
  const again = Date.parse(String(t.result?.requeued_at ?? ""));
  return Number.isFinite(again) ? again : new Date(t.created_at).getTime();
};
/** 다음 AI 계정으로 넘어간 기록 — 종결은 결과를 통째로 새로 적으므로 옮겨 싣는다. */
export const movedNote = (t: Pick<DelegateTask, "result">): Record<string, unknown> => {
  const moves = movesOf(t.result);
  return moves.length ? { account_moves: moves, ...(t.result?.account_from ? { account_from: t.result.account_from } : {}) } : {};
};
/** 끝나지 않은 위탁을 취소로 닫는다. 그 사이 끝났으면 false — 적힌 결과를 지우지 않는다. */
export async function markCanceled(id: number, db: Db = itemsPool): Promise<boolean> {
  return !!(await dataStores.agents(db).query(`UPDATE org_task SET status='canceled', finished_at=now(), updated_at=now() WHERE id=$1 AND status IN ('queued','running')`, [id])).rowCount;
}
export async function setNodeLost(id: number, lost: boolean): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_task SET node_lost_at=${lost ? "now()" : "NULL"}, updated_at=now() WHERE id=$1`, [id]);
}

// ── 리소스-적합 매칭(§10, 순수 함수) ──
//  후보 = online·enabled + (node_pref 일치) + **하네스 지원**(#1884) + (needs_docker→hasDocker) + 용량 슬롯 여유 + 리소스 적합.
//  적합: mem_free ≥ need_ram(+여유 512MB) · disk_free ≥ need_disk(+1GB) · 유휴코어(cpus−load1) ≥ need_cpu(soft).
//  점수 = 남는 메모리 큰 순(단순 최빈 자원) — central 은 저용량 워커(⑶·§9-8)라 동점 시 후순위.
export interface SchedulableNode {
  id: string; kind: string; central?: boolean; hasDocker: boolean;
  res: NodeResources | null; capacity: number; running: number;
  /** #6097 — 노드가 선언한 능력(org_node.agent_caps). 노드 작업 행은 하네스 대신 이것으로 거른다(`action:<key>@<v>` ∧ runAction). */
  caps?: readonly string[];
  /** 이 노드가 실제로 띄울 수 있는 하네스(#1884) — 원격=hello 가 보고한 agent_harnesses(미보고면 기준선) · 중앙=detectHarnesses.
   *  종전엔 이 축이 없어 codex 위탁이 claude 만 깔린 노드에 배정돼 즉사했다(리소스는 남아도 바이너리가 없다). */
  harnesses: readonly string[];
}
/** 에이전트의 실행으로 도는 위탁을 띄울 줄 아는 컴퓨터인가(#6830) — 연결한 컴퓨터는 그 연산이 든 판이어야 한다. 옛 판은 스스로 갱신한다. */
export const runsWork = (n: Pick<SchedulableNode, "central" | "caps">): boolean => !!n.central || !!n.caps?.includes("runWork");
export function matchNode(task: Pick<DelegateTask, "need_cpu" | "need_ram_mb" | "need_disk_mb" | "needs_docker" | "node_pref" | "harness" | "agent_run"> & { exec_profile?: string | null; flags?: Record<string, string> | null },
  nodes: SchedulableNode[], requiresRunner=!!task.agent_run): SchedulableNode | null {
  const isAction = task.exec_profile === ACTION_PROFILE;
  const fit = nodes.filter((n) => {
    if (task.node_pref && n.id !== task.node_pref) return false;
    if (isAction) {
      //  #6097 노드 작업 — 하네스가 아니라 그 작업을 받겠다고 선언했는가(runAction ∧ action:<key>@<v>). 중앙은 받지 않는다.
      if (n.central || !nodeSupportsAction(n.caps, String(task.flags?.action ?? ""))) return false;
      return true;   // 슬롯 상한은 DB 유니크 인덱스가 지킨다 · 자원 조건은 없다(정리는 공간을 쓰지 않고 만든다)
    }
    if (requiresRunner && !runsWork(n)) return false;
    if (!n.harnesses.includes(task.harness)) return false;   // 그 하네스가 없는 노드 — "모르면 못 한다고 본다"(protocol.nodeHarnesses)
    if (task.needs_docker && !n.hasDocker) return false;
    if (n.running >= n.capacity) return false;
    if (!n.res) return task.need_ram_mb == null && task.need_disk_mb == null && task.need_cpu == null;
    if (task.need_ram_mb != null && n.res.mem_free_mb < task.need_ram_mb + 512) return false;
    if (task.need_disk_mb != null && n.res.disk_free_mb < task.need_disk_mb + 1024) return false;
    if (task.need_cpu != null && Math.max(0, n.res.cpus - n.res.load1) < task.need_cpu) return false;
    return true;
  });
  if (!fit.length) return null;
  fit.sort((a, b) => {
    const am = a.res?.mem_free_mb ?? 0, bm = b.res?.mem_free_mb ?? 0;
    if (bm !== am) return bm - am;
    return (a.central ? 1 : 0) - (b.central ? 1 : 0); // 동점이면 central 후순위(오프로드 취지)
  });
  return fit[0];
}
