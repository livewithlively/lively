// 기존 위탁 계정과 비용은 의뢰자에게 남긴다. 에이전트의 독립 실행으로 바꾸거나 새 업무를 만들지 않는다.
import { cronJobIdFromMarker } from "../node/task-failure.js";
import type { DelegateTask } from "../node/task-store.js";
import { conversationPlan } from "./admission.js";
import { guideFor, joinGuide, type Guide } from "./guidance.js";

type Task = Pick<DelegateTask, "id"|"requester"|"requester_session"|"agent_key"|"exec_profile"|"harness">;
export function taskPurpose(t: Pick<Task, "exec_profile" | "requester_session">) {
  if (t.exec_profile === "context") return "collect";
  if (t.exec_profile) return null;
  return cronJobIdFromMarker(t.requester_session) ? "schedule" : "delegate";
}

export function taskOpening(t: Task, workspace: string, guide: Guide, node: string | null) {
  const purpose = taskPurpose(t);
  if (!purpose) return null;
  const decision = conversationPlan({
    workspaceId:workspace, sessionId:"task:"+t.id, eventId:"task:"+t.id, member:t.requester,
    source:purpose, harness:t.harness, node, agentKey:t.agent_key ?? null, guide, revision:guide.revision,
  });
  if (!decision.ok) throw new Error("위탁 실행 설정을 적용할 수 없습니다. "+decision.code);
  const {plan} = decision;
  const parts = guideFor(guide,purpose);
  return { plan, purpose, parts, body:joinGuide(parts) };
}

// 지시나 계정 전환 사유를 자르지 않는다. 인자 한도 아래에서만 선택 안내를 덧붙인다.
export function taskMessage(original: string, note: string | null | undefined, role: {key:string;md:string} | null,
  guide: string, limit?: number) {
  const plain = note ? note+"\n\n"+original : original;
  const fits = (v: string) => limit == null || Buffer.byteLength(v) <= limit;
  const candidates = [role, null];
  for (const selected of candidates) {
    const withRole = selected ? selected.md+"\n\n"+plain : plain;
    const full = guide && !withRole.startsWith(guide+"\n\n") ? guide+"\n\n"+withRole : withRole;
    if (fits(full)) return {prompt:full, as:selected?.key ?? null, guideIncluded:!!guide};
    if (selected && fits(withRole)) return {prompt:withRole,as:selected.key,guideIncluded:false};
  }
  return {prompt:plain,as:null,guideIncluded:false};
}
