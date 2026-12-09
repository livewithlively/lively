// 이 컴퓨터에서 받는 AI 로그인 (#6015) — ai-login-local.mjs 와 그 배선.
//  실행: node --test desktop/main/ai-login-local.test.mjs   (scripts/run-tests.mjs 가 desktop/**/*.test.mjs 를 모은다)
//
//  단언은 «무엇을 띄웠나(명령 · 인자 · 환경) · 몇 번 띄웠나 · 어디로 무엇을 보냈나 · 임시 폴더를 지웠나 · 화면으로 무엇이 돌아갔나» 로 한다.
//  프로세스 · 파일 · 네트워크 · 시계는 전부 주입한다 — 이 시험은 진짜 codex 를 띄우지 않고 진짜 홈을 건드리지 않는다.
//
//  행 번호(L…)는 사양의 엣지 표다:
//   L1 입력 {codex, login|headless} 통과            L2 다른 AI · 용도 틀림 · 객체 아님 → 거절, 섞인 칸은 결과에 없다
//   L3 실행 파일: PATH 에 없고 설치기 자리에 있음 / 없음   L4 윈도우는 .exe 먼저(다른 폴더여도)
//   L5 띄우기: posix · win .exe 는 셸 없이 / win .cmd 는 셸+따옴표 / 경로에 % · " 면 거절
//   L6 인자 · 환경: 고정 인자 · 따로 된 홈 · 기기 코드 인자 없음
//   L7 끝: 0+파일 ok / 1 failed(가린 꼬리) / 0 파일 없음 failed / 상한 timeout+kill / 취소 cancelled+kill
//   L8 파일: 정상 / 없음 / **상한 그대로 · +1** / JSON 아님 / 리프레시 없음 / API 키 칸
//   L9 올리기: 200 ok / 409 · 404 unsupported / 4xx 문장(가림 · 상한) / 5xx · 던짐
//   L10 임시 폴더는 어떤 끝이든 지운다               L11 다시 열 주소는 허용 출처만
//   L12 **새로 들인 값이 비었을 때**: 실행 파일 null · spawn 이 던짐 · 토큰 · 로그인 글 · 주소가 빔 → 실패로 답하고 띄우지/보내지 않는다
//   L13 올리는 글: 주소 · 방식 · Bearer · 본문 세 칸 · 답에 값 없음
//   L14 배선: 채널 등록 · preload 두 칸 · 메인의 순서(입력 → 확인 → 설치) · 토큰이 화면으로 안 간다
//   L15 도구만 까는 줄 목록 · 확인 창                L16 설치할 도구 목록(이미 연결된 것 + 이 도구)
import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  AI_LOGIN_LOCAL, AI_LOGIN_PURPOSES, AI_LOGIN_TIMEOUT_MS, AUTH_FILE_MAX, LOGIN_URL_ORIGIN, IMPORT_PATH,
  parseAiLoginArg, findHarnessBin, localLoginLaunch, loginUrlOf, readLocalAuth, runLocalAiLogin, uploadAiLogin, toolsWith, maskLoginText,
} from "./ai-login-local.mjs";
import { setupRows, aiToolInstallConfirmSpec } from "./computer-bridge.mjs";
import { HARNESS_ORDER } from "./harness-detect.mjs";
import { IPC_WEB } from "./ipc-contract.mjs";

// 시험용 값 — 조각으로 잇는다(긴 리터럴은 시크릿 스캔이 자격증명으로 오인한다).
const REFRESH = ["rt", "REFRESH", "secret", "0001", "x".repeat(20)].join("_");
const ACCESS = ["eyJh", "ACCESS", "0002"].join(".");
const API_KEY = ["sk", "proj", "K".repeat(30)].join("-");
const WS_TOKEN = ["lvt", "MEMBER", "TOKEN", "0003"].join("_");
const authText = (over = {}, tokens = {}) => JSON.stringify({
  auth_mode: "chatgpt", OPENAI_API_KEY: API_KEY,
  tokens: { id_token: "a.b.c", access_token: ACCESS, refresh_token: REFRESH, account_id: "acct-1", ...tokens },
  last_refresh: "2026-12-09T08:00:00.000Z", ...over,
});
const HOME = "/Users/tester";
const TMP = "/Users/tester/.lively/ai-login/abc123";
const BIN = "/Users/tester/.local/bin/codex";

/** 가짜 프로세스 세계 — 띄운 기록 · 죽인 횟수 · 만든/지운 폴더 · 읽은 파일. plan 이 띄운 뒤의 일을 정한다. */
function world({ files = {}, plan = (c) => c.emit("close", 0), spawnThrows = false, mkdirThrows = false } = {}) {
  const w = { spawns: [], kills: 0, mkdirs: [], rms: [], reads: [], child: null };
  w.spawn = (cmd, args, opts) => {
    w.spawns.push({ cmd, args: [...args], opts });
    if (spawnThrows) throw new Error("ENOENT");
    const c = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    c.kill = () => { w.kills++; };
    w.child = c;
    queueMicrotask(() => plan(c, w));
    return c;
  };
  w.mkdir = (p) => { if (mkdirThrows) throw new Error("EACCES"); w.mkdirs.push(p); };
  w.rm = (p) => { w.rms.push(p); };
  w.readFile = (p) => { w.reads.push(p); if (!(p in files)) throw new Error("ENOENT"); return files[p]; };
  w.run = (over = {}) => runLocalAiLogin({
    harness: "codex", bin: BIN, tmpHome: TMP, spawn: w.spawn, mkdir: w.mkdir, rm: w.rm, readFile: w.readFile,
    env: { PATH: "/usr/bin", HOME }, platform: "darwin", ...over,
  });
  return w;
}
const AUTH_AT = `${TMP}/auth.json`;

// ── L1 · L2 입력 ─────────────────────────────────────────────────────────────
test("L1 입력 — codex 의 두 용도만 통과하고, 결과는 두 칸뿐이다", () => {
  assert.deepEqual(parseAiLoginArg({ harness: "codex", purpose: "login" }), { ok: true, harness: "codex", purpose: "login" });
  assert.deepEqual(parseAiLoginArg({ harness: "codex", purpose: "headless" }), { ok: true, harness: "codex", purpose: "headless" });
  const mixed = parseAiLoginArg({ harness: "codex", purpose: "login", bin: "/bin/sh", args: ["-c", "id"], gateway: "https://evil.example", token: "x", home: "/" });
  assert.deepEqual(Object.keys(mixed).sort(), ["harness", "ok", "purpose"], "페이지가 섞어 보낸 칸이 결과에 실렸다");
  assert.deepEqual([...AI_LOGIN_PURPOSES], ["login", "headless"]);
  assert.deepEqual(Object.keys(AI_LOGIN_LOCAL), ["codex"]);
});

test("L2 입력 — 다른 AI · 틀린 용도 · 객체가 아닌 값 · 물려받은 이름은 거절한다", () => {
  const bad = [
    null, undefined, "codex", 1, [], ["codex", "login"],
    {}, { harness: "codex" }, { purpose: "login" },
    { harness: "claude", purpose: "login" }, { harness: "grok", purpose: "login" },
    { harness: "codex", purpose: "both" }, { harness: "codex", purpose: "" }, { harness: "codex", purpose: "Login" },
    { harness: ["codex"], purpose: "login" }, { harness: "codex", purpose: ["login"] },
    { harness: "constructor", purpose: "login" }, { harness: "__proto__", purpose: "login" }, { harness: "toString", purpose: "login" },
    { harness: "codex ", purpose: "login" },
  ];
  for (const b of bad) {
    const r = parseAiLoginArg(b);
    assert.equal(r.ok, false, `통과했다: ${JSON.stringify(b)}`);
    assert.equal(typeof r.error, "string");
  }
});

// ── L3 · L4 실행 파일 ─────────────────────────────────────────────────────────
const norm = (p) => String(p).replace(/\\/g, "/");
const fsOf = (...paths) => { const set = new Set(paths.map(norm)); return (p) => set.has(norm(p)); };

test("L3 실행 파일 — PATH 에 없어도 설치기 자리(~/.local/bin)에서 찾고, 어디에도 없으면 null", () => {
  const env = { PATH: "/usr/bin:/opt/homebrew/bin" };
  assert.equal(findHarnessBin({ id: "codex", exists: fsOf("/Users/tester/.local/bin/codex"), env, home: HOME, platform: "darwin" }), "/Users/tester/.local/bin/codex");
  assert.equal(findHarnessBin({ id: "codex", exists: fsOf("/opt/homebrew/bin/codex", "/Users/tester/.local/bin/codex"), env, home: HOME, platform: "darwin" }), "/opt/homebrew/bin/codex", "PATH 가 먼저다");
  assert.equal(findHarnessBin({ id: "codex", exists: fsOf("/usr/bin/claude"), env, home: HOME, platform: "darwin" }), null);
  assert.equal(findHarnessBin({ id: "codex", exists: fsOf(), env: {}, home: HOME, platform: "linux" }), null, "PATH 가 없는 환경");
  assert.equal(findHarnessBin({ id: "nope", exists: () => true, env, home: HOME, platform: "darwin" }), null, "모르는 도구");
  assert.equal(findHarnessBin({ id: "codex", exists: () => { throw new Error("EPERM"); }, env, home: HOME, platform: "darwin" }), null, "못 읽는 자리에서 던졌다");
});

test("L4 윈도우 — .exe 를 먼저 전부 본 뒤 .cmd 를 본다(다른 폴더여도)", () => {
  const env = { Path: "C:\\npm;C:\\tools", LOCALAPPDATA: "C:\\Users\\t\\AppData\\Local" };
  const home = "C:\\Users\\t";
  const exe = "C:/Users/t/AppData/Local/Programs/OpenAI/Codex/bin/codex.exe";
  assert.equal(norm(findHarnessBin({ id: "codex", exists: fsOf("C:/npm/codex.cmd", exe), env, home, platform: "win32" })), exe, "앞 폴더의 .cmd 를 골랐다");
  assert.equal(norm(findHarnessBin({ id: "codex", exists: fsOf("C:/npm/codex.cmd"), env, home, platform: "win32" })), "C:/npm/codex.cmd");
  assert.equal(norm(findHarnessBin({ id: "codex", exists: fsOf("C:/tools/codex.exe", "C:/npm/codex.cmd"), env, home, platform: "win32" })), "C:/tools/codex.exe");
  assert.equal(findHarnessBin({ id: "codex", exists: fsOf("C:/npm/codex"), env, home, platform: "win32" }), null, "확장자 없는 파일을 실행 파일로 골랐다");
});

// ── L5 · L6 띄우기 ───────────────────────────────────────────────────────────
test("L5 띄우기 — posix · win .exe 는 셸 없이, win .cmd 만 셸+따옴표, 풀리는 글자가 든 경로는 거절", () => {
  const ARGS = ["-c", "cli_auth_credentials_store=file", "login"];
  assert.deepEqual(localLoginLaunch({ bin: BIN, harness: "codex", platform: "darwin" }), { cmd: BIN, args: ARGS, shell: false });
  assert.deepEqual(localLoginLaunch({ bin: "C:\\P\\codex.exe", harness: "codex", platform: "win32" }), { cmd: "C:\\P\\codex.exe", args: ARGS, shell: false });
  assert.deepEqual(localLoginLaunch({ bin: "C:\\Program Files\\n\\codex.cmd", harness: "codex", platform: "win32" }), { cmd: '"C:\\Program Files\\n\\codex.cmd"', args: ARGS, shell: true });
  assert.deepEqual(localLoginLaunch({ bin: "C:\\n\\codex.CMD", harness: "codex", platform: "win32" }).shell, true, "대문자 확장자를 놓쳤다");
  for (const p of ["C:\\a%PATH%\\codex.cmd", 'C:\\a"b\\codex.cmd', "C:\\a\nb\\codex.cmd"]) assert.equal(localLoginLaunch({ bin: p, harness: "codex", platform: "win32" }), null, `띄웠다: ${p}`);
  //  posix 의 .cmd 는 그냥 파일 이름이다 — 셸을 쓰지 않는다.
  assert.equal(localLoginLaunch({ bin: "/x/codex.cmd", harness: "codex", platform: "linux" }).shell, false);
  for (const bin of [null, undefined, "", 12]) assert.equal(localLoginLaunch({ bin, harness: "codex", platform: "darwin" }), null);
  assert.equal(localLoginLaunch({ bin: BIN, harness: "claude", platform: "darwin" }), null, "표에 없는 AI 를 띄운다");
  //  고정 인자를 돌려줄 때마다 새 배열이다 — 부른 쪽이 고쳐도 표가 안 바뀐다.
  localLoginLaunch({ bin: BIN, harness: "codex", platform: "darwin" }).args.push("--device-auth");
  assert.deepEqual([...AI_LOGIN_LOCAL.codex.args], ARGS);
});

test("L6 인자 · 환경 — 고정 인자로 한 번, 따로 된 홈에서, 기기 코드 인자 없이", async () => {
  const w = world({ files: { [AUTH_AT]: authText() } });
  const r = await w.run();
  assert.equal(r.ok, true);
  assert.equal(w.spawns.length, 1, "한 번만 띄운다");
  const s = w.spawns[0];
  assert.equal(s.cmd, BIN);
  assert.deepEqual(s.args, ["-c", "cli_auth_credentials_store=file", "login"]);
  assert.ok(!s.args.some((a) => /device/i.test(a)), "기기 코드 인자가 붙었다");
  assert.equal(s.opts.env.CODEX_HOME, TMP, "평소 홈(~/.codex)에서 로그인한다");
  assert.equal(s.opts.env.PATH, "/usr/bin", "받은 환경을 물려주지 않는다");
  assert.equal(s.opts.shell, false);
  assert.equal(s.opts.stdio[0], "ignore", "입력을 열어 뒀다");
  assert.deepEqual(w.mkdirs, [TMP]);
  assert.deepEqual(w.reads, [AUTH_AT], "다른 파일을 읽었다");
});

// ── L7 끝 ────────────────────────────────────────────────────────────────────
test("L7a 끝 — 종료 0 + 파일이면 올릴 글을 돌려준다(API 키 칸은 비움)", async () => {
  const w = world({ files: { [AUTH_AT]: authText() } });
  const r = await w.run();
  assert.equal(r.ok, true);
  const v = JSON.parse(r.auth);
  assert.equal(v.tokens.refresh_token, REFRESH);
  assert.equal(v.tokens.access_token, ACCESS);
  assert.equal(v.OPENAI_API_KEY, null);
  assert.ok(!r.auth.includes(API_KEY));
  assert.equal(w.kills, 0);
});

test("L7b 끝 — 종료 1 은 failed, 사유에 CLI 의 마지막 줄을 가려서 싣는다(주소 줄 · 토큰은 싣지 않는다)", async () => {
  const w = world({ files: { [AUTH_AT]: authText() }, plan: (c) => {
    c.stdout.emit("data", "Starting local login server on http://localhost:1455\n");
    c.stderr.emit("data", `Error: port in use ${REFRESH}\nhttps://auth.openai.com/oauth/authorize?state=zzz\n`);
    c.emit("close", 1);
  } });
  const r = await w.run();
  assert.equal(r.ok, false); assert.equal(r.reason, "failed");
  assert.match(r.error, /port in use/);
  assert.ok(!r.error.includes(REFRESH), "토큰 꼴이 사유에 남았다");
  assert.ok(!r.error.includes("oauth/authorize"), "주소 줄을 사유로 실었다");
  assert.equal(r.auth, undefined, "실패했는데 로그인 글을 돌려준다");
  assert.deepEqual(w.reads, [], "실패한 로그인의 파일을 읽었다");
});

test("L7c 끝 — 종료 0 인데 파일이 없으면 failed, 종료 코드가 없으면(신호로 죽음) failed", async () => {
  const a = await world({ files: {} }).run();
  assert.equal(a.ok, false); assert.equal(a.reason, "failed");
  const b = await world({ files: { [AUTH_AT]: authText() }, plan: (c) => c.emit("close", null) }).run();
  assert.equal(b.ok, false); assert.equal(b.reason, "failed");
});

test("L7d 끝 — 상한을 넘기면 timeout 이고 프로세스를 죽인다, 기본 상한은 10분", async () => {
  const w = world({ files: { [AUTH_AT]: authText() }, plan: () => { /* 끝나지 않는다 */ } });
  const r = await w.run({ timeoutMs: 15 });
  assert.equal(r.ok, false); assert.equal(r.reason, "timeout");
  assert.equal(w.kills, 1, "기다리던 프로세스를 남겼다");
  assert.deepEqual(w.reads, []);
  assert.equal(AI_LOGIN_TIMEOUT_MS, 10 * 60_000);
});

test("L7e 끝 — 취소하면 cancelled 이고 프로세스를 죽인다, 시작 전에 취소됐으면 띄우지도 않는다", async () => {
  const ctl = new AbortController();
  const w = world({ files: { [AUTH_AT]: authText() }, plan: () => ctl.abort() });
  const r = await w.run({ signal: ctl.signal });
  assert.equal(r.ok, false); assert.equal(r.reason, "cancelled");
  assert.equal(w.kills, 1);
  assert.deepEqual(w.reads, [], "취소한 로그인의 파일을 읽었다");
  const pre = new AbortController(); pre.abort();
  const w2 = world({ files: { [AUTH_AT]: authText() } });
  const r2 = await w2.run({ signal: pre.signal });
  assert.equal(r2.reason, "cancelled");
  assert.equal(w2.spawns.length, 0, "취소된 로그인을 띄웠다");
});

test("L7f 끝 — 취소 뒤에 프로세스가 0 으로 끝나도 결과는 cancelled 그대로다(한 번만 끝난다)", async () => {
  const ctl = new AbortController();
  const w = world({ files: { [AUTH_AT]: authText() }, plan: (c) => { ctl.abort(); c.emit("close", 0); } });
  const r = await w.run({ signal: ctl.signal });
  assert.equal(r.reason, "cancelled");
  assert.deepEqual(w.reads, []);
});

// ── L8 파일 ──────────────────────────────────────────────────────────────────
test("L8 파일 — 정상 / 없음 / JSON 아님 / 객체 아님 / 토큰 없음", () => {
  const rd = (text) => readLocalAuth({ readFile: () => text, path: "x" });
  assert.equal(rd(authText()).ok, true);
  assert.equal(readLocalAuth({ readFile: () => { throw new Error("ENOENT"); }, path: "x" }).ok, false);
  for (const text of ["", "   ", "{", "[1]", "null", "\"s\"", 12, null, undefined, Buffer.from("{}")]) assert.equal(rd(text).ok, false, `받았다: ${String(text)}`);
  assert.equal(rd(JSON.stringify({ OPENAI_API_KEY: API_KEY })).ok, false, "API 키만 있는 파일을 받았다");
  assert.equal(rd(authText({}, { refresh_token: "" })).ok, false);
  assert.equal(rd(authText({}, { refresh_token: undefined })).ok, false);
  assert.equal(rd(authText({}, { access_token: "  " })).ok, false);
  assert.equal(rd(JSON.stringify({ tokens: [ACCESS, REFRESH] })).ok, false);
  //  API 키 칸 — 있으면 비우고, 없던 파일엔 만들지 않는다.
  const none = rd(JSON.stringify({ tokens: { access_token: ACCESS, refresh_token: REFRESH } }));
  assert.equal(none.ok, true);
  assert.ok(!("OPENAI_API_KEY" in JSON.parse(none.auth)));
  //  실패한 답엔 파일의 글이 없다.
  const bad = rd(authText({}, { refresh_token: "" }));
  assert.ok(!JSON.stringify(bad).includes(ACCESS));
});

test("L8 경계 — 상한 바이트 그대로는 받고 한 바이트 넘으면 거절한다", () => {
  const pad = (n) => authText({ note: "x".repeat(n) });
  const base = Buffer.byteLength(pad(0), "utf8");
  const atMax = pad(AUTH_FILE_MAX - base);
  assert.equal(Buffer.byteLength(atMax, "utf8"), AUTH_FILE_MAX);
  assert.equal(readLocalAuth({ readFile: () => atMax, path: "x" }).ok, true, "상한 그대로를 거절했다");
  assert.equal(readLocalAuth({ readFile: () => pad(AUTH_FILE_MAX - base + 1), path: "x" }).ok, false, "상한을 넘겼는데 받았다");
  assert.equal(AUTH_FILE_MAX, 16 * 1024, "서버가 받는 상한(ai-login-import IMPORT_MAX)과 다르다");
});

// ── L9 · L13 올리기 ──────────────────────────────────────────────────────────
function net(status, body, { throws = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (throws) throw new Error("ECONNRESET");
    return { status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
  };
  return { calls, fetchImpl };
}
const up = (n, over = {}) => uploadAiLogin({ fetchImpl: n.fetchImpl, gateway: "https://ws.example.com", token: WS_TOKEN, harness: "codex", purpose: "login", auth: authText(), ...over });

test("L13 올리는 글 — 그 워크스페이스의 넘겨받기 경로로 POST, Bearer, 본문은 세 칸, 답엔 값이 없다", async () => {
  const n = net(200, { ok: true });
  const r = await up(n, { gateway: "https://ws.example.com/ui/#/welcome", purpose: "headless" });
  assert.deepEqual(r, { ok: true });
  assert.equal(n.calls.length, 1);
  assert.equal(n.calls[0].url, "https://ws.example.com" + IMPORT_PATH);
  assert.equal(IMPORT_PATH, "/api/ui/me/ai-login/import");
  assert.equal(n.calls[0].init.method, "POST");
  assert.equal(n.calls[0].init.headers.authorization, `Bearer ${WS_TOKEN}`);
  const body = JSON.parse(n.calls[0].init.body);
  assert.deepEqual(Object.keys(body).sort(), ["auth", "harness", "purpose"]);
  assert.equal(body.harness, "codex"); assert.equal(body.purpose, "headless");
  assert.equal(JSON.parse(body.auth).tokens.refresh_token, REFRESH);
  assert.ok(!n.calls[0].url.includes(WS_TOKEN) && !n.calls[0].url.includes("rt_"), "값이 주소에 실렸다");
});

test("L9 올리기 — 200 인데 ok 가 아니면 실패, 409 · 404 · 405 는 unsupported, 4xx 는 서버 문장(가림 · 상한), 5xx · 던짐은 연결 실패", async () => {
  for (const body of [{}, { ok: "true" }, "<html>", [], "null"]) {
    const r = await up(net(200, body));
    assert.equal(r.ok, false, `받았다: ${JSON.stringify(body)}`); assert.equal(r.reason, "upload");
  }
  for (const st of [409, 404, 405]) {
    const r = await up(net(st, st === 409 ? { error: "이 서버는 앱에서 로그인을 넘겨받지 않습니다." } : "<html>Not Found</html>"));
    assert.equal(r.ok, false); assert.equal(r.reason, "unsupported", `HTTP ${st}`);
  }
  const bad = await up(net(400, { error: `ChatGPT 계정 로그인이 아닙니다 ${WS_TOKEN} ${"z".repeat(400)}` }));
  assert.equal(bad.reason, "upload");
  assert.match(bad.error, /ChatGPT 계정 로그인이 아닙니다/);
  assert.ok(!bad.error.includes(WS_TOKEN), "토큰 꼴이 사유에 남았다");
  assert.ok(bad.error.length <= 200, `사유가 길다(${bad.error.length})`);
  const echo = await up(net(422, { error: `저장 실패: ${authText().slice(0, 60)}` }));
  assert.ok(!echo.error.includes("auth_mode"), "보낸 로그인 글이 사유로 되돌아왔다");
  assert.match(echo.error, /HTTP 422/);
  const e401 = await up(net(401, { error: "로그인이 필요합니다" }));
  assert.equal(e401.reason, "upload"); assert.match(e401.error, /로그인이 필요합니다/);
  for (const n of [net(502, "<html>Bad Gateway</html>"), net(0, "", { throws: true })]) {
    const r = await up(n);
    assert.equal(r.ok, false); assert.equal(r.reason, "upload");
    assert.match(r.error, /연결하지 못했습니다/);
  }
  const e500 = await up(net(500, { error: "로그인을 저장하지 못했어요." }));
  assert.match(e500.error, /저장하지 못했어요/, "서버가 말한 사유를 버렸다");
});

// ── L10 임시 폴더 ────────────────────────────────────────────────────────────
test("L10 임시 폴더 — 성공 · 실패 · 상한 · 취소 · 못 띄움 어느 끝이든 정확히 그 폴더를 한 번 지운다", async () => {
  const ctl = new AbortController();
  const cases = {
    success: [world({ files: { [AUTH_AT]: authText() } }), {}],
    exit1: [world({ plan: (c) => c.emit("close", 1) }), {}],
    nofile: [world({ files: {} }), {}],
    timeout: [world({ plan: () => {} }), { timeoutMs: 10 }],
    cancel: [world({ plan: () => ctl.abort() }), { signal: ctl.signal }],
    spawnThrows: [world({ spawnThrows: true }), {}],
    childError: [world({ plan: (c) => c.emit("error", new Error("EACCES")) }), {}],
    mkdirThrows: [world({ mkdirThrows: true }), {}],
  };
  for (const [name, [w, over]] of Object.entries(cases)) {
    await w.run(over);
    assert.deepEqual(w.rms, [TMP], `${name}: 임시 폴더를 지우지 않았다(또는 다른 것을 지웠다)`);
  }
  //  지우다 던져도 결과는 그대로 돌아온다.
  const w = world({ files: { [AUTH_AT]: authText() } });
  const r = await w.run({ rm: () => { throw new Error("EBUSY"); } });
  assert.equal(r.ok, true);
});

// ── L11 다시 열 주소 ─────────────────────────────────────────────────────────
test("L11 다시 열 주소 — OpenAI 로그인 출처일 때만, 닮은 호스트 · http · 자격 섞인 주소는 아니다", async () => {
  const ok = "https://auth.openai.com/oauth/authorize?client_id=app_x&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback";
  assert.equal(loginUrlOf(`If your browser did not open, navigate to this URL:\n\n${ok}\n`), ok);
  assert.equal(LOGIN_URL_ORIGIN, "https://auth.openai.com");
  for (const t of [
    "", null, undefined, "no url here",
    "http://auth.openai.com/oauth/authorize",
    "https://auth.openai.com.evil.example/oauth/authorize",
    "https://evil.example/?next=https://auth.openai.com/",
    "https://auth.openai.com@evil.example/oauth",
    "https://auth.openai.com:8443/oauth",
    "https://chatgpt.com/codex",
  ]) assert.equal(loginUrlOf(t), null, `열어 줄 주소로 골랐다: ${String(t)}`);
  //  CLI 가 찍으면 한 번만 알린다 — 조각으로 와도 이어서 읽는다.
  const urls = [];
  const w = world({ files: { [AUTH_AT]: authText() }, plan: (c) => {
    c.stderr.emit("data", "open https://evil.example/x first\nhttps://auth.openai.com/oauth/auth");
    c.stderr.emit("data", "orize?state=abc\nwaiting…\n");
    c.stderr.emit("data", "https://auth.openai.com/oauth/authorize?state=second\n");
    c.emit("close", 0);
  } });
  await w.run({ onUrl: (u) => urls.push(u) });
  assert.equal(urls.length, 1, `알린 횟수: ${urls.length}`);
  assert.ok(urls[0].startsWith("https://auth.openai.com/oauth/auth"));
  //  알림 함수가 던져도 로그인은 계속된다.
  const w2 = world({ files: { [AUTH_AT]: authText() }, plan: (c) => { c.stdout.emit("data", "https://auth.openai.com/x\n"); c.emit("close", 0); } });
  assert.equal((await w2.run({ onUrl: () => { throw new Error("x"); } })).ok, true);
});

// ── L12 새로 들인 값이 비었을 때 ─────────────────────────────────────────────
test("L12 실행 파일이 없거나 못 띄우면 no-tool — 폴더도 프로세스도 만들지 않는다", async () => {
  for (const bin of [null, undefined, ""]) {
    const w = world({ files: { [AUTH_AT]: authText() } });
    const r = await w.run({ bin });
    assert.equal(r.ok, false); assert.equal(r.reason, "no-tool");
    assert.equal(w.spawns.length, 0); assert.deepEqual(w.mkdirs, []); assert.deepEqual(w.rms, [], "만들지도 않은 폴더를 지웠다");
  }
  const thrown = world({ spawnThrows: true });
  const r1 = await thrown.run();
  assert.equal(r1.ok, false); assert.equal(r1.reason, "no-tool");
  const errored = world({ plan: (c) => c.emit("error", new Error("ENOENT")) });
  assert.equal((await errored.run()).reason, "no-tool");
  //  임시 폴더 자리가 비었으면 시작하지 않는다(홈 전체를 로그인 홈으로 쓰거나 지우지 않는다).
  for (const tmpHome of ["", null, undefined]) {
    const w = world({ files: { [AUTH_AT]: authText() } });
    const r = await w.run({ tmpHome });
    assert.equal(r.ok, false);
    assert.equal(w.spawns.length, 0); assert.deepEqual(w.rms, []);
  }
  const noDir = await world({ mkdirThrows: true }).run();
  assert.equal(noDir.ok, false); assert.equal(noDir.reason, "failed");
  //  표에 없는 AI.
  const other = world();
  assert.equal((await other.run({ harness: "claude" })).reason, "no-tool");
  assert.equal(other.spawns.length, 0);
});

test("L12 토큰 · 로그인 글 · 주소가 비었으면 보내지 않는다", async () => {
  for (const over of [{ token: "" }, { token: null }, { token: undefined }, { auth: "" }, { auth: null }, { gateway: "" }, { gateway: null }, { gateway: "not a url" }, { gateway: "file:///etc/passwd" }, { gateway: "javascript:alert(1)" }]) {
    const n = net(200, { ok: true });
    const r = await up(n, over);
    assert.equal(r.ok, false, `보냈다: ${JSON.stringify(over)}`);
    assert.equal(r.reason, "upload");
    assert.equal(n.calls.length, 0, `서버로 나갔다: ${JSON.stringify(over)}`);
  }
});

test("가림 — OpenAI 꼴(sk- · rt_) · 라이블리 토큰 · 접두 없는 긴 글을 가리고 짧은 글은 둔다", () => {
  const long = "A".repeat(43);
  const out = maskLoginText(`a ${API_KEY} b ${REFRESH} c ${WS_TOKEN} d ${long} e 0123456789abcdef0123456789abcdef01234567 f`);
  for (const secret of [API_KEY, REFRESH, WS_TOKEN, long]) assert.ok(!out.includes(secret), `남았다: ${secret.slice(0, 8)}…`);
  assert.ok(out.includes("0123456789abcdef0123456789abcdef01234567"), "40자(커밋 해시)를 가렸다");
  assert.equal(maskLoginText(null), "");
});

// ── L15 · L16 도구만 까는 판 ─────────────────────────────────────────────────
test("L15 도구만 까는 줄 목록 — 작업 폴더 · 노드 줄이 없다, 확인 창은 그 줄을 전부 적고 기본 단추는 [취소]", () => {
  const base = { tools: ["claude", "codex"], detected: ["claude"], cliUsable: true, workRoot: "~/workspace" };
  const lite = setupRows({ ...base, node: false, toolsOnly: true });
  assert.deepEqual(lite.map((r) => r.id), ["cli", "install:codex", "connect"]);
  //  node 를 참으로 줘도 도구만 까는 판에는 노드 줄이 없다.
  assert.deepEqual(setupRows({ ...base, node: true, toolsOnly: true }).map((r) => r.id), ["cli", "install:codex", "connect"]);
  //  종전 꼴은 그대로다.
  assert.deepEqual(setupRows({ ...base, node: true }).map((r) => r.id), ["cli", "install:codex", "connect", "workroot", "node"]);
  assert.deepEqual(setupRows({ ...base, node: false }).map((r) => r.id), ["cli", "install:codex", "connect", "workroot"]);
  const spec = aiToolInstallConfirmSpec({ rows: lite, target: "ws.example.com", service: "ChatGPT", tool: "Codex" });
  assert.equal(spec.defaultId, 1); assert.equal(spec.cancelId, 1); assert.equal(spec.buttons[1], "취소");
  assert.match(spec.message, /Codex/);
  assert.match(spec.detail, /ChatGPT/);
  assert.match(spec.detail, /ws\.example\.com/);
  for (const r of lite) assert.ok(spec.detail.includes(r.label), `확인 창에 없는 걸음: ${r.label}`);
  assert.ok(!/작업 폴더|웹에서 이 컴퓨터/.test(spec.detail), "하지 않는 일을 적었다");
  assert.ok(!/[«»]/.test(spec.message + spec.detail.split("\n\n워크스페이스 화면이")[0]), "화면 글에 겹화살괄호가 있다");
});

test("L16 설치할 도구 — 이미 연결된 것은 그대로 두고 이 도구를 더한다(화면 순서)", () => {
  assert.deepEqual(toolsWith(HARNESS_ORDER, { claude: true, grok: true }, "codex"), ["claude", "codex", "grok"]);
  assert.deepEqual(toolsWith(HARNESS_ORDER, { codex: true }, "codex"), ["codex"]);
  assert.deepEqual(toolsWith(HARNESS_ORDER, {}, "codex"), ["codex"]);
  assert.deepEqual(toolsWith(HARNESS_ORDER, null, "codex"), ["codex"]);
  assert.deepEqual(toolsWith(HARNESS_ORDER, { claude: "yes", grok: 1 }, "codex"), ["codex"], "참이 아닌 값을 연결됨으로 셌다");
  assert.deepEqual(toolsWith(null, { claude: true }, "codex"), []);
});

// ── L14 배선 ─────────────────────────────────────────────────────────────────
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("L14 배선 — 채널 셋이 계약에 있고 preload 는 두 칸만 골라 넘긴다", () => {
  assert.equal(IPC_WEB.COMPUTER_AI_LOGIN, "lively-web:computer:ai-login");
  assert.equal(IPC_WEB.COMPUTER_AI_LOGIN_CANCEL, "lively-web:computer:ai-login-cancel");
  assert.equal(IPC_WEB.COMPUTER_AI_LOGIN_REOPEN, "lively-web:computer:ai-login-reopen");
  const pre = read("../preload/web.cjs");
  assert.match(pre, /aiLogin: \(opts\) => ipcRenderer\.invoke\("lively-web:computer:ai-login", \{\s*harness: opts && typeof opts\.harness === "string" \? opts\.harness\.slice\(0, 64\) : null,\s*purpose: opts && typeof opts\.purpose === "string" \? opts\.purpose\.slice\(0, 64\) : null,\s*\}\),/, "aiLogin 이 두 칸 말고 다른 것도 넘긴다");
  assert.match(pre, /aiLoginCancel: \(\) => ipcRenderer\.invoke\("lively-web:computer:ai-login-cancel"\),/);
  assert.match(pre, /aiLoginReopen: \(\) => ipcRenderer\.invoke\("lively-web:computer:ai-login-reopen"\),/, "다시 열기가 페이지의 값을 받는다");
});

test("L14 배선 — 메인: 입력 먼저 · 깔기 전에 확인 · 올리는 곳은 화면의 워크스페이스 · 로그인 글은 화면으로 안 간다", () => {
  const main = read("./main.mjs");
  const at = main.indexOf("async function computerAiLogin(arg) {");
  assert.ok(at > 0, "computerAiLogin 이 없다");
  const fn = main.slice(at, main.indexOf("\n}\n", at));
  const order = (a, b, why) => { const i = fn.indexOf(a), j = fn.indexOf(b); assert.ok(i >= 0 && j >= 0 && i < j, why); };
  order("const v = parseAiLoginArg(arg);", "if (running || computerBusy || signingIn || aiLoginRun) return fail(\"busy\", COMPUTER_BUSY);", "입력을 거르기 전에 다른 판단을 한다");
  order("const target = setupTargetOf({", "await confirmOnApp(aiToolInstallConfirmSpec({", "걸 곳을 정하기 전에 묻는다");
  order("await confirmOnApp(aiToolInstallConfirmSpec({", "const r = await applySetup({ tools, target, rows });", "도구를 확인 없이 깐다");
  assert.match(fn, /if \(!\(await confirmOnApp\(aiToolInstallConfirmSpec\(\{[^\n]*\}\)\)\)\) return \{ ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다\." \};/, "[취소] 의 답이 계약과 다르다");
  assert.match(fn, /node: false, toolsOnly: true,/, "도구만 까는 판이 아니다(작업 폴더 · 노드까지 한다)");
  //  안 보이는 화면은 브라우저를 열지 못한다.
  order("if (!appWinVisible() || appWin.isMinimized()) return fail(", "const run = {", "창이 안 보여도 로그인을 띄운다");
  //  올리는 곳 · 토큰은 workspaceLogin(target) 이 준 것 — 페이지가 준 값이 아니다.
  assert.match(fn, /const login = await workspaceLogin\(target\);/);
  assert.match(fn, /return uploadAiLogin\(\{ fetchImpl: fetch, gateway: login\.gateway, token: login\.token, harness: v\.harness, purpose: v\.purpose, auth: got\.auth \}\);/);
  //  로그인 글(got.auth)이 쓰이는 자리는 올리기 한 곳뿐이다 — 답 · 진행 알림 · 로그로 가지 않는다.
  assert.equal(fn.split("got.auth").length - 1, 1, "로그인 글을 올리기 말고 다른 데도 쓴다");
  assert.ok(!/webProgress\([^)]*got|console\.\w+\([^)]*got|sendWeb\([^)]*got/.test(fn), "로그인 결과를 화면 · 로그로 보낸다");
  //  임시 홈은 라이블리 폴더 아래 난수 자리 · 0700.
  assert.match(main, /const AI_LOGIN_DIR = join\(LIVELY_DIR, "ai-login"\);/);
  assert.match(fn, /tmpHome: join\(AI_LOGIN_DIR, randomBytes\(9\)\.toString\("hex"\)\), spawn,/);
  assert.match(fn, /mkdir: \(p\) => mkdirSync\(p, \{ recursive: true, mode: 0o700 \}\),/);
  //  앱이 뜰 때 · 창이 닫힐 때 · 끝낼 때 찌꺼기를 남기지 않는다.
  assert.match(main, /try \{ rmSync\(AI_LOGIN_DIR, \{ recursive: true, force: true \}\); \} catch \{/);
  assert.equal(main.split("if (aiLoginRun) aiLoginRun.ctl.abort();").length - 1, 3, "취소 채널 · 창 닫힘 · 종료 세 곳에서 멈추지 않는다");
  //  다시 열기 — 메인이 받아 둔 주소만, 허용 출처일 때만.
  const ro = main.slice(main.indexOf("onComputer(IPC_WEB.COMPUTER_AI_LOGIN_REOPEN,"), main.indexOf("onComputer(IPC_WEB.COMPUTER_SETUP_SKIP,"));
  assert.match(ro, /onComputer\(IPC_WEB\.COMPUTER_AI_LOGIN_REOPEN, async \(\) => \{/, "다시 열기가 페이지의 값을 받는다");
  assert.match(ro, /new URL\(u\)\.origin === LOGIN_URL_ORIGIN/);
  assert.ok(ro.indexOf("LOGIN_URL_ORIGIN") < ro.indexOf("shell.openExternal(u)"), "출처를 보기 전에 연다");
});

test("L14 배선 — 설치 루틴: 줄이 있는 걸음만 밟고, 도구만 깐 판은 «나중에» 표시를 지우지 않는다", () => {
  const main = read("./main.mjs");
  const at = main.indexOf("async function applySetup(");
  const fn = main.slice(at, main.indexOf("\n}\n", at));
  assert.match(fn, /const hasRow = \(id\) => rows\.some\(\(r\) => r\.id === id\);/);
  const wr = fn.indexOf('if (hasRow("workroot")) {'), nd = fn.indexOf('if (hasRow("node")) {');
  assert.ok(wr > 0 && nd > wr, "작업 폴더 · 노드 걸음이 줄 유무를 보지 않는다");
  assert.ok(fn.indexOf('start("work-root-add"') > wr && fn.indexOf('start("node-start"') > nd, "줄이 없어도 그 걸음을 밟는다");
  assert.match(fn, /if \(res\.ok && rows\.some\(\(r\) => r\.id === "workroot"\)\) \{ try \{ rmSync\(SETUP_SKIPPED_FILE/);
  //  로그인 걸음은 한 함수다 — 설치와 AI 로그인이 같은 판정(화면의 워크스페이스와 서버의 답이 같은가)을 쓴다.
  assert.match(fn, /const login = await workspaceLogin\(target\);/);
  const wl = main.slice(main.indexOf("async function workspaceLogin(target) {"), at);
  assert.match(wl, /if \(normGateway\(g\.gateway\) !== normGateway\(target\.gateway\)\) return \{ ok: false,/, "서버가 답한 곳이 화면과 달라도 건다");
});
