// 대화 · 실행의 행 — 읽고 쓰기만 한다(#6667). 판정은 plan.ts, 흐름은 runtime.ts.
//  ⚠ 모든 조회는 요청 워크스페이스의 행만 본다(행 보안). 상태를 바꾸는 함수는 lockConversation 을 쥔 트랜잭션 안에서만 부른다.
import { dataStores } from "../db/data-stores.js";
import type pg from "pg";
import { itemsPool, one, q, withTx, type Db } from "../db/client.js";
import type {
  AccountRef, ActorRef, AttachmentRef, Audience, ContextLine, InboundRequest, OutboundEvent, OutboundKind, OutboundPayloads, ReceiveResult, Requester, RunMode, RunPolicy,
} from "./contract.js";
import { CONTRACT_VERSION, sameAudience } from "./contract.js";
import { outId, type PastRun } from "./plan.js";
import { requesterAtAdmission } from "./invocation.js";
import type { Placement, SegmentOutcome } from "./executor.js";
import type { AccountNote } from "../ai-accounts/pick.js";

export type Tx = pg.PoolClient;
export { withTx };

export type RunState = "queued" | "starting" | "running" | "waiting" | "resuming" | "done" | "failed" | "cancelled";
export const actorKey = (a: Pick<ActorRef, "system" | "externalId">): string => `${a.system}:${a.externalId}`;

export interface ConversationRow { id: number; system: string; installation_id: string; conversation_key: string; agent_key: string | null; audience: Audience }
/** 대화의 말이 아니라 맡긴 일이면 그 할 일(contract WorkBrief). */
export interface RunWork { delivery?:import("./contract.js").WorkDelivery; taskId?:number; /** 시작할 때 읽은 과업의 내용(apps/task-results.ts). */ taskBasis?:import("../apps/task-proof.js").TaskBasis; /** #6830 위탁이면 그 접수 기록(org_task)의 번호 — 띄우고 끝맺는 것은 실행 코어가 아니라 delegated-live.ts 가 한다. */ delegated?: number; agentKey: string; routine: string | null; dutyRevision?: string; title: string; text: string; timeoutMin: number | null; feedbackIds?: number[]; /** 답을 부르는 쪽이 직접 전하는 일이면 그 자리를 적은 말(WorkRequest.handed). */ handed?: string }
/** 서버가 원요청에서 파생한 대화 인계. 실행 기록·개인 권한·도구 결과는 대상에게 복사하지 않는다. */
export interface Relay {
  trail: string[];
  pending?: { key: string; name: string; mode: "handoff" | "consult" };
  child?: number;
  returnTo?: number;
  answer?: string;
}
export interface RunRow {
  relay?: Relay | null;
  id: number; conversation_id: number; state: RunState; source_event: string | null; requester: Requester; requester_key: string; requester_member: string | null;
  mode: RunMode; audience: Audience; asked_agent: string | null; prompt: string; attachments: AttachmentRef[]; context: ContextLine[];
  agent: { key: string; name: string; home?: string } | null; identity: RunPolicy["identity"] | null; policy_version: string | null; account: AccountRef | null; visible_to: Audience | null;
  held_text: string | null; result_text: string | null; error_code: string | null; error_message: string | null; cancel_requested_at: Date | null; cancel_by: string | null; approvals: number; last_seq: number;
  created_at: Date; started_at: Date | null; ended_at: Date | null; updated_at: Date; work: RunWork | null;
}
export interface SegmentRow {
  id: number; run_id: number; n: number; why: string; state: "starting" | "running" | "ended"; executor: string; exec_ref: string | null; policy_version: string | null;
  identity: RunPolicy["identity"] | null; tools: string[] | null; resumed_from: string | null; outcome: SegmentOutcome | null; attempts: number; updated_at: Date;
  /** 옮긴 실행의 구간이면 그 자리(#6704). */
  moved: Placement | null;
}
export interface InputRow { id: number; run_id: number; kind: "followup" | "choice" | "approval"; text: string; attachments: AttachmentRef[]; sent_segment: number | null; sent_at: Date | null }
export interface WaitRow {
  id: number; run_id: number; kind: "choice" | "approval"; state: "open" | "deciding" | "answered" | "expired" | "closed"; ask: Record<string, unknown>; approval_id: string | null; answer_by: Date;
}

//  work 는 행을 통째로 옮겨 읽는다 — 배포는 새 게이트웨이를 먼저 띄우고 이관을 맨 끝에 한다. 칸 이름을 바로 쓰면 그 몇 분 동안 모든 대화가 «없는 칸» 으로 멎는다(칸이 없으면 null 이다).
const RUN_COLS = `id, conversation_id, state, source_event, requester, requester_key, requester_member, mode, audience, asked_agent, prompt, attachments, context, agent, identity,
  policy_version, account, visible_to, held_text, result_text, error_code, error_message, cancel_requested_at, cancel_by, approvals, last_seq, created_at, started_at, ended_at, updated_at, to_jsonb(org_agent_run)->'work' AS work, to_jsonb(org_agent_run)->'relay' AS relay`;
const SEG_COLS = `id, run_id, n, why, state, executor, exec_ref, policy_version, identity, tools, resumed_from, outcome, attempts, updated_at, to_jsonb(org_agent_run_segment)->'moved' AS moved`;   // moved 는 새 칸이다 — 이관이 끝나기 전에도 읽힌다
/** 위탁의 실행이 사는 자리의 열쇠(뒤에 접수 번호) — 답할 자리가 없다. */
export const DELEGATED_PLACE = "lively:task:";
/** 위탁의 실행이 아닌 것 — 위탁은 접수 기록으로 센다 · 보인다(runs.ts). work 칸으로 가르지 않는다 — 이관 전에는 없는 칸이고, 행을 통째로 옮겨 읽으면 표를 훑는 조회가 느리다. */
export const NOT_DELEGATED = (row: string): string => `${row}.audience->>'placeKey' NOT LIKE '${DELEGATED_PLACE}%'`;
const num = <T extends Record<string, unknown>>(r: T | undefined, keys: string[]): T | null =>
  r ? { ...r, ...Object.fromEntries(keys.map((k) => [k, r[k] == null ? null : Number(r[k])])) } : null;
const runOf = (r: Record<string, unknown> | undefined): RunRow | null => num(r, ["id", "conversation_id"]) as RunRow | null;
const segOf = (r: Record<string, unknown> | undefined): SegmentRow | null => num(r, ["id", "run_id"]) as SegmentRow | null;
const J = (v: unknown): string => JSON.stringify(v);

/** 표가 아직 없는가 — 새 게이트웨이가 DB 이관보다 먼저 도는 몇 분. 부르는 쪽은 «아직 준비 중» 으로 다룬다. */
export const notMigrated = (e: unknown): boolean => ["42P01", "42703"].includes((e as { code?: string })?.code ?? "");

// ── 받은 이벤트 ──────────────────────────────────────────────────────────────────────────────
/** 이 이벤트를 처음 받았으면 그 행 번호, 이미 받았으면 null. 같은 이벤트가 동시에 오면 뒤의 것은 앞의 것이 커밋할 때까지 기다린다. */
export async function claimInbound(c: Tx, r: { installationId: string; eventId: string; kind: string }): Promise<number | null> {
  const row = await one(dataStores.agents(c), `INSERT INTO org_agent_inbound(installation_id, event_id, kind) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`, [r.installationId, r.eventId, r.kind]);
  return row ? Number(row.id) : null;
}
export async function priorInbound(db: Db, r: { installationId: string; eventId: string }): Promise<{ conversationId: number | null; runId: number | null } | null> {
  const row = await one(db, `SELECT conversation_id, run_id FROM org_agent_inbound WHERE installation_id=$1 AND event_id=$2`, [r.installationId, r.eventId]);
  return row ? { conversationId: row.conversation_id == null ? null : Number(row.conversation_id), runId: row.run_id == null ? null : Number(row.run_id) } : null;
}
export async function finishInbound(c: Tx, id: number, conversationId: number, runId: number | null, result: ReceiveResult): Promise<void> {
  await dataStores.agents(c).query(`UPDATE org_agent_inbound SET conversation_id=$2, run_id=$3, result=$4::jsonb WHERE id=$1`, [id, conversationId, runId, J(result)]);
}
/** 받지 않은 것으로 되돌린다 — 같은 이벤트를 다시 보내면 처음부터 처리한다(판정을 못 물은 승인). */
export async function forgetInbound(id: number, db: Db = itemsPool): Promise<void> { await dataStores.agents(db).query(`DELETE FROM org_agent_inbound WHERE id=$1`, [id]); }
/** 그 사람이 지난 한 시간에 새로 맡긴 일. */
export async function newRunsLastHour(c: Db, key: string): Promise<number> {
  return Number((await one(c, `SELECT count(*)::int AS n FROM org_agent_run WHERE requester_key=$1 AND created_at > now() - interval '1 hour' AND ${NOT_DELEGATED("org_agent_run")}`, [key]))?.n ?? 0);
}
/** 지난 하루에 신호(봇 글)로 깨운 그 에이전트의 일. */
export async function signalsLastDay(c: Db, agentKey: string): Promise<number> {
  return Number((await one(c, `SELECT count(*)::int AS n FROM org_agent_run WHERE work->>'agentKey'=$1 AND requester->>'trigger'='event' AND created_at > now() - interval '1 day'`, [agentKey]))?.n ?? 0);
}
/** 지난 하루에 그 연결에서 구성원으로 확인되지 않은 사람들이 맡긴 일(모두 합해서). */
export async function outsideLastDay(c: Db, installationId: string): Promise<number> {
  return Number((await one(c, `SELECT count(*)::int AS n FROM org_agent_run r JOIN org_agent_conversation v ON v.id=r.conversation_id
    WHERE v.installation_id=$1 AND r.requester->'actor'->>'standing' IN ('external','unknown') AND r.requester->'actor'->>'kind'='person' AND r.created_at > now() - interval '1 day'`, [installationId]))?.n ?? 0);
}

// ── 대화 ──────────────────────────────────────────────────────────────────────────────────
/** 대화를 찾거나 만들고 그 행을 잠근다. 이 잠금이 그 대화의 모든 상태 바꾸기를 한 줄로 세운다. */
export async function openConversation(c: Tx, r: { system: string; installationId: string; conversationKey: string; audience: Audience; kind: InboundRequest["kind"] | "work" }): Promise<ConversationRow> {
  const args = [r.installationId, r.conversationKey];
  await dataStores.agents(c).query(`INSERT INTO org_agent_conversation(system, installation_id, conversation_key, audience) VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING`,
    [r.system, ...args, J(r.audience)]);
  const row = await one(c, `SELECT id, system, installation_id, conversation_key, agent_key, audience FROM org_agent_conversation WHERE installation_id=$1 AND conversation_key=$2 FOR UPDATE`, args);
  //  자리는 글을 받을 때만 고친다 — 버튼은 본인 DM 에서도 눌린다(비공개 물음 · 비공개 승인).
  if (r.kind === "message" || r.kind === "followup") await dataStores.agents(c).query(`UPDATE org_agent_conversation SET audience=$2::jsonb, updated_at=now() WHERE id=$1`, [row.id, J(r.audience)]);
  return num(row, ["id"]) as ConversationRow;
}
export async function lockConversation(c: Tx, id: number): Promise<ConversationRow | null> {
  return num(await one(c, `SELECT id, system, installation_id, conversation_key, agent_key, audience FROM org_agent_conversation WHERE id=$1 FOR UPDATE`, [id]), ["id"]) as ConversationRow | null;
}
export async function getConversation(id: number): Promise<ConversationRow | null> {
  return num(await one(itemsPool, `SELECT id, system, installation_id, conversation_key, agent_key, audience FROM org_agent_conversation WHERE id=$1`, [id]), ["id"]) as ConversationRow | null;
}
export async function findConversation(installationId: string, key: string): Promise<ConversationRow | null> {
  return num(await one(itemsPool, `SELECT id, system, installation_id, conversation_key, agent_key, audience FROM org_agent_conversation WHERE installation_id=$1 AND conversation_key=$2`, [installationId, key]), ["id"]) as ConversationRow | null;
}
export async function pinAgent(c: Tx, conversationId: number, agentKey: string): Promise<void> {
  await dataStores.agents(c).query(`UPDATE org_agent_conversation SET agent_key=$2, updated_at=now() WHERE id=$1`, [conversationId, agentKey]);
}

// ── 실행 ──────────────────────────────────────────────────────────────────────────────────
export interface NewRun {
  conversationId: number; sourceEvent: string | null; requester: Requester; mode: RunMode; audience: Audience; askedAgent: string | null; prompt: string; attachments: AttachmentRef[]; context: ContextLine[];
  work?: RunWork;
}
export async function insertRun(c: Tx, n: NewRun): Promise<RunRow> {
  const a = n.requester.actor;
  //  work 칸은 맡긴 일일 때만 적는다 — 이관 전에도 대화의 말은 그대로 받는다(RUN_COLS 머리말). 맡긴 일은 이관이 끝난 뒤에 시작한다.
  return runOf(await one(dataStores.agents(c),
    `INSERT INTO org_agent_run(conversation_id, source_event, requester, requester_key, requester_member, mode, audience, asked_agent, prompt, attachments, context${n.work ? ", work" : ""})
     VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb,$11::jsonb${n.work ? ",$12::jsonb" : ""}) RETURNING ${RUN_COLS}`,
    [n.conversationId, n.sourceEvent, J(requesterAtAdmission(n.requester,n.sourceEvent)), actorKey(a), a.memberId, n.mode, J(n.audience), n.askedAgent, n.prompt, J(n.attachments), J(n.context), ...(n.work ? [J(n.work)] : [])]))!;
}
/** 실행을 만든 거래에서 대기 중인 호출도 접수한다. 중지가 먼저 기록되면 실행까지 롤백한다. */
export async function acceptSignal(c: Tx, signalId: string, agentKey: string, duty: string | null, runId: string): Promise<boolean> {
  const accepted = await dataStores.agents(c).query(`UPDATE agent_event_queue SET state='accepted',run_id=$4,reason=NULL,
    lease_until=NULL,updated_at=now() WHERE id=$1 AND agent_key=$2 AND duty_key=$3 AND state='starting'
      AND lease_until>clock_timestamp() AND expires_at>clock_timestamp()`, [signalId,agentKey,duty,runId]);
  return accepted.rowCount === 1;
}
/** 그 에이전트의 그 업무에서 끝나지 않은 실행. 트랜잭션이 끝날 때까지 같은 업무를 시작하는 다른 쪽을 세워 둔다(정기 실행과 깨우기가 겹쳐도 하나만). */
export async function openWork(c: Tx, agentKey: string, routine: string): Promise<number | null> {
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('agent-work:' || COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), '-') || ':' || $1 || ':' || $2, 0))`, [agentKey, routine]);
  return currentWork(c,agentKey,routine);
}
export async function currentWork(c:Db,agentKey:string,routine:string):Promise<number|null> {
  const r = await one(c, `SELECT id FROM org_agent_run WHERE ended_at IS NULL AND work->>'agentKey'=$1 AND work->>'routine'=$2 ORDER BY id LIMIT 1`, [agentKey, routine]);
  return r ? Number(r.id) : null;
}
export async function setRelay(c: Tx, id: number, relay: Relay | null) {
  await dataStores.agents(c).query("UPDATE org_agent_run SET relay=$2::jsonb, updated_at=now() WHERE id=$1 AND ended_at IS NULL", [id, relay && J(relay)]);
}
export async function getRun(db: Db, id: number): Promise<RunRow | null> { return runOf(await one(db, `SELECT ${RUN_COLS} FROM org_agent_run WHERE id=$1`, [id])); }
// 본문과 상태의 공개 범위는 다르다. 예약 목록도 실행 목록과 같은 사람에게만 상태를 준다.
const REQUESTED_BY_ME = "COALESCE(requester_member=$1 AND requester->'actor'->>'assurance'='proven', false)";
const SPONSORED_BY_ME = "COALESCE(agent->>'key', asked_agent) IN (SELECT key FROM agent WHERE sponsor_member=$1)";
const VISIBLE_RUN = `${NOT_DELEGATED("org_agent_run")} AND (${REQUESTED_BY_ME} OR $2::boolean OR ${SPONSORED_BY_ME})`;

/** 예약에 기록한 번호만 한 번에 조회한다. 입력·오류·결과 본문은 읽지 않는다. */
export async function seenRoutineStates(memberId: string, admin: boolean, ids: readonly number[]) {
  if (!ids.length) return [];
  return q(itemsPool, `SELECT id,state,cancel_requested_at,work->>'agentKey' AS agent_key,work->>'routine' AS routine
    FROM org_agent_run WHERE ${VISIBLE_RUN} AND id=ANY($3::bigint[]) AND work->>'routine' IS NOT NULL`,
    [memberId,admin,ids]).catch(e=>{ if (notMigrated(e)) return []; throw e; });
}

/**
 * 이 사람이 라이블리에서 볼 수 있는 대화 실행(새것부터). mine = 내용까지 본다: 본인으로 증명된 요청자(이메일만 맞은 사람(matched)의 것은 세지 않는다)이거나, 답할 자리가 없는 업무(정기 업무 · 깨우기 — 답이 실행 기록에만 남는다)의 책임자다. 비공개 채널에 올라간 신호의 답처럼 볼 사람이 따로 있는 것은 책임자에게도 상태까지다.
 *  책임지는 에이전트가 사람과 나눈 대화, 그리고 관리자에게는 상태까지만 보인다(내용은 부르는 쪽이 mine 으로 가른다).
 */
export async function seenRuns(memberId: string, o: { admin: boolean; open: boolean; limit: number; id?: number }): Promise<Array<RunRow & { mine: boolean }>> {
  return (await q(itemsPool,
    `SELECT ${RUN_COLS}, ${REQUESTED_BY_ME}
          OR (mode='autonomous' AND audience->>'placeKey' LIKE 'lively:work:%' AND ${SPONSORED_BY_ME}) AS mine
       FROM org_agent_run WHERE ${VISIBLE_RUN}
         AND ($3::boolean IS FALSE OR ended_at IS NULL) AND ($4::bigint IS NULL OR id=$4) ORDER BY id DESC LIMIT $5`,
    [memberId, o.admin, o.open, o.id ?? null, o.limit]).catch((e) => { if (notMigrated(e)) return []; throw e; })).map((r) => runOf(r) as RunRow & { mine: boolean });
}
/** 그 대화에서 끝나지 않은 실행(먼저 생긴 것부터). */
export async function openRuns(db: Db, conversationId: number): Promise<RunRow[]> {
  return (await q(db, `SELECT ${RUN_COLS} FROM org_agent_run WHERE conversation_id=$1 AND ended_at IS NULL ORDER BY id`, [conversationId])).map((r) => runOf(r)!);
}
export async function setRunState(c: Tx, id: number, state: Exclude<RunState, "done" | "failed" | "cancelled">): Promise<void> {
  await dataStores.agents(c).query(`UPDATE org_agent_run SET state=$2, started_at=CASE WHEN $2='starting' THEN COALESCE(started_at, now()) ELSE started_at END, updated_at=now() WHERE id=$1 AND ended_at IS NULL`, [id, state]);
}
/** 첫 구간이 정한 것을 굳힌다. account 는 한 번 적히면 바뀌지 않는다. */
export async function bindRun(c: Tx, id: number, p: RunPolicy, account: AccountRef): Promise<void> {
  await dataStores.agents(c).query(`UPDATE org_agent_run SET agent=$2::jsonb, identity=$3::jsonb, policy_version=$4, account=COALESCE(account, $5::jsonb), updated_at=now() WHERE id=$1 AND ended_at IS NULL`,
    [id, J({ key: p.agent.key, name: p.agent.name, ...(p.setup ? { home: p.setup.home } : {}) }), J(p.identity), p.version, J(account)]);
}
export async function requestCancel(c: Tx, id: number, by: string): Promise<void> {
  await dataStores.agents(c).query(`UPDATE org_agent_run SET cancel_requested_at=COALESCE(cancel_requested_at, now()), cancel_by=COALESCE(cancel_by, $2), updated_at=now() WHERE id=$1 AND ended_at IS NULL`, [id, by]);
}
export async function holdAnswer(c: Tx, id: number, text: string): Promise<void> { await dataStores.agents(c).query(`UPDATE org_agent_run SET held_text=$2 WHERE id=$1`, [id, text]); }
export async function countApproval(c: Tx, id: number): Promise<void> { await dataStores.agents(c).query(`UPDATE org_agent_run SET approvals=approvals+1 WHERE id=$1`, [id]); }

type EndKind = "completed" | "failed" | "cancelled";
const END_STATE: Readonly<Record<EndKind, RunState>> = { completed: "done", failed: "failed", cancelled: "cancelled" };
/**
 * 실행을 끝낸다 — 열려 있을 때 한 번만. 끝 사건도 같은 문장에서 번호를 받아 함께 적는다. 이미 끝났으면 false(먼저 온 끝이 남는다).
 *  남은 구간 · 질문 · 안 읽힌 말도 닫는다.
 */
export async function endRun<K extends EndKind>(c: Tx, run: RunRow, kind: K, payload: OutboundPayloads[K]): Promise<boolean> {
  const done = kind === "completed" ? (payload as OutboundPayloads["completed"]) : null;
  const bad = kind === "failed" ? (payload as OutboundPayloads["failed"]) : null;
  const r = await one(dataStores.agents(c),
    `UPDATE org_agent_run SET state=$2, result_text=$3, visible_to=$4::jsonb, error_code=$5, error_message=$6, last_seq=last_seq+1, ended_at=now(), updated_at=now()
      WHERE id=$1 AND ended_at IS NULL RETURNING last_seq`,
    [run.id, END_STATE[kind], done?.text ?? null, done ? J(done.visibleTo) : null, bad?.code ?? null, bad?.message ?? null]);
  if (!r) return false;
  await dataStores.agents(c).query(`UPDATE org_agent_wait SET state='closed', updated_at=now() WHERE run_id=$1 AND state IN ('open','deciding')`, [run.id]);
  // 자문은 대화에 게시하지 않는다. 결과 저장과 요청한 실행을 다시 깨우는 일은 같은 트랜잭션이다.
  if (run.relay?.returnTo) {
    const parent = await getRun(c, run.relay.returnTo);
    if (parent?.relay?.child === run.id && parent.state === "waiting" && !parent.ended_at && !parent.cancel_requested_at &&
        parent.conversation_id === run.conversation_id && parent.requester_key === run.requester_key && sameAudience(parent.audience, run.audience)) {
      const answer = done && sameAudience(done.visibleTo, parent.audience)
        ? done.text.slice(0, 12000) : "자문 결과를 받을 수 없었습니다. 성공했다고 말하지 마세요.";
      await setRelay(c, parent.id, { trail: parent.relay.trail, answer });
      await setRunState(c, parent.id, "resuming");
      await emit(c, parent, "progress", { stage: "resuming", text: "답을 정리하고 있어요" });
    }
  } else await putEvent(c, run.conversation_id, run.id, Number(r.last_seq), kind, payload);
  return true;
}

// ── 사건 ──────────────────────────────────────────────────────────────────────────────────
async function putEvent(c: Tx, conversationId: number, runId: number, seq: number, kind: OutboundKind, payload: unknown): Promise<void> {
  //  아직 못 보낸 지난 진행 문구는 버린다 — 번호는 건너뛰어도 된다(contract seq).
  await dataStores.agents(c).query(`UPDATE org_agent_event SET dropped=true WHERE run_id=$1 AND kind='progress' AND delivered_at IS NULL AND NOT dropped`, [runId]);
  await dataStores.agents(c).query(`INSERT INTO org_agent_event(conversation_id, run_id, seq, kind, payload) VALUES ($1,$2,$3,$4,$5::jsonb)`, [conversationId, runId, seq, kind, J(payload)]);
}
/** 끝이 아닌 사건 — 열린 실행에만 적힌다. 끝난 실행이면 아무것도 하지 않는다. */
export async function emit<K extends Exclude<OutboundKind, EndKind>>(c: Tx, run: Pick<RunRow, "id" | "conversation_id" | "relay">, kind: K, payload: OutboundPayloads[K]): Promise<void> {
  const r = await one(dataStores.agents(c), `UPDATE org_agent_run SET last_seq=last_seq+1, updated_at=now() WHERE id=$1 AND ended_at IS NULL RETURNING last_seq`, [run.id]);
  if (r && !run.relay?.returnTo) await putEvent(c, run.conversation_id, run.id, Number(r.last_seq), kind, payload);
}
/** 도는 실행의 행을 잠근다 — 부분 답을 두 박동이 함께 내지 않게. 끝났거나 멈추는 중이면 false. */
export async function lockRunning(c: Tx, runId: number): Promise<boolean> {
  return !!(await one(c, `SELECT id FROM org_agent_run WHERE id=$1 AND ended_at IS NULL AND cancel_requested_at IS NULL FOR UPDATE`, [runId]));
}
/** 이 실행에서 마지막으로 낸 부분 답의 조각. */
export async function lastDelta(c: Tx, runId: number): Promise<{ offset: number; text: string } | null> {
  const r = await one(c, `SELECT payload FROM org_agent_event WHERE run_id=$1 AND kind='text_delta' ORDER BY seq DESC LIMIT 1`, [runId]);
  return r ? r.payload as { offset: number; text: string } : null;
}
const eventOf = (workspaceId: string, r: Record<string, unknown>): OutboundEvent => ({
  v: CONTRACT_VERSION, workspaceId, conversationId: outId("c", Number(r.conversation_id)), runId: outId("r", Number(r.run_id)), seq: Number(r.seq), kind: r.kind, payload: r.payload,
  at: new Date(r.at as string).toISOString(),
}) as OutboundEvent;
export async function eventsAfter(workspaceId: string, runId: number, seq: number): Promise<OutboundEvent[]> {
  return (await q(itemsPool, `SELECT conversation_id, run_id, seq, kind, payload, at FROM org_agent_event WHERE run_id=$1 AND seq>$2 ORDER BY seq LIMIT 500`, [runId, seq])).map((r) => eventOf(workspaceId, r));
}

/** 이 대화의 사건을 내보낼 차례를 쥔다. 다른 쪽이 쥐고 있으면 false. */
export async function takeDelivery(conversationId: number, leaseSec: number): Promise<boolean> {
  return !!(await one(dataStores.agents(itemsPool),
    `UPDATE org_agent_conversation SET deliver_lease = now() + make_interval(secs => $2) WHERE id=$1 AND (deliver_lease IS NULL OR deliver_lease < now()) RETURNING id`, [conversationId, leaseSec]));
}
export async function extendDelivery(conversationId: number, leaseSec: number): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_agent_conversation SET deliver_lease = now() + make_interval(secs => $2) WHERE id=$1`, [conversationId, leaseSec]);
}
export async function dropDelivery(conversationId: number): Promise<void> { await dataStores.agents(itemsPool).query(`UPDATE org_agent_conversation SET deliver_lease=NULL WHERE id=$1`, [conversationId]); }
export interface PendingEvent { rowId: number; event: OutboundEvent; attempts: number; waitMs: number; ageMs: number }
/** 못 보낸 사건 하나(가장 먼저 난 것). 아직 기다릴 때면 waitMs > 0 이다 — 뒤의 사건이 앞지르지 않게 그대로 돌려준다. */
export async function nextPending(workspaceId: string, conversationId: number): Promise<PendingEvent | null> {
  const r = await one(itemsPool,
    `SELECT id, conversation_id, run_id, seq, kind, payload, at, attempts,
            GREATEST(0, EXTRACT(EPOCH FROM (next_try_at - now())) * 1000)::float8 AS wait_ms, (EXTRACT(EPOCH FROM (now() - at)) * 1000)::float8 AS age_ms
       FROM org_agent_event WHERE conversation_id=$1 AND delivered_at IS NULL AND NOT dropped ORDER BY id LIMIT 1`, [conversationId]);
  return r ? { rowId: Number(r.id), event: eventOf(workspaceId, r), attempts: Number(r.attempts), waitMs: Number(r.wait_ms ?? 0), ageMs: Number(r.age_ms) } : null;
}
export async function markDelivered(rowId: number): Promise<void> { await dataStores.agents(itemsPool).query(`UPDATE org_agent_event SET delivered_at=now(), last_error=NULL WHERE id=$1`, [rowId]); }
export async function markDeliveryFailed(rowId: number, error: string, retryMs: number | null): Promise<void> {
  await dataStores.agents(itemsPool).query(
    `UPDATE org_agent_event SET attempts=attempts+1, last_error=$2, dropped=($3::float8 IS NULL), next_try_at=CASE WHEN $3::float8 IS NULL THEN NULL ELSE now() + make_interval(secs => $3::float8 / 1000) END WHERE id=$1`,
    [rowId, error.slice(0, 500), retryMs]);
}

// ── 구간 ──────────────────────────────────────────────────────────────────────────────────
export async function insertSegment(c: Tx, runId: number, why: string, executor: string, leaseSec: number, at: Placement | null = null): Promise<SegmentRow> {
  return segOf(await one(dataStores.agents(c),
    `INSERT INTO org_agent_run_segment(run_id, n, why, executor, attempts, lease_until${at ? ", moved" : ""})
     VALUES ($1, COALESCE((SELECT max(n) FROM org_agent_run_segment WHERE run_id=$1), 0) + 1, $2, $3, 1, now() + make_interval(secs => $4)${at ? ", $5::jsonb" : ""}) RETURNING ${SEG_COLS}`,
    [runId, why, executor, leaseSec, ...(at ? [J(at)] : [])]))!;
}
export async function segmentsOf(db: Db, runId: number): Promise<SegmentRow[]> {
  return (await q(db, `SELECT ${SEG_COLS} FROM org_agent_run_segment WHERE run_id=$1 ORDER BY n`, [runId])).map((r) => segOf(r)!);
}
export async function getSegment(db: Db, id: number): Promise<SegmentRow | null> { return segOf(await one(db, `SELECT ${SEG_COLS} FROM org_agent_run_segment WHERE id=$1`, [id])); }
export async function segmentByRef(executor: string, ref: string): Promise<SegmentRow | null> {
  return segOf(await one(itemsPool, `SELECT ${SEG_COLS} FROM org_agent_run_segment WHERE exec_ref=$2 AND executor=$1 ORDER BY id DESC LIMIT 1`, [executor, ref]));
}
export async function segmentStarted(c: Tx, id: number, ref: string, p: RunPolicy, resumedFrom: string | null): Promise<boolean> {
  return !!(await one(dataStores.agents(c),
    `UPDATE org_agent_run_segment SET state='running', exec_ref=$2, policy_version=$3, identity=$4::jsonb, resumed_from=$5, tools=$6::jsonb, lease_until=NULL, updated_at=now() WHERE id=$1 AND state='starting' RETURNING id`,
    [id, ref, p.version, J(p.identity), resumedFrom, J(p.tools)]));
}
/** 그 구간을 돌린 계정 · 고른 까닭 · 앞에서 넘긴 계정. 칸이 아직 없는 배포 창이면 적지 않는다. */
export async function noteAccount(id: number, note: AccountNote): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_agent_run_segment SET account=$2::jsonb WHERE id=$1`, [id, J(note)]).catch((e) => { if (!notMigrated(e)) throw e; });
}
/** 구간을 닫는다 — 열려 있을 때 한 번만. */
export async function endSegment(c: Tx, id: number, outcome: SegmentOutcome): Promise<boolean> {
  return !!(await one(dataStores.agents(c), `UPDATE org_agent_run_segment SET state='ended', outcome=$2::jsonb, ended_at=now(), lease_until=NULL, updated_at=now() WHERE id=$1 AND state<>'ended' RETURNING id`, [id, J(outcome)]));
}
/** 이 구간의 프록시 토큰을 바꾼다 — 판이 뜰 때마다 새로 굽는다. */
export async function setProxyToken(segmentId: number, hash: string): Promise<boolean> {
  return !!(await one(dataStores.agents(itemsPool), `UPDATE org_agent_run_segment SET proxy_token_hash=$2, updated_at=now() WHERE id=$1 AND state<>'ended' RETURNING id`, [segmentId, hash]));
}
/** 프록시 토큰 → 열린 구간의 실행. 끝난 구간이면 null. */
export async function runByProxyToken(hash: string): Promise<{ runId: number; identity: string | null } | null> {
  const r = await one(itemsPool, `SELECT s.run_id, r.identity->>'memberId' AS m FROM org_agent_run_segment s JOIN org_agent_run r ON r.id=s.run_id WHERE s.proxy_token_hash=$1 AND s.state<>'ended' AND r.ended_at IS NULL`, [hash]);
  return r ? { runId: Number(r.run_id), identity: r.m ?? null } : null;
}
/** 띄우기를 뒤로 미룬다 — retryMs 뒤에 다시 쥘 수 있다. */
export async function postponeSegment(id: number, retryMs: number): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_agent_run_segment SET lease_until=now() + make_interval(secs => $2::float8 / 1000), updated_at=now() WHERE id=$1 AND state='starting'`, [id, retryMs]);
}
/** 띄우다 멈춘 구간을 이어받는다(임대가 지난 것만). 쥔 쪽 하나만 돌려받는다. */
export async function reclaimSegment(id: number, leaseSec: number): Promise<SegmentRow | null> {
  return segOf(await one(dataStores.agents(itemsPool),
    `UPDATE org_agent_run_segment SET attempts=attempts+1, lease_until=now() + make_interval(secs => $2), updated_at=now()
      WHERE id=$1 AND state='starting' AND (lease_until IS NULL OR lease_until < now()) RETURNING ${SEG_COLS}`, [id, leaseSec]));
}

// ── 더 들어갈 말 ───────────────────────────────────────────────────────────────────────────
export async function addInput(c: Tx, runId: number, kind: InputRow["kind"], text: string, attachments: AttachmentRef[] = []): Promise<void> {
  await dataStores.agents(c).query(`INSERT INTO org_agent_run_input(run_id, kind, text, attachments) VALUES ($1,$2,$3,$4::jsonb)`, [runId, kind, text, J(attachments)]);
}
/** 이 실행에 들어온 말 — unreadOnly 면 모델이 아직 안 읽은 것만. */
export async function inputsOf(db: Db, runId: number, unreadOnly: boolean): Promise<InputRow[]> {
  return (await q(db, `SELECT id, run_id, kind, text, attachments, sent_segment, sent_at FROM org_agent_run_input WHERE run_id=$1 AND (NOT $2 OR read_at IS NULL) ORDER BY id`, [runId, unreadOnly]))
    .map((r) => num(r, ["id", "run_id", "sent_segment"]) as unknown as InputRow);
}
/** 이 구간에 아직 안 보낸 말을 보낸 것으로 적고 돌려준다. */
export async function takeInputs(c: Tx, runId: number, segmentId: number): Promise<InputRow[]> {
  return (await q(dataStores.agents(c),
    `UPDATE org_agent_run_input SET sent_segment=$2, sent_at=now() WHERE run_id=$1 AND read_at IS NULL AND sent_segment IS DISTINCT FROM $2
     RETURNING id, run_id, kind, text, attachments, sent_segment, sent_at`, [runId, segmentId]))
    .map((r) => num(r, ["id", "run_id", "sent_segment"]) as unknown as InputRow).sort((a, b) => a.id - b.id);
}
/** 구간의 첫 말에 실은 것 — 보낸 때와 읽은 때를 같게 적는다. 도는 중에 건넨 말과 이것으로 가른다(run-saves 의 저장 지점). */
export async function loadInputs(c: Db, runId: number, segmentId: number, ids: readonly number[]): Promise<void> {
  if (ids.length) await dataStores.agents(c).query(`UPDATE org_agent_run_input SET read_at=now(), sent_at=now(), sent_segment=$3 WHERE run_id=$1 AND id = ANY($2::bigint[]) AND read_at IS NULL`, [runId, ids as number[], segmentId]);
}
export async function markRead(c: Db, runId: number, segmentId: number, ids: readonly number[]): Promise<void> {
  if (ids.length) await dataStores.agents(c).query(`UPDATE org_agent_run_input SET read_at=now(), sent_segment=$3, sent_at=COALESCE(sent_at, now()) WHERE run_id=$1 AND id = ANY($2::bigint[]) AND read_at IS NULL`, [runId, ids as number[], segmentId]);
}

/** 이 구간이 받아 간 말을 못 읽은 것으로 돌려놓는다 — 한 일 없이 끝난 구간을 없던 것으로 치고 다시 할 때. except 는 이어 갈 기록에 이미 든 말이다. */
export async function unreadInputs(c: Tx, runId: number, segmentId: number, except: readonly number[] = []): Promise<void> {
  await dataStores.agents(c).query(`UPDATE org_agent_run_input SET read_at=NULL, sent_segment=NULL, sent_at=NULL WHERE run_id=$1 AND sent_segment=$2 AND NOT id = ANY($3::bigint[])`, [runId, segmentId, except as number[]]);
}

/** 띄웠지만 아무 일도 하지 않은 구간을 닫는다 — 실어 보낸 말은 다음 구간이 다시 싣는다. */
export async function dropSegment(c: Tx, runId: number, segmentId: number): Promise<void> {
  if (await endSegment(c, segmentId, { status: "moved", touched: false })) await unreadInputs(c, runId, segmentId);
}

// ── 기다리는 항목 ──────────────────────────────────────────────────────────────────────────
const waitOf = (r: Record<string, unknown> | undefined): WaitRow | null => num(r, ["id", "run_id"]) as unknown as WaitRow | null;
const WAIT_COLS = `id, run_id, kind, state, ask, approval_id, answer_by`;
export async function insertWait(c: Tx, runId: number, kind: WaitRow["kind"], ask: unknown, approvalId: string | null, answerBy: Date): Promise<WaitRow> {
  return waitOf(await one(dataStores.agents(c), `INSERT INTO org_agent_wait(run_id, kind, ask, approval_id, answer_by) VALUES ($1,$2,$3::jsonb,$4,$5) RETURNING ${WAIT_COLS}`, [runId, kind, J(ask), approvalId, answerBy]))!;
}
export async function getWait(db: Db, id: number): Promise<WaitRow | null> { return waitOf(await one(db, `SELECT ${WAIT_COLS} FROM org_agent_wait WHERE id=$1`, [id])); }
export async function openWait(db: Db, runId: number): Promise<WaitRow | null> {
  return waitOf(await one(db, `SELECT ${WAIT_COLS} FROM org_agent_wait WHERE run_id=$1 AND state IN ('open','deciding') ORDER BY id LIMIT 1`, [runId]));
}
export async function waitByApproval(approvalId: string): Promise<WaitRow | null> {
  return waitOf(await one(itemsPool, `SELECT ${WAIT_COLS} FROM org_agent_wait WHERE kind='approval' AND approval_id=$1 AND state IN ('open','deciding') ORDER BY id DESC LIMIT 1`, [approvalId]));
}
export async function setWait(c: Db, id: number, from: ReadonlyArray<WaitRow["state"]>, to: WaitRow["state"], answer?: { by: string; value: unknown }): Promise<boolean> {
  return !!(await one(dataStores.agents(c), `UPDATE org_agent_wait SET state=$3, answer=COALESCE($4::jsonb, answer), answered_by=COALESCE($5, answered_by), updated_at=now() WHERE id=$1 AND state = ANY($2::text[]) RETURNING id`,
    [id, from as string[], to, answer ? J(answer.value) : null, answer?.by ?? null]));
}

// ── 앞에서 오간 말 ─────────────────────────────────────────────────────────────────────────
/** 같은 담당의 앞 실행. follows = 담당을 지명하지 않은 요청이다. 그사이 기본 담당이 바뀌었어도 이 대화를 기본 담당으로 맡았던 에이전트의 문답은 잇는다.
 *  지명해서 부른 다른 담당의 기록은 잇지 않는다. */
export async function pastRuns(conversationId: number, beforeRunId: number, agentKey: string, follows = false, limit = 20): Promise<PastRun[]> {
  const rows = await q(itemsPool,
    `SELECT requester, concat_ws(E'\\n', '(' || (to_jsonb(org_agent_run)->'work'->>'title') || ')', NULLIF(prompt, '')) AS prompt, result_text, audience, visible_to, mode, ended_at, CASE WHEN agent->>'key'<>$4 THEN agent->>'name' END AS by
       FROM org_agent_run WHERE conversation_id=$1 AND id<$2 AND (agent->>'key'=$4 OR $5 AND agent->>'key' IN
         (SELECT d.agent->>'key' FROM org_agent_run d WHERE d.conversation_id=$1 AND d.id<$2 AND d.asked_agent IS NULL)) AND to_jsonb(org_agent_run)->'relay'->>'returnTo' IS NULL ORDER BY id DESC LIMIT $3`, [conversationId, beforeRunId, limit, agentKey, follows]);
  return rows.reverse().map((r) => ({
    ...(r.by ? { by: String(r.by) } : {}),
    requesterName: String((r.requester as Requester).actor.displayName ?? ""), prompt: String(r.prompt), answer: (r.result_text as string | null) ?? null,
    audience: r.audience as Audience, visibleTo: (r.visible_to as Audience | null) ?? null, mode: r.mode as RunMode, ended: r.ended_at != null,
  }));
}

// ── 정비가 찾는 것 ─────────────────────────────────────────────────────────────────────────
/** 줄 선 · 이어 갈 실행이 있는데 도는 것이 없는 대화. */
export async function stalledConversations(limit = 100): Promise<number[]> {
  return (await q(itemsPool,
    `SELECT DISTINCT r.conversation_id AS id FROM org_agent_run r WHERE r.ended_at IS NULL AND r.state IN ('queued','resuming') AND ${NOT_DELEGATED("r")}
        AND NOT EXISTS (SELECT 1 FROM org_agent_run a WHERE a.conversation_id=r.conversation_id AND a.ended_at IS NULL AND a.state IN ('starting','running')) LIMIT $1`, [limit])).map((r) => Number(r.id));
}
/** 그 실행기의 열린 구간. */
export async function openSegments(executor: string, limit = 200): Promise<SegmentRow[]> {
  return (await q(itemsPool, `SELECT ${SEG_COLS} FROM org_agent_run_segment WHERE state<>'ended' AND executor=$1 ORDER BY id LIMIT $2`, [executor, limit])).map((r) => segOf(r)!);
}
export async function overdueWaits(limit = 100): Promise<WaitRow[]> {
  return (await q(itemsPool, `SELECT ${WAIT_COLS} FROM org_agent_wait WHERE state='open' AND answer_by < now() ORDER BY id LIMIT $1`, [limit])).map((r) => waitOf(r)!);
}
/** 판정을 묻다가 멈춘 승인을 다시 연다. */
export async function reopenStuckDecisions(): Promise<number> {
  return (await dataStores.agents(itemsPool).query(`UPDATE org_agent_wait SET state='open', updated_at=now() WHERE state='deciding' AND updated_at < now() - interval '1 minute'`)).rowCount ?? 0;
}
export async function undeliveredConversations(limit = 100): Promise<number[]> {
  return (await q(itemsPool, `SELECT DISTINCT conversation_id AS id FROM org_agent_event WHERE delivered_at IS NULL AND NOT dropped AND (next_try_at IS NULL OR next_try_at <= now()) LIMIT $1`, [limit])).map((r) => Number(r.id));
}
/** 끝났는데 정책 모듈에 아직 알리지 못한 실행. */
export async function unclosedPolicies(limit = 100): Promise<number[]> {
  return (await q(itemsPool, `SELECT id FROM org_agent_run WHERE ended_at IS NOT NULL AND NOT policy_closed ORDER BY id LIMIT $1`, [limit])).map((r) => Number(r.id));
}
export async function markPolicyClosed(runId: number): Promise<void> { await dataStores.agents(itemsPool).query(`UPDATE org_agent_run SET policy_closed=true WHERE id=$1 AND ended_at IS NOT NULL`, [runId]); }
/** 보낸 사건 · 받은 이벤트 열쇠 · 앱 사이의 부름은 30일. 실행과 답은 대화의 기록이라 남긴다. */
export async function pruneRuntime(days = 30): Promise<number> {
  if (!(await one(itemsPool, `SELECT to_regclass('org_agent_event') AS t`))?.t) return 0;   // 이관 전
  const a = (await dataStores.agents(itemsPool).query(`DELETE FROM org_agent_event WHERE at < now() - make_interval(days => $1)`, [days])).rowCount ?? 0;
  const b = (await dataStores.agents(itemsPool).query(`DELETE FROM org_agent_inbound WHERE received_at < now() - make_interval(days => $1)`, [days])).rowCount ?? 0;
  const c = (await dataStores.apps(itemsPool).query(`DELETE FROM org_app_function_call WHERE created_at < now() - make_interval(days => $1)`, [days]).catch((e) => { if (notMigrated(e)) return { rowCount: 0 }; throw e; })).rowCount ?? 0;
  return a + b + c;
}

/** 시작할 때 읽은 과업의 내용. 이어 가거나 다시 시작해도 처음 값을 지킨다. */
export async function storeTaskBasis(run:number, basis:import("../apps/task-proof.js").TaskBasis) {
  await dataStores.agents(itemsPool).query(`UPDATE org_agent_run SET work=jsonb_set(work,'{taskBasis}',$2::jsonb)
    WHERE id=$1 AND ended_at IS NULL AND work IS NOT NULL AND NOT (work ? 'taskBasis')`, [run,JSON.stringify(basis)]);
}
/** 그 실행이 직접 고친 내용으로 옮긴다. 고치기 전 내용이 시작할 때와 다르면 그대로 둔다. */
export async function moveTaskBasis(run:number, from:string, to:string, db:Db) {
  await dataStores.agents(db).query(`UPDATE org_agent_run SET work=jsonb_set(work,'{taskBasis,content}',to_jsonb($3::text))
    WHERE id=$1 AND ended_at IS NULL AND work->'taskBasis'->>'content'=$2`, [run,from,to]);
}
/** 원래 결과와 같은 실행에 과업 증빙을 붙인다. 중복 정비가 앞선 완료를 검토 상태로 되돌리지 않는다. */
export async function storeTaskProof(run:number, task:number, evidence:import("../apps/task-proof.js").TaskProof, db:Db=itemsPool) {
  const result=await dataStores.agents(db).query(`UPDATE org_agent_run SET work=jsonb_set(work,'{taskProof}',$2::jsonb)
    WHERE id=$1 AND ended_at IS NOT NULL AND work IS NOT NULL
      AND NOT (work ? 'taskProof')`, [run,JSON.stringify({id:task,...evidence})]);
  return result.rowCount===1;
}
