// #6704. 중앙 컴퓨터의 실행 자리. 노드의 exec-seat와 같은 연산에 답한다.
// 여기서는 임대를 쓰지 않는다. 중앙이 곧 실행권을 정하는 쪽이라 스스로를 끊긴 것으로 볼 일이 없다.
import path from "node:path";
import fsp from "node:fs/promises";
import type { LivelyUser } from "../context.js";
import type { CreateInput } from "../terminal/catalog.js";
import { harnessIo } from "../terminal/harness-io/adapter.js";
import { locateTranscript } from "../terminal/harness-io/locate.js";
import { transcriptFsFor } from "../terminal/harness-io/transcript-fs.js";
import { createSession, killSession } from "../terminal/terminal-sessions.js";
import { ensureMemberOsUser, resolveRootPath } from "../terminal/profiles.js";
import { findCodexRolloutAt, forkHomes, writeForkCopy } from "../terminal/session-fork-copy.js";
import { forkCopyDest } from "../terminal/session-fork.js";
import { memberNodeJson } from "../terminal/terminal-member-fs.js";
import { listSessionPanePids, muxServer, sessionDir, sessionGoneVerdict, tmux, tmuxQuiet } from "../terminal/tmux-exec.js";
import { endSeat, holdSeat, seatOp } from "../terminal/local-seats.js";
import { centralLimits } from "../capabilities/session-resources.js";
import { getRuntimeConfig } from "../org/store/runtime-config.js";
import { effectiveSessionMemoryPolicy } from "../sessions/session-memory-policy.js";
import { liveJobVerdicts } from "../sessions/session-reaper.js";
import { killSessionProcs, procRef, sessionProcs } from "../node/proc-control.js";
import { sideDigest, sideFiles, type SideFile } from "../node/exec-seat.js";
import { ownFiles, runPack } from "../node/workspace-jobs.js";
import { contained, memberFiles } from "./central-files.js";
import { sha256 } from "./transfer-artifacts.js";
import { seatCall, type SeatCall } from "./execution-target.js";

const str=(v:unknown)=>typeof v==="string"?v:"";
const CHUNK=512*1024, STAGE_TTL_MS=30*60_000, HOLD_BEAT_MS=60_000;
type Args=Record<string,any>;
const sessionMemory=()=>effectiveSessionMemoryPolicy(()=>getRuntimeConfig().then(c=>c.session_memory_policy));

// 멤버 홈은 게이트웨이가 직접 읽지 못한다. 그 사람 권한으로 곁 폴더의 이름·크기·지문을 센다. 링크와 특수 파일은 세지 않는다.
const SIDE_JS=String.raw`let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const fs=require("fs"),p=require("path"),h=require("crypto");const {dir}=JSON.parse(d),out=[];let total=0;const walk=(a,r,n)=>{let l=[];try{l=fs.readdirSync(a,{withFileTypes:true})}catch{return}for(const e of l.sort((x,y)=>x.name<y.name?-1:1)){const name=r?r+"/"+e.name:e.name,f=p.join(a,e.name);if(e.isDirectory()&&n<4)walk(f,name,n+1);else if(e.isFile()){const b=fs.readFileSync(f);total+=b.length;if(out.length>=5000||total>536870912)throw Error("side-files-too-large");out.push({name,size:b.length,sha256:h.createHash("sha256").update(b).digest("hex")})}}};walk(dir,"",0);process.stdout.write(JSON.stringify(out))})`;

export function centralSeat():SeatCall {
  const stages=new Map<string,{parts:Buffer[];size:number;at:number}>();
  const osUserOf=(owner:string)=>ensureMemberOsUser({userId:owner} as LivelyUser);

  async function find(a:Args):Promise<{file:string;osUser:string|null}|null> {
    const osUser=await osUserOf(str(a.owner));
    if (a.harness==="codex") {
      const {codexHome}=forkHomes({userId:str(a.owner)} as LivelyUser,osUser);
      const file=await findCodexRolloutAt({osUser,codexHome},str(a.conversation));
      return file ? {file,osUser} : null;
    }
    const io=harnessIo(str(a.harness));
    const hit=io ? await locateTranscript(io,{cwd:str(a.dir),convId:str(a.conversation),owner:str(a.owner),reportedPath:str(a.reported)||null},transcriptFsFor(osUser).stat) : null;
    return hit ? {file:hit.file,osUser} : null;
  }
  async function bytes(file:string,osUser:string|null):Promise<Buffer> {
    const tfs=transcriptFsFor(osUser), size=await tfs.stat(file);
    if (size===null) throw Error("no-transcript");
    return tfs.read(file,size,r=>r.read(0,size));
  }
  const rootsOf=async(session:string)=>{ const [{panes},mux]=await Promise.all([listSessionPanePids(),muxServer()]); return Promise.all((panes.get(session)??[]).map(p=>procRef(p,mux))); };
  const input=(session:string,on:boolean)=>tmuxQuiet(["select-pane",on?"-e":"-d","-t",session]);
  // 컨테이너로 뜬 판은 브로커가 통째로 멈춘다. 다음 말이 없으면 3분 뒤 스스로 이으므로, 파일을 옮기는 동안 계속 알린다.
  const holds=new Map<string,NodeJS.Timeout>();
  // 중앙에는 임대가 없다. 쉬던 세션을 담느라 잠깐 연 컨테이너 때문에 브로커가 이 시도를 지난 것으로 적어 두었으면, 지금 떠 있는 것을 그대로 다룬다.
  const hold=async(session:string,attempt:string,on:boolean)=>{ const r=await holdSeat({session,attempt,on}); return r?.code==="expired" ? holdSeat({session,on}) : r; };
  async function halt(session:string,attempt:string) {
    await input(session,false);
    const r=await hold(session,attempt,true);
    if (r && !r.ok) throw Error("hold-"+(r.code??"lost"));
    clearInterval(holds.get(session));
    if (r) holds.set(session,setInterval(()=>void hold(session,attempt,true).catch(()=>undefined),HOLD_BEAT_MS).unref());
  }
  const unhold=(session:string)=>{ clearInterval(holds.get(session)); holds.delete(session); };
  // 작업 폴더를 담고 푼다. 계정이 나뉘지 않은 중앙이면 이 프로세스가, 아니면 그 사람의 계정이 한다(central-files).
  async function files(a:Args):Promise<Args> {
    const osUser=await ensureMemberOsUser((a.user ?? {userId:str(a.owner)}) as LivelyUser);
    if (!osUser) return ownFiles(a);
    const p=await sessionMemory(), session=str(a.session), attempt=str(a.attempt);
    const go=()=>memberFiles(a,osUser,{limits:centralLimits(p),memMb:p.per_session_max_mb>0 ? p.per_session_max_mb : p.per_session_high_mb,memRequestMb:p.per_session_request_mb});
    if (a.action!=="push" || !holds.has(session)) return go();
    // 멈춘 컨테이너 안에서는 아무것도 돌지 않는다. 담는 동안만 잇고 다시 멈춘다. 그 사이 원문이 바뀌었는지는 부르는 쪽이 다시 잰다.
    unhold(session);
    await hold(session,attempt,false);
    try { return {...await go(),woke:true}; } finally { await halt(session,attempt); }
  }
  async function release(session:string,attempt:string) {
    unhold(session);
    const r=await hold(session,attempt,false).catch(()=>null);
    await input(session,true);
    return {ok:!r || r.ok || r.code==="gone"};
  }

  async function prepareTransfer(a:Args) {
    // 쉬는 세션은 하네스를 꺼 둔다(session-stop-rule). 도는 것이 없으니 멈출 것도 없고, 원문과 파일은 그 자리에 있다.
    const at=Date.now(), session=str(a.session), rest=await absent(session);
    if (rest===null) return {ok:false,code:"unmeasurable",reason:"no-tmux",at};
    if (!rest && (await liveJobVerdicts(new Set([session]))).jobs.has(session)) return {ok:false,code:"busy",reason:"jobs",jobs:[],at};
    const hit=await find(a);
    if (!hit) return {ok:false,code:"unmeasurable",reason:"no-transcript",at};
    // 사람이 터미널에 치는 글이 재는 사이 새 턴을 열지 못하게 입력을 막는다.
    // 컨테이너로 떴으면 돌던 것까지 통째로 멈춘다.
    const attempt=str(a.attempt), seal=!rest && a.peek!==true;
    try {
      if (seal) await halt(session,attempt);
      const data=await bytes(hit.file,hit.osUser);
      const dir=hit.file.replace(/\.jsonl$/,"");
      const files:SideFile[]=dir===hit.file ? [] : hit.osUser ? await memberNodeJson<SideFile[]>(hit.osUser,SIDE_JS,{dir},{timeoutMs:60_000}) : (await sideFiles(hit.file)).files;
      const sha=sha256(data);
      return {ok:true,checkpointId:str(a.attempt)+"."+sha.slice(0,16),conversation:a.conversation,transcript:{bytes:data.length,sha256:sha},
        name:path.basename(hit.file),side:{digest:sideDigest(files),files},runningJobs:0,unknownWrites:0,conflicted:false,at,...(rest?{rest:true}:{})};
    } catch (e) {
      if (seal) await release(session,attempt);
      return {ok:false,code:"unmeasurable",reason:(e as Error).message.slice(0,80),at};
    }
  }
  async function read(a:Args) {
    const hit=await find(a);
    if (!hit) throw Error("대화 원문을 찾지 못했습니다");
    const side=hit.file.replace(/\.jsonl$/,""), part=str(a.part);
    const file=part==="transcript" ? hit.file : part.startsWith("side/") ? path.join(side,part.slice(5)) : "";
    if (!file || (file!==hit.file && !file.startsWith(side+path.sep))) throw Error("읽을 수 없는 자리입니다");
    const tfs=transcriptFsFor(hit.osUser), size=await tfs.stat(file), from=Number(a.offset);
    if (size===null) throw Error("파일이 없습니다");
    const data=await tfs.read(file,size,r=>r.read(from,Math.min(size,from+Math.min(CHUNK,Number(a.len)||0))));
    return {size,data:data.toString("base64")};
  }
  // 하네스를 먼저 끝내 종료 훅이 기록을 더 쓰지 못하게 한다. 다른 계정으로 도는 판은 신호를 보낼 수 없어 판을 닫는 것으로 끝낸다.
  // 컨테이너로 뜬 판은 브로커가 시도를 폐기하고 끝낸다. 이미 없어 보여도 묻는다. 폐기해야 늦은 기동이 되살아나지 않는다.
  async function stop(a:Args) {
    const session=str(a.session), user={userId:str(a.owner)} as LivelyUser;
    unhold(session);
    const ended=await endSeat({session,attempt:str(a.attempt)});
    if (ended) return ended;
    if (await sessionGoneVerdict(session)===true) return {state:"gone"};
    const roots=await rootsOf(session);
    if (roots.length && !await osUserOf(str(a.owner))) await killSessionProcs(session,roots);
    if (await sessionGoneVerdict(session)!==true) await killSession(user,session,{preserveState:true}).catch(()=>undefined);
    const gone=await sessionGoneVerdict(session);
    return {state:gone===true?"gone":gone===false?"still":"unknown"};
  }
  async function destination(a:Args) {
    const user=a.user as LivelyUser, osUser=await ensureMemberOsUser(user), homes=forkHomes(user,osUser);
    if (a.harness==="codex") {
      const have=await findCodexRolloutAt({osUser,codexHome:homes.codexHome},str(a.conversation));
      if (have) return {file:have,osUser};
    }
    const cwd=(await resolveRootPath(user,str(a.rootKey)||"personal",str(a.subpath),osUser)).abs;
    const file=forkCopyDest({harness:str(a.harness),convId:str(a.conversation),cwd,...homes,firstLine:str(a.firstLine)||null});
    return file ? {file,osUser} : null;
  }
  const key=(a:Args)=>[a.session,a.attempt,a.part].join("\0");
  async function put(a:Args) {
    for (const [k,s] of stages) if (Date.now()-s.at>STAGE_TTL_MS) stages.delete(k);
    const data=Buffer.from(str(a.data),"base64"), s=a.offset===0 ? {parts:[],size:0,at:0} : stages.get(key(a));
    if (!s || s.size!==a.offset) throw Error("조각의 순서가 어긋났습니다");
    s.parts.push(data); s.size+=data.length; s.at=Date.now();
    stages.set(key(a),s);
    return {size:s.size};
  }
  async function commit(a:Args) {
    const s=stages.get(key(a)), data=s && Buffer.concat(s.parts);
    if (!data || data.length!==a.bytes || sha256(data)!==a.sha256) return {ok:false,code:"corrupt"};
    if (await absent(str(a.session))!==true) return {ok:false,code:"conflict"};
    const to=await destination(a);
    if (!to) return {ok:false,code:"no-place"};
    const side=to.file.replace(/\.jsonl$/,"");
    const file=a.part==="transcript" ? to.file : path.join(side,str(a.part).slice(5));
    if (file!==to.file && !file.startsWith(side+path.sep)) return {ok:false,code:"no-place"};
    if (file===to.file && !to.osUser) await fsp.copyFile(file,file+".before-move").catch(()=>undefined);
    await writeForkCopy({size:data.length,read:async (x,y)=>data.subarray(x,y)},{osUser:to.osUser,file});
    stages.delete(key(a));
    return {ok:true,file};
  }
  // 열어 둔 컨테이너에 하네스를 아직 띄우지 않았으면 그 안에 tmux 서버가 없다. 그것은 «모른다»가 아니라 «없다»다.
  async function absent(session:string):Promise<boolean|null> {
    const gone=await sessionGoneVerdict(session);
    if (gone!==null || !contained()) return gone;
    return tmux(["has-session","-t",session]).then(()=>false,e=>/no server running|error connecting to/.test(String((e as Error)?.message)) ? true : null);
  }
  async function start(a:Args) {
    const session=str(a.session), gone=await absent(session);
    if (gone===null) return {state:"unknown",code:"no-tmux"};
    if (gone===false) return {state:"running"};
    const to=await destination(a);
    const have=to ? await bytes(to.file,to.osUser).then(sha256,()=>null) : null;
    if (have!==a.transcript?.sha256) return {state:"refused",code:"transcript"};
    try { await createSession(a.user as LivelyUser,{...(a.input as CreateInput),reuseId:session}); return {state:"running"}; }
    catch (e) {
      const state=await sessionGoneVerdict(session)===true ? "refused" : "unknown";
      return {state,code:"create",reason:(e as Error).message.slice(0,200)};
    }
  }
  async function observe(a:Args) {
    const session=str(a.session), gone=await sessionGoneVerdict(session), at=Date.now();
    if (gone!==false) return {state:gone?"gone":"unknown",at};
    const dir=await sessionDir(session).catch(()=>null);
    if (await osUserOf(str(a.owner))) {
      // 그 사람의 프로세스는 여기서 보이지 않는다. 판의 맨 앞에 런처의 셸만 있으면 하네스는 끝난 것이다.
      const front=(await tmux(["display-message","-p","-t",session,"#{pane_current_command}"]).catch(()=>"")).trim();
      return {state:"running",dir,...(front ? {harness:!/^-?(?:ba|da|z|k|c|tc|fi)?sh$/.test(front)} : {}),at};
    }
    const roots=await rootsOf(session);
    return {state:"running",dir,harness:(await sessionProcs(session,roots)).length>roots.length,at};
  }

  return seatCall(async (op,args)=>{
    const a=args as Args;
    switch (op) {
      case "prepareTransfer": return prepareTransfer(a);
      case "resume": return release(str(a.session),str(a.attempt));
      case "read": return read(a);
      case "stop": return stop(a);
      case "put": return put(a);
      case "commit": return commit(a);
      case "start": return start(a);
      case "observe": return observe(a);
      case "files": case "filesStatus": return runPack(op,a,files);
      case "release":
        // 작업 폴더를 풀려고 열어 둔 컨테이너까지 거둔다. 시도를 폐기하므로 늦게 온 기동도 뜨지 못한다.
        if (contained() && a.session) await endSeat({session:str(a.session),attempt:str(a.attempt)});
        return seatOp(op,a);
      case "capabilities": case "reserve": return seatOp(op,{...a,limits:centralLimits(await sessionMemory())});
      default: throw Error("모르는 연산: "+op);
    }
  });
}
