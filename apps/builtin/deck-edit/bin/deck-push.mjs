#!/usr/bin/env node
// 장표 수정 앱(deck-edit) — HTML 산출물을 **판(version)** 으로 앱 표에 올리는 세션 스크립트 (#4596).
//
//  왜 스크립트인가(실측 #4593): store_* 요청 본문은 1MiB 가 상한이고, AI 가 MCP 인자로 MB 단위를 실을 길이 없다.
//   그래서 세션 안에서 이 스크립트가 HTML 을 머리 1행 + 장 N행 + 꼬리 1행으로 나누고, 머리의 큰 data: 자원(글꼴·그림)은
//   sha256 키로 990,000B 이하 조각(assets)으로 한 번만 올린다(3.7MB 덱 → 24행 3.6초). 다시 이으면 원본과 바이트까지 같다.
//  ⚠ 앱 안의 중첩 문서는 앱의 CSP 를 물려받아 외부 CSS·글꼴이 **조용히** 막힌다(같은 실측). 그래서 올리기 전에 외부 참조를
//   찾아 경고하고, 문서가 쓰는 글꼴 이름 가운데 @font-face 가 없는 것은 첫 글꼴 자원으로 **별칭**을 걸어 둔다
//   (별칭을 걸면 18장 줄 수가 원본과 일치했다 — 대체 글꼴로 그리면 3쪽에서 픽셀 63,606 이 달랐다).
//
//  쓰는 법(세션 안):
//    node bin/deck-push.mjs --doc <문서이름> [--title <제목>] [--session <id>] [--gateway <url>] [--token <파일>] <html>
//    node bin/deck-push.mjs --doc <문서이름> --variant <안 이름> [--slides a,b] <html>   ← 같은 판에 안(variant)을 덧붙인다
//    node bin/deck-push.mjs --doc <문서이름> [--pdf <pdf> | --no-pdf] <html>             ← HTML 과 같은 이름의 .pdf 가 옆에 있으면(HTML 보다 새것) 그 판의 PDF 로 함께 올린다(2.2 — 앱의 ↓ 가 HTML + PDF 를 바로 받는다)
//    node bin/deck-push.mjs --doc <문서이름> [--ver <판>] --pdf <pdf>                    ← 이미 올린 판에 PDF 만 붙인다(판은 안 는다 · 기본은 최신 판)
//  토큰·게이트웨이 기본값은 ~/.lively/token · ~/.lively/gateway-url, 세션은 LIVELY_SESSION_ID. 표준 모듈만 쓴다(node 18+).
//  순수 함수(splitHtml · assetize · fontAlias · checkExternal · chunk · plan)는 export 해 scripts/deck-push.test.mjs 가 시험한다.
//  같은 함수들을 앱 화면(ui/index.html)도 쓴다 — 사람이 앱에서 폴더의 HTML 을 눌러 바로 올릴 때. 그래서 ⟦deck-split⟧ 블록으로 묶어 두 파일에 같은 글로 둔다.
//  받는 쪽은 bin/deck-pull.mjs(앱의 최신 판을 HTML 파일로 — 원본이 이 세션에 없을 때).
import { statSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve, basename } from "node:path";

export const APP_ID = "deck-edit";
export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const byteLen = (s) => Buffer.byteLength(s);

// ⟦deck-split⟧ — 이 표식 사이는 ui/index.html 의 같은 표식 사이와 **글자 하나 다르지 않아야** 한다(scripts/deck-push.test.mjs 가 본다).
//  바깥에서 주는 것: sha256(문자열 → 16진수) · byteLen(문자열 → UTF-8 바이트 수). 여기를 고치면 두 파일을 함께 고친다.
const CHUNK = 990_000;          // 조각 상한 — 요청 본문 1,048,576B 아래에 JSON 포장 여유를 둔 값
const ASSET_MIN = 20_000;       // 이보다 큰 data: URL 만 자원으로 뺀다(작은 아이콘은 그 자리에 둔다)
const BLOCK_MIN = 50_000;       // 행이 상한을 넘을 때만, 안쪽 글이 이보다 큰 <style>·<script>·인라인 <svg> 를 큰 것부터 자원으로 뺀다
const WIRE_MAX = 1_040_000;     // 한 행 글을 JSON 에 실었을 때의 상한 — 따옴표 · 역슬래시 · 줄바꿈은 두 바이트가 되므로 날 바이트(CHUNK)와 따로 잰다
/** JSON 문자열로 실을 때의 바이트(앞뒤 따옴표 뺌). 글자마다 따로 바뀌므로 이어 붙이면 더해진다. */
function wireLen(s) { return byteLen(JSON.stringify(String(s))) - 2; }
/** 한 행에 담기에 큰가 — 날 바이트와 JSON 바이트 둘 다 본다. */
function tooBig(s) { return byteLen(s) > CHUNK || wireLen(s) > WIRE_MAX; }
const GENERIC_FONTS = new Set(["sans-serif", "serif", "monospace", "system-ui", "-apple-system", "blinkmacsystemfont", "ui-monospace",
  "ui-sans-serif", "ui-serif", "apple sd gothic neo", "segoe ui", "roboto", "helvetica", "helvetica neue", "arial", "noto sans kr",
  "malgun gothic", "sfmono-regular", "menlo", "monaco", "consolas", "courier new", "cursive", "fantasy", "inherit", "initial", "unset"]);

/** 문자열을 조각으로 — 어느 조각도 날 바이트 n 과 JSON 바이트 상한(따옴표 · 줄바꿈은 두 바이트)을 넘지 않는다.
 *  ASCII 만이고 이스케이프할 글자가 없으면(data: URL) n 글자씩 — 예전과 같은 조각이다. 한글이 있으면 n/3 글자에서, 그래도 넘치면 줄여서 자른다.
 *  서로게이트 쌍은 가르지 않는다. */
function chunk(s, n = CHUNK) {
  const out = [], wmax = Math.floor(WIRE_MAX * n / CHUNK);
  const step = /[^\x00-\x7f]/.test(s) ? Math.floor(n / 3) : n;
  for (let i = 0; i < s.length;) {
    let j = Math.min(i + step, s.length);
    for (;;) {
      if (j < s.length) { const c = s.charCodeAt(j - 1); if (c >= 0xd800 && c <= 0xdbff) j--; }
      const piece = s.slice(i, j), b = byteLen(piece), w = wireLen(piece);
      if ((b <= n && w <= wmax) || j - i <= 2) break;
      j = i + Math.max(2, Math.floor((j - i) * Math.min(n / b, wmax / w) * 0.98));
    }
    out.push(s.slice(i, j));
    i = j;
  }
  return out.length ? out : [""];
}

/**
 * HTML 을 머리 · 장 · 꼬리로 나눈다. 장 = `<section class="…page…">` 바깥 요소(중첩 section 은 안에 둔다).
 *  장 i 의 body 는 **앞 장의 끝(또는 머리의 끝)부터 이 장의 끝까지** — 장 사이의 포장(`</div><div class="pw">` · 발표자 노트)이
 *  그 장에 딸려 간다. 그래서 head + slides + tail 을 이으면 원본과 글자 하나 다르지 않다(앱이 한 장만 보일 때는 CSS 로 가린다).
 *  section.page 가 없으면 body 안쪽 전체가 장 하나(slide_id 'doc').
 */
function splitHtml(html) {
  const starts = [];
  const re = /<section\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const cls = /\bclass\s*=\s*(["'])(.*?)\1/i.exec(tag);
    if (!cls || !/(^|\s)page(\s|$)/.test(cls[2])) continue;
    starts.push({ at: m.index, tag });
  }
  // 중첩된 page(바깥 page 안의 page)는 뺀다 — 바깥 것만 장이다.
  const sections = [];
  for (const s of starts) {
    const end = sectionEnd(html, s.at);
    if (end < 0) continue;
    if (sections.length && s.at < sections[sections.length - 1].end) continue;
    const idm = /\bid\s*=\s*(["'])(.*?)\1/i.exec(s.tag);
    const tm = /\bdata-title\s*=\s*(["'])(.*?)\1/i.exec(s.tag);
    sections.push({ start: s.at, end, id: idm ? idm[2] : "", title: tm ? tm[2] : "" });
  }
  if (!sections.length) {
    const bo = /<body\b[^>]*>/i.exec(html);
    const bc = html.lastIndexOf("</body>");
    if (!bo || bc < 0) return { mode: "doc", head: "", slides: [{ slide_id: "doc", no: 1, body: html, summary: titleOf(html) }], tail: "" };
    const hEnd = bo.index + bo[0].length;
    return { mode: "doc", head: html.slice(0, hEnd), slides: [{ slide_id: "doc", no: 1, body: html.slice(hEnd, bc), summary: titleOf(html) }], tail: html.slice(bc) };
  }
  const head = html.slice(0, sections[0].start);
  const slides = sections.map((s, i) => {
    const from = i === 0 ? s.start : sections[i - 1].end;
    const body = html.slice(from, s.end);
    return { slide_id: s.id || `s${i + 1}`, no: i + 1, body, summary: s.title || headingOf(body) };
  });
  return { mode: "slides", head, slides, tail: html.slice(sections[sections.length - 1].end) };
}

function sectionEnd(html, start) {
  const re = /<\/?section\b[^>]*>/gi;
  re.lastIndex = start;
  let depth = 0, m;
  while ((m = re.exec(html))) {
    if (m[0][1] === "/") { depth--; if (depth === 0) return m.index + m[0].length; }
    else if (!/\/>$/.test(m[0])) depth++;
  }
  return -1;
}
const strip = (s) => s.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
function headingOf(body) { const h = /<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i.exec(body); return h ? strip(h[1]).slice(0, 80) : ""; }
function titleOf(html) { const t = /<title>([\s\S]*?)<\/title>/i.exec(html); return t ? strip(t[1]).slice(0, 80) : ""; }

/**
 * 머리(head) 안의 큰 data: URL 을 자원으로 뺀다. @font-face 블록 안의 것은 글꼴(family · weight 를 기억한다).
 *  반환 head 에는 `__ASSET:<sha>__` 자리표가 들어가고, assets 는 sha 하나당 하나(같은 자원이 두 번 쓰이면 한 번만).
 */
function assetize(head, min = ASSET_MIN) {
  const assets = new Map();
  const fonts = [];
  const take = (dataUrl, meta) => {
    const sha = sha256(dataUrl);
    if (!assets.has(sha)) assets.set(sha, { sha, body: dataUrl, bytes: byteLen(dataUrl), mime: mimeOf(dataUrl), ...(meta || {}) });
    return `__ASSET:${sha}__`;
  };
  let out = head.replace(/@font-face\s*\{[^}]*\}/gi, (block) => {
    const fam = /font-family\s*:\s*(["']?)([^;"'}]+)\1/i.exec(block);
    const wt = /font-weight\s*:\s*([^;}]+)/i.exec(block);
    let sha = null;
    const rep = block.replace(/url\((["']?)(data:[^)"']+)\1\)/gi, (all, q, du) => {
      if (du.length < min) return all;
      const ph = take(du, {});
      sha = ph.slice(8, -2);
      return `url(${ph})`;
    });
    if (sha) fonts.push({ sha, family: fam ? fam[2].trim() : "", weight: wt ? wt[1].trim() : "" });
    return rep;
  });
  out = out.replace(/(url\((["']?)|src=(["']))(data:[^)"']{1,})(\2|\3)/gi, (all, pre, q1, q2, du, post) => (du.length < min ? all : `${pre}${take(du, {})}${post}`));
  return { head: out, assets: [...assets.values()], fonts };
}
function mimeOf(dataUrl) { const m = /^data:([^;,]+)/.exec(dataUrl); return m ? m[1] : "application/octet-stream"; }

/** 문서가 쓰는 글꼴 이름(font-family 선언의 첫 이름 · --font 류 변수값)을 모은다. 일반 이름(sans-serif 등)은 뺀다. */
function usedFamilies(html) {
  const names = new Set();
  const add = (list) => {
    for (const raw of list.split(",")) {
      const n = raw.trim().replace(/^["']|["']$/g, "").trim();
      if (!n || /^var\(|^!important|\)$/.test(n) || GENERIC_FONTS.has(n.toLowerCase())) continue;
      names.add(n);
      break;   // 첫 이름만(뒤는 대체 글꼴)
    }
  };
  for (const m of html.matchAll(/font-family\s*:\s*([^;}"]+|"[^"]+"[^;}]*|'[^']+'[^;}]*)/gi)) add(m[1]);
  for (const m of html.matchAll(/--[a-z0-9-]*font[a-z0-9-]*\s*:\s*([^;}]+)/gi)) add(m[1]);
  for (const m of html.matchAll(/font\s*:\s*[^;}]*?\d[^;}]*?\s([^;}]+)/gi)) add(m[1]);
  return [...names];
}

/**
 * 별칭 스타일 — @font-face 로 선언되지 않은 채 쓰이는 글꼴 이름을 첫 글꼴 자원에 건다. 글꼴 자원이 없으면 빈 문자열.
 *  (문서가 CDN 의 Pretendard 를 쓰고 파일 안엔 Pretendard Variable 만 있을 때, 앱 안에서 Pretendard 가 비는 것을 막는다.)
 */
function fontAlias(html, fonts) {
  if (!fonts.length) return "";
  const declared = new Set(fonts.map((f) => f.family.toLowerCase()).filter(Boolean));
  const first = fonts[0];
  const missing = usedFamilies(html).filter((n) => !declared.has(n.toLowerCase()));
  if (!missing.length) return "";
  const weight = first.weight || "45 920";
  const rules = missing.map((n) => `@font-face{font-family:${JSON.stringify(n)};font-weight:${weight};font-display:block;src:url(__ASSET:${first.sha}__) format("woff2")}`);
  return `<style data-deck-edit="alias">${rules.join("")}</style>`;
}

/** 앱 안에서 막힐 외부 참조 — 경고용. 같은 주소는 한 번만(먼저 잡힌 종류로). */
function checkExternal(html) {
  const out = [];
  const seen = new Set();
  const push = (kind, url) => { if (seen.has(url)) return; seen.add(url); out.push({ kind, url }); };
  for (const m of html.matchAll(/<link\b[^>]*\bhref\s*=\s*(["'])(https?:[^"']+)\1/gi)) push("link", m[2]);
  for (const m of html.matchAll(/@import\s+(?:url\()?\s*(["']?)(https?:[^"')\s]+)\1/gi)) push("@import", m[2]);
  for (const m of html.matchAll(/<(script|img|iframe)\b[^>]*\bsrc\s*=\s*(["'])(https?:[^"']+)\2/gi)) push(m[1], m[3]);
  for (const m of html.matchAll(/url\((["']?)(https?:[^)"']+)\1\)/gi)) push("url()", m[2]);
  return out;
}

/**
 * 한 행 상한을 넘는 글을 자원으로 덜어 낸다 — 상한 안의 행은 건드리지 않는다(예전 판과 지문이 같게). 상한은 날 바이트(CHUNK)와 JSON 바이트(WIRE_MAX) 둘 다.
 *  ① 큰 data: URL — url("…") · url('…') · url(…) 안, src · href · xlink:href · poster · srcset 값(따옴표 안이면 그 따옴표까지 — 괄호 · 다른 따옴표가 든 svg+xml 도)
 *  ② 안쪽 글이 BLOCK_MIN 보다 큰 <style>·<script>, ③ BLOCK_MIN 보다 큰 인라인 <svg> 통째 — ②③ 은 큰 것부터, 서로 겹치는 블록은 건너뛰고, 행이 상한 안에 들 때까지
 *  ④ 그래도 크면 행 글 전체를 자원 하나로 — 메우기는 글자 그대로 되돌리므로 어떤 HTML 이든 올라간다(장 하나가 수십 MB 여도).
 *  뺀 자리에는 `__ASSET:<sha>__` 자리표가 들어가고, 앱 · deck-pull · deck-export 는 자리표를 자원 글로 메운다(이으면 원본과 글자 하나 다르지 않다).
 *  자원으로 뺄 글 안에 이미 자리표가 있으면 그 자원 글로 되돌려 넣고 뺀다(자리표 안에 자리표가 생기지 않게 — 메우기는 한 번이면 된다).
 *  store: sha → 자원(assetize 와 같은 꼴). 같은 글은 한 번만. 그 뒤 쓰이지 않게 된 자원은 plan 이 올리지 않는다.
 */
function spill(body, store, min = ASSET_MIN) {
  if (!tooBig(body)) return body;
  const take = (text, mime) => {
    const sha = sha256(text);
    if (!store.has(sha)) store.set(sha, { sha, body: text, bytes: byteLen(text), mime });
    return `__ASSET:${sha}__`;
  };
  const back = (text) => text.replace(/__ASSET:([0-9a-f]{64})__/g, (m, sha) => (store.has(sha) ? store.get(sha).body : m));
  const du = (all, pre, q, url) => (url.length < min ? all : `${pre}${q}${take(url, mimeOf(url))}${q}`);
  let out = body
    .replace(/(url\(\s*)(["'])(data:[\s\S]*?)\2/gi, du)
    .replace(/(url\(\s*)()(data:[^\s"')]+)/gi, du)
    .replace(/(\s(?:src|href|xlink:href|poster|srcset)\s*=\s*)(["'])(data:[\s\S]*?)\2/gi, du);
  const blocks = [];
  out.replace(/<(style|script)\b[^>]*>([\s\S]*?)<\/\1>/gi, (all, tag, inner, at) => {
    if (inner.length >= BLOCK_MIN && !/^\s*__ASSET:[0-9a-f]{64}__\s*$/.test(inner)) blocks.push({ mime: tag.toLowerCase() === "style" ? "text/css" : "text/javascript", inner, at: at + all.indexOf(inner, tag.length + 1) });
    return all;
  });
  out.replace(/<svg\b[\s\S]*?<\/svg>/gi, (all, at) => { if (all.length >= BLOCK_MIN) blocks.push({ mime: "image/svg+xml", inner: all, at }); return all; });
  blocks.sort((a, b) => b.inner.length - a.inner.length);
  const cuts = [];
  let size = byteLen(out), wire = wireLen(out);
  for (const b of blocks) {
    if (size <= CHUNK && wire <= WIRE_MAX) break;
    if (cuts.some((c) => b.at < c.at + c.len && c.at < b.at + b.inner.length)) continue;   // 겹치는 블록(svg 안의 style 등)은 건너뛴다
    const ph = take(back(b.inner), b.mime);
    cuts.push({ at: b.at, len: b.inner.length, ph });
    size += byteLen(ph) - byteLen(b.inner);
    wire += wireLen(ph) - wireLen(b.inner);
  }
  cuts.sort((a, b) => b.at - a.at);
  for (const c of cuts) out = out.slice(0, c.at) + c.ph + out.slice(c.at + c.len);
  if (tooBig(out)) out = take(back(out), "text/html");
  return out;
}

/**
 * 올릴 행을 짠다. 반환 { mode, rows, assets, warnings, slides }.
 *  rows: versions 표 행(kind head|slide|tail · seq · slide_id · variant · body · summary) — 자리표가 든 머리, 장들, 꼬리.
 *  assets: assets 표 행(sha · seq · body · bytes · mime) — 조각으로 나눈 것.
 */
function plan(html, opts = {}) {
  const variant = String(opts.variant || "");
  const only = opts.slides ? new Set(String(opts.slides).split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const sp = splitHtml(html);
  const { head, assets, fonts } = assetize(sp.head, opts.assetMin);
  const alias = fontAlias(html, fonts);
  const head2 = alias ? (head.includes("</head>") ? head.replace("</head>", () => alias + "</head>") : head + alias) : head;
  const rows = [];
  if (!variant) rows.push({ kind: "head", seq: 0, slide_id: "", variant: "", body: head2, summary: "" });
  sp.slides.forEach((s) => {
    if (only && !only.has(s.slide_id)) return;
    rows.push({ kind: "slide", seq: s.no, slide_id: s.slide_id, variant, body: s.body, summary: s.summary || "" });
  });
  if (!variant) rows.push({ kind: "tail", seq: sp.slides.length + 1, slide_id: "", variant: "", body: sp.tail, summary: "" });
  const store = new Map(assets.map((a) => [a.sha, a]));
  for (const r of rows) if (tooBig(r.body)) r.body = spill(r.body, store, opts.assetMin);   // 머리 · 장 · 꼬리 모두
  //  올릴 자원 — 행(과 그 행이 부르는 자원 안)에서 실제로 부르는 것만. 통째로 옮겨 쓰이지 않게 된 것은 올리지 않는다.
  const used = new Set(), todo = rows.map((r) => r.body);
  while (todo.length) for (const m of String(todo.pop()).matchAll(/__ASSET:([0-9a-f]{64})__/g)) if (!used.has(m[1]) && store.has(m[1])) { used.add(m[1]); todo.push(store.get(m[1]).body); }
  const assetRows = [];
  for (const a of store.values()) if (used.has(a.sha)) chunk(a.body).forEach((part, i) => assetRows.push({ sha: a.sha, seq: i, body: part, bytes: byteLen(part), mime: a.mime }));
  const warnings = checkExternal(html).map((e) => `외부 참조 ${e.kind} ${e.url} — 앱 안에서는 막힙니다(네트워크 0). 파일 안에 넣어 두세요.`);
  const big = rows.filter((r) => tooBig(r.body)).map((r) => `${r.kind} ${r.slide_id || r.seq} 가 자원으로 덜고도 ${byteLen(r.body)}B(JSON ${wireLen(r.body)}B)로 한 행 상한을 넘습니다.`);
  return { mode: sp.mode, rows, assets: assetRows, warnings: warnings.concat(big), slides: sp.slides.map((s) => ({ slide_id: s.slide_id, no: s.no, summary: s.summary })), fonts, alias: !!alias };
}
/** 판의 지문 — 안(variant)이 아닌 행(머리 · 장 · 꼬리)의 글을 순서대로 이어 센 SHA-256. 같은 HTML 은 어디서 나눠도(세션 스크립트 · 앱 화면 · 표에 든 행) 같은 값이다.
 *  파일이 어느 문서의 어느 판과 같은지는 경로나 시각이 아니라 이 값으로 가린다(다시 조립만 해도 시각은 바뀌고, 사본은 경로가 다르다). */
function fpOf(rows) {
  const rank = { head: 0, slide: 1, tail: 2 };
  const main = rows.filter((r) => !String(r.variant || "")).map((r) => [String(r.kind), Number(r.seq) || 0, String(r.slide_id || ""), String(r.body == null ? "" : r.body)]);
  main.sort((a, b) => ((rank[a[0]] ?? 3) - (rank[b[0]] ?? 3)) || (a[1] - b[1]) || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  return sha256(JSON.stringify(main));
}
/**
 * 자원 조각을 올린다 — 같은 sha 가 **끝 조각까지** 이미 들어 있으면 건너뛴다(글꼴 · 그림은 처음 한 번만 든다).
 *  끝 조각이 없거나 크기가 다르면(올리다 끊긴 자원 · 예전 조각 나누기로 든 것) 그 sha 의 조각을 지우고 새로 올린다 —
 *  «하나라도 있다» 만 보고 건너뛰면 그 자원을 부르는 장이 늘 비거나 잘린다(행을 통째로 옮긴 장이면 장 전체가 빈다).
 *  조각은 순서대로 올리므로 끝 조각이 있으면 앞 조각도 다 있다. io = { q(table, match, limit), ins(table, row), del(table, match), tick?() }.
 *  돌려주는 값: 새로 올린 자원 수.
 */
async function uploadAssets(assets, io) {
  const shas = [...new Set(assets.map((r) => r.sha))];
  let fresh = 0;
  for (const sha of shas) {
    const parts = assets.filter((r) => r.sha === sha);
    const last = parts[parts.length - 1];
    const tail = await io.q("assets", { sha, seq: last.seq }, 1);
    const whole = tail.length > 0 && Number(tail[0].bytes) === last.bytes;
    if (!whole) {
      if ((await io.q("assets", { sha }, 1)).length) await io.del("assets", { sha });
      fresh++;
    }
    for (const r of parts) { if (!whole) await io.ins("assets", r); if (io.tick) io.tick(); }
  }
  return fresh;
}
// ⟦/deck-split⟧

export { CHUNK, ASSET_MIN, BLOCK_MIN, WIRE_MAX, wireLen, tooBig, chunk, splitHtml, assetize, spill, usedFamilies, fontAlias, checkExternal, plan, fpOf, uploadAssets };

/** 판에 PDF 를 붙인다(#4770 2.2 — 앱의 ↓ 가 세션을 거치지 않고 HTML + PDF 를 바로 받는다). PDF 는 base64 로 assets 에 조각내 한 번만 올리고(sha 로 중복 제거),
 *  versions 에 kind 'pdf' 행 하나(body '__ASSET:<sha>__' · summary '<파일 이름> · <바이트>')를 둔다 — 그 판에 이미 있으면 바꾼다.
 *  판의 지문(fpOf)은 이 행을 세지 않는다(앱이 거른다). deck-export --push 도 이걸 쓴다. */
const PDF_MAX = 40 * 1024 * 1024;
export async function attachPdf({ gw, headers, doc, ver, file, sid }) {
  const call = async (table, verb, body) => {
    const res = await fetch(`${gw}/api/ui/store/${encodeURIComponent(table)}/${verb}`, { method: "POST", headers, body: JSON.stringify({ app_id: APP_ID, ...body }) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${table}/${verb} ${res.status}: ${text.slice(0, 200)}`);
    try { return JSON.parse(text); } catch { return {}; }
  };
  const bytes = readFileSync(file);
  if (!bytes.length) throw new Error(`빈 파일: ${file}`);
  if (bytes.length > PDF_MAX) throw new Error(`PDF 가 너무 큽니다(${(bytes.length / 1048576).toFixed(1)}MB > ${PDF_MAX / 1048576}MB) — 그림을 줄여 다시 만드세요`);
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error(`PDF 가 아닙니다: ${file}`);
  const b64 = bytes.toString("base64");
  const sha = sha256(b64);
  let newAsset = false;
  if (!((await call("assets", "query", { match: { sha }, limit: 1 })).rows || []).length) {
    const parts = chunk(b64);
    for (let i = 0; i < parts.length; i++) await call("assets", "insert", { row: { sha, seq: i, body: parts[i], bytes: byteLen(parts[i]), mime: "application/pdf" } });
    newAsset = true;
  }
  const row = { kind: "pdf", seq: 9000, slide_id: "", variant: "", body: `__ASSET:${sha}__`, summary: `${basename(file)} · ${bytes.length}`, session: sid };
  const had = (await call("versions", "query", { match: { doc, ver, kind: "pdf" }, limit: 5 })).rows || [];
  if (had.length) await call("versions", "update", { match: { id: had[0].id }, set: row });
  else await call("versions", "insert", { row: { doc, ver, ...row } });
  return { sha, bytes: bytes.length, newAsset, replaced: had.length > 0 };
}
const mb = (n) => (n / 1048576).toFixed(1) + "MB";

// ── CLI ───────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { const k = a.slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith("--") && k !== "no-pdf" ? argv[++i] : "1"; o[k] = v; }
    else o._.push(a);
  }
  return o;
}
function readLocal(rel) { try { return readFileSync(join(process.env.LIVELY_HOME || homedir(), ".lively", rel), "utf8").trim() || null; } catch { return null; } }

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const file = a._[0];
  const pdfOnly = !file && !!a.pdf;   // 이미 올린 판에 PDF 만 붙인다
  if ((!file && !pdfOnly) || !a.doc) {
    console.error("쓰는 법: node bin/deck-push.mjs --doc <문서이름> [--title <제목>] [--variant <안> [--slides a,b]] [--pdf <pdf> | --no-pdf] [--session <id>] [--gateway <url>] [--token <파일>] <html>\n        node bin/deck-push.mjs --doc <문서이름> [--ver <판>] --pdf <pdf>   (판에 PDF 만 붙이기)");
    process.exit(2);
  }
  const token = (a.token ? readFileSync(a.token, "utf8").trim() : (process.env.LIVELY_TOKEN || "").trim()) || readLocal("token");
  let gw = (a.gateway || process.env.LIVELY_GATEWAY_URL || readLocal("gateway-url") || "http://localhost:8080").replace(/\/?(mcp)?\/*$/i, "").replace(/\/+$/, "");
  const sid = a.session || process.env.LIVELY_SESSION_ID || "";
  if (!token) { console.error("토큰이 없습니다 — ~/.lively/token 또는 --token <파일>"); process.exit(2); }
  if (!sid) { console.error("세션 id 가 없습니다 — 라이블리 세션 안에서 돌리거나 --session <id>. 붙은 앱 판정에 필요합니다."); process.exit(2); }
  const headers = { authorization: "Bearer " + token, "content-type": "application/json", "x-lively-session": sid };
  const ws = (process.env.LVLY_TENANT_SLUG || "").trim(); if (ws) headers["x-lively-workspace"] = ws;
  const call = async (table, verb, body) => {
    const res = await fetch(`${gw}/api/ui/store/${encodeURIComponent(table)}/${verb}`, { method: "POST", headers, body: JSON.stringify({ app_id: APP_ID, ...body }) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${table}/${verb} ${res.status}: ${text.slice(0, 200)}`);
    try { return JSON.parse(text); } catch { return {}; }
  };
  const q = async (table, match, limit = 100) => (await call(table, "query", { match, limit })).rows || [];
  const ins = (table, row) => call(table, "insert", { row });
  const upd = (table, match, set) => call(table, "update", { match, set });

  const existing = await q("docs", { doc: a.doc }, 1);
  const latest = existing.length ? Number(existing[0].latest_ver || 0) : 0;
  if (pdfOnly) {
    if (!latest) { console.error(`문서가 없습니다: ${a.doc} — 먼저 HTML 을 올리세요.`); process.exit(1); }
    const pv = Number(a.ver) || latest;
    if (!(await q("versions", { doc: a.doc, ver: pv, kind: "head" }, 1)).length) { console.error(`판 ${pv} 이 없습니다(문서 ${a.doc} 의 최신 판은 ${latest}).`); process.exit(1); }
    const r = await attachPdf({ gw, headers, doc: a.doc, ver: pv, file: resolve(a.pdf), sid });
    console.log(`판 ${pv} 에 PDF ${r.replaced ? "바꿔 붙임" : "붙임"}(${mb(r.bytes)}${r.newAsset ? "" : " · 이미 있던 것"}) — 앱의 ↓ 가 HTML + PDF 를 바로 받습니다`);
    return;
  }
  const html = readFileSync(file, "utf8");
  const p = plan(html, { variant: a.variant, slides: a.slides });
  for (const w of p.warnings) console.error("⚠ " + w);
  const now = new Date().toISOString();
  const ver = a.variant ? (latest || 1) : latest + 1;
  if (a.variant && !latest) console.error("⚠ 아직 판이 없는 문서에 안(variant)을 올립니다 — 판 1 로 올립니다. 먼저 variant 없이 한 번 올리는 것이 맞습니다.");

  // 자원: 끝 조각까지 든 sha 는 건너뛰고(글꼴은 처음 한 번만 든다), 올리다 끊긴 것은 다시 올린다(uploadAssets).
  const newAssets = await uploadAssets(p.assets, { q, ins, del: (table, match) => call(table, "delete", { match }) });
  // 판 행.
  for (const r of p.rows) await ins("versions", { doc: a.doc, ver, ...r, session: sid });   // created_at 은 시스템 칸(저절로 붙는다) — 적지 않는다
  // 문서 행.
  const title = a.title || (existing[0] && existing[0].title) || titleOf(html) || a.doc;
  //  원본 경로는 절대경로로 적는다 — 앱이 자료의 같은 파일과 꼬리(project/<id>/…)로 맞춘다. 상대경로면 안 맞아 같은 덱이 문서 둘로 갈린다.
  const src = resolve(file);
  if (existing.length) await upd("docs", { id: existing[0].id }, { latest_ver: ver, title, source_path: src, changed_at: now, session: sid });
  else await ins("docs", { doc: a.doc, title, session: sid, latest_ver: ver, source_path: src, changed_at: now });
  //  이 판의 지문을 적어 둔다 — 앱이 자료의 파일을 이 값으로 견줘 «이 판과 같은 파일» · «이 판 뒤에 바뀐 파일» 을 가린다(경로 · 시각이 아니라 내용).
  //  안(variant)만 올릴 때는 판이 그대로라 적지 않는다. 표가 아직 없는 옛 앱 판이면 조용히 넘어간다(앱이 행에서 다시 센다).
  if (!a.variant) await ins("sources", { doc: a.doc, ver, fp: fpOf(p.rows), path: src, bytes: statSync(file).size, mtime: "", session: sid }).catch(() => {});
  //  원본이 든 프로젝트의 이름을 적어 둔다 — 세션 없이 연 앱의 홈이 「프로젝트 #번호」 가 아니라 이름으로 묶는다(그 화면은 프로젝트를 읽을 길이 없다).
  //  못 읽거나 표가 없는 옛 앱 판이면 조용히 넘어간다(올리기는 이미 끝났다).
  const pm = /(?:^|\/)project\/(\d+)\//.exec(src);
  if (pm) {
    try {
      const pid = Number(pm[1]);
      const r = await fetch(`${gw}/api/ui/v6/projects/${pid}`, { headers });
      const name = r.ok ? ((await r.json()).project || {}).name : "";
      if (name) {
        const had = await q("projects", { pid }, 1);
        if (!had.length) await ins("projects", { pid, name });
        else if (had[0].name !== name) await upd("projects", { id: had[0].id }, { name });
      }
    } catch {}
  }
  //  PDF(2.2): --pdf 로 준 것, 아니면 HTML 과 같은 이름의 .pdf 가 옆에 있고 HTML 보다 오래되지 않았을 때. 안(variant)만 올릴 때는 --pdf 로 줄 때만.
  let pdfNote = "";
  if (a["no-pdf"] !== "1") {
    let pdfPath = a.pdf ? resolve(a.pdf) : null, why = "";
    if (!pdfPath && !a.variant) {
      const sib = resolve(file).replace(/\.html?$/i, "") + ".pdf";
      if (!existsSync(sib)) why = `${basename(sib)} 가 옆에 없음`;
      else if (statSync(sib).mtimeMs + 2000 < statSync(file).mtimeMs) why = `${basename(sib)} 가 HTML 보다 오래됨(다시 만든 뒤 --pdf 로)`;
      else pdfPath = sib;
    }
    if (pdfPath) {
      try { const r = await attachPdf({ gw, headers, doc: a.doc, ver, file: pdfPath, sid }); pdfNote = ` · PDF 함께(${mb(r.bytes)}${r.newAsset ? "" : " · 이미 있던 것"})`; }
      catch (e) { console.error("⚠ PDF 를 못 붙였습니다: " + (e && e.message ? e.message : e)); pdfNote = " · PDF 못 붙임"; }
    } else if (!a.variant) pdfNote = ` · PDF 없음(${why} — 만들어 두면 함께 올라갑니다)`;
  }
  console.log(`판 ${ver} 올림 · 장 ${p.rows.filter((r) => r.kind === "slide").length}${a.variant ? ` (안 「${a.variant}」)` : ""} · 자원 ${shas.length}(새 ${newAssets})${p.alias ? " · 글꼴 별칭 걸음" : ""}${p.warnings.length ? ` · 경고 ${p.warnings.length}` : ""}${pdfNote}`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("deck-push.mjs")) {
  main().catch((e) => { console.error("실패: " + (e && e.message ? e.message : e)); process.exit(1); });
}
