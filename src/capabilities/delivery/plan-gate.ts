// 플랜 문(#6049 · #6266) — 매니지드에서 클라우드 컨테이너를 띄우기 직전에 «컴퓨팅 크레딧이 남았나» 를 계정 서버에 묻는다.
//
//  판정은 계정 서버의 것이다(lvly-cloud plans.ts). 코어는 묻고, 막으라면 계정 서버가 준 문장 그대로 막는다 — 한도 값을 여기 두지 않는다.
//  셀프호스트(계정 서버 없음)에서는 아무것도 하지 않는다. 사람 컴퓨터(노드)의 세션은 이 문을 지나지 않는다.
//
//  ⚠ 못 물으면 **연다**. 계정 서버가 잠깐 죽었다고 모든 고객의 세션이 막히면 한도가 장애를 만든다.
//  ⚠ 열린 답만 잠깐 기억한다. 막힌 답은 기억하지 않는다 — 플랜을 올린 사람이 다시 누르면 바로 열려야 한다.

import { HttpError } from "../../http-error.js";
import { logger } from "../../log.js";
import { pushRelayTarget, type PushRelayTarget } from "../../push/relay.js";   // 사람 없이 이 테넌트로 계정 서버를 부르는 재료(주소 · 비밀 · slug)

export const PLAN_PATH = "/api/tenant/plan";
/** 열린 답을 기억하는 시간 — 자동화가 작업을 잇달아 띄울 때 계정 서버를 매번 부르지 않게. */
export const PLAN_OPEN_TTL_MS = 15_000;
/** 한도를 걸지 않는 워크스페이스(plan 이 null)는 더 오래 — 집행을 켜기 전에는 세션 시작이 이 물음을 거의 기다리지 않는다. */
export const PLAN_NONE_TTL_MS = 60_000;
/** 세션 시작이 이 물음을 기다리는 상한. */
export const PLAN_TIMEOUT_MS = 1_500;
const CACHE_MAX = 2_000;

/** 계정 서버의 답 → 막을 문장. 막지 않으면 null. 모양을 모르면 막지 않는다(순수). */
export function blockMessageOf(raw: unknown): string | null {
  const plan = raw && typeof raw === "object" ? (raw as { plan?: unknown }).plan : null;
  if (!plan || typeof plan !== "object") return null;
  const p = plan as { block_compute?: unknown; block_message?: unknown };
  if (p.block_compute !== true) return null;
  return typeof p.block_message === "string" && p.block_message.trim() ? p.block_message : "이번 주 컴퓨팅 크레딧을 다 썼습니다.";
}

/** 사양에 따라 컴퓨팅 크레딧을 쓰는 속도(#6705). small 은 작은 사양 안에서 도는 세션이 1시간에 쓰는 크레딧이고, 따로 세지 않는 계정 서버면 1이다. */
export interface SpecRate { small: number }
/**
 * 이 워크스페이스가 사양에 따라 크레딧을 쓰는 속도(순수). 크레딧을 쓰지 않는 워크스페이스(plan 이 null)거나
 *  그렇게 세지 않는 옛 계정 서버면 null 이다 — 그때는 차감 속도를 말하지 않는다.
 */
export function specRateOf(raw: unknown): SpecRate | null {
  const plan = raw && typeof raw === "object" ? (raw as { plan?: unknown }).plan : null;
  if (!plan || typeof plan !== "object") return null;
  const p = plan as { spec_rate?: unknown; small?: { per_hour?: unknown } | null }, small = p.small?.per_hour;
  return p.spec_rate === true ? { small: typeof small === "number" && small > 0 && small < 1 ? small : 1 } : null;
}

async function askCp(t: PushRelayTarget): Promise<unknown> {
  const res = await fetch(`${t.base}${PLAN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lively-tenant-auth": t.secret, "x-lively-tenant": t.slug },
    body: "{}",
    signal: AbortSignal.timeout(PLAN_TIMEOUT_MS),
  });
  if (!res.ok) throw Object.assign(new Error(`계정 서버 ${PLAN_PATH} ${res.status}`), { status: res.status });
  return res.json();
}

export interface PlanGateDeps {
  target: () => Promise<PushRelayTarget | null>;
  ask: (t: PushRelayTarget) => Promise<unknown>;
  now: () => number;
}

export function createPlanGate(d: PlanGateDeps): () => Promise<void> {
  const openUntil = new Map<string, number>();
  return async () => {
    const t = await d.target();
    if (!t) return;
    if (d.now() < (openUntil.get(t.slug) ?? 0)) return;
    let msg: string | null = null;
    let ttl = PLAN_OPEN_TTL_MS;
    try {
      const answer = await d.ask(t);
      msg = blockMessageOf(answer);
      if (answer && typeof answer === "object" && (answer as { plan?: unknown }).plan === null) ttl = PLAN_NONE_TTL_MS;
    } catch (err) {
      //  404 = 이 창구를 모르는 옛 계정 서버 — 경고 없이 연다.
      if ((err as { status?: number }).status !== 404) logger.warn({ err, slug: t.slug }, "플랜: 계정 서버에 못 물었다 — 막지 않고 연다");
    }
    if (msg !== null) throw new HttpError(402, msg, { body: { reason: "compute_credit" } });
    if (openUntil.size >= CACHE_MAX) openUntil.clear();
    openUntil.set(t.slug, d.now() + ttl);
  };
}

/** 위 답을 기억하는 시간. 플랜이 바뀔 때나 달라지는 값이라 자원을 조회할 때마다 묻지 않는다. 못 물은 답은 짧게만 기억한다. */
export const SPEC_RATE_TTL_MS = 5 * 60_000;
/** 이 워크스페이스의 차감 속도. 표시용이라 던지지 않는다 — 못 물으면 말하지 않는다(null). */
export function createSpecRate(d: PlanGateDeps): () => Promise<SpecRate | null> {
  const known = new Map<string, { rate: SpecRate | null; until: number }>();
  return async () => {
    const t = await d.target();
    if (!t) return null;
    const hit = known.get(t.slug);
    if (hit && d.now() < hit.until) return hit.rate;
    let rate: SpecRate | null = null, ttl = SPEC_RATE_TTL_MS;
    try { rate = specRateOf(await d.ask(t)); } catch { ttl = PLAN_OPEN_TTL_MS; }
    if (known.size >= CACHE_MAX) known.clear();
    known.set(t.slug, { rate, until: d.now() + ttl });
    return rate;
  };
}
export const specRate = createSpecRate({ target: pushRelayTarget, ask: askCp, now: Date.now });

/** 지금 이 워크스페이스가 새 클라우드 컨테이너를 띄워도 되나 — 안 되면 402 를 던진다. */
export const assertCloudCompute = createPlanGate({ target: pushRelayTarget, ask: askCp, now: Date.now });
