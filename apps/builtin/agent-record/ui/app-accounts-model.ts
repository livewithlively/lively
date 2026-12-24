// app-accounts-model.ts — 「에이전트」 설정의 «바깥 앱 계정»(#6818) 에서 쓰는 셈과 글. 화면은 app-accounts.ts, 서버는 src/capabilities/agent-accounts.ts.
import { josa } from './access-model.js';
import { dayLabel } from './model.js';

/** 바깥 앱 하나와 이 에이전트가 쓰는 계정. server 가 있으면 로그인, 없으면 열쇠(토큰)를 넣는다. off 는 계정을 넣어 둔 뒤에 꺼진 앱이다. 열쇠 값은 오지 않는다. */
export interface AppAccount {
  server: string | null; /** 열쇠로 붙는 외부 도구 서버의 등록 이름 */ name?: string | null; kind: string; scope_key: string; tools: number; /** 바깥에 쓰는 도구의 수 — 공용 계정으로는 쓰지 못한다 */ writes: number; /** 워크스페이스 공용 계정이 있나 */ shared: boolean; off?: boolean;
  own: { account: string | null; label: string | null; at: string | null; last_used_at: string | null } | null;
}
interface Service { key: string; label: string; oauth?: string; token?: string }
interface KeyKind { kind: string; label: string }

/** 사람이 아는 이름과 그림의 열쇠 — 표(LOGIN_SERVICES · CRED_KINDS)에 없으면 관리자가 등록한 이름 그대로다. 같은 종류를 주소로 가르면 그 주소도 적는다. */
export function appFace(x: Pick<AppAccount, 'server' | 'name' | 'kind' | 'scope_key'>, services: readonly Service[], kinds: readonly KeyKind[]): { key: string; label: string } {
  const s = services.find((v) => (x.server ? v.oauth === x.server : v.token === x.kind)), name = s?.label ?? (x.server || kinds.find((k) => k.kind === x.kind)?.label || x.name || x.kind);
  return { key: s?.key ?? (x.server || x.name || x.kind), label: x.scope_key && x.scope_key !== name ? `${name} · ${x.scope_key}` : name };
}
/** 지금 어느 계정으로 쓰나. */
export function accountLine(x: AppAccount): { tone: 'live' | 'watch' | 'off'; text: string } {
  if (x.off) return { tone: 'off', text: ['꺼 둔 앱이라 지금은 쓰지 않아요. 앱을 다시 켜면 이 계정으로 써요', x.own?.account, x.own?.label].filter(Boolean).join(' · ') };
  if (x.own) return { tone: 'live', text: ['에이전트의 계정으로 써요', x.own.account, x.own.label, x.own.last_used_at ? `마지막으로 쓴 날 ${dayLabel(x.own.last_used_at)}` : null].filter(Boolean).join(' · ') };
  if (!x.shared) return { tone: 'off', text: '연결한 계정이 없어 아직 쓰지 못해요' };
  return x.writes > 0 ? { tone: 'watch', text: `워크스페이스 공용 계정으로 읽어요. 바깥에 쓰는 도구 ${x.writes}개는 에이전트의 계정이 있어야 써요` } : { tone: 'live', text: '워크스페이스 공용 계정으로 써요' };
}
/** 누를 수 있는 것 — 로그인한 앱은 계정을 바꾸려면 먼저 끊는다(저장된 로그인이 살아 있으면 창이 열리지 않는다). 꺼 둔 앱은 끊기만 된다. */
export const accountButtons = (x: AppAccount): { drop: boolean; add: string | null } => ({ drop: !!x.own, add: x.off ? null : x.server ? (x.own ? null : '연결하기') : x.own ? '바꾸기' : '토큰 넣기' });
export interface AccountRow { x: AppAccount; key: string; label: string; /** 한 앱이 로그인과 토큰 두 길로 붙어 있어 이름이 같을 때만 — 두 길은 도구가 서로 다르다. */ how: '로그인' | '토큰' | null; line: ReturnType<typeof accountLine> }
/** 손볼 것이 앞에 선다 — 쓰지 못하는 것, 읽기만 되는 것, 되는 것, 꺼 둔 앱. 같으면 이름 차례. */
export function accountRows(xs: readonly AppAccount[], services: readonly Service[], kinds: readonly KeyKind[]): AccountRow[] {
  const RANK = { off: 0, watch: 1, live: 2 } as const, rank = (r: Pick<AccountRow, 'x' | 'line'>): number => (r.x.off ? 3 : RANK[r.line.tone]);
  const rows = xs.map((x) => ({ x, ...appFace(x, services, kinds), line: accountLine(x) })), twice = (label: string): boolean => rows.filter((r) => r.label === label).length > 1;
  return rows.map((r): AccountRow => ({ ...r, how: twice(r.label) ? (r.x.server ? '로그인' : '토큰') : null })).sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label) || (a.how ?? '').localeCompare(b.how ?? ''));
}

export const ACCOUNTS_ABOUT = '슬랙이나 노션 같은 바깥 앱을 이 에이전트가 어느 계정으로 쓰는지 정해요. 이 에이전트에게 일을 맡길 수 있는 사람은 여기 연결한 계정으로 되는 일을 모두 시킬 수 있어요. 그러니 내 계정 말고 에이전트용으로 만든 계정을 연결하세요.';
/** 로그인 창을 열기 전에 묻는 말 — 창에는 지금 브라우저에 로그인된 계정(대개 내 계정)이 그대로 뜬다. */
export const loginAsk = (app: string, agent: string): { title: string; message: string } => ({
  title: `${agent}의 ${app} 계정을 연결할까요?`,
  message: `새 창에서 ${app}에 로그인해요. 이 브라우저에 내 계정이 로그인되어 있으면, 그 창에서 에이전트용 계정으로 바꾼 뒤에 허용하세요. 내 계정으로 허용하면 ${agent}에게 일을 맡길 수 있는 사람이 모두 내 계정으로 읽고 쓸 수 있어요.`,
});
/** 끊기 전에 묻는 말 — 끊은 뒤에 무엇이 남는지까지. */
export function dropAsk(x: AppAccount, app: string, agent: string): { title: string; message: string } {
  const left = !x.shared ? `${agent}${josa(agent, '은', '는')} ${app}${josa(app, '을', '를')} 쓰지 못해요.` : x.writes > 0 ? '워크스페이스 공용 계정으로 읽기만 해요.' : '워크스페이스 공용 계정으로 써요.';
  return { title: `${agent}의 ${app} 계정을 끊을까요?`, message: `${x.off ? '저장해 둔 계정을 지워요. 앱을 다시 켜도 이 계정으로 쓰지 않아요.' : `다음 도구 호출부터 이 계정을 쓰지 않아요. ${left}`}${x.server ? '' : ` 발급한 토큰은 ${app}에서도 지워 주세요.`}` };
}
