// admin-tokens.ts — #1405 W3: admin-members.ts 분할 ②.
//  내 프로필 편집 + 액세스 토큰 발급·폐기 패널.
import { api, el, state, toast } from './core.js';
import { ask, button, copy, draft, group, input, mono, pager, paint, row, search, segment, select, table, when } from './settings-ui.js';
import type { Opt } from './settings-ui.js';
import { loadAdmin } from './admin-rerender.js';
import { sectionHead } from './admin-widgets.js';

// ── 조직 정보 ──
//  표시명은 화면 · 알림 · AI 에 전달되는 글이 쓰는 조직 이름이다(비면 워크스페이스 이름). 셀프호스트 기본 워크스페이스는 이름을 바꾸면
//   표시명도 함께 바뀐다(v2/ws-settings.ts, #5524). 그래서 저장할 때 **바뀐 칸만** 보낸다. 세 칸을 다 보내면 같은 저장 줄에서 함께
//   저장한 새 이름을 옛 표시명이 되돌린다.
const TIMEZONES: Array<[string, string]> = [['Asia/Seoul', '서울 (기본)'], ['Asia/Tokyo', '도쿄'], ['Asia/Singapore', '싱가포르'], ['Europe/London', '런던'],
  ['America/New_York', '뉴욕'], ['America/Los_Angeles', '로스앤젤레스'], ['UTC', 'UTC']];
/** 자주 쓰는 시간대를 먼저 놓고 나머지는 표준 이름 그대로 뒤에 둔다. 목록에 없는 저장값도 잃지 않는다. */
function timezones(cur: string): Array<[string, string]> {
  const rest: string[] = (Intl as any).supportedValuesOf?.('timeZone') || [];
  return [...TIMEZONES, ...[...new Set([cur, ...rest])].filter((z) => !TIMEZONES.some(([v]) => v === z)).map((z): [string, string] => [z, z])];
}
function profileEditor(detail, data) {
  const disabled = !state.admin.canEdit, p = data.profile || {};
  const d = draft(detail, { display_name: p.display_name || '', timezone: p.timezone || 'Asia/Seoul', gateway_url: p.gateway_url || '' }, {
    save: async (patch) => {
      const body = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, String(v).trim()]));
      data.profile = (await api('/api/ui/org/profile', { method: 'POST', body: JSON.stringify(body) })).profile;
    },
    redraw: () => draw(),
  });
  const draw = () => paint(detail, sectionHead('조직 정보', ''), group('', { cls: 'st-x-gen-a' },
    row('조직 표시명', { help: '화면과 알림, AI에 전달되는 글에 쓰는 조직 이름입니다. 비우면 워크스페이스 이름을 씁니다.' }, input(d.cur.display_name, (v) => d.set({ display_name: v }), { disabled })),
    row('시간대', { help: '예약 작업과 통계, 새로 여는 세션의 시각이 이 시간대를 따릅니다.' }, select(timezones(d.cur.timezone), d.cur.timezone, (v) => d.set({ timezone: v }), { width: 260, disabled })),
    row('접속 주소', { help: '바꾸면 모든 구성원이 새 주소로 들어와야 합니다. 구성원 컴퓨터는 라이블리를 다시 설치한 뒤부터 새 주소를 씁니다.' }, input(d.cur.gateway_url, (v) => d.set({ gateway_url: v }), { placeholder: 'https://', width: 300, disabled }))));
  draw();
}

// ── 접속 토큰: 발급 · 누가 접속할 수 있는지 · 접속 해제. 관리자만 ──
/** 옛 권한(scope)의 이름. 구성원 옆 창(admin-members.ts)과 같은 글을 쓴다. 서버 SCOPES(capabilities/scopes.ts)와 짝이다. */
export const SCOPE_LABEL: Record<string, string> = { items: '아이템 조회', context: '컨텍스트', memory: '지식과 메모리', db: 'DB 조회', code: '코드 도구', admin: '관리자', runtime: '런타임' };
/** 무엇이 만든 토큰인가. 이름표 앞머리는 서버가 발급할 때 붙인다. */
const TOKEN_KIND: ReadonlyArray<readonly [RegExp, string]> = [[/^session-/, '세션이 만든 토큰'], [/^agent-(job|run):/, 'AI 작업이 만든 토큰'], [/^app(-server(-fn)?)?:/, '앱이 만든 토큰'], [/^node:/, '컴퓨터를 연결하는 토큰'], [/^ws-link:/, '다른 팀을 연결하는 토큰']];

function tokensPanel(detail, data) {
  const gw = (data.profile.gateway_url || window.location.origin).replace(/\/mcp$/, '').replace(/\/$/, '');
  const members = data.members || [], names = new Map<string, string>(members.map((m) => [m.id, m.display_name || m.id]));
  let tokens = data.tokens || [], dead = false, q = '', from = 0, size = Number(localStorage.getItem('adm:tokPer')) || 10;
  let who = '', made: { name: string; token: string } | null = null;
  const owner = (t): string => names.get(t.member_id || t.user_id) || t.user_id || '이름 없음';
  const kind = (t): string => TOKEN_KIND.find(([re]) => re.test(t.label || ''))?.[1] || (t.label && t.label !== owner(t) ? t.label : '관리자가 발급한 토큰');
  const scopeNames = (xs: string[]): string[] => xs.map((x) => SCOPE_LABEL[x] || x);
  //  구성원 권한을 따르는 토큰(#2174 세션 · 박스 = 'all' · #5712 로그인 토큰 = 'safe')의 scopes 는 «발급 때 무엇이었나» 기록일 뿐이라 그대로
  //   보여 주면 지금 권한과 다르게 읽힌다. 로그인 토큰은 관리 권한(admin · runtime)을 발급 때 실은 것만 쓰므로 그것도 말한다.
  const access = (t): string => {
    const sc: string[] = t.scopes || [], ctl = scopeNames(sc.filter((x) => x === 'admin' || x === 'runtime'));
    if (t.follows_member === 'all') return '구성원 권한을 따름';
    if (t.follows_member === 'safe') return '구성원 권한을 따름 (' + (ctl.length ? ctl.join(', ') + ' 포함' : '관리 권한 제외') + ')';
    return sc.length > 3 ? scopeNames(sc.slice(0, 3)).join(', ') + ' 외 ' + (sc.length - 3) + '개' : scopeNames(sc).join(', ') || '권한 없음';
  };
  const day = (at): string => (at ? String(at).slice(0, 10) : '모름');

  const issueBox = el('div', { class: 'st-x-a-iss' }) as HTMLElement, bar = el('div', { class: 'st-bar' }) as HTMLElement, list = el('div') as HTMLElement;
  const mint = async (): Promise<void> => {
    const name = names.get(who) || who;
    const r = await api('/api/ui/org/token', { method: 'POST', body: JSON.stringify({ userId: who, memberId: who, label: name }) });
    made = { name, token: r.token };
    drawIssue(); toast(name + '의 토큰을 발급했습니다.');
    await fresh();
  };
  const drawIssue = (): void => paint(issueBox, group('', null,
    row('토큰 발급', { help: '구성원의 AI와 lively 명령이 라이블리에 접속할 때 씁니다. 웹 로그인에는 필요하지 않습니다.' },
      select([['', '구성원 고르기'], ...members.map((m): Opt => [m.id, m.display_name || m.id])], who, (v) => { who = v; drawIssue(); }, { label: '토큰을 받을 구성원', width: 190 }),
      button('발급', mint, 'primary', { disabled: !who })),
    made ? row(made.name + '의 새 토큰', { wide: true, sub: '지금만 볼 수 있습니다. 비밀번호처럼 본인에게만 전달하세요.',
      help: ['받은 사람은 ', el('a', { href: gw + '/ui/', target: '_blank', rel: 'noopener', text: gw + '/ui/' }), ' 로그인 화면에서 [토큰으로 로그인]을 눌러 붙여 넣습니다. 터미널에서 쓰려면 사용 가이드의 시작하기를 따르세요.'] },
    el('div', { class: 'st-x-a-key' }, mono(made.token), copy(made.token))) : null));

  const revoke = async (t): Promise<void> => {
    if (!await ask({ title: '이 토큰의 접속을 해제할까요?', body: '바로 접속할 수 없게 되고 되살릴 수 없습니다. 필요하면 새로 발급합니다.', yes: '해제', danger: true })) return;
    //  #2646: 응답을 읽는다. 서버는 «이번에 껐다»(revoked)와 «이미 꺼져 있었다» 를 구분해 답한다. 안 꺼졌는데 꺼졌다고 말하지 않게.
    const r = await api('/api/ui/org/token/revoke', { method: 'POST', body: JSON.stringify({ tokenHash: t.token_hash }) });
    toast(r && r.revoked === false ? '이미 해제돼 있던 토큰입니다.' : '접속을 해제했습니다.');
    await fresh();
  };
  /** 새 명단으로 목록만 다시 그린다. 찾던 말과 보던 쪽은 그대로다. */
  const fresh = async (): Promise<void> => { await loadAdmin(true); tokens = state.admin.data?.tokens || []; drawBar(); drawList(); };

  const drawBar = (): void => {
    const n = tokens.filter((t) => t.revoked_at).length, say = (v: number): string => v.toLocaleString('ko-KR');
    paint(bar, segment([['', '사용 중 ' + say(tokens.length - n)], ['dead', '해제됨 ' + say(n)]], dead ? 'dead' : '', (v) => { dead = v === 'dead'; from = 0; drawList(); }, { label: '토큰 상태' }),
      el('span', { class: 'st-end' }, search('이름, 권한으로 찾기', (v) => { q = v; from = 0; drawList(); }, q)));
  };
  const drawList = (): void => {
    const k = q.trim().toLowerCase();
    const hit = tokens.filter((t) => !!t.revoked_at === dead && (!k || [t.label, t.user_id, owner(t), kind(t), access(t), (t.scopes || []).join(' ')].some((v) => String(v || '').toLowerCase().includes(k))));
    if (from >= hit.length) from = Math.max(0, Math.floor((hit.length - 1) / size) * size);
    paint(list, group('', null, table([
      { name: '누구', cell: (t: any) => el('div', {}, el('div', { text: owner(t) }), el('div', { class: 'st-rd', title: t.label || null, text: kind(t) })) },
      { name: '권한', cell: (t: any) => el('span', { title: scopeNames(t.scopes || []).join(', ') || null, text: access(t) }) },
      { name: '발급', cell: (t: any) => el('span', { class: 'st-x-a-day', text: day(t.created_at) }) },
      { name: '마지막 사용', cell: (t: any) => when(t.last_used_at, '없음') },
      dead ? { name: '해제', cell: (t: any) => el('span', { class: 'st-x-a-day', text: day(t.revoked_at) }) }
        : { name: '', num: true, cell: (t: any) => button('해제', () => revoke(t), '', { label: owner(t) + '의 토큰 해제' }) },
    ], hit.slice(from, from + size), { empty: k ? '찾는 토큰이 없습니다' : dead ? '해제한 토큰이 없습니다' : '발급한 토큰이 없습니다' }),
    pager({ from, size, total: hit.length, sizes: [10, 20, 50, 100], go: (f, s) => { if (s !== size) localStorage.setItem('adm:tokPer', String(s)); from = f; size = s; drawList(); } })));
  };
  drawIssue(); drawBar(); drawList();
  detail.replaceChildren(sectionHead('접속 토큰', ''), issueBox, bar, list);
}

export { profileEditor, tokensPanel };
