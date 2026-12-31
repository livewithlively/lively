#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('에이전트 공통 설정, 대화, 업무와 기억', [
  "export { renderAgentsApp } from './apps/builtin/agent-record/ui/app.ts'",
  "export { state } from './web/core.ts'",
  "export { pjvPickTaskNode } from './web/projects/detail-task-actions.ts'",
].join('\n'), async ({ wait, reply, click, check }) => {
  UI.state.me = { userId: 'demo', scopes: ['admin'], agent_record: true, product_apps: [
    { id: 'agent-record', enabled: true, modules: { 'ai-session': true } },
  ] };
  const writes = [], lookups = [];
  let may = true, listed = true, registered = false;
  window.fetch = async (href, options) => {
    const p = new URL(href, location.href).pathname;
    if (options?.method === 'POST') writes.push([p, JSON.parse(options.body)]);
    if (p === '/api/ui/record/agents/alpha') return reply({
      agent: { key: 'alpha', name: '이음', stage: 'working', sponsor: 'demo' },
      viewer_may_request: may,
      spec: { identity: registered ? { member_id: 'agent-alpha' } : null, sessions: 9, routes: [{ seq: 4, bridge_id: 1, enabled: false, match: { on: 'dm' } }], instructions_md: '먼저 사실을 확인합니다.', routines: [{ key: 'daily', title: '아침 점검', task_md: '점검', enabled: true }] },
      principles: [{ id: 5, statement: '검토가 끝난 지시', status: 'active', cases: [{ id: 1 }] }],
    });
    if (p === '/api/ui/record/agents/alpha/triggers') return reply({ agent: 'alpha', editable: false, triggers: [],
      connection_revision: 'r1', connections: [{ kind: 'slack', key: 'slack:1:4', label: '시험 지원 채널',
        editable: true, on: false, enabled: false, reason: '직접 중지', match: { on: 'mention' } }] });
    if (p === '/api/ui/record/agents/alpha/duties') return reply({ agent: 'alpha', editable: false, duties: [] });
    if (p === '/api/ui/session-runs') {
      const scope = Object.fromEntries(new URL(href, location.href).searchParams);
      lookups.push(scope);
      return reply({ runs: scope.agent === 'alpha'
        ? [{ run: scope.run || 'r37', agent: 'alpha', source: 'manual', state: 'finished', segments: [] }] : [] });
    }
    if (p === '/api/ui/record/agents') return reply({ agents: [] });
    if (p === '/api/ui/run-settings') return reply({ revision: 'a', editable: true, common: '공통 지시', purposes: {} });
    if (p === '/api/ui/session-agents') return reply({ agents: [{ key: 'liv', name: '리브', default: true },
      ...(listed ? [{ key: 'alpha', name: '이음' }] : [])] });
    if (p === '/api/ui/terminal/config') return reply({
      nodes: [{ id: 'pc', name: '개인 컴퓨터', online: true, mine: true, harnesses: ['codex'] }],
      harnesses: [{ key: 'codex', label: 'Codex', flags: [] }], members: [],
    });
    if (p === '/api/ui/terminal/sessions') return reply({ session: { id: 'created' } });
    return reply({});
  };
  const host = document.createElement('main');
  document.body.append(host);
  const screen = async (agent, tab, run) => {
    const params = new URLSearchParams({ tab, ...(run ? { run } : {}) });
    history.replaceState(null, '', '#/agents' + (agent ? '/' + agent : '') + '?' + params);
    await UI.renderAgentsApp(host, agent ? ['agents', agent] : ['agents'], params);
    await wait();
  };
  const close = () => document.querySelector('[role="dialog"] [aria-label="닫기"]').click();
  const group = document.createElement('div');
  const other = document.createElement('main');
  const nav = document.createElement('nav');
  nav.className = 'v2-product-nav'; nav.dataset.product = 'agent-record';
  nav.innerHTML = '<a href="#/agents/inbox">승인 요청</a>';
  group.append(nav, document.createElement('div'));
  group.lastChild.append(other);
  document.body.append(group);
  await Promise.all([UI.renderAgentsApp(other, ['agents'], new URLSearchParams()),
    UI.renderAgentsApp(host, ['agents', 'alpha'], new URLSearchParams())]);
  check(other.querySelector('.ag-top') && host.textContent.includes('이음'), '두 창에서 동시에 열어도 서로의 응답을 버리지 않음');
  const base = other.querySelector('.ag-card-base');
  check(base?.textContent.includes('기본 담당') && !/리브|곧 만들어/.test(base.textContent),
    '기본 담당 정보가 없으면 이름이나 생성 예정 시각을 추측하지 않음');
  check(group.querySelectorAll('a[href="#/agents/inbox"]').length === 1 && other.querySelectorAll('a[href="#/agents?new=1"]').length === 1,
    '상단에 승인 요청이 있으면 본문에 단추를 중복하지 않음');
  group.remove();
  await screen('', '');
  check(host.querySelector('a[href="#/agents/inbox"]'), '상단 탐색이 없는 예전 화면에서 승인 요청 유지');
  await screen('', 'defaults');
  check(host.textContent.includes('실행 안내문') && host.textContent.includes('기억 검토'), '공통 설정에 안내문과 리더를 모음');
  click(host, '실행 안내문 열기'); await wait();
  check(document.querySelector('textarea[aria-label="공통 안내문"]')?.value === '공통 지시', '공통 안내문 원본을 열기');
  close();
  await screen('inbox', '');
  check(!host.textContent.includes('기억 검토'), '승인 요청에 리더 편집 중복 없음');
  await screen('alpha', 'settings');
  const links = host.querySelector('a[href*="connections=1"]');
  check(links && !host.textContent.includes('다리 1 · DM'), '관리자가 쓰는 연결 원본은 업무와 호출에만 표시');
  links.click();
  const address = new URL(location.href);
  const settingsTarget = new URLSearchParams(address.hash.split('?')[1]);
  check(settingsTarget.get('tab') === 'work' && settingsTarget.get('connections') === '1', '설정에서 해당 담당의 호출 규칙으로 직접 이동');
  await UI.renderAgentsApp(host, ['agents', 'alpha'], settingsTarget); await wait();
  check(host.textContent.includes('시험 지원 채널') && host.textContent.includes('멘션') &&
    !host.textContent.includes('다리 1 · DM'), '같은 담당과 최신 호출 조건을 바로 표시');
  await screen('alpha', 'growth');
  check(host.textContent.includes('나와 대화하며 남긴 기억') && !host.textContent.includes('리더 검토 현황'),
    '아직 구성원으로 등록하지 않은 담당에게 검토 집계를 요청하지 않음');
  registered = true;
  await screen('alpha', 'growth');
  check(host.textContent.includes('나와 대화하며 남긴 기억') && host.textContent.includes('리더 검토 현황') &&
    !host.textContent.includes('검토가 끝난 지시') && !host.textContent.includes('일하는 원칙'), '개인 기억과 검토 현황만 펼치고 옛 원칙은 접어 둠');
  click([...host.querySelectorAll('.ag-tile')].find(tile => tile.querySelector('h2,h3')?.textContent === '옛 기록'), '열기'); await wait();
  check(host.textContent.includes('검토가 끝난 지시') && host.textContent.includes('결정 1건에서 나옴'), '옛 원칙은 «옛 기록» 을 열어 읽음');
  check(host.textContent.includes('새 대화') && !writes.length, '조회할 때는 세션을 열지 않음');
  click(host, '새 대화'); await wait(180);
  const pick = () => document.querySelector('[role="dialog"] select.v2-run-agent');
  check(pick()?.value === 'alpha', '담당 화면에서 새 대화를 열면 해당 담당이 선택됨');
  close(); await wait();
  listed = false;
  click(host, '새 대화'); await wait(180);
  check(!writes.length && !document.querySelector('[role="dialog"] .v2-launch-send:not(:disabled)') &&
    document.querySelector('[role="dialog"]')?.textContent.includes('담당'), '목록에서 빠진 담당으로는 대화 시작을 막음');
  close();
  may = false; listed = true;
  await screen('alpha', 'work');
  check(!host.textContent.includes('새 대화'), '요청할 권한이 없으면 새 대화 숨김');
  check(host.textContent.includes('최근 7일 이 에이전트로 일한 세션 9개'), '현재 지정과 다른 최근 7일 세션 수');
  click(host, '실행 이력'); await wait();
  check(document.querySelector('[role="dialog"]')?.textContent.includes('r37'), '이 담당으로 실행한 내역만 확인');
  close();
  await screen('alpha', 'work', 'r38');
  check(lookups.at(-1).agent === 'alpha' && lookups.at(-1).run === 'r38' &&
    document.querySelector('[role="dialog"]')?.textContent.includes('r38'), '책임자 알림에서 담당과 실행 번호를 함께 확인');
  close(); await wait();
  check(!location.hash.includes('run='), '실행 이력 창을 닫으면 알림 주소에서 실행 번호만 제거');
  const chosen = UI.pjvPickTaskNode(null, { id: 32, name: '분석' });
  await wait(160);
  check(pick()?.value === '' && pick().selectedOptions[0].textContent.includes('리브'), '과업은 기본 담당 표시');
  pick().value = 'alpha';
  pick().dispatchEvent(new Event('change', { bubbles: true }));
  close();
  check((await chosen) === null && !writes.length, '과업에서 선택하다 취소하면 세션을 시작하지 않음');
  const task = UI.pjvPickTaskNode(null, { id: 32, name: '분석' });
  await wait(180);
  pick().value = 'alpha';
  pick().dispatchEvent(new Event('change', { bubbles: true }));
  click(document.querySelector('[role="dialog"]'), '세션 열기');
  check((await task)?.agentKey === 'alpha' && !writes.length, '과업의 담당 선택을 실제 실행 옵션으로 전달');
  may = true;
  await screen('alpha', 'work');
  click(host, '새 대화'); await wait(180);
  const compose = document.querySelector('[role="dialog"] .v2-launch-in');
  compose.value = '장기 추세를 정리하세요.';
  compose.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('[role="dialog"] .v2-launch-send').click(); await wait(180);
  check(writes.length === 1 && writes[0][0] === '/api/ui/terminal/sessions', '담당 상세는 새 대화 한 건만 요청');
  check(writes[0][1].agent_key === 'alpha' && writes[0][1].initialPrompt === '장기 추세를 정리하세요.',
    '담당 상세에서 첫 요청과 고른 담당을 함께 전달');
  check(location.hash === '#/s/created', '새 대화를 열고 해당 세션으로 이동');
});
