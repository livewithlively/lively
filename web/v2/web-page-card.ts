// v2/web-page-card.ts — 웹 브라우저로 연 라이블리의 웹 칸(#7109). 다른 사이트는 이 칸 안에 뜨지 않는 경우가 대부분이라
//  (그 사이트가 다른 화면 안에 서는 것을 막는다) 깨진 회색 화면 대신 페이지 정보와 여는 단추, 데스크톱 앱 설치 안내를 세운다.
//  원준 2027-01-01 «웹에서는 애초에 브라우저 안되는데 다른 방식으로 보여주고 필요하면 그걸로 앱 설치 유도».
//  데스크톱 앱이 켜져 있으면 이 화면은 서지 않는다(remote-web.ts 가 그 앱의 화면을 그린다).
import { api, el, sv, toast } from '../core.js';
import { DESKTOP_PAGE, desktopDownloader, desktopOs } from './desktop-download.js';
import { webTabIcon, webTabName } from './web-url.js';
import { pnIcon } from './panes-kit.js';
import { touchOnly } from '../lib/touch-only.js';

type Preview = { ok?: boolean; title?: string | null; description?: string | null; favicon?: string | null };
/** 한 번 읽은 페이지 정보 — 탭을 오갈 때마다 다시 묻지 않는다. 화면을 새로 열면 비어 있다. */
const seen = new Map<string, Preview>();

/** 이 주소를 칸 안에 띄울 수 없나 — 우리 화면(미리보기 포함)은 그대로 띄우고, 다른 사이트는 안내로 바꾼다. */
export function needsCard(url: string, self: string = location.origin): boolean {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) && u.origin !== self; } catch { return false; }
}

const pointer = (): SVGElement => sv('svg', { viewBox: '0 0 24 24', class: 'pn-i sm', 'aria-hidden': 'true' }, sv('path', { d: 'M5 3.5l14.5 7.6-6.3 1.9-2.7 6z' }));
const line = (ic: SVGElement, t: string): HTMLElement => el('li', {}, ic, el('span', { text: t })) as HTMLElement;

/** 안내 그림 — AI 에게 탭 번호로 시키면 그 탭을 직접 누르는 모습. 화면 읽기에는 내보내지 않는다(옆의 글이 같은 말을 한다). */
function picture(): HTMLElement {
  return el('div', { class: 'wpc-pic', 'aria-hidden': 'true' },
    el('p', { class: 'wpc-say', text: '2번 탭에서 신청서 작성해 줘' }),
    el('div', { class: 'wpc-win' },
      el('div', { class: 'wpc-win-t' }, el('i', { text: '1' }), el('i', { class: 'on', text: '2' }), el('i', { text: '3' })),
      el('div', { class: 'wpc-win-b' }, el('s', {}), el('s', { class: 'typed' }), el('u', { text: '신청' }),
        el('span', { class: 'wpc-ai' }, pointer(), 'AI')))) as HTMLElement;
}

export function webPageCard(o: { tryHere?(url: string): void; named(title: string, icon: string | null): void }): { el: HTMLElement; url(): string; show(url: string): void; hide(): void } {
  const phone = touchOnly();
  const pane = !!o.tryHere;   // 세션 옆 칸인가, 크게 여는 [웹 브라우저] 앱인가. 앱에서는 AI 가 탭을 번호로 부르지 않는다.
  const os = phone ? null : desktopOs();
  const download = phone ? null : desktopDownloader();
  const fav = el('span', { class: 'wpc-fav' }) as HTMLElement, host = el('span', { class: 'wpc-host' }) as HTMLElement;
  const title = el('b', { class: 'wpc-t' }) as HTMLElement, desc = el('p', { class: 'wpc-d' }) as HTMLElement;
  const open = el('a', { class: 'btn btn-ghost btn-sm', target: '_blank', rel: 'noopener noreferrer' }, '새 탭에서 열기', pnIcon('ext', 'pn-i xs')) as HTMLAnchorElement;
  const copy = async (): Promise<void> => {
    try { await navigator.clipboard.writeText(DESKTOP_PAGE); toast('설치 주소를 복사했습니다. 컴퓨터에서 열어 주세요.'); }
    catch { toast('주소를 복사하지 못했습니다.', { error: true }); }
  };
  const main = phone
    ? el('button', { class: 'btn btn-primary', type: 'button', text: '설치 주소 복사', onclick: () => void copy() })
    : el('button', { class: 'btn btn-primary', type: 'button', text: os === 'win' ? 'Windows용 앱 설치' : os === 'mac' ? 'Mac용 앱 설치' : '데스크톱 앱 설치', onclick: () => download!() });
  const root = el('div', { class: 'wpc', hidden: true }, el('div', { class: 'wpc-in' },
    el('section', { class: 'wpc-page', 'aria-label': '이 탭의 페이지' }, el('p', { class: 'wpc-from' }, fav, host), title, desc, open),
    el('section', { class: 'wpc-app', 'aria-label': '데스크톱 앱 안내' },
      picture(),
      el('h3', { text: pane ? 'AI에게 이 페이지를 맡기려면 데스크톱 앱이 필요합니다' : '여기서 사이트를 바로 열려면 데스크톱 앱이 필요합니다' }),
      el('ul', {}, ...(pane ? [
        line(pointer(), 'AI가 이 탭에서 직접 누르고 입력합니다'),
        line(pnIcon('globe', 'pn-i sm'), '로그인이 필요한 사이트도 이 칸에서 바로 열립니다'),
        line(pnIcon('layers', 'pn-i sm'), '여러 탭을 번호로 불러 일을 맡길 수 있습니다'),
      ] : [
        line(pnIcon('globe', 'pn-i sm'), '로그인이 필요한 사이트도 이 화면에서 바로 열립니다'),
        line(pointer(), '세션 옆에 웹을 띄우면 AI가 직접 누르고 입력합니다'),
      ])),
      main,
      el('p', { class: 'wpc-f', text: !pane ? '이미 설치했다면 그 앱에서 웹 브라우저를 열어 주세요.'
        : phone ? '컴퓨터에 설치하고 켜 두면 휴대폰의 이 칸에서도 그 화면을 보고 조작할 수 있습니다.' : '이미 설치했다면 앱을 켜 주세요. 이 칸이 자동으로 바뀝니다.' })),
    !o.tryHere ? null : el('button', { class: 'btn-text wpc-try', type: 'button', text: '이 칸에서 열어 보기', title: '사이트가 막아 두지 않았으면 열립니다', onclick: () => o.tryHere!(url) }))) as HTMLElement;
  let url = '';
  const paint = (p: Preview | undefined): void => {
    const h = new URL(url).host.replace(/^www\./, '');
    const icon = webTabIcon(url, p?.favicon ? { href: p.favicon, page: url } : null);
    title.textContent = webTabName(p?.title, url) || h;
    host.textContent = h;
    desc.textContent = p?.description || ''; desc.hidden = !p?.description;
    const globe = (): SVGElement => pnIcon('globe', 'pn-i sm');
    if (icon) { const img = el('img', { src: icon, alt: '', referrerpolicy: 'no-referrer' }) as HTMLImageElement; img.onerror = () => img.replaceWith(globe()); fav.replaceChildren(img); }
    else fav.replaceChildren(globe());
    open.href = url;
    o.named(p?.title || '', icon);
  };
  return {
    el: root,
    url: () => (root.hidden ? '' : url),
    hide: () => { root.hidden = true; },
    show: (u) => {
      url = u; root.hidden = false; paint(seen.get(u));
      if (seen.has(u)) return;
      //  물음표 뒤(로그인 확인 번호 등)는 보내지 않는다 — 서버가 대신 열어 한 번만 쓰는 주소를 써 버리지 않게.
      void api('/api/ui/link-preview', { method: 'POST', body: JSON.stringify({ url: u.replace(/[?#].*$/, '') }) })
        .then((r: any) => { if (!r?.ok) return; seen.set(u, r); if (url === u && !root.hidden) paint(r); })
        .catch(() => { /* 정보를 못 읽어도 주소와 여는 단추는 그대로 쓸 수 있다 */ });
    },
  };
}
