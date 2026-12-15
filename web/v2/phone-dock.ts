import { el, sv } from '../core.js';
import { icon } from './icons.js';
import { MOBILE_HOME_PATH } from '../lib/icon-paths.js';

export type DockPage = 'home' | 'sessions' | 'projects' | 'sources' | 'wiki';

const pages: ReadonlyArray<{ key: DockPage; label: string }> = [
  { key: 'home', label: '홈' }, { key: 'sessions', label: '세션' }, { key: 'projects', label: '프로젝트' },
  { key: 'sources', label: '자료' }, { key: 'wiki', label: '위키' },
];

function glyph(page: DockPage): SVGElement {
  if (page === 'sessions') return icon('sess', 'v2-phone-dock-icon');
  if (page === 'projects') return icon('proj', 'v2-phone-dock-icon');
  if (page === 'sources') return icon('src', 'v2-phone-dock-icon');
  if (page === 'wiki') return icon('wiki', 'v2-phone-dock-icon');
  return sv('svg', { class: 'v2-phone-dock-icon filled', viewBox: '0 0 24 24', 'aria-hidden': 'true' },
    sv('path', { d: MOBILE_HOME_PATH }));
}

type NativeDockMessage = { visible: boolean; page: string | null; theme: string };

function bridgeNativeDock(dock: HTMLElement, buttons: HTMLButtonElement[], run: (page: DockPage) => void): void {
  const native = (window as Window & {
    webkit?: { messageHandlers?: { livelyPhoneDock?: { postMessage(message: NativeDockMessage): void } } };
  }).webkit?.messageHandlers?.livelyPhoneDock;
  if (!native) return;

  const phone = matchMedia('(max-width: 640px)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  let sent = '', pending = false, active = false, suspended = false;
  function send(visible: boolean): void {
    const theme = document.documentElement.dataset.theme || (dark.matches ? 'dark' : 'light');
    const page = dock.querySelector<HTMLElement>('[aria-current="page"]')?.dataset.page ?? null;
    const message = { visible, page, theme };
    const next = JSON.stringify(message);
    if (sent === next) return;
    native!.postMessage(message);
    sent = next;
    active = visible;
    dock.classList.toggle('is-native', visible);
    if (visible) dock.setAttribute('aria-hidden', 'true');
    else dock.removeAttribute('aria-hidden');
    buttons.forEach((button) => { button.tabIndex = visible ? -1 : 0; });
  }
  function update(): void {
    pending = false;
    if (suspended) return;
    const { top, width, height } = dock.getBoundingClientRect();
    // Test the web layer even while it is transparent. A search dialog, sheet,
    // keyboard, or any other overlay must stay above the system dock.
    const visible = phone.matches && width > 0 && height > 0 && buttons.every((button) => {
      const { left: x, width: w } = button.getBoundingClientRect();
      const target = document.elementFromPoint(x + w / 2, top + height / 2);
      return !!target && dock.contains(target);
    });
    send(visible);
  }
  const schedule = (): void => {
    if (pending || suspended) return;
    pending = true;
    queueMicrotask(update);
  };
  new MutationObserver(schedule).observe(document.documentElement, {
    subtree: true, childList: true,
    attributes: true, attributeFilter: ['aria-current', 'class', 'data-theme', 'hidden', 'open'],
  });
  window.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  window.addEventListener('focusin', schedule);
  window.addEventListener('focusout', schedule);
  window.addEventListener('pageshow', () => { suspended = false; schedule(); });
  window.addEventListener('pagehide', () => {
    suspended = true;
    send(false);
  });
  dark.addEventListener('change', schedule);
  phone.addEventListener('change', schedule);
  window.addEventListener('lively:native-dock-select', (event) => {
    const key = (event as CustomEvent<unknown>).detail;
    const page = pages.find((item) => item.key === key);
    if (active && page) run(page.key);
  });
  schedule();
}

export function phoneDock(run: (page: DockPage) => void): {
  el: HTMLElement; sync(page: DockPage | null): void;
} {
  const buttons = pages.map(({ key, label }) => el('button', { type: 'button', class: 'v2-phone-dock-tab', 'data-page': key },
    el('span', { class: 'v2-phone-dock-glyph' }, glyph(key)),
    el('span', { text: label })) as HTMLButtonElement);
  const track = el('div', { class: 'v2-phone-dock-track' }, ...buttons);
  const lens = el('div', { class: 'v2-phone-dock-lens', 'aria-hidden': 'true' });
  const dock = el('nav', { class: 'v2-phone-dock', 'aria-label': '주 메뉴' }, lens, track);
  bridgeNativeDock(dock, buttons, run);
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
