// 별도 프로젝트 대화와 이미 열린 예약 세션에 보내는 지시도 같은 요청 이력을 남긴다.
// 예약기가 보낸 데 성공한 것은 작업이 끝났다는 뜻이 아니다. 그 실행기의 보고를 받은 뒤에만 상태를 닫는다.
import { dataStores } from "../db/data-stores.js";
import { randomUUID } from "node:crypto";
import { itemsPool } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { sessionAgentState,composeAgentContext } from "../v6/record/session-agent.js";
import { keepsSelection } from "../v6/record/conversation-agent.js";
import { conversationPlan } from "./admission.js";
import { conversationGuide,readPreferences } from "./conversation-settings.js";
import { conversationRuntime } from "./entry-settings.js";
import { readGuide } from "./guide-store.js";
import type { Guide } from "./guidance.js";
import { getStored } from "./session-asset-access.js";
import { selectedSessionSkillIds } from "./session-assets.js";
import { currentWorkspaceId } from "./ports.js";
import { applyNotice,audienceOf,recordScheduledPhase,recordEntry,recordNotice } from "./session-ledger.js";

type Seat={
  owner:string;id:string;harness:string;flags?:Record<string,unknown>;autoApprove?:boolean;
  projectId?:number|null;node?:string|null;invites?:string[];resume?:string;rootKey?:string;subpath?:string;
};
type Persona=string|((assigned:boolean)=>string);
async function opening(st:Seat,event:string,source:"project"|"schedule",persona:Persona="",previewGuide?:Guide) {
  const {id,owner,harness}=st;
  const [guide,agent,prefs,current]=await Promise.all([
    previewGuide ?? readGuide(),sessionAgentState(id,owner),readPreferences(id,owner),getStored(id),
  ]);
  if(!agent.usable && !agent.followsDefault && !agent.off) throw new HttpError(409,"이 대화를 맡은 에이전트의 상태와 요청 권한을 확인해 주세요.");
  const agentKey=agent.usable ? agent.key : null;
  if (current?.applied.agentHandoff) throw (await import("./session-agent-handoff.js")).reopenForAgent();
  if(current && (current.ended || current.memberId!==owner || !keepsSelection(current.agentKey,agent) || current.appId || current.harness!==harness))
    throw new HttpError(409,"대화의 소유자와 담당 또는 실행 도구가 바뀌었습니다. 이 대화의 실행 설정을 확인해 주세요.");
  const session=current?.selection;
  const choice=conversationPlan({
    workspaceId:currentWorkspaceId(),member:owner,sessionId:id,eventId:event,agentKey,source,
    harness,node:st.node ?? null,guide,revision:guide.revision,preferences:prefs.values,
    runtime:conversationRuntime(st),defaultAgent:agent.followsDefault ? agentKey : null,
    session,ceilings:session?.tools ? {tools:{allowed:session.tools}} : undefined,
  });
  if(!choice.ok) throw new HttpError(409,"이 대화의 실행 설정을 적용할 수 없습니다.");
  const role=agentKey ? await composeAgentContext(agentKey,owner,await selectedSessionSkillIds(id,owner,agentKey)) : "";
  // 이미 열린 대화에는 첫 요청 때 담당의 글이 한 번 실린다. 예약문마다 되풀이하지 않는다.
  const carried=source==="schedule" && !!role && await (await import("../terminal/session-project-routes.js")).hookCarriesAgent(id,owner,harness);
  const guidance=conversationGuide(guide,source==="schedule" ? source : "conversation",prefs,
    [role,typeof persona==="function" ? persona(!!role) : persona].filter(Boolean).join("\n\n"),carried);
  return {sessionId:id,owner,event,harness,plan:choice.plan,instructions:guidance.text,guidance,current,role,carried,node:st.node ?? null,
    audience:audienceOf({owner,project_id:st.projectId ?? null,invites:st.invites ?? []})};
}

type Opening=Awaited<ReturnType<typeof opening>>;
async function dispatch<T>(o:Opening,send:()=>Promise<T>,immediate:boolean) {
  const {sessionId,owner,event,plan,harness,node,audience}=o;
  // 예약문을 받은 기존 대화가 다음 사람의 요청까지 예약으로 분류되지 않게 한다.
  if(plan.source==="project") await recordEntry(plan);
  await applyNotice(sessionId,owner,{action:"submit",event,request:event,kind:"request",agent:plan.agentKey,harness,node,audience},plan);
  const started=await dataStores.agents(itemsPool).query(`UPDATE session_run SET settings=settings||'{"delivery":"accepted"}'::jsonb
    WHERE owner=$1 AND event_key=$2 AND ended_at IS NULL AND NOT (settings ? 'delivery') RETURNING id`,[owner,plan.eventKey]);
  if(!started.rowCount) throw new HttpError(409,"이 요청의 실행 상태가 바뀌었습니다.");
  const id=started.rows[0].id;
  let value:T;
  try {value=await send();}
  catch(error) {
    await recordNotice(sessionId,()=>applyNotice(sessionId,owner,{action:"failed",event}));
    throw error;
  }
  // 수신 보고가 더 빨랐다면 이미 바뀐 상태를 절대 되돌리지 않는다. 전달 뒤의 기록 실패도 재발송하지 않는다.
  await recordNotice(sessionId,async()=>{
    await dataStores.agents(itemsPool).query(`UPDATE session_run SET settings=jsonb_set(settings,'{delivery}',to_jsonb($2::text))
      WHERE id=$1 AND settings->>'delivery'='accepted' AND ended_at IS NULL`,[id,immediate ? "received" : "delivered"]);
  });
  return {value,run:"s"+id};
}

export async function projectOpening(o:{member:string;projectId:number;turnId:string;persona:Persona;previous?:string}) {
  const prior=o.previous;
  const st={owner:o.member,id:prior ?? randomUUID(),projectId:o.projectId,harness:"claude",autoApprove:false,resume:prior};
  let chosen=await opening(st,o.turnId,"project",o.persona);
  let resume=!!prior;
  if(prior) {
    const last=(await itemsPool.query(`SELECT agent_key FROM session_run WHERE session_id=$1 AND owner=$2
      AND source='project' ORDER BY id DESC LIMIT 1`,[prior,o.member])).rows[0];
    // 담당이 바뀌면 원래 사용자의 대화 목차는 유지한다. 이전 담당의 내부 지시·기억은 새 실행기에 넘기지 않는다.
    if(!last || last.agent_key!==chosen.plan.agentKey) {
      chosen=await opening({...st,id:randomUUID(),resume:undefined},o.turnId,"project",o.persona);
      resume=false;
    }
  }
  return {...chosen,resume};
}

export async function dispatchProject<T>(o:Opening,spawn:()=>Promise<T>) {
  return dispatch(o,spawn,true);
}

/** 상시 세션은 일반 대화의 복원 표에 없을 수 있다. 편집용 이름으로 세션 주인을 추측하지 않는다. */
export async function scheduledSeat(sessionId:string):Promise<Seat> {
  const { managedAccount,managedNode }=await import("../sessions/managed-sessions.js");
  const rows=(await itemsPool.query(`SELECT m.id,m.session_id,m.account,m.harness,m.flags,m.auto_approve,m.enabled FROM org_managed_session m
    WHERE m.session_id=$1 ORDER BY m.enabled DESC`,[sessionId])).rows;
  if(rows[1]?.enabled) throw new HttpError(409,"이 세션에 연결된 상시 세션이 여러 개입니다. 연결을 확인해 주세요.");
  const managed=rows[0];
  if(managed) {
    if(!managed.enabled) throw new HttpError(409,"상시 대화가 꺼져 있습니다.");
    const active=await managedNode(managed);
    return {
      id:sessionId,owner:managedAccount(managed),harness:managed.harness || "claude",
      flags:active?.row.flags ?? managed.flags ?? {},autoApprove:active?.row.autoApprove ?? !!managed.auto_approve,
      node:active?.node ?? null,invites:active?.row.invites,
    };
  }
  const {getSessionState}=await import("../sessions/session-state.js");
  const state=await getSessionState(sessionId);
  if(!state || state.read_only || state.incognito || state.app_id || state.superseded_by || state.exited_at ||
      state.harness==="shell" || state.kind==="login" || state.kind==="task")
    throw new HttpError(403,"예약한 대화의 소유자와 실행 가능 상태를 확인해 주세요.");
  return {id:sessionId,owner:state.owner,harness:state.harness,flags:state.flags,
    rootKey:state.root_key ?? undefined,subpath:state.subpath ?? undefined,
    autoApprove:state.auto_approve,projectId:state.project_id,node:state.node_id,invites:state.invites};
}

export async function scheduledOpening(st:Seat,event:string,guide?:Guide) {
  return opening(st,event,"schedule","",guide);
}

export async function deliverScheduled(st:Seat,text:string,send:(message:string)=>Promise<void>) {
  const request_id="schedule."+randomUUID();
  const ready=await scheduledOpening(st,request_id);
  const prompt=["[예약 요청 "+request_id+"]",ready.instructions,text].filter(Boolean).join("\n\n");
  const {run}=await dispatch(ready,()=>send(prompt),false);
  return {request_id,run,delivered:true};
}

const scheduled=/^schedule\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export async function reportScheduled(session:string,owner:string,message:{
  request?:string;phase:string;harness:unknown;attempt?:string;bg?:number|null;hold?:boolean;waits?:boolean;
}) {
  const {request,phase,harness,bg,hold,waits,attempt}=message;
  if(!request || !scheduled.test(request) || typeof harness!=="string" || !["busy","waiting","idle"].includes(phase)) return false;
  return recordScheduledPhase(session,owner,harness,{action:"phase",phase,request,event:request,bg,hold,waits,attempt});
}
