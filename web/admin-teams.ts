// admin-teams.ts: 팀 목록과 팀 하나의 옆 창(#1405 W3 에서 admin-members.ts 와 갈라짐 · 새 모양 #6702).
//  팀 정보 · 팀원과 역할 · 팀이 주는 권한을 고친다. 편집은 context 스코프(canContext), 팀이 주는 권한만 관리자(canEdit)다.
//  ⚠ #4233(원준 2026-09-25): 팀이 카테고리를 «소유»하던 개념(소유/이해관계 카테고리)은 폐기했다.
import { api, el, state, toast } from './core.js';
import { sectionHead } from './admin-widgets.js';
import { actions, area, ask, button, check, dialog, draft, failed, group, input, item, loading, none, paint, row, select, tag, value } from './settings-ui.js';
import type { Kid, Opt } from './settings-ui.js';
import { PERMISSION_INFO, PERMISSION_KEYS, ROLE_INFO, levelText, teamAccessText, teamLevelChoices } from './lib/permissions.js';   // #5799 팀이 주는 권한

const TEAM_ROLE_OPTS: Opt[] = [['member', '멤버'], ['lead', '리드'], ['pm', 'PO/PM'], ['dev', '개발'], ['design', '디자인']];
const TEAM_ACCESS_ROLES = ['member', 'admin', 'owner'];

/** 권한 이름 아래에 붙는 짧은 말. 구성원 옆 창(admin-members.ts)과 같은 글을 쓴다. */
/** 좁은 화면에서도 고르는 칸을 이름 옆에 두는 줄(권한 · 팀원처럼 짧은 줄이 여럿인 곳). */
export const slim = (r: HTMLElement): HTMLElement => { r.classList.add('st-x-a-in'); return r; };

export const PERM_SUB: Record<string, string> = {
  content: '지식, 프로젝트, 태스크', pipeline: '수집기, 증류기, 예약, 경보', external: '내 이름으로 메시지와 이슈 보내기', code: '저장소',
  session: 'AI 세션과 브라우저 도구', run: '작업 맡기기와 미리보기', db: '지정된 데이터베이스', admin: '구성원, 팀, 공개범위, 데이터베이스',
  secrets: '서비스 로그인과 접속 토큰', harness: '모든 구성원의 훅, 도구, 스킬',
};

const teamName = (t): string => t.name || t.key;
const personName = (data, id): string => { const m = (data.members || []).find((x) => x.id === id); return m ? (m.display_name || m.id) : id; };

async function teamsPanel(detail, data, opts: any = {}) {
  //  합친 화면(구성원 · 팀)의 가로탭 안에서는 제목을 다시 그리지 않는다(#1085). 새 전체 설정에서는 화면 머리가 이미 이름을 말한다.
  const head = opts.embedded ? null : sectionHead('팀', '');
  const reload = (): Promise<void> => teamsPanel(detail, data, opts);
  if (!detail.childNodes.length) paint(detail, head, loading());
  let teams;
  try { teams = ((await api('/api/ui/teams')) || {}).teams || []; }
  catch (e) { paint(detail, head, failed(e, '팀을 불러오지 못했습니다', reload)); return; }
  const gives = (t): string => teamAccessText({ role: t.access_role, grants: t.access_grants });
  paint(detail, head, group('', null, teams.length ? teams.map((t) => item({
    name: teamName(t), sub: t.description, one: true,
    right: [t.kind === 'group' ? tag('권한 그룹') : null, t.state === 'archived' ? tag('보관됨') : null,
      el('span', { class: 'st-tg st-x-a-hm', title: gives(t) || null, text: t.access_role ? (ROLE_INFO[t.access_role]?.label || t.access_role) + ' 역할' : gives(t) ? '권한 직접 정함' : '주는 권한 없음' }),
      value((t.member_count || 0) + '명', 'num')],
    open: () => { openTeam(t.id, teams, data, reload).catch((e) => toast('팀을 열지 못했습니다. ' + e.message, true)); },
  })) : none('아직 팀이 없습니다')));
  actions(detail, state.admin.canContext ? button('팀 추가', () => addTeam(teams, data, reload), 'primary') : null);
}

/** 이름만으로 만들 때의 영문 이름. 서버는 영문 이름 없이 만들지 않는다. 영문자가 없는 이름이면 team-2 처럼 비어 있는 번호를 쓴다. */
function autoKey(name: string, teams: any[]): string {
  const used = new Set(teams.map((t) => t.key));
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  if (base && !used.has(base)) return base;
  for (let n = base ? 2 : teams.length + 1; ; n++) { const k = (base || 'team') + '-' + n; if (!used.has(k)) return k; }
}

function addTeam(teams: any[], data, reload: () => Promise<void>): void {
  let name = '', key = '';
  const save = async (): Promise<void> => {
    if (!name.trim()) throw new Error('팀 이름을 적어 주세요.');
    const r = await api('/api/ui/teams', { method: 'POST', body: JSON.stringify({ key: key.trim().toLowerCase() || autoKey(name.trim(), teams), name: name.trim(), kind: 'team' }) });
    w.close(); toast('팀을 추가했습니다.');
    await reload();
    if (r?.team?.id) await openTeam(r.team.id, teams, data, reload, 'members');
  };
  const go = button('추가', save, 'primary');
  const w = dialog({ title: '팀 추가', kind: 'small', body: group('', null,
    row('이름', null, input('', (v) => { name = v; }, { placeholder: '예: 고객지원팀', enter: () => go.click() })),
    row('영문 이름', null, input('', (v) => { key = v; }, { placeholder: '비우면 자동으로 정함', mono: true, enter: () => go.click() }))), foot: (close) => [button('취소', close), go] });
  w.root.querySelector('input')?.focus();
}

/** 팀 하나를 고친다. 탭마다 저장이 따로다. 보내지 않은 칸은 서버가 그대로 둔다. */
async function openTeam(id, teams: any[], data, reload: () => Promise<void>, tab?: string): Promise<void> {
  let team = (await api('/api/ui/teams/' + id))?.team;
  if (!team) { toast('팀을 찾을 수 없습니다.', true); return; }
  const canEdit = !!state.admin.canContext;
  const title = el('span', { text: teamName(team) });
  const send = (payload): Promise<any> => api('/api/ui/teams/' + team.id, { method: 'POST', body: JSON.stringify(payload) });
  const saved = async (): Promise<void> => { team = (await api('/api/ui/teams/' + id))?.team || team; title.textContent = teamName(team); await reload(); };
  const mk = (draw: (host: HTMLElement) => void) => (): Kid => { const host = el('div') as HTMLElement; draw(host); return host; };

  const info = (host: HTMLElement): void => {
    if (!canEdit) {
      paint(host, group('', null, row('영문 이름', null, value(team.key)), row('종류', null, value(team.kind === 'group' ? '권한 그룹' : '소속 팀')),
        row('리드', null, value(team.lead_member_id ? personName(data, team.lead_member_id) : '없음')), row('하는 일', null, value(team.description || '없음')),
        team.body_md?.trim() ? row('팀의 AI가 읽을 지침', { wide: true }, el('div', { class: 'st-x-a-pre', text: team.body_md.trim() })) : null));
      return;
    }
    const d = draft(host, { name: team.name || '', key: team.key || '', kind: team.kind === 'group' ? 'group' : 'team', description: team.description || '', body_md: team.body_md || '' }, {
      check: (c) => (c.key.trim() ? null : '영문 이름을 적어 주세요.'),
      save: async (_p, c) => { await send({ key: c.key.trim().toLowerCase(), name: c.name.trim(), description: c.description.trim(), body_md: c.body_md, kind: c.kind }); await saved(); },
      redraw: () => draw(),
    });
    const draw = (): void => paint(host, group('', null,
      row('이름', null, input(d.cur.name, (v) => d.set({ name: v }))),
      row('영문 이름', { help: '영문 소문자와 숫자, 줄표를 쓸 수 있습니다. 예: product-core' }, input(d.cur.key, (v) => d.set({ key: v }), { mono: true })),
      row('종류', { help: '권한 그룹은 데이터베이스 조회처럼 접근을 묶으려고 만든 팀입니다. 구성원의 프로필에는 소속으로 보이지 않습니다.' }, select([['team', '소속 팀'], ['group', '권한 그룹']], d.cur.kind, (v) => d.set({ kind: v }), { width: 260 })),
      row('하는 일', null, input(d.cur.description, (v) => d.set({ description: v }), { placeholder: '한 줄 설명' })),
      row('팀의 AI가 읽을 지침', { wide: true }, area(d.cur.body_md, (v) => d.set({ body_md: v }), { rows: 5, placeholder: '이 팀의 AI 세션이 시작될 때마다 읽습니다' }))),
    group('', null, row('팀 삭제', null, button('삭제', remove, 'danger'))));
    draw();
  };
  const remove = async (): Promise<void> => {
    if (!await ask({ title: '팀을 삭제할까요?', body: '팀이 주던 권한도 없어집니다. 팀원의 계정과 자료는 남습니다.', yes: '삭제', danger: true })) return;
    await api('/api/ui/teams/' + team.id + '/delete', { method: 'POST' });
    w.close(); toast('팀을 삭제했습니다.'); await reload();
  };

  const members = (host: HTMLElement): void => {
    //  고른 사람과 역할. 리드는 따로 고르지 않고 역할이 «리드» 인 첫 팀원이 된다.
    const from: Record<string, string> = Object.fromEntries((team.members || []).map((m) => [m.member_id, m.role || 'member']));
    if (!canEdit) {
      paint(host, group('', null, Object.keys(from).length ? (team.members || []).map((m) => row(m.display_name || m.member_id, null, value((TEAM_ROLE_OPTS.find(([k]) => k === m.role) || ['', m.role || '멤버'])[1]))) : none('팀원 없음')));
      return;
    }
    const people = (data.members || []).filter((m) => (m.kind || 'human') === 'human');
    const d = draft(host, { pick: from }, {
      save: async (_p, c) => {
        //  서버는 받은 명단으로 통째로 바꾼다. 이 목록에 보이지 않는 팀원(AI 구성원)도 함께 보내야 빠지지 않는다.
        const picked = Object.entries(c.pick).map(([member_id, role]) => ({ member_id, role }));
        const leadM = picked.find((m) => m.role === 'lead');
        await send({ lead_member_id: leadM ? leadM.member_id : null });
        await api('/api/ui/teams/' + team.id + '/members', { method: 'POST', body: JSON.stringify({ members: picked }) });
        await saved();
      },
      redraw: () => draw(),
    });
    const put = (mid: string, role: string | null): void => { const pick = { ...d.cur.pick }; if (role) pick[mid] = role; else delete pick[mid]; d.set({ pick }); };
    const draw = (): void => paint(host, group('', null, people.length ? people.map((m) => {
      const nm = m.display_name || m.id, on = !!d.cur.pick[m.id];
      return slim(row(check(nm, on, (v) => { put(m.id, v ? 'member' : null); draw(); }), null, (m.state || 'active') === 'active' ? null : tag('비활성'), select(TEAM_ROLE_OPTS, d.cur.pick[m.id] || 'member', (v) => put(m.id, v), { label: nm + '의 역할', width: 120, disabled: !on })));
    }) : none('구성원이 없습니다')));
    draw();
  };

  const access = (host: HTMLElement): void => {
    //  이 팀의 구성원 전원이 함께 받는 권한이다. 관리자가 아닌 사람의 저장이 건드리지 않게 관리자만 보낸다(서버도 거절한다).
    const canAccess = !!state.admin.canEdit;
    const d = draft(host, { role: TEAM_ACCESS_ROLES.includes(team.access_role) ? String(team.access_role) : '', grants: { ...(team.access_grants || {}) } as Record<string, string> }, {
      save: async (_p, c) => { await send({ ...(canAccess ? { access_role: c.role || null, access_grants: { ...c.grants } } : {}) }); await saved(); },
      redraw: () => draw(),
    });
    const put = (pk: string, lv: string): void => { const grants = { ...d.cur.grants }; if (lv) grants[pk] = lv; else delete grants[pk]; d.set({ grants }); };
    const draw = (): void => paint(host,
      group('', null, row('역할', { help: '이 팀의 구성원 전원이 함께 받습니다. 역할이 있는 구성원에게만 더해지고, 옛 권한을 쓰는 구성원에게는 효과가 없습니다.' + (canAccess ? '' : ' 관리자만 바꿀 수 있습니다.') },
        select([['', '없음'], ...TEAM_ACCESS_ROLES.map((rk): Opt => [rk, ROLE_INFO[rk].label])], d.cur.role, (v) => d.set({ role: v }), { label: '팀이 주는 역할', width: 120, disabled: !canAccess }))),
      group('권한', null, PERMISSION_KEYS.map((pk) => slim(row(PERMISSION_INFO[pk].label, { sub: PERM_SUB[pk] },
        select([['', '없음'], ...teamLevelChoices(pk).map((lv): Opt => [lv, levelText(pk, lv)])], d.cur.grants[pk] || '', (v) => put(pk, v), { label: PERMISSION_INFO[pk].label + ' 팀 권한', width: 120, disabled: !canAccess }))))));
    draw();
  };

  const w = dialog({ title, kind: 'side', tab, tabs: [
    { key: 'info', label: '정보', body: mk(info) }, { key: 'members', label: '팀원', body: mk(members) }, { key: 'access', label: '팀이 주는 권한', body: mk(access) }] });
}

export { teamsPanel };
