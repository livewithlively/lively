// admin-members.ts: 구성원 명부 · 한 명의 옆 창 · 구성원 추가 · 옛 권한 전환 · AI 실행 계정(#1313 R39 에서 갈라짐 · 새 모양 #6702).
//  ⚠ 저장이 서버와 맺은 약속 셋을 **그대로** 지킨다. 손대지 마라:
//   ① scopes 보존: 체크 목록(SCOPE_LABEL)에 없는 옛 권한도 payload 에 실어 되돌려 보낸다(accessBody).
//      목록이 서버 SCOPES 보다 좁아지는 순간, 안 보이던 권한이 저장 한 번에 조용히 드롭되기 때문이다.
//   ② identities 미전송: 외부 계정은 여기서 **보내지 않는다**. 서버(org_member_upsert)가 undefined 를 «미변경» 으로 읽어 보존한다.
//      외부 계정 연결의 편집 SoT 는 외부 앱의 구성원 매핑이다(#837).
//   ③ body_md 미전송: 구성원의 AI 개인화 글(개인 레이어)을 관리자가 보고 고치는 칸은 뺐다(원준 2026-12-24). 보내지 않으므로 저장된 글은 그대로다.
//  저장 · 제거 뒤에는 셸(admin.ts) 역호출이 아니라 R37 의 rerenderPanel 레지스트리로 명부를 다시 그린다(셸 ↔ 패널 순환 절단).
import { api, el, profileAvatar, state, toast } from './core.js';
import { loadAdmin, rerenderPanel } from './admin-rerender.js';
import { PERM_SUB, slim } from './admin-teams.js';
import { SCOPE_LABEL } from './admin-tokens.js';
import { SEAT_STATE_TEXT, seatPlaces } from './lib/ai-service-seat.js';
import { effectiveGrants, gainText, legacyCount, lossText, migrationSummary, planTargetText, sourceTexts } from './lib/permissions.js';   // #5799 옛 권한 전환
import { CUSTOM_CHOICE, LEGACY_CHOICE, MEMBER_DEFAULT_ROLE, PERMISSION_KEYS, PERMISSION_INFO, ROLE_GRANTS, ROLE_INFO, accessChoiceOf, accessChoices, accessPayload, extraChoices, extrasForChoice, levelText, roleOfChoice, suggestRole } from './lib/permissions.js';   // #5799 역할 · 권한
import type { Grants, Level } from './lib/permissions.js';
import { actions, ask, button, check, clip, copy, dialog, draft, failed, fold, group, input, item, loading, menu, mono, none, notice, paint, row, search, select, status, tag, toggle, value } from './settings-ui.js';
import type { Kid, Opt, Tone } from './settings-ui.js';
import { workspaceSeat } from './v2/ws-people.js';

const post = (path: string, body: unknown): Promise<any> => api(path, { method: 'POST', body: JSON.stringify(body) });
const nameOf = (m): string => m.display_name || m.id;
const myId = (): string => String((state.me as any)?.userId || '');
const face = (m): HTMLElement => profileAvatar(m.avatar || null, nameOf(m), m.id, 'st-pf st-x-a-pf', { char: m.avatar_char, color: m.avatar_color });
const KINDS: Opt[] = [['human', '사람'], ['agent', 'AI'], ['system', '시스템']];
const STATES: Opt[] = [['active', '활성'], ['inactive', '비활성']];
const textOf = (opts: Opt[], k: string): string => opts.find(([v]) => v === k)?.[1] || k;
/** 명부 한 줄에 적는 역할. */
function roleName(m): string {
  const c = accessChoiceOf(m);
  return c === CUSTOM_CHOICE ? '권한 직접 정함' : c ? ROLE_INFO[c].label : (m.scopes || []).length ? '옛 권한' : '권한 없음';
}

// ── 명부 ──
function membersEditor(detail, data) {
  const canEdit = state.admin.canEdit;
  const members = data.members || [];
  const line = (m): HTMLElement => item({
    icon: face(m), name: m.id === myId() ? el('span', {}, nameOf(m) + ' ', tag('나')) : nameOf(m), sub: canEdit ? m.email : null, one: true,
    right: [(m.state || 'active') !== 'active' ? status('비활성') : null, canEdit ? el('span', { class: 'st-tg st-x-a-hm', text: m.hasToken ? '토큰 있음' : '토큰 없음' }) : null,
      canEdit || m.role ? value(roleName(m)) : null],
    open: canEdit ? () => openMemberModal(m, data, detail) : undefined });
  //  #3872: 사람 수는 «자기 계정으로 들어오는 사람» 만 센다. 명부에는 매니지드 운영 계정 · 세션 호스트 · AI · 연결한 앱이 미러한 사람 행이
  //   함께 있어 행 수가 사람 수가 아니다. 사람 판정은 서버 표식(is_person)만 쓴다.
  const people = members.filter((m) => m.is_person && m.state === 'active').length;
  const off = members.filter((m) => m.is_person && m.state !== 'active').length;
  const human = (m): boolean => (m.kind || 'human') === 'human';
  const rest: Array<[string, any[]]> = [['로그인 계정이 없는 사람', members.filter((m) => human(m) && !m.is_person)], ['AI와 시스템 계정', members.filter((m) => !human(m))]];

  //  옛 방식(scope)으로 권한을 받는 구성원이 남아 있을 때만 관리자에게 역할로 옮기는 줄을 보여 준다(#5799). 0명이면 아무것도 없다.
  const legacy = canEdit ? legacyCount(members) : 0;
  const legacyNote = legacy ? group('', null, item({ name: '옛 권한 전환', right: value(legacy + '명', 'mut'), open: () => openRoleMigration(detail) })) : null;

  const list = el('div') as HTMLElement;
  const draw = (): void => {
    const q = (state.admin.memberSearch || '').trim().toLowerCase();
    const hit = (m): boolean => !q || [m.display_name, m.nickname, m.id, m.email, textOf(KINDS, m.kind || 'human')].filter(Boolean).join(' ').toLowerCase().includes(q);
    const main = members.filter((m) => human(m) && m.is_person && hit(m)), more = rest.map(([t, l]): [string, any[]] => [t, l.filter(hit)]).filter(([, l]) => l.length);
    paint(list,
      main.length || !more.length ? group('사람', { note: people + '명' + (off ? ', 비활성 ' + off + '명' : '') }, main.length ? clip(main.map(line), 30) : none(q ? '찾는 사람이 없습니다' : '없음')) : null,
      //  찾는 중에는 접지 않는다. 맞는 사람이 접힌 칸 안에 숨지 않게.
      more.map(([t, l]) => (q ? group(t, null, clip(l.map(line))) : fold(t, l.length + '명', () => clip(l.map(line))))),
      legacyNote);
  };
  draw();
  paint(detail, el('div', { class: 'st-bar' }, search('이름, 이메일로 찾기', (v) => { state.admin.memberSearch = v; draw(); }, state.admin.memberSearch || '')), list);
  actions(detail, canEdit ? button('구성원 추가', () => { location.hash = '#/system/member-add'; }, 'primary') : null);
}

// ── 구성원 한 명의 값: 기본 정보와 권한. 옆 창과 추가 창이 같은 칸을 쓴다 ──
interface Base { display_name: string; nickname: string; email: string; kind: string; state: string }
interface Access { choice: string; extras: Grants; scopes: string[] }
const baseOf = (m): Base => ({ display_name: m.display_name || '', nickname: m.nickname || '', email: m.email || '', kind: m.kind || 'human', state: m.state || 'active' });
//  새 구성원은 기본 역할이 골라져 있다. 역할이 이미 주는 것은 개인 권한이 아니라서 처음부터 덜어 낸다.
const accessOf = (m, isNew: boolean): Access => {
  const choice = isNew && !m.role ? MEMBER_DEFAULT_ROLE : accessChoiceOf(m);
  return { choice, extras: extrasForChoice(choice, m.role ? m.grants : {}), scopes: [...(m.scopes || [])] };
};
const trimmed = (o: Partial<Base>): Partial<Base> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v).trim()]));
/**
 * 저장할 권한. 역할 방식이면 역할과 개인 권한만 보낸다(scopes 는 서버가 그 사본으로 정한다. 함께 보내면 거절된다).
 *  옛 권한 그대로면(이미 옛 방식인 구성원만 고를 수 있다) 체크한 것에 **목록에 없는 기존 권한을 더해** 보낸다.
 */
const accessBody = (m, v: Access): Record<string, unknown> => accessPayload(v.choice, v.extras) ?? {
  scopes: [...Object.keys(SCOPE_LABEL).filter((sk) => v.scopes.includes(sk)), ...(m.scopes || []).filter((sk) => !(sk in SCOPE_LABEL))],
};

const baseRows = (v: Base, set: (p: Partial<Base>) => void): Kid[] => [
  row('이름', null, input(v.display_name, (x) => set({ display_name: x }))),
  row('닉네임', { help: '활동 기록에 보이는 이름입니다. 비우면 이름을 씁니다.' }, input(v.nickname, (x) => set({ nickname: x }), { placeholder: '선택' })),
  row('이메일', { help: '로그인할 때 쓰는 주소입니다.' }, input(v.email, (x) => set({ email: x }), { kind: 'email', placeholder: 'name@example.com' })),
  row('종류', null, select(KINDS, v.kind, (x) => set({ kind: x }), { width: 120 })),
  row('상태', { help: '비활성으로 바꾸면 로그인할 수 없습니다. 만든 자료는 남습니다.' }, select(STATES, v.state, (x) => set({ state: x }), { width: 120 })),
];

/** 역할과 권한 10개(#5799). 권한마다 지금 수준과 그것이 어디서 왔는지(개인 권한 · 소속 팀)를 함께 보인다. */
function accessRows(m, v: Access, isNew: boolean, set: (p: Partial<Access>) => void): Kid[] {
  const rk = roleOfChoice(v.choice), custom = v.choice === CUSTOM_CHOICE;
  const word = (ck: string): string => (ck === LEGACY_CHOICE ? '옛 권한 그대로' : ck === CUSTOM_CHOICE ? '직접 고르기' : ROLE_INFO[ck].label);
  const pick = select(accessChoices(m, isNew).map((ck): Opt => [ck, word(ck)]), v.choice, (ck) => set({ choice: ck, extras: extrasForChoice(ck, v.extras) }), { width: 150 });
  if (!rk) {
    const near = suggestRole(v.scopes);
    return [
      group('', null, row('역할', { help: '권한을 하나씩 고르던 예전 방식입니다. 역할로 바꾸면 보기와 고치기를 따로 줄 수 있고, 데이터베이스는 지정한 사람만 조회합니다.' },
        button(ROLE_INFO[near].label + ' 역할로 바꾸기', () => set({ choice: near, extras: {} })), pick)),
      group('옛 권한', null, el('div', { class: 'st-rw' }, el('div', { class: 'st-cks' },
        ...Object.entries(SCOPE_LABEL).map(([sk, label]) => check(label, v.scopes.includes(sk), (on) => set({ scopes: on ? [...v.scopes, sk] : v.scopes.filter((x) => x !== sk) })))))),
    ];
  }
  const own = { role: rk, grants: v.extras }, all = { ...own, team_access: m.team_access || [] };
  const mine = effectiveGrants(own), eff = effectiveGrants(all);
  return [
    group('', null, row('역할', { help: custom ? '권한을 하나씩 정합니다. 맥락 보기는 모든 구성원에게 있어 뺄 수 없습니다.' : ROLE_INFO[rk].definition },
      Object.keys(v.extras).length ? button('기본값으로', () => set({ extras: {} })) : null, pick)),
    group('권한', { help: '역할이 주는 권한보다 더 줄 때 고릅니다.' + (all.team_access.length ? ' 소속 팀이 주는 권한은 팀 화면에서 바꿉니다.' : '') }, PERMISSION_KEYS.map((pk) => {
      const more = extraChoices(rk, pk), base = levelText(pk, ROLE_GRANTS[rk][pk]), label = PERMISSION_INFO[pk].label;
      return slim(row(label, { sub: PERM_SUB[pk] },
        eff[pk] !== mine[pk] ? tag(sourceTexts(all, pk).join(', ') + ': ' + levelText(pk, eff[pk])) : v.extras[pk] ? tag('개인 권한') : null,
        more.length ? select([['', base], ...more.map((lv): Opt => [lv, levelText(pk, lv)])], v.extras[pk] || '', (lv) => {
          const extras = { ...v.extras }; if (lv) extras[pk] = lv as Level; else delete extras[pk];
          set({ extras });
        }, { label: label + ' 권한', width: 110 }) : el('span', { class: 'st-tx st-x-a-lv', text: base })));
    })),
  ];
}

// ── 구성원 한 명의 옆 창: 기본 정보 · 권한 · 계정. m 이 없으면 구성원 추가 창이다 ──
function openMemberModal(m, data, detail) {
  if (!m) { openMemberAdd(data, detail); return; }
  const now = (): any => ((state.admin.data && state.admin.data.members) || []).find((x) => x.id === m.id) || m;
  const title = el('span', { text: nameOf(m) });
  const refresh = async (): Promise<void> => { await loadAdmin(true); title.textContent = nameOf(now()); rerenderPanel(detail, 'members-list', state.admin.data); };
  //  명부를 통째로 다시 받는 데는 몇 초가 걸린다. 서버가 답한 값을 먼저 보이고, 뒤의 명부는 이어서 맞춘다.
  const save = async (body: Record<string, unknown>): Promise<void> => {
    const r = await post('/api/ui/org/member', { id: m.id, ...body });
    Object.assign(now(), r?.member || {});
    title.textContent = nameOf(now());
    refresh().catch((e) => toast('구성원 목록을 다시 불러오지 못했습니다. ' + e.message, true));
  };
  const mk = (draw: (host: HTMLElement) => void) => (): Kid => { const host = el('div') as HTMLElement; draw(host); return host; };

  const base = (host: HTMLElement): void => {
    const d = draft(host, baseOf(now()), { save: (patch) => save(trimmed(patch)), redraw: () => draw() });
    const draw = (): void => { const x = now(), ids = x.identities || []; paint(host, group('', null, baseRows(d.cur, (p) => d.set(p))), group('', null,
      row('아이디', { help: '바꿀 수 없습니다. 기록과 토큰이 이 이름으로 이어집니다.' }, mono(x.id)),
      row('접속 토큰', null, value(x.hasToken ? '있음' : '없음')),
      row('외부 계정', { help: 'AI가 슬랙 메시지나 이슈를 쓴 사람을 알아볼 때 씁니다. 외부 앱 화면에서 그 앱의 사용자 목록을 보고 고릅니다.',
        sub: ids.map((i) => el('div', { text: (SYSTEMS[i.system] || i.system) + ' ' + (i.email || i.external_id || '') })) }, ids.length ? null : value('없음', 'mut'),
      button('연결', () => { w.close(); location.hash = '#/system/connectors'; }, '', { label: '외부 계정 연결' })))); };
    draw();
  };
  const access = (host: HTMLElement): void => {
    const d = draft(host, accessOf(now(), false), { save: (_p, cur) => save(accessBody(now(), cur)), redraw: () => draw() });
    const draw = (): void => paint(host, ...accessRows(now(), d.cur, false, (p) => { d.set(p); draw(); }));
    draw();
  };
  const account = (host: HTMLElement): void => {
    const x = now(), me = x.id === myId(), human = (x.kind || 'human') === 'human';
    const last = row('구성원 제거', me ? { sub: '본인은 제거할 수 없습니다' } : null, button('제거', async () => {
      if (!await ask({ title: nameOf(x) + '님을 제거할까요?', body: '계정 기록을 지웁니다. 되돌리려면 다시 추가해야 합니다.', yes: '제거', danger: true })) return;
      await post('/api/ui/org/member/remove', { id: x.id });
      w.close(); toast('제거했습니다.'); await refresh();
    }, 'danger', { disabled: me }));
    paint(host, group('', null, human ? row('비밀번호', x.email ? null : { sub: '이메일을 넣어야 만들 수 있습니다' }, button('임시 비밀번호 만들기', async () => {
      if (!await ask({ title: '임시 비밀번호를 만들까요?', body: '지금 비밀번호로는 로그인할 수 없게 됩니다.', yes: '만들기' })) return;
      const r = await post('/api/ui/org/member/reset-password', { id: x.id });
      loginInfo(x.email, r.password, data);
    }, '', { disabled: !x.email })) : null, last));
    //  이 워크스페이스의 명부는 따로 있다(부르기 · 빼기). 읽히면 그 줄을 끼운다. 기본 워크스페이스에는 명부가 없어 줄도 없다.
    if (human) void workspaceSeat(x).then((s) => { if (s && last.isConnected) last.before(row('워크스페이스', null, value(s.role, 'mut'), s.remove ? button('빼기', async () => {
      if (!await ask({ title: nameOf(x) + '님을 워크스페이스에서 뺄까요?', body: '더는 들어올 수 없습니다. 만든 자료는 남습니다.' + (s.last ? ' 둘만 남은 팀이라 다시 개인 워크스페이스가 됩니다.' : ''), yes: '빼기', danger: true })) return;
      await s.remove?.();
      w.close(); toast('워크스페이스에서 뺐습니다.'); await refresh();
    }, '', { label: '워크스페이스에서 빼기' }) : null)); }, () => { if (last.isConnected) last.before(row('워크스페이스', null, value('불러오지 못했습니다', 'bad'))); });
  };
  const w = dialog({ title, kind: 'side', tabs: [{ key: 'base', label: '기본 정보', body: mk(base) }, { key: 'access', label: '권한', body: mk(access) }, { key: 'account', label: '계정', body: mk(account) }] });
}
const SYSTEMS: Record<string, string> = { slack: '슬랙', github: '깃허브', gitlab: '깃랩', notion: '노션', google: '구글', gmail: '지메일', linear: '리니어', clickup: '클릭업', figma: '피그마', discord: '디스코드', outlook: '아웃룩', onedrive: '원드라이브', dropbox: '드롭박스', gcalendar: '구글 캘린더', zotero: 'Zotero', lvly_account: '라이블리 계정', oidc: '회사 계정' };

/** 구성원 추가 창. */
function openMemberAdd(data, detail): void {
  const blank = { id: '', kind: 'human', display_name: '', email: '', identities: [], state: 'active', role: MEMBER_DEFAULT_ROLE, grants: {} };
  const host = el('div') as HTMLElement;
  const save = memberForm(host, blank, data, detail, true, { foot: false, onSaved: () => { w.close(); toast('구성원을 추가했습니다.'); } });
  const w = dialog({ title: '구성원 추가', kind: 'side', body: host, foot: (close) => [button('취소', close), button('추가', save, 'primary')] });
  host.querySelector('input')?.focus();
}

/** 받을 사람에게 줄 로그인 정보. 임시 비밀번호는 서버가 한 번만 돌려준다. */
function loginInfo(email: string, password: string, data): void {
  const url = ((data && data.profile && data.profile.gateway_url) || location.origin).replace(/\/mcp$/, '').replace(/\/$/, '') + '/ui/';
  dialog({ title: '구성원에게 보낼 로그인 정보', kind: 'small', help: '처음 로그인하면 새 비밀번호를 정합니다. 컴퓨터의 AI까지 쓰려면 사용 가이드의 시작하기에서 설치 명령을 만들면 됩니다.', body: [
    group('', null, row('접속 주소', null, value(url)), row('이메일', null, email ? value(email) : value('이메일을 넣어야 로그인할 수 있습니다', 'warn')), row('임시 비밀번호', null, mono(password), copy(password))),
    value('이 창을 닫으면 비밀번호를 다시 볼 수 없습니다.', 'mut')],
  foot: (close) => [copy([url, email, password].filter(Boolean).join('\n'), '모두 복사'), button('닫기', close, 'primary')] });
}

/** 관리자가 아닌 사람에게 보이는 요약. 이메일 · 권한은 서버가 이미 가린다. */
function memberRead(root, m) {
  paint(root, group(nameOf(m), null, row('종류', null, value(textOf(KINDS, m.kind || 'human'))), row('상태', null, value(textOf(STATES, m.state || 'active')))));
}

/**
 * 구성원의 기본 정보와 권한을 한 번에 적는 칸. 돌려주는 함수가 저장이다(누르는 단추를 창이 따로 그릴 때 쓴다).
 *  opts: saveLabel · foot(false 면 단추를 그리지 않는다) · onSaved(payload)
 */
function memberForm(root, m, data, _detail, isNew, opts: any = {}): () => Promise<void> {
  if (!state.admin.canEdit) { memberRead(root, m); return async () => { /* 고칠 수 없는 사람 */ }; }
  let v = { ...baseOf(m), ...accessOf(m, isNew) };
  const save = async (): Promise<void> => {
    //  신규는 아이디를 보내지 않는다. 서버가 이메일이나 이름에서 바뀌지 않는 내부 키를 만든다.
    const { choice: _c, extras: _e, scopes: _s, ...base } = v;
    const payload: any = { id: isNew ? undefined : m.id, ...trimmed(base), ...accessBody(m, v) };
    //  사람은 이메일이 로그인 아이디다. 새로 만들 때 있어야 로그인 계정과 임시 비밀번호가 나온다. AI · 시스템 계정은 없어도 된다.
    if (isNew && v.kind === 'human' && !payload.email) throw new Error('이메일을 적어 주세요. 로그인할 때 씁니다.');
    const res = await post('/api/ui/org/member', payload);
    opts.onSaved?.({ ...payload, id: res?.member?.id || payload.id });
    if (res?.initialPassword) loginInfo(payload.email, res.initialPassword, data);
    //  창 뒤의 명부(v2/settings.ts)가 이 신호를 듣고 새 사람을 보인다.
    loadAdmin(true).then(() => window.dispatchEvent(new Event('lively:members-changed')), (e) => toast('구성원 목록을 다시 불러오지 못했습니다. ' + e.message, true));
  };
  const draw = (): void => paint(root, group('', null, baseRows(v, (p) => { v = { ...v, ...p }; })), ...accessRows(m, v, isNew, (p) => { v = { ...v, ...p }; draw(); }),
    opts.foot === false ? null : el('div', { class: 'st-act' }, button(opts.saveLabel || '저장', save, 'primary')));
  draw();
  return save;
}

// ── 옛 권한 전환(#5799): 누가 어느 역할로 가고 무엇을 새로 받고 잃는지 보고, 고른 사람만 옮긴다 ──
//  계획은 서버가 계산한다(org_member_role_plan). 여기서는 보여 주고, 고른 사람만 org_member_role_apply 로 보낸다.
//  한 번에 여러 사람의 권한이 바뀌므로 옮기기 전에 한 번 더 묻는다.
const SKIP_TEXT: Record<string, string> = { 'no-permissions': '권한이 없어 그대로 둡니다', 'shared-seat': '공용 AI 계정이라 그대로 둡니다', 'non-human': '사람이 아니어서 그대로 둡니다' };
function openRoleMigration(detail) {
  const host = el('div') as HTMLElement, picked = new Set<string>();
  let keep = false, plan: any = null;
  const load = async (): Promise<void> => {
    try {
      plan = await api('/api/ui/org/members/role-plan?keep=' + (keep ? '1' : '0'));
      picked.clear();
      for (const r of plan.members) if (r.role) picked.add(r.id);
      draw();
    } catch (e) { paint(host, failed(e, '전환할 내용을 불러오지 못했습니다', load)); }
  };
  const move = async (ids: string[]): Promise<void> => {
    if (!ids.length) throw new Error('전환할 구성원을 골라 주세요.');
    if (!await ask({ title: ids.length + '명의 권한을 전환할까요?', body: '새 권한이 바로 적용됩니다. 전환하기 전의 권한은 감사 로그에 남습니다.', yes: '전환' })) return;
    const res = await post('/api/ui/org/members/role-apply', { ids, keep });
    await loadAdmin(true);
    toast(res.moved.length + '명을 전환했습니다.' + (res.remaining ? ' 남은 사람은 ' + res.remaining + '명입니다.' : ''));
    rerenderPanel(detail, 'members-list', state.admin.data);
    if (res.remaining) await load(); else w.close();
  };
  const person = (r): HTMLElement => {
    const said = (label: string, list: string[]): HTMLElement | null => (list.length ? el('div', { text: label + ': ' + list.join(', ') }) : null);
    const lose = (c): string => lossText(c).replace(/ → (.+)$/, (_, to) => '에서 ' + to + (to.endsWith('음') ? '으로' : '로'));
    const line = row(check(nameOf(r), picked.has(r.id), (on) => { if (on) picked.add(r.id); else picked.delete(r.id); }, { disabled: !r.role }), { sub: [
      said('지금', (r.scopes || []).map((s) => SCOPE_LABEL[s] || s)), said('새로 받는 권한', (r.gains || []).map(gainText)), said('빠지는 권한', (r.losses || []).map(lose)), said('조회할 데이터베이스', (r.db_sources || []).map((s) => (s === '*' ? '모두' : s)))] },
    value(r.role ? planTargetText(r).replace('개별 권한', '개인 권한') : SKIP_TEXT[r.skip] || '그대로 둡니다', r.role ? 'ink' : 'mut'),
    r.role ? button('전환', () => move([r.id]), '', { label: nameOf(r) + ' 전환' }) : null);
    line.classList.add('st-x-a-ck');
    return line;
  };
  const draw = (): void => {
    const apps = plan.members.filter((r) => r.role && r.app_consents > 0).length;
    paint(host, group('남은 구성원 ' + plan.total + '명', { note: migrationSummary(plan.counts).replace('옮기지 않음', '그대로 둠') }, plan.members.length ? clip(plan.members.map(person), 30) : none()),
      group('전환하면', { help: '데이터베이스는 지금 조회하던 범위 그대로 지정됩니다. 모두로 지정되면 나중에 등록하는 것도 조회합니다.' },
        row('빠지는 권한을 개인 권한으로 남기기', null, toggle(keep, (on) => { keep = on; return load(); })),
        row('더 많은 자료를 읽게 되는 앱', { help: '구성원이 연결한 앱은 전환한 뒤 지식과 메모리, 분류체계와 공유폴더를 함께 읽습니다. 둘 중 하나만 허락했어도 둘 다 읽습니다.' }, value(apps ? apps + '명이 연결한 앱' : '없음'))));
  };
  const w = dialog({ title: '옛 권한 전환', kind: 'side', body: host, foot: () => button('고른 구성원 전환', () => move([...picked]), 'primary') });
  paint(host, loading());
  void load();
}

// ── AI 실행 계정: 구성원별 전용 계정(#524) · 앱이 함께 쓰는 공용 AI 계정과 앱별 계정(#5081) ──
//  전용 계정(서버의 OS 계정 box_<slug>, 홈 700)은 그 사람이 첫 세션을 열 때 저절로 만들어진다. 그래서 미리 만드는 단추는 없다(원준 2026-12-24).
//  세션 토큰은 구성원의 권한을 그대로 따르므로 «관리 권한 포함» 을 여기서 고르지 않는다(#2174).
const SEAT_CAUTION = [
  '한 구독으로 여러 사람의 요청을 처리하는 것은 Team과 Enterprise 플랜에서도 허용 여부가 분명하지 않고, Pro와 Max 개인 구독에서는 금지에 가깝습니다. 전용 팀 플랜 계정만 지정하세요.',
  '누가 시킨 작업이든 그 계정의 Claude 로그인으로 실행됩니다. 지식과 프로젝트만 쓰는 전용 계정을 고르고, 그 계정으로 사람이 세션을 열지 마세요.',
  '이 계정으로 일하는 AI는 Claude 로그인 파일을 읽을 수 있습니다. 믿는 구성원만 있는 워크스페이스에서 쓰세요.',
  '앞 작업의 대화 기록이 같은 곳에 남습니다. 사람마다 보이는 자료가 다른 앱에는 쓰지 마세요.',
];
const SEAT_SAY: Record<string, [string, Tone]> = { on: ['사용 중', 'ok'], admin_pending: ['승인 기다림', 'warn'], member_pending: ['본인 동의 기다림', 'warn'], elevated: ['권한이 높아 쓸 수 없음', 'bad'], inactive: ['비활성 계정', 'bad'], unknown: ['확인하지 못함', ''] };

async function profilesEditor(detail) {
  if (!detail.childNodes.length) paint(detail, loading());
  const [p, s, a] = await Promise.all(['/api/ui/terminal/profiles', '/api/ui/ai-account', '/api/ui/apps'].map((u) => api(u).then((ok) => ({ ok, no: null }), (no) => ({ ok: null as any, no }))));
  const reload = (): Promise<void> => profilesEditor(detail);
  const members: any[] = (state.admin.data && state.admin.data.members) || [], profiles: any[] = p.ok?.profiles || [];
  const who = (id: string): string => { const m = members.find((x) => x.id === id) || profiles.find((x) => x.id === id); return m ? m.display_name || m.name || id : id; };

  const ready = profiles.some((x) => x.os?.ready);
  const account = (x): HTMLElement => {
    const os = x.os || {}, admin = (x.scopes || []).some((k) => k === 'admin' || k === 'runtime');
    return item({ name: x.name, sub: admin ? '관리 권한 있음' : null, right: [
      !os.ready ? value('공유 계정') : os.provisioned ? el('span', { title: os.osUser || null }, status('전용 계정', 'ok')) : value('첫 세션을 열 때 만듦', 'mut'),
      os.ready && os.provisioned ? menu([{ label: '실행 계정 다시 설정', run: async () => {
        toast('다시 설정하고 있습니다. 수십 초 걸릴 수 있습니다.');
        await post('/api/ui/terminal/members/provision-os', { member: x.id });
        toast('실행 계정을 다시 설정했습니다. 로그인과 실행 중인 세션은 그대로입니다.'); await reload();
      } }], '', x.name) : null] });
  };
  const own = p.no ? failed(p.no, 'AI 실행 계정을 불러오지 못했습니다', reload) : group('구성원별 AI 실행 계정', { help: [
    el('p', { text: ready ? '구성원마다 서버에 전용 계정이 있어 서로의 Claude 로그인을 볼 수 없습니다. 첫 세션을 열 때 저절로 만들어지고, 그 세션부터 본인 로그인으로 실행됩니다. 끄려면 서버 환경 변수 LIVELY_MEMBER_ISOLATION을 off로 두세요.'
      : '이 서버에는 계정을 나누는 기능이 설치되지 않아 모두 공유 계정으로 실행됩니다. 서버에서 deploy/linux/install-isolation.sh를 실행하면 구성원마다 전용 계정을 씁니다.' }),
    el('p', { text: '관리 권한이 있는 사람의 AI는 구성원, 토큰, 훅, 데이터베이스 설정도 바꿀 수 있습니다. 권한을 바꾸면 실행 중인 세션에도 바로 반영되고, 바꾼 내역은 감사 로그에 남습니다.' })] },
  profiles.length ? clip(profiles.map(account)) : none('구성원이 없습니다'));

  paint(detail, own, s.no ? failed(s.no, '공용 AI 계정을 불러오지 못했습니다', reload) : seatGroups(s.ok || {}, a.ok?.apps || [], members, who, reload));
}

/** 앱이 쓰는 공용 AI 계정. 관리자가 승인하고 그 계정 본인이 동의해야 켜진다. 바꾸는 길은 /api/ui/ai-service-seats 와 /api/ui/ai-account 뿐이다. */
function seatGroups(snap: any, apps: any[], members: any[], who: (id: string) => string, reload: () => Promise<void>): Kid[] {
  const seats: any[] = snap.seats || [], cfg = snap.settings || {}, on = seats.filter((x) => x.on);
  const appName = (id: string): string => apps.find((x) => x.id === id)?.title || id;
  const seat = (member: string, v: boolean): Promise<any> => post('/api/ui/ai-service-seats', { member, on: v });
  //  실행 계정 하나를 고르기 칸의 값 하나로: '' 정하지 않음 · api_key · m:<구성원>
  const keyOf = (x): string => (!x ? '' : x.kind === 'subscription' ? 'm:' + x.member : 'api_key');
  const sayKey = (k: string): string => (!k ? '없음' : k === 'api_key' ? '워크스페이스 API 키' : who(k.slice(2)));
  const setKey = (k: string, app_id?: string): Promise<any> => post('/api/ui/ai-account', { ...(!k ? { kind: 'none' } : k === 'api_key' ? { kind: 'api_key' } : { kind: 'subscription', member: k.slice(2) }), ...(app_id ? { app_id } : {}) });
  const choices = (cur: string): string[] => [...new Set([...(snap.api_key_registered ? ['api_key'] : []), ...on.map((x) => 'm:' + x.member), ...(cur ? [cur] : [])])];
  const place = (x: string): string => (x === '워크스페이스 기본' ? '기본 계정' : x.replace(/^앱 (\S+)/, (_, id) => appName(id)));

  const line = (x): HTMLElement => {
    const places = seatPlaces(cfg, x.member).map(place), say = SEAT_SAY[x.state] || [SEAT_STATE_TEXT[x.state] || x.state, ''];
    const when = [x.admin_approved ? '승인 ' + String(x.admin_approved.at).slice(0, 10) + ' ' + who(x.admin_approved.by) : '', x.member_consented ? '본인 동의 ' + String(x.member_consented.at).slice(0, 10) : ''].filter(Boolean).join(', ');
    return item({ name: who(x.member), sub: [el('div', { text: places.length ? '쓰는 곳: ' + places.join(', ') : '쓰는 앱 없음' }), when ? el('div', { text: when }) : null], right: [status(say[0], say[1]),
      x.state === 'admin_pending' ? button('승인', async () => { await seat(x.member, true); toast('승인했습니다.'); await reload(); }) : null,
      menu([{ label: '공용 계정에서 빼기', danger: true, run: async () => {
        if (!await ask({ title: '공용 계정에서 뺄까요?', body: '승인과 동의가 지워지고 실행 중인 작업은 곧 멈춥니다.' + (places.length ? ' 이 계정을 쓰던 곳(' + places.join(', ') + ')에서는 AI를 쓸 수 없게 됩니다.' : ''), yes: '빼기', danger: true })) return;
        await seat(x.member, false); toast('공용 계정에서 뺐습니다.'); await reload();
      } }], '', who(x.member))] });
  };
  let pick = '';
  const add = el('div', { class: 'st-x-a-sub' }) as HTMLElement;
  const drawAdd = (): void => paint(add, row('계정 추가', null,
    select([['', '전용 계정 고르기'], ...members.filter((m) => m.state === 'active' && (m.kind || 'human') === 'human' && !seats.some((x) => x.member === m.id)).map((m): Opt => [m.id, nameOf(m)])], pick, (v) => { pick = v; drawAdd(); }, { label: '공용으로 쓸 계정', width: 190 }),
    button('추가', async () => { await seat(pick, true); toast('추가했습니다. 계정 주인이 자기 AI 계정 설정에서 동의하면 켜집니다.'); await reload(); }, '', { disabled: !pick })),
  pick ? notice('warn', SEAT_CAUTION.map((t) => el('p', { text: t }))) : null);
  drawAdd();

  const def = keyOf(cfg.default), set = Object.entries<any>(cfg.apps || {});
  let app = '', to = on.length ? 'm:' + on[0].member : '';
  const other = el('div', { class: 'st-x-a-sub' }) as HTMLElement;
  const drawOther = (): void => paint(other, row('앱마다 다르게', on.length ? null : { sub: '사용 중인 공용 계정이 있어야 지정할 수 있습니다' },
    select([['', '앱 고르기'], ...apps.map((x): Opt => [x.id, x.title || x.id])], app, (v) => { app = v; drawOther(); }, { label: '앱', width: 160, disabled: !on.length }),
    on.length > 1 ? select(on.map((x): Opt => ['m:' + x.member, who(x.member)]), to, (v) => { to = v; }, { label: '그 앱이 쓸 계정', width: 150 }) : null,
    button('지정', async () => { await setKey(to, app); toast(appName(app) + '의 계정을 지정했습니다.'); await reload(); }, '', { disabled: !app || !to })));
  drawOther();
  return [
    group('앱이 쓰는 공용 AI 계정', { help: '관리자가 추가하고 계정 주인이 자기 AI 계정 설정에서 동의해야 켜집니다. 켜지면 구성원 누구의 앱 요청이든 이 계정으로 처리합니다.' }, seats.length ? seats.map(line) : none('지정한 계정 없음'), add),
    group('앱별 계정', null,
      row('기본 계정', { help: '계정을 따로 정하지 않은 모든 앱이 씁니다.' }, select([['', '없음'], ...choices(def).map((k): Opt => [k, sayKey(k)])], def, async (v) => {
        if (!await ask({ title: '기본 계정을 바꿀까요?', body: (def ? '지금은 ' + sayKey(def) + '입니다.' : snap.api_key_registered ? '지금은 정하지 않아 워크스페이스 API 키를 씁니다.' : '지금은 정해 둔 계정이 없습니다.')
          + ' 계정을 따로 정하지 않은 모든 앱의 AI 요청이 바뀐 계정으로 처리됩니다.', yes: '바꾸기' })) return false;
        await setKey(v); toast('기본 계정을 바꿨습니다.'); void reload(); return true;
      }, { width: 190 })),
      set.flatMap(([id, x]) => [x.default ? row(appName(id), null, value(sayKey(keyOf(x.default))), menu([{ label: '기본 계정 쓰기', run: async () => { await setKey('', id); toast(appName(id) + ' 앱이 기본 계정을 씁니다.'); await reload(); } }], '', appName(id))) : null,
        ...Object.entries<any>(x.jobs || {}).map(([job, j]) => row(appName(id), { sub: '작업 ' + job }, value(sayKey(keyOf(j)))))]),
      other)];
}

export {
  profilesEditor,
  membersEditor,
  openMemberModal,
  memberRead,
  memberForm,
};
export { teamsPanel } from './admin-teams.js';
export { profileEditor, tokensPanel } from './admin-tokens.js';
