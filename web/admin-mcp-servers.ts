// admin-mcp-servers.ts — [AI 도구 ▸ 외부 도구 서버] 화면 (#1313 R40 · 화면은 #6702).
//  여기서 다루는 'MCP 서버'는 **액티브 프록시**다 — AI 가 그때그때 호출하는 외부 서버(org_mcp_server).
//  외부 자료를 우리 DB 로 당겨오는 **패시브 미러**(커넥터 · admin-connectors.ts)와 반대 축이니 헷갈리지 말 것.
//  목록 한 줄 = 서버 하나. 누르면 옆 창에서 고치고(연결 · 로그인 · 권한과 안전), [서버 추가]는 미리 준비된 목록에서 고른다.
import { api, el, state, toast, uiText } from './core.js';
import { loadAdmin } from './admin-rerender.js';
import { allowlistCard } from './admin-widgets.js';
import { catalogStatusCard, needsApp, openAppPage, secret, stepsList } from './admin-credentials.js';
import { actions, ask, button, clip, copy, dialog, draft, failed, group, input, item, loading, mono, none, notice, paint, row, segment, select, tag, toggle, when, type Kid, type Opt } from './settings-ui.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** 도구에 필요한 권한과 하는 일(#746) — 직접 등록한 도구(admin-tools.ts)와 같은 말을 쓴다. */
export const SCOPES: Opt[] = [['items', '아이템 조회'], ['context', '맥락'], ['db', 'DB 조회'], ['memory', '지식과 메모리'], ['code', '코드']];
export const LEVELS: Opt[] = [['L0', '조회'], ['L1', '초안과 제안'], ['L2', '바꾸기와 보내기']];
// 프록시 자격 종류 힌트(datalist) — 오타 방지용 제안. 신규 커넥터가 확장 가능(자유입력 허용).
const AUTH_KINDS = ['notion_oauth', 'slack_oauth', 'google_oauth', 'gitlab_oauth', 'gitlab_pat', 'github_pat', 'slack_user_token', 'notion_token', 'clickup_token', 'prometheus_bearer', 'figma_token'];
const URL_OF = '/api/ui/org/mcp-server';

interface Form { name: string; note: string; enabled: boolean; mode: string; transport: string; url: string; command: string; auth_env: string; scope: string; level: string; auth_mode: string; auth_kind: string; auth_scope_key: string; pii_scrub: boolean; log_args: boolean; /** OAuth 앱. 저장된 값은 받아오지 않는다. 적었을 때만 보낸다. */ cid: string; sec: string }
interface Edit { readonly cur: Form; set: (p: Partial<Form>) => void }
const formOf = (s: any): Form => ({
  name: s.name || '', note: s.note || '', enabled: s.enabled !== false, mode: s.mode || 'client', transport: s.transport || 'http', url: s.url || '', command: s.command || '', auth_env: s.auth_env || '',
  scope: s.scope || 'items', level: s.level || 'L0', auth_mode: s.auth_mode || 'bearer', auth_kind: s.auth_kind || '', auth_scope_key: s.auth_scope_key || '', pii_scrub: !!s.pii_scrub, log_args: !!s.log_args, cid: '', sec: '',
});
/** 미리 준비된 설정 → 칸. client(#1881) 는 게이트웨이가 토큰을 갖지 않는다(금고 슬롯·OAuth 모드 없음). 보낸 내용 기록은 늘 꺼진 채 시작한다(#1082 — 전부 외부 서비스다). */
const formOfPreset = (c: any): Form => ({ ...formOf({}), name: c.name, url: c.url, scope: c.scope, level: c.level, pii_scrub: !!c.pii_scrub,
  ...(c.mode === 'client' ? {} : { mode: 'proxy', auth_mode: 'oauth', auth_kind: c.auth_kind || '' }) });

// #5806 — 접속 · 인증 · 통제 칸은 «하네스 설정» 고치기가 있어야 바꾼다. 없는 사람은 켜기 · 끄기와 설명만 보낸다(서버도 같은 판정으로 거절한다).
//  새 서버는 미리 준비된 설정 그대로만 그 권한 없이 등록된다 — 칸은 열어 두고 안내만 단다.
const canControl = (): boolean => !!state.admin.canRuntime;
const wrong = (f: Form): string | null => {
  const oauth = f.mode === 'proxy' && f.auth_mode === 'oauth';
  return !f.name.trim() ? '이름을 적어 주세요.' : oauth && f.cid.trim() && !f.auth_kind.trim() ? '클라이언트 ID를 저장하려면 로그인 종류를 적어야 합니다.' : oauth && f.sec.trim() && !f.cid.trim() ? '클라이언트 ID도 함께 적어 주세요.' : null;
};
async function store(f: Form, isNew: boolean): Promise<void> {
  const http = f.transport === 'http', proxy = f.mode === 'proxy', kind = f.auth_kind.trim();
  await api(URL_OF, { method: 'POST', body: JSON.stringify(!canControl() && !isNew ? { name: f.name, note: f.note.trim(), enabled: f.enabled } : {
    name: f.name.trim(), transport: f.transport,
    url: http ? f.url.trim() : null, command: http ? null : f.command.trim(),
    auth_env: proxy ? null : (f.auth_env.trim() || null),
    note: f.note.trim(), enabled: f.enabled, mode: f.mode,
    scope: proxy ? f.scope : null, level: proxy ? f.level : null, auth_mode: proxy ? f.auth_mode : null,
    auth_kind: proxy ? (kind || null) : null, auth_scope_key: proxy ? (f.auth_scope_key.trim() || null) : null,
    pii_scrub: proxy && f.pii_scrub, log_args: proxy && f.log_args,   // #1082
  }) });
  // OAuth 앱 — 적었을 때만 (gateway, auth_kind, 'oauth:client') 슬롯에 넣는다. 비우면 있던 값을 그대로 둔다(자동 등록되는 서비스는 필요 없다).
  if (proxy && f.auth_mode === 'oauth' && f.cid.trim()) {
    const seed: any = { client_id: f.cid.trim() };
    if (f.sec.trim()) seed.client_secret = f.sec.trim();
    await api('/api/ui/org/credential', { method: 'POST', body: JSON.stringify({ kind, scope_key: 'oauth:client', secret: JSON.stringify(seed) }) });
  }
  f.cid = f.sec = '';
}

const callbackOf = (data: any): string => ((data?.profile?.gateway_url) || location.origin).replace(/\/mcp$/, '').replace(/\/$/, '') + '/oauth/callback';
const LOGIN_HELP: Record<string, string> = {
  oauth: '구성원이 각자 자기 계정을 연결합니다. 토큰은 구성원별로 따로 보관하고 저절로 갱신합니다.',
  bearer: '구성원의 토큰을 쓰고, 없으면 공용 로그인에 등록한 토큰을 씁니다. 바꾸기와 보내기는 구성원의 토큰으로만 실행합니다.',
  sigv4: '공용 로그인 탭의 AWS 역할로 서명합니다. 로그인 종류는 aws_role_arn으로 둡니다.',
};

/** 옆 창의 탭 하나. 새 서버와 있는 서버가 같은 칸을 쓴다. */
function fields(tab: string, e: Edit, draw: () => void, cb: string, isNew: boolean): Kid {
  const c = e.cur, off = !canControl() && !isNew, proxy = c.mode === 'proxy', lock = { disabled: off };
  const txt = (k: keyof Form, placeholder: string, o: object = {}) => input(c[k] as string, (v) => e.set({ [k]: v }), { placeholder, disabled: off, ...o });
  const flag = (k: keyof Form) => toggle(c[k] as boolean, (v) => { e.set({ [k]: v }); }, lock);
  const pick = (k: keyof Form, opts: Opt[], more?: (v: string) => Partial<Form>) => select(opts, c[k] as string, (v) => { e.set({ [k]: v, ...more?.(v) }); draw(); }, lock);
  const told = canControl() ? null : notice('', isNew ? '미리 준비된 설정 그대로만 추가할 수 있습니다. 주소, 로그인, 권한을 바꾸려면 하네스 설정을 고치는 권한이 필요합니다.' : '설명만 바꿀 수 있습니다. 주소, 로그인, 권한을 바꾸려면 하네스 설정을 고치는 권한이 필요합니다.');
  if (tab === 'b') return [told, group('', null,
    row('이름', null, isNew ? txt('name', '예: notion') : mono(c.name)),
    row('설명', { wide: true }, input(c.note, (v) => e.set({ note: v }), { placeholder: '선택', full: true })),
    isNew ? row('사용', null, toggle(c.enabled, (v) => { e.set({ enabled: v }); })) : null,
    row('연결 경로', { help: '라이블리 서버를 거치면 권한, 개인정보 가리기, 사용 기록이 적용됩니다. 각자 컴퓨터에서 직접 연결하면 적용되지 않습니다.' }, pick('mode', [['client', '각자 컴퓨터에서 직접'], ['proxy', '라이블리 서버를 거쳐']])),
    row('연결 방식', null, segment([['http', '주소'], ['stdio', '프로그램 실행']], c.transport, (v) => { e.set({ transport: v }); draw(); }, lock)),
    c.transport === 'http' ? row('주소', { wide: true }, txt('url', 'https://', { full: true })) : row('실행 명령', { wide: true }, txt('command', 'node /path/server.mjs --arg', { full: true, mono: true })))];
  if (tab === 'l') {
    if (!proxy) return [told, group('', null, row('환경변수 이름', { help: '이름만 적습니다. 토큰 값은 적지 마세요.' }, txt('auth_env', 'ACME_TOKEN', { mono: true })))];
    const kind = txt('auth_kind', '예: notion_oauth', { mono: true });
    kind.setAttribute('list', 'st-mcp-kinds');
    return [told, group('', null,
      row('방식', { help: LOGIN_HELP[c.auth_mode] }, pick('auth_mode', [['oauth', '구성원 개인 로그인 (OAuth)'], ['bearer', '토큰 (Bearer)'], ['sigv4', 'AWS 서명 (SigV4)']], (v) => (v === 'sigv4' && !c.auth_kind.trim() ? { auth_kind: 'aws_role_arn' } : {}))),
      row('로그인 종류', null, kind, el('datalist', { id: 'st-mcp-kinds' }, ...AUTH_KINDS.map((k) => el('option', { value: k })))),
      row('작업 공간 구분', { help: '같은 서비스의 작업 공간을 여러 개 연결할 때만 적습니다.' }, txt('auth_scope_key', '선택'))),
    c.auth_mode === 'oauth' ? group('OAuth 앱', { help: '앱 등록을 저절로 처리하는 서비스면 비워 둡니다. Google과 Slack처럼 앱을 미리 만들어야 하는 서비스만 적고, 그 앱의 설정에 아래 돌아올 주소를 그대로 등록합니다. 저장한 값은 다시 보이지 않습니다.' },
      row('클라이언트 ID', null, input(c.cid, (v) => e.set({ cid: v }), { placeholder: isNew ? '비우면 자동 등록' : '바꿀 때만 입력' })),
      row('클라이언트 시크릿', null, secret(c.sec, (v) => e.set({ sec: v }), isNew ? '선택' : '바꿀 때만 입력')),
      row('돌아올 주소', { sub: mono(cb) }, copy(cb))) : null];
  }
  return [told, proxy ? group('', null,
    row('필요한 권한', null, pick('scope', SCOPES)),
    row('하는 일', { help: '도구 이름을 보고 저절로 나눕니다. 이름으로 알 수 없는 도구에만 이 값을 씁니다. 바꾸기와 보내기는 구성원 개인 계정으로만 실행합니다.' }, pick('level', LEVELS)),
    row('응답에서 개인정보 가리기', null, flag('pii_scrub')),
    row('보낸 내용까지 기록', { help: '켜면 메시지 내용이 관리자에게 보입니다. 꺼도 누가 언제 어떤 도구를 썼는지는 남습니다.' }, flag('log_args'))) : group('', null, none('라이블리 서버를 거쳐 연결할 때만 적용됩니다'))];
}
/** 앱을 미리 만들어야 하는 서비스의 순서와, 그 앱에 넣을 값(프리셋 guide). {callback} 은 이 서버의 실제 주소로 바꾼다. */
function prepare(c: any, cb: string): Kid {
  const steps: string[] = c.guide?.steps?.length ? c.guide.steps : ['서비스의 개발자 페이지에서 OAuth 앱을 만듭니다.', ...(c.oauth_scope ? ['아래 권한을 그 앱에 추가합니다.'] : []), '돌아올 주소에 {callback} 을 등록합니다.', '로그인 탭에 클라이언트 ID와 시크릿을 적고 추가합니다.'];
  const line = (s: string): any[] => s.split('{callback}').flatMap((p, i) => (i ? [mono(cb), ...uiText(p)] : uiText(p)));
  return [c.guide?.intro ? notice('', uiText(c.guide.intro)) : null,
    group('순서', { right: needsApp(c) && (c.name === 'slack' || c.guide?.url) ? button('앱 만들기', () => openAppPage(c)) : null }, el('div', { class: 'st-rw' }, stepsList(steps, line))),
    needsApp(c) ? group('앱에 넣을 값', null, row('돌아올 주소', { sub: mono(cb) }, copy(cb)), c.oauth_scope ? row('권한', { sub: mono(c.oauth_scope) }, copy(c.oauth_scope)) : null) : null];
}

function mcpEditor(detail, data) {
  let d = data;
  const list = el('div', { class: 'st-gp' }) as HTMLElement, cb = callbackOf(data);
  const find = (name: string): any => (d.mcpServers || []).find((s: any) => s.name === name);
  const again = async (): Promise<void> => { d = await loadAdmin(true); draw(); };
  const got = (s: any): any[] => s.tools_snapshot || [];

  const openServer = (name: string): void => {
    let base = formOf(find(name));
    const tab = (key: string) => (): Kid => {
      const host = el('div', {}) as HTMLElement;
      const e = draft<Form>(host, base, { check: wrong, save: async (_p, cur) => { await store(cur, false); base = structuredClone(cur); await again(); }, redraw: () => put() });
      const put = (): void => paint(host, fields(key, e, put, cb, false), key === 'b' ? pulled(put) : key === 's' ? group('', null, row('서버 제거', null, button('제거', drop, 'danger'))) : null);
      put();
      return host;
    };
    //  가져온 도구 — 상류 tools/list 를 잡아 둔 것(발행). 잡아야 다음 세션부터 구성원의 AI 에게 보인다.
    const pulled = (put: () => void): Kid => {
      const s = find(name) || {}, l = got(s);
      if (s.mode !== 'proxy') return group('가져온 도구', null, none('각자 컴퓨터의 AI가 직접 가져옵니다'));
      return group('가져온 도구', { help: '도구를 가져오면 다음 세션부터 구성원의 AI가 쓸 수 있습니다. 서버의 도구가 바뀌면 새로고침합니다.' },
        row(l.length ? l.length + '개' : '아직 없음', null, l.length ? when(s.snapshot_at, '') : null, button(l.length ? '새로고침' : '가져오기', async () => {
          const r = await api(URL_OF + '/refresh', { method: 'POST', body: JSON.stringify({ name }) });
          toast(`도구 ${r.tool_count}개를 가져왔습니다.`); await again(); put();
        })), clip(l.map((t) => item({ name: mono(t.name), sub: String(t.description || '').split('\n')[0], one: true }))));
    };
    const drop = async (): Promise<void> => {
      if (!await ask({ title: `${name} 서버를 제거할까요?`, body: '구성원의 AI가 이 서버의 도구를 쓸 수 없게 됩니다.', yes: '제거', danger: true })) return;
      await api(URL_OF + '/remove', { method: 'POST', body: JSON.stringify({ name }) });
      w.close(); toast('서버를 제거했습니다.'); await again();
    };
    const w = dialog({ title: name, kind: 'side', tabs: [{ key: 'b', label: '연결', body: tab('b') }, { key: 'l', label: '로그인', body: tab('l') }, { key: 's', label: '권한과 안전', body: tab('s') }] });
  };

  const openNew = (c: any): void => {
    let cur = c ? formOfPreset(c) : formOf({});
    const off = { disabled: true };
    const sync = (): void => { off.disabled = !cur.name.trim() || !(cur.transport === 'http' ? cur.url : cur.command).trim(); add.disabled = off.disabled; };
    const e: Edit = { get cur() { return cur; }, set: (p) => { cur = { ...cur, ...p }; sync(); } };
    const add = button('추가', async () => {
      const why = wrong(cur);
      if (why) { toast(why, true); return; }
      await store(cur, true);
      const name = cur.name.trim();
      w.close(); toast('서버를 추가했습니다.'); await again();
      if (find(name)?.mode === 'proxy') openServer(name);   // 다음 할 일이 [가져오기]다
    }, 'primary', off);
    const tab = (key: string) => (): Kid => {
      const host = el('div', {}) as HTMLElement, put = (): void => paint(host, fields(key, e, put, cb, true));
      put();
      return host;
    };
    const w = dialog({ title: c ? c.label + ' 추가' : '서버 추가', kind: 'side', foot: (close) => [button('취소', close), add],
      tabs: [c && (needsApp(c) || c.guide?.steps?.length) ? { key: 'g', label: '준비', body: () => prepare(c, cb) } : null,
        { key: 'b', label: '연결', body: tab('b') }, { key: 'l', label: '로그인', body: tab('l') }, { key: 's', label: '권한과 안전', body: tab('s') }] });
    sync();
  };

  const openPick = async (): Promise<void> => {
    const host = el('div', {}, loading()) as HTMLElement, w = dialog({ title: '서버 추가', body: host });
    let catalog: any[] = [], bad: unknown = null;
    try { catalog = (await api('/api/ui/org/mcp-server-presets')).catalog || []; } catch (e) { bad = e; }
    paint(host, bad ? failed(bad, '미리 준비된 서버를 불러오지 못했습니다') : null,
      catalogStatusCard(catalog, d.mcpServers || [], (c, s) => { w.close(); if (s) openServer(s.name); else openNew(c); }, item({ name: '직접 입력', open: () => { w.close(); openNew(null); } })));
  };

  const line = (s: any): HTMLElement => {
    const way = tag(s.mode === 'proxy' ? '서버를 거쳐 연결' : '각자 직접 연결');
    way.classList.add('st-x-tool-hm');
    return item({ name: s.name, one: true, open: () => openServer(s.name),
      sub: [s.transport === 'stdio' ? s.command : String(s.url || '').replace(/^https?:\/\//, '').split('/')[0], s.mode === 'proxy' && !got(s).length ? '가져온 도구 없음' : ''].filter(Boolean).join(', '),
      right: [way, toggle(s.enabled !== false, async (v) => { await api(URL_OF, { method: 'POST', body: JSON.stringify({ name: s.name, enabled: v }) }); s.enabled = v; }, { label: s.name + ' 사용' })] });
  };
  const draw = (): void => paint(list, group('', null, (d.mcpServers || []).length ? d.mcpServers.map(line) : none('추가한 서버 없음')));
  draw();
  // 내부 MCP 안전범위(#837) — 사설·localhost 주소로 나가는 접속은 기본 전면 차단이고, 여기 적은 호스트만 통과한다(SSRF 방어).
  //  내부 MCP 서버 · OAuth 브로커 · 내부 경보 웹훅에 공통이다. 매니지드는 서버가 닿는 내부 호스트를 열 수 없으므로 그리지 않는다(#6677).
  detail.replaceChildren(list, ...(d.host_settings === false ? [] : [allowlistCard(d, '연결해도 되는 내부 서버', '', [
    { key: 'allowed_internal_hosts', label: '주소', initial: (d.runtimeConfig || {}).allowed_internal_hosts, placeholder: 'localhost\nmcp.internal.acme.com',
      hint: '회사 안에서만 열리는 주소는 여기에 적은 것만 연결합니다. 한 줄에 하나씩, 포트와 경로 없이 적습니다. 인터넷에 공개된 주소는 적지 않아도 됩니다. 내부로 보내는 경보에도 적용됩니다.' }])]));
  actions(detail, button('서버 추가', openPick, 'primary'));
}

export {
  mcpEditor,
};
