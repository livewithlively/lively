// 기본 에이전트에게 저절로 켜지는 도구(#6666) — 묶음 이름으로 새 도구가 저절로 들어오므로, 적는 도구가 늘면 여기서 걸린다.
//  이게 틀리면: 아무도 고르지 않았는데 메신저의 에이전트가 모두에게 미치는 일을 확인 없이 하게 된다. 실행 때의 세기(맡긴 사람 · 워크스페이스 설정 · 바깥 앱)는 access-policy.pg-test 의 L 이 잰다.
import test from "node:test";
import assert from "node:assert/strict";
import { ROLE_GRANTS, permits } from "../../auth/permissions.js";
import { buildToolCandidates } from "../../capabilities/index.js";
import { RECORD_MCP_TOOL_NAMES } from "../../capabilities/record-spec.js";
import { setToolCandidates, toolCandidates } from "../../mcp/mcp-surface.js";
import { agentToolNames } from "./agent-run.js";
import { NOT_BY_DEFAULT, askerOf } from "./member-tools.js";

setToolCandidates(buildToolCandidates());
const member = { grants: ROLE_GRANTS.member, scopes: [] };

//  살펴보고 저절로 켜도 된다고 정한 것 — 부탁받은 자리의 내용을 만들고 고치는 일이고, 되돌릴 수 있고, 권한 · 공개범위 · 모두의 설정을 바꾸지 않는다.
//   session_move 는 제 실행이 도는 자리만 바꾼다. 고를 수 있는 곳은 중앙과 책임자가 정해 둔 컴퓨터뿐이다(#6706).
const REVIEWED = `activity_log knowledge_link knowledge_link_category knowledge_move knowledge_propose_category knowledge_save knowledge_set_fields knowledge_set_title
  project_create_v6 project_folder_create_v6 project_folder_update_v6 project_link_category_v6 project_link_knowledge_v6 project_link_project_v6 project_list_create_v6 project_list_set_folder_v6
  project_list_update_v6 project_set_categories_v6 project_set_list_v6 project_set_repos_v6 project_set_status_v6 project_update_v6 session_move source_link_knowledge source_save
  task_checklist_v6 task_comment_reaction_v6 task_comment_v6 task_create_v6 task_field_create_v6 task_field_update_v6 task_field_value_set_v6 task_links_v6 task_set_status_v6 task_tag_update_v6
  task_tags_v6 task_time_v6 task_update_v6`.split(/\s+/).sort();

test("★ 저절로 켜지는 «적는 도구» 는 살펴본 것뿐이다 — 새 도구가 늘었으면 REVIEWED 나 NOT_BY_DEFAULT 에 넣는다", async () => {
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES);
  const writes = toolCandidates().filter((c) => can.has(c.name) && !NOT_BY_DEFAULT.has(c.name) && c.defaultExposed && c.mutates !== false && permits(member, c.scope ?? null, c.need ?? null)).map((c) => c.name).sort();
  assert.deepEqual(writes, REVIEWED);
});

test("저절로 주지 않는 것도 에이전트가 가질 수는 있는 도구다 — 이름이 바뀌어 막기가 헛돌지 않게", async () => {
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES);
  assert.deepEqual([...NOT_BY_DEFAULT].filter((n) => !can.has(n)), []);
});

test("맡긴 쪽 — 사람 · 정해 둔 업무 · 바깥 신호", () => {
  const who = (o: Partial<Parameters<typeof askerOf>[0]["actor"]> = {}): Parameters<typeof askerOf>[0]["actor"] => ({ system: "slack", externalId: "U1", kind: "person", memberId: "u1", standing: "member", assurance: "matched", displayName: "하나", ...o });
  assert.deepEqual(askerOf({ actor: who(), trigger: "message", createdBy: null }), { member: "u1" }, "이메일로만 이어진 구성원도 구성원이다");
  for (const x of [{ standing: "colleague" as const }, { standing: "external" as const }, { standing: "unknown" as const }, { memberId: null }, { kind: "bot" as const }]) assert.equal(askerOf({ actor: who(x), trigger: "message", createdBy: null }), "outside", JSON.stringify(x));
  const auto = who({ system: "lively", kind: "automation", memberId: null });
  assert.equal(askerOf({ actor: auto, trigger: "schedule", createdBy: null }), "itself", "만든 사람이 없는 정해 둔 업무는 에이전트 자신의 리듬이다");
  assert.deepEqual(askerOf({ actor: auto, trigger: "schedule", createdBy: "u2" }), { member: "u2" }); assert.equal(askerOf({ actor: auto, trigger: "event", createdBy: "u2" }), "outside", "★ 경로를 만든 사람의 도구를 봇의 글이 썼다");
  assert.equal(askerOf({ actor: auto, trigger: "event", createdBy: null }), "outside", "★ 누가 보냈는지 모르는 신호가 구성원의 도구를 열었다");
});
