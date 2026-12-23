//  2단계에 넣을 기존 지식 후보 고르기(#6126) — 순수.
//
//  헤드리스 판은 모델이 knowledge_similar 를 부르고 결과를 보고 다시 찾았다. 여기서는 1단계가 낸 검색어마다 서버가 한 번씩 찾고,
//   그 결과를 한 목록으로 합친다. 순서는 «어느 검색어에서든 가장 위에 선 순위» 가 먼저고, 같으면 여러 검색어에 걸린 쪽이 먼저다
//   (검색어가 서로 다른 주제를 가리킬 수 있어 순위 합으로 고르면 한 주제의 후보가 다른 주제를 밀어낸다).
//  고정 후보(같은 스레드에 이미 연결된 지식 · 1단계가 지목한 갱신 대상)는 검색 순위와 무관하게 맨 앞에 선다.
import { CANDIDATE_MAX } from "./prompt.js";

export interface CandidatePick { pinned: string[]; others: string[] }

/**
 * @param hits    검색어마다 받은 이름 목록(순위순).
 * @param pinned  고정 후보 이름(스레드 지식 · 지목한 갱신 대상) — 순서대로.
 * @param usable  후보로 쓸 수 있나(있는 지식인가 · 빼기로 한 지식이 아닌가). false 면 고정 후보라도 뺀다.
 */
export function pickCandidates(hits: readonly (readonly string[])[], pinned: readonly string[], usable: (name: string) => boolean, max = CANDIDATE_MAX): CandidatePick {
  const pin = [...new Set(pinned.filter((n) => n && usable(n)))];
  const best = new Map<string, { rank: number; n: number }>();
  for (const list of hits) {
    list.forEach((name, i) => {
      if (!name || pin.includes(name) || !usable(name)) return;
      const cur = best.get(name);
      if (!cur) best.set(name, { rank: i, n: 1 });
      else { cur.rank = Math.min(cur.rank, i); cur.n += 1; }
    });
  }
  const others = [...best.entries()].sort((a, b) => a[1].rank - b[1].rank || b[1].n - a[1].n || a[0].localeCompare(b[0])).map(([n]) => n);
  return { pinned: pin.slice(0, max), others: others.slice(0, Math.max(0, max - pin.length)) };
}
