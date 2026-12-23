// v2/browser-surface.ts — 남의 사이트를 **화면 안에서** 띄울 수 있나, 그리고 그 웹 칸의 확장 관리 (#1829).
//
// 왜 iframe 이 아닌가: 많은 사이트가 `X-Frame-Options` / CSP `frame-ancestors` 로 프레임 삽입을 막는다
//  (실측: github.com 은 iframe 에서 "Framing … violates … frame-ancestors 'none'" 로 차단).
//  데스크톱 앱 안에서는 `<webview>` 가 **별도 WebContents**(중첩 브라우징 컨텍스트가 아니다)라 그 검사를 받지 않는다 —
//  같은 github.com 이 그대로 렌더된다. 지식: embed-real-browser-in-app-xfo-measured-2026-08.
//
// 그리는 자리는 세션 곁칸의 [웹] 하나다(panes-parts liveWebPart). 본문을 다 쓰던 「웹 브라우저」 앱은 없앴다(#6690).
//  능력 감지는 기능 유무(`livelyDesktop.browserSurface`)로 한다 — 플랫폼·UA 로 추측하지 않는다(구 앱·새 웹 조합에서 어긋난다).
import { anchoredPopover, el, toast } from '../core.js';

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
export function extBridge(): ExtBridge | null {
  const d = (window as any).livelyDesktop as DesktopBridge | undefined;
  return (d && d.browserExtensions) || null;
}

// ── 확장(애드온) 팝오버 (#1829) ──
//  ⚠ 여기서 파일 경로를 만들지 않는다 — `install()` 은 인자가 없고, 메인이 네이티브 선택창을 띄운다.
//   페이지가 경로를 정할 수 있으면 이 화면의 XSS 한 방이 임의 파일을 확장으로 심는 통로가 된다.
//  곁칸 [웹] 의 빈 탭 단추와 우클릭 메뉴가 연다(#6690).
export async function openExtensions(anchor: HTMLElement, ext: ExtBridge): Promise<void> {
  const body = el('div', { class: 'v2-bs-ext' });
  const draw = async (): Promise<void> => {
    body.replaceChildren(el('p', { class: 'v2-bs-ext-h', text: '확장' }));
    let items: ExtItem[] = [];
    try {
      const r = await ext.list();
      if (!r.ok) throw new Error(r.error || '목록을 읽지 못했습니다');
      items = r.items || [];
    } catch (e: any) {
      body.append(el('p', { class: 'v2-bs-ext-p', text: (e && e.message) || String(e) }));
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
            const r = await ext.remove(it.id);
            if (!r.ok) { toast(r.error || '제거하지 못했습니다'); return; }
            toast(it.name + ' 을(를) 제거했습니다. 열려 있는 페이지는 다시 불러오면 적용됩니다.');
            void draw();
          },
        })));
    }
    body.append(el('button', {
      class: 'btn btn-sm', type: 'button', text: '확장 파일 고르기…',
      onclick: async () => {
        const r = await ext.install();
        if (r.canceled) return;
        if (!r.ok) { toast(r.error || '설치하지 못했습니다'); return; }
        toast((r.name || '확장') + ' 을(를) 설치했습니다.');
        void draw();
      },
    }));
  };
  await draw();   // 먼저 채운다 — 빈 채로 띄우면 높이를 몰라 화면 아래쪽에서 단추가 창 밖으로 나간다
  if (anchor.isConnected) anchoredPopover(anchor, body);   // 닫기는 바깥 클릭이 한다(팝오버 계약)
}
