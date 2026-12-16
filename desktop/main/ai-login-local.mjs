// 이 컴퓨터에서 받는 AI 로그인 (#6015, 원준 2026-12-09 «지피티 그 방식으로 바꾸자») — 워크스페이스 화면의 `livelyDesktop.computer.aiLogin`.
//
// ── 왜 ──────────────────────────────────────────────────────────────────────
//  ChatGPT(Codex)를 서버에서 로그인시키는 길은 기기 코드뿐이었다 — 그 길은 ChatGPT 보안 설정에서 따로 켜야 하고(회사 · 학교 계정은
//  관리자만 켠다), 그 화면의 문구에서 사람들이 처음 설정을 멈췄다. Codex 의 기본(브라우저) 로그인은 그 설정이 필요 없지만
//  `127.0.0.1:1455` 로 돌아온다 — 서버에서는 못 받고, **사람의 컴퓨터에서는 그대로 된다.** 그래서 앱이 이 컴퓨터의 Codex 로
//  기본 로그인을 돌리고, 끝나면 결과 파일을 워크스페이스로 올린다(서버 src/terminal/ai-login-import.ts 가 받는다).
//
// ── 규약(ipc-contract IPC_WEB 머리말의 ★ 절을 이 채널에 그대로) ──────────────────
//  ① 페이지가 주는 값은 둘뿐이다 — AI id(허용 목록: codex) · 용도(login | headless). 경로 · 명령 · 주소 · 토큰은 받지 않는다.
//  ② 로그인 결과(토큰)는 **메인 밖으로 나가지 않는다** — 페이지로도, 진행 알림으로도, 로그로도. 메인이 워크스페이스로 직접 올린다.
//     올리는 곳은 지금 화면이 보는 그 워크스페이스다(main 이 정한다 — 페이지가 주소를 주지 못한다).
//  ③ 사람의 확인은 브라우저의 허용 화면이다 — 거기서 허용하지 않으면 아무것도 생기지 않는다. 그래서 로그인 자체엔 네이티브 확인을
//     두지 않는다. **무언가를 까는 일**(이 컴퓨터에 Codex 가 없을 때)은 종전처럼 네이티브 확인 뒤에만 한다(main computerAiLogin).
//  ④ 이 컴퓨터의 평소 Codex 로그인(~/.codex)은 건드리지 않는다 — 따로 된 홈(CODEX_HOME)에서 받고, 끝나면 그 홈을 지운다.
//     같은 로그인 파일을 이 컴퓨터와 서버가 같이 쓰면 한쪽의 갱신이 다른 쪽을 무효화한다(서버 headless-login-flow 머리말).
//
// ── 연결할 때 도구만 까는 길 (#6220, 상민 2026-12-14 «디폴트로 하네스 그냥 깔지 말고, 가져오기에서 클로드 누르면 그때 클로드 코드 깔게») ──
//  `livelyDesktop.computer.aiTool` — 라이블리 설치가 더는 Claude Code 를 저절로 깔지 않는다(CLI installTarget). 대신 가져오기에서 그 AI 의
//  [연결] 을 누르면 «이 PC 에 그 도구가 있게» 만 한다. 로그인은 하지 않는다(Claude 로그인은 종전대로 화면이 서버에서 받는다).
//  페이지가 주는 값은 AI id 하나다(허용 목록: AI_TOOL_ON_CONNECT). 이미 있으면 묻지도 깔지도 않고, 없으면 ③ 처럼 네이티브 확인 뒤에만 깐다.
//
// ⚠ 이 파일엔 Electron 이 없다(spawn · 파일 · fetch · 시계를 주입받는다) — ai-login-local.test.mjs 가 표로 시험한다.
import { join, win32 as pwin, delimiter as pathDelimiter } from "node:path";
import { HARNESS_BIN, extraBinDirs } from "./harness-detect.mjs";

/** 이 길로 로그인하는 AI 와 그 명령 — **기기 코드가 아니다**(`--device-auth` 를 붙이지 않는다). 자격은 파일로 남기게 못박는다(키체인 금지). */
export const AI_LOGIN_LOCAL = Object.freeze({
  codex: Object.freeze({
    args: Object.freeze(["-c", "cli_auth_credentials_store=file", "login"]),
    homeEnv: "CODEX_HOME", file: "auth.json", label: "ChatGPT", tool: "Codex",
  }),
});
export const AI_LOGIN_PURPOSES = Object.freeze(["login", "headless"]);
/** 사람이 브라우저에서 로그인 · 허용하는 시간. 넘으면 멈추고 [다시 시도] 를 준다. */
export const AI_LOGIN_TIMEOUT_MS = 10 * 60_000;
/** 로그인 파일의 상한(바이트) — 서버가 받는 상한과 같다(ai-login-import IMPORT_MAX = 16KB). */
export const AUTH_FILE_MAX = 16 * 1024;
/** 다시 열어 줄 주소는 이 출처만 — CLI 가 찍은 글에서 주운 주소를 아무 데나 열지 않는다. */
export const LOGIN_URL_ORIGIN = "https://auth.openai.com";
/** 서버의 넘겨받기 경로. */
export const IMPORT_PATH = "/api/ui/me/ai-login/import";

const TOKEN_LIKE = /\b(?:sk|rt|lv[a-z]?)[-_][A-Za-z0-9_-]{12,}/g;
const LONG_SECRET = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43,}(?![A-Za-z0-9_-])/g;
//  (#6237 격리 리뷰) 이메일 — claude 는 확인 명령에서 계정 이메일을 낸다. 실패 줄에 섞여도 화면으로 가지 않게 같이 가린다.
const EMAIL_LIKE = /[^\s@<>()"'`]+@[^\s@<>()"'`]+\.[^\s@<>()"'`]+/g;
/** 화면으로 가는 글에서 토큰 꼴 · 이메일을 가린다 — computer-bridge 의 규칙에 OpenAI 꼴(sk- · rt_)과 이메일을 더한 것. */
export const maskLoginText = (s) => String(s || "").replace(TOKEN_LIKE, "(가림)").replace(LONG_SECRET, "(가림)").replace(EMAIL_LIKE, "(가림)");

/**
 * 다리의 입력 — `{ harness, purpose }` 두 칸만 읽는다. 다른 칸이 섞여 와도 결과에 싣지 않는다.
 * @returns {{ok:true, harness:"codex", purpose:"login"|"headless"} | {ok:false, error:string}}
 */
export function parseAiLoginArg(arg) {
  const bad = { ok: false, error: "로그인할 AI 가 올바르지 않습니다." };
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) return bad;
  const { harness, purpose } = arg;
  if (typeof harness !== "string" || !Object.hasOwn(AI_LOGIN_LOCAL, harness)) return bad;
  if (typeof purpose !== "string" || !AI_LOGIN_PURPOSES.includes(purpose)) return bad;
  return { ok: true, harness, purpose };
}

/**
 * (#6220) 연결할 때 도구만 까는 AI — 로그인은 이 컴퓨터가 아니라 화면이 서버에서 받는다. service = 사람이 연결하는 것 · tool = 깔 도구.
 *  Codex 는 여기 없다 — ChatGPT 는 AI_LOGIN_LOCAL 의 길(도구 확인 · 설치 · 브라우저 로그인 · 올리기)이 이미 도구를 깐다.
 */
export const AI_TOOL_ON_CONNECT = Object.freeze({
  claude: Object.freeze({ label: "Claude", tool: "Claude Code" }),
});

/**
 * (#6220) aiTool 다리의 입력 — `{ harness }` 한 칸만 읽는다. 허용 목록(AI_TOOL_ON_CONNECT)의 id 그대로여야 한다(다듬어 받지 않는다).
 * @returns {{ok:true, harness:"claude"} | {ok:false, error:string}}
 */
export function parseAiToolArg(arg) {
  const bad = { ok: false, error: "설치할 AI 도구가 올바르지 않습니다." };
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) return bad;
  const { harness } = arg;
  if (typeof harness !== "string" || !Object.hasOwn(AI_TOOL_ON_CONNECT, harness)) return bad;
  return { ok: true, harness };
}

/**
 * 그 AI 도구의 실행 파일 경로 — 없으면 null. 보는 자리는 harness-detect 와 같다(PATH + 공급사 설치기의 자리).
 *  윈도우는 `.exe` 를 **먼저 전부** 본 뒤에 `.cmd` 를 본다 — npm 심(.cmd)과 공급사 설치(.exe)가 같이 있으면 셸이 필요 없는 쪽을 쓴다.
 */
export function findHarnessBin({ id, exists, env = process.env, home, platform = process.platform }) {
  const bin = HARNESS_BIN[id];
  if (!bin) return null;
  const win = platform === "win32";
  const j = win ? pwin.join : join;
  const sep = win ? ";" : pathDelimiter;
  const dirs = [...String(env.PATH || env.Path || "").split(sep).filter(Boolean), ...extraBinDirs(home, env, platform)];
  for (const ext of win ? [".exe", ".cmd"] : [""]) {
    for (const d of dirs) {
      const p = j(d, bin + ext);
      try { if (exists(p)) return p; } catch { /* 못 읽는 자리 */ }
    }
  }
  return null;
}

/**
 * 어떻게 띄우나 — 인자는 **고정**이다(AI_LOGIN_LOCAL). 윈도우의 `.cmd` 는 셸 없이는 못 띄운다(Node 가 거부한다 — cli-locate 머리말).
 *  그때만 셸을 쓰고 경로를 따옴표로 감싼다. 따옴표 안에서도 풀리는 글자(`%` · `"`)가 든 경로는 띄우지 않는다(null).
 * @returns {{cmd:string, args:string[], shell:boolean} | null}
 */
export function localLoginLaunch({ bin, harness, platform = process.platform }) {
  const spec = AI_LOGIN_LOCAL[harness];
  if (!spec || typeof bin !== "string" || !bin) return null;
  const args = [...spec.args];
  if (platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    if (/["%\r\n]/.test(bin)) return null;
    return { cmd: `"${bin}"`, args, shell: true };
  }
  return { cmd: bin, args, shell: false };
}

/** CLI 가 찍은 글에서 로그인 주소 — 허용한 출처일 때만. 없으면 null. */
export function loginUrlOf(text) {
  for (const m of String(text || "").matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try { const u = new URL(m[0]); if (u.origin === LOGIN_URL_ORIGIN) return u.href; } catch { /* 주소가 아니다 */ }
  }
  return null;
}

/**
 * 받은 로그인 파일을 본다 — 통과하면 **올릴 글**. ChatGPT 계정 로그인(액세스 · 리프레시 토큰)이어야 하고, API 키 칸은 비운다
 *  (브라우저 로그인은 그 칸을 채우려 한다 — 쓰지 않는 키를 올리지 않는다. 서버도 한 번 더 비운다).
 * @param {{ readFile:(p:string)=>string, path:string }} o
 * @returns {{ok:true, auth:string} | {ok:false, error:string}}
 */
export function readLocalAuth({ readFile, path }) {
  const BAD = { ok: false, error: "로그인 결과를 읽지 못했습니다. 다시 시도하세요." };
  let raw;
  try { raw = readFile(path); } catch { return { ok: false, error: "로그인이 끝나지 않았습니다. 브라우저에서 허용을 누른 뒤 다시 시도하세요." }; }
  if (typeof raw !== "string" || !raw.trim()) return BAD;
  if (Buffer.byteLength(raw, "utf8") > AUTH_FILE_MAX) return BAD;
  let v;
  try { v = JSON.parse(raw); } catch { return BAD; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return BAD;
  const t = v.tokens && typeof v.tokens === "object" && !Array.isArray(v.tokens) ? v.tokens : null;
  const has = (k) => !!t && typeof t[k] === "string" && !!t[k].trim();
  if (!has("access_token") || !has("refresh_token")) return { ok: false, error: "ChatGPT 계정 로그인이 아닙니다. ChatGPT 계정으로 다시 로그인하세요." };
  const out = { ...v };
  if ("OPENAI_API_KEY" in out) out.OPENAI_API_KEY = null;
  return { ok: true, auth: JSON.stringify(out) };
}

/**
 * CLI 하나를 띄우고 끝나길 기다린다 — 따로 된 홈의 로그인(runLocalAiLogin) · 이 PC 의 로그인(#6237 runPcAiLogin) · 로그인 확인(pcLoginStatus)이 같이 쓴다.
 *  취소 · 상한이면 띄운 프로세스를 끝낸다. 답: { why: "exit"|"spawn"|"timeout"|"cancelled", code, tail, out } —
 *  tail = stdout · stderr 를 이은 끝 4000자(사유 한 줄 · 주소), out = stdout 만의 끝 4000자(확인 명령의 JSON).
 * @param {{ launch:{cmd:string,args:string[],shell:boolean}, env:object, killEnv?:object, spawn:Function, signal?:AbortSignal,
 *   timeoutMs:number, platform:string, onData?:(tail:string)=>void }} o
 */
function runCliUntilExit(o) {
  return new Promise((resolve) => {
    let child, timer, done = false, tail = "", out = "";
    const finish = (v) => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { o.signal?.removeEventListener?.("abort", onAbort); } catch { /* 없음 */ }
      resolve({ ...v, tail, out });
    };
    //  Windows — `.cmd` 는 cmd.exe 를 거쳐 뜨고 kill() 은 그 cmd.exe 만 끝낸다. 로그인 포트(1455)를 쥔 CLI 가 남으면 다음 로그인이
    //   «포트 사용 중» 으로 실패하고 [다시 시도] 도 같은 자리에서 막힌다 → 띄운 프로세스부터 나무째 끝낸다(taskkill /T /F).
    //   ★ 순서 — 나무째 종료가 **끝난 뒤에** 띄운 프로세스를 직접 끝낸다. 먼저 끝내면 taskkill 이 뿌리(cmd.exe)를 못 찾아 자식이
    //     고아로 남는다(실측 2026-12-09 test-windows: 둘을 같이 부르니 `.cmd` 가 띄운 프로세스가 살아남았다).
    //   그 밖의 OS 는 CLI 가 신호를 받아 자식을 거둔다(실측 codex 0.172.0 — 취소 · 상한 뒤 포트가 비었다).
    const killSelf = () => { try { child?.kill(); } catch { /* 이미 끝났다 */ } };
    const kill = () => {
      if (o.platform === "win32" && Number.isInteger(child?.pid) && child.pid > 0) {
        try {
          const k = o.spawn(winTaskkill(o.killEnv ?? o.env), ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
          if (k && typeof k.on === "function") { k.on("error", killSelf); k.on("close", killSelf); return; }
        } catch { /* 종료 명령을 못 띄웠다 — 아래에서 직접 끝낸다 */ }
      }
      killSelf();
    };
    const onAbort = () => { kill(); finish({ why: "cancelled" }); };
    const onChunk = (d, isOut) => {
      const t = String(d);
      tail = (tail + t).slice(-4000);
      if (isOut) out = (out + t).slice(-4000);
      if (typeof o.onData === "function") { try { o.onData(tail); } catch { /* 알림 실패는 일을 막지 않는다 */ } }
    };
    if (o.signal?.aborted) { finish({ why: "cancelled" }); return; }
    try {
      child = o.spawn(o.launch.cmd, o.launch.args, { env: o.env, stdio: ["ignore", "pipe", "pipe"], shell: o.launch.shell, windowsHide: true });
    } catch { finish({ why: "spawn" }); return; }
    if (!child || typeof child.on !== "function") { finish({ why: "spawn" }); return; }
    child.stdout?.on?.("data", (d) => onChunk(d, true));
    child.stderr?.on?.("data", (d) => onChunk(d, false));
    child.on("error", () => finish({ why: "spawn" }));
    child.on("close", (code) => finish({ why: "exit", code: typeof code === "number" ? code : null }));
    o.signal?.addEventListener?.("abort", onAbort, { once: true });
    timer = setTimeout(() => { kill(); finish({ why: "timeout" }); }, o.timeoutMs);
  });
}

/**
 * 이 컴퓨터에서 로그인 한 번 — 따로 된 홈을 만들고 · CLI 를 띄우고 · 끝나면 파일을 읽고 · **어떤 끝이든 그 홈을 지운다**.
 *  실패 사유: "no-tool"(띄울 수 없다) · "failed"(CLI 가 실패했거나 파일이 없다) · "timeout" · "cancelled".
 * @param {object} o
 * @param {"codex"} o.harness @param {string|null} o.bin  실행 파일(findHarnessBin)
 * @param {string} o.tmpHome  따로 된 홈(없는 새 폴더 — 메인이 정한다)
 * @param {Function} o.spawn @param {(p:string)=>void} o.mkdir @param {(p:string)=>void} o.rm @param {(p:string)=>string} o.readFile
 * @param {object} [o.env] @param {string} [o.platform] @param {number} [o.timeoutMs] @param {AbortSignal} [o.signal]
 * @param {(url:string)=>void} [o.onUrl]  CLI 가 로그인 주소를 찍었다(다시 열기용)
 * @returns {Promise<{ok:true, auth:string} | {ok:false, reason:string, error:string}>}
 */
export async function runLocalAiLogin(o) {
  const spec = AI_LOGIN_LOCAL[o.harness];
  const launch = spec ? localLoginLaunch({ bin: o.bin, harness: o.harness, platform: o.platform }) : null;
  if (!spec || !launch) return { ok: false, reason: "no-tool", error: `${spec ? spec.tool : "AI 도구"}를 이 컴퓨터에서 찾지 못했습니다.` };
  if (typeof o.tmpHome !== "string" || !o.tmpHome) return { ok: false, reason: "failed", error: "로그인을 시작하지 못했습니다." };
  const timeoutMs = Number.isFinite(o.timeoutMs) && o.timeoutMs > 0 ? o.timeoutMs : AI_LOGIN_TIMEOUT_MS;
  const platform = typeof o.platform === "string" && o.platform ? o.platform : process.platform;
  try {
    try { o.mkdir(o.tmpHome); } catch { return { ok: false, reason: "failed", error: "로그인을 시작하지 못했습니다." }; }
    let sawUrl = false;
    const ended = await runCliUntilExit({
      launch, env: { ...(o.env || {}), [spec.homeEnv]: o.tmpHome }, killEnv: o.env, spawn: o.spawn, signal: o.signal, timeoutMs, platform,
      //  주소는 **줄이 끝난 뒤에만** 읽는다 — 조각으로 나뉘어 오면 앞 조각만으로는 잘린 주소다([브라우저 다시 열기] 가 그것을 연다).
      onData: (tail) => {
        if (sawUrl || typeof o.onUrl !== "function") return;
        const u = loginUrlOf(tail.slice(0, tail.lastIndexOf("\n") + 1));
        if (u) { sawUrl = true; try { o.onUrl(u); } catch { /* 알림 실패는 로그인을 막지 않는다 */ } }
      },
    });
    if (ended.why === "cancelled") return { ok: false, reason: "cancelled", error: "취소했습니다." };   // cancelled 표시는 순서(aiLoginFlow)가 붙인다
    if (ended.why === "timeout") return { ok: false, reason: "timeout", error: "로그인을 기다리다 시간이 지났습니다. 다시 시도하세요." };
    if (ended.why === "spawn") return { ok: false, reason: "no-tool", error: `${spec.tool}를 실행하지 못했습니다.` };
    if (ended.code !== 0) {
      //  이 글은 화면(원격 페이지)으로 간다 — 다리의 규약은 «토큰 · 경로 없음» 이다. 임시 홈 · 사용자 홈 경로를 먼저 빼고 토큰 꼴을 가린다.
      const last = maskLoginText(hideLocalPaths(ended.tail, [o.tmpHome, o.env?.HOME, o.env?.USERPROFILE])).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^https?:\/\//.test(l)).pop() || "";
      return { ok: false, reason: "failed", error: `로그인이 끝나지 않았습니다.${last ? ` (${last.slice(0, 160)})` : ""}` };
    }
    const got = readLocalAuth({ readFile: o.readFile, path: join(o.tmpHome, spec.file) });
    return got.ok ? got : { ok: false, reason: "failed", error: got.error };
  } finally {
    try { o.rm(o.tmpHome); } catch { /* 남으면 다음 시작 때 치운다(main) */ }
  }
}

/**
 * 받은 로그인을 워크스페이스로 올린다 — 토큰은 Bearer 로, 로그인 파일은 본문으로. 답의 값은 읽지 않는다(ok 뿐).
 *  실패 사유: "unsupported"(이 서버는 넘겨받지 않는다 — 화면이 종전 길로 옮긴다) · "upload".
 * @param {{ fetchImpl:Function, gateway:string, token:string, harness:string, purpose:string, auth:string }} o
 * @returns {Promise<{ok:true} | {ok:false, reason:"unsupported"|"upload", error:string}>}
 */
export async function uploadAiLogin({ fetchImpl, gateway, token, harness, purpose, auth, signal }) {
  const NET = { ok: false, reason: "upload", error: "서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도하세요." };
  if (typeof token !== "string" || !token || typeof auth !== "string" || !auth) return { ok: false, reason: "upload", error: "로그인 정보를 보내지 못했습니다. 다시 로그인하세요." };
  let root;
  try { const u = new URL(String(gateway || "")); if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme"); root = u.origin; }
  catch { return { ok: false, reason: "upload", error: "워크스페이스 주소가 올바르지 않습니다." }; }
  if (signal?.aborted) return cancelledReply();
  //  상한(30초)과 취소(창이 닫혔다 · 다시 시도) 가운데 먼저 오는 것에 멈춘다.
  const limit = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(30_000) : null;
  const stop = limit && signal && typeof AbortSignal.any === "function" ? AbortSignal.any([limit, signal]) : (signal || limit);
  let res, text;
  try {
    res = await fetchImpl(root + IMPORT_PATH, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ harness, purpose, auth }),
      redirect: "error",   // 본문이 로그인 파일이다 — 서버가 다른 곳으로 넘기면(307 · 308) 따라가 다시 보내지 않는다
      ...(stop ? { signal: stop } : {}),
    });
    text = await res.text();
  } catch { return signal?.aborted ? cancelledReply() : NET; }
  let body = null;
  try { const v = JSON.parse(text); if (v && typeof v === "object" && !Array.isArray(v)) body = v; } catch { /* 비-JSON(프록시 오류 화면 · 구 서버의 404 페이지) */ }
  if (res.status === 200 && body && body.ok === true) return { ok: true };
  //  구 서버(이 경로가 없다 — 404 · 405)와 넘겨받지 않는 서버(409)는 같은 뜻이다: 종전 길로.
  if (res.status === 409 || res.status === 404 || res.status === 405) return { ok: false, reason: "unsupported", error: "이 워크스페이스는 코드로 로그인해야 합니다." };
  if (res.status === 0 || res.status >= 500 && !body) return NET;
  const msg = body && typeof body.error === "string" ? body.error : body && typeof body.message === "string" ? body.message : "";
  //  서버 문장에 우리가 보낸 값이 되돌아오면(그럴 자리는 없다) 싣지 않는다.
  const safe = msg && !msg.includes(auth.slice(0, 24)) ? maskLoginText(msg).slice(0, 200) : "";
  return { ok: false, reason: "upload", error: safe || `로그인을 저장하지 못했습니다. (HTTP ${res.status})` };
}

const cancelledReply = () => ({ ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." });

/** Windows 의 나무째 종료 명령 — PATH 를 믿지 않고 시스템 폴더의 것을 부른다. */
function winTaskkill(env) {
  const root = env && typeof env === "object" ? (env.SystemRoot || env.SYSTEMROOT || env.windir) : "";
  return `${typeof root === "string" && root ? root : "C:\\Windows"}\\System32\\taskkill.exe`;
}

/** 글에서 이 컴퓨터의 경로를 `~` 로 바꾼다 — 긴 것부터(임시 홈은 사용자 홈 아래다). 비었거나 한 글자인 경로는 건드리지 않는다. */
export function hideLocalPaths(text, paths) {
  let t = String(text ?? "");
  const list = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === "string" && p.length > 1).sort((a, b) => b.length - a.length);
  for (const p of list) t = t.split(p).join("~");
  return t;
}

/**
 * 두 대상이 같은 워크스페이스 · 같은 로그인 방식인가(computer-bridge setupTargetOf 의 값).
 *  사람이 브라우저에서 로그인하는 동안(길면 10분) 앱이 보는 곳이 바뀔 수 있다 — 바뀌었으면 올리지 않는다:
 *  회사 서버 방식은 토큰을 **올릴 때** 읽으므로, 그 사이 다른 서버로 옮겼다면 그 서버의 토큰이 처음 주소로 간다.
 */
export function sameLoginTarget(a, b) {
  const ok = (t) => !!t && typeof t === "object" && !t.error && typeof t.mode === "string" && !!t.mode && typeof t.gateway === "string" && !!t.gateway;
  return ok(a) && ok(b) && a.mode === b.mode && a.gateway === b.gateway && (a.workspaceId ?? null) === (b.workspaceId ?? null);
}

/**
 * 도구가 이 컴퓨터에 있게 — 있으면 그대로, 없으면 무엇을 까는지 적어 묻고(네이티브) 깐 뒤 다시 찾는다. 로그인(aiLoginFlow) ·
 *  연결할 때 도구만 까는 길(#6220 main computerAiTool)이 같은 순서를 쓴다.
 *  [취소] 면 깔지 않는다. 깔고도 못 찾으면 no-tool(설치가 준 사유가 있으면 그것, 없으면 missingText). 실행 파일 경로는 메인 안에서만 쓴다.
 * @param {object} d
 * @param {AbortSignal} [d.signal]
 * @param {() => string|null} d.findBin  그 도구의 실행 파일
 * @param {() => Promise<boolean>} d.confirmInstall  무엇을 까는지 적어 묻는다(네이티브)
 * @param {() => Promise<{ok:boolean, error?:string}>} d.install  확인 창에 적은 그것만 깐다
 * @param {string} d.missingText  깔았는데도 못 찾았을 때의 글
 * @param {() => Promise<boolean|null>} [d.wired]  (#6250) 그 도구가 라이블리와 이어졌나 — true · false(이어지지 않았다고 **분명히** 안다) · null(모른다)
 * @param {() => Promise<boolean>} [d.confirmWire]  무엇을 잇는지 적어 묻는다(네이티브) — 설치는 하지 않는다
 * @param {() => Promise<{ok:boolean, error?:string}>} [d.wire]  확인 창에 적은 그것만 잇는다
 * @param {string} [d.unwiredText]  잇고도 이어지지 않았을 때의 글
 * @param {() => void} [d.onWireMismatch]  잇기는 됐다는데 다시 재도 «안 이어짐» 일 때 — 메인이 이 실행 동안 다시 묻지 않게 기억한다
 * @returns {Promise<{ok:true, bin:string, installed:boolean, wired?:boolean} | {ok:false, reason:string, error:string, cancelled?:true}>}
 *
 *  (#6250, 상민 2026-12-15 «라이블리 연결 안 된 경우 그냥 넘어가면 안 되지 연결되게 해야지») — 도구가 **있어도** 라이블리와 이어지지
 *   않았으면(라이블리를 깐 뒤 따로 깔았다 · 연결이 지워졌다) 묻고 잇는다. «모른다»(null — 못 쟀다 · 구 CLI)면 종전대로 넘어간다:
 *   모르는 것을 «안 이어졌다» 로 읽으면 이을 때마다 묻고, 이은 뒤에도 같은 답이라 매번 실패한다.
 */
export async function ensureAiTool(d) {
  const found = d.findBin();
  if (found) {
    if (typeof d.wired !== "function" || (await d.wired()) !== false) return { ok: true, bin: found, installed: false };
    if (!(await d.confirmWire())) return cancelledReply();
    const r = await d.wire();
    if (d.signal?.aborted === true) return cancelledReply();
    if ((await d.wired()) === false) {
      //  잇기는 됐다고 답했는데 다시 재니 «안 이어짐» — 이음을 알아보는 자리가 어긋난 PC 다(예: 훅을 다른 길로 단 PC). 로그인을 막지 않고
      //   넘어가되(종전 동작) 메인이 이 실행 동안 다시 묻지 않게 알린다(onWireMismatch). 잇기 자체가 실패했으면 그대로 말한다.
      if (r && r.ok === true) { try { d.onWireMismatch?.(); } catch { /* 알림 실패는 흐름을 막지 않는다 */ } return { ok: true, bin: found, installed: false, wired: false }; }
      return { ok: false, reason: "not-wired", error: (r && r.ok === false && typeof r.error === "string" && r.error) || d.unwiredText || "라이블리와 연결하지 못했습니다." };
    }
    return { ok: true, bin: found, installed: false, wired: true };
  }
  if (!(await d.confirmInstall())) return cancelledReply();
  const r = await d.install();
  if (d.signal?.aborted === true) return cancelledReply();
  const bin = d.findBin();
  if (!bin) return { ok: false, reason: "no-tool", error: (r && r.ok === false && typeof r.error === "string" && r.error) || d.missingText };
  return { ok: true, bin, installed: true };
}

/**
 * 로그인 한 판의 순서 — 도구 확인(없으면 묻고 깐다 — ensureAiTool) → 브라우저 로그인 → 대상 재확인 → 토큰 받기 → 올리기.
 *  **걸음마다 취소를 본다**: 취소된 뒤에는 다음 걸음을 밟지 않는다(창이 닫힌 뒤에 로그인 파일을 올리지 않는다).
 *  배선(무엇이 설치 · 확인 · 로그인 · 올리기인가)은 main computerAiLogin 이 준다 — 여기는 순서와 판단뿐이다.
 * @param {object} d
 * @param {string} d.harness @param {string} d.purpose @param {AbortSignal} [d.signal]
 * @param {() => string|null} d.findBin  그 도구의 실행 파일
 * @param {() => Promise<boolean>} d.confirmInstall  무엇을 까는지 적어 묻는다(네이티브)
 * @param {() => Promise<{ok:boolean, error?:string}>} d.install  도구만 깐다
 * @param {string} d.missingText  깔았는데도 못 찾았을 때의 글
 * @param {() => void} d.progress  브라우저 로그인을 띄운다는 알림
 * @param {(bin:string) => Promise<object>} d.login  runLocalAiLogin
 * @param {() => boolean} d.sameTarget  지금도 처음 그 워크스페이스를 보고 있나
 * @param {() => Promise<object>} d.workspaceLogin  올릴 주소 · 토큰
 * @param {(u:{harness:string, purpose:string, gateway:string, token:string, auth:string, signal?:AbortSignal}) => Promise<object>} d.upload
 * @returns {Promise<{ok:true} | {ok:false, reason:string, error:string, cancelled?:true}>}
 */
export async function aiLoginFlow(d) {
  const fail = (reason, error) => ({ ok: false, reason, error });
  const gone = () => d.signal?.aborted === true;
  const tool = await ensureAiTool(d);
  if (!tool.ok) return tool;
  const bin = tool.bin;
  if (gone()) return cancelledReply();
  d.progress();
  const got = await d.login(bin);
  if (!got || got.ok !== true) {
    //  실패한 답은 사유 · 글 두 칸만 옮긴다 — 받은 것을 통째로 돌려주면 다른 칸(로그인 글)이 화면까지 따라갈 수 있다.
    const reason = got && typeof got.reason === "string" && got.reason ? got.reason : "failed";
    const error = got && typeof got.error === "string" && got.error ? got.error : "로그인하지 못했습니다.";
    return reason === "cancelled" ? { ...cancelledReply(), error } : fail(reason, error);
  }
  if (gone()) return cancelledReply();
  let same = false;
  try { same = d.sameTarget() === true; } catch { same = false; }
  if (!same) return fail("target", "워크스페이스가 바뀌었습니다. 다시 시도하세요.");
  const login = await d.workspaceLogin();
  if (gone()) return cancelledReply();
  if (!login || login.ok !== true) return fail("target", (login && typeof login.error === "string" && login.error) || "워크스페이스에 로그인하지 못했습니다.");
  return d.upload({ harness: d.harness, purpose: d.purpose, gateway: login.gateway, token: login.token, auth: got.auth, signal: d.signal });
}

/**
 * 로그인 자리 — 한 번에 하나. 새 요청은 도는 것을 멈추고 끝나길 기다린 뒤(clear) 자리를 잡는다(start).
 *  run = { ctl:AbortController, url:string|null, done:Promise<답> }. done 은 던지지 않는다(일이 던지면 onError 의 값).
 *  어떤 끝이든 자리를 비우고 onEnd 를 한 번 부른다.
 */
export function createAiLoginSlot() {
  let cur = null;
  return {
    current: () => cur,
    abort() { if (cur) cur.ctl.abort(); },
    async clear() { const c = cur; if (!c) return; c.ctl.abort(); try { await c.done; } catch { /* done 은 던지지 않는다 */ } },
    start(work, { onEnd, onError } = {}) {
      if (cur) return null;
      const run = { ctl: new AbortController(), url: null, done: null };
      cur = run;
      run.done = (async () => {
        try { return await work(run); }
        catch (e) {
          try { if (typeof onError === "function") return onError(e); } catch { /* 아래 기본 답 */ }
          return { ok: false, reason: "failed", error: "로그인하지 못했습니다." };
        }
        finally { if (cur === run) cur = null; try { onEnd?.(); } catch { /* 알림 실패가 결과를 바꾸지 않는다 */ } }
      })();
      return run;
    },
  };
}

/**
 * 설치 확인 창에 적을 «연결할 도구» — 이미 연결된 것은 그대로 두고 이 AI 의 도구를 더한다(순서는 화면 순서).
 *  detected(이 PC 에서 찾은 도구 — detectHarnesses)를 주면 «이미 연결된 것» 은 **있고 배선된 것**만이다(#6173).
 *   배선(wired)은 그 도구의 설정 파일에 라이블리 훅이 있다는 것뿐이라 도구가 없어도 참일 수 있다 — 구 CLI 가 Claude Code 없는 PC 에
 *   ~/.claude 훅을 박았고, 그 판에서 ChatGPT 를 이으면 여기서 claude 가 실려 Claude Code 까지 깔렸다. 안 주면 종전대로(구 호출부).
 */
export function toolsWith(order, wired, id, detected) {
  const w = wired && typeof wired === "object" ? wired : {};
  const here = Array.isArray(detected) ? detected : null;
  return (Array.isArray(order) ? order : []).filter((h) => h === id || (w[h] === true && (!here || here.includes(h))));
}

// ── 이 PC 에 남기는 AI 로그인 (#6237, 상민 2026-12-14 «당연히 앱에서 AI 로그인하면 그 PC 에도 반영돼야지 · AI 로그인은 PC 에 한 번») ──
//  `livelyDesktop.computer.aiPcLogin` — 가져오기의 [연결] 이 이 PC 의 **평소 자리**(~/.claude · ~/.codex)에 로그인한다. 서버로 올리지 않는다.
//  이 PC 에서 여는 세션은 그 로그인으로 돈다(노드 #1541). 중앙 컴퓨터 로그인은 따로다(화면의 중앙 로그인 자리 — web/v2/central-login.ts).
//  위의 «따로 된 홈 + 올리기» 길(#6015)과 다르다 — 같은 로그인 파일을 서버와 나눠 쓰면 한쪽의 갱신이 다른 쪽을 무효로 만든다(머리말 ④).
//  · 이미 로그인돼 있으면 브라우저를 열지 않고 곧바로 «됐다(already)» 고 답한다(상민 «이미 로그인된 노드면 로그인 과정 필요 없이»).
//  · 도구가 없으면 무엇을 까는지 적어 묻고(네이티브) 깐 뒤 잇는다 — ensureAiTool(위)과 같은 걸음.
//  · 끝나면 노드가 보는 파일(~/.lively/ai-login-changed — src/node/harness-login.ts LOGIN_POKE_FILE)을 바꿔 노드가 곧바로 다시 재게 한다.
//  ⚠ 확인 명령의 답(claude 는 이메일 · 조직이 함께 온다)은 판정에만 쓰고 어디에도 남기지 않는다 — loggedIn 칸만 읽는다.

/** 이 PC 에 로그인하는 AI 와 그 명령 · 확인 명령 · 다시 열어 줄 주소의 출처. 인자는 고정이다(페이지가 주지 못한다). */
export const AI_LOGIN_PC = Object.freeze({
  //  실측(2026-12-14 맥 · Claude Code 2.1.346): 터미널 없이도 돈다 — «Opening browser to sign in…» 뒤 주소를 OSC 8 로 감싸 찍고 돌아오길 기다린다.
  claude: Object.freeze({ args: Object.freeze(["auth", "login"]), status: Object.freeze(["auth", "status", "--json"]), origin: "https://claude.ai", label: "Claude", tool: "Claude Code" }),
  //  평소 자리에 평소 저장 방식으로(#6015 의 `-c cli_auth_credentials_store=file` 을 붙이지 않는다 — 이 PC 의 Codex 가 늘 읽는 그 자리여야 한다).
  codex: Object.freeze({ args: Object.freeze(["login"]), status: Object.freeze(["login", "status"]), origin: LOGIN_URL_ORIGIN, label: "ChatGPT", tool: "Codex" }),
});
/** 노드가 보는 «AI 를 깔았다 · 로그인했다» 파일 이름(~/.lively/ 아래) — src/node/harness-login.ts LOGIN_POKE_FILE 과 같은 글자여야 한다. */
export const PC_LOGIN_POKE = "ai-login-changed";
/** 로그인 상태 확인의 상한 — 실측 0.1초 안쪽이지만 느리게 뜨는 PC(백신 · 첫 실행)를 둔다. */
export const PC_STATUS_TIMEOUT_MS = 8000;

/** 다리의 입력 — `{ harness }` 한 칸만 읽는다. 허용 목록(AI_LOGIN_PC)의 id 그대로여야 한다. */
export function parseAiPcLoginArg(arg) {
  const bad = { ok: false, error: "로그인할 AI 가 올바르지 않습니다." };
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) return bad;
  const { harness } = arg;
  if (typeof harness !== "string" || !Object.hasOwn(AI_LOGIN_PC, harness)) return bad;
  return { ok: true, harness };
}

/**
 * 확인 명령의 답 → 참 · 거짓 · 모름. 노드(src/node/harness-login.ts)와 같은 규칙이다.
 *  claude: stdout 의 JSON 에서 loggedIn 칸만(불이 아니면 모름) · codex: 0 이면 로그인, 1 + «Not logged in» 이면 로그인 전, 그 밖은 모름.
 */
export function readPcLoginStatus(harness, { code, stdout, stderr }) {
  if (harness === "claude") {
    const s = String(stdout ?? ""); const a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    try { const v = JSON.parse(s.slice(a, b + 1))?.loggedIn; return typeof v === "boolean" ? v : null; } catch { return null; }
  }
  if (harness === "codex") {
    if (code === 0) return true;
    if (code === 1 && /not logged in/i.test(`${stdout ?? ""}\n${stderr ?? ""}`)) return false;
    return null;
  }
  return null;
}

/** 터미널 꾸밈을 걷는다 — OSC(하이퍼링크 `ESC ] 8 ;; 주소 ESC \`) · CSI(색). claude 는 로그인 주소를 OSC 8 로 감싸 찍는다(실측). */
export function stripTerm(text) {
  return String(text ?? "").replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

/** 출력에서 그 AI 의 로그인 주소 — 허용한 출처일 때만(닮은 호스트 · http · 자격 섞인 주소는 아니다). 없으면 null. */
export function pcLoginUrlOf(text, origin) {
  for (const m of stripTerm(text).matchAll(/https:\/\/[^\s"'<>\x1b]+/g)) {
    try { const u = new URL(m[0]); if (u.origin === origin && !u.username && !u.password) return u.href; } catch { /* 주소가 아니다 */ }
  }
  return null;
}

/**
 * 출력에서 지금 읽어도 되는 로그인 주소 — 끝까지 온 것만.
 *  ① OSC 8 하이퍼링크(`ESC ] 8 ; ; 주소 ST`)는 닫는 글자(ST)까지 왔으면 주소가 온전하다 — 줄이 끝나지 않아도 된다
 *     (claude 는 주소 뒤에 같은 줄로 붙여넣기 물음을 찍을 수 있다 — 그러면 줄 끝을 기다리는 동안 주소를 영영 못 읽는다).
 *  ② 그 밖의 맨 주소는 줄이 끝난 뒤에만 — 조각으로 나뉘어 오면 앞 조각만으로는 잘린 주소다([브라우저 다시 열기] 가 그것을 연다).
 */
export function pcLoginUrlReady(tail, origin) {
  const t = String(tail ?? "");
  const links = [...t.matchAll(/\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]+)(?:\x07|\x1b\\)/g)].map((m) => m[1]).join("\n");
  return (links && pcLoginUrlOf(links + "\n", origin)) || pcLoginUrlOf(t.slice(0, t.lastIndexOf("\n") + 1), origin);
}

/** 어떻게 띄우나 — localLoginLaunch 와 같은 규칙(윈도우 `.cmd` 만 셸 + 따옴표, 풀리는 글자가 든 경로는 거절). */
export function pcLaunch({ bin, args, platform = process.platform }) {
  if (typeof bin !== "string" || !bin || !Array.isArray(args)) return null;
  if (platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    if (/["%\r\n]/.test(bin)) return null;
    return { cmd: `"${bin}"`, args: [...args], shell: true };
  }
  return { cmd: bin, args: [...args], shell: false };
}

/** Only the two supported providers can sign out, after native confirmation. */
export async function signOutPcAi({ harness, bin, spawn, confirm, poke, env = process.env, platform = process.platform }) {
  const fail = (error) => ({ ok: false, error });
  if (!parseAiPcLoginArg({ harness }).ok || !bin) return fail("이 컴퓨터에서 AI 도구를 찾지 못했어요.");
  if (!await confirm()) return { ok: false, cancelled: true };
  const args = harness === "claude" ? ["auth", "logout"] : ["logout"];
  const launch = pcLaunch({ bin, args, platform });
  if (!launch) return fail("AI 도구를 열지 못했어요.");
  const r = await runCliUntilExit({ launch, env, spawn, platform, timeoutMs: 20000 });
  poke();
  if (r.why !== "exit" || r.code !== 0) return fail("로그아웃하지 못했어요. 다시 시도해 주세요.");
  if (await pcLoginStatus({ harness, bin, spawn, env, platform }) !== false) {
    return fail("로그아웃을 확인하지 못했어요. 연결 상태를 다시 확인해 주세요.");
  }
  return { ok: true };
}

/** 이 PC 에서 그 AI 가 로그인돼 있나 — 참 · 거짓 · 모름(못 띄움 · 시간 초과 · 모르는 답). env 는 그대로(평소 자리를 본다). */
export async function pcLoginStatus({ harness, bin, spawn, env = process.env, platform = process.platform, timeoutMs = PC_STATUS_TIMEOUT_MS, signal }) {
  const spec = AI_LOGIN_PC[harness];
  const launch = spec ? pcLaunch({ bin, args: spec.status, platform }) : null;
  if (!launch) return null;
  const r = await runCliUntilExit({ launch, env, spawn, signal, timeoutMs, platform });
  if (r.why !== "exit") return null;
  return readPcLoginStatus(harness, { code: r.code, stdout: r.out, stderr: r.tail });
}

/**
 * 이 PC 에서 로그인 한 번 — 평소 자리 · 평소 env 로 CLI 를 띄우고, 찍은 로그인 주소를 받아 두고(다시 열기), 끝나길 기다린다.
 *  실패 사유: "no-tool" · "failed"(종료 0 이 아니다) · "timeout" · "cancelled". 답에 CLI 의 글은 가려서 사유 한 줄만 싣는다.
 */
export async function runPcAiLogin(o) {
  const spec = AI_LOGIN_PC[o.harness];
  const launch = spec ? pcLaunch({ bin: o.bin, args: spec.args, platform: o.platform }) : null;
  if (!spec || !launch) return { ok: false, reason: "no-tool", error: `${spec ? spec.tool : "AI 도구"}를 이 컴퓨터에서 찾지 못했습니다.` };
  const timeoutMs = Number.isFinite(o.timeoutMs) && o.timeoutMs > 0 ? o.timeoutMs : AI_LOGIN_TIMEOUT_MS;
  const platform = typeof o.platform === "string" && o.platform ? o.platform : process.platform;
  let sawUrl = false;
  const ended = await runCliUntilExit({
    launch, env: o.env || {}, spawn: o.spawn, signal: o.signal, timeoutMs, platform,
    onData: (tail) => {
      if (sawUrl || typeof o.onUrl !== "function") return;
      const u = pcLoginUrlReady(tail, spec.origin);
      if (u) { sawUrl = true; try { o.onUrl(u); } catch { /* 알림 실패는 로그인을 막지 않는다 */ } }
    },
  });
  if (ended.why === "cancelled") return { ok: false, reason: "cancelled", error: "취소했습니다." };
  if (ended.why === "timeout") return { ok: false, reason: "timeout", error: "로그인을 기다리다 시간이 지났습니다. 다시 시도하세요." };
  if (ended.why === "spawn") return { ok: false, reason: "no-tool", error: `${spec.tool}를 실행하지 못했습니다.` };
  if (ended.code !== 0) {
    const last = maskLoginText(hideLocalPaths(stripTerm(ended.tail), [o.env?.HOME, o.env?.USERPROFILE])).split(/\r?\n/).map((l) => l.trim())
      .filter((l) => l && !/https?:\/\//.test(l) && !/^paste code/i.test(l)).pop() || "";
    return { ok: false, reason: "failed", error: `로그인이 끝나지 않았습니다.${last ? ` (${last.slice(0, 160)})` : ""}` };
  }
  return { ok: true };
}

/**
 * 이 PC 의 로그인 한 판의 순서 — 도구 확인(없으면 묻고 깐다) → 이미 로그인됐나 → 브라우저 로그인 → 다시 확인 → 노드에 알림.
 *  걸음마다 취소를 본다. 이미 로그인돼 있으면 브라우저를 열지 않는다(already — 노드에는 알린다). 확인이 «모름» 이면 로그인을 띄운다(모르는 것을 «됐다» 로 접지 않는다).
 *  로그인을 마쳤는데 확인이 «로그인 전» 이면 실패다. «모름» 이면 CLI 의 종료 0 을 믿는다(확인 명령이 없는 옛 판).
 * @param {object} d  ensureAiTool 의 d 와 같은 칸 + status(bin) · progress() · login(bin) · poke()
 * @returns {Promise<{ok:true, already:boolean} | {ok:false, reason:string, error:string, cancelled?:true}>}
 */
export async function aiPcLoginFlow(d) {
  const gone = () => d.signal?.aborted === true;
  const tool = await ensureAiTool(d);
  if (!tool.ok) return tool;
  if (gone()) return cancelledReply();
  const before = await d.status(tool.bin).catch(() => null);
  if (gone()) return cancelledReply();
  const tell = () => { try { d.poke(); } catch { /* 노드는 다음 판에 다시 잰다 */ } };
  //  이미 로그인돼 있어도 노드에 알린다 — 앱 밖(터미널)에서 로그인한 뒤 [연결] 을 눌렀으면 노드는 다음 판(최대 1분)까지 모른다(#6237 격리 리뷰).
  if (before === true) { tell(); return { ok: true, already: true }; }
  d.progress();
  const got = await d.login(tool.bin);
  if (!got || got.ok !== true) {
    const reason = got && typeof got.reason === "string" && got.reason ? got.reason : "failed";
    const error = got && typeof got.error === "string" && got.error ? got.error : "로그인하지 못했습니다.";
    return reason === "cancelled" ? { ...cancelledReply(), error } : { ok: false, reason, error };
  }
  if (gone()) return cancelledReply();
  const after = await d.status(tool.bin).catch(() => null);
  if (after === false) return { ok: false, reason: "failed", error: "로그인이 끝나지 않았습니다. 브라우저에서 허용을 누른 뒤 다시 시도하세요." };
  tell();
  return { ok: true, already: false };
}
