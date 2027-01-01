#!/usr/bin/env node
// #7047~#7049, #7057~#7059. 기존 화면 주소, 설치 앱과의 구별, 부분 실패 및 복원. 실제 서버나 삭제 기능은 쓰지 않는다.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { LIVELY_NAMES } from './app-ui-load.mjs';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const code = buildSync({
  stdin: { contents: "export * from './web/lib/product-routes.ts'", resolveDir: root, loader: 'ts' },
  bundle: true, write: false, format: 'esm',
}).outputFiles[0].text;
const { productEntry, productTabTitle, trashEntry, trashHref } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
for (const [key, expected] of Object.entries({
  works: '#/', 'company-brain': '#/app/knowledge', 'agent-record': '#/agents', projects: '#/app/projects2',
  browser: '#/open/browser',
})) {
  assert.equal(productEntry(['app', key]), expected);
  assert.equal(productEntry(['app', key], new URLSearchParams('tab=work')), expected + '?tab=work');
  for (const route of ['open', 'i', 'full', 's']) assert.equal(productEntry([route, key]), null);
  assert.equal(productEntry(['app', key, 'anything']), null);
}
for (const name of ['builder', 'passwords', 'previews', 'connect', 'agile', 'sources', 'web', 'constructor', 'custom']) {
  assert.equal(productEntry(['app', name]), null);
}
for (const [name, kind] of Object.entries({ archive: 'sess', projects2: 'proj', agile: 'proj', sources: 'src', knowledge: 'know' })) {
  assert.equal(trashEntry(name).href, '#/trash?tab=' + kind);
}
assert.equal(trashEntry('builder'), null);
// 앱 안의 [휴지통]은 그 화면에서 지운 것이 있는 앱별 휴지통을 연다. 앱이 없는 화면만 전체 휴지통을 연다.
for (const [app, screens] of Object.entries({
  'company-brain': { knowledge: 'know', context: 'know', sources: 'src', taxonomy: 'category' },
  'agent-record': { agents: 'sess', terminal: 'sess', sessions: 'sess', archive: 'sess', automation: 'sess' },
  projects: { projects2: 'proj', agile: 'proj' },
})) for (const [screen, kind] of Object.entries(screens)) assert.equal(trashHref(screen), `#/trash?tab=${kind}&app=${app}`);
for (const screen of ['builder', 'trash', 'home', '']) assert.equal(trashHref(screen), '#/trash');
assert.deepEqual(['company-brain', 'agent-record', 'projects', ''].map(app => productTabTitle('#/trash?tab=src&app=' + app)),
  ['컴퍼니 브레인 휴지통', '에이전트 휴지통', '프로젝트 휴지통', undefined]);
console.log('대표키·이전 주소·원본 앱 구분 통과');
const chrome = findChrome();
if (!chrome) {
  console.log('skip  크롬이 없어 휴지통 복원 검증 미실행 (CHROME_BIN)');
  process.exit(0);
}
const bundle = buildSync({
  stdin: { resolveDir: root, loader: 'ts', contents: [
    "export { mount } from './apps/builtin/trash/ui/main.ts'",
    "export { aliasRoute } from './web/v2/apps.ts'",
    "export { state } from './web/core.ts'",
    "export { buildWikiDoc } from './web/wiki-doc.ts'",
    "export { wkSurfaceTabs } from './web/wiki-table.ts'",
    "export { trashProject } from './web/v2/side.ts'",
  ].join('\n') },
  alias: LIVELY_NAMES, loader: { '.css': 'empty' }, bundle: true, write: false, format: 'iife',
  globalName: 'RT', target: 'es2022', define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;

async function run() {
  const host = document.getElementById('host');
  const writes = [], routes = [], reads = [];
  let checks = 0, failing = true, denied = true, hidden = false;
  const confirm = () => [...document.querySelectorAll('.ov-confirm')].at(-1);
  const check = (ok, msg) => { if (!ok) throw new Error(msg); checks++; };
  const wait = () => new Promise(resolve => setTimeout(resolve, 35));
  const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
  const $ = css => host.querySelector(css);
  const tab = n => host.querySelectorAll('[role=tab]')[n];
  const active = i => tab(i).getAttribute('aria-selected') === 'true';
  const click = (base, name) => {
    const button = [...base.querySelectorAll('button')].find(x => x.textContent === name);
    if (!button) throw new Error(name + ' 단추를 찾지 못함');
    button.click();
  };
  const stamp = '2026-12-01T00:00:00Z';
  const deleted = [
    { entity: 'source', key: '31', label: '시험 원문', at: stamp },
    { entity: 'source', key: '32', label: '숨긴 원문', at: stamp, locked: true },
    { entity: 'knowledge', key: 'demo', label: '시험 지식', at: stamp },
    { entity: 'category', key: 'demo', label: '시험 분류', at: stamp },
    { entity: 'category', key: 'hidden', label: '숨긴 분류', at: stamp, locked: true },
    { entity: 'project', key: '18', label: '시험 과업', at: stamp, level: 'task' },
  ];
  const file = { id: 52, title: '시험 파일.txt', path: 'docs/a.txt', project_id: 73, ext: 'txt', at: stamp };
  RT.state.me = { userId: 'demo', scopes: [] };
  window.fetch = async (url, opts) => {
    const u = new URL(url, location.href);
    const path = u.pathname;
    if (['/api/ui/deleted', '/api/ui/source-trash'].includes(path)) reads.push(u.searchParams.get('entity') || 'file');
    if (opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      writes.push({ path, body });
      if (denied) { denied = false; return json({ error: '복원 권한이 없습니다.' }, 403); }
      return json({ ok: true });
    }
    if (path === '/api/ui/knowledge/gone') return json({ error: '없음' }, 404);
    if (path === '/api/ui/deleted') {
      const origin = u.searchParams.get('entity');
      if (failing && origin === 'knowledge') return json({ error: '비공개 제목' }, 403);
      if (failing && origin === 'project') return json({ error: '중단' }, 503);
      return json({ entries: deleted });
    }
    if (path === '/api/ui/source-trash') return failing ? json({}, 503) : json({ entries: [file] });
    if (path === '/api/ui/deleted/snapshot') {
      const entity = u.searchParams.get('entity');
      if (hidden) return json({ error: '비공개 본문' }, 403);
      return json({ preview: {
        title: '시험', body_md: entity === 'knowledge' ? '시험 지식 본문' : '원본',
        ...(entity === 'project' ? { recovery: 'row' } : { recovery: 'complete',
          relations: [{ kind: 'links', label: '연결', count: entity === 'category' ? 5 : 2 }] }),
      } });
    }
    return json({});
  };
  check(RT.aliasRoute('projects', ['projects', '73']) === '#/projects2/p/73', '예전 프로젝트 주소');
  check(RT.aliasRoute('categories', ['categories', '3']) === '#/taxonomy/3', '예전 분류 주소');
  check(RT.aliasRoute('app', ['app', 'agent-record']) === '#/agents', '에이전트 대표키');
  check(!RT.aliasRoute('open', ['open', 'agent-record']), '같은 이름의 설치 앱은 별개');
  let route = '#/trash?tab=src', redraw;
  history.replaceState(history.state, '', route);
  const shell = {
    route: () => route,
    desk: {
      data: () => ({ sessions: [], projects: [] }),
      onData: f => { redraw = f; return () => { redraw = null; }; },
      refresh: async () => { redraw(false); },
      setRoute: value => { route = value; routes.push(value); },
    },
  };
  const stop = RT.mount(host, { shell });
  await wait();
  check(active(2) && host.textContent.includes('시험 원문') && !host.textContent.includes('숨긴 원문'), '원본 앱으로부터 자료 탭 선택·잠긴 자료 숨김');
  check(host.textContent.includes('파일 자료 목록을 불러오지 못했습니다') && $('.v2-bin-emptyb').hidden, '부분 실패 시 전체 비우기 차단');
  check(host.querySelectorAll('.v2-trash-file').length === 1, '예전 서버의 미분류 응답 중복 제거');
  tab(3).click();
  check(active(3) && host.textContent.includes('권한이 없습니다') && !host.textContent.includes('비공개 제목'), '권한 오류 구별');
  check(location.hash === '#/trash?tab=know' && routes.at(-1) === location.hash, '지정 탭에서 이동한 주소 동기화');
  redraw(false);
  check(active(3), '화면 재조회 뒤 탭 유지');
  tab(1).click();
  check(host.textContent.includes('예전 프로젝트 목록을 불러오지 못했습니다'), '프로젝트 실패 구별');
  tab(2).click();
  check(!writes.length, '조회와 탭 이동이 데이터를 바꾸지 않음');
  failing = false;
  click(host, '다시 시도');
  await wait();
  check(host.querySelectorAll('.v2-trash-file').length === 2 && !$('.v2-bin-emptyb').hidden, '재조회로 실패한 원본 복구');
  const item = title => [...host.querySelectorAll('.v2-trash-file')].find(x => x.textContent.includes(title));
  click(item('시험 원문'), '복원');
  await wait();
  check(confirm()?.textContent.includes('연결 2건') && !writes.length, '원문의 연결 수를 확인하기 전에 복원하지 않음');
  click(confirm(), '복원'); await wait();
  check(!!item('시험 원문') && writes[0].path === '/api/ui/deleted/restore', '거절된 원문은 성공으로 처리하지 않음');
  click(item('시험 원문'), '복원');
  await wait();
  click(confirm(), '복원'); await wait();
  check(writes[1].body.entity === 'source' && writes[1].body.key === '31', '원문을 제 키로 복원');
  click(item('시험 파일'), '복원');
  await wait();
  check(writes[2].path.includes('/projects/73/') && writes[2].path.endsWith('/restore') && writes[2].body.source_id === 52, '파일은 원래 프로젝트로 복원');
  tab(1).click(); await wait();
  $('.v2-trash-old .v2-bin-gt').click();
  click($('.v2-trash-old'), '복원'); await wait();
  check(confirm()?.textContent.includes('본문만') && writes.length === 3, '옛 과업은 연결 정보 누락 표시');
  click(confirm(), '취소'); await wait();
  tab(3).click(); await wait();
  check(host.textContent.includes('시험 지식 본문') && host.textContent.includes('연결 2건'), '지식 미리보기와 복구 범위');
  const names = () => [...host.querySelectorAll('button')].filter(b => !b.hidden).map(b => b.textContent);
  const choose = () => { const box = $('.v2-trash-klist input[type=checkbox]'); box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true })); };
  choose();
  check(names().includes('완전 삭제…') && names().includes('지식 비우기') && names().includes('완전 삭제'), '지식은 하나씩, 골라서, 한꺼번에 완전 삭제');
  tab(4).click(); await wait();
  check(host.textContent.includes('시험 분류') && host.textContent.includes('연결 5건')
    && !host.textContent.includes('숨긴 분류') && !host.textContent.includes('시험 지식 본문'), '같은 키의 분류와 지식을 구별하고 잠긴 분류 숨김');
  // 서버는 분류의 완전 삭제를 받지 않는다(content_purge). 늘 실패하는 단추를 두지 않고 복원만 둔다.
  choose();
  check(names().includes('선택 해제') && names().filter(x => x === '복원').length === 2, '분류는 하나씩, 골라서 복원');
  check(!names().some(x => /완전 삭제|비우기/.test(x)), '분류에는 완전 삭제와 비우기를 두지 않음 ' + names().join());
  hidden = true;
  click($('.v2-trash-read'), '복원'); await wait();
  check(writes.length === 3 && !document.querySelector('#toasts')?.textContent.includes('비공개 본문'), '복원 직전 권한 변경 시 비공개 상세를 노출하거나 복원하지 않음');
  hidden = false;
  click($('.v2-trash-read'), '복원'); await wait();
  click(confirm(), '복원'); await wait();
  check(writes[3].body.entity === 'category' && writes[3].body.key === 'demo', '분류를 제 키로 복원');
  check(!writes.some(w => /purge|delete$/.test(w.path)), '영구 삭제 없음');
  stop();
  check(redraw === null, '화면 종료 뒤 구독 해제');
  route = '#/trash';
  history.replaceState(history.state, '', route);
  const leave = RT.mount(host, { shell });
  tab(0).click();
  check(active(0) && location.hash === '#/trash', '기존 통합 휴지통 주소 보존');
  check($('h1').textContent === '전체 휴지통' && !host.textContent.includes('undefined'), '통합 휴지통의 이름 ' + $('h1').textContent);
  leave();
  const scoped = async (app, kind, origins, count, name) => {
    reads.length = 0;
    route = '#/trash?app=' + app + '&tab=' + kind;
    history.replaceState(history.state, '', route);
    const host2 = document.createElement('div');
    document.body.append(host2);
    const unmount = RT.mount(host2, { shell });
    await wait();
    const tabs = host2.querySelectorAll('[role=tab]');
    check(host2.querySelector('h1').textContent === name, app + ' 휴지통의 이름 ' + host2.querySelector('h1').textContent);
    check([...host2.querySelectorAll('a')].some(a => a.textContent === '전체 휴지통' && a.getAttribute('href') === '#/trash'), app + '에서 전체 휴지통으로 가는 길');
    check(tabs.length === count && [...tabs].some(t => t.getAttribute('aria-selected') === 'true'), app + ' 휴지통만 표시');
    check(reads.slice().sort().join() === origins.slice().sort().join(), app + '에서 필요한 원본만 읽음 ' + reads.join());
    if (app === 'company-brain') {
      const selected = [...tabs].find(t => t.textContent.includes('자료'));
      selected.click();
      await wait();
      check(route.includes('app=company-brain') && route.includes('tab=src') && host2.textContent.includes('시험 원문'), '자료와 지식만 전환');
    }
    unmount();
    host2.remove();
  };
  await scoped('agent-record', 'sess', [], 1, '에이전트 휴지통');
  await scoped('projects', 'proj', ['project'], 1, '프로젝트 휴지통');
  await scoped('company-brain', 'know', ['knowledge', 'source', 'file', 'category'], 3, '컴퍼니 브레인 휴지통');
  // 앱 안의 링크와 버린 뒤의 이동은 그 앱의 휴지통을 연다.
  check(RT.wkSurfaceTabs('recent').find(t => t.key === 'trash').href === '#/trash?tab=know&app=company-brain', '지식 목록의 휴지통');
  const missing = document.createElement('div');
  document.body.append(missing);
  await RT.buildWikiDoc(missing, 'gone');
  check([...missing.querySelectorAll('a')].some(a => a.textContent.includes('휴지통') && a.getAttribute('href') === '#/trash?tab=know&app=company-brain'), '없는 문서의 휴지통 ' + missing.innerHTML.slice(0, 400));
  missing.remove();
  const trashed = RT.trashProject({ id: 73, name: '시험 프로젝트' });
  await wait();
  click(confirm(), '휴지통으로'); await trashed;
  check(writes.at(-1).path === '/api/ui/v6/projects/73/trash' && location.hash === '#/trash?tab=proj&app=projects', '버린 프로젝트의 휴지통 ' + location.hash);
  const classic = document.createElement('div');
  document.body.append(classic);
  route = '#/trash?tab=category';
  history.replaceState(null, '', route);
  const detach = RT.mount(classic, { shell: { classic: true, route: () => location.hash } });
  await wait();
  check(classic.textContent.includes('시험 분류') && classic.textContent.includes('연결 5건')
    && ![...classic.querySelectorAll('[role="tab"]')].some(t => t.textContent.includes('세션')), '옛 주소도 같은 복원 화면에서 열림');
  detach();
  return checks;
}
const html = '<!doctype html><meta charset=utf-8><div id="host"></div><pre id="out">PENDING</pre><script>' +
  bundle.replaceAll('</script', '<\\/script') + '\n(' + run.toString() + ')().catch(e => ({error:e.stack})).then(v => document.querySelector("#out").textContent=JSON.stringify(v)+"ENDRESULT");</script>';
const out = readOut(await dumpDom(chrome, { html, serve: true, timeoutMs: 90_000, prefix: 'app-route-trash-', args: ['--window-size=390,844'] }));
assert(out.text, out.out);
const result = JSON.parse(out.text);
assert(!result.error, result.error);
console.log('휴지통 복원', result, '건 통과');
