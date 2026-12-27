// lib/proj-order.ts — 프로젝트를 고르는 목록의 순서 한 벌. 사이드바(v2/side.ts projectOrder)와 휴대폰 공유 창(v2/share-sheet.ts)이 함께 쓴다.
//  순서: 안 끝난 것 먼저 → 마지막 작업이 늦은 것 먼저 → 고친 시각이 늦은 것 먼저. 보관 · 버린 프로젝트는 후보가 아니다(#1851).
//  갓 만든 프로젝트는 잠깐 맨 위에 선다 — 왜 그런지는 side.ts «방금 만든 프로젝트는 잠깐 맨 위».
export interface ProjOrderable {
  updated_at?: string | null; created_at?: string | null; status_category?: string | null; archived_at?: string | null; trashed_at?: string | null;
}

const FRESH_MS = 2 * 60 * 60 * 1000;
/** 생성 후 FRESH_MS 안이면 그 생성 시각(ms), 아니면 0. */
export function freshMs(p: ProjOrderable | null): number {
  if (!p || !p.created_at) return 0;
  const t = Date.parse(String(p.created_at));
  if (!(t > 0)) return 0;
  return Date.now() - t < FRESH_MS ? t : 0;
}

interface ProjRow { proj: ProjOrderable | null; done: boolean; lastWork: number }
export function compareProjRows(a: ProjRow, b: ProjRow): number {
  return Number(a.done) - Number(b.done) || b.lastWork - a.lastWork
    || String((b.proj && b.proj.updated_at) || '').localeCompare(String((a.proj && a.proj.updated_at) || ''));
}

/** 세션 목록 없이 프로젝트만으로 세운 순서 — 공유 창은 짧게 살아 세션 목록을 받지 않는다. */
export function orderProjects<P extends ProjOrderable>(projects: P[]): Array<{ proj: P; done: boolean }> {
  return projects.filter((p) => !p.archived_at && !p.trashed_at)
    .map((p) => ({ proj: p, done: p.status_category === 'done', lastWork: freshMs(p) }))
    .sort(compareProjRows)
    .map(({ proj, done }) => ({ proj, done }));
}
