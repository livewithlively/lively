#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { checkScreen } from './product-ui-runtime.mjs';

const css = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const styles = css('../public/styles/01-base.css') + css('../apps/builtin/agent-record/ui/agents.css');

await checkScreen('에이전트의 질문과 답, 옛 기록, 웍스 공통 원칙', [
  "export { renderAgentsApp } from './apps/builtin/agent-record/ui/app.ts'",
  "export { state } from './web/core.ts'",
].join('\n'), async ({ wait, reply, click, check }) => {
  const me = (userId, ...scopes) => { UI.state.me = { userId, scopes, agent_record: true, product_apps: [{ id: 'agent-record', enabled: true, modules: {} }] }; };
  me('boss', 'admin');
  const writes = [];
  let questions = [], company = [], refuse = null;
  const agent = {
    agent: { key: 'alpha', name: '이음', stage: 'working', sponsor: 'sponsor' }, viewer_may_request: true,
    spec: { identity: { member_id: 'agent-alpha' }, instructions_md: '먼저 사실을 확인합니다.' },
    summary: { rights_widened: 2, beliefs_refuted_by_own_test: 7, overrides_absorbed: 8, overridden_by_human: 3, exploratory: 1, decisions: 9 },
    changes: [{ at: '2026-12-30', note: '설정을 고침', proposed_by: 'agent:alpha', reviewed_by: 'boss' }], beliefs: [], principles: [],
    feedback: [{ body_md: '질문: 마감은 언제인가요?\n답: 매주 금요일입니다.', author: 'boss', author_name: '김하늘', at: '2026-12-30T01:00:00Z', delivered: true },
      { body_md: '표를 먼저 보여 주세요.', author: 'boss', author_name: '김하늘', at: '2026-12-31T01:00:00Z', delivered: false }],
  };
  window.fetch = async (href, options) => {
    const p = new URL(href, location.href).pathname;
    if (options?.method === 'POST') {
      writes.push([p, JSON.parse(options.body)]);
      if (refuse) return reply({ error: '서버 안내' }, refuse);
      if (p.startsWith('/api/ui/record/questions/')) questions = questions.filter(q => p !== `/api/ui/record/questions/${q.id}/answer`);
      if (p.startsWith('/api/ui/record/principles/')) company = company.filter(x => p !== `/api/ui/record/principles/${x.id}/retire`);
      return reply({ ok: true });
    }
    if (p === '/api/ui/record/inbox') return reply({ to_judge: [], others: questions });
    if (p === '/api/ui/record/agents/alpha') return reply(agent);
    if (p === '/api/ui/record/agents') return reply({ agents: [], ...(company.length ? { company_principles: company } : {}) });
    return reply({});
  };
  const host = document.createElement('main');
  document.body.append(host);
  const screen = async (segs, query = '') => {
    history.replaceState(null, '', '#/' + ['agents', ...segs].join('/') + (query ? '?' + query : ''));
    await UI.renderAgentsApp(host, ['agents', ...segs], new URLSearchParams(query));
    await wait();
  };
  const tiles = () => [...host.querySelectorAll(':is(.ag-grid, .ag-set) > .ag-tile')];
  const tile = name => tiles().find(t => !t.hidden && t.querySelector('.ag-th h3')?.textContent === name);
  const names = node => [...node.querySelectorAll('button')].filter(b => !b.closest('[hidden]')).map(b => b.textContent.trim());
  const type = (node, value) => { node.value = value; node.dispatchEvent(new Event('input', { bubbles: true })); };
  const ask = document.querySelector.bind(document, '.ov-confirm');
  const said = () => document.getElementById('toasts')?.textContent ?? document.body.textContent;

  // 질문 카드
  const asked = [
    { kind: 'question', id: 41, title: '마감은 언제인가요?', since: '2026-12-31', agent: 'alpha', agent_name: '이음', detail: { question: { visibility: 'open' } } },
    { kind: 'question', id: 42, title: '예산은 얼마인가요?', since: '2026-12-31', agent: 'alpha', agent_name: '이음', detail: { question: { visibility: 'members' } } },
    { kind: 'question', id: 43, title: '누가 맡나요?', since: '2026-12-31', detail: { question: { visibility: 'open', asked_by: 'boss' } } },
  ];
  questions = [...asked];
  await screen(['inbox']);
  const card = title => [...host.querySelectorAll('.ag-judge')].find(c => c.querySelector('h3')?.textContent === title);
  const first = card(asked[0].title), secret = card(asked[1].title), person = card(asked[2].title);
  check([first, secret, person].every(c => c.querySelectorAll('textarea').length === 1 && !c.querySelector('[role=radiogroup]') && names(c).join() === '답하기,질문 닫기'), '질문마다 답 한 칸과 답하기, 질문 닫기만 둠');
  check(!/모르겠어요|확실해요|추측/.test(host.textContent), '확신 정도와 «모른다» 갈래가 없음');
  check(first.textContent.includes('답은 이 에이전트의 다음 실행에 전달돼요.') && !person.textContent.includes('다음 실행'), '에이전트가 물은 질문에만 답이 전달되는 때를 알림');
  check(secret.textContent.includes('책임자와 물음을 받은 사람만') && !first.textContent.includes('책임자와'), '볼 사람을 정한 질문은 누가 보는지 알림');
  click(first, '답하기'); await wait();
  check(!writes.length && document.activeElement === first.querySelector('textarea'), '빈 답은 보내지 않고 답 칸으로 돌아감');
  type(first.querySelector('textarea'), ' 매주 금요일입니다. '); click(first, '답하기'); await wait();
  check(JSON.stringify(writes) === JSON.stringify([['/api/ui/record/questions/41/answer', { answer: '매주 금요일입니다.' }]]) && !card(asked[0].title), '답만 보내고 답한 질문은 목록에서 빠짐');
  click(card(asked[1].title), '질문 닫기'); await wait();
  check(writes.length === 1 && ask()?.textContent.includes('답은 전달되지 않아요.'), '닫기 전에 답이 전달되지 않음을 확인');
  click(ask(), '취소'); await wait(250);
  check(writes.length === 1 && card(asked[1].title), '취소하면 질문이 그대로 남음');
  click(card(asked[1].title), '질문 닫기'); await wait(); click(ask(), '질문 닫기'); await wait(250);
  check(JSON.stringify(writes[1]) === JSON.stringify(['/api/ui/record/questions/42/answer', { close: '답하지 않고 닫음' }]) && !card(asked[1].title), '답 없이 닫기');
  type(card(asked[2].title).querySelector('textarea'), '이미 정했어요'); click(card(asked[2].title), '질문 닫기'); await wait();
  check(ask().textContent.includes('적은 글은 닫는 이유로 남아요.'), '적은 글이 어디에 남는지 알림');
  click(ask(), '질문 닫기'); await wait(250);
  check(JSON.stringify(writes[2][1]) === JSON.stringify({ close: '이미 정했어요' }), '적은 글을 닫는 이유로 보냄');
  writes.length = 0;

  // 기억과 성장
  await screen(['alpha'], 'tab=growth');
  const order = tiles().map(t => t.querySelector('.ag-th h3')?.textContent ?? '수치');
  check(order.at(-1) === '수치' && order.indexOf('받은 피드백') > order.indexOf('리더 검토 현황') && order.indexOf('달라진 것') > order.indexOf('받은 피드백') && order[0].includes('기억'), '기억, 리더 의견과 피드백, 변경 이력 순서: ' + order.join(' | '));
  check(!tile('옛 기록') && !tile('믿음') && !host.textContent.includes('믿음'), '옛 믿음과 원칙이 없으면 칸과 수치도 없음');
  const back = tile('받은 피드백').querySelectorAll('.ag-memory-text');
  check(back.length === 2 && back[0].textContent === agent.feedback[0].body_md && back[0].getClientRects().length > 0 && getComputedStyle(back[0]).whiteSpace.startsWith('pre')
    && tile('받은 피드백').textContent.includes('전달됨') && tile('받은 피드백').textContent.includes('다음 실행에 전해요'), '질문과 답을 줄을 나눠 전부 보이고 전달 여부를 알림');
  check(tile('달라진 것').textContent.includes('이음 제안') && !tile('달라진 것').textContent.includes('alpha'), '변경 이력은 담당의 이름으로 적음');
  agent.beliefs = [{ id: 7, question: '언제 여는 것이 좋은가', visibility: 'open', current: { state: 'claim', claim: '오전이 낫다', confidence: 0.7, support_n: 2, refute_n: 0, since: '2026-11-01' }, history: [], evidence: [], used_by: [] }];
  agent.principles = [{ id: 3, statement: '먼저 묻는다', status: 'active', held: true, company: true, cases: [] },
    { id: 4, statement: '표를 먼저 만든다', status: 'active', held: false, cases: [{ id: 1 }, { id: 2 }] }, { id: 5, statement: '매일 보고한다', status: 'retired', until: '2026-12-02', rationale_md: '자동 보고로 대신한다', cases: [] }];
  await screen(['alpha'], 'tab=growth');
  const old = () => tile('옛 기록');
  check(tiles().at(-1) === old() && !/오전이 낫다|먼저 묻는다/.test(host.textContent), '옛 기록은 맨 아래에 접혀 있음');
  click(old(), '열기'); await wait();
  check(old().textContent.includes('오전이 낫다') && old().textContent.includes('먼저 묻는다') && old().textContent.includes('웍스 공통') && old().textContent.includes('고정 해제 · 결정 2건에서 나옴')
    && old().textContent.includes('12.02에 내림 · 자동 보고로 대신한다'), '믿음과 원칙을 상태와 함께 읽음');
  check(!old().querySelector('input,textarea,select') && names(old()).length === 2, '고치는 칸이나 단추가 없음');
  old().querySelector('button.ag-li').click();
  const at = () => location.hash.split('?')[1];
  check(at() === 'tab=growth&old=1&b=7', '믿음의 자리를 주소로 연다');
  await screen(['alpha'], at());
  check(host.querySelector('.ag-drawer')?.textContent.includes('언제 여는 것이 좋은가'), '옛 믿음의 근거와 앞 판을 읽음');
  click(host.querySelector('.ag-drawer'), '닫기');
  check(at() === 'tab=growth&old=1', '닫으면 옛 기록으로 돌아감');
  await screen(['alpha'], at());
  check(!host.querySelector('.ag-drawer') && old().textContent.includes('오전이 낫다'), '돌아오면 옛 기록이 펼쳐져 있음');

  // 업무 지침: 고정을 풀면 칸은 비지만 글은 업무 기억에 있다
  await screen(['alpha'], 'tab=settings');
  check(tile('업무 지침').querySelector('textarea').value === agent.spec.instructions_md && !tile('업무 지침').querySelector('a') && !tile('업무 기억'), '설정의 칸은 고정한 업무 지침');
  agent.spec = { ...agent.spec, instructions_md: null, instructions_unpinned: true };
  await screen(['alpha'], 'tab=settings');
  check(tile('업무 지침').textContent.includes('고정을 푼 업무 지침이 있어요.') && tile('업무 지침').querySelector('a').getAttribute('href') === '#/agents/alpha?tab=growth', '고정을 푼 지침이 있는 곳을 알림');
  me('other');
  await screen(['alpha'], 'tab=settings');
  check(!tile('업무 지침').querySelector('a'), '업무 기억을 볼 수 없는 사람에게는 가리키지 않음');

  // 웍스 공통 원칙
  me('boss', 'admin');
  await screen([], 'tab=defaults');
  check(!tile('웍스 공통 원칙'), '남은 원칙이 없으면 칸도 없음');
  company = [{ id: 3, statement: '고객에게 보내는 글은 두 사람이 본다', rationale_md: '되돌릴 수 없다' }, { id: 6, statement: '숫자는 원본에서 옮긴다', rationale_md: null }];
  await screen([], 'tab=defaults');
  const shared = () => tile('웍스 공통 원칙'), rows = () => [...shared().querySelectorAll('.ag-list > div')];
  check(rows().length === 2 && rows()[0].textContent.includes('고객에게 보내는 글은 두 사람이 본다') && rows()[0].textContent.includes('되돌릴 수 없다') && rows().every(r => names(r).join() === '내리기'), '남은 원칙마다 내리기 하나');
  click(rows()[0], '내리기');
  const why = rows()[0].querySelector('input'), go = () => [...rows()[0].querySelectorAll('button')].find(b => b.textContent === '원칙 내리기');
  check(document.activeElement === why && go().disabled && rows()[0].textContent.includes('다음 실행부터 모든 에이전트에게 공통으로 싣지 않습니다.') && !writes.length, '이유를 적기 전에는 내리지 못함');
  type(why, '   '); check(go().disabled, '빈 이유로 내리지 않음');
  click(rows()[0], '취소');
  check(!writes.length && why.closest('[hidden]') && names(rows()[0]).join() === '내리기', '취소하면 처음으로 돌아감');
  click(rows()[0], '내리기'); type(why, ' 도구가 확인한다 '); refuse = 403; go().click(); await wait();
  check(rows()[0].textContent.includes('원칙을 내릴 권한이 없습니다.') && why.value === ' 도구가 확인한다 ' && !go().disabled, '실패하면 까닭을 보이고 적은 글을 남김');
  refuse = null; go().click(); go().click(); await wait();
  check(writes.length === 2 && JSON.stringify(writes[1]) === JSON.stringify(['/api/ui/record/principles/3/retire', { note: '도구가 확인한다' }]) && rows().length === 1 && said().includes('웍스 공통 원칙을 내렸습니다.'), '한 번만 내리고 남은 원칙만 보임');
  refuse = 409; click(rows()[0], '내리기'); type(rows()[0].querySelector('input'), '중복'); company = []; [...rows()[0].querySelectorAll('button')].find(b => b.textContent === '원칙 내리기').click(); await wait();
  check(!shared() && said().includes('이미 내린 원칙입니다.'), '다른 사람이 먼저 내렸으면 알리고 목록을 새로 읽음');
  company = [{ id: 9, statement: '숨긴 원칙', rationale_md: null }]; refuse = null;
  me('sponsor');
  await screen([], 'tab=defaults');
  check(!host.textContent.includes('숨긴 원칙') && !shared(), '관리자가 아니면 보이지 않음');
  host.remove();
}, styles);
