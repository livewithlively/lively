// 사용 가이드의 첫 화면(#6917).
//  글은 제목과 단추뿐이고, 나머지는 그림이다. 위에서부터: 다음에 볼 단계의 영상이 도는 큰 무대 → 단계 여덟 개의 화면 사진 →
//  원리 다섯 장의 그림 → 앱 아이콘 모음과 안내 영상 세 편. 설명서와 「하고 싶은 일」은 찾기 칸에서 닿는다(app.ts).
import { el } from '@lively/ui';
import { filmOf, type GuideEnv } from './env.js';
import { PRODUCT_CARDS, CONCEPTS, LESSONS, TRACKS, lessonOf, lessonOrder, type Lesson } from './guide-content.js';
import { guideIcon } from './icon.js';
import { clipPoster, clipVideo, lengthText, pauseWhenHidden, reducedMotion } from './media.js';
import { conceptCard } from './pages.js';
import { filmCard, tile } from './parts.js';
import { doneCount, firstUndone, isDone } from './progress.js';
import { guideHrefOf } from './route.js';

const lessonHref = (id: string): string => guideHrefOf({ view: 'start', slug: id });

/** 단계 하나의 사진 카드. 번호와 길이는 사진 위에, 제목은 아래에 선다. */
function stepCard(l: Lesson, n: number, total: number): HTMLElement {
  const ok = isDone(l.id);
  return el('a', { class: 'gh-step' + (ok ? ' is-done' : ''), href: lessonHref(l.id), style: '--p:' + Math.round(100 - ((n - 1) / Math.max(1, total - 1)) * 100) + '%' },
    el('span', { class: 'gh-step-pic' },
      el('img', { src: clipPoster(l.clip.name), alt: '', loading: 'lazy', decoding: 'async' }),
      el('span', { class: 'gh-step-n', 'aria-hidden': 'true' }, ok ? guideIcon('check', 'gh-step-ic') : String(n)),
      el('span', { class: 'gh-step-len', text: lengthText(l.clip.seconds) })),
    el('b', { class: 'gh-step-t', text: l.title }),
    ok ? el('span', { class: 'gd-sr', text: '본 단계' }) : null);
}

export function homeView(env: GuideEnv): HTMLElement {
  const order = lessonOrder();
  const done = doneCount(order);
  const nextId = firstUndone(order);
  const next = lessonOf(nextId || order[0]) || LESSONS[0];
  const nth = order.indexOf(next.id) + 1;
  const seconds = LESSONS.reduce((s, l) => s + l.clip.seconds, 0);

  //  무대: 다음에 볼 단계의 영상이 소리 없이 돈다. 누르면 그 단계로 간다.
  const video = clipVideo(next.clip.name, next.clip.label, 'gh-hero-v');
  video.loop = true;
  video.addEventListener('error', () => { video.replaceWith(el('img', { class: 'gh-hero-v', src: clipPoster(next.clip.name), alt: '' })); });
  if (!reducedMotion()) { video.autoplay = true; video.setAttribute('autoplay', ''); pauseWhenHidden(video); }

  const hero = el('section', { class: 'gh-hero' },
    el('div', { class: 'gh-hero-t' },
      el('h1', { class: 'gd-h1', text: '사용 가이드' }),
      el('p', { class: 'gh-lead', text: '짧은 영상 ' + LESSONS.length + '편을 넘겨 보며 익힙니다. 모두 합쳐 약 ' + Math.round(seconds / 60) + '분입니다.' }),
      el('a', { class: 'gh-start', href: lessonHref(next.id) },
        guideIcon('play', 'gh-start-ic'),
        el('span', { text: !nextId ? '처음부터 다시 보기' : done ? nth + '단계 이어 보기' : '1단계 시작하기' })),
      el('span', { class: 'gh-dots', role: 'img', 'aria-label': order.length + '단계 가운데 ' + done + '단계를 봤습니다' },
        ...order.map((id) => el('i', { class: isDone(id) ? 'on' : '' })))),
    el('a', { class: 'gh-hero-pic', href: lessonHref(next.id), 'aria-label': nth + '단계 ' + next.title }, video));

  let n = 0;
  const tracks = TRACKS.map((t) => el('section', { class: 'gh-sec', 'aria-label': t.title },
    el('h2', { class: 'gh-h2', text: t.title }),
    el('div', { class: 'gh-steps' }, ...t.lessons.map((id) => { const l = lessonOf(id); return l ? stepCard(l, ++n, order.length) : null; }))));

  const how = el('section', { class: 'gh-sec', 'aria-label': '원리' },
    el('h2', { class: 'gh-h2' }, el('a', { href: guideHrefOf({ view: 'how', slug: '' }) }, el('span', { text: '원리' }), guideIcon('chevR', 'gh-h2-ic'))),
    el('div', { class: 'gh-concepts' }, ...CONCEPTS.map((c, i) => conceptCard(c, i + 1, 'gh-concept'))));

  const filmList = [filmOf(env, 'intro'), filmOf(env, 'tour'), filmOf(env, 'guide')].filter((f): f is NonNullable<typeof f> => !!f);
  const last = el('section', { class: 'gh-sec gh-last' },
    el('a', { class: 'gh-apps', href: guideHrefOf({ view: 'apps', slug: '' }) },
      el('span', { class: 'gh-apps-grid', 'aria-hidden': 'true' }, ...PRODUCT_CARDS.map((a) => tile(a.icon, 'is-lg'))),
      el('span', { class: 'gh-apps-t' }, el('b', { text: '앱 ' + PRODUCT_CARDS.length + '개' }), guideIcon('chevR', 'gh-h2-ic'))),
    filmList.length ? el('div', { class: 'gh-films', role: 'group', 'aria-label': '안내 영상' }, ...filmList.map((f) => filmCard(env, f))) : null);

  return el('div', { class: 'gh' }, hero, ...tracks, how, last);
}
