#!/usr/bin/env node
// 수집기 화면(#6933). 가져오기의 연결 관리에서 온 수집기를 열고, 가져오기 앱이 꺼져 있으면 이유와 켜는 길을 보인다.
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('가져오기와 수집기 설정', "export { renderCollectors } from './web/context-collectors.ts'", async ({ check, reply }) => {
  let canEdit = true;
  const writes = [];
  window.fetch = async (href, options) => {
    const url = new URL(href, location.href);
    if (options?.method === 'POST') writes.push(url.pathname);
    if (url.pathname === '/api/ui/org/collectors') return reply({ canEdit, collectors: [
      { id: 4, label: '개인용', preset_key: 'slack', enabled: false, config: {}, sync_interval_sec: 600, secretsSet: {} },
      { id: 8, label: '제품팀', preset_key: 'slack', enabled: true, config: { token_source: 'connected' }, sync_interval_sec: 10800, secretsSet: {} },
    ], presets: [{ key: 'slack', label: '슬랙', fields: [{ key: 'token', secret: true }, { key: 'token_source' }], enabled: true }] });
    return reply({});
  };
  const show = async query => {
    const host = document.createElement('main');
    document.body.append(host);
    history.replaceState(null, '', '#/context/sources' + query);
    await UI.renderCollectors(host);
    return host;
  };
  const detail = await show('?collector=8');
  const active = detail.querySelector('.cxc-row.is-editing');
  check(active?.textContent.includes('제품팀') && !active.textContent.includes('개인용'), '연결된 수집기만 설정 열기');
  check(active.querySelector('a[href="#/connect/slack"]'), '해당 서비스의 연결 관리로 복귀');
  check(!active.querySelector('.secret-input'), '연결한 계정의 비밀은 입력하지 않음');
  check(active.querySelector('select[aria-label="수집 주기"]')?.value === '10800', '가져오기에서 지정한 세 시간 주기를 유지');
  const missing = await show('?collector=9');
  check(!missing.querySelector('.cxc-row.is-editing') && missing.textContent.includes('찾을 수 없습니다'), '사라진 수집기를 다른 계정으로 대체하지 않음');
  const group = await show('?service=slack');
  check(!group.querySelector('.cxc-row.is-editing') && group.querySelectorAll('.cxc-row').length === 2, '같은 서비스에서 여러 연결이 있으면 직접 선택');
  canEdit = false;
  const other = await show('?collector=8');
  check(!other.querySelector('.cxc-row.is-editing') && other.textContent.includes('읽기 전용') && !writes.length, '권한 재확인과 읽기 전용');
});

// 셸과 액자는 내 정보를 따로 들고 있다. 같은 쪽을 액자로 한 번 더 열어 두 문서가 서로 맞는지 본다.
await checkScreen('가져오기를 끈 동안의 수집기 화면', "export { renderCollectors } from './web/context-collectors.ts'; export { state } from './web/core.ts';", async ({ wait, check, reply, click }) => {
  const framed = window.parent !== window, top = framed ? window.parent : window;
  if (!framed) window.server = { on: false, writes: [] };
  const products = () => [{ id: 'connect', enabled: top.server.on, modules: {} }];
  UI.state.me = { userId: 'fixture', scopes: ['memory', 'items'], product_apps: products() };
  window.fetch = async (href, options) => {
    const url = new URL(href, location.href);
    if (options?.method === 'POST') {
      top.server.writes.push(url.pathname);
      top.server.on = JSON.parse(options.body).enabled;
      return reply({ ok: true, app_id: 'connect', enabled: top.server.on });
    }
    if (url.pathname === '/api/ui/me') return reply({ userId: 'fixture', product_apps: products() });
    if (url.pathname === '/api/ui/app-properties') return reply({ kind: 'installed', id: 'connect', title: '가져오기', origin: 'builtin', status: top.server.on ? 'active' : 'disabled', enabled: top.server.on, can_toggle: true, groups: [] });
    if (url.pathname === '/api/ui/cron') return reply({ jobs: [{ id: 'collector-8', action: 'connector_sync', enabled: true, interval_sec: 600, ...(top.server.on ? {} : { stopped_by: { app: 'connect', title: '가져오기' } }) }] });
    if (url.pathname === '/api/ui/org/collectors') return reply({ canEdit: true, ...(top.server.on ? {} : { app_off: true }), presets: [],
      collectors: [{ id: 8, label: '제품팀', preset_key: 'slack', enabled: true, config: {}, sync_interval_sec: 600, secretsSet: {} }] });
    return reply({});
  };
  const host = document.createElement('main');
  document.body.append(host);
  history.replaceState(null, '', location.pathname + location.search + '#/context/sources');
  await UI.renderCollectors(host);
  await wait();
  window.screenHost = host;
  if (framed) return check(true, '');

  const issue = (at = host) => at.querySelector('.cxc-issue-block')?.textContent || '';
  const card = (at = host) => at.querySelector('.cxr-card, .cxr')?.textContent || at.textContent;
  check(issue().startsWith('가져오기 앱이 꺼져 있습니다. 켜진 수집기도 자료를 가져오지 않습니다. 이미 가져온 자료는 그대로 있고, 앱을 다시 켜면 이어서 가져옵니다. 앱 속성에서 켤 수 있습니다.'), '멈춘 이유와 켜는 자리 ' + issue());
  check(card().includes('가져오기가 꺼져 있어 실행하지 않습니다.') && !card().includes('자동으로 돕니다'), '켜진 수집기가 돈다고 적지 않음 ' + card());
  UI.state.me = { ...UI.state.me, scopes: ['items'] };
  const reader = document.createElement('main');
  document.body.append(reader);
  await UI.renderCollectors(reader);
  check(issue(reader).includes('‘지식과 메모리’ 권한이 있는 구성원이 앱 속성에서 켤 수 있습니다.') && !reader.querySelector('.cxc-issue-block button'), '켤 수 없는 사람에게는 누가 켜는지 적음 ' + issue(reader));
  reader.remove();
  UI.state.me = { ...UI.state.me, scopes: ['memory', 'items'] };

  const frame = document.createElement('iframe');
  frame.src = location.pathname + '?embed=1';
  document.body.append(frame);
  for (let i = 0; i < 100 && !frame.contentWindow?.screenHost; i++) await wait(50);
  const inner = frame.contentWindow.screenHost, until = async done => { for (let i = 0; i < 100 && !done(); i++) await wait(50); };
  check(issue(inner).startsWith('가져오기 앱이 꺼져 있습니다'), '액자 안에서도 같은 안내');
  click(inner, '앱 속성 열기');
  const inside = q => frame.contentDocument.querySelector(q);
  await until(() => inside('[aria-label="앱 켜기"]'));
  inside('[aria-label="앱 켜기"]').click();
  await until(() => [...frame.contentDocument.querySelectorAll('[role=dialog]')].length > 1);
  click([...frame.contentDocument.querySelectorAll('[role=dialog]')].at(-1), '켜기');
  await until(() => !issue(inner) && !issue());
  check(top.server.writes.join() === '/api/ui/apps/connect/enabled' && !issue(inner), '액자에서 켜면 그 화면의 안내가 사라짐 ' + top.server.writes);
  check(UI.state.me.product_apps[0].enabled === true && !issue(), '셸도 내 정보를 다시 읽고 화면을 고침 ' + issue());
  host.querySelector('.cxc-head-acts button').click();
  await wait();
  top.server.on = false;
  window.dispatchEvent(new CustomEvent('lively:app-enabled', { detail: { id: 'connect', enabled: false } }));
  await wait(100);
  check(!issue(), '수집기를 만드는 중이면 화면을 다시 그리지 않음 ' + issue());
});
