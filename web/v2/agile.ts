// v2/agile.ts — 「애자일」 앱(#5975). 목표 → 계획 → 실행 가운데 «계획» 층을 사람이 보고 적는 자리다.
//  프로젝트 · 태스크는 세션이 저절로 만드는 실행 기록이라 «이번 주에 무엇을 끝내기로 했나» 가 거기서는 보이지 않는다.
//  그 약속(계획 항목)과 날마다의 스크럼 · 주기 끝의 회고를 코어 기록(v6/record/tools-plan)에 두고, 이 화면이 읽고 쓴다.
//  에이전트도 같은 도구로 같은 표에 적는다 — 화면에는 사람과 나란히 선다.
//
//  화면(주소가 정본)
//   · `#/agile`            계획 — 주기 하나의 계획 항목. `?c=<주기>` · `?v=board|table|people|goals`(보기 방식) · `?i=<항목>`(오른쪽 서랍) · `?new=cycle`
//   · `#/agile/scrum`      스크럼 — 팀 보기(요일별 · 일 이어 보기) / 내 스크럼 쓰기. `?on=<날>`(그 날이 든 주) · `?d=<날>`(그 날 쓰기)
//   · `#/agile/retro`      회고 — 주기 하나의 Keep · Problem · Try. `?c=<주기>`
//   · `#/agile/backlog`    백로그(#6639) — 아직 주기에 넣지 않은 일. 쌓은 사람별 칸 · 거르기 · 골라서 주기에 넣기. `?i=<항목>`(오른쪽 서랍)
//  화면은 원준이 만든 «스크럼 · 회고» 앱의 것이다(#5918, 2026-12-09 «UI 를 싹 내가 만든 스크럼/회고 앱으로 갈아줘. 계획 칸도 같은 디자인 시스템으로»).
//   틀(크게 선 페이지 탭) · 스크럼 · 회고는 agile-sr.ts 가, 계획은 여기서 같은 부품(판 · 칩 · 단추 묶음 · 주 옮기기 · 지표 판)으로 그린다.
//  보기 방식은 프로젝트 화면의 뷰(보드 · 표 · 묶어 보기)를 계획 층으로 옮긴 것이다 — 실행 쪽에 붙어 있던 뷰가 정작 필요한 곳은 계획이다(대표 2026-12-07).
//  디자인은 41-agile.css(aj-*, 3판 토큰만). 셈과 말(묶기 · 날짜 · 줄 다듬기 · 같은 일 알아보기)은 lib/agile-model.ts 에 두어 화면 없이 잰다(scripts/agile-app.test.mjs).
import { api, el, featureOn, personFace, replaceKids, state, toast } from '../core.js';
import { peopleFaces } from '../lib/avatar.js';
import { icon } from './icons.js';
import { spawnSession } from './quick-session.js';
import { pickRunNode } from './node-pick.js';
import { runPrefs } from './run-prefs.js';
import { runAi } from './ai-connected.js';   // #6015 후속 — 고른 적 없으면 연결한 AI
import { clearStaleNotice, refreshAgile, showAgile, staleNotice } from './agile-sr.js';
import {
  CYCLE_STATUS_LABEL, ITEM_STATUS_LABEL, PRIORITY_LABEL, TRACK_LABEL, VIEWS,
  addDays, backlogAge, backlogCounts, backlogFilter, backlogMove, backlogStackers, backlogSumKey, backlogUseLanes, boardGroups, cycleProgress, goalGroups, mmdd, mondayOf, nextCycleOf, openCycles, peopleGroups, periodLabel,
  pickTargetCycle, priorityPill, progressText, reopenPlan, sessionPromptFor, shortDay, stackedDay, stackerOf, statusTone,
  type CarriedCopy, type Cycle, type Owner, type PersonLite, type PlanItem, type Stacker, type StackerCol,
} from '../lib/agile-model.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;   // 읽기 응답 — 꼴은 서버(v6/record/tools-plan)가 정한다

const errText = (e: unknown): string => String((e as { message?: string } | null)?.message || e || '하지 못했어요');
const post = (path: string, body: Record<string, unknown>): Promise<J> => api(path, { method: 'POST', body: JSON.stringify(body) });
const VIEW_KEY = 'lively_agile_view';

// ── 주소 ────────────────────────────────────────────────────────────────────────────────────────
type Tab = 'backlog' | 'plan' | 'scrum' | 'retro';
let cur: { center: HTMLElement; segs: string[]; params: URLSearchParams; host: HTMLElement | null; tab: Tab } | null = null;
/** 지금 주소에서 몇 칸만 바꾼 주소 — null 은 그 칸을 뺀다. tab 을 주면 그 탭으로 가며 물음표 뒤는 새로 쓴다. */
function href(patch: Record<string, string | null>, tab?: string): string {
  const p = new URLSearchParams(tab === undefined ? cur?.params : undefined);
  for (const [k, v] of Object.entries(patch)) { if (v == null) p.delete(k); else p.set(k, v); }
  const t = tab === undefined ? (cur?.segs[1] ?? '') : tab;
  const qs = p.toString();
  return `#/agile${t ? `/${t}` : ''}${qs ? `?${qs}` : ''}`;
}
const go = (hash: string): void => { location.hash = hash; };
/** 지금 보는 탭(계획 또는 백로그)을 다시 그린다(쓰기 뒤) — 틀과 다른 페이지는 그대로 두고 그 칸만. */
const redraw = (): void => { if (cur?.host) void (cur.tab === 'backlog' ? renderBacklog(cur.host, cur.params) : renderPlan(cur.host, cur.params)); };

// ── 작은 부품(41-agile.css 의 aj-* — 스크럼 · 회고와 같은 부품) ───────────────────────────────────────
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
const empty = (text: string): HTMLElement => el('p', { class: 'aj-empty' }, text);
const chipBtn = (label: string, onclick: (e: MouseEvent) => void, cls = '', ic?: string): HTMLButtonElement =>
  el('button', { type: 'button', class: `aj-chip${cls ? ` ${cls}` : ''}`, onclick }, ic ? icon(ic) : null, label) as HTMLButtonElement;
/** 쓰기 하나 — 보내는 동안 그 단추를 잠그고, 되면 계획을 다시 그린다. 서버가 돌려준 까닭은 그대로 보인다. */
async function send(b: HTMLButtonElement | null, run: () => Promise<unknown>, done?: string): Promise<boolean> {
  if (b?.disabled) return false;
  if (b) b.disabled = true;
  try { await run(); if (done) toast(done); redraw(); return true; }
  catch (e) { if (b) b.disabled = false; toast(errText(e), true); return false; }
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
      : el('div', { class: 'aj-wlabel' }, el('b', {}, '이 날을 품은 주기가 없어요')),
    step(newer, 'chevR', '뒤 주기'),
    cur?.params.get('c') ? el('button', { type: 'button', class: 'aj-chip', onclick: () => go(href({ c: null, i: null })) }, '지금 주기로') : null);
}
/** 계획 항목에서 세션을 연다 — 그 항목의 이름으로 프로젝트를 만들어 세션을 띄우고, 그 프로젝트를 이 항목의 실행으로 잇는다(via session). */
async function openItemSession(b: HTMLButtonElement, x: J): Promise<void> {
  if (b.disabled) return;
  //  #6023 — 열기 전에 «어느 컴퓨터에서 열까요»(node-pick.ts). 그만두면 아무것도 안 한다.
  const p = runPrefs();
  const node = await pickRunNode(b, { title: '이 항목으로 세션 열기', name: x.statement, harness: await runAi(p) });
  if (node === null || b.disabled) return;
  b.disabled = true;
  let made: Awaited<ReturnType<typeof spawnSession>> = null;
  try { made = await spawnSession(sessionPromptFor(x), { projectName: x.statement, ...(typeof node === 'string' ? { node } : {}) }); }
  catch (e) { toast(errText(e), true); }
  if (!made) { b.disabled = false; return; }   // 까닭은 spawnSession(또는 위)이 이미 말했다
  const pid = Number(made.session?.projectId) || 0;
  if (pid) await post(`/api/ui/record/plan/items/${x.id}/links`, { add_project_ids: [pid], via: 'session' })
    .catch((e) => toast(`세션은 열었지만 이 항목에 잇지 못했어요. 서랍에서 찾아 이어 주세요. ${errText(e)}`, true));
  else toast('세션은 열었어요. 프로젝트가 생기면 서랍에서 찾아 이어 주세요.');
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
/** 새 계획 항목 한 줄 — 적고 Enter. 맡은 쪽은 적은 사람이고 서랍에서 바꾼다.
 *  보드 칸은 좁아서(약 200px) 한 줄 입력이면 긴 글의 앞부분이 밀려 안 보였다(12/11 회의 «앞에 게 안 보이잖아»).
 *  그래서 글이 칸 폭에서 줄을 바꿔 늘어나는 글 칸으로 둔다. 항목은 한 줄이라 줄바꿈은 넣지 않는다(Enter = 더하기).
 *  extra 는 함께 적을 칸이다(백로그 탭은 맡은 쪽을 비워 적는다), cls 는 줄에 더할 클래스. */
function quickAdd(cycleId: number | null, placeholder: string, extra: Record<string, unknown> = {}, cls = ''): HTMLElement {
  const input = el('textarea', { class: 'aj-pl-add', placeholder, 'aria-label': placeholder, rows: '1', enterkeyhint: 'done' }) as HTMLTextAreaElement;
  //  적어 둔 글이 있으면 «더하기» 단추가 보인다 — Enter 를 안 치면 저장되지 않는다는 것이 화면에 드러나게(12/11 회의 «내가 엔터를 안 쳐서 그런가?»).
  //  손가락 화면처럼 Enter 가 어색한 곳에서도 이 단추로 더한다.
  const go2 = el('button', { type: 'button', class: 'aj-pl-addgo', title: '더하기 (Enter)' }, '더하기') as HTMLButtonElement;
  go2.hidden = true;
  //  단추를 먼저 보이거나 숨긴 뒤 높이를 잰다 — 순서가 바뀌면 글 칸 폭이 달라져 첫 줄이 잘린다.
  const fit = (): void => { go2.hidden = !input.value.trim(); input.style.height = 'auto'; input.style.height = `${input.scrollHeight}px`; };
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
      .then(() => { input.value = ''; fit(); redraw(); }, (err) => { input.disabled = false; go2.disabled = false; toast(errText(err), true); });
  };
  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    submit();
  });
  go2.addEventListener('click', submit);
  return el('div', { class: `aj-pl-addrow${cls ? ` ${cls}` : ''}` }, icon('plus'), el('div', { class: 'aj-pl-addcol' }, input, go2));
}
/** 백로그 항목을 주기에 넣는다(#6639) — 계획 탭 백로그 칸의 [이 주기에 넣기] 와 같은 쓰기(제안은 제안인 채, 나머지는 계획으로).
 *  맡은 쪽은 건드리지 않는다 — 비어 있으면 빈 채로 가고 계획 탭에서 정한다. 넣은 개수를 돌려준다. after = 넣은 뒤 할 일(기본은 다시 그리기). */
async function putInCycle(xs: ReadonlyArray<Pick<PlanItem, 'id' | 'status'>>, c: Cycle, btn: HTMLButtonElement | null, after: () => void = redraw): Promise<number> {
  if (!xs.length || btn?.disabled) return 0;
  if (btn) btn.disabled = true;
  let n = 0;
  try {
    for (const x of xs) { await post('/api/ui/record/plan/items', { id: x.id, cycle_id: c.id, ...(x.status === 'proposed' ? {} : { status: 'planned' }) }); bl.picked.delete(x.id); n++; }
    toast(`${n}개를 «${c.title}» 에 넣었어요`, { ms: 8000, action: { label: '계획에서 보기', run: () => go(`#/agile?c=${c.id}`) } });
  } catch (e) { toast(n ? `${n}개만 넣었어요. ${errText(e)}` : errText(e), true); }
  after();
  return n;
}
function boardView(items: PlanItem[], cycle: Cycle): HTMLElement {
  const open = cycle.status !== 'closed';
  const cols = boardGroups(items).filter((g) => g.key !== 'proposed' || g.items.length);
  //  스크럼 팀 보기(요일별)와 같은 판 — 종이 한 장에 칸 머리 줄, 칸 사이는 가는 선. 칸에 색을 칠하지 않는다.
  return el('section', { class: 'aj-card aj-pl-boardc', 'aria-label': '상태별 보드' }, el('div', { class: 'aj-pl-board', style: `--n:${cols.length}` }, cols.map((g) => {
    const col = el('section', { class: `aj-pl-col aj-c-${g.key}`, 'aria-label': g.label },
      el('div', { class: 'aj-pl-colh' }, el('b', {}, g.label), el('span', {}, `${g.items.length}개`)),
      el('div', { class: 'aj-pl-list' }, g.items.map((x) => itemCard(x, open)),
        !g.items.length ? el('p', { class: 'aj-empty aj-pl-colempty' }, g.drop && open ? '여기로 끌어다 놓아요' : '없어요') : null,
        g.key === 'planned' && open ? quickAdd(cycle.id, '이번 주기에 끝낼 일을 적고 Enter') : null)) as HTMLElement;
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
    el('tbody', {}, items.map((x) => el('tr', { class: `aj-s-${x.status}`, tabindex: '0', onclick: () => go(href({ i: String(x.id) })),
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') go(href({ i: String(x.id) })); } },
    el('td', { class: 'aj-pl-td-t' }, el('strong', {}, x.statement), x.carried_from_id != null ? el('span', { class: 'aj-carry-badge' }, '↪ 넘겨 옴') : null),
    el('td', {}, who(x.owner), withChip(x.with)),
    el('td', {}, TRACK_LABEL[x.track] ?? x.track),
    el('td', {}, el('span', { class: 'aj-pl-st' }, dot(statusTone(x.status)), ITEM_STATUS_LABEL[x.status] ?? x.status)),
    el('td', { class: 'aj-pl-td-g' }, x.goal ? (x.goal.hidden ? '볼 수 없는 목적' : x.goal.statement) : '—'),
    el('td', {}, progressText(x)),
    el('td', {}, x.due_on ? shortDay(x.due_on) : '—'))))));
}
function groupedView(groups: ReadonlyArray<{ key: string; label: string; items: PlanItem[]; owner?: Owner | null }>, byPerson: boolean): HTMLElement {
  if (!groups.length) return el('div', { class: 'aj-card aj-emptybox' }, el('p', {}, '아직 계획 항목이 없어요.'));
  return el('div', { class: 'aj-pl-groups' }, groups.map((g) => {
    const done = g.items.filter((x) => x.status === 'done').length;
    const pct = g.items.length ? Math.round(done / g.items.length * 100) : 0;
    return el('section', { class: 'aj-card aj-pl-group' },
      el('div', { class: 'aj-pl-gh' }, byPerson ? face(g.owner ?? null) : el('span', { class: 'aj-pl-gi' }, icon('spark')), el('b', {}, g.label),
        el('span', { class: 'aj-pl-gs' }, `${g.items.length}개 중 ${done}개 끝냄`),
        el('span', { class: 'aj-prog', title: cycleProgress(g.items.length, done) }, el('i', {}, el('b', { style: `width:${pct}%` })), `${pct}%`)),
      el('div', { class: 'aj-pl-rows' }, g.items.map((x) => el('a', { class: `aj-pl-row aj-s-${x.status}`, href: href({ i: String(x.id) }) },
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
    el('summary', {}, el('b', {}, '계획에 이어지지 않은 실행'), el('span', { class: 'aj-sec-s' }, '이 주기에 생긴 프로젝트 · 태스크 가운데 어느 계획 항목에도 안 붙은 것')), body);
}
/** 오른쪽 서랍 — 스크럼 · 회고의 판과 같은 종이에 선다. Esc · 바깥을 누르면 닫는다. */
function drawer(title: string, onClose: () => void, body: unknown[], sub?: unknown, foot?: unknown): HTMLElement {
  const panel = el('aside', { class: 'aj-pl-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1',
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } } },
  el('header', { class: 'aj-pl-dh' }, el('div', {}, sub ?? null, el('h2', {}, title)), el('button', { type: 'button', class: 'aj-ib', 'aria-label': '닫기', title: '닫기 (Esc)', onclick: onClose }, icon('x'))),
  el('div', { class: 'aj-pl-db' }, ...body), foot ? el('footer', { class: 'aj-pl-df' }, foot) : null);
  return el('div', { class: 'aj-pl-back', onclick: (e: MouseEvent) => { if (e.target === e.currentTarget) onClose(); } }, panel);
}
function cycleDrawer(cycles: Cycle[], today: string): HTMLElement {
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
      .then((r) => { toast('주기를 만들었어요'); go(href({ new: null, c: String(r.cycle_id) })); }, (e) => toast(errText(e), true));
  }, 'aj-primary');
  return drawer('새 주기', close, [el('div', { class: 'aj-pl-ds aj-pl-grid2' }, field('첫날', start), field('끝날', end)), el('div', { class: 'aj-pl-ds' }, field('이름', title), field('집중할 것', note))],
    el('span', { class: 'aj-pl-dsub' }, '주기는 스프린트 하나예요. 보통 한 주로 잡아요.'), save);
}
/** into = 백로그 항목(주기 없음)의 서랍에서 [«주기» 에 넣기] 가 넣을 주기와 오늘(쌓은 날 셈). */
async function itemDrawer(id: number, cycles: Cycle[], goals: J[], into: { target: Cycle | null; today: string }): Promise<HTMLElement> {
  //  닫을 때 적다 만 제목 · 자세한 내용을 저장한다 — 글 칸은 초점을 잃을 때(change) 저장하는데, Esc 로 바로 닫으면 그 저장이 빠질 수 있었다.
  let flush = (): void => {};
  const close = (): void => { flush(); go(href({ i: null })); };
  let x: J;
  try { x = await api(`/api/ui/record/plan/items/${id}`); }
  catch (e) { return drawer('계획 항목', close, [empty(errText(e))]); }
  const put = (body: Record<string, unknown>, done?: string): Promise<boolean> => send(null, () => post('/api/ui/record/plan/items', { id, ...body }), done);
  const statement = el('textarea', { class: 'aj-pl-title-in', rows: '2', 'aria-label': '끝내기로 한 결과' }, x.statement) as HTMLTextAreaElement;
  statement.addEventListener('change', () => { const v = statement.value.trim(); if (v && v !== x.statement) { x.statement = v; void put({ statement: v }); } });
  const detail = el('textarea', { class: 'aj-pl-in aj-pl-ta', rows: '4', placeholder: '자세한 내용을 적어요', 'aria-label': '자세한 내용' }, x.detail_md ?? '') as HTMLTextAreaElement;
  detail.addEventListener('change', () => { const v = detail.value.trim(); if (v === (x.detail_md ?? '').trim()) return; x.detail_md = v || null; void put(v ? { detail_md: v } : { clear: ['detail_md'] }); });
  flush = (): void => {
    const body: Record<string, unknown> = {};
    const s = statement.value.trim(), d = detail.value.trim();
    if (s && s !== x.statement) { body.statement = s; x.statement = s; }
    if (d !== (x.detail_md ?? '').trim()) { if (d) body.detail_md = d; else body.clear = ['detail_md']; x.detail_md = d || null; }
    if (Object.keys(body).length) void post('/api/ui/record/plan/items', { id, ...body }).then(() => toast('고친 내용을 저장했어요'), (e) => toast(errText(e), true));
  };
  const people = await peopleFaces().catch(() => []);
  const ownerSel = select([{ value: '', label: '맡은 쪽 없음' }, ...people.map((p) => ({ value: p.id, label: p.kind === 'agent' ? `${p.name}(에이전트)` : p.name }))],
    x.owner ? (x.owner.kind === 'agent' ? String(x.owner.member_id ?? '') : x.owner.id) : '', (v) => { void put({ owner: v ? { member: v } : { none: true } }); }, '맡은 쪽');
  //  함께 하는 쪽(#6081 · «이거 한 명밖에 지정이 안 되나?») — 칩을 빼고 더한다. 통째로 맞추는 저장이라 지금 목록에서 하나를 빼거나 더해 보낸다.
  //  <label> 로 감싸지 않는다 — label 안을 누르면 첫 단추(첫 칩의 빼기)가 눌린다.
  const co: Owner[] = x.with ?? [];
  const keyOf = (o: Owner): string => (o.kind === 'agent' ? String(o.member_id ?? '') : o.id);
  const argOf = (o: Owner): Record<string, string> => (o.kind === 'agent' ? { agent: o.key ?? o.id.replace(/^agent:/, '') } : { member: o.id });
  const taken = new Set([...(x.owner ? [keyOf(x.owner)] : []), ...co.map(keyOf)]);
  const withField = el('div', { class: 'aj-pl-field' }, el('span', { class: 'aj-pl-fl' }, '함께 하는 쪽'),
    el('div', { class: 'aj-pl-withbox' },
      co.map((o, n) => el('span', { class: 'aj-pl-wchip' }, face(o), el('span', {}, o.name),
        el('button', { type: 'button', class: 'aj-pl-wx', 'aria-label': `${o.name} 빼기`, title: '빼기', onclick: () => { void put({ with: co.filter((_, k) => k !== n).map(argOf) }); } }, icon('x')))),
      select([{ value: '', label: co.length ? '더하기' : '같이 하는 쪽 더하기' }, ...people.filter((p) => !taken.has(p.id)).map((p) => ({ value: p.id, label: p.kind === 'agent' ? `${p.name}(에이전트)` : p.name }))], '',
        (v) => { if (v) void put({ with: [...co.map(argOf), { member: v }] }); }, '함께 하는 쪽 더하기')),
    el('small', {}, '같이 하는 사람이에요. 끝냄은 맡은 쪽이 적어요.'));
  const goalSel = select([{ value: '', label: '목적 없음' }, ...goals.map((g) => ({ value: String(g.id), label: g.statement }))], x.goal && !x.goal.hidden ? String(x.goal.id) : '',
    (v) => { void put(v ? { goal_id: Number(v) } : { clear: ['goal_id'] }); }, '이어진 목적');
  const measures: J[] = goals.find((g) => x.goal && g.id === x.goal.id)?.measures ?? [];
  const measureSel = measures.length ? select([{ value: '', label: '지표를 고르지 않음' }, ...measures.map((m: J) => ({ value: String(m.id), label: m.label }))], x.measure ? String(x.measure.id) : '',
    (v) => { void put(v ? { measure_id: Number(v) } : { clear: ['measure_id'] }); }, '움직이려는 지표') : null;
  const due = el('input', { type: 'date', class: 'aj-pl-in', value: x.due_on ?? '', 'aria-label': '기한' }) as HTMLInputElement;
  due.addEventListener('change', () => { void put(due.value ? { due_on: due.value } : { clear: ['due_on'] }); });
  const closedCycle = x.cycle?.status === 'closed';
  const later = cycles.filter((c) => c.status !== 'closed' && c.id !== x.cycle_id);
  // 붙은 실행 — 뗄 수 있고, 이름으로 찾아 이을 수 있다.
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
        const have = new Set((x.projects as J[]).map((p) => p.id));
        replaceKids(found, (r.projects ?? []).filter((p: J) => !have.has(p.id)).map((p: J) => el('button', { type: 'button', class: 'aj-pl-row',
          onclick: () => { void send(null, () => post(`/api/ui/record/plan/items/${id}/links`, { add_project_ids: [p.id] }), '이었어요'); } },
        el('span', { class: 'aj-pl-gi' }, icon(p.level === 'task' || p.level === 'subtask' ? 'task' : 'proj')), el('span', { class: 'aj-pl-rt' }, p.name ?? `#${p.id}`), el('span', { class: 'aj-pl-rr aj-pl-go' }, '잇기'))));
      } catch (e) { replaceKids(found, empty(errText(e))); }
    }, 300);
  });
  const VIA: Record<string, string> = { human: '사람이 이음', agent: '에이전트가 이음', session: '이 항목에서 연 세션' };
  const status = (s: string, label: string, cls = ''): HTMLButtonElement => chipBtn(label, (e) => { void send(e.currentTarget as HTMLButtonElement, () => post('/api/ui/record/plan/items', { id, status: s })); }, cls);
  //  백로그 항목(주기 없음 · #6639 고친 안) — 맡기는 자리가 아니라 쌓아 두는 자리다. 맡은 쪽 · 함께 하는 쪽 대신 쌓은 사람을 보이고,
  //  아래 단추는 [«주기» 에 넣기] [버리기] 둘이다(받기 · 진행 · 끝냄은 주기에 넣은 뒤 계획 탭에서).
  const inBacklog = x.cycle_id == null, live = ['proposed', 'planned', 'active'].includes(x.status);
  const by = stackerOf(x.created_by, people as PersonLite[], [x as PlanItem]);
  const stackedOn = stackedDay(x.created_at);
  const byField = el('div', { class: 'aj-pl-field' }, el('span', { class: 'aj-pl-fl' }, '쌓은 사람'),
    el('div', { class: 'aj-bl-by' }, el('span', { class: 'aj-who aj-pl-who' }, stackerFace(by), by.name), stackedOn ? el('span', { class: 'aj-bl-age' }, `${mmdd(stackedOn)} 에 쌓음`) : null),
    el('small', {}, '맡을 사람은 주기에 넣은 뒤 계획 탭에서 정해요.'));
  const putBtn = into.target
    ? chipBtn(`«${into.target.title}» 에 넣기`, (e) => { const c = into.target; if (c) void putInCycle([x], c, e.currentTarget as HTMLButtonElement, close); }, 'aj-primary', 'plus')
    : chipBtn('새 주기 만들기', () => go('#/agile?new=cycle'), '', 'plus');
  const acts = inBacklog && live ? el('div', { class: 'aj-pl-acts' }, putBtn, status('dropped', '버리기', 'aj-quiet')) : el('div', { class: 'aj-pl-acts' },
    x.status === 'proposed' ? status('planned', '계획으로 받기', 'aj-primary') : null,
    x.status === 'planned' ? status('active', '진행으로') : null,
    x.status === 'planned' || x.status === 'active' ? status('done', '끝냄', 'aj-primary') : null,
    ['done', 'dropped'].includes(x.status) && !closedCycle ? status('planned', '다시 열기') : null,
    ['proposed', 'planned', 'active'].includes(x.status) ? status('dropped', '버리기', 'aj-quiet') : null,
    ['planned', 'active'].includes(x.status) && later.length ? select([{ value: '', label: '다음 주기로 넘기기' }, ...later.map((c) => ({ value: String(c.id), label: `${c.title} 로 넘기기` }))], '',
      (v) => { if (v) void send(null, () => post('/api/ui/record/plan/items', { id, status: 'carried_over', carry_to: Number(v) }), '넘겼어요'); }, '넘겨받을 주기') : null);
  const projects = x.projects as J[], lines = x.scrum_lines as J[], chain = x.carried_chain as J[];
  //  백로그에서 그냥 쌓여 있는 일(계획 상태 · 넘기거나 복사한 적 없음)은 상태 줄이 할 말이 없다 — 제안 · 넘긴 일처럼 말할 것이 있을 때만 보인다.
  const plainStack = inBacklog && x.status === 'planned' && x.copied_from_id == null && !chain.length;
  return drawer('계획 항목', close, [
    el('div', { class: 'aj-pl-ds' }, statement,
      plainStack ? null : el('div', { class: 'aj-pl-stline' }, el('span', { class: 'aj-pl-st' }, dot(statusTone(x.status)), ITEM_STATUS_LABEL[x.status] ?? x.status),
        x.status === 'carried_over' && x.carried_to_id != null ? el('a', { class: 'aj-pl-link', href: href({ i: String(x.carried_to_id), c: null }) }, '넘긴 항목 보기') : null,
        x.copied_from_id != null ? el('a', { class: 'aj-pl-link', href: href({ i: String(x.copied_from_id), c: null }) }, '복사해 온 항목 보기') : null,
        chain.length ? el('span', { class: 'aj-carry-badge' }, `${chain.length + 1}주기째`) : null)),
    el('div', { class: 'aj-pl-ds aj-pl-grid2' },
      inBacklog ? byField : field('맡은 쪽', ownerSel),
      inBacklog ? null : withField,
      field('구분', seg([{ key: 'sprint', label: TRACK_LABEL.sprint }, { key: 'fundamental', label: TRACK_LABEL.fundamental }], x.track, (k) => { void put({ track: k }); }, '구분', 'aj-sm'),
        '스프린트는 이 주기의 목표에 걸린 일, 펀더멘탈은 계속 해야 하는 일이에요.'),
      field('우선순위', select([{ value: '', label: '정하지 않음' }, ...Object.entries(PRIORITY_LABEL).map(([value, label]) => ({ value, label }))], x.priority ?? '',
        (v) => { void put(v ? { priority: v } : { clear: ['priority'] }); }, '우선순위')),
      field('기한', due),
      field('이어진 목적', goalSel), measureSel ? field('움직이려는 지표', measureSel) : null,
      field('주기', select([{ value: '', label: '백로그(주기에 넣지 않음)' }, ...cycles.filter((c) => c.status !== 'closed' || c.id === x.cycle_id).map((c) => ({ value: String(c.id), label: c.title }))], x.cycle_id != null ? String(x.cycle_id) : '',
        (v) => { void put(v ? { cycle_id: Number(v) } : { clear: ['cycle_id'] }); }, '주기'))),
    el('div', { class: 'aj-pl-ds' }, el('div', { class: 'aj-sub-l' }, '자세한 내용'), detail),
    el('div', { class: 'aj-pl-ds' }, el('div', { class: 'aj-sub-l' }, '실행', el('span', { class: 'aj-sec-s' }, `${projects.length}개`)),
      projects.length ? el('div', { class: 'aj-pl-rows' }, projects.map((p) => (p.hidden
        ? el('div', { class: 'aj-pl-row' }, el('span', { class: 'aj-pl-gi' }, icon('lock')), el('span', { class: 'aj-pl-rt' }, '볼 수 없는 프로젝트'))
        : el('div', { class: 'aj-pl-row' }, el('span', { class: 'aj-pl-gi' }, icon(p.level === 'project' ? 'proj' : 'task')),
          el('a', { class: 'aj-pl-rt', href: `#/projects2/${p.level === 'project' ? 'p' : 't'}/${p.id}` }, p.name, el('small', {}, [p.parent_name, VIA[p.linked_via] ?? '', p.status_category === 'done' ? '끝남' : ''].filter(Boolean).join(' · '))),
          el('button', { type: 'button', class: 'aj-more', 'aria-label': '이 실행을 떼기', title: '떼기', onclick: () => { void send(null, () => post(`/api/ui/record/plan/items/${id}/links`, { remove_project_ids: [p.id] }), '뗐어요'); } }, icon('x'))))))
        : empty('붙은 실행이 없어요. 세션 없이 하는 일이면 없는 것이 맞아요.'),
      search, found,
      ['proposed', 'planned', 'active'].includes(x.status) ? el('div', { class: 'aj-pl-sess' },
        chipBtn('이 항목으로 세션 열기', (e) => { void openItemSession(e.currentTarget as HTMLButtonElement, x); }, '', 'plus'),
        el('small', {}, '항목 이름으로 프로젝트를 만들어 세션을 열고, 그 프로젝트를 이 항목의 실행으로 이어요.')) : null),
    lines.length ? el('div', { class: 'aj-pl-ds' }, el('div', { class: 'aj-sub-l' }, '스크럼에 적힌 줄', el('span', { class: 'aj-sec-s' }, `${lines.length}줄`)),
      el('ul', { class: 'aj-ck' }, lines.map((l) => el('li', { class: `aj-ck-i${l.done ? ' aj-done' : ''}` }, el('span', { class: 'aj-st-ic', 'aria-label': l.done ? '끝냄' : '안 끝냄' }, l.done ? icon('check') : null),
        el('div', { class: 'aj-ck-b' }, el('span', { class: 'aj-ck-t' }, l.body), el('span', { class: 'aj-pl-sl' }, face(l.owner), l.owner?.name ?? '', ` · ${shortDay(l.day)}`)))))) : null,
    chain.length ? el('p', { class: 'aj-pl-chain' }, `이 일은 ${chain.length + 1}주기째예요(${chain.map((c) => c.cycle_title).filter(Boolean).reverse().join(' → ')}).`) : null,
  ], el('span', { class: 'aj-pl-dsub' }, x.cycle ? `${x.cycle.title} · ${TRACK_LABEL[x.track] ?? x.track}` : '백로그'), acts);
}
/** 지난 계획 복사(#6081) — 앞 주기의 항목을 골라 이 주기에 같은 내용으로 적는다. 원래 항목은 그대로 둔다.
 *  못 끝낸 일(계획 · 진행)은 처음부터 골라 두고, 끝낸 일 · 버린 일 · 넘긴 일은 골라야 들어간다. 이 주기에 이미 복사해 온 항목은 고를 수 없다.
 *  복사본은 copied_from_id 로 원래 항목을 가리킨다 — 앞 주기를 닫으며 못 끝낸 일을 넘길 때 복사본이 있는 일은 또 넘기지 않는다(서버). */
async function copyDrawer(cycle: Cycle, cycles: Cycle[], items: PlanItem[]): Promise<HTMLElement> {
  const close = (): void => go(href({ copy: null, from: null }));
  const earlier = cycles.filter((c) => c.id !== cycle.id && c.period[0] < cycle.period[0]).sort((a, b) => (a.period[0] < b.period[0] ? 1 : -1));
  const fromId = Number(cur?.params.get('from')) || earlier[0]?.id;
  const from = earlier.find((c) => c.id === fromId) ?? earlier[0];
  if (!from) return drawer('지난 계획 복사', close, [empty('앞 주기가 없어요.')]);
  let src: J;
  try { src = await api(`/api/ui/record/plan?cycle_id=${from.id}`); }
  catch (e) { return drawer('지난 계획 복사', close, [empty(errText(e))]); }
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
  return drawer('지난 계획 복사', close, [
    el('div', { class: 'aj-pl-ds' }, field('어느 주기에서', select(earlier.map((c) => ({ value: String(c.id), label: `${c.title} · ${CYCLE_STATUS_LABEL[c.status] ?? c.status}` })), String(from.id),
      (v) => go(href({ from: v })), '복사해 올 주기')),
      el('p', { class: 'aj-pl-hint' }, `고른 항목을 «${cycle.title}» 에 같은 내용(맡은 쪽 · 함께 하는 쪽 · 우선순위 · 목적 · 자세한 내용)으로 적어요. 원래 항목은 그대로 두고, 앞 주기를 닫을 때 복사해 온 일은 또 넘기지 않아요.`)),
    el('div', { class: 'aj-pl-ds' }, el('div', { class: 'aj-sub-l' }, '항목', el('span', { class: 'aj-sec-s' }, `${rows.length}개`)), list),
    noteBox ? el('div', { class: 'aj-pl-ds' }, el('label', { class: 'aj-pl-copynote' }, noteBox, el('span', {}, '«이 주기에 집중할 것» 도 복사'), el('small', {}, from.note_md ?? ''))) : null,
  ], el('span', { class: 'aj-pl-dsub' }, '계획'), el('div', { class: 'aj-pl-acts' }, go2, chipBtn('그만두기', close)));
}
/** 이 주기의 지표 판 — 스크럼의 «지난주와 견주면» 과 같은 꼴. */
function kpi(v: string, label: string, sub?: string | null, tone = ''): HTMLElement {
  return el('div', { class: `aj-kpi${tone ? ` aj-t-${tone}` : ''}` }, el('span', { class: 'aj-kl' }, label), el('b', {}, v), sub ? el('span', { class: 'aj-kp0' }, sub) : null);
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
function closeDrawer(cycle: Cycle, cycles: Cycle[], items: PlanItem[]): HTMLElement {
  const close = (): void => go(href({ close: null }));
  const live = items.filter((x) => x.status === 'planned' || x.status === 'active');
  const next = nextCycleOf(cycle, cycles);
  let carry = live.length > 0;
  const target = next ? `«${next.title}»` : '같은 길이의 새 주기';
  const opt = (on: boolean, label: string): HTMLButtonElement => el('button', { type: 'button', role: 'radio', 'aria-checked': String(on === carry),
    onclick: () => { carry = on; for (const [v, bt] of opts) bt.setAttribute('aria-checked', String(v === carry)); hint.textContent = hintText(); } }, label) as HTMLButtonElement;
  // 고른 쪽에 따라 무슨 일이 생기는지 — 넘기면 다음 주기에 사본이 생기고, 두면 이 주기에 그대로 남는다
  const hintText = (): string => carry
    ? `넘기면 여기 항목은 «넘김» 으로 닫히고, ${target}에 같은 일이 «계획» 으로 새로 생겨요. 닫은 뒤에도 [주기 다시 열기] 로 되돌릴 수 있어요.`
    : '두면 못 끝낸 일은 이 주기에 그대로 남고 다음 주기로는 가지 않아요. 나중에 [주기 다시 열기] 로 이어 갈 수 있어요.';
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
      toast(n ? `주기를 닫고 못 끝낸 ${n}개를 «${r.carried_to?.title ?? '다음 주기'}» 로 넘겼어요` : '주기를 닫았어요', {
        ms: 15000,
        action: { label: '되돌리기', run: () => {
          reopenCycle(cycle.id, prev).then((o) => { toast(o.back ? `주기를 다시 열고 ${o.back}개를 되가져왔어요` : '주기를 다시 열었어요'); redraw(); }, (err) => { toast(errText(err), true); redraw(); });
        } },
      });
      redraw();
    }, (err) => { b.disabled = false; toast(errText(err), true); });
  }, 'aj-primary');
  const body: unknown[] = [el('div', { class: 'aj-pl-ds' },
    el('p', { class: 'aj-pl-say' }, live.length
      ? `이 주기에 아직 못 끝낸 일이 ${live.length}개 있어요(진행 ${live.filter((x) => x.status === 'active').length} · 계획 ${live.filter((x) => x.status === 'planned').length}).`
      : '이 주기에 못 끝낸 일이 없어요.'),
    // label 로 감싸면 글을 눌러도 첫 단추(넘기기)가 눌린다 — div 로 둔다
    pick ? el('div', { class: 'aj-pl-field' }, el('span', { class: 'aj-pl-fl' }, '못 끝낸 일은'), pick, (hint.textContent = hintText(), hint)) : null)];
  if (live.length) body.push(el('div', { class: 'aj-pl-ds' }, el('div', { class: 'aj-pl-rows' }, live.map((x) => el('div', { class: `aj-pl-row aj-s-${x.status}` },
    dot(statusTone(x.status)), face(x.owner), el('span', { class: 'aj-pl-rt' }, x.statement), el('span', { class: 'aj-pl-rr' }, ITEM_STATUS_LABEL[x.status] ?? x.status))))));
  return drawer(`${cycle.title} 닫기`, close, body, el('span', { class: 'aj-pl-dsub' }, '주기 닫기'), el('div', { class: 'aj-pl-acts' }, go2, chipBtn('그만두기', close)));
}
/** 주기 다시 열기 — 닫을 때 넘긴 일을 다음 주기에서 되가져오니(그쪽에서 사라진다) 한 번 더 묻는다. */
function reopenDrawer(cycle: Cycle, items: PlanItem[]): HTMLElement {
  const close = (): void => go(href({ reopen: null }));
  const moved = items.filter((x) => x.status === 'carried_over' && x.carried_to_id != null);
  const ok = chipBtn('다시 열기', (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    if (b.disabled) return;
    b.disabled = true;
    reopenCycle(cycle.id).then((o) => {
      go(href({ reopen: null }));
      toast(o.back ? `주기를 다시 열고 넘긴 ${o.back}개를 되가져왔어요${o.kept ? ` · ${o.kept}개는 다음 주기에서 이미 끝내거나 버려서 그대로 뒀어요` : ''}` : '주기를 다시 열었어요');
      redraw();
    }, (err) => { b.disabled = false; toast(errText(err), true); redraw(); });
  }, 'aj-primary');
  return drawer(`${cycle.title} 다시 열기`, close, [el('div', { class: 'aj-pl-ds' },
    el('p', { class: 'aj-pl-say' }, moved.length
      ? `닫을 때 다음 주기로 넘긴 일이 ${moved.length}개 있어요. 다시 열면 그 가운데 다음 주기에서 아직 끝내거나 버리지 않은 것을 이 주기로 되가져와요 — 다음 주기에서는 빠져요.`
      : '이 주기를 다시 진행 중으로 돌려요.')),
  moved.length ? el('div', { class: 'aj-pl-ds' }, el('div', { class: 'aj-pl-rows' }, moved.map((x) => el('div', { class: 'aj-pl-row' }, face(x.owner), el('span', { class: 'aj-pl-rt' }, x.statement))))) : null],
  el('span', { class: 'aj-pl-dsub' }, '주기 다시 열기'), el('div', { class: 'aj-pl-acts' }, ok, chipBtn('그만두기', close)));
}
let planSeq = 0, lastPlanSig = '';
/** quiet = 조용히 다시 읽기(아래 polling) — 읽은 것이 지난번과 같으면 화면을 건드리지 않고, 못 읽어도 지금 화면을 그대로 둔다. */
async function renderPlan(host: HTMLElement, params: URLSearchParams, quiet = false): Promise<void> {
  const mine = ++planSeq;
  const q = new URLSearchParams({ backlog: 'true' });
  if (params.get('c')) q.set('cycle_id', String(params.get('c')));
  let b: J, g: J;
  try {
    [b, g] = await Promise.all([api(`/api/ui/record/plan?${q}`), api('/api/ui/record/goals').catch(() => ({ goals: [] }))]);
  } catch (e) {
    if (mine !== planSeq) return;
    if (quiet) { quietFailed(); return; }
    replaceKids(host, el('div', { class: 'aj-card aj-emptybox' }, el('p', {}, `계획을 불러오지 못했어요. ${errText(e)}`), chipBtn('다시 불러오기', () => redraw())));
    return;
  }
  quietOk();
  const sig = JSON.stringify([params.toString(), b.cycle, b.cycles, b.items, b.backlog, b.summary, (g.goals ?? []).map((x: J) => [x.id, x.statement])]);
  if (quiet && (mine !== planSeq || sig === lastPlanSig)) return;
  lastPlanSig = sig;
  const cycle: Cycle | null = b.cycle, cycles: Cycle[] = b.cycles ?? [], items: PlanItem[] = b.items ?? [], backlog: PlanItem[] = b.backlog ?? [];
  const view = params.get('v') || localStorage.getItem(VIEW_KEY) || 'board';
  const tools: unknown[] = [chipBtn('새 주기', () => go(href({ new: 'cycle' })), '', 'plus')];
  //  지난 계획 복사(#6081 · «이전 회고나 스프린트 계획회의를 복사해 오면 편할 듯 — 거기서 수정하는 게 편하니까»).
  if (cycle && cycle.status !== 'closed' && cycles.some((c) => c.id !== cycle.id && c.period[0] < cycle.period[0]))
    tools.push(chipBtn('지난 계획 복사', () => go(href({ copy: 'plan', i: null, new: null, close: null })), '', 'copy'));
  if (cycle?.status === 'planned') tools.push(chipBtn('계획 회의 마치기', (e) => { void send(e.currentTarget as HTMLButtonElement, () => post('/api/ui/record/plan/cycles', { id: cycle.id, status: 'active' }), '이 주기를 시작했어요'); }, 'aj-primary'));
  if (cycle?.status === 'active') tools.push(chipBtn('주기 닫기', () => go(href({ close: 'cycle', i: null, new: null }))));
  if (cycle?.status === 'closed') tools.push(chipBtn('주기 다시 열기', () => go(href({ reopen: 'cycle', i: null, new: null }))));
  const s = b.summary ?? {};
  const kids: unknown[] = [el('div', { class: 'aj-bar' }, cycleNav(cycle, cycles), el('div', { class: 'aj-tools' }, ...tools))];
  if (!cycle) {
    kids.push(el('div', { class: 'aj-card aj-emptybox' }, el('h2', {}, '아직 주기가 없어요'), el('p', {}, '주기는 스프린트 하나예요. 보통 한 주로 잡고, 그 안에 끝내기로 한 일을 적어요.'),
      chipBtn('이번 주로 주기 만들기', (e) => { void send(e.currentTarget as HTMLButtonElement, () => post('/api/ui/record/plan/cycles', { period_start: mondayOf(b.as_of) }), '주기를 만들었어요'); }, 'aj-primary')));
  } else {
    if (cycle.note_md) kids.push(el('section', { class: 'aj-card aj-pl-focus' }, el('h3', {}, '이 주기에 집중할 것'), el('p', {}, cycle.note_md)));
    const total = s.total ?? items.length, done = s.done ?? items.filter((x) => x.status === 'done').length;
    const active = items.filter((x) => x.status === 'active').length;
    kids.push(el('section', { class: 'aj-card aj-scard aj-pl-sum', 'aria-label': '이 주기 요약' },
      el('h3', {}, '이 주기 한눈에', el('span', {}, `${periodLabel(cycle)} · ${CYCLE_STATUS_LABEL[cycle.status] ?? cycle.status}`)),
      el('div', { class: 'aj-kpis aj-pl-kpis' },
      kpi(`${total}개`, '이번 주기 계획', cycleProgress(total, done)),
      kpi(total ? `${Math.round(done / total * 100)}%` : '–', '끝낸 비율', `${done}개 끝냄 · ${active}개 진행 중`),
      kpi(`${s.proposed ?? 0}개`, '받을 제안', s.proposed ? '보드의 «제안» 칸에서 받아요' : null, s.proposed ? 'watch' : ''),
      kpi(`${s.no_goal ?? 0}개`, '목적에 안 이어진 일', null),
      kpi(`${s.unlinked ?? 0}개`, '실행이 안 붙은 일', null))));
    kids.push(el('div', { class: 'aj-pl-viewbar' }, seg(VIEWS, view, (k) => { localStorage.setItem(VIEW_KEY, k); go(href({ v: k })); }, '계획 보기 방식', 'aj-modes')));
    kids.push(view === 'table' ? tableView(items) : view === 'people' ? groupedView(peopleGroups(items), true) : view === 'goals' ? groupedView(goalGroups(items), false) : boardView(items, cycle));
    if (view !== 'board' && cycle.status !== 'closed') kids.push(el('div', { class: 'aj-card aj-pl-addcard' }, quickAdd(cycle.id, '이번 주기에 끝낼 일을 적고 Enter')));
    kids.push(unlinkedSection(cycle));
  }
  kids.push(el('section', { class: 'aj-card aj-scard aj-pl-backlog', 'aria-label': '백로그' },
    el('h3', {}, '백로그', el('span', {}, `${backlog.length}개 · 아직 주기에 넣지 않은 일`), el('a', { class: 'aj-pl-link aj-bl-more', href: '#/agile/backlog' }, '백로그에서 보기')),
    backlog.length ? el('div', { class: 'aj-pl-rows' }, backlog.map((x) => el('div', { class: `aj-pl-row aj-s-${x.status}` }, dot(statusTone(x.status)), face(x.owner),
      el('a', { class: 'aj-pl-rt', href: href({ i: String(x.id) }) }, x.statement, x.goal && !x.goal.hidden ? el('small', {}, ` · ${x.goal.statement}`) : null),
      cycle && cycle.status !== 'closed' ? el('button', { type: 'button', class: 'aj-mini', onclick: () => { void send(null, () => post('/api/ui/record/plan/items', { id: x.id, cycle_id: cycle.id, ...(x.status === 'proposed' ? {} : { status: 'planned' }) })); } }, icon('plus'), '이 주기에 넣기') : null)))
      : empty('아직 주기에 넣지 않은 일이 없어요.'), quickAdd(null, '나중에 할 일을 백로그에 적고 Enter')));
  if (params.get('new') === 'cycle') kids.push(cycleDrawer(cycles, b.as_of));
  else if (params.get('copy') === 'plan' && cycle && cycle.status !== 'closed') kids.push(await copyDrawer(cycle, cycles, items));
  else if (params.get('close') === 'cycle' && cycle && cycle.status === 'active') kids.push(closeDrawer(cycle, cycles, items));
  else if (params.get('reopen') === 'cycle' && cycle && cycle.status === 'closed') kids.push(reopenDrawer(cycle, items));
  else if (params.get('i')) kids.push(await itemDrawer(Number(params.get('i')), cycles, g.goals ?? [], { target: cycle && cycle.status !== 'closed' ? cycle : pickTargetCycle(cycles, b.as_of), today: b.as_of }));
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
/** 칸의 내용을 새로 그린 것으로 바꿔 끼운다(계획 · 백로그가 함께 쓴다).
 *  다시 그려도 하던 자리를 잃지 않게 — 서랍의 스크롤과 초점(같은 이름의 칸), 적다 만 «한 줄 더하기» 의 글을 새 화면에 옮긴다. */
function swapKids(host: HTMLElement, kids: unknown[]): void {
  const was = host.querySelector('.aj-pl-drawer') as HTMLElement | null;
  const act = document.activeElement as HTMLElement | null;
  const keep = was ? { top: (was.querySelector('.aj-pl-db') as HTMLElement | null)?.scrollTop ?? 0, label: act && was.contains(act) ? act.getAttribute('aria-label') ?? '' : '' } : null;
  const drafts = readDrafts(host);
  replaceKids(host, ...kids);
  writeDrafts(host, drafts);
  const now = host.querySelector('.aj-pl-drawer') as HTMLElement | null;
  if (now) {
    const body = now.querySelector('.aj-pl-db') as HTMLElement | null;
    if (body && keep) body.scrollTop = keep.top;
    const again = keep?.label ? (Array.from(now.querySelectorAll('[aria-label]')) as HTMLElement[]).find((e) => e.getAttribute('aria-label') === keep.label) : null;
    //  서랍이 열려 있으면 초점을 서랍에 둔다 — Esc 가 바로 닫고, 화면 낭독기가 서랍부터 읽는다(붙은 뒤라야 초점이 간다).
    (again ?? now).focus({ preventScroll: true });
  }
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
  let b: J, g: J, people: PersonLite[];
  try {
    [b, g, people] = await Promise.all([api('/api/ui/record/plan?backlog=true'), api('/api/ui/record/goals').catch(() => ({ goals: [] })), peopleFaces().catch(() => [])]);
  } catch (e) {
    if (mine !== blSeq) return;
    if (quiet) { quietFailed(); return; }
    replaceKids(host, el('div', { class: 'aj-card aj-emptybox' }, el('p', {}, `백로그를 불러오지 못했어요. ${errText(e)}`), chipBtn('다시 불러오기', () => redraw())));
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
  if (!items.length) {
    kids.push(el('div', { class: 'aj-card aj-emptybox aj-bl-empty' }, el('h2', {}, '백로그가 비어 있어요'),
      el('p', {}, '나중에 할 일, 회의에서 나온 일을 여기에 적어 두고 계획 회의에서 주기에 넣어요.'), quickAdd(null, '나중에 할 일을 백로그에 적고 Enter', STACK_ONLY)));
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
        target ? chipBtn(`«${target.title}» 에 넣기`, (e) => { putIn(items.filter((x) => bl.picked.has(x.id)), e.currentTarget as HTMLButtonElement); }, 'aj-primary', 'plus')
          : el('span', { class: 'aj-bl-say' }, '넣을 열린 주기가 없어요'),
        chipBtn('고르기 풀기', () => { bl.picked.clear(); paintCols(); })] : []);
    };
    /** 카드 — 고르기 칸 · 결과 한 줄(누르면 서랍) · 곁말(우선순위 · 구분 · 제안 · 기한 · 쌓은 날) · [넣기]. 맡은 사람은 그리지 않는다. */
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
          age ? el('span', { class: `aj-bl-age${age.old ? ' aj-old' : ''}`, title: `${mmdd(age.day)} 에 쌓음` }, age.label) : null,
          target ? el('button', { type: 'button', class: 'aj-mini aj-bl-put', title: `«${target.title}» 에 넣기`, onclick: (e: MouseEvent) => { putIn([x], e.currentTarget as HTMLButtonElement); } }, icon('plus'), '넣기') : null))) as HTMLElement;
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
          catch (err) { toast(errText(err), true); }
          //  되든 막히든 다시 읽어 화면을 서버에 맞춘다(여러 건을 보내다 막히면 서버는 일부만 바뀐 채다). 다 그린 뒤에야 다시 끌 수 있다.
          try { if (cur?.host && cur.tab === 'backlog') await renderBacklog(cur.host, cur.params); } finally { bl.busy = false; }
        })();
      });
    };
    /** 칸으로 — 계획 보드와 같은 판. 내 칸 맨 아래에만 한 줄 더하기. */
    const board = (cols: StackerCol[]): HTMLElement => el('section', { class: 'aj-card aj-pl-boardc aj-bl-board', 'aria-label': '쌓은 사람별 백로그' },
      el('div', { class: 'aj-pl-board', style: `--n:${cols.length}` }, cols.map((c) => {
        const col = el('section', { class: 'aj-pl-col aj-bl-col', 'aria-label': `${c.who.name} · 쌓은 일` }, head(c, 'aj-pl-colh aj-bl-colh'),
          el('div', { class: 'aj-pl-list aj-bl-list' }, c.items.map(card), c.me ? quickAdd(null, '백로그에 적고 Enter', STACK_ONLY, 'aj-bl-addme') : null)) as HTMLElement;
        wire(col, c, false);
        return col;
      }))) as HTMLElement;
    /** 사람마다 한 줄로 — 사람이 많아 칸이 좁아질 때. 내 줄 맨 앞에 한 줄 더하기. */
    const lanes = (cols: StackerCol[]): HTMLElement => el('section', { class: 'aj-card aj-bl-lanes', 'aria-label': '쌓은 사람별 백로그' }, cols.map((c) => {
      const lane = el('div', { class: 'aj-bl-lane', role: 'group', 'aria-label': `${c.who.name} · 쌓은 일` }, head(c, 'aj-bl-laneh'),
        el('div', { class: 'aj-bl-lanel' }, c.me ? quickAdd(null, '적고 Enter', STACK_ONLY, 'aj-bl-addme') : null, c.items.map(card))) as HTMLElement;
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
      pickTarget = el('label', { class: 'aj-bl-target' }, el('span', { class: 'aj-pl-fl' }, '넣을 주기'), sel);
    } else pickTarget = chipBtn('새 주기 만들기', () => go('#/agile?new=cycle'), '', 'plus');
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
  if (params.get('i')) kids.push(await itemDrawer(Number(params.get('i')), cycles, g.goals ?? [], { target, today }));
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
//  보이는 동안 20초마다(스크럼 · 회고와 같은 박자) · 창으로 돌아올 때 조용히 다시 읽는다. 서랍 · 펼친 칸을 보거나 무언가 적는 중이면 건너뛴다.
//  백로그 탭도 같은 박자로 읽는다(#6639) — 끄는 중이면 건너뛴다.
let planPollOn = false, quietFailN = 0;
/** 조용한 다시 읽기가 거듭 실패하면(#6578) 화면이 최신이 아닐 수 있다고 작게 알린다 — 한 번 실패로는 띄우지 않는다. */
function quietFailed(): void { if (++quietFailN >= 2) staleNotice(() => { quietFailN = 0; clearStaleNotice(); redraw(); }); }
function quietOk(): void { if (quietFailN) { quietFailN = 0; clearStaleNotice(); } }
function planIdle(): HTMLElement | null {
  const host = cur?.host;
  if (!host || !host.isConnected || document.hidden || !host.getClientRects().length) return null;   // 다른 탭에 가려진 계획은 읽지 않는다
  if (host.querySelector('.aj-pl-back, details[open]') || (cur?.tab === 'backlog' && bl.drag != null)) return null;
  const a = document.activeElement as HTMLElement | null;
  if (a && host.contains(a) && a.matches('textarea, input, select')) return null;
  return host;
}
function startPlanPoll(): void {
  if (planPollOn) return;
  planPollOn = true;
  const tick = (): void => { const host = planIdle(); if (host && cur) void (cur.tab === 'backlog' ? renderBacklog(host, cur.params, true) : renderPlan(host, cur.params, true)); };
  setInterval(tick, 20_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}

// ── 다시 켠 창도 새로 읽는다(#6578) ────────────────────────────────────────────────────────────────────
//  셸은 이미 그린 창(탭)을 다시 켤 때 화면을 다시 그리지 않는다(main.ts onActivate). 애자일 창이 둘이면(#/agile 과 #/agile/scrum 은
//  다른 창이다 — tabs.ts routeKey) 이 모듈과 agile-sr 이 붙잡은 것은 마지막에 그린 창이라, 먼저 연 창으로 돌아오면 그 창은 숨은 것으로 보여
//  20초 다시 읽기가 돌지 않았고 화면은 옛 글 그대로였다. 창이 숨었다가 보이는 순간을 지켜보다가 —
//  다른 창이면 그 창에 다시 붙어(그 창의 주소로) 그리고, 같은 창이면 곧바로 한 번 다시 읽는다.
//  셸은 창을 그 칸의 hidden 으로 숨기고 보인다(tabs.ts activate) — 그 속성을 지켜본다(크기 지켜보기는 그리는 틱에만 돌아 늦다).
const paneArgs = new WeakMap<HTMLElement, { segs: string[]; params: URLSearchParams }>();
const paneShown = new WeakMap<HTMLElement, boolean>();
let paneWatch: MutationObserver | null = null;
const paneVisible = (c: HTMLElement): boolean => c.isConnected && !c.closest('[hidden]');
function watchPane(center: HTMLElement, segs: string[], params: URLSearchParams): void {
  paneArgs.set(center, { segs, params });
  if (typeof MutationObserver !== 'function' || paneShown.has(center)) return;
  paneWatch ??= new MutationObserver((ms) => { for (const m of ms) onPaneShown(m.target as HTMLElement); });
  paneShown.set(center, paneVisible(center));
  paneWatch.observe(center, { attributes: true, attributeFilter: ['hidden'] });
}
function onPaneShown(c: HTMLElement): void {
  const vis = paneVisible(c), was = paneShown.get(c);
  paneShown.set(c, vis);
  if (!vis || was) return;
  const a = paneArgs.get(c);
  if (!a || !c.querySelector(':scope > .aj-page')) { paneArgs.delete(c); return; }   // 그 창은 이제 다른 화면이다(다시 애자일을 그리면 watchPane 이 다시 적는다)
  if (cur?.center !== c) { void renderAgileApp(c, a.segs, a.params); return; }
  if (cur.tab === 'scrum' || cur.tab === 'retro') refreshAgile();
  else if (cur.host) void (cur.tab === 'backlog' ? renderBacklog(cur.host, cur.params, true) : renderPlan(cur.host, cur.params, true));
}

// ── 들머리 ──────────────────────────────────────────────────────────────────────────────────────
/** `#/agile…` 를 그린다. segs = 해시를 `/` 로 가른 것(segs[0] = 'agile'). 틀(페이지 탭)과 스크럼 · 회고는 agile-sr.ts 가 맡고, 계획 · 백로그는 여기서 그린다. */
export async function renderAgileApp(center: HTMLElement, segs: string[], params: URLSearchParams): Promise<void> {
  //  계획은 에이전트 기록과 같은 스위치 아래에 있다(목표가 거기 있다) — 꺼진 워크스페이스에서는 기록을 부르지 않는다(주소가 없다 · 404).
  if (!featureOn('agent_record')) {
    cur = null;
    replaceKids(center, el('div', { class: 'aj-page ds3' }, el('main', { class: 'aj-scroll' }, el('div', { class: 'aj-wrap' }, el('div', { class: 'aj-card aj-emptybox' },
      el('h2', {}, '이 워크스페이스에는 애자일 앱이 켜져 있지 않아요'), el('p', {}, '목표와 계획의 기록은 워크스페이스마다 관리자가 켜야 쓸 수 있어요.'), el('a', { class: 'aj-chip', href: '#/' }, '홈으로'))))));
    return;
  }
  const seg1 = segs[1] ? decodeURIComponent(segs[1]) : '';
  const tab: Tab = seg1 === 'scrum' ? 'scrum' : seg1 === 'retro' ? 'retro' : seg1 === 'backlog' ? 'backlog' : 'plan';
  cur = { center, segs, params, host: null, tab };
  watchPane(center, segs, params);
  if (tab !== 'backlog') { blWatch?.disconnect(); blWatch = null; }   // 백로그를 떠나면 폭 지켜보기를 놓는다
  startPlanPoll();
  await showAgile(center, tab, params, {
    renderPlan: async (host, p) => { if (cur) cur.host = host; await renderPlan(host, p); },
    renderBacklog: async (host, p) => { if (cur) cur.host = host; await renderBacklog(host, p); },
  });
}
