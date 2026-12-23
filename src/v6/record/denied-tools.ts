// 결정권의 강제(#5827) — «금지» 인 결정 유형에 묶인 도구를 그 에이전트의 자율 실행에서 뺀다. 에이전트 기록이 켜진 워크스페이스에서만 한다(enabled.ts).
//  결정권(decision_right)의 limits.tools 에 «그 유형의 일을 실제로 하는 도구» 를 적는다. 층이 forbidden 인 동안 그 도구들은
//  그 에이전트의 앱으로 도는 자율 실행(앱 AI 작업)의 도구 상한에서 빠진다 — agent-jobs/service.onBoot 가 작업 토큰을 굽기 직전에 이 목록으로 조인다.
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

/**
 * 그 앱에 묶인(물러나지 않은) 에이전트에게 지금 «금지» 인 결정 유형들에 묶인 도구 이름. 에이전트가 없거나 묶인 도구가 없으면 빈 목록.
 *  작업 판의 시작 요청(agent-jobs onBoot)과 같은 워크스페이스 맥락에서 읽는다 — 그 작업의 행을 찾은 바로 그 맥락이다. 맥락 없이 불리면 격리 정책이
 *  읽기를 거절하므로(던짐) 다른 워크스페이스의 결정권을 읽어 «없음» 으로 통과시키는 일은 없다.
 *  기록의 표가 아직 없는 DB(이 기능이 올라오기 전)는 묶인 것이 없다 — 빈 목록. 그 밖의 읽기 실패는 던진다(금지 도구를 모른 채 돌리지 않는다).
 */
export async function forbiddenToolsOfApp(appId: string): Promise<string[]> {
  if (!appId) return [];
  try {
    const rows = await q(itemsPool, `SELECT r.limits FROM decision_right r JOIN agent a ON a.id = r.agent_id
                                      WHERE a.app_id = $1 AND a.stage <> 'retired' AND r.tier = 'forbidden' AND r.valid_to IS NULL`, [appId]);
    return [...new Set(rows.flatMap((r: { limits?: unknown }) => toolsOfLimits(r.limits)))];
  } catch (e) {
    if ((e as { code?: string })?.code === "42P01") return [];   // undefined_table
    throw e;
  }
}

/**
 * 작업 판이 뜰 때(agent-jobs onBoot) 그 작업의 앱에서 뺄 도구.
 *  앱 작업이 아니면 묶인 에이전트가 없다. 에이전트 기록이 꺼진 워크스페이스(기본)는 기록의 표를 읽지 않고 빈 목록이다 — 종전 그대로 돈다.
 *  스위치를 읽지 못하면 한 번 더 읽고, 그래도 못 읽으면 던진다(그 작업은 돌지 않는다) — 켜진 워크스페이스에서 금지 도구가 조용히 남지 않게.
 *  한 번 더 읽는 까닭: 이 읽기는 꺼진 워크스페이스의 작업에도 새로 생긴 걸음이다. 잠깐의 읽기 실패 하나로 종전에 돌던 작업이 죽지 않게 한다.
 */
export async function deniedToolsOfJobApp(appId: string | null | undefined,
  d: { on: () => Promise<boolean>; forbidden: (appId: string) => Promise<string[]> } = { on: agentRecordEnabled, forbidden: forbiddenToolsOfApp }): Promise<string[]> {
  if (!appId) return [];
  let on: boolean;
  try { on = await d.on(); } catch { on = await d.on(); }
  if (!on) return [];
  return d.forbidden(appId);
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

/**
 * 작업 판이 뜰 때 그 작업에서 뺄 도구 — 실행에 에이전트가 박혀 있으면(record_agent) 그 에이전트의 금지 도구만, 아니면 그 앱의 에이전트 전부(deniedToolsOfJobApp).
 *  한 앱이 에이전트 여럿을 돌리면 앱 기준으로는 다른 에이전트의 금지까지 합쳐 빠진다 — 실행마다 에이전트를 박는 까닭 하나(#5827 대표 결정 2026-12-01).
 *  스위치가 꺼졌으면 빈 목록 · 스위치를 읽지 못하면 한 번 더 읽고 던진다(deniedToolsOfJobApp 과 같다).
 */
export async function deniedToolsOfJob(job: { app_id: string | null; record_agent?: string | null },
  d: { on: () => Promise<boolean>; byAgent: (key: string) => Promise<string[]>; byApp: (appId: string) => Promise<string[]> } = { on: agentRecordEnabled, byAgent: forbiddenToolsOfAgent, byApp: forbiddenToolsOfApp }): Promise<string[]> {
  if (!job.app_id && !job.record_agent) return [];
  let on: boolean;
  try { on = await d.on(); } catch { on = await d.on(); }
  if (!on) return [];
  return job.record_agent ? d.byAgent(job.record_agent) : d.byApp(String(job.app_id));
}
