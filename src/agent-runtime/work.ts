// 등록 에이전트에게 일을 맡기는 자리(#6667) — 정기 업무 · 화면의 «지금 깨우기» · 앱의 부탁이 이 함수를 부른다(메신저의 신호는 메신저 모듈이 startWork 를 직접 부른다).
//  맡긴 쪽을 서버가 아는 사실로 적어 실행 코어에 넘긴다. 무엇을 할 수 있는지 · 누가 맡길 수 있는지는 신원 모듈이 정한다.
import { CONTRACT_VERSION, type ActorRef, type AttachmentRef, type ContextLine, type WorkResult, type WorkTrigger } from "./contract.js";
import { currentWorkspaceId } from "./ports.js";

/** 그 에이전트 자신의 일 — 정해 둔 업무 · 봇 글 신호. 사람이 맡긴 것이 아니다. 동시 실행을 세는 열쇠도 에이전트마다다. */
export const agentItself = (agentKey: string): ActorRef => ({ system: "lively", externalId: `agent:${agentKey}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none", displayName: "정해 둔 업무" });
/** 라이블리 화면의 사람 — 로그인한 본인이라 증명된 신원이다. */
export const personHere = (memberId: string, displayName?: string): ActorRef => ({ system: "lively", externalId: memberId, kind: "person", memberId, standing: "member", assurance: "proven", ...(displayName ? { displayName } : {}) });

export interface AgentWork {
  agentKey: string; routine: string | null; trigger: Exclude<WorkTrigger, "event">; eventId: string;
  /** manual · app_call 이면 그 사람. schedule 이면 비운다. */
  member?: { id: string; name?: string } | null;
  createdBy?: string | null; appId?: string | null; text?: string; context?: ContextLine[]; attachments?: AttachmentRef[];
}
export async function startAgentWork(w: AgentWork): Promise<WorkResult> {
  const { agentRuntime } = await import("./live.js");
  return (await agentRuntime()).startWork({
    v: CONTRACT_VERSION, workspaceId: currentWorkspaceId(), eventId: w.eventId, agentKey: w.agentKey, routine: w.routine, text: w.text ?? "", reply: null,
    requester: { actor: w.member ? personHere(w.member.id, w.member.name) : agentItself(w.agentKey), trigger: w.trigger, createdBy: w.createdBy ?? null, appId: w.appId ?? null },
    ...(w.context ? { context: w.context } : {}), ...(w.attachments ? { attachments: w.attachments } : {}),
  });
}
