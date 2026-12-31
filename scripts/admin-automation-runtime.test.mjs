#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('예약 접수와 실제 실행 상태', "export { cronPanel } from './web/admin-automation.ts'", async ({ wait, reply, check, click }) => {
  const host = document.createElement('div');
  document.body.append(host);
  const run = 'conversation:r1209';
  const job = { id: 'agent:scrum:daily', label: '스크럼', enabled: true, action: 'agent_routine', interval_sec: 86400,
    params: { agent_key: 'scrum', routine: 'daily' }, last_run_at: '2026-12-30T23:00:00Z', last_status: 'ok',
    last_summary: { run, error: '과거 내용', task_status: 'done' } };
  const execution = (state, ref = run) => ({ state, ref, note: '비공개 실패 이유', result: '응답 원문', can: { cancel: '내부 권한' } });
  const failed = { ...job, last_execution: execution('failed') };
  const headless = { ...job, action: 'agent_headless', id: 'daily', label: '위탁', params: {} };
  const sync = { ...job, action: 'refresh_repo', id: 'sync', label: '동기 작업', params: {} };
  const requests = [];
  let answer, manual;
  window.fetch = async (href, opts = {}) => {
    const url = new URL(href, location.href);
    requests.push({ path: url.pathname + url.search, method: opts.method || 'GET', signal: opts.signal });
    if (url.pathname === '/api/ui/cron/daily/run' && opts.method === 'POST') return reply(manual);
    if (url.pathname + url.search !== '/api/ui/cron?view=workspace' || opts.method === 'POST') throw new Error('의도하지 않은 조회');
    return answer();
  };
  const read = async jobs => {
    answer = () => reply({ jobs, actions: [], timezone: 'Asia/Seoul' });
    await UI.cronPanel(host);
  };
  const badge = (index = 0) => host.querySelectorAll('.st-li .st-st')[index]?.textContent;
  const dialog = () => document.querySelector('[role="dialog"]');
  const noLeaks = root => !/과거 내용|비공개 실패 이유|응답 원문|내부 권한|conversation:/.test(root.textContent);
  await read([failed, { ...sync, last_execution: execution('failed') }]);
  check(badge() === '실패' && host.querySelector('.st-li .st-st').classList.contains('bad'), '스크럼 예약을 접수한 뒤 실행에서 실패');
  check(badge(1) === '성공', '동기 작업은 기존 상태 사용');
  click(host, '스크럼 열기');
  check(dialog().querySelector('.st-st')?.textContent === '실패' && !dialog().textContent.includes('실패한 이유') &&
    noLeaks(dialog()) && noLeaks(host), '상세와 목록의 결과 일치, 과거 오류와 세부 내용 비노출');
  await read([job]);
  check(badge() === '접수' && !host.querySelector('.st-li .st-st').classList.contains('ok'), '실행을 볼 권한이 없으면 접수만 표시');
  check(dialog().querySelector('.st-st')?.textContent === '접수' && noLeaks(dialog()), '실행 권한을 잃은 뒤 열린 상세에도 이전 결과가 남지 않음');
  click(dialog(), '닫기');
  for (const [state, label] of [['queued', '대기'], ['running', '실행 중'], ['waiting', '응답 대기'], ['stopping', '중지 중'],
    ['cancelled', '취소'], ['done', '성공'], ['delivered', '전달 완료'], ['idle', '대기'], ['unknown', '접수'],
    ['constructor', '접수'], ['skipped', '접수'], [['done'], '접수'], [null, '접수']]) {
    await read([{ ...job, last_execution: execution(state) }]);
    check(badge() === label, '실행 상태 ' + state);
  }
  for (const ref of ['conversation:r0', 'conversation:r018', 'conversation:r9007199254740992', 'node:1209', 'r1209', '', null, 1209, {}]) {
    await read([{ ...job, last_summary: { run: ref }, last_execution: execution('done', ref) }]);
    check(badge() === '접수', '양쪽 값이 같아도 잘못된 실행 번호는 성공으로 표시하지 않음');
  }
  await read([{ ...job, last_execution: execution('done', 'conversation:r1208') },
    { ...failed, last_status: 'skipped' }, { ...failed, last_status: 'deferred' },
    { ...failed, last_run_at: null }, { ...job, last_execution: execution('done'), last_status: 'error', fail_streak: 3 },
    { ...job, last_status: null, last_summary: null }]);
  check([0, 1, 2, 3, 4].map(badge).join('/') === '접수/건너뜀/미룸/실행 전/3번 연속 실패', '이전 실행과 예약 자체의 상태 우선순위');
  check(badge(5) === '실행 전' && document.querySelectorAll('.st-x-auto-hm').length === 4, '새 업무를 만든 시각은 실행한 시각으로 표시하지 않음');
  await read([
    { ...headless, last_summary: { task_id: 7 } },
    { ...headless, last_summary: { task_id: 8, task_status: 'done' } },
    { ...headless, last_summary: { task_id: 9, task_status: 'failed' } },
    { ...headless, last_summary: { task_id: 10, task_status: 'running', skipped: '이전 실행 아직 진행 중' } },
    { ...headless, last_summary: { task_id: 0, task_status: 'done' } },
    { ...job, action: 'agent_inject', last_summary: { injected: true } },
    { ...job, action: 'app_server_job', last_summary: { job: 33 } },
    { ...sync, last_summary: { skipped: 3, task_status: 'failed' } },
  ]);
  check(Array.from({ length: 8 }, (_, i) => badge(i)).join('/') === '접수/성공/실패/건너뜀/접수/전달 완료/접수/성공',
    '위탁은 태스크 종결까지 접수, 세션은 전달, 앱은 접수, 동기 작업은 기존 결과');
  const before = requests.length;
  await read(Array.from({ length: 107 }, (_, i) => ({ ...failed, id: 'agent:scrum:daily' + i })));
  click(host, '나머지 97개 보기');
  check(requests.length === before + 1 && host.querySelectorAll('.st-li .st-st.bad').length === 107 &&
    requests.every(r => r.path === '/api/ui/cron?view=workspace' && r.method === 'GET'), '예약 수와 무관하게 목록만 한 번 읽음');
  for (const code of [200, 403]) {
    let settle;
    answer = () => new Promise(resolve => { settle = () => resolve(reply({ jobs: [failed], error: '과거 내용' }, code)); });
    const old = UI.cronPanel(host);
    await read([job]);
    settle();
    await old;
    check(badge() === '접수' && noLeaks(host), '늦게 끝난 이전 조회가 최신 결과를 덮지 않음 ' + code);
  }
  await read([{ ...sync, last_status: 'skipped', last_summary: { reason: '앱이 꺼져 있습니다', app: 'connect' } }]);
  click(host, '동기 작업 열기');
  check(dialog().textContent.includes('건너뛴 이유앱이 꺼져 있습니다.') && !dialog().textContent.includes('connect'), '꺼진 앱의 작업을 건너뛴 이유 표시');
  await read([{ ...sync, last_summary: { skipped: 3 } }, { ...headless, last_summary: { task_id: 10, skipped: '이전 실행 아직 진행 중' } }]);
  check(!dialog().textContent.includes('건너뛴 이유'), '실행한 작업에는 건너뛴 이유가 없음');
  await read([{ ...sync, last_status: 'skipped', last_summary: { reason: 'app_disabled' } }]);
  check(badge() === '건너뜀' && !dialog().textContent.includes('app_disabled'), '서버 안에서 쓰는 이름은 표시하지 않음');
  click(dialog(), '닫기');
  await read([{ ...headless, last_summary: { task_id: 17, task_status: 'done' } }]);
  click(host, '위탁 열기');
  const name = dialog().querySelector('input');
  name.value = '바꾸는 중';
  name.dispatchEvent(new Event('input', { bubbles: true }));
  manual = { status: 'ok', summary: { task_id: 18 } };
  answer = () => reply({ jobs: [{ ...headless, last_summary: manual.summary }], actions: [] });
  click(dialog(), '지금 실행');
  await wait();
  check(badge() === '접수' && dialog().querySelector('.st-st')?.textContent === '접수' &&
    [...document.querySelectorAll('.toast')].some(t => t.textContent.includes('실행 요청을 접수했습니다')), '수동 실행 직후 접수 표시');
  check(name.isConnected && name.value === '바꾸는 중', '결과를 갱신해도 입력 중인 이름을 보존');
  await read([{ ...headless, last_summary: { task_id: 18, task_status: 'failed' } }]);
  check(badge() === '실패' && dialog().querySelector('.st-st')?.textContent === '실패', '위탁 실패 시 열린 창과 목록이 일치');
  manual = { summary: {} };
  answer = () => reply({}, 403);
  click(dialog(), '지금 실행');
  await wait();
  const messages = [...document.querySelectorAll('.toast')].map(t => t.textContent);
  check(messages.some(s => s.includes('실행 결과를 확인하지 못했습니다')) && !messages.some(s => s.includes('실행했습니다.')),
    '수동 실행의 결과가 빠진 응답을 성공으로 표시하지 않음');
  check(!badge() && dialog().querySelector('.st-st')?.textContent === '확인 불가' && noLeaks(dialog()), '목록을 다시 읽지 못하면 과거 결과를 지움');
  check(requests.filter(r => r.method === 'POST').length === 2, '지금 실행을 누른 두 번만 요청하고 재조회 시 실행을 반복하지 않음');
});

await checkScreen('예약의 실행 기간 · 제외일 · 하루 상한', "export { cronPanel } from './web/admin-automation.ts'", async ({ wait, reply, check, click }) => {
  const host = document.createElement('div');
  document.body.append(host);
  const param = (name, kind) => ({ name, label: name, kind, hint: '' });
  const actions = [{ key: 'agent_headless', label: '새 세션', params: [param('prompt', 'textarea'), param('active_window', 'window'), param('exceptions', 'dates'), param('daily_limit', 'text')] },
    { key: 'refresh_repo', label: '저장소', params: [param('repo', 'text')] }];
  const start = '2027-01-04T00:00:00.000Z', end = '2027-02-01T00:00:00.000Z';
  let job = { id: 'daily', label: '아침 확인', enabled: true, action: 'agent_headless', interval_sec: 86400, params: { prompt: '밤새 온 일을 확인한다', active_window: { start, end }, exceptions: ['2027-01-05', '2027-01-06'], daily_limit: 3 } };
  const sent = [], looked = [];
  window.fetch = async (href, opts = {}) => {
    const url = new URL(href, location.href);
    if (url.pathname === '/api/ui/run-settings/preview') {
      looked.push(JSON.parse(opts.body));
      return reply({ revision: 'r1', purpose: 'schedule', parts: [], text: '', decision: { ok: false, message: '하루 실행 한도에 도달했습니다.', duplicate: false, tools: [], settings: [] } });
    }
    if (url.pathname !== '/api/ui/cron') return reply({ error: '의도하지 않은 조회' }, 404);
    if (opts.method !== 'POST') return reply({ jobs: [job], actions, timezone: 'Asia/Seoul' });
    const body = JSON.parse(opts.body); sent.push(body); job = { ...job, ...body };
    return reply({ job });
  };
  await UI.cronPanel(host);
  click(host, '아침 확인 열기'); await wait();
  click(document.querySelector('[role="dialog"]'), '실행 전 확인'); await wait();
  const shown = [...document.querySelectorAll('[role="dialog"]')].at(-1);
  check(looked.length === 1 && JSON.stringify(looked[0]) === '{"purpose":"schedule","simulation":{"cron_id":"daily"}}' && !sent.length && shown.textContent.includes('하루 실행 한도에 도달했습니다.') && shown.textContent.includes('불가'), '실행하지 않고 지금 실행되는지와 까닭을 보인다');
  click(shown, '닫기'); await wait();
  const dialog = () => document.querySelector('[role="dialog"]');
  const type = (node, value) => { node.value = value; node.dispatchEvent(new Event('input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true })); };
  const at = label => dialog().querySelector('input[aria-label="' + label + '"]'), days = () => [...dialog().querySelectorAll('input')].find(i => /2027-01-01/.test(i.placeholder)), limit = () => [...dialog().querySelectorAll('input')].find(i => i.placeholder === '제한 없음');
  const local = iso => { const d = new Date(iso); return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const said = () => [...document.querySelectorAll('.toast')].map(t => t.textContent).join('\n');
  check(at('실행 시작 시각').value === local(start) && at('실행 종료 시각').value === local(end) && days().value === '2027-01-05, 2027-01-06' && limit().value === '3', '저장된 기간 · 제외일 · 하루 상한을 그대로 보인다');
  check(!/active_window|exceptions|daily_limit|\{"/.test(dialog().textContent), '안에서 쓰는 이름을 보이지 않는다');
  type(days(), '2027-01-05, 2027-02-30'); click(dialog(), '저장'); await wait();
  check(!sent.length && said().includes('제외일의 날짜'), '없는 날짜는 보내지 않고 무엇을 고칠지 말한다');
  type(days(), '2027-01-07'); type(limit(), '301'); click(dialog(), '저장'); await wait();
  check(!sent.length && said().includes('1회에서 300회'), '받을 수 없는 하루 상한은 보내지 않는다');
  type(limit(), '5'); type(at('실행 종료 시각'), '2026-12-01T09:00'); click(dialog(), '저장'); await wait();
  check(!sent.length && said().includes('시작보다 늦어야'), '종료가 시작보다 이르면 보내지 않는다');
  type(at('실행 종료 시각'), ''); click(dialog(), '저장'); await wait();
  const p = sent[0]?.params;
  check(sent.length === 1 && p.active_window.start === start && !('end' in p.active_window) && JSON.stringify(p.exceptions) === '["2027-01-07"]' && p.daily_limit === '5' && p.prompt === '밤새 온 일을 확인한다', '고친 값을 서버의 모양으로 보내고 다른 칸은 그대로 둔다');
  await wait();
  type(at('실행 시작 시각'), ''); type(days(), ''); type(limit(), ''); click(dialog(), '저장'); await wait();
  check(sent.length === 2 && JSON.stringify(sent[1].params) === '{"prompt":"밤새 온 일을 확인한다"}', '비운 칸은 보내지 않는다');
  type(limit(), '2'); click(dialog(), '한 번만 실행하고 끄기'); await wait();
  check(!limit() && !days() && !at('실행 시작 시각'), '한 번만 실행하면 반복에만 거는 칸을 숨긴다');
  click(dialog(), '저장'); await wait();
  check(sent.length === 3 && sent[2].run_once === true && !('daily_limit' in sent[2].params), '한 번만 실행하는 예약에는 하루 상한을 보내지 않는다');
});

await checkScreen('새 예약의 종류와 담당', "export { cronPanel } from './web/admin-automation.ts'; export { state } from './web/core.ts'", async ({ wait, reply, check, click }) => {
  const host = document.createElement('div');
  document.body.append(host);
  UI.state.me = { userId: 'kim' };
  const param = (name, kind = 'text') => ({ name, label: name, kind, hint: '' });
  const why = '항상 켜 둔 AI의 대화에 지시를 넣는 방식은 새로 만들지 않습니다. [새 세션에서 AI 작업 실행]으로 만드세요.';
  const actions = [{ key: 'agent_inject', label: '주입', params: [param('session', 'session'), param('prompt', 'textarea')], creatable: false, replaced: { by: 'agent_headless', why } },
    { key: 'agent_headless', label: '새 세션', params: [param('prompt', 'textarea'), param('requester'), param('agent_key', 'agent')], creatable: true },
    { key: 'distill_sources_headless', label: '증류', params: [param('distiller', 'distiller')], system: true, creatable: true },
    { key: 'refresh_all', label: '전체', params: [], system: true, creatable: false }, { key: 'agent_routine', label: '일정', params: [], creatable: false }];
  let jobs = [{ id: 'old', label: '옛 전달', enabled: true, action: 'agent_inject', interval_sec: 3600, params: { session: 'desk', prompt: '확인' } },
    { id: 'plain', label: '담당 없는 점검', enabled: true, action: 'agent_headless', interval_sec: 3600, created_by: 'lee', params: { prompt: '점검' } }];
  let agents = [{ key: 'scout', name: '조사원', stage: 'working' }, { key: 'liv', name: '리브', stage: 'working', default: true }, { key: 'gone', name: '떠난 이', stage: 'retired' }];
  const sent = [];
  window.fetch = async (href, opts = {}) => {
    const url = new URL(href, location.href);
    if (url.pathname === '/api/ui/record/agents') return agents ? reply({ agents }) : reply({ error: '껐습니다' }, 404);
    if (url.pathname === '/api/ui/managed-sessions') return reply({ sessions: [{ id: 'desk', label: '책상' }] });
    if (url.pathname !== '/api/ui/cron') return reply({ error: '없음' }, 404);
    if (opts.method !== 'POST') return reply({ jobs, actions, timezone: 'Asia/Seoul' });
    const body = JSON.parse(opts.body); sent.push(body); return reply({ job: { ...body } });
  };
  await UI.cronPanel(host);
  const dialog = () => document.querySelector('[role="dialog"]'), selects = () => [...dialog().querySelectorAll('select')];
  const kind = () => selects()[0], owner = () => selects().find(s => [...s.options].some(o => o.value === 'liv'));
  const type = (node, value) => { node.value = value; node.dispatchEvent(new Event('input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true })); };
  const said = () => [...document.querySelectorAll('.toast')].map(t => t.textContent).join('\n');
  const field = placeholder => [...dialog().querySelectorAll('input,textarea')].find(i => i.placeholder.includes(placeholder));

  click(host, '예약 추가'); await wait();
  const offered = [...kind().options].map(o => o.value);
  check(!offered.includes('agent_inject') && !offered.includes('refresh_all') && offered.includes('distill_sources_headless') && offered.includes('agent_routine') && kind().value === 'agent_headless',
    '바뀐 종류와 시스템이 도는 일은 새로 고르지 않고, 새 방식의 자료 정리는 고른다');
  check(owner()?.value === 'liv' && ![...owner().options].some(o => o.value === 'gone'), '맡을 에이전트에 기본 에이전트를 먼저 골라 두고 물러난 에이전트는 보이지 않는다');
  check(dialog().textContent.includes('누구 권한으로') && dialog().textContent.includes('kim (나)') && /AI 사용량은 이 사람의 계정에서 먼저/.test(dialog().textContent) && /에이전트에 할당된 계정과 워크스페이스 계정/.test(dialog().textContent),
    '누구의 권한과 AI 계정으로 실행하는지 보인다');
  type(field('아침 보고'), '아침 점검'); type(dialog().querySelector('textarea'), '밤새 온 일을 확인한다');
  type(owner(), ''); click(dialog(), '추가'); await wait();
  check(!sent.length && said().includes('이 예약을 맡을 에이전트를 골라 주세요.'), '담당을 비우면 보내지 않고 무엇을 고를지 말한다');
  type(owner(), 'scout'); click(dialog(), '추가'); await wait();
  check(sent.length === 1 && sent[0].params.agent_key === 'scout' && !('requester' in sent[0].params), '고른 담당을 보내고 실행하는 사람은 서버가 정한다');

  click(host, '예약 추가'); await wait();
  type(field('아침 보고'), '한 번만'); type(dialog().querySelector('textarea'), '내일 확인한다');
  click(dialog(), '한 번만 실행하고 끄기'); await wait(); type(owner(), ''); click(dialog(), '추가'); await wait();
  check(sent.length === 2 && sent[1].run_once === true && !('agent_key' in sent[1].params), '한 번만 실행하는 예약은 담당을 비울 수 있다');

  click(host, '담당 없는 점검 열기'); await wait();
  check(owner()?.value === '' && dialog().textContent.includes('lee'), '담당 없이 돌던 예약에는 담당을 채워 넣지 않고 실행하는 사람을 보인다');
  type(field('아침 보고'), '점검 이름만'); click(dialog(), '저장'); await wait();
  check(sent.length === 3 && !('agent_key' in sent[2].params), '그 예약은 담당 없이도 그대로 고친다');
  click(document.body, '닫기'); await wait();

  click(host, '옛 전달 열기'); await wait();
  check(dialog().textContent.includes('이 예약은 계속 실행하고 고칠 수 있습니다. ' + why.replace(/[[\]]/g, '')) && [...kind().options].some(o => o.value === 'agent_inject'), '이미 있는 옛 예약은 까닭과 대신 쓸 것을 보이고 그대로 고친다');
  check(!/agent_inject|agent_headless|agent_key/.test(dialog().textContent), '안에서 쓰는 이름을 보이지 않는다');
  type(kind(), 'agent_headless'); await wait();
  check(owner()?.value === 'liv', '새 방식으로 바꾸면 기본 에이전트를 먼저 골라 둔다');
  type(dialog().querySelector('textarea'), '확인'); click(dialog(), '저장'); await wait();
  check(sent.length === 4 && sent[3].action === 'agent_headless' && sent[3].params.agent_key === 'liv' && !('session' in sent[3].params), '바꾼 예약에 담당을 보내고 옛 칸은 보내지 않는다');
  click(document.body, '닫기'); await wait();

  agents = null; host.replaceChildren(); await UI.cronPanel(host);
  click(host, '예약 추가'); await wait();
  type(field('아침 보고'), '에이전트 없는 곳'); type(dialog().querySelector('textarea'), '점검'); click(dialog(), '추가'); await wait();
  check(sent.length === 5 && !('agent_key' in sent[4].params), '에이전트 기능을 끈 워크스페이스에서는 담당 없이 만든다');
});

await checkScreen('앱이 꺼져 멈춘 예약', "export { cronPanel } from './web/admin-automation.ts'; export { state } from './web/core.ts'", async ({ wait, reply, check, click }) => {
  const host = document.createElement('div');
  document.body.append(host);
  UI.state.me = { userId: 'kim', scopes: ['memory'] };
  const last = { last_run_at: '2026-12-30T01:00:00Z', last_status: 'skipped', last_summary: { reason: '앱이 꺼져 있습니다', app: 'connect' } };
  let on = false, asked = [];
  const by = { app: 'connect', title: '가져오기' }, part = { app: 'company-brain', title: '수집 · 증류', module: true };
  const jobs = () => [
    { id: 'collector-1', label: '슬랙 수집', enabled: true, action: 'connector_sync', interval_sec: 600, params: {}, ...last, ...(on ? {} : { stopped_by: by }) },
    { id: 'push-1', label: '내보내기', enabled: false, action: 'connector_push', interval_sec: 600, params: {}, ...(on ? {} : { stopped_by: by }) },
    { id: 'distill-1', label: '자료 정리', enabled: true, action: 'distill_sources_headless', interval_sec: 600, params: {}, stopped_by: part }];
  window.fetch = async (href, opts = {}) => {
    const url = new URL(href, location.href);
    if (url.pathname === '/api/ui/app-properties') { asked.push(url.searchParams.get('id')); return reply({ kind: 'installed', id: 'connect', title: '가져오기', groups: [] }); }
    if (url.pathname !== '/api/ui/cron') return reply({ error: '없음' }, 404);
    return opts.method === 'POST' ? reply({ job: { id: 'push-1', enabled: true } }) : reply({ jobs: jobs(), actions: [], timezone: 'Asia/Seoul' });
  };
  await UI.cronPanel(host);
  const rowOf = name => [...host.querySelectorAll('.st-li')].find(r => r.textContent.includes(name));
  const said = () => [...document.querySelectorAll('.toast')].map(t => t.textContent).join('\n');
  const dialog = () => [...document.querySelectorAll('[role="dialog"]')].at(-1);
  check(rowOf('슬랙 수집').textContent.includes('가져오기가 꺼져 있어 실행하지 않습니다.') && rowOf('슬랙 수집').textContent.includes('멈춤') && !rowOf('슬랙 수집').textContent.includes('건너뜀'), '켜 둔 예약이 멈춘 이유 ' + rowOf('슬랙 수집').textContent);
  check(!rowOf('내보내기').textContent.includes('꺼져 있어'), '꺼 둔 예약에는 적지 않음 ' + rowOf('내보내기').textContent);
  rowOf('내보내기').querySelector('[role="switch"]').click(); await wait();
  check(said().includes('켰습니다. 가져오기가 꺼져 있어 실행하지 않습니다.') && !said().includes('다음 실행은'), '예약만 켜면 아직 실행하지 않는다고 알림 ' + said());

  rowOf('슬랙 수집').querySelector('[aria-haspopup="menu"]').click(); await wait();
  check(document.body.textContent.includes('앱 속성 열기'), '줄 메뉴에서 앱 속성을 엶');
  document.body.click();
  click(host, '슬랙 수집 열기'); await wait();
  check(dialog().textContent.includes('멈춘 이유') && dialog().textContent.includes('가져오기가 꺼져 있어 실행하지 않습니다. 앱 속성에서 켤 수 있습니다.') && !dialog().textContent.includes('건너뛴 이유'), '창에도 같은 이유 ' + dialog().textContent.slice(0, 300));
  const next = [...dialog().querySelectorAll('.st-rw')].find(r => r.textContent.startsWith('다음 실행'))?.textContent;
  check(next === '다음 실행가져오기가 꺼져 있어 실행하지 않습니다.', '멈춘 동안에는 다음 실행 시각을 적지 않음 ' + next);
  click(dialog(), '앱 속성 열기'); await wait();
  check(asked.join() === 'connect', '가져오기의 앱 속성 ' + asked);
  click(dialog(), '닫기'); await wait();
  click(host, '자료 정리 열기'); await wait();
  check(dialog().textContent.includes('수집 · 증류가 꺼져 있어 실행하지 않습니다. 워크스페이스 관리자가 앱 속성에서 켤 수 있습니다.') && ![...dialog().querySelectorAll('button')].some(b => b.textContent === '앱 속성 열기'), '앱 안의 기능은 관리자가 켬 ' + dialog().textContent.slice(0, 300));
  click(document.body, '닫기'); await wait();

  on = true;
  window.dispatchEvent(new CustomEvent('lively:app-enabled', { detail: { id: 'connect', enabled: true } }));
  await wait(100);
  check(!rowOf('슬랙 수집').textContent.includes('꺼져 있어') && rowOf('슬랙 수집').textContent.includes('건너뜀'), '켜면 목록을 다시 읽음 ' + rowOf('슬랙 수집').textContent);
});

await checkScreen('앱이 설치한 예약', "export { cronPanel } from './web/admin-automation.ts'; export { state } from './web/core.ts'", async ({ wait, reply, check, click }) => {
  const host = document.createElement('div');
  document.body.append(host);
  const param = (name, kind = 'text') => ({ name, label: name, kind, hint: '' });
  const actions = [{ key: 'agent_headless', label: '새 세션', params: [param('prompt', 'textarea'), param('agent_key', 'agent')], creatable: true }, { key: 'app_server_job', label: '앱', params: [param('run_as')], creatable: false }];
  const why = '앱을 설치한 사람이 기본 담당에게 요청할 수 없습니다. 맡을 에이전트를 정한 뒤 켜 주세요';
  const jobs = [
    { id: 'app:news:morning', label: '소식 · morning', enabled: false, action: 'agent_headless', interval_sec: 600, cron_expr: '0 9 * * *', params: { prompt: '소식을 모은다', app_id: 'news', needs_agent: true }, auto_disabled_at: '2026-12-31T01:00:00Z', auto_disabled_reason: why },
    { id: 'app:news:sweep', label: '앱 정기 작업: sweep', enabled: true, action: 'app_server_job', interval_sec: 600, cron_expr: '0 3 * * *', params: { app_id: 'news' } }];
  const sent = [];
  window.fetch = async (href, opts = {}) => {
    const url = new URL(href, location.href);
    if (url.pathname === '/api/ui/record/agents') return reply({ agents: [{ key: 'liv', name: '리브', stage: 'working', default: true }, { key: 'scout', name: '조사원', stage: 'working' }] });
    if (url.pathname === '/api/ui/terminal/profiles') return reply({ profiles: [] });
    const at = /^\/api\/ui\/apps\/news\/jobs\/(.+)$/.exec(url.pathname);
    if (at && opts.method === 'POST') {
      const body = JSON.parse(opts.body), job = jobs.find(j => j.id === 'app:news:' + at[1]);
      sent.push({ key: at[1], ...body });
      if (body.agent) { job.params.agent_key = body.agent; delete job.params.needs_agent; }
      if (body.enabled !== undefined) Object.assign(job, { enabled: body.enabled, ...(body.enabled ? { auto_disabled_at: null, auto_disabled_reason: null } : {}) });
      return reply({ id: job.id, enabled: job.enabled, ...(body.run_now ? { run: { status: 'ok', summary: {} } } : {}) });
    }
    if (url.pathname !== '/api/ui/cron' || opts.method === 'POST') { sent.push({ wrong: url.pathname }); return reply({ error: '없음' }, 404); }
    return reply({ jobs, actions, timezone: 'Asia/Seoul' });
  };
  const rowOf = name => [...host.querySelectorAll('.st-li')].find(r => r.textContent.includes(name)), turn = name => rowOf(name).querySelector('[role="switch"]');
  const dialog = () => document.querySelector('[role="dialog"]'), said = () => [...document.querySelectorAll('.toast')].map(t => t.textContent).join('\n');
  const agent = () => [...dialog().querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'scout'));

  UI.state.me = { userId: 'lee', scopes: ['memory'] };
  await UI.cronPanel(host);
  check(turn('morning').disabled || turn('morning').getAttribute('aria-disabled') === 'true', '관리자가 아니면 켜지 못한다');
  click(host, '소식 · morning 열기'); await wait();
  check(!agent() && dialog().textContent.includes('여기서는 보기만 합니다.') && dialog().textContent.includes(why + '.') && !dialog().textContent.includes('실패 횟수'), '관리자가 아니면 까닭만 보인다 ' + dialog().textContent);
  click(dialog(), '닫기'); await wait();

  UI.state.me = { userId: 'kim', scopes: ['admin', 'memory'] };
  host.replaceChildren(); await UI.cronPanel(host);
  click(host, '소식 · morning 열기'); await wait();
  check(agent()?.value === '' && dialog().textContent.includes('할 일과 시각은 앱이 정합니다.') && ![...dialog().querySelectorAll('textarea')].length, '관리자는 담당과 켬·끔만 정하고, 담당은 미리 채우지 않는다');
  dialog().querySelector('[role="switch"]').click(); await wait(); click(dialog(), '저장'); await wait();
  check(!sent.length && said().includes('이 예약을 맡을 에이전트를 골라 주세요.'), '담당 없이 켜면 보내지 않고 알린다 ' + said());
  agent().value = 'scout'; agent().dispatchEvent(new Event('change', { bubbles: true })); await wait(); click(dialog(), '저장'); await wait();
  check(JSON.stringify(sent) === JSON.stringify([{ key: 'morning', agent: 'scout', enabled: true }]), '고른 담당과 켠 것을 앱의 작업 설정에 저장한다 ' + JSON.stringify(sent));
  check(agent()?.value === 'scout' && !dialog().textContent.includes(why), '저장한 뒤에는 멈춘 까닭이 사라진다');
  click(dialog(), '닫기'); await wait();
  turn('morning').click(); await wait();
  check(JSON.stringify(sent[1]) === JSON.stringify({ key: 'morning', enabled: false }) && said().includes('껐습니다.'), '목록에서도 켜고 끄며 담당은 보내지 않는다 ' + JSON.stringify(sent[1]));
  click(host, '앱 정기 작업: sweep 열기'); await wait(); click(dialog(), '지금 실행'); await wait();
  check(JSON.stringify(sent[2]) === JSON.stringify({ key: 'sweep', run_now: true }) && !sent.some(s => s.wrong), '앱 서버가 하는 작업도 같은 길로 지금 실행한다 ' + JSON.stringify(sent));
});
