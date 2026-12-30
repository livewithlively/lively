import test from "node:test";
import assert from "node:assert/strict";
import { childRoom, freeBytes, readFreeBytes, CHILD_NEED, SETTLE_MS } from "./child-room.js";

const MB = 1024 * 1024;
function fake(free: () => number | null) {
  let t = 0;
  return { free: async () => free(), now: () => t, sleep: async (ms: number) => { t += ms; }, tick: (ms: number) => { t += ms; } };
}

test("남은 메모리 — 비울 수 있는 캐시는 빼고, 상한이 없거나 못 읽으면 모른다", () => {
  assert.equal(freeBytes("1000\n", "700\n", "anon 1\ninactive_file 200\n"), 500);
  assert.equal(freeBytes("1000", "700", null), 300);
  for (const [m, c] of [["max", "7"], [null, "7"], ["10", null], ["", ""]] as const) assert.equal(freeBytes(m, c, null), null);
});

test("제 cgroup 자리에서 읽는다", async () => {
  const f: Record<string, string> = { "/proc/self/cgroup": "0::/a.slice/b.service\n", "/sys/fs/cgroup/a.slice/b.service/memory.max": "10", "/sys/fs/cgroup/a.slice/b.service/memory.current": "4" };
  assert.equal(await readFreeBytes(async (p) => f[p] ?? null), 6);
  assert.equal(await readFreeBytes(async () => null), null);
});

test("한꺼번에 부르면 남은 만큼만 받고, 끝난 자리는 다음 차례가 받는다", async () => {
  let used = 0; const d = fake(() => 800 * MB - used); const take = childRoom(d);
  const a = await take(0), b = await take(0);
  assert.ok(a && b);
  assert.equal(await take(5_000), null, "막 띄운 둘의 몫을 빼면 자리가 없다");
  used = 600 * MB; d.tick(SETTLE_MS);
  assert.equal(await take(5_000), null);
  used = 300 * MB; a();
  assert.ok(await take(0));
});

test("먼저 온 수집이 먼저 받는다", async () => {
  let free = 0; const d = fake(() => free); const take = childRoom(d); await take(0);
  const got: number[] = []; const ps = [1, 2].map((n) => take(60_000).then((r) => { got.push(n); return r; }));
  free = 10 * CHILD_NEED; await Promise.all(ps);
  assert.deepEqual(got, [1, 2]);
});

test("도는 수집이 없거나 상한을 모르면 기다리지 않는다", async () => {
  assert.ok(await childRoom(fake(() => 0))(0));
  const take = childRoom(fake(() => null)); for (let i = 0; i < 20; i++) assert.ok(await take(0));
});
