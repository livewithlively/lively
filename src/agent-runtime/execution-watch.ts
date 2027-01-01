// #6704. 사람 세션의 이동과 복구를 게이트웨이의 사건에 잇는다: 훅의 턴 단계, 노드의 임대, 정비, 끊긴 세션에 건 말.
import { dataStores } from "../db/data-stores.js";
import { itemsPool, one, q } from "../db/client.js";
import { logger } from "../log.js";
import { getNode } from "../node/store.js";
import { isGuestNode, listCentralSessions, memberNode, nodeOnline, nodeRpc, nodeSessionGone, nodeSessionRow, nodeSettling, nodeSupports, onNodeLease, onStopKey } from "../node/registry.js";
import { redactString } from "../org/ingest/redact.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { CAPTURE_HOOK } from "../sessions/session-log-gate.js";
import { getSessionState } from "../sessions/session-state.js";
import { boxes, boxRow, capsOf, centralLogin, computeSpent, deliverQueued, discarded, grownSpec, picked, quieted, resting } from "./box-live.js";
import type { SessionInfo } from "../terminal/catalog.js";
import { isPhaseFresh, parseReportedPhase } from "../terminal/phase.js";
import { getOpt, sessionGoneVerdict } from "../terminal/tmux-exec.js";
import { portableTransferBackend } from "./portable-transfer.js";
import { dropLease, leaseOf, noteLease, observedPhaseAt, offerLease, quitLease, renewLeases, revokeLease, type AskNode, type LeaseRow } from "./execution-lease.js";
import { LEASE_GRACE_MS, LEASE_MS } from "./lease-terms.js";
import { forgetOldFiles } from "./transfer-files.js";
import { bindResourceHandoff } from "../capabilities/session-resources.js";
import { runGuard } from "./run-guard.js";
import { centralRuns, eitherBackend, homeNode, runs as runBackend } from "./run-live.js";
import { behind, bindTransferBackend, knewCut, lookAgain, placesFor, requestRespec, takeOver, takeOverOverdue, transferAtBoundary, type TransferBackend } from "./transfer-control.js";
import { askedSessionEffect, attemptCanWrite, beginSessionEffect, closeCutEffects, closeTurnEffects, effectKinds, endSessionEffect, holdPick, inputClosed, lastTransfer, picking, sessionPoint, type EffectAnswer } from "./turn-transfer-store.js";
import type { Pause } from "./box-driver.js";
import type { StopMark } from "./transfer-artifacts.js";
import { REOPENED } from "./transfer-texts.js";
import { canTryTalk } from "./transfer-checkpoint.js";
import type { LeaseSeat } from "../node/protocol.js";
import type { Attempt } from "./turn-transfer.js";
import { closeEnded, closeSilent, closeTurns, closeUnheard, openTurns } from "./session-ledger.js";
import { currentWorkspaceId } from "./ports.js";

let bound=false;
export function bindExecution():void {
  if (bound) return;
  bound=true;
  const backend:TransferBackend={...eitherBackend({...portableTransferBackend(boxes),idle:isIdle,lingers,pendingWork,grown:grownSpec},runBackend),
    later(run,ms) {
      const tenant=currentTenant();
      const go=()=>void run().catch(e=>logger.warn({err:(e as Error).message},"세션 이동을 정비로 미룬다"));
      setTimeout(()=>tenant ? withTenant(tenant,go) : go(),ms).unref();
    },
    resting,discarded,picked,online:p=>p.kind==="node" && nodeOnline(p.id),settling:p=>p.kind==="node" && nodeSettling(p.id),
    placeName:async p=>p.kind==="central" ? "중앙 컴퓨터" : (await getNode(p.id).catch(()=>null))?.name || p.id};
  bindTransferBackend(()=>backend);
  onNodeLease(answerLeases);
  onStopKey(session=>void stopPressed(session).catch(e=>logger.warn({session,err:(e as Error).message},"사람이 멈췄는지 확인하지 못했다")));
  bindResourceHandoff({
    // 상한을 거는 자리에서만 뜻이 있다. 하네스가 바로 뜨는 자리는 이미 컴퓨터의 자원을 다 쓸 수 있다. 바쁜 자리가 제때 답하지 못했으면 예약이 정한다.
    async respec(seat,user,need) {
      const a=await boxes.resolve(seat.session), c=a && await capsOf(a.place);
      if (!a || c && !c.features.includes("end")) return {status:"unsupported"};
      const me=user.userId||user.email||"", ask=()=>requestRespec(seat.session,undefined,me,need);
      return need.chosen ? whilePicking(seat.session,me,ask) : ask();
    },
    places:(seat,user,need)=>placesFor(seat.session,user.userId||user.email||"",need),
  });
}

/** 옮기는 사이인가, 임대를 가지고 도는 노드가 있나. 둘 다 아니면(중앙, 이 기능 전에 뜬 노드 세션, 쉬느라 꺼 둔 게스트) null이고, 평소대로 되살린다. */
export async function trackedAt(session:string):Promise<"moving"|{node:string}|null> {
  if (!session.startsWith("box-")) return null;
  const [moving,l]=await Promise.all([inputClosed(session),leaseOf(session)]);
  return moving ? "moving" : l && !l.revoked && !await resting({kind:"node",id:l.node}) ? {node:l.node} : null;
}

/**
 * 사람이 컴퓨터를 고른 순간부터 옛 자리의 입력을 막고 work를 한다. 자리를 잡아 장부에 적기까지 몇 초, 꺼 둔 컴퓨터를 켜면 1분이 걸린다. 그사이 온 말이
 * 옛 자리에서 돌면 그 턴이 끝날 때까지 옮기지 못한다. 답하는 중인 세션이면 곧바로 풀어 하던 자리로 보낸다. 자리를 잡으면 장부가 이어서 막는다.
 */
export async function whilePicking<T>(session:string,owner:string,work:()=>Promise<T>):Promise<T> {
  if (!session.startsWith("box-") || (await boxRow(session))?.owner!==owner) return work();
  const free=holdPick(session), open=async()=>{
    if (!free() || await inputClosed(session)) return;
    await deliverQueued(session,(await boxes.attemptOf(session))?.place ?? {kind:"central"});
  };
  const failed=(e:Error)=>logger.warn({session,err:e.message},"고르는 동안 기다리던 말을 바로 전하지 못했다. 정비가 다시 한다");
  const look=(async()=>{
    const a=await boxes.resolve(session);
    if (a?.place.kind==="node" && !nodeOnline(a.place.id)) return; // 끊긴 컴퓨터로는 풀어도 전할 수 없다. 풀면 그 말이 고른 자리보다 먼저 중앙을 잡는다.
    const now=a && await lately(a);
    if (!a || !(now?.settled || now?.ended && serving.has(session) || await gone(a) || await cutShort(a))) await open();
  })().catch(failed);
  try { return await work(); } finally { await look; await open().catch(failed); }
}

/**
 * 옮긴 적이 있는 세션이 지금 도는 노드. 중앙이면 빈 글이고, 옮긴 적이 없으면 null이다. 그 자리에서 다시 열어 도는 세션도 같다(reopen-in-place). 안내를
 * 전하다 실패하면 맡긴 임대가 없어, 남은 말을 그 컴퓨터로 보낼 근거가 이것뿐이다.
 */
export async function movedTo(session:string):Promise<string|null> {
  if (!session.startsWith("box-")) return null;
  const r=await one(itemsPool,`SELECT node_id FROM org_session_state WHERE id=$1 AND (EXISTS(SELECT 1 FROM org_execution_transfer WHERE run_ref=$1 AND stage='running')
    OR exited_at IS NULL AND end_note->>'why' IS NULL AND EXISTS(SELECT 1 FROM org_session_outbox WHERE session_id=$1 AND starts_with(text,$2)))`,[session,REOPENED]);
  return r ? r.node_id ?? "" : null;
}

// ── 임대 ──
const ask:AskNode=(node,q)=>nodeRpc(node,"exec",q);
const takeovers=new Map<string,ReturnType<typeof setTimeout>>();
// 정비는 요청이 있을 때 돈다. 아무도 보고 있지 않아도 제때 이어받도록, 갱신할 때마다 만료 직후를 맞춰 둔다.
function watch(run:string,ms=LEASE_MS+LEASE_GRACE_MS+1_000) {
  const tenant=currentTenant(), key=(tenant?.id??"")+"\0"+run;
  clearTimeout(takeovers.get(key));
  const look=async()=>{
    const l=await leaseOf(run);
    if (!l || l.revoked) return;
    const left=l.leaseUntil+LEASE_GRACE_MS-Date.now();
    if (left>0) return watch(run,left+1_000);
    await takeOver(l);
  };
  const t=setTimeout(()=>{
    takeovers.delete(key);
    const go=()=>void look().catch(e=>logger.warn({session:run,err:(e as Error).message},"끊긴 세션의 이어받기를 정비로 미룬다"));
    tenant ? withTenant(tenant,go) : go();
  },ms);
  t.unref?.();
  takeovers.set(key,t);
}
async function answerLeases(node:string,asked:LeaseSeat[]) {
  // 사람이 그 컴퓨터에서 이 대화의 기록을 껐다. 이어받을 대상에서 빼고 하던 대로 두게 한다. 옮기는 중이면 재는 쪽이 멈춘다.
  // 그사이 다른 자리가 맡았으면 평소처럼 끝내게 한다. 풀어 주면 같은 대화가 두 곳에서 돈다.
  const off:typeof asked=[];
  for (const s of asked) if (s.off && await quitLease(node,s)) off.push(s);
  for (const s of asked) if (s.blind && !telling.has(s.run)) {
    telling.add(s.run);
    void tellAgain(s).catch(()=>undefined).finally(()=>telling.delete(s.run));
  }
  const seats=asked.filter(s=>!off.includes(s)), ok=await renewLeases(node,seats), gone:string[]=[], free:string[]=off.map(s=>s.attempt);
  // 떠나기로 한 시도다. 재려고 멈춘 것을 풀면 원본에서 새 일이 시작되고, 그 일은 옮긴 자리에 없다.
  const hold=(await q(itemsPool,"SELECT DISTINCT from_attempt FROM org_execution_transfer WHERE from_attempt=ANY($1::text[]) AND stage='reserved'",[seats.map(s=>s.attempt)])).map(r=>String(r.from_attempt));
  for (const s of seats) {
    if (ok.has(s.attempt)) { watch(s.run); continue; }
    const l=await leaseOf(s.run);
    if (l && (l.revoked || l.attempt!==s.attempt || l.node!==node)) { gone.push(s.attempt); continue; }
    if (l) continue; // 방금 바뀌었다. 다음 청에 다시 본다.
    // 임대 없이 옮기려고 멈춘 시도거나, 임대를 붙이다 응답을 잃은 시도다. 장부가 말하는 지금의 시도와 견준다.
    // 기록을 남기지 않는 세션이어도 견준다. 모른다고 풀어 주면 예전에 떠난 컴퓨터가 같은 대화를 다시 돌린다.
    const a=await (s.run.startsWith("box-") ? boxes.attemptOf(s.run) : runBackend.resolve(s.run));
    if (a && (a.attempt!==s.attempt || a.place.kind!=="node" || a.place.id!==node || !await attemptCanWrite(a))) gone.push(s.attempt);
    else if (!hold.includes(s.attempt)) free.push(s.attempt);
  }
  return {ok:[...ok],gone,free,hold};
}

/**
 * 평소에도 임대를 두는 세션인가. 프로젝트 폴더의 세션이고 그 사람이 중앙에도 AI 로그인을 해 두었을 때다. 다른 폴더의 파일은 그 컴퓨터에만
 * 있고, 로그인이 없으면 중앙이 답하지 못한다. 그런 세션에 임대를 걸면 연결이 끊길 때 멈추기만 한다.
 */
const eligible=async(a:Attempt)=>!!(await boxRow(a.run))?.folder && !await boxes.unkept(a.run) && await centralLogin(a.identity,a.harness)!==false;
/** 평소의 기록이 한 번은 올라온 다음에 임대를 둔다. 그 컴퓨터에서 처음부터 기록을 끄고 연 세션은 서버가 모르고, 올라오는 것만 없다. */
const guarded=async(a:Attempt)=>await eligible(a) && await boxes.recorded(a);
const adopting=new Map<string,Promise<LeaseRow|null>>();
/** 노드에서 도는 세션을 이어받을 수 있는 상태로 만든다. 턴의 단계와 도중의 저장이 함께 부르면 한 번만 한다. 따로 하면 못 맡은 쪽이 맡은 쪽의 임대를 지운다. */
function adopt(a:Attempt):Promise<LeaseRow|null> {
  const now=adopting.get(a.attempt) ?? take(a).finally(()=>adopting.delete(a.attempt));
  adopting.set(a.attempt,now);
  return now;
}
async function take(a:Attempt,moving=false):Promise<LeaseRow|null> {
  if (!moving && !await guarded(a) || a.place.kind!=="node" || !nodeSupports(a.place.id,"exec")) return null;
  const talk=await boxes.talkOf(a), no=await offerLease(a,a.run,ask,{talk:talk?.conversation},talk);
  if (!no) { watch(a.run); return leaseOf(a.run); }
  logger.info({session:a.run,node:a.place.id,why:no.why},"임대를 두지 못했다. 연결이 끊기면 이어받지 않는다");
  await dropLease(a);
  return null;
}
/** 첫 턴이 끝났다. 훅이 대화를 올리면 임대를 둔다. 올라오지 않으면 다음 턴에 다시 본다. */
async function adoptFirst(a:Attempt,begun:()=>void):Promise<LeaseRow|null> {
  if (!await eligible(a)) return null;
  for (let i=0;!await boxes.recorded(a);i++) {
    if (i===SETTLE_MS.length) return null;
    if (i===2) begun(); // 여기까지 오지 않으면 오래 걸린다. 다음 말을 붙들지 않는다.
    await new Promise(f=>setTimeout(f,SETTLE_MS[i]));
  }
  return await leaseOf(a.run) ?? await adopt(a); // 기다리는 사이 기록을 껐으면 두지 않는다
}
/** 대화를 새로 시작했으면(/clear) 그 컴퓨터가 볼 표식도 새 대화의 것이다. 재 보게 해서 알린다. 꺼 둔 대화면 임대를 없앤다. */
async function retell(a:Attempt,l:LeaseRow):Promise<LeaseRow|null> {
  const said=await boxes.introduce(a,l.state.talk);
  if (said==="not-kept") { await dropLease(a); return null; }
  if (said) await noteLease(a.run,a.attempt,{talk:said.conversation,stopMark:null,dropped:null}); // 멈춘 자국은 앞 대화의 것이다
  return l;
}
const telling=new Set<string>();
/** 옛 판이 맡아 대화의 자리를 모르는 임대다. 거두면 다음 단계 보고까지 이어받지 못하므로, 그대로 두고 지금 대화를 알린다. */
async function tellAgain(s:LeaseSeat):Promise<void> {
  const a=await boxes.resolve(s.run), l=a && await leaseOf(s.run);
  if (a && l && !l.revoked && l.attempt===s.attempt && a.attempt===s.attempt) await retell(a,{...l,state:{}});
}
/** 등록 에이전트의 실행. */
export const runs=runGuard({ask,online:nodeOnline,watch,home:homeNode,central:async()=>await centralRuns() && !await computeSpent(),
  name:async node=>(await getNode(node).catch(()=>null))?.name || node,carry:async(run,o)=>(await (await import("./live.js")).agentRuntime()).carry(run,o)});

/** 옮기는 동안만 두는 임대. 멈출 수 없는 옛 판이면 두지 못하고, 그때는 그 컴퓨터가 끝났다고 답해야 옮긴다. */
export async function holdForMove(a:Attempt):Promise<void> {
  if (a.place.kind!=="node") return;
  const l=await leaseOf(a.run);
  if (!l || l.revoked) await take(a,true);
}
/** 옮기기를 마쳤거나 옮기지 않기로 했다. 평소에 임대를 두지 않는 세션이면 거둔다. 다음 갱신 때 그 컴퓨터가 풀어 준다. */
export async function letGo(a:Attempt):Promise<void> {
  if (a.place.kind!=="node" || await guarded(a)) return;
  await dataStores.runtime(itemsPool).query("DELETE FROM org_execution_lease WHERE run_ref=$1 AND attempt=$2 AND revoked_at IS NULL",[a.run,a.attempt]);
}

// ── 턴 ──
/**
 * waits가 false면 남은 백그라운드 작업이 전부터 띄워 둔 개발 서버 따위뿐이다. AI가 결과를 기다리지 않는다(kit/hooks/bg-jobs.mjs).
 * quiet는 이 세션이 지금 읽기전용이라는 훅의 말이다. 옛 훅은 알리지 않는다.
 */
export interface Phase { quiet?:true; phase:string; bg:number|null; wake:number|null; cron:number|null; harness:string; waits?:boolean; /** 사람이 턴을 멈췄다 */ stopped?:true; /** 답이 나오기 전에 취소한 말의 번호 */ cancelled?:string }
/** 턴이 끝났고 뒤에 남은 일이 없나. 클로드는 남은 일의 수를 알려 준다. 알려 주지 않는 하네스는 0으로 본다. */
export function settledTurn(p:Phase):boolean {
  if (p.phase!=="idle" || p.stopped) return false; // 멈췄을 때는 뒤에 남은 작업이 있는지 모른다.
  return p.harness==="claude" ? p.bg===0 && p.wake===0 && p.cron===0 : !p.bg && !p.wake && !p.cron;
}
/** 사람의 말을 기다리기만 하나. 띄워 둔 서버만 남은 세션도 여기에 든다. 끊겨도 스스로 이어받지 않고, 말을 걸면 잇는다. */
export const restingTurn=(p:Phase):boolean=>settledTurn(p) || (p.phase==="idle" && p.waits===false);
/** 단계를 임대의 state에 적는 꼴로 바꾼다. 하던 일이 있는지(pendingWork)는 이 꼴로 본다. */
export const phaseState=(p:Phase & {at:number})=>({phase:p.phase,settled:settledTurn(p),resting:restingTurn(p),phaseAt:p.at,...(p.cancelled ? {cancelled:p.cancelled} : {})});
/** 턴이 끝난 뒤 훅의 저장과 하네스의 뒷정리를 기다리는 간격. */
const SETTLE_MS=[1_500,1_500,2_000,4_000,10_000];
/** 세션마다 마지막으로 들은 단계. 앞 보고를 다루느라 기다리는 사이 새 보고가 왔으면 그것을 적는다. */
const heard=new Map<string,Phase & {at:number; came:number}>();
/** 훅이 이 게이트웨이에 마지막으로 알린 단계. 게이트웨이가 다시 떴으면 없다. */
export const lastHeard=(session:string)=>{ const p=heard.get(session); return p ? phaseState(p) : null; };
/** 마지막으로 끝난 턴에 예약해 둔 일이 있다고 알린 세션. */
const booked=new Map<string,Pick<Phase,"wake"|"cron">>();
/** 마지막으로 끝난 턴에 전부터 켜 둔 서버만 남았다고 알린 세션. */
const serving=new Set<string>();
const confirming=new Map<string,Promise<void>>(), endedAgain=new Set<string>();
const ending=new Map<string,Promise<void>>(); // 턴이 끝났다는 보고를 받고 확정을 시작하기까지. 그 사이에도 몇 번 묻느라 시간이 든다.
/** 방금 끝난 턴을 확정하는 중이면 잠깐 기다린다. 새 턴이 먼저 시작되면 그 턴은 확정되지 않아, 끊겼을 때 한 턴 더 되감긴다. */
export const settling=(session:string,ms=5_000):Promise<unknown>=>Promise.race([
  (async()=>{ await ending.get(session); await confirming.get(session); })(),new Promise(r=>{ setTimeout(r,ms).unref(); })]);

// ── 답을 하던 도중 ── 턴이 길면 끝나기 전에도 저장한다. 끊기면 그 턴을 처음부터 다시 하지 않고 마지막 도구 다음부터 잇는다.
// 컴퓨터의 훅(kit/hooks/save-point.mjs)이 턴이 시작된 때나 마지막 저장에서 1분이 지난 것을 스스로 알고, 도구가 끝난 직후에 저장을 맡긴다. 훅은 기다리지 않고
// 끝나지만 그때부터 정한 동안 다음 도구를 시작하지 않는다. 저장이 끝났다는 답을 들으면 곧바로 시작한다. 그래서 담는 폴더에 다음 도구가 한 일이 섞이지 않는다.
// 이미 백그라운드에서 돌던 명령과 하위 에이전트가 한 일은 섞일 수 있다. 턴이 끝날 때의 확정도 같다.
/** 저장하는 간격. 오래 걸리는 저장은 걸린 때의 열 배까지, 잇달아 못 하면 그때마다 두 배로 뜸하게 한다. */
const POINT_MS=60_000, FAR_MS=10*POINT_MS;
/** 훅이 다음 도구를 붙들어 두는 때에서 뺄 것. 부탁이 늦게 닿을 수 있는 때(2초)와 여유다. 남은 때까지 담지 못한 것은 버린다. */
const HOLD_MAX_MS=12_000, MARGIN_MS=3_000;
/** 부탁의 답. saving이면 저장을 시작했다. wait는 다시 물을 때까지의 때(ms)다. record면 그 훅으로 기록을 한 번 올린 다음에 다시 부탁한다. */
export type PointAnswer={go:true; saving?:true; wait?:number; record?:string};
/** free는 다음 도구가 시작해도 되는 때, ended는 저장이 끝난 때다. */
interface Saving extends Pause { free:Promise<void>; ended:Promise<void> }
const pauses=new Map<string,Saving>(), nextPoint=new Map<string,{at:number;miss:number}>();
/** 세션마다 다음 도구가 시작하며 놓아준 마지막 부탁. 그보다 늦게 닿으면 받지 않는다. */
const passed=new Map<string,string>();
const remember=<T>(m:Map<string,T>,session:string,v:T)=>{ if (m.size>5_000) m.clear(); m.set(session,v); };
/** 도구가 막 끝났고 저장할 때가 되었다. 저장은 답을 보낸 뒤에 한다. 결과는 훅이 끝나야 원문에 적힌다. hold는 훅이 다음 도구를 붙들어 두는 때다. */
export async function askedPoint(session:string,call:string,hold=HOLD_MAX_MS):Promise<PointAnswer> {
  const now=pauses.get(session), began=Date.now(), room=Math.min(hold,HOLD_MAX_MS)-MARGIN_MS;
  if (passed.get(session)===call || !(room>0)) return {go:true,wait:10_000};
  if (now) { now.calls.add(call); return began<now.until && !now.over ? {go:true,saving:true} : {go:true,wait:10_000}; }
  let free=()=>{}, ended=()=>{};
  const h:Saving={calls:new Set([call]),until:began+room,free:new Promise(r=>{ free=r; }),ended:new Promise(r=>{ ended=r; })};
  pauses.set(session,h); // 답을 듣고 나면 다음 도구가 이것을 보고 기다린다. 확인하는 동안에도 두 번 시작하지 않는다.
  const timer=setTimeout(free,room), close=()=>{ clearTimeout(timer); pauses.delete(session); free(); ended(); }, no=(wait:number,o:{record?:string}={}):PointAnswer=>{ close(); return {go:true,wait,...o}; };
  try {
    const a=session.startsWith("box-") ? await boxes.resolve(session) : null, l=a && await leaseOf(session);
    if (!a || a.place.kind!=="node" || l && (l.revoked || l.attempt!==a.attempt)) return no(60*POINT_MS);
    const left=Math.max(nextPoint.get(session)?.at ?? 0,Number(l?.state.confirmedAt ?? 0)+POINT_MS)-began;
    if (left>0 || confirming.has(session) || ending.has(session)) return no(left>0 ? left : 10_000);
    if (!l && !await eligible(a)) return no(FAR_MS);
    if (!await boxes.recorded(a)) return no(0,{record:CAPTURE_HOOK}); // 대화의 첫 턴이라 아직 올라온 기록이 없다. 기록할지는 늘 그 훅이 정한다.
    void savePoint(session,a,h).catch(e=>logger.warn({session,err:(e as Error).message},"답을 하던 도중에 저장하지 못했다")).finally(close);
    return {go:true,saving:true};
  } catch (e) { close(); throw e; }
}
async function savePoint(session:string,a:Attempt,h:Pause):Promise<void> {
  const began=Date.now(), had=await leaseOf(session), l=had ?? await adopt(a);
  if (!l) return remember(nextPoint,session,{at:began+FAR_MS,miss:0});
  if (!had && !h.over) await noteLease(session,a.attempt,{phase:"busy",settled:false,resting:false,phaseAt:heard.get(session)?.at ?? began}); // 방금 도구가 끝났다. 일하는 중이다.
  if (!await retell(a,l)) return;
  const r=await boxes.halfway(session,h), took=Date.now()-began, miss=r==="confirmed" ? 0 : (nextPoint.get(session)?.miss ?? 0)+1;
  if (r==="confirmed") {
    // 멈춘 자국이 저장한 데보다 앞이면 지난 일이다. 저장하는 사이 멈췄으면 남겨 둔다.
    const s=(await leaseOf(session))?.state, bytes=(await sessionPoint(a))?.checkpoint.seal?.bytes ?? 0, old=!(typeof s?.stopMark==="number" && s.stopMark>=bytes);
    await noteLease(session,a.attempt,{confirmedAt:Date.now(),confirmHeld:null,missed:0,...(old ? {stopMark:null,dropped:null} : {})});
  } else logger.info({session,node:l.node,why:r,took,miss},"답을 하던 도중의 저장을 건너뛰었다");
  // 함께 부른 도구가 더 돌고 있었거나 말을 보내는 중이었으면 곧 다시 해 본다.
  const soon=typeof r!=="string" && (r.code==="tools" || r.code==="not-settled" && (r.detail as {code?:string}|undefined)?.code==="sending"), every=soon ? 10_000 : Math.max(POINT_MS,took*10);
  remember(nextPoint,session,{at:began+Math.min(FAR_MS,every*2**Math.max(0,miss-1)),miss});
}
/** 다음 도구가 시작하려 한다. 저장하는 중이면 끝날 때까지 답하지 않는다. after는 훅의 마지막 부탁이고, quit이면 이미 충분히 기다렸으니 그 저장을 버리라는 뜻이다. */
export async function heldTool(session:string,after:string,quit=false):Promise<{go:true}> {
  const h=pauses.get(session);
  if (after) remember(passed,session,after);
  if (h) { h.pressed=true; if (quit) h.over=true; else await h.free; }
  return {go:true};
}
/** 턴이 끝났다. 도중의 저장이 아직 돌면 그만두게 하고 끝나기를 잠깐 기다린다. */
async function overPoint(session:string):Promise<void> {
  const h=pauses.get(session);
  if (!h) return;
  h.over=true;
  await Promise.race([h.ended,new Promise(r=>{ setTimeout(r,15_000).unref(); })]);
}

const measuring=new Map<string,Promise<unknown>>(), reopening=new Map<string,Promise<void>>();
/**
 * 확정과 그 자리에서 다시 열기(reopen-in-place)는 한 번에 하나만 한다. 꺼진 세션을 확정하려면 그 컴퓨터가 같은 번호로 컨테이너를 잠깐 열어 파일을 담고
 * 닫는다(node/member-files). 그 사이에 다시 연 세션은 그 컨테이너에 들어갔다가 함께 닫힌다.
 */
async function confirmAlone(session:string) {
  while (reopening.has(session)) await reopening.get(session);
  const r=boxes.confirm(session);
  measuring.set(session,r);
  try { return await r; } finally { measuring.delete(session); }
}
/** 이제부터 free를 부를 때까지 새로 확정하지 않는다. quiet는 하던 확정이 끝나기를 기다린다. 제때 끝나지 않으면 false다. */
export function holdConfirm(session:string):{quiet:(ms:number)=>Promise<boolean>;free:()=>void} {
  let open=()=>{};
  reopening.set(session,new Promise<void>(r=>{ open=r; }));
  return {
    quiet:async ms=>{ await Promise.race([measuring.get(session)?.catch(()=>undefined),new Promise(r=>{ setTimeout(r,ms).unref(); })]); return !measuring.has(session); },
    free:()=>{ reopening.delete(session); open(); },
  };
}
/**
 * 훅이 알린 단계. 응답을 보낸 뒤에 부른다. 턴이 끝났으면 예약한 이동을 시작하고, 없으면 중앙에 확정한다. 백그라운드 작업이 남았으면 옮기지는
 * 않지만 확정은 한다. 확정하지 않으면 개발 서버를 띄워 둔 동안의 턴이 모두 되감긴다. came은 그 보고가 온 때다.
 */
export async function onPhase(session:string,p:Phase,came=Date.now()):Promise<void> {
  if (p.phase!=="idle") return follow(session,p,came,()=>undefined);
  let begun=()=>{};
  const hold=new Promise<void>(r=>{ begun=()=>{ if (ending.get(session)===hold) ending.delete(session); r(); }; });
  ending.set(session,hold);
  try { await follow(session,p,came,begun); } finally { begun(); }
}
async function follow(session:string,p:Phase,came:number,begun:()=>void):Promise<void> {
  // 훅이 기다리다 끊은 보고는 뒤에 온 보고보다 늦게 다뤄질 수 있다. 그러면 지금의 단계를 덮지 않고, 끝난 턴의 확정만 한다.
  const late=()=>came<(heard.get(session)?.came ?? 0);
  if (!late()) {
    if (p.quiet) quieted.add(session); else if (!p.stopped) quieted.delete(session); // 멈추기를 눌러 여기서 만든 단계는 훅의 말이 아니다
    if (p.phase==="idle" && !p.stopped) { if (p.wake || p.cron) booked.set(session,{wake:p.wake,cron:p.cron}); else booked.delete(session); }
    if (p.phase==="idle" && !p.stopped && restingTurn(p) && !settledTurn(p)) serving.add(session); else serving.delete(session);
  }
  // 평소의 중앙 세션은 여기서 끝난다. 다른 컴퓨터에서 돌거나 떠나기로 한 세션만 자세히 본다.
  const at=await observedPhaseAt(session);
  if (at===null) return;
  if (!late()) { if (heard.size>5_000) heard.clear(); heard.set(session,{cancelled:heard.get(session)?.cancelled,...p,came,at}); }
  else if (p.phase!=="idle") return;
  const a=await boxes.resolve(session);
  if (!a) {
    const l=await leaseOf(session);
    if (l && !l.revoked && await boxes.unkept(session)) await dropLease(l); // 도는 도중 기록을 남기지 않기로 바뀌었다
    return;
  }
  if (p.phase==="idle") await overPoint(session);
  let lease=a.place.kind==="node" ? await leaseOf(session) ?? await adopt(a) : null;
  if (lease && !lease.revoked && lease.attempt===a.attempt) lease=await retell(a,lease);
  const mark=async()=>{
    const n=heard.get(session) ?? {...p,at};
    if (lease && !lease.revoked && lease.attempt===a.attempt) await noteLease(session,a.attempt,{...phaseState(n),waiting:null,...(n.phase==="idle" ? {endedAt:n.at} : {}),...(n.phase==="idle" && !n.stopped ? {bg:n.bg,wake:n.wake,cron:n.cron} : {})});
  };
  await mark();
  if (p.phase==="waiting") await askedSessionEffect(a);
  if (p.phase!=="idle" || p.cancelled) return; // 취소한 말은 확정할 턴이 아니다. 앞 턴은 끝났을 때 확정했다.
  // 백그라운드 작업이 남았으면 그 작업이 한 바깥 동작의 결과는 아직 모른다. 맡아 두지 않은 세션도 닫는다. 하나라도 열려 있으면 떠날 수 없다.
  // 늦게 다룬 보고면 다음 턴이 이미 돌고 있다. 그 턴이 하는 동작까지 닫거나 그 턴을 두고 떠나지 않는다. 그 턴이 끝날 때 함께 한다.
  if (!late() && (settledTurn(p) || p.bg===0)) await closeTurnEffects(a);
  if (!late() && (settledTurn(p) || (p.stopped && await halted(a))) && await leavesNow(session,begun)) return;
  // 켜 둔 서버만 남았다. 사람이 고른 이동이면 정말 남았는지 그 컴퓨터에 묻고, 남았으면 무엇인지 화면에 보인다. 떠나지 못할 수 있으니 확정은 그대로 한다.
  if (!late() && serving.has(session)) void lookAgain(session).catch(e=>logger.warn({session,err:(e as Error).message},"옮기기로 한 세션을 다시 보지 못했다"));
  if (!lease && a.place.kind==="node" && (lease=await adoptFirst(a,begun))) await mark();
  if (!lease) return;
  if (confirming.has(session)) return void endedAgain.add(session); // 확정하는 사이 다음 턴도 끝났다. 끝난 다음 한 번 더 본다.
  let free=()=>{};
  confirming.set(session,new Promise<void>(r=>{ free=r; }));
  begun();
  try {
    do {
      endedAgain.delete(session);
      const missed=Number((await leaseOf(session))?.state.missed ?? 0)+1; // 끝났는데 중앙에 남기지 못한 턴의 수
      // 하네스는 턴 끝 훅을 부른 다음에도 몇 줄을 더 적는다. 그 줄까지 담아야 원문과 같아진다.
      let r:Awaited<ReturnType<typeof boxes.confirm>>="skipped";
      for (const ms of SETTLE_MS) {
        await new Promise(f=>setTimeout(f,ms));
        r=await confirmAlone(session);
        if (typeof r==="string") break;
        await noteLease(session,a.attempt,{confirmHeld:r,missed});
        if (r.code==="not-kept" || r.code==="old-node") return void await dropLease(a); // 사람이 그 컴퓨터에서 기록을 껐거나, 껐는지 알 수 없는 옛 판이다
        if (!["changed","not-settled","unrecorded"].includes(r.code)) free(); // 곧 풀릴 까닭이 아니다. 다음 말을 붙들지 않는다.
        if (r.code==="too-long") break;
      }
      if (typeof r==="string") await noteLease(session,a.attempt,{confirmHeld:null,...(r==="confirmed"?{confirmedAt:Date.now(),missed:0,dropped:null}:{})});
      if (r==="confirmed") nextPoint.delete(session);
    } while (endedAgain.has(session));
  } finally { confirming.delete(session); endedAgain.delete(session); free(); }
}

/** 옮기기로 한 세션이면 지금 떠난다. 떠나는 동안의 말은 옮기는 쪽이 막고 새 자리에서 전하므로, 확정을 기다리게 하지 않는다. */
async function leavesNow(session:string,begun:()=>void):Promise<boolean> {
  if (await one(itemsPool,"SELECT 1 FROM org_execution_transfer WHERE run_ref=$1 AND stage NOT IN ('running','aborted') LIMIT 1",[session])) begun();
  return transferAtBoundary({session});
}

const same=(a:string,b:string)=>a.replace(/\s+/g," ").trim()===b.replace(/\s+/g," ").trim();
/**
 * 멈춘 턴에 전한 말. 앞 턴이 끝난 뒤부터 멈출 때까지 전한 것이고, 앞서 끝낸 턴의 말은 들지 않는다. 일하는 사이 보낸 말은 줄을 서 있다가 멈추면
 * 하네스가 바로 이어서 처리한다(클로드 2.1.356 실측). 그 말은 멈춘 것이 아니므로 뺀다.
 */
export async function stoppedInputs(session:string,ended:number,pressed:number,mark:Pick<StopMark,"asked"|"after">):Promise<number[]> {
  const rows=await q(itemsPool,`SELECT id,text,delivered_at>to_timestamp($2::float8/1000) AS late,delivered_at<=to_timestamp($3::float8/1000) AS before
    FROM org_session_outbox WHERE session_id=$1 AND status IN ('delivered','sent') AND delivered_at IS NOT NULL ORDER BY id DESC LIMIT 50`,[session,ended,pressed]);
  const take=(t:string|null,ok:(r:typeof rows[number])=>boolean=()=>true)=>{
    const i=t===null ? -1 : rows.findIndex(r=>ok(r) && same(String(r.text),t));
    return i<0 ? null : rows.splice(i,1)[0];
  };
  // 같은 글을 거듭 보냈을 수 있다. 나중에 처리한 말부터 가장 나중 행과 짝짓는다.
  const unknown=[...mark.after].reverse().filter(t=>!take(t)).length;
  // 앞 턴이 도는 사이 보내 줄을 섰던 말은 앞 턴이 끝나기 전에 전한 것이다. 시각으로는 가를 수 없어, 멈춘 턴을 연 말과 글이 같은 것 하나를 더한다.
  const asked=take(mark.asked,r=>r.before);
  // 그림을 붙인 말처럼 원문에 다르게 적히면 짝을 찾지 못한다. 그런 말의 수만큼은 나중에 전한 것부터 버리지 않는다. 지시를 잃느니 한 번 더 전한다.
  return [...(asked ? [asked] : []),...rows.filter(r=>r.late && r.before).slice(unknown)].map(r=>Number(r.id));
}
const looking=new Map<string,number>(); // 보는 동안 또 누른 시각. 아직 없으면 0이다.
const pressedAt=new Map<string,number>(); // 멈추기를 마지막으로 누른 때
const CLOCK_MS=1_000, LATE_MS=30_000;
/**
 * 답 없이 선 말 뒤로 이때를 지나 적힌 줄이 없으면 멈추기를 눌러 취소한 말이다. 그 컴퓨터의 시계가 조금 빠를 수 있어 1초를 더한다. 앱은 게스트의 시계가 그보다
 * 어긋나면 20초 안에 맞춘다. 늦은 시계로 적힌 말은 누른 다음 곧바로 다시 보냈어도 취소한 것으로 보일 수 있다. 누른 적이 없으면 아주 오래전이다.
 */
export const stopReach=(session:string)=>(pressedAt.get(session) ?? 0)+CLOCK_MS;
/**
 * 멈추기를 눌러 취소한 말의 번호. 클로드는 답이 나오기 전에 취소한 말을 입력칸에 되돌리고, 취소했다고 알리지도 원문에 적지도 않는다(2.1.357 실측). 누른
 * 때 서 있던 말에 4초가 지나도 답이 없으면 취소한 것으로 본다. 잘못 보았어도 답이 나오면 원문과 다음 단계 보고가 바로잡는다. 그래서 쉬는 중으로만
 * 적고, 멈춘 턴에 전한 말(stoppedInputs)처럼 버리지는 않는다. 누른 지 오래되었으면 그새 새로 시킨 말과 가를 수 없다. 연결이 끊겨 읽지 못했으면 누른 지
 * 30초까지 다시 읽는다. 그때는 누른 뒤로 적힌 줄이 없는 말만 센다.
 */
async function takenBack(session:string,pressed:number) {
  const a=await boxes.resolve(session), l=await leaseOf(session);
  if (a?.place.kind!=="node" || !isGuestNode(a.place.id) && (!l || l.revoked) || Date.now()-pressed>1_000) return null; // 다시 열 세션도 이어받을 세션도 아니면 알 까닭이 없다
  const look=async(ms:number)=>{
    for (let before:number|undefined;;before=pressed+CLOCK_MS) {
      await new Promise(f=>setTimeout(f,before ? 5_000 : ms));
      try { return await boxes.unanswered(session,before); } catch (e) { if (Date.now()-pressed>LATE_MS) throw e; }
    }
  };
  const word=await look(600);
  return word && await look(3_700)===word ? word : null;
}
/**
 * 사람이 화면에서 멈추기를 누르거나 터미널에 멈추는 키를 쳤다. 다른 뜻으로 친 키일 수 있어 대화 원문에서 확인한다. 멈췄으면 그 턴을 끝난 것으로 적고
 * 확정한다. 그러지 않으면 곧 끊겼을 때 멈춘 지시를 하던 일로 보고 다시 실행한다.
 */
export async function stopPressed(session:string,pressed=Date.now(),d={stopped:boxes.stopped,ended:onPhase}):Promise<void> {
  if (!session.startsWith("box-")) return;
  if (pressedAt.size>5_000) pressedAt.clear();
  pressedAt.set(session,pressed);
  if (looking.has(session)) { looking.set(session,pressed); return; }
  looking.set(session,0);
  void closeStopped(session,pressed).catch(e=>logger.warn({session,err:(e as Error).message},"멈춘 요청을 이력에서 닫지 못했다"));
  const look=async(ms:number)=>{ await new Promise(f=>setTimeout(f,ms)); return d.stopped(session).catch(()=>null); };
  let a:Attempt|null=null, again=0, cancelled:string|null=null;
  try {
    const back=takenBack(session,pressed).catch(()=>null);
    for (const ms of [600,1_200,2_500]) {
      const l=await leaseOf(session);
      if (!l || l.revoked) { // 이어받을 대상이 아닌 세션(중앙 등)이다. 옮기기로 하고 기다리는 중이면 지금 떠날 수 있다.
        await new Promise(f=>setTimeout(f,ms));
        await lookAgain(session);
        break;
      }
      let mark=await look(ms);
      if (!mark || mark.at===l.state.stopMark) continue;
      const old=Array.isArray(l.state.dropped) ? l.state.dropped.map(Number) : [];
      const note=async(m:StopMark)=>noteLease(session,l.attempt,{stopMark:m.at,
        dropped:[...new Set([...old,...await stoppedInputs(session,Number(l.state.endedAt ?? 0),pressed,m)])].slice(-200)});
      await note(mark);
      if (mark.end) { // 줄 서 있던 말은 입력 훅을 거친 다음에야 원문에 적힐 수 있다. 한 번 더 본다.
        const later=await look(1_500);
        if (later?.at===mark.at && !later.end) await note(mark=later);
      }
      if (mark.end) a=await boxes.resolve(session); // 그새 다른 말을 걸었으면 그 턴은 계속 돈다.
      break;
    }
    if (!a && (cancelled=await back)) a=await boxes.resolve(session);
  } finally { again=looking.get(session) ?? 0; looking.delete(session); }
  // 확정은 여러 번 다시 하느라 오래 걸릴 수 있다. 그동안 또 멈추는 것을 놓치지 않는다.
  await Promise.all([a && d.ended(session,{phase:"idle",bg:null,wake:null,cron:null,harness:a.harness,waits:false,stopped:true,...(cancelled ? {cancelled} : {})}),again && stopPressed(session,again,d)]);
}
/**
 * 사람이 세션을 끝냈다. 실행권을 거둔다. 중앙은 이어받지 않고, 그 컴퓨터에서 아직 돌고 있으면 닿는 대로 스스로 끝낸다. 오류로 끝났거나 혼자 사라져
 * 까닭이 이미 적힌 세션은 사람이 끝냈다는 것이 행에 남지 않아(markSessionEnded), 임대를 두면 하던 일로 보고 이어받는다.
 */
export async function endLost(session:string):Promise<boolean> {
  const l=await leaseOf(session);
  return !!l && !l.revoked && await revokeLease(itemsPool,{run:session,attempt:l.attempt,place:{kind:"node",id:l.node}});
}

/**
 * 사람이 턴을 멈추고 새로 시작하지 않았나. 하네스는 멈춘 것을 알려 오지 않아 마지막 보고가 «일하는 중»으로 남으므로 대화 원문에서 확인한다. 켜 둔 작업이
 * 있는지는 떠나려고 잴 때 그 컴퓨터가 답한다. 예약해 둔 일은 옮기면 사라지므로 마지막으로 알린 것이 있으면 기다린다. cut은 멈추며 결과를 받지 못한 도구다.
 */
async function cutShort(a:Attempt):Promise<{cut:Parameters<typeof closeCutEffects>[1]}|null> {
  const l=await leaseOf(a.run), s=booked.get(a.run) ?? (l?.attempt===a.attempt ? l.state : {});
  if (Number(s.cron) || Number(s.wake)*1000>Date.now()) return null;
  const mark=await haltedMark(a.run);
  return mark && {cut:mark.cut};
}
/** 원문의 마지막 턴을 사람이 멈췄고 그 뒤에 전한 말도 없으면 그 자국이다. */
async function haltedMark(run:string):Promise<StopMark|null> {
  for (const far of [false,true]) {
    const mark=await boxes.stopped(run,true,far).catch(()=>null);
    if (mark?.end!==true) return null;
    const flying=await inFlight(run,mark.last);
    if (!flying) return mark;
    if (mark.last!==null) return null; // 끝자락에 사람의 말이 없으면 아직 안 적힌 것인지 더 앞에 있는 것인지 모른다. 넓혀 다시 본다.
  }
  return null;
}
/** 사람이 고른 이동이 떠나기를 기다리나. AI가 스스로 청한 이동이면 새 자리에서 멈춘 일을 이어서 하게 되므로 멈춘 것을 쉬는 것으로 보지 않는다. */
const chosenToLeave=async(a:Attempt)=>{ const m=await lastTransfer(a.run); return m?.stage==="reserved" && m.request.chosen===true; };
async function halted(a:Attempt):Promise<boolean> {
  const at=await chosenToLeave(a) ? await cutShort(a) : null;
  if (at?.cut.length) await closeCutEffects(a,at.cut);
  return !!at;
}
const IN_FLIGHT="2 minutes", head=(t:unknown)=>String(t ?? "").replace(/\s+/g," ").trim().slice(0,200);
/**
 * 하네스에 전했지만 원문에 아직 적히지 않은 말이 있나. 하네스는 입력 훅을 마친 다음에 적는다. 그 사이 떠나면 그 말은 어디서도 돌지 않는다. last는 원문에
 * 적힌 마지막 말이다. 그림을 붙인 말처럼 다르게 적히는 것도 있어, 방금 전한 것만 견준다. 멈춘 말과 같은 글을 다시 보냈으면 멈춘 때로 가린다.
 */
async function inFlight(run:string,last:string|null):Promise<boolean> {
  const r=await one(itemsPool,`SELECT (SELECT text FROM org_session_outbox WHERE session_id=$1 AND status IN ('sent','delivered') AND delivered_at>now()-interval '${IN_FLIGHT}' ORDER BY id DESC LIMIT 1) AS sent,
    (SELECT last_prompt FROM org_session_state WHERE id=$1 AND last_prompt_at>now()-interval '${IN_FLIGHT}') AS typed,
    EXISTS(SELECT 1 FROM org_session_outbox WHERE session_id=$1 AND status='sending') OR $2::float8 IS NOT NULL AND GREATEST(
      (SELECT MAX(delivered_at) FROM org_session_outbox WHERE session_id=$1 AND status IN ('sent','delivered')),(SELECT last_prompt_at FROM org_session_state WHERE id=$1)
    )>GREATEST(to_timestamp($2::float8/1000),now()-interval '${IN_FLIGHT}') AS later`,[run,pressedAt.get(run) ?? null]);
  return !!r && (r.later===true || [r.sent,r.typed].some(t=>head(t) && head(t)!==head(last)));
}
/** 지금 쉬고 있나. 사람이 멈춘 것도 쉬는 것이다. 사람이 고른 이동이면 켜 둔 서버만 남은 것도 그렇다. 정말 남았는지는 떠나려고 잴 때 그 컴퓨터가 답한다. 모르면 null이다. */
async function isIdle(a:Attempt):Promise<boolean|null> {
  if (!a.run.startsWith("box-")) return false;
  const now=await lately(a);
  if (now?.settled || await gone(a) || now?.ended && serving.has(a.run) && await chosenToLeave(a) || await halted(a)) return true;
  return now ? false : null;
}
/** 답은 끝났는데 떠나지 못하는 까닭. 답하는 중이면 null, 모르면 undefined다. */
async function lingers(a:Attempt):Promise<{code:string}|null|undefined> {
  const now=await lately(a);
  return !now ? undefined : !now.ended || !now.booked && !now.bg ? null : {code:now.booked ? "booked" : "jobs"};
}
/** 쉬느라 하네스를 끈 세션은 물을 판이 없다. 꺼진 것이 확인되면 쉬는 것이다. */
const gone=async(a:Attempt)=>await (a.place.kind==="node" ? nodeSessionGone(a.place.id,a.run) : sessionGoneVerdict(a.run))===true;
/**
 * 하네스가 마지막으로 알린 지금. ended는 답이 끝났다, settled는 뒤에 남은 일도 없다, bg는 그때 남은 백그라운드 작업의 수, booked는 예약해 둔 일이 남았다는
 * 뜻이다. 목록은 몇 초 늦어 방금 끝난 턴을 놓치므로 보고를 먼저 읽는다.
 */
async function lately(a:Attempt):Promise<{ended:boolean;settled:boolean;bg:number;booked:boolean}|null> {
  const read=(r:{phase:string;bg?:number|null;wake?:number|null;cron?:number|null},settled?:boolean)=>({ended:r.phase==="idle",
    settled:settled ?? settledTurn({phase:r.phase,bg:r.bg??null,wake:r.wake??null,cron:r.cron??null,harness:a.harness}),bg:Number(r.bg ?? 0),booked:!!r.cron || Number(r.wake)*1000>Date.now()});
  const row=(s:SessionInfo|undefined)=>!s ? null : s.lastReport ? read(s.lastReport) : read({phase:s.working || s.awaiting ? "busy" : "idle"},!s.working && !s.awaiting);
  if (a.place.kind==="node") {
    const l=await leaseOf(a.run), s=l?.state as Parameters<typeof read>[0] & {settled?:unknown};
    return l?.attempt===a.attempt && typeof s.phase==="string" ? read(s,s.settled===true) : row(await listed(a));
  }
  const said=parseReportedPhase(await getOpt(a.run,"@box_state").catch(()=>""));
  return said ? read(said) : row(await listed(a));
}
/** 세션 목록의 그 줄. */
const listed=async(a:Attempt):Promise<SessionInfo|undefined>=>a.place.kind==="node" ? nodeSessionRow(a.place.id,a.run)
  : (await listCentralSessions().catch(()=>[])).find(x=>x.id===a.run);

// ── 실행 이력 ── 하네스는 사람이 턴을 멈춘 것을 알려 오지 않는다. 그대로 두면 그 요청이 이력에 «실행 중»으로 남고 담당을 바꾸지 못한다.
/** 멈추기를 눌렀다. 원문에서 확인되면 그 요청을 닫는다. 줄 서 있던 말이 이어서 돌면 닫지 않는다. */
async function closeStopped(session:string,pressed:number):Promise<void> {
  const turns=await openTurns(session);
  if (!turns.length) return;
  for (const ms of [600,1_200,2_500]) {
    await new Promise(f=>setTimeout(f,ms));
    if (!await haltedMark(session)) continue;
    await new Promise(f=>setTimeout(f,1_500)); // 줄 서 있던 말은 입력 훅을 거친 다음에야 원문에 적힌다
    if (await haltedMark(session)) return closeTurns(session,turns,"interrupted","stopped");
  }
  if (await boxes.unanswered(session,pressed+CLOCK_MS).catch(()=>null)) await closeTurns(session,turns,"cancelled","stopped");
}
/**
 * 턴 번호를 주지 않는 하네스에 방금 보낸 말이 사람이 앞 턴을 멈춘 뒤의 것인가. 그러면 하던 일의 보충이 아니라 새 요청이다. 입력 훅은 그 말이 원문에
 * 적히기 전에 돈다. 앞의 말도 아직 적히지 않았을 만큼 잇달아 보냈으면 가를 수 없으므로 하던 요청에 잇는다.
 */
export async function cutBefore(session:string):Promise<boolean> {
  if (!session.startsWith("box-") || !(await openTurns(session,{stillForMs:3_000})).length) return false;
  return (await boxes.stopped(session,true).catch(()=>null))?.end===true;
}
/** 담당을 바꾸거나 다시 열기 전에, 끝났다는 보고 없이 남은 요청을 닫는다. 하네스가 쉬는 것이 확인되지 않으면 그대로 둔다. */
export async function settleTurns(session:string,owner:string):Promise<void> {
  await closeUnheard(session);
  if (!session.startsWith("box-")) return;
  const turns=await openTurns(session,{owner,stillForMs:5_000});
  if (turns.length && await atRest(session)) await closeTurns(session,turns,"interrupted","quiet");
}
/** 하네스가 쉬고 있는 것이 확인되나. 마지막 보고가 «일하는 중»이어도 원문이나 화면이 끝났거나 멈췄다고 하면 쉬는 것이다. 모르면 false다. */
async function atRest(run:string):Promise<boolean> {
  let a=await boxes.attemptOf(run);
  if (!a) { // 담당을 바꾸는 중이거나 대화 번호를 아직 모르면 옮기는 일은 없지만, 하네스의 보고와 화면은 볼 수 있다.
    const s=await getSessionState(run), node=memberNode(s?.node_id);
    if (!s || s.exited_at) return false;
    a={workspace:currentWorkspaceId(),conversation:run,run,attempt:run,place:node ? {kind:"node",id:node} : {kind:"central"},identity:s.owner,account:"own",audience:"private",harness:s.harness};
  }
  if (await gone(a)) return true;
  const [now,row,open]=await Promise.all([lately(a),listed(a),boxes.unfinished(run).catch(()=>null)]), said=row?.lastReport ?? null;
  if (row?.agentState==="exited" || now?.ended && open!==true) return true;
  if (said && !row!.working && !row!.awaiting && isPhaseFresh(said,Math.floor(Date.now()/1_000))) return true; // 화면이 입력을 기다린다
  // 끝났다는 보고를 잃었다. 종료 훅이 아직 도는 턴과 가르려고 마지막 보고에서 1분은 지난 것만 본다.
  if (open===false && said && Date.now()-said.at*1_000>60_000 && !await inFlight(run,null)) return true;
  return !!await haltedMark(run) || !!await boxes.unanswered(run,stopReach(run)).catch(()=>null);
}
/** 자리를 옮기기로 한 세션. 옮기는 쪽이 끝내므로, 쉬는 하네스를 끄는 정비는 건드리지 않는다. */
export const leaving=async(sessions:string[]):Promise<string[]>=>!sessions.length ? [] : (await q(itemsPool,
  "SELECT DISTINCT run_ref FROM org_execution_transfer WHERE run_ref=ANY($1::text[]) AND stage NOT IN ('running','aborted')",[sessions])).map(r=>String(r.run_ref));
// 끊기던 때 턴이 돌거나 AI가 맡긴 작업의 결과를 기다리고 있었거나, 마지막 확정 뒤에 받은 말이 있으면 하던 일이 있는 것이다. 보냈는지 모르는 말도 여기에 든다.
export async function pendingWork(a:Attempt,l:Pick<LeaseRow,"state">):Promise<boolean> {
  if (typeof l.state.phase==="string" && l.state.settled!==true && l.state.resting!==true) return true;
  // 쉬고 있었으면 그 턴이 끝나기 전에 전한 말은 이미 처리한 것이다. 중앙에 남기지 못했어도 스스로 다시 하지 않는다.
  const c=(await sessionPoint(a))?.checkpoint, ended=l.state.settled===true || l.state.resting===true ? Number(l.state.phaseAt) : null;
  return !!await one(itemsPool,`SELECT 1 FROM org_session_outbox WHERE session_id=$1 AND (status IN ('queued','sending')
    OR status IN ('sent','delivered') AND (id>$2 OR id=ANY($3::bigint[])) AND ($4::float8 IS NULL OR delivered_at IS NULL OR delivered_at>to_timestamp($4::float8/1000))) LIMIT 1`,
    [a.run,c?.inputSeq??0,c?.seal?.queued??[],ended]);
}

/** 끊긴 컴퓨터의 세션을 다른 컴퓨터에서 이을 수 없는 까닭. 그 컴퓨터에만 있거나(only-there) 중앙에 저장한 적이 없다(unconfirmed). 붙어 있거나 막 끊겼거나 이을 수 있으면 null이다. */
export async function strandedThere(session:string):Promise<"only-there"|"unconfirmed"|null> {
  const a=await boxes.resolve(session);
  if (a?.place.kind!=="node" || nodeOnline(a.place.id) || nodeSettling(a.place.id)) return null;
  const l=await leaseOf(session);
  return !l || l.revoked || l.attempt!==a.attempt ? "only-there" : await sessionPoint(a) ? null : "unconfirmed";
}
/**
 * 꺼진 컴퓨터의 세션에 말을 걸었다. 중앙에서 잇는다. 옮기기로 한 곳이 있으면 그곳에서 잇는다.
 * 그 컴퓨터가 아직 쓰고 있을 수 있는 동안에는 기다린다. 임대가 남았으면 끝나는 때에 맞춰 이어받는다.
 */
export async function promptForLost(session:string):Promise<"started"|"soon"|"unconfirmed"|"behind"|"login"|"unavailable"|"no"> {
  const l=await leaseOf(session);
  if (!l || l.revoked || nodeOnline(l.node)) return "no";
  const a=await boxes.resolve(session);
  if (!a || a.attempt!==l.attempt) return "no";
  const point=await sessionPoint(a);
  if (!point && !canTryTalk(l)) return "unconfirmed";
  const last=await lastTransfer(session), open=last?.stage==="reserved" && last.from.attempt===a.attempt && !last.request.respec ? last : null; // 옮기기로 한 곳
  if (point && behind(l) && !(open && await knewCut(open,l))) { await noteLease(session,l.attempt,{waiting:"behind"}); return "behind"; }
  const left=l.leaseUntil+LEASE_GRACE_MS-Date.now();
  const go=async()=>{ const now=await leaseOf(session); return now && now.attempt===l.attempt && !now.revoked && now.expired ? takeOver(now,!!point) : "stale"; };
  if (left<=0) { const got=await go(); return got==="login" || got==="unavailable" || got==="unconfirmed" ? got : "started"; }
  const tenant=currentTenant();
  setTimeout(()=>{ const run=()=>void go().catch(()=>undefined); tenant ? withTenant(tenant,run) : run(); },left+500).unref();
  return "soon";
}

const replaying=async(run:string)=>!!await one(itemsPool,"SELECT 1 FROM org_execution_effect WHERE run_ref=$1 AND replay_of IS NOT NULL AND settled_at IS NULL LIMIT 1",[run]);
/** 하네스가 바깥에 쓰는 도구를 부르기 직전과 직후에 알린다. 이어받을 대상이 아닌 세션은 그대로 지나간다. */
export async function sessionEffect(session:string,b:Record<string,unknown>):Promise<EffectAnswer|PointAnswer> {
  const call=typeof b.call==="string" ? b.call.slice(0,200) : "";
  if (b.phase==="hold") return heldTool(session,typeof b.after==="string" ? b.after.slice(0,200) : "",b.quit===true);
  if (b.phase==="point") return call && b.quiet!==true ? askedPoint(session,call,typeof b.hold==="number" ? b.hold : undefined) : {go:true,wait:POINT_MS};
  const kept=await boxes.resolve(session), a=kept ?? await boxes.attemptOf(session);
  // 기록을 남기지 않는 세션은 적지 않는다. 다만 이어받은 뒤에 그렇게 바뀌었으면, 끊기기 전에 한 일을 되풀이하지 않게 확인이 끝날 때까지 견주기는 한다.
  const quiet=!kept || b.quiet===true;
  if (!a || !call || (quiet && !await replaying(session))) return {go:true};
  if (b.phase==="end") { await endSessionEffect(a,call); return {go:true}; }
  if (typeof b.digest!=="string" || !/^[0-9a-f]{64}$/.test(b.digest)) return {go:true};
  const label=quiet ? null : redactString(String(b.label??"")).replace(/\s+/g," ").trim().slice(0,160);
  return beginSessionEffect(a,{call,digest:b.digest,label,kinds:effectKinds(b.kinds),checked:b.checked===true});
}

const TIDY_MS=6*60*60_000, tidied=new Map<string,number>();
/** 정비 한 판. 받지 않은 지시와 보고가 끊긴 대화의 요청을 닫고, 재기동으로 놓친 이동과 만료된 임대를 잇고, 노드로 간 세션에 남은 말을 전한다. */
export async function sweepExecution():Promise<void> {
  await closeUnheard().catch(e=>logger.warn({err:(e as Error).message},"받았다는 보고가 없는 지시를 닫지 못했다"));
  await closeSilent().catch(e=>logger.warn({err:(e as Error).message},"보고가 끊긴 대화의 요청을 닫지 못했다"));
  await closeEnded().catch(e=>logger.warn({err:(e as Error).message},"끝난 대화의 요청을 닫지 못했다"));
  try {
    const {recoverTransfers}=await import("./transfer-control.js"), key=currentTenant()?.id??"";
    if (Date.now()-(tidied.get(key)??0)>TIDY_MS) {
      tidied.set(key,Date.now());
      await forgetOldFiles().catch(e=>logger.warn({err:(e as Error).message},"옮기며 둔 옛 파일 판을 정리하지 못했다"));
    }
    await recoverTransfers();
    await takeOverOverdue();
    for (const r of await q(itemsPool,`SELECT DISTINCT l.run_ref,l.node_id FROM org_execution_lease l JOIN org_session_outbox o ON o.session_id=l.run_ref AND o.status='queued'
        WHERE l.revoked_at IS NULL LIMIT 50`)) {
      if (nodeOnline(String(r.node_id))) await deliverQueued(String(r.run_ref),{kind:"node",id:String(r.node_id)}).catch(()=>undefined);
    }
  } finally {
    // 느린 컴퓨터의 원문을 기다릴 수 있어 이동과 임대를 처리한 뒤에 한다.
    await (await import("./turn-usage.js")).countMissed().catch(e=>logger.warn({err:(e as Error).message},"끝난 요청의 사용량을 다시 세지 못했다"));
  }
}

// note는 새 칸이다. 이관이 끝나기 전에도 되살리기가 막히지 않게 행 전체에서 꺼내 읽는다.
const latest=async(session:string)=>one(itemsPool,`SELECT CASE WHEN stage='reserved' AND to_jsonb(t)->'note'->>'sealed'='true' THEN 'sealed' ELSE stage END AS stage,
  payload->'from'->'place'->>'kind' AS from_kind,payload->'to'->'place'->>'id' AS node,extract(epoch FROM clock_timestamp()-updated_at)::float8 AS age
  FROM org_execution_transfer t WHERE run_ref=$1 ORDER BY id DESC LIMIT 1`,[session]);
const BETWEEN=["fenced","stopped","starting"];
/**
 * 떠난 자리의 판이 닫히며 보낸 «끝났다»는 보고인가. 그 보고로 새 자리의 세션을 끝난 것으로 적지 않는다.
 * 노드의 옛 토큰은 옮길 때 죽어 보고가 거절된다. 중앙의 판은 그 사람의 토큰을 써서 여기서 가려야 한다.
 */
export async function leftBehind(session:string):Promise<boolean> {
  const m=await latest(session).catch(()=>null);
  return !!m && (BETWEEN.includes(m.stage) || (m.stage==="running" && m.from_kind==="central" && m.age<30));
}

/**
 * 되살리기 전의 관문. 옮기는 사이에는 어디에도 떠 있지 않은 것이 정상이다. 여기서 되살리면 같은 대화가 두 곳에서 돈다.
 * 옛 자리의 입력을 막았으면(sealed) 거기서도 새로 열지 않는다. 쉬던 세션을 그 사이 깨우면 잰 뒤의 일이 옮긴 자리에 없다. 사람이 컴퓨터를 고르는 중에도 같다.
 * go는 평소대로, here는 옮긴 자리에 이미 떠 있다, moving은 아직 옮기는 중이다.
 */
export async function restoreGate(session:string,waitMs=25_000):Promise<"go"|"here"|"moving"> {
  for (const until=Date.now()+waitMs;;) {
    const m=picking(session) ? {stage:"sealed"} : await latest(session);
    // 방금 도착했으면 떠난 자리의 판이 사라진 것을 본 화면이 부른 것이다. 도착한 다음 하네스가 또 끝났을 수도 있어 그 자리에 묻는다.
    if (!m || !["sealed",...BETWEEN].includes(m.stage)) return m?.stage==="running" && m.age<waitMs/1000 &&
      await (m.node ? nodeSessionGone(m.node,session) : sessionGoneVerdict(session))!==true ? "here" : "go";
    if (Date.now()>=until) return "moving";
    await new Promise(r=>setTimeout(r,400));
  }
}
