// #6126 가벼운 증류의 두 단계 프롬프트 — 순수(prompt.ts). 행 번호(P)는 사양 엣지 표의 행이다.
import { coreModule } from "../../core.test.js";
import test from "node:test";
import assert from "node:assert/strict";
import { buildDistillerPrompt, DIGEST_PER_SOURCE, type DistillerRow } from "../distiller.js";
import {
  CANDIDATE_BRIEF_CHARS, CANDIDATE_FULL_CHARS, UNIT_SOURCE_CHARS, buildStage1Prompt, buildStage2Prompt, candidateBody, leanDigest, unitSourceBlocks, type LeanCandidate,
} from "./prompt.js";
const { resolveWritingFormat } = await coreModule<typeof import("../../../../../../src/org/policies/writing-format.js")>("org/policies/writing-format.js");

const mk = (o: Partial<DistillerRow> = {}): DistillerRow => ({
  id: 1, key: "lane", label: "시험 레인", enabled: true, priority: 0, match_kinds: null, match_system: null,
  include_channels: null, exclude_channels: null, include_authors: null, exclude_authors: null, exclude_bots: false, min_chars: 0, lookback_days: null,
  criteria_md: "레인 기준 문장 — knowledge_similar 로 확인한다", format_md: "레인 형식 문장", target_category: null, default_type: null, name_prefix: null, thread_aware: true,
  prefilter_level: 0, prefilter_rules: null, prompt_sections: null, batch_size: 3, batch_max_msgs: 20, mode: "headless", session_ref: null,
  harness: null, model: null, effort: null, requester: null, last_run_at: null, last_status: null, last_summary: null, note: null, updated_at: null, ...o,
} as DistillerRow);
const row = (id: number, o: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, title: `자료 ${id}`, body_md: `자료 ${id} 본문`, when: "2026-12-11 14:00 (Asia/Seoul)", visibility: "open",
  fields: { author_name: "원준", container_name: "제품", thread_ts: "111.1" }, ...o,
});
const POLICY = "허용선 문장 — drop>confirm>auto";
const base = { distiller: mk(), policySummary: POLICY };
const cand = (name: string, o: Partial<LeanCandidate> = {}): LeanCandidate => ({ name, title: `${name} 제목`, type: "decision", category: "gtm", visibility: "open", body: `${name} 본문`, pinned: false, ...o });

test("P1 — 1단계: 헤드리스 판과 같은 재료(도입 · 자료 머리줄 · 기준 · 형식 · 스레드 묶기 · 허용선)를 싣는다", () => {
  const p = buildStage1Prompt({ ...base, rows: [row(1), row(2)] });
  const head = buildDistillerPrompt({ distiller: mk(), rows: [row(1), row(2)], policySummary: POLICY });
  assert.ok(p.includes("'시험 레인' 증류기 배치야"), "도입");
  assert.ok(p.includes("--- id=1 · 자료 1 · 2026-12-11 14:00 (Asia/Seoul) · @원준 · #제품 · thread=111.1"), "자료 머리줄은 헤드리스 판과 글자까지 같다");
  assert.ok(head.includes("--- id=1 · 자료 1 · 2026-12-11 14:00 (Asia/Seoul) · @원준 · #제품 · thread=111.1"));
  for (const s of ["[무엇을 지식화하나 — 이 증류기의 기준]", "레인 기준 문장", "[결과 문서를 어떤 형식으로]", "레인 형식 문장", "[스레드는 한 덩어리로]", POLICY]) {
    assert.ok(p.includes(s), `1단계에 «${s}» 가 있어야 한다`);
    assert.ok(head.includes(s), `헤드리스 판에도 «${s}» 가 있다(같은 조각)`);
  }
  assert.ok(p.includes("대상 자료 id") && p.includes(": 1,2."));
});

test("P2 — 1단계: 도구를 부르라는 절차는 없고 «서버가 대신 한다» 머리말이 맨 앞에 선다", () => {
  const p = buildStage1Prompt({ ...base, rows: [row(1)] });
  assert.ok(p.startsWith("[이 실행의 방식]"));
  assert.ok(p.indexOf("서버가 대신 한다") < p.indexOf("레인 기준 문장"), "레인 글의 도구 이름보다 머리말이 먼저다");
  for (const s of ["source_get 은 id=", "source_undistilled 를 부르지 마", "knowledge_save 로 저장한다", "배치의 증류(active/pending)/skip 카운트를 요약"]) {
    assert.ok(!p.includes(s), `헤드리스 판의 도구 절차 «${s}» 는 싣지 않는다`);
  }
  assert.ok(p.includes("[1단계 절차 — 판정만 한다"));
});

test("P3 — 두 단계 모두: 캡처 규칙의 범위 · 사람 정보의 범위 · 같은 스레드 답글은 후속", () => {
  const s1 = buildStage1Prompt({ ...base, rows: [row(1)] });
  const s2 = buildStage2Prompt({ ...base, rows: [row(1)], candidates: [], categories: [] });
  for (const p of [s1, s2]) {
    assert.ok(p.includes("사람이 올린 그림의 파일명이 지적 · 요청 · 결정을 문장으로 말하면 그 문장이 곧 자료 내용이다"));
    assert.ok(p.includes("«AI 세션이 만든 파일» 이 붙은 그림"));
    assert.ok(p.includes("이름 · 소속 · 직함 · 맡은 일까지가 조직 사실이다"));
    assert.ok(p.includes("나이 · 외모 · 연락처 · 사생활만 옮기지 않는다"));
    assert.ok(p.includes("이번 답글은 그 주제의 후속이다"));
  }
});

test("P4 — 1단계: 확신 없으면 skip 으로 기울이지 말고 confident=false · need_view · 검색어 · 갱신 대상 지목", () => {
  const p = buildStage1Prompt({ ...base, rows: [row(1)], threadKnowledge: [{ name: "thread-kn", title: "스레드 지식", lifecycle: "active" }] });
  assert.ok(p.includes("confident 만 false 로 둔다"));
  assert.ok(p.includes("need_view"));
  assert.ok(p.includes("queries 에 기존 지식을 찾을 검색어 2~4개"));
  assert.ok(p.includes("· thread-kn — 스레드 지식"));
  assert.ok(p.includes("update_target 에 그 name 을 쓴다"));
  assert.ok(!buildStage1Prompt({ ...base, rows: [row(1)] }).includes("[이 스레드의 자료가 이미 지식에 연결돼 있다"), "스레드 지식이 없으면 그 절은 없다");
});

test("P5 — 1단계 자료 요약: 긴 본문은 앞만 싣고 «2단계에서 전문» 이라 말한다(source_get 을 권하지 않는다)", () => {
  const d = leanDigest([row(1, { body_md: "가".repeat(DIGEST_PER_SOURCE + 50) }), row(2)]);
  assert.ok(d.includes("가".repeat(DIGEST_PER_SOURCE)) && !d.includes("가".repeat(DIGEST_PER_SOURCE + 1)));
  assert.ok(d.includes("전문은 2단계에서 주어진다"));
  assert.ok(d.includes("본문이 길어 자른 자료: 1"));
  assert.ok(!d.includes("source_get"));
});

test("P6 — 1단계 자료 요약: 상한으로 못 실은 자료는 id 를 대고 write 로 두라고 말한다(조용히 빠지지 않는다)", () => {
  const big = "나".repeat(DIGEST_PER_SOURCE);   // 한글 3바이트 × 4,000 = 12KB — 6건이면 64KB 를 넘는다
  const d = leanDigest([1, 2, 3, 4, 5, 6, 7].map((id) => row(id, { body_md: big })));
  assert.ok(/못 실은 자료: [\d,]*7/.test(d), "마지막 자료가 못 실린 목록에 있다");
  assert.ok(!d.includes("--- id=7"));
});

test("P7 — 2단계: 후보는 고정 + 상위 3건이 길게(1.5만 자), 나머지는 짧게(3,000자) · 자른 사실을 적는다", () => {
  const long = "큐".repeat(CANDIDATE_FULL_CHARS + 500);   // 안내 문장에 없는 글자로 센다
  const cands = [cand("pin", { pinned: true, body: long }), cand("c1", { body: long }), cand("c2", { body: long }), cand("c3", { body: long }), cand("c4", { body: long })];
  const p = buildStage2Prompt({ ...base, rows: [row(1)], candidates: cands, categories: [] });
  const part = (name: string): string => { const i = p.indexOf(`### ${name}\n`); const j = p.indexOf("\n### ", i + 1); return p.slice(i, j < 0 ? p.indexOf("[2단계 절차", i) : j); };
  const count = (s: string): number => (s.match(/큐/g) ?? []).length;
  for (const n of ["pin", "c1", "c2", "c3"]) assert.equal(count(part(n)), CANDIDATE_FULL_CHARS, `${n} 은 길게`);
  assert.equal(count(part("c4")), CANDIDATE_BRIEF_CHARS, "넷째 검색 후보부터는 짧게");
  assert.ok(part("c4").includes(`전체 ${long.length}자 중 앞 ${CANDIDATE_BRIEF_CHARS}자만 보인다`));
  assert.ok(part("pin").includes("이 스레드에 이미 연결된 지식 또는 1단계가 지목한 갱신 대상"));
  assert.ok(part("c1").includes("검색 후보"));
  assert.equal(candidateBody("짧다", false), "짧다", "안 잘랐으면 안내도 없다");
});

test("P8 — 2단계: 후보가 없으면 «후보 없음» · 카테고리는 key · 이름 · 정의 150자", () => {
  const p = buildStage2Prompt({ ...base, rows: [row(1)], candidates: [], categories: [{ key: "gtm", name: "GTM", definition: "정\n의 ".repeat(100) }] });
  assert.ok(p.includes("(후보 없음)"));
  const line = p.split("\n").find((l) => l.startsWith("- `gtm` GTM — "))!;
  assert.ok(line, "카테고리 한 줄");
  assert.equal(line.length, "- `gtm` GTM — ".length + 150);
  assert.ok(!buildStage2Prompt({ ...base, rows: [row(1)], candidates: [], categories: [] }).includes("[카테고리 목록"), "목록이 비면 절을 싣지 않는다");
});

test("P9 — 2단계: 여러 건 · 안 맞는 나머지는 새 지식으로 · 갱신 전 본문 전체 확인 · 후보에 있는 이름만", () => {
  const p = buildStage2Prompt({ ...base, rows: [row(1), row(2)], candidates: [cand("c1")], categories: [] });
  assert.ok(p.includes("버리지 말고 새 지식(create)으로 따로 쓴다"));
  assert.ok(p.includes("items 에 필요한 만큼 넣는다"));
  assert.ok(p.includes("본문 **전체**에 같은 내용이 이미 있는지 확인한다"));
  assert.ok(p.includes("갱신 대상(target_name)은 위 후보 목록에 있는 이름만 쓴다"));
  assert.ok(p.includes("이 단위의 자료: 1,2"));
  assert.ok(p.includes(POLICY), "허용선 정책은 2단계에도 실린다(lifecycle 을 정하는 자리)");
  assert.ok(!p.includes("[스레드는 한 덩어리로]"), "단위는 이미 묶였다 — 스레드 묶기 조각은 1단계 몫");
});

test("P10 — 2단계 자료: HTML 은 글만 뽑아 싣고(파일 이름으로 판정) · 합계 상한을 넘으면 줄이고 그 사실을 적는다", () => {
  const html = `<html><head><style>${"x".repeat(80_000)}</style></head><body><p>장표의 글</p></body></html>`;
  const b = unitSourceBlocks([row(1, { title: "장표.html", body_md: html }), row(2, { body_md: "라".repeat(UNIT_SOURCE_CHARS + 10) }), row(3, { body_md: "마".repeat(5_000) })]);
  assert.ok(b.includes("장표의 글") && !b.includes("xxxx"), "스타일이 자료 상한을 먹지 않는다");
  assert.ok(b.includes("--- id=1 · 장표.html"));
  assert.ok(/전체 60010자 중 앞 \d+자/.test(b), "둘째 자료는 줄였다고 적는다");
  assert.equal((b.match(/마/g) ?? []).length, 2_000, "상한을 다 써도 자료마다 최소 2,000자는 싣는다");
});

test("P11 — 잠금: 서버가 거절하는 조직에서만 «잠김» 문장을 싣는다 · 조직 서술 형식은 켜진 조직에서만 두 단계에 싣는다", () => {
  const on = buildStage2Prompt({ ...base, rows: [row(1)], candidates: [], categories: [] });
  const off = buildStage2Prompt({ ...base, lockEnforced: false, rows: [row(1)], candidates: [], categories: [] });
  assert.ok(on.includes("«잠김» 이 붙은 자료는") && !off.includes("«잠김» 이 붙은 자료는"));
  const fmtOn = resolveWritingFormat({ enabled: true });
  const HEADER = "[조직 서술 형식 — 레인 형식보다 우선]";
  assert.ok(buildStage1Prompt({ ...base, writingFormat: fmtOn, rows: [row(1)] }).includes(HEADER));
  assert.ok(buildStage2Prompt({ ...base, writingFormat: fmtOn, rows: [row(1)], candidates: [], categories: [] }).includes(HEADER));
  assert.ok(!buildStage1Prompt({ ...base, writingFormat: resolveWritingFormat({}), rows: [row(1)] }).includes(HEADER));
  assert.ok(!on.includes(HEADER));
});

test("P12 — 레인이 조각을 덮어썼으면 그 글이 나간다(헤드리스 판과 같은 해석)", () => {
  const d = mk({ prompt_sections: { criteria: "덮어쓴 기준", thread: "" } as unknown as DistillerRow["prompt_sections"] });
  const p = buildStage1Prompt({ distiller: d, policySummary: POLICY, rows: [row(1)] });
  assert.ok(p.includes("덮어쓴 기준") && !p.includes("레인 기준 문장"));
  assert.ok(!p.includes("[스레드는 한 덩어리로]"), "빈 문자열로 덮으면 그 조각을 뺀다");
});
