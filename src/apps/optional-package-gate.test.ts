import assert from "node:assert/strict";
import test from "node:test";
import type { Capability } from "../capabilities/types.js";
import type { LivelyUser } from "../context.js";
import { createOptionalAppGate } from "./optional-package-gate.js";

test("선택 앱을 끄면 이미 등록한 호출과 다음 도구 목록에서 함께 차단한다", async () => {
  const state = new Map<string, boolean>();
  const gates: { names: readonly string[]; on: () => Promise<boolean> }[] = [];
  const gate = createOptionalAppGate(async id => state.get(id) !== false);
  gate.register((names, on) => gates.push({ names, on }));
  const off = async () => {
    const hidden = new Set<string>();
    for (const entry of gates) if (!(await entry.on())) for (const tool of entry.names) hidden.add(tool);
    return hidden;
  };
  const actor = { userId: "member", sessionCredential: { sessionId: "running" } } as unknown as LivelyUser;
  const observed: string[] = [];
  const fake = (name: string) => ({
    name, handler: async () => { observed.push(name); return name; },
  } as unknown as Capability);
  const prepare = (name: string) => {
    const wrapped = gate.protect(fake(name));
    return () => wrapped.handler({}, actor, { source: "mcp" });
  };
  const ordinary = prepare("session_list");
  const restore = prepare("org_app_set_enabled");
  const vaultSwitch = prepare("org_vault_set");
  const old = prepare("browser_fill_secret");
  for (const [id, tool] of [["builder", "app_save"], ["passwords", "vault_list"], ["browser", "browser_tabs"], ["previews", "repo_list"]]) {
    const held = prepare(tool);
    const original = [{ name: tool }, { name: "session_list" }];
    assert.equal(await held(), tool);
    state.set(id, false);
    const before = observed.length;
    await assert.rejects(held(), /꺼져/);
    assert.equal(observed.length, before);
    const names = await off();
    assert.ok(names.has(tool));
    assert.deepEqual(await gate.visibleTools(original), [{ name: "session_list" }]);
    assert.equal(original.length, 2);
    assert.equal(names.has("org_app_set_enabled"), false);
    assert.equal(names.has("org_vault_set"), false);
    assert.equal(names.has("session_list"), false);
    assert.equal(await ordinary(), "session_list");
    assert.equal(await restore(), "org_app_set_enabled");
    assert.equal(await vaultSwitch(), "org_vault_set");
    if (id === "browser" || id === "passwords") {
      assert.equal(names.has("browser_fill_secret"), true);
      await assert.rejects(old(), /꺼져/);
    }
    if (id === "passwords") {
      assert.equal(await prepare("browser_tabs")(), "browser_tabs");
      assert.ok(!names.has("browser_fill"));
    }
    state.set(id, true);
    assert.equal(await held(), tool);
    assert.ok(!(await off()).has(tool));
    assert.deepEqual(await gate.visibleTools(original), original);
  }
});
