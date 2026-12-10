// 부팅 체인 재시도(D)와 /readyz 스케줄러 게이트(E).
//  스텝 run 을 전부 스파이로 바꾸고 bootRetry.sleep·dbReachable 를 가짜로 둬서 실 DB·타이머 없이 체인을 돈다.
import { strict as assert } from "node:assert";
import test from "node:test";
import { bootRetry, DB_BOOT_STEPS, LISTEN_STEPS, runBootHousekeeping, SCHEMA_STATEMENT_TIMEOUT_MS, schemaChildEnv } from "./housekeeping.js";
import {
  _resetSchedulerBootForTest, _resetSchemaBootForTest, schedulerBootPhase, schemaBootPhase,
} from "./boot-state.js";
import { gateBySchema } from "../ops/health.js";

const BASE_ENV: Record<string, string | undefined> = {
  LIVELY_TENANT_BINDING: undefined, LIVELY_TENANT_ID: undefined, LIVELY_TENANCY_MODE: undefined,
  LIVELY_NO_SCHEDULER: undefined, LIVELY_BOOT_SCHEMA_ONLY: undefined, ITEMS_DATABASE_URL: "postgres://x",
};

interface ChainOpts {
  env?: Record<string, string | undefined>;
  /** 스텝 이름 → 그 스텝이 앞에서부터 몇 번 던지나(Infinity = 늘 던진다). */
  failures?: Record<string, number>;
  reachable?: boolean;
  reachableDelaysMs?: number[];
  unreachableMaxDelayMs?: number;
}
interface ChainResult { ran: string[]; calls: Record<string, number>; sleeps: number[]; schema: string; scheduler: string }

async function runChain(o: ChainOpts = {}): Promise<ChainResult> {
  const env = { ...BASE_ENV, ...(o.env ?? {}) };
  const savedEnv: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) savedEnv[k] = process.env[k];
  const origListen = LISTEN_STEPS.map((s) => s.run);
  const origDb = DB_BOOT_STEPS.map((s) => s.run);
  const savedRetry = {
    reachableDelaysMs: bootRetry.reachableDelaysMs, unreachableMaxDelayMs: bootRetry.unreachableMaxDelayMs,
    sleep: bootRetry.sleep, dbReachable: bootRetry.dbReachable,
  };
  const ran: string[] = [];
  const calls: Record<string, number> = {};
  const sleeps: number[] = [];
  try {
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    for (const s of LISTEN_STEPS) s.run = () => undefined;
    for (const s of DB_BOOT_STEPS) {
      s.run = () => {
        calls[s.name] = (calls[s.name] ?? 0) + 1;
        if (calls[s.name] <= (o.failures?.[s.name] ?? 0)) throw new Error(`boom ${s.name} #${calls[s.name]}`);
        ran.push(s.name);
      };
    }
    if (o.reachableDelaysMs) bootRetry.reachableDelaysMs = o.reachableDelaysMs;
    if (o.unreachableMaxDelayMs !== undefined) bootRetry.unreachableMaxDelayMs = o.unreachableMaxDelayMs;
    bootRetry.sleep = async (ms: number) => { sleeps.push(ms); };
    bootRetry.dbReachable = async () => o.reachable ?? true;
    _resetSchemaBootForTest();
    _resetSchedulerBootForTest();
    runBootHousekeeping({ app: {}, server: {}, verifier: {} } as never);
    for (let i = 0; i < 5_000 && schemaBootPhase() === "pending"; i++) await new Promise((r) => setImmediate(r));
    // 스키마 판정 뒤에도 남은 스텝·스케줄러 판정이 마저 돌도록 몇 틱 더 흘린다.
    for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r));
    return { ran, calls, sleeps, schema: schemaBootPhase(), scheduler: schedulerBootPhase() };
  } finally {
    LISTEN_STEPS.forEach((s, i) => { s.run = origListen[i]; });
    DB_BOOT_STEPS.forEach((s, i) => { s.run = origDb[i]; });
    Object.assign(bootRetry, savedRetry);
    for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    _resetSchemaBootForTest();
    _resetSchedulerBootForTest();
  }
}

const ALL = (): string[] => DB_BOOT_STEPS.map((s) => s.name);
const after = (name: string): string[] => ALL().slice(ALL().indexOf(name) + 1);
const gateOf = (name: string): string | undefined => DB_BOOT_STEPS.find((s) => s.name === name)?.gate;

test("D1 — 스키마 전 스텝이 던지고 DB 가 안 닿으면 상한 없이 1000ms 부터 두 배·상한에서 멈추며 재시도, 성공하면 끝까지", async () => {
  const rows: Array<[string, number, number, number[]]> = [
    ["schemas", 6, 5000, [1000, 2000, 4000, 5000, 5000, 5000]],
    ["workspace-registry", 9, 8000, [1000, 2000, 4000, 8000, 8000, 8000, 8000, 8000, 8000]],
    ["self-rls", 2, 60_000, [1000, 2000]],
  ];
  for (const [step, fails, cap, want] of rows) {
    const r = await runChain({ failures: { [step]: fails }, reachable: false, reachableDelaysMs: [7, 7], unreachableMaxDelayMs: cap });
    assert.deepEqual(r.sleeps, want, `${step}: 대기 순서`);
    assert.equal(r.calls[step], fails + 1, `${step}: 시도 횟수`);
    assert.deepEqual(r.ran, ALL(), `${step}: 성공 뒤 체인이 이어져야 한다`);
    assert.equal(r.schema, "ready", step);
    assert.equal(r.scheduler, "started", step);
  }
});

test("D2 — 스키마 전 스텝이 던지고 DB 가 닿으면 reachableDelaysMs 만큼만 더 시도하고, 다 쓰면 failed·뒤 스텝 안 돎", async () => {
  // 다 쓰고도 실패
  for (const step of ["schemas", "self-rls", "workspace-registry"]) {
    const r = await runChain({ failures: { [step]: Infinity }, reachable: true, reachableDelaysMs: [10, 20, 30], unreachableMaxDelayMs: 99 });
    assert.deepEqual(r.sleeps, [10, 20, 30], `${step}: 대기`);
    assert.equal(r.calls[step], 4, `${step}: 첫 시도 + 대기 수만큼`);
    assert.equal(r.schema, "failed", step);
    for (const n of after(step)) assert.equal(r.calls[n] ?? 0, 0, `${step} 뒤 '${n}' 가 돌았다`);
    assert.equal(r.scheduler, "pending", step);
  }
  // 마지막 재시도에서 성공하면 이어서 돈다
  const ok = await runChain({ failures: { schemas: 3 }, reachable: true, reachableDelaysMs: [10, 20, 30] });
  assert.deepEqual(ok.sleeps, [10, 20, 30]);
  assert.deepEqual(ok.ran, ALL());
  assert.equal(ok.schema, "ready");
  assert.equal(ok.scheduler, "started");
});

test("D3 — 스키마가 선 뒤 스텝이 던지면 다시 부르지 않고 다음 스텝으로 넘어간다", async () => {
  for (const step of ["primary-workspace-name", "seed-builtin-apps", "collector-migration", "shared-build-cache"]) {
    const r = await runChain({ failures: { [step]: Infinity }, reachable: true, reachableDelaysMs: [10, 20] });
    assert.equal(r.calls[step], 1, `${step}: 재시도하면 안 된다`);
    assert.deepEqual(r.sleeps, [], `${step}: 대기 없음`);
    assert.deepEqual(r.ran, ALL().filter((n) => n !== step), `${step}: 뒤 스텝이 돌아야 한다`);
    assert.equal(r.schema, "ready", step);
    assert.equal(r.scheduler, "started", step);
  }
});

test("D4 — scheduler 스텝이 던지면 scheduler=failed, 뒤 스텝은 돌고 schema=ready · 성공하면 started", async () => {
  const bad = await runChain({ failures: { scheduler: Infinity } });
  assert.equal(bad.calls.scheduler, 1);
  assert.equal(bad.scheduler, "failed");
  assert.equal(bad.schema, "ready");
  assert.deepEqual(bad.ran, ALL().filter((n) => n !== "scheduler"));

  const good = await runChain();
  assert.equal(good.scheduler, "started");
  assert.equal(good.schema, "ready");
  assert.deepEqual(good.ran, ALL());
});

test("D5 — LIVELY_NO_SCHEDULER=1 이면 gate scheduler 스텝은 안 돌고 끝나면 scheduler=off", async () => {
  const r = await runChain({ env: { LIVELY_NO_SCHEDULER: "1" } });
  assert.deepEqual(r.ran, ALL().filter((n) => gateOf(n) !== "scheduler"));
  assert.equal(r.scheduler, "off");
  assert.equal(r.schema, "ready");
});

test("D6 — ITEMS_DATABASE_URL 이 비면 체인을 안 돌고 schema=skipped, scheduler=off", async () => {
  for (const url of ["", undefined]) {
    const r = await runChain({ env: { ITEMS_DATABASE_URL: url } });
    assert.deepEqual(r.ran, [], `url=${String(url)}`);
    assert.deepEqual(r.calls, {}, `url=${String(url)}`);
    assert.equal(r.schema, "skipped", `url=${String(url)}`);
    assert.equal(r.scheduler, "off", `url=${String(url)}`);
  }
});

test("D7 — LIVELY_BOOT_SCHEMA_ONLY=1 이면 self-rls 뒤에서 멈추고 schema=ready, scheduler=off", async () => {
  const r = await runChain({ env: { LIVELY_BOOT_SCHEMA_ONLY: "1" } });
  assert.deepEqual(r.ran, ALL().slice(0, ALL().indexOf("self-rls") + 1));
  assert.equal(r.schema, "ready");
  assert.equal(r.scheduler, "off");
});

test("D7' — 스키마 전용 부팅은 DB 가 안 닿아도 횟수 제한 뒤 failed 가 된다(호출자가 실패 마커를 기다린다)", async () => {
  const r = await runChain({ env: { LIVELY_BOOT_SCHEMA_ONLY: "1" }, failures: { schemas: Infinity }, reachable: false, reachableDelaysMs: [10, 20] });
  assert.deepEqual(r.sleeps, [10, 20]);
  assert.equal(r.schema, "failed");
});

test("D8 — 스키마 자식은 소유자 DSN 을 받고 나머지 env 는 그대로 넘긴다 · 켜졌을 때의 상한은 10분", () => {
  const env = schemaChildEnv({ ITEMS_DATABASE_URL: "postgres://app@h/db", X: "1" }, "postgres://owner@h/db");
  assert.equal(env.ITEMS_DATABASE_URL, "postgres://owner@h/db");
  assert.equal(env.X, "1");
  assert.equal(SCHEMA_STATEMENT_TIMEOUT_MS, 600_000);
});

// D8 — 스키마 자식의 문장 상한: 명시(0 이상 정수)하면 그 값, 안 줬으면(없음·빈 값·못 읽는 값) 부모의 문장 상한이 켜져 있을 때만
//  10분, 꺼져 있으면(부모 기본 포함) 0. 부모 값은 게이트웨이와 같은 규칙으로 읽는다(못 읽는 값 = 기본 끔). 행마다 시험 하나.
const D8_ROWS: Array<[string, Record<string, string>, string]> = [
  // [이름, 부모 env, 기대 자식 LIVELY_DB_STATEMENT_TIMEOUT_MS]
  ["S1 명시 없음 + 부모 env 없음(기본 끔) → 0", {}, "0"],
  ["S2 명시 없음 + 부모 0 → 0", { LIVELY_DB_STATEMENT_TIMEOUT_MS: "0" }, "0"],
  ["S3 명시 없음 + 부모 120000 → 600000", { LIVELY_DB_STATEMENT_TIMEOUT_MS: "120000" }, "600000"],
  ["S4 경계 — 명시 없음 + 부모 1(켜진 가장 작은 값) → 600000", { LIVELY_DB_STATEMENT_TIMEOUT_MS: "1" }, "600000"],
  ["S5 명시 없음 + 부모 못 읽는 값(부모 기본 끔) → 0", { LIVELY_DB_STATEMENT_TIMEOUT_MS: "abc" }, "0"],
  ["S6 명시 0 + 부모 120000 → 0", { LIVELY_DB_SCHEMA_STATEMENT_TIMEOUT_MS: "0", LIVELY_DB_STATEMENT_TIMEOUT_MS: "120000" }, "0"],
  ["S7 명시 900000 + 부모 없음 → 900000", { LIVELY_DB_SCHEMA_STATEMENT_TIMEOUT_MS: "900000" }, "900000"],
  ["S8 명시 빈 값(안 준 것) + 부모 120000 → 600000", { LIVELY_DB_SCHEMA_STATEMENT_TIMEOUT_MS: "", LIVELY_DB_STATEMENT_TIMEOUT_MS: "120000" }, "600000"],
  ["S9 명시 못 읽는 값(안 준 것) + 부모 0 → 0", { LIVELY_DB_SCHEMA_STATEMENT_TIMEOUT_MS: "10m", LIVELY_DB_STATEMENT_TIMEOUT_MS: "0" }, "0"],
];
for (const [name, parent, want] of D8_ROWS) {
  test(`D8 ${name}`, () => {
    assert.equal(schemaChildEnv({ ...parent }, "postgres://owner@h/db").LIVELY_DB_STATEMENT_TIMEOUT_MS, want);
  });
}

// ── E ────────────────────────────────────────────────────────────────────────

const BODIES = [
  { ok: true, status: "ok" as const, extra: 1 },
  { ok: true, status: "degraded" as const },
  { ok: false, status: "down" as const },
];
const SCHEMAS = ["pending", "ready", "restarting", "failed", "skipped"] as const;

test("E1 — schema 가 ready/skipped 이고 scheduler=failed 면 body.ok 와 무관하게 503·down", () => {
  for (const schema of ["ready", "skipped"] as const) {
    for (const body of BODIES) {
      const g = gateBySchema({ ...body }, schema, "failed");
      const label = `${schema}/${body.status}`;
      assert.equal(g.httpStatus, 503, label);
      assert.equal(g.body.ok, false, label);
      assert.equal(g.body.status, "down", label);
      assert.equal((g.body as Record<string, unknown>).scheduler, "failed", label);
    }
  }
});

test("E2 — scheduler 가 started/off/pending 이면 종전 판정 그대로이고 body 에 scheduler 가 실린다", () => {
  for (const scheduler of ["started", "off", "pending"] as const) {
    for (const schema of SCHEMAS) {
      for (const body of BODIES) {
        const before = gateBySchema({ ...body }, schema);
        const g = gateBySchema({ ...body }, schema, scheduler);
        const label = `${scheduler}/${schema}/${body.status}`;
        assert.deepEqual(g, { httpStatus: before.httpStatus, body: { ...before.body, scheduler } }, label);
        if (schema === "ready" || schema === "skipped") assert.equal(g.httpStatus, body.ok ? 200 : 503, label);
      }
    }
  }
});

test("E3 — scheduler 인자를 안 주면 body 에 scheduler 키가 없다", () => {
  for (const schema of SCHEMAS) {
    for (const body of BODIES) {
      const g = gateBySchema({ ...body }, schema);
      assert.ok(!("scheduler" in g.body), `${schema}/${body.status}`);
    }
  }
});
