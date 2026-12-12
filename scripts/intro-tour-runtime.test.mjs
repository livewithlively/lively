#!/usr/bin/env node
// #6066 처음 설정의 소개 카드(web/v2/intro-tour.ts)가 실제로 하는 일 — 헤드리스 크롬에서 돌린다.
//  판정(무엇을 말할까)은 src/v6/intro-tour.test.ts 가 표로 본다. 여기는 카드를 세워 **부작용**을 잰다 —
//  아래 줄에 무엇이 서나 · 마지막 단추 · 나간 요청 · 앱의 준비를 듣나(다리의 구독 수) · 구석 줄이 서고 걷히나.
//
//  2026-12-12 원준 «다운 받는 도중에 우리 그 모달 보여주려 했었는데» — 12-07 흐름 «앱 받기 → [다운로드 중] 라이블리 소개 → 이어서 하기».
//   웹의 앱 받기 화면이 받는 동안 이 카드를 띄운다(아래 줄은 바깥에서 주는 받기 진행). 거기서 끝까지 넘긴 사람은 앱에서 카드가 다시 뜨지 않으니,
//   앱의 준비(라이블리 명령어 · 작업 폴더 · 웹에서 이 컴퓨터 쓰기)는 구석 줄로만 보인다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//   T1 ★ 웹(아래 줄을 바깥에서 준다) — 줄은 준 글 · 표시(data-kind) 그대로, 알림이 오면 바뀐다 · 앱의 준비를 듣지 않는다(다리 구독 0)
//       ★ 줄은 카드 맨 아래 띠다 · 돌거나 할 일이 남은 동안 «뒤에서 따로 진행 · 넘겨도 된다» 덧말 · 걸음 막대가 n/total 을 칸으로 보인다
//   T2 ★ 웹 — 마지막 단추는 준 이름(이어서 하기) · 첫 장은 다음 · 끝까지 넘기면 표식(intro_seen) 1번 · onDone 1번 · 카드가 걷힌다
//       · 구석 줄을 남기지 않는다 · 줄 알림을 더 듣지 않는다
//   T3 이름을 안 주면 마지막 단추는 종전대로 연결 시작하기(앱 · 회귀)
//   C1 ★ 앱 · 이미 본 사람 — 카드는 안 뜬다 · 준비 시작 전엔 구석 줄이 숨는다(지난번에 끝난 준비를 말하지 않는다)
//       → 준비가 돌면 보인다(번호는 이 컴퓨터 준비의 걸음 — 첫 걸음이 1/3 · #6173) → 끝나면 완료를 보이고 4초 뒤 걷히며 듣기를 놓는다
//   C2 앱 · 이미 본 사람 · 준비가 시작되지 않는다(준비할 것이 없다) — 숨긴 채 기다리다 한도(2분) 뒤 놓는다(구석 줄 없음 · 다리 구독 0)
//   C3 앱 · 아직 안 본 사람 — 카드가 뜬다 · 마지막 단추는 연결 시작하기(회귀)
//   C4 브라우저(다리 없음) — 처음 설정에서 아무것도 띄우지 않는다(카드 · 구석 줄 · 프로필 요청 없음)
//  G. ★ 앱의 카드 — 준비가 끝나기 전엔 [연결 시작하기] 가 눌리지 않는다(#6173 2026-12-13 Windows 실측 «컴퓨터 세팅 끝나기 전까지는
//     모달에서 다음 AI 세팅 온보딩 화면으로 못 넘어가게» · «1/3~3/3 되는 거 그 모달에»)
//   G1 ★ 준비 중 — 진행 띠가 카드 안(맨 아래)에 1/3 · 걸음 막대 3칸 · 구석 줄 없음 · 앞 장들은 [다음] 으로 넘긴다(덧말 «넘겨 보세요»)
//       · 마지막 장의 단추는 막힘 + 단추 아래 «컴퓨터 준비가 끝나면 시작할 수 있어요 · 1/3 …» · 눌러도 닫히지 않고 표식도 없다
//       · 걸음이 나아가면 2/3 · 3/3 으로 바뀐다 → 끝나면 저절로 열린다(«준비 완료») → 누르면 닫히고 표식 1번 · 구석 줄 없음 · 듣기를 놓는다
//   G2 ★ 실패 — 가두지 않는다: 단추가 열리고 실패 · 다시 할 곳(내 프로필 › 내 컴퓨터)을 카드 안에서 말한다 · 닫아도 구석 줄 없음
//   G3 진행을 못 읽는 옛 앱(livelyDesktop 은 있고 computer 다리가 없다) — 카드는 뜨고 단추는 열려 있다(못 읽으면 막지 않는다)
//   G4 준비할 것이 없다(준비가 시작되지 않는다) — 단추는 열려 있다
//   G5 ★ 너무 오래(한도 10분) — 단추를 열어 준다 · 닫으면 아직 도는 준비를 구석 줄로 남긴다
//  S. 보던 장 잇기(#6152 — 웹의 앱 받기에서 보다가 앱이 열리면 앱이 그 장부터)
//   S1 ★ 넘길 때마다 지금 장을 남긴다 — 빠르게 여러 장 넘기면 모아서 마지막 장 한 번(intro_step) · 다 본 표식은 남기지 않는다
//   S2 startAt 을 주면 그 장부터 연다 / 범위 밖(음수 · 장 수 이상)이면 처음 장
//   S3 ★ closeIntroTour — 카드를 걷고 지금 장을 곧바로 남긴다 · 다 본 표식(intro_seen) 없음 · onDone 없음 · 줄 알림을 놓는다 / 떠 있지 않으면 아무 일 없음
//   S4 ★ 앱 · 아직 안 본 사람 · 프로필에 intro_step=2 — 그 장부터 연다
//
// fail-first: `SRC_ROOT=<다른 트리>` 로 그 트리의 web/ 를 물린다(이 변경 전에는 T1 · T2 · C1 · C2 가 빨갛다).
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
const CSS = ["01-base.css", "03-components.css", "54-share-guide.css", "58-intro-tour.css", "59-intro-prep.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "export * from './web/v2/intro-tour.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "IT", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const calls = [];
  let liv = {};
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
    calls.push({ p, post, body: post ? String(init.body || "") : "" });
    if (p === "/api/ui/me/liv-profile" && !post) return J(liv);
    return J({ ok: true });
  };
  const posts = (p) => calls.filter((c) => c.post && c.p === p).map((c) => JSON.parse(c.body));
  const gets = (p) => calls.filter((c) => !c.post && c.p === p).length;
  localStorage.setItem("lively_ui_token", "t");
  //  모듈 상태(한 번만 묻기 · 떠 있음)는 판마다 새로 — 같은 소스를 다시 실행해 새 모듈을 얻는다.
  const fresh = () => (new Function(document.getElementById("src").textContent + "\n;return IT;"))();
  //  앱의 다리 — 준비 상태 · 진행 알림을 가짜로 보내고, 지금 몇이 듣고 있는지 센다.
  const mkBridge = () => {
    const B = { ch: new Set(), pr: new Set(), st: { busy: null } };
    B.api = { state: async () => B.st, onChange: (cb) => { B.ch.add(cb); return () => { B.ch.delete(cb); }; }, onProgress: (cb) => { B.pr.add(cb); return () => { B.pr.delete(cb); }; } };
    B.change = (busy) => { B.st = { busy }; B.ch.forEach((f) => f(B.st)); };
    B.prog = (step, text) => B.pr.forEach((f) => f({ step, text }));
    B.n = () => B.ch.size + B.pr.size;
    return B;
  };
  const tour = () => document.querySelector(".it-tour");
  const nextBtn = () => document.querySelector('.it-tour [data-sg="next"]');
  const line = () => document.querySelector(".it-tour .it-prep");
  const lineText = () => { const n = document.querySelector(".it-tour .it-prep .it-prep-t"); return n ? n.textContent.trim() : null; };
  const aside = () => { const n = document.querySelector(".it-tour .it-prep .it-prep-s"); return n && !n.hidden ? n.textContent.trim() : ""; };
  const bar = () => Array.from(document.querySelectorAll(".it-tour .it-prep .it-prep-bar i")).map((i) => i.dataset.s);
  const chip = () => document.querySelector(".it-chip");
  const shown = (n) => !!n && !n.hidden && getComputedStyle(n).display !== "none";
  const toLast = async () => { for (let i = 0; i < 12 && nextBtn() && !/^(이어서 하기|연결 시작하기)$/.test(nextBtn().textContent.trim()); i++) { nextBtn().click(); await sleep(10); } };

  // T1 · T2 — 웹: 아래 줄을 바깥에서 준다
  {
    const B = mkBridge(); window.livelyDesktop = { computer: B.api };   // 다리가 있어도 준비를 듣지 않아야 한다
    const IT = fresh();
    let L = { kind: "run", text: "1/4 앱 설치 · 앱을 내려받고 있어요" };
    const subs = new Set();
    let done = 0;
    const r = IT.openIntroTour({ finishLabel: "이어서 하기", line: { now: () => L, subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; } }, onDone: () => { done++; } });
    await sleep(60);
    R.t1 = { returned: r, open: !!tour(), first: nextBtn() && nextBtn().textContent.trim(), text: lineText(), kind: line() && line().dataset.kind, aside: aside(), bar: bar(), inCardFoot: !!line() && line().parentElement === document.querySelector(".it-tour .sg-card") && !line().nextElementSibling, shown: shown(line()), bridge: B.n(), subs: subs.size };
    L = { kind: "info", text: "1/4 앱 설치 · 다운로드 목록에서 Lively-Setup 파일을 열어 주세요" };
    subs.forEach((f) => f());
    await sleep(20);
    R.t1.text2 = lineText(); R.t1.kind2 = line() && line().dataset.kind; R.t1.aside2 = aside();
    await toLast();
    R.t2 = { last: nextBtn() && nextBtn().textContent.trim(), text: lineText() };
    const seen0 = posts("/api/ui/me/liv-profile").length;
    nextBtn().click(); await sleep(60);
    R.t2.seen = posts("/api/ui/me/liv-profile").slice(seen0); R.t2.done = done; R.t2.open = !!tour(); R.t2.chip = !!chip(); R.t2.subs = subs.size; R.t2.bridge = B.n();
    delete window.livelyDesktop;
  }
  // T3 — 이름을 안 주면 연결 시작하기
  {
    const IT = fresh();
    IT.openIntroTour({});
    await sleep(40); await toLast();
    R.t3 = { last: nextBtn() && nextBtn().textContent.trim() };
    nextBtn().click(); await sleep(40);
  }
  //  지금 장에서 마지막 장까지 몇 번 눌러야 하나 — 몇 번째 장에 서 있는지 잰다.
  const toLastCount = async () => { let n = 0; for (; n < 12 && nextBtn() && !/^(이어서 하기|연결 시작하기)$/.test(nextBtn().textContent.trim()); n++) { nextBtn().click(); await sleep(10); } return n; };
  // S1 — 넘길 때마다 장을 남긴다(모아서)
  {
    const IT = fresh();
    IT.openIntroTour({ finishLabel: "이어서 하기" }); await sleep(40);
    const p0 = posts("/api/ui/me/liv-profile").length;
    nextBtn().click(); await sleep(10); nextBtn().click(); await sleep(600);
    R.s1 = { saved: posts("/api/ui/me/liv-profile").slice(p0) };
    R.s1.total = 2 + await toLastCount();   // 처음 장에서 마지막 장까지 누른 수
    await sleep(600); nextBtn().click(); await sleep(40);
  }
  // S2 — startAt
  {
    let IT = fresh();
    IT.openIntroTour({ startAt: 3 }); await sleep(40);
    R.s2 = { at3: await toLastCount() };
    nextBtn().click(); await sleep(40);
    R.s2.bad = [];
    for (const bad of [-1, 99, 1.5]) { IT = fresh(); IT.openIntroTour({ startAt: bad }); await sleep(40); R.s2.bad.push(await toLastCount()); nextBtn().click(); await sleep(40); }
  }
  // S3 — closeIntroTour
  {
    const IT = fresh();
    IT.closeIntroTour();   // 떠 있지 않다 — 아무 일 없다
    let done = 0; const subs = new Set();
    IT.openIntroTour({ finishLabel: "이어서 하기", line: { now: () => ({ kind: "run", text: "1/4 앱 설치 · 앱을 내려받고 있어요" }), subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; } }, onDone: () => { done++; } });
    await sleep(40);
    nextBtn().click(); await sleep(10);
    const p0 = posts("/api/ui/me/liv-profile").length;
    IT.closeIntroTour(); await sleep(5);
    R.s3 = { now: posts("/api/ui/me/liv-profile").slice(p0), open: !!tour(), done, subs: subs.size, chip: !!chip() };
    await sleep(600);
    R.s3.later = posts("/api/ui/me/liv-profile").slice(p0);
  }
  // S4 — 앱 · 아직 안 본 사람 · 보던 장 2
  {
    location.hash = "#/welcome";
    liv = { intro_step: 2 };
    const B = mkBridge(); window.livelyDesktop = { computer: B.api };
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    R.s4 = { tour: !!tour(), left: await toLastCount() };
    if (nextBtn()) nextBtn().click(); await sleep(40);
    delete window.livelyDesktop;
  }
  // C1 — 앱 · 이미 본 사람 · 준비가 돈다
  {
    location.hash = "#/welcome";
    liv = { intro_seen_at: "2026-12-12T00:00:00Z" };
    const B = mkBridge(); window.livelyDesktop = { computer: B.api };
    B.prog("cli", "라이블리 명령어 설치 — 완료");   // 지난번 것 — 듣기 전이라 안 닿는다
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    B.prog("cli", "라이블리 명령어 설치 — 완료"); B.change(null);   // 시작 전 «끝남» 처럼 보이는 알림
    await sleep(30);
    R.c1 = { tour: !!tour(), chipNode: !!chip(), shownBefore: shown(chip()), listening: B.n() };
    B.change("tool-install"); B.prog("cli", "라이블리 명령어 설치 — 진행 중"); await sleep(30);
    R.c1.run = { shown: shown(chip()), text: chip() && chip().querySelector(".it-prep-t").textContent.trim(), kind: chip() && chip().dataset.kind };
    B.prog("cli", "라이블리 명령어 설치 — 완료"); B.prog("workroot", "작업 폴더 등록 — 완료"); B.prog("node", "웹에서 이 컴퓨터 쓰기 켜기 — 완료"); B.change(null); await sleep(30);
    R.c1.done = { shown: shown(chip()), kind: chip() && chip().dataset.kind };
    await sleep(4300);
    R.c1.after = { chip: !!chip(), listening: B.n() };
    delete window.livelyDesktop;
  }
  // C2 — 앱 · 이미 본 사람 · 준비가 시작되지 않는다
  {
    liv = { intro_seen_at: "2026-12-12T00:00:00Z" };
    const B = mkBridge(); window.livelyDesktop = { computer: B.api };
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    R.c2 = { tour: !!tour(), shownEarly: shown(chip()), listeningEarly: B.n() };
    await sleep(121000);
    R.c2.after = { chip: !!chip(), listening: B.n() };
    delete window.livelyDesktop;
  }
  // C3 — 앱 · 아직 안 본 사람
  {
    liv = {};
    const B = mkBridge(); window.livelyDesktop = { computer: B.api };
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    R.c3 = { tour: !!tour() };
    await toLast();
    R.c3.last = nextBtn() && nextBtn().textContent.trim();
    if (nextBtn()) nextBtn().click(); await sleep(40);
    delete window.livelyDesktop;
  }
  const fnote = () => { const n = document.querySelector(".it-tour .it-fnote"); return n && !n.hidden ? { text: n.textContent.trim(), kind: n.dataset.kind } : null; };
  const gateOf = () => ({ label: nextBtn() && nextBtn().textContent.trim(), disabled: !!(nextBtn() && nextBtn().disabled), note: fnote(), text: lineText(), kind: line() && line().dataset.kind, shown: shown(line()), aside: aside(), bar: bar(), chip: !!chip() });
  // G1 — 앱 · 아직 안 본 사람 · 준비가 돈다
  {
    location.hash = "#/welcome"; liv = {};
    const B = mkBridge(); window.livelyDesktop = { computer: B.api };
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    B.change("tool-install"); B.prog("cli", "라이블리 명령어 설치 · 로그인 저장 — 진행 중"); await sleep(30);
    R.g1 = { first: gateOf(), inCardFoot: !!line() && line().parentElement === document.querySelector(".it-tour .sg-card") };
    await toLast();
    R.g1.last = gateOf();
    const p0 = posts("/api/ui/me/liv-profile").filter((b) => b.intro_seen).length;
    nextBtn().click(); await sleep(40);
    R.g1.afterClick = { open: !!tour(), seen: posts("/api/ui/me/liv-profile").filter((b) => b.intro_seen).length - p0 };
    B.prog("cli", "라이블리 명령어 설치 · 로그인 저장 — 완료"); B.prog("workroot", "작업 폴더 등록 · ~/lively — 진행 중"); await sleep(30);
    R.g1.step2 = gateOf();
    B.prog("workroot", "작업 폴더 등록 · ~/lively — 완료"); B.prog("node", "웹에서 이 컴퓨터 쓰기 켜기 — 진행 중"); await sleep(30);
    R.g1.step3 = gateOf();
    B.prog("node", "웹에서 이 컴퓨터 쓰기 켜기 — 완료"); B.change(null); await sleep(30);
    R.g1.done = gateOf();
    nextBtn().click(); await sleep(60);
    R.g1.closed = { open: !!tour(), seen: posts("/api/ui/me/liv-profile").filter((b) => b.intro_seen).length - p0, chip: !!chip(), listening: B.n() };
    delete window.livelyDesktop;
  }
  // G2 — 실패
  {
    location.hash = "#/welcome"; liv = {};
    const B = mkBridge(); window.livelyDesktop = { computer: B.api };
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    B.change("tool-install"); B.prog("cli", "라이블리 명령어 설치 · 로그인 저장 — 완료"); B.prog("workroot", "작업 폴더 등록 — 진행 중"); await sleep(20);
    await toLast();
    R.g2 = { before: gateOf() };
    B.prog("workroot", "작업 폴더 등록 — 실패: 폴더를 만들지 못했습니다"); await sleep(20);
    R.g2.failed = gateOf();
    B.change(null); await sleep(20);
    nextBtn().click(); await sleep(60);
    R.g2.closed = { open: !!tour(), chip: !!chip(), listening: B.n() };
    delete window.livelyDesktop;
  }
  // G3 — 진행을 못 읽는 옛 앱
  {
    location.hash = "#/welcome"; liv = {};
    window.livelyDesktop = {};
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    await toLast();
    R.g3 = { tour: !!tour(), ...gateOf() };
    if (nextBtn()) nextBtn().click(); await sleep(40);
    R.g3.closed = !tour();
    delete window.livelyDesktop;
  }
  // G4 — 준비할 것이 없다
  {
    location.hash = "#/welcome"; liv = {};
    const B = mkBridge(); window.livelyDesktop = { computer: B.api };
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    await toLast();
    R.g4 = gateOf();
    nextBtn().click(); await sleep(40);
    R.g4.closed = !tour(); R.g4.listening = B.n();
    delete window.livelyDesktop;
  }
  // G5 — 너무 오래
  {
    location.hash = "#/welcome"; liv = {};
    const B = mkBridge(); window.livelyDesktop = { computer: B.api };
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    B.change("tool-install"); B.prog("cli", "라이블리 명령어 설치 · 로그인 저장 — 진행 중"); await sleep(20);
    await toLast();
    R.g5 = { before: gateOf() };
    await sleep(9 * 60000);
    R.g5.at9 = gateOf().disabled;
    await sleep(61500);
    R.g5.after = gateOf();
    nextBtn().click(); await sleep(60);
    R.g5.closed = { open: !!tour(), chip: !!chip(), chipText: chip() && chip().querySelector(".it-prep-t").textContent.trim(), listening: B.n() };
    if (chip()) { B.prog("cli", "라이블리 명령어 설치 · 로그인 저장 — 실패: x"); await sleep(20); const x = document.querySelector(".it-chip-x"); if (x) x.click(); await sleep(20); }
    delete window.livelyDesktop;
  }
  // C4 — 브라우저
  {
    liv = {};
    const g0 = gets("/api/ui/me/liv-profile");
    const IT = fresh();
    await IT.maybeOpenIntroTour(); await sleep(60);
    R.c4 = { tour: !!tour(), chip: !!chip(), asked: gets("/api/ui/me/liv-profile") - g0 };
  }
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "intro-tour-", virtualTimeBudget: 1200000, timeoutMs: 240000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);

t("T1 ★ 웹 — 아래 줄은 바깥에서 준 글 · 표시 그대로, 알림이 오면 바뀐다 · 앱의 준비를 듣지 않는다", () => {
  assert.equal(R.t1.open, true, "카드가 서지 않았다"); assert.equal(R.t1.first, "다음");
  assert.equal(R.t1.shown, true, "★ 받는 동안의 줄이 보이지 않는다"); assert.equal(R.t1.text, "1/4 앱 설치 · 앱을 내려받고 있어요"); assert.equal(R.t1.kind, "run");
  //  2026-12-12 원준 «다 끝나기 전에 넘기면 안 될 것 같은 느낌» · «바가 중간에 끼어든 느낌»
  assert.match(R.t1.aside, /뒤에서 진행/, "★ 카드와 따로 뒤에서 돈다는 덧말이 없다"); assert.match(R.t1.aside, /넘겨도/);
  assert.deepEqual(R.t1.bar, ["now", "todo", "todo", "todo"], "걸음 막대가 1/4 를 말하지 않는다");
  assert.equal(R.t1.inCardFoot, true, "★ 준비 줄이 카드 맨 아래 띠가 아니다(글과 단추 사이에 끼어 있다)");
  assert.equal(R.t1.text2, "1/4 앱 설치 · 다운로드 목록에서 Lively-Setup 파일을 열어 주세요", "알림이 와도 줄이 그대로다"); assert.equal(R.t1.kind2, "info");
  assert.match(R.t1.aside2, /뒤에서 진행/, "사람이 할 일이 남았는데 덧말이 사라졌다");
  assert.equal(R.t1.bridge, 0, "★ 웹 판인데 앱의 준비를 듣는다"); assert.equal(R.t1.subs, 1, "줄 알림을 듣지 않는다");
});
t("T2 ★ 웹 — 마지막 단추는 이어서 하기 · 끝까지 넘기면 표식 1번 · onDone 1번 · 카드가 걷히고 구석 줄을 남기지 않는다", () => {
  assert.equal(R.t2.last, "이어서 하기", "★ 마지막 단추가 준 이름이 아니다(웹에서 연결 시작하기는 맞지 않는다)");
  assert.deepEqual(R.t2.seen, [{ intro_seen: true }], "끝까지 넘겼는데 표식을 남기지 않았다 — 앱에서 또 뜬다");
  assert.equal(R.t2.done, 1); assert.equal(R.t2.open, false, "카드가 걷히지 않았다"); assert.equal(R.t2.chip, false, "웹 판인데 구석 줄을 남겼다");
  assert.equal(R.t2.subs, 0, "걷힌 뒤에도 줄 알림을 듣는다"); assert.equal(R.t2.bridge, 0);
});
t("T3 이름을 안 주면 마지막 단추는 연결 시작하기(앱 · 회귀)", () => {
  assert.equal(R.t3.last, "연결 시작하기");
});
t("C1 ★ 앱 · 이미 본 사람 — 카드는 안 뜨고, 준비가 돌 때만 구석 줄이 보인다 · 끝나면 4초 뒤 걷히며 듣기를 놓는다", () => {
  assert.equal(R.c1.tour, false, "이미 본 사람에게 카드가 또 떴다");
  assert.equal(R.c1.chipNode, true, "★ 웹에서 카드를 본 사람은 앱의 준비를 볼 길이 없다(구석 줄이 없다)");
  assert.equal(R.c1.shownBefore, false, "준비가 시작되기 전인데 구석 줄을 보인다(지난번 끝난 준비를 말한다)");
  assert.ok(R.c1.listening > 0, "준비를 듣고 있지 않다");
  assert.equal(R.c1.run.shown, true, "준비가 도는데 구석 줄이 숨었다"); assert.equal(R.c1.run.kind, "run"); assert.match(R.c1.run.text, /1\/3 라이블리 명령어 설치/, "★ 번호가 이 컴퓨터 준비의 걸음(1/3~3/3)이 아니다");
  assert.equal(R.c1.done.shown, true); assert.equal(R.c1.done.kind, "done");
  assert.equal(R.c1.after.chip, false, "끝난 뒤 걷히지 않았다"); assert.equal(R.c1.after.listening, 0, "걷힌 뒤에도 듣는다");
});
t("S1 ★ 넘길 때마다 지금 장을 남긴다 — 모아서 마지막 장 한 번 · 다 본 표식 없음", () => {
  assert.deepEqual(R.s1.saved, [{ intro_step: 2 }], `남긴 것: ${JSON.stringify(R.s1.saved)}`);
  assert.ok(R.s1.total >= 4, `장 수가 너무 적다: ${R.s1.total}`);
});
t("S2 startAt — 그 장부터 연다 · 범위 밖이면 처음 장", () => {
  assert.equal(R.s2.at3, R.s1.total - 3, "★ 3번째 장부터 열지 않았다");
  assert.deepEqual(R.s2.bad, [R.s1.total, R.s1.total, R.s1.total], "범위 밖 장 번호를 처음 장으로 고치지 않았다");
});
t("S3 ★ closeIntroTour — 걷고 지금 장을 곧바로 남긴다 · 다 본 표식 · onDone 없음", () => {
  assert.deepEqual(R.s3.now, [{ intro_step: 1 }], "★ 걷으면서 지금 장을 곧바로 남기지 않았다 — 앱이 처음 장부터 연다");
  assert.equal(R.s3.open, false, "카드가 걷히지 않았다"); assert.equal(R.s3.done, 0, "걷었는데 다 본 것으로 처리했다"); assert.equal(R.s3.subs, 0, "걷힌 뒤에도 줄 알림을 듣는다");
  assert.equal(R.s3.chip, false);
  assert.deepEqual(R.s3.later, [{ intro_step: 1 }], "모아 두던 저장이 뒤늦게 또 나갔다");
});
t("S4 ★ 앱 · 아직 안 본 사람 · 보던 장 2 — 그 장부터 연다", () => {
  assert.equal(R.s4.tour, true); assert.equal(R.s4.left, R.s1.total - 2, "★ 웹에서 보던 장을 잇지 않고 처음 장부터 연다");
});
t("C2 앱 · 이미 본 사람 · 준비가 시작되지 않는다 — 숨긴 채 기다리다 한도 뒤 놓는다", () => {
  assert.equal(R.c2.tour, false); assert.equal(R.c2.shownEarly, false); assert.ok(R.c2.listeningEarly > 0, "기다리지 않고 곧바로 놓았다(늦게 시작하는 준비를 못 본다)");
  assert.equal(R.c2.after.chip, false, "한도가 지났는데 구석 줄 틀이 남았다"); assert.equal(R.c2.after.listening, 0, "한도가 지났는데 계속 듣는다");
});
t("C3 앱 · 아직 안 본 사람 — 카드가 뜬다 · 마지막 단추는 연결 시작하기(회귀)", () => {
  assert.equal(R.c3.tour, true); assert.equal(R.c3.last, "연결 시작하기");
});
t("G1 ★ 앱 · 준비 중 — 진행은 카드 안 1/3~3/3 · 끝나기 전엔 [연결 시작하기] 가 막히고, 끝나면 저절로 열린다", () => {
  const g = R.g1;
  assert.equal(g.first.shown, true, "★ 진행 띠가 카드 안에 안 보인다"); assert.equal(g.inCardFoot, true, "진행 띠가 카드 안이 아니다");
  assert.match(g.first.text, /1\/3 라이블리 명령어 설치/); assert.deepEqual(g.first.bar, ["now", "todo", "todo"], "걸음 막대가 1/3 을 말하지 않는다");
  assert.equal(g.first.chip, false, "★ 카드가 떠 있는데 오른쪽 아래 구석 줄이 함께 뜬다");
  assert.equal(g.first.label, "다음"); assert.equal(g.first.disabled, false, "앞 장에서 [다음] 이 막혔다 — 기다리는 동안 소개를 넘길 수 있어야 한다");
  assert.match(g.first.aside, /넘겨/); assert.ok(!/소개와 별개로/.test(g.first.aside), "옛 덧말(카드와 따로 돈다)이 남았다");
  assert.equal(g.last.label, "연결 시작하기"); assert.equal(g.last.disabled, true, "★ 준비 중인데 [연결 시작하기] 가 눌린다");
  assert.deepEqual(g.last.note, { text: "컴퓨터 준비가 끝나면 시작할 수 있어요 · 1/3 라이블리 명령어 설치 중", kind: "wait" });
  assert.equal(g.last.aside, "", "마지막 장에서 덧말이 단추 아래 말과 겹친다");
  assert.deepEqual(g.afterClick, { open: true, seen: 0 }, "★ 막힌 단추를 눌렀는데 카드가 닫히거나 표식을 남겼다");
  assert.match(g.step2.text, /2\/3 작업 폴더 등록/); assert.equal(g.step2.disabled, true); assert.match(g.step2.note.text, /2\/3 작업 폴더 등록 중$/); assert.deepEqual(g.step2.bar, ["done", "now", "todo"]);
  assert.match(g.step3.text, /3\/3 웹에서 이 컴퓨터 쓰기 켜기/); assert.equal(g.step3.disabled, true); assert.match(g.step3.note.text, /3\/3 웹에서 이 컴퓨터 쓰기를 켜는 중$/);
  assert.equal(g.done.disabled, false, "★ 준비가 끝났는데 단추가 열리지 않는다"); assert.deepEqual(g.done.note, { text: "준비 완료", kind: "ready" });
  assert.equal(g.done.kind, "done"); assert.deepEqual(g.done.bar, ["done", "done", "done"]);
  assert.deepEqual(g.closed, { open: false, seen: 1, chip: false, listening: 0 }, "닫힘 · 표식 1번 · 구석 줄 없음 · 듣기를 놓음");
});
t("G2 ★ 앱 · 실패 — 가두지 않는다 · 카드 안에서 실패와 다시 할 곳을 말한다 · 구석 줄 없음", () => {
  assert.equal(R.g2.before.disabled, true);
  const f = R.g2.failed;
  assert.equal(f.disabled, false, "★ 준비가 실패했는데 [연결 시작하기] 가 막혀 있다 — 사람이 갇힌다");
  assert.equal(f.kind, "fail"); assert.match(f.text, /마치지 못했어요 · 작업 폴더 등록/); assert.match(f.aside, /내 프로필 › 내 컴퓨터에서 다시 할 수 있어요/);
  assert.equal(f.note.kind, "failed"); assert.match(f.note.text, /연결은 시작할 수 있어요/); assert.equal(f.chip, false);
  assert.deepEqual(R.g2.closed, { open: false, chip: false, listening: 0 }, "실패를 카드에서 보였는데 닫은 뒤 구석 줄을 또 남겼다");
});
t("G3 진행을 못 읽는 옛 앱 — 카드는 뜨고 단추는 열려 있다", () => {
  assert.equal(R.g3.tour, true); assert.equal(R.g3.label, "연결 시작하기"); assert.equal(R.g3.disabled, false, "★ 진행을 못 읽는데 막았다 — 영영 못 넘어간다");
  assert.equal(R.g3.note, null); assert.equal(R.g3.closed, true);
});
t("G4 준비할 것이 없다 — 단추는 열려 있다", () => {
  assert.equal(R.g4.disabled, false); assert.equal(R.g4.note, null); assert.equal(R.g4.shown, false); assert.equal(R.g4.closed, true); assert.equal(R.g4.listening, 0);
});
t("G5 ★ 너무 오래(10분) — 단추를 열어 주고, 닫으면 아직 도는 준비를 구석 줄로 남긴다", () => {
  assert.equal(R.g5.before.disabled, true); assert.equal(R.g5.at9, true, "한도 전에 열렸다");
  assert.equal(R.g5.after.disabled, false, "★ 10분이 지나도 막혀 있다 — 멈춘 준비에 갇힌다"); assert.equal(R.g5.after.note.kind, "late");
  assert.equal(R.g5.closed.open, false); assert.equal(R.g5.closed.chip, true, "아직 도는 준비를 닫은 뒤 볼 길이 없다"); assert.match(R.g5.closed.chipText || "", /1\/3/);
});
t("C4 브라우저 — 처음 설정에서 아무것도 띄우지 않는다(카드는 앱 받기 화면이 띄운다)", () => {
  assert.equal(R.c4.tour, false); assert.equal(R.c4.chip, false); assert.equal(R.c4.asked, 0, "브라우저에서 프로필을 물었다");
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
