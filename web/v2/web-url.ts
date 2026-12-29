// v2/web-url.ts — 웹 칸(칸 하나를 작은 브라우저로 쓰는 부품)에 **실을 주소**를 만든다.
//
//  두 가지를 한자리에서 정한다:
//   ① 사람이 친 글자를 주소로 — 스킴이 없으면 붙이고, 주소가 아니면 검색으로 보낸다(막다른 입력칸 금지).
//   ② **우리 화면이면 끼워 넣은 판임을 표시**한다 — 표가 없으면 안쪽 라이블리가 바깥 저장값을 읽어 바깥이
//     보던 화면을 자기 안에 복제한다(까닭은 embed.ts).
import { EMBED_ON, EMBED_PARAM } from './embed.js';

const selfOrigin = (): string => { try { return location.origin; } catch (_) { return ''; } };

/** 주소칸의 글자 → 실제로 실을 주소. origin 은 '우리 화면인가'를 가리는 기준(기본은 이 판의 오리진). */
export function normWebUrl(v: string, origin: string = selfOrigin()): string {
  const t = String(v || '').trim();
  if (!t) return '';
  let u = t;
  if (!/^https?:\/\//i.test(u)) {
    // 도메인처럼 생겼으면 주소로, 아니면 검색으로. 여기서 갈라 두지 않으면 오타 하나가 빈 화면이 된다.
    if (!/^[\w.-]+\.[a-z]{2,}(\/|$|\?)/i.test(u)) return 'https://www.google.com/search?q=' + encodeURIComponent(u);
    u = 'https://' + u;
  }
  try {
    const o = new URL(u);
    // 이미 표가 있으면 손대지 않는다 — 사람이 일부러 넣었을 수도 있고, 덮어쓰면 그 뜻을 뺏는다.
    if (origin && o.origin === origin && !o.searchParams.has(EMBED_PARAM)) {
      o.searchParams.set(EMBED_PARAM, EMBED_ON);
      return o.href;
    }
  } catch (_) { /* 파싱이 안 되면 손대지 않는다 — 있는 그대로 싣는다(예외로 칸을 죽이지 않는다) */ }
  return u;
}

/** 웹 칸 탭 이름 — 크롬·사파리처럼 **페이지 제목**을 쓴다(원준 2026-12-06 «탭에 url 주소가 나오는데 다른 크롬이나 사파리처럼 탭 이름이 나오면»).
 *  제목을 아직 모르거나(불러오는 중 · 빈 문서 · 제목 자리에 주소가 온 것) 읽을 수 없는 판(남의 사이트를 끼운 iframe)이면 종전대로 사이트 이름(www. 뺀 host).
 *  제목도 주소도 없으면 null — 탭은 종류 이름(웹)으로 선다. 제목은 한 줄로 접고 80자에서 자른다(탭 폭은 띠가 따로 줄인다). */
export function webTabName(title: string | null | undefined, url: string | null | undefined): string | null {
  const u = String(url || '').trim();
  let t = String(title || '').replace(/\s+/g, ' ').trim();
  //  제목이 아직 없는 문서는 webview 의 getTitle() 이 **주소를** 돌려준다(크로미움의 표시용 제목) — 그건 제목이 아니다.
  const bare = (s: string): string => s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '');
  if (t === 'about:blank') t = '';
  if (t && u && bare(t) === bare(u)) t = '';
  if (t) return t.length > 80 ? t.slice(0, 79) + '…' : t;
  if (!u) return null;
  try { return new URL(u).host.replace(/^www\./, '') || null; } catch (_) { return null; }
}

/** 웹 칸 탭 아이콘 — 크롬·사파리처럼 **그 사이트의 파비콘**(원준 2026-12-07 «웹 브라우저 아이콘 대신 그 브라우저 주소의 파비콘 띄워줘»).
 *  페이지가 알린 파비콘(데스크톱 앱 webview 의 page-favicon-updated)이 있으면 그것을 — 단 **지금 주소와 같은 사이트**에서 알린 것만
 *  (다른 사이트로 옮겨 간 뒤 새 페이지가 알리기 전까지 앞 사이트의 그림이 남지 않게). 모르면 그 사이트의 /favicon.ico(브라우저의 기본 자리).
 *  http(s) 가 아닌 주소(빈 탭 · about: · file:)거나 주소가 깨졌으면 null — 탭은 종류 아이콘(웹)으로 선다. 그림을 못 받으면 셸이 종류 아이콘으로 돌린다. */
export function webTabIcon(url: string | null | undefined, favicon?: { href: string; page: string } | null, self: string = selfOrigin()): string | null {
  let here: URL;
  try { here = new URL(String(url || '').trim()); } catch (_) { return null; }
  if (here.protocol !== 'http:' && here.protocol !== 'https:') return null;
  const href = String(favicon?.href || '').trim();
  //  data: 는 그림만(<img> 로 그리므로 svg 라도 스크립트는 돌지 않는다) · 너무 큰 것은 받지 않는다(탭마다 속성으로 붙는다).
  let usable = /^https?:\/\//i.test(href) || (/^data:image\//i.test(href) && href.length <= 100_000);
  //  ⚠ 파비콘 주소는 **페이지가 고른다** — 우리 화면의 주소(<라이블리>/api/…)를 적으면 셸의 <img> 가 그 주소를 **우리 쿠키를 실어** 부른다
  //   (같은 출처의 요청이다. 그 페이지가 스스로 부르면 남의 사이트 요청이라 쿠키가 안 실린다 — 격리 리뷰 지적). 우리 출처의 그림은 받지 않는다.
  if (usable && self && /^https?:/i.test(href)) { try { if (new URL(href).origin === self) usable = false; } catch (_) { usable = false; } }
  if (usable) {
    let page = '';
    try { page = new URL(String(favicon?.page || '')).origin; } catch (_) { page = ''; }
    if (page === here.origin) return href;
  }
  return here.origin + '/favicon.ico';
}
