#!/usr/bin/env node
// #6629 곁칸 뷰어에서 같은 폴더의 파일 넘겨 보기 — 셸(mountPanes)을 실제 크롬에 세워 본다.
//
//  신고(원준 2026-12-20): «한 폴더 안에 여러 파일이 있으면 … 그 곁칸에서 다음 파일로 넘어가면서 … 스샷 8장 찍은거 보려면
//   하나 키고 하나 삭제하고 이런식으로 켰다 껐다를 너무 반복해야돼».
//  가짜는 fetch · ResizeObserver · IntersectionObserver 뿐. 셸 · 부품 · CSS 는 제품 그대로(viewer-tabs-session-runtime 과 같은 틀).
//
// 사양(행마다 단언 하나 이상):
//  F1 ★ 파일 셋 든 폴더에서 하나를 열면 «1 / 3» · 첫 파일이면 [이전] 꺼짐 · 폴더와 기계 파일은 안 센다
//  F2 ★ [다음] → 같은 탭에서 다음 파일(탭 수 그대로) · 순서는 자료 칸의 정렬
//  F3 ★ → 키(막 연 뒤, 아무 데도 안 누르고) · 마지막이면 [다음] 이 꺼지고 → 를 눌러도 그대로 · ← 로 돌아온다
//  F4 글칸(뷰어 밖의 textarea)에서 친 화살표 · 밖을 누른 뒤의 화살표는 안 넘긴다
//  F5 넘긴 뒤 다시 열면(새로고침) 넘겨 간 파일로 선다. 처음 파일을 다시 열면 새 탭(넘겨 보던 탭을 안 갈아입힌다)
//  F6 파일이 하나뿐인 폴더 → 넘기기가 안 선다 · 고치는 중에도 안 선다
//  F7 ★ 세션 폴더의 파일(사본 없음)도 넘긴다 · 넘긴 뒤 처음 파일을 다시 열면 새 탭
//  F8 세션 폴더의 파일(사본 있음) — 넘기면 옆 파일의 사본 경로로 기억한다
//  F9 폭 340px 에서 넘기기와 배율이 겹치지 않고 칸 안에 선다
//  F10 [다음] 을 빠르게 두 번 → 셋째 파일의 내용이 선다
//  F11 보는 동안 생긴 파일은 다음 8초 틱에 목록에 든다
//  F12 폴더 목록을 못 받으면 넘기기만 안 서고 파일은 그대로 열린다
//  F13 맨 위 폴더(폴더 이름 없음) · 파일이 정확히 둘 → «1 / 2» 에서 넘어간다
//  F14 키워서 옆으로 구를 수 있으면 화살표로 안 넘긴다
//  I1 ★ 막 열면 알약이 보인다 / I2 ★ 가만히 두면 걷힌다(보이지 않는다) / I3 ★ 그 칸 안에서 마우스를 움직이면 다시 선다
//  I4 칸 밖의 움직임으로는 다시 서지 않는다 / I5 걷힌 채 키로 넘기면 다시 선다 / I6 알약에 손을 얹고 있으면 걷지 않는다
//  P1 ★ 파일을 열어 두면 옆 파일을 미리 받는다 / P2 ★ 서버가 느려도(700ms) 미리 받은 파일은 넘기자마자 선다 · 넘길 때 폴더 목록을 다시 묻지 않는다
//  P3 옆 파일이 그 사이 바뀌면(목록의 판이 달라지면) 옛 내용을 펴지 않는다 / P4 미리 받기가 실패해도 넘기면 다시 받아 연다 / P5 큰 폴더라도 둘레 넷만 받는다
//  W  페이지 오류 0 · 장면이 던지지 않았다
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 파일 넘기기 런타임 검증 미실행"); process.exit(0); }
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
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const FS = new Map([["r1.txt", "file"], ["r2.txt", "file"], ["shots", "dir"], ["shots/a.txt", "file"], ["shots/b.txt", "file"], ["shots/c.txt", "file"],
    ["shots/sub", "dir"], ["shots/yarn.lock", "file"], ["one", "dir"], ["one/only.txt", "file"],
    ["data", "dir"], ["data/t.csv", "file"], ["data/c.json", "file"], ["data/bad.json", "file"]]);
  //  #6629 C2 — 표 · JSON 은 제 내용으로(나머지는 «내용 <경로>»)
  const BODY = { "data/t.csv": "월,매출\n1월,100\n2월,120", "data/c.json": '{"x":1,"y":[1,2]}', "data/bad.json": '{"x":1,' };
  const SESS = ["s1.txt", "s2.txt", "s3.txt"];
  let listDown = false;
  const LOG = []; let slow = 0; let failOnce = ''; const VER = {};
  const up = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const T = (t) => new Response(t, { status: 200, headers: { "content-type": "text/plain", "x-file-mtime": "1000", "x-file-size": String(t.length) } });
  window.fetch = async (url) => {
    const u = new URL(url, "http://x/");
    const q = u.searchParams.get("path") || "";
    if (/\/projects\/\d+\/files?$/.test(u.pathname)) LOG.push(u.pathname.split("/").pop() + ":" + q);
    if (slow && /\/projects\/\d+\/file$/.test(u.pathname)) await sleep(slow);
    if (failOnce && q === failOnce) { failOnce = ""; return J({ error: "x" }, 500); }
    if (u.pathname === "/api/ui/apps" || /\/terminal\/sessions\/[^/]+\/apps$/.test(u.pathname)) return J({ apps: [] });
    if (/\/terminal\/sessions\/[^/]+\/ls$/.test(u.pathname)) return J({ items: [{ name: "d", type: "dir" }, ...SESS.map((name) => ({ name, type: "file", size: 1, mtime: 1 }))] });
    if (/\/terminal\/sessions\/[^/]+\/file$/.test(u.pathname)) return T("세션 " + q);
    const mm = /\/projects\/(\d+)(\/.*)?$/.exec(u.pathname);
    if (mm && mm[2] === "/files") return listDown ? J({ error: "down" }, 500)
      : J({ items: [...FS.keys()].filter((p) => up(p) === q).map((p, i) => ({ name: p.split("/").pop(), type: FS.get(p), size: 5, mtime: VER[p] || 1000 + i })) });
    if (mm && mm[2] === "/file") return FS.get(q) === "file" ? T(BODY[q] ?? ("내용 " + q)) : J({ error: "no" }, 404);
    if (mm && !mm[2]) return J({ project: { id: Number(mm[1]), name: "P", status_category: "started" } });
    return J({ error: "no" }, 404);
  };
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(e) { setTimeout(() => this.cb([{ target: e, isIntersecting: true }]), 0); } unobserve() {} disconnect() {} };

  let handle = null;
  let host = null;
  const mount = async () => {
    if (handle) handle.destroy();
    const next = document.createElement("div");
    next.id = "app"; next.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;display:flex;flex-direction:column;background:var(--bg)";
    if (host) host.replaceWith(next); else document.body.append(next);
    host = next;
    const PN = (new Function(SRC + "\n;return PN;"))();
    handle = PN.mountPanes(host, { id: 7, detail: { project: { id: 7, name: "P" } }, data: () => ({ projects: [{ id: 7, name: "P" }], sessions: [], loadedAt: Date.now() }), sessionId: "sA", onOpenDrawer: () => {} });
    await sleep(400);
  };
  const start = async (sort = "name:asc") => {
    const lay = { main: ["sessions"], side: ["console", "files"], bottom: [], act: { main: "sessions", side: "files", bottom: null }, sideOn: true, bottomOn: false, pin: [] };
    localStorage.clear();
    localStorage.setItem("lively_ui_token", "t");
    localStorage.setItem("lively_panes_layout_v2", JSON.stringify({ last: lay, p: { 7: lay }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));
    localStorage.setItem("lively_pn_files_sort", sort);
    await mount();
  };
  const tabs = () => $$('#app .pn-pane[data-zone="side"] .pn-tabwrap').filter((w) => /^editor/.test(w.dataset.tab));
  const labels = () => tabs().map((w) => w.querySelector(".pn-tab").getAttribute("aria-label"));
  const open = async (detail) => { $("#app .pn-wrap").dispatchEvent(new CustomEvent("pn-viewer-open", { detail })); await sleep(300); };
  const ED = () => $$("#app .pn-ed").find((n) => n.getClientRects().length);
  const btn = (i) => ED().querySelectorAll(".pn-flip button")[i];
  //  수정 전 코드에는 단추가 없다 — 장면을 던지지 않고 «안 넘어갔다» 로 끝까지 재게 한다.
  const next = async () => { btn(1)?.click(); await sleep(300); };
  const key = async (k, t = document.body) => { t.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); await sleep(300); };
  const st = () => {
    const n = ED(), f = n && n.querySelector(".pn-flip");
    const common = { body: n ? n.querySelector(".pn-ed-stage").textContent : null, tabs: tabs().length };
    if (!f) return { on: false, ...common };
    return { on: !f.hidden && f.getClientRects().length > 0, lbl: f.textContent.trim(), prev: !btn(0).disabled, next: !btn(1).disabled, ...common };
  };

  try {
    await start();
    await open({ path: "shots/a.txt" }); R.f1 = st();
    await next(); R.f2 = st();
    await start("name:desc");
    await open({ path: "shots/a.txt" }); R.f2desc = st();

    await start();
    await open({ path: "shots/a.txt" });
    R.f3 = [];
    for (const k of ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft"]) { await key(k); R.f3.push(st()); }
    const ta = document.createElement("textarea");
    document.body.append(ta);
    await key("ArrowRight", ta); R.f4a = st();
    ta.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await key("ArrowRight"); R.f4b = st();
    await mount(); R.f5a = labels();
    await open({ path: "shots/a.txt" }); R.f5b = labels();

    await start();
    await open({ path: "one/only.txt" }); R.f6a = st();
    await open({ path: "shots/a.txt" });
    $$("#app button").find((b) => b.getAttribute("aria-label") === "고치기" && b.closest(".pn-ed-bar").textContent.includes("a.txt")).click();
    await sleep(300); R.f6b = { ...st(), edit: !!ED().querySelector("textarea") };

    await start();
    await open({ path: "out/s1.txt", sid: "sA", node: "n1" }); R.f7a = st();
    await next(); R.f7b = st();
    await open({ path: "out/s1.txt", sid: "sA", node: "n1" }); R.f7c = labels().sort();
    await start();
    await open({ path: "out/s1.txt", sid: "sA", node: null, alt: "shots/s1.txt" });
    await next(); R.f8 = { ...st(), mem: Object.values(JSON.parse(localStorage.getItem("pn_ed_path") || "{}")) };

    await start();
    await open({ path: "shots/a.txt" });
    if (btn(1)) {
      const n9 = ED(); n9.style.width = "340px"; n9.style.flex = "none";
      const box = (x) => { const r = x.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
      R.f9 = { ed: box(n9), flip: box(n9.querySelector(".pn-flip")), zoom: box(n9.querySelector(".pn-zoom:not(.pn-flip)")) };
    }
    btn(1)?.click(); btn(1)?.click(); await sleep(400); R.f10 = st();
    FS.set("shots/d.txt", "file"); await sleep(9000); R.f11 = st();
    const wide = document.createElement("div"); wide.style.cssText = "width:3000px;height:1px";
    ED().querySelector(".pn-ed-stage").append(wide);
    await key("ArrowRight"); R.f14 = st();

    await start();
    await open({ path: "shots/a.txt" });
    const foot = () => ED()?.querySelector(".pn-ed-foot");
    const vis = () => { const f = foot(); if (!f) return null; const z = f.querySelector(".pn-zoom:not(.pn-flip)");
      return { idle: f.classList.contains("pn-idle"), op: Number(getComputedStyle(z).opacity) }; };
    const mv = (t) => t.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, composed: true }));
    //  가상 시간에선 CSS 전환이 끝나지 않는다 — 걷힘(투명도)만 재려고 전환을 끈다.
    const noAnim = document.createElement("style"); noAnim.textContent = ".pn-zoom{transition:none!important}"; document.head.append(noAnim);
    R.i1 = vis();
    await sleep(2600); R.i2 = vis();
    mv(ED().querySelector(".pn-ed-stage")); await sleep(400); R.i3 = vis();
    await sleep(2600); mv(document.body); await sleep(400); R.i4 = vis();
    await key("ArrowRight"); R.i5 = vis();
    const fz = foot()?.querySelector(".pn-zoom:not(.pn-flip)");
    const realMatches = Element.prototype.matches;
    if (fz) foot().matches = function (q) { return q === ":hover" ? true : realMatches.call(this, q); };
    await sleep(2600); R.i6 = vis();

    //  #6629 C2 — CSV 는 표로 · JSON 은 들여 써서 · 깨진 JSON 은 원문 그대로
    await start();
    await open({ path: "data/t.csv" });
    { const t = ED()?.querySelector(".pn-ed-stage table.fp-table");
      R.c1 = t ? { th: [...t.querySelectorAll("thead th")].map((n) => n.textContent), td: [...t.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((n) => n.textContent)) } : { pre: ED()?.querySelector(".pn-ed-pre")?.textContent ?? null }; }
    await open({ path: "data/c.json" }); R.c2 = ED()?.querySelector(".pn-ed-pre")?.textContent ?? null;
    await open({ path: "data/bad.json" }); R.c3 = ED()?.querySelector(".pn-ed-pre")?.textContent ?? null;

    await start();
    await open({ path: "r1.txt" }); R.f13a = st();
    await next(); R.f13b = st();
    await start();
    listDown = true;
    await open({ path: "shots/a.txt" }); R.f12 = st();

    //  P — 미리 받기
    for (let i = 1; i <= 9; i++) FS.set("many/f" + i + ".txt", "file"); FS.set("many", "dir");
    listDown = false; await start(); slow = 700; LOG.length = 0;
    await open({ path: "many/f1.txt" }); await sleep(2600);
    R.p1 = LOG.slice(); LOG.length = 0;
    btn(1)?.click(); await sleep(60); R.p2 = { ...st(), list: LOG.filter((x) => x.startsWith("files:")).length };
    await sleep(3000);
    BODY["many/f3.txt"] = "바뀐 셋째"; VER["many/f3.txt"] = 9999;
    handle.tick?.(); await sleep(8600);
    btn(1)?.click(); await sleep(900); R.p3 = st();
    slow = 0; await start(); failOnce = "many/f2.txt";
    await open({ path: "many/f1.txt" }); await sleep(300);
    await next(); R.p4 = st();
  } catch (e) { R.err = String(e && e.stack || e); }

  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="pfsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, copy: CSS, prefix: "viewer-flip-", virtualTimeBudget: 90000, args: ["--window-size=1400,900"] });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);

let pass = 0, fail = 0;
const J = (v) => JSON.stringify(v);
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok    ${n}`); } else { fail++; console.error(`FAIL  ${n} — 실제 ${J(got)}`); } };
const is = (o, w) => !!o && Object.entries(w).every(([k, v]) => J(o[k]) === J(v));
const f3 = R.f3 || [], f9 = R.f9;
check(is(R.f1, { on: true, lbl: "1 / 3", prev: false, next: true, tabs: 1 }), "F1 ★ 파일 셋 — 1 / 3 · 첫 파일이면 [이전] 이 꺼진다", R.f1);
check(is(R.f2, { lbl: "2 / 3", prev: true, next: true, body: "내용 shots/b.txt", tabs: 1 }), "F2 ★ [다음] → 같은 탭에서 다음 파일", R.f2);
check(is(R.f2desc, { lbl: "3 / 3", next: false }), "F2 순서는 자료 칸의 정렬을 따른다", R.f2desc);
check(is(f3[0], { lbl: "2 / 3" }) && is(f3[1], { lbl: "3 / 3", next: false, body: "내용 shots/c.txt" }) && is(f3[2], { lbl: "3 / 3" }) && is(f3[3], { lbl: "2 / 3", tabs: 1 }), "F3 ★ ←·→ 키로 넘긴다 · 끝에서 멈춘다", f3);
check(is(R.f4a, { lbl: "2 / 3" }) && is(R.f4b, { lbl: "2 / 3" }), "F4 글칸의 화살표 · 밖을 누른 뒤의 화살표는 안 넘긴다", [R.f4a, R.f4b]);
check(J(R.f5a) === J(["b.txt"]) && J([...(R.f5b || [])].sort()) === J(["a.txt", "b.txt"]), "F5 다시 열면 넘겨 간 파일로 · 처음 파일은 새 탭", [R.f5a, R.f5b]);
check(is(R.f6a, { on: false, body: "내용 one/only.txt" }) && is(R.f6b, { on: false, edit: true }), "F6 파일 하나뿐 · 고치는 중엔 안 선다", [R.f6a, R.f6b]);
check(is(R.f7a, { lbl: "1 / 3" }) && is(R.f7b, { lbl: "2 / 3", body: "세션 out/s2.txt", tabs: 1 }) && J(R.f7c) === J(["s1.txt", "s2.txt"]), "F7 ★ 세션 폴더의 파일도 넘긴다 · 처음 파일은 새 탭", [R.f7a, R.f7b, R.f7c]);
check(is(R.f8, { body: "세션 out/s2.txt", tabs: 1 }) && J(R.f8?.mem) === J(["shots/s2.txt"]), "F8 사본이 있으면 옆 파일의 사본 경로로 기억한다", R.f8);
check(!!f9 && f9.flip.r > f9.flip.l && f9.flip.l >= f9.ed.l && f9.zoom.r <= f9.ed.r && f9.flip.b <= f9.ed.b && (f9.flip.r <= f9.zoom.l || f9.flip.b <= f9.zoom.t), "F9 340px 에서 넘기기와 배율이 안 겹친다", f9);
check(is(R.f10, { lbl: "3 / 3", body: "내용 shots/c.txt" }), "F10 빠르게 두 번 → 셋째 파일", R.f10);
check(is(R.f11, { lbl: "3 / 4", next: true }), "F11 보는 동안 생긴 파일이 목록에 든다", R.f11);
check(is(R.f12, { on: false, body: "내용 shots/a.txt" }), "F12 목록을 못 받으면 넘기기만 안 선다", R.f12);
check(is(R.f13a, { lbl: "1 / 2" }) && is(R.f13b, { lbl: "2 / 2", next: false, body: "내용 r2.txt" }), "F13 맨 위 폴더 · 파일이 정확히 둘", [R.f13a, R.f13b]);
check(is(R.f14, { lbl: "3 / 4" }), "F14 옆으로 구를 수 있으면 화살표로 안 넘긴다", R.f14);
check(is(R.i1, { idle: false, op: 1 }), "I1 ★ 막 열면 알약이 보인다", R.i1);
check(R.i2.idle && R.i2.op < .01, "I2 ★ 가만히 두면 걷힌다", R.i2);
check(R.i2.op > 0, "I2b ★ 투명도가 0 은 아니다 — 0 이면 아이폰이 뷰어 단추의 첫 누름을 버린다(#7089)", R.i2);
check(is(R.i3, { idle: false, op: 1 }), "I3 ★ 칸 안에서 움직이면 다시 선다", R.i3);
check(R.i4.idle && R.i4.op < .01, "I4 칸 밖의 움직임으로는 안 선다", R.i4);
check(!!R.i5 && R.i5.idle === false, "I5 걷힌 채 키로 넘기면 다시 선다", R.i5);
check(!!R.i6 && R.i6.idle === false, "I6 알약에 손을 얹고 있으면 걷지 않는다", R.i6);
check(!!R.c1 && J(R.c1.th) === J(["#", "월", "매출"]) && J(R.c1.td) === J([["1", "1월", "100"], ["2", "2월", "120"]]), "C1 CSV 는 표로 — 머리줄 · 줄 번호 · 칸(#6629 C2, 종전엔 글자 그대로)", R.c1);
check(R.c2 === '{\n  "x": 1,\n  "y": [\n    1,\n    2\n  ]\n}', "C2 한 줄 JSON 은 들여 써서 보인다", R.c2);
check(R.c3 === '{"x":1,', "C3 깨진 JSON 은 원문 그대로(보기가 내용을 바꾸지 않는다)", R.c3);
check((R.p1 || []).includes("file:many/f2.txt") && (R.p1 || []).includes("file:many/f4.txt") && !(R.p1 || []).includes("file:many/f6.txt"), "P1·P5 ★ 열어 두면 옆 파일 셋을 미리 받는다 · 폴더가 커도 둘레만", R.p1);
check(is(R.p2, { lbl: "2 / 9", body: "내용 many/f2.txt", list: 0 }), "P2 ★ 서버가 700ms 걸려도 넘기자마자(60ms) 선다 · 폴더 목록을 다시 안 묻는다", R.p2);
check(is(R.p3, { lbl: "3 / 9", body: "바뀐 셋째" }), "P3 그 사이 바뀐 옆 파일은 새 내용으로 선다", R.p3);
check(is(R.p4, { lbl: "2 / 9", body: "내용 many/f2.txt" }), "P4 미리 받기가 실패해도 넘기면 연다", R.p4);
check(!R.err && !R.fatal && !(R.pageErrors || []).length, "W 페이지 오류 0 · 장면이 안 던졌다", { err: R.err, fatal: R.fatal, pageErrors: R.pageErrors });

console.log(`\n${pass} ok · ${fail} 실패`);
process.exit(fail ? 1 : 0);
