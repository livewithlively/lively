import { applyNativeBars, foldWide, nativeBarsSide, onNativeBars } from './native-bars.js';
import { phoneDocumentId, phoneNative, phoneSearchState } from './phone-native.js';
import type { icon } from './icons.js';
import type { DockPage } from './phone-dock.js';
import { closeCtxMenu, ctxSheetScrim } from './ctx-menu.js';
import { docFullPane } from './doc-full.js';

type Controls = { workspace: HTMLElement; profile: HTMLElement; menu: HTMLElement; apps: HTMLElement; aside: HTMLElement };
function hex(value: string, fallback: string): string {
  const v = value.trim();
  if (v === 'transparent' || /^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(v)) return fallback;
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  if (/^#[0-9a-f]{3}$/i.test(v)) return '#' + [...v.slice(1)].map((c) => c + c).join('');
  const rgb = /^rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/.exec(v);
  return rgb ? '#' + rgb.slice(1, 4).map((n) => Math.min(255, +n).toString(16).padStart(2, '0')).join('') : fallback;
}
function face(node: HTMLElement | null): { image?: string; text: string; background: string; foreground: string } {
  const style = node ? getComputedStyle(node) : null;
  const image = node?.querySelector('img')?.getAttribute('src') || '';
  const background = hex(style?.backgroundColor || '', '');
  return {
    ...(/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(image) && image.length <= 262144 ? { image } : {}),
    text: [...(node?.textContent?.trim() || '?')].slice(0, 3).join(''),
    background: background || '#33425C', foreground: background ? hex(style?.color || '', '#ffffff') : '#ffffff',
  };
}
//  화면 위에 뜨는 것 — 아이폰 앱의 상단 바는 이것들이 떠도 **그 자리에 그대로** 있다(#6761).
//   종전엔 하나라도 뜨면 상단 바를 숨겼다. 그러면 웹뷰가 62pt 위로 튀고, 그 자리에 웹 상단 줄이 잠깐 대신 그려져
//   워크스페이스를 누를 때마다 상단 바가 두 모양 사이를 오갔다. 이제는 창(모달)일 때 바에도 같은 막만 얹는다. 아래 판은 웹 상단 줄과 같이 바를 덮지 않는다 — 같은 단추로 다시 닫는다.
const DIALOGS = '.ov-back,.v2-def-back,.v2set-back,.v2me-back,.v2fs';
//  화면을 통째로 바꾸는 것(전체 설정). 뒤가 비치지 않으니 막을 얹을 바도 없다 — 바를 두면 흰 막만 덮여 시계 아래에 62pt 빈 띠가 남았다(#6920).
const FULLPAGE = '.v2fs';
const onScreen = (n: HTMLElement): boolean => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
/** 막의 색과 짙기 — 웹 막의 계산된 색을 그대로 보낸다(라이트 · 다크가 저절로 맞는다). */
function dimOf(node: HTMLElement | null): { color: string; alpha: number } | null {
  const v = node ? getComputedStyle(node).backgroundColor : '';
  const m = /^rgba?\(\s*[\d.]+[, ]+[\d.]+[, ]+[\d.]+(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(v);
  if (!m) return null;
  const alpha = m[1] === undefined ? 1 : Math.min(1, +m[1]);
  return alpha > 0 ? { color: hex(v, '#000000'), alpha } : null;
}
/** 내 얼굴 메뉴(#6761) — 항목의 정본은 웹이다(mobile.ts meMenu). 아이폰 앱은 이 표를 시스템 메뉴(UIMenu)로 그리고 고른 action 만 돌려준다. symbol = 애플 SF Symbols 이름. */
export type PhoneMenu = { title: string; subtitle: string; run: () => void; items: Array<{ action: string; title: string; symbol: string; icon: Parameters<typeof icon>[0]; run: () => void }> };
export type PhoneOverlays = { closeSheets: () => void; closePad: () => void; profileMenu?: () => PhoneMenu };
export function mountPhoneChrome(root: HTMLElement, dock: HTMLElement, controls: Controls, select: (page: DockPage) => void, overlays?: PhoneOverlays): void {
  if (!phoneNative || window.top !== window) return;
  const phone = matchMedia('(max-width: 640px)'), dark = matchMedia('(prefers-color-scheme: dark)');
  const buttons = [...dock.querySelectorAll<HTMLButtonElement>('button[data-page]')];
  let seq = 0, sent = '', pending = false, suspended = false, dockActive = false, nativeHeader = false, nativeDock = false, wantsHeader = false, covered = false, rechecks = 0, recheck = 0;
  function update(): void {
    pending = false;
    // The native ACK deliberately hides the web header. Never infer wanted state from its resulting zero height.
    //  막대가 옆 열에 있으면(접는 아이폰 #6915) 시계 열이 늘 서 있다 — 터미널 · 글쓰기 중에도 숨기지 않는다.
    const side = nativeBarsSide(), shown = phone.matches || foldWide();
    //  태블릿 배치로 선 폭(펼친 화면을 세로로 쥐었을 때)에서는 터미널도 시계 아래에서 시작한다 — 그 배치의 머리줄은 시계 자리를 비우지 않는다.
    const terminal = shown && !!root.querySelector('.v2-tabpane:not([hidden]) .sc-wrap.sc-mode-term');
    const page = shown && !side ? [...document.querySelectorAll<HTMLElement>(FULLPAGE)].filter(onScreen).pop() || null : null;
    //  문서만 크게 보기(#7089) — 상단 바와 탭 막대를 함께 걷는다. 옆 열에 선 막대도 걷는다: 사람이 막대까지 치우고 문서만 보겠다고 누른 것이다.
    const doc = shown ? docFullPane() : null, fullDoc = doc && onScreen(doc) ? doc : null;
    covered = !!page || !!fullDoc;
    const headerVisible = !suspended && shown && (side || !terminal) && !covered && root.isConnected;
    // Toggle in the same task as the page change: waiting for the next ACK painted the web header for a few frames.
    wantsHeader = headerVisible;
    root.classList.toggle('v2-native-header', nativeHeader && wantsHeader);
    const workspaceOpen = document.documentElement.classList.contains('v2-wspop-open');
    const menuScrim = ctxSheetScrim();   // [⋯] 메뉴의 아래 판(ctx-menu.ts) — 화면 전체에 막을 까니 상단 바에도 같은 막을 얹는다
    const sheet = workspaceOpen || !!menuScrim;
    const dialog = [...document.querySelectorAll<HTMLElement>(DIALOGS)].filter(onScreen).pop() || null;
    const r = dock.getBoundingClientRect();
    // A rising sheet does not cover the dock on its first frame, so hit-testing alone would miss it.
    const dockWanted = !suspended && !sheet && !fullDoc && (side ? shown && root.isConnected : phone.matches && r.width > 0 && r.height > 0);
    const dockVisible = dockWanted && (side || buttons.every((button) => {
      const b = button.getBoundingClientRect(); const top = document.elementFromPoint(b.x + b.width / 2, r.y + r.height / 2);
      // No element at all: the dock is outside the viewport while the web view is being resized. Keep the last answer.
      return top ? dock.contains(top) : dockActive;
    }));
    // A closing sheet or a resize can still be in the way, and nothing in the DOM changes when it is gone. Look again for about a second.
    window.clearTimeout(recheck);
    if (dockVisible || !dockWanted) rechecks = 0;
    else if (rechecks < 10) { rechecks++; recheck = window.setTimeout(update, 100); }
    const style = getComputedStyle(root);
    const menu = overlays?.profileMenu?.();
    const message = {
      version: 1, type: 'state', documentId: phoneDocumentId,
      page: dock.querySelector<HTMLElement>('[aria-current="page"]')?.dataset.page || null,
      theme: document.documentElement.dataset.theme || (dark.matches ? 'dark' : 'light'),
      headerVisible, dockVisible, terminal, workspaceOpen,
      dim: headerVisible ? dimOf(dialog || menuScrim) : null,
      header: {
        //  앱은 이 색으로 시계 줄까지 칠한다 — 화면을 통째로 바꿨으면 그 화면의 바탕을 잇는다.
        background: hex(page || fullDoc ? getComputedStyle((page || fullDoc)!).backgroundColor : style.getPropertyValue('--v2-phone-header-bg'), dark.matches ? '#111726' : '#D0F5EB'),
        workspace: { name: controls.workspace.querySelector('.v2-mws-name')?.textContent || '워크스페이스', face: face(controls.workspace.querySelector<HTMLElement>('.v2-mws-face')) },
        profile: { name: controls.profile.getAttribute('aria-label') || '내 프로필', face: face(controls.profile.querySelector<HTMLElement>('.pava')),
          ...(menu ? { menu: { title: menu.title, subtitle: menu.subtitle, items: menu.items.map(({ action, title, symbol }) => ({ action, title, symbol })) } } : {}) },
        canSide: !controls.menu.classList.contains('no-side'), canAside: !controls.aside.hidden,
        ...(foldWide() ? { sideOpen: controls.menu.getAttribute('aria-expanded') === 'true' } : {}),   // 늘 서 있는 사이드바 — 앱 메뉴의 이름이 «접기» 로 바뀐다
      },
      search: { ...phoneSearchState },
    };
    const next = JSON.stringify(message);
    if (next === sent) return;
    try { phoneNative!.postMessage({ ...message, seq: ++seq }); sent = next; dockActive = dockVisible; nativeDock ||= dockVisible; }
    catch { dockActive = false; nativeDock = false; nativeHeader = false; root.classList.remove('v2-native-header'); }
    // An app with a system dock never paints the web one: the two use different icons, so a swap showed as a flicker (#6761).
    dock.classList.toggle('is-native', nativeDock && phone.matches);
    const webDockGone = dock.classList.contains('is-native');
    if (webDockGone) dock.setAttribute('aria-hidden', 'true'); else dock.removeAttribute('aria-hidden');
    buttons.forEach((button) => { button.tabIndex = webDockGone ? -1 : 0; });
  }
  // The hidden web dock stays in the layout to be hit-tested, but only the system dock may act.
  for (const type of ['pointerdown', 'click']) dock.addEventListener(type, (e) => { if (dock.classList.contains('is-native')) { e.stopPropagation(); e.preventDefault(); } }, true);
  const schedule = (): void => { rechecks = 0; if (!pending) { pending = true; queueMicrotask(update); } };
  new MutationObserver(schedule).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-current', 'data-theme', 'hidden', 'open', 'src'] });
  window.addEventListener('lively:native-phone-ready', (event) => {
    const d = (event as CustomEvent).detail;
    if (d?.version !== 1 || d.documentId !== phoneDocumentId) return;
    // While a terminal or a full page owns the screen the native bar is away on purpose; keep the knowledge that this app has one.
    applyNativeBars(d);
    if (d.headerVisible === true) nativeHeader = true; else if (!d.terminal && !covered) nativeHeader = false;
    root.classList.toggle('v2-native-header', nativeHeader && wantsHeader);
    if (Number.isFinite(d.safeAreaTop)) { const top = `${Math.max(0, d.safeAreaTop)}px`; root.style.setProperty('--v2-native-safe-top', top); document.documentElement.style.setProperty('--v2-phone-overlay-top', d.terminal ? top : '0px'); }
  });
  window.addEventListener('lively:native-dock-select', (event) => {
    const d = (event as CustomEvent).detail;
    if (dockActive && d?.documentId === phoneDocumentId && ['home','sessions','projects','sources','search'].includes(d.page)) select(d.page);
  });
  window.addEventListener('lively:native-phone-action', (event) => {
    const d = (event as CustomEvent).detail;
    if (d?.documentId !== phoneDocumentId || !(phone.matches || foldWide())) return;
    // The bar stays above sheets and dialogs. A tap there puts a sheet away, as tapping its backdrop does; a dialog keeps its own close button.
    if ([...document.querySelectorAll<HTMLElement>(DIALOGS)].some(onScreen)) return;
    if (ctxSheetScrim()) {   // 막이 얹힌 상단 바의 단추를 누른 것 = 막을 누른 것. 시스템 메뉴에서 고른 것은 메뉴를 닫고 이어서 한다.
      closeCtxMenu();
      if (['workspace', 'profile', 'menu', 'apps', 'aside', 'dismiss'].includes(d.action)) return;
    }
    if (document.documentElement.classList.contains('v2-wspop-open') || root.classList.contains('m-me')) {
      overlays?.closeSheets();
      if (d.action === 'workspace' || d.action === 'profile') return;   // the same button again — an entry picked from a system menu still runs
    }
    if (d.action === 'dismiss') return;
    overlays?.closePad();
    //  시스템 메뉴에서 고른 것 — 'profile-open' 은 맨 위 내 얼굴 줄이다. 'profile' 은 메뉴를 모르는 구형 앱이 보내는 것이라 아래 단추 표로 간다.
    const menu = overlays?.profileMenu?.();
    const picked = d.action === 'profile-open' ? menu?.run : menu?.items.find((it) => it.action === d.action)?.run;
    if (picked) { picked(); return; }
    const control = ({ workspace: controls.workspace, profile: controls.profile, menu: controls.menu, apps: controls.apps, aside: controls.aside } as Record<string, HTMLElement>)[d.action];
    if (control && !control.hidden) control.click();
  });
  onNativeBars(schedule);
  window.addEventListener('lively:phone-chrome-state', schedule);
  window.addEventListener('resize', schedule);
  document.addEventListener('transitionend', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  window.addEventListener('focusin', schedule); window.addEventListener('focusout', schedule);
  window.addEventListener('pageshow', () => { suspended = false; schedule(); });
  window.addEventListener('pagehide', () => { suspended = true; update(); });
  phone.addEventListener('change', schedule); dark.addEventListener('change', schedule);
  schedule();
}
