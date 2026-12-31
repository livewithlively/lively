#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('프로젝트의 계획과 과업 연결', [
  "export { renderAgileApp } from './apps/builtin/agile/ui/app.ts'",
  "export { state } from './web/core.ts'",
].join('\n'), async ({ wait, reply, check }) => {
  UI.state.me = { userId: 'demo', scopes: [], agile: true };
  const root = document.createElement('main');
  document.body.append(root);
  const cycle = { id: 7, title: '이번 주', status: 'active', period: ['2026-12-28', '2027-01-03'] };
  const posts = [];
  const record = (id, label, value) => ({
    id, statement: label, track: 'sprint', cycle_id: 7, status: 'active', sort: id, owner: null, goal: null,
    projects: [value], progress: { linked: 1, done: 0 }, scrum: { lines: 0, done: 0 },
  });
  const items = [
    record(1, '원문 수집', { id: 73, name: '자료 정리', level: 'project' }),
    record(2, '출처 검사', { id: 92, name: '확인', level: 'task', parent_id: 73, parent_name: '자료 정리' }),
    record(3, '별도 계획', { id: 112, name: '새 작업', level: 'project' }),
    record(4, '숨긴 연결', { id: 73, hidden: true, name: '공개하지 않는 항목' }),
  ];
  window.fetch = async (href, options) => {
    const url = new URL(href, location.href);
    if (options?.method === 'POST') posts.push(url.pathname);
    if (url.pathname === '/api/ui/record/plan') return reply({ cycle, cycles: [cycle], items, backlog: [], as_of: '2026-12-28' });
    return reply({});
  };
  const view = async query => {
    history.replaceState(null, '', '#/agile?' + query);
    await UI.renderAgileApp(root, ['agile'], new URLSearchParams(query));
    await wait();
  };
  const rows = () => [...root.querySelectorAll('.aj-pl-table [data-item]')].map(x => Number(x.dataset.item)).join();
  await view('project_id=73&c=7&v=table');
  const control = () => root.querySelector('[aria-label="연결된 계획만 보기"]');
  check(rows() === '1,2,3,4' && control() && root.textContent.includes('자료 정리'), '전체 계획에서 선택한 프로젝트와 연결한 계획 수 확인');
  control().click(); await wait();
  check(location.hash.includes('linked=1') && location.hash.includes('project_id=73') && location.hash.includes('c=7'),
    '제목을 클릭하지 않고 연결된 계획만 선택');
  await view(location.hash.split('?')[1]);
  check(rows() === '1,2' && !root.textContent.includes('공개하지 않는 항목'), '직접 연결과 하위 과업만 표시하고 숨긴 연결은 제외');
  check(!root.querySelector('.aj-pl-add'), '연결을 지정하지 않는 새 항목 작성은 전체 계획으로 돌아가서 처리');
  await view('task_id=92&linked=1&v=table');
  check(rows() === '2', '선택한 과업에 직접 연결한 계획으로 한정');
  await view('task_id=99&linked=1&v=table');
  check(rows() === '' && root.textContent.includes('연결된 계획이 없습니다.'), '연결한 계획이 없으면 그 범위를 정확히 표시');
  control().click(); await wait();
  check(!location.hash.includes('linked=') && location.hash.includes('task_id=99'), '전체 계획을 다시 볼 때 과업 선택은 유지');
  await view('v=table');
  check(rows() === '1,2,3,4' && !control() && !posts.length, '이전 계획 주소는 전체 계획과 편집 기능을 보존하고 읽을 때 쓰지 않음');
});
