// 자동 소환 v2 결정모델 읽는 방식(#6183 · 2026-12-14)의 순수 규칙 시험 — 사양: 상태 글 · 질문 · 평균 · 눈금.
//  엣지 표(spec-decision.md) E5 · E6 · E7 · E11~E16 을 행마다 하나 이상으로 본다.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DECISION_MODELS, DECISION_QUESTIONS, DECISION_THRESHOLD, aggregateDecision, buildDecisionState, decisionQuestions, decisionToReaderScore, decisionYes,
} from "./recall-v2-decision.js";
import { READER_THRESHOLD, selectInjection } from "./recall-v2-logic.js";

const cand = (k: number, o: { title?: string; snippet?: string; summary?: string | null } = {}) =>
  ({ name: `k-${k}`, title: o.title ?? `제목${k}`, snippet: o.snippet ?? `본문${k}`, summary: o.summary === undefined ? `요약${k}` : o.summary });

// ── 상태 글 ──
test("E5 상태 — 직전 대화가 비면 «첫 요청» 표시 · 공백뿐이어도 같다", () => {
  for (const ctx of ["", "   \n "]) {
    const s = buildDecisionState(ctx, "요청", [cand(0)]);
    assert.match(s, /=== Recent conversation \(tail\) ===\n\(none — first request of the session\)\n/);
  }
});

test("E6 상태 — 대화는 뒤 2,000자 · 요청은 앞 1,200자 · 후보는 제목+절 450자와 Summary 150자", () => {
  const ctx = "앞".repeat(500) + "뒤".repeat(2000);
  const req = "가".repeat(1200) + "나".repeat(300);
  const s = buildDecisionState(ctx, req, [cand(0, { title: "T", snippet: "본".repeat(600), summary: "요".repeat(200) })]);
  assert.ok(s.includes("뒤".repeat(2000)) && !s.includes("앞"), "대화 끝부분 2,000자가 아니다");
  assert.ok(s.includes("가".repeat(1200)) && !s.includes("나"), "요청 앞 1,200자가 아니다");
  assert.ok(s.includes(`[0] T\n${"본".repeat(448)}\nSummary: ${"요".repeat(150)}\n`), "후보 블록 꼴이 실험과 다르다");
  assert.ok(!s.includes("본".repeat(449)), "후보 글이 450자를 넘었다");
});

test("E6 상태 — 요약이 없으면 Summary 줄이 없다 · 후보마다 [k] · 순서 그대로 · 실험과 같은 머리말", () => {
  const s = buildDecisionState("대화", "요청", [cand(0, { summary: null }), cand(1)]);
  assert.ok(s.startsWith("An AI agent is about to handle a user's new request. Decide which company-knowledge candidates to inject into its context now.\n\n"));
  assert.ok(s.includes("[0] 제목0\n본문0\n\n[1] 제목1\n본문1\nSummary: 요약1\n"), JSON.stringify(s.slice(-80)));
  assert.ok(!/\[0\][^[]*Summary/.test(s), "요약이 없는 후보에 Summary 줄이 생겼다");
});

// ── 질문 ──
test("E7 질문 — Microsoft 넷(t·n·c·p) · luna 셋(t·n·p) · 후보 15건이면 60 · 45 · 이름 c{k}_{q}", () => {
  const ms = DECISION_MODELS.find((m) => m.key === "microsoft")!, luna = DECISION_MODELS.find((m) => m.key === "luna")!;
  assert.equal(ms.slug, "microsoft/microsoft-decision-1.1");
  assert.equal(luna.slug, "openai/gpt-6-luna-decisions");
  const qm = decisionQuestions(15, ms.questions), ql = decisionQuestions(15, luna.questions);
  assert.equal(Object.keys(qm).length, 60);
  assert.equal(Object.keys(ql).length, 45);
  assert.ok(Object.keys(ql).every((n) => /^c\d+_[tnp]$/.test(n)), "luna 에 대화 질문이 섞였다");
  assert.ok("c14_c" in qm && "c0_t" in qm && !("c15_t" in qm));
});

test("E7 질문 — 후보 번호가 지시에 들어가고 noul · criteria(true · false)가 실린다", () => {
  const q = decisionQuestions(3, ["n"]);
  assert.equal(q.c2_n.type, "noul");
  assert.equal(q.c2_n.instructions, DECISION_QUESTIONS.n.instructions.replace("{k}", "2"));
  assert.ok(q.c2_n.instructions.includes("[2]") && !q.c2_n.instructions.includes("{k}"));
  assert.deepEqual(Object.keys(q.c2_n.criteria).sort(), ["false", "true"]);
  q.c2_n.criteria.true = "바꿈";
  assert.notEqual(DECISION_QUESTIONS.n.criteria.true, "바꿈", "질문 정의를 공유 참조로 내줬다");
});

// ── 평균 ──
test("E8 평균 — 두 모델의 받은 질문 전부를 후보마다 평균", () => {
  const ms = { c0_t: { type: "noul", noul: 1 }, c0_n: { noul: 0.5 }, c0_c: { noul: 0.5 }, c0_p: { noul: 0 }, c1_t: { noul: 0.2 } };
  const lu = { c0_t: { noul: 1 }, c0_n: { noul: 0.6 }, c0_p: { noul: 0.4 }, c1_t: { noul: 0.4 } };
  const p = aggregateDecision([ms, lu], 2)!;
  assert.ok(Math.abs(p[0] - 4 / 7) < 1e-12, String(p[0]));
  assert.ok(Math.abs(p[1] - 0.3) < 1e-12, String(p[1]));
});

test("E9 평균 — 한 모델이 실패(null)면 다른 쪽만으로", () => {
  const p = aggregateDecision([{ c0_t: { noul: 0.9 }, c0_n: { noul: 0.7 } }, null], 1)!;
  assert.ok(Math.abs(p[0] - 0.8) < 1e-12);
});

test("E10 평균 — 둘 다 없거나 읽을 답이 하나도 없으면 null(0점과 구분)", () => {
  assert.equal(aggregateDecision([null, undefined], 3), null);
  assert.equal(aggregateDecision([{ c0_t: { noul: "0.9" } }, { x: 1 }], 3), null);
});

test("E14 평균 — noul 이 없거나 숫자가 아닌 답은 그 질문만 빠진다 · 범위 밖은 0~1 로", () => {
  const p = aggregateDecision([{ c0_t: { noul: 0.8 }, c0_n: { type: "noul" }, c0_c: { noul: "1" }, c0_p: { noul: Number.NaN } }, { c0_t: { noul: 1.4 } }], 1)!;
  assert.ok(Math.abs(p[0] - 0.9) < 1e-12, String(p[0]));
  assert.equal(decisionYes({ noul: -0.2 }), 0);
  assert.equal(decisionYes(null), null);
});

test("E15 평균 — c1_ 과 c10_ 이 섞이지 않는다 · 후보 수 밖 · 모양이 다른 이름은 버린다", () => {
  const set: Record<string, unknown> = { c1_t: { noul: 1 }, c10_t: { noul: 0 }, c11_t: { noul: 1 }, c1t: { noul: 0 }, c1_tt: { noul: 0 }, "c-1_t": { noul: 0 } };
  const p = aggregateDecision([set], 11)!;
  assert.equal(p[1], 1);
  assert.equal(p[10], 0);
  assert.equal(p.length, 11);
});

test("E16 평균 — 질문이 하나도 안 온 후보는 0", () => {
  const p = aggregateDecision([{ c0_t: { noul: 0.7 } }], 3)!;
  assert.deepEqual(p.slice(1), [0, 0]);
});

// ── 눈금 ──
test("E11 눈금 — 경계 0.60 은 정확히 65(넣는다) · 이진 소수 오차가 있어도 넣는다", () => {
  assert.equal(DECISION_THRESHOLD, 0.6);
  assert.equal(decisionToReaderScore(0.6), 65);
  assert.equal(decisionToReaderScore((0.5 + 0.7) / 2), 65);
  assert.ok(decisionToReaderScore(0.6 - 1e-12) >= READER_THRESHOLD);
});

test("E12 눈금 — 경계 바로 아래는 64.5 미만(저장 때 반올림해도 64)", () => {
  const s = decisionToReaderScore(0.5999);
  assert.ok(s < 64.5 && s > 63.9, String(s));
  assert.equal(Math.round(decisionToReaderScore(0.59999999)), 64);
});

test("E13 눈금 — 1 → 100 · 0 → 0 · 범위 밖 · NaN 은 잘린다 · 커지는 쪽으로만 간다", () => {
  assert.equal(decisionToReaderScore(1), 100);
  assert.equal(decisionToReaderScore(0), 0);
  assert.equal(decisionToReaderScore(1.2), 100);
  assert.equal(decisionToReaderScore(-0.1), 0);
  assert.equal(decisionToReaderScore(Number.NaN), 0);
  const xs = Array.from({ length: 101 }, (_, i) => decisionToReaderScore(i / 100));
  assert.ok(xs.every((v, i) => i === 0 || v > xs[i - 1]), "단조 증가가 아니다");
});

test("눈금 → 고르기 — 0.60 이상만 · 최대 4건 · 같은 점수면 첫 단계 순서(읽는 모델 규칙 그대로)", () => {
  const cands = ["a", "b", "c", "d", "e", "f"];
  const scores = [0.59, 0.6, 0.9, 0.61, 0.95, 0.9].map((p) => decisionToReaderScore(p));
  assert.deepEqual(selectInjection(cands, scores).map((x) => x.item), ["e", "c", "f", "d"]);
});
