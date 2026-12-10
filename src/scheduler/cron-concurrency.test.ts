// 크론 동시 실행 상한 — due 잡을 한 틱에 전부 띄우면 크론이 DB 풀을 다 차지해 대화형 요청이 풀 대기로 멈춘다.
//  회귀 대상: ① 환경값 해석(잘못 쓴 값이 무제한으로 새지 않게) ② 자리 수 계산 ③ 오래 기다린 잡부터 자리를 받는다.
import assert from "node:assert/strict";
import { cronMaxConcurrency, pickCronRunnable, rotate, DEFAULT_CRON_MAX_CONCURRENCY } from "./cron-concurrency.js";

{
  const D = DEFAULT_CRON_MAX_CONCURRENCY;
  const cases: Array<[string | undefined, number]> = [
    [undefined, D], ["", D], ["  ", D], ["abc", D], ["-1", D], ["Infinity", D],
    ["0.5", D], ["0", 0], ["4", 4], [" 12 ", 12], ["3.9", 3],
  ];
  for (const [raw, want] of cases) assert.equal(cronMaxConcurrency(raw), want, `CRON_MAX_CONCURRENCY=${JSON.stringify(raw)}`);
}

{
  const job = (id: string, last: string | null) => ({ id, last_run_at: last });
  const due = [
    job("recent", "2026-12-09T10:00:00Z"),
    job("never", null),
    job("old", "2026-12-01T00:00:00Z"),
    job("mid", "2026-12-05T00:00:00Z"),
    job("broken-date", "not a date"),
  ];

  const off = pickCronRunnable(due, 50, 0);
  assert.equal(off.run.length, due.length, "상한 0 = 끔 — 전부 띄운다");
  assert.equal(off.deferred.length, 0);

  const some = pickCronRunnable(due, 1, 4);
  assert.deepEqual(some.run.map((j) => j.id), ["broken-date", "never", "old"], "남은 자리(4-1=3)만큼, 한 번도 안 돈(또는 시각을 못 읽는) 잡과 오래 기다린 잡부터");
  assert.deepEqual(some.deferred.map((j) => j.id), ["mid", "recent"], "나머지는 다음 틱으로 미룬다");

  const full = pickCronRunnable(due, 4, 4);
  assert.equal(full.run.length, 0, "자리가 없으면 아무것도 띄우지 않는다");
  assert.equal(full.deferred.length, due.length);

  const over = pickCronRunnable(due, 9, 4);
  assert.equal(over.run.length, 0, "수동 실행으로 상한을 넘겨 돌고 있어도 음수 자리가 되지 않는다");

  assert.deepEqual(pickCronRunnable([], 0, 4), { run: [], deferred: [] });
}

{
  const ws = ["a", "b", "c"];
  assert.deepEqual([0, 1, 2, 3].map((i) => rotate(ws, i).join("")), ["abc", "bca", "cab", "abc"], "틱마다 시작 워크스페이스가 한 칸씩 돈다");
  assert.deepEqual(rotate(["a"], 5), ["a"]);
  assert.deepEqual(rotate([], 5), []);
}

console.log("cron-concurrency.test.ts ok — 환경값 해석 · 남은 자리 계산 · 오래 기다린 잡 우선 · 워크스페이스 순회 회전");
