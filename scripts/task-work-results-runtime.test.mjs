#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('과업별 실행 결과와 완료 기준', "export * from './web/taskmodal/work-results.ts'", async ({ wait, reply, check, click }) => {
  const posts = [];
  let completion = 'review', can = true, deny = false;
  window.fetch = async (href, opts) => {
    const url = new URL(href, location.href);
    if (url.pathname === '/api/ui/v6/tasks/501/work-results') {
      if (deny) return reply({ error: '서버 정보' }, 403);
      return reply({ completion, can_configure: can, more: false, results: [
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
});
