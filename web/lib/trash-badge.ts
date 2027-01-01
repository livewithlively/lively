// lib/trash-badge.ts — 사이드바 「휴지통 N」의 셈(순수). 탭을 가르는 잣대는 휴지통 앱에 있다(apps/builtin/trash/ui/tabs.ts).
//  화면이 이미 아는 절반(통째로 버린 프로젝트 + 따로 버린 내 세션)에 서버가 센 나머지(GET /api/ui/deleted/counts)를 더한다.
//  ★ 배지의 모집단 = 탭 숫자의 모집단이어야 한다 — 휴지통 화면이 열려 있으면 그 화면이 제 목록으로 센 값(extraCountsOf)을 그대로 쓴다.
export interface TrashExtraCounts { knowledge: number; category?: number; project: number; source: number; files: number }

/** 배지 숫자. extra 를 아직 못 받았으면(null) 아는 절반만 — 모르는 것을 0 이라 단언하지 않되, 배지를 비우지도 않는다. 음수·NaN 은 0. */
export function trashBadgeN(base: number, extra: TrashExtraCounts | null | undefined): number {
  const n = (v: unknown): number => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x > 0 ? x : 0; };
  return n(base) + (extra ? n(extra.knowledge) + n(extra.category) + n(extra.project) + n(extra.source) + n(extra.files) : 0);
}
