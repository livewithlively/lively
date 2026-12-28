// #6704. 턴이 끝난 작업 폴더를 그대로 담고 다른 컴퓨터에 되살린다. 노드 에이전트에도 묶이므로 노드 내장 모듈과 git만 쓴다.
//
// 담을 때는 사용자의 저장소에 아무것도 쓰지 않는다. 저장소마다 빈 git 폴더를 따로 만들어 사용자의 객체를 빌려 읽고, 색인은 사본으로 계산한다.
// .git/config와 .gitattributes는 격리된 에이전트도 고칠 수 있다. 거기 적힌 명령(filter, fsmonitor, 훅)을 이쪽 권한으로 돌리면
// 격리가 뚫린다. 그래서 사용자 설정을 통째로 읽지 않고 내용 비교에 필요한 값(줄바꿈, 대소문자 등)만 골라 옮긴다.
// filter.*는 이름만 읽고 전부 빈 명령으로 덮는다. filter가 걸린 파일은 git에 들어갈 모습을 알 수 없으므로 바뀌었으면 옮기지 않는다.
// 사용자의 저장소에서 직접 돌리는 쓰기는 워크트리 추가·제거와 가지 이동뿐이고, 그때도 훅은 모두 끈다.
//
// 되살릴 때는 양쪽이 마지막으로 합의한 판(base)과 같은 파일만 바꾼다. 받는 쪽만 고친 것은 그대로 둔다. 양쪽이 다르게 고친 것이 하나라도 있으면
// 아무것도 쓰지 않고 목록을 돌려준다. 따로 둘 폴더(aside)를 주면 그런 파일은 새 판을 거기에 두고 나머지를 되살린다.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants, existsSync, type BigIntStats } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, rmdir, unlink, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { sameVolume } from "../agent-runtime/file-digest.js";
import { fileUnit, LOOSE, OPEN_MAX, repoUnit, vectorOf, type Seen } from "../agent-runtime/folder-versions.js";
import { findGit } from "../util/find-git.js";
import { isGeneratedAgentsMd, sameRules } from "../v6/agents-md-rules.js";

export interface PackedFile { path:string; size:number; sha256:string; exec:boolean }
export interface Bundle { sha256:string; size:number }
export interface PackedRepo {
  path:string; branch:string|null; head:string;
  /** git 트리 번호. index는 스테이지한 상태, work는 추적하지 않는 파일까지 담은 작업 폴더 상태다. */
  index:string; work:string;
  origin:string|null;
  /** 공유 클론에 붙은 워크트리가 아니라 origin이 있는 일반 클론(.git이 폴더)이면 적는다. 받는 쪽도 따로 된 저장소로 만든다. */
  clone?:{
    /** origin의 추적 가지와 태그. 이름은 refs/ 다음부터다. */
    refs:[name:string,id:string][];
    /** origin/HEAD가 가리키는 가지와, 지금 가지가 따라가는 origin의 가지. */
    head:string|null; upstream:string|null;
  };
  /** 받는 쪽이 origin에서 직접 받을 수 있다고 보고 묶음에서 뺀 커밋. */
  needs:string[];
  /** whole이 있으면 그 뒤에 바뀐 것만 담는다. 처음 보낼 때는 둘이 같은 파일이다. */
  bundle:Bundle|null;
  /** origin에서 받을 수 없는 역사는 한 번만 보내고, 되살릴 때 bundle보다 먼저 푼다. head는 담은 역사의 끝, commits는 그 커밋 수다. */
  whole?:Bundle & { head:string; commits:number };
}
export type SkipReason = "secret"|"link"|"special"|"rebuildable"|"local-state"|"submodule"|"lfs"|"too-large"|"ignored-dir"|"other-session";
export interface Skipped { path:string; reason:SkipReason;
  /** 이 세션의 것이지만 git이 열지 못해 두고 온 저장소. 까닭은 other-session으로 적는다. 이 칸을 모르는 옛 판이 받아도 없앤 것으로 보고 지우지 않는다. */
  unreadable?:true }
export interface WorkspaceManifest { v:1; files:PackedFile[]; dirs:string[]; repos:PackedRepo[]; skipped:Skipped[]; digest:string }
/** bundleBytes는 서버가 파일 하나로 받는 크기(agent-runtime/transfer-files.ts의 BLOB_MAX)보다 크면 안 된다. */
export interface Limits { files:number; fileBytes:number; totalBytes:number; bundleBytes:number }
export type HashCache = Map<string,{ mtimeNs:string; ctimeNs:string; ino:string; size:number; sha256:string }>;
/** 저장소를 담을지 고른다. gitDir는 그 작업 폴더만의 관리 폴더다(연결된 워크트리면 <공유>/.git/worktrees/<이름>). */
export type RepoFilter = (repo:{ path:string; gitDir:string }) => boolean|Promise<boolean>;

export type WorkspacePackCode = "repo-access"|"git-operation"|"changed-while-reading"|"too-many-files"|"too-large"|"unsafe-path"|"git-failed"|"unreadable-repo"|"no-git"|"root-repo"|"missing-base"|"conflict"|"corrupt-blob";
export class WorkspacePackError extends Error {
  /** path는 묶음이 너무 크거나 받을 자격이 없는 저장소다. */
  constructor(readonly code:WorkspacePackCode, detail="", readonly path?:string) {
    super(detail ? code+": "+detail : code);
    this.name="WorkspacePackError";
  }
}
function fail(code:WorkspacePackCode, detail="", path?:string):never { throw new WorkspacePackError(code,detail,path); }

const LIMITS:Limits={files:50_000,fileBytes:200*2**20,totalBytes:2*2**30,bundleBytes:200*2**20};
const GIT_TIMEOUT=600_000;
export const LOCAL=".lively", STATE="workspace-pack.json";
const TEMP=/^\.lively-restore-[0-9a-f]{16}$/, STAGE=/^restore-[0-9a-f]{16}$/;
// 이름만으로 비밀이라고 보는 것. *는 이름 하나 안에서만 맞고 대소문자는 가리지 않는다. 폴더면 그 안을 통째로 뺀다. 판정 표는 시험에 있다.
const names=(list:string)=>new RegExp("(?:^|/)(?:"+list.replaceAll(".","\\.").replaceAll("*","[^/]*").replaceAll(" ","|")+")$","i");
const SECRET=names(".env* *.env *.pem *.key *.p12 *.pfx *.jks *.keystore id_rsa* id_dsa* id_ecdsa* id_ed25519* .git-credentials .netrc _netrc .npmrc .pypirc .pgpass .htpasswd "+
  "auth.json *credentials*.json service-account*.json service_account*.json serviceaccount*.json .kube/config .ssh .aws .gnupg .docker .config .lively .claude .codex");
const KEY_MAX=64*1024;
const HARMLESS=names("*.example .env.sample .env.template id_*.pub");
// 파일 관리자가 폴더를 여는 것만으로 만들고 고치는 파일. 옮기면 아무 일도 하지 않은 폴더가 충돌한다.
const LITTER=/^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
const REBUILDABLE=new Set(["node_modules",".venv","__pycache__"]);
const UNSAFE=/[\\\u0000-\u001f\u007f\ufffd]|[. ]$|^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]|conin\$|conout\$) *(?:\.|$)|^(?:\.git|git~\d+)$/i;
// git check-ref-format의 규칙.
const BRANCH=/^(?!.*(?:\.\.|@\{|\/\/|\/\.|\.lock(?:\/|$)))(?![./-])[^\u0000- \u007f~^:?*[\\]+(?<![./])$/;
const portableRef=(name:string)=>/^(?:remotes\/origin|tags)\//.test(name) && BRANCH.test(name) && !name.includes("\ufffd");
const ONGOING=["MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","BISECT_LOG","rebase-merge","rebase-apply","sequencer"];
const NONE:ReadonlySet<string>=new Set();
const LOCK="lively workspace restore\n";

const sha256=(data:string)=>createHash("sha256").update(data).digest("hex");
const hex=()=>randomBytes(8).toString("hex");
const order=(a:string,b:string)=>a<b ? -1 : a>b ? 1 : 0;
const byPath=<T extends {path:string}>(list:readonly T[])=>[...list].sort((a,b)=>order(a.path,b.path));
/** 폴더 cwd가 그 저장소이거나 그 안인가. */
export const within=(cwd:string,repo:string)=>cwd===repo || cwd.startsWith(repo+"/");
const fold=(name:string)=>name.normalize("NFC").toLowerCase();
const records=(out:string)=>out.split("\0").filter(Boolean);
const lines=(out:string)=>out.split("\n").filter(Boolean);
const nul=(list:readonly string[])=>list.join("\0")+"\0";
const codeOf=(e:unknown)=>String((e as NodeJS.ErrnoException|null)?.code);
const absent=(e:unknown)=>codeOf(e)==="ENOENT" || codeOf(e)==="ENOTDIR";
const stat=(path:string)=>lstat(path,{bigint:true}).catch((e:unknown)=>{ if (absent(e)) return null; throw e; });
const same=(a:BigIntStats|null,b:BigIntStats|null)=>a && b
  ? sameVolume(a,b) && a.ino===b.ino && a.mode===b.mode && a.size===b.size && a.mtimeNs===b.mtimeNs && a.ctimeNs===b.ctimeNs : a===b;

// 같은 내용이면 어느 컴퓨터에서 재도 같은 값이다. 제외 목록, 묶음, 원격 주소는 컴퓨터마다 달라서 넣지 않는다.
export function manifestDigest(m:Omit<WorkspaceManifest,"digest"|"skipped">|WorkspaceManifest):string {
  return sha256(JSON.stringify({
    dirs:[...m.dirs].sort(order),
    files:byPath(m.files).map(f=>({exec:f.exec,path:f.path,sha256:f.sha256,size:f.size})),
    repos:byPath(m.repos).map(r=>({branch:r.branch,head:r.head,index:r.index,path:r.path,work:r.work})),
  }));
}

export async function pool<T>(items:Iterable<T>,width:number,fn:(item:T)=>Promise<unknown>):Promise<void> {
  const it=items[Symbol.iterator]();
  let stop=false;
  const ends=await Promise.allSettled(Array.from({length:width},async()=>{
    for (let n=it.next();!stop && !n.done;n=it.next()) {
      try { await fn(n.value); } catch (e) { stop=true; throw e; }
    }
  }));
  for (const e of ends) if (e.status==="rejected") throw e.reason;
}

// 읽는 사이 바뀐 파일은 어느 시점의 내용인지 말할 수 없다. 앞뒤의 시각과 크기가 같을 때만 받는다.
async function hashFile(path:string,before:BigIntStats,label:string):Promise<string> {
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0)).catch((e:unknown)=>{
    if (absent(e) || codeOf(e)==="ELOOP") fail("changed-while-reading",label);
    throw e;
  });
  try {
    const hash=createHash("sha256"), size=Number(before.size), buf=Buffer.allocUnsafe(Math.min(size,2**20));
    let ok=same(before,await file.stat({bigint:true})), at=0;
    while (ok && at<size) {
      const {bytesRead}=await file.read(buf,0,Math.min(buf.length,size-at),at);
      if (!bytesRead) ok=false;
      hash.update(buf.subarray(0,bytesRead));
      at+=bytesRead;
    }
    if (!ok || !same(before,await file.stat({bigint:true})) || !same(before,await stat(path))) fail("changed-while-reading",label);
    return hash.digest("hex");
  } finally { await file.close(); }
}

// 시계 한 눈금 안에 두 번 쓰면 시각이 같다. 방금 쓴 파일은 눈금이 넘어간 뒤에 읽어야 앞뒤 비교와 캐시를 믿을 수 있다.
async function settle(stats:Iterable<BigIntStats>):Promise<void> {
  const now=Date.now();
  let wait=0;
  for (const s of stats) {
    const tick=s.ctimeNs%1_000_000_000n===0n ? 2000 : 20, age=now-Number(s.ctimeNs/1_000_000n);
    if (age<tick) wait=Math.max(wait,Math.min(tick,tick-age));
  }
  if (wait>0) await sleep(wait);
}

async function withScratch<T>(tmp:string,fn:(dir:string)=>Promise<T>):Promise<T> {
  await mkdir(tmp,{recursive:true});
  const dir=await mkdtemp(join(await realpath(tmp),"pack-"));
  try {
    await mkdir(join(dir,"hooks"));
    await writeFile(join(dir,"empty"),"");
    return await fn(dir);
  } finally { await rm(dir,{recursive:true,force:true,maxRetries:5}); }
}

// 윈도우에서는 백신이나 색인기가 방금 만든 파일을 잠시 쥔다.
async function move(from:string,to:string):Promise<void> {
  for (let i=0;;i++) {
    try { return await rename(from,to); }
    catch (e) {
      if (process.platform!=="win32" || i>=6 || !["EPERM","EACCES","EBUSY"].includes(codeOf(e))) throw e;
      await sleep(50*2**i);
    }
  }
}

// ── git 실행 ──

interface Run { cwd?:string; env?:Record<string,string|undefined>; stdin?:string; ok?:readonly number[] }
type Call=(args:readonly string[],o?:Run)=>Promise<string>;

const parentEnv=(ok:(name:string)=>boolean)=>Object.fromEntries(Object.entries(process.env).filter(([k])=>ok(k)));

let gitAt:string|null=null;
function git(args:readonly string[],o:Run):Promise<string> {
  const exe=gitAt??=findGit(), none=()=>new WorkspacePackError("no-git","이 컴퓨터에 git이 없습니다");
  if (!exe) return Promise.reject(none());
  const env={...parentEnv(k=>!/^GIT_/i.test(k)),GIT_CONFIG_NOSYSTEM:"1",GIT_TERMINAL_PROMPT:"0",GIT_OPTIONAL_LOCKS:"0",
    GIT_NO_REPLACE_OBJECTS:"1",GIT_NO_LAZY_FETCH:"1",GIT_LITERAL_PATHSPECS:"1",LC_ALL:"C",...o.env};
  return new Promise((done,reject)=>{
    const p=spawn(exe,args,{cwd:o.cwd,env,stdio:"pipe",windowsHide:true});
    // spawn의 timeout은 git을 띄우지 못했을 때 풀리지 않는다. 그러면 답을 낸 프로그램이 그 시간만큼 끝나지 않는다.
    const late=setTimeout(()=>p.kill("SIGKILL"),GIT_TIMEOUT);
    const out:Buffer[]=[];
    let err="";
    const broken=(why:string)=>{
      clearTimeout(late);
      const name=args.filter((a,i)=>a!=="-c" && args[i-1]!=="-c")[0];
      // 원격 주소에 박힌 토큰이 오류 문구에 섞여 나올 수 있다.
      reject(new WorkspacePackError("git-failed",name+": "+why.replace(/\/\/[^/@\s]+@/g,"//").trim().slice(-400)));
    };
    p.stdout.on("data",(b:Buffer)=>out.push(b));
    p.stderr.on("data",(b:Buffer)=>{ err=(err+b).slice(-4000); });
    p.stdin.on("error",()=>{ /* 입력을 다 읽지 않고 끝난 git은 종료 코드로 판단한다 */ });
    p.stdin.end(o.stdin??"");
    // 폴더는 있는데 띄우지 못했으면 이 컴퓨터에 git이 없다.
    p.on("error",e=>{ if (codeOf(e)==="ENOENT" && (!o.cwd || existsSync(o.cwd))) { clearTimeout(late); gitAt=null; reject(none()); } else broken(e.message); });
    p.on("close",code=>{
      clearTimeout(late);
      if (code!==null && (o.ok??[0]).includes(code)) done(Buffer.concat(out).toString("utf8"));
      else broken(err || "exit "+code);
    });
  });
}

interface Repo {
  dir:string; git:string; common:string; index:string; objects:string;
  /** 사용자의 객체를 빌려 쓰는 빈 git 폴더. 새 객체와 색인 사본은 모두 여기에 쓴다. */
  own:string;
  zero:string; format:string; born:boolean; head:string; tree:string; branch:string|null;
  origin:string|null; filters:ReadonlySet<string>;
  /** 사용자의 저장소에서 돌린다. 담을 때는 읽기 명령만 쓴다. */
  user:Call;
  /** own에서 돌린다. 줄바꿈 변환은 사용자의 git과 같다. */
  mine:Call;
}

const CORE="autocrlf|eol|filemode|symlinks|ignorecase|precomposeunicode|excludesfile|attributesfile|sharedrepository|sparsecheckout|sparsecheckoutcone";
const quoted=(v:string)=>'"'+v.replace(/[\\"]/g,"\\$&").replace(/\n/g,"\\n")+'"';

function publicUrl(url:string):string {
  try {
    const u=new URL(url);
    if (u.host) { u.username=""; u.password=""; u.search=""; u.hash=""; return u.href; }
  } catch { /* git@host:path 형태나 경로 */ }
  return url.replace(/^[^/@]+@(?=[^/]*:)/,"");
}

/** 받는 쪽이 아는 원격인지 견줄 때 쓰는 꼴. 같은 저장소의 ssh 주소와 https 주소를 같게 본다. */
export function plainOrigin(url:string):string {
  return url.trim().replace(/^(?:[^@/:]+@)?([^/:]{2,}):(?!\/\/)\/*/,"https://$1/").replace(/^ssh:\/\//i,"https://")
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i,"$1").replace(/(?:\/*\.git)?\/*$/i,"").toLowerCase();
}

// 연결되지 않은 새 저장소. 담을 때 뺀 ssh 사용자 이름은 어느 서비스에서나 git이다.
async function initRepo(dir:string,r:PackedRepo):Promise<string> {
  await git(["init","-q","--template=",...(r.head.length===64 ? ["--object-format=sha256"] : []),dir],{env:{GIT_DEFAULT_REF_FORMAT:"files"}});
  if (r.origin) await git(["remote","add","--","origin",r.origin.replace(/^ssh:\/\/|^(?=[^/:]{2,}:(?!\/\/))/i,"$&git@")],{cwd:dir});
  return dir;
}

// 다른 저장소의 객체를 빌려 읽게 하는 줄.
const lend=(objects:string)=>(process.platform==="win32" ? objects.replaceAll("\\","/") : objects)+"\n";

// 사본의 시각이 원본보다 늦으면, 같은 초에 다시 고친 파일을 git이 그대로라고 믿는다.
async function copyIndex(from:string,to:string):Promise<boolean> {
  const st=await stat(from);
  if (!st) return false;
  await copyFile(from,to);
  const at=Number(st.mtimeNs/1_000_000n)/1000;
  await utimes(to,at,at);
  return true;
}

async function openRepo(scratch:string,dir:string,label:string):Promise<Repo> {
  const hooks=join(scratch,"hooks"), dot=join(dir,".git"), at=await stat(dot) ? dot : dir;
  const muted:Record<string,string>={};
  const user:Call=(args,o={})=>git(["-c","core.hooksPath="+hooks,"-c","core.fsmonitor=false","-c","gc.auto=0",...args],
    {cwd:dir,...o,env:{GIT_DIR:at,...muted,...o.env}});
  const copied=["shallow","info/exclude","info/attributes","info/sparse-checkout"];
  const where=["--show-object-format","--git-dir","--git-common-dir",...["index","objects",...copied].flatMap(f=>["--git-path",f])];
  const [places,settings]=await Promise.all([
    // HEAD에 아직 커밋이 없으면 앞의 자리들만 찍고 128로 끝난다.
    user(["rev-parse",...where,"HEAD^{commit}","HEAD^{tree}","--symbolic-full-name","HEAD"],{ok:[0,128]}),
    // 줄바꿈 설정은 윈도우에서 시스템 설정에 들어 있다. 값을 읽기만 하는 이 명령에서만 시스템 설정을 함께 본다.
    user(["config","--null","--get-regexp","^(core\\.("+CORE+")|remote\\.origin\\.url|(filter|hook)\\..*)$"],{ok:[0,1,128],env:{GIT_CONFIG_NOSYSTEM:undefined}}),
  ]);
  const found=lines(places);
  const count=3+2+copied.length, born=found.length===count+3;
  if (!born && found.length!==count+1) {
    if (at===dot && !await stat(dot)) fail("changed-while-reading",label);
    // 다시 물어도 git이 저장소로 보지 않는다고 말하거나, 저장소의 뼈대가 없을 때만 열 수 없는 것이다. 같은 번호(128)로 끝나는 다른 실패는 다음에는 될 수 있다.
    const why=await user(["rev-parse","--git-dir"]).then(()=>"",(e:Error)=>e.message);
    const shut=/not a git repository|gitfile does not point to a valid repository|unknown repository extension|git repo version/.test(why) || why!=="" && at===dot && await hollow(dir);
    fail(shut ? "unreadable-repo" : "git-failed",label+": 저장소를 읽을 수 없습니다");
  }
  const format=found[0], [gitDir,common,index,objects,...extras]=found.slice(1,count).map(p=>resolve(dir,p));
  let head="0".repeat(format==="sha256"?64:40), tree="", ref:string;
  const zero=head;
  if (born) [head,tree,ref]=found.slice(count);
  else {
    ref=(await user(["symbolic-ref","--quiet","HEAD"],{ok:[0,1]})).trim() || "HEAD";
    // 가지가 있는데 위에서 커밋을 찾지 못했다. 그 커밋이 저장소에 없으면 열 수 없는 저장소다. 있으면 그사이 첫 커밋이 생긴 것이다.
    const id=(await user(["rev-parse","--verify","--quiet",ref],{ok:[0,1]})).trim();
    if (id) fail(/ missing$/.test((await user(["cat-file","--batch-check"],{stdin:id+"\n"})).trim()) ? "unreadable-repo" : "changed-while-reading",label+": HEAD가 가리키는 커밋이 없습니다");
  }

  const conf=new Map<string,string>(), names=new Set<string>(), filters=new Set<string>(), events=new Set<string>();
  for (const rec of records(settings)) {
    const cut=rec.indexOf("\n"), key=cut<0 ? rec : rec.slice(0,cut), value=cut<0 ? "true" : rec.slice(cut+1);
    const [,kind,name,field]=/^(filter|hook)\.(.*)\.(\w+)$/s.exec(key)??[];
    if (!kind) conf.set(key,value);
    else if (kind==="hook") events.add(name);
    else {
      if (/[\u0000-\u001f]/.test(name)) fail("git-failed",label+": 읽을 수 없는 filter 이름입니다");
      names.add(name);
      if (value && /^(?:clean|process)$/.test(field)) filters.add(name);
    }
  }
  // 새 git은 설정에도 훅을 적을 수 있고 core.hooksPath로는 꺼지지 않는다. 이름마다 끈다.
  for (const [i,name] of [...events].entries()) Object.assign(muted,{["GIT_CONFIG_KEY_"+i]:"hook."+name+".enabled",["GIT_CONFIG_VALUE_"+i]:"false"});
  if (events.size) muted.GIT_CONFIG_COUNT=String(events.size);

  const own=await mkdtemp(join(scratch,"git-"));
  for (const d of ["objects/info","refs/lively/cut","info"]) await mkdir(join(own,d),{recursive:true});
  await writeFile(join(own,"objects/info/alternates"),lend(objects));
  await writeFile(join(own,"HEAD"),born ? head+"\n" : "ref: "+ref+"\n");
  await writeFile(join(own,"config"),["[core]","repositoryformatversion = "+(format==="sha1"?0:1),"bare = false","safecrlf = false","splitindex = false",
    "longpaths = true","loosecompression = 0","fsmonitor = false","hookspath = "+quoted(hooks),
    ...[...conf].filter(([k])=>k.startsWith("core.")).map(([k,v])=>k.slice(5)+" = "+quoted(v)),"[gc]","auto = 0",
    ...(format==="sha1" ? [] : ["[extensions]","objectformat = "+format]),
    ...[...names].flatMap(n=>["[filter "+quoted(n)+"]","clean =","smudge =","process =","required = false"])].join("\n")+"\n");
  for (const [i,f] of copied.entries()) if (await stat(extras[i])) await copyFile(extras[i],join(own,f));

  const mine:Call=(args,o={})=>git(args,{cwd:dir,...o,env:{GIT_DIR:own,GIT_WORK_TREE:dir,GIT_CONFIG_GLOBAL:join(scratch,"empty"),...o.env}});
  const url=conf.get("remote.origin.url");
  return {dir,git:gitDir,common,index,objects,own,zero,format,born,head,tree,branch:ref.startsWith("refs/heads/") ? ref.slice(11) : null,
    origin:url ? publicUrl(url) : null,filters,user,mine};
}

// .git이 가리키는 곳에 git이 저장소로 볼 것이 없거나 읽을 권한이 없다. git이 하는 말은 판마다 달라(2.56에서 바뀌었다) 파일로도 본다.
async function hollow(dir:string):Promise<boolean> {
  try {
    const at=await gitDirOf(dir), text=(f:string)=>readFile(join(at,f),"utf8").catch((e:unknown)=>{ if (absent(e)) return ""; throw e; });
    const up=await text("commondir"), common=up ? resolve(at,up.trim()) : at;
    return !/^(?:ref:\s*refs\/|[0-9a-f]{40})/.test(await text("HEAD")) || !await stat(join(common,"objects")) || !await stat(join(common,"refs"));
  } catch (e) { if (["EACCES","EPERM","EISDIR"].includes(String(codeOf(e)))) return true; throw e; }
}

// .git은 작업 폴더 안에 있어 에이전트가 고칠 수 있다. 남의 저장소를 가리키게 해 두면 그쪽 커밋이 딸려 나가고 되살릴 때 그쪽 가지를 옮긴다.
// 두 워크트리의 등록이 섞인 사고 상태도 같은 모습이다. 관리 폴더가 공유 저장소의 worktrees 아래에 있고 이 폴더를 되가리킬 때만 받는다.
async function checkLink(repo:Repo,label:string):Promise<void> {
  const dot=join(repo.dir,".git"), st=await stat(dot);
  const linked=async()=>{
    const back=resolve(repo.git,(await readFile(join(repo.git,"gitdir"),"utf8")).trim());
    return await realpath(dirname(back))===repo.dir && await realpath(dirname(repo.git))===join(await realpath(repo.common),"worktrees");
  };
  if (!(st?.isDirectory() ? repo.git===dot && repo.common===dot : st?.isFile() && await linked().catch((e:unknown)=>{ if (absent(e)) return false; throw e; })))
    fail("unreadable-repo",label+": .git이 이 폴더의 저장소를 가리키지 않습니다");
}
/**
 * 이 폴더의 저장소를 연다. git이 열지 못하거나 다른 폴더의 저장소를 가리키면 null이고, 담는 쪽은 그것만 뺀다. 다른 컨테이너에서 `git worktree prune`을 돌리면
 * 거기서 보이지 않는 이 워크트리의 등록이 지워진다. 워크트리를 폴더째 복사했거나 다른 계정의 것이라 읽을 수 없을 때도 같다. 기다려도 풀리지 않는다.
 */
async function openOwn(scratch:string,dir:string,label:string):Promise<Repo|null> {
  try {
    const repo=await openRepo(scratch,dir,label);
    await checkLink(repo,label);
    return repo;
  } catch (e) { if (e instanceof WorkspacePackError && e.code==="unreadable-repo") return null; throw e; }
}

async function missing(repo:Repo,commits:readonly string[]):Promise<Set<string>> {
  const types=commits.length ? lines(await repo.mine(["cat-file","--batch-check=%(objecttype)"],{stdin:commits.map(i=>i+"^{commit}\n").join("")})) : [];
  return new Set(commits.filter((_,i)=>types[i]!=="commit"));
}
const lacks=async(repo:Repo,commits:readonly string[])=>(await missing(repo,commits)).size>0;
// 묶음이 없으면 HEAD도 받는 쪽이 이미 가지고 있어야 한다.
const wantedCommits=(r:PackedRepo)=>r.bundle ? r.needs : [...r.needs,r.head];

// 공유 클론에 붙은 워크트리가 아니라 저장소를 통째로 가진 폴더인가.
const separate=(repo:Repo)=>repo.git===repo.common;
// 그 저장소의 원격 추적 가지와 태그. 받는 쪽이 적을 수 없는 이름은 뺀다.
async function cloneOf(repo:Repo):Promise<NonNullable<PackedRepo["clone"]>> {
  const mine="refs/heads/"+repo.branch, remote="refs/remotes/origin/", out:NonNullable<PackedRepo["clone"]>={refs:[],head:null,upstream:null};
  const format="--format=%(refname) %(objectname) %(symref) %(upstream:remotename) %(upstream:remoteref)";
  for (const l of lines(await repo.user(["for-each-ref",format,...(repo.branch===null ? [] : [mine]),remote.slice(0,-1),"refs/tags"]))) {
    const [name,id,to,from,follows]=l.split(" ");
    if (name===mine) { if (from==="origin" && follows.startsWith("refs/heads/")) out.upstream=follows.slice(11); }
    else if (to) { if (name===remote+"HEAD" && to.startsWith(remote)) out.head=to.slice(remote.length); }
    else if (portableRef(name.slice(5))) out.refs.push([name.slice(5),id]);
  }
  return out;
}

// 공유 클론에 붙지 않은 저장소가 그 객체를 빌려 쓰기만 하면 공유 클론이 정리될 때 깨진다. 모자란 커밋을 역사까지 한 팩으로 떠 온다. extra는 구할 수 있는 것만 가져온다.
async function bring(repo:Repo,scratch:string,from:string,label:string,wanted:readonly string[],extra:readonly string[]):Promise<void> {
  const shared=await openRepo(scratch,await realpath(from),label), file=join(repo.own,"objects/info/alternates"), own=await readFile(file,"utf8");
  const have=lines(await repo.user(["for-each-ref","--format=^%(objectname)"]));
  const pack=async(ids:readonly string[])=>{
    const gone=await missing(repo,ids), found=ids.filter(id=>!gone.has(id));
    if (found.length) await repo.mine(["pack-objects","-q","--revs","--non-empty","--delta-base-offset",join(repo.own,"objects/pack/pack")],{stdin:[...found,...have].join("\n")+"\n"});
  };
  await writeFile(file,own+lend(shared.objects));
  try {
    await pack([...wanted,...extra]).catch(async()=>{
      // 원격에서 지워진 추적 가지는 커밋만 남고 내용이 정리됐을 수 있다. 공유 클론도 지금 가리키는 것만으로 다시 한다.
      const live=new Set(lines(await shared.user(["for-each-ref","--format=%(objectname)"])));
      await pack([...wanted,...extra.filter(id=>live.has(id))]).catch(()=>fail("missing-base",label));
    });
  } finally { await writeFile(file,own); }
}

interface Diff { path:string; from:string|null; to:string|null }
// from과 to는 "모드 객체번호"다. 없는 쪽은 null이다.
async function diff(repo:Repo,a:string,b:string):Promise<Diff[]> {
  if (a===b) return [];
  const rec=records(await repo.mine(["diff-tree","-r","--raw","-z","--no-renames",a,b])), out:Diff[]=[];
  for (let i=0;i+1<rec.length;i+=2) {
    const [m1,m2,o1,o2]=rec[i].slice(1).split(" ");
    out.push({path:rec[i+1],from:m1==="000000" ? null : m1+" "+o1,to:m2==="000000" ? null : m2+" "+o2});
  }
  return out;
}

// ── 이름 ──

const named=(path:string):SkipReason|null=>SECRET.test(path) && !HARMLESS.test(path) ? "secret" : LITTER.test(basename(path)) ? "local-state" : null;

// 경로 중간에 옮기지 않는 이름이 있으면 거기까지만 말한다.
function barred(path:string):Skipped|null {
  const parts=path.split("/");
  for (let i=1;i<=parts.length;i++) {
    const at=parts.slice(0,i).join("/"), reason=named(at);
    if (reason) return {path:at,reason};
  }
  return null;
}

// 받는 쪽이 윈도우나 맥일 수 있다. 거기서 만들 수 없는 이름, 대소문자나 한글 자모 표기만 달라 한 파일로 합쳐지는 이름은 담지 않는다.
// known은 이미 커밋돼 있어 이쪽이 정할 수 없는 이름이다. 새 이름이 겹치는지 볼 때만 쓴다.
function checkNames(fresh:Iterable<string>,known:Iterable<string>=[],prefix=""):void {
  const seen=new Map<string,string>(), done=new Set<string>();
  const add=(path:string,strict:boolean)=>{
    for (let i=path.indexOf("/");;i=path.indexOf("/",i+1)) {
      const p=i<0 ? path : path.slice(0,i);
      if (!done.has(p)) {
        const key=fold(p), had=seen.get(key);
        if (had===undefined) seen.set(key,p);
        else if (strict && had!==p) fail("unsafe-path",prefix+had+" / "+prefix+p);
        done.add(p);
      }
      if (i<0) return;
    }
  };
  for (const p of known) add(p,false);
  for (const p of fresh) {
    if (p.split("/").some(n=>!n || UNSAFE.test(n))) fail("unsafe-path",JSON.stringify(prefix+p));
    add(p,true);
  }
}

// ── 이 컴퓨터에만 남기는 기록 ──

// raw와 modes는 이 파일 시스템이나 git 설정이 표현하지 못하는 것이다. 윈도우에는 실행 표시가 없고, 줄바꿈을 자동으로 바꾸는 설정에서는
// CRLF로 만든 파일이 LF로 읽힌다. 적어 두지 않으면 방금 되살린 폴더도 다른 판으로 나온다.
interface LocalRepo { path:string; raw:[path:string,index:string][]; modes:[path:string,seen:string,want:string][] }
// 이쪽이 놓은 판. 되살리다 끊겼거나, 여기에만 있는 파일 때문에 판이 달라 부른 쪽이 합의로 적지 못했을 때 남긴다.
// 적힌 파일은 사람이 고친 것이 아니므로 다음 되살리기가 덮어도 된다.
// from은 손대기 전의 상태다. 바꾸기 시작한 뒤의 상태는 파일마다 옛 판(old)이거나 work의 것이다.
/**
 * 중앙이 판마다 주는 번호(agent-runtime/folder-versions.ts). at은 잰 폴더, seen은 그 판이 단위마다 이어받은 것, here와 last는 받는 폴더와 거기서
 * 마지막으로 잰 번호다. known이면 받는 폴더가 표식으로 확인한 같은 폴더라서, 기준에는 있는데 여기 없는 파일은 여기서 지운 것이다.
 */
export interface Mark { id:number; at:string; seen:Seen; here:string; last:number; known:boolean }
export interface Spot { path:string; at:string; repo:boolean; base:PackedFile|PackedRepo|null }
interface PendingRepo { path:string; from:string; head:string[]; index:string[]; work:string; old:string[] }
interface Local {
  exec:[path:string,seen:boolean,want:boolean][]; repos:LocalRepo[];
  /** 놓던 판(to)과 그 번호. 다음에 받는 판이 그것을 이어받은 것일 때만 이 기록을 믿는다. 옆 세션의 더 옛 판이면 놓인 것은 이쪽의 새 내용이다. */
  pending?:{ to:string; mark:Mark|null; /** 다 놓았다. 놓다 끊긴 것이 아니다. */ done?:boolean; files:string[]; dirs:string[]; repos:PendingRepo[] };
}
const blank=():Local=>({exec:[],repos:[]});
const versionKey=(f:PackedFile)=>f.path+"\0"+f.sha256;

// 에이전트가 고칠 수 있는 파일이다. 모양이 어긋난 항목은 없는 것으로 본다.
async function readLocal(root:string):Promise<Local> {
  const list=(v:unknown,ok:(x:any)=>boolean)=>Array.isArray(v) ? v.filter(x=>x!==null && typeof x==="object" && ok(x)) : [];
  const texts=(v:unknown)=>Array.isArray(v) && v.every(x=>typeof x==="string");
  try {
    const v=JSON.parse(await readFile(join(root,LOCAL,STATE),"utf8")), p=v?.pending;
    return {exec:list(v?.exec,x=>typeof x[0]==="string"),
      repos:list(v?.repos,x=>typeof x.path==="string").map(x=>({path:x.path,raw:list(x.raw,texts),modes:list(x.modes,texts)})),
      pending:typeof p?.to==="string" ? {to:p.to,mark:p.mark && Number.isSafeInteger(p.mark.id) && Number.isSafeInteger(p.mark.last) ? p.mark : null,done:p.done===true,files:texts(p.files) ? p.files : [],dirs:texts(p.dirs) ? p.dirs : [],repos:list(p.repos,x=>[x.head,x.index,x.old,[x.from,x.work]].every(texts))} : undefined};
  } catch { return blank(); }
}

async function writeLocal(root:string,v:Local):Promise<void> {
  const file=join(root,LOCAL,STATE), tmp=file+".tmp";
  if (v.pending || v.exec.length || v.repos.length) {
    await mkdir(dirname(file),{recursive:true});
    await writeFile(tmp,JSON.stringify(v));
    await move(tmp,file);
    return;
  }
  await rm(file,{force:true});
  await rm(tmp,{force:true});
}

// ── 담기 ──

interface State { head:string; index:string; work:string }
const state=(s:State)=>[s.head,s.index,s.work].join(" ");
interface Captured extends State {
  repo:Repo; path:string; branch:string|null; skipped:Skipped[]; bytes:number;
  /** 지금 내용이 work와 다를 수 있는 파일. 비밀이나 LFS처럼 일부러 옮기지 않은 것이다. */
  hidden:ReadonlySet<string>;
  tracked:ReadonlyMap<string,{mode:string;id:string}>;
  /** 이 컴퓨터에만 있는 것이 저장소 안에 있다. */
  sole:boolean;
}
type Spend=(files:number,bytes:number)=>void;
interface Change { path:string; head:string|null; read:boolean; fresh:boolean; st:BigIntStats|null }

/**
 * 컨테이너마다 파일 번호를 새로 매기는 자리(gVisor)에서는 색인에 적힌 번호가 모두 달라, git이 저장소의 파일을 빠짐없이 다시 읽는다. 번호만 다르고 시각, 크기, 주인,
 * 종류가 색인 그대로인 항목은 바뀌지 않은 것이므로 색인 사본에 그렇게 적는다(assume-valid). git의 기준에서 번호만 뺀 것이다. 하나라도 다르거나, 색인을 쓴 초나
 * 그 뒤에 고친 것이면 적지 않고 git이 읽어 보게 둔다. 사본은 담을 때만 쓰고 사용자의 색인으로 돌아가지 않는다.
 */
async function vouch(repo:Repo,file:string):Promise<boolean> {
  const st=(await stat(file))!, b=await readFile(file), id=repo.zero.length/2, version=b.length>12 && b.toString("latin1",0,4)==="DIRC" ? b.readUInt32BE(4) : 0;
  if (version<2 || version>4) return false;
  const u32=(n:bigint)=>Number(n&0xffffffffn), sec=(ns:bigint)=>u32(ns/1_000_000_000n), written=sec(st.mtimeNs), top=Buffer.from(repo.dir+"/"), list:{at:number;file:Buffer}[]=[];
  for (let n=b.readUInt32BE(8),at=12,name=Buffer.alloc(0);n>0;n--) {
    const more=(b.readUInt16BE(at+40+id)&0x4000)!==0;
    let p=at+42+id+(more ? 2 : 0), cut=0;
    // 넷째 판은 앞 이름에서 지울 길이를 적고 뒤만 잇는다.
    if (version===4) for (let c=b[p++]!;;c=b[p++]!) { cut=(cut<<7)+(c&127); if (!(c&128)) break; cut++; }
    const end=b.indexOf(0,p);
    if (end<0 || end>b.length-id) return false;
    name=version===4 ? Buffer.concat([name.subarray(0,name.length-cut),b.subarray(p,end)]) : b.subarray(p,end);
    if (!more && b.readUInt32BE(at+36)!==0 && b.readUInt32BE(at+8)<written) list.push({at,file:Buffer.concat([top,name])});
    at=version===4 ? end+1 : at+((end-at+8)&~7);
  }
  // 같은 파일의 시각도 컨테이너 사이에서는 몇 ms씩 다르게 보인다(실측 42,206개 가운데 0.1초를 넘는 것은 12개). 초가 같고 0.1초 안이면 같은 시각이다.
  const near=(o:number,ns:bigint)=>b.readUInt32BE(o)===sec(ns) && Math.abs(b.readUInt32BE(o+4)-Number(ns%1_000_000_000n))<=100_000_000;
  const look=async({at,file}:{at:number;file:Buffer}):Promise<"번호만 다름"|"같음"|"다름">=>{
    const s=await lstat(file,{bigint:true}).catch(()=>null), mode=b.readUInt32BE(at+24), kind=mode>>>12;
    return s && (kind===8 ? s.isFile() && (Number(s.mode)&0o100)===(mode&0o100) : kind===10 && s.isSymbolicLink()) && near(at,s.ctimeNs) && near(at+8,s.mtimeNs) &&
      [[28,s.uid],[32,s.gid],[36,s.size]].every(([o,v])=>b.readUInt32BE(at+Number(o))===u32(BigInt(v!))) ? b.readUInt32BE(at+20)===u32(s.ino) ? "같음" : "번호만 다름" : "다름";
  };
  // 번호가 맞는 파일이 있으면 여기서는 번호도 증거다. 그런 컴퓨터에서는 git이 스스로 빨리 가린다. 고르게 몇 개만 보고 정한다.
  const some=list.filter((_,i)=>i%Math.ceil(list.length/16)===0), seen=await Promise.all(some.map(look));
  if (seen.includes("같음") || !seen.includes("번호만 다름")) return false;
  await pool(list,64,async e=>{ if (await look(e)!=="다름") b[e.at+40+id]!|=0x80; });
  if (b.subarray(-id).some(x=>x!==0)) createHash(repo.format).update(b.subarray(0,-id)).digest().copy(b,b.length-id);
  await writeFile(file,b);
  const kept=Number(st.mtimeNs/1_000_000n)/1000;
  await utimes(file,kept,kept);
  return true;
}

async function capture(repo:Repo,path:string,lim:Limits,local:LocalRepo|undefined,spend:Spend):Promise<Captured> {
  const here=(p:string)=>join(repo.dir,p), hidden=new Set<string>(), skipped=new Map<string,SkipReason>();
  const skip=(p:string,reason:SkipReason)=>{ skipped.set(path+"/"+p,reason); };
  for (const f of ONGOING) if (await stat(join(repo.git,f))) fail("git-operation",path+" "+f);
  // reftable 저장소는 이 둘을 파일로 남기지 않는다.
  if (await stat(join(repo.common,"reftable"))) for (const f of ["CHERRY_PICK_HEAD","REVERT_HEAD"])
    if ((await repo.user(["rev-parse","--quiet","--verify",f],{ok:[0,1,128]})).trim()) fail("git-operation",path+" "+f);
  const seal=await stat(repo.index), own=join(repo.own,"index");
  await copyIndex(repo.index,own);
  if (seal) for (const n of await readdir(repo.git)) if (n.startsWith("sharedindex.")) await copyFile(join(repo.git,n),join(repo.own,n));

  const listed=await repo.mine(["ls-files","-v","-s","-z"]);
  // 미리 훑는 단계(preload)는 그 표시를 보지 않고 모든 파일의 정보를 한 번 더 읽는다.
  const vouched=seal!==null && process.platform!=="win32" && await vouch(repo,own);
  // ignore-submodules=dirty가 없으면 git이 하위 모듈 안에서 그쪽 설정으로 다시 돈다.
  const status=await repo.mine([...(vouched ? ["-c","core.preloadindex=false"] : []),"status","--porcelain=v2","-z","--untracked-files=all","--ignored=matching","--no-renames","--ignore-submodules=dirty"]);
  const tracked=new Map<string,{mode:string;id:string}>(), flagged:string[]=[];
  for (const rec of records(listed)) {
    const tab=rec.indexOf("\t"), [tag,mode,id,stage]=rec.slice(0,tab).split(" "), p=rec.slice(tab+1);
    if (stage!=="0") fail("git-operation",path+"/"+p);
    tracked.set(p,{mode,id});
    if (mode==="160000") skip(p,"submodule");
    else if (tag!=="H") flagged.push(p);
  }
  // assume-unchanged나 skip-worktree를 걸어 둔 수정은 git이 말해 주지 않는다. 조용히 빠뜨리지 않고 제외 목록에 적는다.
  const present:string[]=[];
  await pool(flagged,16,async p=>{ if ((await stat(here(p)))?.isFile()) present.push(p); });
  if (present.length) {
    const ids=lines(await repo.mine(["hash-object","--stdin-paths"],{stdin:present.join("\n")+"\n"}));
    present.forEach((p,i)=>{ if (ids[i]!==tracked.get(p)!.id) { hidden.add(p); skip(p,"local-state"); } });
  }

  const changes:Change[]=[], gone:string[]=[], ignored:string[]=[];
  let staged=!seal || !repo.born;
  for (const rec of records(status)) {
    const p=rec.slice(2).replace(/\/$/,"");
    if (rec[0]==="!") ignored.push(p);
    else if (rec[0]==="u") fail("git-operation",path);
    else if (rec[0]==="?") {
      if (rec.endsWith("/")) skip(p,"submodule");
      else changes.push({path:p,head:null,read:true,fresh:true,st:null});
    } else if (rec[0]==="1") {
      const f=rec.split(" "), name=f.slice(8).join(" "), [x,y]=f[1];
      if (x!==".") staged=true;
      if (f[2][0]==="S") continue;
      const left=y==="D" || f[5]==="160000", read=y!=="." && !left;
      if (left) gone.push(name);
      if (f[5]==="160000") skip(name,"submodule");
      if (read || (x!=="." && f[4]!=="000000")) changes.push({path:name,head:x==="." ? null : f[3]+" "+f[6],read,fresh:f[3]==="000000",st:null});
    }
  }

  const masked:Change[]=[];
  const mask=(c:Change,why:Skipped)=>{ masked.push(c); hidden.add(c.path); skip(why.path,why.reason); };
  let open=changes.filter(c=>{ const why=barred(c.path); if (why) mask(c,why); return !why; });
  await pool(open,16,async c=>{ c.st=await stat(here(c.path)); if (c.read && !c.st) fail("changed-while-reading",path+"/"+c.path); });
  if (open.length) {
    const attr=records(await repo.mine(["check-attr","-z","--stdin","filter"],{stdin:nul(open.map(c=>c.path))})), filter=new Map<string,string>();
    for (let i=0;i+2<attr.length;i+=3) filter.set(attr[i],attr[i+2]);
    const kept:Change[]=[];
    for (const c of open) {
      const f=filter.get(c.path)??"", lfs=f==="lfs";
      // 내려받은 LFS 파일은 건드리기만 해도 포인터와 달라 보인다. 내용이 포인터 그대로면 바뀐 것이 아니다.
      if (lfs && !c.head && await matchesPointer(repo,c,path,tracked.get(c.path)?.id)) continue;
      // 다른 filter는 암호화일 수 있다. 풀린 내용이 나가지 않게 비밀로 다룬다.
      if (lfs || repo.filters.has(f)) mask(c,{path:c.path,reason:lfs ? "lfs" : "secret"});
      else if (c.st && Number(c.st.size)>lim.fileBytes) mask(c,{path:c.path,reason:"too-large"});
      else if (c.read && !c.st!.isFile() && !c.st!.isSymbolicLink()) mask(c,{path:c.path,reason:"special"});
      else kept.push(c);
    }
    open=kept;
  }
  const names=new Set(open.filter(c=>c.fresh).map(c=>c.path));
  if (names.size) checkNames(names,[...tracked.keys()].filter(p=>!names.has(p)),path+"/");
  const reads=open.filter(c=>c.read), bytes=reads.reduce((n,c)=>n+Number(c.st!.size),0);
  spend(reads.length,bytes);

  const fix=masked.filter(c=>c.head).map(c=>(c.head!.startsWith("000000") ? "0 "+repo.zero : c.head)+"\t"+c.path+"\0");
  if (fix.length) await repo.mine(["update-index","-z","--index-info"],{stdin:fix.join("")});
  const index=staged ? (await repo.mine(["write-tree","--missing-ok"])).trim() : repo.tree;

  const removed=new Set(gone), watch=new Map(reads.map(c=>[c.path,c.st!]));
  const raw=new Map<string,string>();
  for (const [p,id] of local?.raw??[]) {
    const had=tracked.get(p), st=await stat(here(p));
    if (hidden.has(p) || removed.has(p) || barred(p) || (had?.id??"")!==id || !(watch.has(p) || had) || !st?.isFile()) continue;
    raw.set(p,Number(st.mode)&0o100 ? "100755" : had?.mode??"100644");
    watch.set(p,st);
  }
  const converted=reads.map(c=>c.path).filter(p=>!raw.has(p));
  await settle(watch.values());
  let work=index, broken:unknown;
  try {
    if (gone.length) await repo.mine(["update-index","--force-remove","-z","--stdin"],{stdin:nul(gone)});
    if (converted.length) await repo.mine(["update-index","--add","--replace","-z","--stdin"],{stdin:nul(converted)});
    const modes=new Map((local?.modes??[]).filter(m=>/^1(?:00644|00755|20000)$/.test(m[2])).map(m=>[m[0],m])), info:string[]=[];
    const set=(p:string,mode:string,id:string)=>{ const m=modes.get(p); info.push((m?.[1]===mode ? m[2] : mode)+" "+id+"\t"+p+"\0"); };
    if (raw.size) {
      const ids=lines(await repo.mine(["hash-object","-w","--no-filters","--stdin-paths"],{stdin:[...raw.keys()].join("\n")+"\n"}));
      for (const [i,[p,mode]] of [...raw].entries()) set(p,mode,ids[i]);
    }
    if (modes.size) for (const rec of records(await repo.mine(["ls-files","-s","-z"]))) {
      const [mode,id]=rec.split(" "), p=rec.slice(rec.indexOf("\t")+1);
      if (modes.has(p) && !raw.has(p)) set(p,mode,id);
    }
    if (info.length) await repo.mine(["update-index","-z","--index-info"],{stdin:info.join("")});
    if (gone.length || converted.length || info.length) work=(await repo.mine(["write-tree","--missing-ok"])).trim();
  } catch (e) { broken=e; }
  // 재는 사이 파일, 색인, HEAD 가운데 하나라도 바뀌었으면 서로 다른 시점이 섞인 판이다.
  await pool(watch,16,async([p,st])=>{ if (!same(st,await stat(here(p)))) fail("changed-while-reading",path+"/"+p); });
  const ref=repo.branch===null ? "HEAD" : "refs/heads/"+repo.branch;
  if (!same(seal,await stat(repo.index)) || (repo.born &&
    lines(await repo.user(["rev-parse","HEAD^{commit}","--symbolic-full-name","HEAD"])).join()!==repo.head+","+ref)) fail("changed-while-reading",path);
  if (broken) throw broken;

  let shown=0;
  for (const p of ignored) {
    const why=barred(p);
    if (why) skip(why.path,why.reason);
    else if (shown++<50) skip(p,"ignored-dir");
  }
  const sole=[...skipped.values()].some(r=>r!=="ignored-dir") || ignored.some(p=>!REBUILDABLE.has(basename(p)));
  return {repo,path,branch:repo.branch,head:repo.head,index,work,hidden,tracked,bytes,sole,
    skipped:[...skipped].map(([p,reason])=>({path:p,reason}))};
}

async function matchesPointer(repo:Repo,c:Change,path:string,id:string|undefined):Promise<boolean> {
  if (!id || !c.st?.isFile()) return false;
  const text="version https://git-lfs.github.com/spec/v1\noid sha256:"+await hashFile(join(repo.dir,c.path),c.st,path+"/"+c.path)+"\nsize "+c.st.size+"\n";
  return createHash(repo.format).update("blob "+text.length+"\0"+text).digest("hex")===id;
}

const STAMP={GIT_AUTHOR_NAME:"lively",GIT_AUTHOR_EMAIL:"lively@localhost",GIT_AUTHOR_DATE:"1000000000 +0000",
  GIT_COMMITTER_NAME:"lively",GIT_COMMITTER_EMAIL:"lively@localhost",GIT_COMMITTER_DATE:"1000000000 +0000"};
const EMPTY:Record<string,string>={sha1:"4b825dc642cb6eb9a060e54bf8d69288fbee4904",sha256:"6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321"};

interface Made { file:string; size:number }

// origin에서 받을 수 있는 커밋(published)은 빼고, 아직 올리지 않은 커밋과 두 트리를 커밋으로 감싸 한 파일로 묶는다. 받는 쪽이 모르는 origin이면(null) 역사를 모두 넣는다.
// last는 전에 보냈거나 받은 판의 같은 저장소다. keep은 고른 묶음 하나를 남긴다.
async function bundle(c:Captured,tmp:string,published:(()=>Promise<string>)|null,limit:number,last:PackedRepo|undefined,keep:(b:Made)=>Promise<Bundle>):Promise<Pick<PackedRepo,"needs"|"bundle"|"whole">> {
  const {repo}=c;
  const walk=async(not:()=>string|Promise<string>)=>{
    const list=repo.born ? lines(await repo.user(["rev-list","--boundary","--ignore-missing","--stdin",c.head],{stdin:await not()})) : [];
    return {ahead:list.filter(l=>l[0]!=="-"),edge:list.filter(l=>l[0]==="-").map(l=>l.slice(1))};
  };
  const {ahead,edge}=await walk(published ?? (()=>"")), needs=repo.born && !ahead.length ? [c.head] : edge;
  if (repo.born && !ahead.length && c.index===repo.tree && c.work===repo.tree) return {needs,bundle:null};
  const ref=async(name:string,id:string)=>{ await writeFile(join(repo.own,"refs/lively",name),id+"\n"); return "refs/lively/"+name; };
  const wrap=async(tree:string)=>(await repo.mine(["commit-tree",tree,...(repo.born ? ["-p",c.head] : []),"-m","lively"],{env:STAMP})).trim();
  const work=await wrap(c.work), trees=[await ref("work",work),await ref("index",c.index===c.work ? work : await wrap(c.index))];
  const shallow=new Set(lines(await readFile(join(repo.own,"shallow"),"utf8").catch(()=>"")));
  const make=async(commits:readonly string[],without:readonly string[]):Promise<Made>=>{
    const refs=[...trees], file=join(tmp,hex()+".bundle");
    if (commits.length) refs.push(await ref("head",c.head));
    // 얕은 클론의 끝 커밋은 부모를 여기서 구할 수 없다. 받는 쪽도 부모가 없으면 역사가 거기서 끝난다고 표시해야 한다.
    for (const id of commits) if (shallow.has(id)) refs.push(await ref("cut/"+id,id));
    // 여러 갈래로 압축하면 같은 상태도 바이트가 달라져, 바뀐 것 없는 턴마다 다시 보내게 된다.
    await repo.mine(["-c","pack.threads=1","bundle","create",file,...refs,...without.map(n=>"^"+n)]);
    return {file,size:Number((await stat(file))!.size)};
  };
  if (needs.length || !repo.born) return {needs,bundle:await keep(await make(ahead,needs))};

  // 여기부터는 역사를 모두 보내야 하는 저장소다. 전에 보낸 커밋이 지금 역사에 빠짐없이 있으면 그 뒤에 바뀐 것만 묶는다. 되돌렸거나 고쳐 쓴 역사는 수가 맞지 않는다.
  const sent=last?.whole, since=sent && await walk(()=>"^"+sent.head+"\n"), grown=sent && since && ahead.length-since.ahead.length===sent.commits;
  if (grown && state(last)===state(c)) return {needs,bundle:last.bundle,whole:sent};
  const part=grown ? await make(since.ahead,[sent.head]) : null, all=part && part.size*2<=sent!.size ? null : await make(ahead,[]);
  // 바뀐 것이 전체의 절반을 넘으면 새로 묶는다. 다만 그것이 한도를 넘으면 증분으로라도 잇는다.
  if (part && (!all || (all.size>limit && part.size<=limit))) return {needs,bundle:await keep(part),whole:sent};
  const whole=await keep(all!);
  return {needs,bundle:whole,whole:{...whole,head:c.head,commits:ahead.length}};
}

async function gitDirOf(dir:string):Promise<string> {
  const dot=join(dir,".git");
  if (!(await stat(dot))?.isFile()) return dot;
  const to=/^gitdir: *(.+?)\s*$/m.exec(await readFile(dot,"utf8"))?.[1];
  return to ? resolve(dir,to) : dot;
}

interface Snapshot { manifest:WorkspaceManifest; blobs:Map<string,{file:string;size:number}>; repos:Map<string,Captured>; litter:string[] }

// bundles는 묶음 파일을 남길 폴더다. 상태만 볼 때는 null이다.
async function snapshot(scratch:string,root:string,o:{lim:Limits;cache:HashCache;local:Local;include:RepoFilter;bundles:string|null;origins?:readonly string[];sent?:readonly PackedRepo[];cwd?:string}):Promise<Snapshot> {
  const paths:string[]=[], folders:{path:string; bare:boolean}[]=[], found:string[]=[], skipped:Skipped[]=[], litter:string[]=[];
  const walk=async(rel:string):Promise<void>=>{
    const at=join(root,rel), list=await readdir(at,{withFileTypes:true});
    if (list.some(e=>e.name===".git")) {
      if (!rel) fail("root-repo","작업 폴더 자체가 git 저장소입니다");
      if (await o.include({path:rel,gitDir:await gitDirOf(at)})) found.push(rel);
      else skipped.push({path:rel,reason:"other-session"});
      return;
    }
    if (rel) folders.push({path:rel,bare:list.every(e=>TEMP.test(e.name) || LITTER.test(e.name))});
    for (const e of list) {
      const path=rel ? rel+"/"+e.name : e.name, why=path===LOCAL ? "local-state" : named(path);
      // 맥의 키노트 문서도 .key로 끝난다. 열쇠 파일은 몇 KB를 넘지 않는다.
      const reason=why==="secret" && e.isFile() && /\.key$/i.test(path) && Number((await stat(join(root,path)))?.size ?? 0)>KEY_MAX ? null : why;
      if (TEMP.test(e.name)) litter.push(path);
      else if (reason) skipped.push({path,reason});
      else if (e.isSymbolicLink()) skipped.push({path,reason:"link"});
      else if (e.isFile()) paths.push(path);
      else if (!e.isDirectory()) skipped.push({path,reason:"special"});
      else if (REBUILDABLE.has(e.name)) skipped.push({path,reason:"rebuildable"});
      else await walk(path);
    }
    // 훑는 사이 폴더가 링크로 바뀌면 바깥 파일을 읽게 된다.
    if (await realpath(at)!==at) fail("changed-while-reading",rel);
  };
  await walk("");
  const opened=new Map<string,Repo>();
  await pool(found,4,async path=>{
    const repo=await openOwn(scratch,join(root,path),path);
    if (repo) opened.set(path,repo);
    else if (within(o.cwd??"",path)) fail("unreadable-repo",path,path);
    else skipped.push({path,reason:"other-session",unreadable:true});
  });

  let count=0, total=0;
  const spend:Spend=(files,bytes)=>{
    if ((count+=files)>o.lim.files) fail("too-many-files",String(count));
    if ((total+=bytes)>o.lim.totalBytes) fail("too-large",String(total));
  };
  const stats=new Map<string,BigIntStats>();
  await pool(paths,16,async p=>{
    const st=await stat(join(root,p));
    if (!st?.isFile()) fail("changed-while-reading",p);
    stats.set(p,st);
  });
  const kept=paths.filter(p=>{
    const size=Number(stats.get(p)!.size), big=size>o.lim.fileBytes;
    if (big) skipped.push({path:p,reason:"too-large"}); else spend(1,size);
    return !big;
  });
  // 옮기지 않는 것만 든 폴더는 적지 않는다. 적으면 한쪽에 남은 node_modules 때문에 같은 내용이 다른 판이 된다.
  const shown=new Set<string>(), show=(p:string)=>{ for (let d=p;d!=="." && !shown.has(d);d=dirname(d)) shown.add(d); };
  for (const p of [...kept,...opened.keys()]) show(dirname(p));
  for (const f of folders) if (f.bare) show(f.path);
  const dirs=folders.map(f=>f.path).filter(d=>shown.has(d));
  checkNames([...kept,...dirs,...opened.keys()]);

  const key=(st:BigIntStats)=>({mtimeNs:String(st.mtimeNs),ctimeNs:String(st.ctimeNs),ino:String(st.ino),size:Number(st.size)});
  const stale=kept.filter(p=>{
    const c=o.cache.get(p), k=key(stats.get(p)!);
    return !c || c.mtimeNs!==k.mtimeNs || c.ctimeNs!==k.ctimeNs || c.ino!==k.ino || c.size!==k.size;
  });
  await settle(stale.map(p=>stats.get(p)!));
  await pool(stale,8,async p=>{ const st=stats.get(p)!; o.cache.set(p,{...key(st),sha256:await hashFile(join(root,p),st,p)}); });
  for (const p of o.cache.keys()) if (!stats.has(p)) o.cache.delete(p);

  const exec=new Map(o.local.exec.map(e=>[e[0],e])), blobs=new Map<string,{file:string;size:number}>();
  const files=kept.map((path):PackedFile=>{
    const st=stats.get(path)!, size=Number(st.size), digest=o.cache.get(path)!.sha256, seen=(Number(st.mode)&0o111)!==0, known=exec.get(path);
    blobs.set(digest,{file:join(root,path),size});
    return {path,size,sha256:digest,exec:known && known[1]===seen ? known[2] : seen};
  });

  // 한 클론에서 뜬 워크트리는 원격 가지를 함께 쓴다. 가지가 수천 개면 읽는 데만 몇 초가 걸리므로 클론마다 한 번만 읽는다.
  const tips=new Map<string,Promise<string>>(), published=(repo:Repo)=>{
    const read=tips.get(repo.common) ?? repo.user(["for-each-ref","--format=^%(objectname)","refs/remotes/origin"]);
    tips.set(repo.common,read);
    return read;
  };
  const repos:PackedRepo[]=[], captured=new Map<string,Captured>();
  await pool(opened,4,async([path,repo])=>{
    const c=await capture(repo,path,o.lim,o.local.repos.find(r=>r.path===path),spend);
    captured.set(path,c);
    for (const s of c.skipped) skipped.push(s);
    const entry:PackedRepo={path,branch:c.branch,head:c.head,index:c.index,work:c.work,origin:repo.origin,needs:[],bundle:null};
    if (o.bundles!==null) {
      const {bundles,lim}=o, alone=o.origins!==undefined && !(repo.origin && o.origins.some(u=>plainOrigin(u)===plainOrigin(repo.origin!)));
      if (repo.origin!==null && separate(repo)) entry.clone=await cloneOf(repo);
      Object.assign(entry,await bundle(c,scratch,alone ? null : ()=>published(repo),lim.bundleBytes,o.sent?.find(r=>r.path===path),async b=>{
        if (b.size>lim.bundleBytes) fail("too-large",path,path);
        const digest=await hashFile(b.file,(await stat(b.file))!,path), file=join(bundles,digest+".bundle");
        spend(0,Math.max(0,b.size-c.bytes));
        await move(b.file,file);
        blobs.set(digest,{file,size:b.size});
        return {sha256:digest,size:b.size};
      }));
    }
    repos.push(entry);
  });
  const body={v:1 as const,files:byPath(files),dirs:dirs.sort(order),repos:byPath(repos),skipped:byPath(skipped)};
  return {manifest:{...body,digest:manifestDigest(body)},blobs,repos:captured,litter};
}

export async function packWorkspace(root:string,o:{
  tmp:string; cache?:HashCache; limits?:Partial<Limits>; include?:RepoFilter;
  /** 받는 쪽이 받을 수 있는 원격 주소. 주면 여기 없는 저장소는 올린 커밋까지 모두 묶는다. */
  origins?:readonly string[];
  /** 전에 보냈거나 받은 판의 repos. 역사 전체를 보내야 하는 저장소는 그 위에 바뀐 것만 묶는다. 거기 적힌 묶음은 받는 쪽이 아직 구할 수 있어야 한다. */
  sent?:readonly PackedRepo[];
  /** 세션이 일하는 폴더. 그 저장소를 git이 열지 못하면 두고 갈 수 없으므로 담지 않고 까닭을 말한다. */
  cwd?:string;
}):Promise<{ manifest:WorkspaceManifest; blobs:Map<string,{file:string;size:number}> }> {
  const base=await realpath(root);
  return withScratch(o.tmp,async scratch=>{
    const {manifest,blobs}=await snapshot(scratch,base,{lim:{...LIMITS,...o.limits},cache:o.cache??new Map(),local:await readLocal(base),
      include:o.include??(()=>true),bundles:dirname(scratch),origins:o.origins,sent:o.sent,cwd:o.cwd});
    return {manifest,blobs};
  });
}

// ── 되살리기 ──

const text=(v:unknown)=>typeof v==="string", size=(n:unknown)=>Number.isSafeInteger(n) && Number(n)>=0, blob=(b:Bundle)=>text(b.sha256) && /^[0-9a-f]{64}$/.test(b.sha256) && size(b.size);

/** 저장소 한 줄의 모양이 맞는가. 목록과 이쪽 캐시는 다른 사람이 고쳤을 수 있고, 적힌 값은 git의 인자가 된다. */
export function soundRepo(r:PackedRepo):boolean {
  const id=(v:string)=>text(v) && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v), name=(v:string|null)=>v===null || (text(v) && BRANCH.test(v));
  try {
    return text(r.path) && [r.branch,r.origin].every(v=>v===null || text(v)) && [r.head,r.index,r.work,...r.needs].every(id) &&
      (r.bundle===null ? !r.whole : blob(r.bundle)) && (!r.whole || (blob(r.whole) && id(r.whole.head) && size(r.whole.commits))) &&
      (!r.clone || (name(r.clone.head) && name(r.clone.upstream) && r.clone.refs.every(([n,v])=>text(n) && portableRef(n) && id(v))));
  } catch { return false; }
}

// 목록은 네트워크를 거쳐 온다. 작업 폴더 밖이나 .git 안을 가리키는 경로가 하나라도 있으면 전체를 받지 않는다.
function checkManifest(m:WorkspaceManifest):void {
  let ok=false;
  try {
    ok=m.v===1 && m.dirs.every(text) && m.skipped.every(s=>text(s.path)) && m.files.every(f=>text(f.path) && blob(f) && typeof f.exec==="boolean") &&
      m.repos.every(soundRepo) && m.digest===manifestDigest(m);
  } catch { /* 모양이 다르다 */ }
  if (!ok) fail("corrupt-blob","manifest");
  const leaves=new Set([...m.files,...m.repos].map(x=>x.path)), all=[...leaves,...m.dirs];
  if (leaves.size!==m.files.length+m.repos.length) fail("unsafe-path","manifest");
  checkNames(all);
  for (const p of all) {
    if (p===LOCAL || p.startsWith(LOCAL+"/") || (process.platform==="win32" && /[<>:"|?*]/.test(p))) fail("unsafe-path",p);
    for (let i=p.indexOf("/");i>0;i=p.indexOf("/",i+1)) if (leaves.has(p.slice(0,i))) fail("unsafe-path",p);
  }
  for (const d of m.dirs) if (leaves.has(d)) fail("unsafe-path",d);
  for (const r of m.repos) if (r.branch!==null && !BRANCH.test(r.branch)) fail("unsafe-path",r.path+" "+r.branch);
}

type Listing=Map<string,{names:Set<string>;folded:Map<string,string>}>;

// 이 폴더 안의 모든 파일을 이번에 지울 예정이면 폴더도 비게 된다.
async function vanishes(dir:string,at:string,gone:ReadonlySet<string>):Promise<boolean> {
  for (const e of await readdir(join(dir,at),{withFileTypes:true})) {
    const p=at+"/"+e.name;
    if (!(e.isDirectory() ? await vanishes(dir,p,gone) : gone.has(p) || LITTER.test(e.name))) return false;
  }
  return true;
}

// 새로 놓을 자리에 이번 계획이 모르는 것이 있으면 그 경로를 돌려준다. 대소문자나 자모 표기만 다른 이름도 같은 자리로 본다.
async function blocked(dir:string,path:string,folder:boolean,gone:ReadonlySet<string>,closed:ReadonlySet<string>,seen:Listing):Promise<string|null> {
  const parts=path.split("/");
  let at="";
  for (const [i,part] of parts.entries()) {
    const parent=join(dir,at);
    let list=seen.get(parent);
    if (!list) {
      const names=await readdir(parent).catch((e:unknown)=>{ if (absent(e)) return []; throw e; });
      seen.set(parent,list={names:new Set(names),folded:new Map(names.map(n=>[fold(n),n]))});
    }
    const name=list.names.has(part) ? part : list.folded.get(fold(part));
    if (name===undefined) return null;
    at=at ? at+"/"+name : name;
    const st=await stat(join(dir,at));
    if (!st) return null;
    if (!st.isDirectory()) return gone.has(at) ? null : at;
    if (closed.has(at)) return at;
    if (name!==part || (i===parts.length-1 && !folder)) return await vanishes(dir,at,gone) ? null : at;
  }
  return null;
}

// 비어 있는 폴더만 지운다. 파일 관리자가 남긴 파일은 폴더와 함께 치우고, 다른 파일이 있으면 rmdir이 실패한다.
async function clearFolders(path:string):Promise<void> {
  for (const e of await readdir(path,{withFileTypes:true})) {
    if (e.isDirectory()) await clearFolders(join(path,e.name));
    else if (LITTER.test(e.name)) await unlink(join(path,e.name));
  }
  await rmdir(path);
}

// git과 같은 잠금을 쓴다. 잠금 안에 이쪽 표시가 있으면 지난 되살리기가 끊기며 남긴 것이다.
async function lockHeld(file:string):Promise<boolean> {
  const text=await readFile(file+".lock","utf8").catch((e:unknown)=>{ if (absent(e)) return LOCK; throw e; });
  return text!==LOCK;
}
async function freeLock(file:string):Promise<void> { if (!await lockHeld(file)) await rm(file+".lock",{force:true}); }
async function replaceLocked(file:string,next:string,label:string):Promise<void> {
  const lock=file+".lock";
  await freeLock(file);
  await writeFile(lock,LOCK,{flag:"wx"}).catch((e:unknown)=>{ if (codeOf(e)==="EEXIST") fail("git-operation",label+" "+basename(lock)); throw e; });
  await move(next,file);
  await unlink(lock);
}

interface RepoPlan { r:PackedRepo; c:Captured|undefined; repo:Repo; alone:boolean; cut:string[]; start:string; changes:Diff[]; refs:[name:string,id:string,old:string][] }

/**
 * 되살린 뒤 폴더 전체를 다시 잰 판(digest)을 돌려준다. conflicts가 있으면 아무것도 바꾸지 않았다.
 * digest는 받는 쪽에만 있거나 받는 쪽만 고친 파일 때문에 m.digest와 다를 수 있다. 그런 것을 빼고 모두 놓였으면 placed다.
 * kept는 합의한 뒤 여기서만 고쳐 그대로 둔 것이고, aside는 양쪽이 고쳐 새 판을 따로 둔 것이다(저장소는 이름 끝에 /). 다음 판은 그대로 이어서 받을 수 있다.
 */
export async function applyWorkspace(root:string,m:WorkspaceManifest,o:{
  tmp:string; base:WorkspaceManifest|null;
  /** 해시를 확인한 로컬 파일. 원본일 수 있으므로 옮기거나 고치지 않는다. */
  blob:(sha256:string)=>Promise<string>;
  /** 워크트리를 붙이거나 커밋을 떠 올 로컬 클론. needs가 없으면 origin에서 받은 뒤 돌려준다. null이면 묶음만으로 온전한 저장소는 따로 만들고, 아니면 missing-base다. */
  baseRepo:(repo:PackedRepo)=>Promise<string|null>;
  /** 이 판의 번호와 이어받은 것. 앞서 놓다 만 판이 이 판에 들어 있는지 가린다. 없으면 같은 판을 다시 놓을 때만 이어서 한다. */
  mark?:Mark;
  /** 담을 때와 같은 값을 준다. 파일 하나의 한도만 쓴다. 받는 폴더에 다른 큰 파일이 많다고 되살리기를 막지는 않는다. */
  limits?:Partial<Limits>;
  cache?:HashCache;
  /** 겹친 파일과 저장소의 새 판을 둘 폴더. root 아래의 새 이름이다. 저장소는 여기 저장소에 새 가지로 붙인 작업 폴더가 된다. */
  aside?:string;
  /** 앞서 따로 둔 자리. 거기 있는 것이 새 판과 같거나 base 그대로면 새로 만들지 않고 거기에 이어서 놓는다. */
  spots?:readonly Spot[];
}):Promise<{ digest:string; written:number; removed:number; conflicts:string[]; kept:string[]; aside:string[]; /** 따로 둔 저장소가 쓰는 새 가지 */ branches?:Record<string,string|null>; /** 앞서 둔 자리에 이어서 놓은 것 */ at?:Record<string,string>; placed:boolean }> {
  checkManifest(m);
  await mkdir(root,{recursive:true});
  root=await realpath(root);
  return withScratch(o.tmp,async scratch=>{
    const since=Date.now(), {base}=o, at=(...p:string[])=>join(root,...p), local=await readLocal(root), cache:HashCache=o.cache??new Map();
    const mark=o.mark??null, was=local.pending;
    // 새 판이 놓다 만 판을 이어받은 것일 때만 그 기록을 믿는다. 그 뒤 이 폴더를 잰 판까지 들어 있으면(last) 기록은 낡은 것이다. 저장소와 따로 센 파일은 저마다 본다.
    const follows=(u:string)=>{ const p=was?.mark; if (!p || !mark) return false; const v=vectorOf(mark.seen,u); return (v[p.at]??0)>=p.id && (v[mark.here]??0)<=p.last; };
    const again=was?.to===m.digest, pending=was && {files:was.files.filter(k=>again || follows(fileUnit(k.slice(0,k.indexOf("\0"))))),dirs:again || follows(LOOSE) ? was.dirs : [],
      repos:was.repos.filter(r=>again || follows(repoUnit(r.path)))};
    // 저쪽이 두고 온 저장소는 새 판에 없어도 없앤 것이 아니다. 읽지도 재지도 않는다.
    const others=new Set(m.skipped.filter(s=>s.reason==="other-session").map(s=>s.path));
    const agreedRepos=(base?.repos??[]).filter(r=>!others.has(r.path)), besides=(p:string)=>o.aside+"/"+p, spots=o.aside===undefined ? [] : o.spots??[], twinOf=(r:PackedRepo):PackedRepo=>({...r,path:besides(r.path),branch:r.branch===null ? null : r.branch+"-"+sha256(o.aside!).slice(0,6)});
    const ours=new Set([...m.repos,...agreedRepos].flatMap(r=>o.aside===undefined ? [r.path] : [r.path,besides(r.path),...spots.filter(s=>s.repo && s.path===r.path).map(s=>s.at)]));
    const look=(l:Local)=>snapshot(scratch,root,{lim:{...LIMITS,...o.limits,files:Infinity,totalBytes:Infinity},cache,local:l,include:({path})=>ours.has(path),bundles:null});
    const cur=await look(local), conflicts=new Set<string>(), seen:Listing=new Map();
    const home=await stat(at(LOCAL));
    if (home && !home.isDirectory()) conflicts.add(LOCAL);

    const take=async(sha:string,size:number)=>{
      const file=await realpath(await o.blob(sha)), st=await stat(file);
      if (!st || Number(st.size)!==size || await hashFile(file,st,sha)!==sha) fail("corrupt-blob",sha);
      return file;
    };

    // ① 저장소 밖의 파일
    const have=new Map(cur.manifest.files.map(f=>[f.path,f])), want=new Map(m.files.map(f=>[f.path,f])), folders=new Set(cur.manifest.dirs);
    const versions=new Set([...(base?.files??[]).map(versionKey),...(pending?.files??[])]), known=(f:PackedFile)=>versions.has(versionKey(f));
    const gone=new Set<string>(), put:PackedFile[]=[], mode:PackedFile[]=[];
    // 저쪽이 합의한 뒤 손대지 않은 파일이면, 여기서 고친 것이 더 새것이다.
    const agreed=new Set((base?.files??[]).map(versionKey)), kept=new Set<string>(), aside=new Map<string,PackedFile>(), reused=new Map<string,string>(), barred=new Set<string>();
    const clash=(path:string,f?:PackedFile)=>{ if (o.aside===undefined) conflicts.add(path); else if (f) { aside.set(f.path,f); const s=spots.find(s=>{ const h=!s.repo && s.path===f.path ? have.get(s.at) : undefined; return h && (h.sha256===f.sha256 || h.sha256===(s.base as PackedFile|null)?.sha256); }); if (s) reused.set(f.path,s.at); } else kept.add(path); };
    // 프로젝트의 AGENTS.md는 세션을 열 때마다 서버가 다시 만들어 컴퓨터마다 글이 다르다. 사람이 적은 규칙이 같으면 겹친 것이 아니다. 여기 것을 둔다.
    const remade=async(c:PackedFile,f:PackedFile)=>{
      if (f.path!=="AGENTS.md" || Math.max(c.size,f.size)>1<<20) return false;
      const [mine,theirs]=await Promise.all([at(f.path),take(f.sha256,f.size)].map(async p=>readFile(await p,"utf8")));
      return isGeneratedAgentsMd(mine!) && isGeneratedAgentsMd(theirs!) && sameRules(mine!,theirs!);
    };
    // 저쪽에 있지만 크기나 종류 때문에 보내지 않은 것은 지운 것이 아니다. 여기 것을 둔다.
    const unsent=new Set(m.skipped.map(s=>s.path)), withheld=(p:string)=>{ for (let d=p;d!==".";d=dirname(d)) if (unsent.has(d)) return true; return false; };
    for (const path of new Set([...versions].map(v=>v.slice(0,v.indexOf("\0"))))) {
      const f=have.get(path);
      if (f && !want.has(path)) withheld(path) ? kept.add(path) : known(f) ? gone.add(path) : clash(path);
    }
    // 같은 폴더인데 합의한 파일이 없으면 여기서 지운 것이다. 많은 파일이 한꺼번에 없으면 폴더를 비운 것이라 다시 놓는다.
    const absent=(base?.files??[]).filter(f=>!have.has(f.path)), emptied=absent.length>20 && absent.length*2>=base!.files.length;
    // 놓다 끊긴 것을 잇는 중이면 없는 까닭이 그것일 수 있다.
    const torn=new Set(was?.done ? [] : pending?.files), erased=new Set(mark?.known && !emptied ? absent.map(versionKey).filter(k=>!torn.has(k)) : []);
    const closed=new Set([...cur.repos.keys(),...cur.manifest.skipped.filter(s=>s.reason==="other-session").map(s=>s.path)]);
    for (const f of m.files) {
      const c=have.get(f.path);
      if (c?.sha256===f.sha256) { if (c.exec!==f.exec) mode.push(f); }
      else if (c ? !known(c) && agreed.has(versionKey(f)) : erased.has(versionKey(f))) kept.add(f.path);
      else if (c && !known(c)) { if (await remade(c,f)) kept.add(f.path); else clash(f.path,f); }
      else {
        const b=c ? null : await blocked(root,f.path,false,gone,closed,seen), v=b===null ? undefined : have.get(b);
        if (v && fold(v.path)===fold(f.path) && (known(v) || v.sha256===f.sha256)) gone.add(v.path);
        else if (b!==null) { clash(b,f); if (o.aside!==undefined) continue; }
        put.push(f);
      }
    }
    // 너무 많으면 하나씩 세지 않고 새 폴더째로 센다(folder-versions의 took). 그때는 모두 새 폴더에 둔다.
    if (aside.size>OPEN_MAX) reused.clear();
    // 저쪽에서 합치고 지운 자리라도 이번 것을 이어서 두면 남긴다.
    for (const s of reused.values()) gone.delete(s);
    for (const d of m.dirs) if (!folders.has(d)) {
      const b=await blocked(root,d,true,gone,closed,seen);
      if (b!==null) { clash(b); barred.add(d); }
    }

    // ② 저장소
    const covered=async(c:Captured,p:PendingRepo|undefined)=>{
      if (p?.from===state(c)) return true;
      if (!p || !p.head.includes(c.head) || !p.index.includes(c.index)) return false;
      const old=new Set(p.old);
      return diff(c.repo,c.work,p.work).then(list=>list.every(d=>old.has(d.from+"\t"+d.path)),()=>false);
    };
    // twin은 겹친 저장소를 새 폴더에 따로 만들 때의 원래 항목이다. 여기 저장소에 새 가지로 붙인 작업 폴더라 바로 병합할 수 있다.
    const planRepo=async(r:PackedRepo,twin?:PackedRepo,was?:PackedRepo):Promise<RepoPlan|null>=>{
      const c=cur.repos.get(r.path), agreedAs=twin ? was : agreedRepos.find(x=>x.path===r.path), dir=at(r.path), same=c!==undefined && state(c)===state(r);
      if (c && !same && !(agreedAs && state(c)===state(agreedAs)) && !await covered(c,pending?.repos.find(x=>x.path===r.path))) {
        (agreedAs && state(r)===state(agreedAs) ? kept : conflicts).add(r.path);
        return null;
      }
      // 일반 클론은 추적 가지와 태그도 맞춘다. 합의한 뒤 여기서 따로 움직인 가지는 두고(이쪽이 놓다 끊긴 것은 잇는다), 태그는 git처럼 없는 것만 더한다.
      const near=twin && !c ? await o.baseRepo(twin) : null, apart=c ? separate(c.repo) : r.clone!==undefined && near===null, had=new Map(c && apart && r.clone ? (await cloneOf(c.repo)).refs : []), agreedRefs=new Map(agreedAs?.clone?.refs);
      let refs=(apart && r.clone?.refs || []).filter(([n,id])=>!c || (n.startsWith("tags/") ? !had.has(n) : had.get(n)!==id && (pending?.repos.some(x=>x.path===r.path) || had.get(n)===agreedRefs.get(n))));
      const settled=()=>same && c.branch===r.branch && !refs.length;
      if (settled()) return null;
      if (!c) {
        const b=await blocked(root,r.path,true,gone,closed,seen) ?? (await stat(dir) && !await vanishes(root,r.path,gone) ? r.path : null);
        if (b!==null) { conflicts.add(b); return null; }
      }
      const from=c ? null : twin ? near : await o.baseRepo(r), alone=!c && (apart || from===null);
      const repo=c?.repo??await openRepo(scratch,alone ? await initRepo(join(scratch,hex()),r) : await realpath(from!),r.path), born=r.head!==repo.zero;

      const wanted=wantedCommits(r), extra=refs.map(x=>x[1]);
      if (await lacks(repo,[...wanted,...extra])) {
        const lender=c ? await o.baseRepo(r) : from;
        if (apart && lender!==null) await bring(repo,scratch,lender,r.path,wanted,extra);
        if (await lacks(repo,wanted)) fail("missing-base",r.path);
      }
      // 이미 있는 커밋을 가지로 적어 두지 않으면 묶음을 풀 때마다 git이 전체 역사를 훑어 확인한다.
      const sure:string[]=[], trust=async(ids:readonly string[])=>{ for (const id of ids) await writeFile(join(repo.own,"refs/lively/needs-"+id),id+"\n"); sure.push(...ids); };
      await trust(r.needs);
      // 충돌이면 사용자의 저장소에 객체도 남기지 않는다. 먼저 빌려 쓰는 폴더에 풀어 보고 판단한다.
      const names=new Map<string,string>(), cut:string[]=[], corrupt=()=>fail("corrupt-blob",r.path);
      const unpack=async(b:Bundle)=>{
        const file=await take(b.sha256,b.size), ends:string[]=[];
        for (const l of lines(await repo.mine(["bundle","unbundle",file]).catch(corrupt))) {
          const id=l.slice(0,l.indexOf(" ")), name=l.slice(id.length+1);
          names.set(name,id);
          if (!name.startsWith("refs/lively/cut/")) continue;
          const parents=lines((await repo.mine(["cat-file","commit",id])).split("\n\n")[0]).filter(x=>x.startsWith("parent ")).map(x=>x.slice(7));
          if (await lacks(repo,parents)) ends.push(id);
        }
        if (ends.length) await writeFile(join(repo.own,"shallow"),ends.join("\n")+"\n",{flag:"a"});
        cut.push(...ends);
      };
      if (!same && r.bundle) {
        if (r.whole && r.whole.sha256!==r.bundle.sha256) {
          if (await lacks(repo,[r.whole.head])) await unpack(r.whole);
          await trust([r.whole.head]);
        }
        await unpack(r.bundle);
      }
      const stale=await missing(repo,extra);
      refs=refs.filter(x=>!stale.has(x[1]));
      if (settled()) return null;
      const changes=await diff(repo,c?.work??EMPTY[repo.format],r.work).catch(corrupt);
      // 묶음은 온전하므로, 그래도 없는 것은 공유 클론에 있어야 할 것이다(내용을 다 받지 않은 부분 클론 등). 쓰다가 알면 늦다.
      const files=changes.flatMap(d=>d.to && !d.to.startsWith("160000") ? [d.to.split(" ")[1]] : []);
      await repo.mine(["rev-list","--objects","--quiet","--stdin"],
        {stdin:[...(born ? [r.head] : []),r.index,r.work,...files,...sure.map(n=>"^"+n)].join("\n")+"\n"}).catch(()=>fail("missing-base",r.path));
      if (c) {
        if (await lockHeld(repo.index)) fail("git-operation",r.path+" index.lock");
        const leaving=new Set(changes.filter(d=>!d.to).map(d=>d.path));
        for (const d of changes) {
          // 일부러 담지 않은 파일과 git이 무시하는 파일은 지금 상태에 나타나지 않는다. 새 판과 같은 내용이 아니면 덮지 않는다.
          const b=c.hidden.has(d.path) ? d.path : d.from ? null : await blocked(dir,d.path,false,leaving,NONE,seen);
          if (b!==null && !(b===d.path && d.to && await equals(repo,d.path,d.to))) conflicts.add(r.path+"/"+b);
        }
      }
      if (r.branch!==null && !await branchFree(repo,r,c,alone ? repo.dir : dir,agreedAs)) { conflicts.add(r.path); return null; }
      return {r,c,repo,alone,cut,start:born || c ? r.head : names.get("refs/lively/work")??corrupt(),changes,refs:refs.map(([n,id])=>[n,id,had.get(n)??repo.zero])};
    };
    const plans:RepoPlan[]=[], drops:Captured[]=[];
    let lacking:unknown;
    const twins=new Map<string,PackedRepo>();
    for (const r of m.repos) {
      try {
        const before=new Set(conflicts);
        let p=await planRepo(r);
        if (o.aside!==undefined && conflicts.size>before.size) {
          const undo=()=>{ for (const x of conflicts) if (!before.has(x)) conflicts.delete(x); };
          undo();
          // 따로 둔 뒤 사람이 다른 가지로 바꿔 쓰고 있으면 그 가지를 옮기지 않는다.
          const spot=spots.find(s=>{ const c=s.repo && s.path===r.path ? cur.repos.get(s.at) : undefined, own=c && (r.branch===null ? c.branch===null : c.branch?.startsWith(r.branch+"-") && /^[0-9a-f]{6}$/.test(c.branch.slice(r.branch.length+1))); return own && (state(c)===state(r) || s.base && state(c)===state(s.base as PackedRepo)); });
          const into=spot && {...twinOf(r),path:spot.at,branch:cur.repos.get(spot.at)!.branch};
          p=into ? await planRepo(into,r,spot.base as PackedRepo|null??undefined) : null;
          if (into && conflicts.size===before.size) { twins.set(r.path,into); reused.set(r.path+"/",spot.at); }
          else { undo(); const t=twinOf(r); twins.set(r.path,t); p=await planRepo(t,r); }
        }
        if (p) plans.push(p);
      } catch (e) { if (e instanceof WorkspacePackError && e.code==="missing-base") lacking??=e; else throw e; }
    }
    // 저쪽에서 없앤 워크트리는 합의한 판 그대로이고 여기에만 있는 파일이 없을 때만 걷는다. 커밋은 공유 클론의 가지에 남는다.
    for (const b of agreedRepos) {
      const c=cur.repos.get(b.path);
      if (!c || m.repos.some(r=>r.path===b.path) || [...reused.values()].includes(b.path)) continue;
      if (state(c)===state(b) && c.repo.git!==c.repo.common && !c.sole && !await stat(join(c.repo.git,"locked"))) drops.push(c);
      else (o.aside===undefined ? conflicts : kept).add(b.path);
    }
    // 원래 저장소와 같은 곳에 붙었을 때만 그 가지가 원래 저장소에서 보인다.
    const joined=(p:string,t:PackedRepo)=>{ const was=cur.repos.get(p)?.repo.common, plan=plans.find(x=>x.r===t); return was!==undefined && (plan ? !plan.alone && plan.repo.common : cur.repos.get(t.path)?.repo.common)===was; };
    const notes=()=>({kept:[...kept].sort(order),aside:[...aside.keys(),...[...twins.keys()].map(p=>p+"/")].sort(order),
      ...(reused.size ? {at:Object.fromEntries(reused)} : {}),...(twins.size ? {branches:Object.fromEntries([...twins].flatMap(([p,t])=>joined(p,t) ? [[p,t.branch]] : []))} : {})});
    if (conflicts.size) return {digest:cur.manifest.digest,written:0,removed:0,conflicts:[...conflicts].sort(order),...notes(),placed:false};
    if (lacking) throw lacking;
    // 여기에만 있거나 여기서만 고친 것은 빼고, 목록의 것이 모두 그대로 놓였나.
    const settled=async(x:typeof cur)=>{
      const got=new Map(x.manifest.files.map(f=>[f.path,f])), skip=(path:string)=>kept.has(path) || aside.has(path);
      return m.files.every(f=>skip(f.path) || got.get(f.path)?.sha256===f.sha256 && got.get(f.path)!.exec===f.exec) &&
        m.repos.every(x0=>{ const r=twins.get(x0.path)??x0, c=x.repos.get(r.path); return kept.has(r.path) || c!==undefined && state(c)===state(r) && c.branch===r.branch; }) &&
        (await Promise.all(m.dirs.map(async d=>barred.has(d) || (await stat(at(d)))?.isDirectory()))).every(Boolean);
    };
    // 놓을 자리가 겹친 파일은 새 폴더에 원래 경로 그대로 둔다. 이미 있는 이름이면 그 사이 다시 한 것이라 같은 자리에 덮는다.
    for (const f of aside.values()) if (have.get(reused.get(f.path)??"")?.sha256!==f.sha256) put.push({...f,path:reused.get(f.path)??besides(f.path)});

    const sources=new Map<string,string>();
    await pool(new Map(put.map(f=>[f.sha256,f])).values(),4,async f=>{ sources.set(f.sha256,await take(f.sha256,f.size)); });

    // ③ 여기부터 쓴다. 언제 끊겨도 파일마다 옛 판이거나 새 판이고, 무엇을 쓰던 중이었는지가 먼저 남아 있다.
    const wanted=new Set(m.dirs), empty=[...new Set([...(base?.dirs??[]),...(pending?.dirs??[])])].filter(d=>!wanted.has(d) && folders.has(d)).sort(order).reverse();
    const fresh=m.dirs.filter(d=>!folders.has(d) && !barred.has(d));
    const tidy=async(v:Local)=>{
      for (const {repo} of cur.repos.values()) for (const f of [repo.index,join(repo.common,"shallow")]) await freeLock(f);
      for (const n of await readdir(at(LOCAL)).catch(()=>[])) if (STAGE.test(n)) await rm(at(LOCAL,n),{recursive:true,force:true,maxRetries:5});
      await writeLocal(root,v);
      await rmdir(at(LOCAL)).catch(()=>{ /* 다른 기록이 있으면 둔다 */ });
    };
    const before=[...put.flatMap(f=>have.get(f.path)??[]),...[...gone].map(p=>have.get(p)!)];
    const record:Local["pending"]={to:m.digest,mark,files:[...new Set([...(pending?.files??[]),...[...before,...m.files].map(versionKey)])],dirs:empty,
      repos:m.repos.map(r=>{
        const p=plans.find(x=>x.r===r);
        return {path:r.path,from:p?.c ? state(p.c) : "",head:[r.head,p?.c?.head??p?.start??r.head],index:[r.index,p?.c?.index??EMPTY[r.head.length===64 ? "sha256" : "sha1"]],work:r.work,old:(p?.changes??[]).map(d=>d.from+"\t"+d.path)};
      })};
    // 다 놓았으면 놓은 판만 남긴다. 쓰기 전의 내용까지 남기면 사람이 일부러 되돌린 파일을 옛것으로 보고 덮는다.
    const left=(x:typeof cur,placed:boolean):Local["pending"]=>x.manifest.digest===m.digest ? undefined : !placed ? record :
      {to:m.digest,mark,done:true,files:m.files.map(versionKey),dirs:[],repos:m.repos.map(r=>({path:r.path,from:state(r),head:[r.head],index:[r.index],work:r.work,old:[]}))};
    if (!put.length && !gone.size && !mode.length && !plans.length && !drops.length && !empty.length && !fresh.length) {
      const placed=await settled(cur);
      await tidy({...local,pending:left(cur,placed)});
      return {digest:cur.manifest.digest,written:0,removed:0,conflicts:[],...notes(),placed};
    }
    const guard=async(path:string)=>{
      const st=await stat(path);
      if (st && !st.isDirectory() && Number(st.ctimeNs/1_000_000n)>since) fail("changed-while-reading",path.slice(root.length+1));
      return st;
    };
    const stage=at(LOCAL,"restore-"+hex());
    let written=0, removed=0;
    await writeLocal(root,{...local,pending:record});
    try {
      await mkdir(stage);
      for (const p of cur.litter) await rm(at(p),{force:true});
      for (const p of gone) if (await guard(at(p))) { await unlink(at(p)); removed++; }
      for (const d of empty) if (await vanishes(root,d,NONE).catch(()=>false)) await clearFolders(at(d));
      for (const c of drops) {
        await move(c.repo.dir,join(stage,hex()));
        await c.repo.user(["worktree","remove","--force",c.repo.dir],{cwd:c.repo.common,env:{GIT_DIR:c.repo.common}});
        removed++;
      }
      for (const p of plans) {
        await install(p,at(p.r.path),stage,scratch,guard);
        written+=p.changes.filter(d=>d.to).length;
        removed+=p.changes.filter(d=>!d.to).length;
      }
      for (const d of fresh.sort(order)) await mkdir(at(d),{recursive:true});
      // 새 파일의 권한은 이 프로세스의 umask를 따르고, 이미 있던 파일의 권한은 넓히지 않는다.
      await writeFile(join(scratch,"umask"),"",{mode:0o777});
      const open=Number((await stat(join(scratch,"umask")))!.mode)&0o777;
      const bits=(old:BigIntStats|null,exec:boolean)=>{
        const base=(old ? Number(old.mode)&0o777 : open)&0o666;
        return exec ? base|(base&0o444)>>2 : base;
      };
      await pool(put,8,async f=>{
        const to=at(f.path), old=await guard(to), tmp=join(dirname(to),".lively-restore-"+hex());
        if (old?.isDirectory()) await clearFolders(to);
        await mkdir(dirname(to),{recursive:true});
        try {
          await copyFile(sources.get(f.sha256)!,tmp,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);
          await chmod(tmp,bits(old?.isFile() ? old : null,f.exec));
          await move(tmp,to);
        } catch (e) { await rm(tmp,{force:true}); throw e; }
        written++;
      });
      for (const f of mode) { await chmod(at(f.path),bits(await stat(at(f.path)),f.exec)); written++; }
    } catch (e) { await rm(stage,{recursive:true,force:true}).catch(()=>{ /* 다음에 치운다 */ }); throw e; }

    let after=await look(blank());
    const learned=blank(), got=new Map(after.manifest.files.map(f=>[f.path,f]));
    if (after.manifest.digest!==m.digest) {
      for (const f of m.files) { const g=got.get(f.path); if (g?.sha256===f.sha256 && g.exec!==f.exec) learned.exec.push([f.path,g.exec,f.exec]); }
      for (const r of m.repos) if (!kept.has(r.path)) {
        const path=twins.get(r.path)?.path??r.path, c=after.repos.get(path), one:LocalRepo={path,raw:[],modes:[]};
        if (c) for (const d of await diff(c.repo,c.work,r.work)) if (d.from && d.to) {
          const [m1,o1]=d.from.split(" "), [m2,o2]=d.to.split(" ");
          if (o1!==o2) one.raw.push([d.path,c.tracked.get(d.path)?.id??""]);
          if (m1!==m2) one.modes.push([d.path,m1,m2]);
        }
        if (one.raw.length || one.modes.length) learned.repos.push(one);
      }
    }
    if (learned.exec.length || learned.repos.length) after=await look(learned);
    const placed=await settled(after);
    await tidy({...learned,pending:left(after,placed)});
    return {digest:after.manifest.digest,written,removed,conflicts:[],...notes(),placed};
  });
}

async function equals(repo:Repo,path:string,to:string):Promise<boolean> {
  if (!to.startsWith("100") || !(await stat(join(repo.dir,path)))?.isFile()) return false;
  const id=to.split(" ")[1];
  return (await repo.mine(["hash-object","--",path])).trim()===id || (await repo.mine(["hash-object","--no-filters","--",path])).trim()===id;
}

// 가지를 옮겨도 되는가. 다른 작업 폴더가 쓰고 있거나, 옮기면 어디에서도 닿지 않게 되는 커밋이 있으면 안 된다.
async function branchFree(repo:Repo,r:PackedRepo,c:Captured|undefined,dir:string,agreed:PackedRepo|undefined):Promise<boolean> {
  const ref="refs/heads/"+r.branch, here=c?.branch===r.branch;
  if (here && c.head===r.head) return true;
  let place="";
  for (const l of lines(await repo.user(["worktree","list","--porcelain"]))) {
    if (l.startsWith("worktree ")) place=l.slice(9);
    if (l!=="branch "+ref) continue;
    // 폴더만 사라진 등록은 쓰는 사람이 없다. 상위 폴더까지 안 보이면 다른 곳에서 살아 있을 수 있다.
    const real=await realpath(place).catch(()=>null);
    if (real!==dir && (real!==null || !await stat(dirname(place)))) return false;
  }
  if (here) return true;
  const refs=lines(await repo.user(["for-each-ref","--format=%(objectname) %(refname)",ref,"refs/remotes/origin"])).map(l=>l.split(" "));
  const now=refs.find(([,name])=>name===ref)?.[0];
  if (now===undefined || now===r.head || now===agreed?.head) return true;
  if (r.head===repo.zero) return false;
  const safe=[r.head,...refs.filter(([,name])=>name.startsWith("refs/remotes/")).map(([id])=>id)];
  return !(await repo.mine(["rev-list","-n","1","--ignore-missing","--stdin"],{stdin:[now,...safe.map(id=>"^"+id)].join("\n")+"\n"})).trim();
}

// 준비한 파일을 제자리로 옮긴다. 이름만 바꾸므로 반쯤 쓰인 파일이 남지 않는다.
async function graft(from:string,to:string,guard:(path:string)=>Promise<BigIntStats|null>):Promise<void> {
  for (const e of await readdir(from,{withFileTypes:true})) {
    const a=join(from,e.name), b=join(to,e.name), st=await guard(b);
    if (e.isDirectory() && st?.isDirectory()) { await graft(a,b,guard); continue; }
    if (st?.isDirectory()) await clearFolders(b);
    await move(a,b);
  }
}

// 순서는 객체, 파일, 색인, 가지다. 가지를 옮기기 전에 끊기면 옛 커밋 위의 수정으로 남고, 다시 부르면 이어진다.
// 따로 만드는 저장소(alone)는 준비 폴더에서 다 만든 뒤 마지막에 자리로 옮긴다.
async function install(p:RepoPlan,place:string,stage:string,scratch:string,guard:(path:string)=>Promise<BigIntStats|null>):Promise<void> {
  const {r}=p, dir=p.alone ? await initRepo(join(stage,hex()),r) : place;
  let repo=p.alone ? await openRepo(scratch,dir,r.path) : p.repo;
  // 이미 풀어 확인한 팩을 그대로 옮긴다. git은 idx가 있어야 팩을 읽으므로 idx를 마지막에 놓는다.
  const packs=join(p.repo.own,"objects/pack"), shelf=join(repo.objects,"pack");
  for (const n of (await readdir(packs).catch(()=>[])).sort((x,y)=>Number(x.endsWith(".idx"))-Number(y.endsWith(".idx")))) if (!await stat(join(shelf,n))) {
    const tmp=join(shelf,"tmp_lively_"+hex());
    await mkdir(shelf,{recursive:true});
    await copyFile(join(packs,n),tmp,constants.COPYFILE_FICLONE);
    await move(tmp,join(shelf,n));
  }
  if (p.cut.length) {
    const file=join(repo.common,"shallow"), old=lines(await readFile(file,"utf8").catch((e:unknown)=>{ if (absent(e)) return ""; throw e; }));
    if (p.cut.some(id=>!old.includes(id))) {
      await writeFile(file+".lively",[...new Set([...old,...p.cut])].join("\n")+"\n");
      await replaceLocked(file,file+".lively",r.path);
    }
  }
  if (p.alone && r.clone) {
    // 가지마다 파일을 만들면 윈도우나 맥이 만들지 못하는 이름이 있다. git clone처럼 한 파일에 적는다.
    const {head,upstream}=r.clone, origin=join(repo.common,"refs/remotes/origin");
    await writeFile(join(repo.common,"packed-refs"),p.refs.map(([n,id])=>id+" refs/"+n+"\n").join(""));
    if (p.refs.some(([n])=>n==="remotes/origin/"+head)) { await mkdir(origin,{recursive:true}); await writeFile(join(origin,"HEAD"),"ref: refs/remotes/origin/"+head+"\n"); }
    if (r.branch!==null && upstream!==null) await writeFile(join(repo.common,"config"),"[branch "+quoted(r.branch)+"]\n\tremote = origin\n\tmerge = "+quoted("refs/heads/"+upstream)+"\n",{flag:"a"});
  }
  if (!p.c && await stat(place)) await clearFolders(place);
  if (!p.c) await mkdir(dirname(place),{recursive:true});
  if (!p.c && !p.alone) {
    // 같은 자리에 폴더 없는 옛 등록이 남아 있어도 다시 만든다. 다른 자리의 등록은 건드리지 않는다.
    await repo.user(["worktree","add","--no-checkout","--detach","--force","--force",dir,p.start]);
    repo=await openRepo(scratch,dir,r.path);
  }
  const put=p.changes.filter(d=>d.to).map(d=>d.path);
  if (put.length) {
    const tree=join(stage,hex()), env={GIT_INDEX_FILE:join(repo.own,"restore"),GIT_WORK_TREE:tree};
    await mkdir(tree);
    await repo.mine(["read-tree",r.work],{cwd:tree,env});
    await repo.mine(["checkout-index","-f","-z","--stdin"],{cwd:tree,env,stdin:nul(put)});
    for (const d of p.changes) if (!d.to) await dropFile(dir,d.path,guard);
    await graft(tree,dir,guard);
  } else for (const d of p.changes) await dropFile(dir,d.path,guard);

  if (!p.c || p.c.index!==r.index || p.changes.length || !await stat(repo.index)) {
    // 같은 항목의 시각과 assume-unchanged 같은 표시는 그대로 둔다. 작업 폴더는 이미 바꿨으므로 색인과 맞는지 보지 않는다(-i).
    const next=join(repo.own,"next"), env={GIT_INDEX_FILE:next}, had=await copyIndex(repo.index,next);
    await repo.mine(["read-tree",...(had ? ["-i","-m"] : []),r.index],{env});
    await repo.mine(["update-index","-q","--refresh"],{env,ok:[0,1]});
    await copyIndex(next,repo.index+".lively");
    await replaceLocked(repo.index,repo.index+".lively",r.path);
  }
  const why=["-m","lively: workspace restore"], moved=repo.head!==r.head || repo.branch!==r.branch;
  if (r.branch===null) { if (moved) await repo.user(["update-ref","--no-deref",...why,"HEAD",r.head]); }
  else {
    if (moved && r.head!==repo.zero) await repo.user(["update-ref",...why,"refs/heads/"+r.branch,r.head]);
    if (repo.branch!==r.branch) await repo.user(["symbolic-ref",...why,"HEAD","refs/heads/"+r.branch]);
  }
  // 추적 가지는 다음 fetch로도 맞는다. 여기서 막혔다고 되살리기를 실패로 두지 않는다.
  if (p.c && p.refs.length) await repo.user(["update-ref",...why,"-z","--stdin"],{stdin:p.refs.map(([n,id,old])=>"update refs/"+n+"\0"+id+"\0"+old+"\0").join("")})
    .catch((e:unknown)=>{ if (!(e instanceof WorkspacePackError)) throw e; });
  if (p.alone) await move(dir,place);
}

async function dropFile(dir:string,path:string,guard:(path:string)=>Promise<BigIntStats|null>):Promise<void> {
  const st=await guard(join(dir,path));
  if (st?.isDirectory()) await rmdir(join(dir,path)).catch(()=>{ /* 내용이 있는 하위 모듈은 둔다 */ });
  else if (st) await unlink(join(dir,path));
  for (let d=dirname(path);d!==".";d=dirname(d)) {
    const left=await rmdir(join(dir,d)).then(()=>false,()=>true);
    if (left) return;
  }
}

// 받는 쪽의 공유 클론에 필요한 커밋이 없으면 origin에서 한 번 받는다. 여기서만 사용자의 자격 증명과 전역 설정을 그대로 쓴다.
export async function fetchNeeds(dir:string,r:PackedRepo,tmp:string):Promise<void> {
  await withScratch(tmp,async scratch=>{
    const repo=await openRepo(scratch,await realpath(dir),r.path);
    if (!await lacks(repo,wantedCommits(r))) return;
    await repo.user(["fetch","--quiet","--no-recurse-submodules","origin"],{env:{GIT_CONFIG_NOSYSTEM:undefined,...parentEnv(k=>/^GIT_(?:SSH|ASKPASS|CONFIG_)/i.test(k))}})
      .catch((e:Error)=>fail("missing-base",r.path+" "+e.message));
  });
}
