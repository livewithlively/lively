import type { Routine } from "./agent-spec.js";
import type { RecordCtx, Row } from "./service.js";

/** 업무를 저장하는 사람과 에이전트가 서로의 과업 권한을 대신 쓰지 않는다.
 *  새 연결·다시 켜기·승인에 적용한다. 비활성화와 연결 해제는 과업이 없어져도 가능하다. */
export async function taskLinksAllowed(c:RecordCtx, before:Row|null, patch:Row, request?:Row):Promise<boolean> {
  if (!Array.isArray(patch.routines)) return true;
  const previous:Routine[]=before?.routines ?? [];
  const added=(patch.routines as Routine[]).filter(d=>{
    if (!d.task_id) return false;
    const old=previous.find(x=>x.key===d.key);
    return !old || old.task_id!==d.task_id || (old.enabled===false && d.enabled!==false);
  });
  if (!added.length) return true;
  const people=new Set<string>(), agents=new Set<string>();
  if (c.agent) agents.add(String(c.agent.key));
  const person=c.agent ? c.steered_by : c.member;
  if (person) people.add(person);
  if (request?.proposed_via==="agent") {
    if (request.steered_by) people.add(request.steered_by);
    if (request.proposed_by?.startsWith("agent:")) agents.add(request.proposed_by.slice(6));
  }
  if (request?.proposed_via==="human" && request.proposed_by) people.add(request.proposed_by);
  if (!people.size && !agents.size) return false;
  const {canRequestProductReview}=await import("../../apps/product-events.js");
  const {canWorkOnTask}=await import("../../agent-runtime/event-queue.js");
  for (const id of new Set(added.map(d=>d.task_id!))) {
    for (const member of people) if (!await canRequestProductReview("projects",{task_id:id},member)) return false;
    for (const agent of agents) if (!await canWorkOnTask(agent,id)) return false;
  }
  return true;
}
