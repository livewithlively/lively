// #6827. 격리 실행(게스트)은 붙어 있는데 그 안의 세션만 혼자 사라졌을 때, 같은 자리에서 같은 번호로 다시 열고 하던 일을 잇게 한다.
//
// 게스트의 세션은 저마다 제 컨테이너에서 돈다. 컨테이너째 사라지면 안에서 까닭을 알릴 틈이 없다. 게스트가 밖에서 적어 둔 것을 읽는다. 대화 원문과
// 파일은 그 컴퓨터에 그대로 있으므로 중앙이 확정한 지점으로 되감아 이어받는 것(#6706)보다 그 자리에서 다시 여는 쪽이 잃는 것이 적다.
//
// 다시 열지 못하면 임대를 그대로 둔다. 곧 끝나고 중앙이 이어받는다. 늦게 뜬 것이 있어도 이으라는 말을 듣지 못해 아무 일도 하지 않으므로, 그 사이
// 같은 일이 두 곳에서 돌지 않는다. 하던 일이 없던 세션은 까닭만 적는다. 말을 걸면 이어서 열린다.
import { dataStores } from "../db/data-stores.js";
import type { LivelyUser } from "../context.js";
import { inspectSeat } from "../capabilities/session-resources.js";
import { itemsPool, one, q, withTx } from "../db/client.js";
import { logger } from "../log.js";
import { isGuestNode, nodeOnline, nodeRpc, nodeSessionGone, onNodeVanished, stopWasAsked } from "../node/registry.js";
import { normalizeSessionKind } from "../sessions/session-kind.js";
import { getSessionState, markSessionEnded } from "../sessions/session-state.js";
import { STOP_RULE_HARNESSES, type SessionInfo } from "../terminal/catalog.js";
import { forgetMintedTokens } from "../terminal/node-session-token-backfill.js";
import { revokeSessionHookToken } from "../terminal/profiles.js";
import { restoreKey, restoreSerial } from "../terminal/restore-line.js";
import { restoreModelPlan } from "../terminal/resume-plan.js";
import { prepareRemoteAppSession, requireCreatableNode } from "../terminal/session-launch.js";
import { tell, type BoxRow } from "./box-driver.js";
import { boxes, boxRow, deliverQueued, discarded, launch, listedAt, MOVABLE_HARNESSES, noteSeat, settledAt } from "./box-live.js";
import { dropLease, leaseOf, noteLease, observedPhaseAt, renewLeases, type LeaseRow } from "./execution-lease.js";
import { holdConfirm, lastHeard, pendingWork, phaseState, restoreGate, stopReach } from "./execution-watch.js";
import { REOPENED, reopenedText, suddenEnd, type SuddenEnd } from "./transfer-texts.js";
import type { Attempt } from "./turn-transfer.js";

export interface Reopening { did:"reopened"|"lost"|"none"; why:string }

let bound=false;
export function bindReopening():void {
  if (bound) return;
  bound=true;
  onNodeVanished((node,gone)=>{
    // 사람의 컴퓨터에서 바로 도는 세션은 그 사람이 터미널에서 끝낸 것과 가를 수 없다. 격리 실행의 세션만 다룬다.
    if (!isGuestNode(node)) return;
    const since=Date.now();
    // 사라진 것을 안 이 순간 줄부터 선다. 열려 있던 터미널 화면도 같은 때에 복원을 부른다. 뒤에 선 쪽은 이미 살아난 세션을 본다.
    for (const seen of gone) void restoreSerial.run(restoreKey(seen.id),()=>reopenHere(node,seen,since)).then(async r=>{
      logger.info({session:seen.id,node,did:r.did,why:r.why},"혼자 사라진 세션");
      if (r.did==="reopened") await deliverQueued(seen.id,{kind:"node",id:node});
    }).catch(e=>logger.warn({session:seen.id,node,err:(e as Error).message},"혼자 사라진 세션을 다시 열지 못했다"));
  });
}

const ASK_MS=[1_500,3_000,6_000];
/** 붙어 있는 그 컴퓨터가 이 세션이 없다고 답했나. 목록은 잠깐 비어 올 수 있어 근거가 되지 않는다. 답을 얻지 못했으면 null이다. */
async function gone(node:string,id:string):Promise<boolean|null> {
  for (const ms of ASK_MS) {
    await new Promise(f=>setTimeout(f,ms));
    const said=nodeOnline(node) ? await nodeSessionGone(node,id) : null;
    if (!nodeOnline(node)) return null; // 꺼지는 중이다. 끊긴 컴퓨터의 세션은 임대가 다룬다.
    if (said!==null) return said;
  }
  return null;
}

const READ_MS=[0,1_000,3_000];
/** 그 컴퓨터에 있는 대화 원문에서 알아낸다. 바쁜 컴퓨터는 한두 번 답하지 못할 수 있어 몇 번 다시 읽는다. 끝내 읽지 못하면 null이다. */
async function fromTalk<T>(run:string,read:(run:string)=>Promise<T>):Promise<T|null> {
  let err="";
  for (const ms of READ_MS) {
    if (ms) await new Promise(f=>setTimeout(f,ms));
    try { return await read(run); } catch (e) { err=(e as Error).message; }
  }
  logger.warn({session:run,err},"꺼진 세션이 하던 일을 대화 원문에서 확인하지 못했다");
  return null;
}

/** 같은 단계를 훅과 목록이 저마다 알린다. 시각의 차이가 이보다 작으면 같은 보고다. */
const SAME_MS=5_000;
/**
 * 답 없이 이만큼 아무 줄도 적히지 않은 말은 취소하고 두고 간 것이다. 첫 답이 적히기까지는 길어야 2분이었다(말 546개). 오래 생각하는 턴도 넘지 않게
 * 넉넉히 잡는다. 말을 보내자마자 컴퓨터가 이보다 오래 잠들었다면 하던 일도 두고 간 말로 본다. 그때는 꺼졌다고만 적고, 말을 걸면 이어진다.
 */
const LEFT_MS=30*60_000;
/**
 * 사라지기 직전에 하던 일이 있었나. 들은 말 가운데 가장 나중 것으로 보고, 들은 말로는 알 수 없는 것을 원문에서 확인한다. 같은 보고면 앞에 적은 쪽을
 * 쓴다. 띄워 둔 서버만 남은 것과 AI가 기다리는 작업은 앞의 둘만 가려 준다.
 *
 * 쉬는 중이라고 들었거나 아무 말도 듣지 못했어도 원문에 끝나지 않은 턴이 있으면 일하던 것이다. 새 일을 시작했다는 보고는 닿지 않을 수 있다. 훅은 사람을
 * 붙들지 않으려고 답을 잠깐만 기다리고, 같은 보고를 1분 안에 되풀이하지 않는다.
 *
 * 답이 나오기 전에 취소한 말은 일하던 것이 아니다. 멈추기를 눌렀을 때 알아 둔다(stopPressed). 그때 연결이 끊겨 알지 못했으면 누른 뒤로 아무 줄도 적히지
 * 않은 것으로, 그사이 서버가 다시 떠서 잊었으면 답 없이 오래 남은 것으로 안다. 일하는 중이라고 들었어도 사람이 멈춘 턴이면 다시 시키지 않는다. 하네스는
 * 턴이 멈춘 것을 알려 오지 않는다. 원문을 끝내 읽지 못하면 들은 말을 따른다. 멈춘 턴에서 꺼지는 일보다 일하다 꺼지는 일이 훨씬 많고, 맡긴 임대가 있으면
 * 열지 않고 두어도 중앙이 그 말대로 이어받는다.
 */
async function working(a:Attempt,l:LeaseRow|null,seen:SessionInfo):Promise<boolean> {
  const r=seen.lastReport, said:Record<string,unknown>[]=[lastHeard(a.run),typeof l?.state.phase==="string" ? l.state : null,
    r ? phaseState({phase:r.phase,bg:r.bg??null,wake:r.wake??null,cron:r.cron??null,harness:a.harness,at:r.at*1_000}) : null,
    seen.working || seen.awaiting ? {phase:"busy",phaseAt:0} : null].filter(x=>x!==null);
  const last=said.length ? said.reduce((x,y)=>Number(y.phaseAt)>Number(x.phaseAt)+SAME_MS ? y : x) : null;
  const left=(run:string)=>boxes.unanswered(run,Math.max(Date.now()-LEFT_MS,stopReach(run)));
  if (!last || last.settled===true || last.resting===true) return !!last && await pendingWork(a,{state:last}) ||
    await fromTalk(a.run,async run=>await boxes.unfinished(run,said.find(x=>x.cancelled)?.cancelled)===true && !await left(run))===true;
  const cut=await fromTalk(a.run,async run=>(await boxes.stopped(run,true))?.end===true || !!await left(run));
  const at=cut ? await observedPhaseAt(a.run) : null;
  return pendingWork(a,{state:at!==null ? {...last,resting:true,phaseAt:at} : last});
}

/** 사라진 까닭이 그대로면 다시 열어도 또 사라진다. 한 시간에 두 번까지만 되살린다. */
const AGAIN=2;
const lately=async(id:string)=>Number((await one(itemsPool,
  "SELECT count(*) AS n FROM org_session_outbox WHERE session_id=$1 AND created_at>now()-interval '1 hour' AND starts_with(text,$2)",[id,REOPENED]))?.n ?? 0);

async function open(node:string,r:BoxRow,conversation:string,flags:Record<string,string>):Promise<SessionInfo> {
  await requireCreatableNode(r.owner,node,r.harness); // 새 세션처럼 노드 사용 권한과 빌려 쓸 중앙 로그인을 먼저 확인한다.
  forgetMintedTokens(node,r.id); // 곧 같은 번호로 새로 굽는다. 사라진 세션의 것으로 알고 거두지 않게 한다.
  const o=await launch(r,{place:{kind:"node",id:node}},conversation), input=await prepareRemoteAppSession({...o.input,flags,resumeAsIs:true},r.owner); // 이으라는 말을 넣는다. 창 앞에서 사람을 기다리지 않는다.
  return nodeRpc<SessionInfo>(node,input.appId ? "createAppSession" : "create",{user:o.user,input,invites:o.invites});
}

/** 까닭을 기다려 주는 시간. 답이 늦다고 이으라는 말을 미루지 않는다. */
const WHY_MS=5_000;
/** 사라진 것을 안 때보다 이만큼 앞서 적힌 것까지 이번에 꺼진 까닭으로 본다. 치운 다음에 목록이 온다. */
const EARLY_MS=60_000;
/** 그 컴퓨터가 적어 둔 까닭. 세션 번호로 적어 두므로 다시 연 자리에 묻는다. */
async function whyGone(node:string,r:BoxRow,since:number):Promise<SuddenEnd|null> {
  let late:NodeJS.Timeout|undefined;
  const said=await Promise.race([inspectSeat({session:r.id,node,run:null},{userId:r.owner} as LivelyUser),new Promise<null>(f=>{ late=setTimeout(f,WHY_MS,null); })])
    .catch(()=>null).finally(()=>clearTimeout(late));
  return suddenEnd(said,Date.now()-since+EARLY_MS);
}

/** 이 세션의 실행권. 접은 이동은 가려던 자리의 시도를 거둔 임대로 남긴다(banLease). 이 세션의 시도가 아니므로 없는 것으로 본다. */
const leaseHere=async(id:string,a:Attempt|null)=>{ const l=await leaseOf(id); return l?.revoked && a && l.attempt!==a.attempt ? null : l; };

/** 여는 동안 임대를 대신 늘리는 간격. */
const HOLD_MS=20_000;
/** 하던 확정을 기다려 주는 시간. 폴더가 크면 오래 걸린다. 확정하는 세션에는 임대가 있으므로 더 걸리면 열지 않고 중앙에 맡긴다. */
const QUIET_MS=60_000;
/** 새로 뜬 세션이 그 컴퓨터의 목록에 오르기를 기다리는 시간. 목록은 3초마다 온다. */
const LIST_MS=5_000;
/** since는 사라진 것을 안 때다. 그 뒤로 사람이 끝내기로 했는지 본다. */
export async function reopenHere(node:string,seen:SessionInfo,since:number):Promise<Reopening> {
  const confirm=holdConfirm(seen.id);
  try { return await reopen(node,seen,since,confirm.quiet); } finally { confirm.free(); }
}
async function reopen(node:string,seen:SessionInfo,since:number,quiet:(ms:number)=>Promise<boolean>):Promise<Reopening> {
  const id=seen.id, none=(why:string):Reopening=>({did:"none",why});
  if (await gone(node,id)!==true) return none("unconfirmed");
  const r=await boxRow(id), s=await getSessionState(id);
  if (!r || !s || normalizeSessionKind(s.kind)!=="human" || s.discovered && !s.root_key) return none("not-ours");
  const a=await boxes.resolve(id), l=await leaseHere(id,a), why=s.end_note?.why;
  // 다시 열 까닭이 없어졌나. 까닭은 그렇게 만든 쪽이 적는다. 여는 데 오래 걸리므로 연 다음에도 같은 것을 본다. 버린 세션의 임대는 두어도 중앙이 잇지 않는다(discarded).
  const over=async():Promise<"ended"|"moved"|null>=>{
    const now=await boxRow(id);
    if (!now || now.exited || stopWasAsked(node,id,since) || await discarded(id)) return "ended";
    return now.node_id!==node || now.superseded || (await leaseHere(id,a))?.revoked || await restoreGate(id,0)!=="go" ? "moved" : null;
  };
  const no=await over();
  if (no) return none(no);
  // 셸처럼 끝을 알리지 않는 판은 사람이 끝낸 것과 가를 수 없다. 하네스가 끝나고 셸만 남아 있던 것도 끝난 것이다. 오류로 끝난 것은 아니다. 런처가 까닭을
  // 알리는 동안에도 목록에는 셸만 남은 것으로 오른다.
  if (!STOP_RULE_HARNESSES.has(r.harness)) return none("unreported");
  if (l && (l.node!==node || a && l.attempt!==a.attempt)) return none("moved");
  // 다시 할 일이 없으면 임대에도 그렇게 적는다. «일하는 중»으로 남으면 임대가 끝난 다음 중앙이 이어받아 그 일을 한다.
  const rest=async()=>{
    const at=l && await observedPhaseAt(id);
    if (l && at!==null) await noteLease(id,l.attempt,{resting:true,phaseAt:at});
  };
  if (why!=="harness_crash" && (why || seen.agentState==="exited")) {
    if (!why || why==="harness_exit") await rest(); // 뜨지 못한 것과 앞서 다시 열지 못한 것은 하던 일이 남아 있을 수 있다. 중앙에 맡긴다.
    return none("ended");
  }
  const lost=async(why:string):Promise<Reopening>=>{ await markSessionEnded(id,{why:"lost"},{owner:r.owner,created:Number(s.created)||0}); return {did:"lost",why}; };
  // 기록을 남기지 않는 세션도 여기서 빠진다. 사람이 멈춘 턴인지 확인할 원문을 읽지 않으므로 이으라고 할 수 없다.
  const conversation=r.conversation;
  if (!a || !conversation || !MOVABLE_HARNESSES.includes(r.harness)) return lost("cannot-continue");
  if (!await working(a,l,seen)) { await rest(); return lost("resting"); }
  // 원문을 보고서야 안 일이면 임대에는 아직 쉬는 중으로 적혀 있다. 고쳐 적어야 다시 열지 못했을 때 중앙이 그 일을 잇는다.
  if (l && !await pendingWork(a,l)) await noteLease(id,l.attempt,{phase:"busy",settled:false,resting:false});
  if (await lately(id)>=AGAIN) return lost("again");

  // 새로 뜬 하네스가 원문에 적기 전에 읽는다. 읽지 못했다고 다시 열기를 미루지는 않는다.
  const unread=await boxes.unread(id).catch(e=>{ logger.warn({session:id,node,err:(e as Error).message},"꺼진 AI가 읽지 못한 말을 찾지 못했다"); return [] as string[]; });
  // 여는 동안 임대가 끝나면 중앙이 같은 대화를 이어받는다. 그 컴퓨터는 사라진 세션의 임대를 늘리지 않으므로 대신 늘린다. 이 서버가 도중에 꺼지면
  // 늘리는 쪽이 없어져 중앙이 이어받는다.
  const hold=async()=>!l || (await renewLeases(node,[l])).has(l.attempt);
  if (!await hold()) return none("moved");
  // 돈다고 적는 것과 이으라는 말을 한꺼번에 남긴다. 마지막으로 살핀 다음에 사람이 끝냈으면 아무것도 고치지 않는다.
  const goOn=(dir:string|undefined,end:SuddenEnd|null)=>withTx(async c=>{
    if (!await noteSeat(c,r,node,dir,true)) return false;
    if (l) await dropLease(l,c); // 새로 뜬 판은 이 임대를 모른다. 남겨 두면 곧 끝나 중앙이 이어받는다. 다음 단계 보고가 새로 맡긴다.
    // 앞서 다시 연 세션이 말을 다 듣기 전에 또 사라졌으면 그때 넣은 것이 아직 줄에 있다. 같은 말을 두 번 하지 않는다.
    await dataStores.agents(c).query("UPDATE org_session_outbox SET status='sent',delivered_at=now(),updated_at=now() WHERE session_id=$1 AND status='queued' AND starts_with(text,$2)",[id,REOPENED]);
    const inLine=new Set((await q(c,"SELECT text FROM org_session_outbox WHERE session_id=$1 AND status='queued'",[id])).map(x=>String(x.text)));
    for (const said of [reopenedText(end),...unread.filter(t=>!inLine.has(t))].reverse()) await tell(c,id,said); // 밀린 말의 앞에 하나씩 세우므로 뒤에서부터 넣는다
    return true;
  });
  // 열고 나서 정말 있는지 본다. 답만 잃고 떠 있을 수 있고, 목록에 오르기 전에 또 사라졌을 수도 있다. 목록에 없던 세션이 사라진 것은 아무도 알리지 않는다.
  const tryOpen=async()=>{
    let up:{id:string;dir?:string}={id}, err:string|null=null;
    try { up=await open(node,r,conversation,restoreModelPlan(s,{resume:conversation},undefined).flags); } catch (e) { err=(e as Error).message; }
    return {up,err,gone:!err && (up.id!==id || await listedAt(node,id,LIST_MS)) ? false : await gone(node,id)};
  };
  const beat=setInterval(()=>void hold().catch(()=>undefined),HOLD_MS);
  try {
    if (!await quiet(QUIET_MS)) return await lost("confirming");
    let now=await tryOpen();
    if (now.gone===true && !now.err && !await over()) now=await tryOpen(); // 뜨자마자 또 사라졌다. 한 번 더 연다.
    if (now.gone===null) return none("unreachable");
    const up=now.gone ? null : now.up;
    // 여는 사이에 사람이 끝냈거나 버렸거나, 다른 자리로 떠났다. 다른 번호로 뜬 것도 이 대화의 자리가 아니다.
    const ok=up?.id===id, end=ok ? await whyGone(node,r,since) : null, late=await over() ?? (ok && !await goOn(up.dir,end) ? "ended" : null);
    if (up && (late || !ok)) await nodeRpc(node,"kill",{user:{userId:r.owner},id:up.id}).catch(()=>undefined);
    // 다른 자리로 떠났으면 그 자리의 토큰도 번호가 같다. 거기서 새로 구울 때 여기서 구운 것이 죽으므로 두고 간다.
    if (late!=="moved" && (late || !ok)) await revokeSessionHookToken(id).catch(()=>undefined);
    if (late) return none(late);
    if (!ok) return await lost(now.err ?? (up ? "other-id" : "gone-again"));
    await settledAt(r,node);
    return {did:"reopened",why:end?.why ?? s.end_note?.why ?? "vanished"};
  } finally { clearInterval(beat); }
}
