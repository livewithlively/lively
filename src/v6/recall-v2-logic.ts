// 자동 소환 v2(#6183)의 순수 로직 — DB · 네트워크 없이 규칙만. 규칙은 오프라인 실험(프로젝트 #6183, 2026-12-13)에서 고른 값 그대로다.
//  ① 첫 단계: 요청 원문 + 요청을 300자 조각(최대 8개)으로 나눈 것을 각각 벡터로 찾고 문서마다 최고값으로 합친다(max, δ=0).
//     요청 전체 BM25 와는 순위로 합친다(1/(60+벡터 순위) + 0.5/(60+BM25 순위)). → 후보 15건.
//  ② 둘째 단계: 작은 LLM(읽는 모델)이 직전 대화 · 요청 · 후보를 읽고 0~100 점 → 65점 이상 최대 4건.
//  실험 근거: 같은 주입량에서 지금 소환 대비 놓침 57% → 26%, 넣은 것 중 무관 33% → 6% (test 86 요청).

/** 코드 포인트 단위로 앞에서 n자 — 서로게이트 쌍을 가르지 않는다. */
export function headCp(s: string, n: number): string {
  if (n <= 0) return "";
  let count = 0, i = 0;
  while (i < s.length && count < n) {
    const c = s.charCodeAt(i);
    i += c >= 0xd800 && c <= 0xdbff && i + 1 < s.length ? 2 : 1;
    count++;
  }
  return s.slice(0, i);
}
const cpLen = (s: string) => Array.from(s).length;

export const PIECE_CHARS = 300;
export const MAX_PIECES = 8;
export const PIECE_SOURCE_CHARS = 2000;
export const MAIN_QUERY_CHARS = 1000;
export const BM25_QUERY_CHARS = 3000;
export const STAGE1_K = 15;
export const BM25_WEIGHT = 0.5;
export const RRF_K = 60;
export const READER_THRESHOLD = 65;
export const MAX_INJECT = 4;
/** 읽는 모델이 없을 때(설정 «none» · 읽는 모델 실패) 첫 단계 상위 몇 건을 넣나 — 실험에서 주입량을 지금과 맞춘 값(요청당 2.0건). */
export const NO_READER_TOP = 2;
export const READER_CTX_CHARS = 2000;
export const READER_REQ_CHARS = 1200;

/**
 * 요청을 조각으로 나눈다. 빈 줄 · 줄바꿈으로 문단을 가르고, 300자를 넘는 문단은 300자씩 자르고,
 * 짧은 문단은 300자가 찰 때까지 이어 붙인다. 최대 8개. 요청이 300자 이하면 조각을 만들지 않는다(원문 하나로 충분).
 */
export function splitPieces(text: string, n = PIECE_CHARS, max = MAX_PIECES): string[] {
  const src = headCp(text ?? "", PIECE_SOURCE_CHARS);
  if (cpLen(src) <= n) return [];
  const out: string[] = [];
  let buf = "";
  for (const raw of src.split(/\n\s*\n|\n/)) {
    let para = raw.trim();
    if (!para) continue;
    while (cpLen(para) > n) {
      const head = headCp(para, n);
      out.push(head);
      para = para.slice(head.length);
    }
    if (cpLen(buf) + cpLen(para) > n && buf) { out.push(buf); buf = ""; }
    buf = (buf + "\n" + para).trim();
  }
  if (buf) out.push(buf);
  return out.slice(0, max);
}

/** 점수가 높은 순으로 1부터 매긴 순위. 같은 점수는 먼저 들어온 쪽이 앞(안정 정렬). */
export function ranksOf(scores: Map<string, number>): Map<string, number> {
  const arr = [...scores.entries()];
  arr.sort((a, b) => b[1] - a[1]);
  const out = new Map<string, number>();
  arr.forEach(([name], i) => out.set(name, i + 1));
  return out;
}

/**
 * 첫 단계 합치기. main = 요청 원문 벡터의 문서 점수, pieces = 조각마다의 문서 점수, bm25 = 요청 전체 BM25 점수.
 * 벡터 쪽은 문서마다 (원문, 조각들) 중 최고값. 그 순위와 BM25 순위를 RRF 로 합친다(BM25 몫 0.5).
 * 한 채널 결과에 없는 문서는 그 채널 몫이 0 이다.
 */
export function fuseStage1(
  main: Map<string, number>,
  pieces: Map<string, number>[],
  bm25: Map<string, number>,
  bWeight = BM25_WEIGHT,
): { name: string; score: number; vec: number | null; bm25: number | null }[] {
  const vec = new Map<string, number>(main);
  for (const p of pieces) for (const [name, s] of p) {
    const cur = vec.get(name);
    if (cur === undefined || s > cur) vec.set(name, s);
  }
  const rv = ranksOf(vec), rb = ranksOf(bm25);
  const names = new Set<string>([...vec.keys(), ...bm25.keys()]);
  const out: { name: string; score: number; vec: number | null; bm25: number | null }[] = [];
  for (const name of names) {
    const a = rv.get(name), b = rb.get(name);
    const score = (a ? 1 / (RRF_K + a) : 0) + (b ? bWeight / (RRF_K + b) : 0);
    out.push({ name, score, vec: vec.get(name) ?? null, bm25: bm25.get(name) ?? null });
  }
  out.sort((x, y) => y.score - x.score || (y.vec ?? -1) - (x.vec ?? -1));
  return out;
}

export interface ReaderCandidate { name: string; title: string; summary?: string | null; snippet?: string | null }

/** 읽는 모델에게 보내는 지시문 — 실험(e5_reader_v2)과 같은 글. */
export function buildReaderPrompt(ctxTail: string, request: string, cands: ReaderCandidate[]): string {
  const ctx = (ctxTail ?? "").trim() ? tailCp(ctxTail, READER_CTX_CHARS) : "(없음 — 세션의 첫 요청)";
  const req = headCp(request ?? "", READER_REQ_CHARS);
  const block = cands.map((c, k) => {
    const body = headCp(`${c.title ?? ""}\n${c.snippet ?? ""}`, 450);
    return `--- i: ${k}\n${body}\n요약: ${headCp(c.summary ?? "", 150)}\n`;
  }).join("\n");
  return `너는 AI 에이전트에게 회사 지식을 자동으로 넣어 줄지 판단한다. 아래는 세션의 직전 대화 끝부분과 사용자의 새 요청, 그리고 지식 후보 ${cands.length}개다.
후보마다 «지금 이 지식을 넣어 주면 에이전트가 이 요청을 처리하는 데 쓸모 있을 확률»을 0~100 으로 매겨라. 무관하면 낮게, 이 일에 직접 쓰일 결정 · 규칙 · 사실 · 절차가 있으면 높게.
출력은 JSON 배열 하나만: [{"i": 0, "p": 80}, ...]

=== 직전 대화의 끝부분 ===
${ctx}

=== 사용자의 새 요청 ===
${req}

=== 지식 후보 ===
${block}
`;
}

/** 코드 포인트 단위로 뒤에서 n자. */
export function tailCp(s: string, n: number): string {
  const a = Array.from(s ?? "");
  return a.length <= n ? (s ?? "") : a.slice(a.length - n).join("");
}

/** 답 속 첫 JSON 배열. 앞에 «[참고]» 같은 괄호 글이 있어도 그다음 배열을 찾는다. 없으면 null. */
function firstJsonArray(text: string): unknown[] | null {
  const ends: number[] = [];
  for (let i = text.length - 1; i >= 0; i--) if (text[i] === "]") ends.push(i);
  for (let start = text.indexOf("["); start >= 0; start = text.indexOf("[", start + 1)) {
    for (const end of ends) {
      if (end <= start) break;
      try {
        const v = JSON.parse(text.slice(start, end + 1));
        if (Array.isArray(v)) return v;
      } catch { /* 다음 끝 */ }
    }
  }
  return null;
}

/** 읽는 모델의 답에서 점수를 뽑는다. 못 읽은 후보는 0점. 답 전체를 못 읽으면 null(0점과 구분). */
export function parseReaderOutput(text: string, k: number): number[] | null {
  const arr = firstJsonArray(text ?? "");
  if (!arr) return null;
  const out = new Array<number>(k).fill(0);
  let seen = 0;
  for (const o of arr) {
    if (!o || typeof o !== "object") continue;
    const i = Number((o as Record<string, unknown>).i), p = Number((o as Record<string, unknown>).p);
    if (!Number.isInteger(i) || i < 0 || i >= k || !Number.isFinite(p)) continue;
    out[i] = Math.max(0, Math.min(100, p)); seen++;
  }
  return seen ? out : null;
}

/**
 * 즉시 넣기 문턱 — on 의 요청 시점에는 첫 단계 앞 k 건 중 «다른 후보들 사이에서 튀는» 것만 넣는다(2026-12-14 상민 승인).
 *  기준값은 후보(첫 단계 15건) 벡터 점수의 중앙값이다. 절대 코사인 문턱은 질문마다 점수 수준이 달라 같은 양에서 더 나빴다.
 *  실험 test 86(project/6183/실험/gate_eval.py): 상위 2건 그대로 무관 31%(요청당 0.62건) → 중앙값 +0.04 무관 13%(0.09건).
 *  즉시 오는 쓸모는 요청당 0.88 → 0.55건이다. 걸러진 것도 읽는 모델이 고르면 나중(도구 결과 뒤 · 턴 끝)에 온다.
 */
export const IMMEDIATE_GAP = 0.04;

/** 앞 k 건 중 벡터 점수가 «후보 중앙값 + gap» 이상인 것만, 첫 단계 순서대로. 벡터 점수가 없는 후보(낱말로만 들어온 것)는 넣지 않는다. */
export function selectImmediate<T extends { vec: number | null }>(cands: readonly T[], k = NO_READER_TOP, gap = IMMEDIATE_GAP): T[] {
  const has = (x: number | null): x is number => typeof x === "number" && Number.isFinite(x);
  const v = cands.map((c) => c.vec).filter(has).sort((a, b) => a - b);
  if (!v.length) return [];
  const mid = v.length >> 1;
  const median = v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  //  1e-9 — 0.04 같은 값의 이진 소수 오차로 정확히 경계인 후보가 빠지지 않게(사양: 경계는 넣는다).
  return cands.slice(0, k).filter((c) => has(c.vec) && c.vec - median >= gap - 1e-9);
}

/** 점수 높은 순으로 기준선 이상 최대 max 건. 같은 점수면 첫 단계 순서가 앞인 쪽. */
export function selectInjection<T>(cands: T[], scores: number[], thr = READER_THRESHOLD, max = MAX_INJECT): { item: T; score: number; rank: number }[] {
  return cands.map((item, rank) => ({ item, score: scores[rank] ?? 0, rank }))
    .sort((a, b) => b.score - a.score || a.rank - b.rank)
    .filter((x) => x.score >= thr)
    .slice(0, max);
}
