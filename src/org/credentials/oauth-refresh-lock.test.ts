// 칸 잠금 아래 OAuth 갱신의 판정 표. 실제 잠금·두 프로세스는 oauth-refresh-lock.pg-test.mjs 가 본다.
//  회귀 대상: 다른 프로세스가 이미 회전시킨 칸에 옛 갱신 토큰을 다시 보내는 것 — 갱신 토큰을 회전시키는 상류는 연결을 회수한다.
import assert from "node:assert/strict";
import type { OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { refreshUnderSlotLock, slotLockKey, type SlotLockDeps } from "./oauth-refresh-lock.js";
import type { MemberSecretResolved } from "./member-secret-store.js";
import { clearTenantResolver, installTenantResolver } from "../../db/client.js";
import { installTenantBinding } from "../../db/tenant-binding-boot.js";
import { SINGLE_TENANT_ID } from "../../db/tenant-column.js";
import { withTenant } from "../tenant-context.js";

let pass = 0;
const ta = async (name: string, fn: () => Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

const NOW = 1_770_000_000;
const isExpired = (meta: Record<string, unknown> | undefined): boolean => typeof meta?.expires_at === "number" && (meta.expires_at as number) <= NOW;
const slot = (t: Partial<OAuthTokens>, expiresAt: number): MemberSecretResolved =>
  ({ owner: "member:m1", kind: "rotating_oauth", scope_key: "api", secret: JSON.stringify(t), meta: { expires_at: expiresAt, label: "a@x" } });
const OLD = { access_token: "AT-1", refresh_token: "RT-1" } as OAuthTokens;
const stale = slot(OLD, NOW - 10);

function harness(opts: { acquired?: boolean; acquireThrows?: boolean; stored?: MemberSecretResolved | null; rereadThrows?: boolean; refreshThrows?: boolean }) {
  const events: string[] = [];
  const refreshed: Array<{ resolved: MemberSecretResolved; tokens: OAuthTokens }> = [];
  const deps: SlotLockDeps = {
    acquire: async (key, waitMs) => {
      events.push(`acquire:${waitMs}`);
      if (opts.acquireThrows) throw new Error("db down");
      return opts.acquired === false ? null : async () => { events.push(`release:${key === slotLockKey(stale, null) ? "same" : "other"}`); };
    },
    reread: async (owner, kind, scopeKey) => {
      events.push(`reread:${owner}/${kind}/${scopeKey}`);
      if (opts.rereadThrows) throw new Error("db down");
      return opts.stored === undefined ? stale : opts.stored;
    },
    waitMs: 50,
  };
  const refresh = async (resolved: MemberSecretResolved, tokens: OAuthTokens): Promise<OAuthTokens> => {
    events.push("refresh");
    refreshed.push({ resolved, tokens });
    if (opts.refreshThrows) throw new Error("upstream 400");
    return { access_token: "AT-2", refresh_token: "RT-2" } as OAuthTokens;
  };
  return { events, refreshed, deps, run: () => refreshUnderSlotLock(stale, OLD, isExpired, refresh, deps) };
}

await ta("L1 잠금 안에서 다시 읽은 칸이 이미 갱신돼 있으면 갱신하지 않고 그 값을 쓴다", async () => {
  const h = harness({ stored: slot({ access_token: "AT-9", refresh_token: "RT-9" }, NOW + 3600) });
  assert.deepEqual(await h.run(), { access_token: "AT-9", refresh_token: "RT-9" });
  assert.deepEqual(h.events, ["acquire:50", "reread:member:m1/rotating_oauth/api", "release:same"]);
});

await ta("L2 다시 읽은 칸이 여전히 만료면 잠금을 쥔 채 갱신하고 끝난 뒤 푼다", async () => {
  const h = harness({});
  assert.equal((await h.run()).access_token, "AT-2");
  assert.deepEqual(h.events, ["acquire:50", "reread:member:m1/rotating_oauth/api", "refresh", "release:same"]);
});

await ta("L3 다른 프로세스가 회전시킨 칸도 만료면 새 갱신 토큰으로 갱신한다 — 들고 온 옛 갱신 토큰은 보내지 않는다", async () => {
  const rotated = slot({ access_token: "AT-5", refresh_token: "RT-5" }, NOW - 1);
  const h = harness({ stored: rotated });
  await h.run();
  assert.equal(h.refreshed.length, 1);
  assert.equal(h.refreshed[0].tokens.refresh_token, "RT-5");
  assert.equal(h.refreshed[0].resolved, rotated, "갱신 결과를 저장할 때 지금 칸의 meta 를 물려야 한다");
});

await ta("L4 잠금 시한을 넘겨도 다시 읽기 판정은 한다 — 이미 갱신된 칸이면 갱신하지 않는다", async () => {
  const h = harness({ acquired: false, stored: slot({ access_token: "AT-9", refresh_token: "RT-9" }, NOW + 3600) });
  assert.equal((await h.run()).access_token, "AT-9");
  assert.ok(!h.events.includes("refresh"));
});

await ta("L5 잠금 시한을 넘기고 칸이 여전히 옛 묶음이면 그때만 갱신한다(종전 동작)", async () => {
  const h = harness({ acquired: false });
  assert.equal((await h.run()).access_token, "AT-2");
  assert.deepEqual(h.events, ["acquire:50", "reread:member:m1/rotating_oauth/api", "refresh"]);
});

await ta("L6 잠금도 다시 읽기도 실패하면 들고 온 묶음으로 갱신한다(종전 동작)", async () => {
  const h = harness({ acquireThrows: true, rereadThrows: true });
  assert.equal((await h.run()).access_token, "AT-2");
  assert.equal(h.refreshed[0].tokens, OLD);
});

await ta("L7 칸이 지워졌거나 묶음이 아니면 들고 온 묶음으로 갱신한다", async () => {
  for (const stored of [null, { ...stale, secret: "glpat-static" }]) {
    const h = harness({ stored });
    await h.run();
    assert.equal(h.refreshed[0].tokens, OLD);
  }
});

await ta("L8 갱신이 실패해도 잠금을 푼다", async () => {
  const h = harness({ refreshThrows: true });
  await assert.rejects(h.run(), /upstream 400/);
  assert.equal(h.events.at(-1), "release:same");
});

await ta("L9 잠금 키는 테넌트·owner·kind·scope 로 갈린다", async () => {
  const base = slotLockKey(stale, "t1");
  assert.notEqual(base, slotLockKey(stale, "t2"));
  assert.notEqual(base, slotLockKey({ ...stale, owner: "member:m2" }, "t1"));
  assert.notEqual(base, slotLockKey({ ...stale, kind: "google_oauth" }, "t1"));
  assert.notEqual(base, slotLockKey({ ...stale, scope_key: "" }, "t1"));
});

// 매니지드 게이트웨이는 요청 문맥으로 갱신하고, 같은 워크스페이스의 수집 자식은 문맥 없이 고정 바인딩으로 갱신한다
//  (connectors/run-tracker.ts connectorChildEnv). 같은 칸인데 키가 갈리면 서로를 기다리지 않고 같은 갱신 토큰을 각자 보낸다.
await ta("L10 같은 워크스페이스의 같은 칸은 어느 프로세스·문맥에서 갱신해도 잠금 키가 같고, 다른 워크스페이스와는 갈린다", async () => {
  const [T, U] = ["11111111-2222-4333-8444-555555555555", "66666666-7777-4888-8999-aaaaaaaaaaaa"];
  const inCtx = (id: string): string => withTenant({ id, slug: id.slice(0, 4) }, () => slotLockKey(stale));
  try {
    assert.equal(slotLockKey(stale), slotLockKey(stale, null), "자가호스팅 단일(바인딩 없음)의 키가 종전과 달라졌다");
    installTenantBinding({ LIVELY_TENANT_BINDING: "rls" });                                    // 매니지드 게이트웨이(request)
    const gatewayT = inCtx(T);
    assert.notEqual(gatewayT, inCtx(U), "다른 워크스페이스의 같은 좌표 칸이 한 잠금을 나눠 쓴다");
    installTenantResolver(() => T);                                                            // 수집 자식 — db/client.ts 고정 바인딩 자가 설치
    const fixedT = slotLockKey(stale);
    assert.equal(fixedT, gatewayT, "게이트웨이(요청 문맥)와 수집 자식(고정 바인딩)의 잠금 키가 갈렸다");
    installTenantResolver(() => U);
    assert.notEqual(slotLockKey(stale), fixedT, "고정 바인딩 둘이 다른 워크스페이스인데 한 잠금을 나눠 쓴다");
    installTenantBinding({ LIVELY_TENANT_BINDING: "rls", LIVELY_TENANCY_MODE: "registry" });   // 등록부
    assert.equal(slotLockKey(stale), inCtx(SINGLE_TENANT_ID), "등록부 primary 의 요청(문맥 없음)과 정비(primary 문맥)의 잠금 키가 갈렸다");
    const registryT = inCtx(T);
    installTenantResolver(() => T);
    assert.equal(slotLockKey(stale), registryT, "등록부 비-primary 워크스페이스의 요청과 수집 자식의 잠금 키가 갈렸다");
  } finally { clearTenantResolver(); }
});

console.log(`\n${pass} passed`);
