// #6721 — 셸에서 액자(iframe)가 사라진 뒤 웹 칸에 글이 안 들어가던 것 (web/v2/frame-focus.ts) — 사양·엣지 표.
//
//  사양: 셸에서 액자가 사라지면 빈 액자에 초점을 잠깐 줬다 원래 자리로 돌린다(되맞춤). 까닭은 frame-focus.ts 머리말.
//   ⚠ 여기서 재는 것은 «언제 되맞추고, 되맞출 때 사람 · 앱에 무엇이 안 바뀌나» 다. «그래서 웹 칸에 글이 들어가나» 는 Electron 의
//    메인 프로세스가 정하므로 desktop/tools/key-probe 의 frame-* 칸이 잰다(고침을 끄면 --ff=0 빨갛다).
//
//  | 행  | 상황                                                        | 기대 |
//  |-----|-------------------------------------------------------------|------|
//  | U1  | 액자가 사라짐 · 초점은 아무 데도 없음(BODY)                    | 곧바로 한 번 |
//  | U2  | 액자가 사라짐 · 초점은 셸 글 칸 · 치고 있지 않음                | 곧바로 한 번 |
//  | U3  | 초점이 웹 칸 / 다른 액자에 있음                               | 안 함 — 나중에도 |
//  | U4  | 방금 쳤다                                                    | 마지막 키에서 TYPING_LULL_MS 뒤에 한 번(더 치면 더 미룬다) |
//  | U5  | 한글 조합 중(키는 오래전)                                      | 조합이 끝나고 잠잠해질 때까지 안 함 |
//  | U6  | 조합하던 칸이 초점을 잃음(compositionend 가 안 옴)              | 막히지 않는다 |
//  | U7  | 기다리는 사이 사람이 웹 칸으로 감                              | 안 함 |
//  | U8  | 여러 액자가 잇달아 사라짐(치는 중) / 되맞춘 뒤 또 사라짐          | 한 번 / 또 한 번 |
//  | R0  | (관측 장치) 액자에 초점을 주면 창 blur · 돌아오면 창 focus 가 들린다 | |
//  | R1  | 초점 쥔 액자를 없앰                                           | 되맞춤 한 번 · 앱에는 그 오감이 안 들린다 · 빈 액자가 안 남는다 |
//  | R2  | 초점은 글 칸 · 커서가 가운데                                   | 초점 · 커서 · 글 그대로 |
//  | R3  | 초점은 contenteditable · 커서가 가운데                         | 그대로 |
//  | R4  | 본문 글자를 끌어 골라 둠                                       | 고른 글자 그대로 |
//  | R5  | 액자를 품은 칸을 통째로 없앰 / 액자를 다른 부모로 옮김             | 되맞춤 한 번씩 |
//  | R6  | 액자 없는 칸을 없앰                                           | 안 함 |
//  | R7  | 모달 창(dialog.showModal)이 떠 있음                            | 그 안에서 되맞춘다 · 초점은 모달 안 그 자리 |
//  | R8  | 굴려 둔 화면                                                  | 스크롤 그대로 |
//  | W1  | 배선 — 부팅 맨 앞에서(웹 칸을 띄울 수 있는 창이면 팝아웃도) 건다     | |
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { dumpDom, findChrome } from "./headless-chrome.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { createFrameFocus, RESYNC_POLL_MS } = await import(pathToFileURL(join(root, "public/app/v2/frame-focus.js")).href);
const { TYPING_LULL_MS } = await import(pathToFileURL(join(root, "public/app/v2/browser-focus-guard.js")).href);

let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log(`ok  ${name}`); };

function world(tag = "BODY") {
  let clock = 10_000; const timers = [];
  const w = { active: { tagName: tag }, n: 0 };
  w.run = (ms) => {
    const end = clock + ms;
    for (let i = 0; ; i++) {
      if (i > 10_000) throw new Error("타이머가 끝나지 않는다");
      timers.sort((a, b) => a.at - b.at);
      if (!timers[0] || timers[0].at > end) break;
      const t = timers.shift(); clock = Math.max(clock, t.at); t.fn();
    }
    clock = end;
  };
  w.timers = () => timers.length;
  w.ff = createFrameFocus({ active: () => w.active, now: () => clock, later: (fn, ms) => { timers.push({ fn, at: clock + ms }); }, resync: () => { w.n++; } });
  return w;
}

ok("U1 · U2 치고 있지 않으면 곧바로 한 번", () => {
  for (const t of ["BODY", "TEXTAREA"]) { const w = world(t); w.ff.gone(); assert.equal(w.n, 1, t); w.run(5_000); assert.equal(w.n, 1, t); }
});
ok("U3 초점이 웹 칸 · 다른 액자에 있으면 안 한다 — 그 뒤 셸로 돌아와도", () => {
  for (const t of ["WEBVIEW", "IFRAME", "iframe"]) {
    const w = world(t); w.ff.gone(); w.active = { tagName: "BODY" }; w.run(5_000); assert.equal(w.n, 0, t); assert.equal(w.timers(), 0, t);
  }
});
ok("U4 치는 중이면 마지막 키에서 잠잠해진 뒤에", () => {
  const w = world("TEXTAREA"); w.ff.typed(); w.ff.gone(); assert.equal(w.n, 0);
  w.run(TYPING_LULL_MS - 100); assert.equal(w.n, 0); w.ff.typed();
  w.run(TYPING_LULL_MS - 100); assert.equal(w.n, 0, "더 쳤으면 더 미룬다");
  w.run(100 + RESYNC_POLL_MS); assert.equal(w.n, 1); w.run(5_000); assert.equal(w.n, 1);
});
ok("U5 한글 조합 중이면 키가 오래전이어도 기다린다", () => {
  const w = world("TEXTAREA"); w.ff.composing(w.active); w.ff.typed(); w.run(3_000); w.ff.gone(); w.run(10_000); assert.equal(w.n, 0);
  w.ff.composing(null); w.ff.typed(); w.run(TYPING_LULL_MS - 1); assert.equal(w.n, 0); w.run(RESYNC_POLL_MS + 1); assert.equal(w.n, 1);
});
ok("U6 조합하던 칸이 사라져 끝 신호가 안 와도 막히지 않는다", () => {
  const w = world("TEXTAREA"); w.ff.composing(w.active); w.run(3_000); w.active = { tagName: "BODY" }; w.ff.gone(); assert.equal(w.n, 1);
});
ok("U7 기다리는 사이 웹 칸으로 갔으면 안 한다", () => {
  const w = world("TEXTAREA"); w.ff.typed(); w.ff.gone(); w.run(100); w.active = { tagName: "WEBVIEW" }; w.run(5_000); assert.equal(w.n, 0); assert.equal(w.timers(), 0);
});
ok("U8 기다리는 동안 여럿이 사라져도 한 번 · 그 뒤 또 사라지면 또 한 번", () => {
  const w = world("TEXTAREA"); w.ff.typed(); w.ff.gone(); w.run(50); w.ff.gone(); w.ff.gone(); assert.equal(w.timers(), 1);
  w.run(5_000); assert.equal(w.n, 1); w.ff.gone(); assert.equal(w.n, 2);
});
ok("W1 부팅 맨 앞에서 건다 — 기다림 · 다른 창 초점 리스너보다 먼저 · 팝아웃도", () => {
  const src = readFileSync(join(root, "web/v2/main.ts"), "utf8");
  const at = src.indexOf("export async function bootV2()"); const boot = src.slice(at);
  const call = boot.indexOf("if (hasBrowserSurface()) installFrameFocus();");
  assert.ok(at > 0 && call > 0, "bootV2 안에 installFrameFocus 가 없다");
  assert.ok(call < boot.indexOf("await "), "첫 await 보다 뒤에 있다");
});

const chrome = findChrome();
if (!chrome) {
  console.log("skip  크롬을 못 찾아 R* 를 건너뜁니다(CHROME_BIN 으로 지정)");
} else {
  const b = await build({ entryPoints: [join(root, "web/v2/frame-focus.ts")], bundle: true, write: false, format: "iife", globalName: "FF", platform: "browser", logLevel: "error" });
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;height:4000px">
<p id="txt">끌어서 고른 글자</p><textarea id="ta">가나다라마바</textarea><div id="ce" contenteditable="true">가나다라마바</div>
<dialog id="dlg"><input id="di" value="abc"></dialog><pre id="out"></pre>
<script>${b.outputFiles[0].text}</script><script>
(async () => {
  const $ = (i) => document.getElementById(i), out = {}, nap = (ms) => new Promise((r) => setTimeout(r, ms));
  let made = 0, log = []; const mk = document.createElement.bind(document);
  document.createElement = (t, o) => { if (String(t).toLowerCase() === 'iframe') made++; return mk(t, o); };
  FF.installFrameFocus();
  for (const ty of ['focus', 'blur']) window.addEventListener(ty, () => log.push('win-' + ty));
  for (const ty of ['focusin', 'focusout']) document.addEventListener(ty, (e) => log.push(ty + ':' + (e.target.id || e.target.tagName)), true);
  const frame = (to = document.body) => { const f = mk('iframe'); f.srcdoc = '<textarea></textarea>'; to.append(f); return f; };
  const st = () => ({ made, active: document.activeElement.id || document.activeElement.tagName, frames: document.querySelectorAll('iframe').length, log: log.slice() });
  const reset = () => { made = 0; log = []; };
  try {
    window.focus();
    let f = frame(); await nap(50); reset(); f.focus(); f.blur(); out.R0 = st();
    f.focus(); reset(); f.remove(); const own = log.length; await nap(50); out.R1 = { ...st(), log: log.slice(own) };   // 없애는 순간 크롬이 스스로 내는 focusout 은 뺀다
    f = frame(); $('ta').focus(); $('ta').setSelectionRange(2, 4); await nap(20); reset(); f.remove(); await nap(50);
    out.R2 = { ...st(), sel: [$('ta').selectionStart, $('ta').selectionEnd], v: $('ta').value };
    f = frame(); $('ce').focus(); getSelection().collapse($('ce').firstChild, 3); await nap(20); reset(); f.remove(); await nap(50);
    out.R3 = { ...st(), off: getSelection().anchorOffset, inCe: $('ce').contains(getSelection().anchorNode) };
    f = frame(); document.activeElement.blur(); getSelection().selectAllChildren($('txt')); await nap(20); reset(); f.remove(); await nap(50);
    out.R4 = { ...st(), text: String(getSelection()) };
    const d = mk('div'); document.body.append(d); const in1 = mk('section'); d.append(in1); f = frame(in1); await nap(50); reset(); in1.remove(); await nap(50); out.R5a = st();
    f = frame(); await nap(50); reset(); d.append(f); await nap(50); out.R5b = st(); f.remove(); await nap(50);
    const p = mk('div'); p.innerHTML = '<b>x</b>'; document.body.append(p); await nap(20); reset(); p.remove(); await nap(50); out.R6 = st();
    f = frame(); $('dlg').showModal(); $('di').focus(); $('di').setSelectionRange(1, 1); await nap(20);
    let where = ''; const fo = HTMLIFrameElement.prototype.focus; HTMLIFrameElement.prototype.focus = function (o) { fo.call(this, o); where = this.parentNode.id + '/' + (document.activeElement === this); };
    reset(); f.remove(); await nap(50); out.R7 = { ...st(), where, sel: $('di').selectionStart }; HTMLIFrameElement.prototype.focus = fo; $('dlg').close();
    f = frame(); $('ta').focus({ preventScroll: true }); scrollTo(0, 1500); await nap(20); reset(); f.remove(); await nap(50); out.R8 = { ...st(), y: scrollY };
  } catch (e) { out.err = String(e && e.stack || e); }
  $('out').textContent = 'RESULT' + encodeURIComponent(JSON.stringify(out)) + 'ENDRESULT';
})();
</script>`;
  const dom = await dumpDom(chrome, { html, prefix: "frame-focus-" });
  const m = /RESULT([A-Za-z0-9%_.!~*'()-]+)ENDRESULT/.exec(dom || "");
  assert.ok(m, "페이지가 결과를 안 냈다: " + String(dom).slice(-400));
  const r = JSON.parse(decodeURIComponent(m[1].replace(/&amp;/g, "&")));
  assert.ok(!r.err, r.err);
  const quiet = (x, active, name) => { assert.equal(x.made, 1, name + " 되맞춤 한 번: " + JSON.stringify(x)); assert.deepEqual(x.log, [], name + " 앱에 들린 초점 사건"); assert.equal(x.active, active, name); };
  ok("R0 (관측 장치) 액자로 초점을 옮기면 창 blur · 돌아오면 창 focus 가 들린다", () => { assert.ok(r.R0.log.includes("win-blur") && r.R0.log.includes("win-focus"), JSON.stringify(r.R0)); });
  ok("R1 초점 쥔 액자가 사라지면 조용히 한 번 · 빈 액자가 안 남는다", () => {
    quiet(r.R1, "BODY", "R1"); assert.equal(r.R1.frames, 0);
  });
  ok("R2 글 칸의 초점 · 커서 · 글이 그대로", () => { quiet(r.R2, "ta", "R2"); assert.deepEqual(r.R2.sel, [2, 4]); assert.equal(r.R2.v, "가나다라마바"); });
  ok("R3 contenteditable 의 커서가 그대로", () => { quiet(r.R3, "ce", "R3"); assert.equal(r.R3.off, 3); assert.equal(r.R3.inCe, true); });
  ok("R4 끌어 고른 글자가 그대로", () => { quiet(r.R4, "BODY", "R4"); assert.equal(r.R4.text.trim(), "끌어서 고른 글자"); });
  ok("R5 품은 칸을 없애도 · 다른 부모로 옮겨도 한 번씩", () => { quiet(r.R5a, "BODY", "R5a"); quiet(r.R5b, "BODY", "R5b"); });
  ok("R6 액자 없는 칸이 사라진 것은 세지 않는다", () => { assert.equal(r.R6.made, 0); assert.deepEqual(r.R6.log, []); });
  ok("R7 모달이 떠 있으면 그 안에서 되맞춘다", () => { quiet(r.R7, "di", "R7"); assert.equal(r.R7.where, "dlg/true"); assert.equal(r.R7.sel, 1); });
  ok("R8 스크롤이 그대로", () => { quiet(r.R8, "ta", "R8"); assert.equal(r.R8.y, 1500); });
}
console.log(`\n${pass} passed`);
