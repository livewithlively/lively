// 앱(네이티브)이 시계 · 메뉴 막대를 어디에 두는지 — 접는 아이폰(#6915).
//
//  iOS 27.1 부터 접는 아이폰은 시계와 도구막대 · 탭 막대를 화면 **오른쪽 세로 열**에 둔다(접은 바깥 화면 · 펼친 안쪽 화면을 가로로 쥘 때).
//   그 열은 웹뷰 밖이다 — 앱이 웹뷰를 열만큼 좁히고, 이 파일은 셸에 «막대가 옆에 있다» 만 알린다.
//   · top  : 막대가 위 · 아래에 있다(종전 아이폰 · 브라우저 · 옛 앱). 아무것도 바뀌지 않는다.
//   · side : 막대가 옆 열에 있다. 웹의 맨 윗줄 · 아래 독은 자리를 차지하지 않는다.
//  화면 방향이나 기기 이름으로 가르지 않는다 — 앱이 말한 막대 자리와 웹뷰의 실제 폭만 본다(애플 권고).
//
//  html 클래스
//   · v2-phone-app : 막대 자리를 알려 주는 앱 안이다(액자 안 화면 포함) — 폭이 넓어져도 휴대폰의 민트 팔레트를 쓴다
//   · v2-bars-side : 막대가 옆에 있다(폭 무관)
//   · v2-fold      : 그중 폰 폭(640)보다 넓다 = 펼친 화면. 목록과 내용을 나란히 세운다(52-fold.css)
//   · v2-fold-split: 책처럼 일부만 접었다. 목록과 내용의 경계를 접힌 자리에 맞춘다(--v2-fold-a · --v2-fold-b)
import { PHONE_MQ } from '../lib/phone-layout.js';

export type NativeBars = 'top' | 'side';
type Fold = { start: number; end: number };
type BarsWindow = Window & { __livelyNativeBars?: unknown };

/** 앱이 문서 시작 때 심은 값. 액자(iframe) 안이면 같은 출처의 바깥 창에서 읽는다. */
function planted(): unknown {
  try { return (window as BarsWindow).__livelyNativeBars ?? (window.top as BarsWindow | null)?.__livelyNativeBars; } catch { return undefined; }
}
const first = planted();
let known = first === 'side' || first === 'top';
let bars: NativeBars = first === 'side' && window.top === window ? 'side' : 'top';
let fold: Fold | null = null;
const phone = window.matchMedia(PHONE_MQ);
const fns = new Set<() => void>();

export const nativeBarsSide = (): boolean => bars === 'side';
export const foldWide = (): boolean => bars === 'side' && !phone.matches;
export function onNativeBars(fn: () => void): void { fns.add(fn); }

/** 앱이 준 접힌 자리 — 웹뷰 안의 세로 띠만 받는다(가로 띠 · 화면 밖 값은 버린다). */
export function parseFold(value: unknown, width: number): Fold | null {
  const v = value as { start?: unknown; end?: unknown } | null | undefined;
  const start = Number(v?.start), end = Number(v?.end);
  return v && Number.isFinite(start) && Number.isFinite(end) && start >= 240 && end > start && end <= width - 240 ? { start, end } : null;
}

function paint(): void {
  const html = document.documentElement, wide = foldWide();
  html.classList.toggle('v2-phone-app', known);
  html.classList.toggle('v2-bars-side', bars === 'side');
  html.classList.toggle('v2-fold', wide);
  html.classList.toggle('v2-fold-split', wide && !!fold);
  if (wide && fold) { html.style.setProperty('--v2-fold-a', `${fold.start}px`); html.style.setProperty('--v2-fold-b', `${fold.end}px`); }
  else { html.style.removeProperty('--v2-fold-a'); html.style.removeProperty('--v2-fold-b'); }
}

/** 앱의 답(lively:native-phone-ready)에 실린 막대 자리를 반영한다. 옛 앱은 이 값을 보내지 않으므로 그대로 둔다. */
export function applyNativeBars(detail: { bars?: unknown; fold?: unknown }): void {
  if (detail.bars !== 'side' && detail.bars !== 'top') return;
  const next = parseFold(detail.fold, window.innerWidth);
  const same = known && bars === detail.bars && next?.start === fold?.start && next?.end === fold?.end;
  known = true; bars = detail.bars; fold = next;
  if (same) return;
  paint();
  for (const fn of fns) fn();
}

phone.addEventListener('change', () => { paint(); for (const fn of fns) fn(); });
paint();
