#!/usr/bin/env node
// #5965 앱 문 — 워크스페이스 홈 위의 모달(web/v2/app-gate.ts)이 실제로 하는 일. 헤드리스 크롬에서 돌린다.
//
//  판정(무엇을 띄울까)은 app-gate-rules.test.mjs 가 표로 본다. 여기는 그 판정대로 세운 모달의 **부작용**을 잰다 —
//  뒤 화면을 잠갔나 · 어떤 요청이 나갔나 · 받기 주소가 열렸나 · 어디로 보냈나. 문구는 단언하지 않는다(장면은 data-step 으로 본다).
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//   M1  브라우저 잠금 — 뒤 화면 잠금을 건다 · 모달이 선다 · Esc 와 바깥 누르기로 닫히지 않는다 · 진행 줄 4걸음
//   M2  초대 [건너뛰기] → 앱 받기 · 그 자리를 서버에 남긴다(gate.step=get)
//   M3  초대 보내기 — 모양이 아닌 주소가 섞이면 한 건도 보내지 않는다 / 고치면 주소마다 초대 요청 1회(워크스페이스 id · 구성원 역할)
//   M3b 개인 워크스페이스의 첫 초대 — 확인창이 뜨고, 그만두면 보내지 않는다
//   M4  [앱 받기] 를 눌러야 설치 안내로 간다 — 누르면 받기 주소가 한 번 열린다. 설치 안내는 «이제 할 일» 3줄 · 단추 2개([다시 받기] · [온보딩 이어서 하기])
//       ★ 한 겹: 소개 카드(share-guide)가 없고, 줄마다 테두리 · 그림자 · 바탕이 없다(모달 안의 모달) · 둘째 줄이 워크스페이스 이름을 말한다
//   M5  [온보딩 이어서 하기] → 자리 저장(handoff · 장면 name) · «앱에서 열기» 주소로 보낸다 · 안내 카드 확인 표식은 남기지 않는다
//   M6  [다시 받기] → 받기 주소를 한 번 더 연다 · 장면은 그대로 · 자리를 다시 남기지 않는다
//   M7  앱 환영 모달 — 진행 줄이 없다 · «이어서 정할 것» 3줄 · 단추 1개 → 걷힌다 · 잠금을 푼다 · 다음 걸음 콜백 1회 · 주소는 옮기지 않는다
//   M8  문이 닫힌 걸 보면(다시 물어) 스스로 풀린다 — 아직 대기면 그대로
//   M9  초대할 수 없는 사람 — 진행 줄 3걸음(초대 없음)
//   M10 처음 설정을 더 나아간 사람의 자리 위에 얹는다(덮어쓰지 않는다)
//   P1  계정 체계가 없는 워크스페이스 — 문 상태를 묻지 않는다 → 없음
//   P2  브라우저 · 대기 · 관리자 → 잠금 · 초대
//   P3  문 상태 조회 실패 → 없음(잠그지 않는다)
//   P4  앱 · 처음 · 웹에서 설치 안내까지 옴(옛 장 번호 2) → 환영 모달
//   P5  앱 · 처음 아님 → 없음(진행 · 프로필을 더 묻지 않는다)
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
const CSS = ["01-base.css", "03-components.css", "54-share-guide.css", "56-app-gate.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "export { startAppGate, planAppGate } from './web/v2/app-gate.ts'; export { state } from './web/core.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "AG", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const WS = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "디자인팀" };
  const OPEN = "https://app.example.test/get-app?ws=" + WS.id;
  //  서버는 가짜 — 나간 요청을 적어 두고, 답은 행마다 갈아 끼운다.
  const calls = [];
  const srv = { gate: { state: "pending", open_url: OPEN, workspace: WS, can_invite: true }, gateFail: false, progress: null, liv: {}, kind: "team" };
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
    calls.push({ p, post, body: post ? String(init.body || "") : "" });
    if (p === "/api/ui/me/app-gate") return srv.gateFail ? J({ error: "x" }, 502) : J(srv.gate);
    if (p === "/api/ui/me/welcome") return J({ progress: srv.progress });
    if (p === "/api/ui/me/liv-profile" && !post) return J(srv.liv);
    if (p === "/api/ui/me/workspaces/people") return J({ kind_effective: srv.kind });
    if (p === "/api/ui/me/workspaces/invite") return J({ invite: { delivery: "email" } });
    return J({ ok: true });
  };
  const posts = (p) => calls.filter((c) => c.post && c.p === p).map((c) => JSON.parse(c.body));
  const gets = (p) => calls.filter((c) => !c.post && c.p === p).length;
  localStorage.setItem("lively_ui_token", "t");
  //  받기 — 새 창을 여는 것과 링크를 누르는 것 둘 다 «받기 주소가 열렸다» 로 센다(실제로 받지는 않는다).
  let opened = 0;
  window.open = () => { opened++; return null; };
  const oClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (!this.isConnected || !this.closest(".apg-back")) { opened++; return; } return oClick.call(this); };
  const AG = (new Function(document.getElementById("src").textContent + "\n;return AG;"))();
  AG.state.me = { email: "me@example.test", first_run: true, workspace: { kind: "team", hub_url: "https://app.example.test" } };

  const back = () => document.querySelector(".apg-back");
  const step = () => { const c = document.querySelector(".apg-card"); return c ? c.dataset.step : null; };
  const stepNames = () => Array.from(document.querySelectorAll(".apg-steps li")).length;
  const gate = (o) => Object.assign({ state: "pending", open_url: OPEN, workspace: WS, can_invite: true }, o || {});
  let cur = null;
  const start = (plan, o) => {
    if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } }
    const log = { lock: [], go: [], appDone: 0, unlock: 0 };
    cur = AG.startAppGate(Object.assign({
      gate: gate(o && o.gate), plan,
      shell: { lock: (on) => log.lock.push(on) },
      go: (u) => log.go.push(u),
      onAppIntroDone: () => { log.appDone++; },
      onUnlock: () => { log.unlock++; },
    }));
    return log;
  };
  const btn = (text) => Array.from(document.querySelectorAll(".apg-card button")).find((b) => b.textContent.trim() === text);
  const acts = () => Array.from(document.querySelectorAll(".apg-acts > *"));

  // M1
  let log = start({ mode: "web-lock", step: "invite" });
  await sleep(20);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  back().dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); back().click();
  await sleep(20);
  R.m1 = { lock: log.lock.slice(), modal: !!back(), ariaModal: back() && back().getAttribute("aria-modal"), step: step(), steps: stepNames(), current: document.querySelectorAll('.apg-steps [aria-current="step"]').length };

  // M2 — 건너뛰기(두 단추 중 첫째)
  const n2 = posts("/api/ui/me/welcome/progress").length;
  acts()[0].click(); await sleep(30);
  R.m2 = { step: step(), saved: posts("/api/ui/me/welcome/progress").slice(n2) };

  // M3 — 초대 보내기(둘째 단추)
  log = start({ mode: "web-lock", step: "invite" }); await sleep(20);
  const box = () => document.querySelector(".apg-emails");
  box().value = "a@example.test, 김하나, b@example.test";
  acts()[1].click(); await sleep(40);
  R.m3 = { badSent: posts("/api/ui/me/workspaces/invite").length, stepAfterBad: step() };
  box().value = "A@example.test, b@example.test\nme@example.test";
  acts()[1].click(); await sleep(80);
  R.m3.sent = posts("/api/ui/me/workspaces/invite");
  R.m3.rows = document.querySelectorAll(".apg-sent li").length;
  R.m3.stepAfter = step();
  R.m3.boxAfter = box().value;

  // M3b — 개인 워크스페이스: 확인창 → 그만두기
  srv.kind = "personal";
  log = start({ mode: "web-lock", step: "invite" }); await sleep(20);
  const n3b = posts("/api/ui/me/workspaces/invite").length;
  box().value = "c@example.test";
  acts()[1].click(); await sleep(60);
  R.m3b = { confirm: !!document.querySelector(".ov-confirm") };
  const cancel = document.querySelector(".ov-confirm-acts .btn-ghost"); if (cancel) cancel.click();
  await sleep(40);
  R.m3b.sent = posts("/api/ui/me/workspaces/invite").length - n3b;
  R.m3b.step = step(); R.m3b.confirmGone = !document.querySelector(".ov-confirm");
  srv.kind = "team";

  // M4 — 앱 받기 → 설치 안내
  log = start({ mode: "web-lock", step: "get" }); await sleep(30);
  opened = 0;
  const items = () => Array.from(document.querySelectorAll(".apg-card .apg-next > li"));
  //  «모달 안의 모달» — 줄(li)과 그 안의 글 상자가 자기 테두리 · 그림자 · 바탕을 가지면 카드다(번호 동그라미는 뺀다).
  const boxed = () => Array.from(document.querySelectorAll(".apg-card .apg-next li, .apg-card .apg-next li > div")).filter((x) => {
    const c = getComputedStyle(x);
    return c.boxShadow !== "none" || parseFloat(c.borderTopWidth) > 0 || parseFloat(c.borderLeftWidth) > 0 || (c.backgroundColor !== "rgba(0, 0, 0, 0)" && c.backgroundColor !== "transparent");
  }).length;
  R.m4 = { before: { step: step(), guide: !!document.querySelector(".apg-card .sg-root"), items: items().length, buttons: acts().length } };
  const n4 = posts("/api/ui/me/welcome/progress").length;
  acts()[0].click(); await sleep(40);
  R.m4.after = { step: step(), guide: !!document.querySelector(".apg-card .sg-root"), items: items().length, buttons: acts().length, boxed: boxed(),
    wsNamed: !!(items()[1] && items()[1].textContent.includes(WS.name)), focus: document.activeElement && document.activeElement.classList.contains("btn-primary"),
    opened, saved: posts("/api/ui/me/welcome/progress").slice(n4) };

  // M5 — [온보딩 이어서 하기](둘째 단추)
  const n5 = posts("/api/ui/me/welcome/progress").length, l5 = posts("/api/ui/me/liv-profile").length;
  R.m5 = { mid: { go: log.go.slice() } };
  acts()[1].click(); await sleep(80);
  R.m5.end = { go: log.go.slice(), step: step(), marks: posts("/api/ui/me/liv-profile").slice(l5), saved: posts("/api/ui/me/welcome/progress").slice(n5),
    link: (document.querySelector(".apg-acts a") || {}).href, modal: !!back(), lock: log.lock.slice() };

  // M6 — [다시 받기](첫째 단추) — 저장된 설치 안내에서 시작(옛 장 번호가 실려 와도)
  log = start({ mode: "web-lock", step: "intro", slide: 3 }); await sleep(30);
  opened = 0;
  const n6 = posts("/api/ui/me/welcome/progress").length;
  R.m6 = { step0: step(), items: items().length };
  acts()[0].click(); await sleep(30);
  R.m6.after = { step: step(), opened, saved: posts("/api/ui/me/welcome/progress").length - n6, go: log.go.slice() };

  // M7 — 앱 환영 모달
  log = start({ mode: "app-intro" }); await sleep(30);
  const n7 = posts("/api/ui/me/welcome/progress").length, l7 = posts("/api/ui/me/liv-profile").length;
  R.m7 = { cls: back().className, where: back().dataset.in, steps: stepNames(), lock0: log.lock.slice(), items: items().length, buttons: acts().length, boxed: boxed(), guide: !!document.querySelector(".apg-card .sg-root") };
  acts()[0].click(); await sleep(80);
  R.m7.end = { modal: !!back(), lock: log.lock.slice(), appDone: log.appDone, go: log.go.slice(), marks: posts("/api/ui/me/liv-profile").length - l7, last: posts("/api/ui/me/welcome/progress").slice(n7).slice(-1)[0] };
  cur = null;

  // M8 — 다시 물어 닫힌 걸 보면 풀린다
  srv.gate = gate();
  log = start({ mode: "web-lock", step: "handoff" }); await sleep(30);
  const g8 = gets("/api/ui/me/app-gate");
  await sleep(9000);
  R.m8 = { asked: gets("/api/ui/me/app-gate") - g8, stillLocked: !!back(), unlock0: log.unlock };
  srv.gate = gate({ state: "done" });
  await sleep(9000);
  R.m8.end = { modal: !!back(), lock: log.lock.slice(), unlock: log.unlock };
  cur = null; srv.gate = gate();

  // M9 — 초대할 수 없는 사람
  log = start({ mode: "web-lock", step: "get" }, { gate: { can_invite: false } }); await sleep(20);
  R.m9 = { steps: stepNames(), step: step() };

  // M10 — 더 나아간 진행 위에 얹는다(planAppGate 가 읽은 진행을 쓴다)
  srv.progress = { at: "x", scene: "upload", state: { scene: "upload", name: "김하나", nameSet: true, uploaded: 2 } };
  const p10 = await AG.planAppGate();
  log = start(p10.plan); await sleep(20);
  const n10 = posts("/api/ui/me/welcome/progress").length;
  acts()[0].click(); await sleep(30);
  R.m10 = { plan: p10.plan, saved: posts("/api/ui/me/welcome/progress").slice(n10) };
  if (cur) { cur.destroy(); cur = null; }
  srv.progress = null;

  // P1 — 계정 체계가 없다
  AG.state.me = { email: "me@example.test", first_run: true, workspace: { kind: "team", hub_url: null } };
  let g = gets("/api/ui/me/app-gate");
  R.p1 = { plan: (await AG.planAppGate()).plan, asked: gets("/api/ui/me/app-gate") - g };
  AG.state.me = { email: "me@example.test", first_run: true, workspace: { kind: "team", hub_url: "https://app.example.test" } };
  // P2
  R.p2 = { plan: (await AG.planAppGate()).plan };
  // P3
  srv.gateFail = true;
  R.p3 = { plan: (await AG.planAppGate()).plan };
  srv.gateFail = false;
  // P4 — 앱 안
  window.livelyDesktop = {};
  srv.gate = gate({ state: "done" });
  srv.progress = { at: "x", scene: "intro", state: { scene: "intro", gate: { step: "intro", slide: 2 } } };
  R.p4 = { plan: (await AG.planAppGate()).plan };
  // P5 — 앱 · 처음 아님
  AG.state.me.first_run = false;
  const w5 = gets("/api/ui/me/welcome"), l5b = gets("/api/ui/me/liv-profile");
  R.p5 = { plan: (await AG.planAppGate()).plan, more: gets("/api/ui/me/welcome") - w5 + gets("/api/ui/me/liv-profile") - l5b };
  delete window.livelyDesktop;

  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "app-gate-", virtualTimeBudget: 90000, timeoutMs: 120000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);

const WS_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OPEN = `https://app.example.test/get-app?ws=${WS_ID}`;

t("M1 ★ 브라우저 잠금 — 뒤 화면을 잠그고 모달이 선다. Esc · 바깥 누르기로 닫히지 않는다", () => {
  assert.deepEqual(R.m1.lock, [true], "★ 뒤 화면 잠금을 걸지 않았다(또는 풀었다)");
  assert.equal(R.m1.modal, true, "★ Esc/바깥 누르기에 모달이 닫혔다");
  assert.equal(R.m1.ariaModal, "true");
  assert.equal(R.m1.step, "invite");
  assert.equal(R.m1.steps, 4); assert.equal(R.m1.current, 1);
});
t("M2 초대 [건너뛰기] → 앱 받기로 가고, 그 자리를 서버에 남긴다", () => {
  assert.equal(R.m2.step, "get");
  assert.equal(R.m2.saved.length, 1);
  assert.deepEqual(R.m2.saved[0].state.gate, { step: "get", slide: 0 });
  assert.equal(R.m2.saved[0].scene, "intro");
});
t("M3 ★ 초대 — 모양이 아닌 주소가 섞이면 한 건도 보내지 않고, 고치면 주소마다 한 번씩 보낸다(내 주소 · 중복 제외)", () => {
  assert.equal(R.m3.badSent, 0, "★ 모양이 아닌 주소가 섞였는데 보냈다");
  assert.equal(R.m3.stepAfterBad, "invite");
  assert.deepEqual(R.m3.sent, [
    { slug: WS_ID, email: "a@example.test", role: "member" },
    { slug: WS_ID, email: "b@example.test", role: "member" },
  ]);
  assert.equal(R.m3.rows, 2, "보낸 주소가 화면에 남지 않는다");
  assert.equal(R.m3.stepAfter, "invite", "보낸 뒤 스스로 넘어가 버린다 — 더 초대할 수 있어야 한다");
  assert.equal(R.m3.boxAfter, "", "보낸 주소가 칸에 남아 다시 보내게 된다");
});
t("M3b ★ 개인 워크스페이스의 첫 초대 — 확인창이 뜨고, 그만두면 보내지 않는다", () => {
  assert.equal(R.m3b.confirm, true, "★ 확인 없이 팀 워크스페이스로 바뀔 초대를 보낸다");
  assert.equal(R.m3b.sent, 0, "★ 그만뒀는데 보냈다");
  assert.equal(R.m3b.step, "invite"); assert.equal(R.m3b.confirmGone, true);
});
t("M4 ★ [앱 받기] 를 눌러야 설치 안내로 간다 — 누르면 받기 주소가 한 번 열리고, «이제 할 일» 3줄과 단추 둘이 선다", () => {
  assert.deepEqual(R.m4.before, { step: "get", guide: false, items: 0, buttons: 1 });
  assert.equal(R.m4.after.step, "intro");
  assert.equal(R.m4.after.items, 3, `«이제 할 일» 줄 수: ${R.m4.after.items}`);
  assert.equal(R.m4.after.buttons, 2, "[다시 받기] · [온보딩 이어서 하기] 가 아니다");
  assert.equal(R.m4.after.focus, true, "초점이 [온보딩 이어서 하기] 에 있지 않다");
  assert.equal(R.m4.after.wsNamed, true, "둘째 줄이 들어갈 워크스페이스를 말하지 않는다");
  assert.equal(R.m4.after.opened, 1, `받기 주소가 열린 횟수: ${R.m4.after.opened}`);
  assert.deepEqual(R.m4.after.saved.map((b) => b.state.gate), [{ step: "intro", slide: 0 }]);
});
t("M4b ★ 한 겹 — 설치 안내에 소개 카드(share-guide)가 없고, 줄마다 테두리 · 그림자 · 바탕이 없다(모달 안의 모달이 아니다)", () => {
  assert.equal(R.m4.after.guide, false, "★ 라이블리 소개 카드가 아직 모달 안에 선다");
  assert.equal(R.m4.after.boxed, 0, `★ 테두리 · 그림자 · 바탕을 가진 줄: ${R.m4.after.boxed}`);
});
t("M5 ★ [온보딩 이어서 하기] → 자리(앱에서 이어 하기) 저장 · «앱에서 열기» 로 보낸다 · 안내 카드 확인 표식은 남기지 않는다", () => {
  assert.deepEqual(R.m5.mid.go, [], "★ 누르기 전에 이미 보냈다");
  assert.deepEqual(R.m5.end.go, [OPEN], "★ «앱에서 열기» 주소로 보내지 않았다");
  assert.deepEqual(R.m5.end.marks, [], "보지 않은 안내 카드를 봤다고 적는다");
  assert.equal(R.m5.end.saved.length, 1);
  assert.equal(R.m5.end.saved[0].scene, "name");
  assert.deepEqual(R.m5.end.saved[0].state.gate, { step: "handoff", slide: 0 });
  assert.equal(R.m5.end.step, "handoff");
  assert.equal(R.m5.end.link, OPEN, "돌아온 사람이 누를 [앱 열기] 가 그 주소가 아니다");
  assert.equal(R.m5.end.modal, true, "보낸 뒤 잠금이 풀렸다 — 앱을 거치기 전이다");
  assert.deepEqual(R.m5.end.lock, [true]);
});
t("M6 [다시 받기] → 받기 주소를 한 번 더 연다 · 설치 안내에 그대로 · 자리를 다시 남기지 않는다(옛 장 번호가 실려 와도 같은 화면)", () => {
  assert.equal(R.m6.step0, "intro"); assert.equal(R.m6.items, 3);
  assert.deepEqual(R.m6.after, { step: "intro", opened: 1, saved: 0, go: [] });
});
t("M7 ★ 앱 환영 모달 — 진행 줄이 없고 «이어서 정할 것» 3줄 · 단추 하나. 누르면 걷히며 잠금을 풀고 다음 걸음을 부른다. 주소는 옮기지 않는다", () => {
  assert.equal(R.m7.where, "app", "앱 안의 모달이 제 자리(앱)를 표시하지 않는다");
  assert.equal(R.m7.steps, 0);
  assert.equal(R.m7.items, 3); assert.equal(R.m7.buttons, 1);
  assert.equal(R.m7.guide, false, "★ 라이블리 소개 카드가 앱 모달에 선다"); assert.equal(R.m7.boxed, 0);
  assert.deepEqual(R.m7.lock0, [true]);
  assert.equal(R.m7.end.marks, 0, "보지 않은 안내 카드를 봤다고 적는다");
  assert.equal(R.m7.end.modal, false, "★ 넘겼는데 모달이 남아 있다");
  assert.deepEqual(R.m7.end.lock, [true, false], "★ 잠금을 풀지 않았다");
  assert.equal(R.m7.end.appDone, 1);
  assert.deepEqual(R.m7.end.go, [], "앱에서 «앱에서 열기» 로 보낸다");
  assert.deepEqual(R.m7.end.last.state.gate, { step: "handoff", slide: 0 });
});
t("M8 ★ 문이 닫힌 걸 보면 스스로 풀린다 — 아직 대기면 그대로다", () => {
  assert.ok(R.m8.asked >= 1, "문 상태를 다시 묻지 않는다");
  assert.equal(R.m8.stillLocked, true, "★ 아직 대기인데 풀렸다");
  assert.equal(R.m8.unlock0, 0);
  assert.equal(R.m8.end.modal, false, "★ 문이 닫혔는데 잠금이 남아 있다");
  assert.deepEqual(R.m8.end.lock, [true, false]);
  assert.equal(R.m8.end.unlock, 1);
});
t("M9 초대할 수 없는 사람의 진행 줄에는 초대가 없다(3걸음)", () => {
  assert.equal(R.m9.steps, 3); assert.equal(R.m9.step, "get");
});
t("M10 ★ 처음 설정을 더 나아간 사람의 자리는 덮어쓰지 않는다 — 문 자리만 얹는다", () => {
  assert.deepEqual(R.m10.plan, { mode: "web-lock", step: "invite" });
  assert.equal(R.m10.saved.length, 1);
  assert.equal(R.m10.saved[0].scene, "upload", "★ 파일 올리기까지 간 사람의 자리를 인사 장면으로 되돌렸다");
  assert.deepEqual(R.m10.saved[0].state, { scene: "upload", name: "김하나", nameSet: true, uploaded: 2, gate: { step: "get", slide: 0 } });
});
t("P1 ★ 계정 체계가 없는 워크스페이스 — 문 상태를 묻지도 않는다", () => {
  assert.deepEqual(R.p1.plan, { mode: "none" }); assert.equal(R.p1.asked, 0);
});
t("P2 브라우저 · 대기 · 관리자 → 잠금 · 초대부터", () => assert.deepEqual(R.p2.plan, { mode: "web-lock", step: "invite" }));
t("P3 ★ 문 상태를 못 읽으면 잠그지 않는다", () => assert.deepEqual(R.p3.plan, { mode: "none" }));
t("P4 ★ 앱 · 처음 오는 사람 · 웹에서 설치 안내까지 왔다(옛 장 번호 2) → 환영 모달", () => assert.deepEqual(R.p4.plan, { mode: "app-intro" }));
t("P5 앱 · 처음 설정 대상이 아니다 → 띄우지 않고 진행 · 프로필을 더 묻지 않는다", () => {
  assert.deepEqual(R.p5.plan, { mode: "none" }); assert.equal(R.p5.more, 0);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
