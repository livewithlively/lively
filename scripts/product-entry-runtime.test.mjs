// 실제 앱 입구에서 프로젝트 범위, 문서 덧창, 개발 미리보기 권한을 확인한다.
import assert from 'node:assert/strict';
import { loadAppModule } from './app-ui-load.mjs';
import { checkScreen } from './product-ui-runtime.mjs';

const { mount } = await loadAppModule("apps/builtin/projects/ui/main.ts", {
  "@lively/shell": `
    export const renderProjectsV2 = (view, _, params, scope) => view.set('board', scope, params.get('view'));
    export const renderProjectV2Detail = (view, id) => view.set('project', id);
    export const pjvRenderTaskRoute = (view, id) => view.set('task', id);
  `
});
const routes = [
  ['#/projects2', 'board', null], ['#/projects2/all', 'board', '__all__'],
  ['#/app/projects2/l/35', 'board', 'L35'], ['#/projects2/f/72', 'board', 'F72'],
  ['#/projects2/none', 'board', '__none__'], ['#/projects2/invited', 'board', '__invited__'],
  ['#/projects2/mine', 'board', '__mine__'], ['#/projects2/drafts', 'board', '__drafts__'],
  ['#/projects2/p/43', 'project', '43'], ['#/projects2/t/47', 'task', '47'],
];
globalThis.document = { body: { dataset: {} } };
for (const [url, kind, id] of routes) {
  let call;
  const stop = await mount({ set: (...args) => { call = args; } }, { shell: { route: () => url + '?view=my%3Fteam' } });
  assert.deepEqual(call, kind === 'board' ? [kind, id, 'my?team'] : [kind, id], url);
  assert.equal(document.body.dataset.route, kind === 'board' ? 'projects2-board' : 'projects2-detail');
  stop();
}
delete globalThis.document;
console.log('프로젝트 이전 주소', routes.length, '건 통과');

await checkScreen('지식 목록과 대시보드', `
  export { state } from "./web/lib/state.ts";
  export { visibleLayout } from "./apps/builtin/dashboard/ui/shell.ts";
  export { mount } from "./apps/builtin/company-brain/ui/main.ts";
`, async ({ wait, reply, check }) => {
  UI.state.me = { userId: 'viewer', developer_preview: false };
  const saved = { cols: [['proj', 'prev'], [], ['log']], hidden: ['task'] };
  check(!UI.visibleLayout(saved).cols.flat().includes('prev'), '기존 배치의 미리보기');
  check(!UI.visibleLayout({ cols: [], hidden: ['prev'] }).hidden.includes('prev'), '위젯 편집도 동일 권한');
  UI.state.me.developer_preview = true;
  check(UI.visibleLayout(saved).cols[0][1] === 'prev', '자격이 있으면 저장한 자리 유지');

  const rows = [
    { name: 'first', title: '첫 문서', updated_at: '2026-12-01T10:00:00Z' },
    { name: 'second', title: '둘째 문서', created_at: '잘못된 날짜' },
  ];
  window.fetch = async input => {
    const url = new URL(input.url || input, location.href);
    if (url.pathname === '/api/ui/knowledge') return reply({ entries: rows, total: 2 });
    if (url.pathname.startsWith('/api/ui/knowledge/')) return reply({ knowledge: { body_md: '확인할 본문입니다.' } });
    return reply({ categories: [], total: 0 });
  };
  const frame = document.createElement('div');
  document.body.append(frame);
  const open = target => {
    const box = document.createElement('div');
    box.style.display = 'contents';
    target.replaceChildren(box);
    return UI.mount(box, { shell: { route: () => '#/app/knowledge' } });
  };
  let stop = open(frame);
  await wait();
  const row = frame.querySelector('.v2-wk-row');
  check(row, '지식 목록');
  const cards = [...frame.querySelectorAll('.v2-wk-card')];
  check(cards.length === 2 && cards.every(card => !card.textContent.includes('갱신 기록 없음 들어옴')) &&
    cards.some(card => card.textContent.includes('수정')), '생성일이 없으면 실제 수정 시각만 표시');
  row.click();
  await wait();
  check(frame.querySelector('.v2-wk-peek')?.textContent.includes('확인할 본문'), '문서 열기');
  const current = () => frame.querySelector('.v2-wk-peek')?.dataset.doc;
  const first = current();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
  check(current() && current() !== first, '다음 문서 키보드 이동');
  const selected = current();
  stop();
  stop = open(frame);
  await wait();
  check(current() === selected, '같은 창은 문서 선택 유지');
  const other = document.createElement('div');
  document.body.append(other);
  const stopOther = open(other);
  await wait();
  check(!other.querySelector('.v2-wk-peek'), '다른 창에는 선택 복제 금지');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  check(!current(), '덧창 닫기');
  stopOther();
  stop();
});
