#!/usr/bin/env node
// #5965 앱 문 — 워크스페이스 홈 위의 모달(web/v2/app-gate.ts)이 실제로 하는 일. 헤드리스 크롬에서 돌린다.
//
//  판정(무엇을 띄울까)은 app-gate-rules.test.mjs 가 표로 본다. 여기는 그 판정대로 세운 모달의 **부작용**을 잰다 —
//  뒤 화면을 잠갔나 · 어떤 요청이 나갔나 · 받기 주소가 열렸나 · 어디로 보냈나. 문구는 단언하지 않는다(장면은 data-step 으로 본다).
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//   M1  브라우저 잠금 — 뒤 화면 잠금을 건다 · 모달이 선다 · Esc 와 바깥 누르기로 닫히지 않는다 · 걸음 점 4개(지금 걸음 하나)
//   M2  초대 [건너뛰기] → 앱 받기 · 그 자리를 서버에 남긴다(gate.step=get)
//   M3  초대 보내기 — 모양이 아닌 주소가 섞이면 한 건도 보내지 않는다 / 고치면 주소마다 초대 요청 1회(워크스페이스 id · 구성원 역할)
//       보낸 뒤 — 주 단추는 하나(오른쪽 끝) · 누르면 또 보내지 않고 앱 받기로 간다
//   M3b 개인 워크스페이스의 첫 초대 — 확인창이 뜨고, 그만두면 보내지 않는다
//   M3c ★ 초대 칸은 한 줄 칩 칸이다(#6173 «너무 넓고 광활한 텍스트 입력칸이라 감이 안 옴») — 큰 글 상자 없음 · 낮다 · 커서가 칸에 · Enter 를 알려 주는 한 줄 ·
//       Enter · 쉼표로 칩 하나 · 적는 중인 조각은 칸에 남는다 · 여러 주소 붙여 넣기는 한꺼번에 칩(모양 아니면 빨간 칩 + 그 주소를 말한다) · 중복은 한 번 ·
//       내 주소는 회색 칩 · 빈 칸의 Backspace 는 마지막 칩을 뺀다 · × 로 뺀다 · 보내면 ok 칩마다 한 번(종전 요청 그대로) · 보낸 칩은 걷힌다
//   M4  ★ [앱 받기] 를 눌러야 받는 중으로 간다 — 맥은 계정 서버 중계로 한 번 받고(원본 받기는 부르지 않는다) 자리(recv)가 남는다.
//       ★ 받은 양을 물어 퍼센트로 그리고(내림), 다 받으면 100% 를 잠깐 보인 뒤 **스스로** 설치 안내(그림)로 간다(2026-12-12 원준 «감지를 못하고 계속 받는 중»)
//   M4d 맥 · 중계 주소가 없다(옛 계정 서버) — 원본에서 받는다. 끝을 모른다: 고리가 돌지 않고 받기 그림 · [다음] 이 앞에 선다 → 설치 안내
//   M4x 맥 · 계정 서버가 원본으로 돌려보냈다(direct — 계정 로그인 없음 등) — 끝을 모르는 얼굴이 되고 더 묻지 않는다
//   M4s 맥 · 받다가 끊겼다(aborted) — 멈춤 · [다시 받기] 가 앞에 선다 · 누르면 새 번호로 한 번 더 중계
//   M4win ★ 윈도우(설치 도우미 90KB) — 누르면 받는 중 고리 없이 **곧장** 설치 안내(«다운로드 완료» 그림)로 가서 그 자리를 한 번 남긴다(#6173) /
//       설치 안내의 [다시 받기] 는 받기를 한 번 더 시작하고 설치 안내에 그대로 선다(고리를 거치지 않는다)
//   M4k 새로고침 — 이 탭이 누른 받기가 남아 있으면 받는 화면을 잇는다(윈도우: 받는 중 장면이 없다 — 곧장 설치 안내 / 맥: 같은 번호로 다시 묻는다)
//   M4u ★ 받는 동안 파일 올리기 — 고르면 올리기 요청이 나가고, 고른 수를 자리에 남긴다. 다 올라가면 «끝» 을 자리와 프로필에 남긴다
//   M5  설치 안내 — 맥: 다 받은 표시 + «설치 창» 그림 하나 + 걸음 2줄(이 운영체제의 설치 파일을 말한다) · 단추 하나 + [다시 받기] 링크. [라이블리 열기] → 자리 저장(handoff) · **바로 여는 주소** 로 보낸다(«앱에서 열기» 화면이 아니다) · 잠금은 그대로
//       ★ [라이블리 열기] 는 주 단추(파란 상자)가 아니다 — 설치 전에 그것부터 누르게 된다(2026-12-12 원준). 초점은 제목에(그 단추에 파란 초점 테두리를 두르지 않는다)
//   M5c ★ 그 그림의 앱 아이콘은 실제 라이블리 아이콘이다(2026-12-08 원준 «지금은 그냥 파란 배경에 하얀 L») — 초록 바탕(--mint) · 흰 고리 하나 · 글자 «L» 없음
//   M5w ★ 윈도우 — 다 받은 표시 + 걸음 3줄 · 1째 걸음 안에 «다운로드 목록» 그림(받은 Lively-Setup 파일) · 2째 걸음 안에 «설치 도우미» 창 그림(약 100MB 를 더 받는다 · #6173) ·
//       맥의 말(.dmg · Applications)이 없다 · 주 단추 없음
//   M5l 그 밖(리눅스) — 받는 곳 페이지를 열었을 뿐이라 다 받은 표시도 그림도 없다
//
//  N. 받는 동안의 소개 카드(#6066 · 2026-12-12 원준 «다운 받는 도중에 우리 그 모달 보여주려 했었는데» — 12-07 흐름 «다운로드 중 라이블리 소개 → 이어서 하기»)
//   N1 ★ (맥 · 중계) [앱 받기] → 받는 화면에 들어서면 아직 안 본 사람에게 카드를 한 번 띄운다 · 마지막 단추는 «이어서 하기» · 카드 아래 줄은 «앱 설치 … 퍼센트»(걸음 번호 없음 · #6173)
//   N2 ★ 카드가 떠 있는 동안 이 화면은 초점 · Tab 을 가져가지 않는다. 다 받으면 줄이 «다 받았어요» 로 바뀌고, 카드를 표식 없이 걷고(close 1 · onDone 0)
//       설치 안내(그림)가 서며 초점이 제목으로 온다 — 카드 밑에서 넘어가면 그림이 가려진다(2026-12-12 원준 «다 받았으면 그 그림이 뜨게»)
//   N3 [다시 받기] 로 받는 화면에 다시 와도 카드는 또 뜨지 않는다(묻지도 않는다)
//   Nw ★ 윈도우(도우미 — 누르자마자 받아진다) — 카드를 띄우지 않는다(띄웠다 곧 걷으면 깜빡일 뿐) · 곧 설치 안내
//   N4 이미 본 사람(due=false) · 프로필을 못 읽음(due 가 실패) — 띄우지 않고 받는 화면이 그대로 초점을 잡는다
//   N5 설치 안내에서 이어 연 판(받기가 없다) — 묻지 않는다(카드는 앱이 띄운다)
//   N6 맥 · 중계 없음(끝을 모른다) — 줄은 표시 없는 안내(info) · 걷히면 설치 안내로
//   N7 아직 받는 중에 걷혔다 — 받는 화면에 남아 초점을 잡고, 다 받으면 저절로 설치 안내로
//   N8 ★ 카드를 보는 중에 앱이 열렸다(#6152) — 카드를 표식 없이 걷고(close 1회 · onDone 은 부르지 않는다) «앱에서 열렸어요» 가 선다
//       ★ 한 겹: 줄마다 테두리 · 그림자 · 바탕이 없다(모달 안의 모달)
//   M5o 옛 계정 서버(바로 여는 주소 없음) — 종전 «앱에서 열기» 화면으로 보낸다
//   M5n 여는 주소가 하나도 없다 — 단추가 꺼져 있고 눌러도 보내지 않는다
//   M6  앱에서 이어 하기 — [다시 열기] 는 한 번 더 보낸다 · [설치 방법 다시 보기] 는 설치 안내로 되돌아간다
//   M7  받는 중에 나갔다가 다른 탭에서 이어 열었다(이 탭이 시작한 받기가 없다) — 설치 안내부터 선다
//   M8  ★ 앱으로 들어온 것을 보면 «앱에서 열렸어요» 로 바뀐다 — 스스로 풀리지 않는다(앱에서 쓰게 한다). [브라우저에서 계속 쓰기] 를 눌러야 풀린다
//       아직 대기면 그대로 · 열린 얼굴에는 [탭 닫기] 와 [브라우저에서 계속 사용] 둘
//   M8c ★ 열린 뒤 아무것도 안 누르면 정한 시간 뒤 이 탭을 닫는다(window.close 1회) — 브라우저가 막아 남아 있으면 [탭 닫기] 가 꺼진다
//   M8u ★ 올리는 중에 열렸다 — 세지 않고 닫지 않는다([탭 닫기] 꺼짐) · 다 올라가면 그때부터 세서 닫는다
//   M9  초대할 수 없는 사람 — 걸음 점 3개(초대 없음)
//   M11 ★ 앱 받기 얼굴의 [브라우저에서 사용] — 모달이 사라지고 잠금이 풀린다 · 풀림 콜백 1회(까닭 web) · 이 탭에 표식 · 받기 0회 · 진행 저장 0회 · 어디로도 보내지 않는다
//   M11b 표식을 남길 수 없는 창(저장소가 던진다) — 그래도 풀린다(던지지 않는다)
//   M12 ★ 앱 받기 얼굴의 [앱 열기](이미 설치) — 받기 0회 · 자리 handoff 저장 · 바로 여는 주소로 1회 · 잠금은 그대로
//   M12n 여는 주소가 하나도 없다 — [앱 열기] 링크가 없다(브라우저 링크는 있다)
//   M13 ★ 표식이 있는 탭의 부팅 판정 — 없음 · 진행(welcome)을 묻지 않는다 / 표식을 지우면 다시 잠근다
//   M14 앱 여는 중 얼굴의 [브라우저에서 사용] — M11 과 같다
//   M15 ★ 모든 얼굴(초대 · 받기 · 받는 중 맥/윈도우 · 설치 맥/윈도우 · 여는 중 · 열림)의 글과 읽어 주는 이름에 겹화살괄호가 없다
//   M10 처음 설정을 더 나아간 사람의 자리 위에 얹는다(덮어쓰지 않는다)
//   P1  계정 체계가 없는 워크스페이스 — 문 상태를 묻지 않는다 → 없음
//   P2  브라우저 · 대기 · 관리자 → 잠금 · 초대
//   P3  문 상태 조회 실패 → 없음(잠그지 않는다)
//   P4  ★ 앱 — 처음 오는 사람이어도 모달이 없다 · 진행을 더 묻지 않는다
//   P5  앱 · 처음 아님 → 없음
//   P6  읽어 둔 문 상태 — 읽힌 답은 다시 묻지 않고 쓴다(중계 주소 포함) / «대상 아님» 으로 읽힌 답은 붙들지 않고 다시 묻는다
//  C. 부팅 덮개(#6173 «동료 초대 뜨기 바로 전에 잠깐 워크스페이스 반짝»)
//   C1 ★ 문이 설 수 있는 부팅이면 동기로 덮는다 — 불투명 · 화면 전체 · 모달과 같은 바탕 · 두 번 불러도 한 겹
//   C2 ★ 대기 — 판정 뒤에도 덮개는 모달이 설 때까지 남고, 모달이 서면 걷힌다(한 겹만 남는다)
//   C3 ★ 마침 — 판정이 나오면 곧 걷고 표식을 남긴다 → 다음 부팅은 덮지 않는다
//   C4 표식이 있는데 다시 대기 — 표식을 지운다(다음 부팅은 덮는다)
//   C5 ★ 못 읽음 — 걷는다(잠그지 않는다) · 모르는 것을 «잠그지 않음» 으로 적지 않고, 있던 표식도 지우지 않는다
//   C6 앱 안 · «브라우저에서 사용» 을 고른 탭 · 계정 체계 없음 — 덮지 않는다
//   C7 ★ 아무도 걷지 않아도 한도가 지나면 스스로 걷힌다   C8 ★ 계정 서버가 느리면 부팅 한도에서 걷힌다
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
  stdin: { contents: "export { startAppGate, planAppGate, appGateOnce, coverAppGate, dropAppGateCover } from './web/v2/app-gate.ts'; export { state } from './web/core.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "AG", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const WS = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "디자인팀" };
  const OPEN = "https://app.example.test/get-app?ws=" + WS.id;
  const LAUNCH = "https://app.example.test/app/open?ws=" + WS.id;
  const DL = { base: "https://app.example.test/dl/desktop", progress: "https://app.example.test/dl/progress" };   // 계정 서버의 받기 중계 — 맥이 쓴다
  //  운영체제는 맥으로 고정한다 — 시험을 도는 기계와 무관하게 같은 주소 · 같은 안내가 나와야 한다.
  const MAC = ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36", "MacIntel"];
  const WIN = ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36", "Win32"];
  let OS = MAC;
  Object.defineProperty(navigator, "userAgent", { get: () => OS[0] });
  Object.defineProperty(navigator, "platform", { get: () => OS[1] });
  //  파일 올리기는 XHR 로 나간다 — 가짜로 받아 적는다(곧 200).
  const puts = [];
  let putDelay = 30;   // 올리기 한 건이 걸리는 시간(ms) — 행이 «올리는 중» 을 길게 잡을 때 늘린다
  window.XMLHttpRequest = class {
    open(m, u) { this.m = m; this.u = String(u); }
    setRequestHeader() {}
    send() { puts.push(this.m + " " + new URL(this.u, location.href).pathname + new URL(this.u, location.href).search); setTimeout(() => { this.status = 200; this.responseText = "{}"; this.onload && this.onload(); }, putDelay); }
  };
  //  서버는 가짜 — 나간 요청을 적어 두고, 답은 행마다 갈아 끼운다.
  const calls = [];
  const srv = { gate: { state: "pending", open_url: OPEN, launch_url: LAUNCH, download: DL, workspace: WS, can_invite: true }, gateFail: false, progress: null, liv: {}, kind: "team", dl: null };
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
    calls.push({ p, post, body: post ? String(init.body || "") : "" });
    if (p === "/dl/progress") return J(srv.dl || { ok: true, state: "unknown", sent: 0, total: null });
    if (p === "/api/ui/me/app-gate") { if (srv.gateDelay) await sleep(srv.gateDelay); return srv.gateFail ? J({ error: "x" }, 502) : J(srv.gate); }
    if (p === "/api/ui/me/welcome") return J({ progress: srv.progress });
    if (p === "/api/ui/me/liv-profile" && !post) return J(srv.liv);
    if (p === "/api/ui/me/workspaces/people") return J({ kind_effective: srv.kind });
    if (p === "/api/ui/me/workspaces/invite") return J({ invite: srv.noMail ? { delivery: "link", url: "https://app.example.test/invite/abc" } : { delivery: "email" } });
    return J({ ok: true });
  };
  const posts = (p) => calls.filter((c) => c.post && c.p === p).map((c) => JSON.parse(c.body));
  const gets = (p) => calls.filter((c) => !c.post && c.p === p).length;
  localStorage.setItem("lively_ui_token", "t");
  //  받기 — 새 창을 여는 것과 링크를 누르는 것 둘 다 «받기 주소가 열렸다» 로 센다(실제로 받지는 않는다).
  let opened = 0;
  window.open = () => { opened++; return null; };
  let closeCalls = 0;
  window.close = () => { closeCalls++; };   // 닫지 않는다 — 브라우저가 막은 경우와 같다
  const oClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (!this.isConnected || !this.closest(".apg-back")) { opened++; return; } return oClick.call(this); };
  const AG = (new Function(document.getElementById("src").textContent + "\n;return AG;"))();
  AG.state.me = { email: "me@example.test", first_run: true, workspace: { kind: "team", hub_url: "https://app.example.test" } };

  const back = () => document.querySelector(".apg-back");
  const step = () => { const c = document.querySelector(".apg-card"); return c ? c.dataset.step : null; };
  const stepNames = () => Array.from(document.querySelectorAll(".apg-dots li")).length;
  //  얼굴마다 화면 글 + 읽어 주는 이름 · 자리표시자를 모아 둔다(M15).
  const faces = {};
  //  얼굴마다 올리기의 흔적(칸 · 고르기 단추 · 상태 줄 · 두 칸 틀)이 몇 개인가(G1 · G2 — 2026-12-10: 올리기는 앱의 처음 설정으로 갔다).
  const ups = {};
  const upN = () => document.querySelectorAll(".apg-card .apg-up, .apg-card .apg-up-drop, .apg-card .apg-up-stat, .apg-card [data-up], .apg-card .apg-two").length;
  const keep = (name) => { const c = document.querySelector(".apg-card"); if (c) ups[name] = upN(); if (c) faces[name] = c.textContent + " " + Array.from(c.querySelectorAll("[aria-label],[placeholder],[title]")).map((x) => (x.getAttribute("aria-label") || "") + (x.getAttribute("placeholder") || "") + (x.getAttribute("title") || "")).join(" "); };
  const gate = (o) => Object.assign({ state: "pending", open_url: OPEN, launch_url: LAUNCH, download: DL, workspace: WS, can_invite: true }, o || {});
  let cur = null;
  const start = (plan, o) => {
    if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } }
    const log = { lock: [], go: [], unlock: 0, why: [], dl: [], relay: [] };
    cur = AG.startAppGate(Object.assign({
      gate: gate(o && o.gate), plan,
      shell: { lock: (on) => log.lock.push(on) },
      go: (u) => log.go.push(u),
      download: () => log.dl.push(OS === WIN ? "win" : OS === MAC ? "mac" : "other"),
      relay: (u) => log.relay.push(u),
      progressEveryMs: 40,   // 받은 양을 다시 묻는 간격 — 시험은 짧게
      helperReadyMs: 300,   // 윈도우 설치 도우미를 «다 받았다» 로 보기까지 — 시험은 짧게
      doneAdvanceMs: 300,   // 다 받은 뒤 100% 를 보이는 시간 — 시험은 짧게
      closeAfterMs: 600000,
      launchWaitMs: 300,   // [라이블리 열기] 뒤 앱이 열린 기색을 기다리는 시간 — 시험은 짧게
      ...((o && o.opts) || {}),
      onUnlock: (why) => { log.unlock++; log.why.push(why); },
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
  R.m1 = { lock: log.lock.slice(), modal: !!back(), ariaModal: back() && back().getAttribute("aria-modal"), step: step(), steps: stepNames(), current: document.querySelectorAll('.apg-dots [aria-current="step"]').length };
  keep("invite");

  // M2 — 건너뛰기(두 단추 중 첫째)
  const n2 = posts("/api/ui/me/welcome/progress").length;
  acts()[0].click(); await sleep(30);
  R.m2 = { step: step(), saved: posts("/api/ui/me/welcome/progress").slice(n2) };

  // M3 — 초대 보내기(둘째 단추). 칸은 한 줄 칩 칸이다(#6173) — 적고(input) 보내면 남은 글까지 칩이 된 뒤 보낸다.
  log = start({ mode: "web-lock", step: "invite" }); await sleep(20);
  const chipIn = () => document.querySelector(".apg-card .apg-chip-in");
  const chips = () => Array.from(document.querySelectorAll(".apg-card .apg-chip")).map((c) => ({ email: c.querySelector(".apg-chip-t").textContent, kind: c.dataset.kind, bad: c.classList.contains("apg-chip-bad") }));
  const typeIn = (text) => { const i = chipIn(); i.value = text; i.dispatchEvent(new Event("input", { bubbles: true })); };
  const keyIn = (key) => { const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }); chipIn().dispatchEvent(ev); return ev.defaultPrevented; };
  const pasteIn = (text) => { const dt = new DataTransfer(); dt.setData("text/plain", text); const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }); chipIn().dispatchEvent(ev); return ev.defaultPrevented; };
  const clearChips = () => { let x; while ((x = document.querySelector(".apg-card .apg-chip-x"))) x.click(); };
  const boxText = () => chips().map((c) => c.email).join(",") + (chipIn() ? chipIn().value : "");
  const noteText = () => ((document.querySelector(".apg-card .apg-note") || {}).textContent || "").trim();
  typeIn("a@example.test, 김하나, b@example.test");
  acts()[1].click(); await sleep(40);
  R.m3 = { badSent: posts("/api/ui/me/workspaces/invite").length, stepAfterBad: step() };
  clearChips();
  typeIn("A@example.test, b@example.test me@example.test");   // 한 줄 칸이라 줄바꿈은 붙여 넣기로만 온다(M3c)
  acts()[1].click(); await sleep(80);
  R.m3.sent = posts("/api/ui/me/workspaces/invite");
  R.m3.stepAfter = step();
  R.m3.toast = Array.from(document.querySelectorAll("#toasts .toast, #toasts [data-sonner-toast], #toasts li")).map((x) => x.textContent.trim()).join(" | ") || (document.getElementById("toasts").textContent || "").trim();

  // M3d — 메일이 못 나간 주소가 있으면 초대에 남아 링크를 보인다 · [다음] 이 주 단추로 오른쪽 끝
  srv.noMail = true;
  log = start({ mode: "web-lock", step: "invite" }); await sleep(20);
  typeIn("d@example.test");
  acts()[1].click(); await sleep(80);
  R.m3d = { step: step(), rows: document.querySelectorAll(".apg-sent li").length, link: ((document.querySelector(".apg-sent .apg-link") || {}).textContent || "").trim(), box: boxText() };
  { const a = acts(); const last = a[a.length - 1]; R.m3d.after = { buttons: a.length, primaries: a.filter((x) => x.classList.contains("btn-primary")).length, lastIsPrimary: last.classList.contains("btn-primary") };
    const n3n = posts("/api/ui/me/workspaces/invite").length; last.click(); await sleep(40);
    R.m3d.after.step = step(); R.m3d.after.sentMore = posts("/api/ui/me/workspaces/invite").length - n3n; }
  srv.noMail = false;

  // M3b — 개인 워크스페이스: 확인창 → 그만두기
  srv.kind = "personal";
  log = start({ mode: "web-lock", step: "invite" }); await sleep(20);
  const n3b = posts("/api/ui/me/workspaces/invite").length;
  typeIn("c@example.test");
  acts()[1].click(); await sleep(60);
  R.m3b = { confirm: !!document.querySelector(".ov-confirm") };
  const cancel = document.querySelector(".ov-confirm-acts .btn-ghost"); if (cancel) cancel.click();
  await sleep(40);
  R.m3b.sent = posts("/api/ui/me/workspaces/invite").length - n3b;
  R.m3b.step = step(); R.m3b.confirmGone = !document.querySelector(".ov-confirm");
  srv.kind = "team";

  // M3c — 칩 칸 자체(#6173 «너무 넓고 광활한 텍스트 입력칸이라 감이 안 옴»)
  log = start({ mode: "web-lock", step: "invite" }); await sleep(20);
  { const field = document.querySelector(".apg-card .apg-chips");
    R.m3c = { textarea: document.querySelectorAll(".apg-card textarea").length, input: !!chipIn(), focusIn: document.activeElement === chipIn(),
      height: field ? Math.round(field.getBoundingClientRect().height) : null, hint: ((document.querySelector(".apg-card .apg-hint") || {}).textContent || "").trim(),
      placeholder0: chipIn() && chipIn().placeholder };
    chipIn().value = "x@example.test"; R.m3c.enterPrevented = keyIn("Enter");
    R.m3c.afterEnter = { chips: chips(), input: chipIn().value, placeholder: chipIn().placeholder };
    typeIn("y@example.test,"); R.m3c.afterComma = { chips: chips().map((c) => c.email), input: chipIn().value };
    typeIn("z@exa"); R.m3c.typing = { chips: chips().length, input: chipIn().value };
    chipIn().value = "";
    R.m3c.pastePrevented = pasteIn("p@example.test\nq@example.test; 잘못된주소");
    R.m3c.afterPaste = { chips: chips(), note: noteText() };
    chipIn().value = "X@EXAMPLE.TEST"; keyIn("Enter"); R.m3c.dup = chips().length;
    chipIn().value = "me@example.test"; keyIn("Enter"); R.m3c.self = { last: chips()[chips().length - 1], note: noteText() };
    R.m3c.backPrevented = keyIn("Backspace"); R.m3c.afterBack = chips().map((c) => c.email);
    const badX = Array.from(document.querySelectorAll(".apg-card .apg-chip")).find((c) => c.classList.contains("apg-chip-bad")).querySelector(".apg-chip-x");
    R.m3c.xLabel = badX.getAttribute("aria-label"); badX.click();
    R.m3c.afterX = { chips: chips().map((c) => c.email), note: noteText(), focusIn: document.activeElement === chipIn() };
    keep("invite-chips");
    const n = posts("/api/ui/me/workspaces/invite").length;
    acts()[1].click(); await sleep(120);
    R.m3c.sent = posts("/api/ui/me/workspaces/invite").slice(n).map((b) => b.email);
    R.m3c.step = step(); }

  // M4 — 앱 받기 → 받는 중(맥: 끝을 모른다)
  sessionStorage.clear();
  log = start({ mode: "web-lock", step: "get" }); await sleep(30);
  opened = 0;
  const items = () => Array.from(document.querySelectorAll(".apg-card .apg-next > li"));
  //  «모달 안의 모달» — 줄(li)과 그 안의 글 상자가 자기 테두리 · 그림자 · 바탕을 가지면 카드다(번호 동그라미는 뺀다).
  const boxed = () => Array.from(document.querySelectorAll(".apg-card .apg-next li, .apg-card .apg-next li > .apg-next-t, .apg-card .apg-art")).filter((x) => {
    const c = getComputedStyle(x);
    return c.boxShadow !== "none" || parseFloat(c.borderTopWidth) > 0 || parseFloat(c.borderLeftWidth) > 0 || (c.backgroundColor !== "rgba(0, 0, 0, 0)" && c.backgroundColor !== "transparent");
  }).length;
  const ring = () => document.querySelector(".apg-card .apg-ring");
  //  off = 큰 글자(퍼센트 · 멈춤)의 가운데가 고리 가운데에서 세로로 벗어난 양(px) · subGap = 아랫줄이 큰 글자 아래로 떨어진 양(px, 아랫줄이 비면 null).
  const face = () => {
    const r = ring(); if (!r) return null;
    const rb = r.getBoundingClientRect(), pb = r.querySelector(".apg-ring-pct").getBoundingClientRect(), sEl = r.querySelector(".apg-ring-sub"), sb = sEl.getBoundingClientRect();
    return { kind: r.dataset.face, now: r.getAttribute("aria-valuenow"), text: r.textContent.replace(/\s+/g, " ").trim(), sub: sEl.textContent,
      off: Math.round(((pb.top + pb.bottom) / 2 - (rb.top + rb.bottom) / 2) * 10) / 10, offX: Math.round(((pb.left + pb.right) / 2 - (rb.left + rb.right) / 2) * 10) / 10,
      subGap: sEl.textContent ? Math.round((sb.top - pb.bottom) * 10) / 10 : null, subIn: sb.bottom <= rb.bottom - 20 };
  };
  const say = () => ((document.querySelector(".apg-card .apg-dl-say") || {}).textContent || "").trim();
  const nextText = () => ((act("next") || {}).textContent || "").trim();
  const act = (name) => document.querySelector('.apg-card [data-act="' + name + '"]');
  const primaryAct = () => { const b = document.querySelector(".apg-acts .btn-primary"); return b ? b.dataset.act || null : null; };
  const press = (name) => { const b = act(name); if (b) b.click(); return !!b; };
  const relayCalls = () => calls.filter((c) => /^\/dl\//.test(c.p)).length;
  const spin = () => !!ring() && ring().classList.contains("apg-spin");
  R.m4 = { before: { step: step(), ring: !!ring(), buttons: acts().length } };
  keep("get");
  const n4 = posts("/api/ui/me/welcome/progress").length;
  srv.dl = null;
  acts()[0].click(); await sleep(150);
  R.m4.after = { step: step(), ring: !!ring(), upload: !!document.querySelector(".apg-card .apg-up .apg-up-drop"), buttons: acts().length,
    dl: log.dl.slice(), relayUrls: log.relay.slice(), legacyOpened: opened, asks: relayCalls(), saved: posts("/api/ui/me/welcome/progress").slice(n4).map((b) => b.state.gate), sceneSaved: posts("/api/ui/me/welcome/progress").slice(n4).map((b) => b.scene),
    face0: face(), spin: spin(), say: say() };
  srv.dl = { ok: true, state: "sending", sent: 52 * 1024 * 1024, total: 104 * 1024 * 1024 + 1 }; await sleep(150);
  R.m4.mid = { face: face(), spin: spin(), primary: primaryAct(), step: step() };
  keep("recv");
  srv.dl = { ok: true, state: "done", sent: 104 * 1024 * 1024, total: 104 * 1024 * 1024 }; await sleep(120);
  R.m4.done = { step: step(), face: step() === "recv" ? face() : null, spin: spin() };
  const asksAtDone = relayCalls();
  await sleep(450);   // 100% 를 보이는 시간(300ms)이 지났다
  R.m4.end = { step: step(), saved: posts("/api/ui/me/welcome/progress").slice(n4).map((b) => b.state.gate.step), asksAfter: relayCalls() - asksAtDone, art: (document.querySelector('.apg-card .apg-art') || { dataset: {} }).dataset.art || null };
  srv.dl = null;
  // M4d — 맥 · 중계 주소가 없다: 원본에서 받고 끝을 모른다
  sessionStorage.clear();
  log = start({ mode: "web-lock", step: "get" }, { gate: { download: null } }); await sleep(30);
  { const n = posts("/api/ui/me/welcome/progress").length, a0 = relayCalls();
    act("get").click(); await sleep(200);
    R.m4d = { step: step(), dl: log.dl.slice(), relay: log.relay.length, asks: relayCalls() - a0, face0: face(), spin: spin(),
      ico: !!ring() && !!ring().querySelector(".apg-ring-ico") && getComputedStyle(ring().querySelector(".apg-ring-ico")).display !== "none", primary: primaryAct(), say: say() };
    keep("recv-mac-blind");
    act("next").click(); await sleep(40);
    R.m4d.next = { step: step(), saved: posts("/api/ui/me/welcome/progress").slice(n).map((b) => b.state.gate.step) }; }
  // M4x — 맥 · 계정 서버가 원본으로 돌려보냈다
  sessionStorage.clear(); srv.dl = { ok: true, state: "direct", sent: 0, total: null };
  log = start({ mode: "web-lock", step: "get" }); await sleep(30);
  act("get").click(); await sleep(150);
  { const a0 = relayCalls(); await sleep(200);
    R.m4x = { step: step(), face: face(), spin: spin(), primary: primaryAct(), asksAfter: relayCalls() - a0 }; }
  // M4s — 맥 · 받다가 끊겼다
  sessionStorage.clear(); srv.dl = { ok: true, state: "aborted", sent: 9, total: 100 };
  log = start({ mode: "web-lock", step: "get" }); await sleep(30);
  act("get").click(); await sleep(150);
  R.m4s = { step: step(), face: face(), primary: primaryAct(), say: say(), relay: log.relay.length };
  srv.dl = null;
  act("again").click(); await sleep(60);
  R.m4s.again = { step: step(), relay: log.relay.slice() };
  srv.dl = null;

  // G1 — 받는 중 화면에는 올리기가 없다(2026-12-10).
  sessionStorage.clear();
  log = start({ mode: "web-lock", step: "get" }); await sleep(30);
  { const x0 = puts.length, n0 = posts("/api/ui/me/welcome/progress").length, l0 = posts("/api/ui/me/liv-profile").length, inputs0 = document.querySelectorAll('input[type="file"]').length;
    acts()[0].click(); await sleep(200);
    const card = document.querySelector(".apg-card");
    R.g1 = { step: step(), ring: !!ring(), ups: upN(), buttons: acts().map((b) => b.dataset.act), inputs: document.querySelectorAll('input[type="file"]').length - inputs0,
      width: Math.round(card.getBoundingClientRect().width), ringCentered: Math.abs((ring().getBoundingClientRect().left + ring().getBoundingClientRect().right) / 2 - (card.getBoundingClientRect().left + card.getBoundingClientRect().right) / 2) < 2,
      puts: puts.length - x0, marks: posts("/api/ui/me/liv-profile").length - l0, saves: posts("/api/ui/me/welcome/progress").slice(n0).map((b) => Object.keys(b.state).sort().join()) }; }

  // M4win — 윈도우: 설치 도우미 → 받는 중 고리 없이 곧장 설치 안내(«다운로드 완료» 그림 · #6173)
  OS = WIN; sessionStorage.clear();
  log = start({ mode: "web-lock", step: "get" }); await sleep(30);
  { const n = posts("/api/ui/me/welcome/progress").length, a0 = relayCalls(); opened = 0;
    act("get").click(); await sleep(0);
    R.m4win = { step: step(), ring: !!ring(), art: (document.querySelector('.apg-card .apg-art') || { dataset: {} }).dataset.art || null, dl: log.dl.slice(), relay: relayCalls() - a0 + log.relay.length, legacyOpened: opened };
    await sleep(600);
    R.m4win.end = { step: step(), saved: posts("/api/ui/me/welcome/progress").slice(n).map((b) => b.state.gate), dl: log.dl.length };
    act("again").click(); await sleep(60);
    R.m4win.again = { step: step(), dl: log.dl.length, ring: !!ring() }; }
  // M4k — 새로고침: 이 탭이 9초 전에 누른 받기가 있다
  sessionStorage.setItem("lively-apg-dl", JSON.stringify({ at: Date.now() - 9000 }));
  log = start({ mode: "web-lock", step: "recv" }); await sleep(0);
  R.m4k = { step0: step(), ring: !!ring(), dl: log.dl.length };
  await sleep(450);
  R.m4k.after = step();
  OS = MAC; sessionStorage.clear();
  //  맥 — 이 탭이 중계로 누른 받기가 남아 있다: 같은 번호로 다시 묻고, 다 받았으면 설치 안내로
  sessionStorage.setItem("lively-apg-dl", JSON.stringify({ at: Date.now() - 9000, pid: "pid_0123456789abcdef" }));
  srv.dl = { ok: true, state: "done", sent: 5, total: 5 };
  { const c0 = calls.length;
    log = start({ mode: "web-lock", step: "recv" }); await sleep(100);
    R.m4k.mac = { step0: step(), relay: log.relay.length, pids: calls.slice(c0).filter((c) => c.p === "/dl/progress").length };
    await sleep(450); R.m4k.mac.after = step(); }
  srv.dl = null; sessionStorage.clear();

  // N — 받는 동안의 소개 카드. 셸이 주는 intro 를 가짜로 — 카드 대신 단추 하나를 몸에 붙이고 그 단추가 초점을 잡는다.
  const introStub = (dueAns) => {
    const L = { asked: 0, opens: [], lines: [], node: null, x: null, closed: 0, done: 0 };
    L.opts = { intro: {
      due: () => { L.asked++; return dueAns === "fail" ? Promise.reject(new Error("x")) : Promise.resolve(dueAns); },
      open: (x) => {
        L.opens.push(x.finishLabel); L.x = x;
        const d = document.createElement("div"); d.className = "it-stub"; const b = document.createElement("button"); b.textContent = "카드"; d.appendChild(b);
        document.body.appendChild(d); b.focus(); L.node = d;
        x.line.subscribe(() => L.lines.push(x.line.now()));
        return true;
      },
      close: () => { L.closed++; if (L.node) L.node.remove(); L.node = null; },
    } };
    L.finish = () => { if (L.node) L.node.remove(); L.node = null; L.done++; L.x.onDone(); };
    L.inStub = () => !!document.activeElement && !!document.activeElement.closest(".it-stub");
    L.inGate = () => !!document.activeElement && !!document.activeElement.closest(".apg-back");
    return L;
  };
  const tab = () => { const ev = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(ev); return ev.defaultPrevented; };
  // N1 · N2 · N3 — 맥 · 중계(받은 양을 안다)
  OS = MAC; sessionStorage.clear(); srv.dl = { ok: true, state: "sending", sent: 30, total: 100 };
  let IN = introStub(true);
  log = start({ mode: "web-lock", step: "get" }, { opts: IN.opts }); await sleep(30);
  act("get").click(); await sleep(200);
  R.n1 = { step: step(), asked: IN.asked, opens: IN.opens.slice(), line: IN.x ? IN.x.line.now() : null, inStub: IN.inStub() };
  R.n2 = { tabPrevented: tab(), inStubAfterTab: IN.inStub() };
  srv.dl = { ok: true, state: "done", sent: 100, total: 100 }; await sleep(120);
  R.n2.mid = { step: step(), stub: !!IN.node, inStub: IN.inStub(), line: IN.x.line.now() };
  await sleep(450);   // 100% 를 보이는 시간(300ms) → 카드를 걷고 설치 안내로
  R.n2.after = { step: step(), closed: IN.closed, done: IN.done, stub: !!IN.node, focusTitle: !!document.activeElement && document.activeElement.id === "apg-title", kinds: IN.lines.map((l) => l.kind), texts: IN.lines.map((l) => l.text) };
  srv.dl = { ok: true, state: "sending", sent: 1, total: 100 };
  act("again").click(); await sleep(150);
  R.n3 = { againStep: step(), asked: IN.asked, opens: IN.opens.length, inGate: IN.inGate() };
  // Nw — 윈도우: 카드를 띄우지 않는다
  OS = WIN; sessionStorage.clear();
  IN = introStub(true);
  log = start({ mode: "web-lock", step: "get" }, { opts: IN.opts }); await sleep(30);
  act("get").click(); await sleep(120);
  R.nw = { step: step(), asked: IN.asked, opens: IN.opens.length, inGate: IN.inGate(), stub: !!document.querySelector(".it-stub") };
  await sleep(800);
  R.nw.after = step();
  OS = MAC;
  // N4 — 이미 본 사람 · 프로필 실패
  R.n4 = {};
  for (const ans of [false, "fail"]) {
    sessionStorage.clear();
    IN = introStub(ans);
    log = start({ mode: "web-lock", step: "get" }, { opts: IN.opts }); await sleep(30);
    act("get").click(); await sleep(120);
    R.n4[String(ans)] = { step: step(), asked: IN.asked, opens: IN.opens.length, inGate: IN.inGate() };
  }
  // N5 — 설치 안내에서 이어 연 판
  sessionStorage.clear();
  IN = introStub(true);
  log = start({ mode: "web-lock", step: "install" }, { opts: IN.opts }); await sleep(150);
  R.n5 = { step: step(), asked: IN.asked, opens: IN.opens.length };
  // N7 — 아직 받는 중에 걷혔다(맥 · 중계)
  sessionStorage.clear(); srv.dl = { ok: true, state: "sending", sent: 10, total: 100 };
  IN = introStub(true);
  log = start({ mode: "web-lock", step: "get" }, { opts: IN.opts }); await sleep(30);
  act("get").click(); await sleep(150);
  if (IN.x) IN.finish(); await sleep(60);
  R.n7 = { step: step(), inGate: IN.inGate() };
  srv.dl = { ok: true, state: "done", sent: 100, total: 100 };
  await sleep(600);
  R.n7.after = step(); R.n7.closed = IN.closed;
  // N6 — 맥 · 중계 없음(끝을 모른다)
  OS = MAC; sessionStorage.clear(); srv.dl = null;
  IN = introStub(true);
  log = start({ mode: "web-lock", step: "get" }, { gate: { download: null }, opts: IN.opts }); await sleep(30);
  act("get").click(); await sleep(200);
  R.n6 = { step: step(), opens: IN.opens.length, line: IN.x ? IN.x.line.now() : null };
  if (IN.x) IN.finish(); await sleep(30);
  R.n6.after = step();
  // N8 — 카드를 보는 중에 앱이 열렸다(맥 · 아직 받는 중)
  sessionStorage.clear(); srv.dl = { ok: true, state: "sending", sent: 10, total: 100 };
  IN = introStub(true);
  log = start({ mode: "web-lock", step: "get" }, { opts: IN.opts }); await sleep(30);
  act("get").click(); await sleep(150);
  R.n8 = { open0: !!IN.node };
  srv.gate = gate({ state: "done" });
  await sleep(8600);   // 문 상태는 8초마다 묻는다
  R.n8.after = { closed: IN.closed, done: IN.done, stub: !!IN.node, step: step(), modal: !!back() };
  if (cur) { cur.destroy(); cur = null; }
  srv.gate = gate(); sessionStorage.clear(); srv.dl = null;

  // M5 — 설치 안내 → [라이블리 앱 열기]
  log = start({ mode: "web-lock", step: "install" }); await sleep(30);
  const n5 = posts("/api/ui/me/welcome/progress").length;
  keep("install-mac");
  R.m5 = { before: { step: step(), items: items().length, text: items().map((x) => x.textContent).join(" | "), buttons: acts().length, boxed: boxed(), guide: !!document.querySelector(".apg-card .sg-root"),
    art: document.querySelectorAll('.apg-card .apg-art[data-art="dmg"] svg').length, again: !!act("again") && !act("again").closest(".apg-acts"),
    //  M5c — 그림 속 앱 아이콘: 고리가 있나 · 글자가 무엇인가 · 채움과 선이 어느 토큰의 색인가(토큰 값은 같은 문서에서 잰다)
    icon: (() => {
      const tok = (v) => { const p = document.createElement("span"); p.style.color = "var(" + v + ")"; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
      const app = document.querySelector(".apg-card .apg-art .apg-art-app"); const ring = document.querySelector(".apg-card .apg-art .apg-art-ring");
      return { rings: document.querySelectorAll(".apg-card .apg-art circle.apg-art-ring").length, texts: Array.from(document.querySelectorAll(".apg-card .apg-art text")).map((x) => x.textContent),
        fill: app ? getComputedStyle(app).fill : null, mint: tok("--mint"), blue: tok("--blue-fill"),
        stroke: ring ? getComputedStyle(ring).stroke : null, ringFill: ring ? getComputedStyle(ring).fill : null, onFill: tok("--on-fill") };
    })(),
    primary: primaryAct(), focus: document.activeElement && document.activeElement.dataset.act, go: log.go.slice(),
    mark: document.querySelectorAll(".apg-card .apg-done-mark").length, openGhost: !!act("open") && act("open").classList.contains("btn-ghost") && !act("open").classList.contains("btn-primary"),
    focusTitle: !!document.activeElement && document.activeElement.id === "apg-title" } };
  //  L1 — 누른 직후: 보냈고, 그 자리에 머물고, 단추는 죽어 있고, 자리는 아직 안 남겼다
  const openFace = () => { const b = act("open"); return b ? { disabled: b.disabled, text: b.textContent.trim() } : null; };
  const missText = () => ((document.querySelector(".apg-card .apg-miss") || {}).textContent || "").trim();
  act("open").click(); await sleep(40);
  R.l1 = { go: log.go.slice(), step: step(), btn: openFace(), saved: posts("/api/ui/me/welcome/progress").length - n5, miss: missText() };
  //  L5 — 기다리는 중에 또 누른다(죽은 단추라 눌리지 않는다)
  act("open").click(); await sleep(20);
  R.l5 = { go: log.go.length };
  //  L2 — 이 창이 초점을 잃었다(브라우저가 앱을 열었거나 «열까요?» 를 물었다)
  window.dispatchEvent(new Event("blur")); await sleep(40);
  R.m5.end = { go: log.go.slice(), step: step(), saved: posts("/api/ui/me/welcome/progress").slice(n5).map((b) => ({ scene: b.scene, gate: b.state.gate })), modal: !!back(), lock: log.lock.slice(), unlock: log.unlock };
  await sleep(400);   // 기다림이 지난 뒤에도 그대로여야 한다
  R.l2 = { step: step(), miss: missText(), saved: posts("/api/ui/me/welcome/progress").length - n5 };

  // M6 — 앱에서 이어 하기: [다시 열기] · [설치 방법 보기]
  keep("handoff");
  R.m6pre = { webLink: !!act("web"), primary: primaryAct() };
  act("open").click(); await sleep(40);
  R.m6 = { go: log.go.slice(), step: step() };
  act("install").click(); await sleep(40);
  R.m6.back = { step: step(), items: items().length };

  // M5o — 옛 계정 서버(바로 여는 주소 없음)
  log = start({ mode: "web-lock", step: "install" }, { gate: { launch_url: null } }); await sleep(30);
  { const n5o = posts("/api/ui/me/welcome/progress").length;
    act("open").click(); await sleep(40);
    R.m5o = { go: log.go.slice(), step: step(), saved: posts("/api/ui/me/welcome/progress").slice(n5o).map((b) => b.state.gate.step) }; }

  // L3 · L4 — 설치 안내에서 눌렀는데 앱이 열린 기색이 없다 → 그 자리 · 한 줄 · 다시 누를 수 있다
  log = start({ mode: "web-lock", step: "install" }); await sleep(30);
  { const nL = posts("/api/ui/me/welcome/progress").length;
    act("open").click(); await sleep(500);
    R.l3 = { step: step(), miss: missText(), btn: openFace(), saved: posts("/api/ui/me/welcome/progress").length - nL, go: log.go.length, modal: !!back(), primary: primaryAct() };
    act("open").click(); await sleep(40);
    R.l4 = { go: log.go.length, missWhileTrying: missText(), btn: openFace() };
    window.dispatchEvent(new Event("blur")); await sleep(40);
    R.l4.after = { step: step(), miss: missText(), saved: posts("/api/ui/me/welcome/progress").slice(nL).map((b) => b.state.gate.step) }; }
  // L2v — 창이 가려졌다(다른 앱이 앞에 왔다) · 보이는 채의 visibilitychange 는 세지 않는다
  log = start({ mode: "web-lock", step: "install" }); await sleep(30);
  { let vis = "visible";
    Object.defineProperty(document, "visibilityState", { get: () => vis, configurable: true });
    act("open").click(); await sleep(40);
    document.dispatchEvent(new Event("visibilitychange")); await sleep(40);
    const still = step();
    vis = "hidden"; document.dispatchEvent(new Event("visibilitychange")); await sleep(40);
    R.l2v = { still, step: step() };
    delete document.visibilityState; }
  // L10 — 안 열린 한 줄은 걸음을 옮기면 걷힌다 · 기다리는 중에 옮기면 뒤늦게 뜨지 않는다
  log = start({ mode: "web-lock", step: "install" }); await sleep(30);
  try { act("open").click(); await sleep(500);
    const had = missText();
    act("again").click(); await sleep(60);            // [다시 받기] → 받는 중
    const atRecv = { step: step(), miss: missText() };
    act("next").click(); await sleep(60);             // 설치 안내로
    const back1 = { step: step(), miss: missText(), btn: openFace() };
    act("open").click(); await sleep(40);             // 기다리는 중에 옮긴다 — 받는 중으로 갔다가 곧바로 돌아온다
    act("again").click(); await sleep(40); act("next").click(); await sleep(40);
    const mid = { step: step(), miss: missText(), btn: openFace() };
    await sleep(500);
    R.l10 = { had, atRecv, back1, mid, late: { step: step(), miss: missText(), btn: openFace() } };
  } catch (e) { R.l10 = { threw: String(e) }; }   // 그 얼굴에 그 단추가 없다 — 행이 빨갛게 말한다
  // L7 — 안 열린 줄 뒤에도 앱으로 들어온 것을 보면 열림으로 바뀐다(갇히지 않는다)
  log = start({ mode: "web-lock", step: "install" }); await sleep(30);
  { act("open").click(); await sleep(500);
    const before = { step: step(), miss: missText() };
    srv.gate = gate({ state: "done" });
    await sleep(4500);
    R.l7 = { before, step: step() };
    srv.gate = gate(); }
  // L9 — 기다리는 중에 [브라우저에서 사용] 으로 닫았다
  sessionStorage.clear();
  log = start({ mode: "web-lock", step: "get" }); await sleep(30);
  { const n9 = posts("/api/ui/me/welcome/progress").length;
    press("open"); await sleep(40);
    const mid = { step: step(), go: log.go.length };
    press("web"); await sleep(600);
    R.l9 = { mid, modal: !!back(), saved: posts("/api/ui/me/welcome/progress").length - n9, unlock: log.unlock, cards: document.querySelectorAll(".apg-card").length }; }
  cur = null; sessionStorage.clear();
  // M5n — 여는 주소가 하나도 없다
  log = start({ mode: "web-lock", step: "install" }, { gate: { launch_url: null, open_url: null } }); await sleep(30);
  R.m5n = { disabled: act("open").disabled };
  act("open").click(); await sleep(40);
  R.m5n.after = { go: log.go.slice(), step: step() };

  // M5w — 윈도우의 설치 안내
  OS = WIN;
  log = start({ mode: "web-lock", step: "install" }); await sleep(30);
  keep("install-win");
  R.m5w = { step: step(), items: items().length, text: items().map((x) => x.textContent).join(" | "), art: document.querySelectorAll(".apg-card .apg-art").length, primary: primaryAct(),
    dlArt: document.querySelectorAll('.apg-card .apg-art[data-art="dl"] svg').length, dmgArt: document.querySelectorAll('.apg-card .apg-art[data-art="dmg"]').length,
    artText: Array.from(document.querySelectorAll(".apg-card .apg-art text")).map((x) => x.textContent).join(" | "),
    mark: document.querySelectorAll(".apg-card .apg-done-mark").length, openGhost: !!act("open") && act("open").classList.contains("btn-ghost") && !act("open").classList.contains("btn-primary"),
    focus: document.activeElement && document.activeElement.dataset.act, focusTitle: !!document.activeElement && document.activeElement.id === "apg-title", boxed: boxed(),
    //  #6173 — 그림은 걸음 안에: 1 다운로드 목록 · 2 설치 도우미 창. 순서와 자리(몇째 걸음 안인가)를 본다.
    order: Array.from(document.querySelectorAll(".apg-card .apg-art")).map((a) => a.dataset.art + "@" + (a.closest(".apg-next > li") ? Array.from(a.closest(".apg-next").children).indexOf(a.closest("li")) : -1)),
    helperText: Array.from(document.querySelectorAll('.apg-card .apg-art[data-art="helper"] text')).map((x) => x.textContent).join(" | "),
    helperLabel: (document.querySelector('.apg-card .apg-art[data-art="helper"]') || { getAttribute: () => "" }).getAttribute("aria-label"),
    artsInView: Array.from(document.querySelectorAll(".apg-card .apg-art")).every((a) => { const r = a.getBoundingClientRect(), c = document.querySelector(".apg-card").getBoundingClientRect(); return r.width > 200 && r.left >= c.left - 1 && r.right <= c.right + 1; }) };
  // M5l — 그 밖(리눅스)
  OS = ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36", "Linux x86_64"];
  log = start({ mode: "web-lock", step: "install" }); await sleep(30);
  R.m5l = { step: step(), mark: document.querySelectorAll(".apg-card .apg-done-mark").length, art: document.querySelectorAll(".apg-card .apg-art").length, items: items().length };
  OS = MAC;

  // M11 — 앱 받기 얼굴의 [브라우저에서 사용]
  sessionStorage.clear();
  log = start({ mode: "web-lock", step: "get" }); await sleep(30);
  opened = 0;
  { const n11 = posts("/api/ui/me/welcome/progress").length;
    press("web"); await sleep(40);
    R.m11 = { modal: !!back(), lock: log.lock.slice(), unlock: log.unlock, why: log.why.slice(), mark: sessionStorage.getItem("lively-apg-web"), dl: log.dl.length, legacyOpened: opened,
      saved: posts("/api/ui/me/welcome/progress").length - n11, go: log.go.slice() }; }
  cur = null;
  // M13 — 표식이 있는 탭의 부팅 판정
  { const w13 = gets("/api/ui/me/welcome");
    const p13 = await AG.planAppGate();
    R.m13 = { plan: p13.plan, gate: p13.gate.state, askedWelcome: gets("/api/ui/me/welcome") - w13 };
    sessionStorage.removeItem("lively-apg-web");
    R.m13.cleared = (await AG.planAppGate()).plan; }
  // M11b — 표식을 남길 수 없는 창
  { const oSet = Storage.prototype.setItem;
    log = start({ mode: "web-lock", step: "get" }); await sleep(30);
    Storage.prototype.setItem = function () { throw new Error("blocked"); };
    let threw = null; try { press("web"); } catch (e) { threw = String(e); }
    Storage.prototype.setItem = oSet; await sleep(40);
    R.m11b = { threw, modal: !!back(), unlock: log.unlock, mark: sessionStorage.getItem("lively-apg-web") }; }
  cur = null;
  // M12 — 앱 받기 얼굴의 [앱 열기](이미 설치)
  sessionStorage.clear();
  log = start({ mode: "web-lock", step: "get" }); await sleep(30);
  opened = 0;
  { const n12 = posts("/api/ui/me/welcome/progress").length;
    press("open"); await sleep(500);
    //  L8 — 안 열렸다: 받기 얼굴에 남는다
    R.l8 = { step: step(), miss: ((document.querySelector(".apg-card .apg-miss") || {}).textContent || "").trim(), go: log.go.length, saved: posts("/api/ui/me/welcome/progress").length - n12, get: !!act("get") };
    log.go.length = 0;
    press("open"); await sleep(40); window.dispatchEvent(new Event("blur")); await sleep(40);
    R.m12 = { dl: log.dl.length, legacyOpened: opened, go: log.go.slice(), step: step(), modal: !!back(), lock: log.lock.slice(), unlock: log.unlock,
      saved: posts("/api/ui/me/welcome/progress").slice(n12).map((b) => ({ scene: b.scene, gate: b.state.gate })) }; }
  // M14 — 앱 여는 중 얼굴의 [브라우저에서 사용]
  { press("web"); await sleep(40);
    R.m14 = { modal: !!back(), lock: log.lock.slice(), unlock: log.unlock, why: log.why.slice(), mark: sessionStorage.getItem("lively-apg-web") };
    //  [앱 열기] 뒤 1.5초에 문 상태를 한 번 묻게 돼 있다 — 닫혔으면 묻지 않아야 한다.
    const g14 = gets("/api/ui/me/app-gate"); await sleep(1900);
    R.m14.pollsAfter = gets("/api/ui/me/app-gate") - g14; }
  cur = null; sessionStorage.clear();
  // M12n — 여는 주소가 하나도 없다
  log = start({ mode: "web-lock", step: "get" }, { gate: { launch_url: null, open_url: null } }); await sleep(30);
  R.m12n = { open: !!act("open"), web: !!act("web"), get: !!act("get") };

  // M7 — 받는 중으로 저장돼 있는데 이 탭이 시작한 받기가 없다
  sessionStorage.clear();
  log = start({ mode: "web-lock", step: "recv" }); await sleep(60);
  R.m7 = { step: step(), dl: log.dl.length };
  if (cur) { cur.destroy(); cur = null; }

  // M8 — 앱으로 들어온 것을 보면 «앱에서 열렸어요» — 눌러야 풀린다
  srv.gate = gate();
  log = start({ mode: "web-lock", step: "handoff" }); await sleep(30);
  const g8 = gets("/api/ui/me/app-gate");
  await sleep(9000);
  R.m8 = { asked: gets("/api/ui/me/app-gate") - g8, stepWait: step(), stillLocked: !!back(), unlock0: log.unlock };
  srv.gate = gate({ state: "done" });
  await sleep(9000);
  keep("opened");
  R.m8.seen = { step: step(), modal: !!back(), lock: log.lock.slice(), unlock: log.unlock, webLinks: document.querySelectorAll('.apg-card [data-act="web"]').length, others: document.querySelectorAll(".apg-card [data-act]").length, close: !!document.querySelector('.apg-card [data-act="close"]'), doneSteps: document.querySelectorAll(".apg-dots .apg-done").length, steps: stepNames() };
  const g8b = gets("/api/ui/me/app-gate");
  await sleep(9000);
  R.m8.quiet = gets("/api/ui/me/app-gate") - g8b;
  { const w = act("web"); if (w) w.click(); } await sleep(40);   // 단추가 없으면(스스로 걷혔다) 아래 행이 말한다
  R.m8.end = { modal: !!back(), lock: log.lock.slice(), unlock: log.unlock, why: log.why.slice(), mark: sessionStorage.getItem("lively-apg-web") };
  cur = null; srv.gate = gate();

  // M8c — 열린 뒤 아무것도 안 누르면 닫는다(브라우저가 막으면 단추가 꺼진다)
  srv.gate = gate({ state: "done" });
  closeCalls = 0;
  log = start({ mode: "web-lock", step: "handoff" }, { opts: { closeAfterMs: 2000, closeTickMs: 300 } }); await sleep(8400);
  const closeBtn = () => document.querySelector('.apg-card [data-act="close"]');
  R.m8c = { step: step(), before: closeCalls, enabled: !!closeBtn() && !closeBtn().disabled };
  await sleep(1200);
  R.m8c.after = { calls: closeCalls, disabled: !!closeBtn() && closeBtn().disabled, modal: !!back() };
  if (cur) { cur.destroy(); cur = null; }
  srv.gate = gate(); closeCalls = 0;

  // M9 — 초대할 수 없는 사람
  log = start({ mode: "web-lock", step: "get" }, { gate: { can_invite: false } }); await sleep(20);
  R.m9 = { steps: stepNames(), step: step() };

  // M10 — 더 나아간 진행 위에 얹는다(planAppGate 가 읽은 진행을 쓴다)
  srv.progress = { at: "x", scene: "ai", state: { scene: "ai", name: "김하나", nameSet: true, uploaded: 2 } };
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
  // P6 — 읽힌 답은 다시 묻지 않는다
  g = gets("/api/ui/me/app-gate");
  const once1 = await AG.appGateOnce(), once2 = await AG.appGateOnce();
  R.p6 = { asked: gets("/api/ui/me/app-gate") - g, state: once1.state, launch: once1.launch_url, download: once2.download };
  // P3
  srv.gateFail = true;
  R.p3 = { plan: (await AG.planAppGate()).plan };
  //  못 읽은 답(대상 아님)은 붙들지 않는다 — 다시 물어 읽히면 그 답을 쓴다
  srv.gateFail = false;
  g = gets("/api/ui/me/app-gate");
  R.p6.retry = { state: (await AG.appGateOnce()).state, asked: gets("/api/ui/me/app-gate") - g };
  // P4 — 앱 안 · 처음 오는 사람
  window.livelyDesktop = {};
  srv.gate = gate({ state: "done" });
  srv.progress = { at: "x", scene: "intro", state: { scene: "intro", gate: { step: "intro", slide: 2 } } };
  const w4 = gets("/api/ui/me/welcome");
  const p4 = await AG.planAppGate();
  R.p4 = { plan: p4.plan, gate: p4.gate.state, more: gets("/api/ui/me/welcome") - w4, pending: (srv.gate = gate(), (await AG.planAppGate()).plan) };
  // P5 — 앱 · 처음 아님
  AG.state.me.first_run = false;
  const w5 = gets("/api/ui/me/welcome"), l5b = gets("/api/ui/me/liv-profile");
  R.p5 = { plan: (await AG.planAppGate()).plan, more: gets("/api/ui/me/welcome") - w5 + gets("/api/ui/me/liv-profile") - l5b };
  delete window.livelyDesktop;

  // C — 부팅 덮개(#6173 «동료 초대 뜨기 바로 전에 잠깐 워크스페이스 반짝»)
  if (cur) { cur.destroy(); cur = null; }
  sessionStorage.clear(); localStorage.removeItem("lively-apg-clear"); srv.gate = gate(); srv.gateFail = false; srv.gateDelay = 0; srv.progress = null;
  AG.state.me = { userId: "u1", email: "me@example.test", first_run: true, workspace: { kind: "team", hub_url: "https://app.example.test" } };
  const covers = () => document.querySelectorAll(".apg-cover").length;
  const backs = () => document.querySelectorAll(".apg-back").length;
  { // C1 — 덮는다: 동기로 · 불투명 · 화면 전체 · 모달과 같은 바탕
    const did = AG.coverAppGate();
    const c = document.querySelector(".apg-cover"); const cs = c && getComputedStyle(c); const r = c && c.getBoundingClientRect();
    const probe = document.createElement("div"); probe.className = "apg-back"; probe.style.visibility = "hidden"; document.body.appendChild(probe); const gateBg = getComputedStyle(probe).backgroundColor; probe.remove();
    R.c1 = { did, sync: covers(), pos: cs && cs.position, z: cs && cs.zIndex, bg: cs && cs.backgroundColor, gateBg, full: !!r && r.width >= innerWidth - 1 && r.height >= innerHeight - 1, twice: (AG.coverAppGate(), covers()), aria: c && c.getAttribute("aria-hidden") };
    // C2 — 대기: 판정 뒤에도 덮개는 남고(모달이 아직 없다), 모달이 서면 걷힌다
    const p = await AG.planAppGate();
    R.c2 = { plan: p.plan, coverAfterPlan: covers(), memo: localStorage.getItem("lively-apg-clear") };
    log = start(p.plan);
    R.c2.afterStart = { covers: covers(), backs: backs(), step: step() };
    cur.destroy(); cur = null; }
  { // C3 — 마침: 판정이 나오면 곧 걷고, 표식을 남겨 다음 부팅은 덮지 않는다
    srv.gate = gate({ state: "done" });
    const did = AG.coverAppGate();
    const p = await AG.planAppGate();
    R.c3 = { did, plan: p.plan, covers: covers(), memo: localStorage.getItem("lively-apg-clear"), next: AG.coverAppGate(), nextCovers: covers() }; }
  { // C4 — 표식이 있는데 다시 대기가 됐다: 이번엔 못 덮지만 표식을 지워 다음 부팅은 덮는다
    srv.gate = gate();
    const did = AG.coverAppGate();
    await AG.planAppGate();
    R.c4 = { did, memo: localStorage.getItem("lively-apg-clear"), next: AG.coverAppGate() };
    AG.dropAppGateCover(); }
  { // C5 — 못 읽음(502): 걷고(잠그지 않는다), 모르는 것을 «잠그지 않음» 으로 적지 않는다
    srv.gateFail = true;
    const did = AG.coverAppGate();
    const p = await AG.planAppGate();
    R.c5 = { did, plan: p.plan, covers: covers(), memo: localStorage.getItem("lively-apg-clear") };
    localStorage.setItem("lively-apg-clear", "u1");
    await AG.planAppGate();
    R.c5.keep = localStorage.getItem("lively-apg-clear");
    localStorage.removeItem("lively-apg-clear"); srv.gateFail = false; }
  { // C6 — 덮지 않는 자리: 앱 안 · «브라우저에서 사용» 을 고른 탭 · 계정 체계 없음
    window.livelyDesktop = {}; R.c6 = { desktop: AG.coverAppGate() }; delete window.livelyDesktop;
    sessionStorage.setItem("lively-apg-web", "1"); R.c6.web = AG.coverAppGate(); sessionStorage.clear();
    AG.state.me.workspace.hub_url = null; R.c6.self = AG.coverAppGate(); AG.state.me.workspace.hub_url = "https://app.example.test";
    R.c6.covers = covers(); }
  { // C7 — 아무도 걷지 않아도 한도가 지나면 스스로 걷힌다
    const did = AG.coverAppGate(150); await sleep(60); const mid = covers(); await sleep(200);
    R.c7 = { did, mid, after: covers() }; }
  { // C8 — 계정 서버가 느리다(한도 넘음): 판정이 «없음» 이 되는 순간 걷힌다
    srv.gateDelay = 600;
    const did = AG.coverAppGate();
    const t0 = Date.now(); const p = await AG.planAppGate(120); const took = Date.now() - t0;
    R.c8 = { did, plan: p.plan, covers: covers(), took };
    srv.gateDelay = 0; await sleep(700); AG.dropAppGateCover(); }

  R.faces = faces; R.ups = ups;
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
const LAUNCH = `https://app.example.test/app/open?ws=${WS_ID}`;
const DL = { base: "https://app.example.test/dl/desktop", progress: "https://app.example.test/dl/progress" };

t("M1 ★ 브라우저 잠금 — 뒤 화면을 잠그고 모달이 선다. Esc · 바깥 누르기로 닫히지 않는다", () => {
  assert.deepEqual(R.m1.lock, [true], "★ 뒤 화면 잠금을 걸지 않았다(또는 풀었다)");
  assert.equal(R.m1.modal, true, "★ Esc/바깥 누르기에 모달이 닫혔다");
  assert.equal(R.m1.ariaModal, "true");
  assert.equal(R.m1.step, "invite");
  assert.equal(R.m1.steps, 4, "걸음 점이 4개가 아니다"); assert.equal(R.m1.current, 1);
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
  //  (#6205 원준 2026-12-14 «깜빡하고 똑같은 창이 또 뜨는데 어색함») 모두 메일로 나갔으면 같은 창에 머물지 않고 알림 한 줄 뒤 앱 받기로 간다.
  assert.equal(R.m3.stepAfter, "get", "★ 다 보냈는데 같은 초대 창이 다시 선다");
  assert.match(R.m3.toast, /초대 메일 2통을 보냈어요/, `보냈다는 알림이 없다: ${R.m3.toast}`);
});
t("M3d ★ 메일이 못 나간 주소 — 초대에 남아 링크를 보이고, [다음] 이 주 단추(오른쪽 끝)이며 누르면 (또 보내지 않고) 앱 받기로", () => {
  assert.equal(R.m3d.step, "invite", "★ 링크를 직접 전해야 하는데 넘어가 버렸다");
  assert.equal(R.m3d.rows, 1); assert.equal(R.m3d.link, "https://app.example.test/invite/abc");
  assert.equal(R.m3d.box, "", "보낸 주소가 칸에 남아 다시 보내게 된다");
  assert.deepEqual(R.m3d.after, { buttons: 2, primaries: 1, lastIsPrimary: true, step: "get", sentMore: 0 });
});
t("M3b ★ 개인 워크스페이스의 첫 초대 — 확인창이 뜨고, 그만두면 보내지 않는다", () => {
  assert.equal(R.m3b.confirm, true, "★ 확인 없이 팀 워크스페이스로 바뀔 초대를 보낸다");
  assert.equal(R.m3b.sent, 0, "★ 그만뒀는데 보냈다");
  assert.equal(R.m3b.step, "invite"); assert.equal(R.m3b.confirmGone, true);
});
t("M3c ★ 초대 칸 — 한 줄 칩 칸: Enter · 쉼표로 한 명씩, 붙여 넣기는 한꺼번에, 모양이 아니면 빨간 칩으로 보인다", () => {
  const c = R.m3c;
  assert.equal(c.textarea, 0, "★ 큰 글 상자가 남아 있다"); assert.equal(c.input, true);
  assert.equal(c.focusIn, true, "초대 얼굴에서 커서가 주소 칸에 없다");
  assert.ok(c.height > 0 && c.height <= 56, `빈 칸이 너무 높다: ${c.height}px`);
  assert.match(c.hint, /Enter/); assert.match(c.hint, /한 명씩/); assert.match(c.hint, /붙여 넣/);
  assert.equal(c.placeholder0, "name@company.com");
  assert.equal(c.enterPrevented, true, "Enter 가 칸을 넘어 다른 일(보내기 등)을 한다");
  assert.deepEqual(c.afterEnter.chips, [{ email: "x@example.test", kind: "ok", bad: false }]); assert.equal(c.afterEnter.input, "");
  assert.notEqual(c.afterEnter.placeholder, "name@company.com", "칩이 생겼는데 칸이 여전히 예시 주소를 보인다");
  assert.deepEqual(c.afterComma, { chips: ["x@example.test", "y@example.test"], input: "" });
  assert.deepEqual(c.typing, { chips: 2, input: "z@exa" }, "적는 중인 조각을 칩으로 만들었다");
  assert.equal(c.pastePrevented, true);
  assert.deepEqual(c.afterPaste.chips.map((x) => x.email), ["x@example.test", "y@example.test", "p@example.test", "q@example.test", "잘못된주소"]);
  assert.deepEqual(c.afterPaste.chips.map((x) => x.bad), [false, false, false, false, true], "★ 모양이 아닌 주소가 빨간 칩으로 보이지 않는다");
  assert.match(c.afterPaste.note, /이메일 형식이 아니에요: 잘못된주소/);
  assert.equal(c.dup, 5, "대문자만 다른 같은 주소가 또 칩이 됐다");
  assert.deepEqual(c.self.last, { email: "me@example.test", kind: "self", bad: false }); assert.match(c.self.note, /형식이 아니에요|내 주소/);
  assert.equal(c.backPrevented, true); assert.deepEqual(c.afterBack, ["x@example.test", "y@example.test", "p@example.test", "q@example.test", "잘못된주소"], "빈 칸의 Backspace 가 마지막 칩을 빼지 않는다");
  assert.match(c.xLabel, /잘못된주소 빼기/);
  assert.deepEqual(c.afterX, { chips: ["x@example.test", "y@example.test", "p@example.test", "q@example.test"], note: "", focusIn: true });
  assert.deepEqual(c.sent, ["x@example.test", "y@example.test", "p@example.test", "q@example.test"], "★ 칩마다 한 번씩 보내지 않는다");
  assert.equal(c.step, "get", "다 보냈는데 초대 창에 남았다");
});
t("M4 ★ 맥 — 계정 서버 중계로 한 번 받고, 받은 양을 퍼센트로 그리다 다 받으면 스스로 설치 안내(그림)로 간다", () => {
  assert.deepEqual(R.m4.before, { step: "get", ring: false, buttons: 1 });
  assert.equal(R.m4.after.step, "recv");
  assert.equal(R.m4.after.relayUrls.length, 1, `중계로 받기를 시작한 횟수: ${R.m4.after.relayUrls.length}`);
  assert.match(R.m4.after.relayUrls[0], /^https:\/\/app\.example\.test\/dl\/desktop\/mac\?pid=[A-Za-z0-9_-]{16,64}$/);
  assert.deepEqual(R.m4.after.dl, [], "★ 원본 받기도 불렀다 — 두 번 받는다");
  assert.equal(R.m4.after.legacyOpened, 0, "받기 함수 말고 다른 주소도 열었다(두 번 받는다)");
  assert.ok(R.m4.after.asks >= 1, "받은 양을 묻지 않는다");
  assert.equal(R.m4.after.ring, true); assert.equal(R.m4.after.upload, false, "★ 받는 중 화면에 파일 올리기 칸이 남았다(2026-12-10 — 앱의 처음 설정으로 갔다)");
  assert.equal(R.m4.after.buttons, 2);
  assert.deepEqual(R.m4.after.saved, [{ step: "recv", slide: 0 }]);
  assert.deepEqual(R.m4.after.sceneSaved, ["name"]);
  assert.equal(R.m4.after.face0.kind, "waiting"); assert.equal(R.m4.after.spin, true, "누른 직후 아무 기척이 없다");
  //  받는 중 — 내림한 퍼센트와 받은 양 / 전체
  assert.equal(R.m4.mid.step, "recv"); assert.equal(R.m4.mid.face.kind, "progress");
  assert.equal(R.m4.mid.face.now, "49", "퍼센트를 내림하지 않았다(52/104.000001 MB)"); assert.match(R.m4.mid.face.sub, /52 MB \/ 104 MB/);
  assert.equal(R.m4.mid.spin, false, "받은 양을 아는데 돈다");
  assert.notEqual(R.m4.mid.primary, "next", "받는 중인데 [다음] 을 앞세웠다");
  //  다 받음 — 100% 를 보이고, 더 묻지 않고, 스스로 설치 안내(설치 창 그림)로
  assert.equal(R.m4.done.step, "recv", "100% 를 보이기도 전에 넘어갔다");
  assert.equal(R.m4.done.face && R.m4.done.face.now, "100"); assert.equal(R.m4.done.spin, false);
  assert.equal(R.m4.end.step, "install", "★ 다 받았는데 설치 안내로 넘어가지 않는다 — «받는 중» 에 갇힌다(2026-12-12 원준)");
  assert.equal(R.m4.end.art, "dmg", "설치 안내에 설치 창 그림이 없다");
  assert.deepEqual(R.m4.end.saved, ["recv", "install"], "넘어간 자리를 한 번만 남기지 않았다");
  assert.equal(R.m4.end.asksAfter, 0, "다 받았는데 계속 묻는다");
});
t("M4d 맥 · 중계 주소가 없다 — 원본에서 한 번 받고, 끝을 모르니 돌지 않고 [다음] 이 앞에 선다", () => {
  assert.equal(R.m4d.step, "recv"); assert.deepEqual(R.m4d.dl, ["mac"]); assert.equal(R.m4d.relay, 0); assert.equal(R.m4d.asks, 0, "중계가 없는데 받은 양을 묻는다");
  assert.equal(R.m4d.face0.kind, "blind"); assert.equal(R.m4d.face0.now, null, "모르는데 퍼센트를 말한다");
  assert.equal(R.m4d.spin, false, "★ 끝을 모르는데 고리가 돈다 — 다 받은 뒤에도 «받는 중» 으로 보인다");
  assert.equal(R.m4d.ico, true, "모를 때 고리 한가운데 받기 그림이 없다");
  assert.equal(R.m4d.primary, "next", "★ 끝을 모를 때 넘어갈 단추가 앞에 서지 않는다 — 사람이 갇힌다");
  assert.ok(R.m4d.say.length > 0, "끝을 모를 때 무엇을 하면 되는지 말하지 않는다");
  assert.equal(R.m4d.next.step, "install"); assert.deepEqual(R.m4d.next.saved, ["recv", "install"]);
});
t("M4x 맥 · 계정 서버가 원본으로 돌려보냈다 — 끝을 모르는 얼굴([다음] 앞) · 더 묻지 않는다", () => {
  assert.equal(R.m4x.step, "recv"); assert.equal(R.m4x.face.kind, "blind"); assert.equal(R.m4x.spin, false);
  assert.equal(R.m4x.primary, "next"); assert.equal(R.m4x.asksAfter, 0, "계정 서버가 끝을 말했는데 계속 묻는다");
});
t("M4s 맥 · 받다가 끊겼다 — 멈춤 · [다시 받기] 가 앞에 서고, 누르면 새 번호로 한 번 더 중계", () => {
  assert.equal(R.m4s.step, "recv"); assert.equal(R.m4s.face.kind, "stopped"); assert.equal(R.m4s.primary, "again");
  assert.ok(R.m4s.say.length > 0, "멈췄는데 무엇을 하면 되는지 말하지 않는다");
  assert.equal(R.m4s.again.step, "recv"); assert.equal(R.m4s.again.relay.length, 2, "[다시 받기] 가 다시 받지 않는다");
  assert.notEqual(R.m4s.again.relay[0], R.m4s.again.relay[1], "다시 받는데 같은 번호를 썼다 — 앞 받기의 «끊김» 을 다시 읽는다");
});
t("G1 ★ 받는 중 화면에는 파일 올리기가 없다 — 고리와 [다시 받기] · [다음] 뿐이고, 올리기 요청도 «다 올렸다» 도 나가지 않는다", () => {
  assert.equal(R.g1.step, "recv"); assert.equal(R.g1.ring, true);
  assert.equal(R.g1.ups, 0, `★ 올리기 칸 · 고르기 단추 · 상태 줄 · 두 칸 틀이 남았다(${R.g1.ups}개)`);
  assert.deepEqual(R.g1.buttons, ["again", "next"]);
  assert.equal(R.g1.inputs, 0, "파일 입력 칸을 세웠다");
  assert.equal(R.g1.puts, 0); assert.equal(R.g1.marks, 0);
  assert.equal(R.g1.ringCentered, true, "고리가 가운데 서지 않는다(옆 칸이 빠졌는데 왼쪽에 남았다)");
  assert.ok(R.g1.width <= 520, `올리기 칸이 빠졌는데 모달이 넓은 채다(${R.g1.width}px)`);
  //  자리를 남길 때 없는 올린 파일 칸을 지어내지 않는다
  assert.deepEqual(R.g1.saves, ["gate,scene"]);
});
t("M4win ★ 윈도우(도우미) — 받는 중 고리 없이 곧장 설치 안내(«다운로드 완료» 그림)로 · 그 자리를 한 번 남긴다 · [다시 받기] 도 그 자리", () => {
  assert.equal(R.m4win.step, "install", "★ 다운로드 완료 그림보다 받는 중 고리가 먼저 선다");
  assert.equal(R.m4win.ring, false); assert.equal(R.m4win.art, "dl", "설치 안내의 첫 그림이 다운로드 목록이 아니다");
  assert.deepEqual(R.m4win.dl, ["win"]); assert.equal(R.m4win.relay, 0, "★ 윈도우에서 받은 양을 물었다"); assert.equal(R.m4win.legacyOpened, 0);
  assert.deepEqual(R.m4win.end.saved.map((g) => g.step), ["install"], "넘어간 자리를 한 번만 남기지 않았다");
  assert.equal(R.m4win.end.step, "install"); assert.equal(R.m4win.end.dl, 1, "넘어가며 받기를 또 시작했다");
  assert.deepEqual(R.m4win.again, { step: "install", dl: 2, ring: false }, "설치 안내의 [다시 받기] 가 받기를 다시 시작하지 않거나 고리로 간다");
});
t("M4k 새로고침 — 이 탭이 누른 받기가 남아 있으면 받는 화면을 잇는다(윈도우는 받는 중 장면이 없다 → 곧장 설치 안내)", () => {
  assert.equal(R.m4k.step0, "install", "윈도우가 받는 중 고리부터 선다"); assert.equal(R.m4k.ring, false);
  assert.equal(R.m4k.dl, 0, "이어 열었을 뿐인데 또 받았다"); assert.equal(R.m4k.after, "install");
  //  맥 — 같은 번호로 다시 묻는다(새로 받지 않는다) · 다 받았으면 설치 안내로
  assert.equal(R.m4k.mac.step0, "recv"); assert.equal(R.m4k.mac.relay, 0, "이어 열었을 뿐인데 또 받았다");
  assert.ok(R.m4k.mac.pids >= 1, "이어 연 받기의 양을 묻지 않는다"); assert.equal(R.m4k.mac.after, "install");
});
t("N1 ★ 받는 동안 소개 카드 — 아직 안 본 사람에게 한 번 · 마지막 단추는 이어서 하기 · 줄은 앱 설치 · 퍼센트(번호 없음)", () => {
  assert.equal(R.n1.step, "recv"); assert.equal(R.n1.asked, 1, "봤는지 묻지 않았다"); assert.deepEqual(R.n1.opens, ["이어서 하기"], "★ 받는 동안 소개 카드가 뜨지 않는다");
  assert.equal(R.n1.line && R.n1.line.kind, "run"); assert.match(R.n1.line.text, /^앱 설치 · .*30%$/, `줄: ${JSON.stringify(R.n1.line)}`);
  assert.equal(R.n1.inStub, true, "카드가 잡은 초점을 받는 화면이 빼앗았다");
});
t("N2 ★ 다 받으면 카드를 표식 없이 걷고 설치 안내(그림)가 선다 — 카드 밑에서 넘어가 그림이 가려지지 않는다", () => {
  assert.equal(R.n2.tabPrevented, false, "★ 카드 위의 Tab 을 받는 화면이 가로챘다"); assert.equal(R.n2.inStubAfterTab, true);
  //  100% 를 보이는 동안은 카드가 그대로 · 줄은 다 받았다고 말한다
  assert.equal(R.n2.mid.step, "recv"); assert.equal(R.n2.mid.stub, true); assert.equal(R.n2.mid.inStub, true, "100% 를 보이는 동안 초점을 빼앗았다");
  assert.equal(R.n2.mid.line.kind, "info"); assert.match(R.n2.mid.line.text, /다 받았어요/);
  assert.equal(R.n2.after.step, "install", "다 받았는데 설치 안내로 넘어가지 않았다");
  assert.equal(R.n2.after.closed, 1, "★ 다 받았는데 카드가 설치 안내 그림을 가린 채다");
  assert.equal(R.n2.after.done, 0, "걷으며 다 본 것으로 처리했다 — 앱이 이어 보일 장을 잃는다");
  assert.equal(R.n2.after.stub, false); assert.equal(R.n2.after.focusTitle, true, "카드를 걷은 뒤 초점이 설치 안내로 오지 않았다");
  assert.ok(R.n2.after.kinds.includes("run") && R.n2.after.kinds.includes("info"), `줄이 받는 중 → 다 받음으로 바뀌지 않았다: ${R.n2.after.texts}`);
});
t("N3 다시 받으러 와도 카드는 또 뜨지 않는다(묻지도 않는다)", () => {
  assert.equal(R.n3.againStep, "recv"); assert.equal(R.n3.asked, 1, "다시 왔는데 또 물었다"); assert.equal(R.n3.opens, 1, "★ 카드가 또 떴다");
  assert.equal(R.n3.inGate, true);
});
t("Nw ★ 윈도우(도우미 — 누르자마자 받아진다) — 카드를 띄우지 않고 곧장 설치 안내(다운로드 완료 그림)가 맨 앞에 선다", () => {
  assert.equal(R.nw.step, "install", "★ 다운로드 완료 그림이 곧장 서지 않는다"); assert.equal(R.nw.asked, 0, "윈도우에서 카드를 띄우려 물었다"); assert.equal(R.nw.opens, 0);
  assert.equal(R.nw.stub, false, "★ 다운로드 완료 그림 위에 소개 카드가 떠 있다");
  assert.equal(R.nw.inGate, true); assert.equal(R.nw.after, "install");
});
t("N4 이미 본 사람 · 프로필을 못 읽음 — 띄우지 않고 받는 화면이 그대로 초점을 잡는다", () => {
  for (const k of ["false", "fail"]) {
    const r = R.n4[k];
    assert.equal(r.step, "recv", k); assert.equal(r.asked, 1, k); assert.equal(r.opens, 0, `${k}: 카드가 떴다`); assert.equal(r.inGate, true, `${k}: 초점이 화면에 없다`);
  }
});
t("N5 설치 안내에서 이어 연 판 — 묻지 않는다(카드는 앱이 띄운다)", () => {
  assert.equal(R.n5.step, "install"); assert.equal(R.n5.asked, 0); assert.equal(R.n5.opens, 0);
});
t("N6 맥 · 중계 없음(끝을 모른다) — 줄은 표시 없는 안내(info, 돌지 않는다) · 걷히면 설치 안내로", () => {
  assert.equal(R.n6.step, "recv"); assert.equal(R.n6.opens, 1);
  assert.equal(R.n6.line && R.n6.line.kind, "info", `줄: ${JSON.stringify(R.n6.line)}`); assert.match(R.n6.line.text, /^앱 설치 · .*열어 설치/);
  assert.equal(R.n6.after, "install", "끝을 모르는 받기 — 카드를 다 본 뒤에도 받는 화면에 붙들었다");
});
t("N7 아직 받는 중에 걷혔다 — 받는 화면에 남아 초점을 잡고, 다 받으면 저절로 설치 안내로", () => {
  assert.equal(R.n7.step, "recv"); assert.equal(R.n7.inGate, true, "걷힌 뒤 초점이 화면으로 돌아오지 않았다"); assert.equal(R.n7.after, "install");
  assert.equal(R.n7.closed, 0, "이미 걷힌 카드를 또 걷었다");
});
t("N8 ★ 카드를 보는 중에 앱이 열렸다 — 표식 없이 걷고(onDone 없음) 앱에서 열렸어요 가 선다(#6152)", () => {
  assert.equal(R.n8.open0, true, "카드가 뜨지 않았다(전제)");
  assert.equal(R.n8.after.closed, 1, "★ 앱이 열렸는데 웹의 카드를 걷지 않았다 — 두 곳에서 같은 카드를 본다");
  assert.equal(R.n8.after.done, 0, "걷으며 다 본 것으로 처리했다");
  assert.equal(R.n8.after.stub, false); assert.equal(R.n8.after.step, "opened"); assert.equal(R.n8.after.modal, true);
});
t("M5c ★ 설치 창 그림의 앱 아이콘은 실제 라이블리 아이콘이다 — 초록 바탕에 흰 고리. 파란 바탕의 글자 «L» 이 아니다", () => {
  const i = R.m5.before.icon;
  assert.equal(i.rings, 1, "★ 아이콘에 고리가 없다 — 라이블리 아이콘이 아니다");
  assert.ok(!i.texts.includes("L"), "★ 아이콘에 글자 «L» 이 남아 있다");
  assert.deepEqual(i.texts, ["Lively", "Lively", "Applications"], "그림의 글자가 창 제목 · 앱 이름 · 폴더 이름이 아니다");
  assert.notEqual(i.mint, i.blue, "전제: 초록과 파랑 토큰이 같은 색이면 이 행은 아무것도 재지 못한다");
  assert.equal(i.fill, i.mint, "★ 아이콘 바탕이 라이블리 초록이 아니다");
  assert.equal(i.stroke, i.onFill, "고리가 흰색(채운 색 위의 글자색)이 아니다"); assert.equal(i.ringFill, "none", "고리 안이 채워졌다 — 원판으로 보인다");
});
t("M5 ★ 설치 안내(맥) — «설치 창» 그림 하나 · 걸음 2줄 · 단추 하나. [라이블리 열기] 는 계정 서버 화면이 아니라 바로 여는 주소로 보낸다", () => {
  assert.equal(R.m5.before.step, "install"); assert.equal(R.m5.before.items, 2, "걸음이 두 줄이 아니다(세 번째는 단추다)"); assert.equal(R.m5.before.buttons, 1);
  assert.equal(R.m5.before.art, 1, "★ 맥인데 설치 창 그림이 없다"); assert.equal(R.m5.before.again, true, "[다시 받기] 가 글 속의 링크가 아니다");
  assert.match(R.m5.before.text, /\.dmg/, "맥인데 맥 설치 파일을 말하지 않는다"); assert.match(R.m5.before.text, /Applications/); assert.doesNotMatch(R.m5.before.text, /\.exe|Setup/);
  assert.equal(R.m5.before.primary, null, "★ 설치 안내에 주 단추(파란 상자)가 섰다 — 받은 파일 대신 그것부터 누른다(2026-12-12 원준)");
  assert.equal(R.m5.before.openGhost, true, "[라이블리 열기] 가 보조 단추가 아니다"); assert.equal(R.m5.before.mark, 1, "★ 다 받았다는 표시가 없다");
  assert.equal(R.m5.before.focusTitle, true, "초점이 제목에 있지 않다"); assert.notEqual(R.m5.before.focus, "open", "★ 초점이 보조 단추에 있다 — 파란 초점 테두리로 다시 그것부터 눈에 띈다");
  assert.deepEqual(R.m5.before.go, [], "★ 누르기 전에 이미 보냈다");
  assert.match(R.m5.before.text, /브라우저의 다운로드 목록/, "받은 파일이 어디 있는지 말하지 않는다");
  assert.deepEqual(R.m5.end.go, [LAUNCH], "★ 바로 여는 주소로 보내지 않았다(«앱에서 열기» 화면을 거친다)");
  assert.deepEqual(R.m5.end.saved, [{ scene: "name", gate: { step: "handoff", slide: 0 } }]);
  assert.equal(R.m5.end.step, "handoff");
  assert.equal(R.m5.end.modal, true, "보낸 뒤 잠금이 풀렸다 — 앱을 거치기 전이다");
  assert.deepEqual(R.m5.end.lock, [true]); assert.equal(R.m5.end.unlock, 0);
});
t("M5b ★ 한 겹 — 설치 안내에 소개 카드(share-guide)가 없고, 줄마다 테두리 · 그림자 · 바탕이 없다(모달 안의 모달이 아니다)", () => {
  assert.equal(R.m5.before.guide, false, "★ 라이블리 소개 카드가 모달 안에 선다");
  assert.equal(R.m5.before.boxed, 0, `★ 테두리 · 그림자 · 바탕을 가진 줄: ${R.m5.before.boxed}`);
});
t("M5w ★ 설치 안내(윈도우) — 다 받은 표시 · 받은 Lively-Setup 파일이 있는 다운로드 목록 그림 · 걸음 2줄 · 주 단추 없음, 맥의 말이 없다", () => {
  assert.equal(R.m5w.step, "install"); assert.equal(R.m5w.items, 3, "윈도우 걸음이 세 줄이 아니다");
  assert.equal(R.m5w.dlArt, 1, "★ 받은 파일이 어디 있는지 보이는 그림이 없다"); assert.equal(R.m5w.dmgArt, 0, "윈도우인데 맥의 설치 창 그림이 선다"); assert.equal(R.m5w.art, 2);
  assert.deepEqual(R.m5w.order, ["dl@0", "helper@1"], "★ 그림이 걸음 순서대로(1 다운로드 목록 · 2 설치 도우미) 그 걸음 안에 서지 않는다");
  assert.match(R.m5w.helperText, /라이블리 설치/); assert.match(R.m5w.helperText, /라이블리를 설치하고 있어요/); assert.match(R.m5w.helperText, /103MB/); assert.match(R.m5w.helperText, /취소/);
  assert.match(R.m5w.helperLabel, /약 100MB/); assert.equal(R.m5w.artsInView, true, "그림이 카드 밖으로 넘치거나 너무 작다");
  assert.match(R.m5w.text, /약 100MB/); assert.doesNotMatch(R.m5w.text, /200\s*MB/);
  assert.match(R.m5w.artText, /Lively-Setup/, `그림 속 파일: ${R.m5w.artText}`); assert.doesNotMatch(R.m5w.artText, /\.dmg|Applications/);
  assert.match(R.m5w.text, /Setup/); assert.doesNotMatch(R.m5w.text, /\.dmg|Applications/);
  assert.equal(R.m5w.mark, 1, "★ 다 받았다는 표시가 없다");
  assert.equal(R.m5w.primary, null, "★ 주 단추(파란 상자)가 섰다"); assert.equal(R.m5w.openGhost, true); assert.equal(R.m5w.focusTitle, true); assert.notEqual(R.m5w.focus, "open");
  assert.equal(R.m5w.boxed, 0, "그림 틀이 테두리 · 바탕을 가진 카드다(한 겹)");
});
t("M5l 그 밖(리눅스) — 받는 곳 페이지를 열었을 뿐이라 다 받은 표시도 그림도 없다", () => {
  assert.equal(R.m5l.step, "install"); assert.equal(R.m5l.mark, 0, "받았는지 모르는데 다 받았다고 한다"); assert.equal(R.m5l.art, 0); assert.equal(R.m5l.items, 2);
});
t("M5o · L6 옛 계정 서버(바로 여는 주소 없음) — 종전 «앱에서 열기» 화면으로 보낸다. 이 화면을 떠나므로 기다리지 않고 곧장 자리를 남긴다", () => {
  assert.deepEqual(R.m5o.go, [OPEN]); assert.equal(R.m5o.step, "handoff");
  assert.deepEqual(R.m5o.saved, ["handoff"], "★ 떠나기 전에 자리를 남기지 않았다 — 돌아오면 설치 안내부터 다시 본다");
});
// ── 2026-12-10 원준 «설치 버튼 안 누르면 앱 열기가 작동 안 하고 자동으로 마지막 페이지로 넘어가더라» ──
t("L1 ★ [라이블리 열기] 를 누른 직후 — 한 번 보내고, 설치 안내에 머문다. 단추는 «여는 중…» 으로 죽고 자리는 아직 남기지 않는다", () => {
  assert.deepEqual(R.l1.go, [LAUNCH]);
  assert.equal(R.l1.step, "install", "★ 앱이 열렸는지 보지도 않고 다음 얼굴로 넘어갔다");
  assert.deepEqual(R.l1.btn, { disabled: true, text: "여는 중…" });
  assert.equal(R.l1.saved, 0, "★ 열리기도 전에 «여는 중» 자리를 남겼다"); assert.equal(R.l1.miss, "");
});
t("L5 기다리는 중에 또 눌러도 한 번만 보낸다", () => assert.equal(R.l5.go, 1));
t("L2 ★ 이 창이 초점을 잃으면(브라우저가 앱을 열었다) 여는 중 얼굴로 넘어가고 자리를 한 번 남긴다 — 기다림이 지나도 그대로다", () => {
  assert.equal(R.m5.end.step, "handoff"); assert.deepEqual(R.l2, { step: "handoff", miss: "", saved: 1 });
});
t("L2v 창이 가려져도(다른 앱이 앞에 왔다) 넘어간다 — 보이는 채의 신호는 세지 않는다", () => {
  assert.deepEqual(R.l2v, { still: "install", step: "handoff" });
});
t("L3 ★ 기다려도 그대로면(앱이 없다) 설치 안내에 남는다 — 한 줄로 말하고, 단추가 다시 눌리고, 자리를 남기지 않는다", () => {
  assert.equal(R.l3.step, "install", "★ 앱이 안 열렸는데 마지막 얼굴로 넘어갔다");
  assert.match(R.l3.miss, /설치를 끝낸 뒤 다시/, `한 줄: ${R.l3.miss}`); assert.doesNotMatch(R.l3.miss, /[«»]/);
  assert.deepEqual(R.l3.btn, { disabled: false, text: "라이블리 열기" }, "★ 단추가 죽은 채다 — 사람이 갇힌다");
  assert.equal(R.l3.primary, null, "설치 안내에 주 단추가 다시 섰다");
  assert.equal(R.l3.saved, 0, "★ 안 열렸는데 «여는 중» 자리를 남겼다(다시 오면 마지막 얼굴부터 본다)");
  assert.equal(R.l3.go, 1); assert.equal(R.l3.modal, true);
});
t("L4 그 뒤 다시 누르면 다시 보낸다 — 한 줄은 걷히고, 초점을 잃으면 여는 중 얼굴로 간다", () => {
  assert.equal(R.l4.go, 2); assert.equal(R.l4.missWhileTrying, ""); assert.deepEqual(R.l4.btn, { disabled: true, text: "여는 중…" });
  assert.deepEqual(R.l4.after, { step: "handoff", miss: "", saved: ["handoff"] });
});
t("L7 ★ 안 열린 줄이 뜬 뒤에도 앱으로 들어온 것을 보면 «앱에서 열렸습니다» 로 바뀐다 — 초점을 못 봤어도 갇히지 않는다", () => {
  assert.equal(R.l7.before.step, "install"); assert.ok(R.l7.before.miss, "이 행의 전제(안 열린 줄)가 서지 않았다");
  assert.equal(R.l7.step, "opened");
});
t("L8 받기 얼굴의 [앱 열기] 도 같다 — 안 열리면 받기 얼굴에 남아 한 줄로 말한다", () => {
  assert.equal(R.l8.step, "get"); assert.match(R.l8.miss, /설치를 끝낸 뒤 다시/); assert.equal(R.l8.go, 1); assert.equal(R.l8.saved, 0); assert.equal(R.l8.get, true);
});
t("L9 ★ 기다리는 중에 [브라우저에서 사용] 으로 닫으면 — 그 뒤 아무것도 그리지 않고 남기지 않는다", () => {
  assert.deepEqual(R.l9.mid, { step: "get", go: 1 });
  assert.deepEqual({ modal: R.l9.modal, cards: R.l9.cards, saved: R.l9.saved, unlock: R.l9.unlock }, { modal: false, cards: 0, saved: 0, unlock: 1 });
});
t("L10 안 열린 한 줄은 걸음을 옮기면 걷힌다 — 기다리는 중에 옮겼으면 뒤늦게 뜨지 않는다", () => {
  assert.ok(R.l10.had, "이 행의 전제(안 열린 줄)가 서지 않았다");
  assert.deepEqual(R.l10.atRecv, { step: "recv", miss: "" });
  assert.deepEqual(R.l10.back1, { step: "install", miss: "", btn: { disabled: false, text: "라이블리 열기" } });
  const fresh = { step: "install", miss: "", btn: { disabled: false, text: "라이블리 열기" } };
  assert.deepEqual(R.l10.mid, fresh, "★ 걸음을 옮겼는데 단추가 «여는 중…» 으로 죽은 채다");
  assert.deepEqual(R.l10.late, fresh, "★ 옮긴 뒤에 «열리지 않았나요» 가 뒤늦게 떴다");
});
t("M5n 여는 주소가 하나도 없으면 단추가 꺼져 있고, 눌러도 어디로도 보내지 않는다", () => {
  assert.equal(R.m5n.disabled, true);
  assert.deepEqual(R.m5n.after, { go: [], step: "install" });
});
t("M6 앱 여는 중 — [다시 열기] 는 한 번 더 보내고, [설치 방법 보기] 는 설치 안내로 되돌아간다", () => {
  assert.deepEqual(R.m6.go, [LAUNCH, LAUNCH]); assert.equal(R.m6.step, "handoff");
  assert.deepEqual(R.m6.back, { step: "install", items: 2 });
  assert.equal(R.m6pre.webLink, true, "여는 중 얼굴에 [브라우저에서 사용] 이 없다");
});
t("M7 받는 중에 나갔다가 다른 탭에서 이어 열었다 — 받은 양을 알 길이 없으니 설치 안내부터 선다(받기를 다시 시작하지 않는다)", () => {
  assert.deepEqual(R.m7, { step: "install", dl: 0 });
});
t("M8 ★ 앱으로 들어온 것을 보면 «앱에서 열렸습니다» 로 바뀐다 — 스스로 풀리지 않고, [브라우저에서 계속 사용] 을 눌러야 풀린다", () => {
  assert.ok(R.m8.asked >= 1, "문 상태를 다시 묻지 않는다");
  assert.equal(R.m8.stepWait, "handoff", "★ 아직 대기인데 바뀌었다"); assert.equal(R.m8.stillLocked, true); assert.equal(R.m8.unlock0, 0);
  assert.equal(R.m8.seen.step, "opened", "★ 문이 닫혔는데 그대로 기다리고 있다");
  assert.equal(R.m8.seen.modal, true, "★ 앱에서 열리자마자 브라우저 화면을 내줬다(앱에서 쓰게 하지 않는다)");
  assert.deepEqual(R.m8.seen.lock, [true]); assert.equal(R.m8.seen.unlock, 0);
  assert.equal(R.m8.seen.webLinks, 1); assert.equal(R.m8.seen.others, 2, "열린 얼굴의 단추는 [탭 닫기] · [브라우저에서 계속 사용] 둘이어야 한다");
  assert.equal(R.m8.seen.close, true, "★ 열린 얼굴에 [탭 닫기] 가 없다");
  assert.equal(R.m8.seen.doneSteps, R.m8.seen.steps, "진행 줄이 다 끝난 것으로 보이지 않는다");
  assert.equal(R.m8.quiet, 0, "열린 것을 본 뒤에도 문 상태를 계속 묻는다");
  assert.equal(R.m8.end.modal, false, "★ 눌렀는데 잠금이 남아 있다");
  assert.deepEqual(R.m8.end.lock, [true, false]); assert.equal(R.m8.end.unlock, 1);
  assert.deepEqual(R.m8.end.why, ["opened"], "앱을 거친 뒤 푼 것인데 까닭이 다르다(처음 설정으로 잘못 보낸다)");
  assert.equal(R.m8.end.mark, null, "앱을 거친 사람에게 «브라우저에서 사용» 표식을 남겼다");
});
t("M8c ★ 열린 뒤 아무것도 안 누르면 정한 시간 뒤 이 탭을 닫는다 — 브라우저가 막아 남으면 [탭 닫기] 가 꺼진다", () => {
  assert.equal(R.m8c.step, "opened", "열린 얼굴로 바뀌지 않았다");
  assert.equal(R.m8c.before, 0, "세기도 전에 닫았다"); assert.equal(R.m8c.enabled, true, "[탭 닫기] 가 꺼져 있다");
  assert.equal(R.m8c.after.calls, 1, `★ 정한 시간이 지났는데 탭을 닫지 않았다(닫기 ${R.m8c.after.calls}회)`);
  assert.equal(R.m8c.after.disabled, true, "브라우저가 막아 탭이 남았는데 [탭 닫기] 가 그대로 켜져 있다");
});
t("M9 초대할 수 없는 사람의 걸음 점에는 초대가 없다(3개)", () => {
  assert.equal(R.m9.steps, 3); assert.equal(R.m9.step, "get");
});
t("M11 ★ [브라우저에서 사용] — 모달이 사라지고 잠금이 풀린다. 받기 · 진행 저장 · 이동은 일어나지 않고 이 탭에 표식이 남는다", () => {
  assert.equal(R.m11.modal, false, "★ 눌렀는데 모달이 남아 있다");
  assert.deepEqual(R.m11.lock, [true, false], "★ 뒤 화면 잠금을 풀지 않았다");
  assert.equal(R.m11.unlock, 1); assert.deepEqual(R.m11.why, ["web"]);
  assert.equal(R.m11.mark, "1", "★ 이 탭에 표식이 없다 — 새로 고치면 다시 잠긴다");
  assert.equal(R.m11.dl, 0, "받기를 시작했다"); assert.equal(R.m11.legacyOpened, 0);
  assert.equal(R.m11.saved, 0, "★ 서버의 자리를 바꿨다(다른 기기 · 앱에서 이어야 한다)");
  assert.deepEqual(R.m11.go, []);
});
t("M11b 표식을 남길 수 없는 창에서도 던지지 않고 풀린다", () => {
  assert.equal(R.m11b.threw, null, R.m11b.threw); assert.equal(R.m11b.modal, false); assert.equal(R.m11b.unlock, 1); assert.equal(R.m11b.mark, null);
});
t("M12 ★ [앱 열기](이미 설치) — 받지 않고 곧장 연다: 자리 handoff · 바로 여는 주소로 한 번 · 잠금은 그대로", () => {
  assert.equal(R.m12.dl, 0, "★ 이미 설치한 사람인데 받기를 시작했다"); assert.equal(R.m12.legacyOpened, 0);
  assert.deepEqual(R.m12.go, [LAUNCH]); assert.equal(R.m12.step, "handoff");
  assert.deepEqual(R.m12.saved, [{ scene: "name", gate: { step: "handoff", slide: 0 } }]);
  assert.equal(R.m12.modal, true); assert.deepEqual(R.m12.lock, [true]); assert.equal(R.m12.unlock, 0);
});
t("M12n 여는 주소가 하나도 없으면 [앱 열기] 링크가 없다(받기와 브라우저 링크는 있다)", () => {
  assert.deepEqual(R.m12n, { open: false, web: true, get: true });
});
t("M13 ★ 표식이 있는 탭은 부팅 때 잠그지 않고 진행을 묻지 않는다 — 표식을 지우면 다시 잠근다", () => {
  assert.deepEqual(R.m13.plan, { mode: "none" }, "★ «브라우저에서 사용» 을 골랐는데 새로 고치자 다시 잠겼다");
  assert.equal(R.m13.gate, "pending", "문 상태가 바뀌었다(서버는 그대로여야 한다)");
  assert.equal(R.m13.askedWelcome, 0);
  assert.deepEqual(R.m13.cleared, { mode: "web-lock", step: "invite" });
});
t("M14 여는 중 얼굴의 [브라우저에서 사용] 도 같다 — 닫힌 뒤에는 문 상태를 더 묻지 않는다", () => {
  assert.equal(R.m14.pollsAfter, 0, "★ 닫힌 모달이 계속 문 상태를 묻는다");
  assert.equal(R.m14.modal, false); assert.deepEqual(R.m14.lock, [true, false]); assert.equal(R.m14.unlock, 1); assert.deepEqual(R.m14.why, ["web"]); assert.equal(R.m14.mark, "1");
});
t("M15 ★ 어느 얼굴의 글에도 겹화살괄호가 없다", () => {
  const names = ["invite", "invite-chips", "get", "recv", "recv-mac-blind", "install-mac", "install-win", "handoff", "opened"];   // 윈도우는 받는 중 얼굴이 없다(#6173)
  assert.deepEqual(Object.keys(R.faces).sort(), names.slice().sort(), "모으지 못한 얼굴이 있다");
  for (const k of names) { assert.ok(R.faces[k].trim().length > 10, `${k}: 글이 비었다`); assert.doesNotMatch(R.faces[k], /[«»]/, `${k}: ${R.faces[k].slice(0, 120)}`); }
});
t("M10 ★ 처음 설정을 더 나아간 사람의 자리는 덮어쓰지 않는다 — 문 자리만 얹는다", () => {
  assert.deepEqual(R.m10.plan, { mode: "web-lock", step: "invite" });
  assert.equal(R.m10.saved.length, 1);
  assert.equal(R.m10.saved[0].scene, "ai", "★ 더 나아간 사람의 자리를 인사 장면으로 되돌렸다");
  assert.deepEqual(R.m10.saved[0].state, { scene: "ai", name: "김하나", nameSet: true, uploaded: 2, uploadDone: false, gate: { step: "get", slide: 0 } });
});
t("P1 ★ 계정 체계가 없는 워크스페이스 — 문 상태를 묻지도 않는다", () => {
  assert.deepEqual(R.p1.plan, { mode: "none" }); assert.equal(R.p1.asked, 0);
});
t("P2 브라우저 · 대기 · 관리자 → 잠금 · 초대부터", () => assert.deepEqual(R.p2.plan, { mode: "web-lock", step: "invite" }));
t("P3 ★ 문 상태를 못 읽으면 잠그지 않는다", () => assert.deepEqual(R.p3.plan, { mode: "none" }));
t("P4 ★ 앱에는 모달이 없다 — 처음 오는 사람이어도, 문이 대기여도. 진행을 더 묻지 않고 문 상태는 그대로 돌려준다", () => {
  assert.deepEqual(R.p4.plan, { mode: "none" }); assert.deepEqual(R.p4.pending, { mode: "none" });
  assert.equal(R.p4.gate, "done", "처음 설정 화면이 쓸 문 상태를 돌려주지 않는다");
  assert.equal(R.p4.more, 0);
});
t("P5 앱 · 처음 설정 대상이 아니다 → 띄우지 않고 진행 · 프로필을 더 묻지 않는다", () => {
  assert.deepEqual(R.p5.plan, { mode: "none" }); assert.equal(R.p5.more, 0);
});
t("P6 ★ 읽어 둔 문 상태 — 읽힌 답은 다시 묻지 않고 쓰고(새 주소 칸 포함), 못 읽어 «대상 아님» 이 된 답은 붙들지 않고 다시 묻는다", () => {
  assert.equal(R.p6.asked, 0, "부팅이 읽은 답을 두고 또 묻는다");
  assert.equal(R.p6.state, "pending"); assert.equal(R.p6.launch, LAUNCH);
  assert.deepEqual(R.p6.download, DL, "★ 중계 주소를 읽지 않는다 — 맥이 받은 양 · 끝을 모른다");
  assert.deepEqual(R.p6.retry, { state: "pending", asked: 1 }, "★ 한 번 못 읽은 답을 붙들고 있다 — 그 창은 끝까지 옛 처음 설정을 본다");
});

t("C1 ★ 부팅 덮개 — 문이 설 수 있으면 동기로 덮는다: 불투명 · 화면 전체 · 모달과 같은 바탕 · 한 겹", () => {
  assert.equal(R.c1.did, true); assert.equal(R.c1.sync, 1, "★ 덮개가 곧바로(동기로) 서지 않는다 — 첫 그림에 워크스페이스가 보인다");
  assert.equal(R.c1.pos, "fixed"); assert.ok(Number(R.c1.z) >= 150, `z-index ${R.c1.z}`); assert.equal(R.c1.full, true, "화면 전체를 덮지 않는다");
  assert.ok(R.c1.bg && R.c1.bg !== "rgba(0, 0, 0, 0)" && !/rgba\([^)]*, 0(\.\d+)?\)/.test(R.c1.bg), `덮개가 비친다: ${R.c1.bg}`);
  assert.equal(R.c1.bg, R.c1.gateBg, "덮개와 모달의 바탕이 달라 걷힐 때 이음매가 보인다");
  assert.equal(R.c1.twice, 1, "두 번 부르면 두 겹이 된다"); assert.equal(R.c1.aria, "true");
});
t("C2 ★ 대기 — 판정 뒤에도 모달이 설 때까지 덮고, 모달이 서면 걷힌다", () => {
  assert.deepEqual(R.c2.plan, { mode: "web-lock", step: "invite" });
  assert.equal(R.c2.coverAfterPlan, 1, "★ 모달이 서기 전에 덮개를 걷었다 — 그 사이 워크스페이스가 보인다");
  assert.equal(R.c2.memo, null, "대기인데 «잠그지 않음» 표식을 남겼다");
  assert.deepEqual(R.c2.afterStart, { covers: 0, backs: 1, step: "invite" });
});
t("C3 ★ 마침 — 판정이 나오면 곧 걷고 표식을 남겨 다음 부팅은 덮지 않는다(앱을 거친 사람은 덮개를 보지 않는다)", () => {
  assert.equal(R.c3.did, true); assert.deepEqual(R.c3.plan, { mode: "none" });
  assert.equal(R.c3.covers, 0, "★ 잠그지 않는 사람의 화면을 덮개가 계속 가린다");
  assert.equal(R.c3.memo, "u1"); assert.equal(R.c3.next, false); assert.equal(R.c3.nextCovers, 0);
});
t("C4 표식이 있는데 다시 대기 — 표식을 지워 다음 부팅은 덮는다", () => {
  assert.equal(R.c4.did, false); assert.equal(R.c4.memo, null); assert.equal(R.c4.next, true);
});
t("C5 ★ 못 읽음 — 걷고(잠그지 않는다), 표식을 새로 적지도 지우지도 않는다", () => {
  assert.equal(R.c5.did, true); assert.deepEqual(R.c5.plan, { mode: "none" }); assert.equal(R.c5.covers, 0, "★ 못 읽었는데 덮개가 남아 화면이 막혔다");
  assert.equal(R.c5.memo, null, "모르는 것을 «잠그지 않음» 으로 적었다"); assert.equal(R.c5.keep, "u1", "못 읽은 판에 있던 표식을 지웠다");
});
t("C6 앱 안 · «브라우저에서 사용» 을 고른 탭 · 계정 체계 없음 — 덮지 않는다", () => {
  assert.deepEqual(R.c6, { desktop: false, web: false, self: false, covers: 0 });
});
t("C7 ★ 아무도 걷지 않아도 한도가 지나면 스스로 걷힌다", () => {
  assert.deepEqual(R.c7, { did: true, mid: 1, after: 0 });
});
t("C8 ★ 계정 서버가 느리다 — 부팅 한도에서 판정이 «없음» 이 되고 덮개가 걷힌다", () => {
  assert.equal(R.c8.did, true); assert.deepEqual(R.c8.plan, { mode: "none" }); assert.equal(R.c8.covers, 0); assert.ok(R.c8.took < 600, `한도를 넘겨 기다렸다: ${R.c8.took}ms`);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
