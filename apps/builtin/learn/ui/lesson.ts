// 시작하기의 단계 하나(#6917).
//  짧은 영상 한 편을 장면마다 한 문장씩 넘겨 본다. 영상에는 자막이 없고, 지금 장면의 글이 영상 아래에 크게 선다(clip-slides.ts).
//  끝까지 보면 본 단계로 남는다(이 브라우저에만, progress.ts). 끝 카드에서 실제 화면을 열거나 다음 단계로 간다.
//  같은 내용을 글로 읽고 싶으면 아래의 「글로 보기」를 펼친다.
import { el, replaceKids } from '@lively/ui';
import { CLIP_SLIDES, type ClipSlide } from './clip-slides.js';
import { deckOf } from './deck.js';
import type { GuideEnv } from './env.js';
import { LESSONS, lessonOf, lessonOrder, type Lesson } from './guide-content.js';
import { guideIcon } from './icon.js';
import { clipPoster, clipVideo, onRelease, pauseWhenHidden, reducedMotion } from './media.js';
import { endCard, moreLinks, showPage, textFold } from './parts.js';
import { isDone, setDone } from './progress.js';
import { renderGuideDoc } from './render.js';
import { guideHrefOf } from './route.js';

const hrefOf = (id: string): string => guideHrefOf({ view: 'start', slug: id });

/** 그 영상의 장면들. 시간표가 없으면 영상 전체를 한 장면으로 본다. */
function slidesOf(lesson: Lesson): ClipSlide[] {
  const list = CLIP_SLIDES[lesson.clip.name];
  return list && list.length ? list : [{ t0: 0, t1: lesson.clip.seconds, say: lesson.goal }];
}

/** 단계 한 장. go — 주소를 바꾼다(다음 단계로 갈 때 쓴다). */
export function lessonView(env: GuideEnv, lesson: Lesson, go: (href: string) => void): HTMLElement {
  const order = lessonOrder();
  const at = order.indexOf(lesson.id);
  const next = at < order.length - 1 ? lessonOf(order[at + 1]) : null;
  const slides = slidesOf(lesson);
  const last = slides.length - 1;
  const still = reducedMotion();

  const video = clipVideo(lesson.clip.name, lesson.clip.label, 'gl-video');
  const stage = el('div', { class: 'gl-stage' }, video);
  let broken = false;

  const end = endCard({
    nextKind: next ? '다음 단계' : LESSONS.length + '단계를 모두 봤습니다',
    nextTitle: next ? next.title : '첫 화면으로',
    pic: next ? el('img', { src: clipPoster(next.clip.name), alt: '', decoding: 'async' }) : null,
    onNext: () => { setDone(lesson.id, true); go(next ? hrefOf(next.id) : '#/learn'); },
    onAgain: () => pick(0),
    acts: [lesson.tryIt && env.shell ? el('a', { class: 'gd-btn is-primary gl-try', href: lesson.tryIt.href }, guideIcon('open', 'gd-btn-ic'), el('span', { text: lesson.tryIt.label })) : null],
  });

  const play = (): void => { void video.play().catch(() => { /* 브라우저가 막으면 단추로 튼다 */ }); };
  const idxAt = (t: number): number => { for (let k = 0; k < slides.length; k++) if (t < slides[k].t1) return k; return last; };
  /** 영상의 지금 시각에 맞춰 장면과 막대를 그린다. */
  const paint = (): void => {
    const t = video.currentTime || 0, k = idxAt(t), s = slides[k];
    deck.show(k, (t - s.t0) / Math.max(0.01, s.t1 - s.t0));
  };
  let raf = 0;
  const loop = (): void => {
    paint();
    if (video.paused === false && !video.ended && deck.root.isConnected) raf = requestAnimationFrame(loop);
  };
  const finish = (): void => {
    video.pause();
    deck.show(last, 1);
    deck.finish(true);
    setDone(lesson.id, true);
    markDone();
  };
  const pick = (i: number): void => {
    deck.finish(false);
    if (broken) { deck.show(i, 1); return; }
    if (still) { video.pause(); video.currentTime = Math.max(0, slides[i].t1 - 0.1); deck.show(i, 1); return; }
    video.currentTime = slides[i].t0 + 0.02;
    deck.show(i, 0);
    play();
  };
  const toggle = (): void => {
    if (broken) return;
    if (video.ended) pick(0);
    else if (video.paused) { deck.finish(false); play(); } else video.pause();
  };
  const deck = deckOf({ label: lesson.clip.label, says: slides.map((s) => s.say), stage, end, onPick: pick, onEnd: finish, onToggle: toggle });

  video.addEventListener('play', () => { deck.playing(true); cancelAnimationFrame(raf); loop(); });
  video.addEventListener('pause', () => deck.playing(false));
  video.addEventListener('seeked', () => { if (!still) paint(); });
  video.addEventListener('ended', finish);
  video.addEventListener('click', toggle);
  video.addEventListener('error', () => {
    //  영상을 받지 못했다. 사진을 세우고 글만 넘겨 본다.
    broken = true;
    replaceKids(stage, el('img', { class: 'gl-video', src: clipPoster(lesson.clip.name), alt: lesson.clip.label }));
    deck.root.classList.add('is-still');
    deck.playing(false);
  });
  onRelease(deck.root, () => cancelAnimationFrame(raf));
  pauseWhenHidden(video);

  const steps = order.map((id) => ({ href: hrefOf(id), label: lessonOf(id)?.title || id, on: id === lesson.id, done: isDone(id) }));
  const doc = renderGuideDoc(lesson.md, { shell: env.shell });
  const root = showPage({
    no: (at + 1) + '단계', title: lesson.title, stepsLabel: '단계 ' + LESSONS.length + '개', steps, deck: deck.root,
    text: textFold(doc.body, moreLinks(lesson.more)),
  });
  /** 차례 점에 본 표시를 단다. */
  const markDone = (): void => {
    const a = root.querySelectorAll('.gd-show-step')[at] as HTMLElement | undefined;
    if (!a || a.classList.contains('is-done')) return;
    a.classList.add('is-done');
    replaceKids(a, guideIcon('check', 'gd-show-step-ic'));
  };

  deck.show(0, 0);
  if (still) pick(0); else play();
  return root;
}
