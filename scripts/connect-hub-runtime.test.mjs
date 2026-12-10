#!/usr/bin/env node
// #5965 연결 화면 — 실제 브라우저에서 눌러 본다(web/v2/connect-hub.ts). 판정 표는 connect-hub-view.test.mjs, 여기는 «눌렀을 때 무슨 일이 나나».
//
//  같은 화면이 두 자리에 선다 — 처음 설정(앱에 처음 들어온 사람 · 화면 전체 · 두 단계 · [라이블리 시작하기] 로 끝낸다)과 평상시([외부 앱 연결] 메뉴).
//  연결은 세션이 한다 — 줄의 [연결] 이 연결 세션에 그 앱을 맡기고 화면은 «연결하는 중»(목록 띠 · 세션 · AI 가 조작하는 브라우저)이 된다.
//  세션 화면 · 브라우저를 세우는 일은 셸이 준다(opts.drive) — 여기서는 그 자리에 가짜를 넣고 «몇 번 · 무엇으로 불렸나» 를 본다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  처음 설정
//   U1   첫 화면 · AI 1 연결 — 1단계 · 단계 표시 둘(AI 계정 · 외부 앱) · AI 줄만 보임 · 단추 [다음](주) · 소개 문단 없음
//   U1b  ★ AI 0 — 단추 [건너뛰기](주 아님) · 1단계 «안 됨»
//   U2   ★ [다음] → [라이블리 시작하기](AI 1 · 올린 파일 다 올라감) → 확인창 없이 POST 한 번 · 끝냄 표식 · 홈 · onDone 1
//   U3   진행 GET 500 → 올린 것 없음으로 끝낸다
//   U4   ★ AI 0 — [건너뛰기] → [라이블리 시작하기] → 확인창 · 그 전엔 안 보냄 · [AI 계정 연결하기] → 안 보내고 1단계로 · 다시 → [시작] → 보냄
//   U5   ★ 끝내기 500 → 그 자리 · 표식 없음 · 단추 살아 있음
//   U6   ★ 링크 — 앱 안 다른 주소 막음 · #/connect/_git 은 안에서 상세 · #/connect 는 목록으로 · 바깥 주소 통과 · 주소 그대로
//   U8   줄은 단추다 — 누르면 상세(주소 그대로) · 단계 표시를 누르면 2단계 목록
//   U10  ★ AI 줄 — 단계를 오가고 다시 읽어도 같은 노드(다시 만들지 않는다)
//   U11  단계 표시 누르기 — 2 → 외부 앱 · 1 → AI 계정
//   U14  ★ 앱 0개 · AI 0개 — 화면이 서고 단계 단추가 눌린다
//   S4   2단계 · 관리자 — 외부 앱 · 코드 저장소 · 데이터베이스가 보이고 AI 계정은 안 보인다
//   S5   (6판) ★ 2단계 — 단계 머리(h1) 하나 + 묶음 머리(h2) 셋이 차례로 외부 앱 · 코드 저장소 · 데이터베이스
//   S6   (6판) 1단계 — 2단계 머리는 숨는다   S7 (6판) 2단계 상세(띠) — 단계 머리는 숨고 묶음 머리 «외부 앱» 은 남는다
//  평상시
//   U7   단계 표시 · 끝내기 단추 없음 · 줄은 주소를 가진 링크 · 다른 주소 안 막음 · [연결 도와줘] 있음
//   U9   창 focus → 다시 읽음 · 걷은 뒤엔 안 읽음
//   U12  주소 _ai → 목록(상세 없음) / S3 주소 _git → 상세 · 지금 줄 = 코드 저장소 첫 줄 하나
//   U13  화면 글 — 겹화살괄호 0 · «쓰던 앱» 0 · «데이터 · 코드» 0
//   S1   ★ 묶음 = AI 계정 · 외부 앱 · 코드 저장소(3줄) [· 데이터베이스(6줄 — 관리자만)] · 줄마다 로고(첫 글자 타일 아님) · 등록된 것은 그 줄에 센다
//   S8   (6판) 관리형 주소(rds)로 등록된 곳은 Amazon RDS · Aurora 줄에 선다 — 드라이버 줄(MySQL)에 세지 않는다
//   S9   (6판) 넓은 화면의 목록은 한 줄에 세 칸 · 띠에서는 한 칸
//   S10  (6판) 평상시에는 단계 머리가 없다
//   S2   ★ 브라우저 있음 · 깃랩 줄 [연결] → 맡기기 0번 · 상세 _git · 지금 줄 = 깃랩 하나
//   N1   AI 2개 중 1개 연결 → 연결된 1개만 보임 · «다른 AI 연결» 줄 · 누르면 전부   N2 ★ 0개 연결 → 접지 않는다   N3 전부 연결 → 접는 줄 없음
//  연결은 세션이 한다
//   C1   ★ [연결] · AI 1 · 브라우저 있음 → 맡기기 1번(그 앱의 말) · 연결하는 중 · 세션 1번 · 브라우저 1번 · 그 줄 «연결 중»   C1b 처음 설정이면 from welcome · 머리(단계 · 끝내기)가 남는다
//   C2   ★ AI 0 · [연결] → 맡기기 0번 · 처음 설정 → 1단계 / 평상시 → 목록 · 이유 한 줄
//   C3   ★ 브라우저 세우는 길이 없다(웹) · [연결] → 맡기기 0번 · 그 앱의 상세
//   C4   맡기기가 ai:false → 세션 · 브라우저 0번 · 목록 · 이유 한 줄
//   C5   맡기기가 던짐 → 목록 그대로 · 차례 비어 있음(줄은 다시 [연결]) · 이유 한 줄
//   C6   ★ 연결하는 중에 둘째 줄 [연결] → 맡기기 2번째(둘째 앱의 말) · 세션 · 브라우저는 다시 세우지 않음 · 첫 줄 «연결 중» · 둘째 줄 «다음 차례»
//   C7   첫 줄이 연결됨으로 바뀜 → 첫 줄 ✓ · 둘째 줄 «연결 중» · 세션 노드 그대로
//   C8   브라우저가 사람에게 넘김 / 넘김 끝 → «내 차례» / «연결 중»
//   C9   [목록으로] → 목록 · 그 줄은 여전히 «연결 중» · 그 줄을 누르면 다시 연결하는 중(맡기기는 늘지 않는다)
//   C10  주소 #/connect/<앱> → 상세 · 맡기기 0번
//   C11  ★ 같은 줄 [연결] 을 두 번 빠르게 → 맡기기 1번
//   C12  맡겨 둔 동안에는 묻지 않아도 다시 읽는다 · 차례가 비면 멈춘다
//   C13  ★ 세션 화면을 이 안에 못 세웠다 → 평상시는 그 세션 화면(#/s/<id>)으로 / 처음 설정은 떠나지 않고 이유 한 줄
//   C14  머리의 [연결 도와줘] · 브라우저 있음 → 앱을 정하지 않은 일감으로 맡기고 연결하는 중
//
//  ── 2026-12-09 원준(고르기 · 창 · 하나씩 차례로 · 연결됨이 앞선다 · AI 칸) ──
//   G1   ★ 깃허브 · 깃랩은 코드 저장소에만 — 외부 앱 묶음에 없다 · 깃허브 줄 [연결] → 세션(깃허브 말) · 다른 Git 서버 [연결] → 등록 화면(맡기기 0)
//   G2   처음 설정 고르기 — 깃허브 줄은 고르는 칸 · 다른 Git 서버 · 데이터베이스는 고르는 칸이 아니다(누르면 상세)
//   P1   ★ 고르기 — 아래 띠 · 머리 단추 숨김 · [다음] 0 이면 못 누름 · 누르면 체크 · 다시 누르면 풂 · 연결됨 · 확인 필요(연결 끝) · 준비 필요는 고르는 칸 아님
//   P2   ★ [다음] → 창이 먼저(맡기기 0) · 번호 셋(승인 · AI 가 움직임 · 로그인 요청) · [취소] → 아무것도 안 함 · [시작하기] → 첫 말 = 자료 정리 승인
//        · 연결하는 중 · 왼쪽은 차례만(승인 → 고른 앱) · 머리 «3개 중 0개 완료»
//   P3   ★ 한 번에 하나 — 승인이 끝나기 전엔 다음 말이 없다 · 승인 끝 → ✓ · 알림 «Claude 승인 끝 · 다음은 슬랙» · 같은 세션에 슬랙 말
//   P4   ★ 실서비스 버그 — 슬랙이 set_scope(확인 필요)가 되면 끝 · 줄은 연결 중이 아니다 · 다음 말(노션)
//   P5   [건너뛰기] → 다음 칸 · 전부 끝 → «모두 끝났어요» + [라이블리 시작하기] · 읽기 멈춤 · 끝내기 → 평상시 화면에 연결 중이 남지 않는다
//   P6   승인이 필요 없으면 창은 두 줄 · 차례에 승인 칸 없음 · 첫 말 = 첫 앱
//   P7   ★ 지난 화면의 차례 — 세션이 사라졌으면(exists false) 걷고, 모르면(null) 남긴다
//   P8   AI 0 에서 [다음] → 창 없이 AI 계정으로
//   N1   (개편) 평상시 AI 계정 — 접지 않고 AI 마다 칸(외부 앱 칸 모양 · 3열) · «다른 AI 연결» 줄 없음 · 연결 전은 [연결]
//   N2   승인이 저장된 AI 에만 «자료 정리» 표
//
//  ── 2026-12-10 원준(#6015 «건너뛰기 누르니까 … 그냥 넘어가버림») — 앱을 고르지 않고 끝내도 자료 정리 승인은 받는다 ──
//   K1   ★ 승인 필요 · AI 1 · 고른 앱 0 · [건너뛰기] → 창이 먼저(끝내기 요청 0 · 맡기기 0) · 제목 = 승인이 남았다 · 번호 셋 · 로고 1
//   K12  창이 떠 있는데 [건너뛰기] 를 또 눌러도 창은 하나
//   K2   [취소] → 그 자리(요청 0 · 맡기기 0) · 다시 [건너뛰기] → 창 다시
//   K3   ★ [시작하기] → 맡기기 1(승인 말 · 처음 설정에서 옴) · 연결하는 중 · 차례 = 승인 칸 하나 · 끝내기 요청 0
//   K4   ★ 승인이 저장됨 → 칸 ✓ · 끝 표시 · [라이블리 시작하기] → 창 없이 요청 1 · 홈
//   K5   ★ 승인 칸 [건너뛰기] → [라이블리 시작하기] → 다시 묻지 않고 요청 1 · 홈(사람이 갇히지 않는다)
//   K6   승인 필요 없음 · [건너뛰기] → 창 없이 요청 1   K7 승인이 이미 저장됨 → 창 없이 요청 1   K8 ★ 승인 현황을 못 읽음(500) → 창 없이 요청 1
//   K9   ★ 세션에 맡길 길이 없다(웹) · 승인 필요 · 머리 [라이블리 시작하기] → 창 없이 요청 1
//   K10  AI 0 · 승인 필요 · [건너뛰기] → 종전 확인창(AI 없이 시작) · 승인 창 없음 · [시작] → 요청 1
//   K11  ★ [시작하기] 를 눌렀는데 세션을 못 열었다 → 요청 0 · 이유 한 줄 · 다시 [건너뛰기] → 창 없이 요청 1(갇히지 않는다)
//   K13  ★ 도는 차례(앱 칸만)가 있는데 머리 [라이블리 시작하기] → [시작하기] → 차례를 걷지 않고 승인 칸이 뒤에 붙는다 · 요청 0 · 맡기기 그대로 · 앞 칸이 끝나면 승인 말
//   K14  고른 차례의 승인 칸을 건너뛰고 다 끝낸 뒤 [라이블리 시작하기] → 창 없이 요청 1
//
//  크롬이 없는 면에서는 건너뛴다(크롬을 쓰는 다른 화면 시험과 같은 규약).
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
const CSS = ["01-base.css", "03-components.css", "34-service-logins.css", "41-onboarding.css", "57-connect-hub.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
if (!existsSync(path.join(ROOT, "web/v2/connect-hub.ts"))) { console.log("FAIL U0 web/v2/connect-hub.ts 가 없다 — 연결 화면이 없다\n\n0 passed, 1 failed"); process.exit(1); }
//  없는 이름(고치기 전 코드의 resetHubRun 등)은 undefined 로 둔다 — 묶기에서 죽지 않고 행마다 빨갛게 떨어지게.
const bundle = buildSync({
  //  hub-upload.ts 는 2026-12-10 에 생겼다 — 고치기 전 나무(SRC_ROOT)에 없으면 빈 것으로 묶는다(묶기에서 죽지 않고 행마다 빨갛게 떨어지게).
  stdin: { contents: (existsSync(path.join(ROOT, "web/v2/hub-upload.ts")) ? "import * as U from './web/v2/hub-upload.ts';" : "const U = {};") + " import * as H from './web/v2/connect-hub.ts'; export { bgUploadRetry } from './web/v2/bg-upload.ts'; export const renderConnectHub = H.renderConnectHub, HUB_COPY = H.HUB_COPY, resetHubRun = H.resetHubRun, HUB_POLL_MS = H.HUB_POLL_MS, resetHubUpload = U.resetHubUpload; export { state } from './web/core.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "HUB", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const calls = [];
  //  파일 올리기는 XHR 로 나간다 — 가짜로 받아 적는다(putDelay 뒤 200).
  const puts = [];
  let putDelay = 30;
  let putFail = null;   // { n, status } — 다음 n 건을 그 상태로 답한다(5xx = 일시 오류 · 4xx = 다시 보내도 같다)
  window.XMLHttpRequest = class {
    open(m, u) { this.m = m; this.u = String(u); }
    setRequestHeader() {}
    send() {
      const u = new URL(this.u, location.href); puts.push(this.m + " " + u.pathname + u.search);
      const bad = putFail && putFail.n > 0 ? (putFail.n--, putFail.status) : 0;
      setTimeout(() => { this.status = bad || 200; this.responseText = "{}"; this.onload && this.onload(); }, putDelay);
    }
  };
  const APP = (app, label, st, ready) => ({ app, label, app_ready: ready !== false, routes: [{ kind: "app", state: st }], recommended: 0, blocked_before: [] });
  const base = () => ({
    claude: true, codex: false, noAi: false,
    apps: [APP("slack", "슬랙", "connect"), APP("notion", "노션", "connect"), APP("google", "구글", "set_scope"), APP("clickup", "클릭업", "collecting"), APP("linear", "리니어", "ask_admin", false)],
    repos: [{ name: "web", clone_url: "https://github.com/acme/web.git" }, { name: "ops", clone_url: "git@git.acme.test:ops/infra.git" }],
    dbs: [{ name: "main", driver: "postgres", host: "db.internal.example.test" }, { name: "ro", driver: "mysql", host: "ro.cluster-ro-abc123.ap-northeast-2.rds.amazonaws.com" }],
    progress: null, welcomeGetFail: false, finishFail: false,
    hl: { needed: false, harnesses: [] },
  });
  let srv = base();
  const W = "/api/ui/me/welcome", ST = "/api/ui/org/connect-status";
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
    calls.push({ p, post, body: post ? String(init.body || "") : "" });
    if (p === "/api/ui/me/ai-accounts") return J({ accounts: srv.noAi ? [] : [
      { key: "claude", label: "Claude Code", installed: true, loggedIn: srv.claude },
      { key: "codex", label: "Codex", installed: true, loggedIn: srv.codex },
    ] });
    if (p === ST) return J({ prereq: { vault_ready: true, callback_url: null }, can_collect: true, gateway_url: null, apps: srv.apps });
    if (p === "/api/ui/repos") return J({ repos: srv.repos });
    if (p === "/api/ui/org/db-sources") return J({ sources: srv.dbs, envSources: [] });
    if (p === "/api/ui/me/headless") return srv.hlFail ? J({ error: "x" }, 500) : J(srv.hl);
    if (p === W && !post) return srv.welcomeGetFail ? J({ error: "x" }, 500) : J({ done: false, progress: srv.progress });
    if (p === W && post) return srv.finishFail ? J({ error: "서버가 바빠요" }, 500) : J({ ok: true });
    return J({ ok: true });
  };
  const posts = (p) => calls.filter((c) => c.post && c.p === p).map((c) => JSON.parse(c.body));
  const gets = (p) => calls.filter((c) => !c.post && c.p === p).length;
  localStorage.setItem("lively_ui_token", "t");
  const HUB = (new Function(document.getElementById("src").textContent + "\n;return HUB;"))();
  const me = (admin) => { HUB.state.me = { email: "me@example.test", display_name: "김하나", first_run: true, welcome_pending: true, scopes: admin ? ["read", "write", "admin"] : ["read", "write"], workspace: { kind: "team", hub_url: "https://app.example.test" } }; };
  //  링크를 눌렀을 때 화면이 막았나 — 화면(뿌리)의 처리 뒤에 문서에서 읽고, 실제 이동은 늘 막는다(시험 쪽이 떠나지 않게).
  let lastPrevented = null;
  document.addEventListener("click", (e) => { const a = e.target && e.target.closest && e.target.closest("a[href]"); if (!a) return; lastPrevented = e.defaultPrevented; e.preventDefault(); });
  //  셸이 주는 것(세션 화면 · 브라우저)의 가짜 — 몇 번 · 무엇으로 불렸나를 적는다.
  const mkDrive = (mode) => {
    const D = { start: [], session: [], browser: [], sDestroy: 0, bDestroy: 0, handoff: null, mode: mode || "ok", sid: "box-1", exists: undefined };
    D.api = {
      start: async (text, o) => { D.start.push({ text, fromWelcome: !!(o && o.fromWelcome) }); await sleep(20); if (D.mode === "throw") throw new Error("서버가 바빠요"); if (D.mode === "noai") return { ai: false }; return { ai: true, sessionId: D.sid }; },
      session: (h, sid) => { D.session.push(sid); if (D.mode === "nosession") throw new Error("세션 화면 고장"); const n = document.createElement("div"); n.className = "stub-term"; n.dataset.sid = sid; h.replaceChildren(n); return { destroy() { D.sDestroy++; } }; },
      browser: (h, sid, handoff) => { D.browser.push(sid); const n = document.createElement("div"); n.className = "stub-web"; h.replaceChildren(n); D.handoff = handoff; return { destroy() { D.bDestroy++; } }; },
      exists: () => D.exists,
    };
    return D;
  };
  let cur = null; let host = null;
  const mount = async (mode, o) => {
    o = o || {};
    if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } } if (host) host.remove();
    if (HUB.resetHubRun && !o.keepRun) HUB.resetHubRun();
    if (HUB.resetHubUpload && !o.keepUp) HUB.resetHubUpload();
    try { localStorage.removeItem("lively_ob_done"); } catch (_) { /* */ }
    document.getElementById("toasts").replaceChildren();
    me(!!o.admin); if (o.userId) HUB.state.me.userId = o.userId; location.hash = mode === "onboarding" ? "#/welcome" : "#/connect" + (o.pane ? "/" + o.pane : ""); await sleep(10);
    host = document.createElement("div"); document.getElementById("root").append(host);
    const log = { done: 0 };
    cur = HUB.renderConnectHub(host, { mode, pane: o.pane || null, drive: o.drive ? o.drive.api : null, onDone: () => { log.done++; } });
    for (let i = 0; i < 50; i++) { const l = host.querySelector(".cnh-loading"); if (l && l.hidden) break; await sleep(20); }
    await sleep(140);
    //  2026-12-10 — 처음 설정의 첫 단계는 파일 올리기다. 그 단계를 보는 행(o.files)이 아니면 [건너뛰기] 로 지나 AI 계정 단계에서 시작한다(종전 행들의 출발점).
    if (mode === "onboarding" && !o.files && host.querySelector(".cnh").dataset.stage === "files") { host.querySelector(".cnh-act").click(); await sleep(60); }
    return log;
  };
  const q = (s) => host.querySelector(s);
  const row = (k) => q('.cnh-row[data-key="' + k + '"]');
  const snap = () => {
    const root = q(".cnh");
    const act = q(".cnh-act"), help = q(".cnh-help"), back = q(".cnh-backtop"), more = q(".cnh-ai-more"), wrap = q(".cnh-detail-wrap"), run = q(".cnh-run");
    return {
      mode: root.dataset.mode, view: root.dataset.view, stage: root.dataset.stage || null,
      stageH: (() => { const h = q(".cnh-stage-h"); const tt = h && h.querySelector(".cnh-sec-t"); return h ? { hidden: h.hidden, tag: tt ? tt.tagName : null, text: tt ? tt.textContent : null } : null; })(),
      heads: ["apps", "code", "db"].map((k) => { const s = q('.cnh-sec[data-sec="' + k + '"]'); const tt = s && s.querySelector(".cnh-sec-t"); return [k, tt ? tt.tagName : null, tt ? tt.textContent : null]; }),
      cols: (() => { const g = q('.cnh-sec[data-sec="apps"] .cnh-rows'); if (!g) return null; const v = getComputedStyle(g).gridTemplateColumns; return v && v !== "none" ? v.trim().split(/\s+/).length : 0; })(),
      colW: Math.round(q(".cnh").getBoundingClientRect().width),
      secs: ["ai", "apps", "code", "db"].map((k) => { const s = q('.cnh-sec[data-sec="' + k + '"]'); return [k, s ? !s.hidden : null, s ? s.querySelector(".cnh-sec-t").textContent : null]; }),
      rows: Array.from(host.querySelectorAll(".cnh-row")).map((r) => { const m = r.querySelector(".cnh-row-main"), go = r.querySelector(".cnh-row-go"), rn = r.querySelector(".cnh-row-run"), ok = r.querySelector(".cnh-row-ok"); return {
        key: r.dataset.key, tone: r.dataset.tone, cur: r.getAttribute("aria-current") === "true", tag: m.tagName, href: m.getAttribute("href"),
        go: go ? go.textContent.trim() : null, goOff: go ? !!go.disabled : null, run: rn ? rn.dataset.run : null, ok: ok ? ok.textContent.trim() : null,
        logo: !!r.querySelector(".svc-tile svg path"), ini: !!r.querySelector(".svc-tile-ini"), nm: r.querySelector(".cnh-row-nm").textContent }; }),
      steps: Array.from(host.querySelectorAll(".cnh-step")).map((s) => ({ stage: s.querySelector(".cnh-step-b").dataset.stage, on: s.classList.contains("cnh-step-on"), done: s.classList.contains("cnh-step-done"), text: s.querySelector(".cnh-step-t").textContent })),
      act: act ? { kind: act.dataset.kind || null, text: act.textContent.trim(), primary: act.classList.contains("btn-primary"), hidden: act.hidden, disabled: act.disabled } : null,
      help: help ? !help.hidden : null, back: back ? !back.hidden : null,
      detail: !!wrap && !wrap.hidden && !!q(".cnh-detail"), run: !!run && !run.hidden,
      term: q(".stub-term") ? q(".stub-term").dataset.sid : null, web: !!q(".stub-web"),
      ai: Array.from(host.querySelectorAll("#cnhAiList .ob-ai-item")).map((i) => ({ ok: !!i.querySelector(".ob-ai-ok"), shown: getComputedStyle(i).display !== "none" })),
      more: more ? { hidden: more.hidden, text: more.textContent } : null,
      picks: Array.from(host.querySelectorAll(".cnh-row-pick")).map((r) => ({ key: r.dataset.key, on: r.dataset.picked === "true", aria: r.querySelector(".cnh-row-main").getAttribute("aria-checked"), shown: !r.closest("[hidden]") })),
      bar: (() => { const b = q(".cnh-pickbar"); return b ? { hidden: b.hidden, n: q(".cnh-pick-n").textContent, next: !q(".cnh-pick-next").disabled } : null; })(),
      plan: (() => { const p = q(".cnh-plan"); if (!p || p.hidden) return null; const n = p.querySelector(".cnh-plan-note"), e = p.querySelector(".cnh-plan-end");
        return { text: p.innerText, head: p.querySelector(".cnh-plan-t").textContent, note: n ? n.textContent : null, end: e ? e.querySelector(".cnh-plan-end-t").textContent : null, fin: !!(e && e.querySelector(".cnh-plan-fin")),
          steps: Array.from(p.querySelectorAll(".cnh-plan-i")).map((i) => [i.dataset.key, i.dataset.state, i.querySelector(".cnh-plan-nm").textContent, i.querySelector(".cnh-plan-sub").textContent, !!i.querySelector(".cnh-plan-skip")]) }; })(),
      groupsShown: ["apps", "code", "db"].map((k) => { const x = q('.cnh-sec[data-sec="' + k + '"]'); return !!x && !x.hidden; }),
    };
  };
  const curKeys = (s) => s.rows.filter((x) => x.cur).map((x) => x.key);
  const face = (s, k) => { const x = s.rows.find((y) => y.key === k); return x ? (x.run ? "run:" + x.run : x.ok ? "ok" : x.go ? "go:" + x.go : "none") : "없음"; };
  const toasts = () => document.getElementById("toasts").textContent;
  const modal = () => { const m = document.querySelector(".ov-back:not(.closing) > .cnh-modal"); if (!m) return null; return { title: m.querySelector(".cnh-modal-t").textContent,
    pts: Array.from(m.querySelectorAll(".cnh-pt")).map((x) => [x.querySelector(".cnh-pt-n").textContent, x.querySelector(".cnh-pt-t").textContent, x.querySelector(".cnh-pt-d").textContent]),
    logos: m.querySelectorAll(".cnh-modal-logos .svc-tile").length, text: m.innerText, bg: getComputedStyle(m).backgroundColor, go: m.querySelector(".cnh-m-go").textContent, cancel: m.querySelector(".cnh-m-cancel").textContent }; };
  const pickTile = (k) => q('.cnh-row-pick[data-key="' + k + '"] .cnh-row-main');
  const confirmBox = () => document.querySelector(".ov-confirm");
  const link = (href, target) => { const a = document.createElement("a"); a.setAttribute("href", href); if (target) a.target = target; a.textContent = "x"; q(".cnh-col").append(a); lastPrevented = null; a.click(); const r = lastPrevented; a.remove(); return r; };
  const done = () => localStorage.getItem("lively_ob_done");
  const step = async (k, fn) => { try { R[k] = await fn(); } catch (e) { R[k] = { threw: String((e && e.stack) || e).slice(0, 400) }; } };
  const press = async (el, ms) => { el.click(); await sleep(ms || 80); };

  /* ── 처음 설정 ── */
  await step("u1", async () => { await mount("onboarding"); return { s: snap(), intro: !!q(".cnh-intro"), text: q(".cnh").innerText }; });
  await step("u10", async () => {
    const n0 = q("#cnhAiList .ob-ai-item");
    await press(q(".cnh-act"));                                   // [다음] → 2단계
    const st2 = snap(); const text2 = q(".cnh").innerText;
    await press(q('.cnh-step-b[data-stage="ai"]'));               // 단계 표시 1
    const st1 = snap();
    window.dispatchEvent(new Event("focus")); await sleep(160);
    const n1 = q("#cnhAiList .ob-ai-item");
    await press(q('.cnh-step-b[data-stage="apps"]'));             // 단계 표시 2
    return { same: !!n0 && n0 === n1, st2, st1, st2b: snap(), text2 };
  });
  await step("u8", async () => {
    const m = row("app:slack").querySelector(".cnh-row-main"); const tag = m.tagName, href = m.getAttribute("href");
    await press(m); const d = snap();
    await press(q('.cnh-step-b[data-stage="apps"]')); const b = snap();
    return { tag, href, hash: location.hash, d: { view: d.view, detail: d.detail, cur: curKeys(d) }, b: { view: b.view, stage: b.stage, cur: curKeys(b), detail: b.detail } };
  });
  await step("u6", async () => {
    const r = {};
    r.elsewhere = link("#/s/abc"); r.hash1 = location.hash;
    r.open = link("#/connect/_git"); await sleep(80); let s = snap(); r.afterOpen = { view: s.view, detail: s.detail, cur: curKeys(s), hash: location.hash };
    r.clear = link("#/connect"); await sleep(80); s = snap(); r.afterClear = { view: s.view, stage: s.stage, cur: curKeys(s), hash: location.hash };
    r.outside = link("https://example.test/oauth", "_blank");
    return r;
  });
  await step("s5", async () => {
    await mount("onboarding", { admin: true }); const a = snap();
    await press(q(".cnh-act")); const b = snap();
    await press(row("app:slack").querySelector(".cnh-row-main"), 200); const c = snap();
    return { a, b, c };
  });
  await step("s4", async () => { await mount("onboarding", { admin: true }); await press(q(".cnh-act")); return snap(); });
  await step("u1b", async () => { srv.claude = false; await mount("onboarding"); return snap(); });
  await step("u4", async () => {
    const log = await mount("onboarding"); const n = posts(W).length;
    await press(q(".cnh-act")); const st = snap().stage;          // [건너뛰기] → 2단계
    await press(q(".cnh-act"), 140);                              // [라이블리 시작하기]
    const r = { st, confirm: !!confirmBox(), sentBefore: posts(W).length - n };
    { const c = document.querySelector(".ov-confirm-acts .btn-ghost"); if (c) c.click(); } await sleep(200);
    const s = snap();
    r.cancel = { sent: posts(W).length - n, confirmGone: !confirmBox(), hash: location.hash, done: done(), stage: s.stage, act: s.act };
    await press(q(".cnh-act")); await press(q(".cnh-act"), 140);
    { const ok = Array.from(document.querySelectorAll(".ov-confirm-acts button")).find((b) => !b.classList.contains("btn-ghost")); if (ok) ok.click(); } await sleep(240);
    r.go = { sent: posts(W).slice(n), done: done(), hash: location.hash, onDone: log.done };
    return r;
  });
  srv = base();
  await step("u2", async () => {
    srv.progress = { at: "x", scene: "name", state: { scene: "name", uploaded: 2, uploadDone: true, gate: { step: "handoff", slide: 0 } } };
    const log = await mount("onboarding"); const n = posts(W).length;
    await press(q(".cnh-act")); await press(q(".cnh-act"), 40);
    const confirm = !!confirmBox(); await sleep(220);
    return { confirm, sent: posts(W).slice(n), done: done(), hash: location.hash, onDone: log.done, firstRun: HUB.state.me.first_run, pending: HUB.state.me.welcome_pending };
  });
  await step("u3", async () => {
    srv = base(); srv.welcomeGetFail = true;
    const log = await mount("onboarding"); const n = posts(W).length;
    await press(q(".cnh-act")); await press(q(".cnh-act"), 260);
    return { sent: posts(W).slice(n), done: done(), hash: location.hash, onDone: log.done };
  });
  await step("u5", async () => {
    srv = base(); srv.finishFail = true;
    const log = await mount("onboarding"); const n = posts(W).length;
    await press(q(".cnh-act")); await press(q(".cnh-act"), 300);
    const s = snap();
    return { tried: posts(W).length - n, done: done(), hash: location.hash, onDone: log.done, hub: !!q(".cnh"), act: s.act, firstRun: HUB.state.me.first_run, wantText: HUB.HUB_COPY.start };
  });
  await step("u14", async () => {
    srv = base(); srv.apps = []; srv.noAi = true; srv.repos = [];
    await mount("onboarding"); const a = snap();
    await press(q(".cnh-act")); const b = snap();
    return { a: { stage: a.stage, act: a.act, ai: a.ai.length }, b: { stage: b.stage, act: b.act, apps: b.rows.filter((x) => x.key.startsWith("app:")).length, empty: !!q(".cnh-empty"), code: b.rows.filter((x) => x.key.startsWith("code:")).map((x) => x.tone) } };
  });

  /* ── 평상시 ── */
  srv = base();
  await step("u7", async () => { await mount("normal"); const s = snap(); return { s, elsewhere: link("#/s/abc"), text: q(".cnh").innerText }; });
  await step("u9", async () => { const a = gets(ST); window.dispatchEvent(new Event("focus")); await sleep(160); return { reread: gets(ST) - a }; });
  await step("s1", async () => { await mount("normal", { admin: true }); return snap(); });
  await step("u12", async () => {
    await mount("normal", { pane: "_ai" }); const a = snap();
    await mount("normal", { pane: "_git" }); const g = snap();
    return { ai: { view: a.view, detail: a.detail, aiShown: a.secs[0][1] }, git: { view: g.view, detail: g.detail, cur: curKeys(g), back: g.back, help: g.help } };
  });
  const aiTiles = () => Array.from(host.querySelectorAll("#cnhAiList .ob-ai-item")).map((i) => { const c = i.querySelector(".ob-ai-card"), ic = i.querySelector(".ob-oc-ic"), d = i.querySelector(".ob-oc-d");
    return { key: i.dataset.key || null, shown: getComputedStyle(i).display !== "none", ok: !!i.querySelector(".ob-ai-ok"), go: !!i.querySelector(".ob-ai-go"), chip: (i.querySelector(".cnh-ai-chip") || {}).textContent || null,
      h: Math.round(c.getBoundingClientRect().height), r: getComputedStyle(c).borderTopLeftRadius, icW: Math.round(ic.getBoundingClientRect().width), sub: d ? getComputedStyle(d).display : null }; });
  await step("n1", async () => {
    srv = base(); srv.hl = { needed: true, harnesses: [{ key: "claude", label: "Claude", connected: true }] };
    await mount("normal"); await sleep(200); const s = snap();
    const g = q("#cnhAiList"); const cols = getComputedStyle(g).gridTemplateColumns.trim().split(/\s+/).length;
    return { tiles: aiTiles(), more: !!q(".cnh-ai-more"), cols, text: q('.cnh-sec[data-sec="ai"]').innerText, rowH: Math.round(q(".cnh-row").getBoundingClientRect().height) };
  });
  await step("n2", async () => { srv = base(); srv.hl = { needed: true, harnesses: [{ key: "claude", label: "Claude", connected: false }] }; await mount("normal"); await sleep(200); return { tiles: aiTiles() }; });

  /* ── 연결은 세션이 한다 ── */
  const LIV = "/api/ui/me/liv/open";
  await step("c3", async () => {
    srv = base(); await mount("normal"); const n = posts(LIV).length;
    await press(row("app:slack").querySelector(".cnh-row-go"), 120); const s = snap();
    return { livOpen: posts(LIV).length - n, view: s.view, detail: s.detail, cur: curKeys(s), hash: location.hash, back: s.back, help: s.help };
  });
  let D = mkDrive();
  await step("c1", async () => {
    srv = base(); await mount("normal", { drive: D });
    const before = face(snap(), "app:slack");
    await press(row("app:slack").querySelector(".cnh-row-go"), 140); const s = snap();
    return { before, start: D.start.slice(), view: s.view, run: s.run, session: D.session.slice(), browser: D.browser.slice(), term: s.term, web: s.web, slack: face(s, "app:slack"), cur: curKeys(s), back: s.back, help: s.help, aiShown: s.secs[0][1] };
  });
  await step("c6", async () => {
    const term0 = q(".stub-term");
    await press(row("app:notion").querySelector(".cnh-row-go"), 140); const s = snap();
    return { start: D.start.slice(), session: D.session.length, browser: D.browser.length, sameTerm: !!term0 && term0 === q(".stub-term"), slack: face(s, "app:slack"), notion: face(s, "app:notion"), view: s.view };
  });
  await step("c7", async () => {
    const term0 = q(".stub-term");
    srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "collecting") : a));
    window.dispatchEvent(new Event("focus")); await sleep(180); const s = snap();
    return { slack: face(s, "app:slack"), notion: face(s, "app:notion"), sameTerm: !!term0 && term0 === q(".stub-term"), session: D.session.length, cur: curKeys(s), start: D.start.slice() };
  });
  await step("c8", async () => {
    D.handoff(true); await sleep(40); const a = face(snap(), "app:notion");
    D.handoff(false); await sleep(40); const b = face(snap(), "app:notion");
    return { on: a, off: b };
  });
  await step("c12", async () => {
    const a = gets(ST); await sleep(HUB.HUB_POLL_MS + 400); const during = gets(ST) - a;
    srv.apps = srv.apps.map((x) => (x.app === "notion" ? APP("notion", "노션", "collecting") : x));
    window.dispatchEvent(new Event("focus")); await sleep(200);
    const emptied = face(snap(), "app:notion");
    const b = gets(ST); await sleep(HUB.HUB_POLL_MS * 2 + 400);
    return { during, emptied, after: gets(ST) - b };
  });
  D = mkDrive();
  await step("c9", async () => {
    srv = base(); await mount("normal", { drive: D });
    await press(row("app:slack").querySelector(".cnh-row-go"), 140);
    await press(q(".cnh-backtop")); const a = snap();
    const r = { list: { view: a.view, slack: face(a, "app:slack"), sDestroy: D.sDestroy, bDestroy: D.bDestroy, hash: location.hash, help: a.help, back: a.back, term: a.term } };
    await press(row("app:slack").querySelector(".cnh-row-run")); const b = snap();
    r.again = { view: b.view, start: D.start.length, session: D.session.slice(), term: b.term };
    return r;
  });
  D = mkDrive();
  await step("c14", async () => {
    srv = base(); await mount("normal", { drive: D });
    await press(q(".cnh-help"), 140); const s = snap();
    return { start: D.start.slice(), view: s.view, term: s.term, run: s.rows.filter((x) => x.run).length };
  });
  D = mkDrive();
  await step("c11", async () => {
    srv = base(); await mount("normal", { drive: D });
    const b = row("app:slack").querySelector(".cnh-row-go"); b.click(); b.click();
    const mid = row("app:slack").querySelector(".cnh-row-go"); const midOff = mid ? mid.disabled : face(snap(), "app:slack");
    await sleep(160);
    return { start: D.start.length, midOff, view: snap().view };
  });
  D = mkDrive();
  await step("c10", async () => {
    srv = base(); await mount("normal", { drive: D, pane: "slack" }); const s = snap();
    return { start: D.start.length, view: s.view, detail: s.detail, cur: curKeys(s), session: D.session.length };
  });
  D = mkDrive();
  await step("s2", async () => {
    srv = base(); await mount("normal", { drive: D });
    await press(row("code:gitlab").querySelector(".cnh-row-go"), 160); const s = snap();
    const out = { start: D.start.map((x) => x.text), view: s.view, plan: s.plan.steps.map((x) => x[0]) };
    //  AI 가 조작할 브라우저가 없는 화면(브라우저로 연 웹)에서는 종전대로 등록 화면을 연다.
    await mount("normal", {}); await press(row("code:gitlab").querySelector(".cnh-row-go"), 120); const w = snap();
    out.web = { view: w.view, detail: w.detail, cur: curKeys(w), hash: location.hash };
    return out;
  });
  //  (#5999) 상세의 [연결] — 평상시에는 세션에 맡긴다. 상세를 연 뒤 줄이 바뀌어도(저장소가 하나 등록됐다) 지금 글로 맡긴다.
  D = mkDrive();
  await step("d1", async () => {
    srv = base(); srv.repos = []; await mount("normal", { drive: D, pane: "_git" }); await sleep(160);
    const bar = () => host.querySelector(".cn-aibar button");
    const had = !!bar();
    //  상세가 쥔 줄(그 칸의 첫 줄 = 깃허브)의 글이 «연결 전» → «1개 연결됨» 으로 바뀐다.
    srv.repos = [{ name: "web", clone_url: "https://github.com/acme/web.git" }];
    window.dispatchEvent(new Event("focus")); await sleep(220);
    await press(bar(), 200); const s = snap();
    const out = { had, start: D.start.map((x) => x.text), view: s.view, plan: s.plan.steps.map((x) => [x[0], x[1]]) };
    //  앱 상세 — 슬랙 «연결» 칸의 [연결].
    const D2 = mkDrive();
    await mount("normal", { drive: D2, pane: "slack" }); await sleep(220);
    const b = host.querySelector(".cn-rt-acts .btn-primary"); out.appBtn = b ? b.textContent : null;
    if (b) await press(b, 200); const a = snap();
    out.app = { start: D2.start.map((x) => x.text), view: a.view };
    //  브라우저가 없는 화면(브라우저로 연 웹) — 맡기는 줄이 서지 않는다.
    await mount("normal", { pane: "_git" }); await sleep(160); out.webBar = !!bar();
    //  데이터베이스 줄(관리자) — [연결] 이 데이터베이스 스킬의 말로 세션에 맡긴다.
    const D3 = mkDrive();
    srv = base(); await mount("normal", { drive: D3, admin: true }); await sleep(120);
    await press(row("db:supabase").querySelector(".cnh-row-go"), 200); const dbs = snap();
    out.db = { start: D3.start.map((x) => x.text), view: dbs.view, plan: dbs.plan.steps.map((x) => x[0]) };
    return out;
  });
  D = mkDrive();
  await step("c2n", async () => {
    srv = base(); srv.claude = false; await mount("normal", { drive: D });
    await press(row("app:slack").querySelector(".cnh-row-go"), 120); const s = snap();
    return { start: D.start.length, view: s.view, toast: toasts(), want: HUB.HUB_COPY.needAi, session: D.session.length, slack: face(s, "app:slack") };
  });
  D = mkDrive();
  await step("c2o", async () => {
    srv = base(); srv.claude = false; await mount("onboarding", { drive: D });
    await press(q(".cnh-act")); const st = snap().stage;
    await press(pickTile("app:slack"), 40); await press(q(".cnh-pick-next"), 120); const s = snap();
    return { st, start: D.start.length, stage: s.stage, view: s.view, toast: toasts(), want: HUB.HUB_COPY.needAi, hash: location.hash, modal: !!modal() };
  });
  D = mkDrive("noai");
  await step("c4", async () => {
    srv = base(); await mount("normal", { drive: D });
    await press(row("app:slack").querySelector(".cnh-row-go"), 140); const s = snap();
    return { start: D.start.length, view: s.view, session: D.session.length, browser: D.browser.length, toast: toasts(), want: HUB.HUB_COPY.needAi, slack: face(s, "app:slack") };
  });
  D = mkDrive("throw");
  await step("c5", async () => {
    srv = base(); await mount("normal", { drive: D });
    await press(row("app:slack").querySelector(".cnh-row-go"), 140); const s = snap();
    return { start: D.start.length, view: s.view, session: D.session.length, toast: toasts(), want: HUB.HUB_COPY.openFail, slack: face(s, "app:slack"), goOff: s.rows.find((x) => x.key === "app:slack").goOff, runs: s.rows.filter((x) => x.run).length };
  });
  const pickStart = async (keys) => { await press(q(".cnh-act")); for (const k of keys) await press(pickTile(k), 40); await press(q(".cnh-pick-next"), 60); await press(document.querySelector(".cnh-m-go"), 160); };
  D = mkDrive();
  await step("c1b", async () => {
    srv = base(); await mount("onboarding", { drive: D });
    await pickStart(["app:slack"]); const s = snap();
    return { start: D.start.slice(), view: s.view, stage: s.stage, steps: s.steps.length, act: s.act, term: s.term, web: s.web, slack: face(s, "app:slack"), hash: location.hash };
  });
  D = mkDrive("nosession");
  await step("c13n", async () => {
    srv = base(); await mount("normal", { drive: D });
    await press(row("app:slack").querySelector(".cnh-row-go"), 160);
    return { start: D.start.length, hash: location.hash };
  });
  D = mkDrive("nosession");
  await step("c13o", async () => {
    srv = base(); await mount("onboarding", { drive: D });
    await pickStart(["app:slack"]); await sleep(60); const s = snap();
    return { start: D.start.length, hash: location.hash, view: s.view, stage: s.stage, run: s.run, toast: toasts(), want: HUB.HUB_COPY.openFail };
  });

  /* ── 2026-12-09 — 깃허브 · 깃랩 · 고르기 · 창 · 차례 ── */
  const GHAPPS = () => [...base().apps, APP("github", "깃허브", "connect"), { app: "gitlab", label: "깃랩", app_ready: null, routes: [{ kind: "token", state: "connect" }], recommended: 0, blocked_before: [] }];
  D = mkDrive();
  await step("g1", async () => {
    srv = base(); srv.apps = GHAPPS(); srv.repos = []; await mount("normal", { drive: D }); const s = snap();
    const gh = s.rows.find((x) => x.key === "code:github");
    await press(row("code:other").querySelector(".cnh-row-go"), 120); const o = snap();
    const r = { apps: s.rows.filter((x) => x.key.startsWith("app:")).map((x) => x.key), code: s.rows.filter((x) => x.key.startsWith("code:")).map((x) => [x.key, x.tag, x.href, x.go]), ghLogo: gh.logo, otherStart: D.start.map((x) => x.text), other: { view: o.view, plan: o.plan.steps.map((x) => x[0]) } };
    const before = D.start.length;
    await mount("normal", { drive: D }); await press(row("code:github").querySelector(".cnh-row-go"), 160); const g = snap();
    r.gh = { start: D.start.slice(before), view: g.view, plan: g.plan };
    return r;
  });
  await step("g2", async () => {
    srv = base(); srv.apps = GHAPPS(); srv.repos = []; await mount("onboarding", { drive: mkDrive(), admin: true });
    await press(q(".cnh-act")); const s = snap();
    await press(row("code:other").querySelector(".cnh-row-main"), 120); const d = snap();
    return { picks: s.picks.map((x) => x.key), otherTag: s.rows.find((x) => x.key === "code:other").tag, db: s.rows.filter((x) => x.key.startsWith("db:")).length, d: { view: d.view, detail: d.detail, cur: curKeys(d) } };
  });
  const SEAT_HL = () => ({ needed: true, harnesses: [{ key: "claude", label: "Claude", connected: false }, { key: "codex", label: "Codex", connected: false }] });
  D = mkDrive();
  await step("p1", async () => {
    srv = base(); srv.hl = SEAT_HL(); await mount("onboarding", { drive: D });
    await press(q(".cnh-act")); const a = snap();
    await press(pickTile("app:slack"), 40); const b = snap();
    await press(pickTile("app:notion"), 40); const c = snap();
    await press(pickTile("app:notion"), 40); const d = snap();
    return { a: { stage: a.stage, act: a.act, bar: a.bar, picks: a.picks.map((x) => [x.key, x.on]), faces: ["app:clickup", "app:google", "app:linear"].map((k) => face(a, k)) },
      b: { bar: b.bar, slack: b.picks.find((x) => x.key === "app:slack") }, c: c.bar, d: { bar: d.bar, notion: d.picks.find((x) => x.key === "app:notion") }, start: D.start.length };
  });
  await step("p2", async () => {
    await press(pickTile("app:notion"), 40);                         // 슬랙 · 노션을 고른 채
    await press(q(".cnh-pick-next"), 80);
    const m1 = modal(); const r = { m1, startAtModal: D.start.length, view1: snap().view };
    await press(document.querySelector(".cnh-m-cancel"), 120);
    const s = snap(); r.cancel = { modal: !!modal(), start: D.start.length, view: s.view, picks: s.picks.filter((x) => x.on).map((x) => x.key), bar: s.bar };
    await press(q(".cnh-pick-next"), 80); await press(document.querySelector(".cnh-m-go"), 180);
    const g = snap(); r.go = { modal: !!modal(), start: D.start.slice(), view: g.view, stage: g.stage, plan: g.plan, groups: g.groupsShown, term: g.term, web: g.web, act: g.act, bar: g.bar };
    return r;
  });
  await step("p3", async () => {
    window.dispatchEvent(new Event("focus")); await sleep(200);
    const a = { start: D.start.length, plan: snap().plan };
    srv.hl = { needed: true, harnesses: [{ key: "claude", label: "Claude", connected: true }] };
    window.dispatchEvent(new Event("focus")); await sleep(240); const s = snap();
    return { a, start: D.start.slice(), plan: s.plan, sameSession: D.session.length, slack: face(s, "app:slack") };
  });
  await step("p4", async () => {
    srv.apps = srv.apps.map((x) => (x.app === "slack" ? APP("slack", "슬랙", "set_scope") : x));
    window.dispatchEvent(new Event("focus")); await sleep(240); const s = snap();
    const slackRow = s.rows.find((x) => x.key === "app:slack");
    return { start: D.start.slice(), plan: s.plan, slack: face(s, "app:slack"), slackSub: row("app:slack").querySelector(".cnh-row-sub") ? row("app:slack").querySelector(".cnh-row-sub").textContent : null, tone: slackRow.tone };
  });
  await step("p5", async () => {
    await press(q(".cnh-plan-skip"), 160); const s = snap();
    const a = gets(ST); await sleep(HUB.HUB_POLL_MS * 2 + 400); const after = gets(ST) - a;
    const n = posts(W).length;
    await press(q(".cnh-plan-fin"), 320);
    const fin = { sent: posts(W).length - n, hash: location.hash };
    await mount("normal", { drive: mkDrive(), keepRun: true }); const m = snap();
    return { start: D.start.length, plan: s.plan, after, fin, normal: { slack: face(m, "app:slack"), notion: face(m, "app:notion"), runs: m.rows.filter((x) => x.run).length } };
  });
  D = mkDrive();
  await step("p6", async () => {
    srv = base(); srv.hl = { needed: false, harnesses: [] }; await mount("onboarding", { drive: D });
    await press(q(".cnh-act")); await press(pickTile("app:notion"), 40); await press(pickTile("app:slack"), 40); await press(q(".cnh-pick-next"), 80);
    const m = modal(); await press(document.querySelector(".cnh-m-go"), 180); const s = snap();
    return { m, start: D.start.slice(), plan: s.plan };
  });
  await step("p7", async () => {
    srv = base(); const A = mkDrive(); await mount("normal", { drive: A });
    await press(row("app:slack").querySelector(".cnh-row-go"), 140);
    const B = mkDrive(); B.exists = null; await mount("normal", { drive: B, keepRun: true }); const kept = face(snap(), "app:slack");
    const C = mkDrive(); C.exists = false; await mount("normal", { drive: C, keepRun: true }); const gone = face(snap(), "app:slack");
    return { kept, gone };
  });

  /* ── (#6015) 앱을 고르지 않고 끝내도 자료 정리 승인은 받는다 ── */
  const GPT = () => { srv = base(); srv.claude = false; srv.codex = true; srv.hl = SEAT_HL(); };
  const modalN = () => document.querySelectorAll(".ov-back:not(.closing) > .cnh-modal").length;
  D = mkDrive();
  await step("k1", async () => {
    GPT(); await mount("onboarding", { drive: D });
    await press(q(".cnh-act")); const n0 = posts(W).length;          // [다음] → 2단계(고르기 · 고른 것 0)
    await press(q(".cnh-pick-next"), 140);
    const r = { m: modal(), sent: posts(W).length - n0, start: D.start.length, view: snap().view, hash: location.hash };
    await press(q(".cnh-pick-next"), 140); r.modals = modalN();      // K12
    await press(document.querySelector(".cnh-m-cancel"), 160);
    const s = snap(); r.cancel = { modal: !!modal(), sent: posts(W).length - n0, start: D.start.length, view: s.view, stage: s.stage, bar: s.bar, hash: location.hash, done: done() };
    await press(q(".cnh-pick-next"), 140); r.again = modalN();
    return r;
  });
  await step("k3", async () => {
    const n0 = posts(W).length;
    await press(document.querySelector(".cnh-m-go"), 220); const s = snap();
    return { modal: !!modal(), start: D.start.slice(), view: s.view, stage: s.stage, plan: s.plan, term: s.term, web: s.web, bar: s.bar, sent: posts(W).length - n0, hash: location.hash };
  });
  await step("k4", async () => {
    srv.hl = { needed: true, harnesses: [{ key: "codex", label: "Codex", connected: true }] };
    window.dispatchEvent(new Event("focus")); await sleep(280); const s = snap(); const n0 = posts(W).length;
    await press(q(".cnh-plan-fin"), 340);
    return { plan: s.plan, start: D.start.length, modal: !!modal(), sent: posts(W).length - n0, hash: location.hash, done: done() };
  });
  await step("k5", async () => {
    const X = mkDrive(); GPT(); await mount("onboarding", { drive: X });
    await press(q(".cnh-act")); await press(q(".cnh-pick-next"), 140); await press(document.querySelector(".cnh-m-go"), 220);
    await press(q(".cnh-plan-skip"), 200); const s = snap(); const n0 = posts(W).length;
    await press(q(".cnh-plan-fin"), 340);
    return { plan: s.plan, start: X.start.length, modal: !!modal(), sent: posts(W).length - n0, hash: location.hash };
  });
  //  [건너뛰기] 한 번 — 창이 떴나 · 끝내기 요청이 갔나.
  const skipOnce = async (setup, o) => {
    const X = mkDrive(); GPT(); setup(); await mount("onboarding", { drive: o && o.web ? null : X });
    await press(q(".cnh-act")); const n0 = posts(W).length;
    await press(q(o && o.web ? ".cnh-act" : ".cnh-pick-next"), 340);
    const r = { modal: modalN(), sent: posts(W).length - n0, hash: location.hash, start: X.start.length, bar: !!q(".cnh-pickbar") };
    const m = document.querySelector(".cnh-m-cancel"); if (m) { m.click(); await sleep(120); }
    return r;
  };
  await step("k6", () => skipOnce(() => { srv.hl = { needed: false, harnesses: [] }; }));
  await step("k7", () => skipOnce(() => { srv.hl = { needed: true, harnesses: [{ key: "codex", label: "Codex", connected: true }] }; }));
  await step("k8", () => skipOnce(() => { srv.hlFail = true; }));
  await step("k9", () => skipOnce(() => { /* 승인 필요 그대로 */ }, { web: true }));
  await step("k10", async () => {
    const X = mkDrive(); GPT(); srv.codex = false; await mount("onboarding", { drive: X });
    await press(q(".cnh-act")); const n0 = posts(W).length;          // AI 0 — [건너뛰기] → 2단계
    await press(q(".cnh-pick-next"), 160);
    const r = { confirm: !!confirmBox(), modal: modalN(), sentBefore: posts(W).length - n0 };
    { const ok = Array.from(document.querySelectorAll(".ov-confirm-acts button")).find((b) => !b.classList.contains("btn-ghost")); if (ok) ok.click(); } await sleep(340);
    r.after = { modal: modalN(), sent: posts(W).length - n0, hash: location.hash, start: X.start.length };
    const m = document.querySelector(".cnh-m-cancel"); if (m) { m.click(); await sleep(120); }
    return r;
  });
  await step("k11", async () => {
    const X = mkDrive("throw"); GPT(); await mount("onboarding", { drive: X });
    await press(q(".cnh-act")); const n0 = posts(W).length;
    await press(q(".cnh-pick-next"), 140); await press(document.querySelector(".cnh-m-go"), 260);
    const s = snap(); const r = { first: { start: X.start.length, sent: posts(W).length - n0, view: s.view, plan: s.plan, hash: location.hash, toast: toasts(), want: HUB.HUB_COPY.openFail } };
    await press(q(".cnh-pick-next"), 340);
    r.second = { modal: modalN(), start: X.start.length, sent: posts(W).length - n0, hash: location.hash };
    const m = document.querySelector(".cnh-m-cancel"); if (m) { m.click(); await sleep(120); }
    return r;
  });
  await step("k13", async () => {
    const X = mkDrive(); GPT(); await mount("onboarding", { drive: X });
    await press(q(".cnh-act"));
    await press(row("app:clickup").querySelector(".cnh-row-main"), 140);     // 고르는 칸이 아닌 줄 → 상세(띠)
    await press(row("app:slack").querySelector(".cnh-row-go"), 200);         // 띠의 [연결] → 앱 칸만 있는 차례
    const a = snap(); const n0 = posts(W).length;
    await press(q(".cnh-act"), 160);                                         // 머리 [라이블리 시작하기]
    const r = { before: { plan: a.plan && a.plan.steps, start: X.start.length, act: a.act }, m: modal(), sentAtModal: posts(W).length - n0 };
    await press(document.querySelector(".cnh-m-go"), 220); const b = snap();
    r.go = { modal: modalN(), plan: b.plan && b.plan.steps, head: b.plan && b.plan.head, start: X.start.slice(), sent: posts(W).length - n0, view: b.view, session: X.session.length, hash: location.hash };
    srv.apps = srv.apps.map((x) => (x.app === "slack" ? APP("slack", "슬랙", "collecting") : x));
    window.dispatchEvent(new Event("focus")); await sleep(300); const c = snap();
    r.next = { plan: c.plan && c.plan.steps, start: X.start.map((x) => x.text) };
    return r;
  });
  await step("k14", async () => {
    const X = mkDrive(); GPT(); await mount("onboarding", { drive: X });
    await press(q(".cnh-act")); await press(pickTile("app:slack"), 40); await press(q(".cnh-pick-next"), 80); await press(document.querySelector(".cnh-m-go"), 220);
    await press(q(".cnh-plan-skip"), 200); await press(q(".cnh-plan-skip"), 200); const s = snap(); const n0 = posts(W).length;
    await press(q(".cnh-plan-fin"), 340);
    return { plan: s.plan && s.plan.steps.map((x) => [x[0], x[1]]), end: s.plan && s.plan.end, modal: modalN(), sent: posts(W).length - n0, hash: location.hash };
  });

  // U9 — 걷은 뒤에는 읽지 않는다
  await step("u9b", async () => {
    srv = base(); await mount("normal");
    const alive0 = cur.alive(); cur.destroy(); const b = gets(ST);
    window.dispatchEvent(new Event("focus")); await sleep(160);
    const r = { alive0, alive: cur.alive(), reread: gets(ST) - b }; cur = null; return r;
  });

  /* ── (2026-12-10 원준) 처음 설정 1단계 — 파일 올리기 ── */
  const PROG = "/api/ui/me/welcome/progress", LIVP = "/api/ui/me/liv-profile";
  const fsnap = () => {
    const s = snap(); const f = q('.cnh-sec[data-sec="files"]'); const tt = f && f.querySelector(".cnh-sec-t");
    return { stage: s.stage, view: s.view, steps: s.steps, act: s.act ? { kind: s.act.kind, text: s.act.text, primary: s.act.primary, hidden: s.act.hidden } : null,
      files: f ? { hidden: f.hidden, tag: tt ? tt.tagName : null, title: tt ? tt.textContent : null, btns: Array.from(f.querySelectorAll("[data-up]")).map((b) => b.dataset.up + ":" + b.textContent.trim()),
        drop: !!f.querySelector(".cnh-up-drop"), stat: (f.querySelector(".cnh-up-stat") || {}).textContent || "" } : null,
      shown: ["ai", "apps", "code", "db"].filter((k) => { const x = q('.cnh-sec[data-sec="' + k + '"]'); return !!x && !x.hidden; }), stageH: s.stageH && !s.stageH.hidden };
  };
  const pickFiles = async (names) => {
    q('.cnh-sec[data-sec="files"] [data-up="files"]').click(); await sleep(20);
    const inp = Array.from(document.querySelectorAll('body > input[type="file"]')).pop();
    const dt = new DataTransfer(); for (const n of names) dt.items.add(new File([n], n, { type: "text/plain" }));
    if (inp) { inp.files = dt.files; inp.dispatchEvent(new Event("change")); }
    await sleep(30);
    return !!inp;
  };
  const upSaves = (n0) => posts(PROG).slice(n0);
  await step("f1", async () => {
    srv = base(); const w0 = gets(W); await mount("onboarding", { files: true });
    return { s: fsnap(), text: q(".cnh").innerText, readW: gets(W) - w0 };
  });
  await step("f2", async () => {
    const n0 = posts(PROG).length, x0 = puts.length, l0 = posts(LIVP).length;
    await press(q(".cnh-act")); const s = fsnap();
    return { s, saves: posts(PROG).length - n0, puts: puts.length - x0, marks: posts(LIVP).length - l0, focus: document.activeElement && document.activeElement.textContent };
  });
  await step("f10", async () => {
    srv = base(); await mount("onboarding", { files: true });
    const n0 = posts(PROG).length, x0 = puts.length;
    const input = await pickFiles([]);
    return { input, s: fsnap(), saves: posts(PROG).length - n0, puts: puts.length - x0, toast: toasts(), want: HUB.HUB_COPY.filesNone };
  });
  await step("f3", async () => {
    srv = base(); srv.progress = { at: "x", scene: "name", state: { scene: "name", name: "김하나", nameSet: true, gate: { step: "handoff", slide: 0 } } };
    await mount("onboarding", { files: true });
    const n0 = posts(PROG).length, x0 = puts.length, l0 = posts(LIVP).length;
    putDelay = 200;
    const input = await pickFiles(["회사소개-f3.txt", "매출-f3.csv"]);
    const early = { s: fsnap(), saves: upSaves(n0), marks: posts(LIVP).length - l0 };
    await sleep(700); putDelay = 30;
    return { input, early, end: { s: fsnap(), saves: upSaves(n0), marks: posts(LIVP).slice(l0), puts: puts.slice(x0) } };
  });
  await step("f11", async () => {
    await press(q(".cnh-act")); const atAi = fsnap().stage;                       // [다음] → AI 계정
    await press(q('.cnh-step-b[data-stage="files"]')); const s = fsnap();        // 단계 표시 1 → 파일 올리기로 돌아옴
    return { atAi, s };
  });
  await step("f6", async () => {
    const n0 = posts(W).length;
    await press(q(".cnh-act")); await press(q(".cnh-act")); const st = fsnap().stage;   // → AI → 외부 앱
    await press(q(".cnh-act"), 340);                                                    // [라이블리 시작하기]
    return { st, sent: posts(W).slice(n0), hash: location.hash };
  });
  await step("f5", async () => {
    srv = base(); await mount("onboarding", { files: true });
    const n0 = posts(W).length, l0 = posts(LIVP).length, p0 = posts(PROG).length;
    putDelay = 2500;
    await pickFiles(["제품소개-f5.txt", "고객-f5.csv"]);
    await press(q(".cnh-act")); const a = fsnap().stage; await press(q(".cnh-act")); const b = fsnap().stage;
    await press(q(".cnh-act"), 340);
    const atFinish = { sent: posts(W).slice(n0), marks: posts(LIVP).length - l0, hash: location.hash };
    cur.destroy(); host.remove(); cur = null;                                            // 셸이 처음 설정을 걷는다
    await sleep(4000); putDelay = 30;
    return { a, b, atFinish, after: { marks: posts(LIVP).slice(l0), last: upSaves(p0).slice(-1)[0] } };
  });
  await step("f7", async () => {
    srv = base(); srv.progress = { at: "x", scene: "name", state: { scene: "name", uploaded: 3, uploadDone: true, gate: { step: "handoff", slide: 0 } } };
    await mount("onboarding", { files: true });
    const s = fsnap(); const x0 = puts.length, p0 = posts(PROG).length;
    await press(q('.cnh-step-b[data-stage="files"]')); const back = fsnap();
    await press(q(".cnh-act")); await press(q(".cnh-act")); const n0 = posts(W).length; await press(q(".cnh-act"), 340);
    return { s, back, sent: posts(W).slice(n0), puts: puts.length - x0, saves: posts(PROG).length - p0 };
  });
  await step("f8", async () => {
    srv = base(); srv.welcomeGetFail = true; await mount("onboarding", { files: true });
    const s = fsnap(); const n0 = posts(PROG).length, x0 = puts.length, l0 = posts(LIVP).length, w0 = gets(W);
    await pickFiles(["혼자-f8.txt"]); await sleep(300);
    const r = { s, saves: upSaves(n0).length, puts: puts.length - x0, marks: posts(LIVP).slice(l0), reread: gets(W) - w0, after: fsnap() };
    await press(q(".cnh-act")); await press(q(".cnh-act")); const f0 = posts(W).length; await press(q(".cnh-act"), 340);
    r.sent = posts(W).slice(f0);
    return r;
  });
  await step("f8b", async () => {
    //  처음 읽기는 실패했고, 적기 전에 다시 읽으니 더 나아간 진행이 있다 — 그 위에 얹는다
    srv = base(); srv.welcomeGetFail = true; await mount("onboarding", { files: true });
    const st = fsnap().stage; const n0 = posts(PROG).length;
    srv.welcomeGetFail = false; srv.progress = { at: "x", scene: "ai", state: { scene: "ai", name: "김하나", nameSet: true } };
    await pickFiles(["다시읽기-f8b.txt"]); await sleep(300);
    return { st, saves: upSaves(n0) };
  });
  await step("f12", async () => {
    //  같은 문서에서 사람이 바뀌면 올린 수를 처음부터 센다 · 같은 사람이면 그대로다
    srv = base(); await mount("onboarding", { files: true, userId: "u1" });
    await pickFiles(["내것-f12.txt"]); await sleep(200);
    await mount("onboarding", { files: true, keepUp: true, userId: "u1" }); const same = fsnap();
    await mount("onboarding", { files: true, keepUp: true, userId: "u2" }); const other = fsnap();
    return { same: { stage: same.stage, done: same.steps[0].done }, other: { stage: other.stage, done: other.steps[0].done, stat: other.files.stat, act: other.act.kind } };
  });
  await step("f13", async () => {
    //  못 올린 것이 남아 있는 동안은 «다 올렸다» 를 남기지 않는다 — 다시 올려 다 올라가면 그때 남긴다
    srv = base(); await mount("onboarding", { files: true });
    const l0 = posts(LIVP).length, n0 = posts(PROG).length, x0 = puts.length;
    putFail = { n: 1, status: 403 };
    await pickFiles(["막힘-f13.txt", "통과-f13.txt"]); await sleep(400);
    const failed = { marks: posts(LIVP).length - l0, stat: fsnap().files.stat, dones: upSaves(n0).map((b) => b.state.uploadDone) };
    HUB.bgUploadRetry(); await sleep(400);
    const r = { failed, marks: posts(LIVP).slice(l0), last: upSaves(n0).slice(-1)[0].state, stat: fsnap().files.stat, puts: puts.length - x0 };
    //  일시 오류(5xx)는 스스로 다시 보낸다
    await mount("onboarding", { files: true });
    const l1 = posts(LIVP).length, x1 = puts.length;   // 화면을 세우며 나가는 프로필 요청 뒤부터 센다
    putFail = { n: 1, status: 503 };
    await pickFiles(["잠깐-f13.txt"]); await sleep(300);
    const mid = { marks: posts(LIVP).length - l1, stat: fsnap().files.stat };
    await sleep(2500); putFail = null;
    r.auto = { mid, marks: posts(LIVP).slice(l1), puts: puts.length - x1, stat: fsnap().files.stat };
    return r;
  });
  await step("f14", async () => {
    srv = base(); await mount("onboarding", { files: true });
    const before = document.querySelectorAll('body > input[type="file"]').length;
    q('.cnh-sec[data-sec="files"] [data-up="files"]').click(); await sleep(20);
    const open = document.querySelectorAll('body > input[type="file"]').length - before;
    const inp = Array.from(document.querySelectorAll('body > input[type="file"]')).pop();
    if (inp) inp.dispatchEvent(new Event("cancel")); await sleep(20);
    return { open, left: document.querySelectorAll('body > input[type="file"]').length - before, saves: 0 };
  });
  await step("f9", async () => { srv = base(); await mount("normal"); return { files: !!q('.cnh-sec[data-sec="files"]'), up: host.querySelectorAll("[data-up], .cnh-up-drop").length, steps: host.querySelectorAll(".cnh-step").length }; });

  /* ── (2026-12-10 원준) 외부 앱 단계의 아래 띠는 [다음] 하나 — 고른 것이 없어도 눌리고, 그때는 끝내기다 ── */
  await step("bar1", async () => {
    const X = mkDrive(); srv = base(); await mount("onboarding", { drive: X });
    await press(q(".cnh-act")); const s = snap();
    const r = { stage: s.stage, bar: s.bar, skip: host.querySelectorAll(".cnh-pick-skip").length, btns: Array.from(q(".cnh-pickbar").querySelectorAll("button")).map((b) => b.textContent.trim()), actHidden: s.act.hidden };
    //  B4 — 정확히 하나를 고르고 [다음] → 차례 창(끝내기 요청 없음)
    const n0 = posts(W).length;
    await press(pickTile("app:slack"), 40); await press(q(".cnh-pick-next"), 120);
    const m = modal(); r.one = { title: m && m.title, sent: posts(W).length - n0, start: X.start.length, nextOff: q(".cnh-pick-next").disabled };
    await press(document.querySelector(".cnh-m-cancel"), 160);
    r.afterCancel = { nextOff: q(".cnh-pick-next").disabled, modal: modalN() };
    //  B2 — 고른 것을 풀고(0개) [다음] 을 연달아 두 번 → 창 없이 끝내기 요청 한 번
    await press(pickTile("app:slack"), 40);
    const b0 = snap().bar; q(".cnh-pick-next").click(); q(".cnh-pick-next").click(); await sleep(400);
    r.zero = { bar: b0, modal: modalN(), sent: posts(W).slice(n0), start: X.start.length, hash: location.hash, done: done() };
    return r;
  });
  await step("bar8", async () => {
    const X = mkDrive(); srv = base(); srv.finishFail = true; await mount("onboarding", { drive: X });
    await press(q(".cnh-act")); const n0 = posts(W).length;
    await press(q(".cnh-pick-next"), 340);
    const b = q(".cnh-pick-next");
    return { tried: posts(W).length - n0, btn: { disabled: b.disabled, text: b.textContent.trim() }, hash: location.hash, done: done(), toast: toasts() };
  });

  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "connect-hub-", virtualTimeBudget: 150000, timeoutMs: 240000, args: ["--window-size=1280,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);
if (process.env.HUB_DUMP) console.log(JSON.stringify(R[process.env.HUB_DUMP], null, 1));   // 장면 하나를 그대로 본다(고칠 때)
const got = (k) => { const v = R[k]; assert.ok(v, `${k} — 그 장면까지 못 갔다`); assert.ok(!v.threw, `${k} — 화면이 그 모양이 아니다: ${v.threw}`); return v; };
const keys = (s, pre) => s.rows.filter((x) => x.key.startsWith(pre)).map((x) => x.key);
const sec = (s, k) => s.secs.find((x) => x[0] === k);
//  세션에 넣는 첫 말 — «브라우저를 직접 조작해서» 를 싣는다(#5965 · 판정은 connect-hub-view.test.mjs B8).
const HOW = " 옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.";
const SLACK = "라이블리 liv-connect 스킬로 슬랙 연결해 줘." + HOW, NOTION = "라이블리 liv-connect 스킬로 노션 연결해 줘." + HOW;

t("U1 처음 설정의 AI 계정 단계 — 단계 표시 셋(파일 올리기 · AI 계정 · 외부 앱) · AI 줄만 보이고 단추는 [다음]", () => {
  const { s, intro } = got("u1");
  assert.equal(s.mode, "onboarding"); assert.equal(s.stage, "ai"); assert.equal(s.view, "list");
  //  둘째 단계의 «됨» 은 연결된 앱 · 저장소가 있어서다(이 판의 서버에는 클릭업과 저장소 둘이 연결돼 있다).
  assert.deepEqual(s.steps, [{ stage: "files", on: false, done: false, text: "파일 올리기" }, { stage: "ai", on: true, done: true, text: "AI 계정" }, { stage: "apps", on: false, done: true, text: "외부 앱" }]);
  assert.equal(sec(s, "ai")[1], true); assert.deepEqual([sec(s, "apps")[1], sec(s, "code")[1], sec(s, "db")[1]], [false, false, false], "★ 1단계에 앱 묶음이 보인다 — AI 보다 먼저 누른다");
  assert.deepEqual({ kind: s.act.kind, text: s.act.text, primary: s.act.primary, hidden: s.act.hidden }, { kind: "next", text: "다음", primary: true, hidden: false });
  assert.deepEqual(s.ai.map((x) => x.ok), [true, false]); assert.equal(intro, false, "소개 문단이 있다");
});
t("U1b ★ 연결된 AI 가 0 이면 단추는 흐린 [건너뛰기] 이고 AI 계정 단계는 «안 됨» 이다", () => {
  const s = got("u1b");
  assert.deepEqual({ kind: s.act.kind, text: s.act.text, primary: s.act.primary }, { kind: "skip", text: "건너뛰기", primary: false });
  assert.deepEqual([s.steps[1].stage, s.steps[1].done], ["ai", false]);
});
t("U2 ★ 끝내기 — [다음] → [라이블리 시작하기]: 확인창 없이 한 번 보낸다. 끝냄 표식을 남기고 홈으로 간다", () => {
  const r = got("u2");
  assert.equal(r.confirm, false, "AI 가 연결돼 있는데 확인을 묻는다");
  assert.deepEqual(r.sent, [{ name: null, next: "later", upload: "done" }]);
  assert.equal(r.done, "1"); assert.equal(r.hash, "#/"); assert.equal(r.onDone, 1);
  assert.equal(r.firstRun, false, "★ 끝냈는데 이 화면이 아직 «처음» 으로 안다"); assert.equal(r.pending, false);
});
t("U3 진행을 못 읽어도 끝낸다 — 올린 것 없음으로 보낸다", () => {
  const r = got("u3");
  assert.deepEqual(r.sent, [{ name: null, next: "later" }]); assert.equal(r.done, "1"); assert.equal(r.hash, "#/"); assert.equal(r.onDone, 1);
});
t("U4 ★ 연결된 AI 가 없으면 한 번 묻는다 — [AI 계정 연결하기] 는 보내지 않고 1단계로 돌려보낸다. [시작] 을 고르면 그때 보낸다", () => {
  const r = got("u4");
  assert.equal(r.st, "apps", "[건너뛰기] 가 2단계로 넘기지 않는다 — 사람이 갇힌다");
  assert.equal(r.confirm, true, "★ 묻지 않고 끝낸다"); assert.equal(r.sentBefore, 0, "★ 답하기 전에 보냈다");
  assert.deepEqual({ sent: r.cancel.sent, hash: r.cancel.hash, done: r.cancel.done, stage: r.cancel.stage, gone: r.cancel.confirmGone }, { sent: 0, hash: "#/welcome", done: null, stage: "ai", gone: true });
  assert.equal(r.cancel.act.disabled, false, "단추가 죽어 있다 — 다시 못 누른다");
  assert.deepEqual(r.go.sent, [{ name: null, next: "later" }]); assert.equal(r.go.done, "1"); assert.equal(r.go.hash, "#/"); assert.equal(r.go.onDone, 1);
});
t("U5 ★ 끝내기 요청이 실패하면 그 자리에 남는다 — 끝냄 표식을 남기지 않고, 단추가 다시 눌린다", () => {
  const r = got("u5");
  assert.equal(r.tried, 1); assert.equal(r.hash, "#/welcome", "★ 실패했는데 홈으로 갔다"); assert.equal(r.done, null, "★ 실패했는데 끝냈다고 적었다");
  assert.equal(r.onDone, 0); assert.equal(r.hub, true); assert.equal(r.firstRun, true);
  assert.deepEqual({ disabled: r.act.disabled, text: r.act.text }, { disabled: false, text: r.wantText }, "★ 단추가 죽어 있다 — 사람이 갇힌다");
});
t("U6 ★ 처음 설정의 링크 — 앱 안 다른 주소는 막고, 연결 주소는 이 화면 안에서 열고, 바깥 주소는 건드리지 않는다", () => {
  const r = got("u6");
  assert.equal(r.elsewhere, true, "★ 다른 화면으로 가는 링크를 막지 않는다 — 처음 설정이 끊긴다"); assert.equal(r.hash1, "#/welcome");
  assert.equal(r.open, true); assert.deepEqual(r.afterOpen, { view: "detail", detail: true, cur: ["code:github"], hash: "#/welcome" });
  assert.equal(r.clear, true); assert.deepEqual(r.afterClear, { view: "list", stage: "apps", cur: [], hash: "#/welcome" });
  assert.equal(r.outside, false, "바깥 주소(동의 화면)를 막는다 — 연결을 못 한다");
});
t("U8 처음 설정의 줄은 단추다 — 누르면 그 상세가 열리고 주소는 그대로. 단계 표시를 누르면 2단계 목록으로 돌아온다", () => {
  const r = got("u8");
  assert.equal(r.tag, "BUTTON"); assert.equal(r.href, null); assert.equal(r.hash, "#/welcome");
  assert.deepEqual(r.d, { view: "detail", detail: true, cur: ["app:slack"] });
  assert.deepEqual(r.b, { view: "list", stage: "apps", cur: [], detail: false });
});
t("U10 ★ AI 줄은 단계를 오가고 상태를 다시 읽어도 같은 노드다(로그인 중인 칸이 지워지지 않는다)", () => assert.equal(got("u10").same, true));
t("U11 단계 표시를 누르면 그 단계로 간다 — 2 는 외부 앱, 1 은 AI 계정", () => {
  const r = got("u10");
  assert.equal(r.st2.stage, "apps"); assert.equal(r.st1.stage, "ai"); assert.equal(r.st2b.stage, "apps");
  assert.equal(sec(r.st2, "ai")[1], false, "2단계에 AI 묶음이 같이 보인다"); assert.equal(sec(r.st2, "apps")[1], true);
  assert.deepEqual({ kind: r.st2.act.kind, text: r.st2.act.text, primary: r.st2.act.primary }, { kind: "finish", text: "라이블리 시작하기", primary: true });
});
t("U14 ★ 앱도 AI 도 하나 없어도 화면이 서고 단계 단추가 눌린다", () => {
  const r = got("u14");
  assert.deepEqual({ stage: r.a.stage, kind: r.a.act.kind, hidden: r.a.act.hidden, ai: r.a.ai }, { stage: "ai", kind: "skip", hidden: false, ai: 0 });
  assert.deepEqual({ stage: r.b.stage, kind: r.b.act.kind, apps: r.b.apps, empty: r.b.empty, code: r.b.code }, { stage: "apps", kind: "finish", apps: 0, empty: true, code: ["off", "off", "off"] });
});
t("S4 처음 설정 2단계 — 외부 앱 · 코드 저장소 · 데이터베이스(관리자)가 보이고 AI 계정은 안 보인다", () => {
  const s = got("s4");
  assert.deepEqual(s.secs.map((x) => [x[0], x[1]]), [["ai", false], ["apps", true], ["code", true], ["db", true]]);
  assert.equal(s.steps[2].text, "외부 앱"); assert.equal(sec(s, "code")[2], "코드 저장소"); assert.equal(sec(s, "db")[2], "데이터베이스");
});

t("S5 ★ 처음 설정 2단계 — 단계 머리(h1) 하나 아래에 묶음 머리(h2) 셋이 차례로 선다: 외부 앱 · 코드 저장소 · 데이터베이스", () => {
  const { b } = got("s5");
  assert.equal(b.stage, "apps"); assert.equal(b.view, "list");
  assert.deepEqual(b.stageH, { hidden: false, tag: "H1", text: "외부 앱을 연결해 주세요" }, "2단계의 머리가 묶음 위에 따로 서지 않는다");
  assert.deepEqual(b.heads, [["apps", "H2", "외부 앱"], ["code", "H2", "코드 저장소"], ["db", "H2", "데이터베이스"]], "★ 묶음 머리 셋이 같은 꼴이 아니다(외부 앱 묶음에 머리가 없다)");
  assert.deepEqual(b.secs.map((x) => [x[0], x[1]]), [["ai", false], ["apps", true], ["code", true], ["db", true]]);
});
t("S6 처음 설정 1단계 — 2단계 머리는 숨는다 · S7 2단계에서 줄 이름을 눌러 상세를 열면 단계 머리는 숨고 묶음 머리 «외부 앱» 은 남는다", () => {
  const { a, c } = got("s5");
  assert.equal(a.stage, "ai"); assert.equal(a.stageH && a.stageH.hidden, true, "1단계에 2단계 머리가 보인다");
  assert.equal(c.view, "detail"); assert.equal(c.stageH && c.stageH.hidden, true, "띠에 큰 단계 머리가 남는다");
  assert.deepEqual(c.heads[0], ["apps", "H2", "외부 앱"]);
});
t("S9 ★ 넓은 화면(1280)의 목록은 한 줄에 세 칸이다 — 띠(상세)에서는 한 칸", () => {
  const { b, c } = got("s5"); const n = got("s1");
  assert.ok(b.colW >= 1101, `시험 창이 좁다(${b.colW}px) — 세 칸을 잴 수 없다`);
  assert.equal(b.cols, 3, "처음 설정 2단계 목록이 세 칸이 아니다"); assert.equal(n.cols, 3, "평상시 목록이 세 칸이 아니다");
  assert.equal(c.cols, 1, "띠의 줄이 한 칸이 아니다");
});
t("S10 평상시에는 단계 머리가 없다", () => { assert.equal(got("s1").stageH, null); assert.equal(got("u7").s.stageH, null); });
t("U7 평상시 — 단계 표시 · 끝내기 단추가 없고, 줄은 주소를 가진 링크다. 다른 주소 링크를 막지 않고 [연결 도와줘] 가 있다", () => {
  const { s, elsewhere } = got("u7");
  assert.equal(s.mode, "normal"); assert.deepEqual(s.steps, []); assert.equal(s.act, null, "평상시 화면에 끝내기 단추가 있다");
  const slack = s.rows.find((x) => x.key === "app:slack"), gh = s.rows.find((x) => x.key === "code:github");
  assert.deepEqual([slack.tag, slack.href], ["A", "#/connect/slack"]); assert.deepEqual([gh.tag, gh.href], ["A", "#/connect/_git"]);
  assert.equal(elsewhere, false, "★ 평상시에 다른 화면으로 가는 링크를 막는다"); assert.equal(s.help, true, "[연결 도와줘] 가 없다"); assert.equal(s.back, false);
});
t("U9 창으로 돌아오면 줄 상태를 다시 읽는다 — 걷은 뒤에는 읽지 않는다", () => {
  assert.ok(got("u9").reread >= 1, "바깥에서 연결하고 돌아와도 줄이 그대로다");
  assert.deepEqual(got("u9b"), { alive0: true, alive: false, reread: 0 });
});
t("U12 평상시 주소 _ai 는 목록이다(AI 묶음이 보인다) · S3 주소 _git 은 상세이고 지금 줄은 코드 저장소 첫 줄 하나다", () => {
  const r = got("u12");
  assert.deepEqual(r.ai, { view: "list", detail: false, aiShown: true });
  assert.deepEqual(r.git, { view: "detail", detail: true, cur: ["code:github"], back: true, help: false });
});
t("U13 화면 글 — 겹화살괄호가 없고, «쓰던 앱» · «데이터 · 코드» 라는 말이 없다", () => {
  for (const [k, txt] of [["처음 설정 1단계", got("u1").text], ["처음 설정 2단계", got("u10").text2], ["평상시", got("u7").text]]) {
    assert.ok(txt && txt.length > 10, `${k} — 글을 못 읽었다`);
    assert.doesNotMatch(txt, /[«»]/, k); assert.doesNotMatch(txt, /쓰던 앱/, k); assert.doesNotMatch(txt, /데이터 · 코드/, k);
  }
  assert.match(got("u10").text2, /외부 앱을 연결해 주세요/); assert.match(got("u7").text, /외부 앱/);
});
t("S1 ★ 묶음은 AI 계정 · 외부 앱 · 코드 저장소 · 데이터베이스다 — 코드 저장소 · 데이터베이스는 지원하는 곳마다 줄 하나, 줄마다 그 로고가 선다", () => {
  const m = got("u7").s, a = got("s1");
  assert.deepEqual(m.secs, [["ai", true, "AI 계정"], ["apps", true, "외부 앱"], ["code", true, "코드 저장소"], ["db", false, "데이터베이스"]], "관리자가 아닌데 데이터베이스 묶음이 보인다(또는 묶음 이름이 다르다)");
  assert.deepEqual(a.secs.map((x) => x[1]), [true, true, true, true]);
  assert.deepEqual(keys(m, "code:"), ["code:github", "code:gitlab", "code:other"]); assert.deepEqual(keys(m, "db:"), []);
  assert.deepEqual(keys(a, "db:"), ["db:postgres", "db:mysql", "db:rds", "db:supabase", "db:neon", "db:gcloud"]);
  assert.deepEqual(m.rows.filter((x) => x.key.startsWith("code:")).map((x) => [x.nm, x.ok, x.go]), [["깃허브", "✓ 1개 연결됨", null], ["깃랩", null, "연결"], ["다른 Git 서버", "✓ 1개 연결됨", null]]);
  //  S8 — 관리형 주소(…rds.amazonaws.com)로 등록된 mysql 한 곳은 Amazon RDS · Aurora 줄에 선다. MySQL 줄은 그대로 [연결] 이다.
  assert.deepEqual(a.rows.filter((x) => x.key.startsWith("db:")).map((x) => [x.nm, x.ok, x.go]), [["PostgreSQL", "✓ 1곳 연결됨", null], ["MySQL", null, "연결"],
    ["Amazon RDS · Aurora", "✓ 1곳 연결됨", null], ["Supabase", null, "연결"], ["Neon", null, "연결"], ["Google Cloud SQL", null, "연결"]]);
  for (const x of a.rows.filter((y) => /^(code|db):/.test(y.key))) assert.deepEqual([x.logo, x.ini], [true, false], `${x.key} — 로고가 아니라 첫 글자 타일이다`);
  assert.deepEqual(keys(m, "app:"), ["app:google", "app:clickup", "app:slack", "app:notion", "app:linear"], "앱 차례 — 확인 필요 → 연결됨 → 연결 전 → 준비 필요");
});
t("D1 ★ 상세의 [연결] 도 세션에 맡긴다 — 코드 저장소 상세(줄을 모르면 묶음 이름으로) · 앱 상세. 상세를 연 뒤 줄이 바뀌어도 지금 글로 맡겨 곧바로 끝나지 않는다", () => {
  const r = got("d1");
  assert.equal(r.had, true, "코드 저장소 상세에 맡기는 줄이 없다");
  assert.deepEqual(r.start, ["라이블리 liv-connect-git 스킬로 코드 저장소를 연결해 줘." + HOW], "★ 세션이 시작되지 않았다(옛 글로 맡겨 곧바로 끝났다) 또는 말이 다르다");
  assert.equal(r.view, "run"); assert.equal(r.plan.length, 1); assert.notEqual(r.plan[0][1], "done", "★ 맡기자마자 끝난 칸이 됐다");
  assert.equal(r.appBtn, "연결"); assert.deepEqual(r.app, { start: ["라이블리 liv-connect 스킬로 슬랙 연결해 줘." + HOW], view: "run" });
  assert.equal(r.webBar, false, "브라우저가 없는 화면에 맡기는 줄이 섰다");
  assert.deepEqual(r.db, { start: ["라이블리 liv-connect-db 스킬로 Supabase 데이터베이스를 연결해 줘." + HOW], view: "run", plan: ["db:supabase"] }, "★ 데이터베이스 줄이 세션에 맡겨지지 않는다");
});
//  (#5999 · 2026-12-10 상민) 종전 S2 «코드 저장소 줄은 세션에 맡기지 않는다» 를 갈음한다 — 평상시에는 그 줄도 세션에 맡긴다.
t("S2 ★ 코드 저장소 줄의 [연결] 도 세션에 맡긴다(저장소 스킬의 말) — 브라우저가 없는 화면에서는 등록 화면을 연다(지금 줄은 누른 줄 하나)", () => {
  const r = got("s2");
  assert.deepEqual(r.start, ["라이블리 liv-connect-git 스킬로 깃랩의 코드 저장소를 연결해 줘." + HOW]);
  assert.equal(r.view, "run"); assert.deepEqual(r.plan, ["code:gitlab"]);
  assert.deepEqual(r.web, { view: "detail", detail: true, cur: ["code:gitlab"], hash: "#/connect/_git" });
});
t("N1 ★ 평상시 AI 계정 — 접지 않고 AI 마다 칸 하나(외부 앱 칸과 같은 모양 · 한 줄에 셋). 연결 전은 [연결], «다른 AI 연결» 글줄이 없다", () => {
  const r = got("n1");
  assert.deepEqual(r.tiles.map((x) => [x.key, x.shown, x.ok, x.go]), [["ai:claude", true, true, false], ["ai:codex", true, false, true]]);
  assert.equal(r.more, false, "접는 글줄이 남았다"); assert.equal(r.cols, 3, "AI 칸이 한 줄에 셋이 아니다");
  for (const x of r.tiles) {
    assert.equal(x.r, "12px", "칸 모서리가 앱 칸과 다르다"); assert.equal(x.icW, 40, "로고 칸이 앱 칸(40)과 다르다"); assert.equal(x.sub, "none", "하네스 이름 줄이 남았다");
    assert.ok(Math.abs(x.h - r.rowH) <= 2, `AI 칸 높이(${x.h})가 앱 칸(${r.rowH})과 다르다`);
  }
  assert.doesNotMatch(r.text, /자리에 없을 때 파일 정리도/, "긴 초록 글이 남았다"); assert.doesNotMatch(r.text, /[«»]/);
});
t("N2 ★ 자료 정리 승인이 저장된 AI 에만 작은 표 «자료 정리» — 저장 안 됐으면 없다", () => {
  assert.deepEqual(got("n1").tiles.map((x) => x.chip), ["자료 정리", null]);
  assert.deepEqual(got("n2").tiles.map((x) => x.chip), [null, null]);
});

const SEAT = "라이블리 liv-connect 스킬로 Claude 자료 정리 승인을 해 줘. 옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.";
t("G1 ★ 깃허브 · 깃랩은 코드 저장소에만 선다 — 깃허브 줄 [연결] 은 세션에 맡기고(깃허브 말), 다른 Git 서버 [연결] 도 세션에 맡긴다(저장소 스킬의 말 · #5999)", () => {
  const r = got("g1");
  assert.deepEqual(r.apps.filter((k) => /github|gitlab/.test(k)), [], "★ 외부 앱 묶음에 깃허브 · 깃랩이 또 선다");
  assert.deepEqual(r.code, [["code:github", "A", "#/connect/github", "연결"], ["code:gitlab", "A", "#/connect/gitlab", "연결"], ["code:other", "A", "#/connect/_git", "연결"]]);
  assert.equal(r.ghLogo, true);
  assert.deepEqual(r.otherStart, ["라이블리 liv-connect-git 스킬로 다른 Git 서버의 코드 저장소를 연결해 줘." + HOW]);
  assert.deepEqual(r.other, { view: "run", plan: ["code:other"] });
  assert.deepEqual(r.gh.start, [{ text: "라이블리 liv-connect 스킬로 깃허브 연결해 줘." + HOW, fromWelcome: false }]);
  assert.equal(r.gh.view, "run"); assert.deepEqual(r.gh.plan.steps.map((x) => x[0]), ["code:github"]);
});
t("G2 처음 설정 고르기 — 깃허브 · 깃랩 줄은 고르는 칸, 다른 Git 서버 · 데이터베이스는 아니다(누르면 그 상세)", () => {
  const r = got("g2");
  assert.ok(r.picks.includes("code:github") && r.picks.includes("code:gitlab"), r.picks.join());
  assert.ok(!r.picks.some((k) => k === "code:other" || k.startsWith("db:")), r.picks.join());
  assert.equal(r.otherTag, "BUTTON"); assert.ok(r.db > 0);
  assert.deepEqual(r.d, { view: "detail", detail: true, cur: ["code:other"] });
});
t("P1 ★ 고르기 — 아래 띠가 서고 머리 단추는 숨는다. [다음] 은 0 이어도 눌리고(2026-12-10), 줄을 누르면 체크 · 다시 누르면 풀린다. 연결된 줄은 고르는 칸이 아니다", () => {
  const r = got("p1");
  assert.equal(r.a.stage, "apps"); assert.equal(r.a.act.hidden, true, "고르는 화면에 머리 단추가 남았다");
  assert.deepEqual(r.a.bar, { hidden: false, n: "연결할 앱을 골라 주세요", next: true }, "★ 0개라고 [다음] 이 죽어 있다 — 고르지 않고는 못 넘어간다");
  assert.deepEqual(r.a.picks, [["app:slack", false], ["app:notion", false]], "고르는 칸이 연결 전 앱 둘이 아니다");
  assert.deepEqual(r.a.faces, ["ok", "warn", "none"].map((x, i) => (i === 0 ? "ok" : i === 1 ? "go:확인 필요" : "none")), "연결됨 · 확인 필요(연결 끝) · 준비 필요 줄의 얼굴이 다르다");
  assert.deepEqual(r.b.slack, { key: "app:slack", on: true, aria: "true", shown: true }); assert.deepEqual(r.b.bar, { hidden: false, n: "1개 골랐어요", next: true });
  assert.deepEqual(r.c, { hidden: false, n: "2개 골랐어요", next: true });
  assert.deepEqual(r.d.notion, { key: "app:notion", on: false, aria: "false", shown: true }); assert.equal(r.d.bar.n, "1개 골랐어요");
  assert.equal(r.start, 0, "고르기만 했는데 맡겼다");
});
t("P2 ★ [다음] → 창이 먼저 뜨고 그때까지 맡기지 않는다 · [취소] 는 아무것도 안 한다 · [시작하기] → 첫 말은 자료 정리 승인, 왼쪽은 차례만", () => {
  const r = got("p2");
  assert.ok(r.m1, "★ 창 없이 시작한다"); assert.equal(r.startAtModal, 0, "★ 창이 떠 있는데 맡겼다"); assert.equal(r.view1, "list");
  assert.equal(r.m1.title, "3개를 차례로 연결해요");
  assert.deepEqual(r.m1.pts.map((x) => [x[0], x[1]]), [["1", "Claude에 한 번 더 로그인해 주세요"], ["2", "AI가 페이지를 열고 직접 화면을 조작해요"], ["3", "로그인은 직접 해 주셔야 해요"]]);
  assert.equal(r.m1.pts[0][2], "워크스페이스 관리에 필요해요."); assert.match(r.m1.pts[2][2], /위쪽에 요청/);
  //  2026-12-09 원준 — 이 창이 뜬 화면에는 브라우저가 아직 없다. 있는 것처럼 «오른쪽 브라우저에서/를» 이라고 하지 않고, 열린다는 것을 먼저 말한다. 꾸미는 말(놀라지 · 손이 필요)은 없다.
  assert.doesNotMatch(r.m1.text, /오른쪽 브라우저|놀라지|손이 필요|자리에 없을 때/, `창의 글: ${r.m1.text}`);
  assert.equal(r.m1.pts[1][2], "시작하면 오른쪽에 브라우저가 열려요.");
  assert.deepEqual([r.m1.go, r.m1.cancel, r.m1.logos], ["시작하기", "취소", 3]);
  assert.doesNotMatch(r.m1.text, /[«»]/, "창에 겹화살괄호");
  for (const p of r.m1.pts) assert.ok(p[2].length <= 40, "창의 설명이 길다: " + p[2]);
  assert.deepEqual(r.cancel, { modal: false, start: 0, view: "list", picks: ["app:slack", "app:notion"], bar: { hidden: false, n: "2개 골랐어요", next: true } });
  assert.equal(r.go.modal, false);
  assert.deepEqual(r.go.start, [{ text: SEAT, fromWelcome: true }], "★ 첫 말이 자료 정리 승인이 아니다");
  assert.deepEqual({ view: r.go.view, stage: r.go.stage, term: r.go.term, web: r.go.web }, { view: "run", stage: "apps", term: "box-1", web: true });
  assert.deepEqual(r.go.groups, [false, false, false], "★ 연결하는 중 왼쪽에 앱 전부가 선다");
  assert.equal(r.go.plan.head, "3개 중 0개 완료"); assert.doesNotMatch(r.go.plan.text, /null|undefined/, "차례에 «null» 글자가 선다");
  assert.deepEqual(r.go.plan.steps, [["seat:claude", "doing", "Claude", "자료 정리 승인 · 연결 중", true], ["app:slack", "wait", "슬랙", "대기", false], ["app:notion", "wait", "노션", "대기", false]]);
  assert.equal(r.go.bar.hidden, true); assert.equal(r.go.act.hidden, false);
});
t("P3 ★ 한 번에 하나 — 승인이 끝나기 전엔 다음 말이 없고, 끝나면 ✓ · 알림 한 줄 · 같은 세션에 슬랙 말", () => {
  const r = got("p3");
  assert.equal(r.a.start, 1, "★ 승인이 안 끝났는데 다음 말을 넣었다"); assert.equal(r.a.plan.steps[0][1], "doing");
  assert.deepEqual(r.start.map((x) => x.text), [SEAT, SLACK]);
  assert.equal(r.sameSession, 1, "세션 화면을 다시 세웠다");
  assert.equal(r.plan.head, "3개 중 1개 완료"); assert.equal(r.plan.note, "Claude 승인 끝 · 다음은 슬랙");
  assert.deepEqual(r.plan.steps.map((x) => x[1]), ["done", "doing", "wait"]); assert.equal(r.slack, "run:doing");
});
t("P4 ★ 실서비스 버그 — 슬랙 OAuth 가 끝나 무엇을 모을지만 남으면(set_scope) 그 칸은 끝이다. 줄은 «연결 중» 이 아니라 자기 상태를 말한다", () => {
  const r = got("p4");
  assert.deepEqual(r.plan.steps.map((x) => x[1]), ["done", "done", "doing"], "★ 연결이 끝났는데 차례가 안 넘어간다");
  assert.notEqual(r.slack.slice(0, 4), "run:", "★ 연결된 줄이 아직 연결 중이다");
  assert.equal(r.slack, "go:확인 필요"); assert.match(r.slackSub, /^연결됨/);
  assert.deepEqual(r.start.map((x) => x.text), [SEAT, SLACK, NOTION]); assert.equal(r.plan.note, "슬랙 연결 끝 · 다음은 노션");
});
t("P5 [건너뛰기] → 다음 칸으로 · 다 끝나면 끝 표시와 [라이블리 시작하기] · 읽기를 멈춘다. 끝낸 뒤 평상시 화면에 «연결 중» 이 남지 않는다", () => {
  const r = got("p5");
  assert.equal(r.start, 3, "건너뛰었는데 말을 더 넣었다");
  assert.deepEqual(r.plan.steps.map((x) => x[1]), ["done", "done", "skip"]); assert.equal(r.plan.head, "3개 중 3개 완료");
  assert.equal(r.plan.end, "모두 끝났어요"); assert.equal(r.plan.fin, true); assert.equal(r.plan.note, null);
  assert.equal(r.after, 0, "다 끝났는데 계속 읽는다");
  assert.deepEqual(r.fin, { sent: 1, hash: "#/" });
  assert.equal(r.normal.runs, 0, "★ 처음 설정에서 남은 차례가 평상시 화면에 «연결 중» 으로 남았다");
});
t("P6 승인이 필요 없으면 창은 두 줄 · 차례에 승인 칸이 없고 첫 말은 처음 고른 앱이다", () => {
  const r = got("p6");
  assert.deepEqual(r.m.pts.map((x) => [x[0], x[1]]), [["1", "AI가 페이지를 열고 직접 화면을 조작해요"], ["2", "로그인은 직접 해 주셔야 해요"]]);
  assert.equal(r.m.title, "2개를 차례로 연결해요");
  assert.deepEqual(r.start.map((x) => x.text), [NOTION]); assert.deepEqual(r.plan.steps.map((x) => [x[0], x[1]]), [["app:notion", "doing"], ["app:slack", "wait"]]);
});
t("P7 ★ 지난 화면이 남긴 차례 — 세션이 사라졌으면 걷고(줄은 다시 [연결]), 모르면 남긴다", () => {
  assert.deepEqual(got("p7"), { kept: "run:doing", gone: "go:연결" });
});

const SEAT_GPT = "라이블리 liv-connect 스킬로 ChatGPT 자료 정리 승인을 해 줘." + HOW;
t("K1 ★ 앱을 고르지 않고 [다음] — 자료 정리 승인이 남았으면 끝내지 않고 창을 먼저 보인다(그때까지 끝내기 요청도 맡기기도 없다)", () => {
  const r = got("k1");
  assert.ok(r.m, "★ 승인을 묻지 않고 넘어간다 — 창이 없다");
  assert.deepEqual({ sent: r.sent, start: r.start, view: r.view, hash: r.hash }, { sent: 0, start: 0, view: "list", hash: "#/welcome" }, "★ 창이 떠 있는데 끝냈거나 맡겼다");
  assert.equal(r.m.title, "자료 정리 승인이 남았어요");
  assert.deepEqual(r.m.pts.map((x) => [x[0], x[1]]), [["1", "ChatGPT에 한 번 더 로그인해 주세요"], ["2", "AI가 페이지를 열고 직접 화면을 조작해요"], ["3", "로그인은 직접 해 주셔야 해요"]]);
  assert.deepEqual([r.m.go, r.m.cancel, r.m.logos], ["시작하기", "취소", 1]);
  assert.doesNotMatch(r.m.text, /[«»]/, "창에 겹화살괄호"); assert.doesNotMatch(r.m.text, /1개를 차례로/, "승인 하나를 «1개를 차례로» 라고 말한다");
});
t("K12 창이 떠 있는데 [다음] 을 또 눌러도 창은 하나다", () => {
  assert.equal(got("k1").modals, 1);
});
t("K2 [취소] 는 아무것도 하지 않는다 — 그 자리 · 요청 0 · 맡기기 0. 다시 [다음] 을 누르면 창이 다시 뜬다", () => {
  const r = got("k1");
  assert.deepEqual(r.cancel, { modal: false, sent: 0, start: 0, view: "list", stage: "apps", bar: { hidden: false, n: "연결할 앱을 골라 주세요", next: true }, hash: "#/welcome", done: null });
  assert.equal(r.again, 1, "★ 취소한 뒤의 [다음] 이 승인을 묻지 않고 넘어간다");
});
t("K3 ★ [시작하기] — 승인 칸 하나짜리 차례가 시작된다(첫 말 = 자료 정리 승인) · 연결하는 중 · 끝내기 요청은 아직 없다", () => {
  const r = got("k3");
  assert.equal(r.modal, false);
  assert.deepEqual(r.start, [{ text: SEAT_GPT, fromWelcome: true }], "★ 승인을 세션에 맡기지 않았다");
  assert.deepEqual({ view: r.view, stage: r.stage, term: r.term, web: r.web, sent: r.sent, hash: r.hash }, { view: "run", stage: "apps", term: "box-1", web: true, sent: 0, hash: "#/welcome" });
  assert.equal(r.plan.head, "1개 중 0개 완료");
  assert.deepEqual(r.plan.steps, [["seat:codex", "doing", "ChatGPT", "자료 정리 승인 · 연결 중", true]]);
  assert.equal(r.bar.hidden, true);
});
t("K4 ★ 승인이 저장되면 그 칸이 끝나고 [라이블리 시작하기] 가 선다 — 누르면 다시 묻지 않고 끝낸다", () => {
  const r = got("k4");
  assert.deepEqual(r.plan.steps.map((x) => [x[0], x[1]]), [["seat:codex", "done"]]); assert.equal(r.plan.end, "모두 연결했어요"); assert.equal(r.plan.fin, true);
  assert.deepEqual({ start: r.start, modal: r.modal, sent: r.sent, hash: r.hash, done: r.done }, { start: 1, modal: false, sent: 1, hash: "#/", done: "1" });
});
t("K5 ★ 승인 칸을 건너뛴 사람은 갇히지 않는다 — [라이블리 시작하기] 가 다시 묻지 않고 끝낸다", () => {
  const r = got("k5");
  assert.deepEqual(r.plan.steps.map((x) => [x[0], x[1]]), [["seat:codex", "skip"]]); assert.equal(r.plan.end, "모두 끝났어요");
  assert.deepEqual({ start: r.start, modal: r.modal, sent: r.sent, hash: r.hash }, { start: 1, modal: false, sent: 1, hash: "#/" });
});
t("K6 승인이 필요 없으면 고르지 않은 [다음] 은 곧바로 끝낸다", () => {
  assert.deepEqual(got("k6"), { modal: 0, sent: 1, hash: "#/", start: 0, bar: true });
});
t("K7 승인이 이미 저장돼 있으면 고르지 않은 [다음] 은 곧바로 끝낸다", () => {
  assert.deepEqual(got("k7"), { modal: 0, sent: 1, hash: "#/", start: 0, bar: true });
});
t("K8 ★ 승인 현황을 못 읽었으면 묻지 않고 끝낸다(처음 설정을 막지 않는다)", () => {
  assert.deepEqual(got("k8"), { modal: 0, sent: 1, hash: "#/", start: 0, bar: true });
});
t("K9 ★ 세션에 맡길 길이 없는 화면(브라우저로 연 웹)은 승인이 남아도 묻지 않고 끝낸다", () => {
  assert.deepEqual(got("k9"), { modal: 0, sent: 1, hash: "#/", start: 0, bar: false });
});
t("K10 연결된 AI 가 없으면 종전 확인창만 뜬다 — 승인 창은 없고 [시작] 이면 끝낸다", () => {
  const r = got("k10");
  assert.deepEqual({ confirm: r.confirm, modal: r.modal, sentBefore: r.sentBefore }, { confirm: true, modal: 0, sentBefore: 0 });
  assert.deepEqual(r.after, { modal: 0, sent: 1, hash: "#/", start: 0 });
});
t("K11 ★ [시작하기] 를 눌렀는데 세션을 못 열었다 — 그때는 끝내지 않고 이유를 말하고, 다시 [다음] 을 누르면 묻지 않고 끝낸다", () => {
  const r = got("k11");
  assert.deepEqual({ start: r.first.start, sent: r.first.sent, view: r.first.view, plan: r.first.plan, hash: r.first.hash }, { start: 1, sent: 0, view: "list", plan: null, hash: "#/welcome" });
  assert.ok(r.first.toast.includes(r.first.want), r.first.toast);
  assert.deepEqual(r.second, { modal: 0, start: 1, sent: 1, hash: "#/" }, "★ 세션을 못 여는 동안 처음 설정에 갇힌다");
});
t("K13 ★ 도는 차례(앱 칸만)가 있을 때 끝내려 하면 — 차례를 걷지 않고 승인 칸을 뒤에 붙인다. 앞 칸이 끝나면 승인 말이 간다", () => {
  const r = got("k13");
  assert.deepEqual(r.before.plan, [["app:slack", "doing", "슬랙", "연결 중", true]]); assert.equal(r.before.start, 1); assert.equal(r.before.act.hidden, false);
  assert.ok(r.m, "★ 승인을 묻지 않고 끝낸다"); assert.equal(r.sentAtModal, 0); assert.equal(r.m.title, "자료 정리 승인이 남았어요");
  assert.deepEqual(r.go.plan, [["app:slack", "doing", "슬랙", "연결 중", true], ["seat:codex", "wait", "ChatGPT", "자료 정리 승인 · 대기", false]], "★ 도는 차례를 걷었거나 승인 칸이 안 붙었다");
  assert.deepEqual({ modal: r.go.modal, head: r.go.head, start: r.go.start.map((x) => x.text), sent: r.go.sent, view: r.go.view, session: r.go.session, hash: r.go.hash },
    { modal: 0, head: "2개 중 0개 완료", start: [SLACK], sent: 0, view: "run", session: 1, hash: "#/welcome" });
  assert.deepEqual(r.next.plan.map((x) => [x[0], x[1]]), [["app:slack", "done"], ["seat:codex", "doing"]]);
  assert.deepEqual(r.next.start, [SLACK, SEAT_GPT]);
});
t("K14 고른 차례의 승인 칸을 건너뛰고 다 끝낸 사람에게는 다시 묻지 않는다", () => {
  assert.deepEqual(got("k14"), { plan: [["seat:codex", "skip"], ["app:slack", "skip"]], end: "모두 끝났어요", modal: 0, sent: 1, hash: "#/" });
});

t("C1 ★ [연결] — 그 앱을 연결 세션에 맡기고 화면은 연결하는 중이 된다(세션 · 브라우저를 한 번씩 세운다)", () => {
  const r = got("c1");
  assert.equal(r.before, "go:연결");
  assert.deepEqual(r.start, [{ text: SLACK, fromWelcome: false }]);
  assert.deepEqual({ view: r.view, run: r.run, session: r.session, browser: r.browser, term: r.term, web: r.web }, { view: "run", run: true, session: ["box-1"], browser: ["box-1"], term: "box-1", web: true });
  assert.equal(r.slack, "run:doing"); assert.deepEqual(r.cur, ["app:slack"]);
  assert.deepEqual({ back: r.back, help: r.help, aiShown: r.aiShown }, { back: true, help: false, aiShown: false });
});
t("C1b 처음 설정에서 맡기면 처음 설정에서 왔다고 싣고, 머리(단계 표시 · 끝내기)가 그대로 남는다", () => {
  const r = got("c1b");
  assert.deepEqual(r.start, [{ text: SLACK, fromWelcome: true }]);
  assert.deepEqual({ view: r.view, stage: r.stage, steps: r.steps, term: r.term, web: r.web, slack: r.slack, hash: r.hash }, { view: "run", stage: "apps", steps: 3, term: "box-1", web: true, slack: "run:doing", hash: "#/welcome" });
  assert.equal(r.act.hidden, false);
  assert.deepEqual({ kind: r.act.kind, hidden: r.act.hidden }, { kind: "finish", hidden: false }, "★ 연결하는 중에 끝내기 단추가 사라졌다 — 사람이 갇힌다");
});
// ── 2026-12-10 원준 «파일 올리는 것도 앱에 들어가서 … AI 계정 -> 외부 앱 … 그 앞에 파일 업로드 하는 경로도» ──
const STEP3 = (on, done) => [{ stage: "files", on: on === "files", done: done.includes("files"), text: "파일 올리기" }, { stage: "ai", on: on === "ai", done: done.includes("ai"), text: "AI 계정" }, { stage: "apps", on: on === "apps", done: done.includes("apps"), text: "외부 앱" }];
t("F1 ★ 처음 설정의 첫 화면은 파일 올리기다 — 단계 표시 셋 · 끌어다 놓는 자리와 고르기 단추 · AI 줄과 앱 줄은 안 보이고 단추는 흐린 [건너뛰기]", () => {
  const { s, text, readW } = got("f1");
  assert.equal(s.stage, "files", "★ 파일 올리기 단계에 서지 않는다"); assert.equal(s.view, "list");
  assert.deepEqual(s.steps, STEP3("files", ["ai", "apps"]));
  assert.deepEqual({ hidden: s.files.hidden, tag: s.files.tag, drop: s.files.drop, stat: s.files.stat }, { hidden: false, tag: "H1", drop: true, stat: "" });
  assert.equal(s.files.btns[0], "files:파일 고르기"); assert.ok(s.files.btns.length <= 2);
  assert.deepEqual(s.shown, [], "★ 파일 올리기 단계에 AI · 앱 묶음이 보인다"); assert.equal(s.stageH, false);
  assert.deepEqual(s.act, { kind: "skip", text: "건너뛰기", primary: false, hidden: false });
  assert.doesNotMatch(text, /[«»]/); assert.equal(readW, 1, "이미 올린 파일을 한 번 읽어야 한다");
});
t("F2 [건너뛰기] → AI 계정 단계 — 올리기도 저장도 나가지 않는다", () => {
  const r = got("f2");
  assert.equal(r.s.stage, "ai"); assert.deepEqual(r.s.shown, ["ai"]); assert.equal(r.s.files.hidden, true);
  assert.deepEqual({ saves: r.saves, puts: r.puts, marks: r.marks }, { saves: 0, puts: 0, marks: 0 });
});
t("F10 ★ 올릴 것을 못 찾았으면(0개) 알리고 아무것도 바꾸지 않는다", () => {
  const r = got("f10");
  assert.equal(r.input, true, "파일 고르기가 입력 칸을 세우지 않는다");
  assert.deepEqual({ saves: r.saves, puts: r.puts }, { saves: 0, puts: 0 }); assert.ok(r.toast.includes(r.want), r.toast);
  assert.deepEqual(r.s.act, { kind: "skip", text: "건너뛰기", primary: false, hidden: false }); assert.equal(r.s.files.stat, ""); assert.equal(r.s.steps[0].done, false);
});
t("F3 ★ 파일을 고르면 곧바로 올라가기 시작한다 — 고른 수를 진행에 남기고(다른 칸은 그대로), 단추는 [다음](주 단추) · 단계는 «됨»", () => {
  const r = got("f3"); const e = r.early;
  assert.equal(r.input, true);
  assert.deepEqual(e.saves[0], { scene: "name", state: { scene: "name", name: "김하나", nameSet: true, gate: { step: "handoff", slide: 0 }, uploaded: 2, uploadDone: false } }, "★ 고른 수를 남기지 않았거나 진행의 다른 칸을 건드렸다");
  assert.equal(e.marks, 0, "올리기도 전에 «다 올렸다» 를 남겼다");
  assert.deepEqual(e.s.act, { kind: "next", text: "다음", primary: true, hidden: false });
  assert.equal(e.s.steps[0].done, true); assert.equal(e.s.stage, "files", "고르자마자 단계가 넘어갔다");
  assert.match(e.s.files.stat, /2개 올리는 중/);
});
t("F4 ★ 다 올라가면 «끝» 을 진행과 프로필에 한 번씩 남긴다 — 올리기 요청은 파일마다 하나", () => {
  const e = got("f3").end;
  assert.equal(e.puts.length, 2, `올리기 요청 수: ${e.puts.length}`);
  for (const p of e.puts) assert.match(p, /^PUT \/api\/ui\/terminal\/browse\/file\?root=personal&path=uploads%2F/, p);
  assert.deepEqual(e.saves.map((b) => [b.state.uploaded, b.state.uploadDone]), [[2, false], [2, true]]);
  assert.deepEqual(e.saves[1].state.gate, { step: "handoff", slide: 0 }, "«끝» 을 남기며 다른 칸을 지웠다");
  assert.deepEqual(e.marks, [{ upload_done: true }], "★ 정리(리브)가 기다리는 «다 올렸다» 를 한 번 남겨야 한다");
  assert.match(e.s.files.stat, /2개 올림/);
});
t("F11 단계 표시의 1 을 눌러 돌아오면 올린 수가 그대로 보이고 단추는 [다음] 이다", () => {
  const r = got("f11");
  assert.equal(r.atAi, "ai"); assert.equal(r.s.stage, "files"); assert.match(r.s.files.stat, /2개 올림/);
  assert.deepEqual(r.s.act, { kind: "next", text: "다음", primary: true, hidden: false }); assert.deepEqual(r.s.shown, []);
});
t("F6 다 올린 뒤 끝내면 올린 것이 끝났다고 싣는다", () => {
  const r = got("f6");
  assert.equal(r.st, "apps"); assert.deepEqual(r.sent, [{ name: null, next: "later", upload: "done" }]); assert.equal(r.hash, "#/");
});
t("F5 ★ 올리는 중에 다음 단계로 가고 끝내도 올리기는 이어진다 — 끝낼 때는 «올리는 중», 화면이 걷힌 뒤 다 올라가면 «다 올렸다» 를 남긴다", () => {
  const r = got("f5");
  assert.deepEqual([r.a, r.b], ["ai", "apps"]);
  assert.deepEqual(r.atFinish.sent, [{ name: null, next: "later", upload: "running" }], "★ 올린 것이 있다는 사실을 싣지 않았다(정리가 시작되지 않는다)");
  assert.equal(r.atFinish.marks, 0, "이 행의 전제 — 끝낼 때 아직 올리는 중이어야 한다"); assert.equal(r.atFinish.hash, "#/");
  assert.deepEqual(r.after.marks, [{ upload_done: true }], "★ 화면이 걷힌 뒤 다 올라갔는데 «다 올렸다» 를 남기지 않는다");
  assert.deepEqual([r.after.last.state.uploaded, r.after.last.state.uploadDone], [2, true]);
});
t("F7 ★ 이미 올린 사람(웹에서 · 지난번에)은 AI 계정 단계부터 선다 — 파일 단계는 «됨», 끝낼 때 그 사실을 싣는다. 다시 올리지 않는다", () => {
  const r = got("f7");
  assert.equal(r.s.stage, "ai", "★ 이미 올린 사람에게 파일 올리기를 다시 세운다"); assert.deepEqual(r.s.steps, STEP3("ai", ["files", "ai", "apps"]));
  assert.equal(r.back.stage, "files"); assert.match(r.back.files.stat, /3개 올림/); assert.equal(r.back.act.kind, "next");
  assert.deepEqual(r.sent, [{ name: null, next: "later", upload: "done" }]);
  assert.deepEqual({ puts: r.puts, saves: r.saves }, { puts: 0, saves: 0 });
});
t("F8 ★ 진행을 못 읽어도 파일 올리기는 선다 — 고르면 올라가지만, 모르는 채로 진행을 적지는 않는다(더 나아간 자리를 덮지 않게). «다 올렸다» 와 끝내기는 그대로 간다", () => {
  const r = got("f8");
  assert.equal(r.s.stage, "files"); assert.equal(r.puts, 1);
  assert.equal(r.saves, 0, "★ 서버의 진행을 못 읽었는데 진행을 적었다 — 더 나아간 사람의 장면을 덮는다");
  assert.ok(r.reread >= 1, "적기 전에 다시 읽어 보지 않았다");
  assert.deepEqual(r.marks, [{ upload_done: true }]); assert.equal(r.after.act.kind, "next");
  assert.deepEqual(r.sent, [{ name: null, next: "later", upload: "done" }], "★ 진행을 못 적었다고 올린 사실을 끝내기에 싣지 않았다");
});
t("F8b ★ 처음 읽기가 실패했어도 적기 전에 다시 읽는다 — 읽히면 그 진행(더 나아간 장면 · 다른 칸) 위에 얹는다", () => {
  const r = got("f8b");
  assert.equal(r.st, "files");
  assert.deepEqual(r.saves[0], { scene: "ai", state: { scene: "ai", name: "김하나", nameSet: true, uploaded: 1, uploadDone: false } }, "★ 장면을 되돌렸거나 다른 칸을 지웠다");
  assert.deepEqual(r.saves.map((b) => [b.scene, b.state.uploaded, b.state.uploadDone]), [["ai", 1, false], ["ai", 1, true]]);
});
t("F12 ★ 같은 문서에서 사람이 바뀌면 올린 수를 처음부터 센다 — 같은 사람이면 그대로다", () => {
  const r = got("f12");
  assert.deepEqual(r.same, { stage: "ai", done: true }, "같은 사람인데 올린 것을 잊었다");
  assert.deepEqual(r.other, { stage: "files", done: false, stat: "", act: "skip" }, "★ 다른 사람이 올린 수를 내 것으로 읽는다");
});
t("F13 ★ 못 올린 것이 남아 있으면 «다 올렸다» 를 남기지 않는다 — 다시 올려 다 올라가면 그때 한 번 남긴다. 일시 오류는 스스로 다시 보낸다", () => {
  const r = got("f13");
  assert.equal(r.failed.marks, 0, "★ 못 올린 파일이 있는데 «다 올렸다» 를 남겼다(정리가 빠진 채 시작한다)");
  assert.match(r.failed.stat, /2개 중 1개를 올리지 못했습니다/); assert.deepEqual(r.failed.dones, [false]);
  assert.deepEqual(r.marks, [{ upload_done: true }]); assert.deepEqual([r.last.uploaded, r.last.uploadDone], [2, true]); assert.match(r.stat, /2개 올림/);
  assert.equal(r.puts, 3, "올리기 요청 — 둘 + 다시 올린 하나");
  assert.equal(r.auto.mid.marks, 0); assert.match(r.auto.mid.stat, /1개 올리는 중/);
  assert.deepEqual(r.auto.marks, [{ upload_done: true }]); assert.equal(r.auto.puts, 2); assert.match(r.auto.stat, /1개 올림/);
});
t("F14 파일 고르기를 취소하면 세워 둔 입력 칸을 걷는다", () => assert.deepEqual(got("f14"), { open: 1, left: 0, saves: 0 }));
t("F9 평상시 [외부 앱 연결] 화면에는 파일 올리기가 없다", () => assert.deepEqual(got("f9"), { files: false, up: 0, steps: 0 }));

// ── 2026-12-10 원준 «외부앱 0개 연결하는거랑 건너뛰는거랑은 같은 작업인거잖아» ──
t("B1 ★ 외부 앱 단계의 아래 띠는 [다음] 하나다 — [건너뛰기] 가 없고, 고른 것이 없어도 [다음] 이 눌린다", () => {
  const r = got("bar1");
  assert.equal(r.stage, "apps"); assert.equal(r.skip, 0, "★ [건너뛰기] 가 따로 있다"); assert.deepEqual(r.btns, ["다음"]);
  assert.deepEqual(r.bar, { hidden: false, n: "연결할 앱을 골라 주세요", next: true }); assert.equal(r.actHidden, true);
});
t("B4 경계 — 정확히 하나를 고르고 [다음] 이면 차례 창이 뜬다(끝내지 않는다). 창이 떠 있는 동안 [다음] 은 죽고, 닫으면 다시 눌린다", () => {
  const r = got("bar1");
  assert.deepEqual(r.one, { title: "1개를 차례로 연결해요", sent: 0, start: 0, nextOff: true });
  assert.deepEqual(r.afterCancel, { nextOff: false, modal: 0 });
});
t("B2 ★ 고른 것이 없는 [다음] 은 끝내기다 — 창 없이 끝내기 요청 한 번(연달아 눌러도 한 번) · 홈으로", () => {
  const r = got("bar1").zero;
  assert.equal(r.bar.n, "연결할 앱을 골라 주세요", "이 행의 전제 — 고른 것이 0 이어야 한다");
  assert.equal(r.modal, 0); assert.deepEqual(r.sent, [{ name: null, next: "later" }], "★ 끝내기 요청이 한 번이 아니다");
  assert.equal(r.start, 0); assert.equal(r.hash, "#/"); assert.equal(r.done, "1");
});
t("B8 ★ 고르지 않은 [다음] 의 끝내기가 실패하면 — 그 자리에 남고 [다음] 이 다시 눌린다(갇히지 않는다)", () => {
  const r = got("bar8");
  assert.equal(r.tried, 1); assert.deepEqual(r.btn, { disabled: false, text: "다음" }, "★ 실패한 뒤 [다음] 이 죽은 채다");
  assert.equal(r.hash, "#/welcome"); assert.equal(r.done, null); assert.match(r.toast, /마무리하다 막혔어요/);
});

t("C2 ★ 연결된 AI 가 없으면 세션을 열지 않는다 — 처음 설정은 1단계로, 평상시는 목록에서 이유를 말한다", () => {
  const n = got("c2n"), o = got("c2o");
  assert.deepEqual({ start: n.start, view: n.view, session: n.session, slack: n.slack }, { start: 0, view: "list", session: 0, slack: "go:연결" }); assert.ok(n.toast.includes(n.want), n.toast);
  assert.equal(o.st, "apps"); assert.deepEqual({ start: o.start, stage: o.stage, view: o.view, hash: o.hash, modal: o.modal }, { start: 0, stage: "ai", view: "list", hash: "#/welcome", modal: false }, "P8 AI 0 인데 창이 뜨거나 맡긴다"); assert.ok(o.toast.includes(o.want), o.toast);
});
t("C3 ★ AI 가 조작할 브라우저가 없는 화면(브라우저로 연 웹)에서는 [연결] 이 그 앱의 상세를 연다", () => {
  assert.deepEqual(got("c3"), { livOpen: 0, view: "detail", detail: true, cur: ["app:slack"], hash: "#/connect/slack", back: true, help: false });
});
t("C4 맡겼는데 로그인한 AI 가 없다는 답 — 세션 · 브라우저를 세우지 않고 목록에서 이유를 말한다", () => {
  const r = got("c4");
  assert.deepEqual({ start: r.start, view: r.view, session: r.session, browser: r.browser, slack: r.slack }, { start: 1, view: "list", session: 0, browser: 0, slack: "go:연결" });
  assert.ok(r.toast.includes(r.want), r.toast);
});
t("C5 맡기기가 실패하면 화면은 그대로이고 차례에도 넣지 않는다 — 줄은 다시 누를 수 있는 [연결] 이다", () => {
  const r = got("c5");
  assert.deepEqual({ start: r.start, view: r.view, session: r.session, slack: r.slack, goOff: r.goOff, runs: r.runs }, { start: 1, view: "list", session: 0, slack: "go:연결", goOff: false, runs: 0 });
  assert.ok(r.toast.includes(r.want) && r.toast.includes("서버가 바빠요"), r.toast);
});
t("C6 ★ 연결하는 중에 둘째 줄을 맡기면 차례 뒤에 붙는다 — 앞 줄이 끝나기 전엔 말을 넣지 않는다(한 번에 하나). 세션 · 브라우저는 다시 세우지 않는다", () => {
  const r = got("c6");
  assert.deepEqual(r.start, [{ text: SLACK, fromWelcome: false }], "★ 앞 줄이 안 끝났는데 둘째 말을 넣는다");
  assert.deepEqual({ session: r.session, browser: r.browser, sameTerm: r.sameTerm, slack: r.slack, notion: r.notion, view: r.view }, { session: 1, browser: 1, sameTerm: true, slack: "run:doing", notion: "run:next", view: "run" });
});
t("C7 앞 줄이 연결되면 그 줄은 ✓ 가 되고 다음 줄이 연결 중이 된다 — 그때 같은 세션에 다음 말을 넣는다 · 세션 화면은 그대로다", () => {
  const r = got("c7");
  assert.deepEqual({ slack: r.slack, notion: r.notion, sameTerm: r.sameTerm, session: r.session, cur: r.cur }, { slack: "ok", notion: "run:doing", sameTerm: true, session: 1, cur: ["app:notion"] });
  assert.deepEqual(r.start, [{ text: SLACK, fromWelcome: false }, { text: NOTION, fromWelcome: false }]);
});
t("C8 브라우저가 사람에게 넘긴 동안 그 줄은 내 차례다 — 넘김이 끝나면 다시 연결 중", () => assert.deepEqual(got("c8"), { on: "run:turn", off: "run:doing" }));
t("C9 [목록으로] — 목록으로 가도 그 줄은 연결 중으로 남고, 그 줄을 누르면 다시 연결하는 중이다(다시 맡기지 않는다)", () => {
  const r = got("c9");
  assert.deepEqual(r.list, { view: "list", slack: "run:doing", sDestroy: 1, bDestroy: 1, hash: "#/connect", help: true, back: false, term: null });
  assert.deepEqual(r.again, { view: "run", start: 1, session: ["box-1", "box-1"], term: "box-1" });
});
t("C10 주소 #/connect/<앱> 은 상세다 — 주소를 여는 것만으로 세션이 시작되지 않는다", () => {
  assert.deepEqual(got("c10"), { start: 0, view: "detail", detail: true, cur: ["app:slack"], session: 0 });
});
t("C11 ★ 같은 줄의 [연결] 을 두 번 빠르게 눌러도 한 번만 맡긴다", () => {
  const r = got("c11"); assert.equal(r.start, 1); assert.ok(r.midOff === true || r.midOff === "run:doing", "맡기는 동안 단추가 살아 있다 — " + r.midOff); assert.equal(r.view, "run");
});
t("C12 맡겨 둔 동안에는 묻지 않아도 줄 상태를 다시 읽는다 — 차례가 비면 멈춘다", () => {
  const r = got("c12");
  assert.ok(r.during >= 1, "맡겨 두고 기다리는 동안 한 번도 다시 읽지 않는다 — 연결이 끝나도 줄이 그대로다");
  assert.equal(r.emptied, "ok"); assert.equal(r.after, 0, "차례가 비었는데 계속 읽는다");
});
t("C13 ★ 세션 화면을 이 안에 못 세우면 — 평상시는 그 세션 화면으로 보내고, 처음 설정은 떠나지 않고 이유를 말한다", () => {
  assert.deepEqual(got("c13n"), { start: 1, hash: "#/s/box-1" });
  const o = got("c13o");
  assert.deepEqual({ start: o.start, hash: o.hash, view: o.view, stage: o.stage, run: o.run }, { start: 1, hash: "#/welcome", view: "list", stage: "apps", run: false });
  assert.ok(o.toast.includes(o.want), o.toast);
});
t("C14 머리의 [연결 도와줘] — 앱을 정하지 않은 일감으로 맡기고 연결하는 중이 된다(차례에 올릴 줄은 없다)", () => {
  assert.deepEqual(got("c14"), { start: [{ text: null, fromWelcome: false }], view: "run", term: "box-1", run: 0 });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
