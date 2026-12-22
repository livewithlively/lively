// 같은 금고 칸(owner·kind·scope_key)의 OAuth 갱신을 프로세스 사이에서 줄 세운다.
//
//  oauth-proxy-auth.ts 의 refreshOnce 는 한 프로세스 안의 동시 갱신만 묶는다. blue-green 전환 중에는 두 색 프로세스가 함께
//  요청을 받는 몇 초가 있고, 그때 두 색이 같은 만료 묶음을 읽어 같은 갱신 토큰을 각각 보내면 갱신 토큰을 회전시키는 상류가
//  두 번째를 재사용으로 보고 연결을 통째로 회수한다. 게이트웨이 프로세스를 여럿 띄우는 배포도 같다.
//  그래서 칸 단위 advisory lock 을 쥔 다음 금고를 다시 읽고, 다른 프로세스가 이미 갱신해 둔 값이 있으면 그것을 쓴다.
//  잠금을 시한 안에 못 얻거나 DB 가 잠금을 거부해도 다시 읽기 판정은 그대로 한다 — 다시 읽은 칸이 여전히 만료일 때만 갱신한다.
import type pg from "pg";
import type { OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { itemsPool, boundTenantId } from "../../db/client.js";
import { decodeTokenBlob, GATEWAY_FETCH_TIMEOUT_MS } from "./oauth-broker.js";
import { getMemberSecret, type MemberSecretResolved } from "./member-secret-store.js";
import { logger } from "../../log.js";

// 기다리는 쪽이 보유자보다 먼저 포기하면 옛 갱신 토큰을 다시 보낼 틈이 생긴다 — 보유자의 갱신 HTTP 상한에 저장 여유를 더한다.
export const REFRESH_PERSIST_MARGIN_MS = 5_000;
export const REFRESH_LOCK_WAIT_MS = GATEWAY_FETCH_TIMEOUT_MS + REFRESH_PERSIST_MARGIN_MS;
const REFRESH_LOCK_POLL_MS = 100;
// 잠금 보유자는 풀 연결 하나를 쥔 채 갱신 HTTP 를 기다리고, 그 안의 금고 읽기·저장은 같은 풀에서 연결을 또 꺼낸다.
//  보유자 수가 풀 크기(db/client.ts rawPool 의 max)에 닿으면 안쪽 쿼리가 풀을 기다려 전부 멈춘다 — 보유자 수를 풀보다 한참 작게 묶는다.
export const MAX_HELD_SLOT_LOCKS = 4;
let heldSlotLocks = 0;

export type SlotRelease = () => Promise<void>;

export interface SlotLockDeps {
  /** 잠금을 얻으면 풀기 함수, 시한을 넘기면 null. */
  acquire?: (key: string, waitMs: number) => Promise<SlotRelease | null>;
  reread?: (owner: string, kind: string, scopeKey: string) => Promise<MemberSecretResolved | null>;
  waitMs?: number;
}

// 테넌트는 풀이 이 칸을 읽고 쓸 때 거는 값(boundTenantId)으로 정한다. currentTenant() 는 같은 칸을 프로세스마다 다른 키로 만든다 —
//  매니지드 게이트웨이는 요청 문맥으로 돌지만 수집 자식은 문맥 없이 고정 바인딩(connectorChildEnv 의 LIVELY_TENANT_ID)으로 돌고,
//  등록부의 primary 는 요청엔 문맥이 없고 정비엔 있다. 키가 갈리면 두 쪽이 서로를 기다리지 않고 같은 갱신 토큰을 각자 보낸다.
export function slotLockKey(slot: { owner: string; kind: string; scope_key: string }, tenantId: string | null | undefined = boundTenantId()): string {
  return JSON.stringify(["oauth-refresh", tenantId ?? "-", slot.owner, slot.kind, slot.scope_key]); // NUL 구분자는 PG text 인자로 못 넘긴다(22021)
}

/**
 * 세션 advisory lock 을 try 로 잡는다. 기다리는 동안 풀 연결을 쥐지 않는다 — 잠금을 쥔 쪽이 갱신 결과를 금고에 쓸 연결이
 *  있어야 하기 때문이다(org/store/apps.ts withAppInstallLock 과 같은 이유, #4638).
 */
export async function acquireSlotLock(key: string, waitMs: number): Promise<SlotRelease | null> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (heldSlotLocks < MAX_HELD_SLOT_LOCKS) {
      heldSlotLocks++;
      let c: pg.PoolClient;
      try { c = await itemsPool.connect(); } catch (err) { heldSlotLocks--; throw err; }
      let got = false;
      try {
        const r = await c.query("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok", [key]);
        got = r.rows[0]?.ok === true;
      } catch (err) { c.release(true); heldSlotLocks--; throw err; }
      if (got) {
        const held = c;
        return async () => {
          // 풀지 못한 연결은 버린다 — 잠금을 쥔 채 풀에 돌아가면 그 연결이 살아 있는 동안 칸이 묶인다.
          let unlocked = false;
          try { await held.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [key]); unlocked = true; } catch { /* 아래에서 연결째 버린다 */ }
          held.release(!unlocked);
          heldSlotLocks--;
        };
      }
      c.release();
      heldSlotLocks--;
    }
    if (Date.now() >= deadline) return null;
    await new Promise((ok) => setTimeout(ok, REFRESH_LOCK_POLL_MS));
  }
}

function dbConfigured(): boolean { return (process.env.ITEMS_DATABASE_URL ?? "").trim() !== ""; }

/** 금고의 지금 값. 읽을 수 없거나 묶음이 아니면 호출자가 든 값을 그대로 쓴다(종전 동작). */
async function latestSlot(
  resolved: MemberSecretResolved, tokens: OAuthTokens, reread: NonNullable<SlotLockDeps["reread"]>,
): Promise<{ resolved: MemberSecretResolved; tokens: OAuthTokens }> {
  try {
    const row = await reread(resolved.owner, resolved.kind, resolved.scope_key);
    const stored = row?.secret ? decodeTokenBlob(row.secret) : null;
    if (row && stored) return { resolved: row, tokens: stored };
  } catch (err) {
    logger.warn({ err, kind: resolved.kind }, "OAuth 갱신 전 금고 다시 읽기 실패 — 들고 있던 묶음으로 갱신한다");
  }
  return { resolved, tokens };
}

/**
 * 칸 잠금 아래에서 갱신한다. 잠금을 얻든 못 얻든 금고를 다시 읽어, 다시 읽은 칸이 아직 만료일 때만 `refresh` 를 부른다.
 *  다른 프로세스가 갱신 토큰을 회전시켜 뒀으면 그 새 묶음으로 갱신한다 — 들고 온 옛 갱신 토큰은 다시 보내지 않는다.
 */
export async function refreshUnderSlotLock(
  resolved: MemberSecretResolved,
  tokens: OAuthTokens,
  isExpired: (meta: Record<string, unknown> | undefined) => boolean,
  refresh: (resolved: MemberSecretResolved, tokens: OAuthTokens) => Promise<OAuthTokens>,
  deps: SlotLockDeps = {},
): Promise<OAuthTokens> {
  if (!deps.acquire && !deps.reread && !dbConfigured()) return refresh(resolved, tokens);
  const key = slotLockKey(resolved);
  let release: SlotRelease | null = null;
  try {
    release = await (deps.acquire ?? acquireSlotLock)(key, deps.waitMs ?? REFRESH_LOCK_WAIT_MS);
    if (!release) logger.warn({ kind: resolved.kind }, "OAuth 갱신 칸 잠금 대기 시한 초과 — 금고를 다시 읽어 판정한다");
  } catch (err) {
    logger.warn({ err, kind: resolved.kind }, "OAuth 갱신 칸 잠금 실패 — 금고를 다시 읽어 판정한다");
  }
  try {
    const latest = await latestSlot(resolved, tokens, deps.reread ?? getMemberSecret);
    return isExpired(latest.resolved.meta) ? await refresh(latest.resolved, latest.tokens) : latest.tokens;
  } finally {
    await release?.();
  }
}
