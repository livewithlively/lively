// 다리 — 관리자 입력 → 저장 모양. 공통 칸(plan.normalizeCommon) 뒤에 받는 방식마다의 칸을 그 방식의 판정이 본다(slack/plan · webhook/plan).
//  이 파일이 따로인 까닭: 받는 방식의 판정이 공통 plan 을 가져다 쓰므로, 둘을 모으는 자리는 그 둘 밖에 있어야 import 가 돌지 않는다.
import { isSlackTransport, normalizeCommon, type BridgeInput, type BridgeRow } from "./plan.js";
import { normalizeSlackInput } from "./slack/plan.js";
import { normalizeWebhookInput } from "./webhook/plan.js";

/** 관리자 입력 → 저장 모양. 생략한 칸은 기존 줄(prev)의 값, 없으면 기본값. 어긋나면 400(HttpError). 앱 · 구성원 · 금고 칸의 실재는 능력이 DB 로 본다. */
export function normalizeBridgeInput(input: Record<string, unknown>, prev: BridgeRow | null, actor: string): BridgeInput {
  const c = normalizeCommon(input, prev);
  return isSlackTransport(c.transport) ? normalizeSlackInput(input, prev, actor, c) : normalizeWebhookInput(input, prev, actor, c);
}
