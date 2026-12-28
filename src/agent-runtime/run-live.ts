// #6704. 등록 에이전트의 실행 이동을 실제 게이트웨이에 잇는다: 작업과 그 실행면, 노드 연결, 에이전트의 책임자와 실행 계정.
import type { AgentJobDeps } from "../agent-jobs/service.js";
import { itemsPool, one } from "../db/client.js";
import { logger } from "../log.js";
import { PACK_LOADER, packCode } from "../node/member-files.js";
import { isSelfNode, liveNodes, nodeOnline, nodeRpc, nodeSupports } from "../node/registry.js";
import { jobSeatOf, runSeatOffered } from "../node/guest.js";
import { getNode, listNodes } from "../node/store.js";
import { runChoiceOf } from "../v6/record/run-setup.js";
import { capsOf, computeSpent, nodeFit, room, wake } from "./box-live.js";
import { currentWorkspaceId } from "./ports.js";
import { runDriver } from "./run-driver.js";
import { nodeOf, type RunSeat } from "./run-place.js";
import { leaveAtEnd, leaveNow, openSave, readyAt, runEffect, savePoint, savesFor, startAt, type SaveDeps } from "./run-saves.js";
import type { TransferBackend } from "./transfer-control.js";
import type { Attempt, Candidate, Seat } from "./turn-transfer.js";

const jobs=async()=>(await import("../agent-jobs/live.js")).liveAgentJobDeps();
/** 이 배포의 중앙이 사람 홈 없는 작업을 띄우고 그 대화를 보관하나. 아니면 중앙은 이 실행을 이을 수 없다. */
export async function centralRuns():Promise<boolean> {
  const j=await jobs();
  return j.homeless!==false && await j.available() && (await j.policy()).transcript_keep_days>0;
}
/** 그 컴퓨터에서 이 실행을 돌리면 안 되는 까닭. 띄우기 직전과 같은 판정이다. */
const refusedBy=async(s:RunSeat,node:string)=>(await import("../agent-jobs/live.js")).jobNodeRefusal(s.job,node,s.agent ?? "");
const agentRow=async(agent:string|null)=>agent ? await one(itemsPool,"SELECT run_setup,sponsor_member FROM agent WHERE key=$1",[agent]) : null;
/** 책임자가 그 에이전트의 자리로 정해 둔 컴퓨터. 격리 실행을 준비한 컴퓨터면 그 안이다. 에이전트가 스스로 골라도 되는 유일한 노드다. */
export async function homeNode(agent:string|null):Promise<string|null> {
  const r=await agentRow(agent), node=runChoiceOf(r?.run_setup).node;
  return node && jobSeatOf(await listNodes(),node,r?.sponsor_member ?? null);
}

async function candidates(s:RunSeat,a:Attempt):Promise<Candidate[]> {
  const base={workspace:currentWorkspaceId(),tools:[] as string[],harnesses:["claude"]}, movable=s.tools==="computer" && s.harness==="claude";
  const [ready,spent,here,home,all]=await Promise.all([centralRuns(),computeSpent(),capsOf({kind:"central"}),homeNode(s.agent),listNodes()]), live=new Map(liveNodes().map(n=>[n.id,n]));
  const blocked=!movable ? "harness-unsupported" : !ready ? "no-seat" : spent ? "compute" : undefined;
  const sponsor=(await agentRow(s.agent))?.sponsor_member ?? null, seen=all.filter(n=>!isSelfNode(n.id) && runSeatOffered(n,{sponsor,home,at:[s.node,nodeOf(a.place)]}));
  const nodes=await Promise.all(seen.map(async (n):Promise<Candidate|null>=>{
    if (await refusedBy(s,n.id)) return null;
    const online=live.get(n.id)?.online ?? false, {asleep,why}=nodeFit(n,online,"claude",["exec","runJob"]), shut=!movable ? "harness-unsupported" : why;
    return {...base,...room(shut || asleep ? null : await capsOf({kind:"node",id:n.id})),place:{kind:"node",id:n.id},os:n.platform ?? "linux",online:online || asleep,isolated:n.id===home,
      ...(asleep ? {asleep:true as const} : {}),...(shut ? {blocked:shut} : {})};
  }));
  return [{...base,...room(here),place:{kind:"central"},os:"linux",online:true,isolated:true,...(blocked ? {blocked} : {})},...nodes.filter(n=>!!n)];
}

export const runs=runDriver({
  now:Date.now, online:p=>p.kind==="central" || nodeOnline(p.id), wake, candidates,
  async allowed(s,place,need) {
    if (place.kind==="central") return true;
    const n=await getNode(place.id);
    return !!n && n.enabled!==false && !isSelfNode(n.id) && (need.chosen===true || need.back===true || n.id===await homeNode(s.agent)) && !await refusedBy(s,n.id);
  },
  name:async p=>p.kind==="central" ? "중앙 컴퓨터" : (await getNode(p.id).catch(()=>null))?.name || p.id,
  stopOnNode:(node,q)=>nodeRpc<{state?:string}>(node,"exec",{op:"stop",...q},30_000).then(r=>r.state==="gone" || r.state==="still" ? r.state : "unknown",()=>null),
  kill:async session=>(await jobs()).kill(session),
  async close(job,fresh) {
    const [d,{reapJob}]=await Promise.all([jobs(),import("../agent-jobs/service.js")]);
    const row=await d.store.finishAgentJob(job,{...((await d.store.getAgentJob(job))?.result ? {status:"done"} : {status:"canceled",error:"다른 자리에서 이어 갑니다"}),
      from:fresh ? ["queued","starting"] : ["queued","starting","running"]});
    if (row) d.later(()=>reapJob(row,d),0);
    return !!row;
  },
  carry:async(run,o)=>(await (await import("./live.js")).agentRuntime()).carry(run,o),
  next:async conversation=>(await (await import("./live.js")).agentRuntime()).startNext(conversation),
});

/** 사람 세션과 등록 실행을 한 장부로 옮긴다. 번호로 가른다(box-…, r…, 그 작업 job-…). */
export function eitherBackend(box:TransferBackend,run:TransferBackend):TransferBackend {
  const by=(ref:string)=>/^(?:r[1-9]\d*$|job-)/.test(ref) ? run : box, held=(s:Seat)=>s.id.startsWith("run-") ? run : box;
  return {...box,mayRun:run.mayRun,resolve:ref=>by(ref).resolve(ref),current:a=>by(a.run).current(a),allowed:(a,b,q)=>by(a.run).allowed(a,b,q),seats:a=>by(a.run).seats(a),
    relayAvailable:(a,q)=>by(a.run).relayAvailable(a,q),resizeAvailable:(a,q)=>by(a.run).resizeAvailable(a,q),
    reserve:(a,q)=>by(a.run).reserve(a,q),valid:s=>held(s).valid(s),release:s=>held(s).release(s),checkpoint:(a,m)=>by(a.run).checkpoint(a,m),stop:a=>by(a.run).stop(a),
    start:(m,p)=>by(m.from.run).start(m,p),status:a=>by(a.run).status(a),returned:async m=>await by(m.from.run).returned?.(m) ?? false,
    settle:async m=>by(m.from.run).settle?.(m),startsOnAccept:m=>by(m.from.run).startsOnAccept?.(m) ?? false,unseal:async (m,open)=>by(m.from.run).unseal?.(m,open),unkept:async r=>await by(r).unkept?.(r) ?? false,hopeless:async m=>await by(m.from.run).hopeless?.(m) ?? false,folded:async m=>by(m.from.run).folded?.(m).catch(e=>logger.warn({err:(e as Error).message,move:m.id,run:m.from.run},"접힌 이동을 알리지 못했다")),finished:async (m,text)=>by(m.from.run).finished?.(m,text),
    idle:async a=>await by(a.run).idle?.(a) ?? null,lingers:async a=>by(a.run).lingers?.(a),pendingWork:async (a,l)=>await by(a.run).pendingWork?.(a,l) ?? false,grown:async a=>await by(a.run).grown?.(a) ?? null,preparing:async m=>await by(m.from.run).preparing?.(m) ?? false};
}

// ── 저장 지점 ──
/** 노드에서 도는 실행이고 중앙이 이을 수 있을 때만 둔다. 이을 수 없는 실행을 연결이 끊겼다고 멈추지 않는다. */
const guarded=async(s:RunSeat)=>!!s.node && nodeSupports(s.node,"exec") && await centralRuns() && !await computeSpent();
const watch=async()=>(await import("./execution-watch.js")).runs;
const deps:SaveDeps={pack:async()=>({loader:PACK_LOADER,code:await packCode()}),guarded,
  guard:{hold:async s=>(await watch()).hold(s),begin:async s=>(await watch()).begin(s),free:async s=>(await watch()).free(s),adopt:async s=>(await watch()).adopt(s)}};
const text=(v:unknown,max:number)=>typeof v==="string" && v ? v.slice(0,max) : undefined;
const names=(v:unknown)=>Array.isArray(v) ? v.filter((x):x is string=>typeof x==="string").slice(0,2_000) : [];
const pairs=<T>(v:unknown)=>v && typeof v==="object" && !Array.isArray(v) ? v as Record<string,T> : undefined;
export const runSaves:NonNullable<NonNullable<AgentJobDeps["conversation"]>["saves"]>={
  boot:(session,view)=>savesFor(session,view,deps,true),
  async call(session,kind,b,view) {
    if (kind==="effect") return {...await runEffect(session,b)};
    if (b.step==="ready") return readyAt(session,{ok:b.ok===true,start:b.start===true,code:text(b.code,80),path:text(b.path,400),asides:(Array.isArray(b.asides) ? b.asides as Record<string,unknown>[] : []).slice(0,8)
      .map(a=>({folder:text(a?.folder,200) ?? "",files:names(a?.files),branches:pairs<string|null>(a?.branches),at:pairs<string>(a?.at)})).filter(a=>a.folder && a.files.length)},deps);
    if (b.step==="start") return {...await startAt(session,typeof b.files==="string" && /^[0-9a-f]{64}$/.test(b.files) ? b.files : null,deps)};
    return openSave(session,view);
  },
  point:(session,p,gz,raw)=>savePoint(session,p,gz,raw,deps),
  // 끊길 일이 없는 중앙의 실행은 떠날 때에야 처음 담는다. 담는 글도 그때 준다.
  leave:async(session,view)=>await leaveNow(session) ? {save:await savesFor(session,view,deps) ?? await deps.pack()} : null,
  async end(session,o,view) {
    const step=await leaveAtEnd(session,o);
    return step==="save" ? {status:"save",save:await savesFor(session,view,deps) ?? await deps.pack()} : step ? {status:step} : null;
  },
};
