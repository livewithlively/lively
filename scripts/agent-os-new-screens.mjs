#!/usr/bin/env node
// #7031. 새 창과 에이전트 앱의 탭을 실제 UI 부품과 시험용 웍스에서 연다.
// 셸 전후 비교(app-screen-compare.mjs)에 더해, 이 화면들은 별도 이름으로만 남긴다.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { LIVELY_NAMES } from './app-ui-load.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const out = process.argv[2];
const installedTools = process.argv[3] === '--installed-tools';
assert(out, '새 화면을 쓸 폴더를 지정해 주세요.');
mkdirSync(out, { recursive: true });
const script = buildSync({
  stdin: { resolveDir: root, loader: 'ts', contents: [
    "export { renderAgentsApp } from './apps/builtin/agent-record/ui/app.ts'",
    "export { distillersPanel } from './apps/builtin/distill/ui/distillers.ts'",
    "export { openAppProperties } from './web/v2/app-properties.ts'",
    "export { openRunSettings } from './web/run-settings.ts'",
    "export { sessionAssetEditor, openSessionAssets } from './web/v2/session-assets.ts'",
    "export { openSessionDefaults } from './web/v2/session-defaults.ts'",
    "export { state } from './web/core.ts'",
  ].join('\n') },
  alias: LIVELY_NAMES, loader: { '.css': 'empty' }, bundle: true, write: false, format: 'iife', globalName: 'ui',
  target: 'es2022', define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;
const read = path => readFileSync(resolve(root, path), 'utf8');
const sheets = [...read('public/index.html').matchAll(/<link rel="stylesheet" href="\.\/(styles\/[^"]+)">/g)]
  .map(x => read('public/' + x[1])).join('\n');
const origin = 'https://screens.test';
const agent = { key: 'qa', stage: 'working', name: '검토 담당', charter_md: '공유된 자료를 점검하고 주간 보고서를 작성합니다.' };
const member = { userId: 'demo', display_name: '시험 사용자', scopes: ['admin','context'], agent_record: true, ui_mode: 'v2' };
const recommendations = [{ key: 'knowledge-keeper', title: '지식 정리', role: '새 자료를 확인하고 공통 지식을 정리합니다.', app: 'company-brain', revision: '1' }];
const duty = { key: 'review', title: '주간 보고', cron: '0 9 * * 1', enabled: true, task_md: '지난주 공지와 결정 사항을 정리해 공유합니다.',
  execution: { model: 'claude-sonnet-5-5', effort: 'medium', completion: '월요일 회의 전까지 보고서를 등록합니다.', readOnly: true } };
const app = { id: 'reports', title: '보고서', version: '1.2' };
const checkbox = { kind: 'skill', source: 'app:reports', id: 'reports.summary', label: '요약', required: false, supported: true, version: '2' };
const allowed = { ...app, tools: [{ name: 'report_read', title: '보고서 읽기', write: false }] };
const candidate = { id: 'bulletin', title: '게시물', release: 'v2', available: true, allowed: false,
  tools: [{ name: 'post_list', title: '게시물 목록', write: false }, { name: 'post_add', title: '게시물 올리기', write: true }],
  permissions: { scopes: ['memory'], tools: ['knowledge_list'] } };
const data = {
  '/api/ui/org/distillers': { agent: null, distillers: [] },
  '/api/ui/org/distillers/by': { workspace: null, others: 'account', use: { state: 'none' }, duties: [] },
  '/api/ui/record/agents': { agents: [agent] },
  '/api/ui/record/agents/qa': { agent, goals: [], decisions: [], runs: [], rights: [], spec: { routines: [duty], tools: ['knowledge_search'],
    ...(installedTools ? { identity: { member_id: 'agent-qa', role: 'member', teams: [], db_sources: [] } } : {}),
    tool_choices: [{ name: 'knowledge_search', title: '지식 찾기' }], requesters: [{ kind: 'all' }] } },
  '/api/ui/record/agents/qa/duties': { agent: agent.key, editable: true, apply_allowed: true, revision: '1',
    ...(installedTools ? { app_tools: [allowed], duties: [{ ...duty, execution: {
      ...duty.execution, apps: ['reports'], tools: ['report_read'] } }] } : { duties: [duty] }) },
  '/api/ui/record/agents/qa/app-tools': { agent: agent.key, editable: true, revision: '1', apps: [
    { ...allowed, allowed: true, available: true, release: 'v1', permissions: { scopes: [], tools: [] } },
    candidate, { ...candidate, id: 'notes', title: '회의록', stale: true, permissions: { scopes: ['memory'], tools: ['knowledge_save'] },
      tools: [{ name: 'note_add', title: '회의록 남기기', write: true }] },
    { id: 'archive', title: '보관함', allowed: false, available: false, stale: true, release: 'v1', tools: [], permissions: { scopes: [], tools: [] } },
  ] },
  '/api/ui/record/agents/qa/triggers': { agent: agent.key, editable: true, sources: [{ app: 'reports', events: [{ key: 'created' }], requests: [] }],
    triggers: [{ key: 'notify', revision: 1, spec: { duty: duty.key, app: 'reports', kind: 'event', name: 'created', enabled: true,
      match: { type: 'summary' }, daily_limit: 4, retries: 1, delay_seconds: 60 } }] },
  '/api/ui/record/inbox': { to_judge: [], others: [] },
  '/api/ui/record/memory/leader': { version: 1, leader: 'liv', targets: ['qa'],
    agents: [{ key: 'liv', name: '리브' }, agent, { key: 'summary', name: '정리 담당' }] },
  '/api/ui/knowledge': { entries: [{ name: 'memory:sample', title: '주간 보고서 작성 순서' }], has_more: false },
  '/api/ui/knowledge/memory%3Asample': { knowledge: { body_md: '주간 보고서를 쓸 때는 지난주 공지와 결정 사항의 날짜를 먼저 확인합니다.' } },
  '/api/ui/record/recommendations/company-brain': { recommendations, agents: [agent] },
  '/api/ui/dash/members': { members: [{ id: 'demo', display_name: member.display_name }] },
  '/api/ui/app-properties': { id: 'company-brain', kind: 'installed', title: '컴퍼니 브레인', status: 'active', running: true, provider: '시험 웍스',
    version: '1.0', origin: 'builtin', session_id: null, recommendations, groups: [{ kind: 'tools', items: [{ name: '자료 읽기' }] }] },
  '/api/ui/terminal/session-assets': { harness: 'codex', apps: [app], assets: [checkbox,
    { kind: 'hook', source: 'workspace', id: 'check', label: '권한 확인', required: true, supported: true, version: '4' }] },
  '/api/ui/operations': { operations: [
    { name: 'knowledge_search', title: '지식 찾기', app: 'company-brain', write: false },
    { name: 'reports.search', title: '보고서에서 지식 찾기', app: 'reports', write: false, consent: true },
    { name: 'letters.add', title: '지식으로 등록', app: 'letters', write: true, consent: false },
  ], next: null },
  '/api/ui/terminal/sessions/example/apps': { apps: [{ app_id: app.id, title: app.title }],
    session_assets: { sessionId: 'example', harness: 'codex', ended: false, appsRestricted: true, restartRequired: true,
      tools: ['knowledge_search'], active: [checkbox],
      apps: [{ ...app, state: 'connected', tools: ['reports.read'] }], excluded: [{ kind: 'hook', id: 'notice', source: 'workspace', reason: 'changed' }] } },
  '/api/ui/run-settings': { editable: true, revision: '1', common: '응답은 한국어로 작성합니다.', purposes: { conversation: '요청한 결과를 먼저 제시합니다.' } },
};
const html = '<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<style>' + sheets + '\n' + read('apps/builtin/agent-record/ui/agents.css') + '\n' + read('apps/builtin/distill/ui/distill.css') + '</style>' +
  '<body><div id="v2-root" style="display:block"><main id="agents" style="height:100dvh"></main></div><script src="/app.js"></script></body></html>';
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, args: ['--disable-gpu', '--force-color-profile=srgb'] });
async function check(width, theme) {
  const phone = width < 640;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, colorScheme: theme, locale: 'ko-KR',
    timezoneId: 'Asia/Seoul', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const errors = [], writes = [];
  page.setDefaultTimeout(25000);
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== 'GET') writes.push(url.pathname);
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: data[url.pathname] ?? {} });
    return route.abort();
  });
  const save = async scene => {
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(end => requestAnimationFrame(() => requestAnimationFrame(end))); });
    const name = width + '-' + theme + '-' + scene;
    if (scene === 'assets' || scene === 'tools') {
      const controls = await page.evaluate(() => ['.v2-def-x', '.v2-def-acts .btn-primary'].map(selector => {
        const button = document.querySelector(selector);
        const r = button.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight && button.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
      }));
      assert.deepEqual(controls, [true, true], name + '을 내린 뒤에도 닫기와 저장 단추에 닿아야 한다');
    }
    const overflow = await page.evaluate(() => [...document.querySelectorAll('.ag-tile, .ag-wrap, .st-dbx, .v2-def-body, .v2-session-assets, .ov-confirm, .ov-confirm-extra, .dsl-ag-list')]
      .filter(e => e.clientWidth > 0 && e.scrollWidth - e.clientWidth > 2).map(e => e.className));
    const clipped = await page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d');
      return [...document.querySelectorAll('.v2-session-asset-mode select')].filter(select => {
        if (!select.clientWidth) return false;
        const css = getComputedStyle(select);
        ctx.font = css.font;
        return ctx.measureText(select.selectedOptions[0].label).width + parseFloat(css.paddingLeft) +
          parseFloat(css.paddingRight) > select.clientWidth;
      }).map(select => select.getAttribute('aria-label'));
    });
    const image = await page.screenshot({ animations: 'disabled', caret: 'hide' });
    writeFileSync(join(out, name + '.png'), image, { flag: 'wx' });
    assert.deepEqual(overflow, [], name + ' 가로 넘침');
    assert.deepEqual(clipped, [], name + ' 선택 글자 잘림');
    console.log(name);
  };
  const endOfCard = async (card, name) => {
    const button = card.getByRole('button', { name: '저장', exact: true });
    await card.evaluate(e => e.scrollIntoView({ block: 'end' }));
    assert.ok(await button.evaluate(e => {
      const rect = e.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight &&
        e.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), name + ' 저장 단추에 닿아야 한다');
    await save(name + '-actions');
  };
  try {
    await page.goto(origin);
    await page.evaluate(async ({ member, theme }) => {
      document.documentElement.setAttribute('data-theme', theme);
      document.documentElement.classList.toggle('dark', theme === 'dark');
      ui.state.me = member;
      await ui.renderAgentsApp(document.querySelector('#agents'), ['agents','qa'], new URLSearchParams('tab=work'));
    }, { member, theme });
    const duty = page.locator('.ag-tile').filter({ has: page.getByText('업무 설정', { exact: true }) });
    const trigger = page.locator('.ag-tile').filter({ has: page.getByText('앱 호출 규칙', { exact: true }) });
    if (installedTools) {
      await duty.getByRole('button', { name: '열기' }).click();
      await duty.getByText('고급 실행 옵션', { exact: true }).click();
      assert.ok(await duty.getByLabel('업무 앱 · 보고서').isChecked());
      assert.ok(await duty.getByLabel('report_read').isChecked());
      await duty.locator('.ag-work-options').evaluate(e => e.scrollIntoView({ block: 'center' }));
      await save('work-apps');
      await duty.getByRole('button', { name: '닫기' }).click();
      await trigger.getByRole('button', { name: '열기' }).click();
      await trigger.getByText('고급 실행 옵션', { exact: true }).click();
      await trigger.getByLabel('호출 설치 앱').selectOption('pick');
      await trigger.getByLabel('호출 앱 · 보고서').check();
      await trigger.getByLabel('호출 도구').selectOption('pick');
      await trigger.getByLabel('report_read').check();
      await trigger.locator('.ag-work-options').evaluate(e => e.scrollIntoView({ block: 'center' }));
      await save('trigger-apps');
      await page.evaluate(() => ui.renderAgentsApp(document.querySelector('#agents'), ['agents','qa'], new URLSearchParams('tab=settings')));
      const grants = page.locator('.ag-app-grants');
      await grants.getByRole('button', { name: '게시물 권한 확인' }).click();
      await grants.evaluate(e => e.scrollIntoView({ block: 'center' }));
      await save('grant');
      await grants.getByRole('button', { name: '허용', exact: true }).click();
      await page.locator('.ov-confirm').getByRole('button', { name: '허용', exact: true }).waitFor();
      await save('grant-confirm');
      await page.locator('.ov-confirm').getByRole('button', { name: '취소' }).click();
      await page.locator('.ov-confirm').waitFor({ state: 'detached' });
      await grants.getByRole('button', { name: '게시물 권한 확인' }).click();
      await grants.getByRole('button', { name: '회의록 권한 확인' }).click();
      await grants.getByRole('button', { name: '다시 허용' }).waitFor();
      await grants.evaluate(e => e.scrollIntoView({ block: 'center' }));
      await save('grant-stale');
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      return;
    }
    await duty.getByRole('button', { name: '열기' }).click();
    await duty.getByText('고급 실행 옵션', { exact: true }).click();
    await duty.evaluate(e => e.scrollIntoView({ block: 'start' }));
    await save('duty');
    await endOfCard(duty, 'duty');
    await duty.getByRole('button', { name: '닫기' }).click();
    await trigger.getByRole('button', { name: '열기' }).click();
    await trigger.getByText('고급 실행 옵션', { exact: true }).click();
    await trigger.evaluate(e => e.scrollIntoView({ block: 'start' }));
    await save('trigger');
    await endOfCard(trigger, 'trigger');
    await trigger.getByRole('button', { name: '닫기' }).click();
    await page.evaluate(() => ui.renderAgentsApp(document.querySelector('#agents'), ['agents','qa'], new URLSearchParams('tab=growth')));
    const memory = page.locator('.ag-tile').filter({ has: page.getByText('나와 대화하며 남긴 기억', { exact: true }) });
    await memory.getByRole('button', { name: '열기' }).click();
    await memory.getByRole('button', { name: '읽기' }).click();
    await memory.getByText(/날짜를 먼저 확인합니다/).waitFor();
    await memory.evaluate(e => e.scrollIntoView({ block: 'center' }));
    await save('memory');
    await page.evaluate(() => ui.renderAgentsApp(document.querySelector('#agents'), ['agents','inbox'], new URLSearchParams()));
    await page.getByText(/이 설정을 꺼도 에이전트는 기본적으로 자기 업무와 호출 규칙을 직접 바꿀 수 있어요/).waitFor();
    const leader = page.locator('.ag-tile').filter({ has: page.getByText('기억 검토', { exact: true }) });
    await leader.getByRole('button', { name: '열기' }).click();
    await leader.getByLabel('검토 리더').waitFor();
    assert.equal(await leader.getByRole('checkbox', { name: '검토 담당' }).isChecked(), true);
    assert.equal(await leader.getByRole('checkbox', { name: '리브' }).count(), 0);
    await leader.evaluate(e => e.scrollIntoView({ block: 'center' }));
    await save('leader');
    await page.evaluate(() => ui.openAppProperties({ kind: 'installed', id: 'company-brain' }));
    await page.getByRole('button', { name: '지식 정리 검토' }).click();
    await page.getByLabel('담당 선택 방식').selectOption('existing');
    await page.getByLabel('연결할 에이전트').selectOption('qa');
    await save('recommendation');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.evaluate(() => ui.openRunSettings());
    await page.getByLabel('공통 안내문').waitFor();
    await save('guidance');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { void ui.openSessionDefaults({ caps: {}, tools: ui.sessionAssetEditor('codex','qa', undefined, () => {}) }); });
    await page.locator('summary[data-session-assets]').click();
    await page.getByLabel('이번 대화의 앱').selectOption('pick');
    await page.getByLabel('앱 · 보고서').check();
    await page.getByLabel('이번 대화의 스킬').selectOption('pick');
    await page.getByLabel('스킬 · 요약').check();
    await page.getByLabel('이번 대화의 훅').selectOption('pick');
    await page.locator('summary[data-session-assets]').evaluate(e => e.scrollIntoView({ block: 'start' }));
    await save('assets');
    await page.getByLabel('이번 대화의 라이블리 도구').selectOption('pick');
    await page.getByLabel('라이블리 도구 찾기').fill('지식');
    await page.getByLabel('라이블리 도구 찾기').press('Enter');
    await page.getByLabel('라이블리 도구 · knowledge_search').check();
    assert.ok(await page.getByLabel('라이블리 도구 · letters.add').isDisabled());
    await page.getByLabel('이번 대화의 라이블리 도구').evaluate(e => e.scrollIntoView({ block: 'start' }));
    await save('tools');
    await page.keyboard.press('Escape');
    await page.evaluate(() => ui.openSessionAssets('example'));
    for (const fold of await page.locator('.st-fb').all()) await fold.click();
    await page.getByText('knowledge_search', { exact: true }).evaluate(e => e.scrollIntoView({ block: 'nearest' }));
    await save('applied');
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const detail = document.createElement('main');
      detail.style.cssText = 'padding:16px;height:100dvh;overflow:auto';
      document.querySelector('#agents').replaceWith(detail);
      return ui.distillersPanel(detail);
    });
    await page.getByRole('button', { name: '담당 지정' }).click();
    const select = page.locator('.ov-confirm').filter({ has: page.getByText('증류를 맡을 에이전트', { exact: true }) });
    assert.equal(await select.locator('input:checked').count(), 0);
    await select.getByRole('radio', { name: /지식 정리 담당 만들기/ }).check();
    await save('assign');
    await select.getByRole('button', { name: '이 에이전트에게 맡기기' }).click();
    const confirm = page.locator('.ov-confirm').filter({ has: page.getByText('지식 정리 담당을 만들까요?', { exact: true }) });
    await confirm.getByRole('button', { name: '만들고 맡기기' }).waitFor();
    await save('assign-confirm');
    await confirm.getByRole('button', { name: '취소' }).click();
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
  } finally { await page.close(); }
}
try {
  for (const width of [390, 768, 1440]) for (const theme of ['light','dark']) await check(width, theme);
} finally { await browser.close(); }
