#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('브레인 세션 기록과 지식 소환', "export { renderContext } from './web/context.ts'", async ({ wait, reply, click, check }) => {
  const calls = [];
  let deny = false;
  window.fetch = async (href, options = {}) => {
    const url = new URL(href, location.href);
    const q = url.searchParams;
    if (url.pathname === '/api/ui/terminal/sessions') return reply({ sessions: [
      { id: 's#1', label: '단일 대화' }, { id: 's2', label: '휴지통', trashedAt: '이전' },
    ] });
    if (url.pathname !== '/api/ui/brain/session-history') return reply({});
    calls.push([options.method || 'GET', q.get('session_id'), q.get('view'), q.get('page')]);
    if (deny) return reply({ error: '비공개 본문' }, 403);
    const page = Number(q.get('page')) || 1;
    const base = { session_id: 's#1', at: '2026-12-24T00:00:00.000Z', current_version: 3, version: 2, name: '문서?x=1', title: '문서 원본' };
    const entries = q.get('view') === 'records'
      ? page === 1 ? [{ ...base, kind: 'saved' }] : [{ ...base, kind: 'opened', title: '이전 문서', version: null }]
      : [{ ...base, kind: 'recalled' }, { ...base, kind: 'excluded', reason: '선택 범위에서 제외했습니다.' }];
    return reply({ page, entries, more: page === 1 });
  };
  const host = document.createElement('main');
  document.body.append(host);
  const show = async (sub, query = '') => {
    history.replaceState(null, '', '#/context/' + sub + query);
    await UI.renderContext(host, sub);
    await wait();
  };
  const links = () => [...host.querySelectorAll('a')].map(a => a.getAttribute('href'));
  await show('records');
  check(calls.at(-1)?.[2] === 'records' && !calls.at(-1)[1], '내 세션에서 만든 지식과 읽은 지식');
  check(links().includes('#/k/' + encodeURIComponent('문서?x=1')) && links().includes('#/s/s%231'), '원본과 대화로 안전하게 돌아감');
  check(host.textContent.includes('2판') && host.textContent.includes('3판'), '기록할 때의 판과 현재 판 구분');
  click(host, '더 보기');
  await wait();
  check(calls.at(-1)[3] === '2' && host.textContent.includes('이전 문서') && host.textContent.includes('문서 원본') && host.textContent.includes('판 기록 없음'), '판을 알 수 없는 예전 기록과 다음 쪽');
  click(host, '세션 선택');
  await wait();
  check(!host.textContent.includes('휴지통'), '열 수 있는 세션만 선택');
  click(host, '단일 대화');
  await wait();
  check(calls.at(-1)[1] === 's#1' && calls.at(-1)[3] === '1', '한 세션의 기록으로 한정');
  await show('recall', '?session_id=s%231');
  check(calls.at(-1)[1] === 's#1' && calls.at(-1)[2] === 'recall', '주소에서 지정한 세션의 소환만 조회');
  check(host.textContent.includes('선택 범위에서 제외했습니다.') && host.textContent.includes('소환'), '소환한 지식과 제외 이유');
  await show('recall', '?from=settings');
  click(host, '세션 선택'); await wait();
  click(host, '단일 대화'); await wait();
  const kept = new URLSearchParams(location.hash.split('?')[1]);
  check(kept.get('from') === 'settings' && kept.get('session_id') === 's#1' && links().includes('#/system/inject'), '전체 설정에서 왔으면 세션을 골라도 돌아가는 길을 유지');
  await show('recall', '?session_id=s%231');
  click(host, '바꾸기'); await wait();
  click(host, '단일 대화'); await wait();
  check(!location.hash.includes('from=') && !links().includes('#/system/inject'), '바로 연 화면에는 돌아가는 길을 만들지 않음');
  deny = true;
  click(host, '더 보기');
  await wait();
  check(!host.textContent.includes('문서 원본') && !host.textContent.includes('비공개 본문') && host.textContent.includes('권한'), '권한이 사라지면 이전 내용도 감춤');
  check(calls.every(call => call[0] === 'GET'), '기록 보기는 읽기만 허용');
});
