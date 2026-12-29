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
//   L14 배선: 채널 등록 · preload 두 칸 · 메인이 순서 함수에 무엇을 잇나 · 토큰이 화면으로 안 간다
//   L15 도구만 까는 줄 목록 · 확인 창                L16 설치할 도구 목록(이미 연결된 것 + 이 도구)
//   L17 Windows 는 나무째 끝낸다(취소 · 상한) / 그 밖의 OS · 번호 없음은 아니다   L18 오류 글에 이 컴퓨터의 경로가 없다
//   L19 주소는 줄이 끝난 뒤에만 알린다              L20 올리기: 리다이렉트 금지 · 취소
//   L21 한 판의 순서(aiLoginFlow): 도구 확인 · 설치 · 로그인 · 대상 재확인 · 토큰 · 올리기, 걸음마다 취소
//   L22 로그인 자리(createAiLoginSlot): 한 번에 하나 · 비우기 · 동시 요청 · 던짐   L23 대상 비교
//  ⚠ 가짜 경로는 node:path 의 join 으로 짓는다 — 모듈이 그 OS 의 구분자로 잇기 때문에 글자로 박으면 Windows CI 에서 어긋난다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { join, delimiter } from "node:path";
import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { spawn as realSpawn } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  AI_LOGIN_LOCAL, AI_LOGIN_PURPOSES, AI_LOGIN_TIMEOUT_MS, AUTH_FILE_MAX, LOGIN_URL_ORIGIN, IMPORT_PATH,
  parseAiLoginArg, findHarnessBin, localLoginLaunch, loginUrlOf, readLocalAuth, runLocalAiLogin, uploadAiLogin, toolsWith, maskLoginText,
  hideLocalPaths, sameLoginTarget, aiLoginFlow, createAiLoginSlot,
  AI_LOGIN_PC, PC_LOGIN_POKE, parseAiPcLoginArg, readPcLoginStatus, stripTerm, pcLoginUrlOf, pcLoginUrlReady, pcLaunch, pcLoginStatus, runPcAiLogin, aiPcLoginFlow,
} from "./ai-login-local.mjs";
import { setupRows, aiToolInstallConfirmSpec } from "./computer-bridge.mjs";
import { HARNESS_ORDER } from "./harness-detect.mjs";
import { IPC_WEB } from "./ipc-contract.mjs";
import { signOutPcAi } from "./ai-login-local.mjs";

test("PC logout uses only the selected tool after consent and verifies the result", async () => {
  for (const harness of ["claude", "codex"]) {
    const w = world({ plan(c, log) {
      if (log.spawns.length === 1) return c.emit("close", 0);
      if (harness === "claude") c.stdout.emit("data", '{"loggedIn":false}');
      else c.stderr.emit("data", "Not logged in");
      c.emit("close", 1);
    } });
    let poked = 0;
    const opts = { harness, bin: "/fixture/tool", spawn: w.spawn, platform: "darwin", env: {}, confirm: async () => true, poke: () => poked++ };
    assert.equal((await signOutPcAi({ ...opts, harness: "other" })).ok, false);
    assert.equal((await signOutPcAi({ ...opts, confirm: async () => false })).cancelled, true);
    assert.equal(w.spawns.length, 0);
    assert.deepEqual(await signOutPcAi(opts), { ok: true });
    assert.equal(poked, 1);
    assert.deepEqual(w.spawns.map(s => s.args), harness === "claude" ? [["auth", "logout"], ["auth", "status", "--json"]] : [["logout"], ["login", "status"]]);
    const stillIn = world({ plan(c) { c.stdout.emit("data", '{"loggedIn":true}'); c.emit("close", 0); } });
    assert.equal((await signOutPcAi({ ...opts, spawn: stillIn.spawn })).ok, false);
  }
});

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
const HOME = join("/Users", "tester");
const TMP = join(HOME, ".lively", "ai-login", "abc123");
const BIN = join(HOME, ".local", "bin", "codex");

/** 가짜 프로세스 세계 — 띄운 기록 · 죽인 횟수 · 만든/지운 폴더 · 읽은 파일. plan 이 띄운 뒤의 일을 정한다. */
function world({ files = {}, plan = (c) => c.emit("close", 0), spawnThrows = false, mkdirThrows = false, pid = 4321, treeKill = "close" } = {}) {
  const w = { spawns: [], kills: 0, treeKills: [], seq: [], mkdirs: [], rms: [], reads: [], child: null };
  w.spawn = (cmd, args, opts) => {
    //  나무째 종료 명령은 로그인 프로세스가 아니다 — 따로 적는다(plan 을 다시 돌리지 않는다). treeKill = 그 명령의 끝(close · error · throw · hang).
    if (/taskkill/i.test(String(cmd))) {
      w.treeKills.push({ cmd, args: [...args], opts }); w.seq.push("tree");
      if (treeKill === "throw") throw new Error("ENOENT");
      const k = new EventEmitter();
      if (treeKill !== "hang") setTimeout(() => { w.seq.push(`tree-${treeKill}`); k.emit(treeKill, treeKill === "close" ? 0 : new Error("EPERM")); }, 2);
      return k;
    }
    w.spawns.push({ cmd, args: [...args], opts });
    if (spawnThrows) throw new Error("ENOENT");
    const c = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    c.pid = pid;
    c.kill = () => { w.kills++; w.seq.push("kill"); };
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
const AUTH_AT = join(TMP, "auth.json");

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
  const brew = join("/opt", "homebrew", "bin");
  const env = { PATH: [join("/usr", "bin"), brew].join(delimiter) };
  assert.equal(findHarnessBin({ id: "codex", exists: fsOf(BIN), env, home: HOME, platform: "darwin" }), BIN);
  assert.equal(findHarnessBin({ id: "codex", exists: fsOf(join(brew, "codex"), BIN), env, home: HOME, platform: "darwin" }), join(brew, "codex"), "PATH 가 먼저다");
  assert.equal(findHarnessBin({ id: "codex", exists: fsOf(join("/usr", "bin", "claude")), env, home: HOME, platform: "darwin" }), null);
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
    c.stderr.emit("data", `Error: port in use ${REFRESH} while writing ${AUTH_AT} (see ${join(HOME, ".codex", "log")})\nhttps://auth.openai.com/oauth/authorize?state=zzz\n`);
    c.emit("close", 1);
  } });
  const r = await w.run();
  assert.equal(r.ok, false); assert.equal(r.reason, "failed");
  assert.match(r.error, /port in use/);
  //  L18 — 이 글은 원격 페이지로 간다. 임시 홈 · 사용자 홈 경로(= 계정 이름)가 실리지 않는다.
  assert.ok(!r.error.includes(TMP), `임시 홈 경로가 사유에 남았다: ${r.error}`);
  assert.ok(!r.error.includes(HOME), `사용자 홈 경로가 사유에 남았다: ${r.error}`);
  assert.ok(!r.error.includes("abc123"), "임시 폴더 이름이 사유에 남았다");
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
  //  L19a — 앞 조각만 보고 알리면 잘린 주소다([브라우저 다시 열기] 가 그것을 연다).
  assert.equal(urls[0], "https://auth.openai.com/oauth/authorize?state=abc", "조각난 주소를 잘린 채로 알렸다");
  //  L19b — 줄이 끝나기 전에는 알리지 않고, 끝나면 알린다.
  const seen = []; const at = [];
  const w3 = world({ files: { [AUTH_AT]: authText() }, plan: (c) => {
    c.stdout.emit("data", "https://auth.openai.com/oauth/authorize?state=whole"); at.push(seen.length);
    c.stdout.emit("data", "\n"); at.push(seen.length);
    c.emit("close", 0);
  } });
  await w3.run({ onUrl: (u) => seen.push(u) });
  assert.deepEqual(at, [0, 1], "줄이 끝나기 전에 알렸거나 끝난 뒤에도 알리지 않았다");
  assert.deepEqual(seen, ["https://auth.openai.com/oauth/authorize?state=whole"]);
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
  const MAIL = ["who.am-i", "example.co.kr"].join("@");
  const out = maskLoginText(`a ${API_KEY} b ${REFRESH} c ${WS_TOKEN} d ${long} e 0123456789abcdef0123456789abcdef01234567 f (${MAIL}) g`);
  for (const secret of [API_KEY, REFRESH, WS_TOKEN, long, MAIL]) assert.ok(!out.includes(secret), `남았다: ${secret.slice(0, 8)}…`);
  assert.ok(!out.includes("@"), "(#6237) 이메일의 일부가 남았다");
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
test("L16b ★ #6173 배선만 남고 이 PC 에 없는 도구는 «이미 연결된 것» 이 아니다 — ChatGPT 연결이 Claude Code 를 깔지 않는다", () => {
  //  Codex 만 고른 윈도우 PC: 구 CLI 가 ~/.claude 훅을 박아 harnessWired.claude 가 참인데 Claude Code 는 없다.
  assert.deepEqual(toolsWith(HARNESS_ORDER, { claude: true }, "codex", []), ["codex"], "이 PC 에 없는 Claude Code 를 함께 깐다");
  assert.deepEqual(toolsWith(HARNESS_ORDER, { claude: true, grok: true }, "codex", ["grok"]), ["codex", "grok"], "있고 연결된 것은 그대로 둔다");
  assert.deepEqual(toolsWith(HARNESS_ORDER, {}, "codex", []), ["codex"], "누른 도구는 없어도 늘 싣는다(그걸 까려는 것이다)");
  assert.deepEqual(toolsWith(HARNESS_ORDER, { claude: true }, "codex"), ["claude", "codex"], "detected 를 안 주면 종전대로(구 호출부)");
});

// ── L17 Windows 는 나무째 끝낸다 ─────────────────────────────────────────────
const WIN_CMD = "C:\\Users\\t\\AppData\\Roaming\\npm\\codex.cmd";
const WIN_TMP = "C:\\Users\\t\\.lively\\ai-login\\abc123";
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const winRun = (w, over = {}) => w.run({ platform: "win32", bin: WIN_CMD, tmpHome: WIN_TMP, env: { Path: "C:\\npm", SystemRoot: "D:\\WinNT" }, ...over });

test("L17a 윈도우 취소 — 띄운 프로세스 번호로 나무째 끝낸다(.cmd 는 cmd.exe 뒤에 CLI 가 있다)", async () => {
  const ctl = new AbortController();
  const w = world({ plan: () => ctl.abort() });
  const r = await winRun(w, { signal: ctl.signal });
  assert.equal(r.reason, "cancelled");
  assert.equal(w.spawns.length, 1);
  assert.equal(w.spawns[0].opts.shell, true, "이 시험은 셸을 거쳐 띄우는 경우를 본다");
  assert.equal(w.treeKills.length, 1, "나무째 끝내지 않았다 — 로그인 포트를 쥔 CLI 가 남는다");
  assert.deepEqual(w.treeKills[0].args, ["/PID", "4321", "/T", "/F"]);
  assert.equal(w.treeKills[0].cmd, "D:\\WinNT\\System32\\taskkill.exe", "PATH 의 아무 taskkill 을 부른다");
  assert.equal(w.treeKills[0].opts.shell, undefined, "종료 명령을 셸로 띄운다");
  //  ★ 순서 — 나무째 종료가 끝나기 전에 띄운 프로세스를 직접 끝내면 그 명령이 뿌리를 못 찾아 자식이 남는다(실측 test-windows).
  assert.deepEqual(w.seq, ["tree"], `나무째 종료가 끝나기 전에 직접 끝냈다: ${w.seq.join(" → ")}`);
  await tick(10);
  assert.deepEqual(w.seq, ["tree", "tree-close", "kill"], `순서: ${w.seq.join(" → ")}`);
  assert.equal(w.kills, 1, "나무째 종료 뒤에 띄운 프로세스 자체를 끝내지 않는다");
});

test("L17 종료 명령이 안 될 때 — 못 띄우면 곧바로, 오류로 끝나면 그 뒤에 띄운 프로세스를 직접 끝낸다", async () => {
  const c1 = new AbortController();
  const thrown = world({ plan: () => c1.abort(), treeKill: "throw" });
  await winRun(thrown, { signal: c1.signal });
  assert.deepEqual(thrown.seq, ["tree", "kill"], "종료 명령을 못 띄웠는데 프로세스를 그대로 둔다");
  const c2 = new AbortController();
  const errored = world({ plan: () => c2.abort(), treeKill: "error" });
  await winRun(errored, { signal: c2.signal });
  await tick(10);
  assert.deepEqual(errored.seq, ["tree", "tree-error", "kill"]);
});

test("L17b 윈도우 상한 — 시간 초과도 나무째 끝낸다, 시스템 폴더를 모르면 기본 자리", async () => {
  const w = world({ plan: () => { /* 끝나지 않는다 */ } });
  const r = await winRun(w, { timeoutMs: 15, env: { Path: "C:\\npm" } });
  assert.equal(r.reason, "timeout");
  assert.equal(w.treeKills.length, 1);
  assert.deepEqual(w.treeKills[0].args, ["/PID", "4321", "/T", "/F"]);
  assert.equal(w.treeKills[0].cmd, "C:\\Windows\\System32\\taskkill.exe");
  await tick(10);
  assert.deepEqual(w.seq, ["tree", "tree-close", "kill"]);
});

test("L17c · d 나무째 종료를 부르지 않는 경우 — 그 밖의 OS, 프로세스 번호가 없을 때, 정상 종료", async () => {
  const c1 = new AbortController();
  const mac = world({ plan: () => c1.abort() });
  assert.equal((await mac.run({ signal: c1.signal })).reason, "cancelled");
  assert.equal(mac.treeKills.length, 0, "macOS 에서 윈도우 명령을 불렀다");
  assert.equal(mac.kills, 1);
  for (const pid of [null, 0, -1, "4321", 1.5]) {
    const ctl = new AbortController();
    const w = world({ plan: () => ctl.abort(), pid });
    assert.equal((await winRun(w, { signal: ctl.signal })).reason, "cancelled");
    assert.equal(w.treeKills.length, 0, `번호가 ${String(pid)} 인데 종료 명령을 불렀다`);
    assert.equal(w.kills, 1);
  }
  const ok = world({ files: { [join(WIN_TMP, "auth.json")]: authText() } });
  await winRun(ok);
  assert.equal(ok.treeKills.length, 0, "잘 끝난 로그인에 종료 명령을 불렀다");
  assert.equal(ok.kills, 0);
});

//  실물 — 가짜 spawn 은 «종료 명령을 불렀다» 까지만 본다. 그 명령이 `.cmd` 뒤의 프로세스를 정말 끝내는지는 Windows 에서만 볼 수 있다
//   (CI 의 test-windows 가 돈다). `.cmd` 가 띄운 node 가 제 번호를 파일에 적고 계속 돈다 = 로그인 포트를 쥔 CLI 의 자리.
test("L17 실물(Windows 에서만) — 취소하면 .cmd 가 띄운 프로세스까지 끝난다", { skip: process.platform !== "win32" }, async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const dir = mkdtempSync(join(tmpdir(), "ailogin-kill-"));
  try {
    const pidFile = join(dir, "child.pid");
    const child = join(dir, "child.mjs");
    writeFileSync(child, 'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);\n');
    const cmd = join(dir, "codex.cmd");
    writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${child}" "${pidFile}"\r\n`);
    const ctl = new AbortController();
    const p = runLocalAiLogin({
      harness: "codex", bin: cmd, tmpHome: join(dir, "home"), spawn: realSpawn,
      mkdir: (x) => mkdirSync(x, { recursive: true }), rm: (x) => rmSync(x, { recursive: true, force: true }), readFile: (x) => readFileSync(x, "utf8"),
      env: process.env, platform: "win32", signal: ctl.signal, timeoutMs: 60_000,
    });
    let pid = 0;
    for (let i = 0; i < 150 && !pid; i++) { await wait(100); try { pid = Number(readFileSync(pidFile, "utf8")) || 0; } catch { /* 아직 안 떴다 */ } }
    assert.ok(pid > 0, "배선 — .cmd 가 띄운 프로세스가 뜨지 않았다(이 시험이 아무것도 보지 못한다)");
    const aliveNow = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    assert.equal(aliveNow(), true, "배선 — 취소 전인데 이미 없다");
    ctl.abort();
    assert.equal((await p).reason, "cancelled");
    let alive = true;
    for (let i = 0; i < 100 && alive; i++) { await wait(100); alive = aliveNow(); }
    if (alive) { try { process.kill(pid); } catch { /* 치우기 */ } }
    assert.equal(alive, false, "취소했는데 .cmd 뒤의 프로세스가 남았다 — 로그인 포트를 계속 쥔다");
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 러너가 치운다 */ }
  }
});

// ── L18 경로 가림 ────────────────────────────────────────────────────────────
test("L18 경로 가림 — 긴 경로부터 ~ 로, 비었거나 한 글자인 경로 · 목록이 아닌 값은 글을 건드리지 않는다", () => {
  assert.equal(hideLocalPaths(`open ${AUTH_AT} and ${join(HOME, "x")}`, [HOME, TMP]), `open ${join("~", "auth.json")} and ${join("~", "x")}`);
  const text = "a/b/c at / and C:\\x";
  for (const paths of [[], [""], ["/"], [null, undefined, 3, {}], null, undefined, "nope"]) assert.equal(hideLocalPaths(text, paths), text, `글이 바뀌었다: ${JSON.stringify(paths)}`);
  assert.equal(hideLocalPaths(null, [HOME]), "");
  assert.equal(hideLocalPaths(undefined, [HOME]), "");
});

// ── L20 올리기: 리다이렉트 금지 · 취소 ───────────────────────────────────────
test("L20a 올리기 — 리다이렉트를 따라가지 않는다(본문이 로그인 파일이다)", async () => {
  const n = net(200, { ok: true });
  await up(n);
  assert.equal(n.calls[0].init.redirect, "error");
});

test("L20b · c 올리기 취소 — 이미 취소됐으면 보내지 않고, 보내는 중 취소되면 cancelled, 신호가 없으면 종전과 같다", async () => {
  const pre = new AbortController(); pre.abort();
  const n1 = net(200, { ok: true });
  const r1 = await up(n1, { signal: pre.signal });
  assert.equal(r1.ok, false); assert.equal(r1.reason, "cancelled"); assert.equal(r1.cancelled, true);
  assert.equal(n1.calls.length, 0, "취소된 로그인을 보냈다");
  const mid = new AbortController();
  const seen = [];
  const r2 = await uploadAiLogin({
    fetchImpl: async (_url, init) => { seen.push(init.signal); mid.abort(); throw new Error("aborted"); },
    gateway: "https://ws.example.com", token: WS_TOKEN, harness: "codex", purpose: "login", auth: authText(), signal: mid.signal,
  });
  assert.equal(r2.reason, "cancelled", "취소를 연결 실패로 말한다");
  assert.ok(seen[0] && typeof seen[0].aborted === "boolean", "보내는 요청에 멈춤 신호가 없다");
  assert.equal(seen[0].aborted, true, "취소가 보내는 요청에 닿지 않는다");
  const n3 = net(200, { ok: true });
  assert.deepEqual(await up(n3), { ok: true });
  assert.equal((await up(net(0, "", { throws: true }))).reason, "upload", "신호 없이 던진 것을 취소로 말한다");
});

// ── L21 한 판의 순서 ─────────────────────────────────────────────────────────
/** 가짜 배선 — 부른 순서를 적는다. bins = findBin 이 차례로 돌려줄 값(마지막 값을 되풀이). */
function flow({ bins = [BIN], ...over } = {}) {
  const f = { log: [], ctl: new AbortController(), uploaded: null };
  const left = [...bins];
  f.d = {
    harness: "codex", purpose: "headless", signal: f.ctl.signal, missingText: "MISSING",
    findBin: () => { f.log.push("findBin"); return left.length > 1 ? left.shift() : left[0]; },
    confirmInstall: async () => { f.log.push("confirm"); return true; },
    install: async () => { f.log.push("install"); return { ok: true }; },
    progress: () => { f.log.push("progress"); },
    login: async (bin) => { f.log.push(`login:${bin}`); return { ok: true, auth: "AUTH-TEXT" }; },
    sameTarget: () => { f.log.push("same"); return true; },
    workspaceLogin: async () => { f.log.push("wslogin"); return { ok: true, cloud: true, gateway: "https://ws.example.com", token: WS_TOKEN }; },
    upload: async (u) => { f.log.push("upload"); f.uploaded = u; return { ok: true }; },
    ...over,
  };
  f.run = () => aiLoginFlow(f.d);
  return f;
}
const never = (f, ...names) => { for (const n of names) assert.ok(!f.log.some((l) => l === n || l.startsWith(`${n}:`)), `${n} 를 불렀다: ${f.log.join(" → ")}`); };

test("L21a · k 도구가 있으면 묻지 않고 — 알림 → 로그인 → 대상 재확인 → 토큰 → 올리기, 올리는 값의 출처", async () => {
  const f = flow();
  assert.deepEqual(await f.run(), { ok: true });
  assert.deepEqual(f.log, ["findBin", "progress", `login:${BIN}`, "same", "wslogin", "upload"]);
  assert.deepEqual(Object.keys(f.uploaded).sort(), ["auth", "gateway", "harness", "purpose", "signal", "token"]);
  assert.equal(f.uploaded.gateway, "https://ws.example.com");
  assert.equal(f.uploaded.token, WS_TOKEN);
  assert.equal(f.uploaded.auth, "AUTH-TEXT");
  assert.equal(f.uploaded.harness, "codex"); assert.equal(f.uploaded.purpose, "headless");
  assert.equal(f.uploaded.signal, f.ctl.signal, "올리기가 취소를 못 듣는다");
});

test("L21b 도구 없음 · 확인에서 취소 — cancelled, 설치도 로그인도 하지 않는다", async () => {
  const f = flow({ bins: [null], confirmInstall: async () => { f.log.push("confirm"); return false; } });
  const r = await f.run();
  assert.equal(r.ok, false); assert.equal(r.reason, "cancelled"); assert.equal(r.cancelled, true);
  assert.deepEqual(f.log, ["findBin", "confirm"]);
});

test("L21c · d 도구 없음 · 승인 — 깐 뒤 찾으면 잇고, 그래도 없으면 no-tool(설치 오류 글 · 없으면 기본 글)", async () => {
  const ok = flow({ bins: [null, BIN] });
  assert.deepEqual(await ok.run(), { ok: true });
  assert.deepEqual(ok.log, ["findBin", "confirm", "install", "findBin", "progress", `login:${BIN}`, "same", "wslogin", "upload"]);
  const a = flow({ bins: [null], install: async () => { a.log.push("install"); return { ok: false, error: "설치 실패 글" }; } });
  const ra = await a.run();
  assert.equal(ra.reason, "no-tool"); assert.equal(ra.error, "설치 실패 글");
  never(a, "progress", "login", "wslogin", "upload");
  const b = flow({ bins: [null] });
  const rb = await b.run();
  assert.equal(rb.reason, "no-tool"); assert.equal(rb.error, "MISSING");
  never(b, "progress", "login", "upload");
});

test("L21e 설치 중 취소 — 설치가 끝난 뒤 cancelled, 로그인을 띄우지 않는다", async () => {
  const f = flow({ bins: [null, BIN], install: async () => { f.log.push("install"); f.ctl.abort(); return { ok: true }; } });
  const r = await f.run();
  assert.equal(r.reason, "cancelled"); assert.equal(r.cancelled, true);
  never(f, "progress", "login", "wslogin", "upload");
  //  취소했고 도구도 끝내 없다 — 사람이 멈춘 것이다. «못 찾았다» 는 오류로 말하지 않는다.
  const h = flow({ bins: [null], install: async () => { h.log.push("install"); h.ctl.abort(); return { ok: false, error: "설치 실패 글" }; } });
  const rh = await h.run();
  assert.equal(rh.reason, "cancelled", `취소를 ${rh.reason} 로 말한다`); assert.equal(rh.cancelled, true);
  never(h, "progress", "login", "upload");
  //  시작부터 취소돼 있었다(도구는 있다) — 알리지도 띄우지도 않는다.
  const g = flow(); g.ctl.abort();
  assert.equal((await g.run()).reason, "cancelled");
  never(g, "progress", "login", "upload");
});

test("L21f 로그인이 안 됐다 — 그 사유 그대로, 토큰 받기 · 올리기를 하지 않는다", async () => {
  for (const reason of ["failed", "timeout", "no-tool"]) {
    const f = flow({ login: async () => { f.log.push("login"); return { ok: false, reason, error: "글" }; } });
    assert.deepEqual(await f.run(), { ok: false, reason, error: "글" });
    never(f, "same", "wslogin", "upload");
  }
  const c = flow({ login: async () => ({ ok: false, reason: "cancelled", error: "취소했습니다." }) });
  assert.deepEqual(await c.run(), { ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." });
  never(c, "wslogin", "upload");
  //  모양이 다른 답 — 성공으로 읽지 않고, 받은 것을 통째로 돌려주지도 않는다(로그인 글이 화면까지 따라가지 않게 두 칸만 옮긴다).
  for (const odd of [null, undefined, { ok: "true", auth: "LEAK-ME" }, { ok: false, reason: "failed", error: "글", auth: "LEAK-ME" }, { ok: false, reason: 7, error: {} }]) {
    const f = flow({ login: async () => odd });
    const r = await f.run();
    assert.equal(r.ok, false, `이상한 답을 성공으로 읽었다: ${JSON.stringify(odd)}`);
    assert.deepEqual(Object.keys(r).sort(), ["error", "ok", "reason"], `다른 칸이 실렸다: ${JSON.stringify(r)}`);
    assert.equal(typeof r.reason, "string"); assert.equal(typeof r.error, "string"); assert.ok(r.error);
    assert.ok(!JSON.stringify(r).includes("LEAK-ME"), "로그인 글이 답에 실렸다");
    never(f, "wslogin", "upload");
  }
});

test("L21g 로그인 성공 직후 취소 — cancelled, 토큰도 받지 않고 올리지 않는다", async () => {
  const f = flow({ login: async () => { f.log.push("login"); f.ctl.abort(); return { ok: true, auth: "AUTH-TEXT" }; } });
  const r = await f.run();
  assert.equal(r.reason, "cancelled"); assert.equal(r.cancelled, true);
  assert.equal(JSON.stringify(r).includes("AUTH-TEXT"), false, "취소한 답에 로그인 글이 실렸다");
  never(f, "same", "wslogin", "upload");
});

test("L21h 로그인하는 동안 보는 워크스페이스가 바뀌었다 — target, 토큰도 받지 않고 올리지 않는다(확인 함수가 없거나 던져도)", async () => {
  for (const sameTarget of [() => false, () => "yes", () => 1, () => { throw new Error("x"); }, undefined, null]) {
    const f = flow({ sameTarget });
    const r = await f.run();
    assert.equal(r.ok, false); assert.equal(r.reason, "target", `올렸다: ${String(sameTarget)}`);
    assert.equal(typeof r.error, "string");
    never(f, "wslogin", "upload");
  }
});

test("L21i · j 토큰 받기 — 실패면 target(그 글), 받는 중 취소면 cancelled, 어느 쪽도 올리지 않는다", async () => {
  const a = flow({ workspaceLogin: async () => ({ ok: false, error: "다시 로그인하세요." }) });
  assert.deepEqual(await a.run(), { ok: false, reason: "target", error: "다시 로그인하세요." });
  never(a, "upload");
  for (const odd of [null, undefined, { ok: false }, { gateway: "https://x", token: "t" }]) {
    const f = flow({ workspaceLogin: async () => odd });
    const r = await f.run();
    assert.equal(r.reason, "target"); assert.ok(r.error);
    never(f, "upload");
  }
  const c = flow({ workspaceLogin: async () => { c.ctl.abort(); return { ok: true, gateway: "https://ws.example.com", token: WS_TOKEN }; } });
  assert.equal((await c.run()).reason, "cancelled");
  never(c, "upload");
});

test("L21 올리기의 답이 그대로 나간다 — unsupported · upload", async () => {
  for (const out of [{ ok: false, reason: "unsupported", error: "코드로" }, { ok: false, reason: "upload", error: "저장 실패" }]) {
    const f = flow({ upload: async () => out });
    assert.deepEqual(await f.run(), out);
  }
});

// ── L22 로그인 자리 ──────────────────────────────────────────────────────────
/** 취소 신호를 받으면 조금 뒤에 끝나는 일 — 진짜 로그인처럼(프로세스를 끝내고 폴더를 지운 뒤에 답한다). */
const abortable = (r) => new Promise((res) => r.ctl.signal.addEventListener("abort", () => setTimeout(() => res({ ok: false, reason: "cancelled" }), 5), { once: true }));

test("L22a · b 자리 — 도는 동안 차 있고 끝나면 비며 끝 알림은 한 번, 찬 자리에서는 시작하지 않는다", async () => {
  const slot = createAiLoginSlot();
  assert.equal(slot.current(), null);
  let ends = 0, release, second = 0;
  const run = slot.start(() => new Promise((r) => { release = r; }), { onEnd: () => { ends++; } });
  assert.equal(slot.current(), run);
  assert.ok(run.ctl instanceof AbortController); assert.equal(run.url, null);
  assert.equal(slot.start(() => { second++; return { ok: true }; }), null, "찬 자리에서 또 시작했다");
  assert.equal(second, 0, "거절한 일을 불렀다");
  assert.equal(ends, 0);
  release({ ok: true });
  assert.deepEqual(await run.done, { ok: true });
  assert.equal(slot.current(), null, "끝났는데 자리가 차 있다");
  assert.equal(ends, 1);
  assert.ok(slot.start(() => ({ ok: true })), "비었는데 시작하지 못한다");
});

test("L22c 비우기 — 도는 것에 취소를 주고, 그것이 끝난 뒤에 돌아온다", async () => {
  const slot = createAiLoginSlot();
  const order = [];
  const run = slot.start(abortable);
  run.done.then(() => order.push("ended"));
  await slot.clear(); order.push("cleared");
  assert.equal(run.ctl.signal.aborted, true);
  assert.deepEqual(order, ["ended", "cleared"], "도는 것이 끝나기 전에 돌아왔다");
  assert.equal(slot.current(), null);
});

test("L22d 두 요청이 동시에 — 먼저 온 것만 자리를 잡고 나중 것은 찬 자리를 본다", async () => {
  const slot = createAiLoginSlot();
  const first = slot.start(abortable);
  const got = [];
  const req = async (name) => {
    await slot.clear();
    if (slot.current()) { got.push(`${name}:busy`); return; }
    slot.start(() => new Promise(() => { /* 계속 돈다 */ }));
    got.push(`${name}:start`);
  };
  await Promise.all([req("B"), req("C")]);
  assert.equal(first.ctl.signal.aborted, true);
  assert.deepEqual(got, ["B:start", "C:busy"]);
});

test("L22e 일이 던진다 — 자리가 비고 끝 알림이 가며, 답은 오류 변환 함수의 값(없거나 던지면 기본 답)", async () => {
  const slot = createAiLoginSlot();
  let ends = 0;
  const a = slot.start(async () => { throw new Error("boom"); }, { onEnd: () => { ends++; }, onError: (e) => ({ ok: false, reason: "failed", error: `E:${e.message}` }) });
  assert.deepEqual(await a.done, { ok: false, reason: "failed", error: "E:boom" });
  assert.equal(slot.current(), null); assert.equal(ends, 1);
  const b = slot.start(() => { throw new Error("sync"); });
  const rb = await b.done;
  assert.equal(rb.ok, false); assert.equal(rb.reason, "failed");
  assert.equal(slot.current(), null);
  const c = slot.start(async () => { throw new Error("x"); }, { onError: () => { throw new Error("y"); }, onEnd: () => { throw new Error("z"); } });
  const rc = await c.done;
  assert.equal(rc.reason, "failed", "변환 함수 · 끝 알림이 던지면 답이 사라진다");
  assert.equal(slot.current(), null);
});

test("L22f 도는 것이 없을 때 취소 · 비우기는 아무 일도 하지 않는다", async () => {
  const slot = createAiLoginSlot();
  slot.abort();
  await slot.clear();
  assert.equal(slot.current(), null);
  const run = slot.start(() => ({ ok: true }));
  assert.equal(run.ctl.signal.aborted, false, "앞선 취소가 새 판에 남았다");
  await run.done;
});

// ── L23 대상 비교 ────────────────────────────────────────────────────────────
test("L23 대상 비교 — 방식 · 주소 · 워크스페이스가 모두 같을 때만 같다", () => {
  const acc = { mode: "account", gateway: "https://a.example.com", workspaceId: "w1" };
  const tok = { mode: "token", gateway: "https://corp.example.com" };
  assert.equal(sameLoginTarget(acc, { ...acc }), true);
  assert.equal(sameLoginTarget(tok, { ...tok }), true);
  assert.equal(sameLoginTarget(acc, { ...acc, workspaceId: "w2" }), false, "다른 워크스페이스");
  assert.equal(sameLoginTarget(acc, { ...acc, gateway: "https://b.example.com" }), false, "다른 주소");
  assert.equal(sameLoginTarget(tok, { ...tok, gateway: "https://other.example.com" }), false, "다른 회사 서버");
  assert.equal(sameLoginTarget(acc, { mode: "token", gateway: acc.gateway }), false, "다른 로그인 방식");
  assert.equal(sameLoginTarget(tok, { mode: "account", gateway: tok.gateway }), false, "주소가 같아도 로그인 방식이 다르면 다른 대상이다");
  for (const bad of [null, undefined, {}, { error: "먼저 로그인하세요." }, { ...acc, error: "x" }, { mode: "account" }, { gateway: "https://a.example.com" }, "x"]) {
    assert.equal(sameLoginTarget(acc, bad), false, `같다고 했다: ${JSON.stringify(bad)}`);
    assert.equal(sameLoginTarget(bad, acc), false);
    assert.equal(sameLoginTarget(bad, bad), false);
  }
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

test("L14 배선 — 메인: 입력 · 자리 · 창을 본 뒤 순서 함수에 맡기고, 로그인 글은 메인의 손을 거치지 않는다", () => {
  //  순서 · 취소 판단은 aiLoginFlow · createAiLoginSlot 의 일이다(L21 · L22 가 동작으로 본다). 여기는 메인이 그 둘에 **무엇을 잇는가**.
  const main = read("./main.mjs");
  const at = main.indexOf("async function computerAiLogin(arg) {");
  assert.ok(at > 0, "computerAiLogin 이 없다");
  const fn = main.slice(at, main.indexOf("\n}\n", at));
  const order = (a, b, why) => { const i = fn.indexOf(a), j = fn.indexOf(b); assert.ok(i >= 0 && j >= 0 && i < j, why); };
  order("const v = parseAiLoginArg(arg);", "await aiLoginSlot.clear();", "입력을 거르기 전에 도는 로그인을 멈춘다");
  order("await aiLoginSlot.clear();", 'if (running || computerBusy || signingIn || aiLoginSlot.current()) return fail("busy", COMPUTER_BUSY);', "앞선 로그인을 멈추지 않고 «작업 중» 으로 막는다");
  //  안 보이는 화면은 브라우저를 열지 못한다. 걸 곳은 시작 전에 정한다.
  order("if (!appWinVisible() || appWin.isMinimized()) return fail(", "const run = aiLoginSlot.start(", "창이 안 보여도 로그인을 띄운다");
  order("target = aiLoginTargetNow();", "const run = aiLoginSlot.start(", "걸 곳을 정하기 전에 시작한다");
  order('if (target.error) return fail("target", target.error);', "const run = aiLoginSlot.start(", "걸 곳이 없는데 시작한다");
  assert.match(fn, /const run = aiLoginSlot\.start\(\(r\) => aiLoginFlow\(\{\s*harness: v\.harness, purpose: v\.purpose, signal: r\.ctl\.signal,/, "순서 함수에 취소 신호 · 입력을 잇지 않는다");
  //  까는 일은 네이티브 확인이 적은 그 목록으로, 도구만 — 두 걸음은 aiToolSteps 한 곳이다(#6220 연결할 때 도구만 까는 길과 같이 쓴다).
  assert.match(fn, /\.\.\.aiToolSteps\(\{ harness: v\.harness, target, service: spec\.label, tool: spec\.tool \}\),/, "로그인의 도구 설치가 공용 걸음(aiToolSteps)을 쓰지 않는다");
  const steps = main.slice(main.indexOf("function aiToolSteps("), main.indexOf("\n}\n", main.indexOf("function aiToolSteps(")));
  //  (#6250) 줄 목록은 plan() 한 곳이 짓는다 — 설치 확인과 연결 확인이 같은 목록을 쓴다(창에 적은 그대로 깐다 · 잇는다).
  assert.match(steps, /const plan = \(\) => \{[\s\S]*?const firstRun = !state\.cliFound;[\s\S]*?node: firstRun, toolsOnly: !firstRun,[\s\S]*?\n  \};/, "(#6004 N3·N4 — 처음 설정이면 작업 폴더 · 웹에서 이 PC 쓰기까지) 도구만 까는 판이 아니다");
  assert.match(steps, /confirmInstall: \(\) => \{ plan\(\); return confirmOnApp\(aiToolInstallConfirmSpec\(\{ rows, target: hostOf\(target\.gateway\), service, tool, use \}\)\); \},/, "설치 확인 창이 다르거나 줄 목록을 짓지 않고 묻는다");
  assert.match(steps, /const apply = async \(\) => \{\s*const done = await applySetup\(\{ tools, target, rows \}\);/, "확인 창에 적은 것과 다른 것을 깐다");
  assert.match(steps, /install: apply,/, "설치가 확인 창에 적은 목록(apply)으로 깔지 않는다");
  //  올리는 곳 · 토큰은 workspaceLogin(target) 이 준 것, 대상 재확인은 처음 대상과 지금 대상을 견준다.
  assert.match(fn, /sameTarget: \(\) => sameLoginTarget\(target, aiLoginTargetNow\(\)\),/);
  assert.match(fn, /workspaceLogin: \(\) => workspaceLogin\(target\),/);
  assert.match(fn, /upload: \(u\) => uploadAiLogin\(\{ fetchImpl: fetch, \.\.\.u \}\),/, "올리기에 순서 함수가 준 값 말고 다른 것을 섞는다");
  //  로그인 글은 순서 함수 안에서만 오간다 — 메인은 그 칸을 읽지 않고, 화면 · 로그로 보내지 않는다.
  assert.ok(!/\.auth\b/.test(fn), "메인이 로그인 글을 직접 만진다");
  assert.ok(!/console\.\w+\(|sendWeb\(/.test(fn), "이 함수가 무언가를 찍거나 화면으로 보낸다");
  assert.equal(fn.split("webProgress(").length - 1, 1, "진행 알림이 고정 글 한 곳이 아니다");
  //  임시 홈은 라이블리 폴더 아래 난수 자리 · 0700. 취소 신호 · 다시 열 주소는 그 판의 것.
  assert.match(main, /const AI_LOGIN_DIR = join\(LIVELY_DIR, "ai-login"\);/);
  assert.match(fn, /tmpHome: join\(AI_LOGIN_DIR, randomBytes\(9\)\.toString\("hex"\)\), spawn,/);
  assert.match(fn, /mkdir: \(p\) => mkdirSync\(p, \{ recursive: true, mode: 0o700 \}\),/);
  assert.match(fn, /env: process\.env, signal: r\.ctl\.signal, onUrl: \(u\) => \{ r\.url = u; \},/);
  //  끝나면 어떤 끝이든 «작업 중» 을 내린다.
  assert.match(fn, /onEnd: \(\) => \{ computerBusy = null; pushComputerChange\(\); \},/);
  //  앱이 뜰 때 · 창이 닫힐 때 · 끝낼 때 찌꺼기를 남기지 않는다.
  assert.match(main, /try \{ rmSync\(AI_LOGIN_DIR, \{ recursive: true, force: true \}\); \} catch \{/);
  assert.equal(main.split("aiLoginSlot.abort();").length - 1, 4, "취소 채널 · 창 닫힘 · 종료 · 종료했지만 작업이 돌아 남을 때(#6922) 네 곳에서 멈추지 않는다");
  //  다시 열기 — 메인이 받아 둔 주소만, 허용 출처일 때만.
  const ro = main.slice(main.indexOf("onComputer(IPC_WEB.COMPUTER_AI_LOGIN_REOPEN,"), main.indexOf("onComputer(IPC_WEB.COMPUTER_SETUP_SKIP,"));
  assert.match(ro, /onComputer\(IPC_WEB\.COMPUTER_AI_LOGIN_REOPEN, async \(\) => \{/, "다시 열기가 페이지의 값을 받는다");
  assert.match(ro, /const cur = aiLoginSlot\.current\(\);\s*const u = cur\?\.url;/);
  //  (#6237) 출처는 그 판의 것 — 메인이 판을 시작할 때 정한다(이 PC 의 Claude 로그인 = claude.ai). 정하지 않은 판은 종전 OpenAI 출처.
  assert.match(ro, /new URL\(u\)\.origin === \(cur\?\.origin \|\| LOGIN_URL_ORIGIN\)/);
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

// ── T · #6220 연결할 때 도구만 까는 길(aiTool) ─────────────────────────────────────────────────
//  상민 2026-12-14 «디폴트로 하네스 그냥 깔지말고, 하네스는 다른 코덱스 등처럼 가져오기에서 클로드 누르면 그때 클로드코드 깔게».
//  라이블리 설치가 Claude Code 를 저절로 깔지 않게 된 대신, 가져오기의 Claude [연결] 이 앱에게 «이 PC 에 Claude Code 가 있게» 를 청한다.
//  엣지 표(사양 spec.md T1~T9): 입력 거절 · 있으면 묻지도 깔지도 않음 · 없으면 확인 → 설치 → 다시 찾기 · 취소 · 깔고도 없음 · 설치 중 취소 ·
//   확인 창 글 · 배선 · 공용 순서(aiLoginFlow 가 같은 함수를 쓴다 — L21 이 그대로 지킨다).
const { AI_TOOL_ON_CONNECT, parseAiToolArg, ensureAiTool } = await import("./ai-login-local.mjs");

/** 가짜 배선 — 부른 순서를 적는다. bins = findBin 이 차례로 돌려줄 값(마지막 값을 되풀이). */
function tool({ bins = [BIN], ...over } = {}) {
  const f = { log: [], ctl: new AbortController() };
  const left = [...bins];
  f.d = {
    signal: f.ctl.signal, missingText: "MISSING",
    findBin: () => { f.log.push("findBin"); return left.length > 1 ? left.shift() : left[0]; },
    confirmInstall: async () => { f.log.push("confirm"); return true; },
    install: async () => { f.log.push("install"); return { ok: true }; },
    ...over,
  };
  f.run = () => ensureAiTool(f.d);
  return f;
}

test("T1 입력 — {harness:\"claude\"} 만 받는다 · 다른 AI · 다듬어야 하는 값 · 모양이 다른 값은 거절, 섞인 칸은 결과에 없다", () => {
  assert.deepEqual(parseAiToolArg({ harness: "claude" }), { ok: true, harness: "claude" });
  assert.deepEqual(parseAiToolArg({ harness: "claude", cmd: "rm -rf ~", path: "/x" }), { ok: true, harness: "claude" }, "섞인 칸이 결과에 실렸다");
  for (const bad of [null, undefined, "claude", 1, [], ["claude"], {}, { harness: "codex" }, { harness: "Claude" }, { harness: " claude" }, { harness: "claude " },
    { harness: ["claude"] }, { harness: 1 }, { harness: "toString" }, { harness: "__proto__" }, { harness: "grok" }]) {
    const r = parseAiToolArg(bad);
    assert.equal(r.ok, false, `받았다: ${JSON.stringify(bad)}`);
    assert.equal(typeof r.error, "string"); assert.ok(r.error);
  }
});
test("T1b 표 — 연결할 때 도구만 까는 AI 는 Claude 하나 · Codex 는 이 표가 아니라 로그인 길(AI_LOGIN_LOCAL)이 깐다 · 화면의 표와 같다", () => {
  assert.deepEqual(Object.keys(AI_TOOL_ON_CONNECT), ["claude"]);
  assert.deepEqual({ ...AI_TOOL_ON_CONNECT.claude }, { label: "Claude", tool: "Claude Code" });
  for (const id of Object.keys(AI_TOOL_ON_CONNECT)) {
    assert.ok(HARNESS_ORDER.includes(id), `${id} 는 앱이 아는 도구가 아니다`);
    assert.ok(!Object.hasOwn(AI_LOGIN_LOCAL, id), `${id} 가 두 길에 다 있다`);
  }
  //  화면(web/lib/app-ai-login.ts APP_TOOL_KEYS)이 다리를 부르는 AI 와 앱이 받는 AI 가 같아야 한다 — 어긋나면 [연결] 이 늘 «입력 거절» 로 실패한다.
  const web = read("../../web/lib/app-ai-login.ts");
  const m = /export const APP_TOOL_KEYS: readonly string\[\] = Object\.freeze\(\[([^\]]*)\]\);/.exec(web);
  assert.ok(m, "화면의 APP_TOOL_KEYS 를 못 찾았다");
  assert.deepEqual(m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, "")).filter(Boolean), Object.keys(AI_TOOL_ON_CONNECT));
});
test("T2 ★ 이미 있으면 묻지도 깔지도 않는다 — installed:false", async () => {
  const f = tool();
  assert.deepEqual(await f.run(), { ok: true, bin: BIN, installed: false });
  assert.deepEqual(f.log, ["findBin"]);
});
test("T3 ★ 없으면 묻고(확인) → 깔고 → 다시 찾는다 — installed:true, 확인 전엔 깔지 않는다", async () => {
  const f = tool({ bins: [null, BIN] });
  assert.deepEqual(await f.run(), { ok: true, bin: BIN, installed: true });
  assert.deepEqual(f.log, ["findBin", "confirm", "install", "findBin"]);
});
test("T4 ★ 확인에서 [취소] — cancelled, 깔지 않는다", async () => {
  const f = tool({ bins: [null], confirmInstall: async () => { f.log.push("confirm"); return false; } });
  const r = await f.run();
  assert.deepEqual(r, { ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." });
  assert.deepEqual(f.log, ["findBin", "confirm"]);
});
test("T5 깔았는데도 없다 — no-tool(설치가 준 사유 · 없으면 기본 글), 경로 칸이 없다", async () => {
  const a = tool({ bins: [null], install: async () => { a.log.push("install"); return { ok: false, error: "설치 실패 글" }; } });
  assert.deepEqual(await a.run(), { ok: false, reason: "no-tool", error: "설치 실패 글" });
  const b = tool({ bins: [null] });
  assert.deepEqual(await b.run(), { ok: false, reason: "no-tool", error: "MISSING" });
  //  설치가 성공이라 말해도 실행 파일이 없으면 실패다 — «반쪽 설치» 를 준비됐다고 말하지 않는다.
  const c = tool({ bins: [null], install: async () => ({ ok: true }) });
  assert.equal((await c.run()).reason, "no-tool");
  //  설치의 답이 이상해도(던지지 않고 다른 모양) 기본 글로 접는다.
  for (const odd of [undefined, null, "x", { ok: false }, { ok: false, error: 3 }]) {
    const d = tool({ bins: [null], install: async () => odd });
    assert.deepEqual(await d.run(), { ok: false, reason: "no-tool", error: "MISSING" }, JSON.stringify(odd));
  }
});
test("T6 설치 중 취소 신호 — 설치가 끝나도 cancelled(못 찾았다는 오류로 말하지 않는다)", async () => {
  const f = tool({ bins: [null, BIN], install: async () => { f.log.push("install"); f.ctl.abort(); return { ok: true }; } });
  assert.deepEqual(await f.run(), { ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." });
  const g = tool({ bins: [null], install: async () => { g.log.push("install"); g.ctl.abort(); return { ok: false, error: "설치 실패 글" }; } });
  assert.equal((await g.run()).reason, "cancelled");
});
test("T7 확인 창 — «Claude Code를 설치할까요?» · 이 컴퓨터에서 쓰려면 · 줄을 전부 적고 기본은 [취소] · ChatGPT 글은 그대로", () => {
  const rows = setupRows({ tools: ["claude"], detected: [], cliUsable: false, workRoot: "~/workspace", node: true, toolsOnly: false });
  const s = aiToolInstallConfirmSpec({ rows, target: "ws.example.com", service: "Claude", tool: "Claude Code", use: true });
  assert.equal(s.message, "Claude Code를 설치할까요?");
  assert.match(s.detail, /^Claude를 이 컴퓨터에서 쓰려면 Claude Code가 필요합니다\./, "로그인에 필요하다고 말한다 — Claude 로그인은 이 PC 에서 하지 않는다");
  assert.match(s.detail, /ws\.example\.com/);
  for (const r of rows) assert.ok(s.detail.includes(r.label), `확인 창에 없는 걸음: ${r.label}`);
  assert.equal(s.defaultId, 1); assert.equal(s.cancelId, 1); assert.deepEqual(s.buttons, ["설치", "취소"]);
  const g = aiToolInstallConfirmSpec({ rows, target: "ws.example.com", service: "ChatGPT", tool: "Codex" });
  assert.match(g.detail, /^ChatGPT 로그인에 Codex가 필요합니다\./, "ChatGPT 로그인의 글이 바뀌었다");
});
test("T8 배선 — 채널 · preload 한 칸 · 메인: 입력 → (있으면 곧바로) → 기다림 · 작업 중 · 창 · 대상 → 공용 걸음(확인 뒤에만 설치) · 끝에 작업 중 해제", () => {
  assert.equal(IPC_WEB.COMPUTER_AI_TOOL, "lively-web:computer:ai-tool");
  const pre = read("../preload/web.cjs");
  assert.match(pre, /aiTool: \(opts\) => ipcRenderer\.invoke\("lively-web:computer:ai-tool", \{\s*harness: opts && typeof opts\.harness === "string" \? opts\.harness\.slice\(0, 64\) : null,\s*\}\),/, "aiTool 이 AI id 한 칸 말고 다른 것도 넘긴다");
  const main = read("./main.mjs");
  assert.match(main, /onComputer\(IPC_WEB\.COMPUTER_AI_TOOL, \(arg\) => computerAiTool\(arg\)\);/, "채널이 등록되지 않았다(onComputer — 워크스페이스 화면만 부른다)");
  const at = main.indexOf("async function computerAiTool(arg) {");
  assert.ok(at > 0, "computerAiTool 이 없다");
  const fn = main.slice(at, main.indexOf("\n}\n", at));
  const order = (a, b, why) => { const i = fn.indexOf(a), j = fn.indexOf(b); assert.ok(i >= 0 && j >= 0 && i < j, why); };
  //  (#6250) 곧바로 답하는 것은 «있고 · 라이블리와 이어지지 않았다고 알지 않을 때» 뿐이다 — 안 이어졌으면 아래에서 묻고 잇는다.
  order("const v = parseAiToolArg(arg);", "if (findBin() && wiredHint(v.harness) !== false) return { ok: true, installed: false };", "입력을 거르기 전에 무언가를 한다");
  order("if (findBin() && wiredHint(v.harness) !== false) return { ok: true, installed: false };", "await autoTool.wait();", "이미 있는데도 다른 작업을 기다린다");
  order("await autoTool.wait();", 'if (running || computerBusy || signingIn || aiLoginSlot.current()) return fail("busy", COMPUTER_BUSY);', "앱이 권한 설치를 기다리지 않고 «작업 중» 으로 거절한다");
  order('return fail("busy", COMPUTER_BUSY);', "if (!appWinVisible() || appWin.isMinimized()) return fail(", "작업 중인데 확인 창을 띄울 수 있다");
  order("if (!appWinVisible() || appWin.isMinimized()) return fail(", "const r = await ensureAiTool({", "안 보이는 창에 확인을 띄운다");
  order('if (target.error) return fail("target", target.error);', "const r = await ensureAiTool({", "걸 곳을 정하기 전에 시작한다");
  assert.match(fn, /\.\.\.aiToolSteps\(\{ harness: v\.harness, target, service: spec\.label, tool: spec\.tool, use: true \}\),/, "확인 · 설치가 공용 걸음이 아니거나 «쓰려면» 글이 아니다");
  assert.match(fn, /return r\.ok \? \{ ok: true, installed: r\.installed === true, \.\.\.\(r\.wired === true \? \{ wired: true \} : \{\}\) \} : r;/, "답에 실행 파일 경로가 실린다(화면으로 가면 안 된다)");
  assert.match(fn, /finally \{ computerBusy = null; pushComputerChange\(\); \}/, "끝나도 «작업 중» 을 내리지 않는다");
  assert.ok(!/applySetup\(/.test(fn), "확인 없이 까는 자리가 있다(설치는 aiToolSteps 의 confirm 뒤에만)");
  //  공용 걸음 — 로그인의 도구 설치와 같은 함수다(확인 → 그 목록 그대로 설치).
  assert.equal(main.split("...aiToolSteps(").length - 1, 3, "공용 걸음을 쓰는 자리가 셋(ChatGPT 로그인 · Claude 연결 · #6237 이 PC 로그인)이 아니다");
});


// ── W · #6250 있는데 라이블리와 이어지지 않은 도구 — [연결] 이 묻고 잇는다 ───────────────────────────────────
//  상민 2026-12-15 «라이블리 연결 안 된 경우 그냥 넘어가면 안 되지 연결되게 해야지 · 예외 케이스를 고려하자».
//  라이블리를 깔 때 이미 있던 도구는 설치가 잇는다(kit/cli syncKit 이 찾은 도구를 모두 잇는다). 빠지는 건 라이블리를 깐 뒤 따로 깐
//   도구 · 연결이 지워진 PC 다. 엣지 표: 이어짐 → 묻지 않음 · 모름(구 CLI · 못 잼) → 묻지 않음 · 안 이어짐 → 확인 → 잇기 → 다시 재기 ·
//   [취소] · 잇고도 안 이어짐 · 잇는 중 취소 · 잇고 나서 못 잼(모름) → 됨 · 없는 도구 → 설치 길(잇기를 묻지 않는다) · 확인 창 글 · 메인 배선.
const { aiToolWireConfirmSpec } = await import("./computer-bridge.mjs");
/** 잇기 배선까지 있는 가짜 — wired = 차례로 돌려줄 답(마지막 값을 되풀이). */
function wtool({ wired = [false, true], ...over } = {}) {
  const f = tool({
    wired: async () => { f.log.push("wired"); return answers.length > 1 ? answers.shift() : answers[0]; },
    confirmWire: async () => { f.log.push("confirmWire"); return true; },
    wire: async () => { f.log.push("wire"); return { ok: true }; },
    unwiredText: "UNWIRED",
    ...over,
  });
  const answers = [...wired];
  return f;
}

test("W1 ★ 있고 이어졌다 — 묻지도 잇지도 않는다(installed:false · wired 칸 없음)", async () => {
  const f = wtool({ wired: [true] });
  assert.deepEqual(await f.run(), { ok: true, bin: BIN, installed: false });
  assert.deepEqual(f.log, ["findBin", "wired"]);
});
test("W2 ★ 이어졌는지 모른다(구 CLI · 못 쟀다) — 종전대로 넘어간다(모르는 것을 «안 이어짐» 으로 읽으면 매번 묻고 매번 실패한다)", async () => {
  for (const unknown of [null, undefined]) {
    const f = wtool({ wired: [unknown] });
    assert.deepEqual(await f.run(), { ok: true, bin: BIN, installed: false }, String(unknown));
    assert.deepEqual(f.log, ["findBin", "wired"]);
  }
});
test("W3 ★ 있는데 안 이어졌다 — 묻고(연결 확인) → 잇고 → 다시 잰다 · 설치는 하지 않는다 · 답에 wired:true", async () => {
  const f = wtool();
  assert.deepEqual(await f.run(), { ok: true, bin: BIN, installed: false, wired: true });
  assert.deepEqual(f.log, ["findBin", "wired", "confirmWire", "wire", "wired"]);
  assert.ok(!f.log.includes("confirm") && !f.log.includes("install"), "있는 도구를 다시 깔려고 했다");
});
test("W4 ★ 연결 확인에서 [취소] — cancelled, 잇지 않는다", async () => {
  const f = wtool({ confirmWire: async () => { f.log.push("confirmWire"); return false; } });
  assert.deepEqual(await f.run(), { ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." });
  assert.deepEqual(f.log, ["findBin", "wired", "confirmWire"]);
});
test("W5 잇기가 실패했고 다시 재도 안 이어졌다 — not-wired(잇기가 준 사유 · 없으면 unwiredText · 그것도 없으면 기본 글)", async () => {
  const a = wtool({ wired: [false], wire: async () => ({ ok: false, error: "잇기 실패 글" }) });
  assert.deepEqual(await a.run(), { ok: false, reason: "not-wired", error: "잇기 실패 글" });
  //  잇기의 답이 «됐다» 가 아니면(이상한 모양 포함) 실패로 접는다.
  for (const odd of [undefined, null, "x", { ok: false }, { ok: false, error: 3 }, { ok: "yes" }]) {
    const c = wtool({ wired: [false], wire: async () => odd });
    assert.deepEqual(await c.run(), { ok: false, reason: "not-wired", error: "UNWIRED" }, JSON.stringify(odd));
  }
  const d = wtool({ wired: [false], wire: async () => ({ ok: false }), unwiredText: undefined });
  assert.deepEqual(await d.run(), { ok: false, reason: "not-wired", error: "라이블리와 연결하지 못했습니다." });
});
test("W5b 경계 — 잇기는 됐다는데 다시 재도 «안 이어짐»(이음을 알아보는 자리가 어긋난 PC) → 로그인을 막지 않고 넘어간다 · 메인에 한 번 알린다", async () => {
  let told = 0;
  const f = wtool({ wired: [false], onWireMismatch: () => { told++; } });
  assert.deepEqual(await f.run(), { ok: true, bin: BIN, installed: false, wired: false });
  assert.equal(told, 1, "메인에 알리지 않았다(다음 [연결] 에서 또 묻는다)");
  //  알림이 던져도 흐름은 막히지 않는다 · 알림 배선이 없는 호출자도 같은 답.
  const g = wtool({ wired: [false], onWireMismatch: () => { throw new Error("x"); } });
  assert.deepEqual(await g.run(), { ok: true, bin: BIN, installed: false, wired: false });
  const h = wtool({ wired: [false] });
  assert.deepEqual(await h.run(), { ok: true, bin: BIN, installed: false, wired: false });
});
test("W6 잇는 중 취소 신호 — 잇기가 끝나도 cancelled(«안 이어졌다» 로 말하지 않는다)", async () => {
  const f = wtool({ wired: [false], wire: async () => { f.log.push("wire"); f.ctl.abort(); return { ok: true }; } });
  assert.deepEqual(await f.run(), { ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." });
  assert.deepEqual(f.log, ["findBin", "wired", "confirmWire", "wire"], "취소된 뒤에 다시 쟀다");
});
test("W7 경계 — 잇고 나서 다시 재지 못했다(모름) → 이은 것으로 본다(분명히 «안 이어짐» 일 때만 실패)", async () => {
  const f = wtool({ wired: [false, null] });
  assert.deepEqual(await f.run(), { ok: true, bin: BIN, installed: false, wired: true });
});
test("W8 없는 도구 — 설치 길 그대로(잇기를 따로 묻지 않는다 · 이어졌는지 재지도 않는다)", async () => {
  const f = wtool({ bins: [null, BIN] });
  assert.deepEqual(await f.run(), { ok: true, bin: BIN, installed: true });
  assert.deepEqual(f.log, ["findBin", "confirm", "install", "findBin"]);
});
test("W9 연결 확인 창 — «Claude Code를 라이블리와 연결할까요?» · 안 이어졌다는 이유 · 줄을 전부 적되 설치 줄은 없다 · [연결]/[취소] 기본은 [취소]", () => {
  //  명령어가 있는 PC — 도구만 잇는다(작업 폴더 · 노드 줄 없음).
  const rows = setupRows({ tools: ["claude"], detected: ["claude"], cliUsable: true, workRoot: "~/workspace", node: false, toolsOnly: true });
  const s = aiToolWireConfirmSpec({ rows, target: "ws.example.com", service: "Claude", tool: "Claude Code" });
  assert.equal(s.message, "Claude Code를 라이블리와 연결할까요?");
  assert.match(s.detail, /^이 컴퓨터의 Claude Code가 아직 라이블리와 연결되어 있지 않습니다\. Claude를 라이블리에서 쓰려면 연결해야 합니다\./);
  assert.match(s.detail, /연결할 워크스페이스: ws\.example\.com/);
  for (const r of rows) assert.ok(s.detail.includes(`· ${r.label}`), `확인 창에 없는 걸음: ${r.label}`);
  assert.ok(!/Claude Code 설치/.test(s.detail), "있는 도구인데 설치한다고 적었다");
  assert.deepEqual(s.buttons, ["연결", "취소"]); assert.equal(s.defaultId, 1); assert.equal(s.cancelId, 1);
  //  명령어가 없는 PC — 잇기 전에 명령어 · 작업 폴더 · 웹에서 이 컴퓨터 쓰기까지(처음 설정 줄). 그래도 설치 줄은 없다.
  const first = setupRows({ tools: ["claude"], detected: ["claude"], cliUsable: false, workRoot: "~/workspace", node: true, toolsOnly: false });
  const t = aiToolWireConfirmSpec({ rows: first, target: "", service: "ChatGPT", tool: "Codex" });
  assert.equal(t.message, "Codex를 라이블리와 연결할까요?");
  for (const want of ["라이블리 명령어 설치 · 로그인 저장", "AI 도구 연결 · Claude Code", "작업 폴더 등록 · ~/workspace", "웹에서 이 컴퓨터 쓰기 켜기"]) assert.ok(t.detail.includes(want), want);
  assert.ok(!/연결할 워크스페이스/.test(t.detail), "대상을 모르는데 빈 줄을 적었다");
});
test("W10 메인 배선 — 공용 걸음이 잇기 세 칸을 준다 · 지금 다시 잰다(구 CLI 는 모름) · 명령어가 없으면 «안 이어짐» · 곧바로 답은 «안 이어짐» 이 아닐 때만", () => {
  const main = read("./main.mjs");
  const at = main.indexOf("function aiToolSteps({");
  const steps = main.slice(at, main.indexOf("\n}\n", at));
  //  다시 재기 — 어긋났던 도구는 묻지 않음(null) · 2분 안의 «이어짐» 만 그대로 · 아니면 «모름» 으로 돌려 두고 다시 잰 **뒤에** 명령어를 본다.
  assert.match(steps, /wired: async \(\) => \{\s*if \(wireMismatch\.has\(harness\)\) return null;\s*if \(state\.harnessKnown && state\.harnessWired\?\.\[harness\] === true && Date\.now\(\) - \(state\.harnessReadAt \|\| 0\) < 120_000\) return true;\s*patchState\(\{ harnessKnown: false \}\);[^\n]*\n\s*await refreshState\(\{ deep: true \}\);\s*if \(!state\.cliFound\) return false;\s*return state\.harnessKnown \? state\.harnessWired\?\.\[harness\] === true : null;\s*\},/, "이어졌는지를 지금 재지 않거나 · 모름을 «안 이어짐» 으로 읽거나 · 다시 재기 전에 명령어를 본다");
  assert.match(steps, /onWireMismatch: \(\) => \{ wireMismatch\.add\(harness\);/, "어긋난 도구를 기억하지 않는다([연결] 마다 다시 묻는다)");
  assert.match(main, /harnessReadAt: Date\.now\(\)/, "언제 읽었는지 적지 않는다(«2분 안» 을 잴 수 없다)");
  assert.match(steps, /confirmWire: \(\) => \{ plan\(\); return confirmOnApp\(aiToolWireConfirmSpec\(\{ rows, target: hostOf\(target\.gateway\), service, tool \}\)\); \},/, "잇기 전에 네이티브로 묻지 않는다");
  assert.match(steps, /wire: apply,/, "확인 창에 적은 줄 그대로 잇지 않는다");
  //  상태 축 — 이 답에 도구 축이 있었을 때만 «안다».
  assert.match(main, /harnessKnown: !!\(r\.result\.harness && typeof r\.result\.harness === "object"\)/, "구 CLI 의 빈 답을 «안 이어짐» 으로 읽는다");
  //  곧바로 답(작업 중이어도 «있음») — 안 이어졌다고 알면 아래(확인 → 잇기)로 간다.
  const hint = main.slice(main.indexOf("function wiredHint(harness) {"), main.indexOf("\n}\n", main.indexOf("function wiredHint(harness) {")));
  assert.match(hint, /if \(wireMismatch\.has\(harness\)\) return null;\s*if \(!state\.cliFound\) return false;\s*return state\.harnessKnown \? state\.harnessWired\?\.\[harness\] === true : null;/);
});

// ── P. 이 PC 에 남기는 로그인 (#6237, 상민 2026-12-14 «당연히 앱에서 AI 로그인하면 그 PC 에도 반영돼야지 · AI 로그인은 PC 에 한 번») ──
//  [연결] 이 이 PC 의 평소 자리에 로그인한다 — 따로 된 홈 · 파일 읽기 · 올리기가 없다(같은 로그인을 서버와 나눠 쓰면 한쪽이 끊긴다).
//  이미 로그인돼 있으면 브라우저를 열지 않는다. 끝나면 노드가 보는 파일을 바꾼다(노드가 곧바로 다시 잰다 — src/node/harness-login.ts).
const PC_ENV = { PATH: "/usr/bin", HOME };
const CLAUDE = join(HOME, ".local", "bin", "claude");
//  실측 꼴(2026-12-14 맥 · Claude Code 2.1.346 · 터미널 없이): 주소를 OSC 8 하이퍼링크로 감싸 찍고, 붙여넣기 물음으로 끝난다.
const CLAUDE_URL = "https://claude.ai/oauth/authorize?code=true&client_id=c1&state=s1";
const CLAUDE_OUT = `Opening browser to sign in…\nIf the browser didn't open, visit:\n\x1b]8;;${CLAUDE_URL}\x1b\\${CLAUDE_URL}\x1b]8;;\x1b\\\nPaste code here if prompted > `;

test("P1 입력 — claude · codex 의 AI id 한 칸만 통과한다 · 다른 칸은 버린다", () => {
  assert.deepEqual(parseAiPcLoginArg({ harness: "claude", purpose: "login", extra: 1 }), { ok: true, harness: "claude" });
  assert.deepEqual(parseAiPcLoginArg({ harness: "codex" }), { ok: true, harness: "codex" });
  for (const bad of [null, "claude", ["claude"], {}, { harness: "grok" }, { harness: "Claude" }, { harness: "toString" }, { harness: "__proto__" }]) {
    assert.equal(parseAiPcLoginArg(bad).ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(Object.keys(AI_LOGIN_PC).sort(), ["claude", "codex"]);
  assert.equal(PC_LOGIN_POKE, "ai-login-changed", "노드가 보는 이름(src/node/harness-login.ts LOGIN_POKE_FILE)과 같아야 한다");
});

test("P2 확인 읽기 — 노드와 같은 규칙(claude 는 loggedIn 칸만 · codex 는 0 / 1+Not logged in) · 그 밖은 모름", () => {
  assert.equal(readPcLoginStatus("claude", { code: 0, stdout: '{"loggedIn":true,"email":"x@y.z"}' }), true);
  assert.equal(readPcLoginStatus("claude", { code: 1, stdout: '{"loggedIn":false}' }), false);
  assert.equal(readPcLoginStatus("claude", { code: 1, stdout: "error: unknown command 'auth'" }), null, "옛 판");
  assert.equal(readPcLoginStatus("claude", { code: 0, stdout: '{"loggedIn":"yes"}' }), null);
  assert.equal(readPcLoginStatus("codex", { code: 0, stdout: "", stderr: "Logged in using ChatGPT" }), true);
  assert.equal(readPcLoginStatus("codex", { code: 1, stdout: "", stderr: "Not logged in" }), false);
  assert.equal(readPcLoginStatus("codex", { code: 1, stdout: "", stderr: "config error" }), null);
  assert.equal(readPcLoginStatus("grok", { code: 0, stdout: "" }), null);
});

test("P3 ★ 주소 — OSC 8 로 감싼 claude 주소를 걷어 읽는다 · 허용 출처만(닮은 호스트 · http · 자격 섞인 주소는 아니다)", () => {
  assert.equal(pcLoginUrlOf(CLAUDE_OUT, "https://claude.ai"), CLAUDE_URL);
  assert.ok(!/\x1b/.test(stripTerm(CLAUDE_OUT)), "꾸밈이 남았다");
  for (const bad of ["https://claude.ai.evil.example/x", "http://claude.ai/oauth", "https://u:p@claude.ai/oauth", "https://evil.example/?u=https://claude.ai"]) {
    assert.equal(pcLoginUrlOf(`visit:\n${bad}\n`, "https://claude.ai"), null, bad);
  }
  assert.equal(pcLoginUrlOf("visit https://auth.openai.com/oauth/authorize?x=1\n", "https://auth.openai.com"), "https://auth.openai.com/oauth/authorize?x=1");
});

test("P3b ★ 주소를 읽을 때 — OSC 8 링크는 닫는 글자까지 오면 줄이 안 끝나도 읽고 · 맨 주소는 줄이 끝나야 · 반쯤 온 것은 읽지 않는다", () => {
  const O = "https://claude.ai";
  const osc = `\x1b]8;;${CLAUDE_URL}\x1b\\${CLAUDE_URL}\x1b]8;;\x1b\\`;
  //  로컬 e2e 실측(2026-12-15): 주소 줄 뒤 줄바꿈 없이 붙여넣기 물음이 이어지면 줄 끝만 기다리던 판은 주소를 영영 못 읽었다.
  assert.equal(pcLoginUrlReady(`visit:\n${osc}Paste code here if prompted > `, O), CLAUDE_URL);
  assert.equal(pcLoginUrlReady(`visit:\n\x1b]8;;${CLAUDE_URL}\x07${CLAUDE_URL}`, O), CLAUDE_URL, "BEL 로 닫아도");
  assert.equal(pcLoginUrlReady(`visit:\n\x1b]8;;${CLAUDE_URL.slice(0, 30)}`, O), null, "닫히지 않은 링크(반쯤 온 주소)를 읽었다");
  assert.equal(pcLoginUrlReady(`visit: ${CLAUDE_URL.slice(0, 30)}`, O), null, "줄이 안 끝난 맨 주소를 읽었다");
  assert.equal(pcLoginUrlReady(`visit: ${CLAUDE_URL}\n`, O), CLAUDE_URL);
  assert.equal(pcLoginUrlReady(`\x1b]8;;https://claude.ai.evil.example/x\x1b\\x`, O), null, "닮은 출처");
});

test("P4 ★ 로그인 — 고정 인자 · 평소 env 그대로(따로 된 홈 · 파일 저장 방식 인자가 없다) · 주소는 줄이 끝난 뒤 한 번 · 종료 0 이면 됐다", async () => {
  const urls = [];
  const w = world({ plan: (c) => { c.stdout.emit("data", CLAUDE_OUT.slice(0, 60)); c.stdout.emit("data", CLAUDE_OUT.slice(60)); c.emit("close", 0); } });
  //  (P3b) 주소 줄 뒤에 줄바꿈 없이 물음이 붙어도 — 조각으로 와도 다시 열 주소를 받는다.
  const NOLF = CLAUDE_OUT.replace(/\x1b\\\nPaste/, "\x1b\\Paste");
  assert.notEqual(NOLF, CLAUDE_OUT, "시험 글을 못 바꿨다");
  const urls2 = [];
  const w2 = world({ plan: (c) => { c.stdout.emit("data", NOLF.slice(0, 90)); c.stdout.emit("data", NOLF.slice(90)); setTimeout(() => c.emit("close", 0), 5); } });
  await runPcAiLogin({ harness: "claude", bin: CLAUDE, spawn: w2.spawn, env: PC_ENV, platform: "darwin", onUrl: (u) => urls2.push(u) });
  assert.deepEqual(urls2, [CLAUDE_URL], "★ 줄바꿈 없이 이어진 물음 앞의 링크 주소를 못 받았다");
  const r = await runPcAiLogin({ harness: "claude", bin: CLAUDE, spawn: w.spawn, env: PC_ENV, platform: "darwin", onUrl: (u) => urls.push(u) });
  assert.deepEqual(r, { ok: true });
  assert.equal(w.spawns.length, 1);
  assert.deepEqual([w.spawns[0].cmd, w.spawns[0].args], [CLAUDE, ["auth", "login"]]);
  assert.deepEqual(w.spawns[0].opts.env, PC_ENV, "★ env 를 바꿨다(이 PC 의 평소 자리가 아니게 된다)");
  assert.deepEqual(urls, [CLAUDE_URL], "다시 열 주소");
  const c = world({ plan: (ch) => ch.emit("close", 0) });
  await runPcAiLogin({ harness: "codex", bin: BIN, spawn: c.spawn, env: PC_ENV, platform: "darwin" });
  assert.deepEqual(c.spawns[0].args, ["login"], "★ codex 는 평소 저장 방식(-c cli_auth_credentials_store=file 이 없다)");
  assert.ok(!("CODEX_HOME" in c.spawns[0].opts.env), "따로 된 홈을 주지 않는다");
  assert.equal(c.mkdirs.length + c.rms.length + c.reads.length, 0, "폴더 · 파일을 만지지 않는다");
});

test("P5 로그인 끝 — 종료 1 은 failed(주소 줄 · 붙여넣기 물음 · 토큰은 사유에 싣지 않는다) · 상한 · 취소 · 못 띄움", async () => {
  //  가림의 규약은 토큰 꼴(sk- · rt_ · lv)과 43자 넘는 글이다(위 «가림») — Claude 의 OAuth 토큰 꼴(sk-ant-oat01-…)과 갱신 토큰으로 본다.
  const OAT = ["sk", "ant", "oat01", "Q".repeat(40)].join("-");
  const MAIL = ["owner", "example.com"].join("@");
  const f = world({ plan: (c) => { c.stderr.emit("data", `${CLAUDE_OUT}\nOAuth error for ${MAIL}: ${OAT} ${REFRESH} invalid_grant\n`); c.emit("close", 1); } });
  const r = await runPcAiLogin({ harness: "claude", bin: CLAUDE, spawn: f.spawn, env: PC_ENV, platform: "darwin" });
  assert.equal(r.ok, false); assert.equal(r.reason, "failed");
  assert.ok(/invalid_grant/.test(r.error) && !r.error.includes(OAT) && !r.error.includes(REFRESH) && !/https?:\/\//.test(r.error) && !/Paste code/i.test(r.error), r.error);
  assert.ok(!r.error.includes(MAIL) && !r.error.includes("@"), `★ 이메일이 화면으로 간다: ${r.error}`);
  const t = world({ plan: () => {} });
  const tr = await runPcAiLogin({ harness: "codex", bin: BIN, spawn: t.spawn, env: PC_ENV, platform: "darwin", timeoutMs: 20 });
  assert.deepEqual([tr.reason, t.kills], ["timeout", 1]);
  const ctl = new AbortController();
  const k = world({ plan: () => { setTimeout(() => ctl.abort(), 5); } });
  const kr = await runPcAiLogin({ harness: "codex", bin: BIN, spawn: k.spawn, env: PC_ENV, platform: "darwin", signal: ctl.signal });
  assert.deepEqual([kr.reason, k.kills], ["cancelled", 1]);
  const n = world({ spawnThrows: true });
  assert.equal((await runPcAiLogin({ harness: "codex", bin: BIN, spawn: n.spawn, env: PC_ENV, platform: "darwin" })).reason, "no-tool");
  assert.equal((await runPcAiLogin({ harness: "codex", bin: null, spawn: n.spawn, env: PC_ENV })).reason, "no-tool");
});

test("P6 확인 명령 — 고정 인자 · env 그대로 · 답(이메일이 섞여도)에서 참 · 거짓만 · 걸리면 끊고 모름", async () => {
  const w = world({ plan: (c) => { c.stdout.emit("data", '{"loggedIn": true, "email": "who@example.com"}\n'); c.emit("close", 0); } });
  assert.equal(await pcLoginStatus({ harness: "claude", bin: CLAUDE, spawn: w.spawn, env: PC_ENV, platform: "darwin" }), true);
  assert.deepEqual(w.spawns[0].args, ["auth", "status", "--json"]);
  assert.deepEqual(w.spawns[0].opts.env, PC_ENV);
  const c = world({ plan: (ch) => { ch.stderr.emit("data", "Not logged in\n"); ch.emit("close", 1); } });
  assert.equal(await pcLoginStatus({ harness: "codex", bin: BIN, spawn: c.spawn, env: PC_ENV, platform: "darwin" }), false);
  assert.deepEqual(c.spawns[0].args, ["login", "status"]);
  const h = world({ plan: () => {} });
  assert.equal(await pcLoginStatus({ harness: "codex", bin: BIN, spawn: h.spawn, env: PC_ENV, platform: "darwin", timeoutMs: 20 }), null, "걸린 확인은 모름");
  assert.equal(h.kills, 1, "걸린 확인을 끊는다");
  assert.equal(await pcLoginStatus({ harness: "codex", bin: null, spawn: h.spawn }), null);
});

test("P7 윈도우 — .cmd 만 셸 + 따옴표(풀리는 글자가 든 경로는 띄우지 않는다) · .exe 는 셸 없이", () => {
  assert.deepEqual(pcLaunch({ bin: "C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd", args: ["auth", "login"], platform: "win32" }),
    { cmd: "\"C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd\"", args: ["auth", "login"], shell: true });
  assert.deepEqual(pcLaunch({ bin: "C:\\Users\\a\\.local\\bin\\claude.exe", args: ["auth", "login"], platform: "win32" }).shell, false);
  assert.equal(pcLaunch({ bin: "C:\\x%PATH%\\claude.cmd", args: [], platform: "win32" }), null);
});

/** 순서 시험의 가짜 배선 — 부른 차례를 적는다. status 는 차례대로 답한다. */
function pcFlow(o = {}) {
  const calls = [];
  const statuses = [...(o.statuses ?? [false, true])];
  const d = {
    signal: o.signal,
    findBin: () => { calls.push("find"); return o.bin === undefined ? CLAUDE : o.bin; },
    confirmInstall: async () => { calls.push("confirm"); return o.confirm !== false; },
    install: async () => { calls.push("install"); if (o.installFinds) { o.bin = CLAUDE; } return { ok: true }; },
    missingText: "못 찾음",
    status: async () => { calls.push("status"); return statuses.length ? statuses.shift() : null; },
    progress: () => { calls.push("progress"); },
    login: async () => { calls.push("login"); return o.login ?? { ok: true }; },
    poke: () => { calls.push("poke"); },
  };
  return { d, calls };
}
test("P8 ★ 순서 — 이미 로그인돼 있으면 브라우저를 열지 않고 노드에 알린다(already) · 아니면 진행 알림 → 로그인 → 다시 확인 → 노드에 알림", async () => {
  const a = pcFlow({ statuses: [true] });
  assert.deepEqual(await aiPcLoginFlow(a.d), { ok: true, already: true });
  assert.deepEqual(a.calls, ["find", "status", "poke"], "★ 이미 로그인된 PC 에서 로그인을 띄웠다(또는 노드에 알리지 않았다 — 앱 밖에서 로그인한 판)");
  const b = pcFlow({ statuses: [false, true] });
  assert.deepEqual(await aiPcLoginFlow(b.d), { ok: true, already: false });
  assert.deepEqual(b.calls, ["find", "status", "progress", "login", "status", "poke"]);
  const u = pcFlow({ statuses: [null, null] });
  assert.deepEqual(await aiPcLoginFlow(u.d), { ok: true, already: false }, "확인이 모름이면 로그인을 띄우고(«됐다» 로 접지 않는다) 종료 0 을 믿는다");
  assert.deepEqual(u.calls, ["find", "status", "progress", "login", "status", "poke"]);
});
test("P9 순서 — 로그인 실패 · 다시 확인이 «로그인 전» 이면 실패이고 노드에 알리지 않는다 · 취소는 cancelled", async () => {
  const f = pcFlow({ statuses: [false], login: { ok: false, reason: "timeout", error: "시간이 지났습니다." } });
  assert.deepEqual(await aiPcLoginFlow(f.d), { ok: false, reason: "timeout", error: "시간이 지났습니다." });
  assert.ok(!f.calls.includes("poke"));
  const s = pcFlow({ statuses: [false, false] });
  const sr = await aiPcLoginFlow(s.d);
  assert.equal(sr.reason, "failed"); assert.ok(!s.calls.includes("poke"));
  const c = pcFlow({ statuses: [false], login: { ok: false, reason: "cancelled", error: "취소했습니다." } });
  const cr = await aiPcLoginFlow(c.d);
  assert.equal(cr.cancelled, true); assert.equal(cr.reason, "cancelled");
  const ctl = new AbortController(); ctl.abort();
  const g = pcFlow({ signal: ctl.signal });
  assert.equal((await aiPcLoginFlow(g.d)).cancelled, true);
  assert.ok(!g.calls.includes("login"), "취소된 뒤 로그인을 띄웠다");
});
test("P10 순서 — 도구가 없으면 묻고 깐다([취소] 면 아무것도 안 한다) · 방금 깔았는데 이미 로그인돼 있으면 노드에 알린다(새 AI)", async () => {
  const n = pcFlow({ bin: null, confirm: false });
  assert.equal((await aiPcLoginFlow(n.d)).cancelled, true);
  assert.deepEqual(n.calls, ["find", "confirm"]);
  const i = pcFlow({ bin: null, installFinds: true, statuses: [true] });
  assert.deepEqual(await aiPcLoginFlow(i.d), { ok: true, already: true });
  assert.deepEqual(i.calls, ["find", "confirm", "install", "find", "status", "poke"]);
});

test("P11 배선 — 메인: 입력 · 자리 · 창 · 대상을 본 뒤 순서 함수에 · 평소 env 그대로 · 다시 열 출처는 그 AI 의 것 · 노드 알림 파일 이름이 노드와 같다", () => {
  const main = read("./main.mjs");
  const at = main.indexOf("async function computerAiPcLogin(arg) {");
  assert.ok(at > 0, "computerAiPcLogin 이 없다");
  const fn = main.slice(at, main.indexOf("\n}\n", at));
  const order = (a, b, why) => { const i = fn.indexOf(a), j = fn.indexOf(b); assert.ok(i >= 0 && j >= 0 && i < j, why); };
  order("const v = parseAiPcLoginArg(arg);", "await aiLoginSlot.clear();", "입력을 거르기 전에 도는 로그인을 멈춘다");
  order('if (running || computerBusy || signingIn || aiLoginSlot.current()) return fail("busy", COMPUTER_BUSY);', "const run = aiLoginSlot.start(", "작업 중인데 시작한다");
  order("if (!appWinVisible() || appWin.isMinimized()) return fail(", "const run = aiLoginSlot.start(", "창이 안 보여도 로그인을 띄운다");
  order('if (target.error) return fail("target", target.error);', "const run = aiLoginSlot.start(", "걸 곳이 없는데 시작한다");
  assert.match(fn, /r\.origin = spec\.origin;/, "다시 열 출처를 그 AI 의 것으로 정하지 않는다");
  assert.match(fn, /login: \(bin\) => runPcAiLogin\(\{ harness: v\.harness, bin, spawn, env: process\.env, signal: r\.ctl\.signal, onUrl: \(u\) => \{ r\.url = u; \} \}\),/, "★ 이 PC 로그인에 평소 env 말고 다른 것을 준다");
  assert.match(fn, /status: \(bin\) => pcLoginStatus\(\{ harness: v\.harness, bin, spawn, env: process\.env, signal: r\.ctl\.signal \}\),/);
  assert.match(fn, /poke: pokeNodeAi,/);
  assert.ok(!/upload|workspaceLogin|tmpHome/.test(fn), "★ 이 PC 로그인이 서버로 올리거나 따로 된 홈을 쓴다");
  assert.match(fn, /onEnd: \(\) => \{ computerBusy = null; pushComputerChange\(\); \},/);
  assert.equal(main.split("onComputer(IPC_WEB.COMPUTER_AI_PC_LOGIN, (arg) => computerAiPcLogin(arg));").length - 1, 1);
  assert.equal(IPC_WEB.COMPUTER_AI_PC_LOGIN, "lively-web:computer:ai-pc-login");
  //  노드 쪽 이름과 같은 글자 — 다르면 노드가 알림을 못 본다(15초 · 1분 판으로만 알아챈다).
  const nodeSrc = readFileSync(fileURLToPath(new URL("../../src/node/harness-login.ts", import.meta.url)), "utf8");
  assert.match(nodeSrc, new RegExp(`LOGIN_POKE_FILE = "${PC_LOGIN_POKE}"`), "노드가 보는 파일 이름과 다르다");
  assert.match(main, /writeFileSync\(join\(LIVELY_DIR, PC_LOGIN_POKE\), /, "알림 파일을 라이블리 폴더 아래에 쓰지 않는다");
  //  도구만 깐 길(#6220)도 새 AI 를 노드에 알린다.
  const tool = main.slice(main.indexOf("async function computerAiTool(arg) {"), main.indexOf("\n}\n", main.indexOf("async function computerAiTool(arg) {")));
  assert.match(tool, /if \(r\.ok && \(r\.installed === true \|\| r\.wired === true\)\) pokeNodeAi\(\);/);   // (#6250) 이었을 때도 노드에 알린다
  //  preload — AI id 한 칸만.
  const pre = readFileSync(fileURLToPath(new URL("../preload/web.cjs", import.meta.url)), "utf8");
  assert.match(pre, /aiPcLogin: \(opts\) => ipcRenderer\.invoke\("lively-web:computer:ai-pc-login", \{\s*harness: opts && typeof opts\.harness === "string" \? opts\.harness\.slice\(0, 64\) : null,\s*\}\),/);
});
