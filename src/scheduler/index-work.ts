import { currentTenant } from "../org/tenant-context.js";

// 변경이 없는 색인만 쉬게 한다. 직접 쓰기·재시작·외부 수집으로 신호가 빠져도
// 10분마다 원래 조회를 한다. 시각·권한에 따라 결과가 달라지는 정비는 대상이 아니다.
const counters = new Map([
  ["conv-index", ["sessions"]],
  ["session-card", ["seen"]],
  ["knowledge-lex", ["indexed", "removed", "failed"]],
]);
const idleUntil = new Map<string, number>();
const id = (key: string) => JSON.stringify([currentTenant()?.id, key]);
export const INDEX_RECHECK_MS = 10 * 60_000;

export function markIndexChanged(key: "conv-index" | "session-card" | "knowledge-lex"): void {
  idleUntil.delete(id(key));
}

export function needsIndexCheck(key: string, now = Date.now()): boolean {
  return !counters.has(key) || (idleUntil.get(id(key)) ?? 0) <= now;
}

export async function checkIndexWork(key: string, run: () => Promise<unknown>): Promise<unknown> {
  const fields = counters.get(key);
  if (!fields) return run();
  const slot = id(key);
  // 실행 중에 들어온 변경 알림도 유효하다. 끝나고 0건이어도 그 알림을 덮지 않는다.
  idleUntil.set(slot, 0);
  let result: unknown;
  try { result = await run(); }
  catch (error) { idleUntil.delete(slot); throw error; }
  if (result && typeof result === "object" && idleUntil.get(slot) === 0 &&
      fields.every((field) => (result as Record<string, unknown>)[field] === 0)) {
    idleUntil.set(slot, Date.now() + INDEX_RECHECK_MS);
  } else idleUntil.delete(slot);
  if (key === "conv-index" && (result as { sessions?: number })?.sessions) markIndexChanged("session-card");
  return result;
}
