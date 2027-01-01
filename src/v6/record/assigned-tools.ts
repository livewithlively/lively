// 설치 앱의 도구는 담당에게 허용한 판, 실제로 맡긴 사람, 이 실행의 시작 범위를 모두 만족해야 한다.
import type { LivelyUser } from "../../context.js";
import { assignedApps, activeAssignments, type AssignmentGrant, type AssignedApp } from "../../apps/agent-assignment.js";
import { getActiveGrant } from "../../org/store/apps.js";
import type { WorkScope } from "../../agent-runtime/work-settings.js";
import { loadRun, type RunRow } from "./run-store.js";
import { askerOf, outsideToolNames } from "./member-tools.js";

type Identity = Pick<RunRow,"identity"|"requester"|"audience"|"execution">;

export async function workApplications(key:string,run:Identity,only?:string):Promise<AssignedApp[]> {
  if (run.identity.kind!=="agent" || run.audience.hasExternal) return [];
  const asked=askerOf(run.requester,key);
  if (asked==="outside") return [];
  // 저장된 실행에 배정이 없으면 이후의 허용으로 도구가 늘지 않는다.
  const chosen=run.execution?.assigned;
  if (run.execution && !chosen?.length) return [];
  const current=await assignedApps(run.identity.memberId,key);
  const candidates=current.filter(app=>(!only || app.tools.some(t=>t.name===only)) &&
    (!run.execution || chosen?.some(x=>x.id===app.id && x.approval===app.approval && x.release===app.release)));
  if (!candidates.length) return [];
  const [{toolCandidates},outside]=await Promise.all([import("../../mcp/mcp-surface.js"),outsideToolNames()]);
  const taken=new Set([...toolCandidates().map(t=>t.name),...outside]);
  const result:AssignedApp[]=[];
  for (const app of candidates) {
    if (typeof asked==="object" && !await getActiveGrant(app.id,asked.member)) continue;
    const tools=app.tools.filter(t=>!taken.has(t.name) && !(t.write && run.execution?.readOnly));
    if (!tools.length) continue;
    for(const t of tools) taken.add(t.name);
    result.push({...app,tools});
  }
  return result;
}

//  도구 이름을 지키는 것 외에 실제 요청의 앱과 허용 번호까지 확인한다.
//  같은 이름의 도구가 다른 앱으로 이동해도 이전 자격에 새 앱이 붙지 않는다.
export async function currentAppGrants(user:LivelyUser):Promise<Map<string,AssignmentGrant>> {
  const ref=user.run;
  const allowed=new Map<string,AssignmentGrant>();
  if(!ref || ref.grant) return allowed;
  const row=await loadRun(ref.run);
  if (!row || row.closed || row.identity.kind!=="agent" || row.identity.memberId!==user.userId ||
    !row.execution?.assigned?.length) return allowed;
  const current=await activeAssignments(user.userId);
  for (const x of row.execution.assigned) {
    const g=current.find(g=>g.app_id===x.id && g.assignment.id===x.approval && g.assignment.release===x.release);
    if (g) allowed.set(g.app_id,g);
  }
  return allowed;
}

export function selectApplications(apps:AssignedApp[],scope:WorkScope,allowed:Set<string>) {
  const selected=[];
  for (const a of apps) {
    if (scope.apps && !scope.apps.includes(a.id)) {
      for (const t of a.tools) allowed.delete(t.name);
      continue;
    }
    const tools=a.tools.filter(t=>allowed.has(t.name) && (!scope.tools || scope.tools.includes(t.name)) &&
      (!scope.readOnly || !t.write));
    if(tools.length) selected.push({id:a.id,approval:a.approval,release:a.release,reads:tools.filter(t=>!t.write).map(t=>t.name)});
  }
  if(selected.length) scope.assigned=selected;
}
