import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { automationOf, executionKey, schedulesFor } from "./system-automation.js";
import { runSystemWork, SystemWorkQueue } from "./system-work.js";
import { checkIndexWork, INDEX_RECHECK_MS, markIndexChanged, needsIndexCheck } from "./index-work.js";
import { createSweepBatch } from "./system-sweeps.js";
import { itemsPool } from "../db/client.js";
import { cronCapabilities } from "../capabilities/cron.js";

const base = { id: "run-managers", action: "run_managers", enabled: false, last_summary: "system" };
const custom = { ...base, id: "my-check", enabled: true, last_summary: "mine" };
const tenant = (id: string) => ({ id, slug: id });

test("기본 조회는 시스템 정의와 실행 이력을 제외하고 직접 만든 같은 기능과 같은 이름은 보존", async t => {
  const other = { ...custom, id: base.id, action: "refresh_repo" };
  assert.deepEqual(schedulesFor([other, custom]).map(j => j.id), [other.id, custom.id]);
  t.mock.method(itemsPool, "query", async (sql: string) => ({
    rows: sql.includes("org_cron") ? [base, custom] : [],
  }));
  const list = cronCapabilities.find(c => c.name === "cron_list")!;
  const invoke = list.handler as (input: object) => Promise<any>;
  const normal = await invoke({});
  assert.deepEqual(normal.jobs.map((j: typeof base) => j.last_summary), ["mine"]);
  assert.ok(!normal.actions.some((a: { key: string }) => a.key === "preview_reconcile"));
  assert.ok(normal.actions.some((a: { key: string }) => a.key === "refresh_repo"));
  assert.deepEqual((await invoke({ view: "system" })).jobs.map((j: typeof base) => j.id), [base.id]);
  assert.equal((await invoke({ view: "all" })).jobs.length, 2);
});

test("전용 설정에는 꺼진 상태와 이력이 원형으로 남으며 전체 조회에도 한 번만 나온다", () => {
  const system = schedulesFor([base, custom], "system");
  assert.deepEqual(system, [{ ...base, automation: { kind: "system", definition: base.id, binding: base.id } }]);
  assert.deepEqual(schedulesFor([base, custom], "all").map(j => j.id), [base.id, custom.id]);
  assert.deepEqual(schedulesFor([]), []);
});

test("노드 정비는 저장소 회수 설정까지 일치해야 한다", () => {
  const node = { id: "nodeact-mac-storage-evict", action: "node_action" };
  assert.equal(automationOf(node).kind, "workspace");
  assert.equal(automationOf({ ...node, params: { action_key: "storage.evict" } }).kind, "system");
});

test("같은 이름의 예약도 다른 워크스페이스에서는 각각 실행하고 대기한 쪽 문맥을 복원", async () => {
  const q = new SystemWorkQueue(1);
  const seen: string[] = [];
  assert.notEqual(executionKey("a", base), executionKey("b", base));
  await Promise.all(["a", "b"].map(id => withTenant(tenant(id), () =>
    q.submit(id, base.id, async () => { await setImmediate(); seen.push(currentTenant()!.id); }))));
  assert.deepEqual(seen, ["a", "b"]);
});

test("동시 한도에서 초과분은 대기하고 대기·실행 중 같은 요청은 합친다", async () => {
  let release!: () => void;
  const pause = new Promise<void>(resolve => { release = resolve; });
  const q = new SystemWorkQueue(2);
  const ran: string[] = [];
  const start = (key: string) => q.submit("a", key, async () => { ran.push(key); await pause; });
  const jobs = ["1", "2", "3"].map(start);
  await setImmediate();
  assert.deepEqual(ran, ["1", "2"]);
  assert.equal(start("1"), jobs[0]);
  assert.equal(start("3"), jobs[2]);
  release();
  await Promise.all(jobs);
  assert.deepEqual(ran, ["1", "2", "3"]);
  await start("1");
  assert.equal(ran.length, 4);
});

test("요청이 DB 연결을 기다리는 동안 급하지 않은 정비는 하나씩만 돌고, 풀리면 한도까지 돈다", async t => {
  let waitingRequests = 1, idle = 0;
  t.mock.getter(itemsPool, "waitingCount", () => waitingRequests);
  t.mock.getter(itemsPool, "idleCount", () => idle);
  const ran: string[] = [], finish = new Map<string, () => void>();
  const start = (key: string) => runSystemWork("a", key, () => { ran.push(key); return new Promise<void>(done => finish.set(key, done)); });
  const slow = ["r1", "r2", "r3", "r4", "r5", "r6"].map(start), quick = ["push-person", "task-dispatch"].map(start);
  await setImmediate();
  assert.deepEqual(ran, ["r1", "push-person", "task-dispatch"], "급한 정비는 기다리지 않는다");
  finish.get("r1")!(); await slow[0]; await setImmediate();
  assert.deepEqual(ran.slice(3), ["r2"], "붐비는 채로도 하나씩은 나아간다");
  waitingRequests = 0;
  start("r3"); await setImmediate();
  assert.deepEqual(ran.slice(4), ["r3", "r4", "r5"], "풀린 뒤에는 이미 줄 선 정비가 다시 들어와도 한도까지 채운다");
  waitingRequests = 1; idle = 1;   // 풀은 빈 연결이 있어도 요청을 잠깐 줄에 세운다
  finish.get("r2")!(); await slow[1]; await setImmediate();
  assert.deepEqual(ran.slice(7), ["r6"], "빈 연결이 있으면 붐비는 것이 아니다");
  for (const done of finish.values()) done();
  await Promise.all([...slow, ...quick]);
});

test("한 곳의 정비가 실패해도 다음 곳에 차례를 주고 남은 정비도 계속", async () => {
  const q = new SystemWorkQueue(1);
  const seen: string[] = [];
  const jobs = ["a1", "a2", "a3", "b1"].map(k => q.submit(k[0], k, () => {
    seen.push(k);
    if (k === "a1") throw new Error("test");
    return Promise.resolve();
  }));
  const result = await Promise.allSettled(jobs);
  assert.equal(result[0].status, "rejected");
  assert.deepEqual(seen, ["a1", "a2", "b1", "a3"]);
});

test("빈 색인은 10분 경계에서 재검사하고 시간에 민감한 정비는 항상 확인", async t => {
  t.mock.method(Date, "now", () => 1000);
  await checkIndexWork("conv-index", async () => ({ sessions: 0 }));
  assert.equal(needsIndexCheck("conv-index", 1000 + INDEX_RECHECK_MS - 1), false);
  assert.equal(needsIndexCheck("conv-index", 1000 + 600000), true);
  assert.equal(needsIndexCheck("awaiting-notify"), true);
  markIndexChanged("conv-index");
});

test("실행 중·뒤 변경 또는 실패는 다음 확인을 막지 않고 다른 곳에 영향을 주지 않는다", async () => {
  const key = "session-card";
  await withTenant(tenant("a"), () => checkIndexWork(key, async () => ({ seen: 0 })));
  await withTenant(tenant("b"), async () => {
    await checkIndexWork(key, async () => { markIndexChanged(key); return { seen: 0 }; });
    assert.equal(needsIndexCheck(key), true);
    await assert.rejects(checkIndexWork(key, async () => { throw new Error("test"); }));
    assert.equal(needsIndexCheck(key), true);
  });
  withTenant(tenant("a"), () => {
    assert.equal(needsIndexCheck(key), false);
    markIndexChanged(key);
    assert.equal(needsIndexCheck(key), true);
  });
});

test("단일 설치는 한 번 실행, 담당이 없는 설치는 0회", async () => {
  let n = 0;
  const run = async () => n++;
  await createSweepBatch(async () => null)("outbox", run);
  assert.equal(n, 1);
  await createSweepBatch(async () => [])("outbox", run);
  assert.equal(n, 1);
});

test("셀프호스팅 여러 정비가 같은 대상 목록을 공유하고 작업마다 완료까지 기다린다", async () => {
  let reads = 0;
  const batch = createSweepBatch(async () => { reads++; return [tenant("a"), tenant("b")]; });
  const ran: string[] = [];
  await Promise.all(["outbox", "outbox", "device-auth-reap"].map(key => batch(key, async () => {
    await setImmediate();
    ran.push(currentTenant()!.id + "/" + key);
  })));
  assert.equal(reads, 1);
  assert.deepEqual(ran.sort(), ["a/device-auth-reap", "a/outbox", "b/device-auth-reap", "b/outbox"]);
});

test("워크스페이스 폼에서 보이지 않는 시스템 예약과 이름이 겹쳐도 설정을 덮어쓰지 않는다", async t => {
  const statements: string[] = [];
  t.mock.method(itemsPool, "query", async (sql: string) => {
    statements.push(sql);
    return { rows: [base] };
  });
  const change = cronCapabilities.find(c => c.name === "cron_set")!.handler as (input: object) => Promise<any>;
  await assert.rejects(change({ view: "workspace", id: base.id, enabled: true }), /시스템/);
  assert.equal(statements.length, 1);
  assert.match(statements[0], /^SELECT/);
});
