// lib/pop-motion.ts — 떠오르는 판(메뉴 · 팝오버)이 **언제** 움직이고 언제 그냥 서는지를 한 곳에서 정한다(#5869 Emil 레퍼런스 안 05).
//  모양(길이 · 곡선)은 CSS 한 줄이다(49-v2-ctx.css).
//  · 포인터로 연 판 = 누른 자리에서 scale(.95)+opacity 0 → 1 (180ms). 닫을 때는 140ms.
//  · 키보드로 연 판 · 우클릭으로 연 판 = 움직이지 않는다(붙는 즉시 다 서 있다). 그렇게 열린 판은 닫힐 때도 움직이지 않는다.
//  · 키보드로 닫는 판(Esc · Enter 로 고르기) = 바로 뗀다.
//  · 닫히는 도중에 같은 자리에서 다시 열면 그때의 값에서 이어 간다 — keyframes 가 아니라 transition 이라 가능하다.
type Via = 'pointer' | 'key' | 'ctx';
let via: Via = 'pointer', px = 0, py = 0;
document.addEventListener('pointerdown', (e) => { via = 'pointer'; px = e.clientX; py = e.clientY; }, true);
document.addEventListener('keydown', () => { via = 'key'; }, true);
document.addEventListener('contextmenu', () => { via = 'ctx'; }, true);   // 우클릭 · 메뉴 키 · 길게 누르기 — pointerdown 뒤에 오므로 이쪽이 이긴다

const OUT_MS = 140;
const still = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
interface Popping extends HTMLElement { _popT?: number; _popDone?: () => void }

/** 판을 붙이고 자리를 잡은 **직후** 부른다. */
export function popIn(el: Popping): void {
  if (el._popT) { window.clearTimeout(el._popT); el._popT = 0; el.classList.remove('pop-out'); return; }   // 닫히던 그 판 — 있던 값에서 되돌아간다
  delete el.dataset.pop;
  if (via !== 'pointer' || still()) return;
  const r = el.getBoundingClientRect();
  el.style.transformOrigin = `${clamp(px - r.left, 0, r.width)}px ${clamp(py - r.top, 0, r.height)}px`;   // 누른 자리(판 밖이면 가장 가까운 가장자리)
  el.dataset.pop = '1';
  let from = { opacity: '0', transform: 'scale(.95)' };
  //  같은 자리(인라인 좌표가 같은)에서 닫히던 다른 판 — 다시 누른 메뉴 — 이 있으면 그 값에서 잇는다.
  //  CSS 로 자리 잡는 판(.v2-dest-pop — 인라인 좌표가 비었다)끼리는 «같은 자리» 로 치지 않는다.
  const dying = document.querySelector<Popping>('.pop-out');
  if (dying && dying !== el && el.style.left && dying.style.left === el.style.left && dying.style.top === el.style.top) {
    const c = getComputedStyle(dying); from = { opacity: c.opacity, transform: c.transform }; dying._popDone?.();
  }
  el.style.transition = 'none'; el.style.opacity = from.opacity; el.style.transform = from.transform;
  void el.offsetWidth;   // 첫 프레임을 굳힌다
  el.style.transition = el.style.opacity = el.style.transform = '';
}

/** 판을 떼는 자리에서 부른다 — done 이 실제로 뗀다(remove · hidden).
 *  sheetMs — 폰에서 화면 아래로 내려가는 판의 길이(#6761). 아이폰 앱의 상단 바는 문서 밖에서 눌러 pointerdown 이 없으니 어디서 열렸는지는 묻지 않는다. */
export function popOut(el: Popping, done: () => void, sheetMs = 0): void {
  if (still() || (!sheetMs && (!el.dataset.pop || via !== 'pointer'))) { done(); return; }
  el.classList.add('pop-out');
  el._popDone = () => { if (!el._popT) return; window.clearTimeout(el._popT); el._popT = 0; el.classList.remove('pop-out'); done(); };
  el._popT = window.setTimeout(el._popDone, (sheetMs || OUT_MS) + 20);
}
