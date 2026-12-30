// 자동 소환 v2(#6183) — 첫 단계(요청 나누기 + BM25, LLM 없음)로 후보 15건 → 읽는 모델이 골라 최대 4건 → 첫 도구 호출 때 전달 → 회수 기록.
//  규칙은 오프라인 실험에서 고른 그대로다(지식 brain-recall-v2-offline-experiments-6183 · 순수 규칙은 recall-v2-logic.ts).
//   같은 주입량에서 지금 소환 대비 놓침 57% → 26%, 넣은 것 중 무관 33% → 6%(test 86 요청).
//
//  흐름
//   ① 소환 요청(capabilities/recall.ts knowledge_recall)이 줄을 열고(openRecallAttempt) 바로 답한다 — 첫 단계 · 읽는 모델은 뒤에서 돈다(later).
//   ② 뒤의 일이 첫 단계 → 읽는 모델 → 고르기를 하고 줄을 닫는다(finishRecallAttempt).
//   ③ on 이면 훅이 첫 도구 호출 때 결과를 가져간다(recallV2Deliver — 한 번만). shadow 면 기록만 남고 넣지 않는다.
//  첫 단계가 안 서는 경우(조각 색인이 덜 참 · 임베딩 꺼짐 · 다른 임베딩 모델) 줄은 failed 로 닫힌다 — on 이어도 그 요청은 아무것도 넣지 않는다.
import { itemsPool, q } from "../db/client.js";
import { logger } from "../log.js";
import { toVectorLiteral } from "./embedding-provider.js";
import { activeEmbedding } from "./search-util.js";
import type { Viewer } from "./visibility.js";
import { knowledgeVisWhere } from "./knowledge-common.js";
import { knowledgeCategoryRestriction, knowledgeInCategoriesSql } from "./read-scope.js";
import { type KnowledgeRecallRow, chunkHitsSql, chunkIndex, recallKnowledge, recallUsesChunks, withChunkScan } from "./knowledge-chunk-search.js";
import { bm25Scores } from "./knowledge-search.js";
import {
  type ArmKey, BM25_QUERY_CHARS, IMMEDIATE_GAP, MAIN_QUERY_CHARS, NO_READER_TOP, STAGE1_K,
  buildReaderPrompt, fuseStage1, headCp, parseReaderOutput, recallAiCredits, selectImmediate, selectInjection, splitPieces, tailCp, READER_CTX_CHARS,
} from "./recall-v2-logic.js";
import { type RecallCand, finishRecallAttempt, getRecallAttempt, markDelivered, openRecallAttempt, saveArm, saveImmediate, saveJudge, saveStage1 } from "./recall-v2-store.js";
import {
  JUDGE_MODEL, type DecisionInput, type DecisionRun, type PromptReaderPlan, type ReaderDeps, type ReaderPlan, decisionPlanOnly, keySourceOf, liveReaderDeps, planReader, runDecision, runReader,
} from "./recall-v2-reader.js";
import type { RecallV2Config } from "./recall-v2-config.js";

/** 벡터 채널이 질의마다 보는 문서 수(조각 200개를 문서로 접은 것 중 앞쪽). 순위 합치기에는 앞 수십 등만 의미가 있다. */
const VEC_DOCS_PER_QUERY = 150;
/** BM25 낱말 상한 — 긴 요청의 앞쪽 낱말을 글 순서로. */
export const BM25_MAX_TERMS = 128;
const EMBED_TIMEOUT_MS = 15_000;
const SECTION_CHARS = 60;
const SNIPPET_CHARS = 100;

export interface Stage1Cand extends RecallCand {
  version?: number;
  title: string; summary: string | null; line: number | null; section: string; body: string;
}

/** 시험이 바꿔 끼우는 자리. */
export interface RecallV2Deps {
  embed: (texts: string[]) => Promise<number[][] | null>;
  reader: () => Promise<ReaderDeps>;
  /** 낱말 채널(BM25) — 안 주면 살아 있는 색인. */
  lex?: typeof bm25Scores;
  /** 나란히 기록 · 판정 표본을 뽑는 난수(0~1) — 안 주면 Math.random. */
  rng?: () => number;
  /** 판정이 후보에 더할 지금 소환(v1)의 결과 — 안 주면 살아 있는 지금 소환. */
  v1?: (text: string, prev: string | null, viewer: Viewer | null) => Promise<KnowledgeRecallRow[]>;
  /** #6493 — AI 크레딧을 쓴 회상을 닫은 뒤 부른다(계정 서버로 합계 보고를 건다). 안 주면 아무것도 하지 않는다. */
  aiNote?: () => void;
}

async function liveEmbed(texts: string[]): Promise<number[][] | null> {
  const act = await activeEmbedding();
  if (!act) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const out = await Promise.race([
      act.provider.embed(texts, { purpose: "query" }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), EMBED_TIMEOUT_MS); }),
    ]);
    return out && out.length === texts.length && out.every((v) => Array.isArray(v) && v.length) ? out : null;
  } catch { return null; } finally { if (timer) clearTimeout(timer); }
}

/** 살아 있는 보고 — 매니지드에서만 실제로 보낸다(셀프호스트는 계정 서버가 없어 ai-credit 이 그냥 돌아간다). */
function liveAiNote(): void {
  void import("../capabilities/delivery/ai-credit.js").then((m) => m.liveAiCredit.note()).catch(() => { /* 보고만 빠진다 — 다음 회상이 합계로 바로잡는다 */ });
}

const liveDeps: RecallV2Deps = { embed: liveEmbed, reader: liveReaderDeps, aiNote: liveAiNote };

/** AI 크레딧(#6493) — 읽는 모델이 골라 닫은 회상의 크레딧. 우리 키로 넣는 모드에서만 1(recall-v2-logic recallAiCredits). */
const creditsOf = (mode: "shadow" | "on", plan: ReaderPlan): number => recallAiCredits(mode, "ok", keySourceOf(plan));

/**
 * 첫 단계 — 후보 15건(첫 단계 순서). 설 수 없으면 null(조각 색인이 덜 참 · 임베딩 꺼짐 · 다른 모델).
 *  벡터: 요청 앞 1,000자 + 요청 조각(300자 · 최대 8)을 각각 조각 색인에서 찾고 문서마다 최고값. BM25: 요청 앞 3,000자. 둘을 순위로 합친다.
 *  공개범위 · 카테고리 제한 · 수명 · 검색 제외는 두 채널 모두에 건다(지금 소환 · 찾기와 같은 술어).
 */
export async function recallStage1(text: string, viewer: Viewer | null, deps: Pick<RecallV2Deps, "embed" | "lex"> = liveDeps): Promise<{ cands: Stage1Cand[]; pieces: number; note: string | null } | null> {
  let categories: readonly number[] | null;
  try { categories = await knowledgeCategoryRestriction(viewer); } catch { return null; }
  const ix = await chunkIndex({ categories });
  if (!ix || !recallUsesChunks(ix)) return null;
  const main = headCp(String(text ?? "").trim(), MAIN_QUERY_CHARS);
  if (!main) return null;
  const pieces = splitPieces(text);
  //  낱말 채널은 벡터를 기다릴 까닭이 없다 — 임베딩 호출 · 조각 검색과 **함께** 띄운다(#6793). 차례로 돌던 때 첫 단계 p50 이 1.9초였다
  //   (2026-12-23 매니지드 3일 1,337건 — 같은 조각 검색에 낱말 채널이 없는 지금 소환(v1)은 p50 0.69초). 지식 소환은 사람이 지시를 보낸 뒤
  //   모델이 답을 시작하기 전에 기다리는 자리다. 이 채널이 실패하면 벡터만으로 간다 — 그러나 조용히 넘기지 않는다(실험의 성적은 두 채널을
  //   전제로 쟀다). 기록 줄의 stage1_note 에 남긴다. 아래에서 일찍 끝나도(임베딩 없음) 이 약속은 스스로 잡혀 있어 새지 않는다.
  let note: string | null = null;
  const bmP = (deps.lex ?? bm25Scores)(headCp(text, BM25_QUERY_CHARS), { categories, maxTerms: BM25_MAX_TERMS }, viewer).catch((e) => {
    note = `bm25 실패: ${String((e as Error)?.message ?? e).slice(0, 160)}`;
    logger.warn({ err: (e as Error)?.message }, "[recall-v2] 낱말 채널 실패 — 벡터만으로");
    return new Map<string, number>();
  });
  const vecs = await deps.embed([main, ...pieces]);
  if (!vecs) return null;

  const docWhereOf = (params: unknown[]): string => {
    const wh = [`k.lifecycle='active'`, `k.searchable`];
    if (categories) wh.push(knowledgeInCategoriesSql(categories, params, "k"));
    return wh.join(" AND ");
  };
  const perQuery: Map<string, { sim: number; chunk: number }>[] = await withChunkScan(ix, async (db) => {
    const out: Map<string, { sim: number; chunk: number }>[] = [];
    for (const v of vecs) {
      const params: unknown[] = [toVectorLiteral(v)];
      const docWhere = docWhereOf(params);
      const vis = await knowledgeVisWhere(viewer, params);
      params.push(VEC_DOCS_PER_QUERY);
      const rows = await q(db, `
        WITH ${chunkHitsSql(ix, "$1", categories ? docWhere : null)}
        SELECT b.name, b.id AS chunk_id, (1 - b.dist)::float8 AS sim
          FROM cbest b JOIN knowledge k ON k.name = b.name
         WHERE ${docWhere} AND ${vis}
         ORDER BY b.dist LIMIT $${params.length}`, params);
      out.push(new Map(rows.map((r) => [String(r.name), { sim: Number(r.sim), chunk: Number(r.chunk_id) }])));
    }
    return out;
  });
  const bm = await bmP;

  const score = (m: Map<string, { sim: number; chunk: number }>) => new Map([...m].map(([n, x]) => [n, x.sim]));
  const fused = fuseStage1(score(perQuery[0]), perQuery.slice(1).map(score), bm).slice(0, STAGE1_K);
  if (!fused.length) return { cands: [], pieces: pieces.length, note };

  //  후보마다 읽는 모델에게 보일 절 — 요청 원문 벡터에 가장 가까운 조각(실험의 후보 글과 같은 규칙). 원문 질의의 상위에 없던 문서도 정확히 잰다(15건뿐이다).
  const names = fused.map((f) => f.name);
  const detail = await withChunkScan(ix, async (db) => {
    const best = await q(db, `
      SELECT DISTINCT ON (c.name) c.name, c.id, c.start_line, c.path, c.body
        FROM knowledge_chunk c WHERE c.name = ANY($2::text[]) AND c.embedding_vector IS NOT NULL
       ORDER BY c.name, c.embedding_vector <=> $1::${ix.cast}`, [toVectorLiteral(vecs[0]), names]);
    const meta = await q(db, `SELECT name, version, title, summary FROM knowledge WHERE name = ANY($1::text[])`, [names]);
    return { best: new Map(best.map((r) => [String(r.name), r])), meta: new Map(meta.map((r) => [String(r.name), r])) };
  });
  const cands: Stage1Cand[] = fused.map((f) => {
    const b = detail.best.get(f.name) as { id: number; start_line: number; path: string; body: string } | undefined;
    const m = detail.meta.get(f.name) as { version:number; title: string | null; summary: string | null } | undefined;
    return {
      name: f.name, score: f.score, vec: f.vec, bm25: f.bm25, chunk_id: b ? Number(b.id) : null,
      version:m?.version, title: String(m?.title ?? ""), summary: m?.summary ?? null,
      line: b ? Number(b.start_line) : null, section: String(b?.path ?? "").slice(0, SECTION_CHARS), body: String(b?.body ?? ""),
    };
  });
  return { cands, pieces: pieces.length, note };
}

/** 뒤로 미룬다 — 요청의 테넌트 문맥을 그대로 들고 간다(매니지드 중앙 게이트웨이는 요청마다 테넌트가 다르다 · distill/lean/live later 와 같은 결). */
async function later(fn: () => Promise<void>): Promise<void> {
  const { currentTenant, withTenant } = await import("../org/tenant-context.js");
  const t = currentTenant();
  setImmediate(() => {
    void Promise.resolve().then(() => (t ? withTenant(t, fn) : fn()))
      .catch((e) => logger.warn({ err: (e as Error)?.message ?? String(e) }, "[recall-v2] 뒤에서 돌던 소환 실패"));
  });
}

export interface RecallV2Start {
  text: string; ctx: string; member: string; session: string | null; mode: "shadow" | "on";
  v1Names?: readonly string[] | null; viewer: Viewer | null; cfg: RecallV2Config;
  /** 앞 턴 사람 말 — 판정이 지금 소환을 다시 부를 때 같은 질의를 만든다. */
  prev?: string | null;
}

/** 줄을 열고 뒤의 일을 건다 — 줄 id 를 돌려준다. 줄을 못 열면 던진다(부르는 쪽이 지금 소환으로 간다). */
export async function startRecallV2(i: RecallV2Start, deps: RecallV2Deps = liveDeps): Promise<number> {
  const id = await openRecallAttempt({ member: i.member, session: i.session, mode: i.mode, v1Names: i.v1Names ?? null });
  await later(() => runRecallV2(id, i, deps));
  return id;
}

/** on 의 첫 단계를 요청 안에서 기다리는 상한 — 훅 시간(4초) 안에 답해야 한다. 넘기면 첫 단계도 뒤로 넘기고 즉시 넣는 것 없이 답한다. */
export const STAGE1_SYNC_MS = 2_500;
/**
 * reader=decision 일 때 요청 안에서 «첫 단계 + 결정모델» 을 기다리는 상한(첫 단계 시작부터). 훅은 게이트웨이를 4초까지 기다린다(FETCH_MS) —
 *  오가는 길과 줄 열기 몫을 남긴다. 실측(OpenRouter · 231 요청): 결정모델 p50 0.66초 · p90 0.74초, 첫 단계 p50 0.55초.
 */
export const DECISION_SYNC_MS = 3_000;

/** 후보 → 훅이 넣는 한 줄. similarity = 즉시 넣기는 벡터 점수, 고른 것은 읽는 모델 눈금/100(나중 전달과 같다). */
function entryOf(c: Stage1Cand, similarity: number): KnowledgeRecallRow {
  return {
    name: c.name, title: c.title, version:c.version, similarity,
    ...(c.line != null ? { line: c.line, section: c.section } : {}),
    snippet: c.body.replace(/\s+/g, " ").trim().slice(0, SNIPPET_CHARS),
  };
}

/** 기록에 남기는 후보 — 이름 · 조각 · 점수만(글은 안 남긴다). */
const candRows = (cands: readonly Stage1Cand[]): RecallCand[] =>
  cands.map((c) => ({ name: c.name, chunk_id: c.chunk_id, score: Math.round(c.score * 1e6) / 1e6, vec: c.vec, bm25: c.bm25 }));

/** 결정모델이 읽을 것 — 읽는 모델(Haiku)과 같은 재료(직전 대화 끝부분 · 요청 · 후보의 제목 · 절 · 요약). */
const decisionInputOf = (i: Pick<RecallV2Start, "ctx" | "text">, cands: readonly Stage1Cand[]): DecisionInput =>
  ({ ctx: i.ctx ?? "", request: i.text, cands: cands.map((c) => ({ name: c.name, title: c.title, summary: c.summary, snippet: c.body })) });

/** 뒤의 일에 넘기는 것 — 요청 안에서 이미 정한 계획 · 이미 시작한 결정모델(다시 부르지 않는다) · 요청 안에서 잰 첫 단계 시간. */
export interface RecallV2Pre { plan?: ReaderPlan; decision?: Promise<DecisionRun>; s1ms?: number }

/** 기록 줄의 사용량에 «누구 자격으로 냈나»(workspace · platform · member)를 붙인다 — 우리가 낸 몫을 워크스페이스별로 센다. */
const withKey = <U extends object>(u: U | null | undefined, plan: ReaderPlan): (U & { key: string | null }) | null =>
  (u ? { ...u, key: keySourceOf(plan) } : null);

/**
 * on — 두 단계 전달(2026-12-14 상민 결정).
 *  ① 요청 안에서 첫 단계를 돌려(LLM 없음 · 중간값 0.6초) 앞 2건 중 «튀는» 것만 곧바로 돌려준다 — 훅이 요청과 함께 넣는다.
 *     튀는가 = 벡터 점수가 후보 15건 중앙값보다 문턱(설정 immediate_gap · 기본 0.025) 이상 높은가(selectImmediate). 없으면 안내만 간다.
 *  ② 읽는 모델은 뒤에서 같은 후보를 읽고 고른다. 고른 것 중 ①에서 넣은 것을 뺀 나머지를 첫 도구 결과 뒤나 턴 끝에 넘긴다(recallV2Deliver).
 *  첫 단계가 상한(STAGE1_SYNC_MS) 안에 안 끝나면 ①은 비고, 첫 단계 · 읽는 모델 모두 뒤에서 이어 돈다(같은 계산을 다시 하지 않는다).
 *
 *  reader=decision(2026-12-14) — 결정모델은 0.7초 안팎이라 요청 안에서 기다린다(첫 단계 시작부터 DECISION_SYNC_MS).
 *   제때 고르면 고른 것을 곧바로 돌려준다(pending:false — 훅이 안내 없이 넣고 나중 전달은 없다 · 줄에는 delivered_via='prompt').
 *   늦거나 실패하면 위의 두 단계로 간다 — 늦은 결정모델은 다시 부르지 않고 뒤에서 그 결과를 기다리고, 실패면 대체 읽는 모델이 고른다.
 */
export async function startRecallV2On(
  i: RecallV2Start, deps: RecallV2Deps = liveDeps, o: { syncMs?: number; decisionSyncMs?: number } = {},
): Promise<{ id: number; immediate: KnowledgeRecallRow[]; pending: boolean; fallback?: "v1" }> {
  const id = await openRecallAttempt({ member: i.member, session: i.session, mode: "on" });
  const t0 = Date.now();
  const s1p = recallStage1(i.text, i.viewer, deps).catch((e) => { logger.warn({ err: (e as Error)?.message }, "[recall-v2] 첫 단계 실패"); return null; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const raced = await Promise.race([s1p, new Promise<"late">((r) => { timer = setTimeout(() => r("late"), o.syncMs ?? STAGE1_SYNC_MS); })]);
  if (timer) clearTimeout(timer);
  if (raced === "late") {
    await later(() => runRecallV2(id, { ...i, mode: "on" }, deps, s1p, t0));
    return { id, immediate: [], pending: true };
  }
  //  첫 단계를 못 세웠다(조각 색인이 덜 참 · 임베딩 꺼짐 · 다른 임베딩 모델) — 뒤에서 다시 해도 같다. 이 요청은 지금 소환(v1)이 넣는다
  //   (부르는 쪽 capabilities/recall.ts — fallback:'v1'). 전에는 pending 으로 답하고 아무것도 넣지 않았다(매니지드 기본 on 에서 색인이 덜 찬
  //   워크스페이스의 소환이 통째로 사라진다).
  if (!raced) {
    await finishRecallAttempt(id, { status: "failed", picked: [], readerStatus: "skipped", readerError: "첫 단계를 세우지 못했다(조각 색인 · 임베딩) — 지금 소환을 넣었다" });
    return { id, immediate: [], pending: false, fallback: "v1" };
  }
  const s1ms = Date.now() - t0;   // 첫 단계 시간 — 결정모델을 기다린 시간은 섞지 않는다(그건 reader_ms)
  //  결정모델 — 요청 안에서 기다린다. 다른 읽는 모델의 워크스페이스는 요청 길에서 자격을 읽지 않는다(지금과 같다).
  let pre: RecallV2Pre | undefined;
  if (i.cfg?.reader === "decision") {
    const plan = await planReader("decision", i.member, await deps.reader()).catch(() => null);
    if (plan?.kind === "decision") {
      const dp = runDecision(plan, decisionInputOf(i, raced.cands));
      let timer2: ReturnType<typeof setTimeout> | undefined;
      const left = Math.max(0, (o.decisionSyncMs ?? DECISION_SYNC_MS) - (Date.now() - t0));
      const r = await Promise.race([dp, new Promise<"late">((res) => { timer2 = setTimeout(() => res("late"), left); })]);
      if (timer2) clearTimeout(timer2);
      if (r !== "late" && r.ok && r.scores) {
        const sel = selectInjection(raced.cands, r.scores);
        const names = sel.map((x) => x.item.name);
        const credits = creditsOf("on", plan);
        await saveStage1(id, { cands: candRows(raced.cands), pieces: raced.pieces, ms: s1ms, reader: "decision", note: raced.note });
        await finishRecallAttempt(id, { status: "done", picked: names, readerStatus: "ok", readerMs: r.ms, usage: withKey(r.usage, plan), scores: r.scores, readerError: r.error, aiCredits: credits });
        if (credits > 0) deps.aiNote?.();
        await markDelivered(id, i.member, names, "prompt");
        await saveArm(id, "decision", { role: "primary", status: "ok", picked: names, scores: r.scores, ms: r.ms, usage: withKey(r.usage, plan), error: r.error });
        await later(() => sideRuns(id, i, raced.cands, new Set(["decision"]), deps));
        return { id, immediate: sel.map((x) => entryOf(x.item, x.score / 100)), pending: false };
      }
      pre = { plan, decision: dp };
    } else if (plan) pre = { plan };
  }
  //  즉시 넣기 문턱 — 앞 2건 중 후보 중앙값보다 튀는 것만(selectImmediate). 없으면 훅이 안내만 넣는다.
  const first = selectImmediate(raced.cands, NO_READER_TOP, i.cfg?.immediate_gap ?? IMMEDIATE_GAP);
  if (first.length) await saveImmediate(id, first.map((c) => c.name)).catch(() => { /* 훅의 «이미 넣음» 기록이 겹침을 뺀다 */ });
  await later(() => runRecallV2(id, { ...i, mode: "on" }, deps, Promise.resolve(raced), t0, { ...pre, s1ms }));
  return { id, immediate: first.map((c) => entryOf(c, c.vec ?? 0)), pending: true };
}

/**
 * 그림자에서 읽는 모델의 자격 — 그림자는 넣지 않고 재기만 한다. 관리자가 구독을 콕 집지 않았으면(auto) 구성원 구독 한도를 쓰지 않는다:
 *  API 키가 있으면 키, 없으면 읽는 모델 없이(첫 단계 상위 2건). on 은 그 구성원에게 넣어 주는 일이라 auto 그대로 본인 구독까지 간다.
 */
export function readerPrefFor(mode: "shadow" | "on", reader: RecallV2Config["reader"]): RecallV2Config["reader"] {
  return mode === "shadow" && reader === "auto" ? "api_key" : reader;
}

/**
 * 뒤의 일 — 첫 단계 → 읽는 모델 → 고르기. 무엇이 실패해도 줄은 닫는다(진행 중으로 남기지 않는다).
 *  s1p = 요청 안에서 이미 시작한 첫 단계(on) — 주면 다시 계산하지 않고 그 결과를 기다린다. t0 = 첫 단계를 시작한 시각.
 */
export async function runRecallV2(
  id: number, i: RecallV2Start, deps: RecallV2Deps = liveDeps,
  s1p?: Promise<Awaited<ReturnType<typeof recallStage1>>>, t0: number = Date.now(), pre?: RecallV2Pre,
): Promise<void> {
  try { await runRecallV2Inner(id, i, deps, s1p, t0, pre); }
  catch (e) {
    logger.warn({ err: (e as Error)?.message }, "[recall-v2] 뒤의 일 실패");
    await finishRecallAttempt(id, { status: "failed", picked: [], readerError: `뒤의 일 실패: ${String((e as Error)?.message ?? e)}` })
      .catch(() => { /* 기록도 못 닫으면 오래 진행 중인 줄을 실패로 읽는 규칙(RECALL_PENDING_STALE_MS)이 닫는다 */ });
  }
}

async function runRecallV2Inner(
  id: number, i: RecallV2Start, deps: RecallV2Deps,
  s1p: Promise<Awaited<ReturnType<typeof recallStage1>>> | undefined, t0: number, pre?: RecallV2Pre,
): Promise<void> {
  let s1: Awaited<ReturnType<typeof recallStage1>> = null;
  try { s1 = await (s1p ?? recallStage1(i.text, i.viewer, deps)); }
  catch (e) { logger.warn({ err: (e as Error)?.message }, "[recall-v2] 첫 단계 실패"); }
  if (!s1) {
    await finishRecallAttempt(id, { status: "failed", picked: [], readerStatus: "skipped", readerError: "첫 단계를 세우지 못했다(조각 색인 · 임베딩)" });
    return;
  }
  const s1ms = pre?.s1ms ?? Date.now() - t0;   // 요청 안에서 잰 것이 있으면 그것(뒤의 일이 돌기 시작한 때까지 늘어난 시간을 섞지 않는다)
  const rdeps = await deps.reader();
  const plan = pre?.plan ?? await planReader(readerPrefFor(i.mode, i.cfg.reader), i.member, rdeps);
  await saveStage1(id, { cands: candRows(s1.cands), pieces: s1.pieces, ms: s1ms, reader: plan.kind, note: s1.note });
  const topN = s1.cands.slice(0, NO_READER_TOP).map((c) => c.name);
  if (!s1.cands.length) { await finishRecallAttempt(id, { status: "done", picked: [], readerStatus: "skipped" }); return; }
  //  이 요청에서 이미 돈 LLM 방식 — 나란히 기록이 같은 방식을 다시 부르지 않게(sideRuns).
  const attempted = new Set<ArmKey>();
  if (plan.kind === "none") {
    await finishRecallAttempt(id, { status: "done", picked: topN, readerStatus: "skipped", readerError: plan.why });
  } else if (plan.kind !== "decision") {
    if (await readWithPrompt(id, i, s1.cands, plan, topN, null) > 0) deps.aiNote?.();
    attempted.add("haiku");
  } else {
    const dr = await (pre?.decision ?? runDecision(plan, decisionInputOf(i, s1.cands)));
    attempted.add("decision");
    if (dr.ok && dr.scores) {
      const picked = selectInjection(s1.cands, dr.scores).map((x) => x.item.name);
      const credits = creditsOf(i.mode, plan);
      await finishRecallAttempt(id, { status: "done", picked, readerStatus: "ok", readerMs: dr.ms, usage: withKey(dr.usage, plan), scores: dr.scores, readerError: dr.error, aiCredits: credits });
      if (credits > 0) deps.aiNote?.();
      await saveArm(id, "decision", { role: "primary", status: "ok", picked, scores: dr.scores, ms: dr.ms, usage: withKey(dr.usage, plan), error: dr.error });
    } else {
      await saveArm(id, "decision", { role: "primary", status: "failed", picked: [], ms: dr.ms, usage: withKey(dr.usage, plan), error: dr.error ?? "답 없음" });
      //  결정모델이 못 고르면(키 · 잔액 · 공급자 장애 · 동시 상한) 그 모드의 auto 차례로 다시 읽는다 — on: API 키 → 본인 구독 · 그림자: API 키.
      const why = `결정모델 실패(${dr.error ?? "답 없음"})`;
      const fb = await planReader(readerPrefFor(i.mode, "auto"), i.member, rdeps);
      if (fb.kind === "api_key" || fb.kind === "subscription") {
        if (await readWithPrompt(id, i, s1.cands, fb, topN, why) > 0) deps.aiNote?.();
        attempted.add("haiku");
      } else {
        await finishRecallAttempt(id, { status: "done", picked: topN, readerStatus: "failed", readerError: `${why} · 대체 읽는 모델 없음`, readerMs: dr.ms, usage: withKey(dr.usage, plan) });
      }
    }
  }
  await sideRuns(id, i, s1.cands, attempted, deps, rdeps);
}

/** 후보 → 읽는 모델 · 판정 모델이 보는 꼴(제목 · 절 · 요약). */
const readerCands = (cands: readonly Stage1Cand[]) => cands.map((c) => ({ name: c.name, title: c.title, summary: c.summary, snippet: c.body }));

/** 판정 모델 한 번의 상한 — Sonnet 은 Haiku 보다 느리다. 뒤에서만 돈다. */
export const JUDGE_TIMEOUT_MS = 60_000;

const liveV1 = (text: string, prev: string | null, viewer: Viewer | null): Promise<KnowledgeRecallRow[]> =>
  recallKnowledge({ text, prev }, viewer ?? undefined, {});

/**
 * 세 방식 나란히 기록 · 표본 판정(#6183, 2026-12-14 상민 «세 방식 따로따로 기록 · 나중에 품질/비용/시간 평가 가능하게»).
 *  compare_rate 표본이면 이 요청에서 아직 안 돈 LLM 방식(Haiku · 결정모델)을 같은 후보 · 같은 대화로 돌려 arms 에 적는다 — 넣지 않는다.
 *   Haiku 비교는 API 키(워크스페이스 → 우리 키)로만 · 결정모델 비교는 결정모델 키가 있을 때만(다른 방식으로 채우지 않는다).
 *  judge_rate 표본이면 판정 모델(Sonnet)이 같은 지시문으로 후보 전부(첫 단계 ∪ 지금 소환이 고른 것)를 채점해 judge 에 적는다.
 *  요청 글 · 대화는 어디에도 남기지 않는다. 실패는 그 칸에 failed 로 적고 던지지 않는다. 뒤에서만 돈다(요청을 기다리게 하지 않는다).
 */
async function sideRuns(id: number, i: RecallV2Start, cands: readonly Stage1Cand[], attempted: ReadonlySet<ArmKey>, deps: RecallV2Deps, rdeps0?: ReaderDeps): Promise<void> {
  if (!cands.length) return;
  const rng = deps.rng ?? Math.random;
  const cr = i.cfg?.compare_rate ?? 0, jr = i.cfg?.judge_rate ?? 0;
  const compare = cr > 0 && rng() < cr;
  const judge = jr > 0 && rng() < jr;
  if (!compare && !judge) return;
  const rdeps = rdeps0 ?? await deps.reader();
  const jobs: Promise<unknown>[] = [];
  if (compare && !attempted.has("haiku")) jobs.push(compareHaiku(id, i, cands, rdeps));
  if (compare && !attempted.has("decision")) jobs.push(compareDecision(id, i, cands, rdeps));
  if (judge) jobs.push(runJudge(id, i, cands, deps, rdeps));
  await Promise.all(jobs.map((p) => p.catch((e) => logger.warn({ err: (e as Error)?.message }, "[recall-v2] 나란히 기록 실패"))));
}

async function compareHaiku(id: number, i: RecallV2Start, cands: readonly Stage1Cand[], rdeps: ReaderDeps): Promise<void> {
  const plan = await planReader("api_key", null, rdeps);   // API 키만 — 구성원 구독은 비교에 쓰지 않는다(넣지도 않을 일에 그 사람 한도를 쓰지 않게)
  if (plan.kind !== "api_key") return;
  const run = await runReader(plan, buildReaderPrompt(tailCp(i.ctx ?? "", READER_CTX_CHARS), i.text, readerCands(cands)));
  const scores = run.ok ? parseReaderOutput(run.text, cands.length) : null;
  await saveArm(id, "haiku", scores
    ? { role: "compare", status: "ok", picked: selectInjection([...cands], scores).map((x) => x.item.name), scores, ms: run.ms, usage: withKey(run.usage, plan) }
    : { role: "compare", status: "failed", picked: [], ms: run.ms, usage: withKey(run.usage, plan), error: run.ok ? "답을 읽지 못했다" : run.error });
}

async function compareDecision(id: number, i: RecallV2Start, cands: readonly Stage1Cand[], rdeps: ReaderDeps): Promise<void> {
  const plan = await decisionPlanOnly(rdeps);
  if (!plan) return;
  const dr = await runDecision(plan, decisionInputOf(i, cands));
  await saveArm(id, "decision", dr.ok && dr.scores
    ? { role: "compare", status: "ok", picked: selectInjection([...cands], dr.scores).map((x) => x.item.name), scores: dr.scores, ms: dr.ms, usage: withKey(dr.usage, plan), error: dr.error }
    : { role: "compare", status: "failed", picked: [], ms: dr.ms, usage: withKey(dr.usage, plan), error: dr.error ?? "답 없음" });
}

async function runJudge(id: number, i: RecallV2Start, cands: readonly Stage1Cand[], deps: RecallV2Deps, rdeps: ReaderDeps): Promise<void> {
  const plan = await planReader("api_key", null, rdeps);
  if (plan.kind !== "api_key") return;
  //  지금 소환이 고른 것 중 첫 단계 후보에 없는 것도 채점한다 — 지금 소환의 정밀도를 같은 판정으로 재려면.
  let v1: KnowledgeRecallRow[] = [];
  try { v1 = await (deps.v1 ?? liveV1)(i.text, i.prev ?? null, i.viewer); } catch { /* 첫 단계 후보만 채점 */ }
  const seen = new Set(cands.map((c) => c.name));
  const all = [...readerCands(cands), ...v1.filter((e) => !seen.has(e.name)).map((e) => ({ name: e.name, title: String(e.title ?? ""), summary: null, snippet: e.snippet ?? "" }))];
  const run = await runReader(plan, buildReaderPrompt(tailCp(i.ctx ?? "", READER_CTX_CHARS), i.text, all), { model: JUDGE_MODEL, timeoutMs: JUDGE_TIMEOUT_MS });
  const scores = run.ok ? parseReaderOutput(run.text, all.length) : null;
  await saveJudge(id, {
    model: JUDGE_MODEL, status: scores ? "ok" : "failed", scores: scores ? Object.fromEntries(all.map((c, k) => [c.name, scores[k]])) : null,
    ms: run.ms, usage: withKey(run.usage, plan), error: scores ? null : (run.ok ? "답을 읽지 못했다" : run.error),
  });
}

/**
 * 지시문 한 덩어리를 읽는 모델(Haiku · API 키나 본인 구독)로 읽고 고른다. note = 결정모델 대신 읽는 까닭(대체일 때) —
 *  그때는 기록의 reader 를 실제로 고른 쪽으로 고치고 reader_error 에 결정모델 실패를 남긴다.
 *  돌려주는 것 = 이 회상이 쓴 AI 크레딧(#6493 — 우리 키로 골랐을 때만 1).
 */
async function readWithPrompt(id: number, i: RecallV2Start, cands: readonly Stage1Cand[], plan: PromptReaderPlan, topN: string[], note: string | null): Promise<number> {
  const prompt = buildReaderPrompt(tailCp(i.ctx ?? "", READER_CTX_CHARS), i.text, readerCands(cands));
  const run = await runReader(plan, prompt);
  const scores = run.ok ? parseReaderOutput(run.text, cands.length) : null;
  const reader = note ? plan.kind : null;
  if (!scores) {
    //  읽는 모델이 실패하면 첫 단계 상위 2건 — 실험에서 지금 소환보다 놓침이 적고 무관은 같았다.
    const err = run.ok ? "답을 읽지 못했다" : run.error;
    await finishRecallAttempt(id, { status: "done", picked: topN, readerStatus: "failed", readerError: note ? `${note} → ${plan.kind}: ${err}` : err, readerMs: run.ms, usage: withKey(run.usage, plan), reader });
    await saveArm(id, "haiku", { role: "primary", status: "failed", picked: [], ms: run.ms, usage: withKey(run.usage, plan), error: err });
    return 0;
  }
  const picked = selectInjection([...cands], scores).map((x) => x.item.name);
  const credits = creditsOf(i.mode, plan);
  await finishRecallAttempt(id, { status: "done", picked, readerStatus: "ok", readerMs: run.ms, usage: withKey(run.usage, plan), scores, readerError: note ? `${note} → ${plan.kind}` : null, reader, aiCredits: credits });
  await saveArm(id, "haiku", { role: "primary", status: "ok", picked, scores, ms: run.ms, usage: withKey(run.usage, plan) });
  return credits;
}

export type RecallV2Delivery = { status: "pending" | "done" | "failed" | "gone"; entries: KnowledgeRecallRow[] };

/** 나중 전달이 결과를 기다려 주는 상한 — 턴 끝(Stop) 훅이 쓴다(그때도 아직 고르는 중이면 조금만 기다린다). */
export const DELIVER_WAIT_MAX_MS = 3_000;

/**
 * 첫 도구 결과 뒤 · 턴 끝에 훅이 가져간다 — 그 요청을 한 구성원만 · 한 번만. shadow 줄은 아무것도 주지 않는다.
 *  요청 즉시 넣은 것(immediate)은 뺀다. 넣을 글은 지금 다시 읽는다(공개범위를 지금 기준으로 다시 건다 — 그 사이 잠긴 지식은 빠진다).
 *  o.waitMs — 아직 고르는 중이면 그만큼(최대 3초) 기다려 본다. o.via — 넣은 자리(기록용).
 */
export async function recallV2Deliver(
  id: number, member: string, viewer: Viewer | null, o: { via?: "tool" | "stop"; waitMs?: number; session?: string | null } = {},
): Promise<RecallV2Delivery> {
  // 나중에 도착한 결과도 소환을 시작한 대화에만 한 번 전달한다.
  const read = async () => {
    const attempt = await getRecallAttempt(id, member);
    return o.session === undefined || attempt?.session_id === o.session ? attempt : null;
  };
  let row = await read();
  const deadline = Date.now() + Math.max(0, Math.min(DELIVER_WAIT_MAX_MS, Number(o.waitMs) || 0));
  while (row && row.status === "pending" && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    row = await read();
  }
  if (!row) return { status: "gone", entries: [] };
  if (row.status !== "done") return { status: row.status, entries: [] };
  if (row.mode !== "on" || row.delivered_at) return { status: "done", entries: [] };
  const already = new Set(row.immediate ?? []);
  const picked = (row.picked ?? []).filter((n) => !already.has(n));
  const byName = new Map((row.cands ?? []).map((c, k) => [c.name, { c, score: row.scores?.[k] ?? null }]));
  let entries: KnowledgeRecallRow[] = [];
  if (picked.length) {
    const params: unknown[] = [picked, picked.map((n) => byName.get(n)?.c.chunk_id ?? null)];
    const vis = await knowledgeVisWhere(viewer, params);
    const rows = await q(itemsPool, `
      SELECT k.name, k.title, k.version, c.start_line, c.path, c.body
        FROM unnest($1::text[], $2::bigint[]) AS p(name, chunk_id)
        JOIN knowledge k ON k.name = p.name
        LEFT JOIN knowledge_chunk c ON c.id = p.chunk_id AND c.name = p.name
       WHERE k.lifecycle='active' AND ${vis}`, params);
    const got = new Map(rows.map((r) => [String(r.name), r]));
    entries = picked.filter((n) => got.has(n)).map((n) => {
      const r = got.get(n) as { version:number; name: string; title: string | null; start_line: number | null; path: string | null; body: string | null };
      const s = byName.get(n)?.score;
      return {
        name: n, title: String(r.title ?? ""), version:r.version, similarity: s != null ? s / 100 : 0,
        ...(r.start_line != null ? { line: Number(r.start_line), section: String(r.path ?? "").slice(0, SECTION_CHARS) } : {}),
        snippet: String(r.body ?? "").replace(/\s+/g, " ").trim().slice(0, SNIPPET_CHARS),
      };
    });
  }
  //  한 번만 — 두 도구 호출이 동시에 물어도 먼저 적은 쪽만 넣는다.
  if (!(await markDelivered(id, member, entries.map((e) => e.name), o.via, entries.map(e=>e.version)))) return { status: "done", entries: [] };
  return { status: "done", entries };
}
