// 별도 프로젝트 대화와 이미 열린 예약 세션에 보내는 지시도 같은 요청 이력을 남긴다.
// 예약기가 보낸 데 성공한 것은 작업이 끝났다는 뜻이 아니다. 그 실행기의 보고를 받은 뒤에만 상태를 닫는다.
import { dataStores } from "../db/data-stores.js";
import { createHash, randomUUID } from "node:crypto";
import { itemsPool } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { echoComparable, ECHO_HEAD_CHARS } from "../sessions/outbox-echo-scan.js";
import type { DeliverResult } from "../terminal/deliver-prompt.js";
import type { LaunchSource } from "./launch-plan.js";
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
import { applyNotice,audienceOf,eventKey,observedPlan,receiveOwn,recordScheduledPhase,recordEntry,recordNotice } from "./session-ledger.js";
import { unheard } from "./turn-life.js";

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
type Dispatch=Pick<Opening,"sessionId"|"owner"|"event"|"plan"|"harness"|"node"|"audience">;
/** 보내기 전에 접수를 적는다. */
async function accept(o:Dispatch,extra:{told?:string}={}):Promise<string> {
  const {sessionId,owner,event,plan,harness,node,audience}=o;
  // 예약문을 받은 기존 대화가 다음 사람의 요청까지 예약으로 분류되지 않게 한다.
  if(plan.source==="project") await recordEntry(plan);
  await applyNotice(sessionId,owner,{action:"submit",event,request:event,kind:"request",agent:plan.agentKey,harness,node,audience},plan);
  const started=await dataStores.agents(itemsPool).query(`UPDATE session_run SET settings=settings||$3::jsonb
    WHERE owner=$1 AND event_key=$2 AND ended_at IS NULL AND NOT (settings ? 'delivery') RETURNING id`,
    [owner,plan.eventKey,JSON.stringify({delivery:"accepted",...extra})]);
  if(!started.rowCount) throw new HttpError(409,"이 요청의 실행 상태가 바뀌었습니다.");
  return started.rows[0].id;
}
/** 접수한 요청을 보내고 어디까지 전했는지 적는다. 대기열에 넣기만 했으면 아직 접수다. */
async function carry<T>({sessionId,owner,event}:Dispatch,id:string,send:()=>Promise<T>,sent:(value:T)=>{delivery:"accepted"|"delivered"|"received";outbox?:number}) {
  let value:T;
  try {value=await send();}
  catch(error) {
    await recordNotice(sessionId,()=>applyNotice(sessionId,owner,{action:"failed",event}));
    throw error;
  }
  // 수신 보고가 더 빨랐다면 이미 바뀐 상태를 절대 되돌리지 않는다. 전달 뒤의 기록 실패도 재발송하지 않는다.
  await recordNotice(sessionId,async()=>{
    await dataStores.agents(itemsPool).query(`UPDATE session_run SET settings=settings||$2::jsonb
      WHERE id=$1 AND settings->>'delivery'='accepted' AND ended_at IS NULL`,[id,JSON.stringify(sent(value))]);
  });
  return {value,run:"s"+id};
}
async function dispatch<T>(o:Opening,send:()=>Promise<T>,immediate:boolean) {
  return carry(o,await accept(o),send,()=>({delivery:immediate ? "received" : "delivered"}));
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

/** 서버와 앱이 열린 대화에 넣는 글의 계기. 사람이 단추로 답한 것은 사람의 요청이라 여기 들지 않는다. */
export type OwnSource=Extract<LaunchSource,"system"|"event"|"collect"|"app_call">;
// 훅은 받은 글을 한 줄로 펴서 앞부분만 알린다. 대기열이 대화 기록과 맞출 때와 같은 방법으로 견준다.
export const printOf=(text:string)=>createHash("sha256").update(echoComparable(text).slice(0,ECHO_HEAD_CHARS)).digest("hex");
/**
 * 서버나 앱이 열린 대화에 넣는 글을 보낸다. 사람이 시킨 말로 남지 않게 번호와 계기를 붙여 따로 적는다.
 * 글은 고치지 않는다. 하네스가 그 글을 받았다고 알리면(heardOwn) 수신으로 바꾼다. 이력을 적지 못해도 글은 보낸다.
 */
export async function dispatchOwn(session:string,text:string,source:OwnSource,send:()=>Promise<DeliverResult>):Promise<DeliverResult> {
  const ready=await (async()=>{
    const {getSessionState}=await import("../sessions/session-state.js");
    const event="own."+randomUUID(), st=await getSessionState(session), plan=st && await observedPlan(st,event);
    if(!st || !plan) return;
    const o:Dispatch={sessionId:session,owner:st.owner,event,harness:st.harness,node:st.node_id ?? null,plan:{...plan,source},audience:audienceOf(st)};
    return {o,id:await accept(o,{told:printOf(text)})};
  })().catch((e:unknown)=>{ logger.warn({session,source,err:(e as Error).message},"서버가 넣는 글의 실행 이력을 적지 못했다"); });
  if(!ready) return send();
  const {value,run}=await carry(ready.o,ready.id,send,v=>"queued" in v ? {delivery:"accepted",outbox:v.outbox_id} : {delivery:"delivered"});
  return {...value,run};
}
/** 하네스가 받은 글이 서버나 앱이 보낸 것이면 그 요청의 수신으로 적고 계기를 준다. 사람이 한 말이면 null이다. 같은 수신을 두 번 알려도 사람의 말로 읽지 않는다. */
export async function heardOwn(session:string,owner:string,text:unknown,n:{event?:string;request?:string;harness?:unknown;attempt?:string;cut:()=>Promise<boolean>}):Promise<OwnSource|null> {
  if(typeof text!=="string" || !text.trim()) return null;
  const {rows}=await itemsPool.query(`SELECT r.id::text AS id,r.source,r.session_id AS root,s.events,r.settings->>'delivery' AS delivery,
      r.ended_at IS NULL OR r.settings->>'closed' IN ('no_receipt','unsent') AS waits
    FROM session_run r JOIN LATERAL (SELECT session_id,harness,events FROM session_run_segment WHERE run_id=r.id ORDER BY n DESC LIMIT 1) s ON true
    WHERE r.owner=$1 AND r.session_id=COALESCE((SELECT origin_id FROM session_entry WHERE session_id=$2 AND owner=$1),$2)
      AND r.settings->>'told'=$3 AND s.session_id=$2 AND s.harness=COALESCE($4,s.harness) ORDER BY r.id`,
    [owner,session,printOf(text),typeof n.harness==="string" ? n.harness : null]);
  const row=rows.find(r=>unheard(r.delivery) ? r.waits : n.event && r.events.includes(eventKey(r.root,n.event)));
  if(!row) return null;
  void recordNotice(session,async()=>receiveOwn(session,owner,row.id,{...n,cut:await n.cut()}));
  return row.source;
}
/** 서버가 보낸 글이 어디까지 갔나. failed와 cancelled는 대화에 들어가지 않은 것이고, unknown은 넣었지만 받았는지 확인할 길이 없는 것이다. */
export type OwnReceipt="received"|"waiting"|"failed"|"cancelled"|"unknown";
export async function ownReceipt(o:{run?:string|null;outbox?:number|null}):Promise<OwnReceipt> {
  const run=o.run ? (await itemsPool.query("SELECT settings->>'delivery' AS delivery,ended_at IS NULL AS open FROM session_run WHERE id=$1",[o.run.slice(1)])).rows[0] : null;
  if(run?.delivery==="received") return "received";
  if(o.outbox) {
    const status=(await itemsPool.query("SELECT status FROM org_session_outbox WHERE id=$1",[o.outbox])).rows[0]?.status;
    if(!status) return "cancelled";
    if(status==="delivered") return "received";
    if(status==="failed") return "failed";
    if(status!=="sent") return "waiting";
  }
  return run?.open ? "waiting" : "unknown";
}
