import { createHash } from "node:crypto";
import type { Audience, Requester, WorkDelivery } from "./contract.js";
import type { Settings } from "./settings.js";

/** 독립 업무의 같은 담당·신원·공개 범위에만 이전 대화를 잇는다.
 * 원래 답하는 자리가 있으면 그 자리로만 돌려준다. */
export function workDelivery(agent:{id:string; key:string; sponsor:string},duty:string,values:Settings,
  requester:Requester,audience:Audience):WorkDelivery {
  if (requester.outside || requester.appId || audience.placeKey!=="lively:work:"+agent.key ||
      audience.scope!=="group" || audience.hasExternal || audience.memberId) {
    return {groupBy:"request",resultTarget:"source"};
  }
  const notify = values.resultTarget==="sponsor" && !!agent.sponsor;
  const delivery:WorkDelivery=notify ? {groupBy:"request",resultTarget:"sponsor",resultMember:agent.sponsor}
    : {groupBy:"request",resultTarget:"record"};
  if(values.groupBy!=="duty") return delivery;
  const {actor,asker,createdBy}=requester;
  // 사건 식별자와 표시 이름은 바뀌어도 된다. 권한의 근거와 원본 앱은 같아야 한다.
  const key=[agent.id,agent.key,agent.sponsor,duty,values.project,values.source,requester.trigger,asker,createdBy,
    actor.kind,actor.system,actor.externalId,actor.memberId,actor.assurance,actor.standing,audience.placeKey];
  const groupKey="duty:"+createHash("sha256").update(JSON.stringify(key)).digest("hex");
  return {...delivery,groupBy:"duty",groupKey};
}

export function sameDelivery(a:WorkDelivery,b:WorkDelivery) {
  return a.groupBy===b.groupBy && a.groupKey===b.groupKey && a.resultTarget===b.resultTarget && a.resultMember===b.resultMember;
}

// 확정한 수신자와 지금 실행 이력을 볼 수 있는 책임자가 같을 때만 개인 알림을 남긴다.
// 완료 사건은 중복 전달될 수 있다. 알림의 사건 번호와 저장소의 고유 제약으로 중복을 막는다.
export async function notifyWorkResult(runId:string):Promise<void> {
  const {inId}=await import("./plan.js");
  const id=inId("r",runId);
  if (id===null) return;
  const {itemsPool}=await import("../db/client.js");
  const {rows}=await itemsPool.query<{agent:string;member:string}>(`
    SELECT a.key AS agent,m.id AS member
    FROM org_agent_run r JOIN agent_run_policy p ON p.run_id=$2 AND p.tenant_id=r.tenant_id
    JOIN agent a ON a.id=p.agent_id AND a.tenant_id=r.tenant_id
    JOIN org_member m ON m.id=a.sponsor_member AND m.kind='human' AND m.state='active'
    WHERE r.id=$1 AND r.ended_at IS NOT NULL AND r.state='done'
      AND r.mode='autonomous' AND p.mode=r.mode AND p.identity_kind='agent'
      AND r.work->'delivery'->>'resultTarget'='sponsor' AND r.work->'delivery'->>'resultMember'=m.id
      AND a.key=COALESCE(r.agent->>'key',r.asked_agent)
      AND p.private_owner IS NULL AND p.audience=r.audience AND p.output=r.audience AND r.visible_to=r.audience
      AND r.audience->>'placeKey'='lively:work:'||a.key AND r.audience->>'hasExternal'='false'
      AND r.audience->>'scope'='group' AND r.requester->>'appId' IS NULL`,[id,runId]);
  const target=rows[0];
  if (!target) return;
  const {getNotifyPrefs}=await import("../v6/notify-pref-store.js");
  if (!(await getNotifyPrefs(target.member)).session_done) return;
  const {notifyMember}=await import("../apps/notify.js");
  await notifyMember({appId:"ai-session",memberId:target.member,kind:"session",title:"담당 업무 한 건을 마쳤습니다.",
    href:`#/agents/${encodeURIComponent(target.agent)}?tab=work&run=${runId}`, event_id:"agent-work:"+runId});
}
