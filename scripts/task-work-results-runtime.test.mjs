#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('과업별 실행 결과와 완료 기준', `
  export { taskWorkResults } from './web/taskmodal/work-results.ts';
  export { pjvtmStatusField } from './web/taskmodal/fields.ts';
  export { pjvStatusControl } from './web/projects/task-controls.ts';
  export { pjvSetStatusRegistry, pjvRegisterProjList } from './web/projects/status.ts';
`, async ({ wait, reply, check, click }) => {
  const posts = [];
  let completion = 'review', can = true, deny = false, completed = false;
  window.fetch = async (href, opts) => {
    const url = new URL(href, location.href);
    if (url.pathname === '/api/ui/v6/tasks/501/work-results') {
      if (deny) return reply({ error: '서버 정보' }, 403);
      return reply({ completion, can_configure: can, more: false, results: completed ? [
        { run_id: 'c', state: 'done', agent: '검수 담당', proof: 'completed', checks: 3, total: 3 },
      ] : [
        { run_id: 'a', state: 'done', agent: '기록 담당', ended_at: '2026-11-21T11:24:00.000Z', proof: 'review', checks: 2, total: 3 },
        { run_id: 'b', state: 'failed', agent: '비공개', ended_at: '2026-11-21T12:24:00.000Z', proof: 'restricted', checks: 30, total: 30 },
      ] });
    }
    if (url.pathname === '/api/ui/v6/tasks/501/completion-rule' && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      posts.push(body);
      if (deny) return reply({ error: '결과 본문' }, 403);
      completion = body.completion;
      return reply({ completion });
    }
    throw new Error('예상 밖 요청 ' + href);
  };
  const attach = async () => {
    const host = UI.taskWorkResults(501);
    document.body.append(host);
    await wait();
    return host;
  };
  const host = await attach();
  const rule = () => host.querySelector('select');
  const change = value => { rule().value = value; rule().dispatchEvent(new Event('change')); };
  check(rule()?.value === 'review' && !posts.length, '기본은 사람이 결과를 검토하며 열기만 하면 바꾸지 않음');
  check(host.textContent.includes('기록 담당') && host.textContent.includes('2/3'), '담당, 확인 항목 증거를 결과와 함께 표시');
  check(!host.textContent.includes('비공개') && !host.textContent.includes('30/30'), '가려진 결과는 세부 정보를 노출하지 않음');
  check(host.textContent.includes('담당에게 이 과업의 권한이 없거나'), '결과를 가린 까닭을 보는 사람의 권한 탓으로 적지 않음');
  change('checklist');
  check(!posts.length && host.textContent.includes('완료 권한'), '자동 완료 조건을 저장 전에 확인');
  click(host, '저장');
  await wait();
  check(JSON.stringify(posts) === '[{"completion":"checklist"}]' && rule().value === 'checklist', '완료 규칙만 변경');
  deny = true;
  change('review');
  click(host, '저장');
  await wait();
  check(rule().value === 'checklist' && host.textContent.includes('권한') && !host.textContent.includes('결과 본문'), '저장 거절 시 이전 규칙 복원');
  const restricted = await attach();
  check(!restricted.querySelector('select') && !restricted.textContent.includes('서버 정보'), '열람 거절 시 내부 내용 비공개');
  deny = false;
  can = false;
  const view = await attach();
  check(!view.querySelector('select') && view.textContent.includes('기록 담당') && view.textContent.includes('자동 완료'), '열람만 허용하면 현재 기준과 기록만 표시');
  completed = true;
  const result = await attach();
  check(result.textContent.includes('검수 담당') && result.textContent.includes('과업 완료') &&
    result.textContent.includes('확인 3/3') && !result.textContent.includes('검토 필요'), '자동 완료 근거에 담당과 확인한 항목을 표시');
  const pending = { key: 'review', category: 'active', label: '검토 중' };
  const done = { key: 'verified', category: 'done', label: '검수 완료' };
  const closed = { key: 'delivered', category: 'closed', label: '인수 완료' };
  const task = { id: 501, status: 'done', status_raw: null };
  function statusMatches(t, statuses, expected) {
    const list = { statusMode: 'custom', statuses };
    UI.pjvSetStatusRegistry([{ id: 17, settings: list }]);
    UI.pjvRegisterProjList(50, 17);
    const field = UI.pjvtmStatusField(t, () => {}, list);
    const row = UI.pjvStatusControl(t, () => {}, 50);
    return field.textContent === expected.label && field.classList.contains(expected.category) &&
      row.getAttribute('aria-label') === '상태 ' + expected.label;
  }
  check(statusMatches(task, [pending, closed, done], done), '자동 완료하면 과업 목록과 상세에서 완료 분류를 먼저 선택');
  check(statusMatches(task, [pending, closed], closed), '완료 분류가 없으면 종결 분류로 표시');
  check(statusMatches({ ...task, status_raw: closed.key }, [pending, closed, done], closed), '명시한 종결 상태 보존');
  check(statusMatches(task, [{ ...pending, key: 'done' }, done, closed], done), '진행 중 단계의 키가 done이어도 자동 완료와 구분');
});
