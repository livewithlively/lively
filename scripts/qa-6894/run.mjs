// 팀 온보딩을 가입부터 앱 안까지 배포된 시험용 앱(Lively QA)과 진짜 Chrome 으로 밟고, 화면 전체를 한 번에 찍는다 (#6894 확인용 — 버리는 브랜치에만 있다).
//  진짜: 받은 설치 파일 · 맥 / 윈도우 · Chrome · qa.lvly.io.
//  대신한 것: ① 앱이 «브라우저로 열어라» 한 주소를 받아 시험이 쥔 Chrome 에서 연다 ② AI 계정은 «이 컴퓨터에 Claude 가 이미 로그인돼 있음» 으로 꾸민다(진짜 계정이 아니다)
//   ③ 슬랙 로그인 · 허용은 사람의 로그인이 있는 밖의 브라우저가 한다(주소는 암호로 묶어 넘긴다).
import { spawn, execFile, execFileSync, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { randomBytes, publicEncrypt, createCipheriv, constants } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const WIN = process.platform === "win32", OUT = process.env.QA_OUT, TEMP = process.env.RUNNER_TEMP, SITE = "https://qa.lvly.io", LEG = process.env.QA_LEG, MAIL = process.env.QA_MAIL, RUN = process.env.GITHUB_RUN_ID;
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") { console.error("버려지는 GitHub 러너에서만 돈다"); process.exit(2); }
mkdirSync(OUT, { recursive: true }); mkdirSync(join(OUT, "relay"), { recursive: true });
const hide = (x) => { if (x) console.log(`::add-mask::${x}`); };
const PW = randomBytes(12).toString("base64url") + "7a";
const T0 = Date.now(), log = (s) => console.log(`[${((Date.now() - T0) / 1000).toFixed(0).padStart(4)}초] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), one = (s) => String(s).replace(/\s+/g, " ").trim();
const until = async (what, ms, f, gap = 300) => { const t = Date.now(); let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() - t > ms) throw new Error(`기다리다 말았다(${ms / 1000}초): ${what}${last ? ` — ${last.message.split("\n")[0]}` : ""}`); await sleep(gap); } };
const clean = (u) => String(u).replace(/([?&](?:code|state|challenge|t|flow|nonce)=)[^&#\s]+/g, "$1…").replace(/ws=[0-9a-f-]{36}/, "ws=<ws>").replace(/(https:\/\/)[a-z0-9-]+(\.qa\.lvly\.io)/g, "$1<워크스페이스>$2");
/** 밖으로 넘길 주소 — 공개 저장소의 산출물이라 열쇠로 묶는다. */
function seal(name, text) { const k = randomBytes(32), iv = randomBytes(12), c = createCipheriv("aes-256-gcm", k, iv), b = Buffer.concat([c.update(text, "utf8"), c.final()]);
  writeFileSync(join(OUT, "relay", name), JSON.stringify({ k: publicEncrypt({ key: readFileSync(new URL("./io.pub", import.meta.url)), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, k).toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), b: b.toString("base64") })); }

// ── 화면 전체 녹화 ──
const ff = createRequire(join(TEMP, "pw", "package.json"))("ffmpeg-static");
let rec, recOn = true; const frames = join(TEMP, "frames"); mkdirSync(frames, { recursive: true });
function startRec() {
  if (WIN) { rec = spawn(ff, ["-y", "-f", "gdigrab", "-framerate", "5", "-i", "desktop", "-vf", "scale=1280:-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "31", "-pix_fmt", "yuv420p", "-movflags", "+frag_keyframe+empty_moov", join(OUT, "녹화.mp4")], { stdio: ["pipe", "ignore", "ignore"] }); return; }
  rec = (async () => { while (recOn) { const t = Date.now(); await new Promise((r) => execFile("screencapture", ["-x", "-t", "jpg", join(frames, `${t}.jpg`)], { timeout: 8000 }, () => r())); await sleep(Math.max(30, 450 - (Date.now() - t))); } })();
}
async function stopRec() {
  recOn = false; if (WIN) { try { rec.stdin.write("q"); } catch { /* 꺼졌다 */ } await sleep(4000); return; }
  await rec; const f = readdirSync(frames).filter((x) => x.endsWith(".jpg")).sort(); if (f.length < 2) { log("녹화할 화면이 없다"); return; }
  const L = f.map((x, i) => `file '${join(frames, x)}'\nduration ${(((f[i + 1] ? parseInt(f[i + 1]) : parseInt(x) + 500) - parseInt(x)) / 1000).toFixed(3)}`).join("\n"); writeFileSync(join(frames, "l.txt"), L);
  execFileSync(ff, ["-y", "-f", "concat", "-safe", "0", "-i", join(frames, "l.txt"), "-vf", "scale=1280:-2,fps=5", "-c:v", "libx264", "-preset", "veryfast", "-crf", "31", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(OUT, "녹화.mp4")], { stdio: "ignore" });
}
// 맥에서는 브라우저가 앱을 가린다 — 사람이 앱을 다시 누르는 것과 같게 앱을 앞으로 꺼낸다.
function front() { if (!WIN) { try { execFileSync("open", ["-a", "/Applications/Lively QA.app"]); } catch { log("앱을 앞으로 꺼내지 못함"); } } }
let shotN = 0; function desk(name) { const f = join(OUT, `${String(++shotN).padStart(2, "0")}-${name}.jpg`); try { if (!WIN) execFileSync("screencapture", ["-x", "-t", "jpg", f], { stdio: "ignore", timeout: 15000 }); else execFileSync(ff, ["-y", "-f", "gdigrab", "-i", "desktop", "-frames:v", "1", "-q:v", "4", f], { stdio: "ignore", timeout: 20000 }); } catch { /* 없어도 된다 */ } }

// ── 개발자 도구 줄 ──
class Wire {
  static async open(url) { const w = new Wire(); w.n = 0; w.wait = new Map(); w.ws = new WebSocket(url); await new Promise((ok, no) => { w.ws.onopen = ok; w.ws.onerror = () => no(new Error("붙지 못했다")); });
    w.ws.onmessage = (m) => { const o = JSON.parse(m.data), p = w.wait.get(o.id); if (o.method && w.hear) w.hear(o); if (p) { w.wait.delete(o.id); o.error ? p[1](new Error(o.error.message)) : p[0](o.result); } }; w.ws.onclose = () => { for (const p of w.wait.values()) p[1](new Error("끊겼다")); w.wait.clear(); }; return w; }
  send(method, params = {}, ms = 20000) { return new Promise((ok, no) => { const id = ++this.n; this.wait.set(id, [ok, no]); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.wait.delete(id)) no(new Error("답이 없다")); }, ms); }); }
  async eval(expression, extra = {}) { const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, ...extra }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] ?? r.exceptionDetails.text); return r.result.value; }
  close() { try { this.ws.close(); } catch { /* 닫힘 */ } }
}
const rows = [], ok = (id, pass, what) => { rows.push({ id, pass: !!pass, what }); log(`[${pass ? "통과" : "실패"}] ${id} ${what}`); };

// ── 준비: Claude 가 이미 로그인된 컴퓨터로 꾸민다 ──
function pretendClaude() {
  try { execSync("npm i -g --no-audit --no-fund --silent @anthropic-ai/claude-code", { stdio: "ignore", timeout: 240000 }); } catch (e) { log(`Claude Code 설치 실패: ${e.message.split("\n")[0]}`); }
  const d = join(homedir(), ".claude"), p = ["sk", "ant", ""].join("-"); mkdirSync(d, { recursive: true });
  writeFileSync(join(d, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: p + "oat01-" + "x".repeat(80), refreshToken: p + "ort01-" + "x".repeat(80), expiresAt: Date.now() + 30 * 864e5, scopes: ["user:inference", "user:profile", "user:sessions:claude_code"], subscriptionType: "max" } }), { mode: 0o600 });
  try { log(`꾸민 Claude 로그인: ${one(execSync("claude auth status", { encoding: "utf8", timeout: 30000 })).slice(0, 60)}`); } catch (e) { log(`claude auth status: ${one(e.stdout || e.message).slice(0, 100)}`); }
}

// ── 브라우저 ──
const { chromium } = createRequire(join(TEMP, "pw", "package.json"))("playwright-core");
let B, C, P;
async function openBrowser() { B = await chromium.launch({ channel: "chrome", headless: false, args: ["--lang=ko-KR", "--window-position=0,0", "--window-size=1200,860"] }); C = await B.newContext({ locale: "ko-KR", viewport: null, acceptDownloads: true }); P = await C.newPage(); }
const says = async (p = P) => one(await p.evaluate(() => document.body.innerText));

async function webSignup() {
  await P.goto(`${SITE}/signup?from=team`, { waitUntil: "domcontentloaded" }); await sleep(2500); desk("가입창");
  await P.getByText("이메일로 계속하기").first().click(); await sleep(1500); await P.locator('input[type="email"]').first().fill(MAIL); await sleep(1200); desk("이메일");
  //  QA 는 메일을 보내지 않는다 — QA 첫 화면이 가입 메일의 링크를 대신한다(#6846).
  await P.goto(`${SITE}/`); const at = 'form[action="/qa/signup"] '; await P.waitForSelector(`${at}input[name="email"]`, { timeout: 20000 }); await P.fill(`${at}input[name="email"]`, MAIL); await sleep(600); await P.click(`${at}button[value="team"]`);
  await P.waitForSelector('#suForm input[name="pw"]', { timeout: 30000 }); await P.fill('input[name="pw"]', PW); await P.fill('input[name="pw2"]', PW); await P.check('input[name="agree"]'); await sleep(900); desk("비밀번호");
  await P.click('#suForm button[type="submit"]'); await until("앱 받기 창", 60000, () => /\/get-app\?ws=/.test(P.url())); await sleep(2500); desk("앱받기창");
  ok("W1", /앱을 설치해 주세요/.test(await says()), `이메일로 가입 → 앱 받기 창`);
}
async function download() {
  const name = WIN ? "Windows용 앱 받기" : "Mac용 앱 받기", b = P.getByText(name).first(); const [d] = await Promise.all([P.waitForEvent("download", { timeout: 90000 }), b.click()]);
  await sleep(2500); desk("받는중"); const f = join(TEMP, d.suggestedFilename()); await d.saveAs(f); ok("W2", statSync(f).size > 50000, `[${name}] → ${d.suggestedFilename()} ${(statSync(f).size / 1e6).toFixed(1)}MB`); await sleep(1500); desk("설치안내"); log(`앱 받기 창의 글: ${(await says()).slice(-260)}`); return f;
}
const DIRECT = `https://github.com/livewithlively/lively/releases/download/desktop-qa/${WIN ? "Lively-QA-Setup.exe" : "Lively-QA-universal.dmg"}`;
async function fetchApp() { const f = join(TEMP, DIRECT.split("/").pop()), r = await fetch(DIRECT); writeFileSync(f, Buffer.from(await r.arrayBuffer())); return f; }
const findExe = () => { const root = join(process.env.LOCALAPPDATA, "Programs"); for (const d of existsSync(root) ? readdirSync(root) : []) if (existsSync(join(root, d, "Lively QA.exe"))) return join(root, d, "Lively QA.exe"); return null; };
async function install(f) {
  if (!WIN) {
    const at = "/Volumes/LivelyQA6894"; execFileSync("hdiutil", ["attach", "-readonly", "-mountpoint", at, f], { stdio: "ignore" }); try { execFileSync("open", [at]); } catch { /* 창이 없어도 된다 */ } await sleep(3500); desk("설치창");
    execFileSync("cp", ["-R", join(at, "Lively QA.app"), "/Applications/"]); execFileSync("hdiutil", ["detach", at, "-force"], { stdio: "ignore" });
    let gate = ""; try { gate = one(execSync(`spctl -a -vv "/Applications/Lively QA.app" 2>&1`, { encoding: "utf8" })); } catch (e) { gate = one(e.stdout || e.message); } ok("I1", /accepted/.test(gate), `맥이 이 앱을 받아들이나: ${gate.slice(0, 160)}`);
    return "/Applications/Lively QA.app/Contents/MacOS/Lively QA";
  }
  const t = Date.now(); spawn(f, [], { detached: true, stdio: "ignore" }).unref(); await sleep(4000); desk("설치창"); const exe = await until("설치 끝", 240000, findExe, 1000);
  await until("앱이 저절로 열림", 90000, () => /Lively QA\.exe/.test(execSync("tasklist", { encoding: "utf8" })), 1000).then(() => ok("I1", true, `설치 파일을 연 뒤 ${((Date.now() - t) / 1000).toFixed(0)}초에 앱이 저절로 열렸다`), () => ok("I1", false, "설치 뒤 앱이 저절로 열리지 않았다"));
  await sleep(6000); desk("앱이저절로열림"); try { execSync('taskkill /IM "Lively QA.exe" /T /F', { stdio: "ignore" }); } catch { /* 꺼졌다 */ } await sleep(2500); return exe;
}

// ── 앱 ──
let main, signin, app; const DBG = 9333, INS = 9229;
const pages = async () => (await (await fetch(`http://127.0.0.1:${DBG}/json/list`, { signal: AbortSignal.timeout(4000) })).json()).filter((x) => x.type === "page" || x.type === "webview" || x.type === "iframe");
async function startApp(bin) {
  app = spawn(bin, [`--remote-debugging-port=${DBG}`, `--inspect=127.0.0.1:${INS}`], { stdio: "ignore", detached: !WIN }); app.unref();
  main = await until("앱에 붙기", 90000, async () => Wire.open((await (await fetch(`http://127.0.0.1:${INS}/json/list`, { signal: AbortSignal.timeout(3000) })).json())[0].webSocketDebuggerUrl));
  await until("준비", 20000, () => main.eval(`(() => { const { shell, dialog } = require("electron"); if (globalThis.__o) return true; globalThis.__o = []; globalThis.__d = []; globalThis.__n = [];
    const { app: ap, webContents } = require("electron"), t0 = Date.now(), nav = (k, u, x) => { if (globalThis.__n.length < 200 && /^http/.test(String(u))) globalThis.__n.push(((Date.now() - t0) / 1000).toFixed(1) + " " + k + " " + String(u) + (x ? " " + x : "")); };
    const hook = (w) => { if (w.getType() !== "window") return; w.on("did-start-navigation", (e, u, same, main) => { if (main) nav(same ? "같은화면" : "이동", u); }); w.on("will-redirect", (e, u) => nav("넘김", u)); w.on("did-navigate", (e, u, c) => nav("도착", u, c)); w.on("did-fail-load", (e, c, d, u, main) => { if (main) nav("실패", u, d); }); };
    webContents.getAllWebContents().forEach(hook); ap.on("web-contents-created", (e, w) => hook(w)); shell.openExternal = async (u) => { globalThis.__o.push(String(u)); };
    const pick = (a) => { const o = a.find((x) => x && typeof x === "object" && (x.message || x.buttons)) || {}; const bs = o.buttons || ["확인"]; let i = bs.findIndex((b) => /설치|설정하기|다시 시도|연결|허용|계속|확인|로그인|네/.test(b) && !/취소|나중/.test(b)); if (i < 0) i = o.defaultId ?? 0; globalThis.__d.push([o.title || "", o.message || "", String(o.detail || "").slice(0, 300), bs.join("/"), bs[i]].join(" | ")); return i; };
    dialog.showMessageBox = async (...a) => { await new Promise((r) => setTimeout(r, 1500)); return { response: pick(a), checkboxChecked: false }; }; dialog.showMessageBoxSync = (...a) => pick(a); return true; })()`, { includeCommandLineAPI: true }));
  signin = await until("로그인 창", 90000, async () => { for (const t of await pages()) { const w = await Wire.open(t.webSocketDebuggerUrl); if (await w.eval(`!!document.getElementById("go-cloud")`)) return w; w.close(); } return null; });
}
let seenO = 0, seenD = 0;
async function news() { const o = await main.eval(`globalThis.__o.slice(${seenO})`), d = await main.eval(`globalThis.__d.slice(${seenD})`); seenO += o.length; seenD += d.length; for (const x of d) { log(`확인 창: ${one(x)}`); if (/열지 못했습니다/.test(x)) { ok("E1", false, "첫 입장에서 «라이블리 화면을 열지 못했습니다» 창이 떴다"); desk("오류창순간"); for (const y of await main.eval("globalThis.__n")) console.log("   " + clean(y).slice(0, 190)); } } return o; }
async function wsWindow() { for (const t of await pages()) if (/^https:\/\/[a-z0-9-]+\.qa\.lvly\.io\/ui\//.test(t.url)) return Wire.open(t.webSocketDebuggerUrl); return null; }
async function login() {
  await sleep(2000); desk("앱로그인창"); await signin.eval(`document.getElementById("go-cloud").click()`); const url = await until("앱이 여는 주소", 20000, async () => (await news())[0]); await sleep(1200); desk("앱이기다림");
  if (LEG === "email") { await P.bringToFront(); await P.goto(url, { waitUntil: "domcontentloaded" }).catch(() => {}); await until("브라우저가 앱으로 넘김", 120000, () => P.url().startsWith("http://127.0.0.1:")); }
  else {   // 슬랙으로 가입한 계정 — 그 계정으로 로그인된 밖의 브라우저가 같은 주소를 열고, 돌아온 주소만 이 가지의 파일로 준다
    seal("desktop-login.json", url); log("밖의 브라우저가 로그인을 넘겨주길 기다린다");
    const back = await until("밖에서 온 돌아오는 주소", 9 * 60000, async () => { const r = await fetch(`https://api.github.com/repos/livewithlively/lively/contents/io/${RUN}-${WIN ? "win" : "mac"}.txt?ref=e2e-qa-io/6894`, { headers: { accept: "application/vnd.github.raw", authorization: `Bearer ${process.env.GH_TOKEN}`, "cache-control": "no-cache" } }); return r.ok ? (await r.text()).trim() : null; }, 3000);
    if (!/^http:\/\/127\.0\.0\.1:\d+\/lively-login\?/.test(back)) throw new Error("돌아온 주소의 꼴이 다르다"); await P.bringToFront(); await P.goto(back, { waitUntil: "domcontentloaded" }).catch(() => {});
  }
  await sleep(1500); desk("브라우저가넘김"); const w = await until("앱의 워크스페이스 창", 150000, wsWindow, 1000); ok("A1", true, "앱이 브라우저의 로그인을 넘겨받아 워크스페이스를 열었다"); return w;
}
/** AI 로그인만 꾸민다 — «내 AI 계정» 답에서 Claude 를 로그인됨으로 바꾼다(켜기 전에는 그대로 보낸다). 서버와 슬랙은 진짜다. */
let aiFake = false, faked = 0;
async function fakeAi(w) {
  w.hear = async (o) => { if (o.method !== "Fetch.requestPaused") return; const q = o.params, id = q.requestId, pass = () => w.send("Fetch.continueRequest", { requestId: id }).catch(() => {});
    if (!aiFake || q.responseStatusCode !== 200 || !/\/api\/ui\/me\/(ai-accounts|headless)(\?|$)/.test(q.request.url)) return pass();
    try { const r = await w.send("Fetch.getResponseBody", { requestId: id }), j = JSON.parse(r.base64Encoded ? Buffer.from(r.body, "base64").toString() : r.body), a = (j.accounts || j.harnesses || []).find((x) => x.key === "claude"); if (!a) return pass(); if (j.accounts) a.loggedIn = true; else { a.connected = true; a.failure = null; a.needed = false; } faked++;
      await w.send("Fetch.fulfillRequest", { requestId: id, responseCode: 200, responseHeaders: [{ name: "content-type", value: "application/json; charset=utf-8" }], body: Buffer.from(JSON.stringify(j)).toString("base64") }); } catch { pass(); } };
  await w.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/ui/me/ai-accounts*", requestStage: "Response" }, { urlPattern: "*/api/ui/me/headless*", requestStage: "Response" }] });
}
/** 지금 보이는 글과 단추. */
const LOOK = `(() => { const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 3 && r.height > 3 && s.visibility !== "hidden" && s.opacity !== "0" && r.top < innerHeight && r.bottom > 0; };
  const top = [...document.querySelectorAll('[role="dialog"], dialog[open], .cnh-sheet, .cnh-team, .modal')].filter(vis); const seen = [], tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let x; (x = tw.nextNode());) { const v = x.nodeValue.trim(); if (!v || !x.parentElement || !vis(x.parentElement)) continue; const g = document.createRange(); g.selectNodeContents(x); const q = g.getClientRects()[0]; if (!q) continue; const h = document.elementFromPoint(q.left + Math.min(q.width / 2, 40), q.top + q.height / 2); if (h && (h === x.parentElement || h.contains(x) || x.parentElement.contains(h))) seen.push(v); }
  const text = seen.join(" ").replace(/\\s+/g, " ").trim();
  const btn = [...document.querySelectorAll('button, a[role="button"], [role="option"], [role="radio"]')].filter(vis).filter((e) => { const r = e.getBoundingClientRect(), h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return h && (h === e || e.contains(h) || h.contains(e)); }).map((e) => (e.innerText || e.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 40) + (e.disabled ? "(꺼짐)" : "") + "<" + String(e.className).split(" ").slice(0, 2).join(".") + ">");
  return { url: location.hash, text: text.slice(0, 900), btn: btn.slice(0, 40), dlg: top.length }; })()`;
const press = (w, css, re = ".") => w.eval(`(() => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 3 && r.height > 3; }; const e = [...document.querySelectorAll(${JSON.stringify(css)})].find((x) => vis(x) && !x.disabled && new RegExp(${JSON.stringify(re)}).test((x.innerText || x.getAttribute("aria-label") || "").replace(/\\s+/g, " "))); if (!e) return false; e.scrollIntoView({ block: "center" }); e.click(); return true; })()`);

async function onboarding(w) {
  await fakeAi(w).catch((e) => log(`AI 답을 바꿀 준비를 못 했다: ${e.message}`));
  let last = "", slackAt = 0, doneAt = 0, n = 0, pickAt = 0, aiOpen = 0, moved = Date.now(); const pressed = {}, end = Date.now() + Number(process.env.QA_MAX_MIN || 25) * 60000, hit = async (k, max, css, re) => { if ((pressed[k] ?? 0) >= max) return false; if (await press(w, css, re)) { pressed[k] = (pressed[k] ?? 0) + 1; log(`누름: ${k}`); return true; } return false; };
  while (Date.now() < end) {
    let s; try { s = await w.eval(LOOK); } catch (e) { const again = await wsWindow().catch(() => null); if (again) { w = again; await fakeAi(w).catch(() => {}); } await sleep(1000); continue; }
    const sig = s.text.replace(/\d+/g, "#").slice(0, 500) + s.btn.join(); if (Date.now() - moved > (slackAt && !doneAt ? 13 : 5) * 60000) { ok("F0", false, "화면이 오래 바뀌지 않아 그만둔다"); break; }
    if (sig !== last) { last = sig; moved = Date.now(); if (++n <= 60) { log(`화면 ${n} ${s.url} «${s.text.slice(0, 420)}» 단추: ${s.btn.slice(0, 14).join(" · ")}`); await sleep(700); desk(`앱-${n}`); } }
    for (const u of await news().catch(() => [])) { log(`앱이 브라우저로 연 주소: ${clean(u).slice(0, 160)}`);
      if (/slack/.test(u)) { slackAt ||= Date.now(); seal("slack.json", u); await P.bringToFront(); await P.goto(u, { waitUntil: "domcontentloaded" }).catch(() => {}); await sleep(5000); log(`Chrome 의 슬랙 화면: ${clean(P.url()).slice(0, 110)} «${(await says().catch(() => "")).slice(0, 200)}»`); desk("브라우저의슬랙"); front(); ok("S1", /slack\.com/.test(P.url()), "앱이 슬랙 로그인 화면을 브라우저로 열었다"); }
      else if (/claude\.ai|openai\.com|anthropic|claude\.com/.test(u)) { ok("AI", true, "앱이 AI 로그인 화면을 브라우저로 열었다"); await P.bringToFront(); await P.goto(u, { waitUntil: "domcontentloaded" }).catch(() => {}); await sleep(5000); desk("브라우저의AI로그인"); front(); aiOpen ||= Date.now(); } }
    //  사람이 누를 것만 누른다
    if (/입사했어요/.test(s.text) && !doneAt) { doneAt = Date.now(); ok("F1", true, "입사 카드가 떴다"); await sleep(3000); desk("입사카드"); }
    if (doneAt) { if (await hit("계속", 3, "button", "^계속$")) { await sleep(2500); continue; } if (await hit("설문", 1, "button", "링크드인")) { await sleep(2500); continue; } if (await hit("채널 건너뛰기", 3, "button", "^건너뛰기$")) { await sleep(2500); continue; } if (/@Lively/.test(s.text) || Date.now() - doneAt > 90000) { ok("F2", /@Lively/.test(s.text), "끝 화면"); await sleep(3000); desk("끝"); break; } }
    else if (await hit("초대하기", 2, "button", "^초대하기")) { await sleep(2500); continue; }
    else if (await hit("알겠어요", 2, "button", "^알겠어요")) { await sleep(2000); continue; }
    else if (!slackAt && await hit("슬랙에 추가하기", 2, "button.cnh-sg-go", ".")) { await sleep(3000); continue; }
    else if (!pickAt && await hit("Claude 고르기", 1, '.cnh-tpick-c[data-ai="claude"]')) { pickAt = Date.now(); await sleep(3000); continue; }
    else if (pickAt && !aiOpen && !aiFake && Date.now() - pickAt > 5000 && await hit("브라우저 열기", 2, "button, a", "브라우저 열기")) { await sleep(4000); continue; }
    //  AI 로그인은 이번 확인에서 빼기로 했다(진짜 계정이 필요하다) — 로그인 화면이 열리는 것까지 보고 «로그인됨» 으로 꾸민다
    else if (pickAt && !aiFake && (aiOpen ? Date.now() - aiOpen > 6000 : Date.now() - pickAt > 75000)) { if (!aiOpen) ok("AI", false, "75초 안에 AI 로그인 화면이 브라우저에서 열리지 않았다"); aiFake = true; log("여기부터 Claude 는 로그인된 것으로 꾸민다"); await sleep(1500); continue; }
    if (/리브 초대는 건너뛰었어요/.test(s.text)) { ok("F1", false, "리브 초대를 건너뛴 채 끝났다"); await sleep(2000); return; }
    await sleep(1500);
  }
  if (!doneAt) ok("F1", false, `입사 카드까지 가지 못했다 — 마지막 화면: ${last.slice(0, 300)}`);
}

// ── 순서 ──
let code = 0; startRec();
try {
  pretendClaude(); await openBrowser(); let f; if (LEG === "email") { await until("초대", 15 * 60000, async () => { const r = await fetch(`${SITE}/qa/signup`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", origin: SITE }, body: new URLSearchParams({ email: MAIL, kind: "team" }) }); return /\/signup\?/.test(r.headers.get("location") ?? ""); }, 3000); await webSignup(); f = await download().catch(async (e) => { ok("W2", false, `받기 단추: ${e.message.split("\n")[0]}`); return fetchApp(); }); }
  else { await P.goto(`${SITE}/signup?from=team`).catch(() => {}); f = await fetchApp(); }
  const bin = await install(f); await startApp(bin); const w = await login(); await onboarding(w);
} catch (e) { ok("E", false, e.message); desk("실패"); code = 1; try { log(`브라우저: ${clean(P.url())} «${(await says()).slice(0, 300)}»`); } catch { /* 못 읽음 */ } try { log(`앱 창들: ${(await pages()).map((t) => clean(t.url).slice(0, 90)).join(" , ")}`); } catch { /* 없음 */ } }
if (LEG === "email" && process.env.QA_KEEP !== "1") try {   // 이 시험이 만든 계정만 — 사람이 하는 그대로 [계정] 화면에서
  await P.goto(`${SITE}/account`); const q = 'form[action="/account/delete"] '; await P.waitForSelector(`${q}input[name="confirm"]`, { timeout: 20000 }); await P.fill(`${q}input[name="confirm"]`, MAIL); await P.click(`${q}button`); await until("탈퇴", 40000, async () => /탈퇴가 완료/.test(await says())); log("시험 계정 탈퇴 완료");
} catch (e) { log(`탈퇴하지 못했다: ${e.message.split("\n")[0]}`); }
try { log("앱 창이 지나간 주소:"); for (const x of await main.eval("globalThis.__n")) console.log("   " + clean(x).slice(0, 170)); } catch { /* 앱이 없다 */ }
await sleep(1500); await stopRec().catch((e) => log(`녹화를 묶지 못했다: ${e.message.split("\n")[0]}`));
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ os: process.platform, leg: LEG, rows }, null, 1)); log(`통과 ${rows.filter((r) => r.pass).length} / ${rows.length}`);
writeFileSync(join(OUT, "relay", "done"), "1"); process.exit(code || (rows.some((r) => !r.pass) ? 1 : 0));
