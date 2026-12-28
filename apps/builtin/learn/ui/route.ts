// 사용 가이드의 주소(#6917). 화면을 그리지 않는 순수 함수만 둔다. 시험(scripts/guide-docs.test.mjs)이 값으로 부른다.
//   · `#/learn`                      첫 화면
//   · `#/learn/start/<걸음>`          시작하기의 걸음 하나
//   · `#/learn/how`                  원리 모아 보기
//   · `#/learn/how/<원리>`            원리 하나
//   · `#/learn/apps`                 앱 한눈에 보기. `?h=<앱>` 이면 그 앱 칸으로 간다
//   · `#/learn/docs`                 설명서 목차
//   · `#/learn/docs/<문서>?h=<절>`    설명서 문서 한 장(과 절)
//  옛 주소(#/learn/tour · #/learn/install)는 클래식 화면으로 넘긴다. 옛 문서 주소(DOC_LEGACY)는 지금 문서로 바꾼다.
import { DOC_LEGACY, DOC_PAGES } from './docs-content.js';
import { CONCEPTS, LESSONS } from './guide-content.js';

export type GuideViewKind = 'home' | 'start' | 'how' | 'apps' | 'docs';
/** 어느 화면의 무엇을 보고 있나. slug 는 화면마다 뜻이 다르다(걸음 · 원리 · 문서의 이름). 비면 그 화면의 첫 장이다. */
export interface GuideWhere { view: GuideViewKind; slug: string; anchor: string; redirect?: string }

export const GUIDE_HOME: GuideWhere = { view: 'home', slug: '', anchor: '' };

const enc = encodeURIComponent;
const withAnchor = (base: string, anchor?: string): string => base + (anchor ? '?h=' + enc(anchor) : '');

/** 설명서 문서(와 절)의 주소. 문서가 비면 첫 화면이다. */
export function guideHref(slug: string, secId?: string): string {
  if (!slug) return '#/learn';
  return withAnchor('#/learn/docs/' + enc(slug), secId);
}
/** 어느 화면이든 그 자리의 주소. */
export function guideHrefOf(w: Pick<GuideWhere, 'view' | 'slug'> & { anchor?: string }): string {
  if (w.view === 'home') return '#/learn';
  if (w.view === 'docs') return w.slug ? guideHref(w.slug, w.anchor) : '#/learn/docs';
  return withAnchor('#/learn/' + w.view + (w.slug ? '/' + enc(w.slug) : ''), w.anchor);
}

const hasDoc = (slug: string): boolean => DOC_PAGES.some((p) => p.slug === slug);

/** 주소의 뒤 칸을 풀어 어느 화면인지 정한다. 모르는 주소는 첫 화면이다. */
export function parseGuideRoute(segs: string[], params: URLSearchParams): GuideWhere {
  const sub = segs[1] || '';
  if (sub === 'tour') return { ...GUIDE_HOME, redirect: '#/start/tour' };
  if (sub === 'install') return { ...GUIDE_HOME, redirect: '#/start' };
  let slug = '';
  try { slug = decodeURIComponent(segs[2] || ''); } catch { slug = segs[2] || ''; }
  let anchor = params.get('h') || '';
  if (sub === 'start') return LESSONS.some((l) => l.id === slug) ? { view: 'start', slug, anchor } : GUIDE_HOME;
  if (sub === 'how') return { view: 'how', slug: CONCEPTS.some((c) => c.id === slug) ? slug : '', anchor };
  if (sub === 'apps') return { view: 'apps', slug: '', anchor };
  if (sub !== 'docs') return GUIDE_HOME;
  //  프로젝트 화면의 「연결된 지식」 도움말 링크(옛 주소). 그 설명은 프로젝트 문서의 절로 옮겼다.
  if (slug === 'wiki' && params.get('focus') === 'required') { slug = 'projects'; anchor = 'knowledge'; }
  if (slug in DOC_LEGACY) slug = DOC_LEGACY[slug];
  if (!slug) return { view: 'docs', slug: '', anchor: '' };
  if (!hasDoc(slug)) return GUIDE_HOME;
  return { view: 'docs', slug, anchor };
}

/** 주소(#/learn…)를 푼다. 가이드의 주소가 아니면 null. */
export function guideWhereOfHash(hash: string): GuideWhere | null {
  const h = String(hash || '');
  if (!/^#\/learn(\/|\?|$)/.test(h)) return null;
  const q = h.indexOf('?');
  const segs = (q >= 0 ? h.slice(2, q) : h.slice(2)).split('/').filter(Boolean);
  return parseGuideRoute(segs, new URLSearchParams(q >= 0 ? h.slice(q + 1) : ''));
}

/** 같은 장인가(절만 다르면 같은 장이다). */
export const samePlace = (a: GuideWhere | null, b: GuideWhere): boolean => !!a && a.view === b.view && a.slug === b.slug;
