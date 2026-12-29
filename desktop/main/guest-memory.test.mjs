import test from "node:test";
import assert from "node:assert/strict";
import { readHostMemory, startupMemoryMb } from "./guest-memory.mjs";

test("맥은 빈 메모리의 양 대신 운영체제의 경고와 심각 단계를 본다", async () => {
  for (const [level, expected] of [["1", false], ["2", true], ["4", true], ["", undefined], ["0", undefined], ["21", undefined]]) {
    const run = async (cmd, args, options) => {
      assert.equal(cmd, "/usr/sbin/sysctl");
      assert.deepEqual(args, ["-n", "kern.memorystatus_vm_pressure_level"]);
      assert.ok(options.timeout > 0);
      return { stdout: level + "\n" };
    };
    const result = await readHostMemory({ platform: "darwin", run, free: () => assert.fail() });
    assert.equal(result?.pressure, expected);
    assert.equal(startupMemoryMb(8192, result), expected ? 4096 : 8192);
  }
});

test("윈도우의 여유 기준은 전체의 10%이며 1~2기가 범위 안에 있다", async () => {
  const read = (mem, avail) => readHostMemory({ platform: "win32", total: () => mem * 2 ** 20, free: () => avail * 2 ** 20 });
  for (const [mem, threshold] of [[8192, 1024], [15360, 1536], [65536, 2048]]) {
    for (const delta of [-1, 0, 1]) {
      const availableMb = threshold + delta;
      assert.deepEqual(await read(mem, availableMb), { pressure: delta <= 0, availableMb });
    }
  }
  for (const free of [NaN, -1, 16385]) assert.equal(await read(16384, free), null);
  assert.equal(await read(0, 0), null);
  assert.equal(await readHostMemory({ platform: "linux" }), null);
});

test("윈도우의 이번 크기는 여유 메모리에 맞춰 줄이고 설정과 3기가 하한을 지킨다", () => {
  for (const [availableMb, mb] of [[0, 3072], [5120, 3072], [6143, 3072], [6144, 4096], [10239, 7168], [10240, 8192], [65536, 8192]]) {
    assert.equal(startupMemoryMb(8192, { availableMb }), mb);
  }
  assert.equal(startupMemoryMb(3072, { pressure: true }), 3072);
  assert.equal(startupMemoryMb(8192, null), 8192);
});
