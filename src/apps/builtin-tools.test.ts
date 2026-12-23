// 기본 앱의 도구를 표면에 싣기(#6759) — 등록부에 들어가고, 앱이 정한 조건이 거짓이면 세션의 도구 목록에서만 빠진다.
import assert from "node:assert/strict";
import test from "node:test";
import { registry } from "../capabilities/index.js";
import type { Capability } from "../capabilities/types.js";
import { gatedOffToolNames } from "../mcp/mcp-surface.js";
import { setBuiltinServersForTest } from "./builtin-servers.js";
import { joinAppTools } from "./builtin-tools.js";

const tool = (name: string, mcp: boolean): Capability => ({ name, title: name, description: name, scope: "memory", input: {}, expose: { mcp, rest: false }, handler: async () => null });

test("toolsOn 은 MCP 도구에만 걸리고, 적지 않은 앱의 도구는 늘 보인다", async () => {
  let on = false;
  setBuiltinServersForTest([
    { id: "gated", server: { tools: [tool("zz_gated", true), tool("zz_admin", false)], toolsOn: async () => on } },
    { id: "plain", server: { tools: [tool("zz_plain", true)] } },
  ]);
  await joinAppTools();
  for (const name of ["zz_gated", "zz_admin", "zz_plain"]) assert.ok(registry.has(name), name);
  const mine = async (): Promise<string[]> => [...await gatedOffToolNames()].filter((n) => n.startsWith("zz_"));
  assert.deepEqual(await mine(), ["zz_gated"]);
  on = true;
  assert.deepEqual(await mine(), []);
});
