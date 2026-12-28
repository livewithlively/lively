#!/usr/bin/env node
// 우클릭 메뉴는 **누른 대상 하나의 것만** 뜬다 — 런타임 회귀 테스트 (#6565, 원준 2026-12-28)
//
// 신고: «우클릭 저런거 싹 다 전수조사해서 이상한거 개편안», «훨씬 더 전역에 다른 우클릭 지점 엄청 많을거같은데 왜 이게 다야».
//  120개 화면을 돌려 보니 줄 · 카드 426종이 바탕 메뉴(새 작업 · 통합검색)만 떴고, 메뉴가 있는 줄도 대상과 무관한 행이 뒤에 붙어 있었다.
//
// 사양(엣지 표 — 행마다 단언 하나 이상):
//  T1  표가 있는 줄                       → 그 줄의 행만. 표면 · 빈 자리 행은 안 붙는다
//  T2  표가 있는 줄이 [⋯] 를 준다          → 그 단추를 한 번 누르고, 메뉴는 **누른 좌표**에 선다
//  T3  표가 없는 줄 · [⋯] 하나             → 그 단추를 누른다
//  T4  표가 없는 줄 · 단추 여럿             → 단추 이름으로 행을 만든다 · 지우는 일은 맨 끝에 선 긋고 위험색 · 누르면 그 단추가 눌린다
//  T5  못 쓰는(disabled) 단추              → 행이 없다
//  T6  표가 없는 줄 · [⋯] 가 둘             → 어느 것인지 몰라 안 누른다(경계)
//  T7  단추가 열 개                        → 여덟까지만(경계)
//  T8  그림만 있는 단추                     → aria-label, 없으면 title 의 첫 마디로 부른다 · 글 앞뒤의 그림 글자(✓ ↗)는 뗀다 · 문장뿐이면 행이 없다
//  T9  줄도 카드도 아닌 빈 자리             → 표면의 행 + 이 화면 링크 복사
//  T10 안에 할 일이 없는 단추 하나           → 빈 자리와 같다(경계)
//  T11 글을 골라 둔 채 줄에서               → 복사 · 검색이 먼저, 그 아래 그 줄의 행
//  T12 글을 골라 둔 채 읽는 자리(답 · 문서)에서 → 복사 · 고른 글로 할 일 · 검색만. 전체를 다루는 행은 없다
//  T13 읽는 자리 안의 링크                  → 링크를 여는 · 복사하는 행 + 그 자리의 행. [⋯] 를 대신 누르지 않는다
//  T14 줄 안의 입력칸                       → 브라우저 메뉴(막지 않는다)
//  T15 액자(?embed=1) 안에서 링크 복사       → 그 표식이 빠진 주소
//  T16 단추만 모인 조작 줄(입력창 아랫줄)     → 대상이 아니다. 빈 자리와 같다
//  T17 글칸이 든 줄(설정 · 폼)               → 대상이 아니다. 빈 자리와 같다
//  T18 단추만 있는 줄이 목록으로 늘어선 것     → 줄이다(T16 의 경계). 단추로 메뉴를 만든다
//  T19 제 메뉴가 있는 줄을 둘 이상 담은 카드     → 줄이 아니라 상자다. 빈 자리와 같다. 하나만 담은 카드는 줄이다(경계)
//  T20 이름의 «—» 뒤 설명 · 끝의 ▾ 는 뗀다. 끌어서 하는 일(드래그)은 누르는 일이 아니라 행이 없다
//  T21 켜고 끄는 스위치 · 줄 이름을 그대로 되풀이한 그림 단추 → 하는 일이 이름에 없으니 행이 없다
//  T22 마우스를 올려야 보이는(visibility) 단추 → 행이 된다 · 감춘(hidden, display:none) 단추 → 행이 없다
//  T24 이름이 긴 줄의 화살표 단추(data-ctx-name)  → 단추가 정한 짧은 이름이 행이 된다
//  T25 단추가 이름을 비워 두었다(data-ctx-name="") → 행이 없다. 켜진 워크스페이스처럼 눌러도 할 일이 없는 단추다
//  T26 위키 문서 메뉴의 «우측 사이드바에 고정» → 넓은 화면에만 있다. 휴대폰에는 그 자리가 없다
//  T23 한 줄짜리 목록을 담은 카드의 머리     → 그 줄의 [⋯] 를 대신 누르지 않는다. 카드 제 머리의 [⋯] 는 누른다(경계)
//  W1  페이지 오류 0
//
// fail-first: `SRC_ROOT=<변경 전 트리>` 로 물리면 T1~T8 · T11~T13 · T15 가 빨갛다(2026-12-28 실측). T16 · T17 · T19 · T20 은 첫 판(단추가 있으면 다 줄로 친 것)에서 빨갰다. T9 · T10 · T14 는 종전에도 같았다(경계).
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = process.env.SRC_ROOT ? path.resolve(process.env.SRC_ROOT) : ROOT;
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 우클릭 대상 런타임 검증 미실행"); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: "export * as REG from './web/v2/ctx-registry.ts'; export * as MENU from './web/v2/ctx-menu.ts'; export { wikiDocMenu } from './web/wiki-doc-menu.ts';", resolveDir: SRC_ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "CTX", write: false, platform: "browser", target: "es2020", logLevel: "silent", define: { "import.meta.url": "location.href" },
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {}, errors = [];
  window.addEventListener("error", (e) => errors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => errors.push("rej: " + String((e.reason && e.reason.message) || e.reason)));
  const mm = window.matchMedia.bind(window);
  window.matchMedia = (q) => (/max-width: 640px|hover: none/.test(q) ? { matches: false, media: q, addEventListener() {}, removeEventListener() {} } : mm(q));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const { REG, MENU } = CTX;
  const $ = (s) => document.querySelector(s);
  const clicks = [];
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-log]"); if (b) clicks.push(b.dataset.log); }, true);

  // ── 배선 — 셸(ctx-shell.ts commonRows)과 같은 모양의 공통 행 ──
  REG.registerCtxSurface("page", () => [{ label: "새 작업", run() {} }, { label: "새로고침", run() {} }]);
  REG.registerCtxCommon((ev, at) => (at === "text" ? [{ label: "복사", run() {} }, { label: "검색", run() {} }]
    : at === "link" ? [...REG.windowRow(ev.link.getAttribute("href")), REG.copyLinkRow(ev.link.getAttribute("href"))]
      : [{ label: "이 화면 링크 복사", run() {} }]));
  REG.registerCtx("doc", () => ({ title: "문서", rows: [{ label: "이름 바꾸기", run() {} }, { label: "휴지통으로", danger: true, run() {} }] }));
  REG.registerCtx("dots", (hit) => ({ rows: [], more: hit.el.querySelector(".dots") }));
  REG.registerCtx("read", () => ({ rows: [{ label: "전체 복사", run() {} }], picked: [{ label: "입력칸에 추가", run() {} }] }));
  REG.registerCtx("readdots", (hit) => ({ rows: [], picked: [], more: hit.el.querySelector(".dots") }));
  const menuOn = (sel, label) => $(sel).addEventListener("click", (e) => { (MENU.showRowMenu || ((b, rows) => MENU.showCtxMenu(1, 1, rows)))(e.currentTarget, [{ label, run() {} }]); });
  menuOn("#t2 .dots", "점 셋 메뉴"); menuOn("#t3 .dots", "줄 메뉴"); menuOn("#t13b .dots", "문서 메뉴"); menuOn("#t23 .dots", "줄 메뉴"); menuOn("#t23b .dots", "카드 메뉴");
  document.body.dataset.ctxSurface = "page";
  REG.mountCtxMenus(document.body, {});

  const read = () => [...document.querySelectorAll(".pn-ctx .pn-ctx-i")].map((n) => (n.querySelector(".pn-ctx-t, .l, span:not(.pn-ctx-ic)") || n).textContent.trim());
  const rclick = async (sel) => {
    MENU.closeCtxMenu(); document.querySelectorAll(".pn-ctx").forEach((n) => n.remove()); clicks.length = 0;
    const n = $(sel), r = n.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y });
    n.dispatchEvent(ev); await sleep(20);
    const m = document.querySelector(".pn-ctx");
    return { rows: read(), prevented: ev.defaultPrevented, clicks: [...clicks], x, y, left: m ? Math.round(parseFloat(m.style.left)) : null, top: m ? Math.round(parseFloat(m.style.top)) : null,
      danger: [...document.querySelectorAll(".pn-ctx .pn-ctx-i.danger")].length, seps: document.querySelectorAll(".pn-ctx .pn-ctx-sep").length };
  };
  const pick = (sel) => { const s = getSelection(); s.removeAllRanges(); if (sel) { const g = document.createRange(); g.selectNodeContents($(sel)); s.addRange(g); } };

  R.t1 = await rclick("#t1 b");
  R.t2 = await rclick("#t2 b");
  R.t3 = await rclick("#t3 b");
  R.t4 = await rclick("#t4 b");
  { const it = [...document.querySelectorAll(".pn-ctx .pn-ctx-i")].find((n) => /삭제/.test(n.textContent)); clicks.length = 0; if (it) it.click(); await sleep(20); R.t4run = [...clicks]; }
  R.t6 = await rclick("#t6 b");
  R.t7 = await rclick("#t7 b");
  R.t8 = await rclick("#t8 b");
  R.t9 = await rclick("#t9");
  R.t10 = await rclick("#t10");
  pick("#t1 b"); R.t11 = await rclick("#t1 b");
  pick("#t12 p"); R.t12 = await rclick("#t12 p");
  pick(null);
  R.t12none = await rclick("#t12 p");
  R.t13 = await rclick("#t13 a");
  R.t13b = await rclick("#t13b a");
  R.t13c = await rclick("#t13b p");
  R.t14 = await rclick("#t14 input");
  R.t16 = await rclick("#t16 button");
  R.t17 = await rclick("#t17 b");
  R.t18 = await rclick("#t18 .item:nth-child(2) button");
  R.t19 = await rclick("#t19 h4");
  R.t19b = await rclick("#t19b h4");
  R.t20 = await rclick("#t20 b");
  R.t21 = await rclick("#t21 span");
  R.t22 = await rclick("#t22 b");
  R.t24 = await rclick("#t24 span");
  R.t25 = await rclick("#t25 b");
  const pins = () => CTX.wikiDocMenu({ name: "a", provenance: "authored" }, { pin() {}, peek() {} }).rows.filter((r) => /사이드바/.test(r.label)).length, wide = window.matchMedia;
  R.t26 = [pins()];
  window.matchMedia = (q) => ({ matches: /max-width: 640px/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
  R.t26.push(pins()); window.matchMedia = wide;
  R.t23 = await rclick("#t23 h4");
  R.t23b = await rclick("#t23b p");
  R.t15 = REG.shareUrl ? REG.shareUrl("https://a.test/ui/?embed=1&ui=classic#/k/x") : null;
  R.errors = errors;
  document.getElementById("out").textContent = JSON.stringify(R) + "\nENDRESULT";
}

const PAGE = `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;font:14px sans-serif} .row,.box{display:flex;gap:8px;height:30px;width:600px} #t9{height:60px;width:600px} .pn-ctx{position:fixed}
</style>
<div class="row" id="t1" data-ctx="doc"><b>문서 하나</b><button data-log="t1">열기</button></div>
<div class="row" id="t2" data-ctx="dots"><b>프로젝트</b><button class="dots" data-log="t2">⋯</button></div>
<div class="row" id="t3"><b>표 없는 줄</b><button class="dots" aria-label="더 보기" data-log="t3">⋯</button><button data-log="t3b">열기</button></div>
<div class="card" id="t4"><b>표 없는 카드</b><button data-log="del">삭제</button><button data-log="open">열기</button><button disabled data-log="off">잠긴 일</button></div>
<div class="row" id="t6"><b>점 셋이 둘</b><button aria-label="더 보기" data-log="m1">⋯</button><button aria-label="더 보기" data-log="m2">⋯</button><button data-log="one">담기</button></div>
<div class="row" id="t7"><b>많은 단추</b>${Array.from({ length: 10 }, (_, i) => `<button>일 ${"가나다라마바사아자차"[i]}</button>`).join("")}</div>
<div class="row" id="t8"><b>그림 단추</b><button aria-label="내려받기"><svg width="9" height="9"></svg></button><button title="복제 — 같은 폴더에 하나 더 만듭니다"><svg width="9" height="9"></svg></button><button>✓ 승인</button><button>원문 보기 ↗</button><button class="hint-i" aria-label="설명 보기">i</button><button title="설정 화면을 엽니다"><svg width="9" height="9"></svg></button></div>
<div id="t9"></div>
<div class="box"><button id="t10">저장</button></div>
<div id="t12" data-ctx="read"><p>답의 한 구절</p></div>
<div id="t13" data-ctx="read"><p>답 안의 <a href="https://a.test/x">링크</a></p></div>
<div id="t13b" data-ctx="readdots"><button class="dots" data-log="t13b">⋯</button><p>문서 안의 <a href="#/k/y">링크</a> 와 글</p></div>
<div class="row" id="t14"><b>입력</b><input value="글"><button>확인</button></div>
<div class="box"><textarea></textarea><div class="run-line" id="t16"><button>모델 고르기</button><button>파일 첨부</button><button>시키기</button></div></div>
<div class="row" id="t17"><b>이름</b><input value="글"><button>저장</button></div>
<div id="t18"><div class="item"><button>하나</button><button>숨기기</button></div><div class="item"><button>둘</button><button>숨기기</button></div></div>
<div class="card" id="t19"><h4>진행 중</h4><button>모두 고르기</button><div class="row" data-ctx="doc">하나</div><div class="row" data-ctx="doc">둘</div></div>
<div class="card" id="t19b"><h4>한 줄</h4><button>모두 고르기</button><div class="row" data-ctx="doc">하나</div></div>
<div class="row" id="t20"><b>이름 다듬기</b><button aria-label="범위 풀기 — 전체 보기"><svg width="9" height="9"></svg></button><button>정렬 ▾</button><button title="드래그해서 순서 바꾸기"><svg width="9" height="9"></svg></button></div>
<div class="row" id="t21"><span>리니어 받아 오기</span><button role="switch" aria-label="리니어 켜기"></button><button aria-label="리니어 받아 오기"><svg width="9" height="9"></svg></button><button>지금 실행</button></div>
<div class="row" id="t22"><b>버린 세션</b><button style="visibility:hidden" title="지난 세션으로 되돌립니다">되돌리기</button><button hidden>권한 바꾸기</button><button style="display:none">잠그기</button></div>
<div class="st-rw st-li" id="t24"><div><span>워크스페이스 이슈와 문서를 자동으로 가져오는 작업</span></div><button data-ctx-name="열기" aria-label="워크스페이스 이슈와 문서를 자동으로 가져오는 작업 열기"><svg width="8" height="8"></svg></button></div>
<div class="row" id="t25"><button data-ctx-name=""><i>N</i> <b>엔씨 팀 워크스페이스</b> 온라인</button><button>나가기</button></div>
<div class="card" id="t23"><h4>찾은 문서</h4><ul><li><b>하나</b><button class="dots" aria-label="더 보기" data-log="t23">⋯</button></li></ul></div>
<div class="card" id="t23b"><div class="head"><h4>카드</h4><button class="dots" aria-label="더 보기" data-log="t23b">⋯</button></div><p>본문</p></div>
<pre id="out">PENDING</pre>
<script>${bundle}</script><script>(${PAGE_MAIN.toString()})();</script>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "ctx-target-", virtualTimeBudget: 9000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  결과 표지를 못 받았다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 600)); process.exit(1); }
const R = JSON.parse(res.text.trim());
let pass = 0, fails = 0;
const same = (got, want, why) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(`${ok ? "ok  " : "FAIL"}  ${why}${ok ? "" : `  ← ${JSON.stringify(got)}`}`); if (ok) pass++; else fails++; };
const SURF = ["새 작업", "새로고침", "이 화면 링크 복사"];
same(R.t1.rows, ["이름 바꾸기", "휴지통으로"], "T1 표가 있는 줄 — 그 줄의 행만(바탕 행 없음)");
same([R.t2.rows, R.t2.clicks], [["점 셋 메뉴"], ["t2"]], "T2 줄이 준 [⋯] 를 한 번 누른다");
same([R.t2.left, R.t2.top], [R.t2.x, R.t2.y], "T2 그 메뉴는 누른 자리에 선다");
same([R.t3.rows, R.t3.clicks], [["줄 메뉴"], ["t3"]], "T3 표가 없는 줄 — [⋯] 를 대신 누른다");
same([R.t4.rows, R.t4.danger, R.t4.seps], [["열기", "삭제"], 1, 1], "T4 · T5 단추로 만든 메뉴 — 지우는 일은 맨 끝(선 · 위험색), 못 쓰는 단추는 없다");
same(R.t4run, ["del"], "T4 행을 누르면 그 단추가 눌린다");
same([R.t6.rows, R.t6.clicks], [["담기"], []], "T6 [⋯] 가 둘이면 대신 누르지 않는다(경계)");
same(R.t7.rows.length, 8, "T7 여덟까지만(경계)");
same(R.t8.rows, ["내려받기", "복제", "승인", "원문 보기"], "T8 그림 단추의 이름 — aria-label, 없으면 title 의 첫 마디");
same(R.t9.rows, SURF, "T9 빈 자리 — 표면의 행과 이 화면 링크 복사");
same(R.t10.rows, SURF, "T10 할 일이 없는 단추 하나 — 빈 자리와 같다(경계)");
same(R.t11.rows, ["복사", "검색", "이름 바꾸기", "휴지통으로"], "T11 글을 골라 둔 줄 — 복사 · 검색이 먼저");
same(R.t12.rows, ["복사", "입력칸에 추가", "검색"], "T12 읽는 자리에서 고른 글 — 고른 글로 할 일만(전체 복사 없음)");
same(R.t12none.rows, ["전체 복사"], "T12 안 골랐으면 그 자리의 행");
same(R.t13.rows, ["새 창에서 열기", "링크 복사", "전체 복사"], "T13 읽는 자리 안의 링크 — 링크 행이 먼저");
same([R.t13b.rows, R.t13b.clicks], [["새 창에서 열기", "링크 복사"], []], "T13 [⋯] 를 가진 문서에서도 링크 위에서는 링크 메뉴");
same([R.t13c.rows, R.t13c.clicks], [["문서 메뉴"], ["t13b"]], "T13 링크가 아닌 글 위에서는 문서의 [⋯]");
same([R.t14.rows, R.t14.prevented], [[], false], "T14 입력칸 — 브라우저 메뉴");
same(R.t16.rows, SURF, "T16 단추만 모인 조작 줄 — 빈 자리와 같다");
same(R.t17.rows, SURF, "T17 글칸이 든 줄 — 빈 자리와 같다");
same(R.t18.rows, ["둘", "숨기기"], "T18 목록으로 늘어선 줄은 단추뿐이어도 줄이다(경계)");
same(R.t19.rows, SURF, "T19 제 메뉴가 있는 줄을 여럿 담은 카드 — 빈 자리와 같다");
same(R.t19b.rows, ["모두 고르기"], "T19 하나만 담은 카드는 줄이다(경계)");
same(R.t20.rows, ["범위 풀기", "정렬"], "T20 이름의 설명과 ▾ 를 떼고, 끌어서 하는 일은 뺀다");
same(R.t21.rows, ["지금 실행"], "T21 스위치와 줄 이름을 되풀이한 그림 단추는 행이 아니다");
same(R.t22.rows, ["되돌리기"], "T22 마우스를 올려야 보이는 단추는 행이고, 감춘 단추는 행이 아니다");
same(R.t24.rows, ["열기"], "T24 이름이 긴 줄의 화살표 단추는 단추가 정한 이름으로 선다");
same(R.t25.rows, ["나가기"], "T25 단추가 이름을 비워 두면 행이 아니다");
same(R.t26, [1, 0], "T26 «우측 사이드바에 고정» 은 넓은 화면에만 있다");
same([R.t23.rows, R.t23.clicks], [SURF, []], "T23 한 줄짜리 목록을 담은 카드의 머리 — 그 줄의 [⋯] 를 누르지 않는다");
same([R.t23b.rows, R.t23b.clicks], [["카드 메뉴"], ["t23b"]], "T23 카드 제 머리의 [⋯] 는 대신 누른다(경계)");
same(R.t15, "https://a.test/ui/?ui=classic#/k/x", "T15 액자 표식이 빠진 주소");
same(R.errors, [], "W1 페이지 오류 없음");
console.log(fails ? `\n${fails}건 실패` : `\n${pass}건 통과`);
process.exit(fails ? 1 : 0);
