// Shared moving selection for phone segments, including controls rebuilt on change.
const GROUPS = '.v2-seg,.v2me-nav,.shx-tabs,.v2-omni-tabs,.aj-tabs,.aj-seg,.cxr-seg,.ag-seg,.cn-seg,.seg-tabs,.v2-bld-seg,.v2-trash-seg';
const installed = new WeakSet<Document>();
type Rect = { x: number; y: number; width: number; height: number; selection: number };

export function installSelectionMotion(doc: Document): void {
  if (installed.has(doc)) return;
  installed.add(doc);
  const win = doc.defaultView;
  if (!win) return;
  const phone = win.matchMedia('(max-width: 640px)');
  const reduce = win.matchMedia('(prefers-reduced-motion: reduce)');
  const previous = new Map<string, Rect>();
  let pending = 0;
  function paint(): void {
    pending = 0;
    const seen = new Map<string, number>();
    for (const group of doc.querySelectorAll<HTMLElement>(GROUPS)) {
      const selected = [...group.children].find((node): node is HTMLElement => node instanceof win!.HTMLElement
        && (node.getAttribute('aria-checked') === 'true' || node.getAttribute('aria-selected') === 'true' || node.classList.contains('on') || node.classList.contains('active') || node.classList.contains('is-on')));
      let indicator = group.querySelector<HTMLElement>(':scope > .lv-selection-indicator');
      if (!phone.matches || !selected || !group.getClientRects().length) { if (indicator && !indicator.hidden) indicator.hidden = true; continue; }
      const stem = group.getAttribute('aria-label') || [...group.classList].filter((c) => c !== 'lv-selection-motion').join('.');
      const n = seen.get(stem) || 0; seen.set(stem, n + 1);
      const key = stem + ':' + n;
      const gr = group.getBoundingClientRect(), sr = selected.getBoundingClientRect();
      const rect = { x: sr.left, y: sr.top, width: sr.width, height: sr.height, selection: [...group.children].filter((n) => !n.classList.contains('lv-selection-indicator')).indexOf(selected) };
      const before = previous.get(key);
      if (!group.classList.contains('lv-selection-motion')) group.classList.add('lv-selection-motion');
      if (!indicator) { indicator = doc.createElement('div'); indicator.className = 'lv-selection-indicator'; indicator.setAttribute('aria-hidden', 'true'); group.prepend(indicator); }
      if (indicator.hidden) indicator.hidden = false;
      indicator.style.cssText = `left:${sr.left - gr.left + group.scrollLeft}px;top:${sr.top - gr.top + group.scrollTop}px;width:${sr.width}px;height:${sr.height}px`;
      if (before && before.selection !== rect.selection && !reduce.matches && (Math.abs(before.x - rect.x) > .5 || Math.abs(before.y - rect.y) > .5 || Math.abs(before.width - rect.width) > .5)) {
        indicator.getAnimations().forEach((animation) => animation.cancel());
        indicator.animate([
          { transform: `translate(${before.x - rect.x}px,${before.y - rect.y}px) scale(${before.width / Math.max(1, rect.width)},${before.height / Math.max(1, rect.height)})` },
          { transform: 'none' },
        ], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
      previous.set(key, rect);
    }
  }
  const schedule = (): void => { if (!pending) pending = win!.requestAnimationFrame(paint); };
  new win.MutationObserver(schedule).observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected', 'aria-checked', 'class', 'hidden'] });
  win.addEventListener('resize', schedule);
  phone.addEventListener('change', schedule);
  schedule();
}
