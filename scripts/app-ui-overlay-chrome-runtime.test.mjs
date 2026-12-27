#!/usr/bin/env node
// 크게 보기(앱 UI 덮개 · #/full 탭)에서 장표 수정 앱이 바깥 머리줄을 접고 편다 — 진짜 크롬 · 진짜 마우스 · 키 런타임 회귀 테스트 (#6669)
//
// 신고(원준 2026-12-22): 장표 수정 앱을 크게 띄워도 본문이 화면을 다 쓰지 못한다 — 바깥 머리줄(«장표 수정 · 앱 UI · 새 탭에서 열기 · 닫기»)이
//  한 줄을 차지한 채 남는다. 세션의 앱 칸은 lively.ui.chrome({head:false}) 를 받지만(session-app-pane.ts), 크게 보기(openAppUi)는 받을 쪽이
//  없어 인사의 capabilities.chrome 이 false 였고 ui/chrome 은 {ok:false} 로 버려졌다.
// 고친 것: openAppUi 가 제 머리줄이 있다고 선언한 기본 앱(web.own_header — 지금은 장표 수정)의 말만 받는다 — 인사의 chrome 은 true, menu · expand 는 종전대로 false.
//  접은 머리줄은 자리를 내놓고(본문이 화면을 다 쓴다) 위쪽 가장자리에 마우스를 대거나 키보드 초점이 들 때만 본문 위에 뜬다(40-v2.css).
//
// 앱과의 약속(이 시험의 가짜 앱이 그대로 한다 — 워크스페이스의 진짜 앱 판은 건드리지 않는다):
//  · 인사의 capabilities 가 chrome 은 되고 expand 는 없으면(= 이미 크게 뜬 자리) 스스로 «본문만» 으로 들어가 lively.ui.chrome({head:false}) 를 청한다.
//  · 제 종료 단추 · Esc 로 lively.ui.chrome({head:true}) 를 청한다.
//
// 왜 진짜 크롬인가: «머리줄이 자리를 내놓았나 · 가장자리에 마우스를 대면 뜨나 · Esc 가 어느 문서로 가나» 는 배치 · hover · 초점 경로가 정한다.
//  시험하는 코드는 실제 web/v2/app-ui.ts 를 묶은 것 · 실제 40-v2.css 다. 앱 문서는 실제 SDK 런타임이 실린 샌드박스 srcdoc 이다.
//
// 사양의 엣지 표(행마다 장면 하나):
//  C0  다른 앱(받을 쪽 없음)                        → chrome:false · 접어 달라고 해도 {ok:false} · 머리줄이 그대로 한 줄을 차지한다
//  C1  장표 수정 앱의 인사                          → chrome:true · menu:false · expand:false, 스스로 청한 {head:false} 가 {ok:true}
//  C2  접힘                                         → 본문(앱 액자)이 덮개를 다 쓴다 · 머리줄은 안 보인다 · 고정 여백 없음
//      경계: 가장자리 띠는 정확히 4px(손가락 10px)   → 띠의 마지막 줄은 셸 · 그 바로 아래부터 앱의 것
//  C3  앱의 종료 단추 {head:true}                    → 머리줄이 제자리(한 줄)로 돌아온다
//  C4  본문만에서 앱 안 Esc                          → 머리줄이 돌아오고 덮개는 닫히지 않는다(Esc 는 앱의 것)
//  C5  접힌 채 다시 불러옴 · 새 문서가 다시 청함      → 그 사이 머리줄이 한 번도 서지 않는다(깜빡임 없음)
//  C6  접힌 채 다시 불러옴 · 새 문서가 청하지 않음    → 머리줄이 스스로 돌아온다
//  C7  접힌 채 앱 문서가 죽음(오류 · 말 없는 문서)    → 접힌 그대로 · 가장자리에 마우스를 대면 본문 위에 뜬다(본문 크기 그대로) ·
//                                                     떼면 다시 숨는다 · 뜬 닫기로 닫힌다(닫기 뒷일 한 번)
//  C8  접힌 채 키보드                               → Tab 으로 닫기에 초점이 들며 뜬다 · Enter 로 닫힌다
//  C9  새로 둔 것이 빈 경우: 닫힌 덮개의 늦은 타이머  → 접힌 채 닫고 다시 열면 머리줄이 선 채로 선다 · 옛 타이머가 새 덮개의 접힘을 풀지 않는다
//  C10 접힌 채 다른 앱으로 덮개 교체                 → 그 덮개는 머리줄이 선다
//  C11 손가락(hover 없음)                           → 띠가 10px · 그 띠를 짚으면 뜬다
// fail-first(2026-12-22): 고치기 전 트리(SRC_ROOT=<origin/main 을 푼 폴더>)로 돌리면 C0 · C3 · C6 · C10 만 초록이고 나머지 여덟은 빨갛다
//  (인사가 chrome:false 라 가짜 앱이 본문만으로 들어가지 않고, 억지로 청해도 머리줄이 그대로다).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { findChrome, waitDevtoolsPort } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
//  SRC_ROOT — 다른 트리로 묶어 본다(fail-first). 그 폴더엔 web/ 와 public/styles/ 만 있으면 된다
//   (예: git archive <커밋> web public/styles | tar -x -C <폴더>).
const SRC_ROOT = process.env.SRC_ROOT ? path.resolve(process.env.SRC_ROOT) : ROOT;
const chrome = findChrome();
if (!chrome || typeof WebSocket === "undefined") {
  console.log("skip  크롬(또는 WebSocket 전역)이 없어 건너뜁니다(CHROME_BIN 으로 지정) — 크게 보기 머리줄 접기 런타임 검증 미실행");
  process.exit(0);
}

const bundle = (await build({
  stdin: { contents: "export { openAppUi, closeAppUi, reloadAppFrames } from './web/v2/app-ui.ts';", resolveDir: SRC_ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "AUI", write: false, platform: "browser", target: "es2020", logLevel: "silent",
})).outputFiles[0].text;
const CSS = ["01-base.css", "03-components.css", "40-v2.css"].map((f) => readFileSync(path.join(SRC_ROOT, "public/styles", f), "utf8")).join("\n");
const safe = (s) => s.replace(/<\/(script|style)/gi, "<\\/$1");

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8"><style>${safe(CSS)}</style><body>
<script>${safe(bundle)}</script>
<script>window.__closed = 0; window.__msgs = [];
addEventListener('message', function (e) { if (e.data && e.data.__t === 'chrome-test') window.__msgs.push(e.data); });
window.ready = true;</script></body></html>`;
//  가짜 앱 — 위 «앱과의 약속» 그대로. 단추는 뜬 머리줄(약 37px)에 가리지 않는 자리(y 60~90)에 둔다. 본 것은 부모 창에 알린다(관측용).
//   설정(prefs)은 시험이 서버에서 바꾼다: auto=false 면 스스로 들어가지 않는다 · force=true 면 capabilities 와 무관하게 청한다(다른 앱 장면).
const APP_HTML = `<!doctype html><html><body style="margin:0">
<button id="enter" style="position:absolute;left:20px;top:60px;width:120px;height:30px">본문만</button>
<button id="exit" style="position:absolute;left:160px;top:60px;width:120px;height:30px">종료</button>
<script>
var L = window.lively, bodyOnly = false;
function say(o) { o.__t = 'chrome-test'; parent.postMessage(o, '*'); }
function enter() { bodyOnly = true; return L.ui.chrome({ head: false }).then(function (r) { say({ ev: 'chrome', head: false, ok: r && r.ok }); }); }
function exit() { bodyOnly = false; return L.ui.chrome({ head: true }).then(function (r) { say({ ev: 'chrome', head: true, ok: r && r.ok }); }); }
L.ready.then(function (r) {
  var caps = (r && r.capabilities) || {};
  return L.prefs.get().then(function (p) {
    say({ ev: 'ready', caps: { chrome: caps.chrome, menu: caps.menu, expand: caps.expand } });
    if (p.force || (caps.chrome && !caps.expand && p.auto !== false)) enter();
  });
});
document.getElementById('enter').onclick = enter;
document.getElementById('exit').onclick = exit;
addEventListener('keydown', function (e) { if (e.key === 'Escape' && bodyOnly) exit(); });
</script></body></html>`;
const PREFS = { "deck-edit": {}, memo: { force: true } };

const srv = http.createServer((q, r) => {
  const u = new URL(q.url, "http://x");
  const json = (o) => { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify(o)); };
  if (u.pathname === "/p.html") { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return r.end(PAGE); }
  const m = /^\/api\/ui\/apps\/([^/]+)\/(ui|prefs)$/.exec(u.pathname);
  if (m && m[2] === "ui") return json({ html: APP_HTML, title: m[1], page_key: "main", own_header: m[1] === "deck-edit" });   // 서버가 실어 주는 매니페스트의 선언(web.own_header)
  if (m && m[2] === "prefs") return json({ prefs: PREFS[m[1]] || {} });
  r.writeHead(404, { "content-type": "application/json" }); r.end("{}");
});
await new Promise((res) => srv.listen(0, "127.0.0.1", res));
const origin = "http://127.0.0.1:" + srv.address().port;

const dir = mkdtempSync(path.join(tmpdir(), "appui-chrome-"));
const child = spawn(chrome, [
  "--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  // ⚠ 맥에서 새 프로필 크롬이 «키체인» 모달을 사람 화면에 띄우지 않게(headless-chrome.mjs 와 같은 이유)
  "--use-mock-keychain", "--password-store=basic", "--disable-background-networking", "--disable-component-update",
  "--disable-sync", "--disable-default-apps", "--disable-extensions", "--mute-audio", "--disable-breakpad",
  //  마우스가 있는 화면으로 띄운다 — 마우스 장치가 없는 러너(리눅스 CI)의 헤드리스 크롬은 (hover: none) 이라 가장자리 띠가 10px 로 선다
  //   (CI 실측 2026-12-22 · CDP 의 setEmulatedMedia 는 hover 를 바꾸지 못했다). HOVER_NONE=1 이면 거꾸로 손가락 화면으로 띄운다(이 스위치가 먹는지 재는 용).
  //   그래도 C2 는 그 화면이 실제로 고른 쪽(4px · 10px)의 경계를 잰다 — 스위치가 안 먹는 크롬에서도 거짓 빨강이 나지 않게.
  process.env.HOVER_NONE === "1"
    ? "--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"
    : "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
  `--user-data-dir=${path.join(dir, "profile")}`, "--remote-debugging-port=0", "--window-size=1000,800", "about:blank",
], { env: { ...process.env, HOME: dir }, stdio: ["ignore", "ignore", "ignore"] });

let pass = 0, fail = 0;
//  장면 단언은 멈추지 않고 센다 — fail-first 에서 빨간 줄이 다 보이게. 관측 장치(assert)는 곧바로 멈춘다.
const ok = (cond, name, info) => { if (cond) { pass++; console.log(`ok  ${name}  ${JSON.stringify(info)}`); } else { fail++; console.error(`FAIL  ${name}  ${JSON.stringify(info)}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null;
try {
  const port = await waitDevtoolsPort(path.join(dir, "profile"));
  assert.ok(port, "크롬 디버깅 포트가 30초 안에 안 열렸다");
  let targets = [];
  for (let i = 0; i < 150 && !targets.some((t) => t.type === "page"); i++) {
    targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => []);
    if (!targets.some((t) => t.type === "page")) await sleep(100);
  }
  ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const cdp = (method, params = {}) => new Promise((res) => { const i = ++seq; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
  const until = async (fn, pred, ms = 5000) => { const t0 = Date.now(); let v; do { v = await fn(); if (pred(v)) return v; await sleep(60); } while (Date.now() - t0 < ms); return v; };
  const move = (x, y) => cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const click = async (x, y) => {
    await move(x, y);
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  const KEYS = { Escape: [27, undefined], Tab: [9, undefined], Enter: [13, "\r"] };
  const key = async (k) => {
    const [vk, text] = KEYS[k];
    await cdp("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: k, code: k, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: vk });
    await sleep(120);
  };
  //  지금 배치 — 덮개(.v2-appui-ov) 기준. shown = 머리줄이 한 줄을 차지하고 서 있다 · full = 앱 액자가 덮개를 다 쓴다 ·
  //   floated = 접힌 머리줄이 본문 위에 다 내려와 보인다 · tucked = 접힌 머리줄이 안 보이고 가장자리 띠(strip px)만 걸친다.
  //   inStrip · belowStrip = 띠의 마지막 줄 · 그 바로 아래를 누가 받나(띠의 경계) · noHover = 이 화면이 손가락 화면인가.
  const STATE = `(() => { const ov = document.querySelector('.v2-appui-ov'), box = document.querySelector('.v2-appui'), h = document.querySelector('.v2-appui-h'), f = document.querySelector('iframe.v2-appui-frame');
    if (!ov || !box || !h || !f) return { overlay: !!ov, closed: window.__closed, msgs: window.__msgs.slice() };
    const o = ov.getBoundingClientRect(), hb = h.getBoundingClientRect(), fb = f.getBoundingClientRect(), cs = getComputedStyle(h);
    const R = Math.round, opacity = Number(cs.opacity), a = document.activeElement;
    const who = (y) => { const e = document.elementFromPoint(300, o.top + y); return !e ? null : e === f ? 'app' : h.contains(e) ? 'head' : e.tagName; };
    const head = { top: R(hb.top - o.top), bottom: R(hb.bottom - o.top), opacity, pos: cs.position }, frame = { top: R(fb.top - o.top), height: R(fb.height), ovHeight: R(o.height) };
    const full = frame.top === 0 && frame.height === frame.ovHeight;
    return { overlay: true, closed: window.__closed, msgs: window.__msgs.slice(), headless: box.classList.contains('v2-appui--headless'), head, frame, full,
      shown: head.pos !== 'absolute' && opacity === 1 && head.top === 0 && head.bottom > 20 && frame.top === head.bottom && frame.top + frame.height === frame.ovHeight,
      floated: full && head.pos === 'absolute' && opacity === 1 && head.top === 0 && head.bottom > 20,
      tucked: full && head.pos === 'absolute' && opacity === 0 && head.bottom <= 10, strip: head.bottom,
      noHover: matchMedia('(hover: none)').matches, inStrip: who(head.bottom - 1), belowStrip: who(head.bottom), active: a === ov ? 'overlay' : a ? ((a.textContent || '').trim() || a.tagName) : null }; })()`;
  const st = () => ev(STATE);
  const brief = (s) => ({ headless: s.headless, head: s.head, frame: s.frame, strip: s.strip, noHover: s.noHover, inStrip: s.inStrip, belowStrip: s.belowStrip, active: s.active, closed: s.closed });
  const readyN = (s) => s.msgs.filter((m) => m.ev === "ready").length;
  const load = async () => {
    await cdp("Page.navigate", { url: `${origin}/p.html` });
    assert.equal(await until(() => ev("window.ready === true"), (v) => v === true), true, "시험 페이지가 안 섰다");
  };
  const open = async (app) => {
    const before = readyN(await st());
    const r = await ev(`AUI.openAppUi(${JSON.stringify(app)}, { title: ${JSON.stringify(app)}, onClose: () => { window.__closed++; } })`);
    assert.equal(r, true, "openAppUi 가 덮개를 못 열었다(관측 장치 고장)");
    const s = await until(st, (x) => x.overlay && readyN(x) > before, 5000);
    assert.ok(readyN(s) > before, "가짜 앱이 인사하지 않았다(관측 장치 고장)");
    return s;
  };
  /** 앱 액자 안의 단추를 진짜 마우스로 누른다(자리는 가짜 앱의 고정 배치 — enter x 80 · exit x 220, y 75). 눌렸다는 것은 앱의 알림 수로 확인한다.
   *  막 선 액자(다른 렌더러)는 누름이 잠깐 부모로 갈 수 있어 세 번까지 다시 누른다(두 단추 모두 거듭 눌러도 같은 말을 한다). */
  const pressInApp = async (which) => {
    const count = (x) => x.msgs.filter((m) => m.ev === "chrome").length;
    const n = count(await st());
    let s = null;
    for (let i = 0; i < 3; i++) {
      const p = await ev(`(() => { const b = document.querySelector('iframe.v2-appui-frame').getBoundingClientRect(); return { x: b.left + ${which === "enter" ? 80 : 220}, y: b.top + 75 }; })()`);
      await click(p.x, p.y);
      s = await until(st, (x) => count(x) > n, 1200);
      if (count(s) > n) return;
    }
    assert.fail(`앱 안의 ${which} 단추가 눌리지 않았다(관측 장치 고장)`);
  };
  /** 마우스를 머리줄에서 뗀다. ⚠ CDP 의 마우스는 부모 문서 → 다른 렌더러의 액자(샌드박스 srcdoc)로 넘어갈 때 부모에 «나갔다» 를 만들어 주지 않는다
   *  (진짜 마우스는 브라우저가 만들어 준다) — 액자 안으로 옮기면 부모의 :hover 가 그대로 남는다(실측 2026-12-22). 그래서 창 밖으로 뗀다. */
  const leave = () => move(300, -20);
  const closeBtn = () => ev(`(() => { const x = [...document.querySelectorAll('.v2-appui-h button')].find((y) => (y.textContent || '').trim() === '닫기'); if (!x) return null; const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await cdp("Page.enable");
  await load();

  // C0 — 다른 앱: 억지로 청해도(force) 받을 쪽이 없다
  const a0 = await open("memo");
  const a1 = await until(st, (s) => s.msgs.some((m) => m.ev === "chrome"), 3000);
  ok(a0.msgs.find((m) => m.ev === "ready").caps.chrome === false && a1.msgs.find((m) => m.ev === "chrome")?.ok === false && a1.shown && !a1.headless,
    "C0 다른 앱은 chrome:false · 접어 달라고 해도 {ok:false} · 머리줄이 그대로 선다", { caps: a0.msgs[0]?.caps, reply: a1.msgs.find((m) => m.ev === "chrome"), ...brief(a1) });
  await ev("AUI.closeAppUi(); window.__closed = 0; window.__msgs = []");

  // C1 · C2 — 장표 수정 앱: 인사 · 스스로 본문만
  const s0 = await open("deck-edit");
  const caps = s0.msgs.find((m) => m.ev === "ready").caps;
  const s1 = await until(st, (s) => s.tucked, 3000);
  ok(caps.chrome === true && caps.menu === false && caps.expand === false && s1.msgs.find((m) => m.ev === "chrome")?.ok === true,
    "C1 장표 수정 앱의 인사는 chrome:true · menu:false · expand:false, 스스로 청한 {head:false} 가 {ok:true}", { caps, reply: s1.msgs.find((m) => m.ev === "chrome") });
  ok(s1.headless && s1.tucked && s1.full && s1.strip === (s1.noHover ? 10 : 4) && s1.inStrip === "head" && s1.belowStrip === "app",
    "C2 접히면 본문이 덮개를 다 쓴다 — 머리줄은 안 보이고 가장자리 띠는 정확히 4px(손가락 화면 10px) · 그 바로 아래부터 앱", brief(s1));

  // C3 — 앱의 종료 단추
  await pressInApp("exit");
  const s2 = await until(st, (s) => s.shown, 3000);
  ok(!s2.headless && s2.shown && s2.overlay && s2.closed === 0, "C3 앱의 종료 단추 → 머리줄이 제자리(한 줄)로 돌아온다", brief(s2));

  // C4 — 다시 본문만 → 앱 안에서 Esc(초점은 방금 누른 앱 문서에 있다)
  await pressInApp("enter");
  const s3 = await until(st, (s) => s.tucked, 3000);
  await key("Escape");
  const s4 = await until(st, (s) => s.shown, 3000);
  ok(s3.tucked && s4.shown && !s4.headless && s4.overlay && s4.closed === 0, "C4 본문만에서 Esc → 머리줄이 돌아오고 덮개는 닫히지 않는다", { entered: s3.tucked, ...brief(s4) });

  // C5 — 접힌 채 다시 불러옴: 새 문서가 다시 청한다 → 그 사이 머리줄이 한 번도 서지 않는다
  await pressInApp("enter");
  await until(st, (s) => s.tucked, 3000);
  const n5 = readyN(await st());
  await ev("AUI.reloadAppFrames('deck-edit')");
  let everShown = false, s5 = null;
  for (const t0 = Date.now(); Date.now() - t0 < 1500;) { s5 = await st(); if (!s5.headless) everShown = true; await sleep(40); }
  ok(readyN(s5) === n5 + 1 && !everShown && s5.tucked, "C5 접힌 채 다시 불러와도 새 문서가 다시 청하면 머리줄이 한 번도 서지 않는다", { reloaded: readyN(s5) - n5, everShown, ...brief(s5) });

  // C6 — 새 문서가 다시 청하지 않는다 → 스스로 돌아온다
  PREFS["deck-edit"] = { auto: false };
  await ev("AUI.reloadAppFrames('deck-edit')");
  const s6 = await until(st, (s) => readyN(s) === n5 + 2 && s.shown, 4000);
  ok(readyN(s6) === n5 + 2 && s6.shown && !s6.headless, "C6 새 문서가 다시 청하지 않으면 머리줄이 스스로 돌아온다", brief(s6));

  // C7 — 접힌 채 앱 문서가 죽었다(말 없는 문서) → 가장자리에 마우스 → 뜬다 → 떼면 숨는다 → 다시 대고 닫기
  await pressInApp("enter");
  await until(st, (s) => s.tucked, 3000);
  await ev(`document.querySelector('iframe.v2-appui-frame').srcdoc = '<!doctype html><body>죽은 문서</body>'`);
  await sleep(1200);   // 인사가 없으니 되돌리는 타이머도 없다 — 넉넉히 기다려도 접힌 그대로여야 한다
  const s7 = await st();
  await move(300, 3);
  const s8 = await until(st, (s) => s.floated, 3000);
  await leave();
  const s9 = await until(st, (s) => s.tucked, 3000);
  await move(300, 3);
  await until(st, (s) => s.floated, 3000);
  const b = await closeBtn();
  assert.ok(b, "닫기 단추가 없다(관측 장치 고장)");
  await click(b.x, b.y);
  const s10 = await until(st, (s) => !s.overlay, 2000);
  ok(s7.tucked && s8.floated && s8.full && s9.tucked && !s10.overlay && s10.closed === 1,
    "C7 앱 문서가 죽어도 가장자리에 마우스를 대면 머리줄이 본문 위에 뜬다(본문 크기 그대로) · 떼면 숨는다 · 닫기로 닫힌다", { dead: brief(s7), hover: brief(s8), away: s9.tucked, overlay: s10.overlay, closed: s10.closed });

  // C8 — 키보드: 접힌 채 셸에 초점 → Tab → 닫기에 초점이 들며 뜬다 → Enter 로 닫힌다
  PREFS["deck-edit"] = {};
  await ev("window.__closed = 0; window.__msgs = []");
  await leave();
  await open("deck-edit");
  const k0 = await until(st, (s) => s.tucked, 3000);
  await ev("document.querySelector('.v2-appui-ov').focus({ preventScroll: true })");
  await key("Tab");
  const k1 = await until(st, (s) => s.floated, 3000);
  await key("Enter");
  const k2 = await until(st, (s) => !s.overlay, 2000);
  ok(k0.tucked && k1.floated && k1.active === "닫기" && !k2.overlay && k2.closed === 1, "C8 접힌 채 Tab 으로 닫기에 닿는다 — 초점이 들면 뜨고 Enter 로 닫힌다", { tucked: k0.tucked, focus: brief(k1), overlay: k2.overlay, closed: k2.closed });

  // C9 — 접힌 채 닫고 다시 열면 선 채로 선다 · 닫힌 덮개의 늦은 타이머(다시 불러온 직후 닫음)가 새 덮개를 건드리지 않는다
  PREFS["deck-edit"] = { auto: false };
  await ev("window.__msgs = []");
  await open("deck-edit");
  await pressInApp("enter");
  await until(st, (s) => s.tucked, 3000);
  const n9 = readyN(await st());
  await ev("AUI.reloadAppFrames('deck-edit')");
  await until(st, (s) => readyN(s) === n9 + 1, 3000);   // 새 문서가 인사했다 — 되돌리는 타이머(0.7초)가 걸린 바로 그때 닫는다
  await ev("AUI.closeAppUi()");
  const r0 = await open("deck-edit");                    // auto:false — 처음엔 머리줄이 선다
  const r1 = await until(st, (s) => s.shown, 2000);
  await pressInApp("enter");
  const r2 = await until(st, (s) => s.tucked, 3000);
  await sleep(1000);                                      // 닫힌 덮개의 타이머가 지날 때까지
  const r3 = await st();
  ok(r1.shown && !r0.headless && r2.tucked && r3.tucked && r3.headless, "C9 접힌 채 닫고 다시 열면 머리줄이 선 채로 선다 · 닫힌 덮개의 늦은 타이머가 새 덮개의 접힘을 풀지 않는다", { reopened: brief(r1), later: brief(r3) });

  // C10 — 접힌 채 다른 앱을 연다(덮개 교체)
  await ev("window.__msgs = []");
  await open("memo");
  const o1 = await until(st, (s) => s.msgs.some((m) => m.ev === "chrome"), 3000);
  ok(o1.shown && !o1.headless && o1.msgs.find((m) => m.ev === "chrome")?.ok === false, "C10 접힌 채 다른 앱을 열면 그 덮개는 머리줄이 선다", brief(o1));

  // C11 — 손가락(hover 없음): 띠가 10px · 그 띠를 짚으면 뜬다
  await ev("AUI.closeAppUi(); window.__msgs = []");
  PREFS["deck-edit"] = {};
  await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await open("deck-edit");
  const t0 = await until(st, (s) => s.tucked, 3000);
  await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 300, y: 5 }] });
  await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const t1 = await until(st, (s) => s.floated, 3000);
  ok(t0.tucked && t0.noHover && t0.strip === 10 && t0.inStrip === "head" && t0.belowStrip === "app" && t1.floated && t1.full, "C11 손가락 화면은 띠가 10px · 그 띠를 짚으면 머리줄이 뜬다", { strip: t0.strip, tapped: brief(t1) });
} finally {
  try { ws?.close(); } catch (_) { /* noop */ }
  child.kill("SIGKILL");
  srv.close();
  await new Promise((r) => (child.exitCode !== null || child.signalCode !== null ? r() : child.once("close", r)));
  //  크롬 본체만 죽이면 남은 보조 프로세스가 지운 프로필 폴더를 다시 만드는 판이 있었다 — 잠깐 쉬고 지운다(app-ui-focus-runtime 과 같은 까닭).
  await sleep(300);
  for (let i = 0; i < 5; i++) { try { rmSync(dir, { recursive: true, force: true }); break; } catch (_) { await sleep(200); } }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
