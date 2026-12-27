#!/usr/bin/env node
// 곁칸 «자료» 폴더 내려받기(zip) — **런타임** 회귀 테스트 (#6005, 원준 2026-12-09 «폴더안에 있는거 한 번에 다운받는 기능이 없네»)
//
// 엣지 표(사양 U):
//  U1  폴더 우클릭            → «폴더 내려받기 (zip)» → GET …/zip?path=docs&tz=<분> → <a download="docs.zip"> 한 번
//  U2  파일 하나 우클릭        → zip 행 없음(종전 «내려받기»만)
//  U3  둘 고르고 우클릭        → «2개 zip 으로 내려받기» → path 둘 · «내려받기»(파일마다)도 남는다
//  U4  빈 자리 우클릭(맨 위)   → «자료 전체 내려받기 (zip)» → path= (빈 값 = 전체)
//  U4b 빈 자리 우클릭(하위)    → «이 폴더 전체 내려받기 (zip)» → path=docs
//  U5  서버 413               → 토스트에 서버 문장 · 저장(a 클릭) 0
//  U6  받는 중에 또 누름        → 요청 하나 · «아직 받는 중» 토스트
//  W1  장치가 살아 있다(칸이 섰다 · 가짜 서버가 요청을 받았다) · W2 페이지 오류 0
//
// 왜 런타임인가: «우클릭 → 메뉴 행 → 누름 → 서버 요청 → 저장» 의 배선이 결함 자리라 소스 글자로는 안 보인다. 프로덕션 소스
//  (web/v2/panes-files.ts 를 esbuild 로 묶음)를 헤드리스 크롬에 세우고, 가짜 서버(fetch 대역)가 받은 요청과 <a download> 클릭으로 잰다.
// fail-first: `SRC_ROOT=<다른 트리>` 로 그 트리의 web/ · public/styles 를 물린다(변경 전 = `git archive HEAD web public/styles`).
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { BREATHE_URL, dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = process.env.SRC_ROOT ? path.resolve(process.env.SRC_ROOT) : ROOT;

const chrome = findChrome();
if (!chrome) {
  console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 곁칸 자료 zip 런타임 검증 미실행");
  process.exit(0);
}
const STYLES = path.join(SRC_ROOT, "public/styles");
const CSS = ["01-base.css", "03-components.css", "20-dashboard.css", "42-v2-panes.css", "49-v2-ctx.css"].map((f) => path.join(STYLES, f));
for (const f of CSS) if (!existsSync(f)) { console.error(`FAIL  스타일시트 없음: ${f}`); process.exit(1); }

const bundle = buildSync({
  stdin: { contents: "export { filesPart } from './web/v2/panes-files.ts';", resolveDir: SRC_ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "PF", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const realFetch = window.fetch.bind(window);
  const breathe = () => realFetch("__LV_BREATHE_URL__").then((r) => r.text()).catch(() => {});
  const tick = (ms) => new Promise((z) => setTimeout(z, ms));
  const sleep = async (ms) => { if (!(ms > 0)) return tick(0); for (let left = ms; left > 0; left -= 20) { await breathe(); await tick(Math.min(20, left)); } };
  const waitFor = async (fn, ms = 4000) => { const t0 = performance.now(); while (performance.now() - t0 < ms) { if (fn()) return true; await sleep(20); } return false; };
  const SRC = document.getElementById("pfsrc").textContent;
  localStorage.setItem("lively_ui_token", "t");
  localStorage.setItem("lively_pn_files_sort", "name:asc");
  localStorage.setItem("lively_pn_files_view", "list");
  localStorage.setItem("lively_pn_files_note", "0");
  const enc = (s) => new TextEncoder().encode(s);
  const FS = new Map([
    ["docs", { type: "dir", data: new Uint8Array(0), mtime: 1000 }],
    ["docs/inner.txt", { type: "file", data: enc("inner"), mtime: 1001 }],
    ["readme.md", { type: "file", data: enc("# readme"), mtime: 2000 }],
    ["notes.txt", { type: "file", data: enc("notes"), mtime: 3000 }],
  ]);
  const log = [];
  const kids = (dir) => [...FS.keys()].filter((p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") === dir);
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  let ZIP_MODE = "ok", ZIP_DELAY = 0;
  //  빈 zip(끝 레코드만) — 저장 길만 재므로 내용은 상관없다.
  const EMPTY_ZIP = new Uint8Array([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const serve = async (url, opts = {}) => {
    const u = new URL(url, "http://x/");
    const m = String(opts.method || "GET").toUpperCase();
    log.push(m + " " + decodeURIComponent(u.pathname + u.search));
    const mm = /\/projects\/(\d+)(\/.*)$/.exec(u.pathname);
    if (!mm) return J({ error: "no" }, 404);
    const route = mm[2], q = u.searchParams.get("path") || "";
    if (route === "/files") return J({ items: kids(q).map((p) => { const e = FS.get(p); return { name: p.split("/").pop(), type: e.type, size: e.data.length, mtime: e.mtime }; }) });
    if (route === "/zip") {
      if (ZIP_DELAY) await sleep(ZIP_DELAY);
      if (ZIP_MODE === "413") return J({ error: "파일이 10,000개를 넘어 한 번에 묶을 수 없어요 — 폴더를 나눠 받아 주세요" }, 413);
      const ps = u.searchParams.getAll("path");
      const nm = (ps.length === 1 ? (ps[0].split("/").pop() || "자료") : "자료") + ".zip";
      return new Response(EMPTY_ZIP, { status: 200, headers: { "content-type": "application/zip", "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(nm), "x-zip-files": "3", "x-zip-bytes": "2048" } });
    }
    return J({ error: "?" }, 404);
  };
  window.fetch = serve;
  //  저장 — <a download> 클릭을 적는다(실제로 내려받지 않는다).
  const saved = [];
  const origA = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute("download")) { saved.push({ name: this.getAttribute("download"), blob: /^blob:/.test(this.href) }); return; } return origA.call(this); };
  const ROs = new Set();
  window.ResizeObserver = class { constructor(cb) { this.cb = cb; this.els = new Set(); ROs.add(this); } observe(e) { this.els.add(e); setTimeout(() => this.els.size && this.cb([...this.els].map((t) => ({ target: t }))), 0); } unobserve(e) { this.els.delete(e); } disconnect() { this.els.clear(); ROs.delete(this); } };
  window.IntersectionObserver = class { constructor(cb) { this.cb = cb; this.dead = false; } observe(e) { setTimeout(() => { if (!this.dead) this.cb([{ target: e, isIntersecting: true }]); }, 0); } unobserve() {} disconnect() { this.dead = true; } };
  Object.defineProperty(navigator, "platform", { configurable: true, get: () => "MacIntel" });
  const PFm = (new Function(SRC + "\n;return PF;"))();
  const host = document.createElement("div");
  host.id = "host";
  host.style.cssText = "position:fixed;left:0;top:0;width:600px;height:700px;display:flex;flex-direction:column";
  document.body.append(host);
  const part = PFm.filesPart({ id: 7, dead: () => false, openFile: () => {} });
  part.root.style.cssText += ";flex:1;min-height:0;display:flex;flex-direction:column";
  host.append(part.root);
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const item = (fp) => $(`#host [data-fp="${CSS.escape(fp)}"]`);
  const ctxOn = (target) => { const r = target.getBoundingClientRect(); target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5, button: 2 })); };
  const menuLabels = () => $$(".pn-ctx .pn-ctx-i").map((b) => b.textContent.trim());
  const pick = (re) => { const b = $$(".pn-ctx .pn-ctx-i").find((x) => re.test(x.textContent.trim())); if (b) b.click(); return !!b; };
  const closeMenu = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  const zips = () => log.filter((l) => /\/zip\?/.test(l));
  const toasts = () => (document.getElementById("toasts")?.textContent || "") + " " + $$(".toast, [role=status], [role=alert]").map((n) => n.textContent).join(" ");
  const clickFp = (fp, mods = {}) => item(fp).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ...mods }));

  try {
    await waitFor(() => !!item("docs") && !!item("readme.md"));
    R.order = $$("#host [data-fp]").map((n) => n.dataset.fp);

    // U1 폴더 우클릭
    ctxOn(item("docs")); await sleep(80);
    R.u1labels = menuLabels();
    R.u1picked = pick(/^폴더 내려받기 \(zip\)$/);
    await waitFor(() => saved.length >= 1);
    R.u1 = { zips: zips().slice(), saved: saved.slice() };

    // U2 파일 하나 우클릭
    clickFp("readme.md"); await sleep(30);
    ctxOn(item("readme.md")); await sleep(80);
    R.u2labels = menuLabels();
    closeMenu(); await sleep(30);

    // U3 둘 고르고 우클릭
    clickFp("readme.md"); await sleep(20);
    clickFp("notes.txt", { metaKey: true }); await sleep(30);
    ctxOn(item("notes.txt")); await sleep(80);
    R.u3labels = menuLabels();
    const z0 = zips().length, s0 = saved.length;
    R.u3picked = pick(/^2개 zip 으로 내려받기$/);
    await waitFor(() => saved.length > s0);
    R.u3 = { zips: zips().slice(z0), saved: saved.slice(s0) };

    // U4 빈 자리 우클릭(맨 위)
    const body = $("#host .pn-fbody") || part.root;
    const z1 = zips().length, s1 = saved.length;
    const blank = document.createElement("div"); blank.style.cssText = "height:40px"; body.append(blank);
    ctxOn(blank); await sleep(80);
    R.u4labels = menuLabels();
    R.u4picked = pick(/^자료 전체 내려받기 \(zip\)$/);
    await waitFor(() => saved.length > s1);
    R.u4 = { zips: zips().slice(z1), saved: saved.slice(s1) };
    blank.remove();

    // U4b 하위 폴더에서 빈 자리
    item("docs").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }));
    await waitFor(() => !!item("docs/inner.txt"));
    const z2 = zips().length;
    const blank2 = document.createElement("div"); blank2.style.cssText = "height:40px"; ($("#host .pn-fbody") || part.root).append(blank2);
    ctxOn(blank2); await sleep(80);
    R.u4blabels = menuLabels();
    pick(/^이 폴더 전체 내려받기 \(zip\)$/);
    await waitFor(() => zips().length > z2);
    R.u4b = zips().slice(z2);
    blank2.remove();
    await waitFor(() => saved.length >= 4);

    // U5 서버 413
    ZIP_MODE = "413";
    const s3 = saved.length;
    item("docs/inner.txt") && ctxOn(item("docs/inner.txt"));
    closeMenu(); await sleep(30);
    const blank3 = document.createElement("div"); blank3.style.cssText = "height:40px"; ($("#host .pn-fbody") || part.root).append(blank3);
    ctxOn(blank3); await sleep(80);
    pick(/전체 내려받기 \(zip\)$/);
    await waitFor(() => /10,000개를 넘어/.test(toasts()));
    R.u5 = { toast: toasts(), saved: saved.length - s3 };
    blank3.remove();

    // U6 받는 중에 또 누름
    ZIP_MODE = "ok"; ZIP_DELAY = 400;
    const z4 = zips().length;
    for (let i = 0; i < 2; i++) {
      const b = document.createElement("div"); b.style.cssText = "height:40px"; ($("#host .pn-fbody") || part.root).append(b);
      ctxOn(b); await sleep(60);
      pick(/전체 내려받기 \(zip\)$/);
      await sleep(30);
      b.remove();
    }
    R.u6busy = /아직 받고 있습니다/.test(toasts());
    await sleep(800);
    R.u6 = zips().slice(z4);
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="pfsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;

if (!PAGE.includes(BREATHE_URL)) { console.error("FAIL  페이지에 숨 고르기 자리(BREATHE_URL)가 없다"); process.exit(1); }
const dom = await dumpDom(chrome, { html: PAGE, copy: CSS, prefix: "side-files-zip-", virtualTimeBudget: 30000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, why) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — ${why}`); } };
for (const k of ["fatal", "err"]) if (R[k]) check(false, `장면 오류 ${k}`, R[k].slice(0, 400));
const J = (x) => JSON.stringify(x);
const tzRe = /&tz=-?\d+$/;

check(Array.isArray(R.order) && R.order.includes("docs") && R.order.includes("readme.md"), "W1 가짜 서버 목록으로 칸이 섰다", J(R.order));
check(R.u1labels?.includes("폴더 내려받기 (zip)") && !R.u1labels.includes("내려받기"), "U1 폴더 우클릭 — «폴더 내려받기 (zip)»(파일용 «내려받기» 없음)", J(R.u1labels));
check(R.u1?.zips.length === 1 && /^GET \/api\/ui\/v6\/projects\/7\/zip\?path=docs&tz=-?\d+$/.test(R.u1.zips[0]), "U1 → GET …/zip?path=docs&tz=…", J(R.u1));
check(R.u1?.saved.length === 1 && R.u1.saved[0].name === "docs.zip" && R.u1.saved[0].blob, "U1 → <a download=\"docs.zip\"> (blob)", J(R.u1?.saved));
check(Array.isArray(R.u2labels) && R.u2labels.includes("내려받기") && !R.u2labels.some((s) => /zip/.test(s)), "U2 파일 하나 — zip 행 없음 · 종전 «내려받기»", J(R.u2labels));
check(R.u3labels?.includes("2개 zip 으로 내려받기") && R.u3labels.includes("내려받기"), "U3 둘 — «2개 zip 으로 내려받기» + 파일마다 «내려받기»", J(R.u3labels));
check(R.u3?.zips.length === 1 && /path=readme\.md/.test(R.u3.zips[0]) && /path=notes\.txt/.test(R.u3.zips[0]) && tzRe.test(R.u3.zips[0]), "U3 → path 둘", J(R.u3));
check(R.u4labels?.includes("자료 전체 내려받기 (zip)"), "U4 빈 자리(맨 위) — «자료 전체 내려받기 (zip)»", J(R.u4labels));
check(R.u4?.zips.length === 1 && /\/zip\?path=&tz=/.test(R.u4.zips[0]) && R.u4.saved.length === 1, "U4 → path= (전체)", J(R.u4));
check(R.u4blabels?.includes("이 폴더 전체 내려받기 (zip)"), "U4b 빈 자리(하위) — «이 폴더 전체 내려받기 (zip)»", J(R.u4blabels));
check(Array.isArray(R.u4b) && R.u4b.length === 1 && /\/zip\?path=docs&tz=/.test(R.u4b[0]), "U4b → path=docs", J(R.u4b));
check(R.u5 && /10,000개를 넘어/.test(R.u5.toast) && R.u5.saved === 0, "U5 413 — 서버 문장을 토스트로 · 저장 0", J(R.u5));
check(Array.isArray(R.u6) && R.u6.length === 1 && R.u6busy, "U6 받는 중에 또 눌러도 요청 하나 · «아직 받는 중»", J({ u6: R.u6, busy: R.u6busy }));
check(Array.isArray(R.pageErrors) && R.pageErrors.length === 0, "W2 페이지 오류 0", J(R.pageErrors));

console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
