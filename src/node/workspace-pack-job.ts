// #6704. 작업 폴더 담기와 되살리기를 중앙의 창구와 잇는다. 노드에서는 표를 들고 중앙에 HTTP로 묻고, 중앙에서는 제 저장소를 바로 쓴다.
// 토큰은 요청 머리말에만 쓴다. 답과 오류 문구에는 주소, 머리말, 파일 내용을 넣지 않는다.
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { applyWorkspace, fetchNeeds, LOCAL, packWorkspace, pool, soundRepo, WorkspacePackError, type HashCache, type Limits, type Mark, type PackedRepo, type RepoFilter, type Spot, within, type WorkspaceManifest } from "./workspace-pack.js";

const IDLE_MS=30_000, TRIES=3, JSON_MAX=256*2**20;

/** 중앙이 거절했거나(http) 닿지 못했다(network, timeout). */
class TransportError extends Error {
  constructor(readonly code:"http"|"network"|"timeout", readonly status:number|undefined, what:string) { super(code+(status ? " "+status : "")+": "+what); }
}

export interface Upload { file:string; size:number; sha256:string }

/**
 * 중앙의 창구. 보통은 url로 HTTP를 쓴다. 중앙 안에서 돌 때는 같은 일을 하는 함수를 input.api로 받고 url과 headers는 보지 않는다.
 * json은 이렇게만 불린다: PUT /begin {root} → 지금부터 잰다, POST /missing {sha256:string[]} → {missing:string[]}, PUT /manifest <판>,
 * GET /manifest?root= → {manifest,base,mark,open,spots}|null, PUT /merged {root,gone} → 따로 두었던 것을 여기서 합쳤다,
 * PUT /placed {root,aside,left} → 그 판을 이 폴더에 모두 놓았다. root는 이 폴더의 표식이다. base는 begin과 placed의 순서로 정해지므로
 * 한 폴더에서 begin부터 재기까지와 받아서 placed까지는 서로 겹치지 않아야 한다(workspace-jobs의 oneAtATime, input.lane).
 * upload는 내용이 지문과 같을 때만 저장해야 한다. 담은 뒤 파일이 바뀌었을 수 있다. 다시 시도할지는 이 함수들이 정하고, 던진 오류의 code와 status는 답에 실린다.
 */
export interface PackApi {
  json(method:string,path:string,body?:unknown):Promise<unknown>;
  upload(blob:Upload):Promise<void>;
  download(sha256:string,file:string):Promise<void>;
  close():void;
}

// 흘려보내며 해시를 잰다. 마지막 조각은 해시가 맞을 때만 내보내므로 틀린 내용이 온전한 길이로 도착하는 일이 없다.
function verified(sha256:string,wrong:()=>Error):Transform {
  const hash=createHash("sha256");
  let held:Buffer|null=null;
  return new Transform({
    transform(chunk:Buffer,_enc,done) { hash.update(chunk); const out=held; held=chunk; done(null,out??undefined); },
    flush(done) { if (hash.digest("hex")===sha256) done(null,held??undefined); else done(wrong()); },
  });
}

function client(url:string,headers:Record<string,string>):PackApi {
  const base=url.replace(/\/+$/,""), lib=new URL(base).protocol==="https:" ? https : http;
  const agent=new lib.Agent({keepAlive:true,maxSockets:4});
  // http.request는 이동 응답을 따라가지 않는다. 3xx도 실패로 읽는다.
  const send=(method:string,path:string,body?:string|Upload)=>new Promise<IncomingMessage>((done,reject)=>{
    const what=method+" "+path.replace(/[0-9a-f]{56}$/,"…");
    const size=body===undefined ? {} : {"content-length":String(typeof body==="string" ? Buffer.byteLength(body) : body.size),
      "content-type":typeof body==="string" ? "application/json" : "application/octet-stream"};
    const req=lib.request(base+path,{method,agent,headers:{...headers,...size}},res=>{
      const status=res.statusCode??0;
      if (status>=200 && status<300) return done(res);
      res.resume();
      reject(new TransportError("http",status,what));
    });
    const lost=(e:Error)=>reject(e instanceof TransportError || e instanceof WorkspacePackError ? e : new TransportError("network",undefined,what));
    req.setTimeout(IDLE_MS,()=>req.destroy(new TransportError("timeout",undefined,what)));
    req.on("error",lost);
    if (body===undefined || typeof body==="string") req.end(body);
    else pipeline(createReadStream(body.file),verified(body.sha256,()=>new WorkspacePackError("changed-while-reading",body.sha256)),req).catch(lost);
  });
  const drain=async(res:IncomingMessage)=>{
    const parts:Buffer[]=[];
    let size=0;
    for await (const b of res) { size+=(b as Buffer).length; if (size>JSON_MAX) throw new TransportError("network",undefined,"응답이 너무 큽니다"); parts.push(b as Buffer); }
    return Buffer.concat(parts).toString("utf8");
  };
  // 끊김과 서버 쪽 일시 오류만 다시 한다. 요청이 틀렸거나 내용이 깨진 것은 다시 해도 같다.
  const attempt=async<T>(fn:()=>Promise<T>):Promise<T>=>{
    for (let i=1;;i++) {
      try { return await fn(); }
      catch (e) {
        const retry=e instanceof TransportError ? e.status===undefined || e.status>=500 || e.status===408 || e.status===429
          : !(e instanceof WorkspacePackError) && ["ECONNRESET","EPIPE","ERR_STREAM_PREMATURE_CLOSE"].includes(String((e as NodeJS.ErrnoException).code));
        if (!retry || i>=TRIES) throw e;
        await sleep(200*4**(i-1));
      }
    }
  };
  return {
    json:(method:string,path:string,body?:unknown)=>attempt(async()=>{
      const text=await drain(await send(method,path,body===undefined ? undefined : JSON.stringify(body)));
      return (text ? JSON.parse(text) : null) as unknown;
    }),
    upload:(blob:Upload)=>attempt(async()=>{ await drain(await send("PUT","/blob/"+blob.sha256,blob)); }),
    download:(sha:string,to:string)=>attempt(async()=>{
      await pipeline(await send("GET","/blob/"+sha),verified(sha,()=>new WorkspacePackError("corrupt-blob",sha)),createWriteStream(to));
    }),
    close:()=>agent.destroy(),
  };
}

const text=(v:unknown):string=>typeof v==="string" ? v : "";
function need(v:unknown,name:string):string {
  if (typeof v!=="string" || !v) throw Object.assign(Error(name),{code:"bad-request"});
  return v;
}

/** repos는 서버와 마지막으로 주고받은 판에서 역사 전체를 묶어 보낸 저장소다. 다음에는 그 위에 바뀐 것만 보낸다. */
interface Memory { files:HashCache; repos:PackedRepo[] }
const lasting=(repos:readonly PackedRepo[])=>repos.filter(r=>soundRepo(r) && r.whole);
async function readCache(file:string):Promise<Memory> {
  try {
    const v=JSON.parse(await readFile(file,"utf8")) as { v:number; files:[string,string,string,string,number,string][]; repos:PackedRepo[] };
    if (v.v===1) return {files:new Map(v.files.map(([p,mtimeNs,ctimeNs,ino,size,sha256])=>[p,{mtimeNs,ctimeNs,ino,size,sha256}])),repos:lasting(v.repos)};
  } catch { /* 없거나 깨졌으면 처음부터 다시 잰다 */ }
  return {files:new Map(),repos:[]};
}
async function writeCache(file:string,{files,repos}:Memory):Promise<void> {
  const tmp=file+"."+randomBytes(6).toString("hex");
  await mkdir(dirname(file),{recursive:true});
  await writeFile(tmp,JSON.stringify({v:1,files:[...files].map(([p,c])=>[p,c.mtimeNs,c.ctimeNs,c.ino,c.size,c.sha256]),repos}));
  await rename(tmp,file);
}

// 한 프로젝트 폴더를 여러 세션이 나눠 쓴다. 지금 일하는 저장소와 주인이 없거나 이 세션인 저장소만 담는다.
// 주인 표시는 kit/cli/repo-worktree-core.mjs가 워크트리의 관리 폴더에 적는 lively-owner.json의 session이다. 다시 열어 번호가 바뀐 세션은
// 앞의 번호로 적혀 있으므로 그 번호들도 함께 받는다(owners).
export function sessionRepos(owners:readonly string[],cwd:string):RepoFilter {
  return async({path,gitDir})=>{
    if (within(cwd,path)) return true;
    try {
      const owner=(JSON.parse(await readFile(join(gitDir,"lively-owner.json"),"utf8")) as { session?:unknown }|null)?.session;
      return typeof owner!=="string" || !owner || owners.includes(owner);
    } catch { return true; }
  };
}

// 등록된 저장소의 공용 클론. 워크트리 도구(kit/cli/repo-worktree-core.mjs의 reposDir)와 같은 자리라 함께 쓴다. 없으면 이 계정의 자격으로 받는다.
async function reposDir():Promise<string> {
  if (process.env.LIVELY_REPOS_DIR) return process.env.LIVELY_REPOS_DIR;
  const home=process.env.LIVELY_HOME||homedir(), roots=await readFile(join(home,".lively","work-roots"),"utf8").catch(()=>"");
  const first=roots.split("\n").map(s=>s.trim()).find(l=>l && !l.startsWith("#"));
  return first ? join(first,"repos") : join(home,"lively","repos");
}
async function cloned(want:unknown):Promise<Record<string,string>> {
  const out:Record<string,string>={};
  for (const [path,r] of Object.entries((want??{}) as Record<string,{name:string;url:string}>)) {
    if (!/^(?!\.+$)[A-Za-z0-9._-]{1,100}$/.test(r.name) || !r.url || r.url.startsWith("-")) continue;
    const base=await reposDir(), dir=join(base,r.name);
    if (!existsSync(join(dir,".git"))) {
      const fresh=dir+".new-"+randomBytes(6).toString("hex");
      await mkdir(base,{recursive:true});
      try { await clone(r.url,fresh); await rename(fresh,dir); }
      catch { await rm(fresh,{recursive:true,force:true}); if (!existsSync(join(dir,".git"))) throw new WorkspacePackError("repo-access","",path); }
    }
    out[path]=dir;
  }
  return out;
}
// 자격이 없으면 묻지 않고 곧바로 실패한다. 여럿이 함께 쓰는 폴더라 그룹도 쓸 수 있게 만든다.
const clone=(url:string,dir:string)=>new Promise<void>((ok,no)=>{
  const p=spawn("sh",["-c",'umask 0002; exec git clone -q -- "$0" "$1"',url,dir],{stdio:"ignore",env:{...process.env,GIT_TERMINAL_PROMPT:"0"},timeout:10*60_000});
  p.once("error",no); p.once("close",c=>c===0 ? ok() : no(Error("clone")));
});

/** 폴더의 표식. 같은 자리라도 폴더를 새로 만들었으면 앞서 받은 것이 여기 없다. 적지 못하면 null이고, 그러면 지운 파일을 가리지 못한다. */
async function folderMark(root:string):Promise<string|null> {
  const file=join(root,LOCAL,"folder-id"), read=()=>readFile(file,"utf8").then(s=>/^[\w-]{8,64}$/.test(s.trim()) ? s.trim() : null,()=>null), had=await read();
  if (had) return had;
  return mkdir(join(root,LOCAL),{recursive:true}).then(()=>writeFile(file,randomUUID()+"\n",{flag:"wx"})).then(read,read);
}
/** 따로 둔 것이 아직 있나. 저장소나 폴더째 둔 것은 안에 파일이 하나라도 있으면 남은 것이다. */
async function remains(path:string):Promise<boolean> {
  // 읽지 못한 것은 남은 것으로 본다. 없어졌다고 하면 합친 것이 되어 다음에 덮을 수 있게 된다.
  const none=(e:unknown)=>["ENOENT","ENOTDIR"].includes(String((e as NodeJS.ErrnoException).code)), st=await lstat(path).catch(e=>none(e) ? null : "unknown" as const);
  if (st===null || st==="unknown" || !st.isDirectory()) return st!==null;
  const names=await readdir(path).catch(e=>none(e) ? [] : null);
  if (!names) return true;
  for (const e of names) if (await remains(join(path,e))) return true;
  return false;
}
const missingOf=async(root:string,paths:readonly string[])=>(await Promise.all(paths.map(async p=>await remains(join(root,p)) ? [] : [p]))).flat();

async function run(input:Record<string,unknown>):Promise<Record<string,unknown>> {
  const began=Date.now(), {op}=input, root=need(input.root,"root"), limits=(input.limits??undefined) as Partial<Limits>|undefined;
  if (op!=="push" && op!=="pull" && op!=="digest") throw Object.assign(Error("op"),{code:"bad-request"});
  // 자리를 정해 주지 않으면(다른 계정이나 컨테이너 안) 그 계정의 홈에 둔다.
  const home=join(homedir(),".lively","exec","pack"), work=text(input.tmp)||home;
  await mkdir(work,{recursive:true});
  const tmp=await mkdtemp(join(work,"job-"));
  const given=input.api as PackApi|undefined;
  const api=op==="digest" ? null : typeof given?.json==="function" ? given : client(need(input.url,"url"),(input.headers??{}) as Record<string,string>);
  const cacheFile=text(input.cacheFile)||(text(input.tmp) ? "" : join(home,need(input.session,"session")+".json")), memory=cacheFile ? await readCache(cacheFile) : {files:new Map(),repos:[]};
  try {
    if (op==="pull") {
      await mkdir(root,{recursive:true});
      type Offer={ manifest?:WorkspaceManifest; base?:WorkspaceManifest|null; mark?:Mark; open?:{here:string[];theirs:string[]}; spots?:Spot[] }|null;
      const id=await folderMark(root), ask=()=>api!.json("GET","/manifest"+(id ? "?root="+id : "")) as Promise<Offer>;
      let got=await ask();
      const gone=await missingOf(root,got?.open?.here??[]);
      if (gone.length) { await api!.json("PUT","/merged",{root:id,gone}); got=await ask(); }
      if (!got?.manifest) return {ok:false,code:"no-manifest"};
      const repos={...(input.repos??{}) as Record<string,string>,...await cloned(input.clones)}, asked=new Set<string>(), files=new Map<string,Promise<string>>();
      const r=await applyWorkspace(root,got.manifest,{tmp,base:got.base??null,mark:got.mark,limits,cache:memory.files,aside:text(input.aside)||undefined,spots:got.spots,
        blob:sha=>{
          const file=join(tmp,sha);
          if (!files.has(sha)) files.set(sha,api!.download(sha,file).then(()=>file));
          return files.get(sha)!;
        },
        baseRepo:async repo=>{
          // 이미 있는 저장소에 커밋만 모자란 경우에는 그 자리에서 받는다.
          const here=join(root,repo.path), dir=Object.hasOwn(repos,repo.path) ? repos[repo.path] : existsSync(join(here,".git")) ? here : null;
          if (dir!==null && !asked.has(repo.path)) { asked.add(repo.path); await fetchNeeds(dir,repo,tmp); }
          return dir;
        }});
      if (!r.conflicts.length) memory.repos=lasting(got.manifest.repos);
      if (cacheFile) await writeCache(cacheFile,memory);
      if (r.placed) {
        const open=[...new Set([...got.open?.here??[],...got.open?.theirs??[]])], lost=new Set(await missingOf(root,open));
        await api!.json("PUT","/placed",{root:id,aside:{folder:text(input.aside),paths:r.aside,...(r.at ? {at:r.at} : {})},left:open.filter(p=>!lost.has(p))});
      }
      return r.conflicts.length ? {ok:false,code:"conflict",conflicts:r.conflicts}
        // 여기에만 있거나 여기서만 고친 파일은 그대로 두었다. 나머지가 모두 놓였으면 이 판을 받은 것이다.
        : {ok:true,digest:r.placed ? got.manifest.digest : r.digest,expected:got.manifest.digest,written:r.written,removed:r.removed,
          ...(r.kept.length ? {kept:r.kept} : {}),...(r.aside.length ? {aside:r.aside} : {}),...(r.branches ? {branches:r.branches} : {}),...(r.at ? {at:r.at} : {}),ms:Date.now()-began};
    }
    // owners가 없으면 나눠 쓰는 사람이 없는 폴더(등록 에이전트의 것)다. 거기 있는 저장소를 모두 담는다.
    const [origins,owners]=[input.origins,input.owners].map(v=>Array.isArray(v) ? v.map(text) : undefined);
    const absent=async(ids:readonly string[])=>{
      const out=new Set<string>();
      for (let i=0;i<ids.length;i+=1000) {
        const part=ids.slice(i,i+1000), r=await api!.json("POST","/missing",{sha256:part}) as { missing?:unknown }|null;
        if (!Array.isArray(r?.missing)) throw new TransportError("network",undefined,"POST /missing");
        for (const id of r.missing) if (part.includes(id as string)) out.add(id as string);
      }
      return out;
    };
    // 서버가 이미 정리한 묶음 위에 이어 붙이면 아무도 풀지 못한다. 물어보면 서버가 남은 것을 이번 판까지 지우지 않는다.
    const shas=(r:PackedRepo)=>[r.whole!.sha256,r.bundle!.sha256], lost=api ? await absent(memory.repos.flatMap(shas)) : new Set<string>();
    const lane=typeof input.lane==="function" ? input.lane as <T>(work:()=>Promise<T>)=>Promise<T> : <T>(work:()=>Promise<T>)=>work();
    const {manifest,blobs}=await lane(async()=>{
      if (api) await api.json("PUT","/begin",{root:await folderMark(root)});
      return packWorkspace(root,{tmp,cache:memory.files,limits,origins,sent:memory.repos.filter(r=>!shas(r).some(id=>lost.has(id))),
        include:owners ? sessionRepos(owners,text(input.cwd)) : undefined,cwd:owners ? text(input.cwd) : undefined});
    });
    let bytesSent=0;
    try {
      if (api) {
        await pool(await absent([...blobs.keys()]),4,async sha256=>{ const b=blobs.get(sha256)!; await api.upload({...b,sha256}); bytesSent+=b.size; });
        await api.json("PUT","/manifest",manifest);
        memory.repos=lasting(manifest.repos);
      }
    } finally { if (cacheFile) await writeCache(cacheFile,memory); }
    return {ok:true,digest:manifest.digest,files:manifest.files.length,repos:manifest.repos.length,...(api ? {bytesSent} : {}),skipped:manifest.skipped,ms:Date.now()-began};
  } finally {
    api?.close();
    await rm(tmp,{recursive:true,force:true,maxRetries:5});
  }
}

/** 예상한 실패는 던지지 않고 {ok:false, code, ...}로 답한다. */
export async function runPackJob(input:Record<string,unknown>):Promise<Record<string,unknown>> {
  try { return await run(input??{}); }
  catch (e) {
    const {code,status,message}=e as { code?:unknown; status?:unknown; message?:unknown };
    return {ok:false,code:typeof code==="string" ? code : typeof status==="number" ? "http" : "failed",...(typeof status==="number" ? {status} : {}),...(e instanceof WorkspacePackError && e.path ? {path:e.path} : {}),message:text(message).slice(0,500)};
  }
}
