#!/usr/bin/env node
// 프로젝트 허브 도구 창에서 연 태스크 창 — 겹침 순서와 닫기. 런타임(사양 기반).
//
//  화면 용어: 프로젝트 창 .pjv-pm-back · 도구 창 .pjh-mback · 세션 기록 창 .shx-mback · 태스크 창 .pjv-tm-back · 파일 뷰어 .ov-back
//
//  사양 표:
//   S1  겹침 — 태스크 창은 여는 창(도구 창 · 프로젝트 창 · 세션 기록 창)보다 위, 파일 뷰어보다는 아래.
//       도구 창 → 태스크 → 하위 태스크로 드릴인한 직후에도 화면 가운데의 맨 위는 하위 태스크 창이다.
//   S2  ✕로 닫기 — 도구 창에서 연 태스크 창을 ✕로 닫으면 태스크 창만 닫히고 도구 창은 남는다. 주소는 #/projects2/p/<id>.
//       다른 화면 주소로 옮기면 도구 창은 닫힌다. (비고) 브라우저 뒤로 가기로 닫아도 도구 창은 남는다.
//   S3  Esc로 닫기 — 도구 창에서 연 태스크 창에서 Esc 한 번 → 태스크 창만 닫힌다. 한 번 더 → 도구 창이 닫힌다.
//   S4  프로젝트 창 안 도구 창 — Esc 한 번 → 도구 창만 닫히고 프로젝트 창은 남는다. 한 번 더 → 프로젝트 창이 닫힌다.
//       세션 기록 창이 떠 있을 때도 같다(Esc 한 번에 프로젝트 창은 남는다).
//
//  관측: 화면 가운데의 최상위 요소(elementFromPoint) · 창이 DOM 에 있고 보이는지 · location.hash.
//  실제 앱(web/main.ts — 클래식 라우터 포함)과 실제 CSS(public/index.html 이 싣는 순서)를 싣는다. 가짜는 서버(fetch)뿐이다.
//  열기 진입점: 도구 창 · 태스크 · 하위 태스크는 화면의 단추/제목을 누른다. 프로젝트 창(대시보드의 입구 pjvOpenProjectModal) ·
//   세션 기록 창(작업 일지의 입구 openTranscriptWindow) · 파일 뷰어(openFileViewer) · 세션 기록 창 위 태스크(pjvOpenTaskModal)는 그 입구 함수를 부른다.
//  fail-first: `SRC_ROOT=<옛 트리>` 로 옛 코드를 물린다. 크롬이 없으면 조용히 건너뛴다.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { livelyNames } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 태스크 창 겹침 런타임 검증 미실행"); process.exit(0); }

//  앱이 싣는 그대로 — public/index.html 의 <link> 나열 순서가 캐스케이드 계약이다(파일 이름 순서와 몇 장이 다르다: 90-dark 뒤에 58 · 91).
const INDEX = readFileSync(path.join(ROOT, "public/index.html"), "utf8");
const CSS = [...INDEX.matchAll(/<link rel="stylesheet" href="\.\/styles\/([^"]+\.css)">/g)].map((m) => path.join(ROOT, "public/styles", m[1])).filter(existsSync);
//  앱 셸의 몸(#gate · #app · #view · #toasts) — 모듈 스크립트 태그 앞까지.
const BODY = INDEX.slice(INDEX.indexOf("<body>") + "<body>".length, INDEX.indexOf('<script type="module"'));

// 프로젝트 첫 진입이 앱으로 옮겨졌다. 셸과 실제 프로젝트 코드가 같은 상태를 쓰도록 함께 묶고,
// 동적 주소에는 그 입구만 돌려준다. 옛 트리에는 프로젝트 앱이 없다.
const dynamic = existsSync(path.join(ROOT, "apps/builtin/projects/ui/main.ts"));
const assets = dynamic ? {
  "/apps/projects/ui/main.js": "export const mount = window.projectEntry;",
  "/apps/projects/ui/main.css": "",
} : {};
const js = buildSync({
  stdin: { contents: `import './web/main.ts';
    ${dynamic ? "export { mount } from './apps/builtin/projects/ui/main.ts';" : ""}
    export { pjvOpenProjectModal } from './web/projects.ts'; export { pjvOpenTaskModal } from './web/taskmodal.ts';
    export { openTranscriptWindow } from './web/sessions.ts'; export { openFileViewer } from './web/projects/files-cards.ts';`, resolveDir: ROOT, loader: "ts" },
  //  앱은 ES 모듈로 실린다 — iife 로 묶으면 import.meta.url 이 비어 gen-watch 가 던진다. 스탬프 없는 진입 주소를 준다(세대 감시는 꺼진 채).
  define: { "import.meta.url": "location.href" }, alias: livelyNames(ROOT),
  bundle: true, format: "iife", globalName: "APP", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {}, pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const until = async (f, ms = 4000) => { for (let t = 0; t < ms && !f(); t += 25) await sleep(25); return !!f(); };
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const members = [{ member_id: "u1", display_name: "나" }];
  const proj = { id: 1, name: "시험 프로젝트" };
  const sub = { id: 12, name: "하위 태스크", status: "todo", level: "subtask", subtasks: [] };
  const P = { ...proj, status: "in_progress", list_id: null, members, fields: [], repos: [], edges: { outgoing: [], incoming: [] }, knowledge: { required: [], produced: [] },
    tasks: [{ id: 11, name: "부모 태스크", status: "todo", level: "task", subtasks: [sub] }, { id: 13, name: "둘째 태스크", status: "todo", level: "task", subtasks: [] }] };
  const TASK = {
    11: { task: { ...P.tasks[0], sessions: [] }, project: proj, members, links: [], list: null },
    12: { task: sub, parent: { id: 11, name: "부모 태스크" }, project: proj, members, links: [], list: null },
    13: { task: { ...P.tasks[1], sessions: [] }, project: proj, members, links: [], list: null },
  };
  window.fetch = async (url) => {
    const u = new URL(String(url), location.href), p = u.pathname;
    if (/\/api\/ui\/me$/.test(p)) return J({ userId: "u1", email: "u1@example.com", display_name: "나", ui_mode: "classic", ui_profile: "full" });
    let m;
    if ((m = /\/api\/ui\/v6\/tasks\/(\d+)\/detail$/.exec(p))) return TASK[m[1]] ? J(TASK[m[1]]) : J({ error: "없음" }, 404);
    if (/\/api\/ui\/v6\/projects\/1$/.test(p)) return J({ project: P });
    if (/\/api\/ui\/v6\/projects\/1\/file$/.test(p)) return new Response("파일 내용", { status: 200, headers: { "content-type": "text/plain" } });
    return J({});
  };
  try { localStorage.setItem("lively_ui_token", "t"); } catch (_) { /* 없어도 된다 */ }
  //  클래식 셸로 프로젝트 화면에서 부팅한다(번들이 실리는 순간 main.ts 가 boot() 를 부른다).
  history.replaceState(null, "", location.pathname + "?shell=classic#/projects2/p/1");
  const APP = (new Function(document.getElementById("src").textContent + "\n;return APP;"))();
  window.projectEntry = APP.mount;

  const q = (s, root) => (root || document).querySelector(s);
  const shown = (s) => { const n = q(s); return !!n && n.isConnected && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== "hidden"; };
  /** 화면 가운데의 맨 위가 어느 창인가 — 태스크 창이면 그 제목까지. */
  const top = () => {
    const n = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    if (!n) return "없음";
    if (n.closest(".ov-back")) return "파일 뷰어";
    const tm = n.closest(".pjv-tm-back");
    if (tm) { const t = q(".pjv-tm-title", tm); return "태스크 창:" + (t ? t.value : "?"); }
    if (n.closest(".shx-mback")) return "세션 기록 창";
    if (n.closest(".pjh-mback")) return "도구 창";
    if (n.closest(".pjv-pm-back")) return "프로젝트 창";
    return "화면";
  };
  const esc = () => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  const taskLoaded = (name) => until(() => { const t = q(".pjv-tm-back .pjv-tm-title"); return !!t && t.value === name; });
  /** scope 안 허브의 [태스크] 위젯을 크게 연다(도구 창). */
  const openTool = async (scope) => {
    await until(() => q('.pjh-w[data-tool="tasks"] .pjh-open', scope));
    q('.pjh-w[data-tool="tasks"] .pjh-open', scope).click();
    return until(() => shown(".pjh-mback") && !!q('.pjh-mback .pjv-trow-title'));
  };
  /** root 안의 그 이름 태스크 줄 제목을 누른다. */
  const clickTask = async (root, name) => {
    await until(() => [...root.querySelectorAll(".pjv-trow-title")].some((n) => n.textContent === name));
    [...root.querySelectorAll(".pjv-trow-title")].find((n) => n.textContent === name).click();
    return taskLoaded(name);
  };
  const settle = () => sleep(400);   // 닫기 뒤 history.back → hashchange → 라우터가 도는 틈
  const PROJ = "#/projects2/p/1";

  try {
    //  ── 페이지 화면의 허브 ──
    R.boot = await until(() => !!q("#view .pjh-grid .pjh-w"), 8000);
    R.toolOpen = await openTool(q("#view"));
    R.task1 = await clickTask(q(".pjh-mback"), "부모 태스크");
    R.s1Tool = top();

    //  파일 뷰어는 태스크 창보다 위.
    void APP.openFileViewer(1, "메모.txt", "메모.txt", null, "/api/ui/v6/projects/");
    R.viewer = await until(() => shown(".ov-back"));
    R.s1Viewer = top();
    const vx = [...document.querySelectorAll(".ov-back .ov-head button")].pop();
    if (vx) vx.click();
    await until(() => !q(".ov-back"), 2000);
    await sleep(300);

    //  하위 태스크로 드릴인 → 맨 위는 하위 태스크 창.
    R.drill = await clickTask(q(".pjv-tm-back .pjv-tm-subtasks"), "하위 태스크");
    await sleep(200);
    R.s1Drill = top();

    //  S2 ✕
    q(".pjv-tm-back .pjv-tm-x").click();
    await settle();
    R.s2X = { task: !!q(".pjv-tm-back"), tool: shown(".pjh-mback"), hash: location.hash };

    //  S3 Esc 두 번
    R.task2 = await clickTask(q(".pjh-mback"), "둘째 태스크");
    esc(); await settle();
    R.s3One = { task: !!q(".pjv-tm-back"), tool: shown(".pjh-mback") };
    esc(); await settle();
    R.s3Two = { tool: !!q(".pjh-mback") };

    //  (비고) 브라우저 뒤로 가기
    R.toolOpen2 = await openTool(q("#view"));
    R.task3 = await clickTask(q(".pjh-mback"), "부모 태스크");
    history.back(); await settle();
    R.s2Back = { task: !!q(".pjv-tm-back"), tool: shown(".pjh-mback"), hash: location.hash };

    //  S2 다른 화면 주소로 → 도구 창 닫힘
    location.hash = "#/dashboard"; await settle(); await sleep(300);
    R.s2Away = { tool: !!q(".pjh-mback"), hash: location.hash };

    //  ── 프로젝트 창(대시보드에서 연 팝업) 안의 허브 ──
    APP.pjvOpenProjectModal(1);
    R.pm = await until(() => !!q(".pjv-pm .pjh-grid .pjh-w"), 8000);
    //  프로젝트 창 위 태스크(허브 위젯 줄에서 바로 연다)
    R.pmTask = await clickTask(q(".pjv-pm .pjh-grid"), "둘째 태스크");
    R.s1Project = top();
    q(".pjv-tm-back .pjv-tm-x").click(); await settle();
    R.pmAfterTask = shown(".pjv-pm-back");

    //  S4 도구 창
    R.pmTool = await openTool(q(".pjv-pm"));
    esc(); await settle();
    R.s4One = { tool: !!q(".pjh-mback"), project: shown(".pjv-pm-back") };
    esc(); await settle();
    R.s4Two = { project: !!q(".pjv-pm-back") };

    //  S4 세션 기록 창 — 프로젝트 창 위에 세션 기록 창이 떠 있을 때 Esc 한 번
    APP.pjvOpenProjectModal(1);
    R.pm2 = await until(() => !!q(".pjv-pm .pjh-grid .pjh-w"), 8000);
    APP.openTranscriptWindow({ sid: "s-1", node: "" }, { name: "기록" });
    R.log = await until(() => shown(".shx-mback"));
    esc(); await settle();
    R.s4Log = { log: !!q(".shx-mback"), project: shown(".pjv-pm-back") };

    //  S1 세션 기록 창 위에서 연 태스크 창
    APP.openTranscriptWindow({ sid: "s-1", node: "" }, { name: "기록" });
    R.log2 = await until(() => shown(".shx-mback"));
    APP.pjvOpenTaskModal(13, null);
    R.logTask = await taskLoaded("둘째 태스크");
    R.s1Log = top();
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html lang="ko" data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}[hidden]{display:none!important}</style>
<body>${BODY}<pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${js.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, assets, prefix: "task-window-stacking-", virtualTimeBudget: 90000, timeoutMs: 60000, args: ["--window-size=1400,900"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
const is = (got, want, n) => check(JSON.stringify(got) === JSON.stringify(want), n, got);
if (R.fatal || R.err) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
const PROJ = "#/projects2/p/1";
check(R.boot && R.toolOpen && R.task1, "배선 — 프로젝트 화면 허브에서 도구 창을 열고 그 안에서 태스크 창을 열었다", { boot: R.boot, tool: R.toolOpen, task: R.task1 });
is(R.s1Tool, "태스크 창:부모 태스크", "★ S1 도구 창에서 연 태스크 창이 화면 맨 위다");
check(R.viewer, "배선 — 태스크 창 위로 파일 뷰어가 떴다", R.viewer);
is(R.s1Viewer, "파일 뷰어", "S1 파일 뷰어는 태스크 창보다 위다");
check(R.drill, "배선 — 하위 태스크로 드릴인했다", R.drill);
is(R.s1Drill, "태스크 창:하위 태스크", "★ S1 도구 창 → 태스크 → 하위 태스크 드릴인 직후 맨 위는 하위 태스크 창이다");
is(R.s2X, { task: false, tool: true, hash: PROJ }, "★ S2 ✕ 는 태스크 창만 닫고 도구 창은 남는다 · 주소는 프로젝트 주소");
check(R.task2, "배선 — 도구 창에서 둘째 태스크를 열었다", R.task2);
is(R.s3One, { task: false, tool: true }, "★ S3 Esc 한 번은 태스크 창만 닫는다");
is(R.s3Two, { tool: false }, "S3 Esc 한 번 더 누르면 도구 창이 닫힌다");
check(R.toolOpen2 && R.task3, "배선 — 도구 창 · 태스크 창을 다시 열었다", { tool: R.toolOpen2, task: R.task3 });
is(R.s2Back, { task: false, tool: true, hash: PROJ }, "S2(비고) 브라우저 뒤로 가기로 태스크 창을 닫아도 도구 창은 남는다");
is(R.s2Away, { tool: false, hash: "#/dashboard" }, "S2 다른 화면 주소로 옮기면 도구 창은 닫힌다");
check(R.pm && R.pmTask, "배선 — 프로젝트 창을 열고 그 허브에서 태스크 창을 열었다", { pm: R.pm, task: R.pmTask });
is(R.s1Project, "태스크 창:둘째 태스크", "S1 프로젝트 창에서 연 태스크 창이 화면 맨 위다");
check(R.pmAfterTask && R.pmTool, "배선 — 프로젝트 창 안 허브에서 도구 창을 열었다", { pm: R.pmAfterTask, tool: R.pmTool });
is(R.s4One, { tool: false, project: true }, "★ S4 프로젝트 창 안 도구 창에서 Esc 한 번 → 도구 창만 닫히고 프로젝트 창은 남는다");
is(R.s4Two, { project: false }, "S4 Esc 한 번 더 → 프로젝트 창이 닫힌다");
check(R.pm2 && R.log, "배선 — 프로젝트 창 위에 세션 기록 창을 열었다", { pm: R.pm2, log: R.log });
is(R.s4Log, { log: false, project: true }, "★ S4 세션 기록 창이 떠 있을 때 Esc 한 번 → 세션 기록 창만 닫히고 프로젝트 창은 남는다");
check(R.log2 && R.logTask, "배선 — 세션 기록 창 위에 태스크 창을 열었다", { log: R.log2, task: R.logTask });
is(R.s1Log, "태스크 창:둘째 태스크", "S1 세션 기록 창 위에서 연 태스크 창이 화면 맨 위다");
if ((R.pageErrors || []).length) console.log(`note  페이지 예외 ${R.pageErrors.length}건(판정 밖 — 가짜 서버의 빈 응답에서 나는 것일 수 있다): ${JSON.stringify(R.pageErrors.slice(0, 5))}`);
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
