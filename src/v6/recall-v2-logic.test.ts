// 자동 소환 v2(#6183) 순수 로직 시험 — 사양(실험에서 고른 규칙)의 엣지 표를 행마다 하나씩 잠근다.
// 행 번호(E·F·P·R·S)는 작성 때의 엣지 표와 같다. 실험 파이썬 pieces() 와의 대조(E9)는 실제 요청이 필요해 여기 두지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import {
  GATE_CURVE_GAPS, IMMEDIATE_GAP, buildReaderPrompt, fuseStage1, headCp, immediateGateStats, parseReaderOutput, ranksOf, selectImmediate, selectInjection, splitPieces, tailCp,
} from "./recall-v2-logic.js";

const rep = (ch: string, n: number) => ch.repeat(n);

// ── 요청 나누기 ─────────────────────────────────────────────
test("E1 빈 요청은 조각이 없다", () => {
  assert.deepEqual(splitPieces(""), []);
});

test("E2 정확히 300자는 조각을 만들지 않는다(경계)", () => {
  assert.deepEqual(splitPieces(rep("가", 300)), []);
});

test("E3 301자 한 문단은 300 + 1 두 조각", () => {
  assert.deepEqual(splitPieces(rep("가", 301)), [rep("가", 300), "가"]);
});

test("E4 긴 문단은 300자씩 자르고 남은 것은 다음 짧은 문단과 잇는다", () => {
  assert.deepEqual(splitPieces(`${rep("가", 650)}\n나다`), [rep("가", 300), rep("가", 300), `${rep("가", 50)}\n나다`]);
});

test("E5 짧은 문단은 이어 붙이되 300자를 넘으면 새 조각 · 빈 줄과 공백 줄은 버린다", () => {
  const a = rep("가", 200), b = rep("나", 150), c = rep("다", 100);
  assert.deepEqual(splitPieces(`${a}\n\n  \n${b}\n${c}`), [a, `${b}\n${c}`]);
});

test("E5b 이어 붙일 때 두 문단 합이 정확히 300자면 붙인다(경계 — 실험 파이썬과 같다)", () => {
  const a = rep("가", 150), b = rep("나", 150), c = rep("다", 10);
  assert.deepEqual(splitPieces(`${a}\n${b}\n${c}`), [`${a}\n${b}`, c]);
});

test("E6 요청 앞 2,000자만 본다", () => {
  const p = splitPieces(rep("가", 5000));
  assert.equal(p.join("").length, 2000);
  assert.equal(p.length, 7);
});

test("E7 조각은 최대 8개", () => {
  const p = splitPieces(Array.from({ length: 40 }, () => rep("가", 100)).join("\n"));
  assert.equal(p.length, 8);
});

test("E8 이모지를 반으로 자르지 않는다(코드 포인트 기준)", () => {
  const p = splitPieces(rep("😀", 400));
  assert.equal(Array.from(p[0]).length, 300);
  assert.equal(p[0], rep("😀", 300));
  assert.equal(headCp("😀😀😀", 2), "😀😀");
  assert.equal(tailCp("가😀나", 2), "😀나");
});

// ── 첫 단계 합치기 ───────────────────────────────────────────
test("F1 조각 점수가 원문보다 높으면 그 문서의 벡터 점수는 조각 값", () => {
  const out = fuseStage1(new Map([["a", 0.5]]), [new Map([["a", 0.9]])], new Map());
  assert.equal(out[0].vec, 0.9);
});

test("F2·F3 한 채널에만 있는 문서는 다른 채널 몫이 0 · 최종 점수는 1/(60+벡터 순위) + 0.5/(60+BM25 순위)", () => {
  const out = fuseStage1(new Map([["a", 0.70], ["b", 0.60]]), [new Map([["b", 0.80], ["c", 0.65]])], new Map([["c", 12], ["d", 9]]));
  const by = Object.fromEntries(out.map((x) => [x.name, x]));
  assert.ok(Math.abs(by.b.score - 1 / 61) < 1e-12);               // 벡터 1위 · BM25 없음
  assert.ok(Math.abs(by.a.score - 1 / 62) < 1e-12);               // 벡터 2위 · BM25 없음
  assert.ok(Math.abs(by.c.score - (1 / 63 + 0.5 / 61)) < 1e-12);  // 벡터 3위 · BM25 1위
  assert.ok(Math.abs(by.d.score - 0.5 / 62) < 1e-12);             // 벡터 없음 · BM25 2위
  assert.equal(by.d.vec, null);
  assert.equal(by.a.bm25, null);
  assert.deepEqual(out.map((x) => x.name), ["c", "b", "a", "d"]);
});

test("F4 BM25 몫을 0으로 주면 벡터 순서 그대로", () => {
  assert.deepEqual(fuseStage1(new Map([["a", 0.7], ["b", 0.6]]), [], new Map([["b", 5]]), 0).map((x) => x.name), ["a", "b"]);
});

test("F5 조각도 BM25 도 없으면 원문 점수 순서 그대로", () => {
  assert.deepEqual(fuseStage1(new Map([["a", 0.2], ["b", 0.8], ["c", 0.5]]), [], new Map()).map((x) => x.name), ["b", "c", "a"]);
});

test("F6 같은 점수는 먼저 들어온 쪽이 1위", () => {
  assert.deepEqual([...ranksOf(new Map([["a", 0.5], ["b", 0.9], ["c", 0.5]])).entries()], [["b", 1], ["a", 2], ["c", 3]]);
});

// ── 읽는 모델 지시문 ────────────────────────────────────────
test("P1 직전 대화가 없으면 «(없음 — 세션의 첫 요청)» · 후보 수와 출력 형식을 적는다", () => {
  const p = buildReaderPrompt("  ", "릴리즈도 해라", [{ name: "x", title: "릴리스 런북", summary: "요약", snippet: "PR→태그→릴리스" }]);
  assert.ok(p.includes("=== 직전 대화의 끝부분 ===\n(없음 — 세션의 첫 요청)\n"));
  assert.ok(p.includes("지식 후보 1개다"));
  assert.ok(p.includes("--- i: 0\n릴리스 런북\nPR→태그→릴리스\n요약: 요약\n"));
  assert.ok(p.includes('출력은 JSON 배열 하나만: [{"i": 0, "p": 80}, ...]'));
});

test("P2 대화는 뒤 2,000자 · 요청은 앞 1,200자 · 후보 본문은 450자", () => {
  const p = buildReaderPrompt(`${rep("가", 2500)}끝`, rep("나", 1300), [{ name: "x", title: "t", snippet: rep("다", 600) }]);
  assert.ok(p.includes(`\n${rep("가", 1999)}끝\n`));
  assert.ok(!p.includes(rep("가", 2000)));
  assert.ok(p.includes(`\n${rep("나", 1200)}\n`));
  assert.ok(!p.includes(rep("나", 1201)));
  assert.ok(p.includes(`--- i: 0\nt\n${rep("다", 448)}\n요약: `));
});

test("P3 요약 · 절이 비어도 틀은 그대로", () => {
  const p = buildReaderPrompt("앞", "요청", [{ name: "x", title: "제목", summary: null, snippet: null }]);
  assert.ok(p.includes("--- i: 0\n제목\n\n요약: \n"));
});

// ── 읽는 모델 답 해석 ───────────────────────────────────────
test("R1 앞에 설명 글이 있어도 배열을 읽고, 후보 순서대로 점수 · 없는 칸은 0", () => {
  assert.deepEqual(parseReaderOutput('살펴보면...\n[{"i": 0, "p": 80}, {"i": 2, "p": 30}]', 3), [80, 0, 30]);
});

test("R1b 앞에 괄호 글(«[참고]»)이 있어도 그다음 배열을 읽는다", () => {
  assert.deepEqual(parseReaderOutput('[참고] 후보가 많다.\n[{"i": 1, "p": 70}]', 2), [0, 70]);
});

test("R2 범위 밖 번호 · 숫자 아닌 점수는 버리고, 점수는 0~100 으로 자른다", () => {
  assert.deepEqual(parseReaderOutput('[{"i": 0, "p": 120}, {"i": 5, "p": 90}, {"i": 1, "p": "x"}, {"i": 2, "p": -3}]', 3), [100, 0, 0]);
});

test("R3 배열이 없거나 · 깨졌거나 · 비었거나 · 쓸 항목이 없으면 null(0점과 구분)", () => {
  assert.equal(parseReaderOutput("모르겠습니다", 3), null);
  assert.equal(parseReaderOutput("[{i:0}", 3), null);
  assert.equal(parseReaderOutput("[]", 3), null);
  assert.equal(parseReaderOutput('[{"i": 9, "p": 50}]', 3), null);
});

// ── 고르기 ─────────────────────────────────────────────────
test("S1·S2 정확히 65점은 들어가고 64점은 빠진다(경계)", () => {
  assert.deepEqual(selectInjection(["a", "b"], [65, 64]).map((x) => x.item), ["a"]);
});

test("S3 65점 이상이 5건이어도 최대 4건 · 점수 높은 순", () => {
  assert.deepEqual(selectInjection(["a", "b", "c", "d", "e"], [70, 90, 66, 99, 80]).map((x) => x.item), ["d", "b", "e", "a"]);
});

test("S4 같은 점수면 첫 단계 순서가 앞", () => {
  assert.deepEqual(selectInjection(["a", "b", "c"], [80, 90, 90]).map((x) => x.item), ["b", "c", "a"]);
});

test("S5 점수 배열이 짧거나 비면 없는 칸은 0점이라 빠진다", () => {
  assert.deepEqual(selectInjection(["a", "b", "c"], [90]).map((x) => x.item), ["a"]);
  assert.deepEqual(selectInjection(["a"], []), []);
});

// ── 즉시 넣기 문턱(I 행 · 2026-12-14) — 앞 2건 중 후보 중앙값보다 0.04 이상 튀는 것만 ─────────────
const C = (name: string, vec: number | null) => ({ name, vec });
const names = (xs: { name: string }[]) => xs.map((x) => x.name);
//  13건이 0.5 로 고른 바탕 — 중앙값 0.5
const flat = (n = 13) => Array.from({ length: n }, (_, k) => C(`f${k}`, 0.5));

test("I1 앞 둘 다 중앙값 + 0.04 이상이면 둘 다 · 첫 단계 순서 그대로", () => {
  assert.deepEqual(names(selectImmediate([C("b", 0.6), C("a", 0.7), ...flat()])), ["b", "a"]);
});

test("I2 첫째만 튀면 첫째만", () => {
  assert.deepEqual(names(selectImmediate([C("a", 0.7), C("b", 0.52), ...flat()])), ["a"]);
});

test("I3 점수가 고르면(아무것도 안 튀면) 즉시 넣지 않는다", () => {
  assert.deepEqual(selectImmediate([C("a", 0.51), C("b", 0.5), ...flat()]), []);
});

test("I4 벡터 점수가 없는 후보(낱말로만)는 넣지 않는다 · 튀는 둘째는 넣는다", () => {
  assert.deepEqual(names(selectImmediate([C("lex", null), C("b", 0.7), ...flat()])), ["b"]);
});

test("I5 앞 2건만 본다 — 셋째가 가장 높아도 넣지 않는다", () => {
  assert.deepEqual(names(selectImmediate([C("a", 0.5), C("b", 0.5), C("c", 0.9), ...flat()])), []);
});

test("I0 기본 문턱은 0.025 — 재현율까지 본 곡선의 F1 최대(gate_curve.py)", () => {
  assert.equal(IMMEDIATE_GAP, 0.025);
  assert.deepEqual(names(selectImmediate([C("a", 0.53), C("b", 0.52), ...flat()])), ["a"]);   // +0.03 은 넣고 +0.02 는 뺀다
});

test("I6 정확히 중앙값 + 문턱은 넣는다(경계 · 이상) — 부동소수 계산으로 살짝 모자라게 나와도", () => {
  //  0.75 − 0.5 = 0.25 는 정확히 표현된다 — «초과» 가 아니라 «이상» 이어야 들어간다.
  assert.deepEqual(names(selectImmediate([C("a", 0.75), C("b", 0.5), ...flat()], 2, 0.25)), ["a"]);
  //  0.29 − 0.25 는 0.03999… 로 계산된다 — 문턱 0.04 의 경계로 보고 넣는다.
  const quarter = Array.from({ length: 13 }, (_, k) => C(`q${k}`, 0.25));
  assert.deepEqual(names(selectImmediate([C("a", 0.29), C("b", 0.25), ...quarter], 2, 0.04)), ["a"]);
});

test("I7 문턱에서 0.001 모자라면 뺀다", () => {
  assert.deepEqual(selectImmediate([C("a", 0.5 + 0.039), C("b", 0.5), ...flat()], 2, 0.04), []);
});

test("I8 후보가 짝수 개면 중앙값은 가운데 둘의 평균", () => {
  //  정렬 0.10 · 0.20 · 0.30 · 0.40 · 0.41 · 0.45 → 중앙값 (0.30 + 0.40) / 2 = 0.35 → 0.41 은 +0.06 이라 넣는다(위쪽 값 0.40 을 쓰면 빠진다).
  assert.deepEqual(names(selectImmediate([C("a", 0.41), C("b", 0.1), C("c", 0.2), C("d", 0.3), C("e", 0.4), C("f", 0.45)], 2, 0.04)), ["a"]);
  //  정렬 0.10 · 0.20 · 0.30 · 0.36 · 0.40 · 0.45 → 중앙값 0.33 → 0.36 은 +0.03 이라 뺀다(아래쪽 값 0.30 을 쓰면 들어간다).
  assert.deepEqual(selectImmediate([C("a", 0.36), C("b", 0.1), C("c", 0.2), C("d", 0.3), C("e", 0.4), C("f", 0.45)], 2, 0.04), []);
});

test("I9 후보가 없으면 빈 목록", () => {
  assert.deepEqual(selectImmediate([]), []);
});

test("I10 벡터 점수가 하나도 없으면 빈 목록", () => {
  assert.deepEqual(selectImmediate([C("a", null), C("b", null)]), []);
});

test("I11 벡터 점수가 하나뿐이면(자기가 중앙값) 넣지 않는다", () => {
  assert.deepEqual(selectImmediate([C("a", 0.9), C("b", null)]), []);
});

test("I12 k = 1 이면 첫째만 본다", () => {
  assert.deepEqual(names(selectImmediate([C("a", 0.7), C("b", 0.8), ...flat()], 1)), ["a"]);
});

// ── 즉시 넣기 통계(S 행 · 2026-12-14) — 통과율 · 읽는 모델 동의율 · 문턱 곡선 ─────────────────────────
type Row = Parameters<typeof immediateGateStats>[0][number];
//  후보: a(0.8) · b(0.6) · 나머지 13건 0.5 → 중앙값 0.5. a 는 +0.3, b 는 +0.1 — 어떤 곡선 문턱(≤0.05)도 둘 다 넘는다.
const cands = () => [C("a", 0.8), C("b", 0.6), ...flat()];
const scores = (sa: number, sb: number) => [sa, sb, ...Array(13).fill(10)];
const row = (o: Partial<Row>): Row => ({ mode: "on", cands: cands(), scores: scores(90, 30), immediate: ["a"], reader_ok: true, ...o });
const point = (st: ReturnType<typeof immediateGateStats>, gap: number) => st.curve.find((p) => p.gap === gap)!;

test("S1 줄이 없으면 요청 0 · 비율 null · 곡선 건수 0", () => {
  const st = immediateGateStats([]);
  assert.deepEqual(st.immediate, { requests: 0, passed: 0, pass_rate: null, items_avg: null, reader_agree: null });
  assert.equal(st.curve_requests, 0);
  assert.deepEqual(st.curve.map((p) => p.gap), [...GATE_CURVE_GAPS]);
  assert.ok(st.curve.every((p) => p.items_per_request === 0 && p.reader_agree === null && p.reader_recall === null));
});

test("S2 그림자 줄은 즉시 넣기 통계에 안 세고 곡선에는 센다", () => {
  const st = immediateGateStats([row({ mode: "shadow", immediate: null })]);
  assert.equal(st.immediate.requests, 0);
  assert.equal(st.curve_requests, 1);
  assert.equal(point(st, 0.025).items_per_request, 2);
});

test("S3 후보가 없는 줄(첫 단계 실패 · 늦음)은 어디에도 안 센다", () => {
  const st = immediateGateStats([row({ cands: null, immediate: null }), row({ cands: [], immediate: null })]);
  assert.equal(st.immediate.requests, 0);
  assert.equal(st.curve_requests, 0);
});

test("S4 읽는 모델이 실패한 줄은 통과율엔 세고 동의율 · 곡선엔 안 센다(점수가 남아 있어도)", () => {
  const st = immediateGateStats([row({ reader_ok: false, scores: null }), row({ immediate: [] }), row({ reader_ok: false })]);
  assert.deepEqual([st.immediate.requests, st.immediate.passed, st.immediate.pass_rate, st.immediate.items_avg], [3, 2, 0.667, 0.67]);
  assert.equal(st.immediate.reader_agree, null);   // 즉시 넣은 줄(첫째 · 셋째)은 읽는 모델이 실패했다
  assert.equal(st.curve_requests, 1);              // 셋째는 점수가 남아 있어도 읽는 모델 실패라 곡선에서 뺀다
});

test("S5 즉시 넣은 이름은 후보 순서로 점수를 찾고 · 후보에 없는 이름은 무시한다", () => {
  const st = immediateGateStats([row({ immediate: ["a", "b", "없는-이름"] })]);
  assert.equal(st.immediate.items_avg, 3);
  assert.equal(st.immediate.reader_agree, 0.5);   // a 90 동의 · b 30 비동의 · 없는 이름은 안 센다
});

test("S6 읽는 모델 점수가 정확히 65 면 동의로 센다(이상)", () => {
  assert.equal(immediateGateStats([row({ scores: scores(65, 64), immediate: ["a", "b"] })]).immediate.reader_agree, 0.5);
});

test("S7 앞 2건 중 낱말로만 들어온 후보(벡터 없음)도 읽는 모델이 골랐으면 재현율 분모에 든다", () => {
  const st = immediateGateStats([row({ cands: [C("lex", null), C("b", 0.6), ...flat()], scores: scores(90, 90) })]);
  const p = point(st, 0.025);
  assert.equal(p.items_per_request, 1);   // b 만 넘는다
  assert.equal(p.reader_agree, 1);
  assert.equal(p.reader_recall, 0.5);     // 읽는 모델이 고른 앞 2건(lex · b) 중 b 만 즉시
});

test("S8 아무것도 안 넘는 문턱 — 건수 0 · 동의율 null · 재현율 0", () => {
  //  후보가 고르면(전부 0.5) 문턱 0 은 넘고(중앙값 이상) 0.01 부터는 아무것도 못 넘는다.
  const st = immediateGateStats([row({ cands: [C("a", 0.5), C("b", 0.5), ...flat()], scores: scores(90, 30) })]);
  assert.equal(point(st, 0).items_per_request, 2);
  const p = point(st, 0.01);
  assert.deepEqual([p.items_per_request, p.reader_agree, p.reader_recall], [0, null, 0]);
});


// ── E26(#6183 결정모델 · 2026-12-14) — 요청 시점에 결정모델이 고른 것을 넣은 줄은 즉시 넣기 문턱을 거치지 않았다 ──
test("E26 요청 시점 전달(prompt) 줄은 즉시 넣기 모양에서 빠진다 · 곡선에는 센다", () => {
  const normal = row({ immediate: ["a"] });
  const prompt = row({ immediate: null, delivered_via: "prompt" });
  const st = immediateGateStats([normal, prompt]);
  assert.equal(st.immediate.requests, 1, "prompt 줄이 즉시 넣기 요청으로 셌다");
  assert.equal(st.immediate.pass_rate, 1);
  assert.equal(st.curve_requests, 2, "곡선에서도 빠졌다");
  const toolRow = row({ immediate: null, delivered_via: "tool" });
  assert.equal(immediateGateStats([normal, toolRow]).immediate.requests, 2, "나중 전달 줄까지 뺐다");
});
