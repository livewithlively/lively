// AI 계정의 로그인 — 있나 · 어느 계정인가 · 짧은 토큰 빌리기의 시험(#6745). 홈에서 읽는 스크립트는 진짜로 돌려 본다.
//  이게 틀리면: 갱신 토큰이 실행으로 나가거나 · 풀린 로그인을 계속 고르거나 · 잠깐 막힌 것을 «다시 로그인하라» 고 하거나 · 다른 계정으로 바뀐 것을 모른다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Account, Provider } from "./choose.js";
import { CLAUDE_NEED_MS, createLogins, FACT_TTL_MS, HOME_FACTS_JS, isLoginTag, needMsOf, type HomeLogin, type LoginDeps } from "./logins.js";

let n = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}\n${(e as Error).message}`); process.exitCode = 1; } };

const login = (id: string, provider: Provider = "anthropic"): Account => ({ kind: "login", provider, id });
const KEY: Account = { kind: "key", provider: "anthropic", id: "workspace" };
const jwt = (o: unknown): string => `x.${Buffer.from(JSON.stringify(o)).toString("base64url")}.y`;
const NOW = Date.UTC(2026, 11, 23, 3), codex = (leftMs: number, acct = "a1"): string => JSON.stringify({ auth_mode: "chatgpt", tokens: { id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: acct } }), access_token: jwt({ exp: Math.floor((NOW + leftMs) / 1000) }), refresh_token: "r" } });
interface World { secrets: Record<string, { value: string; updatedAt: string }>; home: Record<string, Partial<Record<Provider, HomeLogin>> | Error>; tokens: Record<string, string | null | Error>; now: number; ws: string; asked: string[]; borrowed: Array<[string, Provider, number]>; slow: number }
const world = (o: Partial<World> = {}): World & { l: ReturnType<typeof createLogins> } => {
  const w: World = { secrets: {}, home: {}, tokens: {}, now: NOW, ws: "w1", asked: [], borrowed: [], slow: 0, ...o };
  const none: HomeLogin = { present: false, account: null };
  const d: LoginDeps = {
    now: () => w.now, workspace: () => w.ws, secret: async (id, kind) => w.secrets[`${id}/${kind}`] ?? { value: null, updatedAt: null },
    home: async (m) => { w.asked.push(m); const h = w.home[m]; if (h instanceof Error) throw h; return { anthropic: h?.anthropic ?? none, openai: h?.openai ?? none }; },
    borrow: async (m, p, need) => { w.borrowed.push([m, p, need]); if (w.slow) await new Promise((r) => setTimeout(r, w.slow)); const v = w.tokens[`${m}/${p}`]; if (v instanceof Error) throw v; return v ? { value: v, until: NOW + 9 } : null; },
  };
  return Object.assign(w, { l: createLogins(d) });
};
const at = (kind: string, status = 409): Error => Object.assign(new Error(kind), { status, kind });

await t("1 로그인 — 따로 연결한 것이 있으면 홈을 보지 않는다 · 없으면 홈에서 · 이름표가 붙은 로그인은 홈이 없다 · API 키는 로그인이 아니다", async () => {
  const w = world({ secrets: { "me/claude_setup_token": { value: "tok", updatedAt: "t1" } }, home: { me: { openai: { present: true, account: "acct:1" } } } });
  assert.equal(await w.l.loggedIn(login("me")), true); assert.deepEqual(w.asked, []); assert.equal(await w.l.loggedIn(login("me", "openai")), true); assert.deepEqual(w.asked, ["me"]);
  assert.equal(await w.l.loggedIn(login("other")), false); assert.equal(await w.l.loggedIn(login("own-claude-0123456789abcdef")), false); assert.equal(await w.l.loggedIn(KEY), false); assert.deepEqual(w.asked, ["me", "other"]);
});
await t("2 홈에서 읽은 것은 잠시 기억한다 — 못 읽은 것 · 워크스페이스가 다른 것은 기억을 쓰지 않는다 · 로그인하면 버린다", async () => {
  const w = world({ home: { me: { anthropic: { present: true, account: "acct:1" } } } }); await w.l.loggedIn(login("me")); w.now += FACT_TTL_MS - 1; await w.l.refOf(login("me")); assert.equal(w.asked.length, 1); w.now += 1; await w.l.loggedIn(login("me")); assert.equal(w.asked.length, 2);
  w.l.forget("me"); await w.l.loggedIn(login("me")); assert.equal(w.asked.length, 3); w.ws = "w2"; await w.l.loggedIn(login("me")); assert.equal(w.asked.length, 4);
  const bad = world({ home: { me: new Error("막힘") } }); await assert.rejects(bad.l.loggedIn(login("me"))); await assert.rejects(bad.l.loggedIn(login("me"))); assert.equal(bad.asked.length, 2);
});
await t("3 ★ 계정의 표지 — ChatGPT 는 토큰을 갱신해도 같고 계정이 바뀌면 다르다 · 따로 연결한 Claude 는 연결한 때로 · 홈은 홈의 계정으로 · 토큰은 표지에 없다", async () => {
  const w = world({ secrets: { "me/codex_auth_json": { value: codex(1000), updatedAt: "t1" }, "me/claude_setup_token": { value: "sekrit", updatedAt: "t1" } }, home: { other: { anthropic: { present: true, account: "acct:zz" } } } });
  const a = await w.l.refOf(login("me", "openai")); w.secrets["me/codex_auth_json"] = { value: codex(99_000), updatedAt: "t2" }; assert.equal(await w.l.refOf(login("me", "openai")), a); w.secrets["me/codex_auth_json"] = { value: codex(1000, "a2"), updatedAt: "t2" }; assert.notEqual(await w.l.refOf(login("me", "openai")), a); assert.ok(a && !a.includes("a1"));
  const c = await w.l.refOf(login("me")); assert.ok(c && !c.includes("sekrit")); w.secrets["me/claude_setup_token"] = { value: "tok2", updatedAt: "t9" }; assert.notEqual(await w.l.refOf(login("me")), c);
  assert.equal(await w.l.refOf(login("other")), "acct:zz"); assert.equal(await w.l.refOf(login("own-claude-0123456789abcdef")), null); assert.equal(await w.l.refOf(KEY), null);
});
await t("4 토큰 빌리기 — 따로 연결한 것이 먼저 · 없으면 홈에서 · ChatGPT 는 일이 끝날 때까지 남은 것만", async () => {
  const w = world({ secrets: { "me/claude_setup_token": { value: "tok", updatedAt: "t1" }, "me/codex_auth_json": { value: codex(3600_000), updatedAt: "t1" } }, tokens: { "me/openai": "home-auth", "other/anthropic": "home-tok" } });
  assert.deepEqual(await w.l.lease(login("me"), 1000), { state: "ready", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok" }, until: null }); assert.deepEqual(await w.l.lease(login("me", "openai"), 3599_000), { state: "ready", env: { CODEX_AUTH_JSON: codex(3600_000) }, until: NOW + 3600_000 }); assert.deepEqual(w.borrowed, []);
  assert.deepEqual(await w.l.lease(login("me", "openai"), 3600_000), { state: "ready", env: { CODEX_AUTH_JSON: "home-auth" }, until: NOW + 9 }); assert.deepEqual(await w.l.lease(login("other"), 7), { state: "ready", env: { CLAUDE_CODE_OAUTH_TOKEN: "home-tok" }, until: NOW + 9 }); assert.deepEqual(w.borrowed, [["me", "openai", 3600_000], ["other", "anthropic", 7]]);
  assert.deepEqual(await w.l.lease(KEY, 1), { state: "none" }); assert.deepEqual(await w.l.lease(login("own-codex-0123456789abcdef", "openai"), 1), { state: "none" });
});
await t("5 ★ 다시 로그인해야 하는 것과 잠깐 막힌 것을 가른다", async () => {
  const w = world({ tokens: { "a/anthropic": at("absent"), "b/anthropic": at("unrenewed"), "c/anthropic": at("", 403), "d/anthropic": at("", 503), "e/anthropic": new Error("연결이 끊겼다") } }); const s = async (m: string): Promise<string> => (await w.l.lease(login(m), 1)).state;
  assert.deepEqual([await s("a"), await s("b"), await s("c"), await s("d"), await s("e"), await s("f")], ["none", "none", "none", "pending", "pending", "none"]);
});
await t("6 갱신이 오래 걸리면 «곧 된다» 로 답하고, 겹친 물음은 한 번만 빌린다", async () => {
  const w = world({ tokens: { "me/anthropic": "tok" }, slow: 60 }); const [a, b] = await Promise.all([w.l.lease(login("me"), 1, 10), w.l.lease(login("me"), 1, 1000)]); assert.equal(a.state, "pending"); assert.equal(b.state, "ready"); assert.equal(w.borrowed.length, 1);
});
await t("7 이름표 — 구성원 id 와 헷갈리지 않는다 · 남은 시간은 Codex 만 일이 끝날 때까지 본다", () => {
  for (const id of ["own-claude-0123456789abcdef", "own-codex-0123456789abcdef", "shared-claude-01234567"]) assert.ok(isLoginTag(id), id); for (const id of ["own-claude-1", "sangmin", "shared-codex-01234567", "own-claude-0123456789ABCDEF", "xown-claude-0123456789abcdef"]) assert.ok(!isLoginTag(id), id);
  assert.equal(needMsOf("anthropic", 9999), CLAUDE_NEED_MS); assert.equal(needMsOf("openai", 600), 720_000);
});

await t("8 ★ 홈에서 읽는 스크립트 — 있나와 계정의 표지만 나온다. 토큰 · 이메일 · 계정 번호는 나오지 않는다", () => {
  const home = mkdtempSync(path.join(tmpdir(), "logins-")), put = (f: string, v: unknown): void => { mkdirSync(path.dirname(path.join(home, f)), { recursive: true }); writeFileSync(path.join(home, f), typeof v === "string" ? v : JSON.stringify(v)); };
  const read = (): Record<Provider, HomeLogin> => JSON.parse(execFileSync(process.execPath, ["-e", HOME_FACTS_JS], { input: JSON.stringify({ home }), encoding: "utf8" })) as Record<Provider, HomeLogin>;
  try {
    assert.deepEqual(read(), { anthropic: { present: false, account: null }, openai: { present: false, account: null } });
    put(".claude/.credentials.json", { claudeAiOauth: { accessToken: "sk-access", refreshToken: "sk-refresh" } }); put(".claude.json", { oauthAccount: { accountUuid: "uuid-1234", emailAddress: "me@example.com" } }); put(".codex/auth.json", JSON.parse(codex(1000, "acct-9")));
    const a = read(); assert.ok(a.anthropic.present && a.openai.present && a.anthropic.account && a.openai.account); assert.ok(!/sk-|uuid-1234|example|acct-9/.test(JSON.stringify(a)), JSON.stringify(a));
    //  접근 토큰만 든 파일(중앙이 넣어 준 것)도 로그인으로 본다 · API 키로 쓰는 코덱스는 로그인이 아니다.
    put(".claude/.credentials.json", { claudeAiOauth: { accessToken: "sk-access" } }); put(".codex/auth.json", { auth_mode: "apikey", OPENAI_API_KEY: "sk-key", tokens: { access_token: "sk-old" } }); const b = read(); assert.equal(b.anthropic.present, true); assert.equal(b.openai.present, false);
    put(".claude.json", { oauthAccount: { accountUuid: "uuid-5678" } }); assert.notEqual(read().anthropic.account, a.anthropic.account);
    //  깨진 파일은 «없다» 가 아니다 — 확인하지 못한 것이다.
    put(".claude/.credentials.json", '{"claudeAiOauth":{"accessToken":"sk-broken-secret"'); assert.throws(() => execFileSync(process.execPath, ["-e", HOME_FACTS_JS], { input: JSON.stringify({ home }), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }), (e: Error & { stderr?: string }) => { assert.ok(!/broken|secret/.test(String(e.stderr) + e.message), String(e.stderr)); return true; });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
console.log(`\n${n} 통과`);
