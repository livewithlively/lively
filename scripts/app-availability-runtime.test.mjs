import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('공통 속성에서 앱 사용 변경', [
  "export { state } from './web/core.ts'",
  "export { openAppProperties } from './web/v2/app-properties.ts'",
  "export { openLaunchpad, closeLaunchpad } from './web/v2/apps.ts'",
].join(';'), async ({ wait, check, click, reply }) => {
  const id = 'builder', title = '앱빌더';
  let enabled = true, can_toggle = false, conflict = false, version = '1';
  const writes = [], changes = [];
  const me = () => ({ userId: 'owner', scopes: ['admin'], product_apps: [
    { id, enabled, modules: {} }, { id: 'projects', enabled: true, modules: {} },
  ] });
  const summary = () => ({ id, title, status: enabled ? 'active' : 'disabled', kind: 'installed' });
  UI.state.me = me();
  window.addEventListener('lively:app-enabled', event => changes.push(event.detail));
  window.fetch = async (url, options) => {
    const u = new URL(url, location.href), path = u.pathname;
    if (path === '/api/ui/me') return reply(me());
    if (path === '/api/ui/apps') return reply({ apps: [] });
    if (path === '/api/ui/app-properties') {
      if (!u.searchParams.get('id')) return reply({ apps: [summary()] });
      return reply({ ...summary(), version, can_toggle, enabled, origin: 'builtin', settings: '#/app/builder',
        session_id: u.searchParams.get('session_id'), groups: [
          { kind: 'dependents', items: [{ name: '새 요청' }] },
          { kind: 'impact', items: [{ name: '앱 연결 4건에서 사용할 수 없습니다.' }] },
        ] });
    }
    if (path === '/api/ui/apps/builder/enabled' && options?.method === 'POST') {
      const request = JSON.parse(options.body);
      writes.push(request);
      if (conflict) return reply({ error: '앱 상태 변경' }, 409);
      enabled = request.enabled;
      return reply({ ok: true, app_id: id, enabled });
    }
    return reply({}, 404);
  };
  const panel = () => document.querySelector('.st-dbx[aria-label="앱 속성"]');
  const confirm = () => document.querySelector('.st-ask');
  const op = label => panel().querySelector('[aria-label="' + label + '"]');
  const tile = () => [...document.querySelectorAll('.v2-pad-item b')].some(b => b.textContent === title && !b.closest('[data-group="inactive"]'));
  const open = async () => { UI.openAppProperties({ kind: 'installed', id }, null); await wait(70); };
  const poll = async test => { for (let i = 0; i < 35 && !test(); i++) await wait(20); };
  UI.openLaunchpad(); await wait(80); await open();
  check(tile() && !op('앱 끄기') && !op('앱 켜기'), '필수 앱 또는 권한이 없는 사람은 읽기만 가능');
  check(panel().textContent.includes('이 앱이 필요한 다른 앱'), '다른 앱과의 관계 표시');
  check(panel().textContent.includes('설정 열기'), '설치 앱의 정본 설정 경로 허용');
  click(panel(), '닫기');
  can_toggle = true;
  await open();
  check(op('앱 끄기') && !op('앱 켜기'), '현재 상태에 맞는 변경 한 가지');
  click(panel(), '앱 끄기'); await poll(confirm);
  check(confirm()?.textContent.includes('연결 4건') && !writes.length, '끄기 직전 새로 확인한 영향');
  click(confirm().querySelector('.st-dft'), '취소'); await wait(260);
  check(!writes.length && enabled, '취소 시 보존');
  click(panel(), '앱 끄기'); await poll(confirm);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await wait(240);
  check(!confirm() && panel() && tile() && !writes.length, '키보드로 마지막 확인만 닫고 앱 찾기와 속성 창 유지');
  version = '2';
  click(panel(), '앱 끄기'); await wait(70);
  check(!confirm() && !writes.length, '읽은 판이 바뀌면 중단');
  version = '1';
  click(panel(), '앱 끄기'); await poll(confirm); click(confirm(), '끄기');
  await poll(() => op('앱 켜기') && !tile()); await wait(260);
  check(writes.length === 1 && writes[0].enabled === false && op('앱 켜기') && !tile() &&
    changes[0]?.id === id && !UI.state.me.product_apps[0].enabled, '중지 후 즉시 속성·앱 찾기·현재 권한 갱신');
  check(!!document.querySelector('[data-group="inactive"] [aria-label="앱빌더 앱 속성"]'), '중지한 앱에 다시 들어갈 설정 경로 유지');
  check(!panel().textContent.includes('설정 열기'), '껐다면 먼저 켜고 앱 열기');
  conflict = true;
  click(panel(), '앱 켜기'); await poll(confirm);
  check(!confirm()?.textContent.includes('연결 4건'), '켤 때는 중지 문구를 표시하지 않음');
  click(confirm(), '켜기'); await wait(260);
  check(!tile() && op('앱 켜기') && !enabled && changes.length === 1, '충돌한 변경을 적용된 상태로 표시하지 않음');
  conflict = false;
  click(panel(), '앱 켜기'); await poll(confirm); click(confirm(), '켜기');
  await poll(() => op('앱 끄기') && tile());
  check(enabled && changes.length === 2 && tile() && !document.querySelector('[data-group="inactive"]'),
    '다시 켜면 하나의 실행 타일만 남음');
  click(panel(), '닫기'); UI.closeLaunchpad();
});

await checkScreen('앱 안의 기능을 다시 켜기', [
  "export { state } from './web/core.ts'",
  "export { openAppProperties } from './web/v2/app-properties.ts'",
].join(';'), async ({ wait, check, click, reply }) => {
  let on = false, denied = false, scopes = ['admin'];
  const writes = [], changes = [];
  const me = () => ({ userId: 'owner', scopes, agent_record: on, agile: true, vault: false, product_apps: [
    { id: 'agent-record', enabled: true, modules: { archive: true, agents: on } },
  ] });
  UI.state.me = me();
  window.addEventListener('lively:app-enabled', event => changes.push(event.detail));
  window.fetch = async (url, options) => {
    const u = new URL(url, location.href);
    if (u.pathname === '/api/ui/me') return reply(me());
    if (u.pathname === '/api/ui/app-properties') return reply({ id: 'agent-record', kind: 'installed', title: '에이전트', status: 'active',
      enabled: true, can_toggle: false, origin: 'builtin', version: '1', session_id: null, groups: [],
      modules: on ? [] : [{ id: 'agents', title: '담당 에이전트와 업무', enabled: false, ...(scopes.includes('admin') ? { can: 'enable' } : {}) }] });
    if (options?.method === 'POST') {
      writes.push([u.pathname, JSON.parse(options.body)]);
      if (denied) return reply({ error: '거절' }, 403);
      on = true;
      return reply({ enabled: true, changed: true, app: 'unchanged' });
    }
    return reply({}, 404);
  };
  const panel = () => document.querySelector('.st-dbx[aria-label="앱 속성"]');
  const confirm = () => document.querySelector('.st-ask');
  const op = () => panel().querySelector('[aria-label="담당 에이전트와 업무 켜기"]');
  const line = () => [...panel().querySelectorAll('.st-rw')].find(r => r.textContent.includes('담당 에이전트와 업무'))?.textContent || '';
  const poll = async test => { for (let i = 0; i < 35 && !test(); i++) await wait(20); };
  const open = async () => { UI.openAppProperties({ kind: 'installed', id: 'agent-record' }, null); await poll(() => panel()?.querySelector('.st-rw')); };
  scopes = [];
  UI.state.me = me();
  await open();
  check(line().includes('꺼짐') && line().includes('관리자만 켤 수 있음') && !op(), '구성원에게는 상태와 켤 수 있는 사람만 표시');
  click(panel(), '닫기'); await poll(() => !panel());
  scopes = ['admin'];
  UI.state.me = me();
  await open();
  check(op() && !panel().querySelector('[aria-label="담당 에이전트와 업무 끄기"]') && !line().includes('관리자만'), '관리자는 꺼 둔 기능을 켤 수 있음');
  click(panel(), '담당 에이전트와 업무 켜기'); await poll(confirm);
  click(confirm().querySelector('.st-dft'), '취소'); await poll(() => !confirm() && !op().disabled);
  check(!writes.length && !on, '취소하면 저장하지 않음');
  denied = true;
  click(panel(), '담당 에이전트와 업무 켜기'); await poll(confirm); click(confirm(), '켜기'); await poll(() => writes.length === 1 && !op().disabled);
  check(!changes.length && op() && UI.state.me.agent_record === false, '거절되면 꺼진 상태를 유지');
  denied = false;
  click(panel(), '담당 에이전트와 업무 켜기'); await poll(confirm); click(confirm(), '켜기'); await poll(() => !line());
  check(JSON.stringify(writes.at(-1)) === '["/api/ui/org/agent-record",{"enabled":true}]', '관리자 설정의 저장 창구로만 보냄');
  check(!line() && !op(), '켠 뒤에는 바꿀 것이 없는 기능을 목록에서 뺌');
  check(UI.state.me.agent_record === true && UI.state.me.product_apps[0].modules.agents === true && UI.state.me.agile === true && UI.state.me.vault === false,
    '새로 고치지 않아도 현재 권한을 갱신');
  check(changes.length === 1 && changes[0].id === 'agents' && changes[0].enabled === true, '막혀 있던 화면에 알림');
});

await checkScreen('앱 안의 다른 기능을 끄고 켜기', [
  "export { state } from './web/core.ts'",
  "export { productOn } from './web/lib/product-routes.ts'",
  "export { openAppProperties } from './web/v2/app-properties.ts'",
].join(';'), async ({ wait, check, click, reply }) => {
  const on = { distill: false, passwords: false, agile: false }, writes = [];
  let agents = false;
  const list = {
    'company-brain': () => on.distill ? [] : [{ id: 'distill', title: '수집 · 증류', enabled: false, can: 'enable' }],
    browser: () => [{ id: 'passwords', title: '암호 관리', enabled: on.passwords,
      ...(on.passwords ? { can: 'disable', stops: '저장한 로그인을 쓸 수 없습니다.' } : { can: 'enable' }) }],
    projects: () => [{ id: 'agile', title: '계획', enabled: on.agile, ...(on.agile ? {} : agents ? { can: 'enable' } : { needs: '에이전트 앱에서 먼저 켜세요.' }) }],
  };
  const me = () => ({ userId: 'owner', scopes: ['admin'], agent_record: agents, agile: on.agile, vault: on.passwords,
    // 웹 브라우저를 꺼 둔 워크스페이스다. 암호 관리는 따로 켜고 끈다.
    product_apps: Object.entries({ 'company-brain': 'distill', browser: 'passwords', projects: 'agile' }).map(([id, part]) => ({ id, enabled: id !== 'browser', modules: { [part]: on[part] } })) });
  UI.state.me = me();
  window.fetch = async (url, options) => {
    const u = new URL(url, location.href), id = u.searchParams.get('id');
    if (u.pathname === '/api/ui/me') return reply(me());
    if (u.pathname === '/api/ui/app-properties') return reply({ id, kind: 'installed', title: id, status: 'active', enabled: id !== 'browser', can_toggle: false,
      origin: 'builtin', version: '1', session_id: null, groups: [], modules: list[id]() });
    const body = JSON.parse(options.body);
    writes.push(u.pathname + ' ' + options.body);
    if (u.pathname.endsWith('/org/agent-record')) on.agile = body.agile;
    else on[u.pathname.endsWith('/org/vault') ? 'passwords' : u.pathname.split('/')[4]] = body.enabled;
    return reply({ ok: true, ...body });
  };
  const panel = () => document.querySelector('.st-dbx[aria-label="앱 속성"]');
  const confirm = () => document.querySelector('.st-ask');
  const poll = async test => { for (let i = 0; i < 35 && !test(); i++) await wait(20); };
  const open = async id => { UI.openAppProperties({ kind: 'installed', id }, null); await poll(() => panel()?.querySelector('.st-rw')); };
  const close = async () => { click(panel(), '닫기'); await poll(() => !panel()); };
  const has = name => panel().querySelector('[aria-label="' + name + '"]');
  await open('company-brain');
  click(panel(), '수집 · 증류 켜기'); await poll(confirm); click(confirm(), '켜기'); await poll(() => !has('수집 · 증류 켜기'));
  check(writes.at(-1) === '/api/ui/apps/distill/enabled {"enabled":true}' && UI.productOn(UI.state.me, 'context'), '꺼 둔 옛 기능을 앱 속성에서 다시 켬');
  check(!has('수집 · 증류 끄기') && !panel().textContent.includes('수집 · 증류'), '끌 수 없는 기능은 켠 뒤에 목록에서 뺌');
  await close(); await open('browser');
  check(!UI.productOn(UI.state.me, 'browser') && !UI.productOn(UI.state.me, 'passwords'), '웹 브라우저와 암호 관리가 모두 꺼진 상태');
  click(panel(), '암호 관리 켜기'); await poll(confirm); click(confirm(), '켜기'); await poll(() => has('암호 관리 끄기'));
  check(writes.slice(-2).join() === '/api/ui/org/vault {"enabled":true},/api/ui/apps/passwords/enabled {"enabled":true}', '암호 관리는 관리자 설정과 앱 등록부를 함께 켬');
  check(UI.productOn(UI.state.me, 'passwords') && !UI.productOn(UI.state.me, 'browser'), '웹 브라우저를 켜지 않아도 암호 관리 화면을 엶');
  click(panel(), '암호 관리 끄기'); await poll(confirm);
  check(confirm().textContent.includes('저장한 로그인을 쓸 수 없습니다.'), '끄기 전에 멈추는 것을 보여 줌');
  click(confirm(), '끄기'); await poll(() => has('암호 관리 켜기'));
  check(writes.at(-1) === '/api/ui/org/vault {"enabled":false}' && !UI.productOn(UI.state.me, 'passwords'), '암호 관리만 끔');
  await close(); await open('projects');
  check(!has('계획 켜기') && panel().textContent.includes('에이전트 앱에서 먼저 켜세요.'), '먼저 켜야 하는 기능을 알림');
  await close(); agents = true; await open('projects');
  click(panel(), '계획 켜기'); await poll(confirm); click(confirm(), '켜기'); await poll(() => !has('계획 켜기'));
  check(writes.at(-1) === '/api/ui/org/agent-record {"agile":true}', '계획은 에이전트 설정의 창구로 켬');
});
