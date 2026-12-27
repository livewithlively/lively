// 패키징 산출물 실행 검증 (#1541 T2 · #3938) — 빌드가 만든 앱을 **실제로 띄워** 화면에서 판정한다.
//   cd desktop && npx electron-builder --dir --publish never && node verify-packaged.mjs [앱에 넘길 인자…]
//
// 왜: electron-builder 는 files 글롭이 틀려 **렌더러가 통째로 빠져도 성공으로 끝난다**. 빌드 로그로는 알 수 없어 뜬 앱의
//  화면으로 판정한다. 릴리스(release-desktop.yml)에서는 업로드 앞에서 돌고, 실패하면 그 OS 의 파일이 올라가지 않는다.
//
// ⚠ **Node 내장만 쓴다.** 릴리스 잡은 desktop/ 의 의존성만 깐다 — 종전에는 루트의 `ws` 를 찾다 시작도 못 하고 죽었고,
//  스텝이 continue-on-error 라 넉 달 동안 초록으로 찍혔다(#3938). WebSocket 은 Node 22 부터 내장이다.
// ⚠ 판정이 읽는 값(제목 · getState 의 signin · 버전 칸)은 desktop-core.test.mjs Z7h4 가 앱 소스와 묶어 둔다.
//  앱을 바꿔 거기서 걸리면 아래 judgePackaged 도 함께 고친다.
//
// ⚠ 라이블리를 쓰는 컴퓨터에서는 돌리지 않는다 — 패키지된 앱은 뜨면서 `lively://` 주소를 자기에게 등록한다(main.mjs
//  setAsDefaultProtocolClient). 돌렸으면 설치된 앱을 한 번 다시 켜야 등록이 돌아온다. 홈과 프로필은 임시 폴더라 섞이지 않는다.
//
// 끝값: 0 = 전부 통과 · 1 = 앱이 안 뜨거나 판정 실패 · 2 = 잴 수 없음(산출물 없음 · Node 가 낮음). 1 과 2 모두 릴리스를 막는다.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 빌드 폴더(release/)에서 패키지된 앱의 실행 파일을 찾는다 — 없으면 null. 폴더 이름은 OS · 아키텍처마다 다르다. */
export function findPackagedApp(releaseDir) {
  if (!existsSync(releaseDir)) return null;
  for (const d of readdirSync(releaseDir)) {
    for (const rel of [["Lively.app", "Contents", "MacOS", "Lively"], ["Lively.exe"], ["lively-desktop"]]) {
      const bin = join(releaseDir, d, ...rel);
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

/** 뜬 앱의 로그인 창에서 읽은 값(FACTS)을 판정한다. **순수** — 못 읽은 값은 실패다(통과로 접지 않는다). */
export function judgePackaged(facts, version) {
  const f = facts || {};
  const signin = f.signin || {};
  return [
    { id: "html", ok: f.title === "라이블리", label: "렌더러 HTML 이 들어 있다", got: f.title },
    { id: "css", ok: !!f.bg && f.bg !== "rgba(0, 0, 0, 0)", label: "CSS 가 들어 있다", got: f.bg },
    { id: "preload", ok: f.preload === "function", label: "preload 가 들어 있다", got: f.preload },
    { id: "ipc", ok: !!version && !!signin.screen && signin.appVersion === version, label: `메인 프로세스가 답하고, 이번에 만든 판(${version})이다`, got: f.signin },
    { id: "screen", ok: !!version && f.ver === `버전 ${version}`, label: "렌더러가 돌아 화면을 그렸다(버전 칸)", got: f.ver },
  ];
}

// 화면 안에서 도는 글 — 값만 모은다(판정은 위에서).
const FACTS = `(async () => {
  const ver = document.getElementById("ver");
  const st = window.lively && window.lively.getState ? await window.lively.getState() : null;
  return {
    title: document.title,
    bg: getComputedStyle(document.body).backgroundColor,
    preload: typeof (window.lively && window.lively.getState),
    signin: (st && st.signin) || null,
    ver: ver && ver.getClientRects().length ? ver.textContent : "",
  };
})()`;

const WINDOW_MS = 45_000;   // 창이 뜨기까지 — 맥은 창보다 먼저 로그인 셸의 PATH 를 읽는다(두 번, 각각 최대 8초)
const FACTS_MS = 15_000;    // 창이 뜬 뒤 화면이 다 그려지기까지
const LAUNCHES = 3;         // 창이 안 떴거나 화면과 말이 끊겼을 때만 다시 띄운다 — 판정 실패는 다시 하지 않는다
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 화면에 식 하나를 돌려 값을 받는다 — 답이 없으면 던진다(앱이 멈추면 여기서 끝나야 한다). */
function evaluate(url, expression, ms = 10_000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const done = (fn, v) => { clearTimeout(timer); try { ws.close(); } catch { /* 이미 닫힘 */ } fn(v); };
    const timer = setTimeout(() => done(reject, new Error(`화면이 ${ms / 1000}초 동안 답하지 않는다`)), ms);
    ws.onerror = () => done(reject, new Error("화면에 붙지 못했다"));
    ws.onclose = () => done(reject, new Error("화면과의 연결이 끊겼다"));
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
    ws.onmessage = (m) => {
      const o = JSON.parse(m.data);
      if (o.id !== 1) return;
      const err = o.error || (o.result && o.result.exceptionDetails);
      if (err) done(reject, new Error(`화면의 식이 실패했다: ${JSON.stringify(err).slice(0, 300)}`));
      else done(resolve, o.result.result.value);
    };
  });
}

/** 앱을 새 홈 · 새 프로필로 한 번 띄워 값을 읽는다 — { facts } 또는 { error }. 띄운 앱은 돌아가기 전에 끈다. */
async function launchOnce(bin, args, version) {
  const box = mkdtempSync(join(tmpdir(), "lively-pkg-"));
  const profile = join(box, "profile");
  // 프로필을 따로 두는 이유: 이 컴퓨터에 라이블리가 켜져 있으면 «두 번째 실행» 으로 보고 바로 꺼진다.
  // 포트는 앱이 고르게 하고 그 프로필의 파일에서 읽는다 — 정해 둔 포트를 다른 프로그램이 쓰면 남의 화면을 잰다.
  // --hidden: 새 홈이라 «처음 연 앱» 이 된다. 이 인자가 없으면 앱이 로그인을 저절로 시작해 이 컴퓨터의 브라우저를 연다(web-shell.startupLogin).
  const app = spawn(bin, ["--hidden", `--user-data-dir=${profile}`, "--remote-debugging-port=0", ...args], { env: { ...process.env, LIVELY_HOME: box }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "", ended = null;
  app.stdout.on("data", (d) => { log += d; });
  app.stderr.on("data", (d) => { log += d; });
  const gone = new Promise((r) => {
    app.on("error", (e) => { ended = `띄우지 못했다: ${e.message}`; r(); });
    app.on("exit", (code, signal) => { ended = ended || `앱이 스스로 꺼졌다(${signal || code})`; r(); });
  });
  const page = async () => {
    try {
      const port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0].trim();
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3_000) })).json();
      return list.find((x) => x.type === "page") || null;
    } catch { return null; }   // 아직 안 떴다
  };
  try {
    let target = null;
    for (const until = Date.now() + WINDOW_MS; !target && !ended && Date.now() < until; ) { await sleep(300); target = await page(); }
    if (!target) return { error: ended || `${WINDOW_MS / 1000}초 안에 창이 뜨지 않았다`, log };
    let facts = null, error = null;
    for (const until = Date.now() + FACTS_MS; !ended && Date.now() < until; ) {
      try { facts = await evaluate(target.webSocketDebuggerUrl, FACTS); error = null; } catch (e) { error = e.message; }
      if (facts && judgePackaged(facts, version).every((c) => c.ok)) break;
      await sleep(300);
    }
    return facts ? { facts, log } : { error: ended || error || "화면에서 값을 읽지 못했다", log };
  } finally {
    app.kill();
    await Promise.race([gone, sleep(5_000)]);
    if (!ended) app.kill("SIGKILL");
    try { rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 윈도우는 막 꺼진 앱이 파일을 잠깐 쥔다 — 임시 폴더라 남아도 된다 */ }
  }
}

// ⚠ 두 경로를 다 풀어서 견준다 — import.meta.url 은 링크가 풀린 경로이고 argv[1] 은 부른 그대로라, 그냥 견주면 링크 너머로
//  불렀을 때 아무것도 안 하고 0 으로 끝난다(릴리스에서는 «통과»).
if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  const here = dirname(fileURLToPath(import.meta.url));
  const cannot = (why) => { console.error(`::error::실행 검증을 할 수 없다 — ${why}`); process.exit(2); };
  if (typeof WebSocket !== "function") cannot(`Node 22 이상이어야 한다(지금 ${process.version})`);
  const bin = findPackagedApp(join(here, "release"));
  if (!bin) cannot("release/ 에 패키지된 앱이 없다. 먼저: npx electron-builder --dir --publish never");
  const { version } = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));

  let run = null;
  for (let i = 1; i <= LAUNCHES; i++) {
    const t0 = Date.now();
    run = await launchOnce(bin, process.argv.slice(2), version);
    console.log(`띄우기 ${i}/${LAUNCHES} — ${run.facts ? "창이 떴다" : run.error} (${((Date.now() - t0) / 1000).toFixed(1)}초)`);
    if (run.facts) { if (i > 1) console.log(`::warning::패키지된 앱이 ${i}번째에야 떴다 — 앞의 실패 까닭은 이 스텝의 로그에 있다`); break; }
  }
  const checks = run.facts ? judgePackaged(run.facts, version) : [{ ok: false, label: "앱이 뜬다", got: run.error }];
  for (const c of checks) console.log(`[${c.ok ? "PASS" : "FAIL"}] ${c.label}${c.ok ? "" : `  받은 값: ${JSON.stringify(c.got)}`}`);
  const bad = checks.filter((c) => !c.ok);
  if (bad.length) {
    if (run.log.trim()) console.log(`--- 앱 로그 ---\n${run.log.slice(-2000)}`);
    console.error(`::error::패키지된 앱이 제대로 뜨지 않는다 — ${bad.map((c) => c.label).join(" · ")}`);
  } else console.log(`✓ 패키지된 앱이 뜬다 (${version} · ${process.platform})`);
  process.exit(bad.length ? 1 : 0);
}
