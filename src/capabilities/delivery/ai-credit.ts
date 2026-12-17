// AI 크레딧(#6493, 2026-12-17 상민 «ai 크레딧도 차감 및 제한 적용 완성해 … 지금 회상때 우리 ai쓰니까 그거기반으로 청구 진행해»).
//
//  매니지드에서 라이블리 AI(운영 워크스페이스의 «우리 키» — v6/recall-v2-platform-key)로 회상을 돌리면 워크스페이스의 AI 크레딧을 쓴다.
//  ① 판정은 계정 서버의 것이다(lvly-cloud plans.ts — 플랜 · 워크스페이스 값 · 집행 스위치 · 유예). 코어는 묻고, 막으라면 우리 키를 쓰지 않는다
//     — 회상은 워크스페이스 키 · 본인 구독이 있으면 그것으로, 없으면 AI 없이(첫 단계 상위 2건) 간다. 한도 값을 여기 두지 않는다.
//  ② 센 곳은 코어다 — 회상 기록 한 줄의 ai_credits(v6/recall-v2-store). 코어는 KST 날짜별 **합계**를 보낸다(POST /api/tenant/ai-usage).
//     더하기가 아니라 그날의 지금 값이라 같은 보고가 두 번 가도, 하나를 잃어도 다음 보고가 바로잡는다. 계정 서버는 큰 값을 남긴다.
//
//  ⚠ 못 물으면 **연다**(plan-gate 와 같은 규율) — 계정 서버가 잠깐 죽었다고 모든 고객의 회상이 AI 를 잃으면 한도가 장애를 만든다.
//  ⚠ 회상은 사람 프롬프트마다 돈다(훅이 4초 안에 답해야 한다). 그래서 답을 짧게 기억하고(열림 · 막힘 15초, 집행하지 않는 곳 60초),
//    같은 워크스페이스의 동시 물음은 하나로 묶고, 물음 상한을 짧게 둔다. 회상 입구가 첫 단계와 나란히 미리 물어 둔다(prefetch).
//  ⚠ 막힌 답도 15초만 기억한다 — 플랜을 올리거나 월요일이 되면 곧 풀려야 한다. 보고의 답으로 기억을 바로 고친다(한도에 닿은 다음 회상부터 막힌다).
//  셀프호스트(계정 서버 없음)에서는 묻지도 보고하지도 않는다 — 우리 키도 없다.

import { logger } from "../../log.js";
import { currentTenant, withTenant, type TenantContext } from "../../org/tenant-context.js";
import { pushRelayTarget, type PushRelayTarget } from "../../push/relay.js";
import { PLAN_PATH } from "./plan-gate.js";

export const AI_USAGE_PATH = "/api/tenant/ai-usage";
/** 열린 답 · 막힌 답 · 못 물은 답을 기억하는 시간. */
export const AI_GATE_TTL_MS = 15_000;
/** 한도를 걸지 않는 워크스페이스(plan 이 null)의 답 — 집행 전에는 회상이 이 물음을 거의 기다리지 않는다. */
export const AI_GATE_NONE_TTL_MS = 60_000;
/** 회상이 이 물음을 기다리는 상한 — 결정모델을 요청 안에서 기다리는 몫(3초)을 먹지 않게 짧게. */
export const AI_GATE_TIMEOUT_MS = 1_000;
/** 크레딧을 쓴 뒤 보고까지 — 잇단 회상을 한 보고로 묶는다. */
export const AI_REPORT_DELAY_MS = 2_000;
export const AI_REPORT_TIMEOUT_MS = 5_000;
/** 보고에 싣는 날 수 — 이번 주(최대 7일)와 어제를 닫는 몫. 계정 서버도 이만큼만 받는다. */
export const AI_REPORT_DAYS = 8;
const CACHE_MAX = 2_000;

export interface AiGate { blocked: boolean; message: string | null }
const OPEN: AiGate = Object.freeze({ blocked: false, message: null });

/** 계정 서버의 답(plan 칸) → 막나(순수). plan:null = 한도를 걸지 않는 워크스페이스. 모양을 모르면 막지 않는다. */
export function aiGateOf(raw: unknown): AiGate & { none: boolean } {
  const plan = raw && typeof raw === "object" ? (raw as { plan?: unknown }).plan : undefined;
  if (plan === null) return { ...OPEN, none: true };
  if (!plan || typeof plan !== "object") return { ...OPEN, none: false };
  const p = plan as { block_ai?: unknown; ai_message?: unknown };
  if (p.block_ai !== true) return { ...OPEN, none: false };
  const message = typeof p.ai_message === "string" && p.ai_message.trim() ? p.ai_message : "이번 주 AI 크레딧을 다 썼습니다.";
  return { blocked: true, message, none: false };
}

export interface AiCreditDeps {
  /** 지금 요청의 워크스페이스(테넌트 문맥). 없으면 null — 묻지도 보내지도 않는다. */
  tenant: () => TenantContext | null;
  /** 그 워크스페이스 문맥에서 돌린다(뒤로 미룬 보고가 요청의 테넌트를 들고 가게). */
  inTenant: <T>(t: TenantContext, fn: () => Promise<T>) => Promise<T>;
  /** 지금 문맥의 워크스페이스로 계정 서버를 부르는 재료 — 셀프호스트(계정 서버 · 테넌트 비밀 없음)면 null. */
  target: () => Promise<PushRelayTarget | null>;
  /** 계정 서버 창구 한 번(테넌트 인증 머리줄). 실패는 던진다(status 가 있으면 싣는다). */
  post: (t: PushRelayTarget, path: string, body: unknown, timeoutMs: number) => Promise<unknown>;
  /** 이 워크스페이스의 KST 날짜별 AI 크레딧 합계(최근 AI_REPORT_DAYS 일) — 테넌트 문맥 안에서 불린다. */
  days: () => Promise<Array<{ date: string; credits: number }>>;
  now: () => number;
  /** 미뤄 부르기 — 시험이 바꿔 낀다. */
  schedule: (fn: () => void, ms: number) => void;
}

export interface AiCredit {
  /** 지금 이 워크스페이스가 라이블리 AI 를 써도 되나. 던지지 않는다(못 물으면 연다). */
  check: () => Promise<AiGate>;
  /** 크레딧을 썼다 — 잠시 뒤 이 워크스페이스의 합계를 계정 서버에 보낸다(잇단 것은 한 번으로). 던지지 않는다. */
  note: () => void;
  /** 시험 — 기억을 비운다. */
  reset: () => void;
}

export function createAiCredit(d: AiCreditDeps): AiCredit {
  const memo = new Map<string, AiGate & { until: number }>();
  const asking = new Map<string, Promise<AiGate>>();
  const queued = new Set<string>();
  //  보고의 답이 기억을 고칠 때마다 올린다 — 그 전에 떠난 물음의 (더 옛) 답이 새 답을 덮지 않게.
  const fresh = new Map<string, number>();

  const remember = (slug: string, g: AiGate, ttl: number): AiGate => {
    if (memo.size >= CACHE_MAX) memo.clear();
    memo.set(slug, { blocked: g.blocked, message: g.message, until: d.now() + ttl });
    return { blocked: g.blocked, message: g.message };
  };
  const fromAnswer = (slug: string, raw: unknown): AiGate => {
    const g = aiGateOf(raw);
    return remember(slug, g, g.none ? AI_GATE_NONE_TTL_MS : AI_GATE_TTL_MS);
  };

  async function check(): Promise<AiGate> {
    const slug = d.tenant()?.slug;
    if (!slug) return OPEN;
    //  기억이 살아 있으면 계정 서버 주소도 읽지 않는다(회상마다 도는 자리다).
    const m = memo.get(slug);
    if (m && d.now() < m.until) return { blocked: m.blocked, message: m.message };
    let p = asking.get(slug);
    if (!p) {
      const gen = fresh.get(slug) ?? 0;
      //  물음이 도는 사이 보고의 답이 기억을 고쳤으면 그쪽이 더 새 값이다 — 이 물음의 답으로 덮지 않는다.
      const newer = (): AiGate | null => {
        const m2 = (fresh.get(slug) ?? 0) !== gen ? memo.get(slug) : undefined;
        return m2 ? { blocked: m2.blocked, message: m2.message } : null;
      };
      p = (async () => {
        try {
          const target = await d.target();
          if (!target) return remember(slug, OPEN, AI_GATE_NONE_TTL_MS);   // 셀프호스트 — 물을 곳이 없다
          const raw = await d.post(target, PLAN_PATH, {}, AI_GATE_TIMEOUT_MS);
          return newer() ?? fromAnswer(slug, raw);
        } catch (err) {
          //  404 = 이 창구를 모르는 옛 계정 서버. 그 밖은 알린다. 어느 쪽이든 연다 — 그리고 잠깐 기억한다(회상마다 1초씩 기다리지 않게).
          if ((err as { status?: number }).status !== 404) logger.warn({ err: (err as Error)?.message, slug }, "AI 크레딧: 계정 서버에 못 물었다 — 막지 않고 연다");
          return newer() ?? remember(slug, OPEN, AI_GATE_TTL_MS);
        } finally { asking.delete(slug); }
      })();
      asking.set(slug, p);
    }
    return p;
  }

  async function report(): Promise<void> {
    const t = await d.target();
    if (!t) return;
    const days = (await d.days()).filter((x) => x.credits > 0).slice(-AI_REPORT_DAYS);
    if (!days.length) return;
    const raw = await d.post(t, AI_USAGE_PATH, { days }, AI_REPORT_TIMEOUT_MS);
    fresh.set(t.slug, (fresh.get(t.slug) ?? 0) + 1);
    fromAnswer(t.slug, raw);
  }

  function note(): void {
    const tenant = d.tenant();
    if (!tenant) return;   // 셀프호스트 · 문맥 없는 뒤의 일 — 보낼 곳이 없다
    const key = tenant.id || tenant.slug;
    if (queued.has(key)) return;
    queued.add(key);
    d.schedule(() => {
      queued.delete(key);
      void d.inTenant(tenant, () => report()).catch((err) => {
        //  404 = 이 창구를 모르는 옛 계정 서버(코어가 먼저 나간 사이) — 알리지 않는다. 다음 보고가 합계로 바로잡는다.
        if ((err as { status?: number }).status === 404) return;
        logger.warn({ err: (err as Error)?.message, slug: tenant.slug }, "AI 크레딧: 사용량을 보내지 못했다 — 다음 회상 때 합계로 다시 보낸다");
      });
    }, AI_REPORT_DELAY_MS);
  }

  return { check, note, reset: () => { memo.clear(); asking.clear(); queued.clear(); fresh.clear(); } };
}

/** 계정 서버 창구 한 번 — plan-gate 의 물음과 같은 머리줄. */
async function postCp(t: PushRelayTarget, path: string, body: unknown, timeoutMs: number): Promise<unknown> {
  const res = await fetch(`${t.base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lively-tenant-auth": t.secret, "x-lively-tenant": t.slug },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw Object.assign(new Error(`계정 서버 ${path} ${res.status}`), { status: res.status });
  return res.json();
}

/** 살아 있는 것 — 회상의 우리 키 해소(recall-v2-platform-key) · 회상 기록(recall-v2)이 쓴다. */
export const liveAiCredit: AiCredit = createAiCredit({
  tenant: currentTenant,
  inTenant: (t, fn) => withTenant(t, fn),
  target: pushRelayTarget,
  post: postCp,
  days: async () => (await import("../../v6/recall-v2-store.js")).aiCreditDays(AI_REPORT_DAYS),
  now: Date.now,
  schedule: (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); },
});
