// 등록 에이전트에게 일을 맡기는 자리(#6667) — 정기 업무 · 화면의 «지금 깨우기» 가 이 함수를 부른다(앱의 부탁과 옛 다리는 ai-runs/agent-handle, 메신저의 신호는 메신저 모듈이 startWork 를 직접 부른다).
//  맡긴 쪽을 서버가 아는 사실로 적어 실행 코어에 넘긴다. 무엇을 할 수 있는지 · 누가 맡길 수 있는지는 신원 모듈이 정한다.
import { CONTRACT_VERSION, type ActorRef, type AttachmentRef, type ContextLine, type ScheduleClaim, type WorkRequest, type WorkResult } from "./contract.js";
import { currentWorkspaceId } from "./ports.js";

/** 그 에이전트 자신의 일 — 정해 둔 업무 · 봇 글 신호. 사람이 맡긴 것이 아니다. 동시 실행을 세는 열쇠도 에이전트마다다. */
export const agentItself = (agentKey: string): ActorRef => ({ system: "lively", externalId: `agent:${agentKey}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none", displayName: "정해 둔 업무" });
/** 라이블리 화면의 사람 — 로그인한 본인이라 증명된 신원이다. */
export const personHere = (memberId: string, displayName?: string): ActorRef => ({ system: "lively", externalId: memberId, kind: "person", memberId, standing: "member", assurance: "proven", ...(displayName ? { displayName } : {}) });

export interface AgentWork {
  agentKey: string; routine: string | null; trigger: "schedule" | "manual"; eventId: string;
  scheduleClaim?: ScheduleClaim;
  /** manual 이면 그 사람. schedule 이면 비운다. */
  member?: { id: string; name?: string } | null;
  createdBy?: string | null;
  /** 이 일을 부탁한 구성원 — 예약에 적은 사람 · 화면에서 깨운 관리자. AI 계정을 고를 때만 쓴다. */
  asker?: string | null; text?: string; context?: ContextLine[]; attachments?: AttachmentRef[];
}
export function agentWorkRequest(w:AgentWork):WorkRequest {
  return {
    v: CONTRACT_VERSION, workspaceId: currentWorkspaceId(), eventId: w.eventId, agentKey: w.agentKey, routine: w.routine, text: w.text ?? "", reply: null,
    requester: { actor: w.member ? personHere(w.member.id, w.member.name) : agentItself(w.agentKey), trigger: w.trigger, createdBy: w.createdBy ?? null, appId: null, ...(w.asker ? { asker: w.asker } : {}) },
    ...(w.scheduleClaim ? { scheduleClaim: w.scheduleClaim } : {}),
    ...(w.context ? { context: w.context } : {}), ...(w.attachments ? { attachments: w.attachments } : {}),
  };
}
export async function startAgentWork(w: AgentWork): Promise<WorkResult> {
  const { agentRuntime } = await import("./live.js");
  return (await agentRuntime()).startWork(agentWorkRequest(w));
}

/** 맡긴 일 하나의 지금 모습 — 앱 AI 실행(ai-runs/agent-handle)이 제 번호에 맞춘다. 끝나지 않았으면 state 는 queued · running 이다(물음을 기다리는 일은 없다 — 되물을 자리가 없다). */
export interface WorkLook {
  state: "queued" | "running" | "done" | "failed" | "canceled"; text: string | null; error: string | null;
  model: string | null; usage: Record<string, number> | null; costUsd: number | null; durationMs: number | null;
  /** 멈추라고 한 일인가 — 멈추기 전에 끝났어도 그렇다. */
  cancelRequested?: boolean;
  errorCode?: string;
}
export async function lookAtWork(runId: number): Promise<WorkLook | null> {
  const [{ getRun }, { itemsPool }] = await Promise.all([import("./store.js"), import("../db/client.js")]);
  const run = await getRun(itemsPool, runId);
  if (!run) return null;
  const jobs = (await itemsPool.query(`SELECT j.model, j.result FROM org_agent_job j JOIN org_agent_run_segment s ON s.id = j.run_segment WHERE s.run_id = $1 ORDER BY j.id`, [runId])).rows as Array<{ model: string | null; result: Record<string, unknown> | null }>;
  const usage: Record<string, number> = {}; let cost: number | null = null, model: string | null = null;
  for (const { model: asked, result: r } of jobs) {
    model = typeof r?.model === "string" ? r.model : model ?? asked;
    for (const [k, v] of Object.entries((r?.usage ?? {}) as Record<string, unknown>)) if (typeof v === "number") usage[k] = (usage[k] ?? 0) + v;
    if (typeof r?.cost_usd === "number") cost = (cost ?? 0) + r.cost_usd;
  }
  const state = run.state === "done" || run.state === "failed" ? run.state : run.state === "cancelled" ? "canceled" : run.started_at ? "running" : "queued";
  return { state, ...(run.error_code ? { errorCode:run.error_code } : {}), cancelRequested: run.cancel_requested_at !== null, text: run.result_text ?? run.held_text, error: run.error_message, model, usage: Object.keys(usage).length ? usage : null, costUsd: cost,
    durationMs: run.started_at && run.ended_at ? +new Date(run.ended_at) - +new Date(run.started_at) : null };
}
/** 그 일의 도구 호출 단계 — 구간이 여럿이면 차례로 잇는다. */
export async function stepsOfWork(runId: number, max: number): Promise<unknown[]> {
  const [{ itemsPool }, { agentJobSteps }] = await Promise.all([import("../db/client.js"), import("../agent-jobs/store.js")]);
  const ids = (await itemsPool.query(`SELECT j.id FROM org_agent_job j JOIN org_agent_run_segment s ON s.id = j.run_segment WHERE s.run_id = $1 ORDER BY j.id`, [runId])).rows as Array<{ id: string }>;
  const out: unknown[] = []; for (const { id } of ids) out.push(...((await agentJobSteps(Number(id)).catch(() => null)) ?? []));
  return out.slice(-max);
}
/** 같은 부탁을 한 번 더 — 맡긴 쪽 · 볼 사람은 앞의 것 그대로이고 말만 새것이다. 같은 번호로 다시 불러도 한 번이다. */
export async function askAgain(runId: number, o: { eventId: string; text: string; context: ContextLine[] }): Promise<WorkResult> {
  const [{ getRun }, { itemsPool }, { agentRuntime }] = await Promise.all([import("./store.js"), import("../db/client.js"), import("./live.js")]);
  const run = await getRun(itemsPool, runId);
  if (!run?.work) return { status: "refused", code: "no_such_run", message: "그 번호의 일이 없습니다" };
  return (await agentRuntime()).startWork({ v: CONTRACT_VERSION, workspaceId: currentWorkspaceId(), eventId: o.eventId, agentKey: run.work.agentKey, routine: null, requester: run.requester, text: o.text, context: o.context, reply: null,
    handed: run.work.handed ? { audience: run.audience, how: run.work.handed } : null });
}
