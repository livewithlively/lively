// 앱에 동봉된 오프라인 설치 파일만 사용한다. 원격 다운로드와 사용자 지정 실행 파일은 받지 않는다.
import {lstat,readdir,realpath} from "node:fs/promises";
import {join} from "node:path";

const required=["guestctl.exe","linux","guest.img","qemu-system-x86_64.exe",
  "bios-256k.bin","kvmvapic.bin","linuxboot_dma.bin","sdl3.dll"];
const known=new WeakSet();

export function whpxPackage(dir,record) {
  const {files}=record;
  if (!files || Array.isArray(files) || typeof files!=="object" || record.downloads!==undefined ||
      !required.every(key=>Object.hasOwn(files,key)) || Object.keys(files).length>256 ||
      Object.entries(files).some(([key,sha])=>
        (!required.includes(key) && !/^[a-z0-9_+-][a-z0-9_+.-]*\.dll$/.test(key)) ||
        typeof sha!=="string" || !/^[a-f0-9]{64}$/.test(sha))) throw Error("bad-manifest");
  const pkg=Object.freeze({platform:"win32",backend:"whpx",dir,files:Object.freeze(files),
    binary:join(dir,"guestctl.exe"),helperSha256:files["guestctl.exe"]});
  known.add(pkg);
  return pkg;
}

export async function checkWhpx(pkg,verify,signal) {
  // DLL 검색 경로에 검증하지 않은 파일이 하나라도 있으면 시작하지 않는다.
  if (!known.has(pkg)) throw Error("bad-manifest");
  const {dir,files}=pkg;
  const stamps=new Map();
  async function check(initial) {
    if (!(await lstat(dir)).isDirectory() || await realpath(dir)!==dir) throw Error("unsafe-bundle");
    const names=await readdir(dir);
    if (names.length!==Object.keys(files).length) throw Error("incomplete-bundle");
    for (const name of names) {
      signal?.throwIfAborted();
      if (!Object.hasOwn(files,name)) throw Error("unexpected-file");
      const target=join(dir,name);
      const info=await lstat(target,{bigint:true});
      if (!info.isFile() || info.nlink!==1n || await realpath(target)!==target) throw Error("unsafe-file");
      const stamp=[info.dev,info.ino,info.ctimeNs,info.mtimeNs,info.size].join("/");
      if (initial) {
        await verify(target,files[name],signal);
        stamps.set(name,stamp);
      } else if (stamp!==stamps.get(name)) throw Error("changed-bundle");
    }
  }
  await check(true);
  return ()=>check(false);
}
