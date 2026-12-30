#!/usr/bin/env node
// #7031. 실행 예: SRC_ROOT=<시작 트리> node scripts/app-screen-compare.mjs <빈 폴더>
//         node scripts/app-screen-compare.mjs <다른 빈 폴더> <시작 폴더>
// 두 번 모두 같은 Playwright, 크로미엄과 글꼴을 사용한다. 제품 셸과 스타일을 읽고 나머지 요청은 모두 대역에서 끝낸다.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { PNG } from 'pngjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = resolve(process.env.SRC_ROOT || fileURLToPath(new URL('../', import.meta.url)));
const [out, before] = process.argv.slice(2);
const desktopAccountsOnly = process.env.DESKTOP_ACCOUNTS_ONLY === '1';
assert(out && (!before || resolve(out) !== resolve(before)), '촬영할 폴더와 이전 화면 폴더를 구분하세요.');
mkdirSync(out, { recursive: true });
const read = file => readFileSync(join(root, file), 'utf8');
const html = read('public/index.html')
  .replace(/<link rel="stylesheet" href="https:[^"]+">/g, '')
  .replace(/<link rel="stylesheet" href="\.\/(styles\/[^"]+)">/g, (_, css) => '<style>' + read('public/' + css) + '</style>');
const script = buildSync({
  entryPoints: [join(root, 'web/main.ts')], bundle: true, format: 'esm', write: false,
  platform: 'browser', target: 'es2022', logLevel: 'silent',
}).outputFiles[0].text;
const origin = 'https://work.test';
const me = { userId: 'demo', display_name: '김하늘', org_name: '시험 웍스', scopes: ['admin', 'code', 'context'], ui_mode: 'v2', agent_record: true, agile: true, vault: true };
const app = { id: 'knowledge', title: '우리 위키', status: 'active', enabled: true, source: { kind: 'workspace' }, manifest: { ui: { pages: [{ key: 'main' }] } } };
const project = { id: 73, name: '공동 프로젝트', status: 'active', created_at: '2026-12-10T12:00:00Z' };
const api = {
  '/api/ui/me': me,
  '/api/ui/me/liv-profile': { share_guide_seen_at: '2026-10-01', welcome_film_seen_at: '2026-10-01' },
  '/api/ui/apps': { apps: [app] },
  '/api/ui/ai/accounts': { mine: [], workspace: [], is_admin: true, first: false, agents: [] },
  '/api/ui/v6/projects': { projects: [project] },
  '/api/ui/v6/projects/73': { project, tasks: [], knowledge: {} },
  '/api/ui/v6/project-folders': { folders: [] },
  '/api/ui/v6/project-lists': { lists: [] },
  '/api/ui/dash/members': { members: [{ id: me.userId, display_name: me.display_name }] },
};

const comparisons = [];
async function capture(page, name, compare = true) {
  if (desktopAccountsOnly && !name.endsWith('-accounts')) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  const image = await page.screenshot({ animations: 'disabled', caret: 'hide' });
  writeFileSync(join(out, name + '.png'), image, { flag: 'wx' });
  if (!before || !compare) return;
  const old = PNG.sync.read(readFileSync(join(before, name + '.png')));
  const now = PNG.sync.read(image);
  assert.deepEqual([now.width, now.height], [old.width, old.height], name);
  let changed = 0, maxChannelDiff = 0;
  for (let i = 0; i < now.data.length; i += 4) {
    if (now.data.readUInt32LE(i) === old.data.readUInt32LE(i)) continue;
    changed++;
    for (let k = i; k < i + 4; k++) maxChannelDiff = Math.max(maxChannelDiff, Math.abs(now.data[k] - old.data[k]));
  }
  comparisons.push({ name, changed, maxChannelDiff });
}

async function check(browser, width, theme) {
  const phone = width <= 640;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 960 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul',
    colorScheme: theme, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  page.setDefaultTimeout(15000);
  const errors = [], writes = [];
  let extras = false;
  page.on('pageerror', e => errors.push(e.message));
  await page.clock.setFixedTime(new Date('2026-12-29T00:00:00Z'));
  await page.addInitScript(t => {
    localStorage.setItem('lv:theme', t);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window._copied = text; } } });
  }, theme);
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/ui/') return route.fulfill({ contentType: 'text/html', body: html });
    if (url.pathname === '/ui/app/main.js') return route.fulfill({ contentType: 'text/javascript', body: script });
    if (url.pathname === '/ui/page-scrollbar.js') return route.fulfill({ contentType: 'text/javascript', body: '' });
    if (url.pathname.startsWith('/api/')) {
      if (request.method() !== 'GET') writes.push(request.method() + ' ' + url.pathname);
      if (extras && url.pathname === '/api/ui/session-agents') return route.fulfill({ json: { agents: [
        { key: 'liv', name: '리브', default: true }, { key: 'qa', name: '검토 담당', default: false },
      ] } });
      if (extras && url.pathname === '/api/ui/terminal/config') return route.fulfill({ json: {
        nodes: [{ id: 'pc', name: '내 컴퓨터', online: true, mine: true, harnesses: ['codex'] }],
        harnesses: [{ key: 'codex', label: 'Codex', flags: [
          { name: '--model', choices: ['기본 모델'] }, { name: '--effort', choices: ['high'] },
        ] }], members: [],
      } });
      if (extras && url.pathname === '/api/ui/app-properties') {
        if (!url.searchParams.has('id')) return route.fulfill({ json: { apps: [
          { kind: 'installed', id: 'report', title: '보고서', status: 'disabled' },
        ] } });
        const id = url.searchParams.get('id');
        const kind = url.searchParams.get('kind');
        return route.fulfill({ json: {
          kind, id, title: id === 'report' ? '보고서' : 'WIKI', origin: kind === 'installed' ? 'custom' : 'builtin',
          status: id === 'report' ? 'disabled' : 'active', version: '1.0', provider: '시험 웍스',
          running: null, error: null, checked_at: '2026-12-29T00:00:00Z', session_id: null,
          settings: '#/system/tools', groups: [
            { kind: 'screens', items: [{ name: '전체 문서' }] },
            { kind: 'tools', items: Array.from({ length: 19 }, (_, i) => ({
              name: '문서 도구 ' + (i + 1), provided: true, workspace: i !== 1, allowed: i === 1 ? null : true,
              reason: i === 1 ? '워크스페이스에서 껐습니다.' : null, restart_required: i === 1,
            })) },
          ],
        } });
      }
      return route.fulfill({ json: api[url.pathname] || {} });
    }
    return route.abort();
  });
  const snap = (name, compare) => capture(page, width + '-' + theme + '-' + name, compare);
  const visit = hash => page.evaluate(h => { location.hash = h; }, hash);
  const padButton = page.locator('.v2-rail-it[data-key="apps"]:visible, .v2-mbar-apps:visible, .v2-home-apps button:visible').first();
  const openPad = async () => {
    if (await padButton.count()) await padButton.click();
    else await page.getByText('모든 앱', { exact: true }).filter({ visible: true }).first().click();
    await page.locator('.v2-pad [aria-label="「우리 위키」 더 보기"]').waitFor({ state: 'attached' });
  };
  const search = page.locator('.v2-pad-search');
  const openMenu = async () => {
    await search.fill('위키');
    const tile = page.locator('.v2-pad a[href="#/app/knowledge"]');
    await tile.waitFor();
    if (phone) {
      const touch = await page.context().newCDPSession(page);
      const box = await tile.boundingBox();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 20, y: box.y + 20 }] });
      await page.getByRole('menuitem', { name: '링크 복사' }).waitFor();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await tile.hover();
      await tile.getByRole('button', { name: /더 보기/ }).press('Enter');
    }
  };
  try {
    await page.goto(origin + '/ui/#/');
    const draft = page.locator('.v2-launch-in:visible').first();
    await draft.fill('작성 중인 업무');
    // 넓은 화면에서 열린 탭의 부제는 입력 직후가 아니라 다음 목록 갱신 때 바뀐다.
    if (width === 1440) await page.getByText('쓰다 만 지시 · 작성 중인 업무', { exact: true }).first().waitFor({ timeout: 30000 });
    await snap('home');
    await openPad();
    await snap('apps');
    await openMenu();
    const rows = await page.getByRole('menuitem').allTextContents();
    assert.deepEqual(rows, ['열기', ...(phone ? [] : ['새 창에서 열기']), ...(before ? ['앱 속성'] : []),
      '독에 고정', '링크 복사', '앱 찾기에서 숨기기']);
    await snap('menu');
    await page.getByRole('menuitem', { name: '링크 복사' }).click();
    await page.waitForFunction(() => !!window._copied);
    const copy = await page.evaluate(() => window._copied);
    assert.equal(copy, origin + '/ui/#/app/knowledge');
    // 클립보드 기록과 알림 마운트는 서로 다른 작업이다. 사라짐만 기다리면
    // 아직 뜨지도 않은 알림을 건너뛰고 다음 화면에 캡처할 수 있다.
    const copied = page.getByRole('button', { name: '알림 닫기', exact: true });
    await copied.waitFor({ state: 'visible' });
    await copied.click();
    await copied.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'hidden' });
    assert.equal(await draft.inputValue(), '작성 중인 업무');
    await visit('#/system/teams');
    const settings = page.getByRole('dialog', { name: '전체 설정' });
    await settings.getByText('아직 팀이 없습니다', { exact: true }).waitFor();
    await snap('settings');
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    assert.equal(await draft.inputValue(), '작성 중인 업무');
    await visit('#/system/me-ai');
    await page.locator('.v2me-cont').getByText('내 계정', { exact: true }).first().waitFor();
    await snap('accounts');
    await page.keyboard.press('Escape');
    await page.locator('.v2me-cont').waitFor({ state: 'hidden' });
    await visit(new URL(copy).hash);
    await page.getByText('전체 문서', { exact: true }).filter({ visible: true }).first().waitFor();
    await snap('shared-wiki');
    await visit('#/projects/73');
    await page.waitForURL('**/#/projects2/p/73');
    await visit('#/p/73?new=1');
    await page.getByText('새 세션이 열립니다.', { exact: true }).waitFor();
    await snap('project');
    if (width <= 900) await page.locator('.v2-mbar-aside:visible').first().click();
    await page.getByText('아직 보고 있는 세션이 없습니다.', { exact: true }).first().waitFor();
    await snap('aside');
    if (before && !desktopAccountsOnly) {
      // 이전 서버와 같은 응답으로 기존 화면을 먼저 대조한 뒤, 권한에 맞춘 새 응답을 켠다.
      extras = true;
      await page.goto(origin + '/ui/#/');
      await page.reload();
      await draft.fill('작성 중인 업무');
      const agent = page.locator('.v2-run-agent').first();
      await page.waitForFunction(() => document.querySelector('.v2-run-agent')?.options.length === 2);
      if (phone) {
        await page.locator('.v2-phone-home-run-toggle:visible').first().click();
        await page.locator('[data-run-axis="v2-run-agent"]:visible').first().click();
        await snap('choose-agent', false);
        await page.getByRole('menuitemradio', { name: '담당 · 검토 담당' }).click();
      } else await agent.selectOption('qa');
      assert.equal(await agent.inputValue(), 'qa');
      await snap('agent', false);
      if (phone) await page.locator('.v2-phone-home-run-toggle[aria-expanded="true"]').first().click();
      const draftBefore = await draft.inputValue();
      await openPad();
      await openMenu();
      const panel = page.getByRole('dialog', { name: '앱 속성' });
      await page.getByRole('menuitem', { name: '앱 속성' }).click();
      await panel.getByText('설치 상태', { exact: true }).waitFor();
      await snap('properties', false);
      await panel.locator('.st-fb').nth(1).click();
      await panel.getByText('문서 도구 2', { exact: true }).waitFor();
      await snap('properties-tools', false);
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      assert.equal(await search.inputValue(), '위키');
      await search.fill('보고서');
      await page.getByRole('button', { name: '보고서 앱 속성' }).click();
      await panel.getByText('꺼짐', { exact: true }).waitFor();
      await snap('properties-disabled', false);
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      await page.keyboard.press('Escape');
      await search.waitFor({ state: 'hidden' });
      assert.equal(await draft.inputValue(), draftBefore);
      assert.equal(await agent.inputValue(), 'qa');
      assert.equal(new URL(page.url()).hash, '#/');
    }
    assert.deepEqual(errors, [], '페이지 오류');
    assert.equal(writes.filter(p => /app-instances|grant|install|terminal\/sessions/.test(p)).length, 0, JSON.stringify(writes));
    console.log(width, theme, '기존 메뉴', rows, '모의 쓰기', writes);
  } finally { await page.close(); }
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--force-color-profile=srgb', '--disable-gpu', '--disable-skia-runtime-opts', '--run-all-compositor-stages-before-draw',
    '--disable-partial-raster', '--num-raster-threads=1'],
});
try {
  for (const width of desktopAccountsOnly ? [1440] : [390, 768, 1440]) for (const theme of ['light', 'dark']) await check(browser, width, theme);
} finally { await browser.close(); }
if (before) {
  writeFileSync(join(out, 'changes.json'), JSON.stringify(comparisons, null, 2), { flag: 'wx' });
  console.table(comparisons.filter(x => x.changed));
  assert.equal(comparisons.length, desktopAccountsOnly ? 2 : 48);
  // 메뉴 한 줄의 추가는 위의 전체 항목·순서 검사로 검증한다. 이외 화면은 픽셀까지 같아야 한다.
  assert.deepEqual(comparisons.filter(x => x.changed && !x.name.endsWith('-menu')), [], '변경한 픽셀은 화면별로 확인하세요.');
}
