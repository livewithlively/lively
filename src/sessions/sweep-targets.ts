// 매니지드 요청 한 번에 정비가 여럿 돌아온다. 대상이 없다는 사실을 한 번에 확인한다.
// 읽는 범위는 요청의 테넌트(itemsPool의 RLS). 다음 주기에는 반드시 다시 확인한다.
import { ENDED_TURNS } from "../agent-runtime/ended-turns.js";
import { itemsPool } from "../db/client.js";
import { currentTenant } from "../org/tenant-context.js";
import { SystemWorkQueue } from "../scheduler/system-work.js";
import { logger } from "../log.js";

// 실제 작업보다 넓은 조건이어도 된다. 종료 후 자원 회수가 남은 행도 대상이다.
// 아래 고정 문자열만 SQL에 넣는다. 요청·설정에서 온 값을 섞지 않는다.
const targets = new Map([
  ["agent-job-sweep", "org_agent_job WHERE status IN ('queued','starting','running') OR reaped = false"],
  ["ai-run-sweep", "org_app_ai_run WHERE status IN ('queued','running')"],
  ["agent-run-sweep", "org_agent_run r WHERE r.ended_at IS NULL OR NOT r.policy_closed OR EXISTS (SELECT 1 FROM org_agent_event e WHERE e.run_id = r.id AND e.delivered_at IS NULL AND NOT e.dropped)"],
  ["agent-run-prune", "(SELECT 1 FROM org_agent_inbound UNION ALL SELECT 1 FROM org_app_function_call) old"],
  ["execution-move", `(SELECT 1 FROM org_execution_lease WHERE revoked_at IS NULL
    UNION ALL SELECT 1 FROM org_execution_transfer WHERE stage NOT IN ('running','aborted') OR (stage='aborted' AND payload->>'releasePending'='true')
      OR (stage='running' AND run_ref LIKE 'box-%' AND NOT COALESCE(note,'{}'::jsonb) ? 'told' AND updated_at>now()-interval '1 day')
    UNION ALL SELECT 1 FROM session_run WHERE ended_at IS NULL AND (source='local' OR (settings->>'delivery' IN ('accepted','delivered') AND (started_at>now()-interval '1 day'
      OR (settings ? 'outbox' AND NOT EXISTS (SELECT 1 FROM org_session_outbox o WHERE o.id=(session_run.settings->>'outbox')::bigint AND o.status IN ('queued','sending'))))))
    UNION ALL SELECT 1 FROM session_run WHERE ended_at>now()-interval '10 minutes' AND NOT COALESCE(settings,'{}'::jsonb) ? 'counted'
    UNION ALL SELECT 1 FROM (${ENDED_TURNS}) ended) execution_move`],
  ["app-job-sweep", "org_app_job WHERE status IN ('queued','dispatched','running')"],
  ["login-job-reap", "org_login_job WHERE status IN ('starting','running') OR reaped = false"],
  ["app-job-prune", "org_app_job WHERE ended_at IS NOT NULL"],
  ["app-call-sweep", "org_app_call"],
  ["draft-release", "project WHERE level = 'project' AND draft"],
  ["conv-index", "session_log"],
  ["session-card", "session_msg_cursor WHERE indexed_to > 0"],
]);

type Query = (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;

// 대상 조회 자체도 공유 풀에 몰리지 않게 한다. 조건이 다른 두 조회는 합치지 않는다.
const probes = new SystemWorkQueue(2);
let probeId = 0;
const queryTargets: Query = async sql => {
  let rows: Record<string, unknown>[] = [];
  await probes.submit(currentTenant()?.id ?? "", String(++probeId), async () => {
    rows = (await itemsPool.query(sql)).rows;
  });
  return { rows };
};

/** 대상을 확인하는 동안에도 알림·세션 회수 등 무관한 정비는 바로 시작한다. */
export async function dispatchSweeps<T extends { key: string }>(
  due: readonly T[],
  launch: (job: T) => void,
  query: Query = queryTargets,
): Promise<void> {
  const pending: T[] = [];
  const checks: string[] = [];
  for (const job of due) {
    const from = targets.get(job.key);
    if (!from) { launch(job); continue; }
    pending.push(job);
    checks.push(`EXISTS (SELECT 1 FROM ${from}) AS "${job.key}"`);
  }
  if (!pending.length) return;

  let result: Record<string, unknown> | undefined;
  try {
    result = (await query(`SELECT ${checks.join(", ")}`)).rows[0];
  } catch (err) {
    // 스키마 교대 등으로 판정이 실패해도 개별 정비의 회수·재시도를 잃지 않는다.
    logger.warn({ code: (err as { code?: string })?.code }, "정비 대상 조회 실패 — 이번 주기는 개별 확인");
  }
  for (const job of pending) {
    if (result?.[job.key] !== false) launch(job);
  }
}
