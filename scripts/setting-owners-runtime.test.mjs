#!/usr/bin/env node
// 한 설정은 한 화면에서만 고친다(#6933). 다른 화면은 지금 값과 그 화면으로 가는 링크만 둔다.
//  O1 지식 소환 화면에서 자동 소환을 켜고 끄고 받는 사람을 바꾼다
//  O2 훅을 고칠 수 없는 구성원에게는 그 줄이 없다
//  O3 훅 창: 소환 훅은 지식 소환 화면으로 보내고, 다른 훅은 받는 사람을 그대로 고친다
//  O4 작업 중 훅 목록에서 소환 훅은 지식 소환 화면으로 간다
//  O5 사내 API 도구 목록에는 스위치가 없고 켜짐 · 꺼짐과 [편집]이 있다
//  O6 키트 자동 업데이트는 셸 안에서는 고급 설정에만 있고, 그 칸이 없는 클래식 단독 화면에는 남는다
//  O7 실행 안내문은 셸 안에서는 에이전트의 공통 설정으로 가고, 클래식 단독 화면에서는 편집 창을 연다
//  O8 스킬과 훅의 창에는 그것을 기본으로 제공하는 앱의 이름이 있고, 그 이름으로도 찾는다
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('설정을 고치는 화면은 하나', `
export { renderContext } from './web/context.ts';
export { customHookEditor, harnessAssetEditor } from './web/admin-hooks-assets.ts';
export { state } from './web/core.ts';`, async ({ wait, reply, check, click }) => {
  const framed = window.parent !== window;
  const writes = [];
  let runtime = true;
  const hook = (id, label, more = {}) => ({ id, label, summary: '', harness: 'all', event: 'UserPromptSubmit', enabled: true, target_members: null, ...more });
  const org = {
    canEdit: true, canManage: true, canRuntime: true, members: [], lockedHookIds: ['knowledge-recall'], sections: {}, builtins: [], mcpServers: [],
    orgHooks: [hook('knowledge-recall', '관련 지식 자동 검색', { provider_title: '컴퍼니 브레인' }), hook('my-hook', '우리 팀 훅')],
    orgHarnessAssets: [{ id: 'chrome-ops', kind: 'skill', label: '브라우저 조작', harness: 'all', enabled: true, provider_title: '웹 브라우저' }],
    tools: [{ name: 'find_order', title: '주문 찾기', kind: 'http_proxy', enabled: false, method: 'GET', url: 'https://api.example.invalid' }],
    runtimeConfig: { hooks: { session_preload: true, self_update: true } },
  };
  UI.state.me = { userId: 'fixture', scopes: ['admin', 'runtime', 'items', 'context', 'memory'], agent_record: true };
  window.fetch = async (href, options = {}) => {
    const path = new URL(href, location.href).pathname;
    if (options.method === 'POST') { writes.push([path, JSON.parse(options.body)]); return reply({ ok: true }); }
    if (path === '/api/ui/org') return reply(structuredClone(runtime ? org : { ...org, canEdit: false, canRuntime: false, orgHooks: [], tools: [] }));
    if (path === '/api/ui/brain/session-history') return reply({ page: 1, entries: [], more: false });
    if (path === '/api/ui/org/asset-members') return reply({ members: [], policy: {} });
    return reply({});
  };
  const host = document.createElement('main');
  document.body.append(host);
  const show = async (sub, sub2) => {
    history.replaceState(null, '', location.pathname + location.search + '#/context/' + sub + (sub2 ? '/' + sub2 : ''));
    await UI.renderContext(host, sub, sub2);
    await wait(60);
  };
  const nav = () => [...host.querySelectorAll('.dlv-nav-t')].map(e => e.textContent);
  const link = (text) => [...host.querySelectorAll('a,button')].find(e => e.textContent.trim() === text);

  if (framed) {
    document.body.classList.add('embed');
    await show('deliver', 'kit');
    window.result = { nav: nav(), title: host.querySelector('.dlv-page h4,.dlv-page h3')?.textContent || '', guide: link('실행 안내문')?.getAttribute('href') || '' };
    return check(true, '');
  }

  // O1
  await show('recall');
  const sw = () => host.querySelector('[role=switch][aria-label="요청에 맞는 지식 자동 소환"]');
  check(sw()?.getAttribute('aria-checked') === 'true', '지식 소환 화면에 자동 소환 스위치가 있다');
  sw().click();
  await wait();
  check(JSON.stringify(writes) === JSON.stringify([['/api/ui/org/hook', { id: 'knowledge-recall', enabled: false }]]) && sw().getAttribute('aria-checked') === 'false', '스위치는 소환 훅의 켬과 끔만 저장한다 ' + JSON.stringify(writes));
  click(host, '받는 사람 바꾸기');
  await wait(60);
  const box = document.querySelector('[role=dialog][aria-label="받는 사람"]');
  check(!!box && /모두/.test(box.textContent) && /팀과 에이전트별 배정/.test(box.textContent), '받는 사람과 팀별 배정을 이 화면에서 연다');
  box.querySelector('[aria-label="닫기"]').click();

  // O4 · O5
  await show('deliver', 'work');
  const recallRow = [...host.querySelectorAll('.dlv-hook')].find(r => r.textContent.includes('knowledge-recall'));
  check(recallRow?.querySelector('a')?.getAttribute('href') === '#/context/recall' && !recallRow.querySelector('input,[role=switch]'), '작업 중 목록의 소환 훅은 지식 소환으로 간다');
  await show('deliver', 'api');
  const tool = host.querySelector('.dlv-tool');
  check(/주문 찾기/.test(tool?.textContent || '') && /꺼짐/.test(tool.textContent) && !tool.querySelector('input,[role=switch]') && !!link('편집'), '사내 API 도구는 지금 값과 편집 링크만 보인다');

  // O6 · O7 — 클래식 단독 화면
  await show('deliver', 'kit');
  check(nav().includes('키트 자동 업데이트') && !!host.querySelector('.dlv-page input[type=checkbox]'), '클래식 단독 화면에는 키트 자동 업데이트가 남는다');
  await show('deliver', 'start');
  check(link('실행 안내문')?.tagName === 'BUTTON', '클래식 단독 화면에서는 편집 창을 연다');

  // O6 · O7 — 셸의 액자
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:1100px;height:700px';
  frame.src = location.pathname + '?embed=1';
  document.body.append(frame);
  for (let i = 0; i < 100 && !frame.contentWindow?.result; i++) await wait(50);
  const inner = frame.contentWindow?.result;
  check(!!inner && inner.nav.includes('세션 시작') && !inner.nav.includes('키트 자동 업데이트'), '셸 안에서는 키트 자동 업데이트를 두지 않는다 ' + JSON.stringify(inner));
  check(inner.guide === '#/agents?tab=defaults', '셸 안에서는 실행 안내문이 공통 설정으로 간다 ' + inner.guide);
  frame.remove();

  // O3
  const panel = document.createElement('div');
  document.body.append(panel);
  UI.state.admin.data = structuredClone(org);
  UI.customHookEditor(panel, UI.state.admin.data);
  const openWho = async (name) => {
    [...panel.querySelectorAll('.st-li')].find(r => r.textContent.includes(name)).click();
    await wait();
    const w = [...document.querySelectorAll('[role=dialog]')].at(-1);
    [...w.querySelectorAll('[role=tab],.st-tabs button')].find(t => t.textContent.trim() === '받는 사람').click();
    await wait(60);
    return w;
  };
  // O8
  const openBody = async (at, name) => { [...at.querySelectorAll('.st-li')].find(r => r.textContent.includes(name)).click(); await wait(); return [...document.querySelectorAll('[role=dialog]')].at(-1); };
  const providerOf = win => [...win.querySelectorAll('.st-rw')].find(r => r.textContent.startsWith('제공 앱'))?.textContent;
  let info = await openBody(panel, '관련 지식 자동 검색');
  check(providerOf(info) === '제공 앱컴퍼니 브레인', '훅을 제공하는 앱 ' + providerOf(info));
  info.querySelector('[aria-label="닫기"]').click();
  info = await openBody(panel, '우리 팀 훅');
  check(!providerOf(info), '워크스페이스가 만든 훅에는 제공 앱이 없다');
  info.querySelector('[aria-label="닫기"]').click();
  const skills = document.createElement('div');
  document.body.append(skills);
  UI.harnessAssetEditor(skills, UI.state.admin.data);
  info = await openBody(skills, '브라우저 조작');
  check(providerOf(info) === '제공 앱웹 브라우저', '스킬을 제공하는 앱 ' + providerOf(info));
  info.querySelector('[aria-label="닫기"]').click();
  skills.remove();
  const find = panel.querySelector('input[type=search],.st-bar input');
  find.value = '컴퍼니'; find.dispatchEvent(new Event('input', { bubbles: true })); await wait();
  check([...panel.querySelectorAll('.st-li')].map(r => r.textContent.includes('관련 지식 자동 검색')).join() === 'true', '제공 앱의 이름으로도 찾는다');
  find.value = ''; find.dispatchEvent(new Event('input', { bubbles: true })); await wait();
  let w = await openWho('우리 팀 훅');
  check(/팀과 에이전트별 배정/.test(w.textContent), '다른 훅은 훅 창에서 받는 사람을 고친다');
  w.querySelector('[aria-label="닫기"]').click();
  w = await openWho('관련 지식 자동 검색');
  check(!/팀과 에이전트별 배정/.test(w.textContent) && !w.querySelector('select,input:not([disabled]),[role=switch]'), '소환 훅의 받는 사람은 훅 창에서 고치지 않는다');
  click(w, '지식 소환 열기');
  await wait();
  check(location.hash === '#/context/recall?from=settings' && !w.isConnected, '지식 소환 화면으로 보낸다');
  await UI.renderContext(host, 'recall');
  await wait(60);
  check(link('고급 설정으로 돌아가기')?.getAttribute('href') === '#/system/inject', '고급 설정으로 돌아갈 수 있다');

  // O2
  runtime = false; UI.state.admin.data = null;
  await show('recall');
  check(!sw() && /소환한 지식과 제외한 지식/.test(host.textContent), '고칠 수 없는 구성원에게는 기록만 보인다');
});
