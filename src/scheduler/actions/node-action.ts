// 크론 액션: 노드 작업(node_action · #6097) — 노드에서 도는 등록 작업(첫 작업: 저장소 정리 storage.evict).
//
//  흐름: 중앙 org_cron 이 울린다 → 여기서 판정(노드 있나 · 주인 이름인가 · 켜져 있나 · 그 작업을 아나) → org_task 에 노드 작업 행
//   (exec_profile='action', node_pref=그 노드)을 넣는다 → 태스크 스케줄러가 그 노드에 runAction 을 보낸다 → 노드가 kit 러너를
//   tmux 판으로 띄운다 → taskdone → markFinished 가 결과 수치를 이 잡의 last_summary.node_action 에 덧댄다(cron-task-feedback).
//
//  판정 결과의 뜻(cron-breaker 와 같은 낱말)
//   · error    — 기다려도 안 풀린다(노드 삭제 · 차단 · 주인 아닌 이름). 브레이커가 센다.
//   · skipped  — 이번 회차만 건너뜀(오프라인 · 옛 kit · 이미 대기·실행 중). 브레이커 중립.
//   · deferred — 1회성 잡이 오프라인. 기록하지 않고 다음 tick 에 다시 본다.
//
//  ⚠ 행을 만드는 곳은 노드 화면(기본 켬 · 사람의 켜기/끄기)뿐이다 — cron_set 은 node_action 생성·수정을 거절한다(capabilities/cron.ts).
//  ⓘ 1차 릴리스(스텁 skipped)에서 값을 먼저 올렸으므로, 이 릴리스를 되돌려도 구버전 부팅은 안 깨진다(행은 남고 스텁이 건너뛴다).
import { pinFireGate } from "../node-pin-store.js";
import { getNode } from "../../node/store.js";
import { NODE_ACTION_CONTRACT, NODE_ACTION_KEYS, nodeSupportsAction } from "../../node/protocol.js";
import { createActionTask } from "../../node/task-store.js";
import type { CronJob } from "../registry.js";

/** (순수) 크론 잡 params → 러너 계약 v1 params(자동 모드). 사람이 정한 기준만 옮긴다 — 경로·명령은 싣지 않는다. */
export function evictRunnerParams(p: Record<string, unknown>): Record<string, unknown> {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
  const out: Record<string, unknown> = { v: NODE_ACTION_CONTRACT, mode: "auto" };
  const pf = num(p.pressure_free_gb), tf = num(p.target_free_gb), idle = num(p.idle_days);
  if (pf !== undefined) out.pressure_free_gb = pf;
  if (tf !== undefined) out.target_free_gb = tf;
  if (idle !== undefined) out.idle_days = idle;
  return out;
}

export async function runNodeAction(params: Record<string, unknown>, job?: Pick<CronJob, "id" | "run_once">): Promise<{ status: string; summary: unknown }> {
  const nodeId = typeof params.node === "string" ? params.node.trim() : "";
  const action = typeof params.action_key === "string" ? params.action_key.trim() : "";
  if (!nodeId) return { status: "error", summary: { error: "노드 작업에 노드(node)가 없다" } };
  if (!(NODE_ACTION_KEYS as readonly string[]).includes(action)) return { status: "error", summary: { error: `모르는 노드 작업: ${action || "(비어 있음)"}` } };
  if (action !== "storage.evict") return { status: "error", summary: { error: `${action} 은 주기 실행 대상이 아니다(사람이 화면에서 띄운다)` } };

  const v = await pinFireGate({ action: "node_action", nodeId, params, runOnce: !!job?.run_once, checkHarness: false });
  if (v.kind === "error") return { status: "error", summary: { error: v.reason } };
  if (v.kind === "skip") return { status: "skipped", summary: { skipped: v.reason } };
  if (v.kind === "defer") return { status: "deferred", summary: { deferred: v.reason } };

  //  그 작업을 아는 kit 인가 — 모르면 건너뛴다(브레이커 중립). 노드 줄이 «lively update 필요» 를 띄운다.
  const row = await getNode(nodeId).catch(() => undefined);
  if (!nodeSupportsAction(row?.agent_caps, action)) {
    return { status: "skipped", summary: { skipped: "node outdated — 이 컴퓨터의 lively 가 이 작업을 모른다(lively update)" } };
  }
  const task = await createActionTask({
    requester: v.requester, requesterSession: job?.id ? `cron:${job.id}` : null,
    nodeId, action, params: evictRunnerParams(params),
  });
  //  같은 노드에 노드 작업이 이미 대기·실행 중(수동 [정리] · 청/녹 이중 발사) — 이번 회차는 건너뛴다.
  if (!task) return { status: "skipped", summary: { skipped: "이 노드에 노드 작업이 이미 대기·실행 중" } };
  //  바로 배정해 본다(헤드리스 잡과 같은 자리 — _headless). 안 되면 스케줄러 tick 이 이어 받는다(대기 상한 10분).
  const { tryAssignNow } = await import("../../node/task-scheduler.js");
  const a = await tryAssignNow(task).catch(() => null);
  return { status: "ok", summary: { task_id: Number(task.id), node: nodeId, action, assigned: !!a?.assigned } };
}
