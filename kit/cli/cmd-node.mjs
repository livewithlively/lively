// ═══════════════════════════════════════════════════════════════════════════
// `lively node` 서브커맨드 (#869) — lively.mjs 에서 **원문 그대로** 분리한 조각(#1313 R52).
//  repo-worktree-core.mjs·project-init-core.mjs 와 같은 레일: 경로 상수는 이 파일이 스스로 파생하고,
//  출력·게이트웨이 같은 공용 원시함수만 lively.mjs 가 ctx 로 주입한다.
//
//  ⚠ **왜 lively.mjs 가 static import 를 못 하나** — 부트스트랩(`curl … | sh`)은 게이트웨이의 무인증
//   `/cli/lively.mjs` **한 파일만** 내려받아 `lively setup` 을 실행한다(kit/cli/bootstrap.sh). 형제 모듈은
//   그 뒤 `lively install` 이 번들에서 ~/.lively/lib 로 앉힌다. 그래서 설치 이전에 닿는 명령(setup·login·
//   install·status·doctor)은 lively.mjs 안에 남아야 하고, 설치 이후 표면(node·delegate·session·repo·init·mcp)만
//   여기처럼 dynamic import 로 뗄 수 있다.
//
//  주입 컨텍스트  ctx = { say, dim, green, yellow, die, has, api, gateway, token, writeLively }
//   (lively.mjs 의 cliCtx() 가 만든다 — 본문은 원문 그대로 이 이름들을 쓴다.)
// ═══════════════════════════════════════════════════════════════════════════
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync, chmodSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, dirname, win32 as pwin, posix as pposix } from "node:path";
import { createHash } from "node:crypto";
import { createHostEffects, entrypointHostEffects, mergeWindowsRegistryPath } from "./host-effects.mjs";

// lively.mjs 와 같은 계약(LIVELY_HOME 은 HOME 리다이렉트 — 샌드박스/테스트).
const HOME = process.env.LIVELY_HOME || homedir();
const LIVELY = join(HOME, ".lively");

// ctx 주입 슬롯 — 아래 함수 본문은 lively.mjs 원문 그대로다(이름·들여쓰기 무변경).
let say, dim, green, yellow, die, has, api, gateway, token, writeLively, normGw;
let hostEffects = createHostEffects();
const execFileSync = (...args) => hostEffects.execFileSync(...args);
const spawnSync = (...args) => hostEffects.spawnSync(...args);
const spawn = (...args) => hostEffects.spawn(...args);
const fetch = (...args) => hostEffects.fetch(...args);

export function nodeCommands(ctx) {
  ({ say, dim, green, yellow, die, has, api, gateway, token, writeLively, normGw } = ctx);
  hostEffects = ctx.hostEffects || entrypointHostEffects();
  //  nodeUnbind·nodeRebindForGateway(#2215)는 로그아웃·로그인이 부른다 — 노드를 '로그인한 테넌트'에 맞춰
  //  따라가게 하는 두 자리다(종전엔 어느 쪽도 노드를 건드리지 않았다).
  return { cmdNode, nodeUnbind, nodeRebindForGateway };
}

// ── 노드(#869) — 이 PC 를 라이블리 노드로 연결(로컬 터미널 원격 관리 + 위탁 워커). ──
//  `lively node`         : foreground(데몬 없이 이 세션 동안만, Ctrl-C 종료)
//  `lively node --daemon`: 상시화(macOS LaunchAgent · Linux systemd --user · WSL2 nohup) — 부팅·로그인마다 자동 기동
//  `lively node stop`    : 데몬 해제(등록·번들은 남김)
//  번들 = agent.mjs(단일) + node-pty(네이티브). ~/.lively/node-agent/ 에 풀어 그 Node 로 실행.
const NODE_AGENT_DIR = join(LIVELY, "node-agent");
const NODE_ENV_FILE = join(LIVELY, "node-agent.env");
const NODE_LOG = join(LIVELY, "logs", "node-agent.log");

/**
 * 로그를 따라 읽는 한 줄 — **그 OS 에서 한글이 안 깨지는** 명령이어야 한다.
 *
 * ★ Windows 에서 `type <파일>` 을 안내하면 안 된다(#1541 실측): 로그는 UTF-8 인데 한국어 Windows 콘솔은
 *  `chcp 949` 로 시작해 `type` 이 그 바이트를 cp949 로 해석한다 → 한글이 전부 깨진다(`?쒓?媛€?섎떎`).
 *  파일도 우리 출력도 정상인데 **읽는 명령**만 틀렸던 것이고, 그 틀린 명령을 우리가 안내해 왔다.
 *  `Get-Content -Encoding utf8` 은 파일을 UTF-8 로 **명시 디코드**해 .NET 문자열로 만들고, PowerShell 은
 *  그 문자열을 WriteConsoleW(유니코드)로 찍는다 → **콘솔 코드페이지와 무관하게** 정상이다.
 *  (`-Wait` = `tail -f` 의 따라가기 · `-Tail 50` = 끝부분부터.)
 * @param {string} logFile
 * @param {string} [platform]
 */
export function logTailHint(logFile, platform = process.platform) {
  return platform === "win32"
    ? `Get-Content -Wait -Tail 50 -Encoding utf8 '${logFile}'`
    : `tail -f ${logFile}`;
}
/**
 * Windows 네이티브 명령의 출력 디코드 — 한국어 콘솔은 cp949 를 뱉는다(#1541 실측: 앱 로그에
 *  "(schtasks: ����: �׼����� �źεǾ����ϴ�.)" — cp949 바이트를 utf8 로 읽은 깨진 글자를 사람에게 보여줬다).
 *  utf8 로 먼저 읽고, 깨졌으면(U+FFFD) WHATWG euc-kr(=windows-949, Node full-ICU 내장)로 다시. 그래도 깨지면
 *  **빈 문자열** — 깨진 글자를 보여주는 것보다 침묵이 낫다(문구는 진단 보조일 뿐이다).
 * @param {Buffer|string|null|undefined} raw  spawnSync 를 encoding 없이 부른 stdout/stderr(Buffer)
 */
export function decodeConsoleText(raw) {
  if (raw == null) return "";
  if (typeof raw === "string") return raw.includes("\uFFFD") ? "" : raw;
  const utf8 = raw.toString("utf8");
  if (!utf8.includes("\uFFFD")) return utf8;
  try {
    const t = new TextDecoder("euc-kr").decode(raw);
    if (!t.includes("\uFFFD")) return t;
  } catch { /* ICU 없음 등 */ }
  return "";
}
// 연결별 상태는 별도 홈, 자동 실행 서비스 파일만 OS 사용자 홈 아래에 둔다.
const OS_HOME = process.env.LIVELY_MACHINE_HOME || HOME;
const LINK = process.env.LIVELY_LINK_KEY || "";
if (LINK && !/^[a-f0-9]{24}$/.test(LINK)) throw new Error("워크스페이스 식별자를 확인하세요.");
const suffix = LINK ? "-" + LINK : "";
const LAUNCHD_LABEL = "io.lvly.node-agent" + suffix;
const UNIT = "lively-node-agent" + suffix + ".service";
const agentPattern = () => join(NODE_AGENT_DIR, "agent.mjs").replace(/[.*+?^{}$()|[\]\\]/g, "\\$&") + "([[:space:]]|$)";
const PLIST_PATH = join(OS_HOME, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
const SYSTEMD_UNIT = join(OS_HOME, ".config", "systemd", "user", UNIT);
const WIN = process.platform === "win32";
// Windows 상시화 = 작업 스케줄러(로그온 트리거 + 실패 시 재시작). 서비스가 아니라 **사용자 작업**인 이유:
//  노드가 띄우는 세션은 그 사용자의 하네스·자격·홈을 쓴다 — SYSTEM 권한 서비스로 돌리면 남의 신원이 된다.
const WIN_TASK_NAME = "Lively Node Agent" + suffix;
// 폴백 상시화 — 작업 스케줄러를 **쓸 수 없는 계정**용(비관리자 + 그룹정책. 실측 #1541).
//  시작프로그램 폴더는 자기 프로필의 파일 하나라 권한상승·정책을 안 탄다. 스케줄러가 되면 이건 안 쓴다.
const WIN_STARTUP_VBS = "lively-node-agent" + suffix + ".vbs";
// 우리가 직접 설치할 때의 자리(패키지 매니저가 없는 박스 — Server 등). ~/.lively 안이라 제거도 대칭이다.
const WIN_MUX_DIR = join(LIVELY, "bin", "psmux");

// 노드 세션이 올라탈 **멀티플렉서** — POSIX 는 tmux, Windows 는 psmux(ConPTY 네이티브 tmux 구현).
//  ⚠ 왜 Windows 에서 WSL2 가 아니라 psmux 인가: WSL2 로 가면 그 노드는 '이 PC'가 아니라 'PC 안 리눅스 VM'이
//   된다 — 사용자의 Windows 파일(C:\…)·네이티브 하네스 인증과 분리되고, /mnt/c 파일 I/O 도 느리다. psmux 는
//   같은 Windows 사용자 세션 안에서 돈다. 우리가 실제로 부르는 호출(포맷 확장 #{@user-option}·control mode
//   -CC·capture-pane 플래그 조합·세션 지속성)을 실기기에서 전수 검증했다 — 근거는 프로젝트 #1541.
const MUX = WIN ? "psmux" : "tmux";
const MUX_EXE = WIN ? "psmux.exe" : "tmux";

// 실행파일 후보 — PATH 해석이 실패했을 때의 폴백 목록.
//  ⚠ 순수함수로 뺀다(#1510 §5): Windows 분기는 mac/linux CI 에서 **한 번도 실행되지 않는다**. platform·env 를
//   인자로 받으면 그 플랫폼이 아니어도 목록 자체를 테스트로 못박을 수 있다. 경로 조립도 pwin.join 을 써서
//   POSIX 에서 만들어도 진짜 Windows 구분자가 나오게 한다(join 을 그대로 쓰면 `/` 가 섞여 검증이 무의미해진다).
export function muxCandidates(platform = process.platform, env = process.env) {
  if (platform !== "win32") {
    // 1순위는 **우리가 깐 자리** — Windows 의 ~/.lively/bin/psmux 와 대칭이다(설치·제거가 같은 자리에서 닫힌다).
    //  패키지 매니저가 없는 박스(brew 없는 맥 등)에서 installTmuxFromRelease 가 여기에 놓는다.
    const home = env.LIVELY_HOME || env.HOME || "";
    return [
      home && pposix.join(home, ".lively", "bin", "tmux"),
      "/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/opt/local/bin/tmux", "/usr/bin/tmux",
    ].filter(Boolean);
  }
  const h = env.LIVELY_HOME || env.USERPROFILE || env.HOME || "";
  const local = env.LOCALAPPDATA || (h ? pwin.join(h, "AppData", "Local") : "");
  const pf = env.ProgramFiles || "C:\\Program Files";
  return [
    h && pwin.join(h, ".lively", "bin", "psmux", "psmux.exe"),          // 우리가 깐 것 우선(제거도 대칭)
    local && pwin.join(local, "Microsoft", "WinGet", "Links", "psmux.exe"),
    local && pwin.join(local, "Programs", "psmux", "psmux.exe"),
    h && pwin.join(h, "scoop", "shims", "psmux.exe"),
    "C:\\ProgramData\\chocolatey\\bin\\psmux.exe",
    pwin.join(pf, "psmux", "psmux.exe"),
    pwin.join(pf, "WinGet", "Links", "psmux.exe"),                      // winget PC 전체 범위(--scope machine)
  ].filter(Boolean);
}

// winget 이 **Links 없이** 패키지 폴더에만 깐 psmux (#6095).
//  실측(2026-12-11 · 새 Windows PC · psmux 3.4.0): `%LOCALAPPDATA%\Microsoft\WinGet\Packages\marlocarlo.psmux_<소스>\psmux.exe`
//   에만 있었고 `WinGet\Links\psmux.exe` 는 없었다. 설치 직후 그 프로세스의 PATH 는 옛것이라 where 로도 못 찾는다 →
//   «psmux 설치 실패» 로 노드 등록 전에 멈췄다(앱은 매번 같은 확인 창만 다시 띄웠고 세션은 중앙에서 떴다).
//  폴더 이름 뒤쪽(`_<소스 이름>_<게시자 해시>`)은 소스마다 달라 고정할 수 없다 — 앞부분 `marlocarlo.psmux_` 로 고른다
//   (winInstallArgv 의 id 와 같은 값. `psmux.TerminalMap` 같은 다른 패키지를 고르지 않는다). winget 은 패키지마다 폴더를 하나 두므로
//   여럿일 일은 드물다 — 여럿이면 이름 순 첫 것이다(최신을 고르지 않는다).
//  readdir 를 주입받는 이유는 muxCandidates 와 같다(#1510 §5) — mac/linux CI 에서도 Windows 배치를 시험한다.
export function wingetMuxPaths(env = process.env, readdir = readdirSync) {
  const h = env.LIVELY_HOME || env.USERPROFILE || env.HOME || "";
  const local = env.LOCALAPPDATA || (h ? pwin.join(h, "AppData", "Local") : "");
  const pf = env.ProgramFiles || "C:\\Program Files";
  const roots = [local && pwin.join(local, "Microsoft", "WinGet", "Packages"), pwin.join(pf, "WinGet", "Packages")].filter(Boolean);
  const out = [];
  for (const root of roots) {
    let names = [];
    try { names = readdir(root) || []; } catch { continue; }   // 없음 · 권한 — 못 찾음일 뿐이다
    for (const e of names) {
      const name = typeof e === "string" ? e : e && e.name;
      if (typeof name === "string" && /^marlocarlo\.psmux_/i.test(name)) out.push(pwin.join(root, name, "psmux.exe"));
    }
  }
  return out.sort();
}

/**
 * env 를 복사해 PATH 만 바꾼다(#6095 리뷰). Windows 의 process.env 는 키 대소문자를 그대로 두어 보통 `Path` 다 —
 *  `{ ...env, PATH }` 로 덮으면 `Path`(옛 값)와 `PATH`(새 값)가 둘 다 남고, 어느 쪽이 자식에게 가는지는 Node 내부 순서에 달린다.
 *  그래서 대소문자 무시로 path 키를 전부 지운 뒤 `PATH` 하나만 넣는다.
 */
export function envWithPath(env, path) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) { if (!/^path$/i.test(k)) out[k] = v; }
  out.PATH = path;
  return out;
}
/** 정해 둔 자리 → winget 패키지 폴더 순으로 처음 있는 psmux/tmux. 없으면 null. fs 를 주입받는다(시험 seam). */
export function findMux({ platform = process.platform, env = process.env, exists = existsSync, readdir = readdirSync } = {}) {
  for (const c of muxCandidates(platform, env)) { if (exists(c)) return c; }
  if (platform !== "win32") return null;
  for (const c of wingetMuxPaths(env, readdir)) { if (exists(c)) return c; }
  return null;
}

// 멀티플렉서 절대경로 해석.
//  ⚠ POSIX 에서 bash -l 로 PATH 를 재설정하지 않는다: 사용자의 대화형 셸(zsh 등) PATH 를 상속한 현재 프로세스에서
//   찾아야 homebrew·사용자 설치 경로가 잡힌다(#869 haru 사례: bash -lc 이 zsh PATH 를 버려 tmux 미검출 → 노드가
//   하드코딩 /opt/homebrew/bin/tmux 로 폴백 → spawn ENOENT → 세션생성 500). 상속 PATH 우선, 없으면 흔한 위치 폴백.
function resolveTmux() {
  if (WIN) {
    // where.exe 는 여러 줄을 낼 수 있다(같은 이름이 PATH 에 여럿) — 첫 줄만 쓴다.
    //  ⚠ stderr 는 반드시 버린다(실측 #1541): 못 찾으면 where 가 "지정된 파일에 해당되는 파일을 찾지 못했습니다"
    //   를 콘솔에 그대로 뱉는데, 이건 **정상 경로**(설치 전 탐지)다. 게다가 cp949 로 나와 UTF-8 콘솔에선 깨진
    //   글자로 보인다 — 사용자는 그걸 크래시로 읽는다. 여기선 '없음' 이 답이지 에러가 아니다.
    //  ★ 두 번 본다(#6095): 이 프로세스의 PATH, 그다음 레지스트리에서 다시 읽은 PATH. 방금 winget 이 깔면 PATH 는
    //   레지스트리에만 바뀌고 이미 떠 있던 프로세스(데스크톱 앱 → 이 CLI)는 옛 PATH 를 물려받아 못 찾는다.
    const whereIn = (envPath) => {
      try {
        const out = execFileSync("where", [MUX_EXE], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], ...(envPath ? { env: envWithPath(process.env, envPath) } : {}) });
        const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        return first && existsSync(first) ? first : null;
      } catch { return null; }   // PATH 에 없음
    };
    let hit = whereIn(null);
    if (!hit) { const fresh = bakedNodePath(); if (fresh && fresh !== (process.env.PATH || "")) hit = whereIn(fresh); }   // 같으면 다시 볼 까닭이 없다
    if (hit) return hit;
  } else {
    try { const p = execFileSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).trim(); if (p) return p; } catch { /* not on PATH */ }
  }
  return findMux();
}

// 멀티플렉서 확보 — 있으면 절대경로, 없으면 **자동 설치**(안내 말고 자동 — 사용자 요청). 그래도 없으면 die.
// psmux 3.4.0은 데이터 폴더별로 같은 세션 이름을 쓸 수 있다(상호 배제 잠금 포함).
// https://github.com/psmux/psmux/releases/tag/v3.4.0 — 공식 압축 파일과 그 안의 psmux.exe 지문.
const psmuxArch = process.arch === "ia32" ? "x86" : process.arch;
const workspaceMux = {
  x64: { zip: "a66b6be7c13c6fa0dc3660a267b9e34eaa91a4eb7f07fbd55a0468018bd0f721", exe: "bbe825a30f7cddc91b043084049143a381aba5f7e9e36e4d0bb587e296d262ca" },
  arm64: { zip: "b123398e3b37408032bc268b4da6e7a6eab5b56461e0c3414914513a57a7a5cf", exe: "3ad6cd432322fd613ca5acb2140fd06357598caf06f2e33f193bf19ef34b12e2" },
  x86: { zip: "b1d5f037befaa4dca94280bf0559531d9bbbc2d03e66cbb4f47961f82a8fc0c1", exe: "f78fde921c547e059343d8c7a6f1accab19942da714699f38bc31a094037225d" },
}[psmuxArch];
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export async function ensureWorkspacePsmux() {
  if (!WIN || !LINK || !workspaceMux || HOME !== pwin.join(OS_HOME, ".lively", "workspace-links", LINK))
    throw new Error("윈도우 연결 전용 폴더를 확인해 주세요.");
  const bin = join(WIN_MUX_DIR, MUX_EXE);
  if (existsSync(bin) && sha256(readFileSync(bin)) === workspaceMux.exe) return bin;
  mkdirSync(WIN_MUX_DIR, { recursive: true });
  // 기존 설치가 같은 버전이면 인터넷 연결 없이도 사본을 쓴다.
  const installed = resolveTmux();
  if (installed) {
    try {
      const bytes = readFileSync(installed);
      if (sha256(bytes) === workspaceMux.exe) {
        writeFileSync(bin, bytes);
        return bin;
      }
    } catch { /* 아래의 검증된 배포본으로 재시도 */ }
  }
  const url = "https://github.com/psmux/psmux/releases/download/v3.4.0/psmux-v3.4.0-windows-" + psmuxArch + ".zip";
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error("터미널 설치 파일을 받을 수 없습니다.");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (sha256(bytes) !== workspaceMux.zip) throw new Error("터미널 설치 파일을 확인할 수 없습니다.");
  // Windows 기본 tar.exe는 한글 경로를 물음표로 읽을 수 있다. cwd는 유니코드로 전달된다.
  const file = "psmux-" + process.pid + ".zip";
  const zip = join(WIN_MUX_DIR, file);
  writeFileSync(zip, bytes, { flag: "wx" });
  try {
    const exe = execFileSync(tarBin(), ["-xOf", file, MUX_EXE], { cwd: WIN_MUX_DIR, maxBuffer: 64 * 1024 * 1024 });
    if (sha256(exe) !== workspaceMux.exe) throw new Error("터미널 실행 파일을 확인할 수 없습니다.");
    writeFileSync(bin, exe);
    return bin;
  } finally { rmSync(zip, { force: true }); }
}

async function ensureTmux() {
  if (WIN && LINK) {
    try { return await ensureWorkspacePsmux(); }
    catch { die("이 워크스페이스 전용 터미널을 설치하지 못했습니다. 인터넷 연결과 폴더 권한을 확인해 주세요.", 2); }
  }
  const found = process.env.TMUX_BIN || resolveTmux();
  if (found) return found;
  say(dim(`· ${MUX} 가 없어 자동 설치를 시도합니다(웹터미널·위탁 세션 실행에 필요)…`));
  if (await autoInstallTmux()) {
    const t = resolveTmux();
    if (t) { say(green(`✓ ${MUX} 설치됨 — ${t}`)); return t; }
  }
  die(tmuxHelp(), 2);
}
// 자동 설치. 성공=true. macOS=brew→업스트림 사전빌드 · Linux=apt/dnf/yum/pacman/apk/zypper(비-root 면 sudo)→사전빌드
//  · Windows=winget/scoop→릴리스 zip.
//  ⚠ **패키지 매니저는 최선의 경로일 뿐 유일한 경로가 아니다.** 종전엔 mac 에서 brew 가 없으면 곧장 포기하고
//   "Homebrew 를 설치하세요" 만 안내했는데, 그게 데스크톱 앱으로 들어온 **비개발자 맥을 통째로 막았다**(실측
//   2026-08-19: 설치는 끝났는데 `lively node` 가 그 안내만 반복 → 웹터미널·위탁이 영영 안 켜짐). brew 설치는
//   sudo·수 분·수백 MB 를 요구하는 별개의 결심이라, tmux 하나 때문에 사람에게 떠넘길 일이 아니다.
async function autoInstallTmux() {
  const run = (argv) => { say(dim(`  $ ${argv.join(" ")}`)); try { return spawnSync(argv[0], argv.slice(1), { stdio: "inherit" }).status === 0; } catch { return false; } };
  if (process.platform === "darwin") {
    if (has("brew") && run(["brew", "install", "tmux"])) return true;
    return await installTmuxFromRelease();
  }
  if (process.platform === "linux") {
    const root = typeof process.getuid === "function" && process.getuid() === 0;
    const sudo = root ? [] : (has("sudo") ? ["sudo"] : []);
    const spec = { "apt-get": ["install", "-y", "tmux"], dnf: ["install", "-y", "tmux"], yum: ["install", "-y", "tmux"], pacman: ["-S", "--noconfirm", "tmux"], apk: ["add", "tmux"], zypper: ["install", "-y", "tmux"] };
    const pm = Object.keys(spec).find(has);
    // 패키지 매니저가 없거나(최소 이미지) sudo 가 막힌 박스도 같은 폴백으로 산다 — ~/.lively 안이라 권한이 필요 없다.
    if (pm && run([...sudo, pm, ...spec[pm]])) return true;
    return await installTmuxFromRelease();
  }
  if (process.platform === "win32") {
    // 패키지 매니저가 있으면 그쪽이 낫다 — 설치·갱신·제거가 표준 경로에 남는다(#869 의 '공급망 표면 최소' 취지).
    //  종료코드가 아니라 **찾아지는지**로 판정한다(#6095) — 이미 깔려 있으면 winget 은 비-0(업그레이드 없음)으로 끝나고,
    //   그걸 실패로 읽으면 멀쩡한 psmux 를 두고 zip 폴백으로 떨어진다.
    if (has("winget")) { run(winInstallArgv()); if (resolveTmux()) return true; }
    // scoop 은 **공식 Main 버킷**에 psmux 가 있다(bucket/psmux.json → 같은 GitHub 릴리스 zip + sha256).
    //  업스트림 README 는 전용 버킷 추가를 안내하지만 그건 대안 경로다 — 남의 버킷을 사용자 scoop 설정에
    //  영구히 등록하는 부작용을 낼 이유가 없다.
    if (has("scoop") && run(["scoop", "install", "psmux"])) return true;
    // 없으면(Windows Server 등 winget 미동봉 박스) 릴리스 zip 을 우리 자리에 푼다.
    return await installPsmuxFromRelease();
  }
  return false;
}
// ── POSIX 사전빌드 tmux 폴백 (brew·apt 가 없는 박스) ─────────────────────────
// **왜 업스트림 사전빌드인가**: tmux 는 소스 배포가 원칙이라 종전엔 패키지 매니저 말고 길이 없었다. 그런데
//  tmux 조직이 직접 굽는 바이너리 릴리스가 있다(github.com/tmux/tmux-builds — GitHub Actions 로 빌드,
//  Linux/macOS × arm64/x86_64). 남의 재배포가 아니라 **업스트림 자신**이라 공급망 표면이 늘지 않는다.
//  실측(2026-08-19 · v3.7b macos-arm64): tar.gz 안에 `tmux` 실행파일 하나. 그 Mach-O 는 libevent·ncurses 를
//  정적으로 품어 시스템 dylib 둘(libSystem·libresolv)만 의존하고, arm64 실행에 필수인 코드서명
//  (LC_CODE_SIGNATURE)도 들어 있다. terminfo 는 macOS 기본 /usr/share/terminfo 를 쓴다 → **어느 자리에 풀어도 돈다.**
const TMUX_BUILDS_API = "https://api.github.com/repos/tmux/tmux-builds/releases/latest";
const TMUX_BUILDS_DL = "https://github.com/tmux/tmux-builds/releases/download";
// API 가 막혔을 때(비인증 레이트리밋 60회/시간·사내 방화벽) 쓸 고정 폴백 — 최신이 아닌 건 '설치 불가' 보다 낫다.
const TMUX_PINNED_VER = "3.7b";

/**
 * (순수 — 테스트 seam) 업스트림 사전빌드 애셋 이름. `tmux-3.7b-macos-arm64.tar.gz` 꼴.
 *  ⚠ 이름 규칙이 곧 계약이다 — 틀리면 애셋을 못 찾아 **조용히** 폴백이 죽고, 사람에겐 "자동 설치 실패"만 남는다.
 *   그래서 표기(darwin→macos · x64→x86_64)를 한 자리에 못박고 테스트로 지킨다.
 * @returns {string|null} 사전빌드가 없는 OS·CPU 조합이면 null
 */
export function tmuxAssetName(version, platform = process.platform, arch = process.arch) {
  const os = platform === "darwin" ? "macos" : (platform === "linux" ? "linux" : null);
  const cpu = arch === "arm64" ? "arm64" : (arch === "x64" ? "x86_64" : null);
  return os && cpu && version ? `tmux-${version}-${os}-${cpu}.tar.gz` : null;
}

/**
 * 업스트림 사전빌드 tmux → `~/.lively/bin/tmux` (패키지 매니저가 없는 박스용 폴백). 성공=true.
 *  ~/.lively 안이라 **sudo 가 필요 없다** — 관리자 권한이 없는 계정에서도 그대로 산다.
 *  export 인 이유는 installPsmuxFromRelease 와 같다: brew/apt 가 **있는** CI 러너에선 이 경로가 한 번도 안 돌아,
 *  실기기 검증 하네스가 제품 함수를 그대로 불러야 한다(하네스가 절차를 베끼면 하네스만 검증된다).
 *  ⚠ 호출 전 nodeCommands(ctx) 로 출력 원시함수가 주입돼 있어야 한다(psmux 폴백과 같은 계약).
 */
export async function installTmuxFromRelease() {
  const dir = join(LIVELY, "bin");
  const dest = join(dir, "tmux");
  try {
    // 최신 릴리스를 먼저 묻는다(버전 고정은 언젠가 썩는다). 못 물으면 고정 버전 직링크로 간다.
    const rel = await fetch(TMUX_BUILDS_API, { headers: { "user-agent": "lively-cli", accept: "application/vnd.github+json" } })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const latest = tmuxAssetName(String(rel?.tag_name || "").replace(/^v/, ""));
    const asset = latest ? (rel?.assets || []).find((a) => a.name === latest) : null;
    const name = asset ? latest : tmuxAssetName(TMUX_PINNED_VER);
    if (!name) return false;                      // 사전빌드가 없는 OS·CPU
    const url = asset ? asset.browser_download_url : `${TMUX_BUILDS_DL}/v${TMUX_PINNED_VER}/${name}`;
    // 무결성 — GitHub 이 애셋마다 주는 digest(`sha256:…`)가 있으면 **불일치는 중단**. 없으면 TLS 로 진행한다
    //  (부트스트랩의 SHASUMS256 규율과 같은 정책 — 체크섬을 못 받았다는 이유로 설치를 막지는 않는다).
    const want = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest || "")?.[1] || null;
    say(dim(`  ↓ ${name}`));
    const res = await fetch(url, { headers: { "user-agent": "lively-cli" } });
    if (!res.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (want) {
      const got = createHash("sha256").update(buf).digest("hex");
      if (got !== want) { say(yellow("  ⚠ tmux 체크섬 불일치 — 무결성 실패로 설치를 중단합니다.")); return false; }
      say(dim("  · 체크섬 검증 통과"));
    }
    // ⚠ ~/.lively/bin 에 **직접 풀지 않는다** — 거기엔 `lively` 런처가 산다. 아카이브 내용물을 모르는 채로
    //  그 위에 풀면 배포 구조가 바뀌는 날 CLI 자신을 덮어쓸 수 있다. 임시 자리에 풀고 실행파일만 옮긴다.
    const stage = join(dir, ".tmux-unpack");
    mkdirSync(stage, { recursive: true });
    const tgz = join(stage, "tmux.tar.gz");
    writeFileSync(tgz, buf);
    execFileSync(tarBin(), ["-xzf", tgz, "-C", stage], { stdio: "ignore" });
    rmSync(tgz, { force: true });
    const found = findFileDeep(stage, "tmux", 3);  // 배포가 하위 폴더를 만들어도 찾는다(psmux 쪽과 같은 방어)
    if (!found) { rmSync(stage, { recursive: true, force: true }); return false; }
    writeFileSync(dest, readFileSync(found));
    rmSync(stage, { recursive: true, force: true });
    chmodSync(dest, 0o755);
    // 격리 속성(Gatekeeper) — fetch 로 받은 파일엔 보통 안 붙지만(브라우저·메일처럼 quarantine 을 붙이는 앱만 붙인다),
    //  붙어 있으면 실행이 막힌다. 지우기는 무해하고 없으면 그냥 실패한다(best-effort).
    if (process.platform === "darwin") { try { spawnSync("xattr", ["-d", "com.apple.quarantine", dest], { stdio: "ignore" }); } catch { /* xattr 없음 등 */ } }
    // ★ **파일이 생겼다가 아니라 도는지로 판정한다.** 아키텍처·서명·libc 불일치는 여기서만 드러나고, 여기서
    //  안 걸러내면 '설치 성공'이라 말한 뒤 세션 생성이 spawn 실패로 죽는다(있는 척 금지 — #1087 의 규율).
    if (spawnSync(dest, ["-V"], { stdio: ["ignore", "ignore", "ignore"] }).status !== 0) {
      rmSync(dest, { force: true });
      say(yellow("  ⚠ 내려받은 tmux 가 이 기기에서 실행되지 않습니다 — 되돌렸습니다."));
      return false;
    }
    return true;
  } catch { return false; }
}

// winget 설치 명령 — **패키지 id 는 `marlocarlo.psmux`** 다.
//  ⚠ 이 문자열은 추측할 수 없고, 틀려도 **조용히** 실패한다(`-e` 라 엉뚱한 패키지가 깔리진 않지만, 그냥 실패한 뒤
//   zip 폴백으로 떨어져 '왜 느리지'로만 보인다). winget 공식 소스 인덱스(cdn.winget.microsoft.com/cache/source.msix
//   안의 index.db)를 직접 조회해 확정했다 — id 는 `marlocarlo.psmux`(publisher 가 psmux 가 아니다).
//   winget-pkgs 매니페스트도 manifests/m/marlocarlo/psmux/3.3.7 에 있고 InstallerUrl 이 psmux/psmux 릴리스 zip 을
//   가리킨다. 종전 값 `psmux.psmux` 는 **존재하지 않는다**(그 publisher 폴더엔 psmux.TerminalMap 뿐).
//  순수함수로 빼는 이유는 muxCandidates 와 같다(#1510 §5) — Windows 분기는 mac/linux CI 에서 한 번도 안 돈다.
export function winInstallArgv() {
  return ["winget", "install", "--id", "marlocarlo.psmux", "-e", "--silent",
    "--accept-package-agreements", "--accept-source-agreements"];
}

// psmux 릴리스 zip → ~/.lively/bin/psmux/ (패키지 매니저가 없는 박스용 폴백).
//  zip 해제는 Windows 10 1803+ 동봉 tar.exe 로 한다(별도 도구 불요). PATH 가 빈약한 컨텍스트를 대비해 절대경로 우선(#1510 §6).
//  export 인 이유: winget 이 없는 박스(Windows Server)가 **실제로 타는 유일한 경로**인데 CI 에서 한 번도 안 돈다
//   → 실기기 검증 하네스가 제품 함수를 그대로 부를 수 있어야 한다(하네스가 절차를 베끼면 하네스만 검증된다).
export async function installPsmuxFromRelease() {
  const arch = process.arch === "arm64" ? "arm64" : (process.arch === "ia32" ? "x86" : "x64");
  try {
    const rel = await fetch("https://api.github.com/repos/psmux/psmux/releases/latest", {
      headers: { "user-agent": "lively-cli", accept: "application/vnd.github+json" },
    }).then((r) => (r.ok ? r.json() : null));
    const asset = (rel?.assets || []).find((a) => /\.zip$/i.test(a.name) && a.name.includes(arch) && !/setup/i.test(a.name));
    if (!asset) return false;
    say(dim(`  ↓ ${asset.name}`));
    const res = await fetch(asset.browser_download_url, { headers: { "user-agent": "lively-cli" } });
    if (!res.ok) return false;
    mkdirSync(WIN_MUX_DIR, { recursive: true });
    const zip = join(WIN_MUX_DIR, "psmux.zip");
    writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
    execFileSync(tarBin(), ["-xf", "psmux.zip"], { cwd: WIN_MUX_DIR, stdio: "ignore" });
    rmSync(zip, { force: true });
    // zip 이 하위 폴더를 만드는 배포도 있다 — 실행파일을 찾아 루트로 끌어올린다(후보 목록이 루트를 본다).
    if (!existsSync(join(WIN_MUX_DIR, MUX_EXE))) {
      const found = findFileDeep(WIN_MUX_DIR, MUX_EXE, 3);
      if (found) writeFileSync(join(WIN_MUX_DIR, MUX_EXE), readFileSync(found));
    }
    return existsSync(join(WIN_MUX_DIR, MUX_EXE));
  } catch { return false; }
}
// 얕은 재귀 탐색(깊이 제한) — zip 내부 배치가 배포마다 달라서.
function findFileDeep(dir, name, depth) {
  if (depth < 0) return null;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return p;
    if (e.isDirectory()) { const hit = findFileDeep(p, name, depth - 1); if (hit) return hit; }
  }
  return null;
}
// 윈도우 tar.exe 는 System32 동봉이다 — 훅·자식 프로세스의 빈약한 PATH 에서도 찾도록 절대경로를 먼저 본다(#1510 §6).
function tarBin() {
  if (!WIN) return "tar";
  const abs = pwin.join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "tar.exe");
  return existsSync(abs) ? abs : "tar";
}
// 자동 설치가 **다 실패한 뒤**의 안내다. 종전엔 mac 에서 "Homebrew 를 설치하세요" 라고 했는데, 이제 brew 는
//  경로 하나일 뿐이라 그 문장은 사실과 다르다 — 남은 원인은 네트워크(사내 프록시·github.com 차단)다.
//  그래서 무엇이 막혔는지와 **손으로 놓을 자리**(우리가 찾는 경로)를 말한다.
function tmuxHelp() {
  if (process.platform === "darwin" || process.platform === "linux") {
    const pm = process.platform === "darwin" ? "brew install tmux" : "sudo apt install -y tmux (또는 dnf/pacman/apk/zypper)";
    return "tmux 자동 설치에 실패했습니다 — github.com 접속이 막혔는지 확인해 주세요(사내 프록시·방화벽).\n" +
      `  · 패키지 매니저가 있다면: ${pm}\n` +
      "  · 없다면 https://github.com/tmux/tmux-builds/releases 에서 이 기기용 파일을 받아 풀고,\n" +
      `    실행파일을 ${join(LIVELY, "bin", "tmux")} 에 두세요(chmod +x).\n` +
      "  둘 중 무엇이든 끝난 뒤 `lively node` 를 다시 실행하면 됩니다.";
  }
  if (process.platform === "win32")
    return "psmux(윈도우용 tmux) 자동 설치에 실패했습니다. 네트워크·권한을 확인하고 다시 실행하거나, 수동으로 설치하세요:\n" +
      "  winget install marlocarlo.psmux      (또는 scoop install psmux)\n" +
      "  설치 후 `lively node --daemon` 을 다시 실행하면 됩니다.";
  return `${MUX} 가 필요합니다 — 설치 후 다시 실행하세요.`;
}

// ── PATH 굽기 (#1541) — env 파일의 PATH 는 pane 안 하네스(claude 등)의 명령 해석 전부를 정한다. ──
//  로그인 셸의 PATH 를 물어 현재 PATH 와 **합집합**으로 굽는다(순서: 로그인 셸 먼저 — 사용자가 rc 에서 정한
//  우선순위 보존). 로그인 셸이 실패하면(비대화 환경·이상한 rc) 현재 PATH 그대로 — 종전보다 나빠지지 않는다.
//  ⚠ Windows 도 **다시 읽는다**(#2172). 종전엔 "GUI 도 레지스트리(머신+사용자) PATH 를 받으므로 손대지 않는다"
//   였는데, 그 전제는 **기동 시점에만** 참이다 — 프로세스는 그때의 환경 블록을 스냅샷으로 받고, 그 뒤 PATH 가
//   바뀌어도(하네스를 나중에 깔거나, 오염된 PATH 를 정리하거나) `WM_SETTINGCHANGE` 를 처리하지 않는 Node 는
//   영원히 모른다. 실측(2026-08-28 hammurabi): 사용자 PATH 를 고쳤는데도 상시구동 중이던 에이전트는 계속 옛
//   PATH 로 하네스를 못 찾아 `["shell"]` 만 보고했다(런처가 옛 환경을 물려주면 재시작해도 같다).
/** (순수 — 테스트 seam) 로그인 셸 PATH ∪ 현재 PATH ∪ 필수 항목. 빈 조각·중복 제거, 순서 보존. */
export function mergePathDirs(loginPath, currentPath, extras, sep) {
  const out = [];
  for (const p of [...String(loginPath || "").split(sep), ...String(currentPath || "").split(sep), ...(extras || [])]) {
    if (p && !out.includes(p)) out.push(p);
  }
  return out.join(sep);
}
function loginShellPath() {
  if (process.platform === "win32") return "";
  // 마커로 감싼다 — 셸 rc 가 stdout 에 찍는 잡음(모트·에코)과 PATH 를 가른다. SHELL 미설정(GUI 컨텍스트)이면
  //  macOS 기본 zsh 로 폴백. **-lc 와 -ilc 둘 다 물어 합친다** — zsh 의 -l(비대화 로그인)은 .zshrc 를 읽지 않아
  //  nvm·claude 네이티브 설치처럼 PATH 를 .zshrc 에만 넣는 관례가 통째로 빠진다(실측 2026-08-20 원준 맥:
  //  트레이로 시작한 노드의 pane 이 claude 를 못 찾음. brew 설치 맥은 -l 로 충분해 멀쩡 — 설치 방식 복불복이었다).
  //  -i 의 tty 대기 우려는 stdin=ignore + timeout 으로 프로브별 격리 — 매달리면 그 프로브만 조용히 실패한다.
  const sh = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  const paths = [];
  for (const flag of ["-lc", "-ilc"]) {
    try {
      const out = execFileSync(sh, [flag, 'printf "<<<LIVELY_PATH:%s>>>" "$PATH"'],
        { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] });
      const m = /<<<LIVELY_PATH:([^>]*)>>>/.exec(out);
      if (m && m[1]) paths.push(m[1]);
    } catch { /* 이 프로브만 포기 */ }
  }
  return paths.join(":");
}
/** 윈도우 레지스트리 PATH(HKCU·HKLM) — 못 읽으면 null. `reg.exe` 는 System32 동봉이라 빈약한 PATH 에서도 절대경로로 잡힌다. */
function winRegistryPath(hive, key) {
  try {
    const reg = join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
    const out = execFileSync(reg, ["query", hive, "/v", key], { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] });
    // `    Path    REG_EXPAND_SZ    C:\a;C:\b` — 값 이름·타입 뒤의 나머지가 전부 값이다(값에 공백이 흔하다).
    const m = new RegExp(`^\\s*${key}\\s+REG_(?:EXPAND_)?SZ\\s+(.*)$`, "mi").exec(out);
    if (!m) return null;
    // %USERPROFILE% 같은 확장 토큰을 편다 — 안 펴면 그 항목이 통째로 죽는다.
    return m[1].trim().replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole);
  } catch { return null; }
}
function bakedNodePath() {
  if (process.platform === "win32") {
    // 레지스트리를 다시 읽어 지금 프로세스 PATH 와 합집합(머리말 참조). 둘 다 못 읽으면 종전 그대로.
    const machine = winRegistryPath("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment", "Path");
    const user = winRegistryPath("HKCU\\Environment", "Path");
    return mergeWindowsRegistryPath(machine, user, process.env.PATH || "");
  }
  // ~/.lively/bin 은 항상 넣는다 — pane 안에서 `lively` 자신이 잡혀야 안내 문구("lively node …")가 실행 가능하다.
  return mergePathDirs(loginShellPath(), process.env.PATH || "", [join(HOME, ".lively", "bin")], ":");
}

/**
 * 저장된 노드 토큰을 **지금 로그인한 게이트웨이에서** 재사용해도 되는가(#2161).
 *  순수 함수다 — 파일·네트워크를 안 만진다(전 플랫폼에서 도는 테스트 대상: node-token-reuse.test.mjs).
 *
 * 왜 이 판정이 따로 필요한가: 노드 토큰은 **그 게이트웨이(테넌트)의 `org_node.token_hash` 와 직접 매칭**돼야
 *  통과한다(src/node/store.ts authNodeToken). 다른 게이트웨이에는 그 행이 아예 없어 조인이 영원히 비고,
 *  노드는 /node/ws 에서 말없이 끊긴다 — 실측 2026-08-27, 502 무한 재시도.
 *  종전 판정은 "파일에 값이 있나" 하나뿐이라 로그아웃 → 다른 게이트웨이 로그인 뒤에도 옛 토큰을 그대로 썼다.
 *
 * @param {{token?: string|null, prevGw?: string|null, prevId?: string|null, gw: string, nodeId: string}} inp
 * @param {(u: string|null|undefined) => string} [norm] 게이트웨이 주소 정규화(기본: 공백만 제거).
 *   ⚠ 실사용에선 반드시 CLI 의 normGw 를 넘긴다 — 끝슬래시·'/mcp' 차이로 판정이 갈리면 안 된다(단일 출처).
 * @returns {{reuse: true} | {reuse: false, why: string}}
 */
export function nodeTokenReuse(inp, norm) {
  const n = norm || ((u) => String(u || "").trim());
  if (!inp.token) return { reuse: false, why: "저장된 노드 토큰이 없습니다" };
  const prevGw = n(inp.prevGw), gw = n(inp.gw);
  // 기록이 없으면(구 install.sh 로 깔린 파일 등) 어느 게이트웨이 것인지 알 수 없다 → 모르면 다시 등록한다.
  //  잘못 재사용하면 '스스로 낫지 않는 502' 가 되고, 다시 등록하면 최악이 왕복 한 번이다. 비대칭이 분명하다.
  if (prevGw !== gw) return { reuse: false, why: `게이트웨이가 바뀌었습니다(${prevGw || "(기록 없음)"} → ${gw})` };
  const prevId = String(inp.prevId || "").trim();
  // 노드 id 기록이 없는 건 구 파일일 뿐이라 그것만으로 버리지 않는다(게이트웨이가 같으면 토큰은 유효하다).
  if (prevId && prevId !== inp.nodeId) return { reuse: false, why: `노드 id 가 바뀌었습니다(${prevId} → ${inp.nodeId})` };
  return { reuse: true };
}

// ── 노드 이름이 다른 사람 것과 겹칠 때 ───────────────────────────────────────
//  노드 이름(id)의 기본값은 호스트 이름이고, 한 워크스페이스 안에서 하나뿐이어야 한다. 그런데 회사가 나눠 준
//  컴퓨터는 호스트 이름이 같은 일이 흔하다(실측 2026-11-16: 맥 두 대가 모두 `acmeui-MacBookAir`).
//  종전엔 두 번째 사람의 등록이 409, 회전이 403(남의 노드)으로 막히고 «접속 열쇠가 유효하지 않습니다 — lively login
//  으로 다시 등록하세요» 라는 **틀린 처방**만 남았다. 데스크톱 앱의 [노드 시작] 은 `--id` 를 줄 수 없어 출구도 없었다.
//  그래서 이름을 직접 주지 않았으면 `<호스트 이름>-<구성원 id>` 로 비켜 등록한다.

/** (순수) 호스트 이름에서 온 노드 id 가 남의 것일 때 쓸 이름 — 서버 규칙(소문자·숫자·하이픈, 64자 이내)에 맞춘다. 못 만들면 null. */
export function collisionNodeId(slug, memberId) {
  const clean = (v, max) => String(v ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
  const who = clean(memberId, 23);
  const host = clean(slug, 40);
  if (!who || !host) return null;
  return `${host}-${who}`;
}

/** (순수) 등록·회전이 이 조합으로 실패했으면 «같은 이름의 노드가 다른 사람 것» 이다 — 등록 409(이미 있다) + 회전 403(본인 노드가 아니다).
 *  ⚠ 접속 열쇠 자체가 거절된 경우와 섞이지 않는다: 그때는 등록부터 401/403 이다. */
export function nodeIdTakenByOther(registerErr, rotateErr) {
  return registerErr?.status === 409 && rotateErr?.status === 403;
}

/**
 * (순수) 목록에서 본 그 이름의 노드가 **다른 사람의 개인 컴퓨터**인가 — 회전하기 **전에** 묻는다.
 *  서버는 관리자에게 남의 노드 회전도 내준다(src/node/routes.ts requireOwn). 그래서 관리자의 컴퓨터는 위 판정(409 + 403)에
 *  걸리지 않는다: 묻지 않고 회전하면 403 대신 **그 사람 노드의 열쇠가 나온다** — 그 사람의 노드는 끊기고(옛 열쇠 무효),
 *  그 사람의 세션이 이 컴퓨터에서 열린다.
 *  ⚠ 모르면 false 다(목록에 없다 · 주인 칸이 비었다 · 내 id 를 모른다) — 종전 길(회전 → 403 이면 비킨다)로 간다.
 *  ⚠ worker 노드는 관리자들이 함께 다시 앉히는 컴퓨터라 여기서 가르지 않는다(종전처럼 회전).
 * @param {{owner_member?: string|null, kind?: string|null}|null|undefined} node GET /api/ui/nodes 의 그 이름 행(없으면 undefined)
 * @param {string|null|undefined} memberId 내 구성원 id
 */
export function nodeOwnedByOther(node, memberId) {
  const owner = String(node?.owner_member ?? "").trim();
  const me = String(memberId ?? "").trim();
  if (!owner || !me) return false;
  return owner !== me && node?.kind !== "worker";
}

/**
 * (순수) `--id` 없이 실행했을 때의 노드 id.
 *  기본은 호스트 이름(slug)이다. 다만 앞선 실행이 **이름이 겹쳐 비켜 등록한** 기록(`<slug>-…`, 같은 게이트웨이)이 있으면 그 이름을 잇는다 —
 *  slug 끝의 '-' 는 collisionNodeId 처럼 떼고 대조한다(40자로 자른 호스트 이름의 끝이 '-' 일 수 있다).
 *  안 그러면 실행마다 «호스트 이름으로 등록 → 409 → 비켜 등록 → 열쇠 회전» 을 되풀이한다.
 *  ⚠ 그 밖의 기록(호스트 이름이 바뀌었다 · 다른 게이트웨이)은 잇지 않는다 — 종전처럼 지금 호스트 이름으로 새로 등록한다(#2161 의 판정 그대로).
 * @param {{slug: string, prevId?: string|null, prevGw?: string|null, gw: string}} inp
 * @param {(u: string|null|undefined) => string} [norm] 게이트웨이 주소 정규화 — 실사용에선 CLI 의 normGw.
 */
export function defaultNodeId(inp, norm) {
  const n = norm || ((u) => String(u || "").trim());
  const prevId = String(inp.prevId || "").trim();
  if (prevId && prevId.startsWith(inp.slug.replace(/-+$/, "") + "-") && n(inp.prevGw) === n(inp.gw)) return prevId;
  return inp.slug;
}

/** 이 기계의 tmux 세션 id — 게이트웨이가 «내 것과 겹치나»를 판정할 재료(겹친 id 는 응답에 안 실린다). */
function boxSessionIds(tmuxPath) {
  if (LINK) return [];
  try {
    const out = execFileSync(tmuxPath, ["list-sessions", "-F", "#{session_name}"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split(/\r?\n/).map((x) => x.trim()).filter((x) => x.startsWith("box-")).slice(0, 200);
  } catch { return []; }   // 서버 없음·조회 실패 = 볼 것이 없다(판정 불가 — 양성일 때만 참)
}

/**
 * 이 컴퓨터에 노드를 세워도 되나 — **아니면 여기서 멈춘다**(#2592).
 *
 * 게이트웨이 박스에 노드 데몬이 서면 그 노드는 게이트웨이와 **같은 tmux** 를 보고 세션을 자기 것으로 보고한다.
 *  그러면 중앙에서 만든 세션의 접속이 노드 릴레이(3초 스냅샷 + WS 중계)로 새고, 목록엔 거짓 좌표가 붙는다.
 *  데스크톱 앱 설치의 마지막 단계가 노드 자동 시작이라 이 상황은 «흔한 실수» 가 아니라 **기본 경로**였다.
 *
 * 판정은 **게이트웨이에 물어서만** 한다 — 내 tmux 세션 id 를 실어 보내고 그쪽 목록과 겹치는지 답을 받는다(#2108 과
 *  같은 술어). 주소 모양(루프백 등)으로 대신 재지 않는다: `ssh -L 8080:gw:8080` 으로 터널을 뚫은 멤버 PC 는
 *  주소가 localhost 인데도 남의 기계다 — 그런 대용물의 오탐 비용은 «그 사람의 노드가 조용히 안 선다» 이고,
 *  그건 #2108 이 호스트명 비교를 거부한 것과 같은 비대칭이다. 못 물어보면(구 게이트웨이·오프라인) 그냥 진행하고,
 *  게이트웨이 쪽 집행(등록 409 · hello 4409)이 그 뒤를 받는다.
 */
async function assertNotGatewayBox(tmuxPath) {
  const boxSessions = boxSessionIds(tmuxPath);
  if (!boxSessions.length) return;   // 볼 것이 없다 = 판정 불가(게이트웨이 쪽 판정이 그 뒤를 받는다)
  //  게이트웨이가 이 라우트를 모르면(구 게이트웨이) 조용히 넘어간다 — 프리플라이트는 부가 안전장치지 전제가 아니다.
  const r = await api("/api/ui/nodes/self-check", { method: "POST", body: { boxSessions } }).catch(() => null);
  if (r?.self !== true) return;
  die(`${r.note || "이 컴퓨터가 게이트웨이가 도는 바로 그 컴퓨터입니다 — 노드로는 등록하지 않습니다."}`
    + "\n  (이 컴퓨터의 세션은 웹에서 '중앙 컴퓨터(기본)' 로 그대로 열립니다.)", 2);
}

/**
 * `lively node` 인자 해석(순수 — 테스트 seam).
 *
 * ★ 왜 판정을 떼어냈나(#4006, 2026-09-16 실측): 종전 해석은 `rest[0]` + `includes("--daemon")` 뿐이라
 *  **모르는 인자를 통째로 무시**했다. 그래서 `lively node --help` 가 도움말이 아니라 인자 없는 `lively node`
 *  와 똑같이 동작했고, 이미 데몬이 도는 컴퓨터에서 같은 id 에이전트를 하나 더 띄웠다. 게이트웨이는 같은
 *  노드의 새 연결마다 옛 연결을 끊으므로(src/node/registry.ts) 둘이 1초 간격으로 서로를 쫓아냈다 —
 *  3분 동안 교체 162회, 그 노드의 웹 터미널이 2초마다 끊겼다 붙었다
 *  (지식 `lively-node-help-flag-starts-duplicate-agent`).
 *  «모르면 실행한다» 를 «모르면 멈추고 사용법을 보여준다» 로 뒤집는 자리라 표로 고정한다.
 *
 * @param {string[]} rest `lively node` 뒤의 인자 원형
 * @returns {{action:"help"|"stop"|"keepawake"|"run", daemon:boolean, id:string|null, rest:string[], error:string|null}}
 */
export function parseNodeArgv(rest = []) {
  const out = { action: "run", daemon: false, id: null, rest: [], error: null };
  // `--json-events` 는 모든 명령이 받는 앱↔CLI 전역 계약이고 main() 이 이미 소비했다 — 여기선 없는 셈 친다.
  //  모르는 옵션으로 거부하면 데스크톱 앱의 «설치 끝 노드 자동 시작»(`node --daemon --json-events`)과 [노드 정지]가
  //  늘 실패한다 — v0.1.369(#4006)부터 앱 설치가 «설치 완료» 아래 «실패 · 다시 시도» 로 끝났다(2026-10-23 윈도우 실기기 실측).
  const args = (Array.isArray(rest) ? rest : []).map((a) => String(a)).filter((a) => a !== "--json-events");
  // 도움말이 가장 세다 — `--daemon --help` 처럼 섞여 와도 **아무것도 기동하지 않는다**(그게 이 가드의 요지다).
  if (args.some((a) => a === "--help" || a === "-h") || args[0] === "help") return { ...out, action: "help" };
  if (args[0] === "stop") return { ...out, action: "stop", rest: args.slice(1) };
  // keepawake 뒤 인자(on/off)는 그대로 넘긴다 — 이 가드가 소비하지 않는다.
  if (args[0] === "keepawake") return { ...out, action: "keepawake", rest: args.slice(1) };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--daemon") { out.daemon = true; continue; }
    if (a === "--id") {
      const v = args[i + 1];
      // 값이 없거나 플래그 모양이면 오류다. 종전엔 조용히 호스트명 슬러그로 떨어져, 사람은 다른 이름으로
      //  등록한 줄 알지만 실제로는 기존 노드 id 로 등록·기동되는 상태가 됐다.
      if (v === undefined || v === "" || v.startsWith("-")) return { ...out, error: "`--id` 에는 노드 이름이 필요합니다 (예: --id my-box)" };
      out.id = v; i++; continue;
    }
    return { ...out, error: a.startsWith("-") ? `알 수 없는 옵션: ${a}` : `알 수 없는 하위명령: ${a}` };
  }
  return out;
}

/** `lively node` 사용법 — 인자를 틀리면 **실행 대신** 이것을 보여준다. */
export function nodeUsage() {
  return [
    "사용법: lively node [옵션]",
    "",
    "  (옵션 없음)          이 터미널에서 노드를 실행합니다 (Ctrl-C 로 종료)",
    "  --daemon             상시화 — 부팅·로그인마다 자동 연결 (macOS LaunchAgent · Linux systemd --user)",
    "  --id <이름>          노드 이름을 직접 지정 (기본: 이 컴퓨터의 호스트명)",
    "  stop                 상시화 해제 (노드 등록·번들은 남습니다)",
    "  keepawake [off]      이 컴퓨터가 자지 않게 / 되돌리기 (전역 절전 설정 변경)",
    "  --help, -h           이 도움말",
    "",
    "⚠ 이 컴퓨터에서 노드 에이전트가 이미 돌고 있으면 '옵션 없음' 실행은 거부합니다 — 같은 이름으로 둘이",
    "   붙으면 게이트웨이가 번갈아 쫓아내 웹 접속이 1초 간격으로 끊깁니다.",
    "   먼저 `lively node stop` 으로 내리거나, 상시화는 `lively node --daemon` 으로 다시 앉히세요.",
  ].join("\n");
}

/**
 * 전경(포그라운드) 기동을 막아야 하나(순수 — 테스트 seam, #4006).
 *
 *  `running` 은 `nodeStatus().running` 의 3값을 그대로 받는다: true=돈다 · false=없다 · null=**모른다**.
 *  ⚠ «모른다» 를 «있다» 로 눕히지 않는다 — 프로브를 못 도는 환경(권한·명령 부재)에서 처음 설치가 통째로 막힌다.
 *   막아서 얻는 것(중복 방지)보다 잘못 막아서 잃는 것(설치 불가)이 크고, 못 막아도 종전과 같을 뿐이다.
 *  ⚠ `--daemon` 은 스스로 옛 인스턴스를 걷고 다시 앉히므로(bootout→bootstrap · pkill→spawn) 막지 않는다 —
 *   재실행이 곧 복구 경로다([[stale-node-agent-instance-win-relauncher-2127-2128]]).
 */
export function foregroundDuplicateBlock({ daemon = false, running = null } = {}) {
  if (daemon || running !== true) return { block: false };
  return {
    block: true,
    why: "이 컴퓨터에서 노드 에이전트가 이미 돌고 있습니다 — 하나 더 띄우면 게이트웨이가 둘을 번갈아 쫓아내\n"
      + "  그 노드의 웹 접속이 1초 간격으로 끊깁니다(2026-09-16 실측).\n"
      + "  · 그것을 내리고 이 터미널에서 돌리려면:  lively node stop   그다음   lively node\n"
      + "  · 상시화를 다시 앉히려면:                lively node --daemon",
  };
}

async function cmdNode(rest) {
  // 인자 해석은 순수함수 한 벌이 진다(#4006) — 모르는 인자를 무시하지 않는다.
  const parsed = parseNodeArgv(rest);
  if (parsed.action === "help") { say(nodeUsage()); return; }
  if (parsed.error) die(`${parsed.error}\n\n${nodeUsage()}`, 2);
  if (parsed.action === "stop") return nodeStop();
  if (parsed.action === "keepawake") return nodeKeepAwake(parsed.rest);   // #1849 — 시스템 잠자기 자체를 끈다(권한 1회)
  const daemon = parsed.daemon;
  // ★ 중복 기동 차단은 **등록·번들·기동보다 먼저** 온다(#4006) — 뒤에 두면 막더라도 node-agent.env 가 이미 덮인 뒤다.
  //  daemon 일 때는 프로브조차 돌리지 않는다(상시화는 스스로 교체하므로 물어볼 이유가 없다).
  const dup = foregroundDuplicateBlock({ daemon, running: daemon ? null : nodeStatus().running });
  if (dup.block) die(dup.why, 3);
  const gw = gateway(), tok = token();
  if (!gw || !tok) die("로그인이 필요합니다 — `lively login` 먼저.", 2);
  // 노드 id — 직접 준 이름이 먼저, 없으면 호스트 이름(이름이 겹쳐 비켜 등록한 적이 있으면 그 이름. defaultNodeId 머리말).
  const hostSlug = slugHost();
  let nodeId = parsed.id || defaultNodeId({
    slug: hostSlug, gw,
    prevId: readEnvFile(NODE_ENV_FILE, "LIVELY_NODE_ID"),
    prevGw: readEnvFile(NODE_ENV_FILE, "LIVELY_GATEWAY_URL"),
  }, normGw);
  // tmux 필수 — 웹터미널·위탁 세션이 tmux 로 실행된다. 등록/설치 전에 확보한다(반쪽 상태 방지):
  //  있으면 그 절대경로, 없으면 패키지 매니저로 자동 설치 → 그래도 없으면 안내 후 종료. 절대경로라 데몬(최소 PATH)도 안전.
  const tmuxPath = await ensureTmux();
  // #2592 — 등록·번들·기동 **전에** 판정한다. 등록만 막으면 토큰이 이미 있는 재실행(데스크톱 앱의 [노드 시작],
  //  launchd 재기동)이 그대로 통과해 같은 상황이 다시 만들어진다.
  await assertNotGatewayBox(tmuxPath);

  // 1) 노드 토큰 — 로컬에 있으면 재사용, 없으면 등록(중복이면 회전).
  //  ★ 재사용은 **같은 게이트웨이·같은 노드 id 일 때만** 성립한다(#2161).
  //   노드 토큰은 그 게이트웨이의 `org_node.token_hash` 와 직접 매칭돼야 통과한다(src/node/store.ts authNodeToken)
  //   — 다른 게이트웨이(=다른 테넌트)에는 그 행이 아예 없으므로 조인이 영원히 비고, 노드는 /node/ws 에서
  //   말없이 끊긴다(실측 2026-08-27: 502 무한 재시도).
  //   종전 판정은 **'파일에 값이 있나' 하나뿐**이라 로그아웃하고 다른 게이트웨이로 로그인해도 옛 토큰을
  //   그대로 재사용했다(등록을 통째로 건너뛴다). 게다가 바로 아래에서 LIVELY_GATEWAY_URL 만 새 주소로
  //   덮어써, 파일이 **'새 게이트웨이 + 옛 테넌트 토큰'이라는 스스로 모순된 상태**로 굳었다.
  //   노드 id 가 바뀐 경우도 같다 — 그 토큰은 다른 노드의 것이다.
  let nodeTok = readEnvFile(NODE_ENV_FILE, "LIVELY_NODE_TOKEN");
  {
    const verdict = nodeTokenReuse({
      token: nodeTok,
      prevGw: readEnvFile(NODE_ENV_FILE, "LIVELY_GATEWAY_URL"),
      prevId: readEnvFile(NODE_ENV_FILE, "LIVELY_NODE_ID"),
      gw, nodeId,
    }, normGw);
    if (nodeTok && !verdict.reuse) {
      say(dim(`· ${verdict.why} — 옛 토큰은 여기서 쓸 수 없어 다시 등록합니다.`));
      nodeTok = "";
    }
  }
  if (!nodeTok) {
    say(dim(`· 노드 등록: ${nodeId}`));
    const register = (id) => api("/api/ui/nodes", { method: "POST", body: { id, name: nodeDisplayName() } });
    const rotate = (id) => api(`/api/ui/nodes/${encodeURIComponent(id)}/rotate`, { method: "POST", body: {} });
    // 두 오류를 **다 보여준다** — 회전 실패만 보이면 '왜 등록이 먼저 실패했는지'가 사라져, 진짜 원인(권한·주소·테넌트)을 못 짚는다.
    const bothFailed = (e1, e2) => die(`노드 등록/회전 실패 — 등록: ${e1.message} · 회전: ${e2.message}`, 1);
    let r = await register(nodeId).catch((e) => ({ __err: e }));
    if (r.__err) { // 이미 존재 → 토큰 회전으로 새 토큰 확보(본인 노드여야 통과)
      const e1 = r.__err;
      const takenMsg = `'${nodeId}' 는 다른 구성원이 이미 쓰는 노드 이름입니다 — 다른 이름을 주세요: lively node --id <이름>`;
      // ★ 회전하기 **전에** 그 이름의 주인을 본다(nodeOwnedByOther 머리말) — 관리자는 남의 노드도 회전이 통과해서,
      //  묻지 않고 회전하면 호스트 이름이 같은 다른 사람의 노드 열쇠를 가져온다.
      //  이름을 직접 줬으면(--id) 보지 않는다: 그 노드를 지목해 다시 앉히는 길이다(관리 화면의 `lively node --daemon --id …` 안내).
      let me = null, rows = [], others = false;
      if (!parsed.id && e1.status === 409) {
        // ⚠ 못 읽으면 **멈춘다**(회전하지 않는다) — 주인을 모르는 채 회전하면 관리자의 컴퓨터가 남의 노드 열쇠를 가져올 수 있다.
        //  다시 실행하면 되는 일이고(등록은 방금 응답했다), 잘못 회전한 것은 그 사람의 노드가 끊긴 뒤에야 드러난다.
        const ask = (path) => api(path).catch((e) => die(`'${nodeId}' 는 이미 등록된 노드 이름인데, 누구의 것인지 확인하지 못했습니다 — 잠시 뒤 다시 실행하세요. (${e.message})`, 1));
        me = await ask("/api/ui/me/profile");
        const listed = await ask("/api/ui/nodes");
        rows = Array.isArray(listed?.nodes) ? listed.nodes : [];
        others = nodeOwnedByOther(rows.find((n) => n?.id === nodeId), me?.id);
      }
      let e2 = null;
      if (!others) r = await rotate(nodeId).catch((e) => { e2 = e; return null; });
      if (others || e2) {
        if (e2 && !nodeIdTakenByOther(e1, e2)) bothFailed(e1, e2);
        // 같은 이름의 노드가 **다른 사람 것**이다(호스트 이름이 같은 컴퓨터) — collisionNodeId 머리말.
        //  이름을 직접 줬으면(--id) 바꿔 등록하지 않는다: 그 이름을 고른 사람에게 다른 이름을 고르라고 말한다.
        if (parsed.id) die(takenMsg, 1);
        const alt = collisionNodeId(hostSlug, me?.id);
        // 비킬 이름을 못 만들었다 — 회전이 거절된 길이면 두 오류를, 회전을 하지 않은 길이면 그 이름이 남의 것이라고 말한다.
        if (!alt || alt === nodeId) { if (e2) bothFailed(e1, e2); die(takenMsg, 1); }
        // 비킨 이름마저 남의 것이면(구성원 id 를 이름 규칙에 맞추며 글자가 바뀌거나 잘려 겹칠 수 있다) 여기서 멈춘다 — 그것도 회전하지 않는다.
        if (nodeOwnedByOther(rows.find((n) => n?.id === alt), me?.id)) die(`'${nodeId}' 와 '${alt}' 모두 다른 구성원이 이미 쓰는 노드 이름입니다 — 이름을 직접 주세요: lively node --id <이름>`, 1);
        say(dim(`· '${nodeId}' 는 다른 구성원의 컴퓨터가 이미 쓰는 이름입니다(호스트 이름이 같습니다) — '${alt}' 로 등록합니다.`));
        // 비킨 이름이 **이미 있으면**(409) 그건 내 것이다(앞선 실행이 등록했는데 로컬 기록이 사라진 경우 — 로그아웃 뒤 다시 로그인) → 회전으로 잇는다.
        //  그 밖의 등록 실패는 회전으로 넘기지 않고 그대로 말한다.
        r = await register(alt).catch((e3) => (e3.status === 409
          ? rotate(alt).catch((e4) => bothFailed(e3, e4))
          : die(`노드 등록 실패 — ${e3.message}`, 1)));
        nodeId = alt;
      }
    }
    nodeTok = r.token;
    // 응답에 토큰이 없으면 여기서 멈춘다 — 종전엔 `LIVELY_NODE_TOKEN=undefined` 가 0600 파일에 굳어,
    //  그 뒤 모든 재실행이 "토큰이 있다"고 판단해 등록을 건너뛰었다(스스로 낫지 않는 상태).
    if (!nodeTok || !String(nodeTok).startsWith("lvk_")) die(`노드 등록 응답에 토큰이 없습니다 — 게이트웨이(${normGw(gw)}) 응답을 확인하세요.`, 1);
    say(green(`✓ 노드 '${nodeId}' 등록됨`));
  }
  // 접속정보 env 파일(0600) — foreground 는 spawn env, 데몬은 이 파일을 읽는다.
  //  PATH: 데몬(launchd/systemd)은 사용자 로그인 셸을 안 거쳐 최소 PATH 다 → tmux 서버가 pane 안 harness(claude 등)를
  //   못 찾아 세션이 즉사한다(#869). 종전엔 "지금 PATH"를 그대로 구웠는데, **이 명령을 데스크톱 앱(GUI)이 몰면
  //   그 '지금'이 로그인 셸이 아니라 GUI 의 최소 PATH 다** — 실측(#1541 맥): 트레이 [노드 시작] 뒤 모든 pane 이
  //   `claude: command not found`. 그래서 로그인 셸에 PATH 를 물어(bakedNodePath) 현재 PATH 와 합쳐 굽는다.
  //   (TMUX_BIN 절대경로는 tmux 자체 해석용, PATH 는 그 tmux 서버가 띄우는 pane 의 명령 해석용 — 둘 다 필요.)
  //  #4931 — 노드 tmux 세대 스위치(LIVELY_MUX_PIN)는 **이 파일을 다시 써도 남아야 한다**(종전엔 통째로 다시 써서 사람이 넣은 줄이 사라졌다).
  //   이번 실행의 env 가 있으면 그것(`LIVELY_MUX_PIN=off lively node --daemon` 으로 끈다 — 기본은 auto), 없으면 파일에 있던 값.
  const muxPin = nodeMuxPinLine(process.env.LIVELY_MUX_PIN, readEnvFile(NODE_ENV_FILE, "LIVELY_MUX_PIN"));
  // 새 프로세스가 부팅 시점부터 전용 홈만 보게 한다. 로그인 셸과 systemd 모두 이 파일을 읽는다.
  const linkEnv = LINK ? {
    LIVELY_LINK_KEY: LINK, LIVELY_HOME: HOME, LIVELY_MACHINE_HOME: OS_HOME,
    LIVELY_PROFILES_ROOT: join(LIVELY, "profiles"),
    ...(WIN ? { LIVELY_PSMUX_SHA256: workspaceMux.exe } : {}),
  } : {};
  const quotePath = value => {
    // Node --env-file의 큰따옴표 안에서 Windows 경로의 역슬래시+n은 줄바꿈으로 변한다.
    const quote = WIN && value.includes("'") ? "`" : "'";
    if (/[\r\n]/.test(value) || value.includes(quote)) die("연결 경로에 사용할 수 없는 문자가 있습니다.", 2);
    return quote + value + quote;
  };
  const binding = Object.entries(linkEnv).map(([key, value]) => key + "=" + quotePath(value) + "\n").join("");
  const tmuxEnv = WIN && LINK ? quotePath(tmuxPath) : tmuxPath;
  writeLively("node-agent.env",
    `LIVELY_GATEWAY_URL=${gw}\nLIVELY_NODE_TOKEN=${nodeTok}\nLIVELY_NODE_ID=${nodeId}\nTMUX_BIN=${tmuxEnv}\nPATH=${bakedNodePath()}\n${muxPin}${binding}`, 0o600);

  // 2) 에이전트 번들 내려받기(멤버 pull) → ~/.lively/node-agent/
  say(dim("· 노드 에이전트 내려받는 중…"));
  mkdirSync(NODE_AGENT_DIR, { recursive: true });
  const res = await fetch(gw + "/api/ui/node-agent", { headers: { authorization: `Bearer ${tok}` } });
  if (!res.ok) die(`에이전트 번들 다운로드 실패 HTTP ${res.status}`, 1);
  const tgz = join(NODE_AGENT_DIR, "bundle.tgz");
  writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
  // ⚠ tar 는 절대경로 우선(#1510 §6) — 훅·데몬처럼 PATH 가 빈약한 컨텍스트에서 System32\tar.exe 를 못 찾는 사고가 있었다.
  try {
    if (WIN) execFileSync(tarBin(), ["-xzf", "bundle.tgz"], { cwd: NODE_AGENT_DIR, stdio: "ignore" });
    else execFileSync(tarBin(), ["-xzf", tgz, "-C", NODE_AGENT_DIR], { stdio: "ignore" });
  }
  catch (e) { die(`번들 해제 실패 — ${e.message}`, 1); }
  rmSync(tgz, { force: true });
  const agentJs = join(NODE_AGENT_DIR, "agent.mjs");
  if (!existsSync(agentJs)) die("번들에 agent.mjs 가 없습니다.", 1);
  // node-pty 네이티브(spawn-helper·*.node) 재서명(#869) — prebuilt 는 **linker-signed adhoc** 서명이라, 다른 맥으로
  //  복사되면 일부 macOS(Darwin 25.3+ 실측)에서 서명 검증 실패 → exec 시 segfault(=웹터미널 attach 불가·fd 폭주).
  //  로컬 머신용 adhoc 로 강제 재서명해 유효화한다(best-effort — codesign 없거나 실패해도 진행). 게이트웨이엔 무영향(노드 로컬만).
  if (process.platform === "darwin") {
    const nptyDir = join(NODE_AGENT_DIR, "node_modules", "node-pty", "prebuilds");
    for (const arch of ["darwin-arm64", "darwin-x64"]) {
      for (const bin of ["spawn-helper", "pty.node"]) {
        const p = join(nptyDir, arch, bin);
        if (existsSync(p)) { try { spawnSync("codesign", ["--force", "--sign", "-", p], { stdio: "ignore" }); } catch { /* codesign 없음 등 — 무시 */ } }
      }
    }
  }

  // 3) 실행 — 데몬(상시화) 또는 foreground.
  if (LINK && !readFileSync(agentJs, "utf8").includes(WIN ? "workspace-isolation-win-v1" : "workspace-isolation-v1"))
    die("이 워크스페이스의 서버를 먼저 업데이트해 주세요. 기존 연결은 유지됩니다.", 2);
  if (daemon) return nodeInstallDaemon(agentJs, nodeId);
  say(green(`✓ 노드 '${nodeId}' 연결 — 웹 터미널 탭의 '실행 위치'에서 이 노드를 고르세요. (Ctrl-C 로 종료)`));
  const child = spawn(process.execPath, [agentJs], {
    stdio: "inherit",
    env: { ...process.env, ...linkEnv, LIVELY_GATEWAY_URL: gw, LIVELY_NODE_TOKEN: nodeTok, LIVELY_NODE_ID: nodeId, TMUX_BIN: tmuxPath,
      //  #4931 — 포그라운드는 env 파일을 안 읽으므로 세대 스위치를 여기서도 넘긴다(데몬과 같은 값).
      ...(muxPin ? { LIVELY_MUX_PIN: muxPin.slice("LIVELY_MUX_PIN=".length).trim() } : {}) },
  });
  child.on("exit", (code, sig) => process.exit(sig ? 1 : (code ?? 0)));
}

// 상시화 — install.sh 의 데몬 등록을 번들 기반으로 포팅(node ~/.lively/node-agent/agent.mjs).
function nodeInstallDaemon(agentJs, nodeId) {
  mkdirSync(join(LIVELY, "logs"), { recursive: true });
  const nodeBin = process.execPath;
  const runCmd = `set -a; . '${NODE_ENV_FILE}'; exec '${nodeBin}' '${agentJs}'`;
  if (process.platform === "darwin") {
    mkdirSync(join(OS_HOME, "Library", "LaunchAgents"), { recursive: true });
    const uid = process.getuid();
    spawnSync("launchctl", ["bootout", `gui/${uid}`, PLIST_PATH], { stdio: "ignore" });
    writeFileSync(PLIST_PATH, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>-lc</string><string>${runCmd.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${NODE_LOG}</string>
  <key>StandardErrorPath</key><string>${NODE_LOG}</string>
</dict></plist>\n`);
    const r = spawnSync("launchctl", ["bootstrap", `gui/${uid}`, PLIST_PATH], { stdio: "inherit" });
    if (r.status !== 0) die("LaunchAgent 등록 실패 — launchctl bootstrap", 1);
    say(green(`✅ 노드 '${nodeId}' 상시화(LaunchAgent) — 부팅·로그인마다 자동 연결`));
    say(dim(`   중지: lively node stop   ·   로그: ${logTailHint(NODE_LOG)}`));
    for (const line of sleepHintLines()) say(dim(line));   // #1849
    return;
  }
  if (process.platform === "linux") {
    if (!existsSync("/run/systemd/system")) { // WSL2 등 systemd 미활성 → nohup
      spawnSync("pkill", ["-f", agentPattern()], { stdio: "ignore" });
      spawn("bash", ["-lc", `nohup bash -lc "${runCmd}" >> '${NODE_LOG}' 2>&1 &`], { detached: true, stdio: "ignore" }).unref();
      say(green(`✅ 노드 '${nodeId}' 기동(systemd 미활성 → nohup)`));
      say(dim("   상시화: /etc/wsl.conf 에 [boot] systemd=true 추가 후 'wsl --shutdown' → 재실행"));
      return;
    }
    mkdirSync(join(OS_HOME, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(SYSTEMD_UNIT, `[Unit]
Description=Lively node agent (#869)
After=network-online.target

[Service]
Type=simple
EnvironmentFile=${NODE_ENV_FILE}
ExecStart=${nodeBin} ${agentJs}
Restart=always
RestartSec=3
StandardOutput=append:${NODE_LOG}
StandardError=append:${NODE_LOG}

[Install]
WantedBy=default.target\n`);
    spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
    const r = spawnSync("systemctl", ["--user", "enable", "--now", UNIT], { stdio: "inherit" });
    if (r.status !== 0) die("systemd 등록 실패 — systemctl --user enable --now", 1);
    // linger 활성화(#869) — 이게 없으면 systemd --user 가 로그인 세션에 묶여 **세션 종료 시 데몬이 죽는다**(실측: SSH 닫힐
    //  때마다 정지). 상시화(부팅·로그아웃 후 유지)의 필수 조건. 자기 linger 는 polkit 로 sudo 없이 되기도, 안 되면 sudo 폴백.
    let linger = spawnSync("loginctl", ["enable-linger"], { stdio: "ignore" }).status === 0;
    if (!linger) linger = spawnSync("sudo", ["-n", "loginctl", "enable-linger", process.env.USER || ""], { stdio: "ignore" }).status === 0;
    say(green(`✅ 노드 '${nodeId}' 상시화(systemd --user${linger ? " + linger" : ""})`));
    if (!linger) say(yellow("   ⚠ linger 활성화 실패 — 로그아웃 후 데몬이 멈출 수 있습니다. 수동: sudo loginctl enable-linger $USER"));
    say(dim("   중지: lively node stop"));
    return;
  }
  if (WIN) {
    // 작업 스케줄러 = Windows 의 LaunchAgent/systemd 대응물. XML 로 등록하는 이유는 `schtasks /Create` 의
    //  플래그로는 **재시작 정책·실행시간 무제한**을 못 주기 때문이다(그 둘이 '죽지 않는다'의 실체다).
    // 접속정보는 --env-file 로 넣는다(토큰이 명령줄에 안 실린다). 그건 Node 20.6+ 기능이라, 그 미만이면
    //  데몬이 게이트웨이 주소·토큰을 못 읽어 **조용히 오프라인**이 된다. '있는지'가 아니라 '되는지'로 판정하고
    //  무엇을 해야 하는지까지 말한다(#1087 의 규율 — 판정 실패를 결론으로 단정하지 않는다).
    const [nmaj, nmin] = process.versions.node.split(".").map(Number);
    if (nmaj < 20 || (nmaj === 20 && nmin < 6)) {
      die(`지금 Node(${process.versions.node})는 --env-file 을 지원하지 않습니다(20.6+ 필요) — 데몬이 접속정보를 못 읽습니다.\n` +
        "  `lively update` 로 런타임을 최신화한 뒤 `lively node --daemon` 을 다시 실행하세요.", 2);
    }
    mkdirSync(LIVELY, { recursive: true });
    // 런처(.cmd) — 스케줄러는 이것만 실행한다. 재시작 루프가 여기 있다(위 winRunnerCmd 주석 참조).
    const runnerCmd = join(LIVELY, "node-agent-run.cmd");
    writeFileSync(runnerCmd, winRunnerCmd({ nodeBin, agentJs, envFile: NODE_ENV_FILE, logFile: NODE_LOG }));
    const xmlPath = join(LIVELY, "node-agent-task.xml");
    const xml = winTaskXml({ runnerCmd, userId: winUserId() });
    // ⚠ schtasks /XML 은 UTF-16(BOM 포함)을 기대한다. UTF-8 로 쓰면 한글 설명이 깨지고 파싱이 실패할 수 있다.
    writeFileSync(xmlPath, "\ufeff" + xml, "utf16le");
    // 예약 작업 삭제만으로 이미 실행 중인 런처와 에이전트가 끝나지 않는다.
    spawnSync("schtasks", ["/End", "/TN", WIN_TASK_NAME], { stdio: "ignore" });
    spawnSync("schtasks", ["/Delete", "/TN", WIN_TASK_NAME, "/F"], { stdio: "ignore" });   // 재등록 안전(멱등)
    // stdio:"pipe" — 실패했을 때 **schtasks 가 뭐라 했는지**가 폴백 여부 판단의 근거다(그냥 버리면 진단이 사라진다).
    // encoding 을 주지 않는다(Buffer 로 받는다) — 한국어 Windows 의 schtasks 는 cp949 를 뱉어 utf8 강제 디코드가 글자를 깨뜨린다.
    const r = spawnSync("schtasks", ["/Create", "/TN", WIN_TASK_NAME, "/XML", xmlPath], {});
    if (r.status === 0) {
      // 시작프로그램에서 예약 작업으로 전환할 때도 이 연결에 해당하는 런처만 정리한다.
      rmSync(join(winStartupDir(), WIN_STARTUP_VBS), { force: true });
      winKillAgentProcs();

      const since = Date.now();                                                            // 기동 **전** 시각 — 이후의 연결만 우리 것으로 센다
      spawnSync("schtasks", ["/Run", "/TN", WIN_TASK_NAME], { stdio: "ignore" });          // 재로그인 기다리지 않고 지금 기동
      say(green(`✅ 노드 '${nodeId}' 상시화(작업 스케줄러) — 로그인마다 자동 연결·죽으면 1분 뒤 재기동`));
      say(dim(`   중지: lively node stop   ·   로그: ${logTailHint(NODE_LOG)}`));
      for (const line of sleepHintLines()) say(dim(line));   // #1849
      reportAgentAlive(since);
      return;
    }
    // ── 폴백: 작업 스케줄러를 **못 쓰는 계정**이 있다(실측 #1541, 일반 사용자 PC). ──
    //  비관리자 + 그룹정책이면 `schtasks /Create` 가 가장 단순한 ONLOGON 작업조차 "액세스가 거부되었습니다" 로
    //  거절한다(트리거 종류·S4U 문제가 아니다 — 등록 권한 자체가 없다). 여기서 die 하면 사용자는
    //  "노트북을 노드로 쓴다" 는 이 기능의 본체를 통째로 못 쓴다. 그건 우리 사정이지 사용자 잘못이 아니다.
    //  시작프로그램 폴더는 **자기 프로필에 파일 하나 쓰는 것**이라 권한상승도 정책도 타지 않는다.
    //  잃는 것은 '로그인 전 기동' 하나뿐 — 어차피 그건 관리자 권한이 필요하고, 사용자 홈·자격으로 도는
    //  노드에겐 로그인 전 실행이 의미도 없다. 재시작 보장은 런처(.cmd)의 루프가 그대로 진다.
    say(yellow(`⚠ 작업 스케줄러 등록이 거부됐습니다 — 시작프로그램 방식으로 대체합니다.`));
    const denied = (decodeConsoleText(r.stderr).trim() || decodeConsoleText(r.stdout).trim());
    if (denied) say(dim(`   (schtasks: ${denied.split(/\r?\n/)[0]})`));
    const vbsPath = join(winStartupDir(), WIN_STARTUP_VBS);
    try {
      mkdirSync(dirname(vbsPath), { recursive: true });
      // ⚠ UTF-16LE+BOM — BOM 이 없으면 wscript 가 ANSI 로 읽어 **한글 사용자명 경로**(C:\Users\상민\…)가 깨진다.
      writeFileSync(vbsPath, "\ufeff" + winStartupVbs({ runnerCmd }), "utf16le");
    } catch (e) {
      die(`상시화 실패 — 작업 스케줄러도 시작프로그램도 쓸 수 없습니다: ${e?.message || e}\n` +
        "  관리자 PowerShell 에서 `lively node --daemon` 을 실행하거나, `lively node` 로 창을 띄워두고 쓰세요.", 1);
    }
    winKillAgentProcs();                                                                   // 재등록 멱등 — 옛 인스턴스 회수
    // 못 죽인 옛 인스턴스가 있으면 **말하고** 계속한다(새 인스턴스는 띄운다 — 게이트웨이엔 새 것이 붙는다). 좀비는 재부팅
    //  또는 관리자 PowerShell 의 `lively node stop` 으로 걷는다. 조용히 넘어가면 프로세스가 둘인 이유를 아무도 모른다.
    { const residual = winResidualAgentProcs(); if (residual.pids.length) say(yellow(stopResidualNote(residual))); }
    const since = Date.now();                                                              // 기동 **전** 시각 — 이후의 연결만 우리 것으로 센다
    // 지금 기동 — 로그인 때와 **같은 경로**로 띄운다(다르게 띄우면 여기선 되고 재부팅 후 안 되는 걸 못 잡는다).
    const started = spawnSync("wscript", [vbsPath], { stdio: "ignore", timeout: 15_000 }).status === 0;
    if (!started) {
      // WSH(Windows Script Host)가 정책으로 꺼진 환경 — 지금 기동만 직접 하고, 자동시작은 아래에서 경고한다.
      spawn(process.env.COMSPEC || "cmd.exe", ["/c", runnerCmd], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    }
    say(green(`✅ 노드 '${nodeId}' 상시화(시작프로그램) — 로그인마다 자동 연결·죽으면 5초 뒤 재기동`));
    for (const line of sleepHintLines()) say(dim(line));   // #1849
    if (!started) say(yellow("   ⚠ WSH 가 꺼져 있어 로그인 시 자동 시작이 안 될 수 있습니다 — 재부팅 후 `lively status` 로 확인하세요."));
    say(dim("   로그인 전에는 돌지 않습니다(그 기능은 관리자 권한 필요 — 관리자 PowerShell 에서 다시 실행하면 승격됩니다)."));
    say(dim(`   중지: lively node stop   ·   로그: ${logTailHint(NODE_LOG)}`));
    reportAgentAlive(since);
    return;
  }
  die(`미지원 OS: ${process.platform}`, 1);
}

// 현재 사용자 — 작업 스케줄러의 트리거·주체는 **해석 가능한** 계정명을 요구한다(DOMAIN\user 또는 MACHINE\user).
//  ⚠ USERDOMAIN 을 믿으면 안 된다(실측, #1541): 워크그룹 머신의 일부 로그온 경로(OpenSSH 등)에서 그 값이
//   `WORKGROUP` 으로 들어오는데, 그건 계정 도메인이 아니라 워크그룹 이름이라 SID 로 해석되지 않는다 →
//   `schtasks /Create` 가 "No mapping between account names and security IDs was done" 으로 **등록 자체를 거부**한다.
//   도메인 미가입 머신에서 로컬 계정의 도메인은 **컴퓨터명**이고, `whoami` 가 그걸 정확히 준다.
export function resolveWinUserId({ whoami = "", computerName = "", userName = "", userDomain = "" } = {}) {
  const w = String(whoami).trim();
  if (w.includes("\\")) return w;                                   // 1순위: whoami (machine\user 또는 domain\user)
  if (computerName && userName) return `${computerName}\\${userName}`; // 2순위: 컴퓨터명 조합
  // 3순위: USERDOMAIN — 단, 해석 불가로 알려진 값(WORKGROUP)은 쓰지 않는다. 그럴 바엔 사용자명만 넘겨
  //  스케줄러가 현재 컨텍스트로 해석하게 두는 편이 낫다(등록 거부보다 낫다).
  if (userDomain && userDomain.toUpperCase() !== "WORKGROUP" && userName) return `${userDomain}\\${userName}`;
  return userName || "";
}
function winUserId() {
  let whoami = "";
  try { whoami = execFileSync("whoami", { encoding: "utf8" }); } catch { /* 폴백 경로로 */ }
  return resolveWinUserId({
    whoami,
    computerName: process.env.COMPUTERNAME || "",
    userName: process.env.USERNAME || "",
    userDomain: process.env.USERDOMAIN || "",
  });
}

// ── 잠자기(#1849) ──────────────────────────────────────────────────────────────
//  노드는 "항상 붙어 있어야 원격 세션이 열리는 머신" 인데, 노트북은 전원이 꽂혀 있어도 유휴 잠자기에 들어가
//  링크가 끊긴다(실측 `haruui-macbookair`: 1시간에 한 번, 60초씩만 연결). 에이전트가 프로세스 수명 동안
//  자동 억제를 걸지만(src/node/keep-awake.ts) **뚜껑 닫기·배터리·modern standby 는 못 막는다** —
//  그 구멍은 사람이 한 번 결정해야 하고, 그러려면 먼저 **알아야** 한다. 그래서 상시화 직후 말한다.
//  ⚠ 순수함수로 뺀다(#1510 §5) — Windows 분기는 mac/linux CI 에서 한 번도 안 돈다.
/** 상시화 직후 띄울 잠자기 안내(플랫폼별). 아무 말도 필요 없으면 빈 배열. */
export function sleepHintLines(platform = process.platform) {
  if (platform === "darwin") {
    return [
      "이 맥이 잠들면 노드 연결이 끊겨 세션을 열 수 없습니다.",
      "  · 전원 연결 상태에서는 라이블리가 자동으로 잠자기를 막습니다(화면은 꺼집니다).",
      "  · 다만 **뚜껑을 닫으면** 막을 수 없습니다 — 뚜껑을 열어 두시거나, 닫고 쓰시려면:",
      "      lively node keepawake            (내부적으로 sudo pmset -a disablesleep 1)",
    ];
  }
  if (platform === "win32") {
    return [
      "이 PC 가 절전에 들어가면 노드 연결이 끊겨 세션을 열 수 없습니다.",
      "  · 전원 연결 상태에서는 라이블리가 자동으로 절전을 막습니다(화면은 꺼집니다).",
      "  · 최신 대기(modern standby) 기기에서는 막히지 않을 수 있습니다 — 그럴 땐:",
      "      lively node keepawake            (내부적으로 powercfg /change standby-timeout-ac 0)",
    ];
  }
  return [];
}

/**
 * `lively node keepawake [off]` 가 실제로 실행할 명령(순수 — 테스트 seam).
 *  ⚠ 이건 **시스템 전역 설정을 바꾼다**(에이전트의 프로세스 수명 억제와 다르다) → 사람이 명시적으로 부를 때만.
 *   그래서 권한 상승이 필요하고, 그 사실을 needsAdmin 으로 드러내 호출부가 미리 말하게 한다.
 */
export function forceAwakeArgv(platform = process.platform, on = true) {
  if (platform === "darwin") {
    // pmset -a = 전원원 전체(배터리·어댑터·UPS). disablesleep 1 이면 뚜껑을 닫아도 자지 않는다.
    return { cmd: "sudo", args: ["pmset", "-a", "disablesleep", on ? "1" : "0"], needsAdmin: true };
  }
  if (platform === "win32") {
    // standby-timeout-ac 0 = "전원 연결 시 절전 안 함". 배터리(-dc)는 건드리지 않는다 — 계약 ③ 과 같은 취지.
    return { cmd: "powercfg", args: ["/change", "standby-timeout-ac", on ? "0" : "30"], needsAdmin: true };
  }
  return null;
}

/**
 * `lively node keepawake [off]` — **시스템 잠자기 자체를 끈다**(전역 설정 변경, 권한 1회).
 *
 *  에이전트의 자동 억제(프로세스 수명 한정·권한 불요)로 못 막는 구멍 — 맥 뚜껑 닫기, 윈도우 modern standby —
 *  을 사람이 명시적으로 닫는 경로다. 되돌리기: `lively node keepawake off`.
 *  ⚠ 무엇을 바꾸는지 **먼저 보여주고** 실행한다. 남의 PC 전원 설정을 말없이 바꾸는 건 우리가 할 일이 아니다.
 */
function nodeKeepAwake(rest) {
  const on = !(rest[0] === "off");
  const plan = forceAwakeArgv(process.platform, on);
  if (!plan) die(`이 운영체제(${process.platform})에서는 지원하지 않습니다.`, 2);
  say(`${on ? "잠자기를 끕니다" : "잠자기 설정을 되돌립니다"} — 다음 명령을 실행합니다:`);
  say(dim(`  $ ${plan.cmd} ${plan.args.join(" ")}`));
  if (plan.needsAdmin) say(dim("  (관리자 권한이 필요합니다 — 암호나 UAC 창이 뜰 수 있습니다.)"));
  const r = spawnSync(plan.cmd, plan.args, { stdio: "inherit" });
  if (r.status !== 0) {
    // 실패를 성공처럼 말하지 않는다 — 무엇이 막혔고 무엇을 하면 되는지까지.
    if (process.platform === "win32") {
      die("실패했습니다 — 관리자 PowerShell 에서 다시 실행해 주세요:\n" +
        `  ${plan.cmd} ${plan.args.join(" ")}`, 1);
    }
    die(`실패했습니다 — 직접 실행해 보세요: ${plan.cmd} ${plan.args.join(" ")}`, 1);
  }
  say(green(on ? "✅ 이제 이 컴퓨터는 (뚜껑을 닫아도) 자지 않습니다." : "✅ 잠자기 설정을 되돌렸습니다."));
  if (on) say(dim("   되돌리기: lively node keepawake off"));
}

// 데몬 런처(.cmd) — 작업 스케줄러는 이 파일 하나만 실행한다.
//  ⚠ 왜 XML 에 명령을 인라인하지 않나:
//   ① cmd 의 중첩 인용 규칙이 XML 이스케이프와 겹쳐 아주 깨지기 쉽다(디버깅도 어렵다)
//   ② 사람이 이 파일을 열어 무엇이 도는지 바로 볼 수 있다(진단 표면)
//   ③ **재시작 루프를 여기 둘 수 있다** ← 이게 핵심이다.
//  작업 스케줄러의 RestartOnFailure 는 '작업이 실패로 끝났을 때'에 걸리는데, 실측(#1541 e2e)에서
//  프로세스를 강제 종료해도 3분 동안 되살아나지 않았다. launchd KeepAlive · systemd Restart=always 와
//  같은 보장을 얻으려면 **런처가 직접 되살려야** 한다. 트리거의 1분 Repetition 은 그 위의 2중 안전망이다
//  (런처 자체가 죽어도 1분 안에 스케줄러가 다시 띄운다 — MultipleInstancesPolicy=IgnoreNew 라 중복은 안 생긴다).
//  ⚠ 본문은 **ASCII 로만** 쓴다 — .cmd 는 콘솔 코드페이지(한국어 윈도우면 cp949)로 읽혀 한글 주석이 깨진다.
//   (디스크 .ps1 은 BOM 이 필요하지만 .cmd 에 BOM 을 넣으면 첫 줄이 깨진다 — 파일 종류마다 규칙이 다르다.)
export function winRunnerCmd({ nodeBin, agentJs, envFile, logFile }) {
  return [
    "@echo off",
    "rem Lively node agent launcher - generated by `lively node --daemon`. Do not edit.",
    "rem Restarts the agent if it dies. To stop: `lively node stop`.",
    "setlocal DisableDelayedExpansion",
    "chcp 65001 > nul",
    // Node --env-file보다 부모 환경이 우선한다. 시작프로그램도 예약 작업과 같은 파일을 읽게 한다.
    "for %%V in (LIVELY_NODE_ID LIVELY_NODE_TOKEN LIVELY_GATEWAY_URL LIVELY_LINK_KEY LIVELY_HOME LIVELY_MACHINE_HOME LIVELY_PROFILES_ROOT LIVELY_PSMUX_SHA256 TMUX_BIN PSMUX_DATA_DIR) do set %%V=",
    ":loop",
    `"${nodeBin}" --env-file="${envFile}" "${agentJs}" >> "${logFile}" 2>&1`,
    "timeout /t 5 /nobreak > nul",
    "goto loop",
    "",
  ].join("\r\n");
}

// Windows 상시화 정의(작업 스케줄러 XML).
//  ⚠ 순수함수로 뺀다(#1510 §5) — 이 XML 은 mac/linux CI 에서 한 번도 만들어지지 않으므로, 계약(아래 4가지)을
//   테스트로 직접 못박는다. 실행 커버리지가 0인 표면은 '생김새'라도 고정해야 조용히 썩지 않는다.
//   ① Boot + Logon 트리거 = 부팅 직후·로그인마다 기동 → 'PC 재시작 시 자동 시작'
//   ② RestartOnFailure    = 죽으면 1분 뒤 재기동(launchd KeepAlive · systemd Restart=always 의 대응물)
//   ③ ExecutionTimeLimit 0= 기본 3일 제한 해제(상시 데몬은 끝나면 안 된다)
//   ④ S4U + LeastPrivilege= **그 사용자 신원으로, 비밀번호 저장 없이, 권한상승 없이** 실행.
//        ⚠ InteractiveToken 이 아닌 이유(실측 #1541): 그건 **대화형 로그온 세션이 있어야만** 실행된다.
//         원격/무인 박스(로그인 안 한 PC, 서버, SSH 관리)에선 트리거가 걸려도 `Last Result 267011`
//         (한 번도 실행되지 않음) 로 조용히 안 돈다 — 상시성이 무너지고, 무엇보다 **검증할 수 없다**.
//         S4U 는 같은 사용자 컨텍스트(홈·하네스 자격 그대로)를 유지하면서 로그온 세션을 요구하지 않는다.
//         SYSTEM 서비스와는 다르다 — SYSTEM 으로 올리면 노드가 띄우는 세션이 남의 신원을 쓰게 된다.
export function winTaskXml({ runnerCmd, userId }) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inner = `"${runnerCmd}"`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Lively node agent — 이 PC 를 라이블리 노드로 연결(웹터미널 세션·위탁 워커).</Description>
    <URI>\\${esc(WIN_TASK_NAME)}</URI>
  </RegistrationInfo>
  <Triggers>
    <BootTrigger>
      <Enabled>true</Enabled>
      <Repetition>
        <Interval>PT1M</Interval>
        <Duration>P3650D</Duration>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
    </BootTrigger>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${esc(userId)}</UserId>
      <Repetition>
        <Interval>PT1M</Interval>
        <Duration>P3650D</Duration>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${esc(userId)}</UserId>
      <LogonType>S4U</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>cmd.exe</Command>
      <Arguments>/c ${esc(inner)}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

// ── 기동 확인 — '등록했다' 와 '돌고 있다' 는 다르다 (#1541 실측). ─────────────────────────────
// 왜 필요했나: 시작프로그램 폴백이 등록에 성공해 `✅ 상시화` 를 찍었는데, 에이전트는 **한 번도 붙지 않았다**.
//  사용자는 초록 체크를 보고 끝났다고 믿었고, 노드는 관리탭에서 오프라인이었다. 등록 성공을 기동 성공이라고
//  말한 것 — 그게 거짓말이다. 여기서 실제로 떴는지 보고, 안 떴으면 **로그 꼬리까지 붙여** 사실대로 말한다.
//  ⚠ '못 쟀다(null)' 와 '안 돈다(false)' 를 구분한다 — 프로브를 못 돌린 걸 실패로 단정하지 않는다(#1087).

/** 동기 sleep — nodeInstallDaemon 이 동기 흐름이라(설치 순서가 곧 안전성이다) await 를 끼울 수 없다. */
function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { spawnSync(WIN ? "powershell" : "sh", WIN ? ["-NoProfile", "-Command", `Start-Sleep -Milliseconds ${ms}`] : ["-c", `sleep ${ms / 1000}`], { stdio: "ignore" }); }
}

/** 로그 꼬리 n줄 — 실패했을 때 "로그를 보세요" 대신 **로그를 보여준다**(그 한 번의 왕복이 사람의 하루를 먹는다). */
export function tailLines(text, n = 12) {
  return String(text || "").split(/\r?\n/).filter((l) => l.trim()).slice(-n);
}

/** 로그에서 **마지막으로 게이트웨이에 붙은 시각**(epoch ms) — 없으면 null. 순수.
 *  ⚠ 프로세스 존재로 판정하면 안 된다: 런처가 5초마다 되살리므로 **크래시 루프도 '실행 중'으로 보인다**.
 *   우리가 확인해야 하는 건 "떴다" 가 아니라 "붙었다" 다 — 그게 사용자가 관리탭에서 보는 축(online)이다.
 *   에이전트는 pino 로 한 줄 JSON 을 남긴다: {"level":30,"time":<ms>,...,"msg":"게이트웨이 연결됨"} */
export function lastConnectedAt(logText, marker = "게이트웨이 연결됨") {
  let t = null;
  for (const line of String(logText || "").split(/\r?\n/)) {
    if (!line.includes(marker)) continue;
    const m = line.match(/"time":(\d{10,})/);
    if (m) t = Number(m[1]);            // 마지막 것이 이긴다(로그는 append 라 뒤가 최신)
  }
  return t;
}

/** 기동 확인 후 **사실대로** 보고 — 초록 체크를 이미 찍었으니, 아니면 그 자리에서 취소한다. */
function reportAgentAlive(since = Date.now(), waitMs = 12_000, stepMs = 2_000) {
  const readLog = () => { try { return readFileSync(NODE_LOG, "utf8"); } catch { return ""; } };
  let log = "";
  for (let waited = 0; ; waited += stepMs) {
    log = readLog();
    const at = lastConnectedAt(log);
    if (at !== null && at >= since) { say(green("   ✓ 게이트웨이 연결 확인 — 지금 온라인입니다.")); return true; }
    if (waited >= waitMs) break;
    sleepSync(stepMs);
  }
  // 안 붙었다. 프로세스라도 살아 있나로 원인을 갈라준다(안 뜬 것 ≠ 떴는데 못 붙은 것 — 할 일이 다르다).
  const running = nodeStatus().running;
  say(yellow(`   ✗ 등록은 됐지만 ${Math.round(waitMs / 1000)}초 안에 게이트웨이에 붙지 않았습니다.`));
  say(dim(running === true ? "     (에이전트 프로세스는 있습니다 — 연결/인증 단계에서 막혔거나 크래시 루프입니다)"
    : running === false ? "     (에이전트 프로세스가 없습니다 — 런처가 즉시 죽었습니다)"
      : "     (프로세스 실행 여부는 확인하지 못했습니다)"));
  const tail = tailLines(log);
  if (tail.length) { say(dim("   ── 로그 꼬리 ──")); for (const l of tail) say(dim(`   ${l}`)); }
  else say(dim(`   로그가 비어 있습니다(${NODE_LOG}) — 런처 자체가 실행되지 않았습니다.`));
  say(dim("   당장 쓰려면: `lively node` (창을 열어둔 채 foreground 실행)"));
  return false;
}

// ── Windows 폴백 상시화(시작프로그램) — 작업 스케줄러를 못 쓰는 계정용(#1541 실측). ────────────
// 스케줄러 대비 잃는 것은 **로그인 전 기동** 하나뿐이다. 그건 관리자 권한이 필요하고, 사용자 홈·자격으로
//  도는 노드에겐 의미도 없다. 재시작 보장(런처 .cmd 의 루프)과 신원(그 사용자)은 그대로 유지된다.

/** 시작프로그램 폴더 — %APPDATA% 우선(로밍 프로필·리디렉션된 홈을 존중), 없으면 표준 경로로 파생. 순수.
 *  ⚠ pwin.join — muxCandidates 와 같은 이유다. mac/linux CI 에서 이 함수를 검증할 때 posix 구분자가 섞이면
 *   테스트가 '실제로 나가는 경로' 를 못 본다(Windows 분기는 CI 에서 한 번도 실행되지 않는다). */
export function winStartupDir(env = process.env, home = HOME) {
  const appData = env.APPDATA || pwin.join(home, "AppData", "Roaming");
  return pwin.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
}

/** 시작프로그램 런처(.vbs) — 런처 .cmd 를 **콘솔 창 없이** 띄운다. 순수.
 *  ⚠ .cmd 를 시작프로그램에 그대로 두면 로그인마다 검은 창이 뜨고, 사용자가 그 창을 닫으면 노드가 죽는다.
 *   Run 의 인자: (명령, 창모드 0=숨김, 대기여부 False=즉시 반환).
 *  ⚠ 본문은 ASCII 로만 — 경로만 유니코드일 수 있고, 그래서 파일은 UTF-16LE+BOM 으로 쓴다(한글 사용자명). */
export function winStartupVbs({ runnerCmd }) {
  const q = String(runnerCmd).replace(/"/g, '""');   // VBS 문자열 리터럴의 " 는 "" 로 이스케이프
  return [
    "' Lively node agent autostart - generated by `lively node --daemon`. Do not edit.",
    "' Registered here because Task Scheduler registration was denied for this account.",
    "' To stop: `lively node stop`",
    `CreateObject("WScript.Shell").Run """${q}""", 0, False`,
    "",
  ].join("\r\n");
}

// 상태 확인·재등록·해제는 같은 절대 경로 인자만 고른다. 공백, 작은따옴표, [ ]도 경로의 일부다.
function winAgentFilter(name) {
  const file = {
    "cmd.exe": pwin.join(LIVELY, "node-agent-run.cmd"),
    "wscript.exe": pwin.join(winStartupDir(), WIN_STARTUP_VBS),
    "node.exe": pwin.join(NODE_AGENT_DIR, "agent.mjs"),
  }[name];
  return "($_.Name -eq '" + name + "' -and $_.CommandLine -match ('(?:^|[\\s\\x22])' + " +
    "[regex]::Escape('" + file.replaceAll("'", "''") + "') + '(?=$|[\\s\\x22])'))";
}

const winAgentNames = ["cmd.exe", "wscript.exe", "node.exe"];
const winAgentQuery = names => "Get-CimInstance Win32_Process | Where-Object { " +
  names.map(winAgentFilter).join(" -or ") + " }";

function winKillAgentProcs() {
  // 다시 시작시키는 런처를 먼저 중지한다.
  for (const name of winAgentNames) spawnSync("powershell", ["-NoProfile", "-Command",
    winAgentQuery([name]) + " | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
    { stdio: "ignore" });
}

/**
 * 죽인 **뒤에 다시 센다** — Stop-Process 는 못 죽여도 조용하다(-ErrorAction SilentlyContinue, 게다가 stdio ignore).
 *  ★ 실측(2026-08-18, hammurabi): 앱에서 '노드 정지' → "✅ 노드 데몬 해제" 를 찍고 끝났는데 프로세스는 그대로 살아
 *  화면이 계속 "실행 중" 이었다(게이트웨이엔 이미 몇 시간째 오프라인인 좀비). 일반 권한 프로세스는 **관리자 권한으로 시작된**
 *  같은 사용자의 프로세스를 종료할 수 없다(무결성 수준) — 세는 건 WMI 가 대신 해 줘서 보이는데, 죽이는 건 안 된다.
 *  '했다' 고 말하고 안 됐으면 사람이 할 일(관리자 PowerShell 에서 다시)을 알 길이 없다 → 남은 프로세스를 PID 로 보고한다.
 * @returns {{pids:number[], detail:string}} 남은 우리 프로세스(없으면 pids=[])
 */
export function winResidualAgentProcs(runProbe = winResidualProbe) {
  const raw = runProbe();
  const rows = parseResidualProbe(raw);
  return { pids: rows.map((r) => r.pid), detail: rows.map((r) => `PID ${r.pid}${r.session != null ? ` (세션 ${r.session})` : ""} ${r.name}`).join(", ") };
}
/** 남은 프로세스 나열 — 이름·PID·세션. 순수 파서와 갈라 두어 표로 못박는다(Windows 분기는 CI 에서 안 돈다). */
function winResidualProbe() {
  const r = spawnSync("powershell", ["-NoProfile", "-Command",
    winAgentQuery(winAgentNames) + " | " +
    "ForEach-Object { \"$($_.ProcessId)`t$($_.SessionId)`t$($_.Name)\" }"], { encoding: "utf8", timeout: 8000 });
  return r.error ? "" : String(r.stdout || "");
}
/** `pid<TAB>session<TAB>name` 줄들 → 배열. 빈 출력·쓰레기 줄은 버린다. */
export function parseResidualProbe(stdout) {
  const out = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const [pid, session, name] = line.trim().split("\t");
    const p = Number(pid);
    if (!Number.isFinite(p) || p <= 0) continue;
    out.push({ pid: p, session: Number.isFinite(Number(session)) && session !== "" ? Number(session) : null, name: (name || "").trim() });
  }
  return out;
}
/** 정지 뒤 남은 프로세스에 대한 사람용 문구(순수). 없으면 "" */
export function stopResidualNote(residual) {
  const r = residual || { pids: [] };
  if (!r.pids || !r.pids.length) return "";
  return `⚠ 노드 프로세스 ${r.pids.length}개가 아직 살아 있습니다(${r.detail}) — 관리자 권한으로 시작됐거나 다른 로그온 세션의 것이라 이 권한으로는 종료할 수 없습니다.\n` +
    "  관리자 PowerShell 에서 `lively node stop` 을 실행한 뒤, 일반 PowerShell(또는 앱)에서 다시 시작하세요.";
}

// ── 노드 상태 (#1541 T4) ────────────────────────────────────────────────────
// 데스크톱 앱이 폴링할 축이다. 사람이 트레이에서 한 줄로 이해하는 건 "지금 도는가"이고, 버튼이 갈리는 건
//  "등록됐나 / 자동시작이 켜졌나" 다 — 그 셋을 따로 준다.
// ⚠ 파일 존재만 보면 **거짓말한다**: 데몬 등록이 남아 있어도 프로세스는 죽어 있을 수 있고(그게 정확히
//  #1541 §6-3 이 잡은 상황이다), 반대로 데몬 없이 foreground 로 도는 경우도 있다. 그래서 축을 나눈다.
//  registered = 등록(env 파일) · daemon = OS 데몬 등록 · running = 프로세스 실측.

/** 플랫폼별 데몬 아티팩트(파일 경로 또는 작업 이름) — 순수. Windows 분기는 CI 에서 안 도므로 목록을 못박는다. */
export function nodeDaemonArtifact(platform = process.platform, home = OS_HOME, env = process.env) {
  // ⚠ 구분자는 **인자로 받은 platform** 을 따른다 — 호스트 join() 을 쓰면 안 된다. 이 함수는 platform 을
  //  파라미터로 받는 순수 함수인데 호스트 기본 join 은 '지금 도는 OS' 의 구분자를 쓰므로, Windows 에서
  //  nodeDaemonArtifact('darwin', …) 을 부르면 `\Users\…\Library\…` 를 돌려준다(윈도우 CI 에서 실제로 잡혔다).
  //  실기기에선 platform === process.platform 이라 안 드러나지만, 계약이 깨져 있으면 계약 테스트도 못 믿는다.
  if (platform === "darwin") return { kind: "file", path: pposix.join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`) };
  if (platform === "linux") return { kind: "file", path: pposix.join(home, ".config", "systemd", "user", UNIT) };
  // Windows 는 **두 자리 중 하나**다 — 스케줄러가 거부된 계정은 시작프로그램으로 앉는다(#1541).
  //  둘 중 하나만 보면 "자동시작 꺼짐" 이라고 거짓말한다(폴백으로 설치된 PC 전부가 그렇게 보인다).
  if (platform === "win32") return { kind: "task", name: WIN_TASK_NAME, fallbackPath: pwin.join(winStartupDir(env, home), WIN_STARTUP_VBS) };
  return { kind: "none" };
}

/** '우리 에이전트가 도는가' 를 세는 명령 — 순수(실행은 nodeStatus 가 한다). */
export function nodeProcProbe(platform = process.platform) {
  if (platform === "win32") {
    // ⚠ `tasklist /IM node.exe` 는 사용자의 다른 Node 까지 센다 — 커맨드라인으로 우리 것만 고른다(stop 과 같은 자).
    return { cmd: "powershell", args: ["-NoProfile", "-Command",
      "@(" + winAgentQuery(["node.exe"]) + ").Count"] };
  }
  return { cmd: "pgrep", args: ["-f", agentPattern()] };
}

/**
 * 프로브 출력 → 실행 중 개수(순수). pgrep 은 pid 줄, PowerShell 은 숫자 한 줄.
 *  **읽지 못했으면 `null`(모름)** — 0 이 아니다.
 *
 * 왜 null 이 필요한가(#2215 실측 2026-08-28): 종전 계약은 "쓰레기 출력을 0 으로" 였다. 의도는
 *  «있다» 로 잘못 읽지 않으려는 것이었는데, 그 대가로 «없다» 라고 **확답**해 버렸다. 실제로 윈도우
 *  제한 계정에서 PowerShell 이 떠도 명령이 실패해 stdout 이 비면(권한·정책) 그게 `0` 이 됐고,
 *  화면은 게이트웨이가 «연결됨» 이라 보는 노드를 «노드 정지됨» 으로 그렸다.
 *  세 번째 값이 이미 시스템에 있다(`nodeStatus().running` 은 null 을 낸다) — 파서가 그걸 표현하면 된다.
 *
 * 유일한 예외: `pgrep` 의 **exit≠0 + 빈 출력**은 미검출의 확답이라 `0`. (찾았는데 못 셌으면 pid 가 나온다.)
 *
 * @returns {number|null} 개수, 또는 못 읽었으면 null
 */
export function parseProcCount(platform, stdout, status) {
  const s = String(stdout || "").trim();
  if (platform === "win32") {
    const last = s.split(/\r?\n/).filter(Boolean).pop();
    if (last === undefined) return null;                 // 빈 출력 = 명령이 아무것도 못 냈다
    const n = Number(last);
    return Number.isFinite(n) ? n : null;                // 숫자가 아니면 못 읽은 것
  }
  if (status !== 0 && !s) return 0;                      // pgrep 미검출의 확답
  if (!s) return null;                                   // exit 0 인데 빈 출력 = 이상
  const pids = s.split(/\r?\n/).filter((l) => /^\d+$/.test(l.trim()));
  return pids.length ? pids.length : null;               // pid 줄이 하나도 없다 = 못 읽은 것
}

/** 노드 상태 실측 — 앱·`status --json` 이 쓰는 단일 통로. 못 재는 축은 null(모르는 걸 false 로 눕히지 않는다). */
/**
 * 게이트웨이가 보는 이 노드의 연결 여부 — `/api/ui/nodes` 응답에서 id 로 찾는다. 순수.
 *
 * ★ 왜 이 축이 따로 필요한가(#1541 실측 2026-08-18): 노드 프로세스는 살아 있는데(running=true) 게이트웨이엔 3시간째
 *  오프라인인 **좀비**가 있었다(PC 절전 뒤 소켓이 반쯤 열린 채 남음). 프로세스 실측만 보는 화면은 "노드 실행 중" 이라고
 *  거짓말했다. '도는가' 와 '붙어 있는가' 는 다른 축이다 — 붙어 있지 않으면 사람은 다시 시작해야 한다.
 * @returns true=붙어 있음 · false=목록엔 있는데 오프라인 · null=모름(목록에 없음·응답 이상)
 */
/**
 * 게이트웨이 `/api/ui/nodes` 응답에서 **이 노드의 잠자기 상태 문구**를 뽑는다(#1849, 순수 — 테스트 seam).
 *  ⚠ 문구는 **서버가 만든다**(src/node/link-advice.ts) — CLI·웹·앱이 각자 지으면 조금씩 다른 말을 하게 된다.
 *   여기선 고르기만 한다. 못 찾으면 null(모름) — '문제 없음'과 섞지 않는다.
 * @returns {{note: string|null, keepAwake: string|null}|null}
 */
export function nodeSleepInfoFrom(payload, id) {
  const list = Array.isArray(payload) ? payload : Array.isArray(payload?.nodes) ? payload.nodes : null;
  if (!list || !id) return null;
  const n = list.find((x) => x && String(x.id) === String(id));
  if (!n) return null;
  return {
    note: typeof n.link_note === "string" && n.link_note ? n.link_note : null,
    keepAwake: typeof n.keep_awake_note === "string" && n.keep_awake_note ? n.keep_awake_note : null,
  };
}

export function nodeConnectedFrom(payload, id) {
  const list = Array.isArray(payload) ? payload : Array.isArray(payload?.nodes) ? payload.nodes : null;
  if (!list || !id) return null;
  const n = list.find((x) => x && String(x.id) === String(id));
  if (!n) return null;
  return typeof n.online === "boolean" ? n.online : null;
}

/**
 * #2592 — 게이트웨이가 **이미 판정한** «이 노드가 게이트웨이 자신인가»(/api/ui/nodes 의 self).
 *  못 읽으면 null = 모름 — false 로 눕히면 «아니라고 확인했다» 는 거짓말이 되고, 데스크톱이 그 말을 믿고
 *  이 박스에 노드를 세운다(nodeConnectedFrom 과 같은 3상 규율).
 */
export function nodeSelfFrom(payload, id) {
  const list = Array.isArray(payload) ? payload : Array.isArray(payload?.nodes) ? payload.nodes : null;
  if (!list || !id) return null;
  const n = list.find((x) => x && String(x.id) === String(id));
  if (!n) return null;
  return typeof n.self === "boolean" ? n.self : null;
}

export function nodeStatus() {
  const artifact = nodeDaemonArtifact();
  const registered = existsSync(NODE_ENV_FILE);
  const out = {
    registered,
    bundled: existsSync(join(NODE_AGENT_DIR, "agent.mjs")),
    daemon: artifact.kind === "file" ? existsSync(artifact.path)
      : artifact.kind === "task" ? (winTaskExists() || (!!artifact.fallbackPath && existsSync(artifact.fallbackPath)))
        : false,
    running: null,
    id: registered ? readEnvFile(NODE_ENV_FILE, "LIVELY_NODE_ID") : null,
    gateway: registered ? readEnvFile(NODE_ENV_FILE, "LIVELY_GATEWAY_URL") : null,
    connected: null,   // 게이트웨이가 보는 연결 여부 — lively.mjs 가 /api/ui/nodes 로 채운다(여긴 로컬 실측만)
    // #2592 — 이 컴퓨터가 게이트웨이가 도는 그 박스인가(true/false/null=모름). true 면 노드를 세우지 않는다
    //  (데스크톱 nextAfterSetup 이 이 값으로 설치 마지막 단계를 건너뛴다). 채우는 곳도 lively.mjs.
    selfBox: null,
  };
  try {
    const probe = nodeProcProbe();
    //  windowsHide(#6252) — 앱이 30초마다 status 를 부르므로 이 잼도 그만큼 돈다. 콘솔 창이 깜빡이지 않게 숨긴다.
    const r = spawnSync(probe.cmd, probe.args, { encoding: "utf8", timeout: 8000, windowsHide: true });
    // 프로브 자체를 못 돌렸으면(명령 없음 등) **모름(null)** 이다 — 0 으로 적으면 "정지됨" 이라고 거짓말한다.
    //  파서도 같은 규율을 지킨다(#2215): 출력을 못 읽으면 null 을 내므로 그대로 실어 보낸다.
    const cnt = r.error ? null : parseProcCount(process.platform, r.stdout, r.status);
    out.running = cnt === null ? null : cnt > 0;
  } catch { out.running = null; }
  return out;
}
function winTaskExists() {
  try { return spawnSync("schtasks", ["/Query", "/TN", WIN_TASK_NAME], { stdio: "ignore", timeout: 8000, windowsHide: true }).status === 0; }
  catch { return false; }
}

/**
 * 로그아웃이 부르는 노드 정리(#2215) — **서버 토큰 회수 + 로컬 접속정보 삭제 + 데몬 중지.**
 *
 * 왜: 종전 `lively logout` 은 `~/.lively/token` 파일 하나만 지웠다. 노드 토큰은 그와 **별개 토큰**이라
 *  로그아웃과 무관하게 유효했고, 그래서 로그아웃한 PC 가 **옛 테넌트에 계속 붙어 세션을 서빙했다.**
 *  기기 회수·퇴사·워크스페이스 이동에서 그건 그대로 구멍이다.
 *
 * 순서가 곧 안전성이다:
 *  ① 서버 회수를 **로컬 토큰이 아직 살아 있을 때** 한다(이 호출에 그 토큰이 필요하다).
 *  ② 로컬 접속정보를 지운다 — 데몬 중지보다 **먼저**. 중지가 실패해도 그 기계는 다음 시작에서
 *     반드시 재등록을 타고, 살아 있는 에이전트는 토큰이 죽어 어차피 붙지 못한다.
 *  ③ 데몬 중지(soft — 여기서 죽으면 로그아웃이 안 끝난다).
 *
 * 네트워크가 없어도 로그아웃은 끝난다 — ① 이 실패하면 **경고만** 하고 ②③ 을 계속한다.
 */
async function nodeUnbind() {
  const st = nodeStatus();
  if (!st.registered) return { unbound: false, why: "등록된 노드 없음" };
  const id = st.id || "";
  let revoked = false;
  if (id && gateway() && token()) {
    try {
      await api(`/api/ui/nodes/${encodeURIComponent(id)}/revoke-token`, { method: "POST", body: {} });
      revoked = true;
    } catch (e) {
      say(yellow(`⚠ 서버에서 노드 토큰을 회수하지 못했습니다 — ${e.message}`));
      say(dim("   그 토큰은 아직 서버에서 유효합니다. 관리탭 ▸ 노드에서 회전하거나 노드를 삭제해 정리하세요."));
    }
  }
  rmSync(NODE_ENV_FILE, { force: true });
  if (st.daemon || st.running) nodeStop({ soft: true });
  say(green(`✅ 노드 '${id || "(이름 없음)"}' 연결 해제${revoked ? " — 서버 토큰도 회수했습니다" : ""}`));
  return { unbound: true, revoked, id };
}

/**
 * 로그인 뒤 노드를 **지금 로그인한 게이트웨이로 다시 맨다**(#2215).
 *
 * 왜: 종전 `afterLogin` 은 MCP 만 다시 구웠다(`registerClaudeMcp`). 노드는 옛 게이트웨이·옛 토큰 그대로라,
 *  워크스페이스를 옮겨도 그 PC 는 여전히 **이전 테넌트의 노드**였다 — 새 워크스페이스에서는 세션을 못 열고,
 *  옛 워크스페이스에는 계속 붙어 있는 최악의 조합이다.
 *
 * ⚠ 옛 게이트웨이의 토큰은 여기서 **회수하지 못한다** — 그 서버에 칠 자격이 이미 없기 때문이다(방금 새 곳에
 *  로그인했다). 회수는 로그아웃 경로(nodeUnbind)의 몫이고, 여기서는 로컬 접속정보를 버려 **다음 시작이
 *  반드시 재등록을 타게** 한다. 그래서 로그아웃 → 로그인 순서가 가장 깨끗하다.
 *
 * 돌고 있던 노드만 다시 세운다 — 로그인 한 번이 꺼져 있던 노드를 켜지는 않는다.
 */
async function nodeRebindForGateway(newGw) {
  const st = nodeStatus();
  if (!st.registered) return { rebound: false, why: "등록된 노드 없음" };
  const prev = normGw(st.gateway || ""), next = normGw(newGw || "");
  if (prev && prev === next) return { rebound: false, why: "같은 게이트웨이" };
  const wasUp = !!(st.daemon || st.running);
  say(dim(`· 이 PC 의 노드가 이전 게이트웨이(${prev || "(기록 없음)"})에 매여 있습니다 — 지금 로그인한 곳으로 옮깁니다.`));
  if (wasUp) nodeStop({ soft: true });
  rmSync(NODE_ENV_FILE, { force: true });
  if (!wasUp) {
    say(dim("   노드가 돌고 있지 않아 접속정보만 정리했습니다 — `lively node --daemon` 으로 켜면 여기로 등록됩니다."));
    return { rebound: false, cleared: true };
  }
  await cmdNode(["--daemon"]);
  return { rebound: true, id: st.id };
}

/**
 * 데몬 해제. `soft` 면 잔여 프로세스를 못 죽여도 **die 하지 않는다**(#2215).
 *  왜 필요한가: 로그아웃·재바인딩이 이 함수를 부르는데, 거기서 die(=프로세스 종료)가 나면
 *  **그 뒤에 와야 할 정리(토큰 파일 삭제)가 통째로 안 돈다.** 로그아웃은 어떤 상태에서도 끝나야 한다.
 */
function nodeStop(o = {}) {
  if (process.platform === "darwin") {
    spawnSync("launchctl", ["bootout", `gui/${process.getuid()}`, PLIST_PATH], { stdio: "ignore" });
    rmSync(PLIST_PATH, { force: true });
    say(green("✅ 노드 데몬 해제(LaunchAgent)"));
  } else if (process.platform === "linux") {
    spawnSync("systemctl", ["--user", "disable", "--now", UNIT], { stdio: "ignore" });
    rmSync(SYSTEMD_UNIT, { force: true });
    spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
    spawnSync("pkill", ["-f", agentPattern()], { stdio: "ignore" });
    say(green("✅ 노드 데몬 해제(systemd)"));
  } else if (WIN) {
    // 폴백(시작프로그램)도 함께 걷는다 — **어느 쪽으로 앉았는지 모르고 stop 하기 때문**이다.
    //  한쪽만 지우면 "정지했다" 고 말해놓고 다음 로그인에 되살아난다(사용자는 우리가 거짓말했다고 느낀다).
    //  ⚠ 어느 쪽이었는지는 **지우기 전에** 재야 한다.
    const vbs = join(winStartupDir(), WIN_STARTUP_VBS);
    const hadTask = winTaskExists(), hadVbs = existsSync(vbs);
    // 순서가 중요하다: 실행 중인 인스턴스를 먼저 끝내고(/End) 지운다(/Delete). 반대로 하면 고아 프로세스가 남는다.
    spawnSync("schtasks", ["/End", "/TN", WIN_TASK_NAME], { stdio: "ignore" });
    spawnSync("schtasks", ["/Delete", "/TN", WIN_TASK_NAME, "/F"], { stdio: "ignore" });
    rmSync(vbs, { force: true });
    // 잔여 프로세스 회수 = POSIX 의 `pkill -f node-agent/agent.mjs` 대응물.
    //  ⚠ 순서가 또 중요하다: **런처(cmd)를 먼저** 죽여야 한다. 에이전트(node)만 죽이면 런처의 재시작 루프가
    //   5초 뒤 그대로 되살린다 — 그게 런처의 존재 이유다.
    //  ⚠ `taskkill /IM node.exe` 는 금지 — 사용자의 다른 Node 를 전부 죽인다. 커맨드라인으로 우리 것만 고른다
    //   (이 CLI 자신은 그 문자열이 없어 대상이 아니다).
    winKillAgentProcs();
    // ★ 죽였는지 **다시 센다** — 못 죽였는데 ✅ 를 찍으면 앱은 계속 "실행 중" 인데 사람은 뭘 해야 할지 모른다(실측).
    const residual = winResidualAgentProcs();
    if (residual.pids.length) {
      if (!o.soft) die(stopResidualNote(residual), 3);
      say(yellow(stopResidualNote(residual)));
    }
    say(green(`✅ 노드 데몬 해제(${hadTask ? "작업 스케줄러" : hadVbs ? "시작프로그램" : "등록 없음 — 잔여 프로세스만 회수"})`));
  } else { die(`미지원 OS: ${process.platform}`, 1); }
  say(dim("   (노드 등록·번들은 남습니다 — 완전 제거는 웹/REST 로 노드 삭제)"));
}
/**
 * (#6631) 처음 등록할 때의 노드 이름 — 사람이 아는 이름으로. 맥은 시스템 설정의 컴퓨터 이름(«라이블리의 Mac mini»)이다.
 *  종전엔 os.hostname() 그대로라 맥에서 «laibeulliui-Macmini.local» 처럼 그 이름을 로마자로 바꾼 주소가 저장됐고,
 *  가져오기의 로그인 칸 머리에 기기 id 처럼 보였다(원준 2026-12-20). 못 읽으면 종전 값이다. 이미 등록된 노드의 이름은 바꾸지 않는다.
 */
export function nodeDisplayName({ platform = process.platform, host = hostname(), computerName } = {}) {
  let pretty = computerName;
  if (pretty === undefined && platform === "darwin") {
    try { pretty = execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }); } catch { pretty = ""; }
  }
  const name = String(pretty ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40);
  return name || host;
}
// 호스트명 → 노드 id 슬러그(소문자·숫자·하이픈). 서버는 두 글자부터 받는다(src/node/store.ts ID_RE).
//  한글은 모두 빠지므로 «노트북1» 에서는 «1» 만 남는다. 그대로 보내면 처음 설정이 400 으로 끝난다(#6707 실기기).
export function slugHost(host = hostname()) {
  const s = (host.split(".")[0] || "node").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return s.length > 1 ? s : s ? `pc-${s}` : "node";
}
/**
 * (순수 — 테스트 seam) env 파일에 쓸 `LIVELY_MUX_PIN` 줄 — 없으면 빈 문자열.
 *  ⚠ 값은 **정확히** auto·bin·off 만 싣는다. 이 파일은 데몬이 `set -a; . 파일` 로 **셸이 읽는다** — 형식 밖 값(줄바꿈·`$(…)`)을
 *   그대로 쓰면 데몬 기동 때 명령이 된다. 형식 밖이면 버린다(에이전트는 값이 없으면 기본값으로 간다).
 * @param {string|undefined|null} fromEnv 이번 실행의 env 값  @param {string|undefined|null} fromFile 파일에 있던 값
 */
export function nodeMuxPinLine(fromEnv, fromFile) {
  const ok = (v) => (["auto", "bin", "off"].includes(String(v ?? "").trim()) ? String(v).trim() : null);
  const v = ok(fromEnv) ?? ok(fromFile);
  return v ? `LIVELY_MUX_PIN=${v}\n` : "";
}

function readEnvFile(file, key) {
  try { const m = readFileSync(file, "utf8").match(new RegExp("^" + key + "=(.*)$", "m")); return m ? m[1].trim() : null; }
  catch { return null; }
}
