import { el } from '@lively/ui';

export function deviceTabSlider(row: HTMLElement) {
  const plate = el('span', { class: 'cnh-device-plate', 'aria-hidden': 'true', hidden: '' }) as HTMLElement;
  row.prepend(plate);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let active: HTMLElement | null = null;
  let animation: Animation | undefined;
  let left = 0, width = 0;
  function align(previous?: DOMRect) {
    if (!active || !row.isConnected || !row.clientWidth) { animation?.cancel(); plate.hidden = true; return; }
    const selected = active.getBoundingClientRect();
    const x = selected.left - row.getBoundingClientRect().left - row.clientLeft;
    if (!plate.hidden && x === left && selected.width === width) return;
    animation?.cancel();
    left = x; width = selected.width;
    plate.hidden = false;
    plate.style.left = `${left}px`;
    plate.style.width = `${width}px`;
    if (!previous || !width || reduceMotion.matches || typeof plate.animate !== 'function') return;
    animation = plate.animate([
      { transform: `translateX(${previous.left - selected.left}px) scaleX(${previous.width / width})` },
      { transform: 'translateX(0) scaleX(1)' },
    ], { duration: 200, easing: 'cubic-bezier(.77, 0, .175, 1)' });
  }
  const observer = new ResizeObserver(() => align());
  observer.observe(row);
  const stopMotion = () => animation?.cancel();
  reduceMotion.addEventListener('change', stopMotion);
  return {
    beforePointerSelection: () => plate.hidden || reduceMotion.matches ? undefined : plate.getBoundingClientRect(),
    select(next: HTMLElement | null, previous?: DOMRect) {
      if (active !== next) {
        if (active) observer.unobserve(active);
        active = next;
        if (active) observer.observe(active);
        if (!previous) stopMotion();
      }
      align(previous);
    },
    destroy() {
      stopMotion();
      observer.disconnect();
      reduceMotion.removeEventListener('change', stopMotion);
    },
  };
}
