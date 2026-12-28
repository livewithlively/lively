// 링크 미리보기(#4769) — 순수 판정 · 파싱. 네트워크는 capabilities/link-preview.ts 가 한다.
//
//  왜 서버가 하나: 앱 화면은 샌드박스(CSP connect-src 가 제 앱 폴더뿐)라 남의 사이트를 못 읽는다. 슬랙이 링크를 붙이면
//  제목 · 설명 · 그림 카드(unfurl)를 그리는 것은 슬랙 서버가 그 주소를 대신 읽기 때문이다. 우리도 같은 자리에 둔다.
//
//  ⚠ 서버가 남이 준 주소로 나간다 — 주소 판정 · 연결 · 리다이렉트는 net/public-fetch.ts 한 벌이 한다(여기에 판정을 따로 두지 않는다 #6677).

export const LINK_PREVIEW_URL_MAX = 2048;
export const LINK_PREVIEW_HTML_MAX = 512 * 1024;      // 머리(meta)는 앞쪽에 있다 — 그 이상은 읽지 않는다
export const LINK_PREVIEW_IMAGE_MAX = 1536 * 1024;    // 카드 그림 — data URL 로 앱에 준다(앱이 남의 사이트 그림을 못 싣는다)
export const LINK_PREVIEW_ICON_MAX = 64 * 1024;
export const LINK_PREVIEW_REDIRECTS = 3;
export const LINK_PREVIEW_TIMEOUT_MS = 6000;

export interface LinkMeta {
  title: string | null;
  description: string | null;
  image: string | null;       // 절대 주소(아직 안 받은 상태)
  site_name: string | null;
  favicon: string | null;     // 절대 주소
}

/** http · https 만, 2048자 안, 조각(#…)은 뗀다. 아니면 null. */
export function normalizePreviewUrl(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s || s.length > LINK_PREVIEW_URL_MAX) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;   // 자격이 든 주소는 밖으로 안 보낸다
  u.hash = "";
  return u.toString();
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k[0] === "#") { const n = k[1] === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
    return ENT[k] ?? m;
  });
}
const clean = (s: string | null | undefined, max: number): string | null => {
  const t = decodeEntities(String(s ?? "")).replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}
function abs(href: string | null | undefined, base: string): string | null {
  const h = String(href ?? "").trim();
  if (!h) return null;
  try { const u = new URL(h, base); return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null; } catch { return null; }
}

/**
 * HTML 머리에서 카드 재료를 읽는다 — og:* > twitter:* > <title> · meta description 차례. 주소는 base 로 절대화한다.
 *  <head> 가 없어도 본문 앞 512KB 안에서 찾는다(파서 없이 정규식 — meta 는 꼴이 단순하다).
 */
export function parseLinkMeta(html: string, base: string): LinkMeta {
  const src = String(html ?? "").slice(0, LINK_PREVIEW_HTML_MAX).replace(/<!--[\s\S]*?-->/g, "");
  const meta: Record<string, string> = {};
  for (const m of src.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property || a.name || a.itemprop || "").toLowerCase();
    if (!key || a.content == null) continue;
    if (!(key in meta)) meta[key] = a.content;   // 같은 키는 첫 것(og 는 첫 그림이 대표)
  }
  let favicon: string | null = null, touch: string | null = null;
  for (const m of src.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const rel = (a.rel || "").toLowerCase().split(/\s+/);
    if (rel.includes("icon") && !favicon) favicon = abs(a.href, base);
    if (rel.includes("apple-touch-icon") && !touch) touch = abs(a.href, base);
  }
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(src)?.[1] ?? null;
  const site = clean(meta["og:site_name"], 80);
  const image = abs(meta["og:image:secure_url"] || meta["og:image"] || meta["twitter:image"] || meta["twitter:image:src"], base);
  return {
    title: clean(meta["og:title"] || meta["twitter:title"] || titleTag, 200),
    description: clean(meta["og:description"] || meta["twitter:description"] || meta["description"], 400),
    image,
    site_name: site,
    favicon: favicon || touch || abs("/favicon.ico", base),
  };
}

/**
 * 사이트를 가리키는 그림의 후보(#6567) — 큰 것부터 절대 주소로. 파비콘 하나만 읽으면 16칸짜리가 걸려 크게 그리면 흐리다.
 *  애플 터치 아이콘(보통 180) · 크기를 적은 icon · svg 를 먼저 보고, 맨 끝은 /favicon.ico 다. mask-icon(한 색 실루엣)은 뺀다.
 */
export function siteIconCandidates(html: string, base: string): string[] {
  const src = String(html ?? "").slice(0, LINK_PREVIEW_HTML_MAX).replace(/<!--[\s\S]*?-->/g, "");
  const found: Array<{ url: string; score: number }> = [];
  for (const m of src.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const rel = (a.rel || "").toLowerCase().split(/\s+/);
    const touch = rel.some((r) => r === "apple-touch-icon" || r === "apple-touch-icon-precomposed");
    if (!touch && !rel.includes("icon")) continue;
    const url = abs(a.href, base);
    if (!url) continue;
    const path = new URL(url).pathname.toLowerCase();
    const sized = Math.max(0, ...[...(a.sizes || "").matchAll(/(\d+)x\d+/gi)].map((x) => Number(x[1])));
    //  .ico 는 적힌 크기를 믿지 않는다(프로톤은 favicon.ico 에 1025x1025 를 적는다).
    const size = path.endsWith(".ico") ? 32 : path.endsWith(".svg") || /svg/i.test(a.type || "") ? 150 : sized || (touch ? 180 : 48);
    found.push({ url, score: Math.min(size, 192) });
  }
  const out = found.sort((x, y) => y.score - x.score).map((x) => x.url);
  const last = abs("/favicon.ico", base);
  return [...new Set(last ? [...out, last] : out)];
}
