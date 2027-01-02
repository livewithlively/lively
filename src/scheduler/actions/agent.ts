// 크론 액션: 일반 에이전트 태스크(agent_inject·agent_headless) — R16 원문 이동.
import { resolveSessionTmux, injectToSession, resolveJobRunner, HEADLESS_REQUESTER_MISSING, headlessRun, headlessHarness, enqueueHeadlessTask, type HeadlessWork } from "./_headless.js";
import { nodePinTarget } from "../node-pin.js";
import { runLimitMin } from "../run-limit.js";
import { jobHold } from "../job-rule.js";
import { scheduleInvocation } from "../../agent-runtime/invocation.js";
import { pinFireGate } from "../node-pin-store.js";
import { requireScheduleOwner } from "../../auth/member-operation.js";

// 일반 에이전트 태스크 — (세션=환경·맥락) × (params.prompt=작업)을 그대로 세션에 주입. 인박스 체크 없음(스케줄될 때마다 수행).
//  (세션=격리 워크스페이스·계정·하네스 = 작업 환경) × (prompt=작업 지시) → 잡마다 완전히 다른 recurring 에이전트 태스크.
//  세션의 claude 가 자기 워크스페이스 맥락 + lively MCP 로 비동기 수행. fire-and-forget(주입까지가 잡 책임).
export async function runAgentInject(params: Record<string, unknown>, job?: { created_by?: string | null }): Promise<{ status: string; summary: unknown }> {
  const sessionRef = params.session ? String(params.session) : "";
  if (!sessionRef) return { status: "error", summary: { error: "타깃 상시 세션 미설정 — 관리탭 스케줄러에서 상시 세션을 선택하세요." } };
  const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
  if (!prompt) return { status: "error", summary: { error: "params.prompt 미설정 — 잡 입력값에 작업 지시(프롬프트)가 필요합니다.", session: sessionRef } };

  let tmuxSession: string;
  try {
    const member = (typeof params.requester === "string" && params.requester.trim()) || job?.created_by || "";
    await requireScheduleOwner(member, { action: "agent_inject", params });
    tmuxSession = await resolveSessionTmux(sessionRef);
  }
  catch (e) { return { status: "error", summary: { error: (e as Error)?.message ?? String(e), session: sessionRef } }; }

  let receipt;
  try { receipt=await injectToSession(tmuxSession, prompt); }
  catch (e) { return { status: "error", summary: { error: "세션 주입 실패(" + tmuxSession + "): " + ((e as Error)?.message ?? String(e)), session: sessionRef, tmux: tmuxSession } }; }
  return { status: "ok", summary: { ...receipt,injected: true, managed_session: sessionRef, tmux: tmuxSession, prompt_chars: prompt.length } };
}

/** 최근 24시간에 이 예약이 시킨 일의 수. */
async function tasksToday(jobId: string): Promise<number> {
  const { itemsPool } = await import("../../db/client.js");
  return (await itemsPool.query(`SELECT count(*)::int AS n FROM org_task WHERE requester_session=$1 AND created_at > now() - interval '1 day'`, ["cron:" + jobId])).rows[0].n;
}

/**
 * #6830 — 작업에 정해 둔 담당(params.agent_key). 그 에이전트가 멈춰 있으면 그동안 쉰다. 고장으로 세지 않는다 — 다시 일하게 하면 다음 차례부터 돈다.
 *  1회성은 미룬다(deferred) — 쉰 것으로 적으면 한 번도 돌지 못하고 꺼진다. 그 에이전트가 없거나 물러났거나 시킬 수 없으면 고장이다 — 쉰 것으로 적으면 아무도 모른 채 영영 돌지 않는다.
 */
export async function jobAgent(params: Record<string, unknown>, requester: string, once: boolean): Promise<
  { stop: { status: string; summary: unknown } } | { run: { agentKey?: string | null; agentBinding?: "schedule" }; note: { agent?: string } }> {
  const agent = typeof params.agent_key === "string" ? params.agent_key.trim() : "";
  //  앱을 깔 때 담당을 정하지 못한 예약이다(apps/deploy.ts). 담당 없이 돌던 예약과 달리 정하기 전에는 직접 실행해도 돌지 않는다.
  if (!agent && params.needs_agent === true && await (await import("../../v6/record/enabled.js")).agentRecordEnabled())
    return { stop: { status: "error", summary: { error: "이 예약을 맡을 에이전트를 정하지 않았습니다" } } };
  if (!agent) return { run: {}, note: {} };
  const by = await (await import("../../v6/record/task-agent.js")).agentOfJob(agent, requester);
  if (by.broken) return { stop: { status: "error", summary: { error: by.broken, agent } } };
  if (by.rest) return { stop: once ? { status: "deferred", summary: { deferred: by.rest, agent } } : { status: "skipped", summary: { skipped: by.rest, agent } } };
  return { run: { agentKey: by.key, agentBinding: "schedule" }, note: { agent } };
}

// #1058 agent_inject 의 헤드리스판 — 임의 프롬프트를 헤드리스 claude -p 로. 인박스 체크 없음(스케줄될 때마다 접수).
//  상시세션 tmux 주입 대신 위탁(delegate) 헤드리스 claude -p one-shot 을 배치. fire-and-forget: 접수·배치까지가
//  잡 책임(실행·결과수집은 위탁 스케줄러). 매 실행 fresh 컨텍스트(관성 없음).
//  #6097 노드 지정(params.node) — 큐에 넣기 **전에** 판정한다(node-pin.ts 머리말): 영구 불가면 error(브레이커가 센다) ·
//   오프라인이면 skipped(중립) · 1회성 잡이 오프라인이면 deferred(엔진이 기록하지 않고 다음 틱에 다시 본다).
//   노드 지정 잡은 실행 멤버·created_by 폴백을 쓰지 않는다 — 실행 신원은 저장 때 서버가 적은 requester 뿐이다.
export async function runAgentHeadless(params: Record<string, unknown>, jobId: string, createdBy: string | null, job?: { run_once?: boolean }): Promise<{ status: string; summary: unknown }> {
  const next = await headlessWork(params, jobId, createdBy, job, scheduleInvocation() === "schedule");
  return "stop" in next ? next.stop : enqueueHeadlessTask(next.work);
}

/** 이번 차례에 맡길 일. 접수하지 않는다 — 모의 실행도 이 답을 쓴다. clock = 시계가 부른 차례다. */
export async function headlessWork(params: Record<string, unknown>, jobId: string, createdBy: string | null, job: { run_once?: boolean } | undefined, clock: boolean): Promise<
  { stop: { status: string; summary: unknown } } | { work: HeadlessWork }> {
  const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
  if (!prompt) return { stop: { status: "error", summary: { error: "params.prompt 미설정 — 잡 입력값에 작업 지시(프롬프트)가 필요합니다." } } };
  //  실행 기간 · 제외일 · 하루 상한은 시계가 부른 차례에만 건다. 사람이 누른 [지금 실행]은 막지 않고 횟수에만 함께 센다.
  if (!job?.run_once && clock) {
    const held = await jobHold(params, { now: Date.now(), timezone: (await import("../../org/timezone.js")).orgTimezone, used: () => tasksToday(jobId) });
    if (held) return { stop: { status: "skipped", summary: { reason: held } } };
  }
  const nodePref = nodePinTarget("agent_headless", params);
  let requester: string;
  if (nodePref) {
    const gate = await pinFireGate({ action: "agent_headless", nodeId: nodePref, params, runOnce: !!job?.run_once, checkHarness: true });
    if (gate.kind === "error") return { stop: { status: "error", summary: { error: gate.reason, node: nodePref } } };
    if (gate.kind === "defer") return { stop: { status: "deferred", summary: { deferred: gate.reason, node: nodePref } } };
    if (gate.kind === "skip") return { stop: { status: "skipped", summary: { skipped: gate.reason, node: nodePref } } };
    requester = gate.requester;
  } else {
    requester = await resolveJobRunner(params.requester, createdBy);
    if (!requester) return { stop: HEADLESS_REQUESTER_MISSING };
  }
  const repo = (typeof params.repo === "string" && params.repo.trim()) ? params.repo.trim() : null;
  const by = await jobAgent(params, requester, !!job?.run_once);
  if ("stop" in by) return by;
  const limitMin = runLimitMin(params.timeout_min);
  return { work: {
    prompt, requester, jobId, repo, harness: headlessHarness(params), ...headlessRun({}, params),
    ...(nodePref ? { nodePref } : {}), ...by.run, ...(limitMin ? { timeoutSec: limitMin * 60 } : {}),
    extra: { repo, prompt_chars: prompt.length, ...(nodePref ? { node: nodePref } : {}), ...by.note },
  } };
}
