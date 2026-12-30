#!/usr/bin/env node
// 발행물 동봉 user-level 설치기 (self-contained, 제품 kit 미의존 — D2/D3 헤드라인).
// "/install 번들 → setup → 어느 폴더에서든 작동" 경로를 번들 자산만으로 완성한다.
//   ※ kit(workflow-std) 의 adapters/claude/install.mjs 가 하는 일을, 발행물 안의 자산만으로 재현.
//   ※ generator/build-context.mjs publish() 가 이 파일을 setup/ 에 복사해 넣는다(소스는 kit, 발행물은 사본).
//
// 하는 일(전부 idempotent, 절대 LLM/모델 호출 없음):
//  (a) ~/.lively/context.md   ← 발행물 AGENTS.md 의 선두 HEADER 주석 제거본(= buildStaticContext 동일 출력)
//  (b) ~/.lively/org-name     ← 발행물 .lively-org-name (preload 라이브 헤더용)
//  (c) ~/.lively/hooks/*.mjs  ← 발행물 .claude/hooks/*.mjs 복사(chmod 755)
//  (d) ~/.claude/settings.json ← SAFE-MERGE: user-level 절대경로 훅 블록 비파괴 머지(백업 먼저)
//  (e) ~/.lively/work-roots   ← --work-root 시드(없을 때만, 기존 보존)
//  (f) ~/.lively/lib+bin      ← lively CLI + 런처 심 + PATH rc 배선 (#864 — installCli)
//  MCP 등록은 `lively install`(CLI) 또는 박스의 register-clients.sh 가 담당(여기서 호출 안 함).
//
// 사용법(보통은 `lively install` 또는 deploy/install-kit.sh 가 호출): node setup/user-install.mjs --allow-host-effects [--harness claude|codex|opencode|antigravity|grok|cursor|claude,codex,…] [--work-root <abs>]…
//   --clone-root <dir> 로 발행물 루트 지정(기본: 이 스크립트의 ../). --harness 미지정 시 claude.
//   --no-harness(#6173): 공용 자산(~/.lively)만 깔고 어떤 AI 설정도 만들지 않는다 — 이 PC 에 고를 AI 가 없을 때 CLI 가 이걸 준다.
//   Codex(--harness codex): 같은 ~/.lively 자산 + ~/.codex/config.toml([hooks]+[mcp_servers.*]) + ~/.codex/AGENTS.md.
//     **codex 배선의 정본은 이 파일 하나다** — adapters/codex/install.mjs 라는 형제 설치기가 있었지만 아무도
//     호출하지 않는 죽은 코드였고, 개선이 거기 들어가 실배포엔 안 나가는 사고를 만들어 #1475 에서 삭제했다.
//     배선 사양은 setup/codex-wiring.test.mjs 가 claude 와의 패리티로 못박는다.

import {
  readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, chmodSync, realpathSync, renameSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WORK_ROOTS_HEADER } from "./work-roots-header.mjs";
import { addWindowsUserPath, entrypointHostEffects, hostEffectsAllowed, userPathSkippedForRedirectedHome } from "./host-effects.mjs";
import { HOOK_SCRIPTS, LIB_FILES } from "./kit-manifest.mjs";

const hostEffects = entrypointHostEffects();
const spawnSync = (...args) => hostEffects.spawnSync(...args);
const fetch = (...args) => hostEffects.fetch(...args);

const args = process.argv.slice(2);
const getOpt = (n) => { const i = args.indexOf(n); return i !== -1 ? args[i + 1] : null; };
// HOME: 기본 OS homedir(), env LIVELY_HOME 로 리다이렉트 가능(샌드박스 격리 — user-uninstall 과 동일 계약).
//  ※ install/uninstall 대칭: 라운드트립 테스트 시 양쪽에 같은 LIVELY_HOME 을 지정해야 한쪽만 라이브에 닿는 footgun 을 막는다.
const HOME = process.env.LIVELY_HOME || homedir();
const LIVELY = join(HOME, ".lively");
// codex 설정 디렉터리 — CODEX_HOME 있으면 그 폴더(여럿이 쓰는 컴퓨터의 구성원별 자리 #6355), 없으면 <HOME>/.codex(기본, 무변경). (#6053)
//  codex 는 CODEX_HOME 이 있으면 그 폴더만 읽으므로(로그인 · 대화 · MCP · 훅) 배선도 거기에 심어야 그 세션에 라이블리가 붙는다.
//  규칙은 아래 claudeConfigDir 와 같다(LIVELY_HOME 샌드박스가 켜져 있으면 그 안의 값만 존중 — 정본 harness-registry.codexHomeDir).
function codexHomeDir(home, env = process.env) {
  const ch = String(env.CODEX_HOME || "").trim();
  if (!ch) return join(home, ".codex");
  if (!env.LIVELY_HOME) return ch;
  const norm = (p) => { const s = String(p || "").replace(/[\\/]+/g, "/").replace(/\/+$/, ""); return process.platform === "win32" ? s.toLowerCase() : s; };
  const c = norm(ch), r = norm(env.LIVELY_HOME);
  return (c === r || c.startsWith(r + "/")) ? ch : join(home, ".codex");
}
const CODEX = codexHomeDir(HOME);
const CODEX_HOOKS = join(CODEX, "hooks.json");
// 백업 자리 — 기본 홈(<HOME>/.codex)은 종전대로 ~/.lively/backups(제거기가 거기서 되돌린다). 구성원별 홈이면 **그 홈 안**에 둔다:
//  이름이 같은 백업(config.toml.codex.bak · codex-AGENTS.md.bak)을 한 자리에 쓰면 구성원 홈의 파일이 이 컴퓨터 원래 설정의 백업을 덮는다.
const CODEX_BACKUPS = CODEX === join(HOME, ".codex") ? join(HOME, ".lively", "backups") : join(CODEX, ".lively-backups");
// settings.json 위치: CLAUDE_CONFIG_DIR 있으면 그 dir(프로필별 계정 격리 — 멀티프로필 #346), 없으면 <HOME>/.claude(기본, 무변경).
//  ~/.lively(컨텍스트·훅·토큰)는 HOME 기준 유지 = 프로필 간 공유(훅 command 는 런타임 $HOME/.lively 참조).
//  계정별로 달라지는 건 settings(훅·권한)·MCP(.claude.json)·자격증명(.credentials.json)뿐 — 전부 CLAUDE_CONFIG_DIR 안.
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
// self-update.mjs(#858)는 settings 에 **배선하지 않는다** — 훅이 아니라 session-preload 가 detached 로 띄우는
//  백그라운드 업데이터다(세션 시작마다 프로세스를 하나 더 띄우지 않기 위함). 파일만 ~/.lively/hooks 에 놓는다.
// ⚠ 목록 자체는 여기 두지 않는다 — kit/setup/kit-manifest.mjs 가 단일 출처다(HOOK_SCRIPTS·LIB_FILES).
//  발행번들 조립(kit/generator/build-context.mjs)과 배포 후 리프레시(deploy/refresh-member-kits.sh)가
//  같은 목록을 읽어 가야 하는데, 셸인 리프레시가 예전엔 `kit/hooks/*.mjs` 글롭으로 자체 판단하다가
//  hooks/ 밖의 공유 모듈을 못 날라 **설치 멤버 전원의 훅을 전멸**시켰다(2026-08-27).

// 발행물 루트: --clone-root 우선, 없으면 이 스크립트의 ../ (setup/ 의 부모).
const CLONE_ROOT = resolve(getOpt("--clone-root") || join(dirname(fileURLToPath(import.meta.url)), ".."));
const cloneAbs = (p) => join(CLONE_ROOT, p);

// 훅 커맨드 — 플랫폼별로 동작하는 형태를 쓴다(기존 맥 설치와 문자열 동일 유지 = 재설치 idempotency 키 안정,
//  중복 훅 방지). Windows 는 $HOME 셸확장/`env` 프리픽스가 안 먹으므로 forward-slash 절대경로 + argv 하네스.
//  node 는 Windows 에서도 forward-slash 경로를 받는다. 제거 매칭은 '.lively/hooks/' 부분문자열(양쪽 다 포함).
const fwd = (p) => p.replace(/\\/g, "/");
/** (순수) Windows 에서 훅·MCP 가 부를 node — 절대경로 node.exe 면 forward-slash 로, 아니면 종전의 맨몸 `node`. */
export function winNodeBin(execPath) {
  const p = String(execPath || "");
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(p) && /[\\/]node\.exe$/i.test(p) ? fwd(p) : "node";
}
/** (순수) 훅 명령줄 첫 토큰. 하네스마다 훅을 돌리는 셸이 다르다(git-bash · cmd · PowerShell). PowerShell 은 따옴표로 시작하는 줄을
 *  실행이 아니라 문자열로 읽으므로 따옴표를 쓰지 않는다 — 그래서 세 셸 어디서도 글자 그대로인 문자로만 된 경로만 쓰고,
 *  그 밖(공백 · `( ) & ; ' " $ ^ , % ! = # @ + [ ] { }` · 백틱 · 유니코드 따옴표·대시 등)이 든 경로면 맨몸 `node`(종전 문자열 그대로)로 둔다.
 *  허용 = 글자·숫자(한글 등 포함) · `.` `_` `-` `~` `/` `:`. */
export const winNodeToken = (bin) => (bin !== "node" && /^[\p{L}\p{M}\p{N}._~\/:-]+$/u.test(bin) ? bin : "node");
const hookAbs = (script) => fwd(join(LIVELY, "hooks", script));
const WIN = process.platform === "win32";
// #355: 훅은 하네스가 실행하는 셸의 PATH 로 `node` 를 찾는다 → node 를 갓 설치했거나 rc 를 아직 source 안 한
//  셸에서 claude/codex 를 켜면 'node: command not found' 로 훅이 죽는다(페르소나 미주입·Stop 게이트 무작동).
//  부트스트랩한 번들 node(~/.lively/runtime/current/bin/node — 안정 심링크)가 있으면 그 절대경로로 호출해
//  실행 셸 PATH 와 무관하게 만든다. 없으면(시스템 node) 기존대로 PATH 의 `node`. Windows 는 아래 NODEBIN 주석.
const bundledNode = join(LIVELY, "runtime", "current", "bin", "node");
// Windows 는 설치를 돌리는 node(process.execPath)의 절대경로를 쓴다 — 심(lively.cmd)이 고르는 것과 같은 node 다
//  (번들 런타임이 있으면 부트스트랩·심이 그걸로 이 설치기를 띄운다). 맨몸 `node` 는 User PATH 에 기대는데,
//  번들 런타임은 PATH 에 오르지 않아 시스템 node 가 없는 PC 에선 훅이 전부 죽는다.
//  ⚠ 런타임 폴더(node-vX-win-*)는 버전이 이름에 박혀 있다 — 새 런타임은 부트스트랩 재실행으로만 들어오고 그때 setup 이 이 값을 다시 굽는다.
const NODEBIN = WIN ? winNodeBin(process.execPath) : (existsSync(bundledNode) ? bundledNode : "node");
const winNode = () => winNodeToken(NODEBIN);
const hookCmd = (script) => WIN ? `${winNode()} "${hookAbs(script)}"` : `"${NODEBIN}" "$HOME/.lively/hooks/${script}"`;
// 커스텀 훅 런너 — 이벤트당 고정 엔트리 1개(커스텀 훅 자체는 런너가 런타임에 fetch). 이벤트는 argv 로 전달.
const hookCmdRunner = (event) => WIN ? `${winNode()} "${hookAbs("run-custom.mjs")}" ${event}` : `"${NODEBIN}" "$HOME/.lively/hooks/run-custom.mjs" ${event}`;

// settings-hooks.json 이 발행물에 없을 수 있으니, user-level 훅 블록을 코드로 구성(어댑터와 동일 형태).
function userLevelHooksBlock() {
  return {
    SessionStart: [
      { matcher: "startup|resume|clear", hooks: [{ type: "command", command: hookCmd("session-preload.mjs") }] },
      { matcher: "startup|resume|clear", hooks: [{ type: "command", command: hookCmd("sync-harness-assets.mjs") }] },
      // #1059 정밀복원 — claude 세션 UUID 를 **세션 시작마다** 게이트웨이에 매핑(box-id↔UUID). PostToolUse(편집·MCP)만으론
      //  편집·MCP 없는 대화가 UUID 를 못 보고해 복원이 picker 로 폴백했다 → 시작 이벤트에서 툴 무관하게 보고(work-flag 의 UUID 블록).
      { matcher: "startup|resume|clear", hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
      // #4219 압축 직후 — 압축 전 미기록 작업이 있으면 «요약에 남은 사실로 이번 턴에 기록하라»를 주입한다. 위 엔트리의 matcher 를
      //  넓히지 않고 새 엔트리로 둔다(matcher 를 바꾸면 구항목이 회수되지 않고 두 벌이 된다 — safeMergeUserSettings 주석).
      { matcher: "compact", hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
    ],
    // #1059 — 사용자 정상 종료(/exit·logout)를 게이트웨이에 알려 복원목록에서 '종료됨'으로 구분. ⚠ timeout 명시(5s): SessionEnd 는
    //  종료 경로라 미선언 시 floor 1500ms 로 잘려(#1043 주석 참조) fetch 가 조기 abort 될 수 있다.
    SessionEnd: [
      { hooks: [{ type: "command", command: hookCmd("work-flag.mjs"), timeout: 5 }] },
    ],
    PostToolUse: [
      // 우리 서버 한정 유지(#906) — ext__ 프록시는 mcp__lively__ext__… 라 이 matcher 로 이미 잡힌다.
      //  구성원이 자기 하네스에 직접 단 MCP(mcp__<server>__…)까지 보려면 matcher 를 넓혀야 하는데, 넓히면 **모든** MCP
      //  호출마다 훅이 스폰된다(실측 46ms/회 — playwright 200콜이면 ~9s). 그래서 확대는 보류하고, 넓힐 땐 matcher 를
      //  pull_tools 에서 파생해 '관리자가 적은 서버만' 뜨게 하는 게 맞다(후속 태스크 — 매처 회수 설계 동반 필요).
      { matcher: "mcp__lively__.*", hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
      // ★ 셸(Bash)을 함께 본다(원준 2026-08-20 신고: "돌아가고 있는데 파란불이 안 들어온다").
      //  왜 필요했나 — 실측: 세션이 16분 동안 Bash·남의 MCP(playwright)만 쓰는 구간에서 이 훅이 **한 번도 안 돌아**
      //  마지막 busy 보고가 만료(PHASE_TTL_SEC 10분)되고 세션이 '대기 중'(회색)으로 떨어졌다. 실제로는 쉬지 않고 일하는 중이었다.
      //  예비 수단(pane 제목 스피너 훔쳐보기)도 지금 죽어 있다 — 요즘 클로드코드는 **일하든 말든** 제목이 `✳ …` 라
      //  isSpinning(점자 스피너 판정)에 안 걸린다(실측: 도는 세션·쉬는 세션 14개 전부 ✳). 그러니 훅이 유일한 진실이다.
      //  비용: 툴 호출마다 훅 스폰 46ms. Bash 는 MCP 처럼 한 턴에 수백 번 불리지 않아 감당할 만하고, 네트워크 왕복은
      //  work-flag 자체의 60초 스로틀이 막는다(같은 상태 반복은 안 보낸다).
      { matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
      // #4217 기록 fork 진행 중 표시 — 서브에이전트를 띄운 툴콜(harness-registry claude.tools.fork). 이름 머리가 `기록:` 인
      //  백그라운드 fork 면 work-flag 가 <sid>.writeback-pending 을 세우고, 종료 게이트는 그동안 막지 않는다.
      //  ⚠ 기존 엔트리의 matcher 를 넓히지 않고 **새 엔트리**로 둔다 — matcher 를 바꾸면 구항목이 회수되지 않고 두 벌이 된다
      //   (safeMergeUserSettings 주석). 새 (정체성, matcher) 쌍은 그냥 더해진다.
      { matcher: "Agent|Task", hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
      // #6787 사람에게 묻는 나머지 도구 — 윈도의 셸(PowerShell) · 질문 창 · 계획 승인 · 웹 읽기. 이 도구들이 끝나도 보고가 없어, 사람이
      //  답한 뒤에도 «확인 필요» 보고가 남았다(원준 2026-12-23 — 윈도에서 PowerShell 을 승인한 세션). 윈도 세션은 셸만 써도 «작업 중» 이
      //  만료되던 것(위 Bash 와 같은 이유)도 함께 풀린다. 새 엔트리로 두는 이유는 바로 위와 같다.
      { matcher: "PowerShell|AskUserQuestion|ExitPlanMode|WebFetch", hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
    ],
    // #4217 — 자식이 끝나면 그 자식의 기록 fork 표시를 걷는다(payload.agent_id). 기록 없이 끝났으면 다음 Stop 에서 게이트가 1회 넛지.
    SubagentStop: [
      { hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
    ],
    // #4219 압축 넛지 — 미기록 작업이 있으면 PreCompact 의 stdout 이 압축 요약 지시문에 붙어(claude 는 PreCompact 로 모델에게
    //  말을 걸 수 없다 — 막은 이유도 사람 화면으로만 간다) 요약에 미기록 사실이 원문대로 남는다.
    PreCompact: [
      { hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
    ],
    // #1221 세션 실행 단계 보고 — 턴 시작(UserPromptSubmit)·확인 필요(Notification)·턴 종료(Stop). 이 셋이 붙어야
    //  게이트웨이가 화면 스크래핑(스피너 유니코드·capture-pane 패턴)을 안 하고도 '작업 중/확인 필요/대기 중'을 안다.
    //  ⚠ Notification 에 matcher(타입)를 걸지 않는다 — 타입 matcher 를 모르는 구 빌드에서 엔트리가 통째로 안 걸리면
    //   조용히 죽는다. 어느 알림인지는 훅이 페이로드로 판별한다(구·신 형식 모두).
    UserPromptSubmit: [
      { hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
    ],
    Notification: [
      { hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
    ],
    Stop: [
      { hooks: [{ type: "command", command: hookCmd("stop-writeback-gate.mjs") }] },
      { hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
    ],
    // #4821 — API 오류(사용 한도 등)로 끝난 턴엔 Claude Code 가 Stop 대신 StopFailure 만 띄운다. 여기 없으면 턴 시작의 «작업 중» 만 남아,
    //  한도로 막힌 턴이 하네스 안에서 자동 이어감을 기다리는 동안 하네스 종료 규칙이 그 대기를 못 본다. work-flag 가 Stop 과 같이 «쉼» 으로 보고한다.
    //  기록 게이트(stop-writeback-gate)는 걸지 않는다 — StopFailure 는 출력·종료코드를 무시하는 이벤트라 막을 수도 없다.
    StopFailure: [
      { hooks: [{ type: "command", command: hookCmd("work-flag.mjs") }] },
    ],
  };
}

// 커스텀 훅 런너 — 이벤트당 고정 엔트리(런너가 런타임에 fetch·실행). 커스텀 훅 추가/삭제는 settings 재작성 불요.
function runnerHooksBlock() {
  const entry = (event, matcher, timeout) => {
    const hook = { type: "command", command: hookCmdRunner(event) };
    if (timeout) hook.timeout = timeout;   // 초 단위(하네스 계약). 대부분 이벤트는 미지정=하네스 기본이면 충분 — 단 기본값은 이벤트마다
    //  다르다: UserPromptSubmit 은 미지정이어도 30초에 끊긴다(실측 #5034), SessionStart 는 60초(#4959). 러너의 맥락 이벤트 예산이
    //  이 상한보다 앞서 끝내도록 harness-registry claude.runnerCapMs 에 같은 값을 둔다 — 여기 timeout 을 주면 거기도 바꾼다.
    return matcher ? { matcher, hooks: [hook] } : { hooks: [hook] };
  };
  return {
    SessionStart: [entry("SessionStart", "startup|resume|clear")],
    // ⚠ SessionEnd 만 명시 timeout — 종료(shutdown) 경로라 Claude Code 는 `timeout` 미선언 시 **floor 1500ms** 만 준다
    //  (claude 2.1.x getSessionEndHookTimeoutMs: env CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS 없으면 max(1500, 설정훅 timeout)).
    //  run-custom 은 SessionEnd 에서 게이트웨이 fetch(org 훅 조회)를 하는데 **원격 게이트웨이면 그 왕복이 1500ms 를 넘겨**
    //  AbortSignal 로 잘리고 "SessionEnd hook … failed: Hook cancelled" 워닝이 뜬다(#1043). 명시 timeout 을 주면 그 값
    //  (×1000ms, ≤60s ceiling)으로 상향된다. run-custom 은 자체 상한(fetch 3s·훅 SIGKILL·항상 process.exit)이 있어
    //  실제로는 대개 <200ms 에 끝나므로 이 값을 키워도 종료가 느려지지 않는다(hang 방지가 아니라 조기 abort 방지가 목적).
    SessionEnd: [entry("SessionEnd", null, 10)],
    UserPromptSubmit: [entry("UserPromptSubmit")],
    PreToolUse: [entry("PreToolUse", ".*")],
    PostToolUse: [entry("PostToolUse", ".*")],
    Stop: [entry("Stop")],
    SubagentStop: [entry("SubagentStop")],
    Notification: [entry("Notification")],
    PreCompact: [entry("PreCompact")],
    PostCompact: [entry("PostCompact")],
  };
}

// 같은 이벤트 키를 가진 훅 블록들을 합친다(배열 concat). dedup 은 safeMergeUserSettings 가 command+matcher 로 수행.
function mergeBlocks(...blocks) {
  const out = {};
  for (const b of blocks) for (const [ev, entries] of Object.entries(b)) out[ev] = (out[ev] || []).concat(entries);
  return out;
}

// auto-approve — 발행 묶음 .lively/auto-approve.json 의 Lively 두 서버 도구 목록을 settings.json
//  permissions.allow 에 반영. 멤버 본인 항목은 보존, 이전에 lively 가 넣은 것 중 빠진 건 회수(reconcile).
function mergeAutoApprove() {
  let want = [];
  try {
    const d = JSON.parse(readFileSync(cloneAbs(join(".lively", "auto-approve.json")), "utf8"));
    want = Array.isArray(d.allow) ? d.allow.filter((s) => typeof s === "string") : [];
  } catch { return; } // 번들에 없으면(구버전) 스킵
  const sp = join(CLAUDE_DIR, "settings.json");
  let cur = {};
  try { if (existsSync(sp)) cur = JSON.parse(readFileSync(sp, "utf8")); } catch { return; }
  if (!cur || typeof cur !== "object" || Array.isArray(cur)) return;
  cur.permissions = (cur.permissions && typeof cur.permissions === "object" && !Array.isArray(cur.permissions)) ? cur.permissions : {};
  const allow = Array.isArray(cur.permissions.allow) ? cur.permissions.allow : [];
  const prevPath = join(LIVELY, "managed-auto-approve.json");
  let prev = []; try { prev = JSON.parse(readFileSync(prevPath, "utf8")); if (!Array.isArray(prev)) prev = []; } catch { /* */ }
  const wantSet = new Set(want); const prevSet = new Set(prev);
  // 이전 lively 항목 중 더는 원치 않는 것 제거(멤버가 직접 넣은 건 prevSet 밖이라 보존).
  let next = allow.filter((e) => !(prevSet.has(e) && !wantSet.has(e)));
  for (const e of want) if (!next.includes(e)) next.push(e);
  cur.permissions.allow = next;
  try {
    // #1701 — grok 단독 설치(--harness grok)에선 claude 배선(safeMergeUserSettings)이 안 돌아 ~/.claude 가
    //  없을 수 있다. 그때 writeFileSync 가 ENOENT 로 죽어 auto-approve 가 **조용히** 빠졌다(grok 은 이 파일을
    //  compat 로 읽는 게 승인 채널이라 grok 승인 전체가 무음 탈락). 디렉터리를 보장하고 쓴다.
    mkdirSync(dirname(sp), { recursive: true });
    writeFileSync(sp, JSON.stringify(cur, null, 2) + "\n");
    writeFileSync(prevPath, JSON.stringify(want, null, 2)); chmodSync(prevPath, 0o600);
  } catch (e) { console.warn(`  ⚠️ auto-approve 반영 실패: ${e.message}`); return; }
  console.log(`  ✓ ${sp} (auto-approve ${want.length}건 반영)`);
}

function safeMergeUserSettings(blockHooks) {
  const settingsPath = join(CLAUDE_DIR, "settings.json");
  mkdirSync(dirname(settingsPath), { recursive: true });
  let cur = {};
  if (existsSync(settingsPath)) {
    const backupDir = join(LIVELY, "backups");
    mkdirSync(backupDir, { recursive: true });
    try { copyFileSync(settingsPath, join(backupDir, "settings.json.bak")); }
    catch (e) { console.error(`✗ ~/.claude/settings.json 백업 실패 — 중단: ${e.message}`); process.exit(1); }
    try { cur = JSON.parse(readFileSync(settingsPath, "utf8")); }
    catch { console.warn("  ⚠️ ~/.claude/settings.json JSON 파싱 실패 — hooks 머지 건너뜀(기존 파일 무수정)"); return; }
  }
  if (cur === null || typeof cur !== "object" || Array.isArray(cur)) {
    console.warn("  ⚠️ ~/.claude/settings.json 가 객체가 아님 — hooks 머지 건너뜀"); return;
  }
  cur.hooks = cur.hooks && typeof cur.hooks === "object" && !Array.isArray(cur.hooks) ? cur.hooks : {};
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // lively kit 훅의 정체성 = 스크립트 파일명(+인자) — command 전문이 아니다. command 표기는 설치 세대에 따라
  //  흔들린다(`node` vs `"node"` vs 번들 런타임 절대경로, POSIX $HOME vs Windows 절대경로). 전문 일치로만 dedup 하면
  //  세대가 바뀔 때마다 같은 훅이 한 벌씩 누적된다(맥미니 실측 15→30, 전 훅 이벤트당 2회 실행). 그래서 같은
  //  (정체성, matcher)의 구표기 lively 항목은 최신 command 로 교체(회수)한다. 사용자 고유 훅(비 .lively/hooks)은 불변.
  const kitHookId = (cmd) => {
    const m = typeof cmd === "string" ? cmd.match(/[/\\]\.lively[/\\]hooks[/\\]([^"'\s]+)['"]?\s*(.*)$/) : null;
    return m ? `${m[1]}|${m[2].trim()}` : null;
  };
  // ⚠ 아래 회수는 **matcher 가 같을 때만** 구표기를 걷는다. 그래서 kit 이 어떤 훅의 matcher 자체를 바꾸면(예 확대)
  //  구항목이 '다른 matcher'라 살아남아 같은 훅이 두 벌 등록되고 툴마다 2회 실행된다 — 위 15→30 누적과 같은 사고다.
  //  matcher 를 바꾸는 변경은 그 회수 설계(우리가 쓴 엔트리 ↔ 사용자가 쓴 엔트리 구분)를 반드시 동반해야 한다.
  for (const [event, entries] of Object.entries(blockHooks)) {
    let arr = Array.isArray(cur.hooks[event]) ? cur.hooks[event] : [];
    for (const entry of entries) {
      const matcher = entry.matcher ?? null;
      const ids = new Set(entry.hooks.map((h) => kitHookId(h.command)).filter(Boolean));
      // 회수 — 같은 (정체성, matcher)의 lively 항목을 **전문(command·timeout 등)이 최신과 다르면** 걷어내고
      //  아래에서 최신형으로 교체한다. 종전엔 command **문자열**이 다를 때만 회수했는데(구표기 전용), 그러면
      //  command 는 그대로고 timeout 만 바뀐 변경(#1043 — SessionEnd 조기 abort 방지용 timeout 추가)이 이미
      //  설치된 멤버에게 영영 반영되지 않았다(같은 command → dup 로 스킵). 전문 비교로 넓힌다(멱등: 동일하면 유지).
      let kept = false;                                                  // 같은 (정체성, matcher) 는 **한 벌만** 남긴다
      arr = arr.filter((e) => {
        if (!same(e.matcher ?? null, matcher)) return true;              // matcher 다르면 사용자 항목 — 불변(테스트 ⑤)
        const hs = e.hooks ?? [];
        if (!hs.length) return true;
        const isKitEntry = hs.every((h) => { const id = kitHookId(h.command); return id && ids.has(id); });
        if (!isKitEntry) return true;                                    // 우리 훅 아님(사용자 tmux 등)·정체성 불일치 — 보존
        if (!same(e, entry)) return false;                               // 우리 훅인데 전문이 다르다 — 구표기 회수
        // 최신형과 동일. 단 **이미 한 벌 남겼으면 버린다** — 종전엔 동일본을 전부 유지해서, 완전히 같은 엔트리가
        //  두 벌 쌓인 설정은 재설치해도 영영 안 줄었다(툴콜마다 훅 2회 실행 — 맥미니 15→30 누적과 같은 사고).
        //  POSIX 테스트가 이걸 못 잡은 건 픽스처의 '구세대'가 표기까지 달라(`node` vs `"node"`) 위 줄에서 걸렸기 때문이다.
        if (kept) return false;
        kept = true; return true;
      });
      if (!arr.some((e) => same(e, entry))) arr.push(entry);             // 동일본 없으면 최신형 배치
    }
    cur.hooks[event] = arr;
  }
  writeFileSync(settingsPath, JSON.stringify(cur, null, 2) + "\n");
  console.log(`  ✓ ${settingsPath} (user-level hooks 비파괴 머지, 절대경로)`);
}

// ── lively CLI (#864) — ~/.lively/lib/lively.mjs + ~/.lively/bin/lively(런처 심) + PATH 배선 ──────
//  CLI 는 번들(cli/lively.mjs)로 온다 → kit_version 지문에 포함 → **자동 업데이트가 CLI 도 함께 갱신**한다.
//  ⚠ 심 내용은 kit/cli/bootstrap.sh 가 만드는 것과 **바이트 동일**해야 한다(부트스트랩이든 재설치든 같은 결과 = 멱등).
//   드리프트는 kit/cli/lively.test.mjs 의 '심 동일성' 케이스가 잡는다.
//  ⚠ LIVELY_HOME 은 **HOME 리다이렉트**다(.lively 디렉터리가 아니라) — user-install/uninstall/self-update 전부 같은 계약.
//   `${LIVELY_HOME:-$HOME/.lively}` 로 쓰면 샌드박스에서 <home>/lib/lively.mjs 를 찾아 죽는다(실측 후 수정).
const CLI_SHIM = [
  "#!/bin/sh",
  "# lively 런처 — lively CLI 를 적절한 Node 로 실행한다. (kit/cli/bootstrap.sh · user-install.mjs 가 생성)",
  "set -e",
  'LV="${LIVELY_MACHINE_HOME:-${LIVELY_HOME:-$HOME}}/.lively"',
  'N="$LV/runtime/current/bin/node"',
  '[ -x "$N" ] || N="$(command -v node 2>/dev/null || true)"',
  '[ -n "$N" ] || { echo "lively: Node 를 찾을 수 없습니다. 다시 설치하세요:  curl -fsSL <게이트웨이>/cli | sh" >&2; exit 1; }',
  'exec "$N" "$LV/lib/lively.mjs" "$@"',
  "",
].join("\n");
// Windows 심 — 메시지는 ASCII 로만(콘솔 코드페이지에 따라 한글이 깨진다). bootstrap.ps1 과 동일 내용.
const CLI_SHIM_CMD = [
  "@echo off",
  "setlocal EnableDelayedExpansion",
  'set "LVH=%LIVELY_HOME%"',
  'if defined LIVELY_MACHINE_HOME set "LVH=%LIVELY_MACHINE_HOME%"',
  'if "%LVH%"=="" set "LVH=%USERPROFILE%"',
  'set "LV=%LVH%\\.lively"',
  'set "N="',
  'for /f "delims=" %%d in (\'dir /b /ad /o-n "%LV%\\runtime\\node-*" 2^>nul\') do (',
  '  if exist "%LV%\\runtime\\%%d\\node.exe" (',
  '    set "N=%LV%\\runtime\\%%d\\node.exe"',
  "    goto :found",
  "  )",
  ")",
  'where node >nul 2>nul && set "N=node"',
  ":found",
  "if not defined N (",
  "  echo lively: Node not found. Reinstall:  irm ^<gateway^>/cli.ps1 ^| iex 1>&2",
  "  exit /b 1",
  ")",
  '"%N%" "%LV%\\lib\\lively.mjs" %*',
  "exit /b %errorlevel%",
  "",
].join("\r\n");

const CLI_PATH_BEGIN = "# >>> lively-managed (PATH: cli) >>>";
const CLI_PATH_END = "# <<< lively-managed (PATH: cli) <<<";

// 새 터미널에서 `lively` 가 잡히게 rc 에 센티넬 블록을 **비파괴**로 심는다(이미 있으면 무변경).
//  같은 리터럴을 bootstrap.sh 가 쓰고 user-uninstall.mjs 가 제거한다 — 세 곳이 한 센티넬을 공유한다.
function wireCliPath() {
  if (WIN) {
    // Windows 는 rc 가 없다 — User PATH(레지스트리)에 넣는다. 영속 호스트 효과는 명시 capability가 있어야 한다.
    const binDir = join(LIVELY, "bin");
    //  #6074 — 홈을 돌린 설치(LIVELY_HOME)는 이 PC 사용자의 PATH 를 바꾸지 않는다(bootstrap.ps1 [3] 과 같은 규칙 · host-effects.mjs).
    if (userPathSkippedForRedirectedHome()) { console.log("  · User PATH 변경 생략(홈을 돌린 설치 — LIVELY_HOME)"); return; }
    const r = addWindowsUserPath(binDir, { allowed: hostEffectsAllowed({ args }) });
    if (r.status === "changed") console.log("  ✓ User PATH 에 ~/.lively/bin 추가(새 창부터 적용)");
    else if (r.status === "unchanged") console.log("  · User PATH 에 ~/.lively/bin 이미 있음");
    else if (r.status === "denied") console.log("  · User PATH 변경 생략(영속 호스트 효과 권한 없음)");
    else console.warn("  ⚠️ User PATH 등록 실패 — 새 PowerShell 에서 `lively` 가 안 잡히면 수동으로 추가하세요.");
    return;
  }
  const block = [
    CLI_PATH_BEGIN,
    "# lively CLI 를 PATH 에 추가(제거 시 함께 정리됨).",
    'if [ -d "$HOME/.lively/bin" ]; then case ":$PATH:" in *":$HOME/.lively/bin:"*) ;; *) export PATH="$HOME/.lively/bin:$PATH" ;; esac; fi',
    CLI_PATH_END,
  ].join("\n");
  const candidates = [".zshrc", ".bashrc", ".bash_profile", ".profile"].map((f) => join(HOME, f));
  let targets = candidates.filter((p) => existsSync(p));
  if (!targets.length) targets = [join(HOME, ".zshrc")];
  let wired = 0;
  for (const rc of targets) {
    let cur = "";
    try { cur = existsSync(rc) ? readFileSync(rc, "utf8") : ""; } catch { continue; }
    if (cur.includes(CLI_PATH_BEGIN)) { console.log(`  · ${rc.replace(HOME, "~")} (PATH 블록 기존 유지)`); continue; }
    // 최초(pristine) 스냅샷만 보관 — 덮어쓰지 않는다(kit/cli/bootstrap.sh 의 rc 센티넬과 같은 규약).
    const bakDir = join(LIVELY, "backups");
    mkdirSync(bakDir, { recursive: true });
    const bak = join(bakDir, `${rc.split("/").pop()}.path-cli.bak`);
    try { if (existsSync(rc) && !existsSync(bak)) copyFileSync(rc, bak); } catch { /* 백업 실패해도 머지는 비파괴 */ }
    try {
      writeFileSync(rc, cur.replace(/\s+$/, "") + (cur.trim() ? "\n\n" : "") + block + "\n");
      wired++;
      console.log(`  ✓ ${rc.replace(HOME, "~")} (lively PATH 블록 추가)`);
    } catch (e) { console.warn(`  ⚠️ ${rc.replace(HOME, "~")} 쓰기 실패(${e.message}) — 수동으로 ~/.lively/bin 을 PATH 에 추가하세요.`); }
  }
  if (wired) console.log("    (현재 셸 즉시 반영 안 됨 — 새 터미널 또는 `source ~/.zshrc`)");
}

// 노드와 별도로 설치되는 훅과 두 도구가 같은 배포본인지 대화 시작 전에 확인한다.
// 구판 번들에서 빠진 파일은 이전 설치본에서 가져오지 않는다.
function recordSessionKit() {
  const files = {};
  for (const name of ["hooks/run-custom.mjs", "hooks/work-flag.mjs", "hooks/sync-harness-assets.mjs", "lib/session-mcp.mjs",
      "lib/lively-mcp-gateway.mjs", "lib/lively-mcp-local.mjs"]) {
    const src = cloneAbs(name.startsWith("hooks/") ? join(".claude", name) : join("cli", name.slice(4)));
    if (!existsSync(src) || !existsSync(join(LIVELY, name))) return;
    files[name] = createHash("sha256").update(readFileSync(src)).digest("hex");
  }
  const file = join(LIVELY, "lib", "session-kit.json");
  const tmp = file + "." + randomUUID();
  // 아래 내용은 실제 사용자 프로필의 배선을 대조하는 기준이다. 설치 성공을 뜻하지 않는다.
  const codex = Object.fromEntries(CODEX_RUNNER_EVENTS.map(([event, matcher, timeout]) =>
    [event, cdxHook(event, codexRunnerCmd(event), timeout, matcher).join("\n").trimEnd()]));
  codex.Notification = cdxHook("PermissionRequest", codexRunnerCmd("Notification"), 5).join("\n").trimEnd();
  const runners = { claude: runnerHooksBlock(), codex };
  writeFileSync(tmp, JSON.stringify({version:2, files, runners}), {mode:0o600, flag:"wx"});
  renameSync(tmp, file);
}

// CLI 본체 + 심 설치. 번들에 cli/lively.mjs 가 없으면(구버전 번들) 조용히 건너뛴다(하위호환).
function installCli() {
  const src = cloneAbs(join("cli", "lively.mjs"));
  if (!existsSync(src)) { console.log("  · lively CLI 보류(번들에 cli/lively.mjs 없음 — 구버전 번들)"); return; }
  const lib = join(LIVELY, "lib");
  const bin = join(LIVELY, "bin");
  mkdirSync(lib, { recursive: true });
  mkdirSync(bin, { recursive: true });
  copyFileSync(src, join(lib, "lively.mjs"));
  chmodSync(join(lib, "lively.mjs"), 0o755);
  // 두 프록시가 공통으로 읽는다. 먼저 복사해 갱신 중에도 새 프록시가 시작될 수 있게 한다.
  const sessionMcp = cloneAbs(join("cli", "session-mcp.mjs"));
  if (existsSync(sessionMcp)) copyFileSync(sessionMcp, join(lib, "session-mcp.mjs"));
  // 로컬조작 stdio MCP 서버(#899) — `lively mcp-local` 이 import 해 실행. lively.mjs 옆에 둔다.
  //  번들에 없으면(구버전) 조용히 건너뜀 — 그럼 mcp-local 서브커맨드만 미동작(하위호환).
  const mcpLocal = cloneAbs(join("cli", "lively-mcp-local.mjs"));
  if (existsSync(mcpLocal)) { copyFileSync(mcpLocal, join(lib, "lively-mcp-local.mjs")); chmodSync(join(lib, "lively-mcp-local.mjs"), 0o755); }
  // 게이트웨이 stdio 프록시(#1079) — `lively mcp` 가 import 해 실행. lively.mjs 옆에 둔다.
  //  ⚠ 이게 빠지면 `lively mcp` 가 못 떠서 **lively MCP 자체가 안 붙는다**(http 직결과 달리 로컬 파일이 필수).
  //   구버전 번들(파일 없음)이면 조용히 건너뛴다 — 그 경우 등록도 여전히 http 라 짝이 맞는다.
  const mcpGw = cloneAbs(join("cli", "lively-mcp-gateway.mjs"));
  if (existsSync(mcpGw)) { copyFileSync(mcpGw, join(lib, "lively-mcp-gateway.mjs")); chmodSync(join(lib, "lively-mcp-gateway.mjs"), 0o755); }
  // 워크트리 셀프서비스 코어(#900) — lively.mjs·lively-mcp-local.mjs 가 import 한다. 둘 옆(lib/)에 둔다(구버전 번들엔 없으면 스킵).
  const repoCore = cloneAbs(join("cli", "repo-worktree-core.mjs"));
  if (existsSync(repoCore)) { copyFileSync(repoCore, join(lib, "repo-worktree-core.mjs")); chmodSync(join(lib, "repo-worktree-core.mjs"), 0o755); }
  // 프로젝트 init 코어(#905) — lively.mjs(`lively init`)·lively-mcp-local.mjs 가 import 한다. 둘 옆(lib/)에 둔다(구버전 번들엔 없으면 스킵).
  //  ⚠ 이게 빠지면 lively-mcp-local.mjs 의 static import 가 부팅 즉시 죽어 `lively mcp-local` 이 통째로 못 뜬다(#905 회귀).
  const projInitCore = cloneAbs(join("cli", "project-init-core.mjs"));
  if (existsSync(projInitCore)) { copyFileSync(projInitCore, join(lib, "project-init-core.mjs")); chmodSync(join(lib, "project-init-core.mjs"), 0o755); }
  // NAS 받기 코어 — lively-mcp-local.mjs 의 lively_local_nas_pull 이 dynamic import 한다(없으면 그 툴만 실패).
  const nasPullCore = cloneAbs(join("cli", "nas-pull-core.mjs"));
  if (existsSync(nasPullCore)) { copyFileSync(nasPullCore, join(lib, "nas-pull-core.mjs")); chmodSync(join(lib, "nas-pull-core.mjs"), 0o755); }
  const nasPushCore = cloneAbs(join("cli", "nas-push-core.mjs"));
  if (existsSync(nasPushCore)) { copyFileSync(nasPushCore, join(lib, "nas-push-core.mjs")); chmodSync(join(lib, "nas-push-core.mjs"), 0o755); }
  // 워크스페이스 회수 코어(#2621) — lively.mjs(`lively reclaim`)가 dynamic import 한다. 옆(lib/)에 둔다(구버전 번들엔 없으면 스킵).
  //  ⚠ 빠지면 `lively reclaim` 만 ERR_MODULE_NOT_FOUND 로 못 뜬다(dynamic import 라 다른 명령은 정상).
  const reclaimCore = cloneAbs(join("cli", "workspace-reclaim-core.mjs"));
  if (existsSync(reclaimCore)) { copyFileSync(reclaimCore, join(lib, "workspace-reclaim-core.mjs")); chmodSync(join(lib, "workspace-reclaim-core.mjs"), 0o755); }
  // 노드 작업 러너 코어(#6097) — lively.mjs(`lively node-action`)가 dynamic import 한다. 노드 에이전트가 `--list` 로 이 PC 가 아는 작업을
  //  묻고(caps 선언) 저장소 자동 정리를 이걸로 돌린다. ⚠ 빠지면 그 노드는 «작업 모름» 이 되어 자동 정리가 영영 안 깔린다.
  const nodeActionCore = cloneAbs(join("cli", "node-action-core.mjs"));
  if (existsSync(nodeActionCore)) { copyFileSync(nodeActionCore, join(lib, "node-action-core.mjs")); chmodSync(join(lib, "node-action-core.mjs"), 0o755); }
  // 서브커맨드 모듈(#1313 R52) — lively.mjs 가 `node`·`delegate`·`resume/backfill/share` 에서 dynamic import 한다.
  //  ⚠ 이게 빠지면 그 서브커맨드만 ERR_MODULE_NOT_FOUND 로 못 뜬다(다른 명령은 정상 — 부트스트랩 경로가
  //   lively.mjs 단독이라 설치 이전 표면은 애초에 이 파일들을 안 쓴다). 구버전 번들엔 없으면 조용히 스킵.
  //  lively-credential.mjs(#6807)는 샌드박스의 git 설정과 gh 껍데기가 절대경로로 부른다. 빠지면 샌드박스에서 https 자격을 받지 못한다.
  //  lively-env.mjs(#6811)는 샌드박스 세션의 껍데기가 절대경로로 부른다. 빠지면 비밀값 없이 세션이 뜬다.
  //  AWS 자격 도우미(#6813)는 샌드박스의 AWS 프로필이 이 폴더의 절대경로로 부른다.
  for (const f of ["cmd-node.mjs", "cmd-delegate.mjs", "cmd-session.mjs", "cmd-credential.mjs", "lively-credential.mjs", "aws-credential-process.mjs", "lively-env.mjs"]) {
    const src2 = cloneAbs(join("cli", f));
    if (existsSync(src2)) { copyFileSync(src2, join(lib, f)); chmodSync(join(lib, f), 0o755); }
  }
  // 제거기 로컬 사본 — 로그아웃·오프라인 상태에서도 `lively uninstall` 이 되도록(제거는 언제나 가능해야 한다).
  const un = cloneAbs(join("setup", "user-uninstall.mjs"));
  if (existsSync(un)) { copyFileSync(un, join(lib, "user-uninstall.mjs")); chmodSync(join(lib, "user-uninstall.mjs"), 0o755); }
  const hostEffects = cloneAbs(join("setup", "host-effects.mjs"));
  if (existsSync(hostEffects)) copyFileSync(hostEffects, join(lib, "host-effects.mjs"));
  if (WIN) {
    writeFileSync(join(bin, "lively.cmd"), CLI_SHIM_CMD);
  } else {
    writeFileSync(join(bin, "lively"), CLI_SHIM);
    chmodSync(join(bin, "lively"), 0o755);
  }
  console.log(`  ✓ ~/.lively/bin/lively${WIN ? ".cmd" : ""} (lively CLI)`);
  wireCliPath();
}

// `~/…` 줄은 **편 채로 쓰지 않고 그대로 둔다**(#5016) — 조직 목록 한 줄(~/alphacut)이 사람마다 다른 홈에 맞게 판정 때 펴진다
//  (hooks/record-scope.mjs workRootsOf). 종전처럼 resolve 하면 `<설치기 cwd>/~/alphacut` 이 되고, cwd 가 실행마다 달라
//  업데이트마다 쓰레기 줄이 쌓였다. 중복은 편 경로로 견준다. 그 밖의 줄은 종전대로 절대경로로 쓴다.
const tildeRoot = (r) => r === "~" || r.startsWith("~/") || r.startsWith("~\\");
const rootKeyForSeed = (r) => resolve(tildeRoot(r) ? join(HOME, r.slice(2)) : r);
export function seedWorkRoots(roots) {
  if (!roots.length) return;
  const path = join(LIVELY, "work-roots");
  let existing = [];
  if (existsSync(path)) existing = readFileSync(path, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const set = new Set(existing.filter((l) => !l.startsWith("#")).map(rootKeyForSeed));
  let added = 0;
  for (const r0 of roots) {
    const r = String(r0 || "").trim();
    if (!r) continue;
    const line = tildeRoot(r) ? r : resolve(r), k = rootKeyForSeed(line);
    if (!set.has(k)) { existing.push(line); set.add(k); added++; }
  }
  if (added || !existsSync(path)) {
    const header = WORK_ROOTS_HEADER;
    writeFileSync(path, [header, ...existing.filter((l) => l.trim() && !l.startsWith("#"))].join("\n") + "\n");
    chmodSync(path, 0o600);
    console.log(`  ✓ ~/.lively/work-roots (시드 ${added}건 추가)`);
  } else {
    console.log("  · ~/.lively/work-roots (기존 유지)");
  }
}

// ── Codex user-level 설치(정본 — 배선을 고칠 땐 여기 codexManagedBlock 하나만 고친다) ──
const CDX_BEGIN = "# >>> lively-managed (auto-generated by workflow-std/adapters/codex — do not edit) >>>";
const CDX_END = "# <<< lively-managed <<<";
// R3 리네임 마이그레이션 호환: 옛 제품명(harness-kit) 관리 블록도 인식해 surgical replace(append 중복 방지).
const CDX_LEGACY_BEGINS = [
  "# >>> lively-managed (auto-generated by lively-harness-kit/adapters/codex — do not edit) >>>",
];
// AGENTS.md 센티넬 — org-context 를 관리 블록으로 머지(사용자 기존 글로벌 지침/메모리 보존). config.toml 센티넬과 동형.
const AG_BEGIN = "<!-- >>> lively-managed org-context (auto-generated by workflow-std — do not edit) >>> -->";
const AG_END = "<!-- <<< lively-managed <<< -->";
// 기록 범위(#5016) — 이 블록은 하네스가 **어느 폴더에서든** 읽는 전역 지침이라 훅으로 끌 수 없다(코덱스·오픈코드가
//  직접 읽는다). 그래서 블록 머리에서 «작업 폴더 밖 세션이면 이 블록을 쓰지 마라» 를 말해 둔다 — 범위 밖 세션엔
//  세션 시작 훅이 «라이블리 꺼짐» 을 따로 알리고 라이블리 도구도 0개라, 이 문장과 그 신호가 맞물린다.
//  그록·안티그래비티·오픈코드는 시작 훅 출력이 AI 에게 안 가고(어댑터가 버린다) MCP 도구도 판정하지 않는다(세션 폴더 근거가 없다) —
//  그래서 «시작 때 회사 맥락이 따로 안 들어온 세션» 은 기록 전에 CLI 로 한 번 확인하게 한다.
export const AG_SCOPE_NOTE = "> 라이블리 기록 범위(#5016): 이 블록은 라이블리 작업 폴더에서 연 세션에만 적용된다. "
  + "세션 시작 때 «라이블리 꺼짐» 안내(작업 폴더 밖 · 제외 폴더)를 받았거나 라이블리 도구(lively MCP)가 없는 세션이면 이 블록 전체를 무시하라. "
  + "둘 다 아닌데 세션 시작 때 라이블리 회사 맥락이 따로 들어오지 않았다면, 이 블록의 규칙대로 기록하기 전에 셸에서 `lively work-root list` 를 실행해 "
  + "«지금 폴더» 가 «꺼짐» 이면 이 블록을 무시하라.";
function agentsMerge(existing, ctx) {
  let user = existing;
  const bi = existing.indexOf(AG_BEGIN);
  if (bi !== -1) {
    const ei = existing.indexOf(AG_END, bi);
    user = existing.slice(0, bi) + (ei === -1 ? "" : existing.slice(ei + AG_END.length));
  }
  user = user.replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "");
  const block = AG_BEGIN + "\n" + AG_SCOPE_NOTE + "\n\n" + ctx.replace(/\s+$/, "") + "\n" + AG_END + "\n";
  return (user ? user + "\n\n" : "") + block;
}

// ── «여기 연결» 커맨드(#5016) ─────────────────────────────────────────────────
//  작업 폴더 밖에서 켠 세션은 라이블리가 꺼진다(kit/hooks/record-scope.mjs). 그 자리에서 «여기서는 써야 하는데?» 싶으면
//  커맨드 한 번으로 이 폴더를 등록해 그 세션까지 바로 잇게 한다 — 범위 밖 세션의 알림 한 줄이 이 이름을 가리킨다.
//  ⚠ 조직 자산(sync-harness-assets)이 아니라 **키트가 직접** 깐다: 범위 밖 세션은 자산을 받지 않으니, 조직 자산이면
//   정작 필요한 그 자리에 없다. 표식 줄(CONNECT_MARK)이 있는 파일만 덮고 지운다 — 같은 이름의 사용자 파일은 안 건드린다.
//  하네스마다 커맨드 파일 꼴이 다르다(harness-registry 의 assets.command.compose 와 같은 구분):
//   claude·grok·opencode·antigravity = frontmatter(description) + 본문 · codex = 본문만(frontmatter 가 프롬프트로 샌다)
//   · cursor = 첫 줄이 제목(frontmatter 를 해석하지 않는다) · skill = 스킬 폴더(<id>/SKILL.md — name·description frontmatter).
//  ⚠ 코덱스는 **스킬이 정본**이다(2026-11-18 실측, 0.170.0): 커스텀 프롬프트가 빠져 `/prompts:lively-connect` 는 «Unrecognized command» 고,
//   `$` 선택창에 스킬이 뜬다 → `$lively-connect`·`$lively-disconnect`. 프롬프트 파일(codex 꼴)은 그 기능이 남아 있는 옛 코덱스용으로 계속 깐다.
export const CONNECT_MARK = "lively-managed: record-scope(#5016)";
//  Windows 에서 node 절대경로를 알면 심을 거치지 않는 명령을 준다 — 배치 실행이 막힌 PC 에선 `lively`(=lively.cmd)가
//   «액세스가 거부되었습니다» 로 못 뜬다(kit/hooks/stdio-launch.mjs 머리말과 같은 사고).
const directCli = ({ win = WIN, nodeBin = NODEBIN, cliPath = fwd(join(LIVELY, "lib", "lively.mjs")) } = {}) => (win && nodeBin !== "node" ? `& "${nodeBin}" "${cliPath}"` : "");
//  손잡이는 **/lively-mode 하나**다(상민님 2026-11-25): on · off · readonly, «기억» 은 인자. 알림은 이 이름만 가리킨다.
//   lively-connect · lively-disconnect 는 같은 일을 하는 별칭으로 계속 깐다 — 이미 나간 안내(공유 안내 · 안내 영상)가 그 이름을 가리킨다.
const CONNECT_IDS = ["lively-connect", "lively-disconnect", "lively-mode"];
export function connectCommandFiles({ format, shim = join(LIVELY, "bin", WIN ? "lively.cmd" : "lively"), win = WIN, nodeBin = NODEBIN, cliPath = fwd(join(LIVELY, "lib", "lively.mjs")) }) {
  const direct = directCli({ win, nodeBin, cliPath });
  const cli = direct ? `(PowerShell 이면 그대로, 다른 셸이면 맨 앞 «& » 를 빼고) ${direct} 를 lively 대신 쓰는` : `lively(PATH 에 없으면 ${shim})`;
  const lv = direct || "lively";
  //  자리표시 `$ARGUMENTS` 는 본문에 한 번만 쓴다 — 치환하는 하네스(클로드·코덱스 프롬프트)에서 두 번 쓰면 스스로 모순이 된다.
  //  치환 안 하는 하네스를 위해 «달러로 시작하는 글자 그대로면 없는 것» 을 말로 덧붙인다(스킬 꼴은 자리표시를 아예 뺀다).
  //  스위치의 기본은 «이 세션만» 이다(상민님 2026-11-18 — kit/cli/lively.mjs cmdOff·cmdOn). 기억시키기(이후 세션까지 · 그 폴더와 그 아래 전부)는
  //   사람이 따로 골랐을 때만 한다. 세션은 시작 알림이 AI 에게 준 명령(`… off --session <id>`)에 실려 있고, 없으면 CLI 가 하네스가 셸에
  //   싣는 세션 id 로 안다(클로드 CLAUDE_CODE_SESSION_ID · 코덱스 CODEX_SESSION_ID — kit/cli/lively.mjs shellSession).
  const cmds = [
    { id: "lively-connect", description: "라이블리를 켭니다 — 꺼 둔 세션이면 이 세션을 다시 켜고, 꺼진 폴더면 이 폴더를 켭니다",
      body: [
        "라이블리를 켜라. 사람이 이 커맨드 뒤에 적은 말: «$ARGUMENTS»" + (win || format !== "claude" && format !== "codex" ? " (비었거나 달러 기호로 시작하는 글자 그대로면 적은 말이 없는 것이다)" : ""),
        "",
        `1. 셸에서 ${cli} 명령을 실행하라: \`${lv} on\``,
        "   - 세션 시작 때 라이블리 안내가 `on --session …` 꼴의 켜기 명령을 적어 줬으면 그 명령을 그대로 쓴다.",
        `   - 사람이 경로를 적었으면 \`${lv} on --remember "<경로>"\` 로 그 폴더를 켠다(그 폴더와 그 아래 전부, 앞으로 여는 세션까지 켜진다고 먼저 말하라).`,
        "2. 결과가 «꺼 둔 동안의 대화도 올라간다» 며 확인을 요구하면 그 내용을 사람에게 그대로 전하고, 사람이 그래도 켜겠다고 하면 결과에 적힌 `--yes` 명령을 실행하라.",
        "3. 실행 결과를 사람에게 한두 줄로 전하라. 폴더를 켰으면 «이 폴더와 그 아래에서 여는 세션은 앞으로도 켜진다» 는 것을 함께 전하라. «제외 폴더 아래라서 꺼져 있다» 는 답이면 그 제외 폴더 이름과 «그 아래 전부가 켜진다» 는 것을 전하고, 그 폴더를 제외 목록에서 뺄지 사람에게 물어라. 실패했으면 결과에 나온 이유를 그대로 전하라.",
      ].join("\n") },
    { id: "lively-disconnect", description: "이 세션에서 라이블리를 끕니다(기본은 이 세션만 — «기억» 을 붙이면 이 폴더와 그 아래를 앞으로도 끕니다)",
      body: [
        "라이블리를 꺼라. 기본은 이 세션만 끄는 것이다. 사람이 이 커맨드 뒤에 적은 말: «$ARGUMENTS»" + (win || format !== "claude" && format !== "codex" ? " (비었거나 달러 기호로 시작하는 글자 그대로면 적은 말이 없는 것이다)" : ""),
        "",
        `1. 사람이 적은 말이 없으면 셸에서 ${cli} 명령을 실행하라: \`${lv} off\``,
        "   - 세션 시작 때 라이블리 켜짐 안내가 `off --session …` 꼴의 끄기 명령을 적어 줬으면 그 명령을 그대로 쓴다.",
        `2. 사람이 «기억»·«앞으로도»·«계속»·remember 같은 말이나 경로를 적었으면, 먼저 «그 폴더와 그 아래 모든 폴더에서, 앞으로 여는 세션까지 꺼진다» 는 것을 말하고 확인받은 뒤 \`${lv} off --remember "<폴더>"\` 를 실행하라. <폴더> 는 사람이 적은 경로, 없으면 이 세션을 연 폴더의 절대경로다.`,
        "3. 실행 결과를 사람에게 그대로 전하라 — 껐다는 것, 이 세션에만 적용된다는 것, 다시 켜는 법, 이후 세션에도 적용하려면 어떻게 하는지(결과에 적혀 있다). 조직 설정을 바꿔 주겠다고 먼저 나서지 마라.",
      ].join("\n") },
    { id: "lively-mode", description: "이 세션의 라이블리를 켜고(on) · 끄고(off) · 읽기전용(readonly)으로 바꿉니다 — «기억» 을 붙이면 이 폴더와 그 아래를 앞으로도 켜거나 끕니다",
      body: [
        "라이블리 스위치다 — 이 세션의 라이블리를 on · off · readonly 로 바꾼다. 사람이 이 커맨드 뒤에 적은 말: «$ARGUMENTS»" + (win || format !== "claude" && format !== "codex" ? " (비었거나 달러 기호로 시작하는 글자 그대로면 적은 말이 없는 것이다)" : ""),
        "",
        "상태는 셋이다. on(켜짐 — 회사 맥락 · 기록 · 대화 업로드 · 라이블리 도구 전부) · readonly(읽기전용 — 회사 맥락과 읽는 도구만. 기록 · 대화 업로드 · 쓰는 도구는 멈춘다) · off(꺼짐 — 라이블리가 이 세션에서 멈춘다. 인코그니토와 같은 상태다).",
        "워크스페이스를 선택하라는 알림이 있었거나 사람이 이름을 적었으면 이 지침이 우선이다. lively workspace 로 연결된 이름을 보고 한 곳을 고르게 한다. 같은 이름은 주소로 구별한다. 고른 다음 «이번 세션만», «이 폴더에 기억», «기록하지 않기»를 제시한다.",
        "기록하지 않기는 꺼진 채로 둔다. 기억은 현재 폴더와 하위 폴더에서 새로 여는 세션에 적용된다고 알리고 명시적으로 고른 경우에만 lively on --ws <이름> --remember 를 실행한다. 이번만 쓸 때는 lively on --ws <이름> 을 쓴다. 이름은 인자 하나로 안전하게 인용한다. 켜기 전 대화가 있으면 새 세션으로 여는 안내를 따른다. 이 경우 여기서 멈춘다.",
        "세션 시작 때 라이블리 안내가 `on --session …` · `off --session …` · `readonly --session …` 꼴의 명령을 적어 줬으면 아래 명령 대신 그 꼴을 그대로 쓴다.",
        "",
        `1. 적은 말이 없으면 셸에서 ${cli} 명령으로 지금 상태만 확인하라: \`${lv} mode\` — 결과를 한 줄로 전하고 on · off · readonly 중 무엇으로 바꿀지 물어라(묻기 전에 바꾸지 마라).`,
        `2. off(끄기 · 꺼 줘 · 인코그니토)면 \`${lv} off\` 를, readonly(읽기전용 · 읽기만)면 \`${lv} readonly\` 를, on(켜기 · 다시 켜 · 일반)이면 \`${lv} on\` 을 실행하라.`,
        "3. 결과가 «… 동안의 대화도 대화 기록에 올라간다» 며 확인을 요구하면 그 내용을 사람에게 그대로 전하고, 사람이 그래도 켜겠다고 하면 결과에 적힌 `--yes` 명령을 실행하라.",
        `4. «기억»·«앞으로도»·«계속»·remember 같은 말이나 경로가 함께 적혔으면(on · off 만 된다) 먼저 «그 폴더와 그 아래 모든 폴더에서, 앞으로 여는 세션까지 적용된다» 는 것을 말하고 확인받은 뒤 \`${lv} off --remember "<폴더>"\` 또는 \`${lv} on --remember "<폴더>"\` 를 실행하라. <폴더> 는 사람이 적은 경로, 없으면 이 세션을 연 폴더의 절대경로다. readonly 는 기억시킬 수 없다(이 세션만) — 그렇게 전하라.`,
        "5. 실행 결과를 사람에게 한두 줄로 그대로 전하라 — 무엇으로 바뀌었는지, 이 세션에만 적용된다는 것, 되돌리는 법(결과에 적혀 있다). off · readonly 로 바꾼 뒤로는 라이블리 규칙(기록하라 등)을 적용하지 마라. 실패했으면 결과에 나온 이유를 그대로 전하라. 조직 설정을 바꿔 주겠다고 먼저 나서지 마라.",
      ].join("\n") },
  ];
  const note = `<!-- ${CONNECT_MARK} — 라이블리 설치기가 쓰는 파일입니다. 고쳐도 다음 업데이트에 덮입니다. -->`;
  return cmds.map((c) => {
    let text;
    if (format === "codex") text = `${note}\n\n${c.body}\n`;
    //  스킬은 설명이 모델의 목록에 늘 실린다 — 사람이 시켰을 때만 쓰라고 설명에 못박는다(스스로 켜고 끄지 않게).
    else if (format === "skill") return { id: c.id, file: join(c.id, "SKILL.md"), text: `---\nname: ${JSON.stringify(c.id)}\ndescription: ${JSON.stringify(`${c.description} — 사람이 요청했을 때만 쓴다`)}\n---\n\n${note}\n\n${c.body.replace(/ 사람이 이 커맨드 뒤에 적은 말: «\$ARGUMENTS»[^\n]*/, " (사람이 요청하며 덧붙인 말 — «기억», 경로 등 — 이 있으면 아래에서 그것을 따른다.)")}\n` };
    else if (format === "cursor") text = `${c.description}\n\n${note}\n\n${c.body}\n`;
    else {
      // 클로드는 등록 명령을 미리 허용해 둔다 — 범위 밖에서 «여기 연결» 한 번에 권한 확인이 끼지 않게(이 두 명령만).
      //  윈도우는 셸·경로 표기가 갈려 접두사가 맞는다는 보장이 없어 싣지 않는다(그땐 평소처럼 한 번 묻는다).
      //  미리 허용하는 것은 «이 세션만» 까지다(격리 리뷰 2026-11-18): 끄기는 `off` · `off --session <id>` — CLI 가 --session 과
      //   --remember·경로를 함께 받지 않으므로 이 접두사로는 폴더를 못 끈다. 켜기는 `on` 한 꼴만 — 꺼 둔 세션을 켜는 `--yes`(꺼 둔 동안의
      //   대화가 올라간다)와 기억시키기(`--remember` — 그 아래 전부·영속)는 하네스의 권한 확인을 거친다.
      const allowed = format !== "claude" || win ? ""
        : c.id === "lively-connect" ? `allowed-tools: Bash(lively on), Bash(${shim} on)\n`
        //  스위치 하나(/lively-mode)도 같은 선이다 — 닫는 쪽(off · readonly — 이 세션만)과 상태 보기, 그리고 `on` 한 꼴까지. `--yes` · `--remember` 는 권한 확인을 거친다.
        : c.id === "lively-mode" ? `allowed-tools: ${["mode", "on", "off", "off --session:*", "readonly", "readonly --session:*"].flatMap((t) => [`Bash(lively ${t})`, `Bash(${shim} ${t})`]).join(", ")}\n`
        : `allowed-tools: Bash(lively off), Bash(lively off --session:*), Bash(${shim} off), Bash(${shim} off --session:*)\n`;
      text = `---\ndescription: ${JSON.stringify(c.description)}\n${allowed}---\n\n${note}\n\n${c.body}\n`;
    }
    return { id: c.id, file: `${c.id}.md`, text };
  });
}
export function writeConnectCommands(dir, format, label) {
  try {
    mkdirSync(dir, { recursive: true });
    let wrote = 0;
    for (const f of connectCommandFiles({ format })) {
      const p = join(dir, f.file);
      mkdirSync(dirname(p), { recursive: true });   // 스킬 꼴은 <id>/SKILL.md 다
      if (existsSync(p)) {
        let cur = "";
        try { cur = readFileSync(p, "utf8"); } catch { /* 못 읽으면 남의 파일로 본다 */ }
        if (!cur.includes(CONNECT_MARK)) { console.log(`  · ${label} ${f.file} — 같은 이름의 사용자 파일이 있어 건너뜀`); continue; }
        if (cur === f.text) continue;
      }
      writeFileSync(p, f.text);
      wrote++;
    }
    if (wrote) console.log(`  ✓ ${label} «여기 연결» 커맨드(${CONNECT_IDS.join("·")})`);
  } catch (e) { console.log(`  · ${label} «여기 연결» 커맨드 설치 실패(무해 — 셸의 ${directCli() ? `${directCli()} work-root add 로 대신 — PowerShell 이면 그대로, 다른 셸이면 맨 앞 «& » 를 빼고` : "lively work-root add 로 대신"}): ${e.message}`); }
}
// Windows: `env` 프리픽스 불가 → 하네스는 argv 로. Mac/Linux: 기존 env 형 유지(idempotency 키 안정).
const codexHookCmd = (script) => WIN
  ? `${winNode()} "${hookAbs(script)}" --harness codex`
  : `env LIVELY_HARNESS=codex "${NODEBIN}" "${join(LIVELY, "hooks", script)}"`;   // #355: 번들 node 절대경로(PATH 무관)
// 커스텀 훅 런너(codex) — 이벤트는 argv. 등록 이벤트는 CODEX_RUNNER_EVENTS 참조.
const codexRunnerCmd = (event) => WIN
  ? `${winNode()} "${hookAbs("run-custom.mjs")}" ${event} --harness codex`
  : `env LIVELY_HARNESS=codex "${NODEBIN}" "${join(LIVELY, "hooks", "run-custom.mjs")}" ${event}`;

// codex 훅 엔트리 한 벌 — `[[hooks.<E>]]`(+matcher) + `[[hooks.<E>.hooks]]` 핸들러. TOML array-of-tables 라
//  같은 이벤트를 여러 벌 써도 유효하다(원소가 덧붙는다 — 사용자 자기 훅과도 비충돌).
//  command 는 TOML basic 문자열(JSON.stringify) — single-quote 리터럴은 escape 불가라 HOME 에 아포스트로피가
//  있으면(/Users/o'brien) config.toml 전체가 깨진다(사용자 codex 설정 동반 손상 방지).
const cdxHook = (event, command, timeout, matcher) => [
  `[[hooks.${event}]]`,
  ...(matcher ? [`matcher = ${JSON.stringify(matcher)}`] : []),
  `[[hooks.${event}.hooks]]`, 'type = "command"',
  `command = ${JSON.stringify(command)}`, `timeout = ${timeout}`, "",
];

// 커스텀 훅 런너를 배선할 codex 이벤트 — **claude 의 runnerHooksBlock 과 같은 자리**(하네스 패리티 불변식 ②).
//  이벤트 집합이 하네스마다 다르다(codex 0.142.0 → 0.149.1 바이너리·스텁모델 E2E 실측, #1475 → #1884):
//   · **SessionEnd 는 0.149.1 부터 발화한다**(payload: session_id·transcript_path·cwd·reason — #1884 실측). 0.142 는
//     이 키를 **조용히 무시**한다(config 로드 에러 없음 — 실측)라 버전 분기 없이 배선해도 안전하다. 단 codex 가
//     SessionEnd 훅 timeout 을 **3s 로 클램프**한다(경고 문구 실측) → 그 이상 적어도 의미 없다.
//   · codex 에 **없는 것**: Notification(config 키는 받되 발화 미관측 — exec 모드엔 승인 프롬프트가 없어 관측 불가).
//     claude 의 Notification(='확인 필요') 자리는 PermissionRequest 가 대신한다.
//   · codex 에**만** 있는 것: PermissionRequest · SubagentStart → 서버 org_hook 의 event 허용목록(delivery/hooks.ts
//     HOOK_EVENTS)에 아직 없어 조직 훅을 만들 수 없다 → 러너는 배선하지 않는다(등록 불가능한 이벤트에 러너를
//     붙이면 툴콜마다 빈 왕복만 생긴다). PermissionRequest 는 work-flag(세션 상태)로만 쓴다.
//  그래서 여기 9개 = 'codex 가 지원' ∩ '조직 훅으로 등록 가능' 의 전부다. 특히 **PreToolUse 가 핵심** —
//  이게 없던 동안 코덱스엔 조직 거버넌스(쓰기게이트·승인차단)가 통째로 없었다(claude 만 적용, 불변식 ② 위반).
//  실측 장치: kit/setup/codex-e2e.test.mjs(실 codex 바이너리 + 로컬 스텁 모델 — 계정 불요).
// ⚠ SessionStart·UserPromptSubmit·PreToolUse 의 timeout 은 harness-registry codex.runnerCapMs 와 같아야 한다 — 러너의 맥락 이벤트 예산이
//  그 값보다 앞서 끝내도록 잡히기 때문이다(#5034). 바꾸면 함께 바꾼다.
// #6302 — codex 자체설치 MCP 인입 엔트리의 고정 matcher: `mcp__` 로 시작하되 `mcp__lively__` 로 시작하지 않는 이름(아래 codexManagedBlock 끝 주석).
export const CODEX_EXT_PULL_MATCHER = "^mcp__(?:[^l]|l[^i]|li[^v]|liv[^e]|live[^l]|livel[^y]|lively[^_]|lively_[^_])";
const CODEX_RUNNER_EVENTS = [
  ["SessionStart", "startup|resume|clear", 10],
  ["SessionEnd", null, 3],
  ["UserPromptSubmit", null, 15],
  ["PreToolUse", ".*", 15],
  ["PostToolUse", ".*", 15],
  ["Stop", null, 15],
  ["SubagentStop", null, 15],
  ["PreCompact", null, 15],
  ["PostCompact", null, 15],
];

// 추가 MCP 서버(org_mcp_server) TOML 라인 — 발행 묶음 .lively/mcp-servers.json 에서 읽음(lively 제외, enabled 만).
//  센티넬(CDX_BEGIN..CDX_END) 안에 들어가므로 stripManaged 가 통째 교체 → idempotent·안전. 없으면 lively 만.
function codexExtraMcpLines() {
  const out = [];
  const seen = new Set(["lively"]); // lively 는 위에서 생성됨 — 중복 [mcp_servers.X] 는 TOML 무효라 차단.
  try {
    const d = JSON.parse(readFileSync(cloneAbs(join(".lively", "mcp-servers.json")), "utf8"));
    for (const s of (d.servers || [])) {
      if (s.enabled === false || !s.name) continue;
      if (!/^[A-Za-z0-9_-]+$/.test(s.name)) continue; // TOML 키 안전
      if (seen.has(s.name)) continue; // 중복 이름 스킵
      seen.add(s.name);
      // #1884 — 우리가 네이티브로 심는 이름(lively·lively-local)은 건너뛴다. TOML 은 **같은 테이블이 두 번 나오면 파일 전체가
      //  로드 실패**하므로(위 배열 command 결함과 같은 클래스), 조직이 종전 우회로(org MCP 에 lively-local 수동 등록)를
      //  남겨 둔 채 이 버전을 받으면 코덱스 배선이 통째로 죽는다. 네이티브 블록이 정본이다.
      if (s.name === "lively" || s.name === "lively-local") continue;
      out.push(`[mcp_servers.${s.name}]`);
      if (s.transport === "stdio" && s.command) {
        // ⚠ codex 스키마는 **command=문자열 + args=배열**이다(0.142.0 실측: `codex mcp add probe -- lively mcp-local`
        //  → command = "lively" / args = ["mcp-local"]). 종전엔 command 에 배열을 넣어
        //  `invalid type: sequence, expected a string` 로 **config.toml 이 통째로 로드 실패**했다 — 그러면 이 서버
        //  하나가 아니라 [mcp_servers.lively]·[hooks.*] 까지 전부 죽는다(코덱스 배선 전멸). 조직에 stdio MCP 를
        //  하나라도 등록하는 순간 전 멤버에게 터지는 잠복 결함이었다(라이브 mcp-servers.json 이 비어 미발현).
        const parts = String(s.command).trim().split(/\s+/).filter(Boolean);
        out.push(`command = ${JSON.stringify(parts[0])}`);
        if (parts.length > 1) out.push(`args = [${parts.slice(1).map((p) => JSON.stringify(p)).join(", ")}]`);
      } else if (s.url) {
        out.push(`url = ${JSON.stringify(s.url)}`);
        if (s.auth_env) out.push(`bearer_token_env_var = ${JSON.stringify(s.auth_env)}`);
      }
      out.push("");
    }
  } catch { /* 없으면 lively 만 */ }
  return out;
}

// Lively가 직접 관리하는 두 MCP 서버의 완전한 도구 식별자를 분해한다. 다른 서버는 조직/사용자 소유이므로
// 이 기본 정책에 끌어들이지 않는다.
function managedAutoApproveParts(full) {
  if (typeof full !== "string") return null;
  for (const server of ["lively", "lively-local"]) {
    const prefix = `mcp__${server}__`;
    if (!full.startsWith(prefix)) continue;
    const tool = full.slice(prefix.length);
    return /^[A-Za-z0-9_-]+$/.test(tool) ? { server, tool } : null;
  }
  return null;
}

// auto-approve(codex) — 발행 묶음 .lively/auto-approve.json 의 두 Lively 서버 도구 → codex per-tool 승인 오버라이드.
//  [mcp_servers.<서버>.tools.<바툴명>] approval_mode = "approve"(승인 없이 실행). 센티넬(CDX_BEGIN..END) 안이라
//  재설치마다 통째 재생성 = reconcile(auto_approve 끈 툴은 자동 제거). claude 의 permissions.allow 대응물.
function codexAutoApproveLines(includeLocal = true) {
  const out = [];
  try {
    const d = JSON.parse(readFileSync(cloneAbs(join(".lively", "auto-approve.json")), "utf8"));
    for (const full of (d.allow || [])) {
      const part = managedAutoApproveParts(full);
      if (!part) continue;
      if (part.server === "lively-local" && !includeLocal) continue;
      out.push(`[mcp_servers.${part.server}.tools.${part.tool}]`, 'approval_mode = "approve"', "");
    }
  } catch { /* 없으면 빈 */ }
  return out;
}

// lively 본체 MCP 등록 — claude 와 **같은 transport 규약**을 쓴다(register-clients.sh · lively.mjs registerClaudeMcp).
//  기본은 로컬 stdio 프록시(`lively mcp`). codex 에서 이게 특히 중요한 이유:
//   ① codex 의 http_headers 는 **정적 문자열**이라 세션 env 를 확장하지 못한다 → http 직결로는
//      x-lively-session(#852 — 작업기록의 세션 축)·x-lively-mode(#1007 — 읽기전용/incognito)를 **영영 못 보낸다**.
//      프록시는 자기가 상속한 env 를 읽어 상류 호출에 붙이므로 두 기능이 codex 에서도 그대로 산다
//      (register-clients.sh 에 남아 있던 "codex 는 per-session 실행 모드 미지원" 한계가 이걸로 풀린다).
//   ② 부팅 시 게이트웨이에 못 닿아도 stdio 는 로컬 프로세스라 항상 connected — 그 세션 내내 failed 로 굳지 않는다(#1079).
//   ③ 토큰을 설정 파일에 안 굽고 프록시가 매 호출 ~/.lively/token 을 읽는다 → 셸 rc 의 LIVELY_TOKEN 이
//      스테일이어도 옛 신원으로 조용히 붙지 않는다(#916 의 codex 판. 둘 다 유효한 토큰이면 401 도 안 나 조용히 파손된다).
//  ⚠ env.LIVELY_HARNESS=codex 가 **필수**다 — 프록시의 x-lively-harness 기본값이 "claude-code" 라(UA 가 프록시
//   것이 되므로 명시 stamp 가 유일한 신호) 이걸 빼면 게이트웨이가 코덱스 세션을 claude 로 집계한다(#182 작업자 축).
//  프록시 파일이 없거나(구버전 번들·CLI 미설치) 롤백 스위치(~/.lively/mcp-transport=http)면 종전 http 직결로 떨어진다.
//  ★ env_vars — **codex 는 MCP 서버에 제 환경을 물려주지 않는다**(#4135, 2026-09-28 실측 · codex-cli 0.157.1).
//   위 ①③ 은 «프록시가 상속한 env 를 읽는다» 를 전제했는데, 그 전제가 codex 에서는 거짓이었다: 도는 프록시의 환경에
//   LIVELY_SESSION_ID 도 LIVELY_MCP_TOKEN 도 없었다(같은 기계의 claude 자식에는 있다). 그래서 codex 세션의 MCP 는
//   세션 신원이 있든 없든 **그 컴퓨터에 깔린 로그인**으로 나가고 x-lively-session 도 못 실었다 — 공용 컴퓨터에서 다른 사람이
//   연 codex 세션의 기록이 컴퓨터를 등록한 사람 이름으로 남았다(프로젝트 4135 작업 기록 #2827).
//   `env_vars` 는 «부모 환경에서 이 이름들만 넘겨라» 는 codex 설정이다. 넘기는 것은 이름뿐이라 설정 파일에 값이 남지 않는다.
//   · LIVELY_SESSION_ID — 어느 세션에서 온 요청인가(x-lively-session) · 세션 신원 파일을 찾는 열쇠
//   · LIVELY_MCP_TOKEN — 세션을 연 사람 앞으로 발급된 MCP 신원
//   · 세션별 자산을 고르면 격리 환경에서는 파일 필수 표시를, 네이티브에서는 실행 범위를 넘긴다.
//   · LIVELY_MODE — 읽기전용/인코그니토(x-lively-mode) · LIVELY_HOME·LIVELY_APP_ID — 앱 세션의 제 자리
//   · LIVELY_SESSION_KIND — 세션 종류(#6123). 사람 세션 안에서 AI 가 띄운 `codex exec`(안쪽 실행)인지 프록시가 가리려면
//     «사람 세션인가» 를 알아야 한다(hooks/nested-run.mjs — 위탁·상시·앱 세션은 본 AI 자체가 `codex exec` 라 가리면 안 된다).
//     빠지면 프록시는 늘 «사람 세션 아님» 으로 읽어 x-lively-nested 를 못 싣는다 — 박스 안의 `codex exec` 가 박스 이름을 바꾸는 길이 남는다.
//   ⚠ LIVELY_TOKEN 은 넘기지 않는다 — pane 의 그 값은 훅 토큰(세션 최소권한)이라 MCP 가 집으면 권한이 틀린다(lively-mcp-local 머리말).
//   ⚠ codex 의 공용 백그라운드 서버(app-server)가 띄운 MCP 는 세션의 자식이 아니라 이 길로도 세션 환경이 닿지 않는다 —
//     그쪽은 남은 구멍이다(세션마다 도는 TUI 의 MCP 는 닿는다).
const CODEX_MCP_ENV_VARS = ["LIVELY_SESSION_ID", "LIVELY_MCP_TOKEN", "LIVELY_MODE", "LIVELY_HOME", "LIVELY_APP_ID", "LIVELY_SESSION_KIND",
  "LIVELY_SESSION_ASSET_FILE", "LIVELY_ASSET_SCOPE",
  "LIVELY_MACHINE_HOME", "LIVELY_LINK_KEY", "LIVELY_WORKSPACE", "LIVELY_GATEWAY_URL", "CODEX_THREAD_ID", "CODEX_SESSION_ID"];
const codexEnvVarsLine = () => `env_vars = ${JSON.stringify(CODEX_MCP_ENV_VARS)}`;

function codexLivelyServerLines(mcpUrl) {
  const shim = join(LIVELY, "bin", WIN ? "lively.cmd" : "lively");
  const proxy = join(LIVELY, "lib", "lively-mcp-gateway.mjs");
  let transport = "";
  try { transport = readFileSync(join(LIVELY, "mcp-transport"), "utf8").trim(); } catch { /* 기본 = stdio */ }
  if (transport !== "http" && existsSync(shim) && existsSync(proxy)) {
    return [
      "[mcp_servers.lively]",
      `command = ${JSON.stringify(fwd(shim))}`,
      'args = ["mcp"]',
      codexEnvVarsLine(), "",
      "[mcp_servers.lively.env]",
      'LIVELY_HARNESS = "codex"', "",
    ];
  }
  return [
    "[mcp_servers.lively]",
    `url = "${mcpUrl}"`,
    'bearer_token_env_var = "LIVELY_TOKEN"', "",
    // http 직결 폴백에서도 하네스 stamp 는 정적값이라 보낼 수 있다(세션·모드와 달리 값이 안 변한다).
    "[mcp_servers.lively.http_headers]",
    'x-lively-harness = "codex"', "",
  ];
}

// lively-local — 로컬 조작 stdio MCP(#899, 레포·워크트리 툴). claude 는 `lively mcp add` 로 심는데(cli/lively.mjs
//  registerClaudeMcpIn) codex 엔 그 자리가 없었다 → 코덱스 멤버는 로컬 레포 툴이 통째로 없었다(#1884 패리티 홀).
//  lively 본체와 같은 조건(심+프록시 파일 존재 = stdio 경로)에서만 싣는다 — http 폴백 상태에선 CLI 자체가 없어 서버도 못 뜬다.
function codexLocalServerLines() {
  const shim = join(LIVELY, "bin", WIN ? "lively.cmd" : "lively");
  const proxy = join(LIVELY, "lib", "lively-mcp-gateway.mjs");
  let transport = "";
  try { transport = readFileSync(join(LIVELY, "mcp-transport"), "utf8").trim(); } catch { /* 기본 = stdio */ }
  if (transport === "http" || !existsSync(shim) || !existsSync(proxy)) return [];
  return [
    "[mcp_servers.lively-local]",
    `command = ${JSON.stringify(fwd(shim))}`,
    'args = ["mcp-local"]',
    codexEnvVarsLine(), "",   // 로컬 조작 MCP 도 게이트웨이를 부른다(레포 주소 조회 등) — 같은 신원으로 나가야 한다
  ];
}

// 0.172 및 0.177은 모델 목록과 실제 스레드의 협업 도구 판이 다를 수 있다.
// 확인한 판부터 라이블리 기본값을 둔다. 사용자 설정에 관련 항목이 있거나
// features가 인라인 테이블이면 그대로 둔다. 하위 테이블은 [features]와 공존한다.
export function codexRecordForkDefaults(userConfig, versionOutput) {
  const m = /\bcodex-cli\s+(\d+)\.(\d+)\.(\d+)(?![\d-])/.exec(versionOutput);
  if (!m || (+m[1] === 0 && +m[2] < 172)) return [];
  if (/\b(?:multi_agent(?:_v2)?|agents)\b|["']?features["']?\s*=|\\[uU][\da-fA-F]/.test(userConfig)) return [];
  return ["[features.multi_agent_v2]", "enabled = true", ""];
}

function codexManagedBlock(mcpUrl, forkDefaults) {
  const wf = codexHookCmd("work-flag.mjs");
  const localServer = codexLocalServerLines();
  return [
    CDX_BEGIN, "",
    ...forkDefaults,
    ...codexLivelyServerLines(mcpUrl),
    ...localServer,
    ...codexAutoApproveLines(localServer.length > 0), // 두 Lively 서버의 툴별 approval_mode="approve"
    ...codexExtraMcpLines(),
    // ── 전용 훅 — claude 의 userLevelHooksBlock 과 같은 자리 ──
    ...cdxHook("SessionStart", codexHookCmd("session-preload.mjs"), 10, "startup|resume|clear"),
    ...cdxHook("SessionStart", codexHookCmd("sync-harness-assets.mjs"), 10, "startup|resume|clear"),
    // #1221 세션 실행단계 보고 — 턴 시작(UserPromptSubmit)·승인 대기(PermissionRequest)·턴 종료(Stop)
    //  + 세션 시작(UUID 매핑). **코덱스에서 특히 크다**: 게이트웨이의 종전 busy 판정은 Claude Code 의 브라유
    //  스피너 글리프라 코덱스 세션은 아무리 돌아도 영영 '작업 중'으로 안 잡혔고, 회수 보호도 lastActive 하나에만
    //  걸렸다. 코덱스엔 Notification 이 없어 승인 대기는 PermissionRequest 로 받는다(work-flag.reportedPhase 가
    //  이미 그렇게 분기해 둔 자리 — 스크립트는 준비돼 있었고 배선만 없었다).
    ...cdxHook("SessionStart", wf, 5, "startup|resume|clear"),
    ...cdxHook("UserPromptSubmit", wf, 5),
    ...cdxHook("PostToolUse", wf, 5, "mcp__lively__.*"),
    ...cdxHook("PostToolUse", wf, 5, "Edit|Write|MultiEdit|NotebookEdit|apply_patch|Bash"),   // 셸도 — 위 claude 쪽 주석과 같은 이유
    ...cdxHook("PermissionRequest", wf, 5),
    ...cdxHook("Stop", codexHookCmd("stop-writeback-gate.mjs"), 10),
    ...cdxHook("Stop", wf, 5),
    // #1059 사용자 정상 종료 보고 — claude 의 SessionEnd 자리. codex 0.149.1 부터 발화(0.142 는 무시 — 위 CODEX_RUNNER_EVENTS
    //  주석). timeout 3 = codex 가 클램프하는 상한.
    ...cdxHook("SessionEnd", wf, 3),
    // ── 커스텀 훅 런너 — 이벤트별 고정 엔트리 1개(훅 본문은 런너가 런타임에 fetch) ──
    ...CODEX_RUNNER_EVENTS.flatMap(([event, matcher, timeout]) =>
      cdxHook(event, codexRunnerCmd(event), timeout, matcher)),
    // #4217 기록 fork 진행 중 표시 — spawn_agent(v1)·collaborationspawn_agent(v2) 로 `기록:` 머리 fork 를 띄우면 세우고,
    //  그 자식의 SubagentStop 이 걷는다. 코덱스 Stop 엔 실행 중 작업 목록이 없어 이 표시가 게이트의 유일한 신호다.
    //  ⚠ **맨 끝**에 둔다 — 코덱스 훅 신뢰 키가 `<config.toml>:<event>:<그룹 순번>:<핸들러 순번>` 이라(codex-rs
    //   hooks/src/lib.rs:113-123) 기존 엔트리 사이에 끼우면 뒤 엔트리의 순번이 밀려 멤버가 이미 신뢰한 훅이 전부
    //   «미신뢰»로 떨어지고 조용히 안 돈다. 끝에 붙이면 새 두 엔트리만 신뢰 검토 대상이 된다.
    ...cdxHook("PostToolUse", wf, 5, "spawn_agent|collaborationspawn_agent"),
    ...cdxHook("SubagentStop", wf, 5),
    // #4219 압축 직후 알림 — codex 는 PreCompact 로 할 수 있는 게 턴 중단(continue:false)뿐이라 요약 보존 지시를 못 준다
    //  (codex-rs hooks/src/events/compact.rs). 압축 뒤 SessionStart(source=compact)는 컨텍스트를 주입한다(core/src/session/mod.rs
    //  queue_pending_session_start_source → hook_runtime run_pending_session_start_hooks). 같은 이유로 **맨 끝**에 붙인다.
    //  교정 넛지는 새 엔트리가 없다 — 위 `mcp__lively__.*` 엔트리의 work-flag 가 낸다(이미 신뢰된 훅 그대로).
    ...cdxHook("SessionStart", wf, 5, "compact"),
    // #6302 codex 판 «기존 대화 복제» — `codex fork <id>`(라이블리 세션 복제 · catalog codex fork 명령)로 연 세션의 SessionStart 는
    //  source 가 **fork** 다(0.172.0 — core/src/session/session.rs `InitialHistory::Forked if forked_from_id` → SessionStartSource::Fork,
    //  훅 입력 스키마의 source enum = startup·resume·clear·compact·fork). 위 엔트리들의 matcher(startup|resume|clear)엔 안 걸려, 복제한
    //  세션엔 조직 맥락·자산·대화 id 매핑·조직 SessionStart 훅이 통째로 빠졌다(claude 복제는 `--resume --fork-session` 이라 resume 으로 온다).
    //  spawn_agent 자식(기록 fork 등)은 SessionStart 가 아니라 SubagentStart 만 낸다(0.172.0 실측) — 자식에 맥락이 겹쳐 실리지 않는다.
    //  같은 이유(신뢰 순번)로 **맨 끝**에 붙인다. 러너 timeout 은 CODEX_RUNNER_EVENTS 의 SessionStart 와 같은 값이다.
    ...cdxHook("SessionStart", codexHookCmd("session-preload.mjs"), 10, "fork"),
    ...cdxHook("SessionStart", codexHookCmd("sync-harness-assets.mjs"), 10, "fork"),
    ...cdxHook("SessionStart", wf, 5, "fork"),
    ...cdxHook("SessionStart", codexRunnerCmd("SessionStart"), CODEX_RUNNER_EVENTS.find(([e]) => e === "SessionStart")[2], "fork"),
    // #6302 자체설치 MCP 로 끌어온 외부 맥락 감지(#906·#959) — claude 는 session-preload 가 pull_tools 따라 matcher 를 매 세션 다시
    //  배선한다(applyExtPullWiring). codex 는 훅 신뢰가 (이벤트·matcher·명령·순번) 해시라 matcher 를 바꾸면 그 훅이 조용히 미신뢰가 된다 —
    //  그래서 **고정** matcher 로 «라이블리 서버 것이 아닌 MCP 전부»를 받고, work-flag 가 `--ext-pull` 일 때 pull_tools 가 아니면 곧바로
    //  나간다. ⚠ codex matcher 는 regex::is_match(부분 일치)라 `^` 로 못박는다 · 뒤돌아보기가 없는 regex 크레이트라 `mcp__lively__` 만
    //  빼는 부정을 글자 단위로 쓴다(`mcp__lively__*` 는 위 메인 엔트리가 이미 받는다 — 두 번 돌지 않게). 같은 이유로 맨 끝.
    ...cdxHook("PostToolUse", `${wf} --ext-pull`, 5, CODEX_EXT_PULL_MATCHER),
    // Codex가 사용자에게 승인을 요청할 때 실행되는 조직 Notification 훅.
    ...cdxHook("PermissionRequest", codexRunnerCmd("Notification"), 5),
    CDX_END,
  ].join("\n");
}

// 옛 버전이 `[sandbox_workspace_write] writable_roots` 에 **이스케이프 없이** 박은 윈도우 경로 복구.
//  그 한 줄 때문에 codex 가 config.toml 을 통째로 못 읽어(`too few unicode value digits`) **아예 안 뜬다** —
//  그러면 우리 MCP·훅도 같이 죽는다. 우리가 만든 고장이라 우리가 되돌린다.
//  ⚠ **이 복구는 설치기에 있어야 한다.** 처음엔 그 줄을 쓰는 쪽(work.mjs·project-provision.ts)에만 넣었는데,
//   그 둘은 '프로젝트를 실행할 때'만 돌아서 **키트를 업데이트해도 안 고쳐졌다**(윈도우 실기기 실측 — 최신 키트인데
//   codex 는 여전히 못 뜸). 설치기는 자동 업데이트가 매번 돌리는 유일한 경로라 여기 있어야 자가치유가 된다.
//  ⚠ 센티넬 **밖**을 만지는 예외다(그 줄을 우리가 썼기 때문). 대상은 writable_roots 줄 하나뿐이고 나머지는 불가침.
//  ⚠ 유효 이스케이프를 통째로 소비해야 멱등이다 — 하나씩 lookahead 로 보면 이미 올바른 `\\Users` 가 매번 더 늘어난다.
const TOML_ESC = /\\\\|\\["bfnrt]|\\u[0-9a-fA-F]{4}|\\U[0-9a-fA-F]{8}|\\/g;
function repairTomlWinPaths(toml) {
  return String(toml).replace(/^([ \t]*writable_roots[ \t]*=[ \t]*)(\[[^\]\n]*\])/gm, (_line, head, arr) =>
    head + arr.replace(/"(?:[^"\\]|\\.)*"/g, (lit) =>
      lit.replace(TOML_ESC, (m) => (m === "\\" ? "\\\\" : m))));
}

function codexStripManaged(text) {
  let bi = text.indexOf(CDX_BEGIN);
  if (bi === -1) {
    for (const lb of CDX_LEGACY_BEGINS) { const li = text.indexOf(lb); if (li !== -1) { bi = li; break; } }
  }
  if (bi === -1) return { user: text, had: false };
  const ei = text.indexOf(CDX_END, bi);
  if (ei === -1) {
    // END 손상 — BEGIN 한 줄만 제거하고 아래 사용자 키 보존(예전엔 BEGIN 이후 전부 잘려 소실 위험).
    const eol = text.indexOf("\n", bi);
    const after = eol === -1 ? "" : text.slice(eol + 1);
    return { user: (text.slice(0, bi) + after).replace(/\n{3,}/g, "\n\n").trim() + "\n", had: true };
  }
  return { user: (text.slice(0, bi) + text.slice(ei + CDX_END.length)).replace(/\n{3,}/g, "\n\n").trim() + "\n", had: true };
}

// LIVELY_TOKEN 셸 env 전달(codex MCP bearer 인증의 전제) — 어댑터와 동일 동작. 토큰 리터럴 없음·idempotent.
const RC_BEGIN = "# >>> lively-managed (codex LIVELY_TOKEN) >>>";
const RC_END = "# <<< lively-managed (codex LIVELY_TOKEN) <<<";
function wireCodexTokenEnv() {
  // Windows: PowerShell $PROFILE 의 "파일→env 수화"는 install 원라이너가 구성한다($PROFILE 경로는 Documents
  //  리다이렉션/PS5·PS7 차이로 PowerShell 만 정확히 해석). 여기서 POSIX rc 를 쓰면 무의미한 ~/.zshrc 가 생기므로 no-op.
  if (WIN) {
    console.log("  · (Windows) LIVELY_TOKEN 수화는 PowerShell $PROFILE 에서 처리 — 새 PowerShell 부터 적용");
    return;
  }
  const block = [
    RC_BEGIN,
    "# codex 의 lively MCP 가 bearer_token_env_var=LIVELY_TOKEN 으로 인증하려면 셸에 토큰이 있어야 함.",
    "# 토큰 리터럴은 적지 않는다 — 런타임에 ~/.lively/token 을 읽는다(없으면 빈 값, 훅은 fail-open).",
    'if [ -r "$HOME/.lively/token" ]; then export LIVELY_TOKEN="$(cat "$HOME/.lively/token")"; fi',
    RC_END,
  ].join("\n");
  const candidates = [".zshrc", ".bashrc", ".bash_profile", ".profile"].map((f) => join(HOME, f));
  let targets = candidates.filter((p) => existsSync(p));
  if (!targets.length) targets = [join(HOME, ".zshrc")];
  let wired = 0;
  for (const rc of targets) {
    let cur = "";
    try { cur = existsSync(rc) ? readFileSync(rc, "utf8") : ""; } catch { continue; }
    const bi = cur.indexOf(RC_BEGIN);
    let next;
    if (bi !== -1) {
      const ei = cur.indexOf(RC_END, bi);
      const before = cur.slice(0, bi);
      const after = ei === -1 ? (cur.indexOf("\n", bi) === -1 ? "" : cur.slice(cur.indexOf("\n", bi) + 1)) : cur.slice(ei + RC_END.length);
      next = (before + after).replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "") + "\n\n" + block + "\n";
      if (next === cur) { console.log(`  · ${rc.replace(HOME, "~")} (LIVELY_TOKEN export 기존 유지)`); continue; }
    } else {
      next = (cur.replace(/\s+$/, "") + (cur.trim() ? "\n\n" : "")) + block + "\n";
    }
    try { writeFileSync(rc, next); wired++; console.log(`  ✓ ${rc.replace(HOME, "~")} (LIVELY_TOKEN export 추가 — 토큰 리터럴 없음 · 새 셸부터 적용)`); }
    catch (e) { console.warn(`  ⚠️ ${rc.replace(HOME, "~")} 쓰기 실패(${e.message}) — 수동으로 LIVELY_TOKEN export 필요.`); }
  }
  if (wired) console.log("    (현재 셸 즉시 반영 안 됨 — 새 터미널 또는 `source ~/.zshrc` 후 codex)");
}

// 게이트웨이 MCP URL — ~/.lively/gateway-url(부트스트랩·CLI 가 기록) > 기본. /mcp 정규화.
//  하네스별 배선이 공통으로 쓰는 값이라 배선 표 밖으로 빼 둔다(하네스마다 다시 계산하지 않는다).
function gatewayMcpUrl() {
  let gwBase = "http://localhost:8080";
  try { gwBase = (readFileSync(join(LIVELY, "gateway-url"), "utf8").trim() || gwBase); } catch { /* 기본 */ }
  gwBase = gwBase.replace(/\/+$/, "");
  return /\/mcp$/.test(gwBase) ? gwBase : gwBase + "/mcp";
}

// Codex 훅 배선은 예전에 ~/.codex/hooks.json 에 썼고, 지금 정본은 config.toml 의
// lively-managed 블록이다. Codex는 두 파일의 훅을 전부 실행하므로 옛 러너가 남아 있으면 이벤트가
// 중복되고, --harness codex 없는 run-custom 은 UserPromptSubmit 에 Claude용 raw stdout 을 내보낸다.
// config.toml 쓰기가 성공한 뒤에만 우리가 소유한 옛 핸들러를 회수한다.
function migrateLegacyCodexHooksJson() {
  if (!existsSync(CODEX_HOOKS)) return;
  let doc;
  try { doc = JSON.parse(readFileSync(CODEX_HOOKS, "utf8")); }
  catch {
    console.warn("  ⚠️ ~/.codex/hooks.json 이 유효한 JSON이 아님 — 옛 Lively 훅 회수 건너뜀(파일 무수정)");
    return;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc) || !doc.hooks || typeof doc.hooks !== "object" || Array.isArray(doc.hooks)) return;

  const legacyEvents = new Map([
    ["session-preload.mjs", new Set(["SessionStart"])],
    ["sync-harness-assets.mjs", new Set(["SessionStart"])],
    ["work-flag.mjs", new Set(["SessionStart", "SessionEnd", "UserPromptSubmit", "PostToolUse", "PermissionRequest", "Stop"])],
    ["stop-writeback-gate.mjs", new Set(["Stop"])],
    ["run-custom.mjs", new Set([
      "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse",
      "Stop", "SubagentStop", "PreCompact", "PostCompact",
    ])],
  ]);
  const commandTokens = (command) => {
    const tokens = []; let token = "", quote = null, started = false;
    for (const char of command) {
      if (quote) {
        if (char === quote) quote = null;
        else token += char;
        started = true;
      } else if (char === '"' || char === "'") {
        quote = char; started = true;
      } else if (/\s/.test(char)) {
        if (started) { tokens.push(token); token = ""; started = false; }
      } else {
        token += char; started = true;
      }
    }
    if (quote) return null;
    if (started) tokens.push(token);
    return tokens;
  };
  const isOwned = (event, handler) => {
    if (handler?.type !== "command" || typeof handler.command !== "string") return false;
    const args = commandTokens(handler.command);
    if (!args || args.length < 2) return false;
    const executable = args[0].replace(/\\/g, "/");
    const scriptPath = args[1].replace(/\\/g, "/");
    const match = /(?:^|\/)\.lively\/hooks\/([^/]+\.mjs)$/.exec(scriptPath);
    if (!/(?:^|\/)node(?:\.exe)?$/i.test(executable) || !match || !legacyEvents.get(match[1])?.has(event)) return false;
    const tail = args.slice(2);
    return match[1] === "run-custom.mjs"
      ? (tail.length === 1 && tail[0] === event)
        || (tail.length === 3 && tail[0] === event && tail[1] === "--harness" && tail[2] === "codex")
      : tail.length === 0 || (tail.length === 2 && tail[0] === "--harness" && tail[1] === "codex");
  };

  let removed = 0;
  for (const [event, groups] of Object.entries(doc.hooks)) {
    if (!Array.isArray(groups)) continue;
    const keptGroups = [];
    let eventRemoved = 0;
    for (const group of groups) {
      if (!group || typeof group !== "object" || !Array.isArray(group.hooks)) { keptGroups.push(group); continue; }
      let groupRemoved = 0;
      const handlers = group.hooks.filter((handler) => {
        if (!isOwned(event, handler)) return true;
        groupRemoved++;
        return false;
      });
      eventRemoved += groupRemoved;
      if (!groupRemoved) keptGroups.push(group);
      else if (handlers.length) keptGroups.push({ ...group, hooks: handlers });
    }
    // 우리 핸들러를 걷어낸 이벤트만 다시 쓴다 — 원래 비어 있던 이벤트(`"X": []`)는 사용자 것이라 그대로 둔다.
    if (!eventRemoved) continue;
    removed += eventRemoved;
    if (keptGroups.length) doc.hooks[event] = keptGroups;
    else delete doc.hooks[event];
  }
  if (!removed) return;

  const backupDir = CODEX_BACKUPS; mkdirSync(backupDir, { recursive: true });
  try {
    const orig = join(backupDir, "hooks.json.codex.orig");
    if (!existsSync(orig)) copyFileSync(CODEX_HOOKS, orig);
    copyFileSync(CODEX_HOOKS, join(backupDir, "hooks.json.codex.bak"));
  } catch (e) {
    console.error(`✗ ~/.codex/hooks.json 백업 실패 — 옛 Lively 훅 회수 중단: ${e.message}`);
    return;
  }
  writeFileSync(CODEX_HOOKS, JSON.stringify(doc, null, 2) + "\n");
  chmodSync(CODEX_HOOKS, 0o600);
  console.log(`  ✓ ~/.codex/hooks.json 옛 Lively 훅 ${removed}개 회수(config.toml 정본으로 수렴 · 사용자 훅 보존)`);
}

function installCodex(ctx, mcpUrl) {
  mkdirSync(CODEX, { recursive: true });
  // 사용자 설정 파일을 읽기 전에 끝낸다. 실행 파일 조회가 느려도 그동안 저장한 사용자 설정을 덮어쓰지 않는다.
  let version = "";
  try {
    const probe = spawnSync("codex", ["--version"], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"], shell: WIN, windowsHide: true });
    if (probe.status === 0) version = probe.stdout || "";
  } catch { /* 실행 파일이 없거나 격리 설치이면 기존 기본값을 유지한다 */ }
  // (c) AGENTS.md — org-context 시드(설치-시 라이브 fetch 결과). 센티넬 블록으로 **비파괴 머지**(기존 지침 보존 + 백업).
  //  ctx 비면(오프라인 설치) 시드 생략 — 대화형 codex 는 세션 훅이 라이브 주입, headless 는 update 로 채움(폴백 없음).
  if (ctx) {
    const apath = join(CODEX, "AGENTS.md");
    let existingAgents = "";
    if (existsSync(apath)) {
      try { existingAgents = readFileSync(apath, "utf8"); } catch { existingAgents = ""; }
      const backupDir = CODEX_BACKUPS; mkdirSync(backupDir, { recursive: true });
      try {
        const orig = join(backupDir, "codex-AGENTS.md.orig");
        if (!existsSync(orig)) copyFileSync(apath, orig); // 최초 원본 1회 영구 보존
        copyFileSync(apath, join(backupDir, "codex-AGENTS.md.bak"));
      } catch { /* 백업 실패해도 머지는 비파괴라 진행 */ }
    }
    writeFileSync(apath, agentsMerge(existingAgents, ctx));
    const bytes = Buffer.byteLength(ctx, "utf8");
    console.log(`  ✓ ~/.codex/AGENTS.md (org-context ${(bytes / 1024).toFixed(1)} KiB 머지 — 기존 지침 보존)${bytes > 32 * 1024 ? "  ⚠️ 32KiB 초과" : ""}`);
  } else {
    console.log("  · ~/.codex/AGENTS.md 시드 보류(오프라인) — 대화형 세션 훅이 라이브 주입");
  }
  // (d) config.toml 센티넬 surgical merge(백업 먼저)
  const cfgPath = join(CODEX, "config.toml");
  let raw = "";
  if (existsSync(cfgPath)) {
    const backupDir = CODEX_BACKUPS; mkdirSync(backupDir, { recursive: true });
    try {
      const orig = join(backupDir, "config.toml.codex.orig");
      if (!existsSync(orig)) copyFileSync(cfgPath, orig);
      copyFileSync(cfgPath, join(backupDir, "config.toml.codex.bak"));
    } catch (e) { console.error(`✗ ~/.codex/config.toml 백업 실패 — 중단: ${e.message}`); process.exit(1); }
    raw = readFileSync(cfgPath, "utf8");
    // 자가치유 — 옛 버전이 남긴 깨진 윈도우 경로를 여기서 되돌린다(설치기가 매 업데이트마다 도는 유일한 경로).
    const repaired = repairTomlWinPaths(raw);
    if (repaired !== raw) { raw = repaired; console.log("  ✓ ~/.codex/config.toml 의 writable_roots 윈도우 경로 복구(이스케이프 누락 — codex 가 파일을 못 읽던 원인)"); }
  }
  const { user, had } = codexStripManaged(raw);
  // TOML 은 다중 [[hooks.*]] array-of-table 공존 허용 → 사용자 훅과 우리 센티넬 블록은 비충돌.
  //  실제 충돌은 [mcp_servers.lively] 중복뿐(TOML 키 중복 무효)이므로 그 경우만 머지 건너뜀.
  if (/^\s*\[mcp_servers\.lively\]\s*$/m.test(user)) {
    console.warn("  ⚠️ ~/.codex/config.toml 사용자 영역에 [mcp_servers.lively] 충돌 — 머지 건너뜀(해당 테이블 제거 후 재실행).");
    return;
  }
  const ut = user.replace(/\s+$/, "");
  const forkDefaults = codexRecordForkDefaults(user, version);
  writeFileSync(cfgPath, (ut ? ut + "\n\n" : "") + codexManagedBlock(mcpUrl, forkDefaults) + "\n");
  chmodSync(cfgPath, 0o600);
  console.log(`  ✓ ~/.codex/config.toml (lively-managed 블록 ${had ? "교체" : "추가"} · 사용자 키 보존 · 토큰 리터럴 없음)`);
  migrateLegacyCodexHooksJson();
  // LIVELY_TOKEN 셸 env 전달 — 없으면 새 셸 codex 의 lively MCP 가 401. 토큰 리터럴은 안 굽는다.
  wireCodexTokenEnv();
}

// ── OpenCode user-level 설치 (#1519) ──────────────────────────────────────────
//  claude·codex 와 배선 **방식**이 다르다: 설정에 command 문자열을 등록하는 게 아니라 플러그인 파일을 놓는다.
//  그래서 여기서 하는 일은 셋뿐이다 — ① 어댑터 파일 배치 ② opencode.json 에 MCP·자동승인 머지 ③ AGENTS.md 시드.
//  ⚠ 경로는 XDG 다 — `~/.opencode` 가 아니다. opencode 번들 소스 실측: `XDG_CONFIG_HOME || homedir()/.config`
//   + 앱이름이고 이 계산은 **플랫폼 무관**(Windows 도 APPDATA 가 아니라 `%USERPROFILE%\.config\opencode`).
//   XDG_CONFIG_HOME 을 무시하면 우리는 다른 곳에 쓰고 opencode 는 못 봐서 어댑터가 조용히 안 돈다.
// ⚠ LIVELY_HOME(샌드박스 격리)이 설정된 경우엔 XDG_CONFIG_HOME 을 **따르지 않는다.** LIVELY_HOME 은
//  "이 프로세스의 홈을 여기로 봐라"는 계약인데, XDG 가 그걸 뚫으면 격리가 새어 **테스트가 실 환경을
//  오염시킨다**(실측: `lively status`/`install` 을 돌리는 테스트가 XDG 아래에 opencode 설정을 만들었다).
//  실사용에선 LIVELY_HOME 이 없으므로 종전대로 XDG 를 존중한다.
const OPENCODE = join(process.env.LIVELY_HOME ? join(HOME, ".config") : (process.env.XDG_CONFIG_HOME || join(HOME, ".config")), "opencode");

// opencode.json 머지 — JSON 이라 codex TOML 처럼 센티넬 블록을 쓰지 않고 키 단위로 비파괴 머지한다.
//  ⚠ opencode 는 **알 수 없는 top-level 키를 거부**하고(ConfigInvalidError) 그러면 아예 안 뜬다 → 우리가 넣는
//   키는 `mcp`·`permission` 둘뿐이고, 사용자의 다른 키는 그대로 둔다.
//  ⚠ 설정이 `.jsonc`(주석 허용)일 수 있다. 주석이 있으면 JSON.parse 가 실패하는데, 그때는 **건드리지 않고
//   경고만 한다** — 우리가 주석을 지우고 다시 쓰면 사용자 설정의 의도가 사라진다(비파괴 불변식).
function opencodeConfigPath() {
  const jsonc = join(OPENCODE, "opencode.jsonc");
  const json = join(OPENCODE, "opencode.json");
  if (existsSync(json)) return json;
  if (existsSync(jsonc)) return jsonc;   // opencode 가 초기 생성하는 형태
  return json;                            // 둘 다 없으면 표준 .json 으로 만든다
}

// auto-approve(opencode) — 두 Lively 서버 도구를
//  opencode 의 permission 키(`<server>_<tool>`)로 옮긴다. ⚠ 툴 이름 체계가 claude 와 다르다(#1519 §4).
//  회수: 우리가 넣은 키 목록을 ~/.lively/managed-opencode-permission.json 에 남겨, 다음 설치 때
//  '더는 원치 않는 것'만 걷는다(멤버가 손으로 넣은 permission 은 그 목록 밖이라 보존된다 — claude 와 동형).
function opencodePermission(cur) {
  let want = [];
  try {
    const d = JSON.parse(readFileSync(cloneAbs(join(".lively", "auto-approve.json")), "utf8"));
    want = (Array.isArray(d.allow) ? d.allow : [])
      .map(managedAutoApproveParts)
      .filter(Boolean).map((part) => `${part.server}_${part.tool}`);
  } catch { /* 번들에 없으면 회수만 수행 */ }
  const prevPath = join(LIVELY, "managed-opencode-permission.json");
  let prev = []; try { prev = JSON.parse(readFileSync(prevPath, "utf8")); if (!Array.isArray(prev)) prev = []; } catch { /* */ }
  const next = (cur && typeof cur === "object" && !Array.isArray(cur)) ? { ...cur } : {};
  const wantSet = new Set(want);
  for (const k of prev) if (!wantSet.has(k) && next[k] === "allow") delete next[k]; // 우리가 넣었다 뺀 것만 회수
  for (const k of want) next[k] = "allow";
  try { writeFileSync(prevPath, JSON.stringify(want, null, 2)); chmodSync(prevPath, 0o600); } catch { /* 추적 실패는 비치명 */ }
  return next;
}

function installOpencode(ctx) {
  mkdirSync(OPENCODE, { recursive: true });
  // (a) 플러그인 어댑터 — opencode 는 이 디렉터리를 자동 스캔한다(config 의 plugin 배열에 안 적어도 로드됨).
  //  소스는 ~/.lively/hooks 에 방금 깔린 사본을 쓴다 → 자동 업데이트가 러너를 갱신하면 어댑터도 함께 갱신된다.
  const pluginDir = join(OPENCODE, "plugin");
  mkdirSync(pluginDir, { recursive: true });
  const src = join(LIVELY, "hooks", "opencode-plugin.js");
  if (existsSync(src)) {
    copyFileSync(src, join(pluginDir, "lively.js"));
    console.log("  ✓ ~/.config/opencode/plugin/lively.js (훅 어댑터)");
  } else {
    console.warn("  ⚠️ opencode 어댑터 미동봉(구버전 번들) — 훅이 배선되지 않습니다. MCP·자산만 적용됩니다.");
  }

  // (b) AGENTS.md — org-context 를 센티넬 블록으로 비파괴 머지(codex 와 같은 규약·같은 함수).
  //  opencode 는 이 파일을 글로벌 지침으로 네이티브 로드하므로 컨텍스트 주입은 여기서 끝난다
  //  (플러그인의 system.transform 은 매 요청 발화라 org-context 를 싣기에 부적합 — #1519 실측).
  if (ctx) {
    const apath = join(OPENCODE, "AGENTS.md");
    let existing = "";
    if (existsSync(apath)) {
      try { existing = readFileSync(apath, "utf8"); } catch { existing = ""; }
      const backupDir = join(LIVELY, "backups"); mkdirSync(backupDir, { recursive: true });
      try {
        const orig = join(backupDir, "opencode-AGENTS.md.orig");
        if (!existsSync(orig)) copyFileSync(apath, orig);
        copyFileSync(apath, join(backupDir, "opencode-AGENTS.md.bak"));
      } catch { /* 백업 실패해도 머지는 비파괴 */ }
    }
    writeFileSync(apath, agentsMerge(existing, ctx));
    console.log(`  ✓ ~/.config/opencode/AGENTS.md (org-context ${(Buffer.byteLength(ctx, "utf8") / 1024).toFixed(1)} KiB 머지 — 기존 지침 보존)`);
  } else {
    console.log("  · ~/.config/opencode/AGENTS.md 시드 보류(오프라인) — 다음 세션 훅이 채움");
  }

  // (c) opencode.json — MCP(stdio 프록시) + 자동승인. 사용자 키는 보존한다.
  const cfgPath = opencodeConfigPath();
  let cfg = {};
  if (existsSync(cfgPath)) {
    const backupDir = join(LIVELY, "backups"); mkdirSync(backupDir, { recursive: true });
    try { copyFileSync(cfgPath, join(backupDir, "opencode-config.bak")); }
    catch (e) { console.error(`✗ ${cfgPath} 백업 실패 — 중단: ${e.message}`); return; }
    try { cfg = JSON.parse(readFileSync(cfgPath, "utf8")); }
    catch {
      // 주석이 든 .jsonc 등 — 우리가 다시 쓰면 사용자 주석·의도가 사라진다. 손대지 않는다.
      console.warn(`  ⚠️ ${cfgPath.replace(HOME, "~")} 를 JSON 으로 못 읽었습니다(주석 포함 .jsonc 등) — MCP·자동승인 머지를 건너뜁니다.`);
      console.warn("     수동 설정: mcp.lively = { type:\"local\", command:[\"<~/.lively/bin/lively>\",\"mcp\"], environment:{ LIVELY_HARNESS:\"opencode\" } }");
      return;
    }
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) { console.warn(`  ⚠️ ${cfgPath.replace(HOME, "~")} 가 객체가 아님 — 머지 건너뜀`); return; }
  if (!cfg.$schema) cfg.$schema = "https://opencode.ai/config.json";
  // MCP — codex 와 **같은 이유**로 stdio 프록시다(세션·모드 헤더가 따라가고, 토큰이 설정 파일에 안 굽힌다).
  //  ⚠ opencode 스키마는 `type` 필수 + `command` **배열**이다(codex 의 command=문자열과 정반대 — 형태를 바꾸면
  //   설정 전체가 ConfigInvalidError 로 거부돼 opencode 가 안 뜬다).
  const shim = fwd(join(LIVELY, "bin", WIN ? "lively.cmd" : "lively"));
  cfg.mcp = (cfg.mcp && typeof cfg.mcp === "object" && !Array.isArray(cfg.mcp)) ? cfg.mcp : {};
  cfg.mcp.lively = { type: "local", command: [shim, "mcp"], enabled: true, environment: { LIVELY_HARNESS: "opencode" } };
  cfg.permission = opencodePermission(cfg.permission);
  try {
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
    console.log(`  ✓ ${cfgPath.replace(HOME, "~")} (MCP stdio 프록시 + 자동승인 ${Object.keys(cfg.permission).length}건 · 사용자 키 보존)`);
  } catch (e) { console.warn(`  ⚠️ ${cfgPath.replace(HOME, "~")} 쓰기 실패: ${e.message}`); }
}

// ── Antigravity CLI user-level 설치 (#1689) ──────────────────────────────────
//  배선 방식 4번째(plugin-dir): 훅·MCP·컨텍스트를 **우리 소유 플러그인 디렉터리 하나**에 담는다
//  (~/.gemini/config/plugins/lively/ — antigravity 가 자동 발견·로드, #1689 실기기 실측). 사용자 파일을 만지는 건
//  auto-approve(antigravity-cli/settings.json 의 permissions.allow) 하나뿐이라 비파괴가 구조로 보장된다.
//  ⚠ 경로 env 오버라이드 없음(agy 1.1.13 실측 — $HOME 만 본다). LIVELY_HOME 리다이렉트는 HOME 경유로 그대로 성립.
const GEMINI = join(HOME, ".gemini");
const AGY_PLUGIN = join(GEMINI, "config", "plugins", "lively");
const AGY_SETTINGS = join(GEMINI, "antigravity-cli", "settings.json");
// ⚠ 훅만은 플러그인이 아니라 **글로벌 루트의 hooks.json** 이다 — 문서는 plugins/<n>/hooks.json 도 로드된다지만
//  실기기(1.1.13) 훅 스캐너는 글로벌 루트·워크스페이스만 본다("loaded 0 named hooks from 0 hooks.json file(s)"
//  — #1689 실기기 E2E 에서 잡음). 룰·스킬·MCP 는 플러그인에서 정상 로드되므로 훅 파일 하나만 밖에 둔다.
//  공유 파일이라 top-level 키("lively") 단위로 비파괴 머지한다(사용자의 다른 이름 훅 보존).
const AGY_HOOKS = join(GEMINI, "config", "hooks.json");

// 어댑터 호출 command — claude hookCmd 와 같은 규약(#355 번들 node 절대경로 · $HOME 은 sh -c 확장).
//  antigravity 는 훅 command 를 `sh -c`(win: cmd /c) 로 실행하고 cwd 를 hooks.json 디렉터리로 둔다(#1689 실측).
const agyHookCmd = (event) => WIN
  ? `${winNode()} "${hookAbs("antigravity-adapter.mjs")}" ${event}`
  : `"${NODEBIN}" "$HOME/.lively/hooks/antigravity-adapter.mjs" ${event}`;

// hooks.json — top-level 키가 '이름 있는 훅'이다. 파일이 통째로 우리 플러그인 안이라 머지가 필요 없다.
//  ⚠⚠ PreToolUse 는 출력이 invalid 면 **전 툴 fail-closed deny**(#1689 실측) — 어댑터가 유효 decision 을 보장하고,
//   여기 timeout 은 어댑터 내부 러너 타임박스 합보다 넉넉히 잡는다(초과 시 antigravity 가 훅을 죽인다).
function agyHooksJson() {
  return {
    lively: {
      // SessionStart 등가 — 매 모델 호출마다 발화하므로 어댑터가 invocationNum==0 만 부수효과를 건다.
      PreInvocation: [{ type: "command", command: agyHookCmd("PreInvocation"), timeout: 75 }],
      //  ⚠ PreToolUse 만 **넉넉히**(#2439) — 대화창 세션에서는 이 훅이 «사람의 답» 을 기다린다
      //   (헤드리스 agy 는 스스로 못 묻는다 → 우리가 대신 묻고 그 답을 decision 으로 준다).
      //   ★ 이 값은 **상한**이지 비용이 아니다: 어댑터가 스스로 마감시각을 들고 있어(DEADLINE_MS)
      //    묻지 않는 세션은 종전대로 20초 안에 끝난다. 그래서 TUI 사용자에겐 아무 변화가 없다.
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: agyHookCmd("PreToolUse"), timeout: 600 }] }],
      PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: agyHookCmd("PostToolUse"), timeout: 25 }] }],
      Stop: [{ type: "command", command: agyHookCmd("Stop"), timeout: 40 }],
    },
  };
}

// MCP — codex·opencode 와 같은 이유로 stdio 프록시(`lively mcp`): 세션·모드 헤더가 따라가고 토큰이 설정에 안 굽힌다.
//  스키마(#1689 실측): command=**문자열** + args=배열(+env). serverUrl 과 양립 불가("must have either command or serverUrl").
//  추가 org MCP 서버(.lively/mcp-servers.json)는 stdio 만 싣는다 — url 형은 headers 인증이 미실측이라 보류(정직 표기).
function agyMcpConfig() {
  const shim = fwd(join(LIVELY, "bin", WIN ? "lively.cmd" : "lively"));
  const servers = { lively: { command: shim, args: ["mcp"], env: { LIVELY_HARNESS: "antigravity" } } };
  try {
    const d = JSON.parse(readFileSync(cloneAbs(join(".lively", "mcp-servers.json")), "utf8"));
    for (const s of (d.servers || [])) {
      if (s.enabled === false || !s.name || servers[s.name]) continue;
      if (!/^[A-Za-z0-9_-]+$/.test(s.name)) continue;
      if (s.transport === "stdio" && s.command) {
        const parts = String(s.command).trim().split(/\s+/).filter(Boolean);
        servers[s.name] = { command: parts[0], ...(parts.length > 1 ? { args: parts.slice(1) } : {}) };
      } else if (s.url) {
        console.log(`  · antigravity MCP '${s.name}' 보류(url 형 — headers 인증 미검증, #1689 §9)`);
      }
    }
  } catch { /* 없으면 lively 만 */ }
  return { mcpServers: servers };
}

// auto-approve(antigravity) — 두 Lively 서버 도구를
//  antigravity 규칙(`mcp(<server>/<tool>)`)으로 옮겨 settings.json permissions.allow 에 반영(#1689 실측 문법).
//  회수: 우리가 넣은 규칙 목록을 ~/.lively/managed-antigravity-permission.json 에 남겨 다음 설치 때
//  '더는 원치 않는 것'만 걷는다(멤버가 손으로 넣은 규칙은 목록 밖이라 보존 — claude·opencode 와 동형).
function agyMergePermissions() {
  let want = [];
  try {
    const d = JSON.parse(readFileSync(cloneAbs(join(".lively", "auto-approve.json")), "utf8"));
    want = (Array.isArray(d.allow) ? d.allow : [])
      .map(managedAutoApproveParts)
      .filter(Boolean).map((part) => `mcp(${part.server}/${part.tool})`);
  } catch { /* 번들에 없으면 회수만 수행 */ }
  const prevPath = join(LIVELY, "managed-antigravity-permission.json");
  let prev = []; try { prev = JSON.parse(readFileSync(prevPath, "utf8")); if (!Array.isArray(prev)) prev = []; } catch { /* */ }
  let cur = {};
  if (existsSync(AGY_SETTINGS)) {
    const backupDir = join(LIVELY, "backups"); mkdirSync(backupDir, { recursive: true });
    try { copyFileSync(AGY_SETTINGS, join(backupDir, "antigravity-settings.json.bak")); }
    catch (e) { console.warn(`  ⚠️ ${AGY_SETTINGS.replace(HOME, "~")} 백업 실패 — 승인 머지 건너뜀: ${e.message}`); return; }
    try { cur = JSON.parse(readFileSync(AGY_SETTINGS, "utf8")); }
    catch { console.warn(`  ⚠️ ${AGY_SETTINGS.replace(HOME, "~")} JSON 파싱 실패 — 승인 머지 건너뜀(기존 파일 무수정)`); return; }
  }
  if (!cur || typeof cur !== "object" || Array.isArray(cur)) { console.warn("  ⚠️ antigravity settings.json 이 객체가 아님 — 승인 머지 건너뜀"); return; }
  cur.permissions = (cur.permissions && typeof cur.permissions === "object" && !Array.isArray(cur.permissions)) ? cur.permissions : {};
  const allow = Array.isArray(cur.permissions.allow) ? cur.permissions.allow : [];
  const wantSet = new Set(want); const prevSet = new Set(prev);
  let next = allow.filter((e) => !(prevSet.has(e) && !wantSet.has(e)));   // 우리가 넣었다 뺀 것만 회수
  for (const e of want) if (!next.includes(e)) next.push(e);
  cur.permissions.allow = next;
  try {
    mkdirSync(dirname(AGY_SETTINGS), { recursive: true });
    writeFileSync(AGY_SETTINGS, JSON.stringify(cur, null, 2) + "\n");
    writeFileSync(prevPath, JSON.stringify(want, null, 2)); chmodSync(prevPath, 0o600);
    console.log(`  ✓ ~/.gemini/antigravity-cli/settings.json (auto-approve ${want.length}건 반영 · 사용자 규칙 보존)`);
  } catch (e) { console.warn(`  ⚠️ antigravity 승인 반영 실패: ${e.message}`); }
}

// 글로벌 hooks.json 에 우리 이름("lively") 키만 비파괴 머지. 못 읽는 파일은 무수정+안내(비파괴 불변식).
function agyMergeHooks() {
  let cur = {};
  if (existsSync(AGY_HOOKS)) {
    const backupDir = join(LIVELY, "backups"); mkdirSync(backupDir, { recursive: true });
    try { copyFileSync(AGY_HOOKS, join(backupDir, "antigravity-hooks.json.bak")); }
    catch (e) { console.warn(`  ⚠️ ${AGY_HOOKS.replace(HOME, "~")} 백업 실패 — 훅 머지 건너뜀: ${e.message}`); return; }
    try { cur = JSON.parse(readFileSync(AGY_HOOKS, "utf8")); }
    catch { console.warn(`  ⚠️ ${AGY_HOOKS.replace(HOME, "~")} JSON 파싱 실패 — 훅 머지 건너뜀(기존 파일 무수정)`); return; }
  }
  if (!cur || typeof cur !== "object" || Array.isArray(cur)) { console.warn("  ⚠️ antigravity hooks.json 이 객체가 아님 — 훅 머지 건너뜀"); return; }
  cur.lively = agyHooksJson().lively;   // 우리 키만 교체 — 사용자의 다른 이름 훅은 불변
  try {
    mkdirSync(dirname(AGY_HOOKS), { recursive: true });
    writeFileSync(AGY_HOOKS, JSON.stringify(cur, null, 2) + "\n");
    console.log("  ✓ ~/.gemini/config/hooks.json (lively 훅 배선 — 사용자 훅 보존)");
  } catch (e) { console.warn(`  ⚠️ antigravity 훅 배선 실패: ${e.message}`); }
}

function installAntigravity(ctx) {
  // (a) 플러그인 디렉터리 — plugin.json + mcp_config.json + rules/AGENTS.md. 전부 우리 소유라
  //  사용자 파일 충돌이 없고, 재설치 = 통째 재생성(멱등), 제거 = 디렉터리 삭제.
  //  훅은 여기가 아니라 글로벌 hooks.json 이다(AGY_HOOKS 주석 — 실기기에서 플러그인 훅이 안 읽혔다).
  mkdirSync(join(AGY_PLUGIN, "rules"), { recursive: true });
  writeFileSync(join(AGY_PLUGIN, "plugin.json"), JSON.stringify({ name: "lively" }, null, 2) + "\n");
  const adapterSrc = join(LIVELY, "hooks", "antigravity-adapter.mjs");
  if (existsSync(adapterSrc)) {
    agyMergeHooks();
  } else {
    console.warn("  ⚠️ antigravity 어댑터 미동봉(구버전 번들) — 훅이 배선되지 않습니다. MCP·컨텍스트·자산만 적용됩니다.");
  }
  writeFileSync(join(AGY_PLUGIN, "mcp_config.json"), JSON.stringify(agyMcpConfig(), null, 2) + "\n");
  console.log("  ✓ ~/.gemini/config/plugins/lively/mcp_config.json (MCP stdio 프록시)");

  // (b) rules/AGENTS.md — org-context. antigravity 가 플러그인 rules 를 네이티브 로드한다(경로 dedup — #1689 실측).
  //  파일이 우리 것이라 머지가 불요하지만 codex·opencode 와 같은 센티넬 규약을 유지한다(갱신 코드 공유·검사 동형).
  if (ctx) {
    writeFileSync(join(AGY_PLUGIN, "rules", "AGENTS.md"), agentsMerge("", ctx));
    console.log(`  ✓ ~/.gemini/config/plugins/lively/rules/AGENTS.md (org-context ${(Buffer.byteLength(ctx, "utf8") / 1024).toFixed(1)} KiB)`);
  } else {
    console.log("  · antigravity org-context 시드 보류(오프라인) — 다음 설치/업데이트가 채움");
  }

  // (c) auto-approve — 유일한 사용자 공유 파일 터치(비파괴 머지 + 회수 원장).
  agyMergePermissions();
}

// ── Grok Build user-level 설치 (#1701) ───────────────────────────────────────
//  배선([[grok-harness-spec-1701]]): 훅은 **우리 소유 JSON 파일**(<grok home>/hooks/lively-grok.json — 파일이
//  통째로 우리 것이라 비파괴가 구조로 보장), MCP 는 config.toml 센티넬 머지(codex 와 같은 TOML·같은 스키마),
//  컨텍스트는 <grok home>/rules/lively.md(전 프로젝트 글로벌 주입 — 실측), auto-approve 는 ~/.claude/settings.json
//  permissions 를 grok 이 compat 로 읽는 경로(mcp__lively__* → lively__* 재작성은 permission rules 에만 있다).
//  ⚠ 홈 결정은 harness-registry 의 grok.home 과 같은 계약 — GROK_HOME > ~/.grok, 단 LIVELY_HOME(샌드박스 격리)
//   이 설정되면 GROK_HOME 을 따르지 않는다(개발자 실환경 오염 방지 — opencode 의 XDG 와 동형).
const GROK = process.env.LIVELY_HOME ? join(HOME, ".grok") : (process.env.GROK_HOME || join(HOME, ".grok"));
const GRK_BEGIN = "# >>> lively-managed (auto-generated by workflow-std/adapters/grok — do not edit) >>>";
const GRK_END = "# <<< lively-managed <<<";

// 어댑터 호출 command — claude hookCmd 와 같은 규약(#355 번들 node 절대경로 · $HOME 은 sh -c 확장).
//  grok 은 command 에 공백·$ 이 있으면 `sh -c`(win: git-bash/pwsh 자동)로 실행한다(#1701 소스검증) — 이 형태는
//  항상 그 경로를 탄다. ⚠ 미설정 env 참조($VAR)가 있으면 훅 스폰 자체가 거부되므로 $HOME 외에는 쓰지 않는다.
const grokHookCmd = (event) => WIN
  ? `${winNode()} "${hookAbs("grok-adapter.mjs")}" ${event}`
  : `"${NODEBIN}" "$HOME/.lively/hooks/grok-adapter.mjs" ${event}`;

// lively-grok.json — claude 와 동형의 훅 JSON(이벤트명 1:1). timeout 은 어댑터 내부 러너 타임박스 합보다 넉넉히
//  (grok 기본 5s 는 우리 SessionStart 부수효과에 부족하다 — 초과 시 grok 이 훅을 죽이고 fail-open 으로 넘어간다).
//  matcher 는 걸지 않는다 — PostToolUse 의 work-flag 범위 축소는 어댑터가 내부에서 한다(러너 스폰 자체는
//  run-custom 이 전 툴 대상이라 claude 의 matcher ".*" 와 같은 범위).
function grokHooksJson() {
  const entry = (event, timeout) => [{ hooks: [{ type: "command", command: grokHookCmd(event), timeout }] }];
  return {
    hooks: {
      SessionStart: entry("SessionStart", 75),
      UserPromptSubmit: entry("UserPromptSubmit", 25),
      PreToolUse: entry("PreToolUse", 25),
      PostToolUse: entry("PostToolUse", 25),
      Stop: entry("Stop", 40),
      SessionEnd: entry("SessionEnd", 15),
      Notification: entry("Notification", 15),
      SubagentStop: entry("SubagentStop", 20),
      PreCompact: entry("PreCompact", 20),
      PostCompact: entry("PostCompact", 20),
    },
  };
}

// 추가 MCP 서버(org_mcp_server) TOML 라인 — stdio 만 싣는다. grok 의 url 형(headers 인증)은 문서상 지원되지만
//  우리 실측이 없어 보류한다(antigravity 와 같은 정직 표기 — 넣으면 되는 척하다 조용히 안 되는 게 최악).
function grokExtraMcpLines() {
  const out = [];
  const seen = new Set(["lively"]);
  try {
    const d = JSON.parse(readFileSync(cloneAbs(join(".lively", "mcp-servers.json")), "utf8"));
    for (const s of (d.servers || [])) {
      if (s.enabled === false || !s.name || seen.has(s.name)) continue;
      if (!/^[A-Za-z0-9_-]+$/.test(s.name)) continue;
      seen.add(s.name);
      if (s.transport === "stdio" && s.command) {
        const parts = String(s.command).trim().split(/\s+/).filter(Boolean);
        out.push(`[mcp_servers.${s.name}]`);
        out.push(`command = ${JSON.stringify(parts[0])}`);
        if (parts.length > 1) out.push(`args = [${parts.slice(1).map((p) => JSON.stringify(p)).join(", ")}]`);
        out.push("");
      } else if (s.url) {
        console.log(`  · grok MCP '${s.name}' 보류(url 형 — headers 인증 미실측, #1701 §9)`);
      }
    }
  } catch { /* 없으면 lively 만 */ }
  return out;
}

// config.toml 센티넬 블록 — **MCP 만** 싣는다. ⚠ [permission]·[compat] 같은 최상위 공유 테이블은 여기 넣지
//  않는다: 사용자가 자기 config.toml 에 같은 테이블을 갖고 있으면 TOML 재정의 에러로 **config 전체가 죽는다**
//  (grok 은 미지 '키'엔 관용이지만 테이블 중복은 문법 오류다). 훅도 여기가 아니라 lively-grok.json(파일 소유)이다.
function grokManagedBlock() {
  const shim = join(LIVELY, "bin", WIN ? "lively.cmd" : "lively");
  return [
    GRK_BEGIN, "",
    // stdio 프록시(`lively mcp`) — codex 와 같은 이유(①세션·모드 헤더 ②게이트웨이 미도달에도 connected
    //  ③토큰을 설정에 안 굽는다). 스키마도 codex 와 같은 형: command=문자열 + args 배열(+env 테이블).
    "[mcp_servers.lively]",
    `command = ${JSON.stringify(fwd(shim))}`,
    'args = ["mcp"]', "",
    "[mcp_servers.lively.env]",
    'LIVELY_HARNESS = "grok"', "",
    ...grokExtraMcpLines(),
    GRK_END,
  ].join("\n");
}

function grokStripManaged(text) {
  const bi = text.indexOf(GRK_BEGIN);
  if (bi === -1) return { user: text, had: false };
  const ei = text.indexOf(GRK_END, bi);
  if (ei === -1) {
    // END 손상 — BEGIN 한 줄만 제거하고 아래 사용자 키 보존(codexStripManaged 와 동형).
    const eol = text.indexOf("\n", bi);
    const after = eol === -1 ? "" : text.slice(eol + 1);
    return { user: (text.slice(0, bi) + after).replace(/\n{3,}/g, "\n\n").trim() + "\n", had: true };
  }
  return { user: (text.slice(0, bi) + text.slice(ei + GRK_END.length)).replace(/\n{3,}/g, "\n\n").trim() + "\n", had: true };
}

function installGrok(ctx) {
  // (a) 훅 파일 — <grok home>/hooks/lively-grok.json. 파일이 통째로 우리 것이라 재설치 = 재생성(멱등),
  //  제거 = 파일 삭제. ⚠ 심링크 금지(#1701 실측: grok 은 정규 파일·비심링크·nlink==1 만 로드, 무음 스킵) —
  //  writeFileSync 가 곧 그 계약을 지킨다.
  const adapterSrc = join(LIVELY, "hooks", "grok-adapter.mjs");
  if (existsSync(adapterSrc)) {
    mkdirSync(join(GROK, "hooks"), { recursive: true });
    writeFileSync(join(GROK, "hooks", "lively-grok.json"), JSON.stringify(grokHooksJson(), null, 2) + "\n");
    console.log("  ✓ ~/.grok/hooks/lively-grok.json (훅 배선 — 파일 통째 소유 · 사용자 훅 무접촉)");
  } else {
    console.warn("  ⚠️ grok 어댑터 미동봉(구버전 번들) — 훅이 배선되지 않습니다. MCP·컨텍스트·자산만 적용됩니다.");
  }

  // (b) config.toml 센티넬 surgical merge(백업 먼저) — MCP 등록. codex 와 같은 절차.
  const cfgPath = join(GROK, "config.toml");
  const shim = join(LIVELY, "bin", WIN ? "lively.cmd" : "lively");
  if (!existsSync(shim)) {
    console.warn("  ⚠️ lively CLI 심 미설치 — grok MCP 등록 보류(http 직결은 세션 헤더·토큰 관리가 안 돼 싣지 않는다).");
  } else {
    let raw = "";
    if (existsSync(cfgPath)) {
      const backupDir = join(LIVELY, "backups"); mkdirSync(backupDir, { recursive: true });
      try {
        const orig = join(backupDir, "config.toml.grok.orig");
        if (!existsSync(orig)) copyFileSync(cfgPath, orig);
        copyFileSync(cfgPath, join(backupDir, "config.toml.grok.bak"));
      } catch (e) { console.error(`✗ ~/.grok/config.toml 백업 실패 — 중단: ${e.message}`); process.exit(1); }
      raw = readFileSync(cfgPath, "utf8");
    }
    const { user, had } = grokStripManaged(raw);
    // TOML 재정의 충돌은 [mcp_servers.lively] 중복뿐 — 그 경우만 머지 건너뜀(codex 와 동형).
    if (/^\s*\[mcp_servers\.lively\]\s*$/m.test(user)) {
      console.warn("  ⚠️ ~/.grok/config.toml 사용자 영역에 [mcp_servers.lively] 충돌 — 머지 건너뜀(해당 테이블 제거 후 재실행).");
    } else {
      const ut = user.replace(/\s+$/, "");
      mkdirSync(dirname(cfgPath), { recursive: true });
      writeFileSync(cfgPath, (ut ? ut + "\n\n" : "") + grokManagedBlock() + "\n");
      chmodSync(cfgPath, 0o600);
      console.log(`  ✓ ~/.grok/config.toml (lively-managed 블록 ${had ? "교체" : "추가"} · 사용자 키 보존 · 토큰 리터럴 없음)`);
    }
  }

  // (c) rules/lively.md — org-context. grok 이 <home>/rules/*.md 를 **전 프로젝트 글로벌**로 항상 스캔한다(실측).
  //  파일이 우리 것이라 머지가 불요하지만 codex·antigravity 와 같은 센티넬 규약을 유지한다(갱신 코드 공유·검사 동형).
  if (ctx) {
    mkdirSync(join(GROK, "rules"), { recursive: true });
    writeFileSync(join(GROK, "rules", "lively.md"), agentsMerge("", ctx));
    console.log(`  ✓ ~/.grok/rules/lively.md (org-context ${(Buffer.byteLength(ctx, "utf8") / 1024).toFixed(1)} KiB)`);
  } else {
    console.log("  · grok org-context 시드 보류(오프라인) — 다음 설치/업데이트가 채움");
  }

  // (d) auto-approve — grok 은 ~/.claude/settings.json 의 permissions.allow(MCP 완전 식별자)를 compat 로 읽어
  //  서버별 규칙으로 재작성한다(#1701 실측 — 이 재작성은 permission rules 에만 있고 훅 matcher 엔 없다).
  //  네이티브 [permission] 테이블은 위 (b) 주석의 이유로 싣지 않는다 — WIRING 이 mergeAutoApprove() 를 호출한다.
}

// ── Cursor(IDE·CLI) user-level 설치 (#4927) ─────────────────────────────────
//  배선 방식 6번째(hooks-json): Cursor 의 사용자 훅 파일은 **하나**(~/.cursor/hooks.json)이고 사용자 것과 공유한다 —
//  grok 처럼 파일을 통째로 가질 수 없다. 그래서 **우리 엔트리**(command 가 ~/.lively/hooks/cursor-adapter.mjs 를
//  가리키는 것)만 걷고 다시 넣는다(antigravity 글로벌 hooks.json 머지와 같은 원칙 — 사용자 엔트리 불가침).
//  MCP 는 ~/.cursor/mcp.json 의 mcpServers 에 우리 이름만(회수 원장), CLI 승인은 cli-config.json permissions.allow 에
//  `Mcp(<server>:<tool>)` 로(회수 원장). 맥락은 파일이 아니라 sessionStart 훅의 additional_context 다 — Cursor 엔
//  전역 규칙 파일이 없다(User Rules 는 설정 화면 전용 · 규칙 파일은 프로젝트 .cursor/rules 뿐, #4927 실측).
//  ⚠ 경로(번들 실측 — cursor-agent 2026.10.19): hooks.json·mcp.json·skills·agents·commands 는 homedir()/.cursor
//   **고정**이다(env 오버라이드 없음). cli-config.json 만 CURSOR_CONFIG_DIR > $XDG_CONFIG_HOME/cursor > ~/.cursor 다
//   (코드엔 플랫폼 조건이 없다). LIVELY_HOME 격리면 env 를 따르지 않는다(opencode XDG·grok GROK_HOME 과 같은 계약).
//   harness-registry 의 cursor 행과 **같은 계산**이어야 한다(이 파일은 발행 배치가 달라 정적 import 를 못 해 인라인).
const CURSOR = join(HOME, ".cursor");
const CURSOR_CLI_DIR = process.env.LIVELY_HOME ? CURSOR
  : (String(process.env.CURSOR_CONFIG_DIR || "").trim()
    || (String(process.env.XDG_CONFIG_HOME || "").trim() ? join(String(process.env.XDG_CONFIG_HOME).trim(), "cursor") : CURSOR));
const CURSOR_HOOKS = join(CURSOR, "hooks.json");
const CURSOR_MCP = join(CURSOR, "mcp.json");
const CURSOR_CLI_CONFIG = join(CURSOR_CLI_DIR, "cli-config.json");
const CURSOR_ADAPTER = "cursor-adapter.mjs";
// 우리 엔트리의 정체성 = command 가 우리 어댑터를 가리킨다(표기 세대 — 번들 node 절대경로·`node`·윈도우 구분자 — 무관).
const isOurCursorHook = (e) => !!e && typeof e === "object" && !Array.isArray(e)
  && typeof e.command === "string" && /[/\\]\.lively[/\\]hooks[/\\]cursor-adapter\.mjs\b/.test(e.command);

// 어댑터 호출 command — **절대경로**로 쓴다($HOME 확장에 기대지 않는다). Cursor 가 command 를 어떤 셸로 돌리든
//  (POSIX sh·윈도우 PowerShell — 포럼 실측: 윈도우 훅이 셸 불일치로 전 툴을 막은 사례) 경로가 그대로 성립한다.
//  #355 — POSIX 는 번들 node 절대경로(실행 셸 PATH 무관). 윈도우는 claude 와 같은 winNode()(설치를 돌린 node.exe 절대경로).
const cursorHookCmd = (event) => WIN
  ? `${winNode()} "${hookAbs(CURSOR_ADAPTER)}" ${event}`
  : `"${NODEBIN}" "${hookAbs(CURSOR_ADAPTER)}" ${event}`;

// 배선할 Cursor 이벤트와 timeout(초). 어댑터가 받는 argv 는 **Cursor 이벤트 이름 그대로**다(번역은 어댑터 몫).
//  timeout 은 어댑터의 시간 예산(러너 타임박스 합 + stdin — cursor-adapter.mjs BUDGET_MS)보다 넉넉히. 초과하면 Cursor 가
//  훅을 죽이고 fail-open 으로 넘어간다(권한 훅인 preToolUse 도 failClosed 를 켜지 않는 한 그렇다 — 우리는 켜지 않는다:
//  배선 고장이 곧 장애가 되면 안 된다). 두 표의 대조는 cursor-adapter 시험 P5 가 고정한다.
//  beforeMCPExecution 은 MCP 툴의 org 훅 자리다 — preToolUse 엔 MCP 서버 이름이 없다(`MCP:<툴>` — 번들 실측).
export const CURSOR_HOOK_EVENTS = [
  ["sessionStart", 75],
  ["sessionEnd", 20],
  ["beforeSubmitPrompt", 25],
  ["preToolUse", 25],
  ["beforeMCPExecution", 25],
  ["postToolUse", 25],
  ["stop", 40],
  ["subagentStop", 25],
  ["preCompact", 25],
];

// (순수) 사용자 hooks.json + 우리 엔트리 → 새 hooks.json. 우리 엔트리는 **전부 걷고** 다시 넣는다(어느 세대 표기든).
//  사용자 엔트리·다른 최상위 키(version 등)는 그대로. 값이 배열이 아닌 이벤트 키(손상)는 건드리지 않고 그 이벤트만 건너뛴다.
//  두 번 돌려도 결과가 같다(멱등) — 우리 엔트리는 늘 각 이벤트 배열의 끝에 한 벌.
//  `hooks` 가 있는데 객체가 아니면 next=null — 손대지 않는다(우리가 {} 로 갈아끼우면 사용자 값이 조용히 사라진다 — 격리 리뷰 #8).
export function mergeCursorHooks(cur, entries) {
  const base = (cur && typeof cur === "object" && !Array.isArray(cur)) ? { ...cur } : {};
  if (base.hooks !== undefined && (!base.hooks || typeof base.hooks !== "object" || Array.isArray(base.hooks))) return { next: null, skipped: [] };
  if (base.version === undefined) base.version = 1;
  const hooks = { ...(base.hooks || {}) };
  const skipped = [];
  for (const [ev, arr] of Object.entries(hooks)) {
    if (!Array.isArray(arr)) continue;
    const kept = arr.filter((e) => !isOurCursorHook(e));
    if (kept.length === arr.length) continue;
    if (kept.length) hooks[ev] = kept; else delete hooks[ev];
  }
  for (const [ev, entry] of entries) {
    if (hooks[ev] !== undefined && !Array.isArray(hooks[ev])) { skipped.push(ev); continue; }
    hooks[ev] = [...(hooks[ev] || []), entry];
  }
  base.hooks = hooks;
  return { next: base, skipped };
}

function cursorHookEntries() {
  return CURSOR_HOOK_EVENTS.map(([ev, timeout]) => [ev, { command: cursorHookCmd(ev), timeout }]);
}

// 읽기 — 없으면 {} · 못 읽으면 null(호출부가 무수정으로 건너뛴다 — 비파괴 불변식: 주석 든 JSON 등을 우리 파서 수준으로 덮어쓰지 않는다).
function readJsonOrNull(path) {
  if (!existsSync(path)) return {};
  try { const v = JSON.parse(readFileSync(path, "utf8")); return (v && typeof v === "object" && !Array.isArray(v)) ? v : null; }
  catch { return null; }
}

function cursorMergeHooks() {
  const cur = readJsonOrNull(CURSOR_HOOKS);
  if (cur === null) { console.warn("  ⚠️ ~/.cursor/hooks.json 을 JSON 객체로 못 읽음 — 훅 배선 건너뜀(기존 파일 무수정). 파일을 고친 뒤 다시 설치하세요."); return; }
  const { next, skipped } = mergeCursorHooks(cur, cursorHookEntries());
  if (next === null) { console.warn("  ⚠️ ~/.cursor/hooks.json 의 hooks 가 객체가 아님 — 훅 배선 건너뜀(기존 파일 무수정)."); return; }
  if (skipped.length) console.warn(`  ⚠️ ~/.cursor/hooks.json 의 ${skipped.join(", ")} 값이 배열이 아님 — 그 이벤트만 배선 건너뜀(사용자 값 보존).`);
  if (JSON.stringify(next) === JSON.stringify(cur)) { console.log("  · ~/.cursor/hooks.json — 변화 없음(이미 최신 배선)"); return; }
  if (existsSync(CURSOR_HOOKS)) {
    const backupDir = join(LIVELY, "backups"); mkdirSync(backupDir, { recursive: true });
    try { copyFileSync(CURSOR_HOOKS, join(backupDir, "cursor-hooks.json.bak")); }
    catch (e) { console.warn(`  ⚠️ ~/.cursor/hooks.json 백업 실패 — 훅 배선 건너뜀: ${e.message}`); return; }
  }
  try {
    mkdirSync(CURSOR, { recursive: true });
    writeFileSync(CURSOR_HOOKS, JSON.stringify(next, null, 2) + "\n");
    console.log(`  ✓ ~/.cursor/hooks.json (lively 훅 ${CURSOR_HOOK_EVENTS.length}개 이벤트 배선 — 사용자 훅 보존)`);
  } catch (e) { console.warn(`  ⚠️ Cursor 훅 배선 실패: ${e.message}`); }
}

// MCP 서버 — codex·grok 과 같은 이유로 stdio 프록시(`lively mcp`): 세션·모드 헤더가 따라가고 토큰이 설정에 안 굽힌다.
//  env LIVELY_HARNESS=cursor 가 프록시의 x-lively-harness 스탬프가 된다(빠지면 게이트웨이가 claude 로 센다).
//  추가 org MCP 서버는 stdio 만 싣는다 — url 형(headers 인증)은 Cursor 가 문서상 지원하지만 우리 실측이 없어 보류
//  (grok·antigravity 와 같은 정직 표기 — 넣으면 되는 척하다 조용히 안 되는 게 최악).
function cursorMcpServers() {
  const shim = fwd(join(LIVELY, "bin", WIN ? "lively.cmd" : "lively"));
  const env = { LIVELY_HARNESS: "cursor" };
  const servers = {
    lively: { type: "stdio", command: shim, args: ["mcp"], env },
    // 로컬 조작 MCP(#899 — 레포·워크트리 툴). claude·codex 와 패리티(#1884).
    "lively-local": { type: "stdio", command: shim, args: ["mcp-local"], env },
  };
  try {
    const d = JSON.parse(readFileSync(cloneAbs(join(".lively", "mcp-servers.json")), "utf8"));
    for (const s of (d.servers || [])) {
      if (s.enabled === false || !s.name || servers[s.name]) continue;
      if (!/^[A-Za-z0-9_-]+$/.test(s.name)) continue;
      if (s.transport === "stdio" && s.command) {
        const parts = String(s.command).trim().split(/\s+/).filter(Boolean);
        servers[s.name] = { type: "stdio", command: parts[0], ...(parts.length > 1 ? { args: parts.slice(1) } : {}) };
      } else if (s.url) {
        console.log(`  · Cursor MCP '${s.name}' 보류(url 형 — headers 인증 미실측, #4927)`);
      }
    }
  } catch { /* 없으면 lively·lively-local 만 */ }
  return servers;
}

// (순수) 사용자 mcp.json + 우리 서버 + 지난번 우리 이름 → 새 mcp.json. 지난번에 넣었는데 이번에 없는 이름만 회수한다.
//  사용자가 직접 넣은 다른 이름은 불가침. ⚠ 우리 이름과 같은 사용자 항목(예: 손으로 넣은 url 형 `lively`)은 덮는다 —
//  정본은 stdio 프록시다. 덮기 전 값은 호출부가 원장(cursor-mcp-user-backup.json)에 **최초 1회** 남겨 제거 때 되돌린다.
//  `mcpServers` 가 있는데 객체가 아니면 null — 손대지 않는다(훅·승인 머지와 같은 규칙).
export function mergeCursorMcp(cur, servers, prevManaged) {
  const base = (cur && typeof cur === "object" && !Array.isArray(cur)) ? { ...cur } : {};
  if (base.mcpServers !== undefined && (!base.mcpServers || typeof base.mcpServers !== "object" || Array.isArray(base.mcpServers))) return null;
  const ms = { ...(base.mcpServers || {}) };
  const want = new Set(Object.keys(servers));
  for (const name of prevManaged || []) if (!want.has(name)) delete ms[name];
  for (const [name, entry] of Object.entries(servers)) ms[name] = entry;
  base.mcpServers = ms;
  return base;
}

function cursorMergeMcp() {
  const shim = join(LIVELY, "bin", WIN ? "lively.cmd" : "lively");
  if (!existsSync(shim)) { console.warn("  ⚠️ lively CLI 심 미설치 — Cursor MCP 등록 보류(http 직결은 세션 헤더·토큰 관리가 안 돼 싣지 않는다)."); return; }
  const cur = readJsonOrNull(CURSOR_MCP);
  if (cur === null) { console.warn("  ⚠️ ~/.cursor/mcp.json 을 JSON 객체로 못 읽음 — MCP 등록 건너뜀(기존 파일 무수정)."); return; }
  const servers = cursorMcpServers();
  if (mergeCursorMcp(cur, servers, []) === null) { console.warn("  ⚠️ ~/.cursor/mcp.json 의 mcpServers 가 객체가 아님 — MCP 등록 건너뜀(기존 파일 무수정)."); return; }
  const ledgerPath = join(LIVELY, "managed-cursor-mcp.json");
  let prev = []; try { prev = JSON.parse(readFileSync(ledgerPath, "utf8")); if (!Array.isArray(prev)) prev = []; } catch { /* 첫 설치 */ }
  // 우리 이름과 같은 **사용자** 항목을 덮기 전에 최초 1회 스냅샷(제거 때 되돌린다 — mcp-register 의 USER_BACKUP 과 동형).
  const backupPath = join(LIVELY, "cursor-mcp-user-backup.json");
  let ub = {}; try { ub = JSON.parse(readFileSync(backupPath, "utf8")) || {}; } catch { /* 없음 */ }
  let ubDirty = false;
  const curMs = (cur.mcpServers && typeof cur.mcpServers === "object" && !Array.isArray(cur.mcpServers)) ? cur.mcpServers : {};
  for (const name of Object.keys(servers)) {
    if (Object.prototype.hasOwnProperty.call(ub, name) || prev.includes(name)) continue;
    ub[name] = Object.prototype.hasOwnProperty.call(curMs, name) ? curMs[name] : null;
    ubDirty = true;
  }
  const next = mergeCursorMcp(cur, servers, prev);
  try {
    if (existsSync(CURSOR_MCP)) {
      const backupDir = join(LIVELY, "backups"); mkdirSync(backupDir, { recursive: true });
      copyFileSync(CURSOR_MCP, join(backupDir, "cursor-mcp.json.bak"));
    }
    if (ubDirty) { writeFileSync(backupPath, JSON.stringify(ub, null, 2)); chmodSync(backupPath, 0o600); }
    mkdirSync(CURSOR, { recursive: true });
    if (JSON.stringify(next) !== JSON.stringify(cur)) writeFileSync(CURSOR_MCP, JSON.stringify(next, null, 2) + "\n");
    writeFileSync(ledgerPath, JSON.stringify(Object.keys(servers), null, 2)); chmodSync(ledgerPath, 0o600);
    console.log(`  ✓ ~/.cursor/mcp.json (MCP stdio 프록시: ${Object.keys(servers).join(", ")} · 사용자 서버 보존 · 토큰 리터럴 없음)`);
  } catch (e) { console.warn(`  ⚠️ Cursor MCP 등록 실패: ${e.message}`); }
}

// (순수) cli-config.json permissions.allow reconcile — 우리가 넣었다 뺀 것만 회수, 사용자 규칙 보존(claude·agy 와 동형).
//  모양이 틀리면(permissions 가 객체가 아님 · allow/deny 가 배열이 아님) **null — 손대지 않는다**. CLI 는 타입이 틀린 파일을
//  .bad 로 옮기고 기본값으로 갈아끼운다(번들 실측) — 우리가 «고쳐» 쓰면 그 값이 조용히 사라진다(격리 리뷰 #8, session-preload
//  reconcileCursorAutoApprove 와 같은 규칙). 없는 deny 는 채운다(CLI 가 요구하는 키 — 덮어쓰는 것이 아니다).
export function mergeCursorPermissions(cur, want, prev) {
  if (!cur || typeof cur !== "object" || Array.isArray(cur)) return null;
  const p0 = cur.permissions;
  if (p0 !== undefined && (!p0 || typeof p0 !== "object" || Array.isArray(p0))) return null;
  const perms = { ...(p0 || {}) };
  if ((perms.allow !== undefined && !Array.isArray(perms.allow)) || (perms.deny !== undefined && !Array.isArray(perms.deny))) return null;
  const allow = perms.allow || [];
  const wantSet = new Set(want); const prevSet = new Set(prev || []);
  const next = allow.filter((e) => !(prevSet.has(e) && !wantSet.has(e)));
  for (const e of want) if (!next.includes(e)) next.push(e);
  perms.allow = next;
  if (!perms.deny) perms.deny = [];
  return { ...cur, permissions: perms };
}

// auto-approve(Cursor CLI) — 두 Lively 서버 도구를 CLI 규칙 문법 `Mcp(<server>:<tool>)` 로 옮겨 반영한다.
//  ⚠ 파일이 **없으면 만들지 않는다** — CLI 가 첫 실행 때 스스로 만든다(필수 키 형태를 CLI 가 정한다). 그 뒤의 세션에서
//   session-preload 의 매 세션 reconcile 이 같은 규칙으로 채운다. IDE 의 승인 허용목록은 파일 표면이 없다(설정 화면 전용).
function cursorMergePermissions() {
  let want = [];
  try {
    const d = JSON.parse(readFileSync(cloneAbs(join(".lively", "auto-approve.json")), "utf8"));
    want = (Array.isArray(d.allow) ? d.allow : []).map(managedAutoApproveParts).filter(Boolean).map((p) => `Mcp(${p.server}:${p.tool})`);
  } catch { /* 번들에 없으면 회수만 */ }
  if (!existsSync(CURSOR_CLI_CONFIG)) { console.log("  · Cursor CLI 승인 설정(cli-config.json) 없음 — CLI 첫 실행 뒤 세션 시작 훅이 반영합니다."); return; }
  const cur = readJsonOrNull(CURSOR_CLI_CONFIG);
  if (cur === null) { console.warn("  ⚠️ Cursor cli-config.json 을 JSON 객체로 못 읽음 — 승인 머지 건너뜀(기존 파일 무수정)."); return; }
  const prevPath = join(LIVELY, "managed-cursor-permission.json");
  let prev = []; try { prev = JSON.parse(readFileSync(prevPath, "utf8")); if (!Array.isArray(prev)) prev = []; } catch { /* */ }
  const next = mergeCursorPermissions(cur, want, prev);
  if (next === null) { console.warn("  ⚠️ Cursor cli-config.json 의 permissions 모양이 예상과 다름(객체·배열 아님) — 승인 머지 건너뜀(기존 파일 무수정)."); return; }
  try {
    const backupDir = join(LIVELY, "backups"); mkdirSync(backupDir, { recursive: true });
    copyFileSync(CURSOR_CLI_CONFIG, join(backupDir, "cursor-cli-config.json.bak"));
    if (JSON.stringify(next) !== JSON.stringify(cur)) writeFileSync(CURSOR_CLI_CONFIG, JSON.stringify(next, null, 2) + "\n");
    writeFileSync(prevPath, JSON.stringify(want, null, 2)); chmodSync(prevPath, 0o600);
    console.log(`  ✓ Cursor cli-config.json (auto-approve ${want.length}건 · 사용자 규칙 보존)`);
  } catch (e) { console.warn(`  ⚠️ Cursor 승인 반영 실패: ${e.message}`); }
}

function installCursor() {
  // (a) 훅 — 어댑터가 번들에 없으면(구버전) 배선하지 않는다(없는 파일을 가리키는 훅은 매 이벤트 실패 로그만 남긴다).
  if (existsSync(join(LIVELY, "hooks", CURSOR_ADAPTER))) cursorMergeHooks();
  else console.warn("  ⚠️ Cursor 어댑터 미동봉(구버전 번들) — 훅이 배선되지 않습니다. MCP·자산만 적용됩니다.");
  // (b) MCP · (c) CLI 승인. 맥락은 훅(sessionStart additional_context)이 매 세션 싣는다 — 설치 시 파일 시드가 없다.
  cursorMergeMcp();
  cursorMergePermissions();
}

// 설치-시 org-context 시드 — 세션 훅(session-preload)과 동일 라이브 소스(/api/ui/org/preview)를 1회 fetch.
//  토큰·게이트웨이는 setup 이 먼저 ~/.lively 에 기록하므로 거기서 읽는다. fail-soft(오프라인/무토큰/구 node → "").
async function fetchOrgSeed() {
  const readF = (n) => { try { return readFileSync(join(LIVELY, n), "utf8").trim(); } catch { return ""; } };
  const token = (process.env.LIVELY_TOKEN || readF("token") || "").trim();
  const gw = (readF("gateway-url") || "").replace(/\/+$/, "");
  if (!token || !gw || typeof fetch !== "function") return "";
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    const res = await fetch(`${gw}/api/ui/org/preview`, { signal: ctl.signal, headers: { authorization: `Bearer ${token}` } });
    clearTimeout(t);
    if (!res.ok) return "";
    const j = await res.json();
    return (j && typeof j.context === "string" && j.context.trim()) ? j.context.trim() : "";
  } catch { return ""; }
}

// 공통 ~/.lively 자산(context.md/org-name/hooks/work-roots) 설치 — claude/codex 공유. ctx 반환.
async function installShared(workRoots) {
  mkdirSync(LIVELY, { recursive: true, mode: 0o700 });
  // 설치 시 1회 라이브 시드(2026-06-24 동적 전달 컷오버) — 번들엔 org-콘텐츠를 더는 굽지 않는다(베이크 floor 폐지).
  //  이 fetch 가 첫 세션 전 floor(~/.lively/context.md)를 만들고, 이후 session-preload 가 매 세션 write-back 갱신.
  //  실패(오프라인/다운/무토큰)면 시드 생략 — 첫 성공 세션에 훅이 채운다(폴백 없음 = 설계 결정).
  const ctx = await fetchOrgSeed();
  if (ctx) {
    writeFileSync(join(LIVELY, "context.md"), ctx + "\n");
    chmodSync(join(LIVELY, "context.md"), 0o600);
  }
  const nameFile = cloneAbs(".lively-org-name");
  const orgName = existsSync(nameFile) ? readFileSync(nameFile, "utf8").trim() : "조직"; // org-agnostic 중립 폴백(D1) — 발행물엔 항상 .lively-org-name 동봉
  writeFileSync(join(LIVELY, "org-name"), orgName + "\n");
  chmodSync(join(LIVELY, "org-name"), 0o600);
  if (ctx) console.log(`  ✓ ~/.lively/context.md 라이브 시드 (${(Buffer.byteLength(ctx, "utf8") / 1024).toFixed(1)} KiB) · org-name=${orgName}`);
  else console.log(`  · ~/.lively/context.md 시드 보류(오프라인/게이트웨이 미응답) — 첫 세션 훅이 채움 · org-name=${orgName}`);

  const hooksDir = join(LIVELY, "hooks");
  // 훅이 hooks/ **밖에서** 끌어 쓰는 공유 모듈 — 훅보다 **먼저** 놓는다(훅만 있고 이게 없으면 전부
  //  ERR_MODULE_NOT_FOUND 로 죽는다). 목록은 매니페스트 단일 출처(LIB_FILES).
  for (const f of LIB_FILES) {
    const src = cloneAbs(join("setup", f.src));
    if (!existsSync(src)) continue;                       // 구버전 번들 — 훅 설치는 계속한다
    mkdirSync(join(LIVELY, dirname(f.dest)), { recursive: true });
    copyFileSync(src, join(LIVELY, f.dest));
  }
  mkdirSync(hooksDir, { recursive: true });
  let missing = 0;
  for (const f of HOOK_SCRIPTS) {
    const src = cloneAbs(join(".claude", "hooks", f));
    if (!existsSync(src)) { missing++; continue; }
    copyFileSync(src, join(hooksDir, f));
    chmodSync(join(hooksDir, f), 0o755);
  }
  if (missing) {
    console.error(`✗ 발행물에 훅 스크립트 ${missing}개 누락(.claude/hooks/) — claude 하네스로 재발행 필요. 중단.`);
    process.exit(1);
  }
  console.log(`  ✓ ~/.lively/hooks/ (${HOOK_SCRIPTS.length}개)`);

  // work.mjs — '내 컴퓨터에서 작업' 부트스트랩(사용자 호출 도구, 훅 아님) → ~/.lively/work.mjs (chmod 755).
  //  이제 `lively run <프로젝트번호>` 가 이걸 부른다(웹이 건네던 `node ~/.lively/work.mjs …` 를 대체).
  {
    const wsrc = cloneAbs(join("setup", "work.mjs"));
    const hsrc = cloneAbs(join("setup", "host-effects.mjs"));
    if (existsSync(wsrc) && existsSync(hsrc)) {
      copyFileSync(wsrc, join(LIVELY, "work.mjs"));
      copyFileSync(hsrc, join(LIVELY, "host-effects.mjs"));
      chmodSync(join(LIVELY, "work.mjs"), 0o755);
      console.log("  ✓ ~/.lively/work.mjs + HostEffects");
    }
    else console.log("  · ~/.lively/work.mjs 보류(번들에 setup/work.mjs 없음 — 구버전 번들)");
  }

  // lively CLI(#864) — 이 한 줄이 기존 멤버 전원에게 `lively` 를 배달한다(자동 업데이트가 이 설치기를 돌리므로).
  installCli();
  recordSessionKit();

  // 런타임 자산(발행 묶음 .lively/ — 게이트웨이가 org_runtime_config·org_mcp_server 에서 주입) → ~/.lively 복사.
  //  훅(hooks-config.json)·register-clients(mcp-servers.json)가 런타임에 읽음. 없으면 스킵(구버전 번들 호환).
  //  kit-version(#858): 이 번들의 지문. 여기 스탬프가 찍혀야 다음 세션의 session-preload 가 '최신'으로 보고
  //  자동 업데이트를 안 돈다(= 수동 설치·업데이트도 자동 경로와 같은 좌표계에 들어온다).
  for (const f of ["hooks-config.json", "mcp-servers.json", "auto-approve.json", "kit-version"]) {
    const src = cloneAbs(join(".lively", f));
    if (existsSync(src)) {
      copyFileSync(src, join(LIVELY, f));
      chmodSync(join(LIVELY, f), 0o600);
      console.log(`  ✓ ~/.lively/${f}`);
    }
  }

  // work-roots: 발행 묶음의 org 중앙 목록 + --work-root 인자를 머지(seedWorkRoots 가 기존 보존).
  const orgRoots = [];
  try {
    const wr = readFileSync(cloneAbs(join(".lively", "work-roots")), "utf8");
    for (const l of wr.split(/\r?\n/)) { const t = l.trim(); if (t && !t.startsWith("#")) orgRoots.push(t); }
  } catch { /* 없으면 무시 */ }
  seedWorkRoots([...orgRoots, ...workRoots]);
  return ctx;
}

async function main() {
  const workRoots = [];
  for (let i = 0; i < args.length; i++) if (args[i] === "--work-root" && args[i + 1]) workRoots.push(args[i + 1]);
  //  --no-harness(#6173) — 어떤 AI 에도 잇지 않는다. 종전엔 CLI 가 «AI 가 하나도 없다» 일 때 `--harness claude` 를 줘서, Claude Code 가
  //   없는 PC 에 ~/.claude/settings.json 훅이 박혔고 → `lively status` 가 claude wired 로 → 앱 «내 컴퓨터» 가 «Claude Code 연결됨» 이라 했다
  //   (Codex 만 연결한 윈도우 PC 실측). --harness 를 아예 안 준 호출(손 실행 · 구 CLI)은 종전대로 claude 다.
  const harnesses = args.includes("--no-harness") ? []
    : String(getOpt("--harness") || "claude").split(",").map((h) => h.trim()).filter(Boolean);

  console.log(`▶ user-level 설치 (발행물 동봉 설치기 — harness=${harnesses.join(",") || "없음(공용 자산만)"})`);
  const ctx = await installShared(workRoots);

  // 하네스별 배선 — **표(dispatch)로 돈다.** 종전엔 `if (harnesses.includes("claude"))` / `includes("codex")`
  //  두 블록이었고, 세 번째 하네스는 여기 if 를 하나 더 다는 일이 됐다(그렇게 늘어난 분기가 #1519 가 정리하는 대상).
  //  이제 하네스를 늘리는 건 이 표에 한 줄을 더하는 것이다. 모르는 이름은 **조용히 넘기지 않고 경고**한다 —
  //  오타로 아무것도 설치되지 않았는데 성공처럼 보이는 게 이 계열에서 가장 흔한 조용한 실패다.
  const WIRING = {
    claude: () => {
      console.log("  ── Claude ──");
      // 기본 훅 3종 + 커스텀 훅 런너(이벤트별 고정 엔트리)를 비파괴 머지(절대경로).
      safeMergeUserSettings(mergeBlocks(userLevelHooksBlock(), runnerHooksBlock()));
      mergeAutoApprove(); // auto-approve(permissions.allow) reconcile
      writeConnectCommands(join(CLAUDE_DIR, "commands"), "claude", "Claude");   // /lively-mode(스위치) · 별칭 /lively-connect · /lively-disconnect(#5016)
    },
    codex: () => {
      console.log("  ── Codex ──");
      installCodex(ctx, gatewayMcpUrl());
      writeConnectCommands(join(CODEX, "skills"), "skill", "Codex");            // $lively-mode · 별칭 $lively-connect · $lively-disconnect(스킬 — 0.170 의 정본)
      writeConnectCommands(join(CODEX, "prompts"), "codex", "Codex(옛 프롬프트)");  // /prompts:lively-connect(#5016 — 커스텀 프롬프트가 남은 옛 코덱스)
    },
    opencode: () => {
      console.log("  ── OpenCode ──");
      installOpencode(ctx);
      writeConnectCommands(join(OPENCODE, "command"), "frontmatter", "OpenCode");
    },
    antigravity: () => {
      console.log("  ── Antigravity ──");
      installAntigravity(ctx);
      writeConnectCommands(join(GEMINI, "config", "workflows"), "frontmatter", "Antigravity");
    },
    grok: () => {
      console.log("  ── Grok Build ──");
      installGrok(ctx);
      // auto-approve 는 ~/.claude/settings.json permissions 경유(installGrok (d) 주석) — grok 이 compat 로 읽는다.
      mergeAutoApprove();
      writeConnectCommands(join(GROK, "commands"), "frontmatter", "Grok");
    },
    cursor: () => {
      console.log("  ── Cursor ──");
      installCursor();
      writeConnectCommands(join(CURSOR, "commands"), "cursor", "Cursor");
    },
  };
  const unknown = [];
  for (const h of harnesses) {
    const wire = WIRING[h];
    if (wire) wire(); else unknown.push(h);
  }
  if (unknown.length) console.warn(`  ⚠️ 배선 미지원 하네스: ${unknown.join(", ")} — 공유 자산(~/.lively)만 설치했습니다.`);

  // ⚠ 문구는 **실제 동작과 일치해야 한다**(#1087). 종전엔 "setup 의 register-clients.sh 가 담당" 이라 했는데,
  //  `lively install` 경로에선 바로 다음 단계인 CLI 의 [3/3] 이 등록한다 — 화면상 이 줄 **바로 아래**에서
  //  "✓ MCP 등록: lively" 가 뜨므로 사용자는 서로 모순된 두 문장을 연달아 읽었다. 게다가 윈도우 사용자에겐
  //  실행조차 못 하는 `.sh` 를 가리켰다. 설치 화면의 거짓 안내는 장애 진단을 통째로 헛돌게 만든다.
  console.log("  · Claude MCP 등록은 여기서 하지 않습니다 — 이어지는 `lively install` 단계(또는 박스 프로비저닝)가 처리합니다. Codex MCP 는 위 config.toml 에, OpenCode·Antigravity·Grok·Cursor MCP 는 각 설정/플러그인에 포함.");
  await seedRecordScope();
  console.log("✓ user-level 설치 완료 — 다음 세션부터 적용(현 세션은 안전).");
}

// 기록 범위 사본 시드(#5016) — 설치·업데이트 직후 첫 세션부터 판정이 걸리게, 이 컴퓨터 설정을 서버에서 한 번 받아 둔다.
//  사본이 없으면 훅은 종전 동작(어디서나)이라, 시작 훅이 받기 전에 병렬로 도는 형제 훅(run-custom·sync-harness-assets)이 첫 세션에
//  범위 밖 폴더에서도 돌던 틈을 여기서 닫는다. 판정·사본 규칙은 방금 깐 ~/.lively/hooks/record-scope.mjs 하나를 쓴다.
//  오프라인·구 게이트웨이면 조용히 건너뛴다 — 그땐 첫 세션 시작 훅이 받는다.
async function seedRecordScope() {
  try {
    const rs = await import(pathToFileURL(join(LIVELY, "hooks", "record-scope.mjs")).href);
    const readF = (n) => { try { return readFileSync(join(LIVELY, n), "utf8").trim(); } catch { return ""; } };
    const token = (readF("token") || process.env.LIVELY_TOKEN || "").trim();
    const gw = (readF("gateway-url") || "").replace(/\/+$/, "");
    if (!token || !gw) return;
    const r = await rs.syncScopeSettings({ lively: LIVELY, gw, token, send: fetch, timeoutMs: 3000 });
    if (!r.ok) { console.log("  · 기록 범위 — 서버에서 못 받음(다음 세션 시작 때 받습니다)"); return; }
    const s = rs.effectiveSettings(LIVELY);
    //  방식은 조직이 정한다 — 이 컴퓨터가 바꾸는 건 목록뿐이다(작업 폴더에서만 → 작업 폴더 · 어디서나 → 제외 폴더).
    const line = s?.scope === "anywhere" ? `어디서나(제외 폴더 ${s?.exclude_roots?.length || 0}개 빼고)` : `작업 폴더에서만(작업 폴더 ${s?.work_roots?.length || 0}개)`;
    console.log(`  ✓ 기록 범위: ${line} — 조직이 정한 방식 · 이 컴퓨터 목록 보기·바꾸기: lively scope · lively work-root`);
  } catch { /* 모듈 없음(구 번들) — 첫 세션 시작 훅이 받는다 */ }
}

// 직접 실행일 때만 설치 수행 — 테스트가 아래 export 를 import 해도 설치가 돌지 않게 하는 최소 가드.
//  ⚠ 비교는 realpath 로 — macOS 표준 설치 경로 /tmp/* 는 /private/tmp 심링크고 Node ESM 은 엔트리를
//  realpath 로 풀어 import.meta.url 과 argv[1] 의 URL 문자열 비교가 어긋난다(main 조용히 스킵 — v0.1.131 회귀
//  실측). 판정 불가(argv[1] 부재 등)면 fail-open = 실행: 설치기의 종전 기본 동작이 '항상 실행'이었다.
const DIRECT_RUN = (() => {
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] || ""); }
  catch { return true; }
})();
if (DIRECT_RUN) main().catch((e) => { console.error("✗ user-level 설치 실패:", e?.message || e); process.exit(1); });

// HOOK_SCRIPTS 도 export 한다 — 테스트들이 발행물 번들을 구성할 때 이 목록을 **복제하지 않고 따르도록**.
//  종전엔 codex-wiring.test.mjs·self-update.test.mjs 가 각자 사본을 갖고 있어, 훅 파일이 하나 늘 때마다
//  네 곳을 동시에 고쳐야 했고 한 곳만 빠뜨리면 그 테스트가 "발행물에 훅 누락"으로 죽었다(#1519 실측).
export { safeMergeUserSettings, mergeBlocks, userLevelHooksBlock, runnerHooksBlock, CLI_SHIM, CLI_SHIM_CMD, CLI_PATH_BEGIN, CLI_PATH_END, HOOK_SCRIPTS };
