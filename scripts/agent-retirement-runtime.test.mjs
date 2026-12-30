#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('은퇴 영향과 인수인계', "export * from './apps/builtin/agent-record/ui/connections.ts'", async ({ wait, reply, check, click }) => {
  let requests = 0, transferred = false;
  const moved = [];
  window.fetch = async (href, opts) => {
    const path = new URL(href, location.href).pathname;
    requests++;
    if (path.endsWith('/retirement')) return reply({ agent: 'old', revision: transferred ? 'B' : 'A',
      can_handover: true, connections: [
        ...(!transferred ? [{ kind: 'duty', key: 'duty:n', label: '주간 보고', on: true, handover: true, blocks_retirement: true }] : []),
        { kind: 'slack', key: 'slack:m', label: '공지 방', on: true, handover: true, blocks_retirement: false },
        { kind: 'session', key: 'session:a', label: '대화 기록', on: false, handover: false, blocks_retirement: false },
      ] });
    if (path === '/api/ui/record/agents') return reply({ agents: [
      { key: 'old', name: '원래 담당', stage: 'working' }, { key: 'new', name: '다음 담당', stage: 'working' },
      { key: 'paused', name: '중지', stage: 'paused' }, { key: 'retired', name: '은퇴', stage: 'retired' },
    ] });
    if (path.endsWith('/handover')) {
      const data = JSON.parse(opts.body);
      moved.push(data);
      transferred = true;
      return reply({ moved: data.connections, revision: 'B' });
    }
    return reply({});
  };
  const review = UI.retirementReview('old', () => {});
  document.body.append(review.view);
  await wait();
  check(!requests && review.view.hidden, '단계를 고르기 전에는 은퇴 관련 정보 조회 없음');
  review.show(true);
  await wait();
  const root = review.view;
  const next = root.querySelector('[aria-label="후임 에이전트"]');
  check(!review.ready() && root.textContent.includes('주간 보고'), '필수 연결을 처리하기 전에는 은퇴를 제한');
  check([...next.options].map(o => o.value).join() === ',new', '본인과 중지·은퇴한 담당 제외');
  check(root.querySelectorAll('input[type="checkbox"]').length === 2 &&
    !root.querySelector('input:checked'), '이관 가능한 항목만 선택하며 미리 체크하지 않음');
  next.value = 'new'; next.dispatchEvent(new Event('change'));
  root.querySelector('[aria-label="주간 보고"]').click();
  const reason = root.querySelector('[aria-label="인수인계 이유"]');
  reason.value = '담당 변경'; reason.dispatchEvent(new Event('input'));
  click(root, '인수인계');
  await wait();
  check(!moved.length, '명시적 확인 전에 이동하지 않음');
  click(document.querySelector('.ov-confirm'), '이관');
  await wait();
  check(moved.length === 1 && moved[0].revision === 'A' && moved[0].successor === 'new' &&
    moved[0].connections.join() === 'duty:n' && moved[0].reason === '담당 변경', '확인한 항목과 판만 이관');
  check(review.ready() && !root.textContent.includes('주간 보고'), '이관 후 남은 영향 재확인');
  review.show(false);
  check(review.view.hidden && !review.view.textContent, '단계를 되돌리면 미리보기와 선택 지우기');
});
