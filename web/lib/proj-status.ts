// 프로젝트·태스크 상태 값의 화면 쪽 규칙(#6549 · #499) — 순수 잎 모듈(DOM 없음). 시험: scripts/proj-status.test.mjs.
//  저장 값은 todo | in_progress | done 셋이다. 옛 값 active 는 in_progress 와 같은 뜻으로 읽는다(서버 v6/project-status.ts 와 같은 규칙).
//  커스텀 상태(리스트 settings.statuses · 스페이스 기본 템플릿)는 status_raw 에 키로 두고, status 에는 그 네이티브 투영을 함께 쓴다.

export type NativeStatus = 'todo' | 'in_progress' | 'done';

/** 커스텀 상태 정의 — pjvListStatusDefs 가 만드는 모양(frac 은 pjvAssignFracs 가 붙인다). */
export interface StatusDefLike { key: string; category?: string | null; frac?: number }

const isClosedCat = (c: string | null | undefined): boolean => c === 'done' || c === 'closed';

/** 저장 값 → 세 칸 중 하나. 옛 active 는 진행 중, 모르는 값과 빈 값은 할 일(종전 pjvStatusMeta 의 기본값). */
export function statusBucket(status: string | null | undefined): NativeStatus {
  if (status === 'done') return 'done';
  if (status === 'in_progress' || status === 'active') return 'in_progress';
  return 'todo';
}

/**
 * 커스텀 상태 하나를 골랐을 때 함께 저장할 네이티브 status(#499).
 *  Done · Closed 는 done. Active 버킷의 **첫 상태**는 todo, 그 뒤 Active 는 in_progress.
 *  첫 Active 는 화면이 점선 빈 링(진행도 0)으로 그리는 «할 일» 단계다 — 기본 3단계의 todo, ClickUp 의 open 형 상태가 이 자리다.
 *  종전엔 카테고리만 보고 Active 를 모두 in_progress 로 보내 «할 일» 단계가 진행 중으로 저장됐다(status_category 도 started).
 *  첫 상태는 pjvAssignFracs 가 붙인 frac 0 으로 가린다(화면이 그리는 그대로라, 보드가 칸 순서를 뒤집어 넘겨도 맞다).
 *  frac 이 없으면 defs(그 리스트의 정의 전체, 저장된 순서) 안의 자리로 가린다. 둘 다 없으면 종전처럼 in_progress.
 *  카테고리가 비었거나 옛 값 todo 인 정의는 Active 로 본다(pjvListStatusDefs 의 정규화와 같다).
 */
export function nativeStatusOfDef(def: StatusDefLike | null | undefined, defs?: readonly StatusDefLike[] | null): NativeStatus {
  if (!def) return 'in_progress';
  if (isClosedCat(def.category)) return 'done';
  if (typeof def.frac === 'number') return def.frac === 0 ? 'todo' : 'in_progress';
  const firstActive = defs && defs.length ? defs.find((d) => d && !isClosedCat(d.category)) : null;
  return firstActive && firstActive.key === def.key ? 'todo' : 'in_progress';
}
