#!/usr/bin/env node
// #5858 (상민님 2026-12-01) — 실제 크롬에서 잰다. 세 지시:
//  ① «웹터미널 화면 우측 가장자리에 비활성화된 스크롤바가 의미없이 자리차지하는데 이거 없애고 웹터미널 내용 화면으로 채워줘»
//  ② «좌측 사이드바 스크롤바 공간차지해서 없애놨는데, 이거 사이드바섹션 호버하면 별도 width 안차지하고 이 사이드바 우측에 오버레이되는방식으로 스크롤바보이게해줘»
//  ③ «모든세션화면에서 웹터미널 상단에 세션이름이랑 #nnnn 으로 된 세션 번호 보이는 그 줄의 경계선 … 지금 현재 최대로 줄였을때 모습이 디폴트로해주고,
//     드래그로 늘릴수있게 해줘»
//
// 엣지 표(행마다 단언 하나 이상):
//  T0 밑판 — 고치기 전 xterm 은 막대 폭을 open 때 재고 0 이면 15 로 친다(헤드리스 = 덮는 막대라 15) · 그만큼 칸이 준다
//  T1 터미널 칸 수 — 막대 폭을 빼지 않는다: cols = floor(칸 너비 / 글자 폭) (FitAddon 이 parseInt 로 읽는 너비 그대로)
//  T2 오른쪽 빈 띠 — 화면(.xterm-screen) 오른쪽 끝 ↔ 칸 내용 오른쪽 끝 < 글자 한 칸
//  T3 막대 감춤 — .xterm-viewport 의 scrollbar-width: none(terminal.html) · 막대 폭 0(offsetWidth = clientWidth)
//  T4 굴리기는 그대로 — scrollLines · 휠이 버퍼를 오르내린다(막대를 감춰도 뷰포트는 스크롤 칸이다)
//  T5 배선 — terminal.ts 가 term.open(host) 뒤 · 그 뒤 첫 맞춤(applyFit · fitTerm · fit.fit)보다 먼저 dropScrollbarGutter(term) 를 부른다
//  T6 새 헬퍼에 xterm 내부가 없거나 모양이 다른 값(null · {} · {_core:{}} · 숫자 아닌 폭) — 던지지 않고 아무것도 안 바꾼다
//  O1 막대 칸은 목록 바로 뒤의 높이 0 칸 — 붙이기 전후로 목록 · 구역의 크기가 같다 · 네이티브 막대는 여전히 폭 0(#5568 S1)
//  O2 트랙 세로 = 목록 안쪽 높이 − 위아래 여백 2 · 썸 오른쪽 끝 = 구역 오른쪽 끝 − 1 · 썸이 목록 상자와 겹치지 않는다(구역 여백 8)
//  O3 썸 길이 = max(24, 트랙 × 보이는 높이 / 전체 높이) · 맨 위 / 가운데 / 맨 아래 자리가 비율대로
//  O4 평소엔 안 보이고 누름을 통과시킨다 · 손가락으로 굴리면(.act) 보였다가 0.9초 뒤 걷힌다
//  O5 호버 — (hover: hover) 기기에서 .v2-side:hover 일 때 보인다(CSS 규칙 — 헤드리스는 호버를 못 만든다)
//  O6 끌기 — 썸을 50px 끌면 목록이 50 / 움직일 거리 × (전체 − 보이는 높이) 만큼 따라간다 · 끄는 동안 .drag(보인다) · 놓으면 걷힌다
//  O7 막대 위 휠 — 목록이 그만큼 굴러간다
//  O8 넘칠 것이 없는 목록 — .on 이 없고 .act 여도 안 보인다
//  O9 내용이 늘면 썸이 다시 잰 길이가 된다(MutationObserver)
//  O10 같은 목록에 두 번 불러도 막대 하나 · 떨어져 나간 목록은 다음 붙이기에서 거둔다(관찰이 남지 않는다)
//  O11 배선 — side.ts listAfter(구역 · 앱 사이드바가 목록을 그릴 때마다 지나는 자리)가 sideScrollbar(node) 를 부른다
//  O12 새 헬퍼에 부모 없는 목록(떨어진 노드) — 던지지 않고 막대를 안 단다
//  O13 경계 — 전체 = 보이는 + 1 이면 넘침이 아니다(안 그림) · + 2 면 그린다
//  O14 경계 — 목록 안쪽 높이 28(여백 4 + 최소 썸 24) 이면 안 그림 · 29 면 그린다
//  O15 경계 — 아주 긴 목록(트랙 × 보이는 / 전체 < 24)이면 썸 = 24
//  H1 기본 = 최소 — HEAD_H.def === HEAD_H.min === 52 · CSS 기본 --pn-bighead-h: 52px · 113px 대체값이 남아 있지 않다
//  H2 기본 화면 — 저장값이 없으면 칸에 값을 안 적고(CSS 52) 한 줄 머리(hd-one) · 탭 줄은 선 아래(hd-hang)
//  H3 늘릴 수 있다 — ↑ 는 52 아래로 안 간다 · ↓ 로 56 · 크게 늘리면 두 줄 머리 · 두 번 누르면 52 로(저장 지움) · 저장은 새 키(v2.head.h2)
//  H4 옛 저장값(v2.head.h — 옛 기본 113 에 견준 값)은 읽지 않고 지운다 · 새 키의 값은 읽는다
//  H5 경계 — 새 키 51 · 151 은 버리고(null) 52 · 150 은 읽는다
//  H6 한 줄 머리에서 제목이 길어도 실행 설정(AI · 모델 · 추론강도)이 연결 상태 글과 겹치지 않는다. 제목이 …로 줄어 자리를 낸다(#6933)
//
// fail-first: SRC_ROOT=<이 변경 전 트리>(git archive origin/main web public | tar -x) 로 돌리면 T1 · T2 · T3 · T5 · T6 · O* · H1~H5 가 빨갛다
//  (T0 · T4 는 밑판 — 그 트리에서도 초록이다). xterm(public/vendor)과 esbuild 는 늘 이 트리의 것을 쓴다.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = process.env.SRC_ROOT ? path.resolve(process.env.SRC_ROOT) : ROOT;
const read = (p) => readFileSync(path.join(SRC_ROOT, p), "utf8");
const has = (p) => existsSync(path.join(SRC_ROOT, p));

let pass = 0, fail = 0;
const check = (cond, n, why = "") => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n}${why ? " — " + why : ""}`); } };
const j = (o) => JSON.stringify(o);
const done = () => { console.log(`\n#5858 스크롤 막대 · 머리 줄: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`); process.exit(fail ? 1 : 0); };

// ── 소스 배선(크롬 없이) ──────────────────────────────────────────────────────────────
{
  const term = has("web/standalone/terminal.ts") ? read("web/standalone/terminal.ts") : "";
  //  자리 — term.open(host) 뒤 · 그 뒤 첫 맞춤(applyFit · fitTerm · fit.fit) 앞. 막대 폭은 open 때 재고, 칸 수는 맞춤 때 낸다.
  const iOpen = term.indexOf("term.open(host);");
  const iDrop = iOpen < 0 ? -1 : term.indexOf("dropScrollbarGutter(term);", iOpen);
  const iFit = iOpen < 0 ? -1 : (() => { const k = term.slice(iOpen).search(/\b(applyFit|fitTerm)\(\)|\bfit\.fit\(\)/); return k < 0 ? -1 : iOpen + k; })();
  check(iOpen > 0 && iDrop > iOpen && iFit > iDrop, "T5 배선 — term.open(host) 뒤, 첫 맞춤보다 먼저 dropScrollbarGutter(term) 를 부른다", j({ iOpen, iDrop, iFit }));
  const side = read("web/v2/side.ts");
  const after = (/function listAfter\(keep: ListKeep\): void \{[\s\S]*?\n\}/.exec(side) || [""])[0];
  check(/import \{ sideScrollbar \} from '\.\/side-scrollbar\.js';/.test(side) && after.includes("sideScrollbar(node);"),
    "O11 배선 — side.ts listAfter 가 sideScrollbar(node) 를 부른다", after.slice(0, 160) || "listAfter 를 못 찾았다");
  const rail = read("public/styles/47-v2-rail.css");
  check(/@media \(hover: hover\) \{\s*\.v2-side:hover \.v2-oscroll\.on \.v2-oscroll-thumb \{ opacity: 1; visibility: visible; pointer-events: auto;/.test(rail),
    "O5 호버 — (hover: hover) 기기에서 사이드바에 손을 얹으면(.v2-side:hover) 넘치는 목록의 막대가 보이고 잡힌다");
  const grip = read("web/v2/head-grip.ts"), panes = read("public/styles/42-v2-panes.css");
  const styles = ["42-v2-panes.css", "42-v2-dock.css", "36-chat.css"].map((f) => read(`public/styles/${f}`)).join("\n");
  check(/export const HEAD_H = \{ def: 52, min: 52, max: 150 \} as const;/.test(grip) && /\.pn-wrap \{ --pn-head-h: 42px; --pn-bighead-h: 52px;/.test(panes) && !/--pn-bighead-h, 113px/.test(styles),
    "H1a 기본 = 최소 52 — HEAD_H.def · CSS 기본(.pn-wrap) · 대체값이 같은 값이다", j({ def: (/def: (\d+)/.exec(grip) || [])[1], css: (/--pn-bighead-h: (\d+px)/.exec(panes) || [])[1] }));
}

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 런타임 검증(T · O · H)을 건너뜁니다(CHROME_BIN 으로 지정)"); done(); }
const ARGS = ["--window-size=1280,900"];
const esc = (s) => s.replace(/<\/script/gi, "<\\/script");
const parse = (dom, what) => {
  const { text, out } = readOut(dom);
  if (text == null) { check(false, `${what} — 페이지가 결과를 내지 않았다`, String(out ?? dom.slice(-600))); return null; }
  const R = JSON.parse(text);
  if (R.error) { check(false, `${what} — 페이지 스크립트 오류`, R.error); return null; }
  return R;
};

// ── T — 터미널: 실제 xterm 5.5 + fit 애드온 + terminal.html 의 스타일 + terminal.ts 의 dropScrollbarGutter ─────────────
{
  const VENDOR = path.join(ROOT, "public/vendor/xterm");
  const TM = buildSync({
    entryPoints: [path.join(SRC_ROOT, "web/standalone/terminal.ts")], bundle: true, format: "iife", globalName: "TM", write: false,
    platform: "browser", target: "es2020", define: { TERMJS_BUILD: JSON.stringify("test") }, logLevel: "silent",
  }).outputFiles[0].text;
  const termStyle = (/<style>([\s\S]*?)<\/style>/.exec(read("public/terminal.html")) || ["", ""])[1];
  //  헤드리스(--headless=old + 가상 시간)는 그리기 프레임을 돌리지 않는다 — rAF 도 scroll 이벤트도 오지 않는다. xterm 은 스크롤 영역 높이 ·
  //   scrollTop 맞춤을 rAF 로 하고 버퍼 동기를 scroll 이벤트로 하므로, 다른 런타임 시험(pane-dock-runtime 등)과 같은 대역을 xterm 보다 먼저 건다:
  //   rAF = setTimeout 16 · scroll 이벤트는 브라우저 대신 우리가 쏜다(scrolled).
  const PAGE = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="xterm.min.css">
<style>${termStyle.replace(/<\/style/gi, "<\\/style")}</style>
<style>html,body{height:auto;overflow:visible} *{transition:none!important;animation:none!important}
#box{width:640px;height:300px;display:flex;flex-direction:column}</style>
<div id="box"><div id="term-host"></div></div><pre id="out">PENDING</pre>
<script>window.requestAnimationFrame = function (cb) { return setTimeout(function () { cb(performance.now()); }, 16); }; window.cancelAnimationFrame = function (id) { clearTimeout(id); };</script>
<script src="xterm.min.js"></script><script src="addon-fit.min.js"></script>
<script type="text/plain" id="tmsrc">${esc(TM)}</script>
<script>
var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
var TM = (new Function(document.getElementById('tmsrc').textContent + '\\n;return TM;'))();
(async function () {
  var R = {};
  try {
    var host = document.getElementById('term-host');
    R.missing = typeof TM.dropScrollbarGutter !== 'function';
    var make = function (fix) {
      var t = new Terminal({ fontSize: 13, fontFamily: 'monospace', scrollback: 10000 });
      var f = new FitAddon.FitAddon(); t.loadAddon(f); t.open(host);
      var sbw0 = t._core.viewport.scrollBarWidth;
      if (fix && !R.missing) TM.dropScrollbarGutter(t);
      f.fit();
      return { t: t, sbw0: sbw0 };
    };
    var info = function (t) {
      var cs = getComputedStyle(host), hr = host.getBoundingClientRect();
      var scr = host.querySelector('.xterm-screen'), vp = host.querySelector('.xterm-viewport');
      return { cols: t.cols, W: parseInt(cs.width, 10), cw: t._core._renderService.dimensions.css.cell.width,
        gap: (hr.right - parseFloat(cs.paddingRight)) - scr.getBoundingClientRect().right,
        vpSW: getComputedStyle(vp).scrollbarWidth, vpGutter: vp.offsetWidth - vp.clientWidth };
    };
    var a = make(false); await sleep(60);
    R.base = info(a.t); R.base.sbw = a.sbw0;
    a.t.dispose(); host.replaceChildren();
    var b = make(true); await sleep(60);
    R.fix = info(b.t);
    // T6 — 모양이 다른 값: 던지지 않고 아무것도 안 바꾼다
    if (R.missing) R.t6 = { missing: true };
    else {
      var odd = { _core: { viewport: { scrollBarWidth: '15' } } }, errs = [];
      [null, undefined, {}, { _core: null }, { _core: {} }, { _core: { viewport: null } }, odd].forEach(function (v) {
        try { TM.dropScrollbarGutter(v); } catch (e) { errs.push(String(e)); }
      });
      R.t6 = { errs: errs, odd: odd._core.viewport.scrollBarWidth };
    }
    var lines = []; for (var i = 0; i < 300; i++) lines.push('줄 ' + i);
    await new Promise(function (r) { b.t.write(lines.join('\\r\\n') + '\\r\\n', r); });
    await sleep(60);
    var vp = host.querySelector('.xterm-viewport');
    var buf = function () { return b.t.buffer.active; };
    //  뷰포트 맞춤은 그 자리에서 한다(고정 대기에 기대지 않는다). 브라우저에선 xterm 이 rAF 로 scrollTop 을 버퍼 자리로 맞추고, 그때 생기는
    //   scroll 이벤트 하나를 «무시» 표지로 삼킨다. 헤드리스는 scroll 이벤트가 안 오고 그 rAF(대역)도 늦을 수 있다 — 종전 판은 80ms 기다린 뒤
    //   scroll 을 쏘았는데, 맞추기 전에 쏜 판이 있었고 xterm 이 옛 scrollTop(맨 아래)을 진짜로 알아 버퍼를 도로 끌어내렸다
    //   (CI 실측 2026-12-01 #1862 머지 큐 run 46591477405: y1 282 = base · st1 4230 — 로컬 동시 8 × 24 회에서 1 회 재현).
    //   그래서 xterm 의 즉시 맞춤(syncScrollArea(true) → _innerRefresh)을 부르고, 브라우저가 쏠 scroll 을 곧바로 대신 쏜다. 아래는 await 없이 이어진다.
    var sync = function () { b.t._core.viewport.syncScrollArea(true); vp.dispatchEvent(new Event('scroll')); };
    sync();
    R.scroll = { base: buf().baseY, y0: buf().viewportY, room: vp.scrollHeight - vp.clientHeight };
    b.t.scrollLines(-20);
    R.scroll.y1 = buf().viewportY;   // 버퍼는 곧바로 옮긴다
    sync();
    R.scroll.y1b = buf().viewportY; R.scroll.st1 = vp.scrollTop;   // 뷰포트를 맞춘 뒤에도 그 자리다
    host.querySelector('.xterm-screen').dispatchEvent(new WheelEvent('wheel', { deltaY: -400, deltaMode: 0, bubbles: true, cancelable: true }));
    R.scroll.st2 = vp.scrollTop;   // 휠이 막대 없는 뷰포트를 실제로 굴렸나(xterm 이 scrollTop 을 직접 민다)
    vp.dispatchEvent(new Event('scroll'));   // 브라우저가 쏠 scroll — 버퍼가 뷰포트를 따라간다
    R.scroll.y2 = buf().viewportY;
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})();
</script>`;
  const dom = await dumpDom(chrome, { html: PAGE, prefix: "sb5858-term-", args: ARGS, virtualTimeBudget: 15000,
    copy: ["xterm.min.js", "xterm.min.css", "addon-fit.min.js"].map((f) => path.join(VENDOR, f)) });
  const R = parse(dom, "T 터미널");
  if (R) {
    const { base, fix, scroll } = R;
    check(base.sbw === 15 && base.cols === Math.max(2, Math.floor((base.W - 15) / base.cw)),
      "T0 밑판 — 고치기 전엔 막대 폭(재서 0 이면 15)을 빼고 칸 수를 낸다", j(base));
    check(!R.missing && fix.cols === Math.max(2, Math.floor(fix.W / fix.cw)) && fix.cols > base.cols,
      "T1 터미널 칸 수 — 막대 폭을 빼지 않고 칸 너비 전부로 낸다(종전보다 칸이 는다)", j({ missing: R.missing, fix, baseCols: base.cols }));
    check(fix.gap >= -0.5 && fix.gap < fix.cw, "T2 오른쪽 빈 띠 — 화면 오른쪽 끝과 칸 끝 사이가 글자 한 칸보다 좁다", j({ gap: fix.gap, cw: fix.cw, baseGap: base.gap }));
    check(fix.vpSW === "none" && fix.vpGutter === 0, "T3 막대 감춤 — .xterm-viewport 에 막대가 없고(scrollbar-width: none) 폭도 0", j({ sw: fix.vpSW, gutter: fix.vpGutter }));
    check(scroll.base > 0 && scroll.room > 0 && scroll.y0 === scroll.base && scroll.y1 === scroll.base - 20 && scroll.y1b === scroll.y1 && scroll.st2 < scroll.st1 && scroll.y2 < scroll.y1b,
      "T4 굴리기는 그대로 — 막대 없는 뷰포트도 스크롤 칸이다 · scrollLines · 휠이 버퍼를 오르내린다", j(scroll));
    check(!R.t6.missing && R.t6.errs.length === 0 && R.t6.odd === "15",
      "T6 xterm 내부가 없거나 모양이 다른 값 — 던지지 않고 아무것도 안 바꾼다", j(R.t6));
  }
}

// ── O — 사이드바 목록의 겹쳐 뜨는 막대: 실제 CSS(01 · 40 · 47) + web/v2/side-scrollbar.ts ──────────────────────
{
  let SB = "";
  try {
    SB = buildSync({ entryPoints: [path.join(SRC_ROOT, "web/v2/side-scrollbar.ts")], bundle: true, format: "iife", globalName: "SB", write: false,
      platform: "browser", target: "es2020", logLevel: "silent" }).outputFiles[0].text;
  } catch (_) { SB = ""; }
  if (!SB) check(false, "O0 web/v2/side-scrollbar.ts 가 없다(이 변경 전 트리) — O1~O15 를 잴 수 없다");
  else {
    const css = ["01-base.css", "40-v2.css", "47-v2-rail.css"].map((f) => read(`public/styles/${f}`)).join("\n").replace(/<\/style/gi, "<\\/style");
    const rows = (n, w = "줄") => Array.from({ length: n }, (_, i) => `<div class="row">${w} ${i}</div>`).join("");
    //  경계 목록(O13 · O14) — 여백 0 · 높이 고정으로 안쪽 높이(clientHeight)와 전체 높이(scrollHeight)를 정확히 만든다
    const fixed = (id, h, inner) => `<div class="v2-app-list" id="${id}" style="flex:none;height:${h}px;padding:0;margin:0"><div style="height:${inner}px"></div></div>`;
    const PAGE = `<!doctype html><html data-theme="light" lang="ko"><meta charset="utf-8"><style>${css}
html,body{margin:0} *{transition:none!important;animation:none!important}
#wrap{display:flex;height:600px} .v2-side{width:280px;height:600px;flex:none} .row{height:30px;line-height:30px}</style>
<div id="wrap"><nav class="v2-side" id="side"><section class="v2-app-space" id="sec"><div class="v2-app-space-head">목록</div><div class="v2-app-list" id="list">${rows(60)}</div></section></nav>
<nav class="v2-side" id="side2"><section class="v2-app-space" id="sec2"><div class="v2-app-space-head">짧은 목록</div><div class="v2-app-list" id="short">${rows(3)}</div></section></nav>
<nav class="v2-side" id="side3"><section class="v2-app-space" id="sec3">${fixed("e1", 100, 101)}${fixed("e2", 100, 102)}${fixed("h28", 28, 200)}${fixed("h29", 29, 200)}<div class="v2-app-list" id="long" style="flex:none;height:200px">${rows(2000)}</div></section></nav></div>
<pre id="out">PENDING</pre>
<script type="text/plain" id="sbsrc">${esc(SB)}</script>
<script>
//  헤드리스는 그리기 프레임을 안 돌린다(rAF · scroll 이벤트 · ResizeObserver 가 안 온다) — 위 T 와 같은 대역. scrollTop 을 바꾼 뒤엔 scroll 이벤트를 우리가 쏜다.
window.requestAnimationFrame = function (cb) { return setTimeout(function () { cb(performance.now()); }, 16); }; window.cancelAnimationFrame = function (id) { clearTimeout(id); };
var SB = (new Function(document.getElementById('sbsrc').textContent + '\\n;return SB;'))();
var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
var frames = function () { return sleep(50); };
var scrollTo = function (l, y) { l.scrollTop = y; l.dispatchEvent(new Event('scroll')); return frames(); };
var $ = function (id) { return document.getElementById(id); };
var box = function (n) { var b = n.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
var vis = function (n) { var c = getComputedStyle(n); return { op: c.opacity, vis: c.visibility, pe: c.pointerEvents }; };
var onOf = function (l) { var s = l.nextElementSibling; return !!s && s.classList.contains('v2-oscroll') && s.classList.contains('on'); };
(async function () {
  var R = {};
  try {
    var list = $('list'), sec = $('sec');
    var before = { list: box(list), sec: box(sec) };
    SB.sideScrollbar(list); await frames();
    var bar = list.nextElementSibling, track = bar.querySelector('.v2-oscroll-track'), thumb = bar.querySelector('.v2-oscroll-thumb');
    R.o1 = { isBar: bar.classList.contains('v2-oscroll'), barH: box(bar).h, before: before, list: box(list), sec: box(sec),
      gutter: list.offsetWidth - list.clientWidth, sw: getComputedStyle(list).scrollbarWidth };
    R.o2 = { on: bar.classList.contains('on'), track: box(track), thumb: box(thumb), list: box(list), sec: box(sec),
      inTop: box(list).y + list.clientTop, ch: list.clientHeight, sh: list.scrollHeight };
    R.o3 = {};
    await scrollTo(list, 0); R.o3.top = { thumb: box(thumb), track: box(track) };
    await scrollTo(list, Math.round((list.scrollHeight - list.clientHeight) / 2));
    R.o3.mid = { thumb: box(thumb), track: box(track), st: list.scrollTop, ch: list.clientHeight, sh: list.scrollHeight };
    await scrollTo(list, list.scrollHeight); R.o3.bot = { thumb: box(thumb), track: box(track) };
    R.o4 = { rest: vis(thumb) };
    list.dispatchEvent(new Event('touchmove')); await frames();
    R.o4.act = bar.classList.contains('act'); R.o4.shown = vis(thumb);
    await sleep(1100); R.o4.gone = bar.classList.contains('act'); R.o4.after = vis(thumb);
    await scrollTo(list, 0);
    var t = box(thumb), x = t.x + t.w / 2, y = t.y + t.h / 2;
    thumb.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, button: 0, buttons: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    R.o6 = { drag: bar.classList.contains('drag'), shown: vis(thumb) };
    thumb.dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, buttons: 1, clientX: x, clientY: y + 50, bubbles: true, cancelable: true }));
    R.o6.st = list.scrollTop; R.o6.ch = list.clientHeight; R.o6.sh = list.scrollHeight;
    thumb.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, button: 0, clientX: x, clientY: y + 50, bubbles: true, cancelable: true }));
    R.o6.after = bar.classList.contains('drag');
    await scrollTo(list, 0);
    thumb.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, deltaMode: 0, bubbles: true, cancelable: true }));
    R.o7 = { st: list.scrollTop };
    var short = $('short'); SB.sideScrollbar(short); await frames();
    var sbar = short.nextElementSibling; sbar.classList.add('act');
    R.o8 = { on: sbar.classList.contains('on'), shown: vis(sbar.querySelector('.v2-oscroll-thumb')) };
    await scrollTo(list, 0);
    var th0 = box(thumb).h;
    for (var i = 0; i < 60; i++) { var d = document.createElement('div'); d.className = 'row'; d.textContent = '더 ' + i; list.append(d); }
    await frames();
    R.o9 = { th0: th0, th1: box(thumb).h, track: box(track).h, ch: list.clientHeight, sh: list.scrollHeight };
    // O12 — 부모 없는 목록(떨어진 노드)
    var n0 = SB.sideScrollbarCount(), lone = document.createElement('div'); lone.className = 'v2-app-list';
    try { SB.sideScrollbar(lone); R.o12 = { threw: false }; } catch (e) { R.o12 = { threw: String(e) }; }
    R.o12.sib = !!lone.nextElementSibling; R.o12.n = SB.sideScrollbarCount() - n0;
    // O13 · O14 · O15 — 경계
    ['e1', 'e2', 'h28', 'h29', 'long'].forEach(function (id) { SB.sideScrollbar($(id)); });
    await frames();
    var dims = function (id) { var l = $(id); return { ch: l.clientHeight, sh: l.scrollHeight, on: onOf(l) }; };
    R.edge = { e1: dims('e1'), e2: dims('e2'), h28: dims('h28'), h29: dims('h29'), long: dims('long'),
      longThumb: box($('long').nextElementSibling.querySelector('.v2-oscroll-thumb')).h };
    // O10 — 두 번 · 떨어져 나간 목록 거두기(짧은 목록의 구역을 걷고 새 구역 · 새 목록을 단다)
    SB.sideScrollbar(list); await frames();
    R.o10 = { bars: sec.querySelectorAll('.v2-oscroll').length, n0: SB.sideScrollbarCount() };
    $('sec2').remove();
    var s3 = document.createElement('section'); s3.className = 'v2-app-space';
    var l3 = document.createElement('div'); l3.className = 'v2-app-list'; l3.innerHTML = list.innerHTML; s3.append(l3); $('side2').append(s3);
    SB.sideScrollbar(l3); await frames();
    R.o10.n1 = SB.sideScrollbarCount();
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})();
</script>`;
    const dom = await dumpDom(chrome, { html: PAGE, prefix: "sb5858-side-", args: ARGS, virtualTimeBudget: 15000 });
    const R = parse(dom, "O 사이드바 막대");
    if (R) {
      const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
      const { o1, o2, o3, o4, o6, o8, o9, o10, o12, edge } = R;
      check(o1.isBar && o1.barH === 0 && near(o1.list.w, o1.before.list.w, 0) && near(o1.list.h, o1.before.list.h, 0) && near(o1.sec.h, o1.before.sec.h, 0) && o1.gutter === 0 && o1.sw === "none",
        "O1 막대 칸 = 목록 바로 뒤 높이 0 칸 — 목록 · 구역 크기가 붙이기 전과 같고 네이티브 막대는 폭 0", j(o1));
      const trackH = o2.ch - 4;
      check(o2.on && near(o2.track.y, o2.inTop + 2) && near(o2.track.h, trackH) && near(o2.thumb.r, o2.sec.r - 1) && o2.thumb.x >= o2.list.r - 0.5,
        "O2 트랙 = 목록 안쪽 높이 − 4 · 썸 오른쪽 끝 = 구역 끝 − 1 · 목록 상자와 안 겹친다", j(o2));
      const th = Math.min(trackH, Math.max(24, Math.round(trackH * o2.ch / o2.sh)));
      const maxY = trackH - th;
      const midY = Math.round(o3.mid.st / (o3.mid.sh - o3.mid.ch) * maxY);
      check(near(o2.thumb.h, th) && near(o3.top.thumb.y, o3.top.track.y) && near(o3.mid.thumb.y - o3.mid.track.y, midY) && near(o3.bot.thumb.b, o3.bot.track.b),
        "O3 썸 길이 = max(24, 트랙 × 보이는 / 전체) · 맨 위 · 가운데 · 맨 아래 자리가 비율대로", j({ th, got: o2.thumb.h, top: o3.top, midY, mid: o3.mid.thumb.y - o3.mid.track.y, bot: o3.bot }));
      check(o4.rest.op === "0" && o4.rest.vis === "hidden" && o4.rest.pe === "none" && o4.act && o4.shown.op === "1" && o4.shown.vis === "visible" && o4.shown.pe === "auto" && !o4.gone && o4.after.op === "0",
        "O4 평소엔 안 보이고 누름을 통과시킨다 · 손가락으로 굴리면 보였다가 0.9초 뒤 걷힌다", j(o4));
      const want = 50 / maxY * (o6.sh - o6.ch);
      check(o6.drag && o6.shown.op === "1" && near(o6.st, want, 2) && !o6.after, "O6 끌기 — 썸을 50px 끌면 목록이 비율대로 따라간다 · 끄는 동안만 .drag", j({ ...o6, want }));
      check(near(R.o7.st, 120, 1), "O7 막대 위 휠 — 목록이 그만큼 굴러간다", j(R.o7));
      check(!o8.on && o8.shown.op === "0" && o8.shown.vis === "hidden", "O8 넘칠 것이 없는 목록 — .on 이 없고 .act 여도 안 보인다", j(o8));
      const th1 = Math.min(o9.track, Math.max(24, Math.round(o9.track * o9.ch / o9.sh)));
      check(o9.th1 < o9.th0 && near(o9.th1, th1), "O9 내용이 늘면 썸이 다시 잰 길이가 된다", j({ ...o9, want: th1 }));
      check(o10.bars === 1 && o10.n1 === o10.n0, "O10 같은 목록에 두 번 → 막대 하나 · 떨어져 나간 목록은 다음 붙이기에서 거둔다(관찰 수가 그대로)", j(o10));
      check(o12.threw === false && !o12.sib && o12.n === 0, "O12 부모 없는 목록 — 던지지 않고 막대를 안 단다", j(o12));
      check(edge.e1.sh === edge.e1.ch + 1 && !edge.e1.on && edge.e2.sh === edge.e2.ch + 2 && edge.e2.on,
        "O13 경계 — 전체 = 보이는 + 1 은 넘침이 아니다 · + 2 면 그린다", j({ e1: edge.e1, e2: edge.e2 }));
      check(edge.h28.ch === 28 && !edge.h28.on && edge.h29.ch === 29 && edge.h29.on, "O14 경계 — 안쪽 높이 28 은 안 그리고 29 는 그린다", j({ h28: edge.h28, h29: edge.h29 }));
      check(edge.long.on && near(edge.longThumb, 24, 0.5), "O15 경계 — 아주 긴 목록이면 썸 = 최소 24", j({ long: edge.long, thumb: edge.longThumb }));
    }
  }
}

// ── H — 머리 줄 높이: 실제 head-grip.ts(core.js 의 el 만 대역) + 42-v2-panes.css ─────────────────────────────
{
  const stub = { name: "stub-core", setup(b) {
    b.onResolve({ filter: /(^|\/)core\.js$/ }, () => ({ path: "core-stub", namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ loader: "js", contents:
      "export function el(tag, attrs) { var d = document.createElement(tag); for (var k in (attrs || {})) { if (k === 'class') d.className = attrs[k]; else d.setAttribute(k, String(attrs[k])); } return d; }" }));
  } };
  const HG = (await build({ entryPoints: [path.join(SRC_ROOT, "web/v2/head-grip.ts")], bundle: true, format: "iife", globalName: "HG", write: false,
    platform: "browser", target: "es2020", logLevel: "silent", plugins: [stub] })).outputFiles[0].text;
  const css = ["01-base.css", "42-v2-panes.css"].map((f) => read(`public/styles/${f}`)).join("\n").replace(/<\/style/gi, "<\\/style");
  const PAGE = `<!doctype html><meta charset="utf-8"><style>${css}</style>
<div class="pn-wrap" id="wrap"><div id="ghost"></div></div><pre id="out">PENDING</pre>
<script type="text/plain" id="hgsrc">${esc(HG)}</script>
<script>
var HG = (new Function(document.getElementById('hgsrc').textContent + '\\n;return HG;'))();
(function () {
  var R = {};
  try {
    localStorage.clear();
    localStorage.setItem('v2.head.h', '113');   // 옛 키 — 옛 기본(113)에 견주어 적힌 값
    var wrap = document.getElementById('wrap');
    var saved = HG.savedHeadH();
    HG.applyHeadH(wrap, saved);
    var grip = HG.headGrip(); document.getElementById('ghost').append(grip);
    var cur = function () { return getComputedStyle(wrap).getPropertyValue('--pn-bighead-h').trim(); };
    var key = function (k) { grip.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); return cur(); };
    R.h1 = { def: HG.HEAD_H.def, min: HG.HEAD_H.min, max: HG.HEAD_H.max };
    R.h2 = { saved: saved, inline: wrap.style.getPropertyValue('--pn-bighead-h'), css: cur(), one: wrap.classList.contains('hd-one'), hang: wrap.classList.contains('hd-hang') };
    R.h4 = { oldLeft: localStorage.getItem('v2.head.h') };
    R.h3 = { up: key('ArrowUp'), upStore: localStorage.getItem('v2.head.h2'), down: key('ArrowDown'), downStore: localStorage.getItem('v2.head.h2') };
    for (var i = 0; i < 20; i++) key('ArrowDown');
    R.h3.big = cur(); R.h3.bigOne = wrap.classList.contains('hd-one'); R.h3.bigHang = wrap.classList.contains('hd-hang'); R.h3.bigStore = localStorage.getItem('v2.head.h2');
    grip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    R.h3.dbl = cur(); R.h3.dblStore = localStorage.getItem('v2.head.h2'); R.h3.dblOne = wrap.classList.contains('hd-one');
    localStorage.setItem('v2.head.h2', '90'); R.h4.fresh = HG.savedHeadH();
    R.h5 = {};
    ['51', '52', '150', '151'].forEach(function (v) { localStorage.setItem('v2.head.h2', v); R.h5[v] = HG.savedHeadH(); });
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})();
</script>`;
  const dom = await dumpDom(chrome, { html: PAGE, prefix: "sb5858-head-", args: ARGS, virtualTimeBudget: 5000, serve: true });
  const R = parse(dom, "H 머리 줄");
  if (R) {
    const { h1, h2, h3, h4, h5 } = R;
    check(h1.def === 52 && h1.min === 52 && h1.max === 150, "H1b 기본 = 최소 — HEAD_H.def === HEAD_H.min === 52 (최대 150)", j(h1));
    check(h2.saved === null && h2.inline === "" && h2.css === "52px" && h2.one && h2.hang, "H2 기본 화면 — 값을 안 적고 CSS 52 · 한 줄 머리(hd-one) · 탭 줄은 선 아래(hd-hang)", j(h2));
    check(h3.up === "52px" && h3.upStore === null && h3.down === "56px" && h3.downStore === "56" && h3.big === "136px" && !h3.bigOne && !h3.bigHang && h3.bigStore === "136"
      && h3.dbl === "52px" && h3.dblStore === null && h3.dblOne,
      "H3 늘릴 수 있다 — ↑ 는 52 아래로 안 간다 · ↓ 56 · 크게 늘리면 두 줄 머리(136) · 두 번 누르면 52(저장 지움) · 새 키에 적는다", j(h3));
    check(h4.oldLeft === null && h4.fresh === 90, "H4 옛 저장값(v2.head.h)은 읽지 않고 지운다 · 새 키(v2.head.h2)는 읽는다", j(h4));
    check(h5["51"] === null && h5["52"] === 52 && h5["150"] === 150 && h5["151"] === null, "H5 경계 — 새 키 51 · 151 은 버리고 52 · 150 은 읽는다", j(h5));
  }
}

// ── H6 — 한 줄 머리의 배치: 실제 CSS 전부 + session-chat.ts 의 넓은 화면 머리 구조 ─────────────────────────────
{
  const css = readdirSync(path.join(SRC_ROOT, "public/styles")).filter((f) => f.endsWith(".css")).sort().map((f) => read(`public/styles/${f}`)).join("\n").replace(/<\/style/gi, "<\\/style");
  const pick = (cls, text) => `<select class="dt-chip dt-chip-sel ${cls}"><option>${text}</option></select>`;
  const head = (w, title) => `<div class="pn-body" style="display:block"><div class="sc-wrap" style="width:${w}px"><div class="sc-head sc-head--big">
<div class="sc-head-l"><div class="sc-head-main"><div class="sc-head-top"><span class="sc-dot"></span><span class="sc-titlebox"><button class="sc-title sc-title-btn"><span class="sc-title-t">${title}</span></button><span class="sc-title-no mono">#6934</span></span></div>
<div class="sc-sub"><span class="sc-sub-lead"><button class="btn-text sc-act sc-act-files"><span>자료</span></button></span><span class="sc-sub-sep"></span><span class="sc-sub-acts"><button class="btn-text sc-act sc-act-duo"><span class="sc-act-duo-t">복제·옮기기</span></button></span></div></div></div>
<div class="sc-head-r"><span class="sc-pair"><span class="sc-termstat ok">연결됨</span><span class="sc-pair-sep"></span><button class="btn-text sc-act">화면 복구</button></span><button class="btn-text sc-act">⋯</button></div>
<span class="dt-chips sc-run-top">${pick("sc-run-harness sc-ax-h", "Claude Code")}${pick("sc-ax-me", "Opus 5.6 (1M context)")}${pick("sc-ax-me", "최대")}</span></div></div></div>`;
  const PAGE = `<!doctype html><meta charset="utf-8"><style>${css}</style><div class="pn-wrap hd-one" id="wrap" style="display:block"></div><pre id="out">PENDING</pre>
<script>
(function () {
  var R = {}, wrap = document.getElementById('wrap'), heads = ${JSON.stringify([861, 882, 1000, 1151, 1200].flatMap((w) => [[w, "짧은 이름"], [w, "세 세션의 작업을 정리하고 남은 일을 이어서 진행하는 긴 이름의 세션"]].map(([x, t]) => [x, t, head(x, t)])))};
  try {
    heads.forEach(function (h) {
      wrap.innerHTML = h[2];
      var q = function (s) { return wrap.querySelector(s); }, box = function (n) { return n.getBoundingClientRect(); };
      var last = [].slice.call(q('.sc-run-top').children).filter(function (n) { return n.offsetWidth; }).pop();
      R[h[0] + (h[1].length > 10 ? '긴' : '짧은')] = { gap: Math.round(box(q('.sc-termstat')).left - box(last).right), title: Math.round(box(q('.sc-title-t')).width),
        over: q('.sc-head').scrollWidth - q('.sc-head').clientWidth, row: Math.round(box(q('.sc-run-top')).top) < Math.round(box(q('.sc-title')).bottom) };
    });
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})();
</script>`;
  const dom = await dumpDom(chrome, { html: PAGE, prefix: "sb5858-one-", args: ["--window-size=1400,900"], virtualTimeBudget: 5000 });
  const R = parse(dom, "H6 한 줄 머리의 배치");
  if (R) {
    const all = Object.entries(R);
    check(all.length === 10 && all.every(([, r]) => r.title > 20 && r.row), "H6 배선 — 폭 다섯 가지와 긴 · 짧은 이름을 한 줄에서 쟀다", j(R));
    check(all.every(([, r]) => r.gap >= 0 && r.over <= 0), "H6 제목이 길어도 실행 설정이 연결 상태 글과 겹치지 않고 머리 밖으로 나가지 않는다", j(R));
  }
}
done();
