// #6686. 이동 계획과 외부에 영향을 주는 동작의 장부. 한 실행의 제출·인계·쓰기 시작은 같은 DB 잠금으로 순서를 정한다.
// 외부 호출 중에는 DB 연결을 잡고 있지 않는다. 프로세스가 중간에 죽어도 이미 점유한 동작은 다시 보내지 않는다.
import { dataStores } from "../db/data-stores.js";
import { isDeepStrictEqual } from "node:util";
import { itemsPool, one, q, withTx, type Db } from "../db/client.js";
import { confirmRunPoint, confirmTurnCheckpoint } from "./transfer-checkpoint.js";
import { lastConfirmed, revokeLease, saveConfirmed, type Confirmed } from "./execution-lease.js";
import { currentWorkspaceId } from "./ports.js";
import { versionOf } from "./transfer-artifacts.js";
import { inId } from "./plan.js";
import { lockConversation, type Tx } from "./store.js";
import { effectKey, safeCheckpoint, samePlace, type Attempt, type Transfer, type TransferHost, type TransferJournal } from "./turn-transfer.js";

function scoped(a: Attempt) {
  return a.workspace === currentWorkspaceId() && [a.attempt, a.run, a.conversation, a.identity, a.account, a.audience, a.harness]
    .every(v => typeof v === "string" && v.length > 0);
}
function extracted(row: Record<string,unknown> | undefined) {
  const m = row?.payload as Transfer | undefined;
  return m && scoped(m.from) && scoped(m.to) ? m : null;
}
async function load(db: Db, id: string) {
  return extracted(await one(db, "SELECT payload FROM org_execution_transfer WHERE move_id=$1", [id]));
}
async function last(db: Db, a: Attempt) {
  return extracted(await one(db, "SELECT payload FROM org_execution_transfer WHERE run_ref=$1 AND (stage<>'aborted' OR payload ? 'checkpoint') ORDER BY id DESC LIMIT 1", [a.run]));
}
export async function transferFor(a: Attempt) {
  if (!scoped(a)) return null;
  const m = extracted(await one(itemsPool,`SELECT payload FROM org_execution_transfer
    WHERE run_ref=$1 AND (from_attempt=$2 OR to_attempt=$2) AND (stage<>'aborted' OR payload ? 'checkpoint')
    ORDER BY id DESC LIMIT 1`,[a.run,a.attempt]));
  return m && (isDeepStrictEqual(m.from,a) || isDeepStrictEqual(m.to,a)) ? m : null;
}
/** 이 가운데 자리를 옮긴 적이 있거나 옮기는 중인 실행. 같은 번호가 두 컴퓨터의 목록에 함께 보일 수 있다. */
export async function movedRuns(runs:readonly string[]):Promise<string[]> {
  if (!runs.length) return [];
  return (await q(itemsPool,"SELECT DISTINCT run_ref FROM org_execution_transfer WHERE run_ref=ANY($1::text[])",[runs])).map(r=>String(r.run_ref));
}
// 사람이 컴퓨터를 고른 순간부터 그 자리를 잡아 장부에 적기까지. 꺼 둔 컴퓨터를 켜면 1분까지 걸린다. 그동안은 이 프로세스만 안다.
const picks=new Map<string,number>(), pickKey=(run:string)=>currentWorkspaceId()+"\0"+run;
export const picking=(run:string)=>picks.has(pickKey(run));
/** 고르는 동안 원본의 입력을 막는다. 돌려준 함수가 푼다. 처음 부를 때만 참이다. */
export function holdPick(run:string):()=>boolean {
  const key=pickKey(run);
  let held=true;
  picks.set(key,(picks.get(key) ?? 0)+1);
  return ()=>{
    if (!held) return false;
    held=false;
    const left=picks.get(key)!-1;
    if (left) picks.set(key,left); else picks.delete(key);
    return true;
  };
}
/** 원본의 입력을 막았거나 자리를 바꾸는 사이인가. 이때 온 말은 줄에 세워 두었다가 도착한 자리에 전한다. 멈춘 판에 넣은 글은 사라진다. */
export const inputClosed=async(run:string)=>picking(run) || !!await one(itemsPool,`SELECT 1 FROM (SELECT stage,note FROM org_execution_transfer WHERE run_ref=$1 ORDER BY id DESC LIMIT 1) m
  WHERE stage IN ('fenced','stopped','starting') OR stage='reserved' AND COALESCE(note->>'sealed','false')='true'`,[run]);
/** 그 실행의 지금 자리를 정하는 마지막 인계. 확정 전에 그만둔 것은 세지 않는다. */
export const lastTransfer=async (run:string,db:Db=itemsPool):Promise<Transfer|null>=>extracted(await one(db,`SELECT payload FROM org_execution_transfer
  WHERE run_ref=$1 AND (stage<>'aborted' OR payload ? 'checkpoint') ORDER BY id DESC LIMIT 1`,[run]));
/** 실행권을 거둔 다음 사람이 닫아 그만둔 이동 뒤에, 다시 연 세션의 시도 번호. 앞 시도는 그 컴퓨터에서 이미 끝내 다시 쓸 수 없다. */
export const reopened=(m:Pick<Transfer,"id">)=>"re-"+m.id;
export type MoveNote=Record<string,any>;
export const moveNote=async (id:string):Promise<MoveNote|null>=>(await one(itemsPool,"SELECT note FROM org_execution_transfer WHERE move_id=$1",[id]))?.note ?? null;
export const noteMove=(id:string,patch:MoveNote)=>dataStores.runtime(itemsPool).query(
  "UPDATE org_execution_transfer SET note=COALESCE(note,'{}'::jsonb)||$2::jsonb WHERE move_id=$1",[id,JSON.stringify(patch)]).then(()=>undefined);
/** 턴이 길어 기다리는 동안 같은 예약의 만료만 늦춘다. */
export async function extendSeat(m:Transfer,seat:Transfer["seat"]):Promise<boolean> {
  if (m.stage!=="reserved" || m.lost || seat.id!==m.seat.id || seat.attempt!==m.seat.attempt || !samePlace(seat.place,m.seat.place) || seat.expiresAt<=m.seat.expiresAt) return false;
  return !!await one(dataStores.runtime(itemsPool),`UPDATE org_execution_transfer SET payload=$1::jsonb,updated_at=now() WHERE move_id=$2 AND stage='reserved' AND payload=$3::jsonb RETURNING id`,
    [JSON.stringify({...m,seat}),m.id,JSON.stringify(m)]);
}
/** 노드에서 떠난 세션. 실행마다 마지막 인계만 본다. 실행권을 거둔 순간부터 그 노드의 것이 아니다. */
export async function departures():Promise<{node:string;run:string}[]> {
  const rows=await q(itemsPool,`SELECT DISTINCT p.payload->'from'->'place'->>'id' AS node, p.run_ref AS run FROM org_execution_transfer p
    JOIN LATERAL (SELECT payload,stage FROM org_execution_transfer WHERE run_ref=p.run_ref AND (stage<>'aborted' OR payload ? 'checkpoint') ORDER BY id DESC LIMIT 1) l ON true
    WHERE p.run_ref LIKE 'box-%' AND p.payload ? 'checkpoint' AND p.payload->'from'->'place'->>'kind'='node'
      AND l.stage<>'aborted' AND NOT (l.stage='running' AND l.payload->'to'->'place'->>'id' IS NOT DISTINCT FROM p.payload->'from'->'place'->>'id')`);
  return rows.map(r=>({node:String(r.node),run:String(r.run)}));
}
export async function pendingTransfers(limit=50): Promise<Transfer[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw Error("invalid-limit");
  // 새 자리로 확정했지만 이어 갈 말을 아직 넣지 못한 이동도 남은 일이다. 그 사이 게이트웨이가 다시 떴을 수 있다.
  const rows = await q(itemsPool, `SELECT payload FROM org_execution_transfer WHERE stage NOT IN ('running','aborted') OR (stage='aborted' AND payload->>'releasePending'='true')
    OR (stage='running' AND run_ref LIKE 'box-%' AND NOT COALESCE(note,'{}'::jsonb) ? 'told' AND updated_at>now()-interval '1 day') ORDER BY updated_at, id LIMIT $1`, [limit]);
  return rows.map(extracted).filter((m): m is Transfer => !!m);
}

async function lock(c: Tx, a: Attempt) {
  if (!scoped(a)) throw Error("foreign-attempt");
  const conv = inId("c",a.conversation);
  // #6667의 취소·추가 입력·종료와 같은 잠금 순서.
  if (conv) await lockConversation(c,conv);
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 6686))", [JSON.stringify([a.workspace,a.run])]);
}

/** 그 시도를 연 이동. 도착이 확정된 것만이다. */
export const arrivedAs = async (a:Pick<Attempt,"run"|"attempt">, db:Db=itemsPool) =>
  extracted(await one(db,`SELECT payload FROM org_execution_transfer WHERE run_ref=$1 AND to_attempt=$2 AND stage='running'`,[a.run,a.attempt]));
/**
 * 사람 세션의 마지막 확정 지점. 옮겨 온 뒤 아직 한 턴도 마치지 못했으면 넘겨받은 그대로가 지점이다. 그 뒤에 받은 말은 모두 다시 전한다.
 * 등록 실행의 지점은 판이 저장한 것뿐이다.
 */
export async function sessionPoint(a:Attempt):Promise<Confirmed|null> {
  const have=await lastConfirmed(a), m=!have && a.run.startsWith("box-") ? await arrivedAs(a) : null;
  if (!m?.checkpoint?.seal || m.lost && typeof m.lost.confirmed!=="number") return have;
  const {id:_id,...fields}={...m.checkpoint,attempt:a.attempt};
  const at=(await one(itemsPool,"SELECT (extract(epoch FROM updated_at)*1000)::float8 AS at FROM org_execution_transfer WHERE move_id=$1",[m.id]))?.at;
  await saveConfirmed(itemsPool,a,{...fields,id:versionOf([a,fields])},Number(at));
  return lastConfirmed(a);
}
async function activeSource(c: Tx, a: Attempt, requireSource: boolean): Promise<boolean> {
  const run = inId("r",a.run), conv = inId("c",a.conversation);
  if (run && conv) {
    const row = await one(c, `SELECT id FROM org_agent_run WHERE id=$1 AND conversation_id=$2
      AND ended_at IS NULL AND cancel_requested_at IS NULL AND identity->>'memberId'=$3 FOR UPDATE`, [run,conv,a.identity]);
    if (!row || !requireSource) return !!row;
    // 목적지로 발급한 물리 시도 번호는 job id와 별개다. 인계된 경우 현재 장부의 시도를 비교한다.
    if (!a.attempt.startsWith("job-")) {
      const inbound = await arrivedAs(a,c);
      return !!inbound && isDeepStrictEqual(inbound.to,a);
    }
    // 판이 뜬 적이 있는 마지막 작업만이다. 옮기기로 하고 그 자리에서 한 번 더 도는 작업은 앞 작업의 시도 번호를 쓴다(run-place의 nextPlace). 사람의 답을 기다리느라 끝난 작업도 다음 작업이 뜨기 전까지는 이 실행의 자리다.
    return !!await one(c, `SELECT s.id FROM org_agent_run_segment s JOIN org_agent_job j ON j.run_segment=s.id
      WHERE s.run_id=$1 AND COALESCE(to_jsonb(s)->'moved'->>'attempt',j.session_id)=$2 AND j.started_at IS NOT NULL AND NOT j.cancel_requested AND NOT EXISTS(SELECT 1 FROM org_agent_run_segment n
        JOIN org_agent_job k ON k.run_segment=n.id WHERE n.run_id=$1 AND n.n>s.n AND k.started_at IS NOT NULL) FOR UPDATE OF s,j`, [run,a.attempt]);
  }
  if (!a.run.startsWith("box-") || a.run !== a.conversation) return false;
  return !!await one(c, `SELECT id FROM org_session_state WHERE id=$1 AND owner=$2 AND harness=$3
    AND superseded_by IS NULL AND exited_at IS NULL AND COALESCE(end_note->>'why','')<>'stop'
    AND ($4::boolean=false OR node_id IS NOT DISTINCT FROM $5) FOR UPDATE`,
    [a.run,a.identity,a.harness,requireSource,a.place.kind==="node" ? a.place.id : null]);
}

async function canWrite(c: Tx, a: Attempt) {
  const m = await last(c,a);
  if (m) {
    if (m.stage === "reserved") return isDeepStrictEqual(a,m.from) && activeSource(c,a,true);
    if (m.stage === "aborted") return a.attempt===reopened(m) && activeSource(c,a,true);
    return m.stage==="running" && isDeepStrictEqual(a,m.to) && activeSource(c,a,false);
  }
  if (a.run.startsWith("box-") && a.attempt!==a.run) return false;
  return activeSource(c,a,true);
}
/** 그 실행의 장부를 잠그고 본다. 같은 트랜잭션에서 이어 적는 동안 실행권이 넘어가지 않는다. */
export async function attemptWrites(c: Tx, a: Attempt) {
  if (!scoped(a)) return false;
  await lock(c,a);
  return canWrite(c,a);
}
export const attemptCanWrite = (a: Attempt) => withTx(c => attemptWrites(c,a));

// 번호는 실제 동작을 계획하는 시점에 코어가 발급한다. 동일 번호의 결과 불명은 자동 재전송 금지다.
export async function claimTransferEffect(a: Attempt, operation: number, proxy?: {session:string; digest:string}): Promise<"blocked"|"claimed"|"done"|"uncertain"> {
  effectKey(a,operation);
  if (!scoped(a)) return "blocked";
  return withTx(async c => {
    await lock(c,a);
    if (!await canWrite(c,a)) return "blocked";
    if (proxy) {
      // 재개한 뒤에도 토큰을 받은 작업 자체가 현재 돌고 있어야 한다.
      const run=inId("r",a.run);
      if (!run || !/^[0-9a-f]{64}$/.test(proxy.digest) || !await one(c,`SELECT j.id FROM org_agent_job j
        JOIN org_agent_run_segment s ON j.run_segment=s.id JOIN org_agent_run r ON s.run_id=r.id
        WHERE j.session_id=$1 AND r.id=$2 AND NOT r.policy_closed AND s.state='running'
          AND s.policy_version=r.policy_version AND s.identity=r.identity AND s.exec_ref=j.id::text
          AND j.status='running' AND NOT j.cancel_requested FOR UPDATE OF s,j`,[proxy.session,run])) return "blocked";
    }
    const digest=proxy?.digest??null;
    // 끊긴 시도가 확정 뒤에 시작한 같은 동작이다. 되감은 대화는 새 번호로 다시 부르므로 번호만으로는 걸러지지 않는다.
    const redo=digest && await one(c,`SELECT done_at FROM org_execution_effect WHERE run_ref=$1 AND intent_hash=$2 AND attempt<>$3
      AND replay_of IS NOT NULL AND settled_at IS NULL ORDER BY op LIMIT 1`,[a.run,digest,a.attempt]);
    if (redo) return redo.done_at ? "done" : "uncertain";
    const row = await one(dataStores.agents(c),`INSERT INTO org_execution_effect(run_ref,op,attempt,intent_hash) VALUES ($1,$2,$3,$4)
      ON CONFLICT DO NOTHING RETURNING id`, [a.run,operation,a.attempt,digest]);
    if (row) return "claimed";
    const previous=await one(c,"SELECT done_at,intent_hash FROM org_execution_effect WHERE run_ref=$1 AND op=$2", [a.run,operation]);
    // 같은 번호를 다른 동작에 붙인 오류는 성공한 재시도로 해석하지 않는다.
    if (!previous || previous.intent_hash!==digest) return "blocked";
    return previous.done_at ? "done" : "uncertain";
  });
}
export async function finishTransferEffect(a: Attempt, operation: number, digest?:string): Promise<boolean> {
  effectKey(a,operation);
  if (!scoped(a)) return false;
  return withTx(async c => {
    await lock(c,a);
    return !!await one(dataStores.agents(c),`UPDATE org_execution_effect SET done_at=COALESCE(done_at,now())
      WHERE run_ref=$1 AND op=$2 AND attempt=$3 AND intent_hash IS NOT DISTINCT FROM $4::text RETURNING id`,[a.run,operation,a.attempt,digest??null]);
  });
}

// ── 사람 세션 ── 하네스가 바깥에 쓰는 도구를 부르기 직전에 번호를 받고, 끝나면 끝을 적는다(kit/hooks/effect-gate.mjs).
export type EffectAnswer = {go:true; ask?:{at:number}} | {go:false; moved:true} | {go:false; done:boolean; label:string|null; at:number}
  | {go:false; alike:{label:string;done:boolean;at:number}[]};
/**
 * 중앙이 이어받은 뒤 같은 동작이 다시 오면 멈춰 세운다. 끊기기 전에 이미 했거나, 했는지 알 수 없는 동작이다.
 * checked는 부른 쪽이 그 사이 다른 도구로 결과를 확인했다는 뜻이다. 그때 그 표시를 거두고 새 동작으로 받는다.
 * 문구나 옵션이 달라졌으면 같은 일인지 여기서는 알 수 없다. 같은 도구(kinds)로 시작한 것이 남아 있으면 처음 한 번 세우고 그것을 보여 준다. 한꺼번에
 * 부른 호출은 함께 세우고(3초), 답을 받지 못해 다시 물은 같은 호출에는 같은 답을 한다(10초).
 * label이 null이면 기록을 남기지 않는 세션이다. 견주기만 하고 새로 적지 않는다.
 */
export async function beginSessionEffect(a:Attempt,e:{call:string;digest:string;label:string|null;kinds?:string[];checked:boolean}):Promise<EffectAnswer> {
  if (!scoped(a)) return {go:false,moved:true};
  return withTx(async c => {
    await lock(c,a);
    if (!await canWrite(c,a)) return {go:false,moved:true};
    const old=await one(c,`SELECT id,done_at IS NOT NULL AS done,asked_at IS NOT NULL AS asked,label,extract(epoch FROM started_at)::float8*1000 AS at FROM org_execution_effect
      WHERE run_ref=$1 AND intent_hash=$2 AND replay_of IS NOT NULL AND settled_at IS NULL ORDER BY op LIMIT 1`,[a.run,e.digest]);
    // 승인 창에서 멈춰 있던 동작은 실행된 적이 없거나 그 컴퓨터에서 사람이 막 승인한 것이다. 사람이 다시 정한다.
    const ask=!!old && !e.checked && old.asked && !old.done;
    if (old && !e.checked && !ask) return {go:false,done:!!old.done,label:old.label||null,at:Math.round(Number(old.at))};
    if (old) await dataStores.agents(c).query("UPDATE org_execution_effect SET settled_at=now() WHERE id=$1",[old.id]);
    else if (e.kinds?.length) {
      const alike=await q(dataStores.agents(c),`UPDATE org_execution_effect SET warned_at=COALESCE(warned_at,now()),warned_call=COALESCE(warned_call,$3) WHERE id IN (
          SELECT id FROM org_execution_effect WHERE run_ref=$1 AND kinds && $2::text[] AND replay_of IS NOT NULL AND settled_at IS NULL
            AND (asked_at IS NULL OR done_at IS NOT NULL) AND started_at>now()-interval '1 day'
            AND (warned_at IS NULL OR warned_at>now()-interval '3 seconds' OR warned_call=$3 AND warned_at>now()-interval '10 seconds') ORDER BY op LIMIT 20)
        RETURNING op,COALESCE(NULLIF(label,''),'이름 없는 동작') AS label,done_at IS NOT NULL AS done,extract(epoch FROM started_at)::float8*1000 AS at`,[a.run,e.kinds,e.call]);
      if (alike.length) return {go:false,alike:alike.sort((x,y)=>Number(x.op)-Number(y.op)).map(r=>({label:String(r.label),done:!!r.done,at:Math.round(Number(r.at))}))};
    }
    // 중앙에서 도는 시도는 끊기지 않는다. 되풀이만 막고 새 번호는 적지 않는다.
    if (e.label!==null && a.place.kind==="node" && !await one(c,"SELECT 1 FROM org_execution_effect WHERE run_ref=$1 AND attempt=$2 AND call_id=$3",[a.run,a.attempt,e.call]))
      await dataStores.agents(c).query(`INSERT INTO org_execution_effect(run_ref,op,attempt,intent_hash,call_id,label,kinds)
        SELECT $1,COALESCE(MAX(op),0)+1,$2,$3,$4,$5,$6 FROM org_execution_effect WHERE run_ref=$1`,[a.run,a.attempt,e.digest,e.call,e.label,e.kinds ?? null]);
    return ask ? {go:true,ask:{at:Math.round(Number(old!.at))}} : {go:true};
  });
}
export const endSessionEffect=(a:Attempt,call:string)=>dataStores.agents(itemsPool).query(
  "UPDATE org_execution_effect SET done_at=now() WHERE run_ref=$1 AND attempt=$2 AND call_id=$3 AND done_at IS NULL",[a.run,a.attempt,call]).then(()=>undefined);
/** 훅이 보낸 도구나 명령의 이름들. */
export const effectKinds=(v:unknown)=>Array.isArray(v) ? v.slice(0,10).map(x=>String(x).slice(0,80)) : [];
/** 하네스가 승인 창을 띄웠다. 어느 호출인지는 알려 주지 않는다. 끝나지 않은 동작이 하나뿐일 때만 그것으로 본다. */
export const askedSessionEffect=(a:Attempt)=>dataStores.agents(itemsPool).query(`UPDATE org_execution_effect SET asked_at=now() WHERE run_ref=$1 AND attempt=$2 AND call_id IS NOT NULL
  AND done_at IS NULL AND 1=(SELECT count(*) FROM org_execution_effect WHERE run_ref=$1 AND attempt=$2 AND call_id IS NOT NULL AND done_at IS NULL)`,[a.run,a.attempt]).then(()=>undefined);
/** 턴이 끝났다. 하네스가 모든 호출의 결과를 받았으므로, 끝을 적지 못한 호출도 결과를 모르는 것이 아니다. */
export const closeTurnEffects=(a:Attempt)=>dataStores.agents(itemsPool).query(
  "UPDATE org_execution_effect SET done_at=now() WHERE run_ref=$1 AND attempt=$2 AND call_id IS NOT NULL AND done_at IS NULL",[a.run,a.attempt]).then(()=>undefined);
/** 사람이 턴을 멈출 때 함께 멈춘 호출이다. 하네스는 그 끝을 훅으로 알리지 않는다. 백그라운드에서 아직 도는 것은 여기에 들지 않는다. */
export const closeCutEffects=(a:Attempt,calls:readonly string[])=>dataStores.agents(itemsPool).query(
  "UPDATE org_execution_effect SET done_at=now() WHERE run_ref=$1 AND attempt=$2 AND call_id=ANY($3::text[]) AND done_at IS NULL",[a.run,a.attempt,calls]).then(()=>undefined);
/** 이어받으며 되감은 동작. 이어 가는 AI와 사람에게 무엇을 확인해야 하는지 알린다. */
export const replayedEffects=async (move:string,limit=20):Promise<{label:string;done:boolean;asked:boolean}[]>=>(await q(itemsPool,
  `SELECT COALESCE(NULLIF(label,''),'이름 없는 동작') AS label,done_at IS NOT NULL AS done,asked_at IS NOT NULL AS asked FROM org_execution_effect WHERE replay_of=$1 AND settled_at IS NULL ORDER BY op LIMIT $2`,[move,limit]))
  .map(r=>({label:String(r.label),done:!!r.done,asked:!!r.asked}));

async function revokeAttempt(c: Tx, a: Attempt) {
  const run = inId("r",a.run);
  // 사람 세션의 구성원 공용 토큰은 다른 세션에서도 쓴다. 그 토큰을 거두지 않는다.
  if (!run) return;
  await dataStores.agents(c).query("UPDATE org_agent_run_segment SET proxy_token_hash=NULL WHERE run_id=$1 AND state<>'ended'",[run]);
  // auth_token은 워크스페이스 공용 표이므로 두 좌표를 함께 비교한다.
  await dataStores.auth(c).query(`UPDATE auth_token SET revoked_at=now() WHERE revoked_at IS NULL
    AND run_ref->>'ws'=$1 AND run_ref->>'run'=$2`, [a.workspace,a.run]);
}

const edges: Record<Transfer["stage"],readonly Transfer["stage"][]> = {
  reserved:["fenced","aborted"], fenced:["stopped"], stopped:["starting","aborted"],
  starting:["running","aborted"], running:[], aborted:[],
};

export function transferJournal(): TransferJournal {
  return {
    load: id => load(itemsPool,id),
    released: markReleased,
    insert: m => withTx(async c => {
      const {from,to} = m;
      if (!scoped(from) || !isDeepStrictEqual({...from,place:to.place,attempt:to.attempt},to) ||
        from.attempt===to.attempt || samePlace(from.place,to.place)!==!!m.request.respec || m.stage!=="reserved" || m.redirected ||
        m.seat.attempt!==to.attempt || !samePlace(m.seat.place,to.place) || m.checkpoint) return false;
      await lock(c,from);
      const existing = await last(c,from);
      if (existing && (existing.stage==="aborted" ? from.attempt!==reopened(existing) : existing.stage!=="running" || !isDeepStrictEqual(existing.to,from))) return false;
      if (!await canWrite(c,from)) return false;
      // 다음 구간이 이미 줄을 섰으면 그 구간이 이 실행의 자리가 된다. 뜬 다음에 거기서 다시 고른다. 끊긴 자리를 잇는 것은 막지 않는다.
      const run=inId("r",from.run);
      if (run && !m.lost && await one(c,`SELECT 1 FROM org_agent_run_segment s LEFT JOIN org_agent_job j ON j.run_segment=s.id WHERE s.run_id=$1 AND s.state<>'ended' AND j.started_at IS NULL LIMIT 1`,[run])) return false;
      // 이미 사용했던 출발 시도 번호(늦은 결과가 남을 수 있음)를 재발급하지 않는다.
      return !!await one(dataStores.runtime(c),`INSERT INTO org_execution_transfer(move_id,run_ref,from_attempt,to_attempt,stage,payload)
        SELECT $1,$2,$3,$4,'reserved',$5::jsonb WHERE clock_timestamp()<to_timestamp($6::double precision / 1000)
          AND NOT EXISTS(SELECT 1 FROM org_execution_transfer WHERE run_ref=$2 AND from_attempt=$4)
        ON CONFLICT DO NOTHING RETURNING id`, [m.id,from.run,from.attempt,to.attempt,JSON.stringify(m),m.seat.expiresAt]);
    }),
    renew: (prev,seat) => withTx(async c => {
      await lock(c,prev.from);
      if (prev.stopping || (prev.stage!=="stopped" && prev.stage!=="starting") || !samePlace(seat.place,prev.to.place) ||
          seat.attempt!==prev.to.attempt || !await activeSource(c,prev.from,false)) return false;
      return !!await one(dataStores.runtime(c),`UPDATE org_execution_transfer SET payload=$1::jsonb, updated_at=now()
        WHERE move_id=$2 AND payload=$3::jsonb AND clock_timestamp()>=to_timestamp($4::double precision/1000)
        AND clock_timestamp()<to_timestamp($5::double precision/1000) RETURNING id`,
        [JSON.stringify({...prev,seat}),prev.id,JSON.stringify(prev),prev.seat.expiresAt,seat.expiresAt]);
    }),
    lose: (prev,lost) => withTx(async c => {
      await lock(c,prev.from);
      if (prev.stage!=="reserved" || !!prev.lost===!!lost || prev.request.respec || !await canWrite(c,prev.from)) return false;
      return !!await one(dataStores.runtime(c),`UPDATE org_execution_transfer SET payload=$1::jsonb,note=COALESCE(note,'{}'::jsonb)||'{"held":null}'::jsonb,updated_at=now()
        WHERE move_id=$2 AND stage='reserved' AND payload=$3::jsonb RETURNING id`,[JSON.stringify({...prev,lost:lost ?? undefined}),prev.id,JSON.stringify(prev)]);
    }),
    redirect: (prev,next) => withTx(async c => {
      const a=prev.from;
      await lock(c,a);
      if (prev.stage!=="stopped" && !(prev.stage==="starting" && prev.stopping)) return false;
      const {to,seat,request,...rest}=next;
      if (!isDeepStrictEqual(rest,{id:next.id,from:a,stage:"stopped",created:next.created,checkpoint:prev.checkpoint,
          redirected:prev.id,...(prev.lost?{lost:prev.lost}:{})}) || next.id===prev.id || request.respec ||
          !isDeepStrictEqual({...a,place:to.place,attempt:to.attempt},to) || !scoped(to) ||
          seat.attempt!==to.attempt || !samePlace(seat.place,to.place)) return false;
      if ((await last(c,a))?.id!==prev.id || !isDeepStrictEqual(await load(c,prev.id),JSON.parse(JSON.stringify(prev)))) return false;
      if (!await activeSource(c,a,false)) return false;
      const closed:Transfer={...prev,stage:"aborted",releasePending:true};
      if (!await one(dataStores.runtime(c),`UPDATE org_execution_transfer SET payload=$1::jsonb,stage='aborted',updated_at=now()
        WHERE move_id=$2 AND stage=$3 RETURNING id`,[JSON.stringify(closed),prev.id,prev.stage])) return false;
      if (await one(dataStores.runtime(c),`INSERT INTO org_execution_transfer(move_id,run_ref,from_attempt,to_attempt,stage,payload)
        SELECT $1,$2,$3,$4,'stopped',$5::jsonb WHERE clock_timestamp()<to_timestamp($6::double precision/1000)
          AND NOT EXISTS(SELECT 1 FROM org_execution_transfer WHERE run_ref=$2 AND (from_attempt=$4 OR to_attempt=$4))
        ON CONFLICT DO NOTHING RETURNING id`,[next.id,a.run,a.attempt,to.attempt,JSON.stringify(next),seat.expiresAt])) return true;
      throw Error("transfer-race");
    }).catch(e => { if ((e as Error).message==="transfer-race") return false; throw e; }),
    replace: (prev,next) => withTx(async c => {
      const a = prev.from;
      await lock(c,a);
      const cancelling = prev.stage==="starting" && !prev.stopping && next.stage==="starting" && next.stopping===true;
      if (!edges[prev.stage]?.includes(next.stage) && !cancelling) return false;
      if (prev.stopping && next.stage!=="aborted") return false;
      const expected = {...prev,stage:next.stage,...(next.stage==="fenced"?{checkpoint:next.checkpoint}:{}),
        ...(cancelling?{stopping:true,...(next.rerouting?{rerouting:true}:{})}:{}),...(next.stage==="aborted" && next.releasePending?{releasePending:true}:{})};
      if (!isDeepStrictEqual(expected,JSON.parse(JSON.stringify(next)))) return false;
      if (!isDeepStrictEqual(await load(c,prev.id),JSON.parse(JSON.stringify(prev)))) return false;
      if (next.stage==="fenced") {
        if (!safeCheckpoint(a,next.checkpoint) || !await activeSource(c,a,true)) return false;
        // 끊긴 자리는 결과를 확인할 수 없는 동작을 남긴다. 복구를 막지 않고, 되감은 턴이 같은 동작을 되풀이하지 못하게 표시한다.
        // 앞선 복구가 되감은 동작은 이미 알렸고 이 시도의 일이 아니다. 그것까지 세면 한 번 복구한 세션은 다시 옮기지 못한다.
        if (!prev.lost && await one(c,"SELECT 1 FROM org_execution_effect WHERE run_ref=$1 AND done_at IS NULL AND replay_of IS NULL LIMIT 1",[a.run])) return false;
        if (!await (inId("r",a.run) ? confirmRunPoint : confirmTurnCheckpoint)(c,prev,next.checkpoint)) return false;
        if (await one(c,"SELECT 1 WHERE clock_timestamp() >= to_timestamp($1::double precision/1000)",[prev.seat.expiresAt])) return false;
        // 임대가 남아 있거나 그 사이 다시 받아 갔으면 저쪽이 아직 쓸 수 있다. 끝난 임대만 거둘 수 있다.
        if (!await revokeLease(c,a,!!prev.lost)) return false;
        if (prev.lost) await dataStores.agents(c).query(`UPDATE org_execution_effect SET replay_of=$2
          WHERE run_ref=$1 AND attempt=$3 AND op>$4 AND replay_of IS NULL`,[a.run,prev.id,a.attempt,next.checkpoint?.seal?.ops??0]);
        await revokeAttempt(c,a);
      }
      if (!cancelling && (next.stage==="starting" || next.stage==="running") && !await activeSource(c,a,false)) return false;
      const changed = await one(dataStores.runtime(c),`UPDATE org_execution_transfer SET payload=$1::jsonb,stage=$2,updated_at=now()
        WHERE move_id=$3 AND stage=$4 AND run_ref=$5 RETURNING id`,[JSON.stringify(next),next.stage,prev.id,prev.stage,a.run]);
      if (!changed) throw Error("transfer-race");
      return true;
    }),
  };
}

// 자리를 반납한 다음에만 대기 표시를 지운다. 반납 응답이 없으면 같은 예약만 다시 회수한다.
async function markReleased(m:Transfer):Promise<void> {
  if (!scoped(m.from)) throw Error("foreign-attempt");
  await dataStores.runtime(itemsPool).query(`UPDATE org_execution_transfer SET payload=payload-'releasePending',updated_at=now()
    WHERE move_id=$1 AND run_ref=$2 AND stage='aborted' AND payload->'seat'->>'id'=$3`,
    [m.id,m.from.run,m.seat.id]);
}

// 최종 결과가 도착했는데 체크포인트가 불완전하면 기존 작업이 완료를 기록한다.
// 새 예약 접수와 인계가 잡는 같은 잠금 안에서 실행권을 확인하고 재예약까지 닫아야 한다.
export async function finishTransferSource(a:Attempt, move:Transfer, host:Pick<TransferHost,"release">):Promise<"source"|"moved"|"retry"> {
  if (!scoped(a) || !isDeepStrictEqual(move.from,a)) return "retry";
  let release:Transfer|null = null;
  try {
    const result = await withTx(async c => {
      await lock(c,a);
      const current = await load(c,move.id);
      if (!current || !isDeepStrictEqual(current.from,a)) return "retry" as const;
      if (current.checkpoint || !["reserved","aborted"].includes(current.stage)) return "moved" as const;
      const active = await last(c,a);
      if (active?.stage==="reserved" && active.id!==move.id) return "retry" as const;
      if (!await canWrite(c,a)) return "retry" as const;
      const next:Transfer={...current,stage:"aborted",
        ...(current.stage==="reserved"?{releasePending:true}:{})};
      if (!await one(dataStores.runtime(c),`UPDATE org_execution_transfer SET payload=$1::jsonb,stage='aborted',updated_at=now()
        WHERE move_id=$2 AND run_ref=$3 AND payload=$4::jsonb RETURNING id`,
        [JSON.stringify(next),move.id,a.run,JSON.stringify(current)])) return "retry" as const;
      if (next.releasePending) release=next;
      return "source" as const;
    });
    if (release) {
      const aborted=release as Transfer;
      try { await host.release(aborted.seat); await markReleased(aborted); }
      catch { /* 이미 철회된 예약이다. 완료 저장을 막지 않고 pendingTransfers에서 다시 반납한다. */ }
    }
    return result;
  } catch { return "retry"; }
}
