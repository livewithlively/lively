// #7052 기억의 대화 상대와 검토 허용 여부는 실행 원장으로만 결정한다.
// 호출자가 입력한 에이전트·표시명·관리자 여부로 이 범위를 만들지 않는다.
import type { RunRow } from "./run-store.js";

export const isMemoryName = (name: unknown): boolean => typeof name === "string" && name.trim().startsWith("memory:");

export interface MemoryScope {
  id: number;
  key: string;
  member: string;
  personal: string;
  run: string | null;
  requester: string | null;
  review: boolean;
}

export function runMemoryScope(
  run: RunRow | null, key: string, member: string, steered: string | null, selfRun: boolean,
): MemoryScope | null {
  if (!run || !key || !member || run.closed || run.identity.memberId !== member
      || !run.agentId || !run.runId || run.requester.appId || run.requester.outside
      || run.audience.hasExternal !== false || run.output.hasExternal !== false
      || run.output.placeKey !== run.audience.placeKey) return null;
  const base = { id: run.agentId, key, member, run: run.runId, requester: run.requesterMember ?? run.requester.createdBy };
  if (run.mode === "personal") {
    if (steered !== member || run.identity.kind !== "member" || run.requesterMember !== member
        || run.requester.actor.assurance !== "proven" || run.requester.actor.standing !== "member"
        || run.requester.actor.memberId !== member || (run.privateOwner && run.privateOwner !== member)
        || ![run.audience, run.output].every(a => a.scope === "person" && a.memberId === member)) return null;
    return { ...base, personal: member, review: false };
  }
  // 앱의 요청이나 채널·대화에 결과를 보내는 업무는 검토 실행이 될 수 없다.
  if (run.mode !== "autonomous" || run.identity.kind !== "agent" || steered || run.privateOwner
      || run.audience.scope !== "group" || run.output.scope !== "group"
      || run.audience.placeKey !== `lively:work:${key}` || run.requester.trigger === "app_call"
      || run.requester.trigger === "message") return null;
  const { trigger, actor } = run.requester;
  const review = selfRun && actor.system === "lively"
    && ((trigger === "schedule" && actor.kind === "automation" && actor.externalId === "agent:" + key)
       || (trigger === "manual" && actor.kind === "person" && actor.assurance === "proven"
        && actor.standing === "member" && !!run.requesterMember && actor.memberId === run.requesterMember));
  return { ...base, personal: "", review };
}
