// projects/detail-hub-tasks.ts — 허브 «태스크» 위젯(#4135, 5판 시안 2026-09-25 원준).
//  프로젝트 탭 태스크 목록(detail-tasks.pjvTasksSection)의 **줄을 그대로** 쓴다 — 호버 체크박스·호버 동작(세션 열기·⋯)·다중 선택
//  플로팅 바·묶음 맨 밑 「＋ 태스크」 인라인 추가가 위젯에서도 똑같이 돈다. 위젯은 «어느 묶음을 어떤 열로» 만 정한다(detail-hub-model).
//   1×1  «내 것 · 열림» 한 묶음 · 이름 + 오른쪽 열 하나(팀 설정, 기본 담당자) · 「⚙ 보기」 팝아웃
//   1×N  진행 중 · 할 일 묶음(설정으로 묶기 없음/내 것) · 1칸 열 하나 · ⚙ 보기
//   2×1  «이번 주 마감» 한 묶음 · 담당자 · 마감일 · ⚙ 보기(완료 보기만)
//   3×1  열림(진행 중 → 할 일) · 담당자(이름까지) · 마감일 · 우선순위 · ⚙ 보기(완료 보기만)
//   2×2+ 도구 줄(묶기 · 담당자 · 마감 · 완료 보기) + 진행 중 · 할 일 · 3칸 폭은 이름까지 + 커스텀 필드
//   모달 도구 줄 + 찾기 · 모든 열(담당자 이름 · 마감일 · 우선순위 · 커스텀 필드) · 오른쪽 «한눈에»(진행 · 담당자별 · 마감 · 세션이 붙은 태스크)
//  ★ 줄 수를 자르지 않는다(2026-09-27 원준) — 많으면 **그 위젯 안에서 스크롤**. «… N개 더» 로 다른 화면에 보내지 않는다.
//  완료는 「완료 보기」 를 켜야 맨 끝 묶음으로 선다. 처음엔 꺼져 있고, 위젯과 모달이 한 값을 쓰며 이 브라우저에 남는다(#6950).
//  열 숨김은 프로젝트 탭과 같은 CSS 변수(columns.ts --pjv-w-*).
import { el, personFace } from '../core.js';
import { pjvPopover, pjvSwitchRow } from './popover.js';
import { type Fill, btn, footText, hubIcon, ring } from './detail-hub-kit.js';
import {
  TASK_COLS, TASK_COL_LABEL, TASKS_PREF_DEFAULT, TASKS_PREF_KEY, type TaskColKey, type TaskGroupDef, type TasksViewPref,
  assigneesOf, dueThisWeek, isOverdue, normalizeTasksPref, taskColsFor, taskGroupsFor, tasksFootText,
} from './detail-hub-model.js';

// 저장소에 쓰지 못한 값(막혔거나 가득 참) — 그동안은 이 값으로 그린다. 저장되면 비운다.
let unsaved: TasksViewPref | null = null;
function readPref(): TasksViewPref {
  if (unsaved) return unsaved;
  try { return normalizeTasksPref(JSON.parse(localStorage.getItem(TASKS_PREF_KEY) || 'null')); } catch (_) { return { ...TASKS_PREF_DEFAULT }; }
}
/** 바뀐 칸만 지금 저장된 값에 얹는다 — 다른 탭에서 바꾼 칸을 그릴 때 읽은 값으로 덮지 않는다. */
function writePref(patch: Partial<TasksViewPref>): void {
  const next = { ...readPref(), ...patch };
  try { localStorage.setItem(TASKS_PREF_KEY, JSON.stringify(next)); unsaved = null; } catch (_) { unsaved = next; }
}
// 2칸 이상 도구 줄의 필터 — 페이지 안에서만 산다(프로젝트별). 새로고침하면 «전체». q 는 모달에서만 쓴다.
type Tools = { assignee: string; due: 'all' | 'week' | 'over' | 'none'; q: string; sess: boolean };
const TOOLS: Map<number, Tools> = new Map();
const toolsOf = (pid: number): Tools => { let t = TOOLS.get(pid); if (!t) { t = { assignee: '', due: 'all', q: '', sess: false }; TOOLS.set(pid, t); } return t; };
// 위젯에서 「완료 보기」 를 막 켰다 — 다음에 그린 목록을 완료 묶음까지 내린다(작은 위젯은 그 묶음이 아래에 가려 켠 것이 안 보인다).
let revealDone = false;

/** 열 폭 — 프로젝트 탭 기본(96·92·112)보다 한 단 좁게. 3칸 폭 담당자는 이름까지라 넓게. 모달은 넉넉히. 숨긴 열은 0(격자 트랙이 사라진다).
 *  1·2칸 폭의 담당자는 얼굴만 보이므로 **얼굴 폭만큼**(max-content)이다 — 종전 52px 은 얼굴 20px 뒤에 32px 이 늘 비어, 맨 끝 칸 34px 과 합쳐
 *  얼굴이 빈자리 한가운데 서 있었다(원준 2026-09-30: «아바타 위치 너무 애매하고 그 오른쪽에 여백이 쓸데없이 있다»). 얼굴은 맨 끝 칸(호버 때 ⋯)
 *  바로 옆에 붙고, 남는 것은 줄의 오른쪽 가장자리뿐이라 여백으로 읽힌다. 줄마다 격자가 따로라 얼굴 둘인 줄은 그만큼 왼쪽으로 넓어진다. */
function colWidth(k: TaskColKey, w: number, modal: boolean): string {
  if (modal) return k === 'assignee' ? '150px' : k === 'due' ? '96px' : '108px';
  if (k === 'assignee') return w >= 3 ? '150px' : 'max-content';
  if (k === 'due') return '84px';
  return '100px';
}
/** 세그먼트 단추 한 벌 — 「⚙ 보기」 팝아웃의 한 줄. */
function seg<T extends string>(cur: T, opts: Array<[T, string]>, pick: (v: T) => void): HTMLElement {
  const box = el('span', { class: 'pjh-seg' });
  for (const [v, label] of opts) box.append(el('button', { type: 'button', class: v === cur ? 'on' : '', text: label, onclick: (e: Event) => { e.stopPropagation(); pick(v); } }));
  return box;
}

export const fillTasks: Fill = (ctx, f, body, foot, sub, acts) => {
  const { o, P, pid } = ctx;
  const tasks: any[] = P.tasks || [];
  const now = Date.now();
  const w = f.w, h = f.h;
  const modal = !!f.modal;
  const phone = modal && ctx.narrow;   // 좁은 화면의 모달 — 열은 담당자 얼굴 하나(이름·마감·우선순위는 태스크를 열어 본다)
  const hasSess = (t: any): boolean => Array.isArray(t.sessions) && t.sessions.length > 0;
  const pref = readPref();
  const tools = toolsOf(pid);
  const total = tasks.length, done = tasks.filter((t) => t.status === 'done').length;
  const open = () => ctx.openTool('tasks');
  const setPref = (patch: Partial<TasksViewPref>) => { writePref(patch); if (!modal && patch.done) revealDone = true; ctx.refreshGrid(); };

  // 머리 부제 — 5판: 2×1 «마감: 이번 주» · 3×1 «상태: 열림» · 그 밖 «완료 / 전체».
  const weekN = dueThisWeek(tasks, now).length;
  sub.textContent = (!modal && h <= 1 && w === 2) ? (weekN ? '마감: 이번 주' : '상태: 열림') : (!modal && h <= 1 && w >= 3) ? '상태: 열림' : (total ? done + ' / ' + total + ' 완료' : '');

  // 「⚙ 보기」 — 도구 줄이 없는 크기에만(1칸 폭은 글자가 많아 산만하다는 5판 코멘트 · 2×1·3×1 은 도구 줄을 세울 높이가 없다).
  //  묶기 · 필터 · 오른쪽 열은 1칸 폭의 것이라 거기서만, 완료 보기는 어디서나.
  const toolsRow = modal || (w >= 2 && h >= 2);
  if (!toolsRow) {
    const cfg = el('button', { class: 'pjh-hbtn', type: 'button', title: w <= 1 ? '보기 설정(묶기, 필터, 오른쪽 열, 완료 보기)' : '보기 설정(완료 보기)', 'aria-label': '보기 설정' }, hubIcon('sliders', 15));   // #5630 — 글자 «보기» 대신 아이콘
    cfg.onclick = (e) => {
      e.stopPropagation();
      const menu = el('div', { class: 'pjv-menu pjh-pop' });
      const close = pjvPopover(cfg, menu, { align: 'right' });
      const apply = (patch: Partial<TasksViewPref>) => { close(); setPref(patch); };
      menu.append(el('div', { class: 'pjh-pop-h', text: '보기 설정' }));
      if (w <= 1) {
        menu.append(el('div', { class: 'pjh-pop-r' }, el('span', { text: '묶기' }), seg(pref.group, [['status', '상태'], ['none', '없음']], (v) => apply({ group: v }))),
          el('div', { class: 'pjh-pop-r' }, el('span', { text: '필터' }), seg(pref.filter, [['all', '전체'], ['mine', '내 것']], (v) => apply({ filter: v }))),
          el('div', { class: 'pjh-pop-r' }, el('span', { text: '오른쪽 열' }), seg(pref.col, TASK_COLS.map((k) => [k, TASK_COL_LABEL[k]] as [TaskColKey, string]), (v) => apply({ col: v }))));
      }
      menu.append(pjvSwitchRow('완료 보기', () => pref.done, (v) => apply({ done: v }), () => { /* apply 가 닫고 다시 그린다 */ }));
    };
    acts.prepend(cfg);
  }

  if (!total) {
    body.append(el('div', { class: 'pjh-stat', style: 'padding:6px 2px', text: '아직 태스크가 없습니다. 아래 ＋ 태스크로 첫 할 일을 적으세요.' }));
  }

  // 묶음 — 크기·설정으로 정하고(순수 모델), 2칸 이상 도구 줄의 필터(담당자·마감)를 그 위에 얹는다. 모달은 찾기까지.
  let groups: TaskGroupDef[] = taskGroupsFor(tasks, w, h, modal ? { ...pref, filter: 'all' } : pref, ctx.meId, now);
  const weekIds = new Set(dueThisWeek(tasks, now).map((t) => String(t.id)));
  const byAssignee = (t: any) => !tools.assignee || (tools.assignee === 'me' ? assigneesOf(t).includes(ctx.meId) : tools.assignee === 'none' ? !assigneesOf(t).length : assigneesOf(t).includes(tools.assignee));
  const byDue = (t: any) => tools.due === 'all' ? true : tools.due === 'week' ? weekIds.has(String(t.id)) : tools.due === 'over' ? isOverdue(t, now) : !t.due_date;
  const q = modal ? tools.q.trim().toLowerCase() : '';
  const byQ = (t: any) => !q || String(t.name || '').toLowerCase().includes(q);
  const bySess = (t: any) => !(modal && tools.sess) || hasSess(t);
  if (toolsRow) groups = groups.map((g) => ({ ...g, tasks: g.tasks.filter((t) => byAssignee(t) && byDue(t) && byQ(t) && bySess(t)) }));
  // 줄 수를 자르지 않는다 — 넘치면 목록 안에서 스크롤(37-projects-hub.css .pjv-tasks-body).
  const caps = groups.map((g) => g.tasks.length);
  const listed = groups.flatMap((g) => g.tasks);
  // 열 — 위젯: 보이는 줄에 값이 하나도 없는 열(마감일·우선순위)은 머리도 세우지 않는다. 1칸 폭은 고른 열 그대로. 모달: 전부(비어 있어도 그 자리에서 채울 수 있게).
  const hasVal = (k: TaskColKey) => k === 'assignee' || listed.some((t: any) => k === 'due' ? !!t.due_date : !!t.priority);
  const cols: TaskColKey[] = phone ? ['assignee'] : modal ? [...TASK_COLS] : taskColsFor(w, pref).filter((k) => w <= 1 || hasVal(k));
  const shown = listed.length;
  // 담당자 이름 — 프로젝트 구성원 목록에 없는 담당자는 명부 이름(ctx.memberName)으로 채워 넘긴다(아니면 줄에 id 가 선다).
  const known = new Set((o.members || []).map((m) => String(m.member_id)));
  const allAssignees = [...new Set(tasks.flatMap((t) => assigneesOf(t)))].filter(Boolean);
  const extraMembers = allAssignees.filter((id) => !known.has(id)).map((id) => ({ member_id: id, display_name: ctx.memberName(id) }));
  const members = extraMembers.length ? [...(o.members || []), ...extraMembers] : undefined;

  if (toolsRow) {
    const chip = (k: string, v: string, onclick: (b: HTMLElement) => void) => {
      const c = el('button', { class: 'pjh-chip', type: 'button' }, k + ' ', el('b', { text: v }), hubIcon('chev', 11));
      c.onclick = (e) => { e.stopPropagation(); onclick(c); };
      return c;
    };
    const menuOf = (anchor: HTMLElement, items: Array<[string, string]>, cur: string, pick: (v: string) => void) => {
      const menu = el('div', { class: 'pjv-menu' });
      const close = pjvPopover(anchor, menu);
      for (const [v, label] of items) menu.append(el('button', { class: 'pjv-menu-item' + (v === cur ? ' sel' : ''), type: 'button', text: label, onclick: (e: Event) => { e.stopPropagation(); close(); pick(v); } }));
    };
    const memberItems: Array<[string, string]> = [['', '전체'], ...(ctx.meId ? [['me', '내 것'] as [string, string]] : []),
      ...(members || o.members || []).map((m: any) => [String(m.member_id), String(m.display_name || m.member_id)] as [string, string]), ['none', '담당자 없음']];
    const assigneeLabel = !tools.assignee ? '전체' : tools.assignee === 'me' ? '내 것' : tools.assignee === 'none' ? '담당자 없음' : ctx.memberName(tools.assignee);
    const dueLabel = { all: '전체', week: '이번 주', over: '지남', none: '없음' }[tools.due];
    const row = el('div', { class: 'pjh-tools' },
      chip('묶기', pref.group === 'status' ? '상태' : '없음', (b) => menuOf(b, [['status', '상태'], ['none', '없음']], pref.group, (v) => setPref({ group: v as TasksViewPref['group'] }))),
      chip('담당자', assigneeLabel, (b) => menuOf(b, memberItems, tools.assignee, (v) => { tools.assignee = v; ctx.refreshGrid(); })),
      chip('마감', dueLabel, (b) => menuOf(b, [['all', '전체'], ['week', '이번 주'], ['over', '지남'], ['none', '없음']], tools.due, (v) => { tools.due = v as Tools['due']; ctx.refreshGrid(); })));
    const doneChip = el('button', { class: 'pjh-chip' + (pref.done ? ' on' : ''), type: 'button', 'aria-pressed': String(pref.done), title: '끝낸 태스크도 목록에 편다' }, pref.done ? hubIcon('check', 11) : null, '완료 보기 ', el('b', { text: String(done) }));
    doneChip.onclick = () => setPref({ done: !pref.done });
    row.append(doneChip);
    if (modal) {
      const find = el('input', { type: 'search', class: 'pjh-search-in', placeholder: '이름으로 찾기…', value: tools.q }) as HTMLInputElement;
      let timer: any = null;
      find.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { tools.q = find.value; ctx.refreshGrid(); }, 260); });
      row.append(el('label', { class: 'pjh-search pjh-tools-find' }, hubIcon('search', 13), find));
      if (tools.q) setTimeout(() => { const n = document.querySelector('.pjh-modal .pjh-tools-find input') as HTMLInputElement | null; if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 0);
      if (tools.assignee || tools.due !== 'all' || tools.q || tools.sess) row.append(el('button', { class: 'pjh-kn-link', type: 'button', text: '필터 지우기', onclick: () => { tools.assignee = ''; tools.due = 'all'; tools.q = ''; tools.sess = false; ctx.refreshGrid(); } }));
    }
    body.append(row);
  }

  let listEl: HTMLElement;
  if (o.tasksList) {
    const sec = o.tasksList({
      chrome: false, groups, cap: caps, onMore: open, noMore: true, members,
      rowOpts: { assigneeNames: !phone && (modal || w >= 3), doneSubs: pref.done },
      fields: !phone && (modal || (w >= 3 && h >= 2)) ? (P.fields || []) : [],   // 커스텀 필드 열은 3×2 이상·모달에서만 — 좁은 폭에선 이름을 먹는다
    });
    for (const k of TASK_COLS) sec.style.setProperty('--pjv-w-' + k, cols.includes(k) ? (phone ? (k === 'assignee' ? 'max-content' : '52px') : colWidth(k, w, modal)) : '0px');
    sec.style.setProperty('--pjv-name-min', phone ? '120px' : modal ? '320px' : w <= 1 ? '90px' : w === 2 ? '150px' : '200px');
    // 담당자 열이 얼굴 폭(max-content)일 때: 머리 줄의 «담당자» 글자는 얼굴보다 넓어 트랙 시작이 얼굴보다 왼쪽에 선다 —
    //  글자를 오른쪽에 붙여 얼굴 열과 오른쪽 끝을 맞춘다(37-projects-hub.css .pjv-asg-tight).
    sec.classList.toggle('pjv-asg-tight', cols.includes('assignee') && (phone || colWidth('assignee', w, modal) === 'max-content'));
    const scroller = (sec.querySelector('.pjv-tasks-body') as HTMLElement | null) || sec;
    scroller.setAttribute('data-mscroll', 'tasks');
    if (!modal && revealDone) {
      revealDone = false;
      requestAnimationFrame(() => { const last = scroller.lastElementChild; if (last) scroller.scrollTop += last.getBoundingClientRect().top - scroller.getBoundingClientRect().top; });
    }
    listEl = sec;
  } else {
    listEl = el('div', { class: 'pjh-stat', text: '태스크 목록을 표시할 수 없습니다.' });
  }

  if (!modal) {
    body.append(listEl);
    foot.append(footText(tasksFootText(tasks, w, h, shown, now, shown)), btn('태스크', 'btn-ghost', open));
    return;
  }

  // ── 모달 — 위 «한눈에» 띠(진행 · 담당자별 · 마감 · 세션 — 누르면 그걸로 거른다) + 아래 목록(모든 열, 전폭).
  //   오른쪽 레일로 뒀더니 목록 폭이 600px 로 줄어 이름이 잘렸다(화면 폭 ≈ 1000) — 목록이 주인이라 요약은 위 띠로. ──
  const openList = tasks.filter((t) => t.status !== 'done');
  const inprog = openList.filter((t) => t.status === 'in_progress').length;
  const over = openList.filter((t) => isOverdue(t, now)).length;
  const noDue = openList.filter((t) => !t.due_date).length;
  const byPerson = allAssignees.map((id) => ({ id, n: openList.filter((t) => assigneesOf(t).includes(id)).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  const unassigned = openList.filter((t) => !assigneesOf(t).length).length;
  const withSess = openList.filter(hasSess);
  const setAssignee = (v: string) => { tools.assignee = tools.assignee === v ? '' : v; ctx.refreshGrid(); };
  const setDue = (v: Tools['due']) => { tools.due = tools.due === v ? 'all' : v; ctx.refreshGrid(); };
  const sumChip = (label: any, n: number | string, on: boolean, pick: () => void, tone = ''): HTMLElement =>
    el('button', { class: 'pjh-sum-c' + (on ? ' on' : '') + (tone ? ' ' + tone : ''), type: 'button', 'aria-pressed': String(on), onclick: pick }, el('span', { class: 'pjh-sum-k' }, label), el('b', { text: String(n) }));
  const strip = el('div', { class: 'pjh-sum' },
    el('div', { class: 'pjh-sum-g prog' }, ring(total ? done / total : 0, 40, 6),
      el('div', {}, el('div', { class: 'pjh-sum-big' }, String(done), el('small', { text: ' / ' + total + ' 끝냄' })), el('div', { class: 'pjh-rail-fine', text: '진행 중 ' + inprog + ' · 할 일 ' + (openList.length - inprog) }))),
    el('div', { class: 'pjh-sum-g' }, el('div', { class: 'pjh-rail-h', text: '담당자 · 열린 태스크' }), el('div', { class: 'pjh-sum-row' },
      ...byPerson.map((x) => sumChip(el('span', { class: 'pjh-rail-who' }, personFace(x.id, 'pjv-ava', ctx.memberName(x.id)), ctx.memberName(x.id)), x.n, tools.assignee === x.id, () => setAssignee(x.id))),
      unassigned ? sumChip('없음', unassigned, tools.assignee === 'none', () => setAssignee('none')) : null)),
    el('div', { class: 'pjh-sum-g' }, el('div', { class: 'pjh-rail-h', text: '마감' }), el('div', { class: 'pjh-sum-row' },
      sumChip('지남', over, tools.due === 'over', () => setDue('over'), over ? 'danger' : ''),
      sumChip('이번 주', weekIds.size, tools.due === 'week', () => setDue('week')),
      sumChip('없음', noDue, tools.due === 'none', () => setDue('none')))),
    el('div', { class: 'pjh-sum-g' }, el('div', { class: 'pjh-rail-h', text: '세션' }), el('div', { class: 'pjh-sum-row' },
      sumChip(el('span', { class: 'pjh-rail-who' }, hubIcon('term', 12), '붙은 태스크'), withSess.length, tools.sess, () => { tools.sess = !tools.sess; ctx.refreshGrid(); }))));
  body.append(strip, el('div', { class: 'pjh-mmain' }, listEl));
  foot.append(footText(phone ? '보이는 줄 ' + shown + ' · 열림 ' + openList.length + ' · 완료 ' + done + (pref.done ? '' : ' 접힘')
    : '보이는 줄 ' + shown + ' · 열림 ' + openList.length + ' · 마감 지남 ' + over + ' · 완료 ' + done + (pref.done ? '' : ' 는 접힘') + '. 줄을 누르면 태스크가 열립니다'));
};
