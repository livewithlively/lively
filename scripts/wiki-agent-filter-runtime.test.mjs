#!/usr/bin/env node
// 컴퍼니 브레인 지식 목록의 담당 거르개(#6933). 실제 화면을 크롬에서 돌리고 서버 응답만 정한다.
//  A 고를 수 있는 담당은 서버가 준 이름뿐이다 · B 고른 담당의 기억만, 볼 수 있는 갈래만 부른다 · C 기억에는 고치거나 옮기는 단추가 없다
//  D 찾기 · 이어 받기 · 권한이 없어진 때 · E 거르기를 풀거나 분류로 가면 종전 목록 · F 에이전트 앱이 꺼졌으면 종전과 같다
import { readFileSync } from 'node:fs';
import { checkScreen } from './product-ui-runtime.mjs';

const css = path => readFileSync(new URL('../public/styles/' + path, import.meta.url), 'utf8');
await checkScreen('지식 목록의 담당 거르개', [
  "export { mountWiki } from './apps/builtin/company-brain/ui/wiki-main.ts'",
  "export { state } from './web/core.ts'",
].join('\n'), async ({ wait, reply, check, click }) => {
  UI.state.me = { userId: 'demo', scopes: ['memory'], agent_record: true };
  const calls = [];
  const mem = (n, title, more = {}) => ({ name: 'memory:' + n, title, version: 2, memory: true, updated_at: '2026-12-30T01:00:00Z', origin: 'memory', pinned: false, ...more });
  const docs = [{ name: 'doc-1', title: '배포 순서', type: 'how-to', category_key: 'ops', category_name: '운영', updated_by: 'demo', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z' }];
  let talk = [mem('t1', '회의록은 결론부터')], more = false, status = 200;
  let work = [mem('w1', '마감 공지는 원문에서 확인', { pinned: true }), mem('w2', '업무 순서', { origin: 'instruction', pinned: true }), mem('w3', '먼저 보는 것', { origin: 'belief' })];
  let usable = [{ key: 'liv', name: '리브', default: true }, { key: 'alpha', name: '이음' }], managed = [{ key: 'alpha', name: '이음', stage: 'working' }, { key: 'gone', name: '라온', stage: 'retired' }];
  window.fetch = async (href) => {
    const u = new URL(href, location.href), q = u.searchParams, p = u.pathname;
    calls.push(p + u.search);
    if (p === '/api/ui/session-agents') return reply({ agents: usable });
    if (p === '/api/ui/record/memory/work') {
      if (!q.get('agent')) return reply({ agents: managed });
      if (status !== 200) return reply({ error: '내부 내용' }, status);
      if (q.get('name')) return reply({ agent: q.get('agent'), entries: work.filter(d => d.name === q.get('name')).map(d => ({ ...d, body_md: '원문의 **날짜**를 먼저 본다.\n\n<b id="bad">굵게</b>' })), total: 1, has_more: false });
      return reply({ agent: q.get('agent'), entries: work.slice(Number(q.get('offset'))), total: more ? 5 : work.length, has_more: more });
    }
    if (p === '/api/ui/knowledge' && q.get('memory_of')) return reply({ entries: talk.slice(Number(q.get('offset'))), total: talk.length, has_more: false });
    if (p.startsWith('/api/ui/knowledge/')) return reply({ knowledge: { ...talk[0], name: decodeURIComponent(p.slice(18)), body_md: '결론을 먼저 적는다.' } });
    if (p === '/api/ui/knowledge') return reply({ entries: docs, total: 1, has_more: false });
    if (p === '/api/ui/categories') return reply({ categories: [{ id: 3, key: 'ops', name: '운영' }] });
    if (p === '/api/ui/review-queue/summary') return reply({ total: 0 });
    throw new Error('예상 밖 요청 ' + href);
  };
  const box = document.createElement('div'), host = document.createElement('main');
  box.append(host); document.body.append(box);
  let route = '#/knowledge', ask;
  UI.mountWiki(host, () => route, f => { ask = f; return () => {}; });
  const again = async () => { ask(true); await wait(); };
  const tool = name => [...host.querySelectorAll('.v2-sa-tools button')].find(b => b.textContent.trim() === name || b.getAttribute('aria-label') === name);
  const menu = async () => { tool('담당').click(); await wait(); return document.querySelector('.pn-ctx'); };
  const pick = async name => { const m = await menu(); calls.length = 0; click(m, name); await wait(); };
  const rows = () => [...host.querySelectorAll('.v2-wk-row')], at = title => rows().find(r => r.textContent.includes(title));
  const peek = () => host.querySelector('.v2-sa-peek');
  await wait();

  check(rows().length === 1 && at('배포 순서') && tool('날짜') && tool('필터'), '처음에는 종전 문서 목록');
  const names = [...(await menu()).querySelectorAll('button')].map(b => b.textContent.trim());
  check(JSON.stringify(names) === JSON.stringify(['모든 문서', '리브', '이음', '라온']), '서버가 준 담당만 한 번씩 고른다 ' + names);
  click(document.querySelector('.pn-ctx'), '모든 문서'); await wait();

  await pick('이음');
  const asked = () => calls.filter(c => c.includes('memory')).map(c => c.split('&offset')[0]);
  check(calls.length === 2 && calls.some(c => c.startsWith('/api/ui/knowledge?') && c.includes('memory_of=alpha') && c.includes('memory=true')) && calls.some(c => c.startsWith('/api/ui/record/memory/work?agent=alpha&')), '고른 담당의 기억만 부른다 ' + calls);
  check(rows().length === 4 && !at('배포 순서') && host.textContent.includes('이음의 기억') && host.textContent.includes('4개') && !host.querySelector('.v2-sa-now'), '문서와 새 지식 카드 없이 기억만 보인다');
  const heads = [...host.querySelectorAll('.v2-sa-gh .l')].map(b => b.textContent);
  check(heads.length === 2 && heads[0].includes('나와 대화하며 남긴 기억') && heads[0].includes('1') && heads[1].includes('업무 기억') && heads[1].includes('3'), '대화와 업무의 기억을 나누어 보인다 ' + heads);
  check(at('업무 순서').textContent.includes('업무 지침') && at('업무 순서').textContent.includes('고정됨') && at('먼저 보는 것').textContent.includes('판단 기준') && at('회의록은').textContent.includes('기억') && !at('회의록은').textContent.includes('고정됨'), '종류와 고정 상태를 보인다');
  check(!tool('날짜') && !tool('필터') && !rows().some(r => r.querySelector('a, button')), '기억에 맞지 않는 묶기와 문서 단추를 쓰지 않는다');

  calls.length = 0; at('마감 공지는').click(); await wait();
  check(calls.length === 1 && calls[0] === '/api/ui/record/memory/work?agent=alpha&name=memory%3Aw1' && peek().textContent.includes('날짜') && peek().querySelector('strong') && !peek().querySelector('#bad'), '업무 기억의 본문을 덧창에서 읽는다');
  const links = [...peek().querySelectorAll('a')].map(a => a.getAttribute('href'));
  check(peek().textContent.includes('이음 › 업무 기억') && JSON.stringify(links) === JSON.stringify(['#/agents/alpha?tab=growth']) && !peek().textContent.includes('우측 사이드바에 고정') && !peek().textContent.includes('편집'), '고치거나 옮기는 대신 에이전트 화면으로 잇는다 ' + links);
  calls.length = 0; at('회의록은').click(); await wait();
  check(calls[0] === '/api/ui/knowledge/memory%3At1?memory_of=alpha' && peek().textContent.includes('결론을 먼저 적는다.'), '대화하며 남긴 기억은 본인 기억의 주소로 읽는다 ' + calls);

  await pick('리브');
  check(asked().length === 1 && asked()[0].includes('memory_of=liv') && !peek() && rows().length === 1, '책임자가 아닌 담당은 업무 기억을 부르지 않는다');
  await pick('라온');
  check(asked().length === 1 && asked()[0].includes('agent=gone') && rows().length === 3, '대화할 수 없는 담당은 업무 기억만 부른다');

  await pick('이음');
  more = true; await again(); calls.length = 0;
  click(host, '2개 더 불러오기'); await wait();
  check(calls.some(c => c.includes('memory_of=alpha') && c.includes('offset=1')) && calls.some(c => c.includes('agent=alpha') && c.includes('offset=3')), '갈래마다 받은 다음부터 이어 받는다 ' + calls);
  more = false; tool('찾기').click(); await wait(); calls.length = 0;
  const field = host.querySelector('[data-pick="q"]'); field.value = '마감'; field.dispatchEvent(new Event('input', { bubbles: true })); await wait(450);
  check(calls.length === 2 && calls.every(c => c.includes('q=' + encodeURIComponent('마감'))), '찾는 말을 두 갈래에 모두 보낸다 ' + calls);
  talk = []; work = []; await again();
  check(host.textContent.includes('이 조건에 맞는 기억이 없습니다.'), '찾은 기억이 없음을 알린다');
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const esc = host.querySelector('[data-pick="q"]'); esc?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await again();
  check(host.textContent.includes('이 담당이 남긴 기억 가운데 볼 수 있는 것이 없습니다.'), '볼 수 있는 기억이 없음을 알린다');
  talk = [mem('t1', '회의록은 결론부터')]; status = 403; await again();
  check(rows().length === 1 && !host.textContent.includes('불러오지 못했습니다') && !host.textContent.includes('내부 내용'), '업무 기억의 권한이 없어지면 그 갈래만 비운다');
  status = 500; await again();
  check(host.textContent.includes('다시 불러오기'), '서버 오류는 다시 받을 수 있다');
  status = 200; work = [mem('w1', '마감 공지는 원문에서 확인')]; await again();
  host.style.width = '360px';
  check(rows().length === 2 && host.scrollWidth <= host.clientWidth + 1, '좁은 화면에서 옆으로 넘치지 않는다');
  host.style.width = '';

  at('마감 공지는').click(); await wait();
  usable = usable.slice(0, 1); managed = []; await again();
  check(!peek() && at('배포 순서') && !host.textContent.includes('이음'), '볼 수 없게 된 담당은 거르기와 이름을 함께 거둔다');
  await pick('리브');
  [...host.querySelectorAll('.v2-sa-chip')].find(b => b.textContent.includes('담당 리브')).click(); await wait();
  check(at('배포 순서') && tool('날짜') && tool('필터') && host.textContent.includes('전체 문서'), '거르기를 풀면 종전 목록으로 돌아간다');
  await pick('리브');
  route = '#/knowledge?category=3'; calls.length = 0; await again();
  check(calls.some(c => c.startsWith('/api/ui/knowledge?') && c.includes('category=3')) && !calls.some(c => c.includes('memory_of')) && !tool('담당') && at('배포 순서'), '분류로 가면 그 분류의 문서를 보인다');
  route = '#/knowledge'; await again();
  check(tool('담당') && !tool('담당').classList.contains('on') && at('배포 순서'), '전체 문서로 돌아와도 거르기는 풀려 있다');

  UI.state.me.agent_record = false; calls.length = 0; await again();
  check(!tool('담당') && !calls.some(c => c.includes('session-agents') || c.includes('/record/')) && at('배포 순서'), '에이전트 앱이 꺼지면 묻지도 보이지도 않는다');
}, ['01-base.css', '03-components.css', '40-v2.css', '47-v2-rail.css'].map(css).join('\n'));
