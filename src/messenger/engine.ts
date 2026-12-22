// 메신저 대화의 고리(#6668) — 받은 일을 대화마다 차례대로 처리하고(drain), 실행을 그리고(kick → display.draw), 멈춘 것을 잇는다(sweep).
//  상태는 전부 표에 있다. 이 프로세스의 기억(active · timers)은 «곧바로 깨우기» 일 뿐이라, 죽었다 살아나거나 다른 프로세스가 받아도 정비(30초)가 이어 간다.
//  타이머 · 뒷일은 요청 밖에서 돌므로, 부를 때의 워크스페이스 문맥을 쥐었다가 그 안에서 돈다.
import crypto from "node:crypto";
import os from "node:os";
import { logger } from "../log.js";
import type { DeliveryTarget, MessengerPort, OutboundEvent, RuntimePort } from "../agent-runtime/contract.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { tenantKeyOf } from "../org/bridge/core.js";
import { shortError } from "../org/bridge/plan.js";
import { backoffMs, draw, heldRetryMs } from "./display.js";
import { takeEvent } from "./events.js";
import { giveUp, handleSignal, NotYet } from "./inbound.js";
import { openInstallation } from "./installation.js";
import { runtimePort } from "./runtime.js";
import * as store from "./store.js";

const ME = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString("hex")}`;
const LEASE_S = 90;
/** 받은 일 하나를 다시 해 보는 횟수 — 약 2분. 그동안 같은 대화의 뒷일은 기다린다(차례를 지킨다). */
const TRIES_MAX = 8;
let clock: () => number = () => Date.now();
/** 시험 전용 — 시계를 바꾼다(null 이면 되돌린다). */
export function setMessengerClockForTest(f: (() => number) | null): void { clock = f ?? (() => Date.now()); }

/** 지금 워크스페이스의 열쇠 — 프로세스 기억을 워크스페이스마다 가른다. */
const here = (k: string): string => `${tenantKeyOf(currentTenant())}|${k}`;
const bound = (fn: () => Promise<void>): (() => Promise<void>) => { const t = currentTenant(); return () => (t ? withTenant(t, fn) : fn()); };
const running = new Set<Promise<void>>();
function background(fn: () => Promise<void>): void {
  const p: Promise<void> = fn().catch((e) => { logger.warn({ err: shortError(e) }, "[messenger] 뒷일이 실패했다 — 정비가 다시 한다"); }).finally(() => { running.delete(p); });
  running.add(p);
}

// ── 꺼질 때 ─────────────────────────────────────────────────────────────────────────────────
let stopping = false;
/**
 * 프로세스가 꺼진다(배포 교대) — 하던 일을 마치고 자리를 놓는다. 쥔 채 꺼지면 다음 프로세스가 자리가 풀릴 때까지(LEASE_S) 답을 보이지 못한다.
 *  앞의 2/3 동안은 끝까지 마치게 두고, 그 뒤에는 다음 걸음 앞에서 놓는다. ms 안에 메신저의 답이 오지 않은 걸음의 자리는 그대로 둔다 — 했는지 모르는 일을 다음 쪽이 곧바로 또 하지 않게.
 *  남은 일(다 못 보인 답 · 쉬었다 다시 하려던 것 · 덜 처리한 받은 일)은 다음 프로세스가 그 워크스페이스의 첫 소식(실행기의 틱 · 메신저의 이벤트 · 요청에 얹힌 정비)에서 잇는다.
 *  소식이 없으면 관리 서버의 5분 틱이 마지막 그물이다 — 매니지드의 게이트웨이는 워크스페이스 목록이 없어 뜰 때 스스로 훑을 수 없다.
 */
export async function stopMessenger(ms = 1_200): Promise<void> {
  const end = Date.now() + ms, settle = async (until: number): Promise<void> => {
    while (running.size && Date.now() < until) {
      let t: NodeJS.Timeout | undefined;
      await Promise.race([Promise.allSettled([...running]), new Promise((r) => { t = setTimeout(r, until - Date.now()); })]);
      clearTimeout(t);
    }
  };
  await settle(end - ms / 3);
  stopping = true;
  for (const x of timers.values()) clearTimeout(x.t);
  timers.clear();
  await settle(end);
}
/** 시험 전용 — 꺼지는 중을 되돌린다(다음 프로세스를 흉내 낸다). */
export function resumeMessengerForTest(): void { stopping = false; }

// ── 깨우기 ──────────────────────────────────────────────────────────────────────────────────
const timers = new Map<string, { at: number; t: NodeJS.Timeout }>();
/** at(ms)에 깨운다 — 이미 더 이른 때에 깨우기로 했으면 그대로 둔다. 멀면 정비가 깨운다. */
function wakeAt(key: string, at: number, fn: () => void): void {
  const now = clock(), old = timers.get(key);
  if (old && old.at <= at && old.at > now) return;
  if (old) clearTimeout(old.t);
  if (at - now > 10 * 60_000) { timers.delete(key); return; }
  const run = bound(async () => { timers.delete(key); fn(); });
  const t = setTimeout(() => { void run(); }, Math.max(0, at - now));
  t.unref?.();
  timers.set(key, { at, t });
}

/** 하나만 도는 고리 — 도는 중에 또 부르면 끝나고 한 번 더 돈다. */
const active = new Map<string, { again: boolean }>();
function single(key: string, fn: () => Promise<void>): void {
  if (stopping) return;   // 다음 프로세스의 몫이다 — 표에는 이미 적혀 있다
  const a = active.get(key);
  if (a) { a.again = true; return; }
  const me = { again: false };
  active.set(key, me);
  background(bound(async () => {
    try { do { me.again = false; await fn(); } while (me.again); }
    finally { active.delete(key); }
  }));
}

/** 이 실행을 그린다(부르는 쪽을 기다리게 하지 않는다). */
export function kick(runId: string): void {
  const key = here(`run|${runId}`);
  single(key, async () => {
    try {
      const at = await draw(runId, { me: ME, now: clock, open: openInstallation, stopping: () => stopping });
      if (at !== null) wakeAt(key, at, () => kick(runId));
    } catch (e) {
      //  자리를 잡지도 놓지도 못했다(표에 닿지 못한다) — 까닭이 다른 고장은 draw 가 간격을 적고 돌아온다.
      logger.warn({ run: runId, err: shortError(e) }, "[messenger] 그리지 못했다 — 잠시 뒤 다시");
      wakeAt(key, clock() + 30_000, () => kick(runId));
    }
  });
}

/** 이 대화의 받은 일을 처리한다. */
export function drain(c: store.Conv): void {
  const key = here(`conv|${c.install}|${c.key}`);
  single(key, async () => {
    const at = await drainOnce(c);
    if (at !== null) wakeAt(key, at, () => drain(c));
  });
}

async function drainOnce(c: store.Conv): Promise<number | null> {
  for (;;) {
    if (stopping) return null;
    if (!(await store.leaseConversation(c, ME, LEASE_S))) {
      //  다른 프로세스가 처리한다 — 그쪽이 놓으며 남은 것을 다시 본다. 꺼지는 중이거나 꺼졌으면 볼 쪽이 없으므로 다시 온다.
      const left = await store.conversationHeldFor(c);
      return left === null ? null : clock() + heldRetryMs(left);
    }
    let wait: number | null = null;
    try {
      for (;;) {
        const row = stopping ? null : await store.nextInbox(c);
        if (!row) break;
        if (row.nextAt > clock()) { wait = row.nextAt; break; }
        await store.leaseConversation(c, ME, LEASE_S);
        await one(row);
      }
    } finally { await store.releaseConversation(c, ME).catch(() => undefined); }
    if (wait !== null) return wait;
    if (!(await store.nextInbox(c))) return null;   // 놓는 사이에 온 것이 있으면 다시 잡는다
  }
}

async function one(row: store.InboxRow): Promise<void> {
  try {
    const rt = runtimePort();
    const inst = await openInstallation(row.install);
    if (!inst) { await store.finishInbox(row, "filtered:다리가 꺼졌거나 없음"); return; }
    //  받아 둔 뒤에 대화 방식을 껐다 — 종전 경로로 다시 보내지 않는다(같은 이벤트를 두 번 처리하지 않는다).
    if (!rt || !inst.settings.enabled) { await giveUp(row, inst); await store.finishInbox(row, "filtered:대화 방식이 꺼짐"); return; }
    const out = await handleSignal(row, inst, rt, clock());
    await store.finishInbox(row, out.outcome);
    for (const id of new Set(out.runs)) kick(id);
  } catch (e) {
    if (e instanceof NotYet && row.attempts < 30) { await store.retryInbox(row.id, e.afterMs, "기다림"); return; }
    const why = shortError(e);
    logger.warn({ install: row.install, event: row.eventKey, attempts: row.attempts, err: why }, "[messenger] 받은 일을 처리하지 못했다");
    if (row.attempts + 1 < TRIES_MAX) { await store.retryInbox(row.id, backoffMs(row.attempts), why); return; }
    const inst = await openInstallation(row.install).catch(() => null);
    if (inst) { inst.problem(`받은 요청을 처리하지 못했습니다: ${why}`); await giveUp(row, inst); }
    await store.finishInbox(row, `failed:${why}`);
  }
}

// ── 실행 코어가 부르는 자리 ────────────────────────────────────────────────────────────────────
/** 사건을 받아 적고 곧바로 돌아온다 — 메신저에 보이는 것은 뒤에서 한다. */
export const slackMessengerPort: MessengerPort = {
  system: "slack",
  deliver: async (target: DeliveryTarget, event: OutboundEvent): Promise<void> => {
    const runId = await takeEvent(target, event);
    if (runId) kick(runId);
  },
};

// ── 정비(워크스페이스마다 30초 — org/bridge/manager.reconcileBridges 가 부른다) ─────────────────────────────
export async function sweepMessenger(): Promise<void> {
  if (!(await store.hasOpenWork())) return;
  for (const c of await store.openInboxes(100)) drain(c);
  for (const id of await store.expirePrompts()) kick(id);
  const rt = runtimePort();
  if (rt) single(here("catch-up"), () => catchUp(rt));   // 실행 코어와 메신저에 묻는 일이다 — 다리 맞추기를 붙잡지 않게 뒤에서 한다
  for (const id of await store.dueRuns(200)) kick(id);
}
/** 한동안 사건이 없는 실행 — 놓친 사건이 있으면 채운다(보내는 쪽이 포기했거나 우리가 받다 죽었다). */
async function catchUp(rt: RuntimePort): Promise<void> {
  for (const r of await store.quietRuns(20)) {
    try {
      for (const e of await rt.eventsSince(r.runId, r.lastSeq)) {
        const id = await takeEvent({ workspaceId: e.workspaceId, installationId: r.install, conversationKey: r.key }, e);
        if (id) kick(id);
      }
    } catch (e) { logger.warn({ run: r.runId, err: shortError(e) }, "[messenger] 놓친 사건을 채우지 못했다 — 다음 정비에"); }
  }
}

/** 시험 전용 — 뒷일이 모두 끝날 때까지 기다린다(타이머로 미룬 것은 빼고). */
export async function settleMessengerForTest(): Promise<void> { while (running.size) await Promise.all([...running]); }
/** 시험 전용 — 기다리던 타이머를 모두 걷는다. */
export function stopMessengerTimersForTest(): void { for (const x of timers.values()) clearTimeout(x.t); timers.clear(); }
/** 시험 전용 — 미뤄 둔 것을 지금 깨운다(시계를 옮긴 뒤). */
export function wakeMessengerForTest(): void { const all = [...timers.entries()]; for (const [k, x] of all) if (x.at <= clock()) { clearTimeout(x.t); timers.delete(k); } }
