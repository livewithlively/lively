// 에이전트에게 저절로 켜지는 도구(#6666 → #6818) — 구성원의 AI 가 쓰는 도구를 그대로 받으므로 새 도구가 저절로 들어온다. 적는 도구가 늘면 여기서 걸린다.
//  이게 틀리면: 사람이 있어야 끝나는 일이나 남의 이름으로 도는 일을 에이전트가 받거나, 구성원이 쓰는 도구가 까닭 없이 에이전트에게서 빠진다. 실행 때의 세기(맡긴 사람 · 워크스페이스 설정 ·
//   바깥 앱 · 책임자가 뺀 것)는 access-policy.pg-test 의 L 이 잰다.
import test from "node:test";
import assert from "node:assert/strict";
import { RUN_ONLY_TOOLS } from "../../agent-runtime/contract.js";
import { joinAppTools } from "../../apps/builtin-tools.js";
import { ROLE_GRANTS, permits, runGrants } from "../../auth/permissions.js";
import { buildToolCandidates } from "../../capabilities/index.js";
import { installedOperation } from "../../capabilities/operation-catalog.js";
import { RECORD_MCP_TOOL_NAMES } from "../../capabilities/record-spec.js";
import { setToolCandidates, toolCandidates, type ToolCandidate } from "../../mcp/mcp-surface.js";
import { ALWAYS_TOOLS } from "./access-spec.js";
import { LIMITED_TOOLS } from "./agent-limits.js";
import { LEFT_OUT, agentToolNames, narrowToolAllowed, whyLeftOut } from "./agent-tools.js";
import { CONFIRM_ONLY } from "./confirm-tools.js";
import { NOT_BY_DEFAULT, askerOf, entrusterOf } from "./member-tools.js";

await joinAppTools();   // 기본 앱이 내는 도구까지 본다
setToolCandidates(buildToolCandidates());
const member = { grants: ROLE_GRANTS.member, scopes: [] }, agent = { grants: runGrants(ROLE_GRANTS.member), scopes: [] };
const usable = (who: typeof member, c: ToolCandidate): boolean => permits(who, c.scope ?? (c.kind === "db" ? "db" : null), c.need ?? null);
const members = toolCandidates().filter((c) => c.defaultExposed && usable(member, c));

//  살펴보고 저절로 켜도 된다고 정한 적는 도구. 구성원의 세션에서 되는 일이고, 되돌릴 수 있거나 입력을 제한했고(agent-limits), 다른 사람의 이름 · 계정으로 돌지 않는다.
const REVIEWED = `activity_log agent_memory_pin app_folder_limit_set app_operation_write app_publish_preview app_revert app_save app_server_idle_set app_server_resume app_server_stop app_spec category_create
  category_edge_remove category_edge_set category_group_upsert category_set_repos category_update cron_run_now cron_set domainmap_ingest
  feed_target_create feed_target_drain feed_target_set_categories feed_target_update knowledge_comment_post knowledge_comment_reaction knowledge_link knowledge_link_category knowledge_move knowledge_propose_category
  knowledge_save knowledge_set_fields knowledge_set_lifecycle knowledge_set_searchable knowledge_set_title knowledge_set_wiki map_code_unit me_credential_verify org_alert_test
  org_app_set_enabled org_app_tools_set_write org_collector_discover org_collector_preset_upsert org_collector_preview org_collector_sync_run org_collector_upsert
  org_connector_discover org_connector_run_cancel org_connector_sync_run org_connector_upsert org_distill_duty_category_upsert org_distill_duty_figma_ensure
  org_distill_duty_local_ensure org_distill_duty_requeue org_distill_duty_tune org_distill_duty_upsert org_distill_duty_zotero_ensure org_embeddings_backfill
  org_embeddings_backfill_pause org_embeddings_chunk_search org_injection_update org_manager_finding_report org_manager_finding_resolve org_manager_findings_apply org_manager_run
  org_manager_upsert org_mcp_refresh org_mcp_upsert org_pipeline_run_now org_project_embeddings_backfill org_update_profile org_wiki_repo_ensure project_archive_v6
  project_create_v6 project_folder_create_v6 project_folder_update_v6 project_link_category_v6 project_link_knowledge_v6 project_link_project_v6 project_list_create_v6
  project_list_set_folder_v6 project_list_set_settings_v6 project_list_update_v6 project_session_bind_v6 project_session_tasks_set_v6 project_set_categories_v6 project_set_list_v6 project_set_repos_v6 project_set_status_v6
  project_status_template_create_v6 project_status_template_set_default_v6 project_status_template_update_v6 project_update_v6 source_link_knowledge source_save
  store_insert store_sql store_sql_batch store_update task_checklist_v6 task_comment_reaction_v6 task_comment_v6 task_create_v6 task_field_create_v6 task_field_update_v6
  task_field_value_set_v6 task_links_v6 task_set_status_v6 task_tag_update_v6 task_tags_v6 task_time_v6 task_update_v6 workspace_reclaim`.split(/\s+/).sort();

test("★ 저절로 켜지는 «적는 도구» 는 살펴본 것뿐이다 — 새 도구가 늘었으면 REVIEWED 에 넣거나, 에이전트가 하면 안 되는 일이면 agent-tools 의 LEFT_OUT 에 까닭과 함께, 되돌릴 수 없는 일이면 confirm-tools 에 넣는다", async () => {
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES);
  const writes = members.filter((c) => can.has(c.name) && !NOT_BY_DEFAULT.has(c.name) && c.mutates !== false).map((c) => c.name).sort();
  // 기억 검토는 리더의 독립 업무, 받은 의견은 그 담당의 독립 업무에서만 쓴다. 실제 범위는 agent-memory.pg-test가 확인한다.
  assert.deepEqual([...RUN_ONLY_TOOLS].sort(), ["access_request", "agent_memory_feedback", "agent_memory_progress", "agent_memory_review", "conversation_agent", "conversation_ask"]);
  assert.deepEqual(writes.filter(name => RUN_ONLY_TOOLS.includes(name)), ["agent_memory_feedback", "agent_memory_review"]);
  assert.deepEqual(writes.filter(name => !RUN_ONLY_TOOLS.includes(name)), REVIEWED);
  assert.equal(can.has("agent_memory_leader"), false, "리더 지정은 관리자만 할 수 있다");
});

test("설치 앱 변경은 읽기 전용 대화와 앱 자체의 자격으로 실행할 수 없다", async () => {
  const write = installedOperation(true);
  assert.equal(write.name, "app_operation_write");
  assert.equal(write.mutates, true);
  const caller = { ...member, userId: "member", email: "", projects: [] };
  const args = { app: "sample", name: "save", contract: "a".repeat(16), release: "b".repeat(24), request_id: "first" };
  // 요청 번호가 다르면 실행기로 넘어가기 전에 멈춘다. 읽기 전용·앱 자격이면 이 비교 전부터 거절한다.
  const ctx = { source: "mcp", requestKey: "second" };
  await assert.rejects(write.handler(args, caller, ctx), { status: 400, body: { code: "invalid_request_key" } });
  await assert.rejects(write.handler(args, caller, { ...ctx, readOnly: true }), { status: 403 });
  await assert.rejects(write.handler(args, { ...caller, appId: "sample" }, ctx), { status: 403 });
  await assert.rejects(write.handler(args, { ...caller, appServer: true }, ctx), { status: 403 });
});

test("★ 구성원의 AI 가 쓰는 도구는 에이전트도 쓴다 — 빠지는 것에는 모두 까닭이 있다(#6818)", async () => {
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES), records = new Set<string>([...RECORD_MCP_TOOL_NAMES, ...ALWAYS_TOOLS]);
  const missing = members.filter((c) => !can.has(c.name) && !records.has(c.name) && !CONFIRM_ONLY.has(c.name));
  assert.deepEqual(missing.filter((c) => !whyLeftOut(c.name)).map((c) => c.name), [], "까닭 없이 빠졌다");
  assert.deepEqual(members.filter((c) => can.has(c.name) && !usable(agent, c)).map((c) => c.name), [], "가졌다고 보이는데 부르면 거절된다");
  assert.ok(members.length > 400 && missing.length < members.length / 3, `${members.length} 가운데 ${missing.length} 개가 빠졌다`);
});

test("빼는 목록의 이름은 모두 실제로 있는 도구이고 한 번씩만 적는다 — 이름이 바뀌어 막기가 헛돌지 않게", () => {
  const real = new Set(toolCandidates().map((c) => c.name)), named = LEFT_OUT.flatMap((l) => l.names);
  assert.deepEqual(named.filter((n) => !real.has(n)), []); assert.equal(new Set(named).size, named.length);
  for (const l of LEFT_OUT) {
    assert.ok(l.why.length > 10 && !/[a-z]+_[a-z]+/.test(l.why), l.why);
    for (const p of l.starts ?? []) assert.ok([...real].some((n) => n.startsWith(p)), `${p} 로 시작하는 도구가 없다`);
    for (const n of l.except ?? []) { assert.ok(real.has(n), n); assert.equal(whyLeftOut(n), null, n); }
  }
});

test("어느 실행이나 갖는 도구는 고르는 목록에 없다 — 설정 화면이 끌 수 있는 것처럼 보이지 않게", async () => {
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES), names = new Set(toolCandidates().map((c) => c.name));
  assert.deepEqual(ALWAYS_TOOLS.filter((n) => can.has(n) || !names.has(n)), []);
});

test("입력을 제한하는 도구는 모두 에이전트가 가질 수 있는 도구다 — 이름이 바뀌어 제한이 헛돌지 않게", async () => {
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES);
  assert.deepEqual(LIMITED_TOOLS.filter((n) => !can.has(n) && !CONFIRM_ONLY.has(n)), []);
});

test("★ 다른 조직 사람이 보는 자리에는 넓히기 전의 도구만 있다 — 설정 · 앱 · 정기 작업을 고치는 도구가 들어오지 않는다", async () => {
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES), here = members.filter((c) => can.has(c.name) && narrowToolAllowed(c.name, c.mutates === false));
  assert.deepEqual(here.filter((c) => c.mutates !== false && !/^(knowledge|source|project|task|activity)_|^session_move$/.test(c.name)).map((c) => c.name), []);
  assert.deepEqual(here.filter((c) => /^(me|app|store|browser|run|preview_env|delegate|workspace|bridge)_|(_delete|_purge|_trash|_restore|_remove)(_v6)?$/.test(c.name)).map((c) => c.name), []);
});

test("저절로 주지 않는 것도 에이전트가 가질 수는 있는 도구다 — 이름이 바뀌어 막기가 헛돌지 않게", async () => {
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES);
  assert.deepEqual([...NOT_BY_DEFAULT].filter((n) => !can.has(n)), []);
});

test("맡긴 쪽 — 사람 · 정해 둔 업무 · 바깥 신호", () => {
  type Actor = Parameters<typeof askerOf>[0]["actor"];
  const who = (o: Partial<Actor> = {}): Actor => ({ system: "slack", externalId: "U1", kind: "person", memberId: "u1", standing: "member", assurance: "matched", displayName: "하나", ...o });
  const asker = (r: Parameters<typeof askerOf>[0]): ReturnType<typeof askerOf> => askerOf(r, "raon");
  assert.deepEqual(asker({ actor: who(), trigger: "message", createdBy: null }), { member: "u1" }, "이메일로만 이어진 구성원도 구성원이다");
  for (const x of [{ standing: "colleague" as const }, { standing: "external" as const }, { standing: "unknown" as const }, { memberId: null }, { kind: "bot" as const }]) assert.equal(asker({ actor: who(x), trigger: "message", createdBy: null }), "outside", JSON.stringify(x));
  const auto = who({ system: "lively", kind: "automation", memberId: null });
  assert.equal(asker({ actor: auto, trigger: "schedule", createdBy: null }), "itself", "만든 사람이 없는 정해 둔 업무는 에이전트 자신의 리듬이다");
  assert.deepEqual(asker({ actor: auto, trigger: "schedule", createdBy: "u2" }), { member: "u2" }); assert.equal(asker({ actor: auto, trigger: "event", createdBy: "u2" }), "outside", "★ 경로를 만든 사람의 도구를 봇의 글이 썼다");
  assert.equal(asker({ actor: auto, trigger: "event", createdBy: null }), "outside", "★ 누가 보냈는지 모르는 신호가 구성원의 도구를 열었다");
  //  책임자가 이름으로 지정한 봇의 글은 이 에이전트의 정해 둔 업무다 — 이 에이전트의 것일 때만.
  const watched = who({ system: "lively", externalId: "agent:raon", kind: "automation", memberId: null });
  assert.equal(asker({ actor: watched, trigger: "event", createdBy: "u2" }), "itself"); assert.equal(askerOf({ actor: watched, trigger: "event", createdBy: "u2" }, "liv"), "outside", "★ 다른 에이전트의 신호가 이 에이전트의 일이 됐다");
});

test("★ 일을 맡긴 사람 — 말을 건 구성원, 에이전트의 정해 둔 업무면 책임자. 구성원이 아닌 쪽이 맡긴 일이면 없다", () => {
  const person = { system: "slack", externalId: "U1", kind: "person", memberId: "u1", standing: "member", assurance: "matched", displayName: "하나" } as const, auto = { ...person, system: "lively", kind: "automation", memberId: null } as const;
  assert.equal(entrusterOf({ actor: person, trigger: "message", createdBy: null }, "raon", "boss"), "u1");
  assert.equal(entrusterOf({ actor: auto, trigger: "schedule", createdBy: "u2" }, "raon", "boss"), "u2");
  assert.equal(entrusterOf({ actor: auto, trigger: "schedule", createdBy: null }, "raon", "boss"), "boss");
  for (const r of [{ actor: { ...person, standing: "external" }, trigger: "message", createdBy: null }, { actor: { ...auto, system: "slack", externalId: "B1" }, trigger: "event", createdBy: "u2" }] as const) assert.equal(entrusterOf(r, "raon", "boss"), null, "바깥의 글이 책임자의 비공개 앱을 열었다");
});
