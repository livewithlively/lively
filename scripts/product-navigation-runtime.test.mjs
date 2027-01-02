#!/usr/bin/env node
// #6933. 설치한 제품과 내부 화면의 구별, 수정한 앱과 같은 이름의 앱, 기존 주소와 사용 중지.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const chrome = findChrome();
if (!chrome) {
  console.log('skip  크롬이 없어 제품 탐색 검증 미실행 (CHROME_BIN)');
  process.exit(0);
}
const bundle = buildSync({
  stdin: { contents: [
    "export * from './web/v2/apps.ts'",
    "export * from './web/v2/product-nav.ts'",
    "export * from './web/lib/product-routes.ts'",
    "export * from './web/lib/project-navigation.ts'",
    "export { state } from './web/core.ts'",
    "export { installSelectionMotion } from './web/lib/selection-motion.ts'",
  ].join('\n'), loader: 'ts', resolveDir: root },
  bundle: true, write: false, format: 'iife', globalName: 'P', target: 'es2022',
  define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;

async function run() {
  const products = ['company-brain', 'agent-record', 'projects', 'connect', 'dashboard', 'learn', 'browser', 'builder'];
  const installed = products.map(id => ({ id, enabled: id !== 'builder', modules: {} }));
  const config = key => installed.find(p => p.id === key);
  const me = P.state.me = { userId: 'fixture', scopes: ['admin'], product_apps: installed,
    developer_preview: false, agent_record: true, agile: true, vault: false };
  const builtin = (id, route) => ({ id, status: 'active', enabled: true, title: id === 'browser' ? '웹 브라우저' : id, source: { kind: 'builtin' },
    manifest: { system: { renderer: 'classic', route } } });
  const entries = [builtin('company-brain', '#/app/company-brain'), builtin('projects', '#/app/projects'),
    builtin('agent-record', '#/agents'), builtin('sources', '#/sources'), builtin('distill', '#/context'),
    builtin('agile', '#/agile'), { ...builtin('browser'), manifest: { system: { renderer: 'browser' }, ui: { pages: [{ key: 'main' }] } } }, builtin('archive', '#/archive'), builtin('passwords', '#/passwords'),
    { id: 'knowledge', title: '강의 자료', status: 'active', source: { kind: 'custom' }, manifest: { ui: { pages: [{ key: 'main' }] } } }];
  window.fetch = async href => new Response(JSON.stringify({ apps: new URL(href, location.href).pathname === '/api/ui/apps' ? entries : [] }));
  const check = (ok, msg) => { if (!ok) throw new Error(msg); };
  for (const [route, title] of [
    ['#/app/knowledge','컴퍼니 브레인'], ['#/app/company-brain','컴퍼니 브레인'], ['#/knowledge/review','컴퍼니 브레인'],
    ['#/sources','자료 · 컴퍼니 브레인'], ['#/taxonomy/ops','분류 · 컴퍼니 브레인'], ['#/context','수집 · 증류 · 컴퍼니 브레인'],
    ['#/context/distill/my-lane','증류 업무 설정 · 컴퍼니 브레인'],
    ['#/context/recall?source=old','지식 소환 · 컴퍼니 브레인'], ['#/context/records','세션 기록 · 컴퍼니 브레인'],
    ['#/agents','에이전트'], ['#/agents?tab=defaults','공통 설정 · 에이전트'], ['#/agents/inbox','승인 요청 · 에이전트'],
    ['#/app/terminal','세션 목록 · 에이전트'], ['#/app/sessions','세션 이력 · 에이전트'], ['#/archive?q=1','지난 세션 · 에이전트'], ['#/automation','자동화 · 에이전트'],
    ['#/app/projects2','프로젝트'], ['#/agile','계획 · 프로젝트'], ['#/agile?c=5&i=3','계획 · 프로젝트'], ['#/agile/scrum?d=2026-12-16','스크럼 · 프로젝트'],
    ['#/agile/retro','회고 · 프로젝트'], ['#/agile/backlog','백로그 · 프로젝트'], ['#/agile/%zz','계획 · 프로젝트'],
    ['#/trash?tab=proj&app=projects','프로젝트 휴지통'],
    ['#/k/specific',undefined], ['#/i/knowledge',undefined], ['#/sources/94',undefined], ['#/f?root=shared&path=a.md',undefined],
    ['#/agents/my-agent',undefined], ['#/projects2/p/7',undefined], ['#/s/a',undefined], ['#/trash',undefined],
  ]) check(P.productTabTitle(route) === title, '통합 화면 제목이 다릅니다. ' + route + ' ' + P.productTabTitle(route));
  P.openLaunchpad();
  await new Promise(r => setTimeout(r, 60));
  const tiles = () => [...document.querySelectorAll('.v2-pad-item b')].map(n => n.textContent);
  check(tiles().includes('컴퍼니 브레인'), '컴퍼니 브레인 한 앱이 없습니다. ' + tiles());
  check(tiles().includes('강의 자료'), '기존 화면과 키가 같은 워크스페이스 앱을 가렸습니다.');
  check(tiles().length === 7 && !tiles().includes('사용 가이드') && ['컴퍼니 브레인','에이전트','프로젝트','가져오기','대시보드','웹 브라우저'].every(x => tiles().includes(x)),
    '사용 가이드를 제외한 제품 6개와 워크스페이스 앱 1개 ' + tiles());
  const search = word => {
    const q = document.querySelector('.v2-pad-search');
    q.value = word;
    q.dispatchEvent(new Event('input'));
  };
  for (const [term, title, href] of [
    ['자료', '컴퍼니 브레인', '#/sources'], ['수집', '컴퍼니 브레인', '#/context'],
    ['스크럼', '프로젝트', '#/agile/scrum'], ['자동화', '에이전트', '#/automation'],
    ['지난 세션', '에이전트', '#/archive'],
  ]) {
    search(term);
    const tile = [...document.querySelectorAll('a.v2-pad-item')].find(n => n.querySelector('b')?.textContent === title);
    check(tile?.getAttribute('href') === href, term + ' 검색은 담당 앱의 해당 화면을 엽니다. ' + tile?.getAttribute('href'));
  }
  //  휴지통과 암호 관리는 앱 안의 화면이다. 그 이름으로 찾으면 담당 앱이 나오고, 어느 화면이 열리는지 함께 보인다.
  const found = word => {
    search(word);
    return JSON.stringify([...document.querySelectorAll('.v2-pad-item:not(.v2-pad-item--new)')].map(n => [n.querySelector('b').textContent, n.querySelector('small')?.textContent || '', n.getAttribute('href') || '']));
  };
  for (const word of ['휴지통', '지운 것']) check(found(word) === JSON.stringify([['프로젝트', '휴지통', '#/trash?tab=proj&app=projects'],
    ['컴퍼니 브레인', '휴지통', '#/trash?tab=know&app=company-brain'], ['에이전트', '휴지통', '#/trash?tab=sess&app=agent-record']]), word + ' 검색은 앱마다 그 앱의 휴지통을 엽니다. ' + found(word));
  check(found('컴퍼니 브레인') === JSON.stringify([['컴퍼니 브레인', '', '#/app/company-brain']]), '앱 이름으로 찾으면 앱만 보입니다. ' + found('컴퍼니 브레인'));
  check(found('비밀번호') === '[]', '암호 관리를 끈 워크스페이스에서는 찾지 않습니다. ' + found('비밀번호'));
  me.vault = true;
  for (const word of ['암호 관리', '비밀번호', '사이트 로그인']) check(found(word) === JSON.stringify([['웹 브라우저', '암호 관리', '']]), word + ' 검색은 웹 브라우저의 암호 관리를 엽니다. ' + found(word));
  document.querySelector('.v2-pad-item.is-first').click();
  check(location.hash === '#/passwords' && !document.querySelector('.v2-pad'), '찾은 암호 관리를 바로 엽니다. ' + location.hash);
  await P.primeInstalledApps();
  const omni = word => P.searchedApps(word).map(a => [a.title, P.foundScreen(a, word) || '', P.appHref(a, word)].join(' ')).join(' | ');
  check(omni('비밀번호') === '웹 브라우저 암호 관리 #/passwords' && omni('휴지통').split(' | ').length === 3 && !omni('웹 브라우저'), '통합검색도 같은 화면을 찾습니다. ' + omni('비밀번호') + ' / ' + omni('휴지통') + ' / ' + omni('웹 브라우저'));
  me.vault = false;
  history.replaceState(null, '', location.pathname);
  P.closeLaunchpad();
  const host = document.createElement('main');
  const pane = document.createElement('div');
  pane.className = 'v2-tabpane';
  pane.innerHTML = '<div class="aj-page"><header class="aj-top"><div class="aj-tabs"></div><div class="aj-savestate"><span class="aj-st-t"></span></div></header></div>';
  host.append(pane);
  document.body.append(host);
  const show = route => {
    P.showProductNavigation(pane, route);
    return host.querySelector('nav');
  };
  const links = () => [...host.querySelectorAll('.v2-product-links a')];
  // 세 앱 모두 맨 앞에 앱 이름이 같은 모양으로 서고, 누르면 그 앱의 첫 화면이 열린다.
  for (const [route, name, first] of [['#/sources','컴퍼니 브레인','#/app/knowledge'], ['#/automation','에이전트','#/agents'], ['#/agile','프로젝트','#/app/projects2']]) {
    show(route);
    const titles = links().map(a => a.textContent), weight = a => Number(getComputedStyle(a).fontWeight);
    check(titles[0] === name && titles.filter(t => t === name).length === 1 && links()[0].getAttribute('href') === first,
      '앱 이름은 맨 앞에 한 번만 ' + titles);
    check(weight(links()[0]) > weight(links().at(-1)), name + ' 이름이 메뉴와 구분됨');
  }
  const views = () => [...host.querySelectorAll('.v2-product-views a')];
  const href = word => links().find(a => a.textContent === word)?.getAttribute('href');
  const chosen = () => links().filter(a => a.hasAttribute('aria-current')).map(a => a.textContent).join();
  check(show('#/k/fixture?version=3')?.getAttribute('aria-label') === '컴퍼니 브레인' && chosen() === '지식', '옛 지식 주소에서 제품 앱 탐색');
  check(href('자료') === '#/sources' && href('분류') === '#/taxonomy' && href('수집 · 증류') === '#/context' &&
    href('세션 기록') === '#/context/records' && href('지식 소환') === '#/context/recall', '지식과 세 흐름을 한 앱에서 이동');
  show('#/sources/47');
  check(chosen() === '자료' && href('지식') === '#/k/fixture?version=3', '같은 창에서 자료를 거쳐 원래 문서와 버전으로 복귀');
  show('#/context/recall');
  check(chosen() === '지식 소환' && href('자료') === '#/sources/47', '소환 화면에서 같은 자료로 복귀');
  show('#/projects2/p/73');
  check(href('스크럼') === '#/agile/scrum?project_id=73' && href('계획') === '#/agile?project_id=73' &&
    href('회고') === '#/agile/retro?project_id=73', '프로젝트를 유지하며 계획·스크럼·회고로');
  const fromProject = new URLSearchParams('project_id=73&i=23&copy=plan');
  const fromTask = new URLSearchParams('task_id=95&c=3');
  check(P.keepWorkInPlan('#/agile/scrum', fromProject) === '#/agile/scrum?project_id=73' &&
    P.keepWorkInPlan('#/agile?new=cycle', fromTask) === '#/agile?new=cycle&task_id=95',
    '계획의 내부 링크에서도 선택을 옮기되 이전 편집 내용은 보내지 않음');
  check(P.keepWorkInPlan('#/agile?task_id=123', fromProject) === '#/agile?task_id=123' &&
    P.keepWorkInPlan('#/agile/backlog', new URLSearchParams('project_id=1&task_id=2')) === '#/agile/backlog' &&
    P.keepWorkInPlan('#/p/34', fromProject) === '#/p/34', '다른 선택과 다른 화면은 보존하고 모호한 선택은 무시');
  show('#/agile/retro?project_id=73&c=9');
  check(chosen() === '회고' && href('프로젝트') === '#/projects2/p/73', '회고에서 원래 프로젝트로');
  check(new URLSearchParams(href('계획').split('?')[1]).get('c') === '9', '회고에서 선택한 주기로 돌아감');
  //  프로젝트 → 백로그 → 프로젝트 → 백로그. 고른 프로젝트와 열어 둔 백로그 항목이 그대로 있다.
  show('#/projects2/p/73');
  const backlog = href('백로그');
  check(backlog === '#/agile/backlog?project_id=73', '프로젝트 메뉴에서 그 프로젝트의 백로그로 ' + backlog);
  show(backlog + '&i=31');
  check(chosen() === '백로그' && href('프로젝트') === '#/projects2/p/73', '백로그에서 원래 프로젝트로 ' + chosen() + ' ' + href('프로젝트'));
  show(href('프로젝트'));
  check(chosen() === '프로젝트' && /^#\/agile\/backlog\?/.test(href('백로그')) && new URLSearchParams(href('백로그').split('?')[1]).get('i') === '31', '프로젝트에서 보던 백로그 항목으로 ' + chosen() + ' ' + href('백로그'));
  show('#/agile?project_id=73&c=9&i=24&v=table');
  show(href('스크럼'));
  check(href('계획').includes('i=24') && href('계획').includes('v=table'), '계획의 항목과 보기 방식 유지');
  show('#/projects2/t/91');
  check(href('계획').includes('task_id=91') && !href('계획').includes('i=24') && !href('계획').includes('project_id'),
    '다른 과업으로 전환하면 이전 항목과 프로젝트는 제거');
  show('#/agile?task_id=45&c=13');
  check(href('프로젝트') === '#/projects2/t/45' && href('회고').includes('c=13'), '공유된 계획에서 과업·같은 주기의 회고로 이동');
  check(getComputedStyle(pane.querySelector('.aj-tabs')).display === 'none' &&
    getComputedStyle(pane.querySelector('.aj-top')).display === 'none', '중복된 계획 탭 숨김');
  pane.querySelector('.aj-st-t').textContent = '저장 중';
  check(getComputedStyle(pane.querySelector('.aj-top')).display !== 'none', '계획 입력의 저장 상태 유지');
  show('#/projects2/all');
  check(!href('계획').includes('task_id'), '전체 프로젝트로 이동하면 선택 해제');
  for (const width of [390, 768, 1440]) {
    host.style.width = width + 'px';
    const nav = show('#/trash?app=company-brain&tab=know');
    const list = nav.querySelector('.v2-product-links');
    const active = list.querySelector('[aria-current]');
    check(nav.getBoundingClientRect().width <= width && nav.scrollWidth <= width + 1 &&
      active.getBoundingClientRect().right <= list.getBoundingClientRect().right + 1, width + 'px에서 현재 탭과 앱 속성 단추 노출');
    for (const route of ['#/trash?app=company-brain&tab=know', '#/agents', '#/projects2/all']) {
      const menu = show(route);
      const links = menu.querySelector('.v2-product-links');
      check(links.scrollWidth <= links.clientWidth + 1 &&
        [...links.children].every(a => a.getBoundingClientRect().height >= 44),
        width + 'px에서 ' + menu.getAttribute('aria-label') + '의 전체 메뉴를 잘리지 않게 표시');
    }
  }
  const rail = document.createElement('nav');
  rail.className = 'v2-rail closed';
  rail.style.width = '76px';
  rail.innerHTML = '<button type="button" class="v2-rail-it on" data-app="knowledge"><span class="v2-rail-t" style="font-size:13px">컴퍼니 브레인</span></button>';
  document.body.append(rail);
  const title = rail.querySelector('.v2-rail-t');
  check(title.scrollWidth <= title.clientWidth && title.scrollHeight <= title.clientHeight + 1,
    '접힌 메뉴의 컴퍼니 브레인 이름 전체 표시');
  rail.remove();
  show('#/agents/report?tab=work');
  check(href('세션') === '#/app/terminal' && href('자동화') && href('공통 설정') && !views().length, '에이전트가 제공하는 세션·자동화·설정');
  check(href('에이전트') === '#/agents', '담당 한 명을 보는 중에 켜진 메뉴를 누르면 목록으로');
  check(['세션 목록', '세션 이력', '지난 세션'].every(x => !href(x)), '세션 화면은 메뉴 한 칸에 모음');
  show('#/app/sessions');
  check(chosen() === '세션' && views().map(a => a.textContent).join() === '목록,이력,지난 세션' &&
    views().filter(a => a.getAttribute('aria-current') === 'page').map(a => a.textContent).join() === '이력', '세션 안에서 목록·이력·지난 세션을 고름');
  check(views().map(a => a.getAttribute('href')).join() === '#/app/terminal,#/app/sessions,#/archive', '세션의 기존 주소 유지');
  views()[2].focus();
  show('#/archive?q=report');
  check(document.activeElement === views()[2] && views()[2].getAttribute('href') === '#/archive?q=report', '보기를 바꿔도 같은 자리에 초점 유지');
  show('#/automation');
  check(chosen() === '자동화' && href('에이전트') === '#/agents/report?tab=work', '담당별 업무 복귀');
  check(href('세션') === '#/archive?q=report' && !views().length, '다른 화면에 다녀오면 마지막으로 본 세션 화면으로');
  config('agent-record').modules.archive = false;
  show('#/app/terminal');
  check(views().map(a => a.textContent).join() === '목록,이력', '꺼진 화면은 보기에서도 제외');
  config('agent-record').modules.archive = undefined;
  config('agent-record').modules['ai-session'] = false;
  show('#/agents');
  check(href('지난 세션') === '#/archive?q=report' && !href('세션'), '하나만 남으면 그 화면의 이름으로 표시');
  config('agent-record').modules['ai-session'] = undefined;
  config('agent-record').modules.agents = me.agent_record = false;
  show('#/app/terminal');
  check(href('에이전트') === '#/app/terminal' && !links().some(a => /^#\/agents/.test(a.getAttribute('href'))) && !href('승인 요청') && !href('공통 설정') &&
    href('세션') && href('자동화'), '담당을 꺼도 세션과 자동화 메뉴를 유지하고 앱 이름은 세션 목록을 엶');
  check(!P.productOn(me, 'agents') && ['terminal', 'sessions', 'archive', 'automation', 's', 'agent-record'].every(key => P.productOn(me, key)), '담당 화면만 닫음');
  check(P.visibleApps().find(a => a.title === '에이전트')?.href === '#/app/terminal', '담당을 꺼도 앱 찾기에서 세션 목록으로 열림');
  config('agent-record').modules.agents = undefined;
  me.agent_record = true;
  config('company-brain').modules.distill = false;
  show('#/knowledge');
  check(!href('수집 · 증류') && href('AI 주입기 설정') === '#/context/deliver' && href('세션 기록') && href('지식 소환'), '수집 · 증류를 꺼도 전달 설정, 세션 기록, 지식 소환 메뉴 유지');
  check(['#/context/deliver', '#/context/deliver/injection?from=settings', '#/context/records', '#/context/recall?q=1'].every(route => P.routeOn(me, route)) &&
    !P.routeOn(me, '#/context') && !P.routeOn(me, '#/context/distill') && !P.routeOn(me, '#/context/delivery'), '수집 · 증류를 꺼도 전달 설정과 기록 화면은 열림');
  config('company-brain').modules.distill = undefined;
  // 수집 · 증류의 화면은 이 메뉴의 보기다. 액자 안에 앱 머리를 한 번 더 세우지 않는다.
  const picked = () => views().filter(a => a.getAttribute('aria-current') === 'page').map(a => a.textContent).join();
  show('#/context');
  check(views().map(a => a.textContent).join() === '실시간 현황,수집기 설정,증류 업무 설정,점검 설정,AI 주입기 설정,확인할 것' &&
    views().map(a => a.getAttribute('href')).join() === '#/context,#/context/sources,#/context/distill,#/context/checks,#/context/deliver,#/context/inbox' &&
    chosen() === '수집 · 증류' && picked() === '실시간 현황', '수집 · 증류의 여섯 화면을 제품 메뉴에서 고름 ' + views().map(a => a.textContent));
  for (const [route, view] of [['#/context/home','실시간 현황'], ['#/context/runs?d=1','실시간 현황'], ['#/context/sources/claude','수집기 설정'],
    ['#/context/distill/my%20lane','증류 업무 설정'], ['#/context/deliver/work','AI 주입기 설정'], ['#/context/inbox','확인할 것']]) {
    show(route);
    check(picked() === view && chosen() === '수집 · 증류', route + ' 하위 화면도 제 보기를 켬 ' + picked());
  }
  show('#/context/distill/my-lane');
  check(views()[2].getAttribute('href') === '#/context/distill', '증류 업무 하나를 보는 중에 켜진 보기를 누르면 목록으로');
  show('#/app/knowledge');
  check(href('수집 · 증류') === '#/context/distill/my-lane' && !views().length, '지식에 다녀오면 보던 증류 업무로');
  P.setProductMarks([{ href: '#/context/sources', level: 'warn', title: '수집기 1개가 멈췄습니다' }, { href: '#/context/inbox', n: 3 }]);
  show('#/context');
  const marked = views().filter(a => a.children.length).map(a => a.firstChild.textContent + ' ' + (a.querySelector('[title]')?.title || a.querySelector('b')?.textContent)).join();
  check(marked === '수집기 설정 수집기 1개가 멈췄습니다,확인할 것 3', '살펴볼 화면과 확인할 것의 수를 보기에 표시 ' + marked);
  P.setProductMarks([]);
  show('#/context');
  check(!views().some(a => a.children.length), '해결되면 표시를 지움');
  window.requestAnimationFrame = fn => setTimeout(fn, 0);   // 화면을 칠하지 않는 실행이라 그리기 신호가 오지 않는다
  P.installSelectionMotion(document);   // 보기가 많아 넘치면 그 묶음만 옆으로 밀린다
  for (const [width, route] of [390, 700, 768, 1040, 1440].flatMap(w => [[w, '#/app/sessions'], [w, '#/context/sources']])) {
    host.style.width = width + 'px';
    const menu = show(route), choice = menu.querySelector('.v2-product-views');
    await new Promise(r => setTimeout(r, 20));
    const box = choice.getBoundingClientRect();
    check(menu.scrollWidth <= width + 1 && box.right <= width + 1 && [...choice.children].every(a => a.scrollWidth <= a.clientWidth + 1) &&
      [...menu.querySelectorAll('.v2-product-links a')].every(a => a.getBoundingClientRect().height >= 44), width + 'px에서 보기가 잘리지 않음 ' + route);
    menu.remove();
  }
  // 휴대폰 규칙은 창 너비로 갈린다. 그 너비의 액자 안에서 잰다.
  for (const width of [360, 390]) for (const route of ['#/context/sources', '#/agents', '#/agile', '#/archive']) {
    const frame = document.createElement('iframe');
    frame.style.cssText = 'width:' + width + 'px;height:400px;border:0';
    frame.srcdoc = '<!doctype html><style>body{margin:0}' + document.querySelector('style').textContent + '</style>' + show(route).outerHTML;
    document.body.append(frame);
    await new Promise(r => { frame.onload = r; });
    const nav = frame.contentDocument.querySelector('.v2-product-nav'), list = nav.querySelector('.v2-product-links');
    const box = list.getBoundingClientRect(), info = nav.querySelector('button').getBoundingClientRect(), last = list.lastElementChild;
    check(box.height >= 44 && box.height <= 46, width + 'px 휴대폰에서 메뉴는 한 줄 ' + route + ' ' + box.height);
    check(Math.round(info.right) === width - 12 && info.width >= 44 && Math.abs((info.top + info.bottom) / 2 - (box.top + box.bottom) / 2) <= 1 && box.right <= info.left + 1,
      '앱 속성 단추는 그 줄의 오른쪽 끝, 메뉴와 겹치지 않음 ' + JSON.stringify([route, box.right, info.left, info.right]));
    list.scrollLeft = 9999;
    check(last.getBoundingClientRect().right <= list.getBoundingClientRect().right - 16, '끝까지 밀면 휴지통이 흐려지지 않고 보임 ' + route);
    frame.remove();
  }
  for (const route of ['#/i/sources', '#/app-grant/knowledge', '#/open/projects', '#/s/abc', '#/', '#/connect']) {
    check(!show(route), route + '에서 다른 제품의 메뉴가 남았습니다.');
  }
  config('builder').enabled = true;
  check(P.visibleApps().some(a => a.key === 'builder'), '선택 앱 활성화');
  me.developer_preview = true;
  check(P.visibleApps().some(a => a.key === 'previews'), '미리보기 허용');
  me.scopes = [];
  check(!P.visibleApps().some(a => a.key === 'previews'), '미리보기 권한 검사');
  config('company-brain').modules.sources = false;
  config('projects').modules.agile = false;
  show('#/app/projects2');
  check(!href('회고') && !href('계획'), '꺼진 계획 화면을 노출하지 않음');
  show('#/app/knowledge');
  check(!href('자료'), '꺼진 자료 화면을 노출하지 않음');
  check(!P.appShown(P.appByKey('sources')) && !P.appShown(P.appByKey('agile')), '이전 모듈별 꺼짐 보존');
  check(P.visibleApps().some(a => a.title === '컴퍼니 브레인'), '다른 자료 화면 사용 중지가 지식에 미치는 영향');
  check(!P.appShown(P.appByKey('passwords')), '암호 관리 별도 허용');
  me.vault = true;
  config('browser').modules.passwords = true;
  check(P.appShown(P.appByKey('passwords')), '암호 관리 허용');
  check(!P.visibleApps().some(a => a.key === 'passwords'), '암호 관리는 웹 브라우저 안에서 고름');
  config('browser').enabled = false;
  check(P.appShown(P.appByKey('passwords')) && !P.productOn(me, 'browser'), '웹 브라우저를 꺼도 암호 관리는 그대로 엶');
  check(P.visibleApps().find(a => a.key === 'passwords')?.route === 'passwords', '웹 브라우저를 끄면 암호 관리를 앱 찾기에서 따로 엶');
  return true;
}
const styles = ['../public/styles/40-v2.css', '../public/styles/47-v2-rail.css', '../public/styles/91-controls.css', '../apps/builtin/agile/ui/agile.css']
  .map(name => readFileSync(new URL(name, import.meta.url), 'utf8')).join('\n');
const html = '<!doctype html><meta charset="utf-8"><style>' + styles + '</style><pre id="out">PENDING</pre><script>' +
  bundle.replaceAll('</script', '<\\/script') + '\n(' + run.toString() + ')().catch(e => ({ error: e.stack })).then(v => document.querySelector("#out").textContent = JSON.stringify(v) + "ENDRESULT");</script>';
const out = readOut(await dumpDom(chrome, { html, serve: true, prefix: 'product-nav-', timeoutMs: 90000 }));
assert(out.text, out.out);
const result = JSON.parse(out.text);
assert.equal(result, true, result.error);
console.log('제품 앱 목록, 이전 화면 검색, 설치와 권한 판정 통과');
