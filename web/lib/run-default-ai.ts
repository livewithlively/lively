// lib/run-default-ai.ts — 새 세션을 어느 AI 로 열까의 **기본값**(#6015 후속, 원준 2026-12-10).
//
//  «클로드는 로그인한 적도 없는데 첫 세션이 클로드로 실행됨». 새 세션 줄(v2/run-picker.ts)과 칸 없이 여는 자리(태스크 «세션 열기» 등)는
//   고른 적이 없으면 claude 로 못 박혀 있었다 — ChatGPT 하나만 연결한 사람의 첫 세션이 연결하지 않은 Claude 로 열렸다.
//   앱 만들기는 같은 일을 먼저 겪고 고쳤다(apps/builtin/builder/ui/studio-ai.ts, #4632). 여기는 사람이 직접 고르는 줄의 기본값이라 규칙이 더 짧다:
//    ① 사람이 고른 적 있는 AI(기억) — 그 컴퓨터가 띄울 수 있을 때
//    ② 이 워크스페이스에 연결한 AI 중 그 컴퓨터가 띄울 수 있는 첫 AI(화면 순서)
//    ③ Claude(종전 — 거기서 로그인 안내를 받는다) · 그 컴퓨터가 Claude 를 못 띄우면 띄울 수 있는 첫 AI
//  ★ 기본값은 기억에 저장하지 않는다(부르는 쪽 규칙) — 저장하면 나중에 다른 AI 를 연결해도 처음 값에 묶인다.
//  DOM · 통신을 모른다(순수). 시험: scripts/run-default-ai.test.mjs

/** 기억(run-prefs)에서 사람이 고른 AI — 없으면 ''. 셸은 AI 가 아니다. */
export function rememberedAi(p: unknown): string {
  if (!p || typeof p !== 'object') return '';
  const h = (p as { harness?: unknown }).harness;
  return typeof h === 'string' && h && h !== 'shell' ? h : '';
}

/**
 * 연결한 AI — /api/ui/me/ai-accounts 의 답에서 «연결됨» 이라고 **확인된** 것만.
 *  (#6237) 연결은 두 자리다 — 중앙 컴퓨터(loggedIn === true, 이 서버에 깔린 것) 또는 켜 둔 내 컴퓨터(pc.loggedIn === true).
 *   상민 2026-12-14 «AI 로그인은 PC 에 한 번» — 내 컴퓨터에만 로그인한 AI 도 연결한 AI 다.
 *  모름(null — 파일로 안 남는 AI)은 넣지 않는다 — 연결하지 않은 AI 로 여는 것이 고치려는 그 일이다.
 *  답을 못 읽었으면(accounts 가 없다) null — «연결한 것이 없다»(빈 목록)와 다르다.
 */
export function connectedOf(raw: unknown): string[] | null {
  const as = raw && typeof raw === 'object' ? (raw as { accounts?: unknown }).accounts : null;
  if (!Array.isArray(as)) return null;
  const out: string[] = [];
  for (const a of as) {
    if (!a || typeof a !== 'object') continue;
    const r = a as { key?: unknown; loggedIn?: unknown; installed?: unknown; pc?: unknown };
    if (typeof r.key !== 'string' || !r.key) continue;
    const central = r.loggedIn === true && r.installed !== false;
    if (!central && pcLoginOf(r) !== true) continue;
    if (!out.includes(r.key)) out.push(r.key);
  }
  return out;
}

/** (#6237) 그 줄의 내 컴퓨터 로그인 — 참 · 거짓 · 모름(null · 칸 없음). */
export function pcLoginOf(row: unknown): boolean | null {
  const pc = row && typeof row === 'object' ? (row as { pc?: unknown }).pc : null;
  const v = pc && typeof pc === 'object' ? (pc as { loggedIn?: unknown }).loggedIn : undefined;
  return typeof v === 'boolean' ? v : null;
}

/**
 * (#6237) 중앙 컴퓨터(서버의 내 홈)에 AI 마다 로그인돼 있나 — 키 → 참 · 거짓 · 모름(null). 답을 못 읽었으면 null.
 *  새 세션이 중앙에서 열릴 때 «중앙 컴퓨터에 로그인이 필요하다» 를 미리 말하는 데 쓴다. 이 서버에 안 깔린 AI(installed === false)는 모름이다 —
 *  로그인해도 중앙에서 못 띄우므로 «로그인하라» 고 말하지 않는다.
 */
export function centralLoginsOf(raw: unknown): Record<string, boolean | null> | null {
  const as = raw && typeof raw === 'object' ? (raw as { accounts?: unknown }).accounts : null;
  if (!Array.isArray(as)) return null;
  const out: Record<string, boolean | null> = {};
  for (const a of as) {
    if (!a || typeof a !== 'object') continue;
    const r = a as { key?: unknown; loggedIn?: unknown; installed?: unknown };
    if (typeof r.key !== 'string' || !r.key || Object.hasOwn(out, r.key)) continue;
    out[r.key] = r.installed === false ? null : typeof r.loggedIn === 'boolean' ? r.loggedIn : null;
  }
  return out;
}

/**
 * 어느 AI 로 열까(순수).
 *  remembered — 사람이 고른 적 있는 AI('' = 없음)
 *  candidates — 그 컴퓨터가 띄울 수 있는 AI, 화면 순서. 빈 목록 = 모름(카탈로그를 못 받았다 · 칸 없이 여는 자리)
 *  connected  — 연결한 AI(connectedOf). null = 모름
 */
export function defaultRunAi(i: { remembered: string; candidates: readonly string[]; connected: readonly string[] | null }): string {
  const linked = i.connected || [];
  if (!i.candidates.length) return i.remembered || linked[0] || 'claude';
  if (i.remembered && i.candidates.includes(i.remembered)) return i.remembered;
  return i.candidates.find((k) => linked.includes(k)) || (i.candidates.includes('claude') ? 'claude' : i.candidates[0]!);
}
