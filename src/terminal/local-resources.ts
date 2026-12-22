// 이 컴퓨터에서 도는 세션의 CPU·메모리를 조회하고 바꾼다(#6705). 노드 에이전트와 게이트웨이가 함께 쓴다 — DB를 보지 않는다.
//  ① 세션 컨테이너로 띄우는 자리(매니지드 중앙, 맥·윈도우의 전용 가상머신): 브로커에 넘긴다.
//  ② 리눅스에 구성원 격리를 설치한 셀프호스팅: 그 세션의 systemd scope 상한을 바꾼다.
//  ③ 하네스가 바로 뜬 자리: 걸린 상한이 없다. 쓰는 양과 이 컴퓨터의 여유를 알린다.
// 응답의 뜻은 lvly-cloud control/src/sessionresources.ts와 같다.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import { memAvailableMb, memTotalMb } from "../ops/host-mem.js";
import { cgroupOf, processUsage } from "../ops/process-usage.js";
import { tenantSlug } from "./catalog.js";
import { ensureSessionContainerViaRelay, sessionEnsureArgv, tmuxInSessionContainer } from "./session-tmux.js";
import { BOX_CGFREEZE } from "./terminal-isolation.js";
import { isSessionGoneError, tmux } from "./tmux-exec.js";

const execFileAsync = promisify(execFile);
const MiB = 1048576;
export const SCOPE_ROOT = "/lively.slice/lively-sessions.slice/";

export interface ResourceRequest {
  action: "inspect" | "resize" | "release";
  version?: string; cpus?: number; memMb?: number;
  /** 중앙에서 이 워크스페이스에 허용한 최대치. 고객의 컴퓨터에는 걸지 않는다. */
  limits?: { memMb?: number; extraMb?: number };
  /** 셀프호스팅의 세션 메모리 정책. 반환하면 이 값으로 돌아간다. 0은 상한 없음이다. */
  policy?: { highMb: number; maxMb: number };
}
export interface ResourceReport { status: string; reason?: string | null; [key: string]: unknown }

/** 이 컴퓨터에 아직 여유가 있다고 볼 때 남겨 두는 메모리(MiB). */
const HOST_RESERVE_MB = 1024;

export async function brokerResources(argv: string[], sessionId: string, q: ResourceRequest, relay = ensureSessionContainerViaRelay): Promise<ResourceReport> {
  let reply: Awaited<ReturnType<typeof relay>>;
  try {
    reply = await relay(argv, {
      sessionId, osUser: "", cwd: "", memMb: 0, memRequestMb: 0, tmux: "inside", noCreate: true,
      resources: { action: q.action, version: q.version, cpus: q.cpus, memMb: q.memMb, ...(q.limits ? { limits: q.limits } : {}) },
    }, { timeoutMs: 30_000 });
  } catch (e) {
    // 이 세션의 컨테이너가 없다는 확답이다. 새로 만들지 않는다.
    if (/LVLY_NO_SESSION_CONTAINER/.test((e as Error)?.message ?? "")) return { status: "unavailable", reason: "session-not-running" };
    throw e;
  }
  const r = reply.resources as ResourceReport | undefined;
  // 자원 요청을 모르는 옛 브로커의 확보 응답을 성공으로 읽지 않는다.
  return !reply.created && r && typeof r === "object" && typeof r.status === "string" ? r : { status: "unsupported", reason: "old-executor" };
}

// ── ② systemd scope ──
export interface ScopeIo {
  read(unit: string, file: string): Promise<string | null>;
  limit(unit: string, high: string, max: string, cpu: string): Promise<void>;
  availableMb(): Promise<number>;
  cores: number;
  wait(ms: number): Promise<void>;
}
const liveScope: ScopeIo = {
  read: (unit, file) => fsp.readFile(`/sys/fs/cgroup${SCOPE_ROOT}${unit}/${file}`, "utf8").then((s) => s.trim(), () => null),
  limit: async (unit, high, max, cpu) => { await execFileAsync("sudo", ["-n", "--", BOX_CGFREEZE, "limit", unit, high, max, cpu], { timeout: 15_000 }); },
  availableMb: memAvailableMb, cores: os.cpus().length, wait: (ms) => new Promise((done) => setTimeout(done, ms)),
};
const stat = (text: string | null, key: string): number | null => {
  const m = new RegExp(`^${key} (\\d+)$`, "m").exec(text ?? "");
  return m ? Number(m[1]) : null;
};
const mb = (bytes: number) => Math.round(bytes / MiB);

async function observeScope(unit: string, io: ScopeIo) {
  const [current, memStat, max, high, cpuMax, cpuStat, events] = await Promise.all(
    ["memory.current", "memory.stat", "memory.max", "memory.high", "cpu.max", "cpu.stat", "memory.events"].map((f) => io.read(unit, f)));
  if (current === null || max === null) return null;
  const file = [stat(memStat, "active_file"), stat(memStat, "inactive_file")];
  const used = Number(current);
  const held = file.includes(null) ? null : mb(Math.max(0, used - file[0]! - file[1]!));
  const [quota, period] = String(cpuMax ?? "max").split(/\s+/).map(Number);
  return {
    usedMb: mb(used), memMb: max === "max" ? null : mb(Number(max)),
    cpus: quota! > 0 && period! > 0 ? quota! / period! : null,
    cpuSeconds: (stat(cpuStat, "usage_usec") ?? 0) / 1e6, oomKills: stat(events, "oom_kill") ?? 0,
    // 회수할 수 없는 양에 여유를 더한 값. 이보다 작게 줄이면 커널이 세션을 끝낸다.
    floorMb: held === null ? null : Math.max(256, Math.ceil(Math.max(held + 192, held / 0.9) / 64) * 64),
    // 상한 자체가 판 번호다. 누가 먼저 바꿨으면 앞서 조회한 요청은 맞지 않는다.
    version: createHash("sha256").update([unit, max, high, cpuMax].join(":")).digest("hex").slice(0, 32),
  };
}

export async function scopeResources(unit: string, q: ResourceRequest, io: ScopeIo = liveScope): Promise<ResourceReport> {
  const seen = await observeScope(unit, io);
  if (!seen) return { status: "unavailable", reason: "session-not-running" };
  let now = seen;
  const policyMax = q.policy?.maxMb || q.policy?.highMb || 0;
  const total = memTotalMb();
  const top = { cpus: io.cores, memMb: policyMax > 0 ? Math.min(total, policyMax * 2) : total };
  const room = Math.max(0, await io.availableMb() - HOST_RESERVE_MB);
  const report = (status: string, extra: Record<string, unknown> = {}): ResourceReport => ({
    status, at: Date.now(), version: now.version, cpus: now.cpus, cpuSeconds: now.cpuSeconds, memMb: now.memMb, usedMb: now.usedMb,
    // 단일 서버에는 세션별 예약이 없다. 이 컴퓨터의 실제 여유로 판단한다.
    requestMb: null, oomKills: now.oomKills, base: { cpus: null, memMb: policyMax || null }, ceiling: top, floor: { cpus: 0.25, memMb: now.floorMb },
    available: { cpus: top.cpus, memMb: Math.min(top.memMb, now.usedMb + room) },
    adjustable: { cpus: "now", memUp: "now", memDown: "now" }, appliesAt: null, reason: null, ...extra,
  });
  if (q.action === "inspect") return report("observed");
  if (q.version !== now.version) return report("stale");
  const release = q.action === "release";
  const cpus = release ? 0 : q.cpus;
  let memMb = release ? policyMax : q.memMb;           // 0은 상한 없음
  let partial = false;
  if (cpus !== undefined && cpus > top.cpus) return report("limit", { reason: "cpu-ceiling" });
  if (cpus !== undefined && cpus !== 0 && cpus < 0.25) return report("limit", { reason: "below-minimum" });
  if (memMb !== undefined && memMb > 0) {
    if (memMb < 256) return report("limit", { reason: "below-minimum" });
    const lower = memMb < (now.memMb ?? Infinity);
    if (!lower && memMb > top.memMb) return report("limit", { reason: "memory-ceiling" });
    if (!lower && !release && memMb - now.usedMb > room) return report("capacity", { reason: "node-memory" });
    if (lower && (now.floorMb === null || memMb < now.floorMb)) {
      if (!release) return report("restart-required", { reason: "memory-in-use" });
      // 정비 루프가 없는 자리라 지금 돌려줄 수 있는 만큼만 돌려주고 사실대로 알린다.
      memMb = Math.min(now.memMb ?? Infinity, now.floorMb ?? Infinity); partial = true;
      if (!Number.isFinite(memMb)) memMb = undefined;
    }
  }
  const cpu = cpus === undefined ? "-" : cpus === 0 ? "infinity" : `${Math.round(cpus * 100)}%`;
  const high = release && q.policy?.highMb && !partial ? `${q.policy.highMb}M` : "infinity";
  try {
    if (memMb && memMb < (now.memMb ?? Infinity)) {
      // 먼저 스로틀선으로 눌러 둔다. 확인하고 상한을 쓰는 사이에 넘치면 죽지 않고 느려진다.
      const guard = memMb - Math.floor(Math.max(192, memMb * 0.1) / 2);
      await io.limit(unit, `${guard}M`, "-", "-");
      let used = Infinity;
      for (let i = 0; i < 20; i++) { used = mb(Number(await io.read(unit, "memory.current") ?? Infinity)); if (used <= guard) break; await io.wait(50); }
      if (used > guard) { await io.limit(unit, "infinity", "-", "-"); now = await observeScope(unit, io) ?? now; return report("restart-required", { reason: "memory-in-use" }); }
    }
    await io.limit(unit, memMb === undefined ? "-" : high, memMb === undefined ? "-" : memMb > 0 ? `${memMb}M` : "infinity", cpu);
  } catch { now = await observeScope(unit, io) ?? now; return report("reconcile-required", { reason: "partly-applied" }); }
  // 명령이 성공해도 되읽은 값이 같아야 적용한 것이다. systemd는 daemon-reload 직후에 값을 조금 늦게 옮긴다(2026-12-22 실측).
  let settled = false;
  for (let i = 0; i < 20 && !settled; i++) {
    if (i) await io.wait(50);
    const after = await observeScope(unit, io);
    if (!after) return { status: "unavailable", reason: "session-not-running" };
    now = after;
    settled = (memMb === undefined || (memMb > 0 ? now.memMb === memMb : now.memMb === null)) &&
      (cpus === undefined || (cpus > 0 ? now.cpus !== null && Math.abs(now.cpus - cpus) < 0.02 : now.cpus === null));
  }
  if (!settled) return report("reconcile-required", { reason: "partly-applied" });
  return partial ? report("restart-required", { reason: "memory-in-use" }) : report("applied", { appliesAt: "now" });
}

// ── ③ 네이티브 ──
export async function nativeResources(roots: readonly number[], q: ResourceRequest, deps = { usage: processUsage, freeMb: memAvailableMb }): Promise<ResourceReport> {
  const [use, freeMb] = await Promise.all([deps.usage(roots), deps.freeMb()]);
  const host = { cpus: os.cpus().length, memMb: memTotalMb(), freeMb };
  const usedMb = use?.usedMb ?? null;
  const top = { cpus: host.cpus, memMb: Math.min(host.memMb, (usedMb ?? 0) + freeMb) };
  const report = (status: string, extra: Record<string, unknown> = {}): ResourceReport => ({
    status, at: Date.now(), enforced: false, os: process.platform, cpus: null, memMb: null, requestMb: null, usedMb, cpuSeconds: use?.cpuSeconds ?? null,
    host, available: top, adjustable: { cpus: null, memUp: null, memDown: null }, appliesAt: null, reason: "no-limit", ...extra,
  });
  // 상한이 없으니 이 컴퓨터에 남은 만큼은 이미 쓸 수 있다. 모자랄 때만 다른 자리를 찾는다.
  if (q.action !== "resize") return report("observed");
  if ((q.cpus ?? 0) > host.cpus) return report("capacity", { reason: "node-cpu" });
  if ((q.memMb ?? 0) > top.memMb) return report("capacity", { reason: "node-memory" });
  return report("observed");
}

/** 이 컴퓨터에서 도는 세션 하나를 처리한다. */
export async function localSessionResources(sessionId: string, q: ResourceRequest): Promise<ResourceReport> {
  const slug = tenantSlug();
  if (tmuxInSessionContainer(slug)) return brokerResources(sessionEnsureArgv(slug), sessionId, q);
  // 사람 세션(box-)과 에이전트의 작업(job-)이 같은 터미널 서버에 있다. 이 세션만 묻는다.
  let roots: number[];
  try { roots = (await tmux(["list-panes", "-s", "-t", sessionId, "-F", "#{pane_pid}"])).split("\n").map(Number).filter((pid) => Number.isInteger(pid) && pid > 0); }
  catch (e) { return { status: "unavailable", reason: isSessionGoneError(e) ? "session-not-running" : "sessions-unknown" }; }
  if (!roots.length) return { status: "unavailable", reason: "session-not-running" };
  if (process.platform === "linux") {
    // 판의 첫 프로세스는 sudo라 scope 밖에 있다. 자손 가운데 세션 슬라이스에 앉은 것을 찾는다.
    const { readProcTable } = await import("../sessions/session-rss.js");
    const table = await readProcTable();
    const inside = [...table].filter(([pid]) => { for (let p: number | undefined = pid, i = 0; p && i < 64; p = table.get(p)?.ppid, i++) if (roots.includes(p)) return true; return false; });
    for (const [pid] of inside) {
      const at = await cgroupOf(pid);
      const unit = at?.startsWith(SCOPE_ROOT) ? at.slice(SCOPE_ROOT.length).split("/")[0]! : "";
      if (/^[A-Za-z0-9_@:.-]+\.scope$/.test(unit)) return scopeResources(unit, q);
    }
  }
  return nativeResources(roots, q);
}
