// projects/task-controls.ts — #1313 R31: web/projects.ts 분해 ②.
//  태스크 행·모달의 **인라인 편집 컨트롤** — 상태(커스텀/네이티브) · 담당자(다중) · 마감일 · 우선순위 와
//  그 저장 경로(pjvPatchTask=재페인트 / pjvSaveTask=조용히), 프로젝트 팀원 저장(pjvSaveProjMembers).
//  담당 고르기 창(openAssigneeMenu)은 과업 줄과 과업 창이 함께 쓴다. 고를 구성원은 people-pick.ts 가 정한다.
import { api, el, loadPeopleAvatars, personDisplayName, personFace, toast } from '../core.js';
import { pjvIcon } from './icons.js';
import { canPick, joinProject, matchesName, memberDirectory, personName, pickRow, type Person } from './people-pick.js';
import { pjvPopover } from './popover.js';
import { PJV_PRIORITY, PJV_PRIORITY_ORDER, PJV_STATUS_CATS, PJV_STATUS_ORDER, PJV_TASK_STATUS, pjvCustomStatusDot, pjvFmtDate, pjvIsOverdue, pjvNativeStatusOf, pjvResolveStatusDef, pjvStatusIcon, pjvStatusIconBtn, pjvStatusIconStd, pjvStatusMeta, pjvTaskStatusDefs } from './status.js';
import { pjvReloadKeepScroll } from './state.js';

// 필드 패치 — task_update_v6 호출 후 전체 재페인트. 실패 시 토스트.
async function pjvPatchTask(taskId, patch, reload) {
  try {
    await api('/api/ui/v6/tasks/' + taskId, { method: 'POST', body: JSON.stringify(patch) });
    pjvReloadKeepScroll(reload);  // 태스크/하위태스크 상태·필드 변경 후 스크롤 보존(#358)
  } catch (e) { toast('수정하지 못했습니다. ' + e.message, true); }
}

// 상태 점(클릭→메뉴) — #731 프로젝트 행(pjvProjStatusDot)과 동일한 디자인으로 통일. 소속(루트 프로젝트) 리스트가
//  커스텀 상태면 그 상태들(색·이름·아이콘·진행 파이)을 그대로 제시하고, 아니면 네이티브 3단계(할 일/진행 중/완료).
//  projectId = 루트 프로젝트 id(태스크는 list_id 가 없어 이걸로 소속 리스트 커스텀 상태를 해소, pjvTaskStatusDefs).
function pjvStatusControl(t, reload, projectId?) {
  const defs = pjvTaskStatusDefs(projectId);
  if (defs) {
    const cur = pjvResolveStatusDef(t.status_raw, t.status, defs) || defs[0];
    const btn = el('button', { class: 'pjv-status-btn', type: 'button',
      title: '상태: ' + cur.label, 'aria-label': '상태 ' + cur.label }, pjvStatusIcon(cur.category, cur.color, cur.frac));
    btn.onclick = (e) => {
      e.stopPropagation();
      const menu = el('div', { class: 'pjv-menu' });
      const close = pjvPopover(btn, menu);
      for (const cat of PJV_STATUS_CATS) {
        for (const d of defs.filter((x) => x.category === cat.key)) {
          const isCur = d.key === cur.key;
          const item = el('button', { class: 'pjv-menu-item' + (isCur ? ' sel' : ''), type: 'button' },
            pjvCustomStatusDot(d, 'sm'), el('span', { text: d.label }));
          item.onclick = () => { close(); if (!isCur) pjvPatchTask(t.id, { status: pjvNativeStatusOf(d.category), status_raw: d.key }, reload); };
          menu.append(item);
        }
      }
    };
    return btn;
  }
  const meta = pjvStatusMeta(t.status);
  const btn = pjvStatusIconBtn(pjvStatusIconStd(meta.bucket), { title: '상태: ' + meta.label, 'aria-label': '상태 ' + meta.label });
  btn.onclick = (e) => {
    e.stopPropagation();
    const menu = el('div', { class: 'pjv-menu' });
    const close = pjvPopover(btn, menu);
    for (const key of PJV_STATUS_ORDER) {
      const m = PJV_TASK_STATUS[key];
      const sel = meta.bucket === key;
      const item = el('button', { class: 'pjv-menu-item' + (sel ? ' sel' : ''), type: 'button' },
        pjvStatusIconStd(key, 'sm'),
        el('span', { text: m.label }));
      item.onclick = () => { close(); if (!sel) pjvPatchTask(t.id, { status: key, status_raw: null }, reload); };
      menu.append(item);
    }
  };
  return btn;
}

// 담당자(아바타/이니셜, 클릭→프로젝트 팀원 선택 + '담당 없음').

// 담당자 다중 지정 — assignee 컬럼에 JSON 배열(["yoon","jang"]) 저장. 단일 문자열("yoon")은 레거시로 하위호환.
//  서버는 assignee 를 검증없이 문자열 그대로 저장하고 SQL 필터도 없어, 배열 직렬화만으로 다중이 된다(조인테이블 불요).
function pjvAssignees(t) {
  const a = t && t.assignee;
  if (a == null) return [];
  if (Array.isArray(a)) return a.filter(Boolean);
  const s = String(a).trim();
  if (!s) return [];
  if (s[0] === '[') { try { const arr = JSON.parse(s); return Array.isArray(arr) ? arr.filter(Boolean) : [s]; } catch (_) { return [s]; } }
  return [s];
}
function pjvAssigneeWrite(ids) {
  const a = [...new Set((ids || []).filter(Boolean))];
  return a.length ? JSON.stringify(a) : null;
}
// 저장만(전체 reload 없이) — 다중 토글 중 메뉴를 닫지 않으려고 낙관적 갱신 + 백그라운드 저장. 저장하지 못하면 알리고 null 을 준다.
function pjvSaveTask(taskId, patch): Promise<any> {
  return api('/api/ui/v6/tasks/' + taskId, { method: 'POST', body: JSON.stringify(patch) })
    .then((d) => d || {}, (e) => { toast('수정하지 못했습니다. ' + e.message, true); return null; });
}

export interface AssigneeOpts {
  /** 고른 담당을 저장한다. null 을 돌려주면 저장하지 못한 것이라 화면을 마지막 담당으로 되돌린다. 저장할 것이 없으면(새 과업의 초안) 아무것도 돌려주지 않는다. */
  save: (patch: { assignee: string | null }) => Promise<any> | void;
  /** 담당 표시를 다시 그린다. */
  paint: () => void;
  /** 과업이 속한 프로젝트. 있으면 이 창에서 팀원을 더할 수 있다. */
  projectId?: number | null;
  /** 팀원을 더해 저장한 뒤 부른다(팀원을 보여 주는 다른 자리를 맞춘다). */
  joined?: () => void;
}

/** 담당 고르기 창 — 팀원(사람 · 에이전트)을 켜고 끈다. 팀원이 아닌데 맡고 있는 쪽도 보여 뺄 수 있다. */
function openAssigneeMenu(btn: HTMLElement, t: any, members: any[], o: AssigneeOpts): void {
  const menu = el('div', { class: 'pjv-menu pjv-asg-menu' }) as HTMLElement;
  const close = pjvPopover(btn, menu);
  let people: Person[] = [];
  let kept = t.assignee ?? null;   // 서버가 받은 마지막 담당
  let saving: Promise<unknown> = Promise.resolve();   // 빠르게 여러 명을 누르면 누른 순서대로 저장한다
  const known = (id: string, name?: string | null): Person => people.find((m) => m.id === id) || { id, display_name: name || personDisplayName(id) || id };

  const set = (ids: string[]): Promise<unknown> => {
    const next = pjvAssigneeWrite(ids);
    t.assignee = next; o.paint(); draw();
    saving = saving.then(() => o.save({ assignee: next })).then((r) => {
      if (r !== null) { kept = next; return; }
      if (t.assignee === next) { t.assignee = kept; o.paint(); draw(); }
    });
    return saving;
  };
  const toggle = (id: string): void => { const ids = pjvAssignees(t); void set(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]); };

  function draw(): void {
    const ids = pjvAssignees(t);
    const none = el('button', { class: 'pjv-menu-item' + (ids.length ? '' : ' sel'), type: 'button' },
      el('span', { class: 'pjv-cell-ph sm', text: '∅' }), el('span', { text: '담당 없음' })) as HTMLButtonElement;
    none.onclick = (e) => { e.stopPropagation(); void set([]); };
    const team = members.map((m) => known(String(m.member_id), m.display_name));
    const outside = ids.filter((id) => !team.some((m) => m.id === id)).map((id) => known(id));
    const rows = [...outside, ...team].filter((m) => canPick(m) || ids.includes(m.id)).map((m) => pickRow(m, ids.includes(m.id), () => toggle(m.id)));
    const add = o.projectId ? el('button', { class: 'pjv-menu-item pjv-asg-add', type: 'button' },
      el('span', { class: 'pjv-cell-ph sm', glyph: '＋' }), el('span', { text: '팀원 추가' })) as HTMLButtonElement : null;
    if (add) add.onclick = (e) => { e.stopPropagation(); drawAdd(); };
    menu.replaceChildren(...[none, ...rows, rows.length || add ? null : el('div', { class: 'pjv-menu-empty', text: '팀원이 없습니다' }), add].filter(Boolean) as HTMLElement[]);
  }

  /** 팀원이 아닌 구성원을 팀원으로 넣고 바로 맡긴다. */
  function drawAdd(): void {
    const search = el('input', { type: 'text', class: 'pjv-team-search', placeholder: '이름으로 찾기', 'aria-label': '추가할 팀원 찾기', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
    const back = el('button', { class: 'pjv-menu-item pjv-asg-back', type: 'button' }, el('span', { class: 'pjv-cell-ph sm', glyph: '‹' }), el('span', { text: '담당자' })) as HTMLButtonElement;
    back.onclick = (e) => { e.stopPropagation(); draw(); };
    const list = el('div', { class: 'pjv-team-list' }) as HTMLElement;
    const paintList = (): void => {
      const rows = people.filter((m) => canPick(m) && !members.some((x) => String(x.member_id) === m.id) && matchesName(m, search.value)).map((m) => pickRow(m, false, async () => {
        for (const b of list.querySelectorAll('button')) (b as HTMLButtonElement).disabled = true;
        if (!await joinProject(Number(o.projectId), m.id)) { paintList(); return; }
        if (!members.some((x) => String(x.member_id) === m.id)) members.push({ member_id: m.id, display_name: personName(m) });
        await set([...pjvAssignees(t), m.id]);
        if (o.joined) { close(); o.joined(); }
      }));
      list.replaceChildren(...(rows.length ? rows : [el('div', { class: 'pjv-menu-empty', text: search.value.trim() ? '찾는 이름이 없습니다' : '추가할 구성원이 없습니다' })]));
    };
    search.addEventListener('input', paintList);
    menu.replaceChildren(back, el('div', { class: 'pjv-team-searchwrap' }, search), list);
    paintList();
    setTimeout(() => search.focus(), 0);
  }

  draw();
  memberDirectory().then((all) => { people = all; if (!menu.querySelector('.pjv-asg-back')) draw(); })
    .catch((e) => toast('구성원 목록을 불러오지 못했습니다. ' + e.message, true));
}

// 담당자 셀(다중) — 페이스파일 아바타(최대 3 + N) / 빈 아이콘. 누르면 담당 고르기 창.
//  opts.names(#4135 허브 3칸 폭) — 담당자가 한 사람이면 얼굴 옆에 이름까지. 좁은 자리(프로젝트 탭·허브 1~2칸)는 얼굴만(5판 시안).
function pjvAssigneeControl(t, members, save: AssigneeOpts['save'], opts: { names?: boolean; projectId?: number | null; joined?: () => void } = {}) {
  const nameOf = (id) => { const m = members.find((x) => x.member_id === id); return (m && m.display_name) || personDisplayName(id) || id; };
  const btn = el('button', { class: 'pjv-cell-btn', type: 'button', title: '담당자' });
  function render() {
    const ids = pjvAssignees(t);
    btn.className = 'pjv-cell-btn' + (ids.length ? '' : ' empty');
    if (ids.length) {
      const faces = el('span', { class: 'pjv-asg-faces' });
      for (const id of ids.slice(0, 3)) faces.append(personFace(id, 'pjv-ava', nameOf(id)));
      if (ids.length > 3) faces.append(el('span', { class: 'pjv-ava pjv-ava-more', text: '+' + (ids.length - 3) }));
      btn.replaceChildren(faces);
      if (opts.names && ids.length === 1) btn.append(el('span', { class: 'pjv-asg-name', text: nameOf(ids[0]) }));
    } else {
      btn.replaceChildren(pjvIcon('assignee'));
    }
  }
  btn.onclick = (e) => { e.stopPropagation(); openAssigneeMenu(btn, t, members, { save, paint: render, projectId: opts.projectId, joined: opts.joined }); };
  render();
  if (opts.names && pjvAssignees(t).some((id) => nameOf(id) === id)) void loadPeopleAvatars().then(render);   // 명부가 아직 안 왔으면 온 뒤 이름으로 바꾼다
  return btn;
}

// 마감일(YYYY-MM-DD, 표시는 m/d). 클릭→날짜입력 + 지우기.
function pjvDueControl(t, apply) {
  const overdue = pjvIsOverdue(t);
  const btn = el('button', { class: 'pjv-cell-btn' + (t.due_date ? '' : ' empty'), type: 'button', title: '마감일' });
  btn.append(t.due_date
    ? el('span', { class: 'pjv-due-text' + (overdue ? ' overdue' : ''), text: pjvFmtDate(t.due_date) })
    : pjvIcon('due'));
  btn.onclick = (e) => {
    e.stopPropagation();
    const input = el('input', { type: 'date', class: 'pjv-date-input', value: t.due_date || '' });
    const wrap = el('div', { class: 'pjv-menu pjv-date-pop' }, input,
      t.due_date ? el('button', { class: 'pjv-menu-item danger', type: 'button', text: '마감일 지우기',
        onclick: () => { close(); apply({ due_date: null }); } }) : null);
    const close = pjvPopover(btn, wrap);
    setTimeout(() => { input.focus(); if (input.showPicker) { try { input.showPicker(); } catch (_) { /* noop */ } } }, 0);
    input.onchange = () => { const v = input.value || null; close(); apply({ due_date: v }); };
  };
  return btn;
}

// 우선순위(깃발, 색상). 클릭→긴급/높음/보통/낮음/없음.
function pjvPriorityControl(t, apply) {
  const m = t.priority ? PJV_PRIORITY[t.priority] : null;
  const btn = el('button', { class: 'pjv-cell-btn' + (m ? '' : ' empty'), type: 'button', title: '우선순위' });
  btn.append(m
    ? el('span', { class: 'pjv-flag ' + m.cls }, el('span', { class: 'pjv-flag-glyph', glyph: '⚑' }), el('span', { class: 'pjv-flag-label', text: m.label }))
    : pjvIcon('priority'));
  btn.onclick = (e) => {
    e.stopPropagation();
    const menu = el('div', { class: 'pjv-menu' });
    const close = pjvPopover(btn, menu);
    for (const key of PJV_PRIORITY_ORDER) {
      const pm = PJV_PRIORITY[key];
      const sel = t.priority === key;
      const item = el('button', { class: 'pjv-menu-item' + (sel ? ' sel' : ''), type: 'button' },
        el('span', { class: 'pjv-flag ' + pm.cls }, el('span', { class: 'pjv-flag-glyph', glyph: '⚑' })),
        el('span', { text: pm.label }));
      item.onclick = () => { close(); if (!sel) apply({ priority: key }); };
      menu.append(item);
    }
    const none = el('button', { class: 'pjv-menu-item' + (!t.priority ? ' sel' : ''), type: 'button' },
      el('span', { class: 'pjv-cell-ph sm', text: '∅' }), el('span', { text: '없음' }));
    none.onclick = () => { close(); if (t.priority) apply({ priority: null }); };
    menu.append(none);
  };
  return btn;
}

// ── 프로젝트 팀원 저장(#1404) — 프로젝트 행과 상세 화면이 같은 저장 경로를 쓴다. 여러 프로젝트를 한 번에 고칠 때는 selection.ts 가 건마다 저장하고 실패를 모아 알린다. ──
//  소유는 R36 까지 projects/board.ts 였지만 board 는 이걸 **호출하지 않았다**(정의·재수출만). 읽는 쪽이
//  배럴(../projects.js)을 되짚는 사유로만 남아 있던 셈이다. 본문이 api+toast 뿐인 저장 경로라 인라인 편집의
//  저장 경로(pjvPatchTask·pjvSaveTask)와 같은 자리가 맞고, 소비자 모두 이미 이 모듈을 직결하므로 새 간선은 0.
//  저장하지 못하면 알리고 false 를 준다. 부른 쪽은 화면을 마지막 명단으로 되돌린다.
function pjvSaveProjMembers(id, ids): Promise<boolean> {
  return api('/api/ui/v6/projects/' + id + '/members', { method: 'POST', body: JSON.stringify({ members: ids }) })
    .then(() => true, (e) => { toast('팀원을 저장하지 못했습니다. ' + e.message, true); return false; });
}

export {
  openAssigneeMenu,
  pjvAssigneeControl,
  pjvAssignees,
  pjvAssigneeWrite,
  pjvDueControl,
  pjvPatchTask,
  pjvPriorityControl,
  pjvSaveProjMembers,
  pjvSaveTask,
  pjvStatusControl,
};
