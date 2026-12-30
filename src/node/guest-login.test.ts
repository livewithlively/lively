// 게스트의 홈에 빌린 로그인을 두기(#6745) — 파일 도우미 안에서 도는 글을 실제 node 로 돌린다.
//  이게 틀리면: 사람이 게스트에서 직접 로그인한 것을 덮거나 지운다 · 그 사람이 연결해 둔 MCP 로그인이 사라진다 · 빌린 토큰을 남이 읽는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lvly-guest-login-")));
process.env.LIVELY_MEMBER_HOME_BASE = top; process.env.LIVELY_GUEST_MEMBER = "kim";
const { lendLogin, lentState } = await import("./guest-login.js"), { guestLogins } = await import("./guest-ai.js");
test.after(() => fs.rmSync(top, { recursive: true, force: true }));
const home = path.join(top, "box_kim"), claude = path.join(home, ".claude/.credentials.json"), codex = path.join(home, ".codex/auth.json");
const run = (<T>(_who: string, js: string, input: unknown): Promise<T> => new Promise((ok, no) => { const c = spawn(process.execPath, ["-e", js], { stdio: ["pipe", "pipe", "inherit"] }); let out = ""; c.stdout.on("data", (d) => { out += d; }); c.on("close", () => { try { ok(JSON.parse(out) as T); } catch (e) { no(e as Error); } }); c.stdin.end(JSON.stringify(input)); }));
const C = (accessToken: string) => ({ claudeAiOauth: { accessToken, expiresAt: 9, scopes: ["user:inference"] } }), X = (access_token: string) => ({ auth_mode: "chatgptAuthTokens", tokens: { access_token, id_token: "i", refresh_token: "" } });
const lend = (ai: string, v: unknown) => lendLogin({ ai, file: v === null ? null : JSON.stringify(v) }, run).then((r) => r.state), put = (f: string, v: unknown): void => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v)); }, read = (f: string): unknown => JSON.parse(fs.readFileSync(f, "utf8"));
test.beforeEach(() => { fs.rmSync(home, { recursive: true, force: true }); fs.mkdirSync(home); });

test("★ 로그인이 없으면 두고, 새것이 오면 바꾸고, 거두면 지운다 — 그 사람만 읽을 수 있고 임시 파일이 남지 않는다", async () => {
  for (const [ai, f, a, b] of [["claude", claude, C("T1"), C("T2")], ["codex", codex, X("T1"), X("T2")]] as const) {
    assert.equal(await lentState(ai, run), "none"); assert.equal(await lend(ai, a), "lent"); assert.deepEqual(read(f), a); assert.equal(fs.statSync(f).mode & 0o777, 0o600); assert.equal(fs.statSync(path.dirname(f)).mode & 0o077, 0);
    assert.equal(await lend(ai, b), "lent"); assert.deepEqual(read(f), b); assert.deepEqual((await guestLogins([ai], run as never)).logins, { [ai]: true }, "빌린 것도 로그인된 것으로 본다"); assert.deepEqual(fs.readdirSync(path.dirname(f)).length, 1);
    assert.equal(await lend(ai, null), "none"); assert.equal(fs.existsSync(f), false); assert.equal(await lend(ai, null), "none");
  }
});
test("★ 사람이 여기서 직접 로그인한 것은 덮지도 지우지도 않는다 — 갱신 토큰이 있거나 API 키다", async () => {
  for (const [ai, f, own, mine] of [["claude", claude, { claudeAiOauth: { accessToken: "A", refreshToken: "R" } }, C("T")], ["codex", codex, { auth_mode: "chatgpt", tokens: { access_token: "A", refresh_token: "R" } }, X("T")], ["codex", codex, { OPENAI_API_KEY: "k" }, X("T")]] as const) {
    put(f, own); assert.equal(await lend(ai, mine), "own"); assert.equal(await lend(ai, null), "own"); assert.equal(await lentState(ai, run), "own"); assert.deepEqual(read(f), own);
  }
});
test("앞서 «chatgpt» 라고 적어 빌려준 것(#6999 전)도 빌린 것으로 알고 새 모양으로 바꾼다", async () => {
  put(codex, { ...X("T"), auth_mode: "chatgpt" }); assert.equal(await lentState("codex", run), "lent"); assert.equal(await lend("codex", X("T")), "lent"); assert.deepEqual(read(codex), X("T"));
});
test("★ 그 사람이 게스트에서 연결한 MCP 의 로그인은 남긴다", async () => {
  const mcp = { mcpOAuth: { notion: { accessToken: "m" } } }; put(claude, mcp); assert.equal(await lentState("claude", run), "none"); assert.equal(await lend("claude", C("T1")), "lent"); assert.deepEqual(read(claude), { ...mcp, ...C("T1") });
  assert.equal(await lend("claude", null), "none"); assert.deepEqual(read(claude), mcp); assert.equal(fs.statSync(claude).mode & 0o777, 0o600);
});
test("읽을 수 없는 파일은 그대로 두고 못 했다고 말한다 · 모르는 AI 는 받지 않는다", async () => {
  put(claude, "{깨짐"); await assert.rejects(lend("claude", C("T")), /다루지 못했습니다/); assert.equal(fs.readFileSync(claude, "utf8"), "{깨짐"); await assert.rejects(lend("grok", C("T")), /지원하지 않는/);
});

test("새 격리는 실제로 빌린 코덱스 계정의 목록만 쓰고, 자체 목록이 생기거나 로그인이 바뀌면 쓰지 않는다", async () => {
  const { guestCodexMenu } = await import("./guest-login.js");
  const menu = { models: ["new-model"], efforts: { "new-model": ["high"] } };
  const args = { ai: "codex", file: JSON.stringify(X("one")), menu: { ...menu, models: ["new-model", "$bad"] } };
  await lendLogin(args, run);
  assert.deepEqual(guestCodexMenu(null), menu);
  const { withTenant } = await import("../org/tenant-context.js");
  assert.equal(withTenant({ id: "other", slug: "other" }, () => guestCodexMenu(null)), null);
  const local = { models: ["local"], efforts: {} };
  assert.deepEqual(guestCodexMenu(local), local);
  await lend("codex", null);
  assert.equal(guestCodexMenu(null), null);
  put(codex, { tokens: { refresh_token: "own" } });
  await lendLogin(args, run);
  assert.equal(guestCodexMenu(null), null);
});
