// #7052 기억의 대화 상대와 검토 허용 여부는 실행 원장으로만 결정한다.
// 호출자가 입력한 에이전트·표시명·관리자 여부로 이 범위를 만들지 않는다.
import { columnReady, needColumn } from "../../db/column-ready.js";
import type { Db } from "../../db/client.js";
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

/** 기억의 표에 출처 · 고정 · 보관 · 이력 칸이 있나. 한 번에 더하므로 마지막 칸만 본다. */
const LAST_ADDED = ["knowledge_agent_memory", "history"] as const;
export const memoryReady = (db?: Db): Promise<boolean> => columnReady(...LAST_ADDED, db);
export const needMemory = (db?: Db): Promise<void> => needColumn(...LAST_ADDED, db);
/** 조회문에 넣는 기억의 표. 칸을 더하기 전이면 더할 때의 기본값으로 채워 읽는다(그때의 기억은 모두 담당이 직접 남긴 것이다). */
export const memoryTable = async (db?: Db): Promise<string> => await memoryReady(db) ? "knowledge_agent_memory"
  : `(SELECT x.*,'memory'::text AS origin,NULL::bigint AS origin_ref,false AS pinned,false AS archived,'[]'::jsonb AS history FROM knowledge_agent_memory x)`;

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
