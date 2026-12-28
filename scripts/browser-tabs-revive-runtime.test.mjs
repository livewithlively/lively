#!/usr/bin/env node
// 브라우저 탭 — 페이지가 스스로 창을 닫아 게스트가 사라진 탭을 다시 세운다 (#5999 · 운영 실측 2026-12-13)
//
//  실측: 연결 도우미의 탭에서 피그마 «Google 계정으로 계속하기» → 팝업용 마무리 페이지(finish_google_sso)가 같은 탭에서 열려
//   window.close() → 게스트가 사라짐 → 그 뒤 읽기 · 이동 · 찍기가 전부 «Invalid guestInstanceId» 로 실패하고 탭이 영영 죽었다.
//
// 사양(엣지 표 — 행마다 단언 하나 이상):
//  RV1 ★ 페이지가 창을 닫으면(close) 탭은 새 webview 로 다시 선다 — 옛 webview 는 DOM 에서 빠지고 새 것이 그 자리에 있다
//  RV2 ★ 저장된 주소를 잊는다(그 페이지가 다시 열려 또 닫히지 않게) · 탭 주소 · 제목은 빈 값 · 오류 줄에 사정이 적힌다
//  RV3 탭 대장 · 열쇠 · 걸린 부탁(handoff)은 그대로 — 부탁이 거절로 끝나지 않는다
//  RV4 사라짐(destroyed)도 같은 처리 · 이미 갈아 끼운 옛 webview 의 늦은 사건은 무시한다(다시 세우지 않는다)
//  RV5 우리가 내린 탭(destroyTab)의 destroyed 는 탭을 되살리지 않는다
//  RV6 다시 선 뒤의 새 webview 가 또 닫히면 또 다시 선다(듣개가 새 것에도 걸린다)
//  RV7 ★ 오류 줄의 사정은 새 webview 의 빈 화면 적재에 지워지지 않는다 — 다른 주소로 실제로 가면 지워지고, 그 뒤는 종전대로(적재 시작에 지운다)
//  RV8 ★ (#6584 · 2026-12-28 QA) AI 가 연 주소(home)가 있으면 빈 화면이 아니라 그 주소로 다시 선다 · closed 사건이 나간다 · 부탁은 그대로
//  RV9 ★ 돌아간 페이지가 곧바로 또 닫히면 되풀이하지 않는다(빈 화면)
//  PR1 ★ 미리 열기(primeTab) — 빈 탭이면 연다 · AI 가 그 뒤에 쓴 탭 · 부탁이 걸린 탭 · 다른 페이지가 열린 탭 · https 아닌 주소는 건드리지 않는다
//
// 왜 런타임인가: webview 요소를 갈아 끼우는 일이라 DOM 이 있어야 한다. 크롬이 없는 면에서는 건너뛴다(종료코드 0).
// fail-first: close · destroyed 듣개를 지우면 RV1 · RV4 · RV6 이, 저장 주소 지우기를 빼면 RV2 가, destroyTab 가드(tabs.get(key) === t)를
//  빼면 RV5 가 빨갛다(BROWSER_TABS_SRC 로 변형본을 물려 확인).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 탭 다시 세우기 런타임 검증 미실행"); process.exit(0); }
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }
const SRC = process.env.BROWSER_TABS_SRC || path.join(ROOT, "web/v2/browser-tabs.ts");
const bundle = execFileSync(ESBUILD, [SRC, "--bundle", "--format=iife", "--global-name=BT", "--platform=browser", "--log-level=error"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const PAGE = `<!doctype html><meta charset="utf-8"><div id="app"></div><pre id="out">PENDING</pre>
<script>${bundle.replace(/<\/script/g, "<\\/script")}</script>
<script>
(async function(){
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const KEY = 'box-test-00000001';
    const t = BT.ensureTab(KEY, 'https://www.example.test/finish_sso');
    BT.rememberUrl(KEY, 'https://www.example.test/finish_sso');
    t.title = '마무리';
    let answered = null;
    BT.requestHandoff(t, '로그인해 주세요').then((a) => { answered = a; });
    const v1 = t.view;
    R.before = { inDom: document.contains(v1), stored: BT.storedUrls()[KEY] || null, url: t.url };
    v1.dispatchEvent(new Event('close'));
    await sleep(20);
    const v2 = t.view;
    R.rv1 = { swapped: v2 !== v1, oldInDom: document.contains(v1), newInDom: document.contains(v2), tag: v2 && v2.tagName, src: v2 && v2.getAttribute('src'), key: v2 && v2.dataset.btKey };
    R.rv2 = { stored: BT.storedUrls()[KEY] || null, url: t.url, title: t.title, error: t.lastError, said: BT.CLOSED_BY_PAGE };
    R.rv3 = { same: BT.getTab(KEY) === t, count: BT.allTabs().length, handoff: !!t.handoff, answered };
    //  RV7 — 사정은 빈 화면 적재에 지워지지 않고, 다른 주소로 실제로 가면 지워진다
    v2.dispatchEvent(new Event('did-start-loading')); v2.getURL = () => 'about:blank'; v2.dispatchEvent(new Event('did-navigate')); v2.dispatchEvent(new Event('did-stop-loading'));
    const afterBlank = t.lastError;
    v2.dispatchEvent(new Event('did-start-loading'));
    const midNav = t.lastError;
    v2.getURL = () => 'https://www.example.test/next'; v2.dispatchEvent(new Event('did-navigate'));
    const afterNav = t.lastError;
    v2.dispatchEvent(new Event('did-fail-load')); t.lastError = '다른 오류'; v2.dispatchEvent(new Event('did-start-loading'));
    R.rv7 = { afterBlank, midNav, afterNav, later: t.lastError };
    try { const m = BT.storedUrls(); delete m[KEY]; localStorage.setItem(BT.WEB_URL_KEY, JSON.stringify(m)); } catch (_) {}
    //  RV4 — 옛 webview 의 늦은 사건은 무시 · 새 webview 의 destroyed 는 다시 세운다
    v1.dispatchEvent(new Event('destroyed')); v1.dispatchEvent(new Event('close'));
    await sleep(10);
    R.rv4a = { still: t.view === v2 };
    BT.rememberUrl(KEY, 'https://www.example.test/again');
    v2.dispatchEvent(new Event('destroyed'));
    await sleep(10);
    const v3 = t.view;
    R.rv4b = { swapped: v3 !== v2, oldInDom: document.contains(v2), newInDom: document.contains(v3), stored: BT.storedUrls()[KEY] || null };
    //  RV6 — 또 닫히면 또 선다
    v3.dispatchEvent(new Event('close'));
    await sleep(10);
    const v4 = t.view;
    R.rv6 = { swapped: v4 !== v3, newInDom: document.contains(v4), count: BT.allTabs().length };
    //  RV5 — 우리가 내린 탭
    BT.destroyTab(KEY);
    v4.dispatchEvent(new Event('destroyed')); v4.dispatchEvent(new Event('close'));
    await sleep(10);
    R.rv5 = { gone: !BT.getTab(KEY), count: BT.allTabs().length, views: document.querySelectorAll('webview').length };
    const K8 = 'box-test-00000008';
    const h = BT.ensureTab(K8, 'https://www.example.test/finish_sso');
    h.home = 'https://www.example.test/settings';
    BT.requestHandoff(h, '허용을 눌러 주세요');
    const evs = []; const off = BT.onTabEvent((e) => { if (e.type === 'closed') evs.push(e.key); });
    h.view.dispatchEvent(new Event('close')); await sleep(10);
    R.rv8 = { src: h.view.getAttribute('src'), url: h.url, handoff: !!h.handoff, evs: evs.slice(), said: h.lastError === BT.CLOSED_BACK_HOME };
    h.view.dispatchEvent(new Event('close')); await sleep(10);
    R.rv9 = { src: h.view.getAttribute('src'), url: h.url }; off();
    const U = 'https://www.figma.com/settings', now = Date.now();
    const p1 = BT.primeTab('box-test-p1', U, now); const t1 = BT.getTab('box-test-p1');
    const a2 = BT.ensureTab('box-test-p2', 'about:blank'); a2.aiAt = now + 5;
    const a3 = BT.ensureTab('box-test-p3', 'about:blank'); BT.requestHandoff(a3, 'x');
    BT.ensureTab('box-test-p4', 'https://other.test/');
    R.pr1 = { p1, src: t1.view.getAttribute('src'), primed: t1.primed, home: t1.home, ai: BT.primeTab('box-test-p2', U, now), ask: BT.primeTab('box-test-p3', U, now), busy: BT.primeTab('box-test-p4', U, now), http: BT.primeTab('box-test-p5', 'http://x.test/', now) };
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + '\\nENDRESULT';
})();
</script>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "browser-tabs-revive-", virtualTimeBudget: 8000 });
const res = readOut(dom);
if (!res.text) { console.error("FAIL  결과를 못 읽었다:", String(res.out).slice(0, 400)); process.exit(1); }
const R = JSON.parse(res.text);
if (R.error) { console.error("FAIL  페이지 오류:", R.error); process.exit(1); }

let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log("ok  " + name); } catch (e) { console.error("FAIL " + name + "\n  " + String(e.message).split("\n").join("\n  ")); process.exitCode = 1; } };

t("전제 — 탭이 서 있고 주소가 저장돼 있다", () => {
  assert.equal(R.before.inDom, true); assert.equal(R.before.stored, "https://www.example.test/finish_sso");
});
t("RV1 ★ 페이지가 창을 닫으면 새 webview 로 다시 선다(옛 것은 빠지고 새 것이 붙는다 · 빈 화면)", () => {
  assert.equal(R.rv1.swapped, true, "★ webview 를 갈아 끼우지 않았다 — 탭이 죽은 게스트를 그대로 쥐고 있다");
  assert.equal(R.rv1.oldInDom, false, "옛 webview 가 DOM 에 남았다");
  assert.equal(R.rv1.newInDom, true, "새 webview 가 DOM 에 없다");
  assert.equal(R.rv1.tag, "WEBVIEW"); assert.equal(R.rv1.src, "about:blank"); assert.equal(R.rv1.key, "box-test-00000001");
});
t("RV2 ★ 저장된 주소를 잊고 · 주소와 제목은 빈 값 · 오류 줄에 사정을 적는다", () => {
  assert.equal(R.rv2.stored, null, "★ 창을 닫는 페이지의 주소가 저장돼 남았다 — 다음에 열면 또 닫히고 또 죽는다");
  assert.equal(R.rv2.url, ""); assert.equal(R.rv2.title, "");
  assert.equal(R.rv2.error, R.rv2.said);
  assert.match(R.rv2.said, /스스로 창을 닫았습니다/); assert.match(R.rv2.said, /browser_handoff/);
});
t("RV3 탭 대장 · 걸린 부탁은 그대로", () => {
  assert.equal(R.rv3.same, true); assert.equal(R.rv3.count, 1);
  assert.equal(R.rv3.handoff, true, "걸려 있던 부탁이 사라졌다"); assert.equal(R.rv3.answered, null, "부탁이 답으로 끝났다");
});
t("RV7 ★ 사정은 빈 화면 적재에 지워지지 않고 · 다른 주소로 가면 지워진다 · 그 뒤는 종전대로", () => {
  assert.equal(R.rv7.afterBlank, R.rv2.said, "★ 새 webview 의 빈 화면 적재가 사정을 지웠다 — AI 가 왜 빈 화면인지 모른다");
  assert.equal(R.rv7.midNav, R.rv2.said, "이동을 시작만 했는데 지워졌다");
  assert.equal(R.rv7.afterNav, "", "다른 주소로 갔는데 사정이 남았다");
  assert.equal(R.rv7.later, "", "그 뒤의 오류가 적재 시작에 안 지워진다(종전 동작이 바뀌었다)");
});
t("RV4 옛 webview 의 늦은 사건은 무시하고 · 새 webview 의 사라짐(destroyed)은 다시 세운다", () => {
  assert.equal(R.rv4a.still, true, "이미 갈아 끼운 옛 webview 의 사건이 탭을 또 갈았다");
  assert.equal(R.rv4b.swapped, true, "★ destroyed 를 듣지 않는다"); assert.equal(R.rv4b.oldInDom, false); assert.equal(R.rv4b.newInDom, true);
  assert.equal(R.rv4b.stored, null);
});
t("RV6 다시 선 webview 가 또 닫히면 또 선다", () => {
  assert.equal(R.rv6.swapped, true, "다시 세운 webview 에 듣개가 없다"); assert.equal(R.rv6.newInDom, true); assert.equal(R.rv6.count, 1);
});
t("RV5 우리가 내린 탭은 되살아나지 않는다", () => {
  assert.equal(R.rv5.gone, true); assert.equal(R.rv5.count, 0, "내린 탭이 되살아났다"); assert.equal(R.rv5.views, 0, "webview 가 남았다");
});
t("RV8 ★ AI 가 연 주소가 있으면 그 주소로 다시 선다 — 부탁 아래 빈 화면만 남지 않는다", () => {
  assert.equal(R.rv8.src, "https://www.example.test/settings", "★ 빈 화면으로 섰다"); assert.equal(R.rv8.url, "https://www.example.test/settings");
  assert.equal(R.rv8.handoff, true); assert.deepEqual(R.rv8.evs, ["box-test-00000008"], "★ 닫혔다는 사건이 없다 — AI 가 50초를 다 기다린다"); assert.equal(R.rv8.said, true);
});
t("RV9 ★ 곧바로 또 닫히면 되풀이하지 않는다", () => { assert.equal(R.rv9.src, "about:blank"); assert.equal(R.rv9.url, ""); });
t("PR1 ★ 미리 열기 — 빈 탭만 연다", () => {
  assert.deepEqual(R.pr1, { p1: true, src: "https://www.figma.com/settings", primed: "https://www.figma.com/settings", home: "https://www.figma.com/settings", ai: false, ask: false, busy: false, http: false });
});
console.log(`\n${pass} 통과`);
