// 위탁을 맡은 에이전트(#6830) — 누가 맡나 · 그 에이전트로 일하게 하는 글 · 이름.
//  위탁을 띄우고 지켜보는 것은 위탁의 스케줄러(node/task-scheduler)다. 여기서는 에이전트의 실행(agent-runtime)과 같게 두는 것만 정한다. 그 에이전트가 맡은 위탁의 목록은 agent-run.ts 에 있다.
//  도구 권한은 시킨 사람의 것 그대로다 — 에이전트의 손발 설정은 에이전트가 스스로 도는 실행에만 쓰인다(session-agent.ts 와 같다).
import { defaultAgentKey } from "../../agent-runtime/live.js";
import { itemsPool } from "../../db/client.js";
import { logger } from "../../log.js";
import { cronJobIdFromMarker } from "../../node/task-failure.js";
import type { DelegateTask } from "../../node/task-store.js";
import { agentRecordEnabled } from "./enabled.js";
import { agentBar, agentContextMd, attachSessionAgent, sessionAgentOf, sessionAgentUsable, type AgentBar } from "./session-agent.js";

const warn = (what: string, at: Record<string, unknown>, e: unknown): void => logger.warn({ ...at, err: (e as Error)?.message }, `[위탁] ${what}`);

/**
 * 이 위탁을 맡을 에이전트 — 시킨 세션에 붙어 있고 지금 쓸 수 있는 에이전트, 없으면 워크스페이스의 기본 에이전트다. session = 시킨 세션(정기 작업이나 세션 밖이면 null).
 *  에이전트 기록을 끈 워크스페이스면 null. 던지지 않는다 — 누가 맡았는지 몰라도 위탁은 돈다.
 */
export async function agentOfTask(o: { requester: string; session: string | null }): Promise<string | null> {
  try {
    if (!(await agentRecordEnabled())) return null;
    const own = await sessionAgentOf(o.session, o.requester);
    return own && (await sessionAgentUsable(own, o.requester)) ? own : await defaultAgentKey();
  } catch (e) { warn("맡을 에이전트를 알아내지 못했다", { requester: o.requester }, e); return null; }
}

const BARS: Record<Exclude<AgentBar, "off">, string> = {
  missing: "맡기로 정한 에이전트가 없습니다", paused: "맡기로 정한 에이전트가 멈춰 있습니다", retired: "맡기로 정한 에이전트가 물러났습니다",
  relation: "이 작업을 돌리기로 정한 사람이 그 에이전트에게 일을 맡길 수 없습니다",
};
/**
 * 정기 작업에 정해 둔 에이전트(params.agent_key)가 지금 맡을 수 있나. 맡을 수 없으면 까닭을 준다.
 *  rest = 멈춰 있다. 다시 일할 때까지 그 정기 작업도 쉰다(에이전트의 리듬과 같다) · broken = 없거나 물러났거나 시킬 수 없다. 사람이 고쳐야 다시 돈다.
 *  에이전트 기록을 껐거나 읽지 못했으면 에이전트 없이 돈다. 던지지 않는다.
 */
export async function agentOfJob(key: string, requester: string): Promise<{ key: string | null; rest?: string; broken?: string }> {
  try {
    const bar = await agentBar(key, requester);
    return bar === null ? { key } : bar === "off" ? { key: null } : { key: null, [bar === "paused" ? "rest" : "broken"]: BARS[bar] };
  } catch (e) { warn("정기 작업을 맡은 에이전트를 읽지 못했다", { agent: key, requester }, e); return { key: null }; }
}
/** 그 정기 작업에 지금 정해 둔 에이전트. */
const setOnJob = async (id: string): Promise<string | null> => ((await itemsPool.query(`SELECT btrim(params->>'agent_key') AS key FROM org_cron WHERE id = $1 AND action = 'agent_headless'`, [id])).rows[0] as { key: string | null } | undefined)?.key || null;

/**
 * 이 위탁의 판이 그 에이전트로 일하게 할 글. 시킨 세션에 그 에이전트가 지금도 붙어 있거나, 정기 작업에 지금도 정해 두었을 때만 준다.
 *  붙인 에이전트가 없는 세션은 조직 하네스 그대로 일하고, 그 세션이 시킨 위탁도 같다. 정리 업무는 지시가 따로 있다. 던지지 않는다 — 글이 없어도 위탁은 돈다.
 */
export async function personaOf(t: Pick<DelegateTask, "id" | "requester" | "requester_session" | "agent_key" | "exec_profile">): Promise<{ key: string; md: string } | null> {
  if (!t.agent_key || t.exec_profile) return null;
  try {
    const job = cronJobIdFromMarker(t.requester_session), chosen = job ? await setOnJob(job) : await sessionAgentOf(t.requester_session, t.requester);
    if (chosen !== t.agent_key || !(await sessionAgentUsable(t.agent_key, t.requester))) return null;
    const md = await agentContextMd(t.agent_key, t.requester);
    return md ? { key: t.agent_key, md: `${md}\n\n---\n이 판은 위탁이다. 위 글의 «너와 대화하는 사람»은 이 일을 시킨 사람이다. 도중에 물어볼 수 없으므로 아래 지시를 끝까지 하고 결과를 마지막 말에 적는다.` } : null;
  } catch (e) { warn("에이전트의 글을 싣지 못했다", { task: t.id, agent: t.agent_key }, e); return null; }
}

/** 뜬 판의 세션에 그 에이전트를 붙인다 — 그 판이 남기는 기록과 지식이 그 에이전트의 것이 된다. 던지지 않는다. */
export async function attachTaskAgent(sessionId: string, requester: string, key: string): Promise<void> {
  try { await attachSessionAgent(sessionId, requester, key); }
  catch (e) { warn("세션에 에이전트를 붙이지 못했다", { session: sessionId, agent: key }, e); }
}

export interface TaskAgent { key: string; name: string }
/** 위탁마다 맡은 에이전트 — 화면과 도구에 보일 이름. 지워졌거나 읽지 못했으면 이름 자리에 key 를 둔다. 던지지 않는다. */
export async function agentsOf(rows: ReadonlyArray<{ agent_key?: string | null }>): Promise<(TaskAgent | null)[]> {
  const keys = [...new Set(rows.flatMap((r) => (r.agent_key ? [r.agent_key] : [])))], names = new Map<string, string>();
  if (keys.length) {
    try { for (const a of (await itemsPool.query(`SELECT key, name FROM agent WHERE key = ANY($1::text[])`, [keys])).rows as TaskAgent[]) names.set(a.key, a.name); }
    catch (e) { warn("에이전트의 이름을 읽지 못했다", {}, e); }
  }
  return rows.map((r) => (r.agent_key ? { key: r.agent_key, name: names.get(r.agent_key) ?? r.agent_key } : null));
}
