// #6704. 사람 세션(box-)을 한 자리에서 다른 자리로 옮기는 실제 절차. 이동의 순서와 실행권은 turn-transfer와 장부가 정한다.
// 중앙과 노드는 같은 연산(exec@1)을 가진 «자리»로만 보인다. 대화와 파일은 언제나 중앙에 먼저 확정하고, 새 자리는 중앙에서 받는다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool, one, q, withTx } from "../db/client.js";
import { logger } from "../log.js";
import type { LivelyUser } from "../context.js";
import type { CreateInput } from "../terminal/catalog.js";
import { carriedClaudeModel } from "../terminal/model-use-observer.js";
import { readTalk, TALK_MAX, type Talk } from "./talk-log.js";
import { appendSessionLog, moveSessionLogKey, sessionLogWatermark } from "../v6/session-log-store.js";
import { captureConfirmed, logPlace, NO_FILES, type Before, type TurnReceipt, type VerifiedTurn } from "./transfer-checkpoint.js";
import { sha256, stoppedIn, unansweredIn, unfinishedIn, waitingIn, type StopMark } from "./transfer-artifacts.js";
import { banLease, dropLease, grantLease, lastConfirmed, leaseOf, leaseSpent, saveConfirmed } from "./execution-lease.js";
import { blobFor, closeTicket, filesByDigest, issueTicket, latestFiles, missingBlobs, openTicket, putBlob, attachSide,
  type FilesVersion, type SideEntry } from "./transfer-files.js";
import type { SeatCall } from "./execution-target.js";
import type { PortableExecution } from "./portable-transfer.js";
import { currentWorkspaceId } from "./ports.js";
import { asideFolder, foldedText, leftOf } from "./transfer-texts.js";
import { closeTurnEffects, lastTransfer, moveNote, reopened, sessionPoint } from "./turn-transfer-store.js";
import { samePlace, type Attempt, type Candidate, type Location, type MoveRequest, type Seat, type Transfer } from "./turn-transfer.js";

export interface BoxRow {
  id:string; owner:string; harness:string; node_id:string|null; conversation:string|null; transcript_path:string|null;
  project_id:number|null; root_key:string|null; subpath:string|null; dir:string|null; kind:string|null;
  /** 그 사람이 볼 수 있는 프로젝트의 공유 폴더(project/<이름>)에서 도는 세션이면 그 폴더. 아니면 null이다. */
  folder:string|null;
  incognito:boolean; read_only:boolean; exited:boolean; superseded:boolean;
  /** 이 대화가 앞서 쓰던 세션 번호. 노드의 세션은 다시 열면 번호가 바뀐다. */
  was?:string[];
}
type Reply=Record<string,any>;
export interface Launch { user:LivelyUser; input:CreateInput; invites:string[]; hostProfile?:boolean }
export interface BoxDeps {
  now():number;
  /** 확정할 수 있는 대화의 크기. 시험에서만 준다. */
  talkMax?:number;
  row(id:string):Promise<BoxRow|null>;
  /** 이 세션의 대화를 중앙에 남겨도 되나. 평소의 기록과 같은 문이다(sessions/session-log-gate.ts). */
  keeps(row:BoxRow):Promise<boolean>;
  seat(place:Location):SeatCall;
  candidates(a:Attempt):Promise<Candidate[]>;
  allowed(from:Attempt,to:Attempt,need:MoveRequest):Promise<boolean>;
  online(place:Location):boolean;
  /** 꺼 둔 자리(게스트)면 켜고 붙을 때까지 기다린다. 켤 수 없는 자리면 곧바로 false다. */
  wake(place:Location):Promise<boolean>;
  /** 새 자리에서 열 재료. 그 세션 번호로 토큰을 새로 굽는다. 굽는 순간 옛 자리의 토큰은 죽는다. */
  launch(row:BoxRow,to:Attempt,conversation:string):Promise<Launch>;
  hostProfile(row:BoxRow,place:Location):Promise<boolean|undefined>;
  /** 세션 행이 새 자리를 가리키게 한다. 여러 번 불러도 같다. */
  arrived(m:Transfer,row:BoxRow,dir:string|null):Promise<void>;
  /** 이 자리에 곧 뜬다. 띄우기 전에 부른다. 떠난 번호로 남아 있으면 새로 뜬 판이 처음 올리는 목록이 걸러진다. */
  arriving(place:Location,session:string):void;
  /** 옛 자리에서 떠났다. 옛 목록에 남은 번호를 지운다. */
  departed(place:Location,session:string):void;
  /** 그 자리가 작업 폴더를 주고받는 길. 노드는 바깥 주소와 표를, 중앙은 제 저장소를 바로 쓰는 함수를 받는다. */
  filesWay(place:Location,ticket:string):Promise<Record<string,unknown>>;
  /** 그 판에 든 저장소를 새 자리에서 받을 이름과 자격. */
  repos(run:string,digest:string,owner:string,place:Location):Promise<Record<string,unknown>>;
  /** 받는 쪽이 스스로 가져올 수 있는 저장소 주소. 여기 없는 저장소는 역사를 통째로 담는다. */
  origins():Promise<string[]>;
  /** 그 자리에서 입력함을 비운다. */
  deliver(session:string,place:Location):void;
  /** 옮기는 동안 원본에 임대를 둔다. 도중에 그 컴퓨터가 꺼져도 임대가 끝나면 «더 쓰지 못한다»고 말할 수 있다. */
  hold(a:Attempt):Promise<void>;
  /** 옮기기를 마쳤거나 옮기지 않기로 했다. 평소에 임대를 두지 않는 세션이면 거둔다. */
  letGo(a:Attempt):Promise<void>;
  sleep?(ms:number):Promise<void>;
}

/** 답을 하던 도중에 저장하려고 도구 사이를 붙들어 둔 동안. until이 지나면 기다리던 도구가 시작하므로 그때까지 담지 못한 것은 버린다. */
export interface Pause {
  /** 방금 끝난 도구의 번호. 함께 부른 것이 잇달아 끝나면 늘어난다. */
  calls:Set<string>;
  until:number;
  /** 시작하려고 기다리는 도구가 있다. */
  pressed?:boolean;
  /** 그사이 턴이 끝났다. 끝난 턴을 확정하는 쪽이 이어서 한다. */
  over?:boolean;
}
/** 원문에서 저장할 자리(upto)와, 중앙이 가진 데(from)부터 거기까지의 내용. late는 늦었으면 던진다. */
interface Ahead { from:number; upto:number; data:Buffer; late():void }

// 사람이 열었거나 자동화가 일반 생성 경로로 연 대화만 옮긴다. 상시·앱·위탁·로그인·수집은 각자의 관리자가 자리를 정한다.
const MOVABLE_KINDS=new Set(["human","auxiliary"]);
export { NO_FILES };
const CHUNK=512*1024, STAGE_PAGE=8*1024*1024, RESERVE_MS=15*60_000, STOP_TAIL=256*1024, STOP_REACH=16*1024*1024, UNREAD_TAIL=2*1024*1024;
/** 도구의 결과가 적히기를 기다리는 때와, 함께 부른 나머지가 끝나기를 기다리는 때. 한 번에 읽어 볼 만큼. */
const RESULT_MS=3_000, REST_MS=1_000, AHEAD_MAX=32*1024*1024;
/** 곧 다시 해 보면 될 까닭. 재는 사이 대화나 파일이 바뀌었거나, 줄에 선 말을 보내려던 참이었거나, 연결이 잠깐 끊겼다. 한 이동에서 이만큼까지만 입력을 막아 둔 채 다시 해 본다. */
const PASSING=new Set(["changed","file-changed","log-race","sending","changed-while-reading","network","http"]), SHUT_TRIES=4;
const whyHeld=(h:Held)=>h.code==="not-settled" || h.code==="files" ? String((h.detail as {code?:string}|null|undefined)?.code) : h.code;
const passing=(h?:Held|null)=>!h || PASSING.has(whyHeld(h));
/** 기다려도 풀리지 않는 까닭. 사람이 폴더나 설정을 고쳐야 한다. */
const DEAD_ENDS=new Set(["too-large","too-many-files","unsafe-path","root-repo","broken-repo","no-git","too-long","not-kept"]);
const nodeKey=(p:Location)=>p.kind==="node" ? p.id : "";

/** 옮길 수 있는 작업 폴더. 프로젝트 폴더만이다. 개인 폴더와 그 컴퓨터에서 고른 폴더는 그 자리에 남는다. */
export const portableRoot=(row:Pick<BoxRow,"folder">)=>row.folder ? {rootKey:"shared",subpath:row.folder} : null;

/** 세션에 안내를 넣는다. 밀린 말이 있으면 그보다 먼저 닿는다. */
export const tell=(c:Pick<typeof itemsPool,"query">,session:string,text:string)=>dataStores.agents(c).query(`INSERT INTO org_session_outbox(session_id,seq,text,trust_ok,kind)
  SELECT $1,CASE WHEN MIN(seq) FILTER (WHERE status='queued') IS NULL THEN COALESCE(MAX(seq),0)+1
    ELSE MIN(seq) FILTER (WHERE status='queued')-1 END,$2,false,'prompt' FROM org_session_outbox WHERE session_id=$1`,[session,text]);

export interface Held { code:string; detail?:unknown }
class Hold extends Error { constructor(readonly code:string,readonly detail?:unknown) { super(code); } }

export function boxDriver(d:BoxDeps) {
  const talkMax=()=>d.talkMax ?? TALK_MAX;
  const sleep=d.sleep ?? ((ms:number)=>new Promise<void>(r=>setTimeout(r,ms)));
  /** 왜 멈춰 있는지 이동 기록 곁에 적는다. 화면과 에이전트가 읽는다. 옮겨도 되는지는 이것으로 정하지 않는다. */
  const note=(move:string,patch:Record<string,unknown>)=>dataStores.runtime(itemsPool).query(
    "UPDATE org_execution_transfer SET note=COALESCE(note,'{}'::jsonb)||$2::jsonb WHERE move_id=$1",[move,JSON.stringify(patch)]).catch(()=>undefined);
  const ref=(a:Attempt)=>({session:a.run,run:a.run,attempt:a.attempt,owner:a.identity});
  const where=async(row:BoxRow,a:Attempt)=>({...ref(a),harness:row.harness,conversation:row.conversation,dir:row.dir??"",
    reported:row.transcript_path,hostProfile:await d.hostProfile(row,a.place)});

  /** unkept는 기록을 남기지 않기로 한 세션까지 답한다. 이미 이어받은 세션의 되풀이를 막는 데만 쓴다. */
  async function resolve(session:string,unkept=false):Promise<Attempt|null> {
    const row=await d.row(session);
    if (!row || row.exited || row.superseded || row.incognito || !row.conversation || !MOVABLE_KINDS.has(row.kind || "human")) return null;
    const m=await lastTransfer(session);
    // 사람이나 조직이 기록을 남기지 않기로 한 세션이다. 중앙에 확정할 수 없으므로 옮기지도 이어받지도 않는다. 이미 시작한 이동은 끝까지 간다.
    if (!unkept && (!m || ["running","aborted"].includes(m.stage)) && !await d.keeps(row)) return null;
    const attempt=!m ? session : m.stage==="running" ? m.to.attempt : m.stage==="aborted" ? reopened(m) : m.from.attempt;
    const place:Location=m && !["running","aborted"].includes(m.stage) ? m.from.place : row.node_id ? {kind:"node",id:row.node_id} : {kind:"central"};
    return {workspace:currentWorkspaceId(),conversation:session,run:session,attempt,place,identity:row.owner,account:"own",audience:"private",harness:row.harness};
  }

  // ── 중앙에 확정하기 ──
  async function pull(seat:SeatCall,at:Reply,part:string,from:number,size:number,put:(at:number,data:Buffer)=>Promise<void>) {
    for (let offset=from;offset<size;) {
      const r=await seat("read",{...at,part,offset,len:CHUNK});
      const data=Buffer.from(String(r.data??""),"base64").subarray(0,size-offset);
      if (!data.length || Number(r.size)<size) throw new Hold("changed"); // 뒤로 길어진 것은 괜찮다. 잰 데까지만 읽고, 맞는지는 지문으로 본다.
      await put(offset,data);
      offset+=data.length;
    }
  }
  // 이 자리의 이름으로 기록이 없으면 중앙의 이름에 남은 같은 사람의 기록을 옮겨 쓴다. 격리 실행의 훅은 제 컴퓨터의 이름을 몰라 그리로 올렸다(#6820).
  // 이어 말하지 않고 쉬던 세션도 옮길 수 있어야 한다. 내용이 맞는지는 아래에서 원문의 지문으로 본다.
  async function claimLog(key:string,row:BoxRow):Promise<number> {
    const sessionId=row.conversation!, bytes=key ? await sessionLogWatermark("",sessionId) : 0;
    return bytes && await moveSessionLogKey({from:"",to:key,sessionId,owner:row.owner,expectBytes:bytes}) ? bytes : 0;
  }
  // 훅은 턴이 끝난 순간까지만 올린다. 하네스가 그 뒤에 적은 줄까지 원문과 길이·내용을 똑같이 맞춘다.
  async function syncLog(row:BoxRow,a:Attempt,seat:SeatCall,at:Reply,want:{bytes:number;sha256:string},ahead?:Ahead) {
    const key=nodeKey(a.place), id=row.conversation!;
    const put=async (atOffset:number,data:Buffer)=>{
      const v=await appendSessionLog({nodeId:key,sessionId:id,atOffset,data,harness:row.harness,owner:row.owner});
      // 그 사이 훅이 같은 구간을 올렸으면 이어진 자리에서 계속하도록 처음부터 다시 맞춘다.
      if (!v.ok || v.bytes!==atOffset+data.length) throw new Hold("log-race");
    };
    const fill=async()=>{
      const have=await sessionLogWatermark(key,id) || await claimLog(key,row);
      if (have>want.bytes) return;
      if (!have) throw new Hold("unrecorded"); // 훅이 한 번도 올리지 않은 대화다. 기록하는 세션인지 아직 모른다.
      if (ahead?.from===have) { for (let o=0;o<ahead.data.length;o+=STAGE_PAGE) await put(have+o,ahead.data.subarray(o,o+STAGE_PAGE)); return; }
      await pull(seat,at,"transcript",have,want.bytes,put);
    };
    await fill().catch(async e=>{ if ((e as Hold).code!=="log-race") throw e; await fill(); });
    const same=async()=>await sessionLogWatermark(key,id)===want.bytes && (await readTalk(itemsPool,key,id,row.harness,want.bytes))?.sha256===want.sha256;
    if (await same()) return;
    if (ahead) throw new Hold("changed"); // 답을 하던 도중에는 다음 도구를 오래 붙들 수 없다. 턴이 끝난 다음에 맞춘다.
    // 앞부분이 다르다. 원문이 다시 쓰였거나 다른 자리에서 갈라진 기록이다. 지우지 않고 따로 남긴 뒤 원문으로 다시 채운다.
    const aside="replaced:"+a.run+":"+key;
    await withTx(async c=>{
      for (const t of ["session_log_chunk","session_log"]) await dataStores.agents(c).query(`DELETE FROM ${t} WHERE node_id=$1 AND session_id=$2`,[aside,id]);
      for (const t of ["session_log_chunk","session_log"]) await dataStores.agents(c).query(`UPDATE ${t} SET node_id=$1 WHERE node_id=$2 AND session_id=$3`,[aside,key,id]);
    });
    await pull(seat,at,"transcript",0,want.bytes,put);
    if (!await same()) throw new Hold("log-mismatch");
  }
  async function saveSide(seat:SeatCall,at:Reply,side:SideEntry[]) {
    for (const h of await missingBlobs(side.map(f=>f.sha256))) {
      const f=side.find(x=>x.sha256===h)!, buf=Buffer.alloc(f.size);
      await pull(seat,at,"side/"+f.name,0,f.size,async (o,data)=>{ data.copy(buf,o); });
      await putBlob(h,buf);
    }
  }
  // 라이블리 밖에서 연 대화는 워크트리 도구가 하네스의 대화 번호로 적는다(kit/cli/repo-worktree-core.mjs의 sessionKey).
  const ownedAs=(row:BoxRow)=>[...row.was ?? [],...(row.conversation ? [row.harness+"-"+row.conversation] : [])];
  // 오래 걸릴 수 있어 시작만 시키고 결과를 묻는다.
  async function files(seat:SeatCall,place:Location,args:Record<string,unknown>,ticket:string,late?:()=>void) {
    const job=sha256(ticket).slice(0,24);
    try {
      let r=await seat("files",{...args,job,...await d.filesWay(place,ticket)},60_000);
      for (const until=d.now()+20*60_000;r.state==="running";r=await seat("filesStatus",{job})) {
        if (d.now()>until) throw new Hold("files-timeout");
        late?.(); // 던지면 표를 닫는다. 그 컴퓨터가 하던 일도 곧 멈춘다.
        await sleep(r.waitMs ?? 300);
      }
      if (r.state!=="done" || !r.result) throw new Hold("files",{code:r.code??"unknown"});
      return r.result;
    } finally { await closeTicket(ticket).catch(()=>undefined); }
  }
  async function saveFiles(row:BoxRow,a:Attempt,seat:SeatCall,side:SideEntry[],still:boolean,rest:boolean,late?:()=>void):Promise<{digest:string;woke:boolean}> {
    const root=still ? null : portableRoot(row);
    if (!root) {
      if (side.length) await attachSide(a,null,NO_FILES,side);
      return {digest:NO_FILES,woke:false};
    }
    const r=await files(seat,a.place,{action:"push",...root,...ref(a),rest,cwd:row.subpath,origins:await d.origins(),was:ownedAs(row)},await issueTicket(a,"push",{folder:root.subpath}),late);
    if (r.ok!==true) throw new Hold("files",{code:r.code,...(r.path?{path:r.path}:{}),...(r.conflicts?{conflicts:r.conflicts}:{})});
    await attachSide(a,String(r.digest),String(r.digest),side);
    return {digest:String(r.digest),woke:r.woke===true};
  }

  /** 턴이 끝난 자리를 재고 중앙에 그대로 옮겨 적는다. seal이면 잰 뒤에도 멈춰 둔다. still이면 같은 중앙에서 다시 여는 것이라 파일은 그 자리에 있다. */
  async function measure(a:Attempt,seal:boolean,still=false,ahead?:Ahead):Promise<TurnReceipt> {
    const row=await d.row(a.run);
    if (!row?.conversation) throw new Hold("no-conversation");
    if (!await d.keeps(row)) throw new Hold("not-kept");
    const seat=d.seat(a.place), at=await where(row,a);
    const p=await seat("prepareTransfer",{...at,peek:!seal,...(ahead ? {upto:ahead.upto} : {})},60_000).catch(()=>{ throw new Hold("unreachable"); });
    if (p.ok!==true) {
      const [why="",...file]=String(p.reason??p.code??"unmeasurable").split(":"); // «file-changed:subagents/agent-1.jsonl»
      throw new Hold(p.code==="busy" ? "jobs" : why,p.jobs ? {jobs:p.jobs} : file.length ? {file:file.join(":")} : undefined);
    }
    if (a.place.kind==="node" && p.marked!==false) throw new Hold("old-node"); // 기록을 끈 표식을 볼 줄 모르는 판이다. 곧 새 판으로 바뀐다.
    if (ahead && p.transcript.bytes!==ahead.upto) throw new Hold("old-node"); // 앞부분만 잴 줄 모르는 판이다
    if (p.transcript.bytes>talkMax()) throw new Hold("too-long"); // 확정할 때 중앙이 받아 주지 않는 크기다. 통째로 읽어 온 다음에 알면 늦다.
    if (seal && p.rest) await closeTurnEffects(a); // 하네스가 꺼져 있다. 결과를 모르던 바깥 동작도 더는 돌고 있지 않다.
    const side:SideEntry[]=p.side?.files??[];
    await syncLog(row,a,seat,at,p.transcript,ahead);
    await saveSide(seat,at,side);
    ahead?.late();
    const {digest,woke}=await saveFiles(row,a,seat,side,still,p.rest===true && !ahead,ahead?.late); // 도중의 저장은 사라진 세션의 컨테이너를 새로 열지 않는다. 그 자리에서 다시 여는 세션이 거기에 들어간다.
    // 담는 사이 돌던 판이거나, 멈춰 세울 것이 없던 쉬는 세션이다. 그동안 깨어나 새 일을 시작했으면 다음에 다시 잰다.
    if (woke || (seal && p.rest)) {
      const again=await seat("prepareTransfer",{...at,peek:false},60_000).catch(()=>{ throw new Hold("unreachable"); });
      if (again.ok!==true || again.transcript.sha256!==p.transcript.sha256 || !!again.rest!==!!p.rest) throw new Hold("changed");
    }
    return {session:a.run,transcript:{bytes:p.transcript.bytes,sha256:p.transcript.sha256},files:{project:row.project_id,digest},
      side:{digest:p.side.digest,names:side.map(f=>f.name)},runningJobs:p.runningJobs,unknownWrites:p.unknownWrites,conflicted:p.conflicted};
  }

  /**
   * 턴이 끝날 때마다 부른다. 이동이 없어도 여기까지는 중앙에서 이을 수 있게 된다.
   * 하네스를 멈추지 않고 재므로, 재는 사이 새 턴이 시작됐으면 이번 확정은 건너뛴다.
   */
  async function confirm(session:string):Promise<"confirmed"|"skipped"|Held> {
    const a=await resolve(session);
    if (!a || a.place.kind!=="node") return "skipped";
    const lease=await leaseOf(a.run);
    if (!lease || lease.revoked || lease.attempt!==a.attempt) return "skipped";
    try {
      const receipt=await measure(a,false);
      const row=(await d.row(session))!;
      const again=await d.seat(a.place)("prepareTransfer",{...await where(row,a),peek:true},60_000);
      if (again.ok!==true || again.transcript?.sha256!==receipt.transcript.sha256) return {code:"changed"};
      return await commit(a,receipt);
    } catch (e) { return heldOf(e); }
  }
  const heldOf=(e:unknown):Held=>e instanceof Hold ? {code:e.code,detail:e.detail} : {code:"failed",detail:(e as Error).message.slice(0,200)};
  async function commit(a:Attempt,receipt:TurnReceipt,halfway?:Before):Promise<"confirmed"|Held> {
    let why="";
    const saved=await withTx(async c=>{
      const p=await captureConfirmed(c,a,receipt,x=>{ why=x; },halfway);
      if (p) await saveConfirmed(c,a,p);
      return p;
    });
    return saved ? "confirmed" : {code:"not-settled",detail:{code:why}};
  }
  /** 방금 끝난 도구의 결과까지 적힌 자리를 찾는다. 하네스는 도구 뒤의 훅이 끝난 다음에 결과를 적는다. 함께 부른 도구가 더 도는 동안에는 저장하지 않는다. */
  async function toolsEnd(row:BoxRow,a:Attempt,seat:SeatCall,at:Reply,h:Pause,late:()=>void):Promise<Ahead> {
    const key=nodeKey(a.place), id=row.conversation!, from=await sessionLogWatermark(key,id), parts:Buffer[]=[], began=d.now();
    const turn=from ? (await readTalk(itemsPool,key,id,row.harness,from))?.turn : null;
    if (!turn) throw new Hold("unrecorded");
    for (let seen=from,rest=0;;await sleep(200)) {
      late();
      const size=Number((await seat("read",{...at,part:"transcript",offset:0,len:0})).size);
      if (!(size>=seen) || size-from>AHEAD_MAX) throw new Hold("changed");
      await pull(seat,at,"transcript",seen,size,async (_at,data)=>{ parts.push(data); turn.feed(data); });
      seen=size;
      const upto=turn.pause([...h.calls]);
      if (upto && upto<from) throw new Hold("changed");
      if (upto) return {from,upto,data:Buffer.concat(parts).subarray(0,upto-from),late};
      if (upto===0) rest||=d.now();
      // 기다리던 도구가 함께 부른 나머지일 수 있다. 하나씩 도는 도구라면 그것이 시작해야 끝이 난다.
      if (rest && (h.pressed || d.now()-rest>REST_MS) || d.now()-began>RESULT_MS) throw new Hold("tools");
    }
  }
  /** 답을 하던 도중에 확정한다. 부르는 쪽이 그동안 다음 도구를 붙들어 둔다. 끊기면 중앙은 여기까지의 대화와 파일에서 하던 일을 잇는다. */
  async function halfway(session:string,h:Pause):Promise<"confirmed"|"skipped"|Held> {
    const a=await resolve(session), lease=a && await leaseOf(session);
    if (!a || a.place.kind!=="node" || !lease || lease.revoked || lease.attempt!==a.attempt) return "skipped";
    const late=()=>{ if (h.over || d.now()>h.until) throw new Hold(h.over ? "ended" : "slow"); };
    try {
      const row=(await d.row(session))!, seat=d.seat(a.place), was=(await sessionPoint(a))?.checkpoint;
      const receipt=await measure(a,false,false,await toolsEnd(row,a,seat,await where(row,a),h,late));
      late();
      return await commit(a,receipt,{bytes:was?.seal?.bytes ?? 0,scope:was?.seal?.scope ?? null,inputSeq:was?.inputSeq ?? 0,queued:was?.seal?.queued ?? []});
    } catch (e) { return heldOf(e); }
  }

  // 중앙에서 사양만 바꿔 다시 연다. 작업 폴더는 그 자리에 그대로 있다. 노드에서는 그 컴퓨터가 끝내 못 열면 중앙으로 와야 하므로 담아 둔다.
  const stays=(m:Transfer)=>m.request.respec===true && m.from.place.kind==="central";

  // ── 새 자리 준비 ──
  // 세션을 컨테이너로 띄우는 자리는 작업 폴더를 풀려고 그 시도의 컨테이너를 먼저 연다. 띄울 때 그 예약을 그대로 댄다. 새로 예약하면 쓰이지
  // 않은 예약이 남아 브로커가 임대를 받지 않는다. 띄우기 전에 늘 다시 풀므로 이 프로세스의 기억이면 충분하다.
  const opened=new Map<string,string>();
  async function bringFiles(m:Transfer):Promise<{project:number|null;digest:string}|null> {
    const row=await d.row(m.from.run);
    if (!row) return null;
    if (stays(m)) return {project:row.project_id,digest:NO_FILES};
    const want:FilesVersion|null=m.checkpoint ? (m.checkpoint.files===NO_FILES ? null : await filesByDigest(m.from.run,m.checkpoint.files)) :
      portableRoot(row) ? await latestFiles(m.from) : null;
    const root=portableRoot(row);
    if (!want || !root) return !m.checkpoint || m.checkpoint.files===NO_FILES ? {project:row.project_id,digest:NO_FILES} : null;
    // 같은 자리에서 사양만 바꾸면 작업 폴더가 거기 그대로 있어 풀지 않는다. 컨테이너로 띄우는 컴퓨터는 앞 시도의 컨테이너가 있는 동안
    // 새 시도의 것을 열지 않으므로, 풀려고 하면 떠나지도 못한다.
    if (m.request.respec && samePlace(m.from.place,m.to.place)) return {project:row.project_id,digest:want.digest};
    // 겹친 파일이 있으면 여기 것을 그대로 두고 세션의 것은 새 폴더에 따로 둔다. 사람이 컴퓨터를 골랐으면 묻느라 멈추지 않는다. 멈춘 동안 보낸 말은 옛 자리에서
    // 돌게 된다. 고른 자리가 받지 못해 다른 자리로 돌린 이동도 같다. 원본을 이미 멈춰서, 기다리는 동안 어디서도 돌지 않는다. AI가 스스로 청한 이동은 떠나기
    // 전에 멈추고 사람이 정하기를 기다린다.
    const seat=d.seat(m.to.place), aside=m.lost || m.redirected || m.request.chosen || (await moveNote(m.id))?.beside ? asideFolder(m) : null;
    const r=await files(seat,m.to.place,{action:"pull",...root,...ref(m.to),need:needOf(m.request),cwd:row.subpath,...(aside ? {aside} : {}),
      user:{userId:row.owner},repos:await d.repos(m.from.run,want.digest,row.owner,m.to.place)},await issueTicket(m.to,"pull",{files:want.id,folder:root.subpath}));
    if (r.ok!==true) throw new Hold(r.code==="conflict"?"file-conflict":r.code==="no-room"?"no-room":"files",
      {code:r.code,...(r.path?{path:r.path}:{}),...(r.conflicts?{conflicts:(r.conflicts as string[]).slice(0,20)}:{})});
    if (r.seat) opened.set(m.to.attempt,String(r.seat)); else opened.delete(m.to.attempt);
    const left=leftOf(want.manifest.skipped);
    if (left) await note(m.id,{left});
    if (r.aside?.length) await note(m.id,{aside:{folder:aside,count:r.aside.length,files:r.aside.slice(0,20),...(r.branches ? {branches:r.branches} : {}),...(r.at ? {at:r.at} : {})}});
    return {project:row.project_id,digest:String(r.digest)};
  }
  async function stage(seat:SeatCall,base:Reply,part:string,src:Talk) {
    for (let at=0,more=true;more;) {
      const page=await src.read(at,at+STAGE_PAGE);
      for (let o=0;o===0 || o<page.length;o+=CHUNK) await seat("put",{...base,part,offset:at+o,data:page.subarray(o,o+CHUNK).toString("base64")});
      at+=page.length;
      more=page.length>0 && at<src.bytes; // 읽는 사이 지워져 모자라면 받는 쪽이 지문을 견주고 거절한다
    }
    const r=await seat("commit",{...base,part,bytes:src.bytes,sha256:src.sha256},60_000+src.bytes/10_000); // 느린 디스크에서도 초당 10MB는 확인하고 옮겨 적는다
    if (r.ok!==true) throw new Hold("place-transcript",{code:r.code});
  }

  // 같은 시도의 예약은 언제나 같은 조건으로 청한다. 다르면 자리가 거절한다.
  const needOf=(q:MoveRequest)=>({cpus:q.cpus??q.grown?.cpus??0,memMb:q.memMb??q.grown?.memMb??0});
  // 뜰 자리의 메모리를 미리 잡는다. 같은 시도로 다시 부르면 같은 번호를 주고 기한만 늘린다. 답의 시각은 그 컴퓨터의 것이다.
  const take=(to:Attempt,need:MoveRequest)=>d.seat(to.place)("reserve",{attempt:to.attempt,session:to.run,
    need:needOf(need),ttlMs:RESERVE_MS}).catch(()=>null);

  /** 마지막에 쓰던 모델. 거의 늘 끝에 있으므로 끝에서부터 넓혀 가며 본다. */
  async function lastModel(talk:Talk):Promise<string|undefined> {
    for (let span=STOP_TAIL;;span*=8) {
      const from=Math.max(0,talk.bytes-span), model=carriedClaudeModel(await talk.read(from,talk.bytes));
      if (model || from===0 || span>=STOP_REACH) return model;
    }
  }

  async function resume(m:Transfer,turn:VerifiedTurn):Promise<"running"|"unknown"|"refused"> {
    const row=await d.row(m.from.run), to=m.to, seat=d.seat(to.place);
    if (!row) return "refused";
    try {
      const made=await d.launch(row,to,turn.conversation);
      const model=row.harness==="claude" ? await lastModel(turn.transcript) : undefined; // 별칭(opus)은 컴퓨터마다 다른 모델로 풀린다
      const first=row.harness==="codex" ? (await turn.transcript.read(0,64*1024)).toString("utf8").split("\n",1)[0] : null;
      const base={...ref(to),user:made.user,harness:row.harness,conversation:turn.conversation,rootKey:made.input.rootKey,subpath:made.input.subpath,
        hostProfile:made.hostProfile,firstLine:first};
      await stage(seat,base,"transcript",turn.transcript);
      const kept=m.lost && typeof m.lost.confirmed!=="number" ? null :
        m.checkpoint?.files===NO_FILES ? await latestFiles(m.from,NO_FILES) : await filesByDigest(m.from.run,m.checkpoint!.files);
      for (const f of kept?.side??[]) {
        const data=await sideBytes(m,kept!,f);
        await stage(seat,base,"side/"+f.name,{bytes:data.length,sha256:f.sha256,read:async (x,y)=>data.subarray(x,y)});
      }
      // 예약은 한 번 쓰면 사라지고, 그 컴퓨터의 에이전트가 다시 떴어도 사라진다. 띄우기 직전에 다시 받는다.
      const open=opened.get(to.attempt), held=open ? {ok:true as const,reservation:{id:open}} : await take(to,m.request);
      if (!held || (!held.ok && !held.soft)) throw new Hold(held?.code==="capacity" || held?.code==="limit" ? "no-room" : "unreachable",held?{reason:held.reason}:undefined);
      // 새 자리는 방금 알려 준 제 시각부터 임대를 센다. 시작 요청이 늦게 닿으면(잠들었다 깬 컴퓨터) 스스로 거절한다.
      // 중앙은 그 답을 받은 지금부터 센다. 늘 새 자리보다 늦게 끝난다. 새 자리의 첫 갱신이 이 행을 찾아야 하므로 띄우기 전에 연다.
      const leased=to.place.kind==="node", clock=leased ? await seat("observe",ref(to)) : null;
      if (leased && !await grantLease(itemsPool,to,undefined,{talk:turn.conversation})) return "refused";
      d.arriving(to.place,to.run);
      // 사람이 고른 대로 옮긴 것이 아니면 AI에게 할 말이 따라간다(transfer-texts). 줄여서 열지 묻는 창이 뜨면 그 말이 사람을 기다리느라 들어가지 못한다.
      const asIs=!!m.lost || !!m.redirected || !m.request.chosen;
      const r=await seat("start",{...base,input:{...made.input,...(model ? {resumeModel:model} : {}),...(asIs ? {resumeAsIs:true} : {}),...(held.ok ? {seat:{attempt:to.attempt,reservation:held.reservation.id}} : {reportAttempt:to.attempt})},invites:made.invites,leased,from:clock?.at,
        transcript:{bytes:turn.transcript.bytes,sha256:turn.transcript.sha256}},90_000);
      // 띄우지 못했으면 예약이 남는다. 다시 해 볼 때는 새로 받는다.
      if (held.ok && !open && r.state!=="unknown") await seat("release",{attempt:to.attempt,reservation:held.reservation.id}).catch(()=>undefined);
      if (r.state==="running") {
        opened.delete(to.attempt);
        // 이어 열기에 실패하면 하네스는 곧 끝나고 런처 셸만 남는다. 잠깐 뒤에도 하네스가 있는지 본다.
        await sleep(2_500);
        const seen=await seat("observe",ref(to)).catch(()=>null);
        if (seen?.state==="running" && seen.harness===false) { await note(m.id,{held:{code:"harness-exited"}}); await driver.stop(to); return "refused"; }
        return seen?.state==="gone" ? "refused" : "running";
      }
      await note(m.id,{held:{code:"start-"+(r.code??r.state),detail:r.reason}});
      if (r.state==="refused") await dropLease(to);
      return r.state==="refused" ? "refused" : "unknown";
    } catch (e) {
      const h=e instanceof Hold ? {code:e.code,detail:e.detail} : {code:"unreachable",detail:(e as Error).message.slice(0,200)};
      await note(m.id,{held:h});
      logger.warn({move:m.id,session:m.from.run,...h},"세션 이동: 새 자리에서 열지 못했다");
      return e instanceof Hold ? "refused" : "unknown";
    }
  }
  async function sideBytes(m:Transfer,v:FilesVersion,f:SideEntry):Promise<Buffer> {
    const ticket=await issueTicket(m.to,"pull",{files:v.id});
    try {
      const b=await blobFor(await openTicket(ticket),f.sha256);
      if (!b) throw new Hold("side-missing",{name:f.name});
      const parts:Buffer[]=[];
      for await (const x of b.stream) parts.push(Buffer.from(x as Buffer));
      return Buffer.concat(parts);
    } finally { await closeTicket(ticket).catch(()=>undefined); }
  }

  // 띄우기 전에 자리가 거둬진 시도. 끝난 시도의 번호로는 다시 열 수 없으므로 그 이동을 접고 새 번호로 다시 한다.
  const lapsed=new Set<string>();
  /** 그 자리에 있는 대화 원문. from은 그 자리부터 끝까지 읽는다. */
  async function written(session:string) {
    const of=await resolve(session), row=of && await d.row(session);
    if (!of || !row) return null;
    const seat=d.seat(of.place), at=await where(row,of), size=Number((await seat("read",{...at,part:"transcript",offset:0,len:0})).size);
    return {of,harness:row.harness,size,async from(start:number) {
      const parts:Buffer[]=[];
      await pull(seat,at,"transcript",start,size,async (_at,data)=>{ parts.push(data); });
      return Buffer.concat(parts);
    }};
  }
  /** 마지막 확정 뒤에 사람이 멈춘 자국. 하네스를 세우지 않고 원문의 끝만 읽는다. at은 원문 안의 자리다. whole이면 이미 확정한 것도 보고, far면 사람의 말이 나올 때까지 앞으로 넓혀 읽는다. */
  async function stopped(session:string,whole=false,far=false):Promise<StopMark|null> {
    const talk=await written(session);
    if (!talk) return null;
    const floor=whole ? 0 : (await sessionPoint(talk.of))?.checkpoint.seal?.bytes ?? 0;
    for (let span=STOP_TAIL;;span*=8) {
      const from=Math.max(floor,talk.size-span), mark=stoppedIn(talk.harness,await talk.from(from));
      if (!mark || !far || mark.last!==null || from===floor || span>=STOP_REACH) return mark && {...mark,at:from+mark.at};
    }
  }
  /** 원문의 끝을 보고 답한다. 알 수 없으면 null이다. 마지막 줄 하나가 클 수 있어, 알 수 있는 줄이 나올 때까지 앞으로 넓혀 읽는다. */
  async function atEnd<T>(session:string,read:(harness:string,part:Buffer)=>T|null):Promise<T|null> {
    const talk=await written(session);
    for (let span=STOP_TAIL;talk;span*=8) {
      const from=Math.max(0,talk.size-span), found=read(talk.harness,await talk.from(from));
      if (found!==null || from===0 || span>=STOP_REACH) return found;
    }
    return null;
  }
  const unfinished=(session:string,cancelled?:unknown)=>atEnd(session,(harness,part)=>unfinishedIn(harness,part,cancelled));
  /** 답 없이 선 마지막 말. 다른 하네스는 취소한 말에도 멈춘 자국을 남기므로 클로드에서만 읽는다. */
  const unanswered=async(session:string,before?:number)=>(await resolve(session))?.harness==="claude" ? atEnd(session,(harness,part)=>unansweredIn(harness,part,before)) : "";
  /** 꺼진 하네스가 읽지 못하고 남긴 말. 말은 도구 하나가 도는 동안만 줄을 서므로 원문의 끝에 있다. */
  async function unread(session:string):Promise<string[]> {
    const talk=await written(session);
    return talk ? waitingIn(talk.harness,await talk.from(Math.max(0,talk.size-UNREAD_TAIL))) : [];
  }

  const ready=async(p:Location)=>d.online(p) || await d.wake(p);
  const driver:PortableExecution={
    now:d.now, resolve,
    async current(a) {
      const row=await d.row(a.run).catch(()=>undefined);
      return row===undefined ? "unknown" : !row || row.exited || row.superseded ? "cancelled" : "active";
    },
    allowed:(a,b,need)=>d.allowed(a,b,need),
    async seats(a) {
      const list=await d.candidates(a), talk=d.online(a.place) ? (await d.row(a.run))?.conversation : null; // 끊긴 자리에서는 앞서 확정한 지점으로 잇는다. 지금 길이는 상관없다.
      return talk && await sessionLogWatermark(nodeKey(a.place),talk)>talkMax() ? list.map(c=>({...c,blocked:"too-long"})) : list;
    },
    relayAvailable:async()=>false, resizeAvailable:async()=>false,
    async reserve(to,need):Promise<Seat|null> {
      const r=await ready(to.place) ? await take(to,need) : null, seat={attempt:to.attempt,place:to.place};
      if (r && !r.ok && r.soft) return {...seat,id:"open-"+to.attempt,expiresAt:d.now()+RESERVE_MS};
      return r?.ok ? {...seat,id:r.reservation.id,expiresAt:d.now()+r.reservation.expiresAt-r.at} : null;
    },
    // 턴이 끝나기를 기다리는 사이 쓰지 않아 꺼졌을 수 있다.
    valid:async s=>!lapsed.has(s.attempt) && ready(s.place),
    // 닿지 못하면 그대로 둔다. 쓰지 않은 예약은 기한이 지나면 사라진다.
    async release(s) {
      // 접은 이동이면 그 시도를 폐기한다. 작업 폴더를 풀려고 먼저 열어 둔 컨테이너가 있을 수 있다.
      const over=await one(itemsPool,"SELECT run_ref FROM org_execution_transfer WHERE to_attempt=$1 AND stage='aborted'",[s.attempt]);
      await d.seat(s.place)("release",{attempt:s.attempt,reservation:s.id,session:over?.run_ref}).catch(()=>undefined);
    },
    async boundary(m) {
      try {
        // 표시를 먼저 하고 «보내는 중»인 말이 있나 본다. 보내는 쪽은 행을 먼저 잡고 이 표시를 본다. 막힌 판에 친 글은 사라진다.
        await note(m.id,{sealed:true});
        if (await one(itemsPool,"SELECT 1 FROM org_session_outbox WHERE session_id=$1 AND status='sending' LIMIT 1",[m.from.run])) throw new Hold("sending");
        await d.hold(m.from);
        const r=await measure(m.from,true,stays(m));
        await note(m.id,{held:null,measured:d.now()});
        return r;
      } catch (e) {
        const h=e instanceof Hold ? {code:e.code,detail:e.detail} : {code:"failed",detail:(e as Error).message.slice(0,200)};
        await note(m.id,{held:h});
        return null;
      }
    },
    async destinationFiles(m) {
      try { return await bringFiles(m); }
      catch (e) {
        const h=e instanceof Hold ? {code:e.code,detail:e.detail} : {code:"destination",detail:(e as Error).message.slice(0,200)};
        if ((h.detail as {code?:string}|undefined)?.code==="seat-gone") lapsed.add(m.to.attempt);
        await note(m.id,{held:{...h,there:true}}); // 받는 쪽에서 막혔다
        logger.warn({move:m.id,session:m.from.run,...h},"세션 이동: 새 자리에 작업 폴더를 놓지 못했다");
        return null;
      }
    },
    async unsettled(m,why) {
      await note(m.id,{held:{code:"not-settled",detail:{code:why}}});
      logger.warn({move:m.id,session:m.from.run,why},"세션 이동: 끝난 턴으로 확정하지 못했다");
    },
    // 사람이 고른 것이면 화면에 까닭을 남긴다. AI가 청한 이동과 사양 바꾸기는 남은 일을 이 자리에서 이어 가게 대화에 알린다. 밀린 말보다 먼저 닿아야 한다.
    async folded(m) {
      const held=(await moveNote(m.id))?.held as Held|null|undefined ?? null;
      if (m.request.chosen) return void await note(m.id,{failed:held ?? {code:"expired"}});
      await tell(itemsPool,m.from.run,foldedText(m,held));
    },
    async hopeless(m) {
      const held=(await moveNote(m.id))?.held as Held|null|undefined;
      return !!held && DEAD_ENDS.has(whyHeld(held));
    },
    // 확정에 실패했거나 이동을 그만뒀다. 멈춰 둔 원본을 다시 잇는다. 사람이 고른 것이고 곧 다시 해 보면 될 까닭이면 입력은 막아 둔다. 풀면 기다리던 말이
    // 여기서 돌고, 그 턴이 끝날 때까지 떠나지 못한다. 되풀이되면 푼다.
    async unseal(m,open=false) {
      await d.seat(m.from.place)("resume",ref(m.from)).catch(()=>undefined);
      const now=await one(itemsPool,"SELECT stage,note FROM org_execution_transfer WHERE move_id=$1",[m.id]), again=now?.stage==="reserved", tries=Number(now?.note?.tries ?? 0)+1;
      // 끊긴 컴퓨터에는 풀어도 전할 수 없다. 돌아오거나 다른 자리에서 이을 때까지 막아 둔다.
      if (!open && again && m.request.chosen && (!d.online(m.from.place) || tries<=SHUT_TRIES && passing(now?.note?.held))) return note(m.id,{tries}).then(()=>undefined);
      await note(m.id,{sealed:false});
      // 접은 이동이면 임대도 되돌린다. 잠시 뒤 다시 해 볼 이동이면 그때 다시 둔다.
      if (!again) await d.letGo(m.from);
      d.deliver(m.from.run,m.from.place);
    },
    // 물어보지 못해도, 거둔 임대가 여유 시간까지 지났으면 저쪽은 더 쓰지 못한다.
    async stop(a) {
      // 도착한 적이 없는 시도면 버리는 목적지다. 임대를 먼저 거둬야 꺼진 채여도 언젠가 «더 쓰지 못한다»가 되고, 말이 계속 그리로 가지 않는다.
      if (await one(itemsPool,"SELECT 1 FROM org_execution_transfer WHERE run_ref=$1 AND to_attempt=$2 AND stage<>'running'",[a.run,a.attempt])) await banLease(a);
      const r=await d.seat(a.place)("stop",ref(a),30_000).catch(()=>null);
      if (r?.state!=="gone" && !(a.place.kind==="node" && await leaseSpent(a))) return r?.state==="still" ? "still" : "unknown";
      d.departed(a.place,a.run);
      return "gone";
    },
    async status(to) {
      const r=await d.seat(to.place)("observe",ref(to)).catch(()=>null);
      // 런처 셸만 남은 판은 재개한 것이 아니다. 시작 단계가 다시 확인하고 정리한다.
      return r?.state==="gone" || r?.state==="running" && r.harness===false ? "gone" : r?.state==="running" ? "running" : "unknown";
    },
    async returned(m) {
      const l=await leaseOf(m.from.run);
      return !!l && l.attempt===m.from.attempt && !l.revoked && !l.expired;
    },
    resume,
    // 새 자리가 떴다고 확정하기 직전. 세션 행과 대화 기록의 자리를 함께 옮긴다. 중간에 죽어도 다시 부르면 같은 결과다.
    async settle(m) {
      const row=await d.row(m.from.run);
      if (!row?.conversation) throw Error("session-missing");
      const seen=await d.seat(m.to.place)("observe",ref(m.to)).catch(()=>null);
      const to=nodeKey(m.to.place), from=await logPlace(m);
      if (from!==null && from!==to) {
        const bytes=await sessionLogWatermark(from,row.conversation);
        if (bytes) await moveSessionLogKey({from,to,sessionId:row.conversation,owner:row.owner,expectBytes:bytes});
      }
      await d.arrived(m,row,typeof seen?.dir==="string" ? seen.dir : null);
    },
    async finished(m,text) {
      await d.letGo(m.to);
      // 이어 갈 말은 한 번만 넣는다. 표시와 넣기를 한 트랜잭션에서 한다.
      await withTx(async c=>{
        if (!await one(dataStores.runtime(c),`UPDATE org_execution_transfer SET note=COALESCE(note,'{}'::jsonb)||'{"told":true,"held":null}'::jsonb
          WHERE move_id=$1 AND NOT COALESCE(note,'{}'::jsonb) ? 'told' RETURNING id`,[m.id])) return;
        // 사람이 멈춘 턴의 말은 다시 전하지 않는다.
        const given="session_id=$1 AND status IN ('delivered','sent','sending') AND (id>$2 OR id=ANY($3::bigint[]))";
        const which=[m.from.run,m.checkpoint?.inputSeq??0,m.checkpoint?.seal?.queued??[],m.lost?.dropped??[]];
        const dropped=m.lost?.dropped ? Number((await one(c,`SELECT count(*) AS n FROM org_session_outbox WHERE ${given} AND id=ANY($4::bigint[])`,which))?.n) : 0;
        const replay=m.lost ? await q(dataStores.agents(c),`UPDATE org_session_outbox SET status='queued',attempts=0,last_error=NULL,delivered_at=NULL,updated_at=now()
          WHERE ${given} AND NOT id=ANY($4::bigint[]) RETURNING id`,which) : [];
        const queued=Number((await one(c,"SELECT count(*) AS n FROM org_session_outbox WHERE session_id=$1 AND status='queued'",[m.from.run]))?.n);
        const said=text({replay:replay.length,queued,dropped});
        // 밀린 말이 있으면 안내가 그보다 먼저 닿아야 한다.
        if (said) await tell(c,m.from.run,said);
      });
      d.deliver(m.from.run,m.to.place);
    },
  };
  /** 도는 도중 기록을 남기지 않기로 바뀐 세션인가. 끝난 세션은 아니다. */
  async function unkept(session:string):Promise<boolean> {
    const row=await d.row(session);
    return !!row && !row.exited && !row.superseded && !await d.keeps(row);
  }
  /** 평소의 기록이 이 대화를 받은 적이 있나. 그 컴퓨터에서 처음부터 기록을 끄고 연 세션은 서버가 모르고, 올라오는 것만 없다. */
  async function recorded(a:Attempt):Promise<boolean> {
    const row=await d.row(a.run);
    return !!row?.conversation && await sessionLogWatermark(nodeKey(a.place),row.conversation)>0;
  }
  /** 맡긴 뒤 대화가 바뀌었으면(known과 다르면) 새 대화를 알린다. 알릴 것이 없거나 아직 재지 못하면 null이다. */
  async function introduce(a:Attempt,known:unknown):Promise<{conversation:string}|"not-kept"|null> {
    const row=await d.row(a.run);
    if (!row?.conversation || row.conversation===known) return null;
    const p=await d.seat(a.place)("prepareTransfer",{...await where(row,a),peek:true},60_000).catch(()=>null);
    return p?.ok===true ? {conversation:row.conversation} : p?.reason==="not-kept" ? "not-kept" : null;
  }
  /** 임대를 맡길 때 함께 알릴 대화의 자리. 그 컴퓨터가 기록을 끈 표식을 찾는다. */
  const talkOf=async(a:Attempt)=>{ const row=await d.row(a.run); return row ? where(row,a) : null; };
  return {...driver,confirm,halfway,stopped,unfinished,unanswered,unread,note,unkept,recorded,introduce,talkOf,attemptOf:(session:string)=>resolve(session,true),adoptable:async(session:string)=>{ const a=await resolve(session); return a?.place.kind==="node" ? a : null; },
    lastConfirmed};
}
export type BoxDriver=ReturnType<typeof boxDriver>;
