// #6704. 작업 폴더를 담고 되살리는 시험의 세상. 진짜 git 저장소와 로컬 HTTP 서버를 쓰고, 컴퓨터 두 대는 공유 클론과 작업 폴더를 따로 둔 두 폴더로 흉내 낸다.
// 시험 파일만 불러온다. 시험이 파일당 시간 제한 안에 끝나도록 workspace-pack*.test.ts 넷이 나눠 쓴다.
import { after, type TestContext } from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyWorkspace, packWorkspace, WorkspacePackError, type WorkspaceManifest } from "../workspace-pack.js";
import { begun, blank, fileUnit, LOOSE, measured, repoUnit, took, vectorOf, type Held, type Said } from "../../agent-runtime/folder-versions.js";

// 이 사람의 전역 git 설정과 무시 목록이 시험 결과를 바꾸지 않게 한다.
export const HOME=mkdtempSync(join(tmpdir(),"workspace-pack-home-"));
process.env.HOME=HOME;
delete process.env.XDG_CONFIG_HOME;
writeFileSync(join(HOME,".gitconfig"),"[user]\nname = t\nemail = t@example.com\n[init]\ndefaultBranch = main\n[protocol \"file\"]\nallow = always\n[advice]\ndetachedHead = false\n");
after(()=>rmSync(HOME,{recursive:true,force:true}));
// 맥의 /usr/bin/git은 부를 때마다 진짜 git을 찾아 넘기는 껍데기다. 수천 번 부르는 시험에서는 그 값이 git보다 비싸다.
if (process.platform==="darwin") try {
  process.env.PATH=dirname(cp.execFileSync("/bin/sh",["-c","[ \"$(command -v git)\" = /usr/bin/git ] && xcrun -f git"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim())+":"+process.env.PATH;
} catch { /* 다른 git을 쓰면 그대로 둔다 */ }

// 파일과 프로세스 호출을 한 번 감싸 둔다. 시험은 자기 폴더의 호출만 엿보거나, 건너뛰거나, 끊는다.
export type Tap=(op:string,args:any[],result?:any)=>unknown;
export const taps=new Set<Tap>();
// 엿보기 전의 것. 시험이 상태를 만들고 볼 때 쓴다.
export const {chmod,cp:copyTree,lstat,mkdir,mkdtemp,readFile,readdir,readlink,realpath,rename,rm,symlink,unlink,utimes,writeFile}=fsp;
for (const op of ["chmod","copyFile","mkdir","open","rename","rm","rmdir","unlink","writeFile"]) {
  const real=(fsp as any)[op];
  (fsp as any)[op]=async(...args:any[])=>{
    for (const tap of taps) if (await tap(op,args)==="skip") return;
    const result=await real(...args);
    for (const tap of taps) await tap(op+":after",args,result);
    return result;
  };
}
const spawn=cp.spawn;
(cp as any).spawn=(...args:any[])=>{ for (const tap of taps) tap("spawn",args); return (spawn as any)(...args); };
syncBuiltinESMExports();
export async function tapped<T>(tap:Tap,fn:()=>Promise<T>):Promise<T> {
  taps.add(tap);
  try { return await fn(); } finally { taps.delete(tap); }
}

export const sha=(data:string|Buffer)=>createHash("sha256").update(data).digest("hex");
// 시험이 만드는 저장소에는 이 컴퓨터의 시스템 설정(git-lfs가 까는 필터와 훅 등)이 걸리지 않게 한다. 옮기는 쪽은 그대로 둔다.
export function git(cwd:string,...args:string[]):Promise<string> {
  return new Promise((done,fail)=>cp.execFile("git",args,{cwd,maxBuffer:2**28,encoding:"utf8",env:{...process.env,GIT_CONFIG_NOSYSTEM:"1"}},(e,out,err)=>e ? fail(Error(args.join(" ")+"\n"+err)) : done(out)));
}
export const rev=async(cwd:string,name="HEAD")=>(await git(cwd,"rev-parse",name)).trim();
export const commit=async(repo:string,message:string)=>{ await git(repo,"add","-A"); await git(repo,"commit","-qm",message); };
export type Files=Record<string,string|Buffer|null>;
// null은 지운다.
export async function put(dir:string,files:Files):Promise<void> {
  for (const [path,data] of Object.entries(files)) {
    const file=join(dir,path);
    if (data===null) await rm(file,{recursive:true,force:true});
    else { await mkdir(dirname(file),{recursive:true}); await writeFile(file,data); }
  }
}
export const read=(...path:string[])=>readFile(join(...path),"utf8");
// 폴더 안의 모든 것. stamps면 시각까지 넣어 건드린 흔적을 찾는다. git은 이미 있는 객체를 다시 만나면 그 파일의 시각만 고치므로 객체는 내용만 본다.
export async function listing(dir:string,o:{stamps?:boolean;skip?:RegExp}={},rel=""):Promise<Record<string,string>> {
  const out:Record<string,string>={};
  for (const e of await readdir(join(dir,rel),{withFileTypes:true})) {
    const path=rel ? rel+"/"+e.name : e.name, file=join(dir,path);
    if (o.skip?.test(path)) continue;
    const st=await lstat(file,{bigint:true}), stamp=o.stamps && !path.includes(".git/objects/") ? " "+[st.mode,st.ino,st.mtimeNs,st.ctimeNs].join(" ") : "";
    if (e.isDirectory()) { out[path+"/"]="dir"+stamp; Object.assign(out,await listing(dir,o,path)); }
    else if (e.isSymbolicLink()) out[path]="link "+await readlink(file)+stamp;
    else if (e.isFile()) out[path]=((Number(st.mode)&0o100) ? "exec " : "file ")+sha(await readFile(file))+stamp;
    else out[path]="special"+stamp;
  }
  return out;
}
export const traces=(m:Machine)=>Promise.all([listing(m.root,{stamps:true}),listing(m.base,{stamps:true})]);
export const code=(want:string)=>(e:unknown)=>{ assert.ok(e instanceof WorkspacePackError,String(e)); assert.equal(e.code,want,e.message); return true; };
export const reasons=(m:WorkspaceManifest)=>m.skipped.map(s=>s.path+" "+s.reason);

export interface Machine { held:Held; dir:string; base:string; root:string; tmp:string }
export type Packed=Awaited<ReturnType<typeof packWorkspace>> & { no:number; at:string; said:Said };
export type PackOptions=Partial<Parameters<typeof packWorkspace>[1]>;
export type ApplyOptions=Partial<Parameters<typeof applyWorkspace>[2]>;
export const ALONE:ApplyOptions={baseRepo:async()=>null};
export const SEED={"a.txt":"a\n","b.txt":"b\n","dir/deep/c.txt":"c\n",".gitignore":"node_modules\n*.log\nlocal.cfg\n"};

// 저장소를 만드는 명령이 시험 본문보다 오래 걸린다. 같은 씨앗은 한 번만 만들고 그 뒤로는 파일로 복사한다.
const made=new Map<string,Promise<string>>();
function template(seed:Files):Promise<string> {
  const key=JSON.stringify(seed), build=async()=>{
    const dir=await realpath(await mkdtemp(join(HOME,"template-"))), first=join(dir,"seed");
    await git(dir,"init","-q","--bare","--template=","origin.git");
    await git(dir,"init","-q","--template=","seed"); await git(first,"remote","add","origin",join(dir,"origin.git"));
    await put(first,seed); await git(first,"add","-A","-f"); await git(first,"commit","-qm","원본"); await git(first,"push","-q","origin","HEAD:main");
    await git(dir,"clone","-q","--template=","origin.git","base");
    return dir;
  };
  if (!made.has(key)) made.set(key,build());
  return made.get(key)!;
}

export async function world(t:TestContext,seed:Files=SEED) {
  const from=await template(seed), dir=await realpath(await mkdtemp(join(tmpdir(),"workspace-pack-")));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const origin=join(dir,"origin.git"), first=join(dir,"seed"), store=join(dir,"store");
  await mkdir(store);
  let count=0;
  const bring=async(name:string,to:string,extra="")=>{
    await copyTree(join(from,name),to,{recursive:true});
    const config=join(to,name==="origin.git" ? "config" : ".git/config");
    await writeFile(config,(await readFile(config,"utf8")).replaceAll(from,dir)+extra);
  };
  await bring("origin.git",origin);
  const push=async(files:Files)=>{
    if (!existsSync(first)) await bring("seed",first);
    await put(first,files);
    await git(first,"add","-A","-f"); await git(first,"commit","-qm","원본"); await git(first,"push","-q","origin","HEAD:main");
  };
  const machine=async(name:string,core=""):Promise<Machine>=>{
    const m={held:blank(name),dir:join(dir,name),base:join(dir,name,"base"),root:join(dir,name,"root"),tmp:join(dir,name,"tmp")};
    await mkdir(m.root,{recursive:true});
    await bring("base",m.base,core && "[core]\n"+core);
    return m;
  };
  // 중앙 서버 노릇. 원본이 나중에 바뀌어도 담았던 내용을 그대로 내준다.
  const pack=async(m:Machine,o:PackOptions={}):Promise<Packed>=>{
    // 번호는 재기 시작할 때 받는다. 그 폴더가 지금까지 담아 본 것이 모두 이 판에 들어 있다.
    const no=++count; m.held=begun(m.held,no); const p=await packWorkspace(m.root,{tmp:m.tmp,...o}), {version,held}=measured(m.held,no,p.manifest); m.held=held;
    for (const [id,b] of p.blobs) await writeFile(join(store,id),await readFile(b.file));
    return {...p,no,at:held.at,said:version};
  };
  const apply=async(m:Machine,p:Packed,base:Packed|null=null,o:ApplyOptions={})=>{
    const done=await applyWorkspace(m.root,p.manifest,{tmp:m.tmp,base:base?.manifest??null,mark:{id:p.no,at:p.at,seen:p.said.seen,here:m.held.at,last:vectorOf(m.held.seen,LOOSE)[m.held.at]??0,known:true},
      blob:async id=>join(store,id),baseRepo:async()=>m.base,...o});
    const aside=done.aside.map(a=>{ const p=a.replace(/\/$/,""); return {unit:p===a ? fileUnit(p) : repoUnit(p),at:done.at?.[a]??o.aside+"/"+p}; });
    if (done.placed) m.held=took(m.held,p.said,aside,at=>existsSync(join(m.root,at)));
    return done;
  };
  // 되살린 뒤의 판이 보낸 판과 같은지까지 본다.
  const move=async(p:Packed,to:Machine,base:Packed|null=null,o:ApplyOptions={})=>{
    const done=await apply(to,p,base,o);
    assert.deepEqual([done.conflicts,done.digest],[[],p.manifest.digest]);
    return done;
  };
  const worktree=async(m:Machine,name="repo",branch="project/1")=>{
    await git(m.base,"worktree","add","-q","-b",branch,join(m.root,name),"origin/main");
    return join(m.root,name);
  };
  return {dir,origin,store,push,machine,pack,apply,move,worktree};
}

// 사람과 git의 눈에 보이는 저장소 상태. 저장소 안의 빈 폴더는 git이 모른다.
export async function view(repo:string) {
  const [status,staged,unstaged,log,branch]=await Promise.all([git(repo,"status","--porcelain","-z","--untracked-files=all"),
    git(repo,"diff","--cached","--binary"),git(repo,"diff","--binary"),git(repo,"log","--format=%H %s"),git(repo,"branch","--show-current")]);
  const files=Object.entries(await listing(repo,{skip:/^(?:\.git|local\.cfg)$/})).filter(([,v])=>v!=="dir");
  return {status,staged,unstaged,log,branch,files:Object.fromEntries(files)};
}

// 파일 밖의 사정: 원격 주소, 추적 가지와 태그, 지금 가지가 따라가는 가지. gone 아래는 받는 쪽이 구할 수 없게 만든 가지다.
export async function ties(repo:string) {
  const [status,config,refs]=await Promise.all([git(repo,"status","--porcelain","--branch"),git(repo,"config","--get-regexp","^(remote|branch)\\."),
    git(repo,"for-each-ref","--format=%(refname) %(objectname) %(symref)","refs/remotes","refs/tags")]);
  return {status,config:config.split("\n").sort(),refs:refs.split("\n").filter(l=>!l.includes("/gone/"))};
}


// 스테이지한 내용, 그 뒤의 수정, 스테이지하지 않은 삭제, 새 파일이 함께 있는 흔한 중간 상태.
export async function messy(r:string) {
  await put(r,{"a.txt":"a2\n"}); await commit(r,"올리지 않은 커밋");
  await put(r,{"b.txt":"b2\n"}); await git(r,"add","b.txt");
  await put(r,{"b.txt":"b3\n","dir/deep/c.txt":null,"새 파일.sh":"#!/bin/sh\n","local.cfg":"무시하는 설정"}); await chmod(join(r,"새 파일.sh"),0o755);
}

// 받는 쪽에 쓰는 호출을 세다가 at번째에서 끊는다. git이 쓰는 단계는 그 프로세스를 띄우기 직전에 끊는다.
// 이미 있는 폴더 만들기, 임시 파일의 권한, 팩의 곁다리 색인(.rev)은 끊겨도 앞 지점과 같은 상태라 세지 않는다.
export function cutter(m:Machine,at:number):Tap {
  let n=0;
  return (op,args)=>{
    if (op.endsWith(":after") || op==="open" || op==="chmod" || String(args[op==="rename" ? 1 : 0]).endsWith(".rev")) return;
    if (op==="spawn") {
      if (!String(args[2].cwd).startsWith(m.dir) || !/ (?:worktree add|update-ref|symbolic-ref -m)/.test(args[1].join(" "))) return;
    } else {
      const target=String(op==="rename" || op==="copyFile" ? args[1] : args[0]);
      if (!target.startsWith(m.dir) || target.startsWith(m.tmp) || (op==="rm" && !existsSync(target)) || (op==="mkdir" && existsSync(target))) return;
    }
    if (n++===at) throw Error("끊김");
  };
}


export const headers={authorization:"Bearer tok-secret-1"};
// 진짜 서버는 판에 적힌 내용이 모두 있어야 판을 받고, 그 판에 적힌 것만 내준다.
export const named=(m:unknown)=>{ const {files,repos}=m as WorkspaceManifest; return new Set([...files,...repos.flatMap(r=>[r.bundle,r.whole])].flatMap(x=>x ? [x.sha256] : [])); };
export async function central(t:TestContext) {
  const blobs=new Map<string,Buffer>(), log:string[]=[];
  const s={blobs,log,url:"",manifest:null as unknown,base:null as unknown,fault:(_req:http.IncomingMessage,_res:http.ServerResponse):boolean=>false};
  const server=http.createServer(async(req,res)=>{
    const parts:Buffer[]=[];
    try { for await (const b of req) parts.push(b as Buffer); } catch { return; }
    const body=Buffer.concat(parts), [,kind,id]=req.url!.split("?")[0].replace("/w","").split("/");
    log.push(req.method+" "+kind);
    if (s.fault(req,res)) return;
    if (req.headers.authorization!==headers.authorization) return void res.writeHead(401).end();
    const json=(v:unknown)=>void res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(v));
    if (kind==="placed" || kind==="begin") return json({ok:true});
    if (kind==="missing") return json({missing:(JSON.parse(body.toString()).sha256 as string[]).filter(x=>!blobs.has(x))});
    if (kind==="manifest") { if (req.method==="GET") return json({manifest:s.manifest,base:s.base}); const m=JSON.parse(body.toString()) as unknown; if ([...named(m)].some(x=>!blobs.has(x))) return void res.writeHead(409).end(); s.manifest=m; return json({}); }
    if (req.method==="GET") return void res.writeHead(blobs.has(id) && named(s.manifest).has(id) ? 200 : 404).end(blobs.get(id));
    // 길이를 미리 알리지 않거나 내용이 이름과 다르면 받지 않는다.
    if (Number(req.headers["content-length"])!==body.length || sha(body)!==id) return void res.writeHead(422).end();
    blobs.set(id,body); res.writeHead(204).end();
  });
  await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
  t.after(()=>{ server.closeAllConnections(); server.close(); });
  s.url="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/w";
  return s;
}
