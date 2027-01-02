// #7034. 기본 권한과 대상의 소유권·공개 범위는 함께 검사한다.
// 임시 데이터베이스의 한 트랜잭션에서 실제 저장 전후를 읽고 모든 변경을 되돌린다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { itemsPool } from "../../dist/db/client.js";
import { folderV6Capabilities } from "../../dist/capabilities/folders-v6.js";
import { orgContentCapabilities } from "../../dist/capabilities/delivery/org-content.js";
import { collectorsCapabilities } from "../../dist/capabilities/delivery/collectors.js";
import { connectorsCapabilities } from "../../dist/capabilities/delivery/connectors.js";
import { cronCapabilities } from "../../dist/capabilities/cron.js";
import { requireScheduleOwner } from "../../dist/auth/member-operation.js";
import { createProjectFolder, updateProjectFolder } from "../../dist/v6/folder-store.js";
import { createProjectList, updateProjectList } from "../../dist/v6/list-store.js";
import { upsertMember } from "../../dist/org/store/members.js";
import { getOrgProfile } from "../../dist/org/store/profile.js";
import { buildIdentityGlobalPinDdl } from "../../dist/db/tenant-column.js";

const caps = [...folderV6Capabilities, ...orgContentCapabilities, ...collectorsCapabilities, ...connectorsCapabilities, ...cronCapabilities];
const member = { userId: "member-" + randomUUID(), scopes: ["memory", "items", "code"] };
const other = { userId: "other-" + randomUUID(), scopes: ["admin", "memory", "items", "code"] };
const call = (name, input, user = member, source = "web") =>
  caps.find(c => c.name === name).handler(input, user, { actor: user.userId, source, viewer: user.userId });
const client = await itemsPool.connect();
const query = client.query.bind(client);
await query("BEGIN");
itemsPool.query = query;
after(async () => {
  delete itemsPool.query;
  try { await query("ROLLBACK"); } finally { client.release(); await itemsPool.end(); }
});

test("둘째 웍스에서 바꾼 역할은 저장한 공용 구성원 한 명에게 반영된다", async () => {
  // 운영 신원 표의 기본값으로 고정한다. 시험 데이터베이스의 표 변경은 끝에 롤백한다.
  await query("SAVEPOINT role_change");
  try {
    for (const sql of buildIdentityGlobalPinDdl(["org_member"])) await query(sql);
    await query("SELECT set_config('app.tenant_id', $1, true)", [randomUUID()]);
    const saved = await upsertMember({ id: member.userId, display_name: "시험", role: "guest" }, other.userId);
    assert.equal(saved.role, "guest");
    assert.deepEqual((await query("SELECT role FROM org_member WHERE id=$1", [member.userId])).rows, [{ role: "guest" }]);
  } finally { await query("ROLLBACK TO SAVEPOINT role_change"); }
});

test("표시명 변경은 그대로 허용하고 조직 접속 주소 변경은 관리자만 할 수 있다", async () => {
  const before = await getOrgProfile();
  const profile = await call("org_update_profile", { display_name: "시험", gateway_url: before.gateway_url ?? "" });
  assert.equal(profile.profile.display_name, "시험");
  const url = "https://workspace.example.invalid";
  await assert.rejects(call("org_update_profile", { gateway_url: url }), { status: 403 });
  assert.equal((await getOrgProfile()).gateway_url || "", before.gateway_url || "");
  assert.equal((await call("org_update_profile", { gateway_url: url }, other)).profile.gateway_url, url);
});

test("숨긴 리스트와 폴더, 닫힌 조상 아래의 폴더는 이동·삭제할 수 없다", async () => {
  const parent = await createProjectFolder({ name: "비공개" });
  const child = await createProjectFolder({ name: "안쪽", parent_id: parent.id });
  const open = await createProjectFolder({ name: "공개" });
  const list = await createProjectList({ name: "리스트" });
  await updateProjectFolder(parent.id, { visibility: "members" });
  await call("project_list_set_folder_v6", { id: list.id, folder_id: open.id });
  await assert.rejects(call("project_list_set_folder_v6", { id: list.id, folder_id: child.id }), { status: 404 });
  await assert.rejects(call("project_folder_delete_v6", { id: child.id }, other, "mcp"), { status: 404 });
  await updateProjectList(list.id, { visibility: "members" });
  await assert.rejects(call("project_list_set_folder_v6", { id: list.id, folder_id: null }), { status: 404 });
  assert.equal(Number((await query("SELECT folder_id FROM project_list WHERE id=$1", [list.id])).rows[0].folder_id), Number(open.id));
  assert.equal((await query("SELECT 1 FROM project_folder WHERE id=$1", [child.id])).rowCount, 1);
});

test("두 수집 설정 모두 연결 주체가 다르면 저장하기 전에 거절한다", async () => {
  const config = { token_source: "member:" + other.userId };
  await assert.rejects(call("org_collector_upsert", { preset_key: "gmail", config, enabled: false }), { status: 403 });
  await assert.rejects(call("org_connector_upsert", { system: "gmail", config, enabled: false }), { status: 403 });
  for (const table of ["org_collector", "org_connector"]) {
    assert.equal((await query("SELECT 1 FROM " + table + " WHERE config->>'token_source'=$1", [config.token_source])).rowCount, 0);
  }
});

test("정기 작업은 본인의 실행 자격만 지정하고 다른 실행자의 기존 작업도 바꿀 수 없다", async () => {
  for (const { userId } of [member, other]) await query("INSERT INTO org_member(id,display_name,kind,state) VALUES($1,$1,'human','active') ON CONFLICT DO NOTHING", [userId]);
  await query("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES('bounds','담당',$1,$1,'working') ON CONFLICT DO NOTHING", [other.userId]);
  const id = "test-" + randomUUID();
  const create = { id, action: "agent_headless", enabled: false, params: { requester: other.userId, prompt: "시험", agent_key: "bounds" } };
  await assert.rejects(call("cron_set", create), { status: 403 });
  assert.equal((await query("SELECT 1 FROM org_cron WHERE id=$1", [id])).rowCount, 0);
  await call("cron_set", create, other);
  await assert.rejects(call("cron_set", { id, params: { prompt: "바꿈" } }), { status: 403 });
  await assert.rejects(call("cron_set", { id, interval_sec: 120 }), { status: 403 });
  const row = (await query("SELECT params FROM org_cron WHERE id=$1", [id])).rows[0];
  assert.equal(row.params.prompt, "시험");
});

test("직접 만든 새 작업에는 로그인한 사람의 실행 계정을 기록한다", async () => {
  const id = "test-" + randomUUID();
  await call("cron_set", { id, action: "agent_headless", enabled: false, params: { prompt: "시험", agent_key: "bounds" } });
  const stored = (await query("SELECT params FROM org_cron WHERE id=$1", [id])).rows[0];
  assert.equal(stored.params.requester, member.userId);
});

test("관리자도 다른 구성원으로 등록한 기존 증류와 대화 예약을 대신 실행하지 않는다", async () => {
  // 예전 원격 세션은 관리 세션 대신 세션 상태에 소유자를 기록했다. 초대는 실행 계정 위임이 아니다.
  const session = "session-" + randomUUID();
  await query("INSERT INTO org_session_state(id,owner,label,dir,invites) VALUES($1,$2,$1,'/tmp',$3::jsonb)",
    [session, member.userId, JSON.stringify([other.userId])]);
  for (const [action, params] of [
    ["distill_sources_headless", { requester: member.userId }],
    ["distill_sources", { session }],
    ["classify_knowledge", { session }],
    ["agent_inject", { session }],
    ["agent_headless", {}],
  ]) {
    const id = "legacy-" + randomUUID();
    const job = { action, params, created_by: member.userId };
    await query("INSERT INTO org_cron(id,label,action,params,created_by,enabled,interval_sec) VALUES ($1,$1,$2,$3,$4,false,600)",
      [id, action, JSON.stringify(params), member.userId]);
    await requireScheduleOwner(member.userId, job);
    await assert.rejects(call("cron_run_now", { id }, other, "mcp"), { status: 403 });
    await assert.rejects(call("cron_set", { id, enabled: true }, other), { status: 403 });
    assert.equal((await query("SELECT enabled FROM org_cron WHERE id=$1", [id])).rows[0].enabled, false);
  }
});
