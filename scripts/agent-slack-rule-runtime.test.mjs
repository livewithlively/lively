// 업무와 호출 화면에서 배정된 슬랙 호출을 고친다(#6933) — 바꾼 항목만 보내고, 허용된 범위 밖은 고를 수 없으며, 시험은 저장하지 않는다.
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('배정된 슬랙 호출 편집', "export { workList } from './apps/builtin/agent-record/ui/work-list.ts'", async ({ wait, reply, click, check }) => {
  const root = document.createElement('main'); document.body.append(root);
  const posts = [], base = '/api/ui/record/agents/first';
  let judge = 'apply', saved = 0;
  const slack = { on: 'mention', from_bot: false, places: ['C0AAAAAA1', 'C0AAAAAA2'], text_has: '정리', top_level: false, external: false };
  const rule = { key: 'slack:team:1', revision: 7, locked: false, stopped_by: null, reason: null, editable: true,
    allowed: { places: ['C0AAAAAA1', 'C0AAAAAA2'], text_has: '정리', top_level: false, external: false, daily_limit: 300 },
    spec: { kind: 'slack', bridge: 'team', duty: 'digest', enabled: true, daily_limit: 20, exceptions: ['2027-01-01'], description: '급한 문의', slack } };
  const gone = { ...rule, key: 'slack:team:2', editable: false, reason: '은퇴할 때 중지했습니다.', spec: { ...rule.spec, duty: null, enabled: false, daily_limit: undefined, exceptions: undefined, description: undefined, slack: { ...slack, on: 'dm', places: null, text_has: null } } };
  const link = (key, label, on) => ({ kind: 'slack', key, label, on, enabled: on, editable: true, match: { on: 'mention' }, reason: on ? null : '은퇴할 때 중지했습니다.' });
  window.fetch = async (href, opts) => {
    const url = new URL(href, location.href), path = url.pathname;
    if (path === base + '/triggers') return reply({ agent: 'first', editable: true, apply_allowed: true, triggers: [], sources: [], connection_revision: 'c', slack: [{ ...rule, revision: 7 + saved }, gone],
      connections: [{ ...link('slack:team:1', 'team · 1 · digest', true), duty: 'digest' }, link('slack:team:2', 'team · 2 · 개인 대화', false), link('slack:other:9', '권한이 없는 연결', true)] });
    if (path === base + '/duties') return reply({ agent: 'first', editable: true, apply_allowed: true, revision: 'd', duties: [{ key: 'digest', title: '하루 정리', cron: '', enabled: true }] });
    if (path === '/api/ui/org/bridge/places') return reply({ places: [{ id: 'C0AAAAAA1', name: '공지' }, { id: 'C0AAAAAA3', name: '허용하지 않은 채널' }] });
    const body = JSON.parse(opts.body); posts.push([path, body]);
    if (path === base + '/trigger/preview') return reply({ decision: body.sample ? 'unchanged' : judge, reason: judge === 'review' ? '사람이 정한 범위보다 넓힙니다.' : null, revision: rule.revision,
      ...(body.sample ? { simulation: { matched: true, would_execute: false, daily_remaining: 0, reasons: ['호출 규칙의 하루 실행 한도에 도달했습니다.'] } } : {}) });
    if (path === base + '/trigger') { saved++; return reply({ decision: body.apply ? 'apply' : 'review', status: body.apply ? 'applied' : 'proposed', change_request_id: 40 + saved, revision: rule.revision + saved }); }
    throw new Error(path);
  };
  const by = name => root.querySelector('[aria-label="' + name + '"]'), find = text => [...root.querySelectorAll('button')].find(b => b.textContent === text);
  const set = (name, value) => { const x = by(name); if (x.type === 'checkbox') x.checked = value; else x.value = value; for (const e of ['input', 'change']) x.dispatchEvent(new Event(e, { bubbles: true })); };
  const row = text => [...root.querySelectorAll('.ag-li')].find(r => r.querySelector('strong')?.textContent === text);
  root.replaceChildren(...UI.workList('first', {})); await wait();
  const first = row('슬랙 멘션'), text = first?.textContent ?? '';
  check(text.includes('하루 정리') && text.includes('채널 2개') && text.includes('하루 20회까지') && text.includes('제외일 1일') && text.includes('급한 문의'), '앱 호출과 같은 목록에 조건과 상한을 표시');
  check(row('하루 정리')?.textContent.includes('슬랙 멘션'), '업무 줄에도 부르는 방법을 이름으로 표시');
  check(!/team|slack:|C0AAAAAA/.test(text) && row('권한이 없는 연결') && !row('team · 1 · digest'), '내부 번호 없이 한 번만 표시하고 다른 연결은 그대로 유지');
  check(row('슬랙 다이렉트 메시지')?.textContent.includes('은퇴할 때 중지했습니다.') && !row('슬랙 다이렉트 메시지').querySelector('button'), '고칠 수 없는 호출은 까닭만 표시');

  click(first, '수정'); await wait();
  check(by('하루 상한').value === '20' && by('하루 상한').max === '300' && find('저장').disabled && !by('외부 사람의 요청 받기'), '지금 값과 허용 상한으로 시작하고 허용하지 않은 외부 요청은 고를 수 없음');
  set('하루 상한', '5'); set('슬랙 호출 변경 이유', '요청이 줄었다'); click(root, '저장'); await wait();
  check(posts.at(-1)[0] === base + '/trigger' && JSON.stringify(posts.at(-1)[1].patch) === '{"daily_limit":5}' && posts.at(-1)[1].revision === 7 && posts.at(-1)[1].trigger === 'slack:team:1' && posts.at(-1)[1].apply === true && posts.at(-1)[1].op_key, '바꾼 항목만 최신 판과 함께 저장');
  set('슬랙 호출 변경 이유', '되돌린다'); click(root, '되돌리기'); await wait();
  check(posts.at(-1)[1].undo === 41 && posts.at(-1)[1].patch === undefined && posts.at(-1)[1].revision === 8, '방금 저장한 변경을 되돌림');

  click(root, '채널 고르기 (2개)'); await wait();
  check(by('#공지') && !by('#허용하지 않은 채널') && by('이름을 볼 수 없는 채널 2') && !/C0AAAAAA/.test(root.textContent), '허용된 채널만 이름으로 고르고 식별자는 글로 보이지 않음');
  set('#공지', false); set('슬랙 호출 변경 이유', '한 채널만 받는다'); click(root, '저장'); await wait();
  check(JSON.stringify(posts.at(-1)[1].patch) === '{"slack":{"places":["C0AAAAAA2"]}}', '고른 채널만 저장', posts.at(-1)[1].patch);
  click(root, '채널 고르기 (2개)'); await wait(); for (const box of root.querySelectorAll('.ag-tools input[type=checkbox]')) if (box.checked && !box.getAttribute('aria-label').includes('새 글')) { box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); }
  check(find('저장').disabled && root.textContent.includes('하나 이상 고르세요'), '허용된 채널을 모두 빼면 저장하지 않음');

  judge = 'review'; const tile = by('하루 상한').closest('section');
  click(tile, '닫기'); await wait(); click(document.body, '버리기'); await wait(); check(tile.hidden, '고친 것을 버리고 닫음');
  click(row('슬랙 멘션'), '수정'); await wait(); set('하루 상한', '40'); set('슬랙 호출 변경 이유', '늘린다'); click(root, '미리보기'); await wait();
  check(find('승인 요청') && !find('저장') && root.textContent.includes('승인 필요 · 사람이 정한 범위보다 넓힙니다.'), '승인이 필요하면 단추와 까닭으로 알림');
  click(root, '승인 요청'); await wait(); check(posts.at(-1)[0] === base + '/trigger' && posts.at(-1)[1].apply === false, '승인이 필요한 변경은 요청만 남김');

  const before = saved; set('시험할 글', '정리해 줘'); click(root, '시험하기'); await wait();
  check(posts.at(-1)[0] === base + '/trigger/preview' && posts.at(-1)[1].sample.fields.text === '정리해 줘' && saved === before && root.textContent.includes('실행 안 함 · 남은 횟수 0회'), '시험은 저장하지 않고 결과와 까닭을 표시');
});
