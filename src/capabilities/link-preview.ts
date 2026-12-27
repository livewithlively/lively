// 링크 미리보기(#4769) — 앱 화면이 붙인 링크의 제목 · 설명 · 그림을 서버가 대신 읽어 준다(슬랙의 unfurl).
//
//  앱 화면은 샌드박스(CSP)라 남의 사이트를 못 읽고 남의 그림도 못 싣는다 — 그래서 그림까지 data URL 로 넘긴다.
//  ⚠ 내부 주소로는 나가지 않는다 — 판정 · 연결 · 리다이렉트는 net/public-fetch.ts 가 한다.
//   크기 · 시간 상한(HTML 512KB · 그림 1.5MB · 아이콘 64KB · 6초) — 남의 서버가 우리 메모리를 못 먹게.
//  같은 주소는 10분 기억한다(한 채널에 같은 링크가 여러 번 붙어도 한 번만 나간다). 앱은 받은 것을 제 표에 적어 두는 것이 맞다(여기는 짧은 기억).
import { z } from "zod";
import type { LivelyUser } from "../context.js";
import type { Capability } from "./types.js";
import { HttpError } from "./rest-util.js";
import { RateWindow } from "../apps/app-chat-send.js";
import {
  LINK_PREVIEW_HTML_MAX, LINK_PREVIEW_ICON_MAX, LINK_PREVIEW_IMAGE_MAX, LINK_PREVIEW_REDIRECTS, LINK_PREVIEW_TIMEOUT_MS,
  normalizePreviewUrl, parseLinkMeta, siteIconCandidates,
} from "../apps/link-preview.js";
import { normalizeHost, SECOND_LEVEL, SHARED_SUFFIXES } from "../apps/app-credential/plan.js";
import { fetchPublic, PublicFetchError } from "../net/public-fetch.js";
import { perTenantState } from "../org/tenant-context.js";

export const LINK_PREVIEW_PER_MINUTE = 60;
const rate = perTenantState(() => new RateWindow(LINK_PREVIEW_PER_MINUTE));
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 500;
const UA = "Mozilla/5.0 (compatible; LivelyLinkPreview/1.0; +https://lvly.io)";

export interface LinkPreviewResult {
  url: string;             // 청한 주소(정규화)
  final_url: string;       // 리다이렉트를 따라간 끝
  kind: "page" | "image";  // 주소 자체가 그림이면 image
  title: string | null;
  description: string | null;
  site_name: string | null;
  image: string | null;    // data URL(없으면 null)
  favicon: string | null;  // data URL(없으면 null)
  ok: boolean;             // false = 못 읽음(사유는 error)
  error?: string;
}

const cache = new Map<string, { at: number; value: LinkPreviewResult }>();
function remember(key: string, value: LinkPreviewResult): LinkPreviewResult {
  if (cache.size >= CACHE_MAX) { const first = cache.keys().next().value; if (first !== undefined) cache.delete(first); }
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** 미리보기만의 규칙 — 자격이 들었거나 너무 긴 주소, 내부에서 쓰는 이름은 주소를 풀어 보기 전에 거절한다(홉마다). */
function assertPreviewable(u: URL): void {
  const host = u.hostname;
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("forbidden-host");
  if (!normalizePreviewUrl(u.toString())) throw new Error("bad-url");
}

/** 상한까지만 읽는다 — 그 이상은 끊는다(헤더의 content-length 는 믿지 않는다). */
async function readCapped(res: Response, max: number): Promise<Buffer> {
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts: Uint8Array[] = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) { parts.push(value); total += value.byteLength; if (total >= max) { await reader.cancel().catch(() => {}); break; } }
  }
  return Buffer.concat(parts.map((p) => Buffer.from(p))).subarray(0, max);
}

async function fetchSafe(url: string, accept: string, signal: AbortSignal): Promise<{ res: Response; url: string }> {
  try {
    return await fetchPublic(url, {
      signal, headers: { "user-agent": UA, accept, "accept-language": "ko,en;q=0.8" },
      maxRedirects: LINK_PREVIEW_REDIRECTS, checkUrl: assertPreviewable,
    });
  } catch (e) { throw e instanceof PublicFetchError ? new Error(e.code) : e; }   // 앱에는 사유를 짧은 부호로 준다
}

async function fetchDataUrl(url: string | null, max: number, signal: AbortSignal): Promise<string | null> {
  if (!url) return null;
  try {
    const { res } = await fetchSafe(url, "image/*", signal);
    if (!res.ok) { await res.body?.cancel().catch(() => {}); return null; }
    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!/^image\/(png|jpeg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon|bmp)$/.test(type)) { await res.body?.cancel().catch(() => {}); return null; }
    const len = Number(res.headers.get("content-length") || 0);
    if (len > max) { await res.body?.cancel().catch(() => {}); return null; }
    const buf = await readCapped(res, max + 1);
    if (!buf.length || buf.length > max) return null;
    //  svg 는 스크립트를 품을 수 있다 — 앱의 CSP(img-src data:) 안에서 <img> 로만 그려지므로 실행되지 않지만, 아이콘 외엔 받지 않는다.
    if (type === "image/svg+xml" && max > LINK_PREVIEW_ICON_MAX) return null;
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch { return null; }
}

export async function previewLink(rawUrl: unknown, now = Date.now()): Promise<LinkPreviewResult> {
  const url = normalizePreviewUrl(rawUrl);
  if (!url) throw new HttpError(400, "http(s) 주소만 미리 볼 수 있습니다");
  const hit = cache.get(url);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.value;
  const fail = (error: string): LinkPreviewResult => remember(url, { url, final_url: url, kind: "page", title: null, description: null, site_name: null, image: null, favicon: null, ok: false, error });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), LINK_PREVIEW_TIMEOUT_MS);
  try {
    const { res, url: finalUrl } = await fetchSafe(url, "text/html,application/xhtml+xml,image/*;q=0.8,*/*;q=0.5", ctl.signal);
    if (!res.ok) { await res.body?.cancel().catch(() => {}); return fail(`http-${res.status}`); }
    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (type.startsWith("image/")) {
      await res.body?.cancel().catch(() => {});
      const image = await fetchDataUrl(finalUrl, LINK_PREVIEW_IMAGE_MAX, ctl.signal);
      const name = decodeURIComponent(new URL(finalUrl).pathname.split("/").pop() || "") || null;
      return remember(url, { url, final_url: finalUrl, kind: "image", title: name, description: null, site_name: new URL(finalUrl).hostname, image, favicon: null, ok: !!image, ...(image ? {} : { error: "image-too-large" }) });
    }
    if (!/html|xml/.test(type)) { await res.body?.cancel().catch(() => {}); return fail(`not-html:${type || "?"}`); }
    const html = (await readCapped(res, LINK_PREVIEW_HTML_MAX)).toString("utf8");
    const meta = parseLinkMeta(html, finalUrl);
    const [image, favicon] = await Promise.all([
      fetchDataUrl(meta.image, LINK_PREVIEW_IMAGE_MAX, ctl.signal),
      fetchDataUrl(meta.favicon, LINK_PREVIEW_ICON_MAX, ctl.signal),
    ]);
    const site = meta.site_name || new URL(finalUrl).hostname.replace(/^www\./, "");
    return remember(url, { url, final_url: finalUrl, kind: "page", title: meta.title, description: meta.description, site_name: site, image, favicon, ok: !!(meta.title || meta.description || image) });
  } catch (e) {
    const msg = ctl.signal.aborted ? "timeout" : String((e as Error)?.message || e).slice(0, 80);
    return fail(msg);
  } finally { clearTimeout(timer); }
}

const input = { url: z.string().min(1).max(2048).describe("미리 볼 링크(http · https)") };

const linkPreview: Capability = {
  name: "link_preview",
  title: "링크 미리보기",
  description: "링크의 제목 · 설명 · 대표 그림 · 사이트 아이콘을 서버가 대신 읽어 준다(슬랙이 링크를 붙이면 뜨는 카드). 앱 화면은 샌드박스라 남의 사이트를 못 읽어 이 도구를 쓴다 — "
    + "매니페스트 permissions.tools 에 link_preview 를 적는다. 그림 · 아이콘은 data URL 로 온다(앱의 img-src data: 안에서 그려진다). 주소가 그림이면 kind=image. "
    + "사설망 · 로컬 주소로는 나가지 않는다. 못 읽으면 ok:false 와 사유(error)로 답한다(던지지 않는다). 같은 주소는 10분 기억한다 — 앱은 받은 것을 제 표에 적어 두어라.",
  scope: null,
  mutates: false,
  input,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/link-preview"], parse: (req) => ({ url: (req.body as Record<string, unknown> | undefined)?.url }) }] },
  handler: async (args: z.infer<z.ZodObject<typeof input>>, user: LivelyUser) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    if (!rate().take(`${user.userId}\0${user.appId ?? "-"}`, Date.now())) throw new HttpError(429, `링크 미리보기를 너무 자주 청하고 있습니다(분당 ${LINK_PREVIEW_PER_MINUTE}개)`);
    return previewLink(args.url);
  },
};

// ── 사이트 아이콘(#6567) ─────────────────────────────────────────────────────────────
//  암호 관리의 목록이 사이트를 그림으로 보인다. 로고를 표로 담아 두면 사이트가 늘 때마다 손이 간다(원준 2026-12-28 «로고를 무한히 계속 추가하려고?
//   파비콘 쓰는 게 안 나아?»). 바깥의 파비콘 서비스는 쓰지 않는다 — 어떤 사이트의 로그인을 저장했는지 그 회사가 알게 된다. 우리 서버가 그 사이트에 직접 묻는다.
const SITE_ICON_PER_MINUTE = 120;
const SITE_ICON_TIMEOUT_MS = 9000;
const SITE_ICON_TRIES = 3;               // 한 화면에서 받아 보는 후보 수 — 큰 것이 없으면 작은 것
const SITE_ICON_OK_MS = 24 * 3600_000;   // 화면(브라우저)이 더 오래 기억한다 — 여기는 여러 사람이 같은 사이트를 물을 때를 위한 것
const SITE_ICON_MISS_MS = 3600_000;
const SITE_ICON_CACHE_MAX = 200;
const iconRate = perTenantState(() => new RateWindow(SITE_ICON_PER_MINUTE));
const iconCaches = perTenantState(() => new Map<string, { at: number; icon: string | null }>());

/** 아이콘을 찾아볼 호스트 — 로그인 주소에 없으면 그 위 도메인(nid.naver.com → naver.com). 공용 접미사 · 국가 도메인까지는 올라가지 않는다. */
export function siteIconHosts(host: string): string[] {
  const out: string[] = [];
  for (let h = host.replace(/^\./, ""); h.split(".").length >= 2; h = h.slice(h.indexOf(".") + 1)) {
    if (SECOND_LEVEL.test(h) || SHARED_SUFFIXES.has(h)) break;
    out.push(h);
  }
  return out.slice(0, 3);
}

async function iconOfPage(host: string, signal: AbortSignal): Promise<string | null> {
  const base = `https://${host}/`;
  let urls: string[];
  try {
    const { res, url } = await fetchSafe(base, "text/html,application/xhtml+xml", signal);
    const html = res.ok && /html|xml/.test(res.headers.get("content-type") || "") ? (await readCapped(res, LINK_PREVIEW_HTML_MAX)).toString("utf8") : "";
    if (!html) await res.body?.cancel().catch(() => {});
    urls = siteIconCandidates(html, url);
  } catch { urls = [new URL("/favicon.ico", base).toString()]; }
  //  맨 끝(/favicon.ico)은 늘 해 본다 — 앞의 후보가 막힌 사이트가 있다.
  for (const u of [...new Set([...urls.slice(0, SITE_ICON_TRIES), ...urls.slice(-1)])]) {
    const got = await fetchDataUrl(u, LINK_PREVIEW_ICON_MAX, signal);
    if (got) return got;
  }
  return null;
}

export async function siteIcon(rawHost: unknown, now = Date.now()): Promise<{ host: string; icon: string | null }> {
  const host = normalizeHost(rawHost).replace(/^\./, "");
  const iconCache = iconCaches();
  const hit = iconCache.get(host);
  if (hit && now - hit.at < (hit.icon ? SITE_ICON_OK_MS : SITE_ICON_MISS_MS)) return { host, icon: hit.icon };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), SITE_ICON_TIMEOUT_MS);
  let icon: string | null = null;
  try { for (const h of siteIconHosts(host)) { icon = await iconOfPage(h, ctl.signal); if (icon || ctl.signal.aborted) break; } }
  finally { clearTimeout(timer); }
  if (iconCache.size >= SITE_ICON_CACHE_MAX) { const first = iconCache.keys().next().value; if (first !== undefined) iconCache.delete(first); }
  iconCache.set(host, { at: now, icon });
  return { host, icon };
}

const iconInput = { host: z.string().min(1).max(260).describe("사이트의 호스트 이름(예 nid.naver.com)") };
const siteIconCap: Capability = {
  name: "site_icon",
  title: "사이트 아이콘",
  description: "사이트가 스스로 내놓는 아이콘을 서버가 대신 받아 data URL 로 준다. 없거나 못 받으면 icon: null. 사설망 · 로컬 주소로는 나가지 않는다. 화면 전용.",
  scope: null,
  mutates: false,
  input: iconInput,
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/site-icon"], parse: (req) => ({ host: typeof req.query.host === "string" ? req.query.host : "" }) }] },
  handler: async (args: z.infer<z.ZodObject<typeof iconInput>>, user: LivelyUser) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    if (!iconRate().take(user.userId, Date.now())) throw new HttpError(429, `사이트 아이콘을 너무 자주 청하고 있습니다(분당 ${SITE_ICON_PER_MINUTE}개)`);
    return siteIcon(args.host);
  },
};

export const linkPreviewCapabilities: Capability[] = [linkPreview, siteIconCap];
