// #6704. 사람의 컴퓨터에서 도는 시도의 임대와, 턴마다 중앙에 확정한 지점.
//
// 갱신은 그 컴퓨터가 청한다. 청을 보낸 순간부터 LEASE_MS 동안만 쓸 수 있고, 중앙은 청을 받은 순간부터 센다.
// 받은 시각이 늘 더 늦으므로 중앙의 임대가 먼저 끝나는 일은 없다. 중앙이 밀어 주는 방식이면 잠든 사이 쌓인
// 갱신이 깨어난 컴퓨터에 새 임대를 준다.
import { dataStores } from "../db/data-stores.js";
import { one, q, itemsPool, type Db } from "../db/client.js";
import { LEASE_GRACE_MS, LEASE_MS } from "./lease-terms.js";
import type { Attempt, Checkpoint } from "./turn-transfer.js";

export interface LeaseRow {
  run:string; attempt:string; node:string; leaseUntil:number; renewedAt:number; revoked:boolean; expired:boolean; state:Record<string,unknown>;
}
const COLS=`run_ref AS run, attempt, node_id AS node, (extract(epoch FROM lease_until)*1000)::float8 AS lease_until,
  (extract(epoch FROM renewed_at)*1000)::float8 AS renewed_at, revoked_at IS NOT NULL AS revoked, lease_until<=clock_timestamp() AS expired, state`;
const row=(r:Record<string,any>|undefined):LeaseRow|null => r ? {run:r.run,attempt:r.attempt,node:r.node,
  leaseUntil:Math.round(r.lease_until),renewedAt:Math.round(r.renewed_at),revoked:r.revoked,expired:r.expired,state:r.state??{}} : null;

/** 새 시도의 임대를 연다. 같은 실행의 앞선 임대는 거둔 뒤에만 바꿀 수 있고, 한 번 거둔 시도는 다시 열지 못한다. */
export async function grantLease(db:Db,a:Pick<Attempt,"run"|"attempt"|"place">,ms=LEASE_MS,state:Record<string,unknown>={}):Promise<boolean> {
  if (a.place.kind!=="node") return false;
  const v=[a.run,a.attempt,a.place.id,ms,JSON.stringify(state)];
  return !!await one(dataStores.runtime(db),`INSERT INTO org_execution_lease(run_ref,attempt,node_id,lease_until,state)
    VALUES ($1,$2,$3,clock_timestamp()+make_interval(secs=>$4::double precision/1000),$5::jsonb)
    ON CONFLICT DO NOTHING RETURNING id`,v) ||
    !!await one(dataStores.runtime(db),`UPDATE org_execution_lease SET attempt=$2,node_id=$3,revoked_at=NULL,renewed_at=now(),state=$5::jsonb,
      lease_until=clock_timestamp()+make_interval(secs=>$4::double precision/1000)
    WHERE run_ref=$1 AND CASE WHEN attempt=$2 THEN revoked_at IS NULL AND node_id=$3 ELSE revoked_at IS NOT NULL END RETURNING id`,v);
}
/** 그 컴퓨터가 시작하지 않겠다고 답했다. 쓰는 쪽이 없으므로 지운다. 같은 시도로 다시 해 볼 수 있다. */
export const dropLease=(a:Pick<Attempt,"run"|"attempt">,db:Db=itemsPool)=>
  dataStores.runtime(db).query("DELETE FROM org_execution_lease WHERE run_ref=$1 AND attempt=$2 AND revoked_at IS NULL",[a.run,a.attempt]).then(()=>undefined);
/** 그 컴퓨터가 이 시도의 이어받기를 그만두게 했다. 지금 그 컴퓨터가 맡고 있을 때만 없앤다. 없앴으면 참이다. */
export const quitLease=async(node:string,a:{run:string;attempt:string}):Promise<boolean>=>
  !!await one(dataStores.runtime(itemsPool),"DELETE FROM org_execution_lease WHERE run_ref=$1 AND attempt=$2 AND node_id=$3 AND revoked_at IS NULL RETURNING id",[a.run,a.attempt,node]);
/** 노드에 묻는 길(exec). 닿지 못하면 던진다. */
export type AskNode=(node:string,q:Record<string,unknown>)=>Promise<{state?:string;at?:number;ok?:boolean;code?:string;marked?:false}>;
/**
 * 떠 있는 시도에 임대를 맡긴다. 노드는 방금 알려 준 제 시각부터 세고, 중앙은 그 답을 받은 지금부터 센다. 중앙의 임대가 늘 더 늦게 끝난다.
 * null이면 맡았다. 글이면 맡기지 못한 까닭이고, 그 컴퓨터는 연결이 끊겨도 멈추지 않으므로 이어받지 않는다. lost는 답을 잃어 맡았는지 모른다는 뜻이다.
 */
export async function offerLease(a:Pick<Attempt,"run"|"attempt"|"place">,session:string,ask:AskNode,state:Record<string,unknown>={},talk?:Record<string,unknown>|null):Promise<{why:string;lost?:true}|null> {
  if (a.place.kind!=="node") return {why:"central"};
  const ref={session,run:a.run,attempt:a.attempt}, node=a.place.id, lost=(e:unknown)=>({why:"error:"+(e as Error).message.slice(0,80),lost:true as const});
  let clock:Awaited<ReturnType<AskNode>>, got:typeof clock;
  try { clock=await ask(node,{op:"observe",...ref}); } catch (e) { return lost(e); }
  if (clock.state!=="running") return {why:clock.state ?? "unknown"};
  if (!await grantLease(itemsPool,a,LEASE_MS,state)) return {why:"not-granted"};
  try { got=await ask(node,{op:"adopt",...talk,...ref,leased:true,from:clock.at}); } catch (e) { return lost(e); }
  // talk를 주면 사람 세션이다. 기록을 끈 표식을 보았다고 답하지 않는 옛 노드에는 맡기지 않는다. 곧 새 판으로 바뀐다.
  return got.ok!==true ? {why:got.code ?? "refused"} : talk && got.marked!==false ? {why:"old-node"} : null;
}
/**
 * 버리기로 한 목적지. 임대를 거두고, 연 적이 없으면 앞으로도 열지 못하게 지난 임대로 적는다. 시작하라는 말은 임대를 연 다음에만 보내므로
 * 연 적이 없으면 그 컴퓨터는 이 시도를 시작하지 않았다.
 */
export async function banLease(a:Pick<Attempt,"run"|"attempt"|"place">):Promise<void> {
  if (a.place.kind!=="node") return;
  const v=[a.run,a.attempt,a.place.id], past="clock_timestamp()-interval '1 hour'";
  if (await one(dataStores.runtime(itemsPool),`INSERT INTO org_execution_lease(run_ref,attempt,node_id,lease_until,revoked_at) VALUES ($1,$2,$3,${past},now()) ON CONFLICT DO NOTHING RETURNING id`,v)) return;
  await dataStores.runtime(itemsPool).query(`UPDATE org_execution_lease SET revoked_at=now(),attempt=$2,node_id=$3,lease_until=CASE WHEN attempt=$2 THEN lease_until ELSE ${past} END
    WHERE run_ref=$1 AND CASE WHEN attempt=$2 THEN revoked_at IS NULL ELSE revoked_at IS NOT NULL END`,v);
}

/** 그 컴퓨터가 청한 갱신. 거두지 않은 자기 시도만 받는다. 끝난 임대도 거두기 전이면 다시 이어진다. */
export async function renewLeases(node:string,asked:readonly {run:string;attempt:string}[],ms=LEASE_MS) {
  const list=asked.slice(0,256);
  if (!node || !list.length) return new Set<string>();
  // 처음 열 때 넉넉히 준 임대도 첫 갱신부터는 제 길이로 줄인다. 그 컴퓨터의 임대는 청을 보낸 시각부터라 늘 이보다 먼저 끝난다.
  const rows=await q(dataStores.runtime(itemsPool),`UPDATE org_execution_lease l SET renewed_at=now(),
      lease_until=clock_timestamp()+make_interval(secs=>$4::double precision/1000)
    FROM unnest($2::text[],$3::text[]) AS ask(run_ref,attempt)
    WHERE l.node_id=$1 AND l.run_ref=ask.run_ref AND l.attempt=ask.attempt AND l.revoked_at IS NULL RETURNING l.attempt`,
    [node,list.map(x=>x.run),list.map(x=>x.attempt),ms]);
  return new Set(rows.map(r=>String(r.attempt)));
}

/**
 * 원본의 실행권을 거둘 때 같은 트랜잭션에서 임대도 거둔다. onlyExpired면 여유 시간까지 지난 임대만 거둔다.
 * 임대가 없는 자리(중앙)는 거둘 것이 없다. 끊긴 자리의 복구는 임대가 있는 시도에만 허용한다.
 */
export async function revokeLease(db:Db,a:Pick<Attempt,"run"|"attempt"|"place">,onlyExpired=false):Promise<boolean> {
  const done=await one(dataStores.runtime(db),`UPDATE org_execution_lease SET revoked_at=now() WHERE run_ref=$1 AND attempt=$2 AND revoked_at IS NULL
    AND ($3::boolean=false OR lease_until+make_interval(secs=>$4::double precision/1000)<=clock_timestamp()) RETURNING id`,
    [a.run,a.attempt,onlyExpired,LEASE_GRACE_MS]);
  if (done || onlyExpired) return !!done;
  return true;
}

export async function leaseOf(run:string,db:Db=itemsPool):Promise<LeaseRow|null> {
  return row(await one(db,`SELECT ${COLS} FROM org_execution_lease WHERE run_ref=$1`,[run]));
}

/** 거둔 임대가 여유 시간까지 지났나. 그 컴퓨터에 물어보지 못해도 «더는 쓰지 못한다»고 말할 수 있는 유일한 근거다. */
export async function leaseSpent(a:Pick<Attempt,"run"|"attempt">):Promise<boolean> {
  return !!await one(itemsPool,`SELECT 1 FROM org_execution_lease WHERE run_ref=$1 AND attempt=$2 AND revoked_at IS NOT NULL
    AND lease_until+make_interval(secs=>$3::double precision/1000)<=clock_timestamp()`,[a.run,a.attempt,LEASE_GRACE_MS]);
}

/**
 * 여유 시간까지 지났는데 갱신되지 않은 시도. 아직 아무도 거두지 않았다. 쉬던 세션과 확정한 적 없는 세션은 할 일이 생길 때까지 뺀다.
 * 덮어 두고 간 노트북의 세션이 쌓여 방금 끊긴 것을 가리지 않게 한다.
 */
/** 중앙에 로그인이 없어 이어받지 못한 세션을 다시 보는 간격. 사람이 화면에서 중앙을 고르면 기다리지 않는다. */
const LOGIN_LOOK_MS=5*60_000;
export async function overdueLeases(limit=50):Promise<LeaseRow[]> {
  const rows=await q(itemsPool,`SELECT ${COLS} FROM org_execution_lease l WHERE revoked_at IS NULL
    AND lease_until+make_interval(secs=>$1::double precision/1000)<=clock_timestamp()
    AND (COALESCE(state->>'waiting','') NOT IN ('idle','unconfirmed','behind','login') OR state->>'waiting'='idle' AND
      EXISTS(SELECT 1 FROM org_session_outbox o WHERE o.session_id=l.run_ref AND o.status='queued')
      OR state->>'waiting'='unconfirmed' AND state->'confirmHeld'->>'code'='files' AND EXISTS(
        SELECT 1 FROM org_session_outbox o WHERE o.session_id=l.run_ref AND o.status='queued' AND o.kind='prompt'
          AND o.created_at>to_timestamp(COALESCE((state->>'waitingAt')::float8,0)/1000))
      OR state->>'waiting'='login' AND
      (state->>'waitingAt')::float8<extract(epoch FROM clock_timestamp())*1000-$3::float8) ORDER BY lease_until DESC LIMIT $2`,[LEASE_GRACE_MS,limit,LOGIN_LOOK_MS]);
  return rows.map(r=>row(r)!);
}

/** 대기 입력의 created_at, delivered_at과 비교할 시각도 같은 DB에서 얻는다.
 * 게이트웨이 시계로 재면 수 ms 먼저 도착한 입력이 끝난 턴 뒤의 새 요청으로 바뀔 수 있다. */
export async function observedPhaseAt(session:string):Promise<number|null> {
  const row=await one(itemsPool,`SELECT EXTRACT(epoch FROM clock_timestamp())*1000 AS observed
    FROM org_session_state s WHERE id=$1 AND (node_id IS NOT NULL OR
      EXISTS(SELECT 1 FROM org_execution_transfer WHERE run_ref=$1 AND stage='reserved'))`,[session]);
  return row ? Number(row.observed) : null;
}

/** 화면에 보일 상태(왜 기다리는지 등)만 적는다. 실행권 판정에는 쓰지 않는다. */
export async function noteLease(run:string,attempt:string,patch:Record<string,unknown>):Promise<void> {
  await dataStores.runtime(itemsPool).query("UPDATE org_execution_lease SET state=state||$3::jsonb WHERE run_ref=$1 AND attempt=$2",[run,attempt,JSON.stringify(patch)]);
}

export interface Confirmed { id:number; attempt:string; checkpoint:Checkpoint; at:number }
const KEEP=5;
/** 확정 지점을 적는다. 같은 지점을 다시 적으면 시각만 새로 한다. 오래된 지점은 몇 개만 남긴다. at은 지난 때의 지점을 적을 때만 준다. */
export async function saveConfirmed(db:Db,a:Pick<Attempt,"run"|"attempt">,p:Checkpoint,at?:number):Promise<void> {
  const same=await one(dataStores.agents(db),`UPDATE org_execution_confirm SET confirmed_at=now() WHERE id=(SELECT id FROM org_execution_confirm
    WHERE run_ref=$1 ORDER BY id DESC LIMIT 1) AND attempt=$2 AND checkpoint->>'id'=$3 RETURNING id`,[a.run,a.attempt,p.id]);
  if (same) return;
  await dataStores.agents(db).query("INSERT INTO org_execution_confirm(run_ref,attempt,checkpoint,confirmed_at) VALUES ($1,$2,$3::jsonb,COALESCE(to_timestamp($4::double precision/1000),now()))",[a.run,a.attempt,JSON.stringify(p),at??null]);
  await dataStores.agents(db).query(`DELETE FROM org_execution_confirm WHERE run_ref=$1 AND id<=(SELECT id FROM org_execution_confirm
    WHERE run_ref=$1 ORDER BY id DESC OFFSET $2 LIMIT 1)`,[a.run,KEEP]);
}
export async function lastConfirmed(a:Pick<Attempt,"run"|"attempt">,db:Db=itemsPool):Promise<Confirmed|null> {
  const r=await one(db,`SELECT id,attempt,checkpoint,(extract(epoch FROM confirmed_at)*1000)::float8 AS at FROM org_execution_confirm
    WHERE run_ref=$1 AND attempt=$2 ORDER BY id DESC LIMIT 1`,[a.run,a.attempt]);
  return r ? {id:Number(r.id),attempt:String(r.attempt),checkpoint:r.checkpoint as Checkpoint,at:Math.round(Number(r.at))} : null;
}
/** 이동이 근거로 삼은 바로 그 확정 지점. 그 뒤에 새로 확정됐어도 바꾸지 않는다. */
export async function confirmedAt(a:Pick<Attempt,"run"|"attempt">,id:number):Promise<Checkpoint|null> {
  return (await one(itemsPool,"SELECT checkpoint FROM org_execution_confirm WHERE id=$1 AND run_ref=$2 AND attempt=$3",[id,a.run,a.attempt]))?.checkpoint ?? null;
}
