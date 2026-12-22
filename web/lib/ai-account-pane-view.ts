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

// ── 공용 구독(#6667) — 서버 응답은 GET /api/ui/ai/shared-subscriptions (관리자만) ──
export const SHARED_BASE = '/api/ui/ai/shared-subscriptions';
export interface SharedSubscription { source?: PaneAi; mine?: boolean; id: string; name: string | null; state: 'ok' | 'limit' | 'expired'; until: string | null }
export interface SharedAgent { key: string; name: string }
/** agents = 공용 구독으로 도는 에이전트 · basic = 기본 에이전트가 아직 다른 계정이면 그 에이전트(바꾸는 단추가 쓴다). */
export interface SharedAccounts { items: SharedSubscription[]; agents: SharedAgent[]; basic: (SharedAgent & { version: number }) | null }
export const sharedName = (x: SharedSubscription, i: number): string => x.name || (x.source ? `${x.mine ? '내 ' : ''}${x.source === 'codex' ? 'ChatGPT' : 'Claude'}` : `구독 ${i + 1}`);
/** 지금 쓰는 것 — 앞에서부터 막히지 않은 첫째. 쓰는 에이전트가 없거나 모두 막혔으면 없다(-1). */
export const sharedInUse = (s: SharedAccounts): number => (s.agents.length ? s.items.findIndex((x) => x.state === 'ok') : -1);
/** 한 칸 옮긴 차례. 끝을 넘으면 null. */
export function movedIds(items: readonly SharedSubscription[], at: number, by: -1 | 1): string[] | null {
  const ids = items.map((x) => x.id), to = at + by;
  if (at < 0 || at >= ids.length || to < 0 || to >= ids.length) return null;
  [ids[at], ids[to]] = [ids[to]!, ids[at]!];
  return ids;
}
/** 새 구독의 이름표 — 서버(ai-runs/plan SHARED_SUBSCRIPTION_ID_RE)와 같은 꼴. 화면이 지어 같은 로그인을 다시 시도해도 하나로 남는다. */
export const newSharedId = (): string => 'shared-claude-' + Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
/** 사용 유의사항(상민 2026-12-21 «조그맣게 표시해 놓자») — 근거: 지식 headless-credential-anthropic-terms-judgment-4423. */
export const SHARED_CAUTION = 'Claude 약관은 Pro · Max · Ultra 구독으로 여러 사람의 일을 처리하는 것을 허용하지 않습니다. Team · Enterprise도 허용이 분명하지 않고, 어기면 예고 없이 막힐 수 있습니다. ChatGPT도 계정을 다른 사람과 공유할 수 없습니다. 제공사가 팀 사용을 허용한 경우에만 승격하세요.';
