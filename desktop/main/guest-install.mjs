// #6683 #6684 배포물의 해시는 서명된 앱 안에서만 읽는다. 원격 경로와 크기도 이 명세에 고정한다.
// 릴리스에 맞는 게스트 파일이 없을 때는 기기에 아무것도 설치하지 않는다.
import { createHash,randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { downloadPackage,materialize,signedBundle } from "./guest-download.mjs";
import { mkdir,readFile,realpath,stat,writeFile,unlink,lstat,open } from "node:fs/promises";
import { join } from "node:path";
import { macGuest,provisionWindowsGuest,windowsGuest,mountFingerprint } from "./guest-platforms.mjs";
import { checkWhpx,whpxPackage } from "./guest-bundle.mjs";
import { whpxGuest } from "./guest-whpx.mjs";
import { verifyFolders } from "./guest-host.mjs";

const digestRE=/^[a-f0-9]{64}$/;
export async function guestPackage({platform=process.platform,arch=process.arch,resources=process.resourcesPath,
  signed=signedBundle,manifest=key=>readFile(new URL("./guest-"+key+".json",import.meta.url),"utf8")}={}) {
  const key=platform+"-"+arch;
  if (!["win32-x64","darwin-arm64"].includes(key) || !resources) return null;
  let record,raw;
  try { raw=await manifest(key);record=JSON.parse(raw); }
  catch (e) { if (e.code==="ENOENT") return null; throw e; }
  if (key==="win32-x64" && record.version===2 && record.backend==="whpx") {
    return whpxPackage(join(resources,"guest",key),record);
  }
  if (record.version!==1 || !digestRE.test(record.imageSha256) || !digestRE.test(record.helperSha256)) throw Error("bad-manifest");
  const dir=join(resources,"guest",key);
  const image=join(dir,platform==="darwin"?"linux.img":"linux.vhdx");
  const binary=join(dir,"bin",platform==="darwin"?"limactl":"guestctl.exe");
  const pkg={platform,image,binary,imageSha256:record.imageSha256,helperSha256:record.helperSha256};
  if (record.downloads===undefined) return pkg;
  if (!await signed(platform,resources)) {
    try { return (await lstat(binary)).isFile() && (await lstat(image)).isFile()?pkg:null; }
    catch (e) { if (e.code==="ENOENT") return null;throw e; }
  }
  if (raw!==await manifest(key)) throw Error("changed-manifest");
  return downloadPackage(pkg,key,record.downloads);
}

export async function verifyArtifact(path,expected,signal) {
  signal?.throwIfAborted();
  const before=await lstat(path,{bigint:true});
  if (!before.isFile() || await realpath(path)!==path) throw Error("missing-artifact");
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try {
    const same=info=>["dev","ino","ctimeNs","size"].every(k=>info[k]===before[k]);
    if (!same(await file.stat({bigint:true}))) throw Error("changed-artifact");
    const hash=createHash("sha256");
    for await (const data of file.createReadStream({signal,autoClose:false})) hash.update(data);
    if (hash.digest("hex")!==expected) throw Error("wrong-artifact");
    if (!same(await lstat(path,{bigint:true})) || await realpath(path)!==path) throw Error("changed-artifact");
  } finally { await file.close(); }
}

function protect(machine,checkCache,checkClaim) {
  return Object.fromEntries(Object.entries(machine).map(([name,action])=>[name,async (...args)=>{
    await checkCache?.(name==="start");
    await checkClaim();
    return action(...args);
  }]));
}

// 같은 VM이라도 기동 시도마다 별도 기록이다. 사전 기록에는 종료 권한이 없으며
// 기동 성공을 확인한 프로세스만 자신이 만든 파일에 확인 표시를 더한다.
function bootRecord(file,claim,active=false) {
  let raw=JSON.stringify(claim);
  const check=async()=>{
    if (await realpath(file)!==file || await readFile(file,"utf8")!==raw) throw Error("changed-claim");
  };
  return {
    async checkClaim() { if (active) await check(); },
    async claim() {
      await writeFile(file,raw,{flag:"wx",mode:0o600,flush:true});
      active=true;
    },
    async confirm() {
      await check();
      const handle=await open(file,constants.O_RDWR|(constants.O_NOFOLLOW??0));
      try {
        if ((await handle.stat()).nlink!==1 || await handle.readFile("utf8")!==raw) throw Error("changed-claim");
        const marked=Buffer.from(JSON.stringify({...claim,confirmed:true}));
        if ((await handle.write(marked,0,marked.length,0)).bytesWritten!==marked.length) throw Error("incomplete-claim");
        await handle.sync();
        raw=marked.toString("utf8");
      } finally { await handle.close(); }
      await check();
    },
    async clear() { await check();await unlink(file); },
  };
}

// 이 디렉터리는 앱 전용이다. 사용자 동의는 프로세스 수명까지만 유효하며 파일에는 VM 신원만 남긴다.
// 앱을 다시 열 때 검증되지 않은 기존 VM의 기동 설정이나 폴더를 이어받지 않는다.
export async function installGuest({pkg,root,folders=[],signal,verify=verifyArtifact,request}) {
  if (!pkg || !["darwin","win32"].includes(pkg.platform)) throw Error("unavailable");
  if (pkg.platform==="win32" && folders.length) throw Error("win-folder-unsupported");
  await verifyFolders(folders);
  signal?.throwIfAborted();
  await mkdir(root,{recursive:true,mode:0o700});
  const dir=await stat(root);
  // 디렉터리 소유권은 설치할 이미지의 종류와 무관하게 호스트 파일 시스템에서 검사한다.
  if (await realpath(root)!==root || !dir.isDirectory() ||
      (process.platform!=="win32" && (dir.uid!==process.getuid() || (dir.mode&0o077)!==0))) throw Error("unsafe-root");
  if (pkg.backend==="whpx") {
    // 전용 자식 프로세스와 휘발성 디스크만 있다. 예전 Hyper-V VM의 회수 기록을 건드리지 않는다.
    const check=await checkWhpx(pkg,verify,signal);
    const machine=whpxGuest({dir:pkg.dir,signal});
    return {...machine,start:async()=>{ await check();return machine.start(); }};
  }
  const original=pkg;
  pkg=await materialize({pkg,root,signal,request,verify});
  if (pkg.binary===original.binary) await verify(pkg.binary,pkg.helperSha256,signal);
  if (pkg.image===original.image) await verify(pkg.image,pkg.imageSha256,signal);
  await verifyFolders(folders);
  signal?.throwIfAborted();
  const record=join(root,"instance.json");
  let profile,newlyProvisioned=false;
  try {
    if (await realpath(record)!==record) throw Error("unsafe-profile");
    profile=JSON.parse(await readFile(record,"utf8"));
  } catch (err) {
    if (err.code!=="ENOENT") throw err;
    const name="liv-"+randomBytes(6).toString("hex");
    const id=pkg.platform==="win32"?await provisionWindowsGuest({name,home:join(root,name),image:pkg.image}):null;
    profile={name,id,imageSha256:pkg.imageSha256};
    newlyProvisioned=pkg.platform==="win32";
    await writeFile(record,JSON.stringify(profile),{flag:"wx",mode:0o600});
  }
  if (!/^liv-[a-f0-9]{12}$/.test(profile.name) || profile.imageSha256!==pkg.imageSha256) throw Error("image-changed");
  if (pkg.platform==="darwin") await mkdir(join(root,"vz"),{recursive:true,mode:0o700});
  const machine=pkg.platform==="darwin"?
    macGuest({...pkg,name:profile.name,home:join(root,"vz"),mounts:folders}):
    windowsGuest({id:profile.id,home:join(root,profile.name),binary:pkg.binary,newlyProvisioned});
  // 부팅 전에 기록한다. 완료 여부를 모르는 동안 다음 설치가 이 기록을 덮지 못한다.
  const claim={bootId:randomBytes(16).toString("hex"),name:profile.name,cacheId:pkg.download?.id,imageSha256:profile.imageSha256,folders:folders.length,
    writable:folders.some(m=>m.write),mountHash:mountFingerprint(folders)};
  const file=join(root,"reclaim.json");
  const {checkClaim,...recordActions}=bootRecord(file,claim);
  return {...protect(machine,pkg.checkCache,checkClaim),...recordActions};
}

// 재기동 시 실행을 재개하거나 이전 동의를 복원하지 않는다. 설치한 도구·VM의 신원과
// 연결 목록을 일치시킨 뒤 상태 확인, 유휴 종료, 연결 해제만 허용한다.
export async function recoverGuest({root,bundle=guestPackage,verify=verifyArtifact,mac=macGuest,win=windowsGuest}) {
  const file=join(root,"reclaim.json");
  let claim;
  try { claim=JSON.parse(await readFile(file,"utf8")); }
  catch (err) { if (err.code==="ENOENT") return null;throw err; }
  let pkg=await bundle();
  const record=join(root,"instance.json");
  if (!pkg || pkg.backend==="whpx" || await realpath(root)!==root || await realpath(file)!==file ||
      await realpath(record)!==record) throw Error("missing-runtime");
  const profile=JSON.parse(await readFile(record,"utf8"));
  if (!/^liv-[a-f0-9]{12}$/.test(profile.name) || claim.name!==profile.name ||
      claim.imageSha256!==profile.imageSha256 || !digestRE.test(claim.mountHash) ||
      !Number.isSafeInteger(claim.folders) || claim.folders<0 || typeof claim.writable!=="boolean") throw Error("invalid-claim");
  const original=pkg;
  pkg=await materialize({pkg,root,verify,recover:true,recoveryId:claim.cacheId});
  if (pkg.binary===original.binary) await verify(pkg.binary,pkg.helperSha256);
  const machine=pkg.platform==="darwin"?
    mac({...pkg,name:profile.name,home:join(root,"vz"),recoveryHash:claim.mountHash}):
    win({id:profile.id,home:join(root,profile.name),binary:pkg.binary});
  const {clear,checkClaim}=bootRecord(file,claim,true);
  const {status,snapshot,stop,detach}=protect(machine,pkg.checkCache,checkClaim);
  const confirmed=claim.confirmed===true && typeof claim.bootId==="string" && /^[a-f0-9]{32}$/.test(claim.bootId);
  return {machine:confirmed?{status,snapshot,stop,detach,clear}:{status,clear},
    confirmed,folders:claim.folders,writable:claim.writable};
}
