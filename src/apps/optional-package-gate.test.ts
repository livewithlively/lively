import assert from "node:assert/strict";
import test from "node:test";
import type { Capability } from "../capabilities/types.js";
import type { LivelyUser } from "../context.js";
import { createOptionalAppGate } from "./optional-package-gate.js";

test("가져오기를 끄면 외부 호출만 중지하고 연결 해제·권한 회수·공용 봇은 유지한다", async () => {
  let enabled = true;
  const gate = createOptionalAppGate(async id => id !== "connect" || enabled);
  const direct = ["google_drive_search", "github_get_issue", "slack_read_channel", "slack_send_message",
    "ext__notion__search", "ext__Google__list_files"];
  const keep = ["org_app_set_enabled", "me_oauth_disconnect", "me_credential_delete", "org_slack_disconnect",
    "org_connect_unregister", "org_credential_delete", "db_unmask_grant_revoke", "db_audit_list",
    "org_messenger_install_for", "org_messenger_install_complete", "bridge_post", "slack_bridge_call",
    "me_git_credential_get", "session_list", "db_sources", "db_schema", "db_query", "ext__internal__search", "github_private_job"];
  const tools = [...direct, ...keep].map(name => ({ name }));
  const calls: string[] = [];
  const cap = gate.protect({ name: "slack_send_message", handler: async () => calls.push("sent") } as unknown as Capability);
  const send = () => cap.handler({}, {} as LivelyUser, { source: "mcp" });
  assert.deepEqual(await gate.visibleTools(tools), tools);
  await send();
  enabled = false;
  await assert.rejects(send(), /꺼져/);
  assert.deepEqual(calls, ["sent"]);
  for (const name of direct) await assert.rejects(gate.assertEnabled(name), /꺼져/);
  for (const name of keep) await gate.assertEnabled(name);
  assert.deepEqual((await gate.visibleTools(tools)).map(t => t.name), keep);
  const declared = [{ name: "github_get_issue", _meta: { "lively/app": "custom" } }];
  assert.deepEqual(await gate.visibleTools(declared), declared);
  enabled = true;
  await send();
  assert.deepEqual(calls, ["sent", "sent"]);
  assert.deepEqual(await gate.visibleTools(tools), tools);
});

test("가져오기 상태를 못 읽으면 외부 도구만 보류하고 저장소 오류는 노출하지 않는다", async () => {
  const gate = createOptionalAppGate(async () => { throw new Error("unavailable storage"); });
  const internal = [{ name: "ext__office__search" }, { name: "me_credential_delete" }];
  assert.deepEqual(await gate.visibleTools([...internal, { name: "github_get_issue" }]), internal);
  assert.equal(await gate.connectOn(), false);
  await assert.rejects(gate.assertEnabled("github_get_issue"), { message: "가져오기 앱의 상태를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요." });
  for (const tool of internal) await gate.assertEnabled(tool.name);
});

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
  for (const [id, tool] of [["builder", "app_save"], ["passwords", "vault_list"], ["browser", "browser_tabs"], ["previews", "preview_env_list"]]) {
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
    if (id === "previews") {
      assert.equal(await prepare("repo_list")(), "repo_list", "저장소는 미리보기를 쓰지 않는 웍스에도 필요하다");
      assert.ok(names.has("stack_profile_list") && !names.has("repo_list") && !names.has("repo_create"));
      assert.deepEqual(await gate.visibleTools([{ name: "repo_list" }]), [{ name: "repo_list" }]);
    }
    if (id === "passwords") {
      assert.equal(await prepare("browser_tabs")(), "browser_tabs");
      assert.ok(!names.has("browser_fill"));
    }
    if (id === "browser") for (const name of ["vault_list", "vault_save_ask"]) assert.ok(!names.has(name), name);
    state.set(id, true);
    assert.equal(await held(), tool);
    assert.ok(!(await off()).has(tool));
    assert.deepEqual(await gate.visibleTools(original), original);
  }
});

test("암호 관리는 웹 브라우저와 따로 켜고 끄며, 브라우저에 로그인을 넣고 받는 기능은 둘 다 켜져 있어야 한다", async () => {
  const both = ["browser_fill_secret", "browser_capture_secret"], vault = ["vault_list", "vault_save_ask"];
  for (const [off, closed, open] of [["browser", ["browser_status", ...both], vault], ["passwords", [...vault, ...both], ["browser_status", "browser_fill"]]] as const) {
    const gate = createOptionalAppGate(async id => id !== off);
    for (const name of closed) await assert.rejects(gate.assertEnabled(name), /꺼져/, off + " " + name);
    for (const name of [...open, "org_vault_set", "org_app_set_enabled", "org_profile", "session_list"]) await gate.assertEnabled(name);
    assert.deepEqual((await gate.visibleTools([...closed, ...open].map(name => ({ name })))).map(t => t.name), [...open], off);
  }
});
test("대시보드와 가이드의 중지 상태가 공용 설정이나 로그인을 막지 않는다",async () => {
  const gate = createOptionalAppGate(async id => id !== "learn" && id !== "dashboard");
  for (const name of ["learn","dash_people","dash_prefs_set"]) await assert.rejects(gate.assertEnabled(name), /꺼져/);
  for (const name of ["me","me_onboarding_get","org_update_profile","favorites_index"]) await gate.assertEnabled(name);
});
