// 다리 — 맞추기 · 바깥(시험이 바꿔 끼우는 자리) · 지금 상태. 받는 방식과 무관한 자리다:
//   · 꺼졌거나 지운 다리의 받는 쪽을 내린다(슬랙은 소켓 연결도) · 슬랙 다리는 연결을 맞춘다(slack/transport.reconcileSlackRows) ·
//     웹훅 다리는 받는 쪽이 있으면 행만 새로 고친다(받는 쪽은 첫 요청 때 생긴다 — webhook/transport.ts) · 보존 정리(한 시간에 한 번).
//  맞추기는 테넌트 정비가 30초마다 부른다(sessions/outbox-request-sweep.ts «bridge») — 슬랙 머리말(slack/transport.ts «어디서 도나») 참조.
import os from "node:os";
import { logger } from "../../log.js";
import { currentTenant } from "../tenant-context.js";
import { getMemberSecret } from "../credentials/member-secret-store.js";
import * as store from "./store.js";
import { isSlackTransport, shortError, type BridgeRow, type BridgeStatus, type TokenRef } from "./plan.js";
import { allReceivers, deleteReceiver, receiverOf, receiversOfTenant, retire, tenantKeyOf, type CoreDeps } from "./core.js";
import { clearSlackCaches, ensureSlackHttp, reconcileSlackRows, setupError, stopSlackReceiver, type SlackBridgeDeps, type SlackDeps } from "./slack/transport.js";
import { liveSlackApi } from "./slack/api.js";
import { isSlackSocketUrl } from "./slack/plan.js";

/** 다리의 바깥 — 공통 코어(작업 시작 · 금고 · 시계)와 슬랙 받는 코드(슬랙 Web API · 소켓)의 것. */
export type BridgeDeps = CoreDeps & SlackDeps;

export async function readSecretOf(ref: TokenRef): Promise<string | null> {
  const r = await getMemberSecret(ref.owner, ref.kind, ref.scope_key);
  return r?.secret ? r.secret.trim() : null;
}

let depsOverride: BridgeDeps | null = null;
/** 시험 전용 — 다리 흐름의 바깥(슬랙 · 작업 시작 · 금고 · 시계)을 바꿔 끼운다. 관리 도구가 부르는 맞추기 · 웹훅 입구도 이것을 쓴다. null 이면 되돌린다. */
export function setBridgeDepsForTest(d: BridgeDeps | null): void { depsOverride = d; }

export function liveBridgeDeps(): BridgeDeps {
  if (depsOverride) return depsOverride;
  return {
    api: liveSlackApi(),
    allowSocketUrl: isSlackSocketUrl,
    startJob: async (input, user, ctx) => (await import("../../apps/app-jobs.js")).startAppJob(input, user, ctx),
    readSecret: readSecretOf,
    now: () => Date.now(),
    holder: `${os.hostname()}:${process.pid}`,
  };
}

export interface ReconcileResult { active: number; started: number; stopped: number; restarted: number; errors: number }

const inflight = new Map<string, Promise<ReconcileResult>>();
const lastPrune = new Map<string, number>();

const nowIso = (d: CoreDeps): string => new Date(d.now()).toISOString();

/**
 * 이 워크스페이스의 다리와 이 프로세스의 받는 쪽을 맞춘다. 같은 워크스페이스의 맞추기가 겹치면 앞의 것을 기다린다(연결이 둘로 늘지 않게).
 *  fresh — 방금 저장한 다리를 반드시 보는 맞추기(관리 도구). 돌던 맞추기는 저장 전에 목록을 읽었을 수 있어, 끝나기를 기다렸다 한 번 더 돈다.
 */
export function reconcileBridges(deps: BridgeDeps = liveBridgeDeps(), o: { fresh?: boolean } = {}): Promise<ReconcileResult> {
  const tk = tenantKeyOf(currentTenant());
  const running = inflight.get(tk);
  if (running) return o.fresh ? running.catch(() => undefined).then(() => reconcileBridges(deps, o)) : running;
  const p = reconcileOnce(deps).finally(() => inflight.delete(tk));
  inflight.set(tk, p);
  return p;
}

async function reconcileOnce(deps: BridgeDeps): Promise<ReconcileResult> {
  const tenant = currentTenant();
  const tk = tenantKeyOf(tenant);
  const out: ReconcileResult = { active: 0, started: 0, stopped: 0, restarted: 0, errors: 0 };
  //  ⚠ 이 워크스페이스의 받는 쪽만 만진다 — 다른 워크스페이스의 연결은 그 워크스페이스의 맞추기가 맡는다(슬랙 머리말 «오래 맞추지 않은 …» 참조).
  let rows: BridgeRow[];
  try {
    rows = await store.listBridges();
  } catch (e) {
    if ((e as { code?: string })?.code === "42P01") return out;   // 표가 아직 없다(스키마 전) — 다음 맞추기
    throw e;
  }
  const enabled = new Map(rows.filter((r) => r.enabled).map((r) => [r.id, r]));

  //  꺼졌거나 지운 다리(또는 받는 방식이 달라진 행) — 내린다.
  for (const r of receiversOfTenant(tk)) {
    const row = enabled.get(r.bridge.id);
    if (row && row.transport === r.bridge.transport) continue;
    if (r.bridge.transport === "slack_socket") stopSlackReceiver(r); else retire(r);
    deleteReceiver(r);
    out.stopped++;
    if (rows.some((x) => x.id === r.bridge.id)) {
      await store.saveBridgeStatus(r.bridge.id, { ...r.status, connected: false, state: "stopped", since: nowIso(deps), holder: deps.holder, updated_at: nowIso(deps) }).catch(() => {});
    }
  }

  const slackRows = [...enabled.values()].filter((r) => r.transport === "slack_socket");
  await reconcileSlackRows(slackRows, tenant, tk, deps as SlackBridgeDeps, out);
  for (const row of enabled.values()) {
    if (row.transport === "slack_socket") continue;
    if (row.transport === "slack_http") {
      //  슬랙이 보내는 다리 — 붙을 연결은 없지만 받는 쪽을 세워 둔다(다시 뜬 뒤 남은 답을 보낸다).
      await ensureSlackHttp(row, deps).then(() => { out.active++; }, async (e) => { await setupError(row, tk, deps, shortError(e), out); });
      continue;
    }
    const r = receiverOf(row.id);
    if (r) r.bridge = row;     // 거르기 · 모양 · run_as 는 그 자리에서 바꾼다(검증 비밀은 요청마다 금고에서 읽는다)
    out.active++;
  }

  //  #6668 메신저 대화 — 멈춘 받은 일 · 그리다 만 답을 잇는다. 대화 표가 아직 없으면(롤 창) 다음 맞추기.
  //   대화 방식을 껐어도 본다: 끄기 전에 맡은 일의 답은 마저 보인다.
  if (rows.some((x) => isSlackTransport(x.transport))) {
    await import("../../messenger/engine.js").then((m) => m.sweepMessenger()).catch((e) => { if ((e as { code?: string })?.code !== "42P01") logger.warn({ err: shortError(e) }, "[bridge] 메신저 대화 정비 실패(비치명)"); });
  }

  //  보존 정리 — 워크스페이스마다 한 시간에 한 번.
  const lp = lastPrune.get(tk) ?? 0;
  if (deps.now() - lp > 3_600_000) {
    lastPrune.set(tk, deps.now());
    await store.pruneBridgeRecords().catch((e) => logger.warn({ err: shortError(e) }, "[bridge] 보존 정리 실패(비치명)"));
    //  #5827 2단계 — 에이전트 답할 자리도 30일(격리 리뷰 2단계 R1 F12).
    await import("./agent.js").then((m) => m.pruneAgentRuns(30)).catch((e) => logger.warn({ err: shortError(e) }, "[bridge] 에이전트 답할 자리 정리 실패(비치명)"));
    await import("../../messenger/store.js").then((m) => m.pruneMessenger()).catch((e) => { if ((e as { code?: string })?.code !== "42P01") logger.warn({ err: shortError(e) }, "[bridge] 메신저 대화 정리 실패(비치명)"); });
  }
  return out;
}

// ── 바깥에서 보는 자리 ────────────────────────────────────────────────────────────────────
/** 이 프로세스가 쥔 그 다리의 지금 상태(이 워크스페이스) — 없으면 null(다른 게이트웨이가 쥐었거나 아직 아무것도 안 받음 · DB 의 status 를 본다). */
export function liveBridgeStatus(bridgeId: string): BridgeStatus | null {
  const r = receiverOf(bridgeId);
  return r && !r.retired ? { ...r.status } : null;
}

/** 시험 · 내리기 — 이 프로세스의 받는 쪽을 전부 내린다. */
export function stopAllBridges(): void {
  for (const r of allReceivers()) {
    if (r.bridge.transport === "slack_socket") stopSlackReceiver(r); else retire(r);
    deleteReceiver(r);
  }
  clearSlackCaches();
  lastPrune.clear();
}
