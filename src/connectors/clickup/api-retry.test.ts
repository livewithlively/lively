process.env.CLICKUP_API_TOKEN = "test-token";

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

const { clickupFetch } = await import("./api.js");

type Step = { status: number; body?: unknown };

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
let calls: { url: string; method: string }[] = [];
let waits: number[] = [];

function mockFetch(steps: Step[]) {
  calls = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const step = steps[Math.min(calls.length, steps.length - 1)];
    calls.push({ url: String(input), method: (init?.method ?? "GET").toUpperCase() });
    const text = typeof step.body === "string" ? step.body : JSON.stringify(step.body ?? {});
    return new Response(text, { status: step.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

beforeEach(() => {
  waits = [];
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (typeof ms === "number") waits.push(ms);
    return realSetTimeout(fn, 0, ...args);
  }) as typeof setTimeout;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
});

test("GET 5xx 뒤 성공 응답이 오면 그 JSON 을 돌려준다", async () => {
  mockFetch([{ status: 503, body: "unavailable" }, { status: 502, body: "bad gateway" }, { status: 200, body: { ok: 1 } }]);
  const r = await clickupFetch<{ ok: number }>("/list/1/task");
  assert.deepEqual(r, { ok: 1 });
  assert.equal(calls.length, 3, "5xx 두 번 뒤 세 번째 요청에서 성공해야 한다");
});

test("PUT(update) 도 5xx 면 재시도한다", async () => {
  mockFetch([{ status: 500, body: "err" }, { status: 200, body: { updated: true } }]);
  const r = await clickupFetch<{ updated: boolean }>("/task/9", { method: "PUT", body: "{}" });
  assert.deepEqual(r, { updated: true });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.method === "PUT"), "재시도도 같은 method 로 나가야 한다");
});

for (const method of ["GET", "PUT"] as const) {
  test(`${method} 5xx 가 계속되면 첫 시도 포함 6번 요청 후 상태·path 를 담아 throw 한다`, async () => {
    mockFetch([{ status: 500, body: "boom" }]);
    const init = method === "PUT" ? { method, body: "{}" } : undefined;
    await assert.rejects(() => clickupFetch("/team", init), /ClickUp 500 \/team/);
    assert.equal(calls.length, 6, "최대 재시도 5회 = 총 6번 요청");
  });
}

test("재시도 사이에 대기하며 대기가 시도마다 늘어난다", async () => {
  mockFetch([{ status: 500 }]);
  await assert.rejects(() => clickupFetch("/team"));
  const retryWaits = waits.filter((w) => w >= 100);
  assert.ok(retryWaits.length >= 5, `재시도 5회마다 대기해야 한다(관측 ${JSON.stringify(waits)})`);
  const w = retryWaits.slice(0, 5);
  for (let i = 1; i < w.length; i++) assert.ok(w[i] > w[i - 1], `대기가 늘어나야 한다: ${JSON.stringify(w)}`);
});

test("POST 는 5xx 여도 재시도 없이 즉시 throw 한다(중복 생성 방지)", async () => {
  mockFetch([{ status: 500, body: "boom" }, { status: 200, body: { id: "dup" } }]);
  await assert.rejects(() => clickupFetch("/list/1/task", { method: "POST", body: "{}" }), /ClickUp 500 \/list\/1\/task/);
  assert.equal(calls.length, 1, "POST 는 한 번만 요청해야 한다");
});

test("[기존] 4xx(404)는 재시도 없이 즉시 throw 한다", async () => {
  mockFetch([{ status: 404, body: "not found" }]);
  await assert.rejects(() => clickupFetch("/task/none"), /ClickUp 404 \/task\/none: not found/);
  assert.equal(calls.length, 1);
});
