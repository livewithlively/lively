// 한 기기의 모든 격리 세션이 같은 전용 리눅스 VM을 사용한다.
// 각 시도의 gVisor를 먼저 내리고 사라진 것을 확인할 때까지 VM 소유권을 유지한다.
import { homedir,tmpdir } from "node:os";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, normalize, relative, sep } from "node:path";

function inside(parent, child) {
  const part = relative(parent,child);
  return !isAbsolute(part) && part!==".." && !part.startsWith(".."+sep);
}

// 네이티브 폴더 선택기에서 받은 경로만 넣는다. 선택 당시 디스크와 디렉터리의 신원을 보관한다.
export async function pinFolder(folder, write=false) {
  if (!isAbsolute(folder) || normalize(folder) !== folder || typeof write !== "boolean" ||
      /[\x00-\x1f,:~]/.test(folder) || folder.split(sep).some(p=>p.startsWith("."))) throw Error("invalid-folder");
  const path = await realpath(folder);
  const user = await realpath(homedir());
  const temp=await realpath(tmpdir());
  const project=inside(user,path) || /^\/Volumes\/[^/]+\/.+/.test(path) || (path!==temp && inside(temp,path));
  if (!project || path!==folder || inside(path,user) || inside(user+sep+"Library",path) ||
      /^\/(?:Users\/[^/]+|Volumes\/[^/]+)\/?$/.test(path) || /^\/(?:etc|var|System|Library|Applications|usr|bin|sbin|dev|opt)(?:\/|$)/.test(path)) {
    throw Error("unsafe-folder");
  }
  const s = await stat(path,{bigint:true});
  if (!s.isDirectory()) throw Error("not-folder");
  return {path,write,identity:[s.dev,s.ino,s.birthtimeNs].join("/")};
}
export async function verifyFolders(mounts, privateRoot) {
  for (const m of mounts) {
    // LIVELY_HOME을 프로젝트 아래로 옮긴 경우 상위 폴더를 선택해도 앱의 파일을 공유하지 않는다.
    if (privateRoot && (inside(m.path,privateRoot) || inside(privateRoot,m.path))) throw Error("private-folder");
    if ((await pinFolder(m.path,m.write)).identity!==m.identity) throw Error("changed-folder");
    if (mounts.some(other=>other!==m && inside(m.path,other.path))) throw Error("overlapping-folders");
  }
}

export function canStopGuest(s) {
  return Boolean(s && s.observed === true && s.busy === false && s.restore === false &&
    s.pendingInput === false && s.pendingApproval === false && s.reservations === 0 &&
    s.sandboxes === 0 && s.mounts === 0 && s.persistent === false);
}

export function guestHost({machine, snapshot, folders=[], idleMs=300_000, clock=Date.now}) {
  let tail=Promise.resolve(), consent=false, draining=false, idleSince=null;
  const held = new Map();
  function serial(fn) {
    const result = tail.then(fn);
    tail = result.catch(()=>{});
    return result;
  }
  async function reclaim(urgent) {
    if (held.size || !canStopGuest(await snapshot().catch(()=>null))) {
      idleSince=null;
      return "protected";
    }
    idleSince ??= clock();
    if (!urgent && clock()-idleSince < idleMs) return "idle";
    await machine.stop();
    idleSince=null;
    return "stopped";
  }
  return {
    enable: () => serial(async () => {
      await verifyFolders(folders);
      consent=true;
      draining=false;
    }),
    acquire: (attempt, signals={}) => serial(async () => {
      if (!consent || draining || signals.pressure || signals.battery || signals.lowPower) return "central";
      if (!attempt || held.has(attempt)) throw Error("invalid-attempt");
      try {
        await verifyFolders(folders);
        await machine.start();
        await verifyFolders(folders);
      } catch {
        draining=true;
        return "central";
      }
      held.set(attempt,true);
      idleSince=null;
      return "acquired";
    }),
    release: (attempt, verdict) => serial(async () => {
      if (verdict !== "gone" || !held.delete(attempt)) return "protected";
      return reclaim(draining || !consent);
    }),
    tick: (signals={}) => serial(async () => {
      try { await verifyFolders(folders); } catch { draining=true; }
      return reclaim(draining || !consent || signals.pressure || signals.lowPower || signals.battery);
    }),
    revoke: () => serial(async () => {
      consent=false;
      draining=true;
      return reclaim(true);
    }),
  };
}
