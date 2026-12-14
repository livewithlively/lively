#!/usr/bin/env node
// 처음 설정의 설치 영상(web/v2/setup-film.ts)이 실제로 하는 일 — 헤드리스 크롬에서 돌린다.
//  판정(무엇을 말할까 · 닫아도 되나)은 src/v6/setup-film.test.ts 가 표로 본다. 여기는 창을 세워 **부작용**을 잰다 —
//  영상 아래 줄 · ✕/Esc/바깥이 막히나 · 안내 창 · 닫을 때 나가는 표식 · 앱의 준비를 듣고 놓나(다리의 구독 수) · 구석 줄.
//
//  원준 2026-12-14 «노드 연결하는 도중에 모달 대신 영상 · 설치가 끝나야 닫을 수 있게 · n/3 진행이 실시간으로 ·
//   설치 중에 X 를 누르면 조금만 더 기다려 달라는 안내».
//
// ── 엣지 표 ──
//   F1 ★ 앱 · 영상을 안 본 사람 · 준비 중 — 영상 창(기초 영상)이 뜨고 아래 줄이 1/3 · 막대 3칸
//   F2 ★ 준비 중 ✕ · Esc · 바깥 — 닫히지 않고 «아직 설치 중이에요» 안내 · 표식 없음 · [확인] 뒤에도 영상은 그대로
//   F3 ★ 걸음이 나아가면 2/3 · 3/3 — 끝나면 떠 있던 안내가 저절로 걷히고 ✕ 로 닫힌다 · 표식 welcome_film_seen 1번 · 다시 볼 곳 알림 · 듣기를 놓는다
//   F4 ★ 실패 — 가두지 않는다: 다시 할 곳을 말하고 닫힌다
//   F5 앱의 답이 아직 없다 — 잠깐 막고, 15초가 지나면 열어 준다
//   F6 ★ 10분 넘게 도는 준비 — 열어 준다 · 닫으면 구석 줄로 남는다
//   F7 진행을 못 읽는 옛 앱(computer 다리 없음) — 영상은 뜨고 바로 닫힌다
//   F8 다른 영상 창이 이미 떠 있다 — 새로 열지 않고 듣기를 놓는다(구독이 새지 않는다)
//   F9 ★ 닫기를 막는 창 — 뒤 화면은 inert(누르기 · Tab 불가), 닫으면 되돌린다(원래 inert 였던 것은 그대로) · 영상 위에 뜬 대화창이 있으면 Esc 는 그 창의 것
//   F10 ★ 준비가 시작되기 전에 닫았다 — 뒤늦게 시작하면 구석 줄에 보인다
//   C1 ★ 이미 본 사람 — 영상 없음 · 준비가 돌 때만 구석 줄 · 끝나면 4초 뒤 걷히며 듣기를 놓는다
//   C2 프로필을 못 읽었다 — 아무것도 띄우지 않고 듣지 않는다
//   C3 프로필을 읽는 사이 처음 설정을 떠났다 — 영상을 띄우지 않는다
//   C4 브라우저(앱 아님) — 아무것도 띄우지 않고 프로필도 묻지 않는다
//
// fail-first: `SRC_ROOT=<다른 트리>` 로 그 트리의 web/ 를 물린다.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";
const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 6).join("\n     ")}`); }
};

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "41-onboarding.css", "59-setup-film.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "export * from './web/v2/setup-film.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "SF", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const calls = [];
  let liv = {}; let livFail = false; let onRead = null;
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
    calls.push({ p, post, body: post ? String(init.body || "") : "" });
    if (p === "/api/ui/me/liv-profile" && !post) { if (onRead) onRead(); return livFail ? J({ error: "x" }, 500) : J(liv); }
    return J({ ok: true });
  };
  const posts = () => calls.filter((c) => c.post && c.p === "/api/ui/me/liv-profile").map((c) => JSON.parse(c.body));
  const gets = () => calls.filter((c) => !c.post && c.p === "/api/ui/me/liv-profile").length;
  localStorage.setItem("lively_ui_token", "t");
  location.hash = "#/welcome";
  const fresh = () => (new Function(document.getElementById("src").textContent + "\n;return SF;"))();
  const mkBridge = (o) => {
    const B = { ch: new Set(), pr: new Set(), st: { busy: (o && o.busy) || null } };
    B.api = { state: () => (o && o.silent ? new Promise(() => {}) : Promise.resolve(B.st)), onChange: (cb) => { B.ch.add(cb); return () => { B.ch.delete(cb); }; }, onProgress: (cb) => { B.pr.add(cb); return () => { B.pr.delete(cb); }; } };
    B.change = (busy) => { B.st = { busy }; B.ch.forEach((f) => f(B.st)); };
    B.prog = (step, text) => B.pr.forEach((f) => f({ step, text }));
    B.n = () => B.ch.size + B.pr.size;
    return B;
  };
  const q = (s) => document.querySelector(s);
  const text = (s) => { const n = q(s); return n && !n.hidden ? n.textContent.trim() : ""; };
  const shown = (s) => { const n = q(s); return !!n && !n.hidden && getComputedStyle(n).display !== "none"; };
  const look = () => ({
    film: !!q(".wf-modal"), src: q(".wf-modal video")?.getAttribute("src") || null,
    line: shown(".wf-modal .sf-prep") ? text(".wf-modal .sf-prep-t") : "", aside: text(".wf-modal .sf-prep-s"),
    kind: q(".wf-modal .sf-prep")?.dataset.kind || "", bar: Array.from(document.querySelectorAll(".wf-modal .sf-prep-bar i")).map((i) => i.dataset.s),
    notice: q(".wf-remind-t")?.textContent || "",
  });
  const esc = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  const reset = () => { document.querySelectorAll(".wf-modal, .wf-remind, .sf-chip").forEach((n) => n.remove()); localStorage.removeItem("lv:film-remind-seen"); calls.length = 0; };

  // F1 · F2 · F3
  {
    const B = mkBridge({ busy: "tool-install" }); window.livelyDesktop = { computer: B.api }; liv = {};
    const SF = fresh();
    await SF.maybeOpenSetupFilm(); await sleep(60);
    R.f1 = look();
    R.f1head = { el: !!q(".wf-modal .wf-head"), words: /이렇게 생겼어요|1분 40초/.test(q(".wf-modal")?.textContent || ""), first: !!q(".wf-modal.wf-first") };
    q(".wf-close")?.click(); await sleep(30);
    R.f2 = { x: look(), posts: posts().length };
    q(".wf-remind-ok")?.click(); await sleep(20);
    R.f2.afterOk = look();
    esc(); await sleep(30); R.f2.esc = look(); q(".wf-remind-ok")?.click(); await sleep(20);
    q(".wf-modal")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); await sleep(30);
    R.f2.back = look(); R.f2.posts2 = posts().length;
    B.prog("cli", "라이블리 명령어 — 완료"); B.prog("workroot", "작업 폴더 — 진행 중"); await sleep(20);
    R.f3 = { two: look() };
    B.prog("workroot", "작업 폴더 — 완료"); B.prog("node", "이 컴퓨터 — 진행 중"); await sleep(20);
    R.f3.three = look();
    //  안내를 띄워 둔 채 설치가 끝난다
    q(".wf-close")?.click(); await sleep(20);
    R.f3.asked = look().notice;
    B.prog("node", "이 컴퓨터 — 완료"); B.change(null); await sleep(30);
    R.f3.done = look();
    q(".wf-close")?.click(); await sleep(40);
    R.f3.after = { film: !!q(".wf-modal"), posts: posts(), notice: q(".wf-remind-t")?.textContent || "", subs: B.n(), chip: !!q(".sf-chip") };
    reset();
  }
  // F4 — 실패
  {
    const B = mkBridge({ busy: "tool-install" }); window.livelyDesktop = { computer: B.api };
    const SF = fresh(); SF.openSetupFilm(); await sleep(40);
    B.prog("workroot", "작업 폴더 — 실패: 권한"); await sleep(20);
    R.f4 = { a: look() };
    q(".wf-close")?.click(); await sleep(30);
    R.f4.closed = !q(".wf-modal"); R.f4.posts = posts().length; R.f4.subs = B.n(); R.f4.chip = !!q(".sf-chip");
    reset();
  }
  // F5 — 앱의 답이 없다
  {
    const B = mkBridge({ silent: true }); window.livelyDesktop = { computer: B.api };
    const SF = fresh(); SF.openSetupFilm(); await sleep(40);
    q(".wf-close")?.click(); await sleep(20);
    R.f5 = { blocked: !!q(".wf-modal"), notice: q(".wf-remind-t")?.textContent || "" };
    await sleep(15200);
    R.f5.noticeAfter = q(".wf-remind-t")?.textContent || "";
    q(".wf-close")?.click(); await sleep(30);
    R.f5.closed = !q(".wf-modal");
    reset();
  }
  // F6 — 너무 오래
  {
    const B = mkBridge({ busy: "tool-install" }); window.livelyDesktop = { computer: B.api };
    const SF = fresh(); SF.openSetupFilm(); await sleep(40);
    await sleep(10 * 60000 + 500);
    R.f6 = { a: look() };
    q(".wf-close")?.click(); await sleep(40);
    R.f6.closed = !q(".wf-modal"); R.f6.chip = shown(".sf-chip") ? text(".sf-chip .sf-prep-t") : ""; R.f6.subs = B.n();
    B.prog("node", "이 컴퓨터 — 완료"); B.change(null); await sleep(4300);
    R.f6.end = { chip: !!q(".sf-chip"), subs: B.n() };
    reset();
  }
  // F7 — 옛 앱
  {
    window.livelyDesktop = {};
    const SF = fresh(); SF.openSetupFilm(); await sleep(40);
    R.f7 = { a: look() };
    q(".wf-close")?.click(); await sleep(30);
    R.f7.closed = !q(".wf-modal");
    reset();
  }
  // F8 — 다른 영상 창이 떠 있다
  {
    const other = document.createElement("div"); other.className = "wf-modal"; document.body.appendChild(other);
    const B = mkBridge({ busy: "tool-install" }); window.livelyDesktop = { computer: B.api };
    const SF = fresh(); const opened = SF.openSetupFilm(); await sleep(40);
    R.f8 = { opened, windows: document.querySelectorAll(".wf-modal").length, subs: B.n() };
    reset();
  }
  // F9 — 뒤 화면 잠금 · 위에 뜬 대화창
  {
    const root = document.getElementById("root"); const was = document.createElement("div"); was.id = "was-inert"; was.inert = true; document.body.appendChild(was);
    const behind = document.createElement("button"); behind.textContent = "뒤 단추"; root.appendChild(behind);
    const B = mkBridge({ busy: "tool-install" }); window.livelyDesktop = { computer: B.api };
    const SF = fresh(); SF.openSetupFilm(); await sleep(40);
    behind.focus();
    R.f9 = { rootInert: root.inert, reached: document.activeElement === behind };
    const dlg = document.createElement("div"); dlg.className = "ov-back"; document.body.appendChild(dlg);
    esc(); await sleep(30);
    R.f9.escWithDialog = { notice: q(".wf-remind-t")?.textContent || "", dialogInert: dlg.inert };
    dlg.remove();
    B.prog("node", "이 컴퓨터 — 완료"); B.change(null); await sleep(30);
    q(".wf-close")?.click(); await sleep(40);
    R.f9.after = { film: !!q(".wf-modal"), rootInert: root.inert, wasInert: was.inert };
    was.remove(); behind.remove(); reset();
  }
  // F10 — 준비가 늦게 시작한다
  {
    const B = mkBridge({}); window.livelyDesktop = { computer: B.api };
    const SF = fresh(); SF.openSetupFilm(); await sleep(40);
    q(".wf-close")?.click(); await sleep(40);
    R.f10 = { closed: !q(".wf-modal"), idle: shown(".sf-chip") };
    B.change("tool-install"); await sleep(30);
    R.f10.run = shown(".sf-chip") ? text(".sf-chip .sf-prep-t") : "";
    B.prog("cli", "라이블리 명령어 — 완료"); B.change(null); await sleep(4400);
    R.f10.end = { chip: !!q(".sf-chip"), subs: B.n() };
    reset();
  }
  // C1 — 이미 본 사람
  {
    const B = mkBridge({}); window.livelyDesktop = { computer: B.api }; liv = { welcome_film_seen_at: "2026-12-14T00:00:00Z" };
    const SF = fresh(); await SF.maybeOpenSetupFilm(); await sleep(60);
    R.c1 = { film: !!q(".wf-modal"), idle: shown(".sf-chip") };
    B.change("tool-install"); await sleep(20);
    R.c1.run = shown(".sf-chip") ? text(".sf-chip .sf-prep-t") : "";
    B.prog("cli", "라이블리 명령어 — 완료"); B.prog("node", "이 컴퓨터 — 완료"); B.change(null); await sleep(30);
    R.c1.done = text(".sf-chip .sf-prep-t");
    await sleep(4300);
    R.c1.end = { chip: !!q(".sf-chip"), subs: B.n() };
    reset();
  }
  // C2 — 프로필을 못 읽음
  {
    const B = mkBridge({ busy: "tool-install" }); window.livelyDesktop = { computer: B.api }; liv = {}; livFail = true;
    const SF = fresh(); await SF.maybeOpenSetupFilm(); await sleep(60);
    R.c2 = { film: !!q(".wf-modal"), chip: !!q(".sf-chip"), subs: B.n() };
    livFail = false; reset();
  }
  // C3 — 읽는 사이 떠났다
  {
    const B = mkBridge({ busy: "tool-install" }); window.livelyDesktop = { computer: B.api }; liv = {};
    onRead = () => { location.hash = "#/"; };
    const SF = fresh(); await SF.maybeOpenSetupFilm(); await sleep(60);
    R.c3 = { film: !!q(".wf-modal"), subs: B.n() };
    onRead = null; location.hash = "#/welcome"; reset();
  }
  // C4 — 브라우저
  {
    window.livelyDesktop = undefined; liv = {};
    const SF = fresh(); await SF.maybeOpenSetupFilm(); await sleep(60);
    R.c4 = { film: !!q(".wf-modal"), chip: !!q(".sf-chip"), gets: gets() };
  }
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<div id="root"></div><div id="toasts"></div><pre id="out"></pre>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "setup-film-", virtualTimeBudget: 1200000, timeoutMs: 240000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);

const NOTICE = "아직 설치 중이에요";
t("F1 ★ 앱 · 처음 · 준비 중 — 영상 창 아래에 1/3 과 막대 3칸", () => {
  assert.deepEqual([R.f1.film, R.f1.src], [true, "media/welcome-film.mp4"]);
  assert.match(R.f1.line, /1\/3 라이블리 명령어 설치$/);
  assert.equal(R.f1.aside, "설치가 끝나면 영상을 닫을 수 있어요");
  assert.deepEqual(R.f1.bar, ["now", "todo", "todo"]);
});
t("F1b ★ 영상 위에 머리말 글이 없다(처음 창의 모양은 그대로)", () => assert.deepEqual(R.f1head, { el: false, words: false, first: true }));
t("F2 ★ 설치 중엔 ✕ · Esc · 바깥으로 닫히지 않고 기다려 달라고 알린다", () => {
  for (const [k, v] of Object.entries({ x: R.f2.x, esc: R.f2.esc, back: R.f2.back })) assert.deepEqual([v.film, v.notice], [true, NOTICE], k);
  assert.deepEqual([R.f2.afterOk.film, R.f2.afterOk.notice], [true, ""]);
  assert.deepEqual([R.f2.posts, R.f2.posts2], [0, 0], "안 닫혔는데 본 것으로 적었다");
});
t("F3 ★ 2/3 · 3/3 이 실시간으로 — 끝나면 안내가 걷히고 닫힌다 · 표식 1번 · 다시 볼 곳 알림", () => {
  assert.match(R.f3.two.line, /2\/3 작업 폴더 등록$/); assert.deepEqual(R.f3.two.bar, ["done", "now", "todo"]);
  assert.match(R.f3.three.line, /3\/3 웹에서 이 컴퓨터 쓰기 켜기$/);
  assert.equal(R.f3.asked, NOTICE);
  assert.deepEqual([R.f3.done.kind, R.f3.done.aside, R.f3.done.notice], ["done", "이제 영상을 닫고 시작할 수 있어요", ""], "끝났는데 기다려 달라는 안내가 남았다");
  assert.deepEqual(R.f3.after, { film: false, posts: [{ welcome_film_seen: true }], notice: "영상은 언제든 다시 볼 수 있어요", subs: 0, chip: false });
});
t("F4 ★ 실패 — 다시 할 곳을 말하고 닫힌다", () => {
  assert.equal(R.f4.a.kind, "fail"); assert.match(R.f4.a.aside, /내 컴퓨터/);
  assert.deepEqual([R.f4.closed, R.f4.posts, R.f4.subs, R.f4.chip], [true, 1, 0, false]);
});
t("F5 앱의 답이 아직 없으면 잠깐 막고, 15초 뒤 열어 준다", () => assert.deepEqual(R.f5, { blocked: true, notice: NOTICE, noticeAfter: "", closed: true }));
t("F6 ★ 10분 넘게 — 열어 주고, 닫으면 구석 줄이 끝까지 남는다", () => {
  assert.equal(R.f6.a.aside, "준비가 길어지고 있어요. 닫아도 계속 진행돼요");
  assert.equal(R.f6.closed, true); assert.match(R.f6.chip, /1\/3/); assert.equal(R.f6.subs, 2);
  assert.deepEqual(R.f6.end, { chip: false, subs: 0 });
});
t("F7 진행을 못 읽는 옛 앱 — 영상은 뜨고 바로 닫힌다", () => assert.deepEqual([R.f7.a.film, R.f7.a.line, R.f7.closed], [true, "", true]));
t("F8 다른 영상 창이 있으면 열지 않고 듣기를 놓는다", () => assert.deepEqual(R.f8, { opened: false, windows: 1, subs: 0 }));
t("F9 ★ 닫기를 막는 동안 뒤 화면은 잠긴다 · 위에 뜬 대화창의 Esc 는 가로채지 않는다", () => {
  assert.deepEqual([R.f9.rootInert, R.f9.reached], [true, false], "뒤 화면을 키보드로 조작할 수 있다");
  assert.deepEqual(R.f9.escWithDialog, { notice: "", dialogInert: false });
  assert.deepEqual(R.f9.after, { film: false, rootInert: false, wasInert: true });
});
t("F10 ★ 준비가 시작되기 전에 닫아도, 시작하면 구석 줄에 보인다", () => {
  assert.deepEqual([R.f10.closed, R.f10.idle], [true, false]);
  assert.match(R.f10.run, /1\/3/);
  assert.deepEqual(R.f10.end, { chip: false, subs: 0 });
});
t("C1 ★ 이미 본 사람 — 영상 없이 구석 줄만, 끝나면 걷히며 듣기를 놓는다", () => {
  assert.deepEqual([R.c1.film, R.c1.idle], [false, false]);
  assert.match(R.c1.run, /1\/3/); assert.equal(R.c1.done, "이 컴퓨터 준비를 마쳤어요");
  assert.deepEqual(R.c1.end, { chip: false, subs: 0 });
});
t("C2 프로필을 못 읽으면 아무것도 띄우지 않는다", () => assert.deepEqual(R.c2, { film: false, chip: false, subs: 0 }));
t("C3 읽는 사이 처음 설정을 떠났으면 영상을 띄우지 않는다", () => assert.deepEqual(R.c3, { film: false, subs: 0 }));
t("C4 브라우저 — 아무것도 띄우지 않고 묻지도 않는다", () => assert.deepEqual(R.c4, { film: false, chip: false, gets: 0 }));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
