// lib/ai-account-pane-view.ts — AI 계정의 모양과 글(#6657 · #6745). 순수(DOM · 서버를 모른다). [환경설정 ▸ AI 계정]과 에이전트 화면의 [실행 계정]이 함께 쓴다.
//  서버 응답은 GET /api/ui/ai/accounts(ai-accounts/manage.accountsView)와 GET /api/ui/me/headless?detail=1(org/credentials/headless-connect.headlessAccountViewFor).

/** 이 화면이 다루는 AI — 화면에서 로그인하고 에이전트와 자동 실행에도 쓸 수 있는 둘. */
export type PaneAi = 'claude' | 'codex';
export const PANE_AIS: readonly PaneAi[] = ['claude', 'codex'];
export const otherAi = (k: PaneAi): PaneAi => (k === 'claude' ? 'codex' : 'claude');
export type Provider = 'anthropic' | 'openai';
export const providerOf = (k: PaneAi): Provider => (k === 'codex' ? 'openai' : 'anthropic');
export const aiOf = (p: Provider): PaneAi => (p === 'openai' ? 'codex' : 'claude');
export const BRAND: Readonly<Record<Provider, string>> = { anthropic: 'Claude', openai: 'ChatGPT' };

// ── 내 계정 · 워크스페이스 계정(#6745) ──
export const ACCOUNTS = '/api/ui/ai/accounts';
export type AccountState = 'ready' | 'none' | 'changed' | 'login' | 'limit' | 'failed' | 'unknown';
export interface AccountItem {
  id: string; kind: 'login' | 'key'; provider: Provider; owner: string | null; owner_name: string | null; name: string | null;
  /** 중앙에 해 둔 로그인인가(따로 더한 것이 아니다). via = 그 로그인이 있는 자리 — home 이면 이메일을 물어볼 수 있다. */
  primary: boolean; via?: 'stored' | 'home';
  state: AccountState; until: string | null;
  agents: Array<{ key: string; name: string; changed?: true }>;
  shared: boolean; shared_changed?: true;
}
/** 관리자가 아니면 이름과 AI 만 온다. */
export type WorkspaceItem = Partial<AccountItem> & Pick<AccountItem, 'kind' | 'provider' | 'owner_name' | 'name'>;
export interface AccountsView {
  mine: AccountItem[]; workspace: WorkspaceItem[]; is_admin: boolean;
  /** 워크스페이스 계정이 하나도 없다 — 로그인한 사람에게 승격할지 묻는다. */
  first: boolean;
  agents: Array<{ key: string; name: string; provider: Provider }>;
  /** API 키로 앱 하나가 하루에 쓰는 토큰의 한도. 0 이면 한도가 없다. */
  daily_tokens?: number;
}

/** 한도 초과 한 줄. until 이 없으면(언제 풀리는지 못 읽음) 시각을 말하지 않는다. */
export function limitText(until: string | null, now = new Date()): string {
  const at = until ? new Date(until) : null;
  if (!at || Number.isNaN(at.getTime())) return '한도 초과';
  const h = at.getHours(), m = at.getMinutes();
  const time = `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}시${m ? ` ${m}분` : ''}`;
  const day = at.toDateString() === now.toDateString() ? '오늘' : `${at.getMonth() + 1}월 ${at.getDate()}일`;
  return `한도 초과 · ${day} ${time}에 풀림`;
}
/** 쓸 수 없는 까닭. 쓸 수 있으면 null. */
export function troubleText(state: AccountState | undefined, until: string | null | undefined): string | null {
  if (state === 'limit') return limitText(until ?? null);
  return state === 'login' ? '로그인 만료' : state === 'none' ? '로그인 안 됨' : state === 'changed' ? '계정이 바뀜' : state === 'failed' ? '연결 안 됨' : state === 'unknown' ? '확인 안 됨' : null;
}
/** 지금 쓰는 것 — 앞에서부터 쓸 수 있는 첫째. 없으면 -1. */
export const inUse = (list: ReadonlyArray<{ state?: AccountState }>): number => list.findIndex((x) => x.state === 'ready');
/** 내 계정 한 줄의 상태. */
export function mineStatus(x: AccountItem, using: boolean, now = new Date()): { tone: 'on' | 'bad' | 'off'; text: string } | null {
  const bad = x.state === 'limit' ? limitText(x.until, now) : troubleText(x.state, x.until);
  if (bad) return { tone: x.state === 'unknown' ? 'off' : 'bad', text: bad };
  if (x.shared_changed) return { tone: 'bad', text: '계정이 바뀜 · 다시 승격 필요' };
  const again = x.agents.filter((a) => a.changed);
  if (again.length) return { tone: 'bad', text: `계정이 바뀜 · ${again[0]!.name}에 다시 할당 필요` };
  const parts = [using ? '사용 중' : null, x.agents.length ? `${x.agents.map((a) => a.name).join(' · ')}에 할당` : null, x.shared ? '워크스페이스 계정' : null].filter((v): v is string => !!v);
  return parts.length ? { tone: 'on', text: parts.join(' · ') } : null;
}
/** 여러 사람의 계정이 섞인 자리에서 부르는 이름 — «김민수님의 Claude» · «API 키». */
export const accountName = (x: Pick<AccountItem, 'kind' | 'provider' | 'owner_name' | 'name'>, sir = '님의 '): string =>
  x.kind === 'key' ? 'API 키' : x.owner_name ? `${x.owner_name}${sir}${BRAND[x.provider]}` : x.name || BRAND[x.provider];
/** 한 칸 옮긴 차례. 끝을 넘으면 null. */
export function movedIds(ids: readonly string[], at: number, by: -1 | 1): string[] | null {
  const list = [...ids], to = at + by;
  if (at < 0 || at >= list.length || to < 0 || to >= list.length) return null;
  [list[at], list[to]] = [list[to]!, list[at]!];
  return list;
}
/** «500만» · «1,200» */
export const countText = (n: number): string => (n >= 1e8 && n % 1e8 === 0 ? `${n / 1e8}억` : n >= 1e4 && n % 1e4 === 0 ? `${(n / 1e4).toLocaleString('ko-KR')}만` : n.toLocaleString('ko-KR'));
/** 약관 — 할당 · 승격을 누르기 바로 앞에 한 번(상민 2026-12-17 «약관은 괜찮으니까»). 근거: 지식 headless-credential-anthropic-terms-judgment-4423. */
export const TERMS: Readonly<Record<Provider, string>> = {
  anthropic: 'Claude 약관은 개인 구독을 다른 사람의 일에 쓰는 것을 제한합니다.',
  openai: 'ChatGPT 약관은 계정을 다른 사람과 함께 쓰는 것을 허용하지 않습니다.',
};
export const promoteNote = (p: Provider): string => `모든 에이전트가 내 한도를 쓰며, ${TERMS[p]}`;
export const assignNote = (p: Provider): string => `누가 시킨 일이든 이 에이전트가 내 한도를 쓰며, ${TERMS[p]}`;

// ── 실행 하나가 쓴 계정과 까닭(ai-accounts/note.noteView) ──
export interface RunAccount { kind: 'login' | 'key'; provider: Provider; owner_name: string | null; name: string | null; why: 'requester' | 'assigned' | 'workspace'; passed: Array<{ kind: 'login' | 'key'; provider: Provider; owner_name: string | null; name: string | null; code: AccountState }> }
const WHY: Readonly<Record<RunAccount['why'], string>> = { requester: '요청한 사람의 계정', assigned: '할당된 계정', workspace: '워크스페이스 계정' };
const PASSED: Partial<Record<AccountState, string>> = { limit: '한도 초과', login: '로그인 만료', changed: '다른 계정으로 바뀜', failed: '연결 안 됨', unknown: '확인 안 됨' };
/** «이서연 님의 Claude · 요청한 사람의 계정» — 앞 차례가 막혀 넘어왔으면 까닭 자리에 그것을 적는다. */
export function runAccountText(a: RunAccount | null | undefined): string | null {
  if (!a) return null;
  const over = a.passed.find((p) => PASSED[p.code]);
  return `${accountName(a, ' 님의 ')} · ${over ? `${accountName(over, ' 님의 ')} ${PASSED[over.code]}` : a.kind === 'key' ? '쓸 수 있는 구독 없음' : WHY[a.why]}`;
}

// ── 팀 워크스페이스 관리 · 자동 실행 업무(#6657) ──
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
/** 자동 실행 업무의 칸을 보일 사람 — 지금 그 일을 돌리는 사람과, 이미 따로 연결해 둔 것이 있는 사람. 그 밖의 사람은 «내 계정» 하나면 된다(#6744 가 끝나면 이 칸을 없앤다). */
export const showsAutoWork = (w: WorkAccounts): boolean => w.runner.is_me || PANE_AIS.some((k) => w.mine.ai[k].state !== 'none' && !w.mine.ai[k].via_login);
