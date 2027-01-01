// 원리 화면과 앱 화면(#6917).
//  원리 — 그림 한 장을 한 부분씩 짚으며 한 문장씩 넘겨 본다(scenes.ts · deck.ts). 글은 접어 둔다.
//  앱   — 아이콘을 늘어놓고, 고른 앱 하나만 옆에 크게 설명한다. 주소의 ?h=<앱> 이 고른 앱이다.
import { el, replaceKids } from '@lively/ui';
import { deckOf } from './deck.js';
import { DOC_PAGES } from './docs-content.js';
import { filmOf, type GuideEnv } from './env.js';
import { APP_CARDS, APP_GROUPS, CONCEPTS, type AppCard, type Concept } from './guide-content.js';
import { guideIcon } from './icon.js';
import { appShot } from './media.js';
import { endCard, filmCard, moreLinks, showPage, textFold, tile } from './parts.js';
import { renderGuideDoc } from './render.js';
import { guideHref, guideHrefOf } from './route.js';
import { guideScene } from './scenes.js';

const conceptHref = (id: string): string => guideHrefOf({ view: 'how', slug: id });

// ── 원리 ────────────────────────────────────────────────────────────────────
/** 원리의 작은 그림 카드. 첫 화면과 원리 모아 보기가 함께 쓴다. */
export function conceptCard(c: Concept, n: number, cls: string): HTMLElement {
  return el('a', { class: cls, href: conceptHref(c.id) },
    el('span', { class: 'gd-thumb' }, guideScene(c.id, true).root),
    el('span', { class: 'gd-thumb-t' }, el('i', { text: String(n) }), el('b', { text: c.title })));
}

/** 원리 모아 보기. */
export function conceptIndexView(env: GuideEnv): HTMLElement {
  const film = filmOf(env, 'guide');
  return el('div', { class: 'gc-index' },
    el('h1', { class: 'gd-h1 is-page', text: '원리' }),
    el('div', { class: 'gc-cards' },
      ...CONCEPTS.map((c, i) => conceptCard(c, i + 1, 'gc-card')),
      film ? filmCard(env, film, 'gc-film') : null));
}

/** 원리 한 장. go — 주소를 바꾼다(다음 원리로 갈 때 쓴다). */
export function conceptView(env: GuideEnv, c: Concept, go: (href: string) => void): HTMLElement {
  const at = CONCEPTS.indexOf(c);
  const next = at < CONCEPTS.length - 1 ? CONCEPTS[at + 1] : null;
  const scene = guideScene(c.id);
  const film = c.film === 'guide' ? filmOf(env, 'guide') : null;
  const films = env.films;
  const last = c.slides.length - 1;
  const pick = (i: number): void => { deck.finish(false); deck.show(i); scene.show(c.slides[i].on); };
  const end = endCard({
    nextKind: next ? '다음 원리' : '원리 ' + CONCEPTS.length + '장을 모두 봤습니다',
    nextTitle: next ? next.title : '앱 보기',
    pic: next ? guideScene(next.id, true).root : null,
    onNext: () => go(next ? conceptHref(next.id) : guideHrefOf({ view: 'apps', slug: '' })),
    onAgain: () => pick(0),
    acts: [film && films ? el('button', { class: 'gd-btn is-primary', type: 'button', onclick: () => films.open(film) }, guideIcon('play', 'gd-btn-ic'), el('span', { text: '영상으로 보기' })) : null],
  });
  const deck = deckOf({
    label: c.title, says: c.slides.map((s) => s.say), stage: el('div', { class: 'gc-stage' }, scene.root), end,
    onPick: pick, onEnd: () => { deck.show(last); deck.finish(true); },
  });
  pick(0);
  const doc = renderGuideDoc(c.md, { shell: env.shell });
  return showPage({
    no: '원리 ' + (at + 1), title: c.title, stepsLabel: '원리 ' + CONCEPTS.length + '장',
    steps: CONCEPTS.map((x) => ({ href: conceptHref(x.id), label: x.title, on: x === c, done: false })),
    deck: deck.root, text: textFold(doc.body, moreLinks(c.more)),
  });
}

// ── 앱 ──────────────────────────────────────────────────────────────────────
function appDetail(env: GuideEnv, a: AppCard): HTMLElement {
  const hasDoc = !!a.doc && DOC_PAGES.some((p) => p.slug === a.doc);
  //  그 앱의 화면 사진(public/media/guide/app-<id>.jpg). 사진이 없는 앱은 같은 자리에 아이콘을 크게 세운다.
  const img = el('img', { src: appShot(a.id), alt: '', decoding: 'async' });
  const pic = el('span', { class: 'ga-d-pic', style: '--c: var(--gi-c-' + a.icon + ', var(--gi-c-sys))' }, img);
  img.addEventListener('error', () => { pic.classList.add('is-icon'); pic.replaceChildren(guideIcon(a.icon, 'ga-d-big')); });
  return el('div', { class: 'ga-d' },
    pic,
    el('div', { class: 'ga-d-h' }, tile(a.icon, 'is-lg'), el('h2', { class: 'ga-d-t', text: a.title })),
    el('p', { class: 'ga-what', text: a.what }),
    el('p', { class: 'ga-when', text: a.when }),
    a.door ? el('p', { class: 'ga-note', say: a.door }) : null,
    a.note ? el('p', { class: 'ga-note', say: a.note }) : null,
    el('div', { class: 'ga-acts' },
      a.open && env.shell ? el('a', { class: 'gd-btn is-primary', href: a.open }, guideIcon('open', 'gd-btn-ic'), el('span', { text: '열기' })) : null,
      hasDoc ? el('a', { class: 'gd-btn', href: guideHref(a.doc as string, a.sec) }, el('span', { text: '설명서' })) : null));
}

/** 앱 화면. pick(id) 로 고른 앱을 바꾼다. 없는 id 면 첫 앱이다. */
export function appsView(env: GuideEnv): { root: HTMLElement; pick: (id: string) => void } {
  const cards = new Map<string, HTMLElement>();
  const detail = el('aside', { class: 'ga-detail', 'aria-live': 'polite' });
  const card = (a: AppCard): HTMLElement => {
    const n = el('a', { class: 'ga-card', id: 'gd-' + a.id, href: guideHrefOf({ view: 'apps', slug: '', anchor: a.id }) }, tile(a.icon, 'is-lg'), el('span', { text: a.title }));
    cards.set(a.id, n);
    return n;
  };
  const root = el('div', { class: 'ga' },
    el('div', { class: 'ga-list' },
      el('h1', { class: 'gd-h1 is-page', text: '앱과 기능' }),
      ...APP_GROUPS.map((g) => {
        const list = APP_CARDS.filter((a) => a.group === g);
        return list.length ? el('section', { class: 'ga-group' }, el('h2', { text: g }), el('div', { class: 'ga-grid' }, ...list.map(card))) : null;
      })),
    detail);
  const pick = (id: string): void => {
    const a = APP_CARDS.find((x) => x.id === id) || APP_CARDS[0];
    for (const [k, n] of cards) { n.classList.toggle('on', k === a.id); n.setAttribute('aria-current', k === a.id ? 'true' : 'false'); }
    replaceKids(detail, appDetail(env, a));
  };
  pick('');
  return { root, pick };
}
