// 가이드의 여러 화면이 함께 쓰는 부품(#6917).
import { el } from '@lively/ui';
import type { GuideEnv, GuideFilm } from './env.js';
import type { GuideLink } from './guide-content.js';
import { guideIcon } from './icon.js';

/** 색 타일 위의 선 아이콘. 색은 앱 아이콘의 색 토큰(--gi-c-<이름>)을 읽는다. */
export function tile(icon: string, cls = ''): HTMLElement {
  return el('span', { class: 'gd-tile ' + cls, style: '--c: var(--gi-c-' + icon + ', var(--gi-c-sys))', 'aria-hidden': 'true' }, guideIcon(icon, 'gd-tile-ic'));
}

/** 안내 영상을 여는 사진 단추. 누르면 셸의 영상 창이 열린다. */
export function filmCard(env: GuideEnv, f: GuideFilm, cls = ''): HTMLElement {
  const films = env.films;
  return el('button', { class: 'gd-film ' + cls, type: 'button', 'aria-label': f.label + ' 영상 보기', onclick: () => films?.open(f) },
    el('img', { class: 'gd-film-pic', src: f.poster, alt: '', loading: 'lazy', decoding: 'async' }),
    el('span', { class: 'gd-film-play', 'aria-hidden': 'true' }, guideIcon('play', 'gd-film-ic')),
    el('b', { class: 'gd-film-t', text: f.label }));
}

/** 설명서로 가는 링크 줄. */
export function moreLinks(links: GuideLink[]): HTMLElement | null {
  if (!links.length) return null;
  return el('nav', { class: 'gd-more', 'aria-label': '설명서에서 더 보기' },
    ...links.map((l) => el('a', { class: 'gd-more-a', href: l.href }, el('span', { text: l.label }), guideIcon('chevR', 'gd-more-ic'))));
}

/** 앞 장과 다음 장. */
export function pager(prev: GuideLink | null, next: GuideLink | null): HTMLElement {
  const side = (l: GuideLink | null, dir: 'prev' | 'next'): HTMLElement =>
    l ? el('a', { class: 'gd-pg gd-pg-' + dir, href: l.href },
      el('span', { class: 'gd-pg-k', text: dir === 'prev' ? '이전' : '다음' }),
      el('span', { class: 'gd-pg-t', text: l.label }))
      : el('span', { class: 'gd-pg is-none' });
  return el('nav', { class: 'gd-pager', 'aria-label': '이전과 다음' }, side(prev, 'prev'), side(next, 'next'));
}

// ── 넘겨 보는 화면(단계 · 원리)의 틀 ──
export interface ShowStep { href: string; label: string; on: boolean; done: boolean }
/** 머리 줄(몇 번째인지 · 제목 · 차례 점) 아래에 넘겨 보는 판이 서고, 그 아래에 접어 둔 글이 있다. */
export function showPage(o: { no: string; title: string; stepsLabel: string; steps: ShowStep[]; deck: HTMLElement; text: HTMLElement }): HTMLElement {
  return el('div', { class: 'gd-show' },
    el('div', { class: 'gd-show-main' },
      el('header', { class: 'gd-show-head' },
        el('div', { class: 'gd-show-name' }, el('span', { class: 'gd-show-no', text: o.no }), el('h1', { class: 'gd-h1', text: o.title })),
        el('nav', { class: 'gd-show-steps', 'aria-label': o.stepsLabel },
          ...o.steps.map((s, i) => el('a', { class: 'gd-show-step' + (s.on ? ' on' : '') + (s.done ? ' is-done' : ''), href: s.href, title: s.label, 'aria-label': (i + 1) + '. ' + s.label, 'aria-current': s.on ? 'page' : null },
            s.done ? guideIcon('check', 'gd-show-step-ic') : String(i + 1))))),
      o.deck),
    o.text);
}

/** 접어 둔 글. 넘겨 본 내용을 글로 읽고 싶은 사람이 펼친다. */
export function textFold(body: HTMLElement, more: HTMLElement | null): HTMLElement {
  return el('details', { class: 'gd-fold' },
    el('summary', { class: 'gd-fold-s' }, el('span', { text: '글로 보기' }), guideIcon('chevD', 'gd-fold-ic')),
    el('div', { class: 'gd-fold-b' }, body, more));
}

/** 마지막 장면 뒤에 무대 위에 서는 카드. 다음으로 가는 큰 단추와 그 밖의 단추들. */
export function endCard(o: { nextKind: string; nextTitle: string; pic: HTMLElement | null; onNext: () => void; onAgain: () => void; acts: Array<HTMLElement | null> }): HTMLElement {
  return el('div', { class: 'gd-end' },
    el('div', { class: 'gd-end-box' },
      el('button', { class: 'gd-end-next', type: 'button', onclick: o.onNext },
        o.pic ? el('span', { class: 'gd-end-pic' }, o.pic) : null,
        el('span', { class: 'gd-end-t' }, el('span', { text: o.nextKind }), el('b', { text: o.nextTitle })),
        guideIcon('chevR', 'gd-end-ic')),
      el('div', { class: 'gd-end-acts' },
        ...o.acts,
        el('button', { class: 'gd-btn is-quiet gd-end-again', type: 'button', onclick: o.onAgain }, guideIcon('refresh', 'gd-btn-ic'), el('span', { text: '다시 보기' })))));
}
