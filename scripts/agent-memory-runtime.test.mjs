#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { checkScreen } from './product-ui-runtime.mjs';

const styles = readFileSync(new URL('../apps/builtin/agent-record/ui/agents.css', import.meta.url), 'utf8');

await checkScreen('개인 기억·고정·검토 이력', "export * from './apps/builtin/agent-record/ui/memory.ts'", async ({ wait, reply, check, click }) => {
  const list = [], writes = [];
  let pinned = false, version = 2, stale = false;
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
      return reply({ name, versions: [{ version: 1, title: '이전 표현', body_md: '<b>이전 내용</b>', pinned: false, updated_at: '2026-12-23' }] });
    }
    if (url.pathname === '/api/ui/record/memory/progress') {
      check(q.get('agent') === 'alpha', '검토 상태는 에이전트별 집계');
      return reply({ feedback: 5, answered: 4, verified: 3, improved: 2, pending: 1, privateBody: '숨긴 내용' });
    }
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
  const input = root.querySelector('input[aria-label="기억 검색"]');
  input.value = '키워드';
  click(root, '검색'); await wait();
  check(list.at(-1).get('q') === '키워드' && !root.textContent.includes('이전 내용'), '검색 시 이전에 연 기억을 지우고 첫 쪽부터 다시 조회');
  root.replaceChildren(UI.memoryProgress('alpha'));
  click(root, '열기'); await wait();
  check(root.textContent.includes('개선') && root.textContent.includes('2') && !root.textContent.includes('숨긴 내용'), '책임자·관리자에게 검토 집계만 표시');
}, styles);
