// lib/ai-account-pane-view.ts — [환경설정 ▸ AI 계정] 의 모양과 글(#6657). 순수(DOM · 서버를 모른다).
//  서버 응답은 GET /api/ui/me/headless?detail=1 (org/credentials/headless-connect.headlessAccountViewFor).

/** 이 화면이 다루는 AI — 화면에서 로그인하고 자동 실행에도 쓸 수 있는 둘. */
export type PaneAi = 'claude' | 'codex';
export const PANE_AIS: readonly PaneAi[] = ['claude', 'codex'];
export const otherAi = (k: PaneAi): PaneAi => (k === 'claude' ? 'codex' : 'claude');

export interface AiUse { state: 'ok' | 'limit' | 'expired' | 'none'; until: string | null; via_login: boolean }
/** 관리자가 아니면 이름과 AI 만 온다(상태 칸이 없다). */
export interface TeamAccount extends Partial<AiUse> { member?: string; name: string; is_me: boolean; key: PaneAi | null; partial: boolean }
export interface WorkAccounts {
  harnesses: Array<{ key: PaneAi; label: string; kind: string }>;
  mine: { ai: Record<PaneAi, AiUse>; default: PaneAi; fallback: boolean; using: PaneAi | null };
  team: TeamAccount[];
  runner: { member: string | null; name: string | null; source: 'db' | 'env' | 'default'; is_me: boolean };
  is_admin: boolean; can_change_runner: boolean; session_login_allowed: boolean;
}

/** 둘째 탭의 이름 — 앞쪽(팀)은 구성원에게 흐리게 보인다. */
export const workTabParts = (): [string, string] => ['팀 워크스페이스 관리', ' · 자동 실행 업무'];

/** 한도 초과 한 줄. until 이 없으면(언제 풀리는지 못 읽음) 시각을 말하지 않는다. */
export function limitText(until: string | null, now = new Date()): string {
  const at = until ? new Date(until) : null;
  if (!at || Number.isNaN(at.getTime())) return '한도 초과';
  const h = at.getHours(), m = at.getMinutes();
  const time = `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}시${m ? ` ${m}분` : ''}`;
  const day = at.toDateString() === now.toDateString() ? '오늘' : `${at.getMonth() + 1}월 ${at.getDate()}일`;
  return `한도 초과 · ${day} ${time}에 풀림`;
}
