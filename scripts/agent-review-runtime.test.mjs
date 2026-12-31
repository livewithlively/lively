#!/usr/bin/env node
// 과업 창과 지식 화면의 «에이전트 검토» — 맡기기 · 고르기 · 취소 · 답 · 실패를 화면에서 확인한다.
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('에이전트 검토 요청', "export * from './web/agent-review.ts'", async ({ wait, reply, check, click }) => {
  const first = { agent: 'checker', name: '과업 검토 담당', duty: 'review', title: '진행 확인' };
  const second = { agent: 'second', name: '둘째 담당', duty: 'look', title: '빠른 확인' };
  const latest = (state, more = {}) => ({ id: 'r', agent: 'checker', name: '과업 검토 담당', duty: 'review', state,
    requested_at: '2027-01-01T00:00:00Z', ended_at: null, result: null, note: null, ...more });
  let view = { agents: [], latest: null }, status = 200, refuse = null;
  const sent = [], reads = [];
  window.fetch = async (href, opts = {}) => {
    const path = new URL(href, location.href).pathname;
    if (opts.method === 'POST') {
      sent.push([path, JSON.parse(opts.body)]);
      if (refuse) return reply({ error: refuse }, 409);
      view = JSON.parse(opts.body).cancel ? { ...view, latest: latest('canceled', { note: '요청을 취소했습니다.' }) } : { ...view, latest: latest('waiting') };
      return reply({ id: 'r', ...view });
    }
    reads.push(path);
    return status === 200 ? reply(view) : reply({ error: '내부 오류 글' }, status);
  };
  // 다시 읽는 간격(5초)은 기다리지 않고 직접 부른다.
  const later = [], real = window.setTimeout;
  window.setTimeout = (fn, ms, ...rest) => ms === 5000 ? (later.push(fn), 0) : real(fn, ms, ...rest);
  const poll = async () => { later.splice(0).forEach((fn) => fn()); await wait(); };
  const place = document.createElement('div');
  document.body.append(place);
  const open = async (next, ended) => {
    view = next;
    const box = UI.agentReview('/api/ui/v6/tasks/7/review', 'task', ended);
    place.replaceChildren(box);
    await wait();
    return box;
  };
  const buttons = (box) => [...box.querySelectorAll('button')].filter((b) => !b.hidden).map((b) => b.textContent);

  let box = await open({ agents: [], latest: null });
  check(box.hidden && reads.length === 1 && reads[0] === '/api/ui/v6/tasks/7/review', '맡길 담당도 맡긴 적도 없으면 보이지 않음');

  let ended = 0;
  box = await open({ agents: [first], latest: null }, () => { ended++; });
  check(!box.hidden && box.textContent.includes('에이전트 검토') && box.textContent.includes('과업 검토 담당') && box.textContent.includes('진행 확인') &&
    !box.querySelector('select') && buttons(box).join() === '검토 요청', '담당이 하나면 고르지 않고 바로 요청');
  click(box, '검토 요청'); await wait();
  check(JSON.stringify(sent) === JSON.stringify([['/api/ui/v6/tasks/7/review', { agent: 'checker', duty: 'review' }]]) &&
    box.textContent.includes('시작 대기') && buttons(box).join() === '요청 취소', '맡기면 대기 상태가 되고 취소만 할 수 있음');
  view = { agents: [first], latest: latest('running') };
  await poll();
  check(box.textContent.includes('검토 중') && ended === 0, '끝날 때까지 다시 읽음');
  view = { agents: [first], latest: latest('done', { ended_at: '2027-01-01T00:05:00Z', result: '**기한**을 이틀 늦춰야 합니다.' }) };
  await poll();
  check(box.textContent.includes('검토 완료') && box.querySelector('.agent-review-text strong')?.textContent === '기한' && buttons(box).join() === '다시 요청' && ended === 1,
    '끝나면 답을 보이고 과업의 결과를 한 번 다시 읽음');
  await poll();
  check(ended === 1 && !later.length, '끝난 뒤에는 되풀이해 읽지 않음');

  box = await open({ agents: [first], latest: latest('waiting') });
  sent.length = 0;
  click(box, '요청 취소'); await wait();
  check(JSON.stringify(sent[0][1]) === '{"cancel":true}' && box.textContent.includes('취소됨') && box.textContent.includes('요청을 취소했습니다.') && buttons(box).join() === '다시 요청',
    '취소하면 까닭과 함께 다시 요청할 수 있음');

  box = await open({ agents: [first, second], latest: null });
  sent.length = 0;
  const pick = box.querySelector('select[aria-label="맡길 담당"]');
  check([...pick.options].map((o) => o.textContent).join() === '과업 검토 담당 · 진행 확인,둘째 담당 · 빠른 확인', '맡을 담당이 여럿이면 담당과 업무를 고름');
  pick.selectedIndex = 1; pick.dispatchEvent(new Event('change'));
  click(box, '검토 요청'); await wait();
  check(JSON.stringify(sent[0][1]) === '{"agent":"second","duty":"look"}', '고른 담당과 업무로 요청');

  box = await open({ agents: [first], latest: latest('failed', { ended_at: '2027-01-01T00:05:00Z', note: '담당이 검토를 마치지 못했습니다.' }) });
  check(box.textContent.includes('실패') && box.textContent.includes('마치지 못했습니다.') && buttons(box).join() === '다시 요청', '실패하면 까닭을 보이고 다시 요청할 수 있음');
  refuse = '이 과업의 검토를 받을 수 있는 담당이 없습니다.';
  view = { agents: [first], latest: latest('failed', { note: '담당이 검토를 마치지 못했습니다.' }) };
  click(box, '다시 요청'); await wait();
  check(box.textContent.includes(refuse) && buttons(box).join() === '다시 요청', '거절한 까닭을 그대로 보임');
  refuse = null;

  box = await open({ agents: [], latest: latest('done', { result: '확인했습니다.' }) });
  check(!box.hidden && box.textContent.includes('확인했습니다.') && !buttons(box).length, '맡을 담당이 없어져도 받은 답은 남음');

  status = 500;
  box = await open({ agents: [first], latest: null });
  check(!box.hidden && box.textContent.includes('검토 상태를 불러오지 못했습니다.') && !box.textContent.includes('내부 오류 글') && buttons(box).join() === '다시 시도', '읽지 못하면 다시 시도할 수 있음');
  status = 200;
  click(box, '다시 시도'); await wait();
  check(buttons(box).join() === '검토 요청' && !box.textContent.includes('불러오지 못했습니다'), '다시 읽으면 정상으로 돌아옴');
  status = 404;
  box = await open({ agents: [first], latest: null });
  check(!box.isConnected, '볼 수 없는 과업에서는 칸을 없앰');
});
