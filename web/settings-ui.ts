// settings-ui.ts: 설정 화면의 부품(#6702, 원준 2026-12-24). [전체 설정], [나] 창, 자동화, 미리보기가 같은 것을 쓴다.
//
//  한 줄의 문법은 하나다. 이름은 왼쪽, 값과 조작은 오른쪽 끝. 설명은 이름 옆 ? 를 눌렀을 때만 그 줄 아래에 펼친다.
//  이름이 있는 것(사람 · 컴퓨터 · 도구)은 한 줄로 보이고, 줄을 누르면 오른쪽 옆 창(sheet)이 열린다.
//  저장은 고친 것이 있을 때만 화면 아래에 줄 하나로 선다(draft). 스위치처럼 바로 반영되는 것은 toggle 이 직접 부른다.
//  여기 있는 것은 잎이다: core.js 와 ui-primitives.js 말고는 부르지 않는다(패널 → 셸 순환 방지, admin-widgets 와 같은 약속).
import { el, relTime, sayNode, sv, toast } from './core.js';
import { confirmDialog } from './ui-primitives.js';

export type Kid = Node | string | number | null | undefined | Kid[];
export type Tone = '' | 'ok' | 'warn' | 'bad';

// ── 그림 ──
export const ico = (paths: readonly string[], cls = 'st-i'): SVGElement =>
  sv('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' }, ...paths.map((d) => sv('path', { d })));
const P = {
  next: ['m9 6 6 6-6 6'], down: ['m6 9 6 6 6-6'], close: ['M6 6l12 12', 'M18 6 6 18'],
  minus: ['M6 12h12'], plus: ['M12 6v12', 'M6 12h12'], up: ['m6 15 6-6 6 6'],
  find: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M16.2 16.2 20.5 20.5'],
  warn: ['M12 8.5v4.5', 'M12 16.6v.1', 'M10.3 4.2 2.9 17.4A2 2 0 0 0 4.6 20.4h14.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z'],
} as const;
const words = (k: Kid): string => (k == null ? '' : Array.isArray(k) ? k.map(words).join('') : typeof k === 'object' ? (k.textContent || '') : String(k)).trim();
/** 설명과 알림에 적힌 우리 글 — [단추 이름]은 굵은 글자로. 사람이 지은 이름은 노드(el text)로 넘긴다. */
const told = (k: Kid): Kid => (Array.isArray(k) ? k.map(told) : typeof k === 'string' ? sayNode(k) : k);
const said = (e: unknown): string => (e instanceof Error && e.message) || '저장하지 못했습니다.';

// ── 이름 옆 ? ──
/** 이름과 ? 단추, 그리고 눌렀을 때 펼칠 설명. 설명이 없으면 이름뿐이다. */
function named(cls: string, name: Kid, help?: Kid): { name: HTMLElement; box: HTMLElement | null } {
  if (help == null) return { name: el('div', { class: cls }, name), box: null };
  const box = el('div', { class: 'st-help', hidden: true }, told(help)) as HTMLElement;
  const q = el('button', { class: 'st-q', type: 'button', text: '?', 'aria-expanded': 'false', 'aria-label': words(name) + ' 설명' }) as HTMLElement;
  q.addEventListener('click', (e: Event) => {
    e.stopPropagation(); e.preventDefault();
    box.hidden = !box.hidden; q.setAttribute('aria-expanded', String(!box.hidden));
  });
  return { name: el('div', { class: cls }, name, q), box };
}
/** 이름을 안 붙인 조작부에 줄의 이름을 붙인다. 화면을 읽어 주는 도구가 «단추» 라고만 읽지 않게. */
function label(root: HTMLElement, name: string): void {
  root.querySelectorAll<HTMLElement>('input, select, textarea, .st-sw, .st-sg, [data-st-step]').forEach((n) => {
    if (n.hasAttribute('aria-label')) return;
    n.setAttribute('aria-label', n.dataset.stStep ? name + ' ' + n.dataset.stStep : name);
  });
}

// ── 줄과 묶음 ──
export interface RowOpts { help?: Kid; sub?: Kid; /** 칸을 이름 아래 가득 펼친다(여러 줄 글 · 표). */ wide?: boolean; /** wide 일 때 이름과 같은 줄의 오른쪽 끝(상태). */ right?: Kid; part?: string }
export function row(name: Kid, opts: RowOpts | null, ...ctl: Kid[]): HTMLElement {
  const o = opts || {}, n = named('st-rn', name, o.help);
  const kids = ctl.flat(Infinity as 1).filter((k) => k != null) as Kid[];
  const r = el('div', { class: 'st-rw' + (o.wide ? ' st-wd' : ''), 'data-part': o.part },
    el('div', { class: 'st-rl' }, n.name, o.sub != null && words(o.sub) ? el('div', { class: 'st-rd' }, o.sub) : null),
    !o.wide && kids.length ? el('div', { class: 'st-rc' }, kids) : o.wide && o.right != null ? el('div', { class: 'st-rc' }, o.right) : null,
    n.box,
    o.wide && kids.length ? el('div', { class: 'st-rb' }, kids) : null) as HTMLElement;
  label(r, words(name));
  return r;
}
export interface GroupOpts { help?: Kid; note?: Kid; right?: Kid; foot?: Kid; part?: string; cls?: string }
/** 묶음: 굵은 제목 하나와 상자 하나. 줄이 하나도 없으면 아무것도 그리지 않는다. */
export function group(title: string, opts: GroupOpts | null, ...rows: Kid[]): HTMLElement | null {
  const o = opts || {}, kids = rows.flat(Infinity as 1).filter((k) => k != null) as Kid[];
  if (!kids.length && o.foot == null) return null;
  const n = title ? named('st-gt', el('h3', { text: title }), o.help) : null;
  return el('section', { class: 'st-gp' + (o.cls ? ' ' + o.cls : ''), 'data-part': o.part },
    n || o.right != null ? el('header', {}, n?.name, o.note != null ? el('span', { class: 'st-hs' }, o.note) : null, o.right != null ? el('div', { class: 'st-cr' }, o.right) : null) : null,
    n?.box, el('div', { class: 'st-bx' }, kids, o.foot != null ? el('div', { class: 'st-ft' }, o.foot) : null)) as HTMLElement;
}
export interface ItemOpts { icon?: Kid; name: Kid; sub?: Kid; /** 설명을 한 줄로 자른다. */ one?: boolean; right?: Kid; open?: () => void; cls?: string }
/** 이름이 있는 것의 한 줄. open 이 있으면 줄 전체를 눌러 연다. */
export function item(o: ItemOpts): HTMLElement {
  const name = words(o.name);
  const r = el('div', { class: 'st-rw st-li' + (o.open ? ' st-go' : '') + (o.cls ? ' ' + o.cls : '') },
    o.icon != null ? el('span', { class: 'st-ic', 'aria-hidden': 'true' }, o.icon) : null,
    el('div', { class: 'st-rl' }, el('div', { class: 'st-rn' }, o.name), o.sub != null && words(o.sub) ? el('div', { class: 'st-rd' + (o.one ? ' st-one' : '') }, o.sub) : null),
    el('div', { class: 'st-rc' }, o.right, o.open ? el('button', { class: 'st-nx', type: 'button', 'data-ctx-name': '열기', 'aria-label': name + ' 열기', onclick: (e: Event) => { e.stopPropagation(); o.open?.(); } }, ico(P.next)) : null)) as HTMLElement;
  if (o.open) r.addEventListener('click', (e) => {
    //  줄 안의 단추나 칸을 누른 것은 그 조작이다. 글자를 끌어 고르는 중에도 열지 않는다.
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea, label, .st-help') || String(getSelection() || '')) return;
    o.open?.();
  });
  label(r, name);
  return r;
}
export const none = (text = '없음'): HTMLElement => el('div', { class: 'st-rw st-em', text });
/** 화면 머리: 제목, 곁말(권한 등), 오른쪽 단추 자리. 단추는 안쪽 화면이 actions() 로 넣는다. */
export function pageHead(title: string, opts?: { help?: Kid; note?: string } | null): HTMLElement {
  const n = named('st-pt', el('h2', { text: title }), opts?.help);
  if (opts?.note) n.name.append(el('span', { class: 'st-hs', text: opts.note }));
  return el('header', { class: 'st-ph' }, el('div', { class: 'st-phr' }, n.name, el('div', { class: 'st-cr', 'data-st-actions': '' })), n.box);
}
const ACTS = new WeakMap<Element, HTMLElement>();
/**
 * 안쪽 화면의 단추를 화면 머리 오른쪽에 놓는다. 머리가 없는 자리(클래식 화면)에서는 그 칸의 맨 위에 놓는다.
 *  host 를 다 그린 뒤에 부른다. 다시 부르면 갈아 끼우고, 빈 채로 부르면 없앤다.
 */
export function actions(host: HTMLElement, ...kids: Kid[]): void {
  queueMicrotask(() => {   // 화면에 붙기 전에 그리는 칸이 있어, 붙은 뒤에 머리를 찾는다
    let box = ACTS.get(host);
    if (!box) { box = el('div', { class: 'st-act' }) as HTMLElement; ACTS.set(host, box); }
    box.replaceChildren(...(kids.flat(Infinity as 1).filter((k) => k != null) as Node[]));
    const slot = host.closest('.st-surface')?.querySelector('[data-st-actions]');
    if (slot) { if (box.parentNode !== slot) slot.append(box); } else if (box.childNodes.length) host.prepend(box);
  });
}
/** 화면을 바꿀 때 앞 화면이 놓은 단추를 치운다. */
export const clearActions = (surface: HTMLElement): void => { surface.querySelector('[data-st-actions]')?.replaceChildren(); };

/**
 * 자리를 다시 그리되 쓰던 자리를 지킨다. 같은 이름의 조작부로 초점과 글자 자리를 되돌린다.
 *  스위치를 켜면 아랫줄이 달라지는 화면에서, 다시 그릴 때마다 초점이 맨 앞으로 가지 않게 한다.
 */
export function paint(host: HTMLElement, ...kids: Kid[]): void {
  const a = document.activeElement as HTMLInputElement | null, had = !!a && a !== host && host.contains(a), name = a?.getAttribute('aria-label');
  const same = (n: Element): boolean => n.tagName === a?.tagName && n.getAttribute('aria-label') === name && n.textContent === (a?.tagName === 'BUTTON' ? a.textContent : n.textContent);
  const at = had ? [...host.querySelectorAll(a!.tagName)].filter(same).indexOf(a!) : -1;
  let sel: [number, number] | null = null;
  try { if (had && a!.selectionStart != null) sel = [a!.selectionStart, a!.selectionEnd ?? a!.selectionStart]; } catch { /* 글자 자리가 없는 칸 */ }
  host.replaceChildren(...(kids.flat(Infinity as 1).filter((k) => k != null) as Node[]));
  if (!had) return;
  const b = [...host.querySelectorAll<HTMLInputElement>(a!.tagName)].filter(same)[at];
  if (!b) return;
  b.focus({ preventScroll: true });
  try { if (sel) b.setSelectionRange(sel[0], sel[1]); } catch { /* 위와 같다 */ }
}
export const loading = (text = '불러오는 중'): HTMLElement => el('div', { class: 'st-gp st-ld', role: 'status', text });
export const failed = (e: unknown, what: string, retry?: () => void): HTMLElement =>
  notice('bad', what, e instanceof Error && e.message ? sayNode(' (' + e.message + ')') : '', retry ? [' ', button('다시 불러오기', () => retry(), 'link')] : null);
export const notice = (tone: 'warn' | 'bad' | '', ...kids: Kid[]): HTMLElement =>
  el('div', { class: 'st-nt' + (tone ? ' ' + tone : ''), role: tone ? 'alert' : null }, tone ? ico(P.warn) : null, el('div', {}, told(kids)));

// ── 값과 상태 ──
export const value = (text: Kid, cls = ''): HTMLElement => el('span', { class: 'st-tx' + (cls ? ' ' + cls : '') }, text);
export const mono = (text: string): HTMLElement => el('span', { class: 'st-mono', text });
/** 종류나 표시 하나. 색을 채우지 않는다. */
export const tag = (text: string): HTMLElement => el('span', { class: 'st-tg', text });
/** 얼마 전인지. 올리면 정확한 시각이 보인다. */
export const when = (at: string | null | undefined, empty = '없음'): HTMLElement => {
  const d = at ? new Date(at) : null, ok = !!d && !Number.isNaN(d.getTime());
  return el('span', { class: 'st-tx mut', title: ok ? d!.toLocaleString('ko-KR') : null, text: ok ? relTime(at) : empty });
};
/** 상태는 색 점과 짧은 말. 색을 채운 알약을 쓰지 않는다. */
export const status = (text: string, tone: Tone = ''): HTMLElement => el('span', { class: 'st-st' + (tone ? ' ' + tone : ''), text });

// ── 단추 ──
type Do = (b: HTMLButtonElement) => unknown;
/** 누른 동안 다시 눌리지 않고, 실패하면 까닭을 알린다. */
export function button(text: string, run: Do, kind: '' | 'primary' | 'danger' | 'link' = '', opts?: { disabled?: boolean; label?: string }): HTMLButtonElement {
  const b = el('button', { type: 'button', text, 'aria-label': opts?.label, disabled: !!opts?.disabled,
    class: kind === 'link' ? 'st-lk' : 'btn btn-sm ' + (kind === 'primary' ? 'btn-primary' : 'btn-ghost') + (kind === 'danger' ? ' st-red' : '') }) as HTMLButtonElement;
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (b.disabled) return;
    try { const r = run(b); if (r instanceof Promise) { b.disabled = true; await r; } } catch (x) { toast('저장하지 못했습니다. ' + said(x), true); } finally { b.disabled = !!opts?.disabled; }
  });
  return b;
}
export const copy = (text: string, what = '복사'): HTMLButtonElement => button(what, async (b) => {
  await navigator.clipboard.writeText(text); b.textContent = '복사함'; setTimeout(() => { b.textContent = what; }, 1400);
});
export interface MenuItem { label: string; run: () => unknown; danger?: boolean; disabled?: boolean }
/** 줄 끝의 더 보기. 목록은 화면에 고정해 띄운다(옆 창이 넘치는 것을 잘라도 가려지지 않게). */
export function menu(items: Array<MenuItem | null>, text = '', name = ''): HTMLElement | null {
  const live = items.filter((x): x is MenuItem => !!x);
  if (!live.length) return null;
  const b = el('button', { type: 'button', class: text ? 'btn btn-ghost btn-sm st-mb' : 'st-ib', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': text ? null : (name ? name + ' ' : '') + '더 보기' },
    text || sv('svg', { viewBox: '0 0 24 24', class: 'st-dots', 'aria-hidden': 'true' }, ...[5.5, 12, 18.5].map((cx) => sv('circle', { cx, cy: 12, r: 1.5 }))), text ? ico(P.down) : null) as HTMLButtonElement;
  let pop: HTMLElement | null = null;
  const shut = (back = false): void => {
    if (!pop) return;
    pop.remove(); pop = null; b.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key, true); window.removeEventListener('scroll', gone, true); window.removeEventListener('resize', gone);
    if (back) b.focus();
  };
  const gone = (): void => shut();
  const away = (e: Event): void => { if (!pop?.contains(e.target as Node) && !b.contains(e.target as Node)) shut(); };
  const key = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); shut(true); return; }
    if (e.key === 'Tab') { shut(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const l = [...(pop?.querySelectorAll<HTMLElement>('button:not(:disabled)') || [])], i = l.indexOf(document.activeElement as HTMLElement);
    l[(i + (e.key === 'ArrowDown' ? 1 : -1) + l.length) % l.length]?.focus();
  };
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (pop) { shut(); return; }
    pop = el('div', { class: 'st-pop', role: 'menu' }, ...live.map((x) => el('button', { type: 'button', role: 'menuitem', class: x.danger ? 'st-red' : null, text: x.label, disabled: !!x.disabled,
      onclick: async (ev: Event) => { ev.stopPropagation(); shut(true); try { await x.run(); } catch (err) { toast('저장하지 못했습니다. ' + said(err), true); } } }))) as HTMLElement;
    document.body.append(pop);
    const r = b.getBoundingClientRect(), h = pop.offsetHeight, w = pop.offsetWidth;
    pop.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + 'px';
    pop.style.top = (r.bottom + 4 + h > innerHeight - 8 && r.top - h - 4 > 8 ? r.top - h - 4 : r.bottom + 4) + 'px';
    b.setAttribute('aria-expanded', 'true'); (pop.querySelector('button:not(:disabled)') as HTMLElement | null)?.focus();
    document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', key, true); window.addEventListener('scroll', gone, true); window.addEventListener('resize', gone);
  });
  return b;
}

// ── 조작부 ──
export interface CtlOpts { disabled?: boolean; label?: string; width?: number; placeholder?: string }
/** 스위치. change 가 약속(Promise)을 돌려주면 끝날 때까지 잠그고, 실패하면 누르기 전으로 되돌린다. */
export function toggle(on: boolean, change: (on: boolean) => unknown, o: CtlOpts = {}): HTMLButtonElement {
  const b = el('button', { type: 'button', class: 'st-sw', role: 'switch', 'aria-checked': String(on), 'aria-label': o.label, disabled: !!o.disabled }) as HTMLButtonElement;
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const next = b.getAttribute('aria-checked') !== 'true', set = (v: boolean): void => b.setAttribute('aria-checked', String(v));
    set(next);
    try { const r = change(next); if (r instanceof Promise) { b.disabled = true; if ((await r) === false) set(!next); } } catch (x) { set(!next); toast('설정을 바꾸지 못했습니다. ' + said(x), true); } finally { b.disabled = !!o.disabled; }
  });
  return b;
}
export type Opt = readonly [string, string];
export function select(opts: readonly Opt[], cur: string, change: (v: string) => unknown, o: CtlOpts & { plain?: boolean } = {}): HTMLSelectElement {
  const s = el('select', { class: 'st-sl' + (o.plain ? ' st-plain' : ''), 'aria-label': o.label, disabled: !!o.disabled, style: o.width ? 'width:' + o.width + 'px' : null }, ...opts.map(([v, t]) => el('option', { value: v, text: t }))) as HTMLSelectElement;
  s.value = cur;
  let was = cur;
  s.addEventListener('change', async () => {
    try { const r = change(s.value); if (r instanceof Promise) { s.disabled = true; if ((await r) === false) s.value = was; } was = s.value; } catch (x) { s.value = was; toast('설정을 바꾸지 못했습니다. ' + said(x), true); } finally { s.disabled = !!o.disabled; }
  });
  return s;
}
export function segment(opts: readonly Opt[], cur: string, change: (v: string) => unknown, o: CtlOpts = {}): HTMLElement {
  const g = el('div', { class: 'st-sg', role: 'group', 'aria-label': o.label }) as HTMLElement;
  let was = cur;
  const paint = (v: string): void => g.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
  g.append(...opts.map(([v, t]) => el('button', { type: 'button', text: t, 'data-v': v, disabled: !!o.disabled, onclick: async () => {
    if (v === was) return;
    const before = was; was = v; paint(v);
    try { if ((await change(v)) === false) { was = before; paint(before); } } catch (x) { was = before; paint(before); toast('설정을 바꾸지 못했습니다. ' + said(x), true); }
  } })));
  paint(cur);
  return g;
}
export function input(cur: string, type: (v: string) => void, o: CtlOpts & { kind?: string; mono?: boolean; full?: boolean; max?: number; enter?: () => void } = {}): HTMLInputElement {
  const i = el('input', { type: o.kind || 'text', class: 'st-ip' + (o.mono ? ' st-mono' : '') + (o.full ? ' st-full' : ''), 'aria-label': o.label, placeholder: o.placeholder, disabled: !!o.disabled, maxlength: o.max, spellcheck: 'false', style: o.width ? 'width:' + o.width + 'px' : null }) as HTMLInputElement;
  i.value = cur;
  i.addEventListener('input', () => type(i.value));
  if (o.enter) i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); o.enter?.(); } });
  return i;
}
export function area(cur: string, type: (v: string) => void, o: CtlOpts & { mono?: boolean; rows?: number } = {}): HTMLTextAreaElement {
  const t = el('textarea', { class: 'st-ip st-ta' + (o.mono ? ' st-mono' : ''), rows: String(o.rows || 3), 'aria-label': o.label, placeholder: o.placeholder, disabled: !!o.disabled, spellcheck: 'false' }) as HTMLTextAreaElement;
  t.value = cur;
  t.addEventListener('input', () => type(t.value));
  return t;
}
export function check(text: Kid, on: boolean, change: (on: boolean) => void, o: CtlOpts = {}): HTMLElement {
  const i = el('input', { type: 'checkbox', disabled: !!o.disabled, 'aria-label': words(text) || o.label }) as HTMLInputElement;
  i.checked = on;
  i.addEventListener('change', () => change(i.checked));
  return el('label', { class: 'st-ck' }, i, words(text) ? el('span', {}, text) : null);
}
export const search = (placeholder: string, type: (v: string) => void, cur = ''): HTMLElement =>
  el('span', { class: 'st-find' }, ico(P.find), input(cur, type, { placeholder, label: placeholder, width: 240 }));

const step = (v: number, d: number): number => (v >= 1000 ? 60 : v >= 100 ? 10 : v > 20 || (v === 20 && d > 0) ? 5 : 1);
export interface NumOpts extends CtlOpts { unit?: string; min?: number; max?: number }
/** 숫자 칸: 빼기, 값, 단위, 더하기가 한 칸이다. 비우면 빈 글자를 준다(서버 기본값을 쓰는 칸이 있어 0 과 다르다). */
export function num(cur: number | string | null | undefined, type: (v: string) => void, o: NumOpts = {}): HTMLElement & { set: (v: string) => void } {
  const i = el('input', { type: 'text', inputmode: 'numeric', 'aria-label': o.label, placeholder: o.placeholder || '0', disabled: !!o.disabled }) as HTMLInputElement;
  const fit = (): void => { i.style.width = Math.max(1, (i.value || i.placeholder).length) + 0.5 + 'ch'; };
  const clamp = (v: number): number => Math.max(o.min ?? 0, o.max != null ? Math.min(o.max, v) : v);
  const set = (v: string): void => { i.value = v; fit(); };
  const by = (d: number): void => {
    const v = parseFloat(i.value), base = Number.isFinite(v) ? v : parseFloat(i.placeholder) || 0;
    set(String(clamp(base + d * step(base, d)))); type(i.value);
  };
  i.addEventListener('input', () => { const v = i.value.replace(/[^\d.]/g, ''); if (v !== i.value) i.value = v; fit(); type(v); });
  i.addEventListener('blur', () => { if (i.value === '') return; const v = String(clamp(parseFloat(i.value) || 0)); if (v !== i.value) { set(v); type(v); } });
  i.addEventListener('keydown', (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); by(e.key === 'ArrowUp' ? 1 : -1); } });
  const b = (d: number, p: readonly string[], t: string): HTMLElement => el('button', { type: 'button', tabindex: '-1', 'data-st-step': t, 'aria-label': o.label ? o.label + ' ' + t : null, disabled: !!o.disabled, onclick: () => by(d) }, ico(p));
  const n = el('span', { class: 'st-nm' + (o.disabled ? ' off' : '') }, b(-1, P.minus, '줄이기'), el('label', {}, i, o.unit ? el('i', { text: o.unit }) : null), b(1, P.plus, '늘리기'));
  set(cur == null ? '' : String(cur)); n.set = set;
  return n;
}
const range = (v: number, move: (v: number) => void, o: NumOpts & { step?: number }): HTMLInputElement => {
  const r = el('input', { type: 'range', class: 'st-rg', min: String(o.min ?? 0), max: String(o.max ?? 100), step: String(o.step || 1), 'aria-label': o.label, disabled: !!o.disabled }) as HTMLInputElement;
  r.value = String(v);
  r.addEventListener('input', () => move(+r.value));
  return r;
};
/** 대략 고르는 값: 슬라이더와 숫자 칸을 함께 둔다. */
export function slider(cur: number, type: (v: number) => void, o: NumOpts & { step?: number } = {}): HTMLElement {
  const lo = o.min ?? 0, hi = o.max ?? 100, fill = (v: number): void => r.style.setProperty('--v', ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 100 + '%');
  const r = range(cur, (v) => { n.set(String(v)); fill(v); type(v); }, o);
  const n = num(cur, (s) => { const v = parseFloat(s) || 0; r.value = String(v); fill(v); type(v); }, o);
  fill(cur);
  return el('span', { class: 'st-sd' }, r, n);
}
export interface Limits { warn: number; danger: number }
/** 경고와 위험, 두 기준을 한 막대에서 정한다. 검은 세로선은 지금 값이다. 0 은 «쓰지 않음» 이라 막대 끝으로 보낸다. */
export function limits(name: string, now: number | null, cur: Limits, type: (v: Limits) => void, o: { help?: Kid; disabled?: boolean } = {}): HTMLElement {
  const v = { ...cur }, bar = el('div', { class: 'st-r2t' }) as HTMLElement;
  const paint = (): void => {
    bar.style.setProperty('--a', (v.warn || v.danger || 100) + '%'); bar.style.setProperty('--b', (v.danger || 100) + '%');
    bar.classList.toggle('off', !v.warn && !v.danger); a.value = String(v.warn); b.value = String(v.danger);
  };
  const put = (k: keyof Limits, n: number, from: 'num' | 'bar'): void => { v[k] = n; paint(); if (from === 'bar') (k === 'warn' ? na : nb).set(String(n)); type({ ...v }); };
  const a = range(v.warn, (n) => put('warn', n, 'bar'), { label: name + ' 경고 기준', disabled: o.disabled });
  const b = range(v.danger, (n) => put('danger', n, 'bar'), { label: name + ' 위험 기준', disabled: o.disabled });
  const mk = (k: keyof Limits, t: string) => num(v[k], (s) => put(k, Math.min(100, parseFloat(s) || 0), 'num'), { unit: '%', max: 100, label: name + ' ' + t + ' 기준', disabled: o.disabled });
  const na = mk('warn', '경고'), nb = mk('danger', '위험'), n = named('st-rn', name, o.help);
  if (now != null) bar.style.setProperty('--n', Math.max(0, Math.min(100, now)) + '%');
  bar.append(el('i'), a, b, ...(now != null ? [el('u')] : [])); paint();
  return el('div', { class: 'st-rw st-r2' },
    el('div', { class: 'st-r2h' }, n.name, now != null ? value('지금 ' + Math.round(now) + '%', 'mut') : null,
      el('span', { class: 'st-r2n' }, el('span', {}, el('em', { text: '경고' }), na), el('span', {}, el('em', { class: 'd', text: '위험' }), nb))), n.box, bar);
}

// ── 표 ──
export interface Col<T> { name: string; num?: boolean; cell: (r: T) => Kid }
export function table<T>(cols: ReadonlyArray<Col<T>>, rows: readonly T[], o: { open?: (r: T) => void; empty?: string; name?: (r: T) => string } = {}): HTMLElement {
  const tr = (r: T): HTMLElement => {
    const n = el('tr', { class: o.open ? 'st-go' : null }, ...cols.map((c) => el('td', { class: c.num ? 'n' : null, 'data-l': c.name || null }, c.cell(r))),
      o.open ? el('td', { class: 'st-tgo' }, el('button', { class: 'st-nx', type: 'button', 'data-ctx-name': '열기', 'aria-label': (o.name?.(r) || words(cols[0].cell(r))) + ' 열기', onclick: (e: Event) => { e.stopPropagation(); o.open?.(r); } }, ico(P.next))) : null) as HTMLElement;
    if (o.open) n.addEventListener('click', (e) => { if (!(e.target as HTMLElement).closest('button, a, input, select, label') && !String(getSelection() || '')) o.open?.(r); });
    return n;
  };
  return el('div', { class: 'st-tw' }, el('table', { class: 'st-tb' },
    el('thead', {}, el('tr', {}, ...cols.map((c) => el('th', { class: c.num ? 'n' : null, scope: 'col', text: c.name })), o.open ? el('th', {}) : null)),
    el('tbody', {}, ...(rows.length ? rows.map(tr) : [el('tr', { class: 'st-em' }, el('td', { colspan: String(cols.length + (o.open ? 1 : 0)), text: o.empty || '없음' }))]))));
}
/** 긴 목록을 처음엔 몇 줄만 보이고, 누르면 나머지를 편다. */
export function clip(rows: HTMLElement[], first = 12): Kid[] {
  if (rows.length <= first + 2) return rows;
  const rest = rows.slice(first);
  const b = el('button', { type: 'button', class: 'st-rst', text: '나머지 ' + rest.length.toLocaleString('ko-KR') + '개 보기', onclick: () => b.replaceWith(...rest) }) as HTMLElement;
  return [...rows.slice(0, first), b];
}
/** 쪽 넘기기. total 이 0 이면 그리지 않는다. go 가 새 자리를 불러온다. */
export function pager(o: { from: number; size: number; total: number; sizes?: readonly number[]; go: (from: number, size: number) => void }): HTMLElement | null {
  if (!o.total) return null;
  const n = (v: number): string => v.toLocaleString('ko-KR'), end = Math.min(o.total, o.from + o.size);
  const b = (t: string, p: string, to: number, off: boolean): HTMLElement => el('button', { type: 'button', class: 'st-ib', 'aria-label': t, disabled: off, onclick: () => o.go(to, o.size) }, ico([p]));
  return el('div', { class: 'st-pg' }, value(n(o.from + 1) + '~' + n(end) + ' / ' + n(o.total), 'mut'),
    o.sizes ? select(o.sizes.map((s) => [String(s), s + '줄씩'] as const), String(o.size), (v) => o.go(0, +v), { label: '한 쪽에 보일 줄 수' }) : null,
    b('이전 쪽', 'm15 6-6 6 6 6', Math.max(0, o.from - o.size), o.from <= 0), b('다음 쪽', 'm9 6 6 6-6 6', o.from + o.size, end >= o.total));
}
export interface TabDef { key: string; label: string; render: (host: HTMLElement) => void }
/** 화면 안의 탭. 탭마다 새 자리를 주어, 늦게 온 앞 탭의 내용이 지금 탭을 덮지 않는다. */
export function tabs(list: readonly TabDef[], cur: string, change?: (key: string) => void): HTMLElement {
  const bar = el('div', { class: 'st-tabs', role: 'tablist' }) as HTMLElement, body = el('div', { class: 'st-tbd' }) as HTMLElement;
  let now = list.some((t) => t.key === cur) ? cur : list[0]?.key || '';
  const root = el('div', {}, list.length > 1 ? bar : null, body) as HTMLElement;
  const draw = (): void => {
    bar.replaceChildren(...list.map((t) => el('button', { type: 'button', role: 'tab', text: t.label, 'data-k': t.key, 'aria-selected': String(t.key === now), onclick: () => {
      if (t.key !== now) mayLeave(body, () => { now = t.key; change?.(now); draw(); (bar.querySelector('[aria-selected="true"]') as HTMLElement | null)?.focus(); });
    } })));
    const host = el('div', {}) as HTMLElement, top = root.closest<HTMLElement>('.st-surface');
    if (top) clearActions(top);
    body.replaceChildren(host); body.dispatchEvent(new CustomEvent(DIRTY, { bubbles: true }));
    list.find((t) => t.key === now)?.render(host);
  };
  draw();
  return root;
}
export function fold(title: string, note: string, body: () => Kid): HTMLElement {
  const inner = el('div', { class: 'st-fbd', hidden: true }) as HTMLElement; let drawn = false;
  const b = el('button', { type: 'button', class: 'st-fb', 'aria-expanded': 'false', onclick: () => {
    if (!drawn) { drawn = true; inner.append(...[body()].flat(Infinity as 1).filter((k) => k != null) as Node[]); }
    inner.hidden = !inner.hidden; b.setAttribute('aria-expanded', String(!inner.hidden));
  } }, el('b', { text: title }), el('span', { text: note }), ico(P.down)) as HTMLElement;
  return el('section', { class: 'st-gp' }, el('div', { class: 'st-bx' }, b, inner));
}

// ── 고친 것과 저장 줄 ──
//  고치는 자리(host)마다 draft 하나. 화면(surface)은 그 안에서 고친 것이 있는 draft 를 모아 저장 줄 하나를 띄운다.
//  host 가 화면에서 사라지면 draft 도 세지 않는다. 따로 치울 것이 없다.
export interface Draft<T> { readonly cur: T; set: (patch: Partial<T>) => void; dirty: () => boolean; save: () => Promise<boolean>; undo: () => void }
const DRAFTS = new WeakMap<Element, Draft<any>>();
const DIRTY = 'st-dirty';
export interface DraftOpts<T> {
  /** 바뀐 칸만 준다. 던지면 저장하지 못한 것이고, false 를 주면 그만둔 것이다(확인 창에서 취소). */
  save: (patch: Partial<T>, cur: T) => Promise<unknown>;
  /** 저장하면 안 되는 까닭. 있으면 저장하지 않고 알린다. */
  check?: (cur: T) => string | null;
  /** 저장했거나 취소했다. 자리를 다시 그린다. */
  redraw: () => void;
}
export function draft<T extends object>(host: HTMLElement, from: T, o: DraftOpts<T>): Draft<T> {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  let base = structuredClone(from), cur = structuredClone(from);
  const patch = (): Partial<T> => Object.fromEntries(Object.entries(cur).filter(([k, v]) => !same(v, (base as any)[k]))) as Partial<T>;
  const tell = (): void => {
    //  저장 줄을 가진 화면 밖(클래식 화면)이면 이 자리가 제 저장 줄을 세운다. 고친 것을 저장할 길이 없어지지 않게.
    if (!host.closest('[data-st-bar]') && d.dirty()) saveBar(host, host.parentElement || host);
    host.dispatchEvent(new CustomEvent(DIRTY, { bubbles: true }));
  };
  const d: Draft<T> = {
    get cur() { return cur; },
    set: (p) => { cur = { ...cur, ...p }; tell(); },
    dirty: () => Object.keys(patch()).length > 0,
    undo: () => { cur = structuredClone(base); o.redraw(); tell(); },
    save: async () => {
      const why = o.check?.(cur);
      if (why) { toast(why, true); return false; }
      try { if ((await o.save(patch(), cur)) === false) return false; } catch (e) { toast('저장하지 못했습니다. ' + said(e), true); return false; }
      base = structuredClone(cur); o.redraw(); tell();
      return true;
    },
  };
  host.dataset.stDraft = ''; DRAFTS.set(host, d);
  return d;
}
const changed = (surface: HTMLElement): Draft<any>[] =>
  [surface, ...surface.querySelectorAll('[data-st-draft]')].map((n) => DRAFTS.get(n)).filter((d): d is Draft<any> => !!d && d.dirty());
export const isDirty = (surface: HTMLElement): boolean => changed(surface).length > 0;
/** 저장 줄을 붙인다. slot 에 놓고, 고친 것이 있을 때만 보인다. */
export function saveBar(surface: HTMLElement, slot: HTMLElement): void {
  const go = async (b: HTMLButtonElement): Promise<void> => {
    b.disabled = true;
    let ok = 0; const l = changed(surface);
    for (const d of l) if (await d.save()) ok++;
    if (ok === l.length) toast('저장했습니다.');
    b.disabled = false; paint();
  };
  const bar = el('div', { class: 'st-svb', role: 'status', hidden: true }, el('span', { text: '저장하지 않은 변경' }),
    el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '취소', onclick: () => { changed(surface).forEach((d) => d.undo()); paint(); } }),
    el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '저장', onclick: (e: Event) => { void go(e.currentTarget as HTMLButtonElement); } })) as HTMLElement;
  const paint = (): void => { bar.hidden = !isDirty(surface); };
  surface.addEventListener(DIRTY, paint);
  surface.dataset.stBar = '';
  slot.append(bar); paint();
}
/** 고친 것이 있으면 버릴지 한 번 묻는다. 없으면 바로 지나간다. */
export function mayLeave(surface: HTMLElement, then: () => void): void {
  if (!isDirty(surface)) { then(); return; }
  void ask({ title: '저장하지 않고 나갈까요?', body: '고친 내용이 사라집니다.', yes: '저장하지 않고 나가기', danger: true }).then((ok) => { if (ok) then(); });
}

// ── 창 ──
export const ask = (o: { title: string; body?: Kid; yes: string; danger?: boolean }): Promise<boolean> =>
  new Promise((done) => {
    let said1 = false; const end = (v: boolean): void => { if (!said1) { said1 = true; done(v); } };
    const w = dialog({ title: o.title, kind: 'ask', body: o.body != null ? el('div', { class: 'st-akb' }, o.body) : null, closed: () => end(false),
      foot: (close) => [button('취소', () => close()), (() => { const b = button(o.yes, () => { end(true); close(); }, 'primary'); if (o.danger) b.classList.add('st-danger'); return b; })()] });
    (w.root.querySelector('.st-dft .btn') as HTMLElement | null)?.focus();
  });
export interface DialogOpts {
  title: Kid; body?: Kid; help?: Kid;
  /** small: 짧은 입력(460) · side: 자세히 보고 고치는 옆 창(680) · ask: 확인(420) · 그 밖: 가운데(600) */
  kind?: 'small' | 'side' | 'ask' | 'mid';
  tabs?: Array<{ key: string; label: string; body: () => Kid } | null>; tab?: string;
  foot?: (close: () => void) => Kid; closed?: () => void;
}
export interface Dialog { root: HTMLElement; body: HTMLElement; close: () => void; redraw: () => void }
/** 창 하나. Esc 와 바깥 누르기로 닫히고, 고친 것이 있으면 먼저 묻는다. */
export function dialog(o: DialogOpts): Dialog {
  const opener = document.activeElement as HTMLElement | null, kind = o.kind || 'mid', tabs = (o.tabs || []).filter((t): t is NonNullable<typeof t> => !!t);
  let cur = tabs.find((t) => t.key === o.tab)?.key || tabs[0]?.key || '', live = true;
  const body = el('div', { class: 'st-dbd' }) as HTMLElement, bar = el('div', { class: 'st-tabs', role: 'tablist' }) as HTMLElement, slot = el('div', { class: 'st-dsv' }) as HTMLElement;
  const n = named('st-dt', el('h3', {}, o.title), o.help);
  const box = el('div', { class: 'st-dbx', role: 'dialog', 'aria-modal': 'true', 'aria-label': words(o.title), tabindex: '-1' },
    el('div', { class: 'st-dh' }, n.name, kind === 'ask' ? null : el('button', { type: 'button', class: 'st-ib', 'aria-label': '닫기', onclick: () => leave() }, ico(P.close))), n.box,
    tabs.length > 1 ? bar : null, body, slot) as HTMLElement;
  const root = el('div', { class: 'st-back st-' + kind, 'aria-modal': 'true' }, box) as HTMLElement;
  const close = (): void => {
    if (!live) return;
    live = false; document.removeEventListener('keydown', key, true); root.remove(); o.closed?.();
    // 다른 창이나 닫힘 처리에서 이미 옮긴 초점은 그대로 둔다.
    if (document.activeElement === document.body && opener?.isConnected) opener.focus({ preventScroll: true });
  };
  const leave = (): void => mayLeave(root, close);
  const top = (): boolean => { for (let x = root.nextElementSibling; x; x = x.nextElementSibling) if (x.matches('.st-back, .st-pop, .ov-back')) return false; return true; };
  const key = (e: KeyboardEvent): void => {
    if (!top()) return;
    if (e.key === 'Escape' && !e.isComposing) { e.stopPropagation(); e.preventDefault(); leave(); return; }
    if (e.key !== 'Tab') return;
    const l = [...box.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea')].filter((x) => !(x as HTMLButtonElement).disabled && x.tabIndex >= 0 && x.getClientRects().length);
    const a = document.activeElement, first = l[0], last = l[l.length - 1];
    if (!first) return;
    if (!box.contains(a) || (e.shiftKey ? a === first || a === box : a === last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
  };
  const put = (k: Kid): void => { body.replaceChildren(...([k].flat(Infinity as 1).filter((x) => x != null) as Node[])); };
  const redraw = (): void => {
    bar.replaceChildren(...tabs.map((t) => el('button', { type: 'button', role: 'tab', text: t.label, 'aria-selected': String(t.key === cur), onclick: () => { if (t.key !== cur) mayLeave(root, () => { cur = t.key; redraw(); body.scrollTop = 0; }); } })));
    put(tabs.length ? tabs.find((t) => t.key === cur)?.body() : o.body);
  };
  if (o.foot) box.append(el('div', { class: 'st-dft' }, o.foot(close)));
  saveBar(root, slot);
  root.addEventListener('pointerdown', (e) => { if (e.target === root) leave(); });
  document.addEventListener('keydown', key, true);
  redraw(); document.body.append(root); box.focus();
  return { root, body, close, redraw };
}
/** 되돌릴 수 없는 일 앞에서 쓴다. 이름을 적어야 하는 종전 확인 창(confirmDialog)도 여기로 다시 내보낸다. */
export { confirmDialog };
