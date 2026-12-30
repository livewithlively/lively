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
