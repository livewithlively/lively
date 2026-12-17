// 자동 소환 v2 «우리 키»(#6183, 2026-12-14 상민) — 매니지드에서 워크스페이스가 자격을 등록하지 않았으면 운영 워크스페이스(라이블리 자신)의
//  자격으로 대신 낸다. «매니지드에선 디폴트로 키 등록 안 해도 우리 키로 가게». 칸 둘에 같은 규칙이다:
//   · 결정모델 키(openrouter_api_key) — 요청 시점에 고르는 결정모델.
//   · 읽는 모델 API 키(anthropic_api_key) — 결정모델이 늦거나 실패했을 때 고르는 Haiku.
//
//  어디서 꺼내나 — 운영 워크스페이스의 자격 금고(조직 통합 · owner=gateway)를 게이트웨이 안에서 그 워크스페이스 문맥으로 읽는다.
//   값은 게이트웨이 밖으로 안 나간다(공급자 요청의 인증 머리에만 실린다). 게이트웨이는 이미 모든 워크스페이스의 금고를 푸는 키를 쥐고 있어
//   신뢰 경계가 넓어지지 않는다. 운영 워크스페이스의 관리자가 키를 바꾸거나 지우면 모든 워크스페이스의 «우리 키» 가 함께 바뀐다(1분 안에).
//  운영 워크스페이스의 테넌트 id — 매니지드의 테넌트 id 는 관리 평면(CP)이 요청 머리로 준다. 박스 설정(cp.env)에 따로 적지 않고,
//   운영 워크스페이스로 들어온 인증된 요청에서 익힌다(tenant-context noteSeenTenant — tenant-middleware 가 적는다). 게이트웨이가 다시 뜬 뒤
//   운영 워크스페이스의 요청이 한 번 오기 전까지는 우리 키가 없다(그동안은 키 없음 갈래). LIVELY_PLATFORM_KEY_TENANT_ID 를 주면 그 값을 쓴다.
//  얼마나 — 칸마다 · 워크스페이스마다 하루(UTC) 상한(기본 1,500회). 넘으면 키 없음으로 간다. 상한은 게이트웨이 프로세스 기억이다
//   (다시 뜨면 0 부터) — 안전판이지 청구 장부가 아니다. 우리가 낸 몫은 회수 기록의 reader_usage(key=platform)로 센다.
//  AI 크레딧(#6493) — 우리 키 한 번은 그 워크스페이스의 AI 크레딧으로 센다(회상 기록 ai_credits). 계정 서버가 «막음» 이라 하면
//   (주간 크레딧을 다 씀 · capabilities/delivery/ai-credit.ts) 여기서 우리 키를 내주지 않는다 — 우리 키를 쓰는 길(회상 · 나란히 기록 · 판정)이
//   모두 이 한 곳을 지나므로 빠지는 길이 없다. 워크스페이스가 등록한 키는 막지 않는다(그 워크스페이스가 낸다).
//  셀프호스트 · 구축형에는 이 길이 없다(운영 워크스페이스를 아예 읽지 않는다).
import { managedMode } from "../org/tenancy/state.js";
import { currentTenant, seenTenantBySlug, withTenant, type TenantContext } from "../org/tenant-context.js";

/** 운영 워크스페이스 slug 기본값 — 매니지드의 라이블리 자신. LIVELY_PLATFORM_KEY_WORKSPACE 로 바꾸고, off · none 이면 우리 키를 끈다. */
export const PLATFORM_KEY_WORKSPACE_DEFAULT = "lively-46e3";
export const PLATFORM_DAILY_CAP_DEFAULT = 1_500;

/** 운영 워크스페이스 slug — 끔(off · none)이면 null. 빈 값은 기본값이다. */
export function platformKeyWorkspace(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = String(env.LIVELY_PLATFORM_KEY_WORKSPACE ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "none") return null;
  return raw || PLATFORM_KEY_WORKSPACE_DEFAULT;
}

/** 칸마다 · 워크스페이스마다 하루 상한 — 0 이상의 정수. 못 읽으면 기본값. */
export function platformDailyCap(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env.LIVELY_PLATFORM_KEY_DAILY_CAP ?? "").trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : PLATFORM_DAILY_CAP_DEFAULT;
}

// ── 운영 워크스페이스의 테넌트 id ───────────────────────────────────────────
/**
 * 운영 워크스페이스의 테넌트 — 설정한 id(LIVELY_PLATFORM_KEY_TENANT_ID)가 있으면 그것, 없으면 그 slug 로 들어온 인증된 요청에서
 *  본 id(tenant-context seenTenantBySlug — tenant-middleware 가 적는다). 모르면 null.
 */
export function platformTenant(env: NodeJS.ProcessEnv = process.env, seenBySlug: (slug: string) => TenantContext | null = seenTenantBySlug): TenantContext | null {
  const op = platformKeyWorkspace(env);
  if (!op) return null;
  const id = String(env.LIVELY_PLATFORM_KEY_TENANT_ID ?? "").trim();
  if (id) return { id, slug: op };
  return seenBySlug(op);
}

// ── 하루 상한(칸 · 워크스페이스별 · UTC 날짜) ────────────────────────────────
const used = new Map<string, { day: string; n: number }>();
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** 우리 키 한 번을 쓴다 — 오늘 이 칸 · 워크스페이스가 상한 안이면 true(그리고 센다). 상한 N 이면 N 번째까지 true. */
export function takePlatformQuota(kind: string, workspace: string, cap: number, nowMs: number = Date.now()): boolean {
  const day = dayOf(nowMs);
  const k = `${kind}\u0000${workspace}`;
  const u = used.get(k);
  const n = u && u.day === day ? u.n : 0;
  if (n >= cap) return false;
  used.set(k, { day, n: n + 1 });
  //  날이 지난 칸은 치운다(칸 × 워크스페이스 수만큼만 남는다).
  if (used.size > 10_000) for (const [key, v] of used) if (v.day !== day) used.delete(key);
  return true;
}

/** 오늘 쓴 횟수(상태 화면용). */
export function platformQuotaUsed(kind: string, workspace: string, nowMs: number = Date.now()): number {
  const u = used.get(`${kind}\u0000${workspace}`);
  return u && u.day === dayOf(nowMs) ? u.n : 0;
}

/** 시험 — 기억을 비운다. */
export function resetPlatformKeyState(): void { used.clear(); opCache.clear(); }

// ── 고르기 ────────────────────────────────────────────────────────────────
export type KeySource = "workspace" | "platform";
export interface GatewaySecret { secret: string; meta: Record<string, unknown> }
export interface ResolvedKey { key: string; source: KeySource; meta: Record<string, unknown> }

export interface PlatformKeyDeps {
  managed: boolean;
  /** 지금 요청의 워크스페이스(매니지드) — 없으면 null. */
  current: TenantContext | null;
  /** 운영 워크스페이스 — 모르면(아직 못 익힘 · 끔) null. */
  operator: TenantContext | null;
  /** 지금 워크스페이스의 그 칸. */
  workspaceSecret: () => Promise<GatewaySecret | null>;
  /** 운영 워크스페이스의 그 칸 — 던져도 된다(없음으로 본다). */
  operatorSecret: (op: TenantContext) => Promise<GatewaySecret | null>;
  cap: number;
  nowMs?: number;
  /** #6493 — 이 워크스페이스가 지금 라이블리 AI 를 써도 되나(AI 크레딧). 안 주면 된다. 던지면 된다로 본다(못 물으면 연다). */
  aiAllowed?: () => Promise<boolean>;
}

const clean = (s: GatewaySecret | null | undefined): GatewaySecret | null => {
  const v = String(s?.secret ?? "").trim();
  return v ? { secret: v, meta: s?.meta && typeof s.meta === "object" ? s.meta : {} } : null;
};

/**
 * 한 칸의 자격 — 워크스페이스 것 → (매니지드만) 우리 것. 없으면 null.
 *  kind = 상한을 따로 세는 칸 이름. peek = 상태 화면이 «있나» 만 본다(상한을 세지 않는다).
 */
export async function resolvePlatformKey(kind: string, d: PlatformKeyDeps, o: { peek?: boolean } = {}): Promise<ResolvedKey | null> {
  const ws = clean(await d.workspaceSecret().catch(() => null));
  if (ws) return { key: ws.secret, source: "workspace", meta: ws.meta };
  if (!d.managed || !d.operator) return null;
  //  운영 워크스페이스 자신에 없으면 없음이다(자기 금고를 다시 읽어도 같다).
  if (d.current && (d.current.id === d.operator.id || d.current.slug === d.operator.slug)) return null;
  const op = clean(await d.operatorSecret(d.operator).catch(() => null));
  if (!op) return null;
  //  AI 크레딧을 다 쓴 워크스페이스 — 상태 화면(peek)은 «있나» 만 보므로 묻지 않는다. 하루 상한은 세기 전에 거른다(못 쓴 몫을 세지 않게).
  if (!o.peek && d.aiAllowed && !(await d.aiAllowed().catch(() => true))) return null;
  if (!o.peek && !takePlatformQuota(kind, d.current?.id ?? d.current?.slug ?? "primary", d.cap, d.nowMs)) return null;
  return { key: op.secret, source: "platform", meta: op.meta };
}

// ── 살아 있는 의존 ──────────────────────────────────────────────────────────
//  운영 워크스페이스의 자격은 칸마다 1분 기억한다(요청마다 남의 금고를 다시 풀지 않게).
const opCache = new Map<string, { v: GatewaySecret | null; at: number }>();
const OP_CACHE_MS = 60_000;

async function readGatewaySecret(kind: string): Promise<GatewaySecret | null> {
  const { getMemberSecret, GATEWAY_OWNER } = await import("../org/credentials/member-secret-store.js");
  const s = await getMemberSecret(GATEWAY_OWNER, kind, "").catch(() => null);
  return clean(s ? { secret: String(s.secret ?? ""), meta: (s.meta ?? {}) as Record<string, unknown> } : null);
}

async function liveOperatorSecret(op: TenantContext, kind: string): Promise<GatewaySecret | null> {
  const k = `${op.id}\u0000${kind}`;
  const hit = opCache.get(k);
  if (hit && Date.now() - hit.at < OP_CACHE_MS) return hit.v;
  const v = await withTenant({ id: op.id, slug: op.slug }, () => readGatewaySecret(kind));
  opCache.set(k, { v, at: Date.now() });
  return v;
}

/** 지금 요청의 그 칸 — 워크스페이스 → (매니지드만) 우리 것. */
export async function livePlatformKey(kind: string, o: { peek?: boolean } = {}): Promise<ResolvedKey | null> {
  return resolvePlatformKey(kind, {
    managed: managedMode(), current: currentTenant(), operator: platformTenant(),
    workspaceSecret: () => readGatewaySecret(kind), operatorSecret: (op) => liveOperatorSecret(op, kind), cap: platformDailyCap(),
    aiAllowed: async () => !(await (await import("../capabilities/delivery/ai-credit.js")).liveAiCredit.check()).blocked,
  }, o);
}
