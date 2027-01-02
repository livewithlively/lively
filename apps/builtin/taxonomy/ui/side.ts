// 분류체계 앱의 사이드바(#4233). 위키 사이드바 3판과 같은 부품(고정 두 줄 · 이름표 · 묶음 카드)이고, 틀과 높이에 맞춘 줄 나누기는 셸이 한다.
//  고정 두 줄 = 「전체 지도 N」(쓰는 중인 분류 수) · 「손볼 것 N」(정의 없음 · 빈 분류 · 제안 대기인 분류 수).
//  묶음 카드의 줄 = 빈 분류가 아닌 분류(지식 많은 순, 수는 지식 수). 빈 분류는 「N개 더 · 빈 분류 M」 줄 안으로 접힌다.
//  재료는 app.ts 가 쥔다(화면과 같은 캐시). 팀 · 담당 개념은 없다(#4233 에서 걷었다).
import type { AppSide } from '../../../../web/app-ui.js';
import { hasScope } from '@lively/shell';
import { el, icon, sv } from '@lively/ui';
import { loadTaxonomy, onSide, openForm, openGroupManager, reloadTaxonomy, taxonomyData } from './app.js';
import { catId, fixList, groupKeyOf, isArchived, isEmptyCat, knowledgeOf } from './map.js';

const taxClosed = new Set<string>();
const taxMore = new Set<string>();
/** 지금 보는 것. 주소에서 읽는다(`#/taxonomy` · `?view=fix` · `/<id>`). */
function taxActive(): { view: 'map' | 'fix' | 'cat' | ''; id: number } {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, q] = h.split('?');
  const segs = path.split('/').filter(Boolean);
  if (segs[0] !== 'taxonomy') return { view: '', id: 0 };   // 목록만 남은 다른 화면 — 켜질 줄이 없다
  if (segs[1]) return { view: 'cat', id: Number(decodeURIComponent(segs[1])) || 0 };
  return { view: /(^|&)view=fix(&|$)/.test(q || '') ? 'fix' : 'map', id: 0 };
}
export function taxonomySide(redraw: () => void): AppSide {
  onSide(redraw);
  loadTaxonomy(redraw);
  const d = taxonomyData();
  const at = taxActive();
  const edit = hasScope('context');
  const fmtN = (n: number): string => Number(n).toLocaleString('en-US');
  const active = d ? d.cats.filter((c) => !isArchived(c)) : [];
  const fixN = d ? fixList(d.cats, d.counts).length : null;

  //  묶음(sort 순) + 모르는 묶음 · 묶음 없음은 맨 끝 한 카드(그런 분류가 있을 때만). 전체 지도(planTaxMap)와 같은 규칙.
  const groups = d ? [...d.groups].sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0)) : [];
  const known = new Set(groups.map((g) => g.key));
  const cards = groups.map((g) => ({ key: g.key, name: g.name, hint: String(g.hint || '') }));
  if (active.some((c) => !known.has(groupKeyOf(c)))) cards.push({ key: '', name: '묶음 없음', hint: '' });
  const rank = (a: { name: string }, b: { name: string }, ka: number, kb: number): number => kb - ka || a.name.localeCompare(b.name, 'ko');
  const parts = cards.map((g) => {
    const inG = active.filter((c) => (g.key ? groupKeyOf(c) === g.key : !known.has(groupKeyOf(c))));
    const rows = inG.filter((c) => !isEmptyCat(c, d!.counts)).sort((a, b) => rank(a, b, knowledgeOf(a), knowledgeOf(b)));
    const empties = inG.filter((c) => isEmptyCat(c, d!.counts)).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const full = taxMore.has(g.key) || empties.some((c) => catId(c) === at.id);
    const idx = rows.findIndex((c) => catId(c) === at.id);
    const open = !taxClosed.has(g.key) || rows.some((c) => catId(c) === at.id) || empties.some((c) => catId(c) === at.id);
    return { g, rows, empties, full, open, forced: idx >= 0 ? idx + 1 : 0, sum: inG.reduce((a, c) => a + knowledgeOf(c), 0) };
  });
  const order = parts.filter((x) => x.open && !x.full).map((x) => x.g.key);
  const sizes = Object.fromEntries(parts.map((x) => [x.g.key, x.rows.length]));
  const forced = Object.fromEntries(parts.filter((x) => x.forced).map((x) => [x.g.key, x.forced]));

  const catRow = (c: (typeof active)[number]): HTMLElement => {
    const on = at.view === 'cat' && at.id === catId(c);
    const n = knowledgeOf(c);
    return el('a', { class: 'v2-wcat v2-ptl v2-kcat' + (on ? ' on' : '') + (n ? '' : ' zero'), href: '#/taxonomy/' + encodeURIComponent(String(catId(c))),
      title: c.name, ...(on ? { 'aria-current': 'true' } : {}) },
      icon('list', 'v2-ptl-ic'), el('span', { class: 'n', text: c.name }), el('span', { class: 'v2-cnt', text: fmtN(n) }));
  };
  const moreRow = (x: (typeof parts)[number], hidden: number): HTMLElement | null => {
    const e = x.empties.length;
    if (!x.full && hidden <= 0 && !e) return null;
    const label = x.full ? '접기' : hidden > 0 ? `${hidden}개 더${e ? ` · 빈 분류 ${e}` : ''}` : `빈 분류 ${e}`;
    return el('button', { class: 'v2-pg-past' + (x.full ? ' open' : ''), type: 'button', 'aria-expanded': String(x.full),
      title: x.full ? '이 묶음 접기' : '이 묶음의 분류 전부 보기',
      onclick: (ev: Event) => { ev.preventDefault(); if (taxMore.has(x.g.key)) taxMore.delete(x.g.key); else taxMore.add(x.g.key); redraw(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', glyph: '\u203a' }), el('span', { class: 'n', text: label })) as HTMLElement;
  };
  const card = (x: (typeof parts)[number], n: number): HTMLElement => {
    const shown = x.full ? [...x.rows, ...x.empties] : x.rows.slice(0, n);
    const kids: HTMLElement[] = shown.map(catRow);
    const more = moreRow(x, x.full ? 0 : x.rows.length - shown.length);
    if (more) kids.push(more);
    if (!x.rows.length && !x.empties.length) kids.push(el('p', { class: 'v2-ksp-empty', text: '아직 이 묶음에 든 분류가 없습니다.' }));
    return el('section', { class: 'v2-ksp' + (x.open ? ' open' : ''), 'aria-label': x.g.name, 'data-grp': x.g.key },
      el('div', { class: 'v2-ksp-h' },
        el('button', { class: 'v2-ksp-t', type: 'button', 'aria-expanded': String(x.open), title: x.g.hint || x.g.name,
          onclick: () => { if (taxClosed.has(x.g.key)) taxClosed.delete(x.g.key); else taxClosed.add(x.g.key); redraw(); } },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', glyph: '\u203a' }), icon('layers', 'v2-ksp-ic'), el('span', { class: 'n', text: x.g.name })),
        el('span', { class: 'v2-cnt', text: fmtN(x.sum) })),
      x.open ? el('div', { class: 'v2-ksp-b' }, ...kids) : null);
  };
  const build = (alloc: Record<string, number>): HTMLElement[] => {
    if (!d) return [el('p', { class: 'v2-empty', text: '불러오는 중…' })];
    if (!d.cats.length) return [el('p', { class: 'v2-empty', text: '아직 분류가 없습니다.' })];
    return [
      el('div', { class: 'v2-app-group v2-kgroup', role: 'presentation' },
        el('span', { class: 'n', text: '묶음' }),
        edit ? el('button', { class: 'v2-kedit', type: 'button', title: '묶음 이름 · 순서 · 새 묶음 · 지우기', onclick: () => openGroupManager(reloadTaxonomy) },
          icon('pen', 'v2-kedit-ic'), el('span', { text: '정리' })) : null),
      ...parts.map((x) => card(x, alloc[x.g.key] ?? x.rows.length)),
    ];
  };
  const fixRow = (href: string, ic: string, label: string, n: number | null, on: boolean, tip: string): HTMLElement =>
    el('a', { class: 'v2-wcat v2-ptl v2-kview' + (on ? ' on' : ''), href, title: tip, ...(on ? { 'aria-current': 'true' } : {}) },
      icon(ic, 'v2-ptl-ic'), el('span', { class: 'n', text: label }), n != null ? el('span', { class: 'v2-cnt', text: fmtN(n) }) : null);
  return {
    count: d ? active.length : null, label: '묶음', order, sizes, forced, build,
    acts: [edit ? el('button', { class: 'v2-app-new', type: 'button', 'aria-label': '새 분류', title: '새 분류를 만듭니다',
      onclick: () => void openForm(null, reloadTaxonomy) },
      sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: 'M12 5v14M5 12h14' }))) : null],
    top: [el('nav', { class: 'v2-kviews', 'aria-label': '분류 모아 보기' },
      fixRow('#/taxonomy', 'chart', '전체 지도', d ? active.length : null, at.view === 'map', '전체 지도: 묶음마다 분류와 지식 수 · 프로젝트 수'),
      fixRow('#/taxonomy?view=fix', 'alert', '손볼 것', fixN, at.view === 'fix', '고칠 분류: 정의 없음 · 빈 분류 · 제안 대기'))],
  };
}
