// 암호 관리 — 같은 사이트의 여러 계정을 한 묶음으로 보이는 규칙. 순수 판정(화면 없이 잰다 — scripts/vault-sites.test.mjs).
//  원준 2026-12-28 «여러 계정이면 좀 묶어서 그 안에 세부로 여러 계정 나눠서 들어가서 볼 수 있는 단계 하나 더» —
//   종전 목록은 accounts.google.com 이 다섯 줄 똑같이 섰다.
//  ⚠ 보이는 묶음일 뿐이다. 값을 어디에 넣을 수 있나(호스트 대조)는 서버 plan.ts · 데스크톱 앱이 저장한 주소로만 판정한다 — 이 파일을 그 판정에 쓰지 않는다.

import { SITE_NAMES } from './site-names.js';

/** 남들이 저마다 아래 이름을 받는 공용 접미사 — 그 아래는 서로 다른 사이트다. src/apps/app-credential/plan.ts 의 같은 이름 표와 같아야 한다(시험이 맞춰 본다). */
export const SHARED_SUFFIXES: readonly string[] = [
  'github.io', 'gitlab.io', 'herokuapp.com', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'appspot.com', 'web.app', 'firebaseapp.com',
  'cloudfront.net', 'amazonaws.com', 'azurewebsites.net', 'blob.core.windows.net', 'onrender.com', 'fly.dev', 'glitch.me', 'repl.co', 'ngrok.io',
  'ngrok-free.app', 'trycloudflare.com', 'blogspot.com', 'wordpress.com', 'ondigitalocean.app', 'railway.app', 'deno.dev', 'supabase.co',
];
/** 두 칸 국가 도메인(co.kr · go.kr · com.au …) — 회사 이름은 그 앞 칸이다. */
const SECOND_LEVEL = /^(co|or|go|ne|re|pe|ac|ed|gov|mil|com|net|org|edu)\.[a-z]{2}$/;

/** 묶음의 열쇠 — 회사가 산 도메인. accounts.google.com · .google.com → google.com, www.hometax.go.kr → hometax.go.kr, a.github.io 는 그대로. */
export function siteKey(host: string): string {
  const h = String(host || '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '').replace(/^www\./, '');
  const labels = h.split('.');
  if (labels.length <= 2) return h;
  //  공용 접미사 아래는 받은 이름 한 칸까지가 한 사이트다. amazonaws.com 처럼 그 아래가 여러 칸인 곳은 전체 주소를 그대로 쓴다(합치지 않는 쪽이 안전하다).
  const shared = SHARED_SUFFIXES.find((x) => h === x || h.endsWith(`.${x}`));
  if (shared) return h;
  const two = labels.slice(-2).join('.');
  return SECOND_LEVEL.test(two) ? labels.slice(-3).join('.') : two;
}

/** logo — public/site-logos/<이름>.svg(유명한 사이트). null 이면 그 사이트의 파비콘(site-icon.ts), 그것도 없으면 첫 글자. */
export interface Site { key: string; name: string; logo: string | null }
/** 이름 표(site-names.ts)에 없으면 도메인의 첫 칸을 이름으로 쓴다(haru.com → Haru). */
export function siteOf(host: string): Site {
  let key = siteKey(host);
  //  표에 더 깊은 주소로 적힌 곳은 그 주소가 한 사이트다 — aws.amazon.com 의 계정은 amazon.com 의 계정이 아니다.
  for (let h = String(host || '').trim().toLowerCase().replace(/^\.+/, ''); h.length > key.length; h = h.slice(h.indexOf('.') + 1)) if (Object.hasOwn(SITE_NAMES, h)) { key = h; break; }
  const known = Object.hasOwn(SITE_NAMES, key) ? SITE_NAMES[key] : null;
  if (known) return { key: known[2] || key, name: known[0], logo: known[1] || null };   // notion.com 과 notion.so 는 한 서비스다
  const first = key.split('.')[0] || key;
  const shared = SHARED_SUFFIXES.some((x) => key.endsWith(`.${x}`));   // 공용 접미사 아래는 이름 첫 칸만으로는 무엇인지 모른다 — 주소 그대로
  return { key, name: shared ? key : first.charAt(0).toUpperCase() + first.slice(1), logo: null };
}

export interface Grouped<T> { site: Site; items: T[] }
/** 로그인들을 사이트별로 — 주소가 여럿이면 첫 주소가 그 로그인의 사이트다. 주소가 없으면(옛 자료) 저마다 따로 둔다. */
export function groupBySite<T extends { id: string; title: string; hosts: string[] }>(items: readonly T[]): Array<Grouped<T>> {
  const by = new Map<string, Grouped<T>>();
  for (const it of items) {
    const site = it.hosts[0] ? siteOf(it.hosts[0]) : { key: `item:${it.id}`, name: it.title, logo: null };
    const g = by.get(site.key);
    if (g) g.items.push(it); else by.set(site.key, { site, items: [it] });
  }
  return [...by.values()].sort((a, b) => a.site.name.localeCompare(b.site.name, 'ko') || a.site.key.localeCompare(b.site.key));
}

/** 사람이 지은 이름인가 — 저장할 때 저절로 채워진 이름(그 사이트의 주소 · 사이트 이름)이면 아니다. 저절로 채워진 이름은 계정을 가르지 못한다. */
export function ownTitle(it: { title: string; hosts: string[] }): string | null {
  const t = String(it.title || '').trim();
  if (!t) return null;
  const low = t.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const host0 = it.hosts[0] || '';
  const auto = new Set([...it.hosts.map((h) => h.replace(/^\./, '').toLowerCase()), siteKey(host0), siteOf(host0).key, siteOf(host0).name.toLowerCase()]);
  if (auto.has(low) || auto.has(`www.${low}`) || auto.has(low.replace(/^www\./, ''))) return null;
  return t;
}
