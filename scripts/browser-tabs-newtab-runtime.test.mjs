#!/usr/bin/env node
// 웹 칸 새 탭 링크 → 곁칸의 새 웹 탭 — 화면 쪽 받기(web/v2/browser-tabs.ts openNewTabRequest · #6305)
//
//  신고(상민 2026-12-15): 데스크톱 앱 곁칸 [웹]에서 Claude 로그인을 시작해 이메일 인증을 보냈고, 같은 웹 칸의 프로톤 메일에서 «로그인»
//   버튼(새 탭 링크)을 누르니 크롬이 열려 로그인 상태가 갈라졌다. 데스크톱이 그 요청을 이 화면으로 넘기면(preload browserNewTabs) 화면은
//   연 탭을 찾아 곁칸에게 새 웹 탭을 세우라고 묻고(TabOpenRequest — exact 먼저), 아무도 안 받으면 종전대로 시스템 브라우저로 연다.
//
// 사양(엣지 표 — 스크래치패드 spec.md 의 N 행, 행마다 단언 하나 이상):
//  N1 다리가 있으면 첫 탭(층)을 세울 때 한 번 구독한다 — 둘째 탭에서 다시 구독하지 않는다 · 다리로 온 요청도 같은 길
//  N2 ★ 있는 탭의 guest + https → 'open' 사건(from = 그 탭 열쇠 · session = 세션 부분 · url · background) · exact 에서 받으면 'tab' · 시스템 브라우저 0
//  N3 exact 에서 아무도 안 받으면 둘째 판(exact:false)으로 한 번 더 — 받으면 'tab'
//  N4 ★ 아무도 안 받으면 'outside' — window.open(url, '_blank', 'noopener') 한 번(데스크톱이 시스템 브라우저로 보낸다)
//  N5 모르는 guest(그 사이 닫힌 탭) → 사건 없이 'outside'
//  N6 ★ 열 수 없는 주소(javascript · file · data · about · 빈 값 · 글자 아님 · 8192 초과 · 깨진 주소) → '' · 사건 0 · window.open 0
//  N7 background 는 엄격히 true 일 때만 — 'true' 글자는 아니다
//  N8 ★ 다리가 없으면(구 앱 · 브라우저) 구독하지 않고 탭 만들기는 멀쩡하다
//
// 왜 런타임인가: webview 요소 · 층 · window.open 을 다룬다(DOM 필요). 크롬이 없는 면에서는 건너뛴다(종료코드 0).
// fail-first(2026-12-15): 변경 전 browser-tabs.ts(git show HEAD)로 돌리면 openNewTabRequest 가 없어 N1~N7 이 빨갛다(BROWSER_TABS_SRC 로 물림).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 새 탭 링크 런타임 검증 미실행"); process.exit(0); }
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }
const SRC = process.env.BROWSER_TABS_SRC || path.join(ROOT, "web/v2/browser-tabs.ts");
const bundle = execFileSync(ESBUILD, [SRC, "--bundle", "--format=iife", "--global-name=BT", "--platform=browser", "--log-level=error"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  .replace(/<\/script/g, "<\\/script");

//  데스크톱 다리 흉내 — 번들보다 **먼저** 세운다(번들은 층을 세울 때 livelyDesktop 을 읽는다). window.open 은 부른 인자만 적는다.
const FAKE_BRIDGE = `<script>
window.__subs = 0; window.__cb = null; window.__opened = [];
window.open = function () { window.__opened.push([].slice.call(arguments)); return null; };
window.livelyDesktop = { browserNewTabs: { subscribe: function (cb) { window.__subs++; window.__cb = cb; return function () {}; } } };
</script>`;

const WITH_BRIDGE = `<!doctype html><meta charset="utf-8"><pre id="out">PENDING</pre>
${FAKE_BRIDGE}
<script>${bundle}</script>
<script>
(async function(){
  const R = {};
  const take = (a) => a.splice(0, a.length);
  try {
    R.before = { subs: window.__subs, bridge: !!BT.newTabBridge() };
    const KEY = 'box-test-00000001#2';
    const t = BT.ensureTab(KEY, 'about:blank');
    t.view.getWebContentsId = () => 77;          // 붙은 게스트 흉내 — 데스크톱이 주는 guest 와 같은 값
    R.n1 = { subs: window.__subs, hasCb: typeof window.__cb === 'function' };
    const evs = [];
    let claim = 'exact';                          // 'exact' | 'second' | 'none'
    BT.onTabEvent((ev) => {
      if (ev.type !== 'open') return;
      evs.push(Object.assign({}, ev));
      if ((claim === 'exact' && ev.exact) || (claim === 'second' && !ev.exact)) ev.claimed = true;
    });
    const U = 'https://claude.ai/magic-link#abc';
    R.n2 = { r: BT.openNewTabRequest({ guest: 77, url: U, background: false }), evs: take(evs), opened: take(window.__opened) };
    claim = 'second';
    R.n3 = { r: BT.openNewTabRequest({ guest: 77, url: 'https://a.example/x', background: true }), evs: take(evs), opened: take(window.__opened) };
    claim = 'none';
    R.n4 = { r: BT.openNewTabRequest({ guest: 77, url: 'https://a.example/y' }), evs: take(evs), opened: take(window.__opened) };
    claim = 'exact';
    R.n5 = { r: BT.openNewTabRequest({ guest: 999, url: 'https://a.example/z' }), evs: take(evs), opened: take(window.__opened) };
    const bad = ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'about:blank', '', '   ', 42, null, undefined, {}, 'not a url',
      'https://a.example/' + 'x'.repeat(8200), 'chrome://settings'];
    R.n6 = bad.map((u) => ({ r: BT.openNewTabRequest({ guest: 77, url: u }), evs: take(evs).length, opened: take(window.__opened).length }));
    R.n6none = { r: BT.openNewTabRequest(null), r2: BT.openNewTabRequest('x'), evs: take(evs).length, opened: take(window.__opened).length };
    BT.openNewTabRequest({ guest: 77, url: 'https://a.example/b1', background: 'true' });
    BT.openNewTabRequest({ guest: 77, url: 'https://a.example/b2', background: 1 });
    BT.openNewTabRequest({ guest: 77, url: 'https://a.example/b3', background: true });
    R.n7 = take(evs).map((e) => e.background);
    //  다리로 온 요청도 같은 길(구독한 함수가 곧 openNewTabRequest)
    window.__cb({ guest: '77', url: 'https://a.example/via-bridge' });
    R.n1b = take(evs).map((e) => [e.url, e.from]);
    BT.ensureTab('box-test-00000001#3', 'about:blank');
    R.n1c = { subs: window.__subs };
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + '\\nENDRESULT';
})();
</script>`;

const NO_BRIDGE = `<!doctype html><meta charset="utf-8"><pre id="out">PENDING</pre>
<script>window.__opened = []; window.open = function () { window.__opened.push([].slice.call(arguments)); return null; };</script>
<script>${bundle}</script>
<script>
(function(){
  const R = {};
  try {
    const t = BT.ensureTab('box-test-00000002', 'about:blank');
    R.n8 = { bridge: BT.newTabBridge(), tab: !!BT.getTab('box-test-00000002'), view: !!(t && t.view && t.view.isConnected), opened: window.__opened.length };
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + '\\nENDRESULT';
})();
</script>`;

async function run(html, prefix) {
  const dom = await dumpDom(chrome, { html, prefix, virtualTimeBudget: 8000 });
  const res = readOut(dom);
  if (!res.text) { console.error("FAIL  결과를 못 읽었다:", String(res.out).slice(0, 400)); process.exit(1); }
  const R = JSON.parse(res.text);
  if (R.error) { console.error("FAIL  페이지 오류:", R.error); process.exit(1); }
  return R;
}
const A = await run(WITH_BRIDGE, "browser-tabs-newtab-");
const B = await run(NO_BRIDGE, "browser-tabs-newtab-nb-");

let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log("ok  " + name); } catch (e) { console.error("FAIL " + name + "\n  " + String(e.message).split("\n").join("\n  ")); process.exitCode = 1; } };

t("N1 다리가 있으면 첫 탭(층)을 세울 때 한 번 구독 · 둘째 탭에서 다시 안 한다 · 다리로 온 요청도 같은 길", () => {
  assert.deepEqual(A.before, { subs: 0, bridge: true }, "층을 세우기도 전에 구독했다(또는 다리를 못 읽는다)");
  assert.deepEqual(A.n1, { subs: 1, hasCb: true }, "★ 탭을 세워도 구독하지 않는다 — 데스크톱이 «받는다» 를 모르고 크롬으로 연다");
  assert.equal(A.n1c.subs, 1, "탭마다 다시 구독한다 — 요청이 겹으로 온다");
  assert.deepEqual(A.n1b, [["https://a.example/via-bridge", "box-test-00000001#2"]], "다리로 온 요청(글자 guest 포함)이 사건이 되지 않는다");
});
t("N2 ★ 있는 탭의 guest + https → open 사건(연 탭 · 세션 · 주소 · background) · exact 에서 받으면 'tab' · 시스템 브라우저 0", () => {
  assert.equal(A.n2.r, "tab");
  assert.equal(A.n2.evs.length, 1, "exact 에서 받았는데 또 물었다");
  const e = A.n2.evs[0];
  assert.deepEqual({ from: e.from, session: e.session, url: e.url, background: e.background, exact: e.exact },
    { from: "box-test-00000001#2", session: "box-test-00000001", url: "https://claude.ai/magic-link#abc", background: false, exact: true });
  assert.equal(A.n2.opened.length, 0, "★ 곁칸이 받았는데 시스템 브라우저도 열었다");
});
t("N3 exact 에서 아무도 안 받으면 둘째 판(exact:false)으로 한 번 더 · 받으면 'tab'", () => {
  assert.equal(A.n3.r, "tab");
  assert.deepEqual(A.n3.evs.map((e) => e.exact), [true, false]);
  assert.equal(A.n3.evs[1].background, true);
  assert.equal(A.n3.opened.length, 0);
});
t("N4 ★ 아무도 안 받으면 'outside' — window.open(url, '_blank', 'noopener') 한 번(종전대로 시스템 브라우저)", () => {
  assert.equal(A.n4.r, "outside");
  assert.equal(A.n4.evs.length, 2, "두 판 다 묻지 않았다");
  assert.deepEqual(A.n4.opened, [["https://a.example/y", "_blank", "noopener"]], "★ 아무도 안 받았는데 링크가 아무 데도 안 열린다");
});
t("N5 모르는 guest(그 사이 닫힌 탭) → 사건 없이 'outside'", () => {
  assert.equal(A.n5.r, "outside");
  assert.equal(A.n5.evs.length, 0);
  assert.deepEqual(A.n5.opened, [["https://a.example/z", "_blank", "noopener"]]);
});
t("N6 ★ 열 수 없는 주소 · 깨진 값은 버린다 — 사건 0 · 시스템 브라우저 0", () => {
  for (const [i, row] of A.n6.entries()) assert.deepEqual(row, { r: "", evs: 0, opened: 0 }, `bad[${i}]`);
  assert.deepEqual(A.n6none, { r: "", r2: "", evs: 0, opened: 0 }, "요청 자체가 객체가 아닐 때 죽거나 연다");
});
t("N7 background 는 엄격히 true 일 때만 — 'true' 글자 · 1 은 아니다", () => {
  assert.deepEqual(A.n7, [false, false, true]);
});
t("N8 ★ 다리가 없으면(구 앱 · 브라우저) 구독하지 않고 탭 만들기는 멀쩡하다", () => {
  assert.deepEqual(B.n8, { bridge: null, tab: true, view: true, opened: 0 });
});
console.log(`\n${pass} 통과`);
