import { itemsPool } from "../db/client.js";
import { getActiveGrant } from "../org/store/apps.js";
import type { AssignmentGrant } from "./agent-assignment.js";

/** 서버가 승인 시 발급한 번호와 설치 판. 실행 원인과 계정 정보는 포함하지 않는다. */
export type AppAssignment = Pick<AssignmentGrant["assignment"],"id"|"release">;
interface Reference { call?:number; job?:number; assignment?:AppAssignment }
interface Grant { scopes:string[]; tools:string[]; assignment?:AppAssignment }

/** 발송 시 고정한 승인과 현재 허용을 모두 확인한다. 사람의 요청은 원래 사용자 동의를 쓴다. */
export async function appDispatchGrant(app:string,member:string,ref:Reference={}):Promise<Grant|null> {
  let stamp=ref.assignment;
  const id=ref.job ?? ref.call;
  if (id!=null) {
    if (stamp || !Number.isSafeInteger(id) || id<1 || (ref.job!=null && ref.call!=null)) return null;
    const table=ref.job!=null ? "org_app_job" : "org_app_call";
    const read=(fields:string)=>itemsPool.query(`SELECT ${fields} AS approval FROM ${table}
      WHERE id=$1 AND app_id=$2 AND requester=$3`,[id,app,member]);
    // 구판의 작업에는 별도 배정이 없다. 그때도 앱과 요청자가 일치해야 한다.
    const result=await read("agent_assignment").catch((error:unknown)=>{
      if ((error as {code?:string})?.code!=="42703") throw error;
      return read("NULL::jsonb");
    });
    if (!result.rows[0]) return null;
    stamp=result.rows[0].approval;
  }
  if (stamp==null) return getActiveGrant(app,member);
  if (!stamp.id || !stamp.release) return null;
  const { activeAssignments,assignedApps }=await import("./agent-assignment.js");
  const granted=(await activeAssignments(member)).find(g=>g.app_id===app &&
    g.assignment.id===stamp.id && g.assignment.release===stamp.release);
  if (!granted) return null;
  const current=await assignedApps(member,granted.assignment.agent);
  if (!current.some(a=>a.id===app && a.approval===stamp.id && a.release===stamp.release)) return null;
  return {scopes:granted.scopes,tools:granted.tools,assignment:stamp};
}
