// 에이전트의 신원은 이어진 구성원(agent.member_id)이다. 그 전에 쓰던 참조가 얼마나 남았는지 센다(#6933).
//  세기만 한다. 값을 지우거나 고치지 않는다. 구성원 연결은 다음 실행이나 화면 조회 때 생긴다(agent-member.ensureAgentMember).
import type { Pool, PoolClient } from "pg";

interface Named { count: number; keys: string[] }
export interface LegacyIdentity {
  /** 물러나지 않았는데 구성원이 이어지지 않은 에이전트. */
  agents_without_member: Named;
  /** 예전 담당 앱(agent.app_id)이 적힌 에이전트. 요청 권한은 requesters 로 옮겼고 이 값으로는 판정하지 않는다. */
  agents_with_app: Named;
  /** 에이전트가 적혔는데 그 구성원이 아니라 앱의 토큰으로 돈 작업. running 은 아직 끝나지 않은 것. */
  app_token_jobs: { count: number; running: number; last_at: string | null };
}

const KEYS = 20;

/** 부르는 쪽의 웍스만 센다. 부팅은 소유자 연결이라 모든 웍스를 센다. */
export async function legacyIdentity(db: Pick<Pool | PoolClient, "query">): Promise<LegacyIdentity> {
  const r = (await db.query(`WITH a AS (SELECT key, id, member_id IS NULL AND stage <> 'retired' AS bare, COALESCE(app_id,'') <> '' AS app FROM agent),
      j AS (SELECT status, COALESCE(ended_at, created_at) AS at FROM org_agent_job w WHERE w.app_id IS NOT NULL AND w.record_agent IS NOT NULL
             AND EXISTS (SELECT 1 FROM auth_token t WHERE t.token_hash = w.mcp_token_hash AND t.app_id IS NOT NULL))
    SELECT (SELECT count(*)::int FROM a WHERE bare) AS bare, (SELECT array_agg(key ORDER BY id) FROM (SELECT key, id FROM a WHERE bare ORDER BY id LIMIT ${KEYS}) x) AS bare_keys,
           (SELECT count(*)::int FROM a WHERE app) AS app, (SELECT array_agg(key ORDER BY id) FROM (SELECT key, id FROM a WHERE app ORDER BY id LIMIT ${KEYS}) x) AS app_keys,
           (SELECT count(*)::int FROM j) AS jobs, (SELECT count(*)::int FROM j WHERE status IN ('queued','starting','running')) AS running, (SELECT max(at) FROM j) AS last_at`)).rows[0] as
    { bare: number; bare_keys: string[] | null; app: number; app_keys: string[] | null; jobs: number; running: number; last_at: Date | null };
  return {
    agents_without_member: { count: r.bare, keys: r.bare_keys ?? [] },
    agents_with_app: { count: r.app, keys: r.app_keys ?? [] },
    app_token_jobs: { count: r.jobs, running: r.running, last_at: r.last_at ? new Date(r.last_at).toISOString() : null },
  };
}

/** 부팅 기록에 남길 한 줄. 남은 것이 없으면 null. */
export function legacyIdentityLine(v: LegacyIdentity | null): string | null {
  if (!v || !(v.agents_without_member.count || v.agents_with_app.count || v.app_token_jobs.count)) return null;
  return `[agent] 구성원 신원 이전의 참조가 남아 있습니다. 구성원이 없는 에이전트 ${v.agents_without_member.count} · 예전 담당 앱이 적힌 에이전트 ${v.agents_with_app.count} · 앱 토큰으로 돈 작업 ${v.app_token_jobs.count}(진행 중 ${v.app_token_jobs.running})`;
}
