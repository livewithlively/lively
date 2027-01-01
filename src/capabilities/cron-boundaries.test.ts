import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Request } from "express";
import { z } from "zod";
import { itemsPool } from "../db/client.js";
import type { LivelyUser } from "../context.js";
import { setBuiltinServersForTest } from "../apps/builtin-servers.js";
import { cronDefinition, type CronJobState } from "../org/cron-store.js";
import { invalidateOrgTimezone } from "../org/timezone.js";
import { connectDefaultAgent } from "../agent-runtime/live.js";
import { CRON_ACTIONS } from "../scheduler/registry.js";
import { cronCapabilities } from "./cron.js";

const owner: LivelyUser = { userId: "owner", email: "", scopes: ["memory"], projects: ["*"] };
const other = { ...owner, userId: "other" };
const admin = { ...other, scopes: ["memory", "admin"] };
const tool = (name: string) => cronCapabilities.find(c => c.name === name)!;
const call = (name: string, input: object, user = owner, actor?: string) =>
  tool(name).handler(input, user, { actor });
const set = (input: object, user = owner, actor?: string) => call("cron_set", input, user, actor);
function parse(name: string, request: Partial<Request>) {
  const routes = tool(name).expose.rest;
  assert.ok(routes);
  return routes[0].parse(request as Request);
}

function job(patch: Partial<CronJobState> = {}): CronJobState {
  return {
    id: "daily", action: "agent_headless", created_by: owner.userId, version: 7,
    params: { requester: owner.userId }, enabled: true, cron_expr: null, run_once: false, interval_sec: 600,
    last_run_at: null, last_status: null, last_summary: null, auto_disabled_at: null, ...patch,
  };
}

// 저장 직전의 인자를 관찰한다. 즉시 실행은 대역을 설치한 시험에서만 점유 단계로 보낸다.
function fixture(t: TestContext, ...jobs: CronJobState[]) {
  const db = {
    writes: [] as unknown[][], reads: [] as string[], result: {} as object, changed: false,
    run: { identity_kind: "agent", identity_member: other.userId, closed_at: null as string | null },
    executions: [] as object[], statusReads: [] as unknown[][], unavailable: false,
    appOn: true, agentsOn: true, execute: false, checked: [] as unknown[][], memberActive: true,
  };
  invalidateOrgTimezone();
  t.after(invalidateOrgTimezone);
  const rows = (...data: object[]) => ({ rows: data, rowCount: data.length });
  t.mock.method(itemsPool, "query", async (sql: string, args: unknown[] = []) => {
    const id = args[0];
    const current = jobs.find(j => j.id === id);
    if (/FROM org_cron\b/.test(sql) && sql.startsWith("SELECT")) {
      if (!args.length) return rows(...jobs);
      if (sql.startsWith("SELECT *")) {
        db.checked.push(args);
        return db.execute && current ? rows({ ...current, interval_sec: 600, tenant_id: "test" }) : rows();
      }
      db.reads.push(String(id));
      return current ? rows(current) : rows();
    }
    if (db.execute && /^UPDATE org_cron SET claim_id=/.test(sql)) return rows({});
    if (/^(INSERT INTO|UPDATE|DELETE FROM) org_cron\b/.test(sql)) {
      db.writes.push(args);
      return db.changed ? rows() : rows(db.result);
    }
    if (/FROM org_agent_run\b/.test(sql)) {
      db.statusReads.push(args);
      if (db.unavailable) throw new Error("상태를 확인할 수 없습니다.");
      return rows(...db.executions);
    }
    if (/FROM org_profile\b/.test(sql)) return rows({ timezone: "America/New_York" });
    if (/FROM org_node\b/.test(sql)) return id === "gone" ? rows() :
      rows({ id, owner_member: owner.userId, shared: id === "shared", agent_harnesses: ["codex"] });
    if (/FROM org_managed_session\b/.test(sql)) return rows({ id, account: owner.userId });
    if (/FROM agent_run_policy\b/.test(sql)) return id === "active" ? rows(db.run) : rows();
    if (/FROM agent\b/.test(sql)) return id === "helper" ? rows({ key: id, sponsor_member: owner.userId, requesters: [] }) : rows();
    if (/FROM org_member\b/.test(sql)) return rows({id, kind:"human", state:db.memberActive ? "active" : "inactive", scopes:[]});
    if (/FROM team_member\b/.test(sql)) return rows();
    if (/FROM org_runtime_config\b/.test(sql)) return rows({ agent_record: db.agentsOn });
    if (/FROM org_app\b/.test(sql)) return rows({ enabled: db.appOn, status: "active" });
    assert.fail("예상하지 않은 질의 " + sql);
  });
  return db;
}

test("잘못된 이름·시각·내부 전용 작업은 예약을 조회하기 전에 거절한다", async t => {
  const db = fixture(t);
  for (const id of [undefined, "agent:private", "_bad", "a".repeat(65)]) {
    await assert.rejects(set({ id }), { status: 400, message: /슬러그/ });
  }
  for (const action of ["app_server_job", "agent_routine", "metric_measure"]) {
    await assert.rejects(set({ id: "daily", action }), { status: 400, message: new RegExp(action) });
  }
  await assert.rejects(set({ id: "daily", action: "unknown" }), { status: 400, message: /allowlist/ });
  await assert.rejects(set({ id: "daily", cron_expr: "65 * * * *" }), { status: 400, message: /cron_expr/ });
  assert.equal(db.reads.length, 0);
  await assert.rejects(set({ id: "daily" }), { status: 400, message: /action/ });
  assert.equal(db.writes.length, 0);
});

test("웹 요청에서 숫자와 참거짓을 구분하고 도구 입력에서 주기와 연속 실패 횟수의 범위를 지킨다", () => {
  const schema = z.object(tool("cron_set").input);
  assert.ok(Object.values(parse("cron_set", {})).every(v => v === undefined));
  const partial = parse("cron_set", { body: { id: "daily", run_once: "true", enabled: 1, cron_expr: null } });
  assert.equal(partial.enabled, undefined);
  assert.equal(partial.run_once, undefined);
  assert.equal(partial.cron_expr, undefined);
  for (const patch of [{ interval_sec: 59 }, { max_fail_streak: -1 }, { max_fail_streak: 101 }, { view: "system" }]) {
    assert.equal(schema.safeParse({ id: "daily", ...patch }).success, false);
  }
  assert.ok(schema.safeParse({ id: "daily", interval_sec: 60, max_fail_streak: 100, view: "workspace" }).success);
});

test("신규 일회성 예약은 조직 시간대로 첫 실행을 알려주며 서버의 실행 계정과 시간 상한을 저장한다", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-06T13:59:30Z") });
  const db = fixture(t);
  const body = {
    id: " Daily ", label: "점검", action: "agent_headless", view: "workspace", interval_sec: "120",
    cron_expr: "0 9 * * *", enabled: true, run_once: true, max_fail_streak: "0", note: "한 번",
    params: { agent_key: " helper ", timeout_min: " 360 ", prompt: "점검" },
  };
  db.result = job({ cron_expr: body.cron_expr, run_once: true });
  assert.deepEqual(await set(parse("cron_set", { body })), {
    job: db.result, first_run_at: "2026-01-06T14:00:00.000Z",
  });
  assert.deepEqual(db.reads, ["daily"]);
  assert.equal(db.writes.length, 1);
  const [write] = db.writes;
  assert.deepEqual(JSON.parse(String(write[3])), { agent_key: "helper", timeout_min: 360, prompt: "점검", requester: "owner" });
  assert.deepEqual(write, ["daily", "점검", "agent_headless", write[3], 120, "0 9 * * *", true, "한 번", true, "owner", 0]);
});

test("주기 기본값과 일회성 예약의 첫 실행을 생략하는 조건을 보존한다", async t => {
  const db = fixture(t);
  await set({ id: "new", action: "refresh_repo" });
  assert.deepEqual(db.writes[0], ["new", null, "refresh_repo", "{}", 600, null, null, null, null, "owner", null]);
  for (const patch of [{ enabled: false }, { last_run_at: "2026-01-02T00:00:00Z" }, { cron_expr: null }]) {
    const row = job({ run_once: true, cron_expr: "0 9 * * *", ...patch });
    db.result = row;
    const input = { id: row.id, action: row.action, run_once: row.run_once, enabled: row.enabled, cron_expr: row.cron_expr ?? "" };
    assert.deepEqual(await set(input), { job: row });
  }
  db.result = job({ run_once: true, cron_expr: "0 9 30 2 *" });
  const impossible = { id: "daily", action: "agent_headless", run_once: true, cron_expr: "0 9 30 2 *" };
  assert.deepEqual(await set(impossible), { job: db.result, first_run_at: null });
});

test("웍스 목록에는 직접 등록한 같은 기능을 남기고 시스템 일정과 이력은 구분한다", async t => {
  const system = job({ id: "run-managers", action: "run_managers", last_summary: "시스템" });
  const custom = job({ action: system.action, last_summary: "직접 등록" });
  const db = fixture(t, system, custom);
  const list = async (query: Request["query"]) => await call("cron_list", parse("cron_list", { query })) as {
    jobs: CronJobState[]; actions: { key: string; system: boolean }[]; timezone: string;
  };
  const workspace = await list({});
  assert.equal(workspace.timezone, "America/New_York");
  assert.deepEqual(workspace.jobs.map(j => j.last_summary), ["직접 등록"]);
  assert.ok(workspace.actions.some(a => a.key === system.action && a.system));
  assert.ok(workspace.actions.some(a => a.key === "refresh_repo" && !a.system));
  assert.ok(!workspace.actions.some(a => a.key === "preview_reconcile"));
  const hidden = await list({ view: "system" });
  assert.deepEqual(hidden.jobs.map(j => j.last_summary), ["시스템"]);
  assert.deepEqual(hidden.actions.map(a => a.key), [system.action]);
  assert.deepEqual((await list({ view: "all" })).jobs.map(j => j.id), [system.id, custom.id]);
  assert.equal(db.writes.length, 0);
});

test("웍스에서 시스템 이름을 등록·수정하거나 기존 예약을 두 범위 사이로 옮길 수 없다", async t => {
  const system = job({ id: "run-managers", action: "run_managers" });
  const custom = job({ id: "refresh-all-domainmap", action: "refresh_repo" });
  const db = fixture(t, system, custom);
  for (const input of [
    { id: system.id, enabled: false }, { id: "preview-reconcile", action: "preview_reconcile" },
    { id: "nodeact-local-storage-evict", action: "node_action", params: { action_key: "storage.evict" } },
  ]) {
    await assert.rejects(set({ view: "workspace", ...input }), { status: 409, message: /이름/ });
  }
  for (const input of [{ id: system.id, action: "refresh_repo" }, { id: custom.id, action: "refresh_all" }]) {
    await assert.rejects(set(input), { status: 409, message: /옮길/ });
  }
  assert.equal(db.writes.length, 0);
});

test("부분 변경은 미지정과 시각 해제를 구분하고 확인한 예약이 달라지면 수정을 중단한다", async t => {
  const current = job({ cron_expr: "0 9 * * *", params: null });
  const db = fixture(t, current);
  const checked = cronDefinition(current);
  await set({ id: "daily", note: "메모" }, other);
  assert.deepEqual(db.writes[0], ["daily", null, null, null, null, false, null, null, "메모", "other", null, null, checked, false]);
  const body = {
    id: "daily", label: "매시간", action: "agent_headless", params: { timeout_min: " ", prompt: "확인" },
    interval_sec: "3600", cron_expr: "", enabled: false, note: "", run_once: false, max_fail_streak: "0",
  };
  await set(parse("cron_set", { body }));
  assert.deepEqual(db.writes[1], ["daily", "매시간", "agent_headless", db.writes[1][3],
    3600, true, null, false, "", "owner", false, 0, checked, false]);
  assert.deepEqual(JSON.parse(String(db.writes[1][3])), { prompt: "확인", requester: "owner" });
  db.changed = true;
  await assert.rejects(set({ id: "daily", cron_expr: "0 12 * * *" }), { status: 409, message: /예약이 바뀌/ });
  assert.deepEqual(db.writes[2].slice(5, 7), [true, "0 12 * * *"]);
  assert.equal(db.writes[2][12], checked);
});

test("기존 실행 계정과 새 실행 계정을 각각 검사하며 중지 외의 변경을 함께 넣으면 거절한다", async t => {
  const db = fixture(t, job({ params: null }));
  for (const patch of [
    { params: { requester: other.userId } }, { action: "refresh_repo" }, { enabled: true },
    { interval_sec: 120 }, { cron_expr: "" }, { run_once: false }, { max_fail_streak: 0 },
    { enabled: false, interval_sec: 120 }, { enabled: false, params: {} },
  ]) {
    await assert.rejects(set({ id: "daily", ...patch }, other), { status: 403, message: /실행 계정/ });
  }
  await assert.rejects(set({ id: "daily", params: { requester: other.userId } }), { status: 403, message: /실행 계정/ });
  await assert.rejects(set({ id: "new", action: "refresh_repo" }, { ...owner, userId: "" }), { status: 401 });
  assert.equal(db.writes.length, 0);
  await set({ id: "daily", enabled: false }, other);
  assert.deepEqual(db.writes[0].slice(3, 8), [null, null, false, null, false]);
});

test("세션에 글을 보내던 예약은 소유자만 고치며 수정자와 실행 계정을 구분한다. 새로 만들지는 않는다", async t => {
  const db = fixture(t, job({ id: "send", action: "agent_inject", params: { session: "desk" } }));
  const input = { id: "send", action: "agent_inject", params: { session: "desk" } };
  for (const id of ["send", "new"]) {
    await assert.rejects(set({ ...input, id }, other), { status: 403, message: /세션|실행 계정/ });
    await assert.rejects(set({ ...input, id, params: {} }), { status: 403, message: /세션/ });
  }
  await assert.rejects(set({ ...input, id: "new" }), { status: 400, message: /새로 만들지 않습니다.*agent_headless/ });
  assert.equal(db.writes.length, 0);
  await set(input, owner, "editor");
  assert.deepEqual(JSON.parse(String(db.writes[0][3])), { session: "desk", requester: "owner" });
  assert.equal(db.writes[0][9], "editor");
});

test("열린 에이전트 실행만 중지된 일정의 시간을 편집하고 기존 의뢰자를 보존한다", async t => {
  const paused = job({ enabled: false });
  const db = fixture(t, paused, job({ id: "on" }), job({ id: "session", enabled: false, params: { session: "desk" } }));
  const run = { ws: "test", run: "active" };
  const agent = { ...other, run };
  const edit = { id: "daily", cron_expr: "30 10 * * *" };
  await set(edit, agent);
  await set({ id: "daily", interval_sec: 300 }, agent);
  assert.deepEqual(db.writes[0], ["daily", null, null, null, null, true, edit.cron_expr, null, null, other.userId,
    null, null, cronDefinition(paused), false]);
  assert.equal(db.writes[1][4], 300);
  for (const patch of [
    { id: "on" }, { id: "session" }, { enabled: true }, { params: {} }, { params: { node: "shared" } },
    { action: "agent_headless" }, { run_once: true }, { max_fail_streak: 0 },
  ]) {
    await assert.rejects(set({ ...edit, ...patch }, agent), { status: 403, message: /실행 계정/ });
  }
  for (const caller of [{ ...agent, run: { ...run, grant: "grant" } }, { ...agent, appId: "app" },
    { ...agent, run: { ...run, run: "missing" } }]) {
    await assert.rejects(set(edit, caller), { status: 403 });
  }
  const active = db.run;
  for (const patch of [{ closed_at: "2026-01-01" }, { identity_kind: "member" }, { identity_member: owner.userId }]) {
    db.run = { ...active, ...patch };
    await assert.rejects(set(edit, agent), { status: 403 });
  }
  assert.equal(db.writes.length, 2);
});

test("담당자의 요청 권한과 실제 실행자의 권한, 시간 상한을 저장 전에 확인한다", async t => {
  const current = job({ created_by: other.userId, params: { agent_key: "helper", requester: "other" } });
  const db = fixture(t, current);
  const input = { id: "new", action: "agent_headless" };
  await assert.rejects(set({ ...input, params: { agent_key: "gone" } }), { status: 400, message: /없습니다/ });
  await assert.rejects(set({ ...input, params: { agent_key: "helper" } }, other), { status: 403, message: /맡길/ });
  await assert.rejects(set({ id: "daily", note: "변경" }), { status: 400, message: /실행하는 사람/ });
  await assert.rejects(set({ id: "daily", params: {} }, other), { status: 403, message: /맡길/ });
  await assert.rejects(call("cron_run_now", { id: "daily" }, other), { status: 403, message: /맡길/ });
  for (const timeout_min of [0, 361, 2.5, "1h"]) {
    await assert.rejects(set({ ...input, params: { agent_key: "helper", timeout_min } }), { status: 400, message: /timeout_min/ });
  }
  await assert.rejects(set({ id: "daily", params: { timeout_min: "1" } }, admin), { status: 400, message: /맡을 에이전트/ });
  assert.equal(db.writes.length, 0);
  assert.equal(db.checked.length, 0);
  await set({ id: "daily", enabled: false }, other);
  await set({ id: "daily", run_once: true, params: { timeout_min: "1" } }, admin);
  assert.equal(db.writes[0][7], false);
  assert.deepEqual(JSON.parse(String(db.writes[1][3])), { timeout_min: 1, requester: "other" });
});

test("노드 화면 전용 작업은 켬·끔만 허용하고 일반 등록과 즉시 실행을 거절한다", async t => {
  const id = "nodeact-local-check";
  const db = fixture(t, job({ id, action: "node_action", params: { node: "local", requester: owner.userId } }));
  for (const input of [
    { id: "new", action: "node_action" }, { id: "nodeact-reserved", action: "refresh_repo" },
    { id, enabled: false, note: "추가" }, { id, action: "refresh_repo" },
  ]) await assert.rejects(set(input), { status: 400, message: /저장 공간 정리 예약입니다/ });
  await assert.rejects(call("cron_run_now", { id }), { status: 400, message: /저장 공간 정리는 여기서 바로 실행할 수 없습니다/ });
  await assert.rejects(set({ id, enabled: true }, other), { status: 403 });
  assert.equal(db.writes.length, 0);
  await set({ id, enabled: false });
  assert.equal(db.writes[0][7], false);
  assert.equal(db.writes[0][3], null);
});

test("노드 지정은 선언한 실행기와 소유권을 확인하고 켠 사람과 의뢰자를 서버에서 정한다", async t => {
  const pinned = { node: "local", harness: "codex" };
  const current = job({ params: { ...pinned, requester: "owner", enabled_by: "prior" } });
  const db = fixture(t, current);
  const input = { id: "new", action: "agent_headless" };
  await assert.rejects(set({ ...input, params: pinned }, other), { status: 403 });
  await assert.rejects(set({ ...input, params: { ...pinned, requester: "other" } }), { status: 400, message: /주인/ });
  await assert.rejects(set({ ...input, params: { ...pinned, harness: "missing" } }), { status: 400, message: /띄울 수 없습니다/ });
  await assert.rejects(set({ ...input, params: { node: "gone" } }), { status: 400, message: /없습니다/ });
  await assert.rejects(set({ ...input, params: { ...pinned, node: "shared" } }, other), { status: 400, message: /공유 노드/ });
  await assert.rejects(set({ id: "daily", params: { node: "central", requester: admin.userId } }, admin), { status: 403, message: /주인/ });
  await assert.rejects(set({ id: "daily", enabled: false }, other), { status: 403, message: /끄거나/ });
  assert.equal(db.writes.length, 0);
  await set({ ...input, params: { ...pinned, enabled_by: "other", agent_key: "helper" } });
  await set({ id: "daily", interval_sec: 300 });
  await set({ id: "daily", enabled: true });
  await set({ id: "daily", enabled: false }, admin);
  await set({ ...input, enabled: false, params: { ...pinned, node: "shared", enabled_by: "other", agent_key: "helper" } });
  assert.deepEqual(db.writes.map(w => w[3] && JSON.parse(String(w[3]))), [
    { ...pinned, requester: "owner", enabled_by: "owner", agent_key: "helper" },
    { ...pinned, requester: "owner", enabled_by: "prior" },
    { ...pinned, requester: "owner", enabled_by: "owner" }, null,
    { node: "shared", harness: "codex", requester: "owner", agent_key: "helper" },
  ]);
});

test("반복 예약은 맡을 에이전트를 정해야 새로 만든다. 한 번만 실행하는 일정과 담당 없이 이미 돌던 예약은 그대로다", async t => {
  connectDefaultAgent(async () => "helper");
  t.after(() => connectDefaultAgent(async () => null));
  const db = fixture(t, job(), job({ id: "once", run_once: true }), job({ id: "had", params: { requester: "owner", agent_key: "helper" } }),
    job({ id: "inject", action: "agent_inject", params: { session: "desk" } }));
  const missing = { status: 400, message: /맡을 에이전트.*agent_key.*helper/ };
  for (const action of ["agent_headless", "map_unmapped_headless"]) {
    for (const params of [undefined, {}, { agent_key: " " }]) await assert.rejects(set({ id: "new", action, params }), missing);
  }
  await assert.rejects(set({ id: "once", run_once: false }), missing, "한 번짜리를 반복으로 바꾼다");
  await assert.rejects(set({ id: "had", params: { prompt: "담당을 뺀다" } }), missing);
  await assert.rejects(set({ id: "inject", action: "agent_headless", params: {} }), missing, "다른 종류에서 바꾼다");
  assert.equal(db.writes.length, 0);
  await set({ id: "new", action: "agent_headless", params: { agent_key: "helper" } });
  await set({ id: "new", action: "agent_headless", run_once: true, params: { prompt: "내일 한 번" } });
  await set({ id: "daily", params: { prompt: "고친 지시" }, interval_sec: 300, enabled: true });
  await set({ id: "had", interval_sec: 300 });
  assert.deepEqual(db.writes.map(w => w[3] && JSON.parse(String(w[3]))), [{ agent_key: "helper", requester: "owner" },
    { prompt: "내일 한 번", requester: "owner" }, { prompt: "고친 지시", requester: "owner" }, { requester: "owner", agent_key: "helper" }]);
  db.agentsOn = false;
  await set({ id: "new", action: "map_unmapped_headless", params: {} });
  assert.equal(db.writes.length, 5, "에이전트 앱을 끄면 고를 담당이 없다");
});

test("다른 종류로 바뀐 작업은 까닭과 대신 쓸 것을 알리고 새로 만들지 않는다. 이미 있는 예약은 고치고 켜고 끈다", async t => {
  const old: Record<string, string> = { agent_inject: "agent_headless", map_unmapped: "map_unmapped_headless", classify_knowledge: "classify_knowledge_headless",
    distill_sources: "distill_sources_headless", bootstrap_is: "agent_headless" };
  const params = { session: "desk", repo: "app" };
  const db = fixture(t, job({ id: "refresh", action: "refresh_repo", params: {} }), ...Object.keys(old).map(action => job({ id: action.replaceAll("_", "-"), action, params, enabled: false })));
  const actions = async (view?: string) => (await call("cron_list", { view }) as { actions: Array<{ key: string; creatable: boolean; system: boolean; replaced?: { by: string; why: string } }> }).actions;
  for (const [action, by] of Object.entries(old)) {
    const refusal = { status: 400, message: new RegExp(`새로 만들지 않습니다.*${by}`) }, id = action.replaceAll("_", "-");
    await assert.rejects(set({ id: "new", action, params }), refusal);
    await assert.rejects(set({ id: "refresh", action, params }), refusal, "다른 종류의 예약을 바꾼다");
    const writes = db.writes.length;
    await set({ id, enabled: true }); await set({ id, action, params: { ...params, prompt: "고친 지시" }, interval_sec: 300 }); await set({ id, enabled: false });
    assert.equal(db.writes.length, writes + 3, action);
    const shown = (await actions()).find(a => a.key === action);
    assert.equal(shown?.creatable, false); assert.equal(shown.replaced?.by, by);
    assert.doesNotMatch(shown.replaced.why, /_/, "화면에 보이는 글에 내부 이름을 쓰지 않는다");
  }
  const made = await actions(), creatable = made.filter(a => a.creatable).map(a => a.key);
  for (const key of ["agent_headless", "distill_sources_headless", "classify_knowledge_headless", "map_unmapped_headless", "refresh_repo"]) assert.ok(creatable.includes(key), key);
  for (const key of ["agent_routine", "metric_measure", "app_server_job"]) assert.equal(made.find(a => a.key === key)?.creatable, false, "다른 화면이 만드는 것은 까닭을 보이려고 싣는다");
  assert.equal(made.find(a => a.key === "refresh_all"), undefined, "시스템이 도는 것은 싣지 않는다");
});

test("바뀐 작업의 예약이 없으면 새로 만드는 목록에 옛 종류가 나오지 않는다", async t => {
  fixture(t);
  const keys = (await call("cron_list", {}) as { actions: Array<{ key: string }> }).actions.map(a => a.key);
  for (const key of ["agent_inject", "map_unmapped", "classify_knowledge", "distill_sources", "bootstrap_is"]) assert.ok(!keys.includes(key), key);
  assert.ok(keys.includes("distill_sources_headless"));
});

test("개인 노드의 관리자는 삭제할 수 있지만 실행은 소유자만 가능하고 삭제도 조회한 판과 대조한다", async t => {
  const current = job({ params: { node: "local" } });
  const db = fixture(t, current);
  const input = parse("cron_delete", { params: { id: " Daily " } });
  await assert.rejects(call("cron_delete", input, other), { status: 403, message: /지울/ });
  await assert.rejects(call("cron_run_now", input, admin), { status: 403, message: /주인/ });
  assert.deepEqual(await call("cron_delete", { id: "missing" }), { deleted: false, id: "missing" });
  assert.equal(db.writes.length, 0);
  assert.deepEqual(await call("cron_delete", input, admin), { deleted: true, id: "daily" });
  assert.deepEqual(db.writes, [["daily", cronDefinition(current)]]);
  db.changed = true;
  await assert.rejects(call("cron_delete", input), { status: 409 });
});

test("없는 일정·다른 실행 계정·증류 외의 업무 한정 옵션은 실행을 넘기지 않는다", async t => {
  const current = job();
  const db = fixture(t, current);
  assert.deepEqual(await call("cron_run_now", { id: "missing" }), {
    status: "error", summary: { error: "no such cron job: missing" },
  });
  await assert.rejects(call("cron_run_now", { id: "missing", lanes_only: true }), { status: 404 });
  await assert.rejects(call("cron_run_now", { id: "daily" }, other), { status: 403, message: /실행 계정/ });
  await assert.rejects(call("cron_run_now", { id: "daily", lanes_only: true }), { status: 400, message: /증류/ });
  assert.equal(db.checked.length, 0);
  await assert.rejects(call("cron_run_now", { id: "daily" }), { status: 409, message: /예약이 바뀌/ });
  assert.deepEqual(db.checked, [["daily", cronDefinition(current)]]);
  assert.equal(db.writes.length, 0);
});

test("증류 미리보기는 실행하지 않고 한 번만 업무 한정을 적용하며 앱이 꺼져 있으면 거절한다", async t => {
  const name = "cron_run_plan";
  const current = job({ action: "distill_sources_headless", params: { batch: 3 } });
  const db = fixture(t, current, job({ id: "other" }), job({ id: "empty", action: "distill_sources", params: null }));
  const plan = t.mock.fn(async (input: object) => ({ preview: input }));
  setBuiltinServersForTest([{ id: "distill", server: { functions: { "distill.runPlan": plan } } }]);
  t.after(() => setBuiltinServersForTest(null));
  await assert.rejects(call(name, { id: "missing" }), { status: 404 });
  await assert.rejects(call(name, { id: "other" }), { status: 400, message: /증류/ });
  const input = parse(name, { params: { id: " Daily " }, query: { lanes_only: "true" } });
  const preview = { action: current.action, params: { batch: 3, lanes_only: true }, createdBy: "owner" };
  const { cost, ...said } = await call(name, input) as Record<string, unknown>;
  assert.deepEqual(said, { id: "daily", action: current.action, plan: { preview } });
  assert.match(String(cost), /AI 계정/);
  await call(name, { id: "empty" });
  assert.deepEqual(plan.mock.calls[1].arguments, [{ action: "distill_sources", params: {}, createdBy: "owner" }]);
  db.appOn = false;
  await assert.rejects(call(name, input), { status: 409, message: /꺼져/ });
  assert.equal(plan.mock.callCount(), 2);
  assert.deepEqual(current.params, { batch: 3 });
  assert.equal(db.checked.length, 0);
  assert.equal(db.writes.length, 0);
});

test("즉시 실행의 업무 한정은 참일 때만 이번 요청에 적용하고 저장한 설정은 바꾸지 않는다", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const current = job({ action: "distill_sources", params: { batch: 4 } });
  const db = fixture(t, current);
  const action = CRON_ACTIONS.find(a => a.key === current.action)!;
  const run = t.mock.method(action, "run", async () => ({ status: "deferred", summary: { reason: "busy" } }));
  db.execute = true;
  for (const lanes_only of [true, "true"]) {
    const input = parse("cron_run_now", { params: { id: "daily" }, body: { lanes_only } });
    assert.deepEqual(await call("cron_run_now", input), { status: "skipped", summary: { reason: "busy" } });
  }
  assert.deepEqual(run.mock.calls.map(c => c.arguments[0]), [{ batch: 4, lanes_only: true }, { batch: 4 }]);
  assert.deepEqual(current.params, { batch: 4 });
  assert.deepEqual(db.checked, Array(2).fill(["daily", cronDefinition(current)]));
  assert.equal(db.writes.length, 0);
});

test("책임자라도 웍스에서 비활성화된 사람은 지정한 담당을 실행하지 못한다", async t => {
  const db = fixture(t);
  db.memberActive = false;
  await assert.rejects(set({id:"inactive",action:"agent_headless",interval_sec:600,params:{agent_key:"helper",prompt:"점검"}}),
    {status:403,message:/맡길/});
  assert.equal(db.writes.length, 0);
});

test("예약 접수는 실행 성공이 아니다. 담당과 업무가 같은 마지막 실행의 상태만 한꺼번에 읽는다", async t => {
  const routine = (name:string,run:string,patch:Partial<CronJobState>={}) => job({
    id:"agent:helper:"+name,action:"agent_routine",params:{agent_key:"helper",routine:name},
    last_status:"ok",last_summary:{run,agent:"helper",routine:name},...patch,
  });
  const db=fixture(t,routine("daily","conversation:r1209"),routine("morning","conversation:r2"),
    routine("moved","conversation:r3"),routine("wrong","conversation:r4"),
    routine("invalid","conversation:r0005"),routine("task","node:1209"),
    routine("skipped","conversation:r6",{last_status:"skipped"}),routine("missing","conversation:r7"));
  db.executions=[
    {id:"1209",state:"failed",agent_key:"helper",routine:"daily",error_message:"비공개 사유",prompt:"비공개 지시"},
    {id:"2",state:"running",agent_key:"helper",routine:"morning",cancel_requested_at:new Date()},
    {id:"3",state:"done",agent_key:"before",routine:"moved"},
    {id:"4",state:"done",agent_key:"helper",routine:"other"},
  ];
  const read=async(user=owner)=> (await call("cron_list",{},user) as {jobs:Array<CronJobState & {last_execution?:unknown}>}).jobs;
  const jobs=await read();
  assert.deepEqual(jobs.map(j=>j.last_execution),[
    {ref:"conversation:r1209",state:"failed"},{ref:"conversation:r2",state:"stopping"},
    undefined,undefined,undefined,undefined,undefined,undefined]);
  assert.equal(jobs[0].last_status,"ok");
  assert.doesNotMatch(JSON.stringify(jobs),/비공개/);
  assert.deepEqual(db.statusReads,[[owner.userId,false,[1209,2,3,4,7]]]);
  for (const user of [{...owner,toolCeiling:["cron_list"]},{...owner,appId:"other"}]) {
    assert.ok((await read(user)).every(j=>!("last_execution" in j)));
  }
  assert.equal(db.statusReads.length,1,"실행을 볼 수 없는 호출로는 조회하지 않는다");
  db.unavailable=true;
  assert.ok((await read()).every(j=>!("last_execution" in j)),"실행 조회에 실패해도 예약은 표시한다");
  assert.equal(db.writes.length,0);
});
