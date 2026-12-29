#!/usr/bin/env node
// 우리 화면 링크는 곁칸 **웹 칸에 싣지 않는다** — 셸(mountPanes)을 실제 크롬에 세워 링크를 눌러 본다(원준 2026-12-06).
//
//  원준: «파일을 만든 다음에 링크로 주는데 이거 누르면 우측 곁칸에 웹 브라우저에 내 앱이 또 뜨거든? 그럼 앱 안 앱이 뜸 …
//        그 경로 누르면 웹 형태로 우측 곁칸에서 띄우는게 아니라 반드시 자료나 지식이나 뭐 암튼 그런식으로 곁칸에 띄우게».
//  판정(lib/ui-link ourLinkPlan)은 ui-pane-link.test.mjs 가 값 표로 본다. 여기는 **셸을 세워** 판정이 칸까지 이어졌는지 본다 —
//   대화창 링크(PANE_LINK_EVENT) · 터미널 알림 두 가지(postMessage open-in-pane · open-file-in-pane) 세 입구 모두.
//  가짜는 fetch · ResizeObserver · IntersectionObserver · window.open 넷. 부품 · 셸 · CSS 는 제품 그대로.
//  ⚠ http 로 싣는다(serve) — file:// 문서에선 링크가 http(s) 가 아니라 판정이 «우리 화면 아님» 으로 빠진다.
//
// 사양(엣지 표 — 행마다 단언 하나 이상. 「웹 없음」 = 곁칸에 웹 탭이 안 생기고 웹 칸 주소 기억도 안 남는다):
//  L1 대화창 · 이 곁칸 프로젝트의 파일 링크             → [자료] + 뷰어(프로젝트 자료 API) · 웹 없음 · handled
//  L2 대화창 · 남의 프로젝트 파일 링크                   → 뷰어가 공유 폴더 자리를 직접 읽는다(browse API · 내용이 보인다) · 웹 없음
//  L2b 같은 남의 프로젝트 파일을 또 누른다                 → 그 뷰어 탭을 켠다(기억을 안 하는 자리라 탭이 하나씩 늘던 것 — 리뷰 지적)
//  L3 대화창 · 이 곁칸 프로젝트의 폴더 링크               → [자료] 칸이 그 폴더로(칸이 없어도 세워서) · 웹 없음
//  L4 대화창 · 지식 링크                                 → 곁칸에 그 문서의 [지식 문서] 탭(#5577) · 웹 없음
//  L5 터미널 open-in-pane · 남의 프로젝트 파일 링크        → 받았다고 답하고 뷰어(browse) · 웹 없음
//  L6 터미널 open-file-in-pane · 남의 프로젝트 경로        → handled:true 로 답하고 뷰어(browse) — 종전엔 false 라 터미널이 #/f 를 웹 칸에 실었다
//  L7 대화창 · 개인 폴더 파일                             → 뷰어(browse root=personal) · 웹 없음
//  L8 대화창 · 남의 프로젝트 폴더(곁칸이 못 여는 우리 화면) → 브라우저면 새 탭 하나(곁칸 웹 칸 아님) · 웹 없음
//  L9 (회귀) 미리보기 링크(/preview/<id>/ui/)              → 종전대로 웹 칸 — 고치는 중인 화면이라 웹 칸이 맞다
//  E1 페이지 오류 없음
//
//  fail-first(2026-12-06): 바꾸기 전 판(SRC_ROOT 로 6450efaf8 의 web · public 을 세움)에서 L2 · L3 · L5 · L6 · L7 · L8 빨강(웹 탭이 생긴다 ·
//   L6 은 handled:false), L1 · L4 · L9 초록(프로젝트 화면의 지식은 종전에도 [지식] 칸이었다 — 대조군).
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 우리 링크 런타임 검증 미실행"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "20-dashboard.css", "40-v2.css", "42-v2-dock.css", "42-v2-panes.css", "45-v2-side-swap.css", "49-v2-ctx.css", "50-mobile.css"]
  .map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "export { mountPanes } from './web/v2/panes.ts'; export { PANE_LINK_EVENT, uiPaneLink, webPaneLink } from './web/lib/ui-link.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "PN", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const waitFor = async (fn, ms = 3000) => { const t0 = performance.now(); while (performance.now() - t0 < ms) { try { if (fn()) return true; } catch (_) { /* 아직 */ } await sleep(20); } return false; };
  const SRC = document.getElementById("pfsrc").textContent;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const O = location.origin;
  const enc = encodeURIComponent;
  // 가짜 서버 — 이 곁칸 프로젝트(7)의 자료 · 그 밖의 자리(browse) · 지식 하나
  const FS = { "docs": "dir", "docs/inner.txt": "file", "notes.txt": "file" };
  const kids = (dir) => Object.keys(FS).filter((p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") === dir);
  const BROWSE = { "shared:project/99/other.txt": "남의-프로젝트-글", "personal:memo/mine.txt": "내-개인-글" };
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const T = (s) => new Response(s, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "content-length": String(new Blob([s]).size) } });
  window.__fetched = [];
  window.fetch = async (url, init) => {
    const u = new URL(url, location.href);
    window.__fetched.push(u.pathname + u.search);
    if (u.pathname === "/api/ui/apps") return J({ apps: [] });
    if (u.pathname === "/api/ui/terminal/browse/file") {
      const k = (u.searchParams.get("root") || "") + ":" + (u.searchParams.get("path") || "");
      return k in BROWSE ? T(BROWSE[k]) : J({ error: "no" }, 404);
    }
    const mm = /\/projects\/(\d+)(\/.*)?$/.exec(u.pathname);
    if (mm && mm[2] === "/files") { const q = u.searchParams.get("path") || ""; return J({ items: kids(q).map((p) => ({ name: p.split("/").pop(), type: FS[p], size: 5, mtime: 1000 })) }); }
    if (mm && mm[2] === "/file") { const p = u.searchParams.get("path") || ""; return FS[p] === "file" ? T("이-프로젝트-글:" + p) : J({ error: "no" }, 404); }
    if (mm && !mm[2]) return J({ project: { id: Number(mm[1]), name: "P", status_category: "started", knowledge: [{ name: "kn-a", title: "문서 A" }] } });
    if (u.pathname === "/api/ui/knowledge") return J({ entries: [] });
    const kd = /^\/api\/ui\/knowledge\/([^/]+)$/.exec(u.pathname);
    if (kd && decodeURIComponent(kd[1]) === "kn-a") return J({ knowledge: { name: "kn-a", title: "문서 A", body_md: "지식-본문-에이", updated_at: "2026-12-06T00:00:00Z" } });
    return J({ error: "no" }, 404);
  };
  window.__opened = [];
  window.open = (u) => { window.__opened.push(String(u)); return null; };
  localStorage.setItem("lively_ui_token", "t");
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(e) { setTimeout(() => this.cb([{ target: e, isIntersecting: true }]), 0); } unobserve() {} disconnect() {} };
  //  터미널 알림의 답(ack) — 같은 창이 보낸 것이라 답도 이 창으로 온다
  window.__acks = [];
  window.addEventListener("message", (e) => { const d = e.data; if (d && /:ok$/.test(String(d.type || ""))) window.__acks.push(d); });

  let handle = null, PN = null;
  const mount = async () => {
    if (handle) { try { handle.destroy(); } catch (_) { /* 이미 */ } handle = null; }
    document.getElementById("app")?.remove();
    for (const k of Object.keys(localStorage)) if (k !== "lively_ui_token") localStorage.removeItem(k);
    window.__fetched.length = 0; window.__opened.length = 0; window.__acks.length = 0;
    const host = document.createElement("div");
    host.id = "app"; host.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;display:flex;flex-direction:column;background:var(--bg)";
    document.body.append(host);
    PN = (new Function(SRC + "\n;return PN;"))();
    handle = PN.mountPanes(host, { id: 7, detail: { project: { id: 7, name: "P", knowledge: [{ name: "kn-a", title: "문서 A" }] } }, data: () => ({ projects: [{ id: 7, name: "P" }], sessions: [], loadedAt: Date.now() }), sessionId: null, onOpenDrawer: () => {}, onCloseDrawer: () => {} });
    await sleep(350);
  };
  const side = () => $('#app .pn-pane[data-zone="side"]');
  const tabNames = () => $$('#app .pn-pane[data-zone="side"] .pn-tab').map((b) => b.getAttribute("aria-label"));
  const actTab = () => $$('#app .pn-pane[data-zone="side"] .pn-tab').find((b) => b.getAttribute("aria-selected") === "true")?.getAttribute("aria-label") || null;
  // #7010 웹 탭의 이름은 사이트마다 다르다. 탭 종류는 슬롯으로 세고 제목은 별도로 검증한다.
  const webTabs = () => $$('#app .pn-pane[data-zone="side"] .pn-tabwrap').filter((w) => /^web(?:#\d+)?$/.test(w.dataset.tab)).length;
  //  웹 칸 주소 기억(panes-parts WEB_URL_KEY) — 웹 칸에 실었으면 슬롯마다 그 주소가 남는다
  const webMem = () => Object.keys(JSON.parse(localStorage.getItem("pn_web_url") || "{}") || {}).length;
  const sideText = () => (side() ? side().textContent : "");
  //  대화창의 링크 누르기 — chat-view 와 같은 판정으로 detail 을 만들어 곁칸 안(wrap)에서 띄운다
  const chatClick = (href) => {
    const link = PN.uiPaneLink(href, location.href) || PN.webPaneLink(href, location.href);
    const detail = { link, handled: false };
    const a = document.createElement("a");
    const wrap = $("#app .pn-wrap");
    wrap.append(a);
    a.dispatchEvent(new CustomEvent(PN.PANE_LINK_EVENT, { bubbles: true, detail }));
    a.remove();
    return { linked: !!link, kind: link ? link.kind : null, handled: detail.handled };
  };
  const snap = (extra = {}) => ({ tabs: tabNames(), act: actTab(), web: webTabs(), webMem: webMem(), opened: [...window.__opened], ...extra });

  try {
    // L1 — 이 곁칸 프로젝트의 파일
    await mount();
    const c1 = chatClick(O + "/#/f?root=shared&path=" + enc("project/7/notes.txt"));
    await waitFor(() => /이-프로젝트-글:notes\.txt/.test(sideText()));
    R.L1 = snap({ ...c1, text: /이-프로젝트-글:notes\.txt/.test(sideText()) });

    // L2 — 남의 프로젝트 파일
    await mount();
    const c2 = chatClick(O + "/#/f?root=shared&path=" + enc("project/99/other.txt"));
    await waitFor(() => /남의-프로젝트-글/.test(sideText()));
    R.L2 = snap({ ...c2, text: /남의-프로젝트-글/.test(sideText()), browse: window.__fetched.some((f) => f === "/api/ui/terminal/browse/file?root=shared&path=" + enc("project/99/other.txt")) });
    //  L2b — 같은 링크를 두 번 더 누르면 그 뷰어 탭을 다시 켠다(탭이 늘지 않는다)
    for (let k = 0; k < 2; k++) { chatClick(O + "/#/f?root=shared&path=" + enc("project/99/other.txt")); await sleep(200); }
    R.L2b = snap({ viewers: tabNames().filter((n) => n === "other.txt").length });

    // L3 — 이 곁칸 프로젝트의 폴더(자료 칸을 닫아 둔 뒤 — 칸을 세우는 길까지)
    await mount();
    const xFiles = $$('#app .pn-pane[data-zone="side"] .pn-tab').find((b) => b.getAttribute("aria-label") === "자료");
    xFiles?.parentElement?.querySelector(".pn-tab-x")?.click(); await sleep(150);
    const hadFiles = tabNames().includes("자료");
    const c3 = chatClick(O + "/#/f?root=shared&path=" + enc("project/7/docs"));
    await waitFor(() => $$('#app .pn-pane[data-zone="side"] [data-fp]').some((n) => n.dataset.fp === "docs/inner.txt"));
    R.L3 = snap({ ...c3, hadFiles, inDocs: $$('#app .pn-pane[data-zone="side"] [data-fp]').some((n) => n.dataset.fp === "docs/inner.txt") });

    // L4 — 지식
    await mount();
    const c4 = chatClick(O + "/#/k/kn-a");
    await waitFor(() => /지식-본문-에이/.test(sideText()));
    R.L4 = snap({ ...c4, text: /지식-본문-에이/.test(sideText()) });

    // L5 — 터미널 open-in-pane · 남의 프로젝트 파일
    await mount();
    window.postMessage({ type: "lively:open-in-pane", url: O + "/#/f?root=shared&path=" + enc("project/99/other.txt") }, O);
    await waitFor(() => /남의-프로젝트-글/.test(sideText()));
    R.L5 = snap({ acks: window.__acks.map((a) => a.type), text: /남의-프로젝트-글/.test(sideText()) });

    // L6 — 터미널 open-file-in-pane · 남의 프로젝트 경로
    await mount();
    window.postMessage({ type: "lively:open-file-in-pane", path: "/Users/u/workspace/project/99/other.txt", target: { kind: "project", id: 99, rel: "other.txt" } }, O);
    await waitFor(() => /남의-프로젝트-글/.test(sideText()));
    R.L6 = snap({ acks: window.__acks.map((a) => ({ type: a.type, handled: a.handled })), text: /남의-프로젝트-글/.test(sideText()) });

    // L7 — 개인 폴더 파일
    await mount();
    const c7 = chatClick(O + "/#/f?root=personal&path=" + enc("memo/mine.txt"));
    await waitFor(() => /내-개인-글/.test(sideText()));
    R.L7 = snap({ ...c7, text: /내-개인-글/.test(sideText()) });

    // L8 — 남의 프로젝트 폴더(곁칸이 못 여는 우리 화면)
    await mount();
    const c8 = chatClick(O + "/#/f?root=shared&path=" + enc("project/99/dir"));
    await sleep(300);
    R.L8 = snap({ ...c8 });

    // L9 — (회귀) 미리보기는 웹 칸
    await mount();
    const c9 = chatClick(O + "/preview/p1/ui/");
    await sleep(300);
    R.L9 = snap({ ...c9, expected: new URL(O).host });
  } catch (e) { R.err = String(e && e.stack || e); }

  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="pfsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, copy: CSS, prefix: "pane-our-link-", virtualTimeBudget: 60000, serve: true, timeoutMs: 40000, args: ["--window-size=1400,900"] });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — 실제 ${JSON.stringify(got)}`); } };
for (const k of ["err", "fatal"]) if (R[k]) { fail++; console.error(`FAIL  장면이 던졌다(${k}) — ${R[k].split("\n")[0]}`); }
const noWeb = (s) => !!s && s.web === 0 && s.webMem === 0;
const { L1, L2, L3, L4, L5, L6, L7, L8, L9 } = R;

check(noWeb(L1) && L1.handled && L1.tabs.includes("자료") && L1.text, "L1 이 곁칸 프로젝트 파일 → [자료] + 뷰어 · 웹 없음", L1);
check(noWeb(L2) && L2.handled && L2.text && L2.browse, "L2 남의 프로젝트 파일 → 뷰어가 공유 폴더 자리를 직접 읽는다 · 웹 없음", L2);
check(!!R.L2b && R.L2b.viewers === 1 && R.L2b.act === "other.txt", "L2b 같은 남의 프로젝트 파일을 또 누르면 그 뷰어 탭을 켠다(탭이 늘지 않는다)", R.L2b);
//  #5577(원준 2026-12-11 «자료탭을 삭제할 수는 없어야할듯») — 자료 탭은 × 가 없어 닫히지 않는다(hadFiles 가 참으로 남는다). 칸을 새로 세우는 길은 사라졌다.
check(noWeb(L3) && L3.handled && L3.hadFiles === true && L3.tabs.includes("자료") && L3.act === "자료" && L3.inDocs, "L3 이 곁칸 프로젝트 폴더 → [자료] 칸이 그 폴더로(자료 탭은 닫히지 않는다 #5577) · 웹 없음", L3);
//  #5577 지식은 문서마다 탭 — [지식](목록)은 그대로 있고 «문서 A» 탭이 서서 켜진다.
check(noWeb(L4) && L4.handled && L4.act === "문서 A" && L4.tabs.includes("지식") && L4.text, "L4 지식 링크 → 곁칸에 그 문서의 탭이 서서 읽는다([지식] 목록은 그대로) · 웹 없음", L4);
check(noWeb(L5) && L5.acks.includes("lively:open-in-pane:ok") && L5.text, "L5 터미널 open-in-pane 남의 프로젝트 파일 → 받았다고 답하고 뷰어 · 웹 없음", L5);
check(noWeb(L6) && L6.acks.length === 1 && L6.acks[0].handled === true && L6.text, "L6 터미널 open-file-in-pane 남의 프로젝트 경로 → handled:true · 뷰어 · 웹 없음", L6);
check(noWeb(L7) && L7.handled && L7.text, "L7 개인 폴더 파일 → 뷰어(root=personal) · 웹 없음", L7);
check(noWeb(L8) && L8.handled && L8.opened.length === 1 && /#\/f\?root=shared&path=project%2F99%2Fdir$/.test(L8.opened[0]), "L8 남의 프로젝트 폴더 → 새 탭 하나(곁칸 웹 칸 아님) · 웹 없음", L8);
check(!!L9 && L9.handled && L9.web === 1 && L9.webMem === 1 && L9.act === L9.expected, "L9 미리보기 링크는 웹 칸에서 열리고 사이트 이름이 보인다", L9);
check(Array.isArray(R.pageErrors) && R.pageErrors.length === 0, "E1 페이지 오류 없음", R.pageErrors);

console.log(fail ? `\n${fail}건 실패 · ${pass}건 통과` : `\npane-our-link: ${pass}건 통과`);
process.exit(fail ? 1 : 0);
