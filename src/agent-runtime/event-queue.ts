// 앱 사건과 답이 필요한 요청을 업무별로 보관한다. 실행 자체는 기존 startWork 한 곳에서만 맡는다.
// 소비자가 시작 뒤 죽어도 같은 번호로 재접수하므로 실행 코어의 inbound 검사가 중복을 걸러 낸다.
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { itemsPool, withTx } from "../db/client.js";
import { logger } from "../log.js";
import { perTenantState } from "../org/tenant-context.js";
import { HttpError } from "../http-error.js";
import { getMember } from "../org/store/members.js";
import { workspaceAccessAllowed } from "../org/tenancy/gate.js";
import { getActiveGrant } from "../org/store/apps.js";
import { grantableOf } from "../apps/grant.js";
import { signalGrant } from "../apps/manifest.js";
import { publishedSource } from "../v6/record/self-trigger.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import { appMayCall, effectiveRequesters, personMayRequest, type Routine } from "../v6/record/agent-spec.js";
import { teamsOfMember } from "../v6/record/agent-run.js";
import { currentWorkspaceId } from "./ports.js";
import { agentItself, personHere } from "./work.js";
import { CONTRACT_VERSION, type WorkRequest, type WorkResult } from "./contract.js";
import { selectTargets, matchTrigger, normalizedTiming, providesSignal, TriggerError, type TriggerRow, type SourceApp, type Signal } from "./work-trigger.js";
import { inId } from "./plan.js";

interface Queued {
  id: string; app_id: string; app_install: string; app_version: string; sender: string;
  agent_key: string; duty_key: string; duty_version: string; trigger_key: string; trigger_revision: number;
  signal: Signal; state: string; attempts: number; expires_at: Date; run_id: string | null; reason: string | null;
}
type Candidate = TriggerRow & { app_install: string; stage: string; routines: Routine[]; requesters: unknown; app_id: string | null; sponsor_member: string };
type Claimed = Queued & { trigger_spec: TriggerRow["spec"] | null };
type Start = (req: WorkRequest) => Promise<WorkResult>;
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const unavailable = () => new HttpError(403, "이 앱에서 이 업무를 부를 수 없습니다.");
const CANDIDATES = `SELECT t.*,a.stage,a.routines,a.requesters,a.app_id,a.sponsor_member FROM agent_work_trigger t
 JOIN agent a ON a.tenant_id=t.tenant_id AND a.key=t.agent_key WHERE NOT t.archived AND NOT t.locked`;

async function sourceFor(appId: string, memberId: string, tool = "app_signal", signal?: Signal): Promise<SourceApp> {
  const [app, grant, member] = await Promise.all([publishedSource(appId), getActiveGrant(appId,memberId), getMember(memberId)]);
  if (!app || !grant || !member || member.kind !== "human" || member.state !== "active" ||
    !grant.tools.includes(tool) || !grantableOf(app.manifest)?.tools.includes(tool) ||
    (signal && !grant.tools.includes(signalGrant(signal.kind,signal.name))) ||
    !await workspaceAccessAllowed(memberId) || !await agentRecordEnabled()) throw unavailable();
  return app;
}

function permitted(target: Candidate, app: SourceApp, signal: Signal, sender: string, teams: string[]) {
  if (target.app_install !== app.installed_at || !["learning","probation","working"].includes(target.stage)) return false;
  const allowed = effectiveRequesters(target.requesters,target.app_id,"agent-record");
  if (!appMayCall(allowed,app.id)) return false;
  // 사용자가 요청한 결과를 돌려줄 때는 그 사용자도 에이전트에게 부탁할 수 있어야 한다.
  return signal.kind !== "request" || personMayRequest(allowed,sender,teams,target.sponsor_member);
}
const dutyOf = (c: Candidate) => (c.routines ?? []).find(d => d.key === c.spec.duty && d.enabled !== false);
export async function enqueueSignal(appId: string, sender: string, message: Signal) {
  const app = await sourceFor(appId,sender,"app_signal",message);
  const teams = message.kind === "request" ? await teamsOfMember(sender) : [];
  if (!providesSignal(app,message)) throw unavailable();
  const ref = digest([app.id,app.installed_at,message.kind,message.name,message.event_id]);
  return withTx(async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["app-signal:" + ref]);
    const prior = (await db.query<Queued>("SELECT id,sender,signal FROM agent_event_queue WHERE app_id=$1 AND source_ref=$2 ORDER BY id",[app.id,ref])).rows;
    if (prior.length) {
      if (prior.some(r => r.sender !== sender || !isDeepStrictEqual(r.signal,message))) throw new HttpError(409,"이미 사용한 사건 번호입니다.");
      return { ids: prior.map(x => x.id), replayed:true, delay: null };
    }
    const rows = (await db.query<Candidate>(CANDIDATES + `
      AND t.spec->>'app'=$1 AND t.spec->>'kind'=$2 AND t.spec->>'name'=$3 AND t.spec->>'enabled'='true'
      ORDER BY t.agent_key, t.key FOR SHARE OF a, t`, [app.id,message.kind,message.name])).rows;
    const ready = rows.filter(r => permitted(r,app,message,sender,teams) && dutyOf(r));
    const targets = selectTargets(currentWorkspaceId(),app,message,ready);
    let delay: number | null = null;
    for (const { id, target } of targets) {
      const s = target.spec;
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["trigger:" + target.agent_key + ":" + target.key]);
      const spent = (await db.query(`SELECT count(*)::int AS n FROM agent_event_queue
        WHERE agent_key=$1 AND trigger_key=$2 AND created_at > now() - interval '1 day'`,[target.agent_key,target.key])).rows[0].n;
      if (spent >= s.daily_limit) throw new HttpError(429,"호출 규칙의 하루 실행 한도에 도달했습니다.");
      const duty = dutyOf(target as Candidate);
      const { delaySeconds, queueTimeoutSec } = normalizedTiming(s);
      await db.query(`INSERT INTO agent_event_queue (id,app_id,app_install,app_version,sender,agent_key,trigger_key,
          trigger_revision,duty_key,duty_version,source_ref,signal,available_at,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb, now()+make_interval(secs=>$13),
          now()+make_interval(secs=>$13)+make_interval(secs=>$14))`,
        [id,app.id,app.installed_at,app.version,sender,target.agent_key,target.key,target.revision,s.duty,digest(duty),ref,JSON.stringify(message),delaySeconds,queueTimeoutSec]);
      delay = Math.min(delaySeconds, delay ?? Infinity);
    }
    return { ids: targets.map(t=>t.id).sort(), replayed:false, delay };
  });
}

async function currentRule(row: Queued): Promise<Candidate | null> {
  const app = await sourceFor(row.app_id,row.sender,"app_signal",row.signal);
  if (app.version !== row.app_version || app.installed_at !== row.app_install || !providesSignal(app,row.signal)) return null;
  const target = (await itemsPool.query<Candidate>(CANDIDATES + " AND t.agent_key=$1 AND t.key=$2 AND t.revision=$3",
    [row.agent_key,row.trigger_key,row.trigger_revision])).rows[0];
  if (!target || !matchTrigger(target.spec,row.signal) || target.spec.app !== app.id || target.spec.duty !== row.duty_key ||
      !permitted(target,app,row.signal,row.sender,row.signal.kind === "request" ? await teamsOfMember(row.sender) : [])) return null;
  const duty = dutyOf(target);
  return duty && digest(duty) === row.duty_version ? target : null;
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

function requestOf(row: Queued): WorkRequest {
  const ask = row.signal.kind === "request";
  return {
    v: CONTRACT_VERSION, workspaceId: currentWorkspaceId(), eventId: row.id, agentKey: row.agent_key, routine: row.duty_key,
    requester: { actor: ask ? personHere(row.sender) : agentItself(row.agent_key), trigger: ask ? "app_call" : "event",
      createdBy: null, appId: ask ? row.app_id : null, signalId: row.id },
    text: JSON.stringify({ source:row.app_id, name:row.signal.name, fields:row.signal.fields }), reply:null,
    // 앱은 구성원이 아닌 앱 서버도 결과를 볼 수 있다. 개인에게만 허용된 자료는 돌려주지 않는다.
    handed: ask ? { audience: { scope:"group", placeKey:"app:" + row.app_id + ":" + row.id, memberId:null, hasExternal:false },
      how:"요청한 앱에 결과가 전달됩니다. 앱에 공개할 수 있는 자료만 답하세요." } : null,
  };
}

async function deliver(row: Claimed, start: Start, later?: Later) {
  const finish = async (state: string, reason: string | null, runId?: string | null, wait = 0) => {
    const result = await itemsPool.query<{ ms:number }>(`UPDATE agent_event_queue SET state=$3,reason=$4,run_id=$5,lease_until=NULL,
      available_at=CASE WHEN $3='queued' THEN LEAST(now()+make_interval(secs=>$6),expires_at) ELSE now() END,
      updated_at=now() WHERE id=$1 AND attempts=$2 AND state='starting'
      RETURNING ${REMAINING_MS} AS ms`,
      [row.id,row.attempts,state,reason,runId ?? null,wait]);
    // 바로 뒤 업무의 시작 확인이 길어져도 방금 쓴 재시도 시각은 놓치지 않는다.
    if (later && state==="queued" && result.rows[0]) {
      await scheduleSignals(start,later,result.rows[0].ms).catch(wakeFailed);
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
    const current = await currentRule(row);
    if (!current) return finish("canceled","changed");
    if (expires <= Date.now()) return finish("canceled","expired");
    rule = current.spec;
    const result = await start(requestOf(row));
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
    const row = (await itemsPool.query<Claimed>(`WITH ready AS (
      SELECT q.id,t.spec FROM agent_event_queue q LEFT JOIN agent_work_trigger t
        ON t.tenant_id=q.tenant_id AND t.agent_key=q.agent_key AND t.key=q.trigger_key AND t.revision=q.trigger_revision
      WHERE (q.state='queued' AND q.available_at<=now()) OR (q.state='starting' AND q.lease_until<=now())
      ORDER BY q.available_at,q.id FOR UPDATE OF q SKIP LOCKED LIMIT 1)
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
  if (cancel) {
    const changed = await itemsPool.query("UPDATE agent_event_queue SET state='canceled',reason='sender',updated_at=now() WHERE id=$1 AND state='queued'",[id]);
    if (changed.rowCount || row.state === "canceled") return { id,state:"canceled" };
    if (!row.run_id) throw new HttpError(409,"호출을 처리하고 있습니다. 상태를 다시 확인해 주세요.");
    const result = await (await (await import("./live.js")).agentRuntime()).stopWork(row.run_id);
    return { id, state:row.state, cancellation:result.status };
  }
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
