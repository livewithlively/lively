// 자동 소환 v2 — 결정모델 읽는 방식(reader=decision · #6183 · 2026-12-14 상민 «결정모델 방식을 on»). 순수 규칙만 — 네트워크는 recall-v2-reader.ts runDecision.
//
//  무엇: 첫 단계 후보 15건을 결정모델 둘에게 같은 상태로 동시에 묻는다.
//   · Microsoft Decision-1.1 — 후보마다 작은 질문 넷(주제 · 필요 · 대화 · 동료)
//   · OpenAI gpt-6-luna(결정 API) — 셋(주제 · 필요 · 동료). luna 는 일반 LLM 을 결정 방식으로 부르는 것이다(문서: 결정 API 의 유일한 모델).
//   후보마다 받은 «예» 확률을 평균해 고른다.
//  왜(실험 — project/6183/결정모델_읽는모델_대체_실측.md §8 · 231 요청 세션 단위 교차검증):
//   Haiku 읽는 모델과 같은 품질(AUC 0.944 대 0.946 · 놓침 21.6% 대 23.4% · 무관 5.0% 대 4.7%)에 0.66초(Haiku 약 5초).
//   «쓸모 있나» 한 질문보다 관찰 가능한 작은 질문으로 쪼개는 쪽이 올랐다(Microsoft AUC 0.905 → 0.925). 질문끼리는 서로 영향이 없었다.
//  눈금: 확률 0.60 이 지금 Haiku 65점 규칙과 같은 주입량(요청당 2.2건 · 놓침 22.5% · 무관 4.3%)이라, 0.60 을 65점에 맞춰
//   읽는 모델 눈금(0~100)으로 옮긴다 — 고르기(65점 이상 최대 4건) · 통계 · 표시가 그대로 맞는다.
import { type ReaderCandidate, READER_CTX_CHARS, READER_REQ_CHARS, headCp, tailCp } from "./recall-v2-logic.js";

export type DecisionQuestionKey = "t" | "n" | "c" | "p";
export interface DecisionQuestionSpec { instructions: string; criteria: { true: string; false: string } }

/** 작은 질문 넷 — 실험(project/6183/실험/dm/build_v4.py)과 같은 글. {k} 는 후보 번호. */
export const DECISION_QUESTIONS: Readonly<Record<DecisionQuestionKey, DecisionQuestionSpec>> = Object.freeze({
  t: {
    instructions: "Is knowledge candidate [{k}] about the same project, system, feature, customer, or document that the user's new request is about?",
    criteria: {
      true: "It is about the same specific subject as the request: the same named project, system, feature, customer, or document.",
      false: "It is about a different subject, or it only shares general words or the broad domain.",
    },
  },
  n: {
    instructions: "Does knowledge candidate [{k}] contain a specific decision, rule, number, procedure, or past result that the agent needs to know to handle the user's new request correctly?",
    criteria: {
      true: "Without this specific content the agent would likely act differently or make a mistake on this request.",
      false: "The agent can handle this request correctly without it.",
    },
  },
  c: {
    instructions: "Is knowledge candidate [{k}] about the work being done in the recent conversation?",
    criteria: {
      true: "It concerns the same task, project, or topic that the recent conversation is working on.",
      false: "It is unrelated to the recent conversation's work, or there is no recent conversation.",
    },
  },
  p: {
    instructions: "Would an experienced teammate who is about to handle the user's new request want to open knowledge candidate [{k}] first?",
    criteria: {
      true: "A teammate would check it before acting, because it bears directly on this request.",
      false: "A teammate would skip it for this request.",
    },
  },
});

export interface DecisionModelSpec { key: "microsoft" | "luna"; slug: string; questions: readonly DecisionQuestionKey[] }
/** 부르는 결정모델 둘(OpenRouter 슬러그) — 대화 질문(c)은 luna 에서 약해(실험 AUC 0.84) Microsoft 에만 묻는다. */
export const DECISION_MODELS: readonly DecisionModelSpec[] = Object.freeze([
  { key: "microsoft", slug: "microsoft/microsoft-decision-1.1", questions: Object.freeze(["t", "n", "c", "p"] as const) },
  { key: "luna", slug: "openai/gpt-6-luna-decisions", questions: Object.freeze(["t", "n", "p"] as const) },
]);

/** 평균 «예» 확률의 넣는 경계 — 읽는 모델 눈금의 65점(READER_THRESHOLD)에 맞춘다. */
export const DECISION_THRESHOLD = 0.6;
export const DECISION_ITEM_CHARS = 450;
export const DECISION_SUMMARY_CHARS = 150;
const NO_CONVERSATION = "(none — first request of the session)";

/** 결정모델에 보내는 상태 글 — 실험(build_variants.py v1)과 같은 꼴. 두 모델에 같은 글을 보낸다. */
export function buildDecisionState(ctxTail: string, request: string, cands: readonly ReaderCandidate[]): string {
  const ctx = (ctxTail ?? "").trim() ? tailCp(ctxTail, READER_CTX_CHARS) : NO_CONVERSATION;
  const req = headCp(request ?? "", READER_REQ_CHARS);
  const items = cands.map((c, k) => {
    const s = headCp(c.summary ?? "", DECISION_SUMMARY_CHARS);
    return `[${k}] ${headCp(`${c.title ?? ""}\n${c.snippet ?? ""}`, DECISION_ITEM_CHARS)}${s ? `\nSummary: ${s}` : ""}\n`;
  });
  return "An AI agent is about to handle a user's new request. Decide which company-knowledge candidates to inject into its context now.\n\n"
    + `=== Recent conversation (tail) ===\n${ctx}\n\n=== User's new request ===\n${req}\n\n=== Knowledge candidates ===\n` + items.join("\n");
}

export interface DecisionQuestion { type: "noul"; instructions: string; criteria: { true: string; false: string } }

/** 후보 n 건에 대한 질문들 — 이름 c{k}_{q}. */
export function decisionQuestions(n: number, keys: readonly DecisionQuestionKey[]): Record<string, DecisionQuestion> {
  const out: Record<string, DecisionQuestion> = {};
  for (let k = 0; k < n; k++) for (const q of keys) {
    const spec = DECISION_QUESTIONS[q];
    out[`c${k}_${q}`] = { type: "noul", instructions: spec.instructions.replace("{k}", String(k)), criteria: { ...spec.criteria } };
  }
  return out;
}

/** 답 하나 → «예» 확률(0~1). noul 이 유한한 숫자가 아니면 null(그 질문만 빠진다). */
export function decisionYes(a: unknown): number | null {
  const v = a && typeof a === "object" ? (a as Record<string, unknown>).noul : undefined;
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : null;
}

const QNAME = /^c(\d+)_([a-z])$/;

/**
 * 모델별 답(answers 맵 · 실패한 모델은 null) → 후보마다 받은 확률의 평균. 받은 질문이 없는 후보는 0.
 *  어느 후보에 대해서도 읽을 답이 하나도 없으면 null(«0점» 과 구분 — 부르는 쪽이 실패로 본다).
 */
export function aggregateDecision(answerSets: readonly (Record<string, unknown> | null | undefined)[], n: number): number[] | null {
  const sum = new Array<number>(n).fill(0), cnt = new Array<number>(n).fill(0);
  let seen = 0;
  for (const set of answerSets) {
    if (!set || typeof set !== "object") continue;
    for (const [name, a] of Object.entries(set)) {
      const m = QNAME.exec(name);
      if (!m) continue;
      const k = Number(m[1]);
      if (!Number.isInteger(k) || k < 0 || k >= n) continue;
      const p = decisionYes(a);
      if (p === null) continue;
      sum[k] += p; cnt[k]++; seen++;
    }
  }
  return seen ? sum.map((s, k) => (cnt[k] ? s / cnt[k] : 0)) : null;
}

/**
 * 평균 확률 → 읽는 모델 눈금(0~100). 경계(0.60) 이상은 65~100, 아래는 0~64 — 저장할 때 반올림해도 경계를 넘지 않는다.
 *  1e-9 — 0.6 같은 값의 이진 소수 오차로 정확히 경계인 후보가 빠지지 않게(경계는 넣는다).
 */
export function decisionToReaderScore(p: number, thr = DECISION_THRESHOLD): number {
  const x = Number.isFinite(p) ? Math.max(0, Math.min(1, p)) : 0;
  if (x >= thr - 1e-9) return Math.min(100, 65 + (35 * Math.max(0, x - thr)) / (1 - thr));
  return (64 * x) / thr;
}
