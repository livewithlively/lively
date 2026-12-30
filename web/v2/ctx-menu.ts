// v2/ctx-menu.ts — 우클릭 메뉴 **엔진**(#3784). 화면 어디서 부르든 같은 메뉴 한 벌.
//  종전 panes-kit.ctxMenu(자료 칸·사이드바 프로젝트 행·레일 독·곁칸 탭)는 이 파일로 위임된다 — 호출 서명은 그대로다.
//  이 파일이 아는 것: 좌표·행 목록 → DOM. **무엇을 띄울지**는 모른다(그건 ctx-registry.ts 가 화면에서 모은다).
//
//  더한 것(종전 ctxMenu 대비):
//   · 키보드 — ↑↓ Home End 로 옮기고 Enter/Space 로 누르고 → 로 하위 메뉴, ← Esc 로 닫는다(맥·윈도 메뉴 관례).
//   · 하위 메뉴(sub) — 오른쪽에 펼친다. 화면 오른쪽 끝이면 왼쪽으로 뒤집는다.
//   · 머리글(title) — 「무엇에 대한 메뉴인가」를 맨 위에 한 줄(세션 이름·파일 이름). 항목이 많아질수록 이게 있어야 읽힌다.
//   · 아이콘·힌트(단축키)·체크 표시 — 있는 행만 그린다. 하나라도 아이콘이 있으면 열을 맞춘다.
//   · 닫힘 — 밖 클릭·Esc·창 blur(iframe 이 포커스를 가져갈 때)·**사람이 굴린** 스크롤(wheel·touchmove)·크기 변경. 열려 있던 포커스는 돌려준다.
//     ⚠ `scroll` 이벤트로 닫지 않는다(#4351, 2026-09-26 실측): 곁칸 부품(태스크·사이드바 목록)은 8초 틱마다 목록을 통째로 다시 그리고
//     `scrollTop` 을 되돌리는데, 그 되그림이 `scroll` 을 두 번 쏜다(비웠을 때 0 으로 → 되돌릴 때 원래 값). document capture 로 듣던
//     메뉴는 그 순간 «아무도 안 건드렸는데» 닫혔다 — 목록이 스크롤돼 있을 때만 재현돼 «될 때 있고 안 될 때 있다» 로 보였다.
//     사람의 스크롤은 wheel·touchmove 로 잡히고, 스크롤바 드래그는 pointerdown(away) 이 잡는다. 프로그램 스크롤은 메뉴를 못 닫는다.
//   · 폰(640px 이하)에서는 누른 자리가 아니라 **화면 아래에서 올라오는 판**으로 선다(#6565, 원준 2026-12-27 «파일메뉴 저거 실화냐») — 아래 showSheet.
//     종전엔 데스크톱 메뉴가 좁은 화면에 그대로 떠, 항목이 많으면 화면을 덮고 시계까지 가렸다. 부르는 쪽은 모른다(호출 서명이 같다).
//  ⚠ 메뉴는 늘 하나만 산다 — 새로 띄우면 앞 것을 지운다. body 에 붙으므로 곁칸 격리(#1819)와 무관하다(값도 신호도 안 만진다).
import { el } from '../lib/dom.js';
import { icon as lineIcon } from './icons.js';
import { popIn, popOut } from '../lib/pop-motion.js';   // #5869 안 05 — 단추로 연 메뉴만 누른 자리에서 자라난다
import { PHONE_MQ } from '../lib/phone-layout.js';
import { toast } from '../lib/overlay.js';

export interface CtxRow {
  label: string;
  run?: () => void;
  /** 위험색(삭제·휴지통) — 맨 아래에 두는 관례. */
  danger?: boolean;
  /** 구분선. label 은 무시된다. */
  sep?: boolean;
  /** 누를 수 없음(흐리게). 왜 안 되는지는 hint 로 말한다. */
  off?: boolean;
  /** icons.ts 의 이름. */
  icon?: string;
  /** 오른쪽 흐린 글 — 단축키(⌘C) 또는 짧은 부연. */
  hint?: string;
  /** 체크 표시(토글 항목). */
  checked?: boolean;
  /** 하위 메뉴 — 있으면 run 은 무시된다. 함수면 펼치는 순간에 부르고, 받은 again 을 부르면 펼쳐진 채로 다시 만든다(받는 중이던 목록이 왔을 때). */
  sub?: CtxRow[] | ((again: () => void) => CtxRow[]);
  /** 구획 머리글(누를 수 없는 작은 글). */
  head?: boolean;
  /** 누른 뒤 메뉴를 닫지 않는다(토글을 연달아 누를 때). */
  keep?: boolean;
}

export interface CtxOpts {
  /** 머리글 — 「이 메뉴는 무엇에 대한 것인가」. 비면 안 그린다. */
  title?: string;
  /** 머리글 아래 흐린 한 줄(종류·상태). */
  sub?: string;
  /** 머리글 왼쪽 그림(파일 미리보기) — 폰의 아래 판에서만 보인다. */
  lead?: Node;
  onClose?: () => void;
  minWidth?: number;
}

const MENU_CLS = 'pn-ctx';
const MARGIN = 6;
let openRoot: HTMLElement | null = null;
let openClose: (() => void) | null = null;

export function ctxIsOpen(): boolean { return !!openRoot && openRoot.isConnected; }
export function closeCtxMenu(): void { openClose?.(); }

/** 구분선 정리 — 연속·맨 앞·맨 뒤의 구분선을 턴다(모으는 쪽이 신경 쓰지 않아도 되게). */
export function tidyRows(rows: CtxRow[]): CtxRow[] {
  const out: CtxRow[] = [];
  for (const r of rows) {
    if (!r) continue;
    if (r.sep) { if (out.length && !out[out.length - 1].sep) out.push(r); continue; }
    out.push(r);
  }
  while (out.length && out[out.length - 1].sep) out.pop();
  return out;
}

const subRows = (r: CtxRow, again: () => void): CtxRow[] => tidyRows((typeof r.sub === 'function' ? r.sub(again) : r.sub) || []);
const iconCol = (rows: CtxRow[]): boolean => rows.some((r) => !!r.icon || r.checked !== undefined);

/** 행 단추 하나의 그림 — 떠 있는 메뉴와 폰의 아래 판이 같은 붓을 쓴다. 눌렀을 때의 일은 부르는 쪽이 단다. */
function rowButton(r: CtxRow, hasIcon: boolean, hint: string | undefined): HTMLButtonElement {
  const b = el('button', {
    class: 'pn-ctx-i' + (r.danger ? ' danger' : '') + (r.sub ? ' has-sub' : '') + (r.checked ? ' checked' : ''),
    type: 'button', role: r.sub ? 'menuitem' : (r.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'),
    'aria-haspopup': r.sub ? 'menu' : null, 'aria-checked': r.checked !== undefined ? String(!!r.checked) : null,
    tabindex: '-1',
  }) as HTMLButtonElement;
  if (hasIcon) {
    const ic = el('span', { class: 'pn-ctx-ic', 'aria-hidden': 'true' });
    if (r.checked) ic.append(lineIcon('check', 'v2-ic pn-ctx-svg'));
    else if (r.icon) ic.append(lineIcon(r.icon, 'v2-ic pn-ctx-svg'));
    b.append(ic);
  }
  b.append(el('span', { class: 'pn-ctx-l', text: r.label }));
  if (hint) b.append(el('span', { class: 'pn-ctx-hint', text: hint }));
  if (r.sub) b.append(el('span', { class: 'pn-ctx-chev', 'aria-hidden': 'true' }, lineIcon('chevR', 'v2-ic pn-ctx-svg')));
  if (r.off) b.disabled = true;
  return b;
}

/** 메뉴를 띄운 그 손가락(길게 누르기)이 떨어지며 만드는 클릭은 항목을 누르지 않는다 — 메뉴가 손가락 밑에 서므로, 안 막으면 떼는 순간 「삭제」가 눌린다.
 *  잡는 것은 메뉴가 선 직후의, 메뉴 안에서 시작하지 않은 손가락 클릭뿐이다. 키보드 · 음성 안내의 누름(detail 0)은 건드리지 않는다. */
const STRAY_MS = 800;
function ignoreStrayClick(root: HTMLElement): void {
  const born = performance.now();
  let began = false;
  root.addEventListener('pointerdown', () => { began = true; }, true);
  root.addEventListener('click', (e: MouseEvent) => {
    if (!began && e.detail > 0 && performance.now() - born < STRAY_MS) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}

// ── 폰의 아래 판 ─────────────────────────────────────────────────────────────
//  아이폰 앱들이 [⋯] 를 여는 방식이다: 배경을 어둡게 깔고 아래에서 올라오고, 무엇에 대한 메뉴인지 맨 위에 적고, 묶음을 카드로 나눈다.
//  · 하위 메뉴는 옆에 띄울 자리가 없다 — 같은 판의 내용이 바뀌고 [‹] 로 돌아온다.
//  · 단축키 글(⌘C)은 적지 않는다 — 폰엔 그 키가 없다. 그 밖의 부연(«뷰어 탭»)은 그대로 적는다.
//  · 닫기 — 배경을 누르거나, 판을 아래로 끌거나, 손잡이를 누른다. 배경은 손가락이 **떨어질 때** 닫는다(누르는 순간 막을 걷으면
//    같은 손가락의 클릭이 밑에 있던 화면으로 간다).
//  · 자판이 접히며 화면 높이가 바뀌는 것으로는 닫지 않는다(폭이 바뀌면 = 돌리면 닫는다).
//  · 액자(iframe) 안의 화면은 종전처럼 누른 자리에 띄운다 — 액자의 아래쪽은 아이폰 앱의 탭 막대 밑일 수 있다.
const SHEET_OPEN = 'pn-ctx-sheet-open';   // <html> 표시 — 아이폰 앱의 탭 막대를 걷고 상단 바에 막을 얹는 자리(phone-chrome.ts)가 이 변화를 본다
const SHEET_OUT_MS = 280;                 // 49-v2-ctx.css .pn-ctx-sheet.pop-out 와 같은 길이
const KEY_HINT = /^(?:[⌘⌥⇧⌃⌫⌦↩↵]|(?:Ctrl|Alt|Shift|Cmd)\b|(?:Esc|Enter|Space|Delete|Backspace|F\d{1,2})$)/;
const asSheet = (): boolean => window.top === window && window.matchMedia(PHONE_MQ).matches;
/** 지금 떠 있는 아래 판의 막(없으면 null). */
export function ctxSheetScrim(): HTMLElement | null { return document.querySelector<HTMLElement>('.pn-ctx-scrim:not(.pop-out)'); }

function showSheet(first: CtxRow[], opts: CtxOpts): () => void {
  const prevFocus = document.activeElement as HTMLElement | null;
  const html = document.documentElement, width = window.innerWidth;
  const scrim = el('div', { class: 'pn-ctx-scrim', 'aria-hidden': 'true' }) as HTMLElement;
  const grab = el('button', { class: 'pn-ctx-grab', type: 'button', tabindex: '-1', 'aria-label': '메뉴 닫기' }) as HTMLButtonElement;
  const head = el('div', { class: 'pn-ctx-sh-head' }) as HTMLElement;
  const list = el('div', { class: 'pn-ctx-sh-list', role: 'menu' }) as HTMLElement;
  //  화면을 막는 창이다 — 화면 읽기 도구가 막 뒤의 화면으로 넘어가지 않게 aria-modal 을 단다.
  const root = el('div', { class: MENU_CLS + ' pn-ctx-sheet', role: 'dialog', 'aria-modal': 'true', tabindex: '-1' }, grab, head, list) as HTMLElement;
  ignoreStrayClick(root);
  const levels: Array<{ rows: CtxRow[]; title?: string }> = [{ rows: first }];

  const close = (): void => {
    if (openRoot !== root) return;
    openRoot = null; openClose = null;
    html.classList.remove(SHEET_OPEN);
    popOut(scrim, () => scrim.remove(), SHEET_OUT_MS);
    popOut(root, () => root.remove(), SHEET_OUT_MS);
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('hashchange', close);
    //  포커스를 돌려준다. 글 칸으로는 돌려주지 않는다 — 폰에서는 그 순간 자판이 다시 올라온다.
    const a = document.activeElement;
    if (prevFocus?.isConnected && prevFocus !== document.body && (a === document.body || root.contains(a))
      && !/^(input|textarea)$/i.test(prevFocus.tagName) && !prevFocus.isContentEditable) {
      try { prevFocus.focus({ preventScroll: true }); } catch (_) { /* noop */ }
    }
    opts.onClose?.();
  };
  const away = (e: Event): void => {
    if (!root.isConnected) { scrim.remove(); close(); return; }   // 누가 판을 엔진 밖에서 떼었다 — 막과 듣던 것을 거둔다
    const t = e.target as Node;
    if (!root.contains(t) && t !== scrim) close();
  };
  const onBlur = (): void => { if (document.activeElement && document.activeElement.tagName === 'IFRAME') close(); };
  const onResize = (): void => { if (window.innerWidth !== width || !asSheet()) close(); };
  //  판을 띄운 그 손가락(길게 누르기)이 떨어지며 만드는 클릭은 세지 않는다 — 막에서 시작한 누름만 닫는다.
  let pressed = false;
  scrim.addEventListener('pointerdown', () => { pressed = true; });
  scrim.addEventListener('click', () => { if (pressed) close(); });
  grab.onclick = () => close();

  const paint = (): void => {
    const { rows, title } = levels[levels.length - 1];
    if (levels.length > 1) {
      const b = el('button', { class: 'pn-ctx-back', type: 'button', tabindex: '-1', 'aria-label': '뒤로' }, lineIcon('chevL', 'v2-ic pn-ctx-svg')) as HTMLButtonElement;
      b.onclick = back;
      head.replaceChildren(b, el('b', { class: 'pn-ctx-title-t', text: title || '' }));
    } else if (opts.title) {
      head.replaceChildren(...(opts.lead ? [el('span', { class: 'pn-ctx-lead', 'aria-hidden': 'true' }, opts.lead)] : []),
        el('div', { class: 'pn-ctx-title' }, el('b', { class: 'pn-ctx-title-t', text: opts.title }), opts.sub ? el('span', { class: 'pn-ctx-title-s', text: opts.sub }) : null));
    } else head.replaceChildren();
    root.setAttribute('aria-label', title || opts.title || '메뉴');
    const hasIcon = iconCol(rows);
    list.classList.toggle('has-ic', hasIcon);
    const kids: HTMLElement[] = [];
    let group: HTMLElement | null = null;
    for (const r of rows) {
      if (r.sep) { group = null; continue; }
      if (r.head) { group = null; kids.push(el('div', { class: 'pn-ctx-head', text: r.label }) as HTMLElement); continue; }
      if (!group) { group = el('div', { class: 'pn-ctx-grp', role: 'group' }) as HTMLElement; kids.push(group); }
      const b = rowButton(r, hasIcon, r.hint && !KEY_HINT.test(r.hint) ? r.hint : undefined);
      if (r.sub) b.onclick = () => into(r);
      else b.onclick = () => { if (!r.keep) close(); r.run?.(); };
      group.append(b);
    }
    list.replaceChildren(...kids);
    list.scrollTop = 0;
  };
  /** 판의 내용을 바꾼다 — 높이가 달라지면 이어서 움직인다(뚝 끊기지 않게). */
  const swap = (): void => {
    const h0 = root.offsetHeight;
    paint();
    const h1 = root.offsetHeight;
    if (h0 !== h1 && typeof root.animate === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      root.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: 240, easing: 'cubic-bezier(.32, .72, 0, 1)' });
    }
    root.focus({ preventScroll: true });
  };
  /** 하위 메뉴로 — 같은 판의 내용이 바뀐다. */
  const into = (r: CtxRow): void => {
    const level = { rows: [] as CtxRow[], title: r.label };
    const again = (): void => {
      if (openRoot !== root || levels[levels.length - 1] !== level) return;   // 그새 닫았거나 [‹] 로 나왔다
      level.rows = subRows(r, again); swap();
    };
    level.rows = subRows(r, again);
    if (level.rows.length) { levels.push(level); swap(); }
  };
  function back(): void { if (levels.length > 1) { levels.pop(); swap(); } }

  // ── 키보드(폰에 붙인 자판 · 좁힌 창) ──
  const onKey = (e: KeyboardEvent): void => {
    if (!root.isConnected) { scrim.remove(); close(); return; }
    const live = [...list.querySelectorAll<HTMLButtonElement>('.pn-ctx-i:not(:disabled)')];
    const i = live.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number): void => { live[(n + live.length) % live.length]?.focus(); };
    switch (e.key) {
      case 'Escape': close(); break;
      case 'ArrowDown': go(i < 0 ? 0 : i + 1); break;
      case 'ArrowUp': go(i < 0 ? live.length - 1 : i - 1); break;
      case 'Home': go(0); break;
      case 'End': go(live.length - 1); break;
      case 'ArrowRight': if (live[i]?.classList.contains('has-sub')) live[i].click(); break;
      case 'ArrowLeft': back(); break;
      case 'Enter': case ' ': if (i < 0) return; live[i].click(); break;
      case 'Tab': break;   // 판 밖으로 포커스가 새지 않게
      default: return;
    }
    e.preventDefault(); e.stopPropagation();
  };

  // ── 아래로 끌어 닫기 — 목록이 맨 위에 있을 때(또는 머리를 잡았을 때)만. 짧게 놓으면 제자리로 돌아온다. ──
  let y0 = 0, dy = 0, t0 = 0, drag = false;
  const rest = (): void => { root.style.transition = root.style.transform = ''; };
  root.addEventListener('touchstart', (e: TouchEvent) => {
    if (drag && dy) rest();   // 끄는 중에 둘째 손가락이 닿았다 — 끌기를 그만두고 제자리로
    drag = e.touches.length === 1 && (!list.contains(e.target as Node) || list.scrollTop <= 0);
    y0 = e.touches[0].clientY; dy = 0; t0 = e.timeStamp;
  }, { passive: true });
  root.addEventListener('touchmove', (e: TouchEvent) => {
    if (!drag) return;
    const d = e.touches[0].clientY - y0;
    if (!dy && d < 6) { if (d < -6) drag = false; return; }   // 아직 끄는 게 아니다 · 위로 굴리는 중이다
    dy = Math.max(1, d);
    e.preventDefault();
    root.style.transition = 'none'; root.style.transform = 'translateY(' + dy + 'px)';
  }, { passive: false });
  const drop = (e: TouchEvent): void => {
    if (!drag || !dy) { drag = false; return; }
    drag = false;
    rest();
    if (e.type === 'touchend' && (dy > 96 || (dy > 24 && dy / Math.max(1, e.timeStamp - t0) > .5))) close();
  };
  root.addEventListener('touchend', drop);
  root.addEventListener('touchcancel', drop);

  paint();
  document.body.append(scrim, root);
  openRoot = root; openClose = close;
  html.classList.add(SHEET_OPEN);
  root.focus({ preventScroll: true });
  window.setTimeout(() => {   // 메뉴를 만든 그 누름이 아직 흐르는 중일 수 있다 — 한 박자 뒤에 듣는다
    if (openRoot !== root) return;
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onResize);
    window.addEventListener('hashchange', close);   // 화면이 바뀌었다(뒤로 가기 · 알림) — 앞 화면의 메뉴가 새 화면을 막지 않게
  }, 0);
  return close;
}

//  우클릭이 줄의 [⋯] 를 대신 누를 때 — 그 단추는 제 자리 아래에 메뉴를 세우지만, 사람이 누른 곳은 다른 자리다.
let placeAt: { x: number; y: number } | null = null;
/** fn 이 그 안에서 띄우는 메뉴를 (x, y) 에 세운다. */
export function withCtxAt(x: number, y: number, fn: () => void): void {
  placeAt = { x, y };
  try { fn(); } finally { placeAt = null; }
}

/** 줄의 [⋯] 가 여는 메뉴 — 단추 아래, 오른쪽 끝을 단추에 맞춘다. 우클릭이 대신 눌렀으면 누른 자리에 선다(withCtxAt). */
export function showRowMenu(btn: Element, rows: CtxRow[], opts: CtxOpts = {}): () => void {
  const r = btn.getBoundingClientRect();
  return showCtxMenu(r.right - 200, r.bottom + 4, rows, opts);
}

/** 메뉴 하나를 띄운다. 돌려주는 함수로 닫을 수 있다. */
export function showCtxMenu(x: number, y: number, rows: CtxRow[], opts: CtxOpts = {}): () => void {
  if (placeAt) { x = placeAt.x; y = placeAt.y; }
  closeCtxMenu();
  const list = tidyRows(rows);
  if (!list.length) return () => { /* 띄울 것이 없다 */ };
  if (asSheet()) return showSheet(list, opts);
  const prevFocus = document.activeElement as HTMLElement | null;
  const root = el('div', { class: MENU_CLS, role: 'menu', tabindex: '-1' }) as HTMLElement;
  ignoreStrayClick(root);
  if (opts.minWidth) root.style.minWidth = opts.minWidth + 'px';
  if (opts.title) {
    root.append(el('div', { class: 'pn-ctx-title' },
      el('b', { class: 'pn-ctx-title-t', text: opts.title, title: opts.title }),
      opts.sub ? el('span', { class: 'pn-ctx-title-s', text: opts.sub }) : null));
  }
  const subs: HTMLElement[] = [];   // 열려 있는 하위 메뉴(깊이 순)
  const closeSubsFrom = (depth: number): void => { while (subs.length > depth) subs.pop()!.remove(); };
  const close = (): void => {
    if (openRoot !== root) return;
    closeSubsFrom(0);
    popOut(root, () => root.remove());   // 포인터로 열고 포인터로 닫을 때만 140ms — 그동안 pointer-events: none
    openRoot = null; openClose = null;
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('wheel', onScroll, true);
    document.removeEventListener('touchmove', onScroll, true);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('resize', close);
    // 마우스로 닫으면 메뉴가 잠시 남는다. 다음 창이 사라질 메뉴 행을 복귀 위치로 기억하기 전에 초점을 돌려준다.
    const active = document.activeElement;
    if (prevFocus?.isConnected && prevFocus !== document.body && (active === document.body || root.contains(active))) {
      try { prevFocus.focus({ preventScroll: true }); } catch (_) { /* noop */ }
    }
    opts.onClose?.();
  };
  const inMenus = (n: Node | null): boolean => !!n && (root.contains(n) || subs.some((s) => s.contains(n)));
  //  누가 메뉴 요소를 엔진 밖에서 떼어 버렸다(부품의 destroy 등) — 듣던 것을 거두고 아무것도 가로채지 않는다.
  //   종전엔 요소만 사라지고 문서의 Esc 가로채기가 남아, 다음 메뉴가 열릴 때까지 **어디서든 Esc 가 삼켜졌다**(#3870 실측).
  const orphan = (): boolean => { if (root.isConnected) return false; close(); return true; };
  const away = (e: Event): void => { if (orphan()) return; if (!inMenus(e.target as Node)) close(); };
  // 사람이 굴릴 때만 — wheel·touchmove. `scroll` 은 프로그램 되그림(8초 틱)에도 나서 쓰지 않는다(머리말 ⚠).
  const onScroll = (e: Event): void => { if (!inMenus(e.target as Node)) close(); };
  const onBlur = (): void => { if (document.activeElement && document.activeElement.tagName === 'IFRAME') close(); };

  // ── 행 그리기 — 한 단(level)의 목록을 만든다. 하위 메뉴도 같은 붓. ───────────────
  const paintList = (host: HTMLElement, items: CtxRow[], depth: number): HTMLButtonElement[] => {
    const hasIcon = iconCol(items);
    const btns: HTMLButtonElement[] = [];
    for (const r of items) {
      if (r.sep) { host.append(el('div', { class: 'pn-ctx-sep', role: 'separator' })); continue; }
      if (r.head) { host.append(el('div', { class: 'pn-ctx-head', text: r.label })); continue; }
      const b = rowButton(r, hasIcon, r.hint);
      if (r.off) { /* 누를 수 없는 행 — 손을 얹어도 아무 일 없다 */ }
      else if (r.sub) {
        let t = 0;
        b.addEventListener('pointerenter', () => { window.clearTimeout(t); t = window.setTimeout(() => openSub(b, r, depth + 1), 140); });
        b.addEventListener('pointerleave', () => window.clearTimeout(t));
        b.onclick = () => openSub(b, r, depth + 1, true);
      } else {
        b.addEventListener('pointerenter', () => { closeSubsFrom(depth); b.focus({ preventScroll: true }); });
        b.onclick = () => { if (!r.keep) close(); r.run?.(); };
      }
      host.append(b);
      btns.push(b);
    }
    return btns;
  };

  const openSub = (anchor: HTMLButtonElement, r: CtxRow, depth: number, focusFirst = false): void => {
    const menu = el('div', { class: MENU_CLS + ' pn-ctx-sub', role: 'menu', tabindex: '-1' }) as HTMLElement;
    const items = subRows(r, () => { if (openRoot === root && subs[depth - 1] === menu) openSub(anchor, r, depth, menu.contains(document.activeElement)); });
    closeSubsFrom(depth - 1);
    const btns = paintList(menu, items, depth);
    document.body.append(menu);
    subs.push(menu);
    const a = anchor.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    let left = a.right + 2;
    if (left + m.width > window.innerWidth - MARGIN) left = Math.max(MARGIN, a.left - m.width - 2);   // 오른쪽이 모자라면 왼쪽으로
    const top = Math.max(MARGIN, Math.min(a.top - 5, window.innerHeight - m.height - MARGIN));
    menu.style.left = left + 'px'; menu.style.top = top + 'px';
    wireKeys(menu, btns, depth);
    if (focusFirst && btns.length) btns[0].focus({ preventScroll: true });
  };

  // ── 키보드 — 단마다 리스너를 하나씩. 지금 포커스가 든 단이 받는다. ───────────────
  const wireKeys = (menu: HTMLElement, btns: HTMLButtonElement[], depth: number): void => {
    menu.addEventListener('keydown', (e: KeyboardEvent) => {
      const live = btns.filter((b) => !b.disabled);
      if (!live.length) return;
      const i = live.indexOf(document.activeElement as HTMLButtonElement);
      const go = (n: number): void => { live[(n + live.length) % live.length].focus({ preventScroll: true }); };
      switch (e.key) {
        case 'ArrowDown': e.preventDefault(); go(i < 0 ? 0 : i + 1); break;
        case 'ArrowUp': e.preventDefault(); go(i < 0 ? live.length - 1 : i - 1); break;
        case 'Home': e.preventDefault(); go(0); break;
        case 'End': e.preventDefault(); go(live.length - 1); break;
        case 'ArrowRight': { e.preventDefault(); const b = live[i]; if (b && b.classList.contains('has-sub')) b.click(); break; }
        case 'ArrowLeft': if (depth > 0) { e.preventDefault(); const parentBtn = parentAnchor(depth); closeSubsFrom(depth - 1); parentBtn?.focus({ preventScroll: true }); } break;
        case 'Enter': case ' ': { e.preventDefault(); const b = live[i]; if (b) b.click(); break; }
        case 'Tab': e.preventDefault(); break;   // 메뉴 밖으로 포커스가 새지 않게
        default: return;
      }
      e.stopPropagation();
    });
  };
  const parentAnchor = (depth: number): HTMLButtonElement | null => {
    const host = depth <= 1 ? root : subs[depth - 2];
    return (host?.querySelector('.pn-ctx-i.has-sub:focus, .pn-ctx-i.has-sub.open') as HTMLButtonElement | null)
      || (host?.querySelector('.pn-ctx-i.has-sub') as HTMLButtonElement | null);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (orphan()) return;
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); return; }
    // 메뉴 밖에 포커스가 있어도(우클릭 직후) 화살표는 메뉴로 들어온다.
    if (!inMenus(document.activeElement) && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault(); e.stopPropagation();
      const first = root.querySelector('.pn-ctx-i:not(:disabled)') as HTMLButtonElement | null;
      first?.focus({ preventScroll: true });
    }
  };

  const btns = paintList(root, list, 0);
  document.body.append(root);
  openRoot = root; openClose = close;
  // 화면 밖으로 나가지 않게 — 오른쪽·아래 끝에서 뒤집는다(좁은 곁칸에서 우클릭하면 늘 걸린다).
  const r = root.getBoundingClientRect();
  root.style.left = Math.max(MARGIN, Math.min(x, window.innerWidth - r.width - MARGIN)) + 'px';
  root.style.top = Math.max(MARGIN, Math.min(y, window.innerHeight - r.height - MARGIN)) + 'px';
  popIn(root);   // 단추로 연 드롭다운(showCtxMenu(r.left, r.bottom + 4, …) 꼴)은 누른 자리에서 자라나고, contextmenu 로 연 메뉴는 그대로 선다
  wireKeys(root, btns, 0);
  root.focus({ preventScroll: true });
  // ⚠ 우클릭을 만든 그 pointerdown 이 아직 흐르는 중일 수 있다 — 한 박자 뒤에 듣기 시작한다.
  window.setTimeout(() => {
    if (openRoot !== root) return;
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('wheel', onScroll, { capture: true, passive: true });
    document.addEventListener('touchmove', onScroll, { capture: true, passive: true });
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', close);
  }, 0);
  return close;
}

/** 클립보드에 쓴다. 결과를 돌려준다 — 실패는 여기서 이미 알렸다. */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (_) {
    //  권한이 없거나 http 주소다 — 보이지 않는 글칸에 담아 브라우저의 옛 복사 명령을 쓴다. 그것도 안 되면 그렇다고 말한다.
    const ta = el('textarea', { readonly: 'true', style: 'position:fixed;left:-9999px;top:0', 'aria-hidden': 'true' }) as HTMLTextAreaElement;
    ta.value = text; document.body.append(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (__) { ok = false; }
    ta.remove();
    if (!ok) toast('복사하지 못했습니다. 브라우저 설정에서 클립보드 권한을 허용해 주세요.', true);
    return ok;
  }
}
