import { deliverable, deliveryPrompt, evidenceKey, type Evidence } from "./personal-alerts.js";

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

type Draft = { text: string; basis?: AnswerBasis; retryable?: boolean };
type Proposal = {
  sources: number[]; kind?: string; revision?: string; brief?: string;
  prepared?: string; basis?: AnswerBasis;
};

const unavailable = "제안 이후 대화가 바뀌었거나 더는 읽을 수 없어 작업을 멈췄어요. 최신 내용으로 다시 요청해 주세요.";
const moving = {
  text: "답글을 준비하는 사이에 대화가 바뀌어 이전 결과를 보내지 않았어요. 제안한 지 한 시간 안에는 같은 단추를 다시 누를 수 있어요.",
  retryable: true,
};

/** 작성할 때와 보내기 직전에 같은 채널의 최신 글까지 대조한다. 단추 실행 하나에 답글은 한 번만 보낸다. */
export async function finishProposal(
  job: Proposal,
  read: () => Promise<Evidence[]>,
  write: (prompt: string, rows: Evidence[]) => Promise<Draft>,
  now: () => number = Date.now,
): Promise<Draft> {
  const ids = new Set(job.sources);
  if (!ids.size || ids.size !== job.sources.length) return { text: unavailable };
  const start = now();
  let rows = await read();
  const original = (all: Evidence[]) => all.filter(row => ids.has(row.id));
  const includesPrior = (basis: AnswerBasis, all: Evidence[]) =>
    basisMatches(basis, all.filter(row => basis.ids.includes(row.id)));
  const initial = original(rows);
  const revision = job.revision ?? evidenceKey(initial);
  const intact = (source: Evidence[]) => source.length === ids.size && evidenceKey(source) === revision;
  if (!intact(initial)) return { text: unavailable };
  if (job.prepared !== undefined) {
    // 슬랙이 전송만 거절한 답은 AI를 다시 부르지 않는다. 그사이 정정이 오면 예전 답도 보내지 않는다.
    const basis = job.basis;
    if (!basis || !job.sources.every(id => basis.ids.includes(id)) ||
        !includesPrior(basis, rows)) return { text: unavailable };
    return basisMatches(basis, rows) ? { text: job.prepared, basis } : moving;
  }
  const kind = deliverable(job.kind);
  if (!kind) return { text: unavailable };
  for (let attempt = 0; ; attempt++) {
    const updates = rows.filter(row => !ids.has(row.id)).map(row => row.id);
    const draft = await write(deliveryPrompt(kind, job.brief, updates), rows);
    if (!draft.basis) return draft; // 원문 수정 또는 열람 권한 변경을 이미 확인한 안내
    const latest = await read();
    // 새 글로 밀려난 취소나 정정이 있으면 일부만 보고 처음 내용대로 다시 작성하면 안 된다.
    if (!intact(original(latest)) || !includesPrior(draft.basis, latest)) return { text: unavailable };
    if (basisMatches(draft.basis, latest)) return draft;
    // 접수 유효 시간 15분 안에 최대 8분의 재작성을 마칠 수 있을 때 한 번만 갱신한다.
    if (attempt || now() - start >= 5 * 60_000) return moving;
    rows = latest;
  }
}
