// 쪽 사슬(#4213 T11 · #6921 에서 collect-plan 에서 떼어 냄) — **순수** · import 0. «첫 쪽부터 끝까지 이어 읽었나» 의 판정 하나를
//  앱마다의 풀이(collect-plan · outlook-parse)가 함께 쓴다.

export interface Page { inCursor: string | null; outCursor: string | null; end: boolean }

/** 쪽 사슬 — 첫 쪽(입력 cursor 없음)부터 «출력 cursor = 다음 쪽의 입력 cursor» 로 이어 «더 없음» 에 닿나. 순서와 무관하게 잇는다. */
export function walkChain<T extends Page>(pages: readonly T[]): { done: boolean; used: T[] } {
  const used: T[] = [];
  let cur = pages.find((p) => !p.inCursor);
  while (cur && !used.includes(cur)) {
    used.push(cur);
    if (cur.end) return { done: true, used };
    const next = cur.outCursor;
    if (!next) return { done: false, used };
    cur = pages.find((p) => p.inCursor === next && !used.includes(p));
  }
  return { done: false, used };
}
