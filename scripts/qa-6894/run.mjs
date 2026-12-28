// 팀 온보딩을 가입부터 외부 앱 연결까지 시험용 앱(Lively QA)과 진짜 Chrome 으로 밟고, 화면 전체를 한 번에 찍는다 (#6894 확인용 — 버리는 브랜치에만 있다).
//  진짜: 받은 설치 파일 · 설치 프로그램 · 맥/윈도우 · Chrome · qa.lvly.io.
//  대신한 것: ① 앱이 «브라우저로 열어라» 한 주소를 시험이 쥔 Chrome 에서 연다 ② 확인 창의 단추는 스크립트가 고른다 ③ Claude 는 로그인된 것으로 표시한다(진짜 계정이 아니다)
//   ④ 슬랙 [허용]은 이미 로그인된 밖의 브라우저가 한다. 여기로는 로그인 정보가 오지 않는다.
//  저장소가 공개라 밖으로 나가는 것(주소 · 화면 · 기록)은 모두 열쇠로 묶는다.
import { spawn, spawnSync, execFile, execFileSync, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync, rmSync, linkSync } from "node:fs";
import { createRequire } from "node:module";
import { randomBytes, publicEncrypt, createCipheriv, constants } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

const WIN = process.platform === "win32", OUT = process.env.QA_OUT, TEMP = process.env.RUNNER_TEMP, SITE = "https://qa.lvly.io", LEG = process.env.QA_LEG, RUN = process.env.GITHUB_RUN_ID, OSN = WIN ? "win" : "mac";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") { console.error("버려지는 GitHub 러너에서만 돈다"); process.exit(2); }
const RAW = join(TEMP, "raw"), RELAY = join(OUT, "relay"); for (const d of [OUT, RAW, RELAY]) mkdirSync(d, { recursive: true });
const lines = [], T0 = Date.now(), sec = () => ((Date.now() - T0) / 1000).toFixed(0).padStart(4);
const log = (s) => { lines.push(`[${sec()}초] ${s}`); writeFileSync(join(RAW, "기록.txt"), lines.join("\n")); }, pub = (s) => { console.log(`[${sec()}초] ${s}`); log(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), one = (s) => String(s).replace(/\s+/g, " ").trim();
const until = async (what, ms, f, gap = 300) => { const t = Date.now(); let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() - t > ms) throw new Error(`기다리다 말았다(${ms / 1000}초): ${what}${last ? ` — ${last.message.split("\n")[0]}` : ""}`); await sleep(gap); } };
const clean = (u) => String(u).replace(/([?&](?:code|state|challenge|code_challenge|t|flow|nonce|pid)=)[^&#\s]+/g, "$1…").replace(/ws=[0-9a-f-]{36}/, "ws=<ws>").replace(/(https:\/\/)[a-z0-9-]+(\.qa\.lvly\.io)/g, "$1<ws>$2");
const rows = [], ok = (id, pass, what) => { rows.push({ id, pass: !!pass, what, at: Number(sec()) }); pub(`[${pass ? "통과" : "실패"}] ${id}`); log(`   ${what}`); };

// ── 밖과 주고받기 ──
const lockTo = (pem, buf) => { const k = randomBytes(32), iv = randomBytes(12), c = createCipheriv("aes-256-gcm", k, iv), b = Buffer.concat([c.update(buf), c.final()]); return { k: publicEncrypt({ key: pem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, k).toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), b: b.toString("base64") }; };
const HOST = readFileSync(new URL("./io.pub", import.meta.url)); let askN = 0;
/** 밖으로 주소 하나를 넘긴다(열쇠로 묶어서). 받아 오는 것은 없다. */
function tell(name, data) { const n = ++askN; writeFileSync(join(RELAY, `${n}.json`), JSON.stringify(lockTo(HOST, Buffer.from(JSON.stringify({ name, data }))))); pub(`밖에 넘김 ${n} ${name}`); }

// ── 화면 전체 녹화 ──
const need = createRequire(join(TEMP, "pw", "package.json")), ff = need("ffmpeg-static");
let rec, recOn = false, recAt = 0; const frames = join(TEMP, "frames"); mkdirSync(frames, { recursive: true });
function startRec() {
  recOn = true; recAt = Date.now(); log("녹화 시작");
  if (WIN) { rec = spawn(ff, ["-y", "-f", "gdigrab", "-framerate", "5", "-i", "desktop", "-vf", "scale=1280:-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+frag_keyframe+empty_moov", join(RAW, "rec.mp4")], { stdio: ["pipe", "ignore", "ignore"] }); return; }
  rec = (async () => { while (recOn) { const t = Date.now(); await new Promise((r) => execFile("screencapture", ["-x", "-t", "jpg", join(frames, `${t}.jpg`)], { timeout: 8000 }, () => r())); await sleep(Math.max(30, 400 - (Date.now() - t))); } })();
}
async function stopRec() {
  if (!recOn) return; recOn = false; if (WIN) { try { rec.stdin.write("q"); } catch { /* 꺼졌다 */ } await sleep(4000); return; }
  await rec; const all = readdirSync(frames).filter((x) => x.endsWith(".jpg")).sort(), whole = (x) => { const b = readFileSync(join(frames, x)); return b.length > 2000 && b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9; }, f = all.filter(whole); log(`찍은 화면 ${all.length} 장, 온전한 것 ${f.length} 장`); if (f.length < 2) return;
  //  같은 간격으로 다시 줄 세운다(초당 5장) — 사진 사이가 벌어지면 앞 사진을 한 번 더 놓는다.
  const seq = join(RAW, "..", "seq"); rmSync(seq, { recursive: true, force: true }); mkdirSync(seq, { recursive: true });
  const t0 = parseInt(f[0]), end = parseInt(f.at(-1)) + 600; let k = 0, n = 0;
  for (let t = t0; t < end; t += 200) { while (k + 1 < f.length && parseInt(f[k + 1]) <= t) k++; linkSync(join(frames, f[k]), join(seq, `${String(n++).padStart(6, "0")}.jpg`)); }
  const go = spawnSync(ff, ["-y", "-f", "image2", "-framerate", "5", "-i", join(seq, "%06d.jpg"), "-vf", "scale=1280:-2:out_range=tv", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(RAW, "rec.mp4")], { encoding: "utf8", timeout: 300000 });
  if (go.status === 0) { log(`녹화를 묶었다 — ${n} 장`); return; }
  log(`녹화를 묶지 못했다(${go.status}): ${(go.stderr ?? "").slice(-500)}`); rmSync(join(RAW, "rec.mp4"), { force: true });
  //  밖에서 묶을 수 있게 1초에 한 장씩 줄여 넘긴다.
  for (let q = 0; q < n; q += 5) { try { execFileSync("sips", ["-Z", "1280", "-s", "formatOptions", "60", join(seq, `${String(q).padStart(6, "0")}.jpg`), "--out", join(RAW, `z${String(q).padStart(6, "0")}.jpg`)], { stdio: "ignore", timeout: 10000 }); } catch { /* 한 장은 없어도 된다 */ } }
}
let shotN = 0; function desk(name) { const f = join(RAW, `${String(++shotN).padStart(3, "0")}.jpg`); log(`   사진 ${shotN} ${name}`); try { if (!WIN) execFileSync("screencapture", ["-x", "-t", "jpg", f], { stdio: "ignore", timeout: 15000 }); else execFileSync(ff, ["-y", "-f", "gdigrab", "-i", "desktop", "-frames:v", "1", "-q:v", "5", f], { stdio: "ignore", timeout: 20000 }); } catch { /* 없어도 된다 */ } }
/** 기록 · 사진 · 녹화를 한 덩어리로 묶어 내놓는다(이름과 크기를 적은 머리 + 파일들). */
function handOver() {
  const files = readdirSync(RAW), parts = files.map((x) => readFileSync(join(RAW, x))), head = Buffer.from(JSON.stringify(files.map((x, i) => [x, parts[i].length]))), len = Buffer.alloc(4); len.writeUInt32BE(head.length);
  const j = lockTo(HOST, Buffer.concat([len, head, ...parts])); writeFileSync(join(OUT, "all.bin"), Buffer.from(j.b, "base64")); delete j.b; writeFileSync(join(OUT, "all.json"), JSON.stringify(j));
}

// ── 개발자 도구 줄(앱의 메인) ──
class Wire {
  static async open(url) {
    const w = new Wire(); w.n = 0; w.wait = new Map(); w.ws = new WebSocket(url); await new Promise((yes, no) => { w.ws.onopen = yes; w.ws.onerror = () => no(new Error("붙지 못했다")); setTimeout(() => no(new Error("붙는 데 오래 걸린다")), 5000); });
    w.ws.onmessage = (m) => { const o = JSON.parse(m.data), p = w.wait.get(o.id); if (p) { w.wait.delete(o.id); if (o.error) p[1](new Error(o.error.message)); else p[0](o.result); } };
    w.ws.onclose = () => { w.dead = true; for (const p of w.wait.values()) p[1](new Error("끊겼다")); w.wait.clear(); }; return w;
  }
  send(method, params = {}, ms = 25000) { return new Promise((yes, no) => { const id = ++this.n; this.wait.set(id, [yes, no]); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.wait.delete(id)) no(new Error("답이 없다")); }, ms); }); }
  async eval(expression) { const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, includeCommandLineAPI: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] ?? r.exceptionDetails.text); return r.result.value; }
}
let main;
/** 앱 안의 한 화면 — 메인을 거쳐 읽고 누른다. */
const inApp = (id) => ({ id, eval: (js) => main.eval(`__e.webContents.fromId(${id}).executeJavaScript(${JSON.stringify(js)}, true)`) });
const surfaces = () => main.eval(`__e.webContents.getAllWebContents().filter((w) => !w.isDestroyed()).map((w) => ({ id: w.id, type: w.getType(), url: w.getURL(), title: w.getTitle() }))`);

// ── 브라우저 ──
const { chromium } = need("playwright-core"); let B, C, P; const WHO = { mail: process.env.QA_MAIL, pw: randomBytes(12).toString("base64url") + "7a" };
const RING = `(() => { if (window.__ring) return; window.__ring = (x, y) => { const d = document.createElement("div"); d.style.cssText = "position:fixed;left:" + (x - 22) + "px;top:" + (y - 22) + "px;width:44px;height:44px;border-radius:50%;border:4px solid #ff3c5a;box-sizing:border-box;z-index:2147483647;pointer-events:none"; (document.body || document.documentElement).appendChild(d); setTimeout(() => d.remove(), 750); }; addEventListener("pointerdown", (e) => window.__ring(e.clientX, e.clientY), true); })()`;
const bad = []; function watch(p) { p.on("response", (r) => { if (r.status() >= 500) bad.push(`${sec()}초 ${r.status()} ${clean(r.url()).slice(0, 140)}`); }); p.on("pageerror", (e) => bad.push(`${sec()}초 화면 오류 ${e.message.slice(0, 160)}`)); }
async function openBrowser() { B = await chromium.launch({ channel: "chrome", headless: false, args: ["--lang=ko-KR", "--window-position=0,0", "--window-size=1240,880"] }); C = await B.newContext({ locale: "ko-KR", timezoneId: "Asia/Seoul", viewport: null, acceptDownloads: true }); await C.addInitScript(RING); P = await C.newPage(); watch(P); }
const says = async (p = P) => one(await p.evaluate(() => document.body.innerText));
const see = async (name, p = P) => { log(`브라우저 ${clean(p.url()).slice(0, 130)} «${(await says(p).catch(() => "")).slice(0, 500)}»`); desk(name); };
const tap = async (re, t = 20000, p = P) => { const b = p.getByRole("button", { name: re }).or(p.getByRole("link", { name: re })).first(); await b.waitFor({ state: "visible", timeout: t }); await sleep(700); await b.click(); };

async function getAppWindow(how) { await until("앱 받기 창", 90000, () => /\/get-app/.test(P.url())); await sleep(3000); await see("앱받기창"); const s = await says(); ok("W1", /받기/.test(s), `${how} → 앱 받기 창`); return s; }
async function emailSignup() {
  await P.goto(`${SITE}/signup?from=team`, { waitUntil: "domcontentloaded" }); await sleep(3000); await see("가입창");
  await P.getByText("이메일로 계속하기").first().click(); await sleep(1500); await P.locator('input[type="email"]').first().fill(WHO.mail); await sleep(1500); await see("이메일");
  //  QA 는 메일을 보내지 않는다 — QA 첫 화면이 가입 메일의 링크를 대신한다(#6846).
  await P.goto(`${SITE}/`); const at = 'form[action="/qa/signup"] '; await P.waitForSelector(`${at}input[name="email"]`, { timeout: 20000 }); await P.fill(`${at}input[name="email"]`, WHO.mail); await sleep(900); await P.click(`${at}button[value="team"]`);
  await P.waitForSelector('#suForm input[name="pw"]', { timeout: 30000 }); await P.fill('input[name="pw"]', WHO.pw); await P.fill('input[name="pw2"]', WHO.pw); await P.check('input[name="agree"]'); await sleep(1200); await see("비밀번호");
  await P.click('#suForm button[type="submit"]'); await getAppWindow("이메일로 가입");
}
async function download() {
  await P.reload({ waitUntil: "domcontentloaded" }); await sleep(2500); ok("W1r", /받기/.test(await says()), "새로고침해도 앱 받기 창이 그대로다");
  let pidUrl = ""; P.on("request", (r) => { if (/\/dl\/desktop\//.test(r.url())) pidUrl = r.url(); });
  const name = WIN ? "Windows용 앱 받기" : "Mac용 앱 받기", [d] = await Promise.all([P.waitForEvent("download", { timeout: 90000 }), P.getByText(name).first().click()]);
  await sleep(2500); desk("받는중"); const dir = join(homedir(), "Downloads"), f = join(dir, d.suggestedFilename()); mkdirSync(dir, { recursive: true }); const t = Date.now(); await d.saveAs(f);
  ok("W2", statSync(f).size > 50000, `[${name}] → ${d.suggestedFilename()} ${(statSync(f).size / 1e6).toFixed(1)}MB ${((Date.now() - t) / 1000).toFixed(0)}초`);
  log(`받은 주소: ${clean(pidUrl || d.url())} pid ${/pid=/.test(pidUrl || d.url())}`); await sleep(2500); await see("설치안내"); return { f, url: pidUrl || d.url() };
}

// ── 설치 ──
const LIVELY = join(homedir(), ".lively");
/** 브라우저의 설치 화면이 바뀌는 것을 적는다. */
async function watchInstall(ms) {
  let last = "", lastId = ""; const t = Date.now();
  while (Date.now() - t < ms) {
    const s = await P.evaluate(() => { const v = [...document.querySelectorAll(".ga-step")].find((x) => !x.hidden && x.getBoundingClientRect().height > 0); return v ? v.id + " " + v.innerText.replace(/\s+/g, " ").slice(0, 160) : ""; }).catch(() => "");
    if (s && s !== last) { last = s; log(`설치 화면: ${s}`); const id = s.split(" ")[0]; if (id !== lastId) { lastId = id; await sleep(400); desk(`설치-${id}`); } }
    if (/^gaDone/.test(s)) { ok("I2", true, `설치가 끝나자 브라우저 화면이 저절로 «설치가 끝났어요» 로 바뀌었다(${((Date.now() - t) / 1000).toFixed(0)}초)`); return true; }
    await sleep(700);
  }
  ok("I2", false, `브라우저 화면이 «설치가 끝났어요» 로 바뀌지 않았다 — ${last}`); return false;
}
async function install({ f, url }) {
  if (WIN) { spawn(f, [], { detached: true, stdio: "ignore" }).unref(); await sleep(4000); desk("설치창"); return; }
  //  Chrome 이 받으면 맥이 파일에 받은 주소를 남긴다. Playwright 로 받은 파일에는 없어서 같은 값을 적는다.
  execFileSync("python3", ["-c", "import plistlib,subprocess,sys;subprocess.check_call(['xattr','-wx','com.apple.metadata:kMDItemWhereFroms',plistlib.dumps([sys.argv[2]],fmt=plistlib.FMT_BINARY).hex(),sys.argv[1]])", f, url]);
  execFileSync("open", [f]); const vol = await until("설치 디스크", 60000, () => readdirSync("/Volumes").map((x) => join("/Volumes", x)).find((x) => /Lively/.test(x)), 500); await sleep(3500); desk("설치디스크");
  const a = readdirSync(vol).find((x) => x.endsWith(".app")); log(`디스크 ${vol} 앱 ${a}`); execFileSync("open", [join(vol, a)]); await sleep(2500); desk("설치프로그램");
}
const PIDS = () => {
  if (WIN) return [...execSync('tasklist /FI "IMAGENAME eq Lively QA.exe" /FO CSV /NH', { encoding: "utf8" }).matchAll(/"Lively QA\.exe","(\d+)"/g)].map((m) => +m[1]);
  try { return execFileSync("pgrep", ["-f", "^/Applications/Lively QA.app/Contents/MacOS/Lively QA"], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number); } catch { return []; }
};
const lockAt = () => { const d = join(homedir(), "Library", "Application Support"); return readdirSync(d).filter((x) => /lively/i.test(x)).some((x) => { try { return readdirSync(join(d, x)).includes("SingletonLock"); } catch { return false; } }); };
const HOOK = `(() => { if (globalThis.__o) return "이미"; const e = globalThis.__e = require("electron"); globalThis.__o = []; globalThis.__d = []; globalThis.__n = []; const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1);
  const nav = (k, u, x) => { if (globalThis.__n.length < 600 && /^http/.test(String(u))) globalThis.__n.push(at() + " " + k + " " + String(u) + (x ? " " + x : "")); };
  const hook = (w) => { const T = w.getType() === "webview" ? "웹칸" : "창"; w.on("did-navigate", (q, u, c) => nav(T + " 도착", u, c)); w.on("did-fail-load", (q, c, d, u, m) => { if (m) nav(T + " 실패", u, c + " " + d); }); w.on("render-process-gone", (q, d) => nav(T + " 죽음", w.getURL(), d.reason)); };
  e.webContents.getAllWebContents().forEach(hook); e.app.on("web-contents-created", (q, w) => hook(w)); e.shell.openExternal = async (u) => { globalThis.__o.push(String(u)); };
  const pick = (a) => { const o = a.find((x) => x && typeof x === "object" && (x.message || x.buttons)) || {}, bs = o.buttons || ["확인"]; let i = bs.findIndex((b) => /설치|설정하기|다시 시도|연결|허용|계속|확인|로그인|네/.test(b) && !/취소|나중/.test(b)); if (i < 0) i = o.defaultId ?? 0; globalThis.__d.push([o.title || "", o.message || "", String(o.detail || "").slice(0, 300), bs.join("/"), bs[i]].join(" | ")); return i; };
  e.dialog.showMessageBox = async (...a) => { await new Promise((r) => setTimeout(r, 1500)); return { response: pick(a), checkboxChecked: false }; }; e.dialog.showMessageBoxSync = (...a) => pick(a); return "처음"; })()`;
/** 설치 프로그램이 저절로 연 앱에 붙는다(노드의 디버그 신호). */
async function attach(ms) {
  const t = Date.now(); let first = 0, poked = false;
  while (Date.now() - t < ms) {
    const ps = PIDS();
    if (ps.length) {
      first ||= Date.now();
      if (WIN) { for (const p of ps) { try { process._debugProcess(p); poked = true; } catch { /* 아직이거나 보조 프로세스 */ } } }
      else if (!poked && (lockAt() ? Date.now() - first > 250 : Date.now() - first > 4000)) { process.kill(ps[0], "SIGUSR1"); poked = true; }
      if (poked) try {
        const j = await (await fetch("http://127.0.0.1:9229/json/list", { signal: AbortSignal.timeout(1500) })).json(); main = await Wire.open(j[0].webSocketDebuggerUrl); const how = await until("준비", 15000, () => main.eval(HOOK), 60);
        log(`설치 프로그램이 연 앱에 붙음(${how}) — 앱이 보인 뒤 ${((Date.now() - first) / 1000).toFixed(1)}초`); return true;
      } catch (e) { if (Date.now() - first > 3000) log(`붙기 다시: ${e.message}`); if (Date.now() - first > 45000) return false; }
    }
    await sleep(WIN ? 120 : 60);
  }
  return false;
}
async function restartApp() {
  log("앱을 껐다가 붙을 수 있게 다시 켠다"); for (const p of PIDS()) try { process.kill(p, "SIGKILL"); } catch { /* 꺼졌다 */ } await sleep(2500); for (const x of ["desktop-opened", "desktop-app-window.json"]) rmSync(join(LIVELY, x), { force: true });
  const root = WIN ? join(process.env.LOCALAPPDATA, "Programs") : "", bin = WIN ? readdirSync(root).map((d) => join(root, d, "Lively QA.exe")).find(existsSync) : "/Applications/Lively QA.app/Contents/MacOS/Lively QA";
  spawn(bin, ["--inspect=127.0.0.1:9229"], { stdio: "ignore", detached: !WIN }).unref(); main = await until("앱에 붙기", 90000, async () => Wire.open((await (await fetch("http://127.0.0.1:9229/json/list", { signal: AbortSignal.timeout(3000) })).json())[0].webSocketDebuggerUrl), 50); await until("준비", 20000, () => main.eval(HOOK), 50);
}
const front = () => main.eval(`(() => { const w = __e.BrowserWindow.getAllWindows().filter((x) => x.isVisible()).sort((a, b) => b.getBounds().width - a.getBounds().width)[0]; if (!w) return; ${WIN ? "w.setAlwaysOnTop(true); w.show(); w.focus(); setTimeout(() => w.setAlwaysOnTop(false), 300);" : "__e.app.focus({ steal: true }); w.show(); w.moveTop();"} })()`).catch(() => {});

// ── 앱 안 ──
let seenO = 0, seenD = 0;
async function news() { const o = await main.eval(`__o.slice(${seenO})`), d = await main.eval(`__d.slice(${seenD})`); seenO += o.length; seenD += d.length; for (const x of d) { log(`확인 창: ${one(x)}`); if (/열지 못했습니다/.test(x)) { ok("E1", false, "«라이블리 화면을 열지 못했습니다» 창이 떴다"); desk("오류창순간"); } } return o; }
const LOOK = `(() => { const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 3 && r.height > 3 && s.visibility !== "hidden" && s.opacity !== "0" && r.top < innerHeight && r.bottom > 0; };
  const seen = [], tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let x; (x = tw.nextNode());) { const v = x.nodeValue.trim(); if (!v || !x.parentElement || !vis(x.parentElement)) continue; const g = document.createRange(); g.selectNodeContents(x); const q = g.getClientRects()[0]; if (!q) continue; const h = document.elementFromPoint(q.left + Math.min(q.width / 2, 40), q.top + q.height / 2); if (h && (h === x.parentElement || h.contains(x) || x.parentElement.contains(h))) seen.push(v); }
  const btn = [...document.querySelectorAll('button, a[role="button"], a.btn, a.cnh-tend-go, [role="option"], [role="radio"], input:not([type="hidden"])')].filter(vis).filter((e) => { const r = e.getBoundingClientRect(), h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return h && (h === e || e.contains(h) || h.contains(e)); }).map((e) => (e.innerText || e.getAttribute("aria-label") || e.placeholder || "").replace(/\\s+/g, " ").trim().slice(0, 40) + (e.disabled ? "(꺼짐)" : "") + "<" + String(e.className).split(" ").slice(0, 2).join(".") + ">");
  const cut = [...document.querySelectorAll(".cnh-tend, .cnh-sg, .cnh-team, .cnh-tcard")].filter(vis).filter((e) => e.scrollHeight - e.clientHeight > 4 && getComputedStyle(e).overflowY !== "visible").map((e) => String(e.className).slice(0, 30) + " " + (e.scrollHeight - e.clientHeight));
  return { url: location.hash, text: seen.join(" ").replace(/\\s+/g, " ").trim().slice(0, 1000), btn: btn.slice(0, 60), size: innerWidth + "x" + innerHeight, cut }; })()`;
const press = (w, css, re = ".") => w.eval(`(async () => { ${RING}; const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 3 && r.height > 3; }; const e = [...document.querySelectorAll(${JSON.stringify(css)})].find((x) => vis(x) && !x.disabled && new RegExp(${JSON.stringify(re)}).test((x.innerText || x.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim())); if (!e) return false; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); window.__ring(r.left + r.width / 2, r.top + r.height / 2); await new Promise((k) => setTimeout(k, 450)); e.click(); return true; })()`);
const wsPage = async () => { const s = (await surfaces()).find((x) => x.type === "window" && /^https:\/\/[a-z0-9-]+\.qa\.lvly\.io\/ui\//.test(x.url)); return s ? inApp(s.id) : null; };
async function login() {
  const sg = await until("로그인 창", 60000, async () => { const s = (await surfaces()).find((x) => x.type === "window" && /^file:.*index\.html/.test(x.url)); return s ? inApp(s.id) : null; });
  log(`앱 로그인 창: ${one(await sg.eval("document.body.innerText")).slice(0, 200)}`); desk("앱로그인창"); let url = await until("앱이 여는 주소", 9000, async () => (await news())[0]).catch(() => null);
  if (url) ok("A0", true, "앱을 처음 열자 로그인 확인을 저절로 시작했다");
  else { const how = await sg.eval(`(() => { const v = (i) => { const e = document.getElementById(i); return e && e.getBoundingClientRect().height > 0 ? e : null; }; const e = v("wait-reopen") || v("go-cloud"); if (!e) return ""; e.click(); return e.id; })()`); log(`로그인 주소를 놓쳐 ${how} 를 눌렀다`); url = await until("앱이 여는 주소", 20000, async () => (await news())[0]); }
  await P.bringToFront(); await P.goto(url, { waitUntil: "domcontentloaded" }).catch(() => {}); await sleep(1200); await see("브라우저가앱으로넘김"); await until("브라우저가 앱으로 넘김", 90000, () => P.url().startsWith("http://127.0.0.1:")); await front();
  const t = Date.now(), w = await until("앱의 워크스페이스 창", 150000, wsPage, 500); ok("A1", true, `앱이 브라우저의 로그인을 받아 워크스페이스를 열었다(${((Date.now() - t) / 1000).toFixed(0)}초)`); await sleep(500); await front(); return w;
}
const TOOLS = (process.env.QA_TOOLS || "").split(",").filter(Boolean), CHANNEL = process.env.QA_CHANNEL === "1";
/** Claude 로그인 답만 바꾼다 — 켜기 전에는 그대로 보낸다. 서버와 슬랙은 진짜다. */
const fakeAi = (w) => main.eval(`(async () => { const w = __e.webContents.fromId(${w.id}); globalThis.__fk ??= {}; if (__fk[w.id]) return "이미"; __fk[w.id] = 1; const d = w.debugger; if (!d.isAttached()) d.attach("1.3");
  d.on("message", async (ev, m, q) => { if (m !== "Fetch.requestPaused") return; const id = q.requestId, pass = () => d.sendCommand("Fetch.continueRequest", { requestId: id }).catch(() => {}); if (!globalThis.__aiFake || q.responseStatusCode !== 200) return pass();
    try { const r = await d.sendCommand("Fetch.getResponseBody", { requestId: id }), j = JSON.parse(r.base64Encoded ? Buffer.from(r.body, "base64").toString() : r.body), a = (j.accounts || j.harnesses || []).find((x) => x.key === "claude"); if (!a) return pass(); if (j.accounts) a.loggedIn = true; else { a.connected = true; a.failure = null; a.needed = false; }
      await d.sendCommand("Fetch.fulfillRequest", { requestId: id, responseCode: 200, responseHeaders: [{ name: "content-type", value: "application/json; charset=utf-8" }], body: Buffer.from(JSON.stringify(j)).toString("base64") }); } catch { pass(); } });
  await d.sendCommand("Fetch.enable", { patterns: ["*/api/ui/me/ai-accounts*", "*/api/ui/me/headless*"].map((urlPattern) => ({ urlPattern, requestStage: "Response" })) }); return "됨"; })()`);
async function onboarding(w) {
  log(`Claude 표시 준비: ${await fakeAi(w).catch((e) => e.message)}`);
  let last = "", n = 0, moved = Date.now(), stage = "", reloaded = false, toolAt = 0, toolStep = 0, ended = false; const pressed = {}, end = Date.now() + Number(process.env.QA_MAX_MIN || 35) * 60000, did = {};
  const hit = async (k, max, css, re) => { if ((pressed[k] ?? 0) >= max) return false; if (await press(w, css, re)) { pressed[k] = (pressed[k] ?? 0) + 1; log(`누름: ${k}`); return true; } return false; };
  const mark = (id, what) => { if (!did[id]) { did[id] = Date.now(); ok(id, true, what); } };
  while (Date.now() < end) {
    let s; try { s = await w.eval(LOOK); } catch { const again = await wsPage().catch(() => null); if (again) { w = again; await fakeAi(w).catch(() => {}); } await sleep(800); continue; }
    const sig = s.text.replace(/\d+/g, "#").slice(0, 600) + s.btn.join(); const spot = s.text.replace(/\d+/g, "#").slice(0, 110); if (spot !== did.spot) { did.spot = spot; did.spotAt = Date.now(); } if (Date.now() - did.spotAt > 6 * 60000) { ok("F0", false, `6분 동안 같은 단계에서 바뀌지 않아 그만둔다 — ${s.text.slice(0, 200)}`); desk("멈춤"); break; }
    if (sig !== last) { last = sig; moved = Date.now(); if (++n <= 160) { log(`화면 ${n} ${s.size} ${s.url} «${s.text.slice(0, 600)}» 단추: ${s.btn.slice(0, 24).join(" · ")}${s.cut.length ? ` ★넘침 ${s.cut.join(",")}` : ""}`); await sleep(500); desk(`앱-${n}`); } }
    for (const u of await news().catch(() => [])) {
      log(`앱이 브라우저로 연 주소: ${clean(u).slice(0, 200)}`);
      if (/slack/.test(u) && !did.S2) {
        mark("S1", "앱이 슬랙 로그인 화면을 브라우저로 열었다"); tell("slack", { url: u }); await P.bringToFront(); await P.goto(u, { waitUntil: "domcontentloaded" }).catch(() => {}); await sleep(5000); await see("브라우저의슬랙"); did.S2 = 1; await front();
      } else if (/claude\.ai|claude\.com|anthropic/.test(u) && !did.AI) {
        mark("AI", "앱이 Claude 로그인 화면을 브라우저로 열었다"); await P.bringToFront(); await P.goto(u, { waitUntil: "domcontentloaded" }).catch(() => {}); await sleep(5000); await see("브라우저의Claude"); await front();
        await sleep(3000); await main.eval("globalThis.__aiFake = true"); log("여기부터 Claude 는 로그인된 것으로 표시한다");
      } else { const p = await C.newPage(); await p.goto(u, { waitUntil: "domcontentloaded" }).catch(() => {}); await sleep(4000); await see("브라우저로연화면", p); await p.close(); await front(); }
    }
    if (s.btn.some((b) => /계속/.test(b)) && /사원증|입사/.test(s.text)) mark("F1", "입사 카드가 떴다");
    if (/@Lively/.test(s.text) && s.btn.some((b) => /슬랙 열기/.test(b))) {
      mark("F2", "끝 화면"); await sleep(2500); await w.eval("location.reload()").catch(() => {}); await sleep(6000); const z = await until("새로고침 뒤 화면", 60000, async () => { const x = await w.eval(LOOK); return x.text.length > 20 ? x : null; }); log(`끝 화면 새로고침: «${z.text.slice(0, 200)}»`); desk("끝새로고침"); ok("R2", /@Lively/.test(z.text), "끝 화면에서 새로고침해도 그 화면이다");
      await hit("홈으로", 1, '[data-act="home"]', "."); await sleep(6000); const h = await w.eval(LOOK).catch(() => ({ text: "" })); log(`홈: «${h.text.slice(0, 600)}»`); desk("홈"); ended = true; break;
    }
    if (/리브가 쓸 도구/.test(s.text)) {   // 도구 고르기
      if (!did.T0) {
        await sleep(1500); await hit("더 보기", 1, ".cnh-ttl-more", "더 보기"); await sleep(800); const all = await w.eval(`[...document.querySelectorAll(".cnh-ttl-c")].map((b) => [b.dataset.key, b.dataset.state, b.innerText.replace(/\\s+/g, " ").trim()].join(" | "))`);
        log("도구 목록:\n   " + all.join("\n   ")); desk("도구목록"); mark("T0", `도구 ${all.length}개가 보인다`);
      }
      if (stage === "tools" && /AI 계정을 확인하지 못했습니다/.test(s.text)) { ok("T1", false, "도구 연결이 시작되지 않고 고르기로 돌아왔다 — Claude 를 꾸민 로그인이라 서버가 AI 계정을 찾지 못했다"); desk("도구연결안됨"); stage = ""; }
      const left = TOOLS.filter((k) => !did["골랐다" + k]);
      if (left.length) { for (const k of left) { did["골랐다" + k] = 1; log(`도구 고름 ${k}: ${await press(w, `.cnh-ttl-c[data-key="${k}"]`)}`); await sleep(700); } desk("도구고름"); if (await hit("연결하기", 1, '.cnh-tend-go[data-act="next"]', ".")) { toolAt = Date.now(); stage = "tools"; await sleep(2500); continue; } }
      if (await hit("도구 건너뛰기", 3, ".cnh-tend-skip", ".")) { await sleep(2500); continue; }
    }
    if (/리브를 어디서 알게/.test(s.text)) { if (stage === "tools") { mark("T9", "고른 도구의 차례가 끝나고 설문으로 돌아왔다"); stage = ""; } await sleep(1200); await hit("설문", 2, ".cnh-tsv-o", "링크드인"); await sleep(2500); continue; }
    if (/슬랙 채널을 골라/.test(s.text)) { mark("C1", "채널 고르기 화면"); if (CHANNEL && await hit("채널 고름", 1, ".cnh-tpk-r", ".")) { await sleep(1500); desk("채널고름"); await hit("채널 계속", 1, '.cnh-tend-go[data-act="next"]', "."); } else await hit("채널 건너뛰기", 3, ".cnh-tend-skip", "."); await sleep(2500); continue; }
    if (did.F1 && await hit("계속", 2, ".cnh-tcard .cnh-tend-go", "계속")) { await sleep(2500); continue; }
    if (stage === "tools") {   // 앱을 잇는 중 — 앱 안 웹 칸에 뜬 것을 적고, 로그인이 필요한 데서 멈춰 보다가 건너뛴다
      for (const g of (await surfaces()).filter((x) => x.type === "webview")) { const k = g.id + clean(g.url).split("?")[0]; if (!did[k]) { did[k] = 1; log(`앱 안 웹 칸 ${g.id}: ${clean(g.url).slice(0, 200)} «${g.title}»`); await sleep(2500); desk("웹칸"); log(`   웹 칸의 글: ${one(await inApp(g.id).eval("document.body ? document.body.innerText : ''").catch((e) => e.message)).slice(0, 300)}`); toolStep = Date.now(); } }
      if (!reloaded && process.env.QA_RELOAD === "1" && toolStep && Date.now() - toolStep > 15000) { reloaded = true; log("연결하다가 새로고침한다"); await w.eval("location.reload()").catch(() => {}); await sleep(8000); const z = await w.eval(LOOK).catch(() => ({ text: "" })); log(`새로고침 뒤: «${z.text.slice(0, 300)}»`); desk("연결중새로고침"); continue; }
      if (await hit("알겠어요", 3, "button", "^알겠어요")) { await sleep(2000); continue; }
      if (/어느 .*계정|어떤 .*계정으로/.test(s.text) && await hit("Claude 로 잇기", 4, "button", "^Claude")) { await sleep(2500); continue; }
      if (Date.now() - toolAt > 5 * 60000 || (toolStep && Date.now() - Math.max(toolStep, moved) > 45000)) { desk("건너뛰기전"); if (await hit("앱 건너뛰기", 12, "button", "건너뛰기")) { toolAt = Date.now(); toolStep = 0; await sleep(3500); continue; } if (Date.now() - toolAt > 6 * 60000) { ok("T8", false, "앱을 건너뛸 단추를 찾지 못했다"); break; } }
    }
    else if (await hit("초대하기", 2, "button", "^초대하기")) { await sleep(2500); continue; }
    else if (await hit("알겠어요", 2, "button", "^알겠어요")) { await sleep(2000); continue; }
    else if (!did.S1 && await hit("슬랙에 추가하기", 2, "button.cnh-sg-go", ".")) { await sleep(2500); continue; }
    else if (process.env.QA_SKIPAI === "1" && did.pick && /로그인해 주세요/.test(s.text) && Date.now() - (did.skip ?? did.pick) > 4000 && await hit("AI 계정 건너뛰기", 4, ".cnh-plan-skip", ".")) { did.skip = Date.now(); desk("AI건너뜀"); await sleep(2500); continue; }
    else if (!did.pick && s.btn.some((b) => /cnh-tpick-c/.test(b))) { await sleep(2500); if (await hit("Claude 고르기", 1, '.cnh-tpick-c[data-ai="claude"]')) did.pick = Date.now(); await sleep(2500); continue; }
    else if (process.env.QA_SKIPAI !== "1" && did.pick && !did.AI && Date.now() - did.pick > 5000 && await hit("브라우저 열기", 3, "button, a", "브라우저 열기")) { await sleep(3500); continue; }
    if (/리브 초대는 건너뛰었어요/.test(s.text) && !did.said) { did.said = true; log("왼쪽 칸에 «리브 초대는 건너뛰었어요» 가 보인다"); desk("초대건너뜀문구"); }
    if (/리브 초대는 건너뛰었어요/.test(s.text) && !/슬랙에 Lively|브라우저에서 \[허용\]|들어오는 중/.test(s.text)) { ok("F1", false, "리브 초대를 건너뛴 채 끝났다"); break; }
    await sleep(1200);
  }
  if (!ended) ok("F9", false, `끝 화면까지 가지 못했다 — 마지막 화면: ${last.slice(0, 300)}`);
}

// ── 순서 ──
let code = 0;
try {
  await openBrowser(); startRec(); await sleep(1500);
  await emailSignup();
  const got = await download(), joined = attach(7 * 60000); await install(got); const seen = watchInstall(5 * 60000);
  const on = await Promise.race([joined, seen.then(() => sleep(40000)).then(() => null)]); ok("I1", !!on, "설치 프로그램이 앱을 저절로 열었고 그 앱에 붙었다"); if (!on) await restartApp(); await Promise.race([seen, sleep(on ? 6000 : 1)]);
  desk("설치끝"); const w = await login(); await onboarding(w);
} catch (e) {
  ok("E", false, e.message); desk("실패"); code = 1; try { log(`브라우저: ${clean(P.url())} «${(await says()).slice(0, 300)}»`); } catch { /* 못 읽음 */ }
  try { log(`앱 화면들: ${(await surfaces()).map((t) => t.type + " " + clean(t.url).slice(0, 100)).join(" , ")}`); } catch { /* 없음 */ }
}
await sleep(1500); await stopRec().catch((e) => log(`녹화를 묶지 못했다: ${e.message.split("\n")[0]}`));
try { log("앱이 지나간 주소:\n   " + (await main.eval("__n")).map((x) => clean(x).slice(0, 190)).join("\n   ")); } catch { /* 앱이 없다 */ }
log("브라우저의 서버 오류 · 화면 오류:\n   " + bad.slice(0, 80).join("\n   "));
if (process.env.QA_KEEP !== "1") try {   // 이 시험이 만든 계정만 — 사람이 하는 그대로 [계정] 화면에서
  await P.goto(`${SITE}/account`); const q = 'form[action="/account/delete"] '; await P.waitForSelector(`${q}input[name="confirm"]`, { timeout: 20000 }); await P.fill(`${q}input[name="confirm"]`, WHO.mail); await P.click(`${q}button`); await until("탈퇴", 60000, async () => /탈퇴가 완료/.test(await says())); pub("시험 계정 탈퇴 완료");
} catch (e) { pub("탈퇴하지 못했다"); log(e.message.split("\n")[0]); }
writeFileSync(join(RAW, "결과.json"), JSON.stringify({ os: process.platform, leg: LEG, recAt, t0: T0, rows, bad }, null, 1)); pub(`통과 ${rows.filter((r) => r.pass).length} / ${rows.length}`);
try { handOver(); } catch (e) { pub(`묶지 못했다: ${e.message.split("\n")[0].slice(0, 120)}`); }
writeFileSync(join(RELAY, "done"), "1"); process.exit(code || (rows.some((r) => !r.pass) ? 1 : 0));
