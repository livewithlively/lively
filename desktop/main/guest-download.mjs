// 다운로드 명세는 앱 내부에서만 읽는다. 캐시는 전용 위치에 완성본 단위로 공개한다.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat,realpath,readdir,mkdir,mkdtemp,rename,rm } from "node:fs/promises";
import { dirname,join } from "node:path";
import { fileURLToPath } from "node:url";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";

export async function signedBundle(platform,resources) {
  // Windows는 서명된 실행 파일과 app.asar 무결성을 함께 검증할 때까지 원격 설치를 끈다.
  if (platform!=="darwin" || process.platform!==platform || process.defaultApp ||
      !process.versions.electron || resources!==process.resourcesPath ||
      dirname(fileURLToPath(import.meta.url))!==join(resources,"app.asar","main")) return false;
  const app=dirname(dirname(resources));
  if (await realpath(app)!==app || !app.endsWith(".app")) return false;
  await promisify(execFile)("/usr/bin/codesign",["--verify","--deep","--strict",
    "-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists",app],{timeout:30_000});
  return true;
}

// downloads 항목은 {path,url,size,sha256}이다. size는 압축되지 않은 응답 바이트 수다.
// 주 이미지·도구 항목의 sha256은 기존 imageSha256·helperSha256과도 같아야 한다.
const MiB=1024*1024;
const agent="share/lima/lima-guestagent.Linux-aarch64";
const template="share/lima/templates/ubuntu-24.04.yaml";
const authorized=new WeakSet();
const trusted=new WeakSet();
const pending=new Set();
export function downloadPackage(pkg,key,files) {
  const mac=pkg.platform==="darwin";
  const image=mac?"linux.img":"linux.vhdx",helper=mac?"bin/limactl":"bin/guestctl.exe";
  if (!Array.isArray(files) || !files.length || files.length>64) throw Error("bad-download");
  const byPath=new Map(),urls=new Set(),names=new Set();
  let bytes=0;
  for (const file of files) {
    const {path,url,size,sha256}=file??{};
    const prefix="https://app.lvly.io/desktop/guest/"+key+"/";
    if (typeof path!=="string" || typeof url!=="string" || !url.startsWith(prefix) ||
        !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/.test(url.slice(prefix.length)) ||
        (path!==image && path!==helper && !(mac && /^share\/lima\/([a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(path))) ||
        urls.has(url) || names.has(path.toLowerCase()) || typeof sha256!=="string" || !/^[a-f0-9]{64}$/.test(sha256) ||
        !Number.isSafeInteger(size) || size<1 || size>(path===image?8192:256)*MiB ||
        (path===image && sha256!==pkg.imageSha256) || (path===helper && sha256!==pkg.helperSha256)) throw Error("bad-download");
    byPath.set(path,Object.freeze({path,url,size,sha256}));
    urls.add(url);
    names.add(path.toLowerCase());
    bytes+=size;
  }
  if (bytes>8704*MiB || (mac && [...byPath.keys()].some(p=>p!==image) &&
      (!byPath.has(helper) || !byPath.has(template) || !(byPath.has(agent)||byPath.has(agent+".gz"))))) throw Error("incomplete-download");
  const entries=Object.freeze([...byPath.values()]);
  // 출처의 주소나 명세 순서가 달라져도 내용이 같으면 같은 파일을 쓴다.
  const content=entries.map(({path,size,sha256})=>[path,size,sha256]).sort(([a],[b])=>a<b?-1:a>b?1:0);
  const id=createHash("sha256").update(JSON.stringify([key,content])).digest("hex");
  const result=Object.freeze({...pkg,download:Object.freeze({entries,image,helper,bytes,id})});
  trusted.add(result);
  return result;
}

// 승인 후 준비를 한 번만 시도한다. 회수와 자동 재시도는 여기로 들어오지 않는다.
export function authorizeGuestDownload(pkg) {
  if (trusted.has(pkg)) authorized.add(pkg);
}

async function exists(path) {
  try { await lstat(path);return true; }
  catch (e) { if (e.code==="ENOENT") return false;throw e; }
}
async function checkBundledFile(path) {
  if (await realpath(path)!==path || !(await lstat(path)).isFile()) throw Error("invalid-bundle");
}
async function privateDirectory(path) {
  const dir=await lstat(path);
  if (!dir.isDirectory() || await realpath(path)!==path || (process.platform!=="win32" &&
      (dir.uid!==process.getuid() || (dir.mode&0o077)!==0))) throw Error("unsafe-cache");
}
// 먼저 해시와 파일 신원을 함께 확인한다. 이후 동작 직전마다 동일한 파일 집합인지
// 재확인하되 수 GB 디스크 전체를 상태 조회마다 다시 해시하지 않는다.
async function checkTree(dir,entries,verify,signal,skipImage,previous) {
  const stamps=new Map();
  const files=new Map(entries.filter(e=>e.path!==skipImage).map(e=>[e.path,e]));
  const folders=new Set(entries.flatMap(e=>e.path.split("/").slice(0,-1).map((_,i)=>e.path.split("/").slice(0,i+1).join("/"))));
  async function walk(base,relative) {
    await privateDirectory(base);
    for (const name of await readdir(base)) {
      const path=relative+name, target=join(base,name);
      if (folders.has(path)) { await walk(target,path+"/");continue; }
      // 원본 이미지는 새로 기동할 때만 읽는다. 회수 중에는 없거나 달라져도 무관하다.
      if (path===skipImage) continue;
      const entry=files.get(path);
      const info=await lstat(target,{bigint:true});
      if (!entry || !info.isFile() || info.nlink!==1n || info.size!==BigInt(entry.size)) throw Error("unsafe-cache");
      const stamp=[info.dev,info.ino,info.ctimeNs,info.mtimeNs,info.mode].join("/");
      if (previous) {
        if (previous.get(path)!==stamp) throw Error("changed-cache");
      } else await verify(target,entry.sha256,signal);
      stamps.set(path,stamp);
      files.delete(path);
    }
  }
  await walk(dir,"");
  if (files.size) throw Error("incomplete-cache");
  return stamps;
}
async function receive(dir,item,executable,signal,request) {
  const path=join(dir,item.path);
  await mkdir(dirname(path),{recursive:true,mode:0o700});
  await privateDirectory(dirname(path));
  signal.throwIfAborted();
  const response=await request(item.url,{signal,redirect:"error",credentials:"omit",referrerPolicy:"no-referrer",
    headers:{"Accept-Encoding":"identity"}});
  const length=response.headers.get("content-length");
  if (response.status!==200 || response.redirected || (response.url && response.url!==item.url) ||
      !response.body || (length!==null && length!==String(item.size)) ||
      ![null,"identity"].includes(response.headers.get("content-encoding"))) {
    await response.body?.cancel();
    throw Error("invalid-response");
  }
  let size=0;
  const digest=createHash("sha256");
  await pipeline(response.body,new Transform({transform(data,_,next){
    size+=data.length;
    if (size>item.size) return next(Error("oversized-download"));
    digest.update(data);
    next(null,data);
  }}),createWriteStream(path,{flags:"wx",mode:executable?0o700:0o600}),{signal});
  if (size!==item.size || digest.digest("hex")!==item.sha256) throw Error("wrong-download");
}

export async function materialize({pkg,root,signal,request=fetch,verify,recover=false,recoveryId}) {
  if (!pkg.download) return pkg;
  if (!trusted.has(pkg) || (!recover && !authorized.delete(pkg))) throw Error("consent-required");
  const {entries,id,image,helper}=pkg.download;
  // 회수 기록은 위치만 정한다. 실행 도구와 부속 파일은 반드시 새 앱의 해시로 검증한다.
  if (recoveryId!==undefined && (!recover || typeof recoveryId!=="string" || !/^[a-f0-9]{64}$/.test(recoveryId))) throw Error("invalid-cache-id");
  const cache=join(root,"artifacts-"+(recoveryId??id));
  if (pending.has(cache)) throw Error("download-busy");
  pending.add(cache);
  let temp,stamps;
  try {
    signal?.throwIfAborted();
    await privateDirectory(root);
    const needBinary=!(await exists(pkg.binary));
    const needImage=!recover && !(await exists(pkg.image));
    if (!needBinary) {
      await checkBundledFile(pkg.binary);
      if (!recover && pkg.platform==="darwin") {
        const dir=dirname(dirname(pkg.binary));
        await checkBundledFile(join(dir,template));
        const path=join(dir,agent);
        await checkBundledFile(await exists(path)?path:path+".gz");
      }
    }
    if (!needImage && !recover) await checkBundledFile(pkg.image);
    if (!needBinary && !needImage) return pkg;
    const wanted=entries.filter(e=>e.path===image?needImage:needBinary);
    if ((needImage&&!wanted.some(e=>e.path===image)) || (needBinary&&!wanted.some(e=>e.path===helper))) throw Error("missing-download");
    if (!(await exists(cache))) {
      if (recover) throw Error("missing-cache");
      temp=await mkdtemp(join(root,".guest-"));
      const deadline=AbortSignal.timeout(30*60*1000);
      const stop=signal?AbortSignal.any([signal,deadline]):deadline;
      for (const item of wanted) await receive(temp,item,item.path===helper,stop,request);
      stamps=await checkTree(temp,wanted,verify,stop);
      stop.throwIfAborted();
      await privateDirectory(root);
      if (await exists(cache)) throw Error("duplicate-cache");
      stop.throwIfAborted();
      await rename(temp,cache);
      temp=null;
    }
    // 회수할 때는 대용량 원본 이미지의 유무와 관계없이 실행 도구만 필요하다.
    if (!stamps) stamps=await checkTree(cache,wanted,verify,signal,recover?image:undefined);
    const checkCache=async(starting=true)=>{
      await privateDirectory(root);
      await checkTree(cache,wanted,null,null,starting&&!recover?undefined:image,stamps);
    };
    await checkCache();
    return {...pkg,checkCache,binary:needBinary?join(cache,helper):pkg.binary,image:needImage?join(cache,image):pkg.image};
  } finally {
    pending.delete(cache);
    if (temp) {
      await privateDirectory(root);
      await rm(temp,{recursive:true,force:true});
    }
  }
}
