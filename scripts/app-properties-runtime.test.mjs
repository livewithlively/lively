#!/usr/bin/env node
// #7040. 실제 메뉴와 창을 사용하되 앱 실행, 설치, 권한 부여와 서버 접근은 허용하지 않는다.
// 담당 추천의 쓰기는 화면에서 직접 승인하는 순서와 전송 자료를 모의 응답으로만 확인한다.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const chrome = findChrome();
if (!chrome) {
  console.log('skip  크롬이 없어 앱 속성 화면 검증 미실행 (CHROME_BIN)');
  process.exit(0);
}
const root = fileURLToPath(new URL('../', import.meta.url));
const bundle = buildSync({
  stdin: { resolveDir: root, loader: 'ts', contents: [
    "export { openLaunchpad } from './web/v2/apps.ts'",
    "export { appPropertiesRow, openAppProperties } from './web/v2/app-properties.ts'",
    "export { state } from './web/core.ts'",
  ].join('\n') },
  bundle: true, write: false, format: 'iife', globalName: 'AP', target: 'es2022',
  define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;

async function run() {
  const find = (s, parent = document) => parent.querySelector(s);
  const wait = () => new Promise(resolve => setTimeout(resolve, 20));
  const press = key => document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }));
  const failures = [], calls = [];
  let checks = 0;
  function check(ok, reason) { checks++; if (!ok) failures.push(reason); }
  const selection = () => find('.st-dbx[aria-label="앱 속성"]');
  const detailText = () => selection()?.textContent || '';
  const last = () => calls[calls.length - 1];
  const apps = [
    { kind: 'installed', id: 'off', title: '꺼진 앱', status: 'disabled' },
    { kind: 'installed', id: 'bad', title: '실패한 앱', status: 'failed' },
    { kind: 'installed', id: 'stopped', title: '멈춘 앱', status: 'stopped' },
    { kind: 'installed', id: 'knowledge', title: '회사 위키', status: 'active' },
  ];
  AP.state.me = { userId: 'fixture', scopes: [] };
  const recommendations = [
    { app: 'news', key: 'writer', title: '공지 작성', role: '<i>새 소식을 정리합니다.</i>', revision: 'v2',
      duties: [{ key: 'digest', title: '새 글 요약', task: '새 글을 요약한다' }],
      subscriptions: [{ kind: 'event', name: 'post.created', duty: 'digest', title: '새 글이 올라왔습니다.' }],
      needs: [{ name: 'knowledge_get', title: '지식 조회' }],
      plans: [{ duty: 'digest', patch: { title: '새 글 요약', task_md: '새 글을 요약한다', cron: '', enabled: true },
        triggers: [{ trigger: 'app-1', revision: 0, patch: { kind: 'event', name: 'post.created', app: 'news', duty: 'digest' } }] }] },
    { app: 'news', key: 'reader', title: '공지 검토', role: '공지를 검토합니다.', revision: 'v2' },
  ];
  let outdated = false, removed = '', mine = false;
  const posts = [];
  let connected = [];
  let rejected = false;
  let pending;
  window.fetch = async (href, opts) => {
    const url = new URL(href, 'https://fixture.test/');
    const q = url.searchParams, id = q.get('id'), kind = q.get('kind'), session = q.get('session_id');
    calls.push({ path: url.pathname, kind, id, session, page: q.get('page'), method: opts?.method || 'GET' });
    const reply = (r, code = 200) => new Response(JSON.stringify(r), { status: code });
    if (url.pathname === '/api/ui/dash/members') return reply({ members: [{ id: 'reviewer', display_name: '팀장' }] });
    if (url.pathname === '/api/ui/terminal/sessions') return reply({ sessions: [{ id: 'select-me', label: '선택한 대화' }] });
    if (url.pathname === '/api/ui/record/recommendations/news') {
      if (opts?.method === 'POST') {
        posts.push(JSON.parse(opts.body));
        return reply({ status: posts.at(-1).create ? 'proposed' : 'applied' });
      }
      return reply({ recommendations: outdated ? recommendations.map(t => ({ ...t, revision: 'new' })) : recommendations,
        agents: [{ key: 'reporter', name: '기존 담당' }], connected });
    }
    if (/^\/api\/ui\/apps\/crm\/(remove|discard)$/.test(url.pathname) && opts?.method === 'POST') { removed = url.pathname.split('/').pop(); return reply({ ok: true, removed: 'crm' }); }
    if (url.pathname === '/api/ui/apps') return reply({ apps: apps.map(a => ({ ...a, enabled: a.status === 'active' })) });
    if (url.pathname !== '/api/ui/app-properties') return reply({}, 404);
    if (!id) return reply({ apps });
    if (id === 'slow') return new Promise(resolve => { pending = () => resolve(reply({ title: '옛 요청' })); });
    if (id === 'denied') return reply({ error: '비공개 제목' }, 403);
    if (id === 'crm') {
      if (removed) return reply({ error: '없는 앱' }, 404);
      return reply({ kind, id, title: '고객 관리', status: 'active', enabled: true, provider: '워크스페이스', origin: 'custom', version: '1.0', has_server: false,
        can_toggle: true, can_remove: true, visibility: mine ? 'me' : 'all', checked_at: null, session_id: session, home: '#/app/dashboard', groups: [
          { kind: 'sessions', items: [{ name: '견적 검토', selected: true, at: '2026-12-30T01:02:03.456Z', settings: '#/s/box-1' },
            { name: '견적 검토', selected: true, settings: '#/s/box-2' }, { name: '바깥', settings: '#/s/a/../../x' }] },
          { kind: 'agents', items: [{ name: '영업 담당', settings: '#/agents/sales', reason: '이 앱을 배정받았습니다.' }] },
          { kind: 'history', items: [{ name: '제3판', version: '1.0', at: '2026-12-29T01:02:03.456Z' }] },
          { kind: 'impact', items: [{ name: '담당 에이전트 2건', reason: '영업 담당, 볼 권한이 없는 항목 1건' }, { name: '열린 대화 1건', reason: '견적 검토' }] },
        ] });
    }
    if (id === 'unavailable' && !rejected) { rejected = true; return reply({ error: '내부 오류' }, 503); }
    const found = apps.find(a => a.kind === kind && a.id === id);
    const items = Array.from({ length: 18 }, (_, i) => ({
      name: '도구 ' + (i + 1), provided: true, workspace: false, allowed: null, applied: true,
      source: '시험 앱', reason: '워크스페이스에서 껐습니다.', restart_required: true,
      settings: i === 0 ? '#/context/records' : '#/system/tools',
    }));
    return reply({
      kind, id, title: found?.title || '위키', status: found?.status || 'active',
      provider: '시험', origin: found ? 'modified' : 'builtin', version: '1.0', running: null,
      ...(id === 'knowledge' && kind === 'screen' ? { has_server:false } : {}),
      checked_at: null, session_id: session, error: id === 'bad' ? '기동에 실패했습니다.' : null,
      settings: id === 'bad' ? 'https://forbidden.test/' : '#/system/tools',
      recommendations: id === 'news' ? [...recommendations, { ...recommendations[0], app: 'wrong', title: '다른 앱' }]
        : id === 'context' || id === 'off' ? [{ ...recommendations[0], app: id, title:'다른 화면' }]
        : id === 'company-brain' ? [{ ...recommendations[0], app: id, title: '지식 정리' }] : undefined,
      groups: id === 'company-brain' ? [
        { kind: 'hooks', items: [{ name: '지식 소환', assigned: true, selected: false, applied: false, reason: '세션에서 껐습니다.' }] },
        { kind: 'permissions_history', total: 2, page: Number(q.get('page')) || 1, more: q.get('page') !== '2',
          items: [{ name: q.get('page') === '2' ? '두 번째 권한 변경' : '첫 권한 변경' }] },
      ] : id === 'empty' ? [] : [{ kind: 'tools', items }, { kind: 'events', items: [{ name: '<img src=x onerror=fail()>' }] },
        { kind: 'subscriptions', items: [{ name: '새 글 검토', source: '편집 (editor) · 호출 규칙 post', reason: '사건 · 새 소식' }] }],
    });
  };
  AP.openLaunchpad();
  await wait();
  const pad = find('.v2-pad');
  const input = find('.v2-pad-search');
  const search = q => { input.value = q; input.dispatchEvent(new Event('input')); };
  const tile = name => find('[aria-label="「' + name + '」 더 보기"]');
  const openTile = (name, mouse = false) => {
    const more = tile(name);
    const click = button => {
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
      button.focus();
      button.click();
    };
    if (mouse) click(more);
    else {
      more.focus();
      more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    const menu = [...document.querySelectorAll('.pn-ctx:not(.pop-out) .pn-ctx-i')];
    const props = menu.filter(b => b.textContent === '앱 속성');
    check(props.length === 1 && menu[0].textContent === '열기', name + ' 메뉴');
    if (mouse) click(props[0]);
    else {
      props[0].focus();
      props[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    return props[0];
  };
  check(!tile('꺼진 앱') && !tile('실패한 앱'), '중지 앱을 실행용 목록에서 제외');
  for (const alias of ['컴퍼니 브레인', '컴퍼니브레인', 'Company Brain']) {
    search(alias);
    check(tile('컴퍼니 브레인') && !tile('WIKI') && !tile('자료') && !tile('수집 · 증류'), alias + '으로 제품 한 개를 찾는다');
  }
  search('위키');
  const first = find('.v2-pad-item.is-first', pad);
  const wiki = tile('컴퍼니 브레인');
  openTile('컴퍼니 브레인');
  await wait();
  check(document.activeElement === selection(), '속성을 열면 대화상자에 초점');
  check(last().kind === 'screen' && last().id === 'knowledge' && !last().session, '기본 화면 식별');
  check(detailText().includes('별도 서버 없음'), '서버가 필요 없는 기본 화면');
  check(detailText().includes('선택 안 함') && !detailText().includes('도구 1'), '세션 미선택과 접힌 목록');
  find('.st-fb', selection()).click();
  check(detailText().includes('도구 12') && !detailText().includes('도구 13'), '첫 열두 개만 읽기');
  check(detailText().includes('워크스페이스 차단') && detailText().includes('내 권한 미확인') &&
    !detailText().includes('세션 적용') && detailText().includes('다시 시작해야 함'), '권한과 미선택 분리');
  find('.st-rst', selection()).click();
  check(detailText().includes('도구 18'), '더 보기');
  const filter = find('input', selection());
  filter.value = '도구 15'; filter.dispatchEvent(new Event('input'));
  check(detailText().includes('도구 15') && !detailText().includes('도구 14'), '종류별 검색');
  selection().querySelectorAll('.st-fb')[1].click();
  check(!find('img', selection()) && detailText().includes('<img'), '본문을 텍스트로 표시');
  check(detailText().includes('연결된 업무와 호출 규칙') && !detailText().includes('새 글 검토'), '업무와 규칙은 사건 선언과 따로 접어서 표시');
  selection().querySelectorAll('.st-fb')[2].click();
  check(['새 글 검토', '편집 (editor)', '호출 규칙 post', '사건 · 새 소식'].every(s => detailText().includes(s)), '담당과 연결된 업무 및 호출 규칙 표시');
  press('Escape');
  check(!selection() && pad.isConnected && input.value === '위키' && first?.matches('.is-first') &&
    first === find('.v2-pad-item.is-first', pad) && document.activeElement === wiki, '키보드로 닫으면 검색과 첫 결과를 유지하고 더 보기로 복귀');
  const company = tile('회사 위키');
  const row = openTile('회사 위키', true);
  // 마우스로 연 메뉴는 닫히는 동안에도 문서에 남아 있다.
  await wait();
  for (let i = 0; i < 30 && row.isConnected; i++) await wait();
  check(!row.isConnected && document.activeElement === selection(), '메뉴가 사라진 뒤에도 속성 창에 초점 유지');
  check(last().kind === 'installed' && last().id === 'knowledge' && detailText().includes('수정한 앱'), '같은 키의 수정 앱 구분');
  check(!detailText().includes('별도 서버 없음') && detailText().includes('확인하지 못함'), '서버 정보가 없는 구판은 미확인');
  find('[aria-label="닫기"]', selection()).click();
  check(!selection() && document.activeElement === company, '마우스로 연 속성을 닫으면 사라진 메뉴 대신 원래 더 보기로 복귀');
  search('');
  for (const a of apps.slice(0, 3)) {
    find('[aria-label="' + a.title + ' 앱 속성"]').click();
    await wait();
    check(selection() && last().id === a.id, a.title + ' 조회');
    if (a.id === 'bad') check(detailText().includes('기동에 실패') && !detailText().includes('설정 열기'), '실패 원인과 외부 설정 주소 차단');
    press('Escape');
  }
  search('위키');
  input.focus();
  input.setSelectionRange(0, 1);
  pad.style.cssText = 'height:96px;overflow:auto';
  find('.v2-pad-body', pad).style.minHeight = '480px';
  pad.scrollTop = pad.scrollHeight;
  const before = pad.scrollTop;
  check(before > 0 && input.getBoundingClientRect().bottom < pad.getBoundingClientRect().top, '검색칸이 보이지 않는 위치까지 스크롤');
  AP.appPropertiesRow('i:knowledge', 'sid-1').run();
  await wait();
  find('.st-fb', selection()).click();
  check(last().session === 'sid-1' && detailText().includes('세션 적용'), '현재 세션 명시');
  check([...selection().querySelectorAll('button')].filter(b => b.textContent === '설정 열기').length === 2,
    '앱과 같은 설정 경로를 항목마다 반복하지 않고 다른 설정은 유지');
  press('Escape');
  check(document.activeElement === input && input.value === '위키' && input.selectionStart === 0 && input.selectionEnd === 1 &&
    pad.scrollTop === before, '선택한 글과 스크롤 위치를 그대로 두고 원래 입력칸에 초점 복귀');
  AP.openAppProperties({ kind: 'installed', id: 'empty' });
  const lower = selection();
  AP.openAppProperties({ kind: 'installed', id: 'knowledge' });
  const upper = document.activeElement;
  find('[aria-label="닫기"]', lower).click();
  check(upper === selection() && document.activeElement === upper, '먼저 연 창이 닫혀도 위에 열린 창의 초점을 빼앗지 않음');
  press('Escape');
  AP.state.me.product_apps = [{ id: 'company-brain', enabled: true, modules: {} }];
  AP.appPropertiesRow('knowledge').run();
  await wait();
  check(last().kind === 'installed' && last().id === 'company-brain', '제품 앱의 속성을 읽음');
  const push = text => {
    const hit = [...selection().querySelectorAll('button')].find(b => b.textContent.trim() === text || b.getAttribute('aria-label') === text);
    if (!hit) throw new Error('단추 없음 ' + text + ' ' + detailText());
    hit.click();
  };
  push('세션 선택');
  await wait();
  push('선택한 대화');
  await wait();
  check(last().session === 'select-me', '세션을 직접 골라 적용 상태 조회');
  find('.st-fb', selection()).click();
  check(['담당 배정','세션 미선택','세션 미적용','세션에서 껐습니다.'].every(x => detailText().includes(x)), '배정과 선택 및 적용 제외 사유 구분');
  selection().querySelectorAll('.st-fb')[1].click();
  push('변경 이력 더 보기');
  await wait();
  check(last().page === '2' && last().session === 'select-me' && detailText().includes('첫 권한 변경') && detailText().includes('두 번째 권한 변경'), '세션과 이력 범위를 고정하고 다음 페이지를 이어 표시');
  press('Escape');
  delete AP.state.me.product_apps;
  AP.openAppProperties({ kind: 'installed', id: 'denied' });
  await wait();
  check(detailText().includes('권한이 없습니다') && !detailText().includes('비공개 제목'), '거절된 내용 숨김');
  press('Escape');
  AP.openAppProperties({ kind: 'installed', id: 'unavailable' });
  await wait();
  check(detailText().includes('다시 시도'), '일시 실패 안내');
  const retry = find('.st-dbd button', selection());
  retry.focus();
  retry.click();
  check(document.activeElement === selection(), '다시 시도 단추가 사라져도 로딩 중 속성 창에 초점 유지');
  await wait();
  check(detailText().includes('설정 열기'), '다시 시도 성공');
  check(document.activeElement === selection(), '다시 시도 결과를 표시한 뒤 속성 창에 초점 유지');
  press('Escape');
  AP.openAppProperties({ kind: 'installed', id: 'slow' });
  await wait();
  press('Escape');
  AP.openAppProperties({ kind: 'installed', id: 'empty' });
  pending();
  await wait();
  check(detailText().includes('표시할 항목이 없습니다.') && !detailText().includes('옛 요청'), '닫고 다시 열어도 옛 응답 무시');
  check(calls.filter(c => c.path === '/api/ui/terminal/sessions').length === 1, '직접 세션을 고를 때만 목록 한 번 조회');
  check(calls.every(c => c.method === 'GET' && ['/api/ui/apps', '/api/ui/app-properties', '/api/ui/terminal/sessions'].includes(c.path)), '쓰기, 앱 실행, 동의, 설치 없음');
  check(!location.hash && !document.querySelector('iframe'), '주소와 앱 실행 상태 유지');
  find('.st-gp header button', selection()).click();
  check(location.hash === '#/system/tools' && !selection(), '원래 담당 설정 화면 연결');
  const label = name => find('[aria-label="' + name + '"]');
  const change = (name, newValue) => {
    const field = label(name);
    field.value = newValue;
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const review = async (name) => { label(name + ' 검토').click(); await wait(); };
  AP.openAppProperties({ kind: 'screen', id: 'context' }, 'trial');
  await wait();
  check(last().kind === 'screen' && last().id === 'context' && !find('[aria-label$=" 검토"]') && !calls.some(c => c.id === 'distill'),
    '합친 옛 화면의 속성에서는 추천 담당을 따로 찾지 않음');
  press('Escape');
  AP.openAppProperties({ kind: 'installed', id: 'off' });
  await wait();
  check(detailText().includes('설치 상태') && !find('[aria-label$=" 검토"]'), '꺼진 앱의 추천은 검토할 수 없음');
  press('Escape');
  AP.openAppProperties({ kind: 'installed', id: 'company-brain' });
  await wait();
  check(document.querySelectorAll('[aria-label="지식 정리 검토"]').length === 1 && !posts.length, '지식 정리 담당은 컴퍼니 브레인의 속성에서 한 번만 추천');
  press('Escape');
  AP.openAppProperties({ kind: 'installed', id: 'news' });
  await wait();
  check(detailText().includes('공지 작성') && detailText().includes('공지 검토') && !detailText().includes('다른 앱') &&
    !calls.some(c => c.path.includes('/recommendations/')), '이 앱의 여러 추천만 표시하고 검토 전에는 담당을 조회하지 않음');
  outdated = true;
  await review('공지 작성');
  check(label('담당 추천 검토').textContent.includes('추천 내용이 바뀌었습니다') && !label('담당 선택 방식') && !posts.length,
    '오래된 추천은 자동 적용하지 않음');
  press('Escape');
  outdated = false;
  await review('공지 작성');
  check(label('담당 추천 검토').textContent.includes('<i>새 소식') && !find('i', label('담당 추천 검토')),
    '추천 역할에 있는 태그를 실행하지 않음');
  change('담당 선택 방식', 'existing');
  check(['새 글 요약', '앱 사건 · 새 글이 올라왔습니다.', '지식 조회'].every(x => label('담당 추천 검토').textContent.includes(x))
    && !/post\.created|knowledge_get/.test(label('담당 추천 검토').textContent), '담당을 만들기 전에 업무, 사건, 권한을 앱이 선언한 이름으로 표시');
  change('연결할 에이전트', 'reporter');
  change('담당 변경 이유', '공지 검토를 맡깁니다.');
  label('담당 변경 확인').click();
  await wait();
  check(!posts.length && find('.st-ask')?.textContent.includes('기존 담당'), '기존 담당을 선택해도 명시적으로 확인하기 전에는 변경하지 않음');
  press('Escape');
  await wait();
  check(!posts.length && label('연결할 에이전트').value === 'reporter', '확인을 취소하면 선택값과 입력을 유지함');
  label('담당 변경 확인').click();
  await wait();
  find('.st-ask .st-dft .btn-primary').click();
  await wait();
  check(posts.length === 1 && posts[0].agent === 'reporter' && !posts[0].create && posts[0].template === 'writer' &&
    posts[0].revision === 'v2' && !('sponsor_member' in posts[0]) && posts[0].apply && posts[0].op_key &&
    label('담당 추천 검토').textContent.includes('연결했습니다.'), '기존 담당에는 앱 요청 권한만 연결');
  press('Escape');
  connected = [{ key: 'reporter', name: '기존 담당' }];
  await review('공지 작성');
  check(label('업무를 맡을 에이전트') && label('담당 추천 검토').textContent.includes('앱 사건 · 새 글이 올라왔습니다.')
    && label('담당 추천 검토').textContent.includes('지식 조회') && !/post\.created|knowledge_get/.test(label('담당 추천 검토').textContent),
    '연결된 담당의 추천 업무에도 사건과 권한을 이름으로 표시');
  press('Escape');
  connected = [];
  await review('공지 검토');
  change('담당 선택 방식', 'new');
  await wait();
  check(!/추천 업무|필요한 권한/.test(label('담당 추천 검토').textContent), '앱이 업무와 권한을 적지 않은 추천에는 빈 줄을 만들지 않음');
  change('새 담당의 책임자', 'reviewer');
  change('담당 변경 이유', '새 담당을 만듭니다.');
  label('담당 변경 확인').click();
  await wait();
  check(posts.length === 1 && find('.st-ask').textContent.includes('팀장'), '새 담당과 책임자를 함께 확인');
  find('.st-ask .st-dft .btn-primary').click();
  await wait();
  check(posts.length === 2 && posts[1].create && posts[1].agent.startsWith('ag-') && posts[1].template === 'reader' &&
    posts[1].sponsor_member === 'reviewer' && posts[1].op_key !== posts[0].op_key && !('role' in posts[1]) &&
    label('담당 추천 검토').textContent.includes('승인'), '새 담당 제안은 승인 대기로 표시하고 서버의 추천 내용으로만 생성');
  check(calls.filter(c => c.method !== 'GET').every(c => c.path === '/api/ui/record/recommendations/news'),
    '추천을 적용하면서 앱 실행·도구 배정·설치를 요청하지 않음');
  for (let i = 0; i < 8 && find('.st-dbx'); i++) { press('Escape'); await wait(); }
  const crm = async () => { AP.openAppProperties({ kind: 'installed', id: 'crm' }, null); await wait(); selection().querySelectorAll('.st-fb').forEach(b => b.click()); };
  const button = (name, parent = selection()) => [...parent.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name || b.textContent.trim() === name);
  const tap = (name, parent = selection()) => { const b = button(name, parent); if (!b) throw new Error('단추 없음 ' + name + ' ' + parent?.textContent); b.click(); };
  const asked = () => find('.st-ask');
  const until = async test => { for (let i = 0; i < 40 && !test(); i++) await wait(); };
  await crm();
  check(selection().querySelectorAll('[aria-label="견적 검토 열기"]').length === 2, '이름이 같은 대화도 하나로 합치지 않고 각각 연다');
  check(!button('바깥 열기') && !/T01:02|\.456Z|box-1/.test(detailText()), '기계용 시각과 대화 번호를 보이지 않고 잘못된 주소는 열지 않음');
  check(!button('설정 열기') && button('앱 열기') && detailText().includes('이 앱을 배정받았습니다.'), '설정 화면이 없는 앱은 앱을 열고 담당의 이유를 표시');
  tap('견적 검토 열기');
  check(location.hash === '#/s/box-1' && !selection(), '연결된 대화를 바로 연다');
  await crm();
  tap('앱 끄기'); await until(asked);
  check(asked().textContent.includes('담당 에이전트 2건: 영업 담당, 볼 권한이 없는 항목 1건') && asked().textContent.includes('열린 대화 1건: 견적 검토')
    && !asked().textContent.includes('내가 볼 수 있는 연결'), '끄기 전에 멈추는 것을 종류별로 표시');
  tap('취소', find('.st-dft', asked())); await until(() => !asked()); await wait();
  tap('앱 지우기'); await until(asked);
  check(asked().textContent.includes('7일 동안 보관') && asked().textContent.includes('대화는 남습니다.') && !asked().textContent.includes('앱빌더에서 연 세션'), '지울 때 남는 것과 사라지는 것');
  tap('취소', find('.st-dft', asked())); await until(() => !asked()); await wait();
  check(!removed && selection(), '지우기 취소');
  const gone = [];
  window.addEventListener('lively:app-enabled', event => gone.push(event.detail));
  tap('앱 지우기'); await until(asked);
  tap('앱 지우기', asked()); await until(() => !selection());
  check(removed === 'remove' && !selection() && gone.length === 1 && gone[0].id === 'crm' && gone[0].enabled === false, '공개한 앱을 지우고 창을 닫은 뒤 목록에 알림');
  removed = ''; mine = true;
  await crm();
  tap('앱 지우기'); await until(asked);
  tap('앱 지우기', asked()); await until(() => !selection());
  check(removed === 'discard', '나만 보는 앱은 만든 사람의 지우기 창구를 사용');
  return { checks, failures };
}

const page = '<!doctype html><meta charset=utf-8><pre id="out">PENDING</pre><script>' +
  bundle.replaceAll('</script', '<\\/script') + '\n(' + run.toString() + ')().catch(e => ({error:e.stack})).then(v => document.querySelector("#out").textContent=JSON.stringify(v)+"ENDRESULT");</script>';
const out = readOut(await dumpDom(chrome, { html: page, serve: true, timeoutMs: 90_000, prefix: 'app-properties-', args: ['--window-size=1440,960'] }));
assert(out.text, out.out);
const result = JSON.parse(out.text);
assert(!result.error, result.error);
assert.deepEqual(result.failures, []);
assert(result.checks >= 69);
console.log('앱 속성', result.checks, '건 통과');
