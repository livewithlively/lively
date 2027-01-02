// v2/site-icons.ts — 아직 열지 않은 웹 탭의 사이트 그림(#7109).
//  원준 2027-01-02 «탭 누르기 전에 파비콘 하나도 안 보인다». 페이지를 열기 전에는 주소만 안다. 그래서 그 사이트의 /favicon.ico 를 짐작해 걸었는데,
//   지메일 · ChatGPT · 프로톤 · 라이블리처럼 그 자리에 그림이 없는 곳이 많다(저장된 탭 441개 중 약 180개). 그런 곳만 우리 서버에 묻는다
//   (/api/ui/site-icon — 사이트가 문서에 적어 둔 그림을 대신 받아 준다). 호스트 이름만 보내고 주소의 나머지는 보내지 않는다.
//  받은 그림은 작게 줄여 이 브라우저에 30일 둔다. 앱을 새로 켜도 첫 그리기부터 보인다. 사람이 바뀌면 지워진다(local-owner 의 남기는 목록에 없다).
import { api } from '../core.js';

const KEY = 'lv:site-icons';
const MAX = 150, KEEP_MS = 30 * 24 * 3600_000, MISS_MS = 3600_000, AT_ONCE = 4, SIDE = 32;
type Kept = Record<string, { i: string; at: number }>;

const read = (): Kept => { try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
let kept: Kept | null = null;
const missed = new Map<string, number>();
const asking = new Set<string>();
const queue: string[] = [];
const listeners = new Set<() => void>();
let running = 0;

/** 짐작으로 건 주소(<사이트>/favicon.ico)면 그 호스트. 페이지가 알린 그림이거나 밖에서 물을 수 없는 곳(사설 주소 · 포트)이면 ''. */
export function guessedHost(src: string): string {
  const h = /^https?:\/\/([^/:@]+)\/favicon\.ico$/.exec(src)?.[1] ?? '';
  return h.includes('.') && !/^[\d.]+$|\.(local|internal|localhost)$/.test(h) ? h : '';
}

/** 그 주소 대신 그릴 그림 — 받아 둔 것이 있으면 그것, 없으면 받은 주소 그대로. */
export function siteIconFor(src: string): string {
  const host = guessedHost(src), hit = host ? (kept ??= read())[host] : undefined;
  if (!hit) return src;
  if (Date.now() - hit.at > KEEP_MS) findSiteIcon(src);
  return hit.i;
}

/** 짐작한 자리에 그림이 없었다 — 서버에 묻는다. 찾으면 onSiteIcon 으로 알린다. 같은 사이트를 겹쳐 묻지 않는다. */
export function findSiteIcon(src: string): void {
  const host = guessedHost(src);
  if (!host || asking.has(host) || Date.now() - (missed.get(host) ?? -MISS_MS) < MISS_MS) return;
  asking.add(host); queue.push(host); pump();
}

/** 짐작한 자리의 답이 늦으면 기다리지 않고 묻는다 — 구글 관리 콘솔은 없다는 답까지 6초가 걸린다. */
export function askWhenSlow(img: { complete: boolean }, src: string): void {
  if (guessedHost(src)) setTimeout(() => { if (!img.complete) findSiteIcon(src); }, 1500);
}

/** 새 그림을 받았을 때 부른다. 돌려주는 함수로 끊는다. */
export function onSiteIcon(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }

function pump(): void {
  while (running < AT_ONCE && queue.length) {
    const host = queue.shift()!;
    running++;
    void ask(host).finally(() => { running--; asking.delete(host); pump(); });
  }
}

async function ask(host: string): Promise<void> {
  let icon = '';
  try { icon = String((await api(`/api/ui/site-icon?host=${encodeURIComponent(host)}`) as { icon?: string | null })?.icon || ''); }
  catch { return; }   // 서버에 닿지 못했다 — 없다고 적지 않고 다음에 다시 묻는다
  const small = icon.startsWith('data:image/') ? await shrink(icon) : '';
  if (!small) { missed.set(host, Date.now()); return; }
  kept = read();      // 다른 창이 그사이 적은 것을 덮지 않는다
  kept[host] = { i: small, at: Date.now() };
  const old = Object.entries(kept).sort((a, b) => b[1].at - a[1].at).slice(MAX);
  for (const [h] of old) delete kept[h];
  try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* 저장 공간이 없어도 이번 화면에는 보인다 */ }
  for (const fn of [...listeners]) fn();
}

/** 32칸으로 줄인다 — 받은 그대로면 하나에 수십 KB 라 저장 공간이 모자란다. 깨진 그림이면 ''. */
async function shrink(src: string): Promise<string> {
  const img = new Image();
  img.src = src;
  try { await img.decode(); } catch { return ''; }
  const cv = document.createElement('canvas'); cv.width = cv.height = SIDE;
  const g = cv.getContext('2d');
  if (!g) return src;
  const w = img.naturalWidth || SIDE, h = img.naturalHeight || SIDE, k = SIDE / Math.max(w, h);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, (SIDE - w * k) / 2, (SIDE - h * k) / 2, w * k, h * k);
  return cv.toDataURL('image/png');
}
