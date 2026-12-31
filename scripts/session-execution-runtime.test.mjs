#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('세션별 설정·실행 확인', "export * from './web/v2/session-assets.ts'", async ({ wait, reply, check, click }) => {
  const calls = [], previews = [];
  let assetsEditable = true, editable = true, deny = false, conflict = false, ended = false, off = null;
  window.fetch = async (href, opts) => {
    const url = new URL(href, location.href);
    const path = url.pathname;
    if (path === '/api/ui/terminal/sessions/chat-a/apps') return reply({ apps: [], session_assets: { sessionId: 'chat-a',
      harness: 'codex', ended, restartRequired: false, apps: [], active: [], excluded: [],
      ...(off ? { apps_off: off.map(id => ({ id, title: '웹 브라우저' })) } : {}) } });
    if (path === '/api/ui/session-agent') return reply({ session: 'chat-a', default: false, agent: { key: 'liv' } });
    if (path === '/api/ui/run-settings' && url.searchParams.get('session_id') === 'chat-a') {
      return reply({ revision: 'global', session: { editable, revision: 's1', restart_required: false,
        assets_editable: assetsEditable, assets_reason: !assetsEditable ? '이 대화의 실행 도구는 앱과 도구를 따로 고를 수 없습니다.' : undefined,
        session_settings: { response: '표로 작성', notes: '이 대화에만 적용' }, session_assets: { skills: ['write'], ...(off ? { apps_off: off } : {}) } } });
    }
    if (path === '/api/ui/terminal/session-assets') {
      if (opts?.method === 'POST') {
        const request = JSON.parse(opts.body);
        calls.push(request);
        if (conflict) return reply({ error: '상세 정보' }, 409);
        return reply({ revision: 's2', session_settings: request.session_settings, session_assets: request.session_assets, restart_required: true });
      }
      return reply({ harness: 'codex', assets: [{ id: 'write', kind: 'skill', source: 'workspace', label: '기록하기', supported: true }], apps: [],
        product_apps: [{ id: 'company-brain', title: '컴퍼니 브레인' }, { id: 'browser', title: '웹 브라우저' }] });
    }
    if (path === '/api/ui/run-settings/preview') {
      previews.push(JSON.parse(opts.body));
      if (deny) return reply({ error: '비공개 메시지' }, 403);
      return reply({ revision: 'global', purpose: 'conversation', parts: [], text: '최종 안내문', decision: {
        ok: true, tools: ['project_list'], identity: 'agent', cost: '공용 계정', duplicate: null, recipient: '본인',
        tool_sources: [{ name: 'project_list', source: 'app', app: 'projects', reason: '역할에서 허용한 도구입니다.' }],
        asset_sources: [{ kind: 'hook', id: 'before-write', app: 'notes', required: true }],
        settings: [{ id: 'response', key: 'response', title: '답변 형식', source: 'session', value: '요약해 주세요.', reason: '직접 지정' }],
        limitations: ['적용은 다시 시작한 뒤에 가능합니다.'], restart_required: true,
      } });
    }
    throw new Error('예상 밖 요청 ' + href);
  };
  const input = label => document.querySelector('[aria-label="' + label + '"]');
  const set = (label, value) => {
    const field = input(label);
    if (!field) throw new Error('입력 칸 누락 ' + label);
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const open = async () => {
    await UI.openSessionAssets('chat-a');
    await wait();
  };
  await open();
  click(document, '세션 설정 변경');
  await wait();
  check(input('답변 방식')?.value === '표로 작성' && input('세션 메모')?.value === '이 대화에만 적용', '현재 설정을 불러옴');
  check(!input('이번 요청의 답변 방식'), '기존 세션 설정에 일회성 요청이 섞이지 않음');
  set('답변 방식', '요약해 주세요.');
  set('세션 메모', '');
  click(document, '실행 전 확인');
  await wait();
  const draft = previews[0];
  check(!calls.length && draft?.purpose === 'conversation' && draft.simulation.session_id === 'chat-a' &&
    draft.simulation.session_settings.response === '요약해 주세요.', '다른 실행을 만들지 않고 초안만 확인');
  const rendered = () => [...document.querySelectorAll('[role="dialog"]')].map(node => node.textContent).join(' ');
  const page = rendered();
  check(page.includes('최종 안내문') && page.includes('공용 계정') && page.includes('직접 지정') && page.includes('답변 형식') &&
    page.includes('적용은 다시 시작한 뒤에 가능합니다.') && page.includes('확인하지 않음') && !page.includes('중복 없음'), '설정 근거와 한계와 전달문을 함께 확인하고, 확인하지 않은 중복을 없다고 하지 않는다');
  const expanded = document.querySelector('[role="dialog"][aria-label="실행 전 확인"]');
  for (const elem of expanded.querySelectorAll('summary,button[aria-expanded="false"]')) elem.click();
  await wait();
  check(rendered().includes('역할에서 허용한 도구입니다.') && rendered().includes('projects') &&
    rendered().includes('before-write') && rendered().includes('필수') && rendered().includes('notes'), '도구와 훅의 출처와 필수 여부');
  const dismiss = () => [...document.querySelectorAll('[aria-label="닫기"]')].at(-1)?.click();
  dismiss(); await wait();
  deny = true;
  click(document, '실행 전 확인'); await wait();
  check(!rendered().includes('비공개 메시지') && rendered().includes('권한'), '제한된 미리보기의 서버 본문 숨김');
  dismiss(); await wait();
  conflict = true;
  click(document, '저장'); await wait();
  check(input('답변 방식')?.value === '요약해 주세요.' && rendered().includes('다른 변경') &&
    !rendered().includes('상세 정보'), '저장 충돌 시 초안 보존');
  check(calls.length === 1 && calls[0].revision === 's1' && calls[0].session_id === 'chat-a' &&
    calls[0].session_settings.notes === '' && !('session_assets' in calls[0]), '바꾼 값만 세션 버전과 전달');
  conflict = false;
  document.querySelector('summary[data-session-assets]').click();
  await wait();
  const mode = input('이번 대화의 스킬');
  check(mode.value === 'pick' && input('스킬 · 기록하기').checked, '기존 대화에서 고른 항목 표시');
  mode.value = 'default';
  mode.dispatchEvent(new Event('change', { bubbles: true }));
  click(document, '저장');
  await wait();
  check(calls.length === 2 && calls[1].session_assets.skills === null && rendered().includes('다시 시작해야 함'),
    '상속 복귀는 null로 전송하고 재시작 필요를 알림');
  const guide = [...document.querySelectorAll('[role="dialog"] .st-nt')].find(node => node.textContent.includes('작업이 끝나면'));
  check(guide && [...guide.querySelectorAll('say-name')].map(n => n.textContent).join('/') === '보관/지난 세션/이어서 열기',
    '새 대화를 만들지 않고 변경한 설정을 적용하는 순서 안내');
  dismiss();
  await wait();
  // 대화를 연 사람이면 순서를 외우게 하지 않고 그 자리에서 다시 연다.
  const reopened = [];
  let refusal = null;
  UI.setSessionReopen(id => id === 'chat-a' ? async () => { reopened.push(id); if (refusal) throw refusal; } : undefined);
  const again = async () => {
    await open(); click(document, '세션 설정 변경'); await wait();
    set('세션 메모', '다시 열기 확인'); click(document, '저장'); await wait();
  };
  await again(); calls.pop();
  check(rendered().includes('다시 시작해야 함') && !rendered().includes('지난 세션') && !reopened.length, '저장만으로 대화를 멈추지 않고 [다시 열기]를 보임');
  refusal = Object.assign(new Error('내부 오류'), { status: 409 });
  click(document, '다시 열기'); await wait();
  check(reopened.length === 1 && rendered().includes('답변을 마친 뒤 다시 여세요.') && !rendered().includes('내부 오류'), '처리 중인 요청이 있으면 까닭을 알리고 다시 누를 수 있음');
  refusal = Object.assign(new Error('내부 오류'), { status: 500 });
  ended = true;
  click(document, '다시 열기'); await wait();
  check(reopened.length === 2 && rendered().includes('종료됨') && rendered().includes('이어서 열기') && !rendered().includes('내부 오류') &&
    ![...document.querySelectorAll('button')].some(b => b.textContent === '다시 열기'), '보관한 뒤 여는 데 실패하면 지난 세션에서 여는 길을 안내');
  dismiss(); await wait();
  ended = false; refusal = null;
  await again(); calls.pop();
  click(document, '다시 열기'); await wait();
  check(reopened.length === 3 && !document.querySelector('[role="dialog"]'), '다시 연 뒤 설정 창을 닫음');
  UI.setSessionReopen(() => undefined);
  off = ['browser'];
  await open();
  check(rendered().includes('웹 브라우저') && rendered().includes('이 대화에서 끔'), '끈 기본 앱을 적용 상태에 표시');
  click(document, '세션 설정 변경'); await wait();
  document.querySelector('summary[data-session-assets]').click(); await wait();
  check(input('이번 대화의 앱').value === 'default' && !input('앱 · 웹 브라우저').checked && input('앱 · 컴퍼니 브레인').checked,
    '앱을 직접 고르지 않은 대화에서도 끈 기본 앱을 바로 보여 줌');
  input('앱 · 웹 브라우저').click();
  check(input('앱 · 웹 브라우저').checked, '다시 켠 앱을 목록에서 숨기지 않음');
  click(document, '저장'); await wait();
  check(calls.length === 3 && JSON.stringify(calls[2].session_assets) === '{"apps_off":null}', '다시 켤 때 다른 앱 선택을 바꾸지 않음');
  calls.length = 2; off = null;
  dismiss(); await wait();
  assetsEditable = false;
  await open(); click(document, '세션 설정 변경'); await wait();
  check(!document.querySelector('summary[data-session-assets]') && rendered().includes('따로 고를 수 없습니다') && input('답변 방식'),
    '자산별 설정이 불가능한 기존 대화에서도 답변과 메모는 편집');
  set('세션 메모', '메모만 변경'); click(document, '저장'); await wait();
  check(calls.length === 3 && !('session_assets' in calls[2]) && calls[2].session_settings.notes === '메모만 변경',
    '기존에 저장된 자산은 건드리지 않음');
  dismiss(); await wait();
  for (const harness of ['opencode', 'cursor', 'grok', 'antigravity']) {
    let applied;
    const pick = UI.sessionLaunchEditor(harness, '', undefined, {}, undefined, (assets, settings) => { applied = { assets, settings }; });
    document.body.append(pick.view);
    check(!pick.view.querySelector('summary[data-session-assets]') && pick.view.textContent.includes('대화별') && input('세션 메모'),
      harness + ' 자산 범위 대신 지원 한계 표시');
    set('세션 메모', '개인 메모');
    check(pick.save('normal') && !applied.assets && applied.settings.session_settings.notes === '개인 메모', harness + ' 메모만 저장');
    pick.dispose(); pick.view.remove();
  }
  let value = null;
  const stale = UI.sessionLaunchEditor('cursor', '', { harness: 'codex', agent: '', values: { tools: [] } }, {},
    undefined, choice => { value = choice; });
  document.body.append(stale.view);
  check(!stale.save('normal') && value === null, 'AI를 바꿔도 사용자가 비운 도구 제한을 몰래 풀지 않음');
  click(stale.view, '이번 대화의 앱과 도구를 기본값으로 변경');
  check(stale.save('normal') && value === undefined, '명시적으로 이전 선택을 거둘 수 있음');
  stale.dispose(); stale.view.remove();
  editable = false;
  await open();
  check(!input('세션 설정 변경') && rendered().includes('실행 중'), '편집 불가 세션은 적용 상태만 표시');
  check(!JSON.stringify(localStorage).includes('요약해 주세요.'), '세션 메모와 방식은 전역값으로 남지 않음');
  dismiss();
  const launch = UI.sessionLaunchEditor('codex', '', undefined, {}, undefined, () => {}, { model: 'model-x', effort: 'low' });
  launch.preview('readonly');
  await wait();
  const view = previews.at(-1).simulation;
  check(view.read_only === true && view.model === 'model-x' && view.effort === 'low', '새 세션에서 고른 읽기 전용·모델·추론 강도로 미리보기');
  launch.dispose();
});
