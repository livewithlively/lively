// 대화용 하네스는 실행기가 될 때만 구간을 남긴다. 정책 실행·위탁은 기존
// org_agent_run과 org_agent_run_segment를 그대로 읽는다. 두 곳에 비용을 쓰지 않는다.
import { createHash, randomUUID } from "node:crypto";
import { itemsPool, withTx, type Db } from "../db/client.js";
import { logger } from "../log.js";
import type { SessionState } from "../sessions/session-state.js";
import { readDefaultAgent } from "../v6/record/default-agent.js";
import { sessionAgentOf, sessionAgentUsable } from "../v6/record/session-agent.js";
import { entrySource, conversationPlan, type ConversationStart } from "./admission.js";
import { PURPOSES, type Purpose } from "./guidance.js";
import { readGuide } from "./guide-store.js";
import type { LaunchPlan, LaunchSource } from "./launch-plan.js";
import { settingsReport } from "./settings-report.js";
import { getStored } from "./session-asset-access.js";
import { currentWorkspaceId } from "./ports.js";
import { transferNotice, turnTransition, type RunningTurn, type TurnNotice } from "./turn-life.js";
import type { Transfer } from "./turn-transfer.js";

const digest = (...v: unknown[]) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const single = async (db: Db, sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];
const eventKey = (id: string, token: string) => digest(currentWorkspaceId(), id, token);
export function eventRef(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(raw) ? raw : undefined;
}

export async function recordEntry(plan: LaunchPlan, parentId?: string | null, appId?: string | null): Promise<void> {
  const { sessionId, identity, source, settings } = plan;
  await itemsPool.query(`INSERT INTO session_entry(session_id,owner,source,purpose,parent_id,parent_run,app_id)
    SELECT $1,$2,$3,$4,p.session_id,p.id,$6 FROM (SELECT 1) foo LEFT JOIN LATERAL
      (SELECT session_id,id FROM session_run WHERE session_id=COALESCE((SELECT origin_id FROM session_entry WHERE session_id=$5 AND owner=$2),$5) AND owner=$2 ORDER BY id DESC LIMIT 1) p ON true
    ON CONFLICT DO NOTHING`, [sessionId, identity.memberId, source, settings.values.purpose, parentId ?? null, appId ?? null]);
}

export async function releaseEntry(session: string, owner: string): Promise<void> {
  await itemsPool.query(`DELETE FROM session_entry WHERE session_id=$1 AND owner=$2
    AND NOT EXISTS (SELECT 1 FROM session_run WHERE session_id=$1)`, [session,owner]);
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

type TurnState = Pick<SessionState, "id"|"owner"|"harness"|"node_id"|"invites"|"project_id"|"kind"|"app_id"|"read_only"|"incognito"|"creation_origin">;
export async function conversationAgent(session: string, member: string): Promise<string | null> {
  const explicit = await sessionAgentOf(session, member);
  const key = explicit ?? (await readDefaultAgent())?.key;
  return key && await sessionAgentUsable(key, member) ? key : null;
}

/** 원문을 입력값으로 받지 않는다. 독립 업무·기존 위탁의 구간을 중복 기록하지 않는다. */
export async function observeInput(st: TurnState, raw: unknown, local = false, attempt?: string): Promise<void> {
  if (st.read_only || st.incognito || st.harness === "shell" || st.kind === "login") return;
  const { id, owner, harness } = st;
  const entry = await single(itemsPool, "SELECT source,parent_run FROM session_entry WHERE session_id=$1 AND owner=$2", [id,owner]);
  if (!entry && st.kind === "task") return;
  const source: LaunchSource = entry?.source ?? entrySource({
    kind: st.kind, appId: st.app_id, projectId: st.project_id, local, viaToken: !!st.creation_origin,
  });
  const [agentKey, guide] = await Promise.all([conversationAgent(id,owner), readGuide()]);
  const event = eventRef(raw) ?? randomUUID();
  const input: ConversationStart = {
    workspaceId: currentWorkspaceId(), member: owner, sessionId: id, eventId: event, source, agentKey,
    harness, node: st.node_id ?? null, appId: st.app_id, guide, revision: guide.revision,
    ...(entry?.parent_run ? { parentRunId: String(entry.parent_run) } : {}),
  };
  const result = conversationPlan(input);
  if (!result.ok) throw new Error("대화의 실행 설정을 확인하지 못했습니다.");
  await applyNotice(id, owner, {
    action: "submit", event, attempt, agent: agentKey, harness, node: st.node_id ?? null,
    audience: audienceOf(st),
  }, result.plan);
}

async function finish(c: Db, id: string, state: string) {
  await c.query(`UPDATE session_run_segment SET ended_at=clock_timestamp() WHERE run_id=$1 AND ended_at IS NULL`,[id]);
  await c.query(`UPDATE session_run SET state=$2,ended_at=clock_timestamp(),updated_at=clock_timestamp()
    WHERE id=$1 AND ended_at IS NULL`,[id,state]);
}

const audienceOf = (st: Pick<SessionState,"owner"|"invites"|"project_id">) =>
  digest(st.owner, [...new Set(st.invites)].sort(), st.project_id);
const lockTurn = async (c: Db, root: string) => {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify(["turn",currentWorkspaceId(),root])]);
};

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
    const run = await single(c,`SELECT id, agent_key, audience,source FROM session_run
      WHERE session_id=$1 AND owner=$2 AND ended_at IS NULL FOR UPDATE`,[root,from.owner]);
    if (audienceOf(from) !== audienceOf(to) || (run && (run.audience !== audienceOf(to) || run.agent_key !== key))) {
      if (run) await finish(c,run.id,"interrupted");
      return false;
    }
    if (from.id === to.id) return !!run;
    if (!old && !run) return false;
    if (await single(c,"SELECT 1 FROM session_run WHERE session_id=$1 LIMIT 1",[to.id])) return false;
    const saved = await single(c,`INSERT INTO session_entry(session_id,owner,source,purpose,parent_id,parent_run,app_id,origin_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(tenant_id,session_id) DO UPDATE SET origin_id=EXCLUDED.origin_id, source=EXCLUDED.source, purpose=EXCLUDED.purpose,
        parent_id=EXCLUDED.parent_id,parent_run=EXCLUDED.parent_run,app_id=EXCLUDED.app_id
      WHERE session_entry.owner=EXCLUDED.owner AND session_entry.continued_by IS NULL
        AND (session_entry.origin_id IS NULL OR session_entry.origin_id=EXCLUDED.origin_id)
      RETURNING session_id`,[to.id,from.owner,old?.source ?? run.source,old?.purpose ?? "conversation",
        old?.parent_id ?? null,old?.parent_run ?? null,to.app_id ?? null,root]);
    if (!saved) return false;
    await c.query(`INSERT INTO session_entry(session_id,owner,source,purpose,continued_by)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,session_id) DO UPDATE SET continued_by=EXCLUDED.continued_by
      WHERE session_entry.owner=EXCLUDED.owner`,[from.id,from.owner,old?.source ?? run.source,old?.purpose ?? "conversation",to.id]);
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
  await applyNotice(toId,to.owner,{action:"retry",event:"restore:"+digest(fromId,toId,to.created),
    harness:to.harness,node:to.node_id ?? null, boundary:{created:Date.now()}});
}

/** 원격 기기와 중앙 간 이동이 확정된 뒤 재전달에 앞서 한번 기록한다. */
export async function observeTransfer(m: Transfer) {
  const notice = transferNotice(m,currentWorkspaceId());
  if (!notice) return;
  await recordNotice(m.from.run,() => applyNotice(m.from.run,m.from.identity,notice));
}

/** 보고가 동시에 도착할 수 있다. 같은 웍스와 세션의 입력·마감 순서만 잠근다.
 * 이벤트 번호는 서버에서 요약해 남긴다. 토큰·프롬프트·수신자 명단은 남기지 않는다. */
export async function applyNotice(session: string, owner: string, notice: TurnNotice, plan?: LaunchPlan): Promise<void> {
  const submitted = notice.action === "submit" || notice.action === "move" || notice.action === "retry";
  if (notice.action === "submit" && (!plan || plan.sessionId !== session || plan.workspaceId !== currentWorkspaceId()
    || plan.identity.memberId !== owner || plan.agentKey !== notice.agent)) throw new Error("다른 실행의 판정입니다.");
  // 세션에서 고른 항목의 출처와 적용 개수만 보존한다. 권한 판정에는 쓰지 않는다.
  const stored = notice.action === "submit" ? await getStored(session) : null;
  await withTx(async c => {
    const entry = await single(c, "SELECT origin_id,continued_by,owner FROM session_entry WHERE session_id=$1",[session]);
    if (entry && (entry.owner !== owner || entry.continued_by)) return;
    const root = entry?.origin_id ?? session;
    await lockTurn(c,root);
    // 잠금을 기다리는 동안 다른 기기에서 복원이 확정됐으면 지난 구간의 보고를 버린다.
    if (await single(c,`SELECT 1 FROM session_entry WHERE session_id=$1
        AND (continued_by IS NOT NULL OR owner<>$2 OR coalesce(origin_id,session_id)<>$3)`,[session,owner,root])) return;
    const event = notice.event ? eventKey(root,notice.event) : undefined;
    const attempt = "attempt" in notice ? eventRef(notice.attempt) : undefined;
    const attemptKey = (id: string) => digest("attempt",currentWorkspaceId(),root,id);
    const row = await single(c,`SELECT r.id,r.agent_key,r.state,r.current_event,r.audience,s.harness,s.node_id,s.n,
        to_jsonb(s)->>'attempt_ref' AS attempt_ref, r.current_event=ANY(s.events) AS input_here,
        floor(extract(epoch FROM s.started_at)*1000) AS started
      FROM session_run r JOIN session_run_segment s ON r.id=s.run_id AND s.ended_at IS NULL
      WHERE r.session_id=$1 AND r.owner=$2 AND r.ended_at IS NULL FOR UPDATE OF r`,[root,owner]);
    const boundary = notice.action === "move" || notice.action === "retry" ? notice.boundary : undefined;
    if (boundary && (!row || Number(row.started) > boundary.created
      || (row.attempt_ref && boundary.before && row.attempt_ref !== attemptKey(boundary.before))
      || ("from" in boundary && row.node_id !== boundary.from))) return;
    const current: RunningTurn | null = row ? {
      event: row.current_event, agent: row.agent_key, state: row.state, node: row.node_id, harness: row.harness, audience: row.audience,
      attempt: row.attempt_ref ?? undefined, inputHere: !!row.input_here,
    } : null;
    if (submitted && await single(c,`SELECT 1 FROM session_run_segment s JOIN session_run r ON r.id=s.run_id
      WHERE r.session_id=$1 AND s.events @> ARRAY[$2]::text[] LIMIT 1`,[root,event])) return;
    const transition = turnTransition(current, { ...notice, event, attempt: attempt && attemptKey(attempt) } as TurnNotice);
    if (transition === "ignore") return;
    let run = row?.id, n = Number(row?.n ?? 0);
    if (transition === "replace" || transition === "start") {
      if (!plan || notice.action !== "submit") return;
      if (row) await finish(c,run,row.state === "finishing" ? "done" : "interrupted");
      const settings = settingsReport(plan);
      if (stored && !stored.ended && stored.memberId === owner && stored.agentKey === plan.agentKey) {
        const {selection,applied} = stored;
        for (const k of ["apps","skills","hooks","commands","subagents","tools"] as const)
          if (selection[k] !== undefined) settings.sources[k]="session";
        settings.applied = {
          apps:applied.apps?.filter(a=>a.state==="connected").length ?? 0,
          skills:applied.active.filter(a=>a.kind==="skill").length,
          hooks:applied.active.filter(a=>a.kind==="hook").length,
          commands:applied.active.filter(a=>a.kind==="command").length,
          subagents:applied.active.filter(a=>a.kind==="subagent").length,
        };
      }
      const fresh = await single(c,`INSERT INTO session_run(session_id,owner,agent_key,source,revision,event_key,current_event,
        audience,parent_run,state,settings) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'running',$10::jsonb) RETURNING id`,
        [root,owner,plan.agentKey,plan.source,plan.revision,plan.eventKey,event,notice.audience,plan.parentRunId,JSON.stringify(settings)]);
      run = fresh.id;
      n = 0;
    } else if (transition === "cancel" || transition === "done" || transition === "failed") {
      await finish(c,run,transition === "cancel" ? "cancelled" : transition);
      return;
    } else if (!submitted) {
      if (current?.state !== transition) await c.query("UPDATE session_run SET state=$2,updated_at=clock_timestamp() WHERE id=$1",[run,transition]);
      return;
    } else {
      await c.query(`UPDATE session_run SET state=CASE WHEN $5::boolean THEN state ELSE 'running' END,current_event=$2,updated_at=clock_timestamp(),
        approvals=approvals+$3,supplements=supplements+$4 WHERE id=$1`,
        [run,boundary ? row.current_event : event,transition === "approval" ? 1 : 0,transition === "supplement" ? 1 : 0,!!boundary]);
      if (transition === "supplement" || transition === "approval") {
        await c.query("UPDATE session_run_segment SET events=array_append(events,$2) WHERE run_id=$1 AND ended_at IS NULL",[run,event]);
        return;
      }
      await c.query("UPDATE session_run_segment SET ended_at=clock_timestamp() WHERE run_id=$1 AND ended_at IS NULL",[run]);
    }
    if (submitted) {
      const seat = boundary?.attempt ?? attempt;
      // 구판 저장소에서 새 열을 만들기 전에도 종전대로 구간을 남긴다. 공개 시도 번호도 원문은 남기지 않는다.
      const segment = await single(c,`INSERT INTO session_run_segment(run_id,n,session_id,harness,node_id,reason,events,started_at)
        VALUES($1,$2,$3,$4,$5,$6,ARRAY[$7]::text[],clock_timestamp())
        RETURNING id,to_jsonb(session_run_segment) ? 'attempt_ref' AS tracks`,[run,n+1,session,notice.harness,notice.node,
          n === 0 ? (plan?.parentRunId ? "fork" : "start") : transition,event]);
      if (seat && segment?.tracks)
        await c.query("UPDATE session_run_segment SET attempt_ref=$2 WHERE id=$1",[segment.id,attemptKey(seat)]);
    }
  });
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
