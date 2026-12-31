#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('앱별 업무 추천 검토', "export { recommendedAgents } from './web/v2/app-recommendations.ts'", async ({ wait, reply, click, check }) => {
  const template = { key: 'review', app: 'news', revision: 'r8', title: '소식 검토', role: '새 소식을 검토합니다.',
    subscriptions: [{ kind: 'event', name: 'post', duty: 'screen', title: '새 글이 올라왔습니다' }] };
  const plan = { duty: 'screen', patch: { title: '기사 분류', cron: '', enabled: true, task_md: '내용을 분류합니다.' },
    triggers: [{ trigger: 'app-trial', revision: 0, patch: { app: 'news', kind: 'event', name: 'post', duty: 'screen' } }] };
  const writes = [];
  let refusal = null;
  window.fetch = async (href, opts) => {
    const path = new URL(href, location.href).pathname;
    if (opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      writes.push([path, body]);
      if (path.endsWith('/duty/preview')) return reply({ revision: 'd8', decision: 'review', reason: '관리자 검토가 필요합니다.' });
      if (path.endsWith('/duty') && refusal) return reply(refusal[1], refusal[0]);
      if (path.endsWith('/duty')) return reply({ decision: 'review', change_request_id: 23 });
      throw new Error(path);
    }
    if (path === '/api/ui/record/recommendations/news') return reply({
      recommendations: [{ ...template, plans: [plan] }], connected: [{ key: 'old', name: '기존 담당' }],
      agents: [{ key: 'candidate', name: '연결 전' }],
    });
    if (path === '/api/ui/record/agents/old/duties') return reply({ agent: 'old', revision: 'd8', editable: true,
      apply_allowed: false, duties: [] });
    return reply({});
  };
  const host = document.createElement('section');
  document.body.append(host);
  host.append(UI.recommendedAgents('news', '게시판', [template], () => {}));
  click(host, '검토');
  await wait();
  const panel = () => document.querySelector('[aria-label="담당 추천 검토"]');
  const agent = panel().querySelector('[aria-label="업무를 맡을 에이전트"]');
  check(agent && agent.querySelector('[value="old"]') && !agent.querySelector('[value="candidate"]'), '앱이 요청할 수 있는 기존 담당만 표시');
  check(panel().textContent.includes('기사 분류') && panel().textContent.includes('앱 사건 · 새 글이 올라왔습니다') && !panel().textContent.includes('post') && !writes.length,
    '업무와 호출을 앱이 선언한 이름으로 보이고, 표시만으로 쓰기 없음');
  agent.value = 'old';
  agent.dispatchEvent(new Event('change', { bubbles: true }));
  const reason = panel().querySelector('[aria-label="업무 제안 이유"]');
  reason.value = '새 소식 정리';
  reason.dispatchEvent(new Event('input', { bubbles: true }));
  click(panel(), '업무 미리보기'); await wait();
  check(writes.length === 1 && writes[0][0].endsWith('/old/duty/preview') && panel().textContent.includes('관리자 검토가 필요합니다.'),
    '현재 담당의 최신 판과 승인 조건 확인');
  click(panel(), '승인 요청'); await wait();
  check(writes.length === 1, '확인 전까지 제안 저장 없음');
  const told = [];
  for (const answer of [[409, { error: '이 담당이 이미 맡은 추천 업무입니다.', code: 'exists' }], [409, { error: '내부 판 번호', code: 'stale' }]]) {
    refusal = answer;
    if (!document.querySelector('.st-ask')) { click(panel(), '업무 미리보기'); await wait(); click(panel(), '승인 요청'); await wait(); }
    click(document.querySelector('.st-ask'), '승인 요청'); await wait();
    told.push(panel().textContent);
  }
  check(told[0].includes('이미 맡은 추천 업무입니다.') && !told[1].includes('내부 판 번호') && told[1].includes('바뀌었습니다'), '이미 맡은 추천과 그사이 바뀐 경우를 나누어 알림');
  refusal = null; writes.length = 1;
  click(panel(), '업무 미리보기'); await wait(); writes.length = 1;
  click(panel(), '승인 요청'); await wait();
  click(document.querySelector('.st-ask'), '승인 요청'); await wait();
  const [path, body] = writes[1];
  check(path.endsWith('/old/duty') && body.revision === 'd8' && !body.apply && body.duty === plan.duty &&
    body.recommendation.revision === 'r8' && body.recommendation.template === 'review' && body.recommendation.app === 'news' &&
    body.patch.task_md === plan.patch.task_md && body.triggers[0].patch.name === 'post', '미리 본 앱 추천과 호출, 최신 판으로 승인 요청');
  check(panel().textContent.includes('승인을 요청했습니다.') && writes.length === 2, '승인 대기 상태를 알리고 권한을 따로 부여하지 않음');
});
