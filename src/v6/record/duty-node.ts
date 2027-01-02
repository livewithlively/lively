import { runChoiceOf } from "./run-setup.js";

type Duty = { key:string; execution?:{ node?:string } };
type Definition = { sponsor_member?:string; run_setup?:unknown; routines?:readonly Duty[] };

function selectedNodes(before:Definition|null, change:Definition) {
  const sponsorChanged=change.sponsor_member!=null && change.sponsor_member!==before?.sponsor_member;
  const next=change.routines ?? (sponsorChanged ? before?.routines : undefined);
  return (next ?? []).flatMap(d=>{
    const node=d.execution?.node;
    if (typeof node!=="string" || !node.startsWith("node:")) return [];
    const former=before?.routines?.find(r=>r.key===d.key)?.execution?.node;
    const inherited=runChoiceOf(before?.run_setup).node;
    return [{key:d.key,node,newPlace:sponsorChanged || !(node===former || node.slice(5)===inherited)}];
  });
}

/** 한 업무의 컴퓨터 승인은 다른 업무나 새 책임자에게 자동으로 넘어가지 않는다. */
export function needsDutyNodeApproval(before:Definition|null, change:Definition):boolean {
  return selectedNodes(before,change).some(x=>x.newPlace);
}

/** 미리보기와 저장, 대기 건을 승인할 때 각각 현재 소유자와 공유 여부를 검증한다. */
export async function checkDutyNodes(before:Definition|null, change:Definition, only?:string):Promise<void> {
  const nodes=new Set(selectedNodes(before,change).filter(x=>!only || x.key===only || x.newPlace).map(x=>x.node));
  if (!nodes.size) return;
  const { checkWorkNode }=await import("./work-limits.js");
  for (const node of nodes) await checkWorkNode(change.sponsor_member ?? before?.sponsor_member ?? "",node);
}
