// lib/ai-account-pane-view.ts — AI 계정의 모양과 글(#6657 · #6745 · #6830). 순수(DOM · 서버를 모른다). [환경설정 ▸ AI 계정]과 에이전트 화면의 [실행 계정]이 함께 쓴다.
//  서버 응답은 GET /api/ui/ai/accounts(ai-accounts/manage.accountsView)와 GET /api/ui/me/headless?detail=1(org/credentials/headless-connect.headlessAccountViewFor).

/** 이 화면이 다루는 AI — 화면에서 로그인하고 에이전트도 쓸 수 있는 둘. */
export type PaneAi = 'claude' | 'codex';
export const PANE_AIS: readonly PaneAi[] = ['claude', 'codex'];
export const otherAi = (k: PaneAi): PaneAi => (k === 'claude' ? 'codex' : 'claude');
export type Provider = 'anthropic' | 'openai';
export const providerOf = (k: PaneAi): Provider => (k === 'codex' ? 'openai' : 'anthropic');
export const aiOf = (p: Provider): PaneAi => (p === 'openai' ? 'codex' : 'claude');
export const BRAND: Readonly<Record<Provider, string>> = { anthropic: 'Claude', openai: 'ChatGPT' };

// ── 내 계정 · 워크스페이스 계정(#6745) ──
export const ACCOUNTS = '/api/ui/ai/accounts';
export type AccountState = 'ready' | 'none' | 'changed' | 'login' | 'plan' | 'limit' | 'failed' | 'unknown';
export interface AccountItem {
  id: string; kind: 'login' | 'key'; provider: Provider; owner: string | null; owner_name: string | null; name: string | null;
  /** 그 AI 의 기본 로그인인가([계정 추가] 로 더한 것이 아니다). via = 그 로그인이 있는 자리 — home 은 중앙 컴퓨터, stored 는 따로 연결해 둔 것(예전의 «자동 실행 업무» 칸 · 로그인 정보 직접 넣기). */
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

/** 연결한 날 — «12월 24일 연결». 해가 다르면 해까지 적고, 모르면 비운다. */
export function connectedText(at: string | null | undefined, now = new Date()): string {
  const d = at ? new Date(at) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}년 `}${d.getMonth() + 1}월 ${d.getDate()}일 연결`;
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
  return state === 'login' ? '로그인 만료' : state === 'none' ? '로그인 안 됨' : state === 'changed' ? '계정이 바뀜' : state === 'plan' ? '구독을 쓸 수 없음' : state === 'failed' ? '연결 안 됨' : state === 'unknown' ? '확인 안 됨' : null;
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
const PASSED: Partial<Record<AccountState, string>> = { limit: '한도 초과', login: '로그인 만료', plan: '구독을 쓸 수 없음', changed: '다른 계정으로 바뀜', failed: '연결 안 됨', unknown: '확인 안 됨' };
/** «이서연 님의 Claude · 요청한 사람의 계정» — 앞 차례가 막혀 넘어왔으면 까닭 자리에 그것을 적는다. */
export function runAccountText(a: RunAccount | null | undefined): string | null {
  if (!a) return null;
  const over = a.passed.find((p) => PASSED[p.code]);
  return `${accountName(a, ' 님의 ')} · ${over ? `${accountName(over, ' 님의 ')} ${PASSED[over.code]}` : a.kind === 'key' ? '쓸 수 있는 구독 없음' : WHY[a.why]}`;
}

// ── 자료 정리 담당(#6657 · #6830) ──
//  팀 자료를 지식으로 정리하는 업무는 그 업무를 맡은 에이전트에 할당된 계정 · 워크스페이스 계정 · 담당의 계정을 쓴다(차례는 src/ai-accounts/duty · delegate). 화면에서 정하는 것은 사람이다 — 자료를 그 사람의 권한으로 읽는다.
export interface AiUse { state: 'ok' | 'limit' | 'expired' | 'plan' | 'none'; until: string | null; via_login: boolean }
/** 담당 한 사람과 그 사람이 지금 쓰는 로그인. partial = 일부 작업에만 따로 정해진 사람 · spares = 그 로그인이 막혀도 이어서 쓸 워크스페이스 계정의 id. 관리자가 아니면 상태와 spares 가 없다. */
export interface TeamAccount extends Partial<AiUse> { member?: string; name: string; is_me: boolean; key: PaneAi | null; partial: boolean; spares?: string[] }
export interface WorkAccounts {
  /** kind = 따로 연결한 로그인을 넣고 지우는 이름, connected_at = 그것을 연결한 때. */
  harnesses: Array<{ key: PaneAi; label: string; kind: string; connected_at?: string | null }>;
  mine: { ai: Record<PaneAi, AiUse>; default: PaneAi; fallback: boolean; using: PaneAi | null; spares?: string[] };
  team: TeamAccount[];
  runner: { member: string | null; name: string | null; source: 'db' | 'env' | 'default'; is_me: boolean };
  is_admin: boolean; can_change_runner: boolean; session_login_allowed: boolean;
  /** 중앙 컴퓨터의 로그인을 자료 정리에 쓰지 않는 곳에서, 따로 해 둔 로그인이 없거나 거절될 때만 있다. needed = 그래서 지금 내 이름으로 도는 일이 멈춰 있다. */
  separate_login?: { state: 'none' | 'expired' | 'plan'; needed: boolean } | null;
}
const USE: Readonly<Record<AiUse['state'], AccountState>> = { ok: 'ready', limit: 'limit', expired: 'login', plan: 'plan', none: 'none' };
/** 이어서 쓸 워크스페이스 계정 가운데 지금 쓸 수 있는 것이 있나. 어느 것으로 이을 수 있는지는 서버가 정한다(직접 설치한 곳에서는 다른 사람이 승격한 것을 쓰지 못한다). */
const covered = (spares: readonly string[] | undefined, shared: readonly WorkspaceItem[] | null): boolean => !!shared?.some((x) => x.state === 'ready' && !!x.id && !!spares?.includes(x.id));
/** 담당의 로그인에 난 문제. 이어서 쓸 계정이 있으면 그것으로 돌므로 말하지 않는다. shared = 워크스페이스 계정, 읽지 못했으면 null. */
export const dutyTrouble = (t: TeamAccount, shared: readonly WorkspaceItem[] | null): string | null => (covered(t.spares, shared) ? null : troubleText(t.state && USE[t.state], t.until));
/** 자료 정리용 로그인을 따로 해야 하면 그 까닭, 아니면 null. asked = 방금 맡으려다가 쓸 로그인이 없어 돌아왔다. */
export const separateTrouble = (w: WorkAccounts | null, shared: readonly WorkspaceItem[] | null, asked: boolean): string | null => {
  const s = w?.separate_login;
  return s && (asked || (s.needed && !covered(w.mine.spares, shared))) ? troubleText(USE[s.state], null) : null;
};
/** 자료 정리를 맡기 바로 앞에 한 번 — 내 권한과 내 계정이 쓰인다는 것과, 쓰일 계정마다의 약관. mine = 로그인해 둔 내 AI. */
export const takeNote = (mine: readonly PaneAi[]): string =>
  mine.length ? ['내 권한으로 자료를 읽고, 내 계정도 이 일에 씁니다.', ...mine.map((k) => TERMS[providerOf(k)])].join(' ') : '내 권한으로 자료를 읽습니다.';
