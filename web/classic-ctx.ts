// classic-ctx.ts — 클래식 화면(위키 · 프로젝트 보드 · 그 밖의 액자 안 페이지)의 우클릭 메뉴(#3784).
//  새 셸은 이 화면들을 iframe(액자)에 싣는다. 액자 안은 다른 문서라 셸의 배선(v2/main.ts)이 닿지 않으므로
//  **같은 엔진·같은 배선을 이 문서에서 한 번 더** 건다. 셸 화면을 옮기는 일은 부모 창에 한 줄 보낸다
//  (ctx-registry.requestOpenRoute → 'lively:open-route').
//  ★ 줄에 [⋯] 가 있으면 우클릭은 그것을 대신 누른다(#6565) — 종전엔 우클릭이 제 행 몇 줄에 「더 보기…」 를 붙여, 같은 줄에 메뉴가 두 벌이었다.
import { mountCtxMenus, registerCtx, registerCtxCommon, registerCtxSurface, requestOpenRoute } from './v2/ctx-registry.js';
import type { CtxRow } from './v2/ctx-menu.js';
import { commonRows } from './v2/ctx-shell.js';
import { wikiDocMenu } from './wiki-doc-menu.js';
import { openWikiPeek } from './wiki-doc.js';

/** 지금 주소의 화면을 다시 그린다(main.ts 의 route 가 듣는다 — undo.ts 와 같은 길). */
const redraw = (): void => { window.dispatchEvent(new HashChangeEvent('hashchange')); };

let mounted = false;
export function mountClassicCtx(): void {
  if (mounted) return;
  mounted = true;
  document.body.dataset.ctxSurface = 'classic';
  mountCtxMenus(document.body, { longPress: true, menuKey: true });

  // ── 위키 — 목록 줄은 ⋯ 를 대신 누르고, ⋯ 가 없는 트리 줄은 같은 문서 메뉴를 바로 띄운다 ──
  for (const kind of ['wikidoc', 'wikifolder']) registerCtx(kind, (hit) => {
    const name = String(hit.data.name || ''); if (!name) return null;
    const more = hit.el.querySelector<HTMLElement>('.pjv-trow-more');
    if (more) return { rows: [], more };
    return wikiDocMenu({ name, title: hit.data.title || name, is_folder: kind === 'wikifolder' }, { peek: () => openWikiPeek(name, { originEl: hit.el }), after: redraw });
  });
  //  문서 화면은 글을 읽는 자리다 — 글을 골라 두었으면 «복사» 가 먼저고, 아니면 머리줄의 ⋯ 와 같은 메뉴다.
  registerCtx('wikipage', (hit) => ({ rows: [], picked: [], more: hit.el.querySelector<HTMLElement>('.wk-more') }));

  // ── 프로젝트 보드 — 줄의 ⋯ ──
  for (const kind of ['pboard', 'ptask']) registerCtx(kind, (hit) => ({ rows: [], more: hit.el.querySelector<HTMLElement>(':scope > .pjv-trow .pjv-trow-more') }));

  // ── 빈 자리 · 공통 ───────────────────────────────────────────────────
  registerCtxSurface('classic', () => {
    const h = location.hash || '';
    const rows: CtxRow[] = [];
    if (/^#\/(knowledge|k)\b/.test(h)) rows.push({ label: '새 문서', icon: 'plus', run: () => requestOpenRoute('#/knowledge/new') }, { label: '위키 첫 화면', icon: 'wiki', run: () => requestOpenRoute('#/knowledge') });
    rows.push({ label: '새로고침', icon: 'refresh', run: () => location.reload() });
    return rows;
  });
  registerCtxCommon((ev, at) => commonRows(ev, at));
}
