import { evidenceKey, type Evidence } from "./personal-alerts.js";

/** 원문을 계정 서버에 복사하지 않고 같은 대화를 여전히 읽을 수 있는지 대조한다. */
export type AnswerBasis = { ids: number[]; revision: string };
export type PriorTurn = { question: string; answer: string; basis?: AnswerBasis };

export function basisMatches(basis: AnswerBasis, rows: Evidence[]): boolean {
  return rows.length === basis.ids.length && evidenceKey(rows) === basis.revision;
}

export function replyContext(excerpts: Evidence[], turns: PriorTurn[], visible: Evidence[]) {
  const available = new Map(visible.map(row => [row.id, row]));
  const used = new Map(excerpts.map(row => [row.id, row]));
  const history: PriorTurn[] = [];
  // 방금 읽은 원문과 앞선 문답의 근거가 겹치면 두 조회 사이의 삭제나 접근 철회도 감지한다.
  const priorIds = new Set(turns.flatMap(turn => turn.basis?.ids ?? []));
  for (const row of excerpts) {
    if (!priorIds.has(row.id)) continue;
    const current = available.get(row.id);
    if (!current || evidenceKey([row]) !== evidenceKey([current]))
      return { changed: true, history, basis: undefined };
  }
  // 앞선 답변이 더 오래된 문답을 참고했어도 그 근거까지 이어받는다.
  // 계정 서버와 같은 한도를 지키기 위해 한도를 넘기는 문답 전체를 제외한다.
  for (const turn of turns.slice(-4).reverse()) {
    if (turn.basis) {
      const rows = turn.basis.ids.map(id => available.get(id))
        .filter((row): row is Evidence => !!row);
      if (!basisMatches(turn.basis, rows)) continue;
      const add = rows.filter(row => !used.has(row.id));
      if (used.size + add.length > 64) continue;
      for (const row of add) used.set(row.id, row);
    }
    history.unshift(turn);
  }
  const basis = used.size
    ? { ids: [...used.keys()].sort((a, b) => a - b), revision: evidenceKey([...used.values()]) }
    : undefined;
  return { changed: false, history, basis };
}
