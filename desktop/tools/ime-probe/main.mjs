// 웹 칸 입력기 연결 하네스 (#6595) — Electron 판을 바꾸기 전에 «사람이 웹 칸의 글 칸을 눌렀을 때 맥 입력기 연결이 있는가» 를 잰다.
//  돌리는 법은 run.sh 머리말. 결과로 desktop/main/electron-pin.mjs 의 표(ELECTRON_IME_MEASURED)를 고친다.
//
//  구성: 셸 창 + <webview> + 빌드된 실제 초점 지킴이(public/app/v2/browser-focus-guard.js) + 실제 keeper(desktop/main/browser-surface.mjs) +
//        실제 게스트 preload(desktop/preload/surface-login.cjs) + 읽기 전용 탐침(probe.mm — 맥 화면의 입력 종류 · inputContext 유무).
//  사람 입력은 셸 webContents 디버거의 Input.dispatchMouseEvent · dispatchKeyEvent 로 흉내 낸다 — 진짜 마우스처럼 셸의 입력 라우터를 지나
//   게스트로 가고 브라우저 쪽 초점을 옮긴다. ⚠ 키는 맥 입력기를 거치지 않는다 — 이 하네스는 «한글이 실제로 흩어지는가» 가 아니라
//   «입력기 연결(inputContext)이 있는가» 를 잰다. 화면이 잠겨 있어도(창이 key 가 아니어도) 돈다.
//
//  --seq 단계: hs 사람이 셸 입력칸 누름 · ga|gb|gc 사람이 게스트 칸 누름 · Aa|Ab|Ac AI 누르기(지킴 안) · Ua|Ub|Uc AI 누르기(지킴 없이) ·
//   Fa|Fb|Fc 페이지 스크립트가 그 칸에 초점(자동 초점 흉내) · Tx AI 글 넣기 · At AI 의 Tab(붙들기 안) · E1|E0 초점 흉내 켬(실제 keeper)|끔 ·
//   H1|H0 웹 칸을 안 보임|보임으로 · k<글자> 사람 키 · w<ms> 기다림.
//  판정(종료 코드): 마지막 g* 단계 뒤 입력 종류가 0(없음)이면 1, 아니면 0.
import { app, BrowserWindow, contentTracing } from "electron";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..");
const arg = (k, d) => { const m = process.argv.find((a) => a.startsWith(`--${k}=`)); return m ? m.slice(k.length + 3) : d; };
const SEQ = arg("seq", "").split(",").filter(Boolean);
const OUT = arg("out", "");
const TRACE = arg("trace", "");     // 주면 Chromium «ime» 추적(TextInputManager::UpdateTextInputState)을 그 파일에 남긴다
const PROBE = arg("probe", "");     // run.sh 가 지은 probe.node 자리
const GUARD = path.join(REPO, "public/app/v2/browser-focus-guard.js");
if (!fs.existsSync(GUARD)) { console.error("빌드된 지킴이가 없습니다 — 레포 뿌리에서 npm run build:web"); app.exit(2); }
const { createFocusKeeper, WEBVIEW_FORCED_PREFS, OCCLUDED_WINDOW_SWITCH, FOCUS_EMULATION_COMMAND } = await import(pathToFileURL(path.join(REPO, "desktop/main/browser-surface.mjs")).href);
const probe = createRequire(import.meta.url)(PROBE);
app.commandLine.appendSwitch(OCCLUDED_WINDOW_SWITCH);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [];
function finish(code) {
  const lastHuman = [...rows].reverse().find((r) => /^g[abc]$/.test(r.step));
  const tit = lastHuman ? lastHuman.native.textInputType : null;
  const verdict = tit === null ? "no-human-click" : tit === 0 ? "broken" : "ok";
  const result = { electron: process.versions.electron, chrome: process.versions.chrome, seq: SEQ.join(","), verdict, rows };
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(result, null, 1));
  console.log(`\nElectron ${result.electron} (Chromium ${result.chrome})  seq=${result.seq}`);
  console.log("  단계   | 셸 초점 | 게스트 초점(hasFocus) | 사람 글 | 게스트 a | 입력 종류 | inputContext");
  for (const r of rows) console.log(`  ${String(r.step).padEnd(6)} | ${String(r.shell.active).padEnd(6)} | ${String(r.guest.active).padEnd(5)} (${r.guest.hasFocus}) | ${JSON.stringify(r.shell.human)} | ${JSON.stringify(r.guest.a)} | ${r.native.textInputType} | ${r.native.hasInputContext}`);
  console.log(`  판정: ${verdict}${verdict === "broken" ? " — 사람이 누른 글 칸에 입력기 연결이 없다" : ""}`);
  app.exit(code ?? (verdict === "broken" ? 1 : 0));
}
setTimeout(() => { console.error("시간 초과(60초)"); finish(2); }, 60_000);

const guardJs = fs.readFileSync(GUARD);
const srv = http.createServer((req, res) => {
  const u = req.url.split("?")[0];
  const html = (body) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(body); };
  if (u === "/guard.js") { res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }); res.end(guardJs); }
  //  게스트는 다른 출처(localhost)로 — 셸(127.0.0.1)과 갈라 둔다.
  else if (u === "/shell.html") html(fs.readFileSync(path.join(HERE, "shell.html"), "utf8").replace("__GUEST__", `http://localhost:${srv.address().port}/guest.html`));
  else if (u === "/guest.html") html(fs.readFileSync(path.join(HERE, "guest.html")));
  else { res.writeHead(404); res.end(); }
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));

//  ⚠ ESM 메인의 최상위에서 app.whenReady() 를 await 하면 ready 가 영영 오지 않는다 — then 으로 잇는다.
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 600, x: 60, y: 60, show: false, title: "ime-probe", webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true } });
  let guest = null;
  //  앱의 will-attach-webview 와 같은 강제(main.mjs) — preload 는 로그인 감지 하나.
  win.webContents.on("will-attach-webview", (_e, webPreferences) => {
    delete webPreferences.preload; delete webPreferences.preloadURL;
    Object.assign(webPreferences, WEBVIEW_FORCED_PREFS);
    webPreferences.preload = path.join(REPO, "desktop/preload/surface-login.cjs");
    webPreferences.partition = "ime-probe-surface";
  });
  win.webContents.on("did-attach-webview", (_e, wc) => { guest = wc; });
  await win.loadURL(`http://127.0.0.1:${srv.address().port}/shell.html`);
  win.show(); win.focus();
  for (let i = 0; i < 100 && !(guest && !guest.isLoading() && guest.getURL().includes("guest.html")); i++) await sleep(100);
  await sleep(500);

  const sh = (code) => win.webContents.executeJavaScript(code, true);
  const dbg = win.webContents.debugger;
  dbg.attach("1.3");
  const humanClick = async (x, y) => {
    await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  const humanKey = async (ch) => {
    const vk = ch.toUpperCase().charCodeAt(0);
    await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: ch, code: "Key" + ch.toUpperCase(), text: ch, unmodifiedText: ch, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: ch, code: "Key" + ch.toUpperCase(), windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  const snap = async (step, extra = {}) => {
    const p = JSON.parse(probe.state());
    const v = p.views[0] || {};
    rows.push({ step, ...extra, shell: await sh("__state()"), guest: await guest.executeJavaScript("__gstate()", true),
      native: { textInputType: v.textInputType, hasInputContext: v.hasInputContext, windowKey: v.key, firstResponder: v.firstResponder, appActive: p.appActive, inputSource: p.inputSource } });
  };
  const GX = { a: [170, 35], b: [170, 95], c: [170, 170] };   // 게스트 안 좌표
  const WV = [0, 100];                                         // 셸 안 webview 자리
  const keeper = createFocusKeeper();

  try {
    if (TRACE) await contentTracing.startRecording({ included_categories: ["ime"] });
    await snap("처음");
    for (const st of SEQ) {
      const extra = {};
      if (st === "hs") await humanClick(100, 40);
      else if (/^g[abc]$/.test(st)) await humanClick(WV[0] + GX[st[1]][0], WV[1] + GX[st[1]][1]);
      else if (/^[AU][abc]$/.test(st)) { extra.waited = await sh(`__aiClick(${GX[st[1]][0]}, ${GX[st[1]][1]}, ${st[0] === "A"})`); await sleep(400); }
      else if (/^F[abc]$/.test(st)) await guest.executeJavaScript(`document.getElementById('${st[1].toLowerCase()}').focus(); 0`, false);
      else if (st === "Tx") await sh("__aiType('hello')");
      else if (st === "At") { await sh("__aiTab().then(() => 0)"); await sleep(400); }
      else if (st === "E1") extra.keeper = await keeper(guest);
      else if (st === "E0") await guest.debugger.sendCommand(FOCUS_EMULATION_COMMAND, { enabled: false });
      else if (st === "H1" || st === "H0") await sh(`window.__view = "${st === "H1" ? "hidden" : "shown"}"`);
      else if (/^k.$/.test(st)) await humanKey(st[1]);
      else if (/^w\d+$/.test(st)) await sleep(Number(st.slice(1)));
      else throw new Error("모르는 단계 " + st);
      await sleep(400);
      await snap(st, extra);
    }
    if (TRACE) await contentTracing.stopRecording(TRACE);
    finish();
  } catch (e) { console.error(String((e && e.stack) || e)); finish(2); }
});
