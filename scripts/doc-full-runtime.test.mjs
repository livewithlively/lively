#!/usr/bin/env node
// 곁칸을 화면 폭으로 넓히기 · 문서만 크게 보기(#7089) — 셸(mountMobileChrome + mountPanes)을 실제 크롬에 세워 누른다.
//
//  원준 2026-12-30 «일반 아이폰 듀오에서 곁칸을 전체화면으로 볼 수 있게해주고 특히 곁칸중에 pdf html등은 그 문서만 뷰어 전체화면으로 …
//   듀오에서 그게 안돼서 오른쪽 반만하게 봐야돼». 펼친 듀오의 곁칸은 400px 로 고정이었다.
//  가짜는 fetch 와 앱 다리(webkit.messageHandlers)뿐이다. 셸 · 부품 · pdf.js · CSS 는 제품 그대로. 폭마다 크롬을 따로 띄운다
//   (앱 다리는 맨 바깥 창에서만 말하므로 액자로 폭을 흉내 내지 않는다).
//
// 사양(행마다 단언 하나 이상):
//  듀오를 펼친 화면(867px · 막대가 옆 열)
//   W1 [화면 폭으로 넓히기] → 곁칸이 화면 폭 · 이름이 [원래 폭으로 줄이기] 로 바뀌고 다시 누르면 400
//   W2 넓힌 채 닫았다 열면 400
//   D1 [문서만 크게 보기] → 곁칸이 화면 전체 · 탭 줄과 막대가 사라진다 · 닫기 단추가 손가락에 닿고 초점을 받는다
//   D2 PDF 는 세 장이 모두 서고 첫 장이 그려진다(갓 나온 기능이 없는 브라우저에서도) · 크게 보면 더 촘촘하게 다시 그린다
//   D3 닫기 → 400 으로 돌아온다 · 곁칸은 열려 있다 · 보던 자리(비율)가 남는다
//   D4 Esc 첫 번째는 크게 보기만 끝낸다 · 두 번째가 곁칸을 닫는다
//   D5 다른 화면으로 가면 크게 보기도 끝난다
//   D6 크게 보는 중에 다른 파일이 새 탭으로 열리면 끝난다
//   D7 HTML 은 크게 보고 돌아와도 액자가 다시 열리지 않는다(액자를 옮기지 않는다)
//   D9 못 여는 PDF(깨짐 · 암호)는 브라우저의 액자로 떨어지고 pdf.js 의 일꾼이 남지 않는다
//   D8 넓힌 곁칸에서 크게 봤다가 닫으면 넓힌 폭으로 돌아온다
//   N1 크게 보는 동안 앱에 막대를 둘 다 걷으라고 알리고 바탕색은 곁칸의 것 · 닫으면 둘 다 돌아온다
//   N2 크게 보는 중에 앱의 막대가 자리를 옮겨도(기기를 접거나 돌림) 보던 문서가 남는다
//  폰(560px · 막대가 위아래) P1 넓히기 단추는 없다(이미 화면 폭) · D1 · D3 · N1 이 같다
//  태블릿(820px · 앱 아님) T1 두 단추가 다 있고 D1 · D3 이 같다
//  데스크톱(1300px) X1 두 단추가 다 없다 · PDF 는 종전 액자로 연다
//  E 페이지 오류 없음
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정). 문서만 크게 보기 런타임 검증 미실행"); process.exit(0); }
const CSS = ["01-base", "03-components", "36-chat", "40-v2", "42-v2-dock", "42-v2-panes", "43-v2-topbar-search", "45-v2-side-swap", "47-v2-rail", "49-v2-ctx", "50-mobile", "51-tablet", "52-fold", "91-controls"]
  .map((f) => path.join(ROOT, `public/styles/${f}.css`)).filter(existsSync).map((f) => readFileSync(f, "utf8")).join("\n").replace(/<\/style/gi, "<\\/style");
const bundle = buildSync({
  stdin: { contents: "export { mountPanes } from './web/v2/panes.ts'; export { mountMobileChrome } from './web/v2/mobile.ts'; export { phoneDocumentId } from './web/v2/phone-native.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "PN", write: false, platform: "browser", target: "es2020", logLevel: "silent", define: { "import.meta.url": "__MODULE_URL" },
}).outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const PDFJS = path.join(ROOT, /"(node_modules\/pdfjs-dist\/[\w/]*build)"/.exec(readFileSync(path.join(ROOT, "scripts/build-web.mjs"), "utf8"))[1]);   // 제품이 싣는 판을 그대로 쓴다

async function PAGE(mode) {
  const R = {}, errors = [], msgs = [];
  window.addEventListener("error", (e) => errors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => errors.push("rej: " + String((e.reason && e.reason.stack) || e.reason)));
  const app = mode === "fold" || mode === "phone", touch = mode !== "desktop";
  let bars = mode === "fold" ? "side" : "top";
  //  조금 오래된 아이폰 — 갓 나온 기능이 없다. pdf.js 의 새 판은 이것이 없으면 문서를 열고도 그리지 못한다.
  for (const C of [Map, WeakMap]) for (const k of ["getOrInsertComputed", "getOrInsert"]) delete C.prototype[k];
  const workers = { made: 0, ended: 0 }, RealWorker = window.Worker;
  window.Worker = class extends RealWorker { constructor(...a) { super(...a); workers.made++; } terminate() { workers.ended++; super.terminate(); } };
  const real = window.matchMedia.bind(window);
  window.matchMedia = (q) => (/hover: none|pointer: coarse/.test(q) ? { matches: touch, media: q, addEventListener() {}, removeEventListener() {} } : real(q));
  const ready = (m) => window.dispatchEvent(new CustomEvent("lively:native-phone-ready", { detail: { version: 1, documentId: m.documentId, headerVisible: m.headerVisible, terminal: m.terminal, safeAreaTop: 0, keyboardInset: 0, bars } }));
  if (app) window.__native = (m) => { msgs.push(m); setTimeout(() => ready(m), 5); };
  window.__MODULE_URL = location.origin + "/app/lib/x.js";

  //  세 장짜리 PDF — 셋째 장만 가로다. 장마다 색칠한 네모가 하나 있다(그려졌는지 색으로 본다).
  const pdf = (() => {
    const sizes = [[595, 842], [595, 842], [842, 595]], obj = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Count 3 /Kids [${sizes.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}] >>`];
    for (const [i, [w, h]] of sizes.entries()) { const c = `0 0.5 0 rg 0 0 ${w} ${h} re f`; obj.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${4 + i * 2} 0 R >>`, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`); }
    let s = "%PDF-1.4\n"; const at = obj.map((o, i) => { const p = s.length; s += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; }), x = s.length;
    return s + `xref\n0 ${obj.length + 1}\n0000000000 65535 f \n${at.map((p) => String(p).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${obj.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  })();
  const FILES = { "a.pdf": ["application/pdf", pdf], "bad.pdf": ["application/pdf", "%PDF-1.4\n깨진 파일"], "b.html": ["text/html", "<!doctype html><html><body><h1>시안</h1></body></html>"] };
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, init) => {
    const u = new URL(String(url && url.url || url), location.href), q = u.searchParams.get("path") || "";
    if (!u.pathname.startsWith("/api/")) return realFetch(url, init);
    if (/\/projects\/7\/files$/.test(u.pathname)) return J({ items: q === "d" ? Object.keys(FILES).map((name) => ({ name, type: "file", size: 9, mtime: 1000 })) : [] });
    if (/\/projects\/7\/file$/.test(u.pathname)) { const f = FILES[q.replace(/^d\//, "")]; return f ? new Response(f[1], { headers: { "content-type": f[0], "x-file-mtime": "1000", "x-file-size": String(f[1].length) } }) : J({}, 404); }
    if (/\/projects\/7$/.test(u.pathname)) return J({ project: { id: 7, name: "P", status_category: "started" } });
    if (/apps$/.test(u.pathname)) return J({ apps: [] });
    return J({ error: "no" }, 404);
  };
  localStorage.setItem("lively_ui_token", "t");

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 5000) => { const t0 = performance.now(); while (performance.now() - t0 < ms) { try { if (fn()) return true; } catch (_) { /* 아직 */ } await sleep(20); } return false; };
  const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const all = (s) => [...document.querySelectorAll(s)].filter(vis);
  const root = document.getElementById("v2-root"), $ = (s) => all(s)[0] || null;
  const mc = PN.mountMobileChrome(root, document.getElementById("v2-side"), document.getElementById("v2-aside"));
  root.append(mc.scrim, mc.tabs);
  const narrow = mode !== "desktop";
  PN.mountPanes(document.getElementById("app"), {
    id: 7, detail: { project: { id: 7, name: "P" } }, sessionId: "box-a",
    data: () => ({ projects: [{ id: 7, name: "P" }], sessions: [{ id: "box-a", projectId: 7, label: "세션", live: true, alive: true }], loadedAt: Date.now() }),
    onOpenDrawer: () => mc.openAside(), onCloseDrawer: () => mc.closeAll(), onToggleDrawerWide: () => mc.toggleAsideWide(), watchDrawerWide: (fn) => mc.watchAsideWide(fn),
    mountSession: (h) => { const d = document.createElement("div"); d.className = "sc-wrap sc-mode-term"; h.append(d); return { destroy() {} }; },
  });
  const pane = document.querySelector('.pn-pane[data-zone="side"]');
  mc.setAsideTarget(pane); mc.setAsideKind("panes"); mc.setAside(true); mc.setRoute("#/s/box-a");
  if (app) await until(() => msgs.length && document.documentElement.classList.contains("v2-phone-app"));
  await sleep(150);

  const open = (p) => document.querySelector(".pn-wrap").dispatchEvent(new CustomEvent("pn-viewer-open", { detail: { path: p } }));
  const rect = () => { const r = pane.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
  const W = () => rect()[2], FULL = () => [0, 0, innerWidth, innerHeight];
  const isFull = () => JSON.stringify(rect()) === JSON.stringify(FULL()) && !all(".pn-pane .pn-tabs, .pn-dock, .pn-ed-bar").length;
  const opened = () => root.classList.contains("m-aside");
  const press = async (sel) => { const b = $(sel); if (!b) return false; b.click(); await sleep(60); return true; };
  const esc = async () => { document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await sleep(60); };
  const last = () => { const m = msgs.filter((x) => x.type === "state").pop(); return m && [m.headerVisible, m.dockVisible]; };
  const said = async (h, d) => { await until(() => { const l = last(); return l && l[0] === h && l[1] === d; }, 1500); return last(); };
  const canvas = () => document.querySelector(".pn-pdf-p canvas");
  const drawn = () => until(() => { const c = canvas(); return c && c.width > 0; }, 8000);
  const hits = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); };
  const color = () => { const c = canvas(); return [...c.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data]; };
  const hexOf = (e) => { const m = getComputedStyle(e).backgroundColor.match(/\d+/g).slice(0, 3); return "#" + m.map((n) => Number(n).toString(16).padStart(2, "0")).join(""); };

  try {
    open("d/a.pdf"); await until(() => $(".pn-ed-stage") && (narrow ? canvas() : document.querySelector(".pn-ed-stage iframe")), 8000); await sleep(100);
    R.start = { w: W(), opened: opened(), wide: all(".pn-pane-wide").length, full: all(".pn-ed-full").length, pages: document.querySelectorAll(".pn-pdf-p").length, frame: document.querySelectorAll(".pn-ed-stage iframe").length };
    if (narrow) {
      await drawn(); R.color = color();
      const stage = $(".pn-ed-stage"), before = canvas().width, w0 = W();
      stage.scrollTop = Math.round(stage.scrollHeight * 0.4); await sleep(80); const at0 = stage.scrollTop / stage.scrollHeight;
      R.pressed = await press(".pn-ed-full"); const x = $(".pn-ed-exit");
      R.d1 = { full: isFull(), hit: hits(x), focus: document.activeElement === x, bg: hexOf(pane) };
      if (app) R.n1 = await said(false, false), R.n1bg = (msgs.at(-1).header.background || "").toLowerCase();
      stage.scrollTop = 0; await until(() => canvas() && canvas().width > before, 8000); R.d2 = { before, after: canvas().width, wider: innerWidth > w0 }; stage.scrollTop = Math.round(at0 * stage.scrollHeight);
      if (mode === "fold") {   // 막대가 옆 열에서 위로 옮겨 간다(기기를 돌리거나 접음)
        bars = "top"; ready(msgs.at(-1)); await sleep(120); R.n2 = isFull(); bars = "side"; ready(msgs.at(-1)); await sleep(120); R.n2b = isFull();
      }
      R.exited = await press(".pn-ed-exit"); await sleep(200);
      R.d3 = { w: W(), was: w0, opened: opened(), at: Math.abs(stage.scrollTop / stage.scrollHeight - at0) < 0.03, tools: all(".pn-ed-bar").length };
      if (app) R.n1back = await said(mode === "fold", mode === "fold");
      await press(".pn-ed-full"); await esc(); const one = [isFull(), opened()]; await esc(); R.d4 = [one, opened()];
      mc.openAside(); await sleep(60); await press(".pn-ed-full"); const on = isFull(); window.dispatchEvent(new HashChangeEvent("hashchange")); await sleep(60); R.d5 = [on, document.documentElement.classList.contains("v2-docfull"), opened()];
      mc.openAside(); await sleep(60); await press(".pn-ed-full"); const on2 = isFull(); mc.setAsideTarget(null); R.d5b = [on2, document.documentElement.classList.contains("v2-docfull")]; mc.setAsideTarget(pane); await sleep(60);
      await press(".pn-ed-full"); const on3 = isFull(); open("d/b.html"); await until(() => $(".pn-ed-stage iframe")); await sleep(80); R.d6 = [on3, isFull(), opened(), all(".pn-ed-bar").length];
      const f = $(".pn-ed-stage iframe"); await sleep(300); let loads = 0; f.addEventListener("load", () => loads++);
      await press(".pn-ed-full"); const big = f.getBoundingClientRect().width; await press(".pn-ed-exit"); await sleep(250); R.d7 = [loads, Math.round(big) >= innerWidth - 1, f.isConnected];
      const w1 = { ...workers }; open("d/bad.pdf"); await until(() => { const v = $(".pn-ed-stage iframe"); return v && /^blob:/.test(v.src); }, 8000); await sleep(150);
      R.d9 = [/^blob:/.test($(".pn-ed-stage iframe")?.src || ""), document.querySelectorAll(".pn-ed-stage .pn-empty").length, workers.made - w1.made, workers.ended - w1.ended];
    }
    if (mode === "fold") {
      const name = () => $(".pn-pane-wide").getAttribute("aria-label"), a = [W(), name()]; await press(".pn-pane-wide"); const b = [W() === innerWidth, name()]; await press(".pn-pane-wide"); R.w1 = [a, b, [W(), name()]];
      await press(".pn-pane-wide"); mc.closeAll(); await sleep(60); mc.openAside(); await sleep(60); R.w2 = [W(), name()];
      await press(".pn-pane-wide"); await press(".pn-ed-full"); const g = isFull(); await press(".pn-ed-exit"); R.d8 = [g, W() === innerWidth, name(), all(".pn-ed-bar").length];
    }
  } catch (e) { errors.push("scene: " + String((e && e.stack) || e)); }
  R.size = [innerWidth, innerHeight]; R.errors = errors;
  document.getElementById("out").textContent = JSON.stringify(R) + "END" + "RESULT";
  document.getElementById("pending").removeAttribute("src");
}

let pass = 0, fail = 0;
const same = (got, want, n) => { const a = JSON.stringify(got), b = JSON.stringify(want); if (a === b) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — 기대 ${b} · 실제 ${a}`); } };
async function run(mode, width) {
  const html = `<!doctype html><html data-theme="light" lang="ko"><meta charset="utf-8"><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden><style>${CSS}
  html,body{margin:0;height:100%} *{transition:none!important;animation:none!important} #v2-root{position:fixed;inset:0}</style>
<div id="v2-root" class="rail-mode has-topbar topbar-web"><nav class="v2-side" id="v2-side"><a href="#/s/x">다른 세션</a></nav>
<main class="v2-main" style="display:flex;flex-direction:column"><div class="v2-tabpane" style="flex:1;min-height:0;display:flex;flex-direction:column"><div id="app" style="flex:1;min-height:0;display:flex;flex-direction:column"></div></div></main><aside class="v2-aside" id="v2-aside"></aside></div>
<pre id="out" hidden>PENDING</pre><script>${mode === "fold" || mode === "phone" ? "window.webkit={messageHandlers:{livelyPhoneChrome:{postMessage:(m)=>window.__native&&window.__native(m)}}};" : ""}</script><script>${bundle}</script><script>(${PAGE.toString().replace(/<\/script/gi, "<\\/script")})(${JSON.stringify(mode)});</script>`;
  const got = readOut(await dumpDom(chrome, { html, prefix: `doc-full-${mode}-`, serve: true, realTime: true, timeoutMs: 40000, copy: [path.join(PDFJS, "pdf.min.mjs"), path.join(PDFJS, "pdf.worker.min.mjs")], args: [`--window-size=${width},760`] }));
  if (!got.text) { fail++; console.error(`FAIL  ${mode} — 페이지가 결과를 안 냈다\n${String(got.out).slice(-600)}`); return null; }
  return JSON.parse(got.text);
}
for (const [mode, width, w, wide] of [["fold", 867, 400, 1], ["phone", 560, 560, 0], ["tablet", 820, 420, 1]]) {
  const R = await run(mode, width); if (!R) continue;
  const t = (s) => `${mode} ${s}`, inner = R.size[0];
  same(R.errors, [], t("E 페이지 오류 없음"));
  same(R.start, { w: mode === "phone" ? inner : w, opened: true, wide, full: 1, pages: 3, frame: 0 }, t("P1 · T1 열면 단추가 서고 PDF 는 세 장이 다 선다"));
  same(R.color, [0, 128, 0, 255], t("D2 첫 장이 그려진다"));
  same([R.pressed, R.d1?.full, R.d1?.hit, R.d1?.focus], [true, true, true, true], t("D1 문서만 화면 전체 · 닫기가 손가락에 닿고 초점을 받는다"));
  if (mode === "phone") same([R.d2?.wider, R.d2?.after === R.d2?.before], [false, true], t("D2 폭이 같으면 다시 그리지 않는다"));
  else same([R.d2?.wider, R.d2?.after > R.d2?.before], [true, true], t("D2 넓어지면 더 촘촘하게 다시 그린다"));
  same([R.exited, R.d3], [true, { w: R.d3?.was, was: R.d3?.was, opened: true, at: true, tools: 1 }], t("D3 닫으면 원래 폭 · 곁칸은 열린 채 · 보던 자리"));
  same(R.d4, [[false, true], false], t("D4 Esc 는 크게 보기부터 끝내고 그다음 곁칸을 닫는다"));
  same(R.d5, [true, false, false], t("D5 다른 화면으로 가면 끝난다"));
  same(R.d5b, [true, false], t("D5 곁칸이 다른 화면의 것으로 바뀌어도 끝난다"));
  same(R.d6, [true, false, true, 1], t("D6 다른 파일이 새 탭으로 열리면 끝난다"));
  same(R.d7, [0, true, true], t("D7 HTML 액자는 다시 열리지 않는다"));
  same(R.d9, [true, 0, 1, 1], t("D9 못 여는 PDF 는 액자로 떨어지고 일꾼을 거둔다"));
  if (mode !== "tablet") {
    same([R.n1, R.n1bg], [[false, false], R.d1?.bg], t("N1 앱의 막대를 둘 다 걷고 바탕을 잇는다"));
    //  폰은 서랍이 열려 있으면 원래 막대가 걷혀 있다(탭 막대는 서랍 위에 서지 않는다) — 듀오만 옆 열이 돌아온다.
    same(R.n1back, mode === "fold" ? [true, true] : [false, false], t("N1 닫으면 앱의 막대가 원래대로"));
  }
  if (mode === "fold") {
    same([R.n2, R.n2b], [true, true], t("N2 막대가 자리를 옮겨도 보던 문서가 남는다"));
    same(R.w1, [[400, "화면 폭으로 넓히기"], [true, "원래 폭으로 줄이기"], [400, "화면 폭으로 넓히기"]], t("W1 넓히고 되돌린다"));
    same(R.w2, [400, "화면 폭으로 넓히기"], t("W2 닫았다 열면 원래 폭"));
    same(R.d8, [true, true, "원래 폭으로 줄이기", 1], t("D8 넓힌 곁칸에서 크게 봤다가 닫으면 넓힌 폭"));
  }
}
{
  const R = await run("desktop", 1300);
  if (R) { same(R.errors, [], "desktop E 페이지 오류 없음"); same([R.start.wide, R.start.full, R.start.pages, R.start.frame], [0, 0, 0, 1], "X1 데스크톱은 두 단추가 없고 PDF 는 액자로 연다"); }
}
console.log(`\n#7089 곁칸 넓히기 · 문서만 크게 보기: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
