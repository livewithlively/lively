// lib/native-glass.ts: 아이폰 앱 안에서는 칸의 바탕에 애플의 유리판(UIGlassEffect)을 깐다(#6920).
//  앱이 livelyGlass 통로를 열어 둔 때만 돈다. 브라우저 · 구형 앱 · 안드로이드에서는 CSS 가 그린 유리가 그대로 선다.
//  자리 잡기는 선택 탭(native-segment.ts)과 같다: 칸 안에 세로로 밀리는 빈 상자를 두면 iOS 가 네이티브 스크롤 뷰를 만들고, 앱이 그 속에 판을 넣는다.
//  다른 점은 순서다 — 상자가 칸의 글과 단추 **뒤**(z-index -1)에 있어, 판은 바탕만 맡고 글 · 단추 · 손가락은 모두 웹이 갖는다.
import { nextCode } from './native-segment.js';

type Channel = { postMessage(message: unknown): void };
const channel = (win: Window): Channel | undefined => (win as Window & { webkit?: { messageHandlers?: { livelyGlass?: Channel } } }).webkit?.messageHandlers?.livelyGlass;
/** 판의 그림자가 잘리지 않게 상자를 칸보다 이만큼 넓게 둔다(옆은 화면 끝까지). styles/91-controls.css 의 .lv-native-glass 와 같다. */
const PAD_X = 16, PAD_Y = 40;

/** 칸마다 유리판을 깐다. 칸이 화면에서 빠지면 저절로 거둔다. */
export function nativeGlass(cards: HTMLElement[]): void {
  const win = cards[0]?.ownerDocument.defaultView, out = win && channel(win);
  if (!win || !out) return;
  for (const card of cards) {
    const doc = card.ownerDocument, code = nextCode(win), host = doc.createElement('div'), inner = doc.createElement('div');
    host.className = 'lv-native-glass'; host.setAttribute('aria-hidden', 'true');
    inner.style.height = code + 'px'; host.append(inner); card.prepend(host);
    let sent = '';
    const send = (): void => {
      const box = card.getBoundingClientRect();
      if (box.width < 20 || box.height < 20) return;   // 숨은 탭
      const theme = doc.documentElement.dataset.theme;
      const dark = theme ? theme === 'dark' : win.matchMedia('(prefers-color-scheme: dark)').matches;
      const message = { version: 1, type: 'set', code, padX: PAD_X, padY: PAD_Y, width: Math.round(box.width * 2) / 2, height: Math.round(box.height * 2) / 2, radius: parseFloat(win.getComputedStyle(card).borderTopLeftRadius) || 0, dark };
      const next = JSON.stringify(message);
      if (next !== sent) { sent = next; out.postMessage(message); }
    };
    const size = new win.ResizeObserver(() => { if (card.isConnected) send(); else if (sent) stop(); });
    const theme = new win.MutationObserver(send);
    const answer = (event: Event): void => {
      const d = (event as CustomEvent).detail as { code?: number; type?: string } | null;
      if (d?.code !== code) return;
      if (d.type === 'ready') card.classList.add('is-native-glass');
      else if (d.type === 'lost') stop();   // 판이 떨어졌다 — CSS 유리로 돌아간다
    };
    const stop = (): void => {
      size.disconnect(); theme.disconnect(); win.removeEventListener('lively:native-glass', answer);
      host.remove(); card.classList.remove('is-native-glass');
      out.postMessage({ version: 1, type: 'remove', code });
    };
    win.addEventListener('lively:native-glass', answer);
    theme.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    size.observe(card);
  }
}
