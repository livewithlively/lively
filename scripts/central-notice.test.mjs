#!/usr/bin/env node
// #6543 «이 세션은 중앙 컴퓨터에서 열려요» 안내 창(web/v2/central-notice.ts)과, 그 창의 [앱 받기] 가 여는 앱 문(web/v2/app-gate.ts entry=notice).
//  헤드리스 크롬에서 돌린다. 판정(띄우나 · 막대 · 기기)은 central-notice-rules.test.mjs 가 표로 본다 — 여기는 창과 문의 **부작용**을 잰다:
//  무엇을 돌려주나 · 언제 «다시 보지 않기» 가 남나 · 받기가 몇 번 · 어느 길로 시작됐나 · 서버로 무엇이 나갔나(나가지 않았나).
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//   N1 창 — 제목 · 첫 문단(원준님 확정 문장 그대로) · 카드 둘 · 남은 크레딧 «17 / 20» · [Mac용 앱 받기] 에 초점 /
//      ★ «다시 보지 않기» 를 고르고 Esc → null · 남기지 않는다 · 받기 0 · 초점은 부른 자리로
//   N2 바깥 누르기 → null
//   N3 ★ «다시 보지 않기» + [중앙 컴퓨터로 시작] → central · 한 번 남긴다 · 받기 0
//   N4 ★ [앱 받기] → 누른 그 클릭 안에서(동기) 받기 1회 · app · 고르지 않았으면 남기지 않는다
//   N5 받을 수 없는 기기(단추 말 없음) · 막대 없음 → [앱 받기] 단추 · 막대가 없다 · 초점은 [중앙 컴퓨터로 시작]
//   G1 ★ 안내 창에서 연 문(맥 · 중계) — 연 순간 중계 받기 1회 · 받는 중 · [다음] 으로 설치 안내에 가도 처음 설정 자리 저장 0건 ·
//      «브라우저로 돌아가기»(받는 중 · 설치 안내 둘 다 · 첫 초점은 받지 않는다 — Enter 한 번에 닫히지 않게) → 문이 닫히고 잠금이 풀린다(web)
//   G2 ★ 안내 창에서 연 문(윈도우) — 연 순간 받기 1회 · 곧장 설치 안내 · [라이블리 열기] 뒤에도 문 상태 묻기 0건 · [다시 받기] 뒤에도 자리 저장 0건
//   G3 ★ 앱을 이미 연 사람(done) — 시간이 흘러도 «앱에서 열렸습니다» 로 바뀌지 않고 탭을 닫지 않는다 · 문 상태 묻기 0건
//   G4 부팅의 문(entry 없음)은 종전 그대로 — 연 순간 받기 0 · 받기 장면 · «브라우저로 돌아가기» 없음
//   G5 문 상태가 없다(못 읽음 · 셀프호스트) — 문을 열지 않는다(null)
//   C6 ★ 보내기 직전(centralNoticeGate) · 문 상태 못 읽음 + [앱 받기] → false · 문 없음 · 받기 1회
//   C1 ★ 내 컴퓨터 없음 → 창 → [중앙 컴퓨터로 시작] → true(보낸다)
//   C2 내 컴퓨터 있음 → 창 없이 true      C3 «다시 보지 않기» 가 남아 있다 → 창 없이 true
//   C4 ★ [앱 받기] → false(보내지 않는다) · 안내 창에서 연 문(받는 중) · 중계 받기 프레임 1회
//   C5 사용량의 이번 주 컴퓨팅(쓴 5 / 한도 20) → 막대 «15 / 20»
//  크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";
const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "05-admin.css", "56-app-gate.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "export { askCentralNotice, centralNoticeGate, CN_COPY } from './web/v2/central-notice.ts'; export { startAppGate, openAppGateFromNotice, AG_COPY } from './web/v2/app-gate.ts'; export { state } from './web/core.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "CN", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const WS = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "지수네 가게" };
  const LAUNCH = "https://app.example.test/app/open?ws=" + WS.id;
  const DL = { base: "https://app.example.test/dl/desktop", progress: "https://app.example.test/dl/progress" };
  const MAC = ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36", "MacIntel"];
  const WIN = ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36", "Win32"];
  let OS = MAC;
  Object.defineProperty(navigator, "userAgent", { get: () => OS[0] });
  Object.defineProperty(navigator, "platform", { get: () => OS[1] });
  Object.defineProperty(navigator, "maxTouchPoints", { get: () => 0 });
  const calls = [];
  const srv = { gate: { state: "pending", open_url: null, launch_url: LAUNCH, download: DL, workspace: WS, can_invite: false }, gateFail: false,
    usage: { available: true, status: "ok", rows: [], plan: { label: "무료", enforced: true, compute: { used: 5, limit: 20, over: false, warn: false }, storage: { used: 0, limit: 1, over: false, warn: false } } } };
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
    calls.push({ p, post });
    if (p === "/dl/progress") return J({ ok: true, state: "sending", sent: 1000, total: 10000 });
    if (p === "/api/ui/me/app-gate") return srv.gateFail ? J({ error: "x" }, 502) : J(srv.gate);
    if (p === "/api/ui/me/usage") return J(srv.usage);
    return J({ ok: true });
  };
  const posts = (p) => calls.filter((c) => c.post && c.p === p).length;
  const gets = (p) => calls.filter((c) => !c.post && c.p === p).length;
  localStorage.setItem("lively_ui_token", "t");
  //  받기 — 새 창 · 링크 누르기 둘 다 «받기가 열렸다» 로 센다(실제로 받지는 않는다). 중계 받기는 숨긴 프레임의 주소로 본다.
  let opened = 0;
  window.open = () => { opened++; return null; };
  let closeCalls = 0;
  window.close = () => { closeCalls++; };
  HTMLAnchorElement.prototype.click = function () { opened++; };
  const frameSrc = () => { const f = document.getElementById("lively-dl-frame"); return f ? f.getAttribute("src") || "" : ""; };
  const CN = (new Function(document.getElementById("src").textContent + "\n;return CN;"))();
  CN.state.me = { userId: "u1", email: "me@example.test", workspace: { kind: "team", hub_url: "https://app.example.test" } };
  const root = document.createElement("div"); root.id = "v2-root"; document.body.appendChild(root);
  const waitFor = async (fn, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(25); } return null; };
  const step = () => { const c = document.querySelector(".apg-card"); return c ? c.dataset.step : null; };
  const backLink = () => Array.from(document.querySelectorAll(".apg-card .apg-a")).find((a) => a.textContent === CN.AG_COPY.noticeBack) || null;
  const clearGate = () => { document.querySelectorAll(".apg-back").forEach((n) => n.remove()); root.removeAttribute("inert"); root.classList.remove("apg-locked"); };

  //  ── N — 창 ──
  const opener = document.createElement("input"); document.body.appendChild(opener);
  const ask = (v) => { const log = { get: 0, skip: 0 }; opener.focus();
    const p = CN.askCentralNotice(Object.assign({ onGetApp: () => { log.get++; }, onSkip: () => { log.skip++; } }, v));
    return { p, log }; };
  { const { p, log } = ask({ getLabel: "Mac용 앱 받기", meter: { left: 17, limit: 20, pct: 85 } });
    const box = document.querySelector(".cn-box");
    const app = box && box.querySelector('[data-act="app"]');
    R.n1 = { title: box && box.querySelector("#cnTitle").textContent, lead: box && box.querySelector(".cn-lead").textContent, cards: box ? box.querySelectorAll(".cn-card").length : 0,
      meter: box && box.querySelector(".cn-meter") ? box.querySelector(".cn-meter").textContent : null, app: app ? app.textContent : null, focusApp: document.activeElement === app };
    box.querySelector('[data-act="skip"]').checked = true;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    R.n1.result = await p; R.n1.log = log; R.n1.focusBack = document.activeElement === opener;
    await sleep(500); R.n1.gone = !document.querySelector(".cn-box"); }
  { const { p, log } = ask({ getLabel: "Mac용 앱 받기", meter: null });
    const back = document.querySelector(".cn-box").parentElement; back.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    R.n2 = { result: await p, log }; await sleep(500); }
  { const { p, log } = ask({ getLabel: "Mac용 앱 받기", meter: null });
    document.querySelector('.cn-box [data-act="skip"]').checked = true;
    document.querySelector('.cn-box [data-act="central"]').click();
    R.n3 = { result: await p, log }; await sleep(500); }
  { const { p, log } = ask({ getLabel: "Mac용 앱 받기", meter: null });
    document.querySelector('.cn-box [data-act="app"]').click();
    const syncGet = log.get;   // 클릭이 끝난 바로 그 자리(아직 기다리지 않았다)
    R.n4 = { syncGet, result: await p, log }; await sleep(500); }
  { const { p, log } = ask({ getLabel: null, meter: null });
    const box = document.querySelector(".cn-box"); const central = box.querySelector('[data-act="central"]');
    R.n5 = { app: !!box.querySelector('[data-act="app"]'), meter: !!box.querySelector(".cn-meter"), desc: box.querySelector('[data-card="mine"] .cn-desc').textContent, focusCentral: document.activeElement === central };
    central.click(); R.n5.result = await p; await sleep(500); }

  //  ── G — 안내 창에서 연 앱 문 ──
  const gate = (o) => Object.assign({ state: "pending", open_url: null, launch_url: LAUNCH, download: DL, workspace: WS, can_invite: false }, o || {});
  const startGate = (o, entry) => {
    const log = { lock: [], go: [], unlock: [], dl: 0, relay: [] };
    const g = CN.startAppGate(Object.assign({
      gate: gate(o), plan: { mode: "web-lock", step: "get" }, shell: { lock: (on) => log.lock.push(on) },
      go: (u) => log.go.push(u), download: () => { log.dl++; }, relay: (u) => log.relay.push(u),
      progressEveryMs: 40, helperReadyMs: 300, doneAdvanceMs: 300000, launchWaitMs: 300,
      onUnlock: (why) => log.unlock.push(why),
    }, entry ? { entry } : {}));
    return { g, log };
  };
  try { sessionStorage.clear(); } catch (_) { /* */ }
  { OS = MAC; calls.length = 0;
    const { g, log } = startGate({}, "notice");
    R.g1 = { relayNow: log.relay.length, relayUrl: log.relay[0] || "", dl: log.dl, step: step(), back: !!backLink(), focusBack: !!backLink() && document.activeElement === backLink() };
    await sleep(300);
    //  [다음] — 걸음을 옮기는 자리(부팅의 문은 여기서 자리를 서버에 남긴다).
    const next = document.querySelector('.apg-card [data-act="next"]'); if (next) next.click();
    R.g1.afterNext = step(); R.g1.backInstall = !!backLink(); R.g1.focusBackInstall = !!backLink() && document.activeElement === backLink();
    await sleep(300);
    R.g1.saves = posts("/api/ui/me/welcome/progress");
    if (backLink()) backLink().click();
    R.g1.unlock = log.unlock; R.g1.gone = !document.querySelector(".apg-back"); R.g1.lock = log.lock;
    try { g && g.destroy(); } catch (_) { /* */ } clearGate(); }
  try { sessionStorage.clear(); } catch (_) { /* */ }
  { OS = WIN; calls.length = 0;
    const { g, log } = startGate({}, "notice");
    R.g2 = { dl: log.dl, relay: log.relay.length, step: step(), back: !!backLink() };
    const open = document.querySelector('.apg-card [data-act="open"]'); if (open) open.click();
    await sleep(2500);
    R.g2.go = log.go; R.g2.gateGets = gets("/api/ui/me/app-gate");
    //  [다시 받기] — 받기를 한 번 더 시작하고 걸음을 다시 놓는 자리.
    const again = document.querySelector('.apg-card [data-act="again"]'); if (again) again.click();
    await sleep(300);
    R.g2.dlAfterAgain = log.dl; R.g2.saves = posts("/api/ui/me/welcome/progress");
    try { g && g.destroy(); } catch (_) { /* */ } clearGate(); }
  try { sessionStorage.clear(); } catch (_) { /* */ }
  { OS = MAC; calls.length = 0; srv.gate = gate({ state: "done" });
    const { g } = startGate({ state: "done" }, "notice");
    await sleep(9500);
    R.g3 = { step: step(), closeCalls, gateGets: gets("/api/ui/me/app-gate") };
    try { g && g.destroy(); } catch (_) { /* */ } clearGate(); srv.gate = gate(); }
  try { sessionStorage.clear(); } catch (_) { /* */ }
  { OS = MAC; calls.length = 0;
    const { g, log } = startGate({}, null);
    R.g4 = { relay: log.relay.length, dl: log.dl, step: step(), back: !!backLink() };
    try { g && g.destroy(); } catch (_) { /* */ } clearGate(); }
  { const g = CN.openAppGateFromNotice({ state: null, open_url: null, launch_url: null, download: null, workspace: null, can_invite: false });
    R.g5 = { ret: g, backs: document.querySelectorAll(".apg-back").length }; clearGate(); }

  //  ── C — 보내기 직전(centralNoticeGate) ──
  //   C6 를 먼저 — 문 상태는 한 번 읽으면(대기 · 마침) 화면이 붙들어 다시 묻지 않는다. 못 읽은 답은 붙들지 않는다.
  try { sessionStorage.clear(); localStorage.removeItem("lively-central-notice-skip:u1"); } catch (_) { /* */ }
  { OS = MAC; srv.gateFail = true; opened = 0;
    const p = CN.centralNoticeGate("", []);
    const box = await waitFor(() => document.querySelector(".cn-box"));
    if (box) box.querySelector('[data-act="app"]').click();
    R.c6 = { shown: !!box, ret: await p, backs: document.querySelectorAll(".apg-back").length, opened, frame: frameSrc() };
    await sleep(500); clearGate(); srv.gateFail = false; }
  { const p = CN.centralNoticeGate("", []);
    const box = await waitFor(() => document.querySelector(".cn-box"));
    R.c5 = { meter: box && box.querySelector(".cn-meter") ? box.querySelector(".cn-meter b").textContent : null };
    if (box) box.querySelector('[data-act="central"]').click();
    R.c1 = { shown: !!box, ret: await p }; await sleep(500); }
  { const before = document.querySelectorAll(".cn-box").length;
    //  띄우면 안 되는 자리 — 창이 떠 버리면 아무도 누르지 않아 끝나지 않는다. 한도를 두고, 떴으면 닫는다.
    const ret = await Promise.race([CN.centralNoticeGate("", [{ id: "pc-1", mine: true, online: false }]), sleep(4000).then(() => "timeout")]);
    R.c2 = { ret, shown: document.querySelectorAll(".cn-box").length - before };
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await sleep(500); }
  { localStorage.setItem("lively-central-notice-skip:u1", "1");
    const ret = await Promise.race([CN.centralNoticeGate("", []), sleep(4000).then(() => "timeout")]);
    R.c3 = { ret, shown: document.querySelectorAll(".cn-box").length }; localStorage.removeItem("lively-central-notice-skip:u1");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await sleep(500); }
  try { sessionStorage.clear(); } catch (_) { /* */ }
  { OS = MAC; const f = document.getElementById("lively-dl-frame"); if (f) f.remove();
    const p = CN.centralNoticeGate("", []);
    const box = await waitFor(() => document.querySelector(".cn-box"));
    if (box) box.querySelector('[data-act="app"]').click();
    R.c4 = { shown: !!box, ret: await p, step: step(), back: !!backLink(), frame: frameSrc(), locked: root.hasAttribute("inert") };
    clearGate(); }

  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "central-notice-", virtualTimeBudget: 90000, timeoutMs: 120000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);

const LEAD = "라이블리로 AI를 사용하려면 컴퓨터가 한 대 필요해요. 아직 이 컴퓨터에 라이블리 앱이 없어서, 라이블리의 중앙 컴퓨터에서 작업합니다. 앱을 깔면 개인 컴퓨터에서 작업할 수 있어요.";
t("N1 창 — 제목 · 첫 문단(확정 문장 그대로) · 카드 둘 · 남은 크레딧 · [Mac용 앱 받기] 초점 / «다시 보지 않기» + Esc → null · 남기지 않는다 · 초점은 부른 자리로", () => {
  assert.equal(R.n1.title, "이 세션은 중앙 컴퓨터에서 열려요");
  assert.equal(R.n1.lead, LEAD);
  assert.equal(R.n1.cards, 2);
  assert.ok(R.n1.meter && R.n1.meter.includes("17 / 20"), `막대: ${R.n1.meter}`);
  assert.equal(R.n1.app, "Mac용 앱 받기"); assert.equal(R.n1.focusApp, true);
  assert.equal(R.n1.result, null);
  assert.deepEqual(R.n1.log, { get: 0, skip: 0 }, "★ Esc 로 닫았는데 «다시 보지 않기» 를 남겼다");
  assert.equal(R.n1.focusBack, true); assert.equal(R.n1.gone, true);
});
t("N2 바깥 누르기 → null", () => { assert.equal(R.n2.result, null); assert.deepEqual(R.n2.log, { get: 0, skip: 0 }); });
t("N3 ★ «다시 보지 않기» + [중앙 컴퓨터로 시작] → central · 한 번 남긴다", () => { assert.equal(R.n3.result, "central"); assert.deepEqual(R.n3.log, { get: 0, skip: 1 }); });
t("N4 ★ [앱 받기] → 그 클릭 안에서 받기 1회 · app · 고르지 않았으면 남기지 않는다", () => {
  assert.equal(R.n4.syncGet, 1, "★ 받기를 클릭 뒤로 미뤘다 — 제스처가 풀리면 받기가 막힌다");
  assert.equal(R.n4.result, "app"); assert.deepEqual(R.n4.log, { get: 1, skip: 0 });
});
t("N5 받을 수 없는 기기 · 막대 없음 → 단추 · 막대 없음 · 초점은 [중앙 컴퓨터로 시작]", () => {
  assert.equal(R.n5.app, false); assert.equal(R.n5.meter, false);
  assert.equal(R.n5.desc, "컴퓨터에 앱을 깔면 그 컴퓨터가 일해요"); assert.equal(R.n5.focusCentral, true); assert.equal(R.n5.result, "central");
});
t("G1 ★ 안내 창에서 연 문(맥) — 연 순간 중계 1회 · 받는 중 · 자리 저장 0 · «브라우저로 돌아가기» → 닫히고 풀린다", () => {
  assert.equal(R.g1.relayNow, 1, "연 순간 받기를 시작하지 않았다"); assert.ok(R.g1.relayUrl.startsWith("https://app.example.test/dl/desktop/mac?pid="), R.g1.relayUrl);
  assert.equal(R.g1.dl, 0); assert.equal(R.g1.step, "recv");
  assert.equal(R.g1.afterNext, "install", "배선: [다음] 이 눌리지 않았다"); assert.equal(R.g1.backInstall, true);
  assert.equal(R.g1.saves, 0, "★ 온보딩을 지난 사람의 처음 설정 자리를 덮었다");
  assert.equal(R.g1.back, true);
  assert.equal(R.g1.focusBack, false, "★ 첫 초점이 «브라우저로 돌아가기» 에 섰다 — Enter 한 번에 가이드가 닫힌다");
  assert.equal(R.g1.focusBackInstall, false, "★ 설치 안내의 첫 초점이 «브라우저로 돌아가기» 에 섰다");
  assert.deepEqual(R.g1.unlock, ["web"]); assert.equal(R.g1.gone, true); assert.deepEqual(R.g1.lock, [true, false]);
});
t("G2 ★ 안내 창에서 연 문(윈도우) — 받기 1회 · 곧장 설치 안내 · [라이블리 열기] 뒤에도 문 상태 묻기 0 · 자리 저장 0", () => {
  assert.equal(R.g2.dl, 1); assert.equal(R.g2.relay, 0); assert.equal(R.g2.step, "install"); assert.equal(R.g2.back, true);
  assert.deepEqual(R.g2.go, ["https://app.example.test/app/open?ws=0f8fad5b-d9cb-469f-a165-70867728950e"], "배선: [라이블리 열기] 가 눌리지 않았다");
  assert.equal(R.g2.gateGets, 0, "★ 문 상태를 다시 물었다 — 앱을 연 사람이면 탭이 닫힌다");
  assert.equal(R.g2.dlAfterAgain, 2, "배선: [다시 받기] 가 눌리지 않았다"); assert.equal(R.g2.saves, 0, "★ 처음 설정 자리를 서버에 남겼다");
});
t("G3 ★ 앱을 이미 연 사람(done) — «앱에서 열렸습니다» 로 바뀌지 않고 탭을 닫지 않는다", () => {
  assert.notEqual(R.g3.step, "opened"); assert.equal(R.g3.closeCalls, 0); assert.equal(R.g3.gateGets, 0);
});
t("G4 부팅의 문은 종전 그대로 — 받기 0 · 받기 장면 · «브라우저로 돌아가기» 없음", () => {
  assert.deepEqual(R.g4, { relay: 0, dl: 0, step: "get", back: false });
});
t("G5 문 상태가 없다 — 문을 열지 않는다", () => { assert.equal(R.g5.ret, null); assert.equal(R.g5.backs, 0); });
t("C6 ★ 문 상태 못 읽음 + [앱 받기] → false · 문 없음 · 받기 1회", () => {
  assert.equal(R.c6.shown, true); assert.equal(R.c6.ret, false); assert.equal(R.c6.backs, 0);
  assert.equal(R.c6.opened, 1, "받기를 시작하지 않았다"); assert.equal(R.c6.frame, "");
});
t("C1 ★ 내 컴퓨터 없음 → 창 → [중앙 컴퓨터로 시작] → true", () => { assert.deepEqual(R.c1, { shown: true, ret: true }); });
t("C2 내 컴퓨터 있음 → 창 없이 true", () => { assert.deepEqual(R.c2, { ret: true, shown: 0 }); });
t("C3 «다시 보지 않기» 남음 → 창 없이 true", () => { assert.deepEqual(R.c3, { ret: true, shown: 0 }); });
t("C4 ★ [앱 받기] → false · 안내 창에서 연 문(받는 중) · 중계 프레임 1회 · 셸 잠금", () => {
  assert.equal(R.c4.shown, true); assert.equal(R.c4.ret, false); assert.equal(R.c4.step, "recv"); assert.equal(R.c4.back, true);
  assert.ok(R.c4.frame.startsWith("https://app.example.test/dl/desktop/mac?pid="), R.c4.frame); assert.equal(R.c4.locked, true);
});
t("C5 사용량(쓴 5 / 한도 20) → 막대 «15 / 20»", () => { assert.equal(R.c5.meter, "15 / 20"); });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
