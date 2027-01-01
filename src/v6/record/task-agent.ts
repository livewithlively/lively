// 위탁을 맡은 에이전트(#6830) — 누가 맡나 · 그 에이전트로 일하게 하는 글 · 이름.
//  위탁을 띄우고 지켜보는 것은 위탁의 스케줄러(node/task-scheduler)다. 여기서는 에이전트의 실행(agent-runtime)과 같게 두는 것만 정한다. 그 에이전트가 맡은 위탁의 목록은 agent-run.ts 에 있다.
//  도구 권한은 시킨 사람의 것 그대로다 — 에이전트의 손발 설정은 에이전트가 스스로 도는 실행에만 쓰인다(session-agent.ts 와 같다).
import { HttpError } from "../../http-error.js";
import { defaultAgentKey } from "../../agent-runtime/live.js";
import { AGENT_JOBS } from "../../apps/providers/jobs.js";
import { itemsPool } from "../../db/client.js";
import { logger } from "../../log.js";
import { cronJobIdFromMarker } from "../../node/task-failure.js";
import type { DelegateTask } from "../../node/task-store.js";
import { chosenTexts } from "./default-agent.js";
import { agentRecordEnabled } from "./enabled.js";
import { agentBar, agentContextMd, attachSessionAgent, effectiveSessionAgentOf, sessionAgentOf, sessionAgentUsable, type AgentBar } from "./session-agent.js";

const warn = (what: string, at: Record<string, unknown>, e: unknown): void => logger.warn({ ...at, err: (e as Error)?.message }, `[위탁] ${what}`);

/** 맡기로 명시한 에이전트와 기록에만 쓰는 기본 담당을 구별한다. */
export async function taskAssignment(o: { requester: string; session: string | null }): Promise<{ agentKey:string | null; agentBinding?:"session" }> {
  // 미지정 위탁은 기본 담당을 기록한다. 조회 장애를 미지정으로 판단하면 명시한 담당의 권한 검사가 빠진다.
  let own: string | null;
  let bar: AgentBar | null = null;
  try {
    own = await sessionAgentOf(o.session, o.requester);
    if (own) bar = await agentBar(own, o.requester);
    else if (!(await agentRecordEnabled())) return { agentKey: null };
  } catch (e) {
    warn("맡을 에이전트를 확인하지 못했다", { requester: o.requester }, e);
    if (o.session) throw new HttpError(503, "이 세션의 담당과 권한을 확인하지 못했습니다. 잠시 후 다시 맡겨 주세요.");
    return { agentKey: null };
  }
  if (bar) throw new HttpError(409, bar === "off" ? "에이전트 기능을 껐습니다." : BARS[bar]);
  if (own) return { agentKey: own, agentBinding: "session" };
  try { return { agentKey: await defaultAgentKey() }; }
  catch (e) {
    warn("기본 에이전트를 읽지 못했다", { requester: o.requester }, e);
    return { agentKey: null };
  }
}

export async function agentOfTask(o: { requester: string; session: string | null }): Promise<string | null> {
  return (await taskAssignment(o)).agentKey;
}

const BARS: Record<Exclude<AgentBar, "off">, string> = {
  missing: "맡기로 정한 에이전트가 없습니다", paused: "맡기로 정한 에이전트가 멈춰 있습니다", retired: "맡기로 정한 에이전트가 물러났습니다",
  relation: "이 작업을 돌리기로 정한 사람이 그 에이전트에게 일을 맡길 수 없습니다",
};
/**
 * 정기 작업에 정해 둔 에이전트(params.agent_key)가 지금 맡을 수 있나. 맡을 수 없으면 까닭을 준다.
 *  rest = 멈춰 있다. 다시 일할 때까지 그 정기 작업도 쉰다(에이전트의 리듬과 같다) · broken = 없거나 물러났거나 시킬 수 없다. 사람이 고쳐야 다시 돈다.
 *  앱이 꺼져 있어도 정해 둔 담당을 다른 신원으로 대체하지 않는다. 담당이 없는 개인 일정은 이 검사를 거치지 않는다.
 */
export async function agentOfJob(key: string, requester: string): Promise<{ key: string | null; rest?: string; broken?: string }> {
  try {
    const bar = await agentBar(key, requester);
    if (!bar) return { key };
    if (bar === "off") return { key:null, rest:"에이전트 앱이 꺼져 있습니다. 원래 담당을 사용할 수 있을 때 다시 실행합니다." };
    return { key:null, [bar === "paused" ? "rest" : "broken"]:BARS[bar] };
  } catch (e) {
    warn("정기 작업을 맡은 에이전트를 확인하지 못했다", { agent: key, requester }, e);
    return { key: null, rest: "정기 작업의 담당과 권한을 확인하지 못해 다음 실행 시각에 다시 확인합니다." };
  }
}
/** 그 정기 작업에 지금 정해 둔 에이전트. */
const setOnJob = async (id: string): Promise<string | null> => ((await itemsPool.query(`SELECT btrim(params->>'agent_key') AS key FROM org_cron WHERE id = $1 AND action = ANY($2::text[])`, [id, AGENT_JOBS])).rows[0] as { key: string | null } | undefined)?.key || null;

export async function taskAgentBlock(t: Pick<DelegateTask,"agent_key"|"agent_binding"|"requester_session"|"requester">): Promise<string | null> {
  if (!t.agent_binding) return null;
  const key = t.agent_key;
  const changed = "업무를 맡긴 뒤 담당이 바뀌었습니다. 지금 담당을 확인하고 다시 맡겨 주세요.";
  if (!key) return changed;
  if (t.agent_binding === "collect") {
    // 자료마다 의뢰자가 다르다. 원래 자료 공개 범위와 실행 비용은 그대로 두고 증류 담당만 확인한다.
    const { askApp } = await import("../../apps/builtin-servers.js");
    return await askApp("distill.stillAssigned", { key }) === true ? null : changed;
  }
  const job = cronJobIdFromMarker(t.requester_session);
  const selected = t.agent_binding === "schedule" ? (job && await setOnJob(job)) :
    t.agent_binding === "session" ? await sessionAgentOf(t.requester_session,t.requester) : null;
  if (selected !== key) return changed;
  const bar = await agentBar(key,t.requester);
  return bar ? bar === "off" ? "에이전트 기능을 껐습니다." : BARS[bar] : null;
}

/** texts — md 에 실제로 들어 있는 담당의 글. 담당에게 없거나 제품의 기본 글이라 뺀 것은 빠진다. */
export interface Persona { key: string; md: string; texts: AgentText[] }
type AgentText = "role" | "workingStyle";
/**
 * 이 위탁의 판이 그 에이전트로 일하게 할 글. 시킨 세션에 그 에이전트가 지금도 붙어 있거나, 정기 작업에 지금도 정해 두었을 때만 준다.
 *  기본 담당을 따른 대화도 같은 역할을 전달한다. 기존 개인 위탁의 신원과 비용 부담은 그대로다.
 */
export async function personaOf(t: Pick<DelegateTask, "id" | "requester" | "requester_session" | "agent_key" | "exec_profile" | "agent_binding">): Promise<Persona | null> {
  if (!t.agent_key) return null;
  if (t.exec_profile === "context" && t.agent_binding === "collect") {
    // 수집은 자료의 기존 공개 범위와 실행 주체를 유지한다. 담당의 역할·승인된 지침만 받고 개인 대화나 고정 기억은 읽지 않는다.
    //  제품이 넣은 기본 글은 대화를 위한 것이라 싣지 않는다. 증류의 기준은 업무에 적혀 있다.
    const changed = await taskAgentBlock(t);
    if (changed || !(await agentRecordEnabled())) throw new HttpError(403, changed || "에이전트 기능을 껐습니다.");
    const row = (await itemsPool.query(`SELECT id,name,charter_md,instructions_md FROM agent
      WHERE key=$1 AND stage NOT IN ('retired','paused')`, [t.agent_key])).rows[0];
    if (!row) throw new HttpError(403, "현재 수집 담당을 확인할 수 없습니다.");
    const guidance = await (await import("./guidance-memory.js")).agentGuidance(row);
    const chosen = chosenTexts({ charter_md: row.charter_md, instructions_md: guidance });
    const md = [`# 수집 담당 · ${row.name}`, chosen.charter && row.charter_md, chosen.instructions && guidance].filter(Boolean).join("\n\n");
    return { key: t.agent_key, md, texts: [...(chosen.charter ? ["role" as const] : []), ...(chosen.instructions ? ["workingStyle" as const] : [])] };
  }
  if (t.exec_profile) return null;
  try {
    const job = cronJobIdFromMarker(t.requester_session), chosen = job ? await setOnJob(job) : await effectiveSessionAgentOf(t.requester_session, t.requester);
    if (chosen !== t.agent_key || !(await sessionAgentUsable(t.agent_key, t.requester))) return null;
    const md = await agentContextMd(t.agent_key, t.requester, job ? undefined : t.requester_session ?? undefined);
    if (!md) return null;
    const has = await (await import("./guidance-memory.js")).assignedSettings(t.agent_key);
    return { key: t.agent_key, md: `${md}\n\n---\n이 판은 위탁이다. 위 글의 «너와 대화하는 사람»은 이 일을 시킨 사람이다. 도중에 물어볼 수 없으므로 아래 지시를 끝까지 하고 결과를 마지막 말에 적는다.`,
      texts: (["role", "workingStyle"] as const).filter((k) => has[k] !== undefined) };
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
