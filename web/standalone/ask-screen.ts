// #6787 — 화면 맨 아래를 보고 «사람에게 묻는 창이 떠 있나» 를 가른다(순수).
//  정본은 서버 src/terminal/harness-io/term-ui.ts askOnScreen 이고, 규칙(정규식 둘)은 서버가 세션 메타(termUi.ask)로 보낸다.
//  이 번들은 서버 소스를 물 수 없어 읽는 법만 여기 다시 적는다 — 둘이 같은 답을 내는지는 scripts/ask-screen.test.mjs 가 잰다.
export interface AskRule { open: RegExp; none: RegExp }
export type AskState = 'open' | 'none' | null;
export const ASK_TAIL_LINES = 6;

/** 서버가 준 source 둘 → 규칙. 없거나 못 읽는 글이면 null(이 화면은 묻는 창을 스스로 판정하지 않는다). */
export function askRuleOf(wire: unknown): AskRule | null {
  const w = wire as { open?: unknown; none?: unknown } | null | undefined;
  if (!w || typeof w.open !== 'string' || typeof w.none !== 'string') return null;
  try { return { open: new RegExp(w.open, 'im'), none: new RegExp(w.none, 'im') }; } catch (_) { return null; }
}

/** open = 묻는 창이 떠 있다 · none = 입력칸이 돌아왔다(답했거나 취소했다) · null = 모른다. busy = 지금 턴이 돈다(하네스의 «… to interrupt» 안내). */
export function readAsk(lines: readonly string[], rule: AskRule | null | undefined): { state: AskState; busy: boolean } {
  if (!rule) return { state: null, busy: false };
  const tail = lines.map((l) => String(l ?? '').trimEnd()).filter((l) => l.trim() !== '').slice(-ASK_TAIL_LINES).join('\n');
  const state: AskState = rule.open.test(tail) ? 'open' : rule.none.test(tail) ? 'none' : null;
  return { state, busy: state === 'none' && /\bto interrupt\b/i.test(tail) };
}
