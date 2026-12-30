// 중앙 샌드박스에서 도는 정리 업무의 판(#6830). 위탁의 판(node/work-pane)은 스스로 보고하지만 이 판에는 보고할 길이 없어 게이트웨이가 틱마다 본다.
//  여기서 하는 것은 띄우기(startSandboxed), 지켜보기(watchSandboxed), 걷기(clearSandboxed)다. 자리 · 끝 · 다음 계정은 위탁과 같은 것을 쓴다(delegated-live.ts).
//  ⚠ 유닛이 있을 수 있는 동안에는 작업 행을 열어 둔다 — 띄우는 중에 취소돼도 표시만 하고(agent-jobs/service.stopAgentJob), 멈추라고 한 뒤에도 끝난 것을 볼 때까지 도는 것으로 둔다. 먼저 닫으면 아무도 보지 않는 판이 남는다.
import { dataStores } from "../db/data-stores.js";
import { liveAgentJobDeps } from "../agent-jobs/live.js";
import { parseWorkReport } from "../agent-jobs/plan.js";
import { endWork, reapJob } from "../agent-jobs/service.js";
import { bootAgentJob, getAgentJob, newJobSecret, unreapAgentJob } from "../agent-jobs/store.js";
import type { Why } from "../ai-accounts/choose.js";
import { itemsPool, one, q, withTx, type Db } from "../db/client.js";
import { gatewayUrl } from "../gateway-url.js";
import { logger } from "../log.js";
import { harvestSandboxReturn } from "../node/sandbox-credentials.js";
import {
  SandboxBusyError, SandboxUnsureError, reapSandboxTask, sandboxEnd, sandboxOutput, sandboxTaskDir, sandboxTaskLive, sandboxTaskUp, spawnSandboxTask, stopSandboxTask,
} from "../node/sandbox-task.js";
import { taskHarnessArgs } from "../node/task-rules.js";
import { loadDelegatePolicy, promptOf, sandboxLogin, soloBusy, type AssignResult } from "../node/task-scheduler.js";
import { redactTaskError, taskSecretValues } from "../node/task-secrets.js";
import type { DelegateTask, SchedulableNode } from "../node/task-store.js";
import { effectiveDelegatePolicy } from "../org/policies/delegate-policy.js";
import { tenantSlug } from "../terminal/catalog.js";
import { linkOf, markUp, notUp, takeSeat, workSessionId } from "./delegated-live.js";
import { WORK_EXECUTOR, sandboxReport } from "./delegated.js";
import * as store from "./store.js";

/** 띄워 달라는 부탁은 길어야 105초다(두 번까지 부탁하고, 그 사이 끝난 유닛을 비운다). 이만큼 지나도 답이 없으면 떴는지 직접 본다. */
const LEASE_SEC = 180;
/** 떴는지 볼 수 없었으면 이만큼 뒤에 다시 본다. */
const RECHECK_MS = 30_000;
/**
 * 시간 상한이 이만큼 더 지나도록 끝난 것을 확인하지 못하면 끝난 것으로 본다. 유닛은 상한 60초 뒤에 systemd 가 멈추고 90초 안에 죽인다(sandbox-task 의 runtime_sec) — 창구가 답하지 않아도 이때는 돌고 있지 않다.
 *  두지 않으면 창구가 멈춘 동안 그 정기 작업의 차례가 모두 «진행 중» 으로 건너뛰어진다.
 */
const GIVE_UP_MS = 5 * 60_000;
/** 멈춘 유닛에 신호를 듣지 않는 것이 남으면 90초 뒤에 systemd 가 강제로 끝낸다. 남았는지 창구가 내내 답하지 않으면 종료 줄이 적힌 지 이만큼 뒤에는 그 줄을 믿는다. */
const LINGER_MS = 2 * 60_000;
/** 같은 판에 멈추라고 다시 부탁하는 간격. 답이 없는 창구를 틱마다 기다리면 다른 워크스페이스의 배정까지 늦어진다. */
const STOP_EVERY_MS = 20_000;
const stopAsked = new Map<string, number>();

// ── 띄우기 ─────────────────────────────────────────────────────────────────────

/** 고른 자리에 판을 띄운다. own = 의뢰자가 맡겨 둔 자격(접수할 때 고른 AI 계정이 없을 때 쓴다). */
export async function startSandboxed(t: DelegateTask, pick: SchedulableNode, own?: Record<string, string>): Promise<AssignResult> {
  const login = await sandboxLogin(t, own);
  if ("assigned" in login) return login;
  const slug = tenantSlug(), id = Number(t.id), attempt = t.attempt + 1;
  if (!slug) return { assigned: false, code: "spawn_error", reason: "워크스페이스를 알 수 없어 중앙 샌드박스에 띄우지 못합니다" };
  const [{ prompt, opening }, extraFlags, gateway] = await Promise.all([promptOf(t,pick.id), taskHarnessArgs(t), gatewayUrl().catch(() => null)]);
  const sessionId = workSessionId(t.requester), from = t.result?.account_from as Why | undefined, { solo } = login;
  const seat = await takeSeat(t, pick, {
    sessionId, opening, bootHash: newJobSecret().hash, next: t.ai_account && from ? { account: t.ai_account, from } : null,
    box: { dir: sandboxTaskDir(slug, id, attempt), leaseSec: LEASE_SEC, wait: async (c) => solo && ((await soloBusy(t, solo, c)) ?? (await stillOpen(c, solo))) },
  });
  if ("assigned" in seat) return seat;
  try {
    await spawnSandboxTask({
      user: { userId: t.requester } as Parameters<typeof spawnSandboxTask>[0]["user"], taskId: id, rootKey: "shared", subpath: t.subpath, prompt, harness: t.harness, flags: t.flags ?? {}, extraFlags,
      env: login.env, gatewayUrl: gateway, tenantSlug: slug, attempt, timeoutSec: t.timeout_sec, sessionId,
    });
  } catch (e) {
    const { message } = redactTaskError(e, taskSecretValues(login.env));
    if (e instanceof SandboxUnsureError) {
      logger.warn({ task: id, job: seat.job, err: message }, "정리 업무의 판을 부탁했지만 답을 듣지 못했다 — 떴는지 곧 확인한다");
      return { assigned: true, nodeId: pick.id };
    }
    const code = e instanceof SandboxBusyError ? "capacity" as const : "spawn_error" as const, reason = code === "capacity" ? message : `배치 오류: ${message}`;
    await notUp(seat.job, code, reason);
    return { assigned: false, code, reason };
  }
  await begin(seat.job).catch((e) => logger.warn({ task: id, job: seat.job, err: (e as Error)?.message }, "뜬 판을 적지 못했다 — 곧 다시 확인한다"));
  logger.info({ task: id, node: pick.id, session: sessionId, job: seat.job, account: t.ai_account ?? null }, "정리 업무 배정");
  return { assigned: true, nodeId: pick.id };
}

/** 그 로그인으로 도는 판이 취소된 뒤에도 아직 끝나지 않았으면 그 까닭(task-store.runningCountFor 는 접수 기록을 세므로 취소된 것을 모른다). 함께 돌면 둘이 토큰을 갱신하다 한쪽의 로그인이 풀린다. */
async function stillOpen(c: Db, account: string): Promise<string | null> {
  const r = await one(c, `SELECT 1 FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment JOIN org_task t ON t.agent_run=s.run_id
     WHERE j.status IN ('starting','running') AND j.cwd LIKE '/%' AND j.harness='codex' AND COALESCE(t.ai_account, 'login:openai:' || t.requester)=$1 LIMIT 1`, [account]);
  return r ? "같은 로그인으로 도는 판을 멈추는 중 — 끝나면 이어서 배정한다" : null;
}

/** 떴다. 시간 상한은 뜬 때부터 잰다 — since = 뒤늦게 확인했으면 부탁한 때. 그 사이 취소됐어도 도는 것으로 적는다. 지켜보는 쪽이 멈춘다. */
async function begin(jobId: number, since: string | null = null): Promise<void> {
  const [l, job] = await Promise.all([linkOf(jobId), getAgentJob(jobId)]);
  if (!l || !job) return;
  const up = !!job.boot_hash && await withTx(async (c) => {
    await store.lockConversation(c, l.conversation);
    if (!(await bootAgentJob(jobId, job.boot_hash!, newJobSecret().hash, c))) return false;
    await dataStores.agents(c).query(`UPDATE org_task SET started_at=COALESCE($2::timestamptz, now()), result=COALESCE(result,'{}'::jsonb) - 'relaunch', updated_at=now() WHERE id=$1 AND status='running'`, [l.task, since]);
    if (since) await dataStores.agents(c).query(`UPDATE org_agent_job SET started_at=$2 WHERE id=$1`, [jobId, since]);
    if (!(await markUp(c, l))) return false;
    // 중앙 실행기는 원격의 첫 박동 대신 시작 응답 또는 실제로 뜬 판을 확인한다.
    if (await one(c,`SELECT 1 FROM org_agent_run_segment s WHERE s.id=$1 AND to_jsonb(s) ? 'applied_settings'`,[l.segment])) {
      const { confirmPreparedJob } = await import("./job-bridge.js");
      await confirmPreparedJob(jobId,c);
    }
    return true;
  });
  //  다른 게이트웨이가 먼저 확인했으면 그대로 둔다. 뜨지 못한 것으로 닫은 뒤에야 떴으면 그 판을 다시 걷게 한다.
  if (!up && await unreapAgentJob(jobId)) logger.warn({ job: jobId, task: l.task }, "닫은 뒤에야 뜬 판이다 — 다시 걷는다");
}

// ── 지켜보기 ────────────────────────────────────────────────────────────────────

interface Seen { id: number; segment: number; task: number; status: string; cwd: string; harness: string; timeout_sec: number; started_at: string | null; cancel_requested: boolean; requester: string; ai_account: string | null; created_at: string }
/** 틱마다 — 도는 판을 보고, 띄우다 답을 듣지 못한 판이 떴는지 확인한다. */
export async function watchSandboxed(): Promise<void> {
  const rows = (await q(itemsPool,
    `SELECT j.id, j.status, j.cwd, j.harness, j.timeout_sec, j.created_at, j.started_at, j.cancel_requested, s.id AS segment, t.id AS task, t.requester, t.ai_account
       FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment JOIN org_agent_run r ON r.id=s.run_id JOIN org_task t ON t.agent_run=r.id
      WHERE s.executor=$1 AND j.cwd LIKE '/%' AND (j.status='running' OR (j.status='starting' AND s.lease_until<now())) ORDER BY j.id`, [WORK_EXECUTOR])) as unknown as Seen[];
  if (!rows.length) return;
  const { stall_ms } = await effectiveDelegatePolicy(loadDelegatePolicy);
  //  함께 본다 — 창구가 답하지 않을 때 판마다 차례로 기다리지 않는다.
  await Promise.all(rows.map(async (r) => {
    try { await (r.status === "starting" ? recheck(r) : look(r, stall_ms)); }
    catch (e) { logger.warn({ job: Number(r.id), task: Number(r.task), err: (e as Error)?.message }, "정리 업무의 판을 보지 못했다 — 다음 틱에 다시 본다"); }
  }));
}
async function recheck(r: Seen): Promise<void> {
  const up = await sandboxTaskUp(r.cwd), over = Date.now() - +new Date(r.created_at) > r.timeout_sec * 1000 + GIVE_UP_MS;
  if (up) await begin(Number(r.id), r.created_at);
  else if (up === null && !over) await store.postponeSegment(Number(r.segment), RECHECK_MS);
  else await notUp(Number(r.id), "spawn_error", "중앙 샌드박스에서 실행이 시작되지 않았습니다");
}
async function look(r: Seen, stallMs: number): Promise<void> {
  const now = Date.now(), startedAt = +new Date(r.started_at ?? now), timeoutMs = r.timeout_sec * 1000, age = now - startedAt, giveUp = age > timeoutMs + GIVE_UP_MS, end = await sandboxEnd(r.cwd, now, giveUp);
  if (!end) {
    if (!(r.cancel_requested || age > timeoutMs || (stallMs > 0 && age > stallMs && (await sandboxOutput(r.cwd)) === 0))) return;
    if (now - (stopAsked.get(r.cwd) ?? 0) < STOP_EVERY_MS) return;
    stopAsked.set(r.cwd, now);
    await stopSandboxTask(r.cwd);
    return;
  }
  //  멈춘 판은 종료 줄이 먼저 적히고 하네스가 잠시 더 돌 수 있다. 그 사이 끝났다고 적으면 같은 로그인의 다음 판이 함께 돈다.
  if (!end.ok && !giveUp) {
    const live = await sandboxTaskLive(r.cwd);
    if (live || (live === null && now - (end.endedAt ?? 0) < LINGER_MS)) return;
  }
  stopAsked.delete(r.cwd);
  //  Codex 가 갱신한 로그인을 먼저 거둔다 — 끝났다고 적으면 같은 로그인의 다음 판이 곧바로 뜬다.
  await harvestSandboxReturn({ id: Number(r.task), requester: r.requester, harness: r.harness, task_dir: r.cwd, ai_account: r.ai_account });
  const deps = await liveAgentJobDeps(), work = parseWorkReport({ work: sandboxReport(end, { harness: r.harness, canceled: r.cancel_requested, startedAt, timeoutMs, stallMs }) });
  const ended = await endWork(Number(r.id), work, deps);
  if (ended) await reapJob(ended, deps);
}

// ── 걷기 ──────────────────────────────────────────────────────────────────────

/** 판을 걷는다 — 실어 준 라이블리 토큰을 거두고 끝난 유닛을 비운다. 실패했거나 취소한 위탁의 마지막 판이면 폴더는 남긴다(보존 상한대로 task-scheduler.reapKill 이 지운다). 아직 살아 있으면 멈추라고 하고 던진다. */
export async function clearSandboxed(dir: string, sessionId: string, t: DelegateTask | undefined): Promise<void> {
  await (await import("../terminal/profiles.js")).revokeSessionHookToken(sessionId);
  if (t) await harvestSandboxReturn({ id: Number(t.id), requester: t.requester, harness: t.harness, task_dir: dir, ai_account: t.ai_account ?? null });
  const r = await reapSandboxTask(dir, (t?.status === "failed" || t?.status === "canceled") && t.session_id === sessionId);
  if (r.done) return;
  if (r.reached) await stopSandboxTask(dir);
  throw new Error(r.why ?? "중앙 샌드박스의 판을 걷지 못했다");
}
