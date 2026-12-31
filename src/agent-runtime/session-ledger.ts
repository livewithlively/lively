// 대화용 하네스는 실행기가 될 때만 구간을 남긴다. 정책 실행·위탁은 기존
// org_agent_run과 org_agent_run_segment를 그대로 읽는다. 두 곳에 비용을 쓰지 않는다.
import { dataStores } from "../db/data-stores.js";
import { createHash, randomUUID } from "node:crypto";
import { itemsPool, withTx, type Db } from "../db/client.js";
import { logger } from "../log.js";
import { tryLockPromptChange, type SessionState } from "../sessions/session-state.js";
import { effectiveSessionAgentOf, sessionAgentState } from "../v6/record/session-agent.js";
import { keepsSelection } from "../v6/record/conversation-agent.js";
import { readPreferences, releaseOpeningPreferences } from "./conversation-settings.js";
import { conversationRuntime } from "./entry-settings.js";
import { entrySource, conversationPlan, type ConversationStart } from "./admission.js";
import { PURPOSES, type Purpose } from "./guidance.js";
import { readGuide } from "./guide-store.js";
import type { LaunchPlan, LaunchSource } from "./launch-plan.js";
import { conversationReport } from "./settings-report.js";
import { withoutMeasurements } from "./execution-evidence.js";
import { conversationRow, getStored } from "./session-asset-access.js";
import { supportsSessionIsolation } from "./session-asset-plan.js";
import { scheduleInvocation } from "./invocation.js";
import { observedAssetCounts } from "./session-assets.js";
import { currentWorkspaceId } from "./ports.js";
import { openingTask } from "../node/task-origin.js";
import { HttpError } from "../http-error.js";
import { isExternalExecutionSessionId } from "../org/auth/agent-identity.js";
import { leftOpen, transferNotice, turnTransition, unheard, type ClosedWhy, type RunningTurn, type TurnNotice,type RequestLink } from "./turn-life.js";
import type { Transfer } from "./turn-transfer.js";

const digest = (...v: unknown[]) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const single = async (db: Db, sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];
export const eventKey = (id: string, token: string) => digest(currentWorkspaceId(), id, token);
export function eventRef(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(raw) ? raw : undefined;
}

/** inherited는 문답을 이어받은 대화의 번호다. 복제하거나 이어 연 대화는 원래 대화에 이력이 없어도 이어받았다는 것을 남긴다. */
export async function recordEntry(plan: LaunchPlan, parentId?: string | null, appId?: string | null,db:Db=itemsPool,inherited?: string | null): Promise<void> {
  const { sessionId, identity, source, settings } = plan;
  await dataStores.agents(db).query(`INSERT INTO session_entry(session_id,owner,source,purpose,parent_id,parent_run,app_id)
    SELECT $1,$2,$3,$4,COALESCE(p.session_id,$7),p.id,$6 FROM (SELECT 1) foo LEFT JOIN LATERAL
      (SELECT session_id,id FROM session_run WHERE session_id=COALESCE((SELECT origin_id FROM session_entry WHERE session_id=$5 AND owner=$2),$5) AND owner=$2 ORDER BY id DESC LIMIT 1) p ON true
    ON CONFLICT DO NOTHING`, [sessionId, identity.memberId, source, settings.values.purpose, parentId ?? null, appId ?? null, inherited ?? null]);
}

export async function releaseEntry(session: string, owner: string, savedPreferences=false): Promise<void> {
  const release = (db:Db) => dataStores.agents(db).query(`DELETE FROM session_entry WHERE session_id=$1 AND owner=$2
    AND NOT EXISTS (SELECT 1 FROM session_run WHERE session_id=$1)`, [session,owner]);
  if (!savedPreferences) { await release(itemsPool); return; }
  await withTx(async db=>{
    if ((await release(db)).rowCount) await releaseOpeningPreferences(db,session,owner);
  });
}

/** 위탁은 실행기가 이미 시작 안내·역할을 보냈다. 세션 훅에서 재전달하지 않는다. */
export async function sessionPurpose(id: string, owner: string): Promise<Purpose | null> {
  const row = await single(itemsPool, `SELECT
    EXISTS(SELECT 1 FROM org_task WHERE session_id=$1 AND requester=$2) AS delegated,
    COALESCE((SELECT purpose FROM session_entry WHERE session_id=$1 AND owner=$2),
      (SELECT CASE WHEN kind='collect' THEN 'collect' WHEN app_id IS NOT NULL THEN 'app'
        WHEN kind='managed' THEN 'schedule' ELSE 'conversation' END
        FROM org_session_state WHERE id=$1 AND owner=$2)) AS purpose`, [id,owner]);
  if (row?.delegated) return null;
  return PURPOSES.find(p => p === row?.purpose) ?? "conversation";
}

type TurnState = Pick<SessionState, "id"|"owner"|"harness"|"node_id"|"invites"|"project_id"|"kind"|"app_id"|"read_only"|"incognito"|"creation_origin">
  & Partial<Pick<SessionState,"flags"|"root_key"|"subpath"|"auto_approve"|"discovered"|"dir">>;
export const conversationAgent = effectiveSessionAgentOf;
export async function sessionEntry(st:TurnState,local=false) {
  const {id,owner}=st;
  const entry = await single(itemsPool, "SELECT source,parent_run FROM session_entry WHERE session_id=$1 AND owner=$2", [id,owner]);
  const source: LaunchSource = entry?.source ?? entrySource({
    kind: st.kind, appId: st.app_id, projectId: st.project_id, local:local || st.discovered, viaToken: !!st.creation_origin,
  });
  return {source,entry};
}

/** 새 입력과 복귀 모두 그 순간의 담당·권한·선택을 다시 판정한다. */
export async function observedPlan(st:TurnState,event:string,local=false):Promise<LaunchPlan|undefined> {
  if (st.read_only || st.incognito || st.harness === "shell" || st.kind === "login") return;
  const { id, owner, harness } = st;
  const {source,entry}=await sessionEntry(st,local);
  // 위탁은 업무 실행에 적는다. 노드가 알려 온 대화에는 위탁이라는 표시가 없어 위탁 기록으로 알아본다.
  if (!entry && (st.kind === "task" || (!local && await openingTask(st) !== null))) return;
  const [agent, guide, preferences, current] = await Promise.all([
    sessionAgentState(id,owner), readGuide(), readPreferences(id,owner), getStored(id),
  ]);
  if (current?.applied?.agentHandoff) return;
  const agentKey = agent.usable ? agent.key : null;
  const session = current && !current.ended && current.memberId === owner && keepsSelection(current.agentKey,agent)
    ? current.selection : undefined;
  const input: ConversationStart = {
    workspaceId: currentWorkspaceId(), member: owner, sessionId: id, eventId: event, source, agentKey,
    harness, node: st.node_id ?? null, appId: st.app_id, guide, revision: guide.revision,
    runtime:conversationRuntime({ flags:st.flags, rootKey:st.root_key ?? undefined, subpath:st.subpath ?? undefined,
      invites:st.invites, projectId:st.project_id, autoApprove:st.auto_approve }),
    preferences:preferences.values, defaultAgent:agent.followsDefault ? agentKey : null,
    session, ceilings:session?.tools ? {tools:{allowed:session.tools}} : undefined,
    ...(entry?.parent_run ? { parentRunId: String(entry.parent_run) } : {}),
  };
  const result = conversationPlan(input);
  if (!result.ok) throw new Error("대화의 실행 설정을 확인하지 못했습니다.");
  return result.plan;
}

/** 원문을 입력값으로 받지 않는다. 독립 업무·기존 위탁의 구간을 중복 기록하지 않는다. */
export async function observeInput(st: TurnState, raw: unknown, local = false, attempt?: string,link:RequestLink={}): Promise<void> {
  const event=eventRef(raw) ?? randomUUID();
  const plan=await observedPlan(st,event,local);
  if(!plan) return;
  if(local) await recordEntry(plan); // 서버가 열지 않은 대화는 첫 보고가 접수다
  await applyNotice(st.id, st.owner, {
    action:"submit",event,attempt,agent:plan.agentKey,harness:st.harness,node:st.node_id ?? null,
    responseRef:link.responseRef,request:eventRef(link.request) ?? (link.kind==="request" ? event : undefined),kind:link.kind,cut:link.cut,
    audience: audienceOf(st),
  }, plan);
}

/** 끝난 요청이 실제로 쓴 모델과 토큰을 대화 원문에서 센다. 기다리지 않고, 세지 못해도 끝 처리는 그대로다. */
const measure = (run: string) => void import("./turn-usage.js").then(m => m.measureLater(run)).catch(e => {
  logger.warn({ run, code: (e as { code?: string })?.code }, "끝난 요청이 쓴 모델과 토큰을 확인하지 못했습니다.");
});
async function finish(c: Db, id: string, state: string, why?: ClosedWhy) {
  await dataStores.agents(c).query(`UPDATE session_run_segment SET ended_at=clock_timestamp() WHERE run_id=$1 AND ended_at IS NULL`,[id]);
  // 끝 보고 없이 닫은 까닭을 남긴다. 그 요청의 끝 보고가 늦게 오면 이것을 보고 바로잡는다.
  if (why) await dataStores.agents(c).query(`UPDATE session_run SET settings=settings||jsonb_build_object('closed',$2::text) WHERE id=$1 AND ended_at IS NULL`,[id,why]);
  const ended = await dataStores.agents(c).query(`UPDATE session_run SET state=$2,ended_at=clock_timestamp(),updated_at=clock_timestamp(),settings=settings-'counted'
    WHERE id=$1 AND ended_at IS NULL`,[id,state]);
  // 하네스가 받지 않은 지시와 서버가 원문을 볼 수 없는 직접 연 대화는 셀 것이 없다.
  if (ended.rowCount && why !== "no_receipt" && why !== "unsent" && why !== "silent") measure(id);
}

export const audienceOf = (st: Pick<SessionState,"owner"|"invites"|"project_id">) =>
  digest(st.owner, [...new Set(st.invites)].sort(), st.project_id);
const lockTurn = async (c: Db, root: string) => {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify(["turn",currentWorkspaceId(),root])]);
};

/** 복원된 대화도 원래 입력을 여는 줄에 선다. 배달 중인 요청은 이전 담당에게 보낸 상태일 수 있다.
 * reopening은 꺼진 것을 확인한 대화를 다시 여는 중이라는 뜻이다. 아직 보내지 않은 글은 다시 연 담당이 받으므로 막지 않는다. */
export async function lockAgentChange(c:Db, session:string, owner:string, reopening=false): Promise<boolean> {
  if (!await tryLockPromptChange(c,session)) return false;
  const entry=await single(c,"SELECT origin_id FROM session_entry WHERE session_id=$1 AND owner=$2",[session,owner]);
  const root=entry?.origin_id ?? session;
  await lockTurn(c,root);
  const busy=await single(c,`SELECT 1 FROM session_run_segment p JOIN session_run r ON r.id=p.run_id
    WHERE p.session_id=$1 AND r.owner=$2 AND p.ended_at IS NULL AND r.ended_at IS NULL
      AND r.state IN ('running','waiting')
      AND NOT ($3::boolean AND EXISTS (SELECT 1 FROM org_session_outbox o WHERE o.id=(r.settings->>'outbox')::bigint AND o.status='queued'))
    UNION ALL SELECT 1 FROM org_session_outbox WHERE session_id=$1 AND (status='sending' OR status='queued' AND NOT $3::boolean)
    LIMIT 1`,[session,owner,reopening]);
  return !busy;
}

/** 이 자리에서 끝 보고를 받지 못하고 열려 있는 실행. 아직 받지 않은 예약은 하네스가 하던 일이 아니므로 뺀다. */
export interface OpenTurn { id: string; root: string; event: string; state: string; at?: string }
export async function openTurns(session: string, o: { owner?: string; stillForMs?: number } = {}): Promise<OpenTurn[]> {
  return (await itemsPool.query(`SELECT r.id::text AS id,r.session_id AS root,r.current_event AS event,r.state
    FROM session_run r JOIN session_run_segment s ON s.run_id=r.id AND s.ended_at IS NULL
    WHERE s.session_id=$1 AND ($2::text IS NULL OR r.owner=$2) AND r.ended_at IS NULL AND r.state IN ('running','waiting')
      AND COALESCE(r.settings->>'delivery','received')='received'
      AND r.updated_at<=clock_timestamp()-make_interval(secs=>$3::float8/1000)`,[session,o.owner ?? null,o.stillForMs ?? 0])).rows as OpenTurn[];
}
/** 확인하는 사이 새 입력을 받았거나 단계가 바뀐 실행은 닫지 않는다. at을 주면 그 뒤에 아무 보고도 없었을 때만 닫는다. */
export function closeTurns(session: string, turns: OpenTurn[], state: "done" | "interrupted" | "cancelled" | "failed", why?: ClosedWhy): Promise<void> {
  return recordNotice(session,()=>withTx(async c=>{
    if (!turns.length) return;
    await lockTurn(c,turns[0].root);
    const {rows}=await c.query(`SELECT id::text AS id,current_event,state,updated_at::text AS at,settings->>'delivery' AS delivery FROM session_run
      WHERE id=ANY($1::bigint[]) AND ended_at IS NULL FOR UPDATE`,[turns.map(t=>t.id)]);
    for (const row of rows)
      if (turns.some(t=>t.id===row.id && t.event===row.current_event && t.state===row.state && (!t.at || t.at===row.at)) && ((why!=="no_receipt" && why!=="unsent") || unheard(row.delivery)))
        await finish(c,row.id,state,why);
  }));
}
/** 하네스는 지시를 받는 즉시 알린다. 하던 일이 길어 늦게 받으면 그때 온 보고로 다시 연다. */
export const RECEIPT_MS=10*60_000;
/** 보낸 지 RECEIPT_MS가 지났다. 대기열에 있는 글은 아직 보내지 않은 것이다. */
const overdue=(ms:string)=>`r.updated_at<=clock_timestamp()-make_interval(secs=>${ms}::float8/1000) AND NOT EXISTS (SELECT 1 FROM org_session_outbox o
  WHERE o.id=(r.settings->>'outbox')::bigint AND (o.status IN ('queued','sending') OR o.updated_at>clock_timestamp()-make_interval(secs=>${ms}::float8/1000)))`;
/** 받았다는 보고가 오지 않은 지시와 대기열에서 빠져 대화에 들어가지 않은 글을 닫는다. 다시 보내지 않는다.
 * 대화를 주지 않으면 하루 안에 보낸 것만 살핀다. 더 오래된 것은 그 대화를 다시 쓸 때 닫는다. */
export async function closeUnheard(session?:string): Promise<void> {
  const {rows}=await itemsPool.query(`SELECT s.session_id AS seat,r.id::text AS id,r.session_id AS root,r.current_event AS event,r.state,
      CASE WHEN r.settings ? 'outbox' THEN COALESCE(q.status,'removed') END AS queued
    FROM session_run r JOIN session_run_segment s ON s.run_id=r.id AND s.ended_at IS NULL
      LEFT JOIN org_session_outbox q ON q.id=(r.settings->>'outbox')::bigint
    WHERE r.ended_at IS NULL AND r.settings->>'delivery' IN ('accepted','delivered')
      AND ((r.settings ? 'outbox' AND COALESCE(q.status,'failed')='failed') OR ${overdue("$1")})
      AND (s.session_id=$2 OR ($2::text IS NULL AND r.started_at>clock_timestamp()-interval '1 day')) ORDER BY r.id LIMIT 200`,[RECEIPT_MS,session ?? null]);
  for (const {seat,queued,...turn} of rows as (OpenTurn & {seat:string;queued:string|null})[])
    if (queued==="removed" || queued==="failed") await closeTurns(seat,[turn],queued==="removed" ? "cancelled" : "failed","unsent");
    else await closeTurns(seat,[turn],"interrupted","no_receipt");
}

/** 직접 연 대화는 그 컴퓨터가 꺼지면 말없이 끊긴다. 이만큼 아무 보고가 없으면 닫는다. */
export const SILENT_MS=2*60*60_000;
export async function closeSilent(): Promise<void> {
  const {rows}=await itemsPool.query(`SELECT s.session_id AS seat,r.id::text AS id,r.session_id AS root,r.current_event AS event,r.state
    FROM session_run r JOIN session_run_segment s ON s.run_id=r.id AND s.ended_at IS NULL
    WHERE r.source='local' AND r.ended_at IS NULL AND r.updated_at<=clock_timestamp()-make_interval(secs=>$1::float8/1000) ORDER BY r.id LIMIT 200`,[SILENT_MS]);
  for (const {seat,...turn} of rows as (OpenTurn & {seat:string})[])
    if (isExternalExecutionSessionId(seat)) await closeTurns(seat,[turn],"interrupted","silent");
}
/** 대화가 끝났는데 끝 보고를 받지 못한 요청을 닫는다. 10분 안에 다시 열거나 새 번호로 이으면 하던 요청에 이어 적으므로 그만큼 기다린다.
 * 끝난 기록이 있고 그 뒤로 보고가 없을 때만 닫는다. 끝난 기록이 없으면 아직 하고 있을 수 있다. 기동 직후의 오류(prov)는 셸이 남아 이어질 수 있어 근거로 삼지 않는다. */
export async function closeEnded(): Promise<void> {
  const {rows}=await itemsPool.query(`SELECT seat,id,root,event,state,at,CASE WHEN how IN ('stop','harness_exit') OR (how IS NULL AND exited) THEN 'cancelled'
      WHEN how IN ('harness_crash','launch_fail') THEN 'failed' ELSE 'interrupted' END AS result
    FROM (SELECT s.session_id AS seat,r.id::text AS id,r.session_id AS root,r.current_event AS event,r.state,r.updated_at::text AS at,r.updated_at AS told,
        e.why AS how,o.exited_at IS NOT NULL AS exited,o.superseded_by IS NOT NULL AS moved,COALESCE(to_timestamp(e.at),o.exited_at) AS ended
      FROM session_run r JOIN session_run_segment s ON s.run_id=r.id AND s.ended_at IS NULL
        JOIN org_session_state o ON o.id=s.session_id AND o.owner=r.owner
        LEFT JOIN LATERAL (SELECT o.end_note->>'why' AS why,(o.end_note->>'at')::float8 AS at
          WHERE o.end_note->>'why' IS NOT NULL AND o.end_note->>'prov' IS DISTINCT FROM 'true') e ON true
      WHERE r.ended_at IS NULL AND COALESCE(r.settings->>'delivery','received')='received') t
    WHERE (ended<=clock_timestamp()-make_interval(secs=>$1::float8/1000) AND told<=ended+interval '1 minute')
      OR (moved AND told<=clock_timestamp()-make_interval(secs=>$1::float8/1000)) ORDER BY id::bigint LIMIT 200`,[RECEIPT_MS]);
  for (const {seat,result,...turn} of rows as (OpenTurn & {seat:string;result:"cancelled"|"failed"|"interrupted"})[])
    if (turn.state==="finishing") await closeTurns(seat,[turn],"done"); // 답은 마쳤다. 맡긴 작업만 남아 있었다
    else await closeTurns(seat,[turn],result,"ended");
}
/** 직접 연 대화에서 보고가 왔다. 마지막 보고 시각을 적고, 보고가 끊겨 닫았던 요청이면 이어 연다. */
export function heardLocal(session:string,owner:string): Promise<void> {
  return withTx(async c=>{
    await lockTurn(c,session);
    const row=await single(c,`SELECT id,ended_at IS NOT NULL AS over,settings->>'closed' AS closed FROM session_run
      WHERE session_id=$1 AND owner=$2 ORDER BY id DESC LIMIT 1 FOR UPDATE`,[session,owner]);
    if (!row || (row.over && row.closed!=="silent")) return;
    if (row.over) await dataStores.agents(c).query(`UPDATE session_run_segment SET ended_at=NULL
      WHERE id=(SELECT id FROM session_run_segment WHERE run_id=$1 ORDER BY n DESC LIMIT 1)`,[row.id]);
    await dataStores.agents(c).query(`UPDATE session_run SET state=CASE WHEN ended_at IS NULL THEN state ELSE 'running' END,ended_at=NULL,
      settings=settings-'closed',updated_at=clock_timestamp() WHERE id=$1`,[row.id]);
  });
}

/** 오래 열린 탭이 담당을 되돌렸거나 이미 재개한 세션을 닫지 않게 보관 직전에 재확인한다.
 * restart 는 담당을 그대로 두고 바꾼 설정을 적용하는 재개다. 본인이 연 대화가 살아 있고 처리할 요청이 없으면 된다. */
export function requireHandoffReclaim(session: string, owner: string, agent: unknown, restart = false): Promise<void> {
  return withTx(async db => {
    if (!await lockAgentChange(db,session,owner)) {
      throw new HttpError(409, "보내는 중이거나 진행 중인 요청이 있습니다. 답변을 마친 뒤 다시 열어 주세요.", { body: { code: "agent_busy" } });
    }
    const row = await getStored(session,db);
    const mine = row ? !row.ended && row.memberId === owner : restart && !!await single(db,
      "SELECT 1 FROM org_session_state WHERE id=$1 AND owner=$2 AND exited_at IS NULL AND superseded_by IS NULL",[session,owner]);
    if (!mine || !restart && (!row?.applied.agentHandoff || (row.agentKey ?? "") !== agent)) {
      throw new HttpError(409, "담당이나 대화 상태가 바뀌었습니다. 새로고침한 뒤 다시 확인해 주세요.");
    }
  });
}

// 같은 대화를 계속하는 경우에만 최초 세션을 찾아 붙인다. 분기는 별도 실행이다.
// 별칭은 업무 원문을 복제하지 않으며, 이미 열려 있는 다른 세션의 과거 실행을 덮을 수 없다.
async function continueEntry(from: SessionState, to: SessionState, key: string | null) {
  if (from.owner !== to.owner || (from.id !== to.id && from.superseded_by !== to.id)
    || from.app_id !== to.app_id || from.incognito || to.incognito || from.read_only || to.read_only
    || to.harness === "shell" || from.kind === "task" || to.kind === "task" || to.superseded_by) return false;
  return withTx(async c => {
    const old = await single(c, "SELECT * FROM session_entry WHERE session_id=$1 AND owner=$2 FOR UPDATE", [from.id,from.owner]);
    if (old?.continued_by && old.continued_by !== to.id) return false;
    const root = old?.origin_id ?? from.id;
    for (const k of [...new Set([root,to.id])].sort()) await lockTurn(c,k);
    const {rows:runs}=await c.query(`SELECT id, agent_key, audience,source FROM session_run
      WHERE session_id=$1 AND owner=$2 AND ended_at IS NULL FOR UPDATE`,[root,from.owner]);
    const run=runs[0];
    if (audienceOf(from)!==audienceOf(to) || runs.some(row=>row.audience!==audienceOf(to) || row.agent_key!==key)) {
      for(const row of runs) await finish(c,row.id,"interrupted");
      return false;
    }
    if (from.id === to.id) return !!run;
    if (!old && !run) return false;
    if (await single(c,"SELECT 1 FROM session_run WHERE session_id=$1 LIMIT 1",[to.id])) return false;
    // 예약으로 보낸 한 요청이 다음 일반 대화의 시작 원인까지 바꾸지 않는다.
    const original = old?.source ?? entrySource({kind:from.kind,appId:from.app_id,projectId:from.project_id,
      local:from.discovered,viaToken:!!from.creation_origin});
    const saved = await single(dataStores.agents(c),`INSERT INTO session_entry(session_id,owner,source,purpose,parent_id,parent_run,app_id,origin_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(tenant_id,session_id) DO UPDATE SET origin_id=EXCLUDED.origin_id, source=EXCLUDED.source, purpose=EXCLUDED.purpose,
        parent_id=EXCLUDED.parent_id,parent_run=EXCLUDED.parent_run,app_id=EXCLUDED.app_id
      WHERE session_entry.owner=EXCLUDED.owner AND session_entry.continued_by IS NULL
        AND (session_entry.origin_id IS NULL OR session_entry.origin_id=EXCLUDED.origin_id)
      RETURNING session_id`,[to.id,from.owner,original,old?.purpose ?? "conversation",
        old?.parent_id ?? null,old?.parent_run ?? null,to.app_id ?? null,root]);
    if (!saved) return false;
    await dataStores.agents(c).query(`INSERT INTO session_entry(session_id,owner,source,purpose,continued_by)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,session_id) DO UPDATE SET continued_by=EXCLUDED.continued_by
      WHERE session_entry.owner=EXCLUDED.owner`,[from.id,from.owner,original,old?.purpose ?? "conversation",to.id]);
    return !!run;
  });
}

export async function observeRestore(fromId: string, toId: string) {
  const {getSessionState} = await import("../sessions/session-state.js");
  const from = await getSessionState(fromId);
  const to = fromId === toId ? from : await getSessionState(toId);
  if (!from || !to || from.owner !== to.owner) return;
  const key = await conversationAgent(toId, to.owner);
  if (!(await continueEntry(from,to,key))) return;
  const event="restore:"+digest(fromId,toId,to.created);
  await applyNotice(toId,to.owner,{action:"retry",event,
    harness:to.harness,node:to.node_id ?? null, boundary:{created:Date.now()}},await observedPlan(to,event));
}

/** 원격 기기와 중앙 간 이동이 확정된 뒤 재전달에 앞서 한번 기록한다. */
export async function observeTransfer(m: Transfer) {
  const notice = transferNotice(m,currentWorkspaceId());
  if (!notice) return;
  await recordNotice(m.from.run,async()=>{
    const {getSessionState}=await import("../sessions/session-state.js");
    const st=await getSessionState(m.from.run);
    if (st && (st.owner!==m.from.identity || st.superseded_by || st.read_only || st.incognito)) return;
    const plan=st && await observedPlan({...st,harness:notice.harness as TurnState["harness"],node_id:notice.node},notice.event);
    await applyNotice(m.from.run,m.from.identity,notice,plan ?? undefined);
  });
}

/** 보고가 동시에 도착할 수 있다. 같은 웍스와 세션의 입력·마감 순서만 잠근다.
 * 이벤트 번호는 서버에서 요약해 남긴다. 토큰·프롬프트·수신자 명단은 남기지 않는다. */
export async function applyNotice(session: string, owner: string, notice: TurnNotice, plan?: LaunchPlan): Promise<void> {
  await recordTurn(session,owner,notice,plan);
}

/** 예약 수신도 입력·복원과 같은 잠금 안에서 현재 구간을 검증한다. */
export function recordScheduledPhase(session:string,owner:string,harness:string,notice:Extract<TurnNotice,{action:"phase"}>) {
  return recordTurn(session,owner,notice,undefined,harness);
}

const turnOf = (row: any): RunningTurn => ({
  event:row.current_event,request:row.request_ref ?? undefined,agent:row.agent_key,state:row.state,
  node:row.node_id,harness:row.harness,audience:row.audience,delivery:row.delivery ?? undefined,
  attempt: row.attempt_ref ?? undefined, inputHere: !!row.input_here,
});

/** 보고를 받지 못해 닫은 요청의 보고가 늦게 왔다. 다시 실행하지 않고 그 이력만 바로잡는다. 받았다는 보고가 없어 닫은 지시는 이제 하는 중이므로 다시 연다. */
async function correctClosed(c:Db,root:string,owner:string,request:string,n:Extract<TurnNotice,{action:"phase"}>,seat:string,harness?:string,attempt?:string):Promise<boolean> {
  const row=await single(c,`SELECT r.id,r.settings->>'closed' AS closed,s.id AS segment,s.session_id AS seat,s.harness,to_jsonb(s)->>'attempt_ref' AS attempt_ref
    FROM session_run r JOIN LATERAL (SELECT * FROM session_run_segment WHERE run_id=r.id ORDER BY n DESC LIMIT 1) s ON true
    WHERE r.session_id=$1 AND r.owner=$2 AND to_jsonb(r)->>'request_ref'=$3 AND r.ended_at IS NOT NULL AND r.settings ? 'closed' FOR UPDATE OF r`,[root,owner,request]);
  if (!row) return false;
  const late=row.closed==="no_receipt", over=n.phase==="idle" && !n.hold && (!late || !(n.bg && n.bg>0 && n.waits!==false));
  if (late ? row.seat!==seat || row.harness!==harness || (row.attempt_ref && row.attempt_ref!==attempt) : !over) return false;
  const state=over ? "done" : n.hold ? "running" : n.phase==="idle" ? "finishing" : n.phase==="waiting" ? "waiting" : "running";
  // 받은 때를 모르고 닫았으므로 끝난 때도 이제 안다. 그 밖의 까닭으로 닫은 요청은 닫을 때 이미 끝나 있었다.
  if (late) await dataStores.agents(c).query("UPDATE session_run_segment SET ended_at=CASE WHEN $2::boolean THEN clock_timestamp() END WHERE id=$1",[row.segment,over]);
  await dataStores.agents(c).query(`UPDATE session_run SET state=$2,settings=(settings-'closed')||CASE WHEN $3::boolean THEN '{"delivery":"received"}'::jsonb ELSE '{}'::jsonb END,
    ended_at=CASE WHEN NOT $3::boolean THEN ended_at WHEN $4::boolean THEN clock_timestamp() END,updated_at=clock_timestamp() WHERE id=$1`,[row.id,state,late,over]);
  if (over) measure(row.id);
  return true;
}

/** 서버가 넣은 글을 하네스가 받았다. 하네스가 쓰는 번호를 그 요청에 붙여, 뒤따르는 단계 보고가 이 요청을 찾게 한다. */
export function receiveOwn(session:string,owner:string,run:string,n:{event?:string;request?:string;attempt?:string;cut?:boolean}):Promise<void> {
  return withTx(async c=>{
    const root=(await single(c,"SELECT session_id FROM session_run WHERE id=$1 AND owner=$2",[run,owner]))?.session_id;
    if (!root) return;
    await lockTurn(c,root);
    const {rows}=await c.query(`SELECT r.id::text AS id,r.agent_key,r.state,r.current_event,r.audience,r.request_ref,r.settings->>'delivery' AS delivery,
        s.id AS segment,s.session_id AS seat,s.harness,s.node_id,s.attempt_ref
      FROM session_run r JOIN LATERAL (SELECT * FROM session_run_segment WHERE run_id=r.id ORDER BY n DESC LIMIT 1) s ON true
      WHERE r.session_id=$1 AND r.owner=$2 AND (r.ended_at IS NULL OR r.id=$3) FOR UPDATE OF r`,[root,owner,run]);
    const own=rows.find(r=>r.id===run);
    if (!own || own.seat!==session || !unheard(own.delivery)) return;
    const event=n.event ? eventKey(root,n.event) : own.current_event, request=n.request ? eventKey(root,n.request) : undefined;
    const told={action:"submit",event,request,cut:n.cut} as TurnNotice;
    // 사람이 말을 보냈을 때와 같은 기준으로 끝 보고 없이 남은 앞 턴을 닫는다.
    for (const left of rows) if (left!==own && left.seat===session) {
      if (leftOpen(turnOf(left),told)) await finish(c,left.id,"interrupted","next_request");
      else if (n.cut && !left.request_ref && left.state==="running") await finish(c,left.id,"interrupted","stopped");
    }
    // 하던 턴에 끼워 받았으면 그 번호는 먼저 받은 요청의 것이다.
    const mine=request && !await single(c,"SELECT 1 FROM session_run WHERE session_id=$1 AND request_ref=$2",[root,request]) ? request : own.request_ref;
    await dataStores.agents(c).query("UPDATE session_run_segment SET ended_at=NULL,events=array_append(events,$2),attempt_ref=COALESCE(attempt_ref,$3) WHERE id=$1",
      [own.segment,event,n.attempt ? digest("attempt",currentWorkspaceId(),root,n.attempt) : null]);
    await dataStores.agents(c).query(`UPDATE session_run SET state='running',current_event=$2,request_ref=$3,ended_at=NULL,updated_at=clock_timestamp(),
      settings=(settings-'outbox'-'closed')||'{"delivery":"received"}'::jsonb WHERE id=$1`,[own.id,event,mine]);
  });
}

async function recordTurn(session:string,owner:string,notice:TurnNotice,plan?:LaunchPlan,scheduledHarness?:string) {
  let received=false;
  const submitted = notice.action === "submit" || notice.action === "move" || notice.action === "retry";
  if (notice.action === "submit" && (!plan || plan.sessionId !== session || plan.workspaceId !== currentWorkspaceId()
    || plan.identity.memberId !== owner || plan.agentKey !== notice.agent)) throw new Error("다른 실행의 판정입니다.");
  // 세션에서 고른 항목의 출처와 적용 개수만 보존한다. 권한 판정에는 쓰지 않는다.
  const stored = plan ? await conversationRow(session,owner) : null;
  if (submitted && stored?.applied?.agentHandoff) return;
  const currentAssets = stored && !stored.ended && stored.memberId===owner &&
    (stored.plain ? supportsSessionIsolation(stored.harness) : stored.agentKey===plan?.agentKey) ? stored : null;
  const counts = currentAssets && await observedAssetCounts(currentAssets).catch((e:unknown)=>{
    logger.warn({session,code:(e as {code?:string})?.code},"이 구간에 적용한 자산 수를 확인하지 못했습니다.");
  });
  await withTx(async c => {
    const entry = await single(c, "SELECT origin_id,continued_by,owner FROM session_entry WHERE session_id=$1",[session]);
    if (entry && (entry.owner !== owner || entry.continued_by)) return;
    const root = entry?.origin_id ?? session;
    await lockTurn(c,root);
    // 잠금을 기다리는 동안 다른 기기에서 복원이 확정됐으면 지난 구간의 보고를 버린다.
    if (await single(c,`SELECT 1 FROM session_entry WHERE session_id=$1
        AND (continued_by IS NOT NULL OR owner<>$2 OR coalesce(origin_id,session_id)<>$3)
      UNION ALL SELECT 1 FROM org_session_assets a WHERE $4::boolean AND a.session_id=$1 AND a.tenant_id=$5 AND a.applied ? 'agentHandoff'`,
      [session,owner,root,submitted,currentWorkspaceId()])) return;
    const event = notice.event ? eventKey(root,notice.event) : undefined;
    const attempt = "attempt" in notice ? eventRef(notice.attempt) : undefined;
    const rawRequest="request" in notice ? eventRef(notice.request) : undefined;
    const request=rawRequest ? eventKey(root,rawRequest) : undefined;
    const attemptKey = (id: string) => digest("attempt",currentWorkspaceId(),root,id);
    const {rows}=await c.query(`SELECT r.id,r.agent_key,r.state,r.current_event,r.audience,s.harness,s.node_id,s.n,
        r.source,r.settings->>'invocation' AS invocation,r.settings->>'delivery' AS delivery,s.session_id AS seat,
        ${overdue("$5")} AS overdue,
        COALESCE(to_jsonb(s)->'applied_settings',r.settings) AS previous_settings,
        to_jsonb(s)->>'attempt_ref' AS attempt_ref, r.current_event=ANY(s.events) AS input_here,
        to_jsonb(r)->>'request_ref' AS request_ref,to_jsonb(r) ? 'request_ref' AS groups_supported,
        floor(extract(epoch FROM s.started_at)*1000) AS started
      FROM session_run r JOIN session_run_segment s ON r.id=s.run_id AND s.ended_at IS NULL
      WHERE r.session_id=$1 AND r.owner=$2 AND r.ended_at IS NULL
      ORDER BY (to_jsonb(r)->>'request_ref'=$3) DESC NULLS LAST,(r.current_event=$4) DESC NULLS LAST,r.id DESC
      FOR UPDATE OF r`,[root,owner,request ?? null,event ?? null,RECEIPT_MS]);
    if (notice.action==="phase" && request && rows[0]?.request_ref!==request
      && await correctClosed(c,root,owner,request,notice,session,scheduledHarness,attempt && attemptKey(attempt))) { received=true; return; }
    const boundary = notice.action === "move" || notice.action === "retry" ? notice.boundary : undefined;
    if (submitted && await single(c,`SELECT 1 FROM session_run_segment s JOIN session_run r ON r.id=s.run_id
      WHERE r.session_id=$1 AND s.events @> ARRAY[$2]::text[] LIMIT 1`,[root,event])) return;
    // 이동·복원과 세션 종료는 그 자리에 열린 요청 전체, 입력과 승인은 대상 요청 하나만 바꾼다.
    const whole=notice.action==="move" || notice.action==="retry" || (!event && (notice.action==="cancel" || notice.action==="failed"));
    // 번호 없는 말과 보고는 하네스가 이미 받은 요청의 것이다. 아직 받지 않은 예약에 잇지 않는다.
    const heard=whole || request ? rows : rows.filter(r=>r.current_event===event || !unheard(r.delivery));
    if (notice.action==="submit") for (const old of rows)
      if (old.overdue && unheard(old.delivery) && old.request_ref!==request) await finish(c,old.id,"interrupted","no_receipt");
    // 번호를 주지 않는 하네스가 답을 마치면 그 자리에서 받은 요청이 모두 끝난 것이다. 사람이 이어 말하면 예약도 번호를 잃는다.
    const numberless=!whole && !request && !event && heard.length>1;
    if (numberless && !(notice.action==="phase" && notice.phase==="idle")) return;
    // 코덱스가 답하던 턴에 끼워 받은 서버의 글은 제 번호를 지키고 그 턴과 함께 움직인다(receiveOwn).
    const rides=(r:any)=>notice.action==="phase" && !!request && !!event && r?.current_event===event && r.request_ref!==request && r.delivery==="received" && r.seat===session;
    for(const row of whole ? rows : numberless ? heard.filter(r=>r.seat===session && (!r.request_ref || r.delivery)) : [heard[0],...heard.slice(1).filter(rides)]) {
      if (boundary && (!row || Number(row.started) > boundary.created
        || (row.attempt_ref && boundary.before && row.attempt_ref !== attemptKey(boundary.before))
        || ("from" in boundary && row.node_id !== boundary.from))) continue;
      if (boundary && plan && plan.agentKey!==row.agent_key) {
        await finish(c,row.id,"interrupted");
        continue;
      }
      if (scheduledHarness!==undefined) {
        if (!row || row.source!=="schedule" || row.seat!==session || row.harness!==scheduledHarness ||
            !event || !request || row.current_event!==event || (row.request_ref && row.request_ref!==request) ||
            !["accepted","delivered","received"].includes(row.delivery) ||
            (row.attempt_ref && (attempt ? row.attempt_ref!==attemptKey(attempt) : !row.input_here))) continue;
        if (row.delivery!=="received") await dataStores.agents(c).query(`UPDATE session_run
          SET settings=jsonb_set(settings,'{delivery}','"received"'::jsonb) WHERE id=$1`,[row.id]);
        received=true;
      }
      const current = row ? turnOf(row) : null;
      const group=row?.groups_supported===false || rides(row) ? undefined : request;
      const told={...notice,event,request:group,attempt:attempt && attemptKey(attempt)} as TurnNotice;
      const transition=turnTransition(current,told);
      if (transition === "ignore") continue;
      let run=row?.id,n=Number(row?.n ?? 0);
      // 일부 직접 연 세션은 서버 상태가 없다. 이 경우 지난 판을 인계했다는 사실을 구분해 기록한다.
      const continuedSchedule = !!boundary && row?.source==="schedule";
      const currentPlan = continuedSchedule && plan ? {...plan,settings:{...plan.settings,
        values:{...plan.settings.values,purpose:"schedule"}}} : plan;
      const settings=currentPlan ? conversationReport(currentPlan,notice.action==="submit",notice.action==="submit" ? notice.responseRef : undefined)
        : boundary && row?.previous_settings ? {...withoutMeasurements(row.previous_settings),carried:true} : undefined;
      if (settings && (continuedSchedule || plan?.source==="schedule"))
        Object.assign(settings,{invocation:continuedSchedule ? row.invocation : scheduleInvocation()});
      if (settings && currentAssets) {
        for (const k of ["apps","skills","hooks","commands","subagents","tools"] as const)
          if (currentAssets.selection[k] !== undefined) settings.sources[k]="session";
        if(counts) settings.applied=counts;
      }
      if (transition === "replace" || transition === "start") {
        if (!plan || !settings || notice.action!=="submit") return;
        if(group && await single(c,`SELECT 1 FROM session_run r WHERE session_id=$1 AND to_jsonb(r)->>'request_ref'=$2`,[root,group])) return;
        if(row && transition==="replace") {
          if(row.state==="finishing") await finish(c,run,"done");
          else await finish(c,run,"interrupted",notice.cut ? "stopped" : undefined);
        }
        for (const left of rows) if (left.seat===session && leftOpen(turnOf(left),told)) await finish(c,left.id,"interrupted","next_request");
        const fresh = await single(dataStores.agents(c),`INSERT INTO session_run(session_id,owner,agent_key,source,revision,event_key,current_event,
          audience,parent_run,state,settings) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'running',$10::jsonb)
          RETURNING id,to_jsonb(session_run) ? 'request_ref' AS groups_supported`,
          [root,owner,plan.agentKey,plan.source,plan.revision,plan.eventKey,event,notice.audience,plan.parentRunId,JSON.stringify(settings)]);
        run=fresh.id;
        if(group && fresh.groups_supported) await dataStores.agents(c).query("UPDATE session_run SET request_ref=$2 WHERE id=$1",[run,group]);
        n=0;
      } else if (transition === "cancel" || transition === "done" || transition === "failed") {
        await finish(c,run,transition === "cancel" ? "cancelled" : transition);
        continue;
      } else if (!submitted) {
        if (current?.state !== transition) await dataStores.agents(c).query("UPDATE session_run SET state=$2,updated_at=clock_timestamp() WHERE id=$1",[run,transition]);
        continue;
      } else {
        await dataStores.agents(c).query(`UPDATE session_run SET state=CASE WHEN $5::boolean THEN state ELSE 'running' END,current_event=$2,updated_at=clock_timestamp(),
          approvals=approvals+$3,supplements=supplements+$4 WHERE id=$1`,
          [run,boundary ? row.current_event : event,transition === "approval" ? 1 : 0,transition === "supplement" ? 1 : 0,!!boundary]);
        if (transition === "supplement" || transition === "approval") {
          await dataStores.agents(c).query("UPDATE session_run_segment SET events=array_append(events,$2) WHERE run_id=$1 AND ended_at IS NULL",[run,event]);
          return;
        }
        const left=await dataStores.agents(c).query("UPDATE session_run_segment SET ended_at=clock_timestamp() WHERE run_id=$1 AND ended_at IS NULL",[run]);
        if (left.rowCount) measure(run); // 옮기기 전 자리의 원문은 나중에 열지 못할 수 있어 구간이 끝난 때 센다
      }
      if (submitted) {
        const seat = boundary?.attempt ?? attempt;
        // 구판 저장소에서 새 열을 만들기 전에도 종전대로 구간을 남긴다. 공개 시도 번호도 원문은 남기지 않는다.
        const segment = await single(dataStores.agents(c),`INSERT INTO session_run_segment(run_id,n,session_id,harness,node_id,reason,events,started_at)
          VALUES($1,$2,$3,$4,$5,$6,ARRAY[$7]::text[],clock_timestamp())
          RETURNING id,to_jsonb(session_run_segment) ? 'attempt_ref' AS tracks,
            to_jsonb(session_run_segment) ? 'applied_settings' AS saves_settings`,[run,n+1,session,notice.harness,notice.node,
            n === 0 ? (plan?.parentRunId ? "fork" : "start") : transition,event]);
        if(segment?.saves_settings && settings) {
          await dataStores.agents(c).query("UPDATE session_run_segment SET applied_settings=$2::jsonb WHERE id=$1",
            [segment.id,JSON.stringify(settings)]);
        }
        if (seat && segment?.tracks)
          await dataStores.agents(c).query("UPDATE session_run_segment SET attempt_ref=$2 WHERE id=$1",[segment.id,attemptKey(seat)]);
      }
    }
  });
  return received;
}

// 같은 대화 안에서 비동기 보고 순서가 뒤집히지 않게 한다. 다른 워커의 보고는 DB가 직렬화한다.
const pending = new Map<string,Promise<void>>();
export function recordNotice(session: string, action: () => Promise<void>): Promise<void> {
  const k = JSON.stringify([currentWorkspaceId(),session]);
  const next = (pending.get(k) ?? Promise.resolve()).then(action).catch(e => {
    logger.warn({ session, code: (e as { code?: string })?.code }, "대화의 실행 이력을 기록하지 못했습니다.");
  }).finally(() => { if (pending.get(k) === next) pending.delete(k); });
  pending.set(k,next);
  return next;
}
