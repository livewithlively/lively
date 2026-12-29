// 데스크톱 앱 실동작 검증 (#1541 T2) — **수동 실행**(Electron 이 필요해 루트 테스트 체인엔 안 들어간다).
//   실행:  cd desktop && npm install && node verify-app.mjs
//
// 왜 필요한가: 부팅이 무오류라고 앱이 뜬 게 아니다(창이 안 떠도 무오류다). 원격 디버깅으로 렌더러에 붙어
//  DOM·preload 브리지·격리·IPC 왕복을 **부작용으로** 확인한다. desktop-core.test.mjs 가 못 덮는 마지막 층이다.
//
// 데스크톱 앱이 **실제로 뜨는가** — 부팅 무오류로는 부족하다(창이 안 떠도 무오류다).
//  원격 디버깅으로 렌더러에 붙어 DOM·preload 브리지·IPC 왕복을 직접 확인한다.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const DESKTOP = dirname(fileURLToPath(import.meta.url));
const require = createRequire(DESKTOP + "/package.json");
const electron = require("electron");
// ws 는 레포 루트에 이미 있다(게이트웨이가 쓴다) — 검증 하나 때문에 desktop 에 의존성을 늘리지 않는다.
const WebSocket = createRequire(DESKTOP + "/../package.json")("ws");

const BOX = mkdtempSync(join(tmpdir(), "lively-desktop-probe-"));
let fail = 0;
const chk = (ok, l, d = "") => { console.log(`[${ok ? "PASS" : "FAIL"}] ${l}${d ? "\n        " + d : ""}`); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// LIVELY_HOME 을 빈 폴더로 → '아무것도 설치 안 된 새 PC' 가 되어 앱이 창을 먼저 띄운다(첫 실행 경로).
const p = spawn(electron, [DESKTOP, "--hidden", "--remote-debugging-port=9333"], {
  env: { ...process.env, LIVELY_HOME: BOX, ELECTRON_DISABLE_SECURITY_WARNINGS: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = "";
p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });

let targets = [];
for (let i = 0; i < 40; i++) {
  await sleep(500);
  try {
    const r = await fetch("http://127.0.0.1:9333/json/list");
    if (r.ok) { targets = await r.json(); if (targets.some((t) => t.type === "page")) break; }
  } catch { /* 아직 안 뜸 */ }
}
const page = targets.find((t) => t.type === "page");
chk(!!page, "① 창(렌더러)이 실제로 떴다", page ? `title=${JSON.stringify(page.title)} url=${page.url.split("/").pop()}` : `타깃 ${targets.length}개: ${targets.map((t) => t.type).join(",")}`);
if (!page) { console.log(out.slice(0, 800)); p.kill(); rmSync(BOX, { recursive: true, force: true }); process.exit(2); }

// CDP 로 붙어 평가
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let id = 0;
const pending = new Map();
ws.on("message", (m) => { const o = JSON.parse(m); const cb = pending.get(o.id); if (cb) { pending.delete(o.id); cb(o); } });
const evaluate = (expr) => new Promise((resolve) => {
  const n = ++id;
  pending.set(n, (o) => resolve(o.result?.result?.value ?? o.result?.result?.description ?? null));
  ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true } }));
});

// ⚠ 타깃이 목록에 뜨는 시점 ≠ 문서가 파싱된 시점이다. 안 기다리면 아래 전부가 산발적으로 빨간불이 된다
//  (실제로 첫 실행에서 document.title 이 "" 로 나와 제품 결함으로 오인할 뻔했다).
let ready = "";
for (let i = 0; i < 40; i++) { ready = await evaluate("document.readyState"); if (ready === "complete") break; await sleep(250); }
const title = await evaluate("document.title");
chk(ready === "complete" && title === "라이블리", "② 렌더러 문서가 로드됐다", `readyState=${ready} title=${JSON.stringify(title)}`);

const bridge = await evaluate("Object.keys(window.lively||{}).sort().join(',')");
// preload.cjs 가 노출하는 전부 — 하나 늘면 여기도 는다(늘어난 걸 모르고 지나가지 않게). applyUpdate·cleanupStale 는 종전에
//  빠져 있어 이 검사가 실제와 어긋난 채 실패하고 있었다(#1541 웹 UI 창 작업에서 발견·정정). openApp = 라이블리 화면(웹 UI 창).
const want = ["answer", "applyUpdate", "cancel", "checkUpdate", "cleanupStale", "getState", "onLog", "onProgress", "onState", "openApp", "openExternal",
  "readLog", "retry", "run", "setAppAutoLaunch", "setGateway"].join(",");
chk(bridge === want, "③ preload 브리지가 정확히 그 함수들만 노출한다", `실제=${bridge}`);

const noRaw = await evaluate("typeof window.require + '/' + typeof window.ipcRenderer + '/' + typeof window.process");
chk(noRaw === "undefined/undefined/undefined", "④ ★ 렌더러에 Node·ipcRenderer 원본이 없다(sandbox·contextIsolation)", `require/ipcRenderer/process = ${noRaw}`);

// IPC 왕복 — 메인이 실제로 응답하나(배선 확인). 빈 홈이라 cliFound 는 false 여야 정상.
const st = await evaluate("window.lively.getState().then(r=>JSON.stringify(r.state))");
let parsed = null; try { parsed = JSON.parse(st); } catch { /* */ }
chk(!!parsed && typeof parsed.cliFound === "boolean", "⑤ ★ IPC 왕복이 된다(렌더러 → 메인 → 응답)", st ? String(st).slice(0, 160) : "응답 없음");
chk(parsed?.cliFound === false, "⑥ 빈 홈에서는 'CLI 없음' 으로 판정(추측한 경로를 쓰지 않는다)", `cliFound=${parsed?.cliFound} cliPath=${parsed?.cliPath}`);

const statusText = await evaluate("document.getElementById('status').textContent");
chk(/CLI 없음/.test(String(statusText)), "⑦ 그 상태가 화면에 그려졌다", `status=${JSON.stringify(statusText)}`);
const gwVisible = await evaluate("!document.getElementById('gw-card').classList.contains('hidden')");
chk(gwVisible === true, "⑧ 첫 실행이면 게이트웨이 주소 입력이 먼저 보인다", `gw-card 표시=${gwVisible}`);

// 잘못된 주소를 넣으면 메인이 거부하나(렌더러가 argv 를 못 만든다는 계약의 실측)
const bad = await evaluate("window.lively.setGateway('--token X').then(r=>JSON.stringify(r))");
chk(/형식/.test(String(bad)), "⑨ ★ 렌더러가 준 이상한 주소를 메인이 거부한다", String(bad).slice(0, 140));

// ── T3 마법사 ───────────────────────────────────────────────────────────────
// 입력하는 동안 '무엇을 실행할지' 를 보여준다 — 설치는 원격 코드 실행이라 숨기면 안 된다.
await evaluate("(()=>{const i=document.getElementById('gw'); i.value='https://gw.example'; i.dispatchEvent(new Event('input')); return 1;})()");
const preview = await evaluate("document.getElementById('gw-preview').textContent");
chk(/gw\.example\/cli/.test(String(preview)), "⑩ 실행할 명령을 미리 보여준다", JSON.stringify(preview));

// 거부 사유는 로그가 아니라 **입력칸 옆**에 뜬다(사람이 보는 자리).
await evaluate("(()=>{const i=document.getElementById('gw'); i.value='ftp://nope'; i.dispatchEvent(new Event('input')); document.getElementById('gw-go').click(); return 1;})()");
await sleep(600);
const err = await evaluate("document.getElementById('gw-err').textContent");
chk(/형식/.test(String(err)), "⑪ 잘못된 주소는 입력칸 옆에서 알려준다", JSON.stringify(err));

// 아직 설치 전이면 완료 화면은 뜨지 않는다(앱 열 때마다 "설치 끝" 이 뜨면 소음이다).
const doneHidden = await evaluate("document.getElementById('done-card').classList.contains('hidden')");
chk(doneHidden === true, "⑫ 설치 전엔 완료 화면이 안 뜬다", `done-card hidden=${doneHidden}`);

// ── 갭 해소분 (#1541) — 새로 붙인 표면이 **실제로 그려지는지** ─────────────────
// ⚠ 이 층이 아니면 못 잡는다: 렌더러에서 id 를 하나만 틀려도 renderState 가 TypeError 로 죽어
//  화면 전체가 옛 상태에 굳는데, 빌드·단위테스트는 전부 초록이다.

// 버전은 늘 보인다(제보할 때 첫 질문). 설치 전이라 키트는 '미설치' 여야 정직하다.
const ver = await evaluate("document.getElementById('ver').textContent");
chk(/앱 .+ · 키트 미설치/.test(String(ver)), "⑬ 버전 줄이 앱·키트를 따로 말한다", JSON.stringify(ver));

// 점검·계정은 설치가 끝난 뒤에만 — 설치 전에 '로그아웃' 이 보이면 그건 안내가 아니라 혼란이다.
const toolsHidden = await evaluate("document.getElementById('tools-card').classList.contains('hidden')");
chk(toolsHidden === true, "⑭ 설치 전엔 점검·계정 카드가 안 보인다", `tools-card hidden=${toolsHidden}`);

// 로그 두 축 — 노드 로그 탭으로 바꾸면 파일을 읽어 온다. 아직 노드를 안 켰으니 '없다' 고 말해야 한다
//  (빈 문자열로 두면 사용자는 '읽기 실패' 인지 '아직 없음' 인지 못 가린다).
await evaluate("(()=>{document.getElementById('tab-file').click(); return 1;})()");
await sleep(700);
const note = await evaluate("document.getElementById('filelog-note').textContent");
chk(/아직 로그가 없습니다/.test(String(note)), "⑮ 노드 로그 탭 — 없으면 '없다'고 말한다", JSON.stringify(note));

// 재시도 버튼은 실패했을 때만 — 아무 일도 안 한 지금은 숨어 있어야 한다.
const retryHidden = await evaluate("document.getElementById('retry').classList.contains('hidden')");
chk(retryHidden === true, "⑯ 실패 전엔 '다시 시도' 가 안 보인다", `retry hidden=${retryHidden}`);

// 수동 업데이트 확인 — 개발 실행이라 '확인하지 않는다' 는 사유가 사람 문구로 떠야 한다(토큰 노출 금지).
await evaluate("(()=>{document.getElementById('check-update').click(); return 1;})()");
await sleep(900);
const upd = await evaluate("document.getElementById('upd-note').textContent");
chk(/개발|업데이트/.test(String(upd)) && !/dev-run|no-publish-config/.test(String(upd)),
  "⑰ 업데이트 사유가 기계 토큰이 아니라 사람 문구다", JSON.stringify(upd));

ws.close(); p.kill();
try { rmSync(BOX, { recursive: true, force: true }); } catch { /* */ }
await sleep(300);
console.log(`\n${fail === 0 ? "✓ 앱 뼈대 실동작 확인" : `✗ ${fail}건 실패`}`);
if (out.trim()) console.log("--- electron 로그 ---\n" + out.slice(0, 600));
process.exit(fail === 0 ? 0 : 1);
