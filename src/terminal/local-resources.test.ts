import assert from "node:assert/strict";
import { test } from "node:test";
import { brokerResources, cappedResources, nativeResources, scopeIo, type CapIo } from "./local-resources.js";

const MiB = 1048576;
/** systemd와 커널을 흉내 낸다. 래퍼에 넘긴 값을 그대로 파일에 옮긴다. */
function scope(o: { used?: number; max?: string; high?: string; available?: number } = {}) {
  const f: Record<string, string> = { "memory.max": o.max ?? "max", "memory.high": o.high ?? "max", "cpu.max": "max 100000", "cpu.stat": "usage_usec 5000000", "memory.events": "oom 0\noom_kill 2" };
  const use = (mb: number, cache = 0) => { f["memory.current"] = String(mb * MiB); f["memory.stat"] = `active_file ${cache * MiB}\ninactive_file 0`; };
  use(o.used ?? 500);
  const calls: string[][] = [];
  const bytes = (v: string) => v === "infinity" ? "max" : String(parseInt(v) * MiB);
  const set = async ([high, max, cpu]: string[]) => {
    calls.push([high!, max!, cpu!]);
    if (high !== "-") f["memory.high"] = bytes(high!);
    if (max !== "-") f["memory.max"] = bytes(max!);
    if (cpu !== "-") f["cpu.max"] = cpu === "infinity" ? "max 100000" : `${parseInt(cpu!) * 1000} 100000`;
  };
  const wrapper = { run: set };
  const io: CapIo = { ...scopeIo("run-u1.scope", (args) => wrapper.run(args)), read: async (file) => f[file] ?? null,
    cores: 8, totalMb: 16384, availableMb: async () => o.available ?? 9000, wait: async () => {} };
  const id = `run-u${Math.random()}.scope`;
  const inspect = () => cappedResources(id, { action: "inspect" }, io);
  const act = async (q: { action: "resize" | "release"; cpus?: number; memMb?: number }, policy?: { highMb: number; maxMb: number }) =>
    cappedResources(id, { ...q, policy, version: String((await inspect()).version) }, io);
  return { io, f, id, use, calls, wrapper, inspect, act };
}
const M = (mb: number) => String(mb * MiB);

test("셀프호스팅 세션은 상한이 없는 상태에서도 걸고 풀 수 있다", async () => {
  const s = scope();
  const first = await s.inspect();
  assert.deepEqual([first.status, first.cpus, first.memMb, first.usedMb, first.cpuSeconds, first.oomKills], ["observed", null, null, 500, 5, 2]);
  const set = await s.act({ action: "resize", cpus: 1.5, memMb: 1024 });
  assert.deepEqual([set.status, set.cpus, set.memMb, set.appliesAt], ["applied", 1.5, 1024, "now"]);
  assert.equal((await cappedResources(s.id, { action: "resize", memMb: 2048, version: String(first.version) }, s.io)).status, "stale", "먼저 바뀐 뒤의 옛 요청은 받지 않는다");
  const back = await s.act({ action: "release" });
  assert.deepEqual([back.status, back.cpus, back.memMb, s.f["memory.high"]], ["applied", null, null, "max"]);
});

test("정책이 있으면 두 배까지 늘리고, 반환하면 정책값으로 돌아간다", async () => {
  const s = scope({ max: M(2048), high: M(1536) }), policy = { highMb: 1536, maxMb: 2048 };
  assert.equal((await s.act({ action: "resize", memMb: 4096 }, policy)).status, "applied");
  assert.deepEqual([(await s.act({ action: "resize", memMb: 4097 }, policy)).reason, (await s.act({ action: "resize", cpus: 9 }, policy)).reason], ["memory-ceiling", "cpu-ceiling"]);
  const back = await s.act({ action: "release" }, policy);
  assert.deepEqual([back.status, back.memMb, s.f["memory.max"], s.f["memory.high"]], ["applied", 1536, M(2048), M(1536)]);
});

test("스로틀선만 있는 정책도 최대치와 기본값을 지킨다", async () => {
  const s = scope({ high: M(2048) }), policy = { highMb: 2048, maxMb: 0 };
  const over = await s.act({ action: "resize", memMb: 1_000_000 }, policy);
  assert.deepEqual([over.status, over.reason, over.memMb, (over.ceiling as { memMb: number }).memMb], ["limit", "memory-ceiling", 2048, 4096]);
  assert.deepEqual([(await s.act({ action: "resize", memMb: 4096 }, policy)).status, s.f["memory.max"]], ["applied", M(4096)]);
  assert.deepEqual([(await s.act({ action: "release" }, policy)).status, s.f["memory.max"], s.f["memory.high"]], ["applied", "max", M(2048)]);
});

test("이 컴퓨터에 남은 메모리보다 많이 주지 않는다", async () => {
  const s = scope({ max: M(1024), available: 1500 });
  const r = await s.act({ action: "resize", memMb: 2048 });
  assert.deepEqual([r.status, r.reason, (r.available as { memMb: number }).memMb], ["capacity", "node-memory", 976]);
  assert.deepEqual(s.calls, []);
});

test("쓰는 양보다 작게 줄이지 않고, 줄이지 못하면 원래 상한을 그대로 돌려놓는다", async () => {
  const s = scope({ used: 1000, max: M(4096), high: M(3072) });
  const no = await s.act({ action: "resize", memMb: 1100 });
  assert.deepEqual([no.status, no.reason, (no.floor as { memMb: number }).memMb, s.calls.length], ["restart-required", "memory-in-use", 1216, 0]);
  // 확인하는 사이에 사용량이 늘었다.
  const run = s.wrapper.run; s.wrapper.run = async (a) => { await run(a); s.use(2000); };
  const raced = await s.act({ action: "resize", memMb: 1280 });
  assert.deepEqual([raced.status, s.f["memory.max"], s.f["memory.high"]], ["restart-required", M(4096), M(3072)]);
  s.wrapper.run = run; s.use(1000); s.calls.length = 0;
  assert.equal((await s.act({ action: "resize", memMb: 1280 })).status, "applied");
  assert.deepEqual(s.calls, [["1184M", "-", "-"], ["infinity", "1280M", "-"]], "스로틀선을 먼저 건다");
});

test("쓰는 중에 반환하면 CPU만 돌려주고, 자동으로 이어 준다고 말하지 않는다", async () => {
  const s = scope({ max: M(1024) }), policy = { highMb: 0, maxMb: 1024 };
  await s.act({ action: "resize", cpus: 2, memMb: 2048 }, policy);
  s.use(1500);
  const r = await s.act({ action: "release" }, policy);
  assert.deepEqual([r.status, r.reason, r.appliesAt, r.cpus, r.memMb], ["releasing", "memory-in-use", null, null, 2048]);
  s.use(200);
  assert.deepEqual([(await s.act({ action: "release" }, policy)).status, s.f["memory.max"]], ["applied", M(1024)]);
});

test("같은 판 번호로 함께 온 요청은 하나만 적용한다", async () => {
  const s = scope(), version = String((await s.inspect()).version);
  const all = await Promise.all([1024, 2048, 3072].map((memMb) => cappedResources(s.id, { action: "resize", memMb, version }, s.io)));
  assert.deepEqual(all.map((r) => r.status), ["applied", "stale", "stale"]);
  assert.equal(s.f["memory.max"], M(1024));
});

test("systemd가 값을 늦게 옮겨도 반영된 뒤에 답한다", async () => {
  const s = scope(), run = s.wrapper.run;
  let late: (() => Promise<void>) | null = null, waits = 0;
  s.wrapper.run = async (a) => { late = () => run(a); };
  s.io.wait = async () => { if (++waits === 3) await late?.(); };
  const r = await s.act({ action: "resize", cpus: 2 });
  assert.deepEqual([r.status, r.cpus, waits], ["applied", 2, 3]);
});

test("명령이 성공해도 실제 값이 다르면 적용했다고 답하지 않는다", async () => {
  const s = scope();
  s.wrapper.run = async () => {};
  assert.equal((await s.act({ action: "resize", cpus: 2 })).status, "reconcile-required");
  s.wrapper.run = async () => { throw Error("sudo"); };
  assert.equal((await s.act({ action: "resize", memMb: 2048 })).status, "reconcile-required");
  s.io.read = async () => null;
  assert.equal((await s.inspect()).status, "unavailable");
});

test("바로 뜬 하네스는 상한이 없다고 알리고, 컴퓨터에 모자란 요청만 부족하다고 답한다", async () => {
  const deps = { usage: async () => ({ usedMb: 900, cpuSeconds: 12, processes: 4 }), freeMb: async () => 100 };
  const r = await nativeResources([1], { action: "inspect" }, deps);
  assert.deepEqual([r.status, r.enforced, r.usedMb, r.cpuSeconds, r.memMb, r.reason], ["observed", false, 900, 12, null, "no-limit"]);
  assert.deepEqual([(await nativeResources([1], { action: "resize", memMb: 950 }, deps)).status, (await nativeResources([1], { action: "resize", memMb: 1001 }, deps)).reason,
    (await nativeResources([1], { action: "resize", cpus: 4096 }, deps)).reason, (await nativeResources([1], { action: "release" }, deps)).status], ["observed", "node-memory", "node-cpu", "observed"]);
  assert.equal((await nativeResources([1], { action: "inspect" }, { ...deps, usage: async () => null })).usedMb, null, "못 잰 것을 0으로 답하지 않는다");
});

test("브로커에는 기존 세션만 묻는다. 옛 브로커와 사라진 세션을 성공으로 읽지 않는다", async () => {
  const q = { action: "resize" as const, memMb: 4096, version: "c".repeat(32), limits: { memMb: 5120, extraMb: 5120 } };
  const ok = await brokerResources(["relay"], "box-me-1", q, async (_argv, req) => {
    assert.deepEqual([req.noCreate, req.sessionId, req.resources], [true, "box-me-1", { action: "resize", version: q.version, cpus: undefined, memMb: 4096, limits: q.limits }]);
    return { container: "c", created: false, resources: { status: "applied" } };
  });
  assert.equal(ok.status, "applied");
  await brokerResources([], "box-me-1", { ...q, whenFree: true }, async (_argv, req) => {
    assert.equal((req.resources as { whenFree?: boolean }).whenFree, true, "쓰는 양이 줄 때 적용하라는 말을 브로커까지 전한다");
    return { container: "c", created: false, resources: { status: "releasing" } };
  });
  assert.equal((await brokerResources([], "box-me-1", q, async () => ({ container: "legacy", created: false }))).reason, "old-executor");
  assert.equal((await brokerResources([], "box-me-1", q, async () => { throw Error("훅 종료코드 1: LVLY_NO_SESSION_CONTAINER: 없다"); })).status, "unavailable");
  await assert.rejects(brokerResources([], "box-me-1", q, async () => { throw Error("시간초과"); }));
});
