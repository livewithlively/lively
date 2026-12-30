// #6704. 등록 실행이 노드에서 도는 동안의 임대와, 그 컴퓨터가 끊겼을 때 어디서 잇나.
// 판은 첫 지점을 두고 시작해도 된다는 답을 들은 다음에 하네스를 띄운다. 그 답은 그 컴퓨터가 임대를 맡은 다음에 준다. 그래서 하네스가 떴다면 임대가 있거나,
// 이어받지 않기로 정한 실행이다. 답을 주기 전의 임대에는 preparing을 적어 둔다. 그 컴퓨터는 아직 아무것도 시작하지 않았으므로 끊기면 기다리지 않고 잇는다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool, one } from "../db/client.js";
import { logger } from "../log.js";
import { currentTenant } from "../org/tenant-context.js";
import type { Placement } from "./executor.js";
import { dropLease, grantLease, lastConfirmed, leaseOf, noteLease, offerLease, type AskNode } from "./execution-lease.js";
import { LEASE_GRACE_MS, LEASE_MS } from "./lease-terms.js";
import { clearLease, placeOf, runAttempt, runSeat, type RunSeat } from "./run-place.js";
import { carriedPoint } from "./run-saves.js";
import type { Runtime } from "./runtime.js";
import { takeOver, withdraw } from "./transfer-control.js";
import { awayText } from "./transfer-texts.js";
import { lastTransfer } from "./turn-transfer-store.js";

export interface GuardDeps {
  ask:AskNode;
  online(node:string):boolean;
  /** 이 배포의 중앙이 지금 이 실행을 이을 수 있나. */
  central():Promise<boolean>;
  /** 에이전트에 정해 둔 컴퓨터. */
  home(agent:string|null):Promise<string|null>;
  name(node:string):Promise<string>;
  /** 임대가 끝나는 때에 맞춰 이어받게 한다. */
  watch(run:string,ms?:number):void;
  carry:Runtime["carry"];
}
/** 끊긴 구간. agent는 이 실행을 맡은 에이전트의 열쇠다. */
export interface Stranded { id:number; segment:number; moved:Placement|null; agent:string|null }
export type RunGuard=ReturnType<typeof runGuard>;

// waiting이 unconfirmed이면 만료를 보는 정비가 건드리지 않는다(overdueLeases).
const PREPARING={preparing:true,waiting:"unconfirmed"};
const seatOf=(s:RunSeat)=>({run:s.run,attempt:s.attempt,place:placeOf(s.node)});

export function runGuard(d:GuardDeps) {
  /** 이어받지 않는 실행으로 시작한다. 그 사이 중앙이 이어받았으면 false다. */
  async function free(s:RunSeat):Promise<boolean> {
    await dropLease(s);
    const l=await leaseOf(s.run);
    return !(l?.revoked && l.attempt===s.attempt);
  }
  const unguarded=(s:RunSeat,why:string)=>logger.info({run:s.run,session:s.session,node:s.node,why},"실행의 임대를 두지 못했다. 연결이 끊기면 이어받지 않는다");

  // 끝났다는 알림과 정비가 같은 끊김을 함께 볼 수 있다. 따로 판단하면 늦은 쪽은 먼저 온 쪽이 거둔 임대만 보고 이을 수 없다고 답한다.
  const going=new Map<string,Promise<boolean>>();
  function strand(x:Stranded):Promise<boolean> {
    const key=(currentTenant()?.id ?? "")+":"+x.segment, job=going.get(key) ?? stranded(x).finally(()=>going.delete(key));
    going.set(key,job);
    return job;
  }
  async function stranded(x:Stranded):Promise<boolean> {
    const run="r"+x.id, l=await leaseOf(run);
    if (l && !l.revoked && l.state.preparing===true) {
      const from=!!await carriedPoint(l);
      // 늦게 돌아온 판이 시작하지 못하게 먼저 닫는다. 그 사이 답을 듣고 시작했으면 닫히지 않는다.
      const shut=await one(dataStores.runtime(itemsPool),`UPDATE org_execution_lease SET ${from ? "lease_until=clock_timestamp()-make_interval(secs=>$3::double precision/1000)" : "revoked_at=now()"}
        WHERE run_ref=$1 AND attempt=$2 AND revoked_at IS NULL AND state->>'preparing'='true' ${from ? "" : "AND $3::float8>0"} RETURNING id`,[run,l.attempt,LEASE_GRACE_MS+1_000]);
      return !shut ? stranded(x) : from ? await takeOver((await leaseOf(run))!,true)==="started" : anew(x);
    }
    // 임대가 남았으면 끝나기를 기다린다. 그 컴퓨터가 아직 쓰고 있을 수 있다.
    if (l && !l.revoked) return l.expired ? await takeOver(l,true)==="started" : !d.online(l.node);
    // 답을 기다리는 동안 자리만 옮긴 실행이다. 그 자리에서는 뜬 작업이 없어 임대도 없다. 넘겨받은 지점에서 곧바로 잇는다.
    const m=await lastTransfer(run);
    if (m?.stage==="running" && m.to.place.kind==="node" && x.moved?.attempt===m.to.attempt && l?.attempt!==m.to.attempt && !await everRan(x.id,m.to.attempt))
      return await grantLease(itemsPool,m.to,-(LEASE_GRACE_MS+1_000),PREPARING) && stranded(x);
    return !l && !await everRan(x.id) && anew(x);
  }
  /** 이 실행(또는 그 시도)의 판이 뜬 적이 있나. */
  const everRan=async(id:number,attempt:string|null=null)=>!!await one(itemsPool,`SELECT 1 FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment
    WHERE s.run_id=$1 AND j.started_at IS NOT NULL AND ($2::text IS NULL OR to_jsonb(s)->'moved'->>'attempt'=$2) LIMIT 1`,[id,attempt]);
  /** 아직 아무 일도 하지 않은 구간을 중앙에서 처음부터 한다. */
  async function anew(x:Stranded):Promise<boolean> {
    const node=x.moved ? x.moved.node : await d.home(x.agent), m=await lastTransfer("r"+x.id);
    if (!node || !await d.central()) return false;
    if (m?.stage==="reserved") await withdraw(m.from,m);
    const name=await d.name(node);
    await d.carry(x.id,{from:x.segment,outcome:{status:"moved",touched:false},read:[],at:{node:null,lost:true,say:awayText(name)},text:`${name} 컴퓨터가 꺼져 있어 중앙 컴퓨터에서 하고 있어요`});
    return true;
  }

  return {
    /** 판이 떴거나 옮겨 온 파일을 다 받았다. 아직 하네스를 띄우기 전이다. */
    async hold(s:RunSeat):Promise<void> { await clearLease(s.run,s.attempt); await grantLease(itemsPool,seatOf(s),LEASE_MS,PREPARING); },
    /** 첫 지점을 두었다. go면 하네스를 띄워도 되고, again이면 다시 물어야 하며, gone이면 이미 다른 자리에서 잇고 있다. */
    async begin(s:RunSeat):Promise<"go"|"again"|"gone"> {
      const a=await runAttempt(s.session);
      if (a?.attempt!==s.attempt) return "gone";
      await clearLease(s.run,s.attempt);
      const no=await offerLease(a,s.session,d.ask,PREPARING);
      if (no?.lost) {
        // 앱이 꺼져 임대를 맡을 쪽이 없고 판만 남아 묻는 컴퓨터다. 임대가 끝날 만큼 기다려도 붙지 않으면 끊긴 것으로 본다.
        const l=await leaseOf(s.run), asked=Number(l?.state.asked ?? Date.now());
        if (!d.online(s.node!) && Date.now()-asked>=LEASE_MS && await strand({id:s.id,segment:s.segment,moved:s.moved,agent:s.agent})) return "gone";
        await noteLease(s.run,s.attempt,{asked});
        return "again";
      }
      if (no) { unguarded(s,no.why); return await free(s) ? "go" : "gone"; }
      const go=await one(dataStores.runtime(itemsPool),`UPDATE org_execution_lease SET state=state-'preparing'-'waiting'-'asked' WHERE run_ref=$1 AND attempt=$2 AND revoked_at IS NULL AND lease_until>clock_timestamp() RETURNING id`,[s.run,s.attempt]);
      if (go) { d.watch(s.run); return "go"; }
      const l=await leaseOf(s.run);
      return l && !l.revoked && l.attempt===s.attempt ? "again" : "gone";
    },
    free,
    /** 도는 도중에 처음으로 저장했다. 하네스가 이미 떠 있으므로, 맡았다는 답을 듣지 못하면 임대를 두지 않는다. */
    async adopt(s:RunSeat):Promise<void> {
      const a=await runAttempt(s.session), l=await leaseOf(s.run);
      if (a?.attempt!==s.attempt || l?.attempt===s.attempt) return;
      await clearLease(s.run,s.attempt);
      const no=await offerLease(a,s.session,d.ask);
      if (no) { unguarded(s,no.why); await dropLease(s); } else d.watch(s.run);
    },
    /** 구간의 컴퓨터가 끝내 붙지 않거나 답이 끊겼다. 저장해 둔 지점이 있으면 거기서 중앙이 잇고, 아직 시작하지 않은 구간이면 처음부터 중앙에서 한다. */
    strand,
    /** 꺼진 컴퓨터의 실행을 사람이 중앙에서 잇기로 했다. 그 컴퓨터가 아직 쓰고 있을 수 있으면 임대가 끝나는 때에 맞춰 이어받는다. */
    async recover(run:string):Promise<"started"|"soon"|"unconfirmed"|"unavailable"> {
      const [l,s,a]=await Promise.all([leaseOf(run),runSeat(run),runAttempt(run)]);
      if (!s || a?.place.kind!=="node") return "unconfirmed";
      // 답을 기다리는 동안 자리만 옮겼으면 그 자리에는 임대가 없다. 넘겨받은 지점에서 잇는다.
      if (!l || l.revoked || l.attempt!==a.attempt) return await strand({id:s.id,segment:s.segment,moved:{node:a.place.id,attempt:a.attempt},agent:s.agent}) ? "started" : "unconfirmed";
      if (l.state.preparing===true) return await strand({id:s.id,segment:s.segment,moved:s.moved,agent:s.agent}) ? "started" : "unavailable";
      if (!await lastConfirmed(l)) return "unconfirmed";
      if (!l.expired) { d.watch(run,Math.max(0,l.leaseUntil+LEASE_GRACE_MS-Date.now())+500); return "soon"; }
      return await takeOver(l,true)==="started" ? "started" : "unavailable";
    },
  };
}
