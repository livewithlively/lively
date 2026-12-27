// 사용 가이드의 첫 화면(#6917).
//  처음 온 사람이 위에서부터 차례로 본다: 무엇부터 할지(시작하기) → 왜 이렇게 생겼나(원리) → 하고 싶은 일 → 앱 → 영상 → 설명서.
//  설명서(문서 30장)는 맨 아래 문 하나로만 둔다. 찾아 읽는 글이라 첫 화면에 늘어놓지 않는다.
import { el } from '@lively/ui';
import { DOC_GROUPS, DOC_PAGES } from './docs-content.js';
import { filmOf, type GuideEnv } from './env.js';
import { APP_CARDS, CONCEPTS, TASK_GROUPS, TRACKS, lessonOf, lessonOrder, type Track } from './guide-content.js';
import { guideIcon } from './icon.js';
import { filmCard, tile } from './parts.js';
import { doneCount, firstUndone, isDone } from './progress.js';
import { guideHrefOf } from './route.js';

const lessonHref = (id: string): string => guideHrefOf({ view: 'start', slug: id });

function trackCard(t: Track): HTMLElement {
  const done = doneCount(t.lessons);
  const steps = t.lessons.map((id, i) => {
    const l = lessonOf(id);
    if (!l) return null;
    const ok = isDone(id);
    return el('li', {},
      el('a', { class: 'gh-step' + (ok ? ' is-done' : ''), href: lessonHref(id) },
        el('span', { class: 'gh-step-n', 'aria-hidden': 'true' }, ok ? guideIcon('check', 'gh-step-ic') : String(i + 1)),
        el('span', { class: 'gh-step-t' }, el('b', { text: l.title }), el('span', { text: l.goal })),
        el('span', { class: 'gh-step-m', text: l.minutes + '분' }),
        ok ? el('span', { class: 'gd-sr', text: '마친 단계' }) : null));
  });
  return el('section', { class: 'gh-track' },
    el('header', { class: 'gh-track-h' },
      el('div', {}, el('h3', { text: t.title }), el('p', { text: t.lead })),
      el('span', { class: 'gh-track-n', text: t.lessons.length + '단계 가운데 ' + done + '단계 마침' })),
    el('div', { class: 'gh-meter', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(t.lessons.length), 'aria-valuenow': String(done), 'aria-label': t.title + ' 진행' },
      el('i', { style: 'width:' + Math.round((done / t.lessons.length) * 100) + '%' })),
    el('ol', { class: 'gh-steps' }, ...steps));
}

function secHead(title: string, lead: string, link?: { label: string; href: string }): HTMLElement {
  return el('header', { class: 'gh-sec-h' },
    el('div', {}, el('h2', { text: title }), el('p', { text: lead })),
    link ? el('a', { class: 'gh-sec-a', href: link.href }, el('span', { text: link.label }), guideIcon('chevR', 'gd-more-ic')) : null);
}

export function homeView(env: GuideEnv): HTMLElement {
  const order = lessonOrder();
  const next = firstUndone(order);
  const done = doneCount(order);
  const nextLesson = next ? lessonOf(next) : null;
  const intro = filmOf(env, 'intro'), tour = filmOf(env, 'tour'), guide = filmOf(env, 'guide');

  const cta = nextLesson
    ? el('a', { class: 'gd-btn is-primary', href: lessonHref(nextLesson.id) },
      el('span', { text: done ? '이어서 하기' : '1단계 시작하기' }), guideIcon('chevR', 'gd-btn-ic'))
    : el('a', { class: 'gd-btn', href: lessonHref(order[0]) }, el('span', { text: '처음부터 다시 보기' }));
  const status = done
    ? (nextLesson ? '다음 단계는 「' + nextLesson.title + '」입니다. ' + order.length + '단계 가운데 ' + done + '단계를 마쳤습니다.' : order.length + '단계를 모두 마쳤습니다. 더 알고 싶은 것은 아래에서 찾습니다.')
    : '';

  const hero = el('section', { class: 'gh-hero' },
    el('div', { class: 'gh-hero-t' },
      el('h1', { class: 'gd-h1', text: '사용 가이드' }),
      el('p', { class: 'gh-lead', text: '처음이라면 아래 단계를 차례로 따라 해 보세요. 한 단계는 1분에서 3분이면 끝납니다.' }),
      el('div', { class: 'gh-cta' }, cta, el('a', { class: 'gd-btn is-quiet', href: guideHrefOf({ view: 'how', slug: 'context' }) }, el('span', { text: '원리부터 보기' }))),
      status ? el('p', { class: 'gh-status', text: status }) : null),
    intro ? filmCard(env, intro, 'gh-hero-film') : null);

  const start = el('section', { class: 'gh-sec', 'aria-label': '시작하기' },
    secHead('시작하기', '위에서부터 차례로 따라 합니다. 마친 단계에는 표시가 남습니다.'),
    el('div', { class: 'gh-tracks' }, ...TRACKS.map(trackCard)));

  const how = el('section', { class: 'gh-sec', 'aria-label': '원리' },
    secHead('라이블리의 동작 원리', '라이블리가 자료를 어떻게 정리하고 AI를 어디에서 실행하는지 알면 쓰기가 쉬워집니다.', { label: '모두 보기', href: guideHrefOf({ view: 'how', slug: '' }) }),
    el('div', { class: 'gh-concepts' }, ...CONCEPTS.map((c) =>
      el('a', { class: 'gh-concept', href: guideHrefOf({ view: 'how', slug: c.id }) },
        tile(c.icon), el('b', { text: c.title }), el('span', { text: c.one })))));

  const tasks = el('section', { class: 'gh-sec', 'aria-label': '하고 싶은 일로 찾기' },
    secHead('하고 싶은 일로 찾기', '하려는 일을 누르면 그 방법이 적힌 곳으로 갑니다.'),
    el('div', { class: 'gh-tasks' }, ...TASK_GROUPS.map((g) =>
      el('div', { class: 'gh-task' },
        el('h3', {}, guideIcon(g.icon, 'gh-task-ic'), el('span', { text: g.title })),
        el('ul', {}, ...g.links.map((l) => el('li', {}, el('a', { href: l.href, text: l.label }))))))));

  const apps = el('section', { class: 'gh-sec', 'aria-label': '앱 한눈에 보기' },
    secHead('앱 한눈에 보기', '라이블리의 화면은 앱으로 나뉘어 있습니다. 레일의 [앱]을 누르면 모두 볼 수 있습니다.', { label: '앱마다 자세히', href: guideHrefOf({ view: 'apps', slug: '' }) }),
    el('div', { class: 'gh-apps' }, ...APP_CARDS.map((a) =>
      el('a', { class: 'gh-app', href: guideHrefOf({ view: 'apps', slug: '', anchor: a.id }) },
        tile(a.icon), el('span', { class: 'gh-app-t' }, el('b', { text: a.title }), el('span', { text: a.what }))))));

  const filmList = [intro, tour, guide].filter((f): f is NonNullable<typeof f> => !!f);
  const films = filmList.length ? el('section', { class: 'gh-sec', 'aria-label': '영상으로 보기' },
    secHead('영상으로 보기', '소리 없이 자막으로 설명합니다. 창에서 열리고 언제든 닫을 수 있습니다.'),
    el('div', { class: 'gh-films' }, ...filmList.map((f) => filmCard(env, f)))) : null;

  const manual = el('section', { class: 'gh-manual', 'aria-label': '설명서' },
    el('div', { class: 'gh-manual-t' },
      el('h2', { text: '설명서' }),
      el('p', { text: '모든 화면과 기능을 자세히 적은 문서 ' + DOC_PAGES.length + '장입니다. 위쪽 찾기 칸에 낱말을 입력하면 그 내용이 있는 곳으로 이동합니다.' }),
      el('a', { class: 'gd-btn', href: guideHrefOf({ view: 'docs', slug: '' }) }, el('span', { text: '설명서 열기' }), guideIcon('chevR', 'gd-btn-ic'))),
    el('ul', { class: 'gh-manual-g' }, ...DOC_GROUPS.map((g) =>
      el('li', {}, el('a', { href: guideHrefOf({ view: 'docs', slug: '', anchor: g.key }) }, guideIcon(g.icon, 'gh-task-ic'), el('span', { text: g.title }), el('i', { text: String(g.slugs.length) }))))));

  return el('div', { class: 'gh' }, hero, start, how, tasks, apps, films, manual);
}
