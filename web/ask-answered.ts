// #6787 — 사람이 터미널에서 답을 고른 **그 순간** «확인 필요» 를 끈다.
//
//  목록의 «확인 필요»(awaiting)는 서버가 몇 초 간격으로 관측한 값이다: 노드가 3초마다 보내고 이 화면이 8초마다 읽는다.
//   그래서 답을 고르고도 십여 초 동안 안내와 주황 점이 남았다(원준 2026-12-23). 터미널 액자는 같은 화면을 실시간으로 보고 있으므로,
//   액자가 «묻는 창이 없다» 고 말하는 동안에는 목록의 awaiting 을 그 자리에서 내린다. 서버가 따라오면 이 덧씌움은 아무 일도 안 한다.
//
//  ⚠ **끄기만 한다.** 액자가 «떠 있다»(open)거나 «모른다»(연결이 끊겼다 · 판정 못 하는 화면)고 하면 서버 값 그대로다 — 진짜 물음을 숨기지 않는다.
//  ⚠ 액자가 걷히면 그 말도 함께 버린다(noteAsk(id, null)). 낡은 «없다» 가 다음 물음을 덮으면 안 된다.
//  ⚠ 말에는 **유효 시간**이 있다(ASK_HOLD_MS). 잠자기 · 네트워크 전환 뒤의 소켓은 열린 채로 아무것도 못 받을 수 있어(격리 리뷰 지적) 굳은 화면의
//   «없다» 가 끝없이 물음을 가릴 수 있다. 액자는 새 출력을 받을 때마다 다시 말하고, 말이 끊기면 서버 값으로 돌아간다. 서버도 그 안에 스스로 내린다.
//  DOM 을 모른다(알림만 window 로 낸다) — 순수 시험은 scripts/ask-screen.test.mjs.

/** 액자가 본 것. busy = 답한 뒤 턴이 다시 돈다. */
export interface AskSeen { state: 'open' | 'none'; busy: boolean }
/** 액자의 말이 바뀌었다 — 셸(v2/main.ts)이 목록과 점을 다시 맞춘다. detail = { id, state }(state 없음 = 모른다). */
export const ASK_EVENT = 'lively:session-ask';
/** 노드 관측(3초) · 화면 캐시(2.5초) · 목록 읽기(8초)를 다 지나고도 남는 시간. */
export const ASK_HOLD_MS = 20_000;

const seen = new Map<string, AskSeen & { at: number }>();

/** 액자의 말을 적는다. null = 모른다(액자가 걷혔다 · 연결이 끊겼다). 바뀌었을 때만 알린다. */
export function noteAsk(id: string, next: AskSeen | null): void {
  const had = askSaid(id);
  if (next) seen.set(id, { ...next, at: Date.now() }); else seen.delete(id);
  if (had?.state === next?.state && had?.busy === next?.busy) return;
  try { window.dispatchEvent(new CustomEvent(ASK_EVENT, { detail: { id, state: next?.state } })); } catch { /* 창이 없는 시험 */ }
}

/** 이 세션의 액자가 마지막으로 한 말(없거나 유효 시간이 지났으면 undefined).
 *  유효 시간은 «없다» 에만 있다 — «떠 있다» 는 답할 때까지 화면이 안 바뀌어 다시 말할 일이 없고, 혼자서는 아무것도 켜지 않는다(askOpen). */
export function askSaid(id: string): AskSeen | undefined {
  const s = seen.get(id);
  return s && (s.state === 'open' || Date.now() - s.at < ASK_HOLD_MS) ? s : undefined;
}

/** 지금 사람에게 묻고 있나 — 액자도 «떠 있다» 고 하고 목록도 기다린다고 할 때만. 그때는 대화 기록의 «턴이 도는 중» 보다 이것이 먼저다:
 *  승인 물음은 AI 가 일하던 중에 떠서 기록은 늘 도는 중으로 남아 있다. */
export function askOpen(row: AskRow | null | undefined, id: string): boolean {
  return !!row && (!!row.awaiting || row.agentState === 'waiting') && askSaid(id)?.state === 'open';
}

interface AskRow { id?: unknown; awaiting?: boolean; agentState?: string; working?: boolean }
/** 목록 행에 액자의 말을 얹는다(순수 — 바꿀 것이 없으면 받은 행 그대로). */
export function settleAsk<T extends AskRow | null | undefined>(row: T, said: AskSeen | undefined = row ? askSaid(String(row.id ?? '')) : undefined): T {
  if (!row || said?.state !== 'none' || !(row.awaiting || row.agentState === 'waiting')) return row;
  return { ...row, awaiting: false, working: said.busy || !!row.working, agentState: row.agentState === 'waiting' ? (said.busy ? 'busy' : 'idle') : row.agentState };
}
