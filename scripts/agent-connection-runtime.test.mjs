import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('담당의 슬랙 연결 관리', "export { workList } from './apps/builtin/agent-record/ui/work-list.ts'",
async ({ wait, reply, click, check }) => {
  const root = document.createElement('main');
  document.body.append(root);
  const posts = [];
  let editable = true, conflict = false, enabled = true, revision = 'r1', observed = true, stopped = null;
  const connections = () => [
    { kind: 'slack', key: 'slack:one', label: '지원 채널', on: false, enabled, editable, external: true,
      match: { on: 'mention', places: ['support'], text_has: '선별 문구', from_bot: true, bots: ['test'] },
      reason: enabled ? '담당이 일시 중지되었습니다.' : '관리자가 껐습니다.' },
    { kind: 'slack', key: 'slack:two', label: '다른 채널', on: true, enabled: true, editable: false },
    { kind: 'session', key: 'session:s', label: observed ? '변경 전 대화' : '변경 후 대화', on: true, enabled: true, editable: true },
    { kind: 'queue', key: 'queue:active', label: '대기 중인 호출 3건', on: !stopped, reason: stopped },
    { kind: 'delegation', key: 'delegation:running:', label: '실행 중인 위탁 1건', on: !stopped, reason: stopped },
  ];
  const route = '/api/ui/record/agents/first';
  window.fetch = async (href, opts) => {
    const path = new URL(href, location.href).pathname;
    if (path === route + '/triggers') return reply({ agent: 'first', triggers: [], sources: [], editable: false,
      connection_revision: revision, connections: connections() });
    if (path === route + '/duties') return reply({ agent: 'first', duties: [], editable: false });
    if (path === route + '/connection' && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      posts.push(body);
      if (conflict) return reply({ error: '다른 사람이 바꿨습니다.' }, 409);
      enabled = body.enabled;
      revision = 'r2';
      observed = false;
      return reply({ connection: body.connection, enabled, revision, connections: connections() });
    }
    throw new Error(path);
  };
  async function open() { root.replaceChildren(...UI.workList('first', {})); await wait(); }
  const reasons = () => root.querySelector('[aria-label="슬랙 연결 변경 이유"]');
  const find = text => Array.from(root.querySelectorAll('button')).find(b => b.textContent === text);
  const reason = text => { const r = reasons(); r.value = text; r.dispatchEvent(new Event('input')); };
  await open();
  const line = label => [...root.querySelectorAll('.ag-li')].find(li => li.textContent.includes(label))?.textContent;
  check(line('대기 중인 호출') === '대기 중인 호출 3건' && line('실행 중인 위탁') === '실행 중인 위탁 1건', '건수만 알리는 줄에는 켜짐을 붙이지 않음');
  stopped = '담당이 멈췄습니다.'; await open();
  check(line('대기 중인 호출') === '대기 중인 호출 3건중지 · 담당이 멈췄습니다.', '담당이 멈춰 처리하지 않으면 까닭을 표시');
  stopped = null; await open();
  check(root.textContent.includes('담당이 일시 중지되었습니다.') && find('끄기'), '유효 상태는 중지여도 원본이 켜져 있으면 끌 수 있음');
  check(root.querySelectorAll('.ag-li button').length === 1, '권한 있는 슬랙 규칙만 편집');
  check(root.textContent.includes('멘션') && root.textContent.includes('선별 문구') && root.textContent.includes('채널 1개'),
    '현재 판에 포함된 대상 채널과 요청 조건');
  click(root, '끄기'); reason('   ');
  check(find('변경')?.disabled, '빈 이유로 저장 금지');
  reason('가'.repeat(501));
  check(find('변경').disabled && root.textContent.includes('500자'), '규칙 변경 사유 상한 초과 안내');
  reason('가'.repeat(500));
  check(!find('변경').disabled && !root.textContent.includes('500자'), '최대 길이에서 변경 가능');
  click(root, '취소');
  check(!reasons() && !posts.length, '취소하면 바꾸지 않음');
  click(root, '끄기'); reason(' 수신 중단 '); click(root, '변경'); await wait();
  check(posts.length === 1 && posts[0].reason === '수신 중단' && !posts[0].enabled &&
    posts[0].connection === 'slack:one' && posts[0].revision === 'r1', '관리자에게 허용한 원본과 판·변경 이유만 제출');
  check(find('켜기') && root.textContent.includes('변경 후 대화') && !root.textContent.includes('변경 전 대화'), '성공 후 전체 연결 상태 갱신');
  conflict = true;
  click(root, '켜기');
  check(reasons().parentElement.parentElement.parentElement.textContent.includes('워크스페이스 밖'),
    '외부에서 요청할 수 있다는 사실을 켜기 직전에 표시');
  reason('수신 재개'); click(root, '변경'); await wait();
  check(posts.at(-1).revision === 'r2' && root.textContent.includes('다시 불러') && !enabled,
    '충돌한 판을 적용하지 않고 새로 조회하도록 안내');
  click(root, '다시 불러오기'); await wait();
  check(!reasons() && find('켜기') && root.textContent.includes('변경 후 대화'), '다시 불러오면 현재 상태를 표시');
  editable = false; await open();
  check(!find('끄기') && !find('켜기'), '권한 없는 연결을 볼 때는 변경 버튼 없음');
  editable = true; revision = ''; await open();
  check(!find('켜기'), '판을 제공하지 않는 예전 서버에서는 변경하지 않음');
});
