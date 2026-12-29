// 자동 소환 v2 세 방식 나란히 기록(#6183 · 2026-12-14) — 사양: spec-arms.md 엣지 표 1 · 14 · 15 · 16.
//  품질 통계는 순수 함수라 손으로 센 값과 맞춘다(구현을 다시 쓰지 않는다 — 기대값은 아래 주석의 손계산).
import test from "node:test";
import assert from "node:assert/strict";
import { PRICE_PER_M, type QualityRow, armQualityStats, usageCost } from "./recall-v2-logic.js";
import { defaultRecallV2Config, parseRecallV2Config, validRate } from "./recall-v2-config.js";

const MANAGED = { LIVELY_TENANT_HEADER_SECRET: "s" } as NodeJS.ProcessEnv;

test("1 비율 — 매니지드 기본 0.1 · 0.02 · 셀프호스트 0 · 0 · 저장 1.0 은 그대로 · 범위 밖 · 글자는 기본값", () => {
  assert.equal(defaultRecallV2Config(MANAGED).compare_rate, 0.1);
  assert.equal(defaultRecallV2Config(MANAGED).judge_rate, 0.02);
  assert.equal(defaultRecallV2Config({}).compare_rate, 0);
  assert.equal(defaultRecallV2Config({}).judge_rate, 0);
  const base = defaultRecallV2Config(MANAGED);
  assert.equal(parseRecallV2Config({ compare_rate: 1, judge_rate: 0 }, base).compare_rate, 1);
  assert.equal(parseRecallV2Config({ compare_rate: 1, judge_rate: 0 }, base).judge_rate, 0, "0 은 끔이지 «없음» 이 아니다");
  for (const bad of [1.5, -0.1, "0.5", NaN, null]) {
    assert.equal(parseRecallV2Config({ compare_rate: bad }, base).compare_rate, 0.1, `compare_rate=${String(bad)}`);
    assert.equal(validRate(bad), false);
  }
  assert.equal(validRate(0), true);
  assert.equal(validRate(1), true);
});

// 손계산용 줄 셋.
//  줄 A: 판정 {k1:90, k2:65, k3:64, k4:10}. 쓸모 = {k1, k2}(65 는 쓸모 · 64 는 아님).
//   v1 고름 [k1, k3, x9(판정 안 됨)] → 판정된 고름 2(k1 · k3) · 맞음 1(k1).
//   decision 고름 [k1, k2] → 판정된 고름 2 · 맞음 2.
//   haiku 고름 [k2] → 판정된 고름 1 · 맞음 1.
//  줄 B: 판정 {k5:80, k6:70, k7:20}. 쓸모 = {k5, k6}.
//   v1 고름 [k7] → 판정된 고름 1 · 맞음 0.
//   decision 고름 [k5] → 판정된 고름 1 · 맞음 1.
//   haiku 없음(이 줄은 haiku 분모 밖).
//  줄 C: 판정 없음. decision 실패(성공률에만) · v1 고름 [k8].
const rows: QualityRow[] = [
  { arms: {
      v1: { role: "baseline", status: "ok", picked: ["k1", "k3", "x9"], ms: 300 },
      decision: { role: "primary", status: "ok", picked: ["k1", "k2"], ms: 700, usage: { input_tokens: 1000, output_tokens: 0, cost_usd: 0.002 } },
      haiku: { role: "compare", status: "ok", picked: ["k2"], ms: 4000, usage: { input_tokens: 8000, output_tokens: 1000 } },
    },
    judge: { status: "ok", scores: { k1: 90, k2: 65, k3: 64, k4: 10 }, usage: { input_tokens: 10_000, output_tokens: 500 } } },
  { arms: {
      v1: { role: "baseline", status: "ok", picked: ["k7"], ms: 500 },
      decision: { role: "primary", status: "ok", picked: ["k5"], ms: 900, usage: { cost_usd: 0.001 } },
    },
    judge: { status: "ok", scores: { k5: 80, k6: 70, k7: 20 } } },
  { arms: {
      v1: { role: "baseline", status: "ok", picked: ["k8"], ms: 400 },
      decision: { role: "primary", status: "failed", picked: [], ms: 3000, usage: null },
    },
    judge: null },
];

test("14 정밀도 · 재현율 · 놓침률 — 손계산과 같다 · 65 는 쓸모 · 64 는 아님", () => {
  const q = armQualityStats(rows);
  //  decision: 판정 줄 A · B. 맞음 2+1=3 / 판정된 고름 2+1=3 → 정밀 1. 쓸모 2+2=4 → 재현 3/4.
  assert.equal(q.arms.decision.precision, 1);
  assert.equal(q.arms.decision.recall, 0.75);
  assert.equal(q.arms.decision.miss_rate, 0.25);
  assert.equal(q.arms.decision.irrelevant_rate, 0);
  //  v1: 맞음 1+0=1 / 판정된 고름 2+1=3 → 정밀 0.333. 쓸모 2+2=4 → 재현 0.25.
  assert.equal(q.arms.v1.precision, 0.333);
  assert.equal(q.arms.v1.recall, 0.25);
  //  haiku: 줄 A 만. 맞음 1 / 판정된 고름 1 → 정밀 1. 쓸모 2 → 재현 0.5(k2 하나 — 65 경계가 쓸모로 셌다).
  assert.equal(q.arms.haiku.precision, 1);
  assert.equal(q.arms.haiku.recall, 0.5);
  assert.equal(q.judged_rows, 2);
});

test("15 그 방식이 없는 줄은 분모 밖 · 실패는 성공률에만", () => {
  const q = armQualityStats(rows);
  assert.equal(q.arms.haiku.rows, 1, "haiku 는 줄 A 하나뿐");
  assert.equal(q.arms.haiku.judged, 1);
  assert.equal(q.arms.decision.rows, 3);
  assert.equal(q.arms.decision.ok, 2);
  assert.equal(q.arms.decision.ok_rate, 0.667);
  assert.equal(q.arms.decision.judged, 2, "실패한 줄 C 는 품질 분모 밖");
  assert.equal(q.arms.decision.picked_avg, 1.5, "성공한 줄의 평균 고른 수 (2+1)/2");
  assert.equal(q.arms.decision.ms_p50, 700, "시간도 성공한 줄만 — 실패 3000ms 는 안 셈");
  //  자카드 — v1 ∩ decision: 줄 A {k1}/{k1,k2,k3,x9}=0.25 · 줄 B {}/{k5,k7}=0 · 줄 C 는 decision 실패라 빠짐 → 평균 0.125.
  assert.deepEqual(q.agreement.v1_decision, { rows: 2, jaccard: 0.125 });
  assert.deepEqual(q.agreement.haiku_decision, { rows: 1, jaccard: 0.5 });
  //  둘 다 아무것도 안 골랐으면 같은 답(자카드 1).
  assert.equal(armQualityStats([{ arms: { v1: { status: "ok", picked: [] }, decision: { status: "ok", picked: [] } }, judge: null }]).agreement.v1_decision.jaccard, 1);
  //  빈 입력.
  const empty = armQualityStats([]);
  assert.equal(empty.arms.v1.rows, 0);
  assert.equal(empty.arms.v1.precision, null);
  assert.equal(empty.agreement.v1_haiku.jaccard, null);
});

test("16 비용 — 결정모델은 공급자 cost_usd · Haiku 는 토큰×단가 · 판정은 Sonnet 단가 · v1 은 0", () => {
  const q = armQualityStats(rows);
  assert.equal(q.arms.decision.cost_usd, 0.003);
  //  Haiku: 8,000 × $0.10/1M + 1,000 × $0.50/1M = 0.0008 + 0.0005 = 0.0013.
  assert.equal(q.arms.haiku.cost_usd, 0.0013);
  //  판정: 10,000 × $2/1M + 500 × $10/1M = 0.02 + 0.005 = 0.025.
  assert.equal(q.judge_cost_usd, 0.025);
  assert.equal(q.arms.v1.cost_usd, 0);
  assert.equal(usageCost({ input_tokens: 1_000_000 }, PRICE_PER_M.sonnet), 2);
  assert.equal(usageCost({ cost_usd: 0.5, input_tokens: 9_999_999 }, PRICE_PER_M.haiku), 0.5, "공급자가 준 값이 이긴다");
  assert.equal(usageCost(null, PRICE_PER_M.haiku), 0);
});

// 품질 관리 에이전트가 이 도구를 손발로 받을 수 있어야 한다 — 에이전트 손발은 구성원의 도구에서 뺄 것만 뺀 목록이다(agent-tools agentToolAllowed).
//  처음 이름(recall_quality)은 어느 묶음에도 안 들어 agent_define 이 «라이블리 도구가 아니다» 로 거절했다(2026-12-14 실측).
test("품질 도구는 에이전트가 손발로 받을 수 있는 이름이다 · 관리자 도구가 아니다", async () => {
  const { recallCapabilities } = await import("../capabilities/recall.js");
  const { agentToolAllowed } = await import("./record/agent-tools.js");
  const cap = recallCapabilities.find((c) => Array.isArray(c.expose?.rest) && c.expose.rest.some((r) => r.paths.includes("/api/ui/recall/quality")));
  assert.ok(cap, "품질 도구가 등록돼 있지 않다");
  assert.equal(agentToolAllowed(cap!.name), true, `에이전트가 '${cap!.name}' 을(를) 받지 못한다`);
  assert.notEqual(cap!.scope, "admin");
  assert.equal(cap!.expose?.mcp, true);
});
