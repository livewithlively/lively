// #6704. 임대가 끝난 시도를 멈추는 감시. 노드 에이전트와 별개의 프로세스로 돈다.
// 에이전트가 멈추거나 갱신되는 동안에도 하네스는 살아 있다. 그 사이 중앙이 이어받으면 두 곳에서 쓰게 된다.
// 만료되면 끝내지 않고 멈춘다. 게이트웨이가 잠깐 내려간 것이면 다시 이어 주면 되고, 중앙이 이어받았으면 그때 끝낸다.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execDir, listRecords, withRecord } from "./exec-record.js";
import { freezeSession } from "./proc-control.js";
import { pidAlive } from "./conv-probe.js";

export const GUARD_POLL_MS=1_000;
const IDLE_EXIT_MS=60_000;

/** 만료된 임대를 찾아 멈춘다. 멈춘 세션 번호를 돌려준다. */
export async function enforceLeases(dir=execDir(),now=Date.now,freeze=freezeSession):Promise<string[]> {
  const out:string[]=[];
  for (const seen of await listRecords(dir)) {
    if (seen.leaseUntil===null || seen.leaseUntil>now() || seen.frozen==="lease") continue;
    const stopped=await withRecord(seen.session,async r=>{
      // 기록을 잡는 사이에 갱신됐을 수 있다.
      if (!r || r.leaseUntil===null || r.leaseUntil>now() || r.frozen==="lease") return {value:false};
      await freeze(r.session,r.procs);
      return {next:{...r,frozen:"lease" as const,frozenAt:now()},value:true};
    },dir).catch(()=>false);
    if (stopped) out.push(seen.session);
  }
  return out;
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
    if ((await listRecords(dir)).some(r=>r.leaseUntil!==null)) idle=Date.now();
    else if (Date.now()-idle>IDLE_EXIT_MS) { await fsp.rm(pidFile,{force:true}); return; }
    await enforceLeases(dir).catch(()=>undefined);
    await new Promise(r=>setTimeout(r,GUARD_POLL_MS));
  }
}

declare const __LEASE_GUARD__:string|undefined;
const source=typeof __LEASE_GUARD__==="string" ? __LEASE_GUARD__ : null;
const version=source ? createHash("sha256").update(source).digest("hex").slice(0,12) : "dev";
/** 감시가 없거나 옛 판이면 띄운다. 새 감시가 자리를 적으면 옛 감시는 스스로 물러난다. 배포 묶음에서는 본문을 파일로 풀어 띄운다. */
export async function ensureGuard(dir=execDir(),exe=process.execPath):Promise<number|null> {
  const [pid,running]=(await fsp.readFile(path.join(dir,"guard.pid"),"utf8").catch(()=>"")).trim().split(" ");
  if (Number(pid)>1 && running===version && pidAlive(Number(pid))) return Number(pid);
  await fsp.mkdir(dir,{recursive:true,mode:0o700});
  let file=fileURLToPath(new URL("./lease-guard-main.js",import.meta.url));
  if (source) {
    file=path.join(dir,"guard.mjs");
    await fsp.writeFile(file,source,{mode:0o600});
  }
  const {TMUX:_t,TMUX_PANE:_p,LIVELY_SESSION_ID:_s,...env}=process.env;
  const child=spawn(exe,[file,dir,version],{detached:true,stdio:"ignore",windowsHide:true,env:{...env,ELECTRON_RUN_AS_NODE:"1"}});
  child.on("error",()=>undefined);
  child.unref();
  return child.pid??null;
}
