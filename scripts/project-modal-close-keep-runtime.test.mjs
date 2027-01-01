#!/usr/bin/env node
// 대시보드에서 연 프로젝트 창을 닫아도 대시보드가 다시 그려지지 않는다 — 런타임.
//
//  사양 표(진입점 pjvOpenProjectModal(projectId, pageReload?) · web/projects/detail.ts):
//   R1  pageReload 를 넘겨 연 창을 사람이 닫는다(Esc · ✕ · 배경 클릭)
//        → 주소는 원래 주소(#/dashboard)로 · 열기 전 대시보드 DOM 노드가 그대로(라우터가 다시 그리지 않는다) · pageReload 정확히 1번
//   R2  pageReload 없이 연 창을 사람이 닫는다 → 주소는 원래 주소로 · 라우터가 대시보드를 다시 그린다(새 노드)
//   R3  다른 화면으로 이동해 닫힘(라우트 이동) · 다른 프로젝트 창으로 바뀜(swap)
//        → 히스토리를 되돌리지 않는다(주소가 그대로 남는다) · pageReload 를 부르지 않는다
//
//  실제 앱 진입점(web/main.ts — 해시 라우터 + boot)을 그대로 싣는다. 대시보드는 라우터가 그린 실제 화면이다.
//  가짜는 서버(fetch)뿐이다. 크롬이 없으면 조용히 건너뛴다.
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 프로젝트 창 닫기 런타임 검증 미실행"); process.exit(0); }

//  main.ts 를 싣는 것만으로 라우터(hashchange)와 boot() 가 돈다. 진입 함수는 같은 번들의 같은 모듈 인스턴스에서 꺼낸다.
const js = buildSync({
  stdin: { contents: `import './web/main.ts'; export { pjvOpenProjectModal } from './web/projects.ts';`, resolveDir: ROOT, loader: "ts" },
  //  iife 에는 import.meta 가 없다 — 실제 앱은 모듈로 실리므로 그 자리만 채운다(gen-watch 가 자기 주소를 읽는다).
  define: { "import.meta.url": JSON.stringify("http://127.0.0.1/app/main.js") },
  bundle: true, format: "iife", globalName: "PM", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

//  셸 마크업은 실제 index.html 의 <body> 를 그대로 쓴다(main.ts 가 상단바·로그인 게이트 요소에 리스너를 건다). 그 안의 스크립트만 뺀다.
const SHELL = /<body[^>]*>([\s\S]*)<\/body>/.exec(readFileSync(path.join(ROOT, "public/index.html"), "utf8"))[1].replace(/<script[\s\S]*?<\/script>/gi, "");

async function PAGE_MAIN() {
  const R = {}, pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const PROJ = {
    1: { id: 1, name: "프로젝트 하나", edges: { outgoing: [{ project_id: 2, project_name: "프로젝트 둘", relation: "follow_up" }], incoming: [] } },
    2: { id: 2, name: "프로젝트 둘", edges: { outgoing: [], incoming: [] } },
  };
  window.fetch = async (url) => {
    const u = new URL(String(url), location.href);
    if (u.pathname === "/api/ui/me") return J({ userId: 1, ui_mode: "classic", name: "시험" });
    const m = /^\/api\/ui\/v6\/projects\/(\d+)$/.exec(u.pathname);
    if (m && PROJ[m[1]]) return J({ project: PROJ[m[1]] });
    return J({});
  };
  localStorage.setItem("lively_ui_token", "t");
  history.replaceState(null, "", "#/dashboard");
  const PM = (new Function(document.getElementById("src").textContent + "\n;return PM;"))();
  const view = document.getElementById("view");
  const dash = () => view.firstElementChild;
  const esc = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  const xBtn = () => document.querySelector(".pjv-pm-x").click();
  const backdrop = () => { const b = document.querySelector(".pjv-pm-back"); b.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); };
  /** 대시보드에서 창을 열고 how 로 닫는다 — 열기 전 노드와 닫은 뒤 노드가 같은가 · 열린 동안/닫은 뒤 주소 · pageReload 횟수. */
  const openClose = async (how, withReload) => {
    await sleep(300);
    const before = dash();
    let calls = 0;
    PM.pjvOpenProjectModal(1, withReload ? () => { calls++; } : undefined);
    await sleep(600);
    const openHash = location.hash;
    how();
    await sleep(800);
    return { opened: !!before && openHash === "#/projects2/p/1", same: dash() === before, hash: location.hash, calls };
  };
  try {
    for (let i = 0; i < 60 && !dash(); i++) await sleep(100);
    await sleep(1500);
    R.booted = !!dash() && location.hash === "#/dashboard";

    R.r1Esc = await openClose(esc, true);
    R.r1X = await openClose(xBtn, true);
    R.r1Back = await openClose(backdrop, true);
    // 홈 주소에 해시가 없어도 같은 대시보드다. 돌아온 주소는 빈 문자열 그대로여야 한다.
    history.replaceState(null, "", location.pathname + location.search);
    R.r1Home = await openClose(esc, true);
    history.replaceState(null, "", "#/dashboard");
    R.r2 = await openClose(esc, false);

    //  R3 라우트 이동 — 창이 떠 있는 동안 다른 화면으로 간다.
    await sleep(300);
    let routeCalls = 0;
    PM.pjvOpenProjectModal(1, () => { routeCalls++; });
    await sleep(600);
    location.hash = "#/nowhere";
    await sleep(800);
    R.r3Route = { hash: location.hash, calls: routeCalls };
    location.hash = "#/dashboard";
    await sleep(1500);

    //  R3 swap — 창 안의 후속 프로젝트 칩을 눌러 다른 프로젝트 창으로 바꾼다.
    let swapCalls = 0;
    PM.pjvOpenProjectModal(1, () => { swapCalls++; });
    let chip = null;
    for (let i = 0; i < 50 && !(chip = document.querySelector(".pjv-pm .pjv-edge-chip-link")); i++) await sleep(100);
    R.swapChip = !!chip;
    if (chip) {
      chip.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      await sleep(800);
      R.r3Swap = { hash: location.hash, calls: swapCalls, modals: document.querySelectorAll(".pjv-pm").length };
      esc();
      await sleep(800);
      R.r3SwapThenClose = location.hash;
    }
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
<style>html,body{margin:0}[hidden]{display:none!important}</style>
${SHELL}<pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${js.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "project-modal-close-", virtualTimeBudget: 60000, args: ["--window-size=1200,1600"] });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
const is = (got, want, n) => check(JSON.stringify(got) === JSON.stringify(want), n, got);
if (R.fatal || R.err) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
is(R.booted, true, "배선 — 실제 라우터가 대시보드를 그렸다");
const KEPT = { opened: true, same: true, hash: "#/dashboard", calls: 1 };
is(R.r1Esc, KEPT, "★ R1 Esc 로 닫으면 주소는 돌아오고, 대시보드는 그대로이고, pageReload 는 한 번");
is(R.r1X, KEPT, "★ R1 ✕ 로 닫아도 같다");
is(R.r1Back, KEPT, "★ R1 배경을 눌러 닫아도 같다");
is(R.r1Home, { ...KEPT, hash: "" }, "R1 해시 없이 연 홈도 대시보드를 유지하고 한 번만 갱신한다");
is(R.r2, { opened: true, same: false, hash: "#/dashboard", calls: 0 }, "★ R2 pageReload 없이 연 창을 닫으면 라우터가 대시보드를 다시 그린다");
is(R.r3Route, { hash: "#/nowhere", calls: 0 }, "R3 다른 화면으로 이동해 닫히면 히스토리를 되돌리지 않고 pageReload 도 안 부른다");
check(R.swapChip, "배선 — 창 안에 후속 프로젝트 칩이 그려졌다", R.swapChip);
is(R.r3Swap, { hash: "#/projects2/p/2", calls: 0, modals: 1 }, "R3 다른 프로젝트 창으로 바뀌면 히스토리를 되돌리지 않고 pageReload 도 안 부른다");
is(R.r3SwapThenClose, "#/dashboard", "R3 바뀐 창을 닫으면 한 번에 원래 주소로 — swap 이 히스토리를 쌓거나 되돌리지 않았다");
check(!(R.pageErrors || []).length, "W 페이지 예외 없음", R.pageErrors);
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
