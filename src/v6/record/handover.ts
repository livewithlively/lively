// 담당을 바꿀 수 있는 연결과 그대로 두어야 하는 이력을 구분한다. 대화 본문, 개인 기억,
// 승인한 계정, 외부 쓰기 허가, 진행 중인 실행은 후임의 설정으로 복사하지 않는다.
import { requireScheduleOwner } from "../../auth/member-operation.js";
import { signalCatalog } from "../../agent-runtime/work-trigger.js";
import { liveTask } from "../../apps/product-events.js";
import { AGENT_JOBS } from "../../apps/providers/jobs.js";
import { normalizeAgentRoutes, type AgentRouteMatch } from "../../org/bridge/agent-plan.js";
import { isSlackTransport } from "../../org/bridge/plan.js";
import { audit } from "../../org/store/audit.js";
import { nodePinTarget } from "../../scheduler/node-pin.js";
import { taskParticipants } from "../task-assignees.js";
import { appMayCall, effectiveRequesters, externalMayRequest, type Routine } from "./agent-spec.js";
import { isDefaultAgent } from "./default-agent.js";
import { leaderSettings } from "./memory-review.js";
import { callNames, dutyChange, dutyRevision, freeName, managedAgent } from "./self-duty.js";
import { fail, sha256, type Q, type RecordCtx, type Row } from "./service.js";

export interface Connection {
  key:string;
  kind:"duty"|"schedule"|"event"|"request"|"slack"|"cron"|"app"|"session"|"managed"|"delegation"|"queue"|"default"|"task"|"memory_review";
  label:string;
  on:boolean;
  reason:string|null;
  handover:boolean;
  blocks_retirement:boolean;
  href?:string;
  enabled?:boolean;
  editable?:boolean;
  external?:boolean;
  match?:AgentRouteMatch;
  duty?:string;
}

export function chooseConnections(connections:Connection[],selected:unknown):Connection[] {
  if (!Array.isArray(selected) || !selected.length || selected.length>200 || selected.length!==new Set(selected).size)
    return fail("invalid","넘길 연결을 한 번씩 선택해 주세요.");
  const wanted=connections.filter(row=>selected.includes(row.key));
  if (wanted.length!==selected.length || wanted.some(row=>!row.handover))
    return fail("forbidden","이전할 수 있는 연결만 선택해 주세요.");
  return wanted;
}

export function connectionRevision(agent:Row, connections:Connection[], versions:unknown[]=[]):string {
  return sha256(JSON.stringify([agent.id,agent.stage,dutyRevision(agent),connections,versions])).slice(0,24);
}

const active=(agent:Row)=>agent.stage!=="paused" && agent.stage!=="retired";
const requests=(agent:Row)=>effectiveRequesters(agent.requesters);
const routings=(agent:Row):Routine[]=>Array.isArray(agent.routines) ? agent.routines : [];
const stable=(arr:Connection[])=>arr.sort((a,b)=>a.key.localeCompare(b.key));
const stopReason=(agent:Row)=>active(agent) ? null : agent.stage==="retired" ? "담당이 물러났습니다." : "담당이 멈췄습니다.";
const onScreen=(c:RecordCtx)=>c.surface==="web" && !!c.member && !c.agent;
/** 읽기만 하는 줄이다. 후임에게 넘기지 않고 물러남을 막지도 않는다. */
const notice=(agent:Row,kind:Connection["kind"],key:string,label:string):Connection=>({kind,key,label,
  on:active(agent),reason:stopReason(agent),handover:false,blocks_retirement:false});

const slackKey=(r:Row)=>`slack:${r.bridge_id}:${r.seq}`;
export function cannotStartSlack(agent:Row,r:Row,bridge:Row|undefined,valid:boolean):string|null {
  if (r.retired_at) return "은퇴할 때 중지했습니다.";
  if (!bridge || !isSlackTransport(bridge.transport)) return "원래 슬랙 연결이 없습니다.";
  if (!bridge.enabled) return "공용 슬랙 봇이 꺼져 있습니다.";
  if (!valid) return "원래 슬랙 연결에서 호출 조건을 확인해 주세요.";
  if (r.routine && !routings(agent).some(d=>d.key===r.routine && d.enabled)) return "업무를 실행할 수 없습니다.";
  if (r.external && !externalMayRequest(requests(agent))) return "담당이 외부 요청을 받지 않습니다.";
  return null;
}

// 같은 사람의 대화에서만 원래 대화 주소를 연다. 접근을 확인할 수 없으면 건수만 합친다.
// 위탁은 지시한 대화에 연결한다. 배차된 작업자의 세션이나 위탁 본문은 반환하지 않는다.
async function sessionConnections(q:Q,c:RecordCtx,before:Row,key:string,stopped:string|null) {
  const rows:Connection[]=[];
  const stateJoin=(id:string,owner:string)=>before.states
    ? `LEFT JOIN org_session_state x ON x.id=${id} AND ${owner}=$2 AND x.owner=$2 AND NOT x.incognito` : "";
  const args=before.states ? [key,c.member] : [key];
  const link=(id:string|null)=>id ? {href:"#/s/"+encodeURIComponent(id)} : {};
  if (before.sessions) {
    const ordinary=before.managed ? "m.id IS NULL" : "true";
    const reveal=(col:string)=>before.states ? `CASE WHEN ${ordinary} THEN x.${col} END` : "NULL::text";
    const sessions=await q.all(`SELECT ${reveal("id")} AS id,${reveal("label")} AS title,
      ${before.managed ? "CASE WHEN m.id IS NOT NULL THEN m.enabled END" : "NULL::boolean"} AS managed,
      ${before.managed && c.admin ? "m.id" : "NULL::text"} AS managed_id,
      ${before.managed && c.admin ? "m.label" : "NULL::text"} AS managed_label,count(*)::int AS n
      FROM org_session_agent s ${stateJoin("s.session_id","s.member_id")}
      ${before.managed ? "LEFT JOIN org_managed_session m ON m.session_id=s.session_id" : ""}
      WHERE s.agent_key=$1 AND s.detached_at IS NULL GROUP BY 1,2,3,4,5`,args);
    for (const s of sessions) {
      if (s.managed==null) rows.push({kind:"session",key:s.id ? "session:mine:"+s.id : "session:active",
        label:s.id ? s.title || "내 대화" : `담당으로 지정된 대화 ${s.n}건`,...link(s.id),
        on:!stopped,reason:stopped,handover:false,blocks_retirement:false});
      else {
        const reason=stopped ?? (s.managed ? null : "상시 세션이 꺼져 있습니다.");
        rows.push({kind:"managed",key:s.managed_id ? "managed:id:"+s.managed_id : "managed:"+(s.managed?"active":"disabled"),
          label:s.managed_label || s.managed_id || `상시 세션 ${s.n}건`,...(c.admin ? {href:"#/automation/sessions"} : {}),
          on:!reason,reason,handover:false,blocks_retirement:false});
      }
    }
  }
  if (before.tasks) {
    const tasks=await q.all(`SELECT ${before.states ? "x.id" : "NULL::text"} AS id,t.status,count(*)::int AS n
      FROM org_task t ${stateJoin("t.requester_session","t.requester")} WHERE t.agent_key=$1
      AND t.exec_profile IS NULL AND t.status IN ('queued','running') GROUP BY 1,2`,args);
    for (const t of tasks) rows.push({kind:"delegation",key:"delegation:"+t.status+":"+(t.id ?? ""),
      label:`${t.status==="queued" ? "대기" : "실행"} 중인 위탁 ${t.n}건`,...link(t.id),
      on:!stopped,reason:stopped,handover:false,blocks_retirement:false});
  }
  return rows;
}

async function inspect(q:Q,c:RecordCtx,agent:Row,known?:Row[],lock=false) {
  const human=onScreen(c);
  const canMove=human && active(agent);
  const stopped=stopReason(agent);
  const entries:Connection[]=[];
  const key=agent.key;
  const suffix=lock ? " FOR NO KEY UPDATE" : "";
  const before=await q.one(`SELECT to_regclass('org_bridge_agent_route') IS NOT NULL AS routes,
    to_regclass('org_task') IS NOT NULL AS tasks, to_regclass('org_managed_session') IS NOT NULL AS managed,
    to_regclass('org_session_state') IS NOT NULL AS states,
    to_regclass('org_slack_bridge') IS NOT NULL AS bridges,
    to_regclass('org_session_agent') IS NOT NULL AS sessions, to_regclass('agent_event_queue') IS NOT NULL AS queued`);
  const triggers=known ?? await q.all(`SELECT key,spec,revision,locked,archived,app_install FROM agent_work_trigger
    WHERE agent_key=$1 ORDER BY key${suffix}`,[key]);
  const jobs=await q.all(`SELECT id,action,params,label,enabled,auto_disabled_at,version,created_by,updated_at FROM org_cron
    WHERE action='agent_routine' AND starts_with(id,'agent:'||$1||':')
       OR action=ANY($2::text[]) AND btrim(params->>'agent_key')=$1 ORDER BY id${suffix}`,[key,AGENT_JOBS]);
  const routes=before.routes && human ? await q.all(`SELECT bridge_id,seq,match,external,enabled,routine,created_at,
    to_jsonb(r)->>'retired_at' AS retired_at FROM org_bridge_agent_route r WHERE agent_key=$1 ORDER BY bridge_id,seq${suffix}`,[key]) : [];
  const bridges=routes.length && before.bridges ? await q.all(`SELECT id,enabled,transport,updated_at FROM org_slack_bridge
    WHERE id=ANY($1::text[]) ORDER BY id${lock ? " FOR SHARE" : ""}`,[routes.map(r=>r.bridge_id)]) : [];
  const duties=routings(agent);
  for (const d of duties) {
    const job=jobs.find(j=>j.id==="agent:"+key+":"+d.key);
    const held=!!d.cron && d.enabled!==false && (!job?.enabled || !!job.auto_disabled_at);
    const reason=stopped ?? (d.enabled===false ? "업무가 꺼져 있습니다." : null);
    const movable=canMove && !held;
    entries.push({kind:"duty",key:"duty:"+d.key,label:d.title || d.key,duty:d.key,
      on:!reason,reason,handover:movable,blocks_retirement:false});
    if (d.cron) {
      const blocked=reason ?? (job?.auto_disabled_at ? "연속 실패로 예약이 중지됐습니다." :
        !job ? "예약을 아직 등록하지 못했습니다." : !job.enabled ? "예약이 꺼져 있습니다." : null);
      entries.push({kind:"schedule",key:"schedule:"+d.key,duty:d.key,label:d.cron,
        on:!blocked,reason:blocked,handover:false,blocks_retirement:false});
    }
  }
  const {publishedSource}=await import("./self-trigger.js");
  const apps=new Map<string, { installation:string; signals:ReturnType<typeof signalCatalog> } | null>();
  for (const r of triggers) {
    if (r.archived) continue;
    const spec=r.spec;
    const d=duties.find(t=>t.key===spec.duty);
    if (!apps.has(spec.app)) {
      const source=await publishedSource(spec.app,q);
      apps.set(spec.app,source ? {installation:source.installed_at,signals:signalCatalog(source)} : null);
    }
    const app=apps.get(spec.app);
    const reason=stopped ?? (!spec.enabled ? r.locked ? "사람이 호출을 중지했습니다." : "호출이 꺼져 있습니다." :
      !d || !d.enabled ? "연결된 업무가 꺼져 있습니다." :
      !appMayCall(requests(agent),spec.app) ? "담당이 앱의 요청을 받지 않습니다." :
      !app || app.installation!==r.app_install ? "앱 설치 상태가 달라졌습니다." : app.signals.issue(spec));
    entries.push({kind:spec.kind,key:"trigger:"+r.key,duty:spec.duty,label:app?.signals.label(spec) ?? spec.app+" · "+spec.name,
      enabled:spec.enabled,on:!reason,reason,handover:false,blocks_retirement:false});
  }

  // 사람 화면에서만 외부 연결의 표시 이름을 조회한다. 에이전트 도구는 자기 업무와 승인된 앱 호출만 본다.
  if (human) {
    if (await isDefaultAgent(q,agent.id)) entries.push(notice(agent,"default","default","담당을 고르지 않은 대화와 메신저 요청"));
    const duties=(await (await import("../../apps/builtin-servers.js")).emitToApps("agent.duties",{agent:key})).flat();
    for (const d of duties) entries.push({kind:"app",key:"app:"+d.key,label:d.label,href:d.href,
      on:!!d.on,reason:d.on ? null : "앱에서 이 업무를 중지했습니다.",handover:false,blocks_retirement:!!d.on});
    for (const j of jobs) if (AGENT_JOBS.includes(j.action)) {
      // 옛 행의 잘못된 소유자를 만든 사람으로 추정하면 타인의 실행을 넘길 수 있다.
      const saved=j.params?.requester;
      const owner=saved == null ? j.created_by : typeof saved==="string" ? saved.trim() || j.created_by : null;
      const movable=canMove && owner===c.member && !nodePinTarget(j.action,j.params) && j.params?.session == null;
      entries.push({kind:"cron",key:"cron:"+j.id,label:j.label?.trim() || j.id,href:"#/automation",
        on:j.enabled && !stopped && !j.auto_disabled_at,reason:stopped ?? (j.auto_disabled_at ? "연속 실패로 멈췄습니다." : !j.enabled ? "예약이 꺼져 있습니다." : null),
        handover:movable,blocks_retirement:!!j.enabled});
    }
    for (const r of routes) {
      const checked=normalizeAgentRoutes([{agent:agent.key,match:r.match,routine:r.routine,external:r.external}]);
      const blocked=stopped ?? cannotStartSlack(agent,r,bridges.find(b=>b.id===r.bridge_id),!checked.errors.length);
      const reason=blocked ?? (r.enabled ? null : "호출이 꺼져 있습니다.");
      const name=r.routine || (r.match?.on==="dm" ? "개인 대화" : r.match?.on==="mention" ? "멘션" : "새 글");
      entries.push({kind:"slack",key:slackKey(r),label:`${r.bridge_id} · ${r.seq} · ${name}${r.external ? " · 외부 요청" : ""}`,
        enabled:r.enabled,editable:!!c.admin && !r.retired_at && (r.enabled || !blocked),
        external:r.external===true,match:checked.routes[0]?.match,
        duty:r.routine ?? undefined,on:!reason,reason,handover:canMove && !!c.admin && !r.retired_at,blocks_retirement:false});
    }
    const count=(n:number,kind:Connection["kind"],label:string)=>{
      if (n>0) entries.push(notice(agent,kind,kind+":active",`${label} ${n}건`));
    };
    entries.push(...await sessionConnections(q,c,before,key,stopped));
    if (before.queued) count((await q.one(`SELECT count(*)::int AS n FROM agent_event_queue WHERE agent_key=$1
      AND state IN ('queued','starting')`,[key])).n,"queue","대기 중인 호출");
  }
  const connections=stable(entries);
  // 목록과 저장에서 읽은 열의 순서, 목록 전용 수정 시각에 의존하지 않는다.
  const revisions=triggers.map(t=>[t.key,t.revision,t.spec,t.locked,t.archived,t.app_install]);
  const revision=connectionRevision(agent,connections,[jobs,revisions,routes,bridges]);
  return {connections,revision,jobs,triggers,routes};
}

export async function retirementPlan(q:Q,c:RecordCtx,agent:Row,known?:Row[]) {
  const {connections,revision}=await inspect(q,c,agent,known);
  return {agent:agent.key,revision,connections,can_handover:connections.some(row=>row.handover)};
}

/** 정한 리더는 멈춰 있어도 지정이 남는다. 정하지 않았을 때 맡는 담당은 기억 검토 설정에서 읽는다. */
async function leadsReview(q:Q,agent:Row):Promise<boolean> {
  if (!(await q.one("SELECT to_regclass('agent_memory_leadership') IS NOT NULL AS ready")).ready) return false;
  const named=await q.one("SELECT leader_id=$1 AS mine FROM agent_memory_leadership WHERE key='leader'",[agent.id]);
  return named ? named.mine : (await leaderSettings(q.tx)).leader===agent.key;
}

/** 물러나면 담당이 비는 과업과 역할을 연결 목록 뒤에 붙인다. 후임에게 넘길 연결이 아니고 일하는 동안에도 바뀌므로,
 * 확인하는 사이에 이관이 거절되지 않도록 목록의 판에는 넣지 않는다. */
export async function retirementImpact(q:Q,c:RecordCtx,agent:Row) {
  const plan=await retirementPlan(q,c,agent);
  if (!onScreen(c)) return plan;
  const left:Connection[]=[];
  if (agent.member_id) {
    const tasks=await q.all(`SELECT t.assignee,ARRAY(SELECT member_id FROM task_assignee WHERE task_id=t.id) AS assignees ${liveTask}
      AND COALESCE(t.status_category,t.status) NOT IN ('done','canceled')
      AND (strpos(t.assignee,$1)>0 OR EXISTS (SELECT 1 FROM task_assignee x WHERE x.task_id=t.id AND x.member_id=$1))`,[agent.member_id]);
    const open=tasks.filter(t=>taskParticipants(t).includes(agent.member_id)).length;
    if (open) left.push(notice(agent,"task","task:open",`담당으로 지정된 열린 과업 ${open}건`));
  }
  if (await leadsReview(q,agent)) left.push({...notice(agent,"memory_review","memory_review","기억 검토 리더"),
    ...(c.admin ? {href:"#/agents?tab=defaults"} : {})});
  return {...plan,connections:[...plan.connections,...left]};
}

/** 이미 등록된 규칙 한 건의 승인만 바꾼다. 봇·수신처·이벤트·요청자를 새로 지정할 수 없다. */
export async function setConnection(q:Q,c:RecordCtx,i:Record<string,unknown>) {
  if (c.surface!=="web" || !c.member || c.agent)
    return fail("human_only","관리자가 화면에서 슬랙 호출을 확인해 주세요.");
  if (!c.admin) return fail("forbidden","슬랙 연결은 관리자만 변경할 수 있습니다.");
  if (typeof i.agent!=="string" || typeof i.connection!=="string" || typeof i.enabled!=="boolean" ||
      typeof i.reason!=="string" || !i.reason.trim() || i.reason.length>500)
    return fail("invalid","담당과 호출을 선택하고 바꾸는 이유를 500자 안에 적어 주세요.");
  // 정지한 담당에게 남은 규칙은 끌 수만 있다. 다른 담당으로 바뀌었으면 다시 확인한다.
  await q.one("SELECT id FROM agent WHERE key=$1 FOR NO KEY UPDATE",[i.agent]);
  const agent=await managedAgent(q,c,i.agent,"read");
  const view=await inspect(q,c,agent,undefined,true);
  if (view.revision!==i.revision) return fail("stale","연결이 변경되었습니다. 호출을 다시 확인해 주세요.");
  const item=view.connections.find(r=>r.key===i.connection && r.kind==="slack");
  const route=view.routes.find(r=>slackKey(r)===i.connection);
  if (!item?.editable || !route) return fail("forbidden",item?.reason ?? "이 슬랙 호출을 변경할 수 없습니다.");
  if (i.enabled!==route.enabled) {
    // 받을 때 대조하는 호출 판도 함께 갱신한다. 이미 대기 중인 요청은 재승인하지 않는다.
    await q.all(`UPDATE org_bridge_agent_route SET enabled=$3,created_by=$4,created_at=clock_timestamp()
      WHERE bridge_id=$1 AND seq=$2 AND agent_key=$5`,[route.bridge_id,route.seq,i.enabled,c.member,i.agent]);
    await audit("agent_connection",i.agent,"update",{connection:i.connection,enabled:route.enabled},
      {connection:i.connection,enabled:i.enabled,reason:i.reason.trim()},c.member,"web",q.tx);
  }
  const {revision,connections}=await retirementPlan(q,c,agent);
  return {connection:i.connection,enabled:i.enabled,revision,connections};
}

export async function handover(q:Q,c:RecordCtx,source:unknown,target:unknown,revision:unknown,selected:unknown,reason:unknown) {
  if (c.surface!=="web" || !c.member || c.agent) return fail("human_only","사람이 화면에서 후임을 지정해 주세요.");
  if (typeof source!=="string" || typeof target!=="string" || !source || !target.trim() || source===target)
    return fail("invalid","현재 담당과 다른 후임을 지정해 주세요.");
  if (typeof reason!=="string" || !reason.trim() || reason.length>500) return fail("reason_required","바꾸는 이유를 500자 안에 적어 주세요.");
  // 양방향 이관도 같은 순서로 잠근 뒤 양쪽 담당의 실제 관리권을 확인한다.
  await q.all("SELECT id FROM agent WHERE key=ANY($1) ORDER BY key FOR NO KEY UPDATE",[[source,target]]);
  const from=await managedAgent(q,c,source,"write");
  const to=await managedAgent(q,c,target,"write");
  const view=await inspect(q,c,from,undefined,true);
  if (revision!==view.revision) return fail("stale","연결이나 업무가 변경되었습니다. 영향을 다시 확인해 주세요.");
  const choices=chooseConnections(view.connections,selected);
  const moved=choices.map(x=>x.key);
  const moving=choices.filter(x=>x.kind==="duty").map(x=>x.duty!);
  const jobs=view.jobs.filter(j=>moved.includes("cron:"+j.id));
  const routes=view.routes.filter(r=>moved.includes(slackKey(r)));
  if (view.routes.some(r=>r.enabled && moving.includes(r.routine) && !routes.includes(r)))
    return fail("invalid","이 업무를 부르는 슬랙 연결을 함께 선택하거나 먼저 중지해 주세요.");
  if (view.triggers.some(t=>!t.archived && !moving.includes(t.spec.duty) && moving.includes(t.spec.depends_on)))
    return fail("invalid","옮길 업무의 결과를 기다리는 업무도 함께 옮겨 주세요.");
  const waiting=view.triggers.filter(t=>!t.archived && moving.includes(t.spec.duty));
  if (waiting.some(t=>t.spec.depends_on && !moving.includes(t.spec.depends_on)))
    return fail("invalid","옮길 업무가 결과를 기다리는 앞선 업무도 함께 옮겨 주세요.");

  const {mayAskAgent}=await import("./session-agent.js");
  if (jobs.length && (!await mayAskAgent(target,c.member) || (!c.admin && !await mayAskAgent(source,c.member))))
    return fail("forbidden","이 예약을 실행하는 사람에게 담당을 호출할 권한이 없습니다.");
  for (const job of jobs) {
    await requireScheduleOwner(c.member,{action:job.action,params:job.params,created_by:job.created_by});
    await q.all(`UPDATE org_cron SET params=jsonb_set(params,'{agent_key}',to_jsonb($2::text)),
      version=version+1,updated_by=$3,updated_at=now() WHERE id=$1 AND action=ANY($4::text[])`,[job.id,target,c.member,AGENT_JOBS]);
  }
  const apply=async (agent:string, duty:string, input:Row)=>{
    const current=await managedAgent(q,c,agent,"write");
    const out=await dutyChange(q,c,{agent,duty,revision:dutyRevision(current),reason,apply:true,...input},false);
    if (out.status!=="applied") return fail("forbidden","양쪽 담당의 업무를 확정할 권한이 필요합니다.");
  };
  const names=new Map<string,string>(), dutyNames=new Set(routings(to).map(d=>d.key));
  for (const duty of moving) {
    names.set(duty,freeName(duty,dutyNames));
    await apply(source,duty,{remove:true});
  }
  // 과거 청구자와 개인 자격은 승계하지 않는다. 후임의 한도·실행 설정과 현재 앱 권한으로 다시 등록한다.
  for (const d of routings(from).filter(d=>moving.includes(d.key))) {
    const {title,task_md,task_id,cron,enabled,timeout_min,execution}=d;
    await apply(target,names.get(d.key)!,{patch:{title,task_md,task_id,cron,enabled,timeout_min,execution}});
  }
  const {changeTrigger,publishedSource}=await import("./self-trigger.js");
  const calls=await callNames(q,target);
  for (const t of waiting) {
    const app=await publishedSource(t.spec.app,q,true);
    if (!app || app.installed_at!==t.app_install || !appMayCall(requests(to),t.spec.app))
      return fail("forbidden","후임이 해당 앱의 요청을 받을 수 있는지 확인해 주세요.");
    const {duty,depends_on:first}=t.spec;
    const patch={...t.spec,duty:names.get(duty),...(first ? {depends_on:names.get(first)} : {})};
    const out=await changeTrigger(q,c,{agent:target,trigger:freeName(t.key,calls),patch,revision:0,reason,apply:true},false);
    if (out.status!=="applied") return fail("forbidden","후임의 호출을 확정할 권한이 필요합니다.");
    moved.push("trigger:"+t.key);
  }
  const currentTarget=await managedAgent(q,c,target,"read");
  for (const r of routes) {
    // 업무를 함께 옮기지 않으면 후임에게 같은 업무가 있어야 한다. 이름만 같은 다른 업무에는 잇지 않는다.
    const duty=r.routine ? names.get(r.routine) ?? r.routine : null, was=routings(from).find(d=>d.key===r.routine);
    if (duty && !routings(currentTarget).some(d=>d.key===duty && (!r.enabled || d.enabled) && (names.has(r.routine) || d.title===was?.title)))
      return fail("invalid","후임에게 해당 슬랙 호출의 업무를 먼저 등록하거나 함께 옮겨 주세요.");
    if (r.external && !externalMayRequest(requests(currentTarget)))
      return fail("forbidden","후임이 외부 요청을 받을 수 없습니다.");
    await q.all(`UPDATE org_bridge_agent_route SET agent_key=$3,routine=$6,created_by=$4,created_at=now()
      WHERE bridge_id=$1 AND seq=$2 AND agent_key=$5`,[r.bridge_id,r.seq,target,c.member,source,duty]);
  }
  const renamed=Object.fromEntries([...names].filter(([was,now])=>was!==now));
  await audit("agent_handover",source,"update",{agent:source},{agent:target,moved,reason,...(Object.keys(renamed).length ? {renamed} : {})},c.member,"web",q.tx);
  const after=await retirementPlan(q,c,await managedAgent(q,c,source,"read"));
  return {moved,revision:after.revision};
}
