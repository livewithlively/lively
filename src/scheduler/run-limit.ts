// 예약한 AI 작업 한 번의 시간 상한(#6830). 분으로 적고, 비우면 위탁의 기본값(60분)이다.
//  순수 규칙만 둔다. 저장(capabilities/cron.ts)과 실행(actions/agent.ts)이 같은 것으로 읽는다.

/** 위탁이 받는 가장 긴 시간(6시간. node/task-store.createTask). */
export const RUN_LIMIT_MAX_MIN = 360;

/** 적은 값을 분으로 읽는다. 비었으면 null, 받을 수 없는 값이면 undefined. 화면은 글자로, 도구는 숫자로 보낸다. */
export function runLimitMin(v: unknown): number | null | undefined {
  if (v == null || (typeof v === "string" && !v.trim())) return null;
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= RUN_LIMIT_MAX_MIN ? n : undefined;
}
