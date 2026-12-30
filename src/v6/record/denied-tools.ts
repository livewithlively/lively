// 결정권의 강제(#5827) — «금지» 인 결정 유형에 묶인 도구를 그 에이전트의 자율 실행에서 뺀다. 에이전트 기록이 켜진 워크스페이스에서만 한다(enabled.ts).
//  결정권(decision_right)의 limits.tools 에 «그 유형의 일을 실제로 하는 도구» 를 적는다. 층이 forbidden 인 동안 그 도구들은
//  그 에이전트가 맡은 자율 실행(앱 AI 작업)의 도구 상한에서 빠진다 — agent-jobs/service.onBoot 가 작업 토큰을 굽기 직전에 이 목록으로 조인다.
//  여기서 막는 것은 «자율 실행의 손» 까지다. 사람이 연 대화 세션에서의 도구와, 금지된 유형의 결정을 «기록으로 정하는 것»(decision_record 가 forbidden 으로 거절)은 다른 자리다.
import { itemsPool, q } from "../../db/client.js";
import { currentToolName } from "../../mcp/tool-names.js";
import { agentRecordEnabled } from "./enabled.js";

/** (순수) 결정권의 limits 에서 그 유형에 묶인 도구 이름을 읽는다 — limits.tools 가 배열일 때 그 안의 비지 않은 글만(앞뒤 빈칸은 뗀다 · 겹치면 한 번). 꼴이 다르면 빈 목록. */
export function toolsOfLimits(limits: unknown): string[] {
  const tools = (limits as { tools?: unknown } | null | undefined)?.tools;
  if (!Array.isArray(tools)) return [];
  return [...new Set(tools.filter((t): t is string => typeof t === "string").map((t) => currentToolName(t.trim())).filter(Boolean))];
}

/** (순수) limits.tools 를 받아도 되는 꼴인가 — 없거나, 비지 않은 글만 든 배열. 결정권을 제안할 때 본다(틀린 꼴을 조용히 버리면 «묶었다» 고 믿게 된다). */
export function limitsToolsValid(limits: unknown): boolean {
  if (limits == null) return true;
  if (typeof limits !== "object" || Array.isArray(limits)) return false;
  const tools = (limits as { tools?: unknown }).tools;
  return tools === undefined || (Array.isArray(tools) && tools.every((t) => typeof t === "string" && t.trim().length > 0));
}

/**
 * (순수) 작업의 도구 상한에서 금지된 도구를 뺀다.
 *  금지된 도구가 없으면 상한을 그대로 둔다(null = 좁히지 않음도 그대로). 있으면 상한에서 그 이름을 뺀다.
 *  금지된 도구가 있는데 상한이 없으면(앱이 그 작업의 도구를 적지 않음) «빼고 남은 것» 을 적을 수 없다 — 던진다(부른 쪽이 그 작업을 돌리지 않는다).
 */
export function ceilingWithout(ceiling: readonly string[] | null, denied: readonly string[]): string[] | null {
  if (!denied.length) return ceiling == null ? null : [...ceiling];
  if (ceiling == null) throw new Error(`이 에이전트에는 금지된 결정 유형에 묶인 도구(${denied.join(", ")})가 있습니다 — 앱이 이 작업에 쓸 도구를 매니페스트 ai.tools 에 적어야 돕니다`);
  const no = new Set(denied);
  return ceiling.filter((t) => !no.has(currentToolName(t)));
}

/** 그 에이전트에게 지금 «금지» 인 결정 유형들에 묶인 도구 이름(물러난 에이전트 · 없는 에이전트는 빈 목록). 기록의 표가 없는 DB 는 빈 목록. */
export async function forbiddenToolsOfAgent(agentKey: string): Promise<string[]> {
  if (!agentKey) return [];
  try {
    const rows = await q(itemsPool, `SELECT r.limits FROM decision_right r JOIN agent a ON a.id = r.agent_id
                                      WHERE a.key = $1 AND a.stage <> 'retired' AND r.tier = 'forbidden' AND r.valid_to IS NULL`, [agentKey]);
    return [...new Set(rows.flatMap((r: { limits?: unknown }) => toolsOfLimits(r.limits)))];
  } catch (e) {
    if ((e as { code?: string })?.code === "42P01") return [];   // undefined_table
    throw e;
  }
}

/** 앱은 한 담당의 신원이 아니다. 실행에 명시한 담당의 결정권만 적용한다.
 *  미지정 사람·앱 작업에는 해당 요청자와 앱 자체의 상한이 별도 적용된다.
 *  스위치 읽기 실패는 한 번 다시 확인한 뒤 전파한다. */
export async function deniedToolsOfJob(job:{app_id:string|null;record_agent?:string|null},
  d:{on:()=>Promise<boolean>;byAgent:(key:string)=>Promise<string[]>}={
    on:agentRecordEnabled,byAgent:forbiddenToolsOfAgent,
  }):Promise<string[]> {
  if (!job.record_agent) return [];
  let on:boolean;
  try { on=await d.on(); } catch { on=await d.on(); }
  return on ? d.byAgent(job.record_agent) : [];
}
