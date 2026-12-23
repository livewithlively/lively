// #6686. 중앙에 이미 있는 원본을 사용한다. 별도 임시 사본이나 보존 기간을 우회하는 백업을 만들지 않는다.
// 원본이 삭제·변경되면 재개를 보류한다. 저장 시점은 이전 실행권을 거두는 장부의 단일 UPDATE다.
import { isDeepStrictEqual, promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import { one, q, withTx, type Db } from "../db/client.js";
import type { RunnerJob } from "../agent-jobs/runner.js";
import { TRANSCRIPT_RAW_MAX } from "../agent-jobs/plan.js";
import { currentWorkspaceId } from "./ports.js";
import { accountOfJob } from "./job-executor.js";
import { seatKey } from "./account-plan.js";
import { accountId } from "../ai-accounts/choose.js";
import { lockConversation, type Tx } from "./store.js";
import { approvalAnswerText, choiceAnswerError, choiceAnswerText, inId } from "./plan.js";
import type { Checkpoint, Transfer } from "./turn-transfer.js";
import { inspectTranscript, isDigest, readJobArchive, runnerTranscript, sha256, versionOf, type FileDigest } from "./transfer-artifacts.js";

export interface ProjectVersion { project:number|null; digest:string }
export interface TurnReceipt {
  session:string; transcript:FileDigest; files:ProjectVersion;
  unknownWrites:number; runningJobs:number; conflicted:boolean;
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
}

function check(ok:unknown):asserts ok {
  if (!ok) throw Error("incomplete-transfer-checkpoint");
}

// session_log 의 원본 바이트 길이, 각 조각의 연속성, 최종 파일 지문을 모두 맞춘다.
// 화면용 session_msg나 최근 N줄만 담는 꼬리로 대신하지 않는다.
async function boxLog(db:Db,m:Transfer,receipt:TurnReceipt) {
  const a=m.from;
  check(a.run===a.conversation && a.run.startsWith("box-") && receipt.session===a.run);
  const node=a.place.kind==="node" ? a.place.id : "";
  const box=await one(db,`SELECT b.claude_session_id AS conversation, b.project_id, b.auto_approve,
      b.invites, b.read_only, b.flags, l.bytes
    FROM org_session_state b JOIN session s ON s.session_id=b.claude_session_id
      AND s.node_id=$2 AND s.owner=b.owner AND s.harness=b.harness AND s.parent_session_id IS NULL
    JOIN session_log l ON l.node_id=s.node_id AND l.session_id=s.session_id
    WHERE b.id=$1 AND b.owner=$3 AND b.harness=$4 AND NOT b.incognito AND b.exited_at IS NULL
      AND b.superseded_by IS NULL AND NOT EXISTS (
        SELECT 1 FROM session_purged p WHERE p.node_id=s.node_id AND p.session_id=s.session_id)
      AND NOT EXISTS (SELECT 1 FROM session child WHERE child.node_id=s.node_id AND child.parent_session_id=s.session_id)
    FOR SHARE OF b,s,l`,[a.run,node,a.identity,a.harness]);
  check(box && Number(box.bytes)===receipt.transcript.bytes);
  const chunks=await q(db,`SELECT at_offset, data, codec, COALESCE(raw_len,octet_length(data)) AS size
    FROM session_log_chunk WHERE node_id=$1 AND session_id=$2 ORDER BY at_offset FOR SHARE`,[node,box.conversation]);
  const transcript=Buffer.alloc(receipt.transcript.bytes);
  let offset=0;
  for (const row of chunks) {
    const size=Number(row.size);
    check(Number(row.at_offset)===offset && Number.isSafeInteger(size) && size>0 &&
      offset+size<=transcript.length && (row.codec===null || row.codec==="zstd"));
    const data=Buffer.from(row.data);
    const buf=row.codec==="zstd" ? await promisify(zstdDecompress)(data,{maxOutputLength:size}) : data;
    check(buf.length===size);
    buf.copy(transcript,offset);
    offset+=size;
  }
  check(offset===transcript.length);
  return {scope:box,transcript,toolFiles:new Map<string,Buffer>(),steps:null,layout:null};
}

// #6667. 계정과 공개 범위는 실행기가 선택할 수 없다. 코어가 정한 각각의 판을 시도와 대조한다.
async function jobLog(db:Db,m:Transfer,receipt:TurnReceipt,run:number) {
  const a=m.from;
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

async function snapshot(db:Db,m:Transfer,receipt:TurnReceipt,through?:number) {
  const a=m.from, run=inId("r",a.run);
  check(a.workspace===currentWorkspaceId() && isDeepStrictEqual({...a,attempt:m.to.attempt,place:m.to.place},m.to));
  check(receipt.runningJobs===0 && receipt.unknownWrites===0 && receipt.conflicted===false &&
    Number.isSafeInteger(receipt.transcript.bytes) && receipt.transcript.bytes>0 &&
    receipt.transcript.bytes<=TRANSCRIPT_RAW_MAX && isDigest(receipt.transcript.sha256) && isDigest(receipt.files.digest));
  const {scope,transcript,toolFiles,steps,layout}=run ? await jobLog(db,m,receipt,run) : await boxLog(db,m,receipt);
  check((scope.project_id==null?null:Number(scope.project_id))===receipt.files.project);
  check(sha256(transcript)===receipt.transcript.sha256);
  const {calls,tools}=inspectTranscript(a.harness,scope.conversation,transcript,toolFiles);
  if (steps) check(steps.every(s=>calls.get(s.id)===s.name));
  const recorded=await q(db,`SELECT op,attempt,done_at,intent_hash FROM org_execution_effect WHERE run_ref=$1 ORDER BY op FOR SHARE`,[a.run]);
  // 도구 지문을 추가하기 전 저장한 체크포인트도 같은 판으로 계산한다.
  const effects=recorded.map(({intent_hash,...receipt})=>intent_hash===null ? receipt : {...receipt,intent_hash});
  check(effects.every(e=>e.done_at));

  // 입력은 전체 순서와 읽음 상태를 함께 확인한다. 전송 중 끊긴 건을 임의로 미전송으로 바꾸지 않는다.
  const inputs=run ? await q(db,`SELECT id,kind,text,attachments,sent_segment,sent_at,read_at FROM org_agent_run_input
      WHERE run_id=$1 ORDER BY id FOR SHARE`,[run]) :
    await q(db,`SELECT id,seq,kind,text,status,trust_ok FROM org_session_outbox WHERE session_id=$1 ORDER BY id FOR SHARE`,[a.run]);
  check(inputs.every(x=>Number.isSafeInteger(Number(x.id)) && (run ? x.read_at || !x.sent_at :
    ["delivered","queued","failed"].includes(x.status))));
  const waits=run ? await q(db,`SELECT id,kind,state,ask,approval_id,answer,answered_by,answer_by,created_at,
      (state='open' AND answer_by<=clock_timestamp()) AS expired
    FROM org_agent_wait WHERE run_id=$1 ORDER BY id FOR SHARE`,[run]) :
    await q(db,`SELECT id,kind,status AS state,slot,payload,created_at,resolved_at,
       CASE WHEN status='done' THEN COALESCE(result,'{}'::jsonb)-'told' ELSE result END AS result
      FROM org_session_ask
      WHERE session_id=$1 AND member_id=$2 ORDER BY id FOR SHARE`,[a.run,a.identity]);
  const prior=through===undefined ? undefined : m.checkpoint?.seal?.waiting;
  const {waiting,granted,approvals}=approvalVersion(waits,!!run,prior,inputs.filter(x=>Number(x.id)>(through??Infinity)));
  // 실행의 승인 횟수는 승인된 새 답 수만큼만 늘 수 있다. 비교용 지문만 계산한다.
  const originalScope=run ? {...scope,approvals:scope.approvals-granted} : scope;
  const cut=through===undefined ? inputs : inputs.filter(x=>Number(x.id)<=through);
  const inputSeq=Number(cut.at(-1)?.id ?? 0);
  const seal={v:1 as const,session:receipt.session,bytes:transcript.length,project:receipt.files.project,
    scope:versionOf([originalScope,layout]),inputs:versionOf(cut),waiting};
  const fields={seal,attempt:a.attempt,transcript:receipt.transcript.sha256,files:receipt.files.digest,
    approvals,tools:versionOf([tools,steps,effects,[...toolFiles].map(([name,b])=>[name,sha256(b)])]),
    inputSeq,unknownWrites:0,runningJobs:0,conflicted:false};
  const checkpoint:Checkpoint={...fields,id:versionOf([m.id,m.from,m.to,fields])};
  const verified:VerifiedTurn={conversation:scope.conversation,transcript,toolFiles,inputSeq,
    pendingInputIds:cut.filter(x=>run?!x.read_at:x.status==="queued")
      .sort((x,y)=>run ? Number(x.id)-Number(y.id) : x.seq-y.seq || Number(x.id)-Number(y.id)).map(x=>Number(x.id)),
    openWaitIds:waits.filter(w=>w.state==="open").map(w=>String(w.id))};
  return {checkpoint,verified,layout};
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
  if (m.stage!=="reserved") return null;
  try {
    const candidate=await withTx(async db=>{
      await beginRead(db,m);
      const saved=await snapshot(db,m,receipt);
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
    files:{project:p.seal.project,digest:p.files},unknownWrites:p.unknownWrites,runningJobs:p.runningJobs,conflicted:p.conflicted};
}

// 이전 토큰을 거두기 직전에 같은 트랜잭션에서 다시 확인한다. 준비 후 들어온 입력도 이때는 충돌이다.
export async function confirmTurnCheckpoint(db:Db,m:Transfer,p:Checkpoint) {
  try {
    const saved=await snapshot(db,m,receiptOf(p));
    return isDeepStrictEqual(saved.checkpoint,p);
  } catch { return false; }
}

// 재기동에서도 장부 외에 프로세스 내 상태를 필요로 하지 않는다. 인계 뒤 추가된 입력은 원래 입력함에 남긴다.
export async function restoreTurnCheckpoint(m:Transfer,files:ProjectVersion):Promise<VerifiedTurn|null> {
  const p=m.checkpoint;
  if (!p || m.stage!=="starting" || m.stopping || !p.seal || p.files!==files.digest || p.seal.project!==files.project) return null;
  try {
    const saved=await withTx(async db=>{
      await beginRead(db,m);
      const candidate=await snapshot(db,m,receiptOf(p),p.inputSeq);
      return isDeepStrictEqual(candidate.checkpoint,p) && await live(db,m) ? candidate : null;
    });
    if (!saved) return null;
    const {verified,layout}=saved;
    if (layout) verified.runnerTranscript=await runnerTranscript(layout,verified.conversation,verified.transcript,verified.toolFiles);
    return verified;
  } catch { return null; }
}
