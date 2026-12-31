// 「애자일」 앱의 계획 · 백로그와 들머리(#5975). 목표 → 계획 → 실행 가운데 «계획» 층을 사람이 보고 적는 자리다.
//  프로젝트 · 태스크는 세션이 저절로 만드는 실행 기록이라 «이번 주에 무엇을 끝내기로 했나» 가 거기서는 보이지 않는다.
//  그 약속(계획 항목)과 날마다의 스크럼 · 주기 끝의 회고를 에이전트 기록의 도구(server/plan.ts)에 두고, 이 화면이 읽고 쓴다.
//  에이전트도 같은 도구로 같은 표에 적는다 — 화면에는 사람과 나란히 선다.
//
//  화면(주소가 정본)
//   · `#/agile`            계획 — 주기 하나의 계획 항목. `?c=<주기>` · `?v=board|table|people|goals`(보기 방식) · `?i=<항목>`(가운데 모달) · `?new=item`(새 항목 모달) · `?new=cycle`
//   · `#/agile/scrum`      스크럼 — 팀 보기(요일별 · 일 이어 보기) / 내 스크럼 쓰기. `?on=<날>`(그 날이 든 주) · `?d=<날>`(그 날 쓰기)
//   · `#/agile/retro`      회고 — 주기 하나의 Keep · Problem · Try. `?c=<주기>`
//   · `#/agile/backlog`    백로그(#6639) — 아직 주기에 넣지 않은 일. 쌓은 사람별 칸 · 거르기 · 골라서 주기에 넣기. `?i=<항목>`(가운데 모달)
//  화면은 원준이 만든 «스크럼 · 회고» 앱의 것이다(#5918, 2026-12-09 «UI 를 싹 내가 만든 스크럼/회고 앱으로 갈아줘. 계획 칸도 같은 디자인 시스템으로»).
//   틀(크게 선 페이지 탭) · 스크럼 · 회고는 scrum-retro.ts 가, 계획은 여기서 같은 부품(판 · 칩 · 단추 묶음 · 주 옮기기 · 지표 판)으로 그린다.
//  보기 방식은 프로젝트 화면의 뷰(보드 · 표 · 묶어 보기)를 계획 층으로 옮긴 것이다 — 실행 쪽에 붙어 있던 뷰가 정작 필요한 곳은 계획이다(대표 2026-12-07).
//  디자인은 agile.css(aj-*, 3판 토큰만). 셈과 말(묶기 · 날짜 · 줄 다듬기 · 같은 일 알아보기)은 shared/model.ts 에 두어 화면 없이 잰다(scripts/agile-app.test.mjs).
import { canChooseAgent, keepWorkInPlan, pickTaskRun, selectedWork } from '@lively/shell';
import { api, featureOn, peopleFaces, personFace, pickRunNode, runAi, runPrefs, spawnSession, state } from '@lively/shell';   // runAi — #6015 후속, 고른 적 없으면 연결한 AI
import { el, icon, replaceKids, sayInto, sayPlain, toast, touchText } from '@lively/ui';
import { barMore, clearStaleNotice, refreshAgile, showAgile, staleNotice, type Tab } from './scrum-retro.js';
import {
  CYCLE_STATUS_LABEL, DRAFT_LABEL, ITEM_STATUS_LABEL, PRIORITY_LABEL, TRACK_LABEL, VIEWS,
  addDays, askDest, askSpec, backlogAge, backlogCounts, backlogFilter, backlogMove, backlogStackers, backlogSumKey, backlogUseLanes, blankDraft, boardGroups, closeVerdict, cycleProgress, draftBody, draftChanges, draftProblem, goalGroups,
  itemDraftOf, itemHasMore, itemStale, mmdd, mondayOf, newItemBody, nextCycleOf, openCycles, ownerToken, peopleGroups, periodLabel,
  pickTargetCycle, planOrder, priorityPill, progressText, putInBody, rebaseDraft, removeItemBody, reopenPlan, restoreItemBody, sessionPromptFor, shortDay, stackedDay, stackerOf, statusChoices, statusTone, stepItems,
  type AskButton, type AskSpec, type CarriedCopy, type Cycle, type DraftKey, type ItemDraft, type Owner, type PersonLite, type PlanItem, type Stacker, type StackerCol,
} from '../shared/model.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;   // 읽기 응답 — 꼴은 서버(server/plan.ts)가 정한다

const errText = (e: unknown): string => String((e as { message?: string } | null)?.message || e || '하지 못했어요');
const post = (path: string, body: Record<string, unknown>): Promise<J> => api(path, { method: 'POST', body: JSON.stringify(body) });
const VIEW_KEY = 'lively_agile_view';

// ── 주소 ────────────────────────────────────────────────────────────────────────────────────────
let cur: { center: HTMLElement; segs: string[]; params: URLSearchParams; host: HTMLElement | null; tab: Tab } | null = null;
export function tabOf(segs: readonly string[]): Tab {
  const t = segs[1];
  return t === 'scrum' || t === 'retro' || t === 'backlog' ? t : 'plan';
}
/** 지금 주소에서 몇 칸만 바꾼 주소 — null 은 그 칸을 뺀다. tab 을 주면 그 탭으로 가며 물음표 뒤는 새로 쓴다. */
function href(patch: Record<string, string | null>, tab?: string): string {
  const p = new URLSearchParams(tab === undefined ? cur?.params : undefined);
  for (const [k, v] of Object.entries(patch)) { if (v == null) p.delete(k); else p.set(k, v); }
  const t = tab === undefined ? (cur?.segs[1] ?? '') : tab;
  const qs = p.toString();
  return keepWorkInPlan(`#/agile${t ? `/${t}` : ''}${qs ? `?${qs}` : ''}`, cur?.params);
}
const go = (hash: string): void => { location.hash = hash; };
/** 지금 보는 탭(계획 또는 백로그)을 다시 그린다(쓰기 뒤) — 틀과 다른 페이지는 그대로 두고 그 칸만. */
const redraw = (): void => { if (cur?.host) void (cur.tab === 'backlog' ? renderBacklog(cur.host, cur.params) : renderPlan(cur.host, cur.params)); };

// ── 작은 부품(agile.css 의 aj-* — 스크럼 · 회고와 같은 부품) ───────────────────────────────────────
/** 맡은 쪽의 얼굴 — 에이전트도 워크스페이스 구성원이라 같은 얼굴 명부에서 그린다. */
function face(o: Owner | null | undefined): HTMLElement {
  if (!o) return el('span', { class: 'aj-av aj-noone', title: '맡은 쪽이 없어요', 'aria-hidden': 'true' }, icon('person'));
  if (o.kind === 'agent' && !o.member_id) return el('span', { class: 'aj-av aj-agent', title: o.name, 'aria-hidden': 'true' }, (o.name || '?').trim().slice(0, 1));
  const f = personFace(o.kind === 'agent' ? o.member_id : o.id, 'aj-av', o.name);
  f.title = o.kind === 'agent' ? `${o.name}(에이전트)` : o.name;
  return f;
}
const who = (o: Owner | null | undefined): HTMLElement => el('span', { class: 'aj-who aj-pl-who' }, face(o), o ? o.name : '맡은 쪽 없음');
/** 백로그에 일을 쌓은 쪽의 얼굴(#6639) — 에이전트도 이어진 구성원이 있으면 같은 얼굴 명부에서 그린다. */
function stackerFace(w: Stacker): HTMLElement {
  if (!w.id) return el('span', { class: 'aj-av aj-noone', title: w.name, 'aria-hidden': 'true' }, icon('person'));
  if (w.agent && !w.member_id) return el('span', { class: 'aj-av aj-agent', title: w.name, 'aria-hidden': 'true' }, (w.name || '?').trim().slice(0, 1));
  const f = personFace(w.member_id ?? w.id, 'aj-av', w.name);
  f.title = w.name;
  return f;
}
/** 함께 하는 쪽(#6081) — «함께 원준» 꼴. 맡은 쪽 곁에 선다. */
const withChip = (ws: readonly Owner[] | undefined): HTMLElement | null => (ws?.length
  ? el('span', { class: 'aj-pl-with', title: `함께 하는 쪽: ${ws.map((o) => o.name).join(', ')}` }, el('span', { class: 'aj-pl-withl' }, '함께'), ws.map((o) => el('span', { class: 'aj-who aj-pl-who' }, face(o), o.name)))
  : null);
const dot = (tone: string): HTMLElement => el('i', { class: `aj-pl-dot${tone ? ` aj-t-${tone}` : ''}`, 'aria-hidden': 'true' });
const pill = (text: string, tone = ''): HTMLElement => el('span', { class: `aj-pl-pill${tone ? ` aj-t-${tone}` : ''}` }, text);
const empty = (text: string): HTMLElement => el('p', { class: 'aj-empty', say: text });
const chipBtn = (label: string, onclick: (e: MouseEvent) => void, cls = '', ic?: string): HTMLButtonElement =>
  el('button', { type: 'button', class: `aj-chip${cls ? ` ${cls}` : ''}`, onclick }, ic ? icon(ic) : null, label) as HTMLButtonElement;
/** 쓰기 하나 — 보내는 동안 그 단추를 잠그고, 되면 계획을 다시 그린다. 서버가 돌려준 까닭은 그대로 보인다. */
async function send(b: HTMLButtonElement | null, run: () => Promise<unknown>, done?: string): Promise<boolean> {
  if (b?.disabled) return false;
  if (b) b.disabled = true;
  try { await run(); if (done) toast(done); redraw(); return true; }
  catch (e) { if (b) b.disabled = false; toast('저장하지 못했어요. ' + errText(e), true); return false; }
}
const field = (label: string, control: unknown, hint?: string): HTMLElement =>
  el('label', { class: 'aj-pl-field' }, el('span', { class: 'aj-pl-fl' }, label), control, hint ? el('small', {}, hint) : null);
function select(options: ReadonlyArray<{ value: string; label: string }>, value: string, onchange: (v: string) => void, label: string): HTMLSelectElement {
  const s = el('select', { class: 'aj-pl-in', 'aria-label': label, onchange: () => onchange(s.value) },
    options.map((o) => el('option', { value: o.value, ...(o.value === value ? { selected: 'selected' } : {}) }, o.label))) as HTMLSelectElement;
  return s;
}
/** 하나만 고르는 단추 묶음 — 스크럼의 «팀 보기 · 내 스크럼 쓰기» 와 같은 부품. */
function seg(options: ReadonlyArray<{ key: string; label: string }>, on: string, pick: (key: string) => void, label: string, cls = ''): HTMLElement {
  return el('div', { class: `aj-seg${cls ? ` ${cls}` : ''}`, role: 'radiogroup', 'aria-label': label },
    options.map((o) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(o.key === on), onclick: () => { if (o.key !== on) pick(o.key); } }, o.label)));
}
/** 주기를 옮기는 줄 — 스크럼의 주 옮기기와 같은 꼴. cycles 는 최근 것부터 온다. */
function cycleNav(cycle: Cycle | null, cycles: Cycle[]): HTMLElement {
  const at = cycle ? cycles.findIndex((c) => c.id === cycle.id) : -1;
  const older = at >= 0 ? cycles[at + 1] : cycles[0], newer = at > 0 ? cycles[at - 1] : null;
  const step = (c: Cycle | null | undefined, ic: string, label: string): HTMLElement =>
    el('button', { type: 'button', class: 'aj-ib', 'aria-label': label, title: label, disabled: c ? null : 'disabled', onclick: () => c && go(href({ c: String(c.id), i: null })) }, icon(ic));
  return el('div', { class: 'aj-weeknav' }, step(older, 'chevL', '앞 주기'),
    cycle ? el('div', { class: 'aj-wlabel', title: periodLabel(cycle) }, el('b', {}, cycle.title), cycle.title === periodLabel(cycle) ? null : el('span', {}, periodLabel(cycle)),
      pill(CYCLE_STATUS_LABEL[cycle.status] ?? cycle.status, cycle.status === 'active' ? 'live' : cycle.status === 'planned' ? 'watch' : ''))
      : el('div', { class: 'aj-wlabel' }, el('b', {}, '이 날짜에는 주기가 없어요')),
    step(newer, 'chevR', '뒤 주기'),
    cur?.params.get('c') ? el('button', { type: 'button', class: 'aj-chip', onclick: () => go(href({ c: null, i: null })) }, '지금 주기로') : null);
}
/** 계획 항목에서 세션을 연다 — 그 항목의 이름으로 프로젝트를 만들어 세션을 띄우고, 그 프로젝트를 이 항목의 실행으로 잇는다(via session). */
async function openItemSession(b: HTMLButtonElement, x: J): Promise<void> {
  if (b.disabled) return;
  //  #6023 — 열기 전에 «어느 컴퓨터에서 열까요»(node-pick.ts). 그만두면 아무것도 안 한다.
  const p = runPrefs();
  const node = canChooseAgent() ? await pickTaskRun('이 항목으로 세션 열기', x.statement)
    : await pickRunNode(b, { title: '이 항목으로 세션 열기', name: x.statement, harness: await runAi(p) });
  if (node === null || b.disabled) return;
  b.disabled = true;
  let made: Awaited<ReturnType<typeof spawnSession>> = null;
  try { made = await spawnSession(sessionPromptFor(x), { projectName: x.statement, ...(typeof node === 'string' ? { node } : node ? { run: node } : {}) }); }
  catch (e) { toast('AI에게 맡기지 못했어요. ' + errText(e), true); }
  if (!made) { b.disabled = false; return; }   // 까닭은 spawnSession(또는 위)이 이미 말했다
  const pid = Number(made.session?.projectId) || 0;
  if (pid) await post(`/api/ui/record/plan/items/${x.id}/links`, { add_project_ids: [pid], via: 'session' })
    .catch((e) => toast(`세션은 열었지만 이 항목에 잇지 못했어요. 항목을 열어 [더 보기]에서 찾아 이어 주세요. ${errText(e)}`, true));
  else toast('세션은 열었어요. 프로젝트가 생기면 항목을 열어 [더 보기]에서 찾아 이어 주세요.');
  location.hash = '#/s/' + encodeURIComponent(made.id);
}

// ═══ 계획 ═══════════════════════════════════════════════════════════════════════════════════════
/** 항목 한 줄의 곁말 — 맡은 쪽 · 구분 · 우선순위 · 목적 · 실행 · 기한 · 넘겨 옴. 스크럼 줄의 칩과 같은 꼴. */
function itemMeta(x: PlanItem): HTMLElement {
  const pr = priorityPill(x.priority);
  return el('div', { class: 'aj-pl-meta' },
    who(x.owner),
    withChip(x.with),
    x.track === 'fundamental' ? pill(TRACK_LABEL.fundamental, 'violet') : null,
    pr ? pill(pr.label, pr.tone) : null,
    x.goal && !x.goal.hidden ? el('span', { class: 'aj-pl-goal', title: x.goal.statement }, icon('spark'), el('span', {}, x.goal.statement)) : null,
    el('span', { class: `aj-pl-exec${x.progress.linked ? '' : ' aj-none'}` }, progressText(x)),
    x.due_on ? el('span', { class: 'aj-pl-due' }, `${shortDay(x.due_on)} 까지`) : null,
    x.carried_from_id != null ? el('span', { class: 'aj-carry-badge', title: '앞 주기에서 넘겨 온 일이에요' }, '↪ 넘겨 옴') : null);
}
function itemCard(x: PlanItem, draggable: boolean): HTMLElement {
  return el('a', { class: `aj-pl-card aj-s-${x.status}`, href: href({ i: String(x.id) }), draggable: draggable ? 'true' : null, 'data-item': String(x.id),
    ondragstart: (e: DragEvent) => { e.dataTransfer?.setData('text/plain', String(x.id)); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; } },
  el('strong', { class: 'aj-pl-ct' }, x.statement), itemMeta(x));
}
/** 새 계획 항목 한 줄 — 적고 Enter. 맡은 쪽은 적은 사람이고 항목 모달에서 바꾼다.
 *  보드 칸은 좁아서(약 200px) 한 줄 입력이면 긴 글의 앞부분이 밀려 안 보였다(12/11 회의 «앞에 게 안 보이잖아»).
 *  그래서 글이 칸 폭에서 줄을 바꿔 늘어나는 글 칸으로 둔다. 항목은 한 줄이라 줄바꿈은 넣지 않는다(Enter = 더하기).
 *  extra 는 함께 적을 칸이다(백로그 탭은 맡은 쪽을 비워 적는다), cls 는 줄에 더할 클래스.
 *  more 를 주면 «더하기» 곁에 [자세히 적기] 가 선다(#6639) — 적다 만 글을 들고 새 항목 모달로 간다(맡은 사람 · 우선순위 · 자세한 내용까지 적을 때). */
function quickAdd(cycleId: number | null, placeholder: string, extra: Record<string, unknown> = {}, cls = '', more?: (statement: string) => void): HTMLElement {
  const input = el('textarea', { class: 'aj-pl-add', placeholder: sayPlain(placeholder), 'aria-label': sayPlain(placeholder), rows: '1', enterkeyhint: 'done' }) as HTMLTextAreaElement;
  //  적어 둔 글이 있으면 «더하기» 단추가 보인다 — Enter 를 안 치면 저장되지 않는다는 것이 화면에 드러나게(12/11 회의 «내가 엔터를 안 쳐서 그런가?»).
  //  손가락 화면처럼 Enter 가 어색한 곳에서도 이 단추로 더한다.
  const go2 = el('button', { type: 'button', class: 'aj-pl-addgo', title: '더하기 (Enter)' }, '더하기') as HTMLButtonElement;
  const more2 = more ? el('button', { type: 'button', class: 'aj-pl-addgo aj-pl-addmore', title: '맡은 사람 · 우선순위 · 자세한 내용까지 적어요',
    onclick: () => { const v = input.value.trim(); input.value = ''; fit(); more(v); } }, '자세히 적기') as HTMLButtonElement : null;
  const btns = el('div', { class: 'aj-pl-addbtns' }, more2, go2) as HTMLElement;
  btns.hidden = true;
  //  단추를 먼저 보이거나 숨긴 뒤 높이를 잰다 — 순서가 바뀌면 글 칸 폭이 달라져 첫 줄이 잘린다.
  const fit = (): void => { btns.hidden = !input.value.trim(); input.style.height = 'auto'; input.style.height = input.value ? `${input.scrollHeight}px` : ''; };
  input.addEventListener('input', () => {
    //  붙여 넣은 글의 줄바꿈은 빈칸 하나로 — 항목은 한 줄이다.
    if (/[\r\n]/.test(input.value)) input.value = input.value.replace(/\s*[\r\n]+\s*/g, ' ');
    fit();
  });
  const submit = (): void => {
    const statement = input.value.trim();
    if (!statement || input.disabled) return;
    input.disabled = true; go2.disabled = true;
    post('/api/ui/record/plan/items', { statement, ...(cycleId != null ? { cycle_id: cycleId } : {}), ...extra })
      .then(() => { input.value = ''; fit(); redraw(); }, (err) => { input.disabled = false; go2.disabled = false; toast('추가하지 못했어요. ' + errText(err), true); });
  };
  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    submit();
  });
  go2.addEventListener('click', submit);
  return el('div', { class: `aj-pl-addrow${cls ? ` ${cls}` : ''}` }, icon('plus'), el('div', { class: 'aj-pl-addcol' }, input, btns));
}
/** 백로그 항목을 주기에 넣는다(#6639) — 계획 탭 백로그 칸의 [이 주기에 넣기] 와 같은 쓰기(제안은 제안인 채, 나머지는 계획으로).
 *  맡은 쪽은 건드리지 않는다 — 비어 있으면 빈 채로 가고 계획 탭에서 정한다. 넣은 개수를 돌려준다. after = 넣은 뒤 할 일(기본은 다시 그리기). */
async function putInCycle(xs: ReadonlyArray<Pick<PlanItem, 'id' | 'status'>>, c: Cycle, btn: HTMLButtonElement | null, after: () => void = redraw): Promise<number> {
  if (!xs.length || btn?.disabled) return 0;
  if (btn) btn.disabled = true;
  let n = 0;
  try {
    for (const x of xs) { await post('/api/ui/record/plan/items', { id: x.id, cycle_id: c.id, ...(x.status === 'proposed' ? {} : { status: 'planned' }) }); bl.picked.delete(x.id); n++; }
    toast(`${n}개를 ${c.title} 주기에 추가했어요`, { ms: 8000, action: { label: '계획에서 보기', run: () => go(href({ c: String(c.id) }, '')) } });
  } catch (e) { toast(n ? `${n}개만 추가했어요. ${errText(e)}` : '주기에 추가하지 못했어요. ' + errText(e), true); }
  after();
  return n;
}
function boardView(items: PlanItem[], cycle: Cycle, allowAdd = true): HTMLElement {
  const open = cycle.status !== 'closed';
  const cols = boardGroups(items).filter((g) => g.key !== 'proposed' || g.items.length);
  //  스크럼 팀 보기(요일별)와 같은 판 — 종이 한 장에 칸 머리 줄, 칸 사이는 가는 선. 칸에 색을 칠하지 않는다.
  return el('section', { class: 'aj-card aj-pl-boardc', 'aria-label': '상태별 보드' }, el('div', { class: 'aj-pl-board', style: `--n:${cols.length}` }, cols.map((g) => {
    const col = el('section', { class: `aj-pl-col aj-c-${g.key}`, 'aria-label': g.label },
      el('div', { class: 'aj-pl-colh' }, el('b', {}, g.label), el('span', {}, `${g.items.length}개`),
        //  [자세히 적기](#6639) — 그 칸의 상태와 지금 주기를 미리 채운 빈 항목 모달. 한 줄 더하기는 그대로 둔다.
        allowAdd && open && (g.key === 'planned' || g.key === 'active') ? el('button', { type: 'button', class: 'aj-mini aj-pl-colnew', title: `${g.label} 칸에 추가할 항목을 자세히 적어요`, onclick: () => openNewItem({ st: g.key }) }, icon('plus'), '자세히 적기') : null),
      el('div', { class: 'aj-pl-list' }, g.items.map((x) => itemCard(x, open)),
        !g.items.length ? el('p', { class: 'aj-empty aj-pl-colempty' }, g.drop && open ? touchText('아직 없어요', '여기로 끌어다 놓아요') : '없어요') : null,
        allowAdd && g.key === 'planned' && open ? quickAdd(cycle.id, touchText('끝낼 일을 적고 [완료]를 누르세요', '끝낼 일을 적고 Enter를 누르세요'), {}, '', (statement) => openNewItem({ st: 'planned', statement })) : null)) as HTMLElement;
    if (g.drop && open) {
      col.addEventListener('dragover', (e: DragEvent) => { e.preventDefault(); col.classList.add('aj-over'); });
      col.addEventListener('dragleave', () => col.classList.remove('aj-over'));
      col.addEventListener('drop', (e: DragEvent) => {
        e.preventDefault(); col.classList.remove('aj-over');
        const id = Number(e.dataTransfer?.getData('text/plain'));
        const it = items.find((x) => x.id === id);
        if (!it || it.status === g.drop) return;
        void send(null, () => post('/api/ui/record/plan/items', { id, status: g.drop }));
      });
    }
    return col;
  })));
}
function tableView(items: PlanItem[]): HTMLElement {
  if (!items.length) return el('div', { class: 'aj-card aj-emptybox' }, el('p', {}, '아직 계획 항목이 없어요.'));
  return el('section', { class: 'aj-card aj-pl-tablew' }, el('table', { class: 'aj-pl-table' },
    el('thead', {}, el('tr', {}, ['항목', '맡은 쪽', '구분', '상태', '목적', '실행', '기한'].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, items.map((x) => el('tr', { class: `aj-s-${x.status}`, tabindex: '0', 'data-item': String(x.id), onclick: () => go(href({ i: String(x.id) })),
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') go(href({ i: String(x.id) })); } },
    el('td', { class: 'aj-pl-td-t' }, el('strong', {}, x.statement), x.carried_from_id != null ? el('span', { class: 'aj-carry-badge' }, '↪ 넘겨 옴') : null),
    el('td', {}, who(x.owner), withChip(x.with)),
    el('td', {}, TRACK_LABEL[x.track] ?? x.track),
    el('td', {}, el('span', { class: 'aj-pl-st' }, dot(statusTone(x.status)), ITEM_STATUS_LABEL[x.status] ?? x.status)),
    el('td', { class: 'aj-pl-td-g' }, x.goal ? (x.goal.hidden ? '볼 수 없는 목적' : x.goal.statement) : '—'),
    el('td', {}, progressText(x)),
    el('td', {}, x.due_on ? shortDay(x.due_on) : '—'))))));
}
function groupedView(groups: ReadonlyArray<{ key: string; label: string; items: PlanItem[]; owner?: Owner | null }>, byPerson: boolean, open = false): HTMLElement {
  if (!groups.length) return el('div', { class: 'aj-card aj-emptybox' }, el('p', {}, '아직 계획 항목이 없어요.'));
  return el('div', { class: 'aj-pl-groups' }, groups.map((g) => {
    const done = g.items.filter((x) => x.status === 'done').length;
    const pct = g.items.length ? Math.round(done / g.items.length * 100) : 0;
    return el('section', { class: 'aj-card aj-pl-group' },
      el('div', { class: 'aj-pl-gh' }, byPerson ? face(g.owner ?? null) : el('span', { class: 'aj-pl-gi' }, icon('spark')), el('b', {}, g.label),
        el('span', { class: 'aj-pl-gs' }, `${g.items.length}개 중 ${done}개 끝냄`),
        el('span', { class: 'aj-prog', title: cycleProgress(g.items.length, done) }, el('i', {}, el('b', { style: `width:${pct}%` })), `${pct}%`),
        //  사람별 묶음의 [자세히 적기] — 그 사람을 맡은 사람으로 미리 채운다.
        byPerson && open && g.owner ? el('button', { type: 'button', class: 'aj-mini aj-pl-colnew', title: `${g.owner.name} 몫으로 새 항목을 자세히 적어요`, 'aria-label': `${g.owner.name} 몫으로 자세히 적기`, onclick: () => openNewItem({ owner: ownerToken(g.owner) }) }, icon('plus'), el('span', {}, '자세히 적기')) : null),
      el('div', { class: 'aj-pl-rows' }, g.items.map((x) => el('a', { class: `aj-pl-row aj-s-${x.status}`, href: href({ i: String(x.id) }), 'data-item': String(x.id) },
        dot(statusTone(x.status)), byPerson ? null : face(x.owner), el('span', { class: 'aj-pl-rt' }, x.statement,
          //  사람별에서 남이 맡고 이 사람이 함께 하는 항목 — 누구 일인지 곁에 적는다.
          byPerson && g.owner && x.owner?.id !== g.owner.id ? el('small', { class: 'aj-pl-cowith' }, ` · ${x.owner?.name ?? '맡은 쪽 없음'} 맡음, 함께`) : null),
        el('span', { class: 'aj-pl-rr' }, ITEM_STATUS_LABEL[x.status] ?? x.status, ' · ', progressText(x))))));
  }));
}
/** 계획에 이어지지 않은 실행 — 펼칠 때 읽는다. 맞는 항목을 고르면 잇는다. 맞는 것이 없으면 계획 밖에 한 일이라 그대로 둔다. */
function unlinkedSection(cycle: Cycle): HTMLElement {
  const body = el('div', { class: 'aj-pl-fold-b' }) as HTMLElement;
  const load = async (): Promise<void> => {
    replaceKids(body, empty('읽고 있어요'));
    try {
      const r = await api(`/api/ui/record/plan/unlinked?cycle_id=${cycle.id}`);
      const cands = (r.candidates ?? []).map((c: J) => ({ value: String(c.id), label: c.statement }));
      replaceKids(body, r.rows.length ? el('div', { class: 'aj-pl-rows' }, r.rows.map((p: J) => el('div', { class: 'aj-pl-row' },
        el('span', { class: 'aj-pl-gi' }, icon(p.level === 'task' ? 'task' : 'proj')), el('span', { class: 'aj-pl-rt' }, p.name, p.parent_name ? el('small', {}, ` · ${p.parent_name}`) : null),
        el('span', { class: 'aj-pl-rr' }, cands.length ? select([{ value: '', label: '계획 항목에 잇기' }, ...cands], '',
          (v) => { if (v) void send(null, () => post(`/api/ui/record/plan/items/${v}/links`, { add_project_ids: [p.id] }), '이었어요'); }, '이을 계획 항목') : null))))
        : empty('이 주기에 생긴 프로젝트 · 태스크는 모두 계획 항목에 이어져 있어요.'),
      r.truncated ? empty('더 있어요. 앞의 것부터 이으면 다음 것이 보여요.') : null);
    } catch (e) { replaceKids(body, empty(errText(e))); }
  };
  return el('details', { class: 'aj-card aj-pl-fold', ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open && !body.childElementCount) void load(); } },
    el('summary', {}, el('b', {}, '계획에 없는 프로젝트와 태스크'), el('span', { class: 'aj-sec-s' }, '이 주기에 생긴 프로젝트와 태스크 가운데 어느 계획 항목에도 연결하지 않은 것')), body);
}
/** 모달이 열려 있는 동안 Tab 을 그 안에 가둔다 — 끝에서 처음으로, 처음에서 끝으로 돈다. */
function trapTab(panel: HTMLElement, e: KeyboardEvent): void {
  const all = (Array.from(panel.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')) as HTMLElement[])
    .filter((n) => !n.hasAttribute('disabled') && n.tabIndex >= 0 && n.getClientRects().length > 0);
  if (!all.length) { e.preventDefault(); panel.focus(); return; }
  const first = all[0], last = all[all.length - 1], at = document.activeElement;
  if (e.shiftKey && (at === first || at === panel)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
}
/** 모달의 판 — 머리(작은 글 · 이름 · 닫기) · 띠 · 몸통(여기만 스크롤) · 아래 줄. small = 짧은 것(복사 · 닫기 · 다시 열기 · 새 주기)의 좁은 너비.
 *  lead 는 머리 왼쪽을 통째로 갈아 끼우고(항목 모달), tools 는 닫기 단추 앞에 선다. submit = Ctrl/⌘+Enter. Esc 는 onClose, Tab 은 판 안에서만 돈다. */
function modalPanel(title: string, onClose: () => void, body: unknown[],
  o: { sub?: unknown; foot?: unknown; small?: boolean; lead?: unknown; tools?: unknown; bands?: unknown; submit?: () => void } = {}): HTMLElement {
  const panel = el('section', { class: `aj-md${o.small ? ' aj-md-sm' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1',
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); onClose(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && o.submit) { e.preventDefault(); o.submit(); }
      else if (e.key === 'Tab') trapTab(panel, e);
    } },
  el('header', { class: 'aj-md-h' }, o.lead ?? el('div', { class: 'aj-md-ht' }, o.sub ?? null, el('h2', {}, title)), o.tools ?? null,
    el('button', { type: 'button', class: 'aj-ib', 'aria-label': '닫기', title: '닫기 (Esc)', onclick: onClose }, icon('x'))),
  o.bands ?? null, el('div', { class: 'aj-md-b' }, ...body), o.foot ? el('footer', { class: 'aj-md-f' }, o.foot) : null) as HTMLElement;
  return panel;
}
/** 모달의 뒤(어둡게) — 바깥을 누르면 닫는다. 안에서 누르기 시작해 밖에서 뗀 것(글을 끌어 고르다 벗어남)은 닫기로 치지 않는다. cls = 확인 창의 뒤는 다른 이름으로 그린다. */
function modalBack(panel: HTMLElement, onClose: () => void, cls = 'aj-md-back'): HTMLElement {
  let downOnBack = false;
  return el('div', { class: cls,
    onmousedown: (e: MouseEvent) => { downOnBack = e.target === e.currentTarget; },
    onclick: (e: MouseEvent) => { const hit = downOnBack && e.target === e.currentTarget; downOnBack = false; if (hit) onClose(); } }, panel) as HTMLElement;
}
/** 가운데 모달(#6639) — 계획 · 백로그 탭에서 오른쪽에 나오던 서랍을 모두 이 틀로 띄운다. 주소(?i= · ?new= …)가 정본이라 뒤로 가기로 닫힌다. */
const modal = (title: string, onClose: () => void, body: unknown[], o: Parameters<typeof modalPanel>[3] = {}): HTMLElement => modalBack(modalPanel(title, onClose, body, o), onClose);
/** 확인 창 — 모달 위에 뜨는 작은 창(role=alertdialog). 무엇을 보일지는 askSpec 이 정하고, 단추를 누르면 그 key 로 on 을 부른다.
 *  Esc · 바깥 누르기는 «취소», Ctrl/⌘+Enter 는 spec.submit(저장), Tab 은 이 창 안에서만 돈다. 열릴 때 초점을 둘 단추에 data-aj-focus 를 단다. */
function askDialog(spec: AskSpec, on: (key: AskButton['key']) => void): HTMLElement {
  const side = (at: AskButton['side']): HTMLButtonElement[] => spec.buttons.filter((b) => b.side === at).map((b) => {
    const n = chipBtn(b.label, () => on(b.key), b.tone ? `aj-${b.tone}` : '');
    if (b.key === spec.focus) n.setAttribute('data-aj-focus', '1');
    return n;
  });
  const panel = el('section', { class: 'aj-md-ask', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'aj-md-ask-t', 'aria-describedby': 'aj-md-ask-d', tabindex: '-1',
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); on('cancel'); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (spec.submit) on(spec.submit); }
      else if (e.key === 'Tab') trapTab(panel, e);
    } },
  el('h3', { id: 'aj-md-ask-t' }, spec.title), el('p', { id: 'aj-md-ask-d' }, spec.text),
  el('div', { class: 'aj-md-askf' }, side('left'), el('span', { class: 'aj-md-askr' }, side('right')))) as HTMLElement;
  return modalBack(panel, () => on('cancel'), 'aj-md-askback');
}
/** 속을 다시 지어도 하던 자리를 잃지 않게 — 몸통의 스크롤과 초점(같은 마디, 없으면 같은 이름의 칸 · 글 칸은 커서 자리까지)을 지은 뒤에 되살린다. 되살렸으면 true. */
function keepFocus(root: HTMLElement | null, rebuild: () => void, after: ParentNode | null = root): boolean {
  const act = document.activeElement as HTMLElement | null;
  const inside = !!(root && act && root.contains(act));
  const label = inside ? act?.getAttribute('aria-label') ?? '' : '';
  const sel = inside && act instanceof HTMLTextAreaElement ? [act.selectionStart, act.selectionEnd] as const : null;
  const top = (root?.querySelector('.aj-md-b') as HTMLElement | null)?.scrollTop ?? 0;
  rebuild();
  const body = after?.querySelector('.aj-md-b') as HTMLElement | null;
  if (body && root) body.scrollTop = top;
  if (!inside || !after) return false;
  const again = act?.isConnected ? act : label ? (Array.from(after.querySelectorAll('[aria-label]')) as HTMLElement[]).find((n) => n.getAttribute('aria-label') === label) ?? null : null;
  if (!again) { (after.querySelector('.aj-md') as HTMLElement | null)?.focus({ preventScroll: true }); return true; }
  again.focus({ preventScroll: true });
  if (sel && again instanceof HTMLTextAreaElement && again !== act) again.setSelectionRange(sel[0], sel[1]);
  return true;
}
function cycleModal(cycles: Cycle[], today: string): HTMLElement {
  const last = cycles[0];
  const start0 = last ? addDays(last.period[1], 1) : mondayOf(today);
  const start = el('input', { type: 'date', class: 'aj-pl-in', value: start0 }) as HTMLInputElement;
  const end = el('input', { type: 'date', class: 'aj-pl-in', value: addDays(start0, 6) }) as HTMLInputElement;
  start.addEventListener('change', () => { if (start.value) end.value = addDays(start.value, 6); });
  const title = el('input', { type: 'text', class: 'aj-pl-in', placeholder: '비워 두면 기간이 이름이 돼요' }) as HTMLInputElement;
  const note = el('textarea', { class: 'aj-pl-in aj-pl-ta', rows: '3', placeholder: '이 주기에 집중할 것을 적어요' }) as HTMLTextAreaElement;
  const close = (): void => go(href({ new: null }));
  const save = chipBtn('주기 만들기', () => {
    void post('/api/ui/record/plan/cycles', { period_start: start.value, period_end: end.value, ...(title.value.trim() ? { title: title.value.trim() } : {}), ...(note.value.trim() ? { note_md: note.value.trim() } : {}) })
      .then((r) => { toast('주기를 만들었어요.'); go(href({ new: null, c: String(r.cycle_id) })); }, (e) => toast('주기를 만들지 못했어요. ' + errText(e), true));
  }, 'aj-primary');
  return modal('새 주기', close, [el('div', { class: 'aj-md-s aj-pl-grid2' }, field('첫날', start), field('끝날', end)), el('div', { class: 'aj-md-s' }, field('이름', title), field('집중할 것', note))],
    { small: true, sub: el('span', { class: 'aj-md-sub' }, '주기는 스프린트 하나예요. 보통 한 주로 잡아요.'), foot: el('div', { class: 'aj-md-acts' }, chipBtn('취소', close), save), submit: () => save.click() });
}
// ═══ 항목 모달(#6639) — 고치고 저장 ══════════════════════════════════════════════════════════════════
//  원준 2026-12-21 «우측에서 사이드바처럼 튀어나오는 거 너무 불편하고 … 저장하기 버튼 같은 것도 없고 … 모달로 띄우면 좋겠어».
//  서랍은 칸을 고칠 때마다 바로 보냈고 글 칸은 초점을 잃어야 보냈다. 모달은 고친 것을 여기(ed)에 담아 두고 [저장] 에 바뀐 칸만 한 번에 보낸다.
//  실제 쓰임(주기 5 · 6)에 맞춘 차례: 제목 → 맡은 사람 · 우선순위 · 상태 → 기한 · 주기 · 구분 → 자세한 내용. 거의 안 쓰는 칸(목적 · 지표 · 실행 · 스크럼 줄)은 [더 보기] 에 접는다.
//  담아 둔 것은 화면을 다시 그려도(쓰기 뒤 · 주소 바뀜) 남는다 — 고친 채 다른 곳으로 가면(뒤로 가기 · 다른 항목 · 다른 화면) 모달이 그대로 서서 그 위에 작은 확인 창으로 묻는다. window.confirm 은 쓰지 않는다.
//  원준 2026-12-21(화면을 보고) «제목은 어디서 설정하는 거임 … 저장하지 않은 고침이 있어요는 그냥 모달 하나 띄워 … 보통 저장 취소 삭제 이 정도로 적지 않냐» — 제목은 이름표 달린 칸으로, 묻는 것은 확인 창(askDialog)으로, 단추는 [삭제] [취소] [저장] 으로.
//  무엇을 보낼지 · 물을지 · 앞뒤 항목이 무엇인지는 shared/model.ts 가 값으로 센다(draftBody · closeVerdict · stepItems · removeItemBody …).
/** 모달이 그릴 때 읽는 둘레 — 그 탭이 다시 그릴 때마다 새로 준다. cycle = 새 항목이 들어갈 주기(열린 주기를 볼 때), target = 백로그 항목을 넣을 주기, order = 지금 화면에 보이는 차례. */
interface EdCtx { cycles: Cycle[]; goals: J[]; people: PersonLite[]; cycle: Cycle | null; target: Cycle | null; today: string; order: () => number[] }
/** 열린 항목 모달 하나 — key 'i:<번호>'(있는 항목) 또는 'new'(만들기). orig = 서버의 값, now = 고친 값. ask = 확인 창으로 묻는 중(away = 주소는 이미 떠났다). noTitle = 제목을 비운 채 저장하려 했다(칸 아래에 알린다). */
interface Ed {
  key: string; hash: string; x: J | null; orig: ItemDraft; now: ItemDraft; ctx: EdCtx; el: HTMLElement;
  ask: { kind: 'close' | 'remove'; then: string | null; away: boolean } | null;
  stale: J | null; err: string; noTitle: boolean; saving: boolean; more: boolean;
  /** 내 쓰기 뒤 새 값을 못 읽었다 — 다음 다시 읽기가 그 값을 조용히 받아들인다(내가 고친 것을 «다른 사람의 고침» 으로 알리지 않게). */
  adopt?: boolean;
  paint: () => void; close: () => void;
}
let ed: Ed | null = null, edSeq = 0;
/** [자세히 적기] 가 새 항목 모달에 넘기는 글(한 줄 더하기에 적다 만 것). 한 번 쓰고 비운다. */
let newSeed: Partial<ItemDraft> | null = null;
const edChanges = (e: Ed): DraftKey[] => draftChanges(e.orig, e.now);
const ITEM_URL = '/api/ui/record/plan/items';
/** 모달을 닫은 주소 — 항목 · 만들기 칸만 뺀다(주기 · 보기 방식은 그대로). */
const closedHref = (): string => href({ i: null, new: null, st: null, o: null, to: null });
/** 그 주소로 간다 — 이미 그 주소면 주소 바뀜이 없으니 지금 화면을 다시 그린다. */
const goOr = (hash: string): void => { if (location.hash === hash) redraw(); else go(hash); };
const wantKey = (params: URLSearchParams): string => (params.get('i') ? `i:${Number(params.get('i'))}` : params.get('new') === 'item' ? 'new' : '');
/** 새 항목 모달을 연다 — st = 그 칸의 상태, o = 그 묶음의 맡은 사람, backlog = 주기 없이 쌓는다. */
function openNewItem(o: { st?: string; owner?: string; backlog?: boolean; statement?: string } = {}): void {
  newSeed = o.statement ? { statement: o.statement } : null;
  go(href({ new: 'item', st: o.st ?? null, o: o.owner ?? null, to: o.backlog ? 'backlog' : null, i: null, copy: null, from: null, close: null, reopen: null }));
}
/** 고친 채 주소가 다른 데로 갔으면 바로 묻는다 — 그 주소의 화면을 읽는 동안(1~2초) 말없이 서 있지 않게. 다 읽으면 itemModalFor 가 같은 판정으로 모달을 다시 세운다. */
function askIfAway(params: URLSearchParams): void {
  if (!ed || ed.key === wantKey(params) || ed.ask?.away || closeVerdict(edChanges(ed).length, ed.saving) !== 'ask') return;
  ed.ask = { kind: 'close', then: null, away: true };
  ed.paint();
}
/**
 * 주소가 가리키는 항목 모달 — 없으면 null. 같은 항목이 이미 열려 있으면 담아 둔 것을 그대로 다시 쓴다(다시 그려도 적던 글이 남는다).
 *  고친 채 주소가 다른 데로 갔으면(뒤로 가기 · 다른 항목 · 다른 화면에서 돌아옴) 그 모달을 그대로 세우고 확인 창으로 묻는다.
 */
async function itemModalFor(params: URLSearchParams, ctx: EdCtx): Promise<HTMLElement | null> {
  const want = wantKey(params);
  //  부를 때마다 판 번호를 올린다 — 앞선 판이 아직 항목을 읽고 있다가 뒤늦게 끝나도 ed 를 차지하지 못하게.
  const mine = ++edSeq;
  if (ed && ed.key !== want) {
    const v = closeVerdict(edChanges(ed).length, ed.saving);
    if (v !== 'close') {
      ed.ctx = ctx;
      if (v === 'ask') ed.ask = { kind: 'close', then: null, away: true };
      ed.paint();
      return ed.el;
    }
  }
  if (!want) { ed = null; return null; }
  //  다른 탭 · 다른 화면에 다녀온 사이(모달이 화면에 없었다) 고친 것이 없으면 담아 둔 것을 버리고 서버에서 새로 읽는다(낡은 값으로 열지 않게).
  if (ed && ed.key === want && !ed.el.getClientRects().length && closeVerdict(edChanges(ed).length, ed.saving) === 'close') ed = null;
  if (ed && ed.key === want) {
    ed.ctx = ctx; ed.hash = location.hash;
    if (ed.ask?.away) ed.ask = null;   // 돌아왔다
    ed.paint();
    return ed.el;
  }
  const close = (): void => go(closedHref());
  let x: J | null = null;
  if (want !== 'new') {
    try { x = await api(`${ITEM_URL}/${want.slice(2)}`); }
    catch (err) { if (mine === edSeq) ed = null; return modal('계획 항목', close, [empty(errText(err))]); }
  }
  if (mine !== edSeq) return ed?.el ?? null;   // 그사이 다른 항목을 열었다 — 이 판은 버려진다
  let orig: ItemDraft, now: ItemDraft;
  if (x) { orig = itemDraftOf(x as PlanItem); now = { ...orig, with: [...orig.with] }; }
  else {
    //  만들기 — 그 칸의 상태 · 맡은 사람과 지금 주기를 미리 채운다. 백로그는 맡은 사람 없이 쌓는다.
    const backlog = cur?.tab === 'backlog' || params.get('to') === 'backlog' || !ctx.cycle;
    const st = params.get('st') ?? '';
    orig = blankDraft({ status: ['planned', 'active', 'done', 'dropped'].includes(st) ? st : 'planned', cycle: backlog || !ctx.cycle ? '' : String(ctx.cycle.id),
      owner: backlog ? '' : params.get('o') ?? String((state.me as { userId?: string } | null)?.userId ?? '') });
    now = { ...orig, with: [], ...(newSeed ?? {}) };
    newSeed = null;
  }
  const e: Ed = { key: want, hash: location.hash, x, orig, now, ctx, el: null as unknown as HTMLElement, ask: null, stale: null, err: '', noTitle: false, saving: false,
    more: x ? itemHasMore(x) : false, paint: () => {}, close: () => {} };
  e.el = modalBack(el('div', {}) as HTMLElement, () => e.close());
  //  붙은 뒤에야 글 칸의 높이를 잴 수 있다(swapKids 가 알린다).
  e.el.addEventListener('aj-attached', () => { for (const ta of Array.from(e.el.querySelectorAll('textarea[data-fit]')) as HTMLTextAreaElement[]) fitText(ta); });
  mountEd(e);
  ed = e;
  return e.el;
}
/** 글 칸의 높이를 글에 맞춘다 — 몸통의 스크롤 자리는 그대로 둔다(높이를 다시 재는 동안 튀지 않게). */
function fitText(ta: HTMLTextAreaElement): void {
  const body = ta.closest('.aj-md-b') as HTMLElement | null, top = body?.scrollTop ?? 0;
  ta.style.height = 'auto';
  ta.style.height = `${ta.scrollHeight + (ta.offsetHeight - ta.clientHeight)}px`;
  if (body) body.scrollTop = top;
}
/** 고친 칸을 보낸다(만들기면 새로 적는다) — 되면 true, 그때 보낸 값이 원래 값이 된다. 막히면 고친 것을 그대로 둔 채 까닭을 띠로 보인다. 제목이 비었으면 보내지 않고 그 칸 아래에 알리며 초점을 둔다. */
async function sendDraft(e: Ed, extra?: (base: ItemDraft) => Record<string, unknown>): Promise<boolean> {
  if (e.saving) return false;
  if (draftProblem(e.now)) {
    e.noTitle = true; e.paint();
    (e.el.querySelector('.aj-md-title') as HTMLElement | null)?.focus();
    return false;
  }
  const base: ItemDraft = { ...e.now, with: [...e.now.with] };
  const body = extra ? extra(base) : e.x ? draftBody(e.orig, base) : newItemBody(base);
  if (!body) return true;
  e.saving = true; e.err = ''; e.paint();
  try {
    await post(ITEM_URL, e.x ? { id: e.x.id, ...body } : body);
    e.orig = base;
    return true;
  } catch (err) { e.err = `저장하지 못했어요. ${errText(err)}`; return false; }
  finally { e.saving = false; e.paint(); holdFocus(e); }
}
/** 보내는 동안 누른 단추가 잠기면 초점이 모달 밖(body)으로 떨어진다 — 모달 안(확인 창이 서 있으면 그 창)으로 되돌려 Esc · Ctrl/⌘+Enter 가 계속 듣게 한다. */
function holdFocus(e: Ed): void {
  if (ed !== e || !e.el.isConnected || e.el.contains(document.activeElement)) return;
  ((e.el.querySelector('.aj-md-ask [data-aj-focus]') ?? e.el.querySelector('.aj-md')) as HTMLElement | null)?.focus({ preventScroll: true });
}
/** 서버의 새 값으로 모달을 다시 짓는다 — 내가 고친 칸은 그대로 둔다(rebaseDraft). 쓰기 뒤 · [새로 불러오기] 가 쓴다. */
async function reloadEd(e: Ed, seen?: J | null): Promise<void> {
  if (!e.x) return;
  //  지금 값을 다시 읽는다. 못 읽으면 다시 읽기가 봐 둔 값(seen)으로 짓는다.
  const got = await api(`${ITEM_URL}/${e.x.id}`).catch(() => null) ?? seen ?? null;
  if (!got) { if (seen === undefined) e.adopt = true; return; }
  if (ed !== e) return;
  const fd = itemDraftOf(got as PlanItem);
  e.now = rebaseDraft(e.orig, e.now, fd);
  e.orig = fd; e.x = got; e.stale = null; e.adopt = false;
  mountEd(e);
}
/** 20초마다 — 열린 모달의 칸은 건드리지 않고, 그사이 서버의 그 항목이 바뀌었는지만 본다(바뀌었으면 띠). */
async function checkStale(e: Ed): Promise<void> {
  if (!e.x || e.saving || e.stale) return;
  const got = await api(`${ITEM_URL}/${e.x.id}`).catch(() => null);
  if (!got || ed !== e || e.saving || !e.x) return;
  if (e.adopt) { e.adopt = false; e.x.updated_at = got.updated_at; return; }
  if (itemStale(e.x.updated_at, got.updated_at)) { e.stale = got; e.paint(); }
}
/** 모달의 속을 지금 담긴 것(e)으로 짓는다 — 고르기 칸을 바꾸면 통째로 다시 짓고(초점은 같은 이름의 칸으로), 글을 치는 동안은 머리 · 띠 · 아래 줄만 고친다(e.paint). */
function mountEd(e: Ed): void {
  const x = e.x, id: number | null = x ? Number(x.id) : null;
  const { cycles, goals, people } = e.ctx;
  const remount = (): void => mountEd(e);
  /** 모달을 떠난다 — 갈 곳에 항목 모달이 없으면 바로 걷는다(그 화면을 다 읽을 때까지 떠 있지 않게. 자리는 swapKids 가 치우며 초점을 연 자리로 돌려준다). */
  const depart = (to: string): void => {
    if (ed === e) ed = null;
    if (!wantKey(new URLSearchParams(to.split('?')[1] ?? ''))) e.el.hidden = true;
    goOr(to);
  };
  const leave = (then?: string | null): void => depart(then ?? closedHref());
  /** 닫으려 한다(✕ · Esc · 바깥 누르기 · 취소 · 앞뒤 항목) — 고친 것이 있으면 확인 창으로 묻는다. then = 닫고 갈 주소(없으면 모달만 닫는다). */
  const tryClose = (then?: string | null): void => {
    const v = closeVerdict(edChanges(e).length, e.saving);
    if (v === 'wait') return;
    if (v === 'ask') { e.ask = { kind: 'close', then: then ?? null, away: !!e.ask?.away }; e.paint(); return; }
    leave(then);
  };
  /** 확인 창만 닫고 계속 고친다(취소 · Esc · 바깥 누르기) — 초점은 paintAsk 가 있던 자리로 돌려준다. 주소가 이미 떠나 있었으면 이 항목의 주소로 되돌린다. */
  const keepEditing = (): void => {
    const a = e.ask;
    e.ask = null;
    e.paint();
    if (a?.away && location.hash !== e.hash) go(e.hash);
  };
  /** 물음에 답했다(저장했거나 저장 안 함) — 가려던 곳으로 간다(어디인지는 askDest). 갈 곳 없이 주소가 이미 떠나 있으면 그 주소를 다시 그린다. */
  const goOn = (a: Ed['ask']): void => depart(askDest(a, location.hash, closedHref()));
  /** 확인 창의 [저장] — 저장하고 가려던 곳으로. 못 보냈으면 창만 닫고 고친 것을 그대로 둔 채 까닭(띠 · 제목 칸 아래)을 보인다. */
  const saveAndClose = async (): Promise<void> => {
    const a = e.ask;
    if (await sendDraft(e)) { toast('저장했어요'); goOn(a); return; }
    keepEditing();
  };
  e.close = (): void => { if (e.ask) keepEditing(); else if (!closeMenu()) tryClose(); };

  // ── 사람(맡은 사람 · 함께 하는 사람) ──
  const known = new Map<string, Owner>();
  for (const o of [x?.owner, ...(x?.with ?? [])] as Array<Owner | null | undefined>) if (o) known.set(ownerToken(o), o);
  const person = (t: string): PersonLite | undefined => people.find((p) => p.id === t);
  const nameOf = (t: string): string => known.get(t)?.name ?? person(t)?.name ?? t.replace(/^agent:/, '');
  const faceOf = (t: string): HTMLElement => { const o = known.get(t), p = person(t); return o ? face(o) : p ? personFace(p.id, 'aj-av', p.name) : face(null); };
  //  멈췄거나 물러난 에이전트에게는 새로 맡길 수 없다. 이미 맡고 있으면 그대로 보인다.
  const canTake = (p: PersonLite): boolean => p.active !== false || p.id === e.now.owner;
  const personOpt = (p: PersonLite): { value: string; label: string } => ({ value: p.id, label: p.kind === 'agent' ? `${p.name}(에이전트)` : p.name });
  //  명부에 없는 쪽(구성원으로 이어지지 않은 에이전트 · 나간 사람)이 맡고 있으면 그 줄을 더해 둔다 — 안 그러면 고르기 칸이 «없음» 으로 보인다.
  const strayOwner = e.now.owner && !person(e.now.owner) ? [{ value: e.now.owner, label: known.get(e.now.owner)?.kind === 'agent' ? `${nameOf(e.now.owner)}(에이전트)` : nameOf(e.now.owner) }] : [];

  // ── 글 칸 ──
  //  제목 — 다른 칸처럼 이름표와 테두리가 있는 글 칸(글자만 조금 크고 굵다). 긴 제목은 줄이 바뀌며 칸이 늘어난다. 새 항목은 열리자마자 여기에 초점이 간다.
  const statement = el('textarea', { class: 'aj-pl-in aj-md-title', rows: '1', 'data-fit': '1', 'aria-label': '제목', 'aria-describedby': 'aj-md-title-err', placeholder: '제목을 적어요', ...(x ? {} : { 'data-aj-focus': '1' }) }) as HTMLTextAreaElement;
  statement.value = e.now.statement;
  const titleErr = el('span', { class: 'aj-md-err', id: 'aj-md-title-err', role: 'alert' }) as HTMLElement;
  statement.addEventListener('input', () => {
    if (/[\r\n]/.test(statement.value)) statement.value = statement.value.replace(/\s*[\r\n]+\s*/g, ' ');   // 제목은 한 줄이다
    e.now.statement = statement.value;
    if (e.noTitle && !draftProblem(e.now)) e.noTitle = false;
    fitText(statement); e.paint();
  });
  const detail = el('textarea', { class: 'aj-pl-in aj-md-detail', rows: '8', 'data-fit': '1', 'aria-label': '자세한 내용', placeholder: '회의에서 나온 이야기, 끝났다고 볼 기준, 참고할 것을 적어요' }) as HTMLTextAreaElement;
  detail.value = e.now.detail;
  detail.addEventListener('input', () => { e.now.detail = detail.value; fitText(detail); e.paint(); });
  //  제목 칸의 Enter 는 줄을 바꾸지 않고 자세한 내용으로 내려간다(Ctrl/⌘+Enter 는 저장 — 틀이 받는다).
  statement.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229 || ev.ctrlKey || ev.metaKey) return;
    ev.preventDefault();
    detail.focus();
  });

  // ── 속성 줄 ──
  const cell = (label: string, ...kids: unknown[]): HTMLElement => el('div', { class: 'aj-pl-field' }, el('span', { class: 'aj-pl-fl' }, label), ...kids);
  const pick = <K extends Exclude<DraftKey, 'with'>>(k: K, options: ReadonlyArray<{ value: string; label: string }>, label: string): HTMLSelectElement =>
    select(options, e.now[k], (v) => { e.now[k] = v; remount(); }, label);
  const inBacklog = e.orig.cycle === '';
  let ownerCell: HTMLElement;
  if (inBacklog) {
    //  백로그는 맡기는 자리가 아니라 쌓아 두는 자리다(#6639 고친 안) — 맡은 사람 대신 쌓은 사람을 보인다.
    const by = stackerOf(x ? x.created_by : String((state.me as { userId?: string } | null)?.userId ?? ''), people, x ? [x as PlanItem] : []);
    const on = stackedDay(x?.created_at);
    ownerCell = cell('쌓은 사람', el('div', { class: 'aj-bl-by' }, el('span', { class: 'aj-who aj-pl-who' }, stackerFace(by), by.name), on ? el('span', { class: 'aj-bl-age' }, `${mmdd(on)}에 적음`) : null),
      el('small', {}, '맡을 사람은 주기에 추가한 뒤 계획 탭에서 정해요.'));
  } else {
    const ownerSel = select([{ value: '', label: '맡은 사람 없음' }, ...people.filter(canTake).map(personOpt), ...strayOwner], e.now.owner, (v) => {
      e.now.owner = v;
      e.now.with = e.now.with.filter((t) => t !== v);   // 맡은 사람이 되면 함께 하는 사람에서는 빠진다(서버도 그렇게 읽는다)
      remount();
    }, '맡은 사람');
    //  함께 하는 사람(#6081) — 같은 칸에서 칩을 빼고 더한다. <label> 로 감싸지 않는다(label 안을 누르면 첫 단추가 눌린다).
    const taken = new Set([e.now.owner, ...e.now.with]);
    const addSel = select([{ value: '', label: e.now.with.length ? '더하기' : '함께 하는 사람 더하기' }, ...people.filter((p) => !taken.has(p.id) && canTake(p)).map(personOpt)], '',
      (v) => { if (v) { e.now.with = [...e.now.with, v]; remount(); } }, '함께 하는 사람 더하기');
    addSel.classList.add('aj-md-withadd');
    if (e.now.with.length) addSel.classList.add('aj-md-withadd-sm');
    ownerCell = cell('맡은 사람', ownerSel, el('div', { class: 'aj-md-with' },
      e.now.with.length ? el('span', { class: 'aj-md-withl' }, '함께') : null,
      e.now.with.map((t) => el('span', { class: 'aj-pl-wchip' }, faceOf(t), el('span', {}, nameOf(t)),
        el('button', { type: 'button', class: 'aj-pl-wx', 'aria-label': `${nameOf(t)} 빼기`, title: '빼기', onclick: () => { e.now.with = e.now.with.filter((k) => k !== t); remount(); } }, icon('x')))),
      addSel));
  }
  const closedCycle = x?.cycle?.status === 'closed';
  const stLabel = (s: string): { value: string; label: string } => ({ value: s, label: ITEM_STATUS_LABEL[s] ?? s });
  let statusCell: HTMLElement | null;
  if (e.orig.status === 'carried_over') {
    statusCell = cell('상태', el('div', { class: 'aj-md-stbox' }, pill(ITEM_STATUS_LABEL.carried_over),
      x?.carried_to_id != null ? el('a', { class: 'aj-pl-link', href: href({ i: String(x.carried_to_id), c: null }), onclick: (ev: MouseEvent) => { ev.preventDefault(); tryClose(href({ i: String(x.carried_to_id), c: null })); } }, '넘긴 항목 보기') : null));
  } else if (e.now.status === 'proposed') {
    statusCell = cell('상태', el('div', { class: 'aj-md-stbox' }, pill(ITEM_STATUS_LABEL.proposed, 'watch'), chipBtn('계획으로 받기', () => { e.now.status = 'planned'; remount(); }, 'aj-primary')));
  } else if (inBacklog && e.orig.status === 'planned' && e.now.status === 'planned') {
    statusCell = null;   // 백로그에 그냥 쌓여 있는 일은 상태가 할 말이 없다
  } else {
    statusCell = field('상태', pick('status', [...(e.orig.status === 'proposed' ? ['proposed'] : []), ...statusChoices(e.orig.status, closedCycle)].map(stLabel), '상태'));
  }
  const due = el('input', { type: 'date', class: 'aj-pl-in', value: e.now.due, 'aria-label': '기한' }) as HTMLInputElement;
  due.addEventListener('change', () => { e.now.due = due.value; remount(); });
  const dueCell = cell('기한', el('div', { class: 'aj-md-due' }, due,
    e.now.due ? el('button', { type: 'button', class: 'aj-ib aj-md-x', 'aria-label': '기한 지우기', title: '기한 지우기', onclick: () => { e.now.due = ''; remount(); } }, icon('x')) : null));
  const props = el('div', { class: 'aj-md-props' },
    ownerCell,
    field('우선순위', pick('priority', [{ value: '', label: '정하지 않음' }, ...Object.entries(PRIORITY_LABEL).map(([value, label]) => ({ value, label }))], '우선순위')),
    statusCell,
    dueCell,
    field('주기', pick('cycle', [{ value: '', label: '백로그(주기에 추가하지 않음)' }, ...cycles.filter((c) => c.status !== 'closed' || String(c.id) === e.orig.cycle).map((c) => ({ value: String(c.id), label: c.title }))], '주기')),
    field('구분', pick('track', [{ value: 'sprint', label: TRACK_LABEL.sprint }, { value: 'fundamental', label: TRACK_LABEL.fundamental }], '구분')));
  (props.querySelector('[aria-label="구분"]') as HTMLElement | null)?.setAttribute('title', '스프린트는 이 주기의 목표에 걸린 일, 펀더멘탈은 계속 해야 하는 일이에요.');

  // ── 더 보기(거의 안 쓰는 칸) — 목적 · 지표, 실행, 스크럼 줄, 몇 주기째 ──
  const goalOpts = [{ value: '', label: '목적 없음' }, ...goals.map((g: J) => ({ value: String(g.id), label: String(g.statement) })),
    ...(e.now.goal && !goals.some((g: J) => String(g.id) === e.now.goal) ? [{ value: e.now.goal, label: '볼 수 없는 목적' }] : [])];
  const goalSel = select(goalOpts, e.now.goal, (v) => { e.now.goal = v; e.now.measure = v === e.orig.goal ? e.orig.measure : ''; remount(); }, '이어진 목적');
  const measures: J[] = goals.find((g: J) => String(g.id) === e.now.goal)?.measures ?? [];
  const measureSel = measures.length ? pick('measure', [{ value: '', label: '지표를 고르지 않음' }, ...measures.map((m: J) => ({ value: String(m.id), label: String(m.label) }))], '움직이려는 지표') : null;
  const moreKids: unknown[] = [el('div', { class: 'aj-md-s aj-pl-grid2' }, field('이어진 목적', goalSel), measureSel ? field('움직이려는 지표', measureSel) : null)];
  const projects: J[] = x?.projects ?? [], lines: J[] = x?.scrum_lines ?? [], chain: J[] = x?.carried_chain ?? [];
  if (x && id != null) {
    //  실행을 잇고 떼는 것은 저장과 따로 바로 보낸다(다른 주소 — plan_item_link). 고치던 칸은 그대로 둔다.
    const link = (body: Record<string, unknown>, done: string): void => { void post(`${ITEM_URL}/${id}/links`, body).then(() => { toast(done); void reloadEd(e); }, (err) => toast('연결하지 못했어요. ' + errText(err), true)); };
    const found = el('div', { class: 'aj-pl-rows' }) as HTMLElement;
    const search = el('input', { type: 'search', class: 'aj-pl-in', placeholder: '프로젝트 · 태스크 이름으로 찾아 잇기', 'aria-label': '이을 프로젝트 · 태스크 찾기' }) as HTMLInputElement;
    let t: ReturnType<typeof setTimeout> | null = null;
    search.addEventListener('input', () => {
      if (t) clearTimeout(t);
      const q = search.value.trim();
      if (!q) { replaceKids(found); return; }
      t = setTimeout(async () => {
        try {
          const r = await api(`/api/ui/v6/projects/semantic?q=${encodeURIComponent(q)}&mode=names&limit=8`);
          const have = new Set(projects.map((p) => p.id));
          replaceKids(found, (r.projects ?? []).filter((p: J) => !have.has(p.id)).map((p: J) => el('button', { type: 'button', class: 'aj-pl-row', onclick: () => link({ add_project_ids: [p.id] }, '이었어요') },
            el('span', { class: 'aj-pl-gi' }, icon(p.level === 'task' || p.level === 'subtask' ? 'task' : 'proj')), el('span', { class: 'aj-pl-rt' }, p.name ?? `#${p.id}`), el('span', { class: 'aj-pl-rr aj-pl-go' }, '잇기'))));
        } catch (err) { replaceKids(found, empty(errText(err))); }
      }, 300);
    });
    const VIA: Record<string, string> = { human: '사람이 이음', agent: '에이전트가 이음', session: '이 항목에서 연 세션' };
    moreKids.push(el('div', { class: 'aj-md-s' }, el('div', { class: 'aj-sub-l' }, '실행', el('span', { class: 'aj-sec-s' }, `${projects.length}개`)),
      projects.length ? el('div', { class: 'aj-pl-rows' }, projects.map((p) => (p.hidden
        ? el('div', { class: 'aj-pl-row' }, el('span', { class: 'aj-pl-gi' }, icon('lock')), el('span', { class: 'aj-pl-rt' }, '볼 수 없는 프로젝트'))
        : el('div', { class: 'aj-pl-row' }, el('span', { class: 'aj-pl-gi' }, icon(p.level === 'project' ? 'proj' : 'task')),
          el('a', { class: 'aj-pl-rt', href: `#/projects2/${p.level === 'project' ? 'p' : 't'}/${p.id}` }, p.name, el('small', {}, [p.parent_name, VIA[p.linked_via] ?? '', p.status_category === 'done' ? '끝남' : ''].filter(Boolean).join(' · '))),
          el('button', { type: 'button', class: 'aj-more', 'aria-label': '이 실행을 떼기', title: '떼기', onclick: () => link({ remove_project_ids: [p.id] }, '뗐어요') }, icon('x'))))))
        : empty('연결된 프로젝트나 태스크가 없어요. AI 세션 없이 하는 일이면 그대로 두세요.'),
      search, found,
      ['proposed', 'planned', 'active'].includes(x.status) ? el('div', { class: 'aj-pl-sess' },
        chipBtn('이 항목으로 세션 열기', (ev) => {
          //  세션을 열면 이 화면을 떠난다 — 고친 것은 먼저 저장하게 한다.
          if (edChanges(e).length) { toast('고친 것을 먼저 저장해 주세요', true); return; }
          void openItemSession(ev.currentTarget as HTMLButtonElement, x);
        }, '', 'plus'),
        el('small', {}, '항목 이름으로 프로젝트를 만들어 세션을 열고, 그 프로젝트를 이 항목의 실행으로 이어요.')) : null));
    if (lines.length) moreKids.push(el('div', { class: 'aj-md-s' }, el('div', { class: 'aj-sub-l' }, '스크럼에 적힌 줄', el('span', { class: 'aj-sec-s' }, `${lines.length}줄`)),
      el('ul', { class: 'aj-ck' }, lines.map((l) => el('li', { class: `aj-ck-i${l.done ? ' aj-done' : ''}` }, el('span', { class: 'aj-st-ic', 'aria-label': l.done ? '끝냄' : '안 끝냄' }, l.done ? icon('check') : null),
        el('div', { class: 'aj-ck-b' }, el('span', { class: 'aj-ck-t' }, l.body), el('span', { class: 'aj-pl-sl' }, face(l.owner), l.owner?.name ?? '', ` · ${shortDay(l.day)}`)))))));
    if (chain.length || x.copied_from_id != null) moreKids.push(el('div', { class: 'aj-md-s' },
      chain.length ? el('p', { class: 'aj-pl-chain' }, `이 일은 ${chain.length + 1}주기째예요(${chain.map((c) => c.cycle_title).filter(Boolean).reverse().join(' → ')}).`) : null,
      x.copied_from_id != null ? el('a', { class: 'aj-pl-link', href: href({ i: String(x.copied_from_id), c: null }), onclick: (ev: MouseEvent) => { ev.preventDefault(); tryClose(href({ i: String(x.copied_from_id), c: null })); } }, '복사해 온 항목 보기') : null));
  }
  const moreBody = el('div', { class: 'aj-md-moreb', id: 'aj-md-more' }, ...moreKids) as HTMLElement;
  moreBody.hidden = !e.more;
  const moreSay = [x?.goal || e.now.goal ? '목적' : '', projects.length ? `실행 ${projects.length}개` : '', lines.length ? `스크럼 ${lines.length}줄` : '', chain.length ? `${chain.length + 1}주기째` : ''].filter(Boolean).join(' · ');
  const moreBtn = el('button', { type: 'button', class: 'aj-md-more', 'aria-expanded': String(e.more), 'aria-controls': 'aj-md-more',
    onclick: () => { e.more = !e.more; moreBody.hidden = !e.more; moreBtn.setAttribute('aria-expanded', String(e.more)); } },
  icon('chevD'), el('b', {}, '더 보기'), el('span', {}, moreSay || (x ? '이어진 목적 · 실행 · 스크럼에 적힌 줄' : '이어진 목적 · 지표'))) as HTMLButtonElement;

  // ── 머리 — 주기 · 구분(작게) · 상태 알약 · 앞 항목 · 다음 항목 ──
  const lead = el('div', { class: 'aj-md-ht' }) as HTMLElement;
  const step = (dir: 'prev' | 'next'): void => { const to = stepItems(e.ctx.order(), id)[dir]; if (to != null) tryClose(href({ i: String(to), new: null })); };
  const cnt = el('span', { class: 'aj-md-cnt', 'aria-live': 'polite' }) as HTMLElement;
  const prevB = el('button', { type: 'button', class: 'aj-chip aj-md-step', 'aria-label': '앞 항목', title: '앞 항목', onclick: () => step('prev') }, icon('chevL'), el('span', {}, '앞 항목')) as HTMLButtonElement;
  const nextB = el('button', { type: 'button', class: 'aj-chip aj-md-step', 'aria-label': '다음 항목', title: '다음 항목', onclick: () => step('next') }, el('span', {}, '다음 항목'), icon('chevR')) as HTMLButtonElement;
  const tools = x ? el('div', { class: 'aj-md-nav' }, cnt, prevB, nextB) : null;

  // ── 띠 — 못 저장한 까닭 · 다른 사람의 고침(묻는 것은 띠가 아니라 확인 창이다) ──
  const bands = el('div', { class: 'aj-md-bands' }) as HTMLElement;
  const band = (tone: string, text: string, ...acts: unknown[]): HTMLElement =>
    el('div', { class: `aj-md-band${tone ? ` aj-t-${tone}` : ''}`, role: tone === 'bad' ? 'alert' : 'status' }, el('span', { class: 'aj-md-bt', say: text }), el('span', { class: 'aj-md-ba' }, ...acts));
  let bandSig = '';

  // ── 아래 줄 — 왼쪽 [삭제] [⋯](넘길 주기가 있을 때만), 오른쪽 «고친 곳 N» [취소] [저장] · 새 항목은 [취소] [저장 후 추가] [저장] ──
  const later = x ? cycles.filter((c) => c.status !== 'closed' && c.id !== x.cycle_id) : [];
  const canCarry = !!x && ['planned', 'active'].includes(e.orig.status) && x.cycle_id != null && later.length > 0;
  const canRemove = !!x && e.orig.status !== 'carried_over';
  /** 삭제를 되돌리는 body — 없으면(닫힌 주기의 항목) 확인 창이 «바로 되돌릴 수 있어요» 를 말하지 않고 알림에 [되돌리기] 도 없다. */
  const back = x && canRemove ? restoreItemBody(x as PlanItem, closedCycle) : null;
  let removing = false;
  /** 다음 주기로 넘긴다(지금 동작 그대로) — 고친 것이 있으면 먼저 저장한다(넘겨받는 쪽에 고친 내용이 가게). */
  const carry = async (c: Cycle): Promise<void> => {
    closeMenu();
    if (!x || (edChanges(e).length && !(await sendDraft(e)))) return;
    try { await post(ITEM_URL, { id: x.id, status: 'carried_over', carry_to: c.id }); }
    catch (err) { e.err = `넘기지 못했어요. ${errText(err)}`; e.paint(); return; }
    toast(`${c.title} 주기로 넘겼어요`);
    await reloadEd(e);
    redraw();
  };
  /** 삭제한다 — 확인 창으로 한 번 더 물은 뒤. «버림» 으로 닫고 주기에서 빼 어느 목록에도 안 보이게 한다(기록은 남는다). 알림의 [되돌리기] 로 제자리에. */
  const remove = async (): Promise<void> => {
    if (!x || id == null || removing) return;
    removing = true; e.paint();
    try { await post(ITEM_URL, removeItemBody(id)); }
    catch (err) { removing = false; e.ask = null; e.err = `삭제하지 못했어요. ${errText(err)}`; e.paint(); return; }
    bl.picked.delete(id);
    toast('삭제했어요.', back ? { ms: 10000, action: { label: '되돌리기', run: () => { void post(ITEM_URL, back).then(() => { toast('되돌렸어요'); redraw(); }, (err) => toast('되돌리지 못했어요. ' + errText(err), true)); } } } : undefined);
    leave();
  };
  //  [⋯] 에는 «다음 주기로 넘기기» 만 남는다 — 넘길 주기가 없으면 [⋯] 를 그리지 않는다.
  const menu = canCarry ? el('div', { class: 'aj-md-menu', role: 'menu' },
    later.map((c) => el('button', { type: 'button', class: 'aj-md-mi', role: 'menuitem', onclick: () => { void carry(c); } }, icon('moveto'), `${c.title} 주기로 넘기기`))) as HTMLElement : null;
  if (menu) menu.hidden = true;
  /** 열린 메뉴를 닫는다 — 닫았으면 true(Esc 한 번은 메뉴만 닫는다). */
  const closeMenu = (): boolean => { if (!menu || menu.hidden) return false; menu.hidden = true; return true; };
  const menuBtn = menu ? el('button', { type: 'button', class: 'aj-chip aj-md-menub', 'aria-label': '더 할 일', title: '다음 주기로 넘기기', 'aria-haspopup': 'menu',
    onclick: () => { menu.hidden = !menu.hidden; if (!menu.hidden) (menu.querySelector('button') as HTMLElement | null)?.focus(); }, glyph: '⋯' }) as HTMLButtonElement : null;
  const delB = canRemove ? chipBtn('삭제', () => { closeMenu(); e.ask = { kind: 'remove', then: null, away: false }; e.paint(); }, 'aj-md-del') : null;
  const note = el('span', { class: 'aj-md-dirty', 'aria-live': 'polite' }) as HTMLElement;
  /** [저장] — 보낸 뒤 서버의 값으로 모달을 다시 짓고 뒤의 보드도 다시 그린다. 모달은 열어 둔다(이어서 고치거나 다음 항목으로). */
  const save = async (): Promise<void> => {
    if (!x) { await create(false); return; }
    if (!edChanges(e).length || !(await sendDraft(e))) return;
    toast('저장했어요');
    await reloadEd(e);
    redraw();
  };
  /** 만들기 — again 이면 같은 모달에서 이어 하나 더 적는다(맡은 사람 · 상태 · 주기 · 구분은 그대로 두고 글만 비운다). */
  const create = async (again: boolean): Promise<void> => {
    const kept = { owner: e.now.owner, status: e.now.status, cycle: e.now.cycle, track: e.now.track };
    if (!(await sendDraft(e))) return;
    toast(again ? '적었어요. 하나 더 적을 수 있어요.' : '적었어요');
    if (!again) { leave(); return; }
    e.orig = blankDraft(kept);
    e.now = { ...e.orig, with: [] };
    mountEd(e);
    (e.el.querySelector('.aj-md-title') as HTMLElement | null)?.focus();
    redraw();
  };
  /** 백로그 항목을 주기에 넣는다 — 고친 것이 있으면 함께 보낸다(보드의 [넣기] 와 같은 쓰기). */
  const putIn = async (c: Cycle): Promise<void> => {
    if (!x || !(await sendDraft(e, (base) => putInBody(e.orig, base, c.id)))) return;
    bl.picked.delete(x.id);
    toast(`${c.title} 주기에 추가했어요`, { ms: 8000, action: { label: '계획에서 보기', run: () => go(href({ c: String(c.id) }, '')) } });
    leave();
  };
  const saveB = chipBtn('저장', () => { void save(); }, 'aj-primary') as HTMLButtonElement;
  saveB.title = touchText('저장', '저장 (Ctrl/⌘+Enter)');
  const live = !!x && ['proposed', 'planned', 'active'].includes(e.orig.status);
  const target = e.ctx.target;
  const putB = x && inBacklog && live
    ? (target ? chipBtn(`${target.title} 주기에 추가`, () => { void putIn(target); }, '', 'plus') : chipBtn('새 주기 만들기', () => tryClose(href({ new: 'cycle' }, '')), '', 'plus'))
    : null;
  const againB = x ? null : chipBtn('저장 후 추가', () => { void create(true); });
  const foot = el('div', { class: 'aj-md-foot' }, delB, menuBtn ? el('span', { class: 'aj-md-menuw' }, menuBtn, menu) : null,
    el('div', { class: 'aj-md-fr' }, note, chipBtn('취소', () => tryClose()), putB, againB, saveB));

  // ── 확인 창 — 저장하지 않고 닫을 때 · 삭제할 때 모달 위에 작은 창으로 묻는다. 그동안 모달은 못 만진다(inert) ──
  let askEl: HTMLElement | null = null, askKind = '', askFrom: HTMLElement | null = null;
  /** 확인 창의 단추 — 저장 = 저장하고 가려던 곳으로, 저장 안 함 = 고친 것을 버리고 가려던 곳으로, 취소 = 창만 닫고 계속 고친다, 삭제 = 삭제한다. */
  const answer = (key: AskButton['key']): void => {
    if (!e.ask || e.saving || removing) return;
    if (key === 'save') void saveAndClose();
    else if (key === 'discard') goOn(e.ask);
    else if (key === 'remove') void remove();
    else keepEditing();
  };
  const focusAsk = (): void => { (askEl?.querySelector('[data-aj-focus]') as HTMLElement | null)?.focus({ preventScroll: true }); };
  const paintAsk = (): void => {
    const kind = e.ask?.kind ?? '';
    if (kind !== askKind) {
      const act = document.activeElement as HTMLElement | null;
      if (!askKind) askFrom = act && panel.contains(act) ? act : null;   // 창이 닫히면 초점을 돌려줄 자리
      askKind = kind;
      askEl?.remove();
      askEl = e.ask ? askDialog(askSpec(e.ask.kind, !!back), answer) : null;
      panel.inert = !!askEl;
      if (askEl) { e.el.append(askEl); focusAsk(); }
      else (e.noTitle ? statement : askFrom?.isConnected ? askFrom : panel).focus({ preventScroll: true });
    }
    //  보내는 동안은 단추를 잠근다(두 번 눌러 두 번 보내지 않게).
    if (askEl) for (const b of Array.from(askEl.querySelectorAll('button'))) b.disabled = e.saving || removing;
  };

  e.paint = (): void => {
    const ch = edChanges(e), n = ch.length;
    const cy = cycles.find((c) => String(c.id) === e.now.cycle);
    replaceKids(lead, el('h2', { class: 'aj-md-crumb' }, x ? null : el('b', {}, '새 항목'), el('span', {}, cy ? cy.title : '백로그'), el('span', {}, TRACK_LABEL[e.now.track] ?? e.now.track)),
      x ? pill(ITEM_STATUS_LABEL[e.now.status] ?? e.now.status, statusTone(e.now.status)) : null,
      chain.length ? el('span', { class: 'aj-carry-badge' }, `${chain.length + 1}주기째`) : null);
    if (tools) {
      const s = stepItems(e.ctx.order(), id);
      cnt.textContent = s.at >= 0 ? `${s.at + 1} / ${s.total}` : '';
      prevB.disabled = s.prev == null; nextB.disabled = s.next == null;
    }
    //  띠는 내용이 바뀔 때만 다시 짓는다(글을 칠 때마다 지으면 띠의 단추가 초점을 잃는다).
    const sig = JSON.stringify([e.err, !!e.stale, n > 0]);
    if (sig !== bandSig) {
      bandSig = sig;
      replaceKids(bands,
        e.err ? band('bad', e.err, el('button', { type: 'button', class: 'aj-ib aj-md-x', 'aria-label': '알림 닫기', onclick: () => { e.err = ''; e.paint(); } }, icon('x'))) : null,
        e.stale ? band('', n ? '다른 사람이 이 항목을 고쳤어요. 새로 불러와도 내가 고친 칸은 그대로 둬요.' : '다른 사람이 이 항목을 고쳤어요', chipBtn('새로 불러오기', () => { void reloadEd(e, e.stale); }, '', 'refresh')) : null);
    }
    note.textContent = x && n ? `고친 곳 ${n}` : '';
    note.title = ch.map((k) => DRAFT_LABEL[k]).join(' · ');
    //  제목이 비어도 [저장] 은 눌린다 — 눌러야 칸 아래에 «제목을 적어 주세요» 가 나오고 초점이 간다.
    titleErr.textContent = e.noTitle ? draftProblem(e.now) ?? '' : '';
    titleErr.hidden = !e.noTitle;
    if (e.noTitle) statement.setAttribute('aria-invalid', 'true'); else statement.removeAttribute('aria-invalid');
    saveB.disabled = e.saving || (!!x && !n);
    saveB.textContent = e.saving ? '저장하는 중' : '저장';
    if (putB) putB.disabled = e.saving;
    if (againB) againB.disabled = e.saving;
    paintAsk();
  };

  const panel = modalPanel(x ? '계획 항목' : '새 계획 항목', () => e.close(), [
    el('div', { class: 'aj-md-s aj-md-top' }, el('label', { class: 'aj-pl-field' }, el('span', { class: 'aj-pl-fl' }, '제목'), statement, titleErr)),
    el('div', { class: 'aj-md-s' }, props),
    el('div', { class: 'aj-md-s' }, el('label', { class: 'aj-pl-field' }, el('span', { class: 'aj-pl-fl' }, '자세한 내용'), detail)),
    el('div', { class: 'aj-md-s aj-md-mores' }, moreBtn, moreBody),
  ], { lead, tools, bands, foot, submit: () => { if (!saveB.disabled) void save(); } });
  if (id != null) panel.dataset.item = String(id);
  //  메뉴 밖을 누르면 메뉴를 닫는다.
  panel.addEventListener('click', (ev: MouseEvent) => { if (menu && menuBtn && !menu.contains(ev.target as Node) && !menuBtn.contains(ev.target as Node)) closeMenu(); });
  e.paint();
  //  묻는 중에 다시 지었으면(드물다) 확인 창도 새 판 위에 다시 세우고 초점을 그 창에 둔다.
  keepFocus(e.el, () => replaceKids(e.el, panel, askEl));
  focusAsk();
  if (e.el.isConnected) { fitText(statement); fitText(detail); }
}
/** 지난 계획 복사(#6081) — 앞 주기의 항목을 골라 이 주기에 같은 내용으로 적는다. 원래 항목은 그대로 둔다.
 *  못 끝낸 일(계획 · 진행)은 처음부터 골라 두고, 끝낸 일 · 버린 일 · 넘긴 일은 골라야 들어간다. 이 주기에 이미 복사해 온 항목은 고를 수 없다.
 *  복사본은 copied_from_id 로 원래 항목을 가리킨다 — 앞 주기를 닫으며 못 끝낸 일을 넘길 때 복사본이 있는 일은 또 넘기지 않는다(서버). */
async function copyModal(cycle: Cycle, cycles: Cycle[], items: PlanItem[]): Promise<HTMLElement> {
  const close = (): void => go(href({ copy: null, from: null }));
  const earlier = cycles.filter((c) => c.id !== cycle.id && c.period[0] < cycle.period[0]).sort((a, b) => (a.period[0] < b.period[0] ? 1 : -1));
  const fromId = Number(cur?.params.get('from')) || earlier[0]?.id;
  const from = earlier.find((c) => c.id === fromId) ?? earlier[0];
  if (!from) return modal('지난 계획 복사', close, [empty('앞 주기가 없어요.')], { small: true });
  let src: J;
  try { src = await api(`/api/ui/record/plan?cycle_id=${from.id}`); }
  catch (e) { return modal('지난 계획 복사', close, [empty(errText(e))], { small: true }); }
  const already = new Set(items.map((x) => x.copied_from_id).filter((v): v is number => v != null));
  const rows: PlanItem[] = src.items ?? [];
  const picks = new Map<number, HTMLInputElement>();
  const list = rows.length ? el('div', { class: 'aj-pl-rows aj-pl-copylist' }, rows.map((x) => {
    const done = already.has(x.id);
    const box = el('input', { type: 'checkbox', 'aria-label': x.statement, ...(done ? { disabled: true } : ['planned', 'active'].includes(x.status) ? { checked: 'checked' } : {}) }) as HTMLInputElement;
    if (!done) picks.set(x.id, box);
    return el('label', { class: `aj-pl-row aj-pl-copyrow aj-s-${x.status}` }, box, face(x.owner),
      el('span', { class: 'aj-pl-rt' }, x.statement, withChip(x.with)),
      el('span', { class: 'aj-pl-rr' }, done ? '이미 복사함' : ITEM_STATUS_LABEL[x.status] ?? x.status));
  })) : empty('그 주기에는 계획 항목이 없어요.');
  const noteBox = from.note_md && !cycle.note_md ? el('input', { type: 'checkbox', checked: 'checked', 'aria-label': '집중할 것도 복사' }) as HTMLInputElement : null;
  const go2 = chipBtn('복사하기', (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    const chosen = rows.filter((x) => picks.get(x.id)?.checked);
    if (!chosen.length && !noteBox?.checked) { toast('복사할 항목을 골라 주세요', true); return; }
    void send(b, async () => {
      for (const x of chosen) {
        await post('/api/ui/record/plan/items', {
          statement: x.statement, cycle_id: cycle.id, track: x.track, copied_from_id: x.id,
          ...(x.detail_md ? { detail_md: x.detail_md } : {}), ...(x.priority ? { priority: x.priority } : {}),
          owner: x.owner ? (x.owner.kind === 'agent' ? { agent: x.owner.key ?? x.owner.id.replace(/^agent:/, '') } : { member: x.owner.id }) : { none: true },
          ...(x.with?.length ? { with: x.with.map((o) => (o.kind === 'agent' ? { agent: o.key ?? o.id.replace(/^agent:/, '') } : { member: o.id })) } : {}),
          ...(x.goal && !x.goal.hidden ? { goal_id: x.goal.id, ...(x.measure ? { measure_id: x.measure.id } : {}) } : {}),
        });
      }
      if (noteBox?.checked && from.note_md) await post('/api/ui/record/plan/cycles', { id: cycle.id, note_md: from.note_md });
      go(href({ copy: null, from: null }));
    }, chosen.length ? `${chosen.length}개를 복사했어요. 고칠 것은 이 주기에서 고쳐요.` : '집중할 것을 복사했어요');
  }, 'aj-primary');
  return modal('지난 계획 복사', close, [
    el('div', { class: 'aj-md-s' }, field('어느 주기에서', select(earlier.map((c) => ({ value: String(c.id), label: `${c.title} · ${CYCLE_STATUS_LABEL[c.status] ?? c.status}` })), String(from.id),
      (v) => go(href({ from: v })), '복사해 올 주기')),
      el('p', { class: 'aj-pl-hint' }, `고른 항목을 ${cycle.title} 주기에 같은 내용(맡은 쪽, 함께 하는 쪽, 우선순위, 목적, 자세한 내용)으로 적어요. 원래 항목은 그대로 두고, 앞 주기를 닫을 때 복사해 온 일은 다시 넘기지 않아요.`)),
    el('div', { class: 'aj-md-s' }, el('div', { class: 'aj-sub-l' }, '항목', el('span', { class: 'aj-sec-s' }, `${rows.length}개`)), list),
    noteBox ? el('div', { class: 'aj-md-s' }, el('label', { class: 'aj-pl-copynote' }, noteBox, el('span', { say: '[이 주기에 집중할 것]도 복사' }), el('small', {}, from.note_md ?? ''))) : null,
  ], { small: true, sub: el('span', { class: 'aj-md-sub' }, '계획'), foot: el('div', { class: 'aj-md-acts' }, chipBtn('취소', close), go2) });
}
/** 이 주기의 지표 판 — 스크럼의 «지난주와 견주면» 과 같은 꼴. */
function kpi(v: string, label: string, sub?: string | null, tone = ''): HTMLElement {
  return el('div', { class: `aj-kpi${tone ? ` aj-t-${tone}` : ''}` }, el('span', { class: 'aj-kl' }, label), el('b', {}, v), sub ? el('span', { class: 'aj-kp0', say: sub }) : null);
}
/** 주기 닫기를 되돌린다 — 주기를 다시 열고, 다음 주기로 넘긴 항목 가운데 그쪽에서 아직 끝내거나 버리지 않은 것을 되가져온다(무엇을: reopenPlan).
 *  넘겨받은 쪽의 사본은 지우는 길이 없어 «버림» 으로 닫고 주기에서 뺀다(어느 목록에도 안 보이고, 기록은 남는다). prev 는 닫기 직전의 상태(바로 되돌릴 때). */
async function reopenCycle(cycleId: number, prev?: Map<number, string>): Promise<{ back: number; kept: number }> {
  await post('/api/ui/record/plan/cycles', { id: cycleId, status: 'active' });
  const b = await api(`/api/ui/record/plan?cycle_id=${cycleId}`);
  const items: PlanItem[] = b.items ?? [];
  const copies = new Map<number, CarriedCopy | null>();
  for (const x of items) if (x.status === 'carried_over' && x.carried_to_id != null) copies.set(x.carried_to_id, await api(`/api/ui/record/plan/items/${x.carried_to_id}`).catch(() => null));
  const plan = reopenPlan(items, copies, prev);
  for (const st of plan.steps) {
    if (st.addToOrig.length) await post(`/api/ui/record/plan/items/${st.orig}/links`, { add_project_ids: st.addToOrig });
    if (st.removeFromCopy.length) await post(`/api/ui/record/plan/items/${st.copy}/links`, { remove_project_ids: st.removeFromCopy });
    await post('/api/ui/record/plan/items', { id: st.copy, status: 'dropped', clear: ['cycle_id'], close_note: `주기 닫기를 되돌려 원래 항목 #${st.orig} 로 돌아갔다` });
    await post('/api/ui/record/plan/items', { id: st.orig, status: st.origStatus });
  }
  return { back: plan.steps.length, kept: plan.kept.length };
}
/** 주기 닫기 — 한 번 눌러 바로 닫지 않는다. 못 끝낸 일이 어디로 가는지 보이고, 넘길지 둘지 고른 뒤 닫는다. 닫은 뒤에도 [되돌리기]. */
function closeModal(cycle: Cycle, cycles: Cycle[], items: PlanItem[]): HTMLElement {
  const close = (): void => go(href({ close: null }));
  const live = items.filter((x) => x.status === 'planned' || x.status === 'active');
  const next = nextCycleOf(cycle, cycles);
  let carry = live.length > 0;
  const target = next ? `«${next.title}»` : '같은 길이의 새 주기';
  const opt = (on: boolean, label: string): HTMLButtonElement => el('button', { type: 'button', role: 'radio', 'aria-checked': String(on === carry),
    onclick: () => { carry = on; for (const [v, bt] of opts) bt.setAttribute('aria-checked', String(v === carry)); sayInto(hint, hintText()); } }, label) as HTMLButtonElement;
  // 고른 쪽에 따라 무슨 일이 생기는지 — 넘기면 다음 주기에 사본이 생기고, 두면 이 주기에 그대로 남는다
  const hintText = (): string => carry
    ? `넘기면 여기 항목은 '넘김'으로 닫히고, ${target}에 같은 일이 '계획'으로 새로 생겨요. 닫은 뒤에도 [주기 다시 열기]로 되돌릴 수 있어요.`
    : '두면 못 끝낸 일은 이 주기에 그대로 남고 다음 주기로는 가지 않아요. 나중에 [주기 다시 열기]로 이어 갈 수 있어요.';
  const hint = el('small', {}, '');
  const opts: Array<[boolean, HTMLButtonElement]> = [[true, opt(true, `${target} 로 넘기기`)], [false, opt(false, '이 주기에 두기')]];
  const pick = live.length ? el('div', { class: 'aj-seg', role: 'radiogroup', 'aria-label': '못 끝낸 일' }, opts.map((o) => o[1])) : null;
  const go2 = chipBtn('주기 닫기', (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    if (b.disabled) return;
    b.disabled = true;
    const prev = new Map(live.map((x) => [x.id, x.status] as [number, string]));
    post('/api/ui/record/plan/cycles', { id: cycle.id, status: 'closed', carry_unfinished: carry && live.length > 0 }).then((r: J) => {
      go(href({ close: null }));
      const n = (r?.carried_item_ids ?? []).length;
      toast(n ? `주기를 닫고 못 끝낸 ${n}개를 ${r.carried_to?.title ?? '다음 주기'}로 넘겼어요` : '주기를 닫았어요', {
        ms: 15000,
        action: { label: '되돌리기', run: () => {
          reopenCycle(cycle.id, prev).then((o) => { toast(o.back ? `주기를 다시 열고 넘겼던 ${o.back}개를 가져왔어요.` : '주기를 다시 열었어요.'); redraw(); }, (err) => { toast('주기를 다시 열지 못했어요. ' + errText(err), true); redraw(); });
        } },
      });
      redraw();
    }, (err) => { b.disabled = false; toast('주기를 마치지 못했어요. ' + errText(err), true); });
  }, 'aj-primary');
  const body: unknown[] = [el('div', { class: 'aj-md-s' },
    el('p', { class: 'aj-pl-say' }, live.length
      ? `이 주기에 아직 못 끝낸 일이 ${live.length}개 있어요(진행 ${live.filter((x) => x.status === 'active').length} · 계획 ${live.filter((x) => x.status === 'planned').length}).`
      : '이 주기에 못 끝낸 일이 없어요.'),
    // label 로 감싸면 글을 눌러도 첫 단추(넘기기)가 눌린다 — div 로 둔다
    pick ? el('div', { class: 'aj-pl-field' }, el('span', { class: 'aj-pl-fl' }, '못 끝낸 일은'), pick, (sayInto(hint, hintText()), hint)) : null)];
  if (live.length) body.push(el('div', { class: 'aj-md-s' }, el('div', { class: 'aj-pl-rows' }, live.map((x) => el('div', { class: `aj-pl-row aj-s-${x.status}` },
    dot(statusTone(x.status)), face(x.owner), el('span', { class: 'aj-pl-rt' }, x.statement), el('span', { class: 'aj-pl-rr' }, ITEM_STATUS_LABEL[x.status] ?? x.status))))));
  return modal(`${cycle.title} 닫기`, close, body, { small: true, sub: el('span', { class: 'aj-md-sub' }, '주기 닫기'), foot: el('div', { class: 'aj-md-acts' }, chipBtn('취소', close), go2) });
}
/** 주기 다시 열기 — 닫을 때 넘긴 일을 다음 주기에서 되가져오니(그쪽에서 사라진다) 한 번 더 묻는다. */
function reopenModal(cycle: Cycle, items: PlanItem[]): HTMLElement {
  const close = (): void => go(href({ reopen: null }));
  const moved = items.filter((x) => x.status === 'carried_over' && x.carried_to_id != null);
  const ok = chipBtn('다시 열기', (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    if (b.disabled) return;
    b.disabled = true;
    reopenCycle(cycle.id).then((o) => {
      go(href({ reopen: null }));
      toast(o.back ? `주기를 다시 열고 넘겼던 ${o.back}개를 가져왔어요.${o.kept ? ` ${o.kept}개는 다음 주기에서 이미 끝내거나 뺐기 때문에 그대로 두었어요.` : ''}` : '주기를 다시 열었어요.');
      redraw();
    }, (err) => { b.disabled = false; toast('주기를 다시 열지 못했어요. ' + errText(err), true); redraw(); });
  }, 'aj-primary');
  return modal(`${cycle.title} 다시 열기`, close, [el('div', { class: 'aj-md-s' },
    el('p', { class: 'aj-pl-say' }, moved.length
      ? `닫을 때 다음 주기로 넘긴 일이 ${moved.length}개 있어요. 다시 열면 그 가운데 다음 주기에서 아직 끝내거나 버리지 않은 것을 이 주기로 되가져와요. 다음 주기에서는 빠져요.`
      : '이 주기를 다시 진행 중으로 돌려요.')),
  moved.length ? el('div', { class: 'aj-md-s' }, el('div', { class: 'aj-pl-rows' }, moved.map((x) => el('div', { class: 'aj-pl-row' }, face(x.owner), el('span', { class: 'aj-pl-rt' }, x.statement))))) : null],
  { small: true, sub: el('span', { class: 'aj-md-sub' }, '주기 다시 열기'), foot: el('div', { class: 'aj-md-acts' }, chipBtn('취소', close), ok) });
}
/** 볼 수 있는 연결만 선택한다. 주기 요약·복사·마감은 늘 전체 주기를 사용한다. */
function projectPlans(params: URLSearchParams, items: PlanItem[]) {
  const selected = selectedWork(params);
  if (!selected) return null;
  const project = selected.kind === 'p';
  let name = '';
  const related = items.filter(item => item.projects?.some(p => {
    if (p.hidden) return false;
    if (p.id === selected.id) { name ||= p.name || ''; return true; }
    if (project && p.parent_id === selected.id) { name ||= p.parent_name || ''; return true; }
    return false;
  }));
  const only = params.get('linked') === '1';
  const title = name || (project ? '프로젝트 #' : '과업 #') + selected.id;
  const bar = el('div', { class: 'aj-pl-scope' },
    el('a', { class: 'aj-pl-link', title, href: '#/projects2/' + selected.kind + '/' + selected.id }, title),
    el('button', {
      class: 'aj-mini', type: 'button', 'aria-label': '연결된 계획만 보기', 'aria-pressed': String(only),
      onclick: () => go(href({ linked: only ? null : '1', i: null })),
    }, only ? '전체 계획 보기' : '연결된 계획만 보기 · ' + related.length + '개'));
  return { only, bar, related };
}

let planSeq = 0, lastPlanSig = '';
/** quiet = 조용히 다시 읽기(아래 polling) — 읽은 것이 지난번과 같으면 화면을 건드리지 않고, 못 읽어도 지금 화면을 그대로 둔다. */
async function renderPlan(host: HTMLElement, params: URLSearchParams, quiet = false): Promise<void> {
  const mine = ++planSeq;
  if (!quiet) askIfAway(params);
  const q = new URLSearchParams({ backlog: 'true' });
  if (params.get('c')) q.set('cycle_id', String(params.get('c')));
  let b: J, g: J, people: PersonLite[];
  try {
    [b, g, people] = await Promise.all([api(`/api/ui/record/plan?${q}`), api('/api/ui/record/goals').catch(() => ({ goals: [] })), peopleFaces().catch(() => [])]);
  } catch (e) {
    if (mine !== planSeq) return;
    if (quiet) { quietFailed(); return; }
    replaceKids(host, el('div', { class: 'aj-card aj-emptybox' }, el('p', { say: `계획을 불러오지 못했어요. ${errText(e)}` }), chipBtn('다시 불러오기', () => redraw())));
    return;
  }
  quietOk();
  const sig = JSON.stringify([params.toString(), b.cycle, b.cycles, b.items, b.backlog, b.summary, (g.goals ?? []).map((x: J) => [x.id, x.statement])]);
  if (quiet && (mine !== planSeq || sig === lastPlanSig)) return;
  lastPlanSig = sig;
  const cycle: Cycle | null = b.cycle, cycles: Cycle[] = b.cycles ?? [], items: PlanItem[] = b.items ?? [], backlog: PlanItem[] = b.backlog ?? [];
  const related = cycle && projectPlans(params, items);
  const filtered = !!related?.only, shown = related?.only ? related.related : items;
  const view = params.get('v') || localStorage.getItem(VIEW_KEY) || 'board';
  const tools: unknown[] = [chipBtn('새 주기', () => go(href({ new: 'cycle' })), '', 'plus')];
  //  지난 계획 복사(#6081 · «이전 회고나 스프린트 계획회의를 복사해 오면 편할 듯 — 거기서 수정하는 게 편하니까»).
  if (cycle && cycle.status !== 'closed' && cycles.some((c) => c.id !== cycle.id && c.period[0] < cycle.period[0]))
    tools.push(chipBtn('지난 계획 복사', () => go(href({ copy: 'plan', i: null, new: null, close: null })), '', 'copy'));
  if (cycle?.status === 'planned') tools.push(chipBtn('계획 회의 마치기', (e) => { void send(e.currentTarget as HTMLButtonElement, () => post('/api/ui/record/plan/cycles', { id: cycle.id, status: 'active' }), '이 주기를 시작했어요'); }, 'aj-primary'));
  if (cycle?.status === 'active') tools.push(chipBtn('주기 닫기', () => go(href({ close: 'cycle', i: null, new: null }))));
  if (cycle?.status === 'closed') tools.push(chipBtn('주기 다시 열기', () => go(href({ reopen: 'cycle', i: null, new: null }))));
  //  휴대폰은 단추 하나만 세우고(지금 할 일이 있으면 그것) 모두를 [⋯] 에 담는다.
  if (tools.length > 1) {
    const all = tools.slice() as HTMLButtonElement[];
    (all.find((t) => t.classList.contains('aj-primary')) ?? all[0]).classList.add('aj-keep');
    tools.push(barMore('이 주기', () => all.filter((t) => !t.classList.contains('aj-keep')).map((t) => ({ label: t.textContent ?? '', run: () => t.click() }))));
  }
  const s = b.summary ?? {};
  const kids: unknown[] = [el('div', { class: 'aj-bar' }, cycleNav(cycle, cycles), el('div', { class: 'aj-tools' }, ...tools))];
  if (!cycle) {
    kids.push(el('div', { class: 'aj-card aj-emptybox' }, el('h2', {}, '계획할 기간을 정하세요'), el('p', {}, '주기를 만들면 그 기간에 끝낼 일을 적을 수 있어요.'),
      chipBtn('이번 주로 주기 만들기', (e) => { void send(e.currentTarget as HTMLButtonElement, () => post('/api/ui/record/plan/cycles', { period_start: mondayOf(b.as_of) }), '주기를 만들었어요'); }, 'aj-primary')));
  } else {
    if (cycle.note_md) kids.push(el('section', { class: 'aj-card aj-pl-focus' }, el('h3', {}, '이 주기에 집중할 것'), el('p', {}, cycle.note_md)));
    const total = s.total ?? items.length, done = s.done ?? items.filter((x) => x.status === 'done').length;
    const active = items.filter((x) => x.status === 'active').length;
    kids.push(el('section', { class: 'aj-card aj-scard aj-pl-sum', 'aria-label': '이 주기 요약' },
      el('h3', {}, '이 주기 요약'),
      el('div', { class: 'aj-kpis aj-pl-kpis' },
      kpi(`${total}개`, '이번 주기 계획', cycleProgress(total, done)),
      kpi(total ? `${Math.round(done / total * 100)}%` : '–', '끝낸 비율', `${done}개 끝냄 · ${active}개 진행 중`),
      kpi(`${s.proposed ?? 0}개`, '받을 제안', s.proposed ? '보드의 [제안] 칸에서 받아요' : null, s.proposed ? 'watch' : ''),
      kpi(`${s.no_goal ?? 0}개`, '목적을 정하지 않은 일', null),
      kpi(`${s.unlinked ?? 0}개`, '연결된 프로젝트나 태스크가 없는 일', null))));
    kids.push(el('div', { class: 'aj-pl-viewbar' },
      seg(VIEWS, view, (k) => { localStorage.setItem(VIEW_KEY, k); go(href({ v: k })); }, '계획 보기 방식', 'aj-modes'), related?.bar));
    if (filtered && !shown.length) kids.push(el('div', { class: 'aj-card aj-emptybox' }, el('p', {}, '이 주기에 연결된 계획이 없습니다.')));
    else kids.push(view === 'table' ? tableView(shown) : view === 'people' ? groupedView(peopleGroups(shown), true, !filtered && cycle.status !== 'closed')
      : view === 'goals' ? groupedView(goalGroups(shown), false) : boardView(shown, cycle, !filtered));
    if (!filtered && view !== 'board' && cycle.status !== 'closed') kids.push(el('div', { class: 'aj-card aj-pl-addcard' }, quickAdd(cycle.id, touchText('끝낼 일을 적고 [완료]를 누르세요', '끝낼 일을 적고 Enter를 누르세요'), {}, '', (statement) => openNewItem({ st: 'planned', statement }))));
    if (!filtered) kids.push(unlinkedSection(cycle));
  }
  if (!filtered) kids.push(el('section', { class: 'aj-card aj-scard aj-pl-backlog', 'aria-label': '백로그' },
    el('h3', {}, '백로그', el('span', {}, `${backlog.length}개 · 아직 주기에 넣지 않은 일`), el('a', { class: 'aj-pl-link aj-bl-more', href: href({}, 'backlog') }, '백로그에서 보기')),
    backlog.length ? el('div', { class: 'aj-pl-rows' }, backlog.map((x) => el('div', { class: `aj-pl-row aj-s-${x.status}`, 'data-item': String(x.id) }, dot(statusTone(x.status)), face(x.owner),
      el('a', { class: 'aj-pl-rt', href: href({ i: String(x.id) }) }, x.statement, x.goal && !x.goal.hidden ? el('small', {}, ` · ${x.goal.statement}`) : null),
      cycle && cycle.status !== 'closed' ? el('button', { type: 'button', class: 'aj-mini', onclick: () => { void send(null, () => post('/api/ui/record/plan/items', { id: x.id, cycle_id: cycle.id, ...(x.status === 'proposed' ? {} : { status: 'planned' }) })); } }, icon('plus'), '이 주기에 넣기') : null)))
      : empty('아직 주기에 넣지 않은 일이 없어요.'), quickAdd(null, touchText('나중에 할 일을 적고 [완료]를 누르세요', '나중에 할 일을 적고 Enter를 누르세요'), {}, '', (statement) => openNewItem({ backlog: true, statement }))));
  //  모달 — 항목(고친 채 떠난 것 포함)이 먼저다. 앞 · 다음 항목은 지금 이 보기 방식에 보이는 차례로 넘긴다.
  const openCycle = cycle && cycle.status !== 'closed' ? cycle : null;
  const im = await itemModalFor(params, { cycles, goals: g.goals ?? [], people, cycle: openCycle, target: openCycle ?? pickTargetCycle(cycles, b.as_of), today: b.as_of,
    order: () => planOrder(view, shown, filtered ? [] : backlog) });
  if (im) kids.push(im);
  else if (params.get('new') === 'cycle') kids.push(cycleModal(cycles, b.as_of));
  else if (params.get('copy') === 'plan' && cycle && cycle.status !== 'closed') kids.push(await copyModal(cycle, cycles, items));
  else if (params.get('close') === 'cycle' && cycle && cycle.status === 'active') kids.push(closeModal(cycle, cycles, items));
  else if (params.get('reopen') === 'cycle' && cycle && cycle.status === 'closed') kids.push(reopenModal(cycle, items));
  if (mine !== planSeq) return;
  swapKids(host, kids);
}
/** 적다 만 «한 줄 더하기» 의 글 — 자리 글(placeholder)로 같은 칸을 알아본다. */
function readDrafts(host: HTMLElement): Map<string, string> {
  const drafts = new Map<string, string>();
  for (const inp of Array.from(host.querySelectorAll('.aj-pl-add')) as HTMLTextAreaElement[]) if (inp.value) drafts.set(inp.placeholder, inp.value);
  return drafts;
}
function writeDrafts(host: HTMLElement, drafts: ReadonlyMap<string, string>): void {
  for (const inp of Array.from(host.querySelectorAll('.aj-pl-add')) as HTMLTextAreaElement[]) {
    const v = drafts.get(inp.placeholder);
    if (v) { inp.value = v; inp.dispatchEvent(new Event('input')); }   // 높이와 «더하기» 단추를 맞춘다
  }
}
/** 모달을 연 자리 — 닫으면 초점을 거기로 돌려준다. 다시 그리면 마디가 바뀌므로 무엇이었는지(항목 번호 · 단추의 글)로 기억한다. */
let opener: { item?: string; text?: string } | null = null;
function openerOf(host: HTMLElement): typeof opener {
  const a = document.activeElement as HTMLElement | null;
  if (!a || !host.contains(a)) return null;
  const item = (a.closest('[data-item]') as HTMLElement | null)?.dataset.item;
  return item ? { item } : a.matches('button, a') ? { text: (a.textContent ?? '').trim() } : null;
}
function focusOpener(host: HTMLElement, o: typeof opener): void {
  if (!o) return;
  const hit = o.item ? host.querySelector(`[data-item="${o.item}"]`) as HTMLElement | null
    : (Array.from(host.querySelectorAll('button, a')) as HTMLElement[]).find((n) => (n.textContent ?? '').trim() === o.text) ?? null;
  const to = hit && !hit.matches('a, button, [tabindex]') ? hit.querySelector('a, button') as HTMLElement | null : hit;
  to?.focus({ preventScroll: true });
}
/** 칸의 내용을 새로 그린 것으로 바꿔 끼운다(계획 · 백로그가 함께 쓴다).
 *  다시 그려도 하던 자리를 잃지 않게 — 모달의 스크롤과 초점(같은 마디 · 같은 이름의 칸), 적다 만 «한 줄 더하기» 의 글을 새 화면에 옮긴다.
 *  모달이 새로 열리면 초점을 모달에 가두고(확인 창이 서 있으면 그 창 · 아니면 판 또는 만들기의 제목 칸), 닫히면 연 자리로 돌려준다. */
function swapKids(host: HTMLElement, kids: unknown[]): void {
  const was = host.querySelector('.aj-md-back') as HTMLElement | null;
  if (!was) opener = openerOf(host) ?? opener;
  const lastItem = (was?.querySelector('.aj-md') as HTMLElement | null)?.dataset.item;   // 앞 · 다음으로 넘기다 닫았으면 마지막에 본 항목의 자리로
  const drafts = readDrafts(host);
  const kept = keepFocus(was, () => { replaceKids(host, ...kids); writeDrafts(host, drafts); }, host);
  const now = host.querySelector('.aj-md-back') as HTMLElement | null;
  if (now) {
    if (!was) now.classList.add('aj-md-pop');   // 처음 열릴 때만 떠오른다(앞 · 다음 항목으로 넘길 때는 깜빡이지 않게)
    now.dispatchEvent(new CustomEvent('aj-attached'));
    //  모달이 열려 있으면 초점을 모달에 둔다 — Esc 가 바로 닫고, 화면 낭독기가 모달부터 읽는다(붙은 뒤라야 초점이 간다).
    if (!kept) ((now.querySelector('.aj-md-ask [data-aj-focus]') ?? now.querySelector('[data-aj-focus]') ?? now.querySelector('.aj-md')) as HTMLElement | null)?.focus({ preventScroll: true });
  } else if (was) { focusOpener(host, lastItem ? { item: lastItem } : opener); opener = null; }
}

// ═══ 백로그(#6639) ══════════════════════════════════════════════════════════════════════════════
//  아직 주기에 넣지 않은 살아 있는 계획 항목(서버 plan_board {backlog:true}). 12/18 회의 «백로그를 만들어 거기 올려 두고 떼서 쓰자».
//  고친 안(원준 2026-12-21): 맡기는 자리가 아니라 쌓아 두는 자리다 — 누가 쌓았는지(created_by)로만 칸을 나눈다. 나 → 다른 사람 → 에이전트.
//  사람이 많아 칸이 좁아지면 사람마다 한 줄로 바꾼다(backlogUseLanes). 끌어다 놓기는 같은 칸 안에서 차례만 바꾼다(셈은 backlogMove).
//  «한눈에 보기» 판은 스위치로 켤 때만 나오고, 켠 것은 사람마다 기억한다(localStorage · backlogSumKey).
//  거르기 · 고른 항목 · 넣을 주기는 이 화면을 보는 동안만 기억한다(주소에 싣지 않는다. 글 찾기는 치는 대로 걸러야 한다).
//  drag = 지금 끄는 항목, busy = 끌어다 놓은 고침을 보내는 중(그동안은 또 끌지 않는다. 아직 안 바뀐 차례로 셈하지 않게).
const bl: { track: string; q: string; picked: Set<number>; target: number | null; drag: number | null; busy: boolean } = { track: '', q: '', picked: new Set(), target: null, drag: null, busy: false };
/** 백로그 탭에서 새로 적는 일은 맡은 쪽을 비운다 — 서버는 owner 를 안 주면 적은 사람을 맡은 쪽으로 넣는다. 쌓은 사람(created_by)은 서버가 적은 사람으로 넣는다. */
const STACK_ONLY: Readonly<Record<string, unknown>> = { owner: { none: true } };
let blSeq = 0, lastBlSig = '', blWatch: ResizeObserver | null = null;
/** quiet = 조용히 다시 읽기 — 읽은 것이 지난번과 같으면 화면을 건드리지 않고, 못 읽어도 지금 화면을 그대로 둔다(renderPlan 과 같다). */
async function renderBacklog(host: HTMLElement, params: URLSearchParams, quiet = false): Promise<void> {
  const mine = ++blSeq;
  if (!quiet) askIfAway(params);
  let b: J, g: J, people: PersonLite[];
  try {
    [b, g, people] = await Promise.all([api('/api/ui/record/plan?backlog=true'), api('/api/ui/record/goals').catch(() => ({ goals: [] })), peopleFaces().catch(() => [])]);
  } catch (e) {
    if (mine !== blSeq) return;
    if (quiet) { quietFailed(); return; }
    replaceKids(host, el('div', { class: 'aj-card aj-emptybox' }, el('p', { say: `백로그를 불러오지 못했어요. ${errText(e)}` }), chipBtn('다시 불러오기', () => redraw())));
    return;
  }
  quietOk();
  const sig = JSON.stringify([params.toString(), b.as_of, b.cycles, b.backlog, (g.goals ?? []).map((x: J) => [x.id, x.statement]), people.map((p) => [p.id, p.name, p.kind ?? ''])]);
  if (quiet && (mine !== blSeq || sig === lastBlSig)) return;
  const cycles: Cycle[] = b.cycles ?? [], items: PlanItem[] = b.backlog ?? [], today: string = b.as_of;
  for (const id of [...bl.picked]) if (!items.some((x) => x.id === id)) bl.picked.delete(id);   // 그사이 주기에 들어갔거나 닫힌 항목
  const open = openCycles(cycles);
  //  넣을 주기 — 고른 적이 있고 아직 열려 있으면 그것, 아니면 오늘을 품은(없으면 가장 가까운) 열린 주기.
  let target: Cycle | null = open.find((c) => c.id === bl.target) ?? pickTargetCycle(cycles, today);
  const kids: unknown[] = [];
  let paintCols = (): void => {};
  let onResize: (() => void) | null = null;
  let shownOrder: number[] = [];   // 지금 칸에 보이는 차례(거르기 포함) — 항목 모달의 앞 · 다음 항목
  const moreNew = (statement: string): void => openNewItem({ backlog: true, statement });
  if (!items.length) {
    kids.push(el('div', { class: 'aj-card aj-emptybox aj-bl-empty' }, el('h2', {}, '백로그가 비어 있어요'),
      el('p', {}, '나중에 할 일, 회의에서 나온 일을 여기에 적어 두고 계획 회의에서 주기에 추가해요.'), quickAdd(null, touchText('나중에 할 일을 적고 [완료]를 누르세요', '나중에 할 일을 적고 Enter를 누르세요'), STACK_ONLY, '', moreNew)));
  } else {
    const meId = String((state.me as { userId?: string } | null)?.userId ?? '');
    //  칸들이 서는 판 — 다시 그릴 때마다 통째로 바꿔 끼운다(칸 ↔ 사람별 줄).
    let boardEl: HTMLElement = el('div', {}) as HTMLElement;
    const strip = el('div', { class: 'aj-bl-pickbar', role: 'region', 'aria-label': '고른 항목' }) as HTMLElement;
    const clearMarks = (): void => { for (const m of Array.from(boardEl.querySelectorAll('.aj-over, .aj-bl-before, .aj-bl-after'))) m.classList.remove('aj-over', 'aj-bl-before', 'aj-bl-after'); };
    const putIn = (xs: PlanItem[], btn: HTMLButtonElement | null): void => { if (target) void putInCycle(xs, target, btn); };
    let shownIds = new Set<number>();
    const paintStrip = (): void => {
      const n = bl.picked.size;
      //  거르기에 가려진 채 골라져 있는 항목 — 넣기는 고른 것 전부에 걸리므로 띠에 적어 둔다.
      const veiled = [...bl.picked].filter((id) => !shownIds.has(id)).length;
      strip.hidden = !n;
      replaceKids(strip, n ? [el('b', {}, `${n}개 고름`), veiled ? el('span', { class: 'aj-bl-say' }, `거르기에 가려진 ${veiled}개도 들어 있어요`) : null,
        target ? chipBtn(`${target.title} 주기에 추가`, (e) => { putIn(items.filter((x) => bl.picked.has(x.id)), e.currentTarget as HTMLButtonElement); }, 'aj-primary', 'plus')
          : el('span', { class: 'aj-bl-say' }, '추가할 수 있는 열린 주기가 없어요'),
        chipBtn('고르기 풀기', () => { bl.picked.clear(); paintCols(); })] : []);
    };
    /** 카드 — 고르기 칸 · 결과 한 줄(누르면 항목 모달) · 곁말(우선순위 · 구분 · 제안 · 기한 · 쌓은 날) · [넣기]. 맡은 사람은 그리지 않는다. */
    const card = (x: PlanItem): HTMLElement => {
      const on = bl.picked.has(x.id), pr = priorityPill(x.priority), age = backlogAge(x.created_at, today);
      const box = el('input', { type: 'checkbox', class: 'aj-bl-ck', 'aria-label': `${x.statement} 고르기`, ...(on ? { checked: 'checked' } : {}) }) as HTMLInputElement;
      const r = el('div', { class: `aj-pl-card aj-bl-card aj-s-${x.status}${on ? ' aj-bl-on' : ''}`, draggable: 'true', 'data-item': String(x.id),
        ondragstart: (e: DragEvent) => { if (bl.busy) { e.preventDefault(); return; } bl.drag = x.id; e.dataTransfer?.setData('text/plain', String(x.id)); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; r.classList.add('aj-bl-dragging'); },
        ondragend: () => { bl.drag = null; r.classList.remove('aj-bl-dragging'); clearMarks(); } },
      box, el('div', { class: 'aj-bl-cb' }, el('a', { class: 'aj-pl-ct', href: href({ i: String(x.id) }), draggable: 'false' }, x.statement),
        el('div', { class: 'aj-pl-meta' },
          pr ? pill(pr.label, pr.tone) : null,
          x.track === 'fundamental' ? pill(TRACK_LABEL.fundamental, 'violet') : null,
          x.status === 'proposed' ? pill(ITEM_STATUS_LABEL.proposed, 'watch') : null,
          x.due_on ? el('span', { class: 'aj-pl-due' }, `${mmdd(x.due_on)} 까지`) : null,
          age ? el('span', { class: `aj-bl-age${age.old ? ' aj-old' : ''}`, title: `${mmdd(age.day)}에 적음` }, age.label) : null,
          target ? el('button', { type: 'button', class: 'aj-mini aj-bl-put', title: `${target.title} 주기에 추가`, onclick: (e: MouseEvent) => { putIn([x], e.currentTarget as HTMLButtonElement); } }, icon('plus'), '넣기') : null))) as HTMLElement;
      box.addEventListener('change', () => { if (box.checked) bl.picked.add(x.id); else bl.picked.delete(x.id); r.classList.toggle('aj-bl-on', box.checked); paintStrip(); });
      return r;
    };
    /** 칸 머리 — 얼굴 · 이름 · «나» 또는 «에이전트» 꼬리표 · 개수. */
    const head = (c: StackerCol, cls: string): HTMLElement => el('div', { class: cls }, stackerFace(c.who), el('b', {}, c.who.name),
      c.me ? el('em', { class: 'aj-bl-me' }, '나') : c.who.agent ? el('em', { class: 'aj-bl-me aj-bl-agent' }, '에이전트') : null, el('span', { class: 'aj-bl-n' }, `${c.items.length}개`)) as HTMLElement;
    /** 놓을 자리 — 같은 칸의 카드만 받는다(다른 사람 칸에는 놓을 수 없다). 손끝보다 뒤에 가운데가 있는 첫 카드 앞, 없으면 칸 맨 끝. sideways = 사람별 줄(좌우로 잰다). */
    const wire = (zone: HTMLElement, c: StackerCol, sideways: boolean): void => {
      const cardsOf = (): HTMLElement[] => Array.from(zone.querySelectorAll('.aj-bl-card')) as HTMLElement[];
      const spot = (e: DragEvent): HTMLElement | null => cardsOf().find((r) => { const bx = r.getBoundingClientRect(); return sideways ? e.clientX < bx.left + bx.width / 2 : e.clientY < bx.top + bx.height / 2; }) ?? null;
      const here = (): boolean => bl.drag != null && String(items.find((x) => x.id === bl.drag)?.created_by ?? '') === c.key;
      zone.addEventListener('dragover', (e: DragEvent) => {
        if (!here()) return;
        e.preventDefault();
        clearMarks();
        zone.classList.add('aj-over');
        const at = spot(e), last = cardsOf().pop();
        if (at) at.classList.add('aj-bl-before'); else if (last) last.classList.add('aj-bl-after');
      });
      zone.addEventListener('dragleave', (e: DragEvent) => { if (!zone.contains(e.relatedTarget as Node | null)) clearMarks(); });
      zone.addEventListener('drop', (e: DragEvent) => {
        const id = bl.drag;
        if (id == null || !here()) return;
        e.preventDefault();
        const at = spot(e);
        clearMarks(); bl.drag = null;
        const changes = backlogMove(items, id, c.key, at ? Number(at.dataset.item) : null);
        if (!changes.length || bl.busy) return;
        bl.busy = true;
        void (async () => {
          try { for (const ch of changes) await post('/api/ui/record/plan/items', { id: ch.id, sort: ch.sort }); }
          catch (err) { toast('순서를 바꾸지 못했어요. ' + errText(err), true); }
          //  되든 막히든 다시 읽어 화면을 서버에 맞춘다(여러 건을 보내다 막히면 서버는 일부만 바뀐 채다). 다 그린 뒤에야 다시 끌 수 있다.
          try { if (cur?.host && cur.tab === 'backlog') await renderBacklog(cur.host, cur.params); } finally { bl.busy = false; }
        })();
      });
    };
    /** 칸으로 — 계획 보드와 같은 판. 내 칸 맨 아래에만 한 줄 더하기. */
    const board = (cols: StackerCol[]): HTMLElement => el('section', { class: 'aj-card aj-pl-boardc aj-bl-board', 'aria-label': '쌓은 사람별 백로그' },
      el('div', { class: 'aj-pl-board', style: `--n:${cols.length}` }, cols.map((c) => {
        const col = el('section', { class: 'aj-pl-col aj-bl-col', 'aria-label': `${c.who.name} · 쌓은 일` }, head(c, 'aj-pl-colh aj-bl-colh'),
          el('div', { class: 'aj-pl-list aj-bl-list' }, c.items.map(card), c.me ? quickAdd(null, touchText('백로그에 추가할 일을 적고 [완료]를 누르세요', '백로그에 추가할 일을 적고 Enter를 누르세요'), STACK_ONLY, 'aj-bl-addme', moreNew) : null)) as HTMLElement;
        wire(col, c, false);
        return col;
      }))) as HTMLElement;
    /** 사람마다 한 줄로 — 사람이 많아 칸이 좁아질 때. 내 줄 맨 앞에 한 줄 더하기. */
    const lanes = (cols: StackerCol[]): HTMLElement => el('section', { class: 'aj-card aj-bl-lanes', 'aria-label': '쌓은 사람별 백로그' }, cols.map((c) => {
      const lane = el('div', { class: 'aj-bl-lane', role: 'group', 'aria-label': `${c.who.name} · 쌓은 일` }, head(c, 'aj-bl-laneh'),
        el('div', { class: 'aj-bl-lanel' }, c.me ? quickAdd(null, touchText('적고 [완료]를 누르세요', '적고 Enter를 누르세요'), STACK_ONLY, 'aj-bl-addme', moreNew) : null, c.items.map(card))) as HTMLElement;
      wire(lane, c, true);
      return lane;
    })) as HTMLElement;
    const unfilter = chipBtn('거르기 풀기', () => { bl.track = ''; bl.q = ''; redrawLocal(); }, 'aj-bl-unf');
    //  칸으로 그릴지 사람별 줄로 그릴지 — 칸들이 나눠 쓸 폭(이 칸)과 애자일 칸의 폭(쌓이는 폭인지)으로 잰다.
    let colsN = 0, lanesNow = false;
    const wantLanes = (): boolean => backlogUseLanes(colsN, host.clientWidth, (host.closest('.aj-page') as HTMLElement | null)?.clientWidth ?? host.clientWidth, lanesNow);
    paintCols = (): void => {
      const on = !!(bl.track || bl.q.trim());
      const shown = backlogFilter(items, bl);
      shownIds = new Set(shown.map((x) => x.id));
      const cols = backlogStackers(shown, meId, people, items);
      shownOrder = cols.flatMap((c) => c.items.map((x) => x.id));
      //  적다 만 글 — 칸과 줄은 자리 글이 달라 swapKids 의 옮기기가 못 알아본다. 여기서 옮긴다.
      const draft = (boardEl.querySelector('.aj-bl-addme .aj-pl-add') as HTMLTextAreaElement | null)?.value ?? '';
      colsN = cols.length;
      lanesNow = wantLanes();
      const next = on && !shown.length ? el('div', { class: 'aj-card aj-emptybox' }, el('p', {}, '거르기에 맞는 일이 없어요.')) as HTMLElement : lanesNow ? lanes(cols) : board(cols);
      boardEl.replaceWith(next);
      boardEl = next;
      const inp = draft ? next.querySelector('.aj-bl-addme .aj-pl-add') as HTMLTextAreaElement | null : null;
      if (inp) { inp.value = draft; inp.dispatchEvent(new Event('input')); }
      unfilter.hidden = !on;
      paintStrip();
    };
    onResize = (): void => { if (bl.drag == null && boardEl.isConnected && host.clientWidth > 0 && wantLanes() !== lanesNow) paintCols(); };   // 가려진 동안(폭 0)은 그대로 둔다
    //  막대 — 왼쪽 거르기(구분 · 글 찾기), 오른쪽 «한눈에 보기» 스위치와 넣을 주기.
    const trackHost = el('span', { class: 'aj-bl-track' }) as HTMLElement;
    const paintTrack = (refocus = false): void => {
      replaceKids(trackHost, seg([{ key: '', label: '모두' }, { key: 'sprint', label: TRACK_LABEL.sprint }, { key: 'fundamental', label: TRACK_LABEL.fundamental }], bl.track,
        (k) => { bl.track = k; paintTrack(true); paintCols(); }, '구분으로 거르기', 'aj-sm'));
      if (refocus) (trackHost.querySelector('[aria-checked=true]') as HTMLElement | null)?.focus({ preventScroll: true });
    };
    paintTrack();
    const q = el('input', { type: 'search', class: 'aj-pl-in aj-bl-q', placeholder: '글로 찾기', 'aria-label': '백로그에서 글로 찾기', value: bl.q }) as HTMLInputElement;
    q.addEventListener('input', () => { bl.q = q.value; paintCols(); });
    let pickTarget: HTMLElement;
    if (open.length) {
      const sel = select(open.map((c) => ({ value: String(c.id), label: `${c.title} · ${CYCLE_STATUS_LABEL[c.status] ?? c.status}` })), String(target?.id ?? ''),
        (v) => { bl.target = Number(v) || null; target = open.find((c) => c.id === bl.target) ?? target; paintCols(); }, '넣을 주기');
      sel.classList.add('aj-bl-sel');
      pickTarget = el('label', { class: `aj-bl-target${open.length === 1 ? ' one' : ''}` }, el('span', { class: 'aj-pl-fl' }, '넣을 주기'), sel);
    } else pickTarget = chipBtn('새 주기 만들기', () => go(href({ new: 'cycle' }, '')), '', 'plus');
    //  한눈에 보기 — 기본은 숨김. 켜면 판이 칸들 위에 나오고, 켠 것은 사람마다 기억한다.
    const n = backlogCounts(items, today);
    const sumSec = el('section', { class: 'aj-card aj-scard aj-pl-sum', 'aria-label': '백로그 요약' },
      el('h3', {}, '백로그 한눈에', el('span', {}, '아직 주기에 넣지 않은 일')),
      el('div', { class: 'aj-kpis aj-pl-kpis' },
        kpi(`${n.total}개`, '백로그'),
        kpi(`${n.hot}개`, '긴급과 높음'),
        kpi(`${n.unprioritized}개`, '우선순위를 안 정한 일'),
        kpi(`${n.proposed}개`, '받을 제안', n.proposed ? '에이전트가 올린 일이에요' : null, n.proposed ? 'watch' : ''),
        kpi(`${n.old}개`, '2주 넘게 쌓인 일', n.old ? '넣거나 버릴 때가 됐어요' : null, n.old ? 'watch' : ''))) as HTMLElement;
    const sumKey = backlogSumKey(meId);
    let sumOn = false;
    try { sumOn = localStorage.getItem(sumKey) === '1'; } catch { /* 저장소를 못 쓰는 브라우저 — 꺼진 채로 둔다 */ }
    const sumSw = el('button', { type: 'button', class: 'aj-switch aj-bl-sumsw', role: 'switch', 'aria-checked': String(sumOn), title: '백로그 요약을 보이거나 숨겨요',
      onclick: () => {
        sumOn = !sumOn;
        sumSw.setAttribute('aria-checked', String(sumOn));
        try { if (sumOn) localStorage.setItem(sumKey, '1'); else localStorage.removeItem(sumKey); } catch { /* 기억만 못 한다 */ }
        if (sumOn) bar.after(sumSec); else sumSec.remove();
      } }, el('i', { 'aria-hidden': 'true' }), '한눈에 보기') as HTMLButtonElement;
    const bar = el('div', { class: 'aj-bar aj-bl-bar' }, el('div', { class: 'aj-bl-filters' }, trackHost, q, unfilter), el('div', { class: 'aj-tools' }, sumSw, pickTarget)) as HTMLElement;
    paintCols();
    kids.push(bar, sumOn ? sumSec : null, boardEl, strip);
  }
  const im = await itemModalFor(params, { cycles, goals: g.goals ?? [], people, cycle: null, target, today, order: () => shownOrder });
  if (im) kids.push(im);
  if (mine !== blSeq) return;
  //  그린 것만 기억한다. 읽기만 하고 그리지 못한 판(뒤 판에 밀린 판)의 서명을 남기면, 같은 것을 읽은 조용한 판이 «이미 그렸다» 고 건너뛰어 화면이 낡은 채 남는다.
  lastBlSig = sig;
  bl.drag = null;   // 다시 그리면 끌던 카드가 사라져 dragend 가 안 올 수 있다. 남으면 다시 읽기가 멈춘다
  swapKids(host, kids.filter((k) => k != null));
  //  폭이 바뀌어 칸 ↔ 사람별 줄이 갈리면 다시 그린다(창 크기 · 곁칸 여닫기). 붙은 뒤에 한 번 더 잰다(처음 그릴 때는 앞 화면의 폭이었다).
  blWatch?.disconnect();
  blWatch = null;
  if (onResize) {
    onResize();
    if (typeof ResizeObserver === 'function') { blWatch = new ResizeObserver(onResize); blWatch.observe(host); }
  }
}
/** 백로그를 서버에 묻지 않고 다시 그린다(거르기 풀기) — 지난번 읽은 것이 그대로면 다음 읽기가 화면을 건드리지 않으므로 서명을 비운다. */
function redrawLocal(): void { lastBlSig = ''; redraw(); }
// ── 다른 사람의 고침 보이기 ─────────────────────────────────────────────────────────────────────────
//  계획 탭은 스크럼 · 회고와 달리 다시 읽지 않아, 같이 보는 사람이 바꾼 것이 내 화면에 안 보였다(12/11 회의 «여기만 그래»).
//  보이는 동안 20초마다(스크럼 · 회고와 같은 박자) · 창으로 돌아올 때 조용히 다시 읽는다. 모달 · 펼친 칸을 보거나 무언가 적는 중이면 건너뛴다(항목 모달은 그 항목이 바뀌었는지만 본다).
//  백로그 탭도 같은 박자로 읽는다(#6639) — 끄는 중이면 건너뛴다.
let planPollOn = false, quietFailN = 0;
/** 조용한 다시 읽기가 거듭 실패하면(#6578) 화면이 최신이 아닐 수 있다고 작게 알린다 — 한 번 실패로는 띄우지 않는다. */
function quietFailed(): void { if (++quietFailN >= 2) staleNotice(() => { quietFailN = 0; clearStaleNotice(); redraw(); }); }
function quietOk(): void { if (quietFailN) { quietFailN = 0; clearStaleNotice(); } }
function planIdle(): HTMLElement | null {
  const host = cur?.host;
  if (!host || !host.isConnected || document.hidden || !host.getClientRects().length) return null;   // 다른 탭에 가려진 계획은 읽지 않는다
  if (host.querySelector('.aj-md-back, details[open]') || (cur?.tab === 'backlog' && bl.drag != null)) return null;
  const a = document.activeElement as HTMLElement | null;
  if (a && host.contains(a) && a.matches('textarea, input, select')) return null;
  return host;
}
function startPlanPoll(): void {
  if (planPollOn) return;
  planPollOn = true;
  const tick = (): void => {
    //  항목 모달이 열려 있으면 칸은 건드리지 않는다 — 그사이 서버의 그 항목이 바뀌었는지만 보고 띠로 알린다.
    if (ed && ed.el.isConnected && !document.hidden && ed.el.getClientRects().length) { void checkStale(ed); return; }
    const host = planIdle();
    if (host && cur) void (cur.tab === 'backlog' ? renderBacklog(host, cur.params, true) : renderPlan(host, cur.params, true));
  };
  setInterval(tick, 20_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  //  고친 것을 담아 둔 채 창을 닫거나 새로 고치면 브라우저가 묻는다. 데스크톱 앱에서는 걸지 않는다(Electron 은 묻지 않고 조용히 닫기를 취소한다).
  window.addEventListener('beforeunload', (ev: BeforeUnloadEvent) => {
    if (!ed || !edChanges(ed).length || (window as unknown as { livelyDesktop?: unknown }).livelyDesktop) return;
    ev.preventDefault(); ev.returnValue = '';
  });
}

// ── 다시 켠 창도 새로 읽는다(#6578) ────────────────────────────────────────────────────────────────────
//  셸은 이미 그린 창(탭)을 다시 켤 때 화면을 다시 그리지 않는다(main.ts onActivate). 애자일 창이 둘이면(#/agile 과 #/agile/scrum 은
//  다른 창이다 — tabs.ts routeKey) 이 모듈과 scrum-retro 가 붙잡은 것은 마지막에 그린 창이라, 먼저 연 창으로 돌아오면 그 창은 숨은 것으로 보여
//  20초 다시 읽기가 돌지 않았고 화면은 옛 글 그대로였다. 창이 숨었다가 보이는 순간을 지켜보다가 —
//  다른 창이면 그 창에 다시 붙어(그 창의 주소로) 그리고, 같은 창이면 곧바로 한 번 다시 읽는다.
//  셸은 창을 그 칸(앱 자리의 부모)의 hidden 으로 숨기고 보인다(tabs.ts activate) — 그 속성을 지켜본다(크기 지켜보기는 그리는 틱에만 돌아 늦다).
interface Pane { segs: string[]; params: URLSearchParams; shown: boolean; watch: MutationObserver }
const panes = new WeakMap<HTMLElement, Pane>();
const paneVisible = (c: HTMLElement): boolean => c.isConnected && !c.closest('[hidden]');
function watchPane(center: HTMLElement, segs: string[], params: URLSearchParams): void {
  const p = panes.get(center);
  if (p) { p.segs = segs; p.params = params; return; }
  const watch = new MutationObserver(() => onPaneShown(center));
  panes.set(center, { segs, params, shown: paneVisible(center), watch });
  watch.observe(center.parentElement!, { attributes: true, attributeFilter: ['hidden'] });
}
/** 셸이 그 칸을 다른 화면에 내주거나 창을 닫았다. 담아 둔 글과 고친 것은 남는다. */
export function leaveAgile(center: HTMLElement): void { panes.get(center)?.watch.disconnect(); panes.delete(center); }
function onPaneShown(c: HTMLElement): void {
  const p = panes.get(c);
  if (!p) return;
  const was = p.shown;
  p.shown = paneVisible(c);
  if (!p.shown || was) return;
  if (cur?.center !== c) { void renderAgileApp(c, p.segs, p.params); return; }
  if (cur.tab === 'scrum' || cur.tab === 'retro') refreshAgile();
  else if (cur.host) void (cur.tab === 'backlog' ? renderBacklog(cur.host, cur.params, true) : renderPlan(cur.host, cur.params, true));
}

// ── 들머리 ──────────────────────────────────────────────────────────────────────────────────────
/** `#/agile…` 를 그린다. segs = 해시를 `/` 로 가른 것(segs[0] = 'agile'). 틀(페이지 탭)과 스크럼 · 회고는 scrum-retro.ts 가 맡고, 계획 · 백로그는 여기서 그린다. */
export async function renderAgileApp(center: HTMLElement, segs: string[], params: URLSearchParams): Promise<void> {
  //  관리자가 끈 워크스페이스(서버 v6/record/enabled.agileEnabled) — 기록을 부르지 않고, 주소로 들어온 사람에게 왜 비어 있는지만 말한다.
  if (!featureOn('agile')) {
    cur = null;
    replaceKids(center, el('div', { class: 'aj-page ds3' }, el('main', { class: 'aj-scroll' }, el('div', { class: 'aj-wrap' }, el('div', { class: 'aj-card aj-emptybox' },
      el('h2', {}, '이 워크스페이스는 애자일 앱을 꺼 두었어요'), el('p', {}, '관리자가 다시 켜면 쓸 수 있어요. 앞서 남긴 기록은 그대로 있어요.'), el('a', { class: 'aj-chip', href: '#/' }, '홈으로'))))));
    return;
  }
  const tab = tabOf(segs);
  cur = { center, segs, params, host: null, tab };
  watchPane(center, segs, params);
  if (tab !== 'backlog') { blWatch?.disconnect(); blWatch = null; }   // 백로그를 떠나면 폭 지켜보기를 놓는다
  startPlanPoll();
  await showAgile(center, tab, params, {
    renderPlan: async (host, p) => { if (cur) cur.host = host; await renderPlan(host, p); },
    renderBacklog: async (host, p) => { if (cur) cur.host = host; await renderBacklog(host, p); },
  });
}
