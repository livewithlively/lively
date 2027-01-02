// 삭제 전 영향 조회는 실제 과업 메뉴와 공통 확인창을 사용한다. 실제 데이터 변경은 없다.
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('삭제 전 연결과 복원 범위', [
  "export { pjvTaskMenuRows } from './web/projects/detail-task-actions.ts'",
  "export * from './web/deletion-preview.ts'",
].join('\n'), async ({ wait, check, reply, click }) => {
  const reads = [], writes = [];
  let fail = false, malformed = false;
  window.fetch = async (url, init = {}) => {
    const { pathname, searchParams } = new URL(url, location.href);
    if (init.method === 'POST') { writes.push(pathname); return reply({}); }
    if (pathname !== '/api/ui/deleted/impact') return reply({});
    const kind = searchParams.get('entity_type'), key = searchParams.get('entity_key');
    reads.push([kind, key]);
    if (fail) return reply({ error: '비공개' }, 403);
    if (malformed) return reply({ recovery: 'complete' });
    if (key === '7') await wait(25);
    return reply({ recovery: kind === 'category' ? 'row' : 'complete', relations: [
      { kind: 'comments', label: '댓글', count: key === '8' ? 4 : 3 },
      { kind: 'checklist', label: '확인 항목', count: 2 },
    ] });
  };
  const dialog = () => document.querySelector('.ov-confirm');
  const remove = () => UI.pjvTaskMenuRows(3, { id: 7, name: '시험', status: 'todo' }, {
    reload() {}, open() {},
  }).find(r => r.label === '삭제').run();
  const opened = async () => { for (let tries = 0; tries < 25 && !dialog(); tries++) await wait(20); };
  remove(); remove(); await opened();
  check(JSON.stringify(reads) === '[["project","7"]]' && !writes.length, '같은 과업을 연속 클릭해도 영향 조회 한 번');
  check(document.querySelectorAll('.ov-confirm').length === 1 && dialog().textContent.includes('댓글 3건') &&
    dialog().textContent.includes('확인 항목 2건') && !dialog().textContent.includes('되살릴 수 없'),
    '확인창에 실제 개수와 복원 범위 표시 ' + (dialog()?.textContent || document.querySelector('.toast')?.textContent || '창 없음'));
  click(dialog(), '취소'); await wait(250);
  check(!writes.length && !dialog(), '취소하면 변경하지 않음');
  remove(); await opened(); click(dialog(), '삭제'); await wait(250);
  check(reads.length === 2 && JSON.stringify(writes) === '["/api/ui/v6/tasks/7/delete"]', '다시 조회한 뒤 고른 과업만 삭제');
  const many = UI.confirmDeletion('knowledge', ['문서 ♯&/', '8'], { title: '문서를 지울까요?' });
  await opened();
  check(reads[2][0] === 'knowledge' && reads[2][1] === '문서 ♯&/' && dialog().textContent.includes('댓글 7건'), '이름 인코딩과 연결 합계');
  click(dialog(), '취소'); check(!await many, '묶음 취소'); await wait(250);
  const category = UI.confirmDeletion('category', [23], { title: '분류를 지울까요?' });
  await opened();
  check(reads.at(-1)[1] === '23' && dialog().textContent.includes('본문만') && dialog().textContent.includes('댓글 3건'), '행만 복원하는 경우에도 사라지는 항목을 표시');
  click(dialog(), '삭제'); check(await category, '분류 삭제 동의'); await wait(250);
  fail = true; remove(); await wait(60);
  check(!dialog() && writes.length === 1, '조회 권한을 잃으면 삭제 차단');
  fail = false; malformed = true;
  check(!await UI.confirmDeletion('source', [54], { title: '자료를 지울까요?' }) && !dialog(), '불완전한 응답으로는 삭제하지 않음');
});
