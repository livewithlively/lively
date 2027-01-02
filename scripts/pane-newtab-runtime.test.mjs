#!/usr/bin/env node
// 웹 칸 새 탭 링크 → 곁칸의 새 웹 탭 — 셸(mountPanes)을 실제 크롬에 세워 끝까지 본다 (#6305)
//
//  신고(상민 2026-12-15): 데스크톱 앱 곁칸 [웹]에서 Claude 로그인을 시작해 이메일 인증을 보냈고, 같은 웹 칸의 프로톤 메일에서 «로그인»
//   버튼(새 탭 링크)을 누르니 크롬이 열려 로그인 상태가 갈라졌다. 고친 뒤의 길: 데스크톱 → 이 화면(browserNewTabs 다리) → browser-tabs
//   openNewTabRequest → 셸 곁칸(panes offOpen · openWebTabFrom) → 새 웹 탭.
//  규칙 자체는 pane-tabs.test.mjs(LT 값 · PW 소스 배선), 받기는 browser-tabs-newtab-runtime.test.mjs 가 본다. 여기는 **셸을 실제로 세워**
//  그 셋이 이어졌는지 본다(격리 리뷰 지적 — 소스 정규식으로는 듣개 · 번호 고르기 · 자리 · 켜기가 실제로 맞물리는지 모른다).
//  가짜는 셋뿐: 데스크톱 다리(livelyDesktop — 서피스 능력 + 새 탭 다리 · window.open 기록) · fetch · ResizeObserver/IntersectionObserver.
//
// 사양(엣지 표 — 행마다 단언 하나 이상):
//  S0 (배선) 곁칸의 웹 칸이 그 자리 열쇠(memKey — 세션 없는 프로젝트 칸이면 p<id>)의 탭을 겹쳐 붙였고 · 다리를 한 번 구독했다
//  S1 ★ 보던 웹 탭이 연 새 탭 링크 → 곁칸에 새 웹 탭(그 탭 바로 뒤) · 켠다 · 그 주소로 탭이 선다 · 시스템 브라우저 0
//  S2 ★ ⌘/가운데 클릭(background) 둘 — 보던 탭에 머문다(켜지 않는다) · 같은 탭에서 연 탭들 뒤에 연 순서대로
//  S3 ★ 안 보이는 탭(칸에 붙어만 있다)이 연 것 — 켜지 않고 곁칸 끝에(quiet) · 시스템 브라우저 0
//  S4 ★ 번호: 배치 · 탭 대장 · 저장된 주소에 있는 번호는 건너뛴다(쓰던 탭의 주소를 덮지 않는다)
//  S5 이 화면에 그 세션의 칸이 없다(다른 세션의 탭) → 곁칸은 그대로 · 종전대로 시스템 브라우저(window.open 한 번)
//  S6 셸을 내린 뒤 → 듣개가 떨어져 받지 않는다 → 시스템 브라우저
//  S7 화면 — 새 탭이 곁칸 탭 줄에 그 자리 · 켜짐 그대로 선다
//  S13~S17 (#7109) 기본 자리(/favicon.ico)에 그림이 없는 사이트 — 누르기 전에도 그림 · 한 번만 묻기 · 다시 들어오면 처음부터 · 사설 주소는 묻지 않기 · 답이 늦으면 기다리지 않기
//  S8 ★ 닫은 형제의 번호를 다른 탭이 다시 쓰면 그 탭은 형제가 아니다 — 같은 탭에서 다음에 연 탭은 진짜 형제 뒤에 선다(남의 탭 뒤가 아니다)
//
// fail-first(2026-12-15): 변경 전 panes.ts(PANES_SRC — git show HEAD)로 돌리면 S1~S4 · S7 이 빨갛다(듣개가 없어 시스템 브라우저로 간다).
//  quiet 를 빼면 S3, 형제 순서를 빼면 S2, 저장 주소 건너뛰기를 빼면 S4 가 빨갛다(PANES_SRC · PANE_TABS_SRC 로 변형본을 물려 확인).
//  형제를 칸 번호로 기억하던 판(de4eee2a8)은 S8 이 빨갛다 — 다시 쓰인 번호의 남의 탭 뒤(곁칸 끝)에 섰다.
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 새 탭 링크 셸 런타임 검증 미실행"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "20-dashboard.css", "40-v2.css", "42-v2-dock.css", "42-v2-panes.css", "45-v2-side-swap.css", "49-v2-ctx.css", "50-mobile.css"]
  .map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);

//  변형본 물리기(fail-first) — PANES_SRC · PANE_TABS_SRC 를 주면 그 파일의 글을 원래 자리의 모듈로 싣는다(원본 파일은 건드리지 않는다).
const swap = Object.entries({ "web/v2/panes.ts": process.env.PANES_SRC, "web/lib/pane-tabs.ts": process.env.PANE_TABS_SRC }).filter(([, alt]) => !!alt);
const plugins = swap.length ? [{
  name: "swap",
  setup(b) {
    for (const [rel, alt] of swap) {
      const abs = path.join(ROOT, rel);
      b.onLoad({ filter: new RegExp("^" + abs.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") }, () => ({ contents: readFileSync(alt, "utf8"), loader: "ts", resolveDir: path.dirname(abs) }));
    }
  },
}] : [];

const bundle = (await build({
  stdin: { contents: "export { mountPanes } from './web/v2/panes.ts'; export * as BT from './web/v2/browser-tabs.ts'; export * as SI from './web/v2/site-icons.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "PN", write: false, platform: "browser", target: "es2020", logLevel: "silent",
  plugins,
})).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const waitFor = async (fn, ms = 3000) => { const t0 = performance.now(); while (performance.now() - t0 < ms) { try { if (fn()) return true; } catch (_) { /* 아직 */ } await sleep(20); } return false; };
  const SRC = document.getElementById("pfsrc").textContent;
  const LAYOUT = "lively_panes_layout_v2";
  //  ⚠ 헤드리스의 가상 시간(--virtual-time-budget)에서는 requestAnimationFrame 이 어느 순간부터 안 돈다(실측 2026-12-15: 탭을 바꾼 뒤 500ms 동안 0회).
  //   웹 칸 탭의 «겹쳐 보이는 중(docked)» 은 매 틀(frame) 에서 정해지므로, 틀을 타이머로 돌린다(제품 코드는 그대로 — 앱 창은 틀이 돈다).
  window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  //  데스크톱 다리 흉내 — 서피스 능력(웹 칸 = webview) + 새 탭 다리. window.open 은 부른 인자만 적는다(시스템 브라우저로 간 것).
  window.__subs = 0; window.__cb = null; window.__opened = [];
  window.open = function () { window.__opened.push([].slice.call(arguments)); return null; };
  window.livelyDesktop = { browserSurface: { version: 1 }, browserNewTabs: { subscribe(cb) { window.__subs++; window.__cb = cb; return () => {}; } } };
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  window.fetch = async (url) => {
    const u = new URL(url, "http://x/");
    if (u.pathname === "/api/ui/apps") return J({ apps: [] });
    if (u.pathname === "/api/ui/site-icon") { (window.__asked ||= []).push(u.search); return J({ icon: u.searchParams.get("host") === "nothing.example" ? null : window.__siteIcon }); }
    if (/\/apps$/.test(u.pathname)) return J({ apps: [] });
    const mm = /\/projects\/(\d+)(\/.*)?$/.exec(u.pathname);
    if (mm && mm[2] === "/files") return J({ items: [] });
    if (mm && !mm[2]) return J({ project: { id: Number(mm[1]), name: "P", status_category: "started" } });
    return J({ error: "no" }, 404);
  };
  localStorage.setItem("lively_ui_token", "t");
  window.ResizeObserver = class { constructor(cb) { this.cb = cb; } observe() {} unobserve() {} disconnect() {} };
  window.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(e) { setTimeout(() => this.cb([{ target: e, isIntersecting: true }]), 0); } unobserve() {} disconnect() {} };

  const lay = { main: ["sessions"], side: ["files", "web", "knowledge"], bottom: [], act: { main: "sessions", side: "web", bottom: null }, sideOn: true, bottomOn: false, pin: [] };
  localStorage.setItem(LAYOUT, JSON.stringify({ last: lay, p: { 7: lay }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));
  const host = document.createElement("div");
  host.id = "app"; host.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;display:flex;flex-direction:column;background:var(--bg)";
  document.body.append(host);
  const PN = (new Function(SRC + "\n;return PN;"))();
  const BT = PN.BT;
  const mount = () => PN.mountPanes(host, { id: 7, detail: { project: { id: 7, name: "P" } }, data: () => ({ projects: [{ id: 7, name: "P" }], sessions: [], loadedAt: Date.now() }), sessionId: null, onOpenDrawer: () => {}, onCloseDrawer: () => {} });
  const handle = mount();
  const store = () => JSON.parse(localStorage.getItem(LAYOUT) || "null");
  const side = () => store().p[7].side;
  const act = () => store().p[7].act.side;
  const strip = () => [...document.querySelectorAll('#app .pn-pane[data-zone="side"] .pn-tabwrap')].map((w) => [w.dataset.tab, w.querySelector(".pn-tab")?.getAttribute("aria-selected") === "true"]);
  const MEM = "p7";                                   // 세션 없는 프로젝트 칸의 memKey — 첫 웹 칸의 탭 열쇠
  const take = () => window.__opened.splice(0);
  try {
    await waitFor(() => BT.getTab(MEM) && BT.getTab(MEM).mode === "docked", 4000);
    const t1 = BT.getTab(MEM);
    R.s0 = { tab: !!t1, mode: t1 && t1.mode, subs: window.__subs, hasCb: typeof window.__cb === "function", side: side(), act: act() };
    t1.view.getWebContentsId = () => 77;            // 붙은 게스트 흉내 — 데스크톱이 주는 guest 와 같은 값

    // S1 보던 탭이 연 새 탭 링크
    window.__cb({ guest: 77, url: "https://claude.ai/magic-link#x" });
    await sleep(150);
    const t2 = BT.getTab(MEM + "#2");
    R.s1 = { side: side(), act: act(), url: t2 && t2.url, opened: take() };
    R.s7 = strip();

    // S2 보던 탭으로 돌아와 ⌘/가운데 클릭 둘
    document.querySelector('#app .pn-pane[data-zone="side"] .pn-tabwrap[data-tab="web"] .pn-tab').click();
    await waitFor(() => BT.getTab(MEM).mode === "docked" && act() === "web", 3000);
    R.s2pre = { act: act(), mode: BT.getTab(MEM).mode, hidden2: BT.getTab(MEM + "#2")?.mode };
    window.__cb({ guest: 77, url: "https://a.example/1", background: true });
    await sleep(80);
    window.__cb({ guest: 77, url: "https://a.example/2", background: true });
    await sleep(150);
    R.s2 = { side: side(), act: act(), urls: [BT.getTab(MEM + "#3")?.url, BT.getTab(MEM + "#4")?.url], opened: take() };

    // S3 안 보이는 탭(web#2 — 칸에 붙어 있지만 안 켜졌다)이 연 것
    const t2b = BT.getTab(MEM + "#2");
    R.s3pre = { mode: t2b && t2b.mode, anchored: !!(t2b && t2b.anchor) };
    t2b.view.getWebContentsId = () => 78;
    window.__cb({ guest: 78, url: "https://a.example/quiet" });
    await sleep(150);
    R.s3 = { side: side(), act: act(), url: BT.getTab(MEM + "#5")?.url, opened: take() };

    // S4 저장된 주소가 있는 번호(6)는 건너뛴다
    BT.rememberUrl(MEM + "#6", "https://seeded.example/");
    window.__cb({ guest: 77, url: "https://a.example/skip" });
    await sleep(150);
    R.s4 = { side: side(), act: act(), six: BT.getTab(MEM + "#6")?.url || null, seven: BT.getTab(MEM + "#7")?.url || null, stored6: BT.storedUrls()[MEM + "#6"] || null, opened: take() };

    // S8 닫은 형제(web#3)의 번호를 다른 탭이 다시 쓴다
    document.querySelector('#app .pn-pane[data-zone="side"] .pn-tabwrap[data-tab="web#3"] .pn-tab-x').click();
    await sleep(100);
    BT.destroyTab(MEM + "#3", true);                 // 시간이 지나 탭이 내려가고 주소도 잊혔다 — 번호 3 이 빈다
    window.__cb({ guest: 78, url: "https://a.example/reuse" });   // 숨은 탭(web#2)이 연 것 — quiet · 번호 3 을 다시 쓴다
    await sleep(150);
    R.s8a = { side: side(), act: act(), url: BT.getTab(MEM + "#3")?.url };
    document.querySelector('#app .pn-pane[data-zone="side"] .pn-tabwrap[data-tab="web"] .pn-tab').click();
    await waitFor(() => BT.getTab(MEM).mode === "docked" && act() === "web", 3000);
    window.__cb({ guest: 77, url: "https://a.example/after-reuse" });
    await sleep(150);
    R.s8 = { side: side(), act: act(), url: BT.getTab(MEM + "#8")?.url, opened: take() };

    // S5 다른 세션의 탭이 연 것 — 이 화면에 그 칸이 없다
    const before5 = JSON.stringify(side());
    const tx = BT.ensureTab("box-other-0001", "about:blank");
    tx.view.getWebContentsId = () => 79;
    window.__cb({ guest: 79, url: "https://a.example/out" });
    await sleep(100);
    R.s5 = { same: JSON.stringify(side()) === before5, opened: take() };

    // #7010 같은 사이트의 다른 페이지를 클릭 전부터 구별한다. 절전용 빈 문서는 실제 페이지가 아니다.
    const label = (n) => {
      const b = host.querySelector('[data-tab="web#' + n + '"] .pn-tab');
      return [b?.getAttribute("aria-label"), b?.querySelector("img.pn-tab-fav")?.getAttribute("src")];
    };
    const icon = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
    const report = (tab, title) => {
      tab.view.dispatchEvent(Object.assign(new Event("page-title-updated"), { title }));
      tab.view.dispatchEvent(Object.assign(new Event("page-favicon-updated"), { favicons: [icon] }));
    };
    const bg = BT.getTab(MEM + "#4");
    report(bg, "전체공지");
    R.background = label(4);
    report(t2, "로그인");
    t2.asleep = t2.url;
    t2.view.getURL = t2.view.getTitle = () => "about:blank";
    t2.view.dispatchEvent(new Event("did-navigate"));
    t2.view.dispatchEvent(Object.assign(new Event("page-title-updated"), { title: "about:blank" }));
    t2.view.dispatchEvent(Object.assign(new Event("page-favicon-updated"), { favicons: [] }));
    R.asleep = label(2);

    // S6 셸을 내린 뒤
    handle.destroy();
    await sleep(50);
    window.__cb({ guest: 77, url: "https://a.example/after" });
    await sleep(50);
    R.s6 = { opened: take() };
    BT.destroyTab(MEM + "#5");
    BT.rememberUrl(MEM + "#5", "https://www.stored.example/a");
    BT.rememberUrl(MEM + "#2", t2.url);
    BT.destroyTab(MEM + "#2");
    const again = mount();
    R.restored = { live: label(4), saved: label(5), evicted: label(2), lazy: !BT.getTab(MEM + "#5") && !BT.getTab(MEM + "#2") && !bg.anchor, icon };
    report(BT.ensureTab("other#4", bg.url), "다른 세션");
    R.isolated = label(4);
    again.destroy();
    BT.rememberUrl(MEM + "#2", "https://new.example/");
    const changed = mount();
    R.changed = label(2);
    changed.destroy();

    // #7109 기본 자리(/favicon.ico)에 그림이 없는 사이트 — 누르기 전에도 그림이 선다. 다시 들어오면 묻지 않고 처음부터 보인다.
    const pen = document.createElement("canvas"); pen.width = pen.height = 64; pen.getContext("2d").fillRect(0, 0, 64, 64);
    window.__siteIcon = pen.toDataURL("image/png");
    localStorage.removeItem("lv:site-icons"); window.__asked = [];
    BT.rememberUrl(MEM + "#4", "https://same.example/a"); BT.rememberUrl(MEM + "#5", "https://same.example/b?token=secret"); BT.rememberUrl(MEM + "#2", "https://nothing.example/");
    BT.destroyTab(MEM + "#4");
    const cold = mount();
    const first = label(5)[1];
    await waitFor(() => /^data:image\/png/.test(label(5)[1] || "") && /^data:image\/png/.test(label(4)[1] || "") && window.__asked.length >= 2, 8000);
    await sleep(100);
    R.cold = { first, four: (label(4)[1] || "").slice(0, 15), five: (label(5)[1] || "").slice(0, 15), none: label(2)[1] ?? null, asked: window.__asked.filter((q) => /same|nothing/.test(q)).sort(),   /* 앞 장면의 탭이 늦게 물은 것은 뺀다 */ lazy: !BT.getTab(MEM + "#4") && !BT.getTab(MEM + "#5"),
      strip: !!host.querySelector('.wts-tab[data-tab="web#5"] img[src^="data:image/png"]') };
    cold.destroy();
    window.__asked = [];
    const warm = mount();
    R.warm = { five: (label(5)[1] || "").slice(0, 15), asked: window.__asked.length, size: localStorage.getItem("lv:site-icons").length };
    warm.destroy();
    window.__asked = [];
    PN.SI.askWhenSlow({ complete: false }, "https://slow.example/favicon.ico"); PN.SI.askWhenSlow({ complete: true }, "https://quick.example/favicon.ico");
    await sleep(1700);
    R.slow = window.__asked.filter((q) => /slow|quick/.test(q));
    const G = PN.SI.guessedHost;
    R.hosts = [G("https://mail.google.com/favicon.ico"), G("http://127.0.0.1:5000/favicon.ico"), G("https://10.0.0.4/favicon.ico"), G("https://nas.local/favicon.ico"), G("http://localhost/favicon.ico"), G("https://cdn.example/x/favicon.ico"), G("data:image/png;base64,AA")];
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="pfsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, copy: CSS, prefix: "pane-newtab-", virtualTimeBudget: 60000, args: ["--window-size=1600,900"] });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const J = (v) => JSON.stringify(v);
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — 실제 ${J(got)}`); } };
if (R.fatal || R.err) { fail++; console.error(`FAIL  장면이 던졌다 — ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
const OUT = (url) => [[url, "_blank", "noopener"]];
//  곁칸 배치는 셸이 기본 앱(콘솔 · 할 일 등)을 앞에 세우므로 처음 배치(S0)를 기준으로 기대값을 만든다.
const ins = (list, after, key) => { const i = list.indexOf(after); return [...list.slice(0, i + 1), key, ...list.slice(i + 1)]; };
const base = (R.s0 && R.s0.side) || [];
const e1 = ins(base, "web", "web#2");
const e2 = ins(ins(e1, "web#2", "web#3"), "web#3", "web#4");
const e3 = [...e2, "web#5"];
const e4 = ins(e3, "web#4", "web#7");

check(R.s0 && R.s0.tab && R.s0.mode === "docked" && R.s0.subs === 1 && R.s0.hasCb && base.includes("web") && !base.some((k) => /^web#/.test(k)) && R.s0.act === "web",
  "S0 (배선) 곁칸 웹 칸이 p7 탭을 겹쳐 붙였고(docked) · 다리를 한 번 구독했다 — 아래 행들이 헛돌지 않는다", R.s0);
check(R.s1 && J(R.s1.side) === J(e1) && R.s1.act === "web#2" && R.s1.url === "https://claude.ai/magic-link#x" && R.s1.opened.length === 0,
  "S1 ★ 보던 웹 탭이 연 새 탭 링크 → 그 탭 바로 뒤에 새 웹 탭 · 켠다 · 그 주소로 선다 · 크롬(시스템 브라우저) 0", { got: R.s1, want: e1 });
check(R.s7 && J(R.s7) === J(e1.map((k) => [k, k === "web#2"])), "S7 화면 — 곁칸 탭 줄에 새 탭이 그 자리 · 켜짐으로 선다", R.s7);
check(R.s2pre && R.s2pre.act === "web" && R.s2pre.mode === "docked", "S2 (전제) 보던 탭(web)으로 돌아왔다 — 그 탭이 다시 겹쳐 보인다", R.s2pre);
check(R.s2 && J(R.s2.side) === J(e2) && R.s2.act === "web" && J(R.s2.urls) === J(["https://a.example/1", "https://a.example/2"]) && R.s2.opened.length === 0,
  "S2 ★ ⌘/가운데 클릭 둘 — 보던 탭에 머물고(켜지 않는다) · 같은 탭에서 연 탭들 뒤에 연 순서대로 선다", { got: R.s2, want: e2 });
check(R.s3pre && R.s3pre.anchored && R.s3pre.mode !== "docked", "S3 (전제) web#2 는 칸에 붙어 있지만 안 보인다", R.s3pre);
check(R.s3 && J(R.s3.side) === J(e3) && R.s3.act === "web" && R.s3.url === "https://a.example/quiet" && R.s3.opened.length === 0,
  "S3 ★ 안 보이는 탭이 연 것 — 켜지 않고 곁칸 끝에(보던 페이지를 뺏지 않는다) · 크롬 0", { got: R.s3, want: e3 });
check(R.s4 && R.s4.six === null && R.s4.stored6 === "https://seeded.example/" && R.s4.seven === "https://a.example/skip" && J(R.s4.side) === J(e4) && R.s4.act === "web#7" && R.s4.opened.length === 0,
  "S4 ★ 저장된 주소가 있는 번호(6)는 건너뛰고 7 로 · 6 의 주소는 그대로 · 같은 탭에서 연 탭들 뒤에", { got: R.s4, want: e4 });
const e8a = [...e4.filter((k) => k !== "web#3"), "web#3"];
const e8 = ins(e8a, "web#7", "web#8");
check(R.s8a && J(R.s8a.side) === J(e8a) && R.s8a.act === "web#7" && R.s8a.url === "https://a.example/reuse",
  "S8 (전제) 닫은 web#3 의 번호를 숨은 탭이 연 새 탭이 다시 썼다(끝에 · 안 켬)", { got: R.s8a, want: e8a });
check(R.s8 && J(R.s8.side) === J(e8) && R.s8.act === "web#8" && R.s8.url === "https://a.example/after-reuse" && R.s8.opened.length === 0,
  "S8 ★ 다시 쓰인 번호의 남의 탭은 형제가 아니다 — 같은 탭에서 다음에 연 탭은 진짜 형제(web#7) 뒤에 선다", { got: R.s8, want: e8 });
check(R.s5 && R.s5.same && J(R.s5.opened) === J(OUT("https://a.example/out")),
  "S5 이 화면에 그 세션의 칸이 없다 → 곁칸 그대로 · 종전대로 시스템 브라우저 한 번", R.s5);
check(R.s6 && J(R.s6.opened) === J(OUT("https://a.example/after")), "S6 셸을 내린 뒤에는 받지 않는다 → 시스템 브라우저", R.s6);
const hasLabel = (pair, name) => pair?.[0] === name && pair[1] === R.restored?.icon;
check(hasLabel(R.background, "전체공지"), "S9 켜지 않은 탭의 제목과 아이콘이 도착하면 갱신한다", R.background);
check(hasLabel(R.asleep, "로그인"), "S10 절전용 빈 문서가 탭 정보를 지우지 않는다", R.asleep);
check(R.restored?.lazy && hasLabel(R.restored.live, "전체공지") && hasLabel(R.restored.evicted, "로그인")
  && J(R.restored.saved) === J(["stored.example", "https://www.stored.example/favicon.ico"]),
  "S11 다시 들어오면 페이지를 열지 않고 탭마다 제목과 파비콘을 복원한다", R.restored);
check(hasLabel(R.isolated, "전체공지") && J(R.changed) === J(["new.example", "https://new.example/favicon.ico"]),
  "S12 다른 세션의 같은 번호나 바뀐 주소에 이전 제목을 쓰지 않는다", [R.isolated, R.changed]);
check(R.cold?.first === "https://same.example/favicon.ico" && R.cold.four === "data:image/png;" && R.cold.five === "data:image/png;" && R.cold.strip && R.cold.lazy,
  "S13 ★ 기본 자리에 그림이 없는 사이트도 누르기 전에 그림이 선다(페이지는 열지 않는다)", R.cold);
check(R.cold?.none === null && J(R.cold.asked) === J(["?host=nothing.example", "?host=same.example"]), "S14 같은 사이트는 한 번만, 호스트 이름만 묻는다. 없다는 답이면 종류 아이콘으로 선다", R.cold);
check(R.warm?.five === "data:image/png;" && R.warm.asked === 0 && R.warm.size < 4000, "S15 ★ 다시 들어오면 묻지 않고 첫 그리기부터 그림이 선다", R.warm);
check(J(R.slow) === J(["?host=slow.example"]), "S17 답이 늦은 사이트는 기다리지 않고 묻는다. 그림이 이미 뜬 사이트는 묻지 않는다", R.slow);
check(J(R.hosts) === J(["mail.google.com", "", "", "", "", "", ""]), "S16 사설 주소와 페이지가 알린 그림은 묻지 않는다", R.hosts);
check(!R.pageErrors || R.pageErrors.length === 0, "페이지 오류 없음", R.pageErrors);

console.log(fail ? `\n${fail}건 실패 · ${pass}건 통과` : `\n${pass}건 통과`);
process.exit(fail ? 1 : 0);
