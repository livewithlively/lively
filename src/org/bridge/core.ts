// 다리 — 받기 공통 코어. 받는 코드(슬랙 소켓 모드 · 웹훅)가 거른 이벤트를 받아 이 순서로 처리한다:
//   한 번만 넘기기(열쇠) → 실행자(bot · external → run_as / member → 구성원 신원 표 → 받는 코드의 덧길) → 관문(활성 · 워크스페이스 · 앱 보임 · 동의 ·
//   예전 범위) → 앱 백그라운드 작업 → 상태.
//  서비스(슬랙 · 채널톡 …)를 모른다 — 서비스마다 다른 것(작업 본문 · 사람 덧길 · 안내 · 받음 표시)은 받는 코드의 갈고리(BridgeTransportHooks)다.
//
// ── 받는 쪽 하나 = Receiver ─────────────────────────────────────────────────────────────────────
//  (워크스페이스, 다리) 마다 하나 — 상태 · 처리 줄 · 그 워크스페이스 컨텍스트를 쥔다. 슬랙 다리는 소켓 연결이 그 위에 얹히고(ext), 웹훅 다리는 첫 요청 때
//   만들어진다. 처리는 요청 밖(소켓 콜백 · 입구가 응답한 뒤)에서 돌기도 하므로 쥔 워크스페이스 컨텍스트로 감싸서 부른다(inTenant).
//
// ── 신원(이슈 #1782 «정할 것» 1 → 공통) ─────────────────────────────────────────────────────────────
//  member — 그 서비스의 사람을 구성원으로 찾아 그 사람으로 돈다: ① 구성원 신원 표(person_identity system=<받는 코드가 말한 system> · 관리자가 확인한 것)
//   ② 받는 코드의 덧길(슬랙: [Slack 연결] 한 계정의 증명 · 같은 이메일). 못 찾거나 · 앱에 동의하지 않았거나 · 동의가 앱의 지금 선언을 덮지 못하면(#1644)
//   작업을 시작하지 않는다. 직접 부른 것(태그 · DM · 버튼)이면 받는 코드가 그 사람에게만 보이는 안내를 단다.
//  bot · external — 다리의 run_as 구성원으로 돌린다. 그 작업은 «자동화» 표시를 단다(개인 구독은 못 쓰고 공용 시트 · 워크스페이스 API 키만).
//   슬랙 다리가 run_as_human 을 켰으면(사람이 양식을 내는 워크플로만 골랐다) 사람의 질문으로 본다.
import { grantsField, effectiveScopes } from "../../auth/permissions.js";
import { itemsPool } from "../../db/client.js";
import { SINGLE_TENANT_ID, TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { logger } from "../../log.js";
import type { LivelyUser } from "../../context.js";
import { currentTenant, withTenant, type TenantContext } from "../tenant-context.js";
import { getMember } from "../store/members.js";
import { getApp, getActiveGrant } from "../store/apps.js";
import { workspaceAccessAllowed } from "../tenancy/gate.js";
import { canSeeApp } from "../../apps/visibility.js";
import * as store from "./store.js";
import { shortError, type BridgeRow, type BridgeStatus, type BridgeTransport, type InboundActor, type InboundVerdict, type TokenRef } from "./plan.js";

// ── 바깥(시험이 바꿔 끼운다) ─────────────────────────────────────────────────────────────────────
export interface CoreDeps {
  /** 앱 백그라운드 작업 시작(apps/app-jobs.startAppJob). */
  startJob(input: Record<string, unknown>, user: LivelyUser, ctx: { source: string; unattended?: boolean; automation?: boolean }): Promise<Record<string, unknown>>;
  /** 금고 칸의 값(없으면 null). */
  readSecret(ref: TokenRef): Promise<string | null>;
  now(): number;
  /** 받는 게이트웨이(호스트 · 프로세스) — 상태에 적는다. */
  holder: string;
}

/** 처리 줄의 한 칸. meta 는 받는 코드의 것(슬랙: envelope + 판정 · 웹훅: 본문 · 머리 · 판정). */
export interface WorkItem<M = unknown> {
  verdict: InboundVerdict;
  /** 열쇠 표의 kind(슬랙 events_api · interactive · slash_commands / webhook) */
  kind: string;
  meta: M;
  receivedAt: number;
  /** 열쇠를 이미 쥐었나 — 웹훅 입구는 응답 전에 쥔다(같은 요청의 재시도에 200 duplicate 를 돌려주려고). */
  claimed: boolean;
}

/** 작업을 돌리는 사람과 찾은 길 — via: identity(신원 표) · run_as · 받는 코드의 덧길(슬랙 slack_login · email). */
export interface ResolvedActor { member: string; via: string; external_id: string | null; kind: InboundActor["kind"]; type: string | null }

/** 받는 코드가 코어에 주는 갈고리 — 서비스마다 다른 것만. */
export interface BridgeTransportHooks<M = unknown> {
  readonly transport: BridgeTransport;
  /** 작업 행의 source — 앱은 x-lively-job-source 로 «어디서 온 작업» 을 가른다(apps/app-jobs.ts). */
  readonly jobSource: string;
  /** member 를 찾을 구성원 신원 표의 system(슬랙 "slack" · 웹훅 shape.system). null 이면 신원 표를 보지 않는다. */
  identitySystem(bridge: BridgeRow): string | null;
  /** 신원 표 다음의 덧길 — 찾으면 구성원, 못 찾으면 error(+ 직접 부른 사람에게 보일 안내). 덧길이 없는 받는 코드(웹훅)는 «구성원 매핑 없음» 으로 거른다. */
  findMember?(r: Receiver, item: WorkItem<M>): Promise<{ member: string; via: string } | { error: string; notice: string | null }>;
  jobBody(r: Receiver, item: WorkItem<M>, actor: ResolvedActor): Record<string, unknown>;
  jobLabel(item: WorkItem<M>): string;
  /** 직접 부른 사람에게만 보이는 안내(슬랙 ephemeral). */
  notice?(r: Receiver, item: WorkItem<M>, text: string): Promise<void>;
  /** 작업을 시작한 뒤(슬랙 — 받음 표시). */
  forwarded?(r: Receiver, item: WorkItem<M>): Promise<void>;
  /**
   * #5827 2단계 — 에이전트 경로를 맞출 자리(채널 · 스레드 · 글 · 봇 글인가 · 꼭대기 글인가). 에이전트로 넘길 수 없는 이벤트(반응 · 버튼 · 고친 글 …)면 null.
   *  이 갈고리가 없는 받는 코드(웹훅)는 에이전트 경로를 보지 않는다 — 답을 보낼 자리가 없다.
   */
  agentPlace?(r: Receiver, item: WorkItem<M>): import("./agent-plan.js").AgentPlace | null;
  /**
   * #5827 2단계 — 스레드의 앞 글(오래된 것부터 · 최근 것을 남긴다). 쓴 사람의 종류(구성원 · 이 에이전트 · 다른 에이전트 · 바깥 사람 · 봇)를 붙인다.
   *  agentKey — 이 다리로 보낸 답 글이 어느 에이전트의 것인지 가른다. 못 읽으면 빈 목록.
   */
  threadContext?(r: Receiver, item: WorkItem<M>, place: import("./agent-plan.js").AgentPlace, agentKey: string): Promise<import("./agent-plan.js").ThreadLine[]>;
  /** #5827 2단계 — 그 자리가 비공개 채널 · DM 인가(모르면 true — 닫힌 쪽). */
  placePrivate?(r: Receiver, place: import("./agent-plan.js").AgentPlace): Promise<boolean>;
  /** #6667 구성원으로 잇지 못한 사람이 우리 조직 밖인가(손님 계정 · 다른 회사 사람) — 확인하지 못하면 null. 받을지는 실행 코어의 정책이 정한다. */
  senderOutside?(r: Receiver, externalId: string): Promise<{ outside: boolean; name: string | null } | null>;
  /** #5827 2단계 — 에이전트의 답을 그 스레드에 보낸다(다리의 봇). 보낸 글의 ts 를 돌려준다. 실패하면 던진다. */
  postReply?(r: Receiver, channel: string, threadTs: string | null, text: string): Promise<string | null>;
}

export interface Receiver {
  key: string;
  tenantKey: string;
  tenant: TenantContext | null;
  bridge: BridgeRow;
  status: BridgeStatus;
  flushTimer: NodeJS.Timeout | null;
  deps: CoreDeps;
  hooks: BridgeTransportHooks<never>;
  /** 처리 줄 — 이벤트가 몰려도 받는 쪽마다 동시에 BRIDGE_MAX_INFLIGHT 개까지만 처리한다(DB · 바깥 조회가 한꺼번에 몰리지 않게). */
  queue: WorkItem[];
  inflight: number;
  /** 내린 받는 쪽 — 상태를 더 적지 않는다(같은 다리의 새 받는 쪽이 적는다). 다시 붙이느라 내린 것이면 이미 받은 줄은 끝까지 처리한다. */
  retired: boolean;
  /** 받는 코드의 것(슬랙: 소켓 · 봇 신원 · 봇 토큰 …). */
  ext: unknown;
}

/** 받는 쪽마다 동시에 처리하는 이벤트 수 · 기다리는 줄의 상한(넘으면 버리고 «실패» 로 센다 · 웹훅 입구는 503). */
export const BRIDGE_MAX_INFLIGHT = 4;
export const BRIDGE_MAX_QUEUE = 500;

// ── 받는 쪽 등록부 ─────────────────────────────────────────────────────────────────────────────
const receivers = new Map<string, Receiver>();
/** 다중 워크스페이스에서 컨텍스트 없음은 primary 다 — primary 컨텍스트와 열쇠가 같아야 한다. */
export const tenantKeyOf = (t: TenantContext | null): string => t?.id ?? SINGLE_TENANT_ID;
export const receiverKey = (tenantKey: string, bridgeId: string): string => `${tenantKey}|${bridgeId}`;
const nowIso = (d: CoreDeps): string => new Date(d.now()).toISOString();

/** 지금 워크스페이스의 그 다리의 받는 쪽(없으면 undefined). */
export function receiverOf(bridgeId: string): Receiver | undefined {
  return receivers.get(receiverKey(tenantKeyOf(currentTenant()), bridgeId));
}
/** 이 워크스페이스의 받는 쪽들(맞추기가 내릴 것을 고른다). */
export function receiversOfTenant(tenantKey: string): Receiver[] {
  return [...receivers.values()].filter((r) => r.tenantKey === tenantKey);
}
export function setReceiver(r: Receiver): void { receivers.set(r.key, r); }
export function deleteReceiver(r: Receiver): void { if (receivers.get(r.key) === r) receivers.delete(r.key); }
export function allReceivers(): Receiver[] { return [...receivers.values()]; }

/** 새 받는 쪽 — 지금 워크스페이스 컨텍스트를 쥔다. 상태는 그 다리에 적힌 마지막 것에서 센 수를 잇는다. */
export function newReceiver(row: BridgeRow, hooks: BridgeTransportHooks<never>, deps: CoreDeps, ext: unknown = null, state = "connecting"): Receiver {
  const tenant = currentTenant();
  const tk = tenantKeyOf(tenant);
  const prev = row.status;
  return {
    key: receiverKey(tk, row.id), tenantKey: tk, tenant, bridge: row, hooks, deps, ext, flushTimer: null, queue: [], inflight: 0, retired: false,
    status: {
      connected: false, state, since: nowIso(deps), last_event_at: prev?.last_event_at ?? null,
      received: prev?.received ?? 0, forwarded: prev?.forwarded ?? 0, filtered: prev?.filtered ?? 0, duplicates: prev?.duplicates ?? 0, failed: prev?.failed ?? 0,
      rejected: prev?.rejected ?? 0, last_filtered: prev?.last_filtered ?? null, last_rejected: prev?.last_rejected ?? null, last_error: null,
      last_error_at: prev?.last_error_at ?? null, ...(prev?.slack ? { slack: prev.slack } : {}), holder: deps.holder, updated_at: nowIso(deps),
    },
  };
}

export function inTenant<T>(r: { tenant: TenantContext | null }, fn: () => Promise<T>): Promise<T> {
  return r.tenant ? withTenant(r.tenant, fn) : fn();
}

// ── 상태 ────────────────────────────────────────────────────────────────────────────────────
/** 상태를 곧(1초 뒤 한 번에) DB 에 적는다 — 이벤트가 몰려도 쓰기는 1초에 한 번. */
export function scheduleFlush(r: Receiver): void {
  if (r.flushTimer || r.retired) return;
  r.flushTimer = setTimeout(() => {
    r.flushTimer = null;
    void flush(r);
  }, 1000);
  r.flushTimer.unref?.();
}
async function flush(r: Receiver): Promise<void> {
  if (r.retired) return;
  r.status.updated_at = nowIso(r.deps);
  r.status.holder = r.deps.holder;
  await inTenant(r, () => store.saveBridgeStatus(r.bridge.id, r.status))
    .catch((e) => logger.warn({ bridge: r.bridge.id, err: shortError(e) }, "[bridge] 상태를 적지 못했다(비치명)"));
}
export function setError(r: Receiver, msg: string): void {
  r.status.last_error = msg;
  r.status.last_error_at = nowIso(r.deps);
  scheduleFlush(r);
}
export function countReceived(r: Receiver): void {
  r.status.received = (r.status.received ?? 0) + 1;
  r.status.last_event_at = nowIso(r.deps);
  scheduleFlush(r);
}
export function filtered(r: Receiver, why: string): void {
  r.status.filtered = (r.status.filtered ?? 0) + 1;
  r.status.last_filtered = why.slice(0, 200);
  scheduleFlush(r);
}
export function rejected(r: Receiver, why: string): void {
  r.status.rejected = (r.status.rejected ?? 0) + 1;
  r.status.last_rejected = why.slice(0, 200);
  scheduleFlush(r);
}
export function failed(r: Receiver, msg: string): void {
  r.status.failed = (r.status.failed ?? 0) + 1;
  setError(r, msg);
}
/** 받는 쪽을 내린다 — 상태를 더 적지 않는다. drop 이면 기다리던 줄도 버린다(다리를 껐거나 지웠다). */
export function retire(r: Receiver, drop = true): void {
  r.retired = true;
  if (r.flushTimer) { clearTimeout(r.flushTimer); r.flushTimer = null; }
  if (drop) r.queue.length = 0;
}

// ── 줄 ──────────────────────────────────────────────────────────────────────────────────────
/** 줄에 자리가 있나 — 웹훅 입구는 열쇠를 쥐기 전에 본다(자리가 없으면 503 → 보낸 쪽이 다시 보낸다). */
export const queueHasRoom = (r: Receiver): boolean => r.queue.length < BRIDGE_MAX_QUEUE;

/** 처리 줄에 넣는다. 가득 차면 버리고 «실패» 로 센다(false). */
export function enqueue(r: Receiver, item: WorkItem): boolean {
  if (!queueHasRoom(r)) {
    failed(r, `처리 줄이 가득 차(${BRIDGE_MAX_QUEUE}) 이벤트를 버렸습니다 — 이벤트가 처리보다 빨리 들어온다`);
    return false;
  }
  r.queue.push(item);
  pump(r);
  return true;
}

function pump(r: Receiver): void {
  while (r.inflight < BRIDGE_MAX_INFLIGHT && r.queue.length) {
    const item = r.queue.shift()!;
    r.inflight++;
    void inTenant(r, () => work(r, item))
      .catch((e) => logger.warn({ bridge: r.bridge.id, err: shortError(e) }, "[bridge] 이벤트 처리 실패"))
      .finally(() => { r.inflight--; pump(r); });
  }
}

/**
 * 한 번만 넘기기 — 이벤트 열쇠, 그리고 둘째 열쇠(슬랙: 봇을 태그한 글은 event_id 가 다른 두 이벤트로 온다)도 쥔다. 하나라도 이미 있으면 «같은 이벤트».
 *  DB 오류는 던진다(부르는 쪽이 «실패» · 503 으로 가른다).
 */
export async function claimKeys(r: Receiver, v: InboundVerdict, kind: string): Promise<"claimed" | "duplicate"> {
  if (!(await store.claimBridgeEvent(r.bridge.id, v.key!, kind))) {
    r.status.duplicates = (r.status.duplicates ?? 0) + 1;
    scheduleFlush(r);
    return "duplicate";
  }
  if (v.alt_key && !(await store.claimBridgeEvent(r.bridge.id, v.alt_key, kind))) {
    r.status.duplicates = (r.status.duplicates ?? 0) + 1;
    scheduleFlush(r);
    await store.markBridgeEvent(r.bridge.id, v.key!, "duplicate:같은 글").catch(() => {});
    return "duplicate";
  }
  return "claimed";
}

async function work(r: Receiver, item: WorkItem): Promise<void> {
  const v = item.verdict;
  if (!item.claimed) {
    try {
      if ((await claimKeys(r, v, item.kind)) === "duplicate") return;
    } catch (e) {
      failed(r, `한 번만 넘기기 열쇠를 적지 못했습니다: ${shortError(e)}`);
      //  이벤트 열쇠는 적었고 둘째 열쇠에서 실패했으면 그 행에 까닭을 남긴다(이 역시 실패할 수 있다 — 최선).
      await store.markBridgeEvent(r.bridge.id, v.key!, `failed:${shortError(e)}`).catch(() => {});
      return;
    }
  }
  //  열쇠를 쥔 뒤의 예외(DB · 바깥 일시 오류)는 그 이벤트를 «실패» 로 남긴다 — 받았다는 답(ack · 202)을 이미 보내 다시 오지 않으니, 남기지 않으면 조용히 사라진다.
  try {
    await forwardClaimed(r, item);
  } catch (e) {
    const why = shortError(e);
    failed(r, `이벤트를 넘기다 실패했습니다: ${why}`);
    await store.markBridgeEvent(r.bridge.id, v.key!, `failed:${why}`).catch(() => {});
    logger.warn({ bridge: r.bridge.id, transport: r.bridge.transport, err: why }, "[bridge] 이벤트를 넘기다 실패");
  }
}

async function forwardClaimed(r: Receiver, item: WorkItem): Promise<void> {
  const d = r.deps;
  const v = item.verdict;
  //  #5827 2단계 — 에이전트 경로가 먼저다. 맞는 경로가 있으면 앱 작업 대신 에이전트 실행으로 넘긴다(누가 · 관계 · 바깥 사람 판정은 agent.ts).
  const place = r.hooks.agentPlace ? r.hooks.agentPlace(r, item as never) : null;
  if (place) {
    const { routeFor, forwardToAgent } = await import("./agent.js");
    const route = await routeFor(r.bridge.id, place);
    if (route) { await forwardToAgent(r, item, place, route); scheduleFlush(r); return; }
  }
  //  에이전트만 받는 다리 — 경로에 맞지 않는 글은 앱으로 넘기지 않는다(앱이 슬랙을 받지 않게 된 뒤 · 앱 → 에이전트 이전 · 격리 리뷰 2단계 R2 F2).
  if (r.bridge.agent_only) {
    //  직접 부른 글(멘션 · DM)인데 맞는 경로가 없으면 까닭을 따로 남기고 부른 사람에게 알린다 — 조용히 사라지지 않게(격리 리뷰 2단계 R3 F9).
    const why = v.explicit ? "직접 부른 글인데 맞는 에이전트 경로가 없다" : "에이전트 경로에 맞지 않는 글";
    filtered(r, `${why}(에이전트만 받는 다리)`);
    await store.markBridgeEvent(r.bridge.id, v.key!, `filtered:${why}`).catch(() => {});
    if (v.explicit) await r.hooks.notice?.(r, item as never, "이 자리에서 부를 수 있는 에이전트가 없어요 — 관리자에게 이 채널의 에이전트 경로를 물어봐 주세요.");
    return;
  }
  const actor = await resolveActor(r, item);
  if ("error" in actor) {
    filtered(r, actor.error);
    await store.markBridgeEvent(r.bridge.id, v.key!, `filtered:${actor.error}`).catch(() => {});
    if (actor.notice) await r.hooks.notice?.(r, item as never, actor.notice);
    return;
  }
  const gate = await runnable(r.bridge.app_id, actor.member);
  if (gate) {
    filtered(r, gate.reason);
    await store.markBridgeEvent(r.bridge.id, v.key!, `filtered:${gate.reason}`).catch(() => {});
    if (gate.notice && actor.via !== "run_as" && r.hooks.notice) await r.hooks.notice(r, item as never, await gate.notice());
    return;
  }
  const member = await getMember(actor.member);
  const user: LivelyUser = { userId: actor.member, email: member?.email ?? "", scopes: effectiveScopes(member), ...grantsField(member), projects: ["*"] };
  //  run_as 작업은 자동화로 표시한다(AI 실행이 개인 구독을 거절한다 — 공용 시트 · API 키는 받는다 · ai-runs/plan.ts AUTOMATION_REFUSAL) — 슬랙 다리가 run_as_human 을
  //   켰으면(사람이 양식을 내는 워크플로만 고름) 사람의 질문으로 보고 표시하지 않는다(사람이 보지 않음 표시도 달지 않아, run_as 구성원 본인의 구독이 실행 계정이면
  //   그 구독으로도 돈다). 그래도 신원은 run_as 구성원이고, 공용 시트의 «활성 구성원이 보낸 요청» 조건도 그 구성원이 채운다.
  const automation = actor.via === "run_as" && !r.bridge.run_as_human;
  try {
    const job = await d.startJob(
      //  사람 주체(앱 토큰이 아니다)로 시작하므로 앱을 입력에 싣는다 — startAppJob 은 앱 화면 · 앱 서버가 아닌 호출에 app_id 를 요구한다.
      { app_id: r.bridge.app_id, route: r.bridge.route, body: r.hooks.jobBody(r, item as never, actor), label: r.hooks.jobLabel(item as never) },
      user, { source: r.hooks.jobSource, ...(automation ? { unattended: true, automation: true } : {}) });
    const jobId = typeof job.id === "number" ? job.id : Number(job.id) || null;
    r.status.forwarded = (r.status.forwarded ?? 0) + 1;
    scheduleFlush(r);
    await store.markBridgeEvent(r.bridge.id, v.key!, "forwarded", jobId).catch(() => {});
    logger.info({ bridge: r.bridge.id, transport: r.bridge.transport, app: r.bridge.app_id, job: jobId, type: v.type, via: actor.via }, "[bridge] 앱 작업으로 넘겼다");
    await r.hooks.forwarded?.(r, item as never);
  } catch (e) {
    const why = shortError(e);
    failed(r, `작업을 시작하지 못했습니다: ${why}`);
    await store.markBridgeEvent(r.bridge.id, v.key!, `failed:${why}`).catch(() => {});
    logger.warn({ bridge: r.bridge.id, transport: r.bridge.transport, app: r.bridge.app_id, err: why }, "[bridge] 앱 작업을 시작하지 못했다");
    if (v.explicit && actor.via !== "run_as" && r.hooks.notice) await r.hooks.notice(r, item as never, `앱 작업을 시작하지 못했습니다 — ${why}`);
  }
}

// ── 실행자 ──────────────────────────────────────────────────────────────────────────────────
/** 그 서비스의 사람 → 구성원(신원 표 · 관리자가 확인한 것만 · 지금 워크스페이스의 활성 구성원 · 하나일 때만). */
export async function memberByIdentity(system: string, externalId: string): Promise<string | null> {
  //  구성원 행은 지금 워크스페이스의 것만 — getMember 와 같은 조건(매니지드는 구성원 행이 워크스페이스마다 따로다. 접기가 남긴 짝이 있으면
  //   조건 없는 조회는 남의 워크스페이스 행을 집는다 · 워크스페이스 둘 시험이 잡았다).
  const pi = await itemsPool.query(
    `SELECT DISTINCT om.id FROM person_identity pi JOIN org_member om ON om.id = pi.person_id AND om.tenant_id = ${TENANT_DEFAULT_EXPR}
      WHERE pi.system = $1 AND pi.external_id = $2 AND pi.state = 'confirmed' AND om.state = 'active' LIMIT 2`, [system, externalId]);
  return pi.rows.length === 1 ? String((pi.rows[0] as { id: string }).id) : null;
}

export async function resolveActor(r: Receiver, item: WorkItem): Promise<ResolvedActor | { error: string; notice: string | null }> {
  const a = item.verdict.actor;
  if (a.kind !== "member") {
    if (!r.bridge.run_as) {
      return {
        error: a.kind === "bot" ? "봇 · 자동화가 한 이벤트인데 다리에 run_as(돌릴 구성원)가 없습니다" : "구성원이 아닌 바깥 사람의 이벤트인데 다리에 run_as(돌릴 구성원)가 없습니다",
        notice: null,
      };
    }
    return { member: r.bridge.run_as, via: "run_as", external_id: a.external_id, kind: a.kind, type: a.type };
  }
  const ext = a.external_id;
  if (!ext) return { error: "누가 했는지 알 수 없는 이벤트", notice: null };
  const system = r.hooks.identitySystem(r.bridge);
  if (system) {
    const m = await memberByIdentity(system, ext);
    if (m) return { member: m, via: "identity", external_id: ext, kind: "member", type: a.type };
  }
  if (r.hooks.findMember) {
    const f = await r.hooks.findMember(r, item as never);
    return "error" in f ? f : { member: f.member, via: f.via, external_id: ext, kind: "member", type: a.type };
  }
  return { error: system ? "구성원 매핑 없음" : "구성원 매핑 없음(신원 표의 system 이 정해지지 않음)", notice: null };
}

/**
 * 맞춘 구성원이 요청자가 될 수 있나 — 다리의 앱 갈래(runnable)와 같은 관문: 활성 · 이 워크스페이스에 들어올 수 있음 · 사람(에이전트 구성원이 아님).
 *  registry 다중 워크스페이스에서 슬랙 연결 증명 덧길은 박스 전역 행으로 떨어질 수 있다(격리 리뷰 2단계 R1 F1). 못 지나면 까닭 — 부르는 쪽은 «구성원 아님» 으로 다룬다.
 */
export async function memberGate(memberId: string): Promise<string | null> {
  const m = await getMember(memberId);
  if (!m || m.state !== "active") return `구성원 '${memberId}' 이 활성 상태가 아닙니다`;
  if (m.kind === "agent") return `'${memberId}' 는 에이전트 구성원입니다`;
  return (await workspaceAccessAllowed(m.id)) ? null : `구성원 '${memberId}' 이 이 워크스페이스에 들어올 수 없습니다`;
}

/** 그 구성원으로 이 앱 작업을 돌릴 수 있나 — 못 돌리면 까닭(+ 사람에게 보일 안내). startAppJob 도 다시 보지만, 여기서 먼저 보면 안내를 가를 수 있다. */
export async function runnable(appId: string, memberId: string): Promise<{ reason: string; notice: (() => Promise<string>) | null } | null> {
  const m = await getMember(memberId);
  if (!m || m.state !== "active") return { reason: `구성원 '${memberId}' 이 활성 상태가 아닙니다`, notice: null };
  if (!(await workspaceAccessAllowed(m.id))) return { reason: `구성원 '${memberId}' 이 이 워크스페이스에 들어올 수 없습니다`, notice: null };
  const app = await getApp(appId);
  if (!app || app.status !== "active" || !app.enabled) return { reason: `앱 '${appId}' 이 없거나 꺼져 있습니다`, notice: null };
  if (!canSeeApp(app, { userId: m.id, scopes: m.scopes ?? [] })) return { reason: `구성원 '${memberId}' 에게 보이지 않는 앱`, notice: null };
  if (!(await getActiveGrant(appId, m.id))) {
    return {
      reason: `구성원 '${memberId}' 이 앱에 동의하지 않았습니다`,
      notice: async () => `「${app.title || appId}」 앱을 아직 동의하지 않았어요 — 라이블리에서 앱을 한 번 열어 동의한 뒤 다시 해 주세요.${await grantLink(appId, "pub")}`,
    };
  }
  //  #1644 — 동의가 앱의 지금 선언 전체를 덮나(앱 선언 MCP 도구와 같은 판정). 앱이 동의한 뒤에 권한을 넓혔으면 그 사람의 예전 동의로 도는 앱 코드 ·
  //   작업 AI 는 새로 얻은 권한에서 막히거나 새 기능만 조용히 빠진다 — 앱 코드가 무엇을 부를지 미리 알 수 없으니 작업을 시작하지 않고 다시 동의를 안내한다.
  //   구성원에게 없는 scope 는 세지 않는다(다시 동의해도 못 얻는다). 판은 그 사람이 보는 판(작업도 그 판으로 돈다 — startAppJob).
  //   판정을 읽지 못하면 종전대로 시작한다 — 안내를 위한 판정이고 권한의 경계는 작업의 토큰(그 사람 ∩ 동의)이 그대로 지킨다.
  const { consentCoverage } = await import("../../apps/app-consent-gap.js");
  const { describeGrantGap, grantGapEmpty } = await import("../../apps/grant.js");
  const cov = await consentCoverage(appId, m.id, { installed: app }).catch((e: unknown) => {
    logger.warn({ app: appId, member: m.id, err: shortError(e) }, "[bridge] 동의 덮음 판정을 읽지 못했다 — 종전대로 시작한다(#1644)");
    return null;
  });
  if (cov && !grantGapEmpty(cov.gap)) {
    return {
      reason: `구성원 '${memberId}' 의 앱 동의가 예전 범위입니다(동의에 없는 것: ${describeGrantGap(cov.gap)})`,
      notice: async () => `「${app.title || appId}」 앱의 사용 동의가 예전 범위예요(앱이 지금 쓰는 권한을 다 덮지 못해요) — 라이블리에서 다시 동의한 뒤 다시 해 주세요.${await grantLink(appId, cov.variant)}`,
    };
  }
  return null;
}

/** 안내에 붙일 동의 자리 링크(앞에 빈칸 하나) — 공개 주소(org 프로필 gateway_url > PUBLIC_URL)를 모르면 빈 글. 동의 뒤 화면이 그 앱 주소로 돌아간다(from 없음). */
async function grantLink(appId: string, variant: "pub" | "draft"): Promise<string> {
  const { gatewayUrl } = await import("../../gateway-url.js");
  const { appConsentUrl } = await import("../../apps/app-mcp-decl.js");
  const url = appConsentUrl(await gatewayUrl().catch(() => null), appId, variant, null);
  return url ? ` ${url}` : "";
}
