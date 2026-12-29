// 휴대폰 푸시 — 계정 서버(CP)로 넘기는 자리 (#6197).
//
//  휴대폰의 주소(APNs·FCM 토큰)는 **계정**에 묶여 계정 서버에 있다(lvly-cloud app_installation). 한 사람이 워크스페이스
//  여럿에 속해도 휴대폰은 하나다 — 데스크톱 앱이 계정으로 모든 워크스페이스의 알림을 받는 것(#4054 · #5430)과 같은 모양이다.
//  그래서 게이트웨이는 «이 워크스페이스의 이 사람(계정)에게 이 알림 한 통» 만 계정 서버에 넘기고, 어느 휴대폰으로 · 애플인지 구글인지 ·
//  죽은 토큰을 치우는 일은 계정 서버가 한다. 애플·구글 자격도 계정 서버 한 곳에만 둔다.
//
//  ⚠ 매니지드 전용이다. 셀프호스트에는 계정 서버가 없다 — 여기 함수들은 그때 아무것도 하지 않는다(null · 빈 집합).
//  ⚠ 계정 서버 창구는 테넌트 인증(공유 비밀 + slug + 테넌트 번호)을 쓴다(lvly-cloud tenant-gate.ts). 계정 id 는 이 게이트웨이의 구성원 신원에서
//   뽑아 보내고, 계정 서버는 그 계정이 이 테넌트의 멤버인지 다시 확인한다(③) — 남의 계정으로 보낼 길이 없다.
import { logger } from "../log.js";
import { currentTenant } from "../org/tenant-context.js";
import type { PushAlert } from "../../kit/client-core/push.mjs";

/** 계정 서버가 «휴대폰이 묶인 계정» 목록을 돌려주는 창구 · 한 통을 보내는 창구(lvly-cloud tenant 창구). */
export const PUSH_ACCOUNTS_PATH = "/api/tenant/push/accounts";
export const PUSH_SEND_PATH = "/api/tenant/push/send";

/** 목록 기억 시간. 휴대폰에서 막 로그인한 사람은 이만큼 뒤부터 푸시를 받는다 — 그보다 길면 «앱 깔고 시험했는데 안 온다» 가 된다. */
export const PUSH_ACCOUNTS_TTL_MS = 60_000;
/** 목록을 못 받았을 때 다시 묻기까지(계정 서버가 죽어 있을 때 사건마다 두드리지 않게). */
export const PUSH_ACCOUNTS_RETRY_MS = 30_000;
/** 기억하는 워크스페이스 수 상한 — 중앙 게이트웨이는 워크스페이스 여럿을 서비스한다. */
export const PUSH_ACCOUNTS_CACHE_MAX = 2_000;
/** 한 통 보내기의 상한 시간 — 훅 보고 뒤에 비동기로 도는 일이라 사람을 기다리게 하지는 않지만, 매달려 쌓이지 않게. */
export const PUSH_SEND_TIMEOUT_MS = 8_000;

export interface PushRelayTarget { base: string; secret: string; slug: string }
/** 계정 서버로 푸시를 넘길 때는 게이트웨이에서 확인한 테넌트 번호를 함께 보낸다. */
export interface TenantPushTarget extends PushRelayTarget { tenantId: string }

/** 주소가 재사용되거나 이름이 바뀌어도 이전 목록이나 표시 이름을 물려받지 않는다. */
export const pushTenantKey = (id: string, slug: string): string => `${id}\u0000${slug}`;

/** 이 요청(테넌트 컨텍스트)이 계정 서버로 푸시를 넘길 수 있나 — 매니지드 · 공유 비밀 · 테넌트가 다 있어야 한다. 아니면 null. */
export async function pushRelayTarget(): Promise<TenantPushTarget | null> {
  const secret = (process.env.LIVELY_TENANT_HEADER_SECRET || "").trim();
  const tenant = currentTenant();
  if (!secret || !tenant?.id || !tenant.slug) return null;
  let base: string | null = null;
  try {
    const { hubOrigin } = await import("../capabilities/delivery/managed-cp.js");
    base = await hubOrigin();
  } catch { return null; }                                    // 노브가 깨졌다 — 푸시는 부수효과라 여기서 멈춘다
  return base ? { base, secret, slug: tenant.slug, tenantId: tenant.id } : null;
}

/** 계정 서버 창구 한 번 — 테넌트 인증 머리줄. 실패는 던진다(부르는 쪽이 삼킨다 — 푸시는 사람의 일을 막지 않는다). */
async function post<T>(t: TenantPushTarget, path: string, body: Record<string, unknown>, timeoutMs: number): Promise<T> {
  const res = await fetch(`${t.base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lively-tenant-auth": t.secret, "x-lively-tenant": t.slug, "x-lively-tenant-id": t.tenantId },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`계정 서버 ${path} ${res.status}`), { status: res.status, body: text.slice(0, 200) });
  return (text ? JSON.parse(text) : {}) as T;
}

interface AccountsEntry { accounts: Set<string>; at: number; ok: boolean }
const accountsCache = new Map<string, AccountsEntry>();

/**
 * 이 워크스페이스에서 휴대폰이 묶인 계정들(계정 서버 판정) — 기억한 값을 먼저 쓴다.
 *  휴대폰 없는 사람의 사건마다 계정 서버를 부르지 않으려는 거름망이다(훅 보고는 핫패스다).
 *  못 받으면 **비운 집합**을 잠깐 기억한다 — 알림 한 통보다 계정 서버를 두드리지 않는 쪽이 낫다(곧 다시 묻는다).
 */
export async function pushAccounts(t: TenantPushTarget, now: number = Date.now()): Promise<Set<string>> {
  const key = pushTenantKey(t.tenantId, t.slug);
  const hit = accountsCache.get(key);
  if (hit && now - hit.at < (hit.ok ? PUSH_ACCOUNTS_TTL_MS : PUSH_ACCOUNTS_RETRY_MS)) return hit.accounts;
  let entry: AccountsEntry;
  try {
    const r = await post<{ accounts?: unknown }>(t, PUSH_ACCOUNTS_PATH, {}, 5_000);
    const list = Array.isArray(r.accounts) ? r.accounts.filter((a): a is string => typeof a === "string" && /^[0-9a-f-]{36}$/i.test(a)) : [];
    entry = { accounts: new Set(list.map((a) => a.toLowerCase())), at: now, ok: true };
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 404) logger.warn({ err, slug: t.slug }, "푸시: 계정 서버 목록 실패(비치명 — 잠시 뒤 다시 묻는다)");
    // 잠깐의 장애 때만 목록을 한 번 더 쓴다. 웍스가 사라졌거나 권한이 없으면 즉시 비운다.
    const transient = !status || status >= 500 || status === 408 || status === 429;
    entry = { accounts: transient && hit?.ok ? hit.accounts : new Set(), at: now, ok: false };
  }
  if (!accountsCache.has(key) && accountsCache.size >= PUSH_ACCOUNTS_CACHE_MAX) accountsCache.delete(accountsCache.keys().next().value!);
  accountsCache.set(key, entry);
  return entry.accounts;
}

/** 시험용 — 기억을 비운다. */
export function resetPushAccountsCache(): void { accountsCache.clear(); }

export interface PushSendResult { ok: boolean; sent?: number; duplicate?: boolean; reason?: string }

/** 한 통을 계정 서버로 넘긴다. 실패는 기록만 하고 삼킨다. */
export async function sendPush(t: TenantPushTarget, accountId: string, alert: PushAlert): Promise<PushSendResult> {
  try {
    const r = await post<PushSendResult>(t, PUSH_SEND_PATH, { account_id: accountId, alert }, PUSH_SEND_TIMEOUT_MS);
    return { ok: r.ok !== false, sent: r.sent, duplicate: r.duplicate, reason: r.reason };
  } catch (err) {
    logger.warn({ err, slug: t.slug, key: alert.key }, "푸시: 계정 서버로 넘기지 못했다(비치명)");
    return { ok: false, reason: "relay_failed" };
  }
}
