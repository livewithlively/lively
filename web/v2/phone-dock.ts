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

/** Encode the capsule's inward magnification and steep rim in red and green. */
function lensField(): string {
  const canvas = document.createElement('canvas');
  canvas.width = 120; canvas.height = 84;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const { width, height } = canvas, radius = height / 2, flat = width / 2 - radius;
  const image = ctx.createImageData(width, height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const px = x + .5 - width / 2, py = y + .5 - radius;
    const dx = px - Math.min(flat, Math.max(-flat, px));
    const length = Math.hypot(dx, py);
    const bezel = Math.min(1, Math.max(0, (length / radius - .48) / .52));
    const bend = .38 * bezel ** 3.1 / Math.max(1, length);
    const zoom = .12 * (1 - bezel) ** 2;
    const index = (y * width + x) * 4;
    image.data[index] = 127.5 - 255 * (bend * dx + zoom * px / (width / 2));
    image.data[index + 1] = 127.5 - 255 * (bend * py + zoom * py / radius);
    image.data[index + 2] = 128; image.data[index + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

const lensId = 'v2-phone-dock-refraction';
function opticsDefs(): SVGElement {
  const channels = ['red', 'green', 'blue'];
  const maps = [.28, .21, .15].flatMap((scale, i) => {
    const name = channels[i];
    const matrix = channels.flatMap((_, row) => channels.map((_, col) => row === i && col === i ? 1 : 0).concat(0, 0)).concat(0, 0, 0, 1, 0);
    return [
      sv('feDisplacementMap', { in: 'SourceGraphic', in2: 'field', scale, xChannelSelector: 'R', yChannelSelector: 'G', result: name + 'Bend' }),
      sv('feColorMatrix', { in: name + 'Bend', values: matrix.join(' '), result: name }),
    ];
  });
  return sv('svg', { class: 'v2-phone-dock-defs', width: 0, height: 0, 'aria-hidden': 'true' },
    sv('defs', {}, sv('filter', { id: lensId, x: '-24%', y: '-24%', width: '148%', height: '148%', primitiveUnits: 'objectBoundingBox', 'color-interpolation-filters': 'sRGB' },
      sv('feImage', { href: lensField(), x: 0, y: 0, width: 1, height: 1, preserveAspectRatio: 'none', result: 'field' }),
      ...maps, sv('feBlend', { in: 'red', in2: 'green', mode: 'screen', result: 'warm' }),
      sv('feBlend', { in: 'warm', in2: 'blue', mode: 'screen' }))));
}

/**
 * The filtered surface shows an aligned copy of the tab strip. WebKit does not
 * run SVG filters as backdrop-filter, but it can filter ordinary HTML content.
 */
export function phoneDock(run: (page: DockPage) => void): {
  el: HTMLElement; sync(page: DockPage | null): void;
} {
  const buttons = pages.map(({ key, label }) => el('button', { type: 'button', class: 'v2-phone-dock-tab', 'data-page': key },
    el('span', { class: 'v2-phone-dock-glyph' }, glyph(key)),
    el('span', { text: label })) as HTMLButtonElement);
  const track = el('div', { class: 'v2-phone-dock-track' }, ...buttons);
  const optics = el('div', { class: 'v2-phone-dock-optics', 'aria-hidden': 'true', inert: true });
  const lens = el('div', { class: 'v2-phone-dock-lens', 'aria-hidden': 'true' }, optics);
  const dock = el('nav', { class: 'v2-phone-dock', 'aria-label': '주 메뉴' }, track, lens);
  const reduced = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce)');
  let selected: DockPage = 'home', rendered = false;
  let position = 0, frame = 0, suppressClick = false, copy: HTMLElement | null = null;
  let pointer: { id: number; x: number; y: number; drag: boolean } | null = null;

  const width = (): number => buttons[0].offsetWidth;
  const offset = (i: number): number => buttons[i].offsetLeft;
  const index = (page: DockPage): number => pages.findIndex((item) => item.key === page);
  const place = (x: number, opacity: number): void => {
    position = Math.min(offset(buttons.length - 1), Math.max(0, x));
    lens.style.width = width() + 'px';
    lens.style.transform = `translateX(${position}px)`;
    optics.style.opacity = String(opacity);
    if (copy) copy.style.transform = `translateX(${-position}px)`;
  };
  const sample = (tint: number): void => {
    if (reduced.matches) return;
    if (!rendered) {
      dock.append(opticsDefs());
      optics.style.filter = `url(#${lensId})`;
      rendered = true;
    }
    copy = track.cloneNode(true) as HTMLElement;
    copy.style.width = track.offsetWidth + 'px';
    copy.children[tint]?.setAttribute('data-dock-tint', '');
    optics.replaceChildren(copy);
  };
  const move = (page: DockPage, animate: boolean): void => {
    cancelAnimationFrame(frame);
    const i = index(page), target = offset(i), start = position;
    if (!animate || reduced.matches || !width() || Math.abs(start - target) < 1) { place(target, 0); return; }
    sample(i);
    const begun = performance.now();
    const tick = (now: number): void => {
      const t = Math.min(1, (now - begun) / 400);
      const progress = 1 - (1 - t) ** 3;
      place(start + (target - start) * progress, Math.min(1, (1 - t) * 1.8));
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
      sample(index(selected));
    }
    if (reduced.matches) return;
    const x = e.clientX - track.getBoundingClientRect().left - width() / 2;
    const i = Math.min(buttons.length - 1, Math.max(0, Math.round(x / Math.max(1, offset(1)))));
    if (copy) Array.from(copy.children).forEach((node, n) => node.toggleAttribute('data-dock-tint', i === n));
    place(x, 1);
  });
  const release = (e: PointerEvent, cancelled: boolean): void => {
    if (!pointer || pointer.id !== e.pointerId) return;
    const dragging = pointer.drag;
    pointer = null;
    lens.classList.remove('dragging');
    if (!dragging) return;
    suppressClick = true;
    const bounds = track.getBoundingClientRect();
    if (cancelled || e.clientY < bounds.top - 28 || e.clientY > bounds.bottom + 28) { move(selected, true); return; }
    const x = e.clientX - bounds.left - width() / 2;
    const i = Math.min(buttons.length - 1, Math.max(0, Math.round(x / Math.max(1, offset(1)))));
    activate(pages[i].key);
  };
  track.addEventListener('pointerup', (e) => release(e, false));
  track.addEventListener('pointercancel', (e) => release(e, true));
  new ResizeObserver(() => { if (width() && !pointer) { cancelAnimationFrame(frame); place(offset(index(selected)), 0); } }).observe(track);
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
