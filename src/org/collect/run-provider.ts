// 수집 실행의 **제공자 축** (#5999 · 설계 #4930 §5) — 순수 · import 0(실행 기록 · 저장 단계 · 담당 판정이 모두 불러온다).
//
//  수집 실행 한 판 = (구성원, 제공자) 하나다. 제공자 = 그 판이 누구의 계정에 연결된 앱으로 읽었나 —
//   claude(구성원의 Claude 계정 커넥터 · Claude Code 로 돈다) · chatgpt(구성원의 ChatGPT 계정에 연결된 앱 · Codex 로 돈다).
//   계정 쪽 이름이다(하네스 이름 «codex» 가 아니다) — 커넥터 기록(member-ai-connectors.ts AiConnectorProvider)과 같은 값을 쓴다.
//
//  ★ 정본은 **시작 때 실행 기록에 적은 계획의 provider 칸**(collect_run.plan)이다. 판이 끝난 뒤 그 사람 홈에서 읽은 요약은 믿지 않는다 —
//   요약은 그 사람(과 그 사람의 AI)이 쓸 수 있는 자리라, 거기서 제공자를 읽으면 한 제공자의 결과로 다른 제공자의 줄을 바꿀 수 있다.
//
//  ★ 읽는 규칙은 하나다(collectProviderOf): **칸이 없으면 claude**(이 축이 생기기 전에 적힌 줄 · Claude 판은 칸을 적지 않는다) ·
//   아는 값이면 그대로 · **모르는 값은 claude 로 접지 않고 거절**한다(null). 접으면 새 제공자의 판이 옛 코드에서 Claude 판으로 읽혀
//   Claude 의 담당 건강 · 커넥터 기록을 덮는다 — 모르면 아무것도 바꾸지 않는 쪽이 안전하다.

export const COLLECT_PROVIDERS = ["claude", "chatgpt"] as const;
export type CollectProvider = (typeof COLLECT_PROVIDERS)[number];

export function isCollectProvider(v: unknown): v is CollectProvider {
  return typeof v === "string" && (COLLECT_PROVIDERS as readonly string[]).includes(v);
}

/** 받은 값 → 제공자. 없음(undefined · null) = claude · 아는 값 = 그대로 · 그 밖(빈 글자 · 대소문자 다른 값 · 글자가 아닌 값) = null(거절). */
export function collectProviderOf(v: unknown): CollectProvider | null {
  if (v === undefined || v === null) return "claude";
  return isCollectProvider(v) ? v : null;
}

/**
 * 실행 계획(collect_run.plan 의 JSON)의 제공자. 계획이 없으면(점검 판 · 시작 기록이 빠진 판) claude — 점검 판은 지금 Claude 로만 돈다.
 *  계획이 객체가 아니면(배열 · 글자) 거절한다 — 모양이 깨진 계획에서 제공자를 지어내지 않는다.
 */
export function planProviderOf(plan: unknown): CollectProvider | null {
  if (plan === undefined || plan === null) return "claude";
  if (typeof plan !== "object" || Array.isArray(plan)) return null;
  return collectProviderOf((plan as { provider?: unknown }).provider);
}

/**
 * 계획에 제공자를 적는다. **claude 는 적지 않는다**(받은 계획을 그대로 돌려준다) — Claude 판의 계획이 이 축이 생기기 전과 글자 하나
 *  다르지 않아야, 롤 도중의 옛 게이트웨이 · 옛 줄을 읽는 지표와 저장 단계가 같은 값을 본다. 다른 제공자만 칸이 선다.
 */
export function planWithProvider<P extends object>(plan: P, provider: CollectProvider): P & { provider?: CollectProvider } {
  if (provider !== "claude") return { ...plan, provider };
  if (!("provider" in plan)) return plan;
  //  다른 제공자가 적힌 계획을 claude 로 다시 적을 때 — 옛 칸이 남으면 그 판이 다른 제공자의 것으로 읽힌다.
  const { provider: _dropped, ...rest } = plan as P & { provider?: unknown };
  return rest as P;
}
