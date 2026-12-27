// 설명서(#6917). 화면마다 전부 적은 문서 묶음이다(원고는 docs-content.ts).
//  찾기와 링크로 닿는 글이다. 목차는 묶음마다 문서 제목만 늘어놓는다.
//  문서 한 장은 절 제목만 보이고, 누른 절만 펼쳐진다. 주소의 ?h=<절> 이 가리키는 절은 펼쳐진 채로 열린다(app.ts).
import { el } from '@lively/ui';
import { DOC_AS_OF, DOC_GROUPS, DOC_PAGES, type DocGroup, type DocPage } from './docs-content.js';
import type { GuideEnv } from './env.js';
import { guideIcon } from './icon.js';
import { pager, tile } from './parts.js';
import { renderGuideDoc } from './render.js';
import { guideHref, guideHrefOf } from './route.js';

export const docOf = (slug: string): DocPage | null => DOC_PAGES.find((p) => p.slug === slug) || null;
const groupOf = (slug: string): DocGroup | null => DOC_GROUPS.find((g) => g.slugs.includes(slug)) || null;
/** 묶음 순서대로 늘어놓은 문서. 이전과 다음이 이 순서를 따른다. */
const ordered = (): DocPage[] => DOC_GROUPS.flatMap((g) => g.slugs.map(docOf)).filter((p): p is DocPage => !!p);

function asOf(): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(DOC_AS_OF);
  return m ? Number(m[1]) + '년 ' + Number(m[2]) + '월 ' + Number(m[3]) + '일의 화면을 기준으로 적었습니다.' : '';
}

/** 설명서 목차. 묶음마다 문서 제목만 선다. */
export function manualIndexView(_env: GuideEnv): HTMLElement {
  return el('div', { class: 'gm-index' },
    el('h1', { class: 'gd-h1 is-page', text: '설명서' }),
    el('div', { class: 'gm-groups' }, ...DOC_GROUPS.map((g) => el('section', { class: 'gm-group', id: 'gd-' + g.key, 'data-sec': g.key },
      el('h2', {}, tile(g.icon), el('span', { text: g.title })),
      el('div', { class: 'gm-cards' }, ...g.slugs.map((s) => {
        const p = docOf(s);
        return p ? el('a', { class: 'gm-card', href: guideHref(s) }, el('span', { text: p.title }), guideIcon('chevR', 'gd-more-ic')) : null;
      }))))),
    el('p', { class: 'gm-asof', text: asOf() }));
}

/** 설명서 문서 한 장. */
export function manualDocView(env: GuideEnv, page: DocPage): HTMLElement {
  const list = ordered();
  const at = list.indexOf(page);
  const prev = at > 0 ? list[at - 1] : null, next = at >= 0 && at < list.length - 1 ? list[at + 1] : null;
  const group = groupOf(page.slug);
  const doc = renderGuideDoc(page.md.replace(/^#\s+[^\n]*\n/, ''), { shell: env.shell, fold: true });
  let open = false;
  const all = el('button', { class: 'gd-linkbtn', type: 'button', text: '모두 펼치기' });
  all.addEventListener('click', () => {
    open = !open;
    for (const d of Array.from(doc.body.querySelectorAll('details'))) (d as HTMLDetailsElement).open = open;
    all.textContent = open ? '모두 접기' : '모두 펼치기';
  });
  return el('div', { class: 'gm' },
    el('aside', { class: 'gm-side' },
      el('a', { class: 'gm-back', href: guideHrefOf({ view: 'docs', slug: '' }) }, guideIcon('chevL', 'gd-more-ic'), el('span', { text: '설명서' })),
      el('h1', { class: 'gd-h1', text: page.title }),
      el('p', { class: 'gm-lead', text: page.lead }),
      doc.secs.length > 1 ? all : null,
      group ? el('nav', { class: 'gm-sib', 'aria-label': group.title + ' 문서' },
        el('h2', { text: group.title }),
        ...group.slugs.map((s) => {
          const p = docOf(s);
          return p ? el('a', { class: 'gd-nav-a' + (s === page.slug ? ' on' : ''), href: guideHref(s), 'aria-current': s === page.slug ? 'page' : null, text: p.title }) : null;
        })) : null),
    el('article', { class: 'gm-main' },
      doc.body,
      el('p', { class: 'gm-asof', text: asOf() }),
      pager(prev ? { label: prev.title, href: guideHref(prev.slug) } : null, next ? { label: next.title, href: guideHref(next.slug) } : null)));
}
