// 기존 위탁 계정과 비용은 의뢰자에게 남긴다. 에이전트의 독립 실행으로 바꾸거나 새 업무를 만들지 않는다.
import { cronJobIdFromMarker } from "../node/task-failure.js";
import type { DelegateTask } from "../node/task-store.js";
import { acceptedTaskFlags } from "../node/tasks.js";
import { conversationRuntime, type ConversationRuntime } from "./entry-settings.js";
import { conversationPlan } from "./admission.js";
import { guideFor, joinGuide, type Guide } from "./guidance.js";

type Task = Pick<DelegateTask, "id"|"requester"|"requester_session"|"agent_key"|"exec_profile"|"harness">
  & Partial<Pick<DelegateTask,"flags"|"timeout_sec"|"need_cpu"|"need_disk_mb"|"need_ram_mb">>;

function taskRuntime(t: Task): ConversationRuntime {
  const flags = acceptedTaskFlags(t.harness,t.flags);
  return {
    ...conversationRuntime({flags}),
    ...(t.timeout_sec ? {timeoutSec:t.timeout_sec}:{}),
    ...(t.need_cpu && t.need_cpu>0 ? {cpu:t.need_cpu}:{}),
    ...(t.need_ram_mb && t.need_ram_mb>0 ? {memoryMb:t.need_ram_mb}:{}),
    ...(t.need_disk_mb && t.need_disk_mb>0 ? {storage:t.need_disk_mb}:{}),
  };
}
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
    source:purpose, harness:t.harness, runtime:taskRuntime(t), node, agentKey:t.agent_key ?? null, guide, revision:guide.revision,
  });
  if (!decision.ok) throw new Error("위탁 실행 설정을 적용할 수 없습니다. "+decision.code);
  const {plan} = decision;
  const parts = guideFor(guide,purpose);
  return { plan, purpose, parts, body:joinGuide(parts) };
}

// 지시나 계정 전환 사유를 자르지 않는다. 인자 한도 아래에서만 선택 안내를 덧붙인다.
export function taskMessage(original: string, note: string | null | undefined, role: {key:string;md:string} | null,
  guide: string, limit?: number) {
  // 재개를 알리는 문구나 담당이 앞에 붙어도 이미 맨 앞에 실린 안내는 두 번 넣지 않는다.
  const supplied = !!guide && original.startsWith(guide+"\n\n");
  const body = supplied ? original.slice(guide.length+2) : original;
  const plain = note ? note+"\n\n"+body : body;
  const fits = (v: string) => limit == null || Buffer.byteLength(v) <= limit;
  const candidates = [role, null];
  for (const selected of candidates) {
    const withRole = selected ? selected.md+"\n\n"+plain : plain;
    const full = guide && !withRole.startsWith(guide+"\n\n") ? guide+"\n\n"+withRole : withRole;
    if (fits(full)) return {prompt:full, as:selected?.key ?? null, guideIncluded:!!guide};
    if (!supplied && selected && fits(withRole)) return {prompt:withRole,as:selected.key,guideIncluded:false};
  }
  return {prompt:note ? note+"\n\n"+original : original,as:null,guideIncluded:supplied};
}
