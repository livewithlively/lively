// #6686. 중앙에 이미 있는 원본을 사용한다. 별도 임시 사본이나 보존 기간을 우회하는 백업을 만들지 않는다.
// 원본이 삭제·변경되면 재개를 보류한다. 저장 시점은 이전 실행권을 거두는 장부의 단일 UPDATE다.
import { isDeepStrictEqual } from "node:util";
import { itemsPool, one, q, withTx, type Db } from "../db/client.js";
import { logger } from "../log.js";
import { currentWorkspaceId } from "./ports.js";
import type { Tx } from "./store.js";
import { inId } from "./plan.js";
import type { Attempt, Checkpoint, Seal, Transfer } from "./turn-transfer.js";
import { isDigest, sha256, unreadOf, versionOf, type FileDigest, type Said } from "./transfer-artifacts.js";
import { readTalk, talkAt, TALK_MAX, type Talk } from "./talk-log.js";
import type { LeaseRow } from "./execution-lease.js";

/** 작업 폴더를 옮기지 않는 판. 빈 폴더와 다르다. */
export const NO_FILES=sha256("lively:no-files");

export interface ProjectVersion { project:number|null; digest:string }
export interface TurnReceipt {
  session:string; transcript:FileDigest; files:ProjectVersion;
  unknownWrites:number; runningJobs:number; conflicted:boolean;
  /** 대화 곁에 따로 저장된 파일(긴 도구 결과, 하위 에이전트 기록). 내용은 확정 저장소에 있고 여기서는 판과 이름만 본다. */
  side?:{digest:string; names?:string[]};
}

export interface VerifiedTurn {
  conversation:string;
  transcript:Talk;
  // 새 입력은 이 번호 다음부터 원래 입력함에서 읽는다. 이전에 대기 중이었던 번호도 그 입력함이 전달한다.
  inputSeq:number;
  pendingInputIds:readonly number[];
  openWaitIds:readonly string[];
  /** 끊긴 턴에 전달했지만 결과를 확정하지 못한 입력. 순서대로 다시 전달한다. */
  replayInputIds:readonly number[];
}

/** 확정 지점을 만들지 못했다. why는 어느 조건인지만 적고 대화나 파일의 내용은 담지 않는다. 남기지 않으면 어디서 막혔는지 밖에서 가릴 수 없다. */
class Unsettled extends Error { constructor(readonly why:string) { super("incomplete-transfer-checkpoint"); } }
function check(ok:unknown,why="state"):asserts ok {
  if (!ok) throw new Unsettled(why);
}
// 그 밖의 오류는 글에 입력값이 섞일 수 있어 번호만 적는다.
const whyOf=(e:unknown)=>e instanceof Unsettled ? e.why : /^[\w-]{1,40}$/.test(String((e as {code?:unknown}).code??"")) ? String((e as {code?:unknown}).code) : "error";

// session_log 의 원본 바이트 길이, 각 조각의 연속성, 최종 파일 지문을 모두 맞춘다.
// 화면용 session_msg나 최근 N줄만 담는 꼬리로 대신하지 않는다.
// lost면 확정한 길이까지만 읽는다. 그 뒤에 올라온 줄은 끝나지 않은 턴이라 되감는다.
async function boxLog(db:Db,a:Attempt,receipt:TurnReceipt,lost:boolean) {
  check(a.run===a.conversation && a.run.startsWith("box-") && receipt.session===a.run);
  // 원문이 어느 자리의 이름으로 있는지는 정해져 있지 않다. 새 자리로 옮겨 적다 멈췄을 수도, 옮겨 온 지점이라 앞자리에 있을 수도 있고, 전에 들른
  // 자리에는 그때까지의 짧은 원문이 남아 있다. 이 세션이 다닌 자리에서 찾아 길이와 지문이 맞는 것만 쓴다.
  // 노드에서 연 세션은 하네스의 첫 보고가 세션 행보다 먼저 올 수 있다. 그 대화 번호는 매핑에만 있다(box-live의 row와 같은 순서로 찾는다).
  const node=a.place.kind==="node" ? a.place.id : "", want=receipt.transcript.bytes;
  for (const {bytes:_bytes,node_id:at,...scope} of await q(db,`SELECT s.session_id AS conversation, b.project_id, l.bytes, l.node_id
    FROM org_session_state b JOIN session s ON s.session_id=COALESCE(b.claude_session_id,(SELECT conv_uuid FROM org_node_session_map WHERE box_id=b.id)) AND s.owner=b.owner AND s.harness=b.harness AND s.parent_session_id IS NULL
    JOIN session_log l ON l.node_id=s.node_id AND l.session_id=s.session_id
    WHERE b.id=$1 AND b.owner=$3 AND b.harness=$4 AND NOT b.incognito AND b.exited_at IS NULL
      AND (s.node_id=$2 OR s.node_id IN (SELECT COALESCE(payload->e->'place'->>'id','') FROM org_execution_transfer, unnest(ARRAY['from','to']) e WHERE run_ref=$1))
      AND (l.bytes=$5 OR $6 AND l.bytes>$5)
      AND b.superseded_by IS NULL AND NOT EXISTS (
        SELECT 1 FROM session_purged p WHERE p.node_id=s.node_id AND p.session_id=s.session_id)
    ORDER BY s.node_id=$2 DESC, l.bytes=$5 DESC, l.bytes DESC LIMIT 8 FOR SHARE OF b,s,l`,[a.run,node,a.identity,a.harness,want,lost])) {
    // 여기서 잡은 session_log 행이 원문을 고정한다. 조각을 더하거나 옮기거나 지우는 쪽은 모두 이 행을 함께 고친다.
    const talk=await readTalk(db,at,scope.conversation,a.harness,want);
    // 초대·승인 방식·모델은 그 사이 바뀔 수 있고, 새 자리는 지금 값으로 연다. 대화와 프로젝트가 같은지만 고정한다.
    if (talk?.sha256===receipt.transcript.sha256) return {scope,turn:talk.turn,at:String(at)};
  }
  throw new Unsettled("record"); // 중앙의 기록이 원문과 다르거나 없다
}
/** 확정한 원문이 지금 어느 자리의 이름으로 있나. 노드의 번호이고 중앙이면 빈 글이다. 없으면 null. */
export const logPlace=(m:Transfer):Promise<string|null>=>m.checkpoint?.seal ? withTx(db=>boxLog(db,m.from,receiptOf(m.checkpoint!),!!m.lost)).then(x=>x.at,()=>null) : Promise.resolve(null);
/** 끊긴 자리의 원문을 미리 한 번 본다. 서버가 막 떴으면 긴 원문은 몇 초가 걸리는데, 실행권을 거두는 트랜잭션 안에서 처음 보면 그동안 행을 잡고 있다. */
export const warmLog=(a:Attempt,p:Checkpoint):Promise<unknown>=>boxLog(itemsPool,a,receiptOf(p),true).catch(()=>undefined);

// 확정 당시 열려 있던 행의 위치만 장부에 둔다. 질문·기한·요청 번호와 이미 결정된 답은 계속 같은 값이어야 한다.
// 새 답은 중앙 저장소에서만 읽으며 여기서 승인·입력을 생성하지 않는다.
function approvalVersion(waits:Record<string,any>[]) {
  const waiting=waits.flatMap((w,i)=>w.state==="open"?[i]:[]);
  return {waiting,approvals:versionOf(waits.map(w=>{
    if (w.state!=="open") return w;
    const {state:_state,result,resolved_at,...question}=w;
    check(result==null && resolved_at==null);
    return question;
  }))};
}

// pinned를 주면 그 지점이 고정한 입력·질문·동작만 견준다. 그 뒤에 생긴 것은 새 자리나 되감기가 다룬다.
type Pin = {seal:Seal; inputSeq:number; approvals:string};
const pinOf=(p:Checkpoint):Pin=>({seal:p.seal!,inputSeq:p.inputSeq,approvals:p.approvals});
/** 답을 하던 도중의 확정에 필요한, 바로 앞의 확정 지점. 그 뒤에 전한 말 가운데 원문에 없는 것을 가린다. scope가 다르면 그사이 대화를 새로 시작했다. */
export interface Before { bytes:number; scope:string|null; inputSeq:number; queued:readonly number[] }
async function snapshot(db:Db,a:Attempt,receipt:TurnReceipt,o:{lost:boolean;pinned?:Pin;running?:boolean;halfway?:Before}) {
  const pin=o.pinned;
  check(a.workspace===currentWorkspaceId() && inId("r",a.run)===null); // 등록 실행의 지점은 run-saves가 둔다
  check(receipt.runningJobs===0 && receipt.unknownWrites===0 && receipt.conflicted===false &&
    Number.isSafeInteger(receipt.transcript.bytes) && receipt.transcript.bytes>0 &&
    receipt.transcript.bytes<=TALK_MAX && isDigest(receipt.transcript.sha256) && isDigest(receipt.files.digest) &&
    (!receipt.side || isDigest(receipt.side.digest)),"receipt");
  const {scope,turn,at}=await boxLog(db,a,receipt,o.lost);
  check((scope.project_id==null?null:Number(scope.project_id))===receipt.files.project,"project");
  // 가리키는 파일이 모두 있는지는 처음 잴 때 본다. 다시 볼 때는 원문과 곁 파일의 지문이 같으면 된다.
  const names=receipt.side?.names ?? (pin || receipt.side ? null : []);
  let ended; try { ended=turn.end(names && new Set(names),pin ? pin.seal.halfway===true : !!o.halfway); } catch { throw new Unsettled("turn"); }
  const tools=versionOf([ended.tools,receipt.side?.digest??null]);
  // 앞선 복구가 되감은 동작(replay_of)은 이 시도의 일이 아니다. 끝을 알 수 없는 채로 남으므로 세지 않는다. 지금 복구가 새로 표시한 것은 번호로 갈린다.
  // 백그라운드 작업이 남은 채 확정하면(running) 결과를 아직 모르는 동작의 바로 앞까지만 확정한다. 그 뒤의 동작은 끊겼을 때 확인하기 전에 되풀이하지 못한다.
  const sure=o.running ? await one(db,"SELECT MIN(op)-1 AS op FROM org_execution_effect WHERE run_ref=$1 AND replay_of IS NULL AND done_at IS NULL",[a.run]) : null;
  const recorded=await q(db,`SELECT op,attempt,done_at,intent_hash FROM org_execution_effect
    WHERE run_ref=$1 AND ($2::bigint IS NULL OR op<=$2) AND replay_of IS NULL ORDER BY op FOR SHARE`,[a.run,o.lost?pin?.seal.ops??0:sure?.op??null]);
  // 도구 지문을 추가하기 전 저장한 체크포인트도 같은 판으로 계산한다.
  const effects=recorded.map(({intent_hash,...receipt})=>intent_hash===null ? receipt : {...receipt,intent_hash});
  check(effects.every(e=>e.done_at),"effects");

  const place=versionOf([scope,null]), {verified:rest,...pinned}=await boxState(db,a,o.lost,pin,o.halfway && {...o.halfway,said:turn.saidSince(o.halfway.scope===place ? o.halfway.bytes : 0)});
  // null과 빈 목록은 등록 실행의 칸이었다. 이미 저장한 지점과 같은 값이 나오도록 식을 바꾸지 않는다.
  const seal:Seal={v:1,session:receipt.session,bytes:receipt.transcript.bytes,project:receipt.files.project,
    scope:place,...pinned.seal,ops:Number(recorded.at(-1)?.op ?? 0),...(ended.halfway?{halfway:true as const}:{}),
    ...(receipt.side?{side:receipt.side.digest}:{})};
  const fields={seal,attempt:a.attempt,transcript:receipt.transcript.sha256,files:receipt.files.digest,
    approvals:pinned.approvals,tools:versionOf([tools,null,effects,[]]),
    inputSeq:pinned.inputSeq,unknownWrites:0,runningJobs:0,conflicted:false};
  // 확정 지점은 원본 시도에만 묶인다. 목적지를 바꾸거나 단절 뒤에 이을 때도 같은 지점을 가리킨다.
  const checkpoint:Checkpoint={...fields,id:versionOf([a,fields])};
  const verified:VerifiedTurn={conversation:scope.conversation,transcript:talkAt(at,scope.conversation,receipt.transcript),inputSeq:pinned.inputSeq,...rest};
  return {checkpoint,verified};
}

const ids=(rows:Record<string,any>[])=>rows.map(x=>Number(x.id));

// 사람 세션. 전달한 말은 대화 원문에 있고, 질문의 답은 중앙의 표에서 바로 읽는다. 둘 다 오래되면 정리되는 표라
// 확정한 뒤에는 다시 견주지 않는다. 실행권을 넘기는 순간에만 잰 뒤로 달라진 것이 없는지 본다.
// 아직 전달하지 않은 말은 새 자리가 입력함에서 그때의 값으로 읽는다.
async function boxState(db:Db,a:Attempt,lost:boolean,pin?:Pin,halfway?:Before & {said:readonly Said[]}) {
  const inputs=await q(db,`SELECT id,seq,kind,text,status FROM org_session_outbox WHERE session_id=$1 ORDER BY id FOR SHARE`,[a.run]);
  check(lost || !inputs.some(x=>x.status==="sending"),"sending");
  const given=(x:Record<string,any>)=>["delivered","sent","sending"].includes(x.status);
  const order=(rows:Record<string,any>[])=>ids(rows.sort((x,y)=>x.seq-y.seq || Number(x.id)-Number(y.id)));
  const queued=order(inputs.filter(x=>x.status==="queued"));
  const waits=await q(db,`SELECT id,kind,status AS state,slot,payload,created_at,resolved_at,
      CASE WHEN status='done' THEN COALESCE(result,'{}'::jsonb)-'told' ELSE result END AS result
    FROM org_session_ask WHERE session_id=$1 AND member_id=$2 ORDER BY id FOR SHARE`,[a.run,a.identity]);
  const verified={pendingInputIds:queued.filter(id=>!pin || id<=pin.inputSeq),openWaitIds:waits.filter(w=>w.state==="open").map(w=>String(w.id)),
    replayInputIds:lost && pin ? order(inputs.filter(x=>given(x) && (Number(x.id)>pin.inputSeq || (pin.seal.queued??[]).includes(Number(x.id))))) : []};
  if (pin) {
    const {inputs:i,waiting,queued:was,queue}=pin.seal;
    return {approvals:pin.approvals,inputSeq:pin.inputSeq,seal:{inputs:i,waiting,queued:was,queue},verified};
  }
  const {waiting,approvals}=approvalVersion(waits);
  // 답을 하던 도중이면 전한 말이 아직 하네스의 줄에 서 있을 수 있다. 전하지 않은 것과 함께 적어 두었다가 끊기면 다시 전한다.
  const unread=halfway ? unreadOf(inputs.filter(x=>given(x) && x.kind==="prompt" && (Number(x.id)>halfway.inputSeq || halfway.queued.includes(Number(x.id))))
    .sort((x,y)=>x.seq-y.seq || Number(x.id)-Number(y.id)).map(x=>({id:Number(x.id),text:String(x.text)})),halfway.said) : []; // 전한 차례다. 안내는 나중에 적혀도 먼저 전한다.
  return {approvals,inputSeq:Math.max(0,...ids(inputs)),verified,
    seal:{inputs:versionOf(inputs.filter(given).map(x=>[Number(x.id),x.text])),waiting,queued:[...queued,...unread],
      queue:versionOf(inputs.filter(x=>x.status==="queued").map(x=>[Number(x.id),x.seq,x.kind,x.text]))}};
}

async function live(db:Db,m:Transfer,lock=true) {
  return !!await one(db,`SELECT 1 FROM org_execution_transfer WHERE move_id=$1 AND run_ref=$2 AND stage=$3
    AND payload=$4::jsonb AND clock_timestamp()<to_timestamp($5::double precision/1000) ${lock?"FOR SHARE":""}`,
    [m.id,m.from.run,m.stage,JSON.stringify(m),m.seat.expiresAt]);
}

// 오래된 재기동 요청은 원본을 열기 전에 돌려보낸다.
const beginRead=async(db:Tx,m:Transfer)=>check(m.from.workspace===currentWorkspaceId() && await live(db,m,false));

export async function captureTurnCheckpoint(m:Transfer,receipt:TurnReceipt,say?:(why:string)=>unknown):Promise<Checkpoint|null> {
  if (m.stage!=="reserved" || !moved(m)) return null;
  try {
    const candidate=await withTx(async db=>{
      await beginRead(db,m);
      const saved=await snapshot(db,m.from,receipt,{lost:false});
      return await live(db,m)?saved:null;
    });
    return candidate?.checkpoint ?? null;
  } catch (e) { await say?.(whyOf(e)); return null; }
}

function receiptOf(p:Checkpoint):TurnReceipt {
  check(p.seal?.v===1);
  return {session:p.seal.session,transcript:{bytes:p.seal.bytes,sha256:p.transcript},
    files:{project:p.seal.project,digest:p.files},unknownWrites:p.unknownWrites,runningJobs:p.runningJobs,conflicted:p.conflicted,
    ...(p.seal.side?{side:{digest:p.seal.side}}:{})};
}

// 턴이 끝난 자리에서 잰 값을 중앙 원본과 대조해 확정 지점으로 만든다. 이동이 없어도 턴마다 부른다(#6704).
// 끊긴 뒤에는 이 지점만 근거가 된다. 중앙이 다 받지 못했거나 그 사이 새 입력이 나갔으면 만들지 않는다.
// halfway를 주면 답을 하던 도중이다. 부른 도구가 모두 끝난 자리까지 담은 것이어야 한다.
export async function captureConfirmed(db:Db,a:Attempt,receipt:TurnReceipt,say?:(why:string)=>unknown,halfway?:Before):Promise<Checkpoint|null> {
  try { return (await snapshot(db,a,receipt,{lost:false,running:true,halfway})).checkpoint; } catch (e) { await say?.(whyOf(e)); return null; }
}

// #7072. 폴더를 묶기 전에 원문은 이미 중앙에 올라온다(box-driver.measure). 파일만 실패했고
// 그 뒤 새로 보낸 말이 기다릴 때는 끝난 대화를 잇는다. 이 판으로 하던 일을 되감지는 않는다.
export const canTryTalk=(l:LeaseRow)=>l.run.startsWith("box-") && l.state.phase==="idle" && l.state.settled===true &&
  (l.state.confirmHeld as {code?:string}|undefined)?.code==="files" && typeof l.state.talk==="string" && typeof l.state.phaseAt==="number";

export async function queuedTalk(a:Attempt,l:LeaseRow):Promise<Checkpoint|null> {
  if (!canTryTalk(l) || !l.expired || l.revoked || a.place.kind!=="node" || l.node!==a.place.id || l.attempt!==a.attempt) return null;
  const id=String(l.state.talk);
  const log=await one(itemsPool,`SELECT b.project_id,t.bytes FROM org_session_state b
    JOIN session s ON s.session_id=$3 AND s.node_id=b.node_id AND s.owner=b.owner AND s.harness=b.harness
    JOIN session_log t ON t.session_id=s.session_id AND t.node_id=s.node_id
    WHERE b.id=$1 AND b.node_id=$2 AND b.owner=$4 AND b.harness=$5 AND b.project_id IS NOT NULL
      AND NOT b.incognito AND NOT b.read_only AND s.parent_session_id IS NULL
      AND (b.last_prompt_at IS NULL OR b.last_prompt_at<=t.updated_at)
      AND EXISTS(SELECT 1 FROM org_session_outbox WHERE session_id=b.id AND status='queued' AND kind='prompt' AND created_at>=to_timestamp($6::float8/1000))
      AND NOT EXISTS(SELECT 1 FROM org_session_outbox WHERE session_id=b.id AND status IN ('sent','delivered')
        AND (delivered_at IS NULL OR delivered_at>to_timestamp($6::float8/1000)))`,
    [a.run,l.node,id,a.identity,a.harness,l.state.phaseAt]);
  const bytes=Number(log?.bytes);
  if (!log || !(bytes>0 && bytes<=TALK_MAX)) return null;
  // 긴 기록을 읽는 동안에는 행을 잠그지 않는다. snapshot이 같은 대화의 길이·지문과 턴 끝,
  // 곁 파일, 진행 중인 전송과 바깥 동작을 다시 확인한다. 임대를 거두기 직전에도 확인한다.
  const talk=await readTalk(itemsPool,l.node,id,a.harness,bytes);
  if (!talk) return null;
  const receipt:TurnReceipt={session:a.run,transcript:{bytes,sha256:talk.sha256},files:{project:Number(log.project_id),digest:NO_FILES},
    unknownWrites:0,runningJobs:0,conflicted:false};
  try {
    return await withTx(async db=>{
      const {checkpoint,verified}=await snapshot(db,a,receipt,{lost:false});
      return verified.conversation===id && verified.pendingInputIds.length && !verified.openWaitIds.length ? checkpoint : null;
    });
  } catch (e) { if (e instanceof Unsettled) return null; throw e; }
}

// 이전 토큰을 거두기 직전에 같은 트랜잭션에서 다시 확인한다. 준비 후 들어온 입력도 이때는 충돌이다.
export async function confirmTurnCheckpoint(db:Db,m:Transfer,p:Checkpoint) {
  try {
    // 대화만 잇는 경우에는 과거 시점으로 되감으면 안 된다. 원문이 더 길어졌으면 다시 판단한다.
    const saved=await snapshot(db,m.from,receiptOf(p),m.lost ? {lost:typeof m.lost.confirmed==="number",pinned:pinOf(p)} : {lost:false});
    return isDeepStrictEqual(saved.checkpoint,p);
  } catch (e) {
    logger.warn({move:m.id,session:m.from.run,err:(e as Error).message},"세션 이동: 확정한 내용을 중앙의 기록과 맞추지 못했다");
    return false;
  }
}

/** 대화가 아직 없는 시작 지점(run-saves.ts)의 지문. */
export const NO_TALK=sha256("");
/** 등록 실행의 저장 지점. 저장할 때 대화 묶음과 폴더의 판을 한 트랜잭션에서 적었다. 실행권을 거두는 순간에는 그 둘이 그대로 있는지만 본다. */
export const confirmRunPoint=async(db:Db,m:Transfer,p:Checkpoint):Promise<boolean>=>!!await one(db,`SELECT 1 FROM org_execution_confirm k JOIN org_execution_files f ON f.run_ref=k.run_ref AND f.digest=$4
  WHERE k.run_ref=$1 AND k.attempt=$2 AND k.checkpoint=$3::jsonb AND ($5=$6 OR EXISTS(SELECT 1 FROM org_execution_blob b WHERE b.files_id=f.id AND b.sha256=$5)) LIMIT 1`,
  [m.from.run,m.from.attempt,JSON.stringify(p),p.files,p.transcript,NO_TALK]);

const moved=(m:Transfer)=>isDeepStrictEqual({...m.from,attempt:m.to.attempt,place:m.to.place},m.to);

// 재기동에서도 장부 외에 프로세스 내 상태를 필요로 하지 않는다. 인계 뒤 추가된 입력은 원래 입력함에 남긴다.
export async function restoreTurnCheckpoint(m:Transfer,files:ProjectVersion):Promise<VerifiedTurn|null> {
  const p=m.checkpoint;
  if (!p || m.stage!=="starting" || m.stopping || !moved(m) || !p.seal || p.files!==files.digest || p.seal.project!==files.project) return null;
  try {
    const saved=await withTx(async db=>{
      await beginRead(db,m);
      const candidate=await snapshot(db,m.from,receiptOf(p),{lost:!!m.lost,pinned:pinOf(p)});
      return isDeepStrictEqual(candidate.checkpoint,p) && await live(db,m) ? candidate : null;
    });
    return saved?.verified ?? null;
  } catch { return null; }
}
