import assert from "node:assert/strict";
import os from "node:os";
import { test } from "node:test";
import { brokerResources, nativeResources, scopeResources, type ScopeIo } from "./local-resources.js";

const MiB = 1048576;
/** systemd와 커널을 흉내 낸다. limit은 받은 값을 그대로 파일에 옮긴다. */
function scope(o: { used?: number; cache?: number; max?: string; available?: number } = {}) {
  const f: Record<string, string> = { "memory.max": o.max ?? "max", "memory.high": "max", "cpu.max": "max 100000", "cpu.stat": "usage_usec 5000000", "memory.events": "oom 0\noom_kill 2" };
  const use = (mb: number, cache = 0) => { f["memory.current"] = String(mb * MiB); f["memory.stat"] = `active_file ${cache * MiB}\ninactive_file 0`; };
  use(o.used ?? 500, o.cache);
  const calls: string[][] = [];
  const bytes = (v: string) => v === "infinity" ? "max" : String(parseInt(v) * MiB);
  const io: ScopeIo = {
    cores: 8, availableMb: async () => o.available ?? 9000, wait: async () => {},
    read: async (_unit, file) => f[file] ?? null,
    limit: async (...a) => {
      calls.push(a.slice(1));
      const [, high, max, cpu] = a;
      if (high !== "-") f["memory.high"] = bytes(high);
      if (max !== "-") f["memory.max"] = bytes(max);
      if (cpu !== "-") f["cpu.max"] = cpu === "infinity" ? "max 100000" : `${parseInt(cpu) * 1000} 100000`;
    },
  };
  const unit = "run-u1.scope";
  const act = async (q: { action: "resize" | "release"; cpus?: number; memMb?: number }, policy?: { highMb: number; maxMb: number }) =>
    scopeResources(unit, { ...q, policy, version: String((await scopeResources(unit, { action: "inspect" }, io)).version) }, io);
  return { io, f, unit, use, calls, act };
}

test("셀프호스팅 세션은 상한이 없는 상태에서도 걸고 풀 수 있다", async () => {
  const s = scope();
  const first = await scopeResources(s.unit, { action: "inspect" }, s.io);
  assert.deepEqual([first.status, first.cpus, first.memMb, first.usedMb, first.cpuSeconds, first.oomKills], ["observed", null, null, 500, 5, 2]);
  const set = await s.act({ action: "resize", cpus: 1.5, memMb: 1024 });
  assert.deepEqual([set.status, set.cpus, set.memMb, set.appliesAt], ["applied", 1.5, 1024, "now"]);
  assert.equal((await scopeResources(s.unit, { action: "resize", memMb: 2048, version: String(first.version) }, s.io)).status, "stale", "먼저 바뀐 뒤의 옛 요청은 받지 않는다");
  const back = await s.act({ action: "release" });
  assert.deepEqual([back.status, back.cpus, back.memMb], ["applied", null, null]);
  assert.equal(s.f["memory.high"], "max");
});

test("정책이 있으면 두 배까지 늘리고, 반환하면 정책값으로 돌아간다", async () => {
  const s = scope({ max: String(2048 * MiB) }), policy = { highMb: 1536, maxMb: 2048 };
  if (os.totalmem() < 6 * 1024 * MiB) return;
  assert.equal((await s.act({ action: "resize", memMb: 4096 }, policy)).status, "applied");
  assert.deepEqual([(await s.act({ action: "resize", memMb: 4097 }, policy)).reason, (await s.act({ action: "resize", cpus: 9 }, policy)).reason], ["memory-ceiling", "cpu-ceiling"]);
  const back = await s.act({ action: "release" }, policy);
  assert.deepEqual([back.status, back.memMb, s.f["memory.high"]], ["applied", 2048, String(1536 * MiB)]);
});

test("이 컴퓨터에 남은 메모리보다 많이 주지 않는다", async () => {
  const s = scope({ max: String(1024 * MiB), available: 1500 });
  const r = await s.act({ action: "resize", memMb: 2048 });
  assert.deepEqual([r.status, r.reason, (r.available as { memMb: number }).memMb], ["capacity", "node-memory", 976]);
  assert.deepEqual(s.calls, []);
});

test("쓰는 양보다 작게 줄이지 않고, 줄일 때는 스로틀선을 먼저 건다", async () => {
  const s = scope({ used: 1000, max: String(4096 * MiB) });
  const no = await s.act({ action: "resize", memMb: 1100 });
  assert.deepEqual([no.status, no.reason, (no.floor as { memMb: number }).memMb, s.calls.length], ["restart-required", "memory-in-use", 1216, 0]);
  assert.equal((await s.act({ action: "resize", memMb: 1280 })).status, "applied");
  assert.deepEqual(s.calls, [["1184M", "-", "-"], ["infinity", "1280M", "-"]]);
  // 확인하는 사이에 사용량이 늘면 상한을 건드리지 않고 스로틀선을 푼다.
  s.use(200); s.calls.length = 0; s.io.wait = async () => {};
  const limit = s.io.limit; s.io.limit = async (...a) => { await limit(...a); s.use(1200); };
  const raced = await s.act({ action: "resize", memMb: 512 });
  assert.deepEqual([raced.status, raced.memMb, s.f["memory.high"]], ["restart-required", 1280, "max"]);
});

test("systemd가 값을 늦게 옮겨도 반영된 뒤에 답한다", async () => {
  const s = scope(), limit = s.io.limit;
  let late: (() => Promise<void>) | null = null, waits = 0;
  s.io.limit = async (...a) => { late = () => limit(...a); };
  s.io.wait = async () => { if (++waits === 3) await late?.(); };
  const r = await s.act({ action: "resize", cpus: 2, memMb: 2048 });
  assert.deepEqual([r.status, r.cpus, r.memMb, waits], ["applied", 2, 2048, 3]);
});

test("명령이 성공해도 실제 값이 다르면 적용했다고 답하지 않는다", async () => {
  const s = scope();
  s.io.limit = async () => {};
  assert.equal((await s.act({ action: "resize", cpus: 2 })).status, "reconcile-required");
  s.io.limit = async () => { throw Error("sudo"); };
  assert.equal((await s.act({ action: "resize", memMb: 2048 })).status, "reconcile-required");
  s.io.read = async () => null;
  assert.equal((await scopeResources(s.unit, { action: "inspect" }, s.io)).status, "unavailable");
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
  assert.equal((await brokerResources([], "box-me-1", q, async () => ({ container: "legacy", created: false }))).reason, "old-executor");
  assert.equal((await brokerResources([], "box-me-1", q, async () => { throw Error("훅 종료코드 1: LVLY_NO_SESSION_CONTAINER: 없다"); })).status, "unavailable");
  await assert.rejects(brokerResources([], "box-me-1", q, async () => { throw Error("시간초과"); }));
});
