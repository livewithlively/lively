// 시각형 크론 판정(cron-due.ts)을 틱마다 불러 보는 시뮬레이터 — cron-due.test.ts(표 G1·G2)와 cron-due-late-tick.test.ts(표 G1b)가 함께 쓴다.
import { cronDue } from "../cron-due.js";
import { parseCron, nextCronTime } from "../cron-expr.js";

const ms = (iso: string): number => Date.parse(iso);

//  틱을 흉내 낸다 — engine 처럼 due 면 그 틱 시각을 last_run_at(실행 시작)으로 적는다.
//  delay(i) = i 번째 틱이 제 시각보다 늦게 온 몫(ms) — CP 가 부르는 틱은 제때 안 올 수 있다.
export type Delay = (i: number) => number;
const ON_TIME: Delay = () => 0;
function simulate(expr: string, offsetMs: number, tickMs: number, phaseMs: number, startIso: string, hours: number, delay: Delay): number[] {
  const start = ms(startIso);
  let last: string = new Date(start + offsetMs).toISOString(); // 정상 상태: 직전 회차를 지연대로 돌았다
  const runs: number[] = [];
  for (let i = 0, t0 = start + offsetMs + phaseMs; t0 < start + hours * 3_600_000; i++, t0 += tickMs) {
    const t = t0 + delay(i);
    if (cronDue({ expr, lastRunAt: last, now: t, tz: "UTC", offsetMs })) { runs.push(t); last = new Date(t).toISOString(); }
  }
  return runs;
}
//  매치마다 [매치 + 지연, + 틱 + 최대 늦음) 안에 정확히 한 번 · 그 밖의 실행은 없다.
export function missesAndExtras(expr: string, offsetMs: number, tickMs: number, phaseMs: number, startIso: string, hours: number,
  delay: Delay = ON_TIME, maxDelayMs = 0) {
  const runs = simulate(expr, offsetMs, tickMs, phaseMs, startIso, hours, delay);
  const end = ms(startIso) + hours * 3_600_000;
  const win = tickMs + maxDelayMs;
  let misses = 0, used = 0, until = 0;
  const parsed = parseCron(expr);
  for (let m = nextCronTime(parsed, new Date(ms(startIso)), "UTC")!.getTime(); m + offsetMs + win <= end;
    m = nextCronTime(parsed, new Date(m), "UTC")!.getTime()) {
    const hit = runs.filter((r) => r >= m + offsetMs && r < m + offsetMs + win).length;
    if (hit !== 1) misses++;
    used += hit;
    until = m + offsetMs + win;
  }
  //  마지막 창 뒤(시뮬레이션 끝에 걸친 회차)의 실행은 세지 않는다.
  return { misses, extras: runs.filter((r) => r < until).length - used };
}
//  [식, 최소 매치 간격(분)] — 7분 간격 식은 시간 경계에서 11분이 된다(*/7 은 56→다음 시 0 이 4분이라 쓰지 않는다).
export const EXPRS: Array<[string, number]> = [
  ["0 * * * *", 60], ["*/30 * * * *", 30], ["*/10 * * * *", 10], ["0,7,14,21,28,35,42,49 * * * *", 7],
  ["*/6 * * * *", 6], ["*/5 * * * *", 5], ["*/2 * * * *", 2],
];
