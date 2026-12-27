// 시작하기의 걸음 하나(#6917).
//  왼쪽에 걸음 목록, 가운데에 글(번호 단계), 오른쪽에 움직이는 화면. 좁은 화면에서는 화면이 글 위로 올라간다.
//  끝에서 「이 걸음을 마쳤습니다」 를 누르면 표시를 남기고 다음 걸음으로 간다. 표시는 이 브라우저에만 남는다(progress.ts).
import { el, replaceKids } from '@lively/ui';
import type { GuideEnv } from './env.js';
import { TRACKS, lessonOf, lessonOrder, trackOf, type Lesson } from './guide-content.js';
import { guideIcon } from './icon.js';
import { clipFrame, clipPoster, clipSrc, type ClipSpec } from './media.js';
import { moreLinks } from './parts.js';
import { isDone, setDone } from './progress.js';
import { renderGuideDoc } from './render.js';
import { guideHrefOf } from './route.js';

const hrefOf = (id: string): string => guideHrefOf({ view: 'start', slug: id });

function rail(cur: Lesson): HTMLElement {
  return el('aside', { class: 'gl-rail', 'aria-label': '걸음 목록' },
    ...TRACKS.map((t) => el('div', { class: 'gl-track' },
      el('h2', { text: t.title }),
      el('ol', {}, ...t.lessons.map((id, i) => {
        const l = lessonOf(id);
        if (!l) return null;
        const ok = isDone(id), on = id === cur.id;
        return el('li', {}, el('a', { class: 'gl-step' + (on ? ' on' : '') + (ok ? ' is-done' : ''), href: hrefOf(id), 'aria-current': on ? 'page' : null },
          el('span', { class: 'gl-step-n', 'aria-hidden': 'true' }, ok ? guideIcon('check', 'gh-step-ic') : String(i + 1)),
          el('span', { class: 'gl-step-t', text: l.title })));
      })))));
}

/** 짧은 영상을 셸의 영상 창에서 크게 연다. 영상 창이 없는 자리(클래식 화면)에서는 길이 없다. */
function bigClip(env: GuideEnv, clip: ClipSpec): (() => void) | undefined {
  const films = env.films;
  if (!films) return undefined;
  return () => films.open({ src: clipSrc(clip.name), poster: clipPoster(clip.name), label: clip.label, blurb: '', sound: false });
}

/** 걸음 한 장. go — 주소를 바꾼다(마친 뒤 다음 걸음으로 갈 때 쓴다). */
export function lessonView(env: GuideEnv, lesson: Lesson, go: (href: string) => void): HTMLElement {
  const order = lessonOrder();
  const at = order.indexOf(lesson.id);
  const prev = at > 0 ? lessonOf(order[at - 1]) : null;
  const next = at < order.length - 1 ? lessonOf(order[at + 1]) : null;
  const track = trackOf(lesson.id);
  const nth = track ? track.lessons.indexOf(lesson.id) + 1 : 0;
  const doc = renderGuideDoc(lesson.md, { shell: env.shell });

  const doneBtn = el('button', { class: 'gd-btn is-primary gl-done', type: 'button' });
  const paintDone = (): void => {
    const ok = isDone(lesson.id);
    doneBtn.classList.toggle('is-checked', ok);
    replaceKids(doneBtn,
      ok ? guideIcon('check', 'gd-btn-ic') : null,
      el('span', { text: ok ? (next ? '마친 걸음입니다. 다음 걸음으로' : '마친 걸음입니다. 첫 화면으로') : (next ? '이 걸음을 마쳤습니다' : '마지막 걸음을 마쳤습니다') }),
      !ok ? guideIcon('chevR', 'gd-btn-ic') : null);
  };
  doneBtn.addEventListener('click', () => {
    setDone(lesson.id, true);
    go(next ? hrefOf(next.id) : '#/learn');
  });
  paintDone();
  const undo = el('button', { class: 'gd-linkbtn', type: 'button', text: '마친 표시 지우기', hidden: !isDone(lesson.id) });
  undo.addEventListener('click', () => { setDone(lesson.id, false); undo.hidden = true; paintDone(); });

  const text = el('div', { class: 'gl-text' },
    doc.body,
    lesson.tryIt && env.shell ? el('div', { class: 'gl-try' },
      el('a', { class: 'gd-btn', href: lesson.tryIt.href }, guideIcon('open', 'gd-btn-ic'), el('span', { text: lesson.tryIt.label })),
      el('span', { text: '실제 화면으로 이동합니다. 맨 윗줄의 뒤로 가기 단추를 누르면 이 걸음으로 돌아옵니다.' })) : null,
    moreLinks('더 자세히', lesson.more));

  return el('div', { class: 'gl' },
    rail(lesson),
    el('article', { class: 'gl-main' },
      el('header', { class: 'gl-head' },
        el('p', { class: 'gd-kicker' },
          el('a', { href: '#/learn', text: '시작하기' }),
          track ? el('span', { text: track.title }) : null,
          track ? el('span', { text: track.lessons.length + '걸음 가운데 ' + nth + '번째' }) : null,
          el('span', { text: lesson.minutes + '분' })),
        el('h1', { class: 'gd-h1', text: lesson.title }),
        el('p', { class: 'gl-goal', text: lesson.goal })),
      el('div', { class: 'gl-cols' + (lesson.clip ? '' : ' no-media') },
        text,
        lesson.clip ? el('div', { class: 'gl-media' }, clipFrame(lesson.clip, { onBig: bigClip(env, lesson.clip) })) : null),
      el('footer', { class: 'gl-foot' },
        prev ? el('a', { class: 'gd-btn is-quiet', href: hrefOf(prev.id) }, guideIcon('chevL', 'gd-btn-ic'), el('span', { text: prev.title })) : el('span'),
        el('div', { class: 'gl-foot-r' }, undo, doneBtn))));
}
