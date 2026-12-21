#!/usr/bin/env node
// 키트 자가 업데이터(#858) — 게이트웨이의 최신 키트를 백그라운드로 받아 **멱등 재설치**한다.
//
// 왜: 멤버 키트의 네 축 중 셋(회사맥락·런타임설정·하네스자산)은 이미 매 세션 라이브 동기화된다. 남은 하나
//  — **키트 코드(훅 .mjs)와 배선(settings.json·config.toml)** — 만 재설치가 필요해서, 훅을 하나 추가할 때마다
//  전원이 설치 한 줄을 손으로 돌려야 했다. 그 마지막 수동 단계를 없앤다.
//
// 모델(클로드 코드 오토업데이터와 동형 — code.claude.com/docs/en/setup):
//   체크 = 세션 시작(session-preload 가 kit_version 불일치를 보면 이 스크립트를 detached 로 띄운다)
//   설치 = 백그라운드(현재 세션 밖 — 세션은 즉시 진행한다)
//   적용 = **다음 세션**(하네스가 훅·설정을 세션 시작에 스냅샷하므로 자연히 그렇게 된다)
// 그래서 이 스크립트는 훅으로 배선되지 않는다 — session-preload 가 낳는 자식이다(직접 실행도 가능).
//
// 하는 일: /install 번들 다운로드 → **검증**(필수 파일 + node --check) → 번들 동봉 user-install.mjs 실행
//          (비파괴·멱등 — 백업 후 센티넬/‌dedup 머지) → ~/.lively/kit-version 스탬프 → 다음 세션 안내 1줄.
// MCP 등록(#862): **ADDITIVE reconcile 만** 한다 — 누락된 기대 서버(lively·lively-local·org)를 ~/.claude.json 에
//          직접 추가하되 **remove 는 절대 안 한다**(과거엔 비원자 remove→add 가 백그라운드 중간실패로 등록을
//          잃을 수 있어 아예 건너뛰었다 — additive 는 그 실패모드가 없어 안전). 기존 항목·유저 것은 불변.
//          claude 바이너리 비의존(claude mcp add 대신 그 파일을 직접 편집 → detached PATH 빈약해도 동작).
//          Codex 는 설치기가 config.toml 관리블록을 통째 갱신하므로 별도 불요(claude 전용 갭 해소).
//          한계: 이 reconcile 코드가 멤버에 먼저 배달돼야 도니 **새 서버는 다음 kit 업데이트에 등록**된다(1회 지연).
//
// 안전장치
//  · 락(O_EXCL)      — 동시 세션 N개가 떠도 업데이트는 한 번만(스테일 락 10분 후 회수).
//  · 백오프          — 같은 버전으로 실패했으면 6시간 안엔 재시도 안 함(게이트웨이·네트워크 두들기지 않음).
//  · 사전 검증       — 깨진 번들로 훅을 덮으면 전원 훅이 죽는다. 설치 전에 필수 파일 + 구문(node --check) 강제.
//  · 전 경로 fail-open — 어떤 실패든 exit 0, 기존 설치 그대로(마지막으로 성공한 키트가 계속 돈다).
// 끄기: LIVELY_OFF=1 · LIVELY_NO_AUTO_UPDATE=1 · 어드민 토글(hooks-config.json hooks.self_update === false)
// 토큰 값은 절대 출력/로깅하지 않는다.
import {
  readFileSync, writeFileSync, appendFileSync, mkdirSync, mkdtempSync, rmSync,
  existsSync, statSync, openSync, closeSync, accessSync, renameSync, realpathSync, chmodSync, constants as FSC,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { hostEffects } from "./host-effects-port.mjs";
// 동적 import 다 — 이 파일은 자가 치유 경로라, 옆 모듈이 없는 훅 폴더(부분 복사·옛 설치)에서도 떠서 다음 번들을 받아야 한다.
//  없으면 종전 심 직결 항목을 쓰고 교정을 건너뛴다.
const stdioLaunch = await import("./stdio-launch.mjs").catch(() => null);

const execFileSync = (...args) => hostEffects.execFileSync(...args);
const fetch = (...args) => hostEffects.fetch(...args);
import { join } from "node:path";

if (process.env.LIVELY_OFF === "1" || process.env.LIVELY_HOOKS_OFF === "1") process.exit(0);
if (process.env.LIVELY_NO_AUTO_UPDATE === "1") process.exit(0);

const HOME = process.env.LIVELY_HOME || homedir();
const LIVELY = join(HOME, ".lively");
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
//  (정본 harness-registry.codexHomeDir, #6053 — 그 세션의 codex 가 읽는 폴더의 배선을 본다).
function codexHomeDir(home, env = process.env) {
  const ch = String(env.CODEX_HOME || "").trim();
  if (!ch) return join(home, ".codex");
  if (!env.LIVELY_HOME) return ch;
  const norm = (p) => { const s = String(p || "").replace(/[\\/]+/g, "/").replace(/\/+$/, ""); return process.platform === "win32" ? s.toLowerCase() : s; };
  const c = norm(ch), r = norm(env.LIVELY_HOME);
  return (c === r || c.startsWith(r + "/")) ? ch : join(home, ".codex");
}
const CODEX_DIR = codexHomeDir(HOME);

const LOCK = join(LIVELY, "update.lock");
const STATE = join(LIVELY, "update-state.json");
const STAMP = join(LIVELY, "kit-version");
const NOTICE = join(LIVELY, "update-notice");
const LOGF = join(LIVELY, "update.log");

const LOCK_STALE_MS = 10 * 60 * 1000;      // 죽은 프로세스가 남긴 락 회수 시점
const BACKOFF_MS = 6 * 60 * 60 * 1000;     // 같은 버전 실패 후 재시도 간격
const FETCH_MS = 60_000;                   // 번들 다운로드(백그라운드라 넉넉히)
const INSTALL_MS = 180_000;                // 설치기 상한

// tar 실행파일 — **PATH 해석에만 기대지 않는다.**
//  윈도우 실기기의 update-state.json 에 `tar -xzf` 실패가 남았다(#1510 로 넘어온 미해결건). tar.exe 는
//  윈도우 10 1803+ 에 System32 로 기본 동봉되므로 '설치 안 됨'보다 **훅 실행 컨텍스트의 PATH 에 System32 가
//  없는 쪽**이 유력하다 — 훅은 하네스가 준 env 로 돌고, 그 PATH 는 사용자의 대화형 셸과 다를 수 있다.
//  자가 업데이트가 막히면 우리가 고친 키트가 **자동으로는 영영 안 간다**(수동 `lively update` 만 된다).
//  ⚠ 이건 가설에 기반한 하드닝이고 실기기 재확인 전이다. 다만 회귀 위험이 없다 — 절대경로가 있으면 그걸 쓰고,
//   없으면 종전대로 PATH 이름으로 부른다.
function tarBin() {
  if (process.platform !== "win32") return "tar";
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const abs = join(root, "System32", "tar.exe");
  return existsSync(abs) ? abs : "tar";
}
const LOG_MAX = 64 * 1024;                 // 로그 상한(넘으면 갈아엎음 — 무한증식 방지)

// 번들에 반드시 있어야 하는 러너(설치기 HOOK_SCRIPTS 와 동일 — 하나라도 없으면 그 번들은 설치하지 않는다).
//  self-update.mjs(자기 자신)는 여기 안 넣는다: 이 스크립트가 없는 구 게이트웨이 번들을 '손상'으로 오판하면
//  롤백(구버전 게이트웨이로 되돌림) 시 영영 못 도는 상태가 된다.
const REQUIRED_HOOKS = ["session-preload.mjs", "work-flag.mjs", "stop-writeback-gate.mjs", "run-custom.mjs", "sync-harness-assets.mjs"];

const argOf = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : null; };
const readL = (rel) => { try { return readFileSync(join(LIVELY, rel), "utf8").trim() || null; } catch { return null; } };

// 0600 — 형제 상태파일(STAMP/STATE/NOTICE)과 동일. 설치기 stdout 을 그대로 싣기 때문에(토큰은 안 찍히지만)
//  world-readable 로 두지 않는다("토큰 값은 절대 출력/로깅하지 않는다" 불변식의 방어선).
function log(msg) {
  try {
    mkdirSync(LIVELY, { recursive: true });
    if (existsSync(LOGF) && statSync(LOGF).size > LOG_MAX) rmSync(LOGF, { force: true });
    appendFileSync(LOGF, `[${new Date().toISOString()}] ${msg}\n`, { mode: 0o600 });
  } catch { /* 로그 실패로 업데이트를 막지 않는다 */ }
}

// 어드민 토글 — hooks-config.json hooks.self_update === false 면 비활성(fail-open: 못 읽으면 활성).
function hookDisabled() {
  try {
    const c = JSON.parse(readFileSync(join(LIVELY, "hooks-config.json"), "utf8"));
    return !!(c && c.hooks && c.hooks.self_update === false);
  } catch { return false; }
}

// ── 락 — 원자(O_EXCL). 여러 세션이 동시에 떠도 업데이터는 하나만 돈다. ──
//  (멱등 가드로는 부족하다 — 두 프로세스가 같은 settings.json 을 read-modify-write 하면 한쪽 편집이 사라진다.)
function acquireLock() {
  try {
    mkdirSync(LIVELY, { recursive: true });
    try {
      if (Date.now() - statSync(LOCK).mtimeMs > LOCK_STALE_MS) rmSync(LOCK, { force: true }); // 스테일 회수
    } catch { /* 락 없음 = 정상 */ }
    const fd = openSync(LOCK, "wx"); // 이미 있으면 EEXIST → 다른 세션이 진행 중
    try { writeFileSync(fd, String(process.pid)); } finally { closeSync(fd); }
    return true;
  } catch { return false; }
}
const releaseLock = () => { try { rmSync(LOCK, { force: true }); } catch { /* */ } };

// ── 실패 백오프 상태 ──
const loadState = () => { try { const s = JSON.parse(readFileSync(STATE, "utf8")); return (s && typeof s === "object") ? s : {}; } catch { return {}; } };
const saveState = (s) => { try { writeFileSync(STATE, JSON.stringify(s, null, 2), { mode: 0o600 }); } catch { /* */ } };

// PATH 에 그 바이너리가 있나 — 외부 프로세스 없이 fs 로만 훑는다(셸 spawn 불요 → hostEffects 샌드박스 정책과 무관).
//  detached 자식은 PATH 가 빈약할 수 있어 이 신호는 **보조**다: 못 찾으면 종전대로 배선 신호만 쓴다(fail-safe).
function binOnPath(bin) {
  const win = process.platform === "win32";
  const sep = win ? ";" : ":";
  const exts = win ? String(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const raw of String(process.env.PATH || "").split(sep)) {
    const dir = win ? raw.replace(/^"|"$/g, "") : raw;   // 윈도우 PATH 항목엔 따옴표가 붙을 수 있다
    if (!dir) continue;
    for (const ext of exts) {
      const p = join(dir, bin + ext);
      try {
        if (!statSync(p).isFile()) continue;
        // POSIX 는 **실행비트까지** 봐야 `command -v`(CLI 의 has())와 판정이 같다 — 동명의 비실행 파일이
        //  PATH 에 있으면 여기만 참이 돼 두 경로가 갈린다. 윈도우는 실행비트 개념이 없고 PATHEXT 가 그 역할을 한다.
        if (!win) accessSync(p, FSC.X_OK);
        return true;
      } catch { /* 다음 후보 */ }
    }
  }
  return false;
}

// 설치된 하네스 — **배선 신호 ∪ PATH 감지**. 배선(디스크)이 정본이고 PATH 는 보탬이다.
//  ⚠ 왜 PATH 도 보나(2026-08-27 실측): 배선 신호만 보면 **한 번도 배선된 적 없는 하네스는 영영 배선되지
//   않는다** — 센티넬이 없으니 목록에 안 들고, 다른 하네스가 배선돼 있으면 아래 폴백(!out.length)도 안 탄다.
//   그 자기증식 데드락이 실제로 관측됐다: 한 박스의 격리 멤버 23홈에서 claude 는 23/23 배선인데 codex 는 3홈뿐,
//   그 3홈은 전부 사람이 `lively update` 를 직접 친 홈이었다(나머지는 웹세션 Codex 에 MCP 가 안 붙은 채로 방치).
//   CLI 의 detectHarnesses() 는 처음부터 PATH 도 봤으므로(kit/cli/lively.mjs) 사람이 치면 붙었던 것 —
//   즉 **두 판정이 갈리는 것이 결함**이었다. 여기서 CLI 와 같은 판정으로 통일한다.
//  PATH 감지의 하네스 목록은 번들 레지스트리에서 가져온다(CLI 의 augmentHarnessesFromBundle 과 같은 소스) —
//   새 하네스가 늘어도 그 부분은 손댈 필요가 없다. 레지스트리가 없는 구 번들이면 import 가 실패하고
//   종전 동작만 남는다(세션 힌트는 그때를 위해 하드코딩 폴백을 갖는다).
//  ⚠ PATH 보탬은 **kit 이 설치된 홈에서만** 한다(~/.lively/hooks 존재). 배선이 하나도 없는 홈까지 PATH 만
//   보고 설치하면 "엉뚱한 머신에 설치하지 않는다"(self-update.test ⑧)가 깨진다 — 그 홈은 lively 를 쓰기로
//   한 적이 없다. 데드락 실측 사례(claude 배선 + codex 미배선)는 이미 kit 이 깔린 홈이라 그대로 해소된다.
//   ⚠ 이 게이트는 PATH 보탬에만 건다. 세션 힌트는 배선·kit 유무와 무관하게 종전대로 살아 있어야 한다
//   (종전 `!out.length` 폴백이 바로 그 «맨 홈 + 힌트» 경로를 덮고 있었다).
//  경계: `lively uninstall --harness X` 는 opt-out 흔적을 남기지 않으므로, 뗀 하네스가 PATH 에 남아 있으면
//   다시 배선된다 — 그건 CLI update 가 이미 하던 동작이라 새로 생기는 위험이 아니다(영구 off 는 --harness all
//   또는 LIVELY_NO_AUTO_UPDATE=1).
//  반환: wired = 디스크의 배선 신호만(정본) · all = 배선 대상 목록(wired ∪ PATH ∪ IDE 존재 ∪ 세션 힌트).
//   둘을 가르는 이유 — 버전이 같을 때 «한 번도 배선된 적 없는 하네스» 를 고르려면 배선 신호만의 집합이 따로 필요하다(#4927).
async function harnessState() {
  const out = [];
  try { if (readFileSync(join(CLAUDE_DIR, "settings.json"), "utf8").includes(".lively/hooks/")) out.push("claude"); } catch { /* 미배선 */ }
  try { if (readFileSync(join(CODEX_DIR, "config.toml"), "utf8").includes("lively-managed")) out.push("codex"); } catch { /* 미배선 */ }
  // opencode: 어댑터 파일 = 우리만 놓는 배선 신호(설치기와 같은 XDG 계산 — LIVELY_HOME 격리 우선).
  //  antigravity: 플러그인 hooks.json(#1689 plugin-dir). ⚠ 이 두 감지가 없으면 그 하네스만 쓰는 머신은
  //  자동 업데이트가 --harness 빈 목록으로 돌아 배선이 영영 안 갱신된다(#1519 가 남긴 갭 — #1689 에서 채움).
  const XDGBASE = process.env.LIVELY_HOME ? join(HOME, ".config") : (process.env.XDG_CONFIG_HOME || join(HOME, ".config"));
  try { if (existsSync(join(XDGBASE, "opencode", "plugin", "lively.js"))) out.push("opencode"); } catch { /* 미배선 */ }
  try { if (existsSync(join(HOME, ".gemini", "config", "plugins", "lively"))) out.push("antigravity"); } catch { /* 미배선 */ }
  //  grok: 훅 파일(lively-grok.json)이 **통째로 우리 것**이라 그 존재가 곧 배선 신호다(#1701). 경로 계산은
  //   CLI detectHarnesses·adapters/grok/uninstall 과 동일해야 한다 — GROK_HOME > ~/.grok, LIVELY_HOME
  //   격리 시 GROK_HOME 무시. 이게 없으면 grok 만 쓰는 머신은 PATH 에 grok 이 안 잡히는 순간 목록에서 빠진다.
  const GROKDIR = process.env.LIVELY_HOME ? join(HOME, ".grok") : (process.env.GROK_HOME || join(HOME, ".grok"));
  try { if (existsSync(join(GROKDIR, "hooks", "lively-grok.json"))) out.push("grok"); } catch { /* 미배선 */ }
  //  cursor(#4927): ~/.cursor/hooks.json 은 **사용자와 공유**라 파일 존재가 아니라 우리 어댑터 엔트리가 신호다(CLI cursorWired 와 같은 규칙).
  try { if (/[/\\]\.lively[/\\]hooks[/\\]cursor-adapter\.mjs\b/.test(readFileSync(join(HOME, ".cursor", "hooks.json"), "utf8"))) out.push("cursor"); } catch { /* 미배선 */ }
  const wired = [...out];

  let reg = null;
  try { reg = await import("./harness-registry.mjs"); } catch { /* 구 번들 — 레지스트리 없음 */ }
  // PATH 감지 합집합 — 배선은 없지만 바이너리가 있는 하네스를 보탠다(위 머리말의 데드락 해소).
  //  ⚠ kit 이 설치된 홈에서만 — 머리말의 "엉뚱한 머신" 계약(self-update.test ⑧·⑧b).
  if (reg && existsSync(join(LIVELY, "hooks"))) {
    for (const id of reg.HARNESS_IDS || []) {
      const bin = reg.HARNESS?.[id]?.bin;
      if (typeof bin === "string" && bin && !out.includes(id) && binOnPath(bin)) out.push(id);
    }
  }
  // cursor IDE(#4927) — IDE 만 쓰는 사람은 PATH 에 cursor-agent 가 없어 위 PATH 감지가 못 잡는다. ~/.cursor(IDE·CLI 가 첫 실행에
  //  만든다)나 ~/.cursor-server(#5041 — 윈도우 Cursor 가 WSL 로 이 홈에 붙을 때 까는 원격 서버 · SSH 원격도 같은 자리)가 있으면 쓰는 하네스로 본다
  //  — CLI detectHarnesses(cursorPresent)와 **같은 판정**(두 판정이 갈리면 그게 결함 — 머리말 데드락 실측).
  //  ⚠ PATH 보탬과 같은 게이트: kit 이 설치된 홈에서만(«엉뚱한 머신» 계약 — self-update.test ⑧).
  if (existsSync(join(LIVELY, "hooks")) && !out.includes("cursor")
    && (existsSync(join(HOME, ".cursor")) || existsSync(join(HOME, ".cursor-server")))) out.push("cursor");
  // 세션 하네스 힌트 — '지금 그 하네스 안에서 불려왔다'는 **가장 강한 신호**라 합집합으로 넣는다(폴백 아님).
  //  ⚠ 종전엔 `!out.length` 가드 안이었다: 배선 신호가 하나도 없을 때만 발동. 위 PATH 감지가 out 을 먼저
  //   채우게 된 뒤로는 그 가드가 곧 **선점**이 된다 — detached PATH 에 자기 바이너리는 없고 남의 하네스만
  //   있으면 정작 자기 세션 하네스가 목록에서 빠진다(claude 면 reconcileClaudeMcp 까지 조용히 스킵).
  //  화이트리스트도 레지스트리를 따른다 — 하드코딩 목록은 grok 이 늘었을 때 갱신되지 않아 `LIVELY_HARNESS=grok`
  //   세션이 조용히 무시됐다(PATH 분기는 grok 을 넣을 수 있는데 힌트 분기는 못 넣는 비대칭). 구 번들 폴백만 하드코딩.
  const hint = (argOf("--harness") || process.env.LIVELY_HARNESS || "").toLowerCase();
  const known = reg?.HARNESS_IDS || ["claude", "codex", "opencode", "antigravity", "grok", "cursor"];
  if (known.includes(hint) && !out.includes(hint)) out.push(hint);
  return { wired, all: out };
}

// 버전이 같아도 배선할 «새 하네스» — 감지됐는데 이 머신에서 **한 번도 배선된 적 없는** 것(#4927 실측: 키트가 최신인 PC 에
//  Cursor 를 나중에 깔았더니, 버전이 같으면 설치기를 안 돌리는 탓에 다음 키트 판까지 배선이 안 생겼다).
//  한 번이라도 배선된 적 있는 하네스(state.wired_ever)는 뺀다 — 사람이 `lively uninstall --harness X` 로 뗀 것을 버전이 같은데
//  되붙이지 않는다(그건 종전대로 다음 키트 판의 몫 — 위 «경계»). 기록이 없는 머신은 지금의 배선을 기록으로 삼는다.
function freshHarnesses(state, wired, all) {
  const ever = new Set([...(Array.isArray(state?.wired_ever) ? state.wired_ever : []), ...wired]);
  return { ever: [...ever].sort(), fresh: all.filter((h) => !ever.has(h)) };
}

// 게이트웨이가 서빙하는 최신 버전(직접 실행용 — session-preload 는 --to 로 넘겨줘 왕복을 아낀다).
async function fetchRemoteVersion(gw, token) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetch(`${gw}/api/ui/org/runtime-config`, { signal: ctl.signal, headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const j = await res.json();
    return (j && typeof j.kit_version === "string" && j.kit_version) ? j.kit_version : null;
  } catch { return null; }
  finally { clearTimeout(t); }
}

async function download(gw, token, dest) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), FETCH_MS);
  try {
    const res = await fetch(`${gw}/install`, { signal: ctl.signal, headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`다운로드 실패 HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1024) throw new Error(`번들이 비정상적으로 작음(${buf.length}B)`);
    writeFileSync(dest, buf, { mode: 0o600 });
    return buf.length;
  } finally { clearTimeout(t); }
}

// 설치 전 검증 — **여기가 마지막 방어선**이다. 깨진/부분 번들로 ~/.lively/hooks 를 덮으면 그 멤버의 모든
//  세션에서 훅이 죽는다(맥락 미주입·게이트 무작동). 필수 파일 + 구문검사를 통과한 번들만 설치한다.
function verifyBundle(root) {
  const installer = join(root, "setup", "user-install.mjs");
  if (!existsSync(installer)) throw new Error("번들 손상 — setup/user-install.mjs 없음");
  // ⚠ 이름을 hostEffects 로 두지 마라 — 이 파일 최상단의 host-effects **포트 객체**(execFileSync·fetch 를
  //  내주는 그것)를 가린다. 이 함수 안에서 포트를 쓰는 코드를 나중에 한 줄만 더해도 경로 문자열에서
  //  메서드를 부르게 돼 조용히 깨진다.
  const hostEffectsPath = join(root, "setup", "host-effects.mjs");
  if (!existsSync(hostEffectsPath)) throw new Error("번들 손상 — setup/host-effects.mjs 없음");
  const hooksDir = join(root, ".claude", "hooks");
  for (const f of REQUIRED_HOOKS) {
    const p = join(hooksDir, f);
    if (!existsSync(p)) throw new Error(`번들 손상 — .claude/hooks/${f} 없음`);
    if (statSync(p).size < 64) throw new Error(`번들 손상 — .claude/hooks/${f} 가 비어 있음`);
  }
  // 구문검사: 설치기 + **설치기가 실제로 복사하는 러너만**(REQUIRED_HOOKS + self-update). 디렉터리를 글롭하지
  //  않는다 — macOS 게이트웨이 번들엔 `._<name>` AppleDouble 쓰레기가 섞일 수 있는데(#858 회귀, tar/xattr),
  //  설치기는 명시된 이름만 복사하므로 그 쓰레기는 애초에 배포되지 않는다. 그걸 검사해 전체를 막는 건 과잉 차단이었다.
  //  (번들 자체를 깨끗하게 만드는 건 서버측 COPYFILE_DISABLE — 여기선 '설치될 파일'만 본다는 원칙으로 견고화.)
  //  harness-registry.mjs 는 REQUIRED_HOOKS 에 **넣지 않는다**(self-update.mjs 와 같은 이유 — 그게 없는 구
//   번들을 '손상'으로 오판하면 롤백이 막힌다). 대신 **있으면 구문검사한다**: 훅들이 import 하는 모듈이라
//   여기서 깨진 채 통과하면 설치 후 sync-harness-assets 가 통째로 죽는다(구문오류는 import 시점에 터진다).
  const runners = [...REQUIRED_HOOKS, "self-update.mjs", "harness-registry.mjs"].filter((f) => existsSync(join(hooksDir, f)));
  // ⚠ 대상 하나당 node 프로세스 하나라 여기가 이 경로에서 제일 비싸다. 그래도 **직렬로 둔다** —
  //  동시화를 재봤으나 CPU 가 포화인 곳에선 순손실이었다: CPU 쿼터 1~2개짜리 CI 파드에서 벽시계 이득 0,
  //  1코어 고정(taskset -c 0) 재현에서는 CPU 시간이 4.67s → 4.83s 로 **늘었다**(경합분).
  //  코어가 남는 기기에선 빨라질 수 있으나 재보지 않았다 — 이득이 불확실한 동시성을 마지막 방어선에 얹지 않는다.
  for (const p of [installer, hostEffectsPath, ...runners.map((f) => join(hooksDir, f))]) {
    try { execFileSync(process.execPath, ["--check", p], { stdio: "ignore", timeout: 20_000 }); }
    catch { throw new Error(`번들 손상 — 구문 오류: ${p.replace(root, "")}`); }
  }
  return installer;
}

// #862 — claude mcp --scope user 가 쓰는 유저 설정 파일(mcpServers 를 담는 그 파일)을 찾는다.
//  CLAUDE_CONFIG_DIR 가 있으면 그 밑, 없으면 $HOME/.claude.json.
//  ⚠ #1079 — **존재하는 것을 전부** 반환한다(종전엔 첫 번째 하나만). 훅과 클로드 코드가 **서로 다른 파일**을
//   볼 수 있기 때문이다: 프로필 격리(#346)에서 훅 프로세스엔 CLAUDE_CONFIG_DIR 이 상속되는데 그 세션의
//   클코 본체는 홈 설정을 쓰는(또는 그 반대) 조합이 실측으로 관찰됐다 — 하나만 고치면 "로그는 고쳤다는데
//   화면은 그대로"가 된다. 둘 다 우리가 심은 항목이라 양쪽을 같은 값으로 맞추는 것이 안전하고 멱등하다.
function claudeUserConfigPaths() {
  const cands = [];
  if (process.env.CLAUDE_CONFIG_DIR) cands.push(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"));
  cands.push(join(HOME, ".claude.json"));
  const seen = new Set();
  return cands.filter((c) => {
    if (seen.has(c)) return false;
    seen.add(c);
    try { return existsSync(c); } catch { return false; }
  });
}

// #862 — Claude MCP 등록 ADDITIVE reconcile. 누락된 기대 서버만 ~/.claude.json 의 mcpServers 에 직접 추가한다.
//  ⚠ 절대 remove/overwrite 안 함: 있으면 손대지 않고(URL·토큰 변경은 명시적 lively update 몫), 없는 것만 add →
//   중간 실패로도 기존 등록 무손실(self-update 불변식). registerClaudeMcp(CLI)와 같은 서버 집합(lively·lively-local·org).
function reconcileClaudeMcp(gw, token) {
  const paths = claudeUserConfigPaths();
  if (!paths.length) return;            // claude 유저 설정 없음 — 손대지 않음
  // #1079 — 존재하는 설정 파일을 **전부** 같은 값으로 맞춘다(훅과 클코가 다른 파일을 볼 수 있으므로).
  for (const cj of paths) {
    try { reconcileOneClaudeConfig(cj, gw, token); }
    catch (e) { log(`MCP reconcile 예외(${cj}): ${(e && e.message) || e}`); }
  }
}

// ~/.claude.json 은 사람이 쓰는 설정 파일이다 — 바꿔 쓰되 파일의 모습(권한·링크)은 종전 덮어쓰기 때와 같게 둔다.
//  · 원자적 — 같은 폴더의 임시 파일에 쓰고 이름을 바꾼다. Claude Code 는 반쯤 쓰인 .claude.json 을 손상으로 보고
//    mcpServers 를 통째로 비운 적이 있다(session-preload claudeMcpMissing 머리말).
//  · 권한 — 새 파일은 umask(보통 0644)로 생긴다. 원본 mode(못 읽으면 0600)를 그대로 준다(헤더·토큰이 실릴 수 있는 파일이다).
//    쓰기 권한이 없는 파일(읽기 전용으로 잠가 둔 것)은 rename 이 그 잠금을 우회하므로 건드리지 않는다 — 종전 덮어쓰기도 거기서 실패했다.
//  · 심볼릭 링크 — 링크가 아니라 가리키는 파일을 바꾼다(dotfiles 관리 등). 링크 자리에 rename 하면 링크가 일반 파일이 된다.
//  · 임시 파일 이름에 pid·난수 — reconcile 은 잠금 밖(최신 경로·--mcp-only)에서도 돌아, 동시에 뜬 업데이터 둘이 같은 이름이면
//    서로의 임시 파일을 덮거나 지운다. "wx" 로 만들어 이미 있는 파일(·링크)을 따라 쓰지 않는다.
//  rename 이 실패하면(Windows 는 대상이 열려 있으면 EPERM 일 수 있다) 임시 파일을 지우고 직접 덮어쓴다 — 그 한 번은 원자적이지
//   않지만 종전 동작이고, 있는 파일에 쓰므로 권한·링크는 그대로다. ⚠ Windows 의 rename 은 원본 ACL 을 옮기지 않는다(폴더 상속 ACL).
function writeUserConfig(path, body) {
  let target = path;
  try { target = realpathSync(path); } catch { /* 못 풀면 그 경로 그대로 */ }
  accessSync(target, FSC.W_OK);   // 읽기 전용이면 여기서 던진다 → 호출자가 로그만 남기고 건너뛴다
  let mode = 0o600;
  try { mode = statSync(target).mode & 0o777; } catch { /* 못 읽으면 0600 */ }
  const tmp = `${target}.lvly-${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmp, body, { mode, flag: "wx" });
    try { chmodSync(tmp, mode); } catch { /* umask 를 못 걷어도 mode 보다 넓게 열리지는 않는다 */ }
    renameSync(tmp, target);
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* 무시 */ }
    writeFileSync(target, body);
  }
}

function reconcileOneClaudeConfig(cj, gw, token) {
  let conf;
  try { conf = JSON.parse(readFileSync(cj, "utf8")); } catch { return; } // 파손/못읽음 → 안전 skip(덮어쓰지 않음)
  if (!conf || typeof conf !== "object" || Array.isArray(conf)) return;
  const servers = (conf.mcpServers && typeof conf.mcpServers === "object" && !Array.isArray(conf.mcpServers)) ? conf.mcpServers : {};
  const shim = join(LIVELY, "bin", process.platform === "win32" ? "lively.cmd" : "lively");
  // #1079 — lively 본체는 **로컬 stdio 프록시**(`lively mcp`)로 붙인다. http 직결이면 세션 시작 때 게이트웨이에
  //  못 닿을 경우(사내 게이트웨이 + VPN 미접속) 하네스가 failed 로 마킹하고 그 세션 내내 복구하지 않기 때문이다.
  //  프록시로 갈 수 있는 조건 — 둘 다 만족해야 한다(하나라도 아니면 종전 http 유지 = 무회귀):
  //   (a) 프록시 본체가 실제로 설치돼 있다(구버전 번들엔 없다. 없는데 stdio 로 등록하면 lively 가 통째로 안 뜬다)
  //   (b) 롤백 스위치가 꺼져 있다 — `echo http > ~/.lively/mcp-transport` 로 언제든 종전 방식으로 되돌린다
  const proxyPath = join(LIVELY, "lib", "lively-mcp-gateway.mjs");
  const canProxy = existsSync(proxyPath) && readL("mcp-transport") !== "http";
  const want = {};
  // ⚠ 헤더 세트는 register-clients.sh(scripts/·kit/setup/)·kit/cli/lively.mjs 와 **동일하게 유지**(lively.test.mjs ④ 가 4곳 parity 강제).
  //  값은 정적 리터럴(${LIVELY_*:-}, 비밀 아님) — 접속 시 하네스가 제 env 로 확장. Authorization(토큰)만 멤버 값이라 아래 reconcile 이 안 건드린다.
  //  (stdio 프록시로 가면 이 헤더들은 프록시가 상류 호출에 붙인다 — 같은 이름·같은 값, 출처만 설정→env/토큰파일.)
  //  Windows 는 심 대신 node 직결(stdio-launch.mjs 머리말 — 배치 실행이 막힌 PC 에서 심이 못 뜬다).
  const cliPath = join(LIVELY, "lib", "lively.mjs");
  const stdio = (sub) => stdioLaunch
    ? stdioLaunch.livelyStdioEntry({ win: process.platform === "win32", shim, nodeExe: process.execPath, cliPath, sub })
    : { type: "stdio", command: shim, args: [sub], env: {} };
  want["lively"] = canProxy
    ? stdio("mcp")
    : { type: "http", url: `${gw}/mcp`, headers: {
        Authorization: `Bearer ${token}`,
        "x-lively-session": "${LIVELY_SESSION_ID:-}",  // #852
        "x-lively-mode": "${LIVELY_MODE:-}",           // #1007+ 단일 실행모드 헤더(readonly|incognito) — 미래 모드도 재등록 불요
        "x-lively-workspace": "${LVLY_TENANT_SLUG:-}", // #1750 S3 — 셀프호스트 다중 워크스페이스 소속(없으면 primary)
      } };
  want["lively-local"] = stdio("mcp-local");
  // 조직 추가 MCP 서버(mcp-servers.json) — [] 또는 {servers:[]} 양식 모두 허용. enabled·name 있는 것만, additive.
  try {
    const raw = JSON.parse(readFileSync(join(LIVELY, "mcp-servers.json"), "utf8"));
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.servers) ? raw.servers : []);
    for (const s of list) {
      if (!s || s.enabled === false || !s.name || s.name === "lively") continue;
      if (s.transport === "stdio" && s.command) {
        const parts = String(s.command).trim().split(/\s+/).filter(Boolean);
        if (parts.length) want[s.name] = { type: "stdio", command: parts[0], args: parts.slice(1), env: {} };
      } else if (s.url) {
        const sec = s.auth_env ? (process.env[s.auth_env] || "") : "";
        want[s.name] = { type: "http", url: s.url, headers: sec ? { Authorization: `Bearer ${sec}` } : {} };
      }
    }
  } catch { /* 목록 없음/파손 — 무시 */ }
  let added = 0;
  for (const [name, entry] of Object.entries(want)) {
    const cur = servers[name];
    if (!cur) { servers[name] = entry; added++; log(`MCP additive 등록: ${name}`); continue; } // 없는 서버 = 통째로 add(종전)
    // additive 무손실의 예외 ① — 우리가 심은 stdio 항목의 **실행 형태**만 지금 기준으로 고친다(stdio-launch.mjs correctStdioEntry):
    //  · 심 직결형(lively.cmd) → node 직결(배치 실행이 막힌 PC 대응)
    //  · node 직결인데 그 node.exe 가 사라진 항목 → 지금 node(설치 때 구운 버전 박힌 경로가 지워지면 MCP 가 영영 죽는다)
    //  바꾸는 건 command·args 뿐 — env·timeout 처럼 사람이 붙인 다른 필드는 멤버 값이라 그대로 둔다. 사람이 바꾼 항목(command·args 가 다름)은 손대지 않는다.
    //  옛 stdio-launch.mjs(이 함수 없음)와 짝이 되면 교정을 건너뛴다.
    const fix = (name === "lively" || name === "lively-local") && typeof stdioLaunch?.correctStdioEntry === "function"
      ? stdioLaunch.correctStdioEntry(cur, entry, { shim, cliPath, sub: name === "lively" ? "mcp" : "mcp-local", exists: existsSync })
      : null;
    if (fix) {
      servers[name] = fix.entry; added++;
      log(fix.from === "dead-node"
        ? `MCP 실행 형태 교정: ${name} 사라진 node(${cur.command}) → ${fix.entry.command} (다음 세션 적용)`
        : `MCP 실행 형태 교정: ${name} 심 → node 직결(배치 실행이 막힌 PC 대응, 다음 세션 적용)`);
      continue;
    }
    // 예외 ② #1079 — 이미 있는 lively 를 http 직결 → stdio 프록시로 옮긴다.
    //  이건 '멤버 값 덮어쓰기'가 아니라 **우리가 심은 항목의 전송방식 교정**이다(같은 게이트웨이·같은 신원·같은 툴 이름).
    //  토큰은 설정에서 사라지고 ~/.lively/token 으로만 남는다(시크릿 노출면 축소). 되돌리려면 롤백 스위치(위 canProxy).
    if (name === "lively" && canProxy && cur.type !== "stdio") {
      servers[name] = entry; added++;
      log("MCP transport 마이그레이션: lively http 직결 → stdio 프록시(#1079, 다음 세션 적용)");
      continue;
    }
    // 이미 등록됨 — URL·토큰·기존 헤더는 **불변**(멤버 값 보존). 다만 **빠진 헤더 키만** 더한다(모드 헤더 등 새 배선을 재등록 없이 전파, 1세션 지연).
    //  remove/overwrite 를 안 하므로 무손실 불변식 유지. Authorization(토큰)은 절대 안 건드린다(멤버 값 — 값 변경은 명시적 lively update 몫).
    if (entry.headers && cur.headers && typeof cur.headers === "object" && !Array.isArray(cur.headers)) {
      for (const [hk, hv] of Object.entries(entry.headers)) {
        if (hk.toLowerCase() === "authorization") continue;
        if (!(hk in cur.headers)) { cur.headers[hk] = hv; added++; log(`MCP 헤더 additive: ${name}.${hk}`); }
      }
    }
  }
  if (!added) return; // 누락 0 → 파일 미변경(정상 세션 비용 0)
  conf.mcpServers = servers;
  try { writeUserConfig(cj, JSON.stringify(conf, null, 2) + "\n"); }
  catch (e) { log(`MCP reconcile 쓰기 실패(무시) ${cj}: ${(e && e.message) || e}`); return; }
  // #1079 — **쓴 뒤 되읽어 확인한다.** "로그는 고쳤다는데 화면은 그대로"였던 실측 사고 때, 로그만으로는
  //  무엇이 잘못됐는지(다른 파일을 고쳤나·되돌려졌나) 구분할 수 없었다. 여기서 확인하면 다음 진단이 한 줄로 끝난다.
  //  실패해도 예외를 던지지 않는다(fail-open) — 다음 세션이 어차피 다시 시도한다.
  let verified = false;
  try {
    const back = JSON.parse(readFileSync(cj, "utf8"));
    verified = Object.entries(want).every(([n, e]) => {
      const got = back && back.mcpServers && back.mcpServers[n];
      return got && (e.type !== "stdio" || (got.type === "stdio" && JSON.stringify(got.args) === JSON.stringify(e.args)));
    });
  } catch { /* 되읽기 실패 = 미검증 */ }
  log(verified
    ? `✓ claude MCP reconcile — ${added}건 · 검증됨 ${cj} (다음 세션 적용)`
    : `⚠ claude MCP reconcile — ${added}건 썼으나 **되읽기 검증 실패** ${cj} (다른 주체가 되돌렸거나 클코가 다른 파일을 봄 — 다음 세션 재시도)`);
}

async function main() {
  if (hookDisabled()) return;

  // 자격·주소는 **언제나 파일이 이긴다** — 다른 훅과 달리 라이블리가 띄운 pane 에서도 그렇다(#959).
  //  이 스크립트가 다루는 것은 세션이 아니라 **이 머신의 키트 설치**(~/.lively·공유 .claude.json)이고, 그 설치의 주인은
  //  `lively` CLI 와 같은 출처(파일 = 이 머신의 로컬 로그인)다. pane 의 env 를 따르면 공유 홈 박스에선 세션이 끝나면 회수될
  //  훅 토큰(#1719)이 공유 설정에 구워질 수 있고, 위탁 판(#4012 T5)에선 **다른 게이트웨이의 키트**로 이 머신을 다시 깐다.
  //  파일이 없을 때만(플러그인·프로비저닝·CI) env 로 폴백한다. 세션 쪽 규칙은 hooks/session-preload.mjs 의 우선순위 주석.
  const token = readL("token") || (process.env.LIVELY_TOKEN || "").trim();
  const gwRaw = readL("gateway-url") || (process.env.LIVELY_GATEWAY_URL || "").trim();
  if (!token || !gwRaw) return;                       // 미설치/무토큰 — 업데이트할 게 없다
  const gw = gwRaw.replace(/\/+$/, "").replace(/\/mcp$/, "");

  const target = argOf("--to") || await fetchRemoteVersion(gw, token);
  if (!target) return;                               // 게이트웨이가 버전을 안 줌(구버전/장애) → 무동작(fail-safe)
  const local = readL("kit-version");
  const forced = process.argv.includes("--force");
  const { wired, all: harnesses } = await harnessState();

  // 최신이어도 **MCP 등록 정합은 맞춘다**(#1079 실측 결함).
  //  새 배선이 담긴 버전을 설치하는 실행은 언제나 **구버전 코드**가 수행한다 → 그 배선(#862 additive 등록,
  //  #1079 transport 마이그레이션)은 그 실행에서 못 하고 '다음 실행' 몫이 된다. 그런데 다음 실행은 여기서
  //  local===target 이라 곧장 빠져나가므로, **버전이 그대로인 한 영영 반영되지 않는다.**
  //  실측(2026-07-22): 프록시 본체는 lib/ 에 깔렸는데 .claude.json 은 http 그대로였다.
  //  비용은 사실상 0 — 파일을 읽어 비교하고 바꿀 게 없으면 쓰지 않는다(reconcile 의 `if (!added) return`).
  if (!forced && local === target) {
    if (harnesses.includes("claude")) {
      try { reconcileClaudeMcp(gw, token); } catch (e) { log(`MCP reconcile 예외(무시): ${(e && e.message) || e}`); }
    }
    // 새 하네스(freshHarnesses 머리말) — 없으면 여기서 끝(내려받기 0). 기록은 바뀔 때만 쓴다(매 세션 쓰기 없음).
    const st0 = loadState();
    const { ever, fresh } = freshHarnesses(st0, wired, harnesses);
    if (JSON.stringify(ever) !== JSON.stringify(st0.wired_ever || [])) saveState({ ...st0, wired_ever: ever });
    if (!fresh.length) return;
    //  같은 «새 하네스» 묶음을 최근에 시도했으면 쉰다 — 배선이 안 되는 PC(손상된 설정 파일 등)에서 매 세션 내려받지 않게.
    const key = [...fresh].sort().join(",");
    if (st0.fresh_tried === key && typeof st0.fresh_at === "number" && Date.now() - st0.fresh_at < BACKOFF_MS) return;
    saveState({ ...loadState(), fresh_tried: key, fresh_at: Date.now() });
    log(`새 하네스 — 키트 버전(${local})은 같지만 한 번 배선한다: ${fresh.join(",")}`);
  }

  if (!harnesses.length) { log("설치된 하네스 배선을 못 찾음 — 건너뜀"); return; }

  // 백오프 — 같은 버전으로 최근에 실패했으면 쉬어간다(매 세션 다운로드 재시도로 게이트웨이를 두들기지 않게).
  const st = loadState();
  if (!forced && st.failed_version === target && typeof st.failed_at === "number" && Date.now() - st.failed_at < BACKOFF_MS) return;

  if (!acquireLock()) return;                        // 다른 세션이 이미 업데이트 중
  const tmp = mkdtempSync(join(tmpdir(), "lively-update-"));
  try {
    log(`업데이트 시작: ${local || "(스탬프 없음)"} → ${target} · harness=${harnesses.join(",")}`);
    const bytes = await download(gw, token, join(tmp, "bundle.tgz"));
    execFileSync(tarBin(), ["-xzf", join(tmp, "bundle.tgz"), "-C", tmp], { stdio: "ignore", timeout: 60_000 });
    const installer = verifyBundle(tmp);
    log(`번들 검증 통과 (${(bytes / 1024).toFixed(0)} KiB)`);

    // 번들 동봉 설치기 — 비파괴(백업 후 센티넬/‌dedup 머지)·멱등. 이 안에서 ~/.lively/hooks/*, settings.json,
    //  codex config.toml, auto-approve, work-roots 가 최신 상태로 수렴한다.
    const out = execFileSync(process.execPath, [installer, "--allow-host-effects", "--clone-root", tmp, "--harness", harnesses.join(",")], {
      encoding: "utf8", timeout: INSTALL_MS, stdio: ["ignore", "pipe", "pipe"], env: process.env,
    });
    log(String(out || "").trim().split("\n").map((l) => "  " + l).join("\n"));

    // 스탬프 — 번들이 자기 버전을 들고 오면(신규 게이트웨이) 그걸 쓴다. 설치기가 이미 복사했더라도 멱등.
    let installed = target;
    try { installed = readFileSync(join(tmp, ".lively", "kit-version"), "utf8").trim() || target; } catch { /* 구 번들 → --to */ }
    writeFileSync(STAMP, installed + "\n", { mode: 0o600 });
    //  기록(wired_ever)은 남긴다 — 다음 «같은 버전» 판정의 기준이다. 실패 흔적(failed_*)만 지운다.
    const prev = loadState();
    const { ever } = freshHarnesses(prev, (await harnessState()).wired, []);
    saveState({ ok_version: installed, ok_at: Date.now(), wired_ever: ever,
      ...(prev.fresh_tried ? { fresh_tried: prev.fresh_tried, fresh_at: prev.fresh_at } : {}) });
    // #862 — 새 MCP 서버(lively-local 등)를 기존 멤버에게도 additive 등록(claude 전용; codex 는 설치기가 config.toml 로 처리).
    if (harnesses.includes("claude")) { try { reconcileClaudeMcp(gw, token); } catch (e) { log(`MCP reconcile 예외(무시): ${(e && e.message) || e}`); } }
    // 다음 세션에 한 번 알린다(그때는 이미 새 키트가 돌고 있다). session-preload 가 읽고 지운다.
    writeFileSync(NOTICE, `> 라이블리 키트가 자동으로 업데이트됐습니다(${installed}). 이번 세션부터 최신 훅·설정이 적용됩니다.`, { mode: 0o600 });
    log(`✓ 업데이트 완료 — ${installed} (다음 세션부터 적용)`);
  } catch (e) {
    // fail-open: 기존 설치는 그대로다(설치기가 비파괴·백업 기반). 다음 기회에 재시도한다.
    const msg = (e && e.message) ? e.message : String(e);
    saveState({ ...loadState(), failed_version: target, failed_at: Date.now(), failed_reason: msg.slice(0, 300) });
    log(`✗ 업데이트 실패(기존 키트 유지) — ${msg}`);
  } finally {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }
    releaseLock();
  }
}

// ── `--mcp-only` — 되살리는 자리를 세션 **앞으로** (#3591) ─────────────────────
//  종전엔 MCP 등록 자가치유의 자리가 SessionStart 훅(session-preload → 이 스크립트를 detached)뿐이라
//  **구조적으로 한 세션 늦었다**. 훅은 정의상 하네스가 설정을 스냅샷한 **뒤**에 도니, 그 시점에
//  ~/.claude.json 의 mcpServers 가 비어 있으면 그 세션은 끝까지 lively 툴 0개다(로그 문구도 "다음 세션 적용").
//  실측 2026-09-07(매니지드 lively-46e3): 컨테이너 기동과 **같은 초**에 뜬 세션이 96초 뒤에야 등록을 받아,
//  사람 눈엔 «키트가 깨졌다» 로 보였다. 그래서 box-spawn 이 하네스를 exec 하기 **직전에** 이 모드로 부른다
//  (deploy/linux/box-spawn — 스냅샷 직전이자 세션보다 앞).
//
//  ⚠ 이 모드는 네트워크·다운로드·설치를 **절대** 타지 않는다. main() 은 fetchRemoteVersion(5s)부터 설치
//   (분 단위)까지 갈 수 있고, 그게 세션 시작 경로에 얹히면 사람이 그만큼 기다린다. 여기서 하는 일은
//   «있는 설정 파일을 읽고 빠진 것만 더한다» 뿐이다 — 정상 세션은 무쓰기(reconcile 의 `if (!added) return`).
//  ⚠ 끄기 스위치를 새로 늘리지 않는다 — LIVELY_OFF·LIVELY_HOOKS_OFF·LIVELY_NO_AUTO_UPDATE 는 이 파일 머리에서
//   이미 exit 하고, 어드민 토글(hooks.self_update)은 아래 hookDisabled 로 main() 과 같은 판정을 쓴다.
function mcpOnly() {
  if (hookDisabled()) return;
  const token = readL("token") || (process.env.LIVELY_TOKEN || "").trim();       // main() 과 같은 판정 — 설치의 주인은 파일
  const gwRaw = readL("gateway-url") || (process.env.LIVELY_GATEWAY_URL || "").trim();
  if (!token || !gwRaw) return;                      // 미설치/무토큰 — 되살릴 등록 자체가 없다
  reconcileClaudeMcp(gwRaw.replace(/\/+$/, "").replace(/\/mcp$/, ""), token);
}

if (process.argv.includes("--mcp-only")) { try { mcpOnly(); } catch { /* fail-soft — 세션을 막지 않는다 */ } }
else { try { await main(); } catch { /* fail-open */ } }
process.exit(0);
