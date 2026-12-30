#!/usr/bin/env node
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
