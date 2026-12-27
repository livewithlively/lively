// 암호 관리(#6567) — 저장 창이 보일 사이트 이름 · 로고. 웹의 암호 관리 화면(apps/builtin/passwords/ui/sites.ts)과 같은 표 · 같은 규칙이다.
//  원준 2026-12-28 «저장 팝업도 좀 디자인 좀 이거에 맞춰서 좀 예쁘게 바꿔» — 같은 사이트가 화면과 창에서 다른 이름 · 다른 그림으로 보이지 않게.
//  표와 로고는 scripts/build-site-logos.mjs 가 public/site-logos/ 에 만든다(names.json · <이름>.svg). 설치본에는 앱 안 `site-logos/` 로 담긴다(package.json build.files).
//  ⚠ 보이는 이름일 뿐이다. 값을 어디에 입력할 수 있나는 저장한 주소로만 판정한다(vault-device.mjs hostAllowed).
//  ⚠ 라이블리 서버에 아이콘을 묻지 않는다 — 사람이 아직 저장하지 않은(저장하지 않기로 할 수도 있는) 사이트를 서버가 알게 된다.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SECOND_LEVEL, SHARED_SUFFIXES } from "./vault-local.mjs";

const PACKAGED = new URL("../site-logos/", import.meta.url);
const REPO = new URL("../../public/site-logos/", import.meta.url);
export const SITE_LOGO_DIR = existsSync(fileURLToPath(new URL("names.json", PACKAGED))) ? PACKAGED : REPO;

let names = null;
/** 도메인 → [이름, 로고 파일("" 이면 없음), 같은 서비스의 대표 도메인(있을 때만)]. 못 읽으면 빈 표 — 저장 창은 첫 글자로 뜬다. */
export function siteNames() {
  if (!names) { try { names = JSON.parse(readFileSync(new URL("names.json", SITE_LOGO_DIR), "utf8")); } catch { names = {}; } }
  return names;
}

const clean = (host) => String(host || "").trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");

/** 묶음의 열쇠 — sites.ts siteKey 와 같다. */
export function siteKey(host) {
  const h = clean(host).replace(/^www\./, "");
  const labels = h.split(".");
  if (labels.length <= 2) return h;
  if ([...SHARED_SUFFIXES].some((x) => h === x || h.endsWith(`.${x}`))) return h;
  const two = labels.slice(-2).join(".");
  return SECOND_LEVEL.test(two) ? labels.slice(-3).join(".") : two;
}

/** { key, name, logo, known } — sites.ts siteOf 와 같다(시험 scripts/vault-sites.test.mjs 가 표의 도메인 전부로 맞춰 본다). known = 표에 있는 사이트. */
export function siteOf(host) {
  const table = siteNames();
  let key = siteKey(host);
  for (let h = clean(host); h.length > key.length; h = h.slice(h.indexOf(".") + 1)) if (Object.hasOwn(table, h)) { key = h; break; }
  const row = Object.hasOwn(table, key) ? table[key] : null;
  if (row) return { key: row[2] || key, name: row[0], logo: row[1] || null, known: true };
  const first = key.split(".")[0] || key;
  const shared = [...SHARED_SUFFIXES].some((x) => key.endsWith(`.${x}`));
  return { key, name: shared ? key : first.charAt(0).toUpperCase() + first.slice(1), logo: null, known: false };
}

/** 이름을 비워 두고 저장할 때 쓸 이름 — 아는 사이트면 그 이름, 아니면 주소. 암호 관리 화면은 둘 다 «저절로 채운 이름» 으로 읽는다(sites.ts ownTitle). */
export function defaultTitle(host) {
  const s = siteOf(host);
  return s.known ? s.name : clean(host);
}

//  흑백 · 여러 색 로고라 그림에서 고른 색이 어색한 곳 — app.ts TINT 와 같다.
const TINT = { "google.com": "#4285f4", "instagram.com": "#d62976" };

/** 저장 창에 보낼 모양 — 로고는 앱에 든 파일을 data 주소로(창은 바깥도 파일도 읽지 않는다). 주소가 없으면 null. */
export function siteView(host) {
  const h = clean(host);
  if (!h) return null;
  const s = siteOf(h);
  let logo = null;
  //  파일 이름은 우리 표에서만 온다(사용자 · 페이지가 정하지 않는다). 그래도 폴더를 벗어나는 이름은 읽지 않는다.
  if (s.logo && /^[a-z0-9-]+$/.test(s.logo)) {
    try { logo = `data:image/svg+xml;base64,${readFileSync(new URL(`${s.logo}.svg`, SITE_LOGO_DIR)).toString("base64")}`; } catch { logo = null; }
  }
  return { host: h, key: s.key, name: s.name, logo, tint: TINT[s.key] || null };
}

// ── 표에 없는 사이트 — 그 탭이 제 페이지에 달아 둔 아이콘(파비콘) ──────────────────────────────────────
const ICON_TYPES = /^image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon)$/;
export const ICON_MAX_BYTES = 200_000;
const ICON_WAIT_MS = 3000;

/** 창에 넣어도 되는 아이콘(data 주소)인가 — 그림 종류 · 크기만 본다. 아니면 null. */
export function safeIcon(v) {
  if (typeof v !== "string" || v.length > ICON_MAX_BYTES * 1.4) return null;
  const m = /^data:([a-z0-9.+/-]+)(?:;charset=[\w-]+)?(;base64)?,/i.exec(v);
  return m && ICON_TYPES.test(m[1].toLowerCase()) ? v : null;
}

/**
 * 탭이 알려 온 아이콘 주소들(page-favicon-updated)에서 첫 그림을 받는다 — 그 탭의 세션으로, 쿠키 없이.
 *  @param {string[]} urls @param {(url: string, init: object) => Promise<Response>} fetchFn
 */
export async function loadIcon(urls, fetchFn, waitMs = ICON_WAIT_MS) {
  const until = AbortSignal.timeout(waitMs);
  for (const u of (Array.isArray(urls) ? urls : []).slice(0, 4)) {
    const inline = safeIcon(u);
    if (inline) return inline;
    if (!/^https:\/\//i.test(String(u))) continue;
    try {
      const r = await fetchFn(String(u), { credentials: "omit", signal: until });
      const type = String(r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!r.ok || !ICON_TYPES.test(type) || Number(r.headers.get("content-length") || 0) > ICON_MAX_BYTES) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length && buf.length <= ICON_MAX_BYTES) return `data:${type};base64,${buf.toString("base64")}`;
    } catch { if (until.aborted) return null; }
  }
  return null;
}

/** 웹 칸 탭들이 알려 온 아이콘 주소 — 사이트마다 마지막 것(로그인 뒤 다른 주소로 가도 로그인한 사이트의 것을 찾게). 최근 40곳만. */
export function createIconBook(max = 40) {
  const book = new Map();
  return {
    note(url, urls) {
      let u;
      try { u = new URL(String(url)); } catch { return; }
      if (u.protocol !== "https:" || !Array.isArray(urls) || !urls.length) return;
      const k = siteKey(u.hostname);
      book.delete(k); book.set(k, urls.map(String).slice(0, 4));
      if (book.size > max) book.delete(book.keys().next().value);
    },
    of: (host) => book.get(siteKey(host)) || [],
  };
}
