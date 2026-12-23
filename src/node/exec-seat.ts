// #6704. 노드의 실행 자리. 게이트웨이가 정책을 끝낸 뒤 부르는 기계적 연산만 있다(exec@1의 대화 쪽).
// 시도(attempt)가 열쇠다. 폐기를 먼저 적고 끝내므로, 응답을 잃거나 에이전트가 다시 떠도 끝난 시도가 되살아나지 않는다.
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import type { CreateInput, SessionInfo } from "../terminal/catalog.js";
import { LEASE_MS } from "../agent-runtime/lease-terms.js";
import { measureTransferFile } from "../agent-runtime/file-digest.js";
import { blankRecord, execDir, listRecords, readRecord, withRecord, writeRecord, type ExecRecord } from "./exec-record.js";
import { mutedHere, sideDigest, sideDir, type Placing, type SeatFiles, type TranscriptWhere } from "./seat-files.js";
import { freezeSession, killSessionProcs, procRef, sessionProcs, thawSession, type ProcRef } from "./proc-control.js";

/** 컨테이너로 뜬 판의 실행권을 지키는 브로커(terminal/local-seats.ts). 만료된 임대도 브로커가 스스로 멈춘다. */
export interface Broker {
  hold(q:{session:string;attempt:string;on:boolean}):Promise<{ok:boolean;code?:string}|null>;
  lease(q:{session:string;attempt:string}&({until:number;from:number}|{until:null;from:number})):Promise<{ok:boolean;code?:string}|null>;
  end(q:{session:string;attempt:string}):Promise<{state:"gone"|"still"}|null>;
}
export interface SeatHost {
  now():number;
  /** 이 컴퓨터가 세션을 컨테이너로 띄우면 그 브로커. null이면 판의 프로세스를 여기서 직접 다룬다. */
  broker():Broker|null;
  /** 만료된 임대를 멈출 감시가 돌고 있나. 없으면 임대를 맡지 않는다. 끊긴 뒤에도 하네스가 계속 쓰게 된다. */
  guard():Promise<boolean>;
  /** 멈췄다 이을 수 있게 뜬 판인가. 이 기능 전에 뜬 판은 아니다. */
  holdable(session:string):Promise<boolean>;
  /** 터미널에 치는 글을 막거나 다시 받는다. */
  input(session:string,on:boolean):Promise<void>;
  /** 판의 뿌리 프로세스. null이면 tmux를 보지 못했다(없다는 뜻이 아니다). */
  panes(session:string):Promise<number[]|null>;
  /** 판이 도는 tmux 서버. 같은 번호의 세션이 다른 서버에 있어도 섞지 않는다. */
  mux():Promise<string|undefined>;
  /** 끝났다는 확답만 true. */
  gone(session:string):Promise<boolean>;
  /** 판을 닫는다. 맡겨도 되는지는 게이트웨이가 이미 보았다. */
  close(session:string):Promise<void>;
  create(user:LivelyUser,input:CreateInput,invites:string[]):Promise<SessionInfo>;
  /** 하네스가 따로 돌리는 작업의 이름. null이면 판정하지 못했다. */
  jobs(session:string):Promise<string[]|null>;
  /** 이 컴퓨터에서 그 대화의 원문이 있는 자리. */
  transcript(q:TranscriptWhere):Promise<string|null>;
  /** 새로 둘 자리. 하네스가 이어 열 때 찾는 곳과 같아야 한다. */
  destination(user:LivelyUser,q:Placing):Promise<string|null>;
  /** 그 사람의 대화 파일을 다루는 손. */
  files(owner:string):Promise<SeatFiles>;
  /** 작업 폴더를 담거나 푼다. 세션을 컨테이너로 띄우는 컴퓨터면 그 안에서 한다. */
  work(a:Record<string,unknown>):Promise<Record<string,unknown>>;
}

const CHUNK=512*1024, MUTED_MS=60_000, LOOK_MS=1_500;
/** 옮기려고 멈춘 원본을, 게이트웨이가 «옮기는 중»이라고 하지 않으면 다시 잇는다. 멈추기 직전에 떠난 답이 늦게 올 수 있어 잠깐은 그대로 둔다. */
export const MOVE_FREEZE_MS=30_000;
const str=(v:unknown)=>typeof v==="string"?v:"";
const inside=(root:string,file:string)=>{ const r=path.relative(root,file); return !!r && !r.startsWith("..") && !path.isAbsolute(r); };

// 시작 시각을 읽지 못한 뿌리는 나중에 남의 프로세스와 가릴 수 없다. 그때는 보지 못한 것으로 친다.
async function rootsOf(h:SeatHost,session:string):Promise<ProcRef[]|null> {
  const [pids,mux]=await Promise.all([h.panes(session),h.mux()]);
  // 컨테이너 안의 번호는 이 컴퓨터의 번호가 아니다. 판이 있다는 표시로만 쓴다.
  if (h.broker()) return pids && pids.map(pid=>({pid,born:null}));
  const roots=pids && await Promise.all(pids.map(p=>procRef(p,mux)));
  return roots?.every(r=>r.born) ? roots : null;
}

const held=(r:ExecRecord|null,attempt:string,frozen?:"move")=>!!r && r.attempt===attempt && !r.retired.includes(attempt) && (!frozen || r.frozen===frozen);
const holds=(r:ExecRecord|null,attempt:string)=>r?.attempt===attempt && r.leaseUntil!==null;
type Args=Record<string,unknown>;
type Answer=Record<string,unknown>;

export function execSeat(h:SeatHost,dir=execDir()) {
  const at=()=>({at:h.now()});
  const id=(a:Args)=>str(a.session), attemptOf=(a:Args)=>str(a.attempt);
  // 첫 임대는 게이트웨이가 마지막으로 들은 이 컴퓨터의 시각(from)부터 센다. 잠든 사이 쌓였다가 늦게 닿은 요청은 이미 끝난 임대가 되어 거절된다.
  const firstLease=(a:Args):number|null=>{
    if (a.leased!==true) return null;
    const from=Number(a.from);
    return Number.isSafeInteger(from) && from>0 ? Math.min(from,h.now())+LEASE_MS : 0;
  };
  const late=(until:number|null)=>until!==null && until<=h.now();

  // 세우고 잇는 손. 컨테이너로 뜬 판은 브로커가 통째로 멈추고, 아니면 프로세스를 하나씩 멈춘다.
  async function halt(session:string,attempt:string,roots:readonly ProcRef[]) {
    const b=h.broker();
    if (b) { const r=await b.hold({session,attempt,on:true}); if (!r?.ok) throw Error("hold-"+(r?.code??"lost")); }
    else if (await h.holdable(session)) await freezeSession(session,roots);
    else await h.input(session,false); // 멈출 수 없는 옛 판은 사람이 치는 글만 막는다. 턴이 끝난 하네스는 그것만으로 새 일을 시작하지 않는다.
  }
  // 무엇으로 세웠든 다시 잇는다. 여러 번 불러도 같다.
  async function release(session:string,attempt:string,roots:readonly ProcRef[]) {
    const b=h.broker();
    if (b) { const r=await b.hold({session,attempt,on:false}); if (!r?.ok && r?.code!=="gone") throw Error("hold-"+(r?.code??"lost")); return; }
    await thawSession(session,roots);
    await h.input(session,true).catch(()=>undefined);
  }
  // 브로커에 임대를 적는다. 브로커가 없으면 기록이 곧 임대이고 감시(lease-guard)가 본다.
  const lend=async(session:string,attempt:string,until:number|null,from:number)=>{ const b=h.broker(); return !b || (await b.lease({session,attempt,until,from}))?.ok===true; };

  const whereOf=(a:Args):TranscriptWhere=>({harness:str(a.harness),conversation:str(a.conversation),dir:str(a.dir),owner:str(a.owner),
    reported:str(a.reported)||null,hostProfile:typeof a.hostProfile==="boolean"?a.hostProfile:undefined});
  type Talk=NonNullable<ExecRecord["talk"]>;
  const looked=new Map<string,{at:number;off:boolean}>(), looking=new Map<string,Promise<unknown>>(), talkKey=(t:Talk)=>t.file+"\0"+t.conversation;
  /** 지금 표식을 본다. 보지 못하면 던진다. */
  async function mutedTalk(t:Talk):Promise<boolean> {
    const off=await mutedHere(await h.files(t.owner),t.file,t.conversation);
    if (looked.size>500) looked.clear();
    looked.set(talkKey(t),{at:h.now(),off});
    return off;
  }
  /**
   * 갱신을 청할 때 보는 값. 컨테이너 안의 파일은 한 번 보는 데도 프로그램을 띄우고, 멈춘 컨테이너는 답하지 않는다. 기다리다 갱신이 늦으면 하네스가
   * 멈추므로 잠깐만 기다리고, 늦으면 앞서 본 값을 쓴다. 보지 못한 것은 끈 것으로 치지 않는다. 중앙에 두기 전에 다시 보고, 그때는 보지 못하면 두지 않는다.
   */
  async function mutedNow(t:Talk):Promise<boolean> {
    const key=talkKey(t), known=looked.get(key);
    if (known && h.broker() && h.now()-known.at<MUTED_MS) return known.off;
    if (!looking.has(key)) looking.set(key,mutedTalk(t).catch(()=>undefined).finally(()=>looking.delete(key)));
    await Promise.race([looking.get(key),new Promise(f=>{ setTimeout(f,LOOK_MS).unref(); })]);
    return looked.get(key)?.off ?? false;
  }
  // 이미 돌고 있는 세션을 이 시도로 맡는다. 임대를 처음 붙일 때 부른다.
  async function adopt(a:Args) {
    const session=id(a), attempt=attemptOf(a);
    const roots=await rootsOf(h,session);
    if (!attempt || !roots?.length) return {ok:false,code:roots?"gone":"unknown",...at()};
    if (a.leased===true && !h.broker() && !await h.holdable(session)) return {ok:false,code:"old-launch",...at()};
    if (a.leased===true && !await h.guard()) return {ok:false,code:"no-guard",...at()};
    const q=whereOf(a), told=a.leased===true && !!q.conversation, file=told ? await h.transcript(q) : null, talk=file ? {owner:q.owner,file,conversation:q.conversation} : undefined;
    if (told && !talk) return {ok:false,code:"no-transcript",...at()};
    const off=talk ? await mutedTalk(talk).catch(()=>null) : false;
    if (off!==false) return {ok:false,code:off ? "not-kept" : "marks",...at()};
    return withRecord<Answer>(session,async r=>{
      const base={...(r??blankRecord(session,str(a.run)||session)),...(talk?{talk}:{})};
      if (base.retired.includes(attempt) || (base.attempt && base.attempt!==attempt)) return {value:{ok:false,code:"expired",...at()}};
      const lease=firstLease(a);
      if (late(lease)) return {value:{ok:false,code:"late",...at()}};
      if (lease!==null && !await lend(session,attempt,lease,Number(a.from))) return {value:{ok:false,code:"expired",...at()}};
      return {next:{...base,attempt,procs:roots,ended:base.ended?.filter(x=>x!==attempt),leaseUntil:lease===null?null:Math.max(base.leaseUntil??0,lease)},value:{ok:true,...(talk?{marked:false}:{}),...at()}};
    },dir);
  }

  // 멈춘 다음에 잰다. 멈추기 전에 재면 그 사이 한 줄이 더 붙을 수 있다.
  async function prepareTransfer(a:Args) {
    const session=id(a), attempt=attemptOf(a);
    const roots=await rootsOf(h,session);
    // 하네스를 꺼 둔 세션이다. 도는 것이 없으니 멈출 것도 없고, 원문과 파일은 이 컴퓨터에 있다.
    const rest=!roots?.length && await h.gone(session);
    if (!roots?.length && !rest) return {ok:false,code:"unmeasurable",reason:"no-tmux",...at()};
    // 확정만 하는 것이면 도는 작업을 묻지 않는다. 옮기는 것이 아니라 그 작업은 여기서 계속 돌고, 대화는 턴이 끝난 자리라 온전하다.
    // 옮기려고 이미 멈춘 컨테이너 안에는 물을 수 없다. 멈추기 전에 보았고, 멈춘 동안에는 새로 도는 것이 없다.
    const jobs=rest || a.peek===true ? [] : await h.jobs(session) ?? (h.broker() && held(await readRecord(session,dir),attempt,"move") ? [] : null);
    if (!jobs) return {ok:false,code:"unmeasurable",reason:"no-process-table",...at()};
    if (jobs.length) return {ok:false,code:"busy",reason:"jobs",jobs:jobs.slice(0,5),...at()};
    const where=whereOf(a);
    const [file,hand]=await Promise.all([h.transcript(where),h.files(where.owner)]);
    if (!file) {
      // 대화를 막 새로 시작해 원문이 아직 없다. 표식은 대화 번호로 찾으므로, 홈은 앞 대화의 것을 그대로 쓰고 번호만 바꿔 적는다.
      if (a.peek===true && where.conversation) await withRecord<void>(session,async r=>({next:holds(r,attempt) && r!.talk ? {...r!,talk:{...r!.talk,conversation:where.conversation}} : undefined,value:undefined}),dir);
      return {ok:false,code:"unmeasurable",reason:"no-transcript",...at()};
    }
    const talk={owner:where.owner,file,conversation:where.conversation}, off=await mutedTalk(talk).catch(()=>null);
    if (off!==false) return {ok:false,code:"unmeasurable",reason:off ? "not-kept" : "marks",...at()};
    const measured=async():Promise<Answer>=>{
      const transcript=await hand.measure(file);
      if (!transcript) throw Error("no-transcript");
      const side=await hand.side(file);
      return {ok:true,checkpointId:attempt+"."+transcript.sha256.slice(0,16),conversation:where.conversation,
        transcript:{bytes:transcript.bytes,sha256:transcript.sha256},name:path.basename(file),
        side:{digest:sideDigest(side),files:side},runningJobs:0,unknownWrites:0,conflicted:false,marked:false,...at(),...(rest?{rest:true}:{})};
    };
    const failed=(e:unknown):Answer=>({ok:false,code:"unmeasurable",reason:(e as Error).message.slice(0,80),...at()});
    return withRecord<Answer>(session,async r=>{
      const base={...(r??blankRecord(session,str(a.run)||session)),talk};
      if (base.retired.includes(attempt)) return {value:{ok:false,code:"gone",...at()}};
      if (base.attempt && base.attempt!==attempt) return {value:{ok:false,code:"expired",...at()}};
      if (rest) return {value:await measured().catch(failed)};
      if (base.frozen==="lease") return {value:{ok:false,code:"expired",...at()}};
      // 확정만 하려고 재는 것이면 사람이 쓰는 세션을 세우지 않는다. 재는 사이 바뀌었는지는 부르는 쪽이 한 번 더 재서 안다.
      // 대화를 새로 시작했거나(/clear) 옮겨 와서 연 세션이면 볼 표식이 달라졌다. 임대를 맡고 있을 때만 적는다.
      if (a.peek===true) return {next:holds(r,attempt) && r!.talk?.conversation!==talk.conversation ? {...r!,talk} : undefined,value:await measured().catch(failed)};
      // 멈추기 전에 적는다. 멈춘 다음에 적으면 그 사이 에이전트가 죽었을 때 멈춘 줄 아무도 모른다.
      const sealed:ExecRecord={...base,attempt,procs:roots!,frozen:"move",frozenAt:h.now()};
      await writeRecord(sealed,dir);
      try {
        await halt(session,attempt,roots!);
        return {value:await measured()};
      } catch (e) {
        await release(session,attempt,roots!); // 잇지 못하면 여기서 던져진다. 기록이 멈춤으로 남아 다음 갱신이 다시 잇는다.
        return {next:{...sealed,frozen:null,frozenAt:null},value:failed(e)};
      }
    },dir);
  }
  async function resume(a:Args) {
    return withRecord<Answer>(id(a),async r=>{
      if (!held(r,attemptOf(a))) return {value:{ok:false}};
      if (r!.frozen!=="move") return {value:{ok:r!.frozen===null}};
      await release(r!.session,r!.attempt!,r!.procs);
      return {next:{...r!,frozen:null,frozenAt:null},value:{ok:true}};
    },dir);
  }

  // 멈춰 둔 원문만 읽는다. 곁 파일은 대화의 곁 폴더 안으로 가둔다.
  async function read(a:Args) {
    const part=str(a.part), offset=Number(a.offset), len=Math.min(CHUNK,Number(a.len)||0);
    if (!Number.isSafeInteger(offset) || offset<0) throw Error("위치가 잘못되었습니다");
    const file=await h.transcript({harness:str(a.harness),conversation:str(a.conversation),dir:str(a.dir),owner:str(a.owner),
      reported:str(a.reported)||null,hostProfile:typeof a.hostProfile==="boolean"?a.hostProfile:undefined});
    if (!file) throw Error("대화 원문을 찾지 못했습니다");
    const side=sideDir(file);
    const target=part==="transcript" ? file : part.startsWith("side/") ? path.join(side,part.slice(5)) : "";
    if (!target || (target!==file && !inside(side,target))) throw Error("읽을 수 없는 자리입니다");
    const got=await (await h.files(str(a.owner))).read(target,offset,len);
    return {size:got.size,data:got.data.toString("base64")};
  }

  // 작업 폴더를 담고 푼다. 옮기려고 멈춘 컨테이너 안에서는 아무것도 돌지 않으므로 담는 동안만 잇고 다시 멈춘다. 그 사이 원문이 바뀌었는지는
  // 부르는 쪽이 다시 잰다(woke). 잇고 멈추는 것은 기록의 잠금 안에서 한다. 임대 갱신이 그 사이 다시 멈추면 담는 일이 선다.
  const awake=new Set<string>();
  async function files(a:Args):Promise<Answer> {
    const session=id(a), attempt=attemptOf(a), b=h.broker();
    const hold=(on:boolean)=>withRecord<boolean>(session,async r=>{
      if (!b || a.action!=="push" || r?.attempt!==attempt || r.frozen!=="move") return {value:false};
      const said=await b.hold({session,attempt,on});
      if (!said?.ok) throw Error("hold-"+(said?.code??"lost"));
      if (on) awake.delete(session); else awake.add(session);
      return {value:true};
    },dir);
    if (!b || !await hold(false)) return h.work(a);
    try { return {...await h.work(a),woke:true}; } finally { awake.delete(session); await hold(true); }
  }

  // 폐기 → 종료 → 판 닫기. 기록이 없는 세션(이 기능 전에 뜬 것)도 지금 떠 있는 판을 뿌리로 삼아 끝낸다.
  async function stop(a:Args):Promise<Answer> {
    const session=id(a), attempt=attemptOf(a);
    const [roots,mux]=await Promise.all([rootsOf(h,session),h.mux()]);
    return withRecord<{state:"gone"}|{state:"ending";procs:ProcRef[]}>(session,async r=>{
      const base=r??blankRecord(session,str(a.run)||session);
      // 다른 시도가 이미 이 자리를 쓰고 있으면 그것은 건드리지 않고, 묻는 시도만 폐기로 적는다.
      const other=!!base.attempt && base.attempt!==attempt;
      const next:ExecRecord={...base,retired:[...base.retired.filter(x=>x!==attempt),attempt],
        ...(other?{}:{attempt:null,leaseUntil:null,frozen:null,frozenAt:null,parked:undefined})};
      if (other) return {next,value:{state:"gone" as const}};
      next.procs=[...base.procs,...(roots??[]).filter(x=>!base.procs.some(p=>p.pid===x.pid))];
      return {next,value:{state:"ending" as const,procs:next.procs}};
    },dir).then(async (v):Promise<Answer>=>{
      if (v.state==="gone") return {state:"gone"};
      // 보지 못하면 던져져 «모른다»가 된다. 끝내다 만 판은 기록에 남아 다음 갱신 때 마저 끝낸다.
      const b=h.broker(), dead=await (b ? b.end({session,attempt}).then(r=>r?.state==="gone") : killSessionProcs(session,v.procs,mux)).catch(()=>null);
      if (dead===null) return {state:"unknown"};
      if (!b && (roots===null || roots.length)) await h.close(session).catch(()=>undefined);
      if (!dead) return {state:"still"};
      if (!b && !await h.gone(session)) return {state:roots===null?"unknown":"still"};
      await withRecord(session,async r=>({next:r?{...r,procs:[]}:undefined,value:0}),dir);
      return {state:"gone"};
    });
  }

  const stageOf=(a:Args)=>{
    const name=createHash("sha256").update(id(a)+"\0"+attemptOf(a)+"\0"+str(a.part)).digest("hex");
    return path.join(dir,"stage",name);
  };
  async function put(a:Args) {
    const file=stageOf(a), offset=Number(a.offset), data=Buffer.from(str(a.data),"base64");
    if (!Number.isSafeInteger(offset) || offset<0) throw Error("위치가 잘못되었습니다");
    await fsp.mkdir(path.dirname(file),{recursive:true,mode:0o700});
    const fh=await fsp.open(file,offset===0?"w":"r+",0o600);
    try {
      if ((await fh.stat()).size!==offset) throw Error("조각의 순서가 어긋났습니다");
      await fh.write(data,0,data.length,offset);
    } finally { await fh.close(); }
    return {size:offset+data.length};
  }
  // 받은 조각을 확인한 다음 하네스가 찾는 자리에 둔다.
  async function commit(a:Args,user:LivelyUser) {
    const part=str(a.part), file=stageOf(a);
    const got=await measureTransferFile(file).catch(()=>null);
    if (!got || got.bytes!==Number(a.bytes) || got.sha256!==a.sha256) return {ok:false,code:"corrupt"};
    const main=await h.destination(user,a as unknown as Placing);
    if (!main) return {ok:false,code:"no-place"};
    const side=sideDir(main);
    const target=part==="transcript" ? main : path.join(side,part.slice(5));
    if (part!=="transcript" && (!part.startsWith("side/") || !inside(side,target))) return {ok:false,code:"no-place"};
    if (await h.gone(id(a))!==true) return {ok:false,code:"conflict"}; // 같은 번호의 세션이 이 파일을 쓰고 있다.
    const hand=await h.files(str(a.owner));
    if ((await hand.measure(target).catch(()=>null))?.sha256!==got.sha256) {
      const fh=await fsp.open(file,"r");
      try { await hand.place(target,{size:got.bytes,read:async (from,to)=>{ const b=Buffer.alloc(to-from); return b.subarray(0,(await fh.read(b,0,b.length,from)).bytesRead); }},part==="transcript"); }
      finally { await fh.close(); }
    }
    await fsp.rm(file,{force:true});
    return {ok:true,file:target};
  }

  // 같은 시도로 여러 번 불러도 한 번만 띄운다. 띄우다 끊겨 결과를 모르면 unknown이고, 부르는 쪽은 observe로 확인한다.
  async function start(a:Args,user:LivelyUser) {
    const session=id(a), attempt=attemptOf(a), input=a.input as CreateInput;
    const main=await h.destination(user,a as unknown as Placing);
    const have=main?await (await h.files(str(a.owner))).measure(main).catch(()=>null):null;
    const want=a.transcript as {bytes:number;sha256:string}|undefined;
    if (!attempt || input?.preissued?.id!==session) return {state:"refused",code:"invalid"};
    if (a.leased===true && !await h.guard()) return {state:"refused",code:"no-guard"};
    return withRecord<Answer>(session,async r=>{
      const base=r??blankRecord(session,str(a.run)||session);
      if (base.retired.includes(attempt)) return {value:{state:"refused",code:"retired"}};
      if (base.ended?.includes(attempt)) return {value:{state:"refused",code:"ended"}};
      const up=await h.panes(session), lease=firstLease(a);
      if (up===null) return {value:{state:"unknown",code:"no-tmux"}};
      if (up.length) {
        if (base.attempt!==attempt) return {value:{state:"refused",code:"conflict"}};
        // 띄운 뒤 기록을 마치지 못하고 에이전트가 끊겼을 수 있다. 지금 떠 있는 판을 뿌리로 다시 적는다.
        return {next:base.procs.length ? undefined : {...base,procs:await rootsOf(h,session)??[]},value:{state:"running"}};
      }
      if (!await h.gone(session)) return {value:{state:"unknown",code:"tmux"}};
      // 판까지 뜬 적이 있는 시도는 다시 띄우지 않는다. 그 사이 한 일을 모른 채 같은 시도로 되풀이하게 된다.
      if (base.attempt===attempt && base.procs.length) return {value:{state:"refused",code:"ended"}};
      if (!want || have?.sha256!==want.sha256 || have.bytes!==want.bytes) return {value:{state:"refused",code:"transcript"}};
      if (late(lease)) return {value:{state:"refused",code:"late"}};
      if (lease!==null && !await lend(session,attempt,lease,Number(a.from))) return {value:{state:"refused",code:"retired"}};
      // 임대는 띄우기 전에 적는다. 띄우는 도중 에이전트가 죽어도 감시가 이 시도를 멈출 수 있어야 한다.
      const claimed:ExecRecord={...base,attempt,procs:[],leaseUntil:lease,frozen:null,frozenAt:null,...(main && str(a.conversation) ? {talk:{owner:str(a.owner),file:main,conversation:str(a.conversation)}} : {})};
      await writeRecord(claimed,dir);
      try {
        const made=await h.create(user,input,Array.isArray(a.invites)?a.invites as string[]:[]);
        if (made.id!==session) { await h.close(made.id).catch(()=>undefined); return {value:{state:"refused",code:"other-id"}}; }
        // 띄우는 데 임대보다 오래 걸렸다. 중앙은 이미 다른 자리로 갔을 수 있다.
        if (late(lease)) { await h.close(session).catch(()=>undefined); return {value:{state:"refused",code:"late"}}; }
      } catch (e) {
        if (await h.gone(session).catch(()=>false)) return {value:{state:"refused",code:"create",reason:(e as Error).message.slice(0,200)}};
        return {value:{state:"unknown",code:"create"}};
      }
      return {next:{...claimed,procs:await rootsOf(h,session)??[]},value:{state:"running"}};
    },dir);
  }

  async function observe(a:Args) {
    const session=id(a), attempt=attemptOf(a);
    const r=(await listRecords(dir)).find(x=>x.session===session)??null;
    const up=await h.panes(session);
    const own=!r?.attempt || r.attempt===attempt;
    if (r?.retired.includes(attempt)) return {state:up?.length && own?"unknown":"gone",...at()};
    if (!own) return {state:"gone",...at()};
    if (up===null) return {state:"unknown",...at()};
    if (!up.length) return {state:await h.gone(session)?"gone":"unknown",...at()};
    // 하네스가 끝나고 런처 셸만 남은 판도 떠 있는 것으로 보인다. 자손 수로 가른다. 컨테이너 안은 보이지 않아 말하지 않는다.
    const harness=h.broker() ? undefined : (await sessionProcs(session,await rootsOf(h,session)??[])).length>up.length;
    return {state:"running",harness,sealed:r?.frozen==="move",frozen:r?.frozen??null,leaseUntil:r?.leaseUntil??null,...at()};
  }

  // ── 임대 ──
  /**
   * 갱신을 청할 시도들. 청한 시각(from)을 함께 보내고, 답이 오면 그 시각부터 센다. 옮기려고 멈춘 시도는 임대가 없어도 묻는다.
   * off는 사람이 도중에 이 대화의 기록을 끈 것이다. 기록을 끄면 훅이 아무것도 알리지 않아 중앙은 계속 일하는 중으로 안다.
   * blind는 대화의 자리를 몰라 볼 수 없는 것이다. 옛 판이 맡은 임대가 그렇다. 중앙이 지금 대화를 알려 준다. 등록 에이전트의 실행은 대상이 아니다.
   */
  async function leaseAsk():Promise<{run:string;attempt:string;off?:true;blind?:true}[]> {
    const mine=await Promise.all((await listRecords(dir)).map(async r=>{
      if (!r.attempt && r.procs.length) await finishStop(r).catch(()=>undefined);
      if (!r.attempt || (r.leaseUntil===null && r.frozen!=="move" && !r.parked)) return [];
      // 스스로 끝난 세션(쉬느라 끔, 사람이 닫음, 재부팅)의 임대는 더 청하지 않는다. 하던 일이 있었으면 중앙이 이어받는다.
      // 폐기한 것은 아니다. 원문과 파일이 여기 있으므로 다른 컴퓨터로 옮길 때 그대로 잰다.
      if (r.procs.length && await h.gone(r.session).catch(()=>false)) { await lapse(r.session,r.attempt).catch(()=>undefined); return []; }
      const off=r.leaseUntil!==null && !!r.talk && await mutedNow(r.talk), blind=r.leaseUntil!==null && !r.talk && r.run.startsWith("box-");
      return [{run:r.run,attempt:r.attempt,...(off?{off:true as const}:{}),...(blind?{blind:true as const}:{})}];
    }));
    return mine.flat();
  }
  // 폐기했지만 끝내지 못한 판을 마저 끝낸다. 그 사이 같은 번호로 새로 뜬 판이 있으면 그것은 다른 세션이다. 기록만 지운다.
  async function finishStop(r:ExecRecord) {
    const up=await h.panes(r.session), b=h.broker();
    if (up===null) return;
    if (b) { if ((await b.end({session:r.session,attempt:r.retired.at(-1)!}))?.state==="gone") await cleared(r.session); return; }
    const other=up.some(pid=>!r.procs.some(p=>p.pid===pid));
    if (other || await killSessionProcs(r.session,r.procs,await h.mux())) await cleared(r.session);
  }
  const cleared=(session:string)=>withRecord(session,async now=>({value:0,next:now && !now.attempt ? {...now,procs:[]} : undefined}),dir);
  const lapse=(session:string,attempt:string)=>withRecord(session,async r=>({value:0,
    next:r?.attempt===attempt ? {...r,attempt:null,procs:[],leaseUntil:null,frozen:null,frozenAt:null,parked:undefined,ended:[...(r.ended??[]).filter(x=>x!==attempt),attempt]} : undefined}),dir);
  /**
   * 게이트웨이의 답. ok는 아직 이 컴퓨터의 시도다: 임대를 늘리고 멈춘 것을 잇는다. gone은 다른 자리가 맡았다: 폐기하고 끝낸다.
   * free는 더는 중앙이 이어받을 세션이 아니다: 임대를 풀고 그대로 둔다. hold는 옮기는 중이다: 재려고 멈춘 것을 풀지 않는다.
   * 어디에도 없으면 판정하지 못한 것이라 건드리지 않는다.
   */
  async function leaseAnswer(from:number,v:{ok:readonly string[];gone:readonly string[];free?:readonly string[];hold?:readonly string[]}):Promise<string[]> {
    // 세션마다 따로 한다. 하나가 늦거나 실패해도 나머지는 제때 잇고 끝낸다. 실패한 것은 기록이 그대로라 다음 답에 다시 한다.
    const ended=await Promise.all((await listRecords(dir)).map(async seen=>{
      if (!seen.attempt) return "";
      if (v.gone.includes(seen.attempt)) return (await stop({session:seen.session,attempt:seen.attempt,run:seen.run}).catch(()=>null))?.state==="gone" ? seen.session : "";
      const free=!!v.free?.includes(seen.attempt), hold=!!v.hold?.includes(seen.attempt);
      if (free || v.ok.includes(seen.attempt)) await withRecord(seen.session,async r=>{
        if (!r || r.attempt!==seen.attempt) return {value:0};
        const leaseUntil=free || (r.leaseUntil===null && !r.parked) ? null : Math.max(r.leaseUntil??0,from+LEASE_MS);
        // 오래 걸린 답이 이미 지난 임대를 주기도 한다. 그때는 멈춘 채로 두고 다음 답을 기다린다.
        const thaw=(leaseUntil===null || leaseUntil>h.now()) && (r.frozen==="lease" || (r.frozen==="move" && !hold && h.now()-(r.frozenAt??0)>MOVE_FREEZE_MS));
        if ((r.leaseUntil!==null || r.parked) && !await lend(r.session,seen.attempt!,leaseUntil,from)) return {value:0}; // 늦게 온 답이거나 브로커가 이미 폐기했다.
        if (thaw) await release(r.session,seen.attempt!,r.procs);
        else if (r.frozen==="move" && !awake.has(r.session)) await h.broker()?.hold({session:r.session,attempt:seen.attempt!,on:true}); // 브로커는 다음 말이 없으면 3분 뒤 스스로 잇는다.
        return {next:{...r,leaseUntil,parked:undefined,...(thaw?{frozen:null,frozenAt:null}:{})},value:0};
      },dir).catch(()=>undefined);
      return "";
    }));
    return ended.filter(Boolean);
  }
  /** 임대를 모르는 서버에 붙었다. 갱신해 줄 쪽도 이어받을 쪽도 없으므로 임대를 내려놓고 잇는다. */
  async function park() {
    await Promise.all((await listRecords(dir)).filter(r=>r.attempt && r.leaseUntil!==null).map(seen=>withRecord(seen.session,async r=>{
      if (!r?.attempt || r.leaseUntil===null) return {value:0};
      if (!await lend(r.session,r.attempt,null,h.now())) return {value:0};
      if (r.frozen) await release(r.session,r.attempt,r.procs);
      return {next:{...r,leaseUntil:null,frozen:null,frozenAt:null,parked:true as const},value:0};
    },dir).catch(()=>undefined)));
  }
  return {adopt,prepareTransfer,resume,read,files,stop,put,commit,start,observe,leaseAsk,leaseAnswer,park};
}
