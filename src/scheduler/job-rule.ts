// 반복 예약에 거는 실행 기간 · 제외일 · 하루 상한(#6933). 앱 호출 · 슬랙 호출과 같은 이름이고 같은 판정(agent-runtime/call-timing.ts)이다.
//  순수 규칙만 둔다. 저장(capabilities/cron.ts)과 실행(actions/agent.ts)이 같은 것으로 읽는다.
import { z } from "zod";
import { callItems, triggerTimeIssue } from "../agent-runtime/call-timing.js";

/** 반복 예약에 정할 수 있는 가장 큰 하루 횟수. 슬랙 호출의 상한과 같다. */
export const JOB_DAILY_MAX = 300;
//  화면은 하루 상한을 글자로 보낸다.
const count = z.union([z.number(), z.string().trim().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().min(1).max(JOB_DAILY_MAX));
const rule = z.object({ active_window: callItems.active_window, exceptions: callItems.exceptions, daily_limit: count.nullable().optional() });
export type JobRule = z.infer<typeof rule>;
const WHY: Record<keyof JobRule, string> = {
  active_window: "실행 기간(active_window)은 start와 end 가운데 하나 이상을 UTC 시각으로 적고, 종료는 시작보다 늦어야 합니다. 예: {\"start\":\"2027-01-04T00:00:00Z\"}",
  exceptions: "실행 제외일(exceptions)은 겹치지 않는 날짜를 100일까지 적습니다. 예: [\"2027-01-01\"]",
  daily_limit: `하루 상한(daily_limit)은 1회부터 ${JOB_DAILY_MAX}회까지 정할 수 있습니다`,
};
const KEYS = Object.keys(WHY) as Array<keyof JobRule>;

/** 저장할 params 를 정리한다. 비운 칸(null · 빈 글)은 지우고, 받을 수 없는 값이면 까닭을 돌려준다. */
export function ruledParams(params: Record<string, unknown>, runOnce: boolean): { params: Record<string, unknown>; issue?: string } {
  const next = { ...params };
  for (const key of KEYS) {
    if (!(key in next)) continue;
    if (next[key] == null || next[key] === "") { delete next[key]; continue; }
    if (runOnce) return { params, issue: "한 번만 실행하는 예약에는 실행 기간 · 제외일 · 하루 상한을 정할 수 없습니다" };
    const read = rule.shape[key].safeParse(next[key]);
    if (!read.success) return { params, issue: WHY[key] };
    next[key] = read.data;
  }
  return { params: next };
}

/** 시계가 부른 이번 차례를 거를 까닭. 정한 것이 없으면 세지 않는다. used 는 최근 24시간에 이 예약이 시킨 일의 수다. */
export async function jobHold(params: Record<string, unknown>, at: { now: number; timezone: () => Promise<string>; used: () => Promise<number> }): Promise<string | null> {
  if (!KEYS.some((k) => params[k] != null)) return null;
  const read = rule.safeParse(params);
  if (!read.success) return "예약의 실행 기간 · 제외일 · 하루 상한을 읽지 못했습니다. 예약을 다시 저장해 주세요";
  const { active_window, exceptions, daily_limit } = read.data;
  const time = active_window || exceptions?.length ? triggerTimeIssue({ active_window, exceptions }, at.now, await at.timezone()) : null;
  if (time) return time;
  return daily_limit != null && await at.used() >= daily_limit ? "하루 실행 한도에 도달했습니다." : null;
}
