#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('세션 실행과 처리 구간', "export { openSessionRuns } from './web/session-runs.ts'", async ({ wait, reply, check, click }) => {
  const sent = [], went = [];
  window.open = (url, name) => { went.push([String(url), name]); return null; };
  let deny = false;
  const first = {
    run: 's45', session: 's-private', source: 'schedule', invocation: 'manual', authority: 'schedule',
    state: 'done', identity: 'member',
    agent: 'maru', parent: 's21', supplements: 2, approvals: 1, started_at: '2026-12-15T10:00:00Z',
    settings: { allowedTools: 9, applied: { tools: 5 }, token: '비공개 값' },
    segments: [
      { n: 1, reason: 'start', harness: 'codex', settings: { applied: { tools: 3 }, configuredModel: '설정값', effort: 'high', location: 'node' } },
      { n: 2, reason: 'retry', harness: 'claude', settings: { applied: { tools: 5, skills: 2 }, carried: true,
        reportedModel: '실사용값', location: 'workspace', costUsd: 0, tokensIn: 1200, tokensOut: 0, node: '숨긴 컴퓨터' } },
      { n: 3, reason: 'resume', harness: 'codex' },
    ],
  };
  window.fetch = async (href, opts) => {
    const url = new URL(href, location.href);
    if (url.pathname !== '/api/ui/session-runs' || opts?.method === 'POST') throw new Error(href);
    const query = Object.fromEntries(url.searchParams);
    sent.push(query);
    if (deny) return reply({ error: '비공개 값' }, 403);
    if (query.agent === 'open') return reply({ runs: [
      { ...first, run: 's45', agent: 'open', open_session: 'box-me-1' }, { ...first, run: 's44', agent: 'open' },
      { ...first, run: 'r43', session: 'c9', agent: 'open', source: 'delegate', authority: 'manual', parent: null, open_session: 'box-me-3' }] });
    if (query.session === 's-none') return reply({ runs: [] });
    if (query.session === 's-unheard') return reply({ runs: ['antigravity', 'claude'].map((harness, i) => ({ ...first, run: 's' + (31 - i), parent: null,
      state: 'interrupted', closed: 'no_receipt', source: 'web', authority: 'member', segments: [{ n: 1, reason: 'start', harness }] })) });
    if (query.run) return reply({ runs: [{ ...first, run: 's21', parent: null, open_session: 'box-me-2' }] });
    if (Number(query.offset) > 0) return reply({ runs: [{ ...first, run: 's12' }] });
    return reply({ runs: Array.from({ length: Number(query.limit) }, (_, i) => ({ ...first, run: 's' + (45 - i), open_session: 'box-me-1',
      ...(i === 3 ? { state: 'interrupted', closed: 'stopped', source: 'web', authority: 'member', ended_at: '2026-12-15T10:05:00Z' } : i === 1 ? { state: 'running', source: 'delegate', delivery: 'delivered', invocation: 'schedule' } :
        i === 4 ? { state: 'running', source: 'system', delivery: 'accepted', invocation: 'system', authority: 'member', ended_at: null } :
        i === 5 ? { state: 'failed', source: 'event', delivery: 'accepted', closed: 'unsent', invocation: 'event', authority: 'member' } :
        i === 6 ? { state: 'interrupted', source: 'local', closed: 'silent', invocation: 'local', authority: 'member' } :
        i === 7 ? { state: 'cancelled', source: 'web', closed: 'ended', invocation: 'web', authority: 'member' } :
        i === 2 ? { invocation: null, authority: null, agent: 'gone' } : i === 0 ? { agent: 'liv', agent_name: '리브' } : {}) })) });
  };
  UI.openSessionRuns({ session: 's-private' }); await wait();
  const dialog = () => [...document.querySelectorAll('[role="dialog"]')].at(-1);
  const content = () => dialog()?.textContent || '';
  check(sent[0].session === 's-private' && !sent[0].agent && content().includes('s45'), '현재 대화로 한정');
  const named = run => [...dialog().querySelectorAll('button')].find(b => b.textContent.includes(run))?.textContent || '';
  check(named('s45').includes('리브') && !named('s45').includes('liv') && named('s43').includes('gone'), '담당은 이름으로 보이고, 이름을 찾을 수 없는 담당은 식별자로 보임');
  const inFlight = [...dialog().querySelectorAll('button')].find(b => b.textContent.includes('s44'));
  check(inFlight?.textContent.includes('지시 전달') && !inFlight.textContent.includes('완료'), '지시를 전달한 실행은 완료와 구별');
  const queued = [...dialog().querySelectorAll('button')].find(b => b.textContent.includes('s41'));
  check(queued?.textContent.includes('자동 확인') && queued.textContent.includes('전달 대기') && !queued.textContent.includes('실행 중'),
    '시스템이 대기열에 넣은 글은 계기를 밝히고 실행 중과 구별');
  dialog().querySelector('button[aria-expanded="false"]').click(); await wait();
  const titles = [...dialog().querySelectorAll('button')].filter(b => b.getAttribute('aria-expanded') != null);
  check(titles[0].textContent.includes('지금 실행') && titles[1].textContent.includes('위탁') && titles[1].textContent.includes('예약 시각') &&
    !titles[2].textContent.includes('지금 실행') && !titles[2].textContent.includes('예약 시각'), '수동·예약·미기록의 시작 방식을 구분');
  check(content().includes('실행 권한') && content().includes('예약 설정'), '시작 방식과 실행 권한을 따로 표시');
  check(content().includes('추가 요청') && content().includes('승인') && content().includes('구간 3') && content().includes('다시 시도'),
    '추가 요청과 승인, 재시작 구간 구별');
  check(content().includes('허용 도구') && content().includes('도구 3개') && content().includes('도구 5개') &&
    content().includes('설정 기록 없음') && !content().includes('비공개 값'), '허용 도구와 실제 기동별 전달 수, 미기록 구별');
  check(/전달한 모델\s*설정값/.test(content()) && /추론 강도\s*높음/.test(content()) &&
    /실행기 보고 모델\s*실사용값/.test(content()), '실행기에 넘긴 모델과 실행기가 보고한 모델 구분');
  check(content().includes('연결한 컴퓨터') && content().includes('웍스 실행기') && !content().includes('숨긴 컴퓨터'),
    '컴퓨터 이름을 노출하지 않고 실행 위치를 구분');
  check((content().match(/실행기 보고 비용/g) || []).length === 1 && /실행기 보고 비용\s*0달러/.test(content()) &&
    content().includes('캐시 제외 입력 1,200개 · 출력 0개'), '0 달러와 0 토큰을 미보고와 구별하고 입력에서 캐시를 뺐음을 표시');
  check(!content().includes('종료 이유'), '끝났다고 알린 실행에는 종료 이유를 붙이지 않음');
  check(!content().includes('대화 열기'), '그 대화에서 연 이력에는 같은 대화로 가는 단추를 두지 않음');
  const cut = [...dialog().querySelectorAll('button')].find(b => b.textContent.includes('s42'));
  cut.click(); await wait();
  check(cut.textContent.includes('중단') && /종료 이유\s*사용자가 답변을 멈췄습니다/.test(content()), '끝났다는 보고 없이 닫은 실행은 이유 표시');
  const unsent = [...dialog().querySelectorAll('button')].find(b => b.textContent.includes('s40'));
  unsent.click(); await wait();
  check(unsent.textContent.includes('실패') && content().includes('대화에 전달되지 않았습니다'), '대화에 들어가지 않은 글은 까닭 표시');
  const silent = [...dialog().querySelectorAll('button')].find(b => b.textContent.includes('s39'));
  silent.click(); await wait();
  check(silent.textContent.includes('내 컴퓨터') && content().includes('내 컴퓨터에서 오던 보고가 끊겼습니다'), '직접 연 대화의 보고가 끊긴 실행은 까닭 표시');
  const over = [...dialog().querySelectorAll('button')].find(b => b.textContent.includes('s38'));
  over.click(); await wait();
  check(over.textContent.includes('취소') && /종료 이유\s*끝났다는 보고 없이 대화가 종료됐습니다\./.test(content()), '대화가 끝나 닫은 실행은 까닭 표시');
  click(dialog(), 's21'); await wait();
  check(sent[1].run === 's21' && content().includes('s21'), '이전 실행은 서버에서 다시 확인');
  click(dialog(), '닫기');
  click(dialog(), '더 보기'); await wait();
  check(content().includes('s12') && sent[2].session === 's-private' && Number(sent[2].offset) === Number(sent[0].limit) - 1,
    '같은 대화의 다음 쪽');
  click(dialog(), '닫기');
  deny = true;
  UI.openSessionRuns({ agent: 'maru' }); await wait();
  check(!sent[3].session && sent[3].agent === 'maru' && content().includes('권한') && !content().includes('비공개 값'),
    '권한이 없으면 서버 상세와 원래 실행 숨기기');
  click(dialog(), '닫기');
  deny = false;
  UI.openSessionRuns({ agent: 'open' }); await wait();
  const rows = () => [...dialog().querySelectorAll('button[aria-expanded]')];
  rows()[1].click(); await wait();
  check(content().includes('실행 권한') && !content().includes('대화 열기'), '서버가 열 수 있다고 하지 않은 실행에는 단추 없음');
  const link = () => [...dialog().querySelectorAll('a')].find(a => a.textContent === '대화 열기');
  rows()[1].click(); rows()[2].click(); await wait();
  check(rows()[2].textContent.includes('위탁') && !!link() && !content().includes('box-me-3'), '위탁의 업무 실행에서도 그 대화를 열 수 있음');
  rows()[2].click(); rows()[0].click(); await wait();
  check(!!link() && !content().includes('box-me-1'), '열 수 있는 대화에는 단추만 표시하고 대화 번호는 숨김');
  click(dialog(), 's21'); await wait();
  rows()[0].click(); await wait();
  link().click(); await wait();
  check(went.length === 1 && went[0][0].includes('session=box-me-2') && went[0][1] === 'lively-term-box-me-2' && !dialog(),
    '그 대화를 열고 겹쳐 연 이력 창을 모두 닫음');

  UI.openSessionRuns({ session: 's-none' }, undefined, 'antigravity'); await wait();
  check(content().includes('Antigravity는 요청을 받았다는 신호를 보내지 않습니다. 그래서 실행 이력이 남지 않습니다.') &&
    !content().includes('확인할 수 있는 실행이 없습니다'), '요청을 나누어 적을 수 없는 AI의 대화에는 까닭을 보임');
  click(dialog(), '닫기');
  UI.openSessionRuns({ session: 's-none' }, undefined, 'claude'); await wait();
  check(content().includes('확인할 수 있는 실행이 없습니다.') && !content().includes('Antigravity'), '그 밖의 AI의 빈 이력은 그대로');
  click(dialog(), '닫기');
  UI.openSessionRuns({ session: 's-unheard' }); await wait();
  rows()[0].click(); await wait();
  check(/종료 이유\s*Antigravity는 요청을 받았다는 신호를 보내지 않습니다\. 결과는 대화에서 확인해 주세요\./.test(content()), '신호를 보내지 않는 AI의 요청은 받지 않았다고 적지 않음');
  rows()[0].click(); rows()[1].click(); await wait();
  check(/종료 이유\s*AI가 이 요청을 받았다는 보고가 없었습니다\./.test(content()), '신호를 보내는 AI는 보고가 없었음을 적음');
  click(dialog(), '닫기');
});
