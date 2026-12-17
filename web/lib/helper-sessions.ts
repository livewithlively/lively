// helper-sessions.ts — 연결 도우미 세션 id 를 아는 자리(#5999 · 2026-12-12 상민 «대화 세션이 사이드바에 덜렁 뜬다»).
//  셸(main.ts loadData)이 세션 목록을 읽을 때마다 채운다. 도우미 세션은 사이드바 · 목록에 세우지 않고 가져오기 창이 그 창이라,
//  그 세션을 가리키는 길(브라우저 넘기기 알림 등)은 세션 화면(#/s/<id>) 대신 가져오기(#/connect)로 보낸다.
//  잎 모듈이다 — 무엇도 가져오지 않는다(브라우저 호스트처럼 셸 밖에서 도는 층도 부를 수 있게).

const ids = new Set<string>();
// 새 세션을 연 직후에는 그보다 먼저 요청한 목록이 늦게 도착할 수 있다.
const pending = new Set<string>();

export function rememberHelperSession(id: string): void {
  if (id && !ids.has(id)) pending.add(id);
}

/** 지금 아는 도우미 세션을 갈아 끼운다(세션 목록을 새로 읽을 때마다). */
export function setHelperSessions(list: Iterable<string>): void {
  ids.clear();
  for (const id of list) if (typeof id === 'string' && id) { ids.add(id); pending.delete(id); }
}

/** 이 세션이 연결 도우미인가 — 모르면(아직 목록을 못 읽었다) false. */
export function isHelperSession(id: string | null | undefined): boolean {
  return !!id && (ids.has(id) || pending.has(id));
}

/** 그 세션으로 가는 주소 — 도우미면 가져오기, 아니면 세션 화면. */
export function sessionRoute(id: string): string {
  return isHelperSession(id) ? helperRoute(id) : '#/s/' + encodeURIComponent(id);
}

export function helperRoute(id: string): string {
  return '#/connect?helper=' + encodeURIComponent(id);
}

// ── 전하지 못한 넘김의 답(#5999 · 2026-12-15) ──────────────────────────────────────────────
//  사람이 로그인 넘김의 [완료] · [못 해요] 를 눌렀는데 그 세션의 AI 에게 말을 넣지 못할 때가 있다 — 도우미가 그새 닫혔다(서버 정비 · 게이트웨이가
//  다시 떴다). 종전엔 «누르신 것을 AI에게 전하지 못했어요. 가져오기를 다시 시작해 주세요» 알림만 뜨고 멈췄다(운영 2026-12-15).
//  가져오기 화면이 열려 있고 그 연결을 기억하면 화면이 받아서 도우미를 다시 부른다 — 여기는 그 «받을 곳» 을 거는 자리다
//  (브라우저 호스트가 묻고, 가져오기 화면이 셸의 다리(hubDrive.unheard)로 건다). 받을 곳이 없거나 받지 않으면 종전 알림이 뜬다.

/** 받을 곳 — 받았으면(이어 간다) true. r.reason — [못 해요] 를 누른 사람이 고른 까닭(#6509 · 없으면 고르지 않았다). */
export type UnheardTaker = (sessionId: string, r: { done: boolean; reason?: string }) => boolean;
const takers = new Set<UnheardTaker>();

/** 전하지 못한 답을 받을 곳을 건다. 돌려준 함수로 끊는다. */
export function onUnheardHandoff(take: UnheardTaker): () => void {
  takers.add(take);
  return () => { takers.delete(take); };
}

/** 전하지 못한 답을 받을 곳에 넘긴다 — 누가 받았으면 true(알림을 띄우지 않는다). 받을 곳의 오류는 «안 받았다» 로 친다. */
export function takeUnheardHandoff(sessionId: string, r: { done: boolean; reason?: string }): boolean {
  let taken = false;
  for (const take of [...takers]) { try { if (take(sessionId, r) === true) taken = true; } catch { /* 받을 곳의 오류 — 종전 알림으로 간다 */ } }
  return taken;
}

/** (#5999) 연결 도우미 한 줄 — 셸이 세션 목록과 탭에서 모아 준다. up = 떠 있나 · down = 서버가 닫혔다고 한다(둘 다 거짓 = 모른다 — 그 컴퓨터가 잠깐 끊겼다) · handoff = 이 컴퓨터의 그 세션 탭이 사람에게 넘어와 있나. */
export interface HelperRow { id: string; up: boolean; down: boolean; busy: boolean; handoff: boolean; createdAt: number; prompt: string }
export interface HelperPick { sessionId: string; busy: boolean; handoff: boolean; closed: boolean; prompt: string }
/**
 * (#5999 · 2026-12-15) 가져오기 화면이 보여 줄 연결 도우미 하나.
 *  ① 떠 있는 것이 먼저다 — 넘김이 있는 것 → 일하는 것 → 맨 앞.
 *  ② 떠 있는 것이 없으면 **가장 최근에 만든** 도우미가 넘김을 남긴 채 닫혔을 때만 그것(closed). 운영 실측: 사람이 가져오기를 열기 전에 도우미가
 *   먼저 닫히면 로그인 화면은 남아 있는데 창도 [이어서 하기] 도 없었다. 더 옛 도우미가 남긴 넘김은 보지 않는다 — 그 뒤의 도우미가 끝낸 연결이
 *   «쉬고 있어요» 로 되살아난다. 닫혔는지 모르는 도우미도 보지 않는다 — 살아 있는 연결에 도우미를 하나 더 띄우게 된다(격리 리뷰). 만든 때를 모르는
 *   행(0)은 «가장 최근» 을 가를 수 없어 뺀다.
 */
export function pickHelper(rows: HelperRow[]): HelperPick | null {
  const out = (r: HelperRow): HelperPick => ({ sessionId: r.id, busy: r.up && r.busy, handoff: r.handoff, closed: !r.up, prompt: r.prompt });
  const up = rows.filter((r) => r.up);
  const live = up.find((r) => r.handoff) ?? up.find((r) => r.busy) ?? up[0];
  if (live) return out(live);
  const last = rows.filter((r) => r.createdAt > 0).reduce<HelperRow | null>((a, r) => (!a || r.createdAt > a.createdAt ? r : a), null);
  return last && last.down && last.handoff ? out(last) : null;
}
