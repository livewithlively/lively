// projects/detail-task-actions.ts — #1405 W2: detail-tasks.ts 분할 ①.
//  태스크 행의 **동작** 조각 — 하위작업 인라인 표시 · ⋯ 메뉴(이름변경·삭제) · 새 태스크 생성.
//  ⚠ 행 렌더(pjvTaskRow)와 그 몽키패치 IIFE 2개는 detail-tasks.ts 에 그대로 남는다 —
//   교체 순서·재수출 형태를 scripts/pjv-taskrow-monkeypatch.test.mjs 가 못박고 있어 배치를 바꾸면 안 된다.
import { api, el, toast } from '../core.js';
import { overlayBox } from '../learn.js';
import { pjvPopover } from './popover.js';
import { pjvReloadKeepScroll } from './state.js';
import { pjvPatchTask } from './task-controls.js';
import { pjvStatusMeta, pjvTaskStatusDefs } from './status.js';
import { statusMenuRow } from './proj-menu.js';
import { confirmDialog, promptDialog } from '../ui-primitives.js';
import { showRowMenu, type CtxRow } from '../v2/ctx-menu.js';
import { copyLinkRow, windowRow } from '../v2/ctx-registry.js';
import { rememberFirstPrompt, spawnSession, takeFirstPrompt } from '../v2/quick-session.js';   // #4084 — 세션 생성은 한 곳(생성 캐시·첫 지시 규약이 거기 묶여 있다)
import { openRouteMsg } from '../lib/open-route.js';
import { pickRunNode } from '../v2/node-pick.js';
import { runPrefs } from '../v2/run-prefs.js';
import { runAi } from '../v2/ai-connected.js';   // #6015 후속 — 고른 적 없으면 연결한 AI
import { touchText } from '../lib/touch-only.js';

// #4084 세션 = 태스크 — 세션 화면으로 간다. 보드는 새 셸 안의 액자로 떠 있으므로 주소는 **바깥 셸**이 연다
//  (context-map.ts 와 같은 'lively:open-route' 규약). 액자가 아니면(구 셸 단독) 제 주소를 바꾼다.
//  #4906 — 이 액자에서 만든 세션의 첫 지시는 **이 문서의 기억**에만 있다(셸 문서는 못 읽는다) — 메시지에 함께 올린다(lib/open-route.ts 머리말).
//   못 올렸으면 제자리에 되돌린다 — 아래 이 문서의 길(location.hash)이 쓴다.
function pjvOpenSessionRoute(sid: string): void {
  const href = '#/s/' + encodeURIComponent(sid);
  if (window.parent && window.parent !== window) {
    const first = takeFirstPrompt(sid);
    try { window.parent.postMessage(openRouteMsg(href, first), location.origin); return; }
    catch (_) { if (first) rememberFirstPrompt(sid, first); }
  }
  location.hash = href;
}

// #4084 — 이 태스크를 **맡은 새 세션**을 연다. 첫 지시는 서버가 «태스크 #<id> 진행해» + 본문으로 채우고, 세션 이름은
//  태스크 이름이 된다. 잇는 순간 태스크는 «진행 중», 세션이 일을 끝내면 «완료»로 바꾼다(v6/session-task.ts).
// #6023 — 열기 전에 «어느 컴퓨터에서 열까요»(v2/node-pick.ts). 고를 컴퓨터가 중앙뿐이면 묻지 않고 undefined(node 를 안 싣는다).
//  null = 그만두기. 띄울 AI 는 spawnSession 이 쓸 것과 같은 값(기억된 하네스 · 없으면 연결한 AI · 그것도 없으면 claude — runAi) — 그 AI 가 없는 컴퓨터는 잠근다.
async function pjvPickTaskNode(anchor, t) {
  const p = runPrefs();
  return pickRunNode(anchor || null, { title: '이 태스크로 세션 열기', name: String((t && t.name) || ''), harness: await runAi(p) });
}

// node: 이미 골랐으면 그 값(태스크 모달 — 창을 닫기 전에 묻는다) · 안 줬으면 여기서 묻는다(anchor 에 붙여).
async function pjvOpenTaskSession(projectId, t, reload, anchor?, picked?: string) {
  const node = picked !== undefined ? picked : await pjvPickTaskNode(anchor, t);
  if (node === null) return;                         // 창에서 그만뒀다
  const made = await spawnSession('', { projectId: Number(projectId), taskId: Number(t.id), ...(typeof node === 'string' ? { node } : {}) });
  if (!made) return;                                 // 이유는 spawnSession 이 toast 로 이미 말했다
  toast('이 태스크를 맡은 세션을 열었습니다.');
  pjvReloadKeepScroll(reload);
  pjvOpenSessionRoute(made.id);
}

// #4165 태스크 → 작업 공간(세션) 한 걸음 — 맡은 세션이 있으면 그리로(최근 것 먼저 — 서버 sessionsOfTasks 순서), 없으면 이
//  태스크로 새 세션을 연다. ⋯ 메뉴의 «맡은 세션으로 가기»/«세션 열기» 와 같은 길을 표의 호버 단추·허브 목록·태스크 모달이 함께 쓴다.
function pjvGoTaskWorkspace(projectId, t, reload, anchor?, picked?: string) {
  const sess = Array.isArray(t && t.sessions) ? t.sessions : [];
  if (sess.length) { pjvOpenSessionRoute(String(sess[0].id)); return; }
  void pjvOpenTaskSession(projectId, t, reload, anchor, picked);
}

// 더블클릭 → 하위 태스크 인라인 생성(클릭업식). 같은 행에 입력칸 1개만, Enter=생성, Esc/빈 blur=취소.
function pjvShowInlineSubtask(projectId, parentTask, subBox, reload) {
  const existing = subBox.querySelector('.pjv-subadd');
  if (existing) { const i = existing.querySelector('input'); if (i) i.focus(); return; }
  const input = el('input', { type: 'text', class: 'pjv-addrow-input', enterkeyhint: 'done', placeholder: touchText('하위 태스크 이름', '하위 태스크 이름을 적고 Enter (취소는 Esc)'), maxlength: '200' });
  const row = el('div', { class: 'pjv-subadd' }, input);
  subBox.append(row);
  setTimeout(() => input.focus(), 0);
  let busy = false;
  input.addEventListener('blur', () => { if (!input.value.trim()) row.remove(); });
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Escape') { input.value = ''; row.remove(); return; }
    if (e.key !== 'Enter') return;
    const name = input.value.trim(); if (!name || busy) return;
    busy = true; input.disabled = true;
    try { await api('/api/ui/v6/projects/' + projectId + '/tasks', { method: 'POST', body: JSON.stringify({ name, parent_task_id: parentTask.id }) }); pjvReloadKeepScroll(reload); /* 하위 추가 후 스크롤 보존(#459) */ }
    catch (err) { toast('추가하지 못했습니다. ' + err.message, true); input.disabled = false; busy = false; }
  });
}

/** 태스크 하나의 메뉴(#6565) — 줄의 ⋯ · 우클릭 · 타임라인 줄이 같은 행을 쓴다. open = 상세를 여는 길(배럴을 물지 않게 부르는 쪽이 준다). */
function pjvTaskMenuRows(projectId, t, o: { open: () => void; reload: () => void; addSub?: (() => void) | null; anchor?: HTMLElement | null }): CtxRow[] {
  const SEP: CtxRow = { label: '', sep: true };
  const name = String(t.name || t.title || '');
  const href = '#/projects2/t/' + t.id;
  const rows: CtxRow[] = [{ label: '상세 열기', icon: 'open', run: o.open }, ...windowRow(href), SEP];
  // #4084 세션 = 태스크 — 맡은 세션이 있으면 그리로 가는 길, 그리고 새 세션으로 이어 하는 길. 하위 태스크는 세션을 맡지 않는다.
  if (t.level !== 'subtask' && projectId != null) {
    const sess = Array.isArray(t.sessions) ? t.sessions : [];
    if (sess.length) rows.push({ label: '맡은 세션 열기', icon: 'term', hint: String(sess[0].label || '').slice(0, 18) || undefined, run: () => pjvOpenSessionRoute(String(sess[0].id)) });
    rows.push({ label: '새 세션 열기', icon: 'sessNew', run: () => { void pjvOpenTaskSession(projectId, t, o.reload, o.anchor || undefined); } }, SEP);
  }
  if (o.addSub) rows.push({ label: '하위 태스크 추가', icon: 'plus', run: o.addSub });
  rows.push({ label: '이름 바꾸기', icon: 'pen', run: () => { void promptDialog({ title: '태스크 이름', value: name }).then((v) => { if (v && v !== name) void pjvPatchTask(t.id, { name: v }, o.reload); }); } });
  rows.push(statusMenuRow(pjvTaskStatusDefs(projectId), t.status_raw, pjvStatusMeta(t.status).bucket, (status, raw) => { void pjvPatchTask(t.id, { status, status_raw: raw }, o.reload); }));
  rows.push(copyLinkRow(href), SEP, { label: '삭제', icon: 'trash', danger: true, run: () => { void pjvDeleteTask(t, o.reload); } });
  return rows;
}
// 행 오른쪽 끝 ⋯ — 우클릭도 이 단추를 대신 누른다(classic-ctx 의 ptask).
function pjvRowMore(projectId, t, depth, reload, onAddSub, open) {
  const btn = el('button', { class: 'pjv-trow-more', type: 'button', title: '더보기', 'aria-label': '태스크 메뉴' , glyph: '⋯' });
  btn.onclick = (e) => {
    e.stopPropagation();
    showRowMenu(btn, pjvTaskMenuRows(projectId, t, { open, reload, addSub: depth === 0 ? onAddSub : null, anchor: btn }),
      { title: String(t.name || t.title || ''), sub: t.level === 'subtask' ? '하위 태스크' : '태스크' });
  };
  return btn;
}

// 이름 바꾸기(줄의 연필 단추) — 앵커 아래 인라인 입력 팝오버. Enter 저장 / Esc·바깥클릭 취소.
function pjvRenameTask(anchor, t, reload) {
  const cur = t.name || t.title || '';
  const input = el('input', { type: 'text', class: 'pjv-rename-input', value: cur, maxlength: '200' });
  const close = pjvPopover(anchor, el('div', { class: 'pjv-menu pjv-rename-pop' }, input));
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const v = input.value.trim(); close(); if (v && v !== cur) pjvPatchTask(t.id, { name: v }, reload); }
  };
  setTimeout(() => { input.focus(); input.select(); }, 0);
}

// 삭제 — 확인 후 task_delete_v6. 하위 동반 삭제 경고. #/trash 복원 가능.
async function pjvDeleteTask(t, reload) {
  const nm = t.name || t.title || '이 태스크';
  const nSub = (t.subtasks || []).length;
  //  #3778 — «복원할 수 있습니다» 만으로는 거짓에 가깝다: 돌아오는 것은 **이름과 본문뿐**이다(체크리스트·댓글·시간 기록·태그·연결은
  //   지울 때 함께 사라지고 스냅샷이 없다). 무엇이 돌아오고 무엇이 안 돌아오는지를 그대로 말한다(#1582 — 잃는 것을 말한다).
  if (!await confirmDialog({
    title: '「' + nm + '」 태스크를 삭제할까요?', danger: true, confirmText: '삭제',
    message: '체크리스트, 댓글, 시간 기록, 태그, 연결이 함께 지워지고 되살릴 수 없습니다.' + (nSub ? ' 하위 태스크 ' + nSub + '개도 함께 삭제됩니다.' : ''),
    lines: ['이름과 본문은 휴지통의 [프로젝트] 탭에서 되살릴 수 있습니다.'],
  })) return;
  try {
    await api('/api/ui/v6/tasks/' + t.id + '/delete', { method: 'POST', body: JSON.stringify({}) });
    toast('태스크를 삭제했습니다. 이름과 본문은 휴지통에서 되살릴 수 있습니다.');
    pjvReloadKeepScroll(reload);  // 태스크 삭제 후 위로 튀지 않게 스크롤 보존(#459)
  } catch (e) { toast('태스크를 삭제하지 못했습니다. ' + e.message, true); }
}

// 태스크/하위 추가 폼 — 이름(필수)·설명(선택). parentTaskId 있으면 하위로 생성(parent_task_id).
function pjvAddTask(projectId, parentTaskId, reload) {
  const nameIn = el('input', { type: 'text', placeholder: parentTaskId ? '하위 태스크 이름' : '태스크 이름', maxlength: '200' });
  const descIn = el('textarea', { rows: '2', placeholder: '설명 (선택)', maxlength: '4000' });
  const saveBtn = el('button', { class: 'btn btn-primary', text: '추가' });
  const back = overlayBox(parentTaskId ? '하위 태스크 추가' : '새 태스크',
    el('div', { class: 'field' }, el('label', { class: 'field-label', text: '이름' }), nameIn),
    el('div', { class: 'field', style: 'margin-top:12px' }, el('label', { class: 'field-label', text: '설명 (선택)' }), descIn),
    el('div', { class: 'ov-actions' }, saveBtn, el('button', { class: 'btn btn-ghost', text: '취소', onclick: () => back.remove() })));
  setTimeout(() => nameIn.focus(), 0);
  const go = async () => {
    const name = nameIn.value.trim();
    if (!name) { nameIn.focus(); toast('이름을 입력하세요', true); return; }
    saveBtn.disabled = true;
    try {
      await api('/api/ui/v6/projects/' + projectId + '/tasks', { method: 'POST', body: JSON.stringify({
        name, description: descIn.value.trim() || undefined,
        parent_task_id: parentTaskId != null ? parentTaskId : undefined,
      }) });
      back.remove();
      toast(parentTaskId ? '하위 태스크를 추가했습니다' : '태스크를 추가했습니다');
      pjvReloadKeepScroll(reload);  // 태스크 추가 후 스크롤 보존(#459)
    } catch (e) { toast('태스크를 추가하지 못했습니다. ' + e.message, true); saveBtn.disabled = false; }
  };
  saveBtn.onclick = go;
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

export { pjvAddTask, pjvGoTaskWorkspace, pjvPickTaskNode, pjvRenameTask, pjvRowMore, pjvShowInlineSubtask, pjvTaskMenuRows };
