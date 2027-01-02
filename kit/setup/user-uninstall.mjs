#!/usr/bin/env node
// 발행물 동봉 user-level **제거기** (self-contained · 제품 kit 미의존 — user-install.mjs 의 역연산).
//   ※ kit(workflow-std)의 adapters/*/uninstall.mjs + setup/uninstall.mjs 가 하는 일을, 발행물 자산만으로 재현.
//   ※ generator/build-context.mjs publish() 가 이 파일을 setup/ 에 복사해 넣는다(소스는 kit, 발행물은 사본).
//
// uninstall = 머신에서 lively 셋업을 **영구 제거**(오프보딩/정리/하드리셋).
//   ≠ incognito(LIVELY_OFF=1): incognito 는 설치 유지·훅만 일시 off(클린룸). uninstall 은 실제로 떼어낸다(기본 휴지통 이동).
//
// 하는 일(전부 idempotent · surgical · 백업 먼저 · LLM/모델 호출 없음):
//  (1) ~/.claude/settings.json  ← lively 훅 항목만 제거(command 에 ".lively/hooks/" 포함). tmux/기타 키 보존. + claude mcp remove lively --scope user
//  (2) ~/.codex/config.toml     ← lively-managed 센티넬 블록(BEGIN..END, [mcp_servers.lively]+[[hooks.*]])만 제거. 사용자 키 보존.
//  (3) ~/.codex/AGENTS.md        ← install 이 센티넬(AG_BEGIN/END)로 비파괴 머지한 org-context 블록만 제거(사용자 지침 보존). 백업 후.
//  (4) ~/.zshrc(및 형제 rc)      ← LIVELY_TOKEN 센티넬 블록 제거. 나머지 보존.
//  (4b) ~/.config/opencode/      ← plugin/lively.js 삭제 + opencode.json 의 mcp.lively·managed permission 키 제거 + AGENTS.md 블록 제거.
//  (4c) ~/.gemini/               ← config/plugins/lively/ 통째 삭제(전부 우리 파일) + antigravity-cli/settings.json 의 managed 승인 규칙 제거.
//  (4d) ~/.grok/                 ← hooks/lively-grok.json·rules/lively.md 삭제(전부 우리 파일) + config.toml 의 lively-managed 센티넬 블록 제거.
//  (4e) ~/.cursor/               ← hooks.json 의 cursor-adapter 엔트리 · mcp.json 의 원장 서버(설치 전 사용자 값 복원) · cli-config.json 의 원장 승인 규칙만 제거.
//  (5) ~/.lively/               ← 기본 휴지통 이동(~/.lively.removed-<stamp>, 되돌릴 수 있음). --purge 면 하드 삭제.
//
// 사용법: node setup/user-uninstall.mjs --allow-host-effects [--dry-run] [--purge] [--harness claude|codex|opencode|antigravity|grok|cursor|all] [--yes]
//   (보통은 uninstall-mac.sh 가 호출. 직접 실행해도 동일.)
// 샌드박스/테스트: env LIVELY_HOME=<dir> 로 HOME 리다이렉트(라이브 보호). 미지정 시 os.homedir().

import {
  readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, renameSync, rmSync, cpSync, lstatSync, readdirSync, rmdirSync, realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, dirname, basename } from "node:path";
import { entrypointHostEffects, hostEffectsAllowed, removeWindowsUserPath } from "./host-effects.mjs";

const hostEffects = entrypointHostEffects();
const execFileSync = (...args) => hostEffects.execFileSync(...args);
const spawnSync = (...args) => hostEffects.spawnSync(...args);
const fetch = (...args) => hostEffects.fetch(...args);

const HOME = process.env.LIVELY_HOME || homedir();
const LIVELY = join(HOME, ".lively");
// codex 설정 디렉터리 — 설치기(user-install.mjs)와 **같은 계산**이어야 한다(정본 harness-registry.codexHomeDir · #6053).
//  CODEX_HOME 으로 깐 배선을 <HOME>/.codex 에서 찾으면 그 폴더의 관리 블록이 남는다(설치 · 제거 비대칭).
function codexHomeDir(home, env = process.env) {
  const ch = String(env.CODEX_HOME || "").trim();
  if (!ch) return join(home, ".codex");
  if (!env.LIVELY_HOME) return ch;
  const norm = (p) => { const s = String(p || "").replace(/[\\/]+/g, "/").replace(/\/+$/, ""); return process.platform === "win32" ? s.toLowerCase() : s; };
  const c = norm(ch), r = norm(env.LIVELY_HOME);
  return (c === r || c.startsWith(r + "/")) ? ch : join(home, ".codex");
}
const CODEX = codexHomeDir(HOME);
// 백업 자리도 설치기와 같다 — 기본 홈은 ~/.lively/backups, 구성원별 홈이면 그 홈 안(이름이 같은 백업이 서로 덮이지 않게).
const CODEX_BACKUPS = CODEX === join(HOME, ".codex") ? join(LIVELY, "backups") : join(CODEX, ".lively-backups");
// opencode(XDG — 설치기와 같은 계산·LIVELY_HOME 격리 우선) · antigravity(~/.gemini — env 오버라이드 없음, #1689).
const OPENCODE = join(process.env.LIVELY_HOME ? join(HOME, ".config") : (process.env.XDG_CONFIG_HOME || join(HOME, ".config")), "opencode");
const GEMINI = join(HOME, ".gemini");
const AGY_PLUGIN = join(GEMINI, "config", "plugins", "lively");
const AGY_SETTINGS = join(GEMINI, "antigravity-cli", "settings.json");
const AGY_HOOKS = join(GEMINI, "config", "hooks.json");   // 훅은 글로벌 루트(#1689 — 플러그인 훅은 CLI 가 안 읽는다)
// grok(#1701) — 설치기와 같은 홈 계산(GROK_HOME > ~/.grok, LIVELY_HOME 격리 시 GROK_HOME 무시).
const GROK = process.env.LIVELY_HOME ? join(HOME, ".grok") : (process.env.GROK_HOME || join(HOME, ".grok"));
const GROK_HOOKS_FILE = join(GROK, "hooks", "lively-grok.json");
const GROK_RULES_FILE = join(GROK, "rules", "lively.md");
// cursor(#4927) — 설치기와 같은 계산: hooks.json·mcp.json 은 ~/.cursor 고정, cli-config.json 만
//  CURSOR_CONFIG_DIR > $XDG_CONFIG_HOME/cursor > ~/.cursor(LIVELY_HOME 격리 시 env 무시).
const CURSOR = join(HOME, ".cursor");
const CURSOR_CLI_DIR = process.env.LIVELY_HOME ? CURSOR
  : (String(process.env.CURSOR_CONFIG_DIR || "").trim()
    || (String(process.env.XDG_CONFIG_HOME || "").trim() ? join(String(process.env.XDG_CONFIG_HOME).trim(), "cursor") : CURSOR));
const CURSOR_HOOKS = join(CURSOR, "hooks.json");
const CURSOR_MCP = join(CURSOR, "mcp.json");
const CURSOR_CLI_CONFIG = join(CURSOR_CLI_DIR, "cli-config.json");
// 우리 훅 엔트리의 정체성 — 설치기 isOurCursorHook 과 같은 규칙(설치↔제거 대칭).
const isOurCursorHook = (e) => !!e && typeof e === "object" && !Array.isArray(e)
  && typeof e.command === "string" && /[/\\]\.lively[/\\]hooks[/\\]cursor-adapter\.mjs\b/.test(e.command);

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const PURGE = args.includes("--purge");
const getOpt = (n) => { const i = args.indexOf(n); return i !== -1 ? args[i + 1] : null; };
const harnessArg = (getOpt("--harness") || "all").toLowerCase();
const log = (s) => console.log(s);

const LIVELY_HOOK_MARK = ".lively/hooks/";
// install 의 센티넬 리터럴(역연산이므로 정확히 일치). 현재 + 옛(harness-kit) BEGIN 둘 다 인식(R3 마이그레이션).
const CDX_BEGIN = "# >>> lively-managed (auto-generated by workflow-std/adapters/codex — do not edit) >>>";
const CDX_END = "# <<< lively-managed <<<";
const CDX_LEGACY_BEGINS = [
  "# >>> lively-managed (auto-generated by lively-harness-kit/adapters/codex — do not edit) >>>",
];
// AGENTS.md 센티넬(install 의 agentsMerge 와 동일 리터럴) — 이 블록만 surgical 제거, 사용자 내용 보존.
const AG_BEGIN = "<!-- >>> lively-managed org-context (auto-generated by workflow-std — do not edit) >>> -->";
const AG_END = "<!-- <<< lively-managed <<< -->";
const RC_BEGIN = "# >>> lively-managed (codex LIVELY_TOKEN) >>>";
const RC_END = "# <<< lively-managed (codex LIVELY_TOKEN) <<<";
// grok config.toml 센티넬(#1701) — install 의 GRK_BEGIN/END 와 동일 리터럴(설치↔제거 대칭 불변식).
const GRK_BEGIN = "# >>> lively-managed (auto-generated by workflow-std/adapters/grok — do not edit) >>>";
const GRK_END = "# <<< lively-managed <<<";
// #355: setup 이 심는 번들 Node PATH 블록(~/.lively/runtime)도 함께 제거 — ~/.lively 삭제와 대칭.
//  local-bin 블록(# >>> lively-managed (PATH: local-bin) >>>)은 claude 소유라 의도적으로 보존한다.
const PATH_NODE_BEGIN = "# >>> lively-managed (PATH: node) >>>";
const PATH_NODE_END = "# <<< lively-managed (PATH: node) <<<";
// #864: lively CLI PATH 블록(~/.lively/bin) — bootstrap.sh · user-install.mjs 가 심는 것과 **동일 리터럴**.
//  ~/.lively 를 통째로 걷어내므로 이 블록을 남기면 죽은 PATH 항목이 rc 에 영구히 남는다(설치↔제거 대칭 불변식).
const PATH_CLI_BEGIN = "# >>> lively-managed (PATH: cli) >>>";
const PATH_CLI_END = "# <<< lively-managed (PATH: cli) <<<";

// text 에서 [begin,end] 센티넬 블록 1개를 제거해 { text, had } 반환(END 손상 시 begin 한 줄만 제거·아래 보존).
function stripSentinel(text, begin, end) {
  const bi = text.indexOf(begin);
  if (bi === -1) return { text, had: false };
  const ei = text.indexOf(end, bi);
  let next;
  if (ei === -1) { const eol = text.indexOf("\n", bi); const after = eol === -1 ? "" : text.slice(eol + 1); next = (text.slice(0, bi) + after).replace(/\n{3,}/g, "\n\n"); }
  else next = (text.slice(0, bi) + text.slice(ei + end.length)).replace(/\n{3,}/g, "\n\n");
  return { text: next, had: true };
}

const backup = (src, name, dir = join(LIVELY, "backups")) => {
  try { mkdirSync(dir, { recursive: true }); copyFileSync(src, join(dir, name)); return true; }
  catch { try { copyFileSync(src, src + ".uninstall.bak"); return true; } catch { return false; } }
};

// (1) ~/.claude/settings.json — lively 훅 엔트리만 제거.
function uninstallClaudeSettings() {
  const sp = join(HOME, ".claude", "settings.json");
  if (!existsSync(sp)) { log("  · ~/.claude/settings.json 없음 — 건너뜀"); return 0; }
  let cur;
  try { cur = JSON.parse(readFileSync(sp, "utf8")); }
  catch { log("  ⚠️ ~/.claude/settings.json JSON 파싱 실패 — 무수정"); return 0; }
  if (!cur || typeof cur !== "object" || Array.isArray(cur) || !cur.hooks || typeof cur.hooks !== "object") {
    log("  · ~/.claude/settings.json 에 hooks 없음 — 제거할 lively 훅 없음"); return 0;
  }
  // 핸들러 단위 surgical 제거 — 한 entry 에 lively+비-lively 훅이 섞였으면 lively 핸들러만 떼고 entry 보존.
  //  (어댑터 adapters/claude/uninstall.mjs 와 동일 알고리즘 — 단일 출처 동기화.)
  const isLivelyCmd = (h) => String(h?.command || "").includes(LIVELY_HOOK_MARK);
  let removed = 0; const next = {};
  for (const [event, entries] of Object.entries(cur.hooks)) {
    if (!Array.isArray(entries)) { next[event] = entries; continue; }
    const kept = [];
    for (const entry of entries) {
      const inner = Array.isArray(entry?.hooks) ? entry.hooks : [];
      const keptInner = inner.filter((h) => !isLivelyCmd(h));
      const dropped = inner.length - keptInner.length;
      removed += dropped;
      if (inner.length > 0 && keptInner.length === 0) continue; // entry 전부 lively → 제거
      kept.push(dropped > 0 ? { ...entry, hooks: keptInner } : entry); // 일부만 lively → 남은 핸들러 보존
    }
    if (kept.length) next[event] = kept; // 비면 이벤트 키 드롭
  }
  if (removed === 0) { log("  · ~/.claude/settings.json — lively 훅 없음(이미 제거됨/미설치). 무수정"); return 0; }
  if (DRY) { log(`  [dry-run] ~/.claude/settings.json — lively 훅 ${removed}건 제거 예정(tmux/기타 키 보존)`); return removed; }
  if (!backup(sp, "settings.json.uninstall.bak")) { console.error("✗ settings.json 백업 실패 — 중단(클로버 금지)"); process.exit(1); }
  cur.hooks = next;
  if (Object.keys(cur.hooks).length === 0) delete cur.hooks;
  writeFileSync(sp, JSON.stringify(cur, null, 2) + "\n");
  log(`  ✓ ~/.claude/settings.json — lively 훅 ${removed}건 제거(tmux/기타 키 보존, 백업됨)`);
  return removed;
}

// claude mcp remove — install 의 add 역연산. 자식 HOME 명시 주입(샌드박스 격리). idempotent.
//  ⚠ HOME 과 USERPROFILE 을 함께 준다 — 윈도우의 os.homedir() 는 USERPROFILE 을 보므로 HOME 만 주면
//   격리가 조용히 무효가 된다(#1593 · testlib/os-sandbox.mjs 가 못박은 교훈).
//  lively(http 본체) + lively-local(stdio 로컬조작, #899) 둘 다 해제한다.
function deregisterClaudeMcp() {
  for (const name of ["lively", "lively-local"]) {
    const cmd = ["mcp", "remove", name, "--scope", "user"];
    if (DRY) { log(`  [dry-run] MCP 등록 해제 명령(미실행): HOME=${HOME} claude ${cmd.join(" ")}`); continue; }
    try {
      execFileSync("claude", cmd, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME, USERPROFILE: HOME } });
      log(`  ✓ claude mcp remove ${name} --scope user`);
    } catch (e) {
      const m = String(e.stderr || e.stdout || e.message || "");
      if (/not found|no.*server|존재하지|찾을 수 없/i.test(m)) log(`  · claude mcp: ${name} 미등록(이미 해제됨) — 건너뜀`);
      else if (/command not found|ENOENT/i.test(m)) log(`  ⚠️ claude CLI 미발견 — MCP 등록 해제 건너뜀(수동: claude mcp remove ${name} --scope user)`);
      else log(`  ⚠️ claude mcp remove 경고(무시 가능): ${m.split("\n")[0]}`);
    }
  }
}

// auto-approve 정리 — settings.json permissions.allow 에서 lively MCP 항목(mcp__lively__*)만 제거(멤버 본인 키 보존).
function uninstallAutoApprove() {
  const sp = join(HOME, ".claude", "settings.json");
  if (!existsSync(sp)) return 0;
  let cur; try { cur = JSON.parse(readFileSync(sp, "utf8")); } catch { return 0; }
  if (!cur || typeof cur !== "object" || !cur.permissions || !Array.isArray(cur.permissions.allow)) return 0;
  const next = cur.permissions.allow.filter((e) => !(typeof e === "string" && e.startsWith("mcp__lively__")));
  const removed = cur.permissions.allow.length - next.length;
  if (!removed) { log("  · ~/.claude/settings.json — lively auto-approve 항목 없음"); return 0; }
  if (DRY) { log(`  [dry-run] ~/.claude/settings.json — auto-approve(mcp__lively__*) ${removed}건 제거 예정`); return removed; }
  backup(sp, "settings.json.aa.uninstall.bak");
  cur.permissions.allow = next;
  writeFileSync(sp, JSON.stringify(cur, null, 2) + "\n");
  log(`  ✓ ~/.claude/settings.json — auto-approve(mcp__lively__*) ${removed}건 제거`);
  return removed;
}

// settings.json 이 우리 제거로 '빈 껍데기'만 남았고(다른 사용자 키 전무) → lively 가 만든 잔재이므로 파일 삭제
//  (greenfield 설치전상태=파일없음 복구). 허용되는 '빈' 형태: {} · {permissions:{}} · {permissions:{allow:[]}}.
//  사용자 키(env/theme/hooks/기타 permissions)가 하나라도 있으면 보존. hooks·auto-approve 제거 뒤(마지막)에 호출.
function cleanupEmptyClaudeSettings() {
  const sp = join(HOME, ".claude", "settings.json");
  if (!existsSync(sp) || DRY) return;
  let cur; try { cur = JSON.parse(readFileSync(sp, "utf8")); } catch { return; }
  if (!cur || typeof cur !== "object" || Array.isArray(cur)) return;
  const effectivelyEmpty = Object.keys(cur).every((k) => {
    if (k !== "permissions") return false; // permissions 외 키 = 사용자 콘텐츠 → 보존
    const p = cur.permissions;
    if (!p || typeof p !== "object" || Array.isArray(p)) return false;
    return Object.keys(p).every((pk) => pk === "allow" && Array.isArray(p.allow) && p.allow.length === 0);
  });
  if (!effectivelyEmpty) return; // 사용자 키 존재 — 보존(byte-identical 라운드트립 불변)
  backup(sp, "settings.json.empty.uninstall.bak");
  rmSync(sp, { force: true });
  log("  ✓ ~/.claude/settings.json 삭제(lively 전용 빈 껍데기였음 — 잔재 방지, 백업됨)");
}

// 추가 MCP 서버(org_mcp_server) 등록 해제 — ~/.lively/mcp-servers.json 순회 claude mcp remove(lively 는 별도). idempotent.
//  ⚠ 비파괴 라운드트립: 유저가 라이블리 **설치 전부터** 쓰던 항목은 지우기만 하면 영구 소실된다(설치가 덮어썼으므로).
//   설치 때 registerClaudeMcp 가 덮어쓰기 전 최초 1회 스냅샷해 둔 ~/.lively/mcp-user-backup.json 을 읽어,
//   remove 뒤 유저 원본을 add-json 으로 되살린다. 백업값: 객체=유저 것(원복) · null=설치 전 없었음(제거 유지) · 키없음=구설치(원복불가, 제거 유지).
function deregisterExtraMcp() {
  const f = join(LIVELY, "mcp-servers.json");
  if (!existsSync(f)) { return; }
  let servers = [];
  try { const d = JSON.parse(readFileSync(f, "utf8")); servers = Array.isArray(d.servers) ? d.servers : []; } catch { return; }
  let backup = {};
  try { backup = JSON.parse(readFileSync(join(LIVELY, "mcp-user-backup.json"), "utf8")) || {}; } catch { backup = {}; }
  const hasBak = (n) => Object.prototype.hasOwnProperty.call(backup, n);
  for (const s of servers) {
    const name = s && s.name;
    if (!name || name === "lively" || !/^[A-Za-z0-9_-]+$/.test(name)) continue;
    const orig = hasBak(name) ? backup[name] : undefined; // 객체=유저것 · null=설치전없음 · undefined=구설치(백업없음)
    if (DRY) {
      log(`  [dry-run] claude mcp remove ${name} --scope user` + (orig ? `  → 설치 전 유저 설정 복원 예정` : hasBak(name) ? `  (설치 전 없었음 — 제거 유지)` : ``));
      continue;
    }
    try {
      execFileSync("claude", ["mcp", "remove", name, "--scope", "user"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME, USERPROFILE: HOME } });
      log(`  ✓ claude mcp remove ${name} --scope user`);
    } catch { /* 미등록/CLI 부재 — 무시(idempotent) */ }
    // 비파괴 원복 — 유저가 설치 전부터 쓰던 항목이면 그 원본을 되살린다(라이블리가 덮어썼던 것).
    if (orig && typeof orig === "object") {
      try {
        execFileSync("claude", ["mcp", "add-json", name, JSON.stringify(orig), "--scope", "user"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME, USERPROFILE: HOME } });
        log(`  ↩ ${name} — 설치 전 유저 MCP 설정 복원(라이블리가 덮어썼던 것)`);
      } catch (e) {
        log(`  ⚠️ ${name} 복원 실패 — 수동 복원: claude mcp add-json ${name} '${JSON.stringify(orig)}' --scope user (${String(e.message || "").split("\n")[0]})`);
      }
    }
  }
}

// (2) ~/.codex/config.toml — lively-managed 블록만 제거.
function codexStrip(text) {
  let bi = text.indexOf(CDX_BEGIN);
  if (bi === -1) for (const lb of CDX_LEGACY_BEGINS) { const li = text.indexOf(lb); if (li !== -1) { bi = li; break; } }
  if (bi === -1) return { user: text, had: false };
  const ei = text.indexOf(CDX_END, bi);
  if (ei === -1) {
    const eol = text.indexOf("\n", bi);
    const after = eol === -1 ? "" : text.slice(eol + 1);
    return { user: (text.slice(0, bi) + after).replace(/\n{3,}/g, "\n\n").trim() + "\n", had: true };
  }
  const user = (text.slice(0, bi) + text.slice(ei + CDX_END.length)).replace(/\n{3,}/g, "\n\n").trim();
  return { user: user ? user + "\n" : "", had: true };
}
function uninstallCodexConfig() {
  const cp = join(CODEX, "config.toml");
  if (!existsSync(cp)) { log("  · ~/.codex/config.toml 없음 — 건너뜀"); return; }
  const { user, had } = codexStrip(readFileSync(cp, "utf8"));
  if (!had) { log("  · ~/.codex/config.toml — lively 센티넬 블록 없음(이미 제거됨/미설치). 무수정"); return; }
  if (user.includes(CDX_BEGIN) || CDX_LEGACY_BEGINS.some((b) => user.includes(b)) || user.includes(CDX_END) || /^\s*\[mcp_servers\.lively\]\s*$/m.test(user)) {
    log("  ⚠️ ~/.codex/config.toml — 블록 제거 후 lively 잔재 — 무수정(수동 확인 필요)"); return;
  }
  if (DRY) { log(`  [dry-run] ~/.codex/config.toml — lively-managed 블록 제거 예정${user.trim() ? " · 사용자 키 보존" : " · 빈 파일이라 파일 삭제 예정"}`); return; }
  backup(cp, "config.toml.codex.uninstall.bak", CODEX_BACKUPS);
  if (user.trim()) {
    writeFileSync(cp, user);
    log("  ✓ ~/.codex/config.toml — lively-managed 블록 제거(사용자 키 보존, 백업됨)");
  } else {
    // 블록 제거 후 사용자 키 전무 → lively 전용이었음. 0바이트 잔재 대신 파일 삭제(설치전상태=파일없음). AGENTS.md 와 동일 패턴.
    rmSync(cp, { force: true });
    log("  ✓ ~/.codex/config.toml 삭제(lively 전용이었음 — 빈 파일 잔재 방지, 백업됨)");
  }
}

// (3) ~/.codex/AGENTS.md — lively-managed 센티넬 블록만 제거(사용자 글로벌 지침 보존). 센티넬 없으면 사용자 파일로 간주·보존.
function uninstallCodexAgents() {
  const ap = join(CODEX, "AGENTS.md");
  if (!existsSync(ap)) { log("  · ~/.codex/AGENTS.md 없음 — 건너뜀"); return; }
  let cur; try { cur = readFileSync(ap, "utf8"); } catch { log("  ⚠️ ~/.codex/AGENTS.md 읽기 실패 — 무수정"); return; }
  const bi = cur.indexOf(AG_BEGIN);
  if (bi === -1) { log("  · ~/.codex/AGENTS.md — lively 센티넬 없음(사용자 파일/구버전) — 보존(파괴 안 함)"); return; }
  const ei = cur.indexOf(AG_END, bi);
  const user = (cur.slice(0, bi) + (ei === -1 ? "" : cur.slice(ei + AG_END.length))).replace(/\n{3,}/g, "\n\n").trim();
  if (DRY) { log(`  [dry-run] ~/.codex/AGENTS.md — lively 블록 제거 ${user ? "(사용자 내용 보존)" : "(파일 비면 제거)"}`); return; }
  backup(ap, "codex-AGENTS.md.uninstall.bak", CODEX_BACKUPS);
  if (user) { writeFileSync(ap, user + "\n"); log("  ✓ ~/.codex/AGENTS.md — lively 블록 제거(사용자 내용 보존, 백업됨)"); }
  else { rmSync(ap, { force: true }); log("  ✓ ~/.codex/AGENTS.md 제거(lively 전용이었음, 백업됨)"); }
}
// codex MCP: config.toml 블록 strip 이 canonical deregister(codex mcp list 가 config.toml 만 읽음 — 별도 store 없음).
//  codex mcp remove 는 config.toml TOML 라운드트립 재작성으로 보존한 사용자 키 포맷을 흔들 위험이 있어 호출 안 함.
function deregisterCodexMcp() {
  log("  · codex MCP 등록 해제: config.toml 블록 제거로 완료(별도 store 없음 · CLI 재작성 위험 회피).");
}

// (4-win) Windows User PATH 정리 — POSIX 의 rc 센티넬 블록에 대응한다(#864).
//  Windows 엔 셸 rc 가 없어서 user-install.mjs 의 wireCliPath() 가 **레지스트리 User PATH** 에 ~/.lively\bin 을 넣는다.
//  → 여기서 안 빼면 ~/.lively 를 지운 뒤에도 죽은 경로가 레지스트리에 영구히 남는다(설치↔제거 대칭 위반).
//  ⚠ 이 파일이 `lively uninstall` 이 실제로 부르는 캐노니컬 제거기다 — uninstall-windows.ps1 에만 두면
//   CLI 로 제거한 사람은 정리가 안 된다. 그래서 여기(크로스플랫폼)에 둔다.
function uninstallWindowsPath() {
  if (process.platform !== "win32") return 0;
  const binDir = join(LIVELY, "bin");
  if (DRY) { log(`  [dry-run] User PATH 에서 ${binDir} 제거 예정`); return 1; }
  const r = removeWindowsUserPath(binDir, { allowed: hostEffectsAllowed({ args }) });
  if (r.status === "changed") {
    log("  ✓ User PATH 에서 ~/.lively\\bin 제거"); return 1;
  }
  if (r.status === "denied") log("  · User PATH 변경 생략(영속 호스트 효과 권한 없음)");
  else if (r.status === "failed") log("  ⚠️ User PATH 정리 실패 — 수동으로 ~/.lively\\bin 항목을 지우세요(무해하지만 죽은 경로).");
  else log("  · User PATH — lively 항목 없음(이미 제거됨/미설치)");
  return 0;
}

// (4) rc 의 lively 관리 블록 제거 — LIVELY_TOKEN + 번들 Node PATH(#355) + lively CLI PATH(#864).
//  local-bin 블록은 claude 소유라 보존.
function uninstallRcBlock() {
  const candidates = [".zshrc", ".bashrc", ".bash_profile", ".profile"].map((f) => join(HOME, f));
  let total = 0;
  for (const rc of candidates) {
    if (!existsSync(rc)) continue;
    let cur; try { cur = readFileSync(rc, "utf8"); } catch { continue; }
    let next = cur; const hits = [];
    for (const [b, e, label] of [[RC_BEGIN, RC_END, "LIVELY_TOKEN"], [PATH_NODE_BEGIN, PATH_NODE_END, "PATH(node)"], [PATH_CLI_BEGIN, PATH_CLI_END, "PATH(cli)"]]) {
      const r = stripSentinel(next, b, e); if (r.had) { next = r.text; hits.push(label); }
    }
    if (!hits.length) continue;
    const stripped = next.replace(/\s+$/, "");
    const emptyNow = stripped.trim() === ""; // lively 블록만 있던 rc(예: user-install 이 만든 LIVELY_TOKEN 전용 .zshrc)
    const short = rc.replace(HOME, "~");
    if (DRY) { log(`  [dry-run] ${short} — ${hits.join("+")} 센티넬 블록 제거 예정${emptyNow ? "(내용 없음 → 파일 삭제 예정)" : "(나머지 보존)"}`); total++; continue; }
    backup(rc, "zshrc.uninstall.bak");
    if (emptyNow) {
      rmSync(rc, { force: true });
      log(`  ✓ ${short} — ${hits.join("+")} 블록 제거 후 내용 없음 → 파일 삭제(lively 전용이었음, 백업됨)`);
    } else {
      writeFileSync(rc, stripped + "\n");
      log(`  ✓ ${short} — ${hits.join("+")} 센티넬 블록 제거(나머지 보존)`);
    }
    total++;
  }
  if (total === 0) log("  · ~/.zshrc(및 형제 rc) — lively 관리 블록 없음(이미 제거됨/미설치)");
  return total;
}

// 하네스 자산(스킬·서브에이전트·커맨드) 제거 — materialize 된 파일은 ~/.lively 밖(~/.claude|.codex/{skills,agents,commands})이라
//  ~/.lively 삭제만으론 고아가 된다(deregisterClaudeMcp 와 같은 부류 — 트리 밖 상태의 명시적 역연산). 매니페스트에 lively 가
//  심은 것만 기록돼 있어 그 파일만 surgical 제거(멤버 본인 스킬 보존). 심링크 통과 거부. ~/.lively 트래시 이전에 호출해야 함(매니페스트가 거기 있음).
function uninstallHarnessAssets(harness) {
  const mpath = join(LIVELY, "managed-harness-assets.json");
  let manifest;
  try { manifest = JSON.parse(readFileSync(mpath, "utf8")); } catch { return; }
  if (!manifest || typeof manifest !== "object") return;
  const section = manifest[harness];
  if (!section || typeof section !== "object") return;
  const ids = Object.keys(section);
  if (!ids.length) return;
  if (DRY) { log(`  [dry-run] ${harness} 하네스 자산 ${ids.length}개 제거 예정(${ids.join(", ")})`); return; }
  let removed = 0;
  for (const id of ids) {
    const entry = section[id];
    const f = entry && entry.file;
    if (!f) continue;
    // 방어 — 자산 경로 패턴 밖(매니페스트 변조)은 삭제 안 함. 디렉터리명은 하네스마다 다르다:
    //  claude/codex 복수형 + codex prompts + opencode 단수형 + antigravity workflows(#1689 — 종전 목록은
    //  codex prompts·opencode 단수형이 빠져 그 하네스 자산이 조용히 안 걷혔다).
    if (!/[/\\](skills|agents|commands|prompts|skill|agent|command|workflows)[/\\]/.test(f)) continue;
    try {
      let isLink = false; try { isLink = lstatSync(f).isSymbolicLink(); } catch { /* 파일 없음 */ }
      if (!isLink) rmSync(f, { force: true });
      //  함께 설치한 파일(#7117). 받은 목록에 적힌 것만, 그 스킬 폴더 안에서만 지운다.
      for (const p of Array.isArray(entry.files) && basename(f) === "SKILL.md" ? entry.files : []) {
        const parts = String(p).split("/"), at = (i) => join(dirname(f), ...parts.slice(0, i + 1));
        if (parts.some((s) => !s || s === "." || s === ".." || /[\\:]/.test(s)) || parts.some((_, i) => { try { return lstatSync(at(i)).isSymbolicLink(); } catch { return false; } })) continue;
        try { rmSync(at(parts.length - 1), { force: true }); } catch { continue; }
        for (let i = parts.length - 2; i >= 0; i--) { try { rmdirSync(at(i)); } catch { break; } }
      }
      //  스킬 꼴(<root>/<id>/SKILL.md)이면 빈 폴더도 걷는다 — 스킬 + 스킬 꼴로 까는 코덱스 커맨드(sync-harness-assets removeAsset 과 같은 규칙).
      if (entry.kind === "skill" || basename(f) === "SKILL.md") { const d = dirname(f); try { if (existsSync(d) && !lstatSync(d).isSymbolicLink() && readdirSync(d).length === 0) rmdirSync(d); } catch { /* 비-빈/경합 시 보존 */ } }
      removed++;
    } catch { /* fail-soft */ }
  }
  try { delete manifest[harness]; writeFileSync(mpath, JSON.stringify(manifest, null, 2)); } catch { /* */ }
  log(`  ✓ ${harness} 하네스 자산 ${removed}개 제거`);
}

// 꺼 둔 스킬(#7117) — 라이블리가 ~/.lively/skills-off 로 옮겨 둔 그 사람의 스킬을 원래 폴더로 되돌린다. ~/.lively 를 치우기 전에 부른다.
//  짝: kit/hooks/my-skills.mjs holdDir. 같은 이름이 이미 있으면 덮지 않는다. purge(복구할 수 없게 지움)면 되돌리지 못한 것을 ~/lively-skills-backup 에 남긴다.
export function restoreHeldSkills(base, dry = false, purge = false) {
  let back = 0;
  const top = join(base, "skills-off"), keep = join(dirname(base), "lively-skills-backup");
  const save = (from, name) => { mkdirSync(keep, { recursive: true }); cpSync(from, join(keep, name), { recursive: true, verbatimSymlinks: true }); };
  //  계정에 저장된 적이 없어 여기에만 있는 내용(my-skills.mjs 가 keep- 로 적는다).
  if (purge && !dry) { let kept = []; try { kept = readdirSync(join(base, "skills-trash")); } catch { /* 없음 */ } for (const n of kept) if (n.startsWith("keep-")) save(join(base, "skills-trash", n), n.slice(5)); }
  let dirs = []; try { dirs = readdirSync(top); } catch { return 0; }
  for (const d of dirs) {
    let root = ""; try { root = readFileSync(join(top, d, ".root"), "utf8").trim(); } catch { continue; }
    if (!root) continue;
    for (const id of readdirSync(join(top, d))) {
      if (id === ".root") continue;
      const held = join(top, d, id);
      let done = !existsSync(join(root, id));
      if (done && !dry) { try { mkdirSync(root, { recursive: true }); renameSync(held, join(root, id)); } catch { done = false; } }
      if (done) back++;
      else if (purge && !dry) save(held, `${id}-${d}`);
    }
  }
  return back;
}

// «여기 연결» 커맨드(#5016) — 설치기의 writeConnectCommands 가 깐 파일만 지운다(표식 줄로 우리 것인지 확인).
//  같은 이름이어도 표식이 없으면 사용자 파일이라 보존한다. 클로드 폴더는 설치기와 같은 계산(CLAUDE_CONFIG_DIR 우선, 샌드박스 밖이면 무시).
const CONNECT_MARK = "lively-managed: record-scope(#5016)";   // user-install.mjs CONNECT_MARK 와 같은 리터럴(설치↔제거 대칭)
const claudeDirForRemove = () => {
  const ccd = String(process.env.CLAUDE_CONFIG_DIR || "").trim();
  if (!ccd) return join(HOME, ".claude");
  if (!process.env.LIVELY_HOME) return ccd;
  const norm = (p) => { const x = String(p || "").replace(/[\\/]+/g, "/").replace(/\/+$/, ""); return process.platform === "win32" ? x.toLowerCase() : x; };
  const c = norm(ccd), r = norm(process.env.LIVELY_HOME);
  return (c === r || c.startsWith(r + "/")) ? ccd : join(HOME, ".claude");
};
//  skill=true — 스킬 꼴(<dir>/<id>/SKILL.md, 코덱스). 표식이 있는 SKILL.md 만 지우고, 그래서 빈 폴더가 되면 폴더도 걷는다(사용자 파일이 있으면 남는다).
export function removeConnectCommands(dir, label, { skill = false } = {}) {
  let removed = 0;
  for (const id of ["lively-connect", "lively-disconnect", "lively-mode"]) {
    const f = skill ? join(dir, id, "SKILL.md") : join(dir, `${id}.md`);
    let cur = "";
    try { cur = readFileSync(f, "utf8"); } catch { continue; }
    if (!cur.includes(CONNECT_MARK)) continue;
    if (DRY) { log(`  [dry-run] ${label} ${skill ? `${id}/SKILL.md` : `${id}.md`} 제거 예정`); continue; }
    try { rmSync(f, { force: true }); removed++; } catch { /* fail-soft */ }
    if (skill) { try { rmdirSync(join(dir, id)); } catch { /* 비어 있지 않음 — 사용자 파일 보존 */ } }
  }
  if (removed) log(`  ✓ ${label} «여기 연결» 커맨드 ${removed}개 제거`);
}

// (4.5) 서버 하네스 관측에서 이 머신 제거(#893) — ~/.lively 삭제 **전에**. 삭제 후엔 machine-id·토큰이 사라져
//  못 부른다. 재설치 시 새 machine-id 가 생겨 서버에 같은 host 가 중복으로 남는 걸 막는다(haruui 사례). 비치명.
async function syncServerHarnessRemove() {
  try {
    const rd = (n) => { try { return readFileSync(join(LIVELY, n), "utf8").trim() || null; } catch { return null; } };
    const machineId = rd("machine-id"); const token = (process.env.LIVELY_TOKEN || "").trim() || rd("token");
    const gw = ((process.env.LIVELY_GATEWAY_URL || "").trim() || rd("gateway-url") || "").replace(/\/$/, "");
    if (!machineId || !token || !gw) { log("  · 서버 하네스 관측 정리 건너뜀(machine-id/토큰/게이트웨이 없음)"); return; }
    if (DRY) { log(`  [dry-run] 서버 하네스 관측에서 이 머신(${machineId.slice(0, 8)}…) 제거 예정`); return; }
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`${gw}/api/ui/me/harness/machine-remove`, {
      method: "POST", signal: ctrl.signal,
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ machine_id: machineId }),
    }).catch(() => null);
    clearTimeout(t);
    log(res && res.ok ? "  ✓ 서버 하네스 관측에서 이 컴퓨터 제거" : "  · 서버 하네스 관측 정리 실패(무시 — 웹에서 '이 컴퓨터 지우기'로 정리 가능)");
  } catch { /* 비치명 */ }
}

// (5) ~/.lively 제거 — 기본 휴지통 이동, --purge 면 하드 삭제.
function removeLivelyDir() {
  if (!existsSync(LIVELY)) { log("  · ~/.lively 없음 — 건너뜀"); return; }
  const back = restoreHeldSkills(LIVELY, DRY, PURGE);
  if (back) log(DRY ? `  [dry-run] 꺼 둔 스킬 ${back}개를 원래 폴더로 되돌릴 예정` : `  ✓ 꺼 둔 스킬 ${back}개를 원래 폴더로 되돌림`);
  if (PURGE) {
    if (DRY) { log("  [dry-run] ~/.lively 하드 삭제 예정(--purge — 복구 불가)"); return; }
    rmSync(LIVELY, { recursive: true, force: true }); log("  ✓ ~/.lively 하드 삭제(--purge — 복구 불가)"); return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
  const trash = join(HOME, `.lively.removed-${stamp}`);
  if (DRY) { log(`  [dry-run] ~/.lively → ${trash.replace(HOME, "~")} 이동 예정(되돌릴 수 있음 · --purge 면 하드삭제)`); return; }
  try { renameSync(LIVELY, trash); }
  catch { cpSync(LIVELY, trash, { recursive: true }); rmSync(LIVELY, { recursive: true, force: true }); }
  log(`  ✓ ~/.lively → ${trash.replace(HOME, "~")} 이동(되돌리려면: mv "${trash}" "${LIVELY}")`);
}

// (4b) OpenCode — adapters/opencode/uninstall.mjs 와 동일 알고리즘(발행물은 self-contained 라 인라인 사본).
function uninstallOpencodeWiring() {
  // ① 플러그인 어댑터 파일
  const pf = join(OPENCODE, "plugin", "lively.js");
  if (existsSync(pf)) {
    if (DRY) log("  [dry-run] ~/.config/opencode/plugin/lively.js 제거 예정");
    else {
      try { rmSync(pf, { force: true }); log("  ✓ ~/.config/opencode/plugin/lively.js 제거(사용자 플러그인 보존)"); } catch (e) { log(`  ⚠️ 어댑터 제거 실패: ${e.message}`); }
      try { const d = join(OPENCODE, "plugin"); if (existsSync(d) && readdirSync(d).length === 0) rmdirSync(d); } catch { /* 사용자 플러그인 보존 */ }
    }
  } else log("  · ~/.config/opencode/plugin/lively.js 없음 — 건너뜀");
  // ② opencode.json 의 우리 키
  const cands = [join(OPENCODE, "opencode.json"), join(OPENCODE, "opencode.jsonc")];
  const cpth = cands.find((x) => existsSync(x));
  if (cpth) {
    let cfg = null;
    try { cfg = JSON.parse(readFileSync(cpth, "utf8")); } catch { log(`  ⚠️ ${cpth.replace(HOME, "~")} JSON 파싱 실패 — 수동으로 mcp.lively·lively_* permission 제거 필요`); }
    if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
      let removed = 0;
      if (cfg.mcp && typeof cfg.mcp === "object" && cfg.mcp.lively) { delete cfg.mcp.lively; removed++; }
      if (cfg.mcp && typeof cfg.mcp === "object" && !Object.keys(cfg.mcp).length) delete cfg.mcp;
      let managed = [];
      try { managed = JSON.parse(readFileSync(join(LIVELY, "managed-opencode-permission.json"), "utf8")); if (!Array.isArray(managed)) managed = []; } catch { /* 없으면 permission 불가침 */ }
      if (cfg.permission && typeof cfg.permission === "object" && !Array.isArray(cfg.permission)) {
        for (const k of managed) if (cfg.permission[k] === "allow") { delete cfg.permission[k]; removed++; }
        if (!Object.keys(cfg.permission).length) delete cfg.permission;
      }
      if (removed) {
        if (DRY) log(`  [dry-run] ${cpth.replace(HOME, "~")} — lively 키 ${removed}건 제거 예정`);
        else { backup(cpth, "opencode-config.uninstall.bak"); try { writeFileSync(cpth, JSON.stringify(cfg, null, 2) + "\n"); log(`  ✓ ${cpth.replace(HOME, "~")} — lively 키 ${removed}건 제거(사용자 키 보존, 백업됨)`); } catch (e) { log(`  ⚠️ opencode.json 쓰기 실패: ${e.message}`); } }
      } else log("  · opencode.json — lively 키 없음. 무수정");
    }
  }
  // ③ AGENTS.md 센티넬 블록
  const ap = join(OPENCODE, "AGENTS.md");
  if (existsSync(ap)) {
    let cur = ""; try { cur = readFileSync(ap, "utf8"); } catch { /* */ }
    const { text, had } = stripSentinel(cur, AG_BEGIN, AG_END);
    if (had) {
      if (DRY) log("  [dry-run] ~/.config/opencode/AGENTS.md — org-context 블록 제거 예정");
      else {
        backup(ap, "opencode-AGENTS.md.uninstall.bak");
        try {
          if (text.trim()) { writeFileSync(ap, text.replace(/\s+$/, "") + "\n"); log("  ✓ ~/.config/opencode/AGENTS.md — org-context 블록 제거(사용자 지침 보존)"); }
          else { rmSync(ap, { force: true }); log("  ✓ ~/.config/opencode/AGENTS.md 제거(우리 블록이 전부였음 — 백업됨)"); }
        } catch (e) { log(`  ⚠️ AGENTS.md 정리 실패: ${e.message}`); }
      }
    } else log("  · ~/.config/opencode/AGENTS.md — lively 블록 없음. 무수정");
  }
}

// (4c) Antigravity — adapters/antigravity/uninstall.mjs 와 동일 알고리즘(#1689).
function uninstallAntigravityWiring() {
  // ① 플러그인 디렉터리 — 통째로 우리 것(plugin-dir 배선의 제거 대칭성).
  if (existsSync(AGY_PLUGIN)) {
    if (DRY) log("  [dry-run] ~/.gemini/config/plugins/lively/ 제거 예정");
    else { try { rmSync(AGY_PLUGIN, { recursive: true, force: true }); log("  ✓ ~/.gemini/config/plugins/lively/ 제거(다른 플러그인 불가침)"); } catch (e) { log(`  ⚠️ 플러그인 제거 실패: ${e.message}`); } }
  } else log("  · ~/.gemini/config/plugins/lively/ 없음 — 건너뜀");
  // ①b 글로벌 hooks.json 의 우리 키("lively")만 제거 — 사용자의 다른 이름 훅 보존.
  if (existsSync(AGY_HOOKS)) {
    let hk = null;
    try { hk = JSON.parse(readFileSync(AGY_HOOKS, "utf8")); } catch { log("  ⚠️ hooks.json 파싱 실패 — 수동으로 \"lively\" 키 제거 필요"); }
    if (hk && typeof hk === "object" && !Array.isArray(hk) && hk.lively !== undefined) {
      if (DRY) log("  [dry-run] ~/.gemini/config/hooks.json — lively 키 제거 예정");
      else {
        backup(AGY_HOOKS, "antigravity-hooks.uninstall.bak");
        delete hk.lively;
        try {
          if (Object.keys(hk).length) writeFileSync(AGY_HOOKS, JSON.stringify(hk, null, 2) + "\n");
          else rmSync(AGY_HOOKS, { force: true });
          log("  ✓ ~/.gemini/config/hooks.json — lively 훅 키 제거(사용자 훅 보존)");
        } catch (e) { log(`  ⚠️ hooks.json 정리 실패: ${e.message}`); }
      }
    }
  }
  // ② settings.json 의 managed 승인 규칙
  if (existsSync(AGY_SETTINGS)) {
    let managed = [];
    try { managed = JSON.parse(readFileSync(join(LIVELY, "managed-antigravity-permission.json"), "utf8")); if (!Array.isArray(managed)) managed = []; } catch { /* 없으면 불가침 */ }
    if (managed.length) {
      let cur = null;
      try { cur = JSON.parse(readFileSync(AGY_SETTINGS, "utf8")); } catch { log("  ⚠️ antigravity settings.json 파싱 실패 — 수동으로 mcp(lively/*) 규칙 제거 필요"); }
      if (cur && typeof cur === "object" && !Array.isArray(cur) && cur.permissions && Array.isArray(cur.permissions.allow)) {
        const mset = new Set(managed);
        const next = cur.permissions.allow.filter((e) => !mset.has(e));
        const removed = cur.permissions.allow.length - next.length;
        if (removed) {
          if (DRY) log(`  [dry-run] antigravity settings.json — 승인 규칙 ${removed}건 제거 예정`);
          else {
            backup(AGY_SETTINGS, "antigravity-settings.uninstall.bak");
            cur.permissions.allow = next;
            if (!cur.permissions.allow.length) delete cur.permissions.allow;
            if (!Object.keys(cur.permissions).length) delete cur.permissions;
            try { writeFileSync(AGY_SETTINGS, JSON.stringify(cur, null, 2) + "\n"); log(`  ✓ ~/.gemini/antigravity-cli/settings.json — lively 승인 규칙 ${removed}건 제거(사용자 규칙 보존, 백업됨)`); } catch (e) { log(`  ⚠️ settings.json 쓰기 실패: ${e.message}`); }
          }
        } else log("  · antigravity settings.json — lively 승인 규칙 없음. 무수정");
      }
    } else log("  · managed-antigravity-permission.json 없음 — 승인 규칙 불가침");
  } else log("  · ~/.gemini/antigravity-cli/settings.json 없음 — 건너뜀");
}

// (4d) Grok Build — user-install.mjs installGrok 의 역연산(#1701).
function uninstallGrokWiring() {
  // ① 훅 파일 — 통째로 우리 것(hook-file 배선의 제거 대칭성).
  if (existsSync(GROK_HOOKS_FILE)) {
    if (DRY) log("  [dry-run] ~/.grok/hooks/lively-grok.json 제거 예정");
    else { try { rmSync(GROK_HOOKS_FILE, { force: true }); log("  ✓ ~/.grok/hooks/lively-grok.json 제거(사용자 훅 파일 불가침)"); } catch (e) { log(`  ⚠️ 훅 파일 제거 실패: ${e.message}`); } }
  } else log("  · ~/.grok/hooks/lively-grok.json 없음 — 건너뜀");
  // ② config.toml 의 lively-managed 센티넬 블록만 제거(사용자 키 보존 — codex 와 동형).
  const cfgPath = join(GROK, "config.toml");
  if (existsSync(cfgPath)) {
    let raw = "";
    try { raw = readFileSync(cfgPath, "utf8"); } catch { log("  ⚠️ ~/.grok/config.toml 읽기 실패 — 무수정"); raw = null; }
    if (raw !== null) {
      const { text, had } = stripSentinel(raw, GRK_BEGIN, GRK_END);
      if (!had) log("  · ~/.grok/config.toml — lively 블록 없음. 무수정");
      else if (DRY) log("  [dry-run] ~/.grok/config.toml — lively-managed 블록 제거 예정(사용자 키 보존)");
      else {
        backup(cfgPath, "config.toml.grok.uninstall.bak");
        try {
          if (text.trim()) writeFileSync(cfgPath, text.replace(/\s+$/, "") + "\n");
          else rmSync(cfgPath, { force: true });
          log("  ✓ ~/.grok/config.toml — lively-managed 블록 제거(사용자 키 보존, 백업됨)");
        } catch (e) { log(`  ⚠️ config.toml 정리 실패: ${e.message}`); }
      }
    }
  } else log("  · ~/.grok/config.toml 없음 — 건너뜀");
  // ③ rules/lively.md — 파일이 통째로 우리 것(org-context 센티넬 블록만 담김) → 삭제.
  if (existsSync(GROK_RULES_FILE)) {
    if (DRY) log("  [dry-run] ~/.grok/rules/lively.md 제거 예정");
    else { try { rmSync(GROK_RULES_FILE, { force: true }); log("  ✓ ~/.grok/rules/lively.md 제거(다른 rules 파일 불가침)"); } catch (e) { log(`  ⚠️ rules 제거 실패: ${e.message}`); } }
  }
  // ④ auto-approve 는 ~/.claude/settings.json(claude 표면)이 정본이라 여기서 안 만진다 — grok 은 그걸 compat 로
  //  읽었을 뿐이다. claude 하네스 제거(uninstallAutoApprove)가 함께 돌면 그때 걷힌다(--harness all 경로).
}

// (4e) Cursor — user-install.mjs installCursor 의 역연산(#4927). 전부 **우리 것만** 걷는다:
//  hooks.json 의 우리 엔트리 · mcp.json 의 원장 이름(덮기 전 사용자 값이 있으면 되돌림) · cli-config.json 의 원장 규칙.
function readJsonObj(path) {
  try { const v = JSON.parse(readFileSync(path, "utf8")); return (v && typeof v === "object" && !Array.isArray(v)) ? v : null; }
  catch { return null; }
}
function uninstallCursorWiring() {
  // ① ~/.cursor/hooks.json — 우리 엔트리만 제거(사용자 훅 보존). 남는 게 version 뿐이면 파일을 지운다(백업됨).
  if (existsSync(CURSOR_HOOKS)) {
    const cur = readJsonObj(CURSOR_HOOKS);
    if (!cur) log("  ⚠️ ~/.cursor/hooks.json 파싱 실패 — 수동으로 cursor-adapter.mjs 엔트리 제거 필요");
    else {
      const hooks = (cur.hooks && typeof cur.hooks === "object" && !Array.isArray(cur.hooks)) ? { ...cur.hooks } : {};
      let removed = 0;
      for (const [ev, arr] of Object.entries(hooks)) {
        if (!Array.isArray(arr)) continue;
        const kept = arr.filter((e) => !isOurCursorHook(e));
        removed += arr.length - kept.length;
        if (kept.length === arr.length) continue;
        if (kept.length) hooks[ev] = kept; else delete hooks[ev];
      }
      if (!removed) log("  · ~/.cursor/hooks.json — lively 엔트리 없음. 무수정");
      else if (DRY) log(`  [dry-run] ~/.cursor/hooks.json — lively 엔트리 ${removed}개 제거 예정(사용자 훅 보존)`);
      else {
        backup(CURSOR_HOOKS, "cursor-hooks.uninstall.bak");
        const next = { ...cur, hooks };
        const onlyOurs = !Object.keys(hooks).length && Object.keys(next).every((k) => k === "version" || k === "hooks");
        try {
          if (onlyOurs) rmSync(CURSOR_HOOKS, { force: true });
          else writeFileSync(CURSOR_HOOKS, JSON.stringify(next, null, 2) + "\n");
          log(`  ✓ ~/.cursor/hooks.json — lively 엔트리 ${removed}개 제거(사용자 훅 보존, 백업됨)`);
        } catch (e) { log(`  ⚠️ hooks.json 정리 실패: ${e.message}`); }
      }
    }
  } else log("  · ~/.cursor/hooks.json 없음 — 건너뜀");
  // ② ~/.cursor/mcp.json — 원장(managed-cursor-mcp.json)의 이름만. 설치 전 같은 이름의 사용자 값이 있었으면 되돌린다.
  let ledger = []; try { ledger = JSON.parse(readFileSync(join(LIVELY, "managed-cursor-mcp.json"), "utf8")); if (!Array.isArray(ledger)) ledger = []; } catch { /* 없음 = 불가침 */ }
  if (existsSync(CURSOR_MCP) && ledger.length) {
    const cur = readJsonObj(CURSOR_MCP);
    const msBad = !!cur && cur.mcpServers !== undefined && (!cur.mcpServers || typeof cur.mcpServers !== "object" || Array.isArray(cur.mcpServers));
    if (!cur || msBad) log(`  ⚠️ ~/.cursor/mcp.json ${cur ? "의 mcpServers 가 객체가 아님" : "파싱 실패"} — 무수정(수동으로 lively 서버 제거 필요)`);
    else {
      let ub = {}; try { ub = JSON.parse(readFileSync(join(LIVELY, "cursor-mcp-user-backup.json"), "utf8")) || {}; } catch { /* */ }
      const ms = { ...(cur.mcpServers || {}) };
      for (const name of ledger) {
        if (ub[name] && typeof ub[name] === "object") ms[name] = ub[name];   // 설치 전 사용자 값 복원
        else delete ms[name];
      }
      if (DRY) log(`  [dry-run] ~/.cursor/mcp.json — ${ledger.join(", ")} 제거 예정(사용자 서버 보존)`);
      else {
        backup(CURSOR_MCP, "cursor-mcp.uninstall.bak");
        try {
          writeFileSync(CURSOR_MCP, JSON.stringify({ ...cur, mcpServers: ms }, null, 2) + "\n");
          // 원장·복원본은 되돌린 뒤 걷는다 — 남겨 두면 재설치 때 '이미 스냅샷함'으로 읽혀 그 뒤 바뀐 사용자 값을 못 잡는다.
          for (const f of ["managed-cursor-mcp.json", "cursor-mcp-user-backup.json"]) { try { rmSync(join(LIVELY, f), { force: true }); } catch { /* */ } }
          log(`  ✓ ~/.cursor/mcp.json — ${ledger.join(", ")} 제거(사용자 서버 보존, 백업됨)`);
        } catch (e) { log(`  ⚠️ mcp.json 정리 실패: ${e.message}`); }
      }
    }
  } else log(`  · ~/.cursor/mcp.json — ${existsSync(CURSOR_MCP) ? "lively 원장 없음" : "없음"}. 무수정`);
  // ③ cli-config.json — 원장(managed-cursor-permission.json)의 규칙만 permissions.allow 에서 걷는다.
  let managed = []; try { managed = JSON.parse(readFileSync(join(LIVELY, "managed-cursor-permission.json"), "utf8")); if (!Array.isArray(managed)) managed = []; } catch { /* */ }
  if (existsSync(CURSOR_CLI_CONFIG) && managed.length) {
    const cur = readJsonObj(CURSOR_CLI_CONFIG);
    if (!cur || !cur.permissions || !Array.isArray(cur.permissions.allow)) log("  · Cursor cli-config.json — 승인 목록 없음/파싱 실패. 무수정");
    else {
      const set = new Set(managed);
      const allow = cur.permissions.allow.filter((e) => !set.has(e));
      if (allow.length === cur.permissions.allow.length) log("  · Cursor cli-config.json — lively 승인 규칙 없음. 무수정");
      else if (DRY) log("  [dry-run] Cursor cli-config.json — lively 승인 규칙 제거 예정(사용자 규칙 보존)");
      else {
        backup(CURSOR_CLI_CONFIG, "cursor-cli-config.uninstall.bak");
        try { writeFileSync(CURSOR_CLI_CONFIG, JSON.stringify({ ...cur, permissions: { ...cur.permissions, allow } }, null, 2) + "\n"); log("  ✓ Cursor cli-config.json — lively 승인 규칙 제거(사용자 규칙 보존, 백업됨)"); }
        catch (e) { log(`  ⚠️ cli-config.json 정리 실패: ${e.message}`); }
      }
    }
  }
}

// 설치 하네스 감지(센티넬/훅 존재). rc 블록 존재도 함께 본다.
function detect() {
  const out = { claude: false, codex: false, opencode: false, antigravity: false, grok: false, cursor: false, rc: false };
  const sp = join(HOME, ".claude", "settings.json");
  if (existsSync(sp)) { try { const h = (JSON.parse(readFileSync(sp, "utf8")).hooks) || {}; out.claude = Object.values(h).some((es) => Array.isArray(es) && es.some((e) => Array.isArray(e?.hooks) && e.hooks.some((x) => String(x?.command || "").includes(LIVELY_HOOK_MARK)))); } catch { /* */ } }
  const cp = join(CODEX, "config.toml");
  if (existsSync(cp)) { try { const t = readFileSync(cp, "utf8"); out.codex = t.includes("lively-managed") && t.includes("[mcp_servers.lively]"); } catch { /* */ } }
  out.opencode = existsSync(join(OPENCODE, "plugin", "lively.js"));
  out.antigravity = existsSync(AGY_PLUGIN);
  out.grok = existsSync(GROK_HOOKS_FILE)
    || (existsSync(join(GROK, "config.toml")) && (() => { try { return readFileSync(join(GROK, "config.toml"), "utf8").includes(GRK_BEGIN); } catch { return false; } })());
  // cursor(#4927) — hooks.json 에 우리 엔트리가 있거나, MCP 원장이 있다(훅 배선이 보류된 구번들 설치도 MCP 는 걷어야 한다).
  out.cursor = (() => {
    const h = existsSync(CURSOR_HOOKS) ? readJsonObj(CURSOR_HOOKS) : null;
    const hooks = h && h.hooks && typeof h.hooks === "object" ? h.hooks : {};
    if (Object.values(hooks).some((arr) => Array.isArray(arr) && arr.some(isOurCursorHook))) return true;
    return existsSync(join(LIVELY, "managed-cursor-mcp.json"));
  })();
  for (const f of [".zshrc", ".bashrc", ".bash_profile", ".profile"]) { const rc = join(HOME, f); if (existsSync(rc)) { try { const t = readFileSync(rc, "utf8"); if (t.includes(RC_BEGIN) || t.includes(PATH_NODE_BEGIN) || t.includes(PATH_CLI_BEGIN)) { out.rc = true; break; } } catch { /* */ } } }
  return out;
}

async function main() {
  log(`▶ lively 제거 (발행물 동봉 제거기 — HOME=${HOME === homedir() ? "~" : HOME})${DRY ? "  [DRY-RUN — 변경 없음]" : ""}${PURGE ? "  [--purge]" : ""}`);
  log("  (uninstall = 영구 제거. 일시 off 는 incognito: env LIVELY_OFF=1 — 다름.)");
  const d = detect();
  // 하네스 제거 표 — 감지·제거·라벨을 한 줄로(#1689). 종전엔 claude/codex 가 want/if/문구 네 곳에 하드코딩돼
  //  opencode 가 이 경로(실제 `lively uninstall` 이 타는 경로)에서 통째로 빠져 있었다.
  const HARNESS_REMOVE = {
    claude: () => { uninstallClaudeSettings(); uninstallAutoApprove(); cleanupEmptyClaudeSettings(); deregisterClaudeMcp(); deregisterExtraMcp(); uninstallHarnessAssets("claude"); removeConnectCommands(join(claudeDirForRemove(), "commands"), "Claude"); },
    codex: () => { uninstallCodexConfig(); uninstallCodexAgents(); deregisterCodexMcp(); uninstallHarnessAssets("codex"); removeConnectCommands(join(CODEX, "prompts"), "Codex"); removeConnectCommands(join(CODEX, "skills"), "Codex", { skill: true }); },
    opencode: () => { uninstallOpencodeWiring(); uninstallHarnessAssets("opencode"); removeConnectCommands(join(OPENCODE, "command"), "OpenCode"); },
    antigravity: () => { uninstallAntigravityWiring(); uninstallHarnessAssets("antigravity"); removeConnectCommands(join(GEMINI, "config", "workflows"), "Antigravity"); },
    grok: () => { uninstallGrokWiring(); uninstallHarnessAssets("grok"); removeConnectCommands(join(GROK, "commands"), "Grok"); },
    cursor: () => { uninstallCursorWiring(); uninstallHarnessAssets("cursor"); removeConnectCommands(join(CURSOR, "commands"), "Cursor"); },
  };
  const ALL = Object.keys(HARNESS_REMOVE);
  const want = harnessArg === "all" ? ALL : [harnessArg];
  if (!ALL.some((h) => d[h]) && !d.rc && !existsSync(LIVELY)) {
    log("\n✓ lively 가 이 머신에 설치되어 있지 않습니다 — 제거할 것이 없습니다(no-op)."); return;
  }
  log(`\n[1] 하네스 감지: ${ALL.map((h) => `${h}=${d[h] ? "o" : "x"}`).join(" ")} (대상=${want.join(",")})`);
  for (const h of want) {
    const run = HARNESS_REMOVE[h];
    if (!run) { log(`  · ${h} — 제거 어댑터 없음, 건너뜀`); continue; }
    if (d[h]) run(); else log(`  · ${h} — lively 미설치, 건너뜀`);
  }
  // 공유 자산(~/.lively + LIVELY_TOKEN export)은 전 하네스 공용 — 훅·MCP 가 /.lively/* 를 참조한다.
  //  --harness 로 일부만 제거했는데 다른 하네스가 아직 설치됐으면 공유 자산을 지우면 그 하네스가 깨진다 → 보존(설치 하네스가 0 일 때만 제거).
  const othersStillInstalled = ALL.some((h) => d[h] && !want.includes(h));
  if (othersStillInstalled) {
    const remain = ALL.filter((h) => d[h] && !want.includes(h)).join(",");
    log("\n[2] PATH 설정(셸 rc · Windows User PATH) — 보존(다른 하네스가 아직 설치됨 — 공유 자산 유지)");
    log("\n[3] ~/.lively 공유 자산 — 보존(다른 하네스가 아직 lively 를 사용 중 — 그 하네스 보호)");
    log(`  · 남은 하네스(${remain})까지 제거하려면 --harness all 로 다시 실행하세요.`);
  } else {
    // PATH 정리는 ~/.lively 제거와 **한 몸**이다(둘 다 공유 자산) — 경로가 가리키던 디렉터리가 사라지므로.
    log("\n[2] PATH 설정 정리 — 셸 rc(LIVELY_TOKEN·Node·CLI 블록)" + (process.platform === "win32" ? " + Windows User PATH" : ""));
    uninstallRcBlock();
    uninstallWindowsPath();   // #864 — POSIX rc 센티넬의 Windows 대응(레지스트리 User PATH)
    await syncServerHarnessRemove();  // ~/.lively 삭제 전에 서버 관측 정리(#893 — machine-id 사라지기 전)
    log("\n[3] ~/.lively 공유 자산 제거" + (PURGE ? "(--purge: 하드 삭제)" : "(기본: 휴지통 이동, 되돌릴 수 있음)")); removeLivelyDir();
  }
  log("\n✓ lively 제거 완료." + (DRY ? " (dry-run — 아무것도 변경하지 않았습니다.)" : othersStillInstalled ? " (지정 하네스만 제거 — 공유 자산은 남은 하네스를 위해 유지됨.)" : ""));
  if (!DRY && !othersStillInstalled) {
    log("  · 새 터미널을 열면 LIVELY_TOKEN export 가 사라집니다(현 셸: unset LIVELY_TOKEN).");
    log("  · 다음 claude/codex 세션부터 컨텍스트·훅이 더 이상 주입되지 않습니다.");
    if (!PURGE) log("  · 되돌리려면 ~/.lively.removed-* 를 ~/.lively 로 되돌리고 setup 을 재실행하세요.");
  }
}

// 직접 실행할 때만 main() 을 돌린다 — import 만으로 파괴적 동작이 일어나면 안 됨(안전 가드).
//  ⚠ 비교는 realpath 로 — /tmp·/var 는 /private/* 심링크고 Node ESM 은 엔트리를 realpath 로 풀어
//  import.meta.url(=/private/var/...)과 argv[1](=/var/...)의 URL 문자열 비교가 어긋난다. 로그인 상태
//  `lively uninstall` 은 번들을 mkdtemp(/var/folders/...)에서 실행하므로 이 가드가 영영 false → main 이
//  조용히 스킵돼 "아무것도 안 지워지던" 버그. install 측 user-install.mjs 와 동형(v0.1.131 회귀 방지).
const DIRECT_RUN = (() => {
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] || ""); }
  catch { return true; }
})();
if (DIRECT_RUN) {
  main().catch((e) => { console.error(e); process.exit(1); }); // #893 main 이 async(서버 관측 싱크) — reject 전파
}
