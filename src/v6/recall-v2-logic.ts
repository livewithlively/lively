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
 *  처음엔 +0.04(정밀 쪽)였다. 재현율도 보라는 지시(상민 2026-12-14)로 곡선을 다시 재 F1 최대인 +0.025 로 낮췄다
 *  (project/6183/실험/gate_curve.py · test 86: 정밀 0.76 → 0.68 · 재현 0.62 → 0.82 · dev 에서도 +0.025 가 최고).
 *  워크스페이스 설정 recall_v2.immediate_gap 으로 바꾼다. 걸러진 것도 읽는 모델이 고르면 나중(도구 결과 뒤 · 턴 끝)에 온다.
 */
export const IMMEDIATE_GAP = 0.025;
/** 설정이 받는 문턱의 상한 — 이보다 크면 사실상 즉시 넣기를 끈다(그건 문턱이 아니라 끄기다). */
export const IMMEDIATE_GAP_MAX = 0.2;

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

/** 상태 화면 곡선의 문턱들 — 지금 값 근처를 촘촘히. */
export const GATE_CURVE_GAPS: readonly number[] = Object.freeze([0, 0.01, 0.02, 0.025, 0.03, 0.04, 0.05]);

/** 회수 기록 한 줄에서 통계가 쓰는 것. cands = 첫 단계 후보(순서 그대로), scores = 읽는 모델 점수(cands 순서), reader_ok = 읽는 모델이 답했나. */
export interface GateStatsRow {
  mode: "shadow" | "on"; cands: { name: string; vec: number | null }[] | null; scores: number[] | null; immediate: string[] | null; reader_ok: boolean;
  /** 넣은 자리 — 'prompt' 면 결정모델이 요청 안에 고른 것을 넣은 줄이라 즉시 넣기 문턱을 거치지 않았다. */
  delivered_via?: string | null;
}
export interface GateCurvePoint { gap: number; items_per_request: number; reader_agree: number | null; reader_recall: number | null }
export interface ImmediateGateStats {
  immediate: { requests: number; passed: number; pass_rate: number | null; items_avg: number | null; reader_agree: number | null };
  curve: GateCurvePoint[]; curve_requests: number;
}

const rate = (a: number, b: number): number | null => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);

/**
 * 즉시 넣기의 실제 모양(on 줄)과 문턱 곡선(읽는 모델이 답한 줄 전부)을 낸다. 사람 판정 없이 읽는 모델 점수를 기준으로 삼는다 —
 *  동의율(즉시 넣은 것 중 읽는 모델도 65 이상 준 몫)은 정밀도 대용, 재현율(앞 2건 중 읽는 모델이 65 이상 준 것 가운데 문턱을 넘는 몫)은 놓침의 반대다.
 *  후보가 없는 줄(첫 단계 실패 · 늦음)은 어디에도 안 센다. 읽는 모델이 실패한 줄은 통과율에만 센다.
 *  요청 시점에 결정모델이 고른 것을 넣은 줄(delivered_via='prompt')은 문턱을 거치지 않았으니 즉시 넣기 모양에서 뺀다(곡선에는 센다).
 */
export function immediateGateStats(rows: readonly GateStatsRow[], gaps: readonly number[] = GATE_CURVE_GAPS, thr = READER_THRESHOLD, k = NO_READER_TOP): ImmediateGateStats {
  let req = 0, passed = 0, items = 0, judged = 0, agreed = 0;
  for (const r of rows) {
    if (r.mode !== "on" || !Array.isArray(r.cands) || !r.cands.length || r.delivered_via === "prompt") continue;
    req++;
    const imm = Array.isArray(r.immediate) ? r.immediate : [];
    if (imm.length) passed++;
    items += imm.length;
    if (!r.reader_ok || !Array.isArray(r.scores)) continue;
    for (const n of imm) {
      const at = r.cands.findIndex((c) => c.name === n);
      if (at < 0 || typeof r.scores[at] !== "number") continue;
      judged++; if (r.scores[at] >= thr) agreed++;
    }
  }
  const usable = rows.filter((r) => r.reader_ok && Array.isArray(r.cands) && r.cands.length && Array.isArray(r.scores));
  const curve = gaps.map((gap) => {
    let n = 0, ok = 0, approved = 0, caught = 0;
    for (const r of usable) {
      const cands = r.cands as { name: string; vec: number | null }[]; const scores = r.scores as number[];
      const pick = new Set(selectImmediate(cands, k, gap).map((c) => c.name));
      n += pick.size;
      cands.slice(0, k).forEach((c, i) => {
        const good = typeof scores[i] === "number" && scores[i] >= thr;
        if (good) approved++;
        if (pick.has(c.name)) { if (good) { ok++; caught++; } }
      });
    }
    return { gap, items_per_request: usable.length ? Math.round((n / usable.length) * 100) / 100 : 0, reader_agree: rate(ok, n), reader_recall: rate(caught, approved) };
  });
  return {
    immediate: { requests: req, passed, pass_rate: rate(passed, req), items_avg: req ? Math.round((items / req) * 100) / 100 : null, reader_agree: rate(agreed, judged) },
    curve, curve_requests: usable.length,
  };
}

/** 점수 높은 순으로 기준선 이상 최대 max 건. 같은 점수면 첫 단계 순서가 앞인 쪽. */
export function selectInjection<T>(cands: T[], scores: number[], thr = READER_THRESHOLD, max = MAX_INJECT): { item: T; score: number; rank: number }[] {
  return cands.map((item, rank) => ({ item, score: scores[rank] ?? 0, rank }))
    .sort((a, b) => b.score - a.score || a.rank - b.rank)
    .filter((x) => x.score >= thr)
    .slice(0, max);
}

// ── 세 방식 나란히 기록의 품질 통계(#6183, 2026-12-14 상민 «나중에 품질/비용/시간 평가 가능하게») ──────────────
//  회수 기록 줄의 arms({v1, haiku, decision}) · judge(표본 판정 — Sonnet 이 후보마다 0~100) 로 방식마다 시간 · 비용 · 품질을 잰다.
//  품질은 판정 점수 ≥ READER_THRESHOLD(65) 를 «쓸모» 로 본다 — 읽는 모델과 같은 눈금 · 같은 지시문이다(판정 모델만 크다).
export type ArmKey = "v1" | "haiku" | "decision";
export const ARM_KEYS: readonly ArmKey[] = Object.freeze(["v1", "haiku", "decision"] as const);
export interface ArmUsage { input_tokens?: number; output_tokens?: number; cost_usd?: number; key?: string | null }
export interface ArmRec { role?: string; status?: string; picked?: string[] | null; ms?: number | null; usage?: ArmUsage | null }
export interface JudgeRec { status?: string; scores?: Record<string, number> | null; usage?: ArmUsage | null; ms?: number | null }
export interface QualityRow { arms: Partial<Record<ArmKey, ArmRec>> | null; judge: JudgeRec | null }

/** 1M 토큰당 달러 — Claude Haiku 5.5 · Sonnet 5.5(2026-11 가격표). 결정모델은 공급자가 비용을 준다(usage.cost_usd). */
export const PRICE_PER_M = Object.freeze({ haiku: { in: 0.10, out: 0.50 }, sonnet: { in: 2, out: 10 } });

/** 사용량 → 달러. 공급자가 준 cost_usd 가 있으면 그것, 없으면 토큰 × 단가(단가가 없으면 0). */
export function usageCost(u: ArmUsage | null | undefined, price: { in: number; out: number } | null): number {
  if (!u) return 0;
  if (typeof u.cost_usd === "number" && Number.isFinite(u.cost_usd)) return u.cost_usd;
  if (!price) return 0;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return (n(u.input_tokens) * price.in + n(u.output_tokens) * price.out) / 1e6;
}

/** percentile_disc 와 같은 꼴 — 누적 몫이 p 이상인 가장 작은 값. */
function pctDisc(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(p * s.length) - 1)];
}

export interface ArmStats {
  rows: number; ok: number; ok_rate: number | null; picked_avg: number | null; ms_p50: number | null; ms_p95: number | null;
  cost_usd: number; cost_per_row: number | null;
  judged: number; precision: number | null; recall: number | null; irrelevant_rate: number | null; miss_rate: number | null;
}
export interface QualityStats {
  rows: number; judged_rows: number; judge_cost_usd: number;
  arms: Record<ArmKey, ArmStats>;
  agreement: Record<string, { rows: number; jaccard: number | null }>;
}

/**
 * 방식마다 줄 수 · 성공률 · 평균 고른 수 · 시간 p50/p95 · 비용, 판정된 줄의 정밀도 · 재현율 · 무관률 · 놓침률, 방식 쌍의 평균 자카드.
 *  그 방식이 없는 줄은 그 방식의 분모 밖이다. 실패한 줄은 성공률에만 들어가고 품질 · 고른 수 · 시간 분모에서는 빠진다.
 *  정밀도 = 고른 것 중 쓸모 / 고른 것 중 판정된 것 · 재현율 = 고른 쓸모 / (그 방식이 성공한 판정 줄의) 쓸모 전체. 분모 0 이면 null.
 */
export function armQualityStats(rows: readonly QualityRow[], thr: number = READER_THRESHOLD): QualityStats {
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
  const scoresOf = (row: QualityRow): Record<string, number> | null => {
    const j = row.judge;
    return j && j.status === "ok" && j.scores && typeof j.scores === "object" && !Array.isArray(j.scores) ? j.scores : null;
  };
  let judgedRows = 0, judgeCost = 0;
  for (const row of rows) {
    if (row.judge?.usage) judgeCost += usageCost(row.judge.usage, PRICE_PER_M.sonnet);
    if (scoresOf(row)) judgedRows++;
  }
  const arms = {} as Record<ArmKey, ArmStats>;
  for (const k of ARM_KEYS) {
    let n = 0, ok = 0, pickedSum = 0, cost = 0, judged = 0, tp = 0, pj = 0, useful = 0;
    const ms: number[] = [];
    for (const row of rows) {
      const a = row.arms?.[k];
      if (!a) continue;
      n++;
      cost += usageCost(a.usage, k === "haiku" ? PRICE_PER_M.haiku : null);
      if (a.status !== "ok") continue;
      ok++;
      const picked = Array.isArray(a.picked) ? a.picked : [];
      pickedSum += picked.length;
      if (typeof a.ms === "number" && Number.isFinite(a.ms)) ms.push(a.ms);
      const sc = scoresOf(row);
      if (!sc) continue;
      judged++;
      const good = new Set(Object.entries(sc).filter(([, v]) => Number(v) >= thr).map(([name]) => name));
      useful += good.size;
      for (const p of picked) if (Object.hasOwn(sc, p)) { pj++; if (good.has(p)) tp++; }
    }
    const precision = pj ? tp / pj : null, recall = useful ? tp / useful : null;
    arms[k] = {
      rows: n, ok, ok_rate: n ? r3(ok / n) : null, picked_avg: ok ? r3(pickedSum / ok) : null, ms_p50: pctDisc(ms, 0.5), ms_p95: pctDisc(ms, 0.95),
      cost_usd: r6(cost), cost_per_row: n ? r6(cost / n) : null,
      judged, precision: precision == null ? null : r3(precision), recall: recall == null ? null : r3(recall),
      irrelevant_rate: precision == null ? null : r3(1 - precision), miss_rate: recall == null ? null : r3(1 - recall),
    };
  }
  const agreement: Record<string, { rows: number; jaccard: number | null }> = {};
  for (let x = 0; x < ARM_KEYS.length; x++) for (let y = x + 1; y < ARM_KEYS.length; y++) {
    const a = ARM_KEYS[x], b = ARM_KEYS[y];
    let n = 0, sum = 0;
    for (const row of rows) {
      const A = row.arms?.[a], B = row.arms?.[b];
      if (A?.status !== "ok" || B?.status !== "ok") continue;
      const sa = new Set(A.picked ?? []), sb = new Set(B.picked ?? []);
      const inter = [...sa].filter((v) => sb.has(v)).length, uni = new Set([...sa, ...sb]).size;
      n++; sum += uni ? inter / uni : 1;   // 둘 다 아무것도 안 골랐으면 같은 답이다
    }
    agreement[`${a}_${b}`] = { rows: n, jaccard: n ? r3(sum / n) : null };
  }
  return { rows: rows.length, judged_rows: judgedRows, judge_cost_usd: r6(judgeCost), arms, agreement };
}

// ── AI 크레딧(#6493, 2026-12-17 상민 «지금 회상때 우리 ai쓰니까 그거기반으로 청구 진행해») ──────────────────────
/** 회상 1회가 쓰는 AI 크레딧 — 플랜 설계 3판 차감표의 «회상: 요청 1회에 읽는 모델이 지식을 골라 넣음 = 1». */
export const RECALL_AI_CREDITS = 1;
/**
 * 이 회상이 쓴 AI 크레딧(순수). 넣는 모드(on)에서 읽는 모델이 성공해 골랐고, 그 자격이 라이블리 AI(매니지드 «우리 키» — platform)일 때만이다.
 *  세지 않는 것: 워크스페이스가 등록한 키 · 구성원 본인 구독(member) · 읽는 모델 실패(첫 단계 상위 2건) · 읽는 모델 없음 ·
 *   기록만 남기는 그림자(shadow) · 나란히 기록 · 표본 판정(이 함수를 거치지 않는다 — 우리가 낸다).
 */
export function recallAiCredits(mode: "shadow" | "on", readerStatus: "ok" | "failed" | "skipped" | null | undefined, key: string | null | undefined): number {
  return mode === "on" && readerStatus === "ok" && key === "platform" ? RECALL_AI_CREDITS : 0;
}
