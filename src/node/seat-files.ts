// #6704. 대화 원문과 곁 파일을 찾고 재고 읽고 놓는 손. 중앙과 노드가 같은 것을 쓴다.
// 파일이 다른 계정의 것이면(구성원마다 계정이 나뉜 중앙, 고객 컴퓨터의 게스트) osUser로 받은 그 사람의 권한으로 한다. 세션이 링크를 걸어 두거나
// 자리를 바꿔 적어도 그 사람이 원래 볼 수 있는 것 밖은 열리지 않는다.
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { measureTransferFile } from "../agent-runtime/file-digest.js";
import { harnessIo } from "../terminal/harness-io/adapter.js";
import { locateTranscript } from "../terminal/harness-io/locate.js";
import { transcriptFsFor } from "../terminal/harness-io/transcript-fs.js";
import { resolveRootPath } from "../terminal/profiles.js";
import { findCodexRolloutAt, forkHomes, writeForkCopy, type ForkSource } from "../terminal/session-fork-copy.js";
import { forkCopyDest } from "../terminal/session-fork.js";
import { memberNodeJson } from "../terminal/terminal-member-fs.js";

export interface TranscriptWhere { harness:string; conversation:string; dir:string; owner:string; reported?:string|null; hostProfile?:boolean }
export interface Placing { harness:string; conversation:string; rootKey:string; subpath:string; hostProfile?:boolean; sourceName?:string|null; firstLine?:string|null }

/** 이 컴퓨터에서 그 대화의 원문이 있는 자리. */
export async function transcriptAt(q:TranscriptWhere,osUser:string|null):Promise<string|null> {
  const homes=()=>forkHomes({userId:q.owner} as LivelyUser,osUser,q.hostProfile);
  if (q.harness==="codex") return findCodexRolloutAt({osUser,codexHome:homes().codexHome},q.conversation);
  const io=harnessIo(q.harness);
  if (!io || (io.convIdOk && !io.convIdOk(q.conversation))) return null;
  // 남의 컴퓨터에서 연 클로드 세션은 그 사람 몫으로 따로 둔 폴더에서 돈다. 평소의 뿌리에는 없으므로 띄울 때와 같은 셈으로 더한다.
  const at=q.harness==="claude" ? {...io,roots:(h:string[],o:string)=>[...io.roots(h,o),path.join(homes().claudeRoot,"projects")]} : io;
  return (await locateTranscript(at,{cwd:q.dir,convId:q.conversation,owner:q.owner,reportedPath:q.reported||null},transcriptFsFor(osUser).stat))?.file??null;
}
/** 새로 둘 자리. 하네스가 이어 열 때 찾는 곳과 같아야 한다. */
export async function transcriptHome(user:LivelyUser,q:Placing,osUser:string|null):Promise<string|null> {
  const homes=forkHomes(user,osUser,q.hostProfile);
  if (q.harness==="codex") {
    // 같은 대화의 파일이 둘이면 코덱스가 어느 쪽을 이을지 알 수 없다. 이미 있으면 그 자리를 쓴다.
    const have=await findCodexRolloutAt({osUser,codexHome:homes.codexHome},q.conversation);
    if (have) return have;
  }
  const cwd=(await resolveRootPath(user,q.rootKey||"personal",q.subpath||"",osUser)).abs;
  return forkCopyDest({harness:q.harness,convId:q.conversation,cwd:path.resolve(cwd),...homes,sourceName:q.sourceName,firstLine:q.firstLine||null});
}

export interface SideFile { name:string; size:number; sha256:string }
export interface Measured { bytes:number; sha256:string }
export interface SeatFiles {
  /** 없으면 null이다. upto를 주면 뒤로 자라는 파일을 앞에서 그만큼만 잰다. */
  measure(file:string,upto?:number):Promise<Measured|null>;
  /** 대화 곁 폴더(긴 도구 결과, 하위 에이전트). 이름은 '/'로 쓴다. 링크와 특수 파일은 세지 않는다. */
  side(transcript:string):Promise<SideFile[]>;
  read(file:string,offset:number,len:number):Promise<{size:number;data:Buffer}>;
  /** 온전한 것으로 바꿔 놓는다. keep이면 그 자리에 있던 예전 사본을 하나만 곁에 남긴다. */
  place(file:string,src:ForkSource,keep:boolean):Promise<void>;
  /**
   * 훅이 표식을 두는 홈 가운데 원문의 경로로는 알 수 없는 것. 이 프로세스의 계정으로 도는 세션만 해당한다. 워크스페이스를 따로 이은 노드는
   * LIVELY_HOME을 쓴다. 계정을 나눈 사람의 표식은 늘 그 사람의 홈에 있다. 그 계정으로 이 프로세스의 홈을 열면 권한이 없어 늘 실패한다.
   */
  homes():string[];
}
/** 곁 폴더. 원문이 .jsonl이 아니면 곁 폴더도 없다. */
export const sideDir=(transcript:string)=>transcript.replace(/\.jsonl$/,"");
/** 옮길 수 있는 파일의 자리. 대화 원문과 그 곁 폴더 안의 것뿐이고, 그 밖은 null이다. */
export function partAt(transcript:string,part:string):string|null {
  const side=sideDir(transcript), at=part==="transcript" ? transcript : path.join(side,part.slice(5));
  return part==="transcript" || part.startsWith("side/") && at.startsWith(side+path.sep) ? at : null;
}
/**
 * 사람이 세션 안에서 이 대화의 기록을 껐거나 읽기전용으로 바꿨나(kit/hooks/record-scope.mjs의 표식). 이 컴퓨터만 안다. 옮기면 표식이 따라가지 않아
 * 새 자리에서 다시 기록하게 된다. 표식은 훅이 도는 홈에 있다. 읽지 못하면 던진다.
 */
export async function mutedHere(hand:Pick<SeatFiles,"measure"|"homes">,transcript:string,conversation:string):Promise<boolean> {
  if (!conversation) return false;
  const near=/^(.+?)[\\/]\.(?:claude|codex)[\\/]/.exec(transcript)?.[1];
  const marks=[...new Set([...(near ? [near] : []),...hand.homes()])].flatMap(h=>["session-off","session-mode"].map(d=>path.join(h,".lively",d,conversation)));
  return (await Promise.all(marks.map(f=>hand.measure(f).then(Boolean,e=>{ if ((e as NodeJS.ErrnoException).code==="ENOTDIR") return false; throw e; })))).some(Boolean);
}
export const sideDigest=(files:readonly SideFile[])=>createHash("sha256").update(JSON.stringify(
  [...files].sort((a,b)=>a.name<b.name?-1:1).map(f=>[f.name,f.size,f.sha256]))).digest("hex");

const SIDE_FILES=5_000, SIDE_BYTES=512*1024*1024, DEPTH=4;
const own:SeatFiles={
  homes:()=>[homedir(),process.env.LIVELY_HOME].filter((h):h is string=>!!h),
  measure:(file,upto)=>measureTransferFile(file,upto===undefined ? {} : {grows:true,upto}).catch(e=>{ if ((e as NodeJS.ErrnoException).code==="ENOENT") return null; throw e; }),
  async side(transcript) {
    const dir=sideDir(transcript), files:SideFile[]=[];
    let total=0;
    const walk=async(at:string,rel:string,depth:number):Promise<void>=>{
      for (const e of (await fsp.readdir(at,{withFileTypes:true}).catch(()=>[])).sort((a,b)=>a.name<b.name?-1:1)) {
        const name=rel?rel+"/"+e.name:e.name;
        if (e.isDirectory() && depth<DEPTH) await walk(path.join(at,e.name),name,depth+1);
        else if (e.isFile()) {
          // 임시 파일은 그 사이 없어질 수 있다. 그 밖의 실패에는 어느 파일인지 붙인다. 이것이 없으면 까닭을 밖에서 알 수 없다.
          const m=await measureTransferFile(path.join(at,e.name),{grows:true}).catch((x:NodeJS.ErrnoException)=>{ if (x.code==="ENOENT") return null; throw Error((x.code??x.message)+":"+name); });
          if (!m) continue;
          total+=m.bytes;
          if (files.length>=SIDE_FILES || total>SIDE_BYTES) throw Error("side-files-too-large");
          files.push({name,size:m.bytes,sha256:m.sha256});
        }
      }
    };
    if (dir!==transcript) await walk(dir,"",0);
    return files;
  },
  async read(file,offset,len) {
    const fh=await fsp.open(file,"r");
    try {
      const size=(await fh.stat()).size, buf=Buffer.alloc(Math.max(0,Math.min(len,size-offset)));
      const {bytesRead}=buf.length?await fh.read(buf,0,buf.length,offset):{bytesRead:0};
      return {size,data:buf.subarray(0,bytesRead)};
    } finally { await fh.close(); }
  },
  async place(file,src,keep) {
    if (keep) await fsp.copyFile(file,file+".before-move").catch(()=>undefined);
    await writeForkCopy(src,{osUser:null,file});
  },
};

// 그 사람의 자리에서 도는 글. 값은 모두 표준 입력으로 받고, 답은 {v}로 싼다. 중계가 실패를 삼켜 빈 답이 오면 «없다»로 읽지 않는다.
const asks=(body:string)=>`let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const fs=require("fs"),p=require("path"),h=require("crypto"),a=JSON.parse(d);`+
  `const digest=(f,upto=Infinity)=>{const fd=fs.openSync(f,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{if(!fs.fstatSync(fd).isFile())throw Error("not-file");`+
  `const s=h.createHash("sha256"),b=Buffer.alloc(1<<20);let n,t=0;while((n=fs.readSync(fd,b,0,Math.min(b.length,upto-t),t))>0){s.update(b.subarray(0,n));t+=n}return{bytes:t,sha256:s.digest("hex")}}finally{fs.closeSync(fd)}};`+
  `const say=v=>process.stdout.write(JSON.stringify({v}));${body}})`;
const MEASURE_JS=asks(`let v;try{v=digest(a.file,a.upto)}catch(e){if(e.code!=="ENOENT")throw e;v=null}say(v)`);
const SIDE_JS=asks(`const out=[];let total=0;const walk=(at,r,n)=>{let l=[];try{l=fs.readdirSync(at,{withFileTypes:true})}catch{return}for(const e of l.sort((x,y)=>x.name<y.name?-1:1)){`+
  `const name=r?r+"/"+e.name:e.name,f=p.join(at,e.name);if(e.isDirectory()&&n<${DEPTH})walk(f,name,n+1);else if(e.isFile()){const m=digest(f);total+=m.bytes;`+
  `if(out.length>=${SIDE_FILES}||total>${SIDE_BYTES})throw Error("side-files-too-large");out.push({name,size:m.bytes,sha256:m.sha256})}}};walk(a.dir,"",0);say(out)`);
function ofMember(osUser:string):SeatFiles {
  const ask=async<T>(js:string,input:object):Promise<T>=>{
    const r=await memberNodeJson<{v:T}|null>(osUser,js,input,{timeoutMs:60_000});
    if (!r || !("v" in r)) throw Error("그 사람의 파일을 보지 못했습니다");
    return r.v;
  };
  const tfs=transcriptFsFor(osUser);
  return {
    homes:()=>[],
    measure:(file,upto)=>ask(MEASURE_JS,{file,upto}),
    side:async transcript=>sideDir(transcript)===transcript ? [] : ask(SIDE_JS,{dir:sideDir(transcript)}),
    async read(file,offset,len) {
      const size=await tfs.stat(file);
      if (size===null) throw Error("파일이 없습니다");
      return {size,data:offset<size && len>0 ? await tfs.read(file,size,r=>r.read(offset,Math.min(size,offset+len))) : Buffer.alloc(0)};
    },
    async place(file,src) { await writeForkCopy(src,{osUser,file}); },
  };
}
export const seatFiles=(osUser:string|null):SeatFiles=>osUser ? ofMember(osUser) : own;
