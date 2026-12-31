// 「사용 가이드」 앱의 틀(#6917, 2026-12-28 전면 재제작). 입구는 main.ts 다. 주소가 정본이다(route.ts).
//  머리 줄(이름 · 네 갈래 · 찾기) 아래에 화면 하나가 선다. 글을 읽는 화면이 아니라 그림을 넘겨 보는 화면이다.
//   · 시작하기(home.ts · lesson.ts)   짧은 영상을 장면마다 한 문장씩 넘겨 보는 단계 여덟 개
//   · 원리(pages.ts · scenes.ts)      그림 한 장을 한 부분씩 짚으며 넘겨 보는 다섯 장
//   · 앱(pages.ts)                    아이콘을 늘어놓고 고른 앱 하나만 설명한다
//   · 설명서(manual.ts)               화면마다 전부 적은 문서. 찾기와 링크로 닿고, 절은 접혀 있다
//  원고: guide-content.ts(윗층) · clip-slides.ts(영상의 장면 글) · docs-content.ts(설명서).
//  넘겨 보는 판은 deck.ts, 본문 그리기는 render.ts, 도식은 figures.ts · scenes.ts, 찾기는 search.ts.
//  클래식 화면(?ui=classic)도 같은 함수를 부른다. 그때는 env.shell=false 라 칸을 채우지 않고 문서 흐름대로 길게 그린다.
import { el, replaceKids } from '@lively/ui';
import type { GuideEnv } from './env.js';
import { TASK_GROUPS, conceptOf, lessonOf } from './guide-content.js';
import { homeView } from './home.js';
import { guideIcon } from './icon.js';
import { lessonView } from './lesson.js';
import { docOf, manualDocView, manualIndexView } from './manual.js';
import { releaseClips } from './media.js';
import { appsView, conceptIndexView, conceptView } from './pages.js';
import { guideWhereOfHash, samePlace, type GuideViewKind, type GuideWhere } from './route.js';
import { guideFind, type GuideFound } from './search.js';

export { guideHref, guideHrefOf, guideWhereOfHash, parseGuideRoute, GUIDE_HOME, type GuideWhere } from './route.js';
export type { GuideEnv } from './env.js';

export const GUIDE_TITLE = '사용 가이드';

/** 탭 이름. 걸음 · 원리 · 문서를 보고 있으면 그 제목을 쓴다. */
export function guideTabTitle(where: GuideWhere): string {
  if (where.view === 'docs') return (where.slug && docOf(where.slug)?.title) || (where.slug ? GUIDE_TITLE : '설명서');
  if (where.view === 'start') return lessonOf(where.slug)?.title || GUIDE_TITLE;
  if (where.view === 'how') return conceptOf(where.slug)?.title || '원리';
  if (where.view === 'apps') return '앱 한눈에 보기';
  return GUIDE_TITLE;
}

// ── 화면 하나의 상태. 호스트마다 하나(같은 호스트에 다시 그리면 머리 줄은 두고 아래 화면만 바꾼다) ──
interface Frame {
  root: HTMLElement; env: GuideEnv;
  view: HTMLElement;
  tabs: Array<{ kind: GuideViewKind; a: HTMLElement }>;
  find: HTMLInputElement; panel: HTMLElement;
  where: GuideWhere | null;
  /** 앱 화면에서 고른 앱을 바꾼다. 앱 화면이 아니면 없다. */
  pick: ((id: string) => void) | null;
  /** 이 틀이 문서 전체에 건 듣개를 걷는다. */
  off: AbortController | null;
}
const frames = new WeakMap<HTMLElement, Frame>();

// ── 앱 안 이동 ──────────────────────────────────────────────────────────────
//  가이드 안을 오가는 것은 이 앱이 스스로 듣는다. 셸은 탭 키가 같은 주소끼리는 다시 그리지 않는다
//   (v2/main.ts onHash: routeKey 가 같으면 주소만 갱신, tabs.ts 가 #/learn… 을 한 탭 키로 접는다). 자료 앱과 같은 규칙이다.
//  ★ 이 듣개가 없던 첫 판(2026-09-27)은 목록을 눌러도 주소만 바뀌고 본문이 그대로였다. 주소로 직접 연 화면만 찍어 보고 내보낸 탓이다.
//  ⚠ 그 칸이 **아직 가이드의 것일 때만** 그린다. 같은 칸에 다른 화면(세션 · 프로젝트 · 다른 앱)이 선 뒤에 가이드 주소가 오면
//   그 화면을 덮지 않고 셸에 맡긴다.
let mounted: { host: HTMLElement; env: GuideEnv } | null = null;
let lastDrawn = '';
/** 이 칸에 지금 가이드가 서 있나. */
function ownsHost(host: HTMLElement): boolean {
  const f = frames.get(host);
  return !!f && host.isConnected && host.contains(f.root);
}
/** 주소가 바뀌었을 때 가이드가 할 일을 한다. 그렸으면 true. (hashchange 가 부른다. 시험도 이 함수를 부른다) */
export function guideOnHash(hash: string): boolean {
  if (!mounted) return false;
  if (!mounted.host.isConnected) { mounted = null; return false; }
  if (hash === lastDrawn) return false;               // 셸(또는 클래식 라우터)이 이미 그린 주소다
  const where = guideWhereOfHash(hash);
  if (!where) return false;                          // 가이드를 떠나는 이동은 셸이 그린다
  if (!ownsHost(mounted.host)) return false;         // 그 칸은 이제 다른 화면의 것이다
  if (where.redirect) { location.replace(location.pathname + location.search + where.redirect); return false; }
  renderGuideApp(mounted.host, where, mounted.env);
  return true;
}
if (typeof window !== 'undefined') window.addEventListener('hashchange', () => { guideOnHash(location.hash); });

/** 이 칸의 가이드를 치운다. */
export function leaveGuide(host: HTMLElement): void {
  if (mounted?.host === host) mounted = null;
  const f = frames.get(host);
  if (f) dropFrame(f);
  frames.delete(host);
}

/** 가이드를 그린다. 같은 호스트에 이미 서 있으면 아래 화면과 표시만 바꾼다. */
export function renderGuideApp(host: HTMLElement, where: GuideWhere, env: GuideEnv): void {
  mounted = { host, env };
  lastDrawn = typeof location !== 'undefined' ? location.hash : '';
  let f = frames.get(host) || null;
  if (!f || !host.contains(f.root) || f.env.shell !== env.shell) {
    if (f) dropFrame(f);
    f = build(env);
    frames.set(host, f);
    replaceKids(host, f.root);
  }
  const same = samePlace(f.where, where);
  //  다른 화면으로 가면 찾던 글자를 지운다(찾기 칸에 지난 글자가 남아 있지 않게).
  if (!same) { f.find.value = ''; f.panel.hidden = true; paint(f, where); }
  for (const t of f.tabs) t.a.classList.toggle('on', t.kind === (where.view === 'home' ? 'start' : where.view));
  if (where.view === 'apps') { f.pick?.(where.anchor || ''); if (!same) scrollTop(f); }
  else if (where.anchor) jumpTo(f, where.anchor, same);
  else if (!same) scrollTop(f);
}

function dropFrame(f: Frame): void { f.pick = null; releaseClips(f.view); f.off?.abort(); f.off = null; }

const TABS: Array<{ kind: GuideViewKind; label: string; href: string }> = [
  { kind: 'start', label: '시작하기', href: '#/learn' },
  { kind: 'how', label: '원리', href: '#/learn/how' },
  { kind: 'apps', label: '앱', href: '#/learn/apps' },
  { kind: 'docs', label: '설명서', href: '#/learn/docs' },
];

function build(env: GuideEnv): Frame {
  const find = el('input', { class: 'gd-find-in', type: 'search', placeholder: '가이드에서 찾기', 'aria-label': '가이드에서 찾기', autocomplete: 'off' }) as HTMLInputElement;
  const panel = el('div', { class: 'gd-find-panel', role: 'listbox', hidden: true });
  const view = el('div', { class: 'gd-view' });
  const tabs = TABS.map((t) => ({ kind: t.kind, a: el('a', { class: 'gd-tab', href: t.href, text: t.label }) }));
  const root = el('div', { class: 'gd ds3' + (env.shell ? '' : ' gd-flowmode') },
    el('header', { class: 'gd-top' },
      el('a', { class: 'gd-brand', href: '#/learn' }, guideIcon('learn', 'gd-crumb-ic'), el('span', { text: GUIDE_TITLE })),
      el('nav', { class: 'gd-tabs', 'aria-label': '가이드 메뉴' }, ...tabs.map((t) => t.a)),
      el('span', { class: 'gd-sp' }),
      el('label', { class: 'gd-find' }, guideIcon('search', 'gd-find-ic'), find, panel), env.props ?? null),
    view);
  const f: Frame = { root, env, view, tabs, find, panel, where: null, pick: null, off: typeof AbortController !== 'undefined' ? new AbortController() : null };
  wireFind(f);
  return f;
}

/** 주소를 바꾼다. 가이드 안이면 hashchange 듣개가 그리고, 밖이면 셸이 그린다. */
function go(href: string): void { location.hash = href; }

function paint(f: Frame, where: GuideWhere): void {
  releaseClips(f.view);
  f.where = where;
  f.pick = null;
  let body: HTMLElement;
  if (where.view === 'start') {
    const l = lessonOf(where.slug);
    body = l ? lessonView(f.env, l, go) : homeView(f.env);
  } else if (where.view === 'how') {
    const c = conceptOf(where.slug);
    body = c ? conceptView(f.env, c, go) : conceptIndexView(f.env);
  } else if (where.view === 'apps') {
    const apps = appsView(f.env);
    body = apps.root; f.pick = apps.pick;
  } else if (where.view === 'docs') {
    const p = docOf(where.slug);
    body = p ? manualDocView(f.env, p) : manualIndexView(f.env);
  } else body = homeView(f.env);
  f.root.dataset.view = where.view;
  replaceKids(f.view, body);
}

/** 화면이 구르는 칸. 셸 안에서는 가이드의 아래 칸이고, 클래식 화면에서는 문서 전체다. */
function scroller(f: Frame): HTMLElement | null { return f.env.shell ? f.view : null; }
function scrollTop(f: Frame): void {
  const s = scroller(f);
  if (s) s.scrollTop = 0;
  else if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') window.scrollTo(0, 0);
}

function jumpTo(f: Frame, secId: string, smooth: boolean): void {
  const target = f.view.querySelector('#gd-' + secId) as HTMLElement | null;
  if (!target) { if (!smooth) scrollTop(f); return; }
  if (target.tagName === 'DETAILS') (target as HTMLDetailsElement).open = true;   // 접어 둔 절이면 펼친다
  requestAnimationFrame(() => {
    target.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
    target.classList.add('is-target');
    setTimeout(() => target.classList.remove('is-target'), 1600);
  });
}

// ── 찾기 ────────────────────────────────────────────────────────────────────
function wireFind(f: Frame): void {
  let hits: GuideFound[] = [];
  let cur = -1;
  const close = (): void => { f.panel.hidden = true; cur = -1; f.find.blur(); };
  /** 빈 칸에서는 하고 싶은 일을 묶음별로 보여 준다. 누르면 그 방법이 적힌 곳으로 간다. */
  const suggest = (): void => {
    hits = []; cur = -1;
    replaceKids(f.panel, el('div', { class: 'gd-ask' }, ...TASK_GROUPS.map((g) => el('div', { class: 'gd-ask-g' },
      el('b', {}, guideIcon(g.icon, 'gd-ask-ic'), el('span', { text: g.title })),
      ...g.links.map((l) => el('a', { class: 'gd-ask-a', href: l.href, onclick: close, text: l.label }))))));
    f.panel.classList.add('is-ask');
    f.panel.hidden = false;
  };
  const draw = (): void => {
    const q = f.find.value.trim();
    if (!q) { suggest(); return; }
    f.panel.classList.remove('is-ask');
    hits = guideFind(q, 12);
    cur = hits.length ? 0 : -1;
    replaceKids(f.panel, ...(hits.length
      ? hits.map((h, i) => el('a', { class: 'gd-hit' + (i === cur ? ' on' : ''), href: h.href, role: 'option', onclick: () => { f.find.value = ''; close(); } },
        el('span', { class: 'gd-hit-k', text: h.kind }),
        el('span', { class: 'gd-hit-b' },
          el('span', { class: 'gd-hit-t' }, el('b', { text: h.title }), h.sub ? el('span', { text: h.sub }) : null),
          h.snippet ? el('span', { class: 'gd-hit-s', text: h.snippet }) : null)))
      : [el('p', { class: 'gd-hit-none', text: '「' + q + '」에 맞는 글이 없습니다. 다른 낱말로 찾아보세요.' })]));
    f.panel.hidden = false;
  };
  const move = (d: number): void => {
    if (!hits.length) return;
    cur = (cur + d + hits.length) % hits.length;
    Array.from(f.panel.children).forEach((n, i) => (n as HTMLElement).classList.toggle('on', i === cur));
    (f.panel.children[cur] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
  };
  f.find.addEventListener('input', draw);
  f.find.addEventListener('focus', draw);
  f.find.addEventListener('keydown', (e) => {
    const k = (e as KeyboardEvent).key;
    if ((e as KeyboardEvent).isComposing) return;      // 한글 입력 중의 Enter 는 고르기가 아니다
    if (k === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (k === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (k === 'Enter') {
      const h = hits[cur];
      if (h && !f.panel.hidden && hits.length) { e.preventDefault(); f.find.value = ''; close(); f.find.blur(); go(h.href); }
    } else if (k === 'Escape') { if (!f.panel.hidden) { e.stopPropagation(); close(); } else f.find.blur(); }
  });
  if (typeof document !== 'undefined') document.addEventListener('pointerdown', (e) => {
    if (!f.root.isConnected) return;
    const t = e.target as Node | null;
    if (t && !f.find.contains(t) && !f.panel.contains(t)) close();
  }, f.off ? { signal: f.off.signal } : undefined);
}
