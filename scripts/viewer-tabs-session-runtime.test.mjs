#!/usr/bin/env node
// #5577 곁칸 뷰어 탭은 그 세션 것만 — 셸(mountPanes)을 실제 크롬에 세워 본다.
//
//  신고(원준 2026-12-08): «곁칸 자료 아래 탭에 뷰어가 막 12개씩 열려 있다 … 들어가면 "자료 칸에서 파일을 두 번 누르면 여기에 열려요"
//   만 적혀 있다 … 원하는 탭에 가려면 하나씩 다 삭제해야 한다».
//  규칙은 viewer-tabs-session.test.mjs 가 값으로, 배선은 같은 파일 2부가 소스로 본다. 여기는 **셸을 실제로 세워** 그 둘이 이어졌는지
//  (마운트 순서 · 세션 알림 · 저장 · 뷰어 신호) 본다 — 소스 정규식으로는 고리가 끊겨도 초록이다(pane-shell-runtime 과 같은 까닭).
//  가짜는 fetch(자료 목록 · 파일 · 프로젝트 · 세션 파일) · ResizeObserver · IntersectionObserver 뿐. 셸 · 부품 · CSS 는 제품 그대로.
//
// 사양(엣지 표 — 행마다 단언 하나 이상):
//  R1 ★ 배치에 뷰어 셋 · 이 세션이 펴 둔 것 없음(다른 세션 것) → 열자마자 뷰어 0, 켜진 탭은 자료
//  R2 그중 하나만 이 세션 것 → 그 하나만 서고 이름은 그 파일 이름
//  R3 ★ 새 세션 자리로 가면(세션 알림) 그 뷰어가 걷히고, 그 세션을 다시 열면 돌아온다(새로고침을 건너서 — 저장된 목록)
//  R4 배치를 저장한 적 없는 프로젝트가 뷰어가 든 배치를 물려받아도 → 뷰어 0
//  R5 ★ 세션 폴더의 파일(프로젝트 사본 alt 있음)을 두 번 열면 탭 하나 · 다시 열어도(새로고침) 그 탭이 그 파일로 선다
//  R6 사본 없는 세션 파일을 두 번 열면 탭 하나 · 다시 열면 걷힌다(빈 뷰어로 남지 않는다)
//  R7 남의 프로젝트 파일(root)을 두 번 열면 탭 하나(종전 규칙 그대로)
//  R8 ★ 펴 둔 파일을 모르는 뷰어(사본 없는 세션 파일)를 닫고 [닫은 탭 다시 열기] → 빈 «뷰어» 가 서지 않는다(격리 리뷰)
//  R9 ★ 세션이 바뀌어 같은 번호의 탭이 새 세션의 파일을 펴면, 옛 세션의 링크를 다시 눌러도 그 탭을 갈아입히지 않는다(새 탭) — 격리 리뷰
//  W  페이지 오류 0 · 장면이 던지지 않았다
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 뷰어 탭 런타임 검증 미실행"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "20-dashboard.css", "40-v2.css", "42-v2-dock.css", "42-v2-panes.css", "45-v2-side-swap.css", "49-v2-ctx.css", "50-mobile.css"]
  .map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "export { mountPanes } from './web/v2/panes.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "PN", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const SRC = document.getElementById("pfsrc").textContent;
  const LAYOUT = "lively_panes_layout_v2";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const FS = new Map([["readme.md", "file"], ["notes.txt", "file"], ["docs", "dir"]]);
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const T = (t) => new Response(t, { status: 200, headers: { "content-type": "text/plain", "x-file-mtime": "1000", "x-file-size": String(t.length) } });
  window.__sessFiles = [];
  window.fetch = async (url) => {
    const u = new URL(url, "http://x/");
    if (u.pathname === "/api/ui/apps") return J({ apps: [] });
    if (/^\/api\/ui\/terminal\/sessions\/[^/]+\/apps$/.test(u.pathname)) return J({ apps: [] });
    if (/^\/api\/ui\/terminal\/sessions\/[^/]+\/file$/.test(u.pathname)) { window.__sessFiles.push(u.searchParams.get("path")); return T("세션 파일"); }
    const mm = /\/projects\/(\d+)(\/.*)?$/.exec(u.pathname);
    if (mm && mm[2] === "/files") { const q = u.searchParams.get("path") || ""; return J({ items: [...FS.keys()].filter((p) => !q && !p.includes("/")).map((p) => ({ name: p, type: FS.get(p), size: 5, mtime: 1000 })) }); }
    if (mm && mm[2] === "/file") { const p = u.searchParams.get("path") || ""; return FS.get(p) === "file" ? T("내용 " + p) : J({ error: "no" }, 404); }
    if (mm && !mm[2]) return J({ project: { id: Number(mm[1]), name: "P", status_category: "started" } });
    return J({ error: "no" }, 404);
  };
  localStorage.setItem("lively_ui_token", "t");
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(e) { setTimeout(() => this.cb([{ target: e, isIntersecting: true }]), 0); } unobserve() {} disconnect() {} };

  let handle = null;
  const mount = async (id = 7, sid = null) => {
    if (handle) { try { handle.destroy(); } catch (_) { /* 이미 */ } handle = null; }
    document.getElementById("app")?.remove();
    const host = document.createElement("div");
    host.id = "app"; host.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;display:flex;flex-direction:column;background:var(--bg)";
    document.body.append(host);
    const PN = (new Function(SRC + "\n;return PN;"))();
    handle = PN.mountPanes(host, { id, detail: { project: { id, name: "P" } }, data: () => ({ projects: [{ id, name: "P" }], sessions: [], loadedAt: Date.now() }), sessionId: sid, onOpenDrawer: () => {} });
    await sleep(400);
    return handle;
  };
  const keys = (z = "side") => $$(`#app .pn-pane[data-zone="${z}"] .pn-tabwrap`).map((w) => w.dataset.tab);
  const viewers = () => keys().filter((k) => /^editor/.test(k));
  const actKey = (z = "side") => $$(`#app .pn-pane[data-zone="${z}"] .pn-tabwrap`).find((w) => w.querySelector('.pn-tab[aria-selected="true"]'))?.dataset.tab || null;
  const label = (k) => $(`#app .pn-pane[data-zone="side"] .pn-tabwrap[data-tab="${k}"] .pn-tab`)?.getAttribute("aria-label") || null;
  const stored = (id = 7) => (JSON.parse(localStorage.getItem(LAYOUT) || "null")?.p || {})[id]?.side || null;
  const ed = () => JSON.parse(localStorage.getItem("pn_ed_path") || "{}");
  const open = async (detail) => { $("#app .pn-wrap").dispatchEvent(new CustomEvent("pn-viewer-open", { detail })); await sleep(250); };
  const popClose = () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); $$(".dash-pop").forEach((n) => n.remove()); };
  const wrapOf = (k) => $(`#app .pn-pane[data-zone="side"] .pn-tabwrap[data-tab="${k}"]`);
  const menuOf = async (k) => { popClose(); wrapOf(k).querySelector(".pn-tab").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 })); await sleep(80); return $$(".pn-ctx .pn-ctx-i, .pn-ctx button").filter((x) => x.textContent.trim()); };
  const pick = async (k, re) => { const it = (await menuOf(k)).find((x) => re.test(x.textContent.trim())); if (it) { it.click(); await sleep(200); } else popClose(); return !!it; };
  const fresh = () => { for (const k of [LAYOUT, "pn_view_by_sess", "pn_act_by_sess", "pn_ed_path", "pn_ed_tabs"]) localStorage.removeItem(k); };
  const plant = (lay, edMem, id = 7, extra = {}) => {
    fresh();
    localStorage.setItem(LAYOUT, JSON.stringify({ last: lay, p: { [id]: lay }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 }, ...extra }));
    localStorage.setItem("pn_ed_path", JSON.stringify(edMem));
  };
  const LAY = (side, act) => ({ main: ["sessions"], side, bottom: [], act: { main: "sessions", side: act, bottom: null }, sideOn: true, bottomOn: false, pin: [] });
  const three = () => LAY(["console", "files", "editor", "editor#2", "editor#3", "web"], "editor#3");

  try {
    // R1 — 다른 세션이 연 뷰어 셋
    plant(three(), { sOther: "readme.md", "sOther#2": "notes.txt", "sOther#3": "readme.md" });
    await mount(7, "sA");
    R.r1 = { viewers: viewers(), act: actKey(), all: keys(), stored: stored() };
    // R2 — 하나만 이 세션 것
    plant(three(), { "sA#2": "readme.md", sOther: "notes.txt" });
    await mount(7, "sA");
    R.r2 = { viewers: viewers(), label: label("editor#2") };
    // R3 — 새 세션 자리로(세션 알림) → 걷히고, sA 를 다시 열면 돌아온다
    handle.newSession(); await sleep(300);
    R.r3a = { viewers: viewers(), stored: stored() };
    await mount(7, "sA");
    R.r3b = { viewers: viewers(), label: label("editor#2") };
    // R4 — 새 프로젝트(9)가 뷰어가 든 배치를 물려받는다
    fresh();
    localStorage.setItem(LAYOUT, JSON.stringify({ last: three(), p: { 7: three() }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));
    localStorage.setItem("pn_ed_path", JSON.stringify({ sOther: "readme.md", "sOther#2": "notes.txt" }));
    await mount(9, "sNew");
    R.r4 = { viewers: viewers(), all: keys() };
    // R5 — 세션 폴더의 파일 · 프로젝트 사본 있음
    plant(LAY(["console", "files"], "files"), {});
    await mount(7, "sA");
    const s5 = { path: "out/readme.md", sid: "sA", node: "n1", alt: "readme.md" };
    await open(s5); await open(s5);
    R.r5a = { viewers: viewers(), mem: Object.entries(ed()).filter(([k]) => k === "sA" || k.startsWith("sA#")).map(([, v]) => v), sessFetch: window.__sessFiles.slice() };
    await mount(7, "sA");
    R.r5b = { viewers: viewers(), labels: viewers().map(label) };
    // R6 — 사본 없는 세션 파일
    plant(LAY(["console", "files"], "files"), {});
    await mount(7, "sA");
    const s6 = { path: "scratch/a.txt", sid: "sA", node: null };
    await open(s6); await open(s6);
    R.r6a = { viewers: viewers() };
    await mount(7, "sA");
    R.r6b = { viewers: viewers(), all: keys() };
    // R7 — 남의 프로젝트 파일(root)
    plant(LAY(["console", "files"], "files"), {});
    await mount(7, "sA");
    const s7 = { path: "project/9/x.md", root: "shared" };
    await open(s7); await open(s7);
    R.r7 = { viewers: viewers() };
    // R8 — 기억 못 하는 뷰어를 닫고 되살린다
    plant(LAY(["console", "files"], "files"), {});
    await mount(7, "sA");
    await open({ path: "scratch/b.txt", sid: "sA", node: null });
    const k8 = viewers()[0]; R.r8a = { viewers: viewers() };
    if (k8) { wrapOf(k8).querySelector(".pn-tab-x").click(); await sleep(200); }
    R.r8b = { viewers: viewers() };
    R.r8picked = await pick("files", /^닫은 탭 다시 열기/);
    R.r8c = { viewers: viewers(), labels: viewers().map(label) };
    // R9 — sY 에서 사본 없는 세션 파일을 «editor» 에 열고, 새 세션 자리(p7 — 같은 번호에 readme.md 를 기억)로 간 뒤 같은 링크를 다시 연다
    plant(LAY(["console", "files"], "files"), { p7: "readme.md" });
    await mount(7, "sY");
    const s9 = { path: "scratch/c.txt", sid: "sY", node: null };
    await open(s9);
    R.r9a = { viewers: viewers() };
    handle.newSession(); await sleep(300);
    R.r9b = { viewers: viewers(), label: label("editor") };
    await open(s9);
    R.r9c = { viewers: viewers(), mem: ed().p7 || null, labelEditor: label("editor") };
  } catch (e) { R.err = String(e && e.stack || e); }

  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="pfsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, copy: CSS, prefix: "viewer-tabs-", virtualTimeBudget: 60000, args: ["--window-size=1400,900"] });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const J = (v) => JSON.stringify(v);
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok    ${n}`); } else { fail++; console.error(`FAIL  ${n} — 실제 ${J(got)}`); } };
const r1 = R.r1 || {}, r2 = R.r2 || {}, r3a = R.r3a || {}, r3b = R.r3b || {}, r4 = R.r4 || {}, r5a = R.r5a || {}, r5b = R.r5b || {}, r6a = R.r6a || {}, r6b = R.r6b || {}, r7 = R.r7 || {};

check(J(r1.viewers) === "[]" && r1.act === "files" && Array.isArray(r1.stored) && !r1.stored.some((k) => /^editor/.test(k)),
  "R1 ★ 다른 세션이 연 뷰어 셋은 열자마자 걷힌다 — 빈 «뷰어» 가 안 서고 켜진 탭은 자료 · 저장된 배치에도 안 남는다", r1);
check(J(r2.viewers) === J(["editor#2"]) && r2.label === "readme.md", "R2 이 세션이 펴 둔 뷰어 하나만 선다 · 이름은 그 파일", r2);
check(J(r3a.viewers) === "[]" && J(r3b.viewers) === J(["editor#2"]) && r3b.label === "readme.md",
  "R3 ★ 다른 세션 자리로 가면 걷히고, 그 세션을 다시 열면(새로고침을 건너서) 그 뷰어가 돌아온다", { r3a, r3b });
check(J(r4.viewers) === "[]" && r4.all.includes("files"), "R4 물려받은 배치의 뷰어는 새 프로젝트에 빈 탭으로 서지 않는다", r4);
check(r5a.viewers?.length === 1 && J(r5a.mem) === J(["readme.md"]) && (r5a.sessFetch || []).includes("out/readme.md"),
  "R5 ★ 세션 파일을 두 번 열어도 탭 하나 · 그 프로젝트 사본 경로로 기억 · 처음엔 세션 파일을 읽는다", r5a);
check(r5b.viewers?.length === 1 && J(r5b.labels) === J(["readme.md"]), "R5 다시 열어도 그 탭이 그 파일로 선다(빈 뷰어가 아니다)", r5b);
check(r6a.viewers?.length === 1 && J(r6b.viewers) === "[]" && r6b.all.includes("files"), "R6 사본 없는 세션 파일 — 두 번 열어도 탭 하나 · 다시 열면 걷힌다(빈 뷰어로 안 남는다)", { r6a, r6b });
check(r7.viewers?.length === 1, "R7 남의 프로젝트 파일을 두 번 열어도 탭 하나", r7);
const r8a = R.r8a || {}, r8b = R.r8b || {}, r8c = R.r8c || {}, r9a = R.r9a || {}, r9b = R.r9b || {}, r9c = R.r9c || {};
check(r8a.viewers?.length === 1 && J(r8b.viewers) === "[]" && J(r8c.viewers) === "[]", "R8 ★ 펴 둔 파일을 모르는 뷰어는 닫은 뒤 되살려도 빈 «뷰어» 로 서지 않는다", { r8a, r8b, picked: R.r8picked, r8c });
check(J(r9a.viewers) === J(["editor"]) && J(r9b.viewers) === J(["editor"]) && r9b.label === "readme.md" && r9c.viewers?.length === 2 && r9c.mem === "readme.md" && r9c.labelEditor === "readme.md",
  "R9 ★ 세션이 바뀐 뒤 옛 세션의 링크는 새 탭에 — 새 세션이 펴 둔 뷰어(readme.md)를 갈아입히지 않는다", { r9a, r9b, r9c });
check(!R.err && !R.fatal && !(R.pageErrors || []).length, "W 페이지 오류 0 · 장면이 안 던졌다", { err: R.err, fatal: R.fatal, pageErrors: R.pageErrors });

console.log(`\n${pass} ok · ${fail} 실패`);
process.exit(fail ? 1 : 0);
