#!/usr/bin/env node
// #5965 연결 화면 — 실제 브라우저에서 눌러 본다(web/v2/connect-hub.ts). 판정 표는 connect-hub-view.test.mjs, 여기는 «눌렀을 때 무슨 일이 나나».
//
//  같은 화면이 두 자리에 선다 — 처음 설정(앱에 처음 들어온 사람 · 화면 전체 · [라이블리 시작하기] 로 끝낸다)과 평상시([외부 앱 연결] 메뉴).
//  처음 설정에서 틀리면 사람이 갇히거나(끝내기가 안 됨) 끊긴다(다른 화면으로 샘) — 그 자리들을 고정한다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//   U1  처음 설정 모드 — 제목 · [라이블리 시작하기] · AI/코드 저장소 칸이 선다. 데이터베이스 칸은 관리 권한이 없으면 없다. 오른쪽은 환영 + 세 걸음(«연결 도와줘» 문은 없다)
//   U2  ★ 끝내기 — AI 가 연결돼 있고 웹에서 올린 파일이 다 올라갔다 → 확인창 없이 POST /api/ui/me/welcome {name:null,next:'later',upload:'done'} 한 번
//        → 끝냄 표식 · 홈으로 · onDone 한 번 · 이 화면의 «처음» 판정을 끈다
//   U3  끝내기 — 진행을 못 읽었다(GET 500) → 올린 것 없음으로 끝낸다({name:null,next:'later'}) · 끝내기를 막지 않는다
//   U4  ★ 연결된 AI 가 0 — 확인창이 뜨고 그 전에는 보내지 않는다. [AI 계정 연결하기] → 보내지 않고 AI 칸이 열린다. 다시 눌러 [시작] → 그때 보낸다
//   U5  ★ 끝내기 요청이 실패(500) → 그 자리에 남는다 · 끝냄 표식 없음 · 단추가 다시 눌린다 · onDone 안 부름
//   U6  ★ 처음 설정 모드의 링크 — 앱 안 다른 주소는 막는다(주소 그대로) · #/connect/<칸> 은 이 화면 안에서 연다(주소 그대로) · #/connect 는 고른 것을 푼다 · 바깥 주소는 건드리지 않는다
//   U7  평상시 모드 — [라이블리 시작하기] 가 없다 · 칸은 링크(#/connect/<칸>) · 화면 안의 다른 주소 링크를 막지 않는다 · «연결 도와줘» 문이 있다
//   U8  처음 설정 모드의 칸 — 단추다(주소를 바꾸지 않는다). 누르면 그 칸이 골라진다
//   U9  창으로 돌아오면(focus) 칸 상태를 다시 읽는다 · 걷은 뒤(destroy)에는 읽지 않는다
//
//  크롬이 없는 면에서는 건너뛴다(app-gate-modal.test.mjs 와 같은 규약).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};
const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "57-connect-hub.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
if (!existsSync(path.join(ROOT, "web/v2/connect-hub.ts"))) { console.log("FAIL U0 web/v2/connect-hub.ts 가 없다 — 연결 화면이 없다\n\n0 passed, 1 failed"); process.exit(1); }
const bundle = buildSync({
  stdin: { contents: "export { renderConnectHub, HUB_COPY } from './web/v2/connect-hub.ts'; export { state } from './web/core.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "HUB", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const calls = [];
  const srv = { claude: true, progress: null, welcomeGetFail: false, finishFail: false };
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
    calls.push({ p, post, body: post ? String(init.body || "") : "" });
    if (p === "/api/ui/me/ai-accounts") return J({ accounts: [
      { key: "claude", label: "Claude", installed: true, loggedIn: srv.claude },
      { key: "codex", label: "ChatGPT", installed: true, loggedIn: false },
    ] });
    if (p === "/api/ui/org/connect-status") return J({ prereq: { vault_ready: true, callback_url: null }, can_collect: true, gateway_url: null, apps: [] });
    if (p === "/api/ui/repos") return J({ repos: [{ name: "a" }] });
    if (p === "/api/ui/me/welcome" && !post) return srv.welcomeGetFail ? J({ error: "x" }, 500) : J({ done: false, progress: srv.progress });
    if (p === "/api/ui/me/welcome" && post) return srv.finishFail ? J({ error: "서버가 바빠요" }, 500) : J({ ok: true });
    return J({ ok: true });
  };
  const posts = (p) => calls.filter((c) => c.post && c.p === p).map((c) => JSON.parse(c.body));
  const gets = (p) => calls.filter((c) => !c.post && c.p === p).length;
  localStorage.setItem("lively_ui_token", "t");
  const HUB = (new Function(document.getElementById("src").textContent + "\n;return HUB;"))();
  const me = () => { HUB.state.me = { email: "me@example.test", display_name: "김하나", first_run: true, welcome_pending: true, scopes: ["read", "write"], workspace: { kind: "team", hub_url: "https://app.example.test" } }; };
  //  링크를 눌렀을 때 화면이 막았나 — 화면(뿌리)의 처리 뒤에 문서에서 읽고, 실제 이동은 늘 막는다(시험 쪽이 떠나지 않게).
  let lastPrevented = null;
  document.addEventListener("click", (e) => { const a = e.target && e.target.closest && e.target.closest("a[href]"); if (!a) return; lastPrevented = e.defaultPrevented; e.preventDefault(); });
  let cur = null; let host = null;
  const mount = async (mode, pane) => {
    if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } } if (host) host.remove();
    try { localStorage.removeItem("lively_ob_done"); } catch (_) { /* */ }
    me(); location.hash = mode === "onboarding" ? "#/welcome" : "#/connect"; await sleep(10);
    host = document.createElement("div"); document.getElementById("root").append(host);
    const log = { done: 0 };
    cur = HUB.renderConnectHub(host, { mode, pane: pane || null, onDone: () => { log.done++; } });
    for (let i = 0; i < 100 && !host.querySelector(".cnh-tile"); i++) await sleep(20);
    await sleep(60);
    return log;
  };
  const tiles = () => Array.from(host.querySelectorAll(".cnh-tile")).map((x) => ({ key: x.dataset.key, tone: x.dataset.tone, tag: x.tagName, href: x.getAttribute("href"), on: x.getAttribute("aria-current") === "true" }));
  const startBtn = () => Array.from(host.querySelectorAll("button")).find((b) => [HUB.HUB_COPY.start, HUB.HUB_COPY.starting].includes(b.textContent.trim()));
  const confirmBox = () => document.querySelector(".ov-confirm");
  const link = (href, target) => { const a = document.createElement("a"); a.setAttribute("href", href); if (target) a.target = target; a.textContent = "x"; host.querySelector(".cnh-pane").append(a); lastPrevented = null; a.click(); const r = lastPrevented; a.remove(); return r; };
  const done = () => localStorage.getItem("lively_ob_done");

  // U1
  let log = await mount("onboarding");
  R.u1 = { mode: host.querySelector(".cnh").dataset.mode, title: (host.querySelector("h1,.cnh-title") || {}).textContent, start: !!startBtn(), tiles: tiles(),
    intro: (host.querySelector(".cnh-intro") || {}).innerText || "", paneButtons: host.querySelectorAll(".cnh-pane button, .cnh-pane a").length, wantTitle: HUB.HUB_COPY.titleOnb };

  // U8 — 칸은 단추, 누르면 골라진다
  host.querySelector('.cnh-tile[data-key="data:git"]').click(); await sleep(60);
  R.u8 = { hash: location.hash, on: tiles().filter((x) => x.on).map((x) => x.key) };

  // U6 — 링크
  R.u6 = { elsewhere: link("#/s/abc"), hashAfterElsewhere: location.hash };
  R.u6.clear = link("#/connect"); await sleep(40); R.u6.onAfterClear = tiles().filter((x) => x.on).map((x) => x.key); R.u6.hashAfterClear = location.hash;
  R.u6.open = link("#/connect/_git"); await sleep(60); R.u6.onAfterOpen = tiles().filter((x) => x.on).map((x) => x.key); R.u6.hashAfterOpen = location.hash;
  R.u6.outside = link("https://example.test/oauth", "_blank");

  // U9 — 창으로 돌아오면 다시 읽는다
  const a9 = gets("/api/ui/me/ai-accounts");
  window.dispatchEvent(new Event("focus")); await sleep(120);
  R.u9 = { reread: gets("/api/ui/me/ai-accounts") - a9 };

  // U2 — 끝내기(AI 연결됨 · 올린 파일 다 올라감)
  srv.progress = { at: "x", scene: "name", state: { scene: "name", uploaded: 2, uploadDone: true, gate: { step: "handoff", slide: 0 } } };
  log = await mount("onboarding");
  let n = posts("/api/ui/me/welcome").length;
  startBtn().click(); await sleep(30);
  R.u2 = { confirm: !!confirmBox() };
  await sleep(200);
  R.u2.end = { sent: posts("/api/ui/me/welcome").slice(n), done: done(), hash: location.hash, onDone: log.done, firstRun: HUB.state.me.first_run, pending: HUB.state.me.welcome_pending };

  // U3 — 진행을 못 읽어도 끝낸다
  srv.welcomeGetFail = true;
  log = await mount("onboarding");
  n = posts("/api/ui/me/welcome").length;
  startBtn().click(); await sleep(220);
  R.u3 = { sent: posts("/api/ui/me/welcome").slice(n), done: done(), hash: location.hash, onDone: log.done };
  srv.welcomeGetFail = false; srv.progress = null;

  // U4 — 연결된 AI 가 없다
  srv.claude = false;
  log = await mount("onboarding");
  n = posts("/api/ui/me/welcome").length;
  startBtn().click(); await sleep(120);
  R.u4 = { confirm: !!confirmBox(), sentBefore: posts("/api/ui/me/welcome").length - n };
  { const c = document.querySelector(".ov-confirm-acts .btn-ghost"); if (c) c.click(); }
  await sleep(200);
  R.u4.cancel = { sent: posts("/api/ui/me/welcome").length - n, confirmGone: !confirmBox(), hash: location.hash, done: done(), aiOn: tiles().filter((x) => x.on).map((x) => x.key), aiList: !!host.querySelector("#cnhAiList"), startBack: !!startBtn() && !startBtn().disabled };
  startBtn().click(); await sleep(120);
  { const ok = Array.from(document.querySelectorAll(".ov-confirm-acts button")).find((b) => !b.classList.contains("btn-ghost")); if (ok) ok.click(); }
  await sleep(220);
  R.u4.go = { sent: posts("/api/ui/me/welcome").slice(n), done: done(), hash: location.hash, onDone: log.done };
  srv.claude = true;

  // U5 — 끝내기 실패
  srv.finishFail = true;
  log = await mount("onboarding");
  n = posts("/api/ui/me/welcome").length;
  startBtn().click(); await sleep(260);
  R.u5 = { tried: posts("/api/ui/me/welcome").length - n, done: done(), hash: location.hash, onDone: log.done, hub: !!host.querySelector(".cnh"), btn: startBtn() ? { disabled: startBtn().disabled, text: startBtn().textContent.trim() } : null,
    firstRun: HUB.state.me.first_run, wantText: HUB.HUB_COPY.start };
  srv.finishFail = false;

  // U7 — 평상시
  log = await mount("normal");
  R.u7 = { mode: host.querySelector(".cnh").dataset.mode, start: !!startBtn(), tiles: tiles(), elsewhere: link("#/s/abc"), paneButtons: host.querySelectorAll(".cnh-pane button, .cnh-pane a").length };

  // U9 — 걷은 뒤에는 읽지 않는다
  const alive0 = cur.alive(); cur.destroy(); const b9 = gets("/api/ui/me/ai-accounts");
  window.dispatchEvent(new Event("focus")); await sleep(120);
  R.u9.after = { alive0, alive: cur.alive(), reread: gets("/api/ui/me/ai-accounts") - b9 };
  cur = null;

  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "connect-hub-", virtualTimeBudget: 60000, timeoutMs: 120000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);
const key = (xs, k) => xs.find((x) => x.key === k);

t("U1 처음 설정 모드 — 제목 · [라이블리 시작하기] · AI 와 코드 저장소 칸이 서고, 오른쪽은 환영과 세 걸음이다", () => {
  assert.equal(R.u1.mode, "onboarding"); assert.equal(R.u1.title, R.u1.wantTitle); assert.equal(R.u1.start, true, "★ 끝낼 단추가 없다 — 사람이 갇힌다");
  assert.equal(key(R.u1.tiles, "ai:claude").tone, "on"); assert.equal(key(R.u1.tiles, "ai:codex").tone, "off");
  assert.equal(key(R.u1.tiles, "data:git").tone, "on");
  assert.equal(key(R.u1.tiles, "data:db"), undefined, "관리 권한이 없는데 데이터베이스 칸이 선다");
  assert.match(R.u1.intro, /김하나님, 환영합니다/);
  assert.equal(R.u1.paneButtons, 0, "처음 설정의 첫 화면에 다른 곳으로 데려가는 문이 있다");
});
t("U2 ★ 끝내기 — 확인창 없이 한 번 보낸다(올린 파일이 다 올라갔다는 것까지). 끝냄 표식을 남기고 홈으로 간다", () => {
  assert.equal(R.u2.confirm, false, "AI 가 연결돼 있는데 확인을 묻는다");
  assert.deepEqual(R.u2.end.sent, [{ name: null, next: "later", upload: "done" }]);
  assert.equal(R.u2.end.done, "1"); assert.equal(R.u2.end.hash, "#/"); assert.equal(R.u2.end.onDone, 1);
  assert.equal(R.u2.end.firstRun, false, "★ 끝냈는데 이 화면이 아직 «처음» 으로 안다 — 홈이 다시 처음 설정으로 보낸다");
  assert.equal(R.u2.end.pending, false);
});
t("U3 진행을 못 읽어도 끝낸다 — 올린 것 없음으로 보낸다", () => {
  assert.deepEqual(R.u3.sent, [{ name: null, next: "later" }]);
  assert.equal(R.u3.done, "1"); assert.equal(R.u3.hash, "#/"); assert.equal(R.u3.onDone, 1);
});
t("U4 ★ 연결된 AI 가 없으면 한 번 묻는다 — [AI 계정 연결하기] 는 보내지 않고 AI 칸을 연다. [시작] 을 고르면 그때 보낸다", () => {
  assert.equal(R.u4.confirm, true, "★ 묻지 않고 끝낸다 — 파일 정리가 시작되지 않는다는 걸 모르고 지나간다");
  assert.equal(R.u4.sentBefore, 0, "★ 답하기 전에 보냈다");
  assert.deepEqual({ sent: R.u4.cancel.sent, hash: R.u4.cancel.hash, done: R.u4.cancel.done }, { sent: 0, hash: "#/welcome", done: null });
  assert.equal(R.u4.cancel.confirmGone, true);
  assert.deepEqual(R.u4.cancel.aiOn, ["ai:claude", "ai:codex"], "AI 칸이 열리지 않았다");
  assert.equal(R.u4.cancel.aiList, true); assert.equal(R.u4.cancel.startBack, true, "단추가 죽어 있다 — 다시 못 누른다");
  assert.deepEqual(R.u4.go.sent, [{ name: null, next: "later" }]);
  assert.equal(R.u4.go.done, "1"); assert.equal(R.u4.go.hash, "#/"); assert.equal(R.u4.go.onDone, 1);
});
t("U5 ★ 끝내기 요청이 실패하면 그 자리에 남는다 — 끝냄 표식을 남기지 않고, 단추가 다시 눌린다", () => {
  assert.equal(R.u5.tried, 1);
  assert.equal(R.u5.hash, "#/welcome", "★ 실패했는데 홈으로 갔다 — 서버는 아직 «처음» 이라 다시 돌아온다");
  assert.equal(R.u5.done, null, "★ 실패했는데 끝냈다고 적었다"); assert.equal(R.u5.onDone, 0); assert.equal(R.u5.hub, true);
  assert.deepEqual(R.u5.btn, { disabled: false, text: R.u5.wantText }, "★ 단추가 죽어 있다 — 사람이 갇힌다");
  assert.equal(R.u5.firstRun, true);
});
t("U6 ★ 처음 설정 모드의 링크 — 앱 안 다른 주소는 막고, 연결 주소는 이 화면 안에서 열고, 바깥 주소는 건드리지 않는다", () => {
  assert.equal(R.u6.elsewhere, true, "★ 다른 화면으로 가는 링크를 막지 않는다 — 처음 설정이 끊긴다"); assert.equal(R.u6.hashAfterElsewhere, "#/welcome");
  assert.equal(R.u6.clear, true); assert.deepEqual(R.u6.onAfterClear, []); assert.equal(R.u6.hashAfterClear, "#/welcome");
  assert.equal(R.u6.open, true); assert.deepEqual(R.u6.onAfterOpen, ["data:git"]); assert.equal(R.u6.hashAfterOpen, "#/welcome", "주소가 바뀌었다 — 셸이 처음 설정을 걷는다");
  assert.equal(R.u6.outside, false, "바깥 주소(동의 화면)를 막는다 — 연결을 못 한다");
});
t("U7 평상시 모드 — 끝낼 단추가 없고, 칸은 주소를 가진 링크다. 화면 안의 다른 주소 링크를 막지 않는다", () => {
  assert.equal(R.u7.mode, "normal"); assert.equal(R.u7.start, false, "평상시 화면에 [라이블리 시작하기] 가 있다");
  assert.equal(key(R.u7.tiles, "ai:claude").tag, "A"); assert.equal(key(R.u7.tiles, "ai:claude").href, "#/connect/_ai");
  assert.equal(key(R.u7.tiles, "data:git").href, "#/connect/_git");
  assert.equal(R.u7.elsewhere, false, "★ 평상시에 다른 화면으로 가는 링크를 막는다");
  assert.ok(R.u7.paneButtons >= 1, "«연결 도와줘» 문이 없다");
});
t("U8 처음 설정 모드의 칸은 단추다 — 누르면 골라지고 주소는 그대로", () => {
  assert.equal(key(R.u1.tiles, "data:git").tag, "BUTTON"); assert.equal(key(R.u1.tiles, "data:git").href, null);
  assert.deepEqual(R.u8, { hash: "#/welcome", on: ["data:git"] });
});
t("U9 창으로 돌아오면 칸 상태를 다시 읽는다 — 걷은 뒤에는 읽지 않는다", () => {
  assert.ok(R.u9.reread >= 1, "바깥에서 연결하고 돌아와도 칸이 그대로다");
  assert.deepEqual(R.u9.after, { alive0: true, alive: false, reread: 0 });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
