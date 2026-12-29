// #6999 — 하네스가 화면에 남긴 마지막 말이 «로그인이 끊겼다» 는 오류인가(순수). 오류 글의 규칙은 서버가 세션 메타(termUi.loginLost)로 보낸다.
//  AI 가 쓴 글에도 같은 말이 있을 수 있다. 그래서 오류 칸(■)의 글만 보고, 그 뒤에 입력칸 말고 다른 글이 있으면 지난 오류로 본다.
//  여기서 맞다고 해도 카드가 바로 서지 않는다 — 서버가 로그인을 확인한 뒤에 선다(web/session-login-bar.ts).
const ERROR_ROW = /^\s{0,2}■\s/;
const COMPOSER_ROW = /^\s{0,2}›(?!\s*\d+[.)])/;
const RULE_ROW = /^\s*[─━]{8,}/;

/** 서버가 준 source → 정규식. 없거나 못 읽으면 null(이 화면은 로그인 오류를 읽지 않는다). */
export function loginLostRuleOf(wire: unknown): RegExp | null {
  if (typeof wire !== 'string' || !wire) return null;
  try { return new RegExp(wire, 'i'); } catch (_) { return null; }
}

export function loginLostOnScreen(lines: readonly string[], rule: RegExp | null | undefined): boolean {
  if (!rule) return false;
  const rows = lines.map((l) => String(l ?? '').trimEnd());
  const edge = (l: string): boolean => !l.trim() || RULE_ROW.test(l);
  const last = (re: RegExp): number => { for (let i = rows.length - 1; i >= 0; i--) if (re.test(rows[i]!)) return i; return -1; };
  const at = last(ERROR_ROW), composer = last(COMPOSER_ROW);
  if (at < 0 || composer < at) return false;
  let end = at + 1;
  while (end < composer && !edge(rows[end]!)) end++;   // 좁은 화면에서는 오류가 여러 줄로 접힌다
  if (!rule.test(rows.slice(at, end).map((l) => l.trim()).join(' '))) return false;
  return rows.slice(end, composer).every(edge);
}
