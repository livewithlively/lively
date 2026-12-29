// 위탁을 하는 에이전트의 실행(#6830) — 판이 끝난 모양을 읽는 규칙. 순수. 저장소와 컴퓨터에 잇는 것은 delegated-live.ts 다.
//  위탁(정기 작업이 낸 것까지)은 접수 기록(org_task) 하나, 실행 하나로 남는다. 줄 · 컴퓨터 고르기 · 계정은 접수 기록으로 정하고(node/task-scheduler), 실행의 구간 하나가 판 하나다.
import type { AgentJobStatus, WorkMark } from "../agent-jobs/plan.js";
import type { WorkReport } from "../agent-jobs/work-runner.js";
import type { AssignFailCode } from "../node/assign-outcome.js";
import type { DelegateStatus, DelegateTask } from "../node/task-store.js";
import type { RunState } from "./store.js";

/** 위탁의 구간을 돌리는 실행기의 이름(org_agent_run_segment.executor). 띄우기와 끝맺기를 실행 코어가 아니라 delegated-live.ts 가 한다. */
export const WORK_EXECUTOR = "work";

export type WorkEnd =
  /** 멈추라고 해서 멈췄다. why 가 있으면 사람이 취소한 것이 아니라 서버가 멈췄다(시킨 사람이 비활성이 됨). */
  | { do: "stopped"; why: string | null }
  /** 뜨지 못했다 — 시도 수를 쓰지 않고 잠시 뒤 다시 띄운다. */
  | { do: "relaunch"; code: AssignFailCode; why: string }
  /** 돌다가 답이 끊겼다 — 처음부터 다시 돌린다. */
  | { do: "again" }
  /** 하네스가 뜨기 전에 끝났고 다시 해도 같다. */
  | { do: "refuse"; why: string }
  /** 끝났다. cut = 하네스가 스스로 끝낸 판이 아니다(task-scheduler.TaskHands). */
  | { do: "finish"; ok: boolean; exit: number | null; cut: boolean; summary?: string; error?: string; failure?: string; metrics?: WorkReport["metrics"] };

/** 끝난 작업을 읽는다. online = 그 컴퓨터가 지금 붙어 있나 · stall = 무출력으로 끊었을 때의 문장. */
export function endOf(
  j: { status: AgentJobStatus; result: unknown; error: string | null; cancel_reason: string | null },
  t: Pick<DelegateTask, "attempt" | "max_attempts" | "timeout_sec" | "node_id">, o: { online: boolean; stall: string },
): WorkEnd {
  const m = (j.result ?? {}) as WorkMark, w = m.work, why = j.error || "판을 띄우지 못했습니다";
  const cut = (error: string): WorkEnd => ({ do: "finish", ok: false, exit: null, cut: true, error, ...(w ? { summary: w.summary, metrics: w.metrics } : {}) });
  const lost = (): WorkEnd => (t.attempt < t.max_attempts ? { do: "again" } : cut(`node-lost(${t.node_id})`));
  if (j.status === "canceled") return { do: "stopped", why: j.cancel_reason };
  if (m.unlaunched) return m.unlaunched.fatal ? { do: "refuse", why } : { do: "relaunch", code: m.unlaunched.code, why };
  if (m.lost) return lost();
  if (j.status === "timeout") return cut(`timeout(${t.timeout_sec}s)`);
  if (!w) return { do: "refuse", why };
  if (w.stop === "stall") return cut(o.stall);
  //  밖에서 닫힌 판 — 사람이 세션을 닫았거나, 그 컴퓨터가 꺼지는 중이다.
  if (w.stop) return o.online ? cut("세션이 닫혀 끝났습니다") : lost();
  return { do: "finish", ok: w.exit === 0, exit: w.exit, cut: false, summary: w.summary, metrics: w.metrics, ...(w.exit === 0 ? {} : { error: w.error || `exit=${w.exit}`, failure: w.failure }) };
}

/** 접수 기록이 끝난 상태 → 실행의 끝난 상태. 끝나지 않았으면 null. */
export const endedAs = (s: DelegateStatus): Extract<RunState, "done" | "failed" | "cancelled"> | null => (s === "done" || s === "failed" ? s : s === "canceled" ? "cancelled" : null);

/** 못 띄운 위탁을 다시 해 볼 때 — 접수 기록의 결과(result.relaunch)에 둔다. n = 잇따라 못 띄운 수 · spent = 그동안 띄우는 데 쓴 시간(ms). */
export interface Relaunch { n: number; next: string; spent: number }
export const relaunchOf = (result: unknown): Relaunch | null => {
  const r = (result as { relaunch?: Partial<Relaunch> } | null)?.relaunch;
  return r && Number(r.n) > 0 && Number.isFinite(Date.parse(String(r.next))) ? { n: Number(r.n), next: String(r.next), spent: Number(r.spent) || 0 } : null;
};
/** 띄우는 데 쓴 시간이 모두 이만큼이면 그만 띄워 본다. */
export const LAUNCH_MAX_MS = 20 * 60_000;
/**
 * 못 띄운 위탁에 적을 것. null = 그만 띄워 본다(한 번은 다시 띄운다).
 *  띄우는 데 쓴 시간은 줄에서 기다린 시간에 넣지 않는다 — 넣으면 저장소를 받다가 멈춘 위탁은 다시 떠 보지도 못하고 대기 상한에 걸린다.
 */
export function nextRelaunch(was: Relaunch | null, t: { queuedAt: number; startedAt: number }, now: number, delay: (n: number) => number): { relaunch: Relaunch; requeued_at: string } | null {
  const took = Math.max(0, now - t.startedAt), spent = (was?.spent ?? 0) + took, n = (was?.n ?? 0) + 1;
  return was && spent >= LAUNCH_MAX_MS ? null : { relaunch: { n, next: new Date(now + delay(n)).toISOString(), spent }, requeued_at: new Date(t.queuedAt + took).toISOString() };
}
