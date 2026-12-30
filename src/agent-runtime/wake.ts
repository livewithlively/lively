import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import type { AgentWork } from "./work.js";
import { isAdmin } from "../capabilities/principal.js";
import { teamsOfMember } from "../v6/record/agent-run.js";
import { effectiveRequesters, personMayRequest } from "../v6/record/agent-spec.js";
import { itemsPool } from "../db/client.js";
import { getMember } from "../org/store/members.js";

/** 직접 깨우기와 모의 실행은 같은 관리자·책임자·요청 관계를 확인한다. 이 함수는 접수하지 않는다. */
export async function wakeRequest(user:LivelyUser,key:string,routine:string|null,eventId:string) {
  const a = (await itemsPool.query(`SELECT * FROM agent WHERE key = $1`, [key])).rows[0] as { key: string; name: string; sponsor_member: string; requesters?: unknown } | undefined;
  if (!a) throw new HttpError(404, `에이전트 '${key}' 가 없습니다`, { body: { code: "not_found" } });
  if (!isAdmin(user) && user.userId !== a.sponsor_member) throw new HttpError(403, `에이전트 '${key}' 는 책임자(${a.sponsor_member})나 관리자가 깨웁니다`, { body: { code: "not_sponsor" } });
  const m = await getMember(user.userId), name = String((m?.use_nickname && m.nickname) || m?.display_name || user.userId);
  const mine = personMayRequest(effectiveRequesters(a.requesters), user.userId, await teamsOfMember(user.userId), a.sponsor_member);
  const work:AgentWork=mine
    ? { agentKey: key, routine, trigger: "manual", member: { id: user.userId, name }, eventId }
    //  요청 관계 밖의 관리자가 깨운 것은 에이전트 자신의 일로 돈다. AI 계정은 누른 사람의 것부터 쓴다(#6745).
    : { agentKey: key, routine, trigger: "schedule", createdBy: null, asker: user.userId, text: `(관리자 ${name} 님이 화면에서 지금 깨웠다.)`, eventId };
  return {work,name:a.name};
}
