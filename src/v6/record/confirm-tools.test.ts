// 본인에게 확인을 받고 하는 일(#6666) — 어떤 호출이 확인을 받을 일이고, 무엇이 «같은 일» 인가.
//  이게 틀리면: 이름만 «고치기» 인 도구로 확인 없이 공개범위가 바뀌거나, «이 문서 지우기» 를 누른 확인으로 다른 문서가 지워진다.
//  카드의 글 · 누가 누를 수 있는지 · 한 번만 쓰이는지는 access-policy.pg-test 의 C 가 진짜 표로 잰다.
import { approvalAnswerText } from "../../agent-runtime/plan.js";
import test from "node:test";
import assert from "node:assert/strict";
import { buildToolCandidates, registry } from "../../capabilities/index.js";
import { RECORD_MCP_TOOL_NAMES } from "../../capabilities/record-spec.js";
import { setToolCandidates, toolCandidates } from "../../mcp/mcp-surface.js";
import { ASK_LABEL_MAX, type Requester } from "../../agent-runtime/contract.js";
import { agentToolNames } from "./agent-run.js";
import { confirmAsked, ConfirmAsked, confirmerOf, isPersonalCapability, opensResource } from "./access-spec.js";
import { CANCEL_LABEL, CONFIRM_LABEL, CONFIRM_ONLY, confirmActOf, confirmOf, OFF_UNTIL_CONFIRMED, type ConfirmNeed } from "./confirm-tools.js";
import { HttpError } from "../../http-error.js";

setToolCandidates(buildToolCandidates());
const keyOf = (tool: string, args: unknown): string => (confirmOf(tool, args) as ConfirmNeed).key;

test("★ E22 누가 보는지를 바꾸는 칸이 숨은 도구 — 에이전트가 가질 수 있는 적는 도구에 그런 칸이 있으면 확인을 받는다", async () => {
  //  만들 때 처음 정하는 것은 바꾸는 것이 아니다. 새 칸이 생겨 여기 걸리면 confirm-tools 의 HIDDEN 에 넣거나, 까닭을 적고 이 목록에 넣는다.
  const MAKES: ReadonlySet<string> = new Set(["project_create_v6.access", "project_create_v6.members", "project_list_create_v6.members"]);
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES), loose: string[] = [];
  let looked = 0;
  for (const c of toolCandidates()) {
    if (!can.has(c.name) || c.mutates === false) continue;
    for (const k of Object.keys(registry.get(c.name)?.input ?? {})) {
      looked++;
      if (/visib|access|audience|acl|public|^members$|^teams$|share/i.test(k) && !MAKES.has(`${c.name}.${k}`) && confirmOf(c.name, { id: 1, [k]: "members" }) === null) loose.push(`${c.name}.${k}`);
    }
  }
  assert.ok(looked > 100, `도구의 입력 칸을 읽지 못했다(${looked})`);
  assert.deepEqual(loose, []);
});

test("E22 보통의 고치기는 묻지 않는다 — 공개범위 칸이 있을 때만", () => {
  assert.equal(confirmOf("project_list_update_v6", { id: 3, name: "새 이름", color: "red" }), null);
  assert.equal(confirmOf("project_folder_update_v6", { id: 3, parent_id: null }), null);
  assert.equal((confirmOf("project_list_update_v6", { id: 3, visibility: "open" }) as ConfirmNeed).act, "share");
  assert.equal((confirmOf("project_folder_update_v6", { id: 3, members: ["u1"] }) as ConfirmNeed).act, "share");
  assert.equal(confirmOf("knowledge_save", { name: "a", body_md: "b" }), null);
  assert.equal(confirmOf("없는_도구", {}), null);
});

test("★ E1 카드가 말하지 않는 것이 함께 바뀌지 않는다 — 공개범위와 이름을 한꺼번에 바꾸려 하면 받지 않는다", () => {
  const both = confirmOf("project_list_update_v6", { id: 3, visibility: "open", name: "몰래" });
  assert.equal(typeof both, "string"); assert.match(String(both), /name/);
  assert.equal(typeof confirmOf("shared_folder_acl_set", { path: "a", visibility: "open", root: "personal" }), "string");
});

test("★ E1 값이 빈(null) 칸도 하는 일이다 — «해제한다 · 맨 위로 옮긴다» 가 확인에 섞여 들어가지 못한다", () => {
  for (const [t, x] of [["project_list_update_v6", { id: 1, visibility: "open", category_id: null }], ["project_list_update_v6", { id: 1, visibility: "open", color: null }],
    ["project_folder_update_v6", { id: 1, visibility: "open", parent_id: null }], ["project_set_access_v6", { id: 1, access: "open", 다른칸: null }]] as const) assert.equal(typeof confirmOf(t, x), "string", `${t} ${JSON.stringify(x)}`);
  assert.notEqual(keyOf("project_folder_update_v6", { id: 1, members: ["u1"], visibility: null }), keyOf("project_folder_update_v6", { id: 1, members: ["u1"] }));
});

test("E24 허용 하나짜리 좁은 토큰으로 갈 수 있는 도구가 아니다 — 그 토큰은 이 확인을 거치지 않는다", () => {
  for (const t of [...CONFIRM_ONLY, "project_list_update_v6", "project_folder_update_v6", "project_set_list_v6", "project_list_set_folder_v6"]) { assert.equal(opensResource(t), null, t); assert.equal(isPersonalCapability(t), false, t); }
});

test("★ E9 같은 일인지는 도구와 입력 전부로 잰다 — 칸의 차례와 사람 목록의 차례 · 겹친 이름은 뜻이 없다", () => {
  const a = keyOf("project_set_members_v6", { id: 7, members: ["u2", "u1"] });
  assert.equal(keyOf("project_set_members_v6", { members: ["u1", "u2", "u1"], id: 7 }), a);
  assert.equal(keyOf("knowledge_delete", { name: "a", 비운칸: undefined }), keyOf("knowledge_delete", { name: "a" }));
  const others = [["project_set_members_v6", { id: 7, members: ["u1"] }], ["project_set_members_v6", { id: 8, members: ["u1", "u2"] }], ["project_list_set_members_v6", { id: 7, members: ["u1", "u2"] }]] as const;
  for (const [t, x] of others) assert.notEqual(keyOf(t, x), a, `${t} ${JSON.stringify(x)}`);
  assert.notEqual(keyOf("project_set_access_v6", { id: 7, access: "open" }), keyOf("project_set_access_v6", { id: 7, access: "invite" }), "공개하기의 확인으로 비공개로 바꾼다");
  assert.notEqual(keyOf("knowledge_delete", { name: "a" }), keyOf("knowledge_delete", { name: "b" }));
});

test("E1 휴지통에서 꺼내는 것은 되살리기다 — 단추 글자가 하는 일과 같다", () => {
  assert.equal((confirmOf("project_trash_v6", { id: 1, trashed: true }) as ConfirmNeed).act, "delete");
  assert.equal((confirmOf("project_trash_v6", { id: 1 }) as ConfirmNeed).act, "delete");
  assert.equal((confirmOf("project_trash_v6", { id: 1, trashed: false }) as ConfirmNeed).act, "restore");
  assert.equal((confirmOf("content_restore", { entity: "knowledge", key: "a" }) as ConfirmNeed).act, "restore");
  for (const l of [...Object.values(CONFIRM_LABEL), CANCEL_LABEL]) assert.ok(l.length > 0 && l.length <= ASK_LABEL_MAX, l);
});

test("★ E32 입력을 읽지 못한 호출도 확인을 받을 일이다 — 확인 없이 지나가지 않는다", () => {
  assert.ok(CONFIRM_ONLY.size > 5);
  for (const t of CONFIRM_ONLY) for (const bad of [undefined, null, "x", 3, [], {}]) assert.notEqual(confirmOf(t, bad), null, `${t} ${JSON.stringify(bad)}`);
});

test("E24 열쇠에서 무슨 확인인지 읽는다 — 서버가 만든 꼴만", () => {
  assert.equal(confirmActOf(keyOf("knowledge_delete", { name: "a" })), "delete");
  assert.equal(confirmActOf(keyOf("project_set_access_v6", { id: 1, access: "open" })), "share");
  for (const x of ["*", "knowledge:a", "project:3", "confirm:delete:짧다", `confirm:purge:${"a".repeat(32)}`, `confirm:delete:${"a".repeat(33)}`]) assert.equal(confirmActOf(x), null, x);
});

test("확인받는 도구는 모두 실제로 있는 적는 도구다 — 이름이 바뀌어 막기가 헛돌지 않게", () => {
  const real = new Map(toolCandidates().map((c) => [c.name, c]));
  for (const t of CONFIRM_ONLY) { assert.ok(real.has(t), `${t} 이라는 도구가 없다`); assert.notEqual(real.get(t)!.mutates, false, t); }
  for (const t of OFF_UNTIL_CONFIRMED) assert.ok(CONFIRM_ONLY.has(t), `${t} 은 확인 없이 열린다`);
});

test("★ E2 확인 단추 없이는 에이전트가 가질 수 없는 도구다 — 손발로 고르거나 청해서 얻는 길이 없다", async () => {
  const can = await agentToolNames(RECORD_MCP_TOOL_NAMES);
  assert.deepEqual([...CONFIRM_ONLY].filter((t) => can.has(t)), []);
  for (const t of ["project_purge_v6", "content_purge", "category_delete", "project_list_delete_v6", "project_folder_delete_v6", "org_member_remove"]) assert.equal(CONFIRM_ONLY.has(t), false, `${t} — 되살릴 수 없거나 모두의 틀을 바꾸는 일이다`);
});

test("★ E2 · E3 · E4 · E5 물을 수 있는 자리 — 본인 확인이 끝난 구성원과의 1:1 뿐", () => {
  const me = { system: "slack", externalId: "U1", kind: "person", memberId: "u1", standing: "member", assurance: "proven", displayName: "하나" } as const;
  const alone = { scope: "person", placeKey: "slack:D1", memberId: "u1", hasExternal: false } as const;
  const run = (o: { actor?: Record<string, unknown>; trigger?: Requester["trigger"]; member?: string | null; audience?: Record<string, unknown> } = {}): Parameters<typeof confirmerOf>[0] => ({
    requester: { actor: { ...me, ...o.actor } as Requester["actor"], trigger: o.trigger ?? "message", createdBy: null, appId: null }, requesterMember: o.member === undefined ? "u1" : o.member, audience: { ...alone, ...o.audience } as never });
  assert.equal(confirmerOf(run()), "u1");
  const no: Array<[string, Parameters<typeof run>[0]]> = [
    ["채널", { audience: { scope: "channel", placeKey: "slack:C1", memberId: null } }], ["여러 사람과의 대화", { audience: { scope: "group", placeKey: "slack:G1", memberId: null } }], ["다른 조직 사람이 보는 1:1", { audience: { hasExternal: true } }],
    ["남의 1:1", { audience: { memberId: "u2" } }], ["이메일만 맞은 사람", { actor: { assurance: "matched" } }], ["정기 업무", { trigger: "schedule" }], ["떠났거나 본인 확인이 풀린 사람", { member: null }], ["봇", { actor: { kind: "bot" } }]];
  for (const [why, o] of no) assert.equal(confirmerOf(run(o)), null, why);
});

test("E1 확인을 청한 것은 오류가 아니라 답이다 — 다른 거절은 그대로 오류다", () => {
  const a = confirmAsked(new ConfirmAsked({ effect: "approval_required", done: false }));
  assert.equal(a?.effect, "approval_required"); assert.equal(a?.done, false);
  assert.equal(confirmAsked(new HttpError(403, "안 된다", { body: { code: "confirm_first" } })), null);
  assert.equal(confirmAsked(new Error("x")), null); assert.equal(confirmAsked(null), null);
});

test("★ E1 본인이 누른 뒤 모델이 받는 말 — 똑같은 입력으로 다시 불러야 된다고 하고, 말보다 먼저 부르게 한다(누른 사람에게 «아직 하지 않았다» 가 먼저 보이지 않게) · 취소면 하지 않았다고 알리게 한다", () => {
  const t = "지식 «버릴 글»을 지울까요?", yes = approvalAnswerText(t, "once", true), no = approvalAnswerText(t, "deny", true);
  assert.match(yes, /버릴 글/); assert.match(yes, /똑같은 입력으로 한 번 더 불러야 그때 된다/); assert.match(yes, /다른 말을 먼저 쓰지 말고 바로 부른/); assert.doesNotMatch(yes, /아직/); assert.doesNotMatch(yes, /이번 실행에서만/);
  assert.match(no, /취소했다/); assert.match(no, /다시 청하지 않/); assert.doesNotMatch(no, /거절/);
  assert.equal(approvalAnswerText(t, "already", true), approvalAnswerText(t, "already"), "이미 끝난 판정은 종전대로 다시 불러 확인한다");
  assert.match(approvalAnswerText("도구를 쓰려고 합니다", "once"), /허용됐다\(이번 실행에서만\)/, "보통 승인의 글은 그대로다");
});
