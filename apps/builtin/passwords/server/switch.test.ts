// 암호 관리를 끈 워크스페이스(#5918, #6283) — 꺼지면 이 앱의 주소와 도구가 없는 것과 같다. 스위치의 읽기 · 화면은 scripts/vault-switch.test.mjs 가 본다.
//   S3 사람 주소 전부 → 사람 확인보다 먼저 404 not_enabled · 켜져 있으면 전부 사람 확인을 먼저 지난다
//   S4 AI 도구 전부 → 처리기가 404 not_enabled · 세션의 도구 목록에서도 스위치를 따른다 · 관리 도구(org_vault_set)는 다시 켜야 하므로 열려 있다
//   S5 스위치 바꾸기: 앱의 자격 403 · enabled 가 불린이 아니면 400 · MCP 에 없음 · 켜면 이 앱만 깐다 · 못 깔아도 스위치는 켜진 채
//   S6 「이 주소의 로그인이 있나」 → 모름(null). 표를 읽지 않는다
import assert from "node:assert/strict";
import test from "node:test";
import type { BuiltinRequest } from "../../../../src/apps/builtin-contract.js";
import type { LivelyUser } from "../../../../src/context.js";
import { HUMAN_ONLY } from "./gate.js";
import createServer from "./index.js";

const { livelyFor } = await import(new URL("../../../../dist/apps/builtin-servers.js", import.meta.url).href) as typeof import("../../../../src/apps/builtin-servers.js");
const real = await livelyFor("passwords");

const calls: string[] = [];
let on = false, install: () => Promise<"installed"> = async () => "installed";
const noDb = { query: () => { throw new Error("표를 읽었다"); } } as unknown as typeof real.db;
const server = await createServer({
  ...real, db: noDb,
  vaultSwitch: { on: async () => on, set: async (enabled, actor) => { calls.push(`set ${enabled} ${actor}`); on = enabled; return { enabled, changed: true }; } },
  installBuiltin: async (id) => { calls.push(`install ${id}`); return install(); },
});
const tools = server.tools ?? [];
const offError = (e: Error & { status?: number; body?: unknown }): boolean => { assert.deepEqual([e.status, e.body], [404, { code: "not_enabled" }], e.message); return true; };

/** 모든 주소를 이 사람으로 부른다. 표를 읽으면 noDb 가 던지므로, 거절이 표보다 앞서는지도 함께 본다. */
async function everyRoute(user: LivelyUser | undefined, refused: (e: Error & { status?: number }) => boolean): Promise<void> {
  assert.ok((server.routes ?? []).length >= 23, "라우트가 실려 있다");
  for (const { method, path, handle } of server.routes ?? []) {
    const req: BuiltinRequest = { method, path, params: { id: "1" }, query: {}, headers: {}, body: {}, member: null, user: user as LivelyUser };
    await assert.rejects(async () => handle(req), refused, `${method} ${path}`);
  }
}

test("S3 꺼지면 모든 주소가 사람 확인보다 먼저 404 다", () => everyRoute(undefined, offError));

test("S3 켜져 있으면 모든 주소가 AI 의 토큰을 표를 읽기 전에 거절한다", async () => {
  on = true;
  try { await everyRoute({ userId: "alice", tokenSource: "static" } as LivelyUser, (e) => e.status === 403 && e.message === HUMAN_ONLY); }
  finally { on = false; }
});

test("S4 꺼지면 AI 도구가 모두 404 이고, 도구 목록도 스위치를 따른다", async () => {
  const ai = tools.filter((t) => t.expose.mcp);
  assert.deepEqual(ai.map((t) => t.name).sort(), ["browser_fill_secret", "vault_list", "vault_save_ask"]);
  for (const t of ai) await assert.rejects(t.handler({}, { userId: "alice", tokenSource: "session" } as LivelyUser), offError, t.name);
  assert.equal(await server.toolsOn?.(), false);
});

test("S6 꺼지면 로그인이 있는지는 모름이다", async () => {
  assert.equal(await server.functions?.loginSavedFor?.({ member: "alice", url: "https://github.com/" }), null);
});

test("S5 스위치 바꾸기", async () => {
  const set = tools.find((t) => t.name === "org_vault_set");
  assert.ok(set);
  assert.deepEqual([set.scope, set.expose.mcp], ["admin", false]);
  assert.deepEqual((set.expose.rest || []).map((r) => [r.method, r.paths]), [["POST", ["/api/ui/org/vault"]]]);
  const admin = { userId: "root" } as LivelyUser;
  await assert.rejects(set.handler({ enabled: true }, { ...admin, appId: "x" }), (e: Error & { status?: number }) => e.status === 403);
  for (const bad of ["true", 1, null, undefined]) await assert.rejects(set.handler({ enabled: bad }, admin), (e: Error & { status?: number }) => e.status === 400, String(bad));
  assert.deepEqual(calls, [], "거절한 요청은 아무것도 바꾸지 않는다");
  assert.deepEqual(await set.handler({ enabled: true }, admin), { enabled: true, changed: true, app: "installed" });
  assert.deepEqual(calls.splice(0), ["set true root", "install passwords"]);
  install = async () => { throw new Error("디스크 없음"); };
  assert.deepEqual(await set.handler({ enabled: true }, admin), { enabled: true, changed: true, app: "failed" });
  assert.deepEqual(await set.handler({ enabled: false }, admin), { enabled: false, changed: true, app: null });
  assert.deepEqual(calls, ["set true root", "install passwords", "set false root"], "끌 때는 깔지 않는다");
});
