// 세션 보관의 잣대 한 자리(#6549) — 순수 함수. 시험: scripts/sess-archive.test.mjs
//
//  터미널을 내리는 동작의 이름은 «보관» 하나다(원준 2026-12-18). 보관이 하는 일은 둘이다:
//   ① 터미널만 내린다 — DELETE …/sessions/:id?reclaim=1. 좌표·대화는 남아(desired-state) 지난 세션에서 다시 연다.
//   ② 홈 목록에서 뺀다 — × 와 같은 치움 정본(org_app_instance 사유 user, 셸 main.ts dismissSessionRow).
//  다시 열거나 지난 세션의 [보관 해제]를 누르면 목록으로 돌아온다(«목록에 둠» 이 «치움» 보다 먼저다 — v2/sess-visibility.ts).
//  관리 화면의 [회수]는 보관이 아니다 — 남의 세션을 내리는 일이라 홈 목록을 건드리지 않는다(admin-ops.ts).
//  ⚠ 클래식 화면(AI 세션 탭 · 대시보드 · 프로젝트 상세)의 [보관]은 ①만 한다 — 그 화면의 [이어서 열기]는 셸 밖 새 창에서 되살려
//   치움을 풀지 못한다(서버 carrySessionDismissals 가 치움을 새 id 로 옮긴다). ②까지 하면 다시 연 세션이 홈에 안 돌아온다.

/** 보관 요청 주소 — 노드 세션은 좌표(?node=)를 싣는다(#2636 · 그래야 게이트웨이가 그 컴퓨터에 묻는다). */
export function archiveSessionUrl(s: { id: string; node?: string | null }): string {
  return '/api/ui/terminal/sessions/' + encodeURIComponent(s.id) + '?reclaim=1' + (s.node ? '&node=' + encodeURIComponent(s.node) : '');
}

/** 보관할 때 멈출 것이 있나 — 지금 도는 세션만 멈춘다(이미 멈춘 세션은 목록에서만 뺀다). views.ts isLiveSess 와 같은 자. */
export const archiveNeedsStop = (s: { live?: boolean; alive?: boolean }): boolean => !!s.live && !!s.alive;

/**
 * 이 프로젝트에서 지금 도는 내 세션(#6549 2-8) — 프로젝트를 보관할 때 확인창이 말하는 수와 실제로 멈추는 대상이 **같은 목록**이어야 한다.
 *  사이드바(side.ts setArchived)와 프로젝트 정보 창(proj-settings.ts)이 이 함수 하나로 센다. 종전 정보 창은 0 을 박아 넣어
 *  «세션 N개는 멈춥니다» 가 늘 빠졌고, 실제로도 멈추지 않았다.
 */
export function myLiveSessionsIn<T extends { projectId?: number | string | null; live?: boolean; alive?: boolean }>(
  list: readonly T[] | null | undefined, projectId: number, isMine: (s: T) => boolean,
): T[] {
  const pid = Number(projectId);
  if (!pid) return [];
  return (list || []).filter((s) => !!s && Number(s.projectId) === pid && archiveNeedsStop(s) && isMine(s));
}
