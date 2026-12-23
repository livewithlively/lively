// v2/bin-rows.ts — 세션 표와 「지난 세션」 · 「휴지통」 앱이 함께 쓰는 줄 부품. 스타일은 셸의 .v2-bin-* 이다(목록을 쓰는 다른 화면과 같이 쓴다).
import { el, relTime, sv } from '../core.js';
import { ICONS, projGlyph } from '../lib/icon-paths.js';
import { dotCls } from './sess-merge.js';

//  프로젝트 표시(#4233, 원준 2026-10-04): 종전 폴더를 과녁으로. 자리가 15px(.v2-bin-fold.sm)이라 큰 과녁이고, 프로젝트에 붙지 않은 묶음은 점선 원(「프로젝트 없음」)이다.
const BIN_PROJ_PX = 15;
export const projIcon = (has = true): SVGElement => sv('svg', { viewBox: '0 0 24 24', class: 'v2-bin-fold sm', 'aria-hidden': 'true' }, sv('path', { d: has ? ICONS[projGlyph(BIN_PROJ_PX)] : ICONS.projNone }));
export const sessIcon = (): SVGElement => sv('svg', { viewBox: '0 0 24 24', class: 'v2-bin-fold sm', 'aria-hidden': 'true' }, sv('path', { d: 'M4 5h16v11H8l-4 4z' }));
export const whenMs = (ms: number): string => (ms ? relTime(new Date(ms).toISOString()) : '');
export const sessDot = (k: string): HTMLElement => el('span', { class: 'v2-dot ' + dotCls(k), 'aria-hidden': 'true' });

export const when = (iso: string | null | undefined): string => (iso ? relTime(iso) : '');

// 정밀 시각은 hover(title)로 — 열은 상대 표기(디자인 시스템 §9).
export const whenCell = (iso: string | null | undefined): HTMLElement =>
  el('span', { class: 'm', text: when(iso), title: iso ? new Date(iso).toLocaleString() : '' });

// 체크박스 한 알 — 표 안 어디서나 같은 부품. ⚠ 행 클릭(곁칸 열기)과 겹치지 않게 클릭 전파를 끊는다.
export function rowCheck(checked: boolean, label: string, onchange: (on: boolean) => void, indeterminate = false): HTMLInputElement {
  const box = el('input', { type: 'checkbox', class: 'sel', 'aria-label': label }) as HTMLInputElement;
  box.checked = checked; box.indeterminate = indeterminate;
  box.addEventListener('change', () => onchange(box.checked));
  box.addEventListener('click', (ev) => ev.stopPropagation());
  return box;
}

let busy = false;
/** 한 번에 하나만 돈다. 도는 중에 온 것은 버린다. */
export const guard = async (fn: () => Promise<void>): Promise<void> => { if (busy) return; busy = true; try { await fn(); } finally { busy = false; } };
