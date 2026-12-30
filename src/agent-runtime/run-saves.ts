// #6704. 등록 에이전트의 실행이 도는 동안 중앙에 두는 저장 지점. 판(agent-jobs/runner)이 도구가 모두 끝난 사이에 작업 폴더를 담아 올리고 대화 묶음과
// 읽은 말을 함께 보낸다. 셋을 한 트랜잭션에서 적는다. 컴퓨터가 끊기면 중앙은 이 지점에서 잇고, 옮길 때도 이 지점을 넘긴다.
// 담고 푸는 일은 판이 한다. 중앙의 컨테이너든 사람의 컴퓨터든 판은 이미 그 폴더와 계정으로 돌고 있어 따로 들어갈 길이 필요 없다.
import { dataStores } from "../db/data-stores.js";
import { gunzipSync } from "node:zlib";
import type { RunnerJob } from "../agent-jobs/runner.js";
import { one, q, withTx, itemsPool, type Db } from "../db/client.js";
import { logger } from "../log.js";
import { lastConfirmed, leaseOf, saveConfirmed } from "./execution-lease.js";
import type { RunGuard } from "./run-guard.js";
import { folderOf, jobOfAttempt, placeOf, restLease, runAttempt, runSeat, type RunJob, type RunSeat } from "./run-place.js";
import { addInput, lockConversation, markRead } from "./store.js";
import { versionOf } from "./transfer-artifacts.js";
import { NO_TALK } from "./transfer-checkpoint.js";
import { pushTransfer, transferAtBoundary, withdraw } from "./transfer-control.js";
import { filesByDigest, filesToBring, issueTicket, pinTalk, putTalk, readTalk, TICKET_HEADER } from "./transfer-files.js";
import { TRANSFER_FILES_PATH } from "./transfer-files-routes.js";
import { asideFolder, asideSay, stayedText, type Aside } from "./transfer-texts.js";
import { arrivedAs, attemptWrites, beginSessionEffect, effectKinds, endSessionEffect, lastTransfer, noteMove, type EffectAnswer } from "./turn-transfer-store.js";
import type { Attempt, Checkpoint, Seal } from "./turn-transfer.js";

/** 판이 보는 게이트웨이의 주소와, 머리말로 밝힐 워크스페이스. */
export interface SaveView { gateway:string; slug:string|null }
type Save=NonNullable<RunnerJob["save"]>;
export interface SaveDeps {
  /** 판에 넘길 담는 글(node/workspace-pack)과 그것을 띄우는 글. */
  pack():Promise<{loader:string;code:string}>;
  /** 이 실행이 끊기면 중앙이 이을 수 있나. */
  guarded(s:RunSeat):Promise<boolean>;
  /** 그 컴퓨터에 두는 임대. */
  guard:Pick<RunGuard,"hold"|"begin"|"free"|"adopt">;
  /** 도는 동안 지점을 두는 간격. 없으면 15초. */
  everyMs?:number;
}
const EVERY_MS=15_000;
const way=(view:SaveView,ticket:string)=>({url:view.gateway.replace(/\/+$/,"")+TRANSFER_FILES_PATH,headers:{[TICKET_HEADER]:ticket,...(view.slug ? {"x-lively-workspace":view.slug} : {})}});

/**
 * 판의 첫 말에 실어 줄 것. 끊겨도 중앙이 이을 수 없고 다른 자리에서 받아 올 것도 없는 실행이면 null이다.
 * 이 폴더를 다른 자리에서도 쓰면(옮긴 대화, 같은 에이전트의 다른 대화) 그쪽에서 바뀐 것을 먼저 받는다. 옮겨 온 실행만 못 받으면 시작하지 않는다.
 */
export async function savesFor(session:string,view:SaveView,d:SaveDeps,boot=false):Promise<Save|null> {
  const s=await runSeat(session);
  if (!s || s.tools!=="computer" || s.harness!=="claude") return null;
  const m=s.moved?.attempt ? await lastTransfer(s.run) : null, here=m?.to.attempt===s.attempt ? m : null, {name,named}=folderOf(s), place=placeOf(s.node);
  const [guarded,want]=await Promise.all([d.guarded(s),here?.stage==="starting" ? filesByDigest(s.run,here.checkpoint?.files ?? "").then(v=>v ? [v.id] : []) : filesToBring(name,place,!named)]);
  if (!s.moved && !guarded && !want.length) return null;
  const again=!!await one(itemsPool,"SELECT 1 FROM org_execution_effect WHERE run_ref=$1 AND replay_of IS NOT NULL AND settled_at IS NULL LIMIT 1",[s.run]);
  const bring=await Promise.all(want.map(async files=>({...way(view,await issueTicket({run:s.run,attempt:s.attempt,place},"pull",{files,folder:name,temp:named ? null : s.session})),
    aside:asideFolder(here ?? {id:String(files).padStart(8,"0"),created:Date.now()})})));
  // start를 받은 판은 startAt의 답을 듣기 전에 하네스를 띄우지 않는다. 옮겨 온 실행은 도착한 다음에 연다(readyAt).
  if (boot && guarded && here?.stage!=="starting") await d.guard.hold(s);
  return {...await d.pack(),...(s.moved ? {arrive:true} : {}),...(bring.length ? {bring} : {}),
    ...(guarded ? {start:true,everyMs:d.everyMs ?? EVERY_MS} : {}),...(guarded || again ? {gate:true} : {})};
}

/** 이 작업이 아직 그 실행의 자리인가. 이미 다른 자리로 갔으면 null이다. */
async function own(session:string) {
  const s=await runSeat(session), a=s && await runAttempt(session);
  return s && a && a.attempt===s.attempt ? {s,a} : null;
}
/** 지점 하나를 담을 표. gone이면 다른 자리가 맡은 실행이다. */
export async function openSave(session:string,view:SaveView):Promise<{push:Record<string,unknown>}|{gone:true}> {
  const o=await own(session);
  if (!o) return {gone:true};
  const {s,a}=o, {name:folder,named}=folderOf(s);
  // 등록된 저장소라도 받는 자리에 이 에이전트의 자격이 있다는 보장이 없다. 역사까지 담아 어디서든 풀리게 한다.
  return {push:{...way(view,await issueTicket(a,"push",{folder,temp:named ? null : s.session})),session:folder.replace(/[^\w-]/g,"-"),cwd:"",origins:[]}};
}

/** 판이 앞 자리의 파일을 받았다(또는 받지 못했다). 여기서부터 이 자리의 실행이다. say는 첫 말 뒤에 붙일 안내다. */
export async function readyAt(session:string,r:{ok:boolean;start?:boolean;code?:string;path?:string;asides?:(Omit<Aside,"count">)[]},d:Pick<SaveDeps,"guard">):Promise<{ok:boolean;again?:true;say?:string}> {
  const s=await runSeat(session), m=s && await lastTransfer(s.run);
  if (!s?.live) return {ok:false};
  const here=m && m.to.attempt===s.attempt ? m : null, asides=(r.asides ?? []).map((a):Aside=>({...a,count:a.files.length,files:a.files.slice(0,20)}));
  if (here && here.stage!=="running") {
    if (here.stage!=="starting" || here.stopping) return {ok:false};
    if (!r.ok) { await noteMove(here.id,{held:{code:"files",detail:{code:r.code,...(r.path ? {path:r.path} : {})}}}); return {ok:false}; }
    await noteMove(here.id,{ready:s.job,...(asides[0] ? {aside:asides[0]} : {})});
    // 도착을 적기 전에 시작한 확인이 아직 돌고 있으면 그 답은 이 도착을 모른다. 끝난 다음에 한 번 더 민다. 접기로 한 것이 아니면 판이 다시 묻게 한다.
    if (await pushTransfer(here.id)!=="running" && await pushTransfer(here.id)!=="running") {
      const now=await lastTransfer(s.run);
      if (now?.id!==here.id || now.stage!=="running") return now?.id===here.id && now.stage==="starting" && !now.stopping ? {ok:false,again:true} : {ok:false};
    }
  } else if (!r.ok) return {ok:false};
  if (r.start && (await leaseOf(s.run))?.attempt!==s.attempt) await d.guard.hold(s);
  return {ok:true,...(asides.length ? {say:asides.map(asideSay).join("\n\n")} : {})};
}

/** 아직 아무 일도 하지 않은 지점. 첫 말도 기록에 없으므로 이어받은 자리가 처음부터 다시 한다. */
const startPoint=(db:Db,s:Ran,files:string)=>pointOf(db,s,{conversation:null,files,read:[],last:false},NO_TALK,0,[]);
type Ran=Pick<RunJob,"run"|"session"|"attempt">;
/** 그 시도의 마지막 지점. 옮겨 온 뒤 아직 아무것도 시작하지 않았으면 넘겨받은 파일 그대로가 지점이다. */
export async function carriedPoint(a:Pick<Attempt,"run"|"attempt">):Promise<Checkpoint|null> {
  const have=await lastConfirmed(a);
  if (have) return have.checkpoint;
  const m=await arrivedAs(a);
  if (!m?.checkpoint) return null;
  const p=await startPoint(itemsPool,{run:a.run,attempt:a.attempt,session:(await jobOfAttempt(a.run,a.attempt))?.session ?? ""},m.checkpoint.files);
  await saveConfirmed(itemsPool,a,p);
  return p;
}
async function pointOf(db:Db,s:Ran,p:Point,transcript:string,bytes:number,read:number[]):Promise<Checkpoint> {
  // 끝을 적지 않은 것은 백그라운드로 띄운 명령이나 하위 에이전트가 한 동작이다. 결과를 이 기록이 아직 모를 수 있어 그 앞까지만 확정한다.
  const ops=Number((await one(db,`SELECT COALESCE(MIN(op) FILTER (WHERE attempt=$2 AND done_at IS NULL AND replay_of IS NULL)-1,MAX(op),0) AS n
    FROM org_execution_effect WHERE run_ref=$1`,[s.run,s.attempt]))?.n);
  const seal:Seal={v:1,session:s.session,bytes,project:null,scope:"run",inputs:"run",waiting:[],ops,...(p.conversation ? {talk:p.conversation} : {}),read,...(p.last ? {last:true} : {})};
  const body:Omit<Checkpoint,"id">={seal,attempt:s.attempt,transcript,files:p.files,approvals:"run",tools:"run",inputSeq:0,unknownWrites:0,runningJobs:0,conflicted:false};
  return {...body,id:versionOf([s.run,body])};
}
/**
 * 하네스를 띄우기 직전이다. ok나 빈 답이면 띄워도 된다. again이면 다시 물어야 하고, gone이면 띄우지 않는다. 폴더를 담지 못했으면(files가 없다) 이어받을 수 없는 실행으로 시작한다.
 */
export async function startAt(session:string,files:string|null,d:Pick<SaveDeps,"guard">):Promise<{ok:boolean;again?:true;gone?:true}> {
  const o=await own(session);
  if (!o) return {ok:false,gone:true};
  if (!files || !await savePoint(session,{conversation:null,files,read:[],last:false},null,0,d)) return !await d.guard.free(o.s) || !await own(session) ? {ok:false,gone:true} : {ok:false};
  const go=await d.guard.begin(o.s);
  return go==="go" ? {ok:true} : {ok:false,[go]:true};
}

/** read는 도는 중에 건넨 말 가운데 이 기록에 든 것이다. 하네스가 받았어도 기록에 없으면 여기에 없다. */
export interface Point { conversation:string|null; files:string; read:number[]; last:boolean }
/**
 * 지점을 적는다. gz가 없으면 시작 지점이다.
 * 이 작업이 더는 그 실행의 자리가 아니거나 담은 파일이 중앙에 없으면 적지 않는다.
 */
export async function savePoint(session:string,p:Point,gz:Buffer|null,rawBytes:number,d:Pick<SaveDeps,"guard">):Promise<boolean> {
  const o=await own(session);
  if (!o || (gz && !p.conversation)) return false;
  const {s,a}=o, talk=gz ? await putTalk(gz) : NO_TALK;
  const saved=await withTx(async c=>{
    await lockConversation(c,s.conversation);
    const files=await attemptWrites(c,a) ? await one(c,"SELECT id FROM org_execution_files WHERE run_ref=$1 AND attempt=$2 AND digest=$3 ORDER BY id DESC LIMIT 1",[s.run,a.attempt,p.files]) : null;
    if (!files) return false;
    if (gz) await pinTalk(c,Number(files.id),talk);
    // 작업의 기록에는 끝났을 때의 것만 둔다. 도중의 것을 두면, 마지막 지점을 담지 못했을 때 같은 자리의 다음 구간이 옛 대화로 돌아간다.
    if (gz && p.last && !await one(dataStores.agents(c),`UPDATE org_agent_job SET transcript=$2,transcript_conv=$3,transcript_bytes=$4,conversation_id=$3,updated_at=now() WHERE id=$1 AND status='running' RETURNING id`,
      [s.job,gz,p.conversation,rawBytes])) return false;
    await markRead(c,s.id,s.segment,p.read);
    // 하네스가 끝났으면 끝을 적지 않은 바깥 동작도 더는 돌고 있지 않고, 그 결과는 기록에 있다.
    if (p.last) await dataStores.agents(c).query("UPDATE org_execution_effect SET done_at=now() WHERE run_ref=$1 AND attempt=$2 AND call_id IS NOT NULL AND done_at IS NULL",[s.run,a.attempt]);
    const read=gz ? (await q(c,"SELECT id FROM org_agent_run_input WHERE run_id=$1 AND sent_segment=$2 AND read_at IS NOT NULL AND (read_at=sent_at OR id=ANY($3::bigint[])) ORDER BY id",[s.id,s.segment,p.read])).map(r=>Number(r.id)) : [];
    await saveConfirmed(c,a,await pointOf(c,s,p,talk,gz?.length ?? 0,read));
    return true;
  });
  // 큰 폴더라 첫 지점을 제때 담지 못한 실행도 처음 저장한 때부터 이어받을 수 있다.
  if (saved && gz && !p.last && s.node && !await leaseOf(s.run).then(l=>l?.attempt===s.attempt)) await d.guard.adopt(s).catch(e=>logger.warn({run:s.run,err:(e as Error).message},"실행의 임대를 두지 못했다"));
  return saved;
}

/** 이 지점의 대화를 그 작업의 기록으로 둔다. 새 구간은 앞 작업의 기록을 잇는다. 작업이 그 뒤로 더 나아갔더라도 넘기는 파일은 이 지점의 것이다. */
export async function restoreTalk(job:number,p:Checkpoint):Promise<void> {
  if (p.transcript===NO_TALK || !p.seal?.talk) return;
  const gz=await readTalk(p.transcript);
  await dataStores.agents(itemsPool).query("UPDATE org_agent_job SET transcript=$2,transcript_conv=$3,transcript_bytes=$4,conversation_id=$3,updated_at=now() WHERE id=$1",[job,gz,p.seal.talk,gunzipSync(gz).length]);
}

/** 사람이 고른 이동이 기다리고 있나. 판은 도구가 모두 끝난 사이에 하네스를 멈추고 떠난다. 에이전트가 스스로 청한 것은 그 턴이 끝나기를 기다린다. */
export async function leaveNow(session:string):Promise<boolean> {
  const o=await own(session), m=o && await lastTransfer(o.s.run);
  return !!m && m.stage==="reserved" && !m.lost && m.request.chosen===true && m.from.attempt===o!.a.attempt;
}
/**
 * 작업이 끝을 알렸다. 옮기기로 했으면 마지막 지점까지 받아서 떠난다. "save"면 판이 지점을 두고 다시 알려야 한다. "stay"면 옮기지 못했으므로 이 자리에서
 * 이어 간다. null이면 옮기는 일과 상관없는 끝이다. cut은 판이 떠나려고 하네스를 멈췄다는 뜻이다.
 */
export async function leaveAtEnd(session:string,o:{ok:boolean;cut:boolean;tried:boolean;why?:{code:string;path?:string};result:unknown}):Promise<"moved"|"save"|"stay"|null> {
  // 떠나기로 확정한 다음 같은 보고가 다시 왔다(서버가 다시 떴거나 답이 늦었다).
  if (await one(itemsPool,`SELECT 1 FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment JOIN org_execution_transfer t ON t.run_ref='r'||s.run_id
    AND t.from_attempt=COALESCE(to_jsonb(s)->'moved'->>'attempt',j.session_id) WHERE j.session_id=$1 AND t.stage IN ('fenced','stopped','starting','running') LIMIT 1`,[session])) return "moved";
  const mine=await own(session), m=mine && await lastTransfer(mine.s.run);
  if (!mine) return null;
  const {s,a}=mine, ends=()=>restLease(s.run,a.attempt);
  const stay=async()=>{ await withTx(async c=>{ await lockConversation(c,s.conversation); await addInput(c,s.id,"followup",stayedText(o.why)); }); await ends(); return "stay" as const; };
  if (!m || m.stage!=="reserved" || m.lost || m.from.attempt!==a.attempt) { if (o.cut) return stay(); await ends(); return null; }
  // 실패로 끝났거나, 사람이 옮기라고 한 사이 일을 다 마쳤다. 옮겨서 할 일이 없으므로 이동을 접는다.
  if (!o.cut && (!o.ok || m.request.chosen)) { if (o.ok) await withdraw(a,m); await ends(); return null; }
  const last=(await lastConfirmed(a))?.checkpoint.seal;
  if (!last?.last || last.session!==s.session) {
    if (!o.tried) return "save";
    if (await withdraw(a,m)!=="source") return "moved";
    await noteMove(m.id,{failed:o.why ?? {code:"unsaved"}});
    return stay();
  }
  // 떠나는 구간이 남긴 답은 작업의 행에 둔다. 옮기는 도중 서버가 다시 떠도 잃지 않는다.
  await dataStores.agents(itemsPool).query("UPDATE org_agent_job SET result=$2::jsonb,updated_at=now() WHERE id=$1 AND status='running'",[s.job,JSON.stringify(o.result ?? null)]);
  return await transferAtBoundary({job:s.job}) ? "moved" : stay();
}

/** 바깥에 쓰는 동작의 앞뒤. 앞에서 끊긴 자리가 이미 시작한 동작이면 멈춰 세운다. */
export async function runEffect(session:string,b:Record<string,unknown>):Promise<EffectAnswer> {
  const o=await own(session), call=typeof b.call==="string" ? b.call.slice(0,200) : "";
  if (!o) return {go:false,moved:true};
  if (!call) return {go:true};
  if (b.phase==="end") { await endSessionEffect(o.a,call); return {go:true}; }
  if (typeof b.digest!=="string" || !/^[0-9a-f]{64}$/.test(b.digest)) return {go:true};
  const {redactString}=await import("../org/ingest/redact.js");
  return beginSessionEffect(o.a,{call,digest:b.digest,label:redactString(String(b.label??"")).replace(/\s+/g," ").trim().slice(0,160),kinds:effectKinds(b.kinds),checked:b.checked===true});
}
