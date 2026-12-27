// 원리 화면과 앱 한눈에 보기(#6917).
import { el } from '@lively/ui';
import { DOC_PAGES } from './docs-content.js';
import { filmOf, type GuideEnv } from './env.js';
import { APP_CARDS, APP_GROUPS, CONCEPTS, type AppCard, type Concept } from './guide-content.js';
import { guideFigure } from './figures.js';
import { guideIcon } from './icon.js';
import { filmCard, moreLinks, pager, tile } from './parts.js';
import { renderGuideDoc, type GuideSec } from './render.js';
import { guideHref, guideHrefOf } from './route.js';

const conceptHref = (id: string): string => guideHrefOf({ view: 'how', slug: id });

// ── 원리 ────────────────────────────────────────────────────────────────────
/** 원리 모아 보기. */
export function conceptIndexView(env: GuideEnv): HTMLElement {
  const film = filmOf(env, 'guide');
  return el('div', { class: 'gc gc-index' },
    el('header', { class: 'gc-head' },
      el('p', { class: 'gd-kicker' }, el('a', { href: '#/learn', text: '사용 가이드' })),
      el('h1', { class: 'gd-h1', text: '라이블리의 동작 원리' }),
      el('p', { class: 'gc-one', text: '라이블리가 자료를 정리하는 방법과 AI를 실행하는 방법을 다섯 가지로 나눠 설명합니다. 첫 번째부터 읽는 것을 권합니다.' })),
    el('div', { class: 'gc-index-cols' },
      el('ol', { class: 'gc-list' }, ...CONCEPTS.map((c, i) =>
        el('li', {}, el('a', { class: 'gc-row', href: conceptHref(c.id) },
          el('span', { class: 'gc-row-n', text: String(i + 1) }),
          tile(c.icon),
          el('span', { class: 'gc-row-t' }, el('b', { text: c.title }), el('span', { text: c.one })),
          guideIcon('chevR', 'gd-more-ic'))))),
      film ? el('div', { class: 'gc-index-film' }, filmCard(env, film)) : null));
}

/** 원리 한 장. 돌려주는 secs 는 오른쪽 「이 글에서」 목록이 읽는다. */
export function conceptView(env: GuideEnv, c: Concept): { root: HTMLElement; secs: GuideSec[] } {
  const at = CONCEPTS.indexOf(c);
  const prev = at > 0 ? CONCEPTS[at - 1] : null, next = at < CONCEPTS.length - 1 ? CONCEPTS[at + 1] : null;
  const doc = renderGuideDoc(c.md, { shell: env.shell });
  const film = c.film === 'guide' ? filmOf(env, 'guide') : null;
  const fig = c.fig ? guideFigure(c.fig) : null;
  const root = el('div', { class: 'gc' },
    el('aside', { class: 'gc-rail', 'aria-label': '원리 목록' },
      el('h2', { text: '원리' }),
      el('ol', {}, ...CONCEPTS.map((x, i) => el('li', {}, el('a', { class: 'gl-step' + (x === c ? ' on' : ''), href: conceptHref(x.id), 'aria-current': x === c ? 'page' : null },
        el('span', { class: 'gl-step-n', 'aria-hidden': 'true', text: String(i + 1) }), el('span', { class: 'gl-step-t', text: x.title })))))),
    el('article', { class: 'gc-main' },
      el('header', { class: 'gc-head' },
        el('p', { class: 'gd-kicker' }, el('a', { href: conceptHref(''), text: '원리' }), el('span', { text: CONCEPTS.length + '가지 가운데 ' + (at + 1) + '번째' })),
        el('h1', { class: 'gd-h1', text: c.title }),
        el('p', { class: 'gc-one', text: c.one })),
      fig || film ? el('div', { class: 'gc-top' + (fig && film ? ' has-two' : '') }, fig, film ? filmCard(env, film, 'gc-film') : null) : null,
      doc.body,
      moreLinks('설명서에서 더 읽기', c.more),
      pager(prev ? { label: prev.title, href: conceptHref(prev.id) } : null, next ? { label: next.title, href: conceptHref(next.id) } : null)));
  return { root, secs: doc.secs };
}

// ── 앱 한눈에 보기 ──────────────────────────────────────────────────────────
function appCard(env: GuideEnv, a: AppCard): HTMLElement {
  const hasDoc = !!a.doc && DOC_PAGES.some((p) => p.slug === a.doc);
  return el('section', { class: 'ga-card', id: 'gd-' + a.id, 'data-sec': a.id },
    el('header', { class: 'ga-card-h' }, tile(a.icon, 'is-lg'), el('h3', { text: a.title })),
    el('p', { class: 'ga-what', text: a.what }),
    el('p', { class: 'ga-when', text: a.when }),
    a.door ? el('p', { class: 'ga-note', text: a.door }) : null,
    a.note ? el('p', { class: 'ga-note', text: a.note }) : null,
    el('div', { class: 'ga-acts' },
      a.open && env.shell ? el('a', { class: 'gd-btn is-sm', href: a.open }, guideIcon('open', 'gd-btn-ic'), el('span', { text: '열기' })) : null,
      hasDoc ? el('a', { class: 'gd-btn is-sm is-quiet', href: guideHref(a.doc as string, a.sec) }, el('span', { text: '설명서' })) : null));
}

export function appsView(env: GuideEnv): HTMLElement {
  return el('div', { class: 'ga' },
    el('header', { class: 'gc-head' },
      el('p', { class: 'gd-kicker' }, el('a', { href: '#/learn', text: '사용 가이드' })),
      el('h1', { class: 'gd-h1', text: '앱 한눈에 보기' }),
      el('p', { class: 'gc-one', text: '라이블리의 화면은 앱으로 나뉘어 있습니다. 레일의 [앱]을 누르면 모든 앱이 보이고, 자주 쓰는 앱은 레일에 고정합니다.' })),
    ...APP_GROUPS.map((g) => {
      const cards = APP_CARDS.filter((a) => a.group === g);
      if (!cards.length) return null;
      return el('section', { class: 'ga-group' }, el('h2', { text: g }), el('div', { class: 'ga-grid' }, ...cards.map((a) => appCard(env, a))));
    }));
}
