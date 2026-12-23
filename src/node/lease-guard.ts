// #6704. 임대가 끝난 시도를 멈추는 감시. 노드 에이전트와 별개의 프로세스로 돈다.
// 에이전트가 멈추거나 갱신되는 동안에도 하네스는 살아 있다. 그 사이 중앙이 이어받으면 두 곳에서 쓰게 된다.
// 만료되면 끝내지 않고 멈춘다. 게이트웨이가 잠깐 내려간 것이면 다시 이어 주면 되고, 중앙이 이어받았으면 그때 끝낸다.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execDir, listRecords, withRecord, type ExecRecord } from "./exec-record.js";
import { freezeSession } from "./proc-control.js";
import { pidAlive } from "./proc-identity.js";

export const GUARD_POLL_MS=1_000;
const IDLE_EXIT_MS=60_000, BEAT_MS=10_000;

/**
 * 만료된 임대를 찾아 멈춘다. 멈춘 세션 번호를 돌려준다. 세션마다 따로 돌려, 하나가 늦어도 나머지가 제때 멈춘다.
 * 프로세스를 보지 못했거나 아직 뿌리를 적기 전(띄우는 중)이면 멈췄다고 적지 않는다. 다음 차례에 다시 멈춘다.
 */
export async function enforceLeases(dir=execDir(),now=Date.now,freeze=freezeSession):Promise<string[]> {
  const due=(r:ExecRecord|null):r is ExecRecord=>!!r && r.leaseUntil!==null && r.leaseUntil<=now() && r.frozen!=="lease";
  const stopped=await Promise.all((await listRecords(dir)).filter(due).map(seen=>withRecord(seen.session,async r=>{
    if (!due(r)) return {value:""}; // 기록을 잡는 사이에 갱신됐다.
    const pids=await freeze(r.session,r.procs);
    if (!pids.length && (!r.procs.length || r.procs.some(p=>!p.born))) return {value:""}; // 뿌리를 모르거나 그 프로세스인지 가릴 수 없다.
    return {next:{...r,frozen:"lease" as const,frozenAt:now()},value:r.session};
  },dir).catch(()=>"")));
  return stopped.filter(Boolean);
}
/** 임대를 맡은 동안 감시가 돌게 한다. 연결이 끊겨 있어도 부른다. 감시를 띄우지 못하면 부른 쪽이 대신 멈춘다. */
export async function keepGuarded(dir=execDir()):Promise<boolean> {
  if (!(await listRecords(dir)).some(r=>r.leaseUntil!==null && r.frozen!=="lease")) return true;
  if (await ensureGuard(dir).catch(()=>false)) return true;
  await enforceLeases(dir);
  return false;
}

/** 감시 프로세스의 본체. 임대를 가진 기록이 한동안 없으면 스스로 끝난다. */
export async function guardMain(dir:string,version:string):Promise<void> {
  const pidFile=path.join(dir,"guard.pid"), me=process.pid+" "+version;
  await fsp.mkdir(dir,{recursive:true,mode:0o700});
  await fsp.writeFile(pidFile,me,{mode:0o600});
  let idle=Date.now();
  for (;;) {
    const mine=(await fsp.readFile(pidFile,"utf8").catch(()=>"")).trim()===me;
    if (!mine) return; // 새로 뜬 감시가 자리를 넘겨받았다.
    const now=new Date();
    await fsp.utimes(pidFile,now,now).catch(()=>undefined);
    if ((await listRecords(dir)).some(r=>r.leaseUntil!==null)) idle=Date.now();
    else if (Date.now()-idle>IDLE_EXIT_MS) { await fsp.rm(pidFile,{force:true}); return; }
    await enforceLeases(dir).catch(()=>undefined);
    await new Promise(r=>setTimeout(r,GUARD_POLL_MS));
  }
}

declare const __LEASE_GUARD__:string|undefined;
const source=typeof __LEASE_GUARD__==="string" ? __LEASE_GUARD__ : null;
const version=source ? createHash("sha256").update(source).digest("hex").slice(0,12) : "dev";
// 번호만 보면 재부팅 뒤 같은 번호를 받은 다른 프로그램을 감시로 읽는다. 감시가 매번 새로 하는 시각까지 본다.
async function watching(dir:string):Promise<boolean> {
  const file=path.join(dir,"guard.pid"), [pid,running]=(await fsp.readFile(file,"utf8").catch(()=>"")).trim().split(" ");
  const st=await fsp.stat(file).catch(()=>null);
  return Number(pid)>1 && running===version && !!st && Math.abs(Date.now()-st.mtimeMs)<BEAT_MS && pidAlive(Number(pid));
}
let starting:Promise<boolean>|null=null;
/** 감시가 없거나 옛 판이면 띄우고, 돌고 있는 것을 확인한다. false면 이 컴퓨터는 임대를 맡을 수 없다. */
export function ensureGuard(dir=execDir(),exe=process.execPath):Promise<boolean> {
  return starting ??= launch(dir,exe).finally(()=>{ starting=null; });
}
// 새 감시가 자리를 적으면 옛 감시는 스스로 물러난다. 배포 묶음에서는 본문을 파일로 풀어 띄운다.
async function launch(dir:string,exe:string):Promise<boolean> {
  if (await watching(dir)) return true;
  await fsp.mkdir(dir,{recursive:true,mode:0o700});
  let file=fileURLToPath(new URL("./lease-guard-main.js",import.meta.url));
  if (source) {
    file=path.join(dir,"guard.mjs");
    await fsp.writeFile(file,source,{mode:0o600});
  }
  const {TMUX:_t,TMUX_PANE:_p,LIVELY_SESSION_ID:_s,...env}=process.env;
  const child=spawn(exe,[file,dir,version],{detached:true,stdio:"ignore",windowsHide:true,env:{...env,ELECTRON_RUN_AS_NODE:"1"}});
  let ended=false;
  child.once("error",()=>{ ended=true; }); child.once("exit",()=>{ ended=true; });
  child.unref();
  for (const end=Date.now()+15_000;!ended && Date.now()<end;await new Promise(r=>setTimeout(r,50))) if (await watching(dir)) return true;
  return watching(dir);
}
