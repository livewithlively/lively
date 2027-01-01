#!/usr/bin/env node
// #7051. 실제 앱과 로그인 세션, 화면에서 최초 담당과 앱의 추천을 따로 확인한다.
// 전용 시험 Postgres(ITEMS_DATABASE_URL), 서버와 기본 앱 빌드, playwright 및 크로미엄이 필요하다.
import './test-apps-root.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { D, policyWorld } from '../src/v6/record/test-world.mjs';
import { LIVELY_NAMES } from './app-ui-load.mjs';
import { checkInstalledTools, grantPath } from './agent-admin-installed-tools.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const script = buildSync({
  stdin: { resolveDir: root, loader: 'ts', contents: [
    "export { distillersPanel } from './apps/builtin/distill/ui/distillers.ts'",
    "export { renderAgentsApp } from './apps/builtin/agent-record/ui/app.ts'",
    "export { openLaunchpad } from './web/v2/apps.ts'",
    "export { openSessionDefaults } from './web/v2/session-defaults.ts'",
    "export { sessionAssetEditor, openSessionAssets } from './web/v2/session-assets.ts'",
    "export { state, api } from './web/core.ts'",
  ].join('\n') },
  alias: LIVELY_NAMES, loader: { '.css': 'empty' }, bundle: true, write: false, format: 'iife', globalName: 'ui',
  target: 'es2022', define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;
const read = path => readFileSync(resolve(root, path), 'utf8');
const sheets = [...read('public/index.html').matchAll(/<link rel="stylesheet" href="\.\/(styles\/[^"]+)">/g)]
  .map(x => read('public/' + x[1])).concat(read('apps/builtin/distill/ui/distill.css'), read('apps/builtin/agent-record/ui/agents.css')).join('\n');
const html = '<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<style>' + sheets + '</style><body><main id="detail" style="max-height:100dvh;overflow:auto"></main><script src="/app.js"></script></body></html>';
const assign = '/api/ui/org/distillers/agent', recommend = '/api/ui/record/recommendations/company-brain';
await policyWorld('agent_management_ui', async ({ W1, W2, at, chk, inW, sql, define, verifyDbToken, scopes }) => {
  const { createSession, revokeSession, sessionCookie } = await import(D + '/auth/sessions.js');
  const { seedBuiltinApps } = await import(D + '/apps/seed.js');
  await inW(W1, () => seedBuiltinApps(undefined, undefined, { only: ['agent-record','company-brain','distill'] }));
  await define(W1, { key: 'keeper', name: '기존 담당', charter_md: '공지 사항을 확인합니다.', sponsor_member: 'boss',
    requesters: [{kind:'member', id:'u1'}] });
  const current = async () => (await sql(W1,'SELECT agent_key FROM org_distill_agent WHERE id=1'))[0]?.agent_key;
  const before = (await sql(W1,'SELECT key FROM agent')).length;
  assert.ok(!await current(), '최초 설치와 조회만으로 증류 담당을 만들 수 없다');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, args:['--disable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion:'reduce', serviceWorkers:'block', locale:'ko-KR' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const errors = [], writes = [], requests = [];
  let session;
  const signOut = async () => {
    if (session) await inW(W1, () => revokeSession(session.sessionId));
    session = null;
    await ctx.clearCookies();
  };
  const signIn = async id => {
    await signOut();
    // 쿠키의 주체, 범위, 권한은 시험 DB의 웹 세션과 구성원 표를 서버가 직접 확인한다.
    session = await inW(W1, () => createSession(id));
    const [name,value] = sessionCookie(session.sessionId, session.expiresAt).split(';')[0].split('=');
    await ctx.addCookies([{ name,value,url:at, httpOnly:true, sameSite:'Lax' }]);
    await page.goto(at + '/ui/');
    const me = await page.evaluate(async () => {
      const account = await ui.api('/api/ui/me');
      ui.state.me = account;
      return { id: account.userId, admin: account.scopes.includes('admin'), enabled: account.agent_record };
    });
    assert.equal(me.id, id);
    assert.equal(me.admin, id === 'boss');
    assert.equal(me.enabled, true);
  };
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== at) return route.abort();
    if (url.pathname === '/ui/') return route.fulfill({ contentType: 'text/html', body:html });
    if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body:script });
    if (!url.pathname.startsWith('/api/ui/')) return route.abort();
    if (req.method() !== 'GET') {
      if (req.method() !== 'POST' || ![assign,recommend,grantPath].includes(url.pathname)) {
        errors.push('허용하지 않은 요청 ' + url.pathname);
        return route.abort();
      }
      writes.push({ path:url.pathname, input:req.postDataJSON() });
    }
    // 화면과 묶음 파일만 위에서 공급한다. 실제 API 응답과 권한 판정을 가로채지 않는다.
    return route.continue();
  });
  page.on('response', res => {
    const path = new URL(res.url()).pathname;
    if (path.startsWith('/api/ui/')) requests.push([path,res.status()]);
  });
  const show = () => page.evaluate(() => ui.distillersPanel(document.querySelector('#detail')));
  const click = (name, root = page) => root.getByRole('button', { name, exact:true }).click();
  const confirm = () => page.locator('.ov-confirm').last();
  const waitForWrite = path => page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === path);
  async function setup() {
    await click('담당 지정');
    await confirm().getByRole('radio',{name:/지식 정리 담당 만들기/}).check();
    await click('이 에이전트에게 맡기기',confirm());
    await confirm().getByText('지식 정리 담당을 만들까요?').waitFor();
  }
  async function chooseTools() {
    const path = '/api/ui/operations';
    const start = writes.length;
    await page.evaluate(() => {
      const tools = ui.sessionAssetEditor('claude','',undefined, chosen => { window.chosen = chosen?.values; });
      void ui.openSessionDefaults({ caps: {}, tools });
    });
    await page.locator('summary[data-session-assets]').click();
    await page.getByLabel('이번 대화의 라이블리 도구').selectOption('pick');
    chk('대화의 도구 선택을 열 때 전체 도구 목록을 불러오지 않는다', !requests.some(([p])=>p===path));
    await page.getByLabel('라이블리 도구 찾기').fill('knowledge_list');
    const [response] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === path),
      page.getByLabel('라이블리 도구 찾기').press('Enter')]);
    const query = new URL(response.url()).searchParams;
    assert.equal(response.status(),200);
    await page.getByLabel('라이블리 도구 · knowledge_list', { exact:true }).check();
    await page.locator('.v2-def-acts .btn-primary').click();
    const selection = await page.evaluate(() => window.chosen);
    assert.deepEqual(selection, { tools:['knowledge_list'] });
    chk('내 권한으로 찾은 도구 한 개의 이름만 고르고 기존 대화를 바꾸지 않는다',
      query.get('query') === 'knowledge_list' && query.get('limit') === '30' && writes.length === start);
    // 실제 대화를 띄우지 않고, 시험 DB 안에서만 대화 자격을 발급하고 실행 시 검사하는 도구 필터를 확인한다.
    const { prepareSessionAssets, sessionToolFilter, sessionAssetsFor } = await import(D + '/agent-runtime/session-assets.js');
    const { mintSessionHookToken, mintSessionMcpToken } = await import(D + '/terminal/profiles.js');
    const id = 'box-boss-08317051', memberId = 'boss';
    await sql(W1, "INSERT INTO org_session_state(id,owner,label,dir,kind) VALUES ($1,$2,$1,'/tmp','human')",[id,memberId]);
    await inW(W1, async () => {
      const preissued = { id, hookToken: await mintSessionHookToken(memberId,id), mcpToken: await mintSessionMcpToken(memberId,id) };
      const plan = { sessionId:id, revision:'r1', workspaceId:W1, agentKey:null, settings:{values:selection} };
      await prepareSessionAssets({ plan, runId:'session:'+id, preissued, memberId, harness:'claude' });
      const mayUse = await sessionToolFilter(await verifyDbToken(preissued.mcpToken));
      chk('대화 자격에는 직접 고른 도구만 허용한다', mayUse('knowledge_list') && !mayUse('knowledge_get'));
      chk('다른 구성원에게 도구 선택 내역을 넘기지 않는다', !await sessionAssetsFor({ userId:'u1' },id));
    });
    await page.evaluate(id => ui.openSessionAssets(id),id);
    await page.getByText('선택한 라이블리 도구', { exact:true }).click();
    chk('본인 화면에는 직접 선택한 이름과 호출할 때의 권한 확인을 구분한다',
      await page.getByText('knowledge_list', { exact:true }).isVisible() && await page.getByText('사용할 때 확인').isVisible());
    await page.keyboard.press('Escape');
  }
  async function review(kind) {
    await click('지식 정리 검토');
    await page.getByLabel('담당 선택 방식').selectOption(kind);
    if (kind === 'existing') await page.getByLabel('연결할 에이전트').selectOption('keeper');
    else await page.getByLabel('새 담당의 책임자').selectOption('boss');
    await page.getByLabel('담당 변경 이유').fill('새 자료를 확인하고 정리합니다.');
    const start = writes.length;
    await click('담당 변경 확인');
    await page.locator('.st-ask').waitFor();
    assert.equal(writes.length, start);
    const [res] = await Promise.all([
      waitForWrite(recommend),
      page.locator('.st-ask .st-dft .btn-primary').click(),
    ]);
    assert.equal(res.status(),200, '추천 처리 상태');
    const result = await res.json();
    assert.equal(result.status, 'applied');
    assert.equal(writes.length,start+1);
    assert.equal(writes.at(-1).input.template,'knowledge-keeper');
    await page.getByText(kind === 'existing' ? '기존 담당을 연결했습니다.' : '새 담당을 만들었습니다.').waitFor();
    await page.keyboard.press('Escape');
    return writes.at(-1).input.agent;
  }

  try {
    await signIn('u1');
    await show();
    chk('일반 구성원에게 담당 만들기 단추가 보이지 않는다', await page.getByRole('button',{ name:'담당 지정' }).count() === 0
      && requests.some(([p,s])=>p === '/api/ui/org/distillers' && s === 200));
    const denied = await ctx.request.post(at + assign, { data: { initial_setup: true }, headers: { 'x-lively-client': 'web-ui' } });
    chk('일반 구성원의 로그인으로 직접 요청해도 최초 담당을 만들 수 없다', denied.status() === 403 && !await current(), denied.status());
    await signIn('boss');
    await chooseTools();
    await show();
    await setup();
    await click('취소',confirm());
    chk('관리자가 생성을 확인하기 전에는 담당을 만들거나 업무를 옮기지 않는다', !writes.length && !await current()
      && (await sql(W1,'SELECT key FROM agent')).length === before);
    await setup();
    const [posted] = await Promise.all([waitForWrite(assign), click('만들고 맡기기',confirm())]);
    assert.equal(posted.status(),200, '최초 담당 지정');
    await page.getByRole('button',{ name:'담당 바꾸기' }).waitFor();
    const initial = await current();
    chk('관리자가 직접 확인한 경우에만 최초 담당이 한 명 생긴다', initial === 'knowledge-keeper' && writes.length===1
      && writes[0].input.initial_setup && (await sql(W1,'SELECT key FROM agent')).length === before+1);
    const repeated = await ctx.request.post(at + assign, { data: { initial_setup: true } });
    chk('이전 화면에서 최초 지정이 다시 도착해도 기존 담당을 바꾸지 않는다',
      repeated.status() === 409 && await current() === initial && (await sql(W1,'SELECT key FROM agent')).length === before+1, repeated.status());
    await show();
    await click('담당 바꾸기');
    assert.equal(await confirm().locator('[data-initial-setup]').count(),0);
    await click('취소',confirm());
    chk('담당이 지정된 웍스는 설정을 다시 열어도 그대로다', await current() === initial && writes.length===1);
    await page.evaluate(()=>ui.openLaunchpad());
    const tile = page.locator('.v2-pad a[href="#/app/company-brain"],.v2-pad a[href="#/app/knowledge"]').first();
    await tile.hover();
    await tile.getByRole('button',{name:/더 보기/}).press('Enter');
    await page.getByRole('menuitem',{name:'앱 속성'}).click();
    await page.getByRole('button',{name:'지식 정리 검토'}).waitFor();
    chk('컴퍼니 브레인의 앱 메뉴로 추천을 찾고 조회만으로 설정을 바꾸지 않는다', writes.length===1);
    const existing = await review('existing');
    const saved = (await sql(W1,'SELECT charter_md, requesters FROM agent WHERE key=$1',[existing]))[0];
    chk('기존 담당은 기존 역할을 보존하고 앱의 업무 요청만 추가한다', saved.charter_md === '공지 사항을 확인합니다.'
      && saved.requesters.some(a=>a.kind==='app' && a.id==='company-brain') && saved.requesters.some(a=>a.kind==='member' && a.id==='u1'));
    const fresh = await review('new');
    const created = (await sql(W1,'SELECT sponsor_member,stage,name FROM agent WHERE key=$1',[fresh]))[0];
    chk('추천으로 새 에이전트를 만들어도 증류의 기존 담당을 바꾸지 않는다', created?.stage==='learning'
      && created.sponsor_member==='boss' && created.name==='지식 정리' && await current() === initial);
    chk('다른 웍스의 담당을 바꾸거나 에이전트를 만들지 않는다', !(await sql(W2,'SELECT key FROM agent WHERE key=ANY($1)',[[initial,fresh]])).length);
    await checkInstalledTools({ W1, W2, at, scopes, inW, sql, chk, page, ctx, signIn, click, confirm, waitForWrite, writes });
    assert.deepEqual(errors,[]);
  } catch (e) {
    console.error('최근 요청 경로와 상태',requests.slice(-12));
    console.error('화면 오류와 확인 창 상태', errors, await page.evaluate(() =>
      [...document.querySelectorAll('.st-dbx')].map(el => [el.getAttribute('aria-label'),
        [...el.querySelectorAll('button.btn-primary')].map(b => [b.textContent,b.disabled])])).catch(() => []));
    throw e;
  } finally { await signOut(); await browser.close(); }
}, { withBuiltinTools:true });
