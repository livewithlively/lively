import assert from "node:assert/strict";
import { test } from "node:test";
import { requireConnectionOwner, requireScheduleOwner } from "./member-operation.js";

const personal = (id: string) => ({ token_source: "member:" + id });
const owner = async (ref: string) => ref === "mine" ? "me" : ref === "theirs" ? "another" : null;

test("개인 연결은 본인만 켜고 조회 범위와 동기화 간격을 정할 수 있다", () => {
  requireConnectionOwner("me", { config: personal("me"), enabled: true }, undefined);
  requireConnectionOwner("me", { config: {}, enabled: true }, personal("me"));
  requireConnectionOwner("me", { enabled: false }, personal("another"));
  requireConnectionOwner("me", { enabled: true }, { token_source: "workspace" });
  assert.throws(() => requireConnectionOwner("", {}, undefined), { status: 401 });
  assert.throws(() => requireConnectionOwner("me", { config: personal("") }, undefined), { status: 403 });
  for (const patch of [
    { enabled: true }, { config: personal("me") }, { config: { token_source: "" } }, { secrets: {} },
    { output_mode: "other" }, { output_config: {} }, { preset_key: "other" }, { sync_interval_sec: 10 },
  ]) assert.throws(() => requireConnectionOwner("me", patch, personal("another")), { status: 403 });
});

test("명시한 실행자와 본인 세션만 허용하고 소유권을 확인하지 못하면 중단한다", async () => {
  const inject = (session: string) => ({ action: "agent_inject", params: { session } });
  await requireScheduleOwner("me", inject("mine"), owner);
  for (const ref of ["", "theirs", "missing"]) {
    await assert.rejects(requireScheduleOwner("me", inject(ref), owner), { status: 403 });
  }
  await assert.rejects(requireScheduleOwner("me", inject("mine"), async () => { throw new Error("조회 실패"); }), /조회 실패/);
  await assert.rejects(requireScheduleOwner("", inject("mine"), owner), { status: 401 });
  await requireScheduleOwner("me", { action: "agent_headless", params: { requester: " me " } }, owner);
  await assert.rejects(requireScheduleOwner("me", { action: "agent_headless", created_by: "another" }, owner), { status: 403 });
  await assert.rejects(requireScheduleOwner("me", { action: "agent_headless", params: { requester: "another" } }, owner), { status: 403 });
});
