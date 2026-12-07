// v2/agile.ts — 「애자일」 앱(#5975). 목표 → 계획 → 실행 가운데 «계획» 층을 사람이 보고 적는 자리다.
//  프로젝트 · 태스크는 세션이 저절로 만드는 실행 기록이라 «이번 주에 무엇을 끝내기로 했나» 가 거기서는 보이지 않는다.
//  그 약속(계획 항목)과 날마다의 스크럼 · 주기 끝의 회고를 코어 기록(v6/record/tools-plan)에 두고, 이 화면이 읽고 쓴다.
//  에이전트도 같은 도구로 같은 표에 적는다 — 화면에는 사람과 나란히 선다.
//
//  화면(주소가 정본)
//   · `#/agile`            계획 — 주기 하나의 계획 항목. `?c=<주기>` · `?v=board|table|people|goals`(보기 방식) · `?i=<항목>`(오른쪽 서랍) · `?new=cycle`
//   · `#/agile/scrum`      스크럼 — 한 주의 사람 × 날 + 내 하루 쓰기. `?on=<날>`(그 날이 든 주) · `?d=<날>`(쓰는 날)
//   · `#/agile/retro`      회고 — 주기 하나의 Keep · Problem · Try + 내 회고 쓰기. `?c=<주기>`
//  보기 방식은 프로젝트 화면의 뷰(보드 · 표 · 묶어 보기)를 계획 층으로 옮긴 것이다 — 실행 쪽에 붙어 있던 뷰가 정작 필요한 곳은 계획이다(대표 2026-12-07).
//  디자인은 3판 «잉크와 민트»(39-ds3.css)이고 「에이전트」 앱의 부품(40-agents.css 의 ag-*)을 같이 쓴다. 이 화면만의 것은 41-agile.css(aj-*).
//  셈과 말(묶기 · 날짜 · 줄 다듬기)은 lib/agile-model.ts 에 두어 화면 없이 잰다(scripts/agile-app.test.mjs).
import { api, el, featureOn, personFace, replaceKids, state, toast } from '../core.js';
import { peopleFaces } from '../lib/avatar.js';
import { icon } from './icons.js';
import { spawnSession } from './quick-session.js';
import {
  CYCLE_STATUS_LABEL, ITEM_STATUS_LABEL, PRIORITY_LABEL, TRACK_LABEL, VIEWS,
  addDays, boardGroups, carried, carryCandidates, cleanLines, cycleProgress, dayLabel, doneRatio, goalGroups, importedLink, mondayOf, peopleGroups, periodLabel, prevBusinessDay, progressText, sessionPromptFor, shortDay, statusTone, weekDays,
  type Cycle, type Line, type Owner, type PlanItem,
} from '../lib/agile-model.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;   // 읽기 응답 — 꼴은 서버(v6/record/tools-plan)가 정한다

const meId = (): string => String((state.me as { userId?: string } | null)?.userId ?? '');
const errText = (e: unknown): string => String((e as { message?: string } | null)?.message || e || '하지 못했어요');
const post = (path: string, body: Record<string, unknown>): Promise<J> => api(path, { method: 'POST', body: JSON.stringify(body) });
const dot = (tone: string): HTMLElement => el('i', { class: `ag-dot ${tone}` });
const chip = (text: string, tone = ''): HTMLElement => el('span', { class: `ag-chip ${tone}` }, text);
const empty = (text: string): HTMLElement => el('p', { class: 'ag-empty' }, text);
const VIEW_KEY = 'lively_agile_view';

// ── 주소 ────────────────────────────────────────────────────────────────────────────────────────
let cur: { center: HTMLElement; segs: string[]; params: URLSearchParams } | null = null;
/** 지금 주소에서 몇 칸만 바꾼 주소 — null 은 그 칸을 뺀다. tab 을 주면 그 탭으로 가며 물음표 뒤는 새로 쓴다. */
function href(patch: Record<string, string | null>, tab?: string): string {
  const p = new URLSearchParams(tab === undefined ? cur?.params : undefined);
  for (const [k, v] of Object.entries(patch)) { if (v == null) p.delete(k); else p.set(k, v); }
  const t = tab === undefined ? (cur?.segs[1] ?? '') : tab;
  const qs = p.toString();
  return `#/agile${t ? `/${t}` : ''}${qs ? `?${qs}` : ''}`;
}
const go = (hash: string): void => { location.hash = hash; };
const redraw = (): void => { if (cur) void renderAgileApp(cur.center, cur.segs, cur.params); };

// ── 작은 부품 ───────────────────────────────────────────────────────────────────────────────────
/** 맡은 쪽의 얼굴 — 에이전트도 워크스페이스 구성원이라 같은 얼굴 명부에서 그린다. */
function face(o: Owner | null | undefined, cls = 'ag-face'): HTMLElement {
  if (!o) return el('span', { class: `${cls} aj-noone`, title: '맡은 쪽이 없어요' }, icon('person'));
  if (o.kind === 'agent' && !o.member_id) return el('span', { class: `${cls} aj-agent`, title: o.name }, (o.name || '?').trim().slice(0, 1));
  const f = personFace(o.kind === 'agent' ? o.member_id : o.id, cls, o.name);
  f.title = o.kind === 'agent' ? `${o.name}(에이전트)` : o.name;
  return f;
}
const TABS: ReadonlyArray<{ key: string; label: string }> = [{ key: '', label: '계획' }, { key: 'scrum', label: '스크럼' }, { key: 'retro', label: '회고' }];
function top(tab: string, right: unknown[] = []): HTMLElement {
  return el('div', {},
    el('header', { class: 'ag-top' }, el('div', {}, el('h1', {}, '애자일'), el('p', {}, '이번 주기에 끝내기로 한 일 · 날마다의 스크럼 · 주기 끝의 회고')), ...right),
    el('nav', { class: 'ag-tabs', 'aria-label': '애자일 화면' }, TABS.map((t) => el('button', { type: 'button', class: t.key === tab ? 'on' : '', 'aria-current': t.key === tab ? 'page' : null,
      onclick: () => go(href({}, t.key)) }, t.label))));
}
const btn = (label: string, onclick: (e: MouseEvent) => void, cls = '', ic?: string): HTMLButtonElement =>
  el('button', { type: 'button', class: `ag-btn ${cls}`, onclick }, ic ? icon(ic) : null, label) as HTMLButtonElement;
/** 쓰기 하나 — 보내는 동안 그 단추를 잠그고, 되면 다시 그린다. 서버가 돌려준 까닭은 그대로 보인다. */
async function send(b: HTMLButtonElement | null, run: () => Promise<unknown>, done?: string): Promise<boolean> {
  if (b?.disabled) return false;
  if (b) b.disabled = true;
  try { await run(); if (done) toast(done); redraw(); return true; }
  catch (e) { if (b) b.disabled = false; toast(errText(e), true); return false; }
}
function drawer(title: string, onClose: () => void, body: unknown[], sub?: unknown): HTMLElement {
  const panel = el('aside', { class: 'ag-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1',
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } } },
  el('header', {}, el('div', {}, sub ?? null, el('h2', {}, title)), el('button', { type: 'button', class: 'ag-x', 'aria-label': '닫기', onclick: onClose }, icon('x'))),
  el('div', { class: 'ag-drawer-b' }, ...body));
  return el('div', { class: 'ag-drawer-back', onclick: (e: MouseEvent) => { if (e.target === e.currentTarget) onClose(); } }, panel);
}
const field = (label: string, control: unknown, hint?: string): HTMLElement =>
  el('label', { class: 'aj-field' }, el('span', {}, label), control, hint ? el('small', {}, hint) : null);
function select(options: ReadonlyArray<{ value: string; label: string }>, value: string, onchange: (v: string) => void, label: string): HTMLSelectElement {
  const s = el('select', { class: 'aj-in', 'aria-label': label, onchange: () => onchange(s.value) },
    options.map((o) => el('option', { value: o.value, ...(o.value === value ? { selected: 'selected' } : {}) }, o.label))) as HTMLSelectElement;
  return s;
}
/** 하나만 고르는 단추 묶음. */
function seg(options: ReadonlyArray<{ key: string; label: string }>, on: string, pick: (key: string) => void, label: string): HTMLElement {
  return el('div', { class: 'ag-seg', role: 'radiogroup', 'aria-label': label },
    options.map((o) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(o.key === on), class: o.key === on ? 'on' : '', onclick: () => pick(o.key) }, o.label)));
}
/** 주기를 옮기는 줄 — 앞 주기 · 이름과 기간 · 뒤 주기 · 지금 주기로. cycles 는 최근 것부터 온다. */
function cycleNav(cycle: Cycle | null, cycles: Cycle[], param: string): HTMLElement {
  const at = cycle ? cycles.findIndex((c) => c.id === cycle.id) : -1;
  const older = at >= 0 ? cycles[at + 1] : cycles[0], newer = at > 0 ? cycles[at - 1] : null;
  const step = (c: Cycle | null | undefined, ic: string, label: string): HTMLElement =>
    el('button', { type: 'button', class: 'ag-back', 'aria-label': label, title: label, disabled: c ? null : 'disabled', onclick: () => c && go(href({ [param]: String(c.id), i: null })) }, icon(ic));
  return el('div', { class: 'aj-nav' }, step(older, 'chevL', '앞 주기'),
    cycle ? el('span', { class: 'aj-nav-t' }, el('strong', {}, cycle.title), cycle.title === periodLabel(cycle) ? null : el('small', {}, periodLabel(cycle)), chip(CYCLE_STATUS_LABEL[cycle.status] ?? cycle.status, cycle.status === 'active' ? 'mint' : ''))
      : el('span', { class: 'aj-nav-t' }, el('strong', {}, '이 날을 품은 주기가 없어요')),
    step(newer, 'chevR', '뒤 주기'),
    cur?.params.get(param) ? el('button', { type: 'button', class: 'aj-link', onclick: () => go(href({ [param]: null, i: null })) }, '지금 주기로') : null);
}

// ── 줄 편집기 — 스크럼(그날 할 일 · 계획 밖에 한 일)과 회고(Keep · Problem · Try)가 같이 쓴다 ─────────────────────────
//  한 줄이 칸 하나다. Enter 다음 줄 · 빈 줄에서 Backspace 로 지우기 · Tab / Shift+Tab 으로 세부 항목(한 단계) · 위아래 화살표로 줄 옮기기.
//  한글을 조합하는 중의 Enter 는 글자를 확정하는 것이라 줄을 만들지 않는다.
/** snapshot — 지금 줄을 저장할 꼴로 뜨고, 저장 뒤 서버가 준 줄 번호를 그 줄들에 적는다(다음 저장이 같은 줄을 제자리에서 고치게). */
interface LineEditor { node: HTMLElement; get: () => Line[]; add: (l: Line) => void; snapshot: () => { lines: Line[]; adopt: (ids: readonly number[]) => void } }
function lineEditor(initial: readonly Line[], opt: { check?: boolean; items?: PlanItem[]; placeholder: string; label: string; onChange: () => void }): LineEditor {
  type Row = Line & { input: HTMLInputElement; node: HTMLElement };
  const rows: Row[] = [];
  const box = el('div', { class: 'aj-lines', role: 'group', 'aria-label': opt.label }) as HTMLElement;
  const paint = (r: Row): void => { r.node.className = `aj-line${r.depth ? ' d1' : ''}${r.done ? ' done' : ''}`; };
  const make = (l: Line): Row => {
    const input = el('input', { type: 'text', class: 'aj-line-in', value: l.body ?? '', placeholder: opt.placeholder, 'aria-label': opt.label }) as HTMLInputElement;
    const r = { ...l, body: l.body ?? '', input, node: el('div', {}) as HTMLElement } as Row;
    input.addEventListener('input', () => { r.body = input.value; opt.onChange(); ensureTail(); });
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      const at = rows.indexOf(r);
      if (e.key === 'Enter') {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        insert(at + 1, { body: '', depth: r.depth }).input.focus();
      } else if (e.key === 'Backspace' && input.value === '' && rows.length > 1) {
        e.preventDefault();
        if (r.depth) { r.depth = 0; paint(r); opt.onChange(); return; }
        rows.splice(at, 1); r.node.remove(); opt.onChange();
        (rows[Math.max(0, at - 1)] ?? rows[0]).input.focus();
      } else if (e.key === 'Tab' && at > 0 && input.value !== '') {
        e.preventDefault();
        r.depth = e.shiftKey ? 0 : 1; paint(r); opt.onChange();
      } else if (e.key === 'ArrowDown' && rows[at + 1]) { e.preventDefault(); rows[at + 1].input.focus(); }
      else if (e.key === 'ArrowUp' && rows[at - 1]) { e.preventDefault(); rows[at - 1].input.focus(); }
    });
    const kids: unknown[] = [];
    if (opt.check) kids.push(el('input', { type: 'checkbox', class: 'aj-check', 'aria-label': '끝냄', ...(r.done ? { checked: 'checked' } : {}),
      onchange: (e: Event) => { r.done = (e.target as HTMLInputElement).checked; paint(r); opt.onChange(); } }));
    kids.push(input);
    if (r.first_day) kids.push(el('span', { class: 'aj-from', title: `${shortDay(r.first_day)} 에 처음 계획한 일이에요` }, `↪ ${shortDay(r.first_day)}`));
    if (opt.items?.length) kids.push(select([{ value: '', label: '계획 항목 없음' }, ...opt.items.map((x) => ({ value: String(x.id), label: x.statement }))], r.plan_item_id != null ? String(r.plan_item_id) : '',
      (v) => { r.plan_item_id = v ? Number(v) : null; opt.onChange(); }, '이 줄이 어느 계획 항목의 일인지'));
    replaceKids(r.node, ...kids);
    paint(r);
    return r;
  };
  const insert = (at: number, l: Line): Row => {
    const r = make(l);
    rows.splice(at, 0, r);
    box.insertBefore(r.node, rows[at + 1]?.node ?? null);
    return r;
  };
  /** 맨 끝에는 늘 빈 줄 하나 — 눌러서 바로 이어 쓴다. */
  const ensureTail = (): void => { if (!rows.length || rows[rows.length - 1].body.trim() !== '') insert(rows.length, { body: '' }); };
  for (const l of initial) insert(rows.length, l);
  ensureTail();
  const plain = (rs: readonly Row[]): Line[] => cleanLines(rs.map(({ id, body, depth, done, first_day, plan_item_id, carried_from_id }) => ({ id, body, depth, done, first_day, plan_item_id, carried_from_id })));
  return {
    node: box,
    get: () => plain(rows),
    snapshot: () => {
      //  빈 줄은 저장에서 빠진다(cleanLines) — 같은 줄만 남겨 두어야 돌려받은 번호의 차례가 맞는다.
      const live = rows.filter((r) => r.body.trim() !== '');
      return { lines: plain(live), adopt: (ids) => { live.forEach((r, n) => { if (ids[n] != null) r.id = ids[n]; }); } };
    },
    add: (l) => { const last = rows[rows.length - 1]; insert(last && last.body.trim() === '' ? rows.length - 1 : rows.length, l); opt.onChange(); },
  };
}
/** 고칠 때마다 조금 기다렸다가 한 번에 보낸다. 보내는 중에 또 고치면 끝난 뒤 한 번 더 보낸다. 상태는 곁의 작은 글로 보인다. */
function autosave(run: () => Promise<unknown>, status: HTMLElement): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null, busy = false, again = false;
  const fire = async (): Promise<void> => {
    if (busy) { again = true; return; }
    busy = true; status.textContent = '저장하고 있어요';
    try { await run(); status.textContent = '저장했어요'; }
    catch (e) { status.textContent = `저장하지 못했어요 — ${errText(e)}`; }
    busy = false;
    if (again) { again = false; void fire(); }
  };
  return () => { if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = null; void fire(); }, 600); };
}
/** 옮겨 온 기록(관리자가 슬랙 스레드 등에서 옮겨 적은 것)의 표 — 원문 주소면 그리로 간다. */
function importedMark(from: string | null | undefined, what: string): HTMLElement | null {
  const l = importedLink(from);
  if (!l) return null;
  const title = `${what} — ${l.label} 에서 옮겨 온 기록이에요`;
  return l.href ? el('a', { class: 'aj-imp', href: l.href, target: '_blank', rel: 'noopener noreferrer', title }, '옮겨 옴')
    : el('span', { class: 'aj-imp', title }, '옮겨 옴');
}
/** 계획 항목에서 세션을 연다 — 그 항목의 이름으로 프로젝트를 만들어 세션을 띄우고, 그 프로젝트를 이 항목의 실행으로 잇는다(via session). */
async function openItemSession(b: HTMLButtonElement, x: J): Promise<void> {
  if (b.disabled) return;
  b.disabled = true;
  let made: Awaited<ReturnType<typeof spawnSession>> = null;
  try { made = await spawnSession(sessionPromptFor(x), { projectName: x.statement }); }
  catch (e) { toast(errText(e), true); }
  if (!made) { b.disabled = false; return; }   // 까닭은 spawnSession(또는 위)이 이미 말했다
  const pid = Number(made.session?.projectId) || 0;
  if (pid) await post(`/api/ui/record/plan/items/${x.id}/links`, { add_project_ids: [pid], via: 'session' })
    .catch((e) => toast(`세션은 열었지만 이 항목에 잇지 못했어요. 서랍에서 찾아 이어 주세요. ${errText(e)}`, true));
  else toast('세션은 열었어요. 프로젝트가 생기면 서랍에서 찾아 이어 주세요.');
  location.hash = '#/s/' + encodeURIComponent(made.id);
}

const readLines = (lines: readonly Line[], check: boolean): HTMLElement =>
  el('ul', { class: 'aj-read' }, lines.map((l) => el('li', { class: `${l.depth ? 'd1' : ''}${l.done ? ' done' : ''}` },
    check ? el('i', { class: `aj-mark${l.done ? ' on' : ''}`, 'aria-label': l.done ? '끝냄' : '안 끝냄' }, l.done ? icon('check') : null) : null,
    el('span', {}, l.body, l.first_day ? el('small', { class: 'aj-from', title: `${shortDay(l.first_day)} 에 처음 계획한 일이에요` }, ` ↪ ${shortDay(l.first_day)}`) : null))));

// ═══ 계획 ═══════════════════════════════════════════════════════════════════════════════════════
function itemMeta(x: PlanItem): HTMLElement {
  return el('span', { class: 'aj-meta' },
    x.track === 'fundamental' ? chip(TRACK_LABEL.fundamental, 'violet') : null,
    x.priority && x.priority !== 'normal' ? chip(PRIORITY_LABEL[x.priority] ?? x.priority, x.priority === 'urgent' ? 'red' : 'amber') : null,
    x.goal && !x.goal.hidden ? el('span', { class: 'aj-goal', title: x.goal.statement }, icon('spark'), x.goal.statement) : null,
    el('span', { class: `aj-exec${x.progress.linked ? '' : ' none'}` }, progressText(x)),
    x.due_on ? el('span', { class: 'aj-due' }, `${shortDay(x.due_on)} 까지`) : null,
    x.carried_from_id != null ? el('span', { class: 'aj-from', title: '앞 주기에서 넘겨 온 일이에요' }, '↪ 넘겨 옴') : null);
}
function itemCard(x: PlanItem, draggable: boolean): HTMLElement {
  return el('a', { class: `aj-card s-${x.status}`, href: href({ i: String(x.id) }), draggable: draggable ? 'true' : null, 'data-item': String(x.id),
    ondragstart: (e: DragEvent) => { e.dataTransfer?.setData('text/plain', String(x.id)); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; } },
  el('span', { class: 'aj-card-h' }, face(x.owner), el('strong', {}, x.statement)), itemMeta(x));
}
/** 새 계획 항목 한 줄 — 적고 Enter. 맡은 쪽은 적은 사람이고 서랍에서 바꾼다. */
function quickAdd(cycleId: number | null, placeholder: string): HTMLElement {
  const input = el('input', { type: 'text', class: 'aj-in aj-add', placeholder, 'aria-label': placeholder }) as HTMLInputElement;
  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const statement = input.value.trim();
    if (!statement || input.disabled) return;
    input.disabled = true;
    post('/api/ui/record/plan/items', { statement, ...(cycleId != null ? { cycle_id: cycleId } : {}) })
      .then(() => { input.value = ''; redraw(); }, (err) => { input.disabled = false; toast(errText(err), true); });
  });
  return input;
}
function boardView(items: PlanItem[], cycle: Cycle): HTMLElement {
  const open = cycle.status !== 'closed';
  return el('div', { class: 'aj-board' }, boardGroups(items).filter((g) => g.key !== 'proposed' || g.items.length).map((g) => {
    const col = el('section', { class: 'aj-col', 'aria-label': g.label },
      el('h3', {}, dot(statusTone(g.key === 'closed' ? '' : g.key)), g.label, el('small', {}, String(g.items.length))),
      el('div', { class: 'aj-col-b' }, g.items.map((x) => itemCard(x, open)), g.key === 'planned' && open ? quickAdd(cycle.id, '＋ 이번 주기에 끝낼 일을 적고 Enter') : null)) as HTMLElement;
    if (g.drop && open) {
      col.addEventListener('dragover', (e: DragEvent) => { e.preventDefault(); col.classList.add('over'); });
      col.addEventListener('dragleave', () => col.classList.remove('over'));
      col.addEventListener('drop', (e: DragEvent) => {
        e.preventDefault(); col.classList.remove('over');
        const id = Number(e.dataTransfer?.getData('text/plain'));
        const it = items.find((x) => x.id === id);
        if (!it || it.status === g.drop) return;
        void send(null, () => post('/api/ui/record/plan/items', { id, status: g.drop }));
      });
    }
    return col;
  }));
}
function tableView(items: PlanItem[]): HTMLElement {
  if (!items.length) return empty('아직 계획 항목이 없어요.');
  return el('div', { class: 'ag-tile aj-table-w' }, el('table', { class: 'aj-table' },
    el('thead', {}, el('tr', {}, ['항목', '맡은 쪽', '구분', '상태', '목적', '실행', '기한'].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, items.map((x) => el('tr', { class: `s-${x.status}`, tabindex: '0', onclick: () => go(href({ i: String(x.id) })),
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') go(href({ i: String(x.id) })); } },
    el('td', { class: 'aj-td-t' }, el('strong', {}, x.statement), x.carried_from_id != null ? el('span', { class: 'aj-from' }, ' ↪ 넘겨 옴') : null),
    el('td', {}, el('span', { class: 'aj-who' }, face(x.owner), x.owner?.name ?? '없음')),
    el('td', {}, TRACK_LABEL[x.track] ?? x.track),
    el('td', {}, el('span', { class: 'aj-st' }, dot(statusTone(x.status)), ITEM_STATUS_LABEL[x.status] ?? x.status)),
    el('td', { class: 'aj-td-g' }, x.goal ? (x.goal.hidden ? '볼 수 없는 목적' : x.goal.statement) : '—'),
    el('td', {}, progressText(x)),
    el('td', {}, x.due_on ? shortDay(x.due_on) : '—'))))));
}
function groupedView(groups: ReadonlyArray<{ key: string; label: string; items: PlanItem[]; owner?: Owner | null }>, withFace: boolean): HTMLElement {
  if (!groups.length) return empty('아직 계획 항목이 없어요.');
  return el('div', { class: 'aj-groups' }, groups.map((g) => el('section', { class: 'ag-tile aj-group' },
    el('h3', {}, withFace ? face(g.owner ?? null) : icon('spark'), el('span', { class: 'aj-group-t' }, g.label), el('small', {}, cycleProgress(g.items.length, g.items.filter((x) => x.status === 'done').length))),
    el('div', { class: 'aj-rows' }, g.items.map((x) => el('a', { class: `aj-row s-${x.status}`, href: href({ i: String(x.id) }) },
      dot(statusTone(x.status)), withFace ? null : face(x.owner), el('strong', {}, x.statement), el('span', { class: 'aj-row-r' }, ITEM_STATUS_LABEL[x.status] ?? x.status, ' · ', progressText(x))))))));
}
/** 계획에 이어지지 않은 실행 — 펼칠 때 읽는다. 맞는 항목을 고르면 잇는다. 맞는 것이 없으면 계획 밖에 한 일이라 그대로 둔다. */
function unlinkedSection(cycle: Cycle): HTMLElement {
  const body = el('div', { class: 'aj-unl-b' }) as HTMLElement;
  const load = async (): Promise<void> => {
    replaceKids(body, el('p', { class: 'ag-mute' }, '읽고 있어요'));
    try {
      const r = await api(`/api/ui/record/plan/unlinked?cycle_id=${cycle.id}`);
      const cands = (r.candidates ?? []).map((c: J) => ({ value: String(c.id), label: c.statement }));
      replaceKids(body, r.rows.length ? el('div', { class: 'aj-rows' }, r.rows.map((p: J) => el('div', { class: 'aj-row' },
        icon(p.level === 'task' ? 'task' : 'proj'), el('strong', {}, p.name, p.parent_name ? el('small', {}, ` · ${p.parent_name}`) : null),
        el('span', { class: 'aj-row-r' }, cands.length ? select([{ value: '', label: '계획 항목에 잇기' }, ...cands], '',
          (v) => { if (v) void send(null, () => post(`/api/ui/record/plan/items/${v}/links`, { add_project_ids: [p.id] }), '이었어요'); }, '이을 계획 항목') : null))))
        : empty('이 주기에 생긴 프로젝트 · 태스크는 모두 계획 항목에 이어져 있어요.'),
      r.truncated ? el('p', { class: 'ag-mute' }, '더 있어요. 앞의 것부터 이으면 다음 것이 보여요.') : null);
    } catch (e) { replaceKids(body, el('p', { class: 'ag-mute' }, errText(e))); }
  };
  return el('details', { class: 'ag-tile aj-unl', ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open && !body.childElementCount) void load(); } },
    el('summary', {}, '계획에 이어지지 않은 실행', el('small', {}, '이 주기에 생긴 프로젝트 · 태스크 가운데 어느 계획 항목에도 안 붙은 것')), body);
}
function cycleDrawer(cycles: Cycle[], today: string): HTMLElement {
  const last = cycles[0];
  const start0 = last ? addDays(last.period[1], 1) : mondayOf(today);
  const start = el('input', { type: 'date', class: 'aj-in', value: start0 }) as HTMLInputElement;
  const end = el('input', { type: 'date', class: 'aj-in', value: addDays(start0, 6) }) as HTMLInputElement;
  start.addEventListener('change', () => { if (start.value) end.value = addDays(start.value, 6); });
  const title = el('input', { type: 'text', class: 'aj-in', placeholder: '비워 두면 기간이 이름이 돼요' }) as HTMLInputElement;
  const note = el('textarea', { class: 'ag-why', rows: '3', placeholder: '이 주기에 집중할 것을 적어요' }) as HTMLTextAreaElement;
  const close = (): void => go(href({ new: null }));
  const save = btn('주기 만들기', () => {
    void post('/api/ui/record/plan/cycles', { period_start: start.value, period_end: end.value, ...(title.value.trim() ? { title: title.value.trim() } : {}), ...(note.value.trim() ? { note_md: note.value.trim() } : {}) })
      .then((r) => { toast('주기를 만들었어요'); go(href({ new: null, c: String(r.cycle_id) })); }, (e) => toast(errText(e), true));
  }, 'primary');
  return drawer('새 주기', close, [field('첫날', start), field('끝날', end), field('이름', title), field('집중할 것', note), el('div', { class: 'ag-judge-f' }, save)]);
}
async function itemDrawer(id: number, cycles: Cycle[], goals: J[]): Promise<HTMLElement> {
  const close = (): void => go(href({ i: null }));
  let x: J;
  try { x = await api(`/api/ui/record/plan/items/${id}`); }
  catch (e) { return drawer('계획 항목', close, [el('p', { class: 'ag-mute' }, errText(e))]); }
  const put = (body: Record<string, unknown>, done?: string): Promise<boolean> => send(null, () => post('/api/ui/record/plan/items', { id, ...body }), done);
  const statement = el('textarea', { class: 'ag-why aj-title-in', rows: '2', 'aria-label': '끝내기로 한 결과' }, x.statement) as HTMLTextAreaElement;
  statement.addEventListener('change', () => { const v = statement.value.trim(); if (v && v !== x.statement) void put({ statement: v }); });
  const detail = el('textarea', { class: 'ag-why', rows: '4', placeholder: '자세한 내용을 적어요', 'aria-label': '자세한 내용' }, x.detail_md ?? '') as HTMLTextAreaElement;
  detail.addEventListener('change', () => { const v = detail.value.trim(); void put(v ? { detail_md: v } : { clear: ['detail_md'] }); });
  const people = await peopleFaces().catch(() => []);
  const ownerSel = select([{ value: '', label: '맡은 쪽 없음' }, ...people.map((p) => ({ value: p.id, label: p.kind === 'agent' ? `${p.name}(에이전트)` : p.name }))],
    x.owner ? (x.owner.kind === 'agent' ? String(x.owner.member_id ?? '') : x.owner.id) : '', (v) => { void put({ owner: v ? { member: v } : { none: true } }); }, '맡은 쪽');
  const goalSel = select([{ value: '', label: '목적 없음' }, ...goals.map((g) => ({ value: String(g.id), label: g.statement }))], x.goal && !x.goal.hidden ? String(x.goal.id) : '',
    (v) => { void put(v ? { goal_id: Number(v) } : { clear: ['goal_id'] }); }, '이어진 목적');
  const measures: J[] = goals.find((g) => x.goal && g.id === x.goal.id)?.measures ?? [];
  const measureSel = measures.length ? select([{ value: '', label: '지표를 고르지 않음' }, ...measures.map((m: J) => ({ value: String(m.id), label: m.label }))], x.measure ? String(x.measure.id) : '',
    (v) => { void put(v ? { measure_id: Number(v) } : { clear: ['measure_id'] }); }, '움직이려는 지표') : null;
  const due = el('input', { type: 'date', class: 'aj-in', value: x.due_on ?? '', 'aria-label': '기한' }) as HTMLInputElement;
  due.addEventListener('change', () => { void put(due.value ? { due_on: due.value } : { clear: ['due_on'] }); });
  const closedCycle = x.cycle?.status === 'closed';
  const later = cycles.filter((c) => c.status !== 'closed' && c.id !== x.cycle_id);
  // 붙은 실행 — 뗄 수 있고, 이름으로 찾아 이을 수 있다.
  const found = el('div', { class: 'aj-rows' }) as HTMLElement;
  const search = el('input', { type: 'search', class: 'aj-in', placeholder: '프로젝트 · 태스크 이름으로 찾아 잇기', 'aria-label': '이을 프로젝트 · 태스크 찾기' }) as HTMLInputElement;
  let t: ReturnType<typeof setTimeout> | null = null;
  search.addEventListener('input', () => {
    if (t) clearTimeout(t);
    const q = search.value.trim();
    if (!q) { replaceKids(found); return; }
    t = setTimeout(async () => {
      try {
        const r = await api(`/api/ui/v6/projects/semantic?q=${encodeURIComponent(q)}&mode=names&limit=8`);
        const have = new Set((x.projects as J[]).map((p) => p.id));
        replaceKids(found, (r.projects ?? []).filter((p: J) => !have.has(p.id)).map((p: J) => el('button', { type: 'button', class: 'aj-row',
          onclick: () => { void send(null, () => post(`/api/ui/record/plan/items/${id}/links`, { add_project_ids: [p.id] }), '이었어요'); } },
        icon(p.level === 'task' || p.level === 'subtask' ? 'task' : 'proj'), el('strong', {}, p.name ?? `#${p.id}`), el('span', { class: 'aj-row-r' }, '잇기'))));
      } catch (e) { replaceKids(found, el('p', { class: 'ag-mute' }, errText(e))); }
    }, 300);
  });
  const VIA: Record<string, string> = { human: '사람이 이음', agent: '에이전트가 이음', session: '이 항목에서 연 세션' };
  const status = (s: string, label: string, cls = ''): HTMLButtonElement => btn(label, (e) => { void send(e.currentTarget as HTMLButtonElement, () => post('/api/ui/record/plan/items', { id, status: s })); }, cls);
  return drawer('계획 항목', close, [
    el('div', { class: 'ag-sec' }, statement),
    el('div', { class: 'ag-sec aj-grid2' },
      field('상태', el('span', { class: 'aj-st' }, dot(statusTone(x.status)), ITEM_STATUS_LABEL[x.status] ?? x.status, x.carried_to_id != null ? el('a', { class: 'aj-link', href: href({ i: String(x.carried_to_id), c: null }) }, '넘긴 항목 보기') : null)),
      field('맡은 쪽', ownerSel),
      field('구분', seg([{ key: 'sprint', label: TRACK_LABEL.sprint }, { key: 'fundamental', label: TRACK_LABEL.fundamental }], x.track, (k) => { if (k !== x.track) void put({ track: k }); }, '구분'),
        '스프린트는 이 주기의 목표에 걸린 일, 펀더멘탈은 계속 해야 하는 일이에요.'),
      field('우선순위', select([{ value: '', label: '정하지 않음' }, ...Object.entries(PRIORITY_LABEL).map(([value, label]) => ({ value, label }))], x.priority ?? '',
        (v) => { void put(v ? { priority: v } : { clear: ['priority'] }); }, '우선순위')),
      field('이어진 목적', goalSel), measureSel ? field('움직이려는 지표', measureSel) : null,
      field('기한', due),
      field('주기', select([{ value: '', label: '주기에 넣지 않음(후보)' }, ...cycles.filter((c) => c.status !== 'closed' || c.id === x.cycle_id).map((c) => ({ value: String(c.id), label: c.title }))], x.cycle_id != null ? String(x.cycle_id) : '',
        (v) => { void put(v ? { cycle_id: Number(v) } : { clear: ['cycle_id'] }); }, '주기'))),
    el('div', { class: 'ag-sec' }, el('h4', {}, '자세한 내용'), detail),
    el('div', { class: 'ag-sec' }, el('h4', {}, '실행'),
      (x.projects as J[]).length ? el('div', { class: 'aj-rows' }, (x.projects as J[]).map((p) => (p.hidden
        ? el('div', { class: 'aj-row' }, icon('lock'), el('strong', {}, '볼 수 없는 프로젝트'))
        : el('div', { class: 'aj-row' }, icon(p.level === 'project' ? 'proj' : 'task'),
          el('a', { class: 'aj-row-t', href: `#/projects/${p.level === 'project' ? p.id : p.parent_id ?? p.id}` }, el('strong', {}, p.name), el('small', {}, [p.parent_name, VIA[p.linked_via] ?? '', p.status_category === 'done' ? '끝남' : ''].filter(Boolean).join(' · '))),
          el('button', { type: 'button', class: 'ag-x', 'aria-label': '이 실행을 떼기', title: '떼기', onclick: () => { void send(null, () => post(`/api/ui/record/plan/items/${id}/links`, { remove_project_ids: [p.id] }), '뗐어요'); } }, icon('x'))))))
        : el('p', { class: 'ag-mute' }, '붙은 실행이 없어요. 세션 없이 하는 일이면 없는 것이 맞아요.'),
      search, found,
      ['proposed', 'planned', 'active'].includes(x.status) ? el('div', { class: 'aj-sess' },
        btn('이 항목으로 세션 열기', (e) => { void openItemSession(e.currentTarget as HTMLButtonElement, x); }, '', 'plus'),
        el('small', { class: 'ag-mute' }, '항목 이름으로 프로젝트를 만들어 세션을 열고, 그 프로젝트를 이 항목의 실행으로 이어요.')) : null),
    (x.scrum_lines as J[]).length ? el('div', { class: 'ag-sec' }, el('h4', {}, '스크럼에 적힌 줄'),
      el('div', { class: 'aj-rows' }, (x.scrum_lines as J[]).map((l) => el('div', { class: 'aj-row' }, face(l.owner), el('strong', {}, l.body), el('span', { class: 'aj-row-r' }, shortDay(l.day), l.done ? ' · 끝냄' : ''))))) : null,
    (x.carried_chain as J[]).length ? el('p', { class: 'ag-mute' }, `이 일은 ${(x.carried_chain as J[]).length + 1}주기째예요(${(x.carried_chain as J[]).map((c) => c.cycle_title).filter(Boolean).reverse().join(' → ')}).`) : null,
    el('div', { class: 'ag-judge-f aj-acts' },
      x.status === 'proposed' ? status('planned', '계획으로 받기', 'primary') : null,
      x.status === 'planned' ? status('active', '진행으로') : null,
      x.status === 'planned' || x.status === 'active' ? status('done', '끝냄', 'primary') : null,
      ['done', 'dropped'].includes(x.status) && !closedCycle ? status('planned', '다시 열기') : null,
      ['proposed', 'planned', 'active'].includes(x.status) ? status('dropped', '버리기') : null,
      ['planned', 'active'].includes(x.status) && later.length ? select([{ value: '', label: '다음 주기로 넘기기' }, ...later.map((c) => ({ value: String(c.id), label: `${c.title} 로 넘기기` }))], '',
        (v) => { if (v) void send(null, () => post('/api/ui/record/plan/items', { id, status: 'carried_over', carry_to: Number(v) }), '넘겼어요'); }, '넘겨받을 주기') : null),
  ], x.cycle ? el('small', {}, `${x.cycle.title} · ${TRACK_LABEL[x.track] ?? x.track}`) : el('small', {}, '후보'));
}
async function renderPlan(stage: HTMLElement, params: URLSearchParams): Promise<void> {
  const q = new URLSearchParams({ backlog: 'true' });
  if (params.get('c')) q.set('cycle_id', String(params.get('c')));
  const [b, g] = await Promise.all([api(`/api/ui/record/plan?${q}`), api('/api/ui/record/goals').catch(() => ({ goals: [] }))]);
  const cycle: Cycle | null = b.cycle, cycles: Cycle[] = b.cycles ?? [], items: PlanItem[] = b.items ?? [], backlog: PlanItem[] = b.backlog ?? [];
  const view = params.get('v') || localStorage.getItem(VIEW_KEY) || 'board';
  const acts: unknown[] = [btn('새 주기', () => go(href({ new: 'cycle' })), '', 'plus')];
  if (cycle?.status === 'planned') acts.push(btn('계획 회의 마치기', (e) => { void send(e.currentTarget as HTMLButtonElement, () => post('/api/ui/record/plan/cycles', { id: cycle.id, status: 'active' }), '이 주기를 시작했어요'); }, 'primary'));
  if (cycle?.status === 'active') acts.push(btn('주기 닫기', (e) => {
    const live = items.filter((x) => x.status === 'planned' || x.status === 'active').length;
    void send(e.currentTarget as HTMLButtonElement, () => post('/api/ui/record/plan/cycles', { id: cycle.id, status: 'closed', carry_unfinished: live > 0 }),
      live ? `주기를 닫고 못 끝낸 ${live}개를 다음 주기로 넘겼어요` : '주기를 닫았어요');
  }));
  const s = b.summary ?? {};
  const kids: unknown[] = [top('', acts), cycleNav(cycle, cycles, 'c')];
  if (!cycle) {
    kids.push(el('div', { class: 'ag-blank' }, el('h2', {}, '아직 주기가 없어요'), el('p', {}, '주기는 스프린트 하나예요. 보통 한 주로 잡고, 그 안에 끝내기로 한 일을 적어요.'),
      btn('이번 주로 주기 만들기', (e) => { void send(e.currentTarget as HTMLButtonElement, () => post('/api/ui/record/plan/cycles', { period_start: mondayOf(b.as_of) }), '주기를 만들었어요'); }, 'primary')));
  } else {
    if (cycle.note_md) kids.push(el('p', { class: 'aj-focus' }, cycle.note_md));
    kids.push(el('div', { class: 'aj-bar' },
      el('span', { class: 'aj-sum' }, el('b', {}, cycleProgress(s.total ?? 0, s.done ?? 0)),
        s.proposed ? el('span', { class: 'warn' }, `받을 제안 ${s.proposed}개`) : null,
        s.no_goal ? el('span', {}, `목적에 안 이어진 일 ${s.no_goal}개`) : null,
        s.unlinked ? el('span', {}, `실행이 안 붙은 일 ${s.unlinked}개`) : null),
      seg(VIEWS, view, (k) => { localStorage.setItem(VIEW_KEY, k); go(href({ v: k })); }, '보기 방식')));
    kids.push(view === 'table' ? tableView(items) : view === 'people' ? groupedView(peopleGroups(items), true) : view === 'goals' ? groupedView(goalGroups(items), false) : boardView(items, cycle));
    if (view !== 'board' && cycle.status !== 'closed') kids.push(quickAdd(cycle.id, '＋ 이번 주기에 끝낼 일을 적고 Enter'));
    kids.push(unlinkedSection(cycle));
  }
  kids.push(el('section', { class: 'ag-sect aj-backlog' }, el('h2', { class: 'ag-sh' }, '후보', el('small', {}, String(backlog.length))),
    el('div', { class: 'ag-tile' }, backlog.length ? el('div', { class: 'aj-rows' }, backlog.map((x) => el('div', { class: 'aj-row' }, dot(statusTone(x.status)), face(x.owner),
      el('a', { class: 'aj-row-t', href: href({ i: String(x.id) }) }, el('strong', {}, x.statement), x.goal && !x.goal.hidden ? el('small', {}, x.goal.statement) : null),
      cycle && cycle.status !== 'closed' ? el('button', { type: 'button', class: 'aj-link', onclick: () => { void send(null, () => post('/api/ui/record/plan/items', { id: x.id, cycle_id: cycle.id, ...(x.status === 'proposed' ? {} : { status: 'planned' }) })); } }, '이 주기에 넣기') : null)))
      : empty('아직 주기에 넣지 않은 일이 없어요.'), quickAdd(null, '＋ 나중에 할 일을 후보로 적고 Enter'))));
  if (params.get('new') === 'cycle') kids.push(cycleDrawer(cycles, b.as_of));
  else if (params.get('i')) kids.push(await itemDrawer(Number(params.get('i')), cycles, g.goals ?? []));
  replaceKids(stage, ...kids);
}

// ═══ 스크럼 ═════════════════════════════════════════════════════════════════════════════════════
async function renderScrum(stage: HTMLElement, params: URLSearchParams): Promise<void> {
  const on = params.get('on') || '';
  //  직전 영업일(월요일이면 지난 금요일)까지 함께 읽는다 — 내 하루 쓰기의 왼쪽 칸이 그 날의 줄이다.
  const probe = await api('/api/ui/record/scrum' + (on ? `?on=${encodeURIComponent(on)}` : ''));
  const today: string = probe.as_of, monday: string = probe.from, me = meId();
  const edit = params.get('d') || (today >= monday && today <= addDays(monday, 6) ? today : '');
  const prevDay = edit ? prevBusinessDay(edit) : '';
  const r = prevDay && prevDay < monday ? await api(`/api/ui/record/scrum?from=${prevDay}&to=${addDays(monday, 6)}`) : probe;
  const entries: J[] = r.entries ?? [];
  const mine = (d: string): J | undefined => entries.find((e) => e.day === d && e.owner?.id === me);
  const board = edit ? await api(`/api/ui/record/plan?on=${encodeURIComponent(edit)}&owner=me`).catch(() => ({ items: [] })) : { items: [] };
  const myItems: PlanItem[] = (board.items ?? []).filter((x: PlanItem) => ['planned', 'active', 'done'].includes(x.status));

  const kids: unknown[] = [top('scrum'),
    el('div', { class: 'aj-nav' },
      el('button', { type: 'button', class: 'ag-back', 'aria-label': '앞 주', title: '앞 주', onclick: () => go(href({ on: addDays(monday, -7), d: null })) }, icon('chevL')),
      el('span', { class: 'aj-nav-t' }, el('strong', {}, `${shortDay(monday)} ~ ${shortDay(addDays(monday, 4))}`)),
      el('button', { type: 'button', class: 'ag-back', 'aria-label': '뒤 주', title: '뒤 주', onclick: () => go(href({ on: addDays(monday, 7), d: null })) }, icon('chevR')),
      on ? el('button', { type: 'button', class: 'aj-link', onclick: () => go(href({ on: null, d: null })) }, '이번 주로') : null)];

  // 내 하루 쓰기 — 왼쪽 직전 영업일(끝냄 표시 · 못 끝낸 일을 오늘로), 오른쪽 그날 할 일.
  if (edit) {
    const e = mine(edit), p = mine(prevDay);
    const status = el('small', { class: 'aj-save', 'aria-live': 'polite' }) as HTMLElement;
    const note = el('textarea', { class: 'ag-why', rows: '2', placeholder: '막힌 것 · 같이 이야기할 것을 적어요', 'aria-label': '메모' }, e?.note_md ?? '') as HTMLTextAreaElement;
    let plan: LineEditor, extra: LineEditor;
    const save = autosave(async () => {
      const text = note.value.trim();
      const a = plan.snapshot(), b = extra.snapshot();
      const saved = await post('/api/ui/record/scrum', { day: edit, plan: a.lines, extra: b.lines, ...(text ? { note_md: text } : { clear: ['note_md'] }) });
      a.adopt(saved?.line_ids?.plan ?? []); b.adopt(saved?.line_ids?.extra ?? []);
    }, status);
    plan = lineEditor(e?.plan ?? [], { check: true, items: myItems, placeholder: '할 일을 적고 Enter', label: '그날 할 일', onChange: save });
    extra = lineEditor(e?.extra ?? [], { check: true, placeholder: '계획에 없이 한 일을 적고 Enter', label: '계획 밖에 한 일', onChange: save });
    note.addEventListener('input', save);
    const prevLines: Line[] = p?.plan ?? [];
    const left = el('section', { class: 'aj-pane' }, el('h3', {}, '직전 영업일에 한 일', el('small', {}, dayLabel(prevDay))),
      prevLines.length ? el('ul', { class: 'aj-read' }, prevLines.map((l) => {
        const box = el('input', { type: 'checkbox', class: 'aj-check', 'aria-label': '끝냄', ...(l.done ? { checked: 'checked' } : {}) }) as HTMLInputElement;
        const li = el('li', { class: `${l.depth ? 'd1' : ''}${l.done ? ' done' : ''}` }, box, el('span', {}, l.body)) as HTMLElement;
        box.addEventListener('change', () => {
          l.done = box.checked; li.classList.toggle('done', box.checked);
          post('/api/ui/record/scrum', { check: [{ id: l.id, done: box.checked }] }).catch((err) => { toast(errText(err), true); });
          paintCarry();
        });
        return li;
      })) : empty('직전 영업일에 적은 스크럼이 없어요.'),
      (p?.extra ?? []).length ? el('div', {}, el('h4', {}, '계획 밖에 한 일'), readLines(p.extra, false)) : null);
    const carryBox = el('div', { class: 'aj-carry' }) as HTMLElement;
    const paintCarry = (): void => {
      const cands = carryCandidates(prevLines, plan.get());
      replaceKids(carryBox, cands.length ? el('button', { type: 'button', class: 'aj-link', onclick: () => { for (const l of cands) plan.add(carried(l, prevDay)); paintCarry(); } },
        `못 끝낸 일 ${cands.length}개를 이 날로 넘기기`) : null);
    };
    paintCarry();
    kids.push(el('section', { class: 'ag-tile aj-write' },
      el('header', {}, el('h2', {}, edit === today ? '오늘 스크럼' : `${dayLabel(edit)} 스크럼`), status,
        edit !== today && today >= monday && today <= addDays(monday, 6) ? el('button', { type: 'button', class: 'aj-link', onclick: () => go(href({ d: null })) }, '오늘 것 쓰기') : null),
      el('div', { class: 'aj-write-g' }, left,
        el('section', { class: 'aj-pane' }, el('h3', {}, edit === today ? '오늘 할 일' : '그날 할 일', el('small', {}, dayLabel(edit))), carryBox, plan.node,
          el('h4', {}, '계획 밖에 한 일'), extra.node, el('h4', {}, '메모'), note))));
  }

  // 한 주 — 사람 × 날. 내 줄이 맨 위.
  const days = weekDays(monday, new Set(entries.map((e) => e.day)));
  const owners = new Map<string, Owner>();
  for (const e of entries) if (e.owner && e.day >= monday) owners.set(e.owner.id, e.owner);
  const order = [...owners.values()].sort((a, b) => (a.id === me ? 0 : 1) - (b.id === me ? 0 : 1) || (a.kind === 'agent' ? 1 : 0) - (b.kind === 'agent' ? 1 : 0) || a.name.localeCompare(b.name, 'ko'));
  kids.push(el('section', { class: 'ag-sect' }, el('h2', { class: 'ag-sh' }, '한 주'),
    order.length ? el('div', { class: 'aj-week', style: `--aj-days:${days.length}` },
      el('div', { class: 'aj-wk-h' }, el('span', {}), days.map((d) => el('span', { class: d === today ? 'today' : '' }, dayLabel(d)))),
      order.map((o) => el('div', { class: 'aj-wk-r' },
        el('span', { class: 'aj-who' }, face(o), o.name),
        days.map((d) => {
          const e = entries.find((x) => x.day === d && x.owner?.id === o.id);
          const ratio = e ? doneRatio(e.plan) : null;
          return el('div', { class: `aj-cell${d === today ? ' today' : ''}${e ? '' : ' none'}` },
            e ? [ratio != null ? el('i', { class: 'ag-bar', title: `${Math.round(ratio * 100)}% 끝냄` }, el('i', { class: 'ag-bar-v', style: `width:${Math.round(ratio * 100)}%` })) : null,
              readLines(e.plan, true), e.extra.length ? el('div', { class: 'aj-extra' }, readLines(e.extra, false)) : null, e.note_md ? el('p', { class: 'aj-note' }, e.note_md) : null,
              importedMark(e.imported_from, `${o.name}의 ${dayLabel(d)} 스크럼`)]
              : el('small', {}, d > today ? '' : d === today ? '아직 쓰지 않았어요.' : '쓰지 않았어요.'),
            o.id === me && d <= today ? el('button', { type: 'button', class: 'aj-link aj-cell-e', onclick: () => go(href({ d })) }, e ? '고치기' : '쓰기') : null);
        }))))
      : el('div', { class: 'ag-tile' }, empty('이 주에는 아직 아무도 스크럼을 쓰지 않았어요.'))));
  replaceKids(stage, ...kids);
}

// ═══ 회고 ═══════════════════════════════════════════════════════════════════════════════════════
const KPT: ReadonlyArray<{ key: 'keep' | 'problem' | 'tries'; label: string; hint: string }> = [
  { key: 'keep', label: 'Keep', hint: '계속 유지할 것' }, { key: 'problem', label: 'Problem', hint: '아쉬웠거나 막혔던 것' }, { key: 'tries', label: 'Try', hint: '다음에 시도할 것' }];
async function renderRetro(stage: HTMLElement, params: URLSearchParams): Promise<void> {
  const r = await api('/api/ui/record/retro' + (params.get('c') ? `?cycle_id=${encodeURIComponent(String(params.get('c')))}` : ''));
  const cycles: Cycle[] = r.cycles ?? (await api('/api/ui/record/plan').catch(() => ({ cycles: [] }))).cycles ?? [];
  const kids: unknown[] = [top('retro'), cycleNav(r.cycle, cycles, 'c')];
  if (!r.cycle) {
    kids.push(el('div', { class: 'ag-blank' }, el('h2', {}, '회고할 주기가 없어요'), el('p', {}, '회고는 주기마다 써요. 계획 화면에서 주기를 먼저 만들어 주세요.'), el('a', { class: 'ag-btn primary', href: '#/agile' }, '계획으로')));
    replaceKids(stage, ...kids);
    return;
  }
  const me = meId(), cid = r.cycle.id;
  const authors: J[] = r.authors ?? [];
  const mineNow = authors.find((a) => a.author?.id === me) ?? { keep: [], problem: [], tries: [] };
  const status = el('small', { class: 'aj-save', 'aria-live': 'polite' }) as HTMLElement;
  const eds: Record<string, LineEditor> = {};
  const save = autosave(async () => {
    const snap = { keep: eds.keep.snapshot(), problem: eds.problem.snapshot(), tries: eds.tries.snapshot() };
    const saved = await post('/api/ui/record/retro', { cycle_id: cid, keep: snap.keep.lines, problem: snap.problem.lines, tries: snap.tries.lines });
    for (const k of ['keep', 'problem', 'tries'] as const) snap[k].adopt(saved?.line_ids?.[k] ?? []);
  }, status);
  for (const k of KPT) eds[k.key] = lineEditor(mineNow[k.key] ?? [], { placeholder: `${k.hint}을 적고 Enter`, label: `${k.label} — ${k.hint}`, onChange: save });
  // 곁 — 앞 회고의 Try(내 것은 지켰는지 표시 · 못 지킨 것은 이어 적기)와 이 주기에 끝낸 일.
  const prevMine: J[] = r.previous?.authors?.find((a: J) => a.author?.id === me)?.tries ?? [];
  const side = el('aside', { class: 'aj-side' },
    el('section', { class: 'ag-tile' }, el('h3', {}, '앞 회고에서 정한 Try', r.previous ? el('small', {}, r.previous.cycle.title) : null),
      r.previous ? (r.previous.authors as J[]).map((a) => el('div', { class: 'aj-prev' }, el('span', { class: 'aj-who' }, face(a.author), a.author?.name),
        el('ul', { class: 'aj-read' }, (a.tries as J[]).map((t) => {
          const own = a.author?.id === me;
          const box = el('input', { type: 'checkbox', class: 'aj-check', 'aria-label': '지켰음', disabled: own ? null : 'disabled', ...(t.done ? { checked: 'checked' } : {}) }) as HTMLInputElement;
          const li = el('li', { class: `${t.depth ? 'd1' : ''}${t.done ? ' done' : ''}` }, box, el('span', {}, t.body)) as HTMLElement;
          if (own) box.addEventListener('change', () => { t.done = box.checked; li.classList.toggle('done', box.checked);
            post('/api/ui/record/retro', { check: [{ id: t.id, done: box.checked }] }).catch((e) => { toast(errText(e), true); }); });
          return li;
        })))) : empty('앞 주기에는 회고가 없어요.'),
      prevMine.some((t) => !t.done && !t.depth) ? el('button', { type: 'button', class: 'aj-link', onclick: () => {
        const have = new Set(eds.tries.get().map((l) => l.body));
        for (const t of prevMine) if (!t.done && !t.depth && !have.has(t.body)) eds.tries.add({ body: t.body, carried_from_id: t.id });
      } }, '못 지킨 Try 를 이번 회고로 이어 가기') : null),
    el('section', { class: 'ag-tile' }, el('h3', {}, '이 주기에 끝낸 일', el('small', {}, String((r.done_items ?? []).length))),
      (r.done_items ?? []).length ? el('div', { class: 'aj-rows' }, (r.done_items as J[]).map((d) => el('a', { class: 'aj-row', href: href({ i: String(d.id), c: String(cid) }, '') }, face(d.owner), el('strong', {}, d.statement))))
        : empty('이 주기에 끝냄으로 적힌 계획 항목이 없어요.')));
  kids.push(el('div', { class: 'aj-retro' },
    el('div', { class: 'aj-retro-m' },
      el('section', { class: 'ag-tile aj-write' }, el('header', {}, el('h2', {}, '내 회고'), status),
        el('div', { class: 'aj-kpt' }, KPT.map((k) => el('section', { class: 'aj-pane' }, el('h3', {}, k.label, el('small', {}, k.hint)), eds[k.key].node)))),
      el('section', { class: 'ag-sect' }, el('h2', { class: 'ag-sh' }, '팀 회고', el('small', {}, `${authors.length}명이 썼어요`)),
        authors.length ? el('div', { class: 'aj-kpt' }, KPT.map((k) => el('section', { class: 'ag-tile aj-kcol' }, el('h3', {}, k.label, el('small', {}, k.hint)),
          authors.filter((a) => (a[k.key] ?? []).length).map((a) => el('div', { class: 'aj-prev' }, el('span', { class: 'aj-who' }, face(a.author), a.author?.name, importedMark(a.imported_from, `${a.author?.name ?? ''}의 회고`)), readLines(a[k.key], false))))))
          : el('div', { class: 'ag-tile' }, empty('이 주기에는 아직 아무도 회고를 쓰지 않았어요.')))),
    side));
  replaceKids(stage, ...kids);
}

// ── 들머리 ──────────────────────────────────────────────────────────────────────────────────────
/** `#/agile…` 를 그린다. segs = 해시를 `/` 로 가른 것(segs[0] = 'agile'). 늦게 도착한 응답이 새 화면을 덮지 않게 그리기마다 번호를 센다. */
let seq = 0;
export async function renderAgileApp(center: HTMLElement, segs: string[], params: URLSearchParams): Promise<void> {
  const mine = ++seq;
  cur = { center, segs, params };
  let page = center.querySelector(':scope > .aj-page') as HTMLElement | null;
  if (!page) { page = el('div', { class: 'ag-page aj-page ds3' }) as HTMLElement; replaceKids(center, page); }
  const stage = el('div', { class: 'ag-wrap aj-wrap' }) as HTMLElement;
  //  계획은 에이전트 기록과 같은 스위치 아래에 있다(목표가 거기 있다) — 꺼진 워크스페이스에서는 기록을 부르지 않는다(주소가 없다 · 404).
  if (!featureOn('agent_record')) {
    replaceKids(stage, el('div', { class: 'ag-blank' }, el('h2', {}, '이 워크스페이스에는 애자일 앱이 켜져 있지 않아요'),
      el('p', {}, '목표와 계획의 기록은 워크스페이스마다 관리자가 켜야 쓸 수 있어요.'), el('a', { class: 'ag-btn', href: '#/' }, '홈으로')));
    replaceKids(page, stage);
    return;
  }
  try {
    const tab = segs[1] ? decodeURIComponent(segs[1]) : '';
    if (tab === 'scrum') await renderScrum(stage, params);
    else if (tab === 'retro') await renderRetro(stage, params);
    else await renderPlan(stage, params);
  } catch (e) {
    replaceKids(stage, el('div', { class: 'ag-blank' }, el('h2', {}, '불러오지 못했어요'), el('p', {}, errText(e)), el('a', { class: 'ag-btn', href: '#/agile' }, '계획으로')));
  }
  if (mine !== seq) return;
  //  다시 그려도 하던 자리를 잃지 않게 — 서랍의 스크롤과 초점(같은 이름의 칸), 적다 만 «한 줄 더하기» 의 글을 새 화면에 옮긴다.
  const was = page.querySelector('.ag-drawer') as HTMLElement | null;
  const act = document.activeElement as HTMLElement | null;
  const keep = was ? { top: (was.querySelector('.ag-drawer-b') as HTMLElement | null)?.scrollTop ?? 0, label: act && was.contains(act) ? act.getAttribute('aria-label') ?? '' : '' } : null;
  const drafts = new Map<string, string>();
  for (const inp of Array.from(page.querySelectorAll('input.aj-add')) as HTMLInputElement[]) if (inp.value) drafts.set(inp.placeholder, inp.value);
  replaceKids(page, stage);
  for (const inp of Array.from(page.querySelectorAll('input.aj-add')) as HTMLInputElement[]) { const v = drafts.get(inp.placeholder); if (v) inp.value = v; }
  const now = page.querySelector('.ag-drawer') as HTMLElement | null;
  if (now) {
    const body = now.querySelector('.ag-drawer-b') as HTMLElement | null;
    if (body && keep) body.scrollTop = keep.top;
    const again = keep?.label ? (Array.from(now.querySelectorAll('[aria-label]')) as HTMLElement[]).find((e) => e.getAttribute('aria-label') === keep.label) : null;
    //  서랍이 열려 있으면 초점을 서랍에 둔다 — Esc 가 바로 닫고, 화면 낭독기가 서랍부터 읽는다(붙은 뒤라야 초점이 간다).
    (again ?? now).focus({ preventScroll: true });
  }
}
