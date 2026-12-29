// 머리 줄 높이 손잡이(#5319, 원준 2026-11-06 «경계 드래그해서 높이 줄이거나 키울 수 있게 · 디폴트는 지금이 좋은데 사용자가 원하면 줄일 수 있게»).
//  세션 큰 머리(session-chat.ts bigHead)와 곁칸 머리 줄 독(panes.ts dock-top)은 한 값(--pn-bighead-h, .pn-wrap)을 읽어 두 열의 아랫선이
//  한 줄이다 — 손잡이는 그 둘의 **아랫선 위 6px** 에 눕고(어느 쪽을 끌든 둘이 같이 움직인다), 끌면 .pn-wrap 의 값을 바꾼다.
//  높이에 따라 무엇이 어떻게 줄어드나는 CSS 가 그 값 하나로 푼다(42-v2-panes.css --hd-r · 42-v2-dock.css --pn-dock-row — 거기 주석의 사다리).
//  기본이면 아무것도 안 적는다 — 저장값은 «기본이 아닌 때» 만. 두 번 누르면 기본으로.
//  #5858(상민님 2026-12-01 «지금 현재 최대로 줄였을때 모습이 디폴트로해주고, 드래그로 늘릴수있게 해줘») — 기본 = 가장 얇은 한 줄 머리(52).
//   끌어 내리면 150 까지 넓어진다. 113(두 줄 머리)은 이제 기본이 아니라 사다리의 한 칸이다 — CSS 주석의 «기본 113» 은 그 칸을 말한다.
import { el } from '../core.js';

export const HEAD_H = { def: 52, min: 52, max: 150 } as const;
/** 이 아래로 끌면 큰 머리가 두 줄에서 **한 줄**이 된다(원준 2026-11-06 «2열 이하로 댕겨서 줄이려면 줄일 수 있도록») — .pn-wrap.hd-one(42-v2-panes.css). */
export const ONE_ROW_BELOW = 80;
/** 이 아래로 끌면 곁칸 탭 줄이 머리 높이 안에 못 들어가 선 아래로 늘어진다(.pn-wrap.hd-hang — 42-v2-dock.css ②). 기본(113)은 타일 52 를
 *  줄이지 않고 독 줄 68 + 탭 줄 44 가 선 안에 든다(원준 2026-11-06 «세로로 너무 길다 · 위쪽에 넣으면 아이콘이 작아질 텐데» → «추천으로»).
 *  타일 52 + 밑줄 8 + 탭 줄 44 = 104 라 105 가 하한(105 에선 위 여백 0). */
export const HANG_BELOW = 105;
//  #5858 — 기본이 113 → 52 로 바뀌며 저장 키를 갈았다. 옛 키의 값은 옛 기본(113)에 견주어 고른 것이라(«조금 줄이기» · «조금 늘리기»)
//   그대로 읽으면 그 사람에겐 바뀐 기본이 안 보인다. 옛 값은 읽지 않고 지운다 — 다시 끌면 새 키에 적힌다.
const KEY = 'v2.head.h2';
const OLD_KEY = 'v2.head.h';
const STEP = 4;   // 키보드 한 칸

export function savedHeadH(): number | null {
  try {
    localStorage.removeItem(OLD_KEY);
    const n = Number(localStorage.getItem(KEY));
    return Number.isFinite(n) && n >= HEAD_H.min && n <= HEAD_H.max ? n : null;
  } catch (_) { return null; }
}
export function applyHeadH(wrap: HTMLElement, h: number | null): void {
  if (h == null || h === HEAD_H.def) wrap.style.removeProperty('--pn-bighead-h');
  else wrap.style.setProperty('--pn-bighead-h', Math.round(h) + 'px');
  wrap.classList.toggle('hd-one', (h ?? HEAD_H.def) < ONE_ROW_BELOW);
  wrap.classList.toggle('hd-hang', (h ?? HEAD_H.def) < HANG_BELOW);
}
const clampH = (h: number): number => Math.round(Math.max(HEAD_H.min, Math.min(HEAD_H.max, h)));
const currentH = (wrap: HTMLElement): number => parseFloat(getComputedStyle(wrap).getPropertyValue('--pn-bighead-h')) || HEAD_H.def;
function remember(h: number): void {
  try { if (h === HEAD_H.def) localStorage.removeItem(KEY); else localStorage.setItem(KEY, String(h)); } catch (_) { /* 저장 못 해도 이번 화면은 바뀐다 */ }
}

/** 손잡이 하나 — 큰 머리 · 곁칸 머리 줄 안에 각각 하나씩 단다(둘 다 .pn-wrap 안이라 같은 값을 민다). */
export function headGrip(): HTMLElement {
  const g = el('div', {
    class: 'pn-head-grip', role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal', 'aria-label': '머리 줄 높이',
    'aria-valuemin': String(HEAD_H.min), 'aria-valuemax': String(HEAD_H.max), 'aria-valuenow': String(HEAD_H.def),
    title: '끌어서 위쪽 줄의 높이를 바꿔요. 두 번 누르면 기본 높이로 돌아가요',
  }) as HTMLElement;
  let wrap: HTMLElement | null = null;
  let y0 = 0, h0 = 0, moved = false;
  const set = (w: HTMLElement, h: number): number => { const v = clampH(h); applyHeadH(w, v); g.setAttribute('aria-valuenow', String(v)); return v; };
  g.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return;
    wrap = g.closest('.pn-wrap') as HTMLElement | null;
    if (!wrap) return;
    y0 = e.clientY; h0 = currentH(wrap); moved = false;
    g.setPointerCapture(e.pointerId);
    g.classList.add('drag');
    document.body.classList.add('pn-head-dragging');   // 끄는 동안 프레임(터미널 · 앱)이 포인터를 삼키지 않게 · 글자 안 긁히게(CSS)
    e.preventDefault();
  });
  g.addEventListener('pointermove', (e: PointerEvent) => {
    if (!wrap || !g.hasPointerCapture(e.pointerId)) return;
    const dy = e.clientY - y0;
    if (Math.abs(dy) > 1) moved = true;
    set(wrap, h0 + dy);
  });
  const end = (e: PointerEvent): void => {
    if (!wrap || !g.hasPointerCapture(e.pointerId)) return;
    g.releasePointerCapture(e.pointerId);
    g.classList.remove('drag');
    document.body.classList.remove('pn-head-dragging');
    if (moved) remember(currentH(wrap));
    wrap = null;
  };
  g.addEventListener('pointerup', end);
  g.addEventListener('pointercancel', end);
  g.addEventListener('dblclick', () => { const w = g.closest('.pn-wrap') as HTMLElement | null; if (w) { set(w, HEAD_H.def); remember(HEAD_H.def); } });
  g.addEventListener('keydown', (e: KeyboardEvent) => {
    const w = g.closest('.pn-wrap') as HTMLElement | null;
    if (!w) return;
    const h = currentH(w);
    const next = e.key === 'ArrowUp' ? h - STEP : e.key === 'ArrowDown' ? h + STEP : e.key === 'Home' ? HEAD_H.def : null;
    if (next == null) return;
    e.preventDefault();
    remember(set(w, next));
  });
  return g;
}
