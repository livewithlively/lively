import { phoneDocumentId, phoneNative, phoneSearchState } from './phone-native.js';
import type { DockPage } from './phone-dock.js';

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
    background: background || '#153D33', foreground: background ? hex(style?.color || '', '#ffffff') : '#ffffff',
  };
}
export function mountPhoneChrome(root: HTMLElement, dock: HTMLElement, controls: Controls, select: (page: DockPage) => void): void {
  if (!phoneNative || window.top !== window) return;
  const phone = matchMedia('(max-width: 640px)'), dark = matchMedia('(prefers-color-scheme: dark)');
  const buttons = [...dock.querySelectorAll<HTMLButtonElement>('button[data-page]')];
  let seq = 0, sent = '', pending = false, suspended = false, dockActive = false;
  function update(): void {
    pending = false;
    const terminal = !!root.querySelector('.v2-tabpane:not([hidden]) .sc-wrap.sc-mode-term');
    // The native ACK deliberately hides the web header. Never infer wanted state from its resulting zero height.
    const overlay = [...document.querySelectorAll<HTMLElement>('.ov-back,.v2-pad,.v2-wspop,.v2-def-back,.v2set-back,.v2-msheet:not([hidden])')].some((n) => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden');
    const headerVisible = !suspended && phone.matches && !terminal && !overlay && root.isConnected;
    const r = dock.getBoundingClientRect();
    const dockVisible = !suspended && phone.matches && r.width > 0 && r.height > 0 && buttons.every((button) => {
      const b = button.getBoundingClientRect(); const top = document.elementFromPoint(b.x + b.width / 2, r.y + r.height / 2);
      return !!top && dock.contains(top);
    });
    const style = getComputedStyle(root);
    const message = {
      version: 1, type: 'state', documentId: phoneDocumentId,
      page: dock.querySelector<HTMLElement>('[aria-current="page"]')?.dataset.page || null,
      theme: document.documentElement.dataset.theme || (dark.matches ? 'dark' : 'light'),
      headerVisible, dockVisible, terminal,
      header: {
        background: hex(style.getPropertyValue('--v2-phone-header-bg'), dark.matches ? '#153D33' : '#D0F5EB'),
        workspace: { name: controls.workspace.querySelector('.v2-mws-name')?.textContent || '워크스페이스', face: face(controls.workspace.querySelector<HTMLElement>('.v2-mws-face')) },
        profile: { name: controls.profile.getAttribute('aria-label') || '내 프로필', face: face(controls.profile.querySelector<HTMLElement>('.pava')) },
        canSide: !controls.menu.classList.contains('no-side'), canAside: !controls.aside.hidden,
      },
      search: { ...phoneSearchState },
    };
    const next = JSON.stringify(message);
    if (next === sent) return;
    try { phoneNative!.postMessage({ ...message, seq: ++seq }); sent = next; dockActive = dockVisible; }
    catch { dockActive = false; root.classList.remove('v2-native-header'); }
    dock.classList.toggle('is-native', dockActive);
    if (dockActive) dock.setAttribute('aria-hidden', 'true'); else dock.removeAttribute('aria-hidden');
    buttons.forEach((button) => { button.tabIndex = dockActive ? -1 : 0; });
  }
  const schedule = (): void => { if (!pending) { pending = true; queueMicrotask(update); } };
  new MutationObserver(schedule).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-current', 'data-theme', 'hidden', 'open', 'src'] });
  window.addEventListener('lively:native-phone-ready', (event) => {
    const d = (event as CustomEvent).detail;
    if (d?.version !== 1 || d.documentId !== phoneDocumentId) return;
    root.classList.toggle('v2-native-header', d.headerVisible === true);
    if (Number.isFinite(d.safeAreaTop)) { const top = `${Math.max(0, d.safeAreaTop)}px`; root.style.setProperty('--v2-native-safe-top', top); document.documentElement.style.setProperty('--v2-phone-overlay-top', d.terminal ? top : '0px'); }
  });
  window.addEventListener('lively:native-dock-select', (event) => {
    const d = (event as CustomEvent).detail;
    if (dockActive && d?.documentId === phoneDocumentId && ['home','sessions','projects','sources','search'].includes(d.page)) select(d.page);
  });
  window.addEventListener('lively:native-phone-action', (event) => {
    const d = (event as CustomEvent).detail;
    if (d?.documentId !== phoneDocumentId || !phone.matches) return;
    const control = ({ workspace: controls.workspace, profile: controls.profile, menu: controls.menu, apps: controls.apps, aside: controls.aside } as Record<string, HTMLElement>)[d.action];
    if (control && !control.hidden) control.click();
  });
  window.addEventListener('lively:phone-chrome-state', schedule);
  window.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  window.addEventListener('focusin', schedule); window.addEventListener('focusout', schedule);
  window.addEventListener('pageshow', () => { suspended = false; schedule(); });
  window.addEventListener('pagehide', () => { suspended = true; update(); });
  phone.addEventListener('change', schedule); dark.addEventListener('change', schedule);
  schedule();
}
