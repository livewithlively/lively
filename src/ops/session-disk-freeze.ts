// 디스크 위험 단계의 세션 동결 — 직전 감시 주기에 가장 많이 쓴 세션 scope 하나를 cgroup 으로 멈춘다(kill 아님).
//
//  같은 디스크에 게이트웨이 DB 가 있어 100% 면 전면 장애다(disk-guard.ts 머리말). 경고를 사람이 보기 전에 쓰는 쪽을 멈춘다.
//  대상은 세션 슬라이스 아래 box_* 계정의 scope 뿐이다 — 게이트웨이 서비스 · DB 컨테이너는 다른 슬라이스라 래퍼
//  (deploy/linux/box-cgfreeze)가 이름으로도 가리키지 못한다. 동결이라 프로세스 · 작업 상태가 남아 원인을 볼 수 있다.
//  ⚠ 동결된 프로세스는 SIGHUP 을 thaw 전까지 받지 않는다 — 세션 종료(tmux kill-session) · 위탁 시간초과로는 끝나지 않고
//   보이지 않는 scope 로 남는다. 그래서 우리가 멈춘 scope 는 그 세션이 사라지면 여기서 SIGKILL 로 거둔다(reapEnded).
import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Level } from "./health.js";
import type { BoxAlert } from "./box-watch.js";
import { itemsPool } from "../db/client.js";
import { effectiveStoragePolicy } from "../org/policies/storage-policy.js";
import { loadStoragePolicy } from "../org/policies/runtime-loaders.js";
import { readProcTable, sessionPidOwners } from "../sessions/session-rss.js";
import { listSessionPanePids } from "../terminal/terminal-sessions.js";
import { logger } from "../log.js";

const execFileAsync = promisify(execFile);

/** root 래퍼 — sudoers Cmnd · install-isolation.sh 설치 경로와 문자열이 같아야 한다. */
export const BOX_CGFREEZE = "/opt/lively/libexec/box-cgfreeze";
/** box-cgspawn 의 --slice=lively-sessions.slice 가 놓이는 cgroup 경로(래퍼의 SLICE_DIR 과 같다). */
export const SESSIONS_SLICE_DIR = "/sys/fs/cgroup/lively.slice/lively-sessions.slice";
/** 한 감시 주기 동안 이보다 적게 쓴 세션은 멈추지 않는다 — 디스크를 채운 원인이 세션이 아닐 때(DB · 로그) 조용히 일하던 세션을 지킨다. */
export const FREEZE_MIN_WRITE_BYTES_PER_TICK = 1024 ** 3;

const SESSION_OS_USER = /^box_[a-z0-9-]+$/;

/** 래퍼 `io` 출력(«<unit> <바이트> <출처>» 줄들) → unit → 누적 쓴 바이트. 모양이 아닌 줄은 버린다. */
export function parseIoSample(stdout: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of stdout.split("\n")) {
    const m = /^(\S+\.scope) (\d+) \S+$/.exec(line.trim());
    if (m) out.set(m[1]!, Number(m[2]));
  }
  return out;
}

export interface FreezeCandidate { unit: string; deltaBytes: number }

/**
 * 직전 표본 대비 쓴 양이 바닥 이상인 scope 를 많이 쓴 순으로. 직전 표본이 없으면 빈 배열 — 누적값만으로는 «최근» 을 모른다.
 *  직전 표본에 없던 scope 는 그 사이에 생겼으니 누적 전부가 이번 주기의 쓰기다. 누적이 줄면(/proc 합산에서 프로세스가 끝남) 0 으로 본다.
 */
export function rankWriters(prev: Map<string, number> | null, cur: Map<string, number>, minBytes: number): FreezeCandidate[] {
  if (!prev) return [];
  const out: FreezeCandidate[] = [];
  for (const [unit, bytes] of cur) {
    const deltaBytes = Math.max(0, bytes - (prev.get(unit) ?? 0));
    if (deltaBytes >= minBytes) out.push({ unit, deltaBytes });
  }
  return out.sort((a, b) => b.deltaBytes - a.deltaBytes || a.unit.localeCompare(b.unit));
}

export interface ScopeInfo {
  unit: string;
  pids: number[];
  /** scope 프로세스의 OS 계정 이름(첫 pid 의 실 uid). 못 읽으면 null. */
  osUser: string | null;
  frozen: boolean;
}

/** 이 scope 를 멈추면 안 되는 까닭(없으면 null). */
export function freezeExclusion(info: ScopeInfo, selfPids: ReadonlySet<number>): string | null {
  if (info.frozen) return "이미 동결됨";
  if (info.pids.length === 0) return "프로세스 없음";
  if (info.pids.some((p) => selfPids.has(p))) return "게이트웨이 프로세스가 들어 있음";
  if (!info.osUser || !SESSION_OS_USER.test(info.osUser)) return `세션 계정(box_*)이 아님: ${info.osUser ?? "(모름)"}`;
  return null;
}

export interface SessionIdentity { sessionId: string | null; taskId: number | null }

const fmtBytes = (b: number): string =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)}GB` : `${Math.round(b / 1024 ** 2)}MB`;

/** 동결했거나(frozen=true) 동결하지 못했을 때(false) 알릴 내용. 못 멈췄어도 누가 쓰는지는 사람이 알아야 한다. */
export function freezeAlertFor(c: FreezeCandidate, info: ScopeInfo, who: SessionIdentity, intervalMs: number, frozen: boolean): BoxAlert {
  const minutes = Math.max(1, Math.round(intervalMs / 60_000));
  const whoLine = `소유자 ${info.osUser} · 세션 ${who.sessionId ?? "(못 찾음)"} · 위탁 ${who.taskId != null ? `#${who.taskId}` : "아님"} · scope ${c.unit}`;
  const detail = { unit: c.unit, osUser: info.osUser, sessionId: who.sessionId, taskId: who.taskId, writeBytes: c.deltaBytes, intervalMs, frozen };
  if (!frozen) {
    return {
      severity: "critical",
      title: `⚠ 디스크 위험 — 쓰기가 가장 많은 세션을 멈추지 못했습니다 (${info.osUser})`,
      text: `직전 ${minutes}분 동안 ${fmtBytes(c.deltaBytes)}를 쓴 세션이 있는데 동결에 실패했습니다(래퍼 ${BOX_CGFREEZE} · sudoers 확인).\n${whoLine}\n`
        + `→ 그 세션을 직접 멈추거나 끝내세요.`,
      detail,
    };
  }
  return {
    severity: "critical",
    title: `⚠ 디스크 위험 — 쓰기가 가장 많은 세션을 멈췄습니다 (${info.osUser})`,
    text: `디스크가 위험 단계라 직전 ${minutes}분 동안 ${fmtBytes(c.deltaBytes)}를 쓴 세션을 cgroup 으로 동결했습니다. 프로세스는 그대로 살아 있습니다.\n`
      + `${whoLine}\n`
      + `→ 끝내려면 박스에서 \`sudo ${BOX_CGFREEZE} kill ${c.unit}\` (세션 화면에서 종료해도 이 게이트웨이가 다음 주기에 거둡니다).\n`
      + `→ 이어서 돌리려면 그 세션이 쓰던 큰 파일을 비운 뒤(\`truncate -s 0\` — 열린 파일은 지워도 공간이 안 돌아온다) \`sudo ${BOX_CGFREEZE} thaw ${c.unit}\`.`,
    detail,
  };
}

export interface FreezeDeps {
  /** 정책이 켜져 있고 이 박스에 래퍼가 있나. */
  enabled(): Promise<boolean>;
  /** 세션 scope 별 누적 쓴 바이트. 못 재면 null. */
  sample(): Promise<Map<string, number> | null>;
  inspect(unit: string): Promise<ScopeInfo | null>;
  identify(info: ScopeInfo): Promise<SessionIdentity>;
  /** 지금 살아 있는 세션 id. tmux 를 못 읽으면 null(그때는 아무것도 거두지 않는다). */
  liveSessionIds(): Promise<Set<string> | null>;
  /** 실패하면 던진다. */
  freeze(unit: string): Promise<void>;
  kill(unit: string): Promise<void>;
  selfPids(): ReadonlySet<number>;
  intervalMs: number;
  minBytes?: number;
}

let prevSample: Map<string, number> | null = null;
/** 이 게이트웨이가 멈춘 scope → 그 세션 id. 세션이 사라지면 reapEnded 가 거둔다. */
const frozenByUs = new Map<string, string | null>();

export function resetSessionFreeze(): void { prevSample = null; frozenByUs.clear(); }

/**
 * 우리가 멈춘 scope 정리 — 사람이 풀었거나 scope 가 사라졌으면 장부에서 지우고, 세션이 끝났는데 동결된 채 남았으면 SIGKILL 한다.
 *  세션 id 를 모르는 scope 는 거두지 않는다(끝났는지 판정할 근거가 없다 — 경보 문구의 kill 안내가 남는다).
 */
async function reapEnded(deps: FreezeDeps): Promise<void> {
  if (frozenByUs.size === 0) return;
  const live = await deps.liveSessionIds();
  for (const [unit, sessionId] of [...frozenByUs]) {
    const info = await deps.inspect(unit);
    if (!info || !info.frozen) { frozenByUs.delete(unit); continue; }
    if (!live || !sessionId || live.has(sessionId)) continue;
    try {
      await deps.kill(unit);
      frozenByUs.delete(unit);
      logger.warn({ unit, sessionId }, "동결한 세션이 끝났다 — 남은 scope 프로세스를 거뒀다");
    } catch (err) {
      logger.warn({ err, unit, sessionId }, "동결한 세션의 scope 를 거두지 못했다");
    }
  }
}

/**
 * 감시 주기마다 부른다 — 위험 단계가 아니어도 표본은 뜬다(다음 주기의 «직전» 이 된다). 위험 단계면 많이 쓴 순으로 보며
 *  멈춰도 되는 첫 scope 하나를 동결하고 알릴 내용을 돌려준다. 던지지 않는다.
 */
export async function sessionFreezeTick(level: Level, deps: FreezeDeps): Promise<BoxAlert | null> {
  //  거두기는 정책 확인보다 앞이다 — 정책을 끄는 것은 «새로 얼리지 않는다» 이지 이미 얼린 scope 를 버려 두라는 뜻이 아니다
  //   (경보가 «세션 화면에서 종료해도 다음 주기에 거둔다» 고 약속했다). 얼린 것이 없으면 아무것도 부르지 않는다.
  await reapEnded(deps).catch((err) => logger.warn({ err }, "동결 scope 정리 실패"));
  if (!(await deps.enabled())) { prevSample = null; return null; }
  const cur = await deps.sample();
  const prev = prevSample;
  prevSample = cur;
  if (!cur || level !== "critical") return null;
  for (const c of rankWriters(prev, cur, deps.minBytes ?? FREEZE_MIN_WRITE_BYTES_PER_TICK)) {
    const info = await deps.inspect(c.unit);
    if (!info) continue;
    const why = freezeExclusion(info, deps.selfPids());
    if (why) { logger.info({ unit: c.unit, deltaBytes: c.deltaBytes, why }, "디스크 위험 — 쓰기 상위 scope 를 동결 대상에서 뺀다"); continue; }
    const who = await deps.identify(info).catch((): SessionIdentity => ({ sessionId: null, taskId: null }));
    try {
      await deps.freeze(c.unit);
    } catch (err) {
      logger.warn({ err, unit: c.unit }, "디스크 위험 — 세션 동결 실패");
      return freezeAlertFor(c, info, who, deps.intervalMs, false);
    }
    frozenByUs.set(c.unit, who.sessionId);
    return freezeAlertFor(c, info, who, deps.intervalMs, true);
  }
  return null;
}

// ── 박스 위 실물 ──────────────────────────────────────────────────────────

/** /proc/<pid>/status 의 실 uid. */
export function parseRealUid(statusText: string): number | null {
  const m = /^Uid:\s+(\d+)/m.exec(statusText);
  return m ? Number(m[1]) : null;
}

/** /etc/passwd 본문에서 uid 의 이름. */
export function passwdName(passwdText: string, uid: number): string | null {
  for (const line of passwdText.split("\n")) {
    const f = line.split(":");
    if (f.length >= 3 && Number(f[2]) === uid && f[0]) return f[0];
  }
  return null;
}

async function runCgfreeze(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("sudo", ["-n", "--", BOX_CGFREEZE, ...args], { timeout: 30_000, maxBuffer: 4 << 20 });
  return stdout;
}

export function liveFreezeDeps(intervalMs: number): FreezeDeps {
  return {
    enabled: async () =>
      process.platform === "linux" && existsSync(BOX_CGFREEZE)
      && (await effectiveStoragePolicy(loadStoragePolicy)).session_disk_freeze_enabled,
    sample: async () => {
      try { return parseIoSample(await runCgfreeze(["io"])); } catch (err) {
        logger.warn({ err }, "세션 scope 쓰기량 조회 실패 — 이번 주기는 동결 판정을 건너뛴다");
        return null;
      }
    },
    inspect: async (unit) => {
      const dir = `${SESSIONS_SLICE_DIR}/${unit}`;
      try {
        const pids = (await fsp.readFile(`${dir}/cgroup.procs`, "utf8")).split("\n").map(Number).filter((n) => Number.isInteger(n) && n > 0);
        const frozen = (await fsp.readFile(`${dir}/cgroup.freeze`, "utf8").catch(() => "0")).trim() === "1";
        let osUser: string | null = null;
        if (pids.length) {
          const uid = parseRealUid(await fsp.readFile(`/proc/${pids[0]}/status`, "utf8").catch(() => ""));
          if (uid !== null) osUser = passwdName(await fsp.readFile("/etc/passwd", "utf8").catch(() => ""), uid);
        }
        return { unit, pids, osUser, frozen };
      } catch { return null; }   // scope 가 그 사이 사라졌다
    },
    identify: async (info) => {
      const [table, panes] = await Promise.all([readProcTable(), listSessionPanePids()]);
      const owners = sessionPidOwners(table, panes.panes);
      const sessionId = info.pids.map((p) => owners.get(p)?.sessionId).find((s): s is string => !!s) ?? null;
      let taskId: number | null = null;
      if (sessionId) {
        const r = await itemsPool.query<{ id: string }>(`SELECT id FROM org_task WHERE session_id = $1 ORDER BY id DESC LIMIT 1`, [sessionId])
          .catch(() => null);
        if (r?.rows[0]) taskId = Number(r.rows[0].id);
      }
      return { sessionId, taskId };
    },
    liveSessionIds: async () => {
      const panes = await listSessionPanePids();
      return panes.ok ? new Set(panes.panes.keys()) : null;
    },
    freeze: async (unit) => { await runCgfreeze(["freeze", unit]); },
    kill: async (unit) => { await runCgfreeze(["kill", unit]); },
    selfPids: () => new Set([process.pid, process.ppid]),
    intervalMs,
  };
}
