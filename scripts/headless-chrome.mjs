// scripts/headless-chrome.mjs — 헤드리스 크롬으로 페이지 하나를 끝까지 돌리고 DOM 을 받는 한 벌 (#3890).
//
// 런타임 테스트(ctx-rclick-runtime · tab-landing)가 이 코드를 각자 복사해 들고 있었고, **같은 결함을 둘 다** 가졌다:
//  결과 표지를 받자마자 크롬을 SIGKILL 하고 곧바로 임시 프로필을 지우면, 크롬 보조 프로세스가 아직 프로필에
//  쓰는 판에 `rmSync` 가 ENOTEMPTY 로 던진다 — 그 자리가 `finally` 라 **단언을 하나도 못 돌린 채** 테스트가 죽는다.
//  실측(2026-09-11): ctx-rclick-runtime 을 동시 10개로 40회 돌리자 2회가 그렇게 죽었다(병렬 러너 -j 8 과 같은 부하).
//  그래서 한 자리로 모으고, 치우기를 셋으로 나눈다:
//   ① 파이프를 쥔 프로세스가 전부 끝나기를 잠깐 기다린다(`close` — 보조 프로세스도 파이프를 물려받아 쥔다)
//   ② 재시도하며 지운다   ③ 그래도 못 지우면 알리기만 한다(임시 디렉터리다 — 테스트를 실패시킬 이유가 없다).
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

const CANDIDATES = [
  process.env.CHROME_BIN,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

/** 쓸 수 있는 크롬 — CHROME_BIN 이 먼저다. 없으면 null(호출자가 런타임 절을 건너뛴다). */
export function findChrome() {
  return CANDIDATES.filter(Boolean).find((p) => existsSync(p)) || null;
}

/**
 * 가상 시간 «숨 고르기» 자리 — 페이지 html 에 이 글자가 있으면 dumpDom 이 127.0.0.1 에 작은 서버를 띄우고
 *  그 주소로 바꿔 싣는다. 페이지는 기다리는 자리(폴링·고정 대기)마다 이 주소를 진짜 fetch 로 한 번 부른다.
 *
 *  왜: `--virtual-time-budget` 의 가상 시간은 **진짜 비동기**(blob 읽기 · createImageBitmap · canvas.toBlob)를
 *   기다려 주지 않는다. 그동안 페이지가 sleep(20) 으로 폴링하면 가상 시계만 빨리 흘러, 4초(가상) 대기가 실시간
 *   수십 ms 만에 끝난다 — 부하가 걸린 CI 에서는 그 사이 작업이 안 끝나 시험이 빨갛다(side-files-finder R23·R28).
 *   타이머 없이 진짜 비동기만 기다리면 가상 시계가 예산 끝으로 뛰어 결과를 쓰기 전에 DOM 을 뜬다(PENDING).
 *   크롬은 **네트워크 요청이 걸려 있는 동안 가상 시간을 멈춘다**(pauseIfNetworkFetchesPending) — 대기마다 실시간
 *   몇 ms 짜리 요청을 끼우면 가상 대기 한도가 실시간 진척과 함께 간다(실측 2026-10-14: blob 읽기 8MB×20 을
 *   4초 폴링이 sleep(20) 만으로는 놓쳤고 · 요청을 끼우니 360ms(가상)에 잡았다 · headless-chrome-breathe.test.mjs).
 *  페이지는 가짜 서버로 window.fetch 를 바꾸기 **전에** 진짜 fetch 를 쥐어 둬야 한다.
 */
export const BREATHE_URL = "__LV_BREATHE_URL__";
const BREATHE_MS = 5;   // 한 번 숨 고를 때 실시간으로 쉬는 몫 — 작업이 다른 스레드에서 진척할 틈

async function startBreather() {
  const srv = http.createServer((q, r) => {
    setTimeout(() => { r.writeHead(200, { "access-control-allow-origin": "*", "content-type": "text/plain" }); r.end("ok"); }, BREATHE_MS);
  });
  await new Promise((res, rej) => { srv.once("error", rej); srv.listen(0, "127.0.0.1", res); });
  return {
    url: `http://127.0.0.1:${srv.address().port}/breathe`,
    close: () => { try { srv.closeAllConnections(); } catch (_) { /* 이미 닫혔다 */ } srv.close(); },
  };
}

/** 실제 시간으로 도는 페이지는 이 주소의 이미지 요청을 결과가 나올 때까지 걸어 두고, 결과를 쓰면 src 를 제거한다. */
export const WAIT_FOR_PAGE_RESULT_PATH = "/__lv_wait_for_page_result__";

/** dumpDom serve — 그 디렉터리의 파일만(이름 하나 — 하위 경로 없음) 내어 주는 정적 서버. 쿼리는 무시한다(액자 주소의 ?session=… 등). */
async function startStatic(dir, realTime, assets) {
  const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
  const srv = http.createServer((q, r) => {
    //  페이지가 요청을 취소할 때까지 load 를 미룬다. 취소하지 않아도 크롬은 --timeout 에서 끝난다.
    if (realTime && q.url === WAIT_FOR_PAGE_RESULT_PATH) return;
    let pathname = "";
    try { pathname = decodeURIComponent(new URL(q.url || "/", "http://x").pathname); } catch (_) { pathname = ""; }
    const name = path.basename(pathname);
    const f = name ? path.join(dir, name) : "";
    //  파일만 내준다 — 같은 디렉터리에 크롬 프로필(profile/)이 있어 그 이름을 물으면 readFileSync 가 EISDIR 로 던진다(요청 콜백 안이라 시험 프로세스가 죽는다).
    let body = Object.hasOwn(assets, pathname) ? assets[pathname] : null;
    try { if (body == null && f && statSync(f).isFile()) body = readFileSync(f); } catch (_) { body = null; }
    if (body == null) { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" });
    r.end(body);
  });
  await new Promise((res, rej) => { srv.once("error", rej); srv.listen(0, "127.0.0.1", res); });
  return {
    url: `http://127.0.0.1:${srv.address().port}/`,
    close: () => { try { srv.closeAllConnections(); } catch (_) { /* 이미 닫혔다 */ } srv.close(); },
  };
}

/**
 * `html` 을 임시 디렉터리의 page.html 로 쓰고(`copy` 의 파일은 같은 이름으로 옆에 둔다) 크롬 `--dump-dom` 으로 돌린다.
 *  stdout 에 `marker` 가 보이는 순간 끊는다 — ⚠ 종료를 기다리면 매달리는 페이지가 있다(ctx-rclick-runtime 실측:
 *  DOM 을 다 뱉고도 단독 2초, 러너 안에서는 45초 상한까지). 그 대기가 그대로 테스트 시간이 된다.
 *  serve — 참이면 그 임시 디렉터리를 127.0.0.1 의 작은 정적 서버로 내어 http 로 싣는다(#4794). file:// 로 실으면 크롬이
 *   문서마다 출처를 갈라(액자의 location.origin 은 "file://" · 받는 쪽 ev.origin 은 "null") 같은 출처 액자·대상 출처를 지정한
 *   postMessage 를 잴 수 없다 — 세션 화면과 터미널 액자가 주고받는 시험이 그렇다. 기본은 종전 그대로(file://).
 *  assets — serve 에서만 쓴다. 동적으로 받는 화면 파일의 절대 주소 경로를 본문과 짝짓는다. 디스크에서 하위 경로를 읽지 않는다.
 *  realTime — 가상 시간 없이 실제 프레임을 기다린다. serve 와 함께 쓰면 WAIT_FOR_PAGE_RESULT_PATH 로 페이지 load 를 미룰 수 있다.
 *  timeoutMs — 크롬의 **실시간** 상한(--timeout, 기본 20초). 장면이 많고 액자(xterm)를 여럿 싣는 시험은 가상시간이 남아도 이 상한에
 *   먼저 걸려 결과 없이 끝난다(term-warm-runtime: 이 박스 실시간 13~15초, 동시 실행 3개면 «결과를 안 냄» — #4794 격리 검토).
 *  signal — AbortSignal. 끊기면 크롬을 죽이고 던진다(러너가 중단·첫 실패에서 예열을 거둔다).
 * @returns dump 된 DOM — 표지 없이 끝났으면 그때까지 받은 것(판정은 호출자가 한다). 실시간 상한 + 10초(최소 30초) 안에 안 끝나면 던진다.
 *   크롬이 표준 출력에 아무것도 안 내고 스스로 끝나면(뜨다 죽었다) 끝난 사유를 note 로 적고 새 프로필로 **한 번** 다시 띄운다.
 */
/**
 * 크롬의 «코드 서명 복제»를 끈다 — 맥 크롬은 뜰 때마다 앱 번들 전체(파일 1,348개 · 약 1.5GB)를 사용자 임시 영역의
 *  `X/com.google.Chrome.code_sign_clone/` 에 APFS 복제하고, **정상 종료할 때만** 지운다. 시험은 표지를 받으면 크롬을 죽이므로
 *  복제가 남는다 — 맥미니에 12일 만에 8,520개(파일 1,150만 개 · 디스크 전체 파일의 77%)가 쌓여 디스크가 찼다(2026-12-12).
 *  같은 판 복제끼리는 블록을 나누지만 파일마다 메타데이터가 들고, 크롬이 갱신되면 옛 판 복제가 옛 판 블록을 붙든다.
 *  크롬의 기능 스위치 `MacAppCodeSignClone` 으로 끈다(Chromium base::Feature — 끄면 복제 없이 원래 번들로 뜬다).
 *  ⚠ 크롬은 `--disable-features` 가 여럿이면 **마지막 하나만** 듣는다 — 부르는 쪽이 준 것과 한 줄로 합친다(안 합치면 부르는 쪽 값이 이걸 지운다).
 */
export const CHROME_CLONE_FEATURE = "MacAppCodeSignClone";
/** (순수) 인자에서 `--disable-features=` 를 모두 모아 하나로 합치고 복제 끄기를 더한다. 나머지 인자는 순서 그대로. */
export function withCloneOff(args) {
  const feats = [CHROME_CLONE_FEATURE];
  const rest = [];
  for (const a of args) {
    const m = /^--disable-features=(.*)$/.exec(String(a));
    if (!m) { rest.push(a); continue; }
    for (const f of m[1].split(",").map((x) => x.trim()).filter(Boolean)) if (!feats.includes(f)) feats.push(f);
  }
  return [...rest, `--disable-features=${feats.join(",")}`];
}

export async function dumpDom(chrome, { html, copy = [], assets = {}, marker = "ENDRESULT", prefix = "headless-", virtualTimeBudget = 15000, args = [], serve = false, realTime = false, timeoutMs = 20000, signal = null }) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  let closed = Promise.resolve();
  let breather = null;
  let server = null;
  try {
    if (html.includes(BREATHE_URL)) { breather = await startBreather(); html = html.split(BREATHE_URL).join(breather.url); }
    for (const src of copy) copyFileSync(src, path.join(dir, path.basename(src)));
    writeFileSync(path.join(dir, "page.html"), html);
    if (serve) server = await startStatic(dir, realTime, assets);
    const pageUrl = server ? server.url + "page.html" : `file://${path.join(dir, "page.html")}`;
    const aborted = () => new Error("크롬 띄우기를 거뒀다(abort)");
    if (signal?.aborted) throw aborted();
    //  크롬 한 번 띄우기 — 표지가 오면 그때까지 받은 것을, 스스로 끝나면 받은 것과 끝난 사유(code · signal · stderr 머리)를 준다.
    const launch = (profileName) => new Promise((resolve, reject) => {
      const child = spawn(chrome, [...withCloneOff([
        realTime ? "--headless=new" : "--headless=old", "--disable-gpu", "--no-sandbox", "--no-first-run", "--no-default-browser-check",
        // ⚠ 맥에서 세션(launchd Background 도메인)이 새 프로필로 크롬을 띄우면 «키체인 발견할 수 없음» 모달이 **사람 화면**에
        //  뜰 수 있다(지식 headless-chrome-keychain-dialog-macos) — OS 키체인 대신 목 키체인·기본 저장소를 쓴다.
        "--use-mock-keychain", "--password-store=basic",
        // 신선한 프로필로 뜨면 크롬이 컴포넌트 갱신·백그라운드 네트워킹을 기다린다 — 전부 끈다
        "--disable-background-networking", "--disable-component-update", "--disable-sync",
        "--disable-default-apps", "--disable-extensions", "--metrics-recording-only", "--mute-audio",
        "--disable-client-side-phishing-detection", "--no-pings", "--disable-domain-reliability",
        "--disable-breakpad", "--disable-crash-reporter",
        // ⚠ user-data-dir 을 반드시 temp 로 — 없으면 크롬이 실 HOME 을 건드려 러너의 HOME 가드가 깨진다
        `--user-data-dir=${path.join(dir, profileName)}`,
        // --timeout 은 **실시간** 상한이다. 이게 없으면 페이지가 타이머를 계속 걸 때 가상시간이 더디게 흘러
        //  --virtual-time-budget 만으로는 안 끝난다(ctx-rclick-runtime 실측 90초).
        //  args — 부르는 쪽이 더하는 인자(예: `--window-size=1400,900` — 넓은 폭 미디어 쿼리를 재야 하는 시험, #4443).
        ...args,
        `--timeout=${timeoutMs}`, ...(realTime ? [] : [`--virtual-time-budget=${virtualTimeBudget}`]), "--dump-dom",
      ]), pageUrl], { env: { ...process.env, HOME: dir }, stdio: ["ignore", "pipe", "pipe"] });
      const myClose = new Promise((r) => child.once("close", r));
      const before = closed;
      closed = Promise.all([before, myClose]);   // 치우기(finally)는 띄운 크롬을 전부 기다린다
      let out = "", errOut = "", settled = false;
      const onAbort = () => done(reject, aborted());
      const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", onAbort); try { child.kill("SIGKILL"); } catch (_) { /* 이미 끝났다 */ } fn(v); };
      //  이 상한은 늘리지 마라 — 2026-11 CI 의 «30초 안에 결과를 안 냈다» 는 페이지가 아니라 **러너의 첫 크롬 기동**이 막힌 것이었다
      //   (warmChrome 머리말). 같은 잡의 5번째 크롬부터는 이 상한에 한 번도 안 걸렸다 — 데워진 크롬에는 30초가 넉넉하다.
      const limitMs = Math.max(30_000, timeoutMs + 10_000);
      //  첫 출력까지 걸린 시간을 실패 문구에 싣는다 — 크롬은 뜨자마자 stderr 에 몇 줄을 쓴다. 첫 출력이 10초 넘게 늦었으면 기동이 막힌 것이고
      //   (디스크에서 크롬을 처음 읽는 러너), 곧바로 나왔는데 결과가 없으면 페이지가 매달린 것이다 — 두 원인을 로그에서 가른다.
      const t0 = Date.now();
      let firstOutMs = 0;
      const timer = setTimeout(() => done(reject, new Error(`크롬이 ${limitMs / 1000}초 안에 결과를 안 냈다 — 첫 출력 ${firstOutMs ? `${(firstOutMs / 1000).toFixed(1)}초 뒤` : "없음"}\n` + errOut.slice(0, 800))), limitMs);
      //  ⚠ 글자로 받는다(setEncoding) — 조각(Buffer)마다 따로 바꾸면 조각 경계에 걸친 한글이 깨진다
      //   (CI 실측 2026-10-09: «기타» → «���타», session-history-side-runtime H9 가 무작위로 빨갰다 · headless-chrome-decode.test.mjs).
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (b) => { firstOutMs ||= Date.now() - t0; out += b; if (out.includes(marker)) done(resolve, { out }); });
      child.stderr.on("data", (b) => { firstOutMs ||= Date.now() - t0; errOut += b; });
      child.on("error", (e) => done(reject, e));
      child.on("close", (code, sig) => done(resolve, { out, why: `code ${code} · signal ${sig}${errOut.trim() ? ` · stderr: ${errOut.trim().slice(0, 600)}` : ""}` }));
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    const first = await launch("profile");
    if (first.out || signal?.aborted) return first.out;
    //  표준 출력에 한 글자도 없이 스스로 끝났다 — 페이지가 매달린 것(그땐 상한까지 아무것도 안 내다 위 타이머가 던진다)이 아니라
    //   크롬이 뜨다 죽은 것이다. CI 실측(2026-12-12 run 49023346345 · run-picker-models-runtime): 크롬이 3.3초 만에 출력 없이 끝나
    //   «페이지가 결과를 안 냈다(out=null)» 로 빨갰다 — 그때 stderr 를 안 남겨 까닭을 못 가렸다. 이제 끝난 사유를 적고 새 프로필로
    //   한 번만 다시 띄운다(두 번째도 비면 빈 채로 돌려준다 — 판정은 호출자가 한다).
    console.log(`note  크롬이 아무것도 내지 않고 끝났다(${first.why}) — 새 프로필로 한 번 다시 띄운다`);
    const second = await launch("profile-2");
    if (!second.out) console.log(`note  다시 띄운 크롬도 아무것도 내지 않고 끝났다(${second.why})`);
    return second.out;
  } finally {
    breather?.close();
    server?.close();
    await new Promise((r) => { const t = setTimeout(r, 3000); closed.then(() => { clearTimeout(t); r(); }); });
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    catch (e) { console.log(`note  임시 디렉터리를 못 지웠습니다(${e.code}) — ${dir}`); }
  }
}

/**
 * 크롬 `--remote-debugging-port=0` 이 프로필 폴더에 쓰는 DevToolsActivePort(«포트\n/devtools/browser/<id>»)에서 포트를 꺼낸다 —
 *  **다 쓴 판만** 받는다(빈 파일 · 덜 쓴 파일 · 모양이 다른 파일은 null).
 *  ⚠ 크롬은 이 파일을 만든 뒤에 쓴다(한 번에 바꿔 끼우는 쓰기가 아니다) — 있기만 하고 비어 있는 순간이 있다. 실측(2026-12-14 맥미니):
 *   8개를 함께 40번 띄워 촘촘히 읽자 3번 «빈 파일» 을 먼저 봤다. «있다» 만 보고 한 번 읽은 시험은 포트가 "" 가 되어 그 뒤 /json 이
 *   내내 실패했고 «크롬 페이지 대상이 15초 안에 안 섰다» 로 끝났다(md-mermaid-runtime — CI 머지 큐 run 48822372837 · 맥 -P 8 로
 *   48회 중 1회). 같은 줄을 app-ui-focus-runtime · frame-scroll-keep-runtime 도 복사해 들고 있었다.
 * @returns {number | null}
 */
export function parseDevtoolsActivePort(text) {
  const m = /^(\d{1,5})\r?\n\/devtools\/browser\/\S/.exec(String(text ?? ""));
  if (!m) return null;
  const port = Number(m[1]);
  return port >= 1 && port <= 65535 ? port : null;
}

/** 프로필 폴더의 DevToolsActivePort 가 다 쓰일 때까지(상한 timeoutMs — 병렬 시험에선 크롬이 늦게 뜬다) 기다려 포트를 돌려준다. 끝내 못 읽으면 null. */
export async function waitDevtoolsPort(profileDir, { timeoutMs = 30_000, stepMs = 50 } = {}) {
  const pf = path.join(profileDir, "DevToolsActivePort");
  const until = Date.now() + timeoutMs;
  for (;;) {
    let port = null;
    try { port = parseDevtoolsActivePort(readFileSync(pf, "utf8")); } catch (_) { port = null; }
    if (port) return port;
    if (Date.now() >= until) return null;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

/** 예열 페이지가 다 돌았다는 표지 — 페이지 소스에는 둘로 쪼개 두어 스크립트가 돈 뒤의 DOM 에만 이어져 나온다. */
export const WARM_MARK = "LV-CHROME-WARM-OK";
//  시험 페이지들이 처음 건드리는 것을 한 번씩 건드린다 — 크롬은 실행 파일(306MB)을 쪽 단위로 읽어 들이니, 시험이 쓰는 길을 예열이 먼저
//   지나가야 그 쪽이 데워진다: 한글·일본어·이모지·고정폭 글꼴 · 캔버스 · 같은 출처 액자 · 샌드박스 액자(다른 렌더러) · 워커 ·
//   http 받기(네트워크 서비스 — serve 로 싣는다) · localStorage(저장소 서비스) · Intl(ICU) · 타이머·애니메이션 프레임.
const WARM_HTML = `<!doctype html><meta charset="utf-8"><title>warm</title>
<body><h1>예열 — 한글 · English · 日本語 · 😀</h1><pre style="font-family:monospace">mono 0123 가나다</pre>
<canvas id="c" width="80" height="30"></canvas><iframe srcdoc="<p>액자 안 글</p>"></iframe>
<iframe sandbox="allow-scripts" srcdoc="<script>parent.postMessage('sandbox', '*')</script>"></iframe><pre id="out">PENDING</pre>
<script>
const c = document.getElementById("c").getContext("2d"); c.font = "16px sans-serif"; c.fillText("가A😀", 2, 20);
try { localStorage.setItem("warm", new Intl.DateTimeFormat("ko-KR", { dateStyle: "full" }).format(new Date())); } catch (_) {}
const work = [
  fetch(location.href).then((r) => r.text()).catch(() => ""),
  new Promise((r) => { try { const w = new Worker(URL.createObjectURL(new Blob(["postMessage(1)"]))); w.onmessage = r; } catch (_) { r(); } }),
  new Promise((r) => requestAnimationFrame(() => r())),
];
Promise.race([Promise.all(work), new Promise((r) => setTimeout(r, 1500))])
  .then(() => { document.getElementById("out").textContent = "LV-CHROME-" + "WARM-OK"; });
</script></body>`;

/**
 * 크롬을 한 번 띄워 둔다(예열) — 테스트 러너가 브라우저 시험보다 먼저 부른다(run-tests.mjs · test-runner-schedule.mjs usesBrowser).
 *  왜: 갓 뜬 CI 러너에서 **처음 띄우는 크롬 몇 개**는 크롬 실행 파일·라이브러리·글꼴을 디스크에서 처음 읽느라 첫 출력까지만 10~25초
 *   막힌다. 실측(2026-11-19~26 CI 유닛 1,536잡): «30초 안에 결과를 안 냈다» 42건(21잡)이 **전부 그 잡의 1~4번째 크롬**이었다 —
 *   5번째부터는 0건이다. 같은 때 돌던 크롬 아닌 시험은 평소 속도였고, 함께 막힌 크롬들은 같은 μs 에 첫 줄을 찍었다(같은 파일 읽기를
 *   함께 기다렸다). 실패까지 안 가도 첫 크롬 1~4개 가운데 하나가 평소보다 4초 넘게 느린 잡이 42%였다(5~8번째는 2%).
 *   예열이 그 몫을 시험 밖에서 치르면 시험의 크롬은 데워진 채로 뜬다 — 시험의 상한(30초)은 그대로다.
 *  signal — 끊으면 예열 크롬을 죽이고 곧바로 ok=false 로 돌아온다(러너가 중단·첫 실패에서 거둔다).
 * @returns {Promise<{ ok: boolean, ms: number, note: string }>} 던지지 않는다 — 예열이 실패해도 시험은 그대로 돌고 제 상한으로 판정한다.
 */
export async function warmChrome(chrome, { limitMs = 90_000, signal = null } = {}) {
  const t0 = Date.now();
  try {
    const dom = await dumpDom(chrome, { html: WARM_HTML, marker: WARM_MARK, prefix: "chrome-warm-", virtualTimeBudget: 3000, serve: true, timeoutMs: Math.max(1000, limitMs - 10_000), signal });
    const ok = dom.includes(WARM_MARK);
    return { ok, ms: Date.now() - t0, note: ok ? "" : "표지 없이 끝났다" };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, note: String(e?.message ?? e).split("\n")[0] };
  }
}

/**
 * dump 된 DOM 에서 `<pre id="out">` 의 결과 본문을 꺼내 엔티티를 되돌린다.
 *  ⚠ 본문은 `[^<]` 로만 잡는다 — `[\s\S]*?` 로 잡으면 페이지가 결과를 쓰기 전에 덤프됐을 때(본문이 아직 PENDING)
 *   `</pre>` 를 넘어 인라인 스크립트 속 marker 문자열까지 건너가 그 사이 HTML 을 결과로 집는다. 그러면 «결과 없음» 이
 *   JSON 파싱 오류로 둔갑해 원인을 가린다. 텍스트 노드의 `<` 는 직렬화에서 `&lt;` 가 되므로 결과 본문에 `<` 는 없다.
 *  여는 태그에 속성이 붙어도 된다(`<pre id="out" style="…">` — 화면 밖으로 치운 결과 칸). `[^>]*` 는 태그 밖으로 못 나간다.
 * @returns {{ text: string | null, out: string | null }} text = 결과 본문(marker 앞까지) · 못 찾으면 null 이고
 *   out 에 `<pre id="out">` 의 지금 내용(예: "PENDING")을 실어 호출자가 실패 사유로 쓰게 한다.
 */
export function readOut(dom, marker = "ENDRESULT") {
  const esc = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`<pre id="out"[^>]*>([^<]*?)${esc}`).exec(dom);
  if (m) return { text: decodeText(m[1]), out: null };
  const p = /<pre id="out"[^>]*>([^<]*)/.exec(dom);
  return { text: null, out: p ? decodeText(p[1]) : null };
}

function decodeText(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, "\u00a0").replace(/&amp;/g, "&");
}
