// 외부 도구 서버에 로그인하면 비어 있는 도구 목록을 받는다(#6921) — 판정과 흐름. 의존을 주입해 «받았나(refresh 호출)» 로 잰다.
//  실행: npm run build && node dist/capabilities/connect-mcp-tools.test.js
//
//  엣지 표(행마다 단언)
//   T1 ★ 기본 서버 · 목록이 비었다(null · 빈 배열) → 로그인한 그 사람의 계정으로 한 번 받는다 · filled
//   T2 ★ 목록이 이미 있다 → 받지 않는다 · kept(구성원의 로그인이 관리자가 받아 둔 목록을 바꾸지 않는다)
//   T3 ★ 기본 서버와 주소 · 이름 · 자격 종류 가운데 하나라도 다르다 → 받지 않는다 · not_preset
//   T4 서버가 없다 · 꺼졌다 · 클라이언트 레인 · 계정 로그인이 아니다 → 받지 않는다 · no_server
//   T5 ★ 받기가 실패하거나 0개가 왔다 → 던지지 않는다 · failed(로그인은 이미 저장됐다)
//   U1 ★ 직접 사용 상태 — 로그인 전 · 로그인 뒤 · 도구 수
//   U2 ★ 켤 수 없는 서버는 null(허용을 권하지 않는다) — 없음 · 꺼짐 · 목록이 빈 비기본 서버
//   W  배선(소스) — 표준 OAuth 콜백 한 자리에서만 · 저장 뒤에 부른다 · 실패가 로그인을 막지 않는다 · 이미 로그인된 사람도 채운다 · 모듈을 불러온다
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { directUseOf, ensureServerTools, presetServer } from "./connect-mcp-tools.js";

let pass = 0, fail = 0;
const t = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e as Error).message.split("\n")[0]}`); }
};
type Row = NonNullable<Awaited<ReturnType<NonNullable<Parameters<typeof directUseOf>[2]>["server"]>>>;
const NOTION: Row = { name: "notion", url: "https://mcp.notion.com/mcp", mode: "proxy", enabled: true, auth_mode: "oauth", auth_kind: "notion_oauth", auth_scope_key: null, tools_snapshot: null };
const run = async (row: Row | null, refresh: () => Promise<{ count: number }> = async () => ({ count: 28 })) => {
  const calls: string[] = [];
  const out = await ensureServerTools("notion", "u1", { server: async () => row, refresh: (n, m) => { calls.push(`${n}/${m}`); return refresh(); } });
  return { out, calls };
};

await t("T1 ★ 기본 서버의 빈 목록을 로그인한 사람의 계정으로 받는다", async () => {
  for (const tools_snapshot of [null, []]) assert.deepEqual(await run({ ...NOTION, tools_snapshot }), { out: "filled", calls: ["notion/u1"] });
});
await t("T2 ★ 이미 있는 목록은 건드리지 않는다", async () => {
  assert.deepEqual(await run({ ...NOTION, tools_snapshot: [{ name: "a" }] }), { out: "kept", calls: [] });
});
await t("T3 ★ 기본 서버와 다르면 받지 않는다", async () => {
  for (const o of [{ url: "https://mcp.notion.com.evil.invalid/mcp" }, { url: null }, { name: "my-notion" }, { auth_kind: "other_oauth" }]) {
    assert.deepEqual(await run({ ...NOTION, ...o }), { out: "not_preset", calls: [] }, JSON.stringify(o));
  }
  assert.equal(presetServer({ name: "slack", url: "https://mcp.slack.com/mcp", auth_kind: "slack_oauth" }), false, "슬랙은 도구를 이 서버로 내지 않는다 — 목록을 받지 않는다");
});
await t("T4 켜진 대리 서버의 계정 로그인이 아니면 할 일이 없다", async () => {
  assert.deepEqual(await run(null), { out: "no_server", calls: [] });
  for (const o of [{ enabled: false }, { mode: "client" as const }, { auth_mode: "bearer" as const }, { auth_kind: null }]) {
    assert.deepEqual(await run({ ...NOTION, ...o }), { out: "no_server", calls: [] }, JSON.stringify(o));
  }
});
await t("T5 ★ 실패는 던지지 않는다", async () => {
  assert.equal((await run(NOTION, async () => { throw new Error("상류 오류"); })).out, "failed");
  assert.equal((await run(NOTION, async () => ({ count: 0 }))).out, "failed", "0개를 받고 채웠다고 한다");
});
const use = (row: Row | null, login = false) => directUseOf("notion", "u1", { server: async () => row, login: async (m, s) => { assert.equal(`${m}/${s.auth_kind}`, "u1/notion_oauth"); return login; } });
await t("U1 ★ 직접 사용 상태", async () => {
  assert.deepEqual(await use(NOTION), { server: "notion", connected: false, tools: 0 });
  assert.deepEqual(await use({ ...NOTION, tools_snapshot: [{ name: "a" }, { name: "b" }] }, true), { server: "notion", connected: true, tools: 2 });
  assert.deepEqual(await use({ ...NOTION, url: "https://proxy.example.invalid/mcp", tools_snapshot: [{ name: "a" }] }), { server: "notion", connected: false, tools: 1 }, "관리자가 주소를 바꾸고 목록을 받아 둔 서버는 쓸 수 있다");
});
await t("U2 ★ 켤 수 없으면 null", async () => {
  assert.equal(await use(null), null);
  assert.equal(await use({ ...NOTION, enabled: false }), null);
  assert.equal(await use({ ...NOTION, url: "https://proxy.example.invalid/mcp" }), null, "★ 허용해도 도구가 생기지 않는 서버를 권한다");
});
await t("W 배선", () => {
  const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");
  const broker = src("org/credentials/oauth-broker.ts");
  assert.equal(broker.match(/await fireServerConsented\(/g)?.length, 1, "★ 부르는 자리가 달라졌다(표준 OAuth 콜백 한 곳)");
  assert.match(broker, /const done = await unlessRetired\(\{ ok: true as const, memberId: p\.m, serverName: p\.s \}\);\s*await fireServerConsented\(p\.s, p\.m\);\s*return done;/, "로그인이 저장되기 전에 부른다");
  assert.match(broker, /await serverConsentedHook\(serverName, memberId\)\.catch\(/, "고리의 실패가 로그인을 막는다");
  assert.match(src("capabilities/oauth-connect.ts"), /if \(r\.authorized\) \{[\s\S]{0,200}await ensureServerToolsSoon\(name, user\.userId\);/, "★ 이미 로그인된 사람은 빈 목록을 채울 길이 없다");
  assert.match(src("apps/providers/connect/capabilities.ts"), /import "\.\.\/\.\.\/\.\.\/capabilities\/connect-mcp-tools\.js";/, "★ 고리에 거는 모듈을 아무도 불러오지 않는다");
  assert.match(src("capabilities/connect-mcp-tools.ts"), /^onServerConsented\(ensureServerToolsSoon\);$/m);
  assert.match(src("capabilities/connect-status.ts"), /app: "notion"[^\n]*useServer: "notion",[\s\S]*app: "linear"[^\n]*useServer: "linear"/);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
