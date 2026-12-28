// v2/ctx-registry.ts — 우클릭 **배선**(#3784). 화면에 흩어진 「우클릭하면 무엇을 띄울까」를 한 자리에 모은다.
//
//  왜 위임(delegation)인가: 목록 행은 8초마다 다시 그려진다(사이드바·곁칸). 행마다 리스너를 달면 그릴 때마다 다시
//  달아야 하고 빠뜨린 자리가 생긴다. 대신 뿌리(#v2-root / body) 하나가 듣고, 눌린 자리에서 위로 올라가며
//  **표(data-ctx)** 를 찾는다. 행은 `data-ctx="session" data-sid="…"` 만 달면 된다 — 리스너도 import 도 없다.
//
//  메뉴는 **누른 대상 하나**의 것만 띄운다(#6565 — 종전엔 항목 · 표면 · 공통 세 겹을 이어 붙여, 파일을 눌러도 «새 작업 · 통합검색» 이 따라왔다):
//   ① 고른 글 — 글을 골라 둔 채 그 위를 누르면 그 글에 할 일이 먼저다(복사 · 검색 …). 줄 · 카드 위면 그 항목의 행이 아래에 이어진다.
//   ② 항목(item) — 가장 가까운 data-ctx 표(또는 bindCtx 로 요소에 직접 묶은 제공자)가 만든 행. 머리글은 여기서 온다.
//   ③ 표가 없는 줄 · 카드 — 그 줄의 [⋯] 를 대신 누르고, [⋯] 도 없으면 줄 안의 단추와 링크로 메뉴를 만든다(autoItem).
//   ④ 표면(surface) — 빈 자리. 가장 가까운 data-ctx-surface(홈 · 알림 · 곁칸 …)의 행 + 이 화면 링크.
//
//  비켜 주는 자리(브라우저 기본 메뉴가 뜬다):
//   · 글을 치는 칸(input·textarea·contenteditable) — 붙여넣기·맞춤법은 브라우저 것이 낫다.
//   · ⇧ 를 누른 채 우클릭 — 우리 메뉴를 건너뛰는 탈출구(개발자 도구·검사 등).
//   · 이미 다른 코드가 preventDefault 한 이벤트(자료 칸·레일 독처럼 제 메뉴를 가진 자리) — 겹쳐 띄우지 않는다.
//   · iframe·webview 안 — 그 문서의 일이다(클래식 화면은 그 문서 안에서 같은 배선을 다시 건다: web/main.ts).
//  ⚠ 여기서는 값도 신호도 만들지 않는다 — 제공자가 준 행을 그릴 뿐이다. 곁칸 격리(#1819)는 제공자가 지킨다.
import { closeCtxMenu, copyText, ctxIsOpen, showCtxMenu, withCtxAt, type CtxRow } from './ctx-menu.js';
import { toast } from '../lib/overlay.js';
import { touchOnly } from '../lib/touch-only.js';
import { EMBEDDED } from './embed.js';

/** 셸에게 「이 주소를 (새 탭에) 열어 달라」 — 부품·클래식 액자처럼 탭 API 가 없는 자리가 쓴다.
 *  같은 창이면 window 로, 액자 안이면 부모 창으로 postMessage 한다(main.ts 가 'lively:open-route' 를 받는다).
 *  newTab 이 아니면 그냥 주소를 바꾼다(액자 안에서는 액자 안 주소가 바뀐다 — 셸 탭은 그대로). */
export function requestOpenRoute(href: string, newTab = false, rememberSource = false): void {
  if (!newTab) { location.hash = href; return; }
  const w: Window = EMBEDDED && window.parent && window.parent !== window ? window.parent : window;
  try { w.postMessage({ type: 'lively:open-route', href, ...(rememberSource ? { rememberSource } : {}) }, location.origin); }
  catch (_) { location.hash = href; }
}

/** 사람에게 줄 이 화면 · 이 항목의 주소. 액자(?embed=1) 안에서도 셸 주소가 되게 그 표식을 뗀다 — 안 떼면 받은 사람은 사이드바 없는 화면을 본다. */
export function shareUrl(href: string): string {
  try { const u = new URL(href, location.href); u.searchParams.delete('embed'); return u.toString(); } catch (_) { return href; }
}
/** 메뉴의 «새 창에서 열기» — 손가락만 있는 기기에는 새 창이 없어 행도 없다. */
export function windowRow(href: string, label = '새 창에서 열기'): CtxRow[] {
  return touchOnly() ? [] : [{ label, icon: 'window', run: () => { window.open(shareUrl(href), '_blank', 'noopener'); } }];
}
/** 복사하는 행. text 가 함수면 누를 때 받아 온다(본문처럼 큰 것). */
export function copyRow(label: string, text: string | (() => Promise<string>), done = '복사했습니다.', icon = 'copy'): CtxRow {
  return { label, icon, run: () => {
    void (typeof text === 'function' ? text() : Promise.resolve(text)).then((t) => copyText(t)).then((ok) => { if (ok) toast(done); })
      .catch((e: any) => toast('복사하지 못했습니다. ' + ((e && e.message) || '다시 시도해 주세요.'), true));
  } };
}
export const copyLinkRow = (href: string, label = '링크 복사'): CtxRow => copyRow(label, shareUrl(href), '링크를 복사했습니다.', 'link');

export interface CtxHit {
  /** 표를 단 요소(가장 가까운 것). */
  el: HTMLElement;
  /** data-ctx 값(또는 bindCtx 요소는 그 요소의 data-ctx, 없으면 'bound'). */
  kind: string;
  /** 그 요소의 dataset — id 류는 여기서 읽는다. */
  data: DOMStringMap;
}
export interface CtxEvent {
  e: MouseEvent;
  x: number; y: number;
  /** 눌린 자리의 요소. **SVG 일 수 있다**(아이콘) — HTMLElement 로 좁히지 마라(#3784 실측: 아이콘 위에서 메뉴가 통째로 안 떴다). */
  target: Element;
  /** 우클릭 시점의 선택 글(공백 제거). 없으면 ''. */
  selection: string;
  /** 눌린 자리의 링크(a[href]) — 있으면. */
  link: HTMLAnchorElement | null;
  /** 눌린 자리의 그림 — 있으면. */
  img: HTMLImageElement | null;
  /** 이 배선의 뿌리(#v2-root 또는 body). */
  root: HTMLElement;
}
export interface CtxResult {
  rows: CtxRow[]; title?: string; sub?: string;
  /** 글을 읽는 자리(대화의 답 · 내 말)가 준다 — 글을 골라 두었으면 rows 대신 이것을 «복사» 아래에 잇는다. */
  picked?: CtxRow[];
  /** 이 항목의 메뉴를 여는 단추([⋯]) — 주면 rows 대신 그것을 누른다. 같은 줄의 [⋯] 와 우클릭이 같은 메뉴가 되게. */
  more?: HTMLElement | null;
  /** 이 항목의 메뉴만 띄운다 — 표면(곁칸 빈 자리의 «칸에 넣기…»)·공통 행을 잇지 않는다. 메뉴가 제 안에서 완결된 자리가 쓴다
   *  (곁칸 독: macOS 독 메뉴처럼 그 앱의 것만, #4443). 행이 비어도 머리글이 있으면 «여기엔 메뉴가 없다» 로 브라우저 메뉴까지 막는다. */
  only?: boolean;
}
export type CtxProvider = (hit: CtxHit, ev: CtxEvent) => CtxRow[] | CtxResult | null | undefined | void;

const kinds = new Map<string, CtxProvider>();
const surfaces = new Map<string, CtxProvider>();
const bound = new WeakMap<HTMLElement, CtxProvider>();
const boundSurface = new WeakMap<HTMLElement, CtxProvider>();
const commons: Array<(ev: CtxEvent, at: CtxPlace) => CtxRow[]> = [];
/** 공통 행을 어디에 붙이나 — 고른 글 · 표 없는 링크나 그림 · 빈 자리. */
export type CtxPlace = 'text' | 'link' | 'blank';

/** 종류(data-ctx 값)에 제공자를 건다. 같은 종류를 다시 걸면 갈아 끼운다. 돌려주는 함수로 뗀다. */
export function registerCtx(kind: string, p: CtxProvider): () => void {
  kinds.set(kind, p);
  return () => { if (kinds.get(kind) === p) kinds.delete(kind); };
}
/** 표면(data-ctx-surface 값)에 제공자를 건다 — 빈 자리 우클릭. */
export function registerCtxSurface(name: string, p: CtxProvider): () => void {
  surfaces.set(name, p);
  return () => { if (surfaces.get(name) === p) surfaces.delete(name); };
}
/** 요소 하나에 제공자를 직접 묶는다 — 닫힌 클로저(칸 안의 go/back 같은 것)를 쓰는 부품용. 요소가 죽으면 같이 사라진다(WeakMap). */
export function bindCtx(node: HTMLElement, p: CtxProvider): void { bound.set(node, p); }
/** 요소 하나를 **표면**으로 묶는다 — 곁칸 한 벌(pn-wrap)처럼 인스턴스마다 닫힌 값을 가진 빈 자리 메뉴. */
export function bindCtxSurface(node: HTMLElement, p: CtxProvider): void { boundSurface.set(node, p); }
/** 고른 글 · 링크 · 그림 · 이 화면 링크 — 어느 화면에서나 같은 행. */
export function registerCtxCommon(f: (ev: CtxEvent, at: CtxPlace) => CtxRow[]): () => void {
  commons.push(f);
  return () => { const i = commons.indexOf(f); if (i >= 0) commons.splice(i, 1); };
}

const EDIT_SEL = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';
/** data-* 읽기 — SVGElement 도 dataset 을 갖지만 Element 타입엔 없다(아이콘 위 우클릭, #3784). */
const dset = (n: Element): DOMStringMap | undefined => (n as HTMLElement | SVGElement).dataset;
const FRAME_SEL = 'iframe, webview';
/** 우리 메뉴 자신과 그 막 — 그 위에서 우클릭하거나 길게 누르면 **아무것도 안 띄운다**(네이티브도 아니다). */
const OWN_MENU_SEL = '.pn-ctx, .pn-ctx-scrim, .tctx';

function norm(r: CtxRow[] | CtxResult | null | undefined | void): CtxResult | null {
  if (!r) return null;
  if (Array.isArray(r)) return r.length ? { rows: r } : null;
  return (r.rows && r.rows.length) || r.more ? r : (r.title ? r : null);
}

// ── 표가 없는 줄 · 카드(#6565) ─────────────────────────────────────────────────
//  화면마다 줄의 종류가 수백 가지라 표를 일일이 달면 새 화면이 늘 빠진다(2026-12-28 순회: 96화면 412종이 바탕 메뉴만 떴다).
//  줄에는 이미 할 수 있는 일이 단추로 서 있으므로 그것을 읽는다 — 이름도 하는 일도 그 단추의 것이라 화면과 어긋나지 않는다.
/** [⋯] — 그 줄의 메뉴를 여는 단추. */
const MORE_SEL = '[data-ctx-more], [aria-label="더 보기"], [aria-label="더보기"], [aria-haspopup="menu"][aria-label$=" 더 보기"], .pjv-trow-more, .v2-sa-more, .wk-more';
/** 줄 · 카드로 치는 것. 화면을 통째로 싸는 상자(section · main · aside)는 아니다. */
const ROW_SEL = 'a[href], button, summary, tr, li, article, [role="button"], [role="listitem"], [role="option"], [role="row"], [role="tab"], [data-ctx-row]';
const ROW_CLS = /(?:^|[\s_-])(?:row|card|item|tile|li|line|chip)(?:$|[\s_-])/i;
const NOT_ROW_SEL = 'body, main, aside, nav, header, section, form, dialog, [role="dialog"], [role="toolbar"], [role="tablist"], [role="list"], [data-ctx-surface]';
const DANGER_WORD = /삭제|휴지통|지우기|제거|끊기|로그아웃|비활성/;
const AUTO_MAX = 8;
const clean = (s: string | null | undefined): string => String(s || '').replace(/\s+/g, ' ').trim();
const shown = (n: Element): boolean => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
/** 단추의 이름 — 단추가 정해 둔 이름(data-ctx-name)이 있으면 그것(비워 두었으면 메뉴에 세우지 않는다), 없으면 화면에 적힌 글이 먼저다. 그림만 있는 단추는 aria-label, 그다음 title 의 첫 마디. */
export function actName(b: Element): string {
  if (b.hasAttribute('data-ctx-name')) return clean(b.getAttribute('data-ctx-name'));
  const seen = (clean((b as HTMLElement).innerText) || clean(b.textContent))   // 마우스를 올려야 보이는 단추는 innerText 가 비어 있다
    .replace(/^[^\p{L}\p{N}[(「]+\s*/u, '').replace(/\s*[→↗›»✓✕×▾▸⌄]+$/u, '');   // 글 앞뒤의 그림 글자(✓ ✕ ＋ ↗)는 이름이 아니다
  const head = (k: string): string => clean(b.getAttribute(k)).split(/\s+[—–-]\s+|[.(]/)[0].trim();
  //  문장은 설명이지 이름이 아니다 · 끌어서 하는 일은 누르는 일이 아니다
  for (const t of [seen, head('aria-label'), head('title')]) if (t && t.length <= 24 && /[가-힣a-z]/i.test(t) && !/(니다|세요|어요|아요|해요)$|^(드래그|끌어)/.test(t)) return t;
  return '';
}
function rowOf(t: Element, root: Element): Element | null {
  for (let n: Element | null = t; n && n !== root && n !== document.body; n = n.parentElement) {
    if (n.matches(NOT_ROW_SEL)) return null;
    const cls = typeof n.className === 'string' ? n.className : '';
    if (!n.matches(ROW_SEL) && !ROW_CLS.test(cls)) continue;
    //  단추 · 링크를 눌렀으면 그것이 든 줄까지 올라가 본다 — «이 줄에 할 일» 이 그 단추 하나보다 쓸모 있다.
    if (n.matches('a[href], button, summary, [role="button"]')) {
      let up = n.parentElement, left = 4;
      while (up && up !== root && left-- > 0 && !up.matches(NOT_ROW_SEL)) {
        if ((up.matches('tr, li, article, [role="listitem"], [role="row"], [data-ctx-row]') || ROW_CLS.test(typeof up.className === 'string' ? up.className : '')) && up.querySelectorAll(ROW_SEL).length <= 12) return up;
        up = up.parentElement;
      }
    }
    return n;
  }
  return null;
}
const FIELD_SEL = 'textarea, select, [contenteditable=""], [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="button"])';
/** 줄처럼 보여도 «대상» 이 아닌 것 — 글칸이 든 줄(설정 · 폼)과 단추만 모인 조작 줄(입력창 아랫줄 · 도구 줄). 거기 단추는 눈앞에 있으니 메뉴로 되풀이하지 않는다.
 *  단추만 있어도 같은 모양이 늘어서 있으면 목록의 줄이다. */
function isBar(row: Element): boolean {
  if (row.querySelector(FIELD_SEL)) return true;
  if (row.matches('a[href], button, summary, [role="button"]') || row.querySelector('a[href]')) return false;
  const btns = [...row.querySelectorAll('button, [role="button"]')];
  const inBtns = btns.reduce((n, b) => n + clean(b.textContent).length, 0);
  if (!btns.length || clean(row.textContent).length - inBtns > 1) return false;
  const c = row.classList[0];
  return ![...(row.parentElement?.children || [])].some((x) => x !== row && x.tagName === row.tagName && (!c || x.classList[0] === c));
}
/** 이 단추가 상자(row) 안의 다른 줄에 딸렸나 — 한 건짜리 목록을 담은 카드의 머리에서 그 한 건의 [⋯] 를 누르지 않는다. */
function innerRow(b: Element, row: Element): boolean {
  for (let n = b.parentElement; n && n !== row; n = n.parentElement) if (bound.has(n) || dset(n)?.ctx || n.matches('tr, li, [role="row"], [role="listitem"]')) return true;
  return false;
}
/** 제 메뉴가 있는 줄을 둘 이상 담은 상자(태스크 묶음 카드 …) — 안의 단추는 저마다 딴 줄의 것이라 한 메뉴로 섞지 않는다. */
function holdsRows(row: Element): boolean {
  let n = 0;
  for (const x of row.querySelectorAll('*')) if ((bound.has(x as HTMLElement) || dset(x)?.ctx) && ++n > 1) return true;
  return false;
}
/** 표가 없는 줄의 메뉴. more = 대신 누를 [⋯], rows = 줄 안의 단추와 링크로 만든 행. 줄이 아니면 null. */
export function autoItem(target: Element, root: Element): { more?: HTMLElement; rows: CtxRow[]; title?: string } | null {
  if (target.closest(EDIT_SEL)) return null;
  const row = rowOf(target, root);
  if (!row) return null;
  const more = row.matches(MORE_SEL + ', [aria-haspopup="menu"]') ? row : [...row.querySelectorAll(MORE_SEL)].filter((n) => !(n as HTMLButtonElement).disabled);
  const one = Array.isArray(more) ? (more.length === 1 ? more[0] : null) : more;
  if (one && !innerRow(one, row)) return { more: one as HTMLElement, rows: [] };
  if (isBar(row) || holdsRows(row)) return null;
  const title = clean((row.querySelector('b, strong, h2, h3, h4, [class*="title"], [class*="name"], .t, .n') as HTMLElement | null)?.textContent).slice(0, 80) || undefined;
  const rows: CtxRow[] = [], names = new Set<string>();
  const acts = row.matches('button, summary, [role="button"]') && !row.querySelector('button, a[href], [role="button"]') ? [] : [...row.querySelectorAll('button, [role="button"], a[href]')];
  for (const b of acts) {
    if (rows.length >= AUTO_MAX) break;
    if ((b as HTMLButtonElement).disabled || b.getAttribute('aria-disabled') === 'true' || b.matches(MORE_SEL + ', .hint-i, [role="switch"]') || b.closest(OWN_MENU_SEL) || !b.getClientRects().length) continue;   // 감춘 단추는 지금 못 하는 일이다
    const name = actName(b);
    if (!name || names.has(name) || name === title || (b.tagName === 'A' && !shown(b))) continue;
    if (!b.hasAttribute('data-ctx-name') && !clean(b.textContent) && clean(row.textContent).includes(name)) continue;   // 그림 단추가 줄 이름을 되풀이할 뿐이면 무엇을 하는지 알 수 없다
    names.add(name);
    rows.push({ label: name, danger: DANGER_WORD.test(name) || undefined, run: () => (b as HTMLElement).click() });
  }
  rows.sort((a, b) => Number(!!a.danger) - Number(!!b.danger));
  const cut = rows.findIndex((r) => r.danger);
  if (cut > 0) rows.splice(cut, 0, { sep: true, label: '' });
  return { rows, title };
}

/** 그 자리에서 메뉴 행을 모은다. 띄우지는 않는다(테스트·프로그램 호출용). more 가 오면 행 대신 그 [⋯] 를 누른다. */
export function collectCtx(target: Element, ev: CtxEvent): { rows: CtxRow[]; title?: string; sub?: string; more?: HTMLElement } | null {
  let item: CtxResult | null = null;
  let itemEl: Element | null = null;
  let surface: CtxResult | null = null;
  let n: Element | null = target;
  while (n && n !== ev.root.parentElement) {
    if (!item) {
      const bp = bound.get(n as HTMLElement);
      const d = dset(n);
      const kind = d ? d.ctx : undefined;
      const p = bp || (kind ? kinds.get(kind) : undefined);
      if (p) {
        const hit: CtxHit = { el: n as HTMLElement, kind: kind || 'bound', data: dset(n) as DOMStringMap };
        try { item = norm(p(hit, ev)); } catch (_) { item = null; }   // 제공자가 던져도 메뉴 전체를 잃지 않는다(#3784)
        if (item) itemEl = n;
      }
    }
    if (!surface) {
      const bs = boundSurface.get(n as HTMLElement);
      const sd = dset(n);
      const sname = sd ? sd.ctxSurface : undefined;
      const sp = bs || (sname ? surfaces.get(sname) : undefined);
      if (sp) { try { surface = norm(sp({ el: n as HTMLElement, kind: sname || 'surface', data: dset(n) as DOMStringMap }, ev)); } catch (_) { surface = null; } }
    }
    if (item && (surface || item.only)) break;
    n = n.parentElement;
  }
  void itemEl;
  if (item && item.only) return { rows: item.rows, title: item.title, sub: item.sub };   // 이 항목의 것만(CtxResult.only)
  const common = (at: CtxPlace): CtxRow[] => commons.flatMap((f) => { try { return f(ev, at) || []; } catch (_) { return []; } });
  // 겹은 **같은 이름이 이미 있으면** 뺀다. 앞 겹이 이긴다.
  const rows: CtxRow[] = [];
  const seen = new Set<string>();
  const put = (add: CtxRow[]): void => {
    const fresh = add.filter((r) => r.sep || !seen.has(r.label));
    if (!fresh.some((r) => !r.sep)) return;
    if (rows.length) rows.push({ sep: true, label: '' });
    for (const r of fresh) { rows.push(r); if (!r.sep) seen.add(r.label); }
  };
  const done = (title?: string, sub?: string): { rows: CtxRow[]; title?: string; sub?: string } | null => (rows.length ? { rows, title, sub } : null);
  if (ev.selection) {
    const text = common('text');
    put(item?.picked ? [...text.slice(0, 1), ...item.picked, ...text.slice(1)] : text);
    if (item && !item.picked) put(item.rows);
    if (rows.length) return done(item && !item.picked ? item.title : undefined, item && !item.picked ? item.sub : undefined);
  }
  if (item) {
    //  읽는 자리(답 · 문서 본문) 안의 링크와 그림은 따로 연다 · 복사한다. 줄 제목이 링크인 것은 그 줄의 메뉴로 충분하다.
    if (item.picked && (ev.link || ev.img)) put(common('link'));
    if (item.more) return done() || { rows: [], more: item.more };
    put(item.rows);
    return done(item.title, item.sub);
  }
  const auto = autoItem(target, ev.root);
  if (auto?.more) return { rows: [], more: auto.more };
  if (auto) {
    put(common('link')); put(auto.rows);
    if (rows.length) return done(auto.title);
  } else if (ev.link || ev.img) { put(common('link')); if (rows.length) return done(); }
  if (surface) put(surface.rows);
  put(common('blank'));
  return done(surface?.title, surface?.sub);
}
/** 모은 것을 띄운다 — [⋯] 를 대신 누를 때는 그 메뉴가 누른 자리에 서게 한다. */
function present(got: { rows: CtxRow[]; title?: string; sub?: string; more?: HTMLElement }, x: number, y: number): void {
  if (got.more) { withCtxAt(x, y, () => got.more!.click()); return; }
  showCtxMenu(x, y, got.rows, { title: got.title, sub: got.sub });
}

function eventOf(e: MouseEvent, target: Element, root: HTMLElement, x: number, y: number): CtxEvent {
  let selection = '';
  try { selection = String(window.getSelection()?.toString() || '').trim(); } catch (_) { /* noop */ }
  // 선택이 눌린 자리와 무관하면(다른 칸의 옛 선택) 선택으로 치지 않는다.
  if (selection) {
    try {
      const sel = window.getSelection();
      const a = sel && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
      const box = a && (a.nodeType === 1 ? (a as HTMLElement) : a.parentElement);
      if (box && !box.contains(target) && !target.contains(box)) selection = '';
    } catch (_) { /* noop */ }
  }
  const link = target.closest('a[href]') as HTMLAnchorElement | null;
  const img = (target.tagName === 'IMG' ? target : target.closest('img')) as HTMLImageElement | null;
  return { e, x, y, target, selection, link, img, root };
}

/** 프로그램에서 띄운다(길게 누르기·메뉴 키). 띄울 것이 있었으면 true. */
export function openCtxAt(target: Element, x: number, y: number, root: HTMLElement, e?: MouseEvent): boolean {
  const ev = eventOf(e || new MouseEvent('contextmenu', { clientX: x, clientY: y, bubbles: true }), target, root, x, y);
  const got = collectCtx(target, ev);
  if (!got) return false;
  present(got, x, y);
  return true;
}

/** 뿌리 하나에 배선을 건다(bubble 단계 — 제 메뉴를 가진 자리가 먼저 받고 preventDefault 하면 여기선 비켜 준다). */
export function mountCtxMenus(root: HTMLElement, opts: { longPress?: boolean; menuKey?: boolean } = {}): () => void {
  const onCtx = (e: MouseEvent): void => {
    if (e.defaultPrevented || e.shiftKey) return;
    //  ⚠ `instanceof HTMLElement` 로 좁히지 않는다 — **아이콘은 SVGElement 라 그 가드에 전부 걸렸다**(#3784 실측:
    //   홈 앱 타일·아카이브 표의 아이콘 위에서 우클릭하면 macOS 네이티브 메뉴가 떴다). Element 면 충분하다:
    //   closest·classList·dataset 은 SVGElement 에도 있다.
    const t = e.target as Element | null;
    if (!t || t.nodeType !== 1 || typeof t.closest !== 'function') return;
    if (t.closest(OWN_MENU_SEL)) { e.preventDefault(); return; }   // 메뉴 위에서 네이티브가 뜨면 안 된다
    if (t.closest(FRAME_SEL)) return;
    if (t.closest(EDIT_SEL)) return;
    let got: ReturnType<typeof collectCtx> = null;
    try { got = collectCtx(t, eventOf(e, t, root, e.clientX, e.clientY)); } catch (_) { got = null; }
    if (!got) return;                      // 아무도 할 말이 없으면 브라우저 메뉴
    e.preventDefault(); e.stopPropagation();
    try { present(got, e.clientX, e.clientY); } catch (_) { /* 이미 preventDefault 했다 — 빈 메뉴가 네이티브보다 낫다 */ }
  };
  root.addEventListener('contextmenu', onCtx);

  // 메뉴 키(≣ · ⇧F10) — 포커스 든 요소 자리에서 띄운다. 키보드만으로도 같은 메뉴에 닿게.
  const onKey = (e: KeyboardEvent): void => {
    if (!opts.menuKey) return;
    if (!(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) return;
    const a = document.activeElement as Element | null;
    if (!a || typeof a.closest !== 'function' || !root.contains(a) || a.closest(EDIT_SEL) || a.closest(FRAME_SEL)) return;
    if (ctxIsOpen()) { closeCtxMenu(); return; }
    const r = a.getBoundingClientRect();
    if (openCtxAt(a, Math.round(r.left + Math.min(24, r.width / 2)), Math.round(r.bottom - 4), root)) { e.preventDefault(); e.stopPropagation(); }
  };
  root.addEventListener('keydown', onKey);

  // 손가락으로 길게 누르기(터치) — 우클릭이 없는 자리. 550ms, 8px 넘게 움직이면 취소(레일 독과 같은 규칙).
  let lp = 0; let lpX = 0; let lpY = 0; let lpT: Element | null = null;
  const lpCancel = (): void => { if (lp) { window.clearTimeout(lp); lp = 0; } lpT = null; };
  //  메뉴를 띄운 그 손가락이 떨어지며 만드는 클릭은 버린다 — 안 버리면 메뉴 밑에서 그 항목이 열린다(파일 · 세션 줄).
  //   그 손가락의 것만이다: 누른 그 자리의 클릭이고, 손을 뗀 지 0.4초 안이다(뒤에 오는 키보드 · 음성 안내의 누름은 건드리지 않는다).
  let eat: Element | null = null;
  const onClick = (e: MouseEvent): void => {
    const held = eat, t = e.target as Element | null; eat = null;
    if (held && t && (held.contains(t) || t.contains(held))) { e.preventDefault(); e.stopPropagation(); }
  };
  const onDown = (e: PointerEvent): void => {
    eat = null;
    if (!opts.longPress || e.pointerType !== 'touch') return;
    const t = e.target as Element | null;
    if (!t || typeof t.closest !== 'function' || t.closest(EDIT_SEL) || t.closest(FRAME_SEL) || t.closest(OWN_MENU_SEL)) return;
    lpCancel(); lpX = e.clientX; lpY = e.clientY; lpT = t;
    lp = window.setTimeout(() => {
      lp = 0;
      const tt = lpT; lpT = null;
      if (!tt || !tt.isConnected) return;
      //  아이폰은 길게 눌러도 contextmenu 를 안 낸다 — 대신 내 준다. 제 메뉴를 가진 자리(자료 칸의 파일)가 먼저 받고, 없으면 위 onCtx 가 모은다.
      const ev = new MouseEvent('contextmenu', { clientX: lpX, clientY: lpY, bubbles: true, cancelable: true });
      tt.dispatchEvent(ev);
      if (ev.defaultPrevented) { eat = tt; try { navigator.vibrate?.(8); } catch (_) { /* noop */ } }
    }, 550);
  };
  const onMove = (e: PointerEvent): void => { if (lp && (Math.abs(e.clientX - lpX) > 8 || Math.abs(e.clientY - lpY) > 8)) lpCancel(); };
  root.addEventListener('contextmenu', lpCancel, true);   // 안드로이드는 제 contextmenu 를 낸다 — 두 번 띄우지 않는다
  root.addEventListener('click', onClick, true);
  root.addEventListener('pointerdown', onDown, true);
  root.addEventListener('pointermove', onMove, true);
  const onUp = (): void => { lpCancel(); const held = eat; if (held) window.setTimeout(() => { if (eat === held) eat = null; }, 400); };
  root.addEventListener('pointerup', onUp, true);
  root.addEventListener('pointercancel', onUp, true);
  return () => {
    root.removeEventListener('contextmenu', onCtx);
    root.removeEventListener('keydown', onKey);
    root.removeEventListener('contextmenu', lpCancel, true);
    root.removeEventListener('click', onClick, true);
    root.removeEventListener('pointerdown', onDown, true);
    root.removeEventListener('pointermove', onMove, true);
    root.removeEventListener('pointerup', onUp, true);
    root.removeEventListener('pointercancel', onUp, true);
  };
}
