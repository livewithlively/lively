// #6126 가벼운 증류 실행기 — 가짜 모델 · 가짜 검색을 꽂은 runLeanTrial(run.ts). 행 번호(R)는 사양 엣지 표의 행이다.
import "../../core.test.js";
import test from "node:test";
import assert from "node:assert/strict";
import type { DistillerRow } from "../distiller.js";
import { DEFAULT_ESCALATE_MODEL, DEFAULT_MODEL, runLeanTrial, type KnowledgeDoc, type LeanDeps, type LlmCall, type LlmReply } from "./run.js";

const HAIKU = DEFAULT_MODEL, SONNET = DEFAULT_ESCALATE_MODEL;
const distiller = {
  id: 1, key: "lane", label: "시험 레인", enabled: true, priority: 0, match_kinds: null, match_system: null, include_channels: null, exclude_channels: null,
  include_authors: null, exclude_authors: null, exclude_bots: false, min_chars: 0, lookback_days: null, criteria_md: null, format_md: null,
  target_category: null, default_type: null, name_prefix: null, thread_aware: true, prompt_sections: null,
} as unknown as DistillerRow;
const row = (id: number, o: Record<string, unknown> = {}): Record<string, unknown> => ({ id, title: `자료 ${id}`, body_md: `자료 ${id} 본문`, visibility: "open", fields: { container_name: "제품", thread_ts: `t${id}` }, ...o });
const usage = (n: number): LlmReply["usage"] => ({ input_tokens: n, output_tokens: n + 1, cache_read_tokens: 0, cache_write_tokens: 0 });
const reply = (obj: unknown, n = 10): LlmReply => ({ ok: true, text: JSON.stringify(obj), usage: usage(n), model: "served", stopReason: "end_turn", error: null });
const unit = (ids: number[], o: Record<string, unknown> = {}): Record<string, unknown> => ({ source_ids: ids, verdict: "write", confident: true, update_target: "", queries: ["검색어"], reason: "근거", ...o });
const create = (name: string, ids: number[], o: Record<string, unknown> = {}): Record<string, unknown> => ({
  action: "create", target_name: "", name, title: `결정: ${name}`, type: "decision", category: "gtm", lifecycle: "active", body_md: "결론 문장이다.\n\n## 내용\n본문", edits: [], derived_from: ids, reason: "새 주제", ...o,
});
const doc = (name: string, o: Partial<KnowledgeDoc> = {}): KnowledgeDoc => ({ name, title: `${name} 제목`, type: "decision", category: "gtm", visibility: "open", lifecycle: "active", body: `${name} 의 본문`, ...o });

interface World { calls: LlmCall[]; searches: string[]; docs: Record<string, KnowledgeDoc>; hits: Record<string, string[]>; derived: string[]; thread: Array<{ name: string; ch?: string; tid?: string }>; llm: (c: LlmCall, nth: number) => LlmReply | Promise<LlmReply> }
function world(llm: World["llm"], o: Partial<World> = {}): { w: World; d: LeanDeps } {
  const w: World = { calls: [], searches: [], docs: {}, hits: {}, derived: [], thread: [], llm, ...o };
  let clock = 0;
  const d: LeanDeps = {
    llm: async (c) => { w.calls.push(c); return w.llm(c, w.calls.length); },
    search: async (q) => { w.searches.push(q); return w.hits[q] ?? []; },
    knowledge: async (n) => w.docs[n] ?? null,
    categories: async () => [{ key: "gtm", name: "GTM", definition: "누구에게 파나" }],
    threadKnowledge: async () => w.thread,
    derivedFrom: async () => w.derived,
    style: async (draft) => ({ rules: draft.body.includes("위반") ? ["lead_missing"] : [], rejects: [] }),
    now: () => (clock += 100),
  };
  return { w, d };
}
const base = { distiller, policySummary: "허용선" };

test("R1 — 버림 배치: 1단계 한 번으로 끝나고 검색 · 2단계는 돌지 않는다 · 저장은 0", async () => {
  const { w, d } = world(() => reply({ units: [unit([1, 2], { verdict: "skip", queries: [] })] }));
  const r = await runLeanTrial({ ...base, rows: [row(1), row(2)] }, d);
  assert.equal(w.calls.length, 1);
  assert.equal(w.calls[0]!.stage, "stage1");
  assert.equal(w.calls[0]!.model, HAIKU, "기본 모델은 하이쿠");
  assert.equal(w.searches.length, 0);
  assert.equal(r.saved, 0);
  assert.equal(r.mode, "trial");
  assert.deepEqual(r.units.map((u) => [u.verdict, u.judged_by, u.written_by, u.items.length]), [["skip", HAIKU, null, 0]]);
  assert.deepEqual(r.totals, { calls: 1, input_tokens: 10, output_tokens: 11, cache_read_tokens: 0, cache_write_tokens: 0, ms: 100 });
});

test("R2 — 쓰기 단위: 검색어마다 찾고 · 후보 본문을 2단계에 넣고 · 한 단위가 여러 건을 낸다", async () => {
  const { w, d } = world((c) => c.stage === "stage1"
    ? reply({ units: [unit([1], { queries: ["마스터 덱", "IR 담당"] }), unit([2], { verdict: "need_view", queries: [] })] })
    : reply({ items: [create("deck-rules", [1]), create("ir-role", [1]), { ...create("", [1]), action: "append", target_name: "old-deck", body_md: "## 덧붙임" }] }),
  { hits: { "마스터 덱": ["old-deck", "ghost"], "IR 담당": ["other"] }, docs: { "old-deck": doc("old-deck"), other: doc("other") } });
  const r = await runLeanTrial({ ...base, rows: [row(1), row(2)] }, d);
  assert.deepEqual(w.searches, ["마스터 덱", "IR 담당"]);
  assert.equal(w.calls.length, 2, "need_view 단위는 2단계를 돌지 않는다");
  assert.ok(w.calls[1]!.prompt.includes("### old-deck") && w.calls[1]!.prompt.includes("old-deck 의 본문"));
  assert.ok(!w.calls[1]!.prompt.includes("### ghost"), "없는 지식은 후보에 안 선다");
  const u = r.units[0]!;
  assert.deepEqual(u.candidates.map((c) => c.name), ["old-deck", "other"]);
  assert.deepEqual(u.items.map((i) => [i.action, i.name || i.target_name, i.issues.length]), [["create", "deck-rules", 0], ["create", "ir-role", 0], ["append", "old-deck", 0]]);
  assert.equal(u.written_by, HAIKU);
  assert.equal(r.units[1]!.verdict, "need_view");
  assert.deepEqual(r.calls.map((c) => [c.stage, c.purpose, c.unit]), [["stage1", "base", null], ["stage2", "base", 0]]);
});

test("R3 — 1단계 다시 보기: skip 인데 confident=false 인 단위만 큰 모델이 본다 · 뒤집히면 그 답이 단위의 답이고 처음 판정이 남는다", async () => {
  const { w, d } = world((c) => {
    if (c.stage === "stage2") return reply({ items: [create("person-note", [2])] });
    if (c.model === SONNET) return reply({ units: [unit([2], { reason: "직함과 맡은 일은 조직 사실" })] });
    return reply({ units: [unit([1], { verdict: "skip", queries: [] }), unit([2], { verdict: "skip", confident: false, queries: [], reason: "확신 없음" })] });
  });
  const r = await runLeanTrial({ ...base, rows: [row(1), row(2)] }, d);
  const s1 = w.calls.filter((c) => c.stage === "stage1");
  assert.deepEqual(s1.map((c) => c.model), [HAIKU, SONNET]);
  assert.ok(s1[1]!.prompt.includes("--- id=2") && !s1[1]!.prompt.includes("--- id=1"), "다시 보는 것은 그 단위의 자료뿐");
  assert.deepEqual(r.units.map((u) => [u.source_ids[0], u.verdict, u.judged_by]), [[1, "skip", HAIKU], [2, "write", SONNET]]);
  assert.deepEqual(r.units[1]!.first_verdict, { verdict: "skip", confident: false, reason: "확신 없음", model: HAIKU });
  assert.equal(r.units[0]!.first_verdict, undefined, "확신 있는 skip 은 다시 보지 않는다");
  assert.equal(r.units[1]!.items[0]!.name, "person-note", "뒤집힌 단위는 2단계로 간다");
  assert.ok(r.calls.some((c) => c.stage === "stage1" && c.purpose === "escalate" && c.model === SONNET));
});

test("R4 — 2단계 다시 쓰기: 1단계 write 를 2단계가 전부 skip 으로 뒤집으면 큰 모델이 같은 후보로 다시 쓴다", async () => {
  const { w, d } = world((c) => {
    if (c.stage === "stage1") return reply({ units: [unit([1])] });
    if (c.model === SONNET) return reply({ items: [create("kept", [1])] });
    return reply({ items: [{ ...create("", [1]), action: "skip", reason: "화면 캡처라 버린다" }] });
  });
  const r = await runLeanTrial({ ...base, rows: [row(1)] }, d);
  const u = r.units[0]!;
  assert.equal(u.written_by, SONNET);
  assert.deepEqual(u.first_items, [{ action: "skip", target_name: "", name: "", reason: "화면 캡처라 버린다" }]);
  assert.deepEqual(u.items.map((i) => i.name), ["kept"]);
  assert.deepEqual(w.calls.map((c) => [c.stage, c.model]), [["stage1", HAIKU], ["stage2", HAIKU], ["stage2", SONNET]]);
  assert.deepEqual(r.calls.map((c) => c.purpose), ["base", "base", "escalate"]);
});

test("R5 — 다시 보는 모델이 없으면(none · 같은 모델) 다시 보지 않는다", async () => {
  for (const escalateModel of [null, "", HAIKU]) {
    const { w, d } = world((c) => c.stage === "stage1"
      ? reply({ units: [unit([1], { verdict: "skip", confident: false, queries: [] }), unit([2])] })
      : reply({ items: [{ ...create("", [2]), action: "skip" }] }));
    const r = await runLeanTrial({ ...base, rows: [row(1), row(2)], escalateModel }, d);
    assert.equal(w.calls.length, 2);
    assert.equal(r.escalate_model, null);
    assert.equal(r.units[1]!.written_by, HAIKU);
  }
});

test("R6 — 후보 밖 갱신 대상: 있는 지식이면 본문을 넣어 한 번만 다시 묻고 · 없는 지식이면 문제로 남긴다", async () => {
  let asked = 0;
  const { w, d } = world((c) => {
    if (c.stage === "stage1") return reply({ units: [unit([1])] });
    asked++;
    return reply({ items: [{ ...create("", [1]), action: "append", target_name: asked === 1 ? "unseen" : "unseen", body_md: "## 후속" }, { ...create("", [1]), action: "link_only", target_name: "nowhere", body_md: "" }] });
  }, { docs: { unseen: doc("unseen", { body: "안 보여 준 본문" }) } });
  const r = await runLeanTrial({ ...base, rows: [row(1)] }, d);
  const s2 = w.calls.filter((c) => c.stage === "stage2");
  assert.equal(s2.length, 2, "다시 묻기는 한 번");
  assert.ok(!s2[0]!.prompt.includes("### unseen") && s2[1]!.prompt.includes("### unseen") && s2[1]!.prompt.includes("안 보여 준 본문"));
  const u = r.units[0]!;
  assert.deepEqual(u.requeried, ["unseen"]);
  assert.deepEqual(u.items[0]!.issues, [], "본문을 본 뒤의 갱신은 문제가 없다");
  assert.deepEqual(u.items[1]!.issues.map((i) => i.code), ["target_unknown"]);
  assert.deepEqual(r.calls.map((c) => c.purpose), ["base", "base", "requery"]);
});

test("R7 — 고정 후보: 1단계가 지목한 갱신 대상과 그 스레드의 지식이 검색 결과보다 앞에 선다 · 다른 스레드의 지식은 안 선다", async () => {
  const { w, d } = world((c) => c.stage === "stage1" ? reply({ units: [unit([1], { update_target: "target" })] }) : reply({ items: [{ ...create("", [1]), action: "link_only", target_name: "target", body_md: "" }] }),
    { hits: { "검색어": ["found"] }, docs: { target: doc("target"), found: doc("found"), "thread-kn": doc("thread-kn"), "other-thread": doc("other-thread") },
      thread: [{ name: "thread-kn", ch: "제품", tid: "t1" }, { name: "other-thread", ch: "제품", tid: "t9" }] });
  const r = await runLeanTrial({ ...base, rows: [row(1)] }, d);
  assert.deepEqual(r.units[0]!.candidates.map((c) => [c.name, c.pinned]), [["target", true], ["thread-kn", true], ["found", false]]);
  assert.ok(w.calls[0]!.prompt.includes("· thread-kn") && !w.calls[0]!.prompt.includes("· other-thread"));
});

test("R8 — 이미 증류된 자료 다시 돌리기: 그 자료에서 나온 지식은 후보 · 스레드 지식 · 지목한 대상 어디에도 안 선다", async () => {
  const mkWorld = () => world((c) => c.stage === "stage1" ? reply({ units: [unit([1], { update_target: "mine" })] }) : reply({ items: [create("fresh", [1])] }),
    { hits: { "검색어": ["mine", "found"] }, docs: { mine: doc("mine"), found: doc("found") }, derived: ["mine"], thread: [{ name: "mine", ch: "제품", tid: "t1" }] });
  const a = mkWorld();
  const on = await runLeanTrial({ ...base, rows: [row(1)], excludeDerived: true }, a.d);
  assert.deepEqual(on.units[0]!.candidates.map((c) => c.name), ["found"]);
  assert.ok(!a.w.calls[0]!.prompt.includes("· mine"), "1단계의 스레드 지식 절에도 없다");
  assert.ok(on.units[0]!.problems.some((p) => p.includes("'mine'")), "지목한 대상을 못 쓴 까닭을 남긴다");
  const b = mkWorld();
  const off = await runLeanTrial({ ...base, rows: [row(1)] }, b.d);
  assert.deepEqual(off.units[0]!.candidates.map((c) => c.name), ["mine", "found"], "옵션이 꺼져 있으면 그대로 선다");
});

test("R8b — 다시 돌리기: 뺀 지식과 같은 이름의 create 는 겹침으로 세지 않는다(처음 증류라면 비어 있던 이름) · 옵션이 꺼져 있으면 겹침", async () => {
  const mkWorld = () => world((c) => c.stage === "stage1" ? reply({ units: [unit([1])] }) : reply({ items: [create("mine", [1])] }), { docs: { mine: doc("mine") }, derived: ["mine"] });
  const on = await runLeanTrial({ ...base, rows: [row(1)], excludeDerived: true }, mkWorld().d);
  assert.deepEqual(on.units[0]!.items[0]!.issues, []);
  const off = await runLeanTrial({ ...base, rows: [row(1)] }, mkWorld().d);
  assert.deepEqual(off.units[0]!.items[0]!.issues.map((i) => i.code), ["name_exists"]);
});

test("R9 — 보관 · 대체된 지식은 후보에 안 선다", async () => {
  const { d } = world((c) => c.stage === "stage1" ? reply({ units: [unit([1])] }) : reply({ items: [create("fresh", [1])] }),
    { hits: { "검색어": ["archived", "old", "live"] }, docs: { archived: doc("archived", { lifecycle: "archived" }), old: doc("old", { lifecycle: "superseded" }), live: doc("live") } });
  const r = await runLeanTrial({ ...base, rows: [row(1)] }, d);
  assert.deepEqual(r.units[0]!.candidates.map((c) => c.name), ["live"]);
});

test("R10 — 서버 검증과 형식 판정이 건마다 붙는다: 겹친 이름 · 같은 답 안에서 겹친 이름 · 안 맞는 edit · 형식 위반", async () => {
  const { d } = world((c) => c.stage === "stage1" ? reply({ units: [unit([1])] }) : reply({ items: [
    create("taken", [1]), create("twice", [1]), create("twice", [1], { body_md: "위반 본문" }),
    { ...create("", [1]), action: "edit", target_name: "taken", body_md: "", edits: [{ old: "없는 문장", new: "x" }] },
  ] }), { hits: { "검색어": ["taken"] }, docs: { taken: doc("taken") } });
  const r = await runLeanTrial({ ...base, rows: [row(1)] }, d);
  const items = r.units[0]!.items;
  assert.deepEqual(items.map((i) => i.issues.map((x) => x.code)), [["name_exists"], [], ["name_exists"], ["edit_not_found"]]);
  assert.deepEqual(items[2]!.style, { rules: ["lead_missing"], rejects: [] });
  assert.deepEqual(items[1]!.style, { rules: [], rejects: [] });
});

test("R11 — 모델 호출 실패: 던지지 않고 호출 기록과 문제에 남는다 · 1단계가 실패하면 2단계는 돌지 않는다", async () => {
  const a = world(() => ({ ok: false, text: "", usage: usage(0), model: null, stopReason: null, error: "authentication_error: invalid x-api-key" }));
  const r = await runLeanTrial({ ...base, rows: [row(1)] }, a.d);
  assert.equal(a.w.calls.length, 1);
  assert.equal(r.units.length, 0);
  assert.match(r.calls[0]!.error!, /authentication_error/);
  assert.ok(r.problems.some((p) => p.includes("1단계 답을 받지 못했다")));
  const b = world(() => { throw new Error("socket hang up"); });
  const rb = await runLeanTrial({ ...base, rows: [row(1)] }, b.d);
  assert.match(rb.calls[0]!.error!, /socket hang up/);
});

test("R12 — 잘린 답 · 거절 · JSON 아님은 답으로 쓰지 않는다 · 2단계가 실패한 단위는 문제를 남기고 다른 단위는 그대로 간다", async () => {
  const { d } = world((c) => {
    if (c.stage === "stage1") return reply({ units: [unit([1], { queries: ["a"] }), unit([2], { queries: ["b"] }), unit([3], { queries: ["c"] }), unit([4], { queries: ["d"] })] });
    if (c.prompt.includes("--- id=1")) return { ...reply({ items: [] }), stopReason: "max_tokens" };
    if (c.prompt.includes("--- id=2")) return { ...reply({ items: [] }), stopReason: "refusal" };
    if (c.prompt.includes("--- id=3")) return { ...reply({}), text: "죄송하지만 JSON 으로 답할 수 없습니다" };
    return reply({ items: [create("ok", [4])] });
  });
  const r = await runLeanTrial({ ...base, rows: [row(1), row(2), row(3), row(4)], escalateModel: null }, d);
  assert.deepEqual(r.units.map((u) => u.items.length), [0, 0, 0, 1]);
  for (const i of [0, 1, 2]) assert.ok(r.units[i]!.problems.some((p) => p.includes("2단계 답을 받지 못했다")));
  const errs = r.calls.filter((c) => c.stage === "stage2").map((c) => c.error ?? "");
  assert.ok(errs.some((e) => e.includes("max_tokens")) && errs.some((e) => e.includes("refusal")) && errs.some((e) => e.includes("JSON")));
});

test("R13 — 1단계가 빠뜨린 자료는 unassigned 와 문제에 남는다(판정된 것처럼 세지 않는다)", async () => {
  const { d } = world(() => reply({ units: [unit([1], { verdict: "skip", queries: [] })] }));
  const r = await runLeanTrial({ ...base, rows: [row(1), row(2), row(3)] }, d);
  assert.deepEqual(r.unassigned, [2, 3]);
  assert.ok(r.problems.some((p) => p.includes("2,3")));
});

test("R14 — 모델 · 추론 강도는 호출 인자로 바뀐다 · 구조화 출력 스키마와 시스템 문장이 실린다", async () => {
  const { w, d } = world((c) => c.stage === "stage1" ? reply({ units: [unit([1])] }) : reply({ items: [create("x-y", [1])] }));
  const r = await runLeanTrial({ ...base, rows: [row(1)], model: "claude-sonnet-5-5", escalateModel: "claude-opus-5-5", effort: "low" }, d);
  assert.deepEqual(w.calls.map((c) => [c.model, c.effort]), [["claude-sonnet-5-5", "low"], ["claude-sonnet-5-5", "low"]]);
  assert.equal(r.model, "claude-sonnet-5-5");
  assert.equal(r.escalate_model, "claude-opus-5-5");
  assert.equal((w.calls[0]!.schema.properties as Record<string, unknown>).units !== undefined, true);
  assert.equal((w.calls[1]!.schema.properties as Record<string, unknown>).items !== undefined, true);
  assert.ok(w.calls[0]!.system.includes("도구가 없다"));
  const def = world((c) => c.stage === "stage1" ? reply({ units: [unit([1], { verdict: "skip", queries: [] })] }) : reply({ items: [] }));
  await runLeanTrial({ ...base, rows: [row(1)] }, def.d);
  assert.equal(def.w.calls[0]!.effort, "high", "기본 추론 강도는 high(정성 시험과 같은 조건)");
});

test("R15 — 자료가 없으면 모델을 부르지 않는다", async () => {
  const { w, d } = world(() => reply({ units: [] }));
  const r = await runLeanTrial({ ...base, rows: [] }, d);
  assert.equal(w.calls.length, 0);
  assert.deepEqual(r.units, []);
  assert.deepEqual(r.problems, []);
});

test("R16 — 검색 · 지식 읽기 · 카테고리 조회가 실패하면 빈 값으로 이어 가되 그 사실이 problems 에 남는다(조용히 삼키지 않는다)", async () => {
  const { d } = world((c) => c.stage === "stage1" ? reply({ units: [unit([1], { queries: ["터짐", "됨"] })] }) : reply({ items: [create("fresh", [1])] }),
    { hits: { "됨": ["broken-doc", "live"] }, docs: { live: doc("live") } });
  const search = d.search, knowledge = d.knowledge;
  d.search = async (q) => { if (q === "터짐") throw new Error("search down"); return search(q); };
  d.knowledge = async (n) => { if (n === "broken-doc") throw new Error("read down"); return knowledge(n); };
  d.categories = async () => { throw new Error("cats down"); };
  const r = await runLeanTrial({ ...base, rows: [row(1)] }, d);
  const u = r.units[0]!;
  assert.deepEqual(u.candidates.map((c) => c.name), ["live"], "실패한 것만 빠지고 나머지는 그대로 간다");
  assert.ok(u.problems.some((p) => p.includes("검색 «터짐» 실패") && p.includes("search down")));
  assert.ok(r.problems.some((p) => p.includes("지식 'broken-doc' 읽기 실패")));
  assert.ok(r.problems.some((p) => p.includes("카테고리 목록 조회 실패")));
  assert.deepEqual(u.items[0]!.issues.map((i) => i.code), ["category_unknown"], "카테고리 목록이 비면 초안의 category 는 확인되지 않은 값이다");
});

