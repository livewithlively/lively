// #6707 — 게스트가 구성원 홈에 심을 키트의 재료를 서버에서 받는 길
import { test } from "node:test";
import assert from "node:assert/strict";
import { guestKitDeps } from "./guest-kit.js";

type Call = { url: string; method: string; auth: string | null };
const on = (answer: (c: Call) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const request = (async (url: string, o: RequestInit = {}) => { const c = { url, method: o.method ?? "GET", auth: new Headers(o.headers).get("authorization") }; calls.push(c); return answer(c); }) as unknown as typeof fetch;
  return { calls, deps: guestKitDeps({ gateway: "https://acme.test/", nodeToken: "lvk_node", member: "kim", request }) };
};

test("묶음과 토큰을 노드 토큰으로 받는다", async () => {
  const { calls, deps } = on((c) => (c.method === "POST" ? Response.json({ token: "lvk_member" }) : new Response(new Uint8Array([1, 2, 3]))));
  assert.equal(await deps.mintToken("kim", [], "kim"), "lvk_member");
  assert.deepEqual([...await deps.buildBundle()], [1, 2, 3]);
  assert.deepEqual(calls, [{ url: "https://acme.test/node/guest-kit", method: "POST", auth: "Bearer lvk_node" }, { url: "https://acme.test/node/guest-kit", method: "GET", auth: "Bearer lvk_node" }]);
});
test("거절당했거나 이상한 답이면 심지 않는다", async () => {
  const no = on(() => new Response("", { status: 403 })).deps;
  await assert.rejects(no.mintToken("kim", [], "kim"), /403/); await assert.rejects(no.buildBundle(), /403/);
  for (const token of [undefined, "", "x", 7]) await assert.rejects(on(() => Response.json({ token })).deps.mintToken("kim", [], "kim"), /token/);
});
test("이 기기의 주인에게만 심는다", async () => {
  const { deps } = on(() => new Response(""));
  assert.ok(await deps.getMember("kim")); assert.equal(await deps.getMember("lee"), null);
});
test("서버가 거절한 토큰만 버린다. 답을 받지 못하면 심어 둔 것을 그대로 쓴다", async () => {
  const status = (s: number) => on(() => new Response("", { status: s }));
  const ok = status(200); assert.equal(await ok.deps.alive("lvk_a\n"), true); assert.deepEqual(ok.calls[0], { url: "https://acme.test/api/ui/me", method: "GET", auth: "Bearer lvk_a" });
  assert.equal(await status(401).deps.alive("lvk_a"), false); assert.equal(await status(503).deps.alive("lvk_a"), true); assert.equal(await status(200).deps.alive(""), false);
  assert.equal(await on(() => { throw new Error("offline"); }).deps.alive("lvk_a"), true);
});
