// #6686. 중앙에 이미 있는 원본을 사용한다. 별도 임시 사본이나 보존 기간을 우회하는 백업을 만들지 않는다.
// 원본이 삭제·변경되면 재개를 보류한다. 저장 시점은 이전 실행권을 거두는 장부의 단일 UPDATE다.
import { isDeepStrictEqual, promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import { itemsPool, one, q, withTx, type Db } from "../db/client.js";
import { logger } from "../log.js";
import type { RunnerJob } from "../agent-jobs/runner.js";
import { TRANSCRIPT_RAW_MAX } from "../agent-jobs/plan.js";
import { currentWorkspaceId } from "./ports.js";
import { accountOfJob } from "./job-executor.js";
import { seatKey } from "./account-plan.js";
import { accountId } from "../ai-accounts/choose.js";
import { lockConversation, type Tx } from "./store.js";
import { approvalAnswerText, choiceAnswerError, choiceAnswerText, inId } from "./plan.js";
import type { Attempt, Checkpoint, Seal, Transfer } from "./turn-transfer.js";
import { inspectSession, inspectTranscript, isDigest, readJobArchive, runnerTranscript, sha256, versionOf, type FileDigest } from "./transfer-artifacts.js";

export interface ProjectVersion { project:number|null; digest:string }
export interface TurnReceipt {
  session:string; transcript:FileDigest; files:ProjectVersion;
  unknownWrites:number; runningJobs:number; conflicted:boolean;
  /** 대화 곁에 따로 저장된 파일(긴 도구 결과, 하위 에이전트 기록). 내용은 확정 저장소에 있고 여기서는 판과 이름만 본다. */
  side?:{digest:string; names?:string[]};
}

export interface VerifiedTurn {
  conversation:string;
  transcript:Buffer;
  toolFiles:ReadonlyMap<string,Buffer>;
  /** 등록 실행이면 기존 작업 판이 바로 읽는 형식이다. 별도의 부트·인증 값은 포함하지 않는다. */
  runnerTranscript?:RunnerJob["transcript"];
  // 새 입력은 이 번호 다음부터 원래 입력함에서 읽는다. 이전에 대기 중이었던 번호도 그 입력함이 전달한다.
  inputSeq:number;
  pendingInputIds:readonly number[];
  openWaitIds:readonly string[];
  /** 끊긴 턴에 전달했지만 결과를 확정하지 못한 입력. 순서대로 다시 전달한다. */
  replayInputIds:readonly number[];
}

function check(ok:unknown):asserts ok {
  if (!ok) throw Error("incomplete-transfer-checkpoint");
}

// session_log 의 원본 바이트 길이, 각 조각의 연속성, 최종 파일 지문을 모두 맞춘다.
// 화면용 session_msg나 최근 N줄만 담는 꼬리로 대신하지 않는다.
// lost면 확정한 길이까지만 읽는다. 그 뒤에 올라온 줄은 끝나지 않은 턴이라 되감는다.
async function boxLog(db:Db,a:Attempt,receipt:TurnReceipt,lost:boolean) {
  check(a.run===a.conversation && a.run.startsWith("box-") && receipt.session===a.run);
  // 원문이 어느 자리의 이름으로 있는지는 정해져 있지 않다. 새 자리로 옮겨 적다 멈췄을 수도, 옮겨 온 지점이라 앞자리에 있을 수도 있고, 전에 들른
  // 자리에는 그때까지의 짧은 원문이 남아 있다. 이 세션이 다닌 자리에서 찾아 길이와 지문이 맞는 것만 쓴다.
  const node=a.place.kind==="node" ? a.place.id : "", want=receipt.transcript.bytes;
  for (const {bytes:_bytes,node_id:at,...scope} of await q(db,`SELECT b.claude_session_id AS conversation, b.project_id, l.bytes, l.node_id
    FROM org_session_state b JOIN session s ON s.session_id=b.claude_session_id AND s.owner=b.owner AND s.harness=b.harness AND s.parent_session_id IS NULL
    JOIN session_log l ON l.node_id=s.node_id AND l.session_id=s.session_id
    WHERE b.id=$1 AND b.owner=$3 AND b.harness=$4 AND NOT b.incognito AND b.exited_at IS NULL
      AND (s.node_id=$2 OR s.node_id IN (SELECT COALESCE(payload->e->'place'->>'id','') FROM org_execution_transfer, unnest(ARRAY['from','to']) e WHERE run_ref=$1))
      AND (l.bytes=$5 OR $6 AND l.bytes>$5)
      AND b.superseded_by IS NULL AND NOT EXISTS (
        SELECT 1 FROM session_purged p WHERE p.node_id=s.node_id AND p.session_id=s.session_id)
    ORDER BY s.node_id=$2 DESC, l.bytes=$5 DESC, l.bytes DESC LIMIT 8 FOR SHARE OF b,s,l`,[a.run,node,a.identity,a.harness,want,lost])) {
    const transcript=await logHead(db,at,scope.conversation,want,lost).catch(()=>null);
    // 초대·승인 방식·모델은 그 사이 바뀔 수 있고, 새 자리는 지금 값으로 연다. 대화와 프로젝트가 같은지만 고정한다.
    if (transcript && sha256(transcript)===receipt.transcript.sha256) return {scope,transcript,at:String(at),toolFiles:new Map<string,Buffer>(),steps:null,layout:null};
  }
  throw Error("incomplete-transfer-checkpoint");
}
async function logHead(db:Db,node:string,conversation:string,want:number,lost:boolean):Promise<Buffer> {
  const chunks=await q(db,`SELECT at_offset, data, codec, COALESCE(raw_len,octet_length(data)) AS size
    FROM session_log_chunk WHERE node_id=$1 AND session_id=$2 AND at_offset<$3 ORDER BY at_offset FOR SHARE`,[node,conversation,want]);
  const transcript=Buffer.alloc(want);
  let offset=0;
  for (const row of chunks) {
    const size=Number(row.size);
    check(Number(row.at_offset)===offset && Number.isSafeInteger(size) && size>0 &&
      (offset+size<=want || lost) && (row.codec===null || row.codec==="zstd"));
    const data=Buffer.from(row.data);
    const buf=row.codec==="zstd" ? await promisify(zstdDecompress)(data,{maxOutputLength:size}) : data;
    check(buf.length===size);
    buf.copy(transcript,offset);
    offset=Math.min(want,offset+size);
  }
  check(offset===want);
  return transcript;
}
/** 확정한 원문이 지금 어느 자리의 이름으로 있나. 노드의 번호이고 중앙이면 빈 글이다. 없으면 null. */
export const logPlace=(m:Transfer):Promise<string|null>=>m.checkpoint?.seal ? boxLog(itemsPool,m.from,receiptOf(m.checkpoint),!!m.lost).then(x=>x.at,()=>null) : Promise.resolve(null);

// #6667. 계정과 공개 범위는 실행기가 선택할 수 없다. 코어가 정한 각각의 판을 시도와 대조한다.
async function jobLog(db:Db,a:Attempt,receipt:TurnReceipt,run:number) {
  check(!a.attempt.startsWith("job-") || receipt.session===a.attempt);
  const rows=await q(db,`SELECT j.transcript, j.transcript_bytes, j.transcript_conv AS conversation, j.steps,
      j.project_id, j.account_kind, j.account_member, j.shared_seat, j.id AS job_id, s.id AS segment, s.tools, s.account AS picked,
      r.identity, r.account, r.policy_version, r.audience, r.visible_to, r.agent, r.approvals
    FROM org_agent_run r JOIN org_agent_run_segment s ON s.run_id=r.id
    JOIN org_agent_job j ON j.run_segment=s.id JOIN org_agent_conversation c ON c.id=r.conversation_id
    WHERE r.id=$1 AND r.conversation_id=$2 AND r.identity->>'memberId'=$3 AND r.account IS NOT NULL
      AND r.cancel_requested_at IS NULL AND r.ended_at IS NULL AND NOT r.policy_closed
      AND s.state='running' AND s.identity=r.identity AND s.policy_version=r.policy_version AND s.tools IS NOT NULL
      AND c.audience=r.audience AND s.exec_ref=j.id::text AND j.session_id=$4 AND j.harness=$5 AND j.status='running' AND NOT j.cancel_requested
      AND j.transcript IS NOT NULL AND (j.conversation_id IS NULL OR j.transcript_conv=j.conversation_id)
      AND NOT EXISTS (SELECT 1 FROM org_agent_run_segment other WHERE other.run_id=r.id
        AND other.id<>s.id AND other.state<>'ended')
    FOR SHARE OF r,s,j,c`,[run,inId("c",a.conversation),a.identity,receipt.session,a.harness]);
  check(rows.length===1);
  const {transcript,transcript_bytes,steps,...scope}=rows[0];
  // #6745. 실행의 행에는 «차례대로 고른다»만 있다. 이 구간을 실제로 돌리는 계정은 구간에 적은 것이고, 그것이 작업의 계정과 같아야 한다.
  check(scope.picked?.account && accountId(scope.picked.account)===seatKey(accountOfJob(scope,scope.shared_seat)));
  check(a.harness==="claude" && versionOf(scope.picked.account)===a.account && versionOf(scope.audience)===a.audience);
  check(Array.isArray(steps) && steps.every(s=>s?.id && s.ended_at));
  const archive=await readJobArchive(Buffer.from(transcript),Number(transcript_bytes),scope.conversation);
  return {scope,...archive,steps};
}

// 확정 당시 열려 있던 행의 위치만 장부에 둔다. 질문·기한·요청 번호와 이미 결정된 답은
// 계속 같은 값이어야 한다. 새 답은 중앙 저장소에서만 읽으며 여기서 승인·입력을 생성하지 않는다.
function approvalVersion(waits:Record<string,any>[],job:boolean,prior:number[]|undefined,tail:Record<string,any>[]) {
  const waiting=prior ?? waits.flatMap((w,i)=>w.state==="open"?[i]:[]);
  const open=new Set(waiting);
  let granted=0;
  const pinned=waits.map((w,i)=>{
    check(w.state!=="deciding" && !w.expired);
    if (!open.has(i)) {
      check(w.state!=="open");
      return w;
    }
    if (!job) {
      const {state,result,resolved_at,...question}=w;
      if (state==="open") check(result==null && resolved_at==null);
      else check(["done","dismissed","canceled"].includes(state) && resolved_at && resolved_at>=w.created_at);
      return question;
    }
    const {state,answer,answered_by,...question}=w;
    if (state==="open") {
      check(answer==null && answered_by==null);
      return question;
    }
    // 정비기가 기한을 넘긴 질문을 닫으면 별도 답이 없다.
    if (state==="expired" && !answer && !answered_by) {
      check(w.answer_by<=new Date());
      return question;
    }
    check(answer && answered_by);
    let text:string;
    if (w.kind==="approval") {
      const choice=answer.choice;
      check(w.approval_id && (state==="expired" ? choice==="expired" :
        state==="answered" && ["once","conversation","always","deny","already"].includes(choice)));
      if (["once","conversation","always"].includes(choice)) granted++;
      text=approvalAnswerText(String(w.ask.title??""),choice==="expired"?"deny":choice);
    } else {
      check(state==="answered" && w.kind==="choice" && !choiceAnswerError(w.ask,answer));
      text=choiceAnswerText(w.ask,answer);
    }
    // #6667의 답 처리 트랜잭션은 같은 실행의 입력함에 답도 넣는다. 한 입력을 두 답에 쓰지 않는다.
    const index=tail.findIndex(x=>x.kind===w.kind && x.text===text && !x.read_at && !x.sent_at);
    check(index>=0);
    tail.splice(index,1);
    return question;
  });
  return {waiting,granted,approvals:versionOf(pinned)};
}

// pinned를 주면 그 지점이 고정한 입력·질문·동작만 견준다. 그 뒤에 생긴 것은 새 자리나 되감기가 다룬다.
type Pin = {seal:Seal; inputSeq:number; approvals:string};
const pinOf=(p:Checkpoint):Pin=>({seal:p.seal!,inputSeq:p.inputSeq,approvals:p.approvals});
async function snapshot(db:Db,a:Attempt,receipt:TurnReceipt,o:{lost:boolean;pinned?:Pin;running?:boolean}) {
  const run=inId("r",a.run), pin=o.pinned;
  check(a.workspace===currentWorkspaceId());
  check(receipt.runningJobs===0 && receipt.unknownWrites===0 && receipt.conflicted===false &&
    Number.isSafeInteger(receipt.transcript.bytes) && receipt.transcript.bytes>0 &&
    receipt.transcript.bytes<=TRANSCRIPT_RAW_MAX && isDigest(receipt.transcript.sha256) && isDigest(receipt.files.digest) &&
    (!receipt.side || isDigest(receipt.side.digest)));
  const {scope,transcript,toolFiles,steps,layout}=run ? await jobLog(db,a,receipt,run) : await boxLog(db,a,receipt,o.lost);
  check((scope.project_id==null?null:Number(scope.project_id))===receipt.files.project);
  check(sha256(transcript)===receipt.transcript.sha256);
  let tools:string;
  if (run) {
    const seen=inspectTranscript(a.harness,scope.conversation,transcript,toolFiles);
    if (steps) check(steps.every(s=>seen.calls.get(s.id)===s.name));
    tools=seen.tools;
  } else {
    // 가리키는 파일이 모두 있는지는 처음 잴 때 본다. 다시 볼 때는 원문과 곁 파일의 지문이 같으면 된다.
    const names=receipt.side?.names ?? (pin || receipt.side ? null : []);
    tools=versionOf([inspectSession(a.harness,scope.conversation,transcript,names && new Set(names)).tools,receipt.side?.digest??null]);
  }
  // 앞선 복구가 되감은 동작(replay_of)은 이 시도의 일이 아니다. 끝을 알 수 없는 채로 남으므로 세지 않는다. 지금 복구가 새로 표시한 것은 번호로 갈린다.
  // 백그라운드 작업이 남은 채 확정하면(running) 결과를 아직 모르는 동작의 바로 앞까지만 확정한다. 그 뒤의 동작은 끊겼을 때 확인하기 전에 되풀이하지 못한다.
  const sure=o.running ? await one(db,"SELECT MIN(op)-1 AS op FROM org_execution_effect WHERE run_ref=$1 AND replay_of IS NULL AND done_at IS NULL",[a.run]) : null;
  const recorded=await q(db,`SELECT op,attempt,done_at,intent_hash FROM org_execution_effect
    WHERE run_ref=$1 AND ($2::bigint IS NULL OR op<=$2) AND replay_of IS NULL ORDER BY op FOR SHARE`,[a.run,o.lost?pin?.seal.ops??0:sure?.op??null]);
  // 도구 지문을 추가하기 전 저장한 체크포인트도 같은 판으로 계산한다.
  const effects=recorded.map(({intent_hash,...receipt})=>intent_hash===null ? receipt : {...receipt,intent_hash});
  check(effects.every(e=>e.done_at));

  const state=run ? await runState(db,run,scope,pin) : await boxState(db,a,o.lost,pin);
  const {originalScope,granted:_granted,verified:rest,...pinned}=state;
  const seal:Seal={v:1,session:receipt.session,bytes:transcript.length,project:receipt.files.project,
    scope:versionOf([originalScope??scope,layout]),...pinned.seal,ops:Number(recorded.at(-1)?.op ?? 0),
    ...(receipt.side?{side:receipt.side.digest}:{})};
  const fields={seal,attempt:a.attempt,transcript:receipt.transcript.sha256,files:receipt.files.digest,
    approvals:pinned.approvals,tools:versionOf([tools,steps,effects,[...toolFiles].map(([name,b])=>[name,sha256(b)])]),
    inputSeq:pinned.inputSeq,unknownWrites:0,runningJobs:0,conflicted:false};
  // 확정 지점은 원본 시도에만 묶인다. 목적지를 바꾸거나 단절 뒤에 이을 때도 같은 지점을 가리킨다.
  const checkpoint:Checkpoint={...fields,id:versionOf([a,fields])};
  const verified:VerifiedTurn={conversation:scope.conversation,transcript,toolFiles,inputSeq:pinned.inputSeq,...rest};
  return {checkpoint,verified,layout};
}

const ids=(rows:Record<string,any>[])=>rows.map(x=>Number(x.id));

// 등록 실행. 입력은 전체 순서와 읽음 상태를 함께 확인한다. 전송 중 끊긴 건을 임의로 미전송으로 바꾸지 않는다.
async function runState(db:Db,run:number,scope:Record<string,any>,pin?:Pin) {
  const inputs=await q(db,`SELECT id,kind,text,attachments,sent_segment,sent_at,read_at FROM org_agent_run_input
    WHERE run_id=$1 ORDER BY id FOR SHARE`,[run]);
  check(inputs.every(x=>Number.isSafeInteger(Number(x.id)) && (x.read_at || !x.sent_at)));
  const waits=await q(db,`SELECT id,kind,state,ask,approval_id,answer,answered_by,answer_by,created_at,
      (state='open' AND answer_by<=clock_timestamp()) AS expired
    FROM org_agent_wait WHERE run_id=$1 ORDER BY id FOR SHARE`,[run]);
  const {waiting,granted,approvals}=approvalVersion(waits,true,pin?.seal.waiting,inputs.filter(x=>Number(x.id)>(pin?.inputSeq??Infinity)));
  const cut=pin ? inputs.filter(x=>Number(x.id)<=pin.inputSeq) : inputs;
  return {
    // 실행의 승인 횟수는 승인된 새 답 수만큼만 늘 수 있다. 비교용 지문만 계산한다.
    originalScope:{...scope,approvals:scope.approvals-granted},granted,approvals,
    inputSeq:Number(cut.at(-1)?.id ?? 0),seal:{inputs:versionOf(cut),waiting},
    verified:{pendingInputIds:ids(cut.filter(x=>!x.read_at)),replayInputIds:[] as number[],
      openWaitIds:waits.filter(w=>w.state==="open").map(w=>String(w.id))},
  };
}

// 사람 세션. 전달한 말은 대화 원문에 있고, 질문의 답은 중앙의 표에서 바로 읽는다. 둘 다 오래되면 정리되는 표라
// 확정한 뒤에는 다시 견주지 않는다. 실행권을 넘기는 순간에만 잰 뒤로 달라진 것이 없는지 본다.
// 아직 전달하지 않은 말은 새 자리가 입력함에서 그때의 값으로 읽는다.
async function boxState(db:Db,a:Attempt,lost:boolean,pin?:Pin) {
  const inputs=await q(db,`SELECT id,seq,kind,text,status FROM org_session_outbox WHERE session_id=$1 ORDER BY id FOR SHARE`,[a.run]);
  check(lost || !inputs.some(x=>x.status==="sending"));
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
    return {originalScope:undefined,granted:0,approvals:pin.approvals,inputSeq:pin.inputSeq,seal:{inputs:i,waiting,queued:was,queue},verified};
  }
  const {waiting,approvals}=approvalVersion(waits,false,undefined,[]);
  return {originalScope:undefined,granted:0,approvals,inputSeq:Math.max(0,...ids(inputs)),verified,
    seal:{inputs:versionOf(inputs.filter(given).map(x=>[Number(x.id),x.text])),waiting,queued,
      queue:versionOf(inputs.filter(x=>x.status==="queued").map(x=>[Number(x.id),x.seq,x.kind,x.text]))}};
}

async function live(db:Db,m:Transfer,lock=true) {
  return !!await one(db,`SELECT 1 FROM org_execution_transfer WHERE move_id=$1 AND run_ref=$2 AND stage=$3
    AND payload=$4::jsonb AND clock_timestamp()<to_timestamp($5::double precision/1000) ${lock?"FOR SHARE":""}`,
    [m.id,m.from.run,m.stage,JSON.stringify(m),m.seat.expiresAt]);
}

// 오래된 재기동 요청은 원본을 열기 전에 돌려보낸다. 실행과 취소가 쓰는 순서대로 대화를 먼저 잠근다.
async function beginRead(db:Tx,m:Transfer) {
  check(m.from.workspace===currentWorkspaceId() && await live(db,m,false));
  const conversation=inId("c",m.from.conversation);
  if (conversation) check(await lockConversation(db,conversation));
}

export async function captureTurnCheckpoint(m:Transfer,receipt:TurnReceipt):Promise<Checkpoint|null> {
  if (m.stage!=="reserved" || !moved(m)) return null;
  try {
    const candidate=await withTx(async db=>{
      await beginRead(db,m);
      const saved=await snapshot(db,m.from,receipt,{lost:false});
      return await live(db,m)?saved:null;
    });
    if (!candidate) return null;
    // 새 판이 처리할 수 없는 경로·묶음 크기는 원본을 중지하기 전에 발견한다.
    const {layout,verified}=candidate;
    if (layout) await runnerTranscript(layout,verified.conversation,verified.transcript,verified.toolFiles);
    return candidate.checkpoint;
  } catch { return null; }
}

function receiptOf(p:Checkpoint):TurnReceipt {
  check(p.seal?.v===1);
  return {session:p.seal.session,transcript:{bytes:p.seal.bytes,sha256:p.transcript},
    files:{project:p.seal.project,digest:p.files},unknownWrites:p.unknownWrites,runningJobs:p.runningJobs,conflicted:p.conflicted,
    ...(p.seal.side?{side:{digest:p.seal.side}}:{})};
}

// 턴이 끝난 자리에서 잰 값을 중앙 원본과 대조해 확정 지점으로 만든다. 이동이 없어도 턴마다 부른다(#6704).
// 끊긴 뒤에는 이 지점만 근거가 된다. 중앙이 다 받지 못했거나 그 사이 새 입력이 나갔으면 만들지 않는다.
export async function captureConfirmed(db:Db,a:Attempt,receipt:TurnReceipt):Promise<Checkpoint|null> {
  try { return (await snapshot(db,a,receipt,{lost:false,running:true})).checkpoint; } catch { return null; }
}

// 이전 토큰을 거두기 직전에 같은 트랜잭션에서 다시 확인한다. 준비 후 들어온 입력도 이때는 충돌이다.
export async function confirmTurnCheckpoint(db:Db,m:Transfer,p:Checkpoint) {
  try {
    const saved=await snapshot(db,m.from,receiptOf(p),m.lost ? {lost:true,pinned:pinOf(p)} : {lost:false});
    return isDeepStrictEqual(saved.checkpoint,p);
  } catch (e) {
    logger.warn({move:m.id,session:m.from.run,err:(e as Error).message},"세션 이동: 확정한 내용을 중앙의 기록과 맞추지 못했다");
    return false;
  }
}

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
    if (!saved) return null;
    const {verified,layout}=saved;
    if (layout) verified.runnerTranscript=await runnerTranscript(layout,verified.conversation,verified.transcript,verified.toolFiles);
    return verified;
  } catch { return null; }
}
