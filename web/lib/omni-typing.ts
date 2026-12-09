// lib/omni-typing.ts — 통합검색(⌘K)이 치는 동안 언제 무엇으로 서버에 묻는가.
//
//  한 번 묻는 데 서버 질의가 종류마다 따로 나간다(web/v2/omni.ts 의 run 팬아웃). 한글은 글자 하나를
//   낱자 두세 번으로 치므로, 낱자마다 물으면 «주택ㄷ» · «주택다» 처럼 아무도 찾지 않은 말로 DB 를 훑는다.

export const DEBOUNCE_MS = 160;
//  조합 중인 글자는 «다» 처럼 완성 음절이어도 아직 친 글이 아니다(다음 키에 «담» 이 된다). 낱자 사이 간격(대개 0.1~0.3초)보다
//   길게 기다려, 손을 멈췄을 때만 묻는다.
export const COMPOSING_DEBOUNCE_MS = 350;
//  한 글자 검색은 거의 다 치는 도중이다 — 막지는 않고(«봇» 처럼 한 글자로 찾는 사람이 있다) 오래 멈췄을 때만 묻는다.
export const SHORT_QUERY_MS = 700;

//  입력기가 조합 중에 내는 낱자는 호환 자모다. 첫가끝 자모(U+1100~)까지 벗기면 NFD 로 붙여 넣은 완성 글자가 통째로 빠진다.
const COMPOSING_JAMO = /[\u3131-\u318E]$/u;

/** 서버에 물을 검색어 — 조합 중이면 지금 조합 중인 마지막 낱자 하나(ㄷ · ㅏ)만 뺀다. 앞에서 확정된 낱자(«ㅋㅋ» 의 첫 ㅋ)는 둔다. */
export function typedQuery(value: string, composing: boolean): string {
  const v = value.trim();
  return composing ? v.replace(COMPOSING_JAMO, '').trim() : v;
}

export function searchDelay(q: string, composing: boolean): number {
  const base = composing ? COMPOSING_DEBOUNCE_MS : DEBOUNCE_MS;
  return [...q].length === 1 ? Math.max(base, SHORT_QUERY_MS) : base;
}

/** 뜻 비슷(벡터) 검색을 할 만한가 — 한 글자는 뜻이 없다. */
export function wantsSimilar(q: string): boolean {
  return [...q].length >= 2;
}
