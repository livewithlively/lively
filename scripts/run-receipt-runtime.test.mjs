#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('위탁 구간별 설정 수신', "export { openSessionRuns } from './web/session-runs.ts'", async ({ wait, reply, check }) => {
  const keys = ['tools', 'role', 'prompt', 'workspaceGuide', 'resultTarget', 'sessionAgent'];
  const titles = ['도구', '역할', '이번 입력', '공통 안내문', '결과 수신자', '담당'];
  const criteria = [['session'], ['agent', 'enforced'], ['absent'], ['workspace', 'adjusted'], ['unsupported'], ['separate']];
  const fields = Array.from({ length: 120 }, (_, i) => ({ id: i+1, key: keys[i] || 'key' + i, title: titles[i] || '항목 ' + i }));
  const settings = {
    kind: 'delegated', purpose: 'delegate', harness: 'codex', timeoutSec: 600, guideRevision: '22',
    settingsRevision: '111111111111abcdef123456', guideIncluded: false, roleIncluded: true, omitted: 'size',
    decisions: Object.fromEntries(fields.map(f => [f.id, criteria[f.id - 1] || ['absent']])),
    sources: { tools: 'session', role: 'agent', prompt: '비공개 값' }, value: '비공개 값',
  };
  let lookups = 0, deny = false;
  window.fetch = async (url, opts) => {
    const u = new URL(url, location.href);
    if (opts?.method === 'POST') throw new Error('실행하거나 바꾸지 않음');
    if (u.pathname === '/api/ui/session-runs') {
      if (u.searchParams.get('agent') !== 'reporter' || u.searchParams.get('run') !== 'r79') return reply({}, 404);
      return reply({ runs: [{ run: 'r79', state: 'running', source: 'delegate', agent: 'reporter',
        segments: [
          { n: 1, reason: 'start', account: 'login', settings },
          { n: 2, reason: 'retry', account: 'key', settings: { ...settings, guideIncluded: true, guideRevision: '23', roleIncluded: false, omitted: undefined } },
          { n: 3, reason: 'resume', account: '비공개 값' },
        ],
      }] });
    }
    if (u.pathname === '/api/ui/run-settings' && u.searchParams.get('fields') === '1' && !u.searchParams.has('session_id')) {
      lookups++;
      return deny ? reply({ error: '비공개 값' }, 403) : reply({ fields });
    }
    throw new Error('잘못된 주소');
  };
  const dialog = () => document.querySelector('[role="dialog"]');
  const text = () => dialog().textContent;
  const open = async () => {
    UI.openSessionRuns({ agent: 'reporter', run: 'r79' });
    await wait(60);
    dialog().querySelector('[aria-expanded="false"]').click();
  };
  await open();
  check(!lookups && text().includes('구간 3') && text().includes('설정 기록 없음'), '수신 전 구간은 설정을 대신 채우지 않고 상세 조회를 미룸');
  check(text().includes('안내문 22판') && text().includes('크기 제한') && text().includes('역할 전달') &&
    text().includes('안내문 23판') && text().includes('역할 미전달'), '구간별 안내문 판과 역할 전달 여부를 구분');
  check(text().includes('로그인 계정') && text().includes('API 키') && !text().includes('비공개 값'), '계정 종류만 표시');
  const details = () => [...dialog().querySelectorAll('.st-fb')].filter(e => e.textContent.includes('설정별 적용 결과'));
  check(details().length === 2, '실행기가 확인한 두 구간만 상세 조회');
  details()[0].click(); await wait(60);
  check(lookups === 1 && text().includes('공통 안내문') && text().includes('웍스') && text().includes('조정') &&
    text().includes('지원 안 함') && text().includes('별도 판정') && !text().includes('비공개 값'), '항목 이름으로 적용·제외와 출처 표시');
  const search = dialog().querySelector('.st-find input');
  search.value = '공통 안내문'; search.dispatchEvent(new Event('input'));
  check(text().includes('공통 안내문') && !text().includes('결과 수신자'), '구간 안에서 설정 검색');
  details()[1].click(); await wait();
  check(lookups === 1 && text().includes('결과 수신자'), '제목 표를 같은 창에서 다시 쓰되 다른 구간은 별도로 검색');
  dialog().querySelector('[aria-label="닫기"]').click();
  deny = true;
  await open();
  details()[0].click(); await wait(60);
  check(lookups === 2 && text().includes('권한') && !text().includes('비공개 값') && !text().includes('공통 안내문'),
    '다시 열면 권한을 확인하고 거절 시 이전 정보나 서버 본문을 표시하지 않음');
});
