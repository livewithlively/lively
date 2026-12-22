// #6704. 세션 하나가 띄운 프로세스 무리를 멈추고, 잇고, 끝낸다. 노드 에이전트와 임대 감시가 함께 쓴다.
// 판을 닫는 것(tmux kill-session)만으로는 부족하다. 하네스가 종료 훅을 돌리며 기록을 더 쓰고, 따로 떨어진 작업은 남는다.
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import { promisify } from "node:util";
import { pidAlive, sameProcess } from "./proc-identity.js";
import { readProcTable, type ProcEntry } from "../sessions/session-rss.js";

const run=promisify(execFile);
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
/** 번호는 다시 쓰인다. 시작 시각이 같을 때만 같은 프로세스로 본다. mux는 그 판이 도는 tmux 서버('소켓,서버 번호' — 판 안의 TMUX 값 앞부분)다. */
export interface ProcRef { pid:number; born:string|null; mux?:string }
export const procRef=async(pid:number,mux?:string):Promise<ProcRef>=>({pid,born:await procBorn(pid),...(mux?{mux}:{})});
const muxOf=(env:readonly string[])=>/^TMUX=(.+,\d+),\d*$/.exec(env.find(x=>x.startsWith("TMUX="))??"")?.[1];

export async function procBorn(pid:number):Promise<string|null> {
  if (process.platform==="win32") {
    const out=await ps(`(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString("o")`).catch(()=>"");
    return out.trim()||null;
  }
  return run("ps",["-o","lstart=","-p",String(pid)],{env:{...process.env,TZ:"UTC",LC_ALL:"C"},timeout:3000}).then(r=>r.stdout.trim()||null,()=>null);
}
const ps=(script:string,timeout=15_000)=>run("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],{timeout,windowsHide:true,maxBuffer:8<<20}).then(r=>r.stdout);

async function table():Promise<Map<number,Pick<ProcEntry,"ppid"|"name">>> {
  if (process.platform!=="win32") return readProcTable();
  const raw=await ps("Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name)\" }").catch(()=>"");
  const out=new Map<number,{ppid:number;name:string}>();
  for (const line of raw.split(/\r?\n/)) {
    const m=/^(\d+) (\d+) (.*)$/.exec(line.trim());
    if (m) out.set(Number(m[1]),{ppid:Number(m[2]),name:m[3]});
  }
  return out;
}

/** 뿌리부터 자손까지, 부모가 먼저 오는 순서. */
export function descendants(procs:ReadonlyMap<number,{ppid:number}>,roots:readonly number[]):number[] {
  const kids=new Map<number,number[]>();
  for (const [pid,e] of procs) kids.set(e.ppid,[...(kids.get(e.ppid)??[]),pid]);
  const out:number[]=[], seen=new Set<number>();
  for (let level=roots.filter(p=>procs.has(p));level.length;) {
    const next:number[]=[];
    for (const pid of level) {
      if (seen.has(pid) || pid<=1) continue;
      seen.add(pid); out.push(pid); next.push(...(kids.get(pid)??[]));
    }
    level=next;
  }
  return out;
}

// 부모와 떨어진 작업(nohup, setsid)은 환경에 남은 세션 번호로 찾는다. tmux 서버와 우리 프로세스, 그 조상은 넣지 않는다.
// 옮긴 세션은 번호가 같다. 중앙과 노드가 한 컴퓨터에 있으면 새 자리의 프로세스도 같은 번호를 가지므로, 같은 tmux 서버의 것만 이 판의 것으로 본다.
async function marked(session:string,procs:ReadonlyMap<number,Pick<ProcEntry,"ppid"|"name">>,mux:string|undefined):Promise<number[]> {
  const mark="LIVELY_SESSION_ID="+session, ours=(env:readonly string[])=>env.includes(mark) && (!mux || muxOf(env)===mux);
  const found:number[]=[];
  if (process.platform==="linux") {
    for (const pid of procs.keys()) if (ours((await fsp.readFile(`/proc/${pid}/environ`,"latin1").catch(()=>"")).split("\0"))) found.push(pid);
  } else if (process.platform==="darwin") {
    const {stdout}=await run("ps",["eww","-axo","pid=,command="],{maxBuffer:64<<20,timeout:10_000}).catch(()=>({stdout:""}));
    for (const line of stdout.split("\n")) if (line.includes(mark) && ours(line.trim().split(" "))) found.push(Number.parseInt(line,10));
  }
  const spare=new Set<number>();
  for (let pid=process.pid;pid>1 && !spare.has(pid);pid=procs.get(pid)?.ppid??0) spare.add(pid);
  return found.filter(pid=>pid>1 && !spare.has(pid) && !/(?:^|\/)(?:tmux|psmux)(?::|\.exe|$)/.test(procs.get(pid)?.name??"tmux"));
}

/** 그 세션의 살아 있는 프로세스 전부. 뿌리가 다른 프로세스로 바뀌었으면 자손은 세지 않는다. */
export async function sessionProcs(session:string,roots:readonly ProcRef[]):Promise<number[]> {
  const live:number[]=[];
  for (const r of roots) if (pidAlive(r.pid) && await sameProcess(r.pid,r.born??undefined,procBorn)) live.push(r.pid);
  const procs=await table();
  return [...new Set([...descendants(procs,live),...descendants(procs,await marked(session,procs,roots.find(r=>r.mux)?.mux))])];
}

const signal=(pid:number,name:NodeJS.Signals)=>{ try { process.kill(pid,name); return true; } catch { return false; } };

/**
 * 무리를 통째로 멈춘다. 부모를 먼저 멈춰야 런처 셸이 «자식이 멈췄다»를 보고 다음 명령으로 넘어가지 않고, 새 자식도 생기지 않는다.
 * 윈도우에는 멈춤 신호가 없어 프로세스마다 운영체제의 중단 기능을 부른다.
 */
export async function freezeSession(session:string,roots:readonly ProcRef[]):Promise<number[]> {
  // 판의 첫 프로세스는 껍데기다(terminal/catalog.ts seatArgv). 멈추면 tmux가 곧바로 깨워 그 아래까지 흔든다. 윈도우에는 껍데기가 없다.
  const done=new Set<number>(process.platform==="win32" ? [] : roots.map(r=>r.pid));
  for (let i=0;i<5;i++) {
    const fresh=(await sessionProcs(session,roots)).filter(p=>!done.has(p));
    if (!fresh.length) break;
    if (process.platform==="win32") await suspend(fresh,"NtSuspendProcess");
    else for (const pid of fresh) signal(pid,"SIGSTOP");
    for (const pid of fresh) done.add(pid);
  }
  return [...done].filter(p=>process.platform==="win32" || !roots.some(r=>r.pid===p));
}
export async function thawSession(session:string,roots:readonly ProcRef[]):Promise<void> {
  const pids=(await sessionProcs(session,roots)).reverse();
  if (process.platform==="win32") return suspend(pids,"NtResumeProcess");
  for (const pid of pids) signal(pid,"SIGCONT");
}
async function suspend(pids:readonly number[],call:"NtSuspendProcess"|"NtResumeProcess"):Promise<void> {
  if (!pids.length) return;
  await ps(`Add-Type -Namespace L -Name P -MemberDefinition '[DllImport("ntdll.dll")] public static extern int ${call}(IntPtr h);'; `+
    pids.map(p=>`try { [void][L.P]::${call}((Get-Process -Id ${p} -ErrorAction Stop).Handle) } catch {}`).join("; "));
}

/** 남김없이 끝낸다. 종료 훅을 돌 틈을 주지 않는다. 하나라도 남거나 볼 수 없으면 false다. */
export async function killSessionProcs(session:string,roots:readonly ProcRef[],waitMs=8_000):Promise<boolean> {
  const until=Date.now()+waitMs;
  for (;;) {
    const pids=await sessionProcs(session,roots);
    if (!pids.length) return true;
    if (process.platform==="win32") await run("taskkill",["/F",...pids.flatMap(p=>["/PID",String(p)])],{windowsHide:true,timeout:10_000}).catch(()=>undefined);
    else for (const pid of pids) signal(pid,"SIGKILL");
    if (Date.now()>=until) return false;
    await pause(150);
  }
}
