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

// 종류 · 주기 · 기간 · 범위는 컴퍼니 브레인의 수집기 설정에서만 고친다(#6933). 가져오기에서 고르던 것을 모두 고를 수 있어야 한다.
await checkScreen('수집기 설정에서 종류 · 기간 · 범위 고치기', "export { renderCollectors } from './web/context-collectors.ts'", async ({ check, click, reply, wait }) => {
  const posts = [];
  window.fetch = async (href, options) => {
    const url = new URL(href, location.href);
    if (options?.method === 'POST') posts.push([url.pathname, JSON.parse(options.body)]);
    if (url.pathname === '/api/ui/org/gitlab/collect/options') return reply({ key: 'projects', unit: '프로젝트', emptyMeansAll: false, options: [{ id: 'team/web', label: 'team/web' }, { id: 'team/app', label: 'team/app' }] });
    if (url.pathname === '/api/ui/org/collectors') return reply({ canEdit: true, collectors: [
      { id: 5, label: '깃랩', preset_key: 'gitlab', enabled: true, config: { token_source: 'member:me', projects: 'team/web old/kept', include_releases: 'off', backfill_since: '2026-01-02' }, sync_interval_sec: 3600, secretsSet: {} },
      { id: 6, label: '논문', preset_key: 'zotero', enabled: true, config: { token_source: 'member:me' }, sync_interval_sec: 3600, secretsSet: {} },
      { id: 7, label: '옛 값', preset_key: 'linear', enabled: true, config: { token_source: 'member:me', backfill_since: '2026/01/02' }, sync_interval_sec: 3600, secretsSet: {} },
    ], presets: [
      { key: 'gitlab', label: 'GitLab', enabled: true, fields: [{ key: 'token', secret: true }, { key: 'token_source' }, { key: 'projects', label: '프로젝트' }, { key: 'include_mrs' }, { key: 'include_releases' }, { key: 'backfill_since' }] },
      { key: 'zotero', label: 'Zotero', enabled: true, fields: [{ key: 'libraries' }, { key: 'collections' }, ...['annotations', 'notes', 'fulltext', 'auto_tags'].map(k => ({ key: 'include_' + k }))] },
      { key: 'linear', label: 'Linear', enabled: true, fields: [{ key: 'teams' }, { key: 'include_documents' }, { key: 'backfill_since' }] },
    ] });
    return reply({});
  };
  const open = async id => {
    const host = document.createElement('main');
    document.body.append(host);
    history.replaceState(null, '', '#/context/sources?collector=' + id);
    await UI.renderCollectors(host);
    return host.querySelector('.cxc-row.is-editing');
  };
  const kind = (box, label) => [...box.querySelectorAll('.cxc-sec .cxc-check')].find(l => l.textContent.trim() === label)?.querySelector('input');
  const git = await open(5);
  check(kind(git, 'MR 리뷰 대화')?.checked && kind(git, '릴리스 노트')?.checked === false, '저장한 종류와 기본값을 그대로 보인다');
  const since = git.querySelector('.cxc-sec input[type=date]');
  check(since?.value === '2026-01-02', '저장한 시작 날짜를 그대로 보인다');
  kind(git, 'MR 리뷰 대화').click();
  click(git, '최근 30일');
  const month = since.value;
  check(Math.abs(Date.now() - Date.parse(month) - 30 * 86400000) < 2 * 86400000, '눈금을 누르면 날짜가 바뀐다');
  click(git, '지금 전부 다시 읽기');
  await wait();
  check(posts.some(([path, body]) => path === '/api/ui/org/collectors/5/sync' && body.full === true), '처음부터 다시 읽기');
  click(git, '목록에서 고르기');
  await wait(80);
  const list = document.querySelector('.ctx-pick-list');
  check([...list.querySelectorAll('input')].map(i => i.checked).join() === 'true,false', '저장한 범위가 목록에서 켜져 있다');
  list.querySelectorAll('input')[1].click();
  click(list.parentElement, '적용');
  click(git, '저장');
  await wait();
  const saved = posts.find(([path]) => path === '/api/ui/org/collectors')?.[1].config;
  check(saved?.projects === 'team/web team/app old/kept', '고른 범위를 더하고 목록에 없는 저장값은 남긴다: ' + saved?.projects);
  check(saved.include_mrs === 'off' && saved.include_releases === 'off' && saved.backfill_since === month && !('token_source' in saved), '종류와 기간을 함께 저장한다');
  const papers = await open(6);
  check(kind(papers, '노트')?.checked && kind(papers, '본문 색인')?.checked === false && kind(papers, '자동 태그')?.checked === false, '기본으로 꺼진 종류는 꺼져 있다');
  check(papers.textContent.includes('지금 전부 다시 읽기') && papers.textContent.includes('컬렉션'), '논문은 컬렉션과 다시 읽기를 함께 둔다');
  const old = await open(7);
  check([...old.querySelectorAll('.cxc-sec input')].some(i => i.value === '2026/01/02'), '다른 꼴로 저장된 날짜를 비우지 않는다');
  const sinceText = box => [...box.querySelectorAll('.cxc-field')].find(f => f.querySelector('.cxc-label')?.textContent === '언제부터')?.textContent ?? '';
  check(sinceText(old).includes('비우면 볼 수 있는 과거 전체를 가져옵니다') && sinceText(old).includes('저장한 뒤 지금 전부 다시 읽기를 눌러야'), '범위를 넓힌 뒤 할 일을 적는다');
  const page = old.closest('main');
  click(page, '수집기 만들기');
  await wait();
  [...page.querySelectorAll('.cxc-preset')].find(b => b.textContent.includes('GitLab')).click();
  await wait();
  check(sinceText(page).includes('비우면 볼 수 있는 과거 전체를 가져옵니다') && !sinceText(page).includes('지금 전부 다시 읽기'), '새 수집기에는 없는 단추를 누르라고 하지 않는다: ' + sinceText(page));
});

await checkScreen('가져오기에는 켜 둔 수집의 지금 값과 링크만', "export { state } from './web/lib/state.ts'; export { renderConnectApp } from './apps/builtin/connect/ui/detail.ts'", async ({ check, reply, wait }) => {
  let on = true;
  const asked = [];
  window.fetch = async (href) => {
    const url = new URL(href, location.href);
    asked.push(url.pathname);
    if (url.pathname === '/api/ui/me/credentials') return reply({ credentials: [{ owner: 'member:me', kind: 'gitlab_pat', scope_key: '', has_secret: true, meta: {} }], encryption_ready: true });
    if (url.pathname === '/api/ui/me/oauth/connectors') return reply({ connectors: [] });
    if (url.pathname === '/api/ui/org/gitlab/collect/options') return reply({ key: 'projects', unit: '프로젝트', emptyMeansAll: false, options: [{ id: 'team/web', label: 'team/web' }], can_register: true, can_collect: true });
    if (url.pathname === '/api/ui/org/gitlab/collect') return reply({ enabled: on, collector_id: on ? 5 : null, member: 'me', member_connected: true, me_connected: true, me_token_check: null, needs_scope: false,
      scope: on ? { projects: 'team/web team/app team/api team/docs', include_releases: 'off', backfill_since: '2026-01-02' } : {}, sync_interval_sec: 3600, last_run: null });
    if (url.pathname === '/api/ui/org/connect-status') return reply({ variant: 'selfhost', prereq: { vault_ready: true }, can_collect: true, apps: [{ app: 'gitlab', label: '깃랩', app_ready: true, me_connected: true, recommended: 0, blocked_before: [],
      routes: [{ kind: 'token', state: 'connected' }], can_register: true, can_edit_registration: false, skill: 'liv-connect-gitlab' }] });
    return reply(url.pathname === '/api/ui/org/collectors' ? { collectors: [] } : {});
  };
  UI.state.me = { id: 'me', scopes: ['memory', 'admin'] };
  const show = async () => {
    const host = document.createElement('main');
    document.body.append(host);
    await UI.renderConnectApp(host, 'gitlab');
    for (let i = 0; i < 40 && !host.querySelector('.cn-set'); i++) await wait();
    for (let i = 0; i < 40 && !on && !host.querySelector('.cn-pick-list'); i++) await wait();
    return host;
  };
  const live = await show();
  const rows = [...live.querySelectorAll('.cn-set')].map(r => r.textContent).join(' / ');
  check(rows.includes('이슈 대화, MR 리뷰 대화') && !rows.includes('릴리스 노트') && rows.includes('1시간마다') && rows.includes('2026-01-02부터') && rows.includes('team/web, team/app, team/api 외 1개'), '지금 값: ' + rows);
  check(!live.querySelector('.cn-set input, .cn-set select, .cn-set button, .cn-pick'), '켜 둔 수집의 값은 여기서 고치지 않는다');
  check(live.querySelector('.cn-set a[href="#/context/sources?collector=5"]')?.textContent === '수집기 설정', '그 수집기의 설정으로 잇는다');
  check(!asked.includes('/api/ui/org/gitlab/collect/options') || asked.filter(p => p.endsWith('/collect/options')).length <= 1, '쓰지 않는 목록을 받지 않는다');
  on = false;
  const first = await show();
  check(first.querySelector('.cn-set select[aria-label="수집 주기"]') && first.querySelector('.cn-chip input') && first.querySelector('.cn-pick-list input'), '켜기 전에는 종류 · 주기 · 범위를 여기서 고른다');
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
