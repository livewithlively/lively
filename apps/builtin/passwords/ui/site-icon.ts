// 암호 관리 — 사이트 아이콘(파비콘). 라이블리 서버가 그 사이트에서 직접 받아 준다(/api/ui/site-icon · src/capabilities/link-preview.ts).
//  바깥의 파비콘 서비스를 부르지 않는다: 어떤 사이트의 로그인을 저장했는지 그 회사가 알게 된다. 브라우저가 그 사이트를 직접 부르지도 않는다(쿠키 · 주소가 간다).
//  한 번 받은 것은 이 브라우저가 30일 기억한다(Cache API) — 목록을 열 때마다 받지 않는다.
import { api } from '@lively/shell';

export interface SiteIcon {
  src: string;
  /** 가장자리까지 칠해진 그림이면 그 색 — 타일을 꽉 채워 그린다. 여백이 있는 그림이면 null(흰 타일 가운데에 그린다). */
  edge: string | null;
  /** 작은 그림(16 · 32칸)이다 — 늘리면 흐리니 타일 안에 작게 둔다. */
  small: boolean;
  /** 그림에서 가장 눈에 띄는 색 — 상세 머리의 옅은 바탕. 흑백이면 null. */
  tint: string | null;
}

const CACHE = 'lively-site-icons-v1';
const KEEP_MS = 30 * 24 * 3600_000;
const MISS_MS = 24 * 3600_000;
const AT_ONCE = 4;
const mem = new Map<string, Promise<SiteIcon | null>>();
const done = new Map<string, SiteIcon | null>();
let running = 0;
const waiting: Array<() => void> = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((r) => waiting.push(r));
  running++;
  try { return await fn(); } finally { running--; waiting.shift()?.(); }
}

async function fetchIcon(host: string): Promise<string | null> {
  const key = `/lively-site-icon/${encodeURIComponent(host)}`;
  const box = 'caches' in window ? await caches.open(CACHE).catch(() => null) : null;
  const kept = await box?.match(key).then((r) => r?.json() as Promise<{ at: number; icon: string | null }> | undefined).catch(() => undefined);
  if (kept && Date.now() - kept.at < (kept.icon ? KEEP_MS : MISS_MS)) return kept.icon;
  try {
    const r = await slot(() => api(`/api/ui/site-icon?host=${encodeURIComponent(host)}`)) as { icon?: string | null };
    const icon = typeof r?.icon === 'string' && r.icon.startsWith('data:image/') ? r.icon : null;
    void box?.put(key, new Response(JSON.stringify({ at: Date.now(), icon }))).catch(() => { /* 저장 공간이 없다 */ });
    return icon;
  } catch { return kept?.icon ?? null; }   // 서버가 없거나 너무 잦다 — 기억하지 않고 첫 글자로 둔다
}

/** 그림을 작게 그려 가장자리와 색을 읽는다. 못 읽어도 그림은 보인다. */
export async function look(src: string): Promise<SiteIcon | null> {
  const img = new Image();
  img.src = src;
  try { await img.decode(); } catch { return null; }
  const n = 32;
  const cv = document.createElement('canvas'); cv.width = n; cv.height = n;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const small = img.naturalWidth > 0 && img.naturalWidth < 48;   // svg 는 제 크기가 작게 적혀 있어도 또렷하다 — 아래에서 뺀다
  const blurry = small && !src.startsWith('data:image/svg');
  if (!g) return { src, small: blurry, edge: null, tint: null };
  g.drawImage(img, 0, 0, n, n);
  const d = g.getImageData(0, 0, n, n).data;
  const px = (x: number, y: number): number[] => { const i = (y * n + x) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };
  const rgb = (c: number[]): string => `rgb(${c.slice(0, 3).map(Math.round).join(' ')})`;
  const sides = [px(16, 1), px(1, 16), px(30, 16), px(16, 30)];
  const solid = sides.every((c) => c[3] > 250);
  const mean = [0, 1, 2].map((k) => sides.reduce((a, c) => a + c[k], 0) / sides.length);
  //  색깔 칸 12개로 나눠 가장 많은 칸의 평균 — 전체 평균을 내면 구글처럼 여러 색인 로고가 흙빛이 된다.
  const bins = Array.from({ length: 12 }, () => [0, 0, 0, 0]);
  for (let i = 0; i < d.length; i += 4) {
    const [r, gr, b] = [d[i], d[i + 1], d[i + 2]];
    const hi = Math.max(r, gr, b); const range = hi - Math.min(r, gr, b);
    const w = (d[i + 3] / 255) * (range / 255) ** 2;
    if (w < 0.02) continue;
    const hue = hi === r ? ((gr - b) / range + 6) % 6 : hi === gr ? (b - r) / range + 2 : (r - gr) / range + 4;
    const at = bins[Math.floor(hue * 2) % 12];
    at[0] += r * w; at[1] += gr * w; at[2] += b * w; at[3] += w;
  }
  const top = bins.reduce((a, b) => (b[3] > a[3] ? b : a));
  return { src, small: blurry, edge: solid && !blurry ? rgb(mean) : null, tint: top[3] > 4 ? rgb(top.slice(0, 3).map((x) => x / top[3])) : null };
}

/** 이미 받아 둔 것(첫 그리기에서 깜빡이지 않게). undefined = 아직 모른다. */
export const iconNow = (host: string): SiteIcon | null | undefined => done.get(host);
export function siteIcon(host: string): Promise<SiteIcon | null> {
  let p = mem.get(host);
  if (!p) {
    p = fetchIcon(host).then((src) => (src ? look(src) : null)).catch(() => null).then((r) => { done.set(host, r); return r; });
    mem.set(host, p);
  }
  return p;
}
