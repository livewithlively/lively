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
  const sent = [];
  window.fetch = async (href, opts = {}) => {
    const url = new URL(href, location.href);
    if (url.pathname !== '/api/ui/cron') return reply({ error: '의도하지 않은 조회' }, 404);
    if (opts.method !== 'POST') return reply({ jobs: [job], actions, timezone: 'Asia/Seoul' });
    const body = JSON.parse(opts.body); sent.push(body); job = { ...job, ...body };
    return reply({ job });
  };
  await UI.cronPanel(host);
  click(host, '아침 확인 열기'); await wait();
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
