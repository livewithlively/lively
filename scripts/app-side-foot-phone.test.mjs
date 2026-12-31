#!/usr/bin/env node
// 앱 사이드바의 발치 · 좁은 폭의 ☰ (#4632) — 사이드바는 발치까지 그 앱의 것이고, ☰ 는 그 앱의 사이드바만 연다 — 런타임 회귀 테스트.
//
// 원준 2026-10-19 — 「자료 · 분류체계 · 세션 이력 발치의 홈 도크를 뺄까요?」 «ㅇㅇ» · 「폰에서 사이드바 없는 앱의 ☰ 가 홈 목록을 여는데 둘까요?」 «아니 각자 앱 사이드바로.»
//  (그 전 결정 2026-10-17 «사이드바 내용까지가 하나의 앱이야. 한 앱을 실행했는데 다른 앱의 사이드바가 계속 떠있거나, 홈의 사이드바가 떠있는 경우는 없어야한다».)
//  종전엔 자료 · 분류체계 · 세션 이력 발치에 구역 도크(지난 세션 · 휴지통 · 외부 앱 연결)가 붙었고, 좁은 폭에서 사이드바 없는 앱의 ☰ 가 구역 목록(대개 홈)을 열었다.
//  누가 사이드바를 갖나는 side-owner.test.mjs, 앱빌더 사이드바 본문은 builder-side-runtime.test.mjs 가 잰다.
//
// 엣지 표(스크래치패드 spec-side-foot-phone.md):
//  F1~F4 자료 · 분류체계 · 세션 이력 · 앱빌더 — 구역 도크 없음(세션 이력 「세션 목록」 · 앱빌더 「앱 찾기」 는 그 앱의 문이라 남는다)
//  F8 분류 편집(#6689) — 위키 구역의 화면이다 · [완료] 로 위키에 돌아간다(위키를 끄면 없다) · 고치고 돌아온 위키는 새로고침 없이 새 이름을 보인다
//  F9 분류가 0개인 워크스페이스(#6689) — 위키 사이드바에 [편집] 이 선다
//  F5 구역 넷 — 도크 없음(#5568 · 종전엔 도크 셋 그대로) · F6 레일 숨김 — 앱 사이드바에 [앱] · [나] 줄 · 도크 없음 · F7 보이는 게 없는 발치는 자리를 안 차지한다
//  P1~P8 좁은 폭 ☰ — 사이드바 없는 앱은 ☰ 없음 · 어떤 길로도 서랍 안 열림 · 넓은 폭 단추는 그대로 · 문턱 넘나들기 · 열린 서랍 닫기 · 폰 탭 바 · setSide 부재
//  W 셸 배선 — main.ts 가 사이드바 주인으로 setSide 를 부른다
//
// fail-first: `SRC_ROOT=<다른 트리>` 로 그 트리의 web/ · public/styles 를 물린다(이 변경 전 origin/main 에서 F1~F3 · F6 · P1 · P4~P6 이 빨갛다).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome } from "./headless-chrome.mjs";
import { livelyAlias } from "./app-ui-load.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = process.env.SRC_ROOT ? path.resolve(process.env.SRC_ROOT) : ROOT;
const WEB = path.join(SRC_ROOT, "web"), STYLES = path.join(SRC_ROOT, "public/styles");

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL  ${n} — ${why}`); };
const check = (cond, n, why = "") => (cond ? ok(n) : bad(n, why));
const same = (got, want, n) => { const a = JSON.stringify(got), b = JSON.stringify(want); return a === b ? ok(n) : bad(n, `기대 ${b} · 실제 ${a}`); };

// ── W — 셸 배선(소스) — 사이드바 열 접기(app-ctx)와 ☰ 걷기가 같은 판정(사이드바 주인)을 본다 ──
{
  const main = readFileSync(path.join(WEB, "v2/main.ts"), "utf8");
  //  셸은 사이드바 주인을 sideOwnerOfShell 에 묻는다 — 판정은 sideOwnerOfRoute 그대로이고, 가져오기 처음 설정이 서 있는 동안 처음 설정 주소만 «없음» 이다(2026-12-11 · app-gate-wiring G2).
  const m = /const (\w+) = sideOwnerOfShell\(tab\.route\) !== 'none';([\s\S]{0,600})/.exec(main);
  check(!!m && new RegExp(`classList\\.toggle\\('app-ctx', !${m[1]}\\)`).test(m[2]) && new RegExp(`mobile\\?\\.setSide\\(${m[1]}\\)`).test(m[2]),
    "W  셸이 사이드바 주인으로 열 접기(app-ctx)와 ☰ 걷기(setSide)를 함께 정한다", m ? m[0].slice(0, 200) : "판정 줄 없음");
}

//  W2 · W3 — 주소만 바뀐 경우에도 크롬(app-ctx · ☰)을 다시 맞춘다(격리 리뷰): 같은 화면 안의 해시 이동(뒤로 가기로 ?see= 가 걷힘) · replaceState(setRoute).
{
  const main = readFileSync(path.join(WEB, "v2/main.ts"), "utf8");
  check(/if \(routeKey\(cur\.route\) === routeKey\(hash\)\) \{ cur\.route = hash; tabsApi\.routed\(cur\); applyTabChrome\(cur\); return; \}/.test(main),
    "W2 같은 화면 안의 해시 이동(앱빌더 목록 ↔ 이어 만들기 · 쿼리만)도 크롬을 다시 맞춘다");
  check(/setRoute: \(h\) => \{ if \(tab\.route !== h && screenOf\(tab\.route\) === screenOf\(h\)\) \{ tab\.route = h; tabsApi\?\.routed\(tab\); if \(tabsApi\?\.current\(\) === tab\) \{ applyTabChrome\(tab\); drawSide\(\); \} \} \}/.test(main),
    "W3 앱빌더가 주소만 바꿔도(setRoute) 크롬과 사이드바를 다시 맞춘다 · 다른 화면으로 옮긴 탭의 주소는 되돌려 쓰지 않는다");
}

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 런타임 검증(F · P)을 건너뜁니다(CHROME_BIN 으로 지정)"); console.log(`\n#4632 발치 · ☰: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`); process.exit(fail ? 1 : 0); }
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }
const pack = (entry, name) => execFileSync(ESBUILD, [path.join(WEB, entry), "--bundle", "--format=iife", "--global-name=" + name, "--platform=browser",
  "--define:import.meta.url=\"file:///x.js\"", "--log-level=error"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).replace(/<\/script/gi, "<\\/script");
//  사이드바 + 레일 숨기기(사람이 ⌘⇧S 로 숨긴 것과 같은 상태) — side.ts 는 레일의 상태를 직접 읽는다(rail.ts railIsHidden).
const packSideRail = () => execFileSync(ESBUILD, ["--bundle", "--format=iife", "--global-name=Side", "--platform=browser", "--loader=ts", "--sourcefile=side-rail.ts",
  "--define:import.meta.url=\"file:///x.js\"", "--log-level=error", ...livelyAlias(SRC_ROOT)], { cwd: WEB, input: "export * from './v2/side.ts'; export { builderSide } from '../apps/builtin/builder/ui/side.ts'; export { toggleRail, railIsHidden } from './v2/rail.ts'; export { state } from './core.ts';", encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).replace(/<\/script/gi, "<\\/script");
const packPhone = () => execFileSync(ESBUILD, ["--bundle", "--format=iife", "--global-name=Mob", "--platform=browser", "--loader=ts", "--sourcefile=phone-rail.ts",
  "--define:import.meta.url=\"file:///x.js\"", "--log-level=error"], { cwd: WEB, input: "export * from './v2/mobile.ts'; export { mountRail } from './v2/rail.ts';", encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).replace(/<\/script/gi, "<\\/script");
const css = (...fs) => fs.map((f) => readFileSync(path.join(STYLES, f), "utf8")).join("\n").replace(/<\/style/gi, "<\\/style");
const FETCH = `<script>window.__calls = [];
window.fetch = async (u) => {
  const url = String(u && u.url ? u.url : u); window.__calls.push(url.replace(/^.*?(\\/api\\/)/, "/api/"));
  const j = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
  if (url.includes("/api/ui/me/whoami")) return j({ member_id: "wonjoon-jang", display_name: "원준" });
  if (url.includes("/api/ui/apps")) return j({ apps: [] });
  if (/\\/api\\/ui\\/categories(\\?|$)/.test(url)) return j({ categories: window.__cats || [] });
  if (url.includes("/api/ui/category-groups")) return j({ groups: window.__groups || [] });
  return j({});
};</script>`;
const grab = async (html, prefix) => {
  const dom = await dumpDom(chrome, { html, prefix, virtualTimeBudget: 30000, args: ["--window-size=1400,900"] });
  const m = /RESULT(\{.*\})ENDRESULT/s.exec(dom.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  if (!m) { console.error("FAIL  결과 표지를 못 받았다 — 페이지가 끝까지 못 돌았다\n" + dom.slice(-800)); process.exit(1); }
  return JSON.parse(m[1]);
};

// ══ F — 발치 ══════════════════════════════════════════════════════════════════
async function PAGE_FOOT() {
  const R = {}; const errors = [];
  window.addEventListener("error", (e) => errors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => errors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const host = document.getElementById("host");
  const side = document.querySelector(".v2-side");
  const txt = (n) => (n ? n.textContent.replace(/\s+/g, " ").trim() : null);
  const data = { projects: [{ id: 1, name: "결제" }], sessions: [{ id: "box-1", label: "결제 백오프", projectId: 1, owned: true, lastSeen: Date.now() }], lists: [], folders: [], loadedAt: Date.now() };
  //  화면마다 [활성 키, 주인, 구역] — 주인은 셸이 넘기는 그대로(main.ts owner 훅). 구역 넷은 주인 «section» 에 그 구역.
  const SCREENS = {
    sources: ["sources", "sources", "home"], taxonomy: ["taxonomy", "section", "wiki"], sessions: ["app:sessions", "sessions", "home"], builder: ["builder", "builder", "home"],
    home: ["home", "section", "home"], sess: ["app:terminal", "section", "sess"], proj: ["app:projects2", "section", "proj"], wiki: ["app:knowledge", "section", "wiki"],
  };
  const HASH = { sources: "#/sources", taxonomy: "#/taxonomy", sessions: "#/app/sessions", builder: "#/builder", home: "#/", sess: "#/app/terminal", proj: "#/projects2", wiki: "#/app/knowledge" };
  const look = async (key, railHidden) => {
    const [ak, own, sec] = SCREENS[key];
    history.replaceState(null, "", HASH[key]);
    Side.drawSide(host, data, () => ak, { section: () => sec, owner: () => own, instances: () => [], navHost: () => null, railHidden: () => railHidden,
      appSide: (id, redraw, d) => (id === "builder" ? Side.builderSide(redraw, d) : null) });
    await sleep(60);
    const foot = host.querySelector("footer");
    return {
      sec: side.getAttribute("data-sec"),
      dock: [...host.querySelectorAll(".v2-app-dock .v2-dock-t")].map(txt),
      links: [...host.querySelectorAll("footer .v2-foot-link")].map((a) => txt(a.querySelector(".n"))),
      row: !!host.querySelector("footer .v2-foot-row"),
      footH: foot ? Math.round(foot.getBoundingClientRect().height) : null,
    };
  };
  R.shown = {}; R.hidden = {};
  for (const k of Object.keys(SCREENS)) R.shown[k] = await look(k, false);
  Side.toggleRail();
  R.railHidden = Side.railIsHidden();
  for (const k of Object.keys(SCREENS)) R.hidden[k] = await look(k, true);
  // F8 — 위키 → 분류 편집 → 이름 고침 → 위키. 위키를 끈 워크스페이스도 잰다.
  Side.toggleRail();
  const at = async (hash, ak) => {
    history.replaceState(null, "", hash);
    const draw = () => Side.drawSide(host, data, () => ak, { section: () => "wiki", owner: () => "section", instances: () => [], navHost: () => null, railHidden: () => false,
      appSide: () => ({ count: 1, acts: [], top: [], label: "묶음", order: [], sizes: {}, forced: {}, build: () => [] }) });
    draw(); await sleep(120);
    return { app: host.querySelector(".v2-app-space")?.getAttribute("data-app") || null, name: txt(host.querySelector(".v2-app-space-head .v2-k")),
      done: [...host.querySelectorAll(".v2-app-space-head a.v2-kedit")].map((a) => a.getAttribute("href")), rows: [...host.querySelectorAll(".v2-kcat .n")].map(txt) };
  };
  const cat = (id, name) => ({ id, name, key: "c" + id, state: "active", group: "g1", knowledge_count: 10 - id });
  window.__groups = [{ key: "g1", name: "작업", sort: 0 }]; window.__cats = [cat(1, "결제"), cat(2, "배포")];
  await at("#/taxonomy", "taxonomy");
  R.f8 = { before: await at("#/knowledge", "app:knowledge") };
  R.f8.edit = await at("#/taxonomy", "taxonomy");
  window.__cats = [cat(1, "결제와 정산"), cat(2, "배포")];
  R.f8.after = await at("#/knowledge", "app:knowledge");
  // F9 — 분류도 묶음도 없는 새 워크스페이스
  window.__cats = []; window.__groups = [];
  await at("#/taxonomy", "taxonomy");
  const none = await at("#/knowledge", "app:knowledge");
  R.f9 = { rows: none.rows, edit: [...host.querySelectorAll(".v2-app-list a.v2-kedit")].map((a) => a.getAttribute("href")), empty: txt(host.querySelector(".v2-app-list .v2-empty")) };
  const was = Side.state.me;
  Side.state.me = { ...(was || {}), ui_nav: { tabs: { knowledge: false } } };
  R.f8.off = await at("#/taxonomy", "taxonomy");
  Side.state.me = was;
  R.errors = errors;
  document.getElementById("out").textContent = "RESULT" + JSON.stringify(R) + "ENDRESULT";
}
const PAGE_F = `<!doctype html><html data-theme="light" lang="ko"><meta charset="utf-8"><style>${css("01-base.css", "40-v2.css", "47-v2-rail.css", "49-v2-ctx.css")}
  html,body{margin:0} #v2-root{display:block} .v2-side{width:316px;height:800px}
</style>
<div id="v2-root"><nav class="v2-side stu-side" id="v2-side"><div class="stu-panel"><div class="stu-panel-tree" id="host"></div></div></nav></div>
<pre id="out">PENDING</pre>
${FETCH}
<script>${packSideRail()}</script>
<script>(${PAGE_FOOT.toString()})();</script>`;

// ══ P — 좁은 폭 ☰ ═══════════════════════════════════════════════════════════════
//  matchMedia 는 문서의 폭을 본다 — 모바일 크롬을 iframe 안에 달고 그 iframe 의 폭을 바꿔 문턱을 넘나든다(창 크기는 못 바꾼다).
const INNER = `<!doctype html><html data-theme="light" lang="ko"><meta charset="utf-8"><style>${css("01-base.css", "40-v2.css", "43-v2-topbar-search.css", "47-v2-rail.css", "50-mobile.css")}
  html,body{margin:0}
</style>
<div id="v2-root" class="rail-mode has-topbar topbar-web"><nav class="v2-side" id="v2-side"><a href="#/x">줄</a></nav><main class="v2-main"></main><aside class="v2-aside" id="v2-aside"></aside></div>
${FETCH}
<script>${packPhone()}</script>`;
async function PAGE_PHONE(inner) {
  const R = {}; const errors = [];
  window.addEventListener("error", (e) => errors.push(String(e.message || e)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const make = async (w, native) => {
    const f = document.createElement("iframe");
    f.style.cssText = `width:${w}px;height:700px;border:0;display:block`;
    f.srcdoc = inner;
    document.body.append(f);
    await new Promise((r) => f.addEventListener("load", r, { once: true }));
    const W = f.contentWindow, D = f.contentDocument;
    if (native) W.webkit = { messageHandlers: { livelyPhoneDock: { postMessage: native } } };
    W.addEventListener("error", (e) => errors.push("in: " + String(e.message || e)));
    const root = D.getElementById("v2-root");
    W.Mob.mountRail(D.createElement("nav"), {onSection:(sec,opts)=>{if(opts.navigate) W.location.hash=({home:"#/",sess:"#/app/terminal",proj:"#/app/projects2",wiki:"#/app/knowledge"})[sec];}});
    const mc = W.Mob.mountMobileChrome(root, D.getElementById("v2-side"), D.getElementById("v2-aside"));
    //  셸(main.ts)처럼 ☰ 를 창 맨 윗줄로 옮긴다 — 넓은 폭에선 그 자리의 단추가 레일 여닫이다.
    const top = D.createElement("div"); top.className = "v2-topbar v2-topbar--web"; root.prepend(top); top.prepend(mc.menuBtn);
    root.append(mc.scrim, mc.tabs);
    await sleep(30);
    const st = () => ({
      menu: mc.menuBtn.getClientRects().length > 0,   // 화면에 서 있나(계산된 모양) — 속성이 아니라 결과를 잰다
      drawer: root.classList.contains("m-side"),
      sheet: mc.sheetSection(),
    });
    //  ⚠ 이 헤드리스에선 매체 질의의 change 이벤트가 오지 않는다(실측 0회) — 그래서 문턱 넘나들기는 CSS 가 맡고(계산된 모양을 잰다), 이벤트에 기대는 판정은 여기서 못 잰다.
    const resize = async (px) => { f.style.width = px + "px"; void f.offsetWidth; await sleep(60); };
    //  #5820 — 아래 탭 바는 걷혔다. 같은 구역 칸은 맨 윗줄 [모든 앱] 이 여는 앱 찾기의 「바로가기」 줄에 있다.
    const tap = async (sec) => {
      const b = D.querySelector(`.v2-phone-dock-tab[data-page="${sec}"]`); if (b) b.click(); await sleep(30); return !!b;
    };
    //  setSide 가 없는 트리(이 변경 전)에서도 끝까지 돌아 «빨강» 으로 보이게 — 없으면 아무 일도 안 한다.
    const side = (on) => { if (typeof mc.setSide === "function") mc.setSide(on); else R.noSetSide = true; };
    return { f, mc, st, resize, tap, side, click: async () => { mc.menuBtn.click(); await sleep(30); } };
  };
  // P1 · P2 — 태블릿 폭(800)
  {
    const t = await make(800);
    t.side(false); await sleep(30);
    const a = t.st(); await t.click(); const b = t.st(); t.mc.openSide(); await sleep(30); const c = t.st();
    R.p1 = { hidden: a, afterClick: b, afterOpenSide: c };
    t.side(true); await sleep(30);
    const d = t.st(); await t.click(); const e = t.st();
    R.p2 = { shown: d, afterClick: e };
    // P5 — ☰ 로 연 서랍(그 앱의 사이드바)이 열린 채 사이드바 없는 앱으로
    t.side(false); await sleep(30);
    R.p5 = t.st();
    t.f.remove();
  }
  // P3 · P4 — 넓은 폭(1400)에서 사이드바 없는 앱 → 좁게 → 다시 넓게
  {
    const t = await make(1400);
    t.side(false); await sleep(30);
    R.p3 = t.st();
    await t.resize(800); R.p4n = t.st();
    await t.resize(1400); R.p4w = t.st();
    t.f.remove();
  }
  // P6 · P8 — 폰(390) · 사이드바 없는 앱 · 아래 탭 바 「위키」
  {
    const t = await make(390);
    t.side(false); await sleep(30);
    const had = await t.tap("projects");
    R.p6 = { tab: had, open: t.st(), route: t.f.contentWindow.location.hash };
    t.side(false); await sleep(30);
    R.p8 = t.st();
    //  #5820 — 다시 닫는 손짓은 탭 재누름이 아니라 [모든 앱] 이다(누르면 서랍을 닫고 앱 찾기를 연다). 앱 찾기는 닫고 잰다.
    t.mc.appsBtn.click(); await sleep(30); t.f.contentDocument.querySelector(".v2-pad-cancel")?.click(); await sleep(30);
    R.p6close = t.st();
    t.f.remove();
  }
  // P9 — 폰 홈·앱·서랍·대화에는 독이 있고, 활성 터미널에서만 가린다.
  {
    const t = await make(390);
    const D = t.f.contentDocument;
    const dock = D.querySelector(".v2-phone-dock");
    const dockShown = () => !!dock?.getClientRects().length;
    t.side(true); t.mc.setRoute?.("#/"); await sleep(30);
    const a = t.st(); const homeDock = dockShown(); await t.click(); const b = t.st();
    R.p9 = { home: a, afterClick: b, tabBtns: dock?.querySelectorAll("button").length, homeDock, drawerDock: dockShown(), tabsH: Math.round(t.mc.tabs.getBoundingClientRect().height) };
    await t.click();
    dock?.querySelector('[data-page="sessions"]')?.click();
    R.p9SessionLink = t.f.contentWindow.location.hash;
    t.mc.setRoute?.("#/app/sessions");
    R.p9ListDock = dockShown() && dock?.querySelector("[aria-current=page]")?.getAttribute("data-page");
    const main = D.querySelector(".v2-main");
    const pane = D.createElement("div");
    pane.className = "v2-tabpane";
    pane.innerHTML = '<div class="sc-wrap"></div>';
    main.append(pane);
    const session = pane.firstElementChild;
    t.mc.setRoute?.("#/s/example");
    R.p9ChatDock = dockShown();
    session.classList.add("sc-mode-term");
    R.p9TermDock = dockShown();
    pane.hidden = true;
    t.mc.setRoute?.("#/sources");
    R.p9SourceDock = dockShown() && dock?.querySelector("[aria-current=page]")?.getAttribute("data-page");
    pane.hidden = false;
    session.classList.remove("sc-mode-term");
    t.mc.setRoute?.("#/s/example");
    R.p9BackToChatDock = dockShown();
    t.mc.appsBtn && t.mc.appsBtn.click(); await sleep(30);
    R.p9hub = [...D.querySelectorAll(".v2-pad-item--hub")].map((n) => n.getAttribute("data-hub"));
    D.querySelector(".v2-pad-cancel")?.click(); await sleep(30);
    t.f.remove();
    const w = await make(1400);
    w.mc.appsBtn && w.mc.appsBtn.click(); await sleep(30);
    const desktop = w.f.contentDocument;
    R.p9wide = desktop.querySelectorAll(".v2-pad-item--hub").length;
    const more = desktop.querySelector(".v2-pad-more");
    const menuRows = () => [...desktop.querySelectorAll(".pn-ctx-i .pn-ctx-l")].map((row) => row.textContent);
    more?.closest(".v2-pad-item").dispatchEvent(new w.f.contentWindow.MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: 180, clientY: 150,
    }));
    const rightMenu = menuRows();
    more?.click();
    R.p9wideMenu = { rightMenu, buttonMenu: menuRows() };
    w.f.remove();
  }
  // P10 — 모바일 앱 찾기는 터치로 부드럽게 열리고, 길게 누르면 앱 메뉴가 열린다.
  {
    const t = await make(390);
    const W = t.f.contentWindow, D = t.f.contentDocument;
    D.querySelector(".v2-topbar").append(t.mc.appsBtn);
    const press = (node, type, y = 300) => node.dispatchEvent(new W.PointerEvent(type, {
      bubbles: true, isPrimary: true, pointerType: "touch", pointerId: 1, button: 0, clientX: 65, clientY: y,
    }));
    const open = () => { press(t.mc.appsBtn, "pointerdown"); t.mc.appsBtn.click(); };
    open(); await sleep(35);
    const pad = D.querySelector(".v2-pad");
    const tile = pad.querySelector(".v2-pad-item:has(.v2-pad-more)");
    const dots = [...pad.querySelectorAll(".v2-pad-more")];
    R.p10 = {
      clean: dots.length > 0 && dots.every((dot) => W.getComputedStyle(dot).pointerEvents === "none"),
      opens: W.getComputedStyle(pad.querySelector(".v2-pad-body")).animationName !== "none",
    };
    if (tile) {
      press(tile, "pointerdown"); press(tile, "pointermove", 322); await sleep(510);
      R.p10.scrollKeepsMenuClosed = !D.querySelector(".pn-ctx");
      press(tile, "pointerup"); press(tile, "pointerdown"); await sleep(510);
      R.p10.holdOpensMenu = !!D.querySelector(".pn-ctx-i");
      press(tile, "pointerup");
      R.p10.holdDoesNotLaunch = !tile.dispatchEvent(new W.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    }
    const cancel = pad.querySelector(".v2-pad-cancel");
    press(cancel, "pointerdown"); cancel.click();
    R.p10.dismissStarts = pad.isConnected && pad.inert;
    open(); await sleep(220);
    R.p10.reopens = !pad.isConnected && D.querySelectorAll(".v2-pad").length === 1;
    t.f.remove();
  }
  // P11 — 실제 플랫폼 메시지를 흉내 내고 웹 독과 시스템 독을 함께 표시하지 않는지 확인한다.
  {
    const messages = [];
    const t = await make(640, (state) => messages.push(state));
    const W = t.f.contentWindow, D = t.f.contentDocument;
    const dock = D.querySelector(".v2-phone-dock");
    const opacity = () => W.getComputedStyle(dock).opacity;
    t.mc.setRoute("#/"); await sleep(100);
    const home = opacity();
    W.dispatchEvent(new W.CustomEvent("lively:native-dock-select", {detail:"sources"}));
    const oldEventIgnored = !W.location.hash;
    dock.querySelector('[data-page="sources"]').click(); await sleep(60);
    const sourceNavigation = W.location.hash;
    t.mc.setRoute("#/sources"); await sleep(100);
    R.p11 = {home, oldEventIgnored, sourceNavigation, sources:opacity(), webFallback:!dock.hidden};
    t.f.remove();
  }
  // P7 — setSide 를 부르지 않은 셸(종전 임베더)
  {
    const t = await make(800);
    const a = t.st(); await t.click(); R.p7 = { before: a, after: t.st() };
    t.f.remove();
  }
  R.errors = errors;
  document.getElementById("out").textContent = "RESULT" + JSON.stringify(R) + "ENDRESULT";
}
const PAGE_P = `<!doctype html><html lang="ko"><meta charset="utf-8"><body style="margin:0">
<pre id="out">PENDING</pre>
<script>const INNER = ${JSON.stringify(INNER).replace(/<\/script/gi, "<\\/script")};
(${PAGE_PHONE.toString()})(INNER);</script>`;

const F = await grab(PAGE_F, "app-side-foot-");
const P = await grab(PAGE_P, "app-side-phone-");
if (process.env.DEBUG) console.log(JSON.stringify({ F, P }, null, 1));

// ── F ──
const S = F.shown || {}, H = F.hidden || {};
same(S.sources && [S.sources.sec, S.sources.dock], ["sources", []], "F1 자료 사이드바 — 구역 도크(지난 세션 · 휴지통 · 외부 앱 연결)가 없다");
same(S.taxonomy && [S.taxonomy.sec, S.taxonomy.dock], ["wiki", []], "F2 분류 편집 — 위키 구역의 사이드바 · 구역 도크가 없다");
same([S.sessions, S.sess].map((s) => s && [s.sec, s.dock, s.links]), [["sessions", [], []], ["sess", [], []]], "F3 세션 이력 · 세션 목록 사이드바 — 도크도 서로의 문도 없다(목록 · 이력 · 지난 세션은 화면 위의 메뉴 — #6933)");
same(S.builder && [S.builder.sec, S.builder.dock, S.builder.links], ["builder", [], ["앱 찾기"]], "F4 앱빌더 사이드바 — 구역 도크 없이 「앱 찾기」");
//  #5568(상민님 2026-11-16 «사이드바 하단 지난세션, 휴지통, 외부 앱 연결은 모두 앱 안에 넣고 사이드바에선 지워») — 구역 발치의 도크 셋도 걷었다. 셋은 앱 찾기의 앱이다.
const DOCK = [];
const secs = ["home", "sess", "proj", "wiki"];
same(secs.map((k) => S[k] && [S[k].sec, S[k].dock]), secs.map((k) => [k, DOCK]), "F5 구역 넷(홈 · 세션 목록 · 프로젝트 · 위키) — 도크 셋이 없다(#5568 — 셋 다 앱이 됐다)");
check(F.railHidden === true, "F6 배선 — 레일이 실제로 숨었다(이게 아니면 아래 F6 은 아무것도 안 잰다)", String(F.railHidden));
const apps = ["sources", "taxonomy", "sessions", "builder"];
same(apps.map((k) => H[k] && [H[k].row, H[k].dock.length]), apps.map(() => [true, 0]), "F6 레일을 숨기면 앱 사이드바 발치에 [앱] · [나] 줄(레일 그 자체) — 도크는 여전히 없다");
same(H.builder && H.builder.links, [], "F6 레일을 숨긴 앱빌더 — 「앱 찾기」 대신 [앱] 하나(같은 일이 둘 서지 않는다)");
same(secs.map((k) => H[k] && [H[k].row, H[k].dock.length]), secs.map(() => [true, 0]), "F6 레일을 숨긴 구역 — [앱] · [나] 줄만(도크 없음 · #5568)");
check(S.sources && (S.sources.footH === 0 || S.sources.footH === null) && S.taxonomy && (S.taxonomy.footH === 0 || S.taxonomy.footH === null),
  "F7 보이는 게 없는 발치(자료 · 분류체계, 레일 보임)는 줄(위 선 · 여백)도 안 선다", JSON.stringify([S.sources && S.sources.footH, S.taxonomy && S.taxonomy.footH]));
check(S.builder && S.builder.footH > 0, "F7 문이 있는 발치(앱빌더)는 선다(경계)", String(S.builder && S.builder.footH));
{
  const T = F.f8 || {}, B = T.before || {}, E = T.edit || {}, A = T.after || {}, N = T.off || {};
  same([B.app, B.name, B.rows], [null, "위키", ["결제", "배포"]], "F8 위키 화면은 위키 사이드바");
  same([E.app, E.name, E.done], ["taxonomy", "분류 편집", ["#/knowledge"]], "F8 분류 편집은 앱이 준 줄로 서고 [완료] 가 위키로 돌아간다");
  same(A.rows, ["결제와 정산", "배포"], "F8 고치고 돌아온 위키는 새로고침 없이 새 이름을 보인다");
  same([N.app, N.done], ["taxonomy", []], "F8 위키를 끈 워크스페이스에는 [완료] 가 없다");
}
same(F.f9, { rows: [], edit: ["#/taxonomy"], empty: "아직 분류가 없어요." }, "F9 분류가 하나도 없어도 위키 사이드바에 [편집] 이 선다 — 앱 목록에 없으니 첫 분류를 만들러 가는 입구다");
same(F.errors, [], "F  페이지 예외 없음");

// ── P ──
const no = { menu: false, drawer: false, sheet: null };
same(P.p1, { hidden: no, afterClick: no, afterOpenSide: no }, "P1 좁은 폭(800) · 사이드바 없는 앱 — ☰ 가 없고, ☰ 클릭 · 머리줄 ≡(openSide) 어느 길로도 서랍이 안 열린다");
same(P.p2, { shown: { menu: true, drawer: false, sheet: null }, afterClick: { menu: true, drawer: true, sheet: null } }, "P2 좁은 폭 · 사이드바 있는 앱 — ☰ 가 서고 누르면 그 사이드바 서랍");
same(P.p3 && P.p3.menu, true, "P3 넓은 폭(1400) · 사이드바 없는 앱 — 그 자리의 단추(레일 여닫이)는 그대로(경계)");
same([P.p4n && P.p4n.menu, P.p4w && P.p4w.menu], [false, true], "P4 문턱을 넘나들면 다시 맞춘다 — 좁아지면 ☰ 를 걷고 넓어지면 단추가 돌아온다");
same(P.p5, no, "P5 ☰ 로 연 서랍이 열린 채 사이드바 없는 앱으로 — 서랍을 닫고 ☰ 를 걷는다");
same(P.p6, { tab: true, open: no, route: "#/app/projects2" }, "P6 폰(390) · 프로젝트 독은 해당 화면으로 이동하고 없는 사이드바를 열지 않는다");
same(P.p8, no, "P8 프로젝트로 이동한 뒤에도 없는 사이드바를 열지 않는다");
same(P.p9, { home: { menu: true, drawer: false, sheet: null }, afterClick: { menu: true, drawer: true, sheet: null }, tabBtns: 5, homeDock: true, drawerDock: true, tabsH: 0 },
  "P9 폰 홈과 왼쪽 목록에 같은 독이 뜨고 별도 받침의 높이는 0");
same([P.p9SessionLink, P.p9ListDock], ["#/app/sessions", "sessions"], "P9 세션 버튼을 누르면 목록으로 가고 독에 세션이 선택된다");
same([P.p9ChatDock, P.p9TermDock, P.p9SourceDock, P.p9BackToChatDock], [true, false, "sources", true], "P9 대화와 자료엔 독을 표시하고 활성 터미널에서만 숨긴다");
same(P.p9hub, [], "P9 앱 목록에서 중복 탐색 바로가기와 내 아바타를 제거한다");
same(P.p9wide, 0, "P9 #5820 넓은 폭 앱 찾기엔 「바로가기」 가 없다(경계)");
const desktopAppMenu = ["열기", "새 창에서 열기", "앱 속성", "독에 고정", "링크 복사", "앱 찾기에서 숨기기"];
same(P.p9wideMenu, { rightMenu: desktopAppMenu, buttonMenu: desktopAppMenu }, "P9 데스크톱 앱 타일의 우클릭과 단추는 앱 속성을 포함한 같은 메뉴를 연다");
same(P.p10, { clean: true, opens: true, scrollKeepsMenuClosed: true, holdOpensMenu: true, holdDoesNotLaunch: true, dismissStarts: true, reopens: true },
  "P10 모바일 앱 찾기 — 메뉴 표시 억제, 터치 전환, 스크롤과 길게 누르기 구분, 닫는 도중 다시 열기");
same(P.p11, {home:"1", oldEventIgnored:true, sourceNavigation:"#/sources", sources:"1", webFallback:true},
  "P11 신형 네이티브 ACK가 없으면 웹 독을 유지하고 구형 이벤트는 무시한다");
same(P.p6close, no, "P6 [모든 앱] 을 누르면 그 목록 서랍이 닫힌다(#5820 — 종전: 같은 탭을 다시 누르면 닫힌다)");
same(P.p7, { before: { menu: true, drawer: false, sheet: null }, after: { menu: true, drawer: true, sheet: null } }, "P7 setSide 를 부르지 않은 셸 — 종전 그대로(☰ 가 서고 서랍이 열린다)");
same(P.errors, [], "P  페이지 예외 없음");

console.log(`\n#4632 발치 · ☰: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
