#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';
import { readFileSync } from 'node:fs';
const style = ['../public/styles/01-base.css', '../apps/builtin/agent-record/ui/agents.css']
  .map(name => readFileSync(new URL(name, import.meta.url), 'utf8')).join('\n');

await checkScreen('업무 과업 지정·호출 연쇄와 시험', [
  "export { dutyManager } from './apps/builtin/agent-record/ui/duties.ts'",
  "export { triggerManager } from './apps/builtin/agent-record/ui/triggers.ts'",
  "export { workList, workView } from './apps/builtin/agent-record/ui/work-list.ts'",
  "export { state } from './web/core.ts'",
].join('\n'), async ({ wait, reply, click, check }) => {
  const root = document.createElement('main');
  root.className = 'ag-page ds3';
  document.body.append(root);
  UI.state.me = { userId: 'demo', scopes: ['admin'] };
  const posts = [];
  let nodeReads = 0, dutyFailure = 0;
  const duty = { key: 'weekly', title: '주간 점검', task_md: '결과 점검', timeout_min: 17, cron: '0 9 * * 1-5', enabled: true };
  const tasks = { agent: 'agent-a', editable: true, apply_allowed: true, revision: 'd2',
    management: { independent: true, requested_by: 'demo' },
    duties: [duty, { ...duty, key: 'daily', title: '하루 요약' }],
    schedule: { weekly: { next_at: '2027-01-04T00:00:00.000Z', last_at: '2026-12-31T00:00:00.000Z', last_status: 'error', last_note: '계정 한도를 넘었습니다.' },
      daily: { next_at: null, last_at: null, last_status: null, stopped: true } } };
  const rule = { key: 'rule', revision: 4, locked: false, archived: false, spec: {
    app: 'news', name: 'added', kind: 'event', enabled: true, duty: 'weekly', match: {}, delay_seconds: 0, retries: 2, daily_limit: 20,
    description: '변경을 확인합니다.', queue_timeout_sec: 180, active_window: { start: '2027-01-01T00:00:00.345Z' },
    exceptions: ['2027-01-03'],
  } };
  const triggers = { agent: 'agent-a', editable: true, apply_allowed: false, triggers: [rule],
    management: { independent: false, requested_by: 'demo' },
    blocked: [{ trigger: 'rule', reason: '하루 실행 상한에 도달해 시작하지 않았습니다.', count: 3 }, { trigger: 'old', reason: '다른 규칙의 이유입니다.', count: 9 }],
    sources: [{ app: 'news', title: '새 소식', events: [{ key: 'added', title: '글이 올라왔습니다.' }],
      requests: [{ key: 'review', title: '내용 검토' }] }],
    connections: [{ kind: 'slack', key: 'slack:member', label: '메신저 연결', on: false,
      reason: '수신 중지', href: 'https://invalid.example/path' },
      { kind: 'session', key: 'session:first', label: '내 대화', on: true, href: '#/s/abc%2Fdef' },
      { kind: 'session', key: 'session:broken', label: '잘못된 주소', on: true, href: '#/s/bad%xx' },
      { kind: 'session', key: 'session:extra', label: '잘못된 대상', on: true, href: '#/s/me?next=https://example.test' },
      { kind: 'session', key: 'session:always', label: '상시 세션', on: true, href: '#/automation/sessions' }],
  };
  window.fetch = async (href, opts) => {
    const path = new URL(href, location.href).pathname;
    if (opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      posts.push([path, body]);
      if (path === '/api/ui/run-settings/preview') return reply({ purpose: body.purpose, revision: 'doc', text: '실행 안내',
        decision: { ok: true, tools: [], settings: [] } });
      if (path.endsWith('/duty/preview')) return reply({ decision: body.patch.timeout_min === 23 ? 'review' : 'apply',
        after: { ...duty, ...body.patch } });
      if (path.endsWith('/trigger/preview')) return reply({ decision: 'apply', after: { ...rule.spec, ...body.patch },
        ...(body.sample ? { simulation: { matched: true, allowed: false, would_execute: false, daily_remaining: 7,
          sender_check: body.sample.event_id === 'e-1' ? 'receipt_only' : 'denied',
          reasons: ['앞선 업무를 기다립니다.'] } } : {}) });
      throw new Error('저장이 일어났습니다.');
    }
    if (path.endsWith('/duties')) return dutyFailure ? reply({ error: '실패' }, dutyFailure) : reply(tasks);
    if (path.endsWith('/triggers')) return reply(triggers);
    if (path === '/api/ui/nodes') {
      nodeReads++;
      const node = { enabled: true, shared: true, session_host: false };
      return reply({ nodes: [
        { ...node, id: 'office', name: '사무실' },
        { ...node, id: 'own', name: '책임자 컴퓨터', shared: false, owner_member: 'owner' },
        { ...node, id: 'alien', name: '다른 구성원 장비', shared: false, owner_member: 'stranger' },
        { ...node, id: 'off', name: '중지', enabled: false },
        { ...node, id: 'host', name: '세션 호스트', session_host: true },
        { ...node, id: 'legacy', name: '호스트 미확인', session_host: undefined },
      ] });
    }
    return reply({});
  };
  const by = name => root.querySelector('[aria-label="' + name + '"]');
  const set = (name, value) => {
    const input = by(name);
    if (!input) throw new Error('입력 없음 ' + name);
    input.value = value;
    input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const last = () => posts.at(-1)[1];
  const edit = async editor => { root.replaceChildren(editor.root); await editor.open(); await wait(); };
  const rows = () => [...root.querySelectorAll('.ag-li')];
  const row = text => rows().find(r => r.querySelector('strong')?.textContent === text);
  const list = async (focus = false) => { root.replaceChildren(...UI.workList('agent-a', { sponsor_member: 'owner' }, undefined, focus)); await wait(); };
  await list();
  check(row('주간 점검').textContent.includes('새 소식 · 글이 올라왔습니다.') && row('주간 점검').textContent.includes('평일 아침 9시') &&
    row('하루 요약').textContent.includes('평일 아침 9시') && !row('하루 요약').textContent.includes('새 소식'), '업무마다 시작하는 예약과 호출을 함께 표시');
  check(/다음 01\.0[34] \d\d:\d\d · 지난번 12\.3[01] \d\d:\d\d 실패: 계정 한도를 넘었습니다\./.test(row('주간 점검').textContent) &&
    row('하루 요약').textContent.includes('연속 실패로 예약이 중지됐습니다. 업무를 고쳐 저장하면 다시 시작합니다.') &&
    !row('하루 요약').textContent.includes('지난번'), '업무마다 다음 예약과 지난 결과, 멈춘 까닭을 표시');
  check(!/0 9 \* \*|\badded\b|\bnews\b|\bweekly\b/.test(root.textContent), '예약과 앱의 내부 값은 목록에 표시하지 않음');
  check(row('새 소식 · 글이 올라왔습니다.')?.textContent.includes('주간 점검'), '호출 규칙에는 이어지는 업무를 표시');
  check(row('새 소식 · 글이 올라왔습니다.').textContent.includes('최근 7일 호출 3건: 하루 실행 상한에 도달해 시작하지 않았습니다.') &&
    !root.textContent.includes('다른 규칙의 이유입니다.'), '시작하지 못한 호출은 그 규칙에만 건수와 이유를 표시');
  check(root.textContent.includes('메신저 연결') && root.textContent.includes('수신 중지') && !root.querySelector('a[href^="https:"]'),
    '기존 호출 연결과 중지 이유, 외부 이동 방지');
  check(root.querySelector('a[href="#/s/abc%2Fdef"]') && root.querySelector('a[href="#/automation/sessions"]'), '본인 대화와 상시 세션 이동');
  check(root.querySelectorAll('a[href^="#/s/"]').length === 1, '세션은 정상 인코딩된 단일 식별자만 허용');
  check(root.querySelector('a[href="#/s/abc%2Fdef"]').textContent.trim() === '내 대화', '지금 있는 대화에는 켜짐과 꺼짐을 붙이지 않음');
  const editors = () => [...root.children].filter(x => /편집/.test(x.querySelector('h3, h2, .ag-h')?.textContent ?? x.textContent.slice(0, 20)));
  check(editors().length === 3 && editors().every(x => x.hidden && getComputedStyle(x).display === 'none'), '편집 칸은 고를 때까지 닫혀 있음');
  row('하루 요약').querySelector('button').click(); await wait();
  check(by('업무 이름').value === '하루 요약' && editors().filter(x => !x.hidden).length === 1, '고른 업무만 편집 칸에 표시');
  click(root, '닫기'); await wait();
  by('새 업무').click(); await wait();
  check(by('업무 이름').value === '' && !editors()[0].hidden, '새 업무는 빈 입력란에서 작성');
  click(root, '닫기'); await wait();
  by('새 소식 · 글이 올라왔습니다. 수정').click(); await wait();
  check(by('호출 규칙 선택').selectedOptions[0].textContent.includes('글이 올라왔습니다.'), '고른 호출 규칙을 편집 칸에 표시');
  dutyFailure = 500; await list();
  check(root.textContent.includes('업무를 불러오지 못했습니다.') && !by('새 업무').offsetParent && row('새 소식 · 글이 올라왔습니다.'),
    '업무를 읽지 못해도 호출은 표시하고 새 업무는 만들지 않음');
  dutyFailure = 0; click(root, '다시 시도'); await wait();
  check(row('주간 점검') && by('새 업무').offsetParent, '다시 읽으면 업무 목록 복구');
  dutyFailure = 403; await list();
  check(root.textContent.includes('업무를 볼 권한이 없습니다.') && ![...root.querySelectorAll('button')].some(b => b.textContent === '다시 시도'),
    '권한이 없으면 다시 시도하지 않음');
  dutyFailure = 0;
  root.replaceChildren(UI.workView([{ ...duty, status: tasks.schedule.weekly }, { ...duty, key: 'off', title: '월말 정리', cron: '', enabled: false }]));
  check(row('주간 점검').textContent.includes('평일 아침 9시') && row('주간 점검').textContent.includes('실패: 계정 한도를 넘었습니다.') &&
    row('월말 정리').textContent.includes('업무가 꺼져 있습니다.') && !root.querySelector('button, input, textarea') && !root.textContent.includes('결과 점검'), '책임자가 아니면 업무 이름과 시간, 켬과 끔만 읽음');
  root.replaceChildren(UI.workView());
  check(root.textContent.includes('등록된 업무가 없습니다.'), '업무가 없으면 없다고 표시');
  await edit(UI.dutyManager('agent-a', { sponsor_member: 'owner' }));
  check(root.textContent.includes('독립 실행'), '직접 실행 방식은 승인 여부와 따로 표시');
  click(root, '실행 전 확인'); await wait();
  check(last().purpose === 'manual' && last().simulation.agent_key === 'agent-a' && last().simulation.duty === 'weekly', '업무 실행 확인은 실제 담당과 업무를 지정');
  document.querySelector('[role="dialog"] [aria-label="닫기"]').click();
  set('연결할 과업 번호', '21');
  click(root, '미리보기'); await wait();
  check(last().patch.task_id === 21 && Object.keys(last().patch).length === 1, '과업만 지정할 때 기존 시간 상한을 유지');
  set('실행 시간 상한(분)', '23');
  click(root, '미리보기'); await wait();
  check(last().patch.timeout_min === 23 && last().patch.task_id === 21, '상한을 직접 바꾸면 새 분 수를 전달');
  set('업무 변경 이유', '주간 보고 시간 조정');
  check([...root.querySelectorAll('button')].some(b => b.textContent === '승인 요청' && !b.disabled),
    '미리보기에서 승인이 필요하면 같은 변경의 저장 단추도 승인 요청으로 변경');
  check([...by('업무 실행 위치').options].map(x => x.value).join() === ',workspace,node:office,node:own',
    '업무 실행 위치는 웍스와 책임자가 쓸 수 있는 컴퓨터만 노출');
  set('업무 실행 위치', 'node:office');
  set('업무 묶기', 'duty');
  set('업무 결과 전달', 'sponsor');
  click(root, '미리보기'); await wait();
  check(last().patch.execution.node === 'node:office' && last().patch.execution.groupBy === 'duty'
    && last().patch.execution.resultTarget === 'sponsor', '업무 실행 위치·묶기·결과 전달을 한 곳에서 변경');
  by('업무 읽기 전용').click();
  check(root.textContent.includes('실행 위치를 웍스로') && [...root.querySelectorAll('button')].find(b => b.textContent === '미리보기').disabled,
    '원격 컴퓨터에서 읽기 전용 업무를 시작하지 않음');
  by('업무 읽기 전용').click();
  set('업무 메모리 상한(MB)', '384');
  check(root.textContent.includes('실행 위치를 웍스로') && [...root.querySelectorAll('button')].find(b => b.textContent === '미리보기').disabled,
    '원격 컴퓨터와 메모리 상한을 동시에 지정하지 않음');
  set('업무 실행 위치', 'workspace');
  check(!root.textContent.includes('실행 위치를 웍스로') && ![...root.querySelectorAll('button')].find(b => b.textContent === '미리보기').disabled,
    '웍스로 돌아오면 메모리 상한은 유지하고 미리보기 허용');
  set('업무 메모리 상한(MB)', '65537');
  check([...root.querySelectorAll('button')].find(b => b.textContent === '미리보기').disabled, '설정할 수 없는 메모리 상한 거절');
  set('업무 메모리 상한(MB)', '2048');
  click(root, '미리보기'); await wait();
  check(last().patch.execution.node === 'workspace' && last().patch.execution.resources.memoryMb === 2048 &&
    last().patch.timeout_min === 23 && !('timeoutSec' in last().patch.execution), '업무 상한은 한 곳에서만 전달');
  set('연결할 과업 번호', '-1');
  check([...root.querySelectorAll('button')].find(b => b.textContent === '미리보기').disabled, '잘못된 과업 번호 거절');
  await edit(UI.triggerManager('agent-a', {}));
  check([...root.querySelectorAll('button')].some(b => b.textContent === '승인 요청'), '업무·호출 승인 여부는 각각 확인');
  check(root.textContent.includes('변경 요청자') && !root.textContent.includes('독립 실행'), '직접 변경하는 주체와 업무를 맡긴 사람 구별');
  check(by('앱과 호출').selectedOptions[0].textContent === '새 소식 · 글이 올라왔습니다.' &&
    by('호출 규칙 선택').selectedOptions[0].textContent.includes('글이 올라왔습니다.'),
    '새 호출과 기존 호출 모두 앱과 사건의 표시 이름을 우선');
  const more = [...root.querySelectorAll('.ag-chain > summary, .ag-work-options > summary')];
  const marker = summary => getComputedStyle(summary, '::after').content;
  check(more.length === 4 && more.every(s => getComputedStyle(s).display === 'flex' && marker(s) !== 'none') &&
    new Set(more.map(marker)).size === 1, '호출 규칙의 네 접기 단추가 같은 모양으로 오른쪽에 표시됨');
  set('시험 사건 번호', 'e-1');
  click(root, '실행 전 확인'); await wait();
  check(last().purpose === 'event' && last().simulation.trigger === 'rule' && last().simulation.agent_key === 'agent-a'
    && last().simulation.sample.event_id === 'e-1' && !last().simulation.duty, '등록한 사건으로 실제 권한과 최종 입력 확인');
  document.querySelector('[role="dialog"] [aria-label="닫기"]').click();
  check(by('호출 설명')?.value === '변경을 확인합니다.' && by('실행 제외일')?.value === '2027-01-03',
    '기존 호출 설명과 날짜 표시');
  set('호출 설명', '  마감 지연을 알립니다.  ');
  set('같은 사건을 모을 시간', '180');
  check(root.textContent.includes('179초') && [...root.querySelectorAll('button')].find(b => b.textContent === '미리보기').disabled,
    '최대 대기 시각을 넘기는 설정 제한');
  set('같은 사건을 모을 시간', '45');
  set('호출 종료 시각', '2027-03-01T12:00');
  set('실행 제외일', '2027-02-29');
  check(root.textContent.includes('날짜를 확인'), '달력에 없는 날짜 제한');
  set('실행 제외일', '2027-01-04, 2027-01-04');
  check(root.textContent.includes('중복'), '동일한 날짜는 한 번만 입력');
  set('실행 제외일', '2027-01-04, 2027-02-03');
  click(root, '미리보기'); await wait();
  check(last().patch.description === '마감 지연을 알립니다.' && last().patch.debounce_seconds === 45 &&
    last().patch.active_window.start === rule.spec.active_window.start &&
    last().patch.active_window.end === new Date('2027-03-01T12:00').toISOString() &&
    last().patch.exceptions.join() === '2027-01-04,2027-02-03', '고친 시각만 표준시로 바꾸고 원래 시작 시각 정밀도 유지');
  set('실행 제외일', ''); set('호출 시작 시각', ''); set('호출 종료 시각', ''); set('호출 설명', '');
  click(root, '미리보기'); await wait();
  check(last().patch.description === null && last().patch.exceptions === null && last().patch.active_window === null, '비운 값은 명시적으로 해제');
  set('선행 업무', 'daily');
  check(root.textContent.includes('선행 업무와') && [...root.querySelectorAll('button')].find(b => b.textContent === '미리보기').disabled,
    '선행 업무와 일괄 처리의 충돌을 표시');
  set('같은 사건을 모을 시간', '');
  check([...root.querySelectorAll('button')].find(b => b.textContent === '실행 전 확인').disabled,
    '고친 규칙은 등록한 규칙으로 실행 확인하지 않음');
  set('전달할 항목', 'pick');
  click(root, '연결 추가');
  set('받을 항목', 'report_id');
  set('원본 항목', 'post_id');
  set('중복 기준 항목', 'post_id, team');
  set('중복 확인 시간', '90');
  by('선행 업무').closest('details').open = true;
  set('앱과 호출', '1');
  check(by('앱과 호출').selectedOptions[0].textContent === '새 소식 · 내용 검토',
    '업무 요청의 표시 이름 사용');
  check(getComputedStyle(by('중복 기준 항목').closest('[hidden]')).display === 'none' &&
    getComputedStyle(by('선행 업무').closest('[hidden]')).display === 'none', '사건 전용 설정은 요청 화면에서 보이지 않음');
  check(!by('시험 사건 번호') && by('시험 요청 번호')?.value === 'e-1', '시험 번호를 유지하되 요청으로 표기');
  check(by('선행 업무').disabled && by('중복 확인 시간').disabled && !!by('중복 기준 항목').closest('[hidden]'),
    '결과를 기다리는 앱 요청에는 사건의 선행 업무와 중복 설정을 적용하지 않음');
  click(root, '미리보기'); await wait();
  check(last().patch.kind === 'request' && !last().patch.depends_on && !last().patch.dedupe_seconds && last().apply === false,
    '앱 요청의 미리보기와 승인 여부를 올바르게 전달');
  check(last().patch.name === 'review' && !('title' in last().patch) && !('app' in last().patch),
    '미리보기에는 변경한 요청의 원래 키만 전달');
  set('앱과 호출', '0');
  check(!by('선행 업무').disabled && by('선행 업무').value === 'daily' && by('중복 확인 시간').value === '90',
    '사건으로 돌아오면 작성하던 설정 복원');
  set('최대 연쇄 단계', '4');
  set('호출 우선순위', '7');
  check(!by('업무 실행 위치') && !by('호출 실행 위치'), '호출의 실행 위치는 업무에서 상속');
  set('호출 묶기', 'request');
  set('호출 결과 전달', 'record');
  set('호출 메모리 상한(MB)', '512');
  set('호출 시간 상한(분)', '12');
  click(root, '미리보기'); await wait();
  const delta = last().patch;
  check(delta.execution.timeoutSec === 720 && delta.execution.resources.memoryMb === 512 && delta.execution.groupBy === 'request'
    && delta.execution.resultTarget === 'record' && !('node' in delta.execution), '호출 조건과 실행 옵션을 함께 전달');
  check(delta.depends_on === 'daily' && delta.mapping.report_id === 'post_id' && delta.dedupe_seconds === 90 &&
    delta.dedupe_fields.join() === 'post_id,team' && delta.max_depth === 4 && delta.priority === 7, '연쇄와 매핑·중복·우선순위 동시 전달');
  click(root, '시험 항목 추가');
  set('시험 항목', 'post_id');
  set('시험 값의 종류', 'number');
  set('시험 값', '42');
  click(root, '시험하기'); await wait();
  check(last().sample.event_id === 'e-1' && last().sample.fields.post_id === 42 && !last().op_key &&
    root.textContent.includes('앞선 업무를 기다립니다.') && root.textContent.includes('7회'), '실제 실행 없이 차단 이유와 잔여 횟수 확인');
  check(root.textContent.includes('수신 조건만 확인') && !root.textContent.includes('발신 권한 확인'), '독립 실행은 수신 조건 시험과 실제 발신을 구분');
  set('시험 사건 번호', 'e-2');
  click(root, '시험하기'); await wait();
  check(root.textContent.includes('발신 권한 없음') && !root.textContent.includes('수신 조건만 확인'), '발신 요청을 거절한 경우 별도 표시');
  set('최대 연쇄 단계', '9');
  check([...root.querySelectorAll('button')].find(b => b.textContent === '미리보기').disabled, '과도한 연쇄 제한');
  triggers.triggers = [{ ...rule, key: 'ask', spec: { ...rule.spec, kind: 'request', name: 'review' } }];
  triggers.sources.push({ app: 'other-news', title: '새 소식', events: [], requests: [{ key: 'review', title: '내용 검토' }] });
  await edit(UI.triggerManager('agent-a', {}));
  const sameLabels = [...by('앱과 호출').options].map(o => o.textContent).filter(t => t.includes('내용 검토'));
  check(new Set(sameLabels).size === 2 && sameLabels.some(t => t.includes('other-news')), '이름이 같은 호출은 원본으로 구별');
  set('시험 요청 번호', 'sample-request');
  click(root, '시험 항목 추가');
  set('시험 항목', 'approved');
  set('시험 값의 종류', 'boolean');
  set('시험의 참과 거짓', 'false');
  click(root, '실행 전 확인'); await wait();
  check(last().purpose === 'app' && last().simulation.trigger === 'ask' && last().simulation.sample.event_id === 'sample-request'
    && last().simulation.sample.fields.approved === false, '등록한 요청과 참거짓 값으로 결과를 받을 실행 조건 검사');
  document.querySelector('[role="dialog"] [aria-label="닫기"]').click();
  {
    // 부를 앱이 없으면 단추를 숨기지 않고, 어디에서 허용하는지 알린다.
    const kept = [triggers.sources, triggers.triggers];
    triggers.sources = []; triggers.triggers = [];
    await list();
    check(!!by('새 호출 규칙').offsetParent, '부를 앱이 없어도 새 호출 규칙 단추를 보임');
    by('새 호출 규칙').click(); await wait();
    const guide = [...root.querySelectorAll('a')].find(a => a.textContent === '설정');
    check(guide?.getAttribute('href') === '#/agents/agent-a?tab=settings' && root.textContent.includes('이 담당을 부를 수 있는 앱이 없습니다.') &&
      !by('호출 규칙 변경 이유'), '부를 앱이 없으면 허용하는 자리로 안내');
    const own = tasks.duties;
    tasks.duties = []; triggers.sources = kept[0];
    await list(); by('새 호출 규칙').click(); await wait();
    check(root.textContent.includes('먼저 업무를 등록하세요.') && !by('호출 규칙 변경 이유'), '업무가 없으면 업무를 먼저 등록하도록 안내');
    tasks.duties = own;
    [triggers.sources, triggers.triggers] = kept;
  }
  triggers.editable = false;
  triggers.sources = [{ app: 'news', events: [{ key: 'added' }], requests: [{ key: 'review' }] }];
  await list();
  check(root.textContent.includes('주간 점검') && root.textContent.includes('review') && !by('호출 규칙 변경 이유') &&
    !by('새 호출 규칙').offsetParent && !by('news · review 수정'), '일시 중지된 에이전트는 등록한 호출 규칙을 읽기만 가능');
  tasks.editable = false; await list();
  check(!by('새 업무').offsetParent && by('주간 점검 보기') && !by('주간 점검 수정'), '바꿀 수 없는 업무는 보기만 제공');
  by('주간 점검 보기').click(); await wait();
  check(!by('업무 변경 이유') || by('업무 변경 이유').matches(':disabled') || by('업무 변경 이유').closest('fieldset')?.disabled, '보기에서는 저장하지 못함');
  tasks.editable = true;
  check(posts.every(([p]) => p.endsWith('/preview')), '확인과 시험이 업무나 호출을 변경하지 않음');
  UI.state.me.scopes = [];
  nodeReads = 0;
  await edit(UI.dutyManager('agent-a', { sponsor_member: 'owner' }));
  check(nodeReads === 0 && !by('업무 실행 위치')?.querySelector('option[value^="node:"]'),
    '관리자가 아닌 사람에게 컴퓨터 목록을 불러오거나 노출하지 않음');
}, style);
