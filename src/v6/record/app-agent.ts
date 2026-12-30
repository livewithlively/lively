// 기본 앱의 초기 설정에서 관리자가 담당 생성을 선택했다면 한 번만 만든다.
//  만드는 길은 기본 에이전트(default-agent.ts)와 같다: 변경안 하나가 확정되어 생긴다. 어느 앱이 만들었는지는 그 변경안의 payload.app 에 남는다.
//  이름이나 key 가 같다는 것으로는 앱의 에이전트로 보지 않는다 — 사람이 만든 에이전트를 건드리지 않는다.
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { agentRecordEnabled } from "./enabled.js";
import { sponsorFor } from "./default-agent.js";
import { callInternal, fail, review, type Row } from "./service.js";

export interface AppAgentDef {
  /** key 후보. 앞의 것이 쓰이고 있으면 다음 것. */
  readonly keys: readonly string[];
  readonly name: string;
  readonly charter_md: string;
  readonly instructions_md: string;
  readonly tools: readonly string[];
  /** 요청할 수 있는 사람. 빈 목록 = 책임자만. */
  readonly requesters: ReadonlyArray<{ kind: string; id?: string }>;
  /** 변경안에 남는 까닭. */
  readonly reason: string;
}
export type EnsureAppAgent =
  | { agent: { key: string; name: string }; made: boolean }
  /** off = 에이전트 기록이 꺼졌다 · not_installed = 표가 아직 없는 롤 창 · no_sponsor = 책임질 관리자가 아직 없다 */
  | { agent: null; why: "off" | "not_installed" | "no_sponsor" | "unassigned" };

const MADE_BY_APP = `SELECT a.key, a.name FROM agent a JOIN change_request cr ON cr.kind = 'agent_change' AND cr.target_kind = 'agent' AND cr.target_id = a.id
  WHERE a.stage <> 'retired' AND cr.status = 'applied' AND cr.payload->>'app' = $1 AND cr.payload->'create'->>'key' = a.key ORDER BY cr.id LIMIT 1`;

/** 이전 판에서 이 앱에 세운 담당이 있으면 보존한다. 정비·설치·활성화만으로는 새 담당을 만들지 않는다. */
export async function ensureAppAgent(app: string, def: AppAgentDef, approvedBy?: string): Promise<EnsureAppAgent> {
  if (!(await agentRecordEnabled())) return { agent: null, why: "off" };
  const sponsor = approvedBy ? await sponsorFor(approvedBy) : null;
  try {
    return await callInternal("app_agent", async (q, c) => {
      await q.all(`SELECT pg_advisory_xact_lock(hashtextextended('lively:app_agent:' || $1 || ':' || ${TENANT_DEFAULT_EXPR}::text, 0))`, [app]);
      const view = (r: Row): { key: string; name: string } => ({ key: String(r.key), name: String(r.name) });
      const had = await q.one(MADE_BY_APP, [app]);
      if (had) return { agent: view(had), made: false };
      if (!approvedBy) return { agent: null, why: "unassigned" as const };
      if (!sponsor || sponsor !== approvedBy || !(await q.one("SELECT 1 FROM org_member WHERE id=$1 AND kind='human' AND state='active' AND scopes::jsonb ? 'admin' FOR SHARE", [sponsor]))) return { agent: null, why: "no_sponsor" as const };
      const taken = new Set((await q.all(`SELECT key FROM agent WHERE key = ANY($1)`, [[...def.keys]])).map((r: Row) => String(r.key)));
      const key = def.keys.find((k) => !taken.has(k)) ?? fail("exists", `앱 ${app} 의 에이전트 key 후보가 모두 쓰이고 있다`);
      const cr = await q.ins("change_request", {
        kind: "agent_change", reason: def.reason, proposed_by: approvedBy, proposed_via: "human", created_at: c.now,
        payload: { app, create: {
          key, name: def.name, sponsor_member: sponsor, stage: "working", charter_md: def.charter_md, instructions_md: def.instructions_md,
          tools: [...def.tools], requesters: [...def.requesters],
        } },
      });
      const out = await review(q, c, cr, { action: "approve", by: approvedBy, note: def.reason });
      return { agent: view((await q.one(`SELECT key, name FROM agent WHERE id = $1`, [out.agent_id])) ?? fail("not_found", "만든 에이전트를 찾지 못했다")), made: true };
    });
  } catch (e) {
    if (["42P01", "42703"].includes(String((e as { code?: string })?.code))) return { agent: null, why: "not_installed" };
    throw e;
  }
}
