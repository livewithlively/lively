// #6704. 진짜 git 저장소와 로컬 HTTP 서버로 확인한다. 컴퓨터 두 대는 공유 클론과 작업 폴더를 따로 둔 두 폴더로 흉내 낸다.
import { after, describe, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { applyWorkspace, fetchNeeds, manifestDigest, packWorkspace, plainOrigin, WorkspacePackError, type HashCache, type PackedRepo, type WorkspaceManifest } from "./workspace-pack.js";
import { runPackJob, sessionRepos, type PackApi } from "./workspace-pack-job.js";
import { begun, blank, fileUnit, LOOSE, measured, repoUnit, took, vectorOf, type Held, type Said } from "../agent-runtime/folder-versions.js";

// 이 사람의 전역 git 설정과 무시 목록이 시험 결과를 바꾸지 않게 한다.
const HOME=mkdtempSync(join(tmpdir(),"workspace-pack-home-"));
process.env.HOME=HOME;
delete process.env.XDG_CONFIG_HOME;
writeFileSync(join(HOME,".gitconfig"),"[user]\nname = t\nemail = t@example.com\n[init]\ndefaultBranch = main\n[protocol \"file\"]\nallow = always\n[advice]\ndetachedHead = false\n");
after(()=>rmSync(HOME,{recursive:true,force:true}));
// 맥의 /usr/bin/git은 부를 때마다 진짜 git을 찾아 넘기는 껍데기다. 수천 번 부르는 시험에서는 그 값이 git보다 비싸다.
if (process.platform==="darwin") try {
  process.env.PATH=dirname(cp.execFileSync("/bin/sh",["-c","[ \"$(command -v git)\" = /usr/bin/git ] && xcrun -f git"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim())+":"+process.env.PATH;
} catch { /* 다른 git을 쓰면 그대로 둔다 */ }

// 파일과 프로세스 호출을 한 번 감싸 둔다. 시험은 자기 폴더의 호출만 엿보거나, 건너뛰거나, 끊는다.
type Tap=(op:string,args:any[],result?:any)=>unknown;
const taps=new Set<Tap>();
const {chmod,cp:copyTree,lstat,mkdir,mkdtemp,readFile,readdir,readlink,realpath,rm,symlink,unlink,utimes,writeFile}=fsp;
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
async function tapped<T>(tap:Tap,fn:()=>Promise<T>):Promise<T> {
  taps.add(tap);
  try { return await fn(); } finally { taps.delete(tap); }
}

const sha=(data:string|Buffer)=>createHash("sha256").update(data).digest("hex");
// 시험이 만드는 저장소에는 이 컴퓨터의 시스템 설정(git-lfs가 까는 필터와 훅 등)이 걸리지 않게 한다. 옮기는 쪽은 그대로 둔다.
function git(cwd:string,...args:string[]):Promise<string> {
  return new Promise((done,fail)=>cp.execFile("git",args,{cwd,maxBuffer:2**28,encoding:"utf8",env:{...process.env,GIT_CONFIG_NOSYSTEM:"1"}},(e,out,err)=>e ? fail(Error(args.join(" ")+"\n"+err)) : done(out)));
}
const rev=async(cwd:string,name="HEAD")=>(await git(cwd,"rev-parse",name)).trim();
const commit=async(repo:string,message:string)=>{ await git(repo,"add","-A"); await git(repo,"commit","-qm",message); };
type Files=Record<string,string|Buffer|null>;
// null은 지운다.
async function put(dir:string,files:Files):Promise<void> {
  for (const [path,data] of Object.entries(files)) {
    const file=join(dir,path);
    if (data===null) await rm(file,{recursive:true,force:true});
    else { await mkdir(dirname(file),{recursive:true}); await writeFile(file,data); }
  }
}
const read=(...path:string[])=>readFile(join(...path),"utf8");
// 폴더 안의 모든 것. stamps면 시각까지 넣어 건드린 흔적을 찾는다. git은 이미 있는 객체를 다시 만나면 그 파일의 시각만 고치므로 객체는 내용만 본다.
async function listing(dir:string,o:{stamps?:boolean;skip?:RegExp}={},rel=""):Promise<Record<string,string>> {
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
const traces=(m:Machine)=>Promise.all([listing(m.root,{stamps:true}),listing(m.base,{stamps:true})]);
const code=(want:string)=>(e:unknown)=>{ assert.ok(e instanceof WorkspacePackError,String(e)); assert.equal(e.code,want,e.message); return true; };
const reasons=(m:WorkspaceManifest)=>m.skipped.map(s=>s.path+" "+s.reason);

interface Machine { held:Held; dir:string; base:string; root:string; tmp:string }
type Packed=Awaited<ReturnType<typeof packWorkspace>> & { no:number; at:string; said:Said };
type PackOptions=Partial<Parameters<typeof packWorkspace>[1]>;
type ApplyOptions=Partial<Parameters<typeof applyWorkspace>[2]>;
const ALONE:ApplyOptions={baseRepo:async()=>null};
const SEED={"a.txt":"a\n","b.txt":"b\n","dir/deep/c.txt":"c\n",".gitignore":"node_modules\n*.log\nlocal.cfg\n"};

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

async function world(t:TestContext,seed:Files=SEED) {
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
async function view(repo:string) {
  const [status,staged,unstaged,log,branch]=await Promise.all([git(repo,"status","--porcelain","-z","--untracked-files=all"),
    git(repo,"diff","--cached","--binary"),git(repo,"diff","--binary"),git(repo,"log","--format=%H %s"),git(repo,"branch","--show-current")]);
  const files=Object.entries(await listing(repo,{skip:/^(?:\.git|local\.cfg)$/})).filter(([,v])=>v!=="dir");
  return {status,staged,unstaged,log,branch,files:Object.fromEntries(files)};
}

// 파일 밖의 사정: 원격 주소, 추적 가지와 태그, 지금 가지가 따라가는 가지. gone 아래는 받는 쪽이 구할 수 없게 만든 가지다.
async function ties(repo:string) {
  const [status,config,refs]=await Promise.all([git(repo,"status","--porcelain","--branch"),git(repo,"config","--get-regexp","^(remote|branch)\\."),
    git(repo,"for-each-ref","--format=%(refname) %(objectname) %(symref)","refs/remotes","refs/tags")]);
  return {status,config:config.split("\n").sort(),refs:refs.split("\n").filter(l=>!l.includes("/gone/"))};
}

describe("작업 폴더 담기와 되살리기",{concurrency:8},()=>{

test("커밋하지 않은 변경과 올리지 않은 커밋까지 다른 컴퓨터에서 똑같이 보인다",async t=>{
  const w=await world(t,{...SEED,"both.txt":"1\n","gone.txt":"g\n","gone-staged.txt":"g\n","옛 이름.txt":"한글 이름\n".repeat(20),"run.sh":"#!/bin/sh\n",
    "to-dir":"file\n","was-dir/in.txt":"in\n","bin.dat":Buffer.from([0,255,13,10,0,1])});
  const a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a);
  await put(r,{"local.txt":"올리지 않은 커밋\n"}); await commit(r,"하나");
  await put(r,{"local.txt":"두 번째\n"}); await commit(r,"둘");
  await put(r,{"a.txt":"스테이지함\n","both.txt":"2\n"});
  await git(r,"add","a.txt","both.txt");
  await put(r,{"both.txt":"3\n","gone.txt":null,"새 파일 이름.txt":"추적 안 함\n","깊은/폴더/파일.md":"x","empty":"","bin.dat":Buffer.from([1,0,2,0]),
    "to-dir":null,"to-dir/inside.txt":"이제 폴더\n","was-dir":null,"tool.sh":"#!/bin/sh\n"});
  await put(r,{"was-dir":"이제 파일\n"});
  await git(r,"rm","-q","gone-staged.txt"); await git(r,"mv","옛 이름.txt","새 이름.txt");
  await chmod(join(r,"run.sh"),0o755); await chmod(join(r,"tool.sh"),0o755); await symlink("a.txt",join(r,"link"));
  await put(a.root,{"문서/회의 기록.md":"기록","문서/그림.png":Buffer.from([137,80]),"script":"#!/bin/sh\n"});
  await chmod(join(a.root,"script"),0o755); await mkdir(join(a.root,"빈 폴더/안쪽"),{recursive:true});

  const p=await w.pack(a), seen=await view(r);
  await w.move(p,b);
  assert.equal((await w.pack(b)).manifest.digest,p.manifest.digest);
  assert.match(seen.status,/R {2}새 이름\.txt/);
  assert.deepEqual(await view(join(b.root,"repo")),seen);
  assert.deepEqual(await listing(b.root,{skip:/^repo$/}),await listing(a.root,{skip:/^repo$/}));
  await git(b.base,"fsck","--no-dangling");
  await git(join(b.root,"repo"),"commit","-qm","이어서");
});

test("담기는 저장소·색인·가지·파일에 아무 흔적도 남기지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a);
  await put(r,{"mine.txt":"m\n"}); await commit(r,"내 커밋");
  await put(r,{"a.txt":"스테이지\n"}); await git(r,"add","a.txt"); await put(r,{"a.txt":"수정\n","new.txt":"n","b.txt":null}); await put(a.root,{"메모":"m"});
  // 색인의 시각 정보가 낡아 있어야 git이 고쳐 쓰고 싶어 한다.
  await utimes(join(r,"dir/deep/c.txt"),1000,1000);
  const status=await git(r,"--no-optional-locks","status","--porcelain"), before=await traces(a);
  const p=await w.pack(a);
  assert.ok(p.manifest.repos[0].bundle);
  assert.deepEqual(await traces(a),before);
  assert.equal(await git(r,"--no-optional-locks","status","--porcelain"),status);
  assert.deepEqual((await readdir(a.tmp)).filter(n=>!n.endsWith(".bundle")),[]);
});

test("같은 상태는 다시 담아도 같은 판이고 묶음의 바이트까지 같다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a);
  await put(r,{"mine.txt":"m\n"}); await commit(r,"내 커밋"); await put(r,{"a.txt":"수정\n","new.txt":"n"});
  const one=await w.pack(a), two=await w.pack(a);
  assert.deepEqual(two.manifest,one.manifest);
  assert.equal(manifestDigest(one.manifest),one.manifest.digest);
  // 판은 내용만 센다. 묶음, 원격 주소, 제외 목록이 달라도 같다.
  assert.equal(manifestDigest({...one.manifest,skipped:[],repos:one.manifest.repos.map(x=>({...x,origin:null,needs:[],bundle:null}))}),one.manifest.digest);
  await put(r,{"new.txt":"o"});
  assert.notEqual((await w.pack(a)).manifest.digest,one.manifest.digest);
});

test("올린 커밋은 묶지 않고 needs로만 적는다. 바뀐 것이 없으면 묶음도 없다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a), pushed=await rev(r);
  const clean=(await w.pack(a)).manifest.repos[0];
  assert.deepEqual([clean.needs,clean.bundle,clean.branch,clean.head,clean.index],[[pushed],null,"project/1",pushed,clean.work]);
  await put(r,{"more.txt":"더\n"}); await commit(r,"더");
  const ahead=(await w.pack(a)).manifest.repos[0];
  assert.deepEqual([ahead.needs,!!ahead.bundle],[[pushed],true]);
  await git(r,"push","-q","origin","HEAD");
  const done=(await w.pack(a)).manifest.repos[0];
  assert.deepEqual([done.needs,done.bundle],[[ahead.head],null]);
});

test("원격 주소는 사용자 이름과 토큰을 빼고 적고, 표기가 달라도 같은 저장소로 본다",async t=>{
  const w=await world(t), a=await w.machine("a"); await w.worktree(a);
  for (const [url,want] of [["https://me:tok@example.com/o/r.git","https://example.com/o/r.git"],["git@example.com:o/r.git","example.com:o/r.git"],["ssh://git@example.com:22/o/r","ssh://example.com:22/o/r"]]) {
    await git(a.base,"remote","set-url","origin",url);
    assert.equal((await w.pack(a)).manifest.repos[0].origin,want);
  }
  for (const url of [" git@Example.com:O/R.git ","example.com:o/r.git","example.com:/o/r","ssh://git@example.com/o/r.git/","https://me:p@ss@example.com/o/r.git//","https://example.com/o/r","HTTPS://example.com/o/R/"])
    assert.equal(plainOrigin(url),"https://example.com/o/r",url);
  for (const [url,want] of [["http://example.com/o/r.git","http://example.com/o/r"],["/srv/git/r.git","/srv/git/r"],["C:\\repos\\r","c:\\repos\\r"],["file:///srv/r.git","file:///srv/r"],["/w/r/.git","/w/r"],["",""]]) assert.equal(plainOrigin(url),want);
});

test("비밀 파일은 저장소 밖에서도 안에서도 내용이 나가지 않는다",async t=>{
  const w=await world(t,{...SEED,"certs/old.pem":"공개된 인증서\n","certs/server.key":"커밋된 키\n","conf/auth.json":"{\"v\":1}"});
  const a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a), leak=(n:number)=>"극비-"+n;
  await put(a.root,{".env":leak(1),"sub/.env.production":leak(2),"sub/auth.json":leak(3),".ssh/id_ed25519":leak(4),"x/.aws/credentials":leak(5),"tls.P12":leak(6),"sub/.env.example":"공개 견본"});
  await put(r,{".env":leak(7),"certs/server.key":leak(8),"conf/auth.json":leak(9),".claude/settings.json":leak(10),"new.pem":leak(11),".env.sample":"공개 견본 둘"});
  await git(r,"add","new.pem","conf/auth.json");
  await put(r,{"conf/auth.json":leak(12)});
  const p=await w.pack(a), probe=join(w.dir,"probe");
  await git(w.dir,"clone","-q",w.origin,"probe");
  let all="";
  for (const [id,blob] of p.blobs) {
    if (blob.file.endsWith(".bundle")) await git(probe,"bundle","unbundle",join(w.store,id));
    else all+=await readFile(blob.file,"utf8");
  }
  all+=await git(probe,"cat-file","--batch","--batch-all-objects");
  assert.doesNotMatch(all,/극비/);
  for (const text of [/공개된 인증서/,/공개 견본/,/공개 견본 둘/]) assert.match(all,text);
  const skipped=reasons(p.manifest);
  for (const path of [".env","sub/.env.production","sub/auth.json",".ssh","x/.aws","tls.P12","repo/.env","repo/certs/server.key","repo/conf/auth.json","repo/.claude","repo/new.pem"])
    assert.ok(skipped.includes(path+" secret"),path);
  assert.ok(!skipped.some(s=>s.includes("old.pem")));
  // 받는 쪽에는 커밋돼 있던 내용이 놓이고, 다시 담아도 같은 판이다.
  await w.move(p,b);
  assert.equal(await read(b.root,"repo/certs/server.key"),"커밋된 키\n");
  assert.equal(existsSync(join(b.root,"repo/new.pem")),false);
});

// 이름만으로 가르는 판정 표. 바꿀 때는 여기부터 고친다. 이미 커밋된 파일은 역사에 들어 있으므로 이 표와 상관없이 그대로 간다.
const HIDDEN=[".env",".env.local",".ENV.Production",".env-backup",".envrc",".env.example.local","prod.env","Prod.ENV",".envs/.local/.django",
  "id_rsa","id_dsa","id_ecdsa","id_ed25519","ID_RSA","id_rsa.bak","id_rsa_work","id_ed25519_sk",
  "a.pem","a.key","a.p12","a.pfx","a.jks","a.keystore","인증서.PFX",".git-credentials",".netrc","_netrc",".npmrc",".pypirc",".pgpass",".htpasswd",".Npmrc",
  ".aws/credentials",".kube/config",".Kube/Config",".docker/config.json",".ssh/known_hosts","auth.json",
  "service-account.json","service-account-prod.json","service_account.json","serviceAccountKey.json","credentials.json","gcp-credentials-2.json","My.Credentials.JSON"];
const MOVED=[".env.example",".env.sample",".env.template",".ENV.Example","prod.env.example",".envrc.example","credentials.json.example",".npmrc.example","id_rsa.example",
  "id_rsa.pub","id_ed25519.pub","id_rsa-cert.pub","my_id_rsa.txt","env","env.ts","environment.ts","app.env.ts","dotenv","a.pem.txt","a.keys","monkey","keystore","npmrc",
  ".kube/deploy.yaml","kube/config","config","config.json","credentials.ts","credentials","account.json","service.json","service-account.md"];
test("비밀 파일 판정 표대로 가른다",async t=>{
  // 대소문자만 다른 이름이 한 폴더에서 겹치지 않게 하나씩 다른 폴더에 둔다.
  const w=await world(t,{...SEED,"커밋됨/prod.env":"이미 커밋된 값\n"}), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a);
  const table=Object.fromEntries([...HIDDEN,...MOVED].map((n,i)=>["표/"+i+"/"+n,"x"])), at=(n:string)=>"표/"+[...HIDDEN,...MOVED].indexOf(n)+"/"+n;
  await put(a.root,table); await put(r,table);
  const p=await w.pack(a); await w.move(p,b);
  const secret=reasons(p.manifest).filter(s=>s.endsWith(" secret")).map(s=>s.slice(0,-7));
  for (const dir of ["","repo/"]) {
    const there=Object.keys(await listing(join(b.root,dir,"표"))).filter(n=>!n.endsWith("/")).map(n=>"표/"+n);
    assert.deepEqual(there.sort(),MOVED.map(at).sort(),dir);
    for (const n of HIDDEN) assert.ok(secret.some(s=>(dir+at(n)+"/").startsWith(s+"/")),dir+n);
  }
  assert.equal(await read(b.root,"repo/커밋됨/prod.env"),"이미 커밋된 값\n");
  // 키노트 문서는 .key로 끝나지만 열쇠가 아니다.
  await put(a.root,{"발표.key":"PK"+"x".repeat(70_000)}); const k=await w.pack(a); assert.ok(k.manifest.files.some(f=>f.path==="발표.key"));
});

test("링크·특수 파일·다시 만들 수 있는 폴더·로컬 상태는 이유를 적고 뺀다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b");
  await put(w.dir,{"outside/secret.txt":"바깥 파일"});
  await put(a.root,{"keep.txt":"k",".lively/project.json":"{}","app/node_modules/x/i.js":"1","py/.venv/x":"1","py/__pycache__/a.pyc":"1","py/a.py":"a",".DS_Store":"파인더"});
  await symlink(join(w.dir,"outside"),join(a.root,"밖으로")); await symlink(join(w.dir,"outside/secret.txt"),join(a.root,"한 파일"));
  await new Promise(done=>cp.execFile("mkfifo",[join(a.root,"pipe")],done));
  const p=await w.pack(a);
  assert.deepEqual(p.manifest.files.map(f=>f.path),["keep.txt","py/a.py"]);
  // 옮길 것이 하나도 없는 폴더(app)는 판에 넣지 않는다.
  assert.deepEqual(p.manifest.dirs,["py"]);
  assert.deepEqual(reasons(p.manifest),[".DS_Store local-state",".lively local-state","app/node_modules rebuildable","pipe special","py/.venv rebuildable","py/__pycache__ rebuildable","밖으로 link","한 파일 link"]);
  await w.move(p,b);
  assert.deepEqual(Object.keys(await listing(b.root)),["keep.txt","py/","py/a.py"]);
});

test("병합·리베이스·체리픽·되돌리기·이분 탐색 중이면 담지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a);
  await git(r,"checkout","-q","-b","other"); await put(r,{"a.txt":"저쪽\n"}); await commit(r,"저쪽");
  await git(r,"checkout","-q","project/1"); await put(r,{"a.txt":"이쪽\n"}); await commit(r,"이쪽"); await put(r,{"a.txt":"이쪽 더\n"}); await commit(r,"이쪽 더");
  const busy=async(start:string[],end:string[])=>{
    await git(r,...start).catch(()=>"");
    await assert.rejects(w.pack(a),code("git-operation"),start.join(" "));
    await git(r,...end);
  };
  await busy(["merge","other"],["merge","--abort"]);
  await busy(["rebase","other"],["rebase","--abort"]);
  await busy(["cherry-pick","other"],["cherry-pick","--abort"]);
  await busy(["revert","--no-edit","HEAD~1"],["revert","--abort"]);
  await busy(["bisect","start"],["bisect","reset"]);
  await w.pack(a);
  // 진행 표시는 없는데 합치지 못한 항목만 색인에 남은 상태.
  await git(r,"merge","other").catch(()=>""); await rm(join(await rev(r,"--absolute-git-dir"),"MERGE_HEAD"));
  await assert.rejects(w.pack(a),code("git-operation"));
});

test("윈도우나 맥에서 만들 수 없거나 한 파일로 합쳐지는 이름은 거절한다",async t=>{
  const w=await world(t), a=await w.machine("a"), plain=await w.machine("plain"), r=await w.worktree(a);
  const bad=["a\\b.txt","줄\n바꿈","con","NUL.txt","com1.txt","끝점.","끝 공백 ","dir./x"];
  for (const [m,dir,names] of [[plain,plain.root,bad],[a,r,["NUL.txt","dir./x"]]] as const) for (const name of names) {
    await put(dir,{[name]:"x"});
    await assert.rejects(w.pack(m),code("unsafe-path"),name);
    await rm(join(dir,name.split("/")[0]),{recursive:true,force:true});
  }
  // 이 디스크가 대소문자를 가리지 않아도 겹치는 이름을 만들 수 있게 색인에 직접 넣는다.
  const id=await rev(r,"HEAD:a.txt"), exact=["-c","core.precomposeunicode=false","update-index"];
  await put(r,{"한글":"x"});
  for (const name of ["A.TXT","DIR/new.txt","한글".normalize("NFD")]) {
    await git(r,...exact,"--add","--cacheinfo","100644,"+id+","+name);
    await assert.rejects(w.pack(a),code("unsafe-path"),name);
    await git(r,...exact,"--force-remove",name);
  }
  // 이미 커밋된 이름은 이쪽이 정할 수 없다. 그것 때문에 저장소 전체를 못 담으면 안 된다.
  await git(r,...exact,"--add","--cacheinfo","100644,"+id+",aux.c"); await git(r,"commit","-qm","윈도우에서 못 쓰는 이름");
  await put(r,{"aux.c":"고침\n"});
  assert.notEqual((await w.pack(a)).manifest.repos[0].work,await rev(r,"HEAD^{tree}"));
});

test("읽는 사이 바뀐 파일은 판으로 인정하지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a), file=join(a.root,"일지.txt");
  await put(a.root,{"일지.txt":"가나다라"}); await put(r,{"new.txt":"1234"});
  await w.pack(a);
  // 크기와 수정 시각까지 되돌려도 알아본다.
  let forged=0;
  await assert.rejects(tapped(async(op,[path],handle)=>{
    if (op!=="open:after" || path!==file) return;
    const real=handle.read.bind(handle);
    handle.read=async(...args:any[])=>{
      const got=await real(...args), st=await lstat(file);
      await writeFile(file,"마바사아"); await utimes(file,st.atime,st.mtime); forged++;
      return got;
    };
  },()=>w.pack(a)),code("changed-while-reading"));
  assert.equal(forged,1);
  // 담는 사이 파일, 색인, 커밋 가운데 하나만 바뀌어도 서로 다른 시점이 섞인다.
  const next=(await git(r,"commit-tree","-m","그 사이","-p","HEAD","HEAD^{tree}")).trim();
  for (const [why,change] of [["파일",()=>writeFileSync(join(r,"new.txt"),"5678")],["색인",()=>cp.execFileSync("git",["update-index","--assume-unchanged","b.txt"],{cwd:r})],["커밋",()=>cp.execFileSync("git",["update-ref","HEAD",next],{cwd:r})]] as const) {
    let done=0;
    await assert.rejects(tapped((op,args)=>{ if (op==="spawn" && !done && args[1].includes("--add") && args[2].cwd===r) { done++; change(); } },()=>w.pack(a)),code("changed-while-reading"),why);
    assert.equal(done,1);
  }
});

test("스테이지한 직후 같은 크기로 다시 고친 파일도 놓치지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a);
  // git은 크기와 초 단위 시각이 같으면 색인의 시각과 견줘 의심한다. 세 동작을 한 초 안에 넣고, 초가 지난 뒤에 담는다.
  await sleep(1010-Date.now()%1000);
  await put(r,{"a.txt":"1\n"}); await git(r,"add","a.txt"); await put(r,{"a.txt":"2\n"});
  await sleep(1010);
  const p=await w.pack(a);
  await w.move(p,b);
  assert.deepEqual([await read(b.root,"repo/a.txt"),await git(join(b.root,"repo"),"show",":a.txt")],["2\n","1\n"]);
});

test("개수와 크기 한도를 지킨다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), r=await w.worktree(a);
  await put(a.root,{"1":"12345","2":"12345","큰 파일":"1234567890"}); await put(r,{"n1":"12345","n2":"1234567890","a.txt":"1234567890"});
  const big=(m:WorkspaceManifest)=>m.skipped.filter(s=>s.reason==="too-large").map(s=>s.path), limits={fileBytes:9};
  assert.deepEqual(big((await w.pack(a,{limits:{fileBytes:10,totalBytes:Infinity}})).manifest),[]);
  const p=await w.pack(a,{limits});
  assert.deepEqual([p.manifest.files.map(f=>f.path),big(p.manifest)],[["1","2"],["repo/a.txt","repo/n2","큰 파일"]]);
  // 받는 폴더에 다른 파일이 많고 커도 되살리기를 막지 않는다. 파일 하나의 한도만 같으면 된다.
  await w.move(p,b,null,{limits:{...limits,files:1,totalBytes:1}});
  assert.equal(await read(b.root,"repo/a.txt"),"a\n");
  await w.pack(a,{limits:{files:6}});
  await assert.rejects(w.pack(a,{limits:{files:5}}),code("too-many-files"));
  await put(c.root,{"1":"12345","2":"12345"});
  await w.pack(c,{limits:{totalBytes:10}});
  await assert.rejects(w.pack(c,{limits:{totalBytes:9}}),code("too-large"));
});

test("이어받을 때 저장소도 양쪽에서 바뀌었으면 여기 것을 두고, 커밋과 고친 것이 모두 든 사본을 따로 둔다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a); await put(ra,{"local.txt":"첫 커밋\n"}); await commit(ra,"하나");
  const p1=await w.pack(a); await w.move(p1,b); const rb=join(b.root,"repo"), rx=await w.worktree(a,"없앨 것","project/2"), p1b=await w.pack(a); await w.move(p1b,b,p1);
  await put(ra,{"local.txt":"저쪽 커밋\n"}); await commit(ra,"둘"); await put(ra,{"a.txt":"저쪽에서 고치는 중\n","새것":"저쪽"}); await git(a.base,"worktree","remove","--force",rx);
  await put(rb,{"b.txt":"여기 커밋\n"}); await commit(rb,"여기서 둘"); await put(rb,{"b.txt":"여기서 고치는 중\n"}); await put(b.root,{"없앨 것/여기만":"x"});
  const p2=await w.pack(a), mine=await view(rb), before=await listing(b.root); assert.deepEqual((await w.apply(b,p2,p1b)).conflicts,["repo","없앨 것"]); assert.deepEqual(await listing(b.root),before,"사람이 고른 이동은 아무것도 바꾸지 않고 묻는다");
  const aside="이어받은 파일 2026-12-22 18.30", r=await w.apply(b,p2,p1b,{aside}); assert.deepEqual([r.conflicts,r.aside,r.kept,r.placed],[[],["repo/"],["없앨 것"],true]);
  // 커밋과 고친 것이 모두 있고, 가지 이름만 새것이다. 여기 저장소에 붙은 작업 폴더라 그 가지를 바로 병합할 수 있다.
  const twin=join(b.root,aside,"repo"), branch=r.branches!.repo!; assert.match(branch,/^project\/1-[0-9a-f]{6}$/); assert.deepEqual(await view(rb),mine); assert.deepEqual(await view(twin),{...await view(ra),branch:branch+"\n"}); assert.equal(await read(b.root,"없앨 것/여기만"),"x");
  // 안내한 대로 지우려 하면, 옮기지 않은 수정이 남아 있을 때 git이 지우지 않는다.
  await assert.rejects(git(rb,"worktree","remove",twin)); assert.ok(existsSync(join(twin,"새것")));
  assert.equal(await realpath((await git(twin,"rev-parse","--path-format=absolute","--git-common-dir")).trim()),await realpath(join(b.base,".git"))); assert.equal((await git(rb,"merge-base",branch,"HEAD")).trim(),(await git(ra,"rev-parse","HEAD~1")).trim());
  const look=()=>listing(b.root,{stamps:true,skip:/^\.lively/}), once=await look(), again=await w.apply(b,p2,p1b,{aside}); assert.deepEqual([again.aside,again.written,again.placed],[["repo/"],0,true]); assert.deepEqual(await look(),once);
});

test("한꺼번에 이어받는 세션들이 같은 것을 저마다 따로 두지 않는다. 앞서 둔 것이 앞선 내용이면 거기에 이어서 놓는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a); await put(a.root,{"글":"1"}); const p1=await w.pack(a); await w.move(p1,b); const rb=join(b.root,"repo");
  await put(ra,{"a.txt":"저쪽 하나\n"}); await commit(ra,"저쪽 하나"); await put(a.root,{"글":"저쪽 하나"}); const pA=await w.pack(a); await put(ra,{"a.txt":"저쪽 둘\n"}); await commit(ra,"저쪽 둘"); await put(ra,{"b.txt":"고치는 중\n"}); await put(a.root,{"글":"저쪽 둘"}); const pB=await w.pack(a);
  await put(rb,{"c2.txt":"여기\n"}); await commit(rb,"여기"); await put(b.root,{"글":"여기"}); const mine=await view(rb);
  const spots=(p:Packed,at:string)=>[{path:"repo",at:at+"/repo",repo:true,base:p.manifest.repos[0]!},{path:"글",at:at+"/글",repo:false,base:p.manifest.files[0]!}];
  const one=await w.apply(b,pA,p1,{aside:"따로 하나"}); assert.deepEqual([one.aside,one.at],[["repo/","글"],undefined]); const kept=await view(join(b.root,"따로 하나/repo"));
  const two=await w.apply(b,pB,p1,{aside:"따로 둘",spots:spots(pA,"따로 하나")}); assert.deepEqual([two.conflicts,two.aside,two.at,two.placed],[[],["repo/","글"],{"repo/":"따로 하나/repo","글":"따로 하나/글"},true]);
  assert.deepEqual([existsSync(join(b.root,"따로 둘")),await read(b.root,"따로 하나/글"),await read(b.root,"글")],[false,"저쪽 둘","여기"]); assert.deepEqual(await view(join(b.root,"따로 하나/repo")),{...await view(ra),branch:kept.branch}); assert.deepEqual(await view(rb),mine);
  // 사람이 따로 둔 폴더에서 다른 가지로 바꿔 쓰고 있으면 그 가지를 옮기지 않고 새로 둔다.
  const spare=join(b.root,"따로 하나/repo"), was=(await git(spare,"rev-parse","HEAD")).trim(); await git(spare,"checkout","-q","-b","사람의-가지"); const moved=await w.apply(b,pB,p1,{aside:"따로 가지",spots:spots(pB,"따로 하나")});
  assert.deepEqual([moved.at,(await git(spare,"rev-parse","사람의-가지")).trim(),existsSync(join(b.root,"따로 가지/repo"))],[{"글":"따로 하나/글"},was,true]); await git(spare,"checkout","-q",kept.branch.trim()); await git(rb,"worktree","remove","--force",join(b.root,"따로 가지/repo")); await put(b.root,{"따로 가지":null});
  // 같은 판이 또 오면 쓸 것이 없고, 저쪽에서 그 자리를 지웠다고 해도 남는다. 사람이 따로 둔 것을 고쳤으면 덮지 않고 새로 둔다.
  const base={...pB,manifest:{...pB.manifest,files:[...p1.manifest.files,{...pB.manifest.files[0]!,path:"따로 하나/글"}],repos:[...p1.manifest.repos,{...pB.manifest.repos[0]!,path:"따로 하나/repo",branch:kept.branch.trim()}]}};
  const same=await w.apply(b,pB,base,{aside:"따로 셋",spots:spots(pB,"따로 하나")}); assert.deepEqual([same.written,same.removed,same.placed,await read(b.root,"따로 하나/글"),existsSync(join(b.root,"따로 하나/repo/a.txt"))],[0,0,true,"저쪽 둘",true]);
  await put(b.root,{"따로 하나/글":"사람이 합치는 중","따로 하나/repo/a.txt":"사람이 합치는 중\n"}); const three=await w.apply(b,pB,p1,{aside:"따로 넷",spots:spots(pA,"따로 하나")});
  assert.deepEqual([three.at,three.placed,await read(b.root,"따로 하나/글"),await read(b.root,"따로 넷/글"),await read(b.root,"따로 하나/repo/a.txt"),await read(b.root,"따로 넷/repo/a.txt")],[undefined,true,"사람이 합치는 중","저쪽 둘","사람이 합치는 중\n","저쪽 둘\n"]);
});

test("이어받을 때 저장소 안의 무시하던 파일이 겹쳐도 저장소를 따로 둔다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), p1=await w.pack(a); await w.move(p1,b);
  await put(ra,{"z.log":"저쪽은 담았다"}); await git(ra,"add","-f","z.log"); await commit(ra,"무시하던 것을 담음"); await put(b.root,{"repo/z.log":"여기 기록"});
  const p2=await w.pack(a), r=await w.apply(b,p2,p1,{aside:"따로"}); assert.deepEqual([r.conflicts,r.aside,r.placed],[[],["repo/"],true]);
  assert.deepEqual([await read(b.root,"repo/z.log"),await read(b.root,"따로/repo/z.log")],["여기 기록","저쪽은 담았다"]);
});

test("너무 커졌거나 링크로 바뀌어 보내지 않은 것을 저쪽에서 지우지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), limits={fileBytes:9};
  await put(a.root,{"기록":"12345","자료/하나":"1","자료/둘":"2","지울 것":"x"}); const p1=await w.pack(a,{limits}); await w.move(p1,b,null,{limits});
  await put(a.root,{"기록":"1234567890","지울 것":null,"자료/하나":null,"자료/둘":null}); await rm(join(a.root,"자료"),{recursive:true,force:true}); await symlink(w.dir,join(a.root,"자료"));
  const p2=await w.pack(a,{limits}); assert.deepEqual(reasons(p2.manifest),["기록 too-large","자료 link"]);
  const r=await w.apply(b,p2,p1,{limits}); assert.deepEqual([r.placed,r.conflicts,r.kept],[true,[],["기록","자료/둘","자료/하나"]]);
  assert.deepEqual([await read(b.root,"기록"),await read(b.root,"자료/하나"),existsSync(join(b.root,"지울 것"))],["12345","1",false]);
});

test("하위 모듈·안에 든 다른 저장소·LFS·git에 숨긴 수정은 이유를 적고 내용은 뺀다",async t=>{
  const pointer=(s:string)=>"version https://git-lfs.github.com/spec/v1\noid sha256:"+sha(s)+"\nsize "+Buffer.byteLength(s)+"\n";
  const w=await world(t,{...SEED,".gitattributes":"*.psd filter=lfs\n*.enc filter=vault\n","same.psd":pointer("그림"),"changed.psd":pointer("그림"),"plan.enc":"암호문\n","hide.txt":"h\n","skip.txt":"s\n"});
  await w.push({"x":"1"}); await git(join(w.dir,"seed"),"submodule","add","-q",w.origin,"모듈"); await w.push({});
  const a=await w.machine("a"), b=await w.machine("b"); await git(a.base,"fetch","-q"); await git(b.base,"fetch","-q");
  const r=await w.worktree(a);
  await git(r,"submodule","update","-q","--init");
  await put(r,{"모듈/a.txt":"모듈 안의 수정","same.psd":"그림","changed.psd":"새 그림","new.psd":"새 그림","plan.enc":"풀린 내용\n","hide.txt":"숨김\n","skip.txt":"숨김\n","node_modules/x":"1","z.log":"l"});
  await git(r,"update-index","--assume-unchanged","hide.txt"); await git(r,"update-index","--skip-worktree","skip.txt");
  await git(r,"init","-q","안에 든 저장소"); await put(r,{"안에 든 저장소/f":"x"});
  await git(a.base,"config","filter.vault.clean","cat");
  const p=await w.pack(a);
  assert.deepEqual(reasons(p.manifest),["repo/changed.psd lfs","repo/hide.txt local-state","repo/new.psd lfs","repo/node_modules ignored-dir","repo/plan.enc secret",
    "repo/skip.txt local-state","repo/z.log ignored-dir","repo/모듈 submodule","repo/안에 든 저장소 submodule"]);
  assert.equal(p.manifest.repos[0].work,p.manifest.repos[0].index);
  await w.move(p,b);
  assert.equal(await read(b.root,"repo/plan.enc"),"암호문\n");
  // 무시 항목은 50개까지만 적는다.
  await put(r,Object.fromEntries(Array.from({length:60},(_,i)=>["l"+i+".log","l"])));
  assert.equal((await w.pack(a)).manifest.skipped.filter(s=>s.reason==="ignored-dir").length,50);
});

test("저장소에 적힌 명령은 담을 때도 되살릴 때도 실행하지 않는다",async t=>{
  const w=await world(t,{...SEED,".gitattributes":"*.txt filter=evil diff=evil\n"});
  const a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a), mark=join(w.dir,"실행됨"), touch="touch '"+mark+"'";
  const bait=async(m:Machine)=>{
    const hooks=join(m.dir,"hooks");
    for (const [k,v] of [["filter.evil.clean",touch+"; cat"],["filter.evil.smudge",touch+"; cat"],["filter.evil.process",touch],["filter.evil.required","true"],["diff.evil.textconv",touch+"; cat"],["core.fsmonitor",touch+"; false"],
      ["core.hooksPath",hooks],["core.alternateRefsCommand",touch+"; :"],["core.pager",touch+"; cat"],["hook.evil.command",touch],["hook.evil.event","reference-transaction"]]) await git(m.base,"config",k,v);
    await mkdir(hooks);
    for (const h of ["post-checkout","reference-transaction","post-index-change","pre-auto-gc"]) { await writeFile(join(hooks,h),"#!/bin/sh\n"+touch+"\n"); await chmod(join(hooks,h),0o755); }
    // alternateRefsCommand는 다른 저장소의 객체를 빌려 쓸 때만 돈다.
    await put(m.base,{".git/objects/info/alternates":join(w.origin,"objects")+"\n"});
  };
  await put(r,{"new.txt":"n\n","c.md":"c"}); await git(r,"add","c.md"); await git(r,"commit","-qm","내 커밋"); await put(r,{"c.md":"d"});
  await bait(a); await bait(b);
  const p=await w.pack(a);
  assert.equal(existsSync(mark),false,"담기");
  await w.move(p,b);
  assert.equal(existsSync(mark),false,"새로 만들기");
  await put(r,{"c.md":"e","a.md":"새 파일"});
  await w.move(await w.pack(a),b,p);
  assert.equal(existsSync(mark),false,"그 자리에서 바꾸기");
  await git(join(b.root,"repo"),"status").catch(()=>"");
  assert.equal(existsSync(mark),true,"미끼는 진짜여야 한다");
});

test("다른 저장소를 가리키게 고친 .git은 따라가지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a), second=await w.worktree(a,"repo2","project/2"), other=join(w.dir,"남의 저장소"), dot=join(r,".git"), real=await read(dot);
  await git(w.dir,"init","-q",other); await put(other,{"private.txt":"남의 비밀"}); await commit(other,"비공개");
  await w.pack(a);
  await put(a.root,{"가짜/HEAD":"ref: refs/heads/main\n","가짜/commondir":join(other,".git")+"\n","가짜/gitdir":dot+"\n"});
  const forge:Record<string,()=>Promise<unknown>>={
    "남의 .git 폴더":()=>writeFile(dot,"gitdir: "+join(other,".git")+"\n"),
    "링크":()=>symlink(join(other,".git"),dot),
    "commondir":()=>put(dot,{"HEAD":"ref: refs/heads/main\n","commondir":join(other,".git")+"\n","refs/x":"","objects/x":""}),
    "꾸민 관리 폴더":()=>writeFile(dot,"gitdir: "+join(a.root,"가짜")+"\n"),
    // 두 워크트리의 등록이 섞인 사고 상태.
    "섞인 등록":async()=>writeFile(dot,await read(second,".git")),
  };
  for (const [why,change] of Object.entries(forge)) {
    await rm(dot,{recursive:true}); await change();
    assert.match(await rev(r),/^[0-9a-f]{40}$/,why+": git은 따라간다");
    await assert.rejects(w.pack(a),code("git-failed"),why);
  }
  await rm(dot,{recursive:true}); await writeFile(dot,real);
  await w.pack(a);
});

test("캐시가 있으면 바뀐 파일만 다시 읽는다",async t=>{
  const w=await world(t), a=await w.machine("a"), cache:HashCache=new Map(), file=join(a.root,"d1/f1");
  await put(a.root,Object.fromEntries(Array.from({length:40},(_,i)=>["d"+i%4+"/f"+i,"내용"+i]))); await utimes(file,1000,1000);
  let opened:string[]=[];
  const count=()=>{ opened=[]; return tapped((op,[path])=>{ if (op==="open" && String(path).startsWith(a.root)) opened.push(path); },()=>packWorkspace(a.root,{tmp:a.tmp,cache})); };
  const one=await count();
  assert.equal(opened.length,40);
  const two=await count();
  assert.deepEqual([opened,two.manifest],[[],one.manifest]);
  // 크기와 수정 시각이 같아도 다시 쓴 파일은 다시 읽는다.
  await writeFile(file,"내용9"); await utimes(file,1000,1000); await unlink(join(a.root,"d2/f2"));
  const three=await count();
  assert.deepEqual(opened,[file]);
  assert.equal(three.manifest.files.find(f=>f.path==="d1/f1")?.sha256,sha("내용9"));
  assert.equal(cache.size,39);
});

test("다른 세션이 주인인 저장소는 빼고 이유를 적는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), gitDir=join(w.dir,"admin"), owner=join(gitDir,"lively-owner.json");
  for (const [text,cwd,want] of [["{\"session\":\"s-1\"}","",true],["{\"session\":\"s-2\"}","",false],["{\"session\":\"s-2\"}","repo",true],["{\"session\":\"s-2\"}","repo/dir/deep",true],["{\"session\":\"s-2\"}","repo-2",false],
    [null,"",true],["{\"session\":null,\"project_id\":1}","",true],["{ 쓰다 만","",true],["null","",true]] as const) {
    await put(gitDir,{"lively-owner.json":text});
    assert.equal(await sessionRepos("s-1",cwd)({path:"repo",gitDir}),want,existsSync(owner)+" "+text+" "+cwd);
  }
  await w.worktree(a,"mine","b/mine");
  // 남의 저장소는 열어 보지도 않는다. 병합 중이어도 이쪽 담기를 막지 않는다.
  await put(await rev(await w.worktree(a,"group/theirs","b/theirs"),"--absolute-git-dir"),{"lively-owner.json":"{\"session\":\"s-2\"}","MERGE_HEAD":"x"});
  const p=await w.pack(a,{include:sessionRepos("s-1","")});
  assert.deepEqual([p.manifest.repos.map(r=>r.path),reasons(p.manifest),p.manifest.dirs],[["mine"],["group/theirs other-session"],[]]);
  // 받는 쪽에 있는 남의 저장소는 건드리지도, 판에 넣지도 않는다.
  const theirs=await w.worktree(b,"theirs","b/x"); await put(theirs,{"작업":"남의 것"});
  const before=await listing(theirs,{stamps:true});
  await w.move(p,b);
  assert.deepEqual(await listing(theirs,{stamps:true}),before);
});

test("충돌이 하나라도 있으면 아무것도 쓰지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a), rb=join(b.root,"repo");
  await put(a.root,{"같음":"1","바뀜":"1","지움":"1","지움2":"1"}); await put(r,{"n.txt":"1"});
  const base=await w.pack(a); await w.move(base,b);
  await put(a.root,{"바뀜":"2","지움":null,"지움2":null,"새 파일":"n","새 폴더/파일":"n"}); await put(r,{"n.txt":"2","m.txt":"m"}); await commit(r,"내 커밋");
  const next=await w.pack(a);
  const refuse=async(want:string[])=>{
    const before=await traces(b), got=await w.apply(b,next,base);
    assert.deepEqual([got.conflicts,got.written,got.removed],[want,0,0]);
    assert.deepEqual(await traces(b),before);
  };
  const edit=async(files:Files,want:string[],undo:Files)=>{ await put(b.root,files); await refuse(want); await put(b.root,undo); };
  await edit({"바뀜":"여기서 고침","지움":"여기서 고침","새 파일":"다른 내용"},["바뀜","새 파일","지움"],{"바뀜":"1","지움":"1","새 파일":null});
  await edit({"새 폴더":"파일이다","repo/n.txt":"여기서 고침"},["repo","새 폴더"],{"새 폴더":null,"repo/n.txt":"1"});
  await edit({"새 파일/안에":"폴더다","repo/b.txt":null},["repo","새 파일"],{"새 파일":null,"repo/b.txt":"b\n"});
  await edit({"repo/내 파일":"여기서 만듦"},["repo"],{"repo/내 파일":null});
  await git(rb,"add","n.txt"); await refuse(["repo"]); await git(rb,"reset","-q");
  // 이름만 같은 링크를 따라가 바깥에 쓰지 않는다.
  await mkdir(join(w.dir,"바깥")); await symlink(join(w.dir,"바깥"),join(b.root,"새 폴더"));
  await git(rb,"commit","-q","--allow-empty","-m","여기서 커밋"); await refuse(["repo","새 폴더"]); await git(rb,"reset","-q","--soft","HEAD~1"); await rm(join(b.root,"새 폴더"));
  await w.move(next,b,base);
  // base를 모르면 다른 내용은 전부 충돌이고, 같은 내용은 그대로 둔다.
  assert.deepEqual((await w.apply(b,base,null)).conflicts,["repo","바뀜"]);
});

test("저쪽이 손대지 않은 것은 여기서 고친 채로 두고, 나머지가 모두 놓였는지 말한다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a), rb=join(b.root,"repo"), other=await w.worktree(a,"다른","project/2");
  await put(a.root,{"그대로":"1","바뀜":"1","지움":"1"}); await put(r,{"n.txt":"1"}); await put(other,{"o":"1"});
  const base=await w.pack(a); await w.move(base,b);
  await put(a.root,{"바뀜":"2","지움":null}); await put(r,{"n.txt":"2"});
  const next=await w.pack(a);
  await put(b.root,{"그대로":"여기서 고침","여기만":"x","다른/o":"여기서 고침"}); await commit(join(b.root,"다른"),"여기서 커밋");
  const done=await w.apply(b,next,base);
  assert.deepEqual([done.conflicts,done.kept,done.placed,done.digest===next.manifest.digest],[[],["그대로","다른"],true,false]);
  assert.deepEqual(await Promise.all([read(b.root,"그대로"),read(b.root,"바뀜"),read(b.root,"여기만"),read(b.root,"다른/o"),read(rb,"n.txt")]),["여기서 고침","2","x","여기서 고침","2"]);
  assert.equal(existsSync(join(b.root,"지움")),false);
  // 여기서 지운 파일은 저쪽이 손대지 않았으면 되살리지 않는다. 폴더를 통째로 비웠으면 지운 것으로 보지 않고 다시 놓는다.
  await put(a.root,{"둘":"2","셋":"3"}); const more=await w.pack(a); await w.apply(b,more,next); await put(b.root,{"둘":null});
  const again=await w.apply(b,more,more); assert.deepEqual([again.kept.includes("둘"),again.placed,existsSync(join(b.root,"둘"))],[true,true,false]);
  const many=Object.fromEntries(Array.from({length:21},(_,i)=>["여럿/"+i,String(i)])); await put(a.root,many); const full=await w.pack(a); await w.apply(b,full,more);
  await put(b.root,{...Object.fromEntries(Object.keys(many).map(k=>[k,null])),"그대로":null,"바뀜":null,"셋":null}); assert.equal((await w.apply(b,full,full)).placed,true); assert.deepEqual([await read(b.root,"둘"),await read(b.root,"셋"),await read(b.root,"여럿/3")],["2","3","3"]);
  await put(a.root,Object.fromEntries(Object.keys(many).map(k=>[k,null]))); await w.apply(b,await w.pack(a),full);
  await put(b.root,{"그대로":"여기서 고침"});
  // 받은 뒤 저쪽이 고치면 그때는 양쪽이 고친 것이다.
  await put(a.root,{"그대로":"저쪽도 고침"});
  assert.deepEqual((await w.apply(b,await w.pack(a),next)).conflicts,["그대로"]);
});

test("겹친 파일을 따로 둘 폴더를 주면 여기 것을 지키고 새 판은 거기에 둔다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a);
  await put(a.root,{"둘 다":"1","지움":"1","안 겹침":"1"}); await put(r,{"n.txt":"1"});
  const base=await w.pack(a); await w.move(base,b);
  await put(a.root,{"둘 다":"저쪽","지움":null,"안 겹침":"2","폴더/안":"저쪽","빈 폴더/x":"1"}); await put(a.root,{"빈 폴더/x":null});
  const next=await w.pack(a), here={"둘 다":"여기","지움":"여기서 고침","폴더":"파일이다","빈 폴더":"이것도 파일"};
  await put(b.root,here);
  assert.deepEqual((await w.apply(b,next,base)).conflicts,["둘 다","빈 폴더","지움","폴더"].sort());
  const done=await w.apply(b,next,base,{aside:"겹친 파일"});
  assert.deepEqual([done.conflicts,done.aside,done.kept,done.placed],[[],["둘 다","폴더/안"],["빈 폴더","지움","폴더"],true],JSON.stringify(done));
  for (const [f,text] of Object.entries(here)) assert.equal(await read(b.root,f),text,f);
  assert.deepEqual([await read(b.root,"겹친 파일/둘 다"),await read(b.root,"겹친 파일/폴더/안"),await read(b.root,"안 겹침")],["저쪽","저쪽","2"]);
  // 저장소가 겹쳐도 같은 폴더에 따로 둔다.
  await put(r,{"n.txt":"저쪽"}); await put(join(b.root,"repo"),{"n.txt":"여기"}); await put(a.root,{"안 겹침":"3"});
  const last=await w.apply(b,await w.pack(a),next,{aside:"겹친 파일"});
  assert.deepEqual([last.conflicts,last.aside.includes("repo/"),last.placed,await read(b.root,"안 겹침"),await read(b.root,"repo/n.txt"),await read(b.root,"겹친 파일/repo/n.txt")],[[],true,true,"3","여기","저쪽"]);
});

test("합의한 판과 같은 파일만 바꾸고 지운다. 여기에만 있는 파일은 둔다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b");
  await put(a.root,{"keep":"1","edit":"1","drop":"1","old/x/y":"1","Readme.md":"r","file":"1","folder/in":"1","개인/메모":"1"}); await chmod(join(a.root,"edit"),0o755);
  const base=await w.pack(a); await w.move(base,b);
  await chmod(join(b.root,"개인/메모"),0o600);
  await put(a.root,{"edit":"2","drop":null,"old":null,"Readme.md":null,"file":null,"folder":null,"개인/메모":"2"});
  await put(a.root,{"README.md":"r","file/in":"2","folder":"2"}); await chmod(join(a.root,"edit"),0o644);
  const next=await w.pack(a), kept=await lstat(join(b.root,"keep"),{bigint:true});
  await put(b.root,{"여기만":"x","old/.DS_Store":"파인더"});
  const done=await w.apply(b,next,base);
  assert.deepEqual(done.conflicts,[]);
  assert.deepEqual(await listing(b.root,{skip:/^(?:여기만|\.lively)$/}),await listing(a.root));
  assert.equal(await read(b.root,"여기만"),"x");
  assert.equal((await lstat(join(b.root,"keep"),{bigint:true})).ctimeNs,kept.ctimeNs);
  // 나만 읽게 해 둔 파일을 되살리면서 남에게 열지 않는다.
  assert.equal((await lstat(join(b.root,"개인/메모"))).mode&0o777,0o600);
  assert.notEqual(done.digest,next.manifest.digest);
  await put(b.root,{"여기만":null});
  assert.equal((await w.pack(b)).manifest.digest,next.manifest.digest);
});

// 스테이지한 내용, 그 뒤의 수정, 스테이지하지 않은 삭제, 새 파일이 함께 있는 흔한 중간 상태.
async function messy(r:string) {
  await put(r,{"a.txt":"a2\n"}); await commit(r,"올리지 않은 커밋");
  await put(r,{"b.txt":"b2\n"}); await git(r,"add","b.txt");
  await put(r,{"b.txt":"b3\n","dir/deep/c.txt":null,"새 파일.sh":"#!/bin/sh\n","local.cfg":"무시하는 설정"}); await chmod(join(r,"새 파일.sh"),0o755);
}

test("합의한 뒤 손대지 않은 워크트리는 수정이 남아 있어도 저쪽 커밋을 받는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), rb=join(b.root,"repo");
  await messy(ra);
  const p1=await w.pack(a); await w.move(p1,b);
  assert.deepEqual(await view(rb),await view(ra));
  await put(rb,{"node.txt":"x\n"}); await commit(rb,"저쪽에서 모두 커밋");
  await w.move(await w.pack(b),a,p1);
  assert.deepEqual([await rev(ra),await git(ra,"status","--porcelain"),await read(ra,"local.cfg")],[await rev(rb),"","무시하는 설정"]);
});

test("턴을 주고받으며 두 컴퓨터를 오가도 판이 같다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), rb=join(b.root,"repo");
  await put(ra,{"a.txt":"1\n","new.txt":"1\n"}); await put(a.root,{"메모":"1"});
  const p1=await w.pack(a); await w.move(p1,b);
  await commit(rb,"b의 커밋"); await put(rb,{"dir/deep/c.txt":null,"dir/other.txt":"o"}); await put(b.root,{"메모":"2"});
  const p2=await w.pack(b); await w.move(p2,a,p1);
  assert.deepEqual(await view(ra),await view(rb));
  // 커밋을 고쳐 쓰거나 가지를 바꿔도 따라간다. 옛 가지는 남는다.
  await git(ra,"commit","-qa","--amend","-m","고쳐 쓴 커밋"); await git(ra,"checkout","-q","-b","project/1-b"); await put(ra,{"b.txt":"3\n"});
  const p3=await w.pack(a); await w.move(p3,b,p2);
  assert.deepEqual(await view(rb),await view(ra));
  assert.equal(await rev(rb,"project/1"),p2.manifest.repos[0].head);
  // 바뀌지 않은 파일은 다시 쓰지 않는다.
  await put(ra,{"new.txt":"4\n"});
  const p4=await w.pack(a), stamp=async()=>(await lstat(join(rb,"a.txt"),{bigint:true})).ctimeNs, before=await stamp();
  assert.deepEqual([(await w.move(p4,b,p3)).written,await stamp()],[1,before]);
});

test("무시 파일과 비밀 파일은 그대로 두고, 덮어야 하면 충돌로 알린다",async t=>{
  const w=await world(t,{...SEED,"conf/auth.json":"{}"}), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), rb=join(b.root,"repo");
  await put(ra,{"new.txt":"1"});
  const p1=await w.pack(a); await w.move(p1,b);
  const local={"node_modules/x/i.js":"여기 것",".env":"여기 비밀","z.log":"로그","local.cfg":"여기 설정","conf/auth.json":"여기 비밀"};
  await put(rb,local); await put(b.root,{".env":"여기 비밀","node_modules/y":"여기 것"});
  await put(ra,{"new.txt":"2","dir/x":"x"}); await commit(ra,"c");
  const p2=await w.pack(a); await w.move(p2,b,p1);
  for (const [path,text] of Object.entries(local)) assert.equal(await read(rb,path),text,path);
  assert.deepEqual([await read(b.root,".env"),await read(b.root,"node_modules/y")],["여기 비밀","여기 것"]);
  // 저쪽이 같은 자리를 커밋하면 여기 파일을 덮어야 한다.
  await put(ra,{"local.cfg":"저쪽 설정","conf/auth.json":"{\"v\":2}","node_modules":"파일이 됨"}); await git(ra,"add","-A","-f"); await git(ra,"commit","-qm","d");
  const p3=await w.pack(a), before=await traces(b);
  assert.deepEqual((await w.apply(b,p3,p2)).conflicts,["repo/conf/auth.json","repo/local.cfg","repo/node_modules"]);
  assert.deepEqual(await traces(b),before);
  // 내용이 이미 같으면 막을 이유가 없다.
  await put(rb,{"local.cfg":"저쪽 설정","conf/auth.json":"{\"v\":2}","node_modules":null});
  await w.move(p3,b,p2);
});

// 받는 쪽에 쓰는 호출을 세다가 at번째에서 끊는다. git이 쓰는 단계는 그 프로세스를 띄우기 직전에 끊는다.
// 이미 있는 폴더 만들기, 임시 파일의 권한, 팩의 곁다리 색인(.rev)은 끊겨도 앞 지점과 같은 상태라 세지 않는다.
function cutter(m:Machine,at:number):Tap {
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

test("어디에서 끊겨도 같은 새 판으로 다시 부르면 끝난다",async t=>{
  const w=await world(t,{...SEED,"was-dir/in":"1","to-dir":"1"}), a=await w.machine("a"), ra=await w.worktree(a);
  await put(a.root,{"f1":"1","f2":"1","옛 폴더/f3":"1"}); await messy(ra);
  const p1=await w.pack(a);
  // 같은 두 상태를 공유 클론에 붙지 않은 일반 클론으로도 만든다. 둘째 상태의 커밋은 원격에만 있고, 추적 가지가 하나 늘었다.
  const own=await w.machine("own"), ro=join(own.root,"repo");
  await w.move(await w.pack(a,{origins:[]}),own,null,ALONE); await git(ro,"fetch","-q"); const c1=await w.pack(own);
  await put(a.root,{"f1":"2","f2":null,"옛 폴더":null,"새 폴더/f4":"2"});
  await commit(ra,"모두 커밋"); await put(ra,{"was-dir":null,"to-dir":null}); await put(ra,{"was-dir":"2","to-dir/in":"2","a.txt":"a3\n"}); await git(ra,"add","a.txt");
  const p2=await w.pack(a), whole=await w.pack(a,{origins:[]}), want=[await listing(a.root,{skip:/^repo$/}),await git(ra,"status","--porcelain","-z")];
  await w.move(whole,own,c1,ALONE); await git(ro,"push","-q","origin","HEAD:refs/heads/올림"); const c2=await w.pack(own), tied=await ties(ro);
  let points=0;
  const run=async(name:string,p:Packed,base:Packed|null,o:ApplyOptions,part:number,of:number)=>{
    const m=await w.machine(name), saved=join(w.dir,name+"-saved"), copy=(from:string,to:string)=>copyTree(from,to,{recursive:true,verbatimSymlinks:true,preserveTimestamps:true});
    if (p===c2) await git(m.base,"fetch","-q");
    if (base) { await w.move(base,m); await put(m.root,{"repo/local.cfg":"여기 설정"}); }
    await copy(m.dir,saved);
    for (let at=part;;at+=of) {
      if (await tapped(cutter(m,at),()=>w.apply(m,p,base,o)).then(()=>true,e=>{ assert.match(String(e),/끊김/); return false; })) return;
      points++;
      // 쓰기 시작했으면, 그 사이 중앙이 아는 합의가 달라졌어도 새 판이 같은 한 이어진다.
      await w.move(p,m,existsSync(join(m.root,".lively/workspace-pack.json")) ? [base,null,p][at%3] : base,o);
      assert.deepEqual([await listing(m.root,{skip:/^repo$/}),await git(join(m.root,"repo"),"status","--porcelain","-z")],want,name+" "+at);
      if (base) assert.equal(await read(m.root,"repo/local.cfg"),"여기 설정");
      if (p===c2) assert.deepEqual(await ties(join(m.root,"repo")),tied,name+" "+at);
      else if (o!==ALONE) assert.deepEqual((await readdir(join(m.base,".git/worktrees/repo"))).filter(f=>/lively|lock/.test(f)),[]);
      await rm(m.dir,{recursive:true}); await copy(saved,m.dir);
    }
  };
  // 새로 만드는 두 길은 객체·파일·색인·가지를 놓는 코드가 그 자리에서 바꿀 때와 같다. 몇 지점씩 건너뛰며 본다.
  await Promise.all([...[0,1,2].map(i=>run("in"+i,p2,p1,{},i,3)),run("new",p2,null,{},3,4),run("alone",whole,null,ALONE,1,4),run("own-in",c2,c1,{},2,4),run("own-new",c2,null,{},0,4)]);
  assert.ok(points>=45,String(points));
});

test("되살리다 끊긴 뒤 더 새 판이 와도 이어서 맞춘다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a);
  await put(a.root,{"f1":"1","f2":"1"}); await put(ra,{"a.txt":"1\n","n":"1"});
  const p1=await w.pack(a); await w.move(p1,b);
  await put(a.root,{"f1":"2","f2":"2","f3":"2"}); await put(ra,{"a.txt":"2\n","b.txt":"2\n","n":"2","dir/m":"2"});
  const p2=await w.pack(a);
  await put(a.root,{"f1":"3","f3":null}); await put(ra,{"a.txt":"3\n","dir/m":null}); await commit(ra,"c");
  const p3=await w.pack(a);
  // 저장소 파일을 다 옮기고 색인을 바꾸기 직전, 그리고 평면 파일을 하나 놓은 뒤에 끊는다.
  const cut=(where:(to:string)=>boolean,at:number)=>{ let n=0; return tapped((op,args)=>{ if (op==="rename" && where(String(args[1])) && ++n===at) throw Error("끊김"); },()=>w.apply(b,p2,p1)); };
  await assert.rejects(cut(to=>to.startsWith(b.base) && to.endsWith("index"),1),/끊김/);
  assert.equal(await read(b.root,"repo/a.txt"),"2\n");
  await assert.rejects(cut(to=>to.startsWith(join(b.root,"f")),2),/끊김/);
  await put(b.root,{"f1":"사람이 고침"});
  assert.deepEqual((await w.apply(b,p3,p1)).conflicts,["f1"]);
  await put(b.root,{"f1":"2"});
  await w.move(p3,b,p1);
  assert.equal(existsSync(join(b.root,".lively")),false);
});

test("여기에만 있는 파일 때문에 판이 달라도 지난번에 받은 파일을 이쪽 수정으로 보지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), ra=await w.worktree(a);
  await put(a.root,{"f":"1","g":"1","h":"1"}); await put(ra,{"n":"1"});
  const p1=await w.pack(a);
  // c에는 같은 내용이 이미 있어 쓸 것이 없다.
  await w.move(p1,c); await put(b.root,{"여기만":"b"}); await put(c.root,{"여기만":"c"});
  await put(a.root,{"f":"2","g":null}); await put(ra,{"n":"2","m":"2"}); await commit(ra,"c");
  const p2=await w.pack(a);
  for (const m of [b,c]) {
    const first=await w.apply(m,p1);
    assert.deepEqual([first.conflicts,first.digest===p1.manifest.digest],[[],false]);
    // 판이 달라 부른 쪽은 합의를 적지 못했다. 그래서 base가 여전히 없다.
    await put(m.root,{"h":"사람이 고침"});
    assert.deepEqual((await w.apply(m,p2)).conflicts,["h"]);
    await put(m.root,{"h":"1"});
    assert.deepEqual((await w.apply(m,p2)).conflicts,[]);
    assert.deepEqual([await read(m.root,"f"),existsSync(join(m.root,"g")),await rev(join(m.root,"repo")),existsSync(join(m.root,"여기만"))],["2",false,await rev(ra),true]);
    // 사람이 앞 판의 내용으로 되돌린 것은 그 사람이 고친 것이다. 놓기 전에 있던 내용이라고 덮지 않는다.
    await put(m.root,{"f":"1"}); assert.deepEqual((await w.apply(m,p2)).conflicts,["f"]); await put(m.root,{"f":"2"});
    // 같은 판을 거듭 받아도 기록이 불어나지 않는다.
    const size=async()=>(await read(m.root,".lively/workspace-pack.json")).length, again=async()=>{ await w.apply(m,p2); return size(); }; assert.equal(await again(),await again());
    await put(m.root,{"여기만":null});
    await w.move(p2,m);
    assert.equal(existsSync(join(m.root,".lively")),false);
  }
});

test("옆 세션의 더 옛 판이 늦게 와도, 방금 놓은 더 새 파일을 옛것으로 보고 덮거나 지우지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a);
  await put(a.root,{"글":"1"}); await w.move(await w.pack(a),b); await put(b.root,{"여기만":"b"});
  // 한 컴퓨터에서 두 세션이 차례로 확정했다. 그 사이 글이 바뀌고 파일이 생겼다. 끊긴 뒤 나중 판이 먼저 놓였다.
  const older=await w.pack(a); await put(a.root,{"글":"2","새것":"x"}); await put(ra,{"b.txt":"2\n"}); const newer=await w.pack(a);
  assert.equal((await w.apply(b,newer,older)).placed,true); const r=await w.apply(b,older,older); assert.deepEqual([r.conflicts,r.placed],[[],true]);
  assert.deepEqual([await read(b.root,"글"),await read(b.root,"새것"),await read(b.root,"repo/b.txt")],["2","x","2\n"]);
});

test("낡은 끊김 기록을 근거로 사람이 고친 파일을 덮지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b");
  await put(a.root,{"f1":"1","f2":"1"}); const p1=await w.pack(a); await w.move(p1,b);
  await put(a.root,{"f1":"2","f2":"2"}); const p2=await w.pack(a);
  await assert.rejects(tapped((op,args)=>{ if (op==="rename" && String(args[1]).startsWith(join(b.root,"f"))) throw Error("끊김"); },()=>w.apply(b,p2,p1)),/끊김/);
  assert.ok(existsSync(join(b.root,".lively")));
  // 그 뒤 이 컴퓨터에서 계속 일해 새 합의가 생겼다. 사람이 우연히 옛 판과 같은 내용으로 고쳤어도 새 합의와는 다르다.
  await put(b.root,{"f3":"b"}); const mine=await w.pack(b); await w.apply(a,mine,p1);
  await put(b.root,{"f2":"2"}); await put(a.root,{"f1":"1","f2":"3","f3":"b"});
  assert.deepEqual((await w.apply(b,await w.pack(a),mine)).conflicts,["f2"]);
});

test("다른 작업 폴더가 쓰는 가지나 잃을 커밋이 있는 가지는 옮기지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), held=join(w.dir,"다른 자리");
  await put(ra,{"x":"1"}); await commit(ra,"c");
  const p=await w.pack(a);
  await git(b.base,"worktree","add","-q","-b","project/1",held,"origin/main");
  const refuse=async()=>{ const before=await traces(b); assert.deepEqual((await w.apply(b,p)).conflicts,["repo"]); assert.deepEqual(await traces(b),before); };
  await refuse();
  // 폴더만 지워진 등록은 쓰는 사람이 없다. 뒤처진 가지는 앞으로 옮긴다.
  await rm(held,{recursive:true});
  await w.move(p,b);
  assert.equal(await rev(b.base,"project/1"),p.manifest.repos[0].head);
  await git(b.base,"worktree","remove","--force",join(b.root,"repo"));
  const lone=(await git(b.base,"commit-tree","-m","아직 올리지 않은 일","-p","project/1","project/1^{tree}")).trim(); await git(b.base,"update-ref","refs/heads/project/1",lone);
  await refuse();
  // 다른 가지에서 닿는 커밋이면 잃지 않는다.
  await git(b.base,"update-ref","refs/remotes/origin/saved",lone);
  await w.move(p,b);
});

test("필요한 커밋이 없으면 origin에서 한 번 받고, 그래도 없으면 멈춘다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b");
  await w.push({"later.txt":"나중"}); await git(a.base,"fetch","-q");
  const ra=await w.worktree(a); await put(ra,{"x":"0"}); await commit(ra,"올리지 않은 커밋"); await put(ra,{"x":"1"});
  const p=await w.pack(a);
  await assert.rejects(w.apply(b,p,null,ALONE),code("missing-base"));
  await assert.rejects(w.apply(b,p),code("missing-base"));
  assert.deepEqual(await listing(b.root),{});
  // 커밋은 있어도 파일 내용을 다 받지 않은 클론이면 쓰기 전에 멈춘다.
  await git(w.origin,"config","uploadpack.allowFilter","true"); await git(b.dir,"clone","-q","--filter=blob:none","--no-checkout","file://"+w.origin,"partial");
  await assert.rejects(w.apply(b,p,null,{baseRepo:async()=>join(b.dir,"partial")}),code("missing-base"));
  assert.deepEqual(await listing(b.root),{});
  let fetched=0;
  const baseRepo=async(repo:PackedRepo)=>{ await tapped((op,args)=>{ if (op==="spawn" && args[1].includes("fetch") && args[2].cwd===b.base) fetched++; },()=>fetchNeeds(b.base,repo,b.tmp)); return b.base; };
  await w.move(p,b,null,{baseRepo});
  await baseRepo(p.manifest.repos[0]);
  assert.equal(fetched,1);
  // 이미 있는 저장소에 커밋만 모자라도 같은 길로 받는다.
  await w.push({"later.txt":"더 나중"}); await git(a.base,"fetch","-q"); await commit(ra,"x"); await git(ra,"rebase","-q","origin/main");
  const q=await w.pack(a); await w.move(q,b,p,{baseRepo});
  assert.equal(fetched,2);
  // 올린 적 없는 커밋을 올린 것으로 잘못 알고 있으면 받을 길이 없다.
  await put(ra,{"x":"2"}); await commit(ra,"x"); await git(a.base,"update-ref","refs/remotes/origin/ghost",await rev(ra));
  await assert.rejects(w.apply(b,await w.pack(a),q,{baseRepo}),code("missing-base"));
  await git(b.base,"remote","set-url","origin",join(w.dir,"없는 곳"));
  await assert.rejects(fetchNeeds(b.base,{...p.manifest.repos[0],needs:["1".repeat(40)]},b.tmp),code("missing-base"));
});

test("origin이 없거나 얕은 클론이라 앞을 알 수 없으면 필요한 것을 모두 묶는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=join(a.root,"repo"), rb=join(b.root,"repo"), empty=join(b.dir,"empty");
  for (const i of ["1","2"]) await w.push({"h":i});
  // 얕아도 끝 커밋이 origin에 있으면 그 위만 묶는다.
  await git(a.root,"clone","-q","--depth","1","file://"+w.origin,"repo");
  const edge=await rev(ra); await git(ra,"checkout","-q","-b","일"); await put(ra,{"x":"1"}); await commit(ra,"c"); await put(ra,{"y":"1"});
  assert.deepEqual((await w.pack(a)).manifest.repos[0].needs,[edge]);
  await git(ra,"remote","remove","origin");
  const alone=await w.pack(a); assert.deepEqual([alone.manifest.repos[0].needs,alone.manifest.repos[0].origin],[[],null]);
  await git(b.dir,"init","-q",empty);
  await w.move(alone,b,null,{baseRepo:async()=>empty});
  assert.equal(await git(rb,"log","--format=%s"),"c\n원본\n");
  await git(empty,"fsck","--no-dangling");
  // 부모가 있는 클론에서는 역사를 자르지 않는다.
  const c=await w.machine("c"); await git(c.base,"fetch","-q");
  await w.move(alone,c);
  assert.equal(await git(join(c.root,"repo"),"log","--format=%s"),"c\n원본\n원본\n원본\n");
  assert.equal(existsSync(join(c.base,".git/shallow")),false);
});

test("받는 쪽이 모르는 origin이면 올린 커밋까지 모두 묶는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a), pushed=await rev(r);
  const seen=async(origins?:string[])=>{ const x=(await w.pack(a,{origins})).manifest.repos[0]; return [x.needs,!!x.bundle]; };
  await git(a.base,"remote","set-url","origin","git@example.com:Team/App.git");
  const known=[[pushed],false], whole=[[],true];
  assert.deepEqual([await seen(),await seen(["https://other/x","https://example.com/team/app"]),await seen(["https://other/x"]),await seen([])],[known,known,whole,whole]);
  await git(a.base,"remote","remove","origin");
  assert.deepEqual(await seen(["https://example.com/team/app"]),whole);
});

test("공유 클론이 없으면 묶음만으로 연결되지 않은 저장소를 만들고, 그 뒤로도 주고받는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), origins:string[]=[], mine=join(a.root,"로컬"), fresh=join(a.root,"fresh"), far=await w.worktree(a,"far"), thin=join(a.root,"thin");
  await w.push({"h":"1"});
  await git(a.root,"init","-q","로컬"); await put(mine,{"a":"1\n","b":"1\n"}); await commit(mine,"하나"); await git(mine,"checkout","-q","-b","일"); await put(mine,{"a":"2\n","c":"새 파일"}); await git(mine,"add","a"); await put(mine,{"a":"3\n"});
  await git(a.root,"init","-q","-b","처음","fresh"); await put(fresh,{"s":"1","u":"1"}); await git(fresh,"add","s");
  await put(far,{"x":"1"}); await commit(far,"안 올린 커밋"); await put(far,{"x":"2"});
  await git(a.root,"clone","-q","--depth","1","file://"+w.origin,"thin"); await git(thin,"checkout","-q","--detach"); await put(thin,{"x":"1"}); await commit(thin,"얕은 클론 위의 커밋");
  await git(a.base,"remote","set-url","origin","git@example.com:o/far.git");
  const p1=await w.pack(a,{origins}), there=(n:string)=>join(b.root,n);
  await w.move(p1,b,null,ALONE);
  for (const n of ["로컬","far","thin"]) assert.deepEqual(await view(there(n)),await view(join(a.root,n)),n);
  assert.equal(await git(there("fresh"),"status","--porcelain","--branch"),"## No commits yet on 처음\nA  s\n?? u\n");
  for (const n of ["로컬","far","thin","fresh"]) { assert.equal(await rev(there(n),"--absolute-git-dir"),join(there(n),".git")); await git(there(n),"fsck","--no-dangling"); }
  const remote=async(n:string)=>[await git(there(n),"config","remote.origin.url").catch(()=>""),await git(there(n),"config","remote.origin.fetch").catch(()=>"")];
  assert.deepEqual([await remote("far"),await remote("로컬")],[["git@example.com:o/far.git\n","+refs/heads/*:refs/remotes/origin/*\n"],["",""]]);
  // 저쪽에서 고쳐 돌려보내고, 이쪽에서 다시 고쳐 보낸다. 나머지 둘은 여기까지만 본다.
  for (const m of [a,b]) await put(m.root,{"fresh":null,"thin":null});
  await commit(there("로컬"),"저쪽 커밋"); await put(there("로컬"),{"b":"저쪽 수정\n"}); await put(there("far"),{"y":"저쪽"});
  const p2=await w.pack(b,{origins}); await w.move(p2,a,p1,ALONE);
  assert.equal(await git(mine,"log","--format=%s"),"저쪽 커밋\n하나\n");
  await commit(mine,"이쪽 커밋"); await put(far,{"x":"3"});
  const p3=await w.pack(a,{origins}); await w.move(p3,b,p2,ALONE);
  assert.deepEqual(await view(there("로컬")),await view(mine));
  // 연결되지 않은 저장소에는 여기에만 있는 가지나 스태시가 있을 수 있다. 저쪽에서 없애도 지우지 않는다.
  await rm(mine,{recursive:true});
  assert.deepEqual((await w.apply(b,await w.pack(a,{origins}),p3,ALONE)).conflicts,["로컬"]);
});

test("등록된 원격의 일반 클론은 받는 쪽에서도 공유 클론에 붙지 않은 저장소로 만든다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=join(a.root,"repo"), rb=join(b.root,"repo"), side="refs/remotes/origin/feature/옆";
  await w.push({"later.txt":"나중"}); await git(a.root,"clone","-q",w.origin,"repo");
  await git(ra,"checkout","-q","-b","feature/옆"); await put(ra,{"옆":"1"}); await commit(ra,"옆 가지"); await git(ra,"tag","-a","v1","-m","첫 판"); await git(ra,"tag","light"); await git(ra,"push","-q","origin","HEAD","v1","light");
  await git(ra,"checkout","-q","main"); await messy(ra);
  // 원격에서 지워진 가지 둘. 하나는 받는 쪽에 커밋이 없고, 하나는 커밋만 남고 내용이 정리됐다.
  const lost=[(await git(ra,"commit-tree","-m","없는 커밋","HEAD^{tree}")).trim(),(await git(ra,"commit-tree","-m","내용 없는 커밋",(await git(ra,"write-tree")).trim())).trim()];
  for (const [i,id] of lost.entries()) await git(ra,"update-ref","refs/remotes/origin/gone/"+i,id);
  await put(w.dir,{"commit":await git(ra,"cat-file","commit",lost[1])}); assert.equal((await git(b.base,"hash-object","-w","-t","commit",join(w.dir,"commit"))).trim(),lost[1]);
  const p=await w.pack(a);
  assert.match((await ties(ra)).status,/^## main\.\.\.origin\/main \[ahead 1\]/);
  // 공유 클론에도 필요한 커밋이 없거나, 커밋만 있고 내용은 받지 않았으면 쓰기 전에 멈춘다.
  await git(w.origin,"config","uploadpack.allowFilter","true"); await git(b.dir,"clone","-q","--filter=blob:none","--no-checkout","file://"+w.origin,"partial");
  await assert.rejects(w.apply(b,p),code("missing-base")); await assert.rejects(w.apply(b,p,null,{baseRepo:async()=>join(b.dir,"partial")}),code("missing-base"));
  assert.deepEqual(await listing(b.root),{});
  // 받는 쪽 공유 클론도 main을 쓰고 있다. 거기에는 아무 흔적도 남기지 않고, 그것이 없어져도 온전하다.
  await git(b.base,"fetch","-q"); const base=await listing(b.base,{stamps:true});
  await w.move(p,b);
  assert.deepEqual(await listing(b.base,{stamps:true}),base);
  await rm(b.base,{recursive:true});
  assert.deepEqual([await view(rb),await ties(rb),await rev(rb,"--absolute-git-dir")],[await view(ra),await ties(ra),join(rb,".git")]);
  await git(rb,"fsck","--no-dangling");
  // 저쪽에서 올리기만 했으면 파일은 그대로 두고 추적 가지만 맞춘다. 따라가는 가지가 남아 있어 인자 없이 올라간다.
  await git(rb,"push","-q"); const q=await w.pack(b); await git(a.base,"fetch","-q");
  assert.equal(q.manifest.digest,p.manifest.digest);
  assert.equal((await w.move(q,a,p)).written,0);
  assert.deepEqual(await ties(ra),await ties(rb));
  const quiet=await listing(ra,{stamps:true}); await w.move(q,a,q); assert.deepEqual(await listing(ra,{stamps:true}),quiet);
  // 저쪽에서 커밋해 올린 것은 이쪽 공유 클론에만 있다. 그 사이 여기서 따로 받아 움직인 가지와 이미 있는 태그는 두고 나머지를 맞춘다.
  await commit(rb,"저쪽에서 모두 커밋"); await git(rb,"push","-q"); await git(rb,"push","-q","-f","origin","HEAD:feature/옆"); await put(rb,{"a.txt":"저쪽 수정\n"}); await git(rb,"tag","-f","light"); await git(rb,"tag","v2");
  const n=await w.pack(b); assert.deepEqual(n.manifest.repos[0].needs,[await rev(rb)]);
  await git(a.base,"fetch","-q"); await git(ra,"update-ref",side,"HEAD~1");
  const kept=()=>Promise.all([side,"refs/tags/light"].map(name=>rev(ra,name))), mark=await kept();
  await w.move(n,a,q);
  assert.deepEqual(await view(ra),await view(rb));
  assert.deepEqual(await kept(),mark);
  const [mine,theirs]=await Promise.all([ra,rb].map(ties)), rest=(refs:string[])=>refs.filter(l=>!l.startsWith(side) && !l.startsWith("refs/tags/light "));
  assert.deepEqual({...mine,refs:rest(mine.refs)},{...theirs,refs:rest(theirs.refs)});
  await git(ra,"fsck","--no-dangling");
});

test("역사 전체는 한 번만 묶고, 그 뒤로는 바뀐 것만 묶어 차례로 푼다",async t=>{
  const w=await world(t), [a,b,c,d,e]=await Promise.all(["a","b","c","d","e"].map(n=>w.machine(n))), ra=join(a.root,"repo"), rb=join(b.root,"repo"), rd=join(d.root,"repo");
  const pack=(m:Machine,last?:Packed)=>w.pack(m,{origins:[],sent:last?.manifest.repos}), pair=(p:Packed)=>{ const {bundle,whole}=p.manifest.repos[0]; assert.ok(bundle && whole); return {bundle,whole}; };
  // 되살리며 내려받은 묶음을 돌려준다.
  const receive=async(p:Packed,from:string,m:Machine,base:Packed|null)=>{
    const asked:string[]=[]; await w.move(p,m,base,{...ALONE,blob:async id=>{ asked.push(id); return join(w.store,id); }});
    assert.deepEqual(await view(join(m.root,"repo")),await view(from)); await git(join(m.root,"repo"),"fsck","--no-dangling");
    return asked;
  };
  await git(a.root,"init","-q","repo"); await put(ra,{"큰 파일":randomBytes(50_000),"f":"1\n"}); await commit(ra,"하나");
  const p1=await pack(a), first=pair(p1);
  assert.deepEqual([first.whole.sha256,first.whole.head],[first.bundle.sha256,await rev(ra)]);
  const again=await pack(a,p1); assert.deepEqual([again.manifest,again.blobs.size],[p1.manifest,0]);
  assert.deepEqual(await receive(p1,ra,b,null),[first.whole.sha256]);
  await put(ra,{"f":"2\n"}); await commit(ra,"둘"); await put(ra,{"g":"새 파일\n"});
  const p2=await pack(a,p1), second=pair(p2), {size}=second.bundle;
  assert.deepEqual([second.whole,size<3000],[first.whole,true],String(size));
  // 전체를 이미 가진 컴퓨터는 증분만, 처음 보는 컴퓨터는 둘 다 받는다.
  assert.deepEqual(await receive(p2,ra,b,p1),[second.bundle.sha256]);
  assert.deepEqual(await receive(p2,ra,c,null),[first.whole.sha256,second.bundle.sha256]);
  // 절반까지는 증분이고 1바이트라도 넘으면 전체다.
  const forged=async(half:number)=>pair(await w.pack(a,{origins:[],sent:[{...p1.manifest.repos[0],whole:{...first.whole,size:half}}]})).whole.sha256===first.whole.sha256;
  assert.deepEqual([await forged(size*2),await forged(size*2-1)],[true,false]);
  // 되살린 컴퓨터에서 곧바로 고쳐 보내도 증분이다.
  await commit(rb,"저쪽 커밋"); const p3=await pack(b,p2); assert.deepEqual([pair(p3).whole,pair(p3).bundle.size<3000],[first.whole,true]);
  assert.deepEqual(await receive(p3,rb,a,p2),[pair(p3).bundle.sha256]);
  // 많이 늘었거나, 되돌렸거나, 역사를 고쳐 썼으면 전체를 새로 묶는다.
  const fresh=async(last:Packed)=>{ const p=await pack(a,last), {whole,bundle}=pair(p); assert.deepEqual([whole.sha256,whole.head],[bundle.sha256,await rev(ra)]); assert.notEqual(whole.sha256,pair(last).whole.sha256); return p; };
  await put(ra,{"큰 파일 2":randomBytes(50_000)}); await commit(ra,"셋"); const p4=await fresh(p3);
  await git(ra,"reset","-q","--hard","HEAD~1"); const p5=await fresh(p4);
  await git(ra,"commit","-q","--amend","-m","고쳐 쓴 커밋"); await receive(await fresh(p5),ra,b,p3);
  // 얕은 클론은 역사가 끊긴 자리까지 그대로 이어진다.
  await w.push({"큰 파일":randomBytes(50_000)}); await git(d.root,"clone","-q","--depth","1","file://"+w.origin,"repo");
  const q1=await pack(d); await put(rd,{"x":"1"}); await commit(rd,"얕은 클론 위의 커밋"); const q2=await pack(d,q1);
  assert.deepEqual([pair(q2).whole,pair(q2).bundle.size<3000],[pair(q1).whole,true]);
  await receive(q2,rd,e,null);
});

test("분리된 HEAD와 첫 커밋 전의 저장소도 옮긴다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), fresh=join(a.root,"fresh"), empty=join(b.dir,"empty");
  await git(ra,"checkout","-q","--detach"); await put(ra,{"x":"1"}); await commit(ra,"c"); await put(ra,{"x":"2"});
  await git(a.root,"init","-q","fresh"); await put(fresh,{"s":"1","u":"1"}); await git(fresh,"add","s");
  await git(b.dir,"init","-q",empty);
  const baseRepo=async(r:PackedRepo)=>r.path==="fresh" ? empty : b.base, p=await w.pack(a);
  assert.deepEqual(p.manifest.repos.map(r=>[r.path,r.branch,/^0+$/.test(r.head)]),[["fresh","main",true],["repo",null,false]]);
  // 받는 쪽 빈 저장소의 HEAD가 같은 가지를 가리키면 그 가지를 쓰는 중이다.
  assert.deepEqual((await w.apply(b,p,null,{baseRepo})).conflicts,["fresh"]);
  await git(empty,"symbolic-ref","HEAD","refs/heads/base");
  await w.move(p,b,null,{baseRepo});
  assert.deepEqual(await view(join(b.root,"repo")),await view(ra));
  assert.equal(await git(join(b.root,"fresh"),"status","--porcelain"),"A  s\n?? u\n");
  // 내용은 그대로고 가지 이름만 바꿨다.
  await git(fresh,"symbolic-ref","HEAD","refs/heads/다른-이름"); const q=await w.pack(a); await w.move(q,b,p,{baseRepo});
  assert.equal(await git(join(b.root,"fresh"),"symbolic-ref","HEAD"),"refs/heads/다른-이름\n");
  await git(fresh,"commit","-qm","첫 커밋"); await commit(ra,"분리된 채로 커밋"); await git(ra,"checkout","-q","project/1");
  await w.move(await w.pack(a),b,q,{baseRepo});
  assert.equal(await git(join(b.root,"fresh"),"log","--format=%s"),"첫 커밋\n");
});

test("줄바꿈 자동 변환 설정이 서로 달라도 같은 판이다",async t=>{
  const w=await world(t,{...SEED,"crlf.txt":"1\r\n2\r\n","unix.txt":"1\n2\n","keep.txt":"1\n"}), win=await w.machine("win","autocrlf = true\n"), mac=await w.machine("mac"), rw=await w.worktree(win), rx=join(mac.root,"repo");
  assert.equal(await read(rw,"a.txt"),"a\r\n");
  await put(rw,{"b.txt":"b\r\nb2\r\n","new.txt":"n\r\n"});
  const p1=await w.pack(win); await w.move(p1,mac);
  assert.deepEqual([await read(rx,"a.txt"),await read(rx,"b.txt"),await read(rx,"new.txt"),await read(rx,"crlf.txt")],["a\n","b\nb2\n","n\n","1\r\n2\r\n"]);
  assert.equal(await git(rx,"status","--porcelain")," M b.txt\n?? new.txt\n");
  // 변환하는 쪽에서는 CRLF로 만든 파일이 LF로 읽힌다. 그래도 되살린 판을 잃지 않는다.
  await put(rx,{"unix.txt":"1\r\n2\r\n","표.csv":"가,나\r\n","keep.txt":"1\n2\n"});
  const p2=await w.pack(mac); await w.move(p2,win,p1);
  assert.equal(await read(rw,"표.csv"),"가,나\r\n");
  assert.equal((await w.pack(win)).manifest.digest,p2.manifest.digest);
  assert.equal((await w.move(p2,win,p1)).written,0);
  await put(rw,{"keep.txt":"3\r\n"});
  await w.move(await w.pack(win),mac,p2);
  assert.deepEqual([await read(rx,"표.csv"),await read(rx,"unix.txt"),await read(rx,"keep.txt")],["가,나\r\n","1\r\n2\r\n","3\n"]);
});

test("실행 표시와 링크를 표현하지 못하는 컴퓨터를 거쳐도 잃지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), win=await w.machine("win","filemode = false\nsymlinks = false\n"), c=await w.machine("c"), ra=await w.worktree(a);
  await put(ra,{"tool.sh":"#!/bin/sh\n"}); await chmod(join(ra,"tool.sh"),0o755); await symlink("a.txt",join(ra,"link")); await put(a.root,{"run":"#!/bin/sh\n","plain":"p"}); await chmod(join(a.root,"run"),0o755);
  const p=await w.pack(a);
  // 윈도우처럼 chmod가 아무 일도 하지 않는다.
  await tapped((op,[path])=>op==="chmod" && String(path).startsWith(win.root) ? "skip" : undefined,()=>w.move(p,win));
  assert.deepEqual([(await lstat(join(win.root,"run"))).mode&0o111,(await lstat(join(win.root,"repo/link"))).isFile()],[0,true]);
  await put(win.root,{"plain":"고침","run":"#!/bin/sh\necho 1\n","repo/b.txt":"고침\n"});
  const q=await w.pack(win);
  assert.deepEqual(q.manifest.files.map(f=>[f.path,f.exec]),[["plain",false],["run",true]]);
  await w.move(q,c);
  assert.ok((await lstat(join(c.root,"repo/tool.sh"))).mode&0o100); assert.ok((await lstat(join(c.root,"run"))).mode&0o100);
  assert.equal(await readlink(join(c.root,"repo/link")),"a.txt");
});

test("저쪽에서 없앤 워크트리는 여기에만 있는 파일이 없을 때만 걷는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), rb=join(b.root,"repo"); await w.worktree(a,"other","project/2");
  await put(ra,{"x":"1"}); await commit(ra,"c");
  const p=await w.pack(a); await w.move(p,b);
  await git(a.base,"worktree","remove","--force",ra);
  const q=await w.pack(a);
  await put(rb,{"local.cfg":"여기 설정"});
  assert.deepEqual((await w.apply(b,q,p)).conflicts,["repo"]);
  assert.equal(await read(rb,"local.cfg"),"여기 설정");
  await put(rb,{"local.cfg":null,"node_modules/x":"1"});
  await w.move(q,b,p);
  assert.equal(existsSync(rb),false);
  assert.doesNotMatch(await git(b.base,"worktree","list"),/root\/repo/);
  assert.equal(await rev(b.base,"project/1"),p.manifest.repos.find(r=>r.path==="repo")!.head);
  // 다른 세션 몫이라 뺀 것은 없앤 것이 아니다.
  const m={...q.manifest,repos:[],skipped:[{path:"other",reason:"other-session" as const}]};
  assert.deepEqual((await w.apply(b,{...q,manifest:{...m,digest:manifestDigest(m)}},q)).conflicts,[]);
  assert.ok(existsSync(join(b.root,"other/a.txt")));
});

test("목록이 깨졌거나 폴더 밖을 가리키면 받지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"); await w.worktree(a); await put(a.root,{"f":"1"});
  const p=await w.pack(a), file=p.manifest.files[0], repo=p.manifest.repos[0];
  const refuse=(want:string,change:Partial<WorkspaceManifest>)=>{ const m={...p.manifest,...change}; return assert.rejects(w.apply(b,{...p,manifest:{...m,digest:manifestDigest(m)}}),code(want),JSON.stringify(change)); };
  for (const path of ["../f","/f","a/../../f","x/.git/hooks/post-checkout","x/.GIT/config",".lively/workspace-pack.json","a//b","a\\..\\b",""]) {
    await refuse("unsafe-path",{files:[{...file,path}]});
    await refuse("unsafe-path",{files:[],repos:[{...repo,path}]});
    await refuse("unsafe-path",{dirs:[path]});
  }
  await refuse("unsafe-path",{files:[{...file,path:"repo/x"}]});
  await refuse("unsafe-path",{files:[file,file]});
  for (const branch of ["../../HEAD","a..b","a.lock","a.lock/b","a b","-x","a/.b","a//b","a/","/a","a.","@{x","a~1","a:b","a\\b",""]) await refuse("unsafe-path",{repos:[{...repo,branch}]});
  const clone={refs:[],head:null,upstream:null}, whole={sha256:file.sha256,size:1,head:repo.head,commits:1}, bundle={sha256:file.sha256,size:1};
  for (const name of ["heads/main","remotes/origin/../../heads/main","remotes/up/x","remotes/origin/a\nb","tags/","tags/a.lock","HEAD"]) await refuse("corrupt-blob",{repos:[{...repo,clone:{...clone,refs:[[name,repo.head]]}}]});
  for (const bad of [{...clone,refs:[["tags/a","--all"]]},{...clone,head:"../x"},{...clone,upstream:"a b"},{refs:null}]) await refuse("corrupt-blob",{repos:[{...repo,clone:bad as PackedRepo["clone"]}]});
  for (const bad of [{...whole,sha256:"../x"},{...whole,size:-1},{...whole,head:"--all"},{...whole,commits:0.5}]) await refuse("corrupt-blob",{repos:[{...repo,bundle,whole:bad}]});
  await refuse("corrupt-blob",{repos:[{...repo,bundle:null,whole}]});
  await refuse("corrupt-blob",{repos:[{...repo,head:"--all"}]});
  await refuse("corrupt-blob",{files:[{...file,sha256:"../../etc/passwd"}]});
  await assert.rejects(w.apply(b,{...p,manifest:{...p.manifest,files:[]}}),code("corrupt-blob"));
  for (const broken of [null,{},{...p.manifest,skipped:[null]},{...p.manifest,files:[null]},{...p.manifest,repos:[{...repo,needs:null}]}]) await assert.rejects(w.apply(b,{...p,manifest:broken as WorkspaceManifest}),code("corrupt-blob"));
  assert.deepEqual(await listing(b.root),{});
});

test("처음 쓰는 자리이거나 이쪽 기록이 없고 깨져 있어도 된다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), d=await w.machine("d"), r=join(a.root,"repo");
  // 빈 작업 폴더를 아직 없는 폴더로.
  const none=await w.pack(a), away={...b,root:join(b.dir,"아직/없음")};
  await w.move(none,away);
  assert.deepEqual([none.manifest.files,none.manifest.dirs,none.manifest.repos,await listing(away.root)],[[],[],[],{}]);
  // 색인이 아직 없는 워크트리.
  await git(a.base,"worktree","add","-q","--no-checkout","-b","project/1",r); await put(a.root,{"f":"1"}); await put(c.root,{"f":"1"});
  const p=await w.pack(a); await w.move(p,b);
  assert.deepEqual(await view(join(b.root,"repo")),await view(r));
  const file=".lively/workspace-pack.json", cacheFile=join(a.dir,"hash.json");
  for (const [text,from,to] of [["{ 깨짐",c,d],["null",c,d],["[]",c,d],["5",c,d],["{\"exec\":5,\"repos\":\"x\",\"pending\":7}",c,d],["{\"exec\":[null,1,[2]]}",c,d],
    ["{\"pending\":{\"to\":\"x\",\"mark\":{\"id\":\"1\"},\"files\":[null,[1]],\"dirs\":[null],\"repos\":[null,{},{\"path\":\"repo\"}]}}",c,d],["{\"repos\":[null,{\"path\":\"repo\"},{\"path\":\"repo\",\"raw\":[null,[1]],\"modes\":[3]}]}",a,b]] as const) {
    await put(from.root,{[file]:text}); await put(to.root,{[file]:text}); await writeFile(cacheFile,text);
    const q=await w.pack(from), got=await runPackJob({op:"digest",root:from.root,tmp:from.tmp,cacheFile});
    assert.deepEqual([got.ok,got.digest],[true,q.manifest.digest],text);
    if (from===a) assert.equal(q.manifest.digest,p.manifest.digest);
    await w.move(q,to);
  }
});

// ── 서버를 거치는 경로 ──

const headers={authorization:"Bearer tok-secret-1"};
// 진짜 서버는 판에 적힌 내용이 모두 있어야 판을 받고, 그 판에 적힌 것만 내준다.
const named=(m:unknown)=>{ const {files,repos}=m as WorkspaceManifest; return new Set([...files,...repos.flatMap(r=>[r.bundle,r.whole])].flatMap(x=>x ? [x.sha256] : [])); };
async function central(t:TestContext) {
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

test("서버를 거쳐 보내고 받는다. 바뀐 것이 없으면 내용을 보내지 않는다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), r=await w.worktree(a);
  await put(a.root,{"문서.md":"문서","빈 파일":""}); await put(r,{"x":"1"}); await commit(r,"c"); await put(r,{"y":"2"});
  const push={op:"push",root:a.root,url:s.url,headers,tmp:a.tmp,cacheFile:join(a.dir,"cache/hash.json")}, one=await runPackJob(push);
  assert.equal(one.ok,true,JSON.stringify(one));
  assert.deepEqual([one.files,one.repos,one.bytesSent],[2,1,[...s.blobs.values()].reduce((n,x)=>n+x.length,0)]);
  const two=await tapped((op,[path])=>{ if (op==="open") assert.ok(!String(path).startsWith(a.root),"다시 읽음 "+path); },()=>runPackJob(push));
  assert.deepEqual([two.ok,two.bytesSent,two.digest],[true,0,one.digest]);
  s.log.length=0;
  const local=await runPackJob({op:"digest",root:a.root,tmp:a.tmp,cacheFile:push.cacheFile});
  assert.deepEqual([local.ok,local.digest,s.log],[true,one.digest,[]]);
  const pull=(m:Machine)=>({op:"pull",root:m.root,url:s.url,headers,tmp:m.tmp,repos:{repo:m.base}}), got=await runPackJob(pull(b));
  assert.deepEqual([got.ok,got.digest,got.expected],[true,one.digest,one.digest],JSON.stringify(got));
  assert.deepEqual(await view(join(b.root,"repo")),await view(r));
  // 받을 것이 없으면 블롭도 받지 않고, 이쪽 폴더를 다시 읽거나 쓰지도 않는다.
  const cached={...pull(b),cacheFile:join(b.dir,"hash.json")}; await runPackJob(cached); s.log.length=0;
  const reread=await tapped((op,[path])=>{ if (["open","writeFile","rename"].includes(op)) assert.ok(!String(path).startsWith(b.root),op+" "+path); },()=>runPackJob(cached));
  assert.deepEqual([reread.ok,s.log],[true,["GET manifest","PUT placed"]],JSON.stringify(reread));
  s.base=s.manifest; await put(r,{"y":"3"}); await runPackJob({...push,origins:[]}); await put(b.root,{"repo/y":"여기서 고침"});
  assert.deepEqual(await runPackJob(pull(b)),{ok:false,code:"conflict",conflicts:["repo"]});
  // 받는 쪽에 등록되지 않은 저장소는 묶음만으로 만든다.
  s.base=null; const whole=await runPackJob({...pull(c),repos:{}}); assert.deepEqual([whole.ok,whole.digest],[true,whole.expected],JSON.stringify(whole));
  assert.deepEqual(await view(join(c.root,"repo")),await view(r));
  // 다른 세션 몫은 담지 않는다.
  await writeFile(join(await rev(r,"--absolute-git-dir"),"lively-owner.json"),"{\"session\":\"s-2\"}");
  assert.deepEqual([(await runPackJob({...push,op:"digest",session:"s-1",cwd:""})).repos,(await runPackJob({...push,op:"digest",session:"s-1",cwd:"repo/dir"})).repos],[0,1]);
  assert.deepEqual([await readdir(a.tmp),await readdir(b.tmp)],[[],[]]);
});

test("서버에 남은 묶음 위에는 바뀐 것만 보내고, 서버가 지웠으면 전체를 다시 보낸다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), ra=join(a.root,"repo"), rb=join(b.root,"repo"), cacheFile=(m:Machine)=>join(m.dir,"cache.json");
  const job=(op:string,m:Machine)=>runPackJob({op,root:m.root,url:s.url,headers,tmp:m.tmp,cacheFile:cacheFile(m),origins:[]});
  const push=async(m:Machine)=>{ const r=await job("push",m); assert.equal(r.ok,true,JSON.stringify(r)); return Number(r.bytesSent); };
  const pull=async(m:Machine,base:unknown=null)=>{ s.base=base; s.log.length=0; const r=await job("pull",m); assert.deepEqual([r.ok,r.digest],[true,r.expected],JSON.stringify(r)); return s.log.filter(l=>l==="GET blob").length; };
  const small=(n:number)=>assert.ok(n>0 && n<3000,String(n)), large=(n:number)=>assert.ok(n>50_000,String(n));
  await git(a.root,"init","-q","repo"); await put(ra,{"큰 파일":randomBytes(50_000),"f":"1\n"}); await commit(ra,"하나");
  large(await push(a)); assert.equal(await push(a),0);
  await put(ra,{"f":"2\n"}); small(await push(a));
  // 처음 보는 컴퓨터는 전체와 증분을 받고, 받자마자 고쳐 보내도 바뀐 것만 보낸다. 돌아온 컴퓨터는 증분만 받는다.
  const agreed=s.manifest; assert.equal(await pull(b),2);
  await put(rb,{"g":"저쪽\n"}); small(await push(b)); assert.equal(await pull(a,agreed),1); assert.deepEqual(await view(ra),await view(rb));
  // 전체가 서버에 없으면 그 위에 이어 붙인 판은 아무도 풀지 못한다.
  s.blobs.delete((s.manifest as WorkspaceManifest).repos[0].whole!.sha256); await put(rb,{"g":"저쪽 2\n"}); large(await push(b));
  assert.equal(await pull(c),1); assert.deepEqual(await view(join(c.root,"repo")),await view(rb));
  // 기억이 없거나 모양이 틀렸으면 전체를 보내고, 그 다음부터 다시 바뀐 것만 보낸다. 적힌 값은 git의 인자가 되므로 옵션 모양이면 쓰지 않는다.
  const leak=join(w.dir,"옵션이 만든 파일"), saved=JSON.parse(await read(cacheFile(b))); let n=0;
  for (const repos of [undefined,5,[null],[{path:"repo"}],[{...saved.repos[0],whole:{...saved.repos[0].whole,head:"--output="+leak}}]]) {
    await writeFile(cacheFile(b),JSON.stringify({...saved,repos})); await put(rb,{"g":"기억 "+n+++"\n"}); large(await push(b));
  }
  assert.equal(existsSync(leak),false);
  await put(rb,{"g":"끝\n"}); small(await push(b));
});

test("묶음 하나가 서버의 파일 한도를 넘으면 올리기 전에 그 저장소를 알린다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"), r=await w.worktree(a,"안쪽/repo"); await put(r,{"큰 파일":randomBytes(50_000)}); await commit(r,"큰 커밋");
  const job={op:"push",root:a.root,url:s.url,headers,tmp:a.tmp}, {size}=(await w.pack(a)).manifest.repos[0].bundle!, over=await runPackJob({...job,limits:{bundleBytes:size-1}});
  assert.deepEqual([over.ok,over.code,over.path,s.log],[false,"too-large","안쪽/repo",["PUT begin"]]);
  assert.equal((await runPackJob({...job,limits:{bundleBytes:size}})).ok,true);
  // 전체를 새로 묶으면 한도를 넘지만 바뀐 것은 넘지 않으면, 절반을 넘었어도 증분으로 잇는다.
  const p=await w.pack(a,{origins:[]}), {whole}=p.manifest.repos[0]; await put(r,{"큰 파일 2":randomBytes(40_000)});
  const next=async(bundleBytes:number)=>(await w.pack(a,{origins:[],sent:p.manifest.repos,limits:{bundleBytes}})).manifest.repos[0];
  assert.notEqual((await next(100_000)).whole!.sha256,whole!.sha256);
  assert.deepEqual((await next(60_000)).whole,whole);
  await assert.rejects(next(30_000),(e:unknown)=>code("too-large")(e) && (e as WorkspacePackError).path==="안쪽/repo");
});

test("중앙 안에서는 주소 없이 함수로 바로 주고받는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), r=await w.worktree(a); await messy(r); await put(a.root,{"문서.md":"문서"});
  const blobs=new Map<string,Buffer>(), log:string[]=[]; let manifest:unknown=null, closed=0;
  const api:PackApi={
    json:async(method,at,body)=>{
      const path=at.split("?")[0]; log.push(method+" "+path);
      if (path==="/missing") return {missing:(body as {sha256:string[]}).sha256.filter(id=>!blobs.has(id))};
      if (path==="/placed" || path==="/begin") return {ok:true};
      if (method==="GET") return manifest===null ? null : {manifest,base:null};
      manifest=body; return {ok:true};
    },
    upload:async x=>{ const data=await readFile(x.file); assert.deepEqual([data.length,sha(data)],[x.size,x.sha256]); blobs.set(x.sha256,data); },
    download:async(id,file)=>{ await writeFile(file,blobs.get(id)!); },
    close:()=>{ closed++; },
  };
  const push={op:"push",root:a.root,tmp:a.tmp,api}, pull=(m:Machine)=>runPackJob({op:"pull",root:m.root,tmp:m.tmp,api,repos:{repo:m.base}});
  assert.deepEqual([(await pull(b)).code,closed],["no-manifest",1]);
  const one=await runPackJob(push), got=await pull(b);
  assert.deepEqual([one.ok,one.bytesSent,got.ok,got.digest],[true,[...blobs.values()].reduce((n,x)=>n+x.length,0),true,one.digest],JSON.stringify([one,got]));
  assert.deepEqual([log,closed],[["GET /manifest","PUT /begin","POST /missing","PUT /manifest","GET /manifest","PUT /placed"],3]);
  assert.deepEqual(await view(join(b.root,"repo")),await view(r));
  // 거절과 깨진 내용은 HTTP로 받을 때와 같은 꼴로 답한다.
  const no=await runPackJob({...push,api:{...api,json:async()=>{ throw Object.assign(Error("표가 끝났습니다"),{status:401}); }}}); assert.deepEqual([no.ok,no.code,no.status],[false,"http",401]);
  for (const id of blobs.keys()) blobs.set(id,Buffer.from("다른 내용"));
  assert.equal((await pull(c)).code,"corrupt-blob"); assert.deepEqual(await listing(c.root,{skip:/^\.lively/}),{});
  // JSON으로는 함수를 넘길 수 없다. 그때는 주소가 있어야 한다.
  assert.equal((await runPackJob({...push,api:{}})).code,"bad-request");
});

test("깨진 블롭과 이동 응답은 받지 않고, 잠깐의 실패는 다시 시도한다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"), b=await w.machine("b"); await w.worktree(a); await put(a.root,{"f":"내용"}); await put(b.root,{"g":"여기 것"});
  const push={op:"push",root:a.root,url:s.url,headers,tmp:a.tmp}, pull={op:"pull",root:b.root,url:s.url,headers,tmp:b.tmp,repos:{repo:b.base}};
  let left=2;
  s.fault=(req,res)=>{ if (req.method!=="PUT" || !req.url!.includes("/blob/") || !left) return false; if (--left) res.writeHead(503).end(); else req.socket.destroy(); return true; };
  assert.equal((await runPackJob(push)).ok,true); assert.equal(left,0);
  s.fault=(req,res)=>{ res.writeHead(302,{location:s.url+"/elsewhere"}).end(); return true; };
  s.log.length=0; const moved=await runPackJob(pull); assert.deepEqual([moved.ok,moved.code,moved.status,s.log],[false,"http",302,["GET manifest"]]);
  s.fault=()=>false;
  for (const [id,data] of [...s.blobs]) s.blobs.set(id,Buffer.concat([data.subarray(0,-1),Buffer.from("!")]));
  assert.equal((await runPackJob(pull)).code,"corrupt-blob");
  assert.equal((await runPackJob({...pull,headers:{}})).status,401);
  assert.deepEqual(Object.keys(await listing(b.root,{skip:/^\.lively/})),["g"]);
  // 라이브러리를 직접 부를 때도 쓰기 전에 내용을 확인한다.
  const p=await w.pack(a); await writeFile(join(w.store,p.manifest.files[0].sha256),"내욤");
  await assert.rejects(w.apply(b,p),code("corrupt-blob"));
  assert.deepEqual(Object.keys(await listing(b.root,{skip:/^\.lively/})),["g"]);
});

test("자리를 정해 주지 않으면 그 계정의 홈을 쓰고, 등록된 저장소는 공용 클론에서 되살린다",async t=>{
  // 게이트웨이가 그 사람의 계정이나 세션 컨테이너 안에서 돌릴 때의 모양이다.
  const w=await world(t), s=await central(t), a=await w.machine("a"), b=await w.machine("b"), home=join(w.dir,"집"), was=process.env.HOME; await w.worktree(a); await put(a.root,{"f":"내용"});
  // 이 파일의 시험은 한 프로세스에서 함께 돈다. 홈을 바꾸는 동안 다른 시험의 git이 이름을 잃지 않게 설정을 함께 둔다.
  await mkdir(home,{recursive:true}); await copyTree(join(was!,".gitconfig"),join(home,".gitconfig")); process.env.HOME=home; t.after(()=>{ process.env.HOME=was; });
  const api={url:s.url,headers}, sent=await runPackJob({op:"push",root:a.root,...api,session:"box-1",origins:[plainOrigin(w.origin)]}); assert.equal(sent.ok,true,JSON.stringify(sent)); assert.ok(existsSync(join(home,".lively","exec","pack","box-1.json")));
  const none=await runPackJob({op:"pull",root:b.root,...api,session:"box-2",clones:{repo:{name:"app",url:join(w.dir,"없는 저장소")}}}); assert.deepEqual([none.code,none.path],["repo-access","repo"]);
  await put(home,{".lively/work-roots":"# 첫 줄은 설명이다\n"+join(home,"일")+"\n"});
  const got=await runPackJob({op:"pull",root:b.root,...api,session:"box-2",clones:{repo:{name:"app",url:w.origin}}}); assert.equal(got.ok,true,JSON.stringify(got)); assert.equal(got.digest,sent.digest); assert.ok(existsSync(join(home,"일","repos","app",".git")),"워크트리 도구와 같은 자리에 받아 둔다");
});

test("실패해도 던지지 않고, 답에 토큰과 파일 내용을 싣지 않는다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"); await w.worktree(a); await put(a.root,{"f":"파일-내용"});
  const good=await runPackJob({op:"push",root:a.root,url:s.url,headers,tmp:a.tmp}), bad=await runPackJob({op:"push",root:a.root,url:"http://127.0.0.1:1/x-tok-secret-1",headers,tmp:a.tmp});
  assert.deepEqual([good.ok,bad.code],[true,"network"]); assert.doesNotMatch(JSON.stringify([good,bad]),/tok-secret|파일-내용/);
  assert.equal((await runPackJob({op:"지움",root:a.root,tmp:a.tmp})).code,"bad-request");
  assert.equal((await runPackJob({op:"digest",root:join(w.dir,"없음"),tmp:a.tmp})).ok,false);
});

});
