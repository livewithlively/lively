// 제품 하나 안의 문서는 원래 주소로 연다. 이 창에서 보던 문서·담당·프로젝트만 기억한다.
import { el, state } from '../core.js';
import { productLocation, productOn, scopedTrash } from '../lib/product-routes.js';
import { syncProjectNavigation } from '../lib/project-navigation.js';
import { openAppProperties } from './app-properties.js';
import { sectionShown } from './apps.js';
import { icon } from './icons.js';

const visits = new WeakMap<HTMLElement, Map<string, string>>();
const menuState = new WeakMap<HTMLElement, string>();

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
    if (view.id === 'projects') syncProjectNavigation(back, view, route);
    if (/^#\/context\/(records|recall)(?:\?|$)/.test(route)) {
      const session = new URLSearchParams(route.split('?')[1]).get('session_id');
      const other = section.href === '#/context/recall' ? '#/context/records' : '#/context/recall';
      back.set(other, other + (session ? '?session_id=' + encodeURIComponent(session) : ''));
    }
  }
  const links = sections.map(s => ({
    title: s.title,
    active: s.href === section.href,
    href: back!.get(s.href) || s.href,
  }));
  const key = JSON.stringify([view.id, links]);
  if (prev && menuState.get(prev) === key) return;
  const list: HTMLElement = el('div', { class: 'v2-product-links' },
    links.map(s => el('a', { href: s.href, text: s.title, ...(s.active ? { 'aria-current': 'page' } : {}) })));
  const nav = el('nav', { class: 'v2-product-nav', 'aria-label': view.title, 'data-product': view.id },
    view.id === 'company-brain' ? el('strong', { text: view.title }) : null, list,
    el('button', { class: 'btn-text', type: 'button', title: '앱 속성', 'aria-label': view.title + ' 앱 속성',
      onclick: () => openAppProperties(Array.isArray(state.me?.product_apps)
        ? { kind: 'installed', id: view.id } : { kind: 'screen', id: view.key }) }, icon('info')));
  menuState.set(nav, key);
  const oldFocus = !!prev?.contains(document.activeElement);
  if (prev) prev.replaceWith(nav);
  else parent.prepend(nav);
  const active = list.querySelector<HTMLElement>('[aria-current="page"]');
  if (active && list.scrollWidth > list.clientWidth) {
    list.scrollLeft = Math.max(0, active.offsetLeft + (active.offsetWidth - list.clientWidth) / 2);
  }
  if (oldFocus) active?.focus({ preventScroll: true });
}
