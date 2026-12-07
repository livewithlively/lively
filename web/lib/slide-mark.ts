// lib/slide-mark.ts — 탭 줄의 «켜진 표시» 를 옮긴다(#5869 Emil 레퍼런스 안 07). 두 가지 줄을 다룬다.
//  · slideMark  — 줄은 남고 탭 노드만 갈리는 곳(곁칸 독 · 독 아래 탭 줄). 줄의 ::after 하나를 clip-path 로 자른다.
//  · fillWhere/fillSlide — 줄 자체가 다시 만들어지는 곳(휴지통 종류 탭). 켜진 모습의 사본을 겹치고 clip-path 만 옮긴다.
//  쉬는 동안의 모습은 스타일시트의 .on 규칙이 그대로 그린다 — 이 파일은 옮겨 가는 동안만 관여한다(창 크기 · 끌어 옮기기 · 폭 다시 재기는 건드리지 않는다).

const reduced = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;
// 방금 켠 것이 키보드였나 — 키보드로 켠 탭은 옮기지 않고 바로 세운다.
let keyed = false;
addEventListener('keydown', () => { keyed = true; }, true);
addEventListener('pointerdown', () => { keyed = false; }, true);
export const byKey = (): boolean => keyed;

interface MarkState { key: string; sliding: boolean; t: number }
const marks = new WeakMap<HTMLElement, MarkState>();
function endMark(row: HTMLElement, st: MarkState): void { clearTimeout(st.t); st.sliding = false; row.classList.remove('mk-on', 'mk-jump'); }

/** 그린 **뒤에** 부른다. items = 이 줄에 지금 보이는 탭들, keyOf = 탭의 이름(다시 만들어도 같은 값). */
export function slideMark(row: HTMLElement, items: HTMLElement[], keyOf: (n: HTMLElement) => string, instant = byKey()): void {
  let st = marks.get(row);
  if (!st) {
    const s: MarkState = st = { key: '', sliding: false, t: 0 }; marks.set(row, s);
    row.addEventListener('transitionend', (e) => { if (e.target === row && e.pseudoElement === '::after' && e.propertyName === 'clip-path') endMark(row, s); });
  }
  const on = items.find((n) => n.classList.contains('on')) || null;
  const prev = st.key; st.key = on ? keyOf(on) : '';
  const from = prev && prev !== st.key ? items.find((n) => keyOf(n) === prev) || null : null;
  // 옮기지 않는 때: 켜진 것이 없다 · 줄이 안 보인다 · 키보드 · 움직임 줄이기 · 전에 켜져 있던 탭이 이 줄에 없다(앱이 바뀌어 줄이 통째로 갈렸다 · 닫혔다)
  if (!on || !row.offsetWidth || instant || reduced() || (!from && !(st.sliding && prev === st.key))) { endMark(row, st); return; }
  const a = getComputedStyle(on, '::after');   // 밑줄의 치수는 스타일시트의 .on::after 에서 읽는다
  const il = parseFloat(a.left), w = parseFloat(a.width), ir = on.offsetWidth - il - w, top = on.offsetTop + parseFloat(a.top), h = parseFloat(a.height);
  if (!(w > 0) || !(h > 0)) { endMark(row, st); return; }
  const W = row.scrollWidth, H = row.clientHeight;
  const put = (n: HTMLElement): void => {   // 먼저 다 재고 나서 한꺼번에 적는다(재는 사이에 전환이 반쯤 시작되지 않게)
    const l = n.offsetLeft + il, r = W - (n.offsetLeft + n.offsetWidth - ir);
    const v: Record<string, number> = { '--mk-w': W, '--mk-l': l, '--mk-r': r, '--mk-t': top, '--mk-b': H - top - h };
    for (const k in v) row.style.setProperty(k, v[k] + 'px');
  };
  if (!st.sliding && from) {   // 전에 켜져 있던 탭의 **지금** 자리(폭을 다시 잰 뒤의 자리)에 전환 없이 세우고 → 새 자리로
    row.classList.add('mk-jump', 'mk-on'); put(from);
    void getComputedStyle(row, '::after').clipPath;
    row.classList.remove('mk-jump');
  }
  put(on);                     // 옮겨 가는 도중에 또 바뀌면 그 순간의 자리에서 이어진다(transition 이라 끊기지 않는다)
  st.sliding = true;
  const s = st; clearTimeout(s.t); s.t = window.setTimeout(() => endMark(row, s), 400);
}

type Inset = [number, number, number, number];   // 위 · 오른쪽 · 아래 · 왼쪽(px)
function insetOf(css: string): Inset | null {
  const m = /inset\(([^)]*?)(?:\s+round[^)]*)?\)/.exec(css || ''); if (!m) return null;
  const v = m[1].trim().split(/\s+/).map(parseFloat); if (v.some(isNaN)) return null;
  return v.length === 1 ? [v[0], v[0], v[0], v[0]] : v.length === 2 ? [v[0], v[1], v[0], v[1]] : v.length === 3 ? [v[0], v[1], v[2], v[1]] : [v[0], v[1], v[2], v[3]];
}
const rectOf = (seg: HTMLElement, b: HTMLElement): Inset => [b.offsetTop, seg.scrollWidth - b.offsetLeft - b.offsetWidth, seg.clientHeight - b.offsetTop - b.offsetHeight, b.offsetLeft];
/** 다시 그리기 **전에** 부른다 — 지금 알약이 보이는 자리(옮겨 가는 중이면 그 순간의 자리). */
export function fillWhere(seg: HTMLElement | null, item = '.v2-trash-segb', hlCls = 'v2-trash-seg-hl'): Inset | null {
  if (!seg) return null;
  const hl = seg.querySelector('.' + hlCls);
  const mid = hl ? insetOf(getComputedStyle(hl).clipPath) : null;
  if (mid) return mid;
  const on = seg.querySelector(item + '.on') as HTMLElement | null;
  return on ? rectOf(seg, on) : null;
}
/** 다시 그린 **뒤에**(줄이 문서에 붙은 뒤) 부른다 — from 자리에서 새로 켜진 단추 자리로. */
export function fillSlide(seg: HTMLElement, from: Inset | null, item = '.v2-trash-segb', hlCls = 'v2-trash-seg-hl', instant = byKey()): void {
  const on = seg.querySelector(item + '.on') as HTMLElement | null;
  if (!on || !from || instant || reduced()) return;
  const to = rectOf(seg, on);
  if (Math.abs(to[3] - from[3]) < .5 && Math.abs(to[1] - from[1]) < .5) return;
  const css = (r: Inset): string => `inset(${r[0]}px ${r[1]}px ${r[2]}px ${r[3]}px round ${getComputedStyle(on).borderTopLeftRadius})`;
  const hl = document.createElement('div');
  hl.className = hlCls; hl.setAttribute('aria-hidden', 'true'); hl.inert = true;   // 읽어 주는 도구 · 초점 · 누름은 원본만 받는다
  for (const b of seg.querySelectorAll(item)) { const c = b.cloneNode(true) as HTMLElement; c.removeAttribute('role'); c.removeAttribute('aria-selected'); c.tabIndex = -1; hl.append(c); }
  hl.style.clipPath = css(from);
  seg.append(hl); seg.classList.add('sliding');
  void getComputedStyle(hl).clipPath;
  hl.style.clipPath = css(to);
  const done = (): void => { clearTimeout(t); hl.remove(); seg.classList.remove('sliding'); };
  const t = window.setTimeout(done, 400);
  hl.addEventListener('transitionend', (e) => { if (e.propertyName === 'clip-path') done(); });
}
