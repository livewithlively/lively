// 에이전트가 맡은 일 — 앱에서 맡은 것(증류 업무 …)과 맡기로 정해 둔 정기 작업(#6830). 에이전트 화면의 «맡은 업무»에 보이고, 켜진 일이 있으면 물러나지 못한다.
import type { AgentDuty } from "../../apps/builtin-contract.js";
import { AGENT_JOBS } from "../../apps/providers/jobs.js";
import { itemsPool } from "../../db/client.js";
import type { Q } from "./service.js";

/** 명시적으로 넘기거나 꺼야 물러날 수 있는 업무. 슬랙은 담당이 물러나는 거래 안에서 호출만 중단한다. */
export async function retirementDuties(agentKey: string): Promise<AgentDuty[]> {
  const apps = (await (await import("../../apps/builtin-servers.js")).emitToApps("agent.duties", { agent: agentKey })).flat();   // 앱이 답하지 못하면 그 앱의 몫만 빈다
  const jobs = (await itemsPool.query(`SELECT id, label, enabled FROM org_cron WHERE action = ANY($2::text[]) AND btrim(params->>'agent_key') = $1 ORDER BY id`, [agentKey, AGENT_JOBS])).rows as Array<{ id: string; label: string | null; enabled: boolean }>;
  return [...apps, ...jobs.map((j) => ({ key: `cron:${j.id}`, label: j.label?.trim() || j.id, on: j.enabled, note: "예약 작업", href: "#/automation" }))];
}

export async function dutiesOfAgent(agentKey: string): Promise<AgentDuty[]> {
  const duties = await retirementDuties(agentKey);
  const routes = await (await import("../../org/bridge/agent.js")).routesOfAgent(agentKey);
  return [...duties, ...routes.map(r => ({
    key: `slack:${r.bridge_id}:${r.seq}`,
    label: r.routine || (r.match.on === "dm" ? "개인 대화" : r.match.on === "mention" ? "멘션" : "새 글"),
    on: r.enabled,
    note: `슬랙 · ${r.bridge_id} · ${r.seq}번 호출`,
  }))];
}

/** 은퇴와 복귀 때 모두 확인한다. 예전 판에서 물러난 뒤 남아 있던 경로도 자동으로 살아나지 않는다. */
export async function retireAgentRoutes(q: Pick<Q, "all">, agentKey: string): Promise<number> {
  await q.all("SAVEPOINT retire_agent_routes");
  try {
    const rows = await q.all(`UPDATE org_bridge_agent_route SET enabled=false, retired_at=now()
      WHERE agent_key=$1 AND enabled RETURNING seq`, [agentKey]);
    return rows.length;
  } catch (error) {
    const code = (error as { code?: string }).code;
    await q.all("ROLLBACK TO SAVEPOINT retire_agent_routes");
    if (code !== "42P01" && code !== "42703") throw error;
    if (code === "42P01") return 0;   // 경로 표가 없는 판
    // 새 칸이 아직 없어도 예전 판이 읽는 enabled 는 끈다.
    const rows = await q.all(`UPDATE org_bridge_agent_route SET enabled=false
      WHERE agent_key=$1 AND enabled RETURNING seq`, [agentKey]);
    return rows.length;
  } finally {
    await q.all("RELEASE SAVEPOINT retire_agent_routes");
  }
}
