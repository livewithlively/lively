// 가져오기 연결 탭 → 메일 → 새 탭 승인 링크. 화면과 탭은 실제 모듈, 데스크톱이 보내는 사건만 흉내 낸다.
import assert from "node:assert/strict";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const chrome = findChrome();
if (!chrome) { console.log("skip  가져오기 브라우저 탭 시험에 크롬이 필요합니다."); process.exit(0); }
const root = path.resolve(import.meta.dirname, "..");
const bundle = buildSync({
  //  (#6509) 까닭 고르기의 이름은 이름공간으로 읽는다 — 고치기 전 나무(그 이름이 없다)에서도 묶기가 죽지 않고 WB 행이 빨갛게 떨어지게.
  stdin: { contents: 'export * from "./web/v2/connect-browser.ts"; export * from "./web/v2/browser-tabs.ts"; import * as K from "./web/v2/browser-host-kit.ts"; export const HANDOFF_WHY_ASK = K.HANDOFF_WHY_ASK, HANDOFF_REASONS = K.HANDOFF_REASONS || [];', resolveDir: root },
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

  // ── WB. [못 해요] → 무엇이 막혔는지 고른다(#6509 · 상민 2026-12-17 «못해요 누르니까 유저가 무슨 문제 겪는지 확인도 안 하고 그냥 끝내버리는 게 맞냐») ──
  //  사양: [못 해요] 는 곧바로 답하지 않고 그 띠에 «무엇이 막혔나요?» 고르기(넷 + 직접 적기 + 돌아가기)를 세운다. 고르면 그 까닭과 함께 답한다 —
  //   부탁의 답(AI 가 받는다)과 가져오기 화면의 알림(handoff 둘째 값) 둘 다. 직접 적기는 빈 말이면 보내지 않는다. 부탁이 바뀌면 고르기는 접힌다.
  //   다른 세션 탭의 답은 이 화면에 오지 않는다.
  {
    const sid3 = "box-why";
    const t = B.ensureTab(sid3, "https://app.clickup.example/login");
    t.view.getWebContentsId = () => 60;
    const hands = [];
    const run3 = B.mountConnectBrowser(host, bar, sid3, { handoff: (on, ans) => hands.push([on, ans === undefined ? null : ans]) }, () => {});
    const band = () => q(".pn-web:not([hidden]) .pn-web-handoff");
    const vis = (el) => !!el && !el.hidden && el.getClientRects().length > 0;
    const text = () => band().querySelector(".pn-web-ho-t").textContent;
    const btns = (sel) => [...band().querySelectorAll(sel)].filter(vis).map((b) => b.textContent);
    const press = (label) => { const b = [...band().querySelectorAll(".pn-web-btn")].find((x) => vis(x) && x.textContent === label); if (!b) throw new Error("누를 것이 없다: " + label); b.click(); };
    const ask = (msg) => { let got = null; B.requestHandoff(t, msg).then((r) => { got = r; }); return () => got; };
    const tick = () => new Promise((z) => setTimeout(z, 0));
    const MSG = "클릭업에 로그인해 주세요. 끝나면 [완료]를 눌러 주세요.";
    return (async () => {
      let got = ask(MSG);
      ok(vis(band()) && text() === MSG && btns(".pn-web-ho-acts .pn-web-btn").join(",") === "완료,못 해요", "WB1 부탁 띠 — [완료] · [못 해요]");
      press("못 해요"); await tick();
      ok(!!t.handoff && got() === null && text() === B.HANDOFF_WHY_ASK, "WB2 ★ [못 해요] 는 곧바로 답하지 않고 무엇이 막혔는지 묻는다");
      ok(btns(".pn-web-why .pn-web-btn").join(",") === [...B.HANDOFF_REASONS.map((r) => r.label), "직접 적기", "돌아가기"].join(","), "WB2 고르기 넷 · 직접 적기 · 돌아가기");
      ok(document.activeElement === band().querySelector('.pn-web-why [data-why="no_account"]'), "WB2 첫 고르기에 초점");
      press("돌아가기"); await tick();
      ok(!!t.handoff && got() === null && text() === MSG && btns(".pn-web-ho-acts .pn-web-btn").join(",") === "완료,못 해요", "WB3 돌아가기 → 원래 부탁 · 답하지 않았다");
      press("못 해요"); await tick();
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await tick();
      ok(!!t.handoff && got() === null && text() === MSG && btns(".pn-web-ho-acts .pn-web-btn").join(",") === "완료,못 해요" && document.activeElement?.textContent === "못 해요", "WB12 고르기에서 Esc → 원래 부탁 · [못 해요] 에 초점");
      press("못 해요"); press("비밀번호를 몰라요"); await tick();
      ok(!t.handoff && JSON.stringify(got()) === JSON.stringify({ done: false, declined: true, byHuman: true, reason: "forgot" }), "WB4 ★ 고른 까닭이 부탁의 답에 실린다(AI 가 받는다)");
      ok(JSON.stringify(hands.at(-1)) === JSON.stringify([false, { done: false, reason: "forgot" }]) && !vis(band()), "WB4 ★ 가져오기 화면에도 답과 까닭이 간다 · 띠가 걷힌다");
      got = ask(MSG);
      ok(btns(".pn-web-ho-acts .pn-web-btn").join(",") === "완료,못 해요" && text() === MSG, "WB5 새 부탁은 처음 모양(고르기가 남지 않는다)");
      press("못 해요"); press("직접 적기"); await tick();
      const inp = band().querySelector(".pn-web-why-in");
      ok(vis(inp) && document.activeElement === inp, "WB6 직접 적기 → 적는 칸 · 초점");
      press("보내기"); await tick();
      ok(!!t.handoff && got() === null, "WB6 빈 말은 보내지 않는다");
      inp.value = "  회사 SSO 로만   들어가요 ";   // 한 줄 칸은 줄바꿈을 지운다 — 겹친 빈칸으로 다듬기를 본다
      inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); await tick();
      ok(JSON.stringify(got()) === JSON.stringify({ done: false, declined: true, byHuman: true, reason: "other", note: "회사 SSO 로만 들어가요" }), "WB7 ★ 적은 말이 다듬어져 실린다(Enter)");
      ok(JSON.stringify(hands.at(-1)) === JSON.stringify([false, { done: false, reason: "other", note: "회사 SSO 로만 들어가요" }]), "WB7 가져오기 화면에도 적은 말이 간다");
      got = ask(MSG);
      press("못 해요"); await tick();
      const prev = got;
      got = ask("2단계 인증 번호를 넣어 주세요.");
      await tick();
      ok(JSON.stringify(prev()) === JSON.stringify({ done: false, declined: true }) && text() === "2단계 인증 번호를 넣어 주세요." && btns(".pn-web-ho-acts .pn-web-btn").join(",") === "완료,못 해요" && !btns(".pn-web-why .pn-web-btn").length,
        "WB8 ★ 고르는 사이 새 부탁이 오면 고르기는 접힌다(옛 부탁은 사람의 답이 아닌 거절로 끝난다)");
      press("완료"); await tick();
      ok(JSON.stringify(got()) === JSON.stringify({ done: true, byHuman: true }) && JSON.stringify(hands.at(-1)) === JSON.stringify([false, { done: true }]), "WB9 [완료] 는 종전 그대로 · 화면에도 간다");
      for (const width of [300, 390]) {
        got = ask(MSG); press("못 해요"); await tick();
        q(".cnh-web-frame").style.width = width + "px"; await tick();
        ok(band().scrollWidth <= band().clientWidth + 1, "WB10 " + width + "px 에서 고르기가 띠 밖으로 넘치지 않는다");
        press("다음에 할게요"); await tick();
        ok(got() && got().reason === "later", "WB10 다음에 할게요 → later");
      }
      const n = hands.length;
      const other = B.ensureTab("box-someone-else", "https://x.example.org");
      B.requestHandoff(other, "남의 부탁"); B.answerHandoff(other, false, { reason: "later" }); await tick();
      ok(hands.slice(n).every((h) => h[1] === null), "WB11 다른 세션 탭의 답은 이 화면에 오지 않는다");
      B.destroyTab(other.key);
      run3.destroy();
      B.destroyTab(sid3, true);
      return results;
    })();
  }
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
(async () => {
  try { document.getElementById("out").textContent = JSON.stringify(await (${check})()); }
  catch (err) { document.getElementById("out").textContent = JSON.stringify({ error: String(err.stack || err) }); }
  document.getElementById("out").textContent += "\\nENDRESULT";
})();
</script>`;
const out = readOut(await dumpDom(chrome, { html, copy, prefix: "connect-browser-" }));
assert.ok(out.text, out.out || "결과 없음");
const results = JSON.parse(out.text);
assert.ok(Array.isArray(results), results.error);
console.log("가져오기 브라우저 탭 " + results.length + "건 통과");
