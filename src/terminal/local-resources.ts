// 이 컴퓨터에서 도는 세션의 CPU·메모리를 조회하고 바꾼다(#6705). 노드 에이전트와 게이트웨이가 함께 쓴다 — DB를 보지 않는다.
//  ① 세션 컨테이너로 띄우는 자리(매니지드 중앙, 맥·윈도우의 전용 가상머신): 브로커에 넘긴다.
//  ② 리눅스에 구성원 격리를 설치한 셀프호스팅: 그 세션의 systemd scope 상한을 바꾼다. 도커 작업 컨테이너도 같은 길이다(agent-jobs/docker-resources.ts).
//  ③ 하네스가 바로 뜬 자리: 걸린 상한이 없다. 쓰는 양과 이 컴퓨터의 여유를 알린다.
// 응답의 뜻은 lvly-cloud control/src/sessionresources.ts와 같다.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import { memAvailableMb, memTotalMb } from "../ops/host-mem.js";
import { getRuntimeConfig } from "../org/store/runtime-config.js";
import { effectiveSessionMemoryPolicy } from "../sessions/session-memory-policy.js";
import { cgroupOf, processUsage } from "../ops/process-usage.js";
import { tenantSlug } from "./catalog.js";
import { createKeyedSerializer } from "./restore-adopt.js";
import { ensureSessionContainerViaRelay, sessionEnsureArgv, tmuxInSessionContainer } from "./session-tmux.js";
import { BOX_CGFREEZE } from "./terminal-isolation.js";
import { isSessionGoneError, tmux } from "./tmux-exec.js";

const execFileAsync = promisify(execFile);
const MiB = 1048576;
export const SCOPE_ROOT = "/lively.slice/lively-sessions.slice/";

export interface ResourceRequest {
  action: "inspect" | "resize" | "release";
  version?: string; cpus?: number; memMb?: number;
  /** 지금 쓰는 양보다 작은 메모리면 거절하지 않고 쓰는 양이 줄 때 적용한다. 세션 컨테이너의 브로커만 안다. 모르는 쪽은 지금처럼 거절한다. */
  whenFree?: true;
  /** 중앙에서 이 워크스페이스에 허용한 최대치. 고객의 컴퓨터에는 걸지 않는다. heldMb는 다른 세션들이 이미 더 쥔 몫이다. */
  limits?: { memMb?: number; extraMb?: number; heldMb?: number };
  /** 상한을 걸고 띄운 정책(세션 또는 작업). 반환하면 이 값으로 돌아간다. 0은 상한 없음이다. */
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
      resources: { action: q.action, version: q.version, cpus: q.cpus, memMb: q.memMb, ...(q.whenFree ? { whenFree: true } : {}), ...(q.limits ? { limits: q.limits } : {}) },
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

// ── ② 이 컴퓨터가 상한을 건 자리(systemd scope · 작업 컨테이너) ──
/** 바꿀 상한. 없는 항목은 그대로 두고, null은 상한 없음이다. */
export interface CapChange { highMb?: number | null; maxMb?: number | null; cpus?: number | null }
export interface CapIo {
  /** 그 자리의 cgroup 파일. 자리가 사라졌으면 null. */
  read(file: string): Promise<string | null>;
  limit(want: CapChange): Promise<void>;
  /** 사용량을 확인하고 상한을 낮추는 사이에 더 쓰지 못하게 한다. 돌려준 함수로 푼다. 상한을 바꿨으면 applied가 참이다. */
  squeeze(lineMb: number, highMb: number | null): Promise<(applied: boolean) => Promise<void>>;
  availableMb(): Promise<number>;
  cores: number;
  totalMb: number;
  wait(ms: number): Promise<void>;
}
const cpuArg = (cpus: number | null | undefined) => cpus === undefined ? "-" : cpus === null ? "infinity" : `${Math.round(cpus * 100)}%`;
const memArg = (n: number | null | undefined) => n === undefined ? "-" : n === null ? "infinity" : `${n}M`;
const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

/** systemd scope의 상한. 직접 쓴 값은 daemon-reload 때 옛 값으로 돌아가므로 root 래퍼가 systemd에 맡긴다. */
export function scopeIo(unit: string, run = async (args: string[]): Promise<void> => { await execFileAsync("sudo", ["-n", "--", BOX_CGFREEZE, "limit", unit, ...args], { timeout: 15_000 }); }): CapIo {
  return {
    read: (file) => fsp.readFile(`/sys/fs/cgroup${SCOPE_ROOT}${unit}/${file}`, "utf8").then((s) => s.trim(), () => null),
    limit: (w) => run([memArg(w.highMb), memArg(w.maxMb), cpuArg(w.cpus)]),
    // 스로틀선을 먼저 건다. 넘친 쪽이 죽지 않고 느려진다. 상한을 바꿨으면 그때 새 스로틀선까지 정해졌으므로 되돌리지 않는다.
    squeeze: async (lineMb, highMb) => { await run([memArg(lineMb), "-", "-"]); return async (applied) => { if (!applied) await run([memArg(highMb), "-", "-"]); }; },
    availableMb: memAvailableMb, cores: os.cpus().length, totalMb: memTotalMb(), wait: pause,
  };
}
const stat = (text: string | null, key: string): number | null => {
  const m = new RegExp(`^${key} (\\d+)$`, "m").exec(text ?? "");
  return m ? Number(m[1]) : null;
};
const mb = (bytes: number) => Math.round(bytes / MiB);

async function observeCap(id: string, io: CapIo) {
  const [current, memStat, max, high, cpuMax, cpuStat, events] = await Promise.all(
    ["memory.current", "memory.stat", "memory.max", "memory.high", "cpu.max", "cpu.stat", "memory.events"].map((f) => io.read(f)));
  if (current === null || max === null) return null;
  const file = [stat(memStat, "active_file"), stat(memStat, "inactive_file")];
  const used = Number(current);
  const held = file.includes(null) ? null : mb(Math.max(0, used - file[0]! - file[1]!));
  const [quota, period] = String(cpuMax ?? "max").split(/\s+/).map(Number);
  const cpus = quota! > 0 && period! > 0 ? quota! / period! : null;
  const size = (v: string | null) => v === null || v === "max" ? null : mb(Number(v));
  const maxMb = size(max), highMb = size(high);
  return {
    usedMb: mb(used), maxMb, highMb,
    // 이 자리가 실제로 쓸 수 있는 양. 스로틀선만 있는 정책이면 그 선이 상한 노릇을 한다.
    memMb: maxMb === null ? highMb : highMb === null ? maxMb : Math.min(maxMb, highMb),
    // 모든 코어를 허용한 상한은 없는 것과 같다.
    cpus: cpus !== null && cpus >= io.cores ? null : cpus,
    cpuSeconds: (stat(cpuStat, "usage_usec") ?? 0) / 1e6, oomKills: stat(events, "oom_kill") ?? 0,
    // 회수할 수 없는 양에 여유를 더한 값. 이보다 작게 줄이면 커널이 프로세스를 끝낸다.
    floorMb: held === null ? null : Math.max(256, Math.ceil(Math.max(held + 192, held / 0.9) / 64) * 64),
    // 상한 자체가 판 번호다. 누가 먼저 바꿨으면 앞서 조회한 요청은 맞지 않는다.
    version: createHash("sha256").update([id, max, high, cpuMax].join(":")).digest("hex").slice(0, 32),
  };
}

const turns = createKeyedSerializer();
/** 상한이 걸린 자리 하나를 조회하고 바꾼다. 화면과 세션이 같은 판 번호로 함께 보내도 하나만 적용되게 차례로 한다. */
export const cappedResources = (id: string, q: ResourceRequest, io: CapIo): Promise<ResourceReport> => turns.run(id, () => changeCap(id, q, io));

async function changeCap(id: string, q: ResourceRequest, io: CapIo): Promise<ResourceReport> {
  const seen = await observeCap(id, io);
  if (!seen) return { status: "unavailable", reason: "session-not-running" };
  let now = seen;
  const policy = { maxMb: q.policy?.maxMb || null, highMb: q.policy?.highMb || null };
  const baseMb = policy.maxMb ?? policy.highMb;
  const top = { cpus: io.cores, memMb: baseMb ? Math.min(io.totalMb, baseMb * 2) : io.totalMb };
  const room = Math.max(0, await io.availableMb() - HOST_RESERVE_MB);
  const report = (status: string, extra: Record<string, unknown> = {}): ResourceReport => ({
    status, at: Date.now(), version: now.version, cpus: now.cpus, cpuSeconds: now.cpuSeconds, memMb: now.memMb, usedMb: now.usedMb,
    // 단일 서버에는 세션별 예약이 없다. 이 컴퓨터의 실제 여유로 판단한다.
    requestMb: null, oomKills: now.oomKills, base: { cpus: null, memMb: baseMb }, ceiling: top, floor: { cpus: 0.25, memMb: now.floorMb },
    available: { cpus: top.cpus, memMb: Math.min(top.memMb, now.usedMb + room) },
    adjustable: { cpus: "now", memUp: "now", memDown: "now" }, appliesAt: null, reason: null, ...extra,
  });
  if (q.action === "inspect") return report("observed");
  if (q.version !== now.version) return report("stale");
  const release = q.action === "release";
  const want: CapChange = {};
  if (release) { want.cpus = null; want.maxMb = policy.maxMb; want.highMb = policy.highMb; }
  else {
    if (q.cpus !== undefined) {
      if (q.cpus > top.cpus) return report("limit", { reason: "cpu-ceiling" });
      if (q.cpus < 0.25) return report("limit", { reason: "below-minimum" });
      want.cpus = q.cpus;
    }
    if (q.memMb !== undefined) {
      if (q.memMb < 256) return report("limit", { reason: "below-minimum" });
      if (q.memMb > top.memMb) return report("limit", { reason: "memory-ceiling" });
      if (q.memMb > (now.memMb ?? Infinity) && q.memMb - now.usedMb > room) return report("capacity", { reason: "node-memory" });
      want.maxMb = q.memMb; want.highMb = null;
    }
  }
  // 이번에 낮추는 상한. 스로틀선만 낮추는 것은 죽이지 않으므로 여기서 세지 않는다.
  const lower = want.maxMb != null && want.maxMb < (now.maxMb ?? Infinity) ? want.maxMb : null;
  let waiting = false;
  // 기본보다 많이 쓰는 중에 돌려주면 CPU만 돌려준다. 지금 쓰는 양에 맞춰 조이면 아직 자라는 프로세스가 곧 죽는다.
  const keepMemory = () => { delete want.maxMb; delete want.highMb; waiting = true; };
  if (lower !== null && (now.floorMb === null || lower < now.floorMb)) {
    if (!release) return report("restart-required", { reason: "memory-in-use" });
    keepMemory();
  }
  try {
    if (lower !== null && !waiting) {
      const line = lower - Math.floor(Math.max(192, lower * 0.1) / 2);
      const undo = await io.squeeze(line, now.highMb);
      let applied = false;
      try {
        let used = Infinity;
        for (let i = 0; i < 20; i++) { used = mb(Number(await io.read("memory.current") ?? Infinity)); if (used <= line) break; await io.wait(50); }
        if (used <= line) { await io.limit(want); applied = true; }
      } finally { await undo(applied); }
      if (!applied) {
        if (!release) { now = await observeCap(id, io) ?? now; return report("restart-required", { reason: "memory-in-use" }); }
        keepMemory();
        await io.limit(want);
      }
    } else await io.limit(want);
  } catch { now = await observeCap(id, io) ?? now; return report("reconcile-required", { reason: "partly-applied" }); }
  // 명령이 성공해도 되읽은 값이 같아야 적용한 것이다. systemd는 daemon-reload 직후에 값을 조금 늦게 옮긴다(2026-12-22 실측).
  const same = (target: number | null | undefined, actual: number | null, slack: number) =>
    target === undefined || (target === null ? actual === null : actual !== null && Math.abs(actual - target) <= slack);
  let settled = false;
  for (let i = 0; i < 20 && !settled; i++) {
    if (i) await io.wait(50);
    const after = await observeCap(id, io);
    if (!after) return { status: "unavailable", reason: "session-not-running" };
    now = after;
    settled = same(want.maxMb, now.maxMb, 0) && same(want.highMb, now.highMb, 0) && same(want.cpus != null && want.cpus >= io.cores ? null : want.cpus, now.cpus, 0.02);
  }
  if (!settled) return report("reconcile-required", { reason: "partly-applied" });
  // 여기에는 이어서 돌려받는 정비가 없다. 적용 시점을 지어내지 않고, 다 쓴 뒤 다시 부르게 한다.
  return waiting ? report("releasing", { reason: "memory-in-use" }) : report("applied", { appliesAt: "now" });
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
      if (!/^[A-Za-z0-9_@:.-]+\.scope$/.test(unit)) continue;
      // 게이트웨이는 정책을 함께 보낸다. 따로 연결된 리눅스 컴퓨터는 그 컴퓨터가 세션을 띄울 때 쓴 정책을 본다.
      const policy = q.policy ?? await effectiveSessionMemoryPolicy(() => getRuntimeConfig().then((c) => c.session_memory_policy))
        .then((p) => ({ highMb: p.per_session_high_mb, maxMb: p.per_session_max_mb }));
      return cappedResources(unit, { ...q, policy }, scopeIo(unit));
    }
  }
  return nativeResources(roots, q);
}
