// 터미널에서 턴을 멈추는 키. 하네스는 사람이 턴을 멈춘 것을 알려 오지 않는다. 키를 눌렀다는 것만 전하고, 정말 멈췄는지는 받는 쪽이 대화 원문에서 확인한다
//  (agent-runtime/execution-watch 의 stopPressed). 연결 워커도 쓰므로 다른 모듈을 부르지 않는다.
const KEYS: readonly unknown[] = ["\x1b", "\x03"];
export const isStopKey = (m: { t?: unknown; d?: unknown }): boolean => m.t === "i" && KEYS.includes(m.d);

/** 소켓에서 받은 그대로의 메시지. 키 하나는 짧으므로 붙여넣은 긴 글은 풀어 보지 않는다. */
export function stopKeyIn(raw: unknown): boolean {
  if ((raw as { length?: number } | null)?.length! > 64) return false;
  try { return isStopKey(JSON.parse(String(raw)) ?? {}); } catch { return false; }
}
