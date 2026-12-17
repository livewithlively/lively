// 가져오기 연결 탭 → 메일 → 새 탭 승인 링크. 화면과 탭은 실제 모듈, 데스크톱이 보내는 사건만 흉내 낸다.
import assert from "node:assert/strict";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const chrome = findChrome();
if (!chrome) { console.log("skip  가져오기 브라우저 탭 시험에 크롬이 필요합니다."); process.exit(0); }
const root = path.resolve(import.meta.dirname, "..");
const bundle = buildSync({
  stdin: { contents: 'export * from "./web/v2/connect-browser.ts"; export * from "./web/v2/browser-tabs.ts";', resolveDir: root },
  bundle: true, format: "iife", logLevel: "error", globalName: "B", write: false, platform: "browser", target: "es2020",
}).outputFiles[0].text.replace(/<\/script/g, "<\\/script");
const copy = ["01-base.css", "03-components.css", "42-v2-panes.css", "57-connect-hub.css"].map(f => path.join(root, "public/styles", f));

function check() {
  const q = s => document.querySelector(s);
  const bar = q(".cnh-tabs"), host = q(".cnh-web");
  const active = () => q('.cnh-tab-pick[aria-pressed="true"]').innerText;
  const results = [];
  const ok = (v, name) => { if (!v) throw new Error(name); results.push(name); };
  const go = (t, url, title) => {
    t.view.getURL = () => url;
    t.view.getTitle = () => title;
    t.view.dispatchEvent(new Event("did-navigate"));
  };
  for (const direct of [true, false]) {
    const key = direct ? "connect-direct" : "box-test-helper";
    const original = "https://login.example.org/verify";
    const hand = [], urls = [];
    if (!direct) B.ensureTab(key, original);
    const run = B.mountConnectBrowser(host, bar, key, direct ? { url: original } : { handoff: on => hand.push(on) }, url => urls.push(url));
    const main = B.getTab(key), view = main.view;
    view.getWebContentsId = () => 50;
    if (!direct) B.requestHandoff(main, "로그인해 주세요.");
    ok(active() === "연결 화면" && !q(".cnh-tab-close"), "연결 탭은 고정");
    q(".cnh-tab-add").click();
    const input = q(".pn-web:not([hidden]) .pn-web-in");
    const mail = B.allTabs().at(-1);
    mail.view.getWebContentsId = () => 51;
    ok(active() === "새 탭" && document.activeElement === input && input.value === "", "새 탭 주소 입력");
    input.value = "mail.example.org";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    ok(mail.view.getAttribute("src") === "https://mail.example.org", "메일 주소 입력 후 이동");
    go(mail, "https://mail.example.org/inbox", "받은편지함");
    ok(active() === "받은편지함" && B.tabsOfSession(key).length === 1, "메일 탭은 도우미 세션 밖");
    const normal = B.ensureTab("ordinary", original);
    const release = B.dockTab(normal.key, document.createElement("div"), () => 1);
    main.hiddenAt = normal.hiddenAt = Date.now() - B.SLEEP_AFTER_MS - 1000;
    main.mode = normal.mode = "cold";
    window.sweepTimers.forEach(fn => fn());
    ok(normal.asleep === original, "비교용 일반 탭은 절전 상태가 됨");
    release();
    B.destroyTab(normal.key);
    ok(!main.asleep && main.view === view && main.url === original, "다른 탭에 오래 있어도 원래 탭 유지");
    const approval = "https://login.example.org/confirm";
    window.onNewTab({ guest: 51, url: approval });
    const tab = B.allTabs().at(-1);
    ok(tab.url === approval && active() === "login.example.org" && !window.outside, "새 창 승인 링크는 내부 탭");
    go(tab, "https://login.example.org/confirmed", "승인 완료");
    ok(!B.storedUrls()[mail.key] && !B.storedUrls()[tab.key], "메일과 인증 주소 저장 안 함");
    ok(urls.every(u => u === original), "메일과 승인 탭 이동은 연결 결과에 영향 없음");
    q(".cnh-tabs-list .cnh-tab:last-child .cnh-tab-close").click();
    ok(!B.getTab(tab.key) && active() === "받은편지함", "닫으면 직전 탭");
    window.onNewTab({ guest: 51, url: approval, background: true });
    ok(active() === "받은편지함" && B.allTabs().length === 3, "뒤에서 열면 메일 계속 표시");
    window.onNewTab({ guest: 51, url: approval });
    q(".cnh-tabs-list .cnh-tab:last-child .cnh-tab-close").click();
    ok(active() === "받은편지함", "중간에 다른 탭이 있어도 승인 링크를 연 탭으로 복귀");
    go(main, "https://login.example.org/done", "연결 완료");
    ok(urls.at(-1).endsWith("/done") && active() === "받은편지함", "원래 탭의 결과를 계속 수신");
    q(".cnh-tab-pick").click();
    ok(main.view === view && !main.anchor.closest(".pn-web").hidden, "연결 화면 복귀");
    if (!direct) {
      ok(hand.at(-1) && !!main.handoff, "로그인 부탁 보존");
      q(".pn-web:not([hidden]) .pn-web-handoff .pri").click();
      ok(!hand.at(-1) && !main.handoff, "돌아온 뒤 완료 가능");
    }
    window.onNewTab({ guest: 50, url: approval });
    ok(active() === "login.example.org", "연결 화면의 새 창 링크도 내부 탭");
    for (const width of [300, 390, 768, 1440]) {
      const frame = q(".cnh-web-frame");
      frame.style.width = width + "px";
      const head = q(".cnh-web-bar");
      ok(head.scrollWidth <= head.clientWidth && q(".cnh-tab-add").offsetWidth > 0, width + "px 탭 줄");
    }
    run.destroy();
    ok(!bar.children.length && !host.children.length && B.allTabs().length === (direct ? 0 : 1), "임시 탭 정리");
    if (!direct) B.destroyTab(key, true);
  }
  // 도우미가 여러 탭을 쓰면 로그인을 부탁한 실제 탭을 고정 칸에서 보여 준다.
  const sid = "box-other";
  const first = B.ensureTab(sid, "https://app.example.org");
  const second = B.ensureTab(sid + "#2", "https://verify.example.org");
  second.view.getWebContentsId = () => 52;
  B.requestHandoff(second, "두 번째 탭에서 로그인해 주세요.");
  const urls = [];
  const run = B.mountConnectBrowser(host, bar, sid, { handoff() {} }, url => urls.push(url));
  ok(!!second.anchor && !first.anchor && urls.at(-1) === second.url, "처음부터 부탁이 걸린 둘째 탭 표시");
  window.onNewTab({ guest: 52, url: "https://mail.example.org" });
  ok(active() === "mail.example.org", "둘째 탭에서 연 링크도 가져오기 안에 표시");
  B.answerHandoff(second, true);
  ok(!!first.anchor && !second.anchor && active() === "mail.example.org", "부탁이 끝나도 메일 유지");
  B.requestHandoff(second, "추가 확인");
  q(".cnh-tab-pick").click();
  ok(!!second.anchor && !first.anchor && urls.at(-1) === second.url, "메일에서 돌아가면 새로 부탁한 탭 표시");
  B.blankTab(second);
  ok(!!first.anchor && !second.anchor && urls.at(-1) === first.url, "도우미가 부탁한 탭을 비우면 첫 탭으로 복귀");
  run.destroy();
  ok(!first.anchor && !second.anchor && B.allTabs().length === 2, "도우미의 두 탭은 그대로 유지");
  B.destroyTab(second.key);
  B.destroyTab(first.key);
  return results;
}

const html = `<!doctype html><meta charset="utf-8">
${copy.map(f => '<link rel="stylesheet" href="' + path.basename(f) + '">').join("")}
<pre id="out"></pre>
<div class="cnh-web-frame" style="height:450px"><div class="cnh-web-bar"><div class="cnh-tabs"></div><span class="cnh-web-tag">내 차례</span></div><div class="cnh-web"></div></div>
<script>
window.sweepTimers = [];
const interval = window.setInterval;
window.setInterval = (fn, ms) => { if (ms === 5000) window.sweepTimers.push(fn); return interval(fn, ms); };
window.open = () => window.outside = true;
window.livelyDesktop = { browserSurface: { version: 1 }, browserNewTabs: { subscribe(fn) { window.onNewTab = fn; return () => {}; } } };
</script>
<script>${bundle}</script>
<script>
try { document.getElementById("out").textContent = JSON.stringify((${check})()); }
catch (err) { document.getElementById("out").textContent = JSON.stringify({ error: String(err.stack || err) }); }
document.getElementById("out").textContent += "\\nENDRESULT";
</script>`;
const out = readOut(await dumpDom(chrome, { html, copy, prefix: "connect-browser-" }));
assert.ok(out.text, out.out || "결과 없음");
const results = JSON.parse(out.text);
assert.ok(Array.isArray(results), results.error);
console.log("가져오기 브라우저 탭 " + results.length + "건 통과");
