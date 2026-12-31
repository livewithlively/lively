// 직접 읽기 실행의 시작 기록과 저장·회수. 작업 폴더는 만료되거나 수집 결과가 저장된 뒤에만 지운다.
import type { LivelyUser } from "../context.js";
import { withTx } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { COLLECT_APPS, directOnlyApp, unitsToLease, type CollectPlan } from "../org/collect/collect-plan.js";
import { MAIL_APPS } from "../org/collect/connector-names.js";
import { directJob, jobApps, type DirectOutput } from "../org/collect/direct/job.js";
import { withMailboxTrouble } from "../org/collect/outlook-trouble.js";
import { ingestRun, toIngestPlan } from "../org/collect/run-ingest.js";
import * as log from "../org/collect/run-log.js";
import { gatewayExit, refusedStart } from "../org/collect/run-outcome.js";
import { planProviderOf, type CollectProvider } from "../org/collect/run-provider.js";
import { leaseUnits, LEASE_MARGIN_MS, releaseRunLeases } from "../org/collect/unit-schedule.js";
import { recordCollectOutcome } from "../org/collect/unit-store.js";
import { chatgptCollectEnabled, memberAiConnectorsPolicy } from "../org/store/member-ai-connectors.js";
import { getMember } from "../org/store/members.js";
import { aiCollectionAllowed, lockAiCollectionAllowed } from "../org/store/connect-pref.js";
import { currentTenant } from "../org/tenant-context.js";
import { axisOn } from "../v6/visibility-axes.js";
import { DirectCollectLoginError } from "./direct-collect-login.js";
import {
  directCollectSeatTimeout, DirectCollectStartUnconfirmedError, directCollectionAvailable, directCollectionRecoveryAvailable, directCollectOwnerAvailable,
  reapDirectCollectSeat, readDirectCollectSeat, startDirectCollectSeat, type DirectCollectSeatState,
} from "./direct-collect-seat.js";
import type { CollectRunView } from "./collect-run.js";

// 시작 전 자격 갱신과 중계 응답, 실행기가 종료 표식을 남길 시간을 포함한다.
const GRACE_MS = 240_000;
const reading = new Map<string, Promise<CollectRunView>>();
const hasMail = (plan: CollectPlan): boolean => jobApps(plan).some((a) => MAIL_APPS.has(a));

/** «나만» · «볼 수 있는 사람만» 범위가 적용되는 워크스페이스에서만 읽는 판 — ChatGPT 계정의 판과, (#6921) 관리자가 방식을 고르지 않아도 도는 Claude 메일함. */
const needsScope = (plan: CollectPlan): boolean => plan.provider === "chatgpt" || jobApps(plan).some((a) => MAIL_APPS.has(a) && directOnlyApp("claude", a));
const permitsPlan = async (plan: CollectPlan): Promise<boolean> =>
  (plan.provider !== "chatgpt" || await chatgptCollectEnabled({ requireKnown: true })) && (!needsScope(plan) || await axisOn("source", { fresh: true }));

// 직접 읽기의 정적 검사를 미리보기와 공유한다. 실행 홈에 접근하는 확인만 실제 시작 때 수행한다.
async function prepareDirectRun(user: LivelyUser, plan: CollectPlan, phase: "preview" | "start", timeoutSec?: number | null) {
  if (!directCollectionAvailable()) throw new HttpError(403, "이 서버에서는 직접 수집을 실행할 수 없습니다.");
  const member = user.userId ? await getMember(user.userId) : null;
  if (member?.kind !== "human" || member.state !== "active") throw new HttpError(403, "활성 구성원의 중앙 계정으로만 수집할 수 있습니다");
  if (phase === "start" && !await directCollectOwnerAvailable(user)) throw new HttpError(503, "수집에 사용할 구성원 실행 홈을 확인하지 못했습니다");
  if (hasMail(plan) && !member.email) throw new HttpError(409, "라이블리 계정의 메일함 주소를 확인하지 못했습니다");
  if (!await permitsPlan(plan).catch(() => false)) {
    throw new HttpError(409, `${plan.provider === "chatgpt" ? "ChatGPT 계정으로" : "이 메일함을"} 모으려면 이 워크스페이스에 자료 공개범위가 켜져 있어야 합니다`);
  }
  const recorded: log.DirectRunPlan = { ...plan, execution: "direct" };
  const job = directJob({ plan: recorded, mailbox: member.email, timeoutSec });
  const provider = planProviderOf(recorded)!;
  const plannedApps = jobApps(job.plan);
  const {optionalAppGate}=await import("../apps/optional-package-gate.js");
  const allowed = async () => await optionalAppGate.connectOn() &&
    aiCollectionAllowed(member.id, provider, plannedApps).catch(() => false);
  if (!await allowed()) throw new HttpError(403, "켜 둔 수집 연결을 확인하지 못했습니다");
  return { member, recorded, job, provider, plannedApps, allowed };
}

/** 실행 계획·메일 주소는 서버에서만 사용하고 검사에 실패한 이유만 돌려준다. */
export async function previewDirectRun(user: LivelyUser, plan: CollectPlan): Promise<string | null> {
  try {
    await prepareDirectRun(user, plan, "preview");
    return null;
  } catch (error) {
    return error instanceof HttpError && (error.status === 403 || error.status === 409)
      ? error.message : "직접 수집에 필요한 계정과 설정을 확인할 수 없습니다.";
  }
}

/** 자격이나 원문을 건드리기 전에 실행의 주인·계획을 기록한다. */
export async function startDirectRun(user: LivelyUser, runId: string, plan: CollectPlan, timeoutSec?: number | null): Promise<number> {
  const { member, recorded, job, provider, plannedApps, allowed } = await prepareDirectRun(user, plan, "start", timeoutSec);
  job.timeoutSec = directCollectSeatTimeout(job.timeoutSec);
  const started = new Date();
  const deadline = new Date(started.getTime() + job.timeoutSec * 1000 + GRACE_MS);
  const apps = plannedApps.map((app) => COLLECT_APPS[provider][app]);
  const reservation = { runId, member: member.id, mode: plan.mode, plan: recorded, apps, model: "direct", started, deadline };
  if (!await log.reserveCollectRun(reservation)) {
    throw new HttpError(409, "이미 도는 수집 실행이 있습니다. 끝난 뒤 다시 시작해 주세요");
  }
  const leased = unitsToLease(plan);
  try {
    if (leased.length) await leaseUnits(leased, runId, deadline.getTime() + LEASE_MARGIN_MS);
    if (!await allowed()) throw new HttpError(403, "수집을 시작하기 전에 연결 설정이 바뀌었습니다");
    await startDirectCollectSeat(user, runId, job, async (launch) => {
      let dispatched = false;
      try {
        return await withTx(async (client) => {
          if (!await lockAiCollectionAllowed(client, member.id, provider, plannedApps)) {
            throw new HttpError(403, "수집을 시작하기 전에 연결 설정이 바뀌었습니다");
          }
          const result = await launch();
          dispatched = true;
          return result;
        });
      } catch (error) {
        if (dispatched) throw new DirectCollectStartUnconfirmedError();
        if (error instanceof HttpError) throw error;
        throw new HttpError(503, "직접 수집을 시작하기 전에 연결 설정을 확인하지 못했습니다");
      }
    });
  } catch (error) {
    if (error instanceof DirectCollectStartUnconfirmedError) {
      logger.warn({ runId }, "[collect-run] 시작 응답을 확인하지 못했다. 실행 기록으로 결과를 확인한다");
      return job.timeoutSec;
    }
    if (await closeRefusedStart({ ...reservation, provider, leased: leased.length > 0 }, error)) await reap(user, member.id, runId, true);
    throw error;
  }
  // 해제와 겹친 실행은 먼저 종료와 저장 결과를 확정하고 그 다음 회수한다.
  if (!await allowed()) await readDirectRun(user, runId).catch(() => undefined);
  return job.timeoutSec;
}

const REFUSED_DEPS = { again: log.unrenewedBefore, fail: log.failReservedCollectStart, release: releaseRunLeases, health: recordCollectOutcome };
/**
 * 시작 전에 확정된 실패를 남긴다 — 예약을 닫고, 붙잡은 단위를 놓는다. 못 닫았으면 false(마감 뒤 상태 확인이 이어받는다 — 단위도 그때 놓는다).
 *  다시 로그인해야 풀리는 거절이면 담당 건강에도 «로그인 끊김» 을 적는다: 그 사람을 건너뛰고 다음 후보가 이어받고, 메울 사람이 없으면 본인에게
 *   알린다 — 모델 방식의 판이 로그인 끊김으로 끝났을 때와 같다. 갱신하지 못한 것은 앞 판에 이어 두 번째일 때만이다(잠깐의 장애로 알리지 않는다).
 *   그 밖의 실패는 그 사람 탓인지 모르므로 건강을 건드리지 않는다.
 */
export async function closeRefusedStart(
  o: { runId: string; member: string; mode: CollectPlan["mode"]; started: Date; apps: readonly string[]; provider: CollectProvider; leased: boolean },
  error: unknown, d: typeof REFUSED_DEPS = REFUSED_DEPS,
): Promise<boolean> {
  const kind = error instanceof DirectCollectLoginError ? error.kind : null;
  const login = kind === "absent" || (kind === "unrenewed" && await d.again(o));
  const end = refusedStart(o.apps, login ? "login" : kind === "unrenewed" ? "unrenewed" : "other");
  if (!await d.fail(o, end)) return false;
  if (o.leased) await d.release(o.runId);
  if (login) await d.health({ member: o.member, runId: o.runId, provider: o.provider, exit: end.exit, summary: end.summary, at: o.started });
  return true;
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
  // 러너가 상한 전에 완전한 줄과 종료 요약을 보냈다면, 저장 단계가 단위마다 완료 또는 구간 축소를 판정할 수 있다.
  const bounded = raw?.code === "output-limit" && !output.truncated && code === 0;
  const wanted = jobApps(plan);
  const apps = provider ? wanted.map((app) => COLLECT_APPS[provider][app]).filter(Boolean) : [];
  const observed = raw && provider && Array.isArray(raw.apps) ? raw.apps.filter((a) => wanted.includes(a?.app)) : [];
  const allowed = provider ? observed.filter((a) => a.status === "connected" && a.code == null).map((a) => COLLECT_APPS[provider][a.app]) : [];
  const missing = provider ? observed.filter((a) => a.code === "app-auth" || a.code === "app-missing").map((a) => COLLECT_APPS[provider][a.app]) : [];
  const authText = raw?.code === "login" ? "Not logged in" : raw?.code === "quota" ? "rate_limit_error" : null;
  const allMissing = apps.length > 0 && apps.every((app) => missing.includes(app));
  const error = raw?.code === "deadline" ? "timeout" : raw?.code === "canceled" ? "canceled"
    : allMissing ? "no-connector"
    : bounded ? "수집 출력 상한에 도달했습니다"
    : raw?.code || !complete ? "직접 수집을 완료하지 못했습니다" : null;
  const endedAt = time.toISOString();
  const exit = { code, endedAt, error, durationMs: raw?.ms };
  const health = raw ? { apps, allowed, missing, stderrTail: authText, result: { error: error !== null } } : null;
  return {
    exit, health,
    summary: health ? { ...health, captures: raw?.captures, direct: true } : null,
    captures: { files: raw ? output.files : [], summary: raw, truncated: !complete && !bounded },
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

/** 조회 실패는 마감이 지나도 실행의 유실로 처리하지 않는다. */
export function waitForDirectSeat(state: DirectCollectSeatState["state"], deadline: number, now: number): boolean {
  return state === "unknown" || (state !== "done" && now < deadline);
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

export async function stopDirectRunsForRoute(user: LivelyUser, provider: CollectProvider, app: string): Promise<void> {
  const connector = COLLECT_APPS[provider][app];
  if (!user.userId || !connector || !directCollectionRecoveryAvailable()) return;
  for (const runId of await log.activeDirectRunsOfRoute(user.userId, provider, connector)) await readDirectRun(user, runId);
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
  const policy = await memberAiConnectorsPolicy();
  if (policy === "unknown") return view(runId, r, "running", savedExit);
  const plannedProvider = planProviderOf(r.plan);
  const permits = policy === "allowed" ? await permitsPlan(r.plan).catch(() => null) : true;
  if (permits === null) return view(runId, r, "running", savedExit);
  const routes = plannedProvider && policy === "allowed" && permits
    ? await aiCollectionAllowed(member, plannedProvider, jobApps(r.plan)).catch(() => null) : false;
  if (routes === null) return view(runId, r, "running", savedExit);
  // 신규 실행을 닫아도 시작된 로컬 판은 같은 자리에서 현재 수집 권한에 따라 저장한다.
  const blocked = !routes;
  const seat = blocked ? null : await readDirectCollectSeat(user, runId);
  if (seat && waitForDirectSeat(seat.state, new Date(r.deadline_at).getTime(), Date.now())) return view(runId, r, "running", savedExit);
  const plan = toIngestPlan(r.plan.mode, r.plan);
  const result = seat?.state === "done" && plan ? directResult(plan, seat.output, seat.exit) : null;
  const exit = result?.exit ?? (blocked ? { code: null, error: "canceled", endedAt: new Date().toISOString() }
    : gatewayExit(seat?.state === "missing" ? "runner-gone" : "lost"));
  const by = result ? "runner" : "gateway";
  if (await log.recordRunEnd({ runId, member, exit, summary: result?.summary ?? null, by, startedAt: new Date(r.started_at) }) === "error") {
    return view(runId, r, "running");
  }
  const claim = await log.claimIngest(runId, member);
  if (!claim) {
    const ingest = await log.getRunIngest(runId);
    return view(runId, r, ingest?.state === "done" || ingest?.state === "failed" ? "done" : "running", exit, result?.summary, ingest);
  }

  let ingest: Record<string, unknown> = { state: "failed", mode: claim.mode,
    error: blocked ? "수집 연결 설정이 바뀌어 실행을 중단했습니다" : "직접 수집 결과를 확인하지 못했습니다" };
  const ownPlan = toIngestPlan(claim.mode, claim.plan);
  const provider = planProviderOf(ownPlan);
  const current = result?.captures.summary ? await memberAiConnectorsPolicy() : "blocked";
  const stillPermits = ownPlan && current === "allowed" ? await permitsPlan(ownPlan).catch(() => null) : true;
  if (current === "unknown" || stillPermits === null) return view(runId, r, "running", exit, result?.summary, { state: "running" });
  try {
    if (ownPlan && result?.captures.summary && provider
      && (await getMember(member))?.state === "active"
      && current === "allowed" && stillPermits) {
      const saved = await ingestRun({ member, plan: ownPlan, files: result.captures.files, truncated: result.captures.truncated, runId, direct: true });
      ingest = { ...withMailboxTrouble(saved, result.captures.summary.apps), ...(result.captures.summary.code === "output-limit" ? { partial: true } : {}) };
      if (result.health) await recordCollectOutcome({
        member, runId, exit: { error: typeof exit.error === "string" ? exit.error : null, code: typeof exit.code === "number" ? exit.code : null },
        summary: result.health, provider, at: new Date(r.started_at).toISOString(),
      });
    }
  } catch {
    logger.warn({ runId }, "[collect-run] 직접 수집 결과 저장 실패");
  }
  if (claim.mode === "collect" && ingest.state !== "done") await releaseRunLeases(runId);
  await log.finishIngest(runId, ingest);
  await reap(user, member, runId, by === "gateway");
  return view(runId, r, "done", exit, result?.summary, ingest);
}
