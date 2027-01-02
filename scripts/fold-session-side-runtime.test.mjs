#!/usr/bin/env node
// 펼친 접는 아이폰에서 왼쪽 사이드바를 접고 편다 (#6915 세션 · #7088 목록이 있는 모든 화면) — 런타임 회귀 테스트.
//
// 원준 2026-12-27 «듀오에서 터미널 화면에서 좌측 사이드바 닫는 것도 가능하게 하면 좋겠음». 펼친 화면에서는 사이드바가 서랍이 아니라 늘 서 있는 칸이라,
//  세션 머리줄 맨 앞의 단추(데스크톱의 사이드바 단추와 같은 그림)가 그 칸을 접고 편다.
// 원준 2026-12-30 «지금 못접는고아님?» — 단추가 세션 머리줄에만 있어 홈에서는 접을 길이 안 보였다. 이제 목록 제목 앞(왼쪽 위 끝)의 단추가 어느 화면에서나 접고,
//  접으면 같은 자리에서 다시 편다. 접은 세션 화면에서만 세션 이름 앞의 단추가 맡는다(두 단추가 함께 서지 않는다).
//
// 엣지 표:
//  F0 세션 화면 — 목록 제목 앞의 단추 하나만 보이고 손가락에 닿는다 · 사이드바 300 · 단추 이름 «사이드바 접기»
//  F1 누르면 사이드바가 없어지고 터미널이 화면 폭을 다 쓴다 · 세션 이름 앞의 단추 하나만 남는다 · 이름 «사이드바 펴기»
//  F2 다시 누르면 처음 폭으로 돌아온다
//  F3 접은 채 홈으로 가면 홈의 목록은 서 있다. 세션으로 돌아오면 접힌 채다
//  F4 앱을 다시 열어도(새 문서) 세션 화면은 접힌 채로 선다
//  F5 자료 칸이 열려 있으면 메뉴의 여닫이는 그 칸을 닫고 목록을 편다 · 그동안 머리줄 단추는 없다
//  F6 세로로 들어 막대가 위로 가면 종전 서랍이다(이름 «사이드바 열기» · 펼친 화면의 접힘이 서랍에 번지지 않는다)
//  H0 홈 — 단추가 왼쪽 위 끝에 서고 손가락에 닿는다 · H1 누르면 목록이 없어지고 단추는 같은 자리에 남는다(«사이드바 펴기» · 제목 줄이 비키는 표지) · H2 다시 누르면 돌아온다
//  H3 홈에서 접은 것은 다시 열어도 남고, 세션 화면의 기억과 섞이지 않는다
//  H4 목록이 없는 화면 · 막대가 위로 간 화면 · 자료 칸이 목록 자리를 쓰는 동안에는 단추가 없다
//  H5 자료 화면이 늦게 붙어도(모듈을 나중에 받는다) 그때 사이드바가 접힌 것으로 다시 센다 — 탭 글자가 단추 밑에 깔리지 않는다(#6920)
//  E  페이지 예외 없음
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
const same = (got, want, n) => { const a = JSON.stringify(got), b = JSON.stringify(want); if (a === b) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — 기대 ${b} · 실제 ${a}`); } };
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정). 펼친 화면 사이드바 접기 런타임 검증 미실행"); process.exit(0); }

const js = buildSync({ stdin: { contents: "export { mountMobileChrome } from './web/v2/mobile.ts'; export { applyNativeBars } from './web/v2/native-bars.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "Mob", platform: "browser", define: { "import.meta.url": '"file:///x.js"' }, logLevel: "error", write: false }).outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const css = ["01-base", "36-chat", "40-v2", "42-v2-panes", "43-v2-topbar-search", "47-v2-rail", "50-mobile", "51-tablet", "52-fold"].map((f) => readFileSync(path.join(ROOT, `public/styles/${f}.css`), "utf8")).join("\n").replace(/<\/style/gi, "<\\/style");
const shell = `<!doctype html><html data-theme="light" lang="ko"><meta charset="utf-8"><style>${css}
  html,body{margin:0} *{transition:none!important;animation:none!important}
</style>
<div id="v2-root" class="rail-mode has-topbar topbar-web">
 <nav class="v2-side" id="v2-side"><a href="#/s/x">다른 세션</a></nav>
 <main class="v2-main" style="display:flex;flex-direction:column"><div class="v2-tabpane" style="flex:1"><div class="sc-wrap"><div class="sc-head"><div class="sc-head-l"><button class="sc-side" type="button"><svg class="sc-side-ic"></svg><svg class="sc-side-ic sc-side-ic--fold"></svg></button><span class="sc-title">세션</span></div></div></div></div></main>
 <aside class="v2-aside" id="v2-aside"></aside>
</div>
<script>window.fetch = async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });</script>
<script>${js}</script>`;

async function PAGE(inner) {
  const R = {}, errors = [];
  window.addEventListener("error", (e) => errors.push(String(e.message || e)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const make = async () => {
    const f = document.createElement("iframe");
    f.style.cssText = "width:867px;height:669px;border:0;display:block"; f.srcdoc = inner; document.body.append(f);
    await new Promise((r) => f.addEventListener("load", r, { once: true }));
    const W = f.contentWindow, D = f.contentDocument, root = D.getElementById("v2-root"), side = D.getElementById("v2-side");
    W.addEventListener("error", (e) => errors.push("in: " + String(e.message || e)));
    const mc = W.Mob.mountMobileChrome(root, side, D.getElementById("v2-aside"));
    root.append(mc.scrim, mc.tabs);
    const btn = D.querySelector(".sc-side"), fold = D.querySelector(".v2-foldbtn"); let state;
    btn.addEventListener("click", () => mc.openSide());                 // = session-chat.ts 의 단추(onOpenSidebar)
    mc.watchSide((open) => { state = open; });                          // = session-chat.ts 의 이름 바꾸기(watchSidebar)
    W.Mob.applyNativeBars({ bars: "side" }); mc.setAside(true); mc.setRoute("#/s/x"); await sleep(40);
    const st = () => {
      const touch = (n) => { const b = n.getBoundingClientRect(), hit = b.width ? D.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) : null; return !!hit && n.contains(hit); };
      return { side: Math.round(side.getBoundingClientRect().width), main: Math.round(D.querySelector(".sc-wrap").getBoundingClientRect().width), btn: [touch(fold) && 'fold', touch(btn) && 'sess'].filter(Boolean).join('+'), open: state, menu: mc.menuBtn.getAttribute("aria-expanded") };
    };
    return { f, W, D, mc, st, root, fold, tap: async (n) => { n.click(); await sleep(30); }, btn };
  };
  const a = await make();
  R.f0 = a.st(); await a.tap(a.fold); R.f1 = a.st(); await a.tap(a.btn); R.f2 = a.st(); await a.tap(a.fold);
  a.mc.setRoute("#/"); R.f3home = a.st().side; a.mc.setRoute("#/s/x"); R.f3 = a.st(); a.f.remove();
  const b = await make();
  R.f4 = b.st(); b.mc.openAside(); await sleep(30); R.f5open = [b.root.classList.contains("m-aside"), b.st().btn];
  await b.tap(b.mc.menuBtn); R.f5 = [b.root.classList.contains("m-aside"), b.st().side, b.st().open]; await b.tap(b.btn);
  b.f.style.width = "669px"; b.W.Mob.applyNativeBars({ bars: "top" }); await sleep(60); R.f6 = b.st().open; await b.tap(b.btn); R.f6drawer = b.root.classList.contains("m-side"); b.f.remove();
  const c = await make();
  const face = () => { const r = c.fold.getBoundingClientRect(); return { side: c.st().side, btn: c.st().btn, at: [Math.round(r.left), Math.round(r.top)], name: c.fold.getAttribute("aria-label"), shut: c.D.documentElement.classList.contains("v2-side-shut") }; };
  c.D.querySelector(".sc-side").remove(); c.mc.setRoute("#/"); await sleep(20);
  R.h0 = face(); await c.tap(c.fold); R.h1 = face(); await c.tap(c.fold); R.h2 = face(); await c.tap(c.fold); c.f.remove();
  const d = await make();
  R.h3sess = d.st().side; d.mc.setRoute("#/"); R.h3 = d.st().side; await d.tap(d.fold);
  const seen = () => d.fold.getClientRects().length > 0 || d.D.documentElement.classList.contains("v2-side-shut");
  d.mc.setSide(false); R.h4none = seen(); d.mc.setSide(true); d.mc.openAside(); await sleep(30); R.h4aside = seen(); d.mc.closeAll(); await sleep(30); R.h4back = seen();
  d.W.Mob.applyNativeBars({ bars: "top" }); await sleep(30); R.h4top = seen(); d.f.remove();
  const g = await make(); g.mc.setSide(true); g.mc.setRoute("#/sources"); await sleep(20);
  const host = g.D.createElement("div"); g.D.querySelector(".v2-tabpane").replaceChildren(host); host.innerHTML = '<div class="v2-src"></div>';
  host.dispatchEvent(new g.W.CustomEvent("lively:own-list", { bubbles: true })); await sleep(20);
  R.h5 = [g.D.documentElement.classList.contains("v2-side-shut"), g.fold.getAttribute("aria-label")]; g.f.remove();
  R.errors = errors; document.getElementById("out").textContent = "RESULT" + JSON.stringify(R) + "ENDRESULT";
}
const dom = await dumpDom(chrome, { prefix: "fold-side-", virtualTimeBudget: 30000, args: ["--window-size=1000,900"],
  html: `<!doctype html><meta charset="utf-8"><body style="margin:0"><pre id="out">PENDING</pre><script>(${PAGE.toString()})(${JSON.stringify(shell).replace(/<\/script/gi, "<\\/script")});</script>` });
const m = /RESULT(\{.*\})ENDRESULT/s.exec(dom.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
if (!m) { console.error("FAIL  결과 표지를 못 받았다 — 페이지가 끝까지 못 돌았다\n" + dom.slice(-800)); process.exit(1); }
const R = JSON.parse(m[1]);
const OPEN = { side: 300, main: 567, btn: "fold", open: true, menu: "true" }, SHUT = { side: 0, main: 867, btn: "sess", open: false, menu: "false" };
same(R.f0, OPEN, "F0 세션 화면 — 사이드바 300 · 목록 제목 앞의 단추 하나만 닿는다");
same(R.f1, SHUT, "F1 누르면 터미널이 화면 폭을 다 쓰고 세션 이름 앞의 단추 하나만 닿는다");
same(R.f2, OPEN, "F2 다시 누르면 처음 폭으로 돌아온다");
same([R.f3home, R.f3], [300, SHUT], "F3 접은 채 홈으로 가면 홈의 목록은 서 있고 세션은 접힌 채다");
same(R.f4, SHUT, "F4 다시 열어도 세션 화면은 접힌 채다");
same([R.f5open, R.f5], [[true, ""], [false, 300, true]], "F5 자료 칸이 열려 있으면 그 칸을 닫고 목록을 편다");
same([R.f6, R.f6drawer], [null, true], "F6 세로로 들면 종전 서랍이다");
const HOPEN = { side: 300, btn: "fold", at: [8, 16], name: "사이드바 접기", shut: false };
same([R.h0, R.h1, R.h2], [HOPEN, { side: 0, btn: "fold", at: [8, 16], name: "사이드바 펴기", shut: true }, HOPEN], "H0 · H1 · H2 홈에서 같은 자리의 단추로 접고 편다");
same([R.h3sess, R.h3], [0, 0], "H3 홈에서 접은 것은 다시 열어도 남는다(세션은 세션의 기억대로)");
same([R.h4none, R.h4aside, R.h4back, R.h4top], [false, false, true, false], "H4 접을 목록이 없으면 단추도 없다");
same(R.h5, [true, "사이드바 펴기"], "H5 자료 화면이 늦게 붙어도 접힌 표지가 선다");
same(R.errors, [], "E  페이지 예외 없음");
console.log(`\n#6915 펼친 화면의 사이드바 접기: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
