// #6686. 중앙이 발급하는 이동 계획. 도구가 원래 세션을 종료할 수 있는 경로는 없다.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ExecutionBinding } from "./contract.js";
import { currentWorkspaceId } from "./ports.js";
import { samePlace, transfers, unfit, type Attempt, type Candidate, type Location, type Lost, type MoveRequest, type TransferHost, type Transfer } from "./turn-transfer.js";
import { HttpError } from "../http-error.js";
import { attemptCanWrite, extendSeat, finishTransferSource, lastTransfer, moveNote, noteMove, pendingTransfers, picking, replayedEffects, sessionPoint, transferFor, transferJournal } from "./turn-transfer-store.js";
import { dropLease, lastConfirmed, leaseOf, noteLease, overdueLeases, revokeLease, type LeaseRow } from "./execution-lease.js";
import { LEASE_GRACE_MS, LEASE_MS } from "./lease-terms.js";
import { movedText, recoveredText, talkOnlyText } from "./transfer-texts.js";
import { queuedTalk } from "./transfer-checkpoint.js";
import { logger } from "../log.js";
import { one, itemsPool } from "../db/client.js";

export interface ProxyRequest {
  session:string; requestId:string|number; transport?:string; tool:string; digest:string;
}

export interface TransferBackend extends TransferHost {
  // 인증된 런타임의 로컬 연결만 허용한다. 입력으로부터 계정, 공유 범위, 실행 번호를 받지 않는다.
  resolve(session:string):Promise<Attempt|null>;
  // 신뢰하는 실행기가 자신의 호출 기록과 대조한 실행 내 동작 번호. MCP의 요청 번호는 조회 단서일 뿐이다.
  // 재접속·이동 후 재전송이면 같은 번호, 동일 인수라도 새 동작이면 새 번호를 돌려준다. 모르면 null이다.
  operation?(a:Attempt,request:ProxyRequest):Promise<number|null>;
  // 새 자리로 확정된 다음 한 번. 이어 갈 말을 넣고 밀린 입력을 전한다. 여러 번 불려도 한 번만 한다.
  finished?(m:Transfer,text:(o:{replay:number;queued:number;dropped:number})=>string|null):Promise<void>;
  /** 도는 도중 기록을 남기지 않기로 바뀐 실행인가. */
  unkept?(run:string):Promise<boolean>;
  /** 지금 턴이 끝나 있나. 모르면 null이고, 턴이 끝난 보고를 기다린다. */
  idle?(a:Attempt):Promise<boolean|null>;
  /** 답은 끝났는데 떠나지 못하는 까닭(켜 둔 작업, 예약). 답하는 중이면 null, 모르면 undefined다. */
  lingers?(a:Attempt):Promise<{code:string}|null|undefined>;
  /** 끊긴 시도에 하던 턴이나 전달하지 못한 말이 남아 있나. */
  pendingWork?(a:Attempt,l:LeaseRow):Promise<boolean>;
  /** 받는 자리가 아직 준비하는 중인가. 그동안은 늦어도 다른 자리로 돌리지 않는다. */
  preparing?(m:Transfer):Promise<boolean>;
  /** 잠시 뒤에 같은 워크스페이스에서 이어서 한다. 없으면 정비가 잇는다. */
  later?(run:()=>Promise<void>,ms:number):void;
  /** 화면에 보일 자리의 이름. */
  placeName?(p:Location):Promise<string>;
  /** 쓰지 않아 꺼 둔 자리인가(게스트). 끊긴 것과 다르다. */
  resting?(p:Location):Promise<boolean>;
  /** 그 컴퓨터가 지금 붙어 있나. 쉬느라 끈 세션은 임대를 더 청하지 않으므로, 임대가 끝난 것만으로는 컴퓨터가 끊겼는지 모른다(#6909). */
  online?(p:Location):boolean;
  /** 막 끊겨 곧 다시 붙을 수 있나. 서버를 새로 올린 직후도 그렇다. */
  settling?(p:Location):boolean;
  /** 사람이 휴지통에 버린 실행인가. 끊겨도 스스로 이어받지 않는다. */
  discarded?(run:string):Promise<boolean>;
  /** 사람이 이 실행의 컴퓨터를 골랐다. */
  picked?(run:string):Promise<void>;
  /** 옮긴 적이 있는 실행이면, 이 작업이 지금 그 시도로 도는 것인가. 아니면 토큰을 주지 않는다. */
  mayRun?(run:string,session:string):Promise<boolean>;
  /** 지금 기본보다 늘려 쓰는 사양. 없거나 모르면 null이다. */
  grown?(a:Attempt):Promise<{cpus?:number;memMb?:number}|null>;
  relayAvailable(a:Attempt,need:MoveRequest):Promise<boolean>;
  resizeAvailable(a:Attempt,need:MoveRequest):Promise<boolean>;
}

// 설치되지 않은 노드나 네이티브 셸에는 임의 실행을 위탁하지 않는다.
// 팩터리는 현재 요청의 워크스페이스에서만 호스트를 찾는다.
let backend: (workspace:string)=>TransferBackend|null=()=>null;
export function bindTransferBackend(resolve:typeof backend) { backend=resolve; }

export function transferEnabled() {
  try { return backend(currentWorkspaceId()) !== null; } catch { return false; }
}

// 실행 토큰은 발급 당시의 세션과 시도를 가진다. 이동한 작업을 해석할 수 없다면
// 제약 없는 옛 토큰을 새로 주지 않는다. 미등록 실행기에서 시작한 일반 작업은 그대로다.
export async function executionBinding(run:string, session?:string|null):Promise<ExecutionBinding|undefined> {
  const ws=currentWorkspaceId();
  const host=backend(ws);
  const a=session && host?.operation ? await host.resolve(session) : null;
  if (!a) {
    if (session && await host?.mayRun?.(run,session)) return undefined;
    const prior=await one(itemsPool,`SELECT 1 WHERE EXISTS (
        SELECT 1 FROM org_execution_transfer WHERE run_ref=$1 AND (stage<>'aborted' OR payload ? 'checkpoint'))
      OR EXISTS (SELECT 1 FROM org_execution_effect WHERE run_ref=$1 AND intent_hash IS NOT NULL)`,[run]);
    if (!prior) return undefined;
  } else if (session && a.workspace===ws && a.run===run && (a.attempt===session || !a.attempt.startsWith("job-"))) {
    return {session,attempt:a.attempt};
  }
  throw new HttpError(409,"현재 실행 시도를 확인할 수 없어 토큰을 발급하지 않았습니다.");
}

// 호출을 받은 뒤에 이동이 완료됐을 수도 있다. 여기서는 토큰 바인딩만 확인하며,
// 쓰기 시작과 인계 사이의 경합은 같은 DB 잠금 아래 장부에서 한 번 더 판정한다.
export async function resolveBoundOperation(ws:string,run:string,b:ExecutionBinding,request:ProxyRequest) {
  if (ws!==currentWorkspaceId() || request.session!==b.session) return null;
  const host=backend(ws);
  if (!host?.operation) return null;
  const a=await host.resolve(b.session);
  if (!a || a.workspace!==ws || a.run!==run || a.attempt!==b.attempt) return null;
  const operation=await host.operation(a,request);
  return operation!==null && Number.isSafeInteger(operation) && operation>0 ? {attempt:a,operation} : null;
}

export async function assessMove(a:Attempt,q:MoveRequest,h:Pick<TransferBackend,"relayAvailable"|"resizeAvailable">) {
  if (!q.respec && q.destination && samePlace(a.place,q.destination)) return "already-here";
  if (!q.destination && q.tools.length && await h.relayAvailable(a,q)) return "use-relay";
  if (!q.destination && !q.os && !q.tools.length && (q.memMb||q.cpus) && await h.resizeAvailable(a,q)) return "use-resize";
  return "move";
}
// 한 이동을 끝까지 민다. 새 자리로 확정되면 이어 갈 말과 밀린 입력을 한 번만 전한다.
// 같은 이동을 둘이 동시에 밀면 한쪽이 멈춘 원본을 다른 쪽이 잇는 일이 생긴다. 이 프로세스 안에서는 한 번에 하나만 민다.
const driving=new Map<string,Promise<string>>();
// 미는 것이 아니라 막아 둔 입력을 푸는 중인 이동. 그사이 턴이 끝났다고 알려 오면 다 푼 다음 민다.
const opening=new Set<string>();
// 이 프로세스가 한 번이라도 민 이동. 서버가 다시 떴으면 앞에서 밀던 것이 여기에 없다.
const touched=new Set<string>();
function drive(h:TransferBackend,id:string):Promise<string> {
  const now=driving.get(id), next=()=>drive(h,id);
  if (now) return opening.has(id) ? now.then(next,next) : now;
  if (touched.size>2_000) touched.clear();
  touched.add(id);
  const job=push(h,id).finally(()=>driving.delete(id));
  driving.set(id,job);
  void job.then(async r=>r.startsWith("waiting") || r==="conflict" ? nudge(h,id,["waiting-stop","waiting-checkpoint"].includes(r) ? await spentAt(h,id).catch(()=>0) : 0) : nudges.delete(id),()=>nudge(h,id));
  return job;
}
async function push(h:TransferBackend,id:string):Promise<string> {
  const result=await transfers(transferJournal(),h).advance(id);
  if (result!=="running") return result;
  const m=await transferJournal().load(id);
  if (m && h.finished) {
    // 이동을 확정한 뒤 원래 하던 요청을 이어 가는 경우만 기록한다. 업무 실행은 자체 구간을 쓴다.
    if (m.from.run === m.from.conversation) await import("./session-ledger.js")
      .then(({observeTransfer}) => observeTransfer(m))
      .catch(() => logger.warn({move:m.id},"이동한 대화의 구간을 기록하지 못했습니다."));
    const [from,to]=await Promise.all([m.from.place,m.to.place].map(p=>h.placeName?.(p) ?? Promise.resolve(p.kind==="central"?"중앙 컴퓨터":p.id)));
    const confirmed=m.lost ? await lastConfirmed(m.from) : null;
    const effects=m.lost ? await replayedEffects(m.id) : [], {aside=null,left=null}=await moveNote(m.id) ?? {};
    await h.finished(m,o=>!m.lost ? movedText(m,{from,to,aside,left}) :
      typeof m.lost.confirmed!=="number" ? (o.queued ? talkOnlyText(from,to) : null) :
      m.lost.idle && !effects.length && !aside && !left?.broken && !o.replay && !o.queued ? null :
      recoveredText({from,to,at:confirmed?.at??m.lost.at,replay:o.replay,dropped:o.dropped,effects,aside,left,halfway:m.checkpoint?.seal?.halfway,over:m.lost.over}));
  }
  return result;
}
// 방금 끝난 턴의 훅, 다시 붙는 노드, 끝나 가는 원본처럼 잠깐이면 풀리는 대기가 많다. 정비는 요청이 있을 때만 돌아 제때 잇지 못한다.
const nudges=new Map<string,number>(), NUDGE_MS=[700,1_500,3_000,6_000,12_000,20_000,30_000,60_000,60_000];
function nudge(h:TransferBackend,id:string,spentAt=0) {
  const n=nudges.get(id) ?? 0;
  if (!h.later || n>=NUDGE_MS.length) { nudges.delete(id); return; }
  nudges.set(id,n+1);
  // 끊긴 원본은 거둔 임대가 지나야 끝난 것으로 본다. 그때를 알면 그때에 맞춰 본다.
  const left=spentAt-Date.now()+500, wait=left>0 ? Math.min(NUDGE_MS[n]!,left) : NUDGE_MS[n]!;
  h.later(async()=>{
    const m=await transferJournal().load(id);
    if (m && (m.stage==="running" ? h.finished && !(await moveNote(id))?.told : m.stage!=="aborted" || m.releasePending)) await carryOn(h,m);
    else nudges.delete(id);
  },wait);
}
/**
 * 입력을 막아 두었는데 원본이 쉬고 있지 않다. 터미널에 바로 친 말로 턴이 시작됐으면 그 턴이 끝날 때까지는 말을 그리로 보낸다. 모르는 것이면 몇 번은 막은 채
 * 다시 본다. 재는 일과 겹치면 멈춘 판에 말이 들어가므로 미는 일과 한 줄로 선다.
 */
async function reopen(h:TransferBackend,m:Transfer,known:boolean):Promise<void> {
  if ((await moveNote(m.id))?.sealed!==true || driving.has(m.id)) return;
  const job=(async()=>{ await h.unseal?.(m,known); return "waiting-turn"; })().finally(()=>{ driving.delete(m.id); opening.delete(m.id); });
  driving.set(m.id,job);
  opening.add(m.id);
  await job;
}
/** 답이 끝난 세션을 골랐는데 남은 일 때문에 바로 떠나지 못하면 그 까닭을 적고, 다시 답하기 시작했으면 지운다. 재다가 알게 된 다른 까닭은 그대로 둔다. */
async function tellWhy(h:TransferBackend,m:Transfer):Promise<void> {
  const why=await h.lingers?.(m.from), was=(await moveNote(m.id))?.held?.code;
  if (why===undefined || was===why?.code || was && !LINGERS.has(was)) return;
  await noteMove(m.id,{held:why});
}
const LINGERS=new Set(["jobs","booked","changed","not-settled"]);
/** 새 자리가 준비를 마쳤다. 다음 확인을 기다리지 않고 곧바로 민다. */
export const pushTransfer=async(id:string):Promise<string>=>{ const h=backend(currentWorkspaceId()); return h ? drive(h,id) : "absent"; };
/** 저장하지 못한 이동을 접는다. 실행이 아직 이 자리의 것이면 "source"다. */
export const withdraw=async(a:Attempt,m:Transfer)=>{ const h=backend(currentWorkspaceId()); return h ? finishTransferSource(a,m,h) : "source" as const; };
/** 끊긴 원본을 끝난 것으로 볼 수 있는 때. 그 전에는 저쪽이 아직 쓰고 있을 수 있다. */
const spentAt=async(h:TransferBackend,id:string)=>{
  const m=await transferJournal().load(id), l=m?.from.place.kind==="node" ? await leaseOf(m.from.run) : null;
  return l && l.attempt===m!.from.attempt && (l.revoked || h.online?.(m!.from.place)===false) ? l.leaseUntil+LEASE_GRACE_MS : 0;
};
/** 세션이 있는 컴퓨터가 끊겼나. 막 끊겨 곧 다시 붙을 수 있거나, 쓰지 않아 꺼 둔 자리는 아니다. tried는 그 자리를 켜 보았는데도 붙지 않았다는 뜻이다. */
const cutOff=async(h:TransferBackend,p:Location,tried=false)=>p.kind==="node" && h.online?.(p)===false && !h.settling?.(p) && (tried || !await h.resting?.(p));

function publicPlan(m:Transfer) {
  return {status:m.stage, plan:m.id, destination:m.to.place, expiresAt:m.seat.expiresAt};
}
export async function requestTransfer(session:string, run:string|undefined, owner:string|undefined, need:MoveRequest, binding?:ExecutionBinding) {
  const workspace=currentWorkspaceId();
  const h=backend(workspace);
  if (!h) return {status:"unsupported"};
  const a=await h.resolve(session);
  if (!a || a.workspace!==workspace || (run ? (a.run!==run) :
      (a.run!==session || a.identity!==owner || a.conversation!==session))) return {status:"unavailable"};
  // 두 번째 이동부터 시도 번호는 새로 받은 번호다. 실제 열린 작업은 실행 토큰과 장부 양쪽에서 확인한다.
  if (run) {
    if (h.operation && (binding?.session!==session || binding.attempt!==a.attempt)) return {status:"unavailable"};
    // 사람이 고른 것은 부르는 쪽이 그 사람의 권한을 이미 보았다. 답을 기다리는 실행처럼 도는 작업이 없을 수도 있다.
    const job=need.chosen ? {} : await one(itemsPool,`SELECT j.id FROM org_agent_job j JOIN org_agent_run_segment s ON j.run_segment=s.id
      WHERE j.session_id=$1 AND s.run_id=$2 AND s.state='running' AND j.status='running' AND NOT j.cancel_requested`,[session,run.slice(1)]);
    if (!job) return {status:"unavailable"};
  }
  const took=async(m:Transfer)=>{ if (need.chosen) await h.picked?.(a.run).catch(e=>logger.warn({session:a.run,err:(e as Error).message},"고른 세션을 휴지통에서 꺼내지 못했다")); return publicPlan(m); };
  const previous=await transferFor(a);
  if (previous && previous.from.attempt===a.attempt) {
    const {grown:_,...asked}=previous.request;
    if (!isDeepStrictEqual(asked,need)) return {status:"already-planned"};
    // 기다리는 이동을 다시 골랐다. 다음 확인까지 두지 않고 지금 다시 해 본다.
    if (!run) { nudges.delete(previous.id); await begin(h,a,previous); }
    return took(previous);
  }
  if (!await attemptCanWrite(a)) return {status:"unavailable"};
  // 2분 안에 같은 사유로 방금 떠난 컴퓨터를 다시 찾으면 자동 왕복을 막는다.
  // 사람이 직접 고른 것은 막지 않는다.
  if (previous && !need.chosen && previous.request.reason===need.reason && previous.created+120_000>h.now() &&
      (!need.destination || samePlace(need.destination,previous.from.place))) return {status:"cooldown"};
  const status=await assessMove(a,need,h);
  if (status!=="move") return {status};
  // 늘려 쓰던 사양은 함께 간다(자원 규약 6절). 사양을 따로 청했으면 그것이 먼저다.
  const grown=need.respec || need.cpus || need.memMb ? null : await h.grown?.(a).catch(()=>null);
  const move=await transfers(transferJournal(),h).plan(randomUUID(),randomUUID(),a,{...need,...(grown?.cpus || grown?.memMb ? {grown} : {})});
  if (!move) return {status:"unavailable"};
  await begin(h,a,move,run);
  return took(move);
}
const start=(h:TransferBackend,m:Transfer)=>void carryOn(h,m).catch(e=>logger.warn({err:(e as Error).message,move:m.id},"세션 이동을 시작하지 못해 다음 정비로 미룬다"));
/** 자리를 잡은 이동을 시작한다. 사람이 쉬는 세션을 골랐으면 재기 전부터 옛 자리의 입력을 막는다. 이제 보내는 말은 새 자리에서 시작한다. */
async function begin(h:TransferBackend,a:Attempt,m:Transfer,run?:string):Promise<void> {
  const rests=await h.idle?.(a).catch(()=>null)===true, cut=await cutOff(h,a.place), now={...(rests && !run ? {sealed:true} : {}),...(cut ? {cut} : {})};
  if (m.request.chosen && m.stage==="reserved" && Object.keys(now).length) await noteMove(m.id,now);
  if (!run || rests || cut) start(h,m); // 이미 턴이 끝나 있거나 컴퓨터가 끊겼으면 다음 턴을 기다릴 까닭이 없다.
}

/** 자리는 그대로 두고 사양만 바꾼다(#6705). 턴이 끝나면 같은 자리에서 새 시도로 다시 연다. */
export async function requestRespec(session:string,run:string|undefined,owner:string|undefined,
  spec:{cpus?:number;memMb?:number;requestMb?:number;reason:string;/** 사람이 화면에서 골랐다 */ chosen?:true},binding?:ExecutionBinding) {
  const h=backend(currentWorkspaceId());
  const a=h ? await h.resolve(session) : null;
  if (!a) return {status:h?"unavailable":"unsupported"};
  const r=await requestTransfer(session,run,owner,{reason:spec.reason,remaining:"사양을 바꾼 뒤 이어서 진행한다",destination:a.place,tools:[],respec:true,...(spec.chosen?{chosen:true as const}:{}),
    ...(spec.cpus?{cpus:spec.cpus}:{}),...(spec.memMb?{memMb:spec.memMb}:{}),...(spec.requestMb?{requestMb:spec.requestMb}:{})},binding);
  return "plan" in r ? {status:r.status,plan:r.plan,appliesAt:"next-turn",expiresAt:r.expiresAt} : r;
}

/** 이 사양을 받을 수 있는 다른 자리(#6705). 에이전트가 스스로 옮길 수 있는 곳만 준다. */
export async function placesFor(session:string,owner:string,need:{cpus?:number;memMb?:number}) {
  const h=backend(currentWorkspaceId()), a=h && await h.resolve(session);
  if (!h || !a || a.identity!==owner) return [];
  // 꺼 둔 자리의 여유는 켜 봐야 안다.
  return (await h.seats(a)).filter(c=>!c.asleep && !unfit(a,{reason:"capacity",remaining:"capacity",tools:[],...need},c))
    .map(c=>({place:c.place,cpus:c.availableCpus,memMb:c.maxMb??c.availableMb}));
}

/** 아직 원본에서 도는 동안만 그만둘 수 있다. 실행권을 거둔 뒤에는 끝까지 옮긴다. */
export async function cancelTransfer(session:string,owner:string|null):Promise<"cancelled"|"too-late"|"none"> {
  const h=backend(currentWorkspaceId()), a=h && await h.resolve(session);
  if (!h || !a || (owner!==null && a.identity!==owner)) return "none";
  const m=await transferFor(a);
  if (!m || m.from.attempt!==a.attempt || m.stage==="aborted") return "none";
  if (m.stage!=="reserved") return "too-late";
  const end=await finishTransferSource(a,m,h);
  if (end!=="source") return "too-late";
  await h.unseal?.(m).catch(()=>undefined);
  return "cancelled";
}

/** 양쪽에서 고친 파일이 있어 멈춘 이동을 잇는다. 받는 쪽의 것은 그대로 두고 이 대화의 것은 새 폴더에 둔다. */
export async function moveBeside(session:string,owner:string):Promise<boolean> {
  const h=backend(currentWorkspaceId()), a=h && await h.resolve(session);
  if (!h || !a || a.identity!==owner) return false;
  const m=await transferFor(a);
  if (!m || m.from.attempt!==a.attempt || ["running","aborted"].includes(m.stage) || (await moveNote(m.id))?.held?.code!=="file-conflict") return false;
  await noteMove(m.id,{beside:true});
  nudges.delete(m.id);
  start(h,m);
  return true;
}

export interface PlaceChoice { place:Location; name:string; here:boolean; fit:boolean; why:string|null; os:string; isolated:boolean; cpus:number; memMb:number; asleep?:true }
/** 화면과 에이전트가 보는 현재 자리, 고를 수 있는 자리와 못 고르는 까닭, 진행 중인 이동. owner가 null이면 볼 수 있는 사람인지 부르는 쪽이 이미 보았다. */
export async function placeStatus(session:string,owner:string|null) {
  const h=backend(currentWorkspaceId());
  const a=h && await h.resolve(session);
  if (!h || !a || (owner!==null && a.identity!==owner)) return null;
  const name=async (p:Location)=>await h.placeName?.(p) ?? (p.kind==="central"?"중앙 컴퓨터":p.id);
  const [all,m,lease]=await Promise.all([h.seats(a),lastTransfer(a.run),a.place.kind==="node" ? leaseOf(a.run) : null]);
  const choices:PlaceChoice[]=await Promise.all(all.map(async (c:Candidate)=>{
    const here=samePlace(c.place,a.place);
    const need:MoveRequest={reason:"choice",remaining:"choice",destination:c.place,tools:[],chosen:true};
    const why=here ? "here" : c.blocked ?? unfit(a,need,c);
    return {place:c.place,name:await name(c.place),here,fit:!why,why,os:c.os,isolated:c.isolated,cpus:c.availableCpus,memMb:c.maxMb??c.availableMb,...(c.asleep ? {asleep:c.asleep} : {})};
  }));
  const open=m && !["running","aborted"].includes(m.stage) ? m : null, stuck=open?.stage==="reserved" && !open.lost && await cutOff(h,open.from.place);
  // 옮기는 도중 서버가 다시 떴다. 화면이 묻고 있으면 다음 정비(1분)까지 기다리지 않는다.
  if (open && !touched.has(open.id) && !nudges.has(open.id)) nudge(h,open.id);
  const note=m ? await moveNote(m.id) : null;
  const up=(p:Location)=>h.online?.(p) ? {up:true as const} : {}; // 끊긴 것이 아니라 세션만 멈춘 자리다
  return {place:a.place,name:await name(a.place),attempt:a.attempt,choices,
    move:open ? {id:open.id,stage:open.stage,to:open.to.place,toName:await name(open.to.place),lost:!!open.lost,...(open.lost ? up(open.from.place) : {}),since:open.created,held:stuck ? {code:"cut-off"} : note?.held??null,...(note?.beside || open.request.chosen || open.redirected ? {beside:true} : {}),
      ...(open.stage==="reserved" && note?.sealed===true ? {sealed:true} : {})} : null,
    ...(await failedMove(a.run,name)),
    last:m?.stage==="running" ? {id:m.id,from:m.from.place,fromName:await name(m.from.place),lost:!!m.lost,...(m.lost ? up(m.from.place) : {}),at:m.created} : null,
    guard:lease && lease.attempt===a.attempt && !lease.state.preparing ? {automatic:!lease.revoked,overdue:lease.expired && !h.online?.(a.place) && !h.settling?.(a.place) && !await h.resting?.(a.place),waiting:lease.state.waiting??null,
      unsaved:behind(lease) ? shortHeld(lease.state.confirmHeld) : null} : null};
}

/** 화면이 쓰는 칸만 보낸다. 그 밖의 까닭에는 오류 글이 들 수 있다. */
function shortHeld(h:unknown) {
  const {code,detail}=(h??{}) as {code?:unknown;detail?:{code?:unknown;path?:unknown}|null}, text=(v:unknown)=>typeof v==="string" ? v : undefined;
  return text(code)===undefined ? null : {code:text(code),detail:{code:text(detail?.code),path:text(detail?.path)}};
}
/** 마지막으로 고른 것이 접혔으면 그 까닭. 다시 고르면 사라진다. 사람 세션은 한동안만 보인다. */
async function failedMove(run:string,name:(p:Location)=>Promise<string>) {
  const r=await one(itemsPool,`SELECT move_id AS id,payload->'to'->'place' AS place,payload->'request' ? 'respec' AS respec,note->'failed' AS failed FROM org_execution_transfer WHERE id=(SELECT max(id) FROM org_execution_transfer WHERE run_ref=$1)
    AND stage='aborted' AND note ? 'failed' AND (run_ref NOT LIKE 'box-%' OR updated_at>now()-interval '1 hour')`,[run]);
  return r ? {failed:{id:String(r.id),...(r.respec ? {respec:true as const} : {}),to:r.place as Location,toName:await name(r.place),detail:r.failed as {code:string;path?:string}}} : {};
}

// 턴 완료 후에만 호출한다. 이동 예약이 없으면 원래 완료 처리를 그대로 진행한다.
// 기존 시도가 이미 무효화되었다면 늦은 결과는 완료로 처리하지 않는다.
export async function transferAtBoundary(source:{session:string}|{job:number}) {
  const h=backend(currentWorkspaceId());
  if (!h) return false;
  const id="session" in source ? source.session :
    (await one(itemsPool,"SELECT session_id FROM org_agent_job WHERE id=$1",[source.job]))?.session_id;
  if (typeof id!=="string") return false;
  const a=await h.resolve(id);
  if (!a || a.workspace!==currentWorkspaceId()) return false;
  const m=await transferFor(a);
  if (!m || m.from.attempt!==a.attempt) return false;
  nudges.delete(m.id);
  const result=await drive(h,m.id).catch(e=>{ logger.warn({err:(e as Error).message,move:m.id},"세션 이동이 중간에 멈췄다. 정비가 잇는다"); return "unknown"; });
  if ("job" in source) {
    // 결과 보고는 재시도 기회가 한정되어 있다. 저장 전이면 인계를 철회하고 원래 결과를 기록한다.
    // 이미 인계했다면 늦은 결과를 차단한다. DB가 불명확할 때만 판에서 다시 보고한다.
    const owner=await finishTransferSource(a,m,h);
    if (owner==="retry") throw new HttpError(503,"실행권을 확인할 수 없어 완료 처리를 재시도합니다.");
    return owner==="moved";
  }
  return result!=="absent" && result!=="aborted";
}


/** 옮기기로 하고 턴이 끝나기를 기다리는 세션이면 지금 떠날 수 있는지 다시 본다. 아직이면 잠시 더 본다. */
export async function lookAgain(session:string):Promise<void> {
  const h=backend(currentWorkspaceId()), a=h && await h.resolve(session), m=a && await transferFor(a);
  if (!h || !a || m?.stage!=="reserved" || m.from.attempt!==a.attempt) return;
  nudges.delete(m.id);
  await carryOn(h,m);
}

const REDIRECT_MS=60_000, WAIT_TURN_MS=12*60*60_000;
// 재기동 후에는 이미 저장이 끝나 실행권이 넘어간 이동만 자동으로 잇는다.
export async function recoverTransfers() {
  const h=backend(currentWorkspaceId());
  if (!h) return;
  for (const m of await pendingTransfers()) await carryOn(h,m)
    .catch(e=>logger.warn({err:(e as Error).message,move:m.id},"세션 이동을 다음 정비로 미룬다"));
}
/** 끊긴 것을 보고 고른 이동인가. 그러면 저장된 곳부터 다시 하기로 한 것이다. 고를 때 끊겨 있었거나, 그 컴퓨터가 더 쓰지 못하게 된 다음에 골랐다. */
export const knewCut=async(m:Transfer,l:Pick<LeaseRow,"leaseUntil">)=>m.request.chosen===true && (m.created>=l.leaseUntil+LEASE_GRACE_MS || (await moveNote(m.id))?.cut===true);
/**
 * 떠날 컴퓨터가 끊겼으면 기다려도 알려 올 곳이 없다. 그 컴퓨터가 더 쓰지 못하게 된 때부터는 마지막 확정 지점에서 고른 곳으로 잇는다(#6895).
 * 이을 수 없으면 거짓이고, 그 컴퓨터를 기다리다 예약이 끝나면 접는다. 켜 보아도 붙지 않는 꺼 둔 자리(tried)는 끊긴 것과 같다.
 */
async function leaveLost(h:TransferBackend,m:Transfer,tried=false):Promise<boolean> {
  if (m.stage!=="reserved" || m.lost || m.request.respec || !await cutOff(h,m.from.place,tried)) return false;
  const l=await leaseOf(m.from.run);
  if (!l || l.revoked || l.attempt!==m.from.attempt || l.leaseUntil+LEASE_GRACE_MS>h.now()) return false;
  const force=tried && m.request.chosen===true && (!behind(l) || await knewCut(m,l)) && !await h.discarded?.(m.from.run);
  return ["started","stale"].includes(await takeOver(l,force));
}
// 예약만 있는 턴은 아직 작업 중일 수 있다. 자리를 붙들어 둔 채 턴이 끝나기를 기다린다. 이미 끝난 실행이면 접는다.
async function carryOn(h:TransferBackend,m:Transfer):Promise<void> {
  if (await leaveLost(h,m)) return;
  const rests=m.stage==="reserved" && !m.lost && m.seat.expiresAt>h.now() && await h.current(m.from)!=="cancelled" ? await h.idle?.(m.from) ?? null : true;
  if (!rests) {
    nudge(h,m.id); // 끝났다는 보고와 이 확인이 엇갈릴 수 있다. 잠시 더 보고, 그다음은 보고를 기다린다.
    await reopen(h,m,rests===false);
    if (m.request.chosen) await tellWhy(h,m);
    if (m.seat.expiresAt-h.now()<5*60_000 && h.now()-m.created<WAIT_TURN_MS) {
      const seat=await h.reserve(m.to,m.request);
      if (seat && !await extendSeat(m,seat)) await h.release(seat);
    }
    return;
  }
  const result=await drive(h,m.id);
  if (result==="waiting-checkpoint") await leaveLost(h,m,true); // 쓰지 않아 꺼 둔 자리면 방금 켜 보았다.
  if (result==="waiting-destination" || result==="waiting-start") await reroute(h,m.id);
}

// 원본은 이미 끝났는데 고른 자리가 받지 못한다. 잠깐이면 기다리고, 계속되면 중앙에서, 중앙도 안 되면 원래 자리에서 잇는다. 둘 다 안 되면
// 같은 자리를 새 시도로 다시 연다. 한 번 띄우다 만 시도는 그 컴퓨터가 다시 받지 않는다. 거듭 실패하면 간격을 넓힌다.
async function reroute(h:TransferBackend,id:string) {
  const m=await transferJournal().load(id);
  if (!m || (m.stage!=="stopped" && m.stage!=="starting")) return;
  if (m.stage==="starting" && await h.preparing?.(m)) return;
  const note=await moveNote(id);
  const since=typeof note?.stuckAt==="number" ? note.stuckAt : h.now();
  if (note?.stuckAt===undefined) await noteMove(id,{stuckAt:since});
  const tried=Number((await one(itemsPool,"SELECT count(*) AS n FROM org_execution_transfer WHERE run_ref=$1 AND from_attempt=$2 AND payload ? 'checkpoint'",[m.from.run,m.from.attempt]))?.n ?? 1);
  if (h.now()-since<REDIRECT_MS*2**Math.min(5,Math.max(0,tried-2))) return;
  // 사양을 바꾸려던 것이면 먼저 그 자리에서 원래 사양으로 연다. 그 밖에는 방금 실패한 자리를 맨 뒤로 미룬다. 둘 다 안 될 때 그 자리가 돌아왔을 수 있다.
  const order:Location[]=[...(m.request.respec ? [m.from.place,{kind:"central" as const}] : [{kind:"central" as const},m.from.place]),m.to.place];
  const unique=order.filter((p,i)=>order.findIndex(x=>samePlace(x,p))===i), last=(p:Location)=>!m.request.respec && samePlace(p,m.to.place);
  const targets=[...unique.filter(p=>!last(p)),...unique.filter(last)];
  for (const place of targets) {
    const next=await transfers(transferJournal(),h).redirect(id,randomUUID(),randomUUID(),place);
    if (next==="waiting-stop" || next==="conflict") return;
    if (!next) continue;
    await noteMove(next.id,{redirectedFrom:m.to.place});
    logger.warn({move:id,next:next.id,session:m.from.run,to:place},"고른 자리에서 열지 못해 다른 자리에서 잇는다");
    await drive(h,next.id);
    return;
  }
}

/** 끝난 턴이 둘 이상 중앙에 남지 않았다. 하나까지는 다시 해도 되지만, 그보다 많으면 끝낸 일을 되풀이하지 않고 그 컴퓨터를 기다린다. */
export const behind=(l:LeaseRow)=>Number(l.state.missed ?? 0)>=2;
/**
 * 갱신이 끊긴 시도를 다른 컴퓨터가 이어받는다. 하던 일이 있을 때만 한다. 쉬던 세션은 그 컴퓨터가 돌아오면 그대로 이어지므로 표시만 남긴다.
 * force는 사람이 끊긴 세션에 말을 걸었거나 직접 이어받기를 고른 경우다.
 */
export async function takeOver(l:LeaseRow,force=false):Promise<"started"|"idle"|"unconfirmed"|"behind"|"login"|"unavailable"|"stale"> {
  const h=backend(currentWorkspaceId());
  if (!h) return "unavailable";
  // 기록을 남기지 않기로 바뀐 세션이다. 이어받지 않고 임대만 없앤다. 회수하면 돌아온 컴퓨터가 그 세션을 끈다. 이미 떠난 이동은 끝까지 간다.
  if (await h.unkept?.(l.run) && !["fenced","stopped","starting"].includes((await lastTransfer(l.run))?.stage ?? "")) { await dropLease(l); return "unavailable"; }
  const a=await h.resolve(l.run);
  if (!a || a.attempt!==l.attempt || a.place.kind!=="node" || a.place.id!==l.node) {
    // 세션이 끝났거나 이미 다른 자리로 갔다. 남은 임대를 거둔다. 지금 그 자리에서 열고 있는 이동의 것이면 그 이동이 정한다.
    const m=await lastTransfer(l.run);
    if (!m || m.to.attempt!==l.attempt || m.stage==="aborted") await revokeLease(itemsPool,{run:l.run,attempt:l.attempt,place:{kind:"node",id:l.node}});
    return "stale";
  }
  // 쓰지 않아 꺼 둔 자리는 끊긴 것이 아니다. 할 일이 생기면 그 자리를 켠다. 버린 세션은 되살리지 않는다. 사람이 말을 걸었거나 중앙을 골랐으면 잇는다.
  if (!force && (await h.resting?.(a.place) || await h.discarded?.(l.run))) { await noteLease(l.run,l.attempt,{waiting:"idle"}); return "idle"; }
  const open=await transferFor(a), idle=!await h.pendingWork?.(a,l);
  let leaving:Transfer|null=null;
  if (open && open.from.attempt===a.attempt && !["running","aborted"].includes(open.stage)) {
    // 계획한 이동 도중에 끊겼다. 실행권을 거둔 뒤면 그 이동이 끝까지 간다. 예약만 했으면 확정 지점에서 가려던 곳으로 간다. 사양만 바꾸려던 것이면 접는다.
    if (open.lost || open.stage!=="reserved") { await drive(h,open.id); return "started"; }
    if (!open.request.respec) leaving=open;
    else if (await finishTransferSource(a,open,h)!=="source") return "stale";
  }
  if (!leaving && picking(l.run)) return "idle"; // 사람이 지금 컴퓨터를 고르고 있다. 자리를 잡으면 그곳에서 잇는다.
  if (!force && !leaving && idle) { await noteLease(l.run,l.attempt,{waiting:"idle"}); return "idle"; }
  const last=await sessionPoint(a);
  const checkpoint=last?.checkpoint ?? await queuedTalk(a,l);
  if (!checkpoint) { await noteLease(l.run,l.attempt,{waiting:"unconfirmed",waitingAt:h.now()}); return "unconfirmed"; }
  if (last && !force && behind(l) && !(leaving && await knewCut(leaving,l))) { await noteLease(l.run,l.attempt,{waiting:"behind"}); return "behind"; }
  // 답을 하던 도중의 지점이면 남은 일이 있다. 그 뒤에 사람이 멈췄거나 답을 마쳤으면 그렇다고 알린다.
  const {halfway,bytes}=checkpoint.seal ?? {}, over=!halfway ? undefined : typeof l.state.stopMark==="number" && l.state.stopMark>=bytes! ? "stopped" as const : l.state.phase==="idle" ? "ended" as const : undefined;
  const lost:Lost={at:h.now(),leaseUntil:l.leaseUntil,confirmed:last?.id??checkpoint,...(idle && !halfway && l.state.settled!==false?{idle:true as const}:{}),...(over?{over}:{}), // 띄워 둔 서버가 있었으면 이어지지 않는다고 알린다
    ...(Array.isArray(l.state.dropped) && l.state.dropped.length?{dropped:l.state.dropped.map(Number)}:{})};
  const ways=transfers(transferJournal(),h), plan=(to:Pick<MoveRequest,"destination"|"chosen">)=>ways.plan(randomUUID(),randomUUID(),a,{reason:"node-lost",remaining:"끊긴 턴을 이어서 진행한다",tools:[],...to},lost);
  // 잡아 둔 자리를 그대로 쓴다. 그 자리를 더 쓸 수 없으면 접고 다시 고른다.
  const kept=leaving && await ways.lose(leaving,lost);
  if (leaving && !kept) {
    const now=await transferFor(a); // 같은 끊김을 다른 확인이 먼저 이어받았을 수 있다.
    if (now?.lost && now.from.attempt===a.attempt) { await drive(h,now.id); return "started"; }
    if (await finishTransferSource(a,leaving,h)!=="source") return "stale";
  }
  // 사람 세션의 후보는 중앙이 먼저다. 중앙이 받지 못하면 허용된 격리 컴퓨터까지 본다.
  const m=kept || leaving && await plan({destination:leaving.to.place,...(leaving.request.chosen?{chosen:true as const}:{})}) ||
    await plan(a.run.startsWith("box-") ? {} : {destination:{kind:"central"}});
  if (!m) {
    // 같은 끊김을 다른 확인이 먼저 이어받고 있으면 자리를 잡지 못한다. 이동은 실행마다 하나다. 이을 수 없다고 답하면 부른 쪽이 그 실행을 실패로 끝낸다.
    const other=await lastTransfer(l.run);
    if (other?.lost && other.from.attempt===l.attempt && other.stage!=="aborted") { await drive(h,other.id); return "started"; }
    // 로그인하면 풀리는 것은 가려서 알린다. 로그인은 여기에 알려 오지 않으므로 가끔 다시 본다(overdueLeases).
    const waiting=(await h.seats(a)).find(c=>c.place.kind==="central")?.blocked==="login" ? "login" as const : "unavailable" as const;
    await noteLease(l.run,l.attempt,{waiting,waitingAt:h.now()});
    return waiting;
  }
  await noteLease(l.run,l.attempt,{waiting:null});
  logger.warn({session:l.run,node:l.node,move:m.id,to:m.to.place,confirmed:last?.at,talkOnly:!last},"노드가 끊겨 다른 컴퓨터가 이어받는다");
  await drive(h,m.id);
  return "started";
}
const STARTED=Date.now()-process.uptime()*1000;
/** 방금 다시 뜬 게이트웨이는 노드가 다시 붙어 갱신할 틈을 준다. 그 전에 보면 멀쩡히 도는 세션이 모두 끊긴 것으로 보인다. */
export async function takeOverOverdue(now=Date.now()) {
  if (now-STARTED<LEASE_MS+LEASE_GRACE_MS) return;
  for (const l of await overdueLeases()) await takeOver(l).catch(e=>logger.warn({err:(e as Error).message,session:l.run},"이어받기를 다음 정비로 미룬다"));
}
