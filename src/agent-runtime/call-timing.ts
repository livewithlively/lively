// 앱 호출 · 슬랙 호출 · 예약이 같은 뜻으로 쓰는 항목과 그 판정. 저장할 때와 시작할 때 모두 여기만 읽는다.
import { z } from "zod";

const utc=z.string().datetime().regex(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/);
const activeWindow=z.object({start:utc.optional(),end:utc.optional()}).strict()
  .refine(value=>!!(value.start || value.end) && (!value.start || !value.end || Date.parse(value.start)<Date.parse(value.end)));
export const callItems = {
  description:z.string().trim().min(1).max(500).refine(s=>!s.includes("\0")).nullable().optional(),
  active_window:activeWindow.nullable().optional(),
  exceptions:z.array(z.string().date()).min(1).max(100).refine(days=>days.length===new Set(days).size).nullable().optional(),
};
export type CallTiming = {
  active_window?: { start?: string; end?: string } | null;
  exceptions?: string[] | null;
};
/** 구독 자격은 새 요청을 받을 때와 실제로 시작할 때 확인한다. 이미 시작한 업무에는 적용하지 않는다. */
export function triggerTimeIssue(rule:CallTiming,time:number,timezone:string):string|null {
  const window=rule.active_window;
  if (window?.start && time<Date.parse(window.start)) return "설정한 호출 기간이 아직 시작되지 않았습니다.";
  if (window?.end && time>=Date.parse(window.end)) return "설정한 호출 기간이 종료됐습니다.";
  if (rule.exceptions?.length) {
    const day=new Intl.DateTimeFormat("sv-SE",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit"}).format(time);
    if (rule.exceptions.includes(day)) return "워크스페이스 시간대로 이 날짜는 호출에서 제외했습니다.";
  }
  return null;
}
