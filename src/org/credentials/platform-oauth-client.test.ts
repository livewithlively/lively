// 갱신에 쓸 앱 정하기 + 리니어 하루 만료 뒤의 갱신(#6921).
import assert from "node:assert/strict";
import { envOAuthClient, relayOAuthClient, resolveOAuthAppClient } from "./platform-oauth-client.js";
import { resolveProxyBearer, resetRefreshFlightsForTest, type ProxyAuthDeps } from "./oauth-proxy-auth.js";
import { encodeTokenBlob, tokenMeta } from "./oauth-broker.js";
import { LINEAR_APP_KIND, LINEAR_TOKEN_URL } from "./linear-oauth.js";
import { MICROSOFT_KIND } from "./microsoft-oauth.js";
import type { OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

const plat = { X_OAUTH_CLIENT_ID: "plat-id", X_OAUTH_CLIENT_SECRET: "plat-sec" };
const relay = { ...plat, X_OAUTH_RELAY_URL: "https://app.lvly.io/oauth/x/start" };
const vault = async () => ({ client_id: "vault-id", client_secret: "vault-sec" });
const none = async () => null;

await t("P1 릴레이면 플랫폼 앱 먼저 · 직결이면 금고 먼저 · 금고가 비거나 깨지면 플랫폼", async () => {
  assert.deepEqual(await resolveOAuthAppClient("X", vault, relay), { client_id: "plat-id", client_secret: "plat-sec", source: "platform" });
  assert.equal((await resolveOAuthAppClient("X", vault, plat))?.client_id, "vault-id");
  assert.equal((await resolveOAuthAppClient("X", none, plat))?.client_id, "plat-id");
  assert.equal((await resolveOAuthAppClient("X", async () => { throw new Error("db down"); }, plat))?.client_id, "plat-id");
});

await t("P2 반쪽 · 공백은 없는 것 · 다른 앱의 값을 읽지 않는다", async () => {
  assert.equal(envOAuthClient("X", { X_OAUTH_CLIENT_ID: "a" }), null);
  assert.equal(envOAuthClient("X", { X_OAUTH_CLIENT_ID: " ", X_OAUTH_CLIENT_SECRET: "s" }), null);
  assert.equal(relayOAuthClient("X", plat), null, "릴레이가 아니면 릴레이 앱이 아니다");
  assert.equal(await resolveOAuthAppClient("Y", none, relay), null);
  assert.equal(await resolveOAuthAppClient("X", async () => ({ client_id: "x" }), {}), null);
});

// ── 실제 갱신 길 — loadClient 를 갈아끼우지 않는다. 그래야 «이 앱의 열쇠를 찾는 줄이 있나» 를 잰다. ──
const NOW = 1_800_000_000;
async function refreshWith(kind: string, prefix: string): Promise<{ bearer: string; sent: URLSearchParams; url: string; saved: OAuthTokens; meta: Record<string, unknown> | undefined }> {
  resetRefreshFlightsForTest();
  const env = { [`${prefix}_OAUTH_RELAY_URL`]: "https://app.lvly.io/oauth/x/start", [`${prefix}_OAUTH_CLIENT_ID`]: "plat-id", [`${prefix}_OAUTH_CLIENT_SECRET`]: "plat-sec" };
  Object.assign(process.env, env);
  try {
    const old: OAuthTokens = { access_token: "old-at", refresh_token: "old-rt", token_type: "Bearer", expires_in: 86_400 };
    let sent = new URLSearchParams(), url = "", saved: OAuthTokens | null = null, meta: Record<string, unknown> | undefined;
    const deps: ProxyAuthDeps = {
      nowSec: () => NOW,
      postRefresh: async (u, form) => { url = u; sent = form; return { status: 200, ok: true, text: JSON.stringify({ access_token: "new-at", refresh_token: "new-rt", token_type: "Bearer", expires_in: 86_399 }) }; },
      persist: async (_o, _k, _s, tokens, prev) => { saved = tokens; meta = prev; },
      slotLock: { acquire: async () => async () => {}, reread: async () => null },
    };
    const bearer = await resolveProxyBearer(
      { owner: "member:m1", kind, scope_key: "", secret: encodeTokenBlob(old), meta: { ...tokenMeta(old), expires_at: NOW - 10 } } as Parameters<typeof resolveProxyBearer>[0], kind, deps);
    return { bearer, sent, url, saved: saved!, meta };
  } finally { for (const k of Object.keys(env)) delete process.env[k]; }
}

for (const [kind, prefix] of [[LINEAR_APP_KIND, "LINEAR"], [MICROSOFT_KIND, "MICROSOFT"]] as const) {
  await t(`P3 ${prefix} — 릴레이로 연결한 토큰이 만료되면 플랫폼 앱으로 갱신하고 새 갱신 토큰을 저장한다`, async () => {
    const r = await refreshWith(kind, prefix);
    assert.equal(r.bearer, "new-at");
    assert.equal(r.sent.get("grant_type"), "refresh_token");
    assert.equal(r.sent.get("refresh_token"), "old-rt");
    assert.equal(r.sent.get("client_id"), "plat-id");
    assert.equal(r.sent.get("client_secret"), "plat-sec");
    assert.equal(r.saved.refresh_token, "new-rt", "리니어는 갱신할 때마다 갱신 토큰을 바꾼다 — 옛 것을 남기면 다음 날 끊긴다");
    if (kind === LINEAR_APP_KIND) assert.equal(r.url, LINEAR_TOKEN_URL);
  });
}
console.log(`\nplatform-oauth-client: ${pass} passed`);
