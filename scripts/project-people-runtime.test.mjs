#!/usr/bin/env node
// 프로젝트 팀원과 과업 담당으로 사람과 에이전트를 같은 목록에서 고른다. 실제 화면 부품을 크롬에서 누르고 보낸 요청을 본다.
import { checkScreen } from './product-ui-runtime.mjs';
import { readFileSync } from 'node:fs';
const style = ['01-base', '13-projects', '15-projects-task-modal', '16-projects-board', '42-v2-panes']
  .map(name => readFileSync(new URL(`../public/styles/${name}.css`, import.meta.url), 'utf8')).join('\n');

await checkScreen('팀원과 담당에 에이전트 고르기', [
  "export { pjvAssigneeControl, pjvSaveTask } from './web/projects/task-controls.ts'",
  "export { pjvProjTeamControl } from './web/projects/rows.ts'",
  "export { pjvSaveProjMembers } from './web/projects/task-controls.ts'",
  "export { pjvtmAssigneeField } from './web/taskmodal/fields.ts'",
  "export { pjvtmSide } from './web/taskmodal/activity.ts'",
  "export { memberPicker } from './web/projects/files.ts'",
  "export { openProjectSharePopover } from './web/projects/access-ui.ts'",
  "export { pjvSelToggle, pjvBulkAssignee } from './web/projects/selection.ts'",
  "export { refreshPeopleAvatars } from './web/lib/avatar.ts'",
  "export { state } from './web/core.ts'",
].join('\n'), async ({ wait, reply, check }) => {
  const NO = '담당할 구성원이 활동 중이고 이 프로젝트를 볼 수 있는지 확인해 주세요.';
  UI.state.me = { userId: 'owner', scopes: ['memory'] };
  const people = [
    { id: 'owner', display_name: '김하늘' }, { id: 'mate', display_name: '이도윤' },
    { id: 'agent-survey', display_name: '조사 담당', kind: 'agent', active: true },
    { id: 'agent-rest', display_name: '쉬는 담당', kind: 'agent', active: false },
  ];
  let team = [{ member_id: 'owner', display_name: '김하늘' }], refuse = () => '', slow = () => 0, reads = 0;
  const posts = [];
  window.fetch = async (href, opts) => {
    const url = new URL(href, location.href);
    if (opts?.method === 'POST') {
      const body = JSON.parse(opts.body), no = refuse(url.pathname, body);
      posts.push([url.pathname, body]);
      await wait(slow(url.pathname, body));
      if (no) return reply({ error: no }, 400);
      if (url.pathname.endsWith('/members')) team = body.members.map(member_id => ({ member_id }));
      return reply({ task: {}, member_ids: body.members });
    }
    if (url.pathname === '/api/ui/dash/members') { reads++; return reply({ members: url.searchParams.get('agents') === '1' ? people : people.filter(m => !m.kind) }); }
    if (url.pathname === '/api/ui/v6/projects/7') return reply({ project: { id: 7, members: team } });
    return reply({});
  };
  const main = document.createElement('main'); document.body.append(main);
  const pop = () => [...document.querySelectorAll('.pjv-pop')].at(-1);
  const items = root => [...root.querySelectorAll('.pjv-menu-item')];
  const item = (root, name) => { const b = items(root).find(x => x.textContent.includes(name)); if (!b) throw new Error('줄 없음 ' + name + ' / ' + root.textContent); return b; };
  const on = b => b.classList.contains('sel');
  const said = text => document.body.textContent.includes(text);
  const shut = async () => { document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); await wait(); };
  const ids = v => (v == null ? [] : JSON.parse(v));

  // 과업 줄
  const t = { id: 41, assignee: null };
  const members = [{ member_id: 'owner', display_name: '김하늘' }, { member_id: 'agent-survey', display_name: '조사 담당' }, { member_id: 'agent-rest', display_name: '쉬는 담당' }];
  const cell = UI.pjvAssigneeControl(t, members, p => UI.pjvSaveTask(41, p), { projectId: 7 });
  main.append(cell); cell.click(); await wait(80);
  check(item(pop(), '조사 담당').querySelector('.pjv-agent-tag')?.textContent === '에이전트', '팀원인 에이전트에 종류를 적는다');
  check(!item(pop(), '김하늘').querySelector('.pjv-agent-tag'), '사람에게는 종류를 적지 않는다');
  check(!pop().textContent.includes('쉬는 담당'), '멈춘 에이전트는 새로 맡길 수 없다');
  item(pop(), '조사 담당').click(); await wait(80);
  check(posts.at(-1)[0] === '/api/ui/v6/tasks/41' && ids(posts.at(-1)[1].assignee).join() === 'agent-survey' && on(item(pop(), '조사 담당')), '에이전트를 담당으로 저장한다');

  // 거절되면 마지막 담당으로 되돌린다
  refuse = (path, body) => ids(body.assignee).includes('owner') ? NO : '';
  item(pop(), '김하늘').click();
  check(on(item(pop(), '김하늘')), '누르면 바로 표시한다');
  await wait(80);
  check(!on(item(pop(), '김하늘')) && on(item(pop(), '조사 담당')) && ids(t.assignee).join() === 'agent-survey' && said(NO), '서버가 거절하면 되돌리고 까닭을 보인다');
  // 거절 뒤에 누른 것은 살아 있다: 누른 순서대로 저장한다
  slow = () => 60; const from = posts.length;
  item(pop(), '김하늘').click(); item(pop(), '담당 없음').click(); await wait(220);
  check(posts.length === from + 2 && posts[from][1].assignee && posts[from + 1][1].assignee === null, '빠르게 누른 저장은 순서를 지킨다');
  check(t.assignee === null && on(item(pop(), '담당 없음')), '앞 저장이 거절돼도 뒤에 고른 담당이 남는다');
  slow = () => 0; refuse = () => '';

  // 멈춘 에이전트가 맡고 있으면 보이고 뺄 수 있다
  await shut(); t.assignee = '["agent-rest","gone"]'; cell.click(); await wait(60);
  check(on(item(pop(), '쉬는 담당')) && on(item(pop(), 'gone')), '팀원이 아니거나 멈춘 담당도 보인다');
  item(pop(), 'gone').click(); await wait(60);
  check(ids(t.assignee).join() === 'agent-rest' && !pop().textContent.includes('gone'), '그 담당만 뺀다');

  // 팀원이 아닌 구성원: 팀원으로 더하고 맡긴다. 그 사이 다른 사람이 넣은 팀원을 지우지 않는다
  await shut(); t.assignee = null; members.splice(1); team = [{ member_id: 'owner' }, { member_id: 'mate' }];
  let joined = 0;
  const field = UI.pjvtmAssigneeField(t, members, 7, () => { joined++; });
  main.replaceChildren(field); field.click(); await wait(60);
  item(pop(), '팀원 추가').click(); await wait();
  check(!pop().textContent.includes('쉬는 담당') && !pop().textContent.includes('김하늘') && item(pop(), '조사 담당'), '팀원이 아니고 활동 중인 구성원만 더한다');
  const search = pop().querySelector('input'); search.value = '없는 이름'; search.dispatchEvent(new Event('input'));
  check(pop().textContent.includes('찾는 이름이 없습니다'), '찾는 이름이 없을 때를 알린다');
  search.value = '조사'; search.dispatchEvent(new Event('input'));
  item(pop(), '조사 담당').click(); await wait(120);
  const [m, a] = posts.slice(-2);
  check(m[0] === '/api/ui/v6/projects/7/members' && m[1].members.join() === 'owner,mate,agent-survey', '지금 명단에 더한다');
  check(a[0] === '/api/ui/v6/tasks/41' && ids(a[1].assignee).join() === 'agent-survey' && joined === 1 && !pop(), '더한 팀원에게 바로 맡기고 창을 닫는다');
  check(field.textContent.includes('조사 담당'), '담당 이름을 보인다');

  // 팀원 칸: 저장이 거절되면 되돌린다
  const cur = [{ member_id: 'mate', display_name: '이도윤' }];
  const teamCell = UI.pjvProjTeamControl(cur, list => UI.pjvSaveProjMembers(7, list), 'owner', { id: 7 });
  main.replaceChildren(teamCell); teamCell.click(); await wait(60);
  check(item(pop(), '조사 담당').querySelector('.pjv-agent-tag') && !pop().textContent.includes('쉬는 담당'), '팀원 고르기에도 에이전트가 있다');
  refuse = path => path.endsWith('/members') ? '초대한 사람을 빼는 것은 이 프로젝트를 만든 사람만 할 수 있습니다' : '';
  item(pop(), '이도윤').click(); await wait(80);
  check(on(item(pop(), '이도윤')) && said('이 프로젝트를 만든 사람만'), '팀원 저장이 거절되면 되돌린다');
  refuse = () => ''; item(pop(), '조사 담당').click(); await wait(80);
  check(posts.at(-1)[1].members.join() === 'mate,agent-survey' && on(item(pop(), '조사 담당')), '에이전트를 팀원으로 저장한다');
  await shut();

  // 새 프로젝트 · 리스트 폼
  const both = UI.memberPicker([], { agents: true }), only = UI.memberPicker(['agent-survey'], {});
  main.replaceChildren(both.box, only.box); await wait(60);
  check(both.box.textContent.includes('조사 담당에이전트') && !both.box.textContent.includes('쉬는 담당'), '폼에서도 에이전트를 고른다');
  check(!only.box.textContent.includes('조사 담당') && only.getSelected().join() === 'agent-survey', '사람만 고르는 곳에는 보이지 않고 이미 고른 값은 지우지 않는다');

  // 여러 줄을 골라 한 번에
  UI.pjvSelToggle('project', { id: 7 }, { reload: () => {} }); UI.pjvSelToggle('project', { id: 8 }, { reload: () => {} });
  const anchor = document.createElement('button'); anchor.textContent = '담당자'; main.replaceChildren(anchor);
  await UI.pjvBulkAssignee(anchor); await wait();
  check(item(pop(), '이도윤') && item(pop(), '조사 담당') && item(pop(), '팀원 지정').disabled, '프로젝트를 여러 개 고르면 구성원 전체가 나온다');
  item(pop(), '조사 담당').click();
  refuse = path => path.includes('/8/') ? '이 프로젝트를 볼 수 없습니다.' : '';
  item(pop(), '1명을 팀원으로 지정').click(); await wait(80);
  check(posts.slice(-2).every(([path, b]) => /projects\/[78]\/members$/.test(path) && b.members.join() === 'agent-survey') && said('1개를 바꿨고 1개는 바꾸지 못했습니다. 이 프로젝트를 볼 수 없습니다.'), '바꾸지 못한 까닭을 함께 적는다');
  refuse = () => '';

  // 공유 창
  UI.openProjectSharePopover(anchor, { id: 7, name: '예시', created_by: 'owner', invite_only: true, members: [{ member_id: 'mate' }] }); await wait(80);
  const share = document.querySelector('.pj-share');
  check(share.textContent.includes('이도윤') && !share.textContent.includes('쉬는 담당'), '공유 창이 이름을 보인다');
  const cand = [...share.querySelectorAll('.pn-share-row')].find(b => b.textContent.includes('조사 담당에이전트'));
  check(cand, '공유 창에서 에이전트를 초대할 수 있다');
  cand.click(); share.querySelector('.pn-share-save').click(); await wait(80);
  check(posts.at(-1)[0].endsWith('/projects/7/members') && posts.at(-1)[1].members.join() === 'mate,agent-survey', '초대한 에이전트를 팀원으로 저장한다');

  // 과업 창의 활동 줄: 담당을 이름으로 보인다
  const line = to => { const side = UI.pjvtmSide({ feed: [{ kind: 'event', field: 'assignee', label: '담당자', to, actor: 'owner', display_name: '김하늘', ts: new Date().toISOString() }] }, { id: 41 }, () => {}); main.replaceChildren(side); return side.querySelector('.pjv-tm-ev-txt'); };
  const said2 = line('["agent-survey","mate"]'); await wait(40);
  check(said2.textContent.trim() === '담당자 → 조사 담당, 이도윤', '여러 담당을 이름으로 적는다');
  check(line('mate').textContent.trim() === '담당자 → 이도윤' && line('gone-1').textContent.trim() === '담당자 → gone-1', '한 명만 저장된 이전 기록도 읽고, 명부에 없으면 저장된 값을 보인다');
  check(line(null).textContent.trim() === '담당자 해제' && line('[]').textContent.trim() === '담당자 해제', '담당을 모두 뺀 기록');

  // 명부는 함께 쓰고, 누가 들어오거나 멈추면 다시 읽는다
  const before = reads; people[2].active = false; await UI.refreshPeopleAvatars();
  const again = UI.pjvAssigneeControl({ id: 42, assignee: null }, [{ member_id: 'agent-survey', display_name: '조사 담당' }], () => {}, {});
  main.replaceChildren(again); again.click(); await wait(80);
  check(reads === before + 2 && !pop().textContent.includes('조사 담당'), '멈춘 에이전트는 열려 있던 화면에서도 빠진다');
}, style);
