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
const { productEntry, trashEntry } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
for (const [key, expected] of Object.entries({
  works: '#/', 'company-brain': '#/app/knowledge', 'agent-record': '#/agents', projects: '#/app/projects2',
})) {
  assert.equal(productEntry(['app', key]), expected);
  assert.equal(productEntry(['app', key], new URLSearchParams('tab=work')), expected + '?tab=work');
  for (const route of ['open', 'i', 'full', 's']) assert.equal(productEntry([route, key]), null);
  assert.equal(productEntry(['app', key, 'anything']), null);
}
for (const name of ['builder', 'browser', 'passwords', 'previews', 'connect', 'agile', 'sources', 'web', 'constructor', 'custom']) {
  assert.equal(productEntry(['app', name]), null);
}
for (const [name, kind] of Object.entries({ archive: 'sess', projects2: 'proj', agile: 'proj', sources: 'src', knowledge: 'know' })) {
  assert.equal(trashEntry(name).href, '#/trash?tab=' + kind);
}
assert.equal(trashEntry('builder'), null);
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
  ].join('\n') },
  alias: LIVELY_NAMES, loader: { '.css': 'empty' }, bundle: true, write: false, format: 'iife',
  globalName: 'RT', target: 'es2022', define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;

async function run() {
  const host = document.getElementById('host');
  const writes = [], routes = [];
  let checks = 0, failing = true, denied = true;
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
  ];
  const file = { id: 52, title: '시험 파일.txt', path: 'docs/a.txt', project_id: 73, ext: 'txt', at: stamp };
  RT.state.me = { userId: 'demo', scopes: [] };
  window.fetch = async (url, opts) => {
    const u = new URL(url, location.href);
    const path = u.pathname;
    if (opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      writes.push({ path, body });
      if (denied) { denied = false; return json({ error: '복원 권한이 없습니다.' }, 403); }
      return json({ ok: true });
    }
    if (path === '/api/ui/deleted') {
      const origin = u.searchParams.get('entity');
      if (failing && origin === 'knowledge') return json({ error: '비공개 제목' }, 403);
      if (failing && origin === 'project') return json({ error: '중단' }, 503);
      return json({ entries: deleted });
    }
    if (path === '/api/ui/source-trash') return failing ? json({}, 503) : json({ entries: [file] });
    if (path === '/api/ui/deleted/snapshot') return json({ title: '시험 지식', body_md: '시험 지식 본문' });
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
  check(!!item('시험 원문') && writes[0].path === '/api/ui/deleted/restore', '거절된 원문은 성공으로 처리하지 않음');
  click(item('시험 원문'), '복원');
  await wait();
  check(writes[1].body.entity === 'source' && writes[1].body.key === '31', '원문을 제 키로 복원');
  click(item('시험 파일'), '복원');
  await wait();
  check(writes[2].path.includes('/projects/73/') && writes[2].path.endsWith('/restore') && writes[2].body.source_id === 52, '파일은 원래 프로젝트로 복원');
  check(!writes.some(w => /purge|delete$/.test(w.path)), '영구 삭제 없음');
  stop();
  check(redraw === null, '화면 종료 뒤 구독 해제');
  route = '#/trash';
  history.replaceState(history.state, '', route);
  const leave = RT.mount(host, { shell });
  tab(0).click();
  check(active(0) && location.hash === '#/trash', '기존 통합 휴지통 주소 보존');
  leave();
  return checks;
}
const html = '<!doctype html><meta charset=utf-8><div id="host"></div><pre id="out">PENDING</pre><script>' +
  bundle.replaceAll('</script', '<\\/script') + '\n(' + run.toString() + ')().catch(e => ({error:e.stack})).then(v => document.querySelector("#out").textContent=JSON.stringify(v)+"ENDRESULT");</script>';
const out = readOut(await dumpDom(chrome, { html, serve: true, timeoutMs: 90_000, prefix: 'app-route-trash-', args: ['--window-size=390,844'] }));
assert(out.text, out.out);
const result = JSON.parse(out.text);
assert(!result.error, result.error);
console.log('휴지통 복원', result, '건 통과');
