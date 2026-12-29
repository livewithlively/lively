// admin-tools.ts — [AI 도구 ▸ 직접 등록한 도구] 화면 (#1313 R40 · 화면은 #6702).
//  같은 화면의 외부 도구 서버(MCP)는 admin-mcp-servers.ts 가 소유한다 — 권한 축이 다르다
//  (여기는 runtime, MCP 등록은 admin. 그래서 셸이 MIXED_SECTIONS 로 합집합 판정을 한다).
//  ⚠ CRED_KINDS 의 단일 거처는 admin-credentials.ts(#1313 R38)다 — 여기서 다시 선언하지 말고 받아 쓴다.
import { api, el, state, toast } from './core.js';
import { loadAdmin } from './admin-rerender.js';
import { allowlistCard } from './admin-widgets.js';
import { CRED_KINDS } from './admin-credentials.js';
import { LEVELS, SCOPES } from './admin-mcp-servers.js';
import { harnessRulesField } from './admin-harness-rules.js';
import { actions, area, ask, button, clip, dialog, draft, group, input, item, mono, none, notice, paint, row, search, select, status, tag, toggle, type Kid, type Opt } from './settings-ui.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
//  how — 인증 방식(#746 P1): kind=구성원 개인 자격(금고) · env=서버 환경변수의 공용 값 · none=없음. 셋은 배타다(서버도 강제).
interface Form { name: string; title: string; description: string; enabled: boolean; method: string; url: string; schema: string; how: string; auth_env: string; auth_kind: string; auth_scope_key: string; scope: string; level: string; pii_scrub: boolean; log_args: boolean; auto_approve: boolean }
interface Edit { readonly cur: Form; set: (p: Partial<Form>) => void }
const formOf = (t: any, hostEnv: boolean): Form => ({
  name: t.name || '', title: t.title || '', description: t.description || '', enabled: t.enabled !== false, method: t.method || 'GET', url: t.url || '',
  schema: typeof t.input_schema === 'string' ? t.input_schema : (t.input_schema ? JSON.stringify(t.input_schema, null, 2) : ''),
  how: t.auth_kind ? 'kind' : (t.auth_env && hostEnv ? 'env' : 'none'), auth_env: t.auth_env || '', auth_kind: t.auth_kind || '', auth_scope_key: t.auth_scope_key || '',
  scope: t.scope || 'items', level: t.level || 'L0', pii_scrub: !!t.pii_scrub, log_args: !!t.log_args, auto_approve: !!t.auto_approve,
});
const EMPTY = { type: 'object', properties: {} };
const wrong = (f: Form): string | null => {
  if (!f.name.trim()) return '호출 이름을 적어 주세요.';
  if (f.schema.trim()) { try { JSON.parse(f.schema); } catch { return '입력 형식이 올바른 JSON이 아닙니다.'; } }
  return f.how === 'kind' && !f.auth_kind ? '개인 계정 종류를 골라 주세요.' : f.how === 'env' && !f.auth_env ? '공용 값 이름을 골라 주세요.' : null;
};
async function store(f: Form): Promise<void> {
  await api('/api/ui/org/tool', { method: 'POST', body: JSON.stringify({
    name: f.name.trim(), kind: 'http_proxy', enabled: f.enabled, auto_approve: f.auto_approve,
    title: f.title.trim(), description: f.description.trim(), scope: f.scope,
    method: f.method, url: f.url.trim(), input_schema: f.schema.trim() ? JSON.parse(f.schema) : EMPTY,
    level: f.level, pii_scrub: f.pii_scrub, log_args: f.log_args,
    auth_env: f.how === 'env' ? f.auth_env : null,
    auth_kind: f.how === 'kind' ? f.auth_kind : null,
    auth_scope_key: f.how === 'kind' ? (f.auth_scope_key.trim() || null) : null,
  }) });
}
/** 고를 것에 지금 값이 없으면 더한다. 목록에 없는 값이 저장할 때 조용히 지워지지 않게. */
const withCur = (opts: Opt[], cur: string): Opt[] => (cur && !opts.some(([v]) => v === cur) ? [...opts, [cur, cur]] : opts);

function fields(tab: string, e: Edit, draw: () => void, d: any, isNew: boolean): Kid {
  const c = e.cur, pol = d.toolPolicy || {}, hosts: string[] = pol.url_allowlist || [], hostEnv = d.host_settings !== false;
  const txt = (k: keyof Form, placeholder = '', o: object = {}) => input(c[k] as string, (v) => e.set({ [k]: v }), { placeholder, ...o });
  const flag = (k: keyof Form) => toggle(c[k] as boolean, (v) => { e.set({ [k]: v }); });
  const pick = (k: keyof Form, opts: Opt[]) => select(opts, c[k] as string, (v) => { e.set({ [k]: v }); draw(); });
  if (tab === 'b') return [
    group('', null,
      row('이름', null, txt('title', '예: 피그마 화면 읽기')),
      row('호출 이름', { help: 'AI가 도구를 부를 때 쓰는 이름입니다. 영문 소문자, 숫자, 밑줄, 붙임표를 쓸 수 있고 추가한 뒤에는 바꿀 수 없습니다.' }, isNew ? txt('name', 'my_tool_name', { mono: true }) : mono(c.name)),
      row('사용', null, flag('enabled')),
      row('AI에게 줄 설명', { wide: true, help: 'AI가 이 글을 읽고 언제 쓸지 정합니다.' }, area(c.description, (v) => e.set({ description: v }), { rows: 4 }))),
    group('요청', null,
      hosts.length ? null : notice('warn', '접속해도 되는 주소가 없어 이 도구를 실행할 수 없습니다. 목록 아래의 [도구가 접속해도 되는 곳]에 주소를 먼저 적어야 합니다.'),
      row('방식', null, pick('method', ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => [m, m] as const))),
      row('주소', { wide: true, help: hosts.length ? '접속해도 되는 곳에 적은 주소만 쓸 수 있습니다. 지금은 ' + hosts.join(', ') + '입니다.' : null }, txt('url', 'https://api.acme.com/v1/search', { full: true })),
      row('입력 형식 (JSON Schema)', { wide: true }, area(c.schema, (v) => e.set({ schema: v }), { rows: 6, mono: true, placeholder: '{ "type": "object", "properties": { "q": { "type": "string" } }, "required": ["q"] }' })))];
  if (tab === 'l') return group('', null,
    row('누구 계정으로', { help: '개인 계정이 없으면 조회와 초안 만들기는 공용 로그인으로 대신합니다. 바꾸기와 보내기는 개인 계정이 있어야 실행합니다.' },
      pick('how', [['kind', '구성원 개인 계정'], ...(hostEnv ? [['env', '서버에 저장한 공용 값'] as const] : []), ['none', '로그인 없음']])),
    c.how === 'env' ? row('공용 값 이름', { help: '목록 아래의 [도구가 접속해도 되는 곳]에 적은 환경변수 이름입니다.' }, pick('auth_env', withCur([['', '고르기'], ...(pol.allowed_auth_envs || []).map((x: string) => [x, x] as const)], c.auth_env))) : null,
    c.how === 'kind' ? [row('개인 계정 종류', null, pick('auth_kind', withCur([['', '고르기'], ...CRED_KINDS.map((k) => [k.kind, k.label] as const)], c.auth_kind))),
      row('개인 계정 구분', { help: '같은 서비스의 계정이 여러 개일 때 서버 주소 등으로 나눕니다.' }, txt('auth_scope_key', '선택'))] : null);
  return group('', null,
    row('필요한 권한', null, pick('scope', SCOPES)),
    row('하는 일', null, pick('level', LEVELS)),
    row('응답에서 개인정보 가리기', null, flag('pii_scrub')),
    row('보낸 내용까지 기록', { help: '켜면 메시지 내용이 관리자에게 보입니다. 꺼도 누가 언제 이 도구를 썼는지는 남습니다.' }, flag('log_args')),
    row('묻지 않고 실행', { help: '바꾸기와 보내기를 하는 도구는 켜도 매번 확인을 받습니다.' }, flag('auto_approve')));
}
const TABS = [['b', '기본'], ['l', '로그인'], ['s', '권한과 안전']] as const;

// ── 직접 등록한 도구 — runtime 권한 ──
function toolsEditor(detail, data) {
  let d = data, q = '';
  const hostEnv = data.host_settings !== false;   // 매니지드는 서버 환경변수를 도구 인증에 쓸 수 없다(#6677)
  const list = el('div', { class: 'st-gp' }) as HTMLElement, all = (): any[] => (d.tools || []).filter((t: any) => t.kind === 'http_proxy');
  const find = (name: string): any => all().find((t) => t.name === name);
  const again = async (): Promise<void> => { d = await loadAdmin(true); draw(); };

  const openTool = (name: string): void => {
    const t = find(name), isNew = false, head = el('span', { text: t.title || t.name });
    let base = formOf(t, hostEnv);
    const drop = async (): Promise<void> => {
      if (!await ask({ title: '도구를 제거할까요?', body: '구성원의 AI가 이 도구를 쓸 수 없게 됩니다.', yes: '제거', danger: true })) return;
      await api('/api/ui/org/tool/remove', { method: 'POST', body: JSON.stringify({ name }) });
      w.close(); toast('도구를 제거했습니다.'); await again();
    };
    const tab = (key: string) => (): Kid => {
      const host = el('div', {}) as HTMLElement;
      const rules = key === 's' ? group('팀과 에이전트별 배정', { help: '기본 설정보다 팀이나 에이전트에 배정한 값이 먼저 적용됩니다.' }, harnessRulesField('tool', t.name, isNew)) : null;
      const e = draft<Form>(host, base, { check: wrong, save: async (_p, cur) => { await store(cur); base = structuredClone(cur); head.textContent = cur.title.trim() || name; await again(); }, redraw: () => put() });
      const put = (): void => paint(host, fields(key, e, put, d, isNew), rules, key === 's' ? group('', null, row('도구 제거', null, button('제거', drop, 'danger'))) : null);
      put();
      return host;
    };
    const w = dialog({ title: head, kind: 'side', tabs: TABS.map(([key, label]) => ({ key, label, body: tab(key) })) });
  };
  const openNew = (): void => {
    let cur = formOf({}, hostEnv);
    const off = { disabled: true };
    const e: Edit = { get cur() { return cur; }, set: (p) => { cur = { ...cur, ...p }; off.disabled = !cur.name.trim() || !cur.url.trim(); add.disabled = off.disabled; } };
    const add = button('추가', async () => {
      const why = wrong(cur);
      if (why) { toast(why, true); return; }
      await store(cur); w.close(); toast('도구를 추가했습니다. 다음 대화부터 쓸 수 있습니다.'); await again();
    }, 'primary', off);
    const w = dialog({ title: '도구 추가', kind: 'side', foot: (close) => [button('취소', close), add], tabs: TABS.map(([key, label]) => ({ key, label, body: () => {
      const host = el('div', {}) as HTMLElement, put = (): void => paint(host, fields(key, e, put, d, true));
      put();
      return host;
    } })) });
  };

  const line = (t: any): HTMLElement => {
    const need = [t.auto_approve ? '묻지 않고 실행' : '', SCOPES.find(([v]) => v === t.scope)?.[1] || t.scope || ''].filter(Boolean).map((x) => { const n = tag(x); n.classList.add('st-x-tool-hm'); return n; });
    return item({ name: t.title || t.name, sub: mono(t.name), one: true, right: [need, t.enabled === false ? status('꺼짐') : null], open: () => openTool(t.name) });
  };
  const draw = (): void => {
    const l = all(), hit = l.filter((t) => !q || [t.name, t.title, t.description].join(' ').toLowerCase().includes(q));
    paint(list, group('', null, !l.length ? none('추가한 도구 없음') : hit.length ? (q ? hit.map(line) : clip(hit.map(line))) : none('찾는 도구 없음')));
  };
  draw();
  const pol = data.toolPolicy || {};
  detail.replaceChildren(...(all().length > 6 ? [el('div', { class: 'st-bar' }, search('도구 이름으로 찾기', (v) => { q = v.trim().toLowerCase(); draw(); }))] : []), list,
    allowlistCard(data, '도구가 접속해도 되는 곳', '', [
      { key: 'url_allowlist', label: '주소', initial: pol.url_allowlist, placeholder: 'api.acme.com\n.internal.acme.com', hint: '한 줄에 하나씩 적습니다. 여기에 없는 주소로는 요청을 보내지 못합니다. 점으로 시작하면 그 아래 주소를 모두 허용합니다.' },
      ...(hostEnv ? [{ key: 'allowed_auth_envs', label: '환경변수 이름', initial: pol.allowed_auth_envs, placeholder: 'INTERNAL_API_TOKEN', hint: '도구의 공용 로그인으로 쓸 수 있는 환경변수입니다. 한 줄에 이름만 하나씩 적습니다. 값은 적지 마세요.' }] : []),
    ]));
  actions(detail, button('도구 추가', openNew, 'primary'));
  //  다른 화면(수집 · 증류의 도구 목록)이 짚어 보낸 도구는 바로 연다.
  const sel = state.admin.toolSel;
  state.admin.toolSel = null;
  if (sel === '__new__') openNew(); else if (sel && find(sel)) openTool(sel);
}

export {
  toolsEditor,
};
