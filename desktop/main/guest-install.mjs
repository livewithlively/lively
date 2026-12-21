// #6683 #6684 배포물의 해시는 서명된 앱 안에서만 읽는다. 원격 URL과 웹에서 넘어오는 실행 경로는 없다.
// 릴리스에 맞는 게스트 파일이 없을 때는 기기에 아무것도 설치하지 않는다.
import { createHash,randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir,readFile,realpath,stat,writeFile,unlink } from "node:fs/promises";
import { join } from "node:path";
import { macGuest,provisionWindowsGuest,windowsGuest,mountFingerprint } from "./guest-platforms.mjs";
import { verifyFolders } from "./guest-host.mjs";

const digestRE=/^[a-f0-9]{64}$/;
export async function guestPackage({platform=process.platform,arch=process.arch,resources=process.resourcesPath,
  manifest=key=>readFile(new URL("./guest-"+key+".json",import.meta.url),"utf8")}={}) {
  const key=platform+"-"+arch;
  if (!["win32-x64","darwin-arm64"].includes(key) || !resources) return null;
  let record;
  try { record=JSON.parse(await manifest(key)); }
  catch (e) { if (e.code==="ENOENT") return null; throw e; }
  if (record.version!==1 || !digestRE.test(record.imageSha256) || !digestRE.test(record.helperSha256)) throw Error("bad-manifest");
  const dir=join(resources,"guest",key);
  const image=join(dir,platform==="darwin"?"linux.img":"linux.vhdx");
  const binary=join(dir,"bin",platform==="darwin"?"limactl":"guestctl.exe");
  return {platform,image,binary,imageSha256:record.imageSha256,helperSha256:record.helperSha256};
}

export async function verifyArtifact(path,expected,signal) {
  if (await realpath(path)!==path || !(await stat(path)).isFile()) throw Error("missing-artifact");
  const hash=createHash("sha256");
  for await (const data of createReadStream(path,{signal})) hash.update(data);
  if (hash.digest("hex")!==expected) throw Error("wrong-artifact");
}

// 이 디렉터리는 앱 전용이다. 사용자 동의는 프로세스 수명까지만 유효하며 파일에는 VM 신원만 남긴다.
// 앱을 다시 열 때 검증되지 않은 기존 VM의 기동 설정이나 폴더를 이어받지 않는다.
export async function installGuest({pkg,root,folders=[],signal,verify=verifyArtifact}) {
  if (!pkg || !["darwin","win32"].includes(pkg.platform)) throw Error("unavailable");
  if (pkg.platform==="win32" && folders.length) throw Error("win-folder-unsupported");
  await verifyFolders(folders);
  await verify(pkg.binary,pkg.helperSha256,signal);
  await verify(pkg.image,pkg.imageSha256,signal);
  signal?.throwIfAborted();
  await mkdir(root,{recursive:true,mode:0o700});
  const dir=await stat(root);
  if (await realpath(root)!==root || !dir.isDirectory() ||
      (pkg.platform==="darwin" && (dir.uid!==process.getuid() || (dir.mode&0o077)!==0))) throw Error("unsafe-root");
  const record=join(root,"instance.json");
  let profile;
  try {
    if (await realpath(record)!==record) throw Error("unsafe-profile");
    profile=JSON.parse(await readFile(record,"utf8"));
  } catch (err) {
    if (err.code!=="ENOENT") throw err;
    const name="liv-"+randomBytes(6).toString("hex");
    const id=pkg.platform==="win32"?await provisionWindowsGuest({name,home:join(root,name),image:pkg.image}):null;
    profile={name,id,imageSha256:pkg.imageSha256};
    await writeFile(record,JSON.stringify(profile),{flag:"wx",mode:0o600});
  }
  if (!/^liv-[a-f0-9]{12}$/.test(profile.name) || profile.imageSha256!==pkg.imageSha256) throw Error("image-changed");
  if (pkg.platform==="darwin") await mkdir(join(root,"vz"),{recursive:true,mode:0o700});
  const machine=pkg.platform==="darwin"?
    macGuest({...pkg,name:profile.name,home:join(root,"vz"),mounts:folders}):
    windowsGuest({id:profile.id,home:join(root,profile.name),binary:pkg.binary});
  // 부팅 전에 기록한다. 완료 여부를 모르는 동안 다음 설치가 이 기록을 덮지 못한다.
  const claim={name:profile.name,imageSha256:profile.imageSha256,folders:folders.length,
    writable:folders.some(m=>m.write),mountHash:mountFingerprint(folders)};
  const file=join(root,"reclaim.json");
  return {...machine,
    claim:()=>writeFile(file,JSON.stringify(claim),{flag:"wx",mode:0o600,flush:true}),
    clear:()=>unlink(file),
  };
}

// 재기동 시 실행을 재개하거나 이전 동의를 복원하지 않는다. 설치한 도구·VM의 신원과
// 연결 목록을 일치시킨 뒤 상태 확인, 유휴 종료, 연결 해제만 허용한다.
export async function recoverGuest({root,bundle=guestPackage,verify=verifyArtifact,mac=macGuest,win=windowsGuest}) {
  const file=join(root,"reclaim.json");
  let claim;
  try { claim=JSON.parse(await readFile(file,"utf8")); }
  catch (err) { if (err.code==="ENOENT") return null;throw err; }
  const pkg=await bundle();
  const record=join(root,"instance.json");
  if (!pkg || await realpath(root)!==root || await realpath(file)!==file ||
      await realpath(record)!==record) throw Error("missing-runtime");
  const profile=JSON.parse(await readFile(record,"utf8"));
  if (!/^liv-[a-f0-9]{12}$/.test(profile.name) || claim.name!==profile.name ||
      claim.imageSha256!==profile.imageSha256 || !digestRE.test(claim.mountHash) ||
      !Number.isSafeInteger(claim.folders) || claim.folders<0 || typeof claim.writable!=="boolean") throw Error("invalid-claim");
  await verify(pkg.binary,pkg.helperSha256);
  const machine=pkg.platform==="darwin"?
    mac({...pkg,name:profile.name,home:join(root,"vz"),recoveryHash:claim.mountHash}):
    win({id:profile.id,home:join(root,profile.name),binary:pkg.binary});
  return {machine:{status:machine.status,snapshot:machine.snapshot,stop:machine.stop,
    detach:machine.detach,clear:()=>unlink(file)},folders:claim.folders,writable:claim.writable};
}
