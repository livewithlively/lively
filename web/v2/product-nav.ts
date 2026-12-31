// 제품 하나 안의 문서는 원래 주소로 연다. 이 창에서 보던 문서·담당·프로젝트만 기억한다.
import { el, state } from '../core.js';
import { productLocation, productOn, scopedTrash, type ProductMark, type ProductSection } from '../lib/product-routes.js';
import { syncProjectNavigation } from '../lib/project-navigation.js';
import { openAppProperties } from './app-properties.js';
import { sectionShown } from './apps.js';
import { icon } from './icons.js';

const visits = new WeakMap<HTMLElement, Map<string, string>>();
const menuState = new WeakMap<HTMLElement, string>();
let marks = new Map<string, ProductMark>();
/** 보기에 붙일 표시를 바꾼다. 다시 그리기는 부른 쪽이 한다. */
export function setProductMarks(list: readonly ProductMark[]): void { marks = new Map(list.map(m => [m.href, m])); }
const markEl = (m: ProductMark): HTMLElement => m.n
  ? el('b', { class: 'ctx-tray-n num', text: m.n > 999 ? '999+' : String(m.n) })
  : el('span', { class: 'ctx-vtab-dot is-' + m.level, role: 'img', title: m.title, 'aria-label': m.title });

export function showProductNavigation(pane: HTMLElement, route: string): void {
  const parent = pane.parentElement;
  if (!parent) return;
  const prev = parent.querySelector<HTMLElement>(':scope > .v2-product-nav');
  const pos = productLocation(route);
  if (!pos) { prev?.remove(); return; }
  const { view, section } = pos;
  const sections = view.sections.filter(sectionShown);
  if (!sections.length) { prev?.remove(); return; }
  const trash = scopedTrash(view.key);
  if (trash && productOn(state.me, 'trash')) sections.push(trash);

  let back = visits.get(pane);
  if (!back) { back = new Map(); visits.set(pane, back); }
  // 새 작업 시작, 생성·편집 창을 다시 여는 주소는 복귀할 화면으로 보관하지 않는다.
  if (!/[?&](?:new|edit|copy|close|run|prompt|start|auto)=/.test(route) &&
      !/^#\/(?:k-edit(?:\/|$)|knowledge\/new|app\/(?:company-brain|projects|agent-record)(?:\?|$))/.test(route)) {
    back.set(section.href, route);
    if (section.group) back.set('group:' + section.group, section.href);
    if (view.id === 'projects') syncProjectNavigation(back, view, route);
    if (/^#\/context\/(records|recall)(?:\?|$)/.test(route)) {
      const session = new URLSearchParams(route.split('?')[1]).get('session_id');
      const other = section.href === '#/context/recall' ? '#/context/records' : '#/context/recall';
      back.set(other, other + (session ? '?session_id=' + encodeURIComponent(session) : ''));
    }
  }
  //  다른 메뉴는 보던 자리로 돌아간다. 켜진 메뉴를 다시 누르면 그 메뉴의 첫 화면으로 간다(문서에서 목록으로, 증류 업무 하나에서 목록으로).
  const bare = (r: string): string => r.split('?')[0].replace(/^#\/app\//, '#/');
  const address = (s: ProductSection): string =>
    s.href === section.href && bare(route) !== bare(s.href) ? s.href : back!.get(s.href) || s.href;
  const together = (name?: string): ProductSection[] => name ? sections.filter(s => s.group === name) : [];
  // 한 묶음은 메뉴 한 칸이다. 다른 화면에서 돌아오면 그 묶음에서 마지막으로 본 화면을 연다.
  const links = sections.flatMap(s => {
    const members = together(s.group);
    if (members.length < 2) return [{ title: s.title, active: s.href === section.href, href: address(s) }];
    if (members[0] !== s) return [];
    const last = members.find(m => m.href === back!.get('group:' + s.group)) || s;
    return [{ title: s.group!, active: members.some(m => m.href === section.href), href: address(last) }];
  });
  // 앱 이름이 맨 앞에 선다. 첫 메뉴의 이름이 앱 이름과 같으면 그 칸이 이름을 겸한다.
  if (links[0].title !== view.title) links.unshift({ title: view.title, active: false, href: sections[0].href });
  const views = together(section.group);
  const choices = views.length < 2 ? [] : views.map(s => ({ title: s.view || s.title, active: s.href === section.href, href: address(s), mark: marks.get(s.href) }));
  const key = JSON.stringify([view.id, links, choices]);
  if (prev && menuState.get(prev) === key) return;
  const list: HTMLElement = el('div', { class: 'v2-product-links' },
    links.map((s, i) => el('a', { class: i ? '' : 'v2-product-name', href: s.href, text: s.title, ...(s.active ? { 'aria-current': 'page' } : {}) })));
  const nav = el('nav', { class: 'v2-product-nav', 'aria-label': view.title, 'data-product': view.id },
    list,
    choices.length ? el('div', { class: 'v2-product-views', role: 'group', 'aria-label': section.group + ' 보기' },
      choices.map(c => el('a', { href: c.href, ...(c.active ? { class: 'on', 'aria-current': 'page' } : {}) }, c.title, c.mark ? markEl(c.mark) : null))) : null,
    el('button', { class: 'btn-text', type: 'button', title: '앱 속성', 'aria-label': view.title + ' 앱 속성',
      onclick: () => openAppProperties(Array.isArray(state.me?.product_apps)
        ? { kind: 'installed', id: view.id } : { kind: 'screen', id: view.key }) }, icon('info')));
  menuState.set(nav, key);
  const oldFocus = !!prev?.contains(document.activeElement);
  const onView = !!document.activeElement?.closest('.v2-product-views');
  if (prev) prev.replaceWith(nav);
  else parent.prepend(nav);
  const active = list.querySelector<HTMLElement>('[aria-current="page"]');
  if (active && list.scrollWidth > list.clientWidth) {
    list.scrollLeft = Math.max(0, active.offsetLeft + (active.offsetWidth - list.clientWidth) / 2);
  }
  if (oldFocus) ((onView && nav.querySelector('.v2-product-views .on') as HTMLElement | null) || active)?.focus({ preventScroll: true });
}
