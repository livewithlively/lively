#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('프로젝트와 기존 세션의 담당 선택', [
  "export { state } from './web/core.ts'",
  "export { openTermCreateForm } from './web/terminal/session-form.ts'",
  "export { openProjectV2Form } from './web/projects/project-form.ts'",
  "export { pjvSelToggle, pjvSelReset } from './web/projects/selection.ts'",
].join(';'), async ({ wait, click, reply, check }) => {
  UI.state.me = { userId: 'demo', agent_record: true, scopes: [] };
  const starts = [];
  const account = { key: 'leader', name: '부서장', default: true };
  window.fetch = async (href, opts) => {
    const path = new URL(href, location.href).pathname;
    if (path.endsWith('/session-agents')) return reply({ agents: [account, { key: 'editor', name: '편집자' }] });
    if (path === '/api/ui/v6/projects' && opts?.method === 'POST') return reply({ project: { id: 48, name: '실험' } });
    if (path.endsWith('/sessions') && opts?.method === 'POST') {
      starts.push([path, JSON.parse(opts.body)]);
      return reply({ session: { id: 'sid' + starts.length } });
    }
    if (path.endsWith('/members')) return reply([]);
    if (path.endsWith('/terminal/browse')) return reply({ path: '', parent: null, dirs: [] });
    if (path.endsWith('/detail')) return reply({ task: { id: 78, name: '정리' } });
    return reply({ items: [], lists: [], nodes: [], project: { id: 48, name: '실험' } });
  };
  window.open = () => null;
  const select = async (key, notes = '간결한 표로 정리') => {
    click(document, '세션 담당과 설정');
    await wait();
    const dialog = document.querySelector('[role="dialog"][aria-label="세션 담당과 설정"]');
    const agent = dialog?.querySelector('select[aria-label="담당 에이전트"]');
    check(agent && !agent.value && Array.from(agent.options).map(x => x.value + ':' + x.text).join() === ':기본 담당 · 부서장,editor:담당 · 편집자', '기본 담당은 한 번만 보이고 다른 담당을 고를 수 있음');
    agent.value = key;
    agent.dispatchEvent(new Event('change', { bubbles: true }));
    const field = dialog.querySelector('textarea[aria-label="세션 메모"]');
    check(field && !dialog.querySelector('[aria-label="이번 요청의 답변 방식"]'), '첫 메시지 없이 열 때는 세션 메모만 표시');
    field.value = notes;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    click(dialog, '적용');
    await wait();
  };
  const terminal = project => UI.openTermCreateForm({
    roots: [{ key: 'personal', name: '개인' }], harnesses: [{ key: 'codex', label: '코덱스', flags: [] }],
  }, document.createElement('section'), () => {}, { project });
  terminal({ id: 48, name: '실험' });
  await wait();
  await select('editor');
  check(!starts.length, '설정만으로 세션이 열리지 않음');
  click(document, '생성하기'); await wait();
  check(starts[0]?.[0] === '/api/ui/v6/projects/48/sessions' && starts[0][1].agent_key === 'editor' &&
    starts[0][1].session_settings?.notes === '간결한 표로 정리', '프로젝트에 연결된 기존 세션 생성 창');
  terminal();
  await wait();
  click(document, '생성하기'); await wait();
  check(starts[1]?.[0] === '/api/ui/terminal/sessions' && !('agent_key' in starts[1][1]) &&
    !('session_settings' in starts[1][1]), '새 창에서 다른 대화의 메모나 지정을 재사용하지 않음');
  const form = UI.openProjectV2Form(() => {}, { name: '실험' });
  await wait();
  await select('editor');
  form.querySelector('.np-run').click(); await wait(100);
  check(starts[2]?.[0] === '/api/ui/v6/projects/48/sessions' && starts[2][1].agent_key === 'editor',
    '새 프로젝트를 만들고 실행할 때 담당을 직접 지정 가능');
  const pick = () => UI.pjvSelToggle('task', { id: 78, name: '정리' }, { projectId: 48 });
  pick(); await wait();
  await select('editor', '검토 후 분류');
  document.querySelector('.pjv-bulk-run').click(); await wait(150);
  check(starts[3]?.[1].session_settings?.notes === '검토 후 분류' && starts[3][1].agent_key === 'editor', '여러 과업의 담당 선택');
  pick(); await wait();
  document.querySelector('.pjv-bulk-run').click(); await wait(150);
  check(starts.length === 5 && !starts[4][1].agent_key && !starts[4][1].session_settings, '선택 해제 시 메모와 담당도 제거');
  UI.pjvSelReset();
});
