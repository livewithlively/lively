// 설명서(#6917). 화면마다 전부 적은 문서 묶음이다(원고는 docs-content.ts).
//  첫 화면에는 문 하나만 두고, 찾기와 링크로 닿는다. 여기서는 왼쪽에 문서 목록, 가운데에 본문, 오른쪽에 「이 문서에서」 가 선다.
import { el } from '@lively/ui';
import { DOC_AS_OF, DOC_GROUPS, DOC_PAGES, type DocGroup, type DocPage } from './docs-content.js';
import type { GuideEnv } from './env.js';
import { guideIcon } from './icon.js';
import { pager, tocOf } from './parts.js';
import { renderGuideDoc, type GuideSec } from './render.js';
import { guideHref, guideHrefOf } from './route.js';

export const docOf = (slug: string): DocPage | null => DOC_PAGES.find((p) => p.slug === slug) || null;
const groupOf = (slug: string): DocGroup | null => DOC_GROUPS.find((g) => g.slugs.includes(slug)) || null;
/** 묶음 순서대로 늘어놓은 문서. 이전과 다음이 이 순서를 따른다. */
const ordered = (): DocPage[] => DOC_GROUPS.flatMap((g) => g.slugs.map(docOf)).filter((p): p is DocPage => !!p);

function asOf(): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(DOC_AS_OF);
  return m ? Number(m[1]) + '년 ' + Number(m[2]) + '월 ' + Number(m[3]) + '일의 화면을 기준으로 적었습니다.' : '';
}

/** 설명서의 문서 목록(왼쪽). cur 가 비면 켜진 줄이 없다. */
function nav(cur: string): HTMLElement {
  return el('aside', { class: 'gm-nav', 'aria-label': '설명서 문서 목록' },
    el('a', { class: 'gm-nav-top' + (cur ? '' : ' on'), href: guideHrefOf({ view: 'docs', slug: '' }) }, guideIcon('list', 'gm-nav-ic'), el('span', { text: '설명서 목차' })),
    ...DOC_GROUPS.map((g) => el('div', { class: 'gm-nav-g' },
      el('h2', { text: g.title }),
      el('ul', {}, ...g.slugs.map((s) => {
        const p = docOf(s);
        return p ? el('li', {}, el('a', { class: 'gd-nav-a' + (s === cur ? ' on' : ''), href: guideHref(s), 'aria-current': s === cur ? 'page' : null, text: p.title })) : null;
      })))));
}

/** 설명서 목차. */
export function manualIndexView(_env: GuideEnv): HTMLElement {
  return el('div', { class: 'gm gm-index' },
    nav(''),
    el('article', { class: 'gm-main' },
      el('header', { class: 'gc-head' },
        el('p', { class: 'gd-kicker' }, el('a', { href: '#/learn', text: '사용 가이드' })),
        el('h1', { class: 'gd-h1', text: '설명서' }),
        el('p', { class: 'gc-one', text: '모든 화면과 기능을 자세히 적은 문서 ' + DOC_PAGES.length + '장입니다. 처음이라면 「시작하기」부터 보는 것을 권합니다.' })),
      ...DOC_GROUPS.map((g) => el('section', { class: 'gm-group', id: 'gd-' + g.key, 'data-sec': g.key },
        el('header', {}, guideIcon(g.icon, 'gm-group-ic'), el('div', {}, el('h2', { text: g.title }), el('p', { text: g.hint }))),
        el('div', { class: 'gm-cards' }, ...g.slugs.map((s) => {
          const p = docOf(s);
          return p ? el('a', { class: 'gm-card', href: guideHref(s) }, el('b', { text: p.title }), el('span', { text: p.lead })) : null;
        })))),
      el('p', { class: 'gm-asof', text: asOf() })));
}

/** 설명서 문서 한 장. */
export function manualDocView(env: GuideEnv, page: DocPage): { root: HTMLElement; secs: GuideSec[] } {
  const list = ordered();
  const at = list.indexOf(page);
  const prev = at > 0 ? list[at - 1] : null, next = at >= 0 && at < list.length - 1 ? list[at + 1] : null;
  const group = groupOf(page.slug);
  const doc = renderGuideDoc(page.md.replace(/^#\s+[^\n]*\n/, ''), { shell: env.shell });
  const toc = tocOf(doc.secs, (id) => guideHref(page.slug, id));
  const root = el('div', { class: 'gm' + (toc ? '' : ' no-toc') },
    nav(page.slug),
    el('article', { class: 'gm-main' },
      el('header', { class: 'gc-head' },
        el('p', { class: 'gd-kicker' }, el('a', { href: guideHrefOf({ view: 'docs', slug: '' }), text: '설명서' }), group ? el('span', { text: group.title }) : null),
        el('h1', { class: 'gd-h1', text: page.title }),
        el('p', { class: 'gc-one', text: page.lead })),
      doc.body,
      el('p', { class: 'gm-asof', text: asOf() }),
      pager(prev ? { label: prev.title, href: guideHref(prev.slug) } : null, next ? { label: next.title, href: guideHref(next.slug) } : null)),
    toc);
  return { root, secs: doc.secs };
}
