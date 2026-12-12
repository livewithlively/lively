// 장표 수정 앱(deck-edit) 고르기 — 본 화면 대리 스크립트(AGENT)의 pick 을 진짜 크롬에서 돌린다 (#6008).
//
//  왜(원준 2026-12-09): «옛날엔 도형 같은 개체를 누르면 바로 그것에 의견을 달 수 있었는데 어느 순간부터 선택이 안 된다».
//   2026-12 의 장표(에단 소개덱 v2·v3 · 어니스트 장표)는 장 크기 SVG 한 장(.fig)에 도식을 다 그리고 그 층에
//   pointer-events:none 을 건다(위의 HTML 글을 누를 수 있게). pick 은 그 자리의 맨 위 하나(elementFromPoint)만 물어서
//   그 층이 통째로 빠졌다 — 도형을 눌러도 장 바탕이 나와 «빈 자리». 9~10월 장표와 12-06 의 v1 에는 이 층이 없었다.
//
//  사양: 그 자리에 **눈에 보이는 맨 위** 디자인 개체를 고른다 — 문서가 누름을 통과시켰어도. 투명한 덮개(바탕 없는 포장 ·
//   opacity 0) 아래를 본다. 빈 자리는 none. 고르기는 문서를 바꾸지 않는다.
//
//  P1  장 크기 SVG 층(.fig pointer-events:none) 안 채운 rect — 그 rect
//  P2  같은 층 안 작은 g 묶음 안의 도형 — 그 g
//  P3  pointer-events:none 인 HTML 상자(바탕 있음) — 그 상자
//  P4  투명 큰 덮개 div(누름 받음 · 바탕 없음) 아래의 상자 — 아래 상자
//  P5  겹친 두 상자의 겹친 자리 — 위(z-index 큰) 상자            (대조 — 고치기 전에도 초록)
//  P6  장 바탕만 있는 빈 자리 — none                               (대조)
//  P7  장 크기 SVG 층의 빈 곳 — none(도식 전체를 고르지 않는다)    (대조)
//  P8  고른 뒤 문서 그대로 — .fig · 상자의 pointer-events 계산값 none · de-pickall 표식 0
//  P9  평범한 테두리 상자 — 그 상자                                 (대조)
//  P10 opacity:0 덮개(바탕 있음) 아래 상자 — 아래 상자
//  P11 선만 있는(fill none) 도형 안쪽 빈 곳 — none(칠한 데만 잡는다)
//  P12 상자 위에 누름을 통과시킨 선 층(SVG · 장보다 작음)이 덮였을 때 — 아래 상자(선 층 전체가 아니다)
//      (2.2.3 회귀: 부품 방식 장표가 상자 사이 연결선을 이렇게 얹는다 — SNUCOM 덱 130개 중 8개가 선 층으로 잡혔다)
//  P13 바탕 있는 판 안, 누름을 통과시킨 투명한 포장 아래 상자 — 아래 상자(그 판이 아니다)
//  P14 그 선 층 위의 칠한 점 — 그 점(누름 통과 층의 칠한 도형은 여전히 잡는다)
//  W   (배선) hello 를 받았고 모든 물음에 답이 왔고 고른 것이 하나 이상
//
//  DECK_EDIT_UI=<index.html 경로> 로 다른 판(고치기 전 코드)을 돌릴 수 있다 — fail-first 확인용.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = process.env.DECK_EDIT_UI || path.join(ROOT, "apps/builtin/deck-edit/ui/index.html");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬이 없어 건너뜁니다(CHROME_BIN 으로 지정) — 고르기 런타임 검증 미실행"); process.exit(0); }

const src = readFileSync(UI, "utf8");
const m = /var AGENT = '\(' \+ (function \(\) \{[\s\S]*?\n  \}) \+ '\)\(\);';/.exec(src);
if (!m) { console.error("FAIL  ui/index.html 에서 AGENT 대리 스크립트를 찾지 못했다"); process.exit(1); }
const AGENT = `<script>(${m[1]})();<\/script>`;

const box = (id, l, t, w, h, extra = "") => `<div id="${id}" style="position:absolute;left:${l}px;top:${t}px;width:${w}px;height:${h}px;${extra}"></div>`;
const DECK = `<!doctype html><html><head>${AGENT}<style>
.slide{width:1280px;height:720px;background:#fff;position:relative;overflow:hidden}
.fig{position:absolute;left:0;top:0;width:1280px;height:720px;pointer-events:none}
</style></head><body><main>
<section class="slide page" id="s-a"><h1 style="margin:24px 64px;font-size:28px">도식 장</h1>
<svg class="fig" viewBox="0 0 1280 720"><g id="gw">
<rect id="r1" x="100" y="200" width="200" height="120" fill="#EAF1FF" stroke="#2D6BF0"/>
<g id="g2"><circle cx="700" cy="300" r="30" fill="#2D6BF0"/><rect x="740" y="280" width="120" height="40" fill="#fff" stroke="#9AA5B8"/></g>
<rect id="ro" x="400" y="450" width="200" height="120" fill="none" stroke="#9AA5B8" stroke-width="2"/>
<rect id="rfar" x="1000" y="600" width="200" height="80" fill="#F2F4F8"/>
</g></svg></section>
<section class="slide page" id="s-b">
${box("b3", 80, 80, 240, 120, "background:#FFF4D6;pointer-events:none")}
${box("b4", 400, 80, 240, 120, "background:#E6F6EE")}
${box("cover4", 360, 40, 700, 400)}
${box("b5lo", 80, 300, 240, 120, "background:#ddd;z-index:1")}
${box("b5hi", 200, 360, 240, 120, "background:#bbb;z-index:2")}
${box("b9", 700, 500, 200, 100, "border:2px solid #2D6BF0")}
${box("b10", 1000, 480, 200, 120, "background:#FDE")}
${box("fade10", 960, 460, 280, 160, "background:#000;opacity:0")}
</section>
<section class="slide page" id="s-c"><p style="margin:40px">끝</p></section>
<section class="slide page" id="s-d">
<div id="panel13" style="position:absolute;left:40px;top:40px;width:1100px;height:560px;background:#F6F8FB">
<div id="b12" style="position:absolute;left:110px;top:160px;width:300px;height:150px;background:#E6F6EE"></div>
<div id="b13" style="position:absolute;left:610px;top:430px;width:200px;height:110px;background:#FDE"></div>
<svg id="wire12" viewBox="0 0 900 300" style="position:absolute;left:60px;top:110px;width:900px;height:300px;pointer-events:none"><path d="M0 50 H900" stroke="#2D6BF0" stroke-width="2" fill="none"/><circle id="dot14" cx="700" cy="200" r="24" fill="#2D6BF0"/></svg>
<div id="veil13" style="position:absolute;left:560px;top:410px;width:500px;height:140px;pointer-events:none"></div>
</div></section>
</main></body></html>`;

const PAGE = `<!doctype html><html><head></head><body><pre id="out"></pre><script>
(async function () {
  const R = { hello: false, asked: 0, answered: 0, found: 0, picks: {} };
  const waits = {}; let seq = 1, hello;
  const helloP = new Promise(function (res) { hello = res; });
  addEventListener('message', function (ev) {
    const d = ev.data; if (!d || d.__de !== 1) return;
    if (d.op === 'hello') { R.hello = true; hello(); return; }
    if (waits[d.id]) { R.answered++; waits[d.id](d); delete waits[d.id]; }
  });
  const f = document.createElement('iframe');
  f.style.cssText = 'position:absolute;left:0;top:0;width:1300px;height:3400px;border:0';
  f.srcdoc = ${JSON.stringify(DECK).replace(/<\//g, "<\\/")};
  document.body.appendChild(f);
  function pick(name, fi, x, y) { return new Promise(function (res) {
    const id = seq++; R.asked++;
    waits[id] = function (d) { const ctx = d.none || !d.rect ? null : String(d.ctx || ''); R.picks[name] = ctx; if (ctx) R.found++; res(ctx); };
    f.contentWindow.postMessage({ __de: 1, id: id, op: 'pick', fi: fi, x: x, y: y }, '*');
    setTimeout(function () { if (waits[id]) { delete waits[id]; R.picks[name] = 'TIMEOUT'; res('TIMEOUT'); } }, 3000);
  }); }
  const is = function (ctx, tagId) { return typeof ctx === 'string' && ctx.endsWith(' · ' + tagId); };
  try {
    await Promise.race([helloP, new Promise(function (res) { setTimeout(res, 8000); })]);
    R.P1 = is(await pick('P1', 0, 200, 260), 'rect#r1');
    R.P2 = is(await pick('P2', 0, 700, 300), 'g#g2');
    R.P7 = (await pick('P7', 0, 1100, 150)) === null;
    R.P11 = (await pick('P11', 0, 500, 510)) === null;
    R.P3 = is(await pick('P3', 1, 200, 140), 'div#b3');
    R.P4 = is(await pick('P4', 1, 520, 140), 'div#b4');
    R.P5 = is(await pick('P5', 1, 280, 400), 'div#b5hi');
    R.P9 = is(await pick('P9', 1, 800, 550), 'div#b9');
    R.P10 = is(await pick('P10', 1, 1100, 540), 'div#b10');
    R.P6 = (await pick('P6', 2, 900, 500)) === null;
    R.P12 = is(await pick('P12', 3, 300, 290), 'div#b12');
    R.P13 = is(await pick('P13', 3, 750, 520), 'div#b13');
    R.P14 = is(await pick('P14', 3, 800, 350), 'circle#dot14');
    const doc = f.contentDocument;
    R.P8 = getComputedStyle(doc.querySelector('.fig')).pointerEvents === 'none'
      && getComputedStyle(doc.getElementById('b3')).pointerEvents === 'none'
      && doc.querySelectorAll('.de-pickall').length === 0;
    R.W = R.hello && R.asked > 0 && R.asked === R.answered && R.found > 0;
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})();
<\/script></body></html>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "deck-pick-", virtualTimeBudget: 60000, timeoutMs: 90000, args: ["--window-size=1400,1000"] });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  결과 표지를 못 받았다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 600)); process.exit(1); }
const R = JSON.parse(res.text.trim());
if (R.error) console.error("페이지 예외:", R.error);
let fails = 0;
const check = (k, why) => { const ok = R[k] === true; console.log(`${ok ? "ok  " : "FAIL"}  ${k} — ${why}${ok ? "" : `  (고른 것: ${JSON.stringify(R.picks[k] ?? null)})`}`); if (!ok) fails++; };
check("W", "(배선) hello · 모든 물음에 답 · 고른 것 하나 이상");
check("P1", "누름을 통과시킨 장 크기 SVG 층 안의 채운 도형을 고른다");
check("P2", "그 층 안 작은 묶음(g) 안의 도형 — 그 묶음");
check("P3", "pointer-events:none 인 HTML 상자도 고른다");
check("P4", "투명한 덮개 아래의 상자를 고른다");
check("P5", "겹친 두 상자 — 위의 것");
check("P6", "빈 자리는 none");
check("P7", "장 크기 도식의 빈 곳은 none(도식 전체를 고르지 않는다)");
check("P8", "고른 뒤 문서 그대로 — pointer-events 계산값 · 임시 표식 없음");
check("P9", "평범한 테두리 상자 — 종전과 같다");
check("P10", "opacity 0 덮개 아래의 상자를 고른다");
check("P11", "선만 있는 도형의 안쪽 빈 곳은 none");
check("P12", "상자 위에 누름을 통과시킨 선 층 — 아래 상자(선 층 전체가 아니다)");
check("P13", "바탕 있는 판 안, 누름 통과 투명 포장 아래 상자 — 아래 상자(판이 아니다)");
check("P14", "누름 통과 선 층 위의 칠한 점 — 그 점");
console.log(fails ? `${fails} 실패` : "모두 통과");
process.exit(fails ? 1 : 0);
