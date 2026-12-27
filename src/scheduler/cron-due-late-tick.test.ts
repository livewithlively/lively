// 시각형 크론 due 판정 — 늦게 오는 틱(표 G1b). 나머지 표는 cron-due.test.ts 에 있다.
//  파일을 나눈 까닭: G1 과 G1b 가 이 판정 시험의 시간을 반씩 쓴다(순수 계산). 한 파일이면 CI 에서 무거운 시험과 나란히 돌 때
//   파일당 45초 예산을 넘는다(실측 2026-12-24 — 47.4초 · 47.6초).
import test from "node:test";
import assert from "node:assert/strict";
import { cronStaggerOffsetMs } from "./cron-stagger.js";
import { EXPRS, missesAndExtras, type Delay } from "./__fixtures__/cron-ticks.js";

test("G1b ★ 늦게 오는 5분 틱(0~60초) — 그래도 회차를 건너뛰거나 두 번 돌지 않는다", () => {
  const tick = 300_000, maxDelay = 60_000;
  const delays: Array<[string, Delay]> = [
    ["7틱마다 60초", (i) => (i % 7 === 6 ? maxDelay : 0)],
    ["0~60초 고루", (i) => ((i * 37) % 61) * 1_000],
  ];
  const ids = Array.from({ length: 40 }, (_, i) => `job-${i}`);
  for (const [expr, gapMin] of EXPRS) {
    if (tick + maxDelay > gapMin * 60_000) continue; // 지연 없이도 늦음만으로 건너뛰는 간격(종전)
    for (const id of ids) {
      const off = cronStaggerOffsetMs(id, expr, 90);
      for (const [name, delay] of delays) {
        for (const phase of [0, tick / 2, tick - 1_000]) {
          const r = missesAndExtras(expr, off, tick, phase, "2026-11-07T00:00:00Z", 6, delay, maxDelay);
          assert.deepEqual(r, { misses: 0, extras: 0 }, `${expr} id=${id} off=${off} ${name} phase=${phase}`);
        }
      }
    }
  }
});
