// lib/selection-motion.ts: 선택 탭의 움직이는 선택 표시(#6920). 화면마다 따로 그리던 선택 표시를 하나로 모은다.
//  모양은 public/styles/91-controls.css 가 정하고, 여기는 표시의 자리 · 미끄러짐 · 손가락으로 끌어 고르기를 맡는다.
//  ⚠ 두 목록은 91-controls.css 의 목록과 같아야 한다(scripts/selection-motion-runtime.test.mjs 가 맞춰 본다).
import { NativeSegments } from './native-segment.js';
/** 화면 폭과 상관없이 선택 탭으로 서는 묶음 */
export const SEGMENTS = ['v2-omni-tabs', 'aj-seg', 'ag-tabs', 'shx-tabs', 'shx-seg', 'shx-fchips', 'cxr-seg', 'st-sg', 'v2ac-tabs', 'v2-trash-seg', 'v2-bin-chips', 'cnh-fchips',
  'pjv-gt-scales', 'dash-wh-chips', 'pn-tk-seg', 'dlv-seg', 'pjh-seg', 'dmx-seg', 'tm-seg', 'pjv-groupseg', 'v2-bld-seg', 'cn-seg', 'ag-seg', 'v2set-seg', 'v2set-nav', 'v2-product-views'];
/** 휴대폰에서만 선택 탭으로 서는 묶음 — 컴퓨터에서는 쪽을 가르는 밑줄 탭이거나 세로 목록이다. */
export const PHONE_SEGMENTS = ['aj-tabs', 'st-tabs', 'seg-tabs'];
const cls = (names: string[]): string => names.map((n) => '.' + n).join(',');
const ON = '.on,.is-on,.active,[aria-selected="true"],[aria-checked="true"],[aria-pressed="true"],[aria-current="true"]';
const installed = new WeakSet<Document>();
type Rect = { x: number; y: number; width: number; height: number; selection: number };

export function installSelectionMotion(doc: Document): void {
  if (installed.has(doc)) return;
  installed.add(doc);
  const win = doc.defaultView;
  if (!win) return;
  const phone = win.matchMedia('(max-width: 640px)');
  const reduce = win.matchMedia('(prefers-reduced-motion: reduce)');
  const always = cls(SEGMENTS), every = always + ',' + cls(PHONE_SEGMENTS);
  const previous = new Map<string, Rect>();
  const native = new NativeSegments(win);
  let pending = 0;
  let drag: { group: HTMLElement; id: number; x: number; moved: boolean } | null = null;
  const items = (group: HTMLElement): HTMLElement[] => ([...group.children] as HTMLElement[]).filter((n) => !n.matches('.lv-selection-indicator,.lv-native-seg') && n.matches('button,a,[role="tab"],[role="radio"]') && n.offsetWidth > 0);
  const mark = (group: HTMLElement): HTMLElement | null => group.querySelector<HTMLElement>(':scope > .lv-selection-indicator');
  const place = (el: HTMLElement, left: number, top: number, width: number, height: number): void => { el.style.cssText = `left:${left}px;top:${top}px;width:${width}px;height:${height}px`; };
  //  글이 길어 넘치면 먼저 여백을 줄이고, 그다음 글자를 줄인다. 그래도 넘치면(선택지가 아주 많을 때) 그 묶음만 옆으로 밀린다.
  function fit(group: HTMLElement): void {
    const key = group.clientWidth + ':' + group.textContent;
    if (group.dataset.lvFit === key) return;
    group.classList.remove('is-tight', 'is-tighter', 'is-long');
    for (const step of ['is-tight', 'is-tighter', 'is-long']) if (group.scrollWidth > group.clientWidth + 1) group.classList.add(step);
    group.dataset.lvFit = key;
  }
  function paint(): void {
    pending = 0;
    const seen = new Map<string, number>(), alive = new Set<HTMLElement>();
    //  선택 막대였다가 아니게 된 묶음(창을 넓힘)도 함께 본다 — 안 보면 막대 조각이 남는다.
    for (const group of doc.querySelectorAll<HTMLElement>(every + ',.lv-selection-motion')) {
      const wanted = group.matches(always) || (phone.matches && group.matches(every));
      const list = wanted && group.getClientRects().length ? items(group) : [];
      const selected = list.find((node) => node.matches(ON));
      let indicator = mark(group);
      if (!selected || list.length < 2) {
        if (indicator && !indicator.hidden) indicator.hidden = true;
        //  없는 클래스를 빼도 class 속성은 다시 쓰인다 — 관찰이 그걸 변화로 보고 매 프레임 다시 그리게 된다.
        if (group.classList.contains('lv-selection-motion')) group.classList.remove('lv-selection-motion');
        if (!wanted && group.dataset.lvFit) { group.classList.remove('is-tight', 'is-tighter', 'is-long'); delete group.dataset.lvFit; }
        continue;
      }
      if (!group.classList.contains('lv-selection-motion')) group.classList.add('lv-selection-motion');
      fit(group);
      if (drag?.group === group && drag.moved) continue;   // 끄는 동안은 손가락이 자리를 정한다
      const stem = group.getAttribute('aria-label') || [...group.classList].filter((c) => !/^(lv-|is-)/.test(c)).join('.');
      const n = seen.get(stem) || 0; seen.set(stem, n + 1);
      const key = stem + ':' + n;
      const gr = group.getBoundingClientRect(), sr = selected.getBoundingClientRect();
      const rect = { x: sr.left - gr.left + group.scrollLeft - group.clientLeft, y: sr.top - gr.top + group.scrollTop - group.clientTop, width: sr.width, height: sr.height, selection: list.indexOf(selected) };
      const before = previous.get(key);
      if (!indicator) { indicator = doc.createElement('div'); indicator.className = 'lv-selection-indicator'; indicator.setAttribute('aria-hidden', 'true'); group.prepend(indicator); }
      if (indicator.hidden) indicator.hidden = false;
      place(indicator, rect.x, rect.y, rect.width, rect.height);
      const moved = !!before && before.selection !== rect.selection;
      previous.set(key, rect);
      //  옆으로 밀리는 묶음은 고른 것이 가운데 오게 민다. 새로 그린 묶음은 늘 왼쪽 끝에서 시작해 고른 탭이 화면 밖에 있을 수 있다.
      if (group.classList.contains('is-long') && group.dataset.lvAt !== String(rect.selection)) {
        group.dataset.lvAt = String(rect.selection);
        group.scrollTo({ left: rect.x - (group.clientWidth - rect.width) / 2, behavior: moved && !reduce.matches ? 'smooth' : 'auto' });
      }
      if (native.on && phone.matches && !group.classList.contains('is-long')) {
        alive.add(group);
        native.sync(group, list, rect.selection, moved ? before!.selection : null, (index) => { const node = items(group)[index]; if (node && !node.matches(ON)) node.click(); schedule(); });
      }
      if (moved) slide(indicator, before!, rect);
    }
    if (native.on) native.sweep(alive);
  }
  //  옮겨 가는 동안 가운데에서 살짝 늘었다가 제 크기로 앉는다. 둥근 끝이 찌그러지지 않게 scale 이 아니라 자리와 폭을 움직인다.
  function slide(indicator: HTMLElement, from: Rect, to: Rect): void {
    indicator.getAnimations().forEach((animation) => animation.cancel());
    if (reduce.matches) return;
    const grow = Math.min(10, Math.abs(to.x - from.x) * .12);
    const at = (r: { x: number; y: number; width: number; height: number }): Keyframe => ({ left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px' });
    const mid = { x: (from.x + to.x) / 2 - grow / 2, y: (from.y + to.y) / 2, width: (from.width + to.width) / 2 + grow, height: to.height };
    indicator.classList.add('is-moving');
    const run = indicator.animate([{ ...at(from), easing: 'cubic-bezier(.4,0,.7,.6)' }, { ...at(mid), offset: .42, easing: 'cubic-bezier(.2,.7,.25,1)' }, at(to)], { duration: 340 });
    const settle = (): void => indicator.classList.remove('is-moving');
    run.finished.then(settle, settle);
  }
  const schedule = (): void => { if (!pending) pending = win!.requestAnimationFrame(paint); };

  // ── 손가락으로 끌어 고르기 — 애플의 선택 탭처럼 표시를 쥐고 옮기면 놓은 자리의 것이 골라진다. ──
  const nearest = (group: HTMLElement, x: number): HTMLElement | undefined => items(group).map((node) => { const r = node.getBoundingClientRect(); return { node, d: Math.abs(r.left + r.width / 2 - x) }; }).sort((a, b) => a.d - b.d)[0]?.node;
  doc.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const group = (e.target as Element | null)?.closest?.<HTMLElement>('.lv-selection-motion');
    if (!group || !(e.target as Element).closest(ON) || group.scrollWidth > group.clientWidth + 1) return;
    drag = { group, id: e.pointerId, x: e.clientX, moved: false };
    group.classList.add('is-pressing');
  }, { passive: true });
  doc.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { group } = drag, indicator = mark(group);
    if (!indicator || (!drag.moved && Math.abs(e.clientX - drag.x) < 6)) return;
    if (!drag.moved) { drag.moved = true; try { group.setPointerCapture(e.pointerId); } catch { /* 이미 뗀 손가락 */ } }
    const target = nearest(group, e.clientX);
    if (!target) return;
    const gr = group.getBoundingClientRect(), tr = target.getBoundingClientRect(), list = items(group);
    const lo = list[0].getBoundingClientRect().left, hi = list[list.length - 1].getBoundingClientRect().right;
    const left = Math.max(lo, Math.min(hi - tr.width, e.clientX - tr.width / 2));
    place(indicator, left - gr.left - group.clientLeft, tr.top - gr.top - group.clientTop, tr.width, tr.height);
  }, { passive: true });
  const drop = (e: PointerEvent, pick: boolean): void => {
    if (!drag || e.pointerId !== drag.id) return;
    const { group, moved } = drag;
    drag = null;
    group.classList.remove('is-pressing');
    if (!moved) return;
    //  끈 뒤에 따라오는 클릭은 처음 누른 단추의 것이라 버리고, 놓은 자리의 것을 대신 누른다.
    const swallow = (c: Event): void => { if (c.isTrusted) { c.stopPropagation(); c.preventDefault(); } };
    group.addEventListener('click', swallow, { capture: true, once: true });
    win!.setTimeout(() => group.removeEventListener('click', swallow, true), 60);
    const target = pick ? nearest(group, e.clientX) : undefined;
    if (target && !target.matches(ON)) target.click();
    schedule();
  };
  doc.addEventListener('pointerup', (e) => drop(e, true));
  doc.addEventListener('pointercancel', (e) => drop(e, false));

  new win.MutationObserver(schedule).observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected', 'aria-checked', 'aria-pressed', 'aria-current', 'class', 'hidden'] });
  win.addEventListener('resize', schedule);
  phone.addEventListener('change', schedule);
  doc.fonts?.ready.then(schedule, () => undefined);
  schedule();
}
