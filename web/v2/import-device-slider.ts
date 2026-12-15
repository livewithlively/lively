/** A persistent decorative plate; only pointer selection moves it between tabs. */
export function mountDeviceSlider(track: HTMLElement): { place(pointer?: boolean, settle?: boolean): void; destroy(): void } {
  const plate = document.createElement('span');
  plate.className = 'cnh-device-plate';
  plate.setAttribute('aria-hidden', 'true');
  plate.hidden = true;
  track.prepend(plate);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let animation: Animation | undefined;
  let geometry = '';
  let destroyed = false;
  const place = (pointer = false, settle = false): void => {
    if (destroyed) return;
    const tab = track.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!tab) { animation?.cancel(); plate.hidden = true; geometry = ''; return; }
    // Batch reads before scroll/style writes. On interruption sample the rendered plate,
    // not the old destination, so rapid clicks continue from what is on screen.
    const before = plate.hidden ? null : plate.getBoundingClientRect();
    const target = tab.getBoundingClientRect();
    const bounds = track.getBoundingClientRect();
    const left = target.left - bounds.left + track.scrollLeft - track.clientLeft, width = target.width;
    const next = `${left}:${width}`;
    const easing = getComputedStyle(track).getPropertyValue('--ease-in-out').trim();
    const previousScroll = track.scrollLeft;
    let scroll = previousScroll;
    if (target.left < bounds.left + 6) scroll -= bounds.left + 6 - target.left;
    else if (target.right > bounds.right - 6) scroll += target.right - bounds.right + 6;
    track.scrollLeft = scroll;
    if (next === geometry && !settle) return;
    geometry = next;
    animation?.cancel();
    plate.hidden = false;
    plate.style.left = `${left}px`;
    plate.style.width = `${width}px`;
    if (pointer && before?.width && width && !motion.matches && typeof plate.animate === 'function') {
      animation = plate.animate([
        { transform: `translateX(${before.left - target.left + track.scrollLeft - previousScroll}px) scaleX(${before.width / target.width})` },
        { transform: 'none' },
      ], { duration: 200, easing: easing || 'cubic-bezier(.77, 0, .175, 1)' });
    }
  };
  const settle = (): void => place(false, true);
  const resize = new ResizeObserver(settle);
  resize.observe(track);
  window.addEventListener('resize', settle);
  motion.addEventListener('change', settle);
  void document.fonts.ready.then(settle);
  return { place, destroy() { destroyed = true; animation?.cancel(); resize.disconnect(); window.removeEventListener('resize', settle); motion.removeEventListener('change', settle); } };
}
