// #6704. 세션 하나가 띄운 프로세스 무리를 멈추고, 잇고, 끝낸다. 노드 에이전트와 임대 감시가 함께 쓴다.
// 판을 닫는 것(tmux kill-session)만으로는 부족하다. 하네스가 종료 훅을 돌리며 기록을 더 쓰고, 따로 떨어진 작업은 남는다.
// 프로세스를 보지 못했으면 던진다. 못 본 것을 «없다»로 읽으면 아직 쓰고 있는 하네스를 멈췄거나 끝난 것으로 적게 된다.
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import { promisify } from "node:util";
import { pidAlive, startInstant } from "./proc-identity.js";
import { readProcTable } from "../sessions/session-rss.js";

const run=promisify(execFile), WIN=process.platform==="win32";
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
/** 번호는 다시 쓰인다. 시작 시각이 같을 때만 같은 프로세스로 본다. mux는 그 판이 도는 tmux 서버('소켓,서버 번호' — 판 안의 TMUX 값 앞부분)다. */
export interface ProcRef { pid:number; born:string|null; mux?:string }
export const procRef=async(pid:number,mux?:string):Promise<ProcRef>=>({pid,born:await procBorn(pid),...(mux?{mux}:{})});
const muxOf=(env:readonly string[])=>/^TMUX=(.+,\d+),\d*$/.exec(env.find(x=>x.startsWith("TMUX="))??"")?.[1];

/** 한꺼번에 온 물음에 한 번 훑은 결과로 답한다. 이미 돌고 있는 것은 물음보다 먼저 시작했으므로 쓰지 않고, 그다음 것을 함께 기다린다. */
export function joined<T>(scan:()=>Promise<T>):()=>Promise<T> {
  let running:Promise<unknown>=Promise.resolve(), next:Promise<T>|null=null;
  return ()=>next ??= running.then(()=>undefined,()=>undefined).then(()=>{ next=null; const now=scan(); running=now; return now; });
}
interface Proc { ppid:number; name:string; /** 시작한 순간(ms). 윈도우의 표에만 함께 온다. */ born?:number|null }
type Table=ReadonlyMap<number,Proc>;
const ps=(script:string,timeout=15_000)=>run("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],{timeout,windowsHide:true,maxBuffer:8<<20}).then(r=>r.stdout);
const table=joined(async():Promise<Table>=>{
  let out:Map<number,Proc>;
  if (WIN) {
    out=new Map();
    const raw=await ps("Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().Ticks } else { 0 }) $($_.Name)\" }");
    for (const line of raw.split(/\r?\n/)) {
      const m=/^(\d+) (\d+) (\d+) (.*)$/.exec(line.trim());
      if (m) out.set(Number(m[1]),{ppid:Number(m[2]),name:m[4]!,born:m[3]==="0" ? null : Number((BigInt(m[3]!)-621_355_968_000_000_000n)/10_000n)});
    }
  } else out=await readProcTable();
  if (!out.size) throw Error("no-process-table");
  return out;
});
// 맥은 다른 프로세스의 환경을 ps로만 보여 준다.
const environs=joined(()=>run("ps",["eww","-axo","pid=,command="],{maxBuffer:64<<20,timeout:10_000}).then(r=>r.stdout.split("\n")));
export async function procBorn(pid:number):Promise<string|null> {
  if (WIN) { const born=(await table().catch(()=>null))?.get(pid)?.born; return born ? new Date(born).toISOString() : null; }
  return run("ps",["-o","lstart=","-p",String(pid)],{env:{...process.env,TZ:"UTC",LC_ALL:"C"},timeout:3000}).then(r=>r.stdout.trim()||null,()=>null);
}
/** 기록한 바로 그 프로세스가 살아 있나. */
async function same(r:ProcRef,procs:Table):Promise<boolean> {
  const p=procs.get(r.pid);
  if (!p) return false;
  const was=startInstant(r.born??""), now=WIN ? p.born??null : startInstant(await procBorn(r.pid)??"");
  if (now===null && pidAlive(r.pid)) throw Error("no-start-time");
  return was!==null && now!==null && Math.abs(was-now)<=2_000;
}

/** 뿌리부터 자손까지, 부모가 먼저 오는 순서. 부모보다 먼저 태어난 자식은 번호를 다시 받은 남의 프로세스의 자식이다(윈도우는 죽은 부모의 번호를 남긴다). */
export function descendants(procs:ReadonlyMap<number,Pick<Proc,"ppid"|"born">>,roots:readonly number[]):number[] {
  const kids=new Map<number,number[]>();
  for (const [pid,e] of procs) {
    const parent=procs.get(e.ppid);
    if (!(e.born && parent?.born && e.born<parent.born-1_000)) kids.set(e.ppid,[...(kids.get(e.ppid)??[]),pid]);
  }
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

const MUX=/(?:^|\/)(?:tmux|psmux)(?::|\.exe|$)/;
// 처음 부른 세션의 환경을 물려받지만 다른 세션과 사람의 터미널이 함께 쓴다. 멈추거나 끝내지 않는다.
const SHARED=/(?:^|\/)(?:gpg-agent|ssh-agent|keyboxd|dirmngr|scdaemon|watchman|adb|dbus-daemon)$/;
// 부모와 떨어진 작업(nohup, setsid)은 환경에 남은 세션 번호로 찾는다. tmux 서버와 우리 프로세스, 그 조상은 넣지 않는다.
// 옮긴 세션은 번호가 같다. 중앙과 노드가 한 컴퓨터에 있으면 새 자리의 프로세스도 같은 번호를 가지므로, 같은 tmux 서버의 것만 이 판의 것으로 본다.
async function marked(session:string,procs:Table,mux:string|undefined):Promise<number[]> {
  if (!mux) return [];
  // 에이전트의 작업은 사람 세션이 아니라 다른 이름으로 표시한다(job-pane.ts).
  const mark=(session.startsWith("job-") ? "LVLY_JOB_SESSION=" : "LIVELY_SESSION_ID=")+session, ours=(env:readonly string[])=>env.includes(mark) && muxOf(env)===mux;
  const found:number[]=[];
  if (process.platform==="linux") {
    for (const pid of procs.keys()) if (ours((await fsp.readFile(`/proc/${pid}/environ`,"latin1").catch(()=>"")).split("\0"))) found.push(pid);
  } else if (process.platform==="darwin") {
    for (const line of await environs()) if (line.includes(mark) && ours(line.trim().split(" "))) found.push(Number.parseInt(line,10));
  }
  const spare=new Set<number>();
  for (let pid=process.pid;pid>1 && !spare.has(pid);pid=procs.get(pid)?.ppid??0) spare.add(pid);
  return found.filter(pid=>{ const name=procs.get(pid)?.name; return pid>1 && !!name && !spare.has(pid) && !MUX.test(name) && !SHARED.test(name); });
}

/** 그 세션의 살아 있는 프로세스 전부. 뿌리가 다른 프로세스로 바뀌었으면 자손은 세지 않는다. 뿌리를 모르면 tmux 서버(mux)를 따로 준다. */
export async function sessionProcs(session:string,roots:readonly ProcRef[],mux=roots.find(r=>r.mux)?.mux):Promise<number[]> {
  const procs=await table(), live:number[]=[];
  for (const r of roots) if (await same(r,procs)) live.push(r.pid);
  return [...new Set([...descendants(procs,live),...descendants(procs,await marked(session,procs,mux))])];
}

const signal=(pid:number,name:NodeJS.Signals)=>{ try { process.kill(pid,name); return true; } catch { return false; } };

/** 정말 멈출 때까지 기다린다. 리눅스는 신호를 받은 프로세스가 차례를 얻어야 멈춘다. 맥은 보내는 순간 멈춘다. */
async function halted(pid:number,until:number):Promise<void> {
  if (process.platform!=="linux") return;
  for (;Date.now()<until;await pause(2)) {
    const stat=await fsp.readFile(`/proc/${pid}/stat`,"latin1").catch(()=>""), state=stat.slice(stat.lastIndexOf(")")+2)[0];
    if (!state || "TtZX".includes(state)) return;
  }
}

/**
 * 무리를 통째로 멈추고 멈춘 번호를 준다. 이미 멈춘 것을 다시 불러도 같다. 부모를 먼저 멈춰야 런처 셸이 «자식이 멈췄다»를 보고
 * 다음 명령으로 넘어가지 않고, 새 자식도 생기지 않는다. 신호만 차례로 보내면 부모가 아직 서지 않은 틈에 그것을 본다. 그러면 이은 뒤
 * 하네스가 터미널을 잃어 입력을 받지 못한다(바쁜 리눅스에서 400번 가운데 28번). 윈도우에는 멈춤 신호가 없어 프로세스마다
 * 운영체제의 중단 기능을 부른다.
 */
export async function freezeSession(session:string,roots:readonly ProcRef[]):Promise<number[]> {
  // 판의 첫 프로세스는 껍데기다(terminal/catalog.ts seatArgv). 멈추면 tmux가 곧바로 깨워 그 아래까지 흔든다. 윈도우에는 껍데기가 없다.
  const shells=new Set(WIN ? [] : roots.map(r=>r.pid)), done=new Set<number>(), until=Date.now()+3_000;
  for (let i=0;i<5;i++) {
    const fresh=(await sessionProcs(session,roots)).filter(p=>!done.has(p) && !shells.has(p));
    if (!fresh.length) return [...done];
    if (WIN) await suspend(fresh,true);
    else for (const pid of fresh) if (signal(pid,"SIGSTOP")) await halted(pid,until);
    for (const pid of fresh) done.add(pid);
  }
  return [...done];
}
export async function thawSession(session:string,roots:readonly ProcRef[]):Promise<void> {
  const pids=(await sessionProcs(session,roots)).reverse();
  if (WIN) return suspend(pids,false);
  for (const pid of pids) signal(pid,"SIGCONT");
}
// 윈도우의 중단은 부를 때마다 쌓인다. 두 번 멈추고 한 번 풀면 영영 서 있다. 스레드의 절반 넘게 «중단됨»이면 멈춘 프로세스로 보고,
// 멈춘 것은 다시 멈추지 않으며, 풀 때는 풀릴 때까지 부른다.
async function suspend(pids:readonly number[],stop:boolean):Promise<void> {
  if (!pids.length) return;
  await ps(`Add-Type -Namespace L -Name P -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);';
function Held($id) { $t=@((Get-Process -Id $id -ErrorAction Stop).Threads); $n=@($t | Where-Object { $_.ThreadState -eq 'Wait' -and $_.WaitReason -eq 'Suspended' }).Count; $t.Count -gt 0 -and $n*2 -ge $t.Count }
foreach ($id in ${pids.join(",")}) { try { $h=(Get-Process -Id $id -ErrorAction Stop).Handle; ${stop ? "if (-not (Held $id)) { [void][L.P]::NtSuspendProcess($h) }"
    : "for ($i=0;$i -lt 5 -and (Held $id);$i++) { [void][L.P]::NtResumeProcess($h) }"} } catch {} }`);
}

/** 남김없이 끝낸다. 종료 훅을 돌 틈을 주지 않는다. 하나라도 남으면 false다. */
export async function killSessionProcs(session:string,roots:readonly ProcRef[],mux?:string,waitMs=8_000):Promise<boolean> {
  const until=Date.now()+waitMs;
  for (;;) {
    const pids=await sessionProcs(session,roots,mux ?? roots.find(r=>r.mux)?.mux);
    if (!pids.length) return true;
    if (WIN) await run("taskkill",["/F",...pids.flatMap(p=>["/PID",String(p)])],{windowsHide:true,timeout:10_000}).catch(()=>undefined);
    else for (const pid of pids) signal(pid,"SIGKILL");
    if (Date.now()>=until) return false;
    await pause(150);
  }
}
