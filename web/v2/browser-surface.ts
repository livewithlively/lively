// v2/browser-surface.ts — 임의의 웹을 **화면 한 칸 안에서** 보는 서피스 (#1829).
//
// 왜 iframe 이 아닌가: 많은 사이트가 `X-Frame-Options` / CSP `frame-ancestors` 로 프레임 삽입을 막는다
//  (실측: github.com 은 iframe 에서 "Framing … violates … frame-ancestors 'none'" 로 차단).
//  데스크톱 앱 안에서는 `<webview>` 가 **별도 WebContents**(중첩 브라우징 컨텍스트가 아니다)라 그 검사를 받지 않는다 —
//  같은 github.com 이 그대로 렌더된다. 지식: embed-real-browser-in-app-xfo-measured-2026-08.
//
// ⚠ 그래서 이 화면은 **어디서 열렸느냐에 따라 할 수 있는 일이 다르다.** 브라우저에서 연 웹 UI 에는 그 능력이 없다 —
//  브라우저는 자기 안에 또 브라우저를 주지 않는다. 그건 우리가 못 고치는 것이므로 **없는 척하지 않고 접는다**:
//  능력이 있으면 안에서 열고, 없으면 "새 탭에서 열기" 로 정직하게 내보낸다.
//  능력 감지는 기능 유무(`livelyDesktop.browserSurface`)로 한다 — 플랫폼·UA 로 추측하지 않는다(구 앱·새 웹 조합에서 어긋난다).
import { anchoredPopover, el, featureOn, state, toast } from '../core.js';
import { productOn } from '../lib/product-routes.js';
import { newTabUrl, registerAppGuest } from './browser-tabs.js';
import { leaveAppScreen, openAppScreen } from '../app-ui.js';
import { appPropertiesButton } from './app-properties.js';
import { webTabName } from './web-url.js';
import { confirmDialog } from '../ui-primitives.js';

interface SurfaceCap { version: number }
export interface ExtItem { id: string; name: string; version: string }
interface ExtBridge {
  list(): Promise<{ ok: boolean; items?: ExtItem[]; error?: string }>;
  install(): Promise<{ ok: boolean; canceled?: boolean; name?: string; error?: string }>;
  remove(id: string): Promise<{ ok: boolean; error?: string }>;
}
interface DesktopBridge { browserSurface?: SurfaceCap | null; browserExtensions?: ExtBridge | null }

/** 이 화면이 남의 사이트를 **안에서** 띄울 수 있나 — 데스크톱 앱 안일 때만 참. */
export function hasBrowserSurface(): boolean {
  const d = (window as any).livelyDesktop as DesktopBridge | undefined;
  return !!(d && d.browserSurface && typeof d.browserSurface.version === 'number');
}

/** 확장(애드온) 다리 — 데스크톱 안에서만 있다. 없으면 화면이 확장 UI 를 아예 안 그린다. */
function extBridge(): ExtBridge | null {
  const d = (window as any).livelyDesktop as DesktopBridge | undefined;
  return (d && d.browserExtensions) || null;
}

/** 사람이 주소창에 친 것을 URL 로 — 스킴이 없으면 https, 스킴이 있어도 http(s)가 아니면 검색으로 넘긴다. */
export function toUrl(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) return '';
  // 공백이 있거나 점이 없으면 주소가 아니라 검색어로 본다(사람이 주소창에 말을 치는 건 흔하다).
  const looksLikeHost = !/\s/.test(raw) && (/^[a-z][a-z0-9+.-]*:/i.test(raw) || /\.[a-z]{2,}/i.test(raw) || raw.startsWith('localhost'));
  if (!looksLikeHost) return 'https://www.google.com/search?q=' + encodeURIComponent(raw);
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : 'https://' + raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch { return ''; }
}

export interface SurfaceOpts {
  url: string;           // 처음 열 주소
  passwordRoute?: string;
  title?: string;        // 머리에 적을 이름
  onUrl?: (url: string) => void; // AppInstance 복원 상태 등 호스트가 현재 주소를 기록할 때
}

interface AppTab {
  item: HTMLElement;
  pick: HTMLButtonElement;
  panel: HTMLElement;
  url: string;
  opener?: AppTab;
  release: () => void;
}

// 탭마다 주소줄과 webview를 한 번만 붙인다. webview를 옮기거나 다시 붙이면 입력값과 방문 기록이 사라진다.
// 데스크톱은 모든 webview에 곁칸과 동일한 브라우저 파티션과 로그인 감지 preload를 적용한다.
// 암호 편집기는 한 번에 한 화면에서만 활성화한다. 브라우저 탭의 문서와 주소는 그대로 둔다.
let dismissPasswordPanel: (() => void) | undefined;
export function browserSurface(opts: SurfaceOpts): { root: HTMLElement; destroy(): void } {
  const live = hasBrowserSurface();
  const ext = extBridge();
  const tabs: AppTab[] = [];
  let active: AppTab | undefined;
  let passwordPanel: HTMLElement | undefined;
  const manage = featureOn('vault') && productOn(state.me, 'passwords') ? el('button', {
    class: 'btn-text', type: 'button', text: '암호 관리', 'aria-pressed': 'false',
    onclick: () => passwordPanel ? hidePasswords() : showPasswords(),
  }) as HTMLButtonElement : null;
  const list = el('div', { class: 'v2-bs-list', role: 'group', 'aria-label': '열린 탭' });
  const strip = el('div', { class: 'v2-bs-strip' }, list,
    el('button', { class: 'v2-bs-add', type: 'button', glyph: '＋ 새 탭', title: '새 탭 열기', onclick: () => add() }),
    el('span', { class: 'v2-bs-acts' },
      manage,
      ext ? el('button', { class: 'btn-text', type: 'button', text: '확장', title: '이 브라우저에 설치된 확장',
        onclick: (e: Event) => openExtensions(e.currentTarget as HTMLElement, ext) }) : null,
      appPropertiesButton('browser', '웹 브라우저')));
  const root = el('div', { class: 'v2-app v2-bs' }, strip);
  function hidePasswords(): void {
    if (!passwordPanel) return;
    leaveAppScreen(passwordPanel);
    passwordPanel.remove();
    passwordPanel = undefined;
    if (dismissPasswordPanel === hidePasswords) dismissPasswordPanel = undefined;
    manage?.setAttribute('aria-pressed', 'false');
    if (active) { active.panel.hidden = false; active.pick.setAttribute('aria-pressed', 'true'); }
  }
  function showPasswords(): void {
    dismissPasswordPanel?.();
    const panel: HTMLElement = el('section', { class: 'v2-bs-panel v2-bs-settings', 'aria-label': '암호 관리 설정' });
    passwordPanel = panel;
    dismissPasswordPanel = hidePasswords;
    root.append(panel);
    if (active) { active.panel.hidden = true; active.pick.setAttribute('aria-pressed', 'false'); }
    manage?.setAttribute('aria-pressed', 'true');
    void openAppScreen(panel, 'passwords', { route: () => opts.passwordRoute || '#/passwords', classic: false },
      () => passwordPanel === panel);
  }
  const reveal = (): void => {
    if (!active || !list.clientWidth) return;
    const rect = active.item.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (rect.left < box.left) list.scrollLeft += rect.left - box.left;
    else if (rect.right > box.right) list.scrollLeft += rect.right - box.right;
  };
  const resize = new ResizeObserver(reveal);
  resize.observe(list);

  function select(tab: AppTab): void {
    hidePasswords();
    if (active && active !== tab) {
      active.panel.hidden = true;
      active.pick.setAttribute('aria-pressed', 'false');
    }
    active = tab;
    tab.panel.hidden = false;
    tab.pick.setAttribute('aria-pressed', 'true');
    reveal();
    opts.onUrl?.(tab.url);
  }

  function close(tab: AppTab): void {
    const i = tabs.indexOf(tab);
    if (i < 0) return;
    tabs.splice(i, 1);
    for (const child of tabs) if (child.opener === tab) child.opener = undefined;
    resize.unobserve(tab.item);
    tab.release();
    tab.item.remove();
    tab.panel.remove();
    if (tab !== active) return;
    active = undefined;
    const next = tab.opener || tabs[i] || tabs[i - 1];
    if (!next) { add(); return; }
    select(next);
    next.pick.focus();
  }

  function add(start = '', background = false, opener?: AppTab): void {
    const pick = el('button', { type: 'button', class: 'v2-bs-pick', 'aria-pressed': 'false',
      onclick: () => select(tab) }) as HTMLButtonElement;
    const remove = el('button', { type: 'button', class: 'v2-bs-close', glyph: '×', title: '탭 닫기',
      onclick: () => close(tab) });
    const item = el('div', { class: 'v2-bs-tab' }, pick, remove);
    const addr = el('input', {
      class: 'v2-bs-addr', type: 'text', spellcheck: 'false', autocomplete: 'off',
      'aria-label': '주소', value: start, placeholder: '주소 또는 검색어',
    }) as HTMLInputElement;
    const body = el('div', { class: 'v2-bs-body' });
    const panel = el('div', { class: 'v2-bs-panel', hidden: true });
    const tab: AppTab = { item, pick, panel, url: start, opener, release: () => {} };
    pick.onkeydown = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === 'Delete') { e.preventDefault(); close(tab); return; }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const step = e.key === 'ArrowLeft' ? -1 : 1;
      const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length];
      select(next);
      next.pick.focus();
    };
    const view = live ? el('webview', { class: 'v2-bs-view', src: start || null }) : null;
    const externalLabel = live ? '기본 브라우저에서 열기' : '새 탭에서 열기';
    const out = el('a', { class: 'btn-text', target: '_blank', rel: 'noopener noreferrer',
      title: externalLabel, 'aria-label': externalLabel }, el('span', { text: externalLabel + ' ' }), '↗') as HTMLAnchorElement;
    const button = (label: string, title: string, fn: () => void): HTMLButtonElement =>
      el('button', { class: 'v2-bs-btn', type: 'button', title, 'aria-label': title, text: label, onclick: fn });
    const back = button('‹', '뒤로', () => view.goBack());
    const fwd = button('›', '앞으로', () => view.goForward());
    const reload = button('↻', '새로고침', () => go(tab.url, true));
    back.disabled = fwd.disabled = true;
    panel.append(el('div', { class: 'v2-bs-bar' }, el('span', { class: 'v2-bs-navs' }, back, fwd, reload), addr, out), body);
    const note = el('div', { class: 'v2-bs-fallback' });
    if (view) body.append(view);
    body.append(note);

    function label(title = ''): void {
      pick.textContent = pick.title = webTabName(title, tab.url) || '새 탭';
      remove.setAttribute('aria-label', pick.title + ' 닫기');
    }
    function setUrl(url: string): void {
      const changed = tab.url !== url;
      tab.url = url;
      addr.value = url;
      out.hidden = !url;
      reload.disabled = !url;
      if (url) out.href = url;
      else out.removeAttribute('href');
      label();
      if (changed && active === tab) opts.onUrl?.(url);
    }
    function display(): void {
      const url = tab.url;
      note.hidden = !!(view && url);
      if (view) view.hidden = !url;
      if (!url) note.replaceChildren(el('p', { class: 'v2-bs-fb-h', text: '주소나 검색어를 입력하세요.' }));
      else if (!view) note.replaceChildren(
        el('p', { class: 'v2-bs-fb-h', text: '라이블리 데스크톱 앱에서 이 페이지를 볼 수 있습니다.' }),
        el('p', { class: 'v2-bs-fb-p', text: '이 브라우저에서는 사이트가 다른 화면 안에 표시되는 것을 막을 수 있습니다.' }),
        el('a', { class: 'btn btn-primary btn-sm', href: url, target: '_blank', rel: 'noopener noreferrer',
          glyph: [new URL(url).host + ' 새 탭에서 열기', '↗'] }));
    }
    function go(url: string, refresh = false): void {
      if (!url) return;
      setUrl(url);
      display();
      if (!view) return;
      try {
        if (!view.getAttribute('src')) view.setAttribute('src', url);
        else if (refresh) view.reload();
        else void view.loadURL(url).catch(() => {}); // did-fail-load에서 해당 탭에 표시한다.
      } catch { view.setAttribute('src', url); } // 첫 dom-ready 전
    }
    addr.onkeydown = (e) => {
      if (e.isComposing || e.key !== 'Enter') return;
      e.preventDefault();
      go(toUrl(addr.value));
    };
    addr.onfocus = () => addr.select();
    setUrl(start);
    display();

    if (view) {
      tab.release = registerAppGuest(view, (url, bg) => add(url, bg || active !== tab, tab));
      const sync = (): void => {
        try {
          const url = newTabUrl(view.getURL());
          if (url && url !== tab.url) setUrl(url);
          back.disabled = !view.canGoBack();
          fwd.disabled = !view.canGoForward();
          label(view.getTitle());
        } catch { /* 아직 붙지 않은 탭 */ }
      };
      for (const event of ['did-navigate', 'did-navigate-in-page', 'did-finish-load', 'dom-ready']) view.addEventListener(event, sync);
      view.addEventListener('page-title-updated', (e: { title: string }) => label(e.title));
      view.addEventListener('close', () => close(tab));
      view.addEventListener('did-start-loading', display);
      view.addEventListener('did-fail-load', (e: any) => {
        if (e.isMainFrame === false || e.errorCode === -3) return;
        view.hidden = true;
        note.hidden = false;
        const url = newTabUrl(e.validatedURL) || tab.url;
        setUrl(url);
        note.replaceChildren(
          el('p', { class: 'v2-bs-fb-h', text: '페이지를 열지 못했습니다.' }),
          el('p', { class: 'v2-bs-fb-p', text: e.errorDescription || '알 수 없는 오류가 발생했습니다.' }),
          el('button', { class: 'btn btn-sm', type: 'button', text: '다시 시도', onclick: () => go(url) }));
      });
    }
    tabs.push(tab);
    list.append(item);
    resize.observe(item);
    root.append(panel);
    if (background) return;
    select(tab);
    if (!start) addr.focus();
  }

  add(opts.passwordRoute ? '' : toUrl(opts.url) || 'https://www.google.com/');
  if (opts.passwordRoute) showPasswords();
  return { root, destroy() {
    hidePasswords();
    resize.disconnect();
    for (const tab of tabs) tab.release();
    active = undefined;
    tabs.length = 0;
    root.remove();
  } };
}

// ── 확장(애드온) 팝오버 (#1829) ──
//  ⚠ 여기서 파일 경로를 만들지 않는다 — `install()` 은 인자가 없고, 메인이 네이티브 선택창을 띄운다.
//   페이지가 경로를 정할 수 있으면 이 화면의 XSS 한 방이 임의 파일을 확장으로 심는 통로가 된다.
async function openExtensions(anchor: HTMLElement, ext: ExtBridge): Promise<void> {
  const body = el('div', { class: 'v2-bs-ext' });
  const closePop = anchoredPopover(anchor, body);   // 반환값 = 닫기 함수

  const draw = async (): Promise<void> => {
    body.replaceChildren(el('p', { class: 'v2-bs-ext-h', text: '확장' }));
    let items: ExtItem[] = [];
    try {
      const r = await ext.list();
      if (!r.ok) throw new Error(r.error || '목록을 읽지 못했습니다');
      items = r.items || [];
    } catch (e: any) {
      body.append(el('p', { class: 'v2-bs-ext-p', say: (e && e.message) || String(e) }));
    }
    if (!items.length) {
      body.append(el('p', { class: 'v2-bs-ext-p', text: '설치된 확장이 없습니다. .crx 나 .zip 파일을 고르면 이 브라우저에만 설치됩니다.' }));
    }
    for (const it of items) {
      body.append(el('div', { class: 'v2-bs-ext-row' },
        el('span', { class: 'v2-bs-ext-nm', text: it.name + (it.version ? ' ' + it.version : '') }),
        el('button', {
          class: 'btn-text', type: 'button', text: '제거',
          onclick: async () => {
            if (!await confirmDialog({ title: `「${it.name}」 확장을 제거할까요?`, message: '이 브라우저에서 지웁니다. 다시 쓰려면 확장 파일을 골라 설치해야 합니다.', confirmText: '제거', danger: true })) return;
            const r = await ext.remove(it.id);
            if (!r.ok) { toast('확장 프로그램을 제거하지 못했습니다. ' + (r.error || '')); return; }
            toast(`「${it.name}」을(를) 제거했습니다. 다시 켜려면 브라우저를 새로 여세요.`);
            void draw();
          },
        })));
    }
    body.append(el('button', {
      class: 'btn btn-sm', type: 'button', text: '확장 파일 고르기…',
      onclick: async () => {
        const r = await ext.install();
        if (r.canceled) return;
        if (!r.ok) { toast('확장 프로그램을 설치하지 못했습니다. ' + (r.error || '')); return; }
        toast(`「${r.name || '확장'}」을(를) 설치했습니다.`);
        void draw();
      },
    }));
  };
  void draw();
  void closePop;   // 닫기는 바깥 클릭이 한다 — 핸들은 잡아만 둔다(팝오버 계약)
}
