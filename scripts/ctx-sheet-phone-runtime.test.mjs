#!/usr/bin/env node
// 폰의 [⋯] 메뉴 = 화면 아래에서 올라오는 판, 그리고 자료 칸 파일 메뉴의 항목 — **런타임** 회귀 테스트 (#6565, 원준 2026-12-27)
//
// 신고: «세션 자료칸의 파일메뉴 저거 실화냐? 정리좀 해야하지 않겠냐? 다른 아이폰 앱보고». 데스크톱 우클릭 메뉴(열넷 + 단축키 글)가
//  폰에 그대로 떠 화면을 덮고 시계를 가렸다.
//
// 사양(엣지 표 — 행마다 단언 하나 이상):
//  S1  폰 폭에서 파일의 [⋯]            → 판이 화면 아래에 붙고 화면 안에 있다 · 막이 깔린다 · <html> 표시
//  S2  파일 하나                       → 내려받기 / 이름 바꾸기 · 옮기기 · 복사 · 복제 / 삭제 — 세 묶음, 삭제는 맨 끝
//  S3  단축키 글                       → 한 줄도 안 적힌다. 단축키가 아닌 부연은 그대로 적힌다
//  S4  여럿이 골라진 채 [⋯](방금 올린 것들) → 누른 그 파일 하나만 본다
//  S5  폴더의 [⋯]                      → «폴더 내려받기 (zip)» · 나머지는 같다
//  M1  맨 위 폴더에서 옮기기             → 같은 판의 내용이 바뀐다(메뉴는 여전히 하나) · «위 폴더» 묶음 없음(경계)
//  M2  하위 폴더에서 옮기기              → «위 폴더» 에 맨 위 폴더 · 지금 있는 폴더는 없다
//  M3  폴더를 옮기기                    → 자기 자신과 제 안쪽 폴더는 없다
//  M4  폴더를 고른다                    → 그 폴더로 옮기기 요청 1건
//  M5  갈 폴더가 하나도 없다             → 빈 판이 아니라 까닭을 적은 줄(누를 수 없음)
//  M6  [‹]                             → 앞 단으로 돌아온다
//  M7  폴더 목록이 아직 안 왔다           → «불러오는 중» 한 줄만(줄이 밀려 다른 폴더를 누르지 않게) · 오면 그 자리에서 목록이 된다
//  M8  폴더 목록을 못 받았다              → 까닭과 «다시 불러오기» · 누르면 다시 받아 목록이 된다
//  M9  방금 파일을 바꿨다(8초 안)          → 폴더 목록을 새로 받는다(지운 폴더 · 옛 이름이 남지 않는다)
//  T1  도구 줄의 [⋯]                    → 접힌 것이 없어도 선다 · 붙여넣기 · 정렬 · 보기 · 아이콘 크기가 있다
//  C1  막에서 시작하지 않은 클릭(길게 누른 그 손가락이 떨어짐) → 열린 채
//  C2  막을 누르는 순간                  → 아직 열린 채(밑의 화면이 그 클릭을 받지 않게) · 떨어질 때 닫힌다
//  C3  자판이 접혀 높이만 바뀐다(resize)  → 열린 채 · 폭이 바뀌면 닫힌다
//  C4  Escape · 손잡이                  → 닫힌다 · 닫힌 뒤 막도 <html> 표시도 남지 않는다
//  C5  막을 길게 누르거나 우클릭한다        → 그 메뉴 그대로(셸 메뉴로 갈아 끼우지 않는다) · 항목을 길게 눌렀다 떼도 그 일을 한다
//  C6  화면이 바뀐다(뒤로 가기)            → 닫힌다
//  C7  판을 끈다                         → 조금은 제자리 · 끄는 중 둘째 손가락이 닿으면 제자리 · 많이 끌면 닫힌다
//  L1  파일을 길게 누른다(iOS 는 contextmenu 를 안 낸다) → 그 파일의 메뉴 · 손을 떼도 파일이 열리지 않는다
//  L2  길게 누른 뒤 다른 자리의 클릭       → 버리지 않는다
//  L3  길게 누른 손가락이 떨어진 자리에 판의 항목이 있다 → 그 항목은 안 눌린다 · 새로 누르면 눌린다
//  B1  태블릿(손가락 · 넓은 폭)에서 폴더 120개 → 하위 메뉴가 화면 안에 있고 안에서 굴러간다
//  D1  넓은 화면(마우스)                 → 누른 자리에 뜨고 단축키 글이 있고 잘라내기가 있다 · 붙여넣기와 새 폴더는 빈 자리 메뉴에만 있다(#6565)
//  W1  페이지 오류 0
//
// fail-first: `SRC_ROOT=<변경 전 트리>` 로 물리면 S·M·T·C·L 이 빨갛고 D1 만 초록이다(2026-12-28 실측).
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = process.env.SRC_ROOT ? path.resolve(process.env.SRC_ROOT) : ROOT;
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 폰 메뉴 런타임 검증 미실행"); process.exit(0); }
const CSS = ["01-base.css", "42-v2-panes.css", "49-v2-ctx.css", "50-mobile.css"].map((f) => path.join(SRC_ROOT, "public/styles", f));
const bundle = buildSync({
  stdin: { contents: "export { filesPart } from './web/v2/panes-files.ts'; export { mountCtxMenus, registerCtxSurface } from './web/v2/ctx-registry.ts'; export { showCtxMenu, closeCtxMenu } from './web/v2/ctx-menu.ts';", resolveDir: SRC_ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "PF", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {}, errors = [];
  window.addEventListener("error", (e) => errors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => errors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
  //  화면 갱신이 돌지 않는 헤드리스라 올라오는 움직임은 끈다(PAGE 의 transition: none) — 다 올라온 자리만 잰다.
  //  헤드리스 창은 폰 폭으로 못 줄인다(하한 500) — 문턱의 답만 바꾼다. 판의 자리는 창 크기와 무관하게 잰다.
  let PHONE = true, COARSE = true;
  const mm = window.matchMedia.bind(window);
  window.matchMedia = (q) => (/^\(max-width: 640px\)$|hover: none/.test(q) ? { get matches() { return /hover/.test(q) ? COARSE : PHONE; }, media: q, addEventListener() {}, removeEventListener() {} } : mm(q));
  let W = 402; Object.defineProperty(window, "innerWidth", { configurable: true, get: () => W });
  localStorage.setItem("lively_ui_token", "t"); localStorage.setItem("lively_pn_files_note", "0");
  localStorage.setItem("lively_pn_files_sort", "name:asc"); localStorage.setItem("lively_pn_files_view", "icon");
  // ── 가짜 서버 ──
  const log = []; let DIRS, FILES, slow = 0, broken = false;
  const seed = () => { DIRS = ["가", "가/나", "다"]; FILES = ["보고서.txt", "사진.txt", "가/안.txt"]; };
  seed();
  const up = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const J = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  window.fetch = async (url, o = {}) => {
    const u = new URL(url, "http://x/"), r = u.pathname.replace(/^.*\/projects\/\d+/, ""), q = u.searchParams.get("path") || "";
    if (o.method && o.method !== "GET") log.push(r + " " + (o.body || ""));
    if (r === "/files") return J({ items: [...DIRS.map((p) => [p, "dir"]), ...FILES.map((p) => [p, "file"])].filter(([p]) => up(p) === q).map(([p, type]) => ({ name: p.split("/").pop(), type, size: 5, mtime: 1000 })) });
    if (r === "/shared/manifest") { const d = [...DIRS], f = [...FILES]; if (slow) await sleep(slow); return broken ? new Response("{}", { status: 500 }) : J({ files: f.map((p) => ({ path: p, size: 5, mtime: 1000 })), directories: d }); }
    if (r === "/move") { const b = JSON.parse(o.body); return J({ ok: true, moved: b.paths.map((p) => (b.to ? b.to + "/" : "") + p.split("/").pop()), failed: [] }); }
    return r === "/file" ? new Response("본문", { status: 200 }) : J({ ok: true });
  };
  document.body.dataset.ctxSurface = "shell"; PF.registerCtxSurface("shell", () => [{ label: "새 작업", run() {} }]);
  PF.mountCtxMenus(document.body, { longPress: true, menuKey: true });
  const opened = []; let part = null, host = null, dead = null;
  const mount = async (startDir) => {
    if (part) { dead.v = true; part.destroy(); host.remove(); }
    const d = dead = { v: false };
    host = document.createElement("div"); host.id = "host"; host.style.cssText = "position:fixed;left:0;top:0;width:900px;height:500px;display:flex;flex-direction:column";
    document.body.append(host);
    part = PF.filesPart({ id: 7, dead: () => d.v, startDir, openFile: (f) => opened.push(f.path) });
    host.append(part.root); part.tick && part.tick();
    for (let i = 0; i < 40 && !$("#host [data-fp]"); i++) await sleep(25);
  };
  const live = () => $$(".pn-ctx:not(.pop-out)");
  const labels = () => (live()[live().length - 1] ? [...live()[live().length - 1].querySelectorAll(".pn-ctx-i .pn-ctx-l")].map((n) => n.textContent) : []);
  const row = (t) => $$(".pn-ctx:not(.pop-out) .pn-ctx-i").find((b) => b.querySelector(".pn-ctx-l").textContent.startsWith(t));
  const P = (n, type, x = 5, y = 5) => n.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, clientX: x, clientY: y }));
  const click = (n) => n.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  const finger = (n) => n.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));   // 손가락이 만든 클릭(음성 안내 · 자판의 것은 detail 0)
  const touch = (n, type, ys) => n.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: ys.map((y, i) => new Touch({ identifier: i, target: n, clientX: 50, clientY: y })) }));
  const press = (n) => { P(n, "pointerdown"); P(n, "pointerup"); click(n); };
  const more = async (fp) => { press($(`#host [data-fp="${CSS.escape(fp)}"] .pn-fmore`)); await sleep(30); };
  const shut = async () => { PF.closeCtxMenu(); $("#host .pn-frename")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await sleep(330); };   // 열어 둔 이름칸도 거둔다
  const step = async (name, fn) => { try { R[name] = await fn(); } catch (e) { R[name] = { err: String(e && e.message || e) }; } await shut(); };

  await mount("");
  R.cards = $$("#host [data-fp]").map((n) => n.dataset.fp);
  await step("s1", async () => {
    await more("보고서.txt"); await sleep(700);
    const m = live()[0], b = m.getBoundingClientRect(), s = $(".pn-ctx-scrim"), c = s && s.getBoundingClientRect();
    return { n: live().length, bottom: Math.round(document.documentElement.clientHeight - b.bottom), top: b.top >= 0, full: Math.round(b.width) === document.documentElement.clientWidth,
      scrim: !!c && c.top <= 0 && c.bottom >= document.documentElement.clientHeight, mark: document.documentElement.classList.contains("pn-ctx-sheet-open"),
      labels: labels(), groups: [...m.querySelectorAll(".pn-ctx-grp")].map((g) => g.children.length), danger: [...m.querySelectorAll(".danger .pn-ctx-l")].map((n) => n.textContent),
      title: m.querySelector(".pn-ctx-title-t")?.textContent, text: m.textContent };
  });
  await step("s3", async () => {
    PF.showCtxMenu(5, 5, ["⌘C", "Ctrl+C", "⇧⌘N", "↩", "F2", "Delete", "뷰어 탭", "F학점", "Enterprise 요금제"].map((hint, i) => ({ label: "줄" + i, hint, run() {} })));
    return $$(".pn-ctx:not(.pop-out) .pn-ctx-hint").map((n) => n.textContent);
  });
  await step("s4", async () => {
    for (const fp of ["가", "보고서.txt", "사진.txt"]) $(`#host [data-fp="${fp}"]`).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    const before = $$("#host [data-fp].on").length;
    await more("사진.txt");
    return { before, labels: labels(), title: $(".pn-ctx-title-t")?.textContent };
  });
  await step("s5", async () => { await more("가"); return labels(); });
  await step("m1", async () => {
    await more("보고서.txt"); await sleep(120); press(row("옮기기")); await sleep(30);
    const deep = { n: live().length, labels: labels(), heads: $$(".pn-ctx-head").map((n) => n.textContent) };
    press($(".pn-ctx-back")); await sleep(30);
    return { ...deep, back: labels() };
  });
  await step("m3", async () => { await more("가"); await sleep(120); press(row("옮기기")); await sleep(30); return labels(); });
  await step("m4", async () => {
    await more("보고서.txt"); await sleep(120); press(row("옮기기")); await sleep(30); const n = log.length;
    press(row("나")); await sleep(120); return { reqs: log.slice(n), open: live().length };
  });
  await step("t1", async () => {
    const b = $("#host .pn-fmore-tools"), folded = $$("#host .pn-fold").length, shown = !!b && !b.hidden;
    if (shown) { press(b); await sleep(30); }
    return { shown, folded, labels: labels() };
  });
  await step("c1", async () => {
    await more("보고서.txt"); const s = $(".pn-ctx-scrim"); click(s); await sleep(20); const strayKeeps = live().length === 1;
    P(s, "pointerdown"); await sleep(20); const downKeeps = live().length === 1 && s.isConnected && !s.classList.contains("pop-out");
    P(s, "pointerup"); click(s); await sleep(20); const upCloses = live().length === 0;
    await sleep(330); return { strayKeeps, downKeeps, upCloses, left: $$(".pn-ctx, .pn-ctx-scrim").length, mark: document.documentElement.classList.contains("pn-ctx-sheet-open") };
  });
  await step("c3", async () => {
    await more("보고서.txt"); window.dispatchEvent(new Event("resize")); await sleep(20); const sameWidth = live().length === 1;
    W = 874; window.dispatchEvent(new Event("resize")); await sleep(20); W = 402; return { sameWidth, turned: live().length === 0 };
  });
  await step("c4", async () => {
    await more("보고서.txt"); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await sleep(20); const esc = live().length === 0; await sleep(330);
    await more("보고서.txt"); press($(".pn-ctx-grab")); await sleep(20); const grab = live().length === 0; await sleep(330);
    return { esc, grab, left: $$(".pn-ctx, .pn-ctx-scrim").length };
  });
  await step("l1", async () => {
    const n = $('#host [data-fp="사진.txt"]'), inner = n.querySelector(".pn-fname"); opened.length = 0;
    P(inner, "pointerdown", 40, 40); await sleep(620); const got = labels(), title = $(".pn-ctx-title-t")?.textContent;
    P(inner, "pointerup", 40, 40); click(inner); await sleep(30);
    return { got, title, opened: opened.slice(), stays: live().length === 1 };
  });
  await step("l2", async () => {
    const inner = $('#host [data-fp="사진.txt"] .pn-fname'); P(inner, "pointerdown", 40, 40); await sleep(620); P(inner, "pointerup", 40, 40);
    click(row("이름 바꾸기")); await sleep(60); return { editor: !!$("#host .pn-frename") };   // 음성 안내 · 키보드의 누름에는 pointerdown 이 없다
  });
  await step("l3", async () => {
    const inner = $('#host [data-fp="사진.txt"] .pn-fname'); P(inner, "pointerdown", 40, 40); await sleep(620); P(inner, "pointerup", 40, 40);
    finger(row("이름 바꾸기")); await sleep(60); const ran = !!$("#host .pn-frename"), stays = live().length === 1;
    const b = row("이름 바꾸기"); if (b) { P(b, "pointerdown"); P(b, "pointerup"); finger(b); } await sleep(60);
    return { ran, stays, then: !!$("#host .pn-frename") };
  });
  await step("c5", async () => {
    await more("보고서.txt"); await sleep(20); const s = $(".pn-ctx-scrim");
    P(s, "pointerdown", 40, 40); await sleep(620); const held = labels(); P(s, "pointerup", 40, 40);
    s.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); await sleep(20); const right = labels();
    const b = row("이름 바꾸기"); if (b) { P(b, "pointerdown", 40, 40); await sleep(620); P(b, "pointerup", 40, 40); finger(b); } await sleep(60);
    return { held, right, ran: !!$("#host .pn-frename") };
  });
  await step("c6", async () => { await more("보고서.txt"); await sleep(20); window.dispatchEvent(new Event("hashchange")); await sleep(20); return live().length; });
  await step("c7", async () => {
    await more("보고서.txt"); await sleep(20); const m = live()[0], h = m.querySelector(".pn-ctx-sh-head");
    const pull = (d) => { touch(h, "touchstart", [100]); touch(h, "touchmove", [110]); touch(h, "touchmove", [100 + d]); };
    pull(40); const moved = m.style.transform; await sleep(400); touch(h, "touchend", []); const back = m.style.transform === "" && live().length === 1;
    pull(40); touch(h, "touchstart", [140, 200]); const second = m.style.transform === "" && live().length === 1;
    pull(140); touch(h, "touchend", []); await sleep(20); return { moved, back, second, closed: live().length === 0 };
  });
  await step("m9", async () => {
    await more("보고서.txt"); await sleep(120); press(row("옮기기")); await sleep(30); press(row("다")); await sleep(120);
    DIRS = ["가", "라"]; part.tick(); await sleep(60); await more("보고서.txt"); await sleep(120); press(row("옮기기")); await sleep(60); const l = labels(); seed(); return l;
  });
  slow = 400; await mount(""); await sleep(60);
  await step("m7", async () => {
    await more("보고서.txt"); press(row("옮기기")); await sleep(30); const wait = labels(), off = !!row("폴더를")?.disabled; await sleep(500);
    return { wait, off, then: labels(), n: live().length };
  });
  slow = 0; broken = true; await mount(""); await sleep(60);
  await step("m8", async () => {
    await more("보고서.txt"); await sleep(120); press(row("옮기기")); await sleep(60); const l = labels(), heads = $$(".pn-ctx-head").map((n) => n.textContent);
    broken = false; press(row("새로고침")); await sleep(120); return { l, heads, then: labels() };
  });
  broken = false;
  await mount("가");
  await step("m2", async () => { await more("가/안.txt"); await sleep(120); press(row("옮기기")); await sleep(30); return { labels: labels(), heads: $$(".pn-ctx-head").map((n) => n.textContent) }; });
  DIRS = []; FILES = ["홀로.txt"]; await mount(""); await sleep(60);
  for (let i = 0; i < 40 && !$('#host [data-fp="홀로.txt"]'); i++) { part.tick(); await sleep(30); }
  await step("m5", async () => { await more("홀로.txt"); await sleep(120); press(row("옮기기")); await sleep(30); return { labels: labels(), off: !!row("옮길 폴더")?.disabled }; });
  // 태블릿 — 손가락이지만 넓다: 떠 있는 메뉴다
  PHONE = false; W = 1024; DIRS = Array.from({ length: 120 }, (_, i) => "폴더" + String(i).padStart(3, "0")); FILES = ["보고서.txt"]; await mount(""); await sleep(60);
  for (let i = 0; i < 40 && !$('#host [data-fp="폴더119"]'); i++) { part.tick(); await sleep(30); }
  await step("b1", async () => {
    await more("보고서.txt"); await sleep(120); press(row("옮기기")); await sleep(60);
    const m = $(".pn-ctx-sub"), b = m.getBoundingClientRect(), last = [...m.querySelectorAll(".pn-ctx-i")].pop(); last.scrollIntoView({ block: "nearest" }); const l = last.getBoundingClientRect();
    return { sheet: $$(".pn-ctx-scrim").length, rows: m.querySelectorAll(".pn-ctx-i").length, inside: b.top >= 0 && b.bottom <= innerHeight, last: l.bottom <= innerHeight && l.top >= 0 };
  });
  // 넓은 화면
  COARSE = false; W = 1280; seed(); await mount(""); await sleep(60);
  for (let i = 0; i < 40 && !$('#host [data-fp="보고서.txt"]'); i++) { part.tick(); await sleep(30); }
  await step("d1", async () => {
    $('#host [data-fp="보고서.txt"]').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 40 })); await sleep(30);
    const b = live()[0].getBoundingClientRect(); return { left: Math.round(b.left), labels: labels(), hints: $$(".pn-ctx-hint").length, scrim: $$(".pn-ctx-scrim").length };
  });
  R.errors = errors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8">${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0;height:100%}*{transition:none!important}</style><div id="toasts"></div><pre id="out">PENDING</pre><script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, copy: CSS, prefix: "ctx-sheet-", virtualTimeBudget: 40000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1200)); process.exit(1); }
const R = JSON.parse(res.text);
let pass = 0, fail = 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (ok, name, got) => { if (ok) { pass++; console.log("ok  " + name); } else { fail++; console.error(`FAIL  ${name} — ${JSON.stringify(got)}`); } };
if (R.fatal) check(false, "장면 오류", R.fatal);
const FILE = ["내려받기", "이름 바꾸기", "옮기기", "복사", "복제", "삭제"];
check(same(R.cards, ["가", "다", "보고서.txt", "사진.txt"]), "(배선) 가짜 서버 목록으로 칸 넷이 섰다", R.cards);
check(R.s1?.n === 1 && R.s1.bottom === 0 && R.s1.top && R.s1.full && R.s1.scrim && R.s1.mark, "S1 화면 아래에 붙은 판 · 화면을 덮는 막 · 표시", R.s1);
check(same(R.s1?.labels, FILE) && same(R.s1?.groups, [1, 4, 1]) && same(R.s1?.danger, ["삭제"]) && R.s1?.title === "보고서.txt", "S2 그 파일에 하는 일 여섯 · 세 묶음 · 삭제는 맨 끝", R.s1);
check(R.s1 && !/⌘|Ctrl|↩|⌫|F2/.test(R.s1.text || "⌘") && same(R.s3, ["뷰어 탭", "F학점", "Enterprise 요금제"]), "S3 단축키 글은 없고 다른 부연은 남는다", [R.s1?.text, R.s3]);
check(R.s4?.before > 1 && same(R.s4.labels, FILE) && R.s4.title === "사진.txt", "S4 여럿이 골라져 있어도 누른 그 파일 하나", R.s4);
check(same(R.s5, ["폴더 내려받기 (zip)", ...FILE.slice(1)]), "S5 폴더의 메뉴", R.s5);
check(R.m1?.n === 1 && same(R.m1.labels, ["가", "다", "나"]) && !R.m1.heads.includes("위 폴더"), "M1 옮기기 = 같은 판에서 폴더 고르기 · 맨 위에선 위 폴더 없음", R.m1);
check(same(R.m1?.back, FILE), "M6 [‹] 로 돌아온다", R.m1);
check(R.m2?.heads?.[0] === "위 폴더" && /맨 위 폴더/.test(R.m2.labels[0]) && !R.m2.labels.includes("가") && R.m2.labels.includes("나") && R.m2.labels.includes("다"), "M2 하위 폴더에선 위 폴더부터 · 지금 폴더는 없다", R.m2);
check(same(R.m3, ["다"]), "M3 폴더는 자기 자신과 제 안쪽으로 못 옮긴다", R.m3);
check(same(R.m4?.reqs, ['/move {"paths":["보고서.txt"],"to":"가/나"}']) && R.m4.open === 0, "M4 고른 폴더로 옮기기 요청 1건", R.m4);
check(R.m5?.labels?.length === 1 && R.m5.off, "M5 갈 폴더가 없으면 까닭을 적는다", R.m5);
check(same(R.m7?.wait, ["폴더를 불러오는 중입니다"]) && R.m7.off && same(R.m7.then, ["가", "다", "나"]) && R.m7.n === 1, "M7 받는 중이면 그렇게 적고, 오면 그 자리에서 목록이 된다", R.m7);
check(same(R.m8?.l, ["가", "다", "새로고침"]) && R.m8.heads.some((h) => /불러오지 못했습니다/.test(h)) && same(R.m8.then, ["가", "다", "나"]), "M8 못 받으면 까닭과 새로고침", R.m8);
check(same(R.m9, ["가", "라"]), "M9 파일을 바꾼 뒤에는 폴더 목록을 새로 받는다", R.m9);
check(R.t1?.shown && R.t1.folded === 4 && ["새 폴더", "붙여넣기", "정렬 기준", "보기", "아이콘 크기"].every((t) => R.t1.labels.includes(t)), "T1 휴대폰의 도구 줄은 찾기 · 올리기 · [⋯] 한 줄이고, 접은 것은 모두 [⋯] 안에 있다", R.t1);
check(R.c1?.strayKeeps, "C1 막에서 시작하지 않은 클릭은 못 닫는다", R.c1);
check(R.c1?.downKeeps && R.c1.upCloses, "C2 막은 손을 뗄 때 닫힌다", R.c1);
check(R.c3?.sameWidth && R.c3.turned, "C3 높이만 바뀌면 열린 채 · 폭이 바뀌면 닫힌다", R.c3);
check(R.c4?.esc && R.c4.grab && R.c4.left === 0 && R.c1?.left === 0 && !R.c1.mark, "C4 Esc · 손잡이로 닫히고 막과 표시가 남지 않는다", [R.c4, R.c1]);
check(same(R.c5?.held, FILE) && same(R.c5.right, FILE) && R.c5.ran, "C5 막을 길게 누르거나 우클릭해도 그 메뉴 · 길게 누른 항목도 눌린다", R.c5);
check(R.c6 === 0, "C6 화면이 바뀌면 닫힌다", R.c6);
check(R.c7?.moved === "translateY(40px)" && R.c7.back && R.c7.second && R.c7.closed, "C7 끌기 — 조금은 제자리 · 둘째 손가락도 제자리 · 많이 끌면 닫힌다", R.c7);
check(same(R.l1?.got, FILE) && R.l1.title === "사진.txt" && same(R.l1.opened, []) && R.l1.stays, "L1 길게 누르면 그 파일의 메뉴 · 손을 떼도 안 열린다", R.l1);
check(R.l2?.editor, "L2 길게 누른 뒤 메뉴 항목의 클릭은 버리지 않는다", R.l2);
check(R.l3 && !R.l3.ran && R.l3.stays && R.l3.then, "L3 길게 누른 손가락은 판의 항목을 누르지 않는다 · 새로 누르면 눌린다", R.l3);
check(R.b1?.sheet === 0 && R.b1.rows === 120 && R.b1.inside && R.b1.last, "B1 태블릿의 긴 하위 메뉴가 화면 안에서 굴러간다", R.b1);
check(R.d1?.left === 60 && R.d1.scrim === 0 && R.d1.hints > 0 && ["열기", "잘라내기", "경로 복사"].every((t) => R.d1.labels.includes(t)) && !["붙여넣기", "새 폴더"].some((t) => R.d1.labels.includes(t)), "D1 넓은 화면은 누른 자리에 뜬다 · 파일 메뉴에 폴더에 하는 일은 없다(#6565)", R.d1);
check(same(R.errors, []), "W1 페이지 오류 0", R.errors);
console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
