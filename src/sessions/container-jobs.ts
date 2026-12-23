// 세션 컨테이너 안에서 하네스가 띄운 작업이 도나. 회수기(session-reaper)와 종료 규칙이 쓰고, 고객 기기의 게스트(#6707)에서는 노드 에이전트도 쓴다(node/stop-step).
//  ⚠ 노드 번들에 실린다. DB 를 무는 것을 여기서 부르지 않는다.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { logger } from "../log.js";
import { sessionExecConfigured, sessionSpawnArgv } from "../terminal/session-exec.js";
import { tmux } from "../terminal/tmux-exec.js";
import { parsePsTable, PS_COLUMNS_WITH_SID, sessionJobDetails, type ProcEntry } from "./session-rss.js";

const execFileAsync = promisify(execFile);

/** ⑥ 판정의 세 갈래 — 작업이 있다(jobs) · **판정하지 못했다**(unknown) · 그 밖은 «없음 확정». */
export interface JobVerdicts { jobs: ReadonlySet<string>; unknown: ReadonlySet<string> }

/** 그 세션 하나의 pane pid — 그 세션을 지목해(-t) 묻는다. 매니지드에선 중계가 그 세션 컨테이너의 tmux 로 보낸다. 못 물으면 null. */
export async function sessionPanePids(sid: string): Promise<number[] | null> {
  try {
    const out = await tmux(["list-panes", "-t", sid, "-F", "#{pane_pid}"]);
    const pids = out.split("\n").map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0);
    return pids.length ? pids : null;
  } catch { return null; }
}

/**
 * #4695 — 세션 컨테이너(매니지드)의 ⑥ 판정. **세션마다 그 세션의 컨테이너 안에서만** 본다: pane pid 도(그 세션을 지목한 list-panes) ·
 *  프로세스 표도(그 컨테이너 안의 ps). 둘은 같은 pid 이름공간이라 맞물린다.
 *  ⚠ 왜 resolveJobVerdicts 를 그대로 못 쓰나(실측 2026-10-15 lively-46e3 롤 직후): ① 세션을 지목하지 않은 `list-panes -a` 는 세션당 컨테이너
 *   구조에서 그 세션들의 tmux 에 닿지 않는다 — 후보 전부가 «pane 없음» 이라 종료 규칙이 한 세션도 못 껐다(정비 로그 kept.jobs-unknown).
 *   ② 게이트웨이 자기 /proc 표(local)는 pid 이름공간이 달라, 컨테이너 안의 pane pid(예: 28)가 게이트웨이의 **다른** 프로세스와 겹치면
 *   엉뚱한 나무로 «판정됨» 이 될 수 있다 — 그래서 여기선 local 을 아예 안 본다.
 *  판정 불가(pane 을 못 물음 · 프로브가 던짐 · 빈 표)는 unknown — 종료 규칙은 그 세션을 이번 판에 끄지 않는다.
 */
export async function resolveContainerJobVerdicts(
  ids: ReadonlySet<string>,
  panePidsOf: (sid: string) => Promise<number[] | null>,
  probe: (sid: string) => Promise<Map<number, ProcEntry>>,
): Promise<JobVerdicts> {
  const jobs = new Map<string, string[]>();
  const unknown = new Set<string>();
  const judge = async (sid: string): Promise<void> => {
    const pids = await panePidsOf(sid).catch(() => null);
    if (!pids?.length) { unknown.add(sid); return; }
    let t: Map<number, ProcEntry>;
    try { t = await probe(sid); }
    catch (e) {
      logger.warn({ err: e, id: sid }, "session-reaper: 세션 컨테이너 작업 프로브 실패(그 세션만 판정 불가)");
      unknown.add(sid); return;
    }
    if (!t.size) { unknown.add(sid); return; }
    const d = sessionJobDetails(t, new Map([[sid, pids]])).get(sid);
    if (d) jobs.set(sid, d);
  };
  //  #4697 — 동시에 묻는 세션 수에 상한을 둔다(세션마다 중계 왕복 둘 — 후보가 수백이면 프로세스가 수백 뜬다, 2026-09-04 후보 453 실측).
  //   종료 규칙은 앞에서 20개로 자르지만 옛 회수기는 자르지 않는다.
  const queue = [...ids];
  const worker = async (): Promise<void> => { for (let sid = queue.shift(); sid !== undefined; sid = queue.shift()) await judge(sid); };
  await Promise.all(Array.from({ length: Math.min(CONTAINER_PROBE_CONCURRENCY, queue.length) }, worker));
  if (jobs.size) {
    logger.info({ count: jobs.size, evidence: Object.fromEntries([...jobs].slice(0, JOB_EVIDENCE_SESSIONS)) },
      "session-reaper: ⑥ 하네스가 띄운 작업이 살아 있어 보호한 세션(세션 컨테이너)");
  }
  return { jobs: new Set(jobs.keys()), unknown };
}

/** 세션 컨테이너 작업 프로브를 동시에 몇 개까지 — 세션마다 list-panes·ps 두 왕복(각 8초 상한)이라 후보가 많으면 줄을 세운다. */
export const CONTAINER_PROBE_CONCURRENCY = 8;

/** 로그 한 줄에 실을 세션 수(각 세션당 증거는 session-rss 가 3건으로 자른다). */
export const JOB_EVIDENCE_SESSIONS = 3;

/** 그 세션 **컨테이너 안**의 프로세스 표. 중계가 없거나 실패하면 빈 표(판정 불가). */
export async function probeSessionProcTable(sid: string): Promise<Map<number, ProcEntry>> {
  if (!sessionExecConfigured()) return new Map();          // 셀프호스트 — 중계가 없다(F4)
  //  #6174 — 세션 id 칸을 함께 받는다(gVisor 는 tpgid 를 안 채워, codex 도우미 판별의 «같은 세션» 을 sid 로만 가를 수 있다).
  const argv = sessionSpawnArgv(sid, ["ps", "-eo", PS_COLUMNS_WITH_SID]);
  if (!argv.length) return new Map();
  const { stdout } = await execFileAsync(argv[0]!, argv.slice(1), { timeout: SESSION_PROBE_TIMEOUT_MS, maxBuffer: 4 << 20 });
  return parsePsTable(stdout, { sid: true });
}

/** 컨테이너 프로브 상한. 중계가 uid 프로브 + exec 두 왕복이라 넉넉히 주되, 회수 tick 을 잡아 두지 않는다. */
const SESSION_PROBE_TIMEOUT_MS = 8_000;
