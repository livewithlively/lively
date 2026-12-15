// 자동 소환 결정모델 예산(#6183, 2026-12-15 상민 «오픈라우터 한도 바닥나기 전에 슬랙 모니터링 채널에 알림») —
//  결정모델은 OpenRouter 선불 크레딧으로 돈다. 바닥나는 길이 둘이다: 계정 잔액이 0 이 되거나, 키에 건 월 한도에 닿는다.
//  어느 쪽이든 그 뒤로 모든 워크스페이스(«우리 키» 를 쓰는 곳 포함)의 자동 소환이 결정모델 대신 느린 두 단계(Haiku)로 넘어간다.
//  그래서 키를 가진 게이트웨이가 OpenRouter 를 읽고 «바닥나기 전» 인지까지 판정한다(문턱은 여기 한 곳).
//  관리 평면(CP)은 운영 워크스페이스의 이 판정을 읽어 모니터링 채널에 알린다(lvly-cloud control/src/recallbudget.ts) — 문장만 만든다.
//
//  · 키 상태 GET /api/v1/key — 일반 키로 읽힌다: 이달 사용(usage_monthly) · 키 한도(limit) · 남은 한도(limit_remaining) · 리셋 주기(limit_reset).
//  · 잔액 GET /api/v1/credits — 문서상 관리 키(또는 계정 소유자 키)가 있어야 한다(일반 키는 403). 그래서 자격 «OpenRouter 관리 키»
//    (openrouter_management_key, owner=gateway)가 있으면 잔액만 그 키로 읽는다. 못 읽으면 잔액은 판정에서 빠지고 blind 에 «balance» 가 실린다
//    — «ok» 가 «잔액은 못 봤다» 를 숨기지 않게(CP 가 blind 를 따로 알린다).
//  · «우리 키»(매니지드 운영 워크스페이스의 키)를 빌려 쓰는 워크스페이스에는 숫자를 보이지 않는다 — 그 키의 예산은 운영자가 본다(none).
//  · 키 값은 어떤 출력 · 오류에도 싣지 않는다(오류는 HTTP 상태 · «시간 초과» · «연결 실패» 만).
import { currentTenant } from "../org/tenant-context.js";

/** 문턱 — 잔액 · 남은 한도가 이 아래면 알린다. 날수는 «지금 쓰는 속도로 며칠 남았나». */
export const BUDGET_TH = Object.freeze({ emptyUsd: 1, lowUsd: 5, lowDays: 7 });
export type BudgetThresholds = typeof BUDGET_TH;
/** 같은 워크스페이스의 판정을 이만큼 기억한다 — CP(15분) · 상태 화면이 OpenRouter 를 매번 부르지 않게. */
export const BUDGET_CACHE_MS = 10 * 60_000;
const FETCH_MS = 5_000;
const DAY_MS = 86_400_000;

export interface OpenRouterKeyState {
  label: string | null; usage: number | null; usage_daily: number | null; usage_weekly: number | null; usage_monthly: number | null;
  limit: number | null; limit_remaining: number | null; limit_reset: string | null;
}
/** OpenRouter 에서 읽은 그대로(판정 전). key_status = 키 상태를 못 읽었을 때의 HTTP 상태(연결 실패 · 시간 초과면 null). */
export interface DecisionBudgetRaw {
  checked_at: string;
  key: OpenRouterKeyState | null; key_error: string | null; key_status: number | null;
  balance: number | null; balance_error: string | null;
  /** 잔액을 어느 키로 읽었나(읽었든 못 읽었든) — management = 관리 키 · key = 결정모델 키. */
  balance_source: "management" | "key";
}
/** 보지 못한 것 — balance = 잔액을 못 읽었다 · key = 키 상태를 못 읽었다(401 은 «거절» 이라 여기 아니다). */
export type BudgetBlind = "balance" | "key";
export type BudgetLevel = "ok" | "low" | "empty" | "unknown" | "none";
export interface BudgetReason { what: "balance" | "limit" | "key"; level: "low" | "empty"; usd: number | null; days: number | null }
export interface DecisionBudget {
  level: BudgetLevel;
  checked_at: string | null;
  /** 계정 잔액(USD) — 못 읽으면 null. */
  balance: number | null;
  limit: number | null; limit_remaining: number | null; limit_reset: string | null; label: string | null;
  usage_monthly: number | null; usage_daily: number | null;
  /** 하루 쓰는 양(USD) — 이달 사용 ÷ 이달 지난 날수(최소 1일). */
  burn_per_day: number | null;
  days_left_balance: number | null; days_left_limit: number | null;
  /** 키 한도가 다시 차기까지 남은 날 — 리셋이 없으면 null. */
  days_to_reset: number | null;
  reasons: BudgetReason[];
  /** 보지 못한 것 — 비어 있어야 level 이 온전한 판정이다. */
  blind: BudgetBlind[];
  balance_source: "management" | "key" | null;
  notes: string[];
  key_source?: "workspace" | "platform" | null;
}

const numOr = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strOr = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const r4 = (v: number | null) => (v == null ? null : Math.round(v * 1e4) / 1e4);
const r1 = (v: number | null) => (v == null ? null : Math.round(v * 10) / 10);

/**
 * 키 이름 — OpenRouter 는 label 칸에 이름 대신 가린 키(«sk-or-v1-f47...b3e»)를 준다(2026-12-15 실측). 키 조각이 어디에도 실리지 않게
 *  끝자리만 남긴다(«…b3e» — OpenRouter 키 목록이 이름 옆에 보이는 그 끝자리). 사람이 붙인 이름이면 그대로.
 */
export function keyLabel(v: unknown): string | null {
  const s = strOr(v);
  if (!s) return null;
  if (!/^sk-/i.test(s)) return s;
  const tail = /\.{2,}([A-Za-z0-9]{2,8})$/.exec(s)?.[1];
  return tail ? `…${tail}` : null;
}

/** 요청 주소의 바탕 — LIVELY_OPENROUTER_BASE_URL(시험 · 사설 중계)이 있으면 그것(결정모델 호출과 같은 규칙). */
function openRouterBase(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.LIVELY_OPENROUTER_BASE_URL ?? "").trim().replace(/\/+$/, "") || "https://openrouter.ai/api";
}

type Got = { ok: true; data: Record<string, unknown> } | { ok: false; status: number | null; error: string };
async function getData(url: string, key: string, f: typeof fetch, timeoutMs: number): Promise<Got> {
  try {
    const res = await f(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    const j = await res.json().catch(() => null) as { data?: unknown } | null;
    const data = j && typeof j === "object" && j.data && typeof j.data === "object" ? j.data as Record<string, unknown> : null;
    return data ? { ok: true, data } : { ok: false, status: res.status, error: "응답 꼴이 다르다" };
  } catch (e) {
    const n = (e as Error)?.name;
    return { ok: false, status: null, error: n === "TimeoutError" || n === "AbortError" ? "시간 초과" : "연결 실패" };
  }
}

/** OpenRouter 에서 키 상태와 잔액을 읽는다(둘을 함께). 잔액은 관리 키가 있으면 그 키로. 던지지 않는다. */
export async function fetchDecisionBudget(
  key: string, o: { mgmtKey?: string | null; fetchImpl?: typeof fetch; timeoutMs?: number; nowMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<DecisionBudgetRaw> {
  const f = o.fetchImpl ?? fetch, t = o.timeoutMs ?? FETCH_MS, base = openRouterBase(o.env);
  const mgmt = String(o.mgmtKey ?? "").trim();
  const [k, c] = await Promise.all([getData(`${base}/v1/key`, key, f, t), getData(`${base}/v1/credits`, mgmt || key, f, t)]);
  const keyState: OpenRouterKeyState | null = k.ok ? {
    label: keyLabel(k.data.label), usage: numOr(k.data.usage), usage_daily: numOr(k.data.usage_daily), usage_weekly: numOr(k.data.usage_weekly),
    usage_monthly: numOr(k.data.usage_monthly),
    limit: numOr(k.data.limit), limit_remaining: numOr(k.data.limit_remaining), limit_reset: strOr(k.data.limit_reset),
  } : null;
  let balance: number | null = null, balanceError: string | null = null;
  if (c.ok) {
    const total = numOr(c.data.total_credits), used = numOr(c.data.total_usage);
    if (total != null && used != null) balance = total - used; else balanceError = "응답 꼴이 다르다";
  } else balanceError = c.error;
  return {
    checked_at: new Date(o.nowMs ?? Date.now()).toISOString(),
    key: keyState, key_error: k.ok ? null : k.error, key_status: k.ok ? null : k.status,
    balance, balance_error: balanceError, balance_source: mgmt ? "management" : "key",
  };
}

/** 키 한도가 다시 차는 때까지 남은 날 — daily · weekly(월요일 시작) · monthly(UTC). 그 밖은 null(리셋 없음). */
export function daysToReset(reset: string | null, nowMs: number): number | null {
  const d = new Date(nowMs);
  let next: number;
  if (reset === "daily") next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  else if (reset === "weekly") next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + (((8 - d.getUTCDay()) % 7) || 7));
  else if (reset === "monthly") next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  else return null;
  return (next - nowMs) / DAY_MS;
}

/**
 * 하루 쓰는 양(순수) — 이달 평균 · 이번 주(월요일 시작, UTC) 평균 · 오늘 쓴 양 가운데 큰 것. 이달 평균만 쓰면 달 중간에 만든 키나
 *  달 초에 크게 낮게 잡힌다(2026-12-15 실측: 어제 만든 키가 이달 평균 하루 $0.047 · 실제 약 $0.5 — «212일 남음»). 경고는 일찍 오는 쪽이 낫다.
 *  나누는 날수는 각 창에서 최소 1일이고, 오늘 쓴 양은 늘려 잡지 않는다(이른 시각의 부풀림을 막는다). 다 없으면 null.
 */
export function burnPerDay(key: Pick<OpenRouterKeyState, "usage_daily" | "usage_weekly" | "usage_monthly"> | null, nowMs: number): number | null {
  if (!key) return null;
  const d = new Date(nowMs);
  const monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const weekStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const avg = (usd: number | null, since: number) => (usd == null ? null : Math.max(0, usd) / Math.max(1, (nowMs - since) / DAY_MS));
  const xs = [avg(key.usage_monthly, monthStart), avg(key.usage_weekly, weekStart), key.usage_daily == null ? null : Math.max(0, key.usage_daily)]
    .filter((x): x is number => x != null);
  return xs.length ? Math.max(...xs) : null;
}

/** 판정(순수) — 무엇이 얼마 남았나 · 지금 속도로 며칠인가 · 알릴 만한가. raw 가 없으면 unknown. */
export function judgeDecisionBudget(raw: DecisionBudgetRaw | null, nowMs: number, th: BudgetThresholds = BUDGET_TH): DecisionBudget {
  const base: DecisionBudget = {
    level: "unknown", checked_at: raw?.checked_at ?? null, balance: null, limit: null, limit_remaining: null, limit_reset: null, label: null,
    usage_monthly: null, usage_daily: null, burn_per_day: null, days_left_balance: null, days_left_limit: null, days_to_reset: null, reasons: [],
    blind: ["balance", "key"], balance_source: raw?.balance_source ?? null, notes: [],
  };
  if (!raw) return { ...base, notes: ["예산을 읽지 못했다"] };
  const key = raw.key;
  const usageMonthly = key?.usage_monthly ?? null;
  const burn = burnPerDay(key, nowMs);
  const daysLeft = (usd: number | null) => (usd != null && burn != null && burn > 0 ? Math.max(0, usd) / burn : null);
  const reasons: BudgetReason[] = [], notes: string[] = [];

  //  키가 거절된다(401) — 결정모델 호출도 같은 키라 이미 멈춘 것이다.
  if (!key && raw.key_status === 401) reasons.push({ what: "key", level: "empty", usd: null, days: null });
  if (!key) notes.push(`키 상태를 못 읽었다(${raw.key_error ?? "모름"})`);

  const balance = raw.balance;
  const dBal = daysLeft(balance);
  if (balance != null) {
    if (balance <= th.emptyUsd) reasons.push({ what: "balance", level: "empty", usd: balance, days: dBal });
    else if (balance < th.lowUsd || (dBal != null && dBal < th.lowDays)) reasons.push({ what: "balance", level: "low", usd: balance, days: dBal });
  } else notes.push(`잔액을 못 읽었다(${raw.balance_error ?? "모름"})`
    + (raw.balance_source === "key" ? " — OpenRouter 잔액은 관리 키가 있어야 읽힌다(자격 «OpenRouter 관리 키» · openrouter_management_key)" : ""));

  const toReset = daysToReset(key?.limit_reset ?? null, nowMs);
  const rem = key?.limit != null ? key.limit_remaining : null;
  const dLim = daysLeft(rem);
  if (rem != null) {
    //  리셋이 바닥보다 먼저 오면 날수로는 알리지 않는다(그때 다시 찬다).
    const beforeReset = toReset == null || (dLim != null && dLim < toReset);
    if (rem <= th.emptyUsd) reasons.push({ what: "limit", level: "empty", usd: rem, days: dLim });
    else if (rem < th.lowUsd || (dLim != null && dLim < th.lowDays && beforeReset)) reasons.push({ what: "limit", level: "low", usd: rem, days: dLim });
  }

  const level: BudgetLevel = reasons.some((x) => x.level === "empty") ? "empty"
    : reasons.some((x) => x.level === "low") ? "low"
    : !key ? "unknown" : "ok";
  const blind: BudgetBlind[] = [];
  if (balance == null) blind.push("balance");
  if (!key && raw.key_status !== 401) blind.push("key");
  return {
    ...base, level, blind, balance: r4(balance), limit: r4(key?.limit ?? null), limit_remaining: r4(key?.limit_remaining ?? null),
    limit_reset: key?.limit_reset ?? null, label: key?.label ?? null, usage_monthly: r4(usageMonthly), usage_daily: r4(key?.usage_daily ?? null),
    burn_per_day: r4(burn), days_left_balance: r1(dBal), days_left_limit: r1(dLim), days_to_reset: r1(toReset),
    reasons: reasons.map((x) => ({ ...x, usd: r4(x.usd), days: r1(x.days) })), notes,
  };
}

/** 결정모델 키가 없거나 «우리 키» 를 빌려 쓰는 곳 — 볼 예산이 없다(blind 도 비운다 — 볼 것이 없는 것이지 못 본 것이 아니다). */
function noneBudget(source: "workspace" | "platform" | null, note: string): DecisionBudget {
  return { ...judgeDecisionBudget(null, Date.now()), level: "none", blind: [], balance_source: null, notes: [note], key_source: source };
}

/** 잔액만 읽는 관리 키의 자격 종류(owner=gateway · 관리탭 ▸ 자격 «OpenRouter 관리 키»). */
export const MANAGEMENT_KEY_KIND = "openrouter_management_key";

// ── 살아 있는 의존 ──────────────────────────────────────────────────────────
interface LiveKey { key: string; source: "workspace" | "platform" }
export interface BudgetDeps {
  /** 지금 워크스페이스의 결정모델 키(peek — «우리 키» 하루 상한을 세지 않는다). */
  resolveKey?: () => Promise<LiveKey | null>;
  /** 지금 워크스페이스의 관리 키(잔액 전용) — 없으면 null. */
  resolveMgmtKey?: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}
const cache = new Map<string, { at: number; v: DecisionBudget }>();
/** 같은 워크스페이스로 동시에 온 읽기는 OpenRouter 를 한 번만 부른다. */
const inflight = new Map<string, Promise<DecisionBudget>>();

/** 시험 — 기억을 비운다. */
export function resetDecisionBudgetCache(): void { cache.clear(); inflight.clear(); }

async function liveMgmtKey(): Promise<string | null> {
  const { getMemberSecret, GATEWAY_OWNER } = await import("../org/credentials/member-secret-store.js");
  const s = await getMemberSecret(GATEWAY_OWNER, MANAGEMENT_KEY_KIND, "").catch(() => null);
  const v = String(s?.secret ?? "").trim();
  return v || null;
}

/**
 * 지금 워크스페이스의 결정모델 예산 — 10분 기억한다(fresh 면 다시 읽는다). 키가 없거나 «우리 키» 면 OpenRouter 를 부르지 않고 none.
 *  maxWaitMs — 그 안에 못 읽으면 읽기는 뒤에서 마저 하고(다음 호출이 받는다) 직전 판정을, 없으면 unknown(«확인 중»)을 준다.
 *   상태 화면(org_recall_v2)이 OpenRouter 를 기다리지 않게 한다. CP 가 부르는 REST 는 기다린다.
 */
export async function liveDecisionBudget(o: { fresh?: boolean; maxWaitMs?: number } & BudgetDeps = {}): Promise<DecisionBudget> {
  const now = o.nowMs ?? Date.now();
  const t = currentTenant();
  const ck = t?.id ?? t?.slug ?? "primary";
  const hit = cache.get(ck);
  if (!o.fresh && hit && now - hit.at < BUDGET_CACHE_MS) return hit.v;
  let p = inflight.get(ck);
  if (!p) {
    p = readBudget(o, now).then((v) => { if (v.level !== "none") cache.set(ck, { at: now, v }); return v; })
      .finally(() => inflight.delete(ck));
    inflight.set(ck, p);
  }
  if (o.maxWaitMs == null) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((r) => { timer = setTimeout(() => r("late"), o.maxWaitMs); });
  const r = await Promise.race([p, late]);
  if (timer) clearTimeout(timer);
  if (r !== "late") return r;
  return hit?.v ?? { ...judgeDecisionBudget(null, now), notes: ["확인 중 — 잠시 뒤 다시 보면 나온다"] };
}

async function readBudget(o: BudgetDeps, now: number): Promise<DecisionBudget> {
  const resolve = o.resolveKey ?? (async () => {
    const [{ livePlatformKey }, { DECISION_KEY_KIND }] = await Promise.all([import("./recall-v2-platform-key.js"), import("./recall-v2-reader.js")]);
    const k = await livePlatformKey(DECISION_KEY_KIND, { peek: true });
    return k ? { key: k.key, source: k.source } : null;
  });
  const k = await resolve().catch(() => null);
  if (!k) return noneBudget(null, "결정모델 키(openrouter_api_key)가 없다");
  if (k.source === "platform") return noneBudget("platform", "매니지드 «우리 키» 로 낸다 — 그 키의 예산은 운영자가 본다");
  const mgmtKey = await (o.resolveMgmtKey ?? liveMgmtKey)().catch(() => null);
  const raw = await fetchDecisionBudget(k.key, { mgmtKey, fetchImpl: o.fetchImpl, nowMs: now });
  return { ...judgeDecisionBudget(raw, now), key_source: k.source };
}
