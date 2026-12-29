// 가이드의 움직이는 화면(짧은 영상)과 그 사진(#6917).
//  영상은 소리와 자막이 없다. 자막은 가이드가 영상 아래에 글로 적는다(clip-slides.ts).
//  파일은 문서 기준 상대경로(media/guide/…)다. 미리보기 주소(/preview/<id>/ui/)에서도 같은 자리를 가리킨다.
import { el } from '@lively/ui';

const BASE = 'media/guide/';
export const clipSrc = (name: string): string => BASE + name + '.mp4';
export const clipPoster = (name: string): string => BASE + name + '.jpg';
/** 앱 화면 사진. 앱 화면에서 고른 앱 옆에 선다. */
export const appShot = (id: string): string => BASE + 'app-' + id + '.jpg';

export function lengthText(seconds: number): string {
  const m = Math.floor(seconds / 60), s = Math.round(seconds % 60);
  return m ? m + '분' + (s ? ' ' + s + '초' : '') : s + '초';
}

/** «움직임 줄이기» 를 켠 사람인가. 그런 사람에게는 영상이 스스로 돌지 않는다. */
export const reducedMotion = (): boolean => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

// ── 화면을 갈아 그릴 때 걷을 것 ──
const offs = new WeakMap<Element, Array<() => void>>();
/** 그 요소가 화면에서 내려갈 때 부를 것(문서에 건 듣개 · 지켜보기 · 그리기 예약)을 맡긴다. */
export function onRelease(node: HTMLElement, off: () => void): void {
  node.setAttribute('data-live', '');
  const list = offs.get(node) || [];
  list.push(off);
  offs.set(node, list);
}
/** 그 나무 아래에서 돌던 영상을 멈추고, 맡아 둔 것을 걷는다. 화면을 갈아 그리기 전에 부른다. */
export function releaseClips(root: Element): void {
  for (const v of Array.from(root.querySelectorAll('video'))) {
    try { v.pause(); } catch { /* 이미 떼어 낸 영상 */ }
  }
  for (const n of Array.from(root.querySelectorAll('[data-live]'))) {
    for (const off of offs.get(n) || []) { try { off(); } catch { /* 이미 걷었다 */ } }
    offs.delete(n);
  }
}

/** 짧은 영상 한 편의 영상 요소. 소리 없이, 화면 안에서 돈다. */
export function clipVideo(name: string, label: string, cls: string): HTMLVideoElement {
  const v = el('video', { class: cls, src: clipSrc(name), poster: clipPoster(name), preload: 'auto', 'aria-label': label }) as HTMLVideoElement;
  v.muted = true; v.playsInline = true;
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  return v;
}

/** 화면에서 벗어나면 멈추고, 돌아오면 이어 돈다(스스로 멈춘 것만 다시 튼다). */
export function pauseWhenHidden(v: HTMLVideoElement): void {
  if (typeof IntersectionObserver === 'undefined') return;
  let held = false;
  const io = new IntersectionObserver((es) => {
    for (const e of es) {
      if (!e.isIntersecting) { if (v.paused === false) { held = true; v.pause(); } }
      else if (held) { held = false; void v.play().catch(() => { /* 브라우저가 막으면 단추로 튼다 */ }); }
    }
  }, { threshold: [0, 0.2] });
  io.observe(v);
  onRelease(v, () => io.disconnect());
}
