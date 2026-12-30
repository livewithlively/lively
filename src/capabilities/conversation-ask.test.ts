// conversation_ask 의 문 — 실행 토큰만 부르고, 사람의 세션 · 좁은 토큰은 막힌다(#6667). 물음의 흐름은 agent-runtime/runtime.pg-test(Q1~Q11)가 잰다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { LivelyUser } from "../context.js";
import { RUN_ONLY_TOOLS } from "../agent-runtime/contract.js";
import { conversationAskCapabilities } from "./conversation-ask.js";

const cap = conversationAskCapabilities[0]!;
const ask = { question: "어느 쪽?", options: [{ label: "가안" }, { label: "나안" }] };
const user = (run?: unknown): LivelyUser => ({ userId: "u1", email: "", scopes: ["memory"], projects: ["*"], ...(run ? { run } : {}) }) as unknown as LivelyUser;
const status = async (u: LivelyUser): Promise<number | string> => { try { await cap.handler(ask, u); return "ok"; } catch (e) { return (e as { status?: number }).status ?? String((e as Error).message).slice(0, 60); } };

assert.equal(await status(user()), 403, "사람의 세션은 부르지 못한다");
assert.equal(await status(user({ ws: "w", run: "r1", grant: "g1" })), 403, "허용 하나만 되는 좁은 토큰도 부르지 못한다");
assert.notEqual(await status(user({ ws: "w", run: "r1" })), 403, "실행 토큰은 문을 지난다(DB 가 없는 시험이라 그 뒤에서 멈춘다)");
console.log("ok  실행 토큰만 부른다");

const options = (n: number): boolean => z.object(cap.input as z.ZodRawShape).safeParse({ question: "어느 쪽?", options: Array.from({ length: n }, (_, i) => ({ label: `${i}안` })) }).success;
assert.deepEqual([1, 2, 25, 26].map(options), [false, true, true, false], "보기는 둘부터 스물다섯까지 — 하나뿐이면 고를 것이 없다");
console.log("ok  보기는 둘 이상이다");

assert.ok(RUN_ONLY_TOOLS.includes(cap.name));
const relay = conversationAskCapabilities.find(c => c.name === "conversation_agent")!;
assert.ok(RUN_ONLY_TOOLS.includes(relay.name));
for (const u of [user(), user({ ws: "w", run: "r1", grant: "g1" })]) {
  await assert.rejects(async () => relay.handler({ mode: "list" }, u), { status: 403 });
}
const transport = readFileSync(new URL("../../src/boot/mcp-transport.ts", import.meta.url), "utf8");
const filters = readFileSync(new URL("../../src/mcp/current-tools.ts", import.meta.url), "utf8");
assert.match(transport, /const user = \(req as [^\n]+\)\.auth\?\.extra;\s*const overrides = await currentOverrides\(user,\s*true\);/);
assert.match(transport, /buildServer\(overrides, alwaysLoad,/);
assert.match(filters, /if \(!user\?\.run\) for \(const name of RUN_ONLY_TOOLS\) gated\.add\(name\);/, "실행 토큰이 아니면 도구 목록에서 뺀다");
assert.match(filters, /return withToolsOff\(overrides,\s*gated\) \?\? overrides;/);
console.log("ok  사람의 세션 도구 목록에 싣지 않는다");
