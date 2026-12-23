import { el, sv } from '../core.js';
import { icon } from './icons.js';
import { MOBILE_HOME_PATH } from '../lib/icon-paths.js';

export type DockPage = 'home' | 'sessions' | 'projects' | 'sources' | 'search';

const pages: ReadonlyArray<{ key: DockPage; label: string }> = [
  { key: 'home', label: '홈' }, { key: 'sessions', label: '세션' }, { key: 'projects', label: '프로젝트' },
  { key: 'sources', label: '자료' }, { key: 'search', label: '검색' },
];

function glyph(page: DockPage): SVGElement {
  if (page === 'sessions') return icon('sess', 'v2-phone-dock-icon');
  if (page === 'projects') return icon('proj', 'v2-phone-dock-icon');
  if (page === 'sources') return icon('src', 'v2-phone-dock-icon');
  if (page === 'search') return icon('search', 'v2-phone-dock-icon');
  return sv('svg', { class: 'v2-phone-dock-icon filled', viewBox: '0 0 24 24', 'aria-hidden': 'true' },
    sv('path', { d: MOBILE_HOME_PATH }));
}

// Native v1 chrome is wired by mobile.ts. Explicitly retire the old wiki dock.
const oldNativeDock = (window as Window & { webkit?: { messageHandlers?: { livelyPhoneDock?: { postMessage(message: unknown): void } } } }).webkit?.messageHandlers?.livelyPhoneDock;
oldNativeDock?.postMessage({ visible: false, page: null, theme: document.documentElement.dataset.theme || 'light' });

export function phoneDock(run: (page: DockPage) => void): {
  el: HTMLElement; sync(page: DockPage | null): void;
} {
  const buttons = pages.map(({ key, label }) => el('button', { type: 'button', class: 'v2-phone-dock-tab', 'data-page': key },
    el('span', { class: 'v2-phone-dock-glyph' }, glyph(key)),
    el('span', { text: label })) as HTMLButtonElement);
  const track = el('div', { class: 'v2-phone-dock-track' }, ...buttons);
  const lens = el('div', { class: 'v2-phone-dock-lens', 'aria-hidden': 'true' });
  const dock = el('nav', { class: 'v2-phone-dock', 'aria-label': '주 메뉴' }, lens, track);

  const reduced = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce)');
  let selected: DockPage = 'home';
  let position = 0, frame = 0, suppressClick = false;
  let pointer: { id: number; x: number; y: number; drag: boolean } | null = null;

  const width = (): number => buttons[0].offsetWidth;
  const offset = (i: number): number => buttons[i].offsetLeft;
  const index = (page: DockPage): number => pages.findIndex((item) => item.key === page);
  const place = (x: number): void => {
    position = Math.min(offset(buttons.length - 1), Math.max(0, x));
    lens.style.width = width() + 'px';
    lens.style.transform = `translateX(${position}px)`;
  };
  const move = (page: DockPage, animate: boolean): void => {
    cancelAnimationFrame(frame);
    const i = index(page), target = offset(i), start = position;
    if (!animate || reduced.matches || !width() || Math.abs(start - target) < 1) { place(target); return; }
    const begun = performance.now();
    const tick = (now: number): void => {
      const t = Math.min(1, (now - begun) / 310);
      const progress = 1 - (1 - t) ** 3;
      place(start + (target - start) * progress);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  };
  const activate = (page: DockPage): void => {
    move(page, true);
    run(page);
  };
  buttons.forEach((b, i) => b.addEventListener('click', (e) => {
    if (suppressClick && e.detail) return;
    activate(pages[i].key);
  }));
  track.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    suppressClick = false;
    pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, drag: false };
  });
  track.addEventListener('pointermove', (e) => {
    if (!pointer || pointer.id !== e.pointerId) return;
    const dx = Math.abs(e.clientX - pointer.x), dy = Math.abs(e.clientY - pointer.y);
    if (!pointer.drag) {
      if (dy > 8 && dy > dx) { pointer = null; return; }
      if (dx < 7) return;
      pointer.drag = true;
      cancelAnimationFrame(frame);
      try { track.setPointerCapture(e.pointerId); } catch { /* Pointer may have ended. */ }
      lens.classList.add('dragging');
    }
    if (reduced.matches) return;
    const x = e.clientX - track.getBoundingClientRect().left - width() / 2;
    const i = Math.min(buttons.length - 1, Math.max(0, Math.round(x / Math.max(1, offset(1)))));
    buttons.forEach((button, n) => button.toggleAttribute('data-dock-tint', i === n));
    place(x);
  });
  const release = (e: PointerEvent, cancelled: boolean): void => {
    if (!pointer || pointer.id !== e.pointerId) return;
    const dragging = pointer.drag;
    pointer = null;
    lens.classList.remove('dragging');
    if (!dragging) return;
    buttons.forEach((button) => button.removeAttribute('data-dock-tint'));
    suppressClick = true;
    const bounds = track.getBoundingClientRect();
    if (cancelled || e.clientY < bounds.top - 28 || e.clientY > bounds.bottom + 28) { move(selected, true); return; }
    const x = e.clientX - bounds.left - width() / 2;
    const i = Math.min(buttons.length - 1, Math.max(0, Math.round(x / Math.max(1, offset(1)))));
    activate(pages[i].key);
  };
  track.addEventListener('pointerup', (e) => release(e, false));
  track.addEventListener('pointercancel', (e) => release(e, true));
  new ResizeObserver(() => { if (width() && !pointer) { cancelAnimationFrame(frame); place(offset(index(selected))); } }).observe(track);
  return {
    el: dock,
    sync(page) {
      buttons.forEach((button, i) => {
        if (pages[i].key === page) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      });
      lens.classList.toggle('is-idle', page === null);
      if (!page) return;
      const changed = selected !== page;
      selected = page;
      if (changed || !lens.style.width) move(page, changed);
    },
  };
}
