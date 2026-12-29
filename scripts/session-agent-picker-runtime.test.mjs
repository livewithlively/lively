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
  const catalogs = [];
  let checks = 0, mode = 'normal', nextFails = true, assigned = false, rejectChange = false;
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
    if (path === '/api/ui/terminal/session-assets') {
      catalogs.push(new URL(input, location.href).searchParams);
      if (mode === 'catalog-denied') return reply({}, 403);
      return reply({ harness: 'codex', apps: [{ id: 'reports', title: '보고서', version: '1' }], assets: [
        { kind: 'skill', source: 'app:reports', id: 'summarize', label: '요약', supported: true },
        ...(mode === 'paired' ? [
          { kind: 'skill', source: 'workspace', id: 'summarize', label: '웍스 요약', supported: true, pairedHook: 'notice' },
        ] : []),
        { kind: 'hook', source: 'workspace', id: 'required', label: '검사', supported: true, required: true, version: '4:internal-hash' },
        { kind: 'hook', source: 'workspace', id: 'notice', label: '알림', supported: true },
        { kind: 'subagent', source: 'workspace', id: 'unknown', label: '기록', supported: false, required: mode === 'unsupported' },
      ] });
    }
    if (path === '/api/ui/terminal/sessions/my-session/apps') return reply({
      apps: [{ app_id: 'reports', title: '보고서' }], session_assets: { sessionId: 'my-session', harness: 'codex', appsRestricted: true,
        apps: [{ id: 'hidden-app', state: 'hidden' }], active: [{ source: 'workspace', kind: 'hook', id: 'check', version: '1' }],
        excluded: [{ kind: 'skill', id: 'lost', reason: 'changed' }], restartRequired: true },
    });
    if (opts?.method && opts.method !== 'GET') writes.push(path);
    if (path === '/api/ui/session-agent') return reply({
      session: 'my-session', default: !assigned, agent: assigned ? agents[1] : agents[0], context_md: '내부 실행 안내문',
      usable: assigned !== 'stale',
    });
    if (path === '/api/ui/session-agent/attach' || path === '/api/ui/session-agent/detach') {
      const req = JSON.parse(opts.body);
      const attach = path.endsWith('/attach');
      check(req.session === 'my-session' && (attach ? req.agent === 'reviewer' : !('agent' in req)), '대상 세션과 담당만 전달');
      if (rejectChange) return reply({ error: '비공개 담당' }, 403);
      assigned = attach;
      return reply({ session: req.session, ...(attach ? { attached: true, agent: agents[1] } : { detached: true }) });
    }
    if (path === '/api/ui/session-agents') {
      if (mode === 'old') return reply({}, 404);
      if (mode === 'denied') return reply({ agents }, 403);
      if (mode === 'empty') return reply({ agents: [] });
      if (mode === 'retry') { mode = 'normal'; return reply({}, 503); }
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
  const composer = SA.launchComposer(host, { text: '초안 유지' });
  host.append(composer.destWrap, composer.card);
  const select = $('.v2-run-agent'), send = $('.v2-launch-send'), draft = $('.v2-launch-in');
  const choose = (i) => {
    if (phone) {
      $('.v2-phone-home-run-toggle')?.click();
      $('[data-run-axis="v2-run-agent"]').click();
      const choices = document.querySelectorAll('.v2-run-phone-menu [role=menuitemradio]');
      check(choices.length === 2 && choices[0].getAttribute('aria-checked') === 'true', '휴대폰 담당 선택 표시');
      choices[i].click();
    } else {
      const current = $('.v2-run-agent');
      current.selectedIndex = i;
      current.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };
  await until(() => !select.hidden && !$('.v2-run-prov').disabled, '담당 선택기 읽기');
  check(select.value === '' && select.options[0].label.includes('리브'), '기본 담당 표시');
  check(select.options.length === 2 && select.options[1].value === 'reviewer', '유효한 후보만 한 번 표시');
  choose(1);
  check(select.value === 'reviewer', '담당 지정');
  check(!JSON.stringify(localStorage).includes('reviewer'), '브라우저 설정에 담당을 저장하지 않음');
  if (phone) check($('.v2-phone-home-run-toggle').textContent.includes('검토 담당'), '접힌 상태에서 담당 확인');
  const control = label => document.querySelector('[aria-label="' + label + '"]');
  const change = (label, key) => {
    const target = control(label);
    target.value = key;
    target.dispatchEvent(new Event('change', { bubbles: true }));
  };
  check(!catalogs.length, '기본 설정에서 앱과 도구 목록을 불필요하게 조회하지 않음');
  const openAssets = async () => {
    $('.v2-launch-gear').click();
    document.querySelector('.v2-def-body summary[data-session-assets]').click();
    await until(() => control('이번 대화의 앱'), '이번 대화의 도구 선택');
  };
  await openAssets();
  check(catalogs[0].get('harness') === 'codex' && catalogs[0].get('agent_key') === 'reviewer', '고른 AI와 담당으로 실행 목록 요청');
  change('이번 대화의 스킬', 'pick');
  check(!control('스킬 · 요약'), '연결되지 않은 앱의 스킬은 고르지 못함');
  change('이번 대화의 앱', 'pick');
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
  document.querySelector('.v2-def-acts .btn-primary').click();
  await pause();
  check(!JSON.stringify(localStorage).includes('summarize'), '이번 대화의 선택을 다음 대화의 기본값에 저장하지 않음');
  send.click();
  check(select.disabled, '보내는 중 담당 변경 차단');
  await until(() => sent.length === 1 && !send.disabled, '권한 거절 뒤 복귀');
  check(sent[0].path === '/api/ui/terminal/sessions' && sent[0].agent_key === 'reviewer' && sent[0].initialPrompt === '초안 유지', '첫 지시와 담당을 함께 요청');
  check(sent[0].session_assets.apps.join(',') === 'reports' && sent[0].session_assets.skills.join(',') === 'summarize' &&
    sent[0].session_assets.hooks.join(',') === 'required' && sent[0].session_assets.commands.length === 0 &&
    !('subagents' in sent[0].session_assets), '필수 항목, 선택, 모두 해제, 기본값을 구분');
  check(select.value === 'reviewer' && draft.value === '초안 유지' && !location.hash, '실패 시 다른 담당으로 자동 전환 금지');
  send.click();
  await until(() => sent.length === 2 && !draft.value, '보내기 완료');
  check(sent[1].agent_key === 'reviewer' && select.value === '', '생성 성공 후 담당 초기화');
  check(JSON.stringify(sent[0].session_assets) === JSON.stringify(sent[1].session_assets), '실패 후 재전송에도 같은 선택을 유지함');
  check(location.hash === '#/s/session-2', '새 세션으로 이동');
  draft.value = '기본 담당 호출';
  draft.dispatchEvent(new Event('input', { bubbles: true }));
  send.click();
  await until(() => sent.length === 3 && !draft.value, '기본 담당 보내기');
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
  choose(1);
  await until(() => $('.v2-run-agent').options[1]?.value === 'reviewer', '다시 시도 후 후보를 받음');
  check(!Object.hasOwn(retry.value(), 'agentKey'), '목록을 다시 받아도 자동 지정하지 않음');
  retry.destroy();
  check(writes.length === 4 && sent.length === 4, '세션 생성 이외의 계정·담당 변경 없음');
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
  check(writes.length === 4 && !panel().textContent.includes('내부 실행 안내문'), '기존 세션 열 때 담당을 바꾸거나 실행 안내를 노출하지 않음');
  control('이 대화의 앱과 도구 확인').click();
  await until(() => control('대화의 앱과 도구')?.querySelector('.st-fb'), '이 대화에 적용한 항목 확인');
  const actual = control('대화의 앱과 도구');
  actual.querySelectorAll('.st-fb').forEach(btn => btn.click());
  check(actual.textContent.includes('다시 시작해야 함') && actual.textContent.includes('버전 변경') &&
    actual.textContent.includes('화면만 연결됨') && !actual.textContent.includes('hidden-app'), '화면 연결만 된 앱과 AI의 적용·제외·재시작 구분');
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
  rejectChange = true;
  await save(first, 'reviewer');
  check(!assigned && panel().textContent.includes('권한이 없습니다') && !panel().textContent.includes('비공개 담당'), '거절된 담당 변경은 성공으로 보이지 않음');
  rejectChange = false;
  await save(first, 'reviewer');
  check(assigned && !panel(), '저장할 때만 기존 세션 담당 연결');
  const second = await edit();
  check(second.value === 'reviewer', '기존 세션 담당 그대로 표시');
  await save(second, '');
  check(!assigned && !panel() && writes.at(-1).endsWith('/detach'), '기본 담당 선택 시 연결 해제');
  assigned = 'stale';
  const stale = await edit();
  check(stale.selectedOptions[0].disabled && !panel().textContent.includes('내부 실행 안내문'), '요청할 수 없는 이전 담당은 선택지에서 구분');
  await save(stale, '');
  check(!assigned && !panel() && writes.at(-1).endsWith('/detach'), '사용할 수 없게 된 이전 배정도 기본값으로 해제');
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
