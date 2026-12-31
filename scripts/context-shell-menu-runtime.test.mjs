#!/usr/bin/env node
// 수집 · 증류의 메뉴는 한 겹이다(#6933) — 셸의 액자 안에서는 제품 메뉴가 화면을 고르고, 클래식 단독 화면에서는 이 앱의 탭 줄이 고른다.
//  C1 단독 화면: 탭 다섯 개 · 확인할 것이 그대로 있다
//  C2 액자 안: 탭 줄을 그리지 않고, 화면 본문은 그대로 그린다
//  C3 액자 안: 살펴볼 화면과 확인할 것의 수를 셸에 알린다(제품 메뉴가 그린다)
//  C4 문제가 없으면 표시할 것이 없다고 알린다 — 앞서 붙은 표시가 남지 않는다
//  C6 가져오기 앱이 꺼져 있으면 수집 표시가 그 이유를 말한다
//  C5 새 창(?solo=1)의 액자 안: 셸에 제품 메뉴가 없으므로 이 앱의 탭 줄이 화면을 고르고 표시도 직접 그린다
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('수집 · 증류의 메뉴 한 겹', "export { renderContext } from './web/context.ts'; export { state } from './web/core.ts'; export { readProductMarks } from './web/lib/product-routes.ts';", async ({ wait, reply, check }) => {
  const framed = window.parent !== window;
  const calm = new URLSearchParams(location.search).get('calm') === '1', off = new URLSearchParams(location.search).get('calm') === 'off';
  UI.state.me = { userId: 'fixture', scopes: ['admin', 'items', 'context', 'memory'] };
  window.fetch = async href => {
    const path = new URL(href, location.href).pathname;
    if (path === '/api/ui/org/pipeline') return reply({
      stages: { collect: { configured: 1, enabled: calm || off ? 1 : 0, output: 3, recent_24h: 1, job: { any_enabled: calm, last_status: 'ok' }, ...(off ? { app_off: true } : {}) },
        distill: { configured: 1, enabled: 1, output: 3, backlog: 0, job: { any_enabled: true, last_status: 'ok' } } },
      gates: calm ? {} : { knowledge_pending: 2, classification_proposed: 1 }, taxonomy: { categories: 2 } });
    return reply({});
  };
  const host = document.createElement('main');
  document.body.append(host);
  if (framed) {
    document.body.classList.add('embed');
    history.replaceState(null, '', location.pathname + location.search + '#/context/checks');
    await UI.renderContext(host, 'checks');
    await wait(200);
    return check(true, '');
  }
  history.replaceState(null, '', '#/context/checks');
  await UI.renderContext(host, 'checks');
  await wait(60);
  const tabs = [...host.querySelectorAll('.ctx-vtab')].map(a => a.getAttribute('href'));
  check(tabs.join() === '#/context/home,#/context/sources,#/context/distill,#/context/checks,#/context/deliver,#/context/inbox', 'C1 단독 화면의 탭 줄 ' + tabs);
  check(host.querySelector('.ctx-tray-n')?.textContent === '3', 'C1 단독 화면의 확인할 것 수');
  const got = {};
  window.addEventListener('message', e => {
    const frame = [...document.querySelectorAll('iframe')].find(f => f.contentWindow === e.source);
    const marks = UI.readProductMarks(e.data);
    if (frame && marks) got[frame.id] = marks;
  });
  const open = async id => {
    const frame = document.createElement('iframe');
    frame.id = id;
    frame.src = location.pathname + '?calm=' + ({ calm: '1', off: 'off' }[id] || '0');
    document.body.append(frame);
    for (let i = 0; i < 100 && !got[id]; i++) await wait(50);
    return frame.contentDocument;
  };
  const doc = await open('busy');
  check(!doc.querySelector('.ctx-vtabs') && doc.querySelector('.ctx-body')?.textContent.includes('점검'), 'C2 액자 안에는 탭 줄 없이 본문만');
  check(got.busy?.some(m => m.href === '#/context/inbox' && m.n === 3), 'C3 확인할 것의 수 ' + JSON.stringify(got.busy));
  check(got.busy?.some(m => m.href === '#/context/sources' && m.level && m.title), 'C3 꺼진 수집을 표시 ' + JSON.stringify(got.busy));
  await open('off');
  check(got.off?.some(m => m.href === '#/context/sources' && m.level === 'off' && m.title === '가져오기 앱이 꺼져 있어 새 자료를 가져오지 않습니다.'), 'C6 멈춘 이유 ' + JSON.stringify(got.off));
  const root = document.createElement('div');
  root.id = 'v2-root';
  root.className = 'solo';
  document.body.append(root);
  const popup = document.createElement('iframe');
  popup.id = 'popup';
  popup.src = location.pathname + '?calm=0';
  document.body.append(popup);
  const own = q => popup.contentDocument?.querySelector(q);
  for (let i = 0; i < 100 && !own('.ctx-tray-n:not([hidden])'); i++) await wait(50);
  check([...popup.contentDocument.querySelectorAll('.ctx-vtab')].map(a => a.getAttribute('href')).join() === tabs.join() &&
    own('.ctx-tray-n').textContent === '3' && !got.popup, 'C5 새 창에서는 탭 줄로 화면을 옮김 ' + JSON.stringify(got.popup));
  root.remove();
  await open('calm');
  check(Array.isArray(got.calm) && !got.calm.some(m => m.href === '#/context/inbox' || m.href === '#/context/sources'), 'C4 표시할 것 없음 ' + JSON.stringify(got.calm));
});
