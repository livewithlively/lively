// 가이드의 움직이는 화면(짧은 영상)과 화면 사진(#6917).
//  영상은 소리가 없다. 화면에 보일 때만 스스로 돌고, 벗어나면 멈춘다. «움직임 줄이기» 를 켠 사람에게는 스스로 돌지 않는다.
//  파일은 문서 기준 상대경로(media/guide/…)다. 미리보기 주소(/preview/<id>/ui/)에서도 같은 자리를 가리킨다.
//  파일을 받지 못하면 그 자리를 비우지 않고 사진(포스터)만 남긴다. 사진도 없으면 칸을 숨긴다.
import { el } from '@lively/ui';
import { guideIcon } from './icon.js';

export interface ClipSpec { name: string; label: string; seconds: number }

const BASE = 'media/guide/';
export const clipSrc = (name: string): string => BASE + name + '.mp4';
export const clipPoster = (name: string): string => BASE + name + '.jpg';
export const shotSrc = (name: string): string => BASE + name + '.webp';

export function lengthText(seconds: number): string {
  const m = Math.floor(seconds / 60), s = Math.round(seconds % 60);
  return m ? m + '분' + (s ? ' ' + s + '초' : '') : s + '초';
}

const reduced = (): boolean => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

const watchers = new WeakMap<Element, IntersectionObserver>();
/** 그 나무 아래에서 돌던 영상을 멈추고 지켜보기를 끝낸다. 화면을 갈아 그리기 전에 부른다. */
export function releaseClips(root: Element): void {
  for (const v of Array.from(root.querySelectorAll('video'))) {
    try { v.pause(); } catch { /* 이미 떼어 낸 영상 */ }
    watchers.get(v)?.disconnect();
    watchers.delete(v);
  }
}

/** 짧은 영상 한 편. 창 모양 테두리 안에 선다. */
export function clipFrame(spec: ClipSpec, opts: { autoplay?: boolean; onBig?: () => void } = {}): HTMLElement {
  const video = el('video', { class: 'gd-clip-v', src: clipSrc(spec.name), poster: clipPoster(spec.name), preload: 'metadata', 'aria-label': spec.label }) as HTMLVideoElement;
  video.muted = true; video.loop = true; video.playsInline = true;
  video.setAttribute('playsinline', ''); video.setAttribute('muted', '');
  const btn = el('button', { class: 'gd-clip-btn', type: 'button' });
  const bar = el('span', { class: 'gd-clip-prog', 'aria-hidden': 'true' }, el('i'));
  //  글 옆의 영상은 작다. 크게 볼 길이 있으면(새 셸의 영상 창) 단추를 세운다.
  const big = opts.onBig ? el('button', { class: 'gd-clip-big', type: 'button', 'aria-label': '영상 크게 보기' }, guideIcon('expand', 'gd-clip-big-ic'), el('span', { text: '크게 보기' })) : null;
  big?.addEventListener('click', () => { video.pause(); opts.onBig?.(); });
  const root = el('figure', { class: 'gd-clip' },
    el('div', { class: 'gd-clip-stage' }, video, btn, big, bar),
    el('figcaption', { class: 'gd-clip-cap' }, el('span', { text: spec.label }), el('span', { class: 'gd-clip-len', text: lengthText(spec.seconds) + ' · 소리 없음' })));
  let wanted = opts.autoplay !== false && !reduced();
  const paint = (): void => {
    const playing = !video.paused && !video.ended;
    root.classList.toggle('is-playing', playing);
    btn.replaceChildren(guideIcon(playing ? 'stop' : 'play', 'gd-clip-ic'));
    btn.setAttribute('aria-label', playing ? '영상 멈추기' : '영상 재생');
  };
  const play = (): void => { void video.play().catch(() => { /* 브라우저가 막으면 단추로 튼다 */ }); };
  btn.addEventListener('click', () => { if (video.paused) { wanted = true; play(); } else { wanted = false; video.pause(); } });
  video.addEventListener('click', () => btn.click());
  video.addEventListener('play', paint); video.addEventListener('pause', paint);
  video.addEventListener('timeupdate', () => { const d = video.duration || spec.seconds; (bar.firstElementChild as HTMLElement).style.width = Math.min(100, (video.currentTime / d) * 100) + '%'; });
  video.addEventListener('error', () => {
    //  영상을 받지 못했다. 사진만 남긴다.
    const img = el('img', { class: 'gd-clip-v', src: clipPoster(spec.name), alt: spec.label }) as HTMLImageElement;
    img.addEventListener('error', () => { root.hidden = true; });
    video.replaceWith(img); btn.remove(); bar.remove(); big?.remove();
    root.classList.add('is-still');
  });
  if (typeof IntersectionObserver !== 'undefined') {
    const io = new IntersectionObserver((es) => {
      for (const e of es) { if (e.isIntersecting && e.intersectionRatio >= 0.5) { if (wanted) play(); } else video.pause(); }
    }, { threshold: [0, 0.5, 1] });
    io.observe(video);
    watchers.set(video, io);
  }
  paint();
  return root;
}

/** 화면 사진 한 장. 창 모양 테두리 안에 선다. 받지 못하면 칸을 숨긴다. */
export function shotFrame(name: string, alt: string, caption?: string): HTMLElement {
  const img = el('img', { class: 'gd-shot-img', src: shotSrc(name), alt, loading: 'lazy', decoding: 'async' }) as HTMLImageElement;
  const root = el('figure', { class: 'gd-shot' }, el('div', { class: 'gd-shot-stage' }, img), caption ? el('figcaption', { class: 'gd-shot-cap', text: caption }) : null);
  img.addEventListener('error', () => { root.hidden = true; });
  return root;
}
