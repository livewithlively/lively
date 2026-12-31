// lib/overlay.ts — body 에 직접 띄우는 **떠 있는 레이어**(#1313 R29b). core.ts 에서 **verbatim 이동**(로직 변경 0).
//  담당: toast(휘발 알림) · infoPop(ⓘ 설명 팝오버) · withTip(즉시 호버 툴팁) · anchoredPopover(앵커 팝오버).
//  공통 성질 — position:fixed 로 document.body 에 붙어 카드 overflow·스크롤 컨테이너에 잘리지 않고,
//   바깥클릭/Esc/스크롤로 스스로 닫힌다(리스너를 열 때 걸고 닫을 때 반드시 뗀다).
//  ⚠ web/ui-primitives.ts 에도 오버레이가 있다(overlay·overlayBox·confirmDialog) — 그쪽은 **모달 다이얼로그**
//   (.ov-back/.ov-box 배경 딤 + 포커스 가둠)이고 여기는 **비모달 떠있는 레이어**다. 마크업·CSS 클래스 계열이
//   서로 달라 지금 합치면 화면이 바뀐다 → **완전 통합은 R29b 범위 밖**이고, 관계만 여기 적어 둔다(후속 판단 필요).
//  소비 파일은 종전대로 './core.js' 에서 받는다(core 의 배럴 재수출).
import { el, replaceKids, sv } from './dom.js';
import { sayPlain } from './say.js';
import { uiText } from './uitext.js';
import { toastKind, toastLife, toastSplit, toastTidy, type ToastKind } from './toast-text.js';

// ── 토스트 ──
//  아래에서 올라오고 · 세 장까지 겹쳐 쌓이고 · 손을 얹으면 펼쳐진 채 멈추고 · 쓸어서 치운다(Emil 레퍼런스 안 08).
//  수치는 Sonner(emilkowalski/sonner src/index.tsx)의 것이다 — 보이는 3장 · 간격 14 · 200ms 뒤 언마운트 · 쓸어 넘김 45px 또는 0.11px/ms.
//  움직임의 규칙은 Emil Kowalski 의 스킬(emil-design-eng · gestures · interrupt-ui)을 따른다 — 언제 끊어도 지금 있는 자리에서 이어 간다.
//   쓸어 넘긴 거리는 translate 에, 쌓인 자리는 transform 에 따로 적는다. 들어오는 도중에 잡아도 자리가 튀지 않는다.
//  (#6919) 한 장의 꼴: 왼쪽 상태 그림 · 첫 문장(제목) · 나머지(본문) · 오른쪽 위 닫기. 떠 있는 시간은 글 길이를 따른다(toast-text.ts).
//   세션 화면에서는 글을 치는 칸 바로 위에 뜬다(tPlace).
const T_GAP = 14, T_VISIBLE = 3, T_UNMOUNT = 200, T_SWIPE = 45, T_VELOCITY = 0.11;
/** sticky — 사람이 답할 때까지 둔다(스스로 사라지지 않는다). 일이 끝나면 부른 쪽이 dismiss() 로 닫는다. */
type ToastOpts = { error?: boolean; ms?: number; loading?: boolean; sticky?: boolean; kind?: ToastKind; action?: { label: string; run: () => void } };
type ToastItem = { el: HTMLElement; h: number; left: number; since: number; timer: number; loading: boolean; sticky: boolean };
type ToastHandle = { dismiss(): void; done(msg: any): void; fail(msg: any): void };
const tList: ToastItem[] = [];           // 살아 있는 토스트 — 새것이 앞
let tExpanded = false, tInteracting = false, tBound = false;
const tBox = (): HTMLElement => {         // 셸 문서에는 이미 있다(index.html). 없는 문서(단독 화면)에서는 만든다
  let b = document.getElementById('toasts');
  if (!b) { b = el('div', { id: 'toasts', 'aria-live': 'polite' }) as HTMLElement; document.body.append(b); }
  return b;
};
const tPaused = (): boolean => tExpanded || tInteracting || document.hidden;

function tLayout(): void {
  let off = 0;
  tBox().style.setProperty('--front-h', (tList.length ? tList[0].h : 0) + 'px');
  tList.forEach((t, i) => {
    t.el.style.setProperty('--i', String(i));
    t.el.style.setProperty('--off', String(off));
    t.el.toggleAttribute('data-front', i === 0);
    t.el.toggleAttribute('data-hidden', i >= T_VISIBLE);
    off += t.h + T_GAP;
  });
}
function tMeasure(t: ToastItem): void {   // 제 키를 재 둔다 — 쌓였을 때 앞 토스트 키로 맞췄다가 펼칠 때 돌려주려고
  const prev = t.el.style.height; t.el.style.height = 'auto';
  t.h = t.el.offsetHeight;
  t.el.style.height = prev;
  t.el.style.setProperty('--h', t.h + 'px');
}
function tTick(): void {                  // 수명 — 펼쳤거나 · 끌고 있거나 · 탭이 숨겨진 동안은 남은 시간을 멈춘다
  const stop = tPaused(), now = performance.now();
  for (const t of tList) {
    if (t.loading || t.sticky) continue;
    if (stop) { if (t.timer) { clearTimeout(t.timer); t.timer = 0; t.left -= now - t.since; } }
    else if (!t.timer) { t.since = now; t.timer = window.setTimeout(() => tDismiss(t), Math.max(0, t.left)); }
  }
}
function tSetExpanded(v: boolean): void { tExpanded = v; tBox().toggleAttribute('data-expanded', v); tTick(); }
/** 움직임 줄이기를 켠 사람에게는 자리를 옮기지 않고 옅어지기만 한다. */
const tStill = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** away — 쓸어 넘긴 방향으로 마저 보낼 자리. 없으면 들어온 길로 나간다. */
function tDismiss(t: ToastItem, away?: { x: number; y: number }): void {
  const i = tList.indexOf(t); if (i < 0) return;
  clearTimeout(t.timer); tList.splice(i, 1);
  t.el.setAttribute(away ? 'data-swipe-out' : 'data-removed', '');
  if (away && !tStill()) t.el.style.translate = `${away.x}px ${away.y}px`;
  if (!tList.length) { tSetExpanded(false); tHear(null); }
  tLayout(); tTick();
  setTimeout(() => t.el.remove(), T_UNMOUNT);
}
function tBind(): void {
  if (tBound) return; tBound = true;
  const box = tBox();
  box.addEventListener('mouseenter', () => tSetExpanded(true));
  box.addEventListener('mouseleave', () => { if (!tInteracting && !box.contains(document.activeElement)) tSetExpanded(false); });
  box.addEventListener('focusin', () => tSetExpanded(true));   // 키보드 초점이 토스트 안에 들어와도 펼친다
  box.addEventListener('focusout', (e) => { if (!box.contains(e.relatedTarget as Node) && !box.matches(':hover')) tSetExpanded(false); });
  document.addEventListener('visibilitychange', tTick);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && box.contains(document.activeElement)) { (document.activeElement as HTMLElement).blur(); tSetExpanded(false); } });
}
function tSwipeable(t: ToastItem): void {
  let start: { id: number; x: number; y: number } | null = null, t0 = 0, dir: 'x' | 'y' | null = null, sx = 0, sy = 0;
  const up = (): boolean => tBox().hasAttribute('data-top');   // 위에 떠 있으면 위로 쓸어 치운다
  const damp = (d: number): number => d * (1 / (1.5 + Math.abs(d) / 20));   // 허용하지 않는 방향(위 · 왼쪽)은 따라오되 점점 무거워진다
  t.el.addEventListener('pointerdown', (e) => {
    if (start || e.button === 2 || t.loading || (e.target as Element).closest('button')) return;   // 끄는 중에 닿은 둘째 손가락은 보지 않는다
    const [bx = 0, by = 0] = getComputedStyle(t.el).translate.split(' ').map((v) => parseFloat(v) || 0);   // 제자리로 돌아가던 중이면 그 자리에서 잡는다
    start = { id: e.pointerId, x: e.clientX - bx, y: e.clientY - by }; t0 = performance.now(); dir = null; sx = sy = 0;
    t.el.setPointerCapture(e.pointerId); tInteracting = true; tTick();
  });
  t.el.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!dir && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) dir = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    if (!dir) return;
    t.el.setAttribute('data-swiping', '');
    if (dir === 'y') { sy = (up() ? dy < 0 : dy > 0) ? dy : damp(dy); sx = 0; } else { sx = dx > 0 ? dx : damp(dx); sy = 0; }
    t.el.style.translate = `${sx}px ${sy}px`;   // 이 장에만 바로 적는다 — CSS 변수로 넘기면 안쪽 글까지 매번 다시 계산한다
  });
  const end = (e: PointerEvent): void => {
    if (!start || e.pointerId !== start.id) return;
    const amount = dir === 'x' ? sx : sy, v = Math.abs(amount) / Math.max(1, performance.now() - t0);
    start = null; tInteracting = false;
    t.el.removeAttribute('data-swiping');
    const sign = dir === 'y' && up() ? -1 : 1, away = amount * sign;
    if (e.type === 'pointerup' && away > 0 && (away >= T_SWIPE || v > T_VELOCITY))   // 브라우저가 끊은 것(pointercancel)은 치운 것이 아니다
      tDismiss(t, dir === 'x' ? { x: sx + t.el.offsetWidth, y: 0 } : { x: 0, y: sy + t.el.offsetHeight * sign });
    else t.el.style.translate = '0px 0px';
    if (!tBox().matches(':hover')) tSetExpanded(false); else tTick();
  };
  t.el.addEventListener('pointerup', end); t.el.addEventListener('pointercancel', end);
}
const T_ICON: Record<Exclude<ToastKind, 'loading'>, string> = { ok: 'M6.2 10.3l2.5 2.5 5.1-5.4', info: 'M10 9.2v4.6M10 6.4h.01', ask: 'M10 5.9v5M10 13.9h.01', error: 'M10 5.9v5M10 13.9h.01' };
function tIcon(kind: ToastKind): Node {
  if (kind === 'loading') return el('span', { class: 'toast-i toast-spin', 'aria-hidden': 'true' }, ...Array.from({ length: 12 }, (_, n) => el('i', { style: '--n:' + n })));
  return el('span', { class: 'toast-i', 'aria-hidden': 'true' }, sv('svg', { viewBox: '0 0 20 20' }, sv('circle', { cx: 10, cy: 10, r: 9 }), sv('path', { d: T_ICON[kind] })));
}
/** 한 문장. 끝 마침표는 눈에는 안 보이고 화면 낭독기에는 남긴다. */
function tLine(cls: string, text: string, hideDot: boolean): HTMLElement {
  const dot = hideDot && /[^.]\.$/.test(text);
  return el('span', { class: cls }, ...uiText(dot ? text.slice(0, -1) : text), dot ? el('span', { class: 'toast-dot', text: '.' }) : null) as HTMLElement;
}
function tFill(t: ToastItem, msg: any, o: ToastOpts): string {
  const text = toastTidy(msg), { title, body } = toastSplit(text);
  const kind: ToastKind = o.loading ? 'loading' : o.error ? 'error' : o.kind || toastKind(title);
  t.el.className = 'toast' + (kind === 'error' ? ' coral' : '');
  t.el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  t.el.setAttribute('data-kind', kind);
  t.el.toggleAttribute('data-loading', kind === 'loading');
  // 메시지의 [버튼]·「옵션」은 굵은 글자로 — 상자를 두르면 줄 간격이 벌어지고 누를 수 있는 단추로 보인다(.toast .md-uikey).
  replaceKids(t.el,
    tIcon(kind),
    el('span', { class: 'toast-t' }, tLine('toast-h', title, true), body ? ' ' : null, body ? tLine('toast-d', body, false) : null),
    o.action ? el('button', { class: 'toast-act', type: 'button', text: o.action.label, onclick: () => { tDismiss(t); o.action!.run(); } }) : null,
    o.loading ? null : el('button', { class: 'toast-x', type: 'button', 'aria-label': '알림 닫기', onclick: () => tDismiss(t) },
      sv('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, sv('path', { d: 'M2.5 2.5l7 7M9.5 2.5l-7 7' }))));
  t.el.toggleAttribute('data-body', !!body);
  t.loading = !!o.loading; t.sticky = !!o.sticky;
  return text;
}
/** 알림이 설 자리. 세션 화면이면 그 세션의 글을 치는 칸 **바로 위, 오른쪽 끝**에 둔다 — 창 구석에 뜨면 못 보고, 아래에 박아 두면 치던 글을 덮는다.
 *  터미널은 입력칸이 어디 있는지 스스로 안다(web/standalone/terminal.ts livelyNoticeSpot). 창이 세션을 가리고 있으면 원래 자리(오른쪽 아래)다.
 *  follow — 떠 있는 동안 입력칸이 자라거나 줄어 다시 재는 것. 입력칸 위에 선 알림만 따라간다. */
type TSpot = { side: string; y: number; right: number; gap: number; line?: boolean };
let tAt: TSpot | null = null, tHeard: unknown = null, tDeaf: (() => void) | null = null, tSoon = 0;
function tHear(src: unknown): void {
  if (src === tHeard) return;
  tDeaf?.(); tDeaf = null; tHeard = src;
  const again = (): void => { tSoon ||= requestAnimationFrame(() => { tSoon = 0; if (tList.length) tPlace(true); }); };
  try {
    if (src instanceof Element) { const ro = new ResizeObserver(again); ro.observe(src); tDeaf = () => ro.disconnect(); }
    else if (src) tDeaf = (src as any).livelyNoticeWatch?.(again) || null;
  } catch (_) { /* 아직 안 뜬 터미널 */ }
}
function tPlace(follow: boolean): void {
  const box = tBox(), wide = window.innerWidth > 640; let at: { spot: TSpot; edge: number; width: number; src: unknown } | null = null;
  for (const f of Array.from(document.querySelectorAll<HTMLElement>('.sc-term-frame, .sc-chat'))) {
    const r = f.getBoundingClientRect(); if (r.width < 200 || r.height < 200) continue;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), wrap = f.closest('.sc-wrap') || f;
    if (!hit || !wrap.contains(hit)) continue;
    const edge = window.innerWidth - r.right; if (at && at.edge <= edge) continue;
    const gap = wide ? 16 : 8, list = f.querySelector('.livc-scroller'), lr = list?.getBoundingClientRect();
    // 휴대폰 머리줄은 본문 위에 떠 있다. 세션을 막 열었을 때도 메뉴와 접기 단추를 누를 수 있어야 한다.
    const headBottom = wide ? 0 : wrap.querySelector(':scope > .sc-head')?.getBoundingClientRect().bottom || 0;
    let spot: TSpot = { side: 'top', y: Math.max(r.top, headBottom), right: r.right - gap, gap }, src: unknown = null;
    if (wide && lr && lr.height > 160) { spot = { side: 'input', y: lr.bottom, right: r.right - gap, gap: 8 }; src = list; }
    else if (wide) try {
      const w = (f as HTMLIFrameElement).contentWindow as any, s: TSpot | null = w?.livelyNoticeSpot?.() || null;
      if (s) { spot = { ...s, y: r.top + s.y, right: s.side === 'input' ? r.left + s.right : r.right - gap, gap: s.side === 'input' ? s.gap : gap }; src = w; }
    } catch (_) { /* 아직 안 뜬 터미널 */ }
    at = { spot, edge, width: r.width - gap * 2, src };
  }
  if (follow && (!at || at.src !== tHeard || at.spot.side !== 'input' || (tAt?.line && !at.spot.line))) return;
  const px = (n?: number): string => n == null ? '' : Math.round(n) + 'px', s = tAt = at ? at.spot : null, top = s?.side === 'top';
  box.toggleAttribute('data-top', top);
  box.style.top = s && top
    ? `calc(max(${px(s.y)}, env(safe-area-inset-top, 0px), var(--v2-native-safe-top, 0px)) + ${px(s.gap)})` : '';
  box.style.bottom = s ? (top ? 'auto' : px(window.innerHeight - s.y + s.gap)) : '';
  box.style.right = s ? px(window.innerWidth - s.right) : ''; box.style.left = at ? 'auto' : ''; box.style.width = at ? `min(380px, ${px(at.width)})` : '';
  box.style.clipPath = s?.side === 'input' ? `inset(-100vh -100vw ${-s.gap}px -100vw)` : '';   // 드나드는 동안에도 입력칸을 덮지 않는다
  tHear(s?.side === 'input' ? at!.src : null);
}
/** toast(msg) · toast(msg, true) · toast(msg, false, 5000) 은 종전 그대로. 둘째 인자에 { error, ms, loading, sticky, kind, action } 을 줄 수도 있다.
 *  kind 를 안 주면 글에서 정한다(끝낸 일이면 체크, 안내면 i).
 *  돌려주는 손잡이로 같은 토스트를 결과로 바꾼다 — const t = toast('CSV 준비 중…', { loading: true }); … t.done('…행 내려받는 중') / t.fail('…').
 *  action([되돌리기] 등)은 서버가 그 동작을 실제로 되돌릴 수 있을 때만 단다. */
function toast(msg: any, opts?: boolean | ToastOpts | null, ms?: number): ToastHandle {
  const o: ToastOpts = opts && typeof opts === 'object' ? opts : { error: !!opts, ms };
  const t: ToastItem = { el: el('div') as HTMLElement, h: 0, left: 0, since: 0, timer: 0, loading: false, sticky: false };
  tBind(); if (!tList.length) tPlace(false);
  t.left = toastLife(tFill(t, msg, o), { error: t.el.classList.contains('coral'), action: !!o.action, ms: o.ms });
  tBox().append(t.el); tMeasure(t);
  tList.unshift(t); tLayout(); tSwipeable(t);
  t.el.getBoundingClientRect();                      // 시작 상태(아래 · 투명)를 한 번 계산하게 한 뒤
  t.el.setAttribute('data-mounted', ''); tTick();     // 들어온 상태로 — 여기서부터 transition 이 맡는다(도중에 다음 것이 와도 그 자리에서 이어 간다)
  const settle = (m: any, error: boolean): void => {  // 같은 토스트의 내용만 바꾼다(기다리는 중 → 결과). 수명은 그때부터 다시 잰다
    if (tList.indexOf(t) < 0) return;
    t.left = toastLife(tFill(t, m, { error }), { error: t.el.classList.contains('coral') }); t.el.setAttribute('data-settled', '');
    const old = t.h; tMeasure(t);
    if (old !== t.h) { t.el.style.setProperty('--h', old + 'px'); t.el.getBoundingClientRect(); t.el.style.setProperty('--h', t.h + 'px'); }
    tLayout(); tTick();
  };
  return { dismiss: () => tDismiss(t), done: (m) => settle(m, false), fail: (m) => settle(m, true) };
}

// ⓘ — 제목·라벨 오른쪽에 옅게 붙는 **아이콘 하나**. 누르면 그 자리에 팝오버로 설명이 뜬다(#1085).
//  왜: 회색 설명문을 제목·필드마다 화면에 깔면 글이 화면을 덮어 정작 내용·입력칸이 안 읽힌다(윤상민 지적).
//  '이게 뭐예요?' 팝업(구 meaningCard — '구성원에게 미치는 효과' 카드)은 **통째로 폐기**했다(사용자 요구:
//  "문구만 지우지 말고 팝업까지 날려버려"). 그래서 이 팝오버가 싣는 건 설명 문자열 하나뿐이다(**강조** 지원).
function infoPop(text) {
  if (!text) return null;
  const btn = el('button', { class: 'hint-i', type: 'button', 'aria-haspopup': 'dialog', 'aria-label': '설명 보기', title: '설명 보기' },
    sv('svg', { viewBox: '0 0 24 24', width: 20, height: 20, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' },
      sv('circle', { cx: 12, cy: 12, r: 9 }), sv('path', { d: 'M12 11v6M12 7h.01' })));
  let pop: any = null;
  const close = () => {
    if (!pop) return;
    pop.remove(); pop = null;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('scroll', close, true);
  };
  const onDoc = (e) => { if (pop && !pop.contains(e.target) && !btn.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { close(); btn.focus(); } };
  btn.addEventListener('click', () => {
    if (pop) { close(); return; }
    pop = el('div', { class: 'hint-pop', role: 'dialog' }, el('p', { class: 'hint-pop-text' }, ...uiText(text)));
    // 모달 오버레이(.ov-back) 위로(#1145) — CSS 에도 같은 값이 있지만, 옛 스타일이 캐시된 브라우저에선
    //  z-index 90 이 남아 모달 안 ⓘ 가 '눌러도 안 뜨는' 것처럼 보인다. 여기서 값을 확정한다.
    pop.style.zIndex = '1500';
    document.body.append(pop);
    // 아이콘 **오른쪽**에 띄운다(사용자 요구) — 아래로 내리면 바로 밑 내용을 가려 읽던 자리를 잃는다.
    //  오른쪽에 자리가 없으면 왼쪽, 그것도 없으면 아래로 떨어뜨린다. 세로는 아이콘에 맞추되 화면 안에 가둔다.
    //  (position:fixed 라 카드 overflow·스크롤 컨테이너에 잘리지 않는다.)
    const r = btn.getBoundingClientRect();
    const w = Math.min(360, window.innerWidth - 24);
    pop.style.width = w + 'px';
    const gap = 10;
    if (r.right + gap + w + 12 <= window.innerWidth) pop.style.left = Math.round(r.right + gap) + 'px';
    else if (r.left - gap - w >= 12) pop.style.left = Math.round(r.left - gap - w) + 'px';
    else pop.style.left = Math.round(Math.min(Math.max(12, r.left - 10), window.innerWidth - w - 12)) + 'px';
    const h = pop.offsetHeight;
    const wantTop = r.top - 8;                                  // 아이콘 윗선에 살짝 걸치게
    pop.style.top = Math.round(Math.min(Math.max(12, wantTop), Math.max(12, window.innerHeight - h - 12))) + 'px';
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
  });
  return btn;
}

// ── 공용: 즉시 표시 호버 툴팁 ──
//  native title 은 지연(~1s)·발견성이 나쁘고, overflow:hidden 카드(.list-box)에선 CSS 말풍선이 잘린다.
//  → fixed 포지션 말풍선을 body 에 붙여 클립·지연 없이 즉시 보여준다(마우스 hover + 키보드 focus). 접근성은 aria-label.
function withTip(node, text) {
  if (!text) return node;
  node.setAttribute('aria-label', sayPlain(text));
  let tip: any = null;
  const hide = () => { if (tip) { tip.remove(); tip = null; } };
  const show = () => {
    if (tip) return;
    tip = el('div', { class: 'hover-tip', role: 'tooltip', say: text });
    document.body.append(tip);
    const r = node.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(r.left, window.innerWidth - tip.offsetWidth - 8)) + 'px';
    tip.style.top = (r.bottom + 6) + 'px';
    window.addEventListener('scroll', hide, { once: true, capture: true });
  };
  node.addEventListener('mouseenter', show);
  node.addEventListener('mouseleave', hide);
  node.addEventListener('focus', show);
  node.addEventListener('blur', hide);
  return node;
}

// 앵커에 붙는 팝오버 — 아래 공간이 모자라면 **위로 뒤집는다**(하단 플로팅 바처럼 화면 바닥에 붙은 앵커용).
//  스타일은 대시보드 팝오버(.dash-pop / .dash-pop-panel)를 그대로 쓴다 — 화면마다 다른 팝오버가 되지 않게.
// 앵커가 얹힌 «층» 위로 팝오버를 올린다. 팝오버는 body 에 붙으므로 body 에서 겨루는 상대는 앵커의 **가장 바깥** z-index 조상
//  (프로젝트 창 .pjv-pm-back · 허브 도구 창 · 태스크 창 등 210~220)이다. .dash-pop 기본값(80)이 그보다 낮으면 팝오버가 제 앵커의
//  창 밑에 깔려 안 보였다(프로젝트 창 안 [공유]). 앵커가 그런 층에 없으면 아무것도 바꾸지 않는다 — 지금 보이는 화면은 그대로다.
//  중첩 서브메뉴(.dash-submenu)도 같은 식으로 부모 팝오버 위에 선다.
function liftOverAnchorLayer(anchor: Element, panel: HTMLElement): void {
  panel.style.zIndex = '';
  let z = NaN;
  for (let n: Element | null = anchor; n && n !== document.body; n = n.parentElement) {
    const v = parseInt(getComputedStyle(n).zIndex, 10);
    if (!Number.isNaN(v)) z = v;   // 바깥으로 갈수록 덮어써 — 마지막에 남는 게 가장 바깥 층
  }
  const own = parseInt(getComputedStyle(panel).zIndex, 10);
  if (!Number.isNaN(z) && (Number.isNaN(own) || z >= own)) panel.style.zIndex = String(z + 1);
}

function anchoredPopover(anchor: any, panel: any): () => void {
  document.querySelectorAll('.dash-pop').forEach((n) => n.remove());
  panel.classList.add('dash-pop');
  document.body.append(panel);
  liftOverAnchorLayer(anchor, panel);
  const r = anchor.getBoundingClientRect();
  const pw = panel.offsetWidth || 264, ph = panel.offsetHeight || 240;
  const below = window.innerHeight - r.bottom - 8;
  panel.style.left = Math.max(8, Math.min(r.left, window.innerWidth - pw - 8)) + 'px';
  // 위로 뒤집을 땐 여백을 넉넉히(12) — 앵커가 하단 플로팅 바 '안'에 있으면 6px 로는 바의 패딩과 겹쳐 보인다.
  panel.style.top = (below >= ph || below >= r.top ? r.bottom + 6 : Math.max(8, r.top - ph - 12)) + 'px';
  const close = () => {
    panel.remove();
    document.removeEventListener('mousedown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', onBlur);
  };
  const onDoc = (e: any) => { if (!panel.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e: any) => { if (e.key === 'Escape') close(); };
  // ⚠ **iframe 위에서 열린 팝오버**(세션 화면의 터미널·앱 프레임)는 위 mousedown 만으로는 안 닫힌다 — focusMovedIntoFrame 머리말.
  const onBlur = () => { if (focusMovedIntoFrame()) close(); };
  setTimeout(() => {
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
  }, 0);
  return close;
}

// 떠 있는 레이어의 '바깥 클릭'에서 **프레임 안을 누른 것**을 알아보는 자리 — window blur 에서 부른다.
//  프레임 안을 누르면 그 mousedown 은 프레임 문서로 가고 이 문서엔 아예 오지 않는다(#1744 신고: "영역 밖을 눌러도 안 닫혀").
//  새 셸은 본문 대부분이 프레임(앱 액자·세션 터미널)이라, 이걸 안 보는 메뉴는 빈 사이드바를 찾아 눌러야만 닫힌다(#3870 워크스페이스 메뉴).
//  프레임이 포커스를 가져가면 window blur 가 뜨고 그때 activeElement 가 그 프레임이 된다 — 그 경우에만 참이다.
//  (앱 전환·탭 전환도 blur 를 내지만 그땐 activeElement 가 그대로라, 돌아왔을 때 메뉴가 사라져 있지 않다.)
//  데스크톱 앱의 곁칸 웹은 iframe 이 아니라 <webview> 라(#1829) 함께 본다.
function focusMovedIntoFrame(): boolean {
  const tag = document.activeElement?.tagName;
  return tag === 'IFRAME' || tag === 'WEBVIEW';
}

// ── 모달이 들어오고 나가는 법(Emil 레퍼런스 안 10) ─────────────────────────────────────────
//  CSS(05-admin.css)가 들어올 때 240ms · 나갈 때 190ms 의 opacity/scale 전환을 맡고, 여기 두 함수는 «언제 붙이고 언제 떼나» 만 정한다.
//  방금 한 조작이 키보드였나 — 키보드로 열고 닫는 창은 전환 없이 서고 사라진다(Esc 를 누른 손은 이미 다음 일을 한다).
let keyed = false;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', () => { keyed = true; }, true);
  window.addEventListener('pointerdown', () => { keyed = false; }, true);
}
/** document.body.append(back) **직전에** 부른다. 초점은 지금처럼 붙인 그 틱에 준다 — 전환이 끝나기를 기다리지 않는다. */
function openOverlay(back: HTMLElement): void { if (keyed) back.classList.add('ov-instant'); }
/** back.remove() **대신** 부른다 — 마우스로 닫으면 190ms 에 걸쳐 나가고, 키보드로 닫으면 바로 뗀다.
 *  나가는 동안 그 창은 누름도 초점도 받지 않는다(inert · pointer-events: none) — 뒤 화면은 닫는 그 순간부터 쓸 수 있다. */
function closeOverlay(back: HTMLElement): void {
  if (keyed || !back.isConnected) { back.remove(); return; }
  back.classList.remove('ov-instant');
  back.classList.add('closing');
  back.inert = true;
  if (!(parseFloat(getComputedStyle(back).transitionDuration) > 0)) { back.remove(); return; }   // 전환이 꺼져 있다(움직임 줄이기) → 바로
  const done = (): void => { clearTimeout(t); back.remove(); };
  const t = window.setTimeout(done, 260);   // transitionend 를 못 받았을 때의 안전장치
  back.addEventListener('transitionend', (e) => { if (e.target === back && e.propertyName === 'opacity') done(); });
}

export {
  anchoredPopover,
  liftOverAnchorLayer,
  closeOverlay,
  focusMovedIntoFrame,
  infoPop,
  openOverlay,
  toast,
  withTip,
};
