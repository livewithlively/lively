// 장표 수정 앱(deck-edit) «바뀐 곳 훑어보기» 견주기 칸의 대리 스크립트(PEEK) — 진짜 크롬에서 돌린다.
//
//  왜(원준 2026-12-08): 종이 형식으로 바꾼 판 5 를 판 4(한 장씩 넘기는 발표기 형식)와 견주자 모든 장이
//   «앞 버전에는 없던 장입니다» 로 떴다. 판 4 의 장은 있다 — 문서가 .slide{display:none} 으로 숨겨 둔 장을
//   견주기 칸이 그대로 재서 크기 0 이 나왔고, 화면은 크기 0 을 «없던 장» 으로 읽는다.
//
//  사양: 그 버전에 있는 장은 문서가 어떻게 숨겼든 서고(w·h = 장 크기), 없는 장 id 는 여전히 w=0.
//   문서가 «보이는 장» 에 붙이는 표식이 있으면 그것으로 세운다(장 안 배치 그대로). 다음 장을 세우면 앞에서 푼 것은 되돌린다.
//   감쌀 때 붙이는 표식(de-pw)은 본 화면과 같다 — 문서의 앱용 CSS 가 견주기 칸에도 먹는다.
//
//  E1  발표기(.slide{display:none} .slide.on{display:block}) — 숨긴 장(둘째 · 끝)도 1280×720
//  E2  발표기 — 원래 보이던 첫 장도 1280 · 손대지 않는다(inline style 없음)
//  E3  발표기 + 문서의 앱용 CSS(.de-pw>.slide{display:flex} · html:has(.de-pw) .stage) · 무대 scale(.5) — 1280 · 장이 창 (0,0) · display=flex(앱용 CSS 가 먹었다)
//  E3b 무대 scale(.5) 인데 앱용 CSS 없음 — 그래도 1280 · 장이 창 (0,0)
//  E4  flex 발표기(.slide.active{display:flex}) — 문서의 표식으로 서서 계산된 display = flex · 이 장에만 있던 class(cover)는 안 옮긴다
//  E5  스크립트가 장마다 style.display='none'(표식 class 없음) — 1280
//  E6  감싼 무대가 display:none — 1280
//  E7  종이 형식(.pw 감쌈 · 다 보임) — 1280 · 장에 inline style 을 넣지 않는다
//  E8  둘째 → 셋째 순서로 — 셋째 1280 · 둘째는 덧붙인 class · inline style 이 원래대로
//  E9  없는 장 id — w=0(«없던 장» 은 그대로 뜬다) · 답은 온다
//  E10 숨긴 장의 글 자리 — 찾을 글의 rect 가 잡힌다
//  E11 visibility:hidden 으로 숨기는 발표기 — 계산된 visibility = visible
//  E12 앱의 견주기 칸 그대로(.cmpShot · 앱의 pkPaint): 앞 장이 «없던 장» 이라 pkPaint 가 칸을 가린 뒤에도
//      다음 장을 물으면 1280 으로 답하고, 그 답을 칠하면 칸이 다시 보인다 — 새 장 하나 뒤로 전부 «없던 장» 이 되지 않는다
//      (display:none 인 틀 안에서는 장 크기가 0 으로 재진다 — 실측. 앱의 틀은 sandbox 지만 sandbox 틀은 헤드리스의 가상 시계 밖에서 돌아
//       시험이 기다리지 못한다 — 같은 출처 틀로 같은 현상을 본다)
//  E13 그리기(rAF)가 영영 안 오는 틀(가려지거나 멈춘 틀)에서도 3초 안에 답하고 크기를 잰다
//  (E1~E12 의 틀은 rAF 를 16ms 타이머로 바꿔 «그리는 틀» 로 둔다 — 헤드리스 가상 시간은 rAF 를 돌리지 않는다)
//  W   (배선) 칸마다 hello 를 받았고 모든 물음에 답이 왔다
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = path.join(ROOT, "apps/builtin/deck-edit/ui/index.html");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬이 없어 건너뜁니다(CHROME_BIN 으로 지정) — 견주기 칸 런타임 검증 미실행"); process.exit(0); }

const src = readFileSync(UI, "utf8");
const m = /var PEEK = '\(' \+ (function \(\) \{[\s\S]*?\n  \}) \+ '\)\(\);';/.exec(src);
if (!m) { console.error("FAIL  ui/index.html 에서 PEEK 대리 스크립트를 찾지 못했다"); process.exit(1); }
const PEEK = `<script>(${m[1]})();<\/script>`;
const pm = /\n  (function pkPaint\(side, r, label\) \{[\s\S]*?\n  \})\n/.exec(src);
if (!pm) { console.error("FAIL  ui/index.html 에서 pkPaint 를 찾지 못했다"); process.exit(1); }
const SHOT_CSS = (src.match(/^\s*\.cmpShot[^\n]*$/gm) || []).join("\n");
const DRAWS = `<script>window.requestAnimationFrame=function(cb){return setTimeout(function(){cb(performance.now())},16)};<\/script>`;
const STALLED = `<script>window.requestAnimationFrame=function(){return 0};<\/script>`;
const withPeek = (html, raf = DRAWS) => { const h = /<head[^>]*>/i.exec(html); return h ? html.slice(0, h.index + h[0].length) + raf + PEEK + html.slice(h.index + h[0].length) : raf + PEEK + html; };

const slides = (n, extra = () => "") => Array.from({ length: n }, (_, i) => {
  const id = "s-" + "abcd"[i];
  return `<section class="slide page${extra(i)}" id="${id}"><h1 class="t">제목 ${"ABCD"[i]}</h1><p>본문 ${i + 1}</p></section>`;
}).join("");
const base = ".slide{width:1280px;height:720px;background:#fff;overflow:hidden}";
const DECKS = {
  paged: `<!doctype html><html><head><style>${base}#stage{position:relative;width:1280px;height:720px}.slide{position:absolute;left:0;top:0;display:none}.slide.on{display:block}</style></head><body><div id="stage" class="stage">${slides(4, (i) => (i === 0 ? " cover on" : ""))}</div><script>addEventListener('keydown',function(e){if(e.key==='ArrowRight'){}})<\/script></body></html>`,
  hack: `<!doctype html><html><head><style>${base}.stage{position:relative;width:1280px;height:720px;transform:scale(.5);transform-origin:0 0;margin:40px}.slide{position:absolute;left:0;top:0;display:none}.slide.on{display:block}.de-pw>.slide{display:flex!important}html:has(.de-pw) .stage{transform:none!important;margin:0!important}</style></head><body><div class="stage">${slides(4, (i) => (i === 0 ? " on" : ""))}</div></body></html>`,
  scaled: `<!doctype html><html><head><style>${base}.stage{position:relative;width:1280px;height:720px;transform:scale(.5);transform-origin:0 0;margin:40px}.slide{position:absolute;left:0;top:0;display:none}.slide.on{display:block}</style></head><body><div class="stage">${slides(4, (i) => (i === 0 ? " on" : ""))}</div></body></html>`,
  flex: `<!doctype html><html><head><style>${base}.slide{display:none;align-items:center}.slide.active{display:flex}.slide.cover{background:#123}</style></head><body><main>${slides(4, (i) => (i === 0 ? " cover active" : ""))}</main></body></html>`,
  inline: `<!doctype html><html><head><style>${base}</style></head><body><main>${slides(4)}</main><script>[].forEach.call(document.querySelectorAll('section.slide'),function(s,i){if(i)s.style.display='none'})<\/script></body></html>`,
  stagehid: `<!doctype html><html><head><style>${base}.stage{display:none}.over{display:block}</style></head><body><div class="over">전체 보기</div><div class="stage">${slides(4)}</div></body></html>`,
  paper: `<!doctype html><html><head><style>${base}#deck{display:flex;flex-direction:column;gap:20px}</style></head><body><main id="deck">${slides(4).replace(/<section/g, '<div class="pw"><section').replace(/<\/section>/g, "</section></div>")}</main></body></html>`,
  vis: `<!doctype html><html><head><style>${base}.slide{position:absolute;left:0;top:0;visibility:hidden}.slide.cur{visibility:visible}</style></head><body><div style="position:relative">${slides(4, (i) => (i === 0 ? " cur" : ""))}</div></body></html>`,
};

DECKS.shot = DECKS.paged;
const PAGE = `<!doctype html><html><head><style>${SHOT_CSS}</style></head><body><pre id="out"></pre><div class="cmpShot" id="shot" style="width:640px"></div><div id="frames"></div><script>
function el(t, c, x) { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }
${pm[1]}
(async function () {
  const DECKS = ${JSON.stringify({ ...Object.fromEntries(Object.entries(DECKS).map(([k, v]) => [k, withPeek(v)])), stall: withPeek(DECKS.paged, STALLED) }).replace(/<\//g, "<\\/")};
  const R = { hello: {}, answered: 0, asked: 0 };
  const frames = {}, waits = {}, hellos = {};
  let seq = 1;
  addEventListener('message', function (ev) {
    const d = ev.data; if (!d || d.__pk !== 1) return;
    const name = Object.keys(frames).find(function (k) { return frames[k].contentWindow === ev.source; });
    if (d.hello) { R.hello[name] = true; if (hellos[name]) hellos[name](); return; }
    if (waits[d.id]) { R.answered++; waits[d.id](d); delete waits[d.id]; }
  });
  function load(name) { return new Promise(function (res) { const f = document.createElement('iframe'); f.style.cssText = 'position:absolute;left:0;top:0;width:1600px;height:900px;border:0'; if (name === 'shot') f.style.cssText = 'width:1280px;height:720px'; hellos[name] = res; frames[name] = f; f.srcdoc = DECKS[name]; document.getElementById(name === 'shot' ? 'shot' : 'frames').appendChild(f); setTimeout(res, 5000); }); }
  function ask(name, sid, find) { return new Promise(function (res) { const id = seq++; R.asked++; waits[id] = res; frames[name].contentWindow.postMessage({ __pk: 1, id: id, sid: sid, find: find || [] }, '*'); setTimeout(function () { if (waits[id]) { delete waits[id]; res(null); } }, 4000); }); }
  const doc = (name) => frames[name].contentDocument;
  const box = (name, sid) => { const r = doc(name).getElementById(sid).getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top) }; };
  const full = (r) => !!r && r.w === 1280 && r.h === 720;
  try {
    for (const n of Object.keys(DECKS)) await load(n);
    let r;
    r = await ask('paged', 's-b'); const e1b = full(r); r = await ask('paged', 's-d'); R.E1 = e1b && full(r);
    r = await ask('paged', 's-a'); R.E2 = full(r) && !doc('paged').getElementById('s-a').getAttribute('style');
    r = await ask('hack', 's-c'); R.E3 = full(r) && JSON.stringify(box('hack', 's-c')) === '{"l":0,"t":0}' && getComputedStyle(doc('hack').getElementById('s-c')).display === 'flex';   // 문서의 앱용 CSS 가 정한 display — 표식이 없으면 block 으로 섰을 것
    r = await ask('scaled', 's-c'); R.E3b = full(r) && JSON.stringify(box('scaled', 's-c')) === '{"l":0,"t":0}';
    r = await ask('flex', 's-b'); { const s = doc('flex').getElementById('s-b'); R.E4 = full(r) && getComputedStyle(s).display === 'flex' && !s.classList.contains('cover'); }
    r = await ask('inline', 's-b'); R.E5 = full(r);
    r = await ask('stagehid', 's-b'); R.E6 = full(r);
    r = await ask('paper', 's-b'); R.E7 = full(r) && !doc('paper').getElementById('s-b').getAttribute('style');
    r = await ask('paged', 's-b'); const e8b = full(r); r = await ask('paged', 's-c');
    { const b = doc('paged').getElementById('s-b'); R.E8 = e8b && full(r) && !b.classList.contains('on') && !b.getAttribute('style') && b.className === 'slide page'; }
    r = await ask('paged', 's-zzz'); R.E9 = !!r && r.w === 0;
    r = await ask('paged', 's-b', ['제목 B']); R.E10 = full(r) && Array.isArray(r.rects) && !!r.rects[0] && r.rects[0].w > 0;
    { const side = { f: frames.shot, host: document.getElementById('shot') };
      r = await ask('shot', 's-b'); const e12a = full(r); pkPaint(side, r, '');
      pkPaint(side, null, '앞 버전에는 없던 장입니다');   // 새 장 — 화면이 앞 칸을 «없던 장» 으로 가린다
      const hiddenShown = /없던 장/.test(side.host.textContent);
      r = await ask('shot', 's-d');
      pkPaint(side, r, '앞 버전에는 없던 장입니다');
      R.E12 = e12a && hiddenShown && full(r) && !/없던 장/.test(side.host.textContent) && getComputedStyle(side.f).visibility === 'visible' && getComputedStyle(side.f).display !== 'none'; }
    { const t0 = performance.now(); r = await ask('stall', 's-b'); R.E13 = full(r) && performance.now() - t0 < 3000; }
    r = await ask('vis', 's-b'); R.E11 = full(r) && getComputedStyle(doc('vis').getElementById('s-b')).visibility === 'visible';
    R.W = Object.keys(DECKS).every(function (k) { return R.hello[k]; }) && R.asked === R.answered && R.asked > 0;
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})();
<\/script></body></html>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "deck-peek-", virtualTimeBudget: 120000, timeoutMs: 150000, args: ["--window-size=1700,1000"] });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  결과 표지를 못 받았다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 600)); process.exit(1); }
const R = JSON.parse(res.text.trim());
if (R.error) console.error("페이지 예외:", R.error);
let fails = 0;
const check = (k, why) => { const ok = R[k] === true; console.log(`${ok ? "ok  " : "FAIL"}  ${k} — ${why}`); if (!ok) fails++; };
check("W", "(배선) 칸마다 hello · 모든 물음에 답");
check("E1", "발표기의 숨긴 장(둘째 · 끝)도 1280×720");
check("E2", "원래 보이던 첫 장은 1280 · 손대지 않는다");
check("E3", "문서의 앱용 CSS(.de-pw)가 견주기 칸에도 먹는다 · 장이 창 (0,0)");
check("E3b", "앱용 CSS 없이 무대가 scale 이어도 장이 창 (0,0) · 1280");
check("E4", "flex 발표기 — 문서의 표식으로 서서 display=flex · 첫 장에만 있던 class 는 안 옮긴다");
check("E5", "스크립트가 넣은 style.display='none' 도 푼다");
check("E6", "숨긴 무대 안의 장도 선다");
check("E7", "종이 형식은 그대로 1280 · inline style 없음");
check("E8", "다음 장을 세우면 앞 장에 붙인 class · style 을 되돌린다");
check("E9", "없는 장 id 는 w=0 — «없던 장» 은 그대로");
check("E10", "숨겼던 장의 글 자리를 찾는다");
check("E11", "visibility:hidden 으로 숨긴 장도 보이게");
check("E12", "앞 장이 «없던 장» 이라 가린 견주기 칸도 다음 장을 1280 으로 재고 다시 보인다");
check("E13", "그리기(rAF)가 안 오는 틀에서도 3초 안에 답한다");
console.log(fails ? `${fails} 실패` : "모두 통과");
process.exit(fails ? 1 : 0);
