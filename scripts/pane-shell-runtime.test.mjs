#!/usr/bin/env node
// 셸(mountPanes) 을 실제 크롬에 통째로 세워 보는 런타임 검증 — 아래 칸 · 켜진 탭 다시 누르기 (#4443, 원준 2026-10-01)
//
//  원준: «닫힌 아래 칸은 … 펼쳐지지 않습니다 → 근데 왜 <아래 칸을 켜면 (타임라인이) 거기 있습니다> ???»
//        «자료 탭에서 … 하위로 들어갔을 때 상단에 있는 자료 아이콘을 다시 누르면 자료 맨 상단으로»
//  규칙 자체는 pane-tabs.test.mjs(BS · PK)가 값으로, 배선은 같은 파일 X 행이 소스로 본다. 여기는 **셸을 실제로 세워**
//  그 둘이 이어졌는지 본다 — 소스 정규식으로는 위쪽 고리(paintPane 의 pane.act · 마운트 순서)가 끊겨도 초록이다(격리 리뷰 지적).
//  가짜는 셋뿐: fetch(자료 목록 · 프로젝트) · ResizeObserver · IntersectionObserver. 부품 · 셸 · CSS 는 제품 그대로.
//
// 사양(엣지 표 — 행마다 단언 하나 이상):
//  ★ 아래 칸에는 새로 열지 않는다(원준 10-05 «아래칸에 여는거 우리 안하기로 했잖음») — [＋] · 탭 우클릭 · 빈 자리 메뉴 어디에도 길이 없다.
//  A1 처음 쓰는 브라우저: 아래 칸은 비고 숨었다(경계선 · no-bottom 까지) · 기본 곁칸 = 자료 · 프로젝트 · 지식(«앱» 없음) · 한 번 걷기 표식 셋
//  A2 [＋] 발치엔 «기본 배치로» 만 — «아래 칸 열기» 가 없다
//  A3 탭 우클릭에 «아래 칸으로 보내기» 가 없다
//  A4 옛 배치(아래 칸에 사람이 둔 탭)는 그대로 보이되 그 탭 줄엔 [＋] 가 없다
//  A5 아래 칸의 옛 탭은 우클릭으로 곁칸에 보낼 수 있다 · A6 마지막 탭을 닫으면 빈 칸이 남지 않는다
//  A7 «기본 배치로» — 아래 칸이 비고 숨는다 · 곁칸 = 자료 · 프로젝트 · 지식
//  A8 다른 세션이 «열림» 을 기억해도 내용이 비었으면 빈 칸이 올라오지 않는다
//  ★ 아래 칸은 줄기만 한다(같은 말 · lib landZone) — 옛 배치에 남은 아래 칸이 보일 때 닿던 남은 길도 새 탭을 곁칸에 세운다.
//  B0 (배선) 옛 배치 — 아래 칸에 타임라인 · 웹 · 뷰어가 보인다(아래 행들이 헛돌지 않는다)
//  B1 아래 칸 «웹» 탭 우클릭 › «새 웹 탭» — 새 웹 탭은 곁칸에 서고 켜진다 · 아래 칸 그대로
//  B2 곁칸 탭(지식)을 끌어 아래 칸 탭 줄에 놓아도 아무 일 없다(놓기 표시도 안 뜬다) · B2w (배선) 아래 칸 «웹» 을 끌어 곁칸에 놓으면 옮겨진다
//  B3 열린 아래 칸에 뷰어(readme.md)가 있을 때 다른 파일을 열면 새 뷰어는 곁칸 · B3b 같은 파일을 다시 열면 아래 칸의 그 뷰어를 켠다(새 탭 없음)
//  B4 아래 칸에서 닫은 탭을 «닫은 탭 다시 열기» 하면 곁칸 맨 끝으로 돌아온다 · B4b 마지막 탭(경계)이면 아래 칸은 다시 서지 않는다
//  B3c 닫힌 아래 칸에 그 파일의 뷰어가 있으면 펼치지 않고 곁칸으로 데려와 켠다
//  B5 다시 열 탭과 같은 파일의 뷰어가 닫힌 아래 칸에 있으면 — 아래 칸을 펼치지 않고 그 뷰어를 곁칸으로 데려와 켠다(격리 리뷰)
//  B6 배치를 저장한 적 없는 프로젝트는 물려받지 않는다(#6256 후속) — 마지막 배치에 옛 아래 칸 · 웹이 있어도 기본 배치로 선다 · 원래 프로젝트는 그대로
//  Z1 ★실측(#6252 → #6256) — 마지막 배치에 다른 세션의 웹 탭 셋이 있어도 새 프로젝트엔 웹 탭이 없다 · 옮길 앱이 없으면 기본 앱을 쓰지 않는다 · 표식
//  Z2 곁칸에 더해 둔 앱(타임라인 · 지난 세션)은 한 번 기본 앱으로 — 새 프로젝트에 늘 열려 있고 × 가 없다 · 아래 칸 · 웹은 안 옮긴다
//  Z3 이관은 기기마다 한 번 — 그 뒤 마지막 배치가 바뀌어도(옛 판이 적은 값) 다시 옮기지 않는다
//  Z4 없앤 앱(#6830 «프로젝트 대화» liv)이 기본 앱 · 저장된 배치 · 켜 둔 탭 · 독 고정에 남아 있어도 그 탭만 없다 — 나머지는 그대로 서고, 다시 저장된 배치에도 없다
//  Z5 옛 마지막 배치에서 기본 앱을 옮길 때도 없앤 앱은 옮기지 않는다
//  N1 좁은 폭(서랍) — 아래 칸에 뷰어만 있을 때 다른 파일을 열어도 저장된 아래 칸은 그대로, 새 뷰어는 곁칸 배치에 적힌다
//  M1 옛 기본(닫힌 아래 칸에 타임라인 하나)을 걷는다 — 열린 프로젝트(p8)는 그대로 · «앱» 탭도 한 번 걷는다(원준 10-05 «기본배치 아니게»)
//  M2 이 세션이 «열림» 을 기억해도 걷은 뒤엔 아무것도 안 올라온다
//  M3 한 번 걷으면 다시 열어도 저장소를 다시 쓰지 않는다(표식) · 표식 뒤 사람이 둔 타임라인은 그대로
//  R1 켜진 자료 탭을 다시 누르면 맨 위 폴더 · «뒤로»(마우스 옆 단추) 로 하위 폴더에 돌아간다
//  R2 이미 맨 위면 목록만 맨 위로(폴더 그대로)
//  R3 다른 탭에서 자료 탭으로 돌아오면 보던 폴더 그대로
//  R4 끌고 놓은 뒤의 click 은 «다시 누르기» 가 아니다
//  R7 «처음으로» 가 없는 탭(프로젝트)은 다시 눌러도 켜진 채 그대로
//  H1 머리줄 [자료](showPart) — 보이고 켜져 있으면 맨 위 폴더
//  H2 곁칸이 접혀 있으면 펴기만(폴더 그대로) · 다른 탭이 켜져 있으면 자료를 켜기만(폴더 그대로)
//  I1 자료가 둘이면 누른 탭의 자료만 맨 위로 — 다른 자료는 보던 폴더 그대로
//  AD1 [＋] = 앱 서랍(원준 10-05 «① 앱 서랍 + ② 의 키보드»): [＋] 바로 아래 · 곁칸 안 · 열리면 검색칸에 초점
//  AD2 묶음 둘(원준 10-05 «세션에 붙인다는 개념으로 두개 나눈건 … 살려줘») — «사이드바 앱» 아홉(독과 같은 앱 색 타일 · 이미 열린 자료엔 ＋
//      · 첫 타일이 Enter 의 과녁 · 설명 한 줄) + «이 세션에 붙이기»(화면 · 데이터가 있는 설치 앱 — 시스템 · ai-session · 도구만 · 꺼짐 제외,
//      세션이 없으면 흐리고 고를 수 없다)
//  AD3 «새 탭으로 여는 앱» 도, «앱» 칸도 없다 — 여기서 여는 것은 모두 사이드바에 선다
//  AD4 치면 거르고 Enter 로 연다(그 칸에 탭 · 서랍 닫힘) · AD5 한글 조합 중의 Enter 는 열지 않는다 · AD6 없는 이름 — 타일 0 · 안내 한 줄
//  AD7 ↓ 로 타일에 들어가 → 로 옮기면 설명이 따라간다 · 첫 줄에서 ↑ 면 검색칸 · AD8 올리면 설명 · 이미 열린 자료를 누르면 «자료 2» · AD9 Esc 로 닫힌다
//  T1 세션이 있으면 «이 세션에 붙이기» 타일을 고를 수 있고, 누르면 그 세션에 붙이기 요청(POST …/apps/attach {app_id})이 나가고 서랍이 닫힌다
//  ★ 지식(#5577 원준 2026-12-11 «지식을 하나 열어도 그 지식이 탭이 추가가 안되고 … 지식 목록이있는게 지식 탭으로 옮겨짐») — [지식] 탭은 늘 목록,
//    문서는 **문서마다 [지식 문서] 탭**. 읽기 화면 자체(원준 10-05 «곁칸에서 마크다운 이쁘게»)는 그 탭 안에서 종전대로.
//  K1(E10) 줄을 누르면 그 문서의 탭이 서서 켜진다 — 목록 탭은 목록 그대로 · 시트 · 덮개 없음 · 독은 [지식]
//  K2 짧은 제목 · 원 제목 · 메타 · 요약 · 본문(md-rendered — 제목 · 목록 · 코드 · 표) · 이름 · 위키에서 열기 · K3 첫 줄 H1(제목 되풀이)은 턴다
//  K4 6000자 넘는 본문도 끝까지 · K6 [[이름]] · [[이름|라벨]] 은 링크, 코드 안의 [[…]] 는 글자 그대로
//  K5 본문 링크는 주소를 안 바꾸고 같은 탭에서 이어 읽는다 · [뒤로] 는 한 칸씩 · 첫 문서엔 [뒤로] 가 없다 · K5s 뒤로 오면 앞 문서의 스크롤 자리
//  K7 [지식] 탭으로 돌아오면 보던 목록 자리 · K8 켜진 탭 다시 누르기 — 목록은 맨 위 · 문서는 처음으로 · E11 같은 문서는 그 탭(새 탭 없음)
//  K9 마우스 뒤로 단추 · K10 실패 안내 + 위키에서 열기 · E5a 문서 탭을 닫으면 다른 문서 탭 · E5 마지막 문서 탭을 닫으면 [지식](목록)
//  K11 열자마자 닫은 느린 문서는 아무것도 그리지 않는다 · K12 우클릭 «미리보기» · K15 떠 있는 독 높이만큼 스크롤 끝 빈자리
//  K16 제목의 마크다운 강조 표식(** · `)은 글자로 안 선다(목록 줄 · 탭 이름 · 문서 머리) · 원 제목은 세 줄까지, 누르면 펼친다
//  K0 연결된 지식이 없으면 첫 그림부터 안내 · K3b 제목과 다른 맨 앞 H1 은 남는다
//  K18 바깥 주소(새 탭) · 메일 · 위키 단추 · 보조키는 가로채지 않는다 · 같은 문서 링크는 맨 위로만
//  K19 열어 둔 문서가 서버에서 고쳐지면 다음 확인(30초 · 셸 8초 틱)에 새 판으로
//  E13 다시 열어도 문서 탭은 그대로(이름 · 펴 둔 문서) · 무엇을 펼지 모르는 문서 탭은 걷힌다
//  (K13 위키에서 열기 주소는 K2 가, K14 위키 링크 변환 도우미는 kn-links.test.mjs 가 본다. 옛 K17 «목록 ↔ 읽기 초점» 은 두 화면이 한 칸에 있을 때의 것이라 걷었다)
//  ★ 곁칸 앱의 마지막 탭(#5577 원준 2026-12-11 «마지막 탭을 지웠을 때 다른 앱으로 넘어가지 않게 … 기본 페이지가 있게 · 웹브라우저 로고에서 탭 없을 때 화면 하나»
//    «프로젝트는 왜 끌 수 있는거야 … 자료탭을 삭제할 수는 없어야할듯»)
//  E6 기본 탭 넷(콘솔 · 프로젝트 · 자료 · 지식)엔 × 가 없다 · E6b 독 메뉴 «닫기» 에서도 빠진다 · E6c «다른 탭 닫기» 는 그 앱의 줄 안에서만
//  E2 웹 둘 — 켜진 것을 닫으면 다른 웹(옆 뷰어가 아니라) · E1 마지막 웹 → 웹의 빈 화면(독 [웹] 그대로 · 주소칸 · [＋ 새 탭]) · E1b 다시 그려도 그대로
//  E8 빈 화면 주소칸 Enter → 새 웹 탭(E8b 조합 중 Enter 는 아님) · E9 빈 화면에서 독의 다른 앱 → 그 앱 · E3 · E4 뷰어 → 다른 뷰어 → 자료
//  E14 좁은 폭(서랍)은 종전대로(저장되는 켜진 탭까지) · E18 다른 세션으로 갈아 끼우면 빈 화면은 걷힌다 · E19 «기본 배치로» 는 문서 탭의 기억도 지운다 · E17 곁칸 자료 탭엔 «자료» 글자가 없다(맨 위면 경로 칸이 비고, 하위면 맨 위 칸이 아이콘만)
//  (E7 옛 배치에 없던 기본 탭이 서는 것은 B0 · B3c · M1 이, E12 답 글의 지식 링크 → 문서 탭은 pane-our-link-runtime L4 가, E15 아래 칸의 옛 규칙은 B4 · B4b 가,
//   E16 landingInApp 의 값은 pane-tabs C7–C13 이 본다)
//  ★ 독 아래 탭 줄의 폭(#5577 원준 2026-12-11 «그 탭에 제목이 항상 너무 다나와서 탭이 여러개있을 때 보기 개불편» → «너 생각대로»)
//  TW0 (배선) 곁칸 720 · 파일 탭 둘 · TW1 자리가 넉넉해도 다른 탭은 이름만 84 · 켜진 탭만 아이콘(216 까지) — 12-12 «여전히 너무 긴데» · TW1b 툴팁 = 온전한 이름
//  TW2 파일 여덟 — 켜진 탭만 아이콘, 다른 탭은 이름만 84 · [n ▾] · TW4 끝만 다른 두 이름이 서로 다르게 줄어든다
//  TW3 곁칸 340 · 자료 + 파일 일곱(신고 그 자리) — 줄 안에 온전히 보이는 탭 둘 이상 · 켜진 탭이 그중
//  E1 페이지 오류 없음(그리는 중에 던진 것). 마운트 자체가 던지면(TDZ 등) 그 장면이 «장면이 던졌다» 로 실패한다
//
//  fail-first(2026-10-01): 변경 전 판(SRC_ROOT 로 cc81bfd7~1 을 세움)에서 A1–A3 · A5 · A7 · A8 · M1 · M2 · R1 · R2 · H1 · H2 · I1 빨강,
//   paintPane 의 `pane.act = act;` 를 지운 돌연변이에서 R1 · R2 · H1 · H2 · I1 빨강(소스 정규식 X 행은 그대로 초록이던 고리),
//   bottomVisible 을 첫 paintAll 아래로 옮긴 돌연변이에서 마운트가 던져 모든 장면 빨강(S11 도 함께).
//  fail-first(2026-10-05 앱 서랍): 바꾸기 전 판(옛 고르기)에서 AD1–AD9 빨강. 돌연변이 — 한글 조합 중 Enter 막기를 빼면 AD4 · AD5,
//   격자 화살표를 빼면 AD7, ＋(하나 더) 배지를 빼면 AD2 가 빨갛다.
//  fail-first(2026-10-05 두 묶음 · 아래 칸 · «앱» 탭): 바꾸기 전 판에서 A1–A4 · A7 · M1 · AD2 · AD2b · AD3 · T1 빨강(A5 · A6 · A8 은 원래 그랬다).
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 셸 런타임 검증 미실행"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "20-dashboard.css", "40-v2.css", "42-v2-dock.css", "42-v2-panes.css", "45-v2-side-swap.css", "49-v2-ctx.css", "50-mobile.css"]
  .map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  //  mountCtxMenus — 우클릭 메뉴 배선은 셸이 아니라 main.ts 가 문서에 건다(장면 K 의 «여기서 읽기» 가 쓴다).
  stdin: { contents: "export { mountPanes } from './web/v2/panes.ts'; export { mountCtxMenus } from './web/v2/ctx-registry.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "PN", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const waitFor = async (fn, ms = 3000) => { const t0 = performance.now(); while (performance.now() - t0 < ms) { try { if (fn()) return true; } catch (_) { /* 아직 */ } await sleep(20); } return false; };
  const SRC = document.getElementById("pfsrc").textContent;
  const LAYOUT = "lively_panes_layout_v2", VIEW = "pn_view_by_sess";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  // 가짜 서버 — 자료 목록만 진짜처럼(폴더 docs · docs/sub)
  const FS = new Map();
  const seedFs = () => { FS.clear(); const put = (p, type, d) => FS.set(p, { type, size: d || 0, mtime: 1000 }); put("docs", "dir"); put("docs/inner.txt", "file", 5); put("docs/sub", "dir"); put("docs/sub/deep.txt", "file", 5); put("readme.md", "file", 8); put("notes.txt", "file", 5); };
  const kids = (dir) => [...FS.keys()].filter((p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") === dir);
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  //  설치 앱 — 붙일 수 있는 것은 화면(ui.pages)이나 데이터(data.tables)가 있는 것. 나머지는 묶음에 서면 안 된다.
  const APPS = [
    { id: "memo", title: "메모", status: "active", manifest: { ui: { pages: [{ key: "main", title: "메모" }] } } },
    { id: "check", title: "보고서 점검표", status: "active", manifest: { data: { tables: [{ name: "checks" }] } } },
    { id: "ai-session", title: "AI 세션", status: "active", manifest: { ui: { pages: [{ key: "m" }] } } },
    { id: "sys", title: "시스템 앱", status: "active", source: { kind: "builtin" }, manifest: { system: "inbox", ui: { pages: [{ key: "m" }] } } },
    { id: "tool", title: "도구만", status: "active", manifest: { permissions: { tools: ["t"] } } },
    { id: "off", title: "꺼진 앱", status: "disabled", manifest: { ui: { pages: [{ key: "m" }] } } },
  ];
  window.__attach = [];
  //  지식 — 프로젝트에 연결된 목록(__kn)과 문서(__knDocs). __knDelay[이름] ms 뒤에 답하고, 문서가 없으면 500.
  window.__kn = null; window.__knDocs = {}; window.__knDelay = {};
  window.fetch = async (url, init) => {
    const u = new URL(url, "http://x/");
    if (u.pathname === "/api/ui/apps") return J({ apps: APPS });
    const sa = /^\/api\/ui\/terminal\/sessions\/([^/]+)\/apps(\/attach)?$/.exec(u.pathname);
    if (sa && sa[2] && (init?.method || "GET") === "POST") { window.__attach.push({ sid: decodeURIComponent(sa[1]), body: JSON.parse(init.body || "{}") }); return J({ ok: true }); }
    if (sa && !sa[2]) return J({ apps: [] });
    const mm = /\/projects\/(\d+)(\/.*)?$/.exec(u.pathname);
    if (mm && mm[2] === "/files") { const q = u.searchParams.get("path") || ""; return J({ items: kids(q).map((p) => { const e = FS.get(p); return { name: p.split("/").pop(), type: e.type, size: e.size, mtime: e.mtime }; }) }); }
    //  #5577 파일 몸통도 — 안 주면 뷰어가 404 를 받아 기억을 지우고(showFail), 펴 둔 파일을 모르는 뷰어는 «닫은 탭» 더미에 안 쌓인다(B4b).
    if (mm && mm[2] === "/file") { const e = FS.get(u.searchParams.get("path") || ""); return e && e.type === "file" ? new Response("x".repeat(e.size || 1), { status: 200, headers: { "content-type": "text/plain" } }) : J({ error: "no" }, 404); }
    if (mm && !mm[2]) return J({ project: { id: Number(mm[1]), name: "P", status_category: "started", ...(window.__kn ? { knowledge: window.__kn } : {}) } });
    if (u.pathname === "/api/ui/knowledge") { window.__knColl = (window.__knColl || 0) + 1; return J({ entries: [] }); }   // 본문 :::collection 의 목록 조회 — 그려졌는지 센다
    const kd = /^\/api\/ui\/knowledge\/([^/]+)$/.exec(u.pathname);
    if (kd) {
      const nm = decodeURIComponent(kd[1]);
      if (window.__knDelay[nm]) await new Promise((z) => setTimeout(z, window.__knDelay[nm]));
      return window.__knDocs[nm] ? J({ knowledge: window.__knDocs[nm] }) : J({ error: "boom" }, 500);
    }
    return J({ error: "no" }, 404);
  };
  localStorage.setItem("lively_ui_token", "t");
  const resizeHooks = new Set();
  window.ResizeObserver = class {
    constructor(cb) { this.cb=cb; this.nodes=new Set(); resizeHooks.add(this); }
    observe(n) { this.nodes.add(n); } unobserve(n) { this.nodes.delete(n); }
    disconnect() { this.nodes.clear(); resizeHooks.delete(this); }
  };
  const refitTabs = () => { for(const ro of resizeHooks) if([...ro.nodes].some(n=>n.isConnected && n.matches('.pn-tabs'))) ro.cb([]); };
  window.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(e) { setTimeout(() => this.cb([{ target: e, isIntersecting: true }]), 0); } unobserve() {} disconnect() {} };

  let handle = null;
  const mount = async (id = 7, sid = null) => {
    if (handle) { try { handle.destroy(); } catch (_) { /* 이미 */ } handle = null; }
    document.getElementById("app")?.remove();
    const host = document.createElement("div");
    host.id = "app"; host.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;display:flex;flex-direction:column;background:var(--bg)";
    document.body.append(host);
    const PN = (new Function(SRC + "\n;return PN;"))();
    window.__PN = PN;                              // 이 마운트와 같은 모듈 한 벌(우클릭 표 bindCtx 를 같이 본다)
    handle = PN.mountPanes(host, { id, detail: { project: { id, name: "P", ...(window.__kn ? { knowledge: window.__kn } : {}) } }, data: () => ({ projects: [{ id, name: "P" }], sessions: [], loadedAt: Date.now() }), sessionId: sid, onOpenDrawer: () => {}, onCloseDrawer: () => {} });
    await sleep(350);
    return handle;
  };
  const store = () => JSON.parse(localStorage.getItem(LAYOUT) || "null");
  const views = () => JSON.parse(localStorage.getItem(VIEW) || "{}");
  const zone = (z) => $(`#app .pn-pane[data-zone="${z}"]`);
  const shown = (el) => !!el && !el.hidden && el.getClientRects().length > 0 && getComputedStyle(el).display !== "none";
  //  아래 칸이 «섰나» — 칸 · 경계선 · 가운데 열의 no-bottom 셋이 같은 말을 해야 한다
  const bottomUp = () => { const s = $$("#app .v2-split").find((n) => n.getAttribute("aria-label") === "아래 칸 높이"); return { pane: shown(zone("bottom")), split: s ? !s.hidden : null, col: !$("#app .pn-col")?.classList.contains("no-bottom") }; };
  const tabNames = (z) => $$(`#app .pn-pane[data-zone="${z}"] .pn-tab`).map((b) => b.getAttribute("aria-label"));
  const actTab = (z) => $$(`#app .pn-pane[data-zone="${z}"] .pn-tab`).find((b) => b.getAttribute("aria-selected") === "true")?.getAttribute("aria-label") || null;
  const tabBtn = (z, nm) => $$(`#app .pn-pane[data-zone="${z}"] .pn-tab`).find((b) => b.getAttribute("aria-label") === nm);
  const popClose = () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); $$(".dash-pop").forEach((n) => n.remove()); };
  const openAdd = async (z = "side") => { popClose(); $(`#app .pn-pane[data-zone="${z}"] .pn-tab-add`).click(); await sleep(60); };
  //  [＋] = 앱 서랍(v2/pane-drawer) — 제목 · 발치 단추 · 타일
  const DR = ".dash-pop.pn-adraw";
  const popHead = () => $(DR + " .pn-dock-more-sh b")?.textContent || null;
  const popFoot = () => $$(DR + " .pn-adraw-f .btn-text").map((b) => b.textContent.trim());
  const clickFoot = async (txt) => { const b = $$(DR + " .pn-adraw-f .btn-text").find((x) => x.textContent.trim() === txt); if (!b) return false; b.click(); await sleep(80); return true; };
  const tileOf = (nm) => $$(DR + " .pn-dock-tile").find((x) => x.querySelector(".pn-dock-tile-n")?.textContent.trim() === nm) || null;
  const clickRow = async (nm) => { const b = tileOf(nm); if (!b) return false; b.click(); await sleep(120); return true; };
  const descNow = () => $(DR + " .pn-adraw-desc")?.textContent || null;
  //  #5577 곁칸 자료는 맨 위 칸에 «자료» 이름을 세우지 않는다 — 맨 위면 경로 칸이 비고(""), 하위면 맨 위 칸이 아이콘만(⌂ 로 적는다).
  const crumb = (root) => (root ? $$(".pn-fcrumb", root).map((b) => b.textContent || "⌂").join("/") : null);
  const fpOrder = (root) => (root ? $$("[data-fp]", root).map((n) => n.dataset.fp) : []);
  const filesRoot = () => $$('#app .pn-pane[data-zone="side"] .pn-files').find((n) => !n.hidden) || null;
  //  ⚠ 폴더 열기 · 뒤로는 **플랫폼과 무관한 손**으로 — 자료 칸은 모듈을 읽을 때 맥/윈도 단축키 표를 고른다(finder-keys isMacPlatform).
  //   ⌘↓ · ⌘[ 로 짜면 맥에선 초록, 리눅스 CI 에선 폴더에 못 들어가 빨강이었다(PR #1216 첫 CI).
  const enterDocs = async (root) => {
    await waitFor(() => fpOrder(root).includes("docs"), 4000);
    $$("[data-fp]", root).find((n) => n.dataset.fp === "docs").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }));   // 두 번 누르기 = 열기
    await waitFor(() => fpOrder(root).includes("docs/inner.txt"));
  };
  const goBack = (root) => root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 3 }));   // 마우스 옆 단추(뒤로)
  const clk = async (el) => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); await sleep(150); };
  const fresh = () => { for (const k of [LAYOUT, VIEW, "pn_act_by_sess", "pn_ed_path", "pn_ed_tabs", "pn_kdoc_v1", "pn_web_url", "v2.side.defaultApps"]) localStorage.removeItem(k); seedFs(); };   // 장면끼리 기억을 물려주지 않는다

  // ── A — 처음 쓰는 브라우저 · 아래 칸에는 새로 열지 않는다 ──
  try {
    fresh(); await mount();
    const a = {}; R.a = a;
    const s0 = store(); a.store0 = { bottom: s0?.p?.[7]?.bottom ?? null, act: s0?.p?.[7]?.act?.bottom ?? null, seeded: s0?.seeded || null, last: s0?.last ?? null };   // #6256 후속 — last 는 더 적지 않는다
    a.b0 = bottomUp(); a.side0 = tabNames("side");
    await openAdd(); a.foot0 = popFoot(); popClose();
    const menuOf = async (z, nm) => { tabBtn(z, nm).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 50, clientY: 50 })); await sleep(80); return $$(".pn-ctx .pn-ctx-i, .pn-ctx button").filter((b) => b.textContent.trim()); };
    a.menu = (await menuOf("side", "지식")).map((b) => b.textContent.trim());
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await sleep(60);
    //  옛 배치 — 아래 칸에 사람이 둔 탭(이 판 전에 둔 것)
    const legacy = { main: ["sessions"], side: ["files", "knowledge"], bottom: ["timeline", "web"], act: { main: "sessions", side: "files", bottom: "timeline" }, sideOn: true, bottomOn: true, pin: [] };
    localStorage.setItem(LAYOUT, JSON.stringify({ last: legacy, p: { 7: legacy }, seeded: { tasks: 1, bottom: 1, apps: 1 } })); localStorage.removeItem(VIEW);
    await mount();
    a.legacy = { b: bottomUp(), add: !!$('#app .pn-pane[data-zone="bottom"] .pn-tab-add'), tabs: tabNames("bottom") };
    const send = (await menuOf("bottom", "웹")).find((b) => /로 보내기/.test(b.textContent));
    a.sendLabel = send ? send.textContent.trim() : null;
    if (send) { send.click(); await sleep(150); }
    a.afterSend = { side: tabNames("side"), bottom: tabNames("bottom"), b: bottomUp() };
    tabBtn("bottom", "타임라인").parentElement.querySelector(".pn-tab-x").click(); await sleep(120);
    a.lastClosed = bottomUp();
    await openAdd(); await clickFoot("기본 배치로"); await sleep(150);
    const sr = store(); a.reset = { b: bottomUp(), bottom: sr.p[7].bottom, side: tabNames("side") };
    localStorage.setItem(VIEW, JSON.stringify({ p7: { bottomOn: true } }));          // 다른 세션의 «열림» 기억 + 빈 내용
    await mount(); a.remembered = bottomUp();
  } catch (e) { R.errA = String(e && e.stack || e); }

  // ── B — 아래 칸은 줄기만 한다(원준 10-05 «아래칸에 여는거 우리 안하기로 했잖음») ──
  try {
    fresh();
    const legacy = { main: ["sessions"], side: ["files", "knowledge"], bottom: ["timeline", "web", "editor"], act: { main: "sessions", side: "files", bottom: "web" }, sideOn: true, bottomOn: true, pin: [] };
    localStorage.setItem(LAYOUT, JSON.stringify({ last: legacy, p: { 7: legacy }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } })); localStorage.removeItem(VIEW);
    localStorage.setItem("pn_ed_path", JSON.stringify({ p7: "readme.md" }));       // 아래 칸의 뷰어가 펴 둔 파일(세션 없음 → 기억 열쇠 p7)
    await mount();
    const b = {}; R.b = b;
    const keys = (z) => $$(`#app .pn-pane[data-zone="${z}"] .pn-tabwrap`).map((w) => w.dataset.tab);
    const actKey = (z) => $$(`#app .pn-pane[data-zone="${z}"] .pn-tabwrap`).find((w) => w.querySelector('.pn-tab[aria-selected="true"]'))?.dataset.tab || null;
    const wrapOf = (z, k) => $(`#app .pn-pane[data-zone="${z}"] .pn-tabwrap[data-tab="${k}"]`);
    const menuKey = async (z, k) => { popClose(); wrapOf(z, k).querySelector(".pn-tab").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 })); await sleep(80); return $$(".pn-ctx .pn-ctx-i, .pn-ctx button").filter((x) => x.textContent.trim()); };
    const pick = async (z, k, re) => { const it = (await menuKey(z, k)).find((x) => re.test(x.textContent.trim())); if (it) { it.click(); await sleep(150); } else popClose(); return !!it; };
    const snap = () => ({ side: keys("side"), bottom: keys("bottom"), actSide: actKey("side"), actBottom: actKey("bottom"), up: bottomUp() });
    b.start = snap();
    //  B1 «하나 더» — 아래 칸의 옛 웹 탭에서
    b.moreItem = await pick("bottom", "web", /^새 웹 탭$/);
    b.B1 = snap();
    //  B3 뷰어 — 아래 칸에 readme.md 뷰어가 있다
    const viewer = (p) => { $("#app .pn-wrap").dispatchEvent(new CustomEvent("pn-viewer-open", { detail: { path: p } })); return sleep(200); };
    await viewer("notes.txt"); b.B3 = snap();
    await viewer("readme.md"); b.B3b = snap();
    //  B2 끌기 — 포인터로(R4 와 같은 손). 곁칸 → 아래 칸 줄(막힘), 아래 칸 → 곁칸 줄(된다)
    const dragTo = async (z, k, toZone) => {
      const w = wrapOf(z, k); const r0 = w.getBoundingClientRect(); const bar = $(`#app .pn-pane[data-zone="${toZone}"] .pn-tabbar`).getBoundingClientRect();   // #5319 곁칸은 띠 대신 독이 선 줄 — 줄에 놓는다
      const P = (type, x, y) => (type === "pointerdown" ? w.querySelector(".pn-tab") : window).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 7, pointerType: "mouse" }));
      const x0 = r0.left + r0.width / 2, y0 = r0.top + r0.height / 2, x1 = bar.left + Math.min(40, bar.width / 2), y1 = bar.top + bar.height / 2;
      P("pointerdown", x0, y0); P("pointermove", x0 + 8, y0 + 30); P("pointermove", (x0 + x1) / 2, (y0 + y1) / 2); P("pointermove", x1, y1); await sleep(30);
      const lit = !!$(`#app .pn-pane[data-zone="${toZone}"] .pn-tabbar.drop`);
      P("pointerup", x1, y1); await sleep(150);
      return lit;
    };
    b.litToBottom = await dragTo("side", "knowledge", "bottom"); b.B2 = snap();
    b.litToSide = await dragTo("bottom", "web", "side"); b.B2w = snap();
    //  B4 닫은 탭 다시 열기 — 아래 칸의 타임라인을 닫고 되살린다
    wrapOf("bottom", "timeline").querySelector(".pn-tab-x").click(); await sleep(150); b.B4closed = snap();
    b.reopen1 = await pick("side", "files", /^닫은 탭 다시 열기/); b.B4 = snap();
    //  B4b 마지막 탭 — 아래 칸에 남은 뷰어 하나를 닫으면 칸이 사라지고, 되살려도 곁칸이다
    const lastKey = keys("bottom")[0]; b.lastKey = lastKey;
    if (lastKey) { wrapOf("bottom", lastKey).querySelector(".pn-tab-x").click(); await sleep(150); }
    b.B4bClosed = snap();
    b.reopen2 = await pick("side", "files", /^닫은 탭 다시 열기/); b.B4b = snap();
    const plant = async (lay, ed, id = 7) => {
      fresh(); localStorage.setItem(LAYOUT, JSON.stringify({ last: lay, p: { [id]: lay }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));   // 콘솔 걷기(#4876)는 M·A 장면이 본다
      localStorage.setItem("pn_ed_path", JSON.stringify(ed)); await mount(id);
    };
    //  B3c 닫힌 아래 칸에 readme.md 뷰어 — 같은 파일을 연다
    await plant({ main: ["sessions"], side: ["files"], bottom: ["timeline", "editor"], act: { main: "sessions", side: "files", bottom: "timeline" }, sideOn: true, bottomOn: false, pin: [] }, { p7: "readme.md" });
    b.B3c0 = snap(); await viewer("readme.md"); b.B3c = snap();
    //  B5 같은 파일(notes.txt)의 뷰어가 곁칸(editor#2)과 닫힌 아래 칸(editor)에 하나씩 — 곁칸 것을 닫고 되살린다
    await plant({ main: ["sessions"], side: ["files", "editor#2"], bottom: ["timeline", "editor"], act: { main: "sessions", side: "files", bottom: "timeline" }, sideOn: true, bottomOn: false, pin: [] }, { p7: "notes.txt", "p7#2": "notes.txt" });
    b.B50 = snap();
    wrapOf("side", "editor#2").querySelector(".pn-tab-x").click(); await sleep(150);
    b.reopen5 = await pick("side", "files", /^닫은 탭 다시 열기/); b.B5 = snap();
    //  B6 새 프로젝트(9) — last 에 옛 아래 칸 · 웹이 있다. 물려받지 않는다(#6256 후속)
    fresh();
    const old7 = { main: ["sessions"], side: ["files", "knowledge"], bottom: ["timeline", "web"], act: { main: "sessions", side: "files", bottom: "web" }, sideOn: true, bottomOn: true, pin: [] };
    localStorage.setItem(LAYOUT, JSON.stringify({ last: old7, p: { 7: old7 }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));
    await mount(9); b.B6 = snap(); await clk(tabBtn("side", "지식")); const s6 = store(); b.B6store = { p9: s6.p && s6.p[9] ? { side: s6.p[9].side, bottom: s6.p[9].bottom } : null, p7: s6.p[7].bottom };
    //  N1 좁은 폭 — 모바일 질의만 맞다고 답한다(셸은 matchMedia(MOBILE_MQ) 로 좁은 폭을 안다)
    const realMM = window.matchMedia.bind(window);
    window.matchMedia = (q) => (/max-width/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } } : realMM(q));
    try {
      await plant({ main: ["sessions"], side: ["files"], bottom: ["timeline", "editor"], act: { main: "sessions", side: "files", bottom: "timeline" }, sideOn: true, bottomOn: true, pin: [] }, { p7: "readme.md" });
      b.N1narrow = handle && $$("#app .pn-pane[data-zone=\"side\"] .pn-tabwrap").some((w) => w.dataset.tab === "timeline");   // 서랍이 아래 칸 탭까지 든다 = 좁은 폭으로 섰다
      await viewer("notes.txt"); const sn = store(); b.N1 = { bottom: sn.p[7].bottom, side: sn.p[7].side };
    } finally { window.matchMedia = realMM; }
  } catch (e) { R.errB = String(e && e.stack || e); }

  // ── Z — 물려받기 없앰 · 더해 둔 앱은 한 번 기본 앱으로(#6256 후속, 상민님 2026-12-15) ──
  try {
    const d = {}; R.z = d;
    const keysOf = (z) => $$(`#app .pn-pane[data-zone="${z}"] .pn-tabwrap`).map((w) => w.dataset.tab);
    const xOf = (k) => !!$(`#app .pn-pane[data-zone="side"] .pn-tabwrap[data-tab="${k}"] .pn-tab-x`);
    const apps = () => localStorage.getItem("v2.side.defaultApps");
    //  D1 ★실측 — 직전 프로젝트(#6252)의 배치: 늘 있는 넷 + 다른 세션의 웹 탭 셋(주소는 그 세션 것), 켜 둔 탭은 셋째 웹
    fresh();
    const l6252 = { main: ["sessions"], side: ["console", "tasks", "knowledge", "files", "web", "web#2", "web#3"], bottom: [], act: { main: "sessions", side: "web#3", bottom: null }, sideOn: true, bottomOn: false, pin: [] };
    localStorage.setItem(LAYOUT, JSON.stringify({ last: l6252, p: { 6252: l6252 }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));
    localStorage.setItem("pn_web_url", JSON.stringify({ "s-old": "https://a.example/", "s-old#2": "https://b.example/", "s-old#3": "https://c.example/" }));
    await mount(6256, "s-new");
    const s1 = store();
    d.D1 = { side: keysOf("side"), p: s1.p?.[6256]?.side ?? null, act: s1.p?.[6256]?.act?.side ?? null, apps: apps(), mark: s1.seeded?.addedApps ?? null };
    //  D2 곁칸에 더해 둔 앱 — 타임라인 · 지난 세션(곁칸) · 미리보기(아래 칸) · 웹
    fresh();
    const lAdd = { main: ["sessions"], side: ["console", "files", "timeline", "tasks", "knowledge", "archive", "web"], bottom: ["preview"], act: { main: "sessions", side: "timeline", bottom: "preview" }, sideOn: true, bottomOn: true, pin: [] };
    localStorage.setItem(LAYOUT, JSON.stringify({ last: lAdd, p: { 5: lAdd }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));
    await mount(12);
    d.D2 = { side: keysOf("side"), apps: JSON.parse(apps() || "null"), x: { timeline: xOf("timeline"), archive: xOf("archive") } };
    //  D3 표식이 선 뒤 마지막 배치가 바뀌었다(옛 판 창이 적었다) — 다시 옮기지 않는다
    const s3 = store(); s3.last = { ...lAdd, side: [...lAdd.side, "sessfiles"] }; localStorage.setItem(LAYOUT, JSON.stringify(s3));
    await mount(13);
    d.D3 = { side: keysOf("side"), apps: JSON.parse(apps() || "null") };
    //  D4 없앤 앱 — 기본 앱 목록 · 이 프로젝트의 배치(켜 둔 탭 · 고정까지)에 남아 있다. 번호가 붙은 것과 꼴이 깨진 것도 같다. was = 그 앱이 처음부터 없던 같은 배치.
    const look = () => ({ side: keysOf("side"), names: tabNames("side"), act: actTab("side"), dock: $$("#app .pn-dock-it").map((n) => n.dataset.type) });
    fresh();
    const lNew = { main: ["sessions"], side: ["console", "files", "tasks", "knowledge"], bottom: [], act: { main: "sessions", side: null, bottom: null }, sideOn: true, bottomOn: false, pin: ["files"] };
    localStorage.setItem(LAYOUT, JSON.stringify({ last: lNew, p: { 14: lNew }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1, addedApps: 1 } }));
    localStorage.setItem("v2.side.defaultApps", JSON.stringify(["timeline"]));
    await mount(14);
    const was = look();
    fresh();
    const lOld = { main: ["sessions"], side: ["console", "liv", "files", "tasks", "knowledge", "liv#2"], bottom: [], act: { main: "sessions", side: "liv", bottom: null }, sideOn: true, bottomOn: false, pin: ["liv", "files"] };
    localStorage.setItem(LAYOUT, JSON.stringify({ last: lOld, p: { 14: lOld }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1, addedApps: 1 } }));
    localStorage.setItem("v2.side.defaultApps", JSON.stringify(["liv", "timeline", "liv#2", "editor#0", 7]));
    await mount(14);
    const d4 = look();
    await clk(tabBtn("side", "프로젝트"));                                         // 배치를 한 번 고쳐 다시 저장하게 한다
    d.D4 = { now: d4, was, saved: store().p?.[14]?.side ?? null };
    //  D5 옛 마지막 배치의 곁칸에 남은 없앤 앱 — 이관(기기마다 한 번)이 기본 앱으로 옮기지 않는다
    fresh();
    localStorage.setItem(LAYOUT, JSON.stringify({ last: { ...lOld, side: [...lOld.side, "timeline"], act: { main: "sessions", side: "console", bottom: null }, pin: [] }, p: {}, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));
    await mount(15);
    d.D5 = { side: keysOf("side"), apps: JSON.parse(apps() || "null") };
  } catch (e) { R.errZ = String(e && e.stack || e); }

  // ── M — 옛 기본값이 저장된 브라우저(한 번 걷기) ──
  try {
    const parked = (extra = {}) => ({ main: ["sessions"], side: ["files", "knowledge", "apps"], bottom: ["timeline"], act: { main: "sessions", side: "files", bottom: "timeline" }, sideOn: true, bottomOn: false, pin: [], ...extra });
    fresh();
    localStorage.setItem(LAYOUT, JSON.stringify({ last: parked(), p: { 7: parked(), 8: parked({ bottomOn: true }) }, seeded: { tasks: 1 } }));
    localStorage.setItem(VIEW, JSON.stringify({ p7: { bottomOn: true } }));         // 이 세션은 «열림» 을 기억한다
    await mount();
    const m = {}; R.m = m;
    const s = store(); m.store = { last: s.last.bottom, p7: s.p[7].bottom, p8: s.p[8].bottom, seeded: s.seeded, side: s.p[7].side };
    m.b = bottomUp();
    const raw = localStorage.getItem(LAYOUT); await mount(); m.same = raw === localStorage.getItem(LAYOUT);
    const st = store(); st.p[7].bottom = ["timeline"]; st.p[7].bottomOn = false; st.last = st.p[7];
    localStorage.setItem(LAYOUT, JSON.stringify(st)); localStorage.setItem(VIEW, "{}");
    await mount(); m.afterMarker = store().p[7].bottom;
    await mount(8); m.p8 = { b: bottomUp(), tabs: tabNames("bottom") };
  } catch (e) { R.errM = String(e && e.stack || e); }

  // ── R — 켜진 탭을 다시 누르면 처음으로 ──
  try {
    fresh(); await mount();
    const r = {}; R.r = r;
    await clk(tabBtn("side", "자료"));   // 기본 켜진 탭은 콘솔(#4876) — 자료 장면은 자료를 먼저 켠다
    let root = filesRoot(); await waitFor(() => fpOrder(root).length > 0);
    //  E17 맨 위 — 경로 칸에 «자료» 글자가 없다(독 · 탭이 이미 «자료»). 머리 줄의 개수 · 자료 앱 문은 그대로.
    r.E17top = { kids: $(".pn-fcrumbs", root)?.childElementCount ?? null, word: /자료/.test($(".pn-frow1", root)?.textContent || ""), door: !!$(".pn-fapp", root) };
    await enterDocs(root); r.in = crumb(root);
    //  E17 하위 폴더 — 맨 위로 가는 칸은 아이콘만 · 이름은 aria-label · title 에만
    { const c0 = $(".pn-fcrumb", root); r.E17sub = c0 ? { text: c0.textContent, aria: c0.getAttribute("aria-label"), icon: !!c0.querySelector("svg") } : null; }
    await clk(tabBtn("side", "자료")); r.R1 = crumb(root);
    goBack(root); await waitFor(() => fpOrder(root).includes("docs/inner.txt")); r.R1back = crumb(root);
    await clk(tabBtn("side", "자료")); await waitFor(() => !fpOrder(root).includes("docs/inner.txt"));
    const body = $(".pn-fbody", root); const pad = document.createElement("div"); pad.style.cssText = "height:3000px;flex:none"; body.append(pad); body.scrollTop = 300;
    r.scrolled = body.scrollTop; await clk(tabBtn("side", "자료")); r.R2 = { top: body.scrollTop, crumb: crumb(root) };
    await enterDocs(root);
    await clk(tabBtn("side", "프로젝트")); await clk(tabBtn("side", "자료")); r.R3 = { act: actTab("side"), crumb: crumb(root) };
    await clk(tabBtn("side", "프로젝트")); await clk(tabBtn("side", "프로젝트")); r.R7 = actTab("side");
    await clk(tabBtn("side", "자료")); root = filesRoot(); r.in4 = crumb(root);
    const wrap = tabBtn("side", "자료").parentElement; const b = wrap.getBoundingClientRect();
    const P = (type, x, y) => (type === "pointerdown" ? wrap.querySelector(".pn-tab") : window).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 5, pointerType: "mouse" }));
    P("pointerdown", b.left + b.width / 2, b.top + b.height / 2); P("pointermove", b.left + b.width / 2 + 40, b.top + b.height / 2); P("pointerup", b.left + b.width / 2 + 40, b.top + b.height / 2);
    wrap.querySelector(".pn-tab").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); await sleep(150);
    r.R4 = crumb(filesRoot());
  } catch (e) { R.errR = String(e && e.stack || e); }

  // ── H — 머리줄 [자료] = showPart ──
  try {
    fresh(); const h = await mount();
    const o = {}; R.h = o;
    await clk(tabBtn("side", "자료"));
    let root = filesRoot(); await waitFor(() => fpOrder(root).length > 0); await enterDocs(root);
    h.showPart("files"); await sleep(200); o.H1 = crumb(root);
    await enterDocs(root);
    //  #5319 넓은 화면의 곁칸 접기는 문패 맨 오른쪽 단추(⌘⌥B)다 — 곁칸 머리 줄은 독이 쓴다.
    $('#app .pn-door-side').click(); await sleep(100); o.collapsed = !shown(zone("side"));
    h.showPart("files"); await sleep(200); o.H2a = { side: shown(zone("side")), crumb: crumb(filesRoot()) };
    await clk(tabBtn("side", "프로젝트")); h.showPart("files"); await sleep(200); o.H2b = { act: actTab("side"), crumb: crumb(filesRoot()) };
  } catch (e) { R.errH = String(e && e.stack || e); }

  // ── I — 자료가 둘(files · files#2) ──
  try {
    fresh(); await mount();
    const i = {}; R.i = i;
    await clk(tabBtn("side", "자료"));
    await openAdd(); await clickRow("자료"); await sleep(200);   // 이미 열린 자료 = 하나 더
    const roots = $$('#app .pn-pane[data-zone="side"] .pn-files');
    const second = roots.find((n) => !n.hidden); await waitFor(() => fpOrder(second).length > 0); await enterDocs(second);
    const first = roots.find((n) => n !== second);
    await clk(tabBtn("side", "자료")); await waitFor(() => fpOrder(first).length > 0); await enterDocs(first);
    await clk(tabBtn("side", "자료")); i.first = crumb(first); i.second = crumb(second); i.count = roots.length;
  } catch (e) { R.errI = String(e && e.stack || e); }

  // ── D — 앱 서랍(원준 10-05 «① 앱 서랍 + ② 의 키보드») ──
  try {
    fresh(); await mount();
    const d = {}; R.d = d;
    for (const nm of ["콘솔", "프로젝트", "지식", "앱"]) { const b = tabBtn("side", nm); if (b) { b.parentElement.querySelector(".pn-tab-x")?.click(); await sleep(80); } }
    d.sideTabs = tabNames("side");                                              // #5577 기본 탭 넷은 × 가 없다 — 그대로 남는다
    await openAdd();
    const dr = $(DR); const inp = dr && dr.querySelector("input");
    const add = $('#app .pn-pane[data-zone="side"] .pn-tab-add').getBoundingClientRect(), pr = zone("side").getBoundingClientRect(), rr = dr ? dr.getBoundingClientRect() : null;
    d.open = { has: !!dr, focus: !!inp && document.activeElement === inp, top: rr ? Math.round(rr.top - add.bottom) : null, inPane: !!rr && rr.left >= pr.left - 0.5 && rr.right <= pr.right + 0.5 };
    await waitFor(() => !$(DR + " .pn-adraw-wait"));                              // «이 세션에 붙이기» 목록이 온다
    const info = (t) => ({ n: t.querySelector(".pn-dock-tile-n").textContent, plus: !!t.querySelector(".pn-adraw-plus"), sel: t.getAttribute("aria-selected") === "true", off: t.disabled,
      gi: !!t.querySelector('svg.v2-gi .v2-gi-glyph[stroke^="var(--gi-c-"]') });
    const tiles = () => $$(DR + " .pn-dock-tile:not([disabled])").map(info);
    d.secs = $$(DR + " .pn-dock-more-sec").map((sec) => ({ t: sec.querySelector(".pn-dock-more-sh b").textContent, note: sec.querySelector(".pn-dock-more-sh .pn-fine").textContent, tiles: [...sec.querySelectorAll(".pn-dock-tile")].map(info) }));
    d.desc0 = descNow();
    d.noNewTab = !!dr && !dr.querySelector("a") && !/새 탭으로/.test(dr.textContent) && !tileOf("앱");
    inp.value = "타임"; inp.dispatchEvent(new Event("input", { bubbles: true })); await sleep(30);
    d.typed = { tiles: tiles().map((t) => t.n + (t.sel ? "*" : "")), desc: descNow() };
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })); await sleep(60);
    d.imeKept = !!$(DR) && !tabNames("side").includes("타임라인");
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await sleep(150);
    d.entered = { closed: !$(DR), tabs: tabNames("side"), act: actTab("side") };
    await openAdd(); const inp2 = $(DR + " input");
    inp2.value = "zzz"; inp2.dispatchEvent(new Event("input", { bubbles: true })); await sleep(30);
    d.none = { tiles: $$(DR + " .pn-dock-tile").length, desc: descNow() };
    inp2.value = ""; inp2.dispatchEvent(new Event("input", { bubbles: true })); await sleep(30);
    inp2.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); await sleep(20);
    const first = document.activeElement?.querySelector?.(".pn-dock-tile-n")?.textContent || null;
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); await sleep(20);
    d.arrows = { first, now: document.activeElement?.querySelector?.(".pn-dock-tile-n")?.textContent || null, desc: descNow() };
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); await sleep(20);
    d.backToInput = document.activeElement === inp2;
    tileOf("웹").dispatchEvent(new MouseEvent("mouseenter")); await sleep(20);
    d.hover = descNow();
    await clickRow("자료");
    d.more = { closed: !$(DR), tabs: tabNames("side") };
    await openAdd();
    const existingSearch = $(DR + " input"); existingSearch.value = "지식"; existingSearch.dispatchEvent(new Event("input", { bubbles: true }));
    const existingTile = tileOf("지식"), beforeExisting = tabNames("side").length;
    d.existingFound = !!existingTile && !existingTile.querySelector('.pn-adraw-plus');
    existingTile?.click(); await sleep(60);
    d.existingOpened = !$(DR) && actTab("side") === "지식" && tabNames("side").length === beforeExisting;
    await openAdd(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await sleep(40);
    d.esc = !$(DR);
  } catch (e) { R.errD = String(e && e.stack || e); }

  // #6229: 파일을 닫지 않고, 보던 폴더의 목록으로 돌아온다.
  try {
    fresh(); await mount(); await clk(tabBtn("side", "자료"));
    await openAdd(); await clickRow("자료"); await sleep(100);
    const openedFiles = $$('#app .pn-files').find(n=>!n.hidden);
    openedFiles.querySelector('[data-fp="docs"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await sleep(100);
    $('#app .pn-wrap').dispatchEvent(new CustomEvent('pn-viewer-open', {detail:{path:'docs/inner.txt'}})); await sleep(200);
    //  #6629 좁은 곁칸은 [자료 목록] 아이콘 대신 왼쪽에 붙은 «가장 최근 자료 탭»(pn-stick)이 같은 일을 한다 — 둘 중 보이는 것을 누른다.
    const backBtn = $('#app [aria-label="보던 자료 목록으로 돌아가기"]');
    const stick = $('#app .pn-pane[data-zone="side"] .pn-tabwrap.pn-stick .pn-tab');
    const back = shown(backBtn) ? backBtn : stick;
    const before = tabNames('side').length;
    R.listBackPresent = shown(back);
    back?.click(); await sleep(100);
    R.listBack = actTab('side') === '자료 2' && openedFiles.querySelector('.pn-fcrumbs')?.textContent.includes('docs') && tabNames('side').length === before;
  } catch(e) { R.listBackError=String(e); }

  // #6229: 상단 앱 추가와 별개인 앱 안 새 탭.
  try {
    const n = R.newTabs = {};
    fresh(); await mount(); await clk(tabBtn('side', '자료'));
    const addFiles = $('#app .pn-sub-acts [aria-label="자료 새 탭"]');
    n.filesButton = shown(addFiles); addFiles?.click(); await sleep(100);
    n.files = actTab('side') === '자료 2' && !document.querySelector('.pn-adraw');
    await clk(tabBtn('side', '지식'));
    const addKn = $('#app .pn-sub-acts [aria-label="지식 새 탭"]');
    n.knButton = shown(addKn); addKn?.click(); await sleep(100);
    n.knowledge = actTab('side') === '지식 2' && !document.querySelector('.pn-adraw');
    await openAdd(); await clickRow('웹'); await sleep(100);
    const countWeb = ()=>tabNames('side').filter(x=>/^웹/.test(x)).length;
    const before = countWeb(), addWeb = $('#app .wts .wts-add');   // #7109 웹 탭 줄의 더하기
    n.webButton = shown(addWeb); addWeb?.click(); await sleep(100);
    n.web = countWeb() === before+1 && !document.querySelector('.pn-adraw');
    n.appButton = !!$('#app .pn-tab-add[aria-label="앱 추가"]');
  } catch(e) { R.newTabsError=String(e); }

  // ── T — 세션이 있으면 «이 세션에 붙이기» 를 고른다 ──
  try {
    fresh(); await mount(7, "s1");
    const t = {}; R.t = t;
    await openAdd(); await waitFor(() => !$(DR + " .pn-adraw-wait"));
    const memo = tileOf("메모");
    t.enabled = !!memo && !memo.disabled;
    t.note = ($$(DR + " .pn-dock-more-sec")[1]?.querySelector(".pn-dock-more-sh .pn-fine") || {}).textContent || null;
    memo?.dispatchEvent(new MouseEvent("mouseenter")); await sleep(20); t.desc = descNow();
    memo?.click(); await sleep(250);
    t.closed = !$(DR); t.calls = window.__attach.slice();
  } catch (e) { R.errT = String(e && e.stack || e); }

  // ── K — 지식: [지식] 탭은 목록, 문서는 문서마다 [지식 문서] 탭(#5577 원준 2026-12-11 «지식을 하나 열어도 그 지식이 탭이 추가가 안되고 …
  //   맨 처음 그 지식 목록이있는게 지식 탭으로 옮겨짐»). 읽기 화면 자체(원준 10-05 «곁칸에서 마크다운 이쁘게»)는 그대로 — 그 탭 안에서 읽는다.
  try {
    const kn = {}; R.k = kn;
    const listPart = () => $('#app .pn-pane[data-zone="side"] .pn-kn:not(.pn-kdoc)');
    //  켜진 지식 문서 탭의 부품(곁칸엔 문서 탭이 여럿 설 수 있다 — 보이는 것 하나)
    const docPart = () => $$('#app .pn-pane[data-zone="side"] .pn-kdoc').find((n) => shown(n)) || null;
    const kdocKeys = () => $$('#app .pn-pane[data-zone="side"] .pn-tabwrap').map((w) => w.dataset.tab).filter((k) => /^kdoc/.test(k));
    const dockOn = () => $("#app .pn-dock-it.on")?.dataset.type || null;
    //  K0 연결된 지식이 없으면 안내 — 첫 그림부터(빈 서명이 첫 그림을 막던 옛 결함)
    fresh(); window.__kn = { required: [], produced: [] }; await mount();
    await clk(tabBtn("side", "지식")); await sleep(60);
    kn.K0 = !!listPart() && !!$(".pn-empty", listPart()) && /연결된 지식이 아직 없습니다/.test(listPart().textContent);
    fresh();
    const longTail = "가".repeat(6200) + " 끝 문장 표식";
    window.__kn = {
      required: [{ name: "kn-a", title: "as-built(#4443): 문서 A — 긴 설명이 붙은 원 제목", type: "decision" }],
      produced: [{ name: "kn-b", title: "문서 B" }, { name: "kn-err", title: "못 읽는 문서" }, { name: "kn-slow", title: "느린 문서" },
        { name: "kn-md", title: "원인·수정(#9, 2026-09-12): 이름 **굵게** · `코드` — 긴 설명 **강조**" },
        { name: "kn-h1", title: "제목 하나" }, { name: "kn-links", title: "링크 모음" }, { name: "kn-live", title: "고쳐지는 문서" },
        ...Array.from({ length: 30 }, (_, i) => ({ name: "kn-f" + i, title: "채움 문서 " + i }))],
    };
    window.__knDocs = {
      "kn-a": { name: "kn-a", title: "as-built(#4443): 문서 A — 긴 설명이 붙은 원 제목", type: "decision", summary: "문서 A 의 요약입니다.",
        categories: [{ name: "분류1" }, { name: "분류2" }, { name: "분류3" }], updated_at: new Date(Date.now() - 3 * 3600e3).toISOString(),
        body_md: "# 문서 A\n\n## 절 하나\n\n- 항목 하나\n- 항목 둘\n\n```\n[[kn-y]]\n```\n\n| 열 | 값 |\n|---|---|\n| a | 1 |\n\n이어 읽기 [[kn-b]] · [[kn-c|라벨 C]] · 코드 `[[kn-x]]` · 주소 [B 로](#/k/kn-b)\n\n" + longTail },
      "kn-b": { name: "kn-b", title: "문서 B", body_md: "B 본문입니다." },
      "kn-slow": { name: "kn-slow", title: "느린 문서", body_md: "느림\n\n:::collection type=decision\n:::" },
      "kn-h1": { name: "kn-h1", title: "제목 하나", body_md: "# 개요 설명\n\n본문" },
      "kn-links": { name: "kn-links", title: "링크 모음", body_md: "[밖](https://example.com/x) · [메일](mailto:a@b.c) · [여기](#/k/kn-links) · [B](#/k/kn-b)\n\n" + "줄\n\n".repeat(80) },
      "kn-live": { name: "kn-live", title: "고쳐지는 문서", body_md: "첫 판", updated_at: "2026-10-05T00:00:00Z" },
      "kn-md": { name: "kn-md", title: "원인·수정(#9, 2026-09-12): 이름 **굵게** · `코드` — 긴 설명 **강조**", body_md: "본문" },
    };
    window.__knDelay = { "kn-slow": 500 };
    window.__knColl = 0;
    await mount();
    const rowOf = (nm) => $$('#app .pn-pane[data-zone="side"] .pn-knrow').find((r) => r.querySelector(".n")?.textContent.trim() === nm) || null;
    const rd = () => { const p = docPart(); return { act: actTab("side"), doc: !!p, title: (p && $(".pn-knr-t", p)?.textContent) || null, back: (p && $(".pn-knr-back", p)?.textContent.trim()) || null }; };
    const backBtn = async () => { const b = docPart() && $(".pn-knr-back", docPart()); b?.click(); await sleep(40); };
    const toList = () => clk(tabBtn("side", "지식"));
    //  목록에서 연다 — 그 문서의 탭이 켜지고 본문(또는 실패 안내)이 설 때까지
    const openRow = async (nm, ready = () => !!$(".pn-knr-md", docPart())) => { await toList(); rowOf(nm)?.click(); await waitFor(() => rd().act === nm && ready()); };
    const xOf = (nm) => tabBtn("side", nm)?.parentElement?.querySelector(".pn-tab-x") || null;
    await toList(); await waitFor(() => rowOf("문서 A"));
    const list = $(".pn-knlist", listPart()); list.scrollTop = 200; kn.listTop0 = list.scrollTop;
    rowOf("문서 A").click(); await waitFor(() => !!$(".pn-knr-md", docPart()));
    const p = docPart();
    //  K1 줄을 누르면 [지식 문서] 탭이 서서 켜진다 — 목록 탭은 목록 그대로(읽기 화면으로 바뀌지 않는다) · 시트 · 덮개 없음 · 독은 [지식]
    kn.K1 = { ...rd(), kdocs: kdocKeys(), tabs: tabNames("side"), listStill: !!listPart() && !listPart().classList.contains("reading") && !!$(".pn-knlist", listPart()) && !$(".pn-knr", listPart()),
      modal: !!document.querySelector(".pn-modal, .pn-modal-back"), dock: dockOn() };
    const md = $(".pn-knr-md", p);
    kn.K2 = { full: $(".pn-knr-full", p)?.textContent || null, meta: $$(".pn-knr-meta > *", p).map((n) => n.textContent), sum: $(".pn-knr-sum", p)?.textContent || null,
      h2: !!md && $$(".md-h2", md).map((n) => n.textContent).includes("절 하나"), list: !!md && !!$(".md-list", md), pre: !!md && !!$(".md-pre", md), table: !!md && !!$(".md-table", md),
      name: $(".pn-knr-name", p)?.textContent || null, open: $(".pn-knr-open", p)?.getAttribute("href") || null, mdCls: md ? md.className : null };
    kn.K3 = !!md && !$$(".md-h1", md).some((n) => n.textContent.includes("문서 A"));
    kn.K4 = { tail: !!md && md.textContent.includes("끝 문장 표식"), cut: /여기까지만/.test(p.textContent) };
    kn.K6 = { links: md ? $$("a", md).map((a) => [a.getAttribute("href"), a.textContent]) : [],
      codeKept: !!md && $$("code", md).some((c) => c.textContent.includes("[[kn-x]]")), preKept: !!md && $$(".md-pre", md).some((c) => c.textContent.includes("[[kn-y]]")) };
    //  K5 본문의 [[kn-b]] 링크 — 주소는 그대로, 같은 탭에서 B(탭이 늘지 않는다) · [뒤로] 로 A · 첫 문서엔 [뒤로] 가 없다
    const hash0 = location.hash;
    $(".pn-knr-scroll", docPart()).scrollTop = 900; kn.K5s0 = $(".pn-knr-scroll", docPart()).scrollTop;
    md && $$("a", md).find((a) => a.getAttribute("href") === "#/k/kn-b")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await waitFor(() => rd().title === "문서 B");
    kn.K5b = { ...rd(), hashSame: location.hash === hash0, kdocs: kdocKeys().length };
    await backBtn(); await waitFor(() => rd().title === "문서 A"); kn.K5a = rd(); kn.K5s = $(".pn-knr-scroll", docPart()).scrollTop;
    //  K7 목록 탭으로 돌아가면 보던 스크롤 자리 그대로
    await toList(); kn.K7 = { act: actTab("side"), top: $(".pn-knlist", listPart()).scrollTop };
    //  K8 켜진 탭 다시 누르기 — 목록 탭은 맨 위로 · 문서 탭은 문서 처음으로
    await toList(); kn.K8list = $(".pn-knlist", listPart()).scrollTop;
    //  E11 같은 문서를 또 누르면 그 탭이 켜진다(새 탭 없음)
    await openRow("문서 A"); kn.E11 = { kdocs: kdocKeys().length, act: actTab("side") };
    $(".pn-knr-scroll", docPart()).scrollTop = 500; await clk(tabBtn("side", "문서 A")); kn.K8doc = $(".pn-knr-scroll", docPart()).scrollTop;
    //  K9 마우스 뒤로 단추 — 따라온 문서에서 한 칸 뒤로
    $$("a", $(".pn-knr-md", docPart())).find((a) => a.getAttribute("href") === "#/k/kn-b")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await waitFor(() => rd().title === "문서 B"); kn.K9pre = rd().back;
    docPart().dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 3 })); await waitFor(() => rd().title === "문서 A");
    kn.K9 = rd();
    //  K10 불러오기 실패(서버 500) — 그 문서의 탭에 안내와 위키에서 열기
    await openRow("못 읽는 문서", () => !!$(".pn-knr-err", docPart()));
    kn.K10 = { err: $(".pn-knr-err", docPart())?.textContent || null, href: $(".pn-knr-err a", docPart())?.getAttribute("href") || null, kdocs: kdocKeys().length };
    //  E5a 문서 탭을 닫으면 다른 문서 탭으로(이웃 앱이 아니라)
    xOf("못 읽는 문서")?.click(); await sleep(150); kn.E5a = { act: actTab("side"), kdocs: kdocKeys().length };
    //  K11 느린 문서 탭을 열자마자 닫으면 — 늦게 온 응답이 아무것도 그리지 않는다(본문의 모음 조회 0건) · 탭이 되살아나지 않는다
    await toList(); rowOf("느린 문서").click(); await sleep(40);
    kn.K11open = actTab("side");
    xOf("느린 문서")?.click(); await sleep(700);
    kn.K11 = { coll: window.__knColl, tabs: tabNames("side").includes("느린 문서"), kdocs: kdocKeys().length };
    //  K12 우클릭 «미리보기»
    const unCtx = window.__PN.mountCtxMenus(document.body, {});
    await toList();
    rowOf("문서 B").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 })); await sleep(80);
    const item = $$(".pn-ctx .pn-ctx-i, .pn-ctx button").find((x) => x.textContent.trim().startsWith("미리보기"));
    kn.K12item = !!item; item?.click(); await waitFor(() => rd().act === "문서 B" && !!$(".pn-knr-md", docPart())); kn.K12 = { ...rd(), kdocs: kdocKeys().length }; unCtx();
    //  K16 제목의 마크다운 강조 표식 · «이름 : 설명» — 목록 줄과 문서 머리 모두 글자로
    await toList(); const mdRow = rowOf("원인·수정: 이름 굵게 · 코드"); kn.K16row = !!mdRow;
    mdRow?.click(); await waitFor(() => !!$(".pn-knr-full", docPart()));
    const fullEl = $(".pn-knr-full", docPart());
    kn.K16 = { title: rd().title, tab: actTab("side"), full: fullEl?.textContent || null, tip: fullEl?.getAttribute("title") || null };
    fullEl?.click(); kn.K16open = !!fullEl && fullEl.classList.contains("open");
    //  K3b 제목과 다른 맨 앞 H1 은 남는다
    await openRow("제목 하나"); kn.K3b = $$(".pn-knr-md .md-h1", docPart()).map((n) => n.textContent);
    //  K18 가로채지 않는 것 — 바깥 주소 · 메일 · 위키 단추 · 보조키 · 같은 문서 링크는 맨 위로만
    await openRow("링크 모음");
    const rec = []; const onDoc = (e) => { const a = e.target.closest?.("a[href]"); if (a) { rec.push([a.getAttribute("href") + (e.ctrlKey ? " +ctrl" : ""), e.defaultPrevented]); e.preventDefault(); } };
    document.addEventListener("click", onDoc);
    const A = (h) => $$(".pn-knr-md a", docPart()).find((a) => a.getAttribute("href") === h);
    const hit = (a, ctrl = false) => a?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: ctrl }));
    kn.K18ext = { target: A("https://example.com/x")?.getAttribute("target") || null, rel: A("https://example.com/x")?.getAttribute("rel") || null };
    hit(A("https://example.com/x")); hit(A("mailto:a@b.c")); hit($(".pn-knr-open", docPart())); hit(A("#/k/kn-b"), true); await sleep(30);
    kn.K18keep = rd().title;
    $(".pn-knr-scroll", docPart()).scrollTop = 300; hit(A("#/k/kn-links")); await sleep(30);
    kn.K18self = { title: rd().title, back: rd().back, top: $(".pn-knr-scroll", docPart()).scrollTop };
    hit(A("#/k/kn-b")); await waitFor(() => rd().title === "문서 B");
    kn.K18 = rec.slice(); kn.K18follow = rd().title;
    document.removeEventListener("click", onDoc);
    //  K19 열어 둔 문서가 서버에서 고쳐지면 — 다음 확인(30초 간격 · 셸 8초 틱)에 새 판으로
    await openRow("고쳐지는 문서"); kn.K19a = $(".pn-knr-md", docPart()).textContent;
    window.__knDocs["kn-live"] = { ...window.__knDocs["kn-live"], body_md: "둘째 판", updated_at: "2026-10-05T01:00:00Z" };
    const realNow = Date.now; Date.now = () => realNow() + 31000;
    try { await waitFor(() => /둘째 판/.test($(".pn-knr-md", docPart())?.textContent || ""), 9500); } finally { Date.now = realNow; }
    kn.K19b = $(".pn-knr-md", docPart())?.textContent || null; kn.K19act = actTab("side");
    //  K15 떠 있는 독 — 독 높이(--pn-dock-b)만큼 읽기 스크롤 끝에 빈자리
    zone("side").style.setProperty("--pn-dock-b", "37px"); await sleep(20);
    kn.K15 = docPart() ? getComputedStyle($(".pn-knr-scroll", docPart()), "::after").height : null;
    zone("side").style.removeProperty("--pn-dock-b");
    //  E13 다시 열어도 문서 탭은 그대로 — 이름 · 펴 둔 문서까지. 무엇을 펼지 모르는 문서 탭(기억이 없다)은 걷힌다.
    const before = kdocKeys();
    const st = store(); st.p[7].side.push("kdoc#99"); st.last = st.p[7]; localStorage.setItem(LAYOUT, JSON.stringify(st));
    await mount();
    kn.E13 = { before, after: kdocKeys(), tabs: tabNames("side").filter((n) => /문서|모음|제목|원인/.test(n)) };
    await clk(tabBtn("side", "문서 A")); await waitFor(() => !!$(".pn-knr-md", docPart()));
    kn.E13doc = rd().title;
    //  E5 문서 탭을 차례로 다 닫으면 마지막엔 [지식](목록)으로 — 다른 앱으로 넘어가지 않는다
    for (let g = 0; g < 12 && kdocKeys().length; g++) {
      const k = actTab("side"); const w = $(`#app .pn-pane[data-zone="side"] .pn-tabwrap[data-tab="${kdocKeys().at(-1)}"]`);
      if (!/^kdoc/.test(w?.dataset.tab || "")) break;
      w.querySelector(".pn-tab").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); await sleep(60);
      w.querySelector(".pn-tab-x")?.click(); await sleep(100); kn.E5last = { was: k, act: actTab("side"), dock: dockOn(), left: kdocKeys().length };
    }
    //  E19 «기본 배치로» 로 걷힌 문서 탭은 기억도 지워진다(닫은 탭 더미를 거치지 않는 길 — 기억만 남아 쌓이지 않게)
    await openRow("문서 B");
    const memKeys = () => Object.keys(JSON.parse(localStorage.getItem("pn_kdoc_v1") || "{}")).filter((k) => k.startsWith("7:"));
    kn.E19pre = memKeys().length;
    await openAdd(); await clickFoot("기본 배치로"); await sleep(150);
    kn.E19 = { mem: memKeys().length, kdocs: kdocKeys().length, tabs: tabNames("side") };
    window.__kn = null;
  } catch (e) { R.errK = String(e && e.stack || e); }

  // ── W — 곁칸 앱의 마지막 탭을 닫아도 다른 앱으로 넘어가지 않는다(#5577 원준 2026-12-11 «기본 페이지가 있게 · 웹브라우저 로고에서 탭 없을 때 화면 하나») ──
  try {
    fresh();
    //  일부러 앱을 섞어 둔다 — 자리 규칙(옆 탭)이었으면 웹을 닫을 때 이웃(프로젝트 · 뷰어)으로 넘어간다.
    const lay = { main: ["sessions"], side: ["console", "files", "web", "tasks", "knowledge", "editor", "web#2", "editor#2"], bottom: [], act: { main: "sessions", side: "web#2", bottom: null }, sideOn: true, bottomOn: false, pin: [] };
    localStorage.setItem(LAYOUT, JSON.stringify({ last: lay, p: { 7: lay }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));
    localStorage.setItem("pn_ed_path", JSON.stringify({ p7: "readme.md", "p7#2": "notes.txt" }));
    await mount();
    const w = {}; R.w = w;
    const keys = () => $$('#app .pn-pane[data-zone="side"] .pn-tabwrap').map((x) => x.dataset.tab);
    const actKey = () => $$('#app .pn-pane[data-zone="side"] .pn-tabwrap').find((x) => x.querySelector('.pn-tab[aria-selected="true"]'))?.dataset.tab || null;
    const wrapOf = (k) => $(`#app .pn-pane[data-zone="side"] .pn-tabwrap[data-tab="${k}"]`);
    const xOf = (k) => wrapOf(k)?.querySelector(".pn-tab-x") || null;
    const tapTab = async (k) => { wrapOf(k).querySelector(".pn-tab").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); await sleep(120); };
    const dockOn = () => $("#app .pn-dock-it.on")?.dataset.type || null;
    const blank = () => { const b = $('#app .pn-pane[data-zone="side"] .pn-blank'); return b && shown(b) ? b.dataset.app : null; };
    const snap = () => ({ act: actKey(), blank: blank(), dock: dockOn(), keys: keys() });
    //  E6 기본 탭 넷엔 × 가 없다
    w.E6x = ["console", "tasks", "files", "knowledge"].map((k) => [k, !!wrapOf(k), !!xOf(k)]);
    w.start = snap();
    //  E2 웹 둘 — 켜진 web#2 를 닫으면 다른 웹(web) · 이웃 뷰어(editor#2)가 아니라
    xOf("web#2").click(); await sleep(150); w.E2 = snap();
    //  E1 마지막 웹을 닫으면 웹의 빈 화면 — 독은 [웹] 그대로 · 아래 줄에 [＋ 새 탭] · 주소칸
    xOf("web").click(); await sleep(150);
    w.E1 = { ...snap(), newBtn: !!$('#app .pn-pane[data-zone="side"] .pn-blank-new'), input: !!$('#app .pn-pane[data-zone="side"] .pn-blank .pn-blank-in'), title: $('#app .pn-blank .pn-blank-t')?.textContent || null };
    //  빈 화면은 다시 그려도(곁칸을 접었다 펴도) 그대로 — 치던 글도 남는다
    const inp = $('#app .pn-pane[data-zone="side"] .pn-blank-in');
    if (inp) { inp.value = "http://127.0.0.1:9/x"; }
    handle.toggleSide(); await sleep(80); handle.toggleSide(); await sleep(120);   // 접었다 펴서 곁칸을 통째로 다시 그린다
    w.E1keep = { ...snap(), typed: $('#app .pn-pane[data-zone="side"] .pn-blank-in')?.value || null };
    //  E8 주소칸 Enter(조합 중이 아닐 때) → 그 주소로 새 웹 탭 · 빈 화면 걷힘. 조합 중 Enter 는 열지 않는다.
    const inp2 = $('#app .pn-pane[data-zone="side"] .pn-blank-in');
    inp2?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })); await sleep(80);
    w.E8ime = snap();
    inp2?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await sleep(200);
    const urls = JSON.parse(localStorage.getItem("pn_web_url") || "{}");
    w.E8 = { ...snap(), url: Object.values(urls).find((u) => /127\.0\.0\.1:9\/x/.test(String(u))) || null };
    //  E9 빈 화면에서 독의 다른 앱을 누르면 그 앱으로 — 빈 화면은 걷힌다
    xOf(actKey())?.click(); await sleep(150); w.E9pre = snap();
    $('#app .pn-dock-it[data-type="files"]')?.click(); await sleep(150); w.E9 = snap();
    //  E3 · E4 뷰어 — 켜진 뷰어를 닫으면 다른 뷰어, 마지막 뷰어를 닫으면 자료(이웃 앱이 아니라)
    await tapTab("editor#2"); xOf("editor#2")?.click(); await sleep(150); w.E3 = snap();
    xOf("editor")?.click(); await sleep(150); w.E4 = snap();
    //  E6b 독 메뉴의 «닫기» — 기본 탭만 떠 있으면 그 줄이 없다 · 둘째 자료가 있으면 그것만 닫는다(첫 자료는 그대로)
    const unCtx = window.__PN.mountCtxMenus(document.body, {});
    const dockMenu = async (type) => { $('#app .pn-dock-it[data-type="' + type + '"]').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 80 })); await sleep(80); return $$(".pn-ctx .pn-ctx-i, .pn-ctx button").filter((x) => x.textContent.trim()); };
    w.E6menu1 = (await dockMenu("files")).map((x) => x.textContent.trim()); popClose();
    await openAdd(); await clickRow("자료"); await sleep(150);
    const close2 = (await dockMenu("files")).find((x) => /^닫기|^모두 닫기/.test(x.textContent.trim()));
    w.E6menu2 = close2 ? close2.textContent.trim() : null; close2?.click(); await sleep(150);
    w.E6after = { keys: keys(), act: actKey() };
    unCtx();
    //  E6c 웹 탭 우클릭 «다른 탭 닫기» — 그 줄(웹)의 다른 탭만 · 뷰어 · 기본 탭은 그대로
    localStorage.setItem("pn_ed_path", JSON.stringify({ p7: "readme.md" })); localStorage.removeItem("pn_ed_tabs");   // 앞에서 뷰어를 다 닫은 기억(#5990)이 새 뷰어를 걷지 않게
    const lay2 = { main: ["sessions"], side: ["console", "files", "tasks", "knowledge", "web", "editor", "web#2"], bottom: [], act: { main: "sessions", side: "web", bottom: null }, sideOn: true, bottomOn: false, pin: [] };
    const st2 = store(); st2.p[7] = lay2; st2.last = lay2; localStorage.setItem(LAYOUT, JSON.stringify(st2));
    await mount();
    w.E6cPre = keys();
    wrapOf("web").querySelector(".pn-tab").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 })); await sleep(80);
    const others = $$(".pn-ctx .pn-ctx-i, .pn-ctx button").find((x) => x.textContent.trim().startsWith("다른 탭 닫기"));
    w.E6cLabel = others ? others.textContent.trim() : null; others?.click(); await sleep(150);
    w.E6c = { keys: keys(), act: actKey() };
    //  E14 좁은 폭(서랍) — 탭 줄이 앱을 가리지 않으니 종전대로: 마지막 웹을 닫으면 다른 탭이 켜진다(빈 화면 없음)
    const realMM = window.matchMedia.bind(window);
    window.matchMedia = (q) => (/max-width/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } } : realMM(q));
    try {
      const lay3 = { main: ["sessions"], side: ["console", "files", "tasks", "knowledge", "web"], bottom: [], act: { main: "sessions", side: "web", bottom: null }, sideOn: true, bottomOn: false, pin: [] };
      const st3 = store(); st3.p[7] = lay3; st3.last = lay3; localStorage.setItem(LAYOUT, JSON.stringify(st3));
      await mount();
      w.E14pre = actKey();
      xOf("web")?.click(); await sleep(150);
      w.E14 = { act: actKey(), blank: blank(), keys: keys(), saved: store().p[7].act.side };
    } finally { window.matchMedia = realMM; }
    //  E18 다른 세션으로 갈아 끼우면 빈 화면은 걷힌다(셸은 그대로 살고 세션만 바뀐다 — 앞 세션의 빈 화면이 남지 않게)
    const lay4 = { main: ["sessions"], side: ["console", "files", "tasks", "knowledge", "web"], bottom: [], act: { main: "sessions", side: "web", bottom: null }, sideOn: true, bottomOn: false, pin: [] };
    const st4 = store(); st4.p[7] = lay4; st4.last = lay4; localStorage.setItem(LAYOUT, JSON.stringify(st4)); localStorage.removeItem("pn_act_by_sess");
    await mount(7, "s1");
    w.E18pre = actKey();
    xOf("web")?.click(); await sleep(150); w.E18blank = blank();
    handle.newSession(); await sleep(250);
    w.E18 = { act: actKey(), blank: blank() };
  } catch (e) { R.errW = String(e && e.stack || e); }

  // ── TW — 독 아래 탭 줄의 폭(#5577 원준 2026-12-11 «그 탭에 제목이 항상 너무 다나와서 탭이 여러개있을 때 보기 개불편» → «너 생각대로») ──
  //  크롬처럼 나눠 줄인다 — 상한 176/216 · 바닥 112 · 그다음 켜진 탭만 아이콘, 다른 탭은 이름만(84). 값은 pane-tabs SW · FN 이 보고, 여기는
  //  실제 CSS · 셸 fit 이 그 값을 화면에 입히는지(접힘 클래스 · 아이콘 숨김 · 이름 줄임 · 툴팁)를 잰다.
  try {
    const tw = {}; R.tw = tw;
    const LONG = ["세션복제_띄울컴퓨터_지금라이브.png", "세션복제_띄울컴퓨터_고친판.png", "붙여넣은 그림 20261206-151117.png", "붙여넣은 그림 20261202-174151.png",
      "세션_생성경로_노드선택_조사.md", "장표_그리는방식_비교.png", "AGENTS.md", "온보딩영상_밝은판_v3.mp4"];
    const setup = async (n, sideW, actIdx) => {
      fresh();
      for (const f of LONG) FS.set(f, { type: "file", size: 5, mtime: 1000 });
      const eds = LONG.slice(0, n).map((_, i) => (i ? "editor#" + (i + 1) : "editor"));
      const paths = {}; LONG.slice(0, n).forEach((f, i) => { paths["p7" + (i ? "#" + (i + 1) : "")] = f; });
      const lay = { main: ["sessions"], side: ["console", "files", "tasks", "knowledge", ...eds], bottom: [], act: { main: "sessions", side: eds[actIdx], bottom: null }, sideOn: true, bottomOn: false, pin: [] };
      localStorage.setItem(LAYOUT, JSON.stringify({ last: lay, p: { 7: lay }, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1 } }));
      localStorage.setItem("pn_ed_path", JSON.stringify(paths));
      localStorage.setItem(VIEW, JSON.stringify({ p7: { sideW } }));
      await mount();
      await sleep(250);
    };
    //  toEnd — 줄을 끝까지 민 뒤에 잰다(켜진 탭이 맨 끝이다). 이 장치엔 ResizeObserver 가 없어(가짜) 줄 오른쪽 단추가 늦게 서며 줄이 좁아진 뒤의
    //   «켜진 탭을 보이는 자리로»(revealSubOn — 실제 브라우저에선 RO 가 다시 부른다)가 안 돈다. 끝까지 밀어 그 자리를 대신 만든다.
    const row = (toEnd = false) => {
      const p = zone("side"); const ts = $(".pn-tabs", p);
      if (toEnd) ts.scrollLeft = ts.scrollWidth;
      const b = ts.getBoundingClientRect();
      const tabs = $$(".pn-tabwrap:not(.pn-sub-off)", p).map((w) => {
        const r = w.getBoundingClientRect(); const t = $(".pn-tab-t", w); const lead = $(".pn-tab-lead", w);
        return { k: w.dataset.tab, w: Math.round(r.width), h: Math.round(r.height), on: w.classList.contains("on"), inRow: r.left >= b.left - 0.5 && r.right <= b.right + 0.5,
          text: t && shown(t) ? t.textContent : null, over: t && shown(t) ? t.scrollWidth > t.clientWidth + 1 : null, lead: shown(lead), tip: $(".pn-tab", w).title };
      });
      return { side: Math.round(p.getBoundingClientRect().width), sub: p.classList.contains("dock-sub"), compact: $(".pn-tabbar", p).classList.contains("compact"), iconOnly: $(".pn-tabbar", p).classList.contains("icon-tabs"), hoverNone: matchMedia('(hover: none)').matches, activeCloseOpacity: $(".pn-tabwrap.on .pn-tab-x", p) ? getComputedStyle($(".pn-tabwrap.on .pn-tab-x", p)).opacity : null,
        rowW: ts.clientWidth, slides: ts.scrollWidth > ts.clientWidth + 1, more: shown($(".pn-tab-more", p)), tabs };
    };
    await setup(2, 720, 0); refitTabs(); await sleep(30); tw.R1 = row();   // #6629 다른 탭이 남는 자리를 쓴다 — 줄 오른쪽 단추가 선 뒤 다시 잰다(실제 브라우저는 ResizeObserver)
    await setup(8, 720, 7); refitTabs(); await sleep(30); tw.R2 = row();   // #6629 줄 오른쪽 단추가 선 뒤 다시 잰다(실제 브라우저는 ResizeObserver)
    $('#app .pn-body').style.setProperty('--pn-side-w', '1400px'); refitTabs(); tw.Rwide = row();   // #6629 다른 탭 112(아이콘 · 이름) — 여덟 탭이 이름째 들어가는 폭
    $('#app .pn-body').style.setProperty('--pn-side-w', '340px'); refitTabs();
    const closeDense = $('#app .pn-tabwrap[data-tab="editor#8"] .pn-tab-x');
    closeDense?.dispatchEvent(new MouseEvent('click', {bubbles:true,detail:1})); await sleep(60); tw.Rclosed = row();
    await clk(tabBtn('side', '지식')); tw.RappChanged = row();
    await setup(7, 340, 6); refitTabs(); await sleep(30); tw.R3 = row(true);
    //  #6629 TW3b 탭 넷(자료 + 파일 셋) · 곁칸 380 — 넘치면 줄이 옆으로 밀리되 모두 이름이 있고 켜진 탭은 통째로 보인다
    await setup(3, 380, 0); refitTabs(); await sleep(30); tw.R3b = row();   // #6629 줄 오른쪽 단추가 선 뒤 다시 잰다(실제 브라우저는 ResizeObserver 가 부른다)
    //  #6629 TW6 «누르니까 파비콘같은거만 나오고 … 삐걱거려» — 파일 탭 ↔ 자료 탭을 오가도 다른 탭이 접히고 펴지기를 오가지 않는다
    tw.R6 = [];
    for (const px of [320, 340, 360, 380, 400, 420, 600]) {
      await setup(2, px, 0); refitTabs(); await sleep(30); const onFile = row();
      $('#app .pn-tabwrap[data-tab="files"] .pn-tab').click(); await sleep(60); refitTabs(); await sleep(30); const onFiles = row();
      tw.R6.push([px, onFile, onFiles].map((r) => (typeof r === 'number' ? r : { on: r.tabs.find((t) => t.on), icon: r.iconOnly, tabs: r.tabs, rowW: r.rowW })));
    }
    //  #6629 TW7 옛 줄 폭을 쥔 밑줄 층(--mk-w)이 남아 있어도 다 들어간 줄을 «넘쳤다» 로 세지 않는다
    await setup(2, 600, 0); refitTabs(); await sleep(30);
    { const ts = $('#app .pn-pane.dock-sub .pn-tabs'); ts.classList.add('mk-on'); ts.style.setProperty('--mk-w', (ts.clientWidth + 80) + 'px'); tw.R7pre = ts.scrollWidth > ts.clientWidth + 1; refitTabs(); tw.R7 = ts.closest('.pn-tabbar').classList.contains('has-more'); }
  } catch (e) { R.errTW = String(e && e.stack || e); }

  // ── RK — #6165 보고 있는 세션이 **같은 화면 그대로** 새 id 가 된다(되살리기가 새 박스를 만들었고 세션 화면이 그 자리에서 이어 간다) ──
  //  사양(행마다 단언): RK0 (배선) 세션 화면이 한 번 붙었다 · 곁칸 폭이 그 세션이 기억한 값이다
  //   RK1 보고 있지 않은 세션의 이름을 바꾸라 하면 아무 일도 없다(false) · RK2 보는 세션이면 true — 세션 화면을 다시 붙이지 않는다(같은 DOM · destroy 0)
  //   RK3 주소 · 탭을 맞추라는 알림(onSessionPicked)이 새 id 로 한 번 · RK4 곁칸 폭이 안 튄다(옛 id 의 기억을 새 id 로 옮겼다 · 켠 탭도)
  //   RK5 다음 주기 갱신(8초 틱) 뒤에도 다시 붙이지 않는다 · RK6 (경계) 옛 id 에 기억이 없으면 새 id 에도 만들지 않는다 · 새 id 에 이미 기억이 있으면 덮지 않는다
  try {
    const rk = R.rk = {};
    const run = async (viewSeed) => {
      fresh();
      if (viewSeed) localStorage.setItem(VIEW, JSON.stringify(viewSeed));
      localStorage.setItem("pn_act_by_sess", JSON.stringify({ "box-a": { side: "files" } }));
      if (handle) { try { handle.destroy(); } catch (_) { /* 이미 */ } handle = null; }
      document.getElementById("app")?.remove();
      const host = document.createElement("div");
      host.id = "app"; host.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;display:flex;flex-direction:column;background:var(--bg)";
      document.body.append(host);
      const PN = (new Function(SRC + "\n;return PN;"))();
      const sess = [{ id: "box-a", label: "세션 A", projectId: 7, node: null, live: true, alive: false, owned: true, stateKey: "restorable", stateLabel: "중단됨", lastSeen: Date.now(), raw: {} }];
      const o = { mounts: [], destroys: [], picked: [] };
      handle = PN.mountPanes(host, { id: 7, detail: { project: { id: 7, name: "P" } }, data: () => ({ projects: [{ id: 7, name: "P" }], sessions: sess, loadedAt: Date.now() }),
        sessionId: "box-a", onOpenDrawer: () => {}, onCloseDrawer: () => {},
        onSessionPicked: (sid) => { o.picked.push(sid); },
        mountSession: (h, sid) => { const n = document.createElement("div"); n.className = "fake-sess"; n.dataset.sid = sid; h.append(n); o.mounts.push(sid); return { destroy() { o.destroys.push(sid); } }; } });
      await sleep(350);
      const sideW = () => $("#app .pn-body").style.getPropertyValue("--pn-side-w");
      const node0 = $("#app .fake-sess");
      o.before = { mounts: o.mounts.slice(), sideW: sideW(), hasNode: !!node0 };
      o.has = typeof handle.rekeySession === "function";
      o.r1 = o.has ? handle.rekeySession("box-zzz", "box-b") : null;
      o.afterMiss = { mounts: o.mounts.slice(), picked: o.picked.slice(), views: views() };
      sess[0] = { ...sess[0], id: "box-b", alive: true, stateKey: "idle", stateLabel: "대기" };   // 셸이 목록의 옛 행을 새 행으로 바꾼 뒤 부른다(main.ts rekeyedInTab)
      o.r2 = o.has ? handle.rekeySession("box-a", "box-b") : null;
      await sleep(200);
      o.after = { mounts: o.mounts.slice(), destroys: o.destroys.slice(), picked: o.picked.slice(), sideW: sideW(), sameNode: $("#app .fake-sess") === node0 && !!node0 && node0.isConnected,
        views: views(), acts: JSON.parse(localStorage.getItem("pn_act_by_sess") || "{}") };
      await sleep(8600);                                               // 다음 주기 갱신(8초 틱)
      o.afterTick = { mounts: o.mounts.slice(), destroys: o.destroys.slice(), sameNode: $("#app .fake-sess") === node0 && !!node0 && node0.isConnected, sideW: sideW() };
      return o;
    };
    rk.mem = await run({ "box-a": { sideW: 512 } });
    rk.none = await run(null);
    rk.both = await run({ "box-a": { sideW: 512 }, "box-b": { sideW: 444 } });
  } catch (e) { R.errRK = String(e && e.stack || e); }

  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="pfsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, copy: CSS, prefix: "pane-shell-", virtualTimeBudget: 120000, args: ["--window-size=1800,900"] });   // #6629 TW5 — 곁칸 1400 이 상한(격자 − 366)에 안 깎이게
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const J = (v) => JSON.stringify(v);
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — 실제 ${J(got)}`); } };
const down = (b) => !!b && !b.pane && b.split === false && !b.col;       // 칸 · 경계선 · 가운데 열 모두 «없음»
const up = (b) => !!b && b.pane && b.split === true && b.col;
for (const k of ["errA", "errB", "errZ", "errM", "errR", "errH", "errI", "errD", "errT", "errK", "errW", "errTW", "fatal"]) if (R[k]) { fail++; console.error(`FAIL  장면이 던졌다(${k}) — ${R[k].split("\n")[0]}`); }
const kn = R.k || {};
const a = R.a || {}, b = R.b || {}, m = R.m || {}, r = R.r || {}, h = R.h || {}, i = R.i || {}, d = R.d || {}, t = R.t || {};

check(J(a.store0) === J({ bottom: [], act: null, seeded: { tasks: 1, bottom: 1, apps: 1, console: 1, addedApps: 1 }, last: null }) && down(a.b0) && J(a.side0) === J(["콘솔", "자료", "프로젝트", "지식"]), "A1 처음 쓰는 브라우저: 아래 칸은 비고 숨었다 · 기본 곁칸은 콘솔이 앞 · «앱» 이 없다 · 한 번 걷기 표식(더해 둔 앱 이관 포함) · 마지막 배치(last)는 적지 않는다", { store: a.store0, b: a.b0, side: a.side0 });
check(J(a.foot0) === J(["기본 배치로"]), "A2 [＋] 발치엔 «기본 배치로» 만 — «아래 칸 열기» 가 없다", a.foot0);
check(Array.isArray(a.menu) && a.menu.length > 0 && !a.menu.some((x) => /아래 칸으로/.test(x)), "A3 탭 우클릭에 «아래 칸으로 보내기» 가 없다", a.menu);
check(!!a.legacy && up(a.legacy.b) && a.legacy.add === false && J(a.legacy.tabs) === J(["타임라인", "웹"]), "A4 옛 배치의 아래 칸 탭은 그대로 보이되 그 탭 줄엔 [＋] 가 없다", a.legacy);
check(/사이드바로 보내기$/.test(a.sendLabel || "") && !!a.afterSend && a.afterSend.side.includes("웹") && J(a.afterSend.bottom) === J(["타임라인"]) && up(a.afterSend.b), "A5 아래 칸의 옛 탭은 우클릭으로 곁칸에 보낼 수 있다", { label: a.sendLabel, after: a.afterSend });
check(down(a.lastClosed), "A6 아래 칸의 마지막 탭을 닫으면 빈 칸이 남지 않는다", a.lastClosed);
check(!!a.reset && down(a.reset.b) && J(a.reset.bottom) === "[]" && J(a.reset.side) === J(["콘솔", "자료", "프로젝트", "지식"]), "A7 «기본 배치로» — 아래 칸이 비고 숨는다 · 곁칸 = 콘솔 · 자료 · 프로젝트 · 지식", a.reset);
check(down(a.remembered), "A8 다른 세션의 «열림» 기억 + 빈 내용 → 아무것도 안 올라온다", a.remembered);
const B0 = ["timeline", "web", "editor"];
check(!!b.start && J(b.start.bottom) === J(B0) && up(b.start.up) && J(b.start.side) === J(["console", "tasks", "files", "knowledge"]), "B0 (배선) 옛 배치 — 아래 칸에 타임라인 · 웹 · 뷰어가 보인다 · 기본 탭(콘솔 · 프로젝트 — #5577 E7 옛 배치에 없던 것)이 앞에 선다", b.start);
check(b.moreItem === true && !!b.B1 && J(b.B1.bottom) === J(B0) && J(b.B1.side) === J(["console", "tasks", "files", "knowledge", "web#2"]) && b.B1.actSide === "web#2", "B1 아래 칸 «새 웹 탭» — 새 웹 탭은 곁칸에 서고 켜진다 · 아래 칸 그대로", { item: b.moreItem, B1: b.B1 });
check(!!b.B3 && J(b.B3.bottom) === J(B0) && b.B3.side.length === 6 && /^editor#\d+$/.test(b.B3.side[5]) && b.B3.actSide === b.B3.side[5], "B3 열린 아래 칸에 뷰어가 있어도 다른 파일의 새 뷰어는 곁칸에 선다", b.B3);
check(!!b.B3b && J(b.B3b.bottom) === J(B0) && J(b.B3b.side) === J(b.B3 && b.B3.side) && b.B3b.actBottom === "editor", "B3b 같은 파일을 다시 열면 아래 칸의 그 뷰어를 켠다 — 새 탭 없음 · 옮기지 않음", b.B3b);
check(b.litToBottom === false && !!b.B2 && J(b.B2.bottom) === J(B0) && b.B2.side.includes("knowledge"), "B2 곁칸 탭을 끌어 아래 칸 줄에 놓아도 아무 일 없다 — 놓기 표시도 안 뜬다", { lit: b.litToBottom, B2: b.B2 });
check(b.litToSide === true && !!b.B2w && J(b.B2w.bottom) === J(["timeline", "editor"]) && b.B2w.side.includes("web"), "B2w (배선) 아래 칸의 옛 탭은 끌어서 곁칸으로 옮길 수 있다 — 끌기 장치가 실제로 돈다", { lit: b.litToSide, B2w: b.B2w });
check(!!b.B4closed && J(b.B4closed.bottom) === J(["editor"]) && b.reopen1 === true && !!b.B4 && J(b.B4.bottom) === J(["editor"]) && b.B4.side.at(-1) === "timeline" && b.B4.actSide === "timeline",
  "B4 아래 칸에서 닫은 탭을 다시 열면 곁칸 맨 끝으로 돌아온다 · 아래 칸 다른 탭 그대로", { closed: b.B4closed, B4: b.B4 });
check(b.lastKey === "editor" && !!b.B4bClosed && down(b.B4bClosed.up) && b.reopen2 === true && !!b.B4b && J(b.B4b.bottom) === "[]" && down(b.B4b.up) && b.B4b.side.at(-1) === "editor" && b.B4b.actSide === "editor",
  "B4b 마지막 탭(경계)을 닫고 다시 열어도 아래 칸은 다시 서지 않는다 — 곁칸 맨 끝으로", { closed: b.B4bClosed, B4b: b.B4b });
check(!!b.B3c0 && J(b.B3c0.side) === J(["console", "tasks", "knowledge", "files"]) && down(b.B3c0.up) && !!b.B3c && J(b.B3c.bottom) === J(["timeline"]) && down(b.B3c.up) && J(b.B3c.side) === J(["console", "tasks", "knowledge", "files", "editor"]) && b.B3c.actSide === "editor",
  "B3c 닫힌 아래 칸에 그 파일의 뷰어가 있으면 펼치지 않고 그 뷰어만 곁칸으로 데려와 켠다(남은 타임라인은 닫힌 칸에 그대로)", { before: b.B3c0, after: b.B3c });
check(!!b.B50 && J(b.B50.side) === J(["console", "tasks", "knowledge", "files", "editor#2"]) && b.reopen5 === true && !!b.B5 && down(b.B5.up) && J(b.B5.bottom) === J(["timeline"]) && b.B5.side.includes("editor") && b.B5.actSide === "editor" && !b.B5.side.includes("editor#2"),
  "B5 다시 열 탭과 같은 파일의 뷰어가 닫힌 아래 칸에 있으면 — 펼치지 않고 그 뷰어를 곁칸으로 데려와 켠다", { before: b.B50, after: b.B5 });
check(!!b.B6 && down(b.B6.up) && J(b.B6.bottom) === "[]" && J(b.B6.side) === J(["console", "files", "tasks", "knowledge"]) && !!b.B6store && J(b.B6store.p9) === J({ side: ["console", "files", "tasks", "knowledge"], bottom: [] }) && J(b.B6store.p7) === J(["timeline", "web"]),
  "B6 저장한 적 없는 프로젝트는 물려받지 않는다(#6256 후속) — 마지막 배치의 옛 아래 칸 · 웹 없이 기본 배치(콘솔 · 자료 · 프로젝트 · 지식) · 원래 프로젝트(p7)는 그대로", { ui: b.B6, store: b.B6store });
const zz = R.z || {};
check(!!zz.D1 && J(zz.D1.side) === J(["console", "files", "tasks", "knowledge"]) && J(zz.D1.p) === J(["console", "files", "tasks", "knowledge"]) && zz.D1.act === "console" && zz.D1.apps === null && zz.D1.mark === 1,
  "★Z1 실측(#6252 → #6256) — 마지막 배치에 다른 세션의 웹 탭 셋이 있어도 새 프로젝트엔 웹 탭이 없다(켜진 탭은 콘솔) · 옮길 앱이 없으면 기본 앱을 쓰지 않는다 · 표식", zz.D1);
check(!!zz.D2 && J(zz.D2.side) === J(["console", "timeline", "archive", "files", "tasks", "knowledge"]) && J(zz.D2.apps) === J(["timeline", "archive"]) && zz.D2.x.timeline === false && zz.D2.x.archive === false,
  "Z2 곁칸에 더해 둔 앱(타임라인 · 지난 세션)은 기본 앱으로 — 새 프로젝트에 늘 열려 있고 × 가 없다 · 아래 칸(미리보기) · 웹은 안 옮긴다", zz.D2);
check(!!zz.D3 && J(zz.D3.apps) === J(["timeline", "archive"]) && J(zz.D3.side) === J(["console", "timeline", "archive", "files", "tasks", "knowledge"]),
  "Z3 이관은 기기마다 한 번 — 표식 뒤 마지막 배치가 바뀌어도 다시 옮기지 않는다", zz.D3);
check(!!zz.D4 && J([...zz.D4.was.side].sort()) === J(["console", "files", "knowledge", "tasks", "timeline"]) && !!zz.D4.was.act && zz.D4.was.dock.length > 0 && J(zz.D4.now) === J(zz.D4.was) && J(zz.D4.saved) === J(zz.D4.was.side),
  "★Z4 없앤 앱(프로젝트 대화)이 기본 앱 · 저장된 배치 · 켜 둔 탭에 남아 있어도 그 탭만 없다 — 나머지는 그대로 서고 다시 저장된 배치에도 없다", zz.D4);
check(!!zz.D5 && J(zz.D5.apps) === J(["timeline"]) && !zz.D5.side.includes("liv") && zz.D5.side.includes("timeline"), "Z5 옛 마지막 배치에서 기본 앱을 옮길 때도 없앤 앱은 옮기지 않는다", zz.D5);
check(b.N1narrow === true && !!b.N1 && J(b.N1.bottom) === J(["timeline", "editor"]) && b.N1.side.length === 5 && /^editor#\d+$/.test(b.N1.side[4]),
  "N1 좁은 폭 — 저장된 아래 칸은 그대로, 새 뷰어는 곁칸 배치에 적힌다", { narrow: b.N1narrow, N1: b.N1 });
check(!!m.store && J(m.store.last) === "[]" && J(m.store.p7) === "[]" && J(m.store.p8) === J(["timeline"]) && m.store.seeded?.bottom === 1 && J(m.store.side) === J(["console", "tasks", "files", "knowledge"]) && m.store.seeded?.apps === 1 && m.store.seeded?.console === 1, "M1 옛 기본을 걷는다 — 열린 프로젝트(p8)는 그대로 · «앱» 탭도 한 번 걷는다 · 콘솔은 한 번 앞에 선다(#4876) · 빠진 기본 탭(프로젝트)은 콘솔 뒤에(#5577)", m.store);
check(down(m.b), "M2 이 세션이 «열림» 을 기억해도 걷은 뒤엔 아무것도 안 올라온다", m.b);
check(m.same === true && J(m.afterMarker) === J(["timeline"]) && !!m.p8 && up(m.p8.b) && J(m.p8.tabs) === J(["타임라인"]), "M3 한 번 걷으면 저장소를 다시 쓰지 않는다 · 표식 뒤 둔 타임라인 · 열린 p8 은 그대로", { same: m.same, afterMarker: m.afterMarker, p8: m.p8 });
check(r.in === "⌂/docs" && r.R1 === "" && r.R1back === "⌂/docs", "R1 켜진 자료 탭을 다시 누르면 맨 위 폴더 · «뒤로» 로 하위 폴더에 돌아간다", { in: r.in, R1: r.R1, back: r.R1back });
check(r.scrolled > 0 && !!r.R2 && r.R2.top === 0 && r.R2.crumb === "", "R2 이미 맨 위면 목록만 맨 위로(폴더 그대로)", { scrolled: r.scrolled, R2: r.R2 });
check(!!r.R3 && r.R3.act === "자료" && r.R3.crumb === "⌂/docs", "R3 다른 탭에서 자료 탭으로 돌아오면 보던 폴더 그대로", r.R3);
check(r.in4 === "⌂/docs" && r.R4 === "⌂/docs", "R4 끌고 놓은 뒤의 click 은 «다시 누르기» 가 아니다", { in: r.in4, R4: r.R4 });
check(!!r.E17top && r.E17top.kids === 0 && r.E17top.word === false && r.E17top.door === true && !!r.E17sub && r.E17sub.text === "" && /자료/.test(r.E17sub.aria || "") && r.E17sub.icon === true,
  "E17 곁칸 자료 탭엔 «자료» 글자가 없다 — 맨 위면 경로 칸이 비고(자료 앱 문은 그대로), 하위 폴더면 맨 위 칸이 아이콘만(이름은 aria-label)", { top: r.E17top, sub: r.E17sub });
check(r.R7 === "프로젝트", "R7 «처음으로» 가 없는 탭은 다시 눌러도 켜진 채 그대로", r.R7);
check(h.H1 === "", "H1 머리줄 [자료] — 보이고 켜져 있으면 맨 위 폴더", h.H1);
check(h.collapsed === true && !!h.H2a && h.H2a.side && h.H2a.crumb === "⌂/docs" && !!h.H2b && h.H2b.act === "자료" && h.H2b.crumb === "⌂/docs", "H2 곁칸이 접혀 있거나 다른 탭이 켜져 있으면 보이게만(폴더 그대로)", { a: h.H2a, b: h.H2b });
check(i.count === 2 && i.first === "" && i.second === "⌂/docs", "I1 자료가 둘이면 누른 탭의 자료만 맨 위로", i);
//  (#4970) «리브» 는 워크스페이스 담당자(리브 세션의 곁칸 livdesk, [+] 로 못 넣는다)만 가리킨다. 옛 «프로젝트 대화» 칸은 없앴다(#6830).
//  #6229 열린 단일 앱도 서랍에서 찾고 그 탭으로 이동한다. 곁칸은 콘솔이 앞이다.
//  자료는 둘 이상 띄울 수 있어 «하나 더» 로 남는다.
const WANT = ["콘솔", "자료", "세션 파일", "지식", "프로젝트", "타임라인", "지난 세션", "웹", "미리보기"];
check(J(d.sideTabs) === J(["콘솔", "자료", "프로젝트", "지식"]) && !!d.open && d.open.has && d.open.focus && d.open.top >= 0 && d.open.top <= 12 && d.open.inPane, "AD1 [＋] = 앱 서랍 — [＋] 바로 아래 · 곁칸 안 · 열리면 검색칸에 초점 · (E6) 기본 탭 넷엔 × 가 없어 그대로 남는다", { tabs: d.sideTabs, open: d.open });
const s1 = (d.secs || [])[0] || { tiles: [] }, s2 = (d.secs || [])[1] || { tiles: [] };
check(J((d.secs || []).map((x) => x.t)) === J(["사이드바 앱", "이 세션에 붙이기"]) && J(s1.tiles.map((x) => x.n)) === J(WANT) && s1.tiles.every((x) => x.gi && !x.off)
  && s1.tiles.filter((x) => x.plus).map((x) => x.n).join() === "자료" && s1.tiles[0].sel && s1.tiles.filter((x) => x.sel).length === 1 && /^콘솔/.test(d.desc0 || ""),
  "AD2 묶음 둘 — «사이드바 앱» 열(열린 단일 앱도 검색된다 · 독과 같은 타일 · 이미 열린 자료엔 ＋ · 첫 타일이 Enter 의 과녁 · 설명 한 줄)", { secs: d.secs && d.secs.map((x) => [x.t, x.tiles.map((y) => y.n + (y.plus ? "+" : "") + (y.sel ? "*" : "") + (y.off ? "~" : ""))]), desc: d.desc0 });
check(J(s2.tiles.map((x) => x.n)) === J(["메모", "보고서 점검표"]) && s2.tiles.every((x) => x.off && !x.sel) && s2.note === "세션을 열면 추가할 수 있습니다",
  "AD2b «이 세션에 붙이기» — 화면 · 데이터가 있는 설치 앱만(시스템 · ai-session · 도구만 · 꺼짐 제외) · 세션이 없으면 흐리고 고를 수 없다", s2);
check(d.noNewTab === true, "AD3 «새 탭으로 여는 앱» 도, «앱» 칸도 없다 — 여기서 여는 것은 모두 사이드바에 선다");
check(!!d.typed && J(d.typed.tiles) === J(["타임라인*"]) && /^타임라인/.test(d.typed.desc || "") && !!d.entered && d.entered.closed && d.entered.tabs.includes("타임라인") && d.entered.act === "타임라인",
  "AD4 치면 거르고 Enter 로 연다 — 그 칸에 탭 · 서랍 닫힘", { typed: d.typed, entered: d.entered });
check(d.imeKept === true, "AD5 한글 조합 중의 Enter 는 열지 않는다(글자 확정)");
check(!!d.none && d.none.tiles === 0 && d.none.desc === "「zzz」에 맞는 앱이 없습니다.", "AD6 없는 이름 — 타일 없이 안내 한 줄", d.none);
check(!!d.arrows && d.arrows.first === "콘솔" && d.arrows.now === "자료" && /^자료/.test(d.arrows.desc || "") && d.backToInput === true, "AD7 ↓ 로 타일에 들어가 → 로 옮기면 설명이 따라간다 · 첫 줄에서 ↑ 면 검색칸", { arrows: d.arrows, back: d.backToInput });
check(/^웹/.test(d.hover || "") && !!d.more && d.more.closed && d.more.tabs.includes("자료 2"), "AD8 올리면 그 앱의 설명 · 이미 열린 자료를 누르면 «자료 2» 가 선다", { hover: d.hover, more: d.more });
check(R.newTabs?.filesButton && R.newTabs.files, "NT1 자료 줄의 새 탭은 앱 선택 없이 자료 탭 추가", R.newTabs);
check(R.newTabs?.knButton && R.newTabs.knowledge, "NT2 지식 줄의 새 탭은 앱 선택 없이 지식 탭 추가", R.newTabs);
check(R.newTabs?.webButton && R.newTabs.web, "NT3 웹 줄의 새 탭은 앱 선택 없이 웹 탭 추가", R.newTabs);
check(R.newTabs?.appButton, "NT4 앱 추가 입구도 별도 유지", R.newTabsError);
check(d.esc === true, "AD9 Esc 로 닫힌다");
check(R.listBackPresent && R.listBack, "AD11 파일에서 자료 목록으로 돌아갈 때 폴더와 열린 파일을 유지한다", {present:R.listBackPresent,back:R.listBack,error:R.listBackError});
check(d.existingFound && d.existingOpened, "AD10 열린 단일 앱을 검색해 누르면 중복 생성 없이 그 앱으로 이동한다", {found:d.existingFound,opened:d.existingOpened});
check(t.enabled === true && t.note === "AI도 함께 씁니다. 누르면 사이드바에 추가됩니다" && /^메모/.test(t.desc || "") && t.closed === true && J(t.calls) === J([{ sid: "s1", body: { app_id: "memo" } }]),
  "T1 세션이 있으면 «이 세션에 붙이기» 를 고른다 — 누르면 그 세션에 붙이기 요청이 나가고 서랍이 닫힌다", t);
check(kn.K0 === true, "K0 연결된 지식이 없으면 첫 그림부터 안내가 선다", kn.K0);
check(!!kn.K1 && kn.K1.act === "문서 A" && kn.K1.doc && kn.K1.title === "문서 A" && kn.K1.kdocs.length === 1 && kn.K1.tabs.includes("지식") && kn.K1.listStill && !kn.K1.modal && kn.K1.dock === "knowledge",
  "K1 (E10) 지식 줄을 누르면 그 문서의 탭이 서서 켜진다 — [지식] 탭은 목록 그대로 · 시트 · 덮개 없음 · 독은 [지식]", kn.K1);
check(!!kn.K2 && kn.K2.full === "as-built(#4443): 문서 A — 긴 설명이 붙은 원 제목" && J(kn.K2.meta.slice(0, 4)) === J(["필요", "decision", "분류1", "분류2"]) && kn.K2.meta.length === 5 && /갱신$/.test(kn.K2.meta[4] || "")
  && kn.K2.sum === "문서 A 의 요약입니다." && kn.K2.h2 && kn.K2.list && kn.K2.pre && kn.K2.table && kn.K2.name === "kn-a" && kn.K2.open === "#/k/kn-a" && /\bmd-rendered\b/.test(kn.K2.mdCls || ""),
  "K2 짧은 제목 · 원 제목 · 메타(필요 · 유형 · 분류 2개 · 갱신) · 요약 · 본문(위키와 같은 렌더러 · 모양) · 이름 · 위키에서 열기", kn.K2);
check(kn.K3 === true, "K3 본문 첫 줄의 H1(제목 되풀이)은 안 보인다");
check(J(kn.K3b) === J(["개요 설명"]), "K3b 제목과 다른 맨 앞 H1 은 남는다(긴 설명이 본문 첫 헤딩일 수 있다)", kn.K3b);
check(!!kn.K4 && kn.K4.tail && !kn.K4.cut, "K4 6000자 넘는 본문도 끝까지 — 잘림 안내 없음", kn.K4);
check(!!kn.K6 && J(kn.K6.links) === J([["#/k/kn-b", "kn-b"], ["#/k/kn-c", "라벨 C"], ["#/k/kn-b", "B 로"]]) && kn.K6.codeKept && kn.K6.preKept, "K6 [[이름]] · [[이름|라벨]] 은 링크 · 코드 안의 [[…]] 는 글자 그대로", kn.K6);
check(!!kn.K5b && kn.K5b.title === "문서 B" && kn.K5b.hashSame && kn.K5b.back === "뒤로" && kn.K5b.kdocs === 1 && !!kn.K5a && kn.K5a.title === "문서 A" && kn.K5a.back === null,
  "K5 본문 링크는 주소를 안 바꾸고 같은 탭에서 이어 읽는다(탭이 늘지 않는다) · [뒤로] 로 한 칸씩 · 첫 문서엔 [뒤로] 가 없다", { b: kn.K5b, a: kn.K5a });
check(kn.K5s0 >= 890 && Math.abs((kn.K5s || 0) - kn.K5s0) <= 2, "K5s 뒤로 오면 앞 문서의 스크롤 자리 그대로", { before: kn.K5s0, after: kn.K5s });
check(!!kn.K7 && kn.K7.act === "지식" && kn.listTop0 > 0 && kn.K7.top === kn.listTop0, "K7 [지식] 탭으로 돌아오면 목록 · 보던 스크롤 자리 그대로", { before: kn.listTop0, k7: kn.K7 });
check(kn.K8list === 0 && kn.K8doc === 0, "K8 켜진 탭 다시 누르기 — [지식] 은 목록 맨 위로 · 문서 탭은 문서 처음으로", { list: kn.K8list, doc: kn.K8doc });
check(!!kn.E11 && kn.E11.kdocs === 1 && kn.E11.act === "문서 A", "E11 이미 탭으로 연 문서를 또 누르면 그 탭이 켜진다 — 새 탭 없음", kn.E11);
check(kn.K9pre === "뒤로" && !!kn.K9 && kn.K9.title === "문서 A", "K9 마우스 뒤로 단추 — 따라온 문서에서 한 칸 뒤로", { pre: kn.K9pre, k9: kn.K9 });
check(!!kn.K10 && /불러오지 못했습니다/.test(kn.K10.err || "") && kn.K10.href === "#/k/kn-err" && kn.K10.kdocs === 2, "K10 불러오기 실패 — 그 문서의 탭에 안내와 위키에서 열기", kn.K10);
check(!!kn.E5a && kn.E5a.act === "문서 A" && kn.E5a.kdocs === 1, "E5a 문서 탭을 닫으면 남은 다른 문서 탭으로(이웃 앱이 아니라)", kn.E5a);
check(kn.K11open === "느린 문서" && !!kn.K11 && kn.K11.coll === 0 && kn.K11.tabs === false && kn.K11.kdocs === 1,
  "K11 느린 문서 탭을 열자마자 닫으면 — 늦게 온 응답은 아무것도 그리지 않는다(본문의 모음 조회 0건) · 탭이 되살아나지 않는다", { open: kn.K11open, k11: kn.K11 });
check(kn.K12item === true && !!kn.K12 && kn.K12.act === "문서 B" && kn.K12.title === "문서 B" && kn.K12.kdocs === 2, "K12 우클릭 «미리보기» — 그 문서의 탭이 선다", kn.K12);
check(kn.K16row === true && !!kn.K16 && kn.K16.title === "원인·수정: 이름 굵게 · 코드" && kn.K16.tab === "원인·수정: 이름 굵게 · 코드" && kn.K16.full === "원인·수정(#9, 2026-09-12): 이름 굵게 · 코드 — 긴 설명 강조"
  && kn.K16.tip === "원인·수정(#9, 2026-09-12): 이름 **굵게** · `코드` — 긴 설명 **강조**" && kn.K16open === true,
  "K16 제목의 마크다운 강조 표식(** · `)은 글자로 안 선다(목록 줄 · 탭 이름 · 문서 머리) · 원 제목은 눌러 펼친다(전문은 title)", { row: kn.K16row, k16: kn.K16, open: kn.K16open });
check(!!kn.K18ext && kn.K18ext.target === "_blank" && /noopener/.test(kn.K18ext.rel || "") && kn.K18keep === "링크 모음"
  && J(kn.K18) === J([["https://example.com/x", false], ["mailto:a@b.c", false], ["#/k/kn-links", false], ["#/k/kn-b +ctrl", false], ["#/k/kn-links", true], ["#/k/kn-b", true]])
  && !!kn.K18self && kn.K18self.title === "링크 모음" && kn.K18self.back === null && kn.K18self.top === 0 && kn.K18follow === "문서 B",
  "K18 바깥 주소(새 탭) · 메일 · 위키 단추 · 보조키는 가로채지 않는다 · 같은 문서 링크는 맨 위로만 · 본문의 지식 링크만 이 탭에서 연다", { ext: kn.K18ext, rec: kn.K18, self: kn.K18self, keep: kn.K18keep, follow: kn.K18follow });
check(/첫 판/.test(kn.K19a || "") && /둘째 판/.test(kn.K19b || "") && kn.K19act === "고쳐지는 문서", "K19 열어 둔 문서가 고쳐지면 다음 확인에 새 판으로 — 그 탭에 머문 채", { a: kn.K19a, b: kn.K19b, act: kn.K19act });
check(kn.K15 === "37px", "K15 떠 있는 독이 마지막 줄을 가리지 않는다 — 읽기 스크롤 끝에 독 높이만큼 빈자리", kn.K15);
check(!!kn.E13 && kn.E13.before.length >= 5 && J(kn.E13.after) === J(kn.E13.before) && !kn.E13.after.includes("kdoc#99") && kn.E13.tabs.includes("문서 A") && kn.E13doc === "문서 A",
  "E13 다시 열어도 문서 탭은 이름 · 펴 둔 문서까지 그대로 · 무엇을 펼지 모르는 문서 탭은 걷힌다", { e13: kn.E13, doc: kn.E13doc });
check(kn.E19pre === 1 && !!kn.E19 && kn.E19.mem === 0 && kn.E19.kdocs === 0 && J(kn.E19.tabs) === J(["콘솔", "자료", "프로젝트", "지식"]), "E19 «기본 배치로» — 문서 탭이 걷히며 그 기억도 지워진다 · 기본 탭 넷은 그대로", { pre: kn.E19pre, E19: kn.E19 });
check(!!kn.E5last && kn.E5last.left === 0 && kn.E5last.act === "지식" && kn.E5last.dock === "knowledge", "E5 마지막 문서 탭을 닫으면 [지식](목록)으로 — 다른 앱으로 넘어가지 않는다", kn.E5last);
const w = R.w || {};
check(Array.isArray(w.E6x) && w.E6x.length === 4 && w.E6x.every(([, has, x]) => has && !x), "E6 기본 탭 넷(콘솔 · 프로젝트 · 자료 · 지식)엔 × 가 없다", w.E6x);
check(!!w.start && w.start.act === "web#2" && !!w.E2 && w.E2.act === "web" && w.E2.blank === null && w.E2.dock === "web", "E2 웹 탭이 둘이면 켜진 것을 닫을 때 다른 웹 탭으로(바로 옆의 뷰어가 아니라)", { start: w.start, E2: w.E2 });
check(!!w.E1 && w.E1.act === null && w.E1.blank === "web" && w.E1.dock === "web" && !w.E1.keys.some((k) => /^web/.test(k)) && w.E1.newBtn && w.E1.input && w.E1.title === "열린 웹 탭이 없습니다",
  "E1 마지막 웹 탭을 닫으면 웹의 빈 화면 — 다른 앱(프로젝트)으로 안 넘어간다 · 독은 [웹] 그대로 · 주소칸 · 아래 줄 [＋ 새 탭]", w.E1);
check(!!w.E1keep && w.E1keep.blank === "web" && w.E1keep.act === null && w.E1keep.typed === "http://127.0.0.1:9/x", "E1b 곁칸을 접었다 펴도 빈 화면 그대로 · 치던 주소도 남는다", w.E1keep);
check(!!w.E8ime && w.E8ime.blank === "web" && w.E8ime.act === null, "E8b 한글 조합 중의 Enter 는 열지 않는다", w.E8ime);
check(!!w.E8 && /^web/.test(w.E8.act || "") && w.E8.blank === null && w.E8.dock === "web" && !!w.E8.url, "E8 빈 화면의 주소칸에 Enter — 그 주소로 새 웹 탭이 서서 켜진다 · 빈 화면 걷힘", w.E8);
check(!!w.E9pre && w.E9pre.blank === "web" && !!w.E9 && w.E9.act === "files" && w.E9.blank === null && w.E9.dock === "files", "E9 빈 화면에서 독의 다른 앱을 누르면 그 앱으로 — 빈 화면은 걷힌다", { pre: w.E9pre, E9: w.E9 });
check(!!w.E3 && w.E3.act === "editor" && !!w.E4 && w.E4.act === "files" && w.E4.blank === null, "E3 · E4 뷰어 — 다른 뷰어 → 마지막이면 자료", { E3: w.E3, E4: w.E4 });
check(Array.isArray(w.E6menu1) && w.E6menu1.length > 0 && !w.E6menu1.some((x) => /닫기/.test(x)) && w.E6menu2 === "닫기" && !!w.E6after && w.E6after.keys.includes("files") && !w.E6after.keys.some((k) => /^files#/.test(k)),
  "E6b 독 메뉴 «닫기» — 자료가 기본 탭 하나뿐이면 그 줄이 없다 · 둘째 자료가 있으면 그것만 닫는다(첫 자료는 그대로)", { m1: w.E6menu1, m2: w.E6menu2, after: w.E6after });
check(/^다른 탭 닫기/.test(w.E6cLabel || "") && J(w.E6cPre) === J(["console", "files", "tasks", "knowledge", "web", "editor", "web#2"]) && !!w.E6c && J(w.E6c.keys) === J(["console", "files", "tasks", "knowledge", "web", "editor"]) && w.E6c.act === "web",
  "E6c 웹 탭 우클릭 «다른 탭 닫기» — 그 줄(웹)의 다른 탭만 닫는다 · 뷰어 · 기본 탭은 그대로", { label: w.E6cLabel, pre: w.E6cPre, E6c: w.E6c });
check(w.E14pre === "web" && !!w.E14 && w.E14.blank === null && !!w.E14.act && w.E14.act !== "web" && !!w.E14.saved && w.E14.saved !== "web",
  "E14 좁은 폭(서랍)은 종전대로 — 마지막 웹을 닫으면 다른 탭이 켜진다(빈 화면 없음) · 저장되는 켜진 탭도 종전대로(비지 않는다)", { pre: w.E14pre, E14: w.E14 });
check(w.E18pre === "web" && w.E18blank === "web" && !!w.E18 && w.E18.blank === null && !!w.E18.act, "E18 다른 세션으로 갈아 끼우면 앞 세션의 빈 화면은 걷힌다", { pre: w.E18pre, blank: w.E18blank, E18: w.E18 });
//  TW — 독 아래 탭 줄의 폭(#5577 «제목이 항상 너무 다나와서 탭이 여러개있을 때 보기 개불편»)
const tw = R.tw || {};
const files = (x) => (x && x.tabs ? x.tabs.filter((t) => /^editor/.test(t.k)) : []);
const T1 = tw.R1, f1 = files(T1);
check(!!T1 && T1.sub && T1.side >= 700 && f1.length === 2 && !T1.slides, "TW0 (배선) 곁칸 720 · 독 아래 줄에 파일 탭 둘이 섰고 한 줄에 다 들어간다", T1 && { side: T1.side, sub: T1.sub, n: f1.length, slides: T1.slides });
check((tw.R6 || []).length === 7 && tw.R6.every(([, a, b]) => !a.icon && !b.icon && b.on?.k === "files" && [...a.tabs, ...b.tabs].every((t) => t.lead && (t.text || "").length >= 2)), "TW6 파일 탭 ↔ 자료 탭을 오가도, 아무리 좁아도(320) 모든 탭에 아이콘과 이름이 있다", tw.R6);
check((tw.R6 || []).length === 7 && tw.R6.every(([, a]) => a.on?.k === "editor" && a.on.inRow), "TW6c 좁아도(320) 켜진 파일 탭은 통째로 줄 안에 보인다", (tw.R6 || []).map(([px, a]) => [px, a.rowW, a.tabs.map((t) => [t.k, t.w, t.inRow])]));
check(tw.R7pre === true && tw.R7 === false, "TW7 옮겨 가던 밑줄의 옛 폭 때문에 [n ▾] 가 서지 않는다", [tw.R7pre, tw.R7]);
check((tw.R6 || []).length === 7 && tw.R6.every(([, a, b]) => b.on?.over === false && a.tabs.find((t) => t.k === "files")?.over === false), "TW6b 줄이 좁아도 켜진 «자료» 는 잘리지 않는다(운영 420px 실측 «자»)", tw.R6);
const on1 = (T1 ? T1.tabs : []).find((t) => t.on), off1 = (T1 ? T1.tabs : []).filter((t) => !t.on);
check(!!T1 && T1.compact && !!on1 && on1.lead && !!on1.text && on1.w <= 216 && off1.length === 2 && off1.every((t) => t.lead && !!t.text && t.over === false && t.w >= 84 && t.w <= 176)
  && f1.every((t) => /…/.test(t.text || "") && t.over === false),
  "TW1 곁칸 720 · 탭 셋 — 다른 탭은 작은 아이콘 · 이름, 자리만큼 84~176(#6629 «자료탭 이따위로» · «곁...후비교») — 켜진 탭만 아이콘 · 이름(216 까지) · 긴 이름은 줄어 탭 안에(12-12 «여전히 너무 긴데»)",
  T1 && { compact: T1.compact, on: on1, off: off1.map((t) => [t.k, t.w, t.lead, t.text, t.over]) });
check(f1.length === 2 && f1.every((t, i) => t.tip.includes(["세션복제_띄울컴퓨터_지금라이브.png", "세션복제_띄울컴퓨터_고친판.png"][i])), "TW1b 줄어든 이름의 온전한 이름은 툴팁에", f1.map((t) => t.tip));
const T2 = tw.R2, f2 = files(T2), on2 = f2.find((t) => t.on), off2 = (T2 ? T2.tabs : []).filter((t) => !t.on);
const off = (t) => t.w >= 84 && t.w <= 96 && t.lead && (t.text || '').length >= 2;   // #6629 붐벼도 아이콘 · 이름
const named = (t) => t.w >= 84 && t.lead && !!t.text;   // #6629 켜진 탭은 아이콘 · 이름
check(!!T2 && !T2.iconOnly && T2.slides && f2.length === 8 && T2.tabs.every(t => t.on ? named(t) : off(t)) && T2.tabs.some(t => t.on) && T2.more === T2.slides,
  "TW2 파일 여덟 — 아이콘으로 접지 않고 이름을 지킨 채 옆으로 미끄러진다(#6629) · [n ▾] 는 줄이 넘칠 때만(A7)", T2);
check(!T2?.hoverNone || T2.activeCloseOpacity === '1', "TW8 터치 환경에서는 활성 아이콘 탭의 닫기를 표시한다", {hoverNone:T2?.hoverNone,opacity:T2?.activeCloseOpacity});
const live = off2.find((t) => t.k === "editor"), fixed = off2.find((t) => t.k === "editor#2");
check(!!live && !!fixed && live.tip !== fixed.tip && live.tip.includes('지금라이브') && fixed.tip.includes('고친판'), "TW4 아이콘 탭의 전체 이름은 서로 다른 툴팁으로 유지", live && fixed && [live.tip, fixed.tip]);
check(tw.Rwide && !tw.Rwide.iconOnly && tw.Rwide.tabs.every(t=>!!t.text), "TW5 넓히면 같은 탭들의 이름 표시가 복원된다", tw.Rwide);
check(tw.RappChanged && !tw.RappChanged.iconOnly && tw.RappChanged.tabs.length===1 && tw.RappChanged.tabs[0].text, "TW7 닫기 직후 다른 앱으로 이동하면 그 앱의 이름 표시로 복원", tw.RappChanged);
check(tw.Rclosed && !tw.Rclosed.iconOnly && tw.Rclosed.tabs.every(t => t.on ? named(t) : off(t)), "TW6 밀집 탭을 연달아 닫을 때도 모든 탭이 이름을 지킨다", tw.Rclosed);
{ const T = tw.R3b, ed = T ? T.tabs.filter((t) => /^(files|editor)/.test(t.k)) : [], on = ed.find((t) => t.on);
  check(!!T && ed.length === 4 && ed.every((t) => !!t.text) && !!on && on.inRow && on.w >= 107 && !!on.text, "TW3b 좁은 곁칸(380)의 탭 넷 — 모두 이름이 있고 켜진 탭은 통째로 보인다(#6629 원준 2026-12-21 «반응형은 안 봐?»)", T); }
const T3 = tw.R3, in3 = T3 ? T3.tabs.filter((t) => t.inRow) : [];
check(!!T3 && T3.side === 340 && in3.length >= 2 && in3.some((t) => t.on) && in3.some((t) => t.k === "files") && T3.tabs.every(t => t.on ? named(t) : off(t)), "TW3 신고 그 자리(곁칸 340 · 자료 + 파일 일곱) — 줄 안에 «자료»(왼쪽에 붙음 · #6629 A4)와 켜진 탭이 함께 온전히 보인다", T3 && { side: T3.side, inRow: in3.map((t) => [t.k, t.w]), all: T3.tabs.map((t) => [t.k, t.w]) });
{
  //  RK — #6165 세션 이름표 바꾸기(rekeySession)
  const Js = (v) => JSON.stringify(v);
  const rk = R.rk || {}, m = rk.mem || {}, n = rk.none || {}, b = rk.both || {};
  check(!R.errRK, "RK 장면이 던지지 않았다", R.errRK);
  check(Js((m.before || {}).mounts) === Js(["box-a"]) && (m.before || {}).hasNode && (m.before || {}).sideW === "512px",
    "RK0 (배선) 세션 화면이 한 번 붙었고 곁칸 폭은 그 세션이 기억한 값(512)이다", m.before);
  check(m.r1 === false && Js((m.afterMiss || {}).mounts) === Js(["box-a"]) && ((m.afterMiss || {}).picked || []).length === 0 && !((m.afterMiss || {}).views || {})["box-b"],
    "RK1 보고 있지 않은 세션의 이름을 바꾸라 하면 아무 일도 없다(false · 알림 없음 · 기억 안 건드림)", { r1: m.r1, afterMiss: m.afterMiss });
  check(m.r2 === true && Js((m.after || {}).mounts) === Js(["box-a"]) && ((m.after || {}).destroys || []).length === 0 && (m.after || {}).sameNode === true,
    "RK2 ★ 보는 세션이면 이름만 바꾼다 — 세션 화면을 다시 붙이지 않는다(붙이기 1번 그대로 · 걷기 0 · 같은 DOM)", { r2: m.r2, after: m.after });
  check(Js((m.after || {}).picked) === Js(["box-b"]), "RK3 주소 · 탭을 맞추라는 알림이 새 id 로 한 번 간다", (m.after || {}).picked);
  check((m.after || {}).sideW === "512px" && (((m.after || {}).views || {})["box-b"] || {}).sideW === 512 && (((m.after || {}).acts || {})["box-b"] || {}).side === "files",
    "RK4 ★ 곁칸 폭이 안 튄다 — 옛 id 가 기억한 보기(폭 · 켠 탭)를 새 id 가 잇는다", { sideW: (m.after || {}).sideW, views: (m.after || {}).views, acts: (m.after || {}).acts });
  check(Js((m.afterTick || {}).mounts) === Js(["box-a"]) && ((m.afterTick || {}).destroys || []).length === 0 && (m.afterTick || {}).sameNode === true && (m.afterTick || {}).sideW === "512px",
    "RK5 ★ 다음 주기 갱신 뒤에도 세션 화면을 다시 붙이지 않는다", m.afterTick);
  check(n.r2 === true && !((n.after || {}).views || {})["box-b"] && (n.after || {}).sideW === (n.before || {}).sideW && (n.after || {}).sameNode === true,
    "RK6 (경계) 옛 id 에 보기 기억이 없으면 새 id 에도 만들지 않는다 · 폭은 그대로", { r2: n.r2, before: n.before, after: n.after });
  check(b.r2 === true && (((b.after || {}).views || {})["box-b"] || {}).sideW === 444,
    "RK6b (경계) 새 id 에 이미 기억이 있으면 덮지 않는다", { r2: b.r2, views: (b.after || {}).views });
}
check(Array.isArray(R.pageErrors) && R.pageErrors.length === 0, "E1 페이지 오류 없음(마운트 · 그리기)", R.pageErrors);

console.log(fail ? `\n${fail}건 실패 · ${pass}건 통과` : `\n${pass}건 통과`);
process.exit(fail ? 1 : 0);
