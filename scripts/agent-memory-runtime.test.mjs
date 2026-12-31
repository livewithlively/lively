#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { checkScreen } from './product-ui-runtime.mjs';

const css = path => readFileSync(new URL(path, import.meta.url), 'utf8');
// 본 화면(public/index.html)이 싣는 기본 양식까지 넣어야 폭이 실제와 같다.
const styles = css('../public/styles/01-base.css') + css('../apps/builtin/agent-record/ui/agents.css');

await checkScreen('개인 기억·고정·검토 이력', "export * from './apps/builtin/agent-record/ui/memory.ts'", async ({ wait, reply, check, click }) => {
  const list = [], writes = [], work = [], asked = [], started = [], opened = [];
  const history = [];
  let pinned = false, version = 2, stale = false, broken = false;
  // 책임자와 관리자에게만 여는 두 판의 응답. 시험마다 바꾼다.
  const RUNS = [{ run: 'r7', state: 'done', duty: '아침 점검', started_at: '2026-12-30T01:00:00Z', ended_at: '2026-12-30T01:05:00Z' },
    { run: 'r9', state: 'failed', duty: null, started_at: '2026-12-31T01:00:00Z', ended_at: null }];
  const opinion = (id, more = {}) => ({ id, memory_title: '마감 확인 ' + id, memory_version: 3, leader_name: '리브', created_at: '2026-12-30T02:00:00Z',
    feedback: { observation: '<b>원문</b>을 보지 않았다', suggestion: '원문을 먼저 연다', recheck: '다음 마감 업무', evidence_run_id: 'r7' }, reply: null, follow_up: null, ...more });
  let entries = [{ name: 'memory:w/1', title: '업무에서 배운 것', version: 1, pinned: false, origin: 'memory', can_pin: true },
    { name: 'memory:w/2', title: '보고 순서', version: 4, pinned: true, origin: 'instruction', can_pin: false },
    { name: 'memory:w/3', title: '마감 원칙', version: 2, pinned: true, origin: 'principle', can_pin: true },
    { name: 'memory:w/4', title: '먼저 보는 것', version: 2, pinned: false, origin: 'belief', can_pin: true }];
  let runsOpen = true, refuse = null;
  let start = { leader: { key: 'liv', name: '리브' }, targets: [{ key: 'alpha', name: '이음' }, { key: 'beta', name: '다온' }], why: null };
  const name = 'memory:member/one';
  window.fetch = async (href, options) => {
    const url = new URL(href, location.href);
    const q = url.searchParams;
    if (url.pathname === '/api/ui/knowledge') {
      list.push(q);
      return reply({ entries: [{ name, title: '검수 결과는 주문 수량과 함께 알려 주세요.', version, pinned, origin: 'memory' }], has_more: false });
    }
    if (url.pathname === '/api/ui/record/memory/history') {
      check(q.get('agent') === 'alpha' && q.get('name') === name, '이력 요청에 에이전트와 기억 지정');
      history.push(q.get('before_version'));
      if (broken) return reply({ error: '오류' }, 500);
      return reply(q.get('before_version') ? { name, versions: [{ version: 1, title: '첫 표현', body_md: '처음 내용', pinned: false, updated_at: '2026-12-01' }], next_before_version: null }
        : { name, versions: [{ version: 26, title: '이전 표현', body_md: '<b>이전 내용</b>', pinned: false, updated_at: '2026-12-23' }], next_before_version: 2 });
    }
    if (url.pathname === '/api/ui/record/memory/progress') {
      check(q.get('agent') === 'alpha', '검토 상태는 에이전트별 집계');
      return reply({ feedback: 5, answered: 4, verified: 3, improved: 2, pending: 1, privateBody: '숨긴 내용' });
    }
    if (url.pathname === '/api/ui/record/memory/work') {
      work.push(q);
      check(q.get('agent') === 'alpha', '독립 업무 기억은 화면의 담당으로 조회');
      if (q.get('name')) return reply({ entries: entries.filter(e => e.name === q.get('name')).map(e => ({ ...e, body_md: '<i>본문</i> ' + e.title })), has_more: false });
      return reply({ entries, total: entries.length, has_more: q.get('offset') === '0' && !q.get('q') });
    }
    if (url.pathname === '/api/ui/record/memory/opinions') {
      asked.push(q);
      return reply(q.get('before_id') ? { feedback: [opinion(8)], next_feedback_before_id: null, runs: RUNS, runs_open: runsOpen }
        : { feedback: [opinion(12, { reply: { state: 'hold', reason: '다음 업무에서 확인합니다' }, replied_at: '2026-12-30T03:00:00Z',
            follow_up: { state: 'improved', observation: '원문을 열었다', evidence_run_id: 'r9' }, verified_at: '2026-12-31T02:00:00Z' }), opinion(9)],
          next_feedback_before_id: 9, runs: RUNS, runs_open: runsOpen });
    }
    if (url.pathname === '/api/ui/record/memory/check') {
      if (options?.method !== 'POST') return reply(start);
      started.push(JSON.parse(options.body));
      return refuse ? reply({ error: refuse[1] }, refuse[0]) : reply({ run: { id: 'r21', status: 'queued' }, agent: 'liv', target: 'beta' });
    }
    if (url.pathname === '/api/ui/session-runs') { opened.push(q.get('run')); return reply({ runs: [] }); }
    if (url.pathname === '/api/ui/record/memory/pin' && options.method === 'POST') {
      const data = JSON.parse(options.body);
      writes.push(data);
      if (stale) return reply({ message: '내부 내용' }, 409);
      pinned = data.pinned;
      version++;
      return reply({ ok: true });
    }
    throw new Error('예상 밖 요청 ' + href);
  };
  const root = document.createElement('main');
  root.className = 'ag-page ds3';
  root.style.width = '342px';
  document.body.append(root);
  root.append(UI.personalMemory('alpha'));
  click(root, '열기');
  await wait();
  check(list[0]?.get('memory_of') === 'alpha' && list[0]?.get('memory') === 'true' && !writes.length, '열기만 하면 개인 기억 제목만 조회');
  click(root, '고정'); await wait();
  const first = writes[0];
  check(first?.agent === 'alpha' && first?.name === name && first?.pinned && first?.expected_version === 2, '현재 판 확인 후 고정');
  check(root.textContent.includes('고정 해제') && list.length === 2, '고정 뒤 저장된 상태 읽기');
  const row = root.querySelector('.ag-memory-row');
  const title = row.querySelector('strong');
  const search = root.querySelector('input[type=search]');
  check(title.clientWidth > row.clientWidth / 2 && title.scrollHeight <= title.clientHeight + 1,
    '좁은 화면에서 동작 단추 때문에 기억 제목이 잘리지 않음');
  check(Math.abs(search.getBoundingClientRect().top - search.nextElementSibling.getBoundingClientRect().top) < 3,
    '기억 검색 입력과 단추는 한 줄에 표시');
  stale = true;
  click(root, '고정 해제'); await wait();
  check(writes[1]?.expected_version === 3 && !writes[1].pinned && root.textContent.includes('고정 해제') &&
    root.textContent.includes('바뀌었') && !root.textContent.includes('내부 내용'), '고정 해제 경합에서 기록 보존');
  click(root, '수정 이력'); await wait();
  check(root.textContent.includes('<b>이전 내용</b>') && !root.querySelector('.ag-memory-text b'), '이력의 원문은 실행하지 않고 표시');
  broken = true; click(root, '이전 판 더 보기'); await wait(); broken = false;
  check(root.textContent.includes('이전 내용') && [...root.querySelectorAll('button')].some(b => b.textContent === '이전 판 더 보기' && !b.disabled), '이어 읽기에 실패해도 읽은 판과 단추를 남김');
  click(root, '이전 판 더 보기'); await wait();
  check(history.join() === ',2,2' && root.textContent.includes('이전 내용') && root.textContent.includes('처음 내용') &&
    [...root.querySelectorAll('button')].filter(b => b.textContent === '이전 판 더 보기').every(b => b.hidden), '25판이 넘는 수정 이력을 이어서 읽고 끝나면 단추를 숨김');
  const input = root.querySelector('input[aria-label="기억 검색"]');
  input.value = '키워드';
  click(root, '검색'); await wait();
  check(list.at(-1).get('q') === '키워드' && !root.textContent.includes('이전 내용'), '검색 시 이전에 연 기억을 지우고 첫 쪽부터 다시 조회');
  const show = async title => {
    root.replaceChildren(...[UI.memoryProgress('alpha')].flat());
    const tile = [...root.children].find(t => t.textContent.includes(title));
    if (!tile) throw new Error('화면에 없습니다. ' + title);
    click(tile, '열기'); await wait();
    return tile;
  };
  const count = asked.length + work.length;
  let review = await show('리더 검토 현황');
  check(root.textContent.includes('개선') && root.textContent.includes('2') && !root.textContent.includes('숨긴 내용'), '책임자·관리자에게 검토 집계 표시');
  check(count === 0 && asked.length === 1 && !work.length, '연 판의 내용만 조회');

  // 의견 · 답변 · 재확인 · 근거 실행
  const cards = () => [...review.querySelectorAll('.ag-note')], first12 = cards()[0].textContent;
  check(first12.includes('마감 확인 12') && first12.includes('관찰: <b>원문</b>을') && first12.includes('제안: 원문을 먼저 연다') && first12.includes('다음에 확인할 것: 다음 마감 업무')
    && !review.querySelector('.ag-note b'), '의견의 관찰·제안·확인할 것을 원문 그대로 표시');
  check(first12.includes('답변: 보류') && first12.includes('다음 업무에서 확인합니다') && first12.includes('재확인: 개선') && first12.includes('원문을 열었다')
    && cards()[1].textContent.includes('답변: 아직 없습니다.') && !cards()[1].textContent.includes('재확인'), '담당의 답변과 리더의 재확인 표시');
  check(first12.includes('근거 실행: 아침 점검 · 완료') && first12.includes('재확인한 실행: 실패'), '근거가 된 실행의 업무와 결과 표시');
  check(!review.textContent.includes('표시하지 않습니다'), '더 볼 의견이 있으면 빠진 수를 말하지 않음');
  click(review, '더 보기'); await wait();
  check(asked.at(-1).get('before_id') === '9' && cards().length === 3, '의견을 이어서 조회');
  check(review.textContent.includes('근거 자료를 볼 권한이 없는 의견 2건은 표시하지 않습니다.') && [...review.querySelectorAll('button')].find(b => b.textContent === '더 보기').hidden, '볼 수 없는 의견의 수와 까닭 표시');
  check(review.scrollWidth <= review.clientWidth + 1 && root.scrollWidth <= root.clientWidth + 1, '좁은 화면에서 의견과 점검 양식이 넘치지 않음');
  click(cards()[0], '근거 실행 열기'); await wait();
  check(opened[0] === 'r7', '책임자는 근거 실행의 이력을 연다');
  document.querySelector('[role="dialog"] [aria-label="닫기"]')?.click();

  // 리더 점검
  const begin = () => [...review.querySelectorAll('button')].find(b => b.textContent === '점검 시작');
  const purpose = () => review.querySelector('[aria-label="점검 목적"]'), type = text => { purpose().value = text; purpose().dispatchEvent(new Event('input', { bubbles: true })); };
  check(begin().disabled, '목적을 적기 전에는 시작하지 않음');
  type('   '); check(begin().disabled, '빈 목적으로 시작하지 않음');
  type(' 같은 실수가 되풀이되는지 '); review.querySelector('[aria-label="점검 대상"]').value = 'beta';
  begin().click(); begin().click(); await wait();
  check(started.length === 1 && JSON.stringify(started[0]) === JSON.stringify({ agent: 'alpha', target: 'beta', purpose: '같은 실수가 되풀이되는지' }), '대상과 목적을 한 번만 보냄');
  check(review.textContent.includes('리브의 점검을 시작했습니다.') && begin().disabled && purpose().value === '', '시작한 뒤 알림과 빈 양식');
  click(review, '실행 보기'); await wait();
  check(opened.at(-1) === 'r21', '시작한 점검의 실행을 연다');
  document.querySelector('[role="dialog"] [aria-label="닫기"]')?.click();
  refuse = [409, '실행 계정을 정해 주세요.'];
  type('다시 확인'); begin().click(); await wait();
  check(review.textContent.includes('점검을 시작하지 못했습니다.') && review.textContent.includes('실행 계정을 정해 주세요.') && purpose().value === '다시 확인' && !begin().disabled, '실패하면 까닭을 알리고 적은 목적을 남김');
  refuse = [403, '내부 내용']; begin().click(); await wait();
  check(review.textContent.includes('점검을 시작할 권한이 없습니다.') && !review.textContent.includes('내부 내용'), '권한이 없으면 짧게 알림');
  runsOpen = false;
  for (const [why, text] of [['no_leader', '활동 중인 리더가 없습니다.'], ['not_target', '리더의 검토 대상이 아닙니다.'], ['not_sponsor', '리더의 책임자나 관리자가 시작합니다.'], ['not_requester', '리더가 내 요청을 받지 않습니다.']]) {
    start = { ...start, why };
    review = await show('리더 검토 현황');
    check(review.textContent.includes(text) && !begin() && cards().length === 2, '시작할 수 없는 까닭 표시 ' + why);
  }
  check(cards()[0].textContent.includes('근거 실행: 아침 점검 · 완료') && !review.querySelector('[aria-label="근거 실행 열기"]'), '실행 이력을 볼 수 없는 관리자에게는 열기 단추가 없음');

  // 업무 기억
  const kept = await show('업무 기억'), rows = () => [...kept.querySelectorAll('.ag-memory-row')], at = title => rows().find(r => r.textContent.includes(title));
  check(rows().length === 4 && !work.at(-1).get('name') && work.at(-1).get('offset') === '0' && !kept.textContent.includes('본문'), '열면 제목만 조회');
  check(at('보고 순서').textContent.includes('업무 지침 · 고정됨') && at('마감 원칙').textContent.includes('업무 원칙 · 고정됨') && at('먼저 보는 것').textContent.includes('판단 기준')
    && !at('업무에서 배운 것').querySelector('small'), '옮겨 온 글의 종류와 고정 상태 표시');
  const has = (row, text) => [...row.querySelectorAll('button')].some(b => b.textContent === text);
  check(has(at('업무에서 배운 것'), '고정') && has(at('마감 원칙'), '고정 해제') && has(at('먼저 보는 것'), '고정') && !has(at('보고 순서'), '고정 해제'), '서버가 허용한 기억에만 고정 단추 표시');
  click(at('보고 순서'), '읽기'); await wait();
  check(work.at(-1).get('name') === 'memory:w/2' && kept.textContent.includes('<i>본문</i> 보고 순서') && !kept.querySelector('i'), '본문을 원문 그대로 표시');
  stale = false; writes.length = 0;
  click(at('마감 원칙'), '고정 해제'); await wait();
  check(JSON.stringify(writes) === JSON.stringify([{ agent: 'alpha', name: 'memory:w/3', expected_version: 2, pinned: false }]) && work.at(-1).get('offset') === '0', '고정 해제를 보내고 목록을 다시 읽음');
  click(kept, '더 보기'); await wait();
  check(work.at(-1).get('offset') === '4', '기억 목록을 이어서 조회');
  kept.querySelector('input[type=search]').value = '마감'; click(kept, '검색'); await wait();
  check(work.at(-1).get('q') === '마감' && work.at(-1).get('offset') === '0' && root.scrollWidth <= root.clientWidth + 1, '업무 기억 검색과 좁은 화면');
  entries = [];
  kept.querySelector('input[type=search]').value = ''; click(kept, '검색'); await wait();
  check(kept.textContent.includes('아직 남긴 기억이 없습니다.'), '남긴 기억이 없는 상태');
}, styles);
