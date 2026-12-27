// 에이전트가 부를 때만 받지 않는 입력(#6818) — 어느 칸을 막고 무엇은 그대로 되나. 저장된 값을 읽어야 아는 것(남의 연결로 모으는 수집기 · 이미 있는 정기 작업)은 access-policy.pg-test 가 진짜 표로 잰다.
//  이게 틀리면: 에이전트가 다른 사람의 이름 · 계정으로 AI 를 돌리거나, 그 사람의 메일함을 읽거나, 확인 없이 앱을 모두에게 내보낸다. 반대로 넓게 막으면 구성원이 하는 보통의 일을 에이전트가 못 한다.
import test from "node:test";
import assert from "node:assert/strict";
import { limitOf, SERVER_JOBS, writesByInput, type Me } from "./agent-limits.js";

const ME: Me = { memberId: "agent-raon", kind: "agent" };
const refused = async (tool: string, args: unknown): Promise<string> => { const r = await limitOf(tool, args, ME); assert.equal(typeof r, "string", `${tool} ${JSON.stringify(args)} 을(를) 받았다`); return String(r); };
const passes = async (tool: string, args: unknown): Promise<void> => assert.equal(await limitOf(tool, args, ME), null, `${tool} ${JSON.stringify(args)}`);

test("★ 켜면 부른 쪽의 이름으로 도는 업무는 준비까지만 한다", async () => {
  for (const t of ["org_distill_duty_local_ensure", "org_distill_duty_figma_ensure", "org_distill_duty_zotero_ensure"]) {
    await refused(t, { enable: true }); await refused(t, { requester: "u1" }); await passes(t, {}); await passes(t, { enable: false }); await passes(t, { requester: "" });
  }
});

test("★ 모두에게 내보내는 것은 확인을 받는 도구로만 — 저장 · 되돌리기와 섞지 않는다", async () => {
  for (const t of ["app_save", "app_revert"]) { assert.match(await refused(t, { app_id: "crm", publish: true }), /app_visibility_set/); await passes(t, { app_id: "crm" }); await passes(t, { app_id: "crm", publish: false }); }
});

test("모두가 접속하는 주소 · 사람들의 작업 폴더 — 그 칸만 막고 나머지는 된다", async () => {
  await refused("org_update_profile", { gateway_url: "https://example.invalid" }); await passes("org_update_profile", { company_name: "새 이름" });
  await refused("workspace_reclaim", { project_id: 1, apply: true }); await passes("workspace_reclaim", { project_id: 1 });
});

test("★ 새 외부 도구 서버는 꺼 둔 채로만 만든다 — 적지 않으면 켜진 채로 생기는 도구다", async () => { await passes("org_mcp_upsert", { name: "wiki", enabled: false }); });

test("막지 않는 도구는 입력을 보지 않는다 · 입력을 읽지 못해도 던지지 않는다", async () => {
  await passes("knowledge_save", { publish: true, requester: "u1", gateway_url: "x" });
  for (const bad of [undefined, null, "x", 3, []]) await passes("app_save", bad);
});

test("★ 까닭과 함께 다른 길을 알린다 — 칸 이름이나 부를 도구가 들어 있다", async () => {
  for (const [t, a, want] of [["org_distill_duty_local_ensure", { enable: true }, /org_distill_duty_upsert/], ["app_save", { publish: true }, /publish 없이/], ["workspace_reclaim", { apply: true }, /apply 없이/], ["org_update_profile", { gateway_url: "x" }, /gateway_url/]] as const) assert.match(await refused(t, a), want, t);
});

test("에이전트가 새로 걸 수 있는 정기 작업은 사람의 신원이 없는 것뿐이다", () => {
  for (const a of ["agent_headless", "agent_inject", "distill_sources_headless", "connector_sync", "node_action", "project_gc", "run_managers"]) assert.equal(SERVER_JOBS.has(a), false, a);
  assert.ok(SERVER_JOBS.has("refresh_all"));
});

test("★ 올리기 주소를 받는 것은 쓰는 일이다 — 받기 주소는 읽는 일이다", () => {
  assert.equal(writesByInput("file_url", { address: "shared/a.txt", method: "PUT" }), true);
  for (const [t, a] of [["file_url", { address: "shared/a.txt" }], ["file_url", { address: "a", method: "GET" }], ["file_url", null], ["knowledge_get", { method: "PUT" }]] as const) assert.equal(writesByInput(t, a), false, `${t} ${JSON.stringify(a)}`);
});
