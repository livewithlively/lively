// 앱 사건과 답이 필요한 요청을 업무별로 보관한다. 실행 자체는 기존 startWork 한 곳에서만 맡는다.
// 소비자가 시작 뒤 죽어도 같은 번호로 재접수하므로 실행 코어의 inbound 검사가 중복을 걸러 낸다.
import { dataStores } from "../db/data-stores.js";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import type { LivelyUser } from "../context.js";
import { itemsPool, withTx, type Db } from "../db/client.js";
import { needColumn } from "../db/column-ready.js";
import { logger } from "../log.js";
import { perTenantState } from "../org/tenant-context.js";
import { HttpError } from "../http-error.js";
import { getMember } from "../org/store/members.js";
import { workspaceAccessAllowed } from "../org/tenancy/gate.js";
import { appDispatchGrant } from "../apps/app-dispatch-grant.js";
import { grantableOf } from "../apps/grant.js";
import { signalGrant } from "../apps/manifest.js";
import { PRODUCT_DUTY_VERSION_SQL, type ProductRecipients as Recipients } from "../apps/product-outbox.js";
import { publishedSource } from "../v6/record/self-trigger.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import { appMayCall, effectiveRequesters, personMayRequest, type Routine } from "../v6/record/agent-spec.js";
import { teamsOfMember } from "../v6/record/agent-run.js";
import { currentWorkspaceId } from "./ports.js";
import { agentItself, personHere } from "./work.js";
import { CONTRACT_VERSION, type WorkRequest, type WorkResult } from "./contract.js";
import { MAX_CHAIN_WORK, recordBlocked, type BlockedCall } from "./blocked-calls.js";
import { orgTimezone } from "../org/timezone.js";
import { chainDecision, mappedFields, selectTargets, matchTrigger, normalizedTiming, productSource, providesSignal, signalCatalog, signalSchema, triggerTimeIssue, TriggerError,
  type Chain, type TriggerRow, type SourceApp, type Signal } from "./work-trigger.js";
import { inId } from "./plan.js";

export interface Queued {
  id: string; app_id: string; app_install: string; app_version: string; sender: string;
  agent_key: string; duty_key: string; duty_version: string; trigger_key: string; trigger_revision: number;
  signal: Signal; state: string; attempts: number; expires_at: Date; run_id: string | null; reason: string | null;
  origin: EventOrigin | null; chain_root:string | null;
}
interface EventOrigin {
  /** person = 기본 앱의 화면이나 대화에서 구성원이 직접 맡긴 검토. */
  source:"app" | "change" | "person";
  actor:"member" | "run" | "schedule" | "app_server" | "app_job";
  chain:Chain;
  parent?:string;
  job?:number;
  call?:number;
}
interface Cause {
  user?: Pick<LivelyUser,"userId"|"appId"|"appJobId"|"appCallId"|"appAddress"|"appServer"|"run">;
  runId?:string; jobId?:number; scheduled?:boolean;
}
type Publisher = Omit<EventOrigin,"chain">;
const PERSON:Publisher = {source:"person",actor:"member"};
type Candidate = TriggerRow & { app_install: string; agent_name?: string; stage: string; routines: Routine[]; requesters: unknown; sponsor_member: string; duty_stamp?:string|null; subscribed_on?:string };
type Claimed = Queued & { trigger_spec: TriggerRow["spec"] | null };
type Start = (req: WorkRequest) => Promise<WorkResult>;
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const sourceRef=(app:SourceApp,message:Signal)=>digest([app.id,app.installed_at,message.kind,message.name,message.event_id]);
const repeatKey=(app:SourceApp,message:Signal,target:TriggerRow)=>target.spec.dedupe_fields ?
  digest([app.id,app.installed_at,target.spec.name,target.agent_key,target.spec.duty,
    [...target.spec.dedupe_fields].sort().map(k=>[k,message.fields[k]])]) : null;
const unavailable = () => new HttpError(403, "이 앱에서 이 업무를 부를 수 없습니다.");
const CANDIDATES = `SELECT t.*,a.name AS agent_name,a.stage,a.routines,a.requesters,a.sponsor_member,
 ${PRODUCT_DUTY_VERSION_SQL} AS duty_stamp,
 to_char(t.updated_at AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD') AS subscribed_on FROM agent_work_trigger t
 JOIN agent a ON a.tenant_id=t.tenant_id AND a.key=t.agent_key WHERE NOT t.archived AND NOT t.locked`;

/** 검색 시작일은 가장 오래된 구독에 맞춘다. 한 사건을 보낼 때는 담당별로 자기 구독 날짜를 지킨다. */
async function withinSubscription(target:Candidate,message:Signal):Promise<boolean> {
  if (target.spec.app!=="projects" || message.kind!=="event" || message.name!=="task.overdue") return true;
  const due=message.fields.due_date;
  if (typeof due!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return false;
  // 모의 실행은 대기열의 행이 없다. 아직 등록하지 않은 판은 오늘 승인했을 때를 기준으로 한다.
  const since=target.subscribed_on ?? (await itemsPool.query(`SELECT to_char(COALESCE(
    (SELECT updated_at FROM agent_work_trigger WHERE agent_key=$1 AND key=$2 AND revision=$3),now())
    AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD') AS since`,[target.agent_key,target.key,target.revision])).rows[0]?.since;
  return !!since && due>=since;
}

async function sourceFor(appId: string, memberId: string, tool = "app_signal", signal?: Signal, publisher?:Publisher|null): Promise<SourceApp> {
  const [app, grant, member] = await Promise.all([publishedSource(appId),
    appDispatchGrant(appId,memberId,{job:publisher?.job,call:publisher?.call}), getMember(memberId)]);
  const assignedEvent = signal?.kind==="event" && member?.kind==="agent" && grant?.assignment;
  if (!app || !grant || !member || (member.kind !== "human" && !assignedEvent) || member.state !== "active" ||
    !grant.tools.includes(tool) || !grantableOf(app.manifest)?.tools.includes(tool) ||
    (signal && !grant.tools.includes(signalGrant(signal.kind,signal.name))) ||
    !await workspaceAccessAllowed(memberId) || !await agentRecordEnabled()) throw unavailable();
  return app;
}

function permitted(target: Candidate, app: SourceApp, signal: Signal, sender: string, teams: string[]) {
  if (target.app_install !== app.installed_at || !["learning","probation","working"].includes(target.stage)) return false;
  const allowed = effectiveRequesters(target.requesters);
  if (!appMayCall(allowed,app.id)) return false;
  // 사용자가 요청한 결과를 돌려줄 때는 그 사용자도 에이전트에게 부탁할 수 있어야 한다.
  return signal.kind !== "request" || personMayRequest(allowed,sender,teams,target.sponsor_member);
}
const dutyOf = (c: Candidate) => (c.routines ?? []).find(d => d.key === c.spec.duty && d.enabled !== false);

export async function canWorkOnTask(agentKey:string, taskId:number):Promise<boolean> {
  if (!Number.isSafeInteger(taskId) || taskId <= 0) return false;
  const { canReceiveProductEvent } = await import("../apps/product-events.js");
  return canReceiveProductEvent("projects",{task_id:taskId},agentKey);
}

/** 과업 번호는 승인된 실행의 업무 사본과 프로젝트 앱 사건에서만 읽는다. 입력 본문이나 현재의 업무 설정은 쓰지 않는다. */
export async function sourceTaskForRun(runId: string):Promise<number|null> {
  const id=inId("r",runId);
  if (id == null) return null;
  const row=(await itemsPool.query(`SELECT r.work->'taskId' AS duty_task,
    CASE WHEN q.app_id='projects' AND (to_jsonb(q)->'origin'->>'source'='change' OR q.signal->>'kind'='request')
      THEN q.signal->'fields'->'task_id' END AS event_task
    FROM org_agent_run r LEFT JOIN agent_event_queue q ON q.id=r.source_event AND q.id=r.requester->>'signalId'
      AND q.run_id=$2 AND q.agent_key=r.work->>'agentKey' AND q.duty_key=r.work->>'routine'
    WHERE r.id=$1`,[id,runId])).rows[0];
  if (!row || (row.event_task != null && row.duty_task != null && row.duty_task !== row.event_task)) return null;
  const task=row.event_task ?? row.duty_task;
  return Number.isSafeInteger(task) && task > 0 ? task : null;
}

/** 구성원이 과업이나 지식의 화면에서 직접 맡긴 요청인가. */
export async function askedByPerson(id?:string|null):Promise<boolean> {
  return !!id && !!(await itemsPool.query("SELECT 1 FROM agent_event_queue q WHERE id=$1 AND to_jsonb(q)->'origin'->>'source'='person'",[id])).rowCount;
}

async function mayReceive(appId:string, message:Signal, candidate:Candidate) {
  const duty = dutyOf(candidate);
  if (!duty) return false;
  if (productSource(appId)) {
    const { canReceiveProductEvent } = await import("../apps/product-events.js");
    if (!(await canReceiveProductEvent(appId,message.fields,candidate.agent_key))) return false;
    if (appId === "projects" && duty.task_id && duty.task_id !== message.fields.task_id) return false;
  }
  return !duty.task_id || canWorkOnTask(candidate.agent_key,duty.task_id);
}

async function currentSource(appId:string,sender:string,message:Signal,publisher:Publisher|null) {
  if (publisher?.source === "person") return sourceForPerson(appId,sender,message);
  if (publisher?.source !== "change") {
    const app = await sourceFor(appId,sender,"app_signal",message,publisher);
    if (productSource(appId) && message.kind === "request") {
      const { canRequestProductReview } = await import("../apps/product-events.js");
      if (!await canRequestProductReview(appId,message.fields,sender)) throw unavailable();
    }
    return app;
  }
  // 실제로 변경한 제품 앱의 서버만 이 경로를 쓴다. 사용자 동의를 대신 만들거나 요청 결과를 꺼낼 수 없다.
  if (message.kind !== "event" || !await agentRecordEnabled()) throw unavailable();
  const app=await publishedSource(appId);
  if (!app || !providesSignal(app,message)) throw unavailable();
  return app;
}

/** 구성원이 직접 맡긴 검토는 앱 동의가 아니라 그 사람이 지금 볼 수 있는 과업·지식인지로 판정한다. */
async function sourceForPerson(appId:string,sender:string,message:Signal):Promise<SourceApp> {
  const app = message.kind === "request" && productSource(appId) && await agentRecordEnabled() ? await publishedSource(appId) : null;
  const { canRequestProductReview } = await import("../apps/product-events.js");
  if (!app || !providesSignal(app,message) || !await workspaceAccessAllowed(sender) ||
    !await canRequestProductReview(appId,message.fields,sender)) throw unavailable();
  return app;
}

/** 부모 실행과 그 사건을 서버 원장에서 다시 연결한다. 접수 번호나 연쇄 깊이는 앱 입력에 없다. */
async function ancestry(publisher:Publisher,ref:string) {
  if (!publisher.parent) return { root:ref, chain:null };
  const id = inId("r",publisher.parent);
  if (!id) throw unavailable();
  const parent = (await itemsPool.query(`SELECT r.work,r.requester->>'signalId' AS signal_id,q.id,q.source_ref,to_jsonb(q)->'origin' AS origin,to_jsonb(q)->>'chain_root' AS chain_root
    FROM org_agent_run r LEFT JOIN agent_event_queue q
      ON q.id=r.source_event AND q.id=r.requester->>'signalId' AND q.run_id=$2
    WHERE r.id=$1`,[id,publisher.parent])).rows[0];
  if (!parent || (parent.signal_id && !parent.id)) throw unavailable();
  const prior = parent.work?.agentKey && parent.work?.routine
    ? {path:[[parent.work.agentKey,parent.work.routine]],limit:8} : null;
  return { root:String(parent.chain_root ?? parent.source_ref ?? digest(["run",publisher.parent])),
    chain:(parent.origin?.chain ?? prior) as Chain | null };
}

export async function enqueueSignal(appId: string, sender: string, message: Signal, appJob?:number, appCall?:number) {
  // 내장 앱의 변경 사건은 실제 쓰기가 끝난 뒤에만 만들어진다.
  if (productSource(appId) && message.kind === "event") throw unavailable();
  const delegated=appJob!=null || appCall!=null;
  if (delegated && message.kind!=="event") throw unavailable();
  const parent=delegated ? await (await import("../apps/app-run-origin.js")).appRunOrigin({
    userId:sender,appId,appJobId:appJob,appCallId:appCall,
  }) : undefined;
  return queueSignal(appId,sender,message,{source:"app",actor:appJob ? "app_job" : appCall ? "app_server" : "member",job:appJob,call:appCall,parent});
}

/** 앱에서 자료를 저장하는 거래를 마친 뒤 호출한다. 공개 도구는 이 함수를 노출하지 않는다. */
export async function publishAppEvent(appId:string,message:Signal,cause:Cause,recipients?:Recipients) {
  const event=signalSchema.parse(message);
  const {user}=cause;
  const parent=cause.runId ?? (user ? await (await import("../apps/app-run-origin.js")).appRunOrigin(user) : undefined);
  const job=cause.jobId ?? user?.appJobId;
  if (event.kind !== "event" || user?.appAddress === "draft" ||
      !(user?.userId || cause.scheduled || parent || job)) throw unavailable();
  const sender=user?.userId || (parent ? "run:"+parent : job ? "job:"+job : "schedule:"+appId);
  const publisher:Publisher={source:"change",actor:parent ? "run" : job ? "app_job" : cause.scheduled ? "schedule"
    : user?.appServer ? "app_server" : "member",parent,job};
  const receipt = await queueSignal(appId,sender,event,publisher,recipients);
  if (receipt.ids.length && (!cause.scheduled || user || parent || job)) await wakeSignalPump().catch(wakeFailed);
  return receipt;
}

export async function wakeSignalPump() {
  const { later,agentRuntime }=await import("./live.js");
  await scheduleNext(async req => (await agentRuntime()).startWork(req),later);
}

async function timingIssue(rule:TriggerRow["spec"],includeDelay:boolean) {
  if (!rule.active_window && !rule.exceptions?.length) return null;
  const timezone=rule.exceptions?.length ? await orgTimezone() : "UTC";
  const time=Date.now(), delay=includeDelay ? rule.delay_seconds+(rule.debounce_seconds ?? 0) : 0;
  return triggerTimeIssue(rule,time,timezone) || (delay ? triggerTimeIssue(rule,time+delay*1000,timezone) : null);
}

async function eligibleTargets(rows:Candidate[],app:SourceApp,message:Signal,sender:string,teams:string[]) {
  const ready:Candidate[]=[];
  for (const r of rows) {
    if (!r.locked && !r.archived && permitted(r,app,message,sender,teams) && matchTrigger(r.spec,message) &&
        !await timingIssue(r.spec,true) && await withinSubscription(r,message) && await mayReceive(app.id,message,r)) ready.push(r);
  }
  return ready;
}

/** 실접수와 같은 출처·업무·필드·권한·한도를 평가한다. 독립 담당의 자체 사건 시험은 수신 조건만 본다. */
export async function simulateSignal(target:Candidate,sender:string,message:Signal,mode:"sender"|"receipt"="sender") {
  const s=target.spec;
  const fieldsMatch=matchTrigger(s,message);
  const blockedTime=fieldsMatch ? await timingIssue(s,true) : null;
  const matched=fieldsMatch && !blockedTime && await withinSubscription(target,message);
  let duplicate=false;
  const reasons:string[]=[];
  if (!fieldsMatch) reasons.push(!s.enabled ? "호출이 꺼져 있습니다." : "사건에 필요한 필드가 없거나 값이 조건과 다릅니다.");
  else if (blockedTime) reasons.push(blockedTime);
  else if (!matched) reasons.push("과업 기한이 없거나 구독을 시작한 날보다 앞섭니다.");
  let app:SourceApp|null=null;
  let allowed=false;
  let sourceIssue:string|null=null;
  let sender_check:"verified"|"denied"|"product_event"|"receipt_only"="denied";
  let teams:string[]=[];
  try {
    const product=message.kind==="event" && productSource(s.app);
    const receipt=message.kind==="event" && mode==="receipt";
    app=await currentSource(s.app,sender,message,product || receipt ? {source:"change",actor:"schedule"}
      : productSource(s.app) ? PERSON : null);
    sender_check=product ? "product_event" : receipt ? "receipt_only" : "verified";
    if (message.kind==="request") teams=await teamsOfMember(sender);
    allowed=!target.locked && !target.archived && providesSignal(app,message) &&
      permitted(target,app,message,sender,teams) &&
      await mayReceive(app.id,message,target);
  } catch (error) {
    if (!(error instanceof HttpError) || error.status!==403) throw error;
    // 모의 호출은 관리 권한을 확인한 담당의 규칙만 받는다. 실제 발신 거절 응답은 앱의 정보를 더 드러내지 않는다.
    const source=await publishedSource(s.app);
    sourceIssue=source && source.installed_at===target.app_install ? signalCatalog(source).issue(message) : "앱 설치 상태가 달라졌습니다.";
  }
  if (!allowed) reasons.push(sourceIssue ?? (sender_check==="denied" ? "앱의 호출을 발행할 권한이나 현재 앱의 선언을 확인해 주세요." :
    "이 요청의 발신자 또는 업무 담당에게 필요한 권한이 없습니다."));
  const remaining=await dailyRemaining(target);
  if (!remaining) reasons.push("하루 실행 한도에 도달했습니다.");
  if (app && allowed && matched) {
    // 사건은 같은 담당의 규칙끼리, 업무를 하나만 맡겨야 하는 앱의 요청은 모든 담당의 규칙과 비교한다.
    // 구성원이 담당과 업무를 골라 맡기는 검토는 그 업무의 규칙만 본다.
    const among=message.kind==="event" ? "agent" : productSource(app.id) ? "duty" : "all";
    const others=(await itemsPool.query<Candidate>(CANDIDATES + `
      AND (t.agent_key<>$1 OR t.key<>$2) AND ($6='all' OR t.agent_key=$1) AND ($6<>'duty' OR t.spec->>'duty'=$7)
      AND t.spec->>'app'=$3 AND t.spec->>'kind'=$4 AND t.spec->>'name'=$5 AND t.spec->>'enabled'='true'`,
      [target.agent_key,target.key,app.id,message.kind,message.name,among,s.duty])).rows;
    const rows=[...others,target].sort((a,b)=>a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    try {
      const selected=selectTargets(currentWorkspaceId(),app,message,await eligibleTargets(rows,app,message,sender,teams));
      if (!selected.some(r=>r.target===target)) {
        reasons.push("같은 업무의 다른 호출 규칙이 우선되거나 선행 업무가 서로를 기다립니다.");
      }
    } catch (error) {
      if (!(error instanceof TriggerError)) throw error;
      reasons.push(error.message);
    }
    const ref=sourceRef(app,message);
    if ((await itemsPool.query("SELECT 1 FROM agent_event_queue WHERE app_id=$1 AND source_ref=$2 LIMIT 1",[app.id,ref])).rowCount) {
      duplicate=true;
      reasons.push("이미 받은 사건 번호입니다.");
    }
    const key=repeatKey(app,message,target);
    if (key && await repeated(key,s.dedupe_seconds!)) {
      duplicate=true;
      reasons.push("설정한 시간 안에 같은 내용을 받았습니다.");
    }
    if (s.depends_on) {
      const done=await prerequisiteState(ref,target.agent_key,s.depends_on);
      if (done!=="done") reasons.push("같은 원인으로 시작한 선행 업무가 먼저 끝나야 합니다.");
    }
  }
  return {matched,allowed,sender_check,duplicate,would_execute:reasons.length===0,reasons,daily_remaining:remaining,
    ...(matched && allowed ? {fields:mappedFields(s,message)} : {}),...normalizedTiming(s)};
}

async function repeated(key:string,seconds:number,db:Db=itemsPool) {
  const result=await db.query(`SELECT 1 FROM agent_event_queue WHERE dedupe_key=$1
    AND created_at > now()-make_interval(secs=>$2) LIMIT 1`,[key,seconds]);
  return !!result.rowCount;
}

async function dailyRemaining(target:TriggerRow,db:Db=itemsPool) {
  const count=await db.query(`SELECT count(*)::int AS n FROM agent_event_queue
    WHERE agent_key=$1 AND trigger_key=$2 AND created_at>now()-interval '1 day'`,[target.agent_key,target.key]);
  return Math.max(0,target.spec.daily_limit-count.rows[0].n);
}

async function prerequisiteState(root:string|null,agent:string,duty:string):Promise<string|null> {
  if (!root) return null;
  const row=await itemsPool.query(`SELECT COALESCE(r.state,q.state) AS state FROM agent_event_queue q
    LEFT JOIN org_agent_run r ON q.run_id='r'||r.id::text AND r.source_event=q.id
    WHERE q.chain_root=$1 AND q.agent_key=$2 AND q.duty_key=$3 ORDER BY q.created_at DESC,q.id LIMIT 1`,[root,agent,duty]);
  return row.rows[0]?.state ?? null;
}

/** 같은 발행자의 내용까지 같은 단독 사건만 묶는다. 실행 중이거나 재시도 중인 건과 연쇄의 선행 사건은 건드리지 않는다.
 * 접수와 묶기는 같은 규칙 잠금 아래에서 한다. 첫 사건의 대기 기한을 다음 사건으로 연장하지 않는다. */
async function debounceDeadline(db:Db,app:SourceApp,sender:string,target:TriggerRow,
  message:Signal,publisher:Publisher,dutyVersion:string) {
  const changed=await dataStores.agents(db).query(`UPDATE agent_event_queue q
    SET state='canceled',reason='debounced',updated_at=now()
    WHERE agent_key=$1 AND trigger_key=$2 AND trigger_revision=$3 AND sender=$4
      AND app_id=$5 AND app_install=$6 AND app_version=$7 AND duty_version=$8
      AND (origin-'chain')=$9::jsonb AND (signal-'event_id')=($10::jsonb-'event_id')
      AND state='queued' AND attempts=0 AND available_at>now() AND expires_at>now()+make_interval(secs=>$11)
      AND source_ref=chain_root AND NOT EXISTS(SELECT 1 FROM agent_event_queue other
        WHERE other.chain_root=q.chain_root AND other.id<>q.id)
    RETURNING extract(epoch FROM expires_at-now())::double precision AS remaining`,
    [target.agent_key,target.key,target.revision,sender,app.id,app.installed_at,app.version,dutyVersion,
      JSON.stringify(publisher),JSON.stringify(message),target.spec.delay_seconds+1]);
  return Math.min(...changed.rows.map(row=>Number(row.remaining)),Infinity);
}

async function currentPublication(db: Db, appId: string, message: Signal, queuedId?: string) {
  if (!productSource(appId) || message.kind !== "event") return true;
  const { matchesPublishedVersion } = await import("../apps/product-events.js");
  return matchesPublishedVersion(db, appId, message, queuedId);
}

async function queueSignal(appId:string,sender:string,message:Signal,publisher:Publisher,recipients?:Recipients,only?:{agent:string; duty:string}) {
  await needColumn("agent_event_queue","priority");   // 뒤에 더한 칸 가운데 마지막 것이다. 앱은 같은 번호로 다시 보낸다
  const app = await currentSource(appId,sender,message,publisher);
  const teams = message.kind === "request" ? await teamsOfMember(sender) : [];
  if (!providesSignal(app,message)) throw unavailable();
  const ref = sourceRef(app,message);
  const {root,chain:previous} = await ancestry(publisher,ref);
  const sql=CANDIDATES + `
      AND t.spec->>'app'=$1 AND t.spec->>'kind'=$2 AND t.spec->>'name'=$3 AND t.spec->>'enabled'='true'
      ORDER BY t.agent_key, t.key`;
  const args=[app.id,message.kind,message.name];
  // 구성원·시간대·자료 접근 조회가 별도 연결을 사용한다. 연결을 점유한 채 풀을 다시 기다리지 않는다.
  const snapshot=(await itemsPool.query<Candidate>(sql,args)).rows;
  const subscribed = recipients && new Set(recipients.map(row=>JSON.stringify(row)));
  const candidates = !subscribed ? snapshot : snapshot.filter(t =>
    (t.duty_stamp && subscribed.has(JSON.stringify([t.agent_key,t.key,t.revision,t.app_install,t.duty_stamp]))));
  const eligible = await eligibleTargets(candidates,app,message,sender,teams);
  const allowed = only ? eligible.filter(t => t.agent_key===only.agent && t.spec.duty===only.duty) : eligible;
  const blocked:BlockedCall[]=[];
  return withTx(async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["app-signal:" + ref]);
    const prior = (await db.query<Queued>("SELECT id,sender,signal,origin FROM agent_event_queue WHERE app_id=$1 AND source_ref=$2 ORDER BY id",[app.id,ref])).rows;
    if (prior.length) {
      if (prior.some(r => (r.origin?.source ?? "app") !== publisher.source || r.sender !== sender ||
        !isDeepStrictEqual(r.signal,message))) throw new HttpError(409,"이미 사용한 사건 번호입니다.");
      return { ids: prior.map(x => x.id), replayed:true, delay: null };
    }
    // 접수와 원문 확인은 같은 연결에서 한다. 이미 접수한 사건의 번호는 원문이 바뀌어도 남긴다.
    if (!await currentPublication(db, app.id, message)) return { ids: [], replayed: false, delay: null };
    // 접수할 때에는 담당·업무·구독이 위 판정과 같은지 잠근 채 대조한다. 실제 실행 전에는 자료 권한도 다시 검사한다.
    const locked=(await db.query<Candidate>(sql+" FOR SHARE OF a, t",args)).rows;
    if (!isDeepStrictEqual(locked,snapshot)) throw new HttpError(503,"업무나 호출 규칙이 바뀌어 다시 확인해야 합니다.");
    const targets=selectTargets(currentWorkspaceId(),app,message,allowed);
    // 여러 자식이 동시에 같은 업무로 돌아와도 같은 원인에서는 한 건만 받는다.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["app-chain:"+root]);
    // 시작하지 못하고 취소된 호출은 맡은 것으로 세지 않는다. 같은 지식의 앞 판은 시작할 때 취소되므로 지금 판이 잇는다.
    const visited=(await db.query<{agent_key:string; duty_key:string; missed:boolean|null}>(`SELECT agent_key,duty_key,
        run_id IS NULL AND (state='canceled' OR (state='queued' AND app_id=$3 AND signal->>'name'='knowledge.saved'
          AND signal->'fields'->>'knowledge_id'=$4)) AS missed
      FROM agent_event_queue WHERE chain_root=$1 LIMIT $2`,
      [root,MAX_CHAIN_WORK,app.id,message.name==="knowledge.saved" ? message.fields.knowledge_id : null])).rows;
    const ids:string[]=[];
    let delay: number | null = null;
    for (const { id, target } of targets) {
      const s = target.spec;
      const chain=chainDecision(previous,target.agent_key,s);
      // 단계나 건수를 늘려도 시작되지 않는 순환을 먼저 가린다.
      const again=visited.some(r => !r.missed && r.agent_key===target.agent_key && r.duty_key===s.duty) ||
        !!previous?.path.some(([agent,duty]) => agent===target.agent_key && duty===s.duty);
      if (!chain || again || visited.length+ids.length >= MAX_CHAIN_WORK) {
        blocked.push({rule:target,reason:again ? "cycle" : chain ? "chain" : "depth"});
        continue;
      }
      // 변환 뒤 허용량을 넘는 입력은 실행 예약 전에 거절한다.
      mappedFields(s,message);
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["trigger:" + target.agent_key + ":" + target.key]);
      const dedupe=repeatKey(app,message,target);
      if (dedupe) {
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["app-repeat:"+dedupe]);
        if (await repeated(dedupe,s.dedupe_seconds!,db)) continue;
      }
      if (!await dailyRemaining(target,db)) {
        blocked.push({rule:target,reason:"daily"});
        if (publisher.source === "change") continue;
        throw new HttpError(429,"호출 규칙의 하루 실행 한도에 도달했습니다.");
      }
      const duty = dutyOf(target as Candidate);
      const { delaySeconds, queueTimeoutSec, debounceSeconds=0 } = normalizedTiming(s);
      const dutyVersion=digest(duty);
      const deadline=debounceSeconds && !previous && targets.length===1
        ? await debounceDeadline(db,app,sender,target,message,publisher,dutyVersion) : Infinity;
      const wait=Math.min(delaySeconds+debounceSeconds,deadline-1);
      const expires=Math.min(delaySeconds+queueTimeoutSec,deadline);
      await dataStores.agents(db).query(`INSERT INTO agent_event_queue (id,app_id,app_install,app_version,sender,agent_key,trigger_key,
          trigger_revision,duty_key,duty_version,source_ref,signal,available_at,expires_at,origin,chain_root,dedupe_key,priority)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb, now()+make_interval(secs=>$13),
          now()+make_interval(secs=>$13)+make_interval(secs=>$14),$15::jsonb,$16,$17,$18)`,
        [id,app.id,app.installed_at,app.version,sender,target.agent_key,target.key,target.revision,s.duty,dutyVersion,ref,JSON.stringify(message),
          wait,expires-wait,JSON.stringify({...publisher,chain}),root,dedupe,s.priority ?? 0]);
      ids.push(id);
      delay = Math.min(wait, delay ?? Infinity);
    }
    return { ids: ids.sort(), replayed:false, delay };
  }).finally(() => recordBlocked(blocked,ref));
}

async function currentRule(row: Queued): Promise<Candidate | null> {
  const app = await currentSource(row.app_id,row.sender,row.signal,row.origin);
  if (app.version !== row.app_version || app.installed_at !== row.app_install || !providesSignal(app,row.signal)) return null;
  const target = (await itemsPool.query<Candidate>(CANDIDATES + " AND t.agent_key=$1 AND t.key=$2 AND t.revision=$3",
    [row.agent_key,row.trigger_key,row.trigger_revision])).rows[0];
  if (!target || !matchTrigger(target.spec,row.signal) || target.spec.app !== app.id || target.spec.duty !== row.duty_key ||
      !permitted(target,app,row.signal,row.sender,row.signal.kind === "request" ? await teamsOfMember(row.sender) : [])) return null;
  if (row.state!=="accepted" && await timingIssue(target.spec,false)) return null;
  const duty = dutyOf(target);
  return duty && digest(duty) === row.duty_version && await withinSubscription(target,row.signal) &&
    await mayReceive(app.id,row.signal,target) && await currentPublication(itemsPool, app.id, row.signal, row.id) ? target : null;
}

// 재개·새 구간에도 권한·활성·담당이 유효해야 한다.
export async function validSignal(id: string, agentKey: string): Promise<boolean> {
  const row = (await itemsPool.query<Queued>("SELECT * FROM agent_event_queue WHERE id=$1 AND agent_key=$2 AND state IN ('starting','accepted')",[id,agentKey])).rows[0];
  if (!row) return false;
  try { return !!await currentRule(row); } catch { return false; }
}

export async function signalRule(id: string, agent: string, duty: string | null) {
  const target = (await itemsPool.query<Candidate>(`SELECT t.* FROM agent_event_queue q JOIN agent_work_trigger t
    ON q.agent_key=t.agent_key AND q.trigger_key=t.key AND q.trigger_revision=t.revision
    WHERE q.id=$1 AND q.agent_key=$2 AND q.duty_key=$3 AND q.state IN ('starting','accepted')
      AND NOT t.locked AND NOT t.archived AND t.spec->>'enabled'='true'`,[id,agent,duty])).rows[0];
  if (!target) throw unavailable();
  return target.spec;
}

export function requestOf(
  row: Pick<Queued, "id" | "agent_key" | "duty_key" | "app_id" | "sender" | "signal"> & { origin?: Pick<EventOrigin, "source"> | null },
  rule: TriggerRow["spec"],
): WorkRequest {
  const ask = row.signal.kind === "request";
  return {
    v: CONTRACT_VERSION, workspaceId: currentWorkspaceId(), eventId: row.id, agentKey: row.agent_key, routine: row.duty_key,
    requester: { actor: ask ? personHere(row.sender) : agentItself(row.agent_key), trigger: ask ? "app_call" : "event",
      createdBy: null, appId: ask ? row.app_id : null, signalId: row.id },
    text: JSON.stringify({ source:row.app_id, name:row.signal.name, fields:mappedFields(rule,row.signal) }), reply:null,
    // 앱은 구성원이 아닌 앱 서버도 결과를 볼 수 있다. 개인에게만 허용된 자료는 돌려주지 않는다.
    handed: ask ? { audience: { scope:"group", placeKey:"app:" + row.app_id + ":" + row.id, memberId:null, hasExternal:false },
      how:row.origin?.source === "person" ? "검토를 요청한 구성원에게 결과가 전달됩니다. 다른 구성원에게도 공개할 수 있는 자료만 답하세요."
        : "요청한 앱에 결과가 전달됩니다. 앱에 공개할 수 있는 자료만 답하세요." } : null,
  };
}

async function deliver(row: Claimed, start: Start, later?: Later) {
  const finish = async (state: string, reason: string | null, runId?: string | null, wait = 0) => {
    const result = await dataStores.agents(itemsPool).query<{ ms:number }>(`UPDATE agent_event_queue SET state=$3,reason=$4,run_id=$5,lease_until=NULL,
      available_at=CASE WHEN $3='queued' THEN LEAST(now()+make_interval(secs=>$6),expires_at) ELSE now() END,
      attempts=CASE WHEN $3='queued' AND $4='prerequisite' THEN attempts-1 ELSE attempts END,
      updated_at=now() WHERE id=$1 AND attempts=$2 AND state='starting'
      RETURNING ${REMAINING_MS} AS ms`,
      [row.id,row.attempts,state,reason,runId ?? null,wait]);
    // 바로 뒤 업무의 시작 확인이 길어져도 방금 쓴 재시도 시각은 놓치지 않는다.
    if (later && state==="queued" && result.rows[0]) {
      await scheduleSignals(start,later,result.rows[0].ms).catch(wakeFailed);
    }
    if (result.rows[0] && row.origin?.source==="person" && (state==="canceled" || state==="failed")) {
      await (await import("./review-request.js")).notifyReviewStopped(row.id).catch(e => logger.warn({ err:(e as Error).message },"시작하지 못한 검토를 알리지 못했습니다."));
    }
  };
  const expires = +new Date(row.expires_at);
  if (expires <= Date.now()) return finish("canceled","expired");
  // 권한을 다시 확인하는 중 장애가 나도 접수한 판의 재시도 횟수를 지킨다.
  let rule = row.trigger_spec;
  const retry = (reason: string) => {
    if (!rule) return finish("canceled","changed");
    if (expires <= Date.now()) return finish("canceled","expired");
    const { retries, backoff } = normalizedTiming(rule);
    if (row.attempts > retries) return finish("failed",reason);
    return finish("queued",reason,null,Math.min(300,backoff * 2 ** (row.attempts - 1)));
  };
  try {
    if(rule && await timingIssue(rule,false)) return finish("canceled","window");
    const current = await currentRule(row);
    if (!current) return finish("canceled","changed");
    if (expires <= Date.now()) return finish("canceled","expired");
    rule = current.spec;
    if (rule.depends_on) {
      const state=await prerequisiteState(row.chain_root,row.agent_key,rule.depends_on);
      if (!state || ["canceled","cancelled","failed"].includes(state)) return finish("canceled","prerequisite");
      if (state!=="done") return finish("queued","prerequisite",null,Math.max(5,normalizedTiming(rule).backoff));
    }
    const result = await start(requestOf(row,rule));
    if (result.status === "accepted" || result.status === "duplicate") return finish("accepted",null,result.runId);
    if (expires <= Date.now()) return finish("canceled","expired");
    if (result.status === "busy") return retry("busy");
    if (result.status === "refused") {
      if (["policy_unavailable","account_unavailable","limit"].includes(result.code)) return retry(result.code);
      return finish("failed",result.code);
    }
    return finish("failed","not_accepted");
  } catch (e) {
    if (expires <= Date.now()) return finish("canceled","expired");
    if (e instanceof HttpError || e instanceof TriggerError) return finish("canceled","access");
    return retry("unavailable");
  }
}

type Later = (fn: () => Promise<unknown>, ms: number, signal?: AbortSignal) => void | Promise<void>;
const REMAINING_MS = "ceil(extract(epoch FROM (available_at-clock_timestamp()))*1000)::double precision";
const wakeFailed = () => logger.warn("앱 호출의 다음 시각을 예약하지 못했습니다. 정기 점검에서 다시 확인합니다.");
const deliveryTimer = perTenantState((): { next?: { at: number; controller: AbortController } } => ({}));

// 웍스마다 가장 가까운 시각 하나만 남긴다. 실제 접수와 중복 방지는 계속 DB가 맡는다.
async function scheduleSignals(start: Start, later: Later, ms: number) {
  const workspace = currentWorkspaceId(), at = Date.now()+ms;
  const timer = deliveryTimer(), prior = timer.next;
  if (prior && prior.at <= at) return;
  prior?.controller.abort();
  const wake = { at, controller:new AbortController() };
  timer.next = wake;
  try {
    await later(async () => {
      if (timer.next !== wake) return;
      delete timer.next;
      if (currentWorkspaceId() !== workspace) return;
      await deliverSignals(start,undefined,later);
    },ms,wake.controller.signal);
  } catch (e) {
    if (timer.next === wake) delete timer.next;
    throw e;
  }
}

// 첫 업무를 시작하는 동안에도 다음 지연 업무의 시간이 갈 수 있다.
// 한 묶음이 끝나면 갓 생긴 재시도와 묶음 한도 밖에 남은 업무도 다시 본다.
export async function scheduleNext(start: Start, later: Later, futureOnly = false) {
  const next = (await itemsPool.query<{ ms:number }>(`SELECT ${REMAINING_MS} AS ms
    FROM agent_event_queue WHERE state='queued' ${futureOnly ? "AND available_at>now()" : ""}
    ORDER BY available_at LIMIT 1`)).rows[0];
  if (next) await scheduleSignals(start,later,Math.max(20,next.ms));
}

export async function deliverSignals(start: Start, max = 12, later?: Later) {
  let handled=0;
  while (handled < max) {
    const row = (await dataStores.agents(itemsPool).query<Claimed>(`WITH ready AS (
      SELECT q.id,t.spec FROM agent_event_queue q LEFT JOIN agent_work_trigger t
        ON t.tenant_id=q.tenant_id AND t.agent_key=q.agent_key AND t.key=q.trigger_key AND t.revision=q.trigger_revision
      WHERE (q.state='queued' AND q.available_at<=now()) OR (q.state='starting' AND q.lease_until<=now())
      ORDER BY q.priority DESC,q.available_at,q.id FOR UPDATE OF q SKIP LOCKED LIMIT 1)
      UPDATE agent_event_queue q SET state='starting',attempts=q.attempts+1,lease_until=now()+interval '2 minutes',updated_at=now()
      FROM ready WHERE q.id=ready.id RETURNING q.*,ready.spec AS trigger_spec`)).rows[0];
    if (!row) break;
    if (later && !handled) await scheduleNext(start,later,true).catch(wakeFailed);
    await deliver(row,start,later);
    handled++;
  }
  if (later) await scheduleNext(start,later,false);
  return handled;
}

export async function signalReceipt(appId: string, member: string, id: string, cancel = false) {
  const source = await sourceFor(appId,member,cancel ? "app_signal_cancel" : "app_signal_get");
  const row = (await itemsPool.query<Queued>("SELECT * FROM agent_event_queue WHERE id=$1 AND sender=$2 AND app_id=$3 AND app_install=$4",
    [id,member,appId,source.installed_at])).rows[0];
  if (!row) throw new HttpError(404,"호출을 찾지 못했습니다.");
  if ((row.origin?.source ?? "app") !== "app") throw unavailable();
  if (productSource(appId) && row.signal.kind === "request" && !(await currentRule(row))) throw unavailable();
  if (cancel) return cancelQueued(row);
  const basic = { id, state: row.state, reason: row.reason };
  const n = inId("r",row.run_id);
  if (n === null || row.signal.kind !== "request") return basic;
  if (!await currentRule(row)) throw unavailable();
  const result = (await itemsPool.query(`SELECT state, result_text, visible_to, audience, requester FROM org_agent_run
    WHERE id=$1 AND source_event=$2 AND requester->>'appId'=$3`,[n,id,appId])).rows[0];
  if (!result || result.requester.actor?.memberId !== member || result.requester.signalId !== id) throw unavailable();
  // 보류 중인 본문·오류 원문은 반환하지 않는다. 답할 자리가 바뀐 경우에도 공개하지 않는다.
  const allowed = result.state === "done" && result.audience.placeKey === "app:" + appId + ":" + row.id
    && isDeepStrictEqual(result.visible_to,result.audience);
  return { ...basic, state:result.state, result: allowed ? result.result_text : null };
}

export async function cancelQueued({id,state,run_id}:Pick<Queued,"id"|"state"|"run_id">):Promise<{id:string; state:string; cancellation?:string}> {
  const changed = await dataStores.agents(itemsPool).query("UPDATE agent_event_queue SET state='canceled',reason='sender',updated_at=now() WHERE id=$1 AND state='queued'",[id]);
  if (changed.rowCount || state === "canceled") return { id,state:"canceled" };
  if (!run_id) throw new HttpError(409,"호출을 처리하고 있습니다. 상태를 다시 확인해 주세요.");
  const result = await (await (await import("./live.js")).agentRuntime()).stopWork(run_id);
  return { id, state, cancellation:result.status };
}

// ── 구성원이 직접 맡기는 요청 ──
export interface Taker { agent:string; name:string; duty:string; title:string }

/** 이 사람이 지금 맡길 수 있는 담당과 업무. 한 업무에 규칙이 여럿이어도 한 번만 적는다. */
export async function takersFor(appId:string,sender:string,message:Signal):Promise<Taker[]> {
  const app=await sourceForPerson(appId,sender,message);
  const rows=(await itemsPool.query<Candidate>(CANDIDATES + ` AND t.spec->>'app'=$1 AND t.spec->>'kind'=$2
    AND t.spec->>'name'=$3 AND t.spec->>'enabled'='true' ORDER BY t.agent_key,t.key`,[app.id,message.kind,message.name])).rows;
  const found=new Map<string,Taker>();
  for (const row of await eligibleTargets(rows,app,message,sender,await teamsOfMember(sender))) {
    found.set(JSON.stringify([row.agent_key,row.spec.duty]),
      {agent:row.agent_key,name:row.agent_name || row.agent_key,duty:row.spec.duty,title:dutyOf(row)!.title});
  }
  return [...found.values()];
}

/** 고른 담당의 업무에만 접수한다. 앱이 보내는 app_signal과 달리 앱 동의가 아니라 그 사람의 열람 권한으로 판정한다. */
export async function requestFrom(appId:string,sender:string,message:Signal,to:Pick<Taker,"agent"|"duty">) {
  const receipt=await queueSignal(appId,sender,message,PERSON,undefined,to);
  if (receipt.ids.length) await wakeSignalPump().catch(wakeFailed);
  return receipt;
}
