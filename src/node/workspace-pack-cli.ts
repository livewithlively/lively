// #6704. 작업 폴더 담기와 되살리기를 중앙의 HTTP 창구와 잇는다. 표준 입력의 JSON 하나로 일을 받아 표준 출력 한 줄로 답한다.
// 같은 일을 프로세스 안에서도 부를 수 있게 runPackJob으로 내보낸다. 불러오기만 해서는 아무 일도 하지 않는다.
//
// 토큰은 요청 머리말에만 쓴다. 답과 오류 문구에는 주소, 머리말, 파일 내용을 넣지 않는다.
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { basename, dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { applyWorkspace, fetchNeeds, packWorkspace, WorkspacePackError, type HashCache, type Limits, type RepoFilter, type WorkspaceManifest } from "./workspace-pack.js";

const IDLE_MS=30_000, TRIES=3, JSON_MAX=256*2**20;

/** 중앙이 거절했거나(http) 닿지 못했다(network, timeout). */
class TransportError extends Error {
  constructor(readonly code:"http"|"network"|"timeout", readonly status:number|undefined, what:string) { super(code+(status ? " "+status : "")+": "+what); }
}

interface Upload { file:string; size:number; sha256:string }

// 흘려보내며 해시를 잰다. 마지막 조각은 해시가 맞을 때만 내보내므로 틀린 내용이 온전한 길이로 도착하는 일이 없다.
function verified(sha256:string,wrong:()=>Error):Transform {
  const hash=createHash("sha256");
  let held:Buffer|null=null;
  return new Transform({
    transform(chunk:Buffer,_enc,done) { hash.update(chunk); const out=held; held=chunk; done(null,out??undefined); },
    flush(done) { if (hash.digest("hex")===sha256) done(null,held??undefined); else done(wrong()); },
  });
}

function client(url:string,headers:Record<string,string>) {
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

async function each<T>(items:Iterable<T>,width:number,fn:(item:T)=>Promise<unknown>):Promise<void> {
  const it=items[Symbol.iterator]();
  let stop=false;
  const ends=await Promise.allSettled(Array.from({length:width},async()=>{
    for (let n=it.next();!stop && !n.done;n=it.next()) try { await fn(n.value); } catch (e) { stop=true; throw e; }
  }));
  for (const e of ends) if (e.status==="rejected") throw e.reason;
}

const text=(v:unknown):string=>typeof v==="string" ? v : "";
function need(v:unknown,name:string):string {
  if (typeof v!=="string" || !v) throw Object.assign(Error(name),{code:"bad-request"});
  return v;
}

async function readCache(file:string):Promise<HashCache> {
  try {
    const v=JSON.parse(await readFile(file,"utf8")) as { v:number; files:[string,string,string,string,number,string][] };
    return new Map(v.v===1 ? v.files.map(([p,mtimeNs,ctimeNs,ino,size,sha256])=>[p,{mtimeNs,ctimeNs,ino,size,sha256}]) : []);
  } catch { return new Map(); }
}
async function writeCache(file:string,cache:HashCache):Promise<void> {
  const tmp=file+"."+randomBytes(6).toString("hex");
  await mkdir(dirname(file),{recursive:true});
  await writeFile(tmp,JSON.stringify({v:1,files:[...cache].map(([p,c])=>[p,c.mtimeNs,c.ctimeNs,c.ino,c.size,c.sha256])}));
  await rename(tmp,file);
}

// 한 프로젝트 폴더를 여러 세션이 나눠 쓴다. 지금 일하는 저장소와 주인이 없거나 이 세션인 저장소만 담는다.
// 주인 표시는 kit/cli/repo-worktree-core.mjs가 워크트리의 관리 폴더에 적는 lively-owner.json의 session이다.
export function sessionRepos(session:string,cwd:string):RepoFilter {
  return async({path,gitDir})=>{
    if (cwd===path || cwd.startsWith(path+"/")) return true;
    try {
      const owner=(JSON.parse(await readFile(join(gitDir,"lively-owner.json"),"utf8")) as { session?:unknown }|null)?.session;
      return typeof owner!=="string" || !owner || owner===session;
    } catch { return true; }
  };
}

async function run(input:Record<string,unknown>):Promise<Record<string,unknown>> {
  const began=Date.now(), {op}=input, root=need(input.root,"root"), limits=(input.limits??undefined) as Partial<Limits>|undefined;
  if (op!=="push" && op!=="pull" && op!=="digest") throw Object.assign(Error("op"),{code:"bad-request"});
  await mkdir(need(input.tmp,"tmp"),{recursive:true});
  const tmp=await mkdtemp(join(need(input.tmp,"tmp"),"job-"));
  const api=op==="digest" ? null : client(need(input.url,"url"),(input.headers??{}) as Record<string,string>);
  try {
    if (op==="pull") {
      const got=await api!.json("GET","/manifest") as { manifest?:WorkspaceManifest; base?:WorkspaceManifest|null }|null;
      if (!got?.manifest) return {ok:false,code:"no-manifest"};
      const repos=(input.repos??{}) as Record<string,string>, asked=new Set<string>(), files=new Map<string,Promise<string>>();
      const r=await applyWorkspace(root,got.manifest,{tmp,base:got.base??null,limits,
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
      return r.conflicts.length ? {ok:false,code:"conflict",conflicts:r.conflicts}
        : {ok:true,digest:r.digest,expected:got.manifest.digest,written:r.written,removed:r.removed,ms:Date.now()-began};
    }
    const cacheFile=text(input.cacheFile), session=text(input.session), cache=cacheFile ? await readCache(cacheFile) : new Map();
    const {manifest,blobs}=await packWorkspace(root,{tmp,cache,limits,include:session ? sessionRepos(session,text(input.cwd)) : undefined});
    if (cacheFile) await writeCache(cacheFile,cache);
    let bytesSent=0;
    if (api) {
      const ids=[...blobs.keys()], missing=new Set<string>();
      for (let i=0;i<ids.length;i+=1000) {
        const part=ids.slice(i,i+1000), r=await api.json("POST","/missing",{sha256:part}) as { missing?:unknown }|null;
        if (!Array.isArray(r?.missing)) throw new TransportError("network",undefined,"POST /missing");
        for (const id of r.missing) if (part.includes(id as string)) missing.add(id as string);
      }
      await each(missing,4,async sha256=>{ const b=blobs.get(sha256)!; await api.upload({...b,sha256}); bytesSent+=b.size; });
      await api.json("PUT","/manifest",manifest);
    }
    return {ok:true,digest:manifest.digest,files:manifest.files.length,repos:manifest.repos.length,...(api ? {bytesSent} : {}),skipped:manifest.skipped,ms:Date.now()-began};
  } finally {
    api?.close();
    await rm(tmp,{recursive:true,force:true,maxRetries:5});
  }
}

/** CLI와 같은 일을 한다. 예상한 실패는 던지지 않고 {ok:false, code, ...}로 답한다. */
export async function runPackJob(input:Record<string,unknown>):Promise<Record<string,unknown>> {
  try { return await run(input??{}); }
  catch (e) {
    const {code,status,message}=e as { code?:unknown; status?:unknown; message?:unknown };
    return {ok:false,code:typeof code==="string" ? code : "failed",...(typeof status==="number" ? {status} : {}),message:text(message).slice(0,500)};
  }
}

async function main():Promise<void> {
  const parts:Buffer[]=[];
  for await (const b of process.stdin) parts.push(b as Buffer);
  let input:unknown=null;
  try { input=JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { /* 아래에서 bad-request로 답한다 */ }
  const answer=input && typeof input==="object" ? await runPackJob(input as Record<string,unknown>) : {ok:false,code:"bad-request",message:"stdin"};
  process.stdout.write(JSON.stringify(answer)+"\n");
}

// 묶음(dist/workspace-pack.mjs)은 어떤 이름으로 놓여도 돈다. 노드 에이전트에 함께 묶였을 때는 돌지 않아야 하므로 import.meta.url로 가리지 않는다.
declare const WORKSPACE_PACK_MAIN:boolean|undefined;
if (typeof WORKSPACE_PACK_MAIN!=="undefined" || /^workspace-pack-cli\.[jt]s$/.test(basename(process.argv[1]??""))) void main();
