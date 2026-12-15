#!/usr/bin/env node
// 데스크톱 앱 e2e — 가져오기에서 Claude [연결] 을 누르면 이 PC 에 Claude Code 가 깔리고 로그인 걸음으로 이어지는가 (#6220).
//  (#6237 2026-12-15) 앱 안의 [연결] 은 이제 **이 PC 에 로그인**한다(aiPcLogin — 상민 «AI 로그인은 PC 에 한 번 · 서버 로그인을 시키지 않는다»).
//   그래서 «설치 → 서버 로그인 붙여넣기» 가 아니라 «설치 → 이 PC 의 브라우저 로그인(claude auth login)» 을 본다. CI 에는 브라우저에서
//   끝낼 사람이 없으므로 그 단계에 닿으면 앱이 받은 로그인 주소(다시 열기)를 확인하고 멈춘다 — 멈추라 했을 때 «취소» 로 답하면
//   진짜 CLI 가 터미널 없이(앱과 같은 자리에서) 브라우저를 기다리고 있었다는 뜻이다.
//
// 왜 있나 (상민 2026-12-15 «애초에 이런 건 자동 테스트화 못 함? 언제까지 일일이 사람이나 AI 가 확인하냐»)
//  앱 다리 · 네이티브 확인 창 · 명령어 설치 · 공급사 설치기 · 화면이 한 줄로 이어지는지는 단위 시험이 원리적으로 못 본다 —
//  조각마다 가짜 이웃과 시험되기 때문이다. 여기서는 **깨끗한 PC(버려지는 CI 러너)** 에서 이 커밋의 앱을 진짜로 띄운다.
//  화면은 스스로 누르고(page.mjs), 앱의 확인 창에는 main-stub.cjs 가 사람 대신 답한다. 서버만 시험용이다(fixture-gateway.mjs).
//
// 두 가지로 돈다
//  · 기본(CI) — 진짜로 깐다: 라이블리 명령어 · Node · Claude Code(공급사 설치기) · 작업 폴더 · 노드. **이 러너의 홈에 쓴다.**
//    GitHub 이 준 러너(RUNNER_ENVIRONMENT=github-hosted) · GITHUB_ACTIONS=true · LIVELY_HOST_EFFECTS=allow 일 때만 돈다.
//  · --safe(개발자 PC) — 설치 확인 창에 [취소] 로 답한다. 아무것도 깔지 않는다. 홈 · 앱 데이터 · PATH · tmux 모두 시험 폴더다.
//    다리 · 확인 창 문구 · 취소 처리 · 화면까지만 본다. ⚠ 이 PC 에 Claude Code 가 이미 있으면 앱이 로그인 셸 PATH 로 찾아
//    묻지 않는다 — 그때는 판정하지 않고 그 사실을 말한 뒤 3 으로 끝난다(설치 길을 볼 수 없다).
//
// 이 시험이 보지 않는 것 — 화면은 진짜 가져오기 화면이지만 웹 앱 껍데기(라우팅 · 로그인 화면)는 아니다. 서버 로그인은
//  «붙여넣기 걸음에 닿았다» 까지만 본다(진짜 로그인 없음). 키트 번들의 훅 · MCP 는 비어 있다. 흉내 없이 답한 화면 요청은 보고에 따로 적는다.
//
// 시나리오(#6250, 상민 2026-12-15 «시험에 시나리오 더해 · 라이블리 연결 안 된 경우 그냥 넘어가면 안 되지 연결되게 해야지»)
//  · claude(기본) — 새 PC 에서 Claude [연결] → «Claude Code를 설치할까요?» → 진짜 설치(처음 설정 줄 포함) → 이 PC 로그인 · 다시 누르면 묻지 않음.
//  · codex-wire — ChatGPT [연결] → «Codex를 설치할까요?» → 진짜 설치(처음 설정) → 이 PC 로그인. 그다음 시험이 Claude Code 를
//    **라이블리 밖에서**(공급사 설치기 그대로) 깔고 → Claude [연결] → «Claude Code를 라이블리와 연결할까요?» → 연결 → 로그인 · 다시 누르면 묻지 않음.
//    라이블리를 깐 뒤에 따로 깐 도구 — 설치가 잇지 못한 예외 경우다(라이블리를 깔 때 이미 있던 도구는 설치가 잇는다).
//  처음 설정의 결과는 이 PC 의 명령어로 잰다(`lively status --json` — 명령어가 돈다 · 그 AI 가 라이블리와 이어졌다).
//  노드(#6252) — 두 시나리오 모두 처음 설정에 «웹에서 이 컴퓨터 쓰기 켜기» 가 있다. 시험용 게이트웨이가 노드 등록 · 진짜 에이전트 묶음 ·
//   /node/ws 를 받으므로, 데몬이 띄운 에이전트가 그 노드 토큰으로 붙어 hello 를 보내는지까지 본다(N1~N3).
//  터미널(#6261) — 붙은 뒤 웹이 하듯 그 컴퓨터에 셸 세션을 열어 명령을 치고, 그 셸이 계산한 결과가 돌아오는지 본다(N4 · N5).
//   표지는 셸이 계산해야 나온다(맥 $((6*7)) · 윈도우 cmd set /a) — 친 명령이 메아리친 것으로는 통과하지 못한다.
//
// 사용: (cd desktop && npm ci) 뒤  node scripts/desktop-e2e/run.ci.mjs [--scenario=claude|codex-wire] [--safe] [--keep]
//  기록(앱 출력 · 확인 창 · 다리 · 요청 · 화면 보고)은 LIVELY_E2E_OUT(없으면 임시 폴더)에 남는다 — CI 는 산출물로 올린다.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { findHarnessBin, AI_LOGIN_PC } from "../../desktop/main/ai-login-local.mjs";
import { installPlanFor } from "../../kit/hooks/harness-registry.mjs";
import { sandboxEnv, WIN } from "../../kit/testlib/os-sandbox.mjs";
import { startFixtureGateway } from "./fixture-gateway.mjs";
import { buildPage } from "./page.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const argv = new Set(process.argv.slice(2));
const SAFE = argv.has("--safe");
const KEEP = argv.has("--keep");
const CI_OK = process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.env.LIVELY_HOST_EFFECTS === "allow";
const SCENARIOS = ["claude", "codex-wire"];
const scenArg = process.argv.slice(2).find((a) => a.startsWith("--scenario="));
const SCENARIO = scenArg ? scenArg.slice("--scenario=".length) : "claude";
if (!SCENARIOS.includes(SCENARIO) || (SAFE && SCENARIO !== "claude")) {
  console.error(`시나리오는 ${SCENARIOS.join(" · ")} 중 하나입니다(--safe 는 claude 만): ${SCENARIO}`);
  process.exit(2);
}
if (!SAFE && !CI_OK) {
  console.error("이 시험은 이 PC 에 라이블리 명령어 · Node · Claude Code 를 진짜로 깝니다 — LIVELY_HOST_EFFECTS=allow 인 GitHub 제공 러너에서만 돕니다.\n"
    + "개발자 PC 에서는 아무것도 깔지 않는 --safe 로 돌리세요.");
  process.exit(2);
}

const INSTALL_TITLE = "Claude Code를 설치할까요?";
const INSTALL_WHY = "Claude 로그인에 Claude Code가 필요합니다.";   // (#6237) 이 PC 로그인 길의 확인 창(computer-bridge aiToolInstallConfirmSpec)
const CODEX_TITLE = "Codex를 설치할까요?";
const CODEX_WHY = "ChatGPT 로그인에 Codex가 필요합니다.";
const WIRE_TITLE = "Claude Code를 라이블리와 연결할까요?";   // (#6250) computer-bridge aiToolWireConfirmSpec
const WIRE_WHY = "이 컴퓨터의 Claude Code가 아직 라이블리와 연결되어 있지 않습니다.";
//  시험이 [설치]/[연결] 로 답할 창 — 시나리오가 고른 것만. 나머지는 모두 그 창의 [취소](main-stub.cjs).
const ACCEPT = { claude: [INSTALL_TITLE], "codex-wire": [CODEX_TITLE, WIRE_TITLE] }[SCENARIO];
const OUTSIDE_GATE = "claude-outside";   // codex-wire: 시험이 Claude Code 를 라이블리 밖에서 깐 뒤 여는 문
const TOOL_CH = "lively-web:computer:ai-tool";
const PC_CH = "lively-web:computer:ai-pc-login";   // (#6237) [연결] 이 부르는 다리 — 설치도 이 안에서 한다
const CLAUDE_ORIGIN = AI_LOGIN_PC.claude.origin;
const CODEX_ORIGIN = AI_LOGIN_PC.codex.origin;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;
const j = (v) => JSON.stringify(v);

// ── 자리 ──────────────────────────────────────────────────────────────────────
const BOX = mkdtempSync(join(tmpdir(), "lively-desktop-e2e-"));
const OUT = process.env.LIVELY_E2E_OUT || join(BOX, "out");
mkdirSync(OUT, { recursive: true });
const EVENTS = join(OUT, "app-events.jsonl");   // main-stub.cjs 가 쓰는 줄(확인 창 · 다리 · 막은 일)
const APP_LOG = join(OUT, "app-output.log");
const HOME = SAFE ? join(BOX, "home") : homedir();
const LV = join(HOME, ".lively");
const TOKEN = `lvk_e2e_${randomBytes(12).toString("hex")}`;

// 앱에 물려줄 env — 이 셸의 신원 · 설정 자리는 넘기지 않는다(라이블리 세션 안에서 돌려도 진짜 게이트웨이 · 홈을 못 보게).
//  · LIVELY_HOME 이 넘어가면 앱이 진짜 ~/.lively 를 연다(main.mjs LIVELY_DIR) — 가장 먼저 막아야 할 탈출이다.
//  · ELECTRON_RUN_AS_NODE 가 넘어가면 일렉트론이 앱이 아니라 node 로 돈다. ZDOTDIR 이 넘어가면 앱이 띄우는 로그인 셸이 진짜 설정을 읽는다.
const DROP = /^(LIVELY_|CLAUDE_|ANTHROPIC_|OPENAI_|CODEX_|TMUX|XDG_|npm_config_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$|ZDOTDIR$)/i;
const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.test(k)));
/** env 에 값을 세운다 — 윈도우는 이름의 대소문자를 가리지 않아 `Path` 와 `PATH` 가 함께 있으면 어느 쪽이 먹을지 모른다. */
const put = (env, key, value) => { for (const k of Object.keys(env)) if (k.toLowerCase() === key.toLowerCase()) delete env[k]; env[key] = value; };
const baseEnv = { ...inherited };
if (SAFE) {
  for (const [k, v] of Object.entries(sandboxEnv({ home: HOME, tmp: join(BOX, "tmp") }))) put(baseEnv, k, v);
  // 이 PC 의 진짜 claude 를 PATH 로 찾지 않게 — 시스템 자리만 남긴다(앱은 시작할 때 로그인 셸의 PATH 를 다시 합친다: login-path.mjs).
  put(baseEnv, "PATH", WIN ? [join(process.env.SystemRoot || "C:\\Windows", "System32"), process.env.SystemRoot || "C:\\Windows"].join(delimiter) : "/usr/bin:/bin:/usr/sbin:/sbin");
  put(baseEnv, "TMUX_TMPDIR", join(BOX, "tmux"));
  //  윈도우의 앱 데이터 자리도 시험 폴더로 — 도구를 찾는 자리(harness-detect extraBinDirs)가 APPDATA · LOCALAPPDATA 아래를 본다.
  if (WIN) { put(baseEnv, "APPDATA", join(HOME, "AppData", "Roaming")); put(baseEnv, "LOCALAPPDATA", join(HOME, "AppData", "Local")); }
  for (const d of [HOME, join(BOX, "tmp"), join(BOX, "tmux"), ...(WIN ? [join(HOME, "AppData", "Roaming"), join(HOME, "AppData", "Local")] : [])]) mkdirSync(d, { recursive: true });
}
// CI: 러너 그대로(진짜 사용자처럼). LIVELY_HOST_EFFECTS 는 위에서 빠져 실제 동작(native)이 된다.

// ── 시작 전 — 깨끗한가 ────────────────────────────────────────────────────────
const before = findHarnessBin({ id: "claude", exists: existsSync, env: baseEnv, home: HOME });
if (before) { console.error(`이 PC 에 이미 Claude Code 가 있습니다(${before}) — 설치 길을 볼 수 없습니다.`); process.exit(SAFE ? 3 : 1); }
const codexBefore = SCENARIO === "codex-wire" ? findHarnessBin({ id: "codex", exists: existsSync, env: baseEnv, home: HOME }) : null;
if (codexBefore) { console.error(`이 PC 에 이미 Codex 가 있습니다(${codexBefore}) — 설치 길을 볼 수 없습니다.`); process.exit(1); }
if (!SAFE && existsSync(LV)) { console.error(`이 PC 에 이미 라이블리 홈이 있습니다(${LV}) — 깨끗한 러너에서만 돕니다.`); process.exit(1); }
let electronBin;
try { electronBin = createRequire(join(ROOT, "desktop", "package.json"))("electron"); }
catch { console.error("일렉트론이 없습니다 — 먼저 (cd desktop && npm ci) 를 실행하세요."); process.exit(1); }

// ── 시험용 게이트웨이 · 화면 ──────────────────────────────────────────────────
const plan = SAFE
  ? { steps: [{ id: "cancel", expect: "cancelled", timeoutMs: 90_000 }] }
  : SCENARIO === "claude"
    ? { steps: [{ id: "first", expect: "login", timeoutMs: 15 * 60_000 }, { id: "again", expect: "login", timeoutMs: 3 * 60_000 }] }
    : { steps: [
      { id: "codex", target: "codex", expect: "login", timeoutMs: 15 * 60_000 },
      { id: "wire", target: "claude", gate: OUTSIDE_GATE, expect: "login", timeoutMs: 10 * 60_000 },
      { id: "again", target: "claude", expect: "login", timeoutMs: 3 * 60_000 },
    ] };
const gw = await startFixtureGateway({ root: ROOT, box: BOX, token: TOKEN, page: buildPage({ root: ROOT, plan }), nodeAgent: !SAFE });
console.log(`게이트웨이 ${gw.url} · 계정 서버 자리 ${gw.cloudUrl} · 홈 ${HOME} · 기록 ${OUT}`);

// 이 PC 가 그 워크스페이스에 로그인돼 있는 상태 — 회사 서버에 직접 로그인한 판(토큰). 앱은 이 두 파일로 로그인을 판정한다(main.mjs refreshState).
mkdirSync(LV, { recursive: true });
writeFileSync(join(LV, "gateway-url"), gw.url + "\n");
writeFileSync(join(LV, "token"), TOKEN + "\n");
try { chmodSync(join(LV, "token"), 0o600); } catch { /* 윈도우 */ }

// ── 앱 ────────────────────────────────────────────────────────────────────────
const stub = join(ROOT, "scripts", "desktop-e2e", "main-stub.cjs");
const appEnv = {
  ...baseEnv,
  LIVELY_CLOUD_URL: gw.cloudUrl,
  LIVELY_E2E_LOG: EVENTS,
  LIVELY_E2E_USER_DATA: join(BOX, "user-data"),
  ...(SAFE ? {} : { LIVELY_E2E_ACCEPT: `^(${ACCEPT.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})$` }),
  ELECTRON_ENABLE_LOGGING: "1",
};
const readEvents = () => {
  if (!existsSync(EVENTS)) return [];
  return readFileSync(EVENTS, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { kind: "bad-line", line: l }; } });
};
/** 이 PC 의 라이블리 명령어로 상태를 읽는다(`lively status --json`) — 처음 설정의 결과를 앱이 아니라 명령어에게 묻는다. 못 읽으면 { error }. */
const cliStatus = () => new Promise((resolve) => {
  const cli = join(LV, "lib", "lively.mjs");
  if (!existsSync(cli)) { resolve({ error: "명령어가 없다" }); return; }
  const ch = spawn(process.execPath, [cli, "status", "--json"], { env: { ...inherited, ...(SAFE ? baseEnv : {}) }, stdio: ["ignore", "pipe", "pipe"] });
  ch.on("error", (e) => resolve({ error: `띄우지 못했다: ${e.message}` }));   // 없으면 시험 전체가 잡히지 않은 오류로 죽는다
  let out = "", err = "";
  const timer = setTimeout(() => { try { ch.kill(); } catch { /* */ } }, 90_000);
  ch.stdout.on("data", (d) => { out += d; }); ch.stderr.on("data", (d) => { err += d; });
  ch.on("close", (code) => {
    clearTimeout(timer);
    const a = out.indexOf("{"), b = out.lastIndexOf("}");
    try { resolve({ code, json: JSON.parse(out.slice(a, b + 1)) }); } catch { resolve({ code, error: `JSON 이 아니다: ${(out || err).slice(0, 300)}` }); }
  });
});
/** 라이블리 밖에서 그 AI 도구를 깐다 — 라이블리 CLI 가 쓰는 **그** 공급사 명령(harness-registry installPlanFor)을 그대로. */
const installOutside = (id) => new Promise((resolve) => {
  const p = installPlanFor(id, { platform: process.platform, homeDir: HOME, env: process.env });
  if (!p || !p.cmd) { resolve({ ok: false, error: "설치 명령이 없다" }); return; }
  const [cmd, args] = p.shell === "powershell" ? ["powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", p.cmd]] : ["/bin/sh", ["-c", p.cmd]];
  const ch = spawn(cmd, args, { env: inherited, stdio: ["ignore", "pipe", "pipe"] });
  ch.on("error", (e) => resolve({ ok: false, error: `띄우지 못했다: ${e.message}`, cmd: p.cmd }));
  const log = join(OUT, `outside-install-${id}.log`);
  const timer = setTimeout(() => { try { ch.kill(); } catch { /* */ } }, 10 * 60_000);
  for (const s of [ch.stdout, ch.stderr]) s.on("data", (d) => { try { appendFileSync(log, d); } catch { /* */ } });
  ch.on("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0, code, cmd: p.cmd }); });
});
const between = { started: false, done: false, mid: null, outside: null, after: null };
/** (#6252) 노드 진단 — 명령어의 «도는가» 판정(nodeProcProbe)과 같은 명령 · 데몬 자리를 그대로 찍는다(판정이 «모름» 일 때 원인을 본다). */
const nodeDiag = () => {
  const lines = [];
  const run = (cmd, args, keep = (l) => true) => {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 20_000 });
    const out = String(r.stdout || "").split(/\r?\n/).filter((l) => l.trim() && keep(l)).slice(0, 40).join("\n    ");
    lines.push(`$ ${cmd} ${args.join(" ")}  → exit ${r.status}${r.error ? ` · ${r.error.message}` : ""}\n    ${out}${r.stderr ? `\n    [stderr] ${String(r.stderr).trim().slice(0, 300)}` : ""}`);
  };
  if (WIN) {
    run("powershell", ["-NoProfile", "-Command", "@(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*node-agent*agent.mjs*' }).Count"]);
    run("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)\" }"]);
    run("schtasks", ["/Query", "/TN", "Lively Node Agent"]);
  } else {
    run("pgrep", ["-f", "node-agent/agent.mjs"]);
    run("ps", ["-axo", "pid,ppid,command"], (l) => /agent\.mjs|node-agent/.test(l));
    run("launchctl", ["print", `gui/${process.getuid()}/io.lvly.node-agent`], (l) => /state|pid|last exit|program/i.test(l));
  }
  return lines.join("\n");
};
let liveStatus = null, diagLive = "", diagAfter = "";
//  (#6261) 터미널 왕복 — 윈도우의 빈 셸 판은 cmd.exe /K(src/terminal/catalog.ts harnessLaunchArgv), 맥은 tmux 의 기본 셸.
const TERM_EXPECT = "LIVELY_E2E_42_OK";
const TERM_LINES = WIN ? ["set /a X=6*7 >nul", "echo LIVELY_E2E_%X%_OK"] : ["echo LIVELY_E2E_$((6*7))_OK"];
let term = null;

const t0 = Date.now();
let exited = null, timedOut = false;
//  `-r` — 개발용 일렉트론이 앱보다 먼저 시험 장치를 싣는다(main-stub.cjs 머리말). 앱이 띄우는 CLI 자식에는 물려 가지 않는다.
const app = spawn(electronBin, ["-r", stub, join(ROOT, "desktop")], { cwd: ROOT, env: appEnv, stdio: ["ignore", "pipe", "pipe"] });
app.on("exit", (code, signal) => { exited = { code, signal, at: Date.now() }; });
for (const s of [app.stdout, app.stderr]) s.on("data", (d) => { try { appendFileSync(APP_LOG, d); } catch { /* */ } });
try {
  // ── 지켜보기 — 화면 보고와 앱 기록을 들어오는 대로 찍는다(CI 로그가 곧 진행 상황이다) ──
  let seenReports = 0, seenEvents = 0, seenNode = 0;
  const printNew = () => {
    for (const r of gw.reports.slice(seenReports)) {
      const at = secs(r.t - t0);
      if (r.kind === "snap") {
        const v = r.view || {};
        console.log(`  [화면 ${at}] ${r.id} · 걸음 ${j(v.steps)} ${j(v.states)}${v.inst ? ` · 막대 «${v.inst.t}» ${v.inst.p}` : ""}${v.fail ? ` · 실패 «${v.fail}»` : ""}${v.note ? ` · 알림 «${v.note}»` : ""}${v.paste ? " · 붙여넣기 칸" : ""}${v.retry ? " · [다시 시도]" : ""}${v.skip ? " · [설치 없이 로그인]" : ""}`);
      } else console.log(`  [화면 ${at}] ${r.kind} ${j({ ...r, t: undefined, kind: undefined })}`);
    }
    seenReports = gw.reports.length;
    const ev = readEvents();
    for (const e of ev.slice(seenEvents)) {
      const at = secs(e.t - t0);
      if (e.kind === "dialog") console.log(`  [앱 ${at}] 확인 창 «${e.message}» → ${e.buttons[e.response] ?? e.response}`);
      else if (e.kind === "ipc" && e.result !== undefined) console.log(`  [앱 ${at}] 다리 ${e.channel.replace("lively-web:computer:", "")} ${j(e.args)} → ${j(e.result)} (${secs(e.ms)})`);
      else if (e.kind === "ipc" && e.error) console.log(`  [앱 ${at}] 다리 ${e.channel} 오류 ${e.error}`);
      //  브라우저 열기는 출처만 찍는다 — 로그인 주소의 state · code_challenge 를 CI 로그에 남기지 않는다(기록 파일에는 있다).
      else if (e.kind === "open-external") console.log(`  [앱 ${at}] 브라우저 열기(막음) ${(() => { try { return new URL(e.url).origin; } catch { return "?"; } })()}`);
      else if (e.kind !== "ipc" && e.kind !== "ipc-start") console.log(`  [앱 ${at}] ${e.kind} ${j({ ...e, t: undefined, kind: undefined })}`);
    }
    seenEvents = ev.length;
    for (const e of gw.nodeEvents.slice(seenNode)) console.log(`  [노드 ${secs(e.t - t0)}] ${e.kind} ${j({ ...e, t: undefined, kind: undefined })}`);
    seenNode = gw.nodeEvents.length;
  };
  const deadline = t0 + (SAFE ? 4 : 35) * 60_000;
  //  화면이 먼저 끝나도 앱이 받은 설치 요청이 아직 돌고 있으면 끝날 때까지 기다린다 — 설치 도중에 끄면 «안 깔렸다» 가 엉뚱한 이유로 나온다.
  const pendingTools = () => {
    const ev = readEvents();
    const mine = (e) => e.channel === TOOL_CH || e.channel === PC_CH;
    return ev.filter((e) => e.kind === "ipc-start" && mine(e)).length - ev.filter((e) => e.kind === "ipc" && mine(e)).length;
  };
  //  (#6250) codex-wire 의 걸음 사이 — ChatGPT 걸음이 끝나고 앱이 받은 일이 다 끝나면: 처음 설정 결과를 읽고 → Claude Code 를 라이블리 밖에서
  //   깔고 → 다시 읽은 뒤 문을 연다. 비동기로 돈다(게이트웨이 · 화면의 요청을 막지 않는다).
  //  무엇이 던져져도 문은 연다 — 안 열면 화면이 문 앞에서 15분을 기다린 뒤에야 끝난다. 실패는 C4 · C5 가 사유와 함께 말한다.
  const runBetween = async () => {
    between.started = true;
    try {
      console.log("  [시험] ChatGPT 걸음 끝 — 처음 설정 결과를 읽는다");
      between.mid = await cliStatus();
      console.log(`  [시험] Claude Code 를 라이블리 밖에서 깐다(공급사 설치기): ${(installPlanFor("claude", { platform: process.platform }) || {}).cmd}`);
      between.outside = await installOutside("claude");
      between.after = await cliStatus();
      console.log(`  [시험] 밖에서 깐 결과 ${j({ ok: between.outside.ok, code: between.outside.code, error: between.outside.error })} — 문을 연다`);
    } catch (e) {
      between.error = String((e && e.message) || e);
      console.log(`  [시험] 걸음 사이 일이 실패했다: ${between.error} — 문을 연다`);
    } finally {
      between.done = true;
      gw.openGate(OUTSIDE_GATE);
    }
  };
  while (Date.now() < deadline) {
    printNew();
    if (gw.reports.some((r) => r.kind === "done" || r.kind === "fatal")) break;
    if (exited) { console.log(`앱이 먼저 끝났다: ${j(exited)}`); break; }
    const cx = gw.reports.find((r) => r.kind === "step" && r.id === "codex");
    if (SCENARIO === "codex-wire" && !between.started && cx && cx.outcome === "login" && pendingTools() === 0) void runBetween();
    await sleep(1000);
  }
  while (!exited && Date.now() < deadline && pendingTools() > 0) { printNew(); await sleep(1000); }
  //  (#6252) 노드를 등록했으면 데몬이 띄운 에이전트의 hello 를 기다린다(늦을 수 있다 — 90초까지). 앱과 따로 도는 프로세스다.
  if (!SAFE && gw.nodeEvents.some((e) => e.kind === "register" || e.kind === "rotate")) {
    const until = Math.min(deadline, Date.now() + 90_000);
    while (Date.now() < until && !gw.nodeEvents.some((e) => e.kind === "hello")) { printNew(); await sleep(1000); }
    //  (#6261) 붙었으면 웹이 하듯 터미널을 열어 본다 — 셸 세션 만들기 → 붙기 → 명령 → 그 셸이 계산한 결과.
    if (gw.nodeEvents.some((e) => e.kind === "hello")) {
      try { term = await gw.nodeTerminal({ lines: TERM_LINES, expect: TERM_EXPECT, timeoutMs: 60_000 }); }
      catch (e) { term = { ok: false, step: "throw", error: String(e?.message || e), ms: {}, bytes: 0, tail: "" }; }
      printNew();
      console.log(`  [터미널] ${j({ ok: term.ok, step: term.step, ms: term.ms, killed: term.killed, bytes: term.bytes, error: term.error })}`);
    }
    //  앱을 끄기 **전에** 명령어로 노드 상태를 읽는다 — 앱을 끄는 손(윈도우 taskkill /T)이 앱이 띄운 것까지 거둘 수 있다.
    liveStatus = await cliStatus();
    diagLive = nodeDiag();
  }
  printNew();
  timedOut = Date.now() >= deadline;
} finally {
  // ── 앱 끝내기 — 이 시험이 띄운 그 프로세스(와 그 자식)만. 위에서 무엇이 던져져도 앱을 남기지 않는다 ──
  if (!exited) {
    if (WIN) spawnSync("taskkill", ["/pid", String(app.pid), "/T", "/F"], { stdio: "ignore" });
    else app.kill("SIGTERM");
    for (let i = 0; i < 20 && !exited; i++) await sleep(500);
    if (!exited && !WIN) app.kill("SIGKILL");
  }
}

// ── 판정 ──────────────────────────────────────────────────────────────────────
//  처음 설정의 결과 — 앱을 끈 뒤 이 PC 의 명령어로 잰다(앱의 말이 아니라 명령어의 말).
const finalStatus = SAFE ? null : await cliStatus();
if (!SAFE && liveStatus) diagAfter = nodeDiag();
const harnessOf = (st, id) => (st && st.json && st.json.harness && st.json.harness[id]) || {};
/** 그 AI 도구를 앱과 따로 찾고 진짜로 실행한다(--version). 윈도우의 .cmd 는 셸 없이 못 띄운다(Node 가 거부한다). */
const runsOk = (id) => {
  const bin = findHarnessBin({ id, exists: existsSync, env: process.env, home: HOME });
  const env = { ...inherited, CLAUDE_CONFIG_DIR: join(HOME, ".claude") };
  const ver = !bin ? null
    : WIN && /\.(cmd|bat)$/i.test(bin) ? spawnSync(`"${bin}" --version`, { shell: true, encoding: "utf8", timeout: 120_000, env })
      : spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 120_000, env });
  return { ok: !!bin && !!ver && ver.status === 0 && /\d+\.\d+/.test(ver.stdout || ""), bin, status: ver && ver.status, out: ver && String(ver.stdout || ver.stderr || "").trim().slice(0, 120) };
};
const events = readEvents();
const dialogs = events.filter((e) => e.kind === "dialog");
const installAsks = dialogs.filter((e) => e.message === INSTALL_TITLE);
//  다리 부름 — **부른 차례대로**(끝난 차례가 아니다). 답 줄은 시작 줄과 번호(id)로 짝짓는다. 답이 없으면 result 가 비어 있다.
const toolDone = events.filter((e) => e.kind === "ipc" && e.channel === TOOL_CH);
const toolCalls = events.filter((e) => e.kind === "ipc-start" && e.channel === TOOL_CH)
  .map((s) => toolDone.find((d) => d.id === s.id) || { ...s, kind: "ipc", result: undefined, pending: true });
//  (#6237) 이 PC 로그인 다리 — 같은 짝짓기.
const pcDone = events.filter((e) => e.kind === "ipc" && e.channel === PC_CH);
const pcCalls = events.filter((e) => e.kind === "ipc-start" && e.channel === PC_CH)
  .map((s) => pcDone.find((d) => d.id === s.id) || { ...s, kind: "ipc", result: undefined, pending: true });
const opened = events.filter((e) => e.kind === "open-external").map((e) => { try { return new URL(e.url).origin; } catch { return null; } });
const cancelSent = (id) => gw.reports.find((r) => r.kind === "cancel-sent" && r.id === id);
const boot = gw.reports.find((r) => r.kind === "boot");
const stepOf = (id) => gw.reports.find((r) => r.kind === "step" && r.id === id);
const done = gw.reports.find((r) => r.kind === "done");
const fatal = gw.reports.find((r) => r.kind === "fatal");
const claudeStarts = gw.starts.filter((s) => s.harness === "claude");

//  --safe 인데 앱이 이 PC 의 Claude Code 를 찾았다(묻지 않고 곧바로 로그인 단계) — 설치 길을 못 봤으니 판정하지 않는다.
if (SAFE && !installAsks.length && stepOf("cancel") && stepOf("cancel").outcome === "login") {
  console.log("\n이 PC 에 이미 Claude Code 가 있어 앱이 묻지 않고 넘어갔습니다(앱은 로그인 셸의 PATH 로 찾습니다).\n"
    + "설치 길은 Claude Code 가 없는 PC 나 CI(desktop-e2e 워크플로)에서 보세요.");
  await gw.close();
  process.exit(3);
}

let failed = 0;
const rows = [];
const check = (id, label, ok, detail = "") => { rows.push({ id, label, ok: !!ok, detail }); if (!ok) failed++; };

check("R0", "앱 메인에 시험 장치(main-stub)가 실렸다", events.some((e) => e.kind === "stub-loaded"), `기록 ${events.length}줄`);
check("R1", "앱 창이 시험 페이지를 워크스페이스로 싣고 토큰 · 이 PC 로그인 다리(aiPcLogin)를 받았다",
  boot && boot.token === true && boot.bridge && boot.bridge.aiPcLogin === "function", j(boot && { token: boot.token, bridge: boot.bridge, origin: boot.origin }));
if (SCENARIO === "claude") check("R2", `설치 확인 창이 한 번 떴다 — «${INSTALL_TITLE}» · 이유 «${INSTALL_WHY}» · [설치]/[취소]`,
  installAsks.length === 1 && installAsks[0].detail.includes(INSTALL_WHY) && j(installAsks[0].buttons) === j(["설치", "취소"]),
  j(dialogs.map((d) => ({ message: d.message, buttons: d.buttons, response: d.response }))));
//  시험이 고른 창 밖에서는 늘 그 창의 [취소](단추 하나짜리 알림은 그 단추)로 답했다 — main-stub 이 적은 cancel 과 견준다.
const accepted = SAFE ? [] : ACCEPT;
check("R3", "시험이 고르지 않은 확인 창은 하나도 승인하지 않았다", dialogs.every((d) => accepted.includes(d.message) || d.response === d.cancel),
  j(dialogs.filter((d) => !accepted.includes(d.message) && d.response !== d.cancel).map((d) => ({ message: d.message, buttons: d.buttons, response: d.response, cancel: d.cancel }))));

if (SAFE) {
  const s = stepOf("cancel");
  check("S1", "[취소] → 이 PC 로그인 다리가 «취소» 로 답했다", pcCalls[0] && pcCalls[0].result && pcCalls[0].result.ok === false && pcCalls[0].result.cancelled === true, j(pcCalls.map((c) => c.result)));
  check("S2", "서버 로그인을 시작하지 않았다 · 화면이 취소했다는 말과 [다시 시도] 를 보였다", claudeStarts.length === 0 && s && s.outcome === "cancelled", j({ starts: claudeStarts.length, step: s && { outcome: s.outcome, view: s.view } }));
  check("S3", "이 PC 에 아무것도 깔지 않았다(명령어 · Claude Code)", !existsSync(join(LV, "lib", "lively.mjs")) && !findHarnessBin({ id: "claude", exists: existsSync, env: baseEnv, home: HOME }),
    j(existsSync(LV) ? readdirSync(LV) : []));
} else if (SCENARIO === "claude") {
  const first = stepOf("first"), again = stepOf("again");
  const c1 = pcCalls[0], c2 = pcCalls[1];
  const s1 = cancelSent("first"), s2 = cancelSent("again");
  check("I1", "처음 [연결] — 이 PC 로그인 다리 {harness:claude} → 설치 확인 창(승인) → 설치 → 이 PC 의 브라우저 로그인 단계",
    c1 && j(c1.args) === j([{ harness: "claude" }]) && first && first.outcome === "login" && installAsks.length === 1 && !toolCalls.length,
    j({ args: c1 && c1.args, outcome: first && first.outcome, phases: first && first.view && first.view.phases, asks: installAsks.length, toolCalls: toolCalls.length }));
  // 앱이 찾은 것과 따로 — 공급사 설치기의 자리에서 찾고 진짜로 실행해 본다. 윈도우의 .cmd 는 셸 없이 못 띄운다(Node 가 거부한다).
  const bin = findHarnessBin({ id: "claude", exists: existsSync, env: process.env, home: HOME });
  const verEnv = { ...inherited, CLAUDE_CONFIG_DIR: join(HOME, ".claude") };
  const ver = !bin ? null
    : WIN && /\.(cmd|bat)$/i.test(bin) ? spawnSync(`"${bin}" --version`, { shell: true, encoding: "utf8", timeout: 120_000, env: verEnv })
      : spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 120_000, env: verEnv });
  check("I2", "Claude Code 가 이 PC 에 실제로 깔렸고 실행된다(claude --version)", !!bin && ver && ver.status === 0 && /\d+\.\d+/.test(ver.stdout || ""),
    j({ bin, status: ver && ver.status, out: ver && String(ver.stdout || ver.stderr || "").trim().slice(0, 120) }));
  check("I3", "★ 진짜 CLI 가 터미널 없이 브라우저 로그인을 기다렸다 — 앱이 claude.ai 로그인 주소를 받았고(다시 열기) 멈추라 하니 «취소» 로 답했다",
    s1 && s1.reopen && s1.reopen.ok === true && opened.includes(CLAUDE_ORIGIN) && c1 && c1.result && c1.result.ok === false && c1.result.cancelled === true,
    j({ reopen: s1 && s1.reopen, tries: s1 && s1.tries, opened, result: c1 && c1.result }));
  check("I4", "다시 [연결] — 확인 창 없이 곧바로 이 PC 의 브라우저 로그인 단계 → 멈춤 «취소»",
    again && again.outcome === "login" && c2 && c2.result && c2.result.cancelled === true && installAsks.length === 1 && s2 && s2.reopen && s2.reopen.ok === true,
    j({ outcome: again && again.outcome, phases: again && again.view && again.view.phases, result: c2 && c2.result, asks: installAsks.length, reopen: s2 && s2.reopen }));
  check("I5", "★ 서버(중앙 컴퓨터) 로그인은 한 번도 시작하지 않았다 — [연결] 은 이 PC 에 로그인한다", claudeStarts.length === 0, j({ starts: claudeStarts.length }));
  check("I6", "처음 설정 결과(이 PC 의 명령어로 잼) — 명령어가 돌고 Claude Code 가 라이블리와 이어졌다",
    !!finalStatus.json && harnessOf(finalStatus, "claude").wired === true, j({ error: finalStatus.error, cli: finalStatus.json && finalStatus.json.cli, claude: harnessOf(finalStatus, "claude") }));
} else {
  //  (#6250) codex-wire — ChatGPT 로 처음 설정 → 라이블리 밖에서 깐 Claude Code → [연결] 이 잇는다.
  const sCodex = stepOf("codex"), sWire = stepOf("wire"), sAgain = stepOf("again");
  const codexAsks = dialogs.filter((d) => d.message === CODEX_TITLE);
  const wireAsks = dialogs.filter((d) => d.message === WIRE_TITLE);
  const [p1, p2, p3] = pcCalls;   // 부른 차례 — ChatGPT · Claude(잇기) · Claude(다시)
  const argsOf = (c) => c && j(c.args);
  const firstRows = ["라이블리 명령어 설치 · 로그인 저장", "Codex 설치", "AI 도구 연결 · Codex", "작업 폴더 등록", "웹에서 이 컴퓨터 쓰기 켜기"];
  check("C1", `ChatGPT [연결] — «${CODEX_TITLE}» 한 번 · 이유 · 처음 설정 줄(명령어 · Codex 설치 · 연결 · 작업 폴더 · 웹에서 이 컴퓨터 쓰기) · [설치]/[취소]`,
    codexAsks.length === 1 && codexAsks[0].detail.includes(CODEX_WHY) && firstRows.every((x) => codexAsks[0].detail.includes(x)) && j(codexAsks[0].buttons) === j(["설치", "취소"]),
    j(codexAsks.map((d) => ({ detail: d.detail, buttons: d.buttons }))));
  const cx = runsOk("codex");
  check("C2", "Codex 가 이 PC 에 실제로 깔렸고 실행된다(codex --version)", cx.ok, j(cx));
  const sc = cancelSent("codex");
  check("C3", `ChatGPT 의 이 PC 로그인 단계 — 앱이 ${CODEX_ORIGIN} 주소를 받았고 멈추라 하니 «취소»`,
    sCodex && sCodex.outcome === "login" && argsOf(p1) === j([{ harness: "codex" }]) && sc && sc.reopen && sc.reopen.ok === true && opened.includes(CODEX_ORIGIN) && p1.result && p1.result.cancelled === true,
    j({ outcome: sCodex && sCodex.outcome, args: p1 && p1.args, reopen: sc && sc.reopen, opened, result: p1 && p1.result }));
  const mid = between.mid || {};
  check("C4", "처음 설정 결과(이 PC 의 명령어로 잼) — 명령어가 돌고 Codex 가 라이블리와 이어졌다",
    !!mid.json && harnessOf(mid, "codex").wired === true, j({ error: mid.error, cli: mid.json && mid.json.cli, codex: harnessOf(mid, "codex") }));
  const outside = findHarnessBin({ id: "claude", exists: existsSync, env: process.env, home: HOME });
  check("C5", "전제 — Claude Code 를 라이블리 밖에서(공급사 설치기) 깔았고, 명령어가 «안 이어짐» 으로 본다",
    !!(between.outside && between.outside.ok) && !!outside && harnessOf(between.after, "claude").wired === false,
    j({ outside: between.outside, bin: outside, claude: harnessOf(between.after, "claude"), error: between.error || (between.after && between.after.error) }));
  check("C6", `★ Claude [연결] — 설치가 아니라 «${WIRE_TITLE}» 한 번 · 이유 · [연결]/[취소] → 이은 뒤 이 PC 로그인 단계`,
    wireAsks.length === 1 && wireAsks[0].detail.includes(WIRE_WHY) && !wireAsks[0].detail.includes("Claude Code 설치") && j(wireAsks[0].buttons) === j(["연결", "취소"])
      && !installAsks.length && sWire && sWire.outcome === "login" && argsOf(p2) === j([{ harness: "claude" }]),
    j({ asks: dialogs.map((d) => ({ message: d.message, response: d.response })), wire: wireAsks.map((d) => d.detail), outcome: sWire && sWire.outcome, args: p2 && p2.args, result: p2 && p2.result }));
  check("C7", "★ 이은 결과(이 PC 의 명령어로 잼) — Claude Code 가 라이블리와 이어졌다",
    !!finalStatus.json && harnessOf(finalStatus, "claude").wired === true, j({ error: finalStatus.error, claude: harnessOf(finalStatus, "claude") }));
  check("C8", "다시 Claude [연결] — 묻지 않고 곧바로 로그인 단계(연결 확인은 처음 한 번뿐)",
    sAgain && sAgain.outcome === "login" && wireAsks.length === 1 && codexAsks.length === 1 && argsOf(p3) === j([{ harness: "claude" }]),
    j({ outcome: sAgain && sAgain.outcome, wireAsks: wireAsks.length, codexAsks: codexAsks.length, args: p3 && p3.args }));
  check("C9", "서버(중앙 컴퓨터) 로그인은 한 번도 시작하지 않았다", gw.starts.length === 0, j(gw.starts));
}
if (!SAFE) {
  //  (#6252) 노드 — 처음 설정의 «웹에서 이 컴퓨터 쓰기 켜기». 등록 → 묶음 → 데몬 → 에이전트가 그 노드 토큰으로 붙어 hello.
  const reg = gw.nodeEvents.find((e) => e.kind === "register" || e.kind === "rotate");
  const gotBundle = gw.nodeEvents.some((e) => e.kind === "bundle");
  const hello = gw.nodeEvents.find((e) => e.kind === "hello");
  const nodeSt = liveStatus && liveStatus.json && liveStatus.json.node;   // 앱을 끄기 전에 읽은 것
  const nodeAfter = finalStatus && finalStatus.json && finalStatus.json.node;
  check("N1", "처음 설정의 «웹에서 이 컴퓨터 쓰기» — 노드를 등록하고(노드 토큰) 에이전트 묶음을 받았다",
    !!reg && gotBundle, j({ reg: reg && { kind: reg.kind, id: reg.id }, bundle: gotBundle, events: gw.nodeEvents.map((e) => e.kind) }));
  check("N2", "★ 진짜 에이전트가 데몬으로 떠서 그 노드 토큰으로 붙고 hello 를 보냈다(노드 id · 이 OS)",
    !!hello && !!reg && hello.id === reg.id && hello.node === reg.id && hello.platform === process.platform,
    j({ hello: hello && { id: hello.id, node: hello.node, platform: hello.platform, caps: hello.caps }, reg: reg && reg.id, denied: gw.nodeEvents.filter((e) => e.kind === "ws-denied").length }));
  check("N3", "명령어 상태 — 노드가 등록됐고 데몬이 돈다(lively status --json 의 node · 앱을 끄기 전)",
    !!nodeSt && nodeSt.registered === true && nodeSt.daemon === true && nodeSt.running === true && !!reg && nodeSt.id === reg.id,
    j({ live: nodeSt, after: nodeAfter, error: liveStatus && liveStatus.error }));
  writeFileSync(join(OUT, "node-diag.txt"), `── 앱을 끄기 전 ──\n${diagLive}\n\n── 앱을 끈 뒤 ──\n${diagAfter}\n`);
  //  (#6261) 웹에서 이 컴퓨터로 터미널.
  check("N4", "★ 웹에서 이 컴퓨터로 터미널 — 셸 세션을 열어 명령을 치면 그 컴퓨터의 셸이 계산한 결과(LIVELY_E2E_42_OK)가 돌아온다",
    !!term && term.ok === true && term.step === "found",
    j({ step: term && term.step, ms: term && term.ms, bytes: term && term.bytes, error: term && term.error, lines: TERM_LINES, tail: term && term.tail }));
  check("N5", "터미널 세션을 닫고 그 컴퓨터에서 지웠다(kill)", !!term && term.killed === true, j({ killed: term && term.killed, error: term && term.error }));
  if (term) writeFileSync(join(OUT, "node-terminal.json"), JSON.stringify(term, null, 1));
}
check("R9", "화면 오류 없음 · 제한 시간 안에 끝났다", !fatal && done && done.errors.length === 0 && !timedOut, j({ fatal: fatal && fatal.message, errors: done && done.errors, timedOut }));

// ── 보고 · 기록 ────────────────────────────────────────────────────────────────
writeFileSync(join(OUT, "requests.json"), JSON.stringify(gw.requests, null, 1));
writeFileSync(join(OUT, "reports.json"), JSON.stringify(gw.reports, null, 1));
writeFileSync(join(OUT, "starts.json"), JSON.stringify(gw.starts, null, 1));
writeFileSync(join(OUT, "node-events.json"), JSON.stringify(gw.nodeEvents, null, 1));
const uniq = (rs) => [...new Set(rs.map((r) => `${r.from} ${r.method} ${r.path} → ${r.status}`))];
const unanswered = uniq(gw.requests.filter((r) => r.status === 404 || r.status === 401));
const faked = uniq(gw.requests.filter((r) => r.fallback));
if (!SAFE && existsSync(LV)) {
  const listing = [];
  const walk = (d, depth) => { for (const n of readdirSync(d)) { const p = join(d, n); let st; try { st = statSync(p); } catch { continue; } listing.push(`${p.slice(LV.length)}${st.isDirectory() ? "/" : ` ${st.size}B`}`); if (st.isDirectory() && depth < 2) walk(p, depth + 1); } };
  try { walk(LV, 0); } catch { /* */ }
  writeFileSync(join(OUT, "lively-home.txt"), listing.join("\n") + "\n");
}
const table = rows.map((r) => `[${r.ok ? "PASS" : "FAIL"}] ${r.id} ${r.label}${r.ok ? "" : `\n        ${r.detail}`}`).join("\n");
const summary = `데스크톱 e2e (${SAFE ? "safe — 설치 취소" : `CI — 진짜 설치 · ${SCENARIO}`}) · ${process.platform} · ${secs(Date.now() - t0)}\n${table}\n`
  + (unanswered.length ? `\n답하지 않은 요청(참고):\n  ${unanswered.join("\n  ")}\n` : "")
  + (faked.length ? `\n흉내 없이 «됐다» 로 답한 화면 요청(참고 — 화면이 새로 묻는 것이면 fixture-gateway.mjs 에 답을 더한다):\n  ${faked.join("\n  ")}\n` : "")
  + `\n기록: ${OUT}\n`;
writeFileSync(join(OUT, "summary.txt"), summary);
console.log("\n" + summary);
if (failed && existsSync(APP_LOG)) console.log("── 앱 출력(끝 60줄) ──\n" + readFileSync(APP_LOG, "utf8").split("\n").slice(-60).join("\n"));
if (failed && (diagLive || diagAfter)) console.log(`── 노드 진단 ──\n[앱을 끄기 전]\n${diagLive}\n[앱을 끈 뒤]\n${diagAfter}`);

await gw.close();
//  --safe 의 시험 폴더는 통과했을 때만 지운다 — 실패하면 기록(app-events.jsonl 등)을 남긴다.
if (SAFE && !KEEP && !failed && !process.env.LIVELY_E2E_OUT) { try { rmSync(BOX, { recursive: true, force: true }); } catch { /* */ } }
process.exit(failed ? 1 : 0);
