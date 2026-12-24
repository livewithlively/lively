#!/usr/bin/env node
// lively CLI — 멤버가 쓰는 단일 명령 표면 (#864)
// ────────────────────────────────────────────────────────────────────────────
// 왜 있나 — 종전엔 웹이 건네는 **복붙 한 줄**이 곧 설치기였다(토큰이 명령줄에 박히고, mac/win 이 서로
//  다른 코드였고, 1,400자 PowerShell 을 아무도 디버깅 못 했다). 그 표면 전부를 이 파일 하나로 모은다.
//
// 이 CLI 만이 할 수 있는 일(자동 업데이트가 구조적으로 못 하는 축):
//   **MCP 클라이언트 재등록(`claude mcp remove` → `add`)**. 이건 원자적이지 않아서 백그라운드 업데이터
//   (kit/hooks/self-update.mjs)가 일부러 뺐다 — 중간에 죽으면 멤버의 lively MCP 등록이 사라진다.
//   포그라운드 CLI 는 사람이 보고 있고 실패를 즉시 알릴 수 있으니 안전하게 할 수 있다.
//   → 관리자가 org MCP 서버를 추가했을 때 Claude 멤버가 손대야 하던 유일한 일이 `lively update` 로 닫힌다.
//
// 설계 원칙
//   · 의존성 0 (Node ≥20 내장 fetch). 하네스가 이미 Node 를 요구하므로(훅이 전부 .mjs) 새 런타임을 안 만든다.
//   · 설치의 **엔진은 여전히 setup/user-install.mjs** — CLI 는 오케스트레이터다(비파괴 머지 로직을 복제하지 않는다).
//     [[delivery-install-invariants]] ① 비파괴 설치는 그 파일이 지키고, 여기선 그 계약을 깨지 않는 것이 임무.
//   · 토큰은 argv 에 싣지 않는다 — `lively login` 은 /dev/tty 가림 입력(셸 히스토리에 안 남음).
//   · 전 경로 한국어 + 실패는 실패라고 말한다(조용한 반쪽 설치 금지).
//
// 환경변수: LIVELY_HOME(HOME 리다이렉트 — 샌드박스/테스트) · LIVELY_TOKEN · LIVELY_GATEWAY_URL
//           CLAUDE_CONFIG_DIR(멀티프로필 #346)

import {
  readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, chmodSync,
  readdirSync, statSync, realpathSync, openSync, writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  execFileSync as nodeExecFileSync,
  spawn as nodeSpawn,
  spawnSync as nodeSpawnSync,
} from "node:child_process";
import { ReadStream, WriteStream } from "node:tty";
import { fileURLToPath, pathToFileURL } from "node:url";
import crypto from "node:crypto";

// ── 0. 상수 · 경로 ──────────────────────────────────────────────────────────
const CLI_VERSION = "1.0.0";
const WIN = process.platform === "win32";
// 부트스트랩은 이 단일 파일만 내려받으므로 공용 setup/host-effects.mjs 를 정적 import할 수 없다.
// 같은 deny/native 계약을 인라인 포트로 유지하고, 설치 뒤 동적 모듈에는 이 객체 자체를 capability로 넘긴다.
const HOST_EFFECTS_MODE = process.env.LIVELY_HOST_EFFECTS !== "deny"
  ? "native"
  : (process.env.LIVELY_HOST_EFFECTS_TEST_MODE === "sandbox" ? "sandbox" : "deny");
const SANDBOX_EXEC_ALLOW = new Set(["where", "command", "hostname", "whoami"]);
const inlineUnquote = (value) => String(value || "").replace(/^"|"$/g, "");
const inlineCommandName = (command) => inlineUnquote(command).replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();
// ★ 심링크를 푼 형태도 함께 본다 — 공용 포트(kit/setup/host-effects.mjs inside)와 **같은 계약**이다.
//  안 그러면 macOS 에서 모든 임시경로가 '샌드박스 밖' 으로 판정된다: tmpdir()=/var/folders/… 인데 그 안
//  폴더의 realpath 는 /private/var/folders/… 이고, resolve() 는 심링크를 안 푼다 → git 이 막힌다.
//  리눅스 CI(/tmp)에서는 안 나서 **CI 초록·맥 빨강**이 됐다. 자세한 실측은 공용 포트 주석 참조.
const inlineRealish = (p) => { try { return realpathSync(p); } catch { return p; } };
const inlinePathForms = (p) => { const r = resolve(p); const real = inlineRealish(r); return real === r ? [r] : [r, real]; };
const inlineInside = (file, root) => {
  if (!file || !root) return false;
  const key = (p) => process.platform === "win32" ? String(p).toLowerCase() : String(p);
  const fs_ = inlinePathForms(file).map(key), rs = inlinePathForms(root).map(key);
  return fs_.some((f) => rs.some((r) => f === r || f.startsWith(r.endsWith(sep) ? r : r + sep)));
};
const inlineResolvedCommand = (command) => {
  const raw = inlineUnquote(command);
  if (isAbsolute(raw)) return raw;
  const exts = WIN ? String(process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  for (const dir of String(process.env.PATH || "").split(delimiter).filter(Boolean)) {
    for (const ext of ["", ...exts]) {
      const p = resolve(dir, raw + ext);
      if (existsSync(p)) return p;
    }
    try {
      const wanted = new Set([raw, ...exts.map((ext) => raw + ext)].map((v) => v.toLowerCase()));
      const found = readdirSync(dir).find((name) => wanted.has(name.toLowerCase()));
      if (found) return resolve(dir, found);
    } catch { /* PATH 항목 부재/접근불가 */ }
  }
  return "";
};
const inlineSandboxProcessAllowed = ({ command, args = [], options = {} }) => {
  const name = inlineCommandName(command);
  if (SANDBOX_EXEC_ALLOW.has(name)) return true;
  const file = inlineResolvedCommand(command);
  const roots = [process.env.LIVELY_HOME, process.env.TEMP, process.env.TMP, process.env.TMPDIR, tmpdir()].filter(Boolean);
  if (name === "node" && (inlineInside(file, process.execPath) || roots.some((root) => inlineInside(file, root)))) return true;
  if (roots.some((root) => inlineInside(file, root))) return true;
  const cleanArgs = args.map(inlineUnquote);
  if (name === "git" && !cleanArgs.some((a) => a === "--global" || a === "--system")) {
    const at = cleanArgs.indexOf("-C");
    const cloneDest = cleanArgs[0] === "clone" ? cleanArgs.at(-1) : "";
    return roots.some((root) => inlineInside(options.cwd, root)
      || (at >= 0 && inlineInside(cleanArgs[at + 1], root))
      || inlineInside(cloneDest, root));
  }
  if (name === "tar") {
    const at = cleanArgs.indexOf("-C");
    return at >= 0 && roots.some((root) => inlineInside(cleanArgs[at + 1], root));
  }
  return false;
};
// loopback 하한 = 그 기계의 임시 포트 범위 시작(gVisor 16000) · 10000 아래로는 안 내림 · 못 읽으면 32768 — 공용 경계
//  (kit/setup/host-effects.mjs sandboxPortLowerBound · sandboxPortMin)의 사본이다. 근거는 그쪽 머리말(#5029).
//  처음 물을 때 한 번 읽는다(sandbox 판정만 쓴다 — 사람이 부르는 CLI 가 뜰 때마다 /proc 를 읽지 않게).
const inlineSandboxPortLowerBound = (rangeText) => {
  const m = /^\s*(\d+)/.exec(String(rangeText ?? ""));
  const lo = m ? Number(m[1]) : 32768;
  return lo < 32768 ? Math.max(lo, 10000) : 32768;
};
let inlineSandboxPortMinMemo = null;
const inlineSandboxPortMin = () => {
  if (inlineSandboxPortMinMemo === null) {
    let text = "";
    try { text = readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8"); } catch { /* macOS·Windows */ }
    inlineSandboxPortMinMemo = inlineSandboxPortLowerBound(text);
  }
  return inlineSandboxPortMinMemo;
};
const inlineSandboxNetworkAllowed = (input) => {
  try {
    const u = new URL(typeof input === "string" ? input : input?.url);
    const port = Number(u.port);
    return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) && port >= inlineSandboxPortMin() && port <= 65535;
  } catch { return false; }
};
const hostEffectGuard = (kind, operation, detail) => {
  if (HOST_EFFECTS_MODE === "native") return;
  if (HOST_EFFECTS_MODE === "sandbox" && kind === "external-cli" && inlineSandboxProcessAllowed(detail)) return;
  if (HOST_EFFECTS_MODE === "sandbox" && kind === "scheduler" && inlineSandboxProcessAllowed(detail)) return;
  if (HOST_EFFECTS_MODE === "sandbox" && kind === "network" && inlineSandboxNetworkAllowed(detail)) return;
  {
    const e = new Error(`HostEffects denied ${kind}: ${operation}`);
    e.name = "HostEffectDeniedError";
    e.code = "LIVELY_HOST_EFFECT_DENIED";
    throw e;
  }
};
const schedulerCommand = (command) => /^(schtasks|launchctl|systemctl|loginctl)(\.exe)?$/i.test(String(command).replace(/^.*[\\/]/, ""));
const hostEffects = Object.freeze({
  mode: HOST_EFFECTS_MODE,
  execFileSync(command, args = [], options = {}) {
    hostEffectGuard(schedulerCommand(command) ? "scheduler" : "external-cli", command, { command, args, options });
    return nodeExecFileSync(command, args, options);
  },
  spawnSync(command, args = [], options = {}) {
    hostEffectGuard(schedulerCommand(command) ? "scheduler" : "external-cli", command, { command, args, options });
    return nodeSpawnSync(command, args, options);
  },
  spawn(command, args = [], options = {}) {
    hostEffectGuard(schedulerCommand(command) ? "scheduler" : "external-cli", command, { command, args, options });
    return nodeSpawn(command, args, options);
  },
  schedulerSync(command, args = [], options = {}) {
    hostEffectGuard("scheduler", command, command);
    return nodeSpawnSync(command, args, options);
  },
  fetch(input, init) {
    hostEffectGuard("network", typeof input === "string" ? input : (input?.url || String(input)), input);
    return globalThis.fetch(input, init);
  },
});
const spawnSync = (...args) => hostEffects["spawnSync"](...args);
const spawn = (...args) => hostEffects["spawn"](...args);
const fetch = (...args) => hostEffects.fetch(...args);
// 셸 env(LIVELY_TOKEN·PATH)를 새로 읽게 하는 방법은 OS 마다 다르다 — 윈도우에 `source ~/.zshrc` 를 안내하면
//  사용자는 실행조차 못 한다(#1087 실측: 윈도우 설치 화면에 그대로 나갔다).
const RELOAD_SHELL_HINT = WIN ? "새 PowerShell 창을 여세요" : "새 터미널을 열거나  source ~/.zshrc";
// 사용자용 CLI 다 — Node 내부 경고(예: DEP0190 shell 옵션)를 설치 화면에 흘리지 않는다.
//  우리 코드는 shell:true 경로에서 winArg 로 직접 이스케이프하므로 그 경고는 우리에게 버그 신호가 아니다.
//  개발자는 LIVELY_DEBUG=1 로 되살릴 수 있다(경고를 영영 못 보게 만들지 않는다).
if (!process.env.LIVELY_DEBUG) process.noDeprecation = true;
const HOME = process.env.LIVELY_HOME || homedir();
let LIVELY = join(HOME, ".lively");
// claude 설정 디렉터리 — CLAUDE_CONFIG_DIR(프로필 격리 #346) > <HOME>/.claude. ★ LIVELY_HOME(샌드박스 격리)이 켜져 있으면
//  CLAUDE_CONFIG_DIR 는 **그 샌드박스 안에 있을 때만** 존중한다 — 밖(개발자 셸·웹터미널 세션이 상속한 실 프로필)이면 무시.
//  실측(2026-08-19): 테스트가 LIVELY_HOME 만 주고 설치기를 돌려, 상속된 CLAUDE_CONFIG_DIR=<실 프로필> 의 settings.json 에
//  곧 지워질 임시 샌드박스 훅 경로가 써졌다 → 모든 세션 훅이 Cannot find module 로 실패. harness-registry.claudeConfigDir 와
//  **같은 계산**이어야 한다(정본은 거기 — 이 파일은 발행물 배치가 달라 정적 import 를 못 해 인라인). 어긋나면 한쪽은 샌드박스에,
//  한쪽은 실 프로필에 쓴다. 윈도우는 대소문자·구분자 무시(문자열 prefix 판정 — 호출부는 절대경로).
function claudeConfigDir(home, env = process.env) {
  const ccd = String(env.CLAUDE_CONFIG_DIR || "").trim();
  if (!ccd) return join(home, ".claude");
  if (!env.LIVELY_HOME) return ccd;
  const norm = (p) => { const s = String(p || "").replace(/[\\/]+/g, "/").replace(/\/+$/, ""); return process.platform === "win32" ? s.toLowerCase() : s; };
  const c = norm(ccd), r = norm(env.LIVELY_HOME);
  return (c === r || c.startsWith(r + "/")) ? ccd : join(home, ".claude");
}
const CLAUDE_DIR = claudeConfigDir(HOME);
// codex 설정 디렉터리 — CODEX_HOME(여럿이 쓰는 컴퓨터의 구성원별 자리 #6355) > <HOME>/.codex. 규칙은 위 claudeConfigDir 와 같다
//  (정본 harness-registry.codexHomeDir, #6053 — 설치기가 배선을 심는 자리와 «배선됐나» 를 보는 자리가 같아야 한다).
function codexHomeDir(home, env = process.env) {
  const ch = String(env.CODEX_HOME || "").trim();
  if (!ch) return join(home, ".codex");
  if (!env.LIVELY_HOME) return ch;
  const norm = (p) => { const s = String(p || "").replace(/[\\/]+/g, "/").replace(/\/+$/, ""); return process.platform === "win32" ? s.toLowerCase() : s; };
  const c = norm(ch), r = norm(env.LIVELY_HOME);
  return (c === r || c.startsWith(r + "/")) ? ch : join(home, ".codex");
}
const CODEX_CFG = join(codexHomeDir(HOME), "config.toml");
// opencode 는 XDG 규약 — `~/.opencode` 가 아니다. `XDG_CONFIG_HOME || homedir()/.config` + 앱이름이고
//  이 계산은 플랫폼 무관이다(#1519 실측). 설치기·제거기와 같은 계산이어야 진단이 실제 배선을 본다.
const OPENCODE_DIR = join(process.env.LIVELY_HOME ? join(HOME, ".config") : (process.env.XDG_CONFIG_HOME || join(HOME, ".config")), "opencode"); // LIVELY_HOME 격리 우선(설치기와 동일)
const OPENCODE_PLUGIN = join(OPENCODE_DIR, "plugin", "lively.js");
// antigravity(#1689) — `~/.gemini` 고정($HOME 만 봄, env 오버라이드 없음). 배선 신호는 우리 플러그인 디렉터리다
//  (plugin-dir 배선 — 그 안의 hooks.json·mcp_config.json 은 전부 우리 파일이라 '우리 것이 있나' 신호가 강하다).
const AGY_PLUGIN_DIR = join(HOME, ".gemini", "config", "plugins", "lively");
// grok(#1701) — Grok Build(xAI). 홈은 `$GROK_HOME > ~/.grok` 인데, LIVELY_HOME(샌드박스 격리)이 켜져 있으면
//  GROK_HOME 을 **무시**한다 — 개발자 실환경의 GROK_HOME 이 테스트 격리를 뚫으면 실 grok 홈을 오염시킨다
//  (opencode 의 XDG 처리와 같은 원칙 · 레지스트리/설치기와 같은 계산이어야 진단이 실제 배선을 본다).
const GROK_DIR = process.env.LIVELY_HOME ? join(HOME, ".grok") : (process.env.GROK_HOME || join(HOME, ".grok"));
// 배선 신호는 **통째로 우리 소유**인 훅 배선 파일이다(user-install.mjs installGrok 이 심는다).
const GROK_HOOKS_JSON = join(GROK_DIR, "hooks", "lively-grok.json");
// cursor(#4927) — 훅·MCP·자산은 ~/.cursor 고정(env 오버라이드 없음 — 번들 실측). ⚠ hooks.json 은 **사용자와 공유**라 파일
//  존재만으로는 배선 신호가 약하다 — 우리 어댑터(cursor-adapter.mjs)를 가리키는 command 가 있어야 배선이다.
const CURSOR_DIR = join(HOME, ".cursor");
const CURSOR_HOOKS_JSON = join(CURSOR_DIR, "hooks.json");
const CURSOR_MCP_JSON = join(CURSOR_DIR, "mcp.json");
const CURSOR_ADAPTER_RE = /[/\\]\.lively[/\\]hooks[/\\]cursor-adapter\.mjs\b/;   // 설치기·제거기와 같은 판정(cursor-wiring C19)
const cursorWired = () => { try { return CURSOR_ADAPTER_RE.test(readFileSync(CURSOR_HOOKS_JSON, "utf8")); } catch { return false; } };
// Cursor 를 이 홈에서 쓰는가 — ~/.cursor(IDE·CLI 가 첫 실행에 만든다) 또는 ~/.cursor-server(#5041: 윈도우 Cursor 가 WSL 로 이
//  리눅스에 붙을 때 까는 원격 서버 — 그때 Cursor 는 이 홈의 ~/.cursor/mcp.json 을 읽는다(포럼 직원 답변). SSH 원격도 같은 자리에
//  서버를 깔지만 SSH 에서 이 홈 설정을 읽는지는 확인하지 않았다 — 읽지 않아도 배선은 무해하다. ~/.cursor 는 첫 에이전트 대화 전엔
//  없을 수 있다). self-update.mjs harnessState 와 **같은 판정**이어야 한다(두 판정이 갈리면 그게 결함).
const cursorPresent = () => existsSync(CURSOR_DIR) || existsSync(join(HOME, ".cursor-server"));
// 자산 충족 판정 — status 색상·조치 힌트·doctor 체크가 **한 산식**을 공유한다(표면끼리 어긋나면 그게 이 판정의 결함).
//  collision = 같은 이름의 멤버 자산이 이겨서 조직 사본을 안 깐 것(정상). null = 판정 불가 → 보수적으로 결손 취급하고
//  불확실성은 문구로 밝힌다(아는 척 초록불로 덮지 않는다).
const assetsSatisfied = (a) => a.local + (a.collision || 0) >= a.server;

// 자동 업데이터(self-update.mjs)와 **같은 필수 훅 목록**을 쓴다 — 손상 번들 판정 기준이 갈리면 안 된다.
//  self-update.mjs 자신은 목록에 없다(구 게이트웨이로 롤백 시 '손상'으로 오판해 영구 고착되는 걸 막기 위함 — #858).
const REQUIRED_HOOKS = ["session-preload.mjs", "work-flag.mjs", "stop-writeback-gate.mjs", "run-custom.mjs", "sync-harness-assets.mjs"];

// ── 1. 출력 ────────────────────────────────────────────────────────────────
const ESC = "\u001b";
const TTY = process.stderr.isTTY;
const c = (code, s) => (TTY ? `${ESC}[${code}m${s}${ESC}[0m` : s);
const bold = (s) => c(1, s), dim = (s) => c(2, s), red = (s) => c(31, s), green = (s) => c(32, s), yellow = (s) => c(33, s);
// 표시 폭(터미널 컬럼 수) — 한글·CJK 는 **2칸**을 차지한다. 코드포인트 개수로 패딩하면 표가 어긋난다(실측).
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/;
const cols = (s) => [...String(s)].reduce((n, ch) => n + (WIDE.test(ch) ? 2 : 1), 0);
// 사람 대상 출력은 stderr — stdout 은 --json 기계 판독용으로 비워 둔다(파이프 안전).
const say = (s = "") => process.stderr.write(s + "\n");
// ── 앱↔CLI 이벤트 채널(#1541 T1) ────────────────────────────────────────────
// `--json-events` 일 때만 켜진다. 켜지면 사람용 메시지가 stderr 로 **그대로 나가면서** stdout 에 NDJSON
//  notice 이벤트로도 나간다 — 둘 중 하나만 있으면 GUI 나 터미널 중 한쪽이 벙어리가 된다.
//  EV 는 main() 이 플래그를 보고 채운다(그 전에 죽는 경로 — Node 버전 게이트 등 — 은 종전 그대로 stderr 만).
let EV = null;                       // { emit, start, step, notice, result, end } | null
let PROMPTER = null;                 // { ask, tell } | null
const evNotice = (level, s) => { if (EV) EV.notice(level, stripAnsi(s)); };
// (구현은 아래 §1.6 — 같은 파일 안에 있다. 부트스트랩 단계에서도 반드시 동작해야 하므로 형제 모듈로 빼지 않는다.)
// `--json` 결과 출력 — 이벤트 모드에선 raw JSON 을 stdout 에 섞지 않고 `result` 이벤트로 싣는다.
//  안 그러면 여러 줄 pretty JSON 이 NDJSON 스트림 한복판에 끼어 앱의 줄 단위 파서를 깬다(D5).
const jsonOut = (obj) => { if (EV) EV.result(obj); else process.stdout.write(JSON.stringify(obj, null, 2) + "\n"); };
const ok = (s) => { say("  " + green("✓") + " " + s); evNotice("ok", s); };
const info = (s) => { say("  " + dim("·") + " " + s); evNotice("info", s); };
const warn = (s) => { say("  " + yellow("⚠") + " " + s); evNotice("warn", s); };
const fail = (s) => { say("  " + red("✗") + " " + s); evNotice("error", s); };
// die 는 이벤트 모드에서도 **끝을 알리고** 죽는다 — 앱이 '끝났는지'를 종료코드만으로 추측하지 않게(D3).
const die = (s, code = 1) => {
  say("\n" + red("✗ " + s));
  if (EV) { EV.notice("error", stripAnsi(s)); endEvents(false, code); }
  process.exit(code);
};


// ── 1.6 앱↔CLI 이벤트 계약 (#1541 T1) — `--json-events` 의 NDJSON + 프롬프트 채널 ──────────
// **왜 이 파일 안에 있나**: 부트스트랩은 게이트웨이의 `/cli/lively.mjs` **한 파일만** 내려받아 `lively setup` 을
//  실행한다(맨 위 주석의 그 불변식). 그런데 데스크톱 앱이 이 계약을 가장 필요로 하는 순간이 정확히 그 단계다 —
//  형제 모듈로 빼서 dynamic import 하면 **설치 이전 명령이 통째로 깨진다**(실측: ERR_MODULE_NOT_FOUND
//  json-events.mjs → 앱의 설치 마법사가 첫 단계에서 멈춤). 그래서 여기 둔다.
// 테스트는 이 파일에서 직접 import 한다(kit/cli/json-events.test.mjs) — 아래 함수들이 export 인 이유.
//
// stdout = NDJSON 이벤트 · stderr = 사람용 · stdin = 답 한 줄. 자세한 계약은 위키 app-cli-json-events-contract-1541.
// ⚠ **비밀은 이벤트에 싣지 않는다.** 토큰이 stdout 으로 나가면 앱 로그·크래시 리포트로 샌다.

export const EVENT_V = 1;

/**
 * 이벤트 문구에서 ANSI 색·스타일 시퀀스를 제거한다.
 *
 * GUI 는 색 코드를 렌더할 수 없고, 로그에 남으면 읽기만 나빠진다. **ESC 바이트까지 함께** 지우는 게 요점이다 —
 * `\x1b` 를 빼고 `[0m` 만 지우면 보이지 않는 ESC 가 문구에 남아 앱 쪽 표시가 깨진다(그리고 눈으로는 안 보인다).
 * CSI 계열(`ESC [ … 종결문자`)을 통째로 지운다 — 색(m) 말고도 커서 이동 등이 섞여 들어올 수 있다.
 */
export const stripAnsi = (s) => String(s).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");

/**
 * 이벤트 1건 → NDJSON **한 줄**(끝에 개행 1개). 순수 함수.
 *
 * 봉투(v·t·ts)는 payload 가 **덮어쓸 수 없다** — 페이로드가 봉투를 위조하면 앱의 버전 협상·정렬이 무너진다.
 * 직렬화가 실패해도(순환참조 등) **throw 하지 않는다**: 진행 보고가 명령을 죽이면 안 된다. 대신 그 사실을
 * 담은 이벤트를 낸다(조용한 유실보다 낫다 — 앱이 '뭔가 못 실었다'를 알 수 있어야 한다).
 */
export function encodeEvent(t, payload, ts) {
  const env = { v: EVENT_V, t: String(t), ts: Number(ts) };
  try {
    return JSON.stringify({ ...(payload && typeof payload === "object" ? payload : {}), ...env }) + "\n";
  } catch (e) {
    return JSON.stringify({ ...env, t: "notice", level: "warn", message: `이벤트 직렬화 실패(${t}): ${e?.message || e}` }) + "\n";
  }
}

/**
 * stdin 한 줄 → 답 `{id, value}` 또는 `null`(무시). 순수 함수.
 *
 * ⚠ `value` 가 없으면 **null 이다**(빈 답을 '기본값 승인'으로 만들지 않는다). 앱이 실수로 빈 객체를 보내는 것과
 *  사람이 실제로 '아니오'를 고른 것은 완전히 다른 사건이고, 전자를 후자로 오독하면 신원확인이 조용히 통과한다.
 */
export function parseAnswer(line) {
  let m;
  try { m = JSON.parse(String(line)); } catch { return null; }
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  if (m.t !== "answer") return null;
  if (typeof m.id !== "string" || !m.id) return null;
  if (!("value" in m)) return null;
  return { id: m.id, value: m.value };
}

/** 이벤트 발행기 — `write(line)` 와 시계만 주입받는다(테스트가 프로세스 없이 전량 관측). */
export function createEmitter({ write, now = () => Date.now() } = {}) {
  const emit = (t, payload) => { write(encodeEvent(t, payload, now())); };
  return {
    emit,
    start: (cmd, cli) => emit("start", { cmd, cli }),
    /** status: start|done|fail. i/n 은 진행률(1-based / 총계) — 없으면 생략된다. */
    step: (id, label, status, extra) => emit("step", { id, label, status, ...(extra || {}) }),
    notice: (level, message) => emit("notice", { level, message }),
    result: (data) => emit("result", { data }),
    end: (ok, code) => emit("end", { ok: !!ok, code: Number(code) || 0 }),
  };
}

/**
 * 프롬프트 채널 — `prompt` 이벤트를 내고 stdin 의 답을 기다린다.
 *
 * `onLine(cb)` 로 줄 공급원을, `onEnd(cb)` 로 입력 종료를 주입받는다(테스트가 stdin 없이 구동).
 *
 * ⚠ **EOF 는 기본값 승인이 아니라 실패다**(C4). 답 없이 입력이 닫혔다는 건 앱이 죽었거나 계약을 안 지킨 것이고,
 *  그때 `def` 로 진행하면 "이 계정으로 로그인됩니다" 같은 **신원확인이 사람 없이 통과**한다(#R2-F1 이 막으려던 바로 그것).
 *  fail-closed 가 맞다.
 */
export function createPrompter({ emit, onLine, onEnd }) {
  const waiting = new Map();      // id → resolve/reject
  let ended = false;
  onLine((line) => {
    const a = parseAnswer(line);
    if (!a) return;                                   // 잡음·다른 메시지는 조용히 무시(C2·C3)
    const w = waiting.get(a.id);
    if (!w) return;                                   // 내가 안 기다리는 id — 무시
    waiting.delete(a.id);
    w.resolve(a.value);
  });
  if (typeof onEnd === "function") {
    onEnd(() => {
      ended = true;
      for (const [, w] of waiting) w.reject(new Error("앱과의 연결이 끊겼습니다(답을 받지 못했습니다)."));
      waiting.clear();
    });
  }
  /** kind·payload 로 물어보고 답을 기다린다. id 는 호출자가 준다(짝을 앱이 맞출 수 있게). */
  return {
    ask(id, kind, payload) {
      if (ended) return Promise.reject(new Error("앱과의 연결이 끊겼습니다(답을 받지 못했습니다)."));
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        emit("prompt", { id, kind, ...(payload || {}) });
      });
    },
    /** 답을 기다리지 않는 통지용 프롬프트(예: device-code — 사람은 브라우저에서 승인한다). */
    tell(id, kind, payload) { emit("prompt", { id, kind, ...(payload || {}) }); },
    get pending() { return waiting.size; },
  };
}

/** 스트림 → 줄 단위 공급원. 청크 경계에서 답이 잘리지 않게 버퍼링한다(C6). */
export function lineReader(stream) {
  let buf = "";
  const lineCbs = [], endCbs = [];
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      for (const cb of lineCbs) cb(line);
    }
  });
  stream.on("end", () => { if (buf.trim()) for (const cb of lineCbs) cb(buf); buf = ""; for (const cb of endCbs) cb(); });
  stream.on("error", () => { for (const cb of endCbs) cb(); });
  return { onLine: (cb) => lineCbs.push(cb), onEnd: (cb) => endCbs.push(cb) };
}

// ── 1.5 Node 버전 게이트 (#1068) ────────────────────────────────────────────
// 이 CLI 는 의존성 0 으로 **전역 fetch(Node 18+)** 등 최신 런타임 API 를 쓴다(맨 위 설계 원칙).
//  구버전에서 돌면 증상이 `fetch is not defined` 로 `[1/3] 키트 내려받는 중…` 한복판에 터진다 —
//  Node 얘기가 한 글자도 안 나와서 사람이 원인을 못 찾는다(실측: 시스템 node v16.20.2).
//  그래서 **첫 줄에서, 무엇을 하면 되는지와 함께** 죽는다.
//  정상 경로면 부트스트랩이 전용 런타임(~/.lively/runtime)을 깔아 여기 걸릴 일이 없다 — 걸렸다는 건
//  그 런타임이 없어 심(~/.lively/bin/lively)이 시스템 node 로 폴백했다는 뜻이고, 그래서 재설치가 곧 해결이다.
const NODE_MIN_MAJOR = 20;   // package.json engines(">=20") · bootstrap.sh/ps1 의 NODE_MIN_MAJOR 와 같은 계약.
if (Number(process.versions.node.split(".")[0]) < NODE_MIN_MAJOR) {
  let gw = "<게이트웨이>";
  try { gw = readFileSync(join(LIVELY, "gateway-url"), "utf8").trim() || gw; } catch { /* 아직 없으면 자리표시자 */ }
  say("");
  fail(`Node ${process.versions.node} 에서 실행됐습니다 — 라이블리 CLI 는 Node ${NODE_MIN_MAJOR} 이상이 필요합니다.`);
  info("라이블리 전용 런타임이 없어 시스템 node 로 폴백한 상태입니다.");
  info("아래를 다시 실행하면 전용 런타임을 깔고 이어갑니다(시스템 node 는 그대로 둡니다).");
  say("");
  say(WIN ? `      irm ${gw}/cli.ps1 | iex` : `      curl -fsSL ${gw}/cli | sh`);
  say("");
  process.exit(1);
}

// ── 2. 자식 프로세스 ────────────────────────────────────────────────────────
// Windows 의 claude/codex 는 .cmd/.ps1 셰임이라 shell 없이 spawn 하면 ENOENT(work.mjs:259 와 같은 이유).
//  ⚠ 그런데 Node 는 shell:true 일 때 인자를 **자동 quote 하지 않는다** — 공백이 든 인자
//  (`Authorization: Bearer lvk_…`)가 cmd.exe 에서 두 토막 난다. 그래서 여기서 직접 quote 한다.
//  규칙(CommandLineToArgvW): 백슬래시는 `"` 앞에서만 특별하다 → 내부 " 앞 백슬래시 배증 + 이스케이프,
//  그리고 **인용할 때만** 말미 백슬래시 배증(인용 안 하는 `C:\path\` 는 원형이 맞다 — 과잉 인용이 오히려 깨뜨린다).
//  한계: cmd.exe 의 `%VAR%` 확장은 큰따옴표로도 못 막는다. 우리가 넘기는 값(게이트웨이 URL·lvk_ 토큰·
//  관리자가 넣은 서버명/URL)엔 `%VAR%` 패턴이 없으므로 실질 위험은 없다 — 생기면 여기부터 의심할 것.
//  POSIX CI 에선 이 함수가 한 번도 실행되지 않으므로(WIN=false) lively.test.mjs 가 순수함수로 직접 검증한다.
const winArg = (s) => {
  const v = String(s);
  if (v && !/[\s"^&|<>()%!]/.test(v)) return v;
  return '"' + v.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1") + '"';
};
// timeout(ms) 를 주면 spawnSync 가 그 시간 뒤 killSignal(SIGKILL)로 자식을 죽인다 — 외부 CLI(claude 등)가
//  네트워크에 매달려 `lively status` 를 무한정 hang 시키지 않게 하는 하드 백스톱(#1043). 미지정이면 종전대로 무제한.
// Windows 셸 경유 스폰용 인자 조립 — **명령 자체도 인용한다.**
//  ⚠ Node 는 shell:true 일 때 `[cmd, ...args]` 를 공백으로 이어 `cmd.exe /d /s /c "…"` 에 넘길 뿐,
//   **어느 쪽도 quote 하지 않는다.** 종전 코드는 args 에만 winArg 를 걸어서, 명령 경로에 공백이 있으면
//   그 자리에서 두 토막 났다(실측 #1087):
//     ✗ 'C:\Program'은(는) 내부 또는 외부 명령… ← C:\Program Files\nodejs\node.exe
//   이 버그는 **오래 잠복해 있었다** — 종전엔 부트스트랩이 늘 번들 런타임(~/.lively/runtime/… · 공백 없음)을
//   깔아 그걸 썼기 때문이다. Node 버전 판정을 고쳐 **시스템 node 를 제대로 채택**하자마자 드러났다.
//  캡슐화한 이유: 호출부마다 "cmd 도 winArg 해야 한다"를 기억해야 하면 다음 사람이 또 빠뜨린다.
const winSpawnArgs = (cmd, args) => [winArg(cmd), args.map(winArg)];

// dropEnv: 상속 env 에서 **키를 지운다**(빈 문자열로 덮지 않는다). 빈 문자열은 '설정됨' 으로 읽히는 도구가 많아
//  (실측 #1541: electron-builder 가 빈 CSC_LINK 를 인증서 경로로 보고 죽었다) 지우는 것과 결과가 다르다.
//  여기 쓰임: claude 를 **기본 위치**($HOME/.claude.json)로 돌리려면 CLAUDE_CONFIG_DIR 가 없어야 한다.
function run(cmd, args, { allowFail = false, quiet = false, env, dropEnv, timeout, cwd, stdio } = {}) {
  const merged = { ...process.env, ...(env || {}) };
  for (const k of dropEnv || []) delete merged[k];
  const [c, a] = WIN ? winSpawnArgs(cmd, args) : [cmd, args];
  const r = spawnSync(c, a, {
    stdio: stdio || (quiet ? ["ignore", "pipe", "pipe"] : "inherit"),   // stdio = 호출부가 정한 배치(공급사 설치기 — runInstaller)
    env: merged,
    encoding: "utf8",
    shell: WIN,
    ...(cwd ? { cwd } : {}),   // 워크트리별로 git 을 돌려야 하는 호출자용(회수 — #2621). 안 주면 종전대로 프로세스 cwd.
    ...(timeout ? { timeout, killSignal: "SIGKILL" } : {}),
  });
  if (r.error && !allowFail) throw r.error;
  if (r.status !== 0 && !allowFail) {
    throw new Error(`${cmd} 실행 실패 (exit ${r.status})${r.stderr ? ": " + String(r.stderr).trim().split("\n")[0] : ""}`);
  }
  return { code: r.status ?? -1, out: String(r.stdout || ""), err: String(r.stderr || "") };
}
const has = (bin) => {
  if (HOST_EFFECTS_MODE === "sandbox") {
    if (SANDBOX_EXEC_ALLOW.has(inlineCommandName(bin))) return true;
    const found = inlineResolvedCommand(bin);
    const roots = [process.env.LIVELY_HOME, process.env.TEMP, process.env.TMP, process.env.TMPDIR, tmpdir()].filter(Boolean);
    if (inlineCommandName(bin) === "node" && found && inlineInside(found, process.execPath)) return true;
    if (!found || !roots.some((root) => inlineInside(found, root))) return false;
    SANDBOX_EXEC_ALLOW.add(inlineCommandName(bin));
    return true;
  }
  const r = spawnSync(WIN ? "where" : "command", WIN ? [bin] : ["-v", bin], {
    stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", shell: !WIN,
  });
  if (r.status !== 0) return false;
  return true;
};
// claude CLI 호출 — **자식 HOME 을 모듈 HOME(=LIVELY_HOME or os.homedir())으로 명시 주입한다.**
//  ⚠ 이걸 빠뜨리면 샌드박스(LIVELY_HOME)로 돌린 login·install 이 **실사용자 ~/.claude.json** 을 고친다.
//   등록하는 command 값은 LIVELY_HOME 기반인데 기록되는 파일만 실 HOME 이라 둘이 어긋나고, 남는 건
//   **곧 삭제될 임시 경로를 가리키는 lively MCP 항목**이다 → 그 뒤 모든 세션에서 ENOENT 로 lively 툴이
//   통째로 안 뜬다(#1593 실측: `/var/folders/…/lively-ev-test-*/login-home/.lively/bin/lively`).
//   증상이 "MCP 가 안 붙는다"뿐이라 게이트웨이 장애로 오진하기까지 한다.
//  역연산인 uninstall 쪽(adapters/claude/uninstall.mjs · setup/user-uninstall.mjs)은 이미 같은 주입을 한다 —
//   여기까지 해야 add/remove 가 대칭이 되고, 샌드박스가 라이브에 손대는 경로가 닫힌다.
//  ⚠ USERPROFILE 도 같이 세운다 — 윈도우의 os.homedir() 는 HOME 이 아니라 USERPROFILE 을 본다
//   (testlib/os-sandbox.mjs 가 못박은 교훈: HOME 만 대입하면 윈도우에서 조용히 샌다).
//  캡슐화한 이유는 winSpawnArgs 와 같다 — 호출부마다 "HOME 도 넘겨야 한다"를 기억해야 하면 다음 사람이 또 빠뜨린다.
const runClaude = (args, opts = {}) => run("claude", args, { ...opts, env: { HOME, USERPROFILE: HOME, ...(opts.env || {}) } });
// 특정 config dir 을 겨냥해 claude 를 부른다. `configDir === null` = **기본 위치**($HOME/.claude.json) —
//  그때는 상속된 CLAUDE_CONFIG_DIR 를 **지운다**(안 지우면 세션 안에서 돌릴 때 기본 위치엔 영원히 안 박힌다).
const runClaudeIn = (configDir, args, opts = {}) => runClaude(args, {
  ...opts,
  env: configDir ? { CLAUDE_CONFIG_DIR: configDir, ...(opts.env || {}) } : (opts.env || {}),
  dropEnv: configDir ? (opts.dropEnv || []) : ["CLAUDE_CONFIG_DIR", ...(opts.dropEnv || [])],
});
// 윈도우 tar.exe 는 System32 동봉이다 — 훅·자식 프로세스의 빈약한 PATH 에서도 찾도록 절대경로를 먼저 본다(#1510).
const tarBin = () => {
  if (!WIN) return "tar";
  const abs = join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "tar.exe");
  return existsSync(abs) ? abs : "tar";
};

// ── 3. 대화형 입력 — `curl … | sh` 로 stdin 이 파이프여도 사람 입력을 받는다 ──────────────────
//  POSIX 의 /dev/tty 는 프로세스의 **제어 단말**이라 stdin 파이프와 독립이다. 이게 없으면
//  `curl … | sh` 가 부트스트랩한 뒤 토큰을 물어볼 방법이 없다(설치가 2단계로 갈라진다).
function ttyIO() {
  if (!WIN) {
    try {
      // 읽기·쓰기 fd 를 따로 연다 — 한 fd 를 두 스트림이 공유하면 teardown 때 이중 close(재사용된 남의 fd 를 닫는 사고) 위험.
      const rfd = openSync("/dev/tty", "r+");
      const wfd = openSync("/dev/tty", "r+");
      const rs = new ReadStream(rfd), ws = new WriteStream(wfd);
      // ⚠ resume() 로 연 tty 스트림을 fd 만 closeSync 하면 poll 핸들이 남아, 셸이 제어를 되찾을 때
      //  엔터를 한 번 더 눌러야 프롬프트가 뜬다. 반드시 stream.destroy() 로 정리한다(각 스트림이 자기 fd 를 닫음).
      return { in: rs, out: ws, close: () => { try { rs.destroy(); } catch { /* */ } try { ws.destroy(); } catch { /* */ } } };
    } catch { /* 단말 없음(CI·데몬) → 아래 폴백 */ }
  }
  return { in: process.stdin, out: process.stderr, close: () => { /* 소유 아님 — 닫지 않는다 */ } };
}
// ⚠ 이벤트 모드에선 **TTY 가 없어도 대화형이다** — 앱이 곧 단말이다(prompt 이벤트 ↔ stdin 답).
//  이 한 줄이 없으면 GUI 로그인이 "비대화형 환경입니다"로 죽어 T3 이 성립하지 않는다.
const interactive = () => { if (PROMPTER) return true; const t = ttyIO(); const y = !!t.in.isTTY; t.close(); return y; };

// ── 질문 id — **실행마다 달라야 한다** ───────────────────────────────────────
//  데스크톱 앱은 답한 질문의 id 를 기억해 같은 id 를 다시 그리지 않는다(renderer 의 answeredPrompts — 답한 카드가
//  되살아나는 경쟁을 막는 장치). 번호만 붙이면 실행마다 confirm-1 부터라, **앱을 켠 채 두 번째로 도는 실행**의
//  첫 질문이 화면에 뜨지 않고 CLI 는 오지 않을 답을 끝없이 기다린다.
//  실측(2026-11-16): 로그아웃 뒤 다시 로그인 — 브라우저 승인도 토큰 발급도 끝났는데 «…로 로그인됩니다. 계속할까요?»
//   카드가 숨어, 화면은 «브라우저에서 승인을 기다리는 중» 에 멈춰 있었다.
//  그래서 id 에 이 실행만의 꼬리표를 넣는다. 앱은 id 를 그대로 되돌려 주기만 하므로(모양을 읽지 않는다) 계약은 그대로다.
const PROMPT_RUN = crypto.randomBytes(4).toString("hex");
let promptSeq = 0;
/** (순수 — 테스트 seam) 질문 id. 같은 실행 안에선 seq 로, 실행 사이에선 run 으로 갈린다. */
export const promptId = (kind, seq, run = PROMPT_RUN) => `${kind}-${run}-${seq}`;

// 가림 입력(에코 없음) — 토큰이 화면·스크롤백·화면녹화·셸 히스토리 어디에도 안 남는다. 비대화형이면 null.
const CTRL_C = "\u0003", CTRL_D = "\u0004", BACKSPACE = "\u007f";
function askHidden(label) {
  // 이벤트 모드: 가림 입력도 앱이 받는다(비밀은 **이벤트로 나가지 않고 stdin 으로 들어온다** — 방향이 반대라 안전).
  if (PROMPTER) return PROMPTER.ask(promptId("secret", ++promptSeq), "secret", { label: stripAnsi(label) });
  const t = ttyIO();
  if (!t.in.isTTY) { t.close(); return Promise.resolve(null); }
  return new Promise((resolve) => {
    t.out.write(label);
    let buf = "";
    const finish = (val) => {
      try { t.in.setRawMode(false); } catch { /* */ }
      t.in.pause(); t.in.off("data", onData); t.out.write("\n"); t.close(); resolve(val);
    };
    const onData = (chunk) => {
      for (const ch of String(chunk)) {
        if (ch === "\r" || ch === "\n") return finish(buf);
        if (ch === CTRL_C) { finish(null); process.exit(130); return; }
        if (ch === CTRL_D) return finish(buf || null);
        if (ch === BACKSPACE || ch === "\b") { buf = buf.slice(0, -1); continue; }
        if (ch < " ") continue;   // 그 외 제어문자(방향키 등) 무시
        buf += ch;
      }
    };
    t.in.setEncoding("utf8");
    try { t.in.setRawMode(true); } catch { /* */ }
    t.in.resume();
    t.in.on("data", onData);
  });
}

// 예/아니오 — 비대화형이면 기본값을 그대로 쓴다(프롬프트가 자동화를 막지 않게).
function askYesNo(label, def = true) {
  // 이벤트 모드: GUI 가 물어본다. **답이 안 오고 stdin 이 닫히면 실패한다** — 기본값으로 조용히 승인하면
  //  "이 계정으로 로그인됩니다" 확인이 사람 없이 통과한다(#R2-F1 이 막으려던 바로 그것). fail-closed.
  if (PROMPTER) return PROMPTER.ask(promptId("confirm", ++promptSeq), "confirm", { label: stripAnsi(label), default: !!def });
  const t = ttyIO();
  if (!t.in.isTTY) { t.close(); return Promise.resolve(def); }
  return new Promise((resolve) => {
    t.out.write(label + (def ? " [Y/n] " : " [y/N] "));
    t.in.setEncoding("utf8");
    t.in.resume();
    t.in.once("data", (d) => {
      t.in.pause(); t.close();
      const s = String(d).trim().toLowerCase();
      resolve(s === "" ? def : /^y/.test(s));
    });
  });
}

// ── 4. 자격(토큰 · 게이트웨이) ──────────────────────────────────────────────
const readLively = (name) => { try { return readFileSync(join(LIVELY, name), "utf8").trim(); } catch { return ""; } };
// mode 는 **생성과 동시에** 준다 — write 후 chmod 하면 그 사이 umask 기본 권한으로 토큰이 잠깐 노출된다(TOCTOU).
//  기존 파일을 덮어쓸 땐 writeFileSync 의 mode 가 무시되므로 chmod 로 한 번 더 못박는다.
function writeLively(name, val, mode = 0o600) {
  mkdirSync(LIVELY, { recursive: true, mode: 0o700 });
  const p = join(LIVELY, name);
  writeFileSync(p, val, { mode });
  try { chmodSync(p, mode); } catch { /* Windows 는 무의미 */ }
}
// gateway-url 은 항상 **/mcp 없이** 저장한다(user-install.mjs 와 같은 계약).
const normGw = (u) => String(u || "").trim().replace(/\/+$/, "").replace(/\/mcp$/, "").replace(/\/+$/, "");
// 주소도 **파일이 SoT** 다(#2617) — #916 이 아래 token() 에 적용한 판정의 **나머지 절반**이다.
//  env 는 override 가 아니라 '파일의 캐시'다(셸 rc·tmux 서버가 시작 시점 값을 굳혀 물려준다). 그래서
//  env-우선과 파일-우선이 갈리는 경우가 **정확히 버그 케이스 하나**뿐이다:
//   · 새 셸 — 같다(차이 없음)  · **주소를 바꾼 뒤 — env 가 옛것**(파일-우선만이 맞다)  · 파일 없음(CI·프로비저닝) — 어차피 env 로 폴백.
//  실측 2026-09-03: 8/26 에 뜬 tmux 서버가 9/1 의 주소 변경(dev→olddev)을 못 따라가 그 박스의 세션이 전부
//   옛 게이트웨이로 나가 401 을 받았다. **토큰은 멀쩡했는데** doctor 는 '토큰 만료'로 오진해 재로그인을 시켰고
//   (그래도 안 낫는다 — 주소가 틀린 것이다), lively-local MCP 는 repo_* 를 통째로 잃어 워크트리가 서버 대장에
//   안 잡혔다 → workspace_reclaim 이 회수 대상을 못 봤다.
//  ⚠ 파일-우선이면 tmux 서버를 죽이거나 세션을 다시 만들지 않아도 낫는다 — 앱·CLI 어느 쪽으로 로그인하든
//   그 쪽이 파일에 쓰고, 살아 있는 세션의 CLI·MCP 가 그 값을 즉시 읽는다(앱↔CLI 상태가 갈리지 않는다).
const gateway = () => normGw(readLively("gateway-url") || process.env.LIVELY_GATEWAY_URL);
// ⚠ **파일이 정본이고 LIVELY_TOKEN env 는 그 캐시다**(#916 — 순서를 뒤집지 말 것).
//  설치기가 codex 때문에(config.toml 은 토큰 리터럴을 거부하고 bearer_token_env_var 만 받는다) 셸 rc 에
//  `export LIVELY_TOKEN="$(cat ~/.lively/token)"` 를 심는다 → env 는 '셸 시작 시각의 파일 스냅샷'이지
//  의도적 override 가 아니다. env 를 우선하면 `lively login` 직후 **같은 셸**에서 옛 토큰이 살아남아
//  install 이 옛 신원을 .claude.json 에 굽는다(전 단계가 ✓ 로 보이면서 — 실측 재현됨).
//  새 셸에선 env==파일이라 이 순서는 무관하고, 파일이 없을 때만(CI·프로비저닝 컨테이너) env 로 폴백한다.
const token = () => (readLively("token") || process.env.LIVELY_TOKEN || "").trim();
// 이 프로세스가 **뜰 때** 셸이 준 토큰. 신원 판단엔 절대 쓰지 않는다(그건 token() 담당) — 오직
//  "당신 셸의 env 는 이제 스테일이고 우리는 그걸 못 고친다"를 login·logout·doctor 가 알릴 때만 쓴다.
const ENV_TOKEN_AT_START = (process.env.LIVELY_TOKEN || "").trim();

async function api(path, { timeoutMs = 15000, method = "GET", body, fromSession = false, inWorkspace = false } = {}) {
  const gw = gateway(), tok = token();
  if (!gw) throw new Error("게이트웨이 주소를 모릅니다 — `lively login --gateway <url>` 로 지정하세요.");
  if (!tok) throw new Error("로그인이 필요합니다 — `lively login` 을 먼저 실행하세요.");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const headers = { authorization: `Bearer ${tok}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    //  #4551 — 부른 쪽이 청하면(fromSession) 이 명령을 부른 세션을 함께 싣는다(MCP 가 싣는 그 헤더). 세션 안의 AI 가
    //   `lively delegate` 로 넘긴 위탁이 «어느 세션이 시켰나» 를 남겨, 사이드바가 그 워커를 시킨 세션의 프로젝트 아래에 세운다.
    //  ⚠ 모든 요청에 싣지 않는다 — 이 헤더가 있으면 서버가 쓰기 요청마다 «그 세션의 주인인가» 를 묻는다(#4135).
    //   위탁 생성 말고는 그 검사를 새로 켤 이유가 없다.
    const sess = fromSession ? (process.env.LIVELY_SESSION_ID || "").trim() : "";
    if (sess) headers["x-lively-session"] = sess;
    //  #6807 — 한 게이트웨이가 여러 워크스페이스를 맡으면 이 머리말로 어느 워크스페이스인지 가린다. 없으면 첫 워크스페이스로 읽힌다.
    //   개인 자격은 워크스페이스마다 따로라, 그것을 다루는 명령(cmd-credential.mjs)이 청한다.
    const ws = inWorkspace ? (process.env.LVLY_TENANT_SLUG || "").trim() : "";
    if (ws) headers["x-lively-workspace"] = ws;
    // ⚠ undici 는 진짜 원인을 `e.cause` 에 숨긴다 — 그대로 두면 사용자에게 보이는 건 'fetch failed' 뿐이고
    //  DNS·프록시·TLS·방화벽을 구별할 수 없다. #1505 윈도우 실측이 정확히 그 벽이었다: `Claude MCP 연결 ✓`(붙는다)
    //  인데 `게이트웨이 도달 ✗ fetch failed`(CLI 만 못 붙는다) — 원인 코드가 없어 진단이 거기서 멈췄다.
    let res;
    try {
      res = await fetch(gw + path, { method, signal: ctl.signal, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch (e) {
      if (e?.name === "AbortError" || e?.name === "TimeoutError") throw new Error(`게이트웨이 응답 없음 — ${timeoutMs}ms 초과 (${path})`);
      const code = e?.cause?.code || e?.code || "";
      const hint = code === "ENOTFOUND" ? " — 주소·DNS 확인"
        : /^(ETIMEDOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH)$/.test(code) ? " — 네트워크·VPN·사내 프록시 확인(⚠ Node 는 HTTPS_PROXY 를 자동으로 쓰지 않는다 — 브라우저·다른 앱이 되는데 CLI 만 안 되면 대개 이것)"
          : /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|DEPTH_ZERO/.test(code) ? " — TLS 인증서 확인(사내 프록시가 가로채는 환경?)" : "";
      throw new Error(`${e.message}${code ? ` (${code})` : ""}${hint}`);
    }
    // 상태코드를 오류에 **함께 싣는다**(e.status) — 문구만으로는 호출부가 «왜 거절됐는지» 를 가를 수 없다
    //  (예: 노드 등록 409 + 회전 403 = 같은 이름의 노드가 다른 사람 것. cmd-node.mjs 가 이 둘로 판정한다).
    const fail = (msg) => Object.assign(new Error(msg), { status: res.status });
    if (res.status === 401 || res.status === 403) throw fail("접속 열쇠가 유효하지 않습니다(만료·해제됨?) — `lively login` 으로 다시 등록하세요.");
    if (!res.ok) { let m = ""; try { m = (await res.json())?.error || ""; } catch { /* */ } throw fail(`게이트웨이 오류 ${res.status}${m ? " — " + m : ""} (${path})`); }
    return await res.json();
  } finally { clearTimeout(timer); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 서브커맨드 모듈(cmd-*.mjs) 주입 컨텍스트 (#1313 R52) ────────────────────
//  큰 서브커맨드(node·delegate·session)는 파일을 나눠 '한 명령 = 한 파일' 로 만든다. 호출 규약은
//  repo-worktree-core.mjs·project-init-core.mjs 와 같은 레일 — **dynamic import + ctx 주입**.
//  ⚠ **static import 를 쓰지 않는 이유**: 부트스트랩(`curl … | sh`)은 무인증 `/cli/lively.mjs` **한 파일만**
//   내려받아 `lively setup` 을 실행한다(kit/cli/bootstrap.sh). 형제 모듈은 그 뒤 `lively install` 이 번들에서
//   ~/.lively/lib 로 앉힌다 → 설치 이전에 닿는 명령(setup·login·install·status·doctor)은 이 파일에 남아야 하고,
//   설치 이후 표면만 뗄 수 있다. 최상위 static import 는 그 첫 실행을 ERR_MODULE_NOT_FOUND 로 죽인다.
const cliCtx = () => ({
  say, ok, info, warn, fail, die, bold, dim, red, green, yellow,
  run, has, api, sleep, gateway, token, readLively, writeLively, hostEffects,
  // normGw 를 실어 보낸다(#2161) — 형제 모듈이 게이트웨이 주소를 **비교**해야 하는데(노드 토큰은 그
  //  게이트웨이에 매인다), 정규화를 각자 재구현하면 '/mcp'·끝슬래시 차이로 판정이 갈린다. 단일 출처.
  normGw,
});

// ── 위탁(delegate, #869 §11) — 세션이 무거운 1회성 작업을 워커/중앙에 위탁하는 클라이언트 프로세스. ──
//  본체·사연은 cmd-delegate.mjs (여긴 위임만) — lively-mcp-local·repo 와 같은 레일.
async function cmdDelegate(rest) {
  const { delegateCommands } = await import(new URL("./cmd-delegate.mjs", import.meta.url));
  return delegateCommands(cliCtx()).cmdDelegate(rest);
}

// ── 노드(#869) — 이 PC 를 라이블리 노드로 연결(로컬 터미널 원격 관리 + 위탁 워커). ──
//  `lively node` / `--daemon`(상시화) / `node stop`(데몬 해제). 본체·사연은 cmd-node.mjs (여긴 위임만).
async function cmdNode(rest) {
  const { nodeCommands } = await import(new URL("./cmd-node.mjs", import.meta.url));
  return nodeCommands(cliCtx()).cmdNode(rest);
}

// ── 5. 하네스 감지 ──────────────────────────────────────────────────────────
//  PATH 우선, 없으면 **디스크 배선**으로 판정한다. 왜 둘 다 보나 — 갓 부트스트랩한 셸이나 detached 자식은
//  PATH 가 빈약해 `command -v claude` 를 못 믿는다(#858 에서 실측한 함정). 배선이 있으면 설치된 것으로 본다.
function detectHarnesses() {
  const out = new Set();
  if (has("claude")) out.add("claude");
  if (has("codex")) out.add("codex");
  try {
    const s = readFileSync(join(CLAUDE_DIR, "settings.json"), "utf8");
    if (s.includes(".lively/hooks/") || s.includes(".lively\\hooks\\")) out.add("claude");
  } catch { /* */ }
  try { if (readFileSync(CODEX_CFG, "utf8").includes("lively-managed")) out.add("codex"); } catch { /* */ }
  //  CODEX_HOME(구성원별 자리)을 겨냥해 처음 배선할 때 그 자리는 아직 비어 있다 — 이 컴퓨터의 기본 홈에 배선이 있으면 codex 는 «있는» 것이다
  //   (없다고 보면 PATH 가 빈약한 자식에서 codex 를 새로 깔려고 든다, #6053).
  try { if (readFileSync(join(HOME, ".codex", "config.toml"), "utf8").includes("lively-managed")) out.add("codex"); } catch { /* */ }
  // opencode: 배선의 신호는 **어댑터 파일**이다(설정 파일은 opencode 가 빈 것도 만들어서 신호가 약하다).
  if (has("opencode")) out.add("opencode");
  try { if (existsSync(OPENCODE_PLUGIN)) out.add("opencode"); } catch { /* */ }
  // antigravity: 바이너리는 agy 다(#1689 — 하네스 id 로 command -v 하면 영영 미감지). 배선 신호는 플러그인 디렉터리.
  if (has("agy")) out.add("antigravity");
  try { if (existsSync(AGY_PLUGIN_DIR)) out.add("antigravity"); } catch { /* */ }
  // grok: 바이너리 이름이 그대로 grok 이다(#1701). 배선 신호는 우리 소유 훅 파일(lively-grok.json).
  if (has("grok")) out.add("grok");
  try { if (existsSync(GROK_HOOKS_JSON)) out.add("grok"); } catch { /* */ }
  // cursor(#4927): CLI 바이너리는 cursor-agent(`agent` 별칭은 너무 일반적이라 안 본다). ⚠ IDE 만 쓰는 사람은 PATH 에 그게 없다 —
  //  ~/.cursor 나 ~/.cursor-server(cursorPresent)가 있으면 쓰는 하네스로 본다. 배선 신호는 hooks.json 속 우리 어댑터 엔트리.
  if (has("cursor-agent")) out.add("cursor");
  try { if (cursorPresent() || cursorWired()) out.add("cursor"); } catch { /* */ }
  return [...out];
}

// 다운받은 **번들의 레지스트리**로 하네스 목록을 재계산해 보탠다(#1689 실측 UX 갭).
//  왜: update 의 배선 대상 목록은 "지금 실행 중인 CLI" 의 detectHarnesses() 가 계산하는데, 그 CLI 가 새 하네스를
//  모르는 구버전이면(새 하네스 지원이 이번 번들에서 처음 들어온 경우가 정확히 그렇다) 새 키트를 깔면서도 그
//  하네스 배선만 조용히 빠진다 → 멤버가 update 를 **두 번** 돌려야 했다. 번들 레지스트리는 항상 최신이므로
//  그 기준으로 "PATH 에 바이너리가 있는데 목록에 없는 하네스"를 추가한다. 실패는 전부 무해(구 번들엔
//  레지스트리가 없다 — 종전 목록 그대로).
export async function augmentHarnessesFromBundle(root, harnesses) {
  try {
    const reg = await import(pathToFileURL(join(root, ".claude", "hooks", "harness-registry.mjs")).href); // ⚠ pathToFileURL — 윈도우 드라이브문자
    const added = [];
    for (const id of reg.HARNESS_IDS || []) {
      const bin = reg.HARNESS?.[id]?.bin;
      if (typeof bin === "string" && bin && !harnesses.includes(id) && has(bin)) { harnesses.push(id); added.push(id); }
    }
    return added;
  } catch { return []; } // 레지스트리 없음(구 번들)·import 실패 — 종전 목록 유지
}

// ── 6. 번들 — 다운로드 · 검증 ───────────────────────────────────────────────
async function downloadBundle() {
  const gw = gateway(), tok = token();
  const dir = mkdtempSync(join(tmpdir(), "lively-cli-"));
  const tgz = join(dir, "kit.tgz");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 120000);
  let buf;
  try {
    const res = await fetch(gw + "/install", { signal: ctl.signal, headers: { authorization: `Bearer ${tok}` } });
    if (res.status === 401 || res.status === 403) throw new Error("토큰이 유효하지 않습니다 — `lively login` 으로 다시 등록하세요.");
    if (!res.ok) throw new Error(`키트 다운로드 실패 (HTTP ${res.status})`);
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    if (e?.name === "AbortError") throw new Error("키트 다운로드 타임아웃 — 네트워크를 확인하세요.");
    throw e;
  } finally { clearTimeout(timer); }
  // 프록시가 로그인 페이지·에러 HTML 을 200 으로 돌려주는 사고를 여기서 잡는다(tar 가 쓰레기를 풀지 않게).
  if (buf.length < 1024) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`키트가 비정상적으로 작습니다(${buf.length}B) — 게이트웨이 주소를 확인하세요.`);
  }
  writeFileSync(tgz, buf);
  const root = join(dir, "kit");
  mkdirSync(root, { recursive: true });
  // tar 는 PATH 이름으로만 부르지 않는다 — 윈도우의 tar.exe 는 System32 에 있고 그게 PATH 에 없는 컨텍스트가
  //  실제로 관측됐다(#1510, self-update 와 같은 처리). 절대경로가 있으면 그걸, 없으면 종전대로.
  run(tarBin(), ["-xzf", tgz, "-C", root], { quiet: true });
  return { dir, root };
}

// 손상 번들로 ~/.lively/hooks 를 덮으면 그 멤버의 **모든 세션에서 훅이 죽는다** → 여기가 마지막 방어선.
//  self-update.mjs 의 verifyBundle 과 같은 판정(필수 러너 존재 + 비어있지 않음 + node --check 구문검사).
function verifyBundle(root) {
  const installer = join(root, "setup", "user-install.mjs");
  if (!existsSync(installer)) throw new Error("번들 손상 — setup/user-install.mjs 없음");
  const hostEffects = join(root, "setup", "host-effects.mjs");
  if (!existsSync(hostEffects)) throw new Error("번들 손상 — setup/host-effects.mjs 없음");
  const hooksDir = join(root, ".claude", "hooks");
  for (const h of REQUIRED_HOOKS) {
    const p = join(hooksDir, h);
    if (!existsSync(p)) throw new Error(`번들 손상 — 훅 누락: ${h}`);
    if (statSync(p).size < 64) throw new Error(`번들 손상 — 훅이 비었음: ${h}`);
  }
  const files = [installer, hostEffects];
  try { for (const f of readdirSync(hooksDir)) if (f.endsWith(".mjs")) files.push(join(hooksDir, f)); } catch { /* */ }
  const cli = join(root, "cli", "lively.mjs");
  if (existsSync(cli)) files.push(cli);   // CLI 가 자기 후임을 검증한다(자기 발등 찍기 방지)
  for (const f of files) {
    if (spawnSync(process.execPath, ["--check", f], { stdio: "ignore" }).status !== 0) {
      throw new Error(`번들 손상 — 구문 오류: ${f.slice(root.length)}`);
    }
  }
  try { return readFileSync(join(root, ".lively", "kit-version"), "utf8").trim(); } catch { return ""; }
}

// ── 7. MCP 등록 — 이 CLI 의 존재 이유 ───────────────────────────────────────
//  kit/setup/register-clients.sh 와 **동일한 claude 호출**을 Node 로 재현한다(bash·PowerShell 분기 제거 →
//  mac/linux/windows 가 같은 코드). 옛 셸 설치기(setup-mac.sh 등)는 #1068 에서 제거했다 —
//  남은 셸 경로는 박스용 deploy/install-kit.sh 뿐이고 그건 user-install.mjs 를 직접 부른다.
//  Codex 는 MCP 를 config.toml 에 쓰므로(user-install.mjs 가 담당) 여기서 할 일이 없다.
function readMcpServers() {
  try {
    const d = JSON.parse(readFileSync(join(LIVELY, "mcp-servers.json"), "utf8"));
    return Array.isArray(d.servers) ? d.servers : [];
  } catch { return []; }
}

// 비파괴 라운드트립 — 유저가 라이블리 이전부터 쓰던 org-겹침 MCP(linear/notion 등)를 **덮어쓰기 전에** 스냅샷한다.
//  uninstall(deregisterExtraMcp)이 이걸 읽어 원복 → 유저 원본이 살아난다. 안 하면 설치가 덮어쓰고 제거가 지워 영구 소실(#744 갭).
// claude 가 `--scope user` MCP 를 쓰는 파일 — **CLAUDE_CONFIG_DIR 가 있으면 그 밑**, 없으면 $HOME/.claude.json.
//  self-update.mjs 의 claudeUserConfigPath 와 **같은 판정**이어야 한다(둘이 갈리면 백업/복원이 어긋난다).
//  ⚠ 예전엔 $HOME 고정이었다("claude 는 $HOME/.claude.json 에 쓴다"는 주석까지 달고). 사실이 아니다 —
//   프로필 격리(#346)에선 claude 가 CLAUDE_CONFIG_DIR 쪽을 쓴다(deploy/provision-profile.sh:37 이 명시).
//   그래서 backupUserMcp 가 **유저 원본을 못 보고 null 로 굳어**, uninstall 이 "설치 전 없었음"으로 판단해
//   유저의 linear/notion 을 자격증명째 지웠다 — 백업이 막으려던 #744 갭 그 자체.
//  ⚠ #1079 와 같은 이유로 **존재하는 것 전부**를 돌려주는 판(claudeUserConfigPaths)이 따로 있다 — 훅과 클로드 코드가
//   서로 다른 파일을 볼 수 있어(프로필 격리 #346) 하나만 보면 "등록했는데 미등록으로 보이는" 상태가 된다.
//   단수판(claudeUserConfigPath)은 종전과 같이 **첫 후보**를 돌려준다 — 백업 스냅샷은 대상이 하나여야 한다(#744).
function claudeUserConfigPaths() {
  const cands = [];
  if (process.env.CLAUDE_CONFIG_DIR) cands.push(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"));
  cands.push(join(HOME, ".claude.json"));
  const out = [];
  for (const c of cands) { try { if (existsSync(c) && !out.includes(c)) out.push(c); } catch { /* */ } }
  return out;
}
function claudeUserConfigPath() { return claudeUserConfigPaths()[0] ?? null; }

/**
 * MCP 를 등록해야 하는 claude config dir **전부** — 순수(테스트가 이 표를 지킨다).
 * `configDir === null` = claude 기본 위치($HOME/.claude.json).
 *
 * ★ 왜 여러 곳인가(2026-08-14 실기기 실측). 웹터미널 세션은 `CLAUDE_CONFIG_DIR=<프로필>` 을 **항상** 주입하고
 *  (src/terminal/sessions.ts — 멀티프로필 #346·#1014), 그 프로필 dir 은 세션이 만들 때 `mkdir` 로 비어 있는 채
 *  생긴다. 거기에 lively MCP 를 굽는 일은 지금까지 게이트웨이의 `provisionProfile`(= bash
 *  `deploy/provision-profile.sh`, 관리자 라우트 전용) 이 했다 — **Windows 노드에선 원리적으로 못 돈다.**
 *  한편 키트의 install/update 는 사람 셸에서 도니 기본 위치에만 등록한다.
 *  → 노드 웹세션엔 lively MCP 가 **영원히 안 나타났다**(사람이 세션 안에서 손으로 `lively update` 를 쳐야 했다).
 *  그 오케스트레이션을 키트로 내린다. provision-profile.sh 가 하는 일도 결국
 *  `CLAUDE_CONFIG_DIR=<프로필> install-kit.sh` 하나뿐이다 — 새 메커니즘이 아니라 같은 일을 스스로 하는 것이다.
 *
 * ⚠ 호출자가 `CLAUDE_CONFIG_DIR` 로 **대상을 지목했으면 그것만** 한다. 지목을 무시하고 퍼뜨리면
 *  게이트웨이가 멤버 한 명의 프로필을 프로비저닝할 때 남의 프로필까지 건드린다(#1014 격리 위반).
 */
export function claudeMcpTargets(o) {
  const explicit = String((o.env || {}).CLAUDE_CONFIG_DIR || "").trim();
  if (explicit) return [{ configDir: explicit, label: "지정된 프로필" }];
  const out = [{ configDir: null, label: "기본" }];
  let slugs = [];
  try { slugs = o.listDirs(o.profilesRoot) || []; } catch { slugs = []; }
  for (const slug of [...slugs].sort()) {
    const dir = o.join(o.profilesRoot, slug, "claude");
    if (o.exists(dir)) out.push({ configDir: dir, label: `프로필 ${slug}` });
  }
  return out;
}

/** 이 PC 의 프로필 dir 목록을 실제로 훑어 대상을 낸다(위 순수함수에 파일시스템을 물린다). */
function mcpTargets() {
  return claudeMcpTargets({
    env: process.env,
    profilesRoot: join(LIVELY, "profiles"),
    join,
    exists: existsSync,
    listDirs: (root) => readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name),
  });
}

/** 한 대상(config dir)의 `.claude.json` 에서 항목 하나를 읽는다. null = 없음. configDir null = 기본 위치. */
function claudeMcpEntryIn(configDir, name) {
  const p = configDir ? join(configDir, ".claude.json") : join(HOME, ".claude.json");
  try { return JSON.parse(readFileSync(p, "utf8"))?.mcpServers?.[name] ?? null; } catch { return null; }
}

/**
 * 대상별 등록 커버리지 — 순수. `lively status` 가 "어딘가 있음" 을 초록불로 쓰지 않게 하는 근거.
 *
 * ★ 종전엔 후보 파일 중 **하나라도** 있으면 true 였다(claudeUserMcpRegistered). 그래서 기본 위치엔 있고
 *  프로필엔 없는 상태 — 즉 **웹터미널 세션에선 안 보이는 상태** — 가 ✓ 로 표시됐다(실기기에서 그렇게 오진했다).
 *  "등록됨 ≠ 지금 붙음" 과 같은 계열이다(#1431).
 */
export function mcpCoverage(name, targets, readEntry) {
  const have = [], missing = [];
  for (const t of targets) (readEntry(t.configDir, name) ? have : missing).push(t.label);
  return { any: have.length > 0, all: missing.length === 0, have, missing };
}

/** 폐기된 **우리** 등록 이름 — 남으면 세션마다 '연결 실패' 로 뜬다(#1079 에서 http 직결 → stdio 프록시로 이름이 바뀌었다). */
const LEGACY_MCP_NAMES = ["lively-store"];
/**
 * 이 항목이 **우리가 남긴 잔재**인가 — 순수. 같은 이름을 사람이 직접 만들었을 수 있으니 이름만으로 지우지 않는다.
 * 판정: 우리 게이트웨이 호스트의 `/mcp` 를 가리킬 때만. (스킴·포트는 안 본다 — 옛 등록이 틀렸을 수 있다.
 *  실측: `http://dev.lvly.io:8080/mcp` — 공개 호스트에 http+8080 이라 애초에 닿지도 않는다.)
 */
export function isLegacyLivelyMcp(name, entry, gatewayUrl) {
  if (!LEGACY_MCP_NAMES.includes(name) || !entry || !gatewayUrl) return false;
  try {
    const u = new URL(String(entry.url || ""));
    return /^\/mcp\/?$/.test(u.pathname) && u.hostname === new URL(gatewayUrl).hostname;
  } catch { return false; }
}
// #1431 — **등록 여부만** 필요할 때(값이 아니라 유무). 존재하는 유저 설정 파일 전부를 본다.
function claudeUserMcpRegistered(name) {
  for (const p of claudeUserConfigPaths()) {
    try { if (JSON.parse(readFileSync(p, "utf8"))?.mcpServers?.[name]) return true; }
    catch { /* 파손·못읽음 → 다음 후보 */ }
  }
  return false;
}
function claudeUserMcp(name) {
  const p = claudeUserConfigPath();
  if (!p) return null;   // 파일 자체가 없다 = 설치 전 유저 항목도 없었다
  try { return JSON.parse(readFileSync(p, "utf8"))?.mcpServers?.[name] ?? null; }
  catch { return null; }
}
//  **최초 1회만** 스냅샷 — 이미 백업에 키가 있으면 스킵. 재설치/업데이트가 (이미 라이블리가 덮어쓴) 자기 항목을
//  '유저 것'으로 오인해 백업을 오염시키지 않도록. 값: 유저 항목(객체) 또는 null(설치 전 없었음 → 제거 시 그대로 유지).
function backupUserMcp(name) {
  const p = join(LIVELY, "mcp-user-backup.json");
  let bak = {};
  try { bak = JSON.parse(readFileSync(p, "utf8")) || {}; } catch { bak = {}; }
  if (Object.prototype.hasOwnProperty.call(bak, name)) return;
  bak[name] = claudeUserMcp(name);
  try { writeFileSync(p, JSON.stringify(bak, null, 2) + "\n", { mode: 0o600 }); } catch { /* best-effort — 백업 실패해도 등록은 진행 */ }
}

// lively 본체 등록 — **로컬 stdio 프록시**(`lively mcp`)로 등록한다(#1079).
//  remove 후 add(재실행 안전). remove 실패는 정상(미등록 상태). 호출 전에 has("claude") 를 확인할 것.
//  ⚠ 위치는 claude 가 정한다(--scope user → CLAUDE_CONFIG_DIR 존중, deploy/provision-profile.sh:37) —
//   .claude.json 을 우리가 직접 읽어 판단하지 않는다(프로필 격리 #346 에서 엉뚱한 파일을 보게 된다).
//
//  ⚠ **왜 http 직결이 아닌가(#1079).** 직결이면 세션이 뜨는 순간 게이트웨이에 못 닿을 때(사내 게이트웨이 +
//   VPN 미접속) 하네스가 그 서버를 failed 로 마킹하고 **그 세션 내내 복구하지 않는다** — 도중에 VPN 을 붙여도
//   사람이 `/mcp reconnect lively` 를 직접 쳐야 했다. stdio 프록시는 로컬 프로세스라 항상 connected 이고,
//   상류가 살아나면 tools/list_changed 로 목록을 되살린다(lib/lively-mcp-gateway.mjs).
//
//  종전 http 등록이 헤더로 싣던 것은 이제 **프록시가 상류 호출에 붙인다**(같은 의미·같은 이름):
//   Authorization ← ~/.lively/token (설정 파일에서 평문 토큰이 사라진다) · x-lively-session ← LIVELY_SESSION_ID(#852)
//   · x-lively-mode ← LIVELY_MODE(#1007+) · x-lively-harness ← 명시 stamp(프록시를 거치면 UA 가 우리 것이 되므로 필수).
//   env 는 하네스가 spawn 할 때 그대로 상속되므로 종전과 같은 값이 실린다.
//
//  코드 자동 업뎃(#858)에 무임승차: command(심 절대경로)만 등록하고 서버 코드는 lib/lively-mcp-gateway.mjs 로
//   매 세션 최신 → 코드가 바뀌어도 재등록 불필요.
/**
 * (순수) `claude mcp add … <name>` 뒤에 붙일 command+args. Windows 는 심(lively.cmd) 대신 node.exe 로 lively.mjs 를 바로 띄운다 —
 *  보안 솔루션이 배치 실행을 막는 PC 에서 심이 «액세스가 거부되었습니다» 로 못 뜨고 그 심을 가리키는 MCP 도 함께 죽는다(2026-11-05).
 *  ⚠ kit/hooks/stdio-launch.mjs livelyStdioEntry 와 같은 규칙이다(self-update 가 그쪽으로 기존 등록을 교정한다).
 *   여기서 그 파일을 import 하지 않는 이유: 부트스트랩이 CLI 만 새로 받으면 옛 훅 폴더와 짝이 안 맞아 CLI 가 통째로 못 뜬다.
 */
export function livelyStdioLaunch({ win, shim, nodeExe, cliPath, sub }) {
  const n = String(nodeExe || "");
  if (win && isAbsWinNodeExe(n)) return [n, cliPath, sub];
  return [shim, sub];
}
const isAbsWinNodeExe = (n) => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(n) && /[\\/]node\.exe$/i.test(n);

/**
 * (순수) 작업 폴더 등록 명령 한 줄 — 위 livelyStdioLaunch 와 같은 기준으로, 윈도우에서 node 절대경로를 알면 심 대신 node 로 lively.mjs 를
 *  바로 부른다. 같은 PC 에서 `lively`(=lively.cmd)는 «액세스가 거부되었습니다» 로 막혀도 키트 전용 node.exe 는 뜬다(2026-11-05, 배치 실행 차단 PC).
 *  dir 은 작은따옴표로 감싸 붙이고, 작은따옴표·제어문자가 든 이름이면 빼고 낸다(그 폴더에서 실행하는 꼴).
 *  ⚠ kit/hooks/record-scope.mjs workRootAddCommand 와 같은 규칙이다 — import 하지 않는 이유는 livelyStdioLaunch 와 같다.
 *   두 곳이 같은 값을 내는지 install-scope-notice.test.mjs 가 한 표로 잰다.
 */
export function workRootAddCommand({ win, nodeExe, cliPath, dir = "" }) {
  const n = String(nodeExe || ""), d = String(dir || "");
  const arg = d && !/['\u0000-\u001f\u007f]/.test(d) ? ` '${d}'` : "";
  if (win && isAbsWinNodeExe(n)) return `& "${n.replace(/\\/g, "/")}" "${String(cliPath).replace(/\\/g, "/")}" work-root add${arg}`;
  return `lively work-root add${arg}`;
}
/** (순수) 사람에게 보이는 «작업 폴더 등록» 안내. node 직결형이면 긴 셸 명령보다 AI 세션 안의 /lively-connect 를 먼저 말한다. */
export function workRootAddHint(opts) {
  const cmd = workRootAddCommand(opts);
  return cmd.startsWith("& ") ? `/lively-mode on(AI 세션 안, 코덱스는 $lively-mode on) 또는 PowerShell 의 ${cmd}` : cmd;
}
const addHint = () => workRootAddHint({ win: WIN, nodeExe: process.execPath, cliPath: join(LIVELY, "lib", "lively.mjs") });

/**
 * (순수) 우리 훅·MCP 가 실행 파일로 가리키는 **절대경로** 중 지금 없는 것(중복 없이) — doctor 가 쓴다.
 *  설치 때 node 경로를 굽는다(Windows 는 설치를 돌린 node.exe — 버전이 경로에 든 런타임·volta·fnm 일 수 있다). 그 파일이 지워지면
 *  그걸로 뜨는 훅·MCP 가 전부 죽는데 «배선»·«등록» 칸은 설정에 우리 항목이 있으니 ✓ 다. 훅이 죽으면 자가 업데이트(session-preload 훅이
 *  띄운다)도 못 떠 스스로 못 돌아온다 — 다시 굽는 길은 `lively update`(지금 node 로 설치기를 돌리고 MCP 를 다시 등록한다)뿐이다.
 *  hookCommands = 훅 명령줄(첫 토큰이 실행 파일 — 큰따옴표로 감쌌으면 그 안) · mcpCommands = MCP 항목의 command.
 *  맨몸 `node` 처럼 PATH 로 찾는 이름은 판정하지 않는다(모르는 것을 고장으로 단정하지 않는다).
 */
export function missingLaunchTargets({ hookCommands = [], mcpCommands = [], exists }) {
  const head = (cmd) => { const s = String(cmd || "").trim(); return (s.startsWith('"') ? /^"([^"]*)"/.exec(s) : /^(\S+)/.exec(s))?.[1] || ""; };
  const out = [];
  for (const p of [...hookCommands.map(head), ...mcpCommands.map((c) => String(c || ""))]) {
    if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p) && !out.includes(p) && !exists(p)) out.push(p);
  }
  return out;
}

// 한 config dir 에 전부 등록한다. 대상 열거는 claudeMcpTargets, 여기선 '그 한 곳에 무엇을 넣나' 만.
function registerClaudeMcpIn(target, gw) {
  const cd = target.configDir;
  const at = cd ? ` [${target.label}]` : "";
  const shim = join(LIVELY, "bin", WIN ? "lively.cmd" : "lively");
  let registered = 0, failed = 0;
  const launch = (sub) => livelyStdioLaunch({ win: WIN, shim, nodeExe: process.execPath, cliPath: join(LIVELY, "lib", "lively.mjs"), sub });

  // lively 본체 — **로컬 stdio 프록시**(`lively mcp`)로 등록한다(#1079).
  runClaudeIn(cd, ["mcp", "remove", "lively"], { allowFail: true, quiet: true });
  try {
    runClaudeIn(cd, ["mcp", "add", "--transport", "stdio", "--scope", "user", "lively", ...launch("mcp")], { quiet: true });
    ok(`MCP 등록: lively${at} (stdio 프록시 → ${gw}/mcp)`);
    registered++;
  } catch (e) { fail(`MCP 등록 실패(lively${at}): ${e.message}`); failed++; }

  // lively-local — 로컬 조작 stdio MCP(#899). 같은 CLI 가 서버(`lively mcp-local`).
  //  코드 자동 업뎃(#858)에 무임승차: command(심 절대경로)만 등록하고 서버 코드는 lib/lively-mcp-local.mjs 로
  //  매 세션 최신 → 코드가 바뀌어도 재등록 불필요(툴 목록 자체를 바꿀 때만 여기 add 가 다시 태운다).
  runClaudeIn(cd, ["mcp", "remove", "lively-local"], { allowFail: true, quiet: true });
  try {
    runClaudeIn(cd, ["mcp", "add", "--transport", "stdio", "--scope", "user", "lively-local", ...launch("mcp-local")], { quiet: true });
    ok(`MCP 등록: lively-local${at} (stdio · 로컬조작)`);
    registered++;
  } catch (e) { fail(`MCP 등록 실패(lively-local${at}): ${e.message}`); failed++; }

  // 폐기된 우리 등록 정리 — 남겨두면 세션마다 '연결 실패' 로 뜬다. **우리 것으로 확인될 때만** 지운다
  //  (같은 이름을 사람이 직접 만들었을 수 있다 — isLegacyLivelyMcp 가 게이트웨이 호스트·/mcp 경로로 판정).
  for (const name of LEGACY_MCP_NAMES) {
    const entry = claudeMcpEntryIn(cd, name);
    if (!isLegacyLivelyMcp(name, entry, gw)) continue;
    runClaudeIn(cd, ["mcp", "remove", name], { allowFail: true, quiet: true });
    info(`폐기된 등록 제거: ${name}${at} (지금은 lively stdio 프록시가 대신한다)`);
  }

  // 조직 추가 MCP 서버 — auth_env 는 환경변수 '이름' 간접참조(토큰 리터럴을 파일에 두지 않는다).
  for (const s of readMcpServers()) {
    if (!s || s.enabled === false || !s.name || s.name === "lively") continue;
    backupUserMcp(s.name); // 덮어쓰기 전 유저 원본 스냅샷(최초 1회) — uninstall 원복용(비파괴 라운드트립)
    runClaudeIn(cd, ["mcp", "remove", s.name], { allowFail: true, quiet: true });
    try {
      if (s.transport === "stdio" && s.command) {
        // claude stdio 는 command+args 를 분리 인자로 받는다(공백 토큰 분리 — register-clients.sh 와 동일 한계).
        const parts = String(s.command).trim().split(/\s+/).filter(Boolean);
        runClaudeIn(cd, ["mcp", "add", "--transport", "stdio", "--scope", "user", s.name, ...parts], { quiet: true });
      } else if (s.url) {
        const secret = s.auth_env ? (process.env[s.auth_env] || "") : "";
        const a = ["mcp", "add", "--transport", "http", "--scope", "user", s.name, s.url];
        if (secret) a.push("--header", `Authorization: Bearer ${secret}`);
        runClaudeIn(cd, a, { quiet: true });
        if (s.auth_env && !secret) warn(`${s.name}: 환경변수 ${s.auth_env} 가 비어 무인증 등록됨`);
      } else continue;
      ok(`MCP 등록: ${s.name}${at}`);
      registered++;
    } catch (e) { fail(`MCP 등록 실패(${s.name}${at}): ${e.message}`); failed++; }
  }
  return { registered, failed };
}

function registerClaudeMcp() {
  const gw = gateway();
  if (!has("claude")) { info("claude 미설치 — MCP 등록 건너뜀"); return { registered: 0, failed: 0 }; }
  let registered = 0, failed = 0;
  const targets = mcpTargets();
  // 프로필이 있으면 그것까지 전부 — 웹터미널 세션은 프로필 dir 을 읽으므로 기본 위치만 등록하면 세션엔 안 보인다.
  if (targets.length > 1) info(`MCP 등록 대상 ${targets.length}곳: ${targets.map((t) => t.label).join(" · ")}`);
  for (const t of targets) {
    const r = registerClaudeMcpIn(t, gw);
    registered += r.registered; failed += r.failed;
  }
  return { registered, failed };
}

// ── claude 설치기가 쓰는 ~/.local/bin 을 셸 rc 에 영속화 (#2172) ────────────
//  센티넬 리터럴은 **user-uninstall.mjs 와 공유하는 약속**이다 — 거기서 "local-bin 블록은 claude 소유라
//  의도적으로 보존한다" 고 적고 있다(라이블리를 지워도 claude 는 사용자 것이라 계속 필요하므로).
//  bootstrap.sh 의 `PATH: cli` 블록과 **같은 규약**: 비파괴·멱등·pristine 백업 1회·이미 있으면 건너뜀.
//  Windows 는 대상이 아니다 — 거기선 애초에 우리가 claude 를 깔지 않는다(설치 안내만 한다).
export const LOCAL_BIN_BEGIN = "# >>> lively-managed (PATH: local-bin) >>>";
export const LOCAL_BIN_END = "# <<< lively-managed (PATH: local-bin) <<<";
// #2255 — 하네스마다 bin 자리가 다르다(~/.local/bin · ~/.grok/bin · ~/.opencode/bin …). 그래서 태그를 뗐다.
//  ⚠ 기본 태그는 `local-bin` 그대로다 — user-uninstall.mjs 가 그 **리터럴**을 알고 보존하기 때문이다.
//   다른 태그의 블록도 자동으로 보존된다(제거기는 `PATH: node`·`PATH: cli` 만 걷어낸다) — 의도한 대칭이다:
//   하네스는 라이블리를 지워도 남아야 하는 **사용자 소유물**이다.
export const pathBlockBegin = (tag = "local-bin") => `# >>> lively-managed (PATH: ${tag}) >>>`;
export const pathBlockEnd = (tag = "local-bin") => `# <<< lively-managed (PATH: ${tag}) <<<`;

/**
 * (순수) rc 에 이어붙일 블록. 이미 있으면 **null** — 호출부가 그걸 '건드리지 않는다'로 읽는다.
 *  블록 안의 `case` 문은 rc 를 두 번 source 해도 PATH 가 안 자라게 한다(bootstrap.sh 의 cli 블록과 같은 모양).
 *  dir 은 **rc 에 그대로 적히는 문자열**이라 절대경로 대신 `$HOME/…` 형태를 받는다(홈이 옮겨져도 살아 있게).
 */
export function localBinRcBlock(currentRc, { dir = "$HOME/.local/bin", tag = "local-bin" } = {}) {
  const cur = String(currentRc || "");
  const BEGIN = pathBlockBegin(tag), END = pathBlockEnd(tag);
  if (cur.includes(BEGIN)) return null;                         // 멱등
  const lines = [
    BEGIN,
    "# Claude Code 등 사용자 도구가 깔리는 자리를 PATH 에 추가(라이블리를 지워도 이 블록은 남습니다).",
    `if [ -d "${dir}" ]; then case ":$PATH:" in *":${dir}:"*) ;; *) export PATH="${dir}:$PATH" ;; esac; fi`,
    END,
    "",
  ];
  const lead = cur ? (cur.endsWith("\n") ? "\n" : "\n\n") : "";
  return lead + lines.join("\n");
}

// 절대 bin 경로 → rc 에 적을 `$HOME/…` 형태 + 그 블록의 태그. 홈 밖 경로는 절대경로 그대로 둔다.
export function rcPathSpec(binDir, HOME_ = "") {
  const abs = String(binDir || "");
  const home = String(HOME_ || "");
  const rel = home && abs.startsWith(home + "/") ? abs.slice(home.length + 1) : "";
  return {
    dir: rel ? `$HOME/${rel}` : abs,
    // 태그는 자리마다 하나 — `.local/bin` 만 종전 리터럴(`local-bin`)을 지킨다(제거기와의 약속).
    tag: rel === ".local/bin" ? "local-bin" : (rel || abs).replace(/^[.\/]+/, "").replace(/[^A-Za-z0-9]+/g, "-").toLowerCase(),
  };
}

// 우리가 깔아 준 하네스의 bin 자리를 셸 rc 에 영속화한다. **설치기가 스스로 안 심는 경우에만** 부른다
//  (표의 install.<os>.wiresPath 가 그 판정 — 남이 이미 한 일을 또 하면 rc 에 중복 블록이 쌓인다).
function wireLocalBinPath(binDir = join(HOME, ".local", "bin")) {
  if (WIN) return;                                              // 윈도우는 rc 가 아니라 User PATH 다(설치기들이 직접 잡는다)
  const { dir, tag } = rcPathSpec(binDir, HOME);
  const rcs = [".zshrc", ".bashrc", ".bash_profile", ".profile"]
    .map((f) => join(HOME, f)).filter((f) => existsSync(f));
  if (!rcs.length) { const z = join(HOME, ".zshrc"); try { writeFileSync(z, ""); rcs.push(z); } catch { return; } }
  for (const rc of rcs) {
    let cur = "";
    try { cur = readFileSync(rc, "utf8"); } catch { continue; }
    const block = localBinRcBlock(cur, { dir, tag });
    if (block === null) continue;
    try {
      const bak = join(HOME, ".lively", "backups", `${rc.split(sep).pop()}.path-${tag}.bak`);
      mkdirSync(join(HOME, ".lively", "backups"), { recursive: true });
      if (!existsSync(bak)) writeFileSync(bak, cur);             // pristine 스냅샷 1회만 — 덮으면 복구가 죽는다
      writeFileSync(rc, cur + block);                            // append-only(비파괴)
      info(`${rc.replace(HOME, "~")} 에 PATH 블록 추가 — 새 터미널에서도 잡힙니다.`);
    } catch { /* rc 를 못 쓰면 이 프로세스 PATH 만으로 진행(종전과 동일) */ }
  }
}

// ── 7.5 하네스 자동 설치 (#2255) ────────────────────────────────────────────
// 종전엔 하네스가 없으면 **claude 하나만**, **POSIX 에서만** 깔아 줬다. 윈도우 사람은 링크만 받아
//  브라우저에 나갔다 돌아와 `lively install` 을 **한 번 더** 쳐야 했고("Windows 엔 sh 가 없다"가 근거였는데
//  정작 필요한 건 sh 가 아니라 PowerShell 이었다 — 5종 중 4종이 공식 .ps1 설치기를 갖고 있다),
//  codex·opencode·antigravity·grok 을 쓰려는 사람에겐 자동 설치 경로가 아예 없었다.
//
// 설치 계약은 **표**(kit/hooks/harness-registry.mjs 의 `install` 축)가 답한다. 여기 박지 않는 이유 둘:
//  ① 새 하네스는 표에 한 줄이면 끝이어야 한다(이 파일의 존재 이유와 같은 규율).
//  ② **번들의** 표를 읽으므로 구버전 CLI 로도 새 하네스를 깔 수 있다 — augmentHarnessesFromBundle 이
//    #1689 에서 배운 것과 같은 교훈이다(그때는 "update 를 두 번 돌려야 했다"로 나타났다).

// 표 로드 — 번들 우선(항상 최신), 없으면 **설치된 형제 사본**. 사본을 새로 만들지 않는다(드리프트 0).
//  두 자리의 상대경로가 같은 건 우연이 아니다: 설치 레이아웃 `~/.lively/lib/lively.mjs` ↔ `~/.lively/hooks/…`
//  와 소스 `kit/cli/` ↔ `kit/hooks/` 가 둘 다 `../hooks/harness-registry.mjs` 로 닿는다.
async function loadHarnessRegistry(bundleRoot) {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const cands = [
    bundleRoot ? join(bundleRoot, ".claude", "hooks", "harness-registry.mjs") : "",
    join(here, "..", "hooks", "harness-registry.mjs"),
  ].filter(Boolean);
  for (const f of cands) {
    try {
      const m = await import(pathToFileURL(f).href);          // ⚠ pathToFileURL — 윈도우 드라이브문자
      if (typeof m?.installPlanFor === "function") return m;  // 구 번들엔 이 축이 없다 → 다음 후보
    } catch { /* 다음 후보 */ }
  }
  return null;
}

// ── 카드형 출력 — 남의 기계에 소프트웨어를 까는 화면이라 «무엇을·어디서·되돌리기»를 한 눈에 둔다.
//  오른쪽 테두리는 두지 않는다: ANSI + CJK 폭 계산이 한 칸이라도 틀리면 표가 어긋나 오히려 지저분해진다.
const padTo = (s, n) => String(s) + " ".repeat(Math.max(0, n - cols(s)));
const cardRow = (k, v) => say("  " + dim("│  ") + dim(padTo(k, 11)) + v);
const tilde = (p) => String(p || "").replace(HOME, "~");

// 공급사 설치기의 출력을 우리 출력과 섞이지 않게 감싼다(스트리밍이라 접두어를 못 붙인다 → 구분선으로).
const vendorRule = (label) => say(dim("  " + "─".repeat(3) + " " + label + " " + "─".repeat(Math.max(3, 52 - cols(label)))));

// 설치기를 실제로 돌린다. POSIX 는 sh, 윈도우는 PowerShell **자식 프로세스**.
//  ⚠ `irm … | iex` 를 자식으로 돌리는 건 [[delivery-install-invariants]] ⑥ 의 "exit 금지" 와 충돌하지 않는다 —
//   그 규칙은 우리 부트스트랩이 **사용자 세션 안에서** 평가될 때의 이야기고(거기선 exit 이 사람 창을 닫는다),
//   여기선 우리가 띄운 별도 프로세스라 공급사 스크립트의 exit 이 우리를 넘어오지 않는다. 되돌리지 말 것.
function runInstaller(plan) {
  const env = plan.env || undefined;
  //  이벤트 모드(앱)에선 stdout 이 NDJSON 채널이고 stdin 이 답 채널이다 — 공급사 설치기의 출력은 stderr 로 돌리고,
  //   stdin 은 주지 않는다(설치기가 앱에게 갈 답 줄을 먹거나 거기서 입력을 기다리면 설치가 멈춘다). 터미널에선 종전대로 inherit.
  const stdio = EV ? ["ignore", 2, 2] : undefined;
  if (plan.shell === "powershell") {
    // pwsh(7+) 가 있으면 그걸, 없으면 Windows 기본 powershell.exe. -NoProfile 은 남의 프로필을 안 태우기 위해서다.
    const exe = has("pwsh") ? "pwsh" : "powershell";
    return run(exe, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", plan.cmd], { allowFail: true, env, stdio });
  }
  return run("sh", ["-c", plan.cmd], { allowFail: true, env, stdio });
}

// 설치 직후 **부작용으로** 판정한다 — 종료코드가 아니라 "그 이름으로 실제 버전이 나오나".
//  (공급사 설치기가 0 으로 끝나고도 PATH 밖에 놓는 경우가 실제로 있다 — 그때 '성공' 이라고 말하면 안 된다.)
function probeHarness(bin) {
  if (!has(bin)) return null;
  try {
    const r = run(bin, ["--version"], { quiet: true, allowFail: true, timeout: 20000 });
    return String(r.out || r.err || "").trim().split("\n")[0] || "(버전 불명)";
  } catch { return "(버전 불명)"; }
}

/**
 * (순수) 무엇을 깔지 고른다 — **이 한 줄이 구멍 ②의 자리다.**
 *  종전 조건은 `if (!harnesses.length)` 였다: 「하나도 없을 때만」 묻는다. 그래서 codex 만 깔린 사람이
 *  claude 를 쓰겠다고 해도 아무도 안 물었고, 그 사람은 스스로 찾아 깔아야 했다.
 *  규칙: 고른 게 있으면 **그것**을(다른 하네스가 있어도) · 안 골랐으면 **아무것도 깔지 않는다**.
 *  ★ #6220(상민 2026-12-14 «디폴트로 하네스 그냥 깔지말고, 가져오기에서 클로드 누르면 그때 클로드코드 깔게») — 종전엔 안 골랐고
 *   하나도 없으면 claude 를 깔았다. 그래서 터미널 한 줄 설치(`lively setup`)가 Node · 명령어와 함께 Claude Code 까지 깔았다.
 *   이제 AI 도구는 사람이 고른 것만 깐다 — 데스크톱 앱 가져오기의 [연결] · 설정의 «AI 도구 연결» · `--harness`.
 *  반환 "" = 물을 것 없음.
 */
export function installTarget(want, harnesses = []) {
  const t = String(want || "").trim().toLowerCase();
  return !t || harnesses.includes(t) ? "" : t;
}

// ── 여러 하네스를 한 번에(#5650) — 데스크톱 앱이 `lively install --harness claude,codex,cursor --only --yes --json-events` 로 부른다.
//  이 CLI 가 아는 id. 번들 표(harness-registry.mjs HARNESS_IDS)를 읽으면 그쪽이 이긴다(새 하네스는 번들이 먼저 안다) — 이건 표를 못 읽을 때의 폴백.
const KNOWN_HARNESS_IDS = ["claude", "codex", "opencode", "antigravity", "grok", "cursor"];
// 앱이 «이 CLI 가 이 계약을 아나» 를 `lively status --json` 의 caps 로 판정한다(구 CLI 는 칸이 없다 → 종전 한 개씩 경로).
const CLI_CAPS = ["install-multi", "work-root-add", "login-env-token", "workspace-links"];

/** (순수) `--harness` 값(쉼표 목록) → 아는 id · 모르는 id. 순서 유지 · 중복 제거 · 소문자. 모르는 것을 claude 로 접지 않는다. */
export function parseHarnessList(want, known = KNOWN_HARNESS_IDS) {
  const ids = [], unknown = [];
  for (const raw of String(want || "").split(",")) {
    const id = raw.trim().toLowerCase();
    if (!id) continue;
    const bucket = known.includes(id) ? ids : unknown;
    if (!bucket.includes(id)) bucket.push(id);
  }
  return { ids, unknown };
}

/**
 * (순수) 무엇을 깔지 — 고른 것 중 이 컴퓨터에 없는 것(고른 순서). 아무것도 안 골랐으면 아무것도 깔지 않는다(#6220 — installTarget 머리말).
 *  하나만 고르면 installTarget 과 같은 답이다 — 모르는 id 만 다르다: 종전엔 표 조회에서
 *  «모르는 하네스» 로 떨어졌고, 여기선 unknown 으로 먼저 걸러 같은 경고를 낸다(어느 쪽도 claude 를 깔지 않는다).
 */
export function planHarnessInstalls(want, detected = [], { known = KNOWN_HARNESS_IDS } = {}) {
  const { ids, unknown } = parseHarnessList(want, known);
  return {
    ids, unknown,
    present: ids.filter((id) => detected.includes(id)),
    toInstall: ids.filter((id) => !detected.includes(id)),
  };
}

/** (순수) 배선할 하네스 — `--only` 면 고른 것(`--harness`)과 지금 있는 것의 교집합, 아니면 있는 것 전부(종전).
 *  `--harness` 없이 `--only` 만 주면 거를 기준이 없으니 거르지 않는다. 빈 결과면 호출부가 «하네스 없이 진행» 폴백을 탄다. */
export function wireTargets(present = [], want = "", only = false) {
  const picked = String(want || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return only && picked.length ? present.filter((h) => picked.includes(h)) : [...present];
}

/** (순수, #6173) 설치기(user-install.mjs)에 넘길 하네스 인자 — 비면 `--no-harness`(공용 자산만). 설치기는 `--harness` 가 없으면 claude 로
 *  치므로(손 실행의 기본값) «없음» 을 빈 인자로 넘기면 안 된다 — 그게 Claude Code 없는 PC 에 Claude 를 잇던 길이다. */
export function userInstallHarnessArgs(harnesses) {
  const list = Array.isArray(harnesses) ? harnesses.filter(Boolean) : [];
  return list.length ? ["--harness", list.join(",")] : ["--no-harness"];
}

/** (순수) 설치 끝 안내의 «무엇을 켜면» — 배선한 하네스를 사람이 켜는 이름으로. 종전엔 claude(+codex)로 고정이라
 *  Cursor·grok 만 쓰는 사람에게 «claude 를 켜면» 이라고 말했다(#4927 격리 리뷰). 모르는 id 는 그대로, 비면 claude. */
const LAUNCH_NAME = { claude: "claude", codex: "codex", opencode: "opencode", antigravity: "agy", grok: "grok", cursor: "Cursor" };
export function launchNames(harnesses = []) {
  const names = [...new Set(harnesses.map((h) => LAUNCH_NAME[h] || h).filter(Boolean))];
  return names.length ? names : ["claude"];
}

/** 설치 끝 안내 — «어디서 켜면 맥락이 따라오나» 를 이 컴퓨터의 기록 범위(#5016) 그대로 말한다.
 *  종전 «아무 폴더에서든» 은 기본값이 «작업 폴더에서만» 이 된 뒤 거짓이 됐다 — 배선은 ✓ 인데 일반 폴더에선 맥락이 안 들어온다.
 *  scope 가 없으면 아직 모른다(설치 시드가 못 닿음 · 구 게이트웨이) — 지금은 켜져 있어도 서버 기본값이 «작업 폴더에서만» 이라 첫 세션에
 *  사본을 받으면 일반 폴더가 꺼진다(record-scope.mjs 머리말). 그래서 단정하지 않는다. needsRoot 면 등록 명령을 함께 보여 준다. */
export function launchNotice(label, { scope = null, roots = 0, hint = addHint() } = {}) {
  if (scope === "anywhere") return { line: `이제 아무 폴더에서든 ${label} 를 켜면 회사 맥락이 따라옵니다${roots > 0 ? `(제외 폴더 ${roots}개 빼고)` : ""}.`, needsRoot: false };
  if (!scope) return { line: `이제 ${label} 를 켜면 회사 맥락이 따라옵니다. 일반 폴더에서 꺼져 있으면 그 폴더에서 ${hint} 를 실행하세요.`, needsRoot: false };
  if (roots > 0) return { line: `이제 작업 폴더(${roots}개)에서 ${label} 를 켜면 회사 맥락이 따라옵니다.`, needsRoot: false };
  return { line: `아직 작업 폴더가 없어, 일반 폴더에서는 ${label} 를 켜도 회사 맥락이 들어오지 않습니다.`, needsRoot: true };
}

export async function sayLaunchNotice(harnesses, out = say) {
  const launch = launchNotice(launchNames(harnesses).map(bold).join(" · "), (await recordScopeState()) || {});
  out(`  ${launch.line}`);
  if (!launch.needsRoot) return;
  out(`  쓰는 폴더에서 한 번 실행하세요: ${bold(addHint())}`);
  out(dim(`  (모든 폴더에서 켜는 «어디서나» 방식은 조직 관리자가 정합니다 — ${SCOPE_ADMIN_PLACE})`));
}

// ── WSL 안내(#5041) — 윈도우에 깐 라이블리는 WSL 안의 AI 가 쓰지 않는다 ─────────────────────────
//  WSL 의 Cursor·Claude Code 는 리눅스 홈(~/.cursor·~/.claude)을 읽는다. 윈도우의 Cursor 로 WSL 폴더를 열어도 Cursor 는
//  WSL 쪽 ~/.cursor/mcp.json 을 읽고 MCP 를 WSL 안에서 띄운다(Cursor 포럼 직원 답변 2026-05-08, 3.3.12 편집기 창). 고객 PC 가
//  바로 그 모양이었다(윈도우 쪽 Cursor 로 켜면 붙고 WSL 에서 켜면 안 붙음). 그래서 윈도우 설치 끝·status 에서 WSL 배포판이
//  보이면 WSL 터미널에서 리눅스 설치 한 줄을 한 번 더 치라고 알린다.
//  배포판 목록은 레지스트리(HKCU\…\Lxss)에서 읽는다 — `wsl.exe` 를 부르면 WSL 서비스·VM 이 깨어난다(부작용 없는 쪽을 고른다).
//  도구가 만드는 배포판(docker-desktop · rancher-desktop · podman-machine)은 사람이 AI 를 켜는 자리가 아니라 뺀다.
const WSL_TOOL_DISTRO = /^(docker-desktop|rancher-desktop|podman-machine)/i;
/** (순수) `reg query …\Lxss /s /v DistributionName` 출력 → 사람이 쓰는 배포판 이름(등장 순, 중복 없음). */
export function parseWslDistros(regOut) {
  const names = [];
  for (const line of String(regOut || "").split(/\r?\n/)) {
    const m = line.match(/^\s*DistributionName\s+REG_\w+\s+(.+?)\s*$/);
    if (m && !WSL_TOOL_DISTRO.test(m[1]) && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}
export function wslDistros() {
  if (!WIN) return [];
  try {
    // reg.exe 는 절대경로로 — 맨 이름이면 PATH(그리고 윈도우는 현재 폴더부터)를 뒤진다(cmd-node.mjs 의 schtasks 와 같은 규약).
    const reg = join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
    const r = spawnSync(reg, ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss", "/s", "/v", "DistributionName"],
      { encoding: "utf8", windowsHide: true, timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    return r.status === 0 ? parseWslDistros(r.stdout) : [];   // 키가 없으면(WSL 미설치) exit 1 → 빈 목록
  } catch { return []; }
}
/** (순수) WSL 안내 — 배포판이 없거나 주소를 모르면 null. cmd 는 WSL 터미널에 붙여 넣을 리눅스 설치 한 줄. */
export function wslHint(gw, distros) {
  if (!gw || !Array.isArray(distros) || !distros.length) return null;
  return {
    distros,
    cmd: `curl -fsSL ${String(gw).replace(/\/+$/, "")}/cli | sh`,
    lines: [
      `이 PC 에 WSL 배포판(${distros.join(", ")})이 있습니다. WSL 안에서 켠 Cursor·Claude Code 는 이 설치를 쓰지 않습니다.`,
      "윈도우의 Cursor 로 WSL 폴더를 열어 쓸 때도 그렇습니다. WSL 터미널에서 아래 한 줄을 한 번 더 실행하세요.",
    ],
  };
}

// 진행 신호 — 이벤트 모드(앱)에서만 나간다. 하네스 설치 단계는 도구마다 id 가 `harness-install:<id>` 다(#5650).
const evStep = (id, label, status, extra) => { if (EV) EV.step(id, label, status, extra); };

/**
 * 고른 하네스들을 **하나씩 차례로** 깐다(#5650). 반환 = { installed: [id], failed: [{ id, reason, docs? }] }.
 *  하나가 실패해도 다음 도구로 간다 — 앱은 도구마다의 step(start → done|fail)을 읽고, 설치 전체의 성패는 키트 설치가 정한다.
 *  fail 의 extra 엔 사람이 읽을 짧은 이유(reason)와, 있으면 직접 설치 안내 주소(docs)를 싣는다.
 *  yes = `--yes` — 동의 카드는 그대로 보여 주되 «지금 설치할까요?» 를 묻지 않는다(앱의 --json-events 에선 그 질문이 도구마다 확인 창이 된다).
 *  present(이미 있음)는 done{present:true}, unknown(모르는 id)은 fail 로 알린다 — 앱이 고른 도구마다 상태를 그리게.
 *  부작용 자리(ask·exec·probe·hasBin·step)는 주입할 수 있다 — 테스트가 공급사 설치기를 돌리지 않고 분기를 잰다.
 */
export async function installHarnesses({ toInstall = [], present = [], unknown = [] } = {}, {
  reg = null, yes = false, ask = askYesNo, exec = runInstaller, probe = probeHarness, hasBin = has, step = evStep,
} = {}) {
  const installed = [], failed = [];
  const labelOf = (id) => { try { return reg?.installPlanFor?.(id, { homeDir: HOME, env: process.env })?.label || id; } catch { return id; } };
  const failOne = (id, label, reason, extra = {}) => {
    failed.push({ id, reason, ...extra });
    step(`harness-install:${id}`, `${label} 설치`, "fail", { harness: id, reason, ...extra });
  };
  for (const id of present) step(`harness-install:${id}`, `${labelOf(id)} 설치`, "done", { harness: id, present: true });
  for (const id of unknown) {
    warn(`모르는 하네스: ${id}  ${dim("(" + ((reg?.HARNESS_IDS) || KNOWN_HARNESS_IDS).join(" · ") + " 중 하나)")}`);
    failOne(id, id, "모르는 하네스라 건너뛰었습니다.");
  }

  for (const id of toInstall) {
    if (!reg) {
      warn(`하네스 설치 표를 읽지 못해 ${id} 를 자동으로 설치하지 못했습니다. 직접 설치하세요.`);
      step(`harness-install:${id}`, `${id} 설치`, "start", { harness: id });
      failOne(id, id, "설치 표를 읽지 못했습니다. 직접 설치하세요.");
      continue;
    }
    let plan = null;
    try { plan = reg.installPlanFor(id, { homeDir: HOME, env: process.env }); } catch { plan = null; }
    if (!plan) {
      // 오타를 조용히 삼키지 않는다 — 표 조회는 모르는 id 를 claude 로 폴백하는데, 설치에서 그러면
      //  «엉뚱한 소프트웨어를 깔았다» 가 된다(installPlanFor 가 여기만 null 을 돌려주는 이유).
      warn(`모르는 하네스: ${id}  ${dim("(" + (reg.HARNESS_IDS || []).join(" · ") + " 중 하나)")}`);
      step(`harness-install:${id}`, `${id} 설치`, "start", { harness: id });
      failOne(id, id, "모르는 하네스라 건너뛰었습니다.");
      continue;
    }
    const sid = `harness-install:${plan.id || id}`, slabel = `${plan.label} 설치`;
    const docs = plan.docs ? { docs: plan.docs } : {};
    step(sid, slabel, "start", { harness: id });

    // 이 OS 에 공급사 무인 경로가 없거나 선행 도구가 없으면 — 침묵이 아니라 **안내**로 떨어진다.
    const blocked = !plan.cmd ? `${plan.label} 는 이 OS 용 무인 설치 경로를 공급사가 제공하지 않습니다.`
      : (plan.requires && !hasBin(plan.requires)) ? `${plan.label} 설치엔 ${plan.requires} 가 필요한데 찾지 못했습니다.`
        : "";
    if (blocked) {
      warn(blocked);
      if (plan.docs) info(`설치 안내: ${plan.docs}  ${dim("→ 설치 후 `lively install` 재실행")}`);
      failOne(id, plan.label, blocked, docs);
      continue;
    }

    // ── 동의 화면 ── (--yes 여도 카드는 보여 준다: 무엇을 어디서 받아 어디에 놓는지는 터미널 기록에 남아야 한다)
    say("");
    say("  " + dim("╭─ ") + bold(`${plan.label} 가 이 컴퓨터에 없습니다`));
    say("  " + dim("│"));
    cardRow("받는 곳", plan.cmd);
    if (plan.binDir) cardRow("놓일 자리", tilde(plan.binDir) + sep + plan.bin);
    cardRow("무결성", plan.integrity
      ? `공급사 설치기가 ${plan.integrity.toUpperCase()} 체크섬을 검증합니다`
      : yellow("공급사 설치기가 무결성 검증을 하지 않습니다"));
    cardRow("되돌리기", `${bold("lively uninstall")} 은 이걸 지우지 않습니다 ${dim("— 설치 후엔 당신의 프로그램입니다")}`);
    say("  " + dim("│"));
    say("  " + dim("╰─ ") + dim(yes ? `--yes 로 묻지 않고 설치합니다. 직접 설치 안내: ${plan.docs || "공급사 안내"}`
      : `직접 깔고 싶으면 아니오를 누르세요 — ${plan.docs || "공급사 안내"}`));
    say("");
    if (!yes && !await ask(`  ${bold(plan.label)} 를 지금 설치할까요?`, true)) {
      // 조사를 붙이지 않는다 — 하네스 id 마다 받침이 달라(claude/grok) 「로/으로」가 갈린다.
      info(`건너뜁니다 — 나중에 다시: ${bold("lively install --harness " + plan.id)}`);
      failOne(id, plan.label, "설치를 건너뛰었습니다.", { declined: true, ...docs });
      continue;
    }

    // ── 실행 ── 설치기가 던져도(spawn 실패 등) 다음 도구로 간다 — 판정은 아래 probe 가 한다.
    say("");
    vendorRule(`${plan.label} 설치기`);
    let r = { code: -1 };
    try { r = exec(plan) || r; } catch (e) { warn(`${plan.label} 설치기를 실행하지 못했습니다: ${e?.message || e}`); }
    vendorRule("");
    say("");

    // 이 프로세스에서 바로 보이게(아래 재감지) + 새 터미널에서도 잡히게(rc 영속화 — 설치기가 안 심는 경우만).
    if (plan.binDir) process.env.PATH = `${plan.binDir}${delimiter}${process.env.PATH || ""}`;
    if (!plan.wiresPath && plan.binDir) wireLocalBinPath(plan.binDir);

    const ver = probe(plan.bin);
    if (!ver) {
      // 설치기가 0 으로 끝나도 여기 오면 실패다 — «반쪽 설치» 를 성공이라고 말하지 않는다.
      const why = `${plan.label} 설치기를 실행했지만 ${plan.bin} 실행 파일을 찾지 못했습니다${r.code ? ` (설치기 exit ${r.code})` : ""}.`;
      fail(why);
      if (plan.docs) info(`직접 설치: ${plan.docs}  ${dim("→ 설치 후 `lively install` 재실행")}`);
      failOne(id, plan.label, why, docs);
      continue;
    }
    ok(`${plan.label} 설치 완료  ${dim(ver)}`);
    installed.push(plan.id || id);
    step(sid, slabel, "done", { harness: id, version: ver });
  }
  return { installed, failed };
}

/**
 * 고른 하네스가 이 컴퓨터에 없으면 **깔아 준다**. 반환 = 갱신된 하네스 목록(설치를 안 했으면 받은 그대로).
 *  want = 사람이 «이걸 쓰겠다» 고 고른 하네스(`--harness` · LIVELY_INSTALL_HARNESS). 쉼표 목록일 수 있다(#5650 — 앱이 고른 도구 여럿을 한 번에).
 *  비면 아무것도 깔지 않는다(#6220 — installTarget 머리말).
 *  ⚠ #6220 에서 «온보딩에서 고른 AI»(서버 welcome 진행의 state.aiHarness, #2255 구멍 ③)를 읽던 것을 걷었다. 그 값을 쓰는 화면이 이제 없고
 *   (처음 설정 = 가져오기 페이지 — 거기서는 AI 의 [연결] 이 곧 설치다), 옛 진행에 남은 값이 사람이 고르지 않은 설치를 부를 수 있었다.
 */
async function offerHarnessInstall({ want = "", harnesses = [], bundleRoot = null, yes = false }) {
  const pick = String(want || "").trim().toLowerCase();
  if (!pick) return harnesses;
  const reg = await loadHarnessRegistry(bundleRoot);
  const known = Array.isArray(reg?.HARNESS_IDS) && reg.HARNESS_IDS.length ? reg.HARNESS_IDS : KNOWN_HARNESS_IDS;
  const plan = planHarnessInstalls(pick, harnesses, { known });
  if (!plan.toInstall.length && !plan.present.length && !plan.unknown.length) return harnesses;
  const r = await installHarnesses(plan, { reg, yes });
  if (!r.installed.length) return harnesses;
  //  ⚠ detectHarnesses() 로 **갈아치우지** 않고 합친다 — 그러면 방금 augmentHarnessesFromBundle 이
  //   번들 표에서 알아낸 하네스(이 CLI 는 모르는 것)가 지워져 그 배선만 조용히 빠진다(#1689 의 그 결함).
  return [...new Set([...harnesses, ...detectHarnesses(), ...r.installed])];
}

// ── 8. 설치/업데이트의 단일 코드 경로 ───────────────────────────────────────
// 설치 직후 조직 자산 미리 받기(#5013) — 스킬·서브에이전트·커맨드는 원래 **대화 시작 훅**(sync-harness-assets)만 내려받는다.
//  그런데 codex·cursor·opencode·antigravity 는 스킬 목록을 대화 시작 때 한 번만 읽어서(harness-registry reloadAssets:false)
//  그 훅이 받은 것이 **다음 대화부터** 보인다 → 설치 직후 첫 대화(= 처음 설정의 «외부 앱 연결 도와줘»)엔 라이블리 스킬이 없었다
//  (테스트 컨테이너 cursor-agent 실측 2026-10-23: 설치 직후 ~/.cursor/skills 가 비어 있다가 sessionStart 를 쏘자 37개).
//  그래서 배선을 마친 자리에서 그 훅을 하네스마다 한 번 돌린다 — 대화 시작 훅과 결과가 같도록 **같은 스크립트**를 쓴다.
//  ⚠ 하나씩 차례로 돈다: 받은 목록(managed-harness-assets.json)을 모든 하네스가 같이 읽고 다시 쓴다. 동시에 돌리면
//   나중에 끝난 쪽이 먼저 끝난 쪽 몫을 지우고, 몫이 지워진 파일은 다음 sync 가 «멤버 파일»로 보고 비켜선다(영영 갱신 안 됨).
//  실패는 설치를 막지 않는다(스크립트가 fail-open) — 못 받은 건 다음 대화 시작 훅이 다시 받는다.
export async function preloadHarnessAssets(harnesses, { timeoutMs = 15000 } = {}) {
  const script = join(LIVELY, "hooks", "sync-harness-assets.mjs");
  if (!harnesses.length || !existsSync(script)) return [];
  const results = [];
  for (const h of harnesses) {
    const outcome = await new Promise((done) => {
      let p;
      // 토큰·주소는 CLI 정본을 **짝으로** 명시 주입한다 — 라이블리가 띄운 창(LIVELY_SESSION_ID)에선 스크립트가 env 를 먼저 보므로,
      //  안 넘기면 셸의 스테일 값이 이긴다(#916 계열). 토큰만 넘기면 새 토큰이 옛 주소로 나간다.
      //  stdio 는 ignore 여야 한다 — claude 몫은 stdout 에 재로드 JSON 을 내는데, 물려주면 앱의 NDJSON 이벤트 줄에 섞인다.
      //  --preload: 이건 세션이 아니다 — 받기 스크립트가 기록 범위 판정을 건너뛴다(#5016, 작업 폴더 밖에서 설치해도 미리 받는다).
      try { p = spawn(process.execPath, [script, "--harness", h, "--preload"], { env: { ...process.env, LIVELY_TOKEN: token(), LIVELY_GATEWAY_URL: gateway() }, stdio: "ignore", windowsHide: true }); }
      catch { done({ code: -1 }); return; }
      const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch { /* 이미 끝남 */ } done({ code: -1, timedOut: true }); }, timeoutMs);
      p.on("error", () => { clearTimeout(timer); done({ code: -1 }); });
      p.on("close", (code) => { clearTimeout(timer); done({ code: code ?? -1 }); });
    });
    results.push({ harness: h, ...outcome });
  }
  // 받은 수는 받은 목록에서 센다 — 스크립트는 무슨 일이 있어도 exit 0 이라 종료코드로는 받았는지 모른다.
  let man = {}; try { man = JSON.parse(readFileSync(join(LIVELY, "managed-harness-assets.json"), "utf8")) || {}; } catch { /* 없으면 0 */ }
  return results.map((r) => ({ ...r, skills: Object.values(man[r.harness] || {}).filter((e) => e?.kind === "skill").length }));
}

//  install 과 update 는 같은 일을 한다(멱등). 다른 건 문구와, install 이 `--harness` 로 고른 AI 도구가 없으면 깔아 준다는 것뿐
//   (고르지 않으면 어떤 AI 도구도 깔지 않는다 — #6220).
async function syncKit({ label, offerHarness, want = "", yes = false, only = false }) {
  if (!gateway()) die("게이트웨이 주소를 모릅니다 — `lively login --gateway <url>` 로 지정하세요.");
  if (!token()) die("로그인이 필요합니다 — 먼저 `lively login` 을 실행하세요.");

  let harnesses = detectHarnesses();
  say(`\n${bold(label)}`);
  // 진행 신호(#1541 T1) — GUI 가 진행률을 그린다. 사람용 `[1/3]` 문구는 그대로 두고 **덧붙이기만** 한다.
  const step = (id, lbl, status, i, extra) => { if (EV) EV.step(id, lbl, status, { i, n: 3, harnesses, ...(extra || {}) }); };
  say(dim("  [1/3] 키트 내려받는 중…"));
  step("kit-download", "키트 내려받는 중", "start", 1);
  const { dir, root } = await downloadBundle();
  try {
    const version = verifyBundle(root);
    ok(`키트 검증 완료${version ? "  " + dim("(" + version + ")") : ""}`);
    // 번들 레지스트리 기준으로 하네스 목록 재계산 — 구 CLI 로 돌려도 새 하네스 배선이 빠지지 않게(#1689).
    const late = await augmentHarnessesFromBundle(root, harnesses);
    if (late.length) say(dim(`  (이 번들이 새로 지원하는 하네스 감지: ${late.join(", ")} — 함께 배선합니다)`));
    step("kit-download", "키트 내려받는 중", "done", 1);

    // 하네스 자동 설치(#2255) — **번들을 받은 뒤**에 한다. 설치 계약이 번들의 표에 있기 때문이고,
    //  그래야 구버전 CLI 로도 이번 번들이 새로 지원하는 하네스를 깔 수 있다(위 augment 와 같은 이유).
    if (offerHarness) harnesses = await offerHarnessInstall({ want, harnesses, bundleRoot: root, yes });
    //  --only(#5650): 고른 것만 배선한다 — 이 컴퓨터에 다른 AI 가 있어도 건드리지 않는다. 비면 아래 «하네스 없이 진행» 폴백.
    if (only) {
      const kept = wireTargets(harnesses, want, true);
      const dropped = harnesses.filter((h) => !kept.includes(h));
      if (dropped.length) say(dim(`  (--only: ${dropped.join(", ")} 는 이번에 연결하지 않습니다)`));
      harnesses = kept;
    }
    if (!harnesses.length) {
      //  #6173 — 종전엔 여기서 claude 로 바꿔 쳐서, Claude Code 가 없는 PC 에도 ~/.claude/settings.json 훅을 박았다. 그 훅이 곧
      //   status 의 harness.claude.wired 라 앱 «내 컴퓨터» 가 «Claude Code 연결됨» 이라 했고(Codex 만 연결한 윈도우 PC 실측 — 새 PC 의
      //   키트 복구 `lively update` 가 AI 를 깔기 전에 돈다), 다음 update 부터는 그 배선이 detectHarnesses 의 «있음» 이 되어 영영 남았다.
      //   이제 공용 자산(~/.lively)만 깐다 — AI 를 깐 뒤 `lively install`(앱은 [연결])이 그 AI 에 잇는다.
      //  #6220 — 이제 Claude Code 도 저절로 깔지 않으므로, 새 PC 의 터미널 설치는 늘 여기로 온다. 다음 할 일을 명령 하나로 준다.
      warn("연결할 AI 가 없어 공용 파일만 설치합니다 — 어떤 AI 에도 연결하지 않았습니다.");
      info(`쓸 AI 도구를 설치하고 연결하려면 ${bold("lively install --harness claude")} 를 실행하세요. ${dim(`(claude 자리에 ${KNOWN_HARNESS_IDS.filter((h) => h !== "claude").join(" · ")} 도 됩니다)`)}`);
    }
    say(dim(`  하네스: ${harnesses.join(", ") || "없음"}`));

    say(dim("  [2/3] 설치 중…"));
    step("kit-install", "설치 중", "start", 2);
    // 설치의 엔진은 번들 동봉 user-install.mjs — 비파괴 머지·백업·auto-approve reconcile 이 전부 거기 있다.
    //  ⚠ LIVELY_TOKEN 을 **명시 주입**한다: user-install.mjs 의 org-seed fetch 는 아직 env 우선이라(그쪽:539),
    //   안 주면 이 셸의 스테일 env 로 시드를 받아 **번들은 새 신원·시드는 옛 신원**으로 갈린다(#916 계열).
    //   token() 이 정본(파일)을 이미 풀었으니 그 값을 그대로 물려준다 — process.env 전역을 덮지 않는 이유는 afterLogin 주석 참조.
    run(process.execPath, [join(root, "setup", "user-install.mjs"), "--allow-host-effects", "--clone-root", root, ...userInstallHarnessArgs(harnesses)],
      { env: { LIVELY_TOKEN: token() } });
    // 조직 자산 미리 받기(#5013) — 설치 직후 첫 대화에도 라이블리 스킬이 보이게(preloadHarnessAssets 머리말).
    //  하네스당 몇 초(게이트웨이가 느리면 스크립트가 ~5초에 스스로 끊는다)라 시작을 먼저 알린다.
    say(dim("  조직 스킬 받는 중…"));
    const pre = await preloadHarnessAssets(harnesses);
    if (pre.length) {
      say(dim(`  조직 스킬: ${pre.map((x) => `${x.harness} ${x.skills}개`).join(" · ")}`
        + (pre.some((x) => !x.skills) ? "  (0개인 곳은 대화를 시작할 때 다시 받습니다)" : "")));
    }

    step("kit-install", "설치 중", "done", 2);
    say(dim("  [3/3] MCP 등록 중…"));
    step("mcp-register", "MCP 등록 중", "start", 3);
    const r = registerClaudeMcp();
    if (r.failed) warn(`MCP 등록 ${r.failed}건 실패 — 위 오류를 확인하고 다시 시도하세요.`);
    step("mcp-register", "MCP 등록 중", r.failed ? "fail" : "done", 3, r.failed ? { failed: r.failed } : undefined);

    say("");
    say(green(bold("=== 끝! ===")));
    if (harnesses.length) await sayLaunchNotice(harnesses);   // 연결한 AI 가 없으면 «claude 를 켜면» 이라고 말하지 않는다(#6173)
    say(dim("  (훅은 세션 시작에 스냅샷됩니다 — 이미 켜 둔 세션이 있으면 껐다 켜세요.)"));
    say(dim("  상태 확인: ") + bold("lively status") + dim("    문제 진단: ") + bold("lively doctor"));
    // WSL(#5041) — 윈도우에서 install·setup 할 때만(자동·수동 update 마다 되풀이하지 않는다 — status 가 흐린 한 줄로 늘 보여 준다).
    //  warn·evNotice 로 내야 데스크톱 앱(--json-events)으로 설치한 사람에게도 notice 로 간다. 명령은 복사하기 좋게 따로 한 줄.
    const wsl = offerHarness ? wslHint(gateway(), wslDistros()) : null;
    if (wsl) {
      say("");
      warn(wsl.lines.join(" "));
      say("      " + bold(wsl.cmd));
      evNotice("info", wsl.cmd);
    }
    return version;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 9. 로그인 ──────────────────────────────────────────────────────────────
// PKCE S256 — 서버(device-auth.ts)와 동일 계산. verifier→challenge.
const s256 = (verifier) => crypto.createHash("sha256").update(verifier).digest("base64url");

// 브라우저 자동 오픈 — best-effort·detached·비블로킹·전 에러 무시(폴 루프를 절대 안 막음, 설계 V2).
//  darwin `open` · win `cmd /c start "" <url>`(빈 title 필수) · linux `xdg-open`(단 $DISPLAY 있을 때만 — headless no-op).
//
// 자동 오픈을 끄는 스위치 — 사람이 안 보는 자리(테스트·CI·원격 셸)에서 남의 화면에 탭을 띄우지 않기 위한 것.
//  ⚠ 편의 옵션이 아니라 격리다: 이게 없던 동안 `npm test` 한 번이 실행한 사람의 브라우저에 픽스처 URL 탭을
//   최대 5개 띄웠다(#1717 — device 흐름을 실 프로세스로 태우는 테스트들. 테스트의 PATH 샌드박스는
//   /usr/bin·System32 를 일부러 남기므로 PATH 로는 못 막고, 여기서 끊는 수밖에 없다).
//  안 열려도 로그인은 막히지 않는다 — URL·코드는 호출부가 화면에 **먼저** 찍고, 승인은 어느 브라우저에서 해도 된다.
//  빈 문자열은 '안 켬'으로 본다(테스트가 LIVELY_TOKEN:"" 로 끄는 관례와 같다).
const NO_BROWSER = !!(process.env.LIVELY_NO_BROWSER || process.env.CI);

// WSL 판정(#5041) — kit/cli/bootstrap.sh is_wsl 과 같은 순서: LIVELY_WSL(1|0 — 시험·사람이 강제) > 리눅스가 아니면 아님 >
//  WSL 이 프로세스마다 거는 WSL_DISTRO_NAME > 커널 이름의 microsoft(`su -` 처럼 env 를 지운 셸). 커널 이름은 WSL2 커널 위의
//  컨테이너(도커 데스크톱·dev container)도 같으니 컨테이너 표식이 있으면 그 갈래는 WSL 로 치지 않는다(is-wsl 패키지와 같은 판단).
//  순수 — 시험이 env·플랫폼·커널 이름·컨테이너 여부를 넣는다.
export function isWsl({
  env = process.env, platform = process.platform,
  osrelease = () => readFileSync("/proc/sys/kernel/osrelease", "utf8"),
  inContainer = () => existsSync("/.dockerenv") || existsSync("/run/.containerenv"),
} = {}) {
  const forced = String(env.LIVELY_WSL ?? "").trim();
  if (forced === "1") return true;
  if (forced === "0") return false;
  if (platform !== "linux") return false;
  if (env.WSL_DISTRO_NAME) return true;
  try { return !inContainer() && /microsoft/i.test(osrelease()); } catch { return false; }
}

// 승인 주소를 열 명령(순수) — null 이면 안 연다(주소·코드는 호출부가 이미 화면에 찍었다).
//  WSL(#5041): 리눅스 쪽엔 보통 브라우저가 없다(xdg-open 이 없거나, 있어도 열 것이 없다) → **윈도우 기본 브라우저**로 연다.
//   윈도우의 주소 처리기 `rundll32.exe url.dll,FileProtocolHandler <주소>` 를 WSL 상호운용으로 부른다(기본 브라우저로 넘긴다).
//   explorer.exe 는 쓰지 않는다 — `=` 가 든 주소를 브라우저가 아니라 문서 폴더로 연다는 보고가 있고 그 보고가 고친 길이 이
//   rundll32 다(xdg-utils 이슈 242). 승인 주소가 바로 `…/activate?code=…` 다. cmd.exe start 는 상호운용이 인자를 다시 이을 때
//   `&` 를 명령 구분자로 읽는다.
//   DISPLAY 를 보지 않는다 — WSLg 가 없어도 윈도우 브라우저는 열린다. 다만 윈도우 경로를 PATH 에 안 붙였거나(appendWindowsPath
//   =false) 상호운용을 끈 WSL 이면 rundll32.exe 가 없다 — 그때 WSLg(DISPLAY·WAYLAND_DISPLAY)가 있으면 xdg-open 으로 물러선다(fallback).
//  주소는 http(s) 만 연다 — 주소는 게이트웨이 응답에서 오고, 여는 명령들은 파일·다른 프로토콜도 연다(격리 리뷰 #5041).
export function browserCommand(url, { platform = process.platform, env = process.env, wsl = isWsl({ env, platform }) } = {}) {
  if (!/^https?:\/\//i.test(String(url || ""))) return null;
  const linuxGui = !!(env.DISPLAY || env.WAYLAND_DISPLAY);
  if (wsl) return { cmd: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url], fallback: linuxGui ? { cmd: "xdg-open", args: [url] } : null };
  if (platform === "darwin") return { cmd: "open", args: [url] };
  if (platform === "win32") return { cmd: "cmd", args: ["/c", "start", "", url] };
  if (!linuxGui) return null; // 헤드리스 — URL 만 표시(위에서 이미 출력)
  return { cmd: "xdg-open", args: [url] };
}
function openBrowser(url) {
  if (NO_BROWSER) return;
  const launch = (bc, onFail) => {
    const c = spawn(bc.cmd, bc.args, { detached: true, stdio: "ignore" });
    c.on("error", () => { try { onFail?.(); } catch { /* 브라우저 없음 등 — 무시 */ } });
    c.unref();
  };
  try {
    const bc = browserCommand(url);
    if (!bc) return;
    launch(bc, bc.fallback ? () => launch(bc.fallback) : null);
  } catch { /* best-effort */ }
}

// 토큰 신원 확인(옵션으로 저장) — --token·디바이스 흐름·폴백이 공유. me 반환. store=false 면 확인만(디바이스 흐름이
//  저장 전 [Y/n] 을 물어야 하므로 — 저장 후 취소는 어색).
async function validateAndStore(gw, tok, { announce = true, store = true } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  let me;
  try {
    const res = await fetch(gw + "/api/ui/me/profile", { signal: ctl.signal, headers: { authorization: `Bearer ${tok}` } });
    if (res.status === 401 || res.status === 403) die("토큰이 거부됐습니다 — 관리자에게 받은 토큰이 맞는지 확인하세요.");
    if (!res.ok) die(`게이트웨이가 정상 응답하지 않습니다 (HTTP ${res.status}) — 주소를 확인하세요: ${gw}`);
    me = await res.json();
  } catch (e) {
    if (e?.name === "AbortError") die(`게이트웨이 응답 없음(타임아웃) — 주소·네트워크·VPN 을 확인하세요: ${gw}`);
    throw e;
  } finally { clearTimeout(timer); }
  if (store) {
    writeLively("token", tok);
    writeLively("gateway-url", gw);
    if (process.env.LIVELY_LINK_NAME) writeLively("workspace-name", process.env.LIVELY_LINK_NAME);
    if (announce) {
      say("");
      ok(`${bold(me?.display_name || me?.id || "구성원")} 님으로 인증됐습니다.`);
      info(`토큰 저장: ~/.lively/token (0600) · 게이트웨이: ${gw}`);
    }
  }
  return me;
}

// 토큰 가림입력 경로(구 방식) — 롤백 폴백 + 비대화형이 아닐 때의 명시적 요청. 셸 히스토리에 안 남는다.
async function loginWithPastedToken(gw) {
  if (!interactive()) die("비대화형 환경입니다 — `lively login --token <토큰>` 또는 LIVELY_TOKEN 환경변수를 쓰세요.");
  say(`\n${bold("라이블리 로그인")}  ${dim(gw)}`);
  say(dim("  토큰은 워크스페이스 관리자에게 받습니다. 설치 방법은 웹 [사용 가이드 › 내 컴퓨터 연결] 에 있습니다."));
  const tok = String(await askHidden("  접속 토큰을 붙여넣으세요 (화면에 안 보입니다): ") || "").trim();
  if (!tok) die("토큰이 비어 있습니다.");
  const me = await validateAndStore(gw, tok);
  await afterLogin(gw, tok);
  return me;
}

// 디바이스 코드 흐름(기본 대화형). 서버가 디바이스 엔드포인트를 모르면(구 서버·롤백) 'unsupported' 반환 → 폴백.
async function deviceLogin(gw) {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const label = `${process.env.LIVELY_HARNESS || "lively"}@${hostLabel()}`;
  // ① start — 404/501/비-JSON/500 이면 폴백(구 서버).
  let start;
  try {
    const res = await fetch(gw + "/cli/device/start", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code_challenge: s256(verifier), label }),
    });
    if (res.status === 404 || res.status === 501 || res.status === 500) return "unsupported";
    const text = await res.text();
    try { start = JSON.parse(text); } catch { return "unsupported"; } // 비-JSON(로그인 HTML 등) → 폴백
    if (!res.ok || !start.device_code) return "unsupported";
  } catch (e) {
    // 네트워크 실패는 폴백이 아니라 진짜 오류(주소·연결) — 명확히 알린다.
    die(`게이트웨이에 연결하지 못했습니다 (${e.message}) — 주소·네트워크를 확인하세요: ${gw}`);
  }

  // ② URL·코드 먼저 출력(브라우저 오픈은 순수 부가).
  say(`\n${bold("라이블리 로그인")}  ${dim(gw)}`);
  say("  아래 주소를 브라우저에서 열어 승인하세요:");
  say("    " + bold(start.verification_uri));
  say("    코드: " + bold(start.user_code));
  // 누가 여는지에 따라 안내가 달라진다 — 앱이 몰면 앱이, 터미널이면 CLI 가 연다. 억제 중이면 아무도 안 여니
  //  "자동으로 열립니다" 는 거짓말이 된다(#1717).
  say(dim(PROMPTER || !NO_BROWSER
    ? "  (브라우저가 자동으로 열립니다. 안 열리면 위 주소를 직접 여세요.)"
    : "  (자동 열기가 꺼져 있습니다 — 위 주소를 직접 여세요.)"));
  // 앱은 코드·주소를 **이벤트로** 받는다(#1541 T1) — 사람용 문구를 파싱하게 두면 문구를 못 고친다.
  //  답을 기다리지 않는 통지형이다: 승인은 브라우저에서 일어나고, CLI 는 아래 폴 루프로 그걸 안다.
  //  ⚠ device_code(비밀)는 싣지 않는다 — 앱이 알 이유가 없고, 새면 그 로그인을 가로챌 수 있다.
  if (PROMPTER) {
    PROMPTER.tell("device-code", "device-code", {
      user_code: start.user_code, verification_uri: start.verification_uri,
      verification_uri_complete: start.verification_uri_complete || null,
      expires_in: Number(start.expires_in) || null, gateway: gw,
    });
  }
  // 브라우저는 **한 쪽만** 연다(#1717). 앱이 몰고 있으면(PROMPTER) 위 이벤트를 받은 앱이 shell.openExternal
  //  로 연다(desktop/main/main.mjs 의 askUser) — 여기서도 열면 같은 URL 탭이 **두 개** 뜬다.
  //  앱이 몰 때 UX 통제권은 앱 몫이다: 창을 띄우고 어느 브라우저로 보낼지 정하는 건 그쪽이 안다.
  if (!PROMPTER) openBrowser(start.verification_uri_complete || start.verification_uri);
  say(dim("  · 브라우저에서 승인을 기다리는 중… (이 창은 열어 두세요)"));
  if (EV) EV.step("device-approve", "브라우저에서 승인 대기", "start");

  // ③ 폴 루프 — 전송오류 내성(백오프 계속), 종료는 명시적 denied/expired/invalid 만.
  let interval = Math.max(2, Number(start.interval) || 5);
  const deadline = Date.now() + (Number(start.expires_in) || 900) * 1000;
  for (;;) {
    await sleep(interval * 1000);
    if (Date.now() > deadline) die("코드가 만료됐습니다 — `lively login` 을 다시 실행하세요.");
    let status, body;
    try {
      const res = await fetch(gw + "/cli/device/poll", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ device_code: start.device_code, code_verifier: verifier }),
      });
      status = res.status;
      const text = await res.text();
      try { body = JSON.parse(text); } catch { body = null; } // 비-JSON(Caddy 502 등) → 일시 오류
    } catch { status = 0; body = null; } // ECONNREFUSED·타임아웃 등 → 일시 오류
    if (status === 200 && body?.token) {
      if (EV) EV.step("device-approve", "브라우저에서 승인 대기", "done");   // ⚠ 토큰은 절대 이벤트에 안 싣는다(D6)
      return { token: body.token, scopes: body.scopes || [] };
    }
    if (status === 202) continue;                                  // authorization_pending
    if (status === 429) { interval = (Number(body?.interval) || interval) + 5; continue; } // slow_down
    if (status === 403) die("승인이 거부됐습니다.");
    if (status === 410 || status === 401) die("코드가 만료됐습니다 — `lively login` 을 다시 실행하세요.");
    // 그 외(0·5xx·비-JSON) = 일시 오류 → 백오프 후 계속(게이트웨이 재시작 중일 수 있음, DB 행은 살아있음).
  }
}

// ── 클라우드 로그인 (#2044) ─────────────────────────────────────────────────
// 게이트웨이 주소를 **모르는** 사람을 위한 경로. 라이블리 클라우드(컨트롤플레인)에 디바이스 코드로 붙으면
//  CP 가 "어느 워크스페이스인가 + 그 자격"을 함께 돌려준다 — 사람이 주소를 타이핑할 일이 없다.
//
// ⚠ 셀프호스팅에는 이 경로가 없다(그쪽엔 클라우드가 없다). 그래서 기본은 여전히 주소 입력이고,
//  이건 **명시적으로 고른 사람**만 탄다(--cloud, 또는 클라우드에서 시작한 부트스트랩).
//
// 서버 계약은 코어 device-auth 와 **같은 모양**이라(같은 상태코드·같은 필드) 폴 루프의 분기가 한 벌이다.
export const DEFAULT_CLOUD_URL = "https://app.lvly.io";

/** 클라우드 주소 정규화 — 사람이 스킴 없이 치거나 말미 슬래시를 붙여도 받는다. */
function normCloud(u) {
  const s = String(u || DEFAULT_CLOUD_URL).trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(s) ? s : "https://" + s;
}

/**
 * 클라우드 디바이스 로그인 — 성공하면 { gateway, token, workspace }.
 * 실패는 die()(사람이 다음에 뭘 할지 아는 문구로).
 */
async function cloudLogin(cloudUrl) {
  const cloud = normCloud(cloudUrl);
  const verifier = crypto.randomBytes(32).toString("base64url");
  const label = `${process.env.LIVELY_HARNESS || "lively"}@${hostLabel()}`;

  let start;
  try {
    const res = await fetch(cloud + "/cli/device/start", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code_challenge: s256(verifier), label }),
    });
    const text = await res.text();
    try { start = JSON.parse(text); } catch { start = null; }
    // 이 주소가 라이블리 클라우드가 아니면(자가호스팅 게이트웨이를 --cloud 로 준 경우 등) 여기서 걸린다.
    if (!res.ok || !start?.device_code) {
      die(`이 주소는 라이블리 클라우드가 아닙니다: ${cloud}\n  회사에 직접 설치한 라이블리라면 --cloud 대신 ` + bold("--gateway <주소>") + " 를 쓰세요.");
    }
  } catch (e) {
    if (e?.__die) throw e;
    die(`라이블리 클라우드에 연결하지 못했습니다 (${e.message}) — 네트워크를 확인하세요: ${cloud}`);
  }

  say(`\n${bold("라이블리 클라우드 로그인")}  ${dim(cloud)}`);
  say("  아래 주소를 브라우저에서 열어 승인하세요:");
  say("    " + bold(start.verification_uri_complete || start.verification_uri));
  say("    코드: " + bold(start.user_code));
  say(dim(PROMPTER || !NO_BROWSER
    ? "  (브라우저가 자동으로 열립니다. 안 열리면 위 주소를 직접 여세요.)"
    : "  (자동 열기가 꺼져 있습니다 — 위 주소를 직접 여세요.)"));
  // 앱이 몰고 있으면 앱이 연다(중복 탭 방지 — #1717 과 같은 규약).
  if (PROMPTER) {
    PROMPTER.tell("device-code", "device-code", {
      user_code: start.user_code, verification_uri: start.verification_uri,
      verification_uri_complete: start.verification_uri_complete || null,
      expires_in: Number(start.expires_in) || null, gateway: cloud,
    });
  } else openBrowser(start.verification_uri_complete || start.verification_uri);
  say(dim("  · 브라우저에서 승인을 기다리는 중… (이 창은 열어 두세요)"));
  if (EV) EV.step("cloud-approve", "브라우저에서 승인 대기", "start");

  let interval = Math.max(2, Number(start.interval) || 5);
  const deadline = Date.now() + (Number(start.expires_in) || 900) * 1000;
  for (;;) {
    await sleep(interval * 1000);
    if (Date.now() > deadline) die("코드가 만료됐습니다 — 다시 실행하세요.");
    let status, body;
    try {
      const res = await fetch(cloud + "/cli/device/poll", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ device_code: start.device_code, code_verifier: verifier }),
      });
      status = res.status;
      const text = await res.text();
      try { body = JSON.parse(text); } catch { body = null; }
    } catch { status = 0; body = null; }   // 전송 오류는 일시 오류로 보고 계속(코어 폴 루프와 같은 판단)
    if (status === 200 && body?.token && body?.gateway_url) {
      if (EV) EV.step("cloud-approve", "브라우저에서 승인 대기", "done");   // ⚠ 토큰은 이벤트에 안 싣는다
      return { gateway: normGw(body.gateway_url), token: body.token, workspace: body.workspace || null };
    }
    if (status === 202) continue;
    if (status === 429) { interval = (Number(body?.interval) || interval) + 5; continue; }
    if (status === 403) die("승인이 거부됐습니다.");
    if (status === 410 || status === 401) die("코드가 만료됐습니다 — 다시 실행하세요.");
    // 그 외(0·5xx·비-JSON) = 일시 오류 → 백오프 후 계속.
  }
}

// 호스트 라벨(승인 화면 표시용, 자기주장 값) — 서버가 [\w .@-] 로 제한한다.
function hostLabel() {
  try { return String(spawnSync("hostname", [], { encoding: "utf8" }).stdout || "").trim().split(".")[0] || "내PC"; }
  catch { return "내PC"; }
}

// 로그인 탈출구(디바이스 흐름 건너뜀) 판정 — **순수함수라 TTY 없이 직접 검증한다**(winArg 와 같은 이유:
//  아래 분기는 제어단말이 있어야 밟히는데 e2e 하네스엔 없다). 분기표:
//    --token 있음                 → 그 토큰. 문서화된 CI 경로(web/learn.ts) 이자 테스트가 쓰는 경로.
//    파일 없음 + env 있음         → env. 이 박스는 로그인한 적 없다 = env 가 유일한 자격(CI·프로비저닝 컨테이너).
//    비대화형 + env 있음          → env. 열 브라우저가 없다(탈출구의 본래 의도이자 기존 안내문구의 약속).
//    파일 있음 + 대화형           → "" (탈출구 없음 → 브라우저 흐름).
//  ⚠ **파일이 있는 대화형 셸에서 env 를 탈출구로 쓰면 안 된다**(#916): 설치기가 codex 용으로 rc 에
//   `export LIVELY_TOKEN="$(cat ~/.lively/token)"` 를 심으므로 키트를 깐 사람의 셸엔 **항상** 있다
//   → 옛 코드는 100% 이 탈출구로 빠져 브라우저를 안 열고 옛 토큰을 재검증·재저장만 하면서
//   "✓ 인증됐습니다"를 찍었다(= 재로그인으로 권한을 바꾸는 게 구조적으로 불가능했다).
//   판별자로 **파일 존재**를 함께 보는 이유: 그 rc 수화는 파일이 있어야만 일어나므로 '파일 있음+사람'이
//   정확히 #916 의 조건이고, TTY 만으로 가르면 pty 를 붙인 프로비저닝 컨테이너(docker run -t)를 깬다.
//    --use-env-token              → env 그대로(비면 "" — 호출부가 죽는다). 데스크톱 앱 전용(#5650): 이벤트 모드에선 PROMPTER 때문에
//                                   interactive() 가 참이라, 파일이 있으면 env 를 무시하고 브라우저 흐름을 **한 번 더** 열었다.
//                                   앱은 방금 받은 토큰을 env 로 넘기고 이 플래그로 «이걸 써라» 를 명시한다(토큰을 argv 에 싣지 않는다).
const loginEscapeToken = ({ flagToken = "", envToken = "", fileToken = "", isInteractive, useEnvToken = false }) => {
  if (useEnvToken) return String(envToken || "").trim();
  if (flagToken) return String(flagToken).trim();
  if (!fileToken || !isInteractive) return String(envToken || "").trim();
  return "";
};

// ── 로그인 뒤 tmux 서버 전역 env 교정(#3728) ────────────────────────────────────
//  왜 필요한가(실측 2026-09-08): 로그인은 파일(~/.lively/token·gateway-url)만 바꾸는데, 라이블리 세션은
//   tmux pane 이고 **tmux 서버는 처음 뜬 시점의 환경을 global 로 굳혀 새 pane 에 물려준다**. 세션이 끊이지
//   않는 PC 에선 그 global 이 영영 안 늙는다 → 재로그인해도 새 창까지 옛 값을 물려받는다. `lively doctor`
//   가 이 어긋남을 이미 재고 `tmux set-environment -g …` 를 처방하고 있었는데, **사람이 손으로 치게** 두는
//   대신 로그인이 직접 고친다(진단이 아는 것을 고치는 데 쓴다).
//  ⚠ 한계는 그대로다 — global 은 **새 pane** 에만 물려진다. 이미 떠 있는 pane 과 그 안의 MCP·codex 는
//   자기가 물려받은 env 를 계속 쓴다(그래서 아래 '이 셸은 못 고친다' 경고는 남는다).
//
//  ★ 안전선 넷 — 이 함수는 **이미 있는 값을 고치기만** 한다.
//   ① 매니지드 박스 pane(LIVELY_SESSION_ID=box-*)에선 **아무것도 안 한다**. 그 tmux 서버는 멤버들이
//      공유하고, 신원은 sessions.ts 가 pane 마다 세션스코프 `-e` 로 심는 게 정본이다(global 은 세션 간
//      누수라고 거기 명시돼 있다) — 여기서 global 에 쓰면 로그인한 사람 토큰이 남의 새 pane 에 샌다.
//   ② tmux 서버가 안 떠 있으면 건드리지 않는다(없는 서버를 새로 띄우지 않는다).
//   ③ **전역에 그 변수가 이미 있을 때만** 덮는다. 없던 변수를 새로 심지 않는다 — 설치기가 심어 둔 값을
//      최신으로 되돌리는 '수리'이지, 노출면을 넓히는 게 아니다.
//   ④ **홈을 돌린 실행(LIVELY_HOME)에선 아무것도 안 한다**(#6074). 그 로그인은 이 컴퓨터의 진짜 `~/.lively` 가 아니라 따로 둔
//      홈의 신원이다(시험용 데스크톱 앱 · 샌드박스) — tmux 서버는 홈을 따라 갈리지 않으므로, 덮으면 운영 세션의 새 창이 그 서버로 붙는다.
//  판정은 순수 함수로 떼어 둔다 — 위 안전선 넷이 이 함수의 전부라서, 부수효과 없이 표로 검증할 수 있어야 한다.
//   showOutput = `tmux show-environment -g` 의 stdout(서버가 없으면 호출자가 아예 안 부른다).
//   돌려주는 값 = 실제로 칠 [이름, 값] 목록(빈 배열이면 아무것도 안 친다).
export function planTmuxGlobalEnvFix({ showOutput = "", gw, tok, sessionId = "", normalizeGw = (u) => u, homeRedirected = false } = {}) {
  if (!gw || !tok) return [];
  if (/^box-/.test(String(sessionId || ""))) return [];                    // 안전선 ①
  if (homeRedirected) return [];                                           // 안전선 ④
  const seen = new Map();
  for (const line of String(showOutput).split("\n")) {
    const i = line.indexOf("=");
    // `-r NAME`(제거 표시) 줄은 '='가 없어 자연히 걸러진다 — 그런 변수는 전역에 없는 것이니 심지 않는 게 맞다.
    if (i > 0) seen.set(line.slice(0, i), line.slice(i + 1));
  }
  const out = [];
  for (const [name, want] of [["LIVELY_GATEWAY_URL", normalizeGw(gw)], ["LIVELY_TOKEN", tok]]) {
    if (!seen.has(name)) continue;                                         // 안전선 ③ — 없던 변수는 안 심는다
    if (seen.get(name) === want) continue;                                 // 이미 맞으면 안 친다(멱등)
    out.push([name, want]);
  }
  return out;
}

// ── 노드 tmux 세대 소켓 (#4931) — 노드가 새 세션을 띄우는 판별 전용 서버들(`tmux -L lively-mux-<판>`). ──
//  기본 소켓만 보는 CLI 자리(로그인 뒤 전역 env 교정 · reclaim 의 «작업 중 세션» 보호)가 이 서버들을 빠뜨리면, 거기 사는 세션의
//  env 가 옛 신원으로 남거나 빌드 중인 폴더의 파생물이 지워진다.
//  ⚠ 소켓 폴더 규칙은 src/node/mux-install.ts `muxSocketDir` 와 같다(tmux 자신의 규칙 — TMUX_TMPDIR 가 실제로 있으면 그것, 아니면
//   /tmp 의 실경로). 키트는 src 를 import 할 수 없어 한 벌 더 둔다 — 두 벌이 같은 답을 내는지는 kit/cli/mux-sockets.test.mjs 가 잰다.
/** (테스트 seam) 그 폴더의 우리 세대 소켓 이름들(이름순). 윈도우·폴더 없음은 빈 목록. */
export function livelyMuxSockets(env = process.env, uid = typeof process.getuid === "function" ? process.getuid() : 0) {
  if (WIN) return [];
  const real = (p) => { try { return realpathSync(p); } catch { return null; } };
  const base = (env.TMUX_TMPDIR ? real(env.TMUX_TMPDIR) : null) ?? real("/tmp") ?? "/tmp";
  try {
    return readdirSync(join(base, `tmux-${uid}`), { withFileTypes: true })
      .filter((e) => e.name.startsWith("lively-mux-") && e.isSocket()).map((e) => e.name).sort();
  } catch { return []; }
}
/** 이 PC 의 tmux 서버들에 말할 argv 접두 — 기본 소켓(플래그 없음) + 세대 소켓마다 `-L`. PATH 에 tmux 가 없으면 고정판으로 말한다. */
function tmuxServersCli() {
  if (WIN) return { bin: null, servers: [] };
  let bin = has("tmux") ? "tmux" : null;
  if (!bin) {
    try {
      const dir = join(HOME, ".lively", "bin");
      const pins = readdirSync(dir).filter((n) => /^tmux-[A-Za-z0-9._-]+$/.test(n)).sort().reverse();
      bin = pins.map((n) => join(dir, n, "tmux")).find((p) => existsSync(p)) || null;
    } catch { /* 없음 */ }
  }
  return { bin, servers: [[], ...livelyMuxSockets().map((s) => ["-L", s])] };
}

function syncTmuxGlobalEnv(gw, tok) {
  if (WIN) return;
  try {
    const { bin, servers } = tmuxServersCli();
    if (!bin) return;
    const fixed = new Set();
    //  #4931 — 기본 소켓만이 아니라 노드의 세대 서버마다 같은 규칙으로(안전선 셋은 서버마다 그대로).
    for (const flags of servers) {
      const cur = run(bin, [...flags, "show-environment", "-g"], { quiet: true, allowFail: true });
      if (cur.code !== 0) continue;                                        // 안전선 ② (서버 없음 — 새로 띄우지 않는다)
      const plan = planTmuxGlobalEnvFix({
        showOutput: cur.out, gw, tok,
        sessionId: process.env.LIVELY_SESSION_ID, normalizeGw: normGw,
        homeRedirected: !!process.env.LIVELY_HOME,
      });
      for (const [name, want] of plan) {
        const r = run(bin, [...flags, "set-environment", "-g", name, want], { quiet: true, allowFail: true });
        if (r.code === 0) fixed.add(name);
      }
    }
    // 값은 안 찍는다 — 토큰이 섞여 있다. 무엇을 고쳤는지와 '새 pane 부터'라는 한계만 말한다.
    if (fixed.size) info(`tmux 전역 env 를 새 로그인으로 맞췄습니다(${[...fixed].join(" · ")}) — 지금부터 여는 창에 적용됩니다.`);
  } catch { /* 로그인은 이것 때문에 실패하지 않는다 */ }
}

// 로그인 성공 뒤 마무리 — 신원의 **사본**을 새 토큰에 맞춘다(login 이 install 을 대신하진 않는다).
//  ⚠ 여기서 `process.env.LIVELY_TOKEN` 을 덮지 **않는다**: 그러면 뒤이어 도는 registerClaudeMcp 의
//   org 서버 루프가 `process.env[s.auth_env]` 로 그 값을 집어, 관리자가 지정한 임의 URL 의 Authorization
//   헤더로 **멤버 개인 게이트웨이 토큰**을 구울 수 있다(auth_env 는 org MCP 서버 경로에서 화이트리스트
//   강제가 없다 — allowed_auth_envs 는 org_tool 전용, dynamic-tools.ts:115). 필요 없기도 하다: token() 이
//   파일 우선이고 로그인이 방금 파일을 썼으므로 같은 프로세스의 후속 호출은 이미 새 토큰을 본다.
async function afterLogin(gw, tok) {
  // .claude.json 의 lively 항목은 **토큰의 사본**이고 방금 로그인이 그걸 무효화했다 → 여기서 다시 굽는다.
  //  없으면: 사용자가 로그인만 하고 멈췄을 때(bootstrap.sh·웹 안내가 그렇게 시킨다) MCP 는 옛 신원으로 남는다.
  registerClaudeMcp(); // claude 미설치 판정·안내 포함. (#247 — 구명 registerLivelyMcp 잔재 호출이 여기서 크래시했다)
  // tmux 서버 전역 env 는 **고칠 수 있다** — 아래 '이 셸은 못 고친다'의 유일한 예외라 먼저 친다(#3728).
  syncTmuxGlobalEnv(gw, tok);
  // codex 는 기본이 stdio 프록시 등록이라(setup/user-install.mjs) 재등록할 게 없다 — 프록시도 파일을 읽는다.
  //  대신 **이 셸의 env 는 우리가 못 고친다**(자식이 부모 셸을 못 바꾼다) → 조용히 두지 말고 사실대로 알린다.
  //  ⚠ 영향 표면은 하네스가 아니라 **이 셸의 env 를 물려받아 그대로 쓰는 것**이다(#959) — codex 만 지목하던 종전
  //   문구는 틀렸다. 이 셸에서 바로 연 claude·codex 의 훅·MCP 는 파일을 읽어 멀쩡하고, 옛 값을 쓰는 건 둘이다:
  //   ① env 로 토큰을 읽는 도구(http 직결 codex 의 bearer_token_env_var 등) ② 이 셸에서 띄운 노드·tmux 가 여는 창 —
  //   라이블리가 띄운 창의 훅은 env 를 그 세션 몫으로 믿는다(hooks/session-preload.mjs 의 우선순위 주석).
  if (ENV_TOKEN_AT_START && ENV_TOKEN_AT_START !== tok) {
    warn(`이 셸의 LIVELY_TOKEN 은 아직 이전 토큰입니다 — ${RELOAD_SHELL_HINT}. `
      + `그 전까지 이 셸에서 띄우는 노드·tmux 와 env 로 토큰을 읽는 도구는 이전 신원을 씁니다.`);
  }
  // ★ 노드도 지금 로그인한 곳으로 따라오게 한다(#2215). 종전엔 MCP 만 다시 굽고 노드는 그대로 뒀다 —
  //  그래서 워크스페이스를 옮겨도 그 PC 는 여전히 **이전 테넌트의 노드**였다(새 곳에선 세션이 안 열리고,
  //  옛 곳에는 계속 붙어 있는 조합). 게이트웨이가 그대로면 아무 일도 하지 않는다.
  try {
    const { nodeCommands } = await import(new URL("./cmd-node.mjs", import.meta.url));
    await nodeCommands(cliCtx()).nodeRebindForGateway(gw);
  } catch (e) {
    //  새 PC 의 첫 `setup` 은 키트를 깔기 **전에** 로그인한다 — 부트스트랩은 lively.mjs 만 놓으므로 cmd-node.mjs 가 아직 없고,
    //  등록된 노드(node-agent.env)도 없어 옮길 것이 없다. 그 경우까지 경고하면 처음 설치마다 앱에 노란 경고가 뜬다(2026-10-23 실측).
    if (e?.code === "ERR_MODULE_NOT_FOUND" && !existsSync(join(LIVELY, "node-agent.env"))) return;
    warn(`노드를 새 게이트웨이로 옮기지 못했습니다 — ${e.message}`);
    info("그 PC 에서 `lively node --daemon` 을 다시 실행하면 지금 로그인한 곳으로 등록됩니다.");
  }
}

// 공용 설치 파일은 원래 자리에 둔다. 노드와 로그인 정보만 선택한 연결의 디렉터리를 쓴다.
const linkHash = value => crypto.createHash("sha256").update(value).digest("hex").slice(0, 24);
function useLink(link, root) {
  LIVELY = link.lively;
  process.env.LIVELY_MACHINE_HOME = dirname(root);
  process.env.LIVELY_HOME = dirname(LIVELY);
  if (link.original) delete process.env.LIVELY_LINK_KEY;
  else process.env.LIVELY_LINK_KEY = link.id;
  process.env.LIVELY_WORKSPACE = link.id;
}
function checkLoginTarget(gw) {
  const current = normGw(readLively("gateway-url"));
  if (current && current !== normGw(gw) && (existsSync(join(LIVELY, "node-agent.env")) ||
      existsSync(join(LIVELY, "workspace-links", "index.json"))))
    die("기존 연결이 유지됩니다. 데스크톱 앱에서 내 컴퓨터를 열고 이 PC를 추가로 연결해 주세요.", 2);
}
async function addWorkspace(opts) {
  const rs = await loadRecordScope();
  if (!rs.saveWorkspaceLinks) die("라이블리 도구를 먼저 업데이트해 주세요.", 2);
  const root = rs.machineDir();
  const gw = normGw(opts.gateway);
  const tok = ENV_TOKEN_AT_START;
  if (!gw || !tok || !opts.useEnvToken || opts.token || opts.cloud) die("워크스페이스 로그인이 필요합니다.", 2);
  const me = await validateAndStore(gw, tok, { store: false });
  const email = String(me.email || "").trim().toLowerCase();
  if (!email || email !== String(process.env.LIVELY_LINK_ACCOUNT || "").trim().toLowerCase())
    die("앱 계정과 워크스페이스의 계정이 일치하는지 확인해 주세요.", 2);
  const account = linkHash(email);
  let links = rs.workspaceLinks(root) || [];
  const old = normGw(readLively("gateway-url"));
  const make = (gateway, name, original) => {
    const id = linkHash(account + "\n" + gateway);
    return { id, name: name || new URL(gateway).hostname.split(".")[0], gateway, original, active: true,
      lively: original ? root : rs.linkDir(root, id) };
  };
  const replaceAccount = links.length && !links.some(l => l.active) && links[0].account !== account;
  if (replaceAccount) links = [];  // 새 계정에는 예전 홈·세션·폴더 선택을 넘기지 않는다.
  if (!links.length && old && old !== gw && !readLively("token") && readLively("node-agent.env"))
    die("기존 연결의 계정을 먼저 확인해 주세요.", 2);
  if (!links.length && old && old !== gw && readLively("token")) {
    const owner = await validateAndStore(old, readLively("token"), { store: false });
    if (String(owner.email || "").trim().toLowerCase() !== email)
      die("다른 계정으로 연결한 PC입니다. 기존 계정에서 로그아웃한 뒤 다시 시도해 주세요.", 2);
    const agentGateway = readLively("node-agent.env").match(/^LIVELY_GATEWAY_URL=(.+)$/m)?.[1];
    if (agentGateway && normGw(agentGateway) !== old) die("먼저 기존 노드의 연결 정보를 확인해 주세요.", 2);
    links.push(make(old, readLively("workspace-name"), true));
  }
  if (links.some(l => l.account && l.account !== account))
    die("이 컴퓨터에 다른 계정이 연결되어 있습니다. 먼저 로그아웃해 주세요.", 2);
  const name = String(process.env.LIVELY_LINK_NAME || "").replace(/[\r\n]/g, " ").slice(0, 120);
  const link = links.find(l => l.gateway === gw) || make(gw, name, !links.length && !replaceAccount);
  if (!links.includes(link)) links.push(link);
  if (name) link.name = name;
  link.active = true;
  useLink(link, root);
  writeLively("gateway-url", gw);
  writeLively("token", tok);
  writeLively("workspace-name", link.name);
  if (links.length > 1 || !link.original) {
    rs.saveWorkspaceLinks(root, account, links);
    await rs.syncScopeSettings({ lively: LIVELY, gw, token: tok, send: fetch });
  } else await afterLogin(gw, tok);
  ok("이 PC를 «" + link.name + "»에 연결했습니다.");
}

function workspaceArgs(argv) {
  const args = argv.slice();
  const i = args.indexOf("--ws");
  if (i < 0 || (args.includes("--") && args.indexOf("--") < i)) return { args, ws: "" };
  const ws = args[i + 1]?.trim();
  if (!ws || ws.startsWith("-") || args.indexOf("--ws", i + 1) >= 0) die("--ws 뒤에 워크스페이스 이름을 하나만 입력해 주세요.", 2);
  args.splice(i, 2);
  return { args, ws };
}
function chooseMessage(route) {
  const choices = route.choices.map(l => l.name + " (" + l.slug + ")").join(", ");
  if (route.reason === "fixed") return "이 세션은 이미 다른 곳에 연결돼 있습니다. 새 세션을 열어 주세요.";
  if (route.reason === "unknown_settings") return "워크스페이스의 폴더 설정을 확인할 수 없어 라이블리가 꺼져 있습니다.";
  return choices ? "워크스페이스를 선택해 주세요. " + choices + "\n--ws 뒤에 이름이나 주소를 입력하세요."
    : "이 폴더에서 쓸 수 있는 연결이 없습니다. 내 컴퓨터에서 연결과 작업 폴더를 확인해 주세요.";
}
async function selectWorkspace(cmd, ws, argv) {
  argv = argv.filter(v => v !== "--json-events");
  const root = join(process.env.LIVELY_MACHINE_HOME || HOME, ".lively");
  const target = normGw(process.env.LIVELY_TARGET_GATEWAY);
  if (!existsSync(join(root, "workspace-links", "index.json"))) {
    if (ws || (target && target !== normGw(readLively("gateway-url")))) {
      const gw = normGw(readLively("gateway-url"));
      if (!gw || ![gw, new URL(gw).hostname.split(".")[0], readLively("workspace-name")].includes(ws || target))
        die("이 PC에 연결된 워크스페이스를 선택해 주세요.", 2);
    }
    return;
  }
  const rs = await loadRecordScope();
  const links = rs.workspaceLinks(root);
  const query = ws || target;
  // MCP는 세션 시작 훅과 동시에 뜰 수 있다. 도구를 실제 요청할 때 프록시가 다시 판정한다.
  if (cmd === "mcp" || cmd === "mcp-local") return;
  if (cmd === "workspace" && !query) {
    if (argv.includes("switch")) die("연결은 유지됩니다. 실행할 때 --ws 뒤에 워크스페이스 이름을 지정해 주세요.", 2);
    for (const l of links.filter(x => x.active)) say(l.name + " · " + l.gateway);
    return true;
  }
  if (cmd === "logout" && !query) {
    // 한 계정의 로그아웃은 모든 연결에 적용한다. 각 프로세스가 자기 서비스 하나만 정리한다.
    for (const l of links.filter(x => x.active)) {
      const r = spawnSync(process.execPath, [process.argv[1], "logout", "--ws", l.id], {
        env: { ...process.env, LIVELY_HOME: dirname(root), LIVELY_TARGET_GATEWAY: "", LIVELY_WORKSPACE: "" }, stdio: "inherit" });
      if (r.status !== 0) die("일부 연결을 해제하지 못했습니다. 내 컴퓨터에서 상태를 확인해 주세요.");
    }
    return true;
  }
  if (["help","version","install","update","upgrade","login","setup","doctor","uninstall","remove"].includes(cmd)) return;
  if (cmd === "status" && !query && !shellSessionId() && !process.env.LIVELY_SESSION_ID) return;
  if (["on","off","readonly","mode"].includes(cmd)) {
    if (!process.env.LIVELY_SESSION_ID) LIVELY = root;
    if (cmd === "on" && ["incognito","readonly"].includes(rs.envMode(process.env))) die("처음 열 때 정한 기록 모드는 바꿀 수 없습니다. 새 세션을 열어 주세요.", 2);
    if (cmd === "on") {
      const opts = switchArgs(argv.slice(argv.indexOf("on")+1));
      const dir = opts.path ? resolve(opts.path) : sessionFolderOf(rs);
      const sid = switchSession(rs, opts);
      const route = await rs.prepareWorkspace({ dir, sid, requested: query, preview: true, send: fetch });
      if (!route.inScope) die(chooseMessage(route), 2);
      if (opts.remember) {
        rs.rememberWorkspace(root, dir, route.link.id);
        ok(dir + "에서 새로 여는 세션은 «" + route.link.name + "»에 연결됩니다.");
        return true;
      }
      if (!sid || !rs.workspaceRoute({ sid, dir })?.inScope) {
        say("이전 대화는 전송하지 않습니다. 새 세션에서 한 번만 사용하려면 다음 명령을 실행하세요.\nlively run --ws " + route.link.id + (inCodexSession() ? " --harness codex" : ""));
        return true;
      }
    }
    if (cmd === "off" && argv.includes("--remember")) {
      const opts = switchArgs(argv.slice(argv.indexOf("off")+1));
      if (opts.session) die("세션을 끄려면 --remember를 빼 주세요.", 2);
      rs.rememberWorkspace(root, opts.path ? resolve(opts.path) : sessionFolderOf(rs), "off");
      ok("이 폴더와 하위 폴더에서 새로 시작하는 세션은 기록하지 않습니다.");
      return true;
    }
    return;
  }
  const projectRun = cmd === "run" && /^\d+$/.test(extractMode(argv.slice(argv.indexOf("run")+1), "normal").rest[0] || "");
  const direct = projectRun || ["node","work-root","scope","status","logout"].includes(cmd);
  const link = direct && query ? rs.workspaceByName(links, query) : null;
  const options = { requested: query || process.env.LIVELY_WORKSPACE, preview: cmd === "run" || !shellSessionId() };
  const route = link ? { inScope: true, link } : options.preview
    ? await rs.prepareWorkspace({ ...options, send: fetch }) : rs.workspaceRoute(options);
  if (!route.inScope || (direct && query && !link)) die(chooseMessage(route), 2);
  useLink(route.link, root);
  if (normGw(readLively("gateway-url")) !== route.link.gateway || !readLively("token")) die("워크스페이스에 다시 로그인해 주세요.", 2);
  if (cmd === "logout") {
    await cmdLogout();
    route.link.active = false;
    rs.saveWorkspaceLinks(root, links[0].account, links);
    return true;
  }
}

async function cmdLogin(opts) {
  if (process.env.LIVELY_LINK_ADD === "1") return addWorkspace(opts);
  if (existsSync(join(process.env.LIVELY_MACHINE_HOME || HOME, ".lively", "workspace-links", "index.json")))
    die("여러 곳에 연결된 PC입니다. 데스크톱 앱에서 이 워크스페이스의 연결을 관리해 주세요.", 2);

  // #2044 — 클라우드 경로: 주소를 **받지 않고** 알아낸다. 승인 한 번으로 주소·자격이 함께 온다.
  if (opts.cloud) {
    const r = await cloudLogin(opts.cloud);
    checkLoginTarget(r.gateway);
    const me = await validateAndStore(r.gateway, r.token);
    say(dim(`  워크스페이스: ${bold(r.workspace || r.gateway)}`));
    await afterLogin(r.gateway, r.token);
    return me;
  }
  if (opts.gateway) checkLoginTarget(opts.gateway);
  const gw = opts.gateway ? normGw(opts.gateway) : gateway();
  if (!gw) die("게이트웨이 주소가 없습니다 — `lively login --gateway https://<주소>` 로 지정하세요.");
  const isInteractive = interactive();

  //  --use-env-token(#5650) — 토큰은 env 로만 받는다. argv 의 토큰과 섞이면 어느 쪽을 쓴 건지 앱도 사람도 모른다 → 거절.
  if (opts.useEnvToken) {
    if (opts.token) die("--use-env-token 과 --token 은 함께 쓸 수 없습니다. 토큰은 LIVELY_TOKEN 환경변수로만 넘기세요.", 2);
    if (!String(process.env.LIVELY_TOKEN || "").trim()) die("--use-env-token 을 줬지만 LIVELY_TOKEN 환경변수가 비어 있습니다. 토큰을 LIVELY_TOKEN 에 담아 다시 실행하세요.", 2);
  }
  // ① 탈출구(CI·프로비저닝) — 판정은 loginEscapeToken 의 분기표 참조.
  const escape = loginEscapeToken({
    flagToken: opts.token, envToken: process.env.LIVELY_TOKEN, fileToken: readLively("token"), isInteractive, useEnvToken: !!opts.useEnvToken,
  });
  if (escape) { const me = await validateAndStore(gw, escape); await afterLogin(gw, escape); return me; }

  // ② 비대화형(TTY 없음)인데 토큰도 없음 → 명확 안내.
  if (!isInteractive) die("비대화형 환경입니다 — `lively login --token <토큰>` 또는 LIVELY_TOKEN 환경변수를 쓰세요.");

  // ③ 대화형인데 env 토큰이 파일과 다르다 = 사람이 일부러 넣었을 수 있다 → 무시한다는 걸 알린다(조용히 버리지 않는다).
  //   같으면(= rc 수화, 키트 사용자의 정상 상태) 할 말이 없으니 침묵한다.
  if (ENV_TOKEN_AT_START && ENV_TOKEN_AT_START !== readLively("token")) {
    info('환경변수 LIVELY_TOKEN 은 쓰지 않고 브라우저 로그인으로 진행합니다 — 그 토큰을 쓰려면 `lively login --token "$LIVELY_TOKEN"`.');
  }

  // ④ 기본: 브라우저 디바이스 흐름. 서버가 모르면(구 서버·롤백) 토큰 가림입력으로 폴백.
  const dev = await deviceLogin(gw);
  if (dev === "unsupported") {
    info("이 게이트웨이는 브라우저 로그인을 아직 지원하지 않습니다 — 토큰 입력으로 진행합니다.");
    return loginWithPastedToken(gw);
  }
  // ⑤ 저장 전 신원 확인(역방향 피싱 방어, R2-F1) — 불변 email 로. 확인 통과 후에만 저장.
  const me = await validateAndStore(gw, dev.token, { store: false });
  const who = me?.email || me?.id || "구성원";
  say("");
  const yes = await askYesNo(`  ${bold(who)} 로 로그인됩니다. 계속할까요?`, true);
  if (!yes) die("이 로그인은 당신이 시작한 게 아닐 수 있습니다 — 저장을 취소했습니다.", 1);
  writeLively("token", dev.token);
  writeLively("gateway-url", gw);
  ok(`${bold(who)} 님으로 로그인됐습니다. (토큰 저장: ~/.lively/token)`);
  await afterLogin(gw, dev.token);
  return me;
}

async function cmdLogout() {
  const p = join(LIVELY, "token");
  if (!existsSync(p)) { info("이미 로그아웃 상태입니다(저장된 토큰 없음)."); return; }
  // ★ 노드부터 끊는다(#2215) — **토큰을 지우기 전에.** 서버에 토큰 회수를 치려면 그 토큰이 아직 있어야 한다.
  //  종전엔 이 함수가 파일 하나만 지웠고, 그래서 로그아웃한 PC 가 **옛 테넌트에 계속 붙어 세션을 서빙했다**
  //  (노드 토큰은 로그인 토큰과 별개라 무관하게 유효하다). 네트워크가 없어도 로그아웃은 끝난다 — nodeUnbind 머리말.
  try {
    const { nodeCommands } = await import(new URL("./cmd-node.mjs", import.meta.url));
    await nodeCommands(cliCtx()).nodeUnbind();
  } catch (e) {
    warn(`노드 정리 중 문제가 있었습니다 — ${e.message}`);
    info("로그아웃은 계속합니다. 그 PC 의 노드는 `lively node stop` 으로 멈출 수 있습니다.");
  }
  rmSync(p, { force: true });
  ok("토큰을 지웠습니다 (~/.lively/token).");
  // 파일만 지울 수 있다 — 이 셸의 env 는 자식이 못 고친다. 남아 있으면 token() 이 env 로 폴백해
  //  `lively status` 가 계속 '인증됨' 을 보인다 → 조용히 두지 말고 사실대로 말한다(#916 계열).
  if (ENV_TOKEN_AT_START) warn("이 셸의 LIVELY_TOKEN 은 아직 남아 있습니다 — 새 터미널을 열거나 `unset LIVELY_TOKEN` 하세요.");
  info("설치 파일은 그대로입니다 — 완전 제거는 `lively uninstall`.");
  info("claude 에 등록된 MCP 항목은 남아 있습니다 — 지우려면 `claude mcp remove lively`.");
}

/**
 * `lively workspace` — 지금 이 PC 가 **어느 워크스페이스에 매여 있나**, 그리고 전환(#2215).
 *
 * 왜 이 명령이 필요한가: 계정 하나가 여러 워크스페이스에 속하는데(1:N), 이 PC 의 로컬 상태는 **한 벌**이다
 *  (`~/.lively/{gateway-url,token}` + `node-agent.env` + 하네스 MCP 등록). 그 셋이 서로 다른 곳을 가리켜도
 *  종전엔 아무도 그걸 말해 주지 않았다 — 웹에서 워크스페이스를 바꿔도 로컬은 따라가지 않으므로
 *  "새 워크스페이스에선 세션이 안 열리고 옛 워크스페이스에는 계속 붙어 있는" 상태가 조용히 생긴다.
 *  그래서 이 화면의 요지는 목록이 아니라 **어긋남을 보이는 것**이다.
 *
 * 전환은 새 API 를 만들지 않는다 — 클라우드 로그인을 다시 타면 CP 승인 화면이 워크스페이스를 고르게 하고,
 *  `afterLogin` 이 노드·MCP 를 그 워크스페이스로 따라오게 한다. 즉 **전환 = 다시 로그인**이 정본 경로다.
 */
async function cmdWorkspace(rest) {
  const sub = String(rest[0] || "").trim();
  if (sub === "switch") {
    say(dim("· 워크스페이스 전환 = 다시 로그인입니다 — 승인 화면에서 옮겨 갈 워크스페이스를 고르세요."));
    say(dim("  (이 PC 의 노드·MCP 도 고른 워크스페이스로 따라갑니다.)\n"));
    return cmdLogin({ cloud: true });
  }
  if (sub && sub !== "status") die(`알 수 없는 하위 명령입니다: ${sub} — \`lively workspace\` 또는 \`lively workspace switch\``, 2);

  const gw = gateway();
  if (!gw) { info("로그인돼 있지 않습니다 — `lively login --cloud` 로 시작하세요."); return; }
  say(`\n${bold("이 PC 가 매여 있는 곳")}`);

  // 워크스페이스 이름은 게이트웨이가 안다(org 프로필). 못 읽어도 주소는 보여준다 — 조회 실패로 화면을 비우지 않는다.
  let orgName = null;
  try { orgName = (await api("/api/ui/me/whoami"))?.org?.name ?? null; } catch { /* 주소만으로도 쓸모 있다 */ }
  say(`  워크스페이스  ${bold(orgName || "(이름을 못 읽음)")}  ${dim(normGw(gw))}`);

  // 노드·MCP 가 **같은 곳을 보고 있나** — 이 명령의 존재 이유.
  const { nodeCommands, nodeStatus } = await import(new URL("./cmd-node.mjs", import.meta.url));
  nodeCommands(cliCtx());   // (#6252) 노드 모듈에 이 CLI 의 호스트 효과를 넘긴다 — 안 넘기면 «도는가» 를 못 잰다(gatherStatus 주석)
  const st = nodeStatus();
  const nodeGw = st.registered ? normGw(st.gateway || "") : null;
  const nodeState = !st.registered ? dim("등록 없음")
    : st.running === true ? green("실행 중") : st.running === false ? yellow("멈춤") : dim("상태 모름");
  say(`  이 PC 노드    ${st.registered ? bold(st.id || "(이름 없음)") : dim("(없음)")}  ${nodeState}${nodeGw ? `  ${dim(nodeGw)}` : ""}`);

  const mismatch = nodeGw && nodeGw !== normGw(gw);
  if (mismatch) {
    warn("노드가 지금 로그인한 워크스페이스와 다른 곳에 매여 있습니다.");
    say(dim("   그 상태에서는 이 워크스페이스에서 그 PC 로 세션을 열 수 없고, 옛 워크스페이스에는 계속 붙어 있습니다."));
    say(`   ${bold("lively node --daemon")} ${dim("을 실행하면 지금 로그인한 곳으로 다시 등록됩니다.")}`);
  } else if (st.registered) {
    ok("노드가 이 워크스페이스에 매여 있습니다.");
  }
  say(dim(`\n  다른 워크스페이스로: ${bold("lively workspace switch")}`));
}

// `--harness <id>` = 「내가 쓸 AI」. 사람이 고른 값을 앱이 그대로 실어 보내는 자리다(#2255).
//  없으면 어떤 AI 도구도 깔지 않는다(#6220 — 종전엔 하네스가 하나도 없을 때 claude 를 제안했다. installTarget 머리말).
//  LIVELY_INSTALL_HARNESS 는 **부트스트랩 한 줄**이 값을 실어 보내는 통로다(`curl … | LIVELY_INSTALL_HARNESS=grok sh`).
//   기존 LIVELY_HARNESS 를 재사용하지 않는 이유: 그건 「지금 도는 하네스가 누구냐」(resolveHarness)라 뜻이 다르고,
//   설치기 자식들이 그걸 자기 신원으로 읽는다 — 두 뜻을 한 이름에 얹으면 조용히 엉킨다.
//  #5650 — 쉼표 목록(`--harness claude,codex,cursor`)이면 없는 것을 차례로 깐다. `--yes` 는 도구마다의 설치 질문을 건너뛰고,
//   `--only` 는 고른 것만 배선한다(데스크톱 앱이 `--harness … --only --yes --json-events` 로 부른다). 도구 하나의 설치 실패는
//   설치 전체를 실패시키지 않는다 — 앱은 `harness-install:<id>` step 으로 도구마다 결과를 읽는다.
const cmdInstall = (o = {}) => syncKit({
  label: "라이블리 설치", offerHarness: true,
  want: o.harness || process.env.LIVELY_INSTALL_HARNESS || "",
  yes: !!o.yes, only: !!o.only,
});

async function cmdUpdate(opts) {
  if (opts.check) {
    const st = await gatherStatus();
    if (!st.gateway.reachable) die(`게이트웨이에 닿지 못했습니다 — ${st.gateway.error || "원인 불명"}`);
    if (!st.kit.remote) { info("게이트웨이가 키트 버전을 알려주지 않습니다(구버전 게이트웨이)."); return; }
    if (st.kit.current) ok(`이미 최신입니다 (${st.kit.local}).`);
    else {
      warn(`업데이트가 있습니다: ${st.kit.local || "(미설치)"} → ${st.kit.remote}`);
      say(dim("  적용: ") + bold("lively update"));
    }
    return;
  }
  await syncKit({ label: "라이블리 업데이트", offerHarness: false });
}

const uninstallArgs = (o) => [
  "--allow-host-effects",
  ...(o.dryRun ? ["--dry-run"] : []), ...(o.purge ? ["--purge"] : []), ...(o.yes ? ["--yes"] : []),
  ...(o.harness ? ["--harness", o.harness] : []),
];

async function cmdUninstall(opts) {
  // 제거기도 **설치와 같은 세대**를 쓴다 — 센티넬 리터럴이 짝이 맞아야 완전복구가 성립한다(#744).
  //  로그아웃/오프라인이면 설치 때 함께 심어 둔 로컬 사본(~/.lively/lib)으로 폴백한다(제거는 언제나 가능해야 한다).
  if (token() && gateway()) {
    let bundle = null;
    try { bundle = await downloadBundle(); }
    catch (e) { warn(`번들을 못 받아 로컬 제거기로 진행합니다 (${e.message})`); }
    if (bundle) {
      try {
        const un = join(bundle.root, "setup", "user-uninstall.mjs");
        if (existsSync(un)) { run(process.execPath, [un, ...uninstallArgs(opts)]); return; }
        warn("번들에 제거기가 없습니다(구버전 게이트웨이) — 로컬 제거기로 진행합니다.");
      } finally { rmSync(bundle.dir, { recursive: true, force: true }); }
    }
  }
  const local = join(LIVELY, "lib", "user-uninstall.mjs");
  if (!existsSync(local)) die("제거기를 찾지 못했습니다 — `lively login` 후 다시 시도하세요.");
  run(process.execPath, [local, ...uninstallArgs(opts)]);
}

// 상태 수집 — status 와 doctor 가 공유. 네트워크 실패는 예외가 아니라 **값**으로 담는다(진단이 목적이라 죽으면 안 된다).
async function gatherStatus() {
  const gw = gateway(), tok = token();
  const st = {
    workspace: readLively("workspace-name") || null,
    recordScope: await recordScopeState(),   // 파일만 읽는다 — 네트워크가 죽어도 값이 나온다(아래 이른 return 앞이어야 한다)
    cli: CLI_VERSION,
    caps: CLI_CAPS,   // 이 CLI 가 아는 계약(#5650) — 앱이 보고 경로를 고른다. 구 CLI 엔 이 칸이 없다
    gateway: { url: gw || null, reachable: false, error: null },
    account: { authenticated: false, id: null, name: null },
    kit: { local: readLively("kit-version") || null, remote: null, current: false, autoUpdate: null },
    harness: {
      // mcp = 등록됐나(정적) · mcpConnected = 지금 실제로 붙나(동적, 모르면 null — 아는 척하지 않는다)
      // assets = 조직 자산이 이 머신에 실제로 깔렸나 { local, server } (#1475 — 아래 주석 참조)
      claude: { installed: has("claude"), wired: false, mcp: false, mcpConnected: null, mcpMissing: null, assets: null },
      // configOk = codex 가 config.toml 을 **실제로 읽을 수 있나**. 이 축이 없어서 2026-08-04 윈도우 사고 때
      //  status 가 "✓ 배선"이라고 거짓 보고했다 — 파일에 우리 센티넬은 있는데 codex 는 파싱 실패로 아예 안 떴다.
      //  (한 줄의 문법 오류가 파일 전체를 무효화하는 게 TOML 이라, '우리 블록이 있다'는 '동작한다'가 아니다.)
      codex: { installed: has("codex"), wired: false, mcp: null, mcpConnected: null, configOk: null, transport: null, assets: null },
      // opencode 도 codex 와 같은 깊이로 본다 — 설정에 **알 수 없는 top-level 키가 있으면 아예 안 뜨므로**
      //  ('배선됨'과 '동작함'이 다른 구조가 codex 와 같다) configOk 축을 함께 둔다.
      //  mcp 초기값이 null 인 것도 codex 와 같은 이유다: 설정을 **못 읽었을 때**(주석 든 .jsonc 등)를
      //  '미등록'으로 단정하면 "lively update" 헛다리 조치를 부른다. 모르면 물음표로 적는다.
      opencode: { installed: has("opencode"), wired: false, mcp: null, mcpConnected: null, configOk: null, transport: null, assets: null },
      // antigravity(#1689) — 설치 판정은 **agy** 바이너리다. configOk = 우리 플러그인 JSON(hooks/mcp_config)이
      //  파싱되는가(깨진 파일은 fail-open 이라 세션은 살지만 그 기능만 조용히 빠진다 — 그걸 여기서 드러낸다).
      antigravity: { installed: has("agy"), wired: false, mcp: null, mcpConnected: null, configOk: null, transport: null, assets: null },
      // grok(#1701) — configOk = 우리 훅 배선 파일(lively-grok.json)이 JSON 으로 파싱되는가. grok 은 깨진 훅
      //  파일을 **조용히 건너뛰므로**(fail-open) 깨짐 = 우리 훅이 통째로 소리 없이 빠진 상태 — 그걸 여기서 드러낸다.
      grok: { installed: has("grok"), wired: false, mcp: null, mcpConnected: null, configOk: null, transport: null, assets: null },
      // cursor(#4927) — 설치 = CLI(cursor-agent) **또는** ~/.cursor·~/.cursor-server(cursorPresent — IDE 만 쓰는 사람은 PATH 에
      //  CLI 가 없다). configOk = Cursor 가 ~/.cursor/hooks.json 을 받아 주는 형태인가 — 한 군데만 어긋나도 **사용자 훅까지 파일
      //  전체**를 버린다(번들 실측).
      cursor: { installed: has("cursor-agent") || cursorPresent(), wired: false, mcp: null, mcpConnected: null, configOk: null, transport: null, assets: null },
    },
    hooks: { installed: 0, expected: REQUIRED_HOOKS.length },
    // 노드 축(#1541 T4) — 데스크톱 앱이 폴링한다. 부트스트랩 직후엔 cmd-node.mjs 가 아직 없을 수 있으므로
    //  (그 시점의 lively.mjs 는 단독 파일이다) 못 읽으면 null 로 둔다 — '없음' 과 '모름' 을 섞지 않는다.
    node: null,
  };
  try {
    const { nodeCommands, nodeStatus, nodeConnectedFrom, nodeSleepInfoFrom, nodeSelfFrom } = await import(new URL("./cmd-node.mjs", import.meta.url));
    //  (#6252) 노드 모듈의 호스트 효과는 기본이 «막힘»이다(cmd-node.mjs createHostEffects() — 제품 진입점이 넘겨야 열린다).
    //   `lively node` 처럼 이 CLI 의 것을 넘겨야 프로세스(pgrep · PowerShell) · 작업 스케줄러를 잰다. 안 넘기면 잴 때마다 막혀
    //   «도는가» 가 늘 모름(null), 윈도우 «상시화» 가 늘 거짓(false)이었다 — 2026-08-24 #320 부터. 데스크톱 e2e N3 가 찾았다.
    if (typeof nodeCommands === "function") nodeCommands(cliCtx());
    if (typeof nodeStatus === "function") st.node = nodeStatus();
    // '붙어 있는가' 축(#1541) — 프로세스가 돌아도 게이트웨이엔 오프라인일 수 있다(절전 뒤 좀비, 실측 3시간·나흘).
    //  게이트웨이에 못 물으면 null(모름) — false 로 눕히면 정상 노드를 '끊김' 이라 거짓말한다.
    if (st.node?.registered && st.node.id && token() && gateway() && typeof nodeConnectedFrom === "function") {
      try {
        const payload = await api("/api/ui/nodes", { timeoutMs: 5000 });
        st.node.connected = nodeConnectedFrom(payload, st.node.id);
        // #2592 — 게이트웨이가 판정한 self 를 그대로 나른다. 못 읽으면 null(모름) — 데스크톱은 확답일 때만 건너뛴다.
        if (typeof nodeSelfFrom === "function") st.node.selfBox = nodeSelfFrom(payload, st.node.id);
        // #1849 — "붙어 있나" 옆의 **왜 안 붙어 있나**. 서버가 만든 문구를 그대로 나른다(문구 출처 단일화).
        if (typeof nodeSleepInfoFrom === "function") st.node.sleep = nodeSleepInfoFrom(payload, st.node.id);
      } catch { st.node.connected = null; }
    }
  } catch { /* 모듈 없음(부트스트랩 직후) 또는 조회 실패 — node 는 null 로 남는다 */ }
  try {
    const s = readFileSync(join(CLAUDE_DIR, "settings.json"), "utf8");
    st.harness.claude.wired = s.includes(".lively/hooks/") || s.includes(".lively\\hooks\\");
  } catch { /* */ }
  try { st.harness.codex.wired = readFileSync(CODEX_CFG, "utf8").includes("lively-managed"); } catch { /* */ }
  try { st.hooks.installed = readdirSync(join(LIVELY, "hooks")).filter((f) => REQUIRED_HOOKS.includes(f)).length; } catch { /* */ }
  if (st.harness.claude.installed) {
    // ⚠ `claude mcp list` 는 등록된 MCP 서버를 **전부** 헬스체크(=연결)한다. lively(http) 서버가 게이트웨이에 못 붙으면
    //  (게이트웨이 미도달) 그 연결이 무한정 매달려 `lively status` 전체가 hang 된다 — #1043 실측: MCP_TIMEOUT 없으면
    //  10초+ 후에도 안 끝나 SIGKILL. MCP_TIMEOUT 으로 서버별 헬스체크를 bound 하면 다운 서버는 ~3s 뒤 ✘ 로 완료되고,
    //  spawnSync timeout 은 그마저 안 먹힐 때의 하드 백스톱이다.
    // #1431 — 그래서 `list`(전체) 대신 **`get lively`(우리 것 하나)** 를 쓴다. 실측(2026-08-03, 등록 서버 14개):
    //   · `mcp list` 4.78s = `lively status` 4.8s 의 **91%**. 그 비용은 **남의 서버 12개**(claude.ai 커넥터 8·npx·bun·
    //     linear·notion)를 깨우는 값이다 — 게이트웨이 자체는 0.09s 다. 우리 상태를 보려고 남의 커넥터를 다 깨울 이유가 없다.
    //   · `mcp get lively` 1.55s — 우리 서버만 헬스체크한다.
    //   · 게다가 종전 판정은 **이름 매칭**이라 헬스체크 결과를 버렸다: 죽은 서버도 출력에 이름은 남아
    //     (`lively: … - ✘ Failed to connect`) true 였다 → **끊김을 감지할 수 없었다**. `get` 은 `Status:` 줄로 답한다.
    const g = runClaude(["mcp", "get", "lively"], { allowFail: true, quiet: true, timeout: 8000, env: { MCP_TIMEOUT: "3000" } });
    const out = `${g.out}${g.err}`;
    if (/^\s*Scope:/m.test(out)) {
      st.harness.claude.mcp = true;                                        // 등록됨(스코프 무관 — user/project/local 다 잡힌다)
      st.harness.claude.mcpConnected = /^\s*Status:/m.test(out) ? /^\s*Status:\s*✔/m.test(out) : null;
    } else {
      // `mcp get` 을 모르는 구버전 claude 이거나, 정말 미등록. **구별할 필요가 없다** — 유저 설정 파일을 직접 읽으면
      //  등록 여부는 구버전에서도 정답이고, 미등록이면 어차피 false 다. 연결은 확인 못 했으니 null(모른다)로 둔다.
      st.harness.claude.mcp = claudeUserMcpRegistered("lively");
      st.harness.claude.mcpConnected = null;
    }
    // ★ `mcp get` 은 **이 프로세스의** CLAUDE_CONFIG_DIR 한 곳만 본다. 그래서 그것만으로는
    //  "웹터미널 세션(=프로필 dir)에서도 보이나" 를 답할 수 없다 — 기본 위치엔 있고 프로필엔 없는 상태가
    //  ✓ 로 표시되던 실기기 오진이 정확히 그 틈이었다. 대상 전부를 파일로 훑어 **빠진 곳을 이름으로** 남긴다.
    try {
      const cov = mcpCoverage("lively", mcpTargets(), claudeMcpEntryIn);
      st.harness.claude.mcpMissing = cov.missing;      // 빈 배열 = 전 대상 커버(세션에서도 보인다)
    } catch { st.harness.claude.mcpMissing = null; }    // 못 쟀으면 null — 아는 척하지 않는다
  }
  // codex 도 같은 깊이로 본다(#1475) — 종전엔 '설치·배선' 두 칸뿐이라, config 가 깨져 codex 가 아예 안 뜨는
  //  상태에서도 status 는 초록불이었다. `codex mcp get lively` 한 번으로 세 가지를 동시에 얻는다:
  //   ① config 로드 가능 여부(파싱 실패면 stderr 에 `Error loading config.toml` — 이게 그 사고의 유일한 신호였다)
  //   ② 우리 서버 등록 여부  ③ transport(stdio 프록시인가 http 직결인가 — 세션·모드 헤더가 실리는지가 갈린다)
  //  ⚠ 연결 여부는 **모른다(null)** 로 둔다 — codex 의 `enabled` 는 설정값이지 헬스체크가 아니다. 아는 척하지 않는다.
  if (st.harness.codex.installed) {
    const g = run("codex", ["mcp", "get", "lively"], { allowFail: true, quiet: true, timeout: 8000 });
    const out = `${g.out}${g.err}`;
    if (/error loading config|failed to load configuration/i.test(out)) {
      st.harness.codex.configOk = false;                    // 파일이 통째로 무효 — 우리 배선도 남의 MCP 도 다 죽는다
    } else if (/^\s*enabled:/m.test(out)) {
      st.harness.codex.configOk = true;
      st.harness.codex.mcp = true;
      st.harness.codex.transport = (/^\s*transport:\s*(\S+)/m.exec(out) || [])[1] || null;
    } else if (/no mcp server named/i.test(out)) {
      st.harness.codex.configOk = true;                     // 파일은 읽혔다 — 우리 서버만 없다
      st.harness.codex.mcp = false;
    }
    // 그 외(구버전 codex 등 출력 미상) → configOk·mcp 를 그대로 null/false 로 둔다(판정 불가를 단정하지 않는다).
  }
  // opencode — 배선 신호는 어댑터 파일, MCP 등록은 설정 파일에서 직접 읽는다(파일 읽기라 비용 0).
  //  연결 여부만 `opencode mcp list` 로 확인한다. ⚠ 그 명령은 등록된 **모든** MCP 를 실제로 연결하므로
  //   claude 의 `mcp list` 와 같은 비용 문제가 있다(#1431) — opencode 엔 `mcp get` 이 없어 대안이 없으니
  //   타임아웃으로 bound 하고, 못 읽으면 null(모름)로 둔다. 모르는 걸 pass/fail 로 단정하지 않는다.
  try { st.harness.opencode.wired = existsSync(OPENCODE_PLUGIN); } catch { /* */ }
  {
    const cfgPath = [join(OPENCODE_DIR, "opencode.json"), join(OPENCODE_DIR, "opencode.jsonc")].find((p) => existsSync(p));
    // 설정 파일이 **아예 없다** = 우리가 배선한 적 없다 → 미등록(확정). 파일은 있는데 못 읽는 건 다른 얘기라 아래서 null 유지.
    if (!cfgPath) st.harness.opencode.mcp = false;
    if (cfgPath) {
      try {
        const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
        st.harness.opencode.mcp = !!(cfg && cfg.mcp && cfg.mcp.lively);
        st.harness.opencode.transport = st.harness.opencode.mcp ? (cfg.mcp.lively.type || null) : null;
        st.harness.opencode.configOk = true;              // 우리가 읽을 수 있는 형태 — opencode 도 읽는다
      } catch { /* 주석 든 .jsonc 등 — 우리가 못 읽었을 뿐 opencode 는 읽을 수 있다 → null 유지(모름) */ }
    }
  }
  // ⚠ 연결 확인은 **하지 않는다.** opencode 엔 `mcp get`(우리 서버 하나만 보기)이 없고 `mcp list` 뿐인데,
  //  그건 ① 등록된 **모든** MCP 를 실제로 연결하고(#1431 에서 claude 쪽으로 이미 겪은 비용) ② opencode 를
  //  띄우는 순간 **설정 디렉터리를 만든다**(plugin/·package.json·node_modules). 즉 진단이 상태를 바꾼다.
  //  실측: 이 호출 때문에 `lively status` 를 돌리는 테스트들이 XDG 경로를 오염시켰다.
  //  → 등록 여부는 위에서 **설정 파일을 읽어** 확정하고, 연결은 `null`(모름)로 둔다. 모르는 걸 아는 척하지
  //   않는 게 이 화면의 규칙이고(codex 의 enabled 를 null 로 둔 것과 같은 이유), 부작용 없는 진단이 우선이다.
  // antigravity — 배선·MCP 전부 **우리 플러그인 파일**에서 읽는다(파일 읽기라 비용 0 · 부작용 0).
  //  연결 확인은 하지 않는다: agy 를 띄우는 프로브는 설정 트리를 만들고(진단이 상태를 바꿈, #1689 실측)
  //  모델 세션 없이는 MCP 를 안 붙인다 → null(모름)로 둔다.
  {
    const ag = st.harness.antigravity;
    // 훅 배선은 글로벌 hooks.json 의 "lively" 키다(#1689 — 플러그인 훅은 CLI 가 안 읽는다).
    const hooksJson = join(HOME, ".gemini", "config", "hooks.json");
    const mcpJson = join(AGY_PLUGIN_DIR, "mcp_config.json");
    try { ag.wired = !!(JSON.parse(readFileSync(hooksJson, "utf8")) || {}).lively; } catch { /* 없음/파싱실패 → 미배선 */ }
    if (!existsSync(AGY_PLUGIN_DIR)) { ag.mcp = false; }   // 플러그인 자체가 없다 = 배선한 적 없다(확정)
    else {
      let ok = true;
      try { if (existsSync(hooksJson)) JSON.parse(readFileSync(hooksJson, "utf8")); } catch { ok = false; }
      try {
        if (existsSync(mcpJson)) {
          const mc = JSON.parse(readFileSync(mcpJson, "utf8"));
          ag.mcp = !!(mc && mc.mcpServers && mc.mcpServers.lively);
          ag.transport = ag.mcp ? "stdio" : null;
        } else ag.mcp = false;
      } catch { ok = false; ag.mcp = null; }               // 파일은 있는데 못 읽음 — 모름으로 둔다
      ag.configOk = ok;
    }
  }
  // grok(#1701) — 배선·config 유효·MCP 등록 전부 **파일**에서 읽는다(비용 0 · 부작용 0).
  //  ⚠ 연결(mcpConnected)은 확인하지 않는다 — `grok mcp doctor --json` 이 있지만 실행 비용이 미지수이고,
  //   grok 은 **어떤 호출이든** 설정 트리(docs/·active_sessions)를 만든다(진단이 상태를 바꿈 — opencode 에서
  //   이미 겪은 함정). 런북 규칙대로 모르는 건 null 물음표로 둔다 — pass/fail 로 단정하지 않는다.
  {
    const gk = st.harness.grok;
    // 배선 신호 = 우리 소유 훅 파일의 존재. configOk = 그 파일이 JSON 으로 파싱되는가 — grok 은 깨진 훅 파일을
    //  조용히 건너뛰므로(fail-open) 파싱 실패 = 우리 훅이 통째로 소리 없이 빠진 상태다.
    //  ⚠ config.toml 전체의 TOML 유효성은 여기 안 싣는다 — 값싼 파서가 없고(codex 는 `codex mcp get` 으로
    //   파서에게 직접 물었지만 grok 프로브는 위 부작용 때문에 금지) 모르는 축은 만들지 않는다.
    try { gk.wired = existsSync(GROK_HOOKS_JSON); } catch { /* */ }
    if (gk.wired) {
      try { JSON.parse(readFileSync(GROK_HOOKS_JSON, "utf8")); gk.configOk = true; }
      catch { gk.configOk = false; }                       // 파일은 있는데 JSON 이 깨짐 — 훅만 조용히 죽은 상태
    }
    // MCP 등록 = 사용자 config.toml 에 우리 센티넬 블록 + [mcp_servers.lively] 가 있다(설치기가 심는 유일한 형태).
    const grokToml = join(GROK_DIR, "config.toml");
    try {
      if (!existsSync(grokToml)) gk.mcp = false;           // 파일 자체가 없다 = 배선한 적 없다(확정)
      else {
        const t = readFileSync(grokToml, "utf8");
        gk.mcp = t.includes("lively-managed") && t.includes("[mcp_servers.lively]");
        gk.transport = gk.mcp ? "stdio" : null;            // command 형(stdio 프록시)만 설치한다 — 등록됐으면 stdio
      }
    } catch { /* 파일은 있는데 못 읽음 — null 유지(모름) */ }
  }
  // cursor(#4927) — 배선·config 유효·MCP 등록 전부 **파일**에서 읽는다(비용 0 · 부작용 0). 연결(mcpConnected)은 null —
  //  `cursor-agent mcp list` 는 로그인 없이 돌지만(실측) IDE 만 쓰는 사람에겐 CLI 가 없고, 진단이 하네스를 띄우지 않는다는 규칙.
  {
    const cu = st.harness.cursor;
    try {
      const raw = readFileSync(CURSOR_HOOKS_JSON, "utf8");
      cu.wired = CURSOR_ADAPTER_RE.test(raw);
      // Cursor 가 받아 주는 형태: JSON 객체 + version 숫자 + 문자열 속 `//` 없음(Cursor 의 주석 제거가 순진해 URL 한 줄이 파일을 죽인다).
      let ok = false;
      try { const j = JSON.parse(raw); ok = !!j && typeof j === "object" && !Array.isArray(j) && typeof j.version === "number" && !raw.includes("//"); } catch { ok = false; }
      cu.configOk = ok;
    } catch { /* 파일 없음 — wired=false · configOk=null(모름) */ }
    try {
      if (!existsSync(CURSOR_MCP_JSON)) cu.mcp = false;     // 파일 자체가 없다 = 등록한 적 없다(확정)
      else {
        const m = JSON.parse(readFileSync(CURSOR_MCP_JSON, "utf8"));
        const e = m && m.mcpServers && m.mcpServers.lively;
        cu.mcp = !!(e && typeof e === "object" && typeof e.command === "string");
        cu.transport = cu.mcp ? "stdio" : null;              // command 형(stdio 프록시)만 설치한다
      }
    } catch { /* 못 읽음 — null 유지(모름) */ }
  }
  if (!gw) { st.gateway.error = "게이트웨이 미설정"; return st; }
  if (!tok) { st.gateway.error = "로그인 필요"; return st; }
  try {
    const rc = await api("/api/ui/org/runtime-config", { timeoutMs: 8000 });
    st.gateway.reachable = true;
    st.account.authenticated = true;
    st.kit.remote = typeof rc?.kit_version === "string" ? rc.kit_version : null;
    st.kit.current = !!(st.kit.remote && st.kit.local && st.kit.remote === st.kit.local);
    st.kit.autoUpdate = rc?.hooks?.self_update !== false;
    try {
      const me = await api("/api/ui/me/profile", { timeoutMs: 8000 });
      st.account.id = me?.id ?? null;
      st.account.name = me?.display_name ?? null;
    } catch { /* 프로필은 부가 정보 — 실패해도 상태는 유효 */ }
    // 조직 자산이 이 머신에 **실제로 깔렸나**(#1475). 서버가 주는 수 ↔ 로컬 매니페스트(우리가 심은 것)의 수를 맞댄다.
    //  왜 필요한가: 2026-08-04 윈도우 실기기에서 서버는 26개를 주고 그 머신은 0개였는데, **그 사실을 보여주는 표면이
    //   어디에도 없었다** — 훅은 "5/5 ✓", 하네스는 "✓ 배선"이라 전부 초록불이었고 사용자가 스킬을 못 찾고서야 드러났다.
    //   (자산 sync 는 실패해도 조용하다 — 세션을 막지 않는 게 설계라서. 그래서 '조용한 실패'가 기본값이다.)
    //  로컬 0 / 서버 N 이면 그 머신에서 materialize 가 한 번도 성공한 적 없다는 뜻이고, 그게 곧 신고 전에 잡을 신호다.
    const manifest = (() => { try { return JSON.parse(readFileSync(join(LIVELY, "managed-harness-assets.json"), "utf8")) || {}; } catch { return {}; } })();
    // ★ 안 깔린 이유는 둘이다 — ①materialize 실패(진짜 고장) ②**슬러그 충돌**: 같은 이름의 그 사람 자산이 이미
    //  디스크에 있어 sync 가 비파괴 정책으로 비켜선 것(sync-harness-assets 의 collision — 멤버 파일 보존).
    //  ②를 세지 않으면 진단이 거짓말한다: 실측(2026-08-20) 조직 스킬 51개의 **원저자 머신**에서 전량 충돌인데
    //  doctor 가 "14/65 ✗ · 새 세션을 켜세요" 를 냈다 — 정책상 세션을 몇 번 켜도 영원히 안 깔리는 상태다.
    //  경로 규약은 훅과 **같은 표**(harness-registry)에서 가져온다(하드코딩 복제 금지). 표를 못 읽으면 null =
    //  '충돌인지 모른다'. null 은 판정에선 0 과 같게(=보수적으로 결손) 다루되 **사람용 문구엔 "확인 못 했다"를 적는다** —
    //  경보를 숨기지도, 모르는 걸 정상이라 우기지도 않는다. 구분이 필요한 소비자는 --json 의 null 을 본다.
    let placementFor = null;
    try { ({ placementFor } = await import(new URL("../hooks/harness-registry.mjs", import.meta.url).href)); } catch { /* 발행 배치가 다르면 생략 */ }
    for (const h of ["claude", "codex", "opencode", "antigravity", "grok", "cursor"]) {   // #1701 — grok · #4927 — cursor 도 같은 자산 축
      if (!st.harness[h].installed) continue;               // 안 깔린 하네스는 물어볼 것도 없다
      try {
        const r = await api(`/api/ui/org/runner/assets?harness=${h}`, { timeoutMs: 8000 });
        const server = Array.isArray(r?.assets) ? r.assets.length : null;
        if (server === null) continue;
        const mine = (manifest[h] && typeof manifest[h] === "object") ? manifest[h] : {};
        const local = r.assets.filter((a) => Object.hasOwn(mine, String(a?.id || "").trim().toLowerCase())).length;
        let collision = null;
        if (placementFor) {
          collision = 0;
          for (const a of r.assets) {
            const id = String(a?.id || "").trim().toLowerCase();
            if (!id || Object.hasOwn(mine, id)) continue;    // 라이블리가 심은 것은 충돌이 아니다(prototype 키 오탐 방지)
            let place = null;
            try { place = placementFor(h, a?.kind, id, HOME); } catch { /* 그 하네스가 안 쓰는 종류 */ }
            if (place?.file && existsSync(place.file)) collision++;
          }
        }
        st.harness[h].assets = { local, server, collision };
      } catch { /* 자산 조회 실패는 부가 정보 — 상태 전체를 죽이지 않는다 */ }
    }
  } catch (e) { st.gateway.error = e.message; }
  return st;
}

// ── 프로젝트 섹션(#905 C5a) — cwd 가 프로젝트일 때만 붙는다(아니면 null → 렌더 자체가 없음). ──
//  왜 `lively status` 안인가: `status` 는 인자 없는 `lively` 의 **기본 명령**이라 사람이 실제로 치는 유일한 표면이다.
//   별도 하위명령을 만들면 아무도 안 친다 — `work.mjs --status`(같은 내용)가 호출자 0인 게 그 증거다.
//  ⚠ 이 섹션의 진짜 값어치 = **sync 모드를 사람 눈에 보이게 하는 것**(#905 P1-②). 마커의 sync 는 "이 폴더에
//   서버 공유파일을 써도 되는가"를 정하는데, 지금까지 그걸 볼 수 있는 표면이 **어디에도 없었다**. 안 보이는 게이트는
//   틀렸을 때 아무도 모른다.
async function gatherProjectStatus(cwd, reachable = true) {
  const { findProjectMarkerUp, markerSyncMode } = await import(new URL("./repo-worktree-core.mjs", import.meta.url));
  const found = findProjectMarkerUp(cwd);
  if (!found) return null;
  const p = {
    id: found.meta.project_id,
    name: null,
    dir: found.dir,
    sync: markerSyncMode(found.meta),           // null = 구 마커(훅이 폴더 소유권으로 판정)
    last_pull: Number(found.meta.last_pull) || 0,
    shared: null,                                // {server_newest, server_count, pending, truncated} — 조회 실패 시 null
    error: null,
  };
  // ⚠ 게이트웨이가 이미 '미도달'로 판정났으면 서버 왕복(프로젝트명·매니페스트)은 똑같이 타임아웃만 쌓는다(#1043 —
  //  미도달 시 8초짜리 futile 호출 2회가 status 를 20초+로 늘렸다). 도달을 아는 마당에 다시 찔러보지 않고 로컬 마커만 렌더.
  if (!reachable) { p.error = "게이트웨이 미도달"; }
  else {
  try { p.name = (await api(`/api/ui/v6/projects/${p.id}`, { timeoutMs: 8000 }))?.project?.name ?? null; }
  catch (e) { p.error = e.message; }
  // 공유폴더 상태 — sync 가 none 이면 애초에 안 받으므로 조회하지 않는다(불필요한 왕복 + 오해 소지).
  if (p.sync !== "none") {
    try {
      const m = await api(`/api/ui/v6/projects/${p.id}/shared/manifest`, { timeoutMs: 8000 });
      const files = Array.isArray(m.files) ? m.files : [];
      let pending = 0;
      for (const f of files) {
        const dest = join(p.dir, f.path);
        if (relative(p.dir, dest).startsWith("..")) continue;   // 경로 탈출 방어(work.mjs 동형)
        try { const s = statSync(dest); if (s.size === f.size && Math.floor(s.mtimeMs) >= f.mtime) continue; } catch { /* 로컬 없음 → pending */ }
        pending++;
      }
      p.shared = { server_newest: m.newest || 0, server_count: typeof m.count === "number" ? m.count : files.length, pending, truncated: !!m.truncated };
    } catch (e) { p.error = p.error || e.message; }
  }
  } // end else(reachable) — 위 두 서버 왕복은 게이트웨이 도달 시에만
  // up-sync 결과(#905 C3) — 자동 up 은 확인할 사람이 없어(수동 업로드의 #877 confirm 과 다름) **기록이 유일한 표면**이다.
  //  충돌이 조용히 쌓이면 "왜 내 변경이 안 올라갔지"를 아무도 모른다. host-local(dotfile — 동기화 안 됨).
  try { p.up = JSON.parse(readFileSync(join(p.dir, ".lively", "sync-up.json"), "utf8")); } catch { p.up = null; }
  return p;
}

function renderProjectStatus(p) {
  const iso = (ms) => (ms ? new Date(ms).toISOString().replace("T", " ").slice(0, 16) : dim("없음"));
  say(`  프로젝트      ${bold("#" + p.id)}${p.name ? " " + p.name : dim(" (이름 조회 실패)")}`);
  say(`    폴더        ${p.dir}`);
  if (p.sync === "none") {
    // 사용자 자기 폴더의 기본값 — '안 받는 게 정상'임을 분명히 한다(고장으로 오해하지 않게).
    say(`    공유폴더    ${dim("동기화 안 함")} ${dim("(sync=none — 이 폴더엔 서버 파일을 내려받지 않습니다)")}`);
    say(`                ${dim("받으려면 " + p.dir + "/.lively/project.json 의 sync 를 \"pull\" 로.")}`);
  } else if (!p.shared) {
    say(`    공유폴더    ${yellow("상태 조회 실패")} ${dim(p.error || "")}`);
  } else {
    // ⚠ sync 가 없는 구 마커는 **모드를 단정하지 않는다.** 그때 pull 훅은 폴더 위치로 fail-safe 판정하는데
    //  (라이블리가 만든 폴더면 pull, 그 밖은 none), 그 판정을 여기서 흉내내면 예측이 어긋나는 순간 이 화면이
    //  거짓말을 한다 — 게이트를 보여주려고 만든 표면이 게이트를 오도하는 건 최악이다. 모르면 모른다고 쓴다.
    const known = p.sync !== null;
    say(`    공유폴더    ${known ? p.sync : yellow("미명시(구 마커)")} · 서버 ${p.shared.server_count}개 파일 · 마지막 pull ${iso(p.last_pull)}`
      + (p.shared.truncated ? "  " + yellow("⚠ 서버 목록 상한 도달(일부 누락 가능)") : ""));
    if (!known) {
      say(`                ${dim("이 폴더가 받을지는 pull 훅이 폴더 위치로 판정합니다(라이블리가 만든 폴더면 받고, 그 밖은 안 받음).")}`);
      say(`                ${dim("확실히 하려면 .lively/project.json 에 sync 를 \"pull\" 또는 \"none\" 으로 명시하세요.")}`);
    }
    const willPull = known && (p.sync === "pull" || p.sync === "both");
    say(`    로컬 미반영  ${p.shared.pending
      ? yellow(`${p.shared.pending} 파일`) + (willPull ? dim("  → 세션을 새로 시작하면 자동으로 받습니다") : "")
      : green("없음(최신)")}`);
  }
  // ↑up(sync=both) 결과 — 특히 **충돌은 반드시 보인다**(자동 up 은 물어볼 사람이 없어 여기가 유일한 표면).
  if (p.up) {
    const c = (p.up.conflicts || []).length;
    // 삭제는 되돌리기 어려우니(중앙 공유문서가 사라진다) 0건이 아니면 **항상 보인다** — 올린 개수 뒤에 묻히면 안 된다.
    say(`    올린 변경    ${p.up.pushed || 0}개${p.up.deleted ? yellow(` · 서버에서 삭제 ${p.up.deleted}개`) : ""}`
      + `${p.up.remaining ? dim(` · ${p.up.remaining}개 다음 턴으로`) : ""}`
      + `${p.up.failed ? yellow(` · 실패 ${p.up.failed}(다음 턴 재시도)`) : ""}`
      + (c ? "  " + red(`⚠ 충돌 ${c}개 — 안 올림`) : ""));
    for (const x of (p.up.conflicts || []).slice(0, 5)) {
      say(`      ${red("✗")} ${x.path} ${dim("— " + x.why)}`);
    }
    // 충돌은 **사람만 풀 수 있다**(양쪽 다 바뀌어서 안 올린 것이다). 그래서 여기서 '되는 절차'를 준다.
    //  ⚠ 실행할 수 없는 지시를 쓰면 안 된다 — 강제 pull 명령 같은 건 없다. 실제로 동작하는 건 이 순서다:
    //   내 파일 이름을 바꾸면 ① 원래 경로가 비므로 다음 pull 이 서버본을 내려주고 ② 바뀐 이름은 새 문서라 올라간다
    //   → 두 본을 나란히 놓고 합친 뒤, 사본을 지우면 그 삭제가 서버에도 전파된다.
    if (c) {
      say(`                ${dim("충돌은 양쪽 다 바뀐 것 — 자동으로 못 합칩니다. 로컬본을 덮으면 남의 작업이 사라집니다.")}`);
      say(`                ${dim("푸는 법: `mv <파일> <파일>.mine` → 다음 턴에 서버본이 내려옵니다 → 합친 뒤 .mine 삭제.")}`);
    }
    // 올리지 않고 둔 것(#5952) — 종전엔 «올린 변경 0개» 만 보여 «올릴 것이 없다» 와 구분되지 않았다. 실측: 영상 프레임
    //  약 1만 장이 든 프로젝트에서 그 뒤로 만든 결과물이 하나도 안 올라갔는데 이 화면은 아무 말도 하지 않았다.
    for (const line of upHoldLines(p.up)) say(line);
  }
}

/** (순수 — 테스트 대상) 올리기 훅이 **올리지 않고 둔 것**을 사람 말로 — sync-up.json 의 held · truncated · bulk · unopenable.
 *  아무것도 없으면 빈 배열. 색은 호출자가 아니라 여기서 입힌다(다른 줄과 같은 들여쓰기). */
export function upHoldLines(up) {
  const out = [];
  if (!up) return out;
  const held = Number(up.held) || 0;
  if (held > 0) {
    const t = up.truncated || {};
    // 이 폴더 쪽은 까닭이 둘이다(파일 수 상한 · 읽지 못한 폴더) — 기록은 둘을 가르지 않으므로 단정하지 않는다.
    const what = t.local && t.server ? "이 폴더와 서버의 파일 목록을 모두 끝까지 보지 못했습니다(상한 5,000개)."
      : t.server ? "서버의 파일 목록이 상한(5,000개)을 넘어 전체를 보지 못했습니다."
        : "이 폴더를 끝까지 보지 못했습니다(파일이 상한 5,000개를 넘었거나 읽지 못한 폴더가 있습니다).";
    out.push(`                ${yellow(`⚠ 새 파일 ${held}개를 올리지 않고 두었습니다`)} ${dim(`— ${what}`)}`);
    out.push(`                ${dim(t.server && !t.local
      ? "서버의 프로젝트 파일 수를 줄여야(자료에서 쓰지 않는 파일 정리) 다시 올라갑니다."
      : "프레임 · 캡처 · 캐시 같은 생성물 더미를 프로젝트 폴더 밖으로 옮기면 다음 턴부터 다시 올라갑니다.")}`);
  }
  for (const b of (Array.isArray(up.bulk) ? up.bulk : []).slice(0, 5)) {
    out.push(`                ${yellow("⚠ 올리지 않는 폴더")} ${b.path} ${dim(`— 파일 ${b.files}개. 전체가 상한(5,000개)을 넘어 이 폴더를 통째로 뺐습니다.`)}`);
  }
  for (const x of (Array.isArray(up.unopenable) ? up.unopenable : []).slice(0, 5)) {
    out.push(`      ${red("✗")} ${x.path} ${dim("— 답에 적었지만 지금 내용이 서버에 없음: " + x.why)}`);
  }
  return out;
}

async function cmdStatus(opts) {
  const st = await gatherStatus();
  st.project = await gatherProjectStatus(process.cwd(), st.gateway.reachable).catch(() => null); // 프로젝트 섹션은 부가 — 실패해도 status 는 유효(미도달이면 서버 왕복 스킵, #1043)
  if (opts.json) { jsonOut(st); return; }
  const mark = (b) => (b ? green("✓") : dim("–"));
  say(`\n${bold("라이블리")} ${dim("CLI " + st.cli)}\n`);
  say(`  게이트웨이    ${st.gateway.url || dim("(미설정)")}  ${st.gateway.reachable ? green("도달 OK") : red(st.gateway.error || "도달 실패")}`);
  say(`  계정          ${st.account.authenticated ? (st.account.name || st.account.id || "인증됨") : dim("미인증")}`);
  if (st.kit.remote || st.kit.local) {
    say(`  키트 버전     ${st.kit.current ? green(`${st.kit.local} (최신)`)
      : st.kit.remote ? yellow(`${st.kit.local || "(미설치)"} → ${st.kit.remote} 업데이트 있음`)
        : String(st.kit.local)}`);
  }
  say(`  훅            ${st.hooks.installed}/${st.hooks.expected} ${mark(st.hooks.installed === st.hooks.expected)}`);
  // 연결(#1431)은 **등록됐을 때만** 뜻이 있다. 확인 못 했으면(구버전 claude 등) 물음표로 — 모르는 걸 아는 척하지 않는다.
  const connOf = (h) => !h.mcp ? "" : h.mcpConnected === null ? `   ${dim("? 연결")}` : `   ${h.mcpConnected ? green("✓") : yellow("✘")} 연결`;
  // 자산은 **개수가 곧 진단**이다 — 0/26 이면 그 머신에서 materialize 가 한 번도 성공한 적 없다는 뜻(#1475).
  // 충돌분(내 로컬 자산이 이겨서 조직 사본을 안 깐 것)은 **고장이 아니다** — 초록으로 두고 괄호로 사실만 덧붙인다.
  const assetsOf = (h) => {
    if (!h.assets) return "";
    const a = h.assets, kept = a.collision || 0;
    const n = `${a.local}/${a.server}`;
    // 용어는 웹 '내 하네스'(overlap: shadow = "로컬이 가림")와 맞춘다 — 같은 사실을 두 표면이 다른 말로 부르면 대조가 안 된다.
    const note = kept ? ` (+${kept} 로컬이 가림)` : (a.collision === null && a.local < a.server ? " (충돌 여부 미확인)" : "");
    return `   자산 ${assetsSatisfied(a) ? green(n) : yellow(n)}${note ? dim(note) : ""}`;
  };
  say(`  claude        ${mark(st.harness.claude.installed)} 설치   ${mark(st.harness.claude.wired)} 배선   ${mark(st.harness.claude.mcp)} MCP 등록${connOf(st.harness.claude)}${assetsOf(st.harness.claude)}`);
  // ★ '어딘가 등록됨' 을 통과로 쓰지 않는다 — 웹터미널 세션은 프로필 dir 을 읽으므로, 거기 없으면 세션엔 안 보인다.
  //  그 상태가 초록불로 보이던 게 실기기 오진의 원인이었다. 빠진 곳을 이름으로 말하고, 고치는 한 줄까지 준다.
  if (Array.isArray(st.harness.claude.mcpMissing) && st.harness.claude.mcpMissing.length) {
    say(`                ${yellow("✘")} MCP 미등록: ${st.harness.claude.mcpMissing.join(" · ")} ${dim("— 이 위치로 뜨는 세션엔 lively 툴이 안 보입니다")}`);
    say(`                ${dim("고치기: lively update")}`);
  }
  // codex 는 '배선' 자리에 **config 유효성**을 함께 싣는다 — 우리 블록이 있어도 파일이 파싱 안 되면 codex 는 아예 안 뜬다.
  const cx = st.harness.codex;
  const cxWired = cx.configOk === false ? `${red("✘")} 배선 ${red("(config.toml 을 codex 가 못 읽음)")}` : `${mark(cx.wired)} 배선`;
  // mcp === null 은 '판정 못 함'이다(코덱스 세션 *안*에서 돌리면 `codex mcp get` 이 실패한다) — `–` 로 뭉개면
  //  미등록과 구별이 안 돼 "lively update" 헛다리 조치를 부른다. 물음표로 모른다고 적는다('? 연결'과 같은 원칙).
  const cxMcp = cx.installed && cx.configOk !== false
    ? (cx.mcp === null ? `   ${dim("? MCP 등록")}` : `   ${mark(cx.mcp)} MCP 등록${cx.mcp && cx.transport ? dim(`(${cx.transport})`) : ""}`) : "";
  say(`  codex         ${mark(cx.installed)} 설치   ${cxWired}${cxMcp}${connOf(cx)}${assetsOf(cx)}`);
  // opencode — codex 와 같은 형태. 배선 신호는 플러그인 어댑터 파일이다.
  //  ⚠ 자산 수에 `~/.claude/skills` 자동 로드분은 안 잡힌다(#1519 결정: 스킬 격리 안 함) — 그 사실을 아래 안내에 담는다.
  const oc = st.harness.opencode;
  if (oc.installed || oc.wired) {
    const ocWired = oc.configOk === false ? `${red("✘")} 배선 ${red("(opencode.json 을 opencode 가 못 읽음)")}` : `${mark(oc.wired)} 배선`;
    // codex 와 같은 원칙 — null(판정 못 함)을 `–` 로 뭉개면 미등록과 구별이 안 된다.
    const ocMcp = oc.configOk !== false
      ? (oc.mcp === null ? `   ${dim("? MCP 등록")}` : `   ${mark(oc.mcp)} MCP 등록${oc.mcp && oc.transport ? dim(`(${oc.transport})`) : ""}`)
      : "";
    say(`  opencode      ${mark(oc.installed)} 설치   ${ocWired}${ocMcp}${connOf(oc)}${assetsOf(oc)}`);
  }
  // antigravity — 같은 형태(#1689). 배선 신호는 플러그인 hooks.json, configOk 는 우리 플러그인 JSON 파싱.
  const ag = st.harness.antigravity;
  if (ag.installed || ag.wired) {
    const agWired = ag.configOk === false ? `${red("✘")} 배선 ${red("(플러그인 JSON 이 깨짐 — 그 기능만 조용히 빠집니다)")}` : `${mark(ag.wired)} 배선`;
    const agMcp = ag.configOk !== false
      ? (ag.mcp === null ? `   ${dim("? MCP 등록")}` : `   ${mark(ag.mcp)} MCP 등록${ag.mcp && ag.transport ? dim(`(${ag.transport})`) : ""}`)
      : "";
    say(`  antigravity   ${mark(ag.installed)} 설치   ${agWired}${agMcp}${connOf(ag)}${assetsOf(ag)}`);
  }
  // grok — 같은 형태(#1701). 배선 신호는 우리 소유 훅 파일(lively-grok.json), configOk 는 그 JSON 파싱.
  const gk = st.harness.grok;
  if (gk.installed || gk.wired) {
    const gkWired = gk.configOk === false ? `${red("✘")} 배선 ${red("(lively-grok.json 이 깨짐 — 우리 훅만 조용히 빠집니다)")}` : `${mark(gk.wired)} 배선`;
    const gkMcp = gk.configOk !== false
      ? (gk.mcp === null ? `   ${dim("? MCP 등록")}` : `   ${mark(gk.mcp)} MCP 등록${gk.mcp && gk.transport ? dim(`(${gk.transport})`) : ""}`)
      : "";
    say(`  grok          ${mark(gk.installed)} 설치   ${gkWired}${gkMcp}${connOf(gk)}${assetsOf(gk)}`);
  }
  // cursor(#4927) — 배선 신호는 hooks.json 속 우리 엔트리, configOk 는 Cursor 가 그 파일을 받아 주는가.
  const cu = st.harness.cursor;
  if (cu.installed || cu.wired) {
    const cuWired = cu.configOk === false ? `${red("✘")} 배선 ${red("(~/.cursor/hooks.json 을 Cursor 가 못 읽음 — 사용자 훅까지 통째로 안 돕니다)")}` : `${mark(cu.wired)} 배선`;
    const cuMcp = cu.mcp === null ? `   ${dim("? MCP 등록")}` : `   ${mark(cu.mcp)} MCP 등록${cu.mcp && cu.transport ? dim(`(${cu.transport})`) : ""}`;
    say(`  cursor        ${mark(cu.installed)} 설치   ${cuWired}${cuMcp}${connOf(cu)}${assetsOf(cu)}`);
  }
  // WSL(#5041) — 윈도우에서만. 사람용 출력에만 둔다(--json 은 앱이 폴링하니 reg 를 매번 부르지 않는다).
  //  흐린 정보 한 줄이다 — 윈도우에선 WSL 안에 이미 깔았는지 알 수 없고(알려면 VM 을 깨워야 한다), 배포판을 도커용으로만 쓰는
  //  사람에겐 할 일이 없다. 경고색으로 매번 재촉하지 않는다(격리 리뷰 #5041).
  const wsl = wslHint(gateway(), wslDistros());
  if (wsl) say(dim(`  WSL           ${wsl.distros.join(", ")}   WSL 안의 AI 는 이 설치를 쓰지 않습니다 — WSL 에서도 쓰려면 WSL 터미널에서: ${wsl.cmd}`));
  // 기록 범위(#5016) — 배선이 전부 ✓ 여도 지금 폴더가 범위 밖이면 맥락이 안 들어온다. 사본이 없으면(scope 없음) 판정도 «켬» 이라 줄을 안 쓴다.
  const sc = st.recordScope;
  if (sc?.scope) say(`  기록 범위     ${scopeSummary(sc, (ok) => (ok ? green("켜짐") : yellow("꺼짐")))}`);
  if (st.kit.autoUpdate !== null) say(`  자동 업데이트 ${st.kit.autoUpdate ? green("켜짐") : yellow("꺼짐")}`);
  // 노드(#1541 T4) — **등록됐을 때만** 뜻이 있다. 실행 여부를 못 재면 `?` 로 적는다(모르는 걸 '정지' 로 쓰면 거짓말).
  if (st.node?.registered) {
    const run = st.node.running === null ? dim("? 실행") : st.node.running ? green("✓ 실행 중") : yellow("정지됨");
    say(`  노드          ${st.node.id || dim("(id 미상)")}   ${run}   ${st.node.daemon ? green("✓ 자동 시작") : dim("– 자동 시작")}`);
    // #1849 — 잠자기로 끊기는 중이면 여기서 말한다. 프로세스가 '실행 중' 이어도 자는 PC 는 세션을 못 연다.
    if (st.node.sleep?.note) say(`                ${yellow("⚠ " + st.node.sleep.note)}`);
  }
  if (st.project) { say(""); renderProjectStatus(st.project); }
  say("");
  if (!st.account.authenticated) say(dim("  → ") + bold("lively login") + dim(" 으로 시작하세요."));
  else if (st.kit.remote && !st.kit.current) say(dim("  → ") + bold("lively update") + dim(" 로 최신화할 수 있습니다."));
  else if (st.harness.codex.configOk === false) say(dim("  → codex 가 config.toml 을 못 읽습니다(그 파일의 MCP·훅이 전부 무효): ") + bold("lively update"));
  else if (st.harness.opencode.configOk === false) say(dim("  → opencode 가 opencode.json 을 못 읽습니다(그 파일의 MCP·플러그인이 전부 무효): ") + bold("lively update"));
  else if (st.harness.antigravity.configOk === false) say(dim("  → antigravity 플러그인 JSON 이 깨졌습니다(그 파일의 훅/MCP 만 조용히 빠짐): ") + bold("lively update"));
  else if (st.harness.grok.configOk === false) say(dim("  → grok 훅 파일(lively-grok.json)이 깨졌습니다(우리 훅만 조용히 빠짐): ") + bold("lively update"));
  else if (st.harness.cursor.configOk === false) say(dim("  → Cursor 가 ~/.cursor/hooks.json 을 못 읽습니다(version 누락·모르는 이벤트·문자열 속 // — 사용자 훅까지 전부 무효). 파일을 고친 뒤: ") + bold("lively update"));
  else if (st.harness.claude.installed && !st.harness.claude.mcp) say(dim("  → MCP 등록이 안 돼 있습니다: ") + bold("lively update"));
  else {
    // 자산은 설치기가 아니라 **세션 시작 훅**이 내린다 — 업데이트만 하고 세션을 안 켜면 0 인 채로 남는다.
    const short = ["claude", "codex", "opencode", "antigravity", "grok", "cursor"].filter((h) => st.harness[h].assets && !assetsSatisfied(st.harness[h].assets)); // #1701 — grok 포함 · 충돌분 제외
    if (short.length) say(dim("  → 조직 자산이 덜 깔렸습니다(") + short.join("·") + dim("). 새 세션을 한 번 켜면 내려옵니다 — 그래도 그대로면 ") + bold("lively doctor"));
    // ⚠ 진단이 거짓말하지 않게 — opencode 는 `~/.claude/skills` 를 **자동으로도** 읽는다(#1519 결정: 스킬 격리 안 함).
    //  위 수치는 우리가 심은 매니페스트만 센 것이라, opencode 세션에서 실제로 보이는 스킬은 이보다 많을 수 있다.
    //  이 한 줄이 없으면 "opencode 자산 0/26" 을 보고 고장으로 오해한다(실제로는 claude 쪽에서 전부 보인다).
    if (st.harness.opencode.assets && st.harness.opencode.installed) {
      say(dim("     (opencode 는 ~/.claude/skills 도 함께 읽습니다 — 위 수치는 opencode 전용 자리에 심은 것만 셉니다)"));
    }
  }
  if (sc?.scope && !sc.inScope) say(dim("  → 이 폴더에선 라이블리가 꺼져 있습니다. 쓰는 폴더에서: ") + bold(addHint()));
}

// git 접속(ssh) — lively_local_repo_worktree · `lively repo worktree` 는 이 컴퓨터의 git 으로 클론한다. ssh 주소의 레포는 내 PC 에서
//  이 컴퓨터의 ssh 키를 쓰므로(repo-worktree-core authNote 머리말) 첫 클론이 호스트키 미등록·키 미등록으로 막히는데, 그 실패는
//  코드 작업을 시작한 뒤에야 보였다. 등록 레포의 ssh 호스트마다 대화 없이(BatchMode) 시험 접속해 미리 알려 준다.
//  판정 못 한 것(네트워크·타임아웃·ssh 없음)은 체크를 만들지 않는다 — 모르는 것을 실패로 단정하지 않는다.
//  ssh 도 이 파일의 다른 외부 명령처럼 spawnSync 래퍼(host-effects 가드)로 띄운다. 가드 없는 spawn 은 deny·sandbox 정책에서도
//  ssh 를 실제로 내보냈다(PR #1734 리뷰 실측). 가드가 막으면(throw) 항목 없이 끝낸다 — 정책 때문에 진단이 죽으면 안 된다.
//  키가 거부됐을 때 고치는 길은 자리마다 다르다 — 박스는 라이블리에 등록한 키, 내 PC 는 이 컴퓨터의 키(authNote 와 같은 갈래).
function sshDeniedFix(place, t) {
  const box = `me_git_credential_get 으로 공개키를 보고 ${t.host} 계정 SSH 키에 등록(없으면 me_git_credential_set {kind:"ssh", host:"${t.host}"})`;
  const pc = `이 컴퓨터의 공개키(~/.ssh/id_ed25519.pub, 없으면 ssh-keygen -t ed25519)를 ${t.host} 계정 SSH 키에 등록(키에 암호가 있으면 ssh-add, macOS 는 ssh-add --apple-use-keychain) 후 ${t.cmd}`;
  return place === "box" ? box : place === "pc" ? pc : `라이블리 박스면 ${box} · 내 PC 면 ${pc}`;
}
async function doctorGitSsh(chk) {
  let core, repos;
  try { core = await import(new URL("./repo-worktree-core.mjs", import.meta.url)); } catch { return; }   // 설치 전(부트스트랩 단일 파일)
  try { repos = (await api("/api/ui/repos", { timeoutMs: 8000 }))?.domainmapRepos || []; } catch { return; }
  for (const t of core.sshProbeTargets(repos)) {
    let r;
    try {
      r = spawnSync("ssh", ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", ...(t.port ? ["-p", t.port] : []), `${t.user}@${t.host}`],
        { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      if (e?.code === "LIVELY_HOST_EFFECT_DENIED") return;   // 정책이 ssh 를 막았다 — 다른 호스트도 같다
      throw e;
    }
    if (r.error && r.error.code === "ENOENT") return;      // ssh 없음 — 다른 호스트도 같다
    if (r.error) continue;                                 // 타임아웃 등 — 이 호스트만 판정 못 함
    const kind = core.classifySshProbe(r.status, `${r.stdout || ""}\n${r.stderr || ""}`);
    if (!kind) continue;
    //  advisory — 레포 목록은 조직 전체라 코드를 안 만지는 구성원에게도 뜬다. 보여 주되 «N건 문제» · exit 1 로 세지 않는다.
    chk(`git 접속 ${t.host}`, kind === "ok",
      kind === "ok" ? "ssh 인증 OK"
        : kind === "hostkey" ? "호스트키가 known_hosts 에 없습니다 — 클론이 지문 확인을 물을 수 없어 실패합니다"
        : kind === "hostkey-changed" ? "저장된 호스트키와 서버 키가 다릅니다 — 서버 키 교체이거나 중간자일 수 있습니다"
        : "ssh 키가 거부됐습니다 — 공개키가 그 계정에 없거나, 키에 암호가 걸려 ssh-agent 에 안 올라가 있습니다",
      kind === "hostkey" ? `${t.cmd}  (지문을 대조하고 yes)`
        : kind === "hostkey-changed" ? `${t.host} 관리자에게 키 교체 여부를 확인한 뒤에만 ${t.forgetCmd} 후 ${t.cmd}`
        : sshDeniedFix(core.gitAuthPlace(t.host), t),
      { advisory: true });
  }
}

async function cmdDoctor(opts) {
  const st = await gatherStatus();
  const checks = [];
  const chk = (name, pass, detail, fix, { advisory = false } = {}) => checks.push({ name, pass, detail, fix: fix || null, ...(advisory ? { advisory: true } : {}) });

  // 버전만이 아니라 **어느 런타임에서 도는지**를 말한다 — #1068 이 정확히 그 축에서 터졌고(시스템 구버전 node),
  //  전용 런타임이 실제로 쓰이고 있는지는 여기 말고는 확인할 데가 없다.
  chk("Node", true, `${process.version}  ${process.execPath.startsWith(join(LIVELY, "runtime")) ? "(라이블리 전용 런타임)" : "(시스템 node)"}`);
  chk("게이트웨이 설정", !!st.gateway.url, st.gateway.url || "~/.lively/gateway-url 없음", "lively login --gateway <url>");
  chk("게이트웨이 도달", st.gateway.reachable, st.gateway.reachable ? "OK" : (st.gateway.error || "실패"), "주소 · 네트워크 · VPN 확인");
  // 토큰의 **출처**를 사실대로 말한다 — 옛 코드는 출처와 무관하게 "~/.lively/token 있음"을 찍어서,
  //  파일이 없는데(로그아웃 직후 등) env 폴백으로 인증되는 상태를 "파일 있음"으로 거짓 보고했다.
  const tokFile = readLively("token");
  chk("토큰", !!token(), tokFile ? "~/.lively/token" : (token() ? "LIVELY_TOKEN 환경변수 (파일 없음)" : "없음"), "lively login");
  chk("토큰 유효", st.account.authenticated, st.account.authenticated ? (st.account.name || st.account.id || "인증됨") : "미인증", "lively login");
  if (st.account.authenticated) await doctorGitSsh(chk);
  // #2617 — 아래 #916 신원 검사의 **주소 축**. gateway() 는 이제 파일 우선이라 CLI·lively-local MCP 는
  //  파일을 쓴다(그래서 이건 ✗ 여도 위 두 줄은 정상이다) — 그럼에도 알리는 이유는, 이 셸에 남은 옛 env 를
  //  **직접 읽는 것**(스크립트·LIVELY_GATEWAY_URL 을 그대로 쓰는 도구)이 있으면 그쪽만 옛 게이트웨이로 가기 때문이다.
  //  ⚠ 처방이 `source ~/.zshrc` 만이 아닌 이유: 라이블리 세션은 tmux pane 이고, tmux 서버는 **처음 뜬 시점의
  //   환경**을 global 로 굳혀 물려준다 — 같은 서버에서 새 창을 열어도 옛 값 그대로다(2026-09-03 실측:
  //   8/26 에 뜬 서버가 9/1 의 주소 변경을 못 따라가 40일 가까이 옛 주소를 물려줬다).
  //  ⚠ 주소는 시크릿이 아니라 **값을 보여준다**(토큰 검사와 다른 점) — 어느 쪽이 옛것인지 사람이 봐야 고친다.
  //  ⚠ 아래 신원 검사와 달리 라이블리가 띄운 창에서도 ✗ 로 둔다(#959) — 주소가 갈리면 그 창의 훅(env 를 믿는다)과
  //   CLI·MCP(파일을 믿는다)가 **서로 다른 게이트웨이**로 간다. 신원은 공유 홈 박스에서 의도적으로 갈리지만(#1719),
  //   주소가 갈린 창은 실제로 두 워크스페이스에 나뉘어 붙은 상태다(#4012 부류).
  const gwFile = readLively("gateway-url"), gwEnv = (process.env.LIVELY_GATEWAY_URL || "").trim();
  if (gwEnv && gwFile && normGw(gwEnv) !== normGw(gwFile)) {
    chk("게이트웨이 일치(이 셸 env ↔ 파일)", false,
      `이 셸 env: ${normGw(gwEnv)} · 파일: ${normGw(gwFile)} — CLI·MCP 는 파일을 쓰지만 env 를 직접 읽는 도구는 앞의 주소로 갑니다`,
      `tmux set-environment -g LIVELY_GATEWAY_URL ${normGw(gwFile)}  후 새 세션 (또는 ${RELOAD_SHELL_HINT})`);
  }
  // #916 — 이 셸의 env 가 파일과 다르면 **이 셸의 env 를 물려받는 것**(여기서 띄운 노드·tmux 의 창, env 로 토큰을 읽는
  //  도구)이 옛 신원으로 게이트웨이에 붙는다. CLI·MCP 는 파일을 정본으로 쓰므로 위 두 줄은 멀쩡해 보이는데, 그 상태가
  //  정확히 #916 이었다. 진단이 이걸 안 보여줘서 그때는 /api/ui/me 를 손으로 찔러보고서야 잡혔다 → 도구화한다.
  //  ⚠ 라이블리가 띄운 창(LIVELY_SESSION_ID)에선 다른 것이 정상일 수 있다 — 공유 홈 박스는 그 창 주인 몫의 훅 토큰을
  //   env 로 싣는다(#1719). 그래서 거기선 ✗ 대신 사실만 적는다. ⚠ 값은 안 찍는다(사실만).
  if (ENV_TOKEN_AT_START && tokFile) {
    const same = ENV_TOKEN_AT_START === tokFile;
    const spawnedPane = !!(process.env.LIVELY_SESSION_ID || "").trim();
    chk("신원 일치(이 셸 env ↔ 파일)", same || spawnedPane,
      same ? "일치"
        : spawnedPane ? "라이블리가 띄운 창 — 이 창의 LIVELY_TOKEN 은 띄운 쪽이 실은 값이라 ~/.lively/token 과 다를 수 있습니다"
        : "이 셸의 LIVELY_TOKEN 이 ~/.lively/token 과 다릅니다 — 이 셸에서 띄우는 노드·tmux 와 env 로 토큰을 읽는 도구가 이전 신원을 씁니다",
      RELOAD_SHELL_HINT);
  }
  chk("Claude Code", st.harness.claude.installed, st.harness.claude.installed ? "PATH 에 있음" : "미설치 또는 PATH 밖", "curl -fsSL https://claude.ai/install.sh | bash");
  chk("훅 파일", st.hooks.installed === st.hooks.expected, `${st.hooks.installed}/${st.hooks.expected} (~/.lively/hooks)`, "lively install");
  chk("Claude 훅 배선", st.harness.claude.wired, st.harness.claude.wired ? "settings.json OK" : "미배선", "lively install");
  if (st.harness.claude.installed) chk("Claude MCP 등록", st.harness.claude.mcp, st.harness.claude.mcp ? "lively 등록됨" : "미등록", "lively update");
  // #1431 — 등록과 별개로 **지금 붙는가**. VPN 끊김·게이트웨이 다운·프록시 파손은 등록이 멀쩡해도 여기서 ✘ 로 뜬다.
  //  null(확인 못 함)이면 체크 자체를 만들지 않는다 — 모르는 것을 pass/fail 로 단정하면 진단이 거짓말을 한다.
  if (st.harness.claude.mcp && st.harness.claude.mcpConnected !== null) {
    chk("Claude MCP 연결", st.harness.claude.mcpConnected,
      st.harness.claude.mcpConnected ? "lively 연결됨" : "등록은 됐지만 연결 실패 — 게이트웨이 도달·VPN·프록시 확인",
      "lively doctor 후 게이트웨이 도달 여부(위 줄) 확인");
  }
  // 훅·MCP 가 가리키는 실행 파일이 살아 있나 — 위 «배선»·«등록» 은 설정에 우리 항목이 있는지만 본다(missingLaunchTargets 머리말).
  {
    const hookCommands = [];
    try {
      const hooks = JSON.parse(readFileSync(join(CLAUDE_DIR, "settings.json"), "utf8"))?.hooks || {};
      for (const entries of Object.values(hooks)) {
        for (const e of Array.isArray(entries) ? entries : []) {
          for (const h of Array.isArray(e?.hooks) ? e.hooks : []) {
            if (typeof h?.command === "string" && /\.lively[\\/]hooks[\\/]/.test(h.command)) hookCommands.push(h.command);
          }
        }
      }
    } catch { /* 없음·파손 — 위 «배선» 칸이 말한다 */ }
    const mcpCommands = claudeUserConfigPaths().flatMap((p) => {
      try {
        const s = JSON.parse(readFileSync(p, "utf8"))?.mcpServers || {};
        return ["lively", "lively-local"].map((n) => (s[n]?.type === "stdio" ? s[n].command : null)).filter(Boolean);
      } catch { return []; }
    });
    if (hookCommands.length || mcpCommands.length) {
      const gone = missingLaunchTargets({ hookCommands, mcpCommands, exists: existsSync });
      //  윈도우는 `lively`(심) 자체가 배치 실행 차단으로 막힐 수 있다 — 지금 이 진단을 돌린 node 로 바로 부르는 꼴도 함께 준다.
      const direct = WIN && isAbsWinNodeExe(process.execPath)
        ? `  (lively 가 막히면 PowerShell: & "${process.execPath.replace(/\\/g, "/")}" "${join(LIVELY, "lib", "lively.mjs").replace(/\\/g, "/")}" update)`
        : "";
      chk("훅·MCP 실행 파일", !gone.length,
        gone.length ? `없음: ${gone.join(" · ")} — 이걸로 뜨는 훅·MCP 가 전부 못 뜨고 스스로 못 돌아옵니다` : "OK",
        `lively update${direct}`);
    }
  }
  if (st.harness.codex.installed) {
    chk("Codex 배선", st.harness.codex.wired, st.harness.codex.wired ? "config.toml 에 관리 블록 있음" : "미배선", "lively install");
    // ⚠ '배선됨'과 '동작함'은 다르다 — TOML 은 한 줄의 문법 오류가 파일 전체를 무효화한다. 2026-08-04 윈도우 사고에서
    //  우리 블록은 멀쩡히 있는데 codex 는 아예 안 떴고, 그때 진단은 전부 초록불이었다. 그래서 파서에게 직접 묻는다.
    if (st.harness.codex.configOk !== null) {
      chk("Codex config 유효", st.harness.codex.configOk,
        st.harness.codex.configOk ? "codex 가 읽음" : "codex 가 config.toml 을 못 읽습니다 — 그 파일의 MCP·훅이 전부 무효입니다",
        "lively update  (설치기가 깨진 줄을 복구합니다)");
    }
    // ⚠ mcp === null 은 **판정 못 함**이지 미등록이 아니다 — 코덱스 세션 *안에서* doctor 를 돌리면
    //  `codex mcp get` 이 실패해(자기 자신이 그 셸 PATH 에 없다) 종전엔 "미등록"으로 떨어졌다. 같은 머신
    //  PowerShell 직접 실행은 정상 등록으로 나온다 — 모르는 것을 문제로 보고하면 헛다리 조치가 나온다.
    if (st.harness.codex.configOk !== false && st.harness.codex.mcp !== null) {
      chk("Codex MCP 등록", st.harness.codex.mcp,
        st.harness.codex.mcp ? `lively 등록됨${st.harness.codex.transport ? ` (${st.harness.codex.transport})` : ""}` : "미등록", "lively update");
    }
  }
  // opencode — codex 와 같은 3축(배선·config 유효·MCP 등록). 배선 신호는 플러그인 어댑터 파일이다.
  if (st.harness.opencode.installed || st.harness.opencode.wired) {
    chk("OpenCode 배선", st.harness.opencode.wired,
      st.harness.opencode.wired ? "plugin/lively.js 있음" : "어댑터 미설치 — 훅이 하나도 안 돕니다", "lively install");
    if (st.harness.opencode.configOk !== null) {
      chk("OpenCode config 유효", st.harness.opencode.configOk,
        st.harness.opencode.configOk ? "opencode 가 읽음" : "opencode 가 opencode.json 을 못 읽습니다 — 그 파일의 MCP·플러그인이 전부 무효입니다",
        "lively update");
    }
    if (st.harness.opencode.configOk !== false && st.harness.opencode.mcp !== null) {
      chk("OpenCode MCP 등록", st.harness.opencode.mcp,
        st.harness.opencode.mcp ? `lively 등록됨${st.harness.opencode.transport ? ` (${st.harness.opencode.transport})` : ""}` : "미등록", "lively update");
      if (st.harness.opencode.mcp && st.harness.opencode.mcpConnected !== null) {
        chk("OpenCode MCP 연결", st.harness.opencode.mcpConnected,
          st.harness.opencode.mcpConnected ? "lively 연결됨" : "등록은 됐지만 연결 실패 — 게이트웨이 도달·VPN·프록시 확인", "lively doctor");
      }
    }
  }
  // antigravity(#1689) — 배선(플러그인 hooks.json)·config 유효(우리 플러그인 JSON 파싱)·MCP 등록(mcp_config.json).
  if (st.harness.antigravity.installed || st.harness.antigravity.wired) {
    chk("Antigravity 배선", st.harness.antigravity.wired,
      st.harness.antigravity.wired ? "hooks.json 에 lively 훅 있음" : "훅 미배선 — 훅이 하나도 안 돕니다", "lively install");
    if (st.harness.antigravity.configOk !== null) {
      chk("Antigravity config 유효", st.harness.antigravity.configOk,
        st.harness.antigravity.configOk ? "플러그인 JSON 읽힘" : "플러그인 JSON 이 깨졌습니다 — 깨진 파일의 훅/MCP 만 조용히 빠집니다(fail-open)",
        "lively update");
    }
    if (st.harness.antigravity.configOk !== false && st.harness.antigravity.mcp !== null) {
      chk("Antigravity MCP 등록", st.harness.antigravity.mcp,
        st.harness.antigravity.mcp ? `lively 등록됨${st.harness.antigravity.transport ? ` (${st.harness.antigravity.transport})` : ""}` : "미등록", "lively update");
    }
  }
  // grok(#1701) — 배선(우리 훅 파일 lively-grok.json)·config 유효(그 JSON 파싱)·MCP 등록(config.toml 센티넬).
  //  연결(mcpConnected)은 항상 null 이라 체크를 만들지 않는다 — `grok mcp doctor --json` 이 있지만 실행 비용이
  //  미지수이고 grok 은 어떤 호출이든 설정 트리를 만든다(진단이 상태를 바꿈). 모르는 걸 pass/fail 로 단정하지 않는다.
  if (st.harness.grok.installed || st.harness.grok.wired) {
    chk("Grok Build 배선", st.harness.grok.wired,
      st.harness.grok.wired ? "hooks/lively-grok.json 있음" : "훅 미배선 — 훅이 하나도 안 돕니다", "lively install");
    if (st.harness.grok.configOk !== null) {
      chk("Grok Build config 유효", st.harness.grok.configOk,
        st.harness.grok.configOk ? "훅 JSON 읽힘" : "lively-grok.json 이 깨졌습니다 — grok 이 조용히 건너뛰어 우리 훅만 빠집니다(fail-open)",
        "lively update");
    }
    if (st.harness.grok.configOk !== false && st.harness.grok.mcp !== null) {
      chk("Grok Build MCP 등록", st.harness.grok.mcp,
        st.harness.grok.mcp ? `lively 등록됨${st.harness.grok.transport ? ` (${st.harness.grok.transport})` : ""}` : "미등록", "lively update");
    }
  }
  // cursor(#4927) — 배선(hooks.json 속 우리 어댑터 엔트리)·config 유효(Cursor 가 그 파일을 받아 주는 형태)·MCP 등록(mcp.json).
  //  연결(mcpConnected)은 null 이라 체크를 만들지 않는다(진단이 하네스를 띄우지 않는다는 규칙 — 위 gather 주석).
  if (st.harness.cursor.installed || st.harness.cursor.wired) {
    chk("Cursor 배선", st.harness.cursor.wired,
      st.harness.cursor.wired ? "~/.cursor/hooks.json 에 lively 엔트리 있음" : "훅 미배선 — 맥락 주입·조직 훅·기록 게이트가 하나도 안 돕니다", "lively update");
    if (st.harness.cursor.configOk !== null) {
      chk("Cursor 훅 파일 유효", st.harness.cursor.configOk,
        st.harness.cursor.configOk ? "Cursor 가 읽는 형태" : "~/.cursor/hooks.json 을 Cursor 가 못 읽습니다(JSON·version 숫자·문자열 속 // 금지) — 사용자 훅까지 전부 안 돕니다",
        "파일을 고친 뒤 lively update");
    }
    if (st.harness.cursor.mcp !== null) {
      chk("Cursor MCP 등록", st.harness.cursor.mcp,
        st.harness.cursor.mcp ? `lively 등록됨${st.harness.cursor.transport ? ` (${st.harness.cursor.transport})` : ""}` : "미등록", "lively update");
    }
  }
  // 조직 자산이 이 머신에 실제로 깔렸나(#1475) — 서버가 주는 수 ↔ 우리가 심은 수. 어긋나면 신고 전에 여기서 드러난다.
  //  ⚠ 자산은 설치기가 아니라 **세션 시작 훅**이 내린다 → 업데이트 직후엔 정상적으로 어긋날 수 있다(해결 문구에 그 사실을 담는다).
  for (const h of ["claude", "codex", "opencode", "antigravity", "grok", "cursor"]) {   // #4927 cursor · #1689 — opencode 도 종전 누락분 보강 · #1701 — grok
    const a = st.harness[h].assets;
    if (!a) continue;
    const kept = a.collision || 0;   // 같은 이름의 내 로컬 자산이 있어 조직 사본을 안 깐 것 = 정상(비파괴 정책)
    //  collision=null 이면 결손인지 충돌인지 못 가린다 → 경보는 유지하되 그 불확실성을 문구에 적는다.
    const note = kept ? ` · ${kept}건은 로컬 동명 자산이 가려 조직 사본 미배포(정상)`
      : (a.collision === null && a.local < a.server ? " · 로컬 충돌 여부는 확인 못 했습니다(배치표 미가용)" : "");
    chk(`조직 자산(${h})`, assetsSatisfied(a), `${a.local}/${a.server} 설치됨${note}`,
      "새 세션을 한 번 켜세요(세션 시작 훅이 내려받습니다). 그래도 0 이면 배선·권한 문제입니다");
  }
  if (st.kit.remote) chk("키트 최신", st.kit.current, st.kit.current ? String(st.kit.local) : `${st.kit.local || "(미설치)"} → ${st.kit.remote}`, "lively update");
  // 새 터미널에서 `lively` 가 잡히는지 — rc 배선이 안 됐으면 다음 창에서 못 찾는다.
  chk("lively PATH", has("lively"), has("lively") ? "OK" : "현 셸의 PATH 밖", RELOAD_SHELL_HINT);
  // 꺼진 폴더는 고장이 아니라 설정이다 — 실패로 세지 않되, «모두 정상» 인데 맥락이 안 들어오는 일이 없게 값을 보여 준다.
  if (st.recordScope?.scope) chk("기록 범위", true, scopeSummary(st.recordScope, (ok) => (ok ? "켜짐" : `꺼짐 — 쓰는 폴더에서: ${addHint()}`)));

  if (opts.json) { jsonOut({ status: st, checks }); return; }
  say(`\n${bold("라이블리 진단")}\n`);
  const w = Math.max(...checks.map((x) => cols(x.name)));
  for (const x of checks) {
    const pad = " ".repeat(Math.max(0, w - cols(x.name)));
    say(`  ${x.pass ? green("✓") : x.advisory ? yellow("!") : red("✗")} ${x.name}${pad}   ${x.pass ? dim(x.detail) : x.detail}`);
    if (!x.pass && x.fix) say(`    ${dim("→ 해결: ")}${bold(x.fix)}`);
  }
  const bad = checks.filter((x) => !x.pass && !x.advisory);
  say("");
  if (!bad.length) say(green("  모두 정상입니다."));
  else { say(yellow(`  ${bad.length}건 문제 — 위 '해결' 을 순서대로 실행하세요.`)); process.exitCode = 1; }
}

// ── selfcheck (#1505) — **AI 가 자기 세션과 대조할 사실**만 뽑아 준다. 판정은 AI 가 한다. ──
//  왜 CLI 인가: 이 로직을 사용가이드의 복붙 프롬프트에 코드로 실어 뒀더니 **LLM 이 50줄을 손으로 옮겨 적다
//   대괄호를 빠뜨려** 매 실행 결과가 달라졌다(실측). 더 나쁜 건 그 전사 오류를 '확인불가'로 보고해 라이블리
//   문제처럼 보이게 만든 것이다. 코드는 여기 두고 프롬프트는 `lively selfcheck` 한 줄만 부른다.
//  ⚠ 여기 담는 것은 **로컬 파일을 읽어야 아는 사실**뿐이다. 신원(whoami)·검색 동작·세션에 실제 노출된 스킬·
//   주입된 맥락은 MCP 와 AI 자기관측으로 얻으므로 **셸 없는 환경(웹·앱에서 MCP 만 연결)에서도** 점검이 성립한다.
//   그 경계를 지켜야 점검이 하네스를 안 가린다.
async function cmdSelfcheck(opts) {
  const out = {};
  let man = {}; try { man = JSON.parse(readFileSync(join(LIVELY, "managed-harness-assets.json"), "utf8")); } catch { /* 없으면 빈 것 */ }
  const hs = Object.keys(man);
  out.kit = readLively("kit-version") || null;
  out.assets = Object.fromEntries(hs.map((x) => [x, Object.entries(man[x] || {}).map(([id, v]) => ({ id, kind: v.kind, hash: v.hash, ws: v.ws ?? null, missing: !!(v.file && !existsSync(v.file)) }))]));
  const EV = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop", "Notification", "PreCompact", "PostCompact", "SessionEnd"];
  let fired = null; const cache = {};
  for (const e of EV) { try { const c = JSON.parse(readFileSync(join(LIVELY, `custom-hooks-${e}.json`), "utf8"));
    const n = (c.hooks || []).length; if (n) cache[e] = n;
    const s = Math.round((Date.now() - c.at) / 1000); if (!fired || s < fired.sec) fired = { sec: s, event: e }; } catch { /* 없으면 skip */ } }
  let runner = null; try { runner = readdirSync(join(LIVELY, "hooks")).filter((f) => f.endsWith(".mjs")).length; } catch { /* */ }
  out.hooks = { runner, cache, lastFired: fired };
  // 맥락은 **이번 세션이 실제로 받은 것**이다(session-preload 가 fetch 성공분을 여기 굳힌다) — 서버 preview 가 아니다.
  const ctx = readLively("context.md");
  const secs = []; let cur = null;
  for (const line of ctx.split("\n")) { if (line.startsWith("## ")) { cur = { title: line.slice(3), items: 0 }; secs.push(cur); } else if (cur && line.startsWith("- ")) cur.items++; }
  out.context = { sections: secs, chars: ctx.length };
  // ── 서버 대조 — 네트워크가 필요하다. 막히면 이 블록만 접고 위 로컬 사실은 그대로 유효하다(하네스 샌드박스). ──
  const norm = (s) => crypto.createHash("sha256").update(String(s).replace(/\s+/g, "")).digest("hex").slice(0, 12);
  out.server = null;
  if (gateway() && token()) {
    const h = hs[0] || "claude";
    try {
      const srv = (await api(`/api/ui/org/runner/assets?harness=${encodeURIComponent(h)}`, { timeoutMs: 8000 })).assets || [];
      // 받은 목록엔 내가 속한 다른 워크스페이스 몫(ws)도 있다 — 이 조회가 본 워크스페이스(current)의 몫만 대조하고 나머지는 수만 적는다.
      //  current 를 못 받으면 가르지 않는다(종전처럼 전부 대조).
      const cur = String((await api("/api/ui/me/workspaces", { timeoutMs: 8000 }).catch(() => null))?.current || "").trim().toLowerCase() || null;
      const all = out.assets[h] || [];
      const local = cur ? all.filter((a) => !a.ws || a.ws === cur) : all;
      out.workspace = cur;
      const lm = new Map(local.map((a) => [a.id, a.hash]));
      out.server = { harness: h, assets: srv.length,
        sameHash: srv.length === local.length && srv.every((a) => lm.get(a.id) === a.content_hash),
        notLocal: srv.filter((a) => !lm.has(a.id)).map((a) => `${a.kind}:${a.id}`),
        mismatch: srv.filter((a) => lm.has(a.id) && lm.get(a.id) !== a.content_hash).map((a) => `${a.kind}:${a.id}`),
        stale: local.filter((a) => !srv.some((s) => s.id === a.id)).map((a) => a.id),
        otherWorkspaces: all.length - local.length };
      const c = (await api("/api/ui/org/preview", { timeoutMs: 8000 }))?.context || "";
      out.server.contextFresh = norm(c) === norm(ctx);
    } catch (e) { out.server = { error: e.message }; }
  }
  if (opts.json) { jsonOut(out); return; }
  say(`\n${bold("라이블리 배선 점검")} ${dim("— 아래는 사실이다. 지금 이 세션에 실제로 무엇이 보이는지와 대조해 판정하라.")}\n`);
  say(`  키트          ${out.kit || dim("(없음)")}`);
  if (!hs.length) say(`  자산          ${yellow("매니페스트 없음 — 이 머신에 조직 자산이 한 번도 안 깔렸다")}`);
  for (const x of hs) {
    const l = out.assets[x], miss = l.filter((a) => a.missing);
    say(`  자산 ${x.padEnd(8)} ${l.length ? green(`${l.length}개`) : yellow("0개 — 이 하네스에 하나도 안 깔렸다")}${miss.length ? "  " + yellow(`파일없음 ${miss.length}개`) : ""}`);
    if (l.length) say(`    ${dim(l.map((a) => `${a.kind}:${a.id}${a.ws && out.workspace && a.ws !== out.workspace ? `@${a.ws}` : ""}`).join(" "))}`);
    for (const a of miss) say(`    ${red("✗")} ${a.id}`);
  }
  if (hs.length > 1) say(`  ${dim("↑ whoami 의 session.harness 와 같은 줄을 보라 — 다른 줄은 이 PC 의 다른 하네스 것이다.")}`);
  say(`  훅            러너 ${out.hooks.runner ?? "?"}개 · 캐시 ${Object.entries(out.hooks.cache).map(([e, n]) => `${e}=${n}`).join(" ") || dim("없음")} · 마지막 발화 ${fired ? `${fired.sec}초 전(${fired.event})` : dim("기록없음")}`);
  say(`  맥락          ${secs.length ? secs.map((s) => `${s.title}(${s.items})`).join(" · ") : yellow("context.md 없음 — 주입이 한 번도 성공한 적 없다")}`);
  if (!out.server) say(`  서버 대조     ${dim("생략(게이트웨이·토큰 없음) — 위 로컬 사실로 판정하라")}`);
  else if (out.server.error) say(`  서버 대조     ${yellow("생략")} ${dim(out.server.error)}\n                ${dim("네트워크가 막힌 것이지 배선 고장이 아니다(하네스 샌드박스일 수 있다) — 위 로컬 사실로 판정하라")}`);
  else {
    say(`  서버 대조     ${out.server.harness} · 자산 ${out.server.assets}개 ${out.server.sameHash ? green("· 로컬과 해시까지 동일") : yellow("· 로컬과 다름")}`);
    for (const x of out.server.notLocal) say(`    ${red("✗")} 로컬에 없음 ${x}`);
    for (const x of out.server.mismatch) say(`    ${yellow("·")} 내용 다름 ${x} ${dim("(다음 세션에 갱신된다)")}`);
    for (const x of out.server.stale) say(`    ${yellow("·")} 서버에 없음(잔재) ${x}`);
    if (out.server.otherWorkspaces) say(`                ${dim(`다른 워크스페이스 몫 ${out.server.otherWorkspaces}개는 대조하지 않았다(그 워크스페이스 세션에서 확인)`)}`);
    say(`                맥락 ${out.server.contextFresh ? green("= 이 세션이 받은 것(최신)") : yellow("≠ 세션 시작 뒤 서버가 바뀜 — 다음 세션에 반영")}`);
  }
  say("");
}

// ── 실행 모드(#1007+) — 이 세션이 라이블리와 얼마나 상호작용하나. CLI 가 모드 이름을 env 플래그로 번역한다. ──
//  normal   : 주입 ○ / 쓰기 ○ (기본)
//  readonly : 주입 ○ / 쓰기 ✗ (게이트웨이가 x-lively-mode=readonly 로 쓰기 툴 소거 · REST 403)
//  incognito: 주입 ✗ / 읽기 ✗ / 쓰기 ✗ (게이트웨이가 x-lively-mode=incognito 로 lively 툴 0개+전체 차단 = 사실상 연결없음) + 훅 off
const MODES = ["normal", "readonly", "incognito"];
const MODE_FILE = "mode";
const MODE_PENDING_FILE = "mode-local-pending";
// 디폴트 모드(~/.lively/mode) — 유효하지 않거나 없으면 normal.
function defaultMode() { const m = readLively(MODE_FILE); return MODES.includes(m) ? m : "normal"; }
function localMachineId() {
  const cur = readLively("machine-id");
  if (/^[a-f0-9-]{8,64}$/i.test(cur)) return cur;
  try { const id = crypto.randomUUID(); writeLively("machine-id", id + "\n"); return id; }
  catch { return ""; }
}
// 웹 기본값은 하네스를 띄우기 **전**에 당긴다. incognito 는 LIVELY_OFF 로 세션훅 자체가 멈추므로 훅에서
// 이 값을 당기면 웹에서 다시 켤 수 없다. 서버가 안 닿으면 마지막 로컬값을 보존한다.
// `lively mode` 가 오프라인에서 바뀌었으면 pending 이 남는다 — 다음 온라인 run 이 그 로컬 선택을 먼저 서버에 올린다.
async function syncDefaultMode() {
  const local = defaultMode();
  const machineId = localMachineId();
  if (!machineId) return local;
  const pending = readLively(MODE_PENDING_FILE);
  if (MODES.includes(pending)) {
    try {
      await api("/api/ui/me/local-mode", { timeoutMs: 1500, method: "POST", body: { machine_id: machineId, mode: pending } });
      rmSync(join(LIVELY, MODE_PENDING_FILE), { force: true });
      return pending;
    } catch { return local; }
  }
  try {
    const out = await api(`/api/ui/me/local-mode?machine_id=${encodeURIComponent(machineId)}`, { timeoutMs: 1500 });
    const remote = out?.preference?.mode;
    if (!MODES.includes(remote)) return local; // 명시값 부재·잡값은 로컬을 덮지 않는다.
    if (remote !== local) writeLively(MODE_FILE, remote + "\n");
    return remote;
  } catch { return local; }
}
// rest 에서 모드 플래그(--mode M / --readonly / --incognito / --normal)를 뽑고 나머지를 돌려준다. 플래그 없으면 디폴트, 여러 개면 마지막이 이긴다.
function extractMode(rest, fallback = defaultMode()) {
  let mode = null; const out = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--mode") { const v = rest[++i]; if (!MODES.includes(v)) die(`--mode 는 ${MODES.join("|")} 중 하나여야 합니다.`, 2); mode = v; }
    else if (a === "--readonly" || a === "--read-only") mode = "readonly";
    else if (a === "--incognito") mode = "incognito";
    else if (a === "--normal") mode = "normal";
    else out.push(a);
  }
  return { mode: mode ?? fallback, rest: out };
}
// 이번 실행에서 모드를 명시했다면 웹 기본값을 조회하지 않는다. 특히 --incognito 는
// "연결을 끄고 시작"하겠다는 clean-room 선택이므로, 시작 전 기본값 조회조차 발생하면 안 된다.
function hasExplicitMode(rest) {
  return rest.some((a) => a === "--mode" || a === "--readonly" || a === "--read-only" || a === "--incognito" || a === "--normal");
}
// 모드 → 세션 env(하네스가 상속 → MCP 헤더 x-lively-mode 가 이 env 를 확장 → 게이트웨이 강제). 단일 헤더라 미래 모드 추가 시 재등록 불요(#1007+). incognito 는 LIVELY_OFF 로 훅(주입·넛지)도 끈다.
//  ⚠ **전이기 dual-env**: 새 LIVELY_MODE(주 신호) 와 함께 구 LIVELY_READONLY/LIVELY_INCOGNITO 도 세팅한다 — 이 사용자의 claude.json MCP 설정에
//   x-lively-mode 헤더가 아직 전파 안 된 경우(구 x-lively-readonly/incognito 헤더만 있음, self-update 1세션 지연)에도 격리가 fail-open 되지 않게.
//   x-lively-mode 헤더가 있으면 게이트웨이 modeFromHeaders 가 그걸 우선한다(구 env 는 무해). 전파 완료 후 구 env 는 후속 정리에서 제거(#1021).
function modeEnv(mode) {
  if (mode === "readonly") return { LIVELY_MODE: "readonly", LIVELY_READONLY: "1" };
  if (mode === "incognito") return { LIVELY_MODE: "incognito", LIVELY_INCOGNITO: "1", LIVELY_OFF: "1" };
  return {};
}

// `lively run [--mode M | --readonly | --incognito] [<프로젝트#> [work.mjs 인자…] | [--harness claude|codex|opencode|antigravity|grok|cursor] [하네스 인자…]]`
//  · 프로젝트# 있으면 work.mjs(공유폴더 pull · 레포 clone/worktree · 하네스 실행) — 종전 표면.
//  · 없으면 하네스를 **바로** 실행한다(프로젝트 없이 — 사용자 요청). 기본 claude, --harness 로 변경.
//  두 경로 모두 모드 env 를 세팅 → 그 세션만 읽기전용/인코그니토가 헤더로 게이트웨이에 전달된다(per-session).
async function cmdRun(rest0) {
  const syncedDefault = hasExplicitMode(rest0) ? defaultMode() : await syncDefaultMode();
  const { mode, rest } = extractMode(rest0, syncedDefault);
  //  LIVELY_RUN=1 — `lively run` 으로 띄운 세션은 «라이블리가 띄운 세션» 이다(#5016, 상민님 2026-10-26): 사람이 라이블리로 켜겠다고
  //   고른 것이라 폴더와 무관하게 기록 범위 안이다(hooks/record-scope.mjs 판정 ①). 모드(--readonly·--incognito)는 그대로 따른다.
  const env = { ...process.env, ...modeEnv(mode), LIVELY_RUN: "1" };
  const badge = mode === "normal" ? "" : dim(` [${mode}]`);
  const onExit = (child) => child.on("exit", (code, sig) => process.exit(sig ? 1 : (code ?? 0)));
  // 프로젝트# → work.mjs (종전 동작 보존, 모드 env 만 추가)
  if (rest.length && /^\d+$/.test(rest[0])) {
    const work = join(process.env.LIVELY_MACHINE_HOME || HOME, ".lively", "work.mjs");
    if (!existsSync(work)) die("work.mjs 가 없습니다 — `lively install` 로 키트를 설치하세요.");
    say(dim(`프로젝트 #${rest[0]} 열기`) + badge);
    onExit(spawn(process.execPath, [work, ...rest], { stdio: "inherit", env }));
    return;
  }
  // 프로젝트# 없음 → 하네스 직접 실행. --harness <name> 로 선택(기본 claude), 나머지는 하네스에 그대로 넘긴다.
  let harness = "claude"; const args = [];
  for (let i = 0; i < rest.length; i++) { if (rest[i] === "--harness") harness = rest[++i] || harness; else args.push(rest[i]); }
  // 하네스 id ≠ 바이너리 이름인 칸(#4927): antigravity=agy · cursor=cursor-agent(harness-registry 의 bin 축과 같은 값).
  const bin = ({ antigravity: "agy", cursor: "cursor-agent" })[harness] || harness;
  if (!has(bin)) die(`${harness} 이(가) 설치돼 있지 않습니다.`, 2);
  say(dim(`${harness} 실행`) + badge);
  // WIN: .cmd 셰임이라 shell 필요(work.mjs:259 동형) — 셸 경유이므로 명령·인자를 **둘 다** 인용한다(#1087).
  const [hc, ha] = WIN ? winSpawnArgs(bin, args) : [bin, args];
  onExit(spawn(hc, ha, { stdio: "inherit", env, ...(WIN ? { shell: true } : {}) }));
}

// `lively mode [normal|readonly|incognito]` — 디폴트 실행 모드 조회/설정(~/.lively/mode). lively run 이 --mode 없을 때 이걸 읽는다.
async function cmdMode(rest0) {
  //  `--session <id>` — 이 세션의 상태를 볼 때만 쓴다(없으면 하네스가 셸에 싣는 세션 id — shellSession). 기본 모드를 바꾸는 인자가 아니다.
  const si = rest0.indexOf("--session");
  const sessArg = si > -1 ? String(rest0[si + 1] || "") : "";
  const rest = si > -1 ? rest0.filter((_, i) => i !== si && i !== si + 1) : rest0;
  const m = rest[0];
  if (!m) {
    const cur = defaultMode();
    //  AI 세션 안에서 부르면(/lively-mode 가 인자 없이 부른다) 이 세션의 지금 상태를 먼저 말한다 — on · readonly · off.
    const sidNow = sessArg || shellSessionId();
    if (sidNow) {
      try {
        const rs = await loadRecordScope();
        if (rs.isSessionId(sidNow) && typeof rs.sessionModeNow === "function") {
          const st = rs.sessionModeNow({ env: process.env, sid: sidNow, lively: LIVELY });
          const label = st.mode === "incognito" ? "off(꺼짐)" : st.mode === "readonly" ? "readonly(읽기전용)" : "on(켜짐)";
          say(`이 세션: ${bold(label)}${st.from === "env" ? dim(" — 열 때 정한 모드") : st.from === "mark" ? dim(" — 이 세션 안에서 바꿈") : ""}`);
          say(dim(`  바꾸기: lively on | off | readonly  (AI 세션 안에서는 ${modeHere()} on | off | readonly)`));
        }
      } catch { /* 세션 상태는 덤이다 — 못 읽어도 기본 모드는 보인다 */ }
    }
    say(`디폴트 실행 모드: ${bold(cur)}`);
    say(dim(`  변경: lively mode <${MODES.join("|")}>   ·   일회성: lively run --readonly  /  --incognito  /  --normal`));
    return;
  }
  if (!MODES.includes(m)) die(`모드는 ${MODES.join("|")} 중 하나여야 합니다.`, 2);
  //  `lively mode <모드> --session <id>` 는 «이 세션을 바꾼다» 로 읽히는데 실제로는 이 컴퓨터의 기본 모드를 바꾼다 — 조용히 받지 않는다.
  if (si > -1) die("lively mode <모드> 는 lively run 으로 여는 세션의 기본 모드를 바꿉니다(--session 을 받지 않습니다).\n  이 세션을 바꾸려면: lively on | off | readonly --session <id>", 2);
  mkdirSync(LIVELY, { recursive: true });
  writeLively(MODE_FILE, m + "\n");
  // 로컬 선택이 웹의 옛 값에 되덮이지 않게 먼저 pending 을 남기고, 서버 반영 성공 뒤에만 지운다.
  writeLively(MODE_PENDING_FILE, m + "\n");
  let synced = false;
  const machineId = localMachineId();
  if (machineId) {
    try {
      await api("/api/ui/me/local-mode", { timeoutMs: 1500, method: "POST", body: { machine_id: machineId, mode: m } });
      rmSync(join(LIVELY, MODE_PENDING_FILE), { force: true });
      synced = true;
    } catch { /* 오프라인 복구는 로컬에서 성립 — 다음 run 이 재시도 */ }
  }
  const hint = m === "incognito" ? "  (주입·읽기·쓰기 모두 off — 클린룸)" : m === "readonly" ? "  (읽기 O · 쓰기 X)" : "  (주입·읽기·쓰기 모두 on)";
  say(green(`디폴트 실행 모드 → ${bold(m)}`) + dim(hint));
  if (!synced) say(dim("  웹 설정 동기화는 다음 온라인 실행 때 다시 시도합니다."));
}

// ── 기록 범위(#5016) — `lively scope` · `lively work-root` ─────────────────────
//  이 컴퓨터에서 라이블리를 어느 폴더에서 켤지 다룬다. 방식은 조직(관리자)이 정한다 — «작업 폴더에서만(기본 꺼짐 · 허용 목록)» 이면
//  허용 목록에 든 폴더만, «어디서나(기본 켜짐 · 제외 목록)» 면 제외 목록에 든 폴더만 빼고 켠다. 이 컴퓨터는 **목록만** 바꾼다.
//  `work-root add|remove` 는 방식에 맞춰 «여기 켜기|끄기» 를 한다(/lively-connect·/lively-disconnect 가 부르는 것):
//   작업 폴더에서만 — add = 허용 목록에 더함 · remove = 허용 목록에서 뺌.   어디서나 — add = 제외 목록에서 뺌 · remove = 제외 목록에 더함.
//   조직 줄은 지울 수 없다 — 빼면 이 컴퓨터에서만 끄고, 끈 조직 줄을 다시 더하면 켠다(서버 src/org/store/record-scope.ts).
//  판정·사본 파일 규칙은 hooks/record-scope.mjs 하나다(설치 자리 ~/.lively/hooks/ — 이 파일은 ~/.lively/lib/ 에서 ../hooks 로 찾는다).
//  바꾸면 서버(정본)에 먼저 올리고, 못 닿으면 사본에 pending 으로 쌓는다 — 다음 세션 시작 훅이 올린다(lively mode 와 같은 규약).
//  열려 있는 세션에도 바로 닿는다: MCP 프록시가 사본을 주기적으로 다시 읽고, 훅은 매번 사본을 읽는다.
async function loadRecordScope() {
  try { return await import(new URL("../hooks/record-scope.mjs", import.meta.url).href); }
  catch { die("이 설치엔 기록 범위 모듈이 없습니다 — `lively update` 로 키트를 최신으로 받으세요."); }
}
const SCOPE_LABEL = { work_folders: "작업 폴더에서만", anywhere: "어디서나(제외 폴더 빼고)" };
const SCOPE_ADMIN_PLACE = "웹 관리 ▸ AI 능력 ▸ 스킬 · 훅 ▸ 기록 범위";
// 기록 범위 현황 — 설치 끝 안내·status·doctor 가 같은 값을 본다. 판정 모듈이 없는 옛 설치면 null 이다(진단은 여기서 죽으면 안 된다).
//  roots = 지금 방식에서 쓰는 목록의 줄 수(작업 폴더에서만 → 작업 폴더 · 어디서나 → 제외 폴더).
async function recordScopeState() {
  try {
    const rs = await import(new URL("../hooks/record-scope.mjs", import.meta.url).href);
    const settings = rs.effectiveSettings(LIVELY);
    const dir = sessionFolderOf(rs);
    const d = rs.decideRecordScope({ env: process.env, dir, lively: LIVELY });
    const roots = settings?.scope === "anywhere"
      ? (typeof rs.excludeRootsOf === "function" ? rs.excludeRootsOf(LIVELY, settings).length : 0)
      : rs.workRootsOf(LIVELY, settings).length;
    return { scope: settings?.scope ?? null, roots, dir, inScope: d.inScope, reason: d.reason };
  } catch { return null; }
}
// 사람이 읽는 한 줄 — 켜짐·꺼짐 표기만 표면마다 다르다(status 는 색, doctor 는 할 일까지).
const scopeSummary = (sc, onOff) => `${SCOPE_LABEL[sc.scope]} · ${sc.scope === "anywhere" ? "제외 폴더" : "작업 폴더"} ${sc.roots}개 · 지금 폴더 ${onOff(sc.inScope)}`;
// 등록·삭제 결과를 서버에 올렸는지 한 줄로 — 못 올렸으면 언제 다시 하는지까지 말한다.
const syncNote = (synced) => synced ? "" : dim("\n  지금은 서버에 못 닿아 이 컴퓨터에만 저장했습니다 — 다음 세션 시작 때 서버(웹 설정)에도 올립니다.");
//  켠 뒤 «지금 열려 있는 세션» 에 무엇이 붙나 — 클로드는 도구까지 다음 메시지부터다(MCP 프록시가 tools/list_changed 로 목록을 다시 받게 한다).
//   코덱스는 세션 중 도구 목록 갱신을 아직 지원하지 않아(mcp_tool_list_changed — codex-rs features/src/lib.rs @rust-v0.172.0 · @rust-v0.177.4
//   모두 UnderDevelopment · 기본 꺼짐) 맥락·기록만 다음 메시지부터고 도구는 새 세션부터다(hooks/record-scope.mjs outsideNotice 와 같은 말).
//   세션을 열 때 이미 받은 도구는 프록시가 호출마다 범위를 보므로 그대로 다시 쓴다. 이 CLI 를 부른 세션이 코덱스일 때만 바꾼다(shellSession).
const joinedNote = () => inCodexSession()
  ? "  이 폴더와 그 아래에서 연 AI 는 라이블리에 연결됩니다. 지금 이 코덱스 세션은 맥락·기록이 다음 메시지부터 붙고, 라이블리 도구는 새 세션부터 보입니다(코덱스가 세션 중 도구 목록 갱신을 아직 지원하지 않습니다 — 세션을 열 때 이미 보이던 도구는 그대로 씁니다)."
  : "  이 폴더와 그 아래에서 연 AI 는 라이블리에 연결됩니다. 지금 열려 있는 세션은 다음 메시지부터 연결됩니다.";
const unsyncedNote = (s) => s ? "" : dim(" (서버에서 아직 받아 오지 않았습니다 — 지금은 종전처럼 어디서나 켜집니다)");

// `lively scope` — 이 컴퓨터의 기록 범위 조회. 방식은 조직이 정한다 — 인자를 주면 어디서 바꾸는지 알려 주고 끝낸다.
// «지금 폴더» 는 훅과 같은 함수로 정한다 — 갈리면 `work-root list` 의 켜짐/꺼짐이 실제 세션과 다르게 보인다.
const sessionFolderOf = (rs) => rs.sessionDirOf({ env: process.env, cwd: process.cwd() });

async function cmdScope(rest) {
  const rs = await loadRecordScope();
  const arg = String(rest[0] || "").trim();
  if (arg) {
    die(`기록 방식(작업 폴더에서만 | 어디서나)은 조직 관리자가 정합니다 — ${SCOPE_ADMIN_PLACE}.\n`
      + "  이 컴퓨터에서는 목록만 바꿀 수 있습니다: lively work-root add|remove [경로] (/lively-mode on 기억 · /lively-mode off 기억)", 2);
  }
  return listScope(rs);
}

// 목록 보기 — `lively scope` · `lively work-root list` 가 같은 화면이다. 지금 방식에서 쓰는 목록을 먼저, 줄마다 출처를 붙인다.
function listScope(rs) {
  const s = rs.effectiveSettings(LIVELY);
  const mode = s?.scope || rs.DEFAULT_SCOPE;
  say(`이 컴퓨터의 기록 범위: ${bold(SCOPE_LABEL[mode])}${s ? dim(" (조직이 정한 방식)") : unsyncedNote(s)}`);
  const key = (p) => rs.rootKey(p, HOME);
  const org = s?.org || { work_roots: [], exclude_roots: [] };
  const off = (s?.off_roots || []).map(key);
  const tag = (list) => (r) => list.some((x) => key(x) === key(r)) ? dim("  (조직)") : "";
  if (mode === "anywhere") {
    say("제외 폴더 — 이 폴더와 그 아래에서 연 AI 는 라이블리가 꺼집니다:");
    const ex = s?.exclude_roots || [];
    if (!ex.length) say(dim("  (없음 — 모든 폴더에서 켜집니다)"));
    for (const r of ex) say(`  ${r}${tag(org.exclude_roots)(r)}`);
    const offEx = org.exclude_roots.filter((r) => !ex.some((x) => key(x) === key(r)));
    for (const r of offEx) say(dim(`  ${r}  (조직 · 이 컴퓨터에서 끔)`));
    say(dim("  제외 폴더 안이어도 라이블리 프로젝트 폴더(.lively/project.json)와 라이블리가 띄운 세션은 켜집니다."));
  } else {
    const synced = s?.work_roots || [];
    const legacy = rs.legacyRoots(LIVELY).filter((r) => !off.includes(key(r)) && !synced.some((x) => key(x) === key(r)));
    say("작업 폴더 — 이 폴더와 그 아래에서 연 AI 만 라이블리에 연결됩니다:");
    if (!synced.length && !legacy.length) say(dim("  (없음)"));
    for (const r of synced) say(`  ${r}${tag(org.work_roots)(r)}`);
    for (const r of legacy) say(`  ${r}${dim("  (~/.lively/work-roots 파일)")}`);
    for (const r of org.work_roots.filter((x) => off.includes(key(x)))) say(dim(`  ${r}  (조직 · 이 컴퓨터에서 끔)`));
    say(dim("  라이블리 프로젝트 폴더(.lively/project.json)와 라이블리가 띄운 세션은 등록하지 않아도 켜집니다."));
  }
  const here = sessionFolderOf(rs);
  const d = rs.decideRecordScope({ env: process.env, dir: here, lively: LIVELY });
  say(`지금 폴더(${here}): ${d.inScope ? green("켜짐") : yellow("꺼짐")}${d.inScope ? "" : dim(` — 켜기: ${addHint()}`)}`);
  say(dim(`  목록 바꾸기: lively work-root add|remove [경로] · 웹 «내 스킬 · 훅 ▸ 내 컴퓨터별 연결» · 방식은 ${SCOPE_ADMIN_PLACE}`));
}

/**
 * work-root add 의 폴더 준비(#5650) — 있으면 그대로, 없으면 **바로 위 폴더가 있을 때만** 한 단계 만든다.
 *  데스크톱 앱은 사람이 고른(또는 새로 이름 붙인) 작업 폴더를 넘긴다. 위 폴더까지 없으면 오타일 가능성이 커서 만들지 않는다
 *  (여러 단계를 몰래 만들면 엉뚱한 자리에 폴더 나무가 생긴다). 반환 { ok, created, error }. error 는 사람이 읽을 한 줄(합니다체).
 */
export function prepareWorkRootDir(target) {
  try {
    if (existsSync(target)) return statSync(target).isDirectory() ? { ok: true, created: false } : { ok: false, created: false, error: `폴더가 아니라 파일입니다: ${target}` };
    const parent = dirname(target);
    if (!existsSync(parent) || !statSync(parent).isDirectory()) return { ok: false, created: false, error: `폴더가 없고, 만들 위 폴더도 없습니다: ${target}` };
    mkdirSync(target);
    return { ok: true, created: true };
  } catch (e) {
    return { ok: false, created: false, error: `폴더를 만들지 못했습니다: ${target} (${e?.code || e?.message || e})` };
  }
}

// `lively work-root [list | add [경로] | remove [경로]]` — 이 폴더에서 라이블리 켜기·끄기(방식에 맞춰 목록을 바꾼다). 경로를 빼면 지금 세션 폴더다.
//  `/lively-connect`(클로드)·`$lively-connect`(코덱스 스킬)가 부르는 것이 `add`, `/lively-disconnect`·`$lively-disconnect` 가 부르는 것이 `remove` 다.
async function cmdWorkRoot(rawRest) {
  //  전역 플래그(--json-events 등)는 경로가 아니다 — 안 거르면 `work-root add --json-events` 가 «--json-events» 라는 폴더를 등록하려 든다.
  const rest = rawRest.filter((a) => a !== "--json-events");
  const rs = await loadRecordScope();
  const sub = rest[0] || "list";
  if (sub === "list") return listScope(rs);
  if (sub !== "add" && sub !== "remove") die("사용법: lively work-root [list | add [경로] | remove [경로]]", 2);
  const s = rs.effectiveSettings(LIVELY);
  const target = resolve(rest[1] ? rs.expandHome(String(rest[1]), HOME) : sessionFolderOf(rs));
  const key = (p) => rs.rootKey(p, HOME);
  //  루트(/)나 홈 전체 — 작업 폴더로 넣으면 사실상 «어디서나» 고, 제외 폴더로 넣으면 사실상 «전부 끔» 이다. 조용히 받지 않는다.
  const whole = key(target) === key("/") || key(target) === key(HOME) || /^[A-Za-z]:[\\/]?$/.test(target);
  const change = (c) => rs.changeScopeSettings({ lively: LIVELY, gw: gateway(), token: token(), send: fetch, machineId: localMachineId(), ...c });
  //  조직 줄은 서버가 원래 글자(예: ~/company)로 견준다 — 이 컴퓨터에서 편 경로가 아니라 그 줄 그대로 보낸다.
  const orgLine = (list) => (list || []).find((x) => key(x) === key(target));
  //  add 는 묻지 않는다(앱이 --json-events 로 부른다). 없는 폴더는 바로 위 폴더가 있을 때만 만든다(prepareWorkRootDir).
  //  결과는 이벤트 모드에서 result 로도 싣는다 — 앱이 사람용 문구를 긁지 않고 무엇을 했는지 읽게.
  let created = false;
  if (sub === "add") {
    const prep = prepareWorkRootDir(target);
    if (!prep.ok) die(prep.error, 2);
    created = prep.created;
    if (created) say(dim(`  폴더를 만들었습니다: ${target}`));
  }
  const report = (outcome, synced = true) => { if (EV) EV.result({ action: sub, path: target, created, outcome, synced }); };
  if ((s?.scope || rs.DEFAULT_SCOPE) === "anywhere") return workRootAnywhere({ rs, s, sub, target, key, whole, change, orgLine, report });

  const synced = s?.work_roots || [];
  const off = (s?.off_roots || []).map(key);
  const legacy = rs.legacyRoots(LIVELY).filter((r) => !off.includes(key(r)));
  if (sub === "add") {
    if (whole) die(`${target} 를 통째로 등록하면 그 아래 모든 폴더에서 라이블리가 켜집니다. 그게 필요하면 조직 관리자에게 «어디서나» 방식을 요청하세요 — ${SCOPE_ADMIN_PLACE}.`, 2);
    if (synced.some((r) => key(r) === key(target)) || legacy.some((r) => key(r) === key(target))) {
      say(green(`이미 작업 폴더입니다: ${target}`));
      report("already");
      return;
    }
    const offOrg = (s?.off_roots || []).find((x) => key(x) === key(target));   // 이 컴퓨터에서 끈 조직 줄이면 그 줄을 다시 켠다
    const r = await change({ add: [offOrg || target] });
    say(green(offOrg ? `✓ 조직 작업 폴더를 이 컴퓨터에서 다시 켰습니다: ${bold(offOrg)}` : `✓ 작업 폴더로 등록했습니다: ${bold(target)}`));
    say(dim(joinedNote()) + syncNote(r.synced));
    report(offOrg ? "reenabled" : "added", r.synced);
    return;
  }
  // remove — 목록에 그 경로 그대로 있어야 지운다. 위 폴더 등록·프로젝트 표식으로 켜진 거라면 무엇 때문인지 알려 준다.
  const inSynced = synced.find((r) => key(r) === key(target));
  const inLegacy = legacy.find((r) => key(r) === key(target));
  if (!inSynced && !inLegacy) {
    const d = rs.decideRecordScope({ env: { ...process.env, LIVELY_SESSION_ID: "", LIVELY_RUN: "" }, dir: target, lively: LIVELY });
    if (d.reason === "work_root") say(yellow(`이 폴더는 등록된 ${bold(d.root)} 아래라서 켜져 있습니다 — 끄려면: lively work-root remove "${d.root}"`));
    else if (d.reason === "project") say(yellow(`이 폴더는 라이블리 프로젝트 폴더(${d.root})라서 켜져 있습니다 — 목록에서 뺄 것이 없습니다.`));
    else say(`작업 폴더 목록에 없습니다: ${target}`);
    return;
  }
  let r = { synced: true };
  const isOrg = !!orgLine(s?.org?.work_roots);
  if (inSynced) r = await change({ remove: [inSynced] });
  if (inLegacy) {
    const file = join(LIVELY, "work-roots");
    const lines = readFileSync(file, "utf8").split(/\r?\n/).filter((l) => !(l.trim() && !l.trim().startsWith("#") && key(l.trim()) === key(inLegacy)));
    writeFileSync(file, lines.join("\n"));
  }
  say(green(isOrg ? `✓ 조직 작업 폴더를 이 컴퓨터에서 껐습니다: ${bold(target)}` : `✓ 작업 폴더에서 뺐습니다: ${bold(target)}`)
    + dim("\n  이 폴더에서 연 AI 는 이제 라이블리에 연결되지 않습니다(열려 있는 세션도 곧 도구가 내려갑니다).") + syncNote(r.synced));
  if (isOrg) say(dim("  (조직 목록에는 남아 있습니다 — 다른 컴퓨터·다른 사람은 그대로입니다. 다시 켜려면: lively work-root add)"));
  //  서버에 없는 손 편집 줄(~/.lively/work-roots)은 이 컴퓨터 파일에서만 뺀다.
  else if (inLegacy && !inSynced) say(dim("  (~/.lively/work-roots 파일에서 뺀 줄입니다.)"));
}

// «어디서나» 방식 — add = 제외 목록에서 빼기(켜기) · remove = 제외 목록에 넣기(끄기).
async function workRootAnywhere({ rs, s, sub, target, key, whole, change, orgLine, report = () => {} }) {
  const ex = s?.exclude_roots || [];
  const inEx = ex.find((r) => key(r) === key(target));
  if (sub === "add") {
    if (inEx) {
      const isOrg = !!orgLine(s?.org?.exclude_roots);
      const r = await change({ exclude_remove: [inEx] });
      say(green(isOrg ? `✓ 조직 제외 폴더를 이 컴퓨터에서 껐습니다(이제 켜집니다): ${bold(inEx)}` : `✓ 제외 목록에서 뺐습니다: ${bold(inEx)}`));
      say(dim(joinedNote()) + syncNote(r.synced));
      report("unexcluded", r.synced);
      return;
    }
    const d = rs.decideRecordScope({ env: { ...process.env, LIVELY_SESSION_ID: "", LIVELY_RUN: "" }, dir: target, lively: LIVELY });
    if (d.reason === "excluded") {
      say(yellow(`이 폴더는 제외 폴더 ${bold(d.root)} 아래라서 꺼져 있습니다 — 켜려면 그 폴더를 제외 목록에서 빼야 합니다(그 아래 전부가 켜집니다): lively work-root add "${d.root}"`));
      report("under-excluded");
      return;
    }
    say(green(`이미 켜져 있습니다: ${target}`) + dim("\n  (이 컴퓨터는 «어디서나» 방식이라 제외 목록에 없는 폴더는 모두 켜집니다.)"));
    report("already");
    return;
  }
  // remove — 이 폴더를 제외 목록에 넣는다.
  if (inEx) { say(green(`이미 제외 폴더입니다: ${target}`)); return; }
  const d = rs.decideRecordScope({ env: { ...process.env, LIVELY_SESSION_ID: "", LIVELY_RUN: "" }, dir: target, lively: LIVELY });
  if (d.reason === "excluded") { say(green(`이미 꺼져 있습니다 — 제외 폴더 ${bold(d.root)} 아래입니다.`)); return; }
  const offOrg = (s?.org?.exclude_roots || []).find((x) => key(x) === key(target));   // 이 컴퓨터에서 끈 조직 제외 줄이면 그 줄을 다시 켠다
  const r = await change({ exclude_add: [offOrg || target] });
  say(green(offOrg ? `✓ 조직 제외 폴더를 이 컴퓨터에서 다시 켰습니다: ${bold(offOrg)}` : `✓ 제외 목록에 넣었습니다: ${bold(target)}`)
    + dim("\n  이 폴더와 그 아래에서 연 AI 는 이제 라이블리에 연결되지 않습니다(열려 있는 세션도 곧 도구가 내려갑니다).") + syncNote(r.synced));
  //  홈·디스크 맨 위를 통째로 — 받되(상민님 2026-11-18: 기억시키는 건 사람이 고른 것이다) 무엇이 꺼졌는지 숨기지 않는다.
  if (whole) say(yellow(`  ⚠ ${target} 는 이 컴퓨터의 거의 모든 폴더를 품습니다 — 라이블리 프로젝트 폴더 말고는 어디서 열어도 꺼집니다. 되돌리기: lively on --remember "${target}"`));
  if (d.reason === "project") say(dim(`  (이 폴더는 라이블리 프로젝트 폴더(${d.root})라 제외해도 켜집니다.)`));
}

// ── 스위치 — `lively off` · `lively on` (상민님 2026-11-18) ───────────────────────
//  /lively-mode on|off(코덱스 $lively-mode · 별칭 /lively-connect·/lively-disconnect)가 부르는 것. 기본은 **이 세션만**이다 — 스위치를 누른
//  그 대화만 끄고 켠다. 이후 세션까지 기억시키려면 `--remember`(= work-root remove|add — 그 폴더와 그 아래 전부, 이 컴퓨터에 남는다).
//  세션은 `--session <id>`(시작 알림이 AI 에게 준 명령에 실려 온다) 또는 하네스가 셸에 싣는 세션 id(shellSession)로 안다.
//  표식·판정은 hooks/record-scope.mjs «이 세션만 끄기» — 훅은 그 세션에서 멈추고, 라이블리 도구 호출은 러너가 막는다.

/**
 * 셸에서 «이 세션» — 하네스가 셸 명령에 싣는 세션 id. 표식(~/.lively/session-off/<id>)은 훅이 **훅 입력의 session_id** 로 읽으므로
 *  그것과 같은 값이어야 한다.
 *   · 클로드: CLAUDE_CODE_SESSION_ID(= 훅 입력 session_id — 종전 그대로).
 *   · 코덱스: 셸 명령마다 CODEX_SESSION_ID(뿌리 세션 id — 서브에이전트 스레드도 뿌리 것을 같이 쓴다)와 CODEX_THREAD_ID(그 스레드)를 싣는다
 *     (codex-rs core/src/exec_env.rs inject_session_env · unified_exec/process_manager.rs @rust-v0.172.0 — 0.177.4 도 같다). 훅 입력의
 *     session_id 는 뿌리 세션 id 다(core/src/hook_runtime.rs sess.session_id() — «session_id is equal to the root thread's ID»,
 *     session/session.rs). 그래서 CODEX_SESSION_ID 가 먼저다 — 서브에이전트 셸에서 CODEX_THREAD_ID 를 쓰면 훅이 모르는 id 에 표식을 세운다.
 *     CODEX_THREAD_ID 는 CODEX_SESSION_ID 가 없던 판(0.150 전 — 그땐 뿌리 스레드 셸만 있다)의 폴백이다.
 *   · 둘 다 있으면(한쪽 하네스 셸에서 다른 쪽을 띄워 env 를 상속) 띄운 하네스(LIVELY_HARNESS stamp, 없으면 claude) 것부터 —
 *     repo-worktree-core.mjs sessionKey 와 같은 순서. 실측 근거는 그 머리말(코덱스 셸이 띄운 claude 는 부모의 CODEX_* 를 상속한다).
 *  @returns {{ harness: "claude"|"codex", sid: string } | null} sid 꼴 검사(isSessionId)는 부르는 쪽이 한다(종전과 같다).
 */
export function shellSession(env = process.env) {
  const claude = String(env.CLAUDE_CODE_SESSION_ID || "").trim();
  const codex = String(env.CODEX_SESSION_ID || env.CODEX_THREAD_ID || "").trim();
  const order = String(env.LIVELY_HARNESS || "").trim().toLowerCase() === "codex"
    ? [["codex", codex], ["claude", claude]]
    : [["claude", claude], ["codex", codex]];
  const hit = order.find(([, sid]) => sid);
  return hit ? { harness: hit[0], sid: hit[1] } : null;
}
const shellSessionId = () => shellSession()?.sid || "";
//  이 CLI 를 부른 AI 세션이 코덱스인가 — 사람에게 돌려줄 문구(손잡이 이름 · 도구가 언제 붙나)를 하네스에 맞출 때만 쓴다.
const inCodexSession = () => shellSession()?.harness === "codex";
//  사람에게 가리키는 스위치 이름 — 클로드는 슬래시 커맨드, 코덱스는 스킬(`$lively-mode` — hooks/record-scope.mjs modeHint 와 같은 값).
const modeHere = () => (inCodexSession() ? "$lively-mode" : "/lively-mode");
function switchArgs(rest) {
  const o = { remember: false, yes: false, session: "", path: "" };
  for (let i = 0; i < rest.length; i++) {
    const a = String(rest[i]);
    if (a === "--remember") o.remember = true;
    else if (a === "--yes" || a === "-y") o.yes = true;
    else if (a === "--session") o.session = String(rest[++i] || "");
    else if (a.startsWith("--session=")) o.session = a.slice(10);
    else if (!a.startsWith("-") && !o.path) o.path = a;
    else die(`모르는 인자: ${a}\n사용법: lively on|off [--remember [경로]] [--session <id>] · lively readonly [--session <id>]`, 2);
  }
  return o;
}
const switchSession = (rs, o) => { const sid = o.session || shellSessionId(); return rs.isSessionId(sid) ? sid : ""; };

async function cmdOff(rest) {
  const rs = await loadRecordScope();
  const o = switchArgs(rest);
  //  경로를 적었으면 폴더 이야기다 — 세션은 폴더를 고르지 않는다. 둘을 섞은 명령은 받지 않는다: 클로드 커맨드가 `off --session …` 꼴을
  //   미리 허용하므로(권한 확인 없음), 그 꼴로 폴더까지 꺼지면 «그 아래 전부·영속» 이 확인 없이 돈다.
  if (o.session && (o.remember || o.path)) die("--session 과 --remember·경로는 함께 쓸 수 없습니다 — 이 세션만: lively off --session <id> · 이 폴더를 앞으로도: lively off --remember [경로]", 2);
  if (o.remember || o.path) return cmdWorkRoot(["remove", ...(o.path ? [o.path] : [])]);
  const sid = switchSession(rs, o);
  const here = sessionFolderOf(rs);
  if (!sid) {
    die("어느 세션인지 알 수 없습니다 — AI 세션 안에서 /lively-mode off(코덱스 $lively-mode off)를 쓰거나 --session <id> 를 주세요.\n"
      + `  이 폴더(${here})와 그 아래를 앞으로 여는 세션까지 끄려면: lively off --remember`, 2);
  }
  if (rs.sessionOff(sid, LIVELY)) { say(green("이미 이 세션은 꺼 두었습니다.") + dim(`\n  다시 켜기: lively on --session ${sid}`)); return; }
  const d = rs.workspaceRoute?.({ sid, dir: here }) || rs.decideRecordScope({ env: { ...process.env, LIVELY_SESSION_ID: "", LIVELY_RUN: "" }, dir: here, lively: LIVELY });
  if (!d.inScope) { say(`이 폴더는 이미 라이블리가 꺼져 있습니다(${d.reason === "excluded" ? "제외 폴더" : "작업 폴더 밖"}) — 끌 것이 없습니다.`); return; }
  if (!rs.markSessionOff(sid, LIVELY)) die("이 세션을 끄지 못했습니다(표식 파일을 쓸 수 없습니다).", 1);
  rs.clearSessionReadonly?.(sid, LIVELY);   // 상태는 하나다 — 읽기전용으로 바꿔 둔 세션을 끄면 off 만 남는다
  say(green("✓ 이 세션에서 라이블리를 껐습니다.") + dim(` (세션 ${sid})`)
    + dim("\n  지금부터 기록·대화 업로드가 멈추고 라이블리 도구 호출이 막힙니다. 이미 올라간 앞부분 대화는 그대로 남습니다."
      + "\n  이 세션에만 적용됩니다 — 새 세션은 다시 켜진 채로 시작합니다."));
  say(`  다시 켜기: ${modeHere()} on ${dim(`(lively on --session ${sid})`)} · 읽기만: ${modeHere()} readonly`);
  //  기억시키는 법 — 원하는 사람만. 폴더로는 못 끄는 자리(프로젝트 폴더)는 그렇다고 말한다.
  if (d.reason === "project") say(dim(`  (이 폴더는 라이블리 프로젝트 폴더(${d.root})라 폴더 단위로는 끌 수 없습니다 — 세션마다 끄거나 lively run --incognito 로 엽니다.)`));
  else if (d.reason === "work_root" && key2(rs, d.root) !== key2(rs, here)) say(`  이후 세션에서도 끄려면: 작업 폴더 ${bold(d.root)} 를 목록에서 뺍니다 — lively off --remember "${d.root}" ${dim("(그 폴더와 그 아래 모든 폴더에 적용됩니다)")}`);
  else say(`  이후 세션에서도 이 폴더를 끄려면: ${modeHere()} off 기억 ${dim("(lively off --remember)")} — ${bold(here)} 와 그 아래 모든 폴더에 적용됩니다.`);
}
const key2 = (rs, p) => rs.rootKey(p, HOME);

async function cmdOn(rest) {
  const rs = await loadRecordScope();
  const o = switchArgs(rest);
  if (o.session && (o.remember || o.path)) die("--session 과 --remember·경로는 함께 쓸 수 없습니다 — 꺼 둔 세션 켜기: lively on --session <id> · 이 폴더를 앞으로도: lively on --remember [경로]", 2);
  if (o.remember || o.path) return cmdWorkRoot(["add", ...(o.path ? [o.path] : [])]);
  const sid = switchSession(rs, o);
  const wasOff = !!sid && rs.sessionOff(sid, LIVELY);
  const wasRo = !!sid && !wasOff && !!rs.sessionReadonly?.(sid, LIVELY);
  if (wasOff || wasRo) {
    //  다시 켜면 대화 업로드 훅이 이 대화 파일을 다시 올린다 — 꺼 둔(읽기전용이던) 동안의 대화가 함께 간다. 사람이 알고 고르게 한 번 멈춘다.
    const during = wasOff ? "꺼 둔 동안" : "읽기전용 동안";
    if (!o.yes) {
      say(yellow(`이 세션은 ${wasOff ? "꺼 둔" : "읽기전용으로 바꿔 둔"} 상태입니다. 다시 켜면 ${during}의 대화도 대화 기록에 올라갑니다.`));
      say(`  그래도 켜려면: lively on --session ${sid} --yes`);
      process.exit(3);
    }
    rs.clearSessionOff(sid, LIVELY);
    rs.clearSessionReadonly?.(sid, LIVELY);
    say(green("✓ 이 세션에서 라이블리를 다시 켰습니다.") + dim("\n  다음 메시지부터 기록·대화 업로드·라이블리 도구가 돌아옵니다."));
    return;
  }
  //  읽기전용으로 **연** 세션(env) — 세션 안에서는 못 푼다(hooks/record-scope.mjs «세션 모드» 머리말). 폴더 등록으로 새지 않게 여기서 멈춘다.
  if (sid && rs.envMode?.(process.env) === "readonly") {
    die("이 세션은 읽기전용으로 열었습니다 — 세션 안에서는 일반(on)으로 바꿀 수 없습니다. 새 세션을 일반 모드로 여세요(lively run --normal · 웹 새 세션의 «일반»).", 2);
  }
  //  꺼 둔 세션이 아니다 — 폴더가 꺼져 있는 것이다. 폴더는 세션 하나만 켤 수 없어(도구를 주는 MCP 프록시가 세션을 모른다) 이 컴퓨터에 남긴다.
  if (rs.workspaceLinks?.()) {
    const current = rs.workspaceRoute({ sid });
    if (current?.inScope) { ok("이 세션은 «" + current.link.name + "»에 연결되어 있습니다."); return; }
    const available = rs.workspaceRoute({ sid, preview: true });
    die(chooseMessage(available), 2);
  }
  return cmdWorkRoot(["add"]);
}

// `lively readonly [--session <id>]` — 이 세션을 읽기전용으로(상민님 2026-11-25). on · off 와 같은 레일의 셋째 상태다:
//  회사 맥락과 읽는 도구는 그대로, 기록·대화 업로드·쓰는 라이블리 도구만 멈춘다. 세션 단위뿐이다 — 폴더에 기억시키는 길은 없다
//  (`lively run` 으로 여는 세션의 기본 모드는 `lively mode readonly`). 표식·판정은 hooks/record-scope.mjs «세션 모드».
async function cmdReadonly(rest) {
  const rs = await loadRecordScope();
  const o = switchArgs(rest);
  if (o.remember || o.path) die("읽기전용은 이 세션에만 적용됩니다 — 폴더에 기억시킬 수 없습니다.\n  lively run 으로 여는 세션의 기본 모드를 바꾸려면: lively mode readonly", 2);
  if (typeof rs.markSessionReadonly !== "function") die("이 컴퓨터의 라이블리 훅이 옛 판이라 읽기전용 전환을 모릅니다 — lively update 뒤에 다시 시도하세요.", 1);
  const sid = switchSession(rs, o);
  if (!sid) die("어느 세션인지 알 수 없습니다 — AI 세션 안에서 /lively-mode readonly(코덱스 $lively-mode readonly)를 쓰거나 --session <id> 를 주세요.", 2);
  const opened = rs.envMode(process.env);
  if (opened === "readonly") { say(green("이 세션은 읽기전용으로 열었습니다 — 이미 읽기전용입니다.")); return; }
  if (opened === "incognito") die("이 세션은 인코그니토로 열었습니다(라이블리 꺼짐) — 세션 안에서는 바꿀 수 없습니다.", 2);
  if (rs.sessionReadonly(sid, LIVELY)) { say(green("이미 이 세션은 읽기전용입니다.") + dim(`\n  다시 켜기: lively on --session ${sid} · 끄기: lively off --session ${sid}`)); return; }
  const wasOff = rs.sessionOff(sid, LIVELY);
  if (!wasOff) {
    const here = sessionFolderOf(rs);
    const d = rs.workspaceRoute?.({ sid, dir: here }) || rs.decideRecordScope({ env: { ...process.env, LIVELY_SESSION_ID: "", LIVELY_RUN: "" }, dir: here, lively: LIVELY });
    const spawned = !!String(process.env.LIVELY_SESSION_ID || "").trim() || String(process.env.LIVELY_RUN || "").trim() === "1";
    if (!d.inScope && !spawned) { say(`이 폴더는 라이블리가 꺼져 있습니다(${d.reason === "excluded" ? "제외 폴더" : "작업 폴더 밖"}) — 읽기전용으로 쓰려면 먼저 폴더를 켜야 합니다: lively on`); process.exit(2); }
  }
  if (!rs.markSessionReadonly(sid, LIVELY)) die("이 세션을 읽기전용으로 바꾸지 못했습니다(표식 파일을 쓸 수 없습니다).", 1);
  if (wasOff) rs.clearSessionOff(sid, LIVELY);   // 상태는 하나다 — 꺼 둔 세션을 읽기전용으로 올린다(대화 업로드는 여전히 없다)
  say(green("✓ 이 세션을 읽기전용으로 바꿨습니다.") + dim(` (세션 ${sid})`)
    + dim("\n  지금부터 기록·대화 업로드가 멈추고, 라이블리에 쓰는 도구 호출이 막힙니다. 회사 맥락과 읽는 도구는 그대로입니다."
      + "\n  이미 올라간 앞부분 대화는 그대로 남습니다. 이 세션에만 적용됩니다 — 새 세션은 다시 켜진 채로 시작합니다."));
  say(`  다시 켜기: ${modeHere()} on ${dim(`(lively on --session ${sid})`)} · 끄기: ${modeHere()} off`);
}

// `lively mcp-local` — 로컬 조작 stdio MCP 서버를 이 프로세스에서 실행(하네스가 매 세션 spawn, 사람이 직접 칠 일 없음).
//  서버 본체·툴 레지스트리는 lib/lively-mcp-local.mjs 에 있다 — 새 로컬 툴은 거기 TOOLS 배열에 추가한다(여긴 위임만).
// ⚠ 서빙이 끝나면(= 하네스가 stdin 을 닫았다) **명시적으로 종료한다.**
//  안 그러면 "이벤트 루프가 빌 때"만 죽는데, 상류 fetch 가 남긴 undici 소켓처럼 핸들이 하나만 남아도
//  영영 안 죽는다. `DIRECT_RUN` 쪽 exit(파일 하단)은 `lively mcp` 로 뜰 때 argv[1] 이 lively.mjs 라
//  **발동하지 않는다** — 그래서 종료 책임이 여기 있다.
async function cmdMcpLocal() {
  const { serveMcpLocal } = await import(new URL("./lively-mcp-local.mjs", import.meta.url));
  await serveMcpLocal();
  process.exit(0);
}

// `lively mcp` — 게이트웨이 MCP 의 로컬 stdio 프록시(#1079). 하네스가 매 세션 spawn 한다.
//  http 직결이 아니라 이걸 거치는 이유: 세션 시작 때 게이트웨이에 못 닿아도(VPN 미접속 등)
//  하네스에겐 항상 connected 로 보이고, 상류가 살아나면 그 세션에서 그대로 복구되기 때문이다.
//  본체는 lib/lively-mcp-gateway.mjs (여긴 위임만) — lively-mcp-local 과 같은 레일.
async function cmdMcpGateway() {
  const { serveMcpGateway } = await import(new URL("./lively-mcp-gateway.mjs", import.meta.url));
  await serveMcpGateway();
  process.exit(0);            // ↑ cmdMcpLocal 의 주석과 같은 이유 — 남은 소켓이 종료를 막지 못하게.
}

// `lively init` — 이 폴더를 라이블리 프로젝트로(사람 표면). MCP 툴 lively_local_project_init 과 **같은 코어**를 쓴다
//  (project-init-core.mjs — 드리프트 0). D8: 사람이 촉발해야 자연스러운 것은 사람 표면으로.
//  기본은 **제안만**(무변경) — 사람이 보고 --create / --bind <id> 로 확정한다. '알아서 만들기'를 기본으로 두지 않는 이유:
//  마커는 동기화되지 않아 다른 멤버가 이미 만든 프로젝트를 못 보는 게 정상이라, 자동 create 는 중복을 양산한다.
async function cmdInit(rest) {
  const { projectInit } = await import(new URL("./project-init-core.mjs", import.meta.url));
  const ctx = {
    cwd: process.cwd(),
    sh: (cmd2, args, opts = {}) => { const r = run(cmd2, args, { quiet: true, allowFail: true, env: opts.env }); return { stdout: r.out, stderr: r.err, code: r.code }; },
    api: (p2, opts) => api(p2, opts),
  };
  const a = { mode: "auto" };
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t === "--create") a.mode = "create";
    else if (t === "--bind") { a.mode = "bind"; a.project_id = Number(rest[++i]); }
    else if (t === "--name") a.name = rest[++i];
    else if (t === "--path") a.path = rest[++i];
    else if (t === "--list") a.list_id = Number(rest[++i]);
    else if (t === "--json") a.json = true;
  }
  let r;
  try { r = await projectInit(ctx, a); }
  catch (e) { die(e.message, 1); }
  if (a.json) { jsonOut(r); return; }

  if (r.status === "already_project") { say(`\n${yellow("이미 프로젝트입니다")} — #${r.project_id}\n  ${dim(r.note)}\n`); return; }
  if (r.status === "suggestion") {
    say(`\n${bold("프로젝트 연결 제안")} ${dim(r.dir)}\n`);
    say(`  git origin    ${r.git_url || dim("(없음 — git 레포가 아니거나 origin 미설정)")}`);
    if (r.active_total) say(`  기존 후보     진행 중 ${r.active_total}개${r.truncated ? dim(` (아래는 최근 ${r.candidates.length}개만)`) : ""}`);
    for (const c of (r.candidates || []).filter((c) => c.status !== "done").slice(0, 5)) say(`    ${dim("#" + c.project_id)} ${c.name} ${dim("(" + c.status + ")")}`);
    say("");
    if (r.suggestion.action === "bind") {
      say(`  ${green("→ 붙이기를 권합니다")}: ${bold("lively init --bind " + r.suggestion.project_id)}`);
      say(`     ${dim(r.suggestion.why)}`);
    } else {
      say(`  ${yellow("→ 판단이 필요합니다")}`);
      say(`     ${dim(r.suggestion.why)}`);
      say(`     새로: ${bold("lively init --create --name \"<이름>\"")}   ·   기존에: ${bold("lively init --bind <id>")}`);
    }
    say("");
    return;
  }
  // created | bound
  say(`\n${green("✓")} ${r.status === "created" ? "새 프로젝트 생성" : "기존 프로젝트에 연결"} — ${bold("#" + r.project_id)} ${r.name}`);
  say(`  폴더        ${r.dir}`);
  say(`  공유폴더    ${r.sync} ${dim("(사용자 폴더라 서버 파일을 내려받지 않습니다 — 당신 파일을 덮어쓰지 않기 위함)")}`);
  if (r.binding_error) say(`  ${yellow("⚠ 중앙 폴더 인벤토리 등록 실패")} ${dim(r.binding_error)} ${dim("— 로컬 연결은 정상입니다")}`);
  say(`\n  ${dim("다음 세션부터 이 폴더에서 프로젝트 맥락이 뜹니다. 상태: ")}${bold("lively status")}\n`);
}

// reclaim --evict — 디스크 압박 때 쉬는 워크트리의 파생물을 오래 안 쓴 것부터 지운다(#5368). 주기 실행(launchd · cron)용.
//  고르는 규칙은 코어의 planEviction 한 벌이고(게이트웨이 크론 workspace_evict 와 같다), 여기는 이 PC 의 폴더·디스크를 재서 넘긴다.
async function reclaimEvict({ core, ops, o, roots, activeSessionDirs }) {
  const { statfs, readdir, stat } = await import("node:fs/promises");
  const rootDirs = (roots.length ? roots.map((r) => resolve(r))
    : [join(homedir(), "workspace", "project"), join(homedir(), "workspace", "legacy-project")]).filter((r) => existsSync(r));
  if (!rootDirs.length) { say(dim("프로젝트 루트가 없습니다 — 할 일이 없습니다.")); return; }

  let disk = null;
  try {
    const f = await statfs(rootDirs[0]);
    const total = Number(f.blocks) * Number(f.bsize);
    if (total > 0) disk = { usedPct: (1 - Number(f.bavail) / Number(f.blocks)) * 100, totalBytes: total };
  } catch { /* 못 재면 planEviction 이 아무것도 고르지 않는다(--force 제외) */ }

  const candidates = [];
  const plans = new Map();
  for (const root of rootDirs) {
    for (const name of await readdir(root).catch(() => [])) {
      const dir = join(root, name);
      if (!await stat(dir).then((x) => x.isDirectory()).catch(() => false)) continue;
      const wts = existsSync(join(dir, ".git")) ? [dir] : await core.reposIn(dir);
      for (const wt of wts) {
        const plan = await ops.planReclaim(wt, { activeSessionDirs });
        plans.set(wt, plan);
        candidates.push({ worktree: wt, reclaimableBytes: plan.reclaimableBytes, lastUsedMs: await ops.worktreeLastUsed(wt), active: plan.active_session });
      }
    }
  }
  const ev = core.planEviction({ candidates, disk, policy: { pressurePct: o.pressurePct, targetPct: o.targetPct, idleDays: o.idleDays, force: !!o.force } });
  let freed = 0;
  const done = [];
  if (o.apply) {
    for (const c of ev.picks) {
      const r = await ops.applyReclaim(plans.get(c.worktree), { removeWorktree: false });
      freed += r.freedBytes;
      done.push({ worktree: c.worktree, freed_bytes: r.freedBytes, removed: r.removed });
    }
  }
  const mb = (n) => (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + "MB";
  if (o.json) {
    say(JSON.stringify({ dry_run: !o.apply, roots: rootDirs, disk, worktrees: candidates.length, plan: { ...ev, picks: ev.picks.map((c) => ({ worktree: c.worktree, bytes: c.reclaimableBytes, last_used: c.lastUsedMs })) }, freed_bytes: freed, done }, null, 2));
    return;
  }
  say(bold(o.apply ? "파생물 축출" : "파생물 축출 계획(dry-run)") + dim(`  · 워크트리 ${candidates.length}개 · 디스크 ${disk ? disk.usedPct.toFixed(1) + "%" : "못 잼"} · 기준 ${ev.pressurePct}% → 목표 ${ev.targetPct}% · ${ev.idleDays}일 넘게 쉰 것만`));
  if (!ev.picks.length) say(dim("  " + (ev.reason || "지울 것이 없습니다 — 쉬는 워크트리에 파생물이 없습니다.")));
  for (const c of ev.picks) say(`  ${o.apply ? green("지움") : dim("지울 것")}  ${c.worktree}  ${dim(mb(c.reclaimableBytes))}`);
  say(dim(`  건너뜀 — 작업 중 ${ev.skipped.active} · 최근에 씀 ${ev.skipped.fresh} · 쓴 때 모름 ${ev.skipped.unknown_age} · 파생물 없음 ${ev.skipped.empty}`));
  say("\n" + bold(o.apply ? `되찾은 공간 ${mb(freed)}` : `축출 대상 ${mb(ev.pickedBytes)}`) + (o.apply ? "" : dim("  · 실제로 지우려면 --apply")));
}

// node-action — 노드 에이전트가 띄우는 **등록 작업** 러너(#6097). 사람이 직접 부를 일은 드물다 — `--list --json` 으로 이 kit 이
//  아는 작업을 본다(노드 에이전트가 그 목록으로 caps 를 선언한다). 규칙은 node-action-core.mjs 머리말이 정본이다.
//  출력은 JSON 줄뿐이다 — 진행(progress) 줄과 마지막 결과(result) 줄, **수치만**(경로·이름은 회차 폴더에만 남긴다).
async function cmdNodeAction(rest) {
  const nac = await import(new URL("./node-action-core.mjs", import.meta.url));
  const emit = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  //  윈도우는 노드 작업을 내세우지 않는다 — 작업 중 판정(tmux · lsof)을 할 수 없어 지우기가 안전하지 않다. 목록이 비면 노드 에이전트가
  //   능력을 선언하지 않고, 게이트웨이는 그 노드에 노드 작업을 보내지 않는다(기본 켬도 안 깔린다).
  if (rest.includes("--list")) { emit({ actions: WIN ? [] : nac.NODE_ACTIONS, contract: nac.NODE_ACTION_CONTRACT }); return; }
  const bad = (outcome) => { emit({ type: "result", v: nac.NODE_ACTION_CONTRACT, ok: false, outcome }); process.exitCode = 2; };
  if (WIN) return bad("unsupported_platform");
  const key = rest.find((t) => !t.startsWith("--") && rest[rest.indexOf(t) - 1] !== "--params");
  const pIdx = rest.indexOf("--params");
  const paramsFile = pIdx >= 0 ? rest[pIdx + 1] : null;
  const known = nac.NODE_ACTIONS.find((a) => a.key === key);
  if (!known) return bad("unknown_action");
  if (!paramsFile) return bad("bad_args");
  let params = null;
  try { params = JSON.parse(readFileSync(paramsFile, "utf8")); } catch { params = null; }
  if (!params || !known.versions.includes(Number(params.v))) return bad("bad_params");

  const { statfs } = await import("node:fs/promises");
  const os = await import("node:os");
  const runDir = dirname(resolve(paramsFile));
  const runsRoot = dirname(runDir);
  const taskId = Number(runDir.split(sep).pop()) || 0;
  //  루트는 **이 노드가 정한다** — 게이트웨이가 준 경로를 믿지 않는다(경로 탈출로 루트 밖을 지울 수 있다).
  let base = process.env.LIVELY_NODE_SHARED_ROOT || join(HOME, "workspace");
  try { base = realpathSync(base); } catch { /* 없으면 그대로 — 아래 루트가 비어 할 일이 없다 */ }
  const roots = ["project", "legacy-project", "delegated"].map((n) => join(base, n)).filter((p) => existsSync(p))
    .map((p) => { try { return realpathSync(p); } catch { return null; } })
    .filter((p) => p && nac.insideRoot(p, base));
  const disk = async () => {
    try { const f = await statfs(base); return { totalBytes: Number(f.blocks) * Number(f.bsize), freeBytes: Number(f.bavail) * Number(f.bsize) }; }
    catch { return null; }
  };
  const sizeOf = async (paths) => {
    const ps = paths.filter((p) => existsSync(p));
    if (!ps.length) return 0;
    const r = run("du", ["-sk", ...ps], { quiet: true, allowFail: true, timeout: 120_000 });
    if (!r.out) return null;
    let kb = 0;
    for (const line of String(r.out).split("\n")) { const m = /^(\d+)\s/.exec(line); if (m) kb += Number(m[1]); }
    return kb * 1024;
  };

  if (key === "storage.report") {
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    const scratch = [...new Set([`/private/tmp/claude-${uid}`, `/tmp/claude-${uid}`].filter((p) => existsSync(p))
      .map((p) => { try { return realpathSync(p); } catch { return p; } }))];
    const r = await nac.runStorageReport({
      categories: {
        lively_roots: roots,
        session_scratch: scratch,
        harness_caches: [".claude", ".codex", ".cache", ".npm"].map((n) => join(HOME, n)).filter((p) => existsSync(p)),
      },
      sizeOf, disk, runDir, emit,
    });
    emit(r);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }

  //  storage.evict
  process.env.GIT_OPTIONAL_LOCKS = "0";   // 활성 세션의 git 과 index.lock 을 다투지 않게(status 류가 잠금을 잡지 않는다)
  const core = await import(new URL("./workspace-reclaim-core.mjs", import.meta.url));
  const ops = core.createReclaim({
    exec: async (file, args, opts = {}) => {
      const r = run(file, args, { quiet: true, allowFail: true, cwd: opts.cwd, env: opts.env });
      if (r.code !== 0) throw new Error(String(r.err || "").trim().split("\n")[0] || `${file} 실패(exit ${r.code})`);
      return { stdout: r.out };
    },
  });
  //  작업 중 판정 — **실패하면 던진다**(러너가 멈춘다). 빈 목록으로 진행하면 빌드 중인 node_modules 를 지운다.
  const collectActive = async () => {
    const dirs = [];
    const { bin, servers } = tmuxServersCli();
    if (bin) {
      for (const flags of servers) {
        const r = run(bin, [...flags, "list-panes", "-a", "-F", "#{pane_current_path}"], { quiet: true, allowFail: true });
        if (r.code === 0) dirs.push(...String(r.out).split("\n").map((x) => x.trim()).filter(Boolean));
        else if (!/no server running|error connecting to|no such file or directory/i.test(String(r.err || ""))) throw new Error("tmux 조회 실패");
      }
    }
    if (!WIN) {
      const user = process.env.USER || process.env.LOGNAME || "";
      if (!user) throw new Error("사용자를 몰라 프로세스 현재 경로를 못 본다");
      const r = run("lsof", ["-a", "-d", "cwd", "-u", user, "-Fn"], { quiet: true, allowFail: true, timeout: 20_000 });
      if (!r.out) throw new Error("lsof 실패");
      dirs.push(...String(r.out).split("\n").filter((l) => l.startsWith("n/")).map((l) => l.slice(1)));
    }
    //  열린 위탁 폴더 — 노드 에이전트가 넘긴다(그 노드에 배정된 running 위탁).
    try { const extra = JSON.parse(process.env.LIVELY_NODE_OPEN_TASK_DIRS || "[]"); if (Array.isArray(extra)) dirs.push(...extra.filter((x) => typeof x === "string")); } catch { /* 없음 */ }
    return [...new Set(dirs)];
  };
  const r = await nac.runStorageEvict({
    params, taskId, roots, runsRoot, runDir,
    lockFile: join(HOME, ".lively", "locks", "node-action-storage.evict.lock"),
    reserveFile: join(HOME, ".lively", "node-actions", ".reserve"),
    ops, core,
    gitDirOf: async (wt) => { const g = await ops.git(["rev-parse", "--absolute-git-dir"], wt); return g.ok ? g.out.trim() : ""; },
    collectActive, disk, emit,
    now: () => Date.now(), pid: process.pid,
    bootAt: Math.round((Date.now() - os.uptime() * 1000) / 60_000),
    isAlive: (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; } },
  });
  emit(r);
  process.exitCode = r.ok ? 0 : 1;
}

// `lively repo` — 워크트리 셀프서비스 CLI(사람·스크립트용). MCP 툴 lively_local_repo_* 과 **같은 코어**를 쓴다
//  (repo-worktree-core.mjs — 드리프트 0). ctx 계약: sh → {stdout,stderr,code}(run 의 out/err 매핑) · api → JSON · cwd.
// reclaim — 이 PC 의 프로젝트 폴더에서 **재생성 가능한 것만** 회수한다(#2621).
//  왜 CLI 에 있나: 서버의 `workspace_reclaim` 은 `reposIn(dir)` 로 **게이트웨이 호스트의 파일시스템만**
//  스캔한다. 개인 PC 노드의 `~/workspace/project/<id>/` 는 원리적으로 그 범위 밖이라, 회수가 «레포가
//  없습니다» 라고 답하고 사람이 손으로 찾아 지워야 했다(실측: 이 맥북 workspace/project 5.1GB).
//  삭제 규칙(무엇을 지우고 무엇을 지키나)은 `workspace-reclaim-core.mjs` **한 벌** — 서버와 같은 코드다.
async function cmdReclaim(rest) {
  const core = await import(new URL("./workspace-reclaim-core.mjs", import.meta.url));
  const ops = core.createReclaim({
    // 코어는 외부 프로세스를 직접 쥐지 않는다(kit R5) — 여기서 이 CLI 의 실행기를 준다.
    //  계약은 promisify(execFile) 과 같다: 성공하면 {stdout}, 실패하면 throw.
    exec: async (file, args, opts = {}) => {
      const r = run(file, args, { quiet: true, allowFail: true, cwd: opts.cwd, env: opts.env });
      if (r.code !== 0) throw new Error(String(r.err || "").trim().split("\n")[0] || `${file} 실패(exit ${r.code})`);
      return { stdout: r.out };
    },
  });

  const o = {}; const pos = [];
  for (const t of rest) {
    if (t === "--apply") o.apply = true;
    else if (t === "--remove-worktree") o.removeWorktree = true;
    else if (t === "--json") o.json = true;
    else if (t === "--evict") o.evict = true;
    else if (t === "--force") o.force = true;
    else if (t.startsWith("--pressure-pct=")) o.pressurePct = t.slice(15);
    else if (t.startsWith("--target-pct=")) o.targetPct = t.slice(13);
    else if (t.startsWith("--idle-days=")) o.idleDays = t.slice(12);
    else if (t === "-h" || t === "--help") {
      say("사용법: lively reclaim [<경로>] [--apply] [--remove-worktree] [--json]\n"
        + dim("  경로 생략 시 현재 디렉터리. 기본은 dry-run(아무것도 지우지 않고 계획만 보여준다).\n")
        + dim("  --apply 로 실제 삭제. 지우는 것은 'gitignored 인 동시에 알려진 파생물 이름'뿐이고,\n")
        + dim("  시크릿(.env)·로컬 데이터(data/)·미분류 항목은 절대 건드리지 않는다.\n\n")
        + "       lively reclaim --evict [<프로젝트 루트>…] [--apply] [--pressure-pct=85] [--target-pct=75] [--idle-days=3] [--force] [--json]\n"
        + dim("  디스크가 찼을 때만, 쉬고 있는 워크트리의 파생물을 오래 안 쓴 것부터 목표 사용률까지 지운다(주기 실행용).\n")
        + dim("  루트 생략 시 ~/workspace/project · ~/workspace/legacy-project. 워크트리 자체는 지우지 않는다.\n")
        + dim("  --force 는 디스크 사용률을 보지 않고 쉬는 워크트리 전부를 대상으로 한다."));
      return;
    }
    else pos.push(t);
  }
  const target = resolve(pos[0] || process.cwd());

  // 이 워크트리에서 **작업 중인 세션**이 있으면 회수를 통째로 막는다(빌드 중인 node_modules 를 지우면 그 세션이 깨진다).
  //  서버는 세션 레지스트리를 보지만 이 PC 엔 그게 없다 — tmux pane 들의 현재 경로 + 지금 이 셸의 cwd 를 쓴다.
  //  tmux 가 없거나 실패하면 빈 목록이 되는데, 그래도 코어의 나머지 안전선(gitignored∩allow-list·보호목록)은 그대로다.
  //  #4931 — 노드는 새 세션을 판별 전용 서버(`tmux -L lively-mux-<판>`)에 띄운다. 기본 소켓만 보면 그 세션들의 폴더를 놓쳐 «작업 중»
  //   보호가 빠진다 — 서버마다 묻는다.
  const paneDirs = (() => {
    const { bin, servers } = tmuxServersCli();
    if (!bin) return [];
    const dirs = [];
    for (const flags of servers) {
      const r = run(bin, [...flags, "list-panes", "-a", "-F", "#{pane_current_path}"], { quiet: true, allowFail: true });
      if (r.code === 0) dirs.push(...String(r.out).split("\n").map((x) => x.trim()).filter(Boolean));
    }
    return dirs;
  })();
  // #5368 — tmux 창만 보면 그 밖에서 도는 것(하네스가 띄운 빌드 · 시험 · 다른 터미널)을 놓친다. 이 사용자의 프로세스 현재 경로도
  //  함께 본다. lsof 가 없거나 실패하면 창 경로만으로 간다(더하는 쪽이라 빠져도 종전보다 나빠지지 않는다).
  const procDirs = (() => {
    if (process.platform === "win32") return [];
    const user = process.env.USER || process.env.LOGNAME || "";
    if (!user) return [];
    const r = run("lsof", ["-a", "-d", "cwd", "-u", user, "-Fn"], { quiet: true, allowFail: true, timeout: 20_000 });
    if (!r.out) return [];
    return String(r.out).split("\n").filter((l) => l.startsWith("n/")).map((l) => l.slice(1));
  })();
  const activeSessionDirs = [...new Set([...paneDirs, ...procDirs, process.cwd()])];

  if (o.evict) return reclaimEvict({ core, ops, o, roots: pos, activeSessionDirs });

  // 대상이 레포 자신이면 그것만, 프로젝트 폴더면 그 안의 레포 전부(한 프로젝트에 여러 레포가 붙는다).
  const self = existsSync(join(target, ".git")) ? [target] : [];
  const worktrees = self.length ? self : await core.reposIn(target);
  if (!worktrees.length) {
    say(dim(`정리할 것이 없습니다 — ${target} 안에 git 레포(워크트리)가 없습니다.`));
    return;
  }

  const mb = (n) => (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + "MB";
  const out = [];
  let total = 0;
  let heldBack = 0;   // 작업 중인 세션 때문에 손대지 않는 몫 — 총계에 섞으면 «회수 가능» 이 거짓말이 된다.
  for (const wt of worktrees) {
    const plan = await ops.planReclaim(wt, { activeSessionDirs });
    const applied = o.apply
      ? await ops.applyReclaim(plan, { removeWorktree: !!o.removeWorktree, repoRoot: await ops.baseRepoOf(wt) })
      : null;
    // 활성 세션이면 applyReclaim 이 아무것도 안 한다 → dry-run 총계도 같은 판정을 따라야 한다(안 그러면
    //  «726MB 회수 가능» 이라고 해놓고 --apply 가 0바이트를 지우는 어긋남이 난다).
    if (plan.active_session) heldBack += plan.reclaimableBytes;
    else total += applied ? applied.freedBytes : plan.reclaimableBytes;
    out.push({ worktree: wt, plan, applied });
  }

  if (o.json) { say(JSON.stringify({ dry_run: !o.apply, target, results: out }, null, 2)); return; }

  say(bold(`${o.apply ? "회수" : "회수 계획(dry-run)"} — ${target}`) + dim(`  · 워크트리 ${worktrees.length}개`));
  for (const { worktree, plan, applied } of out) {
    const derived = plan.entries.filter((e) => e.kind === "derived");
    const unclassified = plan.entries.filter((e) => e.kind === "unclassified" && e.bytes > 0);
    say("\n" + bold(worktree.replace(target + "/", "")) + (plan.active_session ? red("  · 작업 중인 세션이 있어 건너뜁니다") : ""));
    if (!derived.length) say(dim("  회수할 파생물 없음"));
    for (const e of derived) say(`  ${applied ? green("지움") : dim("지울 것")}  ${e.rel}  ${dim(mb(e.bytes))}`);
    if (unclassified.length) {
      say(dim(`  미분류(안 지움) ${unclassified.length}건 — 가장 큰 것: ${unclassified[0].rel} ${mb(unclassified[0].bytes)}`));
    }
    if (o.removeWorktree) {
      const reason = applied ? applied.worktreeSkippedReason : plan.worktree_check.reason;
      say(applied?.worktreeRemoved ? green("  워크트리 제거됨") : dim(`  워크트리 유지 — ${reason || "확인 필요"}`));
    }
  }
  say("\n" + bold(o.apply ? `되찾은 공간 ${mb(total)}` : `회수 가능 ${mb(total)}`)
    + (heldBack ? yellow(`  · 작업 중이라 손대지 않음 ${mb(heldBack)}`) : "")
    + (o.apply ? "" : dim("  · 실제로 지우려면 --apply")));
}

async function cmdRepo(rest) {
  const { repoList, repoWorktree, repoWorktreeRemove, repoPin, repoPinRemove } = await import(new URL("./repo-worktree-core.mjs", import.meta.url));
  const ctx = {
    cwd: process.cwd(),
    sh: (cmd, args, opts = {}) => { const r = run(cmd, args, { quiet: true, allowFail: true, env: opts.env }); return { stdout: r.out, stderr: r.err, code: r.code }; },
    api: (p, opts) => api(p, opts),   // opts(method · body · timeoutMs) — 내 git 토큰 받기(POST)가 쓴다
  };
  const sub = String(rest[0] || "").toLowerCase();
  const o = {}; const pos = [];
  for (let i = 1; i < rest.length; i++) {
    const t = rest[i];
    if (t === "--branch") o.branch = rest[++i];
    else if (t === "--ref") o.ref = rest[++i];
    else if (t === "--path") o.path = rest[++i];
    else if (t === "--force") o.force = true;
    else pos.push(t);
  }
  try {
    if (!sub || sub === "list" || sub === "ls") {
      const res = await repoList(ctx);
      say(bold(`레포 ${res.count}개`) + dim(`  · base dir: ${res.repos_dir}`));
      for (const r of res.repos) {
        const dot = r.cloned ? green("●") : dim("○");
        const meta = r.cloned ? (r.status || `${r.branch || "?"}@${r.head || "?"}`) : "미클론";
        say(`  ${dot} ${r.name}  ${dim(meta)}`);
      }
      if (!res.repos.length) info("등록된 레포가 없습니다 — 관리탭 ▸ 레포에서 git 주소를 연결하세요.");
      return;
    }
    if (sub === "worktree" || sub === "wt") {
      const op = String(pos[0] || "").toLowerCase();
      if (op === "remove" || op === "rm") {
        const res = repoWorktreeRemove(ctx, { repo: pos[1], path: o.path, force: o.force });
        ok(`워크트리 제거: ${res.removed}`); return;
      }
      const repo = pos[0];
      if (!repo) die("레포 이름이 필요합니다.  예: lively repo worktree <repo> [--branch b] [--ref main] [--path .]");
      const res = await repoWorktree(ctx, { repo, branch: o.branch, ref: o.ref, path: o.path });
      ok(`워크트리: ${bold(res.worktree)}  ${dim(`(브랜치 ${res.branch}${res.admin ? ` · admin ${res.admin}` : ""})`)}`);
      say("  " + dim(res.note));
      if (res.warning) warn(res.warning);   // #3678 — 슬롯 브랜치가 갈아타져 있음(중단은 아님)
      if (res.fetch_warning) warn(res.fetch_warning);   // 원격에서 새 커밋을 못 받았다 — 받아 둔 origin 기준
      return;
    }
    if (sub === "pin") {
      const op = String(pos[0] || "").toLowerCase();
      if (op === "remove" || op === "rm") {
        const res = await repoPinRemove(ctx, { repo: pos[1], ref: o.ref, path: o.path });
        ok(res.removed ? `핀 제거: ${res.removed}` : (res.note || "제거할 핀 없음")); return;
      }
      const repo = pos[0];
      if (!repo) die("레포 이름이 필요합니다.  예: lively repo pin <repo> [--ref main] [--path .]");
      const res = await repoPin(ctx, { repo, ref: o.ref, path: o.path });
      ok(`핀: ${bold(res.pin)}  ${dim(`${res.repo}@${res.sha}${res.committed ? " · " + res.committed : ""}${res.reused ? " (재사용)" : ""}`)}`);
      say("  " + dim(res.note));
      if (res.fetch_warning) warn(res.fetch_warning);   // 이 핀의 SHA 는 받아 둔 origin 의 것 — 최신이 아닐 수 있다
      return;
    }
    die(`알 수 없는 하위명령: ${sub}\n  lively repo list  ·  lively repo pin <repo> [--ref]  ·  lively repo worktree <repo> [--branch --ref --path]  ·  … remove <repo> [--force]`);
  } catch (e) { die(e.message || String(e)); }
}

// 부트스트랩(curl … | sh)이 곧장 부르는 대화형 첫 설치 — 로그인 + 설치를 한 흐름으로.
// 토큰이 지금 이 게이트웨이에서 **실제로 먹히는지** 확인한다(죽지 않는다).
//  true=먹힌다 · false=거부됐다(재로그인 필요) · null=판정 불가(네트워크·게이트웨이 이상).
//  ⚠ null 을 false 로 뭉개면 잠깐의 네트워크 끊김이 멀쩡한 사용자를 재로그인시킨다 → 셋으로 구분한다.
async function tokenAccepted(gw, tok) {
  if (!gw || !tok) return false;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const res = await fetch(gw + "/api/ui/me/profile", { signal: ctl.signal, headers: { authorization: `Bearer ${tok}` } });
    if (res.status === 401 || res.status === 403) return false;
    return res.ok ? true : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

async function cmdSetup(opts = {}) {
  say(`\n${bold("라이블리 설치를 시작합니다.")}`);
  // `--gateway` 를 여기서도 받는다(#1541 T3) — 데스크톱 앱은 주소를 방금 사람에게 받아 들고 있고,
  //  `login` 과 `install` 을 따로 부르는 대신 **setup 하나**로 몰 수 있어야 한다(순서·조건의 정본은 CLI 다).
  //  아래 tokenAccepted 가 **새 주소로** 판정되도록 로그인보다 먼저 쓴다 — 게이트웨이를 바꾸는 경우
  //  옛 주소의 토큰이 '먹힌다'고 나와 로그인을 통째로 건너뛰는 사고(#1087 계열)를 막는다.
  // #2044 — 클라우드 경로면 로그인이 주소까지 정한다(사람은 주소를 모른다). 그 뒤는 종전 설치와 같다.
  //  ★ 여기서 "이미 로그인돼 있나"를 먼저 보지 않는다: 이 경로를 고른 사람은 **어느 워크스페이스인지**를
  //   아직 안 골랐고, 옛 토큰이 먹힌다는 이유로 그 선택을 건너뛰면 엉뚱한 워크스페이스에 설치된다.
  if (opts.cloud) {
    await cmdLogin({ cloud: opts.cloud });
    await cmdInstall(opts);
    await sayShareGuide({ pause: true });
    setupDoneHints();
    return;
  }
  if (opts.gateway) { checkLoginTarget(opts.gateway); writeLively("gateway-url", normGw(opts.gateway)); }
  // ⚠ 토큰이 **있는지**가 아니라 **먹히는지**를 본다(#1087). token() 은 파일 다음에 LIVELY_TOKEN 환경변수도
  //  보므로, 만료·회수된 토큰이나 셸에 남아 있던 옛 env 값이 로그인을 건너뛰게 만들었다. 그러면 설치는
  //  한참 뒤 [1/3] 키트 내려받기에서 401 로 죽고, 그 지점의 메시지만으론 사용자가 뭘 해야 할지 알 수 없다
  //  (실측: "이미 로그인돼 있습니다" → "✗ 토큰이 유효하지 않습니다" 로 설치 실패).
  //  같은 계열의 stale-토큰 shadow 사고가 프로비저닝 셸에서도 있었다 — 그 불변식과 짝이다.
  const accepted = await tokenAccepted(gateway(), token());
  if (accepted === true) info("이미 로그인돼 있습니다 — 설치만 진행합니다.");
  else if (accepted === null) info("로그인 상태를 확인하지 못했습니다(네트워크?) — 그대로 설치를 시도합니다.");
  else await cmdLogin({});
  await cmdInstall(opts);
  await sayShareGuide({ pause: true });
  setupDoneHints();
}

// ── «누가 무엇을 보나요» 상자(#5598) ─────────────────────────────────────────
//  설치를 막 끝낸 사람은 «내 AI 사용이 부지불식간에 공유 · 기록된다» 를 가장 걱정한다(고위드 서비스전략실 2026-11-18).
//  그래서 설치 끝에 한 번, 무엇이 누구에게 보이는지를 상자로 보여 준다. 사람이 직접 치는 터미널이면 Enter 를 받아
//  한 번은 멈춘다(지나치지 않게) — 앱(이벤트 모드)·비대화형(CI·프로비저닝)에서는 멈추지 않는다.
//  문구는 웹 카드 마지막 장(web/v2/share-guide-markup.ts 요약 네 줄)과 같은 사실만 쓴다. 상자 안엔 폭이 터미널마다 다른 기호(· — ↵)를 넣지 않는다
//  (오른쪽 테두리가 어긋난다). 한글은 2칸으로 센다(cols). 창이 좁으면 테두리 없이 같은 줄을 찍는다.
const SG_W = 70;   // 상자 안쪽 폭(칸)
/**
 * (순수 — 테스트 seam) 상자 줄들. color=false 면 ANSI 없이. mode: invite | open | all(워크스페이스의 새 프로젝트 공개 방식).
 *  link 는 «안내 영상»(라이블리 둘러보기) 웹 주소(없으면 그 줄을 뺀다). narrow 면 테두리 없는 꼴.
 */
export function shareGuideLines({ color = true, mode = "invite", link = "", narrow = false } = {}) {
  const k = (code) => (t) => (color ? `${ESC}[${code}m${t}${ESC}[0m` : t);
  const C = {
    line: k("38;5;63"), head: k("48;5;62;38;5;231;1"), headDim: k("48;5;62;38;5;189"),
    priv: k("48;5;62;38;5;231;1"), pub: k("48;5;36;38;5;231;1"), sub: k("38;5;103"), dim: k("38;5;245"),
    cmd: k("38;5;147"), link: k("4;38;5;147"), b: k("1"),
  };
  const pad = (t, w) => t + " ".repeat(Math.max(0, w - cols(stripAnsi(t))));
  const projPub = mode !== "invite";
  const rows = [
    ["AI 세션", C.priv(" 비공개 "), "나와 초대한 사람만 봐요", "관리자도 대화 내용은 못 봐요"],
    ["프로젝트", projPub ? C.pub(" 전체 공개 ") : C.priv(" 비공개 "),
      projPub ? (mode === "open" ? "결과를 남기면 팀 전원이 봐요" : "팀 전원이 봐요") : "나와 초대한 사람만 봐요",
      "초대받아도 남의 세션 안은 못 봐요"],
    ["자료", C.pub(" 전체 공개 "), "올린 파일과 AI가 만든 파일은 팀 전원이 봐요", "앱에서 모은 자료는 모을 때 정한 범위만큼"],
    ["지식", C.pub(" 전체 공개 "), "AI가 정리한 글을 팀 전원이 봐요", "닫힌 자료로 만든 지식은 그 자료를 보는 사람만"],
  ];
  const ways = [
    [C.dim("지식으로 남기기 싫으면"), C.cmd("lively run --readonly") + "  " + C.cmd("--incognito")],
    [C.dim("쓰다가 라이블리를 끄려면"), "AI에게 " + C.cmd("/lively-disconnect")],
  ];
  if (narrow) {
    const out = ["", "  " + C.b("라이블리 / 접근 권한 안내"), ""];
    for (const [what, tag, main, sub] of rows) {
      out.push(`  ${pad(C.b(what), 10)}${tag} ${main}`);
      if (sub) out.push(`  ${" ".repeat(10)}${C.sub(sub)}`);
    }
    out.push("");
    for (const [a, b] of ways) out.push(`  ${a}: ${b}`);
    if (link) out.push(`  안내 영상 보기: ${C.link(link)}`);
    out.push("");
    return out;
  }
  const V = C.line("│");
  const row = (t) => `  ${V} ${pad(t, SG_W - 2)} ${V}`;
  const rule = (ch = "─") => `  ${C.line("├" + ch.repeat(SG_W) + "┤")}`;
  const headL = " 라이블리 / 접근 권한 안내", headR = "처음 한 번만 보여 드려요 ";
  const out = ["", `  ${C.line("╭" + "─".repeat(SG_W) + "╮")}`,
    `  ${V}${C.head(headL + " ".repeat(SG_W - cols(headL) - cols(headR)))}${C.headDim(headR)}${V}`,
    rule(), row("")];
  for (const [what, tag, main, sub] of rows) {
    out.push(row(pad(C.b(what), 10) + pad(tag, 12) + main));
    if (sub) out.push(row(" ".repeat(22) + C.sub(sub)));
    out.push(row(""));
  }
  out.push(rule("╌"));
  for (const [a, b] of ways) out.push(row(pad(a, 26) + b));
  if (link) { out.push(rule()); out.push(row("안내 영상 보기  " + C.link(link))); }
  out.push(`  ${C.line("╰" + "─".repeat(SG_W) + "╯")}`, "");
  return out;
}
/** 상자를 찍는다. pause 면 사람이 직접 치는 터미널에서만 Enter 를 기다린다. 서버를 못 읽어도(옛 서버·네트워크) 초대제 문구로 찍는다. */
export async function sayShareGuide({ pause = false, out = say } = {}) {
  let mode = "invite";
  try {
    const a = await api("/api/ui/v6/project-access", { timeoutMs: 5000 });
    mode = a?.enforced === false ? "all" : a?.mode === "open" ? "open" : "invite";
  } catch { /* 옛 서버 — 새 프로젝트 기본값(초대제)으로 */ }
  const gw = gateway();
  const link = gw ? `${gw}/ui/#/film/intro` : "";   // 라이블리 둘러보기 영상(web/v2/welcome-film.ts INTRO_FILM) — 상민 2026-11-24 «팝업 말고 우리 영상으로»
  const width = Number(process.stderr.columns) || 80;
  for (const l of shareGuideLines({ color: !!TTY, mode, link, narrow: width < SG_W + 6 })) out(l);
  if (!pause || PROMPTER || !interactive()) return;
  const t = ttyIO();
  let done = () => {};
  try {
    t.out.write(`  ${TTY ? `${ESC}[7;1m Enter ${ESC}[0m` : "[Enter]"} 를 누르면 계속합니다 `);
    await new Promise((resolve) => {
      done = resolve;
      for (const ev of ["data", "end", "close", "error"]) t.in.once(ev, done);
      t.in.resume?.();
    });
    t.out.write("\n");
  } finally {
    for (const ev of ["data", "end", "close", "error"]) t.in.removeListener?.(ev, done);
    // ⚠ Windows 는 ttyIO 가 process.stdin 을 돌려주고 close() 가 아무것도 안 한다 — 흐르는 stdin 이 이벤트 루프를 붙잡아
    //  설치가 끝나도 프로세스가 안 끝난다. askHidden 처럼 반드시 멈춘다.
    try { t.in.pause?.(); } catch { /* */ }
    t.close();
  }
}
async function cmdGuide() { await sayShareGuide({ pause: false }); }

// 설치 완료 안내 — 클라우드·자체 호스팅 **두 출구가 같은 말**을 하도록 한 자리에 둔다(정적 문구만 · #1024).
//  자동 실행·Y/n 프롬프트 없음 — 대화형/비대화형 모두 안전.
export function setupDoneHints(out = say, { claude = has("claude") } = {}) {
  //  #6220 — 설치가 이제 Claude Code 를 저절로 깔지 않는다. `lively onboarding` 은 claude 를 여는 명령이라, 없으면 까는 명령부터 준다.
  if (claude) out(dim("\n  ") + bold("lively onboarding") + dim(" 을 실행하여 라이블리 초기 설정을 진행하세요."));
  else out(dim("\n  ") + bold("lively install --harness claude") + dim(" 로 Claude Code 를 설치한 뒤 ") + bold("lively onboarding") + dim(" 을 실행하여 라이블리 초기 설정을 진행하세요."));
  // 노드 연결은 **login·install 과 별개의 단계**다 — 이 안내가 없으면 설치를 끝낸 사람이 [내 컴퓨터] 목록에
  //  자기 기계가 없는 것을 보고 "연결이 실패했다"고 읽는다(실제로는 아무도 시키지 않은 명령이 남아 있는 것).
  //  문서(#/learn/docs/nodes)엔 두 줄로 적혀 있지만 설치 흐름의 어느 출력에도 나오지 않았다.
  //  ⚠ 선택이다 — 웹에서 이 컴퓨터로 세션을 열거나 작업을 맡길 때만 필요한 상시 데몬이라 «시키지» 않고 알린다.
  out(dim("  ") + bold("lively node --daemon") + dim(" 을 실행하면 이 컴퓨터가 [내 컴퓨터] 목록에 연결됩니다(선택 — 웹에서 세션 열기·작업 위탁)."));
  // `curl … | sh` 는 자식 셸이라 이 창의 PATH 는 그대로다 — 바로 `lively status` 를 치면 설치가 안 된 것처럼 보인다(실측: 고객이 본 그 오류가 그대로 다시 나온다).
  out(dim(`  (지금 창에서 'lively: command not found' 가 나면 ${WIN ? "새 PowerShell 창을 여세요" : "새 터미널을 여세요"})`));
}

// ── 10. 인자 파싱 · 디스패치 ───────────────────────────────────────────────
const HELP = `${bold("lively")} — 라이블리 키트 명령

${bold("사용법")}
  lively <명령> [옵션]

${bold("시작하기")}
  setup                  로그인 + 설치를 한 번에 (처음 설치할 때) ${dim("--gateway <url>  --harness <name[,name…]>  --only  --yes")}
  login                  접속 토큰 등록 (가림 입력 — 화면·히스토리에 안 남음)
  logout                 토큰만 지움 (설치는 유지)
  onboarding             내 환경 정리 · 라이블리 첫 세팅을 지금 시작 ${dim("(claude 를 열어 온보딩 스킬 실행 — 언제든 재실행)")}
  guide                  접근 권한 안내 — AI 세션 · 프로젝트 · 지식의 공개 범위 다시 보기

${bold("설치 · 유지보수")}
  install                키트 설치 / 재설치 (멱등)
      --harness <name>   ${dim("내가 쓸 AI. 이 컴퓨터에 없으면 동의를 받고 깔아 줍니다. 쉼표로 여러 개를 줄 수 있습니다(예: claude,codex,cursor)")}
                         ${dim("claude · codex · opencode · antigravity · grok · cursor  (생략하면 AI 도구는 깔지 않습니다)")}
      --only             ${dim("--harness 로 고른 AI 만 연결합니다(생략하면 이 컴퓨터에서 찾은 AI 를 모두 연결)")}
      --yes, -y          ${dim("AI 설치 동의를 묻지 않고 바로 설치합니다(설치 안내 카드는 그대로 보여 줍니다)")}
  update                 지금 최신으로 맞춤 ${dim("(MCP 재등록 포함 — 자동 업데이트가 못 하는 축)")}
      --check            확인만 하고 설치하지 않음
  uninstall              제거 ${dim("--dry-run  --purge  --yes  --harness claude|codex|opencode|antigravity|grok|cursor|all")}

${bold("확인")}
  status                 설치 · 버전 · 하네스 · MCP 상태  ${dim("--json")}
                         ${dim("프로젝트 폴더에서 실행하면 프로젝트 · 공유폴더 동기화 상태도 함께 보여줍니다")}
  doctor                 문제 진단 + 해결책               ${dim("--json")}
  selfcheck              배선 점검 사실 덤프(AI 가 세션과 대조) ${dim("--json")}

${bold("작업")}
  init                   지금 폴더를 프로젝트로 — 기본은 ${bold("제안만")}(무엇을 할지 알려주고 아무것도 안 바꿈)
      --create           새 프로젝트로 만들어 연결  ${dim('--name "<이름>"  --list <리스트id>')}
      --bind <id>        기존 프로젝트에 연결      ${dim("--path <폴더>  --json")}
  run [<프로젝트번호>]    프로젝트 열기 / ${bold("인자 없으면 하네스 바로 실행")}  ${dim("예: lively run 864  ·  lively run --readonly")}
      --readonly         이 세션만 읽기전용(라이블리 읽기 O · 쓰기 X) ${dim("· --incognito(주입·읽기·쓰기 all off) · --normal · --mode <m>")}
      --harness <name>   무인자 실행 때 하네스 선택 ${dim("(기본 claude) · -h/--help 는 이 도움말이다(하네스 자체 도움말은 claude --help 로)")}
      ${dim("레포를 못 가져와도(자격·네트워크 등) 세션은 그대로 시작하고, 무엇이 왜 실패했는지 사람·AI 에게 함께 알립니다.")}
      --require-repo     ${dim("반대로 레포 준비 실패 시 실행을 중단(자동화·프로비저닝 스크립트용)")}
  mode [<normal|readonly|incognito>]  디폴트 실행 모드 조회/설정 ${dim("(lively run 이 --mode 없을 때 읽음)")}
  scope                               이 컴퓨터의 기록 범위 조회 ${dim("(방식 — 작업 폴더에서만 | 어디서나 — 은 조직 관리자가 정함)")}
  work-root [list|add|remove] [경로]  이 폴더에서 라이블리 켜기(add)·끄기(remove) — 방식에 맞춰 작업 폴더·제외 폴더 목록을 바꿈 ${dim("(경로 생략 = 지금 폴더 · /lively-connect·/lively-disconnect 가 부르는 것)")}
  off [--remember [경로]]           이 세션에서 라이블리 끄기 ${dim("(기본은 이 세션만 · --remember = 이 폴더와 그 아래를 앞으로 여는 세션까지 · /lively-mode off 가 부르는 것)")}
  on [--remember [경로]]            꺼 둔·읽기전용 세션 다시 켜기, 꺼진 폴더면 이 폴더 켜기 ${dim("(/lively-mode on 이 부르는 것)")}
  readonly                          이 세션을 읽기전용으로 ${dim("(읽기만 — 기록·대화 업로드·쓰는 도구가 멈춤 · 이 세션만 · /lively-mode readonly 가 부르는 것)")}
  workspace              이 PC에 연결한 워크스페이스 목록
  run --ws <이름>        선택한 워크스페이스에서 새 세션 열기
  on --ws <이름> --remember    이 폴더와 하위 폴더의 새 세션에 적용
      switch             다른 워크스페이스로 옮기기 ${dim("(다시 로그인 — 노드·MCP 도 함께 따라갑니다)")}
  resume <세션id>         다른 환경/멤버에서 만든 내 세션을 이 PC 로 이어받기 ${dim("--node <id>  --print(내려받기만)")}
  backfill                이 PC 의 기존 대화 기록을 중앙에 소급 업로드 ${dim("--harness claude|codex (기본 claude)  --dry-run")}
  share [<세션id>]         이 세션(진행 중 포함)을 팀원과 공유 — 최신 내용 올리고 열람 링크 출력 ${dim("--node <id>  --json")}
  delegate "<작업>"       무거운 작업을 워커/중앙에 위탁 — 진행을 미러하며 결과 출력 후 종료 ${dim('예: lively delegate "테스트 실행" --ram 2048')}
      --repo <이름> [--ref main]  대상 레포 자동 준비(공유 base→worktree, cwd 로)  ${dim("--ram/--cpu/--disk N  --docker  --node <id>  --timeout <초>")}
      --detach               번호만 반환하고 즉시 종료  ${dim("(나중에 lively delegate logs <번호>)")}
  delegate status|logs|cancel <번호> · delegate list
  node                   이 PC 를 노드로 연결 — 웹에서 로컬 터미널 관리/위탁 ${dim("(foreground, Ctrl-C 로 종료)")}
      --daemon               상시화(부팅·로그인마다 자동) ${dim("macOS launchd · Linux systemd --user")}   ·   node stop  데몬 해제
  repo list              이 머신에서 뜰 수 있는 레포 + 로컬 상태
  repo pin <레포>        코드 근거 분석용 읽기전용 핀(SHA 고정) ${dim("--ref main  --path .  ·  pin remove <레포>")}
  repo worktree <레포>   워크트리 생성(코드 작업면) — 프로젝트면 그 폴더의 <레포> 자리 ${dim("--branch b  --ref main  --path .  ·  worktree remove <레포> [--force]")}
  reclaim [<경로>]       재생성 가능한 파생물 회수(node_modules·dist…) — ${dim("기본 dry-run  ·  --apply 로 실제 삭제  ·  --remove-worktree")}
  node-action --list     노드 작업 러너(노드 에이전트가 부른다) — ${dim("이 kit 이 아는 등록 작업 목록(storage.evict · storage.report)")}
  file address <경로>     세션 안 경로 → 파일 주소 + 링크 ${dim("(shared/project/<번호>/… · apps/<앱>/… — 매니지드는 /work/ 를 뗀 것)")}
  file path <주소>        파일 주소 → 이 세션 안 경로 ${dim("(이 세션에 안 붙은 곳이면 까닭을 알려 줍니다)")}
  file url <주소>         받기 서명 주소(15분) ${dim("--put 올리기 주소  ·  --ttl <초>  ·  --json")}
  github login           깃허브에 한 번 로그인 — 내 모든 샌드박스의 git 과 gh 가 씁니다 ${dim("github status · github logout")}
  env                    저장해 둔 내 비밀값의 이름 ${dim("(값은 보이지 않습니다)")}
  env -- <명령>          비밀값을 새로 받아 그 명령의 환경변수로 넣고 실행 ${dim("(세션을 새로 열지 않아도 됩니다)")}

${bold("옵션")}
  --gateway <url>        게이트웨이 주소 지정 (login 과 함께)
  --cloud [url]          라이블리 클라우드로 로그인 — 주소를 몰라도 된다 ${dim("(기본 app.lvly.io)")}
  --token <토큰>         비대화형 로그인 (스크립트 · 프로비저닝용)
  --use-env-token        login 이 LIVELY_TOKEN 환경변수의 토큰을 그대로 씁니다 ${dim("(데스크톱 앱용 · 토큰은 인자로 받지 않습니다)")}
  --json-events          진행 상황을 stdout 에 NDJSON 으로 ${dim("(데스크톱 앱·자동화용 — 사람용 출력은 stderr 그대로)")}
                         ${dim("확인이 필요하면 prompt 이벤트를 내고 stdin 의 {\"t\":\"answer\",\"id\":…,\"value\":…} 한 줄을 기다립니다.")}
  -v, --version          버전
  -h, --help             이 도움말 ${dim("· `lively <명령> --help` · `lively help <명령>` = 그 명령의 도움말(명령은 실행하지 않음)")}

${dim("업데이트는 보통 자동입니다 — 세션을 켜면 키트가 알아서 최신이 됩니다.")}
${dim("`lively update` 는 지금 당장 맞추거나, 관리자가 MCP 서버를 추가했을 때 씁니다.")}`;

// ── 도움말 가드(#5028) ────────────────────────────────────────────────────────
//  종전엔 `-h/--help` 가 **명령이 없을 때만** 도움말이었다. `lively delegate --help` 는 «--help» 라는 지시의
//  실제 위탁을 만들고 배치를 기다렸고(AI 세션들이 사용법을 보려다 반복해서 밟았다), `uninstall --help` 는 제거를,
//  `logout --help` 는 로그아웃을, `onboarding --help` 는 «--help» 프롬프트로 claude 를 띄웠다.
//  원칙(일반적인 CLI 관례): `--` 앞 어디에든 `-h`/`--help` 가 있으면 **어떤 명령도 실행하지 않고** 그 명령의 도움말만 낸다.
//   · `lively help <명령>` 도 같은 자리로 온다. 하위 명령이 있는 명령은 `lively <명령> help` 도 받는다.
//   · `--` 뒤는 명령의 몫이다(예: `lively delegate -- "--help 옵션 설명해"` 는 그대로 위탁).
const CMD_ALIASES = { upgrade: "update", remove: "uninstall" };
// 첫 인자가 하위 명령 자리인 명령 — 여기선 `help` 낱말을 하위 명령으로 읽는다(`lively repo help`).
//  run·onboarding 은 아니다: 그 뒤는 하네스·프롬프트로 넘기는 자리라 `help` 가 정당한 값일 수 있다.
const HELP_WORD_COMMANDS = new Set(["delegate", "repo", "workspace", "file", "node", "mode", "github", "env"]);

/** argv 가 도움말 요청이면 `{ topic }`(topic=명령 이름 · 없으면 null = 전체 도움말), 아니면 null. 순수 — 테스트 seam. */
function helpRequest(argv) {
  const args = argv.map(String);
  const dd = args.indexOf("--");
  const head = dd < 0 ? args : args.slice(0, dd);
  const pos = parse(head)._;
  const cmd = pos[0] || null;
  if (cmd === "help") return { topic: pos[1] || null };
  if (head.some((a) => a === "-h" || a === "--help")) return { topic: cmd };
  if (cmd && HELP_WORD_COMMANDS.has(cmd) && pos[1] === "help") return { topic: cmd };
  return null;
}

/**
 * 한 명령의 도움말 텍스트(없는 명령이면 null).
 *  delegate·node 는 각자 모듈의 상세 사용법을, 나머지는 전체 HELP 에서 그 명령 줄(+ 들여 쓴 이어지는 줄)을 잘라 쓴다 —
 *  HELP 가 정본이라 명령별 문구를 따로 두면 생기는 드리프트가 없다.
 */
async function commandHelp(topic) {
  const cmd = CMD_ALIASES[topic] || topic;
  // 형제 모듈은 부트스트랩 직후엔 없을 수 있다(lively.mjs 한 파일만 내려받는 단계) — 없으면 HELP 절로 폴백한다.
  const fromModule = { delegate: ["./cmd-delegate.mjs", "delegateUsage"], node: ["./cmd-node.mjs", "nodeUsage"] }[cmd];
  if (fromModule) {
    try { return (await import(new URL(fromModule[0], import.meta.url)))[fromModule[1]](); } catch { /* 폴백 */ }
  }
  const lines = HELP.split("\n");
  const picked = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^  (\S+)/.exec(stripAnsi(lines[i]));
    if (!m || m[1] !== cmd) continue;
    picked.push(lines[i]);
    while (i + 1 < lines.length && /^ {4,}\S/.test(stripAnsi(lines[i + 1]))) picked.push(lines[++i]);
  }
  if (!picked.length) {
    // 하네스가 띄우는 stdio 서버 — 사람이 칠 일이 없어 HELP 에 없다. 그래도 «알 수 없는 명령» 이라고 하면 거짓이다.
    if (cmd === "mcp" || cmd === "mcp-local") return `사용법: lively ${cmd}   ${dim(`(${cmd === "mcp" ? "게이트웨이 MCP 의 로컬 stdio 프록시" : "로컬 조작 stdio MCP 서버"} — 하네스가 세션마다 띄웁니다. 직접 실행할 일 없음)`)}`;
    if (cmd === "version") return `사용법: lively version   ${dim("(= lively -v · --version)")}`;
    if (cmd === "help") return `사용법: lively help [<명령>]   ${dim("(= lively <명령> --help)")}`;
    return null;
  }
  return `${bold("사용법")}: lively ${cmd} …\n\n${picked.join("\n")}\n\n${dim("전체 명령: lively --help")}`;
}

// 부른 도움말은 stdout 으로(관례 — `lively delegate --help | head` 가 되게). 이벤트 모드에선 stdout 이 NDJSON 이라 stderr 로.
//  잘못 쳐서 나오는 사용법(모르는 명령·옵션)은 종전대로 stderr 다.
//  색은 stderr 기준으로 정해지므로 stdout 이 터미널이 아니면(파이프) 걷어 낸다.
const helpOut = (s) => { if (EV) say(s); else process.stdout.write((process.stdout.isTTY ? s : stripAnsi(s)) + "\n"); };
async function cmdHelp(topic) {
  if (!topic) { helpOut(HELP); return; }
  const text = await commandHelp(topic);
  if (text) { helpOut(text); return; }
  say(red(`알 수 없는 명령: ${topic}\n`));
  say(HELP);
  process.exit(2);
}

// 공통 파서(parse)의 옵션만 받는 명령 — 여기에 모르는 `-x`/`--xyz` 가 오면 실행하지 않는다.
//  종전엔 조용히 버려져 `lively uninstall --dryrun`(오타) 이 **실제 제거**가 됐다. 나머지 명령은 인자 원형을
//  각자 해석한다(delegate·node·run 등 — 그쪽 규칙은 그 모듈에).
const PARSE_ONLY_COMMANDS = new Set(["setup", "login", "logout", "install", "update", "upgrade", "uninstall", "remove", "status", "doctor", "selfcheck", "version"]);
function unknownFlags(cmd, o) {
  if (!PARSE_ONLY_COMMANDS.has(cmd)) return [];
  return o._.slice(1).filter((t) => /^--?[A-Za-z]/.test(t));
}

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--gateway") o.gateway = argv[++i];
    // #2044 — 클라우드 로그인. 값 없이 주면 기본 주소(app.lvly.io)를 쓴다. 게이트웨이 주소를 **모르는**
    //  사람이 쓰는 경로라, 값을 요구하면 그 자체가 이 옵션의 존재 이유를 무너뜨린다.
    else if (t === "--cloud") { const n = argv[i + 1]; o.cloud = (n && !n.startsWith("-")) ? argv[++i] : DEFAULT_CLOUD_URL; }
    else if (t === "--token") o.token = argv[++i];
    else if (t === "--harness") o.harness = argv[++i];
    else if (t === "--check") o.check = true;
    else if (t === "--json") o.json = true;
    else if (t === "--json-events") o.jsonEvents = true;   // 앱↔CLI 계약(#1541 T1) — stdout NDJSON
    else if (t === "--dry-run") o.dryRun = true;
    else if (t === "--purge") o.purge = true;
    else if (t === "--yes" || t === "-y") o.yes = true;
    else if (t === "--only") o.only = true;   // install: --harness 로 고른 것만 배선(#5650)
    else if (t === "--use-env-token") o.useEnvToken = true;   // login: LIVELY_TOKEN env 를 무조건 쓴다(#5650 — 앱 전용)
    else if (t === "-v" || t === "--version") o.version = true;
    else if (t === "-h" || t === "--help") o.help = true;
    else o._.push(t);
  }
  return o;
}

// ── 세션(#905 C1) — resume(다른 환경의 내 세션 이어받기) · backfill(기존 claude 기록 소급 업로드)
//  · share(진행 중 세션 공유 링크). 본체·사연은 cmd-session.mjs (여긴 위임만).
async function cmdResume(args) {
  const { sessionCommands } = await import(new URL("./cmd-session.mjs", import.meta.url));
  return sessionCommands(cliCtx()).cmdResume(args);
}
async function cmdBackfill(args) {
  const { sessionCommands } = await import(new URL("./cmd-session.mjs", import.meta.url));
  return sessionCommands(cliCtx()).cmdBackfill(args);
}
async function cmdShare(args) {
  const { sessionCommands } = await import(new URL("./cmd-session.mjs", import.meta.url));
  return sessionCommands({ ...cliCtx(), shellSession }).cmdShare(args);
}

// lively file address <경로> · file path <주소> · file url <주소> [--put] [--ttl 초] [--json] — 파일 주소(#4673).
//  판정 · 변환의 정본은 게이트웨이(capabilities/files.ts — MCP 도구 file_address · file_path · file_url 와 같은 handler)이고 여기는 겉이다.
//  이 명령을 부른 세션(LIVELY_SESSION_ID)을 함께 싣는다 — 「이 세션 안 경로」 를 서버가 그 세션의 작업 폴더 · 붙은 앱으로 푼다.
//  사람용 안내는 stderr, 결과 한 줄(주소 · 경로 · url)은 stdout — 스크립트가 `$(lively file path …)` 로 받게.
async function cmdFile(args) {
  const sub = args[0] || "";
  const rest = args.slice(1);
  const json = rest.includes("--json");
  const ti = rest.indexOf("--ttl");
  const ttl = ti >= 0 ? Number(rest[ti + 1]) : undefined;
  const target = rest.filter((a, i) => !a.startsWith("--") && !(ti >= 0 && i === ti + 1)).join(" ").trim();   // 빈칸 든 경로를 따옴표 없이 줘도
  if (!["address", "path", "url"].includes(sub) || !target) {
    say("사용법: lively file address <경로> · lively file path <주소> · lively file url <주소> [--put] [--ttl 초] [--json]");
    process.exit(2);
  }
  const gw = gateway(), tok = token();
  if (!gw) die("게이트웨이 주소를 모릅니다 — `lively login --gateway <url>` 로 지정하세요.");
  if (!tok) die("로그인이 필요합니다 — `lively login` 을 먼저 실행하세요.");
  //  상대경로는 지금 폴더 기준 절대경로로 — 그 자리에 파일 · 폴더가 있을 때만(주소 `shared/…` 를 경로로 잘못 읽지 않게).
  let arg = target;
  if (sub === "address" && !isAbsolute(arg) && existsSync(resolve(process.cwd(), arg))) arg = resolve(process.cwd(), arg);
  //  address · path 는 읽기(GET ?path= · ?address=), url 은 발급(POST 본문).
  const isUrl = sub === "url";
  const route = sub === "address" ? `/api/ui/files/address?path=${encodeURIComponent(arg)}`
    : sub === "path" ? `/api/ui/files/path?address=${encodeURIComponent(arg)}` : "/api/ui/files/url";
  const body = isUrl ? { address: arg, method: rest.includes("--put") ? "PUT" : "GET", ...(Number.isFinite(ttl) ? { expires_in: ttl } : {}) } : null;
  const headers = { authorization: `Bearer ${tok}`, ...(isUrl ? { "content-type": "application/json" } : {}) };
  const sess = (process.env.LIVELY_SESSION_ID || "").trim();
  if (sess) headers["x-lively-session"] = sess;
  //  세션 모드(#1007+) — MCP 프록시와 같은 헤더를 싣는다. 읽기전용 세션이면 게이트웨이가 올리기 주소를 주지 않는다.
  const mode = (process.env.LIVELY_MODE || "").trim().toLowerCase();
  if (mode) headers["x-lively-mode"] = mode;
  let r, j = null;
  try { r = await fetch(gw + route, { method: isUrl ? "POST" : "GET", headers, ...(isUrl ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) }); }
  catch (e) { die(`게이트웨이에 닿지 못했습니다 — ${e?.cause?.code || e?.message || e}`); }
  try { j = await r.json(); } catch { /* 본문 없음 */ }
  if (!r.ok) die((j && j.error) || `게이트웨이 오류 ${r.status}`);
  if (json) { process.stdout.write(JSON.stringify(j) + "\n"); return; }
  if (sub === "address") {
    if (!j.address) { say(red(j.reason || "주소가 없습니다")); process.exit(1); }
    process.stdout.write(j.address + "\n");
    if (j.link) say(dim(j.link));
    return;
  }
  //  #4822 — 옛 주소였으면(웹에서 이름을 바꾸거나 옮긴 파일) 지금 자리로 답했다는 것을 stderr 로 알린다(stdout 은 경로 · url 한 줄 그대로).
  const movedNote = () => { if (j.moved_from) say(dim(`옮겨진 파일 — 옛 주소 ${j.moved_from} → 지금 ${j.address}`)); };
  if (sub === "path") {
    if (!j.path) { say(red(j.reason || "이 세션엔 없는 자리입니다")); process.exit(1); }
    process.stdout.write(j.path + "\n");
    movedNote();
    return;
  }
  process.stdout.write(j.url + "\n");
  movedNote();
  say(dim(`${j.method === "PUT" ? "올리기" : "받기"} · ${j.expires_at} 까지 — ${j.method === "PUT" ? "curl -fsS -T <파일> '<url>'" : "curl -fsSL -o <파일> '<url>'"}`));
}

// lively onboarding [초기프롬프트…] — 온보딩 스킬을 이 PC 에서 바로 실행한다.
//  claude 를 초기 프롬프트("온보딩 도와줘")로 띄우면 하네스가 그 문구로 lively-onboarding 스킬을 소환한다.
//  설치 직후 제안과 사람의 수동 재실행이 같은 진입을 쓴다. cmdResume 과 동형(has 가드 + spawnSync inherit).
//  ⚠ 자동승인 플래그는 주지 않는다 — 멤버가 깔아둔 auto-approve 를 쓰고 나머지는 정상 권한 프롬프트(온보딩은 신뢰가 전부).
//  --print 는 실제로 안 띄우고 실행할 명령만 출력(테스트·확인용, resume 과 동일 관례).
function cmdOnboarding(rest) {
  const printOnly = rest.includes("--print") || rest.includes("--dry-run");
  const prompt = rest.filter((a) => a !== "--print" && a !== "--dry-run").join(" ").trim() || "온보딩 도와줘";
  if (printOnly) { say(`claude ${JSON.stringify(prompt)}`); return; }
  //  #6220 — `lively install` 만으로는 이제 Claude Code 를 깔지 않는다. 까는 명령을 그대로 준다.
  if (!has("claude")) { say(red("claude 실행파일을 못 찾았습니다 — 먼저 `lively install --harness claude` 로 Claude Code 를 설치하세요.")); process.exit(1); }
  say(dim(`  · 온보딩 세션을 엽니다 — "${prompt}"`));
  const st = spawnSync("claude", [prompt], { stdio: "inherit", cwd: process.cwd() }).status;
  process.exit(st ?? 0);
}

// 이벤트 채널 기동(#1541 T1) — `--json-events` 일 때만. 여기서만 켜므로 플래그가 없으면 stdout 은 종전대로 빈다.
//  ⚠ **stdin 을 여는 것도 여기서만** 한다: 평소에 stdin 을 resume 하면 파이프 입력을 기다리는 명령들의
//   동작이 바뀐다(`curl … | sh` 부트스트랩이 정확히 그 형태다).
//  ⚠ 쓰기는 **writeSync(fd 1)** 로 한다. process.stdout 은 파이프일 때 비동기라(POSIX) 마지막 `end` 이벤트가
//   프로세스 종료와 경합해 통째로 유실될 수 있다 — 앱은 그 한 줄로 성공·실패를 판정하므로 유실이 곧 오판이다.
function startEvents(cmd) {
  const write = (line) => {
    try { writeSync(1, line); }
    catch { try { process.stdout.write(line); } catch { /* stdout 닫힘 — 보고를 못 해도 명령은 계속한다 */ } }
  };
  EV = createEmitter({ write });
  const src = lineReader(process.stdin);
  PROMPTER = createPrompter({ emit: EV.emit, onLine: src.onLine, onEnd: src.onEnd });
  EV.start(cmd, CLI_VERSION);
}
/**
 * end 를 정확히 한 번 낸다(정상 종료·die·exit 훅이 모두 이 문을 지난다).
 *
 * ⚠ 그리고 **stdin 핸들을 놓아준다.** 이벤트 모드는 답을 받으려고 stdin 을 열어 두는데(그게 프롬프트의 전제다),
 *  그 핸들이 이벤트 루프를 붙잡고 있어서 놓지 않으면 **명령이 끝나도 프로세스가 영영 안 죽는다** — 앱 입장에선
 *  `lively install` 이 성공 보고를 하고도 종료되지 않는다(통합 테스트가 실제로 이걸 잡았다: exit=null).
 *  process.exit() 로 끊지 않는 이유는 stderr 다 — 파이프일 때 비동기라 사람용 출력이 잘린다.
 *  핸들만 놓으면 루프가 자연히 비면서 남은 출력이 flush 된다.
 */
function endEvents(okFlag, code) {
  if (!EV) return;
  EV.end(okFlag, code);
  EV = null; PROMPTER = null;
  try { process.stdin.pause(); process.stdin.unref?.(); } catch { /* 이미 닫힘 */ }
}

async function main() {
  const { args: argv, ws } = workspaceArgs(process.argv.slice(2));
  const o = parse(argv);
  // 도움말 요청이 **모든 명령보다 세다**(#5028) — 아무것도 실행하지 않고 도움말만 낸다.
  const helpReq = helpRequest(argv);
  const cmd = helpReq ? "help" : (o._[0] || (o.version ? "version" : "status"));
  if (!o.jsonEvents) return (await selectWorkspace(cmd, ws, argv)) || dispatch(cmd, o, argv);
  startEvents(cmd);
  // end 는 **모든 경로**에서 정확히 한 번 나가야 한다(앱이 그 한 줄로 성공·실패를 판정한다):
  //  ⓐ 정상 반환 ⓑ 예외 ⓒ die() ⓓ 명령이 스스로 process.exit() 하는 경우(onboarding 등) — ⓓ 만 훅으로 잡힌다.
  process.on("exit", (code) => endEvents(!code, code));
  try {
    if (!(await selectWorkspace(cmd, ws, argv))) await dispatch(cmd, o, argv);
    endEvents(true, 0);
  } catch (e) {
    if (EV) EV.notice("error", String(e?.message || e));
    endEvents(false, 1);
    throw e;
  }
}

async function dispatch(cmd, o, argv) {
  const bad = unknownFlags(cmd, o);
  if (bad.length) {
    say(red(`알 수 없는 옵션: ${bad.join(" ")} — 아무것도 실행하지 않았습니다.\n`));
    say((await commandHelp(cmd)) || HELP);
    process.exit(2);
  }
  switch (cmd) {
    case "setup": return cmdSetup(o);
    case "login": { await cmdLogin(o); return; }
    case "logout": return cmdLogout();
    // onboarding — 온보딩 스킬을 이 PC 에서 바로 실행(설치 직후 제안·수동 재실행 공용). 나머지 인자=초기 프롬프트.
    case "onboarding": return cmdOnboarding(argv.slice(argv.indexOf("onboarding") + 1));
    case "guide": return cmdGuide();
    case "install": { await cmdInstall(o); return; }
    case "update": case "upgrade": return cmdUpdate(o);
    case "uninstall": case "remove": return cmdUninstall(o);
    case "init": return cmdInit(argv.slice(argv.indexOf("init") + 1));
    case "status": return cmdStatus(o);
    case "doctor": return cmdDoctor(o);
    case "selfcheck": return cmdSelfcheck(o);
    // run 은 나머지 인자를 **그대로** 넘긴다(모드 플래그만 cmdRun 이 소비, 나머지는 work.mjs/하네스로 원형 보존).
    case "run": return cmdRun(argv.slice(argv.indexOf("run") + 1));
    // mode — 디폴트 실행 모드(normal|readonly|incognito) 조회/설정(#1007+). lively run 이 이걸 읽는다.
    case "mode": return cmdMode(argv.slice(argv.indexOf("mode") + 1));
    case "scope": return cmdScope(argv.slice(argv.indexOf("scope") + 1));
    case "work-root": return cmdWorkRoot(argv.slice(argv.indexOf("work-root") + 1));
    case "off": return cmdOff(argv.slice(argv.indexOf("off") + 1));
    case "on": return cmdOn(argv.slice(argv.indexOf("on") + 1));
    case "readonly": return cmdReadonly(argv.slice(argv.indexOf("readonly") + 1));
    // workspace — 지금 어느 워크스페이스에 매여 있나 + 전환(#2215). 계정 하나가 여러 워크스페이스에 속한다.
    case "workspace": return cmdWorkspace(argv.slice(argv.indexOf("workspace") + 1));
    // delegate 도 나머지 인자 원형 보존(--ram 등 delegate 전용 옵션이 CLI 공통 파서에 안 먹히게).
    case "delegate": return cmdDelegate(argv.slice(argv.indexOf("delegate") + 1));
    // node — 이 PC 를 라이블리 노드로 연결(데몬 없이 foreground). 나머지 인자 원형 보존.
    case "node": return cmdNode(argv.slice(argv.indexOf("node") + 1));
    // mcp-local — 로컬 조작 stdio MCP 서버(하네스가 spawn). stdin 이 닫힐 때까지 블로킹.
    case "mcp-local": return cmdMcpLocal();
    // mcp — 게이트웨이 MCP 의 로컬 stdio 프록시(하네스가 spawn, #1079). 마찬가지로 블로킹.
    case "mcp": return cmdMcpGateway();
    // repo — 워크트리 셀프서비스(list/worktree). MCP 툴과 같은 코어. 나머지 인자 원형 보존.
    case "repo": return cmdRepo(argv.slice(argv.indexOf("repo") + 1));
    // reclaim — 이 PC 의 프로젝트 폴더에서 파생물 회수(#2621). 서버 workspace_reclaim 과 **같은 코어**.
    case "reclaim": return cmdReclaim(argv.slice(argv.indexOf("reclaim") + 1));
    case "node-action": return cmdNodeAction(argv.slice(argv.indexOf("node-action") + 1));
    // resume — 다른 환경에서 내 세션 이어받기(#905 C1). 중앙 기록을 받은 하네스로 대화를 연다.
    case "resume": return cmdResume(argv.slice(argv.indexOf("resume") + 1));
    // backfill — 이 머신의 하네스 기록을 중앙에 소급 업로드(#905 C1).
    case "backfill": return cmdBackfill(argv.slice(argv.indexOf("backfill") + 1));
    case "share": return cmdShare(argv.slice(argv.indexOf("share") + 1));
    // file — 파일 주소(#4673): 세션 안 경로 ↔ 주소 · 서명 주소. 나머지 인자 원형 보존(빈칸 든 경로).
    case "file": return cmdFile(argv.slice(argv.indexOf("file") + 1));
    // env — 저장해 둔 비밀값을 보거나(이름만) 명령 하나에 넣는다(#6811). 본체는 lively-env.mjs.
    case "env": return (await import(new URL("./lively-env.mjs", import.meta.url))).envCommand(cliCtx(), argv.slice(argv.indexOf("env") + 1));
    // github — 깃허브 로그인을 한 번 받아 서버에 둔다(#6807). 본체는 cmd-credential.mjs.
    case "github": return (await import(new URL("./cmd-credential.mjs", import.meta.url))).credentialCommands(cliCtx()).cmdGithub(argv.slice(argv.indexOf("github") + 1));
    case "version": say(`lively ${CLI_VERSION}${readLively("kit-version") ? dim("  · 키트 " + readLively("kit-version")) : ""}`); return;
    case "help": return cmdHelp(helpRequest(argv)?.topic ?? null);
    default:
      say(red(`알 수 없는 명령: ${cmd}\n`));
      say(HELP);
      process.exit(2);
  }
}

// 직접 실행일 때만 동작 — 테스트가 export 를 import 해도 명령이 돌지 않게(user-install.mjs 와 같은 가드).
//  ⚠ 비교는 realpath 로 — /tmp 는 macOS 에서 /private/tmp 심링크라 URL 문자열 비교가 어긋난다(v0.1.131 회귀 실측).
const DIRECT_RUN = (() => {
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] || ""); }
  catch { return false; }   // 판정 불가 = import 로 본다(설치기와 달리 CLI 는 '조용히 아무것도 안 함'이 안전한 기본).
})();
if (DIRECT_RUN) main().catch((e) => die(e?.message || String(e)));

export { CLI_CAPS, KNOWN_HARNESS_IDS };
export { parse, helpRequest, commandHelp, detectHarnesses, verifyBundle, normGw, gatherStatus, registerClaudeMcp, backupUserMcp, winArg, winSpawnArgs, loginEscapeToken, REQUIRED_HOOKS, CLI_VERSION };
export { MODES, extractMode, hasExplicitMode, modeEnv, defaultMode, syncDefaultMode }; // #1007+ 실행 모드(normal|readonly|incognito) — 테스트용
