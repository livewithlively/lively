// 가이드의 여러 화면이 함께 쓰는 작은 부품(#6917).
import { el } from '@lively/ui';
import type { GuideEnv, GuideFilm } from './env.js';
import type { GuideLink } from './guide-content.js';
import { guideIcon } from './icon.js';

/** 색 타일 위의 선 아이콘. 색은 앱 아이콘의 색 토큰(--gi-c-<이름>)을 읽는다. */
export function tile(icon: string, cls = ''): HTMLElement {
  return el('span', { class: 'gd-tile ' + cls, style: '--c: var(--gi-c-' + icon + ', var(--gi-c-sys))', 'aria-hidden': 'true' }, guideIcon(icon, 'gd-tile-ic'));
}

/** 안내 영상을 여는 큰 단추. 누르면 셸의 영상 창이 열린다. */
export function filmCard(env: GuideEnv, f: GuideFilm, cls = ''): HTMLElement {
  const films = env.films;
  return el('button', { class: 'gd-film ' + cls, type: 'button', 'aria-label': f.label + ' 영상 보기', onclick: () => films?.open(f) },
    el('span', { class: 'gd-film-pic' },
      el('img', { src: f.poster, alt: '', loading: 'lazy', decoding: 'async' }),
      el('span', { class: 'gd-film-play', 'aria-hidden': 'true' }, guideIcon('play', 'gd-film-ic'))),
    el('span', { class: 'gd-film-t' }, el('b', { text: f.label }), el('span', { text: f.blurb })));
}

/** 「더 자세히」 링크 줄. */
export function moreLinks(title: string, links: GuideLink[]): HTMLElement | null {
  if (!links.length) return null;
  return el('nav', { class: 'gd-more', 'aria-label': title },
    el('h2', { class: 'gd-more-h', text: title }),
    el('div', { class: 'gd-more-list' }, ...links.map((l) => el('a', { class: 'gd-more-a', href: l.href }, el('span', { text: l.label }), guideIcon('chevR', 'gd-more-ic')))));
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

/** 오른쪽 「이 문서에서」 목록. 절이 둘 이상일 때만 세운다. */
export function tocOf(secs: Array<{ id: string; title: string }>, hrefOf: (secId: string) => string, title = '이 문서에서'): HTMLElement | null {
  if (secs.length < 2) return null;
  return el('aside', { class: 'gd-toc', 'aria-label': title },
    el('h2', { text: title }),
    el('ul', {}, ...secs.map((s) => el('li', {}, el('a', { class: 'gd-toc-a', href: hrefOf(s.id), 'data-sec': s.id, text: s.title })))));
}
