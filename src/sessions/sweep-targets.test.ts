import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { itemsPool } from "../db/client.js";
import { withTenant, currentTenant } from "../org/tenant-context.js";
import { outboxRequestSweepMiddleware, resetSweepDebounce, SWEEP_JOBS } from "./outbox-request-sweep.js";
import { dispatchSweeps } from "./sweep-targets.js";

const guarded = ["agent-job-sweep", "ai-run-sweep", "app-job-sweep", "login-job-reap",
  "app-job-prune", "app-call-sweep", "draft-release", "conv-index", "session-card"];
const due = guarded.map((key) => ({ key }));
const empty = Object.fromEntries(guarded.map((key) => [key, false]));

test("대상이 없는 정비 아홉 개는 한 번에 판정하고 다음 주기에는 새 대상만 실행한다", async () => {
  const ran: string[] = [];
  let queries = 0;
  const cycle = (row: Record<string, boolean>) => dispatchSweeps(due, (job) => ran.push(job.key), async () => {
    queries++;
    return { rows: [row] };
  });
  await cycle(empty);
  assert.equal(queries, 1);
  assert.deepEqual(ran, []);
  for (const key of guarded) await cycle({ ...empty, [key]: true });
  assert.deepEqual(ran, guarded);
  assert.equal(queries, 1 + guarded.length);
});

test("조회 중에도 알림은 시작하고, 알림만 돌아오면 추가 조회가 없다", async () => {
  const ran: string[] = [];
  const notify = { key: "awaiting-notify" };
  let queries = 0;
  const cycle = (jobs: typeof due) => dispatchSweeps(jobs, (job) => ran.push(job.key), async () => {
    queries++;
    await setImmediate();
    return { rows: [empty] };
  });
  const pending = cycle([...due, notify]);
  assert.deepEqual(ran, [notify.key]);
  await pending;
  await cycle([notify]);
  assert.equal(queries, 1);
  assert.deepEqual(ran, [notify.key, notify.key]);
});

test("대상 확인 실패나 판정 누락은 회수 기회를 없애지 않는다", async () => {
  for (const rows of [null, [], [{ "agent-job-sweep": false }]]) {
    const ran: string[] = [];
    await dispatchSweeps(due, (job) => ran.push(job.key), async () => {
      if (!rows) throw new Error("query failed");
      return { rows };
    });
    assert.deepEqual(ran, rows?.length ? guarded.slice(1) : guarded);
  }
});

test("동시 요청에서 조회와 실행이 같은 워크스페이스에 머문다", async () => {
  const ran: string[] = [];
  const queried: string[] = [];
  await Promise.all(["a", "b"].map((slug) => withTenant({ id: slug, slug }, () =>
    dispatchSweeps(due, ({ key }) => ran.push(currentTenant()?.slug + "/" + key), async () => {
      await setImmediate();
      queried.push(currentTenant()!.slug);
      return { rows: [{ ...empty, [slug === "a" ? "login-job-reap" : "agent-job-sweep"]: true }] };
    }))));
  assert.deepEqual(queried.sort(), ["a", "b"]);
  assert.deepEqual(ran.sort(), ["a/login-job-reap", "b/agent-job-sweep"]);
});

test("실제 요청에서 한 정비가 예외를 던져도 다음 정비와 요청이 진행된다", async (t) => {
  const old = process.env;
  process.env = { ...old, LIVELY_TENANT_BINDING: "rls" };
  delete process.env.LIVELY_TENANT_ID;
  delete process.env.LIVELY_TENANCY_MODE;
  resetSweepDebounce();
  t.after(() => { process.env = old; resetSweepDebounce(); });
  const ran: string[] = [];
  let nexts = 0;
  let queries = 0;
  t.mock.method(itemsPool, "query", async () => {
    queries++;
    return { rows: [{ ...empty, "agent-job-sweep": true }] };
  });
  for (const job of SWEEP_JOBS) t.mock.method(job, "run", () => {
    ran.push(job.key);
    if (job.key === "session-log-reap") throw new Error("config");
    if (job.key === "outbox") return Promise.reject(new Error("outbox"));
    return Promise.resolve();
  });
  withTenant({ id: "a", slug: "a" }, () => {
    outboxRequestSweepMiddleware()({ method: "GET", path: "/" } as never, {} as never, () => { nexts++; });
  });
  assert.equal(nexts, 1);
  await setImmediate();
  assert.equal(queries, 1);
  assert.deepEqual(ran.sort(), SWEEP_JOBS.map((j) => j.key).filter((k) => !guarded.slice(1).includes(k)).sort());
});
