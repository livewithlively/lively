// 프로세스 묶음이 지금 쓰는 메모리와 지금까지 쓴 CPU 시간을 잰다(#6705).
//  상한을 걸 수 없는 자리(맥·윈도우에서 바로 뜬 하네스)의 자원 조회가 쓴다. 못 재면 null이다 — 0으로 답하지 않는다.
//  ⚠ 메모리는 프로세스별 상주 크기의 합이라 함께 쓰는 라이브러리를 여러 번 센다. 상한 판정에는 쓰지 않는다.
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ProcRow { ppid: number; rssKb: number; cpuSec: number }
export interface ProcessUsage { usedMb: number; cpuSeconds: number; processes: number }

/** ps의 누적 CPU 시간 → 초. 맥은 «분:초.소수», 리눅스는 «[일-]시:분:초»다. */
export function parseCpuTime(text: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

/** `ps -Ao pid=,ppid=,rss=,time=` 출력 → 표. */
export function parsePs(stdout: string): Map<number, ProcRow> {
  const out = new Map<number, ProcRow>();
  for (const line of stdout.split("\n")) {
    const f = line.trim().split(/\s+/);
    const cpuSec = f.length === 4 ? parseCpuTime(f[3]!) : null;
    const [pid, ppid, rssKb] = f.map(Number);
    if (cpuSec === null || ![pid, ppid, rssKb].every(Number.isInteger) || !(pid! > 0)) continue;
    out.set(pid!, { ppid: ppid!, rssKb: rssKb!, cpuSec });
  }
  return out;
}

/** 윈도우 `Win32_Process` 목록(JSON) → 표. CPU 시간은 100나노초 단위다. */
export function parseCim(stdout: string): Map<number, ProcRow> {
  const out = new Map<number, ProcRow>();
  let rows: unknown;
  try { rows = JSON.parse(stdout.replace(/^\uFEFF/, "")); } catch { return out; }
  for (const r of (Array.isArray(rows) ? rows : [rows]) as Array<Record<string, unknown> | null>) {
    const pid = Number(r?.ProcessId), ppid = Number(r?.ParentProcessId), bytes = Number(r?.WorkingSetSize);
    const ticks = Number(r?.KernelModeTime ?? 0) + Number(r?.UserModeTime ?? 0);
    if (![pid, ppid, bytes, ticks].every(Number.isFinite) || !(pid > 0)) continue;
    out.set(pid, { ppid, rssKb: Math.round(bytes / 1024), cpuSec: ticks / 1e7 });
  }
  return out;
}

/** 이 프로세스들과 그 자손의 합. 뿌리가 하나도 없으면 null. */
export function usageOf(table: ReadonlyMap<number, ProcRow>, roots: readonly number[]): ProcessUsage | null {
  const children = new Map<number, number[]>();
  for (const [pid, r] of table) children.set(r.ppid, [...(children.get(r.ppid) ?? []), pid]);
  const seen = new Set<number>();
  const stack = roots.filter((pid) => table.has(pid));
  let kb = 0, cpu = 0;
  while (stack.length) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const r = table.get(pid)!;
    kb += r.rssKb; cpu += r.cpuSec;
    stack.push(...children.get(pid) ?? []);
  }
  return seen.size ? { usedMb: Math.round(kb / 1024), cpuSeconds: Math.round(cpu * 100) / 100, processes: seen.size } : null;
}

const CIM = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime | ConvertTo-Json -Compress";

export async function processUsage(roots: readonly number[], platform: NodeJS.Platform = process.platform): Promise<ProcessUsage | null> {
  try {
    if (platform === "win32") {
      const { stdout } = await execFileAsync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", CIM],
        { timeout: 12_000, maxBuffer: 16 << 20, windowsHide: true });
      return usageOf(parseCim(stdout), roots);
    }
    const { stdout } = await execFileAsync("ps", ["-Ao", "pid=,ppid=,rss=,time="], { timeout: 5_000, maxBuffer: 8 << 20 });
    return usageOf(parsePs(stdout), roots);
  } catch { return null; }
}

/** 리눅스에서 이 프로세스가 앉은 cgroup v2 경로. 다른 자리면 null. */
export async function cgroupOf(pid: number): Promise<string | null> {
  try { return /^0::(\/.*)$/m.exec(await fsp.readFile(`/proc/${pid}/cgroup`, "utf8"))?.[1] ?? null; } catch { return null; }
}
