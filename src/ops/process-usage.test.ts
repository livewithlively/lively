import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCim, parseCpuTime, parsePs, processUsage, usageOf } from "./process-usage.js";

test("맥과 리눅스의 누적 CPU 시간 표기를 초로 읽는다", () => {
  assert.deepEqual(["0:03.45", "123:45.60", "01:02:03", "2-03:04:05"].map(parseCpuTime), [3.45, 7425.6, 3723, 183845]);
  for (const bad of ["", "12", "a:b", "1:2:3:4"]) assert.equal(parseCpuTime(bad), null);
});

test("판의 첫 프로세스와 모든 자손을 한 번씩 더한다. 다른 세션은 세지 않는다", () => {
  const table = parsePs(["  10     1  2048   0:01.00", "  11    10  4096   0:02.50", "  12    11 10240  1:00.00", "  20     1 99999   9:00.00", "PID PPID RSS TIME", "13 11 5"].join("\n"));
  assert.equal(table.size, 4);
  assert.deepEqual(usageOf(table, [10, 12]), { usedMb: 16, cpuSeconds: 63.5, processes: 3 });
  assert.equal(usageOf(table, [999]), null, "사라진 판을 0으로 답하지 않는다");
  assert.deepEqual(usageOf(new Map([[1, { ppid: 2, rssKb: 1024, cpuSec: 1 }], [2, { ppid: 1, rssKb: 1024, cpuSec: 1 }]]), [1]), { usedMb: 2, cpuSeconds: 2, processes: 2 });
});

test("윈도우 프로세스 목록을 읽는다. 하나뿐이면 배열이 아니다", () => {
  const row = { ProcessId: 5, ParentProcessId: 1, WorkingSetSize: 52428800, KernelModeTime: 10000000, UserModeTime: 25000000 };
  for (const json of [JSON.stringify(row), "\uFEFF" + JSON.stringify([row, { ProcessId: null }])]) {
    assert.deepEqual(usageOf(parseCim(json), [5]), { usedMb: 50, cpuSeconds: 3.5, processes: 1 });
  }
  assert.equal(parseCim("오류").size, 0);
});

test("이 컴퓨터에서 자기 프로세스를 실제로 잰다", { skip: process.platform === "win32" }, async () => {
  const use = await processUsage([process.pid]);
  assert.ok(use && use.usedMb > 10 && use.cpuSeconds >= 0 && use.processes >= 1, JSON.stringify(use));
});
