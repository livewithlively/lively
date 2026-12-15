// 직접 읽기 실행의 시작 기록과 저장·회수. 작업 폴더는 만료되거나 수집 결과가 저장된 뒤에만 지운다.
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { COLLECT_APPS, unitsToLease, type CollectPlan } from "../org/collect/collect-plan.js";
import { directJob, jobApps, type DirectOutput } from "../org/collect/direct/job.js";
import { ingestRun, toIngestPlan } from "../org/collect/run-ingest.js";
import * as log from "../org/collect/run-log.js";
import { gatewayExit } from "../org/collect/run-outcome.js";
import { planProviderOf } from "../org/collect/run-provider.js";
import { leaseUnits, LEASE_MARGIN_MS, releaseRunLeases } from "../org/collect/unit-schedule.js";
import { recordCollectOutcome } from "../org/collect/unit-store.js";
import { chatgptCollectEnabled, memberAiConnectorsPolicy } from "../org/store/member-ai-connectors.js";
import { getMember } from "../org/store/members.js";
import { currentTenant } from "../org/tenant-context.js";
import { axisOn } from "../v6/visibility-axes.js";
import {
  directCollectSeatTimeout, DirectCollectStartUnconfirmedError, reapDirectCollectSeat, readDirectCollectSeat, startDirectCollectSeat,
} from "./direct-collect-seat.js";
import type { CollectRunView } from "./collect-run.js";

// 시작 전 자격 갱신과 중계 응답, 실행기가 종료 표식을 남길 시간을 포함한다.
const GRACE_MS = 240_000;
const reading = new Map<string, Promise<CollectRunView>>();
const hasGmail = (plan: CollectPlan): boolean => jobApps(plan).includes("gmail");

/** 개인 메일 자료에 «나만» 범위를 적용할 수 있어야 읽는다. */
const permitsChatgptMail = async (): Promise<boolean> => await chatgptCollectEnabled() && await axisOn("source", { fresh: true }).catch(() => false);

/** 자격이나 원문을 건드리기 전에 실행의 주인·계획을 기록한다. */
export async function startDirectRun(user: LivelyUser, runId: string, plan: CollectPlan, timeoutSec?: number | null): Promise<number> {
  const member = user.userId ? await getMember(user.userId) : null;
  if (member?.kind !== "human" || member.state !== "active") throw new HttpError(403, "활성 구성원의 중앙 계정으로만 수집할 수 있습니다");
  if (hasGmail(plan) && !member.email) throw new HttpError(409, "라이블리 계정의 메일함 주소를 확인하지 못했습니다");
  if (plan.provider === "chatgpt" && !await permitsChatgptMail()) throw new HttpError(409, "지메일 수집에는 자료 공개범위가 필요합니다");
  const recorded: log.DirectRunPlan = { ...plan, execution: "direct" };
  const job = directJob({ plan: recorded, mailbox: member.email, timeoutSec });
  job.timeoutSec = directCollectSeatTimeout(job.timeoutSec);
  const started = new Date();
  const deadline = new Date(started.getTime() + job.timeoutSec * 1000 + GRACE_MS);
  const apps = jobApps(job.plan);
  if (!await log.reserveDirectRun({ runId, member: member.id, plan: recorded, apps, started, deadline })) {
    throw new HttpError(409, "이미 도는 수집 실행이 있습니다. 끝난 뒤 다시 시작해 주세요");
  }
  const leased = unitsToLease(plan);
  if (leased.length) await leaseUnits(leased, runId, deadline.getTime() + LEASE_MARGIN_MS);
  try {
    await startDirectCollectSeat(user, runId, job);
  } catch (error) {
    if (error instanceof DirectCollectStartUnconfirmedError) {
      logger.warn({ runId }, "[collect-run] 시작 응답을 확인하지 못했다. 실행 기록으로 결과를 확인한다");
      return job.timeoutSec;
    }
    const exit = gatewayExit("runner-gone");
    try {
      const ended = await log.recordRunEnd({ runId, member: member.id, exit, summary: null, by: "gateway", startedAt: started });
      if (ended !== "error") {
        if (leased.length) await releaseRunLeases(runId);
        await log.finishIngest(runId, { state: "failed", mode: plan.mode, error: "직접 수집을 시작하지 못했습니다" });
        await reap(user, member.id, runId, true);
      }
    } catch {
      logger.warn({ runId }, "[collect-run] 시작 실패 기록을 남기지 못했다. 다음 상태 확인에서 다시 처리한다");
    }
    throw error;
  }
  return job.timeoutSec;
}

/** 러너 오류에서 본문과 토큰이 들어갈 수 있는 글은 버린다. 알려진 상태와 집계만 실행 기록에 넣는다. */
export function directResult(plan: CollectPlan, output: DirectOutput, code: number | null, time = new Date()): {
  exit: Record<string, unknown>;
  summary: Record<string, unknown> | null;
  captures: DirectOutput;
  health: Parameters<typeof recordCollectOutcome>[0]["summary"];
} {
  const provider = planProviderOf(plan);
  const raw = provider && output.summary?.provider === provider ? output.summary : null;
  const complete = raw?.done === true && !output.truncated && code === 0;
  const wanted = jobApps(plan);
  const apps = provider ? wanted.map((app) => COLLECT_APPS[provider][app]).filter(Boolean) : [];
  const observed = raw && provider && Array.isArray(raw.apps) ? raw.apps.filter((a) => wanted.includes(a?.app)) : [];
  const allowed = provider ? observed.filter((a) => a.status === "connected" && a.code == null).map((a) => COLLECT_APPS[provider][a.app]) : [];
  const missing = provider ? observed.filter((a) => a.code === "app-auth" || a.code === "app-missing").map((a) => COLLECT_APPS[provider][a.app]) : [];
  const authText = raw?.code === "login" ? "Not logged in" : raw?.code === "quota" ? "rate_limit_error" : null;
  const allMissing = apps.length > 0 && apps.every((app) => missing.includes(app));
  const error = raw?.code === "deadline" ? "timeout" : raw?.code === "canceled" ? "canceled"
    : allMissing ? "no-connector"
    : raw?.code || !complete ? "직접 수집을 완료하지 못했습니다" : null;
  const endedAt = time.toISOString();
  const exit = { code, endedAt, error, durationMs: raw?.ms };
  const health = raw ? { apps, allowed, missing, stderrTail: authText, result: { error: error !== null } } : null;
  return {
    exit, health,
    summary: health ? { ...health, captures: raw?.captures, direct: true } : null,
    captures: { files: raw ? output.files : [], summary: raw, truncated: !complete },
  };
}

async function reap(user: LivelyUser, member: string, runId: string, stop: boolean): Promise<void> {
  try {
    if (await reapDirectCollectSeat(user, runId, stop)) await log.markDirectRunReaped(runId, member);
  } catch {
    // 저장은 끝났다. 회수 표식이 없으므로 주기 확인이 이 작업만 다시 한다.
    logger.warn({ runId }, "[collect-run] 직접 수집 폴더 회수 실패. 다음 주기에 다시 확인한다");
  }
}

function view(runId: string, r: log.DirectRunRow, state: CollectRunView["state"], exit: CollectRunView["exit"] = null,
  summary: CollectRunView["summary"] = null, ingest = r.ingest): CollectRunView {
  return { runId, state, sessionId: null, startedAt: new Date(r.started_at).toISOString(), exit, summary, captures: [], ingest };
}

/** 호출자가 소유한 행인지 먼저 확인하고 출력에 접근한다. 끝을 본 프로세스가 사라져도 이 입구에서 저장을 이어 받는다. */
export async function readDirectRun(user: LivelyUser, runId: string, known?: log.DirectRunRow): Promise<CollectRunView | null> {
  const member = user.userId?.trim();
  if (!member) return null;
  const r = known ?? await log.getDirectRun(runId, member);
  if (!r) return null;
  const key = JSON.stringify([currentTenant()?.id ?? null, member, runId]);
  const pending = reading.get(key);
  if (pending) return pending;
  const read = finishDirectRun(user, runId, member, r).finally(() => reading.delete(key));
  reading.set(key, read);
  return read;
}

async function finishDirectRun(user: LivelyUser, runId: string, member: string, r: log.DirectRunRow): Promise<CollectRunView> {
  const savedExit = r.ended_at ? { endedAt: new Date(r.ended_at).toISOString(), error: r.error, code: r.outcome === "ok" ? 0 : null } : null;
  if (r.ingest?.state === "done" || r.ingest?.state === "failed") {
    if (!r.plan.reaped) await reap(user, member, runId, r.ended_by === "gateway");
    return view(runId, r, "done", savedExit);
  }
  if (r.ingest?.state === "running" && typeof r.ingest.at === "string"
    && Date.parse(r.ingest.at) + log.INGEST_STALE_MIN * 60_000 > Date.now()) {
    return view(runId, r, "running", savedExit);
  }
  const seat = await readDirectCollectSeat(user, runId);
  if (seat.state !== "done" && Date.now() < new Date(r.deadline_at).getTime()) return view(runId, r, "running");
  const plan = toIngestPlan(r.plan.mode, r.plan);
  const result = seat.state === "done" && plan ? directResult(plan, seat.output, seat.exit) : null;
  const exit = result?.exit ?? gatewayExit(seat.state === "missing" ? "runner-gone" : "lost");
  const by = result ? "runner" : "gateway";
  if (await log.recordRunEnd({ runId, member, exit, summary: result?.summary ?? null, by, startedAt: new Date(r.started_at) }) === "error") {
    return view(runId, r, "running");
  }
  const claim = await log.claimIngest(runId, member);
  if (!claim) {
    const ingest = await log.getRunIngest(runId);
    return view(runId, r, ingest?.state === "done" || ingest?.state === "failed" ? "done" : "running", exit, result?.summary, ingest);
  }

  let ingest: Record<string, unknown> = { state: "failed", mode: claim.mode, error: "직접 수집 결과를 확인하지 못했습니다" };
  try {
    const ownPlan = toIngestPlan(claim.mode, claim.plan);
    const provider = planProviderOf(ownPlan);
    if (ownPlan && result?.captures.summary && provider
      && (await getMember(member))?.state === "active"
      && await memberAiConnectorsPolicy() === "allowed"
      && (provider !== "chatgpt" || await permitsChatgptMail())) {
      ingest = { ...await ingestRun({ member, plan: ownPlan, files: result.captures.files, truncated: result.captures.truncated, runId }) };
    }
    if (provider && result?.health) await recordCollectOutcome({
      member, runId, exit: { error: typeof exit.error === "string" ? exit.error : null, code: typeof exit.code === "number" ? exit.code : null },
      summary: result.health, provider, at: String(exit.endedAt),
    });
  } catch {
    logger.warn({ runId }, "[collect-run] 직접 수집 결과 저장 실패");
  }
  if (claim.mode === "collect" && ingest.state !== "done") await releaseRunLeases(runId);
  await log.finishIngest(runId, ingest);
  await reap(user, member, runId, by === "gateway");
  return view(runId, r, "done", exit, result?.summary, ingest);
}
