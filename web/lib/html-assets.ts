// lib/html-assets.ts — html 미리보기가 **옆 파일**(상대경로 그림·스타일시트·스크립트)을 잃지 않게 문서 안에 끼워 넣는다(#5869).
//
//  html 은 격리 프레임(sandbox + srcdoc — lib/file-preview htmlFrame)에 싣는다. srcdoc 문서엔 기준 주소가 없고 불투명 출처라
//  `<img src="shots/a.png">` · `<link href="style.css">` 를 브라우저가 받을 길이 없다 — 그림이 통째로 빠진 «깨진 문서» 로 보였다
//  (원준 2026-12-02 «다 깨져있음»: 캡처 61장 · 배경 11장을 옆 폴더에서 읽는 index.html).
//  그래서 **셸이 같은 파일 API 로 대신 받아** data: 주소(그림·글꼴·영상) · 인라인 글(스타일시트·스크립트)로 바꿔 넣는다.
//   · 받는 길은 그 화면이 준다(fetchRel — md 의 상대경로 그림과 같은 길, lib/file-preview mdImgFetch · joinRel).
//   · 손대는 것은 **이 파일 폴더 기준 상대경로**뿐이다. 스킴이 붙은 것(https: · data: · blob: · mailto:) · `//host` · `#조각` ·
//     `/` 로 시작하는 것(어느 뿌리인지 모른다)은 그대로 둔다.
//   · `<base href>` 가 있는 문서는 손대지 않는다 — 문서가 제 기준을 정했다.
//   · 상한을 둔다(개수 · 낱개 크기 · 합계) — 넘는 것은 원래 주소 그대로(종전과 같은 모습). 영상 한 편이 문서를 수백 MB 로 불리지 않게.
//   · 하나도 바꾼 게 없으면 **원문 그대로** 돌려준다(다시 직렬화하지 않는다 — 건드릴 이유가 없는 문서를 건드리지 않는다).

/** 끼워 넣기 상한 — 넘는 자산은 원래 주소 그대로 둔다. */
export interface AssetLimits { maxAssets: number; maxBytesEach: number; maxBytesTotal: number }
export const HTML_ASSET_LIMITS: AssetLimits = { maxAssets: 400, maxBytesEach: 16 * 1024 * 1024, maxBytesTotal: 64 * 1024 * 1024 };

/** (순수) 이 주소가 «이 파일 폴더 기준 상대경로» 인가 — 스킴 · `//` · `/` · `#` · `?` 로 시작하면 아니다. */
export function isLocalRef(u: unknown): u is string {
  const s = typeof u === 'string' ? u.trim() : '';
  if (!s || s.startsWith('#') || s.startsWith('?') || s.startsWith('/') || s.startsWith('\\')) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return false;   // https: · data: · blob: · mailto: · javascript: · about:
  return true;
}

/** (순수) 주소에서 받을 경로만 — 쿼리 · 조각을 떼고 퍼센트 인코딩을 푼다(`a%20b.png?v=2#x` → `a b.png`). 풀 수 없으면 글자 그대로. */
export function refPath(u: string): string {
  const cut = u.trim().replace(/[?#].*$/, '');
  try { return decodeURIComponent(cut); } catch (_) { return cut; }
}

/** (순수) 기준 파일 경로 + 상대경로 → 받을 경로. 뿌리 위로 올라가면 null. (lib/file-preview joinRel 과 같은 규칙 — 순환 import 를 피해 여기 둔다.) */
export function relJoin(filePath: string, rel: string): string | null {
  const lead = String(filePath || '').startsWith('/') ? '/' : '';
  const parts = String(filePath || '').split('/').filter(Boolean);
  parts.pop();
  for (const seg of String(rel).replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(seg);
  }
  return parts.length ? lead + parts.join('/') : null;
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  bmp: 'image/bmp', ico: 'image/x-icon', apng: 'image/apng',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
  json: 'application/json', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
};
/** (순수) 확장자 → MIME. 모르면 빈 글(응답의 것을 쓴다). */
export function mimeOfPath(p: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(p);
  return (m && MIME[m[1].toLowerCase()]) || '';
}

/** (순수) CSS 글 속 `url(…)` 을 찾아 바꾼다 — 따옴표 유무 무관. pick 이 null 을 주면 그대로 둔다. `@import "a.css"` 꼴도 본다. */
export function rewriteCssUrls(css: string, pick: (ref: string) => string | null): string {
  const esc = (s: string): string => s.replace(/["\\\n]/g, (c) => (c === '\n' ? '' : '\\' + c));
  let out = css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s][^)]*?))\s*\)/gi, (all, a, b, c) => {
    const ref = String(a ?? b ?? c ?? '').trim();
    const to = isLocalRef(ref) ? pick(ref) : null;
    return to == null ? all : 'url("' + esc(to) + '")';
  });
  out = out.replace(/@import\s+(?:"([^"]+)"|'([^']+)')/gi, (all, a, b) => {
    const ref = String(a ?? b ?? '').trim();
    const to = isLocalRef(ref) ? pick(ref) : null;
    return to == null ? all : '@import url("' + esc(to) + '")';
  });
  return out;
}
/** (순수) CSS 글이 가리키는 상대경로들(중복 없이, 나온 순서). */
export function cssLocalRefs(css: string): string[] {
  const seen = new Set<string>();
  rewriteCssUrls(css, (ref) => { seen.add(ref); return null; });
  return [...seen];
}

/** (순수) srcset 한 줄 → 후보들. 주소에 쉼표가 드문 상대경로만 다루므로 «쉼표 + 빈칸» 으로 가른다. */
export function parseSrcset(v: string): Array<{ url: string; desc: string }> {
  return String(v || '').split(/,\s+|,(?=\S+\s+\d)/).map((part) => {
    const t = part.trim();
    const sp = t.search(/\s/);
    return sp < 0 ? { url: t, desc: '' } : { url: t.slice(0, sp), desc: t.slice(sp).trim() };
  }).filter((c) => c.url);
}

const blobToDataUrl = (b: Blob, mime: string): Promise<string> => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onerror = () => reject(fr.error || new Error('read failed'));
  fr.onload = () => {
    const s = String(fr.result || '');
    //  응답의 MIME 이 비었거나 octet-stream 이면 확장자의 것으로 바꿔 단다(파일 API 는 이름을 모르고 줄 때가 있다).
    resolve(mime ? s.replace(/^data:[^;,]*/, 'data:' + mime) : s);
  };
  fr.readAsDataURL(b);
});

export interface InlineResult { html: string; inlined: number; skipped: number }

/**
 * html 글의 상대경로 자산을 문서 안으로 끼워 넣는다.
 *  filePath = 이 html 의 (그 화면 뿌리 기준) 경로 · fetchRel(p) = 그 뿌리 기준 경로 p 를 받는 길.
 *  못 받은 것 · 상한을 넘은 것은 원래 주소 그대로 둔다(skipped). 하나도 못 바꿨으면 html 은 **받은 글 그대로**다.
 */
export async function inlineHtmlAssets(
  html: string,
  filePath: string,
  fetchRel: (path: string) => Promise<Response>,
  lim: AssetLimits = HTML_ASSET_LIMITS,
): Promise<InlineResult> {
  const same: InlineResult = { html, inlined: 0, skipped: 0 };
  //  빠른 길 — 속성·url() 이 하나도 없으면 문서를 풀어 보지도 않는다(단일 파일 보고서가 대부분이다).
  if (!/(?:\ssrc|\shref|\sposter|\ssrcset)\s*=|url\(|@import/i.test(html)) return same;
  let doc: Document;
  try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch (_) { return same; }
  if (doc.querySelector('base[href]')) return same;

  let count = 0, total = 0, inlined = 0, skipped = 0;
  const cache = new Map<string, Promise<Blob | null>>();
  /** 뿌리 기준 경로의 바이트 — 같은 파일은 한 번만 받는다. 상한을 넘거나 못 받으면 null. */
  const blobOf = (p: string): Promise<Blob | null> => {
    const hit = cache.get(p);
    if (hit) return hit;
    if (count >= lim.maxAssets) return Promise.resolve(null);
    count++;
    const job = (async (): Promise<Blob | null> => {
      try {
        const r = await fetchRel(p);
        if (!r || !r.ok) return null;
        const len = Number(r.headers.get('content-length') || '') || 0;
        if (len > lim.maxBytesEach) return null;
        const b = await r.blob();
        if (b.size > lim.maxBytesEach || total + b.size > lim.maxBytesTotal) return null;
        total += b.size;
        return b;
      } catch (_) { return null; }
    })();
    cache.set(p, job);
    return job;
  };
  /** (base 기준) 상대경로 → data: 주소. 못 만들면 null. */
  const dataOf = async (base: string, ref: string): Promise<string | null> => {
    const p = relJoin(base, refPath(ref));
    if (!p) return null;
    const b = await blobOf(p);
    if (!b) { skipped++; return null; }
    try { const u = await blobToDataUrl(b, mimeOfPath(p)); inlined++; return u + (/#/.test(ref) && /\.svg(?:[?#]|$)/i.test(ref) ? ref.slice(ref.indexOf('#')) : ''); }
    catch (_) { skipped++; return null; }
  };
  const textOf = async (base: string, ref: string): Promise<{ text: string; path: string } | null> => {
    const p = relJoin(base, refPath(ref));
    if (!p) return null;
    const b = await blobOf(p);
    if (!b) { skipped++; return null; }
    try { const t = await b.text(); inlined++; return { text: t, path: p }; } catch (_) { skipped++; return null; }
  };
  /** CSS 글 안의 상대경로를 (그 CSS 파일 자리 기준으로) data: 로. @import 한 CSS 는 한 겹만 따라간다(깊이 2). */
  const cssInlined = async (css: string, base: string, depth = 0): Promise<string> => {
    const refs = cssLocalRefs(css);
    if (!refs.length) return css;
    const map = new Map<string, string>();
    await Promise.all(refs.map(async (ref) => {
      if (/\.css(?:[?#]|$)/i.test(ref) && depth < 2) {
        const got = await textOf(base, ref);
        if (got) map.set(ref, 'data:text/css;charset=utf-8,' + encodeURIComponent(await cssInlined(got.text, got.path, depth + 1)));
        return;
      }
      const u = await dataOf(base, ref);
      if (u) map.set(ref, u);
    }));
    return map.size ? rewriteCssUrls(css, (ref) => map.get(ref) ?? null) : css;
  };

  const jobs: Promise<void>[] = [];
  const attr = (el: Element, name: string): void => {
    const v = el.getAttribute(name);
    if (!isLocalRef(v)) return;
    jobs.push(dataOf(filePath, v).then((u) => { if (u) el.setAttribute(name, u); }));
  };
  for (const el of Array.from(doc.querySelectorAll('img[src],source[src],video[src],audio[src],track[src],embed[src],input[type="image"][src]'))) attr(el, 'src');
  for (const el of Array.from(doc.querySelectorAll('video[poster]'))) attr(el, 'poster');
  for (const el of Array.from(doc.querySelectorAll('link[rel~="icon"][href],image[href],use[href]'))) {
    //  <use href="sprite.svg#id"> 는 data: 로 바꾸면 조각 참조가 끊긴다 — 그림(<image>) · 아이콘만 바꾼다.
    if (el.tagName.toLowerCase() !== 'use') attr(el, 'href');
  }
  for (const el of Array.from(doc.querySelectorAll('img[srcset],source[srcset]'))) {
    const cands = parseSrcset(el.getAttribute('srcset') || '');
    if (!cands.some((c) => isLocalRef(c.url))) continue;
    jobs.push(Promise.all(cands.map(async (c) => {
      const u = isLocalRef(c.url) ? await dataOf(filePath, c.url) : null;
      return (u || c.url) + (c.desc ? ' ' + c.desc : '');
    })).then((parts) => { el.setAttribute('srcset', parts.join(', ')); }));
  }
  for (const el of Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href]'))) {
    const href = el.getAttribute('href');
    if (!isLocalRef(href)) continue;
    jobs.push(textOf(filePath, href).then(async (got) => {
      if (!got) return;
      const st = doc.createElement('style');
      const media = el.getAttribute('media');
      if (media) st.setAttribute('media', media);
      st.textContent = await cssInlined(got.text, got.path);
      el.replaceWith(st);
    }));
  }
  for (const el of Array.from(doc.querySelectorAll('script[src]'))) {
    const src = el.getAttribute('src');
    if (!isLocalRef(src)) continue;
    jobs.push(textOf(filePath, src).then((got) => {
      if (!got) return;
      el.removeAttribute('src');
      //  문서 안에 들어가는 글이라 `</script` 가 끼면 그 자리에서 태그가 닫힌다 — 그 한 꼴만 피한다.
      el.textContent = got.text.replace(/<\/(script)/gi, '<\\/$1');
    }));
  }
  for (const el of Array.from(doc.querySelectorAll('style'))) {
    const css = el.textContent || '';
    if (!cssLocalRefs(css).length) continue;
    jobs.push(cssInlined(css, filePath).then((out) => { if (out !== css) el.textContent = out; }));
  }
  for (const el of Array.from(doc.querySelectorAll('[style*="url("]'))) {
    const css = el.getAttribute('style') || '';
    if (!cssLocalRefs(css).length) continue;
    jobs.push(cssInlined(css, filePath).then((out) => { if (out !== css) el.setAttribute('style', out); }));
  }
  if (!jobs.length) return same;
  await Promise.all(jobs);
  if (!inlined) return { html, inlined: 0, skipped };
  const dt = doc.doctype ? '<!doctype ' + doc.doctype.name + '>\n' : '';
  return { html: dt + doc.documentElement.outerHTML, inlined, skipped };
}
