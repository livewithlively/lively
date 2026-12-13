#!/usr/bin/env node
// #5820 — 폰 세션 화면: Claude Code 빈 입력칸 접기 — **실제 xterm 위에서** 접기 · 상태 줄 다시 그리기 · 펴기를 잰다.
//  원준 2026-11-29 «그 아래 상태줄은 자르지 말고 그 윗부분만 딱 자르면 되잖아».
//  장치: 헤드리스 크롬 + vendored xterm 5.5(+ fit 애드온) + 프로덕션 web/standalone/terminal.ts(esbuild). 가짜 Claude 는
//   터미널 크기가 바뀔 때마다 [대화 … 빈 줄 · ─── · ❯ · ─── · 상태 줄] 을 화면 맨 아래에 맞춰 다시 그린다(진짜 Claude Code 처럼).
//
//  엣지 표(행마다 시험 하나):
//  | #  | 상황                                         | 기대                                                                 |
//  |----|----------------------------------------------|----------------------------------------------------------------------|
//  | R1 | 빈 칸 · 맨 아래를 보고 있다                   | 접은 줄 4 · 서버에 «보이는 줄 + 4» · 칸에 term-fold                    |
//  | R2 | 접힌 뒤                                       | 칸 안 맨 아랫줄 자리 = 다시 그린 상태 줄(앱이 칠한 분홍 그대로) · 그 위 = 대화 마지막 줄 |
//  | R3 | 접힌 뒤                                       | 대화가 4줄 더 보인다                                                  |
//  | R4 | 위로 굴렸다 → 맨 아래로                        | 상태 줄 판을 걷는다 → 다시 선다                                        |
//  | R5 | 칸에 글이 들어왔다(잠금 풀린 뒤)                | 편다 — 크기 «보이는 줄» · 판 숨김 · term-fold 없음                     |
//  | R6 | 판을 바꾼 직후 0.7초 안                         | 다시 판정하지 않는다(접힌 채 · 편 채)                                  |
//  | R7 | Claude 꼴이 아닌 화면(Codex «›»)               | 접지 않는다 — 크기 «보이는 줄»                                         |
//  | R8 | 글 상자(#mdock)를 껐다                          | 다음 판정에서 편다(터미널에 직접 칠 자리가 다시 필요하다)              |
//
//  fail-first(2026-11-29 실측): TERM_SRC=<돌연변이> —
//   · fitTerm 이 접은 줄을 더하지 않게(d.rows + foldRows → d.rows) 하면 R1 · R2 · R3 가 빨갛다.
//   · 맨 아래 판정(atBottom)을 늘 참으로 하면 R4 가 빨갛다(2026-12-14 R4 를 «확인 · 판정 · 측정 한 구간» 으로 고친 뒤에도 다시 봤다).
//   · 옛 terminal.ts 는 __foldForTest 가 없어 «페이지 스크립트 오류» 로 빨갛다.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { dumpDom, findChrome } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 입력칸 접기 런타임 검증 미실행"); process.exit(0); }
const VENDOR = path.join(ROOT, "public/vendor/xterm");
for (const f of ["xterm.min.js", "xterm.min.css", "addon-fit.min.js"]) {
  if (!existsSync(path.join(VENDOR, f))) { console.error(`FAIL  vendored xterm 없음: ${f}`); process.exit(1); }
}
const SRC = process.env.TERM_SRC || path.join(ROOT, "web/standalone/terminal.ts");
const bundle = buildSync({
  entryPoints: [SRC], bundle: true, format: "iife", globalName: "TM", write: false,
  platform: "browser", target: "es2020", define: { TERMJS_BUILD: JSON.stringify("test") }, logLevel: "silent",
}).outputFiles[0].text;

const PAGE = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="xterm.min.css">
<style>html,body{margin:0;background:#1e1e2e}
#term-host{width:360px;height:300px;padding:4px 6px;box-sizing:content-box}
#term-host.term-fold{position:relative;overflow:hidden}
.term-fold-status{position:absolute;z-index:5;white-space:pre;overflow:hidden}
.term-fold-status[hidden]{display:none}
.term-fold-row{display:flex;white-space:pre;overflow:hidden}
.term-fold-row>span{flex:none;display:inline-block;overflow:hidden;white-space:pre}</style>
<div id="term-host"></div><pre id="out">PENDING</pre>
<script src="xterm.min.js"></script><script src="addon-fit.min.js"></script>
<script type="text/plain" id="tmsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>
var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
var TM = (new Function(document.getElementById('tmsrc').textContent + '\\n;return TM;'))();
(async function () {
  var R = {};
  try {
    if (typeof TM.__foldForTest !== 'function') throw new Error('__foldForTest 없음(옛 판)');
    var host = document.getElementById('term-host');
    var term = new Terminal({ fontSize: 12, fontFamily: 'monospace', theme: { background: '#1e1e2e', foreground: '#cdd6f4' }, scrollback: 500 });
    var fit = new FitAddon.FitAddon(); term.loadAddon(fit); term.open(host); fit.fit();
    var sent = [];
    var dock = document.createElement('div'); document.body.append(dock);   // 글 상자(#mdock)가 켜진 폰 화면 — 예약된 다시 판정(scanScreen)도 실제 경로로 돈다
    TM.__injectRefsForTest({ mdockEl: dock, term: term, fit: fit, ws: { readyState: 1, send: function (m) { var o = JSON.parse(m); if (o.t === 'r') sent.push(o.r); }, close: function () {} } });
    var F = TM.__foldForTest();
    var talk = []; for (var i = 1; i <= 40; i++) talk.push('대화 ' + i + '번째 줄');
    var prompt = '', codex = false;
    //  가짜 Claude — 지금 크기로 화면을 다시 그린다. 지난 대화는 스크롤백에 쌓아 둔다(위로 굴릴 거리).
    var draw = function () {
      var rows = term.rows, cols = term.cols, rule = new Array(cols + 1).join('─');
      var tail = codex ? ['', '› Ask Codex to do anything', '', '  100% context left'] : ['', rule, '❯ ' + prompt, rule, '\\x1b[38;5;211m  ⏵⏵ bypass permissions on\\x1b[39m · esc to interrupt'];
      var body = talk.slice(Math.max(0, talk.length - (rows - tail.length)));
      var lines = body.concat(tail);
      var out = '\\x1b[H\\x1b[2J';
      for (var r = 0; r < lines.length && r < rows; r++) out += '\\x1b[' + (r + 1) + ';1H' + lines[r];
      term.write(out);
    };
    var row = function (r) { var b = term.buffer.active, l = b.getLine(b.viewportY + r); return l ? l.translateToString(true) : ''; };
    var screen = function () { var o = []; for (var r = 0; r < term.rows; r++) o.push(row(r)); return o; };
    term.onResize(function () { setTimeout(draw, 10); });
    term.write(talk.join('\\r\\n') + '\\r\\n');   // 스크롤백
    draw(); await sleep(150);
    var visible = term.rows;
    R.r0 = { rows: visible, talkVisibleN: screen().filter(function (s) { return /^대화/.test(s); }).length };
    // R1
    F.scan(); await sleep(250);
    R.r1 = { fold: F.rows(), termRows: term.rows, sent: sent.slice(-1)[0], cls: host.classList.contains('term-fold') };
    // R2 · R3 — 잠금을 풀고 다시 판정(그동안 가짜 Claude 가 새 크기로 다시 그렸다)
    F.unlock(); F.scan(); await sleep(80);
    var st = host.querySelector('.term-fold-status');
    var sc = screen();
    var stRows = st ? Array.prototype.map.call(st.querySelectorAll('.term-fold-row'), function (d) { return d.textContent; }) : [];
    var pink = st ? Array.prototype.some.call(st.querySelectorAll('span'), function (s) { return /rgb\\(255, 135, 175\\)/i.test(s.style.color) && /bypass/.test(s.textContent); }) : false;
    var hr = host.getBoundingClientRect(), sr = st ? st.getBoundingClientRect() : null, scr = host.querySelector('.xterm-screen').getBoundingClientRect();
    var cellH = scr.height / term.rows;
    R.r2 = { shown: !!st && !st.hidden, stRows: stRows, pink: pink, aboveStatus: sc[visible - 2],
      stTopRow: sr ? Math.round((sr.top - scr.top) / cellH) : null, stBottomIn: sr ? Math.round(sr.bottom) <= Math.round(hr.bottom) : null };
    R.r3 = { talkVisibleN: sc.slice(0, visible).filter(function (s) { return /^대화/.test(s); }).length };
    // R4 — 위로 굴린다 · 다시 맨 아래로. 「지금 그 자리에 있다」 확인 · 판정 · 측정을 **한 동기 구간**에서 한다(그 사이엔 어떤 이벤트도 못 낀다).
    //  ⚠ 왜(2026-12-14 실측 — CI 머지 큐 3회 · 맥미니 -P 8 로 40회 중 1회): 접기(R1)가 터미널을 4줄 늘리면 브라우저가 xterm 뷰포트의
    //   scrollTop 을 새 끝(224 = 16줄 × 14px)으로 줄이고, 그 scroll 이벤트는 **다음 프레임**에 온다. 가상 시간 헤드리스 크롬에선 그 프레임이
    //   언제 올지 정해져 있지 않다 — scrollLines(-5) 바로 뒤에 오면 xterm 이 «사람이 맨 아래로 굴렸다» 로 읽어 되돌린다(viewportY 11 → 16,
    //   그 뒤 판정은 맨 아래 기준이라 상태 줄 판이 선 채 → {"up":false}). 제품 판정이 틀린 게 아니라 시험의 전제(위에 있다)가 깨진 것이다.
    //   늦은 이벤트는 한 번뿐이라 다시 굴리면 선다. 끝내 못 세우면 null 로 남겨 빨갛게 한다(건너뛰지 않는다).
    var judgeAt = function (wantBottom) {
      var b = term.buffer.active, y = b.viewportY, base = b.baseY;
      if ((y === base) !== wantBottom) return null;
      F.scan();
      return { y: y, base: base, hidden: !!st && st.hidden };
    };
    var up = null, upTries = 0;
    while (!up && upTries < 4) { upTries++; term.scrollLines(-5); await sleep(30); up = judgeAt(false); }
    await sleep(30);
    R.r4 = { up: !!up && up.hidden, upTries: upTries, upAt: up };
    var down = null, downTries = 0;
    while (!down && downTries < 4) { downTries++; term.scrollToBottom(); await sleep(30); down = judgeAt(true); }
    await sleep(30);
    R.r4.down = !!down && !down.hidden; R.r4.downTries = downTries; R.r4.downAt = down;
    // R6 ① — 접은 직후처럼 잠금을 건 채(잠금은 setFold 가 건다 — 여기선 R2 이후 풀려 있으니 R5 직후에 잰다)
    prompt = '안녕'; draw(); await sleep(60);
    // R5 — 잠금이 풀려 있으니 곧바로 편다
    F.scan(); await sleep(250);
    R.r5 = { fold: F.rows(), termRows: term.rows, sent: sent.slice(-1)[0], hidden: !st || st.hidden, cls: host.classList.contains('term-fold') };
    // R6 — 방금 폈다(잠금 0.7초). 칸이 다시 비어도 그 안에서는 다시 접지 않는다 · 잠금을 풀면 접는다
    prompt = ''; draw(); await sleep(60);
    F.scan(); await sleep(30);
    R.r6 = { duringLock: F.rows() };
    F.unlock(); F.scan(); await sleep(250);
    R.r6.afterUnlock = F.rows();
    // R8 — 글 상자를 끄면(환경설정 · 넓은 화면) 다시 판정할 때 편다
    dock.hidden = true; term.write(' '); await sleep(400);
    R.r8 = { fold: F.rows(), termRows: term.rows };
    dock.hidden = false; F.unlock(); F.scan(); await sleep(250); F.unlock();
    // R7 — Codex 꼴
    codex = true; draw(); await sleep(60); F.unlock(); F.scan(); await sleep(250);
    R.r7 = { fold: F.rows(), termRows: term.rows };
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = 'RESULT' + JSON.stringify(R) + 'ENDRESULT';
})();
</script>`;

const dom = await dumpDom(chrome, {
  html: PAGE, prefix: "input-fold-", marker: "ENDRESULT", virtualTimeBudget: 30000,
  copy: [path.join(VENDOR, "xterm.min.js"), path.join(VENDOR, "xterm.min.css"), path.join(VENDOR, "addon-fit.min.js")],
});
const m = dom.match(/RESULT(\{[\s\S]*?\})ENDRESULT/);
if (!m) { console.error("FAIL  페이지가 결과를 내지 않았다\n" + dom.slice(-1500)); process.exit(1); }
const R = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
if (R.error) { console.error("FAIL  페이지 스크립트 오류: " + R.error); process.exit(1); }

let failed = 0, passed = 0;
const check = (id, ok, detail) => { if (ok) { passed++; console.log(`ok   ${id}`); } else { failed++; console.log(`FAIL ${id}\n     ${JSON.stringify(detail)}`); } };
const V = R.r0.rows;
check("W  배선 — 가짜 Claude 가 대화를 그렸고 크기 통지를 받는 ws 가 살아 있다", R.r0.talkVisibleN === V - 5 && V >= 10, R.r0);
check("R1 빈 칸이면 접는다 — 접은 줄 4 · 서버에 «보이는 줄 + 4» · 칸에 term-fold", R.r1.fold === 4 && R.r1.termRows === V + 4 && R.r1.sent === V + 4 && R.r1.cls, { V, ...R.r1 });
check("R2 칸 안 맨 아랫줄 자리 = 다시 그린 상태 줄(분홍 그대로) · 칸 안에 들어온다", R.r2.shown && R.r2.stRows.length === 1 && /bypass permissions on · esc to interrupt/.test(R.r2.stRows[0]) && R.r2.pink && R.r2.stTopRow === V - 1 && R.r2.stBottomIn, { V, ...R.r2 });
check("R2 상태 줄 바로 위 = 대화 마지막 줄(입력칸 · 가로줄이 안 보인다)", /^대화 40번째 줄/.test(R.r2.aboveStatus || ""), R.r2);
check("R3 대화가 4줄 더 보인다", R.r3.talkVisibleN === R.r0.talkVisibleN + 4, { before: R.r0.talkVisibleN, ...R.r3 });
check("R4 위로 굴리면 상태 줄 판을 걷고 · 맨 아래로 오면 다시 선다", R.r4.up && R.r4.down, R.r4);
check("R5 칸에 글이 들어오면 편다 — 크기 «보이는 줄» · 상태 줄 판 숨김 · term-fold 없음", R.r5.fold === 0 && R.r5.termRows === V && R.r5.sent === V && R.r5.hidden && !R.r5.cls, { V, ...R.r5 });
check("R6 판을 바꾼 직후 0.7초 안에는 다시 판정하지 않는다 · 잠금이 풀리면 접는다", R.r6.duringLock === 0 && R.r6.afterUnlock === 4, R.r6);
check("R8 글 상자를 끄면 다시 판정할 때 편다", R.r8.fold === 0 && R.r8.termRows === V, { V, ...R.r8 });
check("R7 Codex 꼴은 접지 않는다", R.r7.fold === 0 && R.r7.termRows === V, { V, ...R.r7 });
console.log(`\n#5820 입력칸 접기 런타임: ${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
process.exit(failed ? 1 : 0);
