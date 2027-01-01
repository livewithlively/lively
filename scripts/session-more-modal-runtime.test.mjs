#!/usr/bin/env node
// 세션 [⋯] 설정 창 — 탭 넷 + «화면» 하위 분류 둘 (#5577, 원준 2026-12-18 장표 «세션 더보기 모달» 2안 채택, 런타임).
//
//  사양(장표 판 10 · 지식 ui-design-no-ai-tone-checklist):
//   · 탭은 세션 정보 / 화면 / 사람 / 정리(맨 아래). 종전 여섯(이 세션 · 보기 · 화면 · 터미널 · 사람 · 정리)은 없다.
//   · «화면» 을 누르면 하위 분류 둘(터미널 · 글자와 색)이 펼쳐지고 첫 분류가 열린다. 다른 탭으로 가면 접힌다.
//   · 줄은 이름(왼쪽) + 값·단추(오른쪽) 한 줄. 설명 줄은 정리 · 나가기에만. 비유 · 덧말 · 꺾쇠 · 줄표 없음.
//   · 머리 = «#태스크번호 세션이름» + 아래 줄 프로젝트 이름. 세션 id 앞 8글자는 없다.
//   · 사용하는 AI 세 칸은 한 줄, 창 안에서는 이름표 없이 값만(머리줄로 돌아가면 «추론강도 · » 이름표가 돌아온다).
//   · 내 세션이면 도는 중이어도 «세션 삭제» 가 서고, 누르면 «멈추고 휴지통으로» 확인창이 뜬다.
//
//  엣지 표:
//   M1  탭 이름과 순서                           → 세션 정보 · 화면 · 사람 · 정리(2026-12-18 «공유» → «사람»)
//   M2  창을 열면                                → 세션 정보 칸 · 줄 세션 이름 · 프로젝트 · 사용하는 AI · 사용하는 컴퓨터 · 질문 목록 · 링크 복사
//   M3  세션 이름 · 프로젝트 줄                   → 값이 오른쪽에(설명 줄 아님) · 프로젝트 단추는 «바꾸기» 하나
//   M4  머리                                     → «#6014 이름» · 아래 줄은 프로젝트 이름뿐(«#box-» 없음)
//   M5  화면 누름(터미널 있음)                    → 하위 분류 [터미널, 글자와 색] 펼침 · «터미널» 칸 · 화면 복구 · 사용법 안내 · 새 창에서 열기
//   M6  글자와 색 누름(tui)                       → 줄 순서 색상 테마 · 커서 모양 · 글꼴 · 글자 크기 · 마우스 휠 속도 · 트랙패드 민감도 · 숫자 칸 셋 다 − n +
//   M7  − n + 경계                               → 휠 속도 12 에서 + 는 12 그대로 · 0.5 단위(트랙패드)
//   M8  사람 누름                                → 하위 분류 접힘 · 세션에 초대하기 줄(링크 복사는 세션 정보에)
//   M9  정리 · 도는 내 세션                      → «세션 삭제» 줄 · 누르면 확인창 «멈추고 휴지통으로» · 취소하면 휴지통 요청 0
//   M10 금지 표현                                → 창 전체 글에 읽기 전용 · 무엇으로 도나 · 목차 · 발자취 · 고르면 그 자리 · 꺾쇠 · 줄표 없음
//   M11 줄 높이(설명 없는 줄)                     → 한 칸 안에서 모두 같다(±1px)
//   M12 사용하는 AI                              → 보이는 칸이 한 줄(같은 높이) · 추론강도 칸 글에 «추론강도» 이름표 없음
//   M13 창을 닫으면                              → 머리줄 추론강도 칸에 «추론강도 · » 이름표가 돌아온다
//   M14 터미널 없는 세션의 화면(새 창 주소 있음)  → 하위 분류 [창, 글자와 색] · 창 칸엔 새 창에서 열기뿐
//   M15 하위 분류에 든 줄이 한 분류뿐            → 펼치지 않고 화면 탭이 그 줄을 바로 보인다(빈 분류는 세우지 않는다)
//   M17 줄 폭                                    → 줄과 구분선이 칸 오른쪽 여백까지 꽉 찬다(종전 560px 상한으로 오른쪽이 비었다)
//   M18 창 폭                                    → 넓은 화면에서 680px 이하(이름과 단추 사이가 멀지 않게) · 어느 칸의 줄도 내용이 넘치지 않는다
//   M16 삭제 확정 · 꺼진 컴퓨터                   → stop_live 로 한 번 요청 · 서버가 거절한 이유를 그대로 알린다
//   M19 #6706 컴퓨터를 바꿀 수 있는 세션          → 줄은 M2 그대로 · «사용하는 컴퓨터» 줄에만 [바꾸기] 가 선다(줄 높이 그대로) · 누르면 이 창이 닫히고
//                                                  «컴퓨터 바꾸기» 창이 뜬다 · 그만두면 아무 요청도 안 나간다
//   M20 #6706 바꿀 수 없는 세션(404) · 다른 컴퓨터가 없는 세션 → [바꾸기] 없음(종전 그대로 이름만)
//   W   (배선) 창이 열렸다 · 페이지 오류 없음
//
//  fail-first: `SRC_ROOT=<옛 트리>` 로 옛 코드를 물린다. 크롬이 없으면 건너뛴다(종료코드 0).
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 세션 설정 창 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "05-admin.css", "36-chat.css", "38-chat-tui.css", "46-v2-me.css"]
  .map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const sc = buildSync({
  stdin: { contents: "export { mountSessionChat } from './web/session-chat.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "SC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = { trashCalls: 0, placePosts: 0 };
  //  #6706 — 세션이 도는 컴퓨터. 여기 없는 세션은 404(바꿀 수 없는 세션)다.
  const seat = (id, name, o) => ({ place: id ? { kind: "node", id } : { kind: "central" }, name, here: false, fit: true, why: null, os: "darwin", isolated: false, cpus: 1024, memMb: 1048576, ...o });
  const PLACE = { "box-modal-d": [seat("", "중앙 컴퓨터", { here: true, fit: false, why: "here" }), seat("n-mac", "맥북")], "box-modal-e": [seat("", "중앙 컴퓨터", { here: true, fit: false, why: "here" })] };
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const CONFIG = { harnesses: [{ key: "claude", label: "Claude Code", provider: { id: "anthropic", label: "Anthropic" },
    flags: [{ name: "--model", label: "모델", choices: ["opus", "sonnet"] }, { name: "--effort", label: "추론강도", choices: ["low", "high", "xhigh"] }],
    runtime: { model: true, effort: true } }], nodes: [], members: [] };
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href);
    if (u.pathname === "/api/ui/terminal/config") return J(CONFIG);
    if (u.pathname === "/api/ui/terminal/session-trash") {
      R.trashCalls++; R.trashBody = JSON.parse(String((init && init.body) || "{}"));
      //  꺼진 컴퓨터라 멈출 수 없다 — 진짜 서버(session-trash-ops liveTrashRefusal)처럼 받지 않고 이유를 돌려준다.
      return J({ done: [], skipped: [{ id: R.trashBody.ids && R.trashBody.ids[0], why: "그 컴퓨터가 꺼져 있어 멈출 수 없습니다" }] });
    }
    if (/\/outbox$/.test(u.pathname)) return J({ items: [] });
    const pl = /\/sessions\/([^/]+)\/place$/.exec(u.pathname);
    if (pl && PLACE[pl[1]]) {
      if (init && init.method && init.method !== "GET") R.placePosts++;
      return J({ place: { kind: "central" }, name: "중앙 컴퓨터", attempt: "a1", choices: PLACE[pl[1]], move: null, last: null, guard: null });
    }
    if (/\/transcript$/.test(u.pathname)) return J({ error: "대화 기록 파일을 찾지 못했습니다" }, 404);
    return J({ error: "no" }, 404);
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();
  const live = (id) => ({ id, label: "모달 시험 세션", live: true, alive: true, node: null, owned: true, stateKey: "idle", stateLabel: "쉬는 중",
    projectId: 7, projectName: "세션 화면 UI 버그 모음",
    raw: { harness: "claude", chat: { read: true, answer: true }, taskNo: 6014,
      flags: { "--model": "opus", "--effort": "xhigh" }, claudeSessionId: "uuid-" + id, agentState: "idle", lastActive: Math.floor(Date.now() / 1000) - 60 } });

  const txt = (n) => (n ? n.textContent.replace(/\s+/g, " ").trim() : "");
  const vis = (n) => !!n && !n.closest("[hidden]") && n.getClientRects().length > 0;
  const panel = () => document.querySelector(".v2me.v2set");
  const snap = () => {
    const p = panel();
    if (!p) return null;
    const pane = [...p.querySelectorAll(".v2me-pane")].find((x) => !x.hidden) || null;
    const rows = pane ? [...pane.querySelectorAll(".v2set-row")] : [];
    return {
      tabs: [...p.querySelectorAll(".v2me-nav > .v2me-nav-b")].map(txt),
      subs: [...p.querySelectorAll(".v2me-nav-sub")].filter(vis).map(txt),
      onTab: txt(p.querySelector(".v2me-nav > .v2me-nav-b.on")),
      paTab: txt(p.querySelector(".v2me-nav > .v2me-nav-b.pa")),
      onSub: txt(p.querySelector(".v2me-nav-sub.on")),
      rows: rows.map((r) => txt(r.querySelector(".n"))),
      vals: rows.map((r) => txt(r.querySelector(".v2set-v"))),
      descs: rows.map((r) => txt(r.querySelector(".m"))),
      btns: rows.map((r) => txt([...r.querySelectorAll("button")].find(vis))),
      plainH: rows.filter((r) => !r.querySelector(".m")).map((r) => Math.round(r.getBoundingClientRect().height)),
      steps: rows.map((r) => !!r.querySelector(".v2set-step")),
      modalW: Math.round(p.getBoundingClientRect().width),
      //  M18 — 줄 안 내용이 줄 밖으로 넘친 줄
      overflow: rows.filter((r) => r.scrollWidth > r.clientWidth + 1).map((r) => txt(r.querySelector(".n"))),
      //  M17 — 줄의 오른쪽 끝과 칸(.v2me-cont) 안쪽 오른쪽 끝의 거리
      rightGap: (() => { const c = p.querySelector(".v2me-cont"); if (!c || !rows.length) return null; const cr = c.getBoundingClientRect(); const pr = parseFloat(getComputedStyle(c).paddingRight) || 0;
        return Math.round(cr.right - pr - rows[0].getBoundingClientRect().right); })(),
      name: txt(p.querySelector(".v2me-h-name")),
      sub: txt(p.querySelector(".v2me-h-sub")),
      all: p.textContent,
    };
  };
  const clickTab = async (label) => { const b = [...panel().querySelectorAll(".v2me-nav-b")].find((x) => txt(x) === label); if (b) b.click(); await sleep(120); return !!b; };
  const mount = (t, extra) => {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:0;top:0;width:1000px;height:700px;display:flex;flex-direction:column;background:#fff";
    document.body.append(box);
    const h = SC.mountSessionChat(box, t, { onResumed: () => {}, ...extra });
    return { box, h };
  };
  const openMore = async (box) => {
    const more = [...box.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "") === "더 보기");
    if (!more) return false;
    more.click(); await sleep(500);
    return !!panel();
  };
  const effortText = (scope) => {
    const s = [...scope.querySelectorAll("select")].find((x) => (x.getAttribute("aria-label") || "") === "추론강도");
    return s && !s.hidden ? (s.options[s.selectedIndex] ? s.options[s.selectedIndex].text : "") : null;
  };
  try {
    // ── A. 터미널이 있는 도는 내 세션(tui) ──
    const A = mount(live("box-modal-a"), { terminalSrc: () => "about:blank", openHref: "#/s/box-modal-a", onRename: async () => {}, onPickProject: () => {} });
    await sleep(1500);
    R.opened = await openMore(A.box);
    R.first = snap();
    const run = panel() && panel().querySelector(".v2set-run");
    R.runTops = run ? [...run.children].filter(vis).map((c) => Math.round(c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2)) : [];
    R.effortIn = run ? effortText(run) : null;
    await clickTab("화면"); R.view = snap();
    await clickTab("글자와 색"); R.look = snap();
    //  M7 — 휠 속도 + 를 넉넉히 눌러 12 를 넘기지 않는지
    {
      const p = panel();
      const wheelRow = [...p.querySelectorAll(".v2me-pane:not([hidden]) .v2set-row")].find((r) => txt(r.querySelector(".n")) === "마우스 휠 속도");
      const padRow = [...p.querySelectorAll(".v2me-pane:not([hidden]) .v2set-row")].find((r) => txt(r.querySelector(".n")) === "트랙패드 민감도");
      if (wheelRow) { const plus = [...wheelRow.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.endsWith("높이기")); for (let i = 0; i < 20; i++) plus.click(); R.wheelMax = txt(wheelRow.querySelector(".v2set-stepv")); }
      if (padRow) { const before = Number(txt(padRow.querySelector(".v2set-stepv"))); [...padRow.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.endsWith("높이기")).click(); R.padStep = Math.round((Number(txt(padRow.querySelector(".v2set-stepv"))) - before) * 100) / 100; }
    }
    await clickTab("사람"); R.share = snap();
    await clickTab("정리"); R.tidy = snap();
    {
      const del = [...panel().querySelectorAll(".v2me-pane:not([hidden]) .v2set-row button")].find((b) => txt(b) === "옮기기");
      if (del) {
        del.click(); await sleep(400);
        const dlg = [...document.querySelectorAll(".ov-box, [role=dialog], [role=alertdialog]")].filter((d) => !d.classList.contains("v2set")).pop();
        R.confirmText = dlg ? txt(dlg) : "";
        const cancel = dlg ? [...dlg.querySelectorAll("button")].find((b) => txt(b) === "취소") : null;
        if (cancel) cancel.click();
        await sleep(300);
        R.callsAfterCancel = R.trashCalls;
        //  M16 — 다시 눌러 이번엔 확정 · 서버가 거절하면 그 이유를 말한다
        const del2 = [...panel().querySelectorAll(".v2me-pane:not([hidden]) .v2set-row button")].find((b) => txt(b) === "옮기기");
        if (del2) {
          del2.click(); await sleep(400);
          const dlg2 = [...document.querySelectorAll(".ov-box, [role=dialog], [role=alertdialog]")].filter((d) => !d.classList.contains("v2set")).pop();
          const ok = dlg2 ? [...dlg2.querySelectorAll("button")].find((b) => txt(b) === "멈추고 휴지통으로") : null;
          if (ok) ok.click();
          await sleep(600);
          R.toastText = txt(document.getElementById("toasts"));
        }
      }
    }
    //  M13 — 창을 닫으면 머리줄 칸에 이름표가 돌아온다
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(300);
    R.closed = !panel();
    R.effortHead = effortText(A.box);
    A.h.destroy && A.h.destroy(); A.box.remove();

    // ── B. 터미널이 없는 세션(새 창 주소는 있다) ──
    const B = mount(live("box-modal-b"), { terminalSrc: () => null, openHref: "#/s/box-modal-b" });
    await sleep(1200);
    R.openedB = await openMore(B.box);
    await clickTab("화면"); R.viewB = snap();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(200);
    B.h.destroy && B.h.destroy(); B.box.remove();

    // ── C. 터미널도 새 창 주소도 없는 세션 — 하위 분류가 하나뿐이면 펼치지 않고 «화면» 이 바로 그 줄들을 보인다 ──
    const C = mount(live("box-modal-c"), { terminalSrc: () => null });
    await sleep(1200);
    R.openedC = await openMore(C.box);
    await clickTab("화면"); R.viewC = snap();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(200);
    C.h.destroy && C.h.destroy(); C.box.remove();

    // ── D. 컴퓨터를 바꿀 수 있는 세션(#6706) ──
    const D = mount(live("box-modal-d"), { terminalSrc: () => null, onRename: async () => {}, onPickProject: () => {} });
    await sleep(1200);
    await openMore(D.box);
    R.viewD = snap();
    const pc = [...panel().querySelectorAll(".v2set-row")].find((r) => txt(r.querySelector(".n")) === "사용하는 컴퓨터");
    const change = [...pc.querySelectorAll("button")].find(vis);
    if (change) change.click();
    await sleep(300);
    const pick = document.querySelector(".nkp-pop");
    R.pickD = { modal: !!panel(), title: pick ? pick.getAttribute("aria-label") : "", names: pick ? [...pick.querySelectorAll(".nkp-name")].map(txt) : [] };
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(300);
    R.pickD.closed = !document.querySelector(".nkp-pop");
    D.h.destroy && D.h.destroy(); D.box.remove();

    const E = mount(live("box-modal-e"), { terminalSrc: () => null, onRename: async () => {}, onPickProject: () => {} });
    await sleep(1200);
    await openMore(E.box);
    R.viewE = snap();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(200);
    E.h.destroy && E.h.destroy(); E.box.remove();

    // ── F. 담당과 실행 이력을 열 수 있는 세션(#6933) ──
    R.doors = []; R.doorsClosed = [];
    const F = mount(live("box-modal-f"), { terminalSrc: () => null, onRename: async () => {}, onPickProject: () => {},
      doors: (t) => ({ agent: () => R.doors.push("담당 " + t.id), runs: () => R.doors.push("이력 " + t.id) }) });
    await sleep(1200);
    for (const name of ["세션 담당", "실행 이력"]) {
      await openMore(F.box);
      R.viewF = snap();
      const line = [...panel().querySelectorAll(".v2set-row")].find((r) => txt(r.querySelector(".n")) === name);
      if (line) line.querySelector("button").click();
      await sleep(200);
      R.doorsClosed.push(!panel());
    }
    F.h.destroy && F.h.destroy(); F.box.remove();
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "sess-more-modal-", virtualTimeBudget: 60000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error("FAIL  결과 표지를 못 받았다\n" + dom.slice(0, 800)); process.exit(1); }
const R = JSON.parse(res.text.trim());
if (R.fatal || R.err) console.error("페이지 예외:", R.fatal || R.err);

let pass = 0, fail = 0;
const check = (ok, name, got) => { if (ok) { pass++; console.log("ok    " + name); } else { fail++; console.log("FAIL  " + name + "\n      got: " + JSON.stringify(got)); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const f = R.first || {};
check(R.opened === true, "W 창이 열렸다", R.opened);
check(eq(f.tabs, ["세션 정보", "화면", "사람", "정리"]), "M1 탭은 세션 정보 · 화면 · 사람 · 정리", f.tabs);
check(f.onTab === "세션 정보" && eq(f.rows, ["세션 이름", "프로젝트", "사용하는 AI", "사용하는 컴퓨터", "질문 목록", "링크 복사"]),
  "M2 창을 열면 세션 정보 칸 · 줄 세션 이름 · 프로젝트 · 사용하는 AI · 사용하는 컴퓨터 · 질문 목록 · 링크 복사", { on: f.onTab, rows: f.rows });
check(f.vals && f.vals[0] === "모달 시험 세션" && f.vals[1] === "세션 화면 UI 버그 모음" && f.vals[3] === "중앙 컴퓨터"
  && f.descs && f.descs.slice(0, 5).every((d) => d === "") && f.btns && f.btns[1] === "바꾸기",
  "M3 세션 이름 · 프로젝트 · 컴퓨터는 값이 오른쪽에 · 설명 줄 없음 · 프로젝트 단추는 «바꾸기» 하나", { vals: f.vals, descs: f.descs, btns: f.btns });
check(f.name === "#6014 모달 시험 세션" && f.sub === "세션 화면 UI 버그 모음", "M4 머리 «#6014 이름» · 아래 줄은 프로젝트 이름뿐", { name: f.name, sub: f.sub });
const v = R.view || {};
check(eq(v.subs, ["터미널", "글자와 색"]) && v.paTab === "화면" && v.onSub === "터미널"
  && ["화면 복구", "사용법 안내", "새 창에서 열기"].every((x) => (v.rows || []).includes(x)) && !(v.rows || []).includes("환경 설정"),
  "M5 화면 → 하위 분류 [터미널, 글자와 색] 펼침 · 터미널 칸(화면 복구 · 사용법 안내 · 새 창에서 열기) · 환경 설정 없음(tui 는 같은 설정)", { subs: v.subs, pa: v.paTab, on: v.onSub, rows: v.rows });
const l = R.look || {};
check(eq(l.rows, ["색상 테마", "커서 모양", "글꼴", "글자 크기", "마우스 휠 속도", "트랙패드 민감도"]) && eq((l.steps || []).slice(3), [true, true, true])
  && l.onSub === "글자와 색",
  "M6 글자와 색 → 색상 테마 · 커서 모양 · 글꼴 · 글자 크기 · 마우스 휠 속도 · 트랙패드 민감도 · 숫자 칸 셋 다 − n +", { rows: l.rows, steps: l.steps, on: l.onSub });
check(R.wheelMax === "12" && R.padStep === 0.5, "M7 휠 속도는 12 를 넘지 않는다 · 트랙패드 민감도는 0.5 씩", { wheelMax: R.wheelMax, padStep: R.padStep });
const s = R.share || {};
check(s.onTab === "사람" && eq(s.subs, []) && eq(s.rows, ["공유"]), "M8 사람 → 하위 분류 접힘 · 공유 줄(링크 복사는 세션 정보로 옮겼다)", { on: s.onTab, subs: s.subs, rows: s.rows });
const t = R.tidy || {};
check((t.rows || []).includes("휴지통으로") && /멈추고 휴지통으로/.test(R.confirmText || "") && R.callsAfterCancel === 0,
  "M9 정리 · 도는 내 세션 → 휴지통으로 · 확인창 «멈추고 휴지통으로» · 취소하면 휴지통 요청 0", { rows: t.rows, confirm: R.confirmText, calls: R.callsAfterCancel });
check(R.trashCalls === 1 && R.trashBody && R.trashBody.op === "trash" && R.trashBody.stop_live === true && /꺼져 있어 멈출 수 없습니다/.test(R.toastText || ""),
  "M16 확정하면 stop_live 로 한 번 보낸다 · 서버가 거절하면(꺼진 컴퓨터) 그 이유를 말한다", { calls: R.trashCalls, body: R.trashBody, toast: R.toastText });
const ALL = [f.all, v.all, l.all, s.all, t.all].join("\n");
const banned = ["읽기 전용", "무엇으로 도나", "목차", "발자취", "고르면 그 자리", "«", "»", "—", "#box-"].filter((w) => ALL.includes(w));
check(R.opened && banned.length === 0, "M10 금지 표현 없음(읽기 전용 · 무엇으로 도나 · 목차 · 발자취 · 고르면 그 자리 · 꺾쇠 · 줄표 · #box-)", banned);
const flat = (hs) => hs && hs.length > 1 && Math.max(...hs) - Math.min(...hs) <= 1;
check(flat(f.plainH) && flat(v.plainH) && flat(l.plainH), "M11 한 칸 안의 설명 없는 줄은 높이가 같다(±1px)", { first: f.plainH, view: v.plainH, look: l.plainH });
check(R.runTops.length >= 2 && Math.max(...R.runTops) - Math.min(...R.runTops) <= 2 && typeof R.effortIn === "string" && R.effortIn !== "" && !R.effortIn.includes("추론강도"),
  "M12 사용하는 AI 칸은 한 줄 · 창 안의 추론강도 칸엔 이름표가 없다", { tops: R.runTops, effort: R.effortIn });
check(R.closed && typeof R.effortHead === "string" && R.effortHead.startsWith("추론강도 · "), "M13 창을 닫으면 머리줄 추론강도 칸에 이름표가 돌아온다", { closed: R.closed, head: R.effortHead });
check([f.rightGap, v.rightGap, l.rightGap].every((g) => typeof g === "number" && Math.abs(g) <= 2),
  "M17 줄과 구분선이 칸 오른쪽 여백까지 꽉 찬다(±2px)", { first: f.rightGap, view: v.rightGap, look: l.rightGap });
check(f.modalW > 0 && f.modalW <= 680 && [f, v, l, s, t].every((x) => Array.isArray(x.overflow) && x.overflow.length === 0),
  "M18 창 폭 680px 이하 · 어느 칸의 줄도 내용이 넘치지 않는다", { modalW: f.modalW, overflow: [f, v, l, s, t].map((x) => x.overflow) });
const vb = R.viewB || {};
check(R.openedB && eq(vb.subs, ["창", "글자와 색"]) && eq(vb.rows, ["새 창에서 열기"]), "M14 터미널 없는 세션 → 하위 분류 [창, 글자와 색] · 창 칸엔 새 창에서 열기뿐(화면 복구 없음)", { subs: vb.subs, rows: vb.rows });
const vc = R.viewC || {};
check(R.openedC && eq(vc.subs, []) && vc.onTab === "화면" && (vc.rows || [])[0] === "색상 테마", "M15 하위 분류가 하나뿐이면 펼치지 않는다 · 화면 탭이 그 줄을 바로 보인다", { subs: vc.subs, on: vc.onTab, rows: vc.rows });
const ROWS = ["세션 이름", "프로젝트", "사용하는 AI", "사용하는 컴퓨터", "질문 목록", "링크 복사"];
const vd = R.viewD || {}, pd = R.pickD || {}, ve = R.viewE || {};
check(eq(vd.rows, ROWS) && (vd.btns || [])[3] === "바꾸기" && (vd.vals || [])[3] === "중앙 컴퓨터" && flat(vd.plainH) && (vd.overflow || [1]).length === 0,
  "M19 바꿀 수 있는 세션 → 줄은 그대로 · «사용하는 컴퓨터» 줄에 [바꾸기] · 줄 높이와 폭도 그대로", { rows: vd.rows, btns: vd.btns, vals: vd.vals, h: vd.plainH, over: vd.overflow });
check(pd.modal === false && pd.title === "컴퓨터 바꾸기" && eq(pd.names, ["중앙 컴퓨터", "맥북"]) && pd.closed === true && R.placePosts === 0,
  "M19 [바꾸기] → 설정 창이 닫히고 «컴퓨터 바꾸기» 창이 뜬다 · Esc 로 그만두면 요청이 없다", { pick: pd, posts: R.placePosts });
check((f.btns || [1])[3] === "" && eq(ve.rows, ROWS) && (ve.btns || [1])[3] === "" && (ve.vals || [])[3] === "중앙 컴퓨터",
  "M20 바꿀 수 없는 세션(404) · 다른 컴퓨터가 없는 세션 → 이름만 있고 [바꾸기] 없음", { a: f.btns, e: ve.btns });
const vf = R.viewF || {};
check(eq(vf.rows, ["세션 이름", "프로젝트", "세션 담당", "사용하는 AI", "사용하는 컴퓨터", "질문 목록", "실행 이력", "링크 복사"])
  && eq(R.doors, ["담당 box-modal-f", "이력 box-modal-f"]) && eq(R.doorsClosed, [true, true]) && flat(vf.plainH) && (vf.overflow || [1]).length === 0,
  "M21 담당과 실행 이력을 열 수 있는 세션 → 두 줄이 서고, 누르면 이 창을 닫고 그 세션의 창을 연다", { rows: vf.rows, doors: R.doors, closed: R.doorsClosed, h: vf.plainH, over: vf.overflow });
check(!(R.pageErrors || []).length && !R.err && !R.fatal, "W 페이지 오류 없음", R.pageErrors || R.err || R.fatal);
console.log(`\n${pass} passed, ${fail} failed — 세션 설정 창(#5577)`);
process.exit(fail ? 1 : 0);
