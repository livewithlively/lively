// http_proxy 의 per-member OAuth 자격 해소 테스트 (#1654). 사양·엣지 표 = spec-1654 표 H/I/J/K.
//
//  회귀 대상 ①: **묶음을 통째로 헤더에 싣던 것.** OAuth 는 토큰 묶음(JSON)을 한 슬롯에 저장하는데 http_proxy 는
//   정적 토큰 전제라 그대로 실었다 → `Authorization: Bearer {"access_token":…}` → 상류가 전부 거부.
//  회귀 대상 ②: **정적 토큰 경로 무회귀**(H1·H3·H4) — 이 변경이 기존 커넥터(gitlab PAT 등)를 깨면 안 된다.
//  회귀 대상 ③: **갱신 결과를 금고에 다시 쓰지 않던 것**(J1) — 안 쓰면 다음 호출이 또 만료 토큰을 쓴다.
//  회귀 대상 ④: **구글이 refresh 응답에 갱신 토큰을 안 준다**(J2) — 덮어쓰면 갱신 토큰이 사라져 영구 실패한다.
//  회귀 대상 ⑤: **갱신 불가를 조용히 넘기지 않는다**(J3·J6·J7) — 옛 토큰으로 진행하면 상류 401 이 되어
//   '자격 만료'인지 '권한 변경'인지 구분이 안 된다. 그 혼동이 이번 구글 403 진단을 몇 달 늦춘 것과 같은 종류다.
//
//  네트워크·DB 는 deps 주입으로 갈아끼운다 — **호출 0건**(부작용 부재)까지 단언하려면 스텁이 필요하다.
import assert from "node:assert/strict";
import type { OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  isTokenExpired, mergeRefreshedTokens, resolveProxyBearer, resolveOAuthMemberSecret, resolveToolSecret,
  oauthTokenUrlFor, EXPIRY_SKEW_SEC, resetRefreshFlightsForTest,
  type ProxyAuthDeps, type OAuthClientInfo, type SecretResolver,
} from "./oauth-proxy-auth.js";
import type { MemberSecretResolved, ResolveOpts } from "./member-secret-store.js";

let pass = 0;
const ta = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  pass++;
  console.log(`ok  ${name}`);
};
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

const NOW = 1_770_000_000; // 고정 기준시각(테스트는 실시간에 의존하지 않는다)
const vault = (secret: string, meta: Record<string, unknown> = {}): MemberSecretResolved =>
  ({ owner: "member:sh-lee", kind: "google_drive_oauth", scope_key: "", secret, meta });
const blob = (t: Partial<OAuthTokens>): string => JSON.stringify(t);

// 스텁 묶음 — 무엇이 실제로 불렸는지(부작용)를 기록한다. 아무것도 불리면 안 되는 행에서 이게 관측 장치다.
function spy(over: Partial<ProxyAuthDeps> = {}): ProxyAuthDeps & {
  refreshCalls: Array<{ url: string; form: Record<string, string> }>;
  persisted: Array<{ owner: string; kind: string; scopeKey: string; tokens: OAuthTokens }>;
  clientCalls: string[];
} {
  resetRefreshFlightsForTest(); // 시험마다 같은 갱신 토큰을 쓴다 — 앞 시험의 갱신 결과를 물려받지 않게
  const refreshCalls: Array<{ url: string; form: Record<string, string> }> = [];
  const persisted: Array<{ owner: string; kind: string; scopeKey: string; tokens: OAuthTokens }> = [];
  const clientCalls: string[] = [];
  return {
    refreshCalls, persisted, clientCalls,
    nowSec: () => NOW,
    tokenUrlOf: () => "https://oauth2.googleapis.com/token",
    loadClient: async (k: string): Promise<OAuthClientInfo | null> => { clientCalls.push(k); return { client_id: "cid-123", client_secret: "csecret" }; },
    postRefresh: async (url: string, form: URLSearchParams) => {
      refreshCalls.push({ url, form: Object.fromEntries(form) });
      return { status: 200, ok: true, text: JSON.stringify({ access_token: "ya29.NEW", expires_in: 3599, token_type: "Bearer" }) };
    },
    persist: async (owner: string, kind: string, scopeKey: string, tokens: OAuthTokens) => { persisted.push({ owner, kind, scopeKey, tokens }); },
    ...over,
  };
}

// ── H. 금고 값 해석 ──
await ta("H1 정적 토큰은 그대로 실린다(무회귀)", async () => {
  const d = spy();
  assert.equal(await resolveProxyBearer(vault("glpat-STATIC-123"), "gitlab_pat", d), "glpat-STATIC-123");
  assert.equal(d.refreshCalls.length, 0, "정적 토큰인데 갱신을 시도했다");
});

await ta("H2 OAuth 묶음이면 access token 만 실린다", async () => {
  const secret = blob({ access_token: "ya29.LIVE", refresh_token: "1//RT", token_type: "Bearer" });
  const got = await resolveProxyBearer(vault(secret, { expires_at: NOW + 3600 }), "google_drive_oauth", spy());
  assert.equal(got, "ya29.LIVE");
  assert.ok(!got.includes("refresh_token"), "묶음이 통째로 실렸다 — 상류가 Bearer {json} 을 받는다");
});

await ta("H3 JSON 이지만 access token 필드가 없으면 정적으로 취급", async () => {
  const secret = JSON.stringify({ note: "이건 토큰 묶음이 아니다" });
  assert.equal(await resolveProxyBearer(vault(secret), "some_kind", spy()), secret);
});

await ta("H4 깨진 JSON 은 정적으로 취급", async () => {
  assert.equal(await resolveProxyBearer(vault("{not-json"), "some_kind", spy()), "{not-json");
});

await ta("H5 묶음인데 access token 이 비어 있으면 실패(빈 Bearer 금지)", async () => {
  const secret = blob({ access_token: "", refresh_token: "1//RT" });
  await assert.rejects(() => resolveProxyBearer(vault(secret, { expires_at: NOW + 3600 }), "google_drive_oauth", spy()));
});

// ── I. 만료 판정 ──
t("I1 expires_at 이 없으면 만료 아님(판정 불가 → 보수적)", () => {
  assert.equal(isTokenExpired({}, NOW), false);
  assert.equal(isTokenExpired(undefined, NOW), false);
});
t("I2 충분히 미래면 만료 아님", () => {
  assert.equal(isTokenExpired({ expires_at: NOW + 3600 }, NOW), false);
});
t("I3 과거면 만료", () => {
  assert.equal(isTokenExpired({ expires_at: NOW - 1 }, NOW), true);
});
t("I4 여유(60초) 안에 들면 만료로 본다 — 호출 도중 만료 방지", () => {
  assert.equal(isTokenExpired({ expires_at: NOW + 30 }, NOW), true);
});
t("I5 경계 — 여유 정확히는 만료, 여유+1 은 유효", () => {
  assert.equal(isTokenExpired({ expires_at: NOW + EXPIRY_SKEW_SEC }, NOW), true);
  assert.equal(isTokenExpired({ expires_at: NOW + EXPIRY_SKEW_SEC + 1 }, NOW), false);
});
t("I6 숫자가 아니면 만료 아님", () => {
  assert.equal(isTokenExpired({ expires_at: "2026-01-01" }, NOW), false);
  assert.equal(isTokenExpired({ expires_at: null }, NOW), false);
  assert.equal(isTokenExpired({ expires_at: Number.NaN }, NOW), false);
});

// ── J. 갱신 동작 ──
await ta("J1 만료면 갱신해서 쓰고 — 금고에 다시 쓴다", async () => {
  const d = spy();
  const secret = blob({ access_token: "ya29.OLD", refresh_token: "1//RT", token_type: "Bearer" });
  const got = await resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d);
  assert.equal(got, "ya29.NEW", "갱신된 토큰이 실리지 않았다");
  assert.equal(d.refreshCalls.length, 1);
  assert.equal(d.refreshCalls[0].form.grant_type, "refresh_token");
  assert.equal(d.refreshCalls[0].form.refresh_token, "1//RT");
  assert.equal(d.refreshCalls[0].form.client_id, "cid-123");
  assert.equal(d.persisted.length, 1, "금고에 안 썼다 — 다음 호출이 또 만료 토큰을 쓴다");
  assert.equal(d.persisted[0].tokens.access_token, "ya29.NEW");
  assert.equal(d.persisted[0].owner, "member:sh-lee", "다른 소유자 슬롯에 썼다");
  assert.equal(d.persisted[0].scopeKey, "");
});

await ta("J2 갱신 응답에 갱신 토큰이 없으면(구글) 기존 것을 보존해 저장", async () => {
  const d = spy({
    postRefresh: async () => ({ status: 200, ok: true, text: JSON.stringify({ access_token: "ya29.NEW", expires_in: 3599 }) }),
  });
  const secret = blob({ access_token: "ya29.OLD", refresh_token: "1//KEEPME", token_type: "Bearer" });
  await resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d);
  assert.equal(d.persisted[0].tokens.refresh_token, "1//KEEPME", "갱신 토큰이 사라졌다 — 1시간 뒤 영구 실패한다");
});

await ta("J3 갱신 토큰이 없으면 실패하고 금고를 건드리지 않는다", async () => {
  const d = spy();
  const secret = blob({ access_token: "ya29.OLD" }); // access_type=offline 픽스 이전 연결분
  await assert.rejects(() => resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d));
  assert.equal(d.refreshCalls.length, 0);
  assert.equal(d.persisted.length, 0, "실패했는데 금고를 덮어썼다");
});

await ta("J4 갱신 요청이 HTTP 실패하면 실패 — 응답 본문이 통째로 새지 않는다", async () => {
  const leak = "x".repeat(5_000);
  const d = spy({ postRefresh: async () => ({ status: 400, ok: false, text: `{"error":"invalid_grant","detail":"${leak}"}` }) });
  const secret = blob({ access_token: "ya29.OLD", refresh_token: "1//RT" });
  await assert.rejects(
    () => resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d),
    (err: Error) => {
      assert.ok(err.message.includes("invalid_grant"), "진단 단서가 사라졌다");
      assert.ok(err.message.length < 500, `본문이 통째로 실렸다(len=${err.message.length})`);
      return true;
    },
  );
  assert.equal(d.persisted.length, 0);
});

await ta("J5 갱신 응답에 access token 이 없으면 실패", async () => {
  const d = spy({ postRefresh: async () => ({ status: 200, ok: true, text: JSON.stringify({ expires_in: 3599 }) }) });
  const secret = blob({ access_token: "ya29.OLD", refresh_token: "1//RT" });
  await assert.rejects(() => resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d));
  assert.equal(d.persisted.length, 0);
});

await ta("J6 OAuth 클라이언트 정보가 없으면 갱신 요청을 보내지 않고 실패", async () => {
  const d = spy({ loadClient: async () => null });
  const secret = blob({ access_token: "ya29.OLD", refresh_token: "1//RT" });
  await assert.rejects(() => resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d));
  assert.equal(d.refreshCalls.length, 0, "client_id 없이 토큰 엔드포인트를 때렸다");
});

await ta("J7 토큰 발급처를 모르는 auth_kind 면 갱신 요청을 보내지 않고 실패", async () => {
  const d = spy({ tokenUrlOf: () => undefined });
  const secret = blob({ access_token: "ya29.OLD", refresh_token: "1//RT" });
  await assert.rejects(() => resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "unknown_oauth", d));
  assert.equal(d.refreshCalls.length, 0);
  assert.equal(d.clientCalls.length, 0, "발급처도 모르는데 클라이언트 정보를 읽었다");
});

await ta("J8 만료가 아니면 갱신도 금고 쓰기도 하지 않는다", async () => {
  const d = spy();
  const secret = blob({ access_token: "ya29.LIVE", refresh_token: "1//RT" });
  assert.equal(await resolveProxyBearer(vault(secret, { expires_at: NOW + 3600 }), "google_drive_oauth", d), "ya29.LIVE");
  assert.equal(d.refreshCalls.length, 0, "멀쩡한 토큰으로 갱신 왕복을 돌았다");
  assert.equal(d.persisted.length, 0);
});

// 갱신 토큰을 회전시키고 같은 갱신 토큰이 두 번 오면 연결을 통째로 회수하는 상류에서 도구를 병렬로 부르면,
//  만료된 묶음 하나로 갱신이 두 번 나가 연결이 끊긴다.
await ta("J9 같은 갱신 토큰의 동시 갱신은 상류를 한 번만 부르고 결과를 나눠 쓴다", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((ok) => { release = ok; });
  const d = spy({
    postRefresh: async (url: string, form: URLSearchParams) => {
      d.refreshCalls.push({ url, form: Object.fromEntries(form) });
      await gate;
      return { status: 200, ok: true, text: JSON.stringify({ access_token: "AT-2", refresh_token: "RT-2", expires_in: 3600 }) };
    },
  });
  const secret = blob({ access_token: "AT-1", refresh_token: "RT-1" });
  const a = resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d);
  const b = resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d);
  release();
  assert.deepEqual(await Promise.all([a, b]), ["AT-2", "AT-2"]);
  assert.equal(d.refreshCalls.length, 1, "같은 갱신 토큰으로 갱신을 두 번 보냈다 — 회전형 상류는 연결을 회수한다");
  const late = await resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d);
  assert.equal(late, "AT-2", "갱신이 끝난 직후 옛 묶음을 읽은 호출이 이미 쓴 갱신 토큰을 다시 보냈다");
  assert.equal(d.refreshCalls.length, 1);
  const other = await resolveProxyBearer({ ...vault(secret, { expires_at: NOW - 10 }), owner: "member:other" }, "google_drive_oauth", d);
  assert.equal(other, "AT-2");
  assert.equal(d.refreshCalls.length, 2, "다른 구성원의 슬롯까지 한 갱신으로 묶었다");
});

await ta("J10 갱신이 실패하면 묶지 않는다 — 다음 호출이 다시 시도한다", async () => {
  let n = 0;
  const d = spy({
    postRefresh: async () => (++n === 1 ? { status: 503, ok: false, text: "down" } : { status: 200, ok: true, text: JSON.stringify({ access_token: "AT-OK", expires_in: 3600 }) }),
  });
  const secret = blob({ access_token: "AT-1", refresh_token: "RT-fail" });
  await assert.rejects(resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d));
  assert.equal(await resolveProxyBearer(vault(secret, { expires_at: NOW - 10 }), "google_drive_oauth", d), "AT-OK");
});

// ── K. 병합(무엇을 저장하나) ──
t("K1 병합 — 상류가 준 값만 얹고 안 준 필드는 지킨다", () => {
  const prev = { access_token: "OLD", refresh_token: "RT", token_type: "Bearer", scope: "drive.readonly" } as OAuthTokens;
  const merged = mergeRefreshedTokens(prev, { access_token: "NEW", expires_in: 3599 });
  assert.equal(merged.access_token, "NEW");
  assert.equal(merged.refresh_token, "RT");
  assert.equal(merged.scope, "drive.readonly");
});
t("K2 병합 — 상류가 새 갱신 토큰을 주면 그것으로 교체(회전 지원)", () => {
  const prev = { access_token: "OLD", refresh_token: "RT-OLD" } as OAuthTokens;
  assert.equal(mergeRefreshedTokens(prev, { access_token: "NEW", refresh_token: "RT-NEW" }).refresh_token, "RT-NEW");
});

// ── L. 통합 kind 별칭(#1881 G2 전환기) — 기존 연결자를 깨뜨리지 않고 [Google 연결] 하나로 넘어간다. ──
//  #1652 에서 kind 를 바꿔 토큰이 미아가 된 사고(어니스트 5인)가 이 표의 존재 이유다.
//  관측 장치 = lookups: **어느 (kind, scope_key) 를 실제로 뒤졌는가**. 안 뒤져야 할 행에서 이게 유일한 증거다.
function resolverSpy(slots: Record<string, MemberSecretResolved | null>): {
  fn: SecretResolver; lookups: Array<{ kind: string; scopeKey: string | undefined }>;
} {
  const lookups: Array<{ kind: string; scopeKey: string | undefined }> = [];
  const fn: SecretResolver = async (_m: string | null | undefined, kind: string, opts: ResolveOpts) => {
    lookups.push({ kind, scopeKey: opts.scopeKey });
    return slots[kind] ?? null;
  };
  return { fn, lookups };
}
const slot = (kind: string, scopeKey = "", secret: string | null = "TOK"): MemberSecretResolved =>
  ({ owner: "member:sh-lee", kind, scope_key: scopeKey, secret, meta: {} });

await ta("L1 구 슬롯이 있으면 그게 이긴다 — 통합 슬롯을 뒤지지도 않는다(무회귀)", async () => {
  const r = resolverSpy({ google_drive_oauth: slot("google_drive_oauth"), google_oauth: slot("google_oauth") });
  const got = await resolveOAuthMemberSecret("sh-lee", "google_drive_oauth", { scopeKey: "" }, r.fn);
  assert.equal(got?.kind, "google_drive_oauth", "예전에 붙인 사람의 슬롯이 밀렸다");
  assert.equal(r.lookups.length, 1, "구 슬롯이 있는데 통합 슬롯까지 뒤졌다(불필요한 왕복)");
});

await ta("L2 구 슬롯이 없으면 통합 슬롯으로 폴백 — 새로 붙인 사람은 연결 1회로 세 서비스", async () => {
  const r = resolverSpy({ google_oauth: slot("google_oauth") });
  const got = await resolveOAuthMemberSecret("sh-lee", "google_gmail_oauth", { scopeKey: "" }, r.fn);
  assert.equal(got?.kind, "google_oauth");
  assert.deepEqual(r.lookups.map((l) => l.kind), ["google_gmail_oauth", "google_oauth"]);
});

await ta("★ L3 별칭 조회는 통합 슬롯의 scope_key('')를 쓴다 — 도구의 scope_key 를 물려주지 않는다", async () => {
  const r = resolverSpy({ google_oauth: slot("google_oauth") });
  await resolveOAuthMemberSecret("sh-lee", "google_drive_oauth", { scopeKey: "some-drive-scope" }, r.fn);
  assert.equal(r.lookups[0].scopeKey, "some-drive-scope", "구 kind 조회는 도구 scope_key 그대로");
  // 물려주면 통합 슬롯이 있는데도 못 찾아 '자격 없음' 이 된다 — 조용히 연결이 끊긴 것처럼 보인다
  assert.equal(r.lookups[1].scopeKey, "", "별칭 조회가 엉뚱한 칸을 뒤졌다");
});

await ta("★ L4 별칭이 없는 kind 는 추가 조회를 하지 않는다 — 엉뚱한 kind 의 자격을 끌어오면 안 된다", async () => {
  const r = resolverSpy({ google_oauth: slot("google_oauth"), slack_oauth: null });
  const got = await resolveOAuthMemberSecret("sh-lee", "slack_oauth", { scopeKey: "" }, r.fn);
  assert.equal(got, null);
  assert.deepEqual(r.lookups.map((l) => l.kind), ["slack_oauth"], "구글 슬롯을 슬랙 도구에 물려줬다");
});

await ta("L5 둘 다 없으면 null — 호출자가 '자격 없음'으로 명확히 실패한다", async () => {
  const r = resolverSpy({});
  assert.equal(await resolveOAuthMemberSecret("sh-lee", "google_calendar_oauth", { scopeKey: "" }, r.fn), null);
  // 2 → 4: 구 kind 끼리도 폴백하게 되면서 훑는 범위가 넓어졌다(불변식은 그대로 — 없으면 null).
  assert.equal(r.lookups.length, 4);
});

await ta("L6 구 슬롯 행은 있는데 secret 이 비었으면(meta만) 통합으로 폴백한다", async () => {
  const r = resolverSpy({ google_drive_oauth: slot("google_drive_oauth", "", null), google_oauth: slot("google_oauth") });
  const got = await resolveOAuthMemberSecret("sh-lee", "google_drive_oauth", { scopeKey: "" }, r.fn);
  assert.equal(got?.kind, "google_oauth");
});

t("L7 통합 kind 도 토큰 발급처를 안다 — MCP 서버 행이 없어 프리셋엔 없는 kind다", () => {
  assert.equal(oauthTokenUrlFor("google_oauth"), "https://oauth2.googleapis.com/token");
  assert.equal(oauthTokenUrlFor("google_drive_oauth"), "https://oauth2.googleapis.com/token"); // 구 경로 무회귀
  assert.equal(oauthTokenUrlFor("nope_kind"), undefined);
});

// ── 구 kind 끼리의 폴백 (2026-08-27 dev 실측) ─────────────────────────────────
//  실측: 슬롯이 google_drive_oauth 뿐인데 캘린더 도구를 부르면 "자격 없음" 이 났다.
//  [자기 → 통합] 만 있고 [구 → 다른 구] 가 없어서다. "연결 한 번으로 셋"이 기존 사용자에게만 깨져 있었다.
await ta("★ L9 구 kind 슬롯 하나가 다른 구글 도구도 먹인다 — 드라이브로 붙은 사람의 캘린더 도구", async () => {
  const r = resolverSpy({ google_drive_oauth: slot("google_drive_oauth") });
  const got = await resolveOAuthMemberSecret("sh-lee", "google_calendar_oauth", { scopeKey: "" }, r.fn);
  assert.equal(got?.kind, "google_drive_oauth", "슬롯이 있는데 '자격 없음' 이 나면 사람은 이유를 못 찾는다");
  assert.deepEqual(r.lookups.map((l) => l.kind),
    ["google_calendar_oauth", "google_oauth", "google_drive_oauth"], "통합이 구 kind 보다 먼저여야 한다");
});

await ta("L10 통합 kind 로 부를 때도 구 슬롯으로 내려간다(프리셋이 통합으로 바뀌어도 무회귀)", async () => {
  const r = resolverSpy({ google_gmail_oauth: slot("google_gmail_oauth") });
  const got = await resolveOAuthMemberSecret("sh-lee", "google_oauth", { scopeKey: "" }, r.fn);
  assert.equal(got?.kind, "google_gmail_oauth");
});

await ta("L11 아무 구글 슬롯도 없으면 null — 여기서 '있는 척' 하면 빈 토큰으로 상류를 때린다", async () => {
  const r = resolverSpy({});
  assert.equal(await resolveOAuthMemberSecret("sh-lee", "google_calendar_oauth", { scopeKey: "" }, r.fn), null);
  assert.equal(r.lookups.length, 4, "구글 4 kind 를 다 훑어야 한다");
});

console.log(`\n${pass} passed`);

// #2247 — GitHub 사용자 토큰 묶음(github_pat)도 갱신 발급처·client 가 있어야 한다(없으면 8시간 뒤 도구·수집기 전부 죽는다).
{
  const { oauthTokenUrlFor, clientKindFor } = await import("./oauth-proxy-auth.js");
  assert.equal(oauthTokenUrlFor("github_pat"), "https://github.com/login/oauth/access_token");
  assert.equal(clientKindFor("github_pat"), "github_app");
  assert.equal(clientKindFor("linear_app"), "linear_app");
  console.log("ok  github_pat 갱신 발급처·client kind 매핑");
}

// #4211 Outlook — Microsoft 토큰도 이 갱신 경로를 탄다(도구·수집이 같은 부품). spec B 표 P1~P4.
//  P2 가 이 묶음의 핵심이다: setMemberSecret 은 meta 를 **병합하지 않고 바꾼다** — tokenMeta 만 넘기면 연결 때 적어 둔
//  계정 표시(ms_email·account_type)가 첫 갱신(1시간 뒤)에 사라져, 화면이 «누구 계정으로 도는지»를 잃는다.
{
  const { oauthTokenUrlFor, refreshedMeta, resolveProxyBearer } = await import("./oauth-proxy-auth.js");
  const { tokenMeta } = await import("./oauth-broker.js");
  const { MICROSOFT_TOKEN_URL } = await import("./microsoft-oauth.js");

  assert.equal(oauthTokenUrlFor("microsoft_oauth"), MICROSOFT_TOKEN_URL);
  console.log("ok  P1 microsoft_oauth 갱신 발급처 = Microsoft /common 토큰 끝점");

  const prev = { ms_email: "kim@contoso.com", account_type: "work", scope: "Mail.Read", expires_at: 1 };
  const m = refreshedMeta(prev, { access_token: "A2", token_type: "Bearer", expires_in: 3600, scope: "Mail.Read Calendars.Read" });
  assert.equal(m.ms_email, "kim@contoso.com", "갱신이 계정 표시를 지웠다");
  assert.equal(m.account_type, "work");
  assert.ok(typeof m.expires_at === "number" && (m.expires_at as number) > 1, "새 만료가 안 얹혔다 — 다음 호출이 또 갱신한다");
  assert.equal(m.scope, "Mail.Read Calendars.Read", "새 범위가 이긴다");
  console.log("ok  P2 갱신 저장은 이전 meta(계정 표시) 위에 새 만료·범위를 얹는다");

  const tk = { access_token: "A", token_type: "Bearer", expires_in: 60 };
  const bare = refreshedMeta(undefined, tk);
  const tm = tokenMeta(tk);
  assert.equal(bare.token_type, tm.token_type);
  assert.deepEqual(Object.keys(bare).sort(), Object.keys(tm).sort(), "이전 meta 가 없으면 종전(tokenMeta 만)과 같아야 한다");
  console.log("ok  P3 이전 meta 가 없으면 종전과 같다");

  // P4 — 배선: 실제 갱신 경로가 이전 meta 를 저장에 넘기고, Microsoft 가 준 새 refresh_token 을 덮어쓴다.
  const saved: Array<{ tokens: OAuthTokens; prevMeta?: Record<string, unknown> }> = [];
  const resolved: MemberSecretResolved = {
    owner: "member:kim", kind: "microsoft_oauth", scope_key: "",
    secret: JSON.stringify({ access_token: "OLD", refresh_token: "R1", token_type: "Bearer" }),
    meta: { expires_at: NOW - 5, ms_email: "kim@contoso.com" },
  };
  const got = await resolveProxyBearer(resolved, "microsoft_oauth", {
    nowSec: () => NOW,
    loadClient: async () => ({ client_id: "cid", client_secret: "sec" }),
    postRefresh: async (url, form) => {
      assert.equal(url, MICROSOFT_TOKEN_URL);
      assert.equal(form.get("client_secret"), "sec", "웹 앱은 갱신에도 client_secret 이 필요하다");
      return { status: 200, ok: true, text: JSON.stringify({ access_token: "NEW", refresh_token: "R2", expires_in: 3600, token_type: "Bearer" }) };
    },
    persist: async (_o, _k, _s, tokens, prevMeta) => { saved.push({ tokens, prevMeta }); },
  });
  assert.equal(got, "NEW");
  assert.equal(saved.length, 1, "배선 — 갱신 결과를 저장하지 않았다");
  assert.equal(saved[0].tokens.refresh_token, "R2", "Microsoft 가 준 새 refresh_token 을 버렸다 — 옛 것이 회수되면 끊긴다");
  assert.equal(saved[0].prevMeta?.ms_email, "kim@contoso.com", "이전 meta 가 저장까지 안 왔다");
  console.log("ok  P4 갱신 경로가 이전 meta 를 넘기고 새 refresh_token 을 저장한다");
}

// #4211 — [Google 연결](google_oauth) 도구 토큰이 **영영 갱신되지 않던 것**(재현: 2시간 전 발급 토큰 → refresh calls = 0).
//  원인 둘: ① 슬롯 meta.expires_at 이 ms 라 초 단위 판정이 늘 «만료 아님» ② 갱신 클라이언트가 금고만 봐 매니지드(릴레이)엔 없다.
{
  const { isTokenExpired, resolveProxyBearer } = await import("./oauth-proxy-auth.js");
  const { parseGoogleTokenResponse, googleInstallToSlot } = await import("./google-oauth.js");

  const nowS = 1_790_000_000;
  assert.equal(isTokenExpired({ expires_at: (nowS - 3600) * 1000 }, nowS), true, "ms 로 적힌 과거 시각을 «만료 아님»으로 봤다");
  assert.equal(isTokenExpired({ expires_at: (nowS + 3600) * 1000 }, nowS), false, "ms 로 적힌 미래 시각을 만료로 봤다");
  assert.equal(isTokenExpired({ expires_at: nowS + 3600 }, nowS), false, "초 단위 무회귀");
  assert.equal(isTokenExpired({ expires_at: nowS - 1 }, nowS), true, "초 단위 무회귀");
  console.log("ok  G1 만료 판정은 ms 로 적힌 값도 받는다(이미 연결한 사람 무재연결 구제)");

  const issued = parseGoogleTokenResponse({ access_token: "ya29.OLD", refresh_token: "1//RT", expires_in: 3599, scope: "x" }, (nowS - 7200) * 1000);
  const slot = googleInstallToSlot(issued);
  assert.equal(slot.meta.expires_at, nowS - 7200 + 3599, "새 슬롯의 meta.expires_at 은 초여야 한다");
  let calls = 0;
  const bearer = await resolveProxyBearer({ owner: "member:x", kind: "google_oauth", scope_key: "", secret: slot.secret, meta: slot.meta }, "google_oauth", {
    nowSec: () => nowS,
    loadClient: async () => ({ client_id: "c", client_secret: "s" }),
    postRefresh: async () => { calls++; return { status: 200, ok: true, text: JSON.stringify({ access_token: "ya29.NEW", expires_in: 3599 }) }; },
    persist: async () => {},
  });
  assert.equal(calls, 1, "2시간 지난 [Google 연결] 토큰을 갱신하지 않았다 — 도구가 옛 토큰으로 401 을 맞는다");
  assert.equal(bearer, "ya29.NEW");
  console.log("ok  G2 ★ [Google 연결] 토큰은 1시간 뒤 실제로 갱신된다(재현 시나리오 그대로)");

  // G3 — 릴레이(매니지드)면 갱신 클라이언트는 플랫폼 env 다. loadClient 를 주입하지 않고 기본 경로를 태운다(env 만 — DB 무접촉).
  const keep = { ...process.env };
  process.env.GOOGLE_OAUTH_RELAY_URL = "https://app.lvly.io/oauth/google/start";
  process.env.GOOGLE_OAUTH_CLIENT_ID = "plat-google";
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "plat-sec";
  process.env.MICROSOFT_OAUTH_RELAY_URL = "https://app.lvly.io/oauth/microsoft/start";
  process.env.MICROSOFT_OAUTH_CLIENT_ID = "plat-ms";
  process.env.MICROSOFT_OAUTH_CLIENT_SECRET = "plat-ms-sec";
  try {
    const forms: Array<Record<string, string>> = [];
    const expired = (kind: string): MemberSecretResolved => ({ owner: "member:x", kind, scope_key: "", secret: JSON.stringify({ access_token: "OLD", refresh_token: "RT", token_type: "Bearer" }), meta: { expires_at: nowS - 5 } });
    const deps = {
      nowSec: () => nowS,
      postRefresh: async (_u: string, form: URLSearchParams) => { forms.push(Object.fromEntries(form)); return { status: 200, ok: true, text: JSON.stringify({ access_token: "NEW", expires_in: 3600 }) }; },
      persist: async () => {},
    };
    await resolveProxyBearer(expired("google_oauth"), "google_oauth", deps);
    await resolveProxyBearer(expired("microsoft_oauth"), "microsoft_oauth", deps);
    assert.equal(forms[0]?.client_id, "plat-google", "매니지드 구글 토큰을 플랫폼 클라이언트로 갱신하지 않았다");
    assert.equal(forms[0]?.client_secret, "plat-sec");
    assert.equal(forms[1]?.client_id, "plat-ms", "매니지드 Microsoft 토큰을 플랫폼 앱으로 갱신하지 않았다");
    console.log("ok  G3 릴레이(매니지드)면 구글·Microsoft 모두 플랫폼 클라이언트로 갱신한다(금고 무접촉)");
  } finally {
    for (const k of ["GOOGLE_OAUTH_RELAY_URL", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "MICROSOFT_OAUTH_RELAY_URL", "MICROSOFT_OAUTH_CLIENT_ID", "MICROSOFT_OAUTH_CLIENT_SECRET"]) {
      if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k];
    }
  }
}

{
  const lookup = (selected: boolean): SecretResolver => async (_m, kind, opts) => ({
    owner: "member:test", kind, scope_key: opts.scopeKey ?? "", secret: opts.scopeKey ? "host" : "default",
    meta: selected && !opts.scopeKey ? {github_installation_id: "17"} : {},
  });
  assert.equal((await resolveOAuthMemberSecret("test", "github_pat", {}, lookup(true)))?.secret, "default");
  assert.equal((await resolveOAuthMemberSecret("test", "github_pat", {}, lookup(false)))?.secret, "host");
  console.log("ok  선택한 앱 설치를 우선하고 호스트별 개인 토큰도 지원한다");
}

// (#6921) 깃랩 도구 — 온보딩이 «gitlab.com» 칸에 넣은 토큰을 도구가 찾는다. slots = 칸 이름 → 값(주인).
{
  const lookup = (mine: Record<string, string>, org: string | null, seen: string[]): SecretResolver => async (m, kind, opts) => {
    const k = opts.scopeKey ?? "";
    seen.push(`${kind}/${k}/${opts.allowFallback === true}`);
    if (m && mine[k]) return { owner: `member:${m}`, kind, scope_key: k, secret: mine[k], meta: {} };
    return opts.allowFallback && org && !k ? { owner: "gateway", kind, scope_key: "", secret: org, meta: {} } : null;
  };
  const tool = (o: Record<string, unknown> = {}) => ({ auth_kind: "gitlab_pat", auth_scope_key: "", url: "https://gitlab.com/api/v4/projects/{project_id}/issues", ...o });
  const got = async (mine: Record<string, string>, o: Record<string, unknown> = {}, fallback = false, org: string | null = null) =>
    (await resolveToolSecret("u1", tool(o), fallback, lookup(mine, org, [])))?.secret ?? null;
  await ta("G1 ★ 이름 없는 칸이 비었으면 gitlab.com 칸의 토큰을 쓴다", async () => { assert.equal(await got({ "gitlab.com": "host" }), "host"); });
  await ta("G2 ★ 이름 없는 칸이 먼저다 — 쓰던 사람의 토큰이 바뀌지 않는다", async () => { assert.equal(await got({ "": "default", "gitlab.com": "host" }), "default"); });
  await ta("G3 ★ gitlab.com 이 아닌 주소로는 그 토큰을 내지 않는다", async () => {
    for (const url of ["https://gitlab.corp.invalid/api/v4/projects", "https://gitlab.com.evil.invalid/api", "http://gitlab.com/api/v4", "https://gitlab.com:8443/api", "https://gitlab.com@evil.invalid/", "", null]) {
      assert.equal(await got({ "gitlab.com": "host" }, { url }), null, String(url));
    }
  });
  await ta("G4 칸 이름을 정해 둔 도구 · 다른 앱의 도구는 종전 그대로다", async () => {
    assert.equal(await got({ "gitlab.com": "host" }, { auth_scope_key: "corp" }), null);
    assert.equal(await got({ "gitlab.com": "host" }, { auth_kind: "figma_token" }), null);
  });
  await ta("G5 ★ 내 토큰이 회사 공용 자격보다 먼저다 · 내 것이 없으면 종전처럼 공용", async () => {
    assert.equal(await got({ "gitlab.com": "host" }, {}, true, "org"), "host");
    assert.equal(await got({}, {}, true, "org"), "org");
    assert.equal(await got({}, {}, false, "org"), null, "공용 자격을 쓰면 안 되는 등급에 공용을 준다");
  });
}
