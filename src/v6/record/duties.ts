// 에이전트가 맡은 일 — 앱에서 맡은 것(증류 업무 …)과 맡기로 정해 둔 정기 작업(#6830). 에이전트 화면의 «맡은 업무»에 보이고, 켜진 일이 있으면 물러나지 못한다.
import type { AgentDuty } from "../../apps/builtin-contract.js";
import { itemsPool } from "../../db/client.js";

export async function dutiesOfAgent(agentKey: string): Promise<AgentDuty[]> {
  const apps = (await (await import("../../apps/builtin-servers.js")).emitToApps("agent.duties", { agent: agentKey })).flat();   // 앱이 답하지 못하면 그 앱의 몫만 빈다
  const jobs = (await itemsPool.query(`SELECT id, label, enabled FROM org_cron WHERE action = 'agent_headless' AND btrim(params->>'agent_key') = $1 ORDER BY id`, [agentKey])).rows as Array<{ id: string; label: string | null; enabled: boolean }>;
  return [...apps, ...jobs.map((j) => ({ key: `cron:${j.id}`, label: j.label?.trim() || j.id, on: j.enabled, note: "정기 작업", href: "#/automation" }))];
}
