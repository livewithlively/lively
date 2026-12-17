// 프로젝트·태스크 상태 값(#6549) — 저장 값과 도구 값은 todo | in_progress | done 셋이다. 순수 함수(DB 없음).
//  옛 값 active 는 in_progress 와 같은 뜻이다(categoryOf 도 둘 다 started). 새로 쓰지 않는다 — 쓰는 길(project-store 의
//  생성·상태 변경)이 normalizeStatus 를 거친다. 읽는 쪽과 도구 입력(MCP·REST)에서만 in_progress 의 별칭으로 받는다.
//  이미 저장된 active 는 부팅 이주가 옮긴다(schema/project.ts 5k). 커스텀 상태는 지금처럼 status_raw 에 두고 status 는 그 투영이다.
//  화면 쪽 같은 규칙은 web/lib/proj-status.ts.

/** 저장 값 셋 — 할 일 · 진행 중 · 완료. */
export const NATIVE_STATUSES = ["todo", "in_progress", "done"] as const;
export type NativeStatus = typeof NATIVE_STATUSES[number];

/** 도구·REST 입력이 받는 값 — 셋 + 옛 별칭 active(받으면 in_progress 로 저장한다). */
export const STATUS_INPUTS = ["todo", "in_progress", "done", "active"] as const;

/** 쓰기 직전 정규화 — 옛 active 는 in_progress. 그 밖의 값은 그대로 둔다(검증은 부른 쪽과 CHECK 가 한다). */
export function normalizeStatus(status: string): string {
  return status === "active" ? "in_progress" : status;
}

/** 상태 필터가 잡을 저장 값 — in_progress(또는 별칭 active)로 거르면 아직 옮겨지지 않은 옛 active 행도 함께 잡는다. */
export function statusFilterValues(status: string): string[] {
  const s = normalizeStatus(status);
  return s === "in_progress" ? ["in_progress", "active"] : [s];
}
