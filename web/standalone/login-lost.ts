// #6999 — 하네스의 화면이 «로그인이 없다 · 끊겼다» 고 하나, 아니면 입력칸이 떠 있나(순수). 규칙은 서버가 세션 메타(termUi.loginLost)로 보낸다. 로그인은 둘 중 하나다:
//  · 쓰던 중에 끊겼다 — 오류 칸(■)이 마지막 말이다. AI 가 쓴 글에도 같은 말이 있을 수 있어, 오류 칸의 글만 보고 그 뒤에 입력칸 말고 다른 글이 있으면 지난 오류로 본다.
//  · 로그인이 없다 — 시작 화면 대신 로그인 고르기가 떠 있다. 그때는 입력칸이 없다. 입력칸이 있으면 누가 글에 적은 메뉴다.
//  여기서 맞다고 해도 카드가 바로 서지 않는다 — 서버가 로그인을 확인한 뒤에 선다(web/session-login-bar.ts).
//  입력칸이 떠 있으면 AI 가 켜져 있다. 시작하지 못하고 셸만 남은 세션에서 사람이 AI 를 다시 켰는지는 서버가 몰라 이 화면이 알린다.
//  죽은 뒤에도 입력칸 줄이 남는다(0.180.0 실측 — 오류가 그 줄에 덮이고 아래로 안내와 셸이 온다). 그래서 맨 아래에 있는 것만 입력칸으로 본다.
export interface LoginLostRule { error: RegExp; menu: RegExp }
/** lost: 로그인이 없거나 끊겼다 · on: 입력칸이 떠 있다 · '': 둘 다 아니다. */
export type LoginSeen = 'lost' | 'on' | '';
const ERROR_ROW = /^\s{0,2}■\s/;
const COMPOSER_ROW = /^\s{0,2}›(?!\s*\d+[.)])/;
const RULE_ROW = /^\s*[─━]{8,}/;
/** 입력칸 아래에 오는 글(이어 쓴 줄 · 바닥 안내)은 두 칸 들어가 있다. 안내와 셸은 첫 칸에서 시작한다. */
const UNDER_ROW = /^\s{2}/;

/** 서버가 준 source 둘 → 규칙. 없거나 못 읽으면 null(이 화면은 로그인이 끊긴 것을 읽지 않는다). */
export function loginLostRuleOf(wire: unknown): LoginLostRule | null {
  const w = wire as { error?: unknown; menu?: unknown } | null | undefined;
  if (typeof w?.error !== 'string' || !w.error || typeof w.menu !== 'string' || !w.menu) return null;
  try { return { error: new RegExp(w.error, 'i'), menu: new RegExp(w.menu, 'i') }; } catch (_) { return null; }
}

export function loginOnScreen(lines: readonly string[], rule: LoginLostRule | null | undefined): LoginSeen {
  if (!rule) return '';
  const rows = lines.map((l) => String(l ?? '').trimEnd());
  const edge = (l: string): boolean => !l.trim() || RULE_ROW.test(l);
  const last = (re: RegExp): number => { for (let i = rows.length - 1; i >= 0; i--) if (re.test(rows[i]!)) return i; return -1; };
  const at = last(ERROR_ROW), composer = last(COMPOSER_ROW);
  if (composer < 0 || !rows.slice(composer + 1).every((l) => edge(l) || UNDER_ROW.test(l))) return last(rule.menu) >= 0 ? 'lost' : '';
  if (at < 0) return 'on';
  let end = at + 1;
  while (end < composer && !edge(rows[end]!)) end++;   // 좁은 화면에서는 오류가 여러 줄로 접힌다
  if (!rule.error.test(rows.slice(at, end).map((l) => l.trim()).join(' '))) return 'on';
  return rows.slice(end, composer).every(edge) ? 'lost' : 'on';
}
