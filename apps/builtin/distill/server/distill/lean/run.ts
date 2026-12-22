//  가벼운 증류 실행기(#6126) — 서버가 순서를 쥔다: 1단계(판정) → 서버 검색 → 2단계(쓰기) → 서버 검증.
//
//  ⚠ **시험 모드만 있다.** 이 파일은 아무것도 저장하지 않는다 — 지식 저장 · 자료↔지식 연결 · 판정 기록(seen) 어느 것도 부르지 않고,
//   그럴 수단(deps)도 받지 않는다. 결과는 «저장이 붙었다면 이렇게 됐을 것» 을 담은 객체 하나다. 실제 저장 · 실행 계정 · 크레딧은 #6128 · #6129.
//
//  큰 모델로 한 번 더(escalate): 작은 모델은 작고 모호한 자료를 «확신 없음» 으로 버린다(2026-12-12 시험 — 고객사 인물 답글 · 파일명뿐인 지적).
//   그래서 ① 1단계가 skip 했는데 confident=false 인 단위 ② 1단계는 write 였는데 2단계가 전부 skip 으로 뒤집은 단위만 큰 모델이 다시 본다.
//   다시 본 답이 그 단위의 답이 되고, 처음 답은 first 에 남긴다(무엇이 뒤집혔는지 보려고).
import type { Usage } from "../../../../../../src/ai-runs/anthropic.js";
import type { DistillerRow } from "../distiller.js";
import type { WritingFormat } from "../../../../../../src/org/policies/writing-format.js";
import { pickCandidates } from "./candidates.js";
import { CANDIDATE_MAX, LEAN_SYSTEM, buildStage1Prompt, buildStage2Prompt, type LeanCandidate, type LeanCategory } from "./prompt.js";
import { STAGE1_SCHEMA, STAGE2_SCHEMA, extractJson, parseStage1, parseStage2, type Stage1Unit, type Stage2Item } from "./schema.js";
import { applyDraft, offCandidateTargets, verifyItem, type ItemIssue } from "./verify.js";

export const DEFAULT_MODEL = "claude-haiku-5-5";
export const DEFAULT_ESCALATE_MODEL = "claude-sonnet-5-5";
export const DEFAULT_EFFORT = "high";
/** 호출당 출력 상한(토큰) — 생각 토큰도 여기서 나간다. 스트리밍 없이 받으므로 너무 크게 잡지 않는다(응답 머리가 올 때까지 연결이 조용하다). */
export const STAGE1_MAX_TOKENS = 8_000;
export const STAGE2_MAX_TOKENS = 16_000;
/** 한 시험에서 동시에 쓰는 단위 수. */
export const UNIT_CONCURRENCY = 3;

export interface LlmCall { stage: "stage1" | "stage2"; model: string; system: string; prompt: string; schema: Record<string, unknown>; effort: string | null; maxTokens: number }
export interface LlmReply { ok: boolean; text: string; usage: Usage; model: string | null; stopReason: string | null; error: string | null; /** 호출이 평소와 달리 간 사정(예: 구조화 출력이 거절돼 스키마를 글로 실어 다시 불렀다). */ note?: string | null }

export interface KnowledgeDoc { name: string; title: string | null; type: string | null; category: string | null; visibility: string | null; lifecycle: string | null; body: string }
export interface StyleNote { rules: string[]; rejects: string[] }

export interface LeanDeps {
  llm(call: LlmCall): Promise<LlmReply>;
  /** 기존 지식 찾기(글자 + 뜻) — 이름 목록(순위순). */
  search(query: string): Promise<string[]>;
  /** 지식 한 건(본문 전문). 없으면 null. */
  knowledge(name: string): Promise<KnowledgeDoc | null>;
  categories(): Promise<LeanCategory[]>;
  /** 같은 스레드의 자료가 이미 연결된 지식. ch · tid 는 그 스레드의 채널 · 스레드 id. */
  threadKnowledge(rows: Record<string, unknown>[]): Promise<Array<{ name: string; title?: string | null; lifecycle?: string | null; ch?: string | null; tid?: string | null }>>;
  /** 이 자료들에서 나온(derived_from) 지식 이름 — excludeDerived 일 때 후보에서 뺀다. */
  derivedFrom(sourceIds: number[]): Promise<string[]>;
  /** 초안을 조직 서술 형식에 비춰 본다(있으면). before 는 갱신 전 글 — 원래 있던 위반은 세지 않는다. */
  style?(draft: { name: string; title: string; body: string; before?: { title: string; body: string } }): Promise<StyleNote | null>;
  now(): number;
}

export interface LeanInput {
  distiller: DistillerRow;
  rows: Record<string, unknown>[];
  policySummary: string;
  writingFormat?: WritingFormat | undefined;
  lockEnforced?: boolean | undefined;
  model?: string | undefined;
  /** null · 빈 문자열 · model 과 같은 값이면 다시 보지 않는다. */
  escalateModel?: string | null | undefined;
  effort?: string | null | undefined;
  /** 이미 증류된 자료를 다시 돌릴 때 — 그 자료에서 나온 지식을 후보 · 스레드 지식에서 뺀다(자기가 만든 지식을 보고 «이미 있다» 고 하지 않게). */
  excludeDerived?: boolean | undefined;
}

export interface CallRecord {
  stage: "stage1" | "stage2"; purpose: "base" | "escalate" | "requery"; unit: number | null;
  model: string; served_model: string | null;
  input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number;
  ms: number; stop_reason: string | null; error: string | null; note: string | null;
}

export interface ItemResult extends Stage2Item { issues: ItemIssue[]; style: StyleNote | null }
export interface UnitResult extends Stage1Unit {
  /** 이 단위의 판정을 낸 모델. */
  judged_by: string;
  /** 큰 모델이 다시 봤으면 처음 판정. */
  first_verdict?: { verdict: string; confident: boolean; reason: string; model: string };
  candidates: Array<{ name: string; title: string | null; pinned: boolean; chars: number }>;
  items: ItemResult[];
  /** 2단계 답을 낸 모델(2단계가 안 돌았으면 null). */
  written_by: string | null;
  /** 2단계가 전부 skip 이라 큰 모델이 다시 썼으면 처음 답의 요지. */
  first_items?: Array<{ action: string; target_name: string; name: string; reason: string }>;
  /** 후보 밖 갱신 대상을 골라 그 본문을 넣고 다시 물었으면 그 이름. */
  requeried?: string[];
  problems: string[];
}

export interface LeanResult {
  mode: "trial";
  /** 시험 모드는 아무것도 저장하지 않는다 — 항상 0. */
  saved: 0;
  distiller: string | null;
  model: string; escalate_model: string | null; effort: string | null;
  sources: Array<{ id: number; title: string | null; chars: number }>;
  units: UnitResult[];
  /** 어느 단위에도 들어가지 않은 자료 id(1단계가 빠뜨렸다). */
  unassigned: number[];
  problems: string[];
  calls: CallRecord[];
  totals: { calls: number; input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; ms: number };
}

const threadKeyOf = (r: Record<string, unknown>): string => {
  const f = (r.fields ?? {}) as Record<string, unknown>;
  const tid = String(f.thread_ts ?? f.ts ?? "");
  return tid ? `${String(f.container_name ?? "")}\u0000${tid}` : "";
};

async function pool<T>(items: readonly T[], n: number, fn: (item: T, idx: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => { for (;;) { const i = next++; if (i >= items.length) return; await fn(items[i] as T, i); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
}

/** 가벼운 증류를 한 번 돌린다(시험 모드 — 저장 없음). 모델 호출이 실패해도 던지지 않고 problems 에 적는다. */
export async function runLeanTrial(input: LeanInput, d: LeanDeps): Promise<LeanResult> {
  const model = (input.model ?? "").trim() || DEFAULT_MODEL;
  const esc = (input.escalateModel === undefined ? DEFAULT_ESCALATE_MODEL : (input.escalateModel ?? "")).trim();
  const escalateModel = esc && esc !== model ? esc : null;
  const effort = input.effort === undefined ? DEFAULT_EFFORT : (input.effort || null);
  const lockEnforced = input.lockEnforced ?? true;
  const rows = input.rows;
  const rowOf = new Map<number, Record<string, unknown>>(rows.map((r) => [Number(r.id), r]));
  const targetIds = [...rowOf.keys()];
  const ctx = { distiller: input.distiller, policySummary: input.policySummary, writingFormat: input.writingFormat, lockEnforced };

  const calls: CallRecord[] = [];
  const problems: string[] = [];
  const ask = async (c: LlmCall, purpose: CallRecord["purpose"], unit: number | null): Promise<unknown> => {
    const t0 = d.now();
    let r: LlmReply;
    try { r = await d.llm(c); }
    catch (e) { r = { ok: false, text: "", usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }, model: null, stopReason: null, error: (e as Error)?.message ?? String(e) }; }
    const error = !r.ok ? (r.error ?? "모델 호출 실패")
      : r.stopReason === "max_tokens" ? "출력 상한에서 잘렸다(max_tokens)"
      : r.stopReason === "refusal" ? "모델이 답을 거절했다(refusal)" : null;
    calls.push({ stage: c.stage, purpose, unit, model: c.model, served_model: r.model, ...r.usage, ms: d.now() - t0, stop_reason: r.stopReason, error, note: r.note ?? null });
    if (error) return null;
    const j = extractJson(r.text);
    if (j === null) { const last = calls[calls.length - 1]; if (last) last.error = "답에서 JSON 을 읽지 못했다"; }
    return j;
  };

  //  읽기가 실패하면 빈 값으로 이어 가되 그 사실을 남긴다 — 조용히 삼키면 «후보가 없어서 새로 썼다» 가 모델 탓으로 읽힌다.
  const soft = async <T>(what: string, sink: string[], fn: () => Promise<T>, fallback: T): Promise<T> => {
    try { return await fn(); }
    catch (e) { sink.push(`${what} 실패 — 빈 값으로 이어 갔다: ${(e as Error)?.message ?? String(e)}`); return fallback; }
  };

  const excluded = new Set<string>(input.excludeDerived ? await soft("이 자료에서 나온 지식 조회", problems, () => d.derivedFrom(targetIds), [] as string[]) : []);
  const threadKn = (await soft("같은 스레드의 지식 조회", problems, () => d.threadKnowledge(rows), [] as Awaited<ReturnType<LeanDeps["threadKnowledge"]>>)).filter((k) => !excluded.has(k.name));

  //  그 자료들의 스레드에 연결된 지식만 — 스레드 좌표(ch · tid)를 안 주는 구현이면 전부로 본다.
  const knFor = (subset: Record<string, unknown>[]): typeof threadKn => {
    const keys = new Set(subset.map(threadKeyOf).filter(Boolean));
    return threadKn.filter((k) => (k.ch === undefined && k.tid === undefined) || keys.has(`${String(k.ch ?? "")}\u0000${String(k.tid ?? "")}`));
  };

  // ── 1단계 ──
  const judge = async (subset: Record<string, unknown>[], m: string, purpose: CallRecord["purpose"]): Promise<{ units: Stage1Unit[]; problems: string[] } | null> => {
    const kn = knFor(subset);
    const raw = await ask({ stage: "stage1", model: m, system: LEAN_SYSTEM, prompt: buildStage1Prompt({ ...ctx, rows: subset, threadKnowledge: kn }), schema: STAGE1_SCHEMA, effort, maxTokens: STAGE1_MAX_TOKENS }, purpose, null);
    if (raw === null) return null;
    return parseStage1(raw, subset.map((r) => Number(r.id)));
  };

  const units: UnitResult[] = [];
  const first = rows.length ? await judge(rows, model, "base") : { units: [], problems: [] };
  if (!first) problems.push("1단계 답을 받지 못했다 — 단위를 나누지 못해 2단계를 돌리지 않았다");
  else {
    problems.push(...first.problems);
    for (const u of first.units) units.push({ ...u, judged_by: model, candidates: [], items: [], written_by: null, problems: [] });
  }

  // ── 1단계 다시 보기: skip 인데 확신이 없는 단위만 ──
  if (escalateModel) {
    const unsure = units.filter((u) => u.verdict === "skip" && !u.confident);
    await pool(unsure, UNIT_CONCURRENCY, async (u) => {
      const subset = u.source_ids.map((id) => rowOf.get(id)).filter((r): r is Record<string, unknown> => !!r);
      const again = await judge(subset, escalateModel, "escalate");
      if (!again || !again.units.length) { u.problems.push("큰 모델의 재판정을 받지 못해 처음 판정을 둔다"); return; }
      const firstVerdict = { verdict: u.verdict, confident: u.confident, reason: u.reason, model };
      const [head, ...rest] = again.units;
      if (!head) return;
      Object.assign(u, head, { judged_by: escalateModel, first_verdict: firstVerdict });
      u.problems.push(...again.problems);
      //  큰 모델이 그 단위를 여럿으로 나눴으면 나머지를 새 단위로 붙인다(순서는 뒤).
      for (const r of rest) units.push({ ...r, judged_by: escalateModel, first_verdict: firstVerdict, candidates: [], items: [], written_by: null, problems: [] });
    });
  }

  const assigned = new Set(units.flatMap((u) => u.source_ids));
  const unassigned = targetIds.filter((id) => !assigned.has(id));

  // ── 2단계: write 단위마다 ──
  const categories = await soft("카테고리 목록 조회", problems, () => d.categories(), [] as LeanCategory[]);
  const categoryKeys = new Set(categories.map((c) => c.key));
  const docs = new Map<string, KnowledgeDoc | null>();
  const load = async (name: string): Promise<KnowledgeDoc | null> => {
    if (docs.has(name)) return docs.get(name) ?? null;
    const k = await soft(`지식 '${name}' 읽기`, problems, () => d.knowledge(name), null as KnowledgeDoc | null);
    docs.set(name, k);
    return k;
  };
  const usableDoc = (k: KnowledgeDoc | null): k is KnowledgeDoc => !!k && !excluded.has(k.name) && k.lifecycle !== "archived" && k.lifecycle !== "superseded";

  const writeUnits = units.map((u, idx) => ({ u, idx })).filter((x) => x.u.verdict === "write");
  await pool(writeUnits, UNIT_CONCURRENCY, async ({ u, idx }) => {
    const unitRows = u.source_ids.map((id) => rowOf.get(id)).filter((r): r is Record<string, unknown> => !!r);
    const pinnedNames = [u.update_target, ...knFor(unitRows).map((k) => k.name)].filter(Boolean);
    const hits: string[][] = [];
    for (const qy of u.queries) hits.push(await soft(`검색 «${qy}»`, u.problems, () => d.search(qy), [] as string[]));
    //  순서만 먼저 정하고(전부 쓸 수 있다고 보고), 앞에서부터 읽어 쓸 수 있는 것만 상한까지 채운다 — 없는 지식 · 뺀 지식이 자리를 차지하지 않게.
    const order = pickCandidates(hits, pinnedNames, () => true, 999);
    const cands: LeanCandidate[] = [];
    for (const [names, pinned] of [[order.pinned, true], [order.others, false]] as const) {
      for (const name of names) {
        if (cands.length >= CANDIDATE_MAX) break;
        const k = await load(name);
        if (!usableDoc(k)) { if (pinned && name === u.update_target) u.problems.push(`1단계가 지목한 갱신 대상 '${name}' 은 쓸 수 없는 지식이다(없거나 · 보관됐거나 · 이 자료에서 나온 지식)`); continue; }
        cands.push({ name: k.name, title: k.title, type: k.type, category: k.category, visibility: k.visibility, body: k.body, pinned });
      }
    }

    const write = async (m: string, cs: LeanCandidate[], purpose: CallRecord["purpose"]): Promise<{ items: Stage2Item[]; problems: string[] } | null> => {
      const raw = await ask({ stage: "stage2", model: m, system: LEAN_SYSTEM, prompt: buildStage2Prompt({ ...ctx, rows: unitRows, candidates: cs, categories }), schema: STAGE2_SCHEMA, effort, maxTokens: STAGE2_MAX_TOKENS }, purpose, idx);
      return raw === null ? null : parseStage2(raw);
    };

    let by = model;
    let out = await write(model, cands, "base");
    //  후보 밖 갱신 대상 — 그 지식이 있으면 본문을 넣어 한 번만 다시 묻는다(본문을 안 보고 갱신하지 않게). 없는 이름이면 문제로 남는다.
    if (out) {
      const off = offCandidateTargets(out.items, new Set(cands.map((c) => c.name)));
      const add: LeanCandidate[] = [];
      for (const name of off) { const k = await load(name); if (usableDoc(k)) add.push({ name: k.name, title: k.title, type: k.type, category: k.category, visibility: k.visibility, body: k.body, pinned: true }); }
      if (add.length) {
        const merged = [...add, ...cands].slice(0, CANDIDATE_MAX + add.length);
        const again = await write(model, merged, "requery");
        if (again) { out = again; cands.splice(0, cands.length, ...merged); u.requeried = add.map((c) => c.name); }
        else u.problems.push("후보 밖 갱신 대상의 본문을 넣어 다시 물었지만 답을 받지 못했다 — 처음 답을 둔다");
      }
    }
    //  전부 skip 으로 뒤집혔으면(또는 답이 없으면) 큰 모델이 같은 후보로 한 번 더 쓴다.
    const allSkip = !out || !out.items.length || out.items.every((it) => it.action === "skip");
    if (allSkip && escalateModel) {
      const again = await write(escalateModel, cands, "escalate");
      if (again) {
        if (out) u.first_items = out.items.map((it) => ({ action: it.action, target_name: it.target_name, name: it.name, reason: it.reason }));
        out = again; by = escalateModel;
      } else u.problems.push("큰 모델의 2단계 답을 받지 못했다");
    }

    u.candidates = cands.map((c) => ({ name: c.name, title: c.title, pinned: c.pinned, chars: c.body.length }));
    if (!out) { u.problems.push("2단계 답을 받지 못했다"); return; }
    u.written_by = by;
    u.problems.push(...out.problems);
    const candidateNames = new Set(cands.map((c) => c.name));
    const taken = new Set<string>();
    for (const it of out.items) {
      //  대상 본문 — 후보 밖이면 여기서 읽는다(있는 지식인지 · edit 가 맞는지 보려고).
      if (it.action !== "create" && it.action !== "skip" && it.target_name) await load(it.target_name);
      if (it.action === "create" && it.name) await load(it.name);
      const issues = verifyItem(it, {
        unitSourceIds: u.source_ids, candidateNames, categoryKeys,
        bodyOf: (n) => (docs.has(n) ? (docs.get(n)?.body ?? null) : undefined),
        //  다시 돌리는 자료에서 나온 지식(뺀 지식)은 «없는 것» 으로 친다 — 처음 증류라면 그 이름은 비어 있었다.
        nameExists: (n) => (!!docs.get(n) && !excluded.has(n)) || taken.has(n),
      });
      if (it.action === "create" && it.name) taken.add(it.name);
      let style: StyleNote | null = null;
      if (d.style && it.action !== "skip" && it.action !== "link_only") {
        const target = it.action === "create" ? null : (docs.get(it.target_name) ?? null);
        const style_ = d.style;
        if (it.action === "create") style = await soft("서술 형식 판정", u.problems, () => style_({ name: it.name, title: it.title, body: it.body_md }), null as StyleNote | null);
        else if (target) style = await soft("서술 형식 판정", u.problems, () => style_({ name: target.name, title: target.title ?? "", body: applyDraft(it, target.body), before: { title: target.title ?? "", body: target.body } }), null as StyleNote | null);
      }
      u.items.push({ ...it, issues, style });
    }
  });

  const totals = calls.reduce((a, c) => ({
    calls: a.calls + 1, input_tokens: a.input_tokens + c.input_tokens, output_tokens: a.output_tokens + c.output_tokens,
    cache_read_tokens: a.cache_read_tokens + c.cache_read_tokens, cache_write_tokens: a.cache_write_tokens + c.cache_write_tokens, ms: a.ms + c.ms,
  }), { calls: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, ms: 0 });

  return {
    mode: "trial", saved: 0,
    distiller: input.distiller.key || null, model, escalate_model: escalateModel, effort,
    sources: rows.map((r) => ({ id: Number(r.id), title: r.title == null ? null : String(r.title), chars: String(r.body_md ?? "").length })),
    units, unassigned, problems, calls, totals,
  };
}
