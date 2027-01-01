#!/usr/bin/env node
// #7056. 실제 홈 입력칸·실행 선택기·세션 생성 호출을 묶고 모든 응답은 이 시험에서 공급한다.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const chrome = findChrome();
if (!chrome) {
  console.log('skip  크롬이 없어 새 세션 담당 선택 검증 미실행 (CHROME_BIN)');
  process.exit(0);
}
const root = fileURLToPath(new URL('../', import.meta.url));
const bundle = buildSync({
  stdin: { resolveDir: root, loader: 'ts', contents: [
    "export { createRunPicker } from './web/v2/run-picker.ts'",
    "export { launchComposer } from './web/v2/launch-composer.ts'",
    "export { bindOmniKey, setOmniHooks } from './web/v2/omni.ts'",
    "export { spawnSession } from './web/v2/quick-session.ts'",
    "export { openSessionAgent } from './web/v2/session-agent.ts'",
    "export { sessionAssetEditor } from './web/v2/session-assets.ts'",
    "export { state } from './web/core.ts'",
  ].join('\n') },
  bundle: true, write: false, format: 'iife', globalName: 'SA', target: 'es2022',
  define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;

async function run() {
  const failures = [], sent = [], writes = [];
  const catalogs = [], searches = [];
  let finishSearch, finishAgents, pendingAgents = 0;
  let checks = 0, mode = 'normal', nextFails = true, assigned = false, rejectChange = false;
  let assignmentReads = 0, settingsReads = 0;
  let expectedAgent = 'reviewer', guest = null, turned = false;
  const pause = () => new Promise(resolve => setTimeout(resolve, 20));
  const check = (ok, msg) => { checks++; if (!ok) failures.push(msg); };
  const until = async (condition, why) => {
    for (let i = 0; i < 75; i++) { if (condition()) return; await pause(); }
    throw new Error(why);
  };
  const phone = matchMedia('(max-width: 640px)').matches;
  const host = document.getElementById('host');
  const $ = q => host.querySelector(q);
  const agents = [
    { key: 'liv', name: '리브', default: true }, { key: 'reviewer', name: '검토 담당', default: false },
    { key: 'reviewer', name: '중복', default: false }, { key: '', name: '키 없음', default: false },
  ];
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
  SA.state.me = { userId: 'demo', scopes: [], agent_record: true };
  window.fetch = async (input, opts) => {
    const path = new URL(input, location.href).pathname;
    if (path === '/api/ui/operations') {
      const query = new URL(input, location.href).searchParams;
      searches.push(query);
      if (query.get('query') === '이전') return new Promise(end => {
        finishSearch = () => end(reply({ operations:[{name:'stale',title:'지난 결과'}] }));
      });
      if (query.get('query') === '거절') return reply({ error:'숨긴 업무' }, 403);
      if (query.get('query') === '긴 목록') return reply({ operations:Array.from({ length:600 }, (_, i) =>
        ({ name:'list_'+i, title:'긴 목록 '+i, app:'core:works', write:false })), next:30 });
      if (query.get('offset') === '30') return reply({ operations:[
        { name:'second', title:'다음 검색 결과', app:'core:works', write:false },
      ], next:null });
      return reply({ operations:[
        { name:'knowledge_search', title:'지식 찾기', app:'company-brain', write:false },
        { name:'reports.post', title:'보고서 쓰기', app:'reports', write:true, consent:true },
        { name:'helper.read', title:'도우미', app:'helper', write:false, consent:false },
        { name:'mail.read', title:'메일 읽기', app:'mail', write:false, consent:true },
        { name:'browser_tabs', title:'탭 목록', app:'browser', write:false },
      ], next:30 });
    }
    if (path === '/api/ui/run-settings') {
      if (new URL(input, location.href).searchParams.get('session_id') === 'my-session' && opts.cache === 'no-store') settingsReads++;
      return reply({}, 403);
    }
    if (path === '/api/ui/terminal/session-assets') {
      catalogs.push(new URL(input, location.href).searchParams);
      if (mode === 'catalog-denied') return reply({}, 403);
      return reply({ harness: 'codex', apps: [{ id: 'reports', title: '보고서', version: '1' }, { id: 'browser', title: '웹 브라우저' }],
        product_apps: [{ id: 'company-brain', title: '컴퍼니 브레인' }, { id: 'browser', title: '웹 브라우저' }], assets: [
        { kind: 'skill', source: 'app:reports', id: 'summarize', label: '요약', supported: true },
        { kind: 'skill', source: 'workspace', id: 'chrome-ops', label: '브라우저 조작', supported: true, provider: 'browser', provider_title: '웹 브라우저' },
        ...(mode.startsWith('paired') ? [
          { kind: 'skill', source: 'workspace', id: 'summarize', label: '웍스 요약', supported: true, pairedHook: 'notice' },
        ] : []),
        { kind: 'hook', source: 'workspace', id: 'required', label: '검사', supported: true, required: true, version: '4:internal-hash' },
        { kind: 'hook', source: 'workspace', id: 'notice', label: '알림', supported: mode !== 'paired-unsupported' },
        ...(mode === 'paired-duplicate' ? [
          { kind: 'hook', source: 'app:reports', id: 'notice', label: '보고서 알림', supported: true },
        ] : []),
        { kind: 'subagent', source: 'workspace', id: 'unknown', label: '기록', supported: false, required: mode === 'unsupported' },
      ] });
    }
    if (path === '/api/ui/terminal/sessions/my-session/apps') return reply({
      apps: [{ app_id: 'reports', title: '보고서' }], session_assets: { sessionId: 'my-session', harness: 'codex', appsRestricted: true,
        tools: ['knowledge_search'], apps: [{ id: 'hidden-app', state: 'hidden' }], active: [{ source: 'workspace', kind: 'hook', id: 'check', version: '1' }, { source: 'workspace', kind: 'hook', id: 'recall', label: '지식 소환', version: '7:h', provider: 'company-brain', provider_title: '컴퍼니 브레인' }],
        excluded: [{ kind: 'skill', id: 'lost', reason: 'changed' }], restartRequired: true },
    });
    if (opts?.method && opts.method !== 'GET') writes.push(path);
    if (path === '/api/ui/session-agent' && opts.cache === 'no-store') assignmentReads++;
    if (path === '/api/ui/session-agent' && guest) return reply({
      session: 'my-session', default: false, usable: true, can_change: false, agent: { key: 'host', name: '진행 담당' }, ...(guest.own ? { own_agent: agents[1] } : {}),
    });
    if (path === '/api/ui/session-agent' && turned) return reply({ session: 'my-session', default: true, usable: true,
      agent: { key: 'reviewer', name: '검토 담당' }, next_agent: { key: 'liv', name: '리브' } });
    if (path === '/api/ui/session-agent') return reply({
      session: 'my-session', default: !assigned, context_md: '내부 실행 안내문',
      agent: assigned && assigned !== 'liv' ? agents[1] : mode === 'no-default' ? null : agents[0],
      usable: assigned ? assigned !== 'stale' : !['default-stopped', 'no-default'].includes(mode),
    });
    if (path === '/api/ui/session-agent/attach' || path === '/api/ui/session-agent/detach') {
      const req = JSON.parse(opts.body);
      const attach = path.endsWith('/attach');
      check(req.session === 'my-session' && (attach ? req.agent === expectedAgent : !('agent' in req)), '대상 세션과 담당만 전달');
      if (rejectChange) return reply({ error: '비공개 담당' }, rejectChange);
      if (guest) guest.own = false;
      assigned = attach ? req.agent : false;
      return reply({ session: req.session, ...(attach ? { attached: true, agent: agents.find(a => a.key === assigned) } : { detached: true }) });
    }
    if (path === '/api/ui/session-agents') {
      if (mode === 'old') return reply({}, 404);
      if (mode === 'denied') return reply({ agents }, 403);
      if (mode === 'empty') return reply({ agents: [] });
      if (mode === 'only-default') return reply({ agents: [agents[0]] });
      if (['default-stopped', 'no-default'].includes(mode)) return reply({ agents: [agents[1]] });
      if (mode === 'retry') { mode = 'normal'; return reply({}, 503); }
      if (mode === 'pending') {
        pendingAgents++;
        if (pendingAgents === 1) return new Promise(end => { finishAgents = () => end(reply({agents})); });
      }
      return reply({ agents });
    }
    if (path === '/api/ui/terminal/config') return reply({
      nodes: [{ id: 'pc', name: '내 컴퓨터', online: true, mine: true, harnesses: ['codex'] }],
      harnesses: [{ key: 'codex', label: 'Codex', flags: [] }], members: [],
    });
    if (['/api/ui/terminal/sessions', '/api/ui/v6/projects/73/sessions'].includes(path)) {
      sent.push({ path, ...JSON.parse(opts.body) });
      await pause();
      if (nextFails) { nextFails = false; return reply({ error: '이 담당에게 요청할 수 없습니다.' }, 403); }
      return reply({ session: { id: 'session-' + sent.length } });
    }
    return reply({});
  };
  let savedDraft = '';
  const composer = SA.launchComposer(host, {
    text: '초안',
    draft: { text: '', onChange: text => { savedDraft = text; } },
    dests: [{ proj: { id: 73, name: '검토 프로젝트' }, done: false }],
  });
  host.append(composer.destWrap, composer.card);
  const select = $('.v2-run-agent'), send = $('.v2-launch-send'), draft = $('.v2-launch-in');
  const press = (key, init = {}) => document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  const choose = (i, expected = 2) => {
    if (phone) {
      $('.v2-phone-home-run-toggle')?.click();
      $('[data-run-axis="v2-run-agent"]').click();
      const choices = document.querySelectorAll('.v2-run-phone-menu [role=menuitemradio]');
      check(choices.length === expected && choices[0].getAttribute('aria-checked') === 'true', '휴대폰 담당 선택 표시');
      choices[i].click();
    } else {
      const current = $('.v2-run-agent');
      current.focus();
      current.selectedIndex = i;
      current.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };
  await until(() => !select.hidden && !$('.v2-run-prov').disabled, '담당 선택기 읽기');
  check(select.value === '' && select.options[0].label.includes('리브'), '기본 담당 표시');
  if (phone) check($('.v2-phone-home-run-toggle')?.textContent.includes('리브'), '접힌 실행 설정에도 새 대화의 실제 기본 담당 표시');
  check(select.options.length === 2 && select.options[1].value === 'reviewer',
    '기본 담당을 포함해 유효한 후보를 한 번씩만 표시');
  const project = $('.v2-dest-in');
  project.focus();
  project.value = '#73';
  project.dispatchEvent(new Event('input', { bubbles: true }));
  press('Enter');
  draft.focus();
  draft.value += ' 유지';
  draft.dispatchEvent(new Event('input', { bubbles: true }));
  draft.setSelectionRange(0, 2);
  const preserved = () => $('.v2-launch-in') === draft && draft.value === '초안 유지' && savedDraft === draft.value &&
    draft.selectionStart === 0 && draft.selectionEnd === 2 && $('.v2-dest-chip')?.textContent.includes('검토 프로젝트') &&
    select.value === 'reviewer' && !sent.length && !location.hash;
  choose(1);
  check(preserved(), '프로젝트를 Enter로 고르고 담당을 지정해도 초안과 선택한 글을 유지');
  check(!JSON.stringify(localStorage).includes('reviewer'), '브라우저 설정에 담당을 저장하지 않음');
  if (phone) {
    const toggle = $('.v2-phone-home-run-toggle');
    const agent = $('[data-run-axis="v2-run-agent"]');
    agent.click();
    const rows = document.querySelectorAll('.v2-run-phone-menu [role=menuitemradio]');
    press('ArrowDown');
    check(rows.length === 2 && document.activeElement === rows[0], '휴대폰 담당 메뉴에서 방향키로 다른 후보에 이동');
    press('Escape');
    check(document.activeElement === agent && !document.querySelector('.v2-run-phone-menu') && preserved(),
      '후보 선택을 취소하면 담당과 초안을 유지하고 원래 단추로 복귀');
    press('Escape');
    check(toggle.getAttribute('aria-expanded') === 'false' && toggle.textContent.includes('검토 담당'), '접힌 상태에서 담당 확인');
  }
  const control = label => document.querySelector('[aria-label="' + label + '"]');
  const change = (label, key) => {
    const target = control(label);
    target.value = key;
    target.dispatchEvent(new Event('change', { bubbles: true }));
  };
  check(!catalogs.length, '기본 설정에서 앱과 도구 목록을 불필요하게 조회하지 않음');
  const chosenMode = () => control('라이블리 모드').querySelector('[aria-checked="true"]');
  $('.v2-launch-gear').click();
  const originalMode = chosenMode();
  originalMode.focus();
  press('ArrowDown');
  check(chosenMode() !== originalMode && document.activeElement === chosenMode(), '방향키로 실행 설정 변경');
  press('Escape');
  check(!document.querySelector('.v2-def-box') && preserved(), '설정을 취소해도 담당과 프로젝트, 작성 중인 초안을 유지');
  const openAssets = async () => {
    $('.v2-launch-gear').click();
    document.querySelector('.v2-def-body summary[data-session-assets]').click();
    await until(() => control('이번 대화의 앱'), '이번 대화의 도구 선택');
  };
  await openAssets();
  for (const [label, text] of [['답변 방식', '간단히 설명'], ['세션 메모', '이번 대화 메모'], ['이번 요청의 답변 방식', '표로 작성']]) {
    const field = control(label);
    check(!!field, label + ' 입력');
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  check(chosenMode().dataset.v === originalMode.dataset.v, '취소한 설정은 다시 열 때 적용하지 않음');
  check(catalogs[0].get('harness') === 'codex' && catalogs[0].get('agent_key') === 'reviewer', '고른 AI와 담당으로 실행 목록 요청');
  change('이번 대화의 스킬', 'pick');
  check(!control('스킬 · 요약'), '연결되지 않은 앱의 스킬은 고르지 못함');
  check(!!control('스킬 · 브라우저 조작') && !control('앱 · 컴퍼니 브레인'), '기본값에서는 기본 앱의 스킬을 함께 제공');
  change('이번 대화의 앱', 'pick');
  check(['컴퍼니 브레인', '웹 브라우저'].every(name => control('앱 · ' + name)?.checked) && !control('앱 · 보고서').checked &&
    control('앱 · 웹 브라우저').closest('label').textContent.includes('기본 앱') &&
    document.querySelectorAll('[aria-label="앱 · 웹 브라우저"]').length === 1, '켜진 기본 앱은 고르지 않아도 켜진 상태로 한 번만 표시');
  control('앱 · 웹 브라우저').click();
  check(!control('앱 · 웹 브라우저').checked && !control('스킬 · 브라우저 조작'), '이 대화에서 끈 기본 앱의 스킬은 고를 수 없음');
  control('앱 · 보고서').click();
  control('스킬 · 요약').click();
  change('이번 대화의 훅', 'pick');
  check(control('훅 · 검사').checked && control('훅 · 검사').disabled && !control('훅 · 알림').checked,
    '필수 훅은 해제할 수 없고 선택 훅은 비워 둘 수 있음');
  const caption = control('훅 · 검사').closest('label').textContent;
  check(caption.includes('웍스') && caption.includes('버전 4') && !caption.includes('internal-hash'), '화면에는 출처와 버전 번호만 표시');
  change('이번 대화의 하위 에이전트', 'pick');
  check(control('하위 에이전트 · 기록').disabled, '지원하지 않는 기능 선택 차단');
  change('이번 대화의 하위 에이전트', 'default');
  change('이번 대화의 명령', 'pick');
  const tool = '이번 대화의 라이블리 도구';
  const search = q => {
    const input = control('라이블리 도구 찾기');
    input.value = q;
    input.dispatchEvent(new Event('input', { bubbles:true }));
    control('라이블리 도구 검색').click();
  };
  check(!searches.length && control(tool)?.value === 'default', '도구 목록은 기본값을 쓰고 처음에 조회하지 않음');
  change(tool, 'pick');
  check(!searches.length && control('라이블리 도구 찾기'), '직접 선택을 펼쳐도 검색 전에는 도구를 불러오지 않음');
  search('이전');
  search('지식');
  const found = name => control('라이블리 도구 · ' + name);
  await until(() => found('knowledge_search'), '도구 검색 결과');
  check(searches[1].get('limit') === '30' && searches[1].get('offset') === '0' && searches[1].get('query') === '지식',
    '이름과 제목으로 첫 30개만 검색');
  finishSearch();
  await pause();
  check(!found('stale') && found('knowledge_search'), '늦은 검색 응답을 무시함');
  check(found('helper.read').disabled && found('helper.read').closest('label').textContent.includes('동의 필요'),
    '동의하지 않은 앱 도구는 동의가 필요함을 안내하며 선택 불가');
  check(found('mail.read').disabled && found('mail.read').closest('label').textContent.includes('연결'),
    '앱을 직접 선택한 경우 연결 목록 밖의 앱 도구는 선택 불가');
  check(found('browser_tabs').disabled && found('browser_tabs').closest('label').textContent.includes('이 대화에서 끈 앱'),
    '이 대화에서 끈 기본 앱의 도구는 선택 불가');
  found('knowledge_search').click();
  found('reports.post').click();
  control('라이블리 도구 다음 결과').click();
  await until(() => found('second'), '두 번째 목록');
  check(searches.at(-1).get('offset') === '30' && found('knowledge_search').checked && !found('helper.read'),
    '다른 검색 페이지에서도 선택한 도구만 유지');
  search('거절');
  await until(() => document.querySelector('.v2-session-assets').textContent.includes('검색할 권한'), '검색 권한 거절');
  check(!document.querySelector('.v2-session-assets').textContent.includes('숨긴 업무') && found('reports.post').checked, '권한 오류 때 도구 선택 보존과 내부 문구 숨김');
  document.querySelector('.v2-def-acts .btn-primary').click();
  await pause();
  check(!document.querySelector('.v2-def-box') && preserved(), '도구를 저장해도 담당과 프로젝트, 작성 중인 초안을 유지');
  check(!JSON.stringify(localStorage).includes('summarize'), '이번 대화의 선택을 다음 대화의 기본값에 저장하지 않음');
  SA.setOmniHooks({ data: () => ({ projects: [], sessions: [], lists: [], folders: [] }),
    open: () => check(false, '단축키만으로 다른 화면을 열지 않음') });
  SA.bindOmniKey();
  draft.focus();
  press('ㅏ', { code: 'KeyK', ctrlKey: true });
  check(document.activeElement.matches('[role="combobox"][aria-label="통합검색"]'), '한글 입력 중에도 Ctrl+K로 통합검색에 이동');
  press('Escape');
  check(!control('통합검색') && document.activeElement === draft && preserved(), '검색을 닫으면 쓰던 글과 선택 위치, 프로젝트와 담당 유지');
  control('프로젝트 지우기').click();
  send.click();
  check(select.disabled, '보내는 중 담당 변경 차단');
  await until(() => sent.length === 1 && !send.disabled, '권한 거절 뒤 복귀');
  check(sent[0].path === '/api/ui/terminal/sessions' && sent[0].agent_key === 'reviewer' && sent[0].initialPrompt === '초안 유지', '첫 지시와 담당을 함께 요청');
  check(sent[0].session_settings?.response === '간단히 설명' && sent[0].session_settings?.notes === '이번 대화 메모' &&
    sent[0].request_settings?.response === '표로 작성', '대화와 이번 지시가 구분됨');
  check(!JSON.stringify(localStorage).includes('간단히 설명') && !JSON.stringify(localStorage).includes('이번 대화 메모') &&
    !JSON.stringify(localStorage).includes('표로 작성'), '대화별 설정을 전역에 저장하지 않음');
  check(sent[0].session_assets.apps.join(',') === 'reports' && sent[0].session_assets.skills.join(',') === 'summarize' &&
    sent[0].session_assets.hooks.join(',') === 'required' && sent[0].session_assets.commands.length === 0 &&
    !('subagents' in sent[0].session_assets), '필수 항목, 선택, 모두 해제, 기본값을 구분');
  check(sent[0].session_assets.apps_off.join(',') === 'browser', '이 대화에서 끈 기본 앱만 따로 전달');
  check(sent[0].session_assets.tools.join(',') === 'knowledge_search,reports.post' && !JSON.stringify(localStorage).includes('knowledge_search'),
    '직접 선택한 도구 이름만 세션 요청에 포함하고 브라우저 기억에는 남기지 않음');
  check(select.value === 'reviewer' && draft.value === '초안 유지' && savedDraft === draft.value && !location.hash,
    '실패 시 탭 초안을 복구하고 다른 담당으로 자동 전환 금지');
  send.click();
  await until(() => sent.length === 2 && !draft.value, '보내기 완료');
  check(sent[1].agent_key === 'reviewer' && select.value === '' && savedDraft === '', '생성 성공 후 담당과 탭 초안 초기화');
  check(JSON.stringify(sent[0].session_assets) === JSON.stringify(sent[1].session_assets), '실패 후 재전송에도 같은 선택을 유지함');
  check(sent[1].request_settings?.response === '표로 작성' && sent[1].session_settings?.notes === '이번 대화 메모', '실패 뒤 같은 대화별 설정으로 재시도');
  check(location.hash === '#/s/session-2', '새 세션으로 이동');
  draft.value = '기본 담당 호출';
  draft.dispatchEvent(new Event('input', { bubbles: true }));
  send.click();
  await until(() => sent.length === 3 && !draft.value, '기본 담당 보내기');
  check(!Object.hasOwn(sent[2], 'session_settings') && !Object.hasOwn(sent[2], 'request_settings'), '다음 세션에는 대화·지시별 설정을 전달하지 않음');
  check(!Object.hasOwn(sent[2], 'agent_key'), '다음 세션은 서버 기본값');
  check(!Object.hasOwn(sent[2], 'session_assets'), '다음 새 세션에는 앱과 도구를 자동으로 추가하지 않음');
  const picker = SA.createRunPicker({ chooseAgent: true });
  host.replaceChildren(picker.el);
  await until(() => !$('.v2-run-agent').hidden, '프로젝트 담당 목록');
  choose(1);
  await SA.spawnSession('프로젝트 요청', { projectId: 73, run: picker.value() });
  check(sent[3].path === '/api/ui/v6/projects/73/sessions' && sent[3].agent_key === 'reviewer', '프로젝트 첫 지시로 담당 전달');
  picker.resetAgent();
  check(!Object.hasOwn(picker.value(), 'agentKey'), '프로젝트도 이전 담당 초기화');
  picker.destroy();
  // 리브만 있는 새 웍스에서도 담당 칸은 리브로 정해져 있다.
  mode = 'only-default';
  const solo = SA.createRunPicker({ chooseAgent: true });
  host.replaceChildren(solo.el);
  await until(() => !$('.v2-run-agent').hidden, '기본 담당만 있는 웍스');
  const options = $('.v2-run-agent').options;
  check(options.length === 1 && options[0].label.includes('리브') && !Object.hasOwn(solo.value(), 'agentKey'),
    '담당이 한 명이면 리브 한 줄만 보인다');
  await SA.spawnSession('리브에게 요청', { run: solo.value() });
  check(!Object.hasOwn(sent[4], 'agent_key') && sent[4].path === '/api/ui/terminal/sessions', '기본 담당은 배정을 따로 싣지 않는다');
  solo.destroy();
  mode = 'normal';
  let changed = '보존';
  const different = SA.sessionAssetEditor('codex', 'liv', { harness:'codex', agent:'reviewer', values:{ skills:[] } },
    next => { changed = next; });
  host.replaceChildren(different.view);
  check(!different.save('default') && changed === '보존', '담당이 달라졌을 때 기존 제한을 묵시적으로 없애지 않음');
  await until(() => control('이번 대화의 앱'), '변경한 담당의 선택 목록');
  check(!different.save('default') && changed === '보존', '목록 조회만으로 기본값을 선택하지 않음');
  different.view.querySelector('button').click();
  check(different.save('default') && changed === undefined, '명시적으로 기본값을 선택하면 이전 설정을 비움');
  different.dispose();
  mode = 'catalog-denied';
  changed = '보존';
  const unavailable = SA.sessionAssetEditor('codex', 'reviewer', { harness:'codex', agent:'reviewer', values:{ apps:['reports'] } },
    next => { changed = next; });
  host.replaceChildren(unavailable.view);
  unavailable.view.open = true;
  await until(() => unavailable.view.textContent.includes('볼 권한이 없습니다'), '목록을 더는 열 수 없음');
  const clear = unavailable.view.querySelector('button');
  check(!clear.hidden && changed === '보존', '목록을 더는 볼 수 없어도 이전 선택을 직접 거둘 수 있음');
  clear.click();
  check(unavailable.save('default') && changed === undefined, '목록을 읽지 않고도 직접 기본값으로 복귀');
  unavailable.dispose();
  const editor = async () => {
    const pane = SA.sessionAssetEditor('codex', '', undefined, next => { changed = next; });
    host.replaceChildren(pane.view);
    pane.view.open = true;
    await until(() => control('이번 대화의 앱'), '설정 확인');
    return pane;
  };
  mode = 'unsupported';
  const blocked = await editor();
  check(!blocked.save('default') && blocked.view.textContent.includes('필수 항목을 지원하지 않습니다') && !changed,
    '필수 검사를 지원하지 않는 AI에는 선택을 저장하지 않음');
  blocked.dispose();
  mode = 'paired';
  const paired = await editor();
  check(!catalogs.at(-1).has('agent_key'), '기본 담당을 고른 경우 서버에 담당 식별자를 지정하지 않음');
  change('이번 대화의 앱', 'pick');
  control('앱 · 보고서').click();
  change('이번 대화의 스킬', 'pick');
  control('스킬 · 웍스 요약').click();
  change('이번 대화의 훅', 'pick');
  check(control('훅 · 알림').checked && control('훅 · 알림').disabled, '선택한 스킬에 필수인 훅을 해제할 수 없음');
  check(paired.save('default') && changed.values.skills.join(',') === 'workspace/summarize'
    && changed.values.hooks.includes('notice'), '같은 이름의 앱과 웍스 스킬을 구분하고 함께 선택해야 할 훅을 보냄');
  paired.dispose();
  for (mode of ['paired-duplicate', 'paired-unsupported']) {
    const another = await editor();
    change('이번 대화의 앱', 'pick');
    control('앱 · 보고서').click();
    change('이번 대화의 스킬', 'pick');
    control('스킬 · 웍스 요약').click();
    change('이번 대화의 훅', 'pick');
    if (mode === 'paired-duplicate') {
      const other = control('훅 · 보고서 알림');
      check(!other.checked && !other.disabled && another.save('default') &&
        changed.values.hooks.includes('workspace/notice') && !changed.values.hooks.includes('app:reports/notice'),
        '짝을 고를 때 이름이 같은 다른 앱의 훅을 켜지 않음');
    } else {
      check(!another.save('default') && another.view.textContent.includes('지원하지 않습니다'),
        '선택한 스킬의 훅을 실행할 수 없다면 저장 전에 안내');
    }
    another.dispose();
  }
  mode = 'paired';
  const limited = await editor();
  change(tool, 'pick');
  check(limited.save('default') && changed.values.tools.length === 0, '도구 전체 해제는 빈 목록');
  change(tool, 'default');
  check(limited.save('default') && !changed, '기본값 복귀는 tools 생략');
  change(tool, 'pick');
  search('긴 목록');
  await until(() => found('list_29'), '도구 30개 표시');
  check(!found('list_30') && !found('list_599') && control('라이블리 도구 다음 결과'),
    '응답이 요청보다 길어도 한 번에 30개만 표시');
  search('reports.post');
  await until(() => found('reports.post'), '도구 식별자로 검색');
  found('reports.post').click();
  check(limited.save('default') && changed.values.tools.join(',') === 'reports.post'
    && !('toolApps' in changed.values), '서버로 보내는 범위에는 도구의 출처를 넣지 않음');
  const prior = changed;
  change('이번 대화의 앱', 'pick');
  check(!limited.save('default') && found('reports.post').checked && !found('reports.post').disabled,
    '연결할 앱이 바뀌면 이전 도구를 보존하고 잘못된 선택은 저장하지 않음');
  found('reports.post').click();
  check(limited.save('default') && !changed.values.tools.length, '연결을 거둔 앱의 선택도 직접 해제 가능');
  limited.dispose();
  const reopened = SA.sessionAssetEditor('codex', '', prior, next => { changed = next; });
  host.replaceChildren(reopened.view);
  reopened.view.open = true;
  await until(() => found('reports.post'), '다시 연 창에서 이전 선택 유지');
  change('이번 대화의 앱','pick');
  check(!reopened.save('default') && found('reports.post').checked, '설정 창을 다시 열어도 설치 앱의 도구 제한을 지킴');
  control('앱 · 보고서').click();
  check(reopened.save('default') && changed.values.tools.join(',') === 'reports.post'
    && changed.values.apps.join(',') === 'reports', '같은 앱을 연결하면 선택한 도구를 다시 저장할 수 있음');
  reopened.dispose();
  for (mode of ['old', 'denied', 'empty']) {
    const p = SA.createRunPicker({ chooseAgent: true });
    host.replaceChildren(p.el);
    await pause();
    check($('.v2-run-agent').hidden && !Object.hasOwn(p.value(), 'agentKey'), mode + ' 후보와 키 숨김');
    p.destroy();
  }
  mode = 'retry';
  const retry = SA.createRunPicker({ chooseAgent: true });
  host.replaceChildren(retry.el);
  await until(() => !$('.v2-run-agent').hidden, '목록 다시 시도');
  mode = 'pending';
  choose(1, 2);
  await until(() => finishAgents, '첫 재시도 접수');
  const retrySelect = $('.v2-run-agent');
  retrySelect.selectedIndex = 1;
  retrySelect.dispatchEvent(new Event('change', { bubbles: true }));
  await pause();
  check(pendingAgents === 1, '담당 목록 재시도 중 두 번째 선택이 앞선 응답을 덮지 않음');
  finishAgents();
  mode = 'normal';
  await until(() => $('.v2-run-agent').options[1]?.value === 'reviewer', '다시 시도 후 후보를 받음');
  check(!Object.hasOwn(retry.value(), 'agentKey'), '목록을 다시 받아도 자동 지정하지 않음');
  retry.destroy();
  check(writes.length === 5 && sent.length === 5, '세션 생성 이외의 계정·담당 변경 없음');
  const panel = () => document.querySelector('[role="dialog"][aria-label="세션 담당"]');
  async function edit() {
    SA.openSessionAgent('my-session');
    await until(() => panel()?.querySelector('select'), '기존 세션 담당 읽기');
    return panel().querySelector('select');
  }
  const save = async (select, value) => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await pause();
    panel().querySelector('.st-svb .btn-primary').click();
    await pause();
  };
  const first = await edit();
  check(writes.length === 5 && !panel().textContent.includes('내부 실행 안내문'), '기존 세션 열 때 담당을 바꾸거나 실행 안내를 노출하지 않음');
  control('이 대화의 앱과 도구 확인').click();
  await until(() => control('대화의 앱과 도구')?.querySelector('.st-fb'), '이 대화에 적용한 항목 확인');
  const actual = control('대화의 앱과 도구');
  actual.querySelectorAll('.st-fb').forEach(btn => btn.click());
  check(actual.textContent.includes('선택한 라이블리 도구') && actual.textContent.includes('knowledge_search'),
    '대화에서 선택한 도구를 표시하고 현재 권한과 구분');
  check(actual.textContent.includes('다시 시작해야 함') && actual.textContent.includes('버전 변경') &&
    actual.textContent.includes('화면만 연결됨') && !actual.textContent.includes('hidden-app'), '화면 연결만 된 앱과 AI의 적용·제외·재시작 구분');
  check(actual.textContent.includes('준비한 항목') && !actual.textContent.includes('적용 항목'), 'AI 프로그램이 읽었는지는 확인하지 못하므로 서버가 준비한 항목이라고 표시');
  const from = name => [...actual.querySelectorAll('.st-rw')].find(r => r.textContent.includes(name))?.textContent || '';
  check(from('지식 소환').includes('훅 · 컴퍼니 브레인 · 버전 7') && from('check').includes('훅 · 웍스 · 버전 1'), '기본 앱이 제공한 훅에는 그 앱의 이름을 표시 ' + from('지식 소환') + ' / ' + from('check'));
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
  rejectChange = 403;
  await save(first, 'reviewer');
  check(panel().textContent.includes('볼 수 있는 문답만') && panel().textContent.includes('원본은 보관') &&
    panel().textContent.includes('개인 기억'), '담당 전환 뒤 문답의 공개 범위와 원본 보관, 개인 기억 적용을 표시');
  check(!assigned && panel().textContent.includes('권한이 없습니다') && !panel().textContent.includes('비공개 담당'), '거절된 담당 변경은 성공으로 보이지 않음');
  rejectChange = 409;
  await save(first, 'reviewer');
  const reload = [...panel().querySelectorAll('button')].find(b => b.textContent === '다시 불러오기');
  check(!assigned && reload && panel().textContent.includes('대화 설정') && !panel().textContent.includes('비공개 담당'),
    '동시 변경 시 담당 변경 성공으로 안내하지 않고 다시 불러오기를 제공');
  const before = assignmentReads;
  if (!reload) throw new Error('담당 변경 충돌 뒤 현재 담당을 다시 불러올 수 없습니다.');
  reload.click();
  await until(() => panel()?.querySelector('select') !== first && panel()?.querySelector('select'), '동시 변경 뒤 담당 다시 확인');
  const fresh = panel().querySelector('select');
  check(assignmentReads > before && fresh.value === '' && !assigned && panel().querySelector('.st-svb').hidden,
    '다시 불러올 때 기존 담당과 후보를 읽고 미저장 상태 해제');
  rejectChange = false;
  await save(fresh, 'reviewer');
  check(assigned && !panel(), '저장할 때만 기존 세션 담당 연결');
  const second = await edit();
  check(second.value === 'reviewer', '기존 세션 담당 그대로 표시');
  const previousSettings = settingsReads;
  control('이 대화의 앱과 도구 확인').click();
  await until(() => control('대화의 앱과 도구')?.querySelector('.st-fb'), '담당 교체 뒤 대화 설정 확인');
  check(settingsReads > previousSettings, '담당 교체 뒤 예전 편집판을 재사용하지 않음');
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
  await save(second, '');
  check(!assigned && !panel() && writes.at(-1).endsWith('/detach'), '기본 담당 선택 시 연결 해제');
  // 이전 판에서 리브를 직접 지정한 대화도 같은 한 줄로 보이고, 고르지 않으면 바뀌지 않는다.
  assigned = 'liv';
  const explicit = await edit();
  check(explicit.value === '' && explicit.selectedOptions[0].label.includes('리브') && ![...explicit.options].some(o => o.value === 'liv'),
    '리브를 직접 맡긴 대화에도 리브는 한 줄로 표시된다');
  const written = writes.length;
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
  await until(() => !panel(), '바꾸지 않고 닫기');
  check(writes.length === written && assigned === 'liv', '열어 보기만 하면 저장한 담당이 그대로다');
  assigned = 'stale';
  const stale = await edit();
  check(stale.selectedOptions[0].disabled && !panel().textContent.includes('내부 실행 안내문'), '요청할 수 없는 이전 담당은 선택지에서 구분');
  await save(stale, '');
  check(!assigned && !panel() && writes.at(-1).endsWith('/detach'), '사용할 수 없게 된 이전 배정도 기본값으로 해제');
  assigned = 'stale';
  mode = 'empty';
  SA.openSessionAgent('my-session');
  await until(() => panel()?.textContent.includes('요청할 수 없습니다'), '현재 배정이 멈춘 상태를 읽음');
  const orphan = panel().querySelector('select');
  check(orphan?.value === '@unavailable' && orphan.options.length === 2, '다른 후보가 없어도 현재 배정을 구분해서 표시');
  if (orphan) await save(orphan, '');
  check(!assigned && !panel() && writes.at(-1).endsWith('/detach'), '다른 후보가 없어도 기존 배정을 해제');
  // 기본 담당을 따르는 대화는 그 담당이 멈춰도 막히지 않는다. 막힌 담당처럼 적지 않고 담당 없이 이어진다고 알린다.
  for (const [state, why] of [['default-stopped', '기본 담당에게 지금은 요청할 수 없습니다.'], ['no-default', '이 워크스페이스에 기본 담당이 없습니다.']]) {
    mode = state;
    const none = await edit(), wrote = writes.length, text = panel().textContent;
    check(text.includes('현재 담당없음') && text.includes(why + ' 이 대화는 담당 없이 본인 권한으로 이어집니다.') && !text.includes('요청 불가'), state + ' 표시 ' + text);
    check(none.value === '' && [...none.options].map(o => o.value).join() === ',reviewer', state + '에서도 다른 담당을 고를 수 있음');
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    await until(() => !panel(), '바꾸지 않고 닫기');
    check(writes.length === wrote && !assigned, state + '에서 열어 보기만 하면 바뀌지 않음');
  }
  // 기본 담당이 바뀌었다. 열려 있는 대화는 열 때의 담당이 계속 맡고, 다시 열면 바뀐 담당이 이어받는다.
  mode = 'normal'; turned = true;
  {
    const reopens = [], wrote = writes.length;
    SA.openSessionAgent('my-session', { reopen: async (...args) => { reopens.push(args); if (reopens.length === 1) throw Object.assign(new Error(), { status: 409, body: { code: 'agent_busy' } }); } });
    await until(() => panel()?.querySelector('select'), '바뀐 기본 담당 읽기');
    const text = panel().textContent, press = () => [...panel().querySelectorAll('button')].find(b => b.textContent === '다시 열기').click();
    check(/현재 담당\s*검토 담당/.test(text) && text.includes('바뀐 기본 담당 · 리브') && panel().querySelector('select').value === '', '지금 담당과 다시 열 때 이어받을 담당을 함께 표시: ' + text);
    const lines = [...panel().querySelector('select').options].map(o => o.value + '=' + o.label);
    check(lines[0] === '=담당 · 검토 담당' && lines[1] === 'liv=기본 담당 · 리브' && lines.filter(l => l.includes('검토 담당')).length === 1, '고르지 않으면 지금 담당이고 바뀐 기본 담당은 따로 고른다: ' + lines);
    press();
    await until(() => panel()?.textContent.includes('답변을 마친 뒤 대화를 다시 여세요'), '진행 중이면 까닭을 알린다');
    press();
    await until(() => !panel(), '다시 연 뒤 창을 닫는다');
    check(reopens.length === 2 && reopens.every(([agent, archived]) => agent === undefined && archived === false) && writes.length === wrote, '담당을 따로 저장하지 않고 대화만 다시 연다');
    SA.openSessionAgent('my-session', { archived: true, reopen: async () => {} });
    await until(() => panel()?.textContent.includes('다시 열 때 이어받음'), '지난 세션에서는 안내만');
    check(![...panel().querySelectorAll('button')].some(b => b.textContent === '다시 열기'), '지난 세션의 담당 창에서는 열지 않는다');
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    await until(() => !panel(), '닫기');
    turned = false;
  }
  // 초대받은 대화의 담당은 대화를 연 사람이 정한다. 남아 있는 내 배정만 해제할 수 있다.
  mode = 'normal';
  guest = { own: true };
  const buttons = () => [...panel().querySelectorAll('button')].map(b => b.textContent).filter(Boolean);
  SA.openSessionAgent('my-session');
  await until(() => panel()?.textContent.includes('진행 담당'), '초대받은 대화의 담당을 읽음');
  check(!panel().querySelector('select') && panel().querySelector('.st-svb')?.hidden !== false && panel().textContent.includes('현재 담당') &&
    panel().textContent.includes('내가 전에 고른 담당') && buttons().filter(t => t === '해제').length === 1, '초대받은 사람에게는 지금 담당과 남은 본인 배정만 보임: ' + buttons());
  const count = writes.length;
  [...panel().querySelectorAll('button')].find(b => b.textContent === '해제').click();
  await until(() => panel() && !panel().textContent.includes('내가 전에 고른 담당') && panel().textContent.includes('진행 담당'), '본인 배정을 해제한 뒤 다시 읽음');
  check(writes.length === count + 1 && writes.at(-1).endsWith('/detach') && !buttons().includes('해제') && !panel().querySelector('select'), '본인 배정만 한 번 해제하고 담당은 그대로 보임');
  return { phone, checks, failures };
}

const html = '<!doctype html><meta charset=utf-8><div id="host"></div><pre id="out">PENDING</pre><script>' +
  bundle.replaceAll('</script', '<\\/script') + '\n(' + run.toString() + ')().catch(e => ({error:e.stack})).then(v => document.querySelector("#out").textContent=JSON.stringify(v)+"ENDRESULT");</script>';
for (const width of [1440, 390]) {
  const out = readOut(await dumpDom(chrome, { html, serve: true, timeoutMs: 90_000, prefix: 'session-agent-picker-', args: ['--window-size=' + width + ',960'] }));
  assert(out.text, out.out);
  const result = JSON.parse(out.text);
  assert(!result.error, result.error);
  assert.equal(result.phone, width < 640);
  assert.deepEqual(result.failures, []);
  console.log(width, '새 세션 담당 선택', result.checks, '건 통과');
}
