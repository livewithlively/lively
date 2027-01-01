#!/usr/bin/env node
// codex 배선 사양테스트 — 불변식 "멤버 대상 기능은 Claude·Codex 양쪽에 같은 수준으로 배선된다"
//  ([[delivery-install-invariants]] ②)를 **실제 설치기를 돌려** 고정한다. 엣지 표는 프로젝트 #1475 사양의
//  15행이고, 아래 케이스 번호가 그 행 번호다(행 하나에 케이스 하나 — 빠진 행이 곧 못 잡는 버그다).
//  오프라인·fs-only: 샌드박스 HOME(LIVELY_HOME) 안에서만 읽고 쓴다. 실 ~/.codex 무접촉은 ⓪ 이 지문으로 못박는다.
//  실행: node kit/setup/codex-wiring.test.mjs   (kit/**/*.test.mjs 라 npm test 체인에 자동 포함)
//
//  왜 이 테스트인가: 코덱스 배선은 **한 파일(config.toml)의 텍스트 생성**이라 조용히 어긋난다. 이 테스트가
//   없던 동안 세 가지가 동시에 새 있었다 — ① 러너가 3개 이벤트에만 붙어 조직 거버넌스(PreToolUse)가 코덱스엔
//   전무 ② #1221 세션 실행단계 보고가 어댑터에만 들어가 실배포 설치기엔 누락 ③ 추가 stdio MCP 를 배열 command 로
//   써서 조직에 stdio 서버가 하나라도 생기면 config.toml **전체**가 로드 실패(= 코덱스 배선 통째 사망).
//   그래서 ⑧ 은 "무엇이 있나"가 아니라 **"클로드에 있는 것이 코덱스에도 있나"** 로 쓴다 — claude 쪽에 이벤트를
//   추가하면서 codex 를 안 챙기면 여기서 깨진다.
import { mkdtempSync, rmSync, mkdirSync, cpSync, readFileSync, writeFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SANDBOX = mkdtempSync(join(tmpdir(), "codex-wiring-test-"));
const BUNDLE = join(SANDBOX, "bundle");
const HOME = join(SANDBOX, "home");
const CODEX_CFG = join(HOME, ".codex", "config.toml");
const LEGACY_HOOKS = join(HOME, ".codex", "hooks.json");
const LEGACY_BACKUPS = join(HOME, ".lively", "backups");

let pass = 0, fail = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const bad = (name, why) => { fail++; console.error(`FAIL ${name} — ${why}`); };
const digest = (p) => { try { return createHash("sha256").update(readFileSync(p)).digest("hex") + ":" + statSync(p).mode; } catch { return "(none)"; } };

// ⓪ 배선 단언 — 이 테스트가 **실 홈을 안 건드린다**는 것 자체를 지문으로 확인한다(마지막에 재검).
//  이게 없으면 샌드박스 계약이 깨졌을 때 테스트는 통과하면서 개발자의 진짜 codex 설정을 갈아엎는다.
const REAL_CODEX_CFG = join(homedir(), ".codex", "config.toml");
const REAL_BEFORE = digest(REAL_CODEX_CFG);

// ── 발행물 번들 구성(generator/build-context.mjs publish() 의 배치를 최소 재현) ──────────────
// 번들에 넣을 훅 파일 목록은 **설치기의 정본을 따른다**(사본을 두지 않는다 — 훅이 하나 늘 때 여기가 빠지면
//  이 테스트가 "발행물에 훅 누락"으로 죽는다). DIRECT_RUN 가드가 있어 import 해도 설치는 돌지 않는다.
//  ⚠ pathToFileURL 필수 — ESM 의 dynamic import 는 인자를 **URL 로** 해석해서, 윈도우 절대경로(`C:\…`)는
//   드라이브문자가 스킴으로 오해돼 ERR_UNSUPPORTED_ESM_URL_SCHEME 로 죽는다(mac/linux 에선 우연히 통과한다).
const { HOOK_SCRIPTS: HOOKS, CODEX_EXT_PULL_MATCHER, codexRecordForkDefaults } = await import(pathToFileURL(join(KIT, "setup", "user-install.mjs")).href);
// 번들 setup/ 목록은 매니페스트 단일 출처를 따른다 — 사본을 두면 파일이 하나 늘 때 여기만 빠져
//  "설치기가 번들 안에서 import 크래시" 로 죽는다(kit-manifest.SETUP_FILES 주석 참조).
const { SETUP_FILES } = await import(pathToFileURL(join(KIT, "setup", "kit-manifest.mjs")).href);
function makeBundle({ withCli = true, mcpServers = [], autoApprove = ["mcp__lively__whoami", "mcp__lively-local__lively_local_repo_list"] } = {}) {
  rmSync(BUNDLE, { recursive: true, force: true });
  mkdirSync(join(BUNDLE, ".claude", "hooks"), { recursive: true });
  mkdirSync(join(BUNDLE, ".lively"), { recursive: true });
  mkdirSync(join(BUNDLE, "setup"), { recursive: true });
  for (const h of HOOKS) cpSync(join(KIT, "hooks", h), join(BUNDLE, ".claude", "hooks", h));
  for (const f of SETUP_FILES) {
    cpSync(join(KIT, "setup", f), join(BUNDLE, "setup", f));
  }
  if (withCli) { // stdio 프록시 판정에 필요한 둘(+CLI 본체). 없으면 http 폴백 경로가 된다 = 엣지 ②
    mkdirSync(join(BUNDLE, "cli"), { recursive: true });
    for (const f of ["lively.mjs", "lively-mcp-gateway.mjs", "session-mcp.mjs"]) cpSync(join(KIT, "cli", f), join(BUNDLE, "cli", f));
  }
  writeFileSync(join(BUNDLE, ".lively-org-name"), "테스트조직\n");
  writeFileSync(join(BUNDLE, ".lively", "auto-approve.json"), JSON.stringify({ allow: autoApprove }));
  writeFileSync(join(BUNDLE, ".lively", "mcp-servers.json"), JSON.stringify({ servers: mcpServers }));
}

function freshHome({ userConfig = null, transport = null } = {}) {
  rmSync(HOME, { recursive: true, force: true });
  mkdirSync(join(HOME, ".lively"), { recursive: true });
  writeFileSync(join(HOME, ".lively", "gateway-url"), "http://localhost:8080\n"); // 토큰 없음 = 네트워크 미접촉
  if (transport) writeFileSync(join(HOME, ".lively", "mcp-transport"), transport + "\n");
  if (userConfig !== null) {
    mkdirSync(join(HOME, ".codex"), { recursive: true });
    writeFileSync(CODEX_CFG, userConfig);
  }
}
function runInstall() {
  const r = spawnSync(process.execPath, [join(BUNDLE, "setup", "user-install.mjs"), "--harness", "codex", "--clone-root", BUNDLE],
    { env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOME: HOME }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`설치기 exit=${r.status}\n${r.stderr || r.stdout}`);
  if (!existsSync(CODEX_CFG)) throw new Error("설치기가 샌드박스에 config.toml 을 안 만들었다(샌드박스 계약 파손)");
  return readFileSync(CODEX_CFG, "utf8");
}
const install = (opts) => { freshHome(opts); return runInstall(); };
const writeLegacy = (value) => {
  mkdirSync(dirname(LEGACY_HOOKS), { recursive: true });
  writeFileSync(LEGACY_HOOKS, typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n");
};
const legacyBackups = () => existsSync(LEGACY_BACKUPS)
  ? readdirSync(LEGACY_BACKUPS)
    .filter((name) => /^hooks\.json\.codex\.(?:orig|bak)$/.test(name))
    .map((name) => join(LEGACY_BACKUPS, name))
  : [];

// config.toml 의 훅 핸들러 파싱 — 한 벌은 `[[hooks.<E>]]`(+matcher) + `[[hooks.<E>.hooks]]`(+command) 두 테이블이라
//  **command 를 든 쪽**(`.hooks`)에서 이벤트를 읽는다. 핸들러 없는 헤더 블록은 세지 않는다(엔트리 = 실제 실행 단위).
function hookEntries(toml) {
  const out = [];
  for (const blk of toml.split(/\n(?=\[\[hooks\.)/)) {
    const ev = /^\[\[hooks\.([A-Za-z]+)(?:\.hooks)?\]\]/.exec(blk);
    if (!ev) continue;
    const cm = /\n[ \t]*command[ \t]*=[ \t]*("(?:[^"\\]|\\.)*")/.exec(blk);
    if (!cm) continue;
    let command = ""; try { command = JSON.parse(cm[1]); } catch { command = cm[1]; }
    const tm = /\n[ \t]*timeout[ \t]*=[ \t]*(\d+)/.exec(blk);
    out.push({ event: ev[1], command, timeout: tm ? Number(tm[1]) : null });
  }
  return out;
}
// [mcp_servers.<name>] 블록의 키만 뽑는다(다음 테이블 헤더 전까지).
function serverBlock(toml, name) {
  const re = new RegExp(`\\[mcp_servers\\.${name.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")}\\]\\n([\\s\\S]*?)(?=\\n\\[|$)`);
  const m = re.exec(toml);
  return m ? m[1] : null;
}
const scriptOf = (cmd) => (/[/\\]([\w-]+\.mjs)/.exec(cmd) || [])[1] || "";
const runnerEventOf = (e) => (e.command.includes("run-custom.mjs") ? (/run-custom\.mjs"?\s+([A-Za-z]+)/.exec(e.command) || [])[1] : null);

// ── ① 프록시 있음 → stdio 실행 + 하네스 stamp ───────────────────────────────
//  http 직결이면 codex 의 http_headers 가 정적값이라 세션 식별(#852)·실행모드(#1007)를 영영 못 보낸다.
makeBundle();
let toml = install();
{
  const b = serverBlock(toml, "lively") || "";
  const cmd = /^command = "[^"]*lively(\.cmd)?"$/m.test(b);
  const args = /^args = \["mcp"\]$/m.test(b);
  const noUrl = !/^url = /m.test(b);
  // stamp 가 없으면 게이트웨이가 코덱스 세션을 claude 로 집계한다(프록시 UA 기본값이 claude-code).
  const stamp = /\[mcp_servers\.lively\.env\]\s*\nLIVELY_HARNESS = "codex"/.test(toml);
  cmd && args && noUrl && stamp ? ok("① 프록시 있음 → stdio 실행 + LIVELY_HARNESS stamp")
    : bad("① stdio 프록시", `command=${cmd} args=${args} noUrl=${noUrl} stamp=${stamp}`);
}

// ── ⑦ 세션 실행단계 보고 5축 ────────────────────────────────────────────────
//  코덱스엔 Notification 이 없어 '확인 필요'는 PermissionRequest 가 대신한다(work-flag.reportedPhase 와 짝).
{
  const evs = new Set(hookEntries(toml).filter((e) => scriptOf(e.command) === "work-flag.mjs").map((e) => e.event));
  const want = ["SessionStart", "UserPromptSubmit", "PostToolUse", "PermissionRequest", "Stop"];
  const missing = want.filter((e) => !evs.has(e));
  missing.length === 0 ? ok(`⑦ 세션 실행단계 보고 5축(${want.join("·")})`) : bad("⑦ work-flag 배선", `누락: ${missing.join(",")}`);
}

// ── ⑧ 하네스 패리티 — claude 러너 이벤트 중 codex 지원분은 **전부** ─────────
{
  const { runnerHooksBlock } = await import("./user-install.mjs");
  // codex 미지원 — Notification 뿐(#1884 실측: SessionEnd 는 0.149.1 부터 발화, 0.142 는 키를 무시). 지원 목록이 바뀌면 여기만 고친다.
  const CODEX_UNSUPPORTED = new Set(["Notification"]);
  const wantEvents = Object.keys(runnerHooksBlock()).filter((e) => !CODEX_UNSUPPORTED.has(e));
  const got = new Set(hookEntries(toml).map(runnerEventOf).filter(Boolean));
  const missing = wantEvents.filter((e) => !got.has(e));
  const hasPreToolUse = got.has("PreToolUse"); // 거버넌스의 핵심 — 이게 빠지면 코덱스는 무규제다
  missing.length === 0 && hasPreToolUse
    ? ok(`⑧ 러너 이벤트 패리티(claude ∩ codex = ${wantEvents.length}개, PreToolUse 포함)`)
    : bad("⑧ 러너 패리티", `codex 에 안 붙은 이벤트: ${missing.join(",") || "(없음)"} preToolUse=${hasPreToolUse}`);
}

// ── ⑰ 기록 fork·기록 넛지 엔트리는 관리블록 **맨 끝** (#4217·#4219) ─────────────────
//  codex 훅 신뢰 키가 `<config.toml>:<event>:<그룹 순번>:<핸들러 순번>` 이라(codex-rs hooks/src/lib.rs hook_key) 새 엔트리를 기존
//  엔트리 사이에 끼우면 뒤 엔트리의 순번이 밀려 멤버가 신뢰해 둔 훅이 전부 조용히 «미신뢰»가 된다. 주석만으론 못 지킨다 — 여기서 못박는다.
{
  const block = toml.slice(toml.indexOf("# >>> lively-managed"), toml.indexOf("# <<< lively-managed"));
  const groups = block.split(/\n(?=\[\[hooks\.[A-Za-z]+\]\])/).slice(1).map((g) => ({
    event: /^\[\[hooks\.([A-Za-z]+)\]\]/.exec(g)[1],
    matcher: (/\nmatcher = ("(?:[^"\\]|\\.)*")/.exec(g) || [])[1] ? JSON.parse(/\nmatcher = ("(?:[^"\\]|\\.)*")/.exec(g)[1]) : null,
    wf: /work-flag\.mjs/.test(g),
    raw: g,
  }));
  const sig = (g) => `${g.event}:${g.matcher ?? "-"}:${g.wf ? "wf" : g.kind}`;
  for (const g of groups) g.kind = /session-preload\.mjs/.test(g.raw) ? "preload" : /sync-harness-assets\.mjs/.test(g.raw) ? "sync" : /run-custom|lively-runner|runner/.test(g.raw) ? "runner" : "x";
  //  #4217·#4219 의 세 엔트리 → 그 뒤에 #6302 의 SessionStart fork 네 엔트리(매번 끝에만 붙인다 — 앞 엔트리의 순번은 그대로).
  const tail = groups.slice(-9).map(sig);
  const want = ["PostToolUse:spawn_agent|collaborationspawn_agent:wf", "SubagentStop:-:wf", "SessionStart:compact:wf",
    "SessionStart:fork:preload", "SessionStart:fork:sync", "SessionStart:fork:wf", "SessionStart:fork:runner",
    `PostToolUse:${CODEX_EXT_PULL_MATCHER}:wf`, "PermissionRequest:-:runner"];
  const compactOnce = groups.filter((g) => g.event === "SessionStart" && g.matcher === "compact").length === 1;
  JSON.stringify(tail) === JSON.stringify(want) && compactOnce
    ? ok("⑰ #4217·#4219·#6302 엔트리가 관리블록 맨 끝(기존 엔트리 신뢰 순번 유지) · SessionStart compact 1개")
    : bad("⑰ 새 엔트리 위치", `끝 9개=${JSON.stringify(tail)} compactOnce=${compactOnce}`);
  //  #6302 — `codex fork` 로 연 세션(source=fork)에도 claude 복제(source=resume)와 같은 시작 훅 넷이 붙는가. 앞쪽 엔트리 matcher 는
  //   그대로(startup|resume|clear) — 바꾸면 그 엔트리의 신뢰 해시가 바뀌어 멤버가 신뢰해 둔 훅이 조용히 멈춘다.
  const startGroups = groups.filter((g) => g.event === "SessionStart" && g.matcher === "startup|resume|clear").map((g) => g.wf ? "wf" : g.kind).sort();
  const forkGroups = groups.filter((g) => g.event === "SessionStart" && g.matcher === "fork").map((g) => g.wf ? "wf" : g.kind).sort();
  JSON.stringify(startGroups) === JSON.stringify(forkGroups) && forkGroups.length === 4
    ? ok("⑰c codex 복제 세션(SessionStart source=fork)에 시작 훅 넷(맥락·자산·work-flag·러너)이 시작·재개와 같은 짝으로 붙는다(#6302)")
    : bad("⑰c fork 시작 훅", `start=${JSON.stringify(startGroups)} fork=${JSON.stringify(forkGroups)}`);
  //  #6302 자체설치 MCP 인입(#959) — codex 는 고정 matcher. codex 의 regex::is_match 와 같은 뜻(부분 일치 + ^ 앵커)으로 JS 에서 잰다.
  const ext = groups.filter((g) => g.event === "PostToolUse" && /--ext-pull/.test(g.raw));
  const re = new RegExp(CODEX_EXT_PULL_MATCHER);
  const hit = ["mcp__notion__search", "mcp__claude_ai_Slack__read", "mcp__lively-local__lively_local_repo_list", "mcp__l__x"].every((t) => re.test(t));
  const miss = ["mcp__lively__knowledge_save", "mcp__lively__ext__notion__search", "Bash", "apply_patch", "xmcp__notion__a"].every((t) => !re.test(t));
  ext.length === 1 && ext[0].wf && hit && miss
    ? ok("⑰d codex 자체설치 MCP 인입 엔트리 1개(work-flag --ext-pull) · matcher 가 라이블리 서버 것만 빼고 MCP 전부를 받는다(#6302)")
    : bad("⑰d ext-pull 엔트리", `n=${ext.length} hit=${hit} miss=${miss}`);
}

// 현재 두 버전에서 지원하는 v2 기본값은 사용자 설정이 없는 경우에만 붙는다.
{
  const enabled = codexRecordForkDefaults("[features]\nhooks = true", "codex-cli 0.177.4");
  const explicit = [
    "[features]\nmulti_agent_v2 = false",
    'features = { hooks = true }',
    "[features.multi_agent_v2]\npreserve_fork_prefix = false",
    "[agents]\nenabled = false",
  ];
  enabled[0] === "[features.multi_agent_v2]" && enabled[1] === "enabled = true"
    && codexRecordForkDefaults("", "codex-cli 0.172.0").length > 0
    && codexRecordForkDefaults("", "codex-cli 0.163.0").length === 0
    && codexRecordForkDefaults("", "codex-cli 0.177.4-alpha.1").length === 0
    && explicit.every((t) => codexRecordForkDefaults(t, "codex-cli 0.177.4").length === 0)
    ? ok("⑰e 검증된 Codex 판에서만 v2 기본값 추가 · 사용자 협업 설정 유지")
    : bad("⑰e v2 기본값", "버전 또는 사용자 설정 판정 불일치");
}

// ── ⑨ codex 가 모르는 이벤트는 배선하지 않는다 ──────────────────────────────
{
  const evs = new Set(hookEntries(toml).map((e) => e.event));
  const strays = ["Notification"].filter((e) => evs.has(e));
  strays.length === 0 ? ok("⑨ codex 미지원 이벤트 미배선(Notification)") : bad("⑨ 미지원 이벤트", `배선됨: ${strays.join(",")}`);
  // #1884 — SessionEnd 는 이제 배선 대상(work-flag 종료 보고 #1059 + 러너). timeout 은 codex 클램프 상한(3s) 이하여야 한다.
  const se = hookEntries(toml).filter((e) => e.event === "SessionEnd");
  const seOk = se.length >= 2 && se.every((e) => Number(e.timeout) <= 3);
  seOk ? ok(`⑨b SessionEnd 배선(work-flag+러너, timeout≤3s) — ${se.length}개`) : bad("⑨b SessionEnd 배선", JSON.stringify(se));
  // #5034 — 러너의 맥락 이벤트 예산은 harness-registry codex.runnerCapMs 로 «하네스 상한보다 앞서» 잡힌다. 실제 배선한 timeout 과
  //  어긋나면 예산이 상한을 넘어 코덱스가 러너를 통째로 끊는다(모은 맥락 유실) — 둘이 같은지 여기서 고정한다.
  const { harness } = await import(pathToFileURL(join(KIT, "hooks", "harness-registry.mjs")).href);
  const caps = harness("codex").runnerCapMs || {};
  const runnerT = (ev) => (hookEntries(toml).find((e) => runnerEventOf(e) === ev) || {}).timeout;
  //  #6706 — 도구 앞의 훅도 같다. 바깥 동작을 막는 문이 이 상한 안에서 답해야 한다. 끊기면 막지 못한다.
  const capMiss = ["UserPromptSubmit", "SessionStart", "PreToolUse"].filter((ev) => Number(runnerT(ev)) * 1000 !== caps[ev]);
  capMiss.length === 0
    ? ok(`⑨e 러너 상한(UserPromptSubmit ${runnerT("UserPromptSubmit")}s · SessionStart ${runnerT("SessionStart")}s · PreToolUse ${runnerT("PreToolUse")}s) = harness-registry codex.runnerCapMs`)
    : bad("⑨e 러너 상한 ↔ runnerCapMs", `어긋남=${capMiss.join(",")} toml=${JSON.stringify(capMiss.map(runnerT))} caps=${JSON.stringify(caps)}`);
  // #1884 — lively-local(로컬 조작 MCP) 도 codex 에 심는다(stdio 경로일 때 — 이 번들은 CLI 동봉이라 stdio).
  /\[mcp_servers\.lively-local\]\s*\ncommand = "[^"]+"\s*\nargs = \["mcp-local"\]/.test(toml)
    ? ok("⑨c lively-local stdio MCP 등록") : bad("⑨c lively-local", "config.toml 에 [mcp_servers.lively-local] 없음");
  // ⑨d (#4135, 2026-09-28) — codex 는 MCP 서버에 제 환경을 물려주지 않는다(실측 0.157.1). 세션이 누구 것인지(LIVELY_SESSION_ID)와
  //  세션을 연 사람의 신원(LIVELY_MCP_TOKEN)이 프록시에 닿으려면 env_vars 로 이름을 넘겨야 한다 — 빠지면 공용 컴퓨터의 codex 세션이
  //  컴퓨터를 등록한 사람 이름으로 기록을 남긴다. 두 서버 모두, 제 테이블 안에(하위 테이블 [..env] 보다 앞에) 있어야 TOML 이 맞다.
  {
    const block = (name) => { const m = new RegExp(`\\[mcp_servers\\.${name}\\]\\n([\\s\\S]*?)(?=\\n\\[|$)`).exec(toml); return m ? m[1] : ""; };
    //  #6123 — 세션 종류(LIVELY_SESSION_KIND)도 넘긴다: 프록시가 «사람 세션 안의 `codex exec`» 를 가려 x-lively-nested 를 싣는 데 쓴다.
    const need = ["LIVELY_SESSION_ID", "LIVELY_MCP_TOKEN", "LIVELY_SESSION_KIND", "LIVELY_SESSION_ASSET_FILE", "LIVELY_ASSET_SCOPE"];
    const has = (name) => { const l = /^env_vars = (\[.*\])$/m.exec(block(name)); if (!l) return false; try { const a = JSON.parse(l[1]); return need.every((n) => a.includes(n)) && !a.includes("LIVELY_TOKEN"); } catch { return false; } };
    has("lively") && has("lively-local")
      ? ok("⑨d MCP 서버에 세션 환경을 넘긴다(env_vars: 세션 id · 세션 신원 · 세션 종류 — 훅 토큰은 제외)")
      : bad("⑨d env_vars", `lively=${has("lively")} lively-local=${has("lively-local")}`);
  }
}

// ── ⑬ auto-approve 목록 반영 ────────────────────────────────────────────────
{
  const core = /\[mcp_servers\.lively\.tools\.whoami\]\s*\napproval_mode = "approve"/.test(toml);
  const local = /\[mcp_servers\.lively-local\.tools\.lively_local_repo_list\]\s*\napproval_mode = "approve"/.test(toml);
  core && local ? ok("⑬ auto-approve → lively·lively-local 툴별 승인 표시") : bad("⑬ auto-approve", `lively=${core} lively-local=${local}`);
}

// ── ② 프록시 없음(구버전 번들) → http 직결 폴백 ────────────────────────────
makeBundle({ withCli: false });
{
  const t = install();
  const b = serverBlock(t, "lively") || "";
  const url = /^url = "http:\/\/localhost:8080\/mcp"$/m.test(b);
  const tok = /^bearer_token_env_var = "LIVELY_TOKEN"$/m.test(b);
  const stamp = /\[mcp_servers\.lively\.http_headers\]\s*\nx-lively-harness = "codex"/.test(t);
  const noCmd = !/^command = /m.test(b);
  const noOrphanLocalApproval = !/\[mcp_servers\.lively-local\.tools\./.test(t);
  url && tok && stamp && noCmd && noOrphanLocalApproval ? ok("② 프록시 부재 → http 직결 + 정적 harness 헤더")
    : bad("② http 폴백", `url=${url} tok=${tok} stamp=${stamp} noCmd=${noCmd} local고아승인=${!noOrphanLocalApproval}`);
}

// ── ③ 롤백 스위치(mcp-transport=http) — 프록시가 있어도 http ────────────────
makeBundle();
{
  const t = install({ transport: "http" });
  const b = serverBlock(t, "lively") || "";
  /^url = /m.test(b) && !/^command = /m.test(b) ? ok("③ 롤백 스위치 → http 직결") : bad("③ 롤백 스위치", b.slice(0, 120));
}

// ── ④ 추가 stdio MCP(인자 있는 명령) ────────────────────────────────────────
//  ⚠ 회귀 방지: 배열을 command 에 넣으면 codex 가 `invalid type: sequence, expected a string` 로
//   **config.toml 전체**를 못 읽는다 → [mcp_servers.lively]·[hooks.*] 까지 동반 사망.
makeBundle({ mcpServers: [{ name: "acme-local", transport: "stdio", command: "acme mcp-local", enabled: true }] });
{
  const t = install();
  const b = serverBlock(t, "acme-local") || "";
  const shape = /^command = "acme"$/m.test(b) && /^args = \["mcp-local"\]$/m.test(b);
  const noArrayCmd = !/command = \[/.test(t);
  shape && noArrayCmd ? ok("④ 추가 stdio MCP → command=문자열 + args=배열") : bad("④ stdio MCP 형식", `shape=${shape} noArrayCmd=${noArrayCmd} · ${b.slice(0, 120)}`);
}

// ── ④b 조직 MCP 에 lively-local 을 수동 등록해 둔 박스(#1884 이전 우회로) → 테이블 중복 0 ───────
//  TOML 은 같은 테이블이 두 번이면 **파일 전체** 로드 실패 = 코덱스 배선 전멸. 네이티브 블록이 정본이고 조직 항목은 건너뛴다.
makeBundle({ mcpServers: [{ name: "lively-local", transport: "stdio", command: "lively mcp-local", enabled: true }, { name: "lively", transport: "http", url: "https://x.example/mcp", enabled: true }] });
{
  const t = install();
  const nLocal = (t.match(/^\[mcp_servers\.lively-local\]$/gm) || []).length;
  const nLively = (t.match(/^\[mcp_servers\.lively\]$/gm) || []).length;
  nLocal === 1 && nLively === 1 ? ok("④b 예약 이름(lively·lively-local) 조직 등록 → 네이티브 블록만(중복 테이블 0)") : bad("④b 예약 이름 중복", `lively-local=${nLocal} lively=${nLively}`);
}

// ── ⑤ 인자 **없는** 명령(경계) → args 항목 없음 ────────────────────────────
makeBundle({ mcpServers: [{ name: "solo", transport: "stdio", command: "solo-server", enabled: true }] });
{
  const b = serverBlock(install(), "solo") || "";
  /^command = "solo-server"$/m.test(b) && !/^args = /m.test(b)
    ? ok("⑤ 인자 없는 stdio 명령 → args 생략") : bad("⑤ 단일 토큰 command", b.slice(0, 120));
}

// ── ⑥ 추가 http MCP + 인증 env ─────────────────────────────────────────────
makeBundle({ mcpServers: [{ name: "extsrv", transport: "http", url: "https://x.example/mcp", auth_env: "EXT_TOKEN", enabled: true }] });
{
  const b = serverBlock(install(), "extsrv") || "";
  /^url = "https:\/\/x\.example\/mcp"$/m.test(b) && /^bearer_token_env_var = "EXT_TOKEN"$/m.test(b)
    ? ok("⑥ 추가 http MCP → url + 토큰 env 간접참조") : bad("⑥ http MCP", b.slice(0, 120));
}

// ── ⑭ auto-approve 빈 목록(부재 엣지) → 표시 0개, 설치는 정상 ──────────────
makeBundle({ autoApprove: [] });
{
  const t = install();
  const n = (t.match(/approval_mode = "approve"/g) || []).length;
  const alive = /\[mcp_servers\.lively\]/.test(t) && hookEntries(t).length > 0;
  n === 0 && alive ? ok("⑭ auto-approve 빈 목록 → 승인 표시 0, 배선은 정상") : bad("⑭ 빈 auto-approve", `n=${n} alive=${alive}`);
}

// ── ⑰ retired ~/.codex/hooks.json 정리 ──────────────────────────────────────
// 공개 설치기를 블랙박스로 호출한다. 이전 세대 run-custom 이 남으면 Codex 가 Claude 형식 raw text 를
// hook JSON 으로 해석해 세션을 깨뜨리므로, config.toml 과 같은 설치 트랜잭션에서 정리되어야 한다.
makeBundle();
{
  const original = {
    version: 1,
    hooks: {
      UserPromptSubmit: [
        { matcher: "*", hooks: [
          { type: "command", command: "node ~/.lively/hooks/run-custom.mjs UserPromptSubmit" },
          { type: "command", command: "node \"C:/Profiles/Jane Doe/.lively/hooks/run-custom.mjs\" UserPromptSubmit" },
          { type: "command", command: "node ~/.lively/hooks/not-in-manifest.mjs UserPromptSubmit" },
          { type: "command", command: "node ~/.lively/hooks/self-update.mjs" },
          { type: "command", command: "node ~/.lively/hooks/harness-registry.mjs" },
          { type: "future", command: "node ~/.lively/hooks/work-flag.mjs" },
          { type: "command", command: "echo ~/.lively/hooks/work-flag.mjs" },
          { type: "command", command: "node ~/.lively/hooks/work-flag.mjs && echo member-tail" },
          { type: "command", command: "echo member-handler" },
        ] },
        { matcher: "managed-only", hooks: [{ type: "command", command: "node ~/.lively/hooks/work-flag.mjs" }] },
        { matcher: "empty-user", hooks: [], metadata: { keep: true } },
      ],
      Stop: [{ matcher: "managed-only", hooks: [{ type: "command", command: "node ~/.lively/hooks/run-custom.mjs Stop" }] }],
      FutureEvent: [{ matcher: "*", hooks: [{ type: "command", command: "echo future-user-handler" }] }],
      EmptyEvent: [{ matcher: "empty-user", hooks: [], metadata: { keep: true } }],
      EmptyArrayEvent: [],
    },
  };
  freshHome(); writeLegacy(original);
  const before = readFileSync(LEGACY_HOOKS, "utf8");
  runInstall();
  const after = JSON.parse(readFileSync(LEGACY_HOOKS, "utf8"));
  const shared = after.hooks?.UserPromptSubmit?.find((g) => g.matcher === "*")?.hooks || [];
  const sharedCommands = shared.map((h) => h.command);
  const ownsGone = !sharedCommands.includes("node ~/.lively/hooks/run-custom.mjs UserPromptSubmit")
    && !sharedCommands.includes('node "C:/Profiles/Jane Doe/.lively/hooks/run-custom.mjs" UserPromptSubmit');
  const preserves = after.version === 1
    && sharedCommands.includes("node ~/.lively/hooks/not-in-manifest.mjs UserPromptSubmit")
    && sharedCommands.includes("node ~/.lively/hooks/self-update.mjs")
    && sharedCommands.includes("node ~/.lively/hooks/harness-registry.mjs")
    && shared.some((h) => h.type === "future" && h.command === "node ~/.lively/hooks/work-flag.mjs")
    && sharedCommands.includes("echo ~/.lively/hooks/work-flag.mjs")
    && sharedCommands.includes("node ~/.lively/hooks/work-flag.mjs && echo member-tail")
    && sharedCommands.includes("echo member-handler")
    && after.hooks?.FutureEvent?.[0]?.hooks?.[0]?.command === "echo future-user-handler";
  const emptyUser = after.hooks?.UserPromptSubmit?.find((g) => g.matcher === "empty-user");
  const pruned = after.hooks?.UserPromptSubmit?.length === 2
    && emptyUser?.hooks?.length === 0 && emptyUser?.metadata?.keep === true
    && after.hooks?.EmptyEvent?.[0]?.metadata?.keep === true
    && Array.isArray(after.hooks?.EmptyArrayEvent) && after.hooks.EmptyArrayEvent.length === 0
    && !Object.hasOwn(after.hooks || {}, "Stop");
  const backups = legacyBackups();
  const backedUp = backups.length >= 2 && backups.every((p) => readFileSync(p, "utf8") === before);
  ownsGone && preserves && pruned && backedUp
    ? ok("⑰ legacy 혼합 그룹은 owned만 제거·빈 그룹/이벤트 정리·원본/latest 백업")
    : bad("⑰ legacy hooks 정리", `owned=${ownsGone} preserves=${preserves} pruned=${pruned} userGroups=${after.hooks?.UserPromptSubmit?.length} stop=${Object.hasOwn(after.hooks || {}, "Stop")} backups=${backups.length}`);

  const once = digest(LEGACY_HOOKS);
  runInstall();
  digest(LEGACY_HOOKS) === once
    ? ok("⑰b legacy hooks 재설치 멱등(두 번째 실행은 파일 무변경)")
    : bad("⑰b legacy hooks 멱등", "두 번째 실행이 정리된 hooks.json 을 다시 변경함");
}

// ── ⑱ legacy 파일을 읽을 수 없는 모양이면 건드리지 않고 새 배선은 계속 ────────
makeBundle();
for (const [label, contents] of [
  ["부재", null],
  ["malformed JSON", "{ broken"],
  ["unrelated shape", JSON.stringify({ hooks: "not-an-event-map", version: 7 })],
]) {
  freshHome();
  if (contents !== null) writeLegacy(contents);
  const before = existsSync(LEGACY_HOOKS) ? readFileSync(LEGACY_HOOKS, "utf8") : null;
  let installed = false;
  try { runInstall(); installed = existsSync(CODEX_CFG) && /lively-managed/.test(readFileSync(CODEX_CFG, "utf8")); } catch { /* assertion below */ }
  const unchanged = before === null ? !existsSync(LEGACY_HOOKS) : readFileSync(LEGACY_HOOKS, "utf8") === before;
  installed && unchanged
    ? ok(`⑱ legacy ${label} → 무변경, config.toml 배선 계속`)
    : bad(`⑱ legacy ${label}`, `installed=${installed} unchanged=${unchanged}`);
}

// ── ⑲ 현재 config 충돌이면 legacy cleanup 은 절대 앞서지 않는다 ─────────────
makeBundle();
{
  const conflictingConfig = '[mcp_servers.lively]\ncommand = "member-lively"\n';
  const legacy = { hooks: { UserPromptSubmit: [{ matcher: "*", hooks: [{ type: "command", command: "node ~/.lively/hooks/run-custom.mjs UserPromptSubmit" }] }] } };
  freshHome({ userConfig: conflictingConfig }); writeLegacy(legacy);
  const legacyBefore = readFileSync(LEGACY_HOOKS, "utf8");
  let exited = 0;
  try { runInstall(); } catch { exited = 1; }
  const configUnclaimed = readFileSync(CODEX_CFG, "utf8") === conflictingConfig;
  const legacyUnchanged = readFileSync(LEGACY_HOOKS, "utf8") === legacyBefore;
  exited === 0 && configUnclaimed && legacyUnchanged
    ? ok("⑲ config 충돌 → 현재 배선 미회수 시 legacy hooks 보존")
    : bad("⑲ config 충돌 순서", `exit=${exited} configUnclaimed=${configUnclaimed} legacyUnchanged=${legacyUnchanged}`);
}

// ── ⑩⑪ 비파괴 머지 + 재설치 멱등 ──────────────────────────────────────────
makeBundle();
const USER_CFG = 'model = "gpt-5.5"\n\n[tui]\ntheme = "one-half-light"\n\n[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "echo mine"\n';
toml = install({ userConfig: USER_CFG });
const once = toml;
toml = runInstall(); toml = runInstall();
{
  const keeps = /^model = "gpt-5\.5"$/m.test(toml) && /theme = "one-half-light"/.test(toml) && /command = "echo mine"/.test(toml);
  keeps ? ok("⑩ 멤버 기존 설정(모델·테마·자기 훅) 보존") : bad("⑩ 비파괴", "사용자 키 유실");
  const sentinels = (toml.match(/^# >>> lively-managed/gm) || []).length;
  const stable = hookEntries(once).length === hookEntries(toml).length;
  sentinels === 1 && stable ? ok("⑪ 재설치 3회 멱등(관리 블록 1, 엔트리 수 불변)") : bad("⑪ 멱등", `sentinels=${sentinels} stable=${stable}`);
}

// ── ⑫ 제거 라운드트립 ──────────────────────────────────────────────────────
{
  const r = spawnSync(process.execPath, [join(BUNDLE, "setup", "user-uninstall.mjs"), "--harness", "codex", "--yes"],
    { env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOME: HOME }, encoding: "utf8" });
  const after = existsSync(CODEX_CFG) ? readFileSync(CODEX_CFG, "utf8") : "";
  const clean = !/lively-managed/.test(after) && !/mcp_servers\.lively/.test(after);
  const keeps = /model = "gpt-5\.5"/.test(after) && /command = "echo mine"/.test(after);
  r.status === 0 && clean && keeps ? ok("⑫ 제거 → 관리 블록만 제거, 멤버 설정 복구") : bad("⑫ 제거 라운드트립", `exit=${r.status} clean=${clean} keeps=${keeps}`);
}

// ── ⑮ 실제 codex 로 로드 검증(있을 때만 — CI/리눅스 박스엔 없다) ───────────
//  정적 단언은 "그렇게 생겼나"까지만 본다. 돌릴 수 있는 곳에선 파서에게 직접 묻는다
//  (delivery-install-invariants ⑥ 의 검증 규율과 같은 이유 — 이 결함군은 눈으로는 안 보인다).
makeBundle({ mcpServers: [{ name: "lively-local", transport: "stdio", command: "lively mcp-local", enabled: true }] });
install({ userConfig: USER_CFG });
{
  const probe = spawnSync("codex", ["mcp", "list"], { env: { ...process.env, ...offlineLivelyEnv(), CODEX_HOME: join(HOME, ".codex") }, encoding: "utf8" });
  if (probe.error) {
    console.log("skip ⑮ codex 미설치 — 실파싱 검증 생략(정적 단언만)");
  } else {
    const out = `${probe.stdout || ""}${probe.stderr || ""}`;
    const loaded = !/failed to load configuration/i.test(out) && /lively/.test(out);
    loaded ? ok("⑮ 실제 codex 가 config.toml 을 로드하고 lively 서버 인식") : bad("⑮ codex 실파싱", out.split("\n").slice(0, 6).join(" | "));
  }
}

// ── ⑯ 설치기가 옛 버전이 남긴 깨진 윈도우 경로를 **자가치유**한다 ─────────────
//  writable_roots 에 이스케이프 없이 박힌 윈도우 경로 한 줄이 config.toml 전체를 못 읽게 만든다(= codex 미기동).
//  그 줄을 쓰는 쪽(work.mjs·project-provision.ts)만 고치면 **프로젝트를 실행할 때만** 복구돼, 키트를 업데이트해도
//  안 고쳐진다(윈도우 실기기 실측). 설치기는 자동 업데이트가 매번 돌리는 유일한 경로라 여기서 복구해야 한다.
makeBundle();
{
  const BROKEN = 'model = "gpt-5.5"\n\n[sandbox_workspace_write]\n# lively: 프로젝트 59 레포\nwritable_roots = ["C:\\Users\\amorite\\context-ontology"]\n';
  const t = install({ userConfig: BROKEN });
  const fixed = t.includes('"C:\\\\Users\\\\amorite\\\\context-ontology"');
  const noRaw = !t.includes('["C:\\Users\\amorite\\context-ontology"]');
  const keeps = /^model = "gpt-5\.5"$/m.test(t);          // 사용자 다른 줄은 그대로
  fixed && noRaw && keeps
    ? ok("⑯ 설치 시 깨진 writable_roots 자가치유(사용자 다른 줄 보존)")
    : bad("⑯ 자가치유", `fixed=${fixed} noRaw=${noRaw} keeps=${keeps}`);
  // 멱등 — 재설치해도 백슬래시가 더 늘지 않는다.
  const again = runInstall();
  again.includes('"C:\\\\Users\\\\amorite\\\\context-ontology"') && !again.includes("\\\\\\\\Users")
    ? ok("⑯b 재설치 멱등(이중 이스케이프 없음)") : bad("⑯b 멱등", "백슬래시가 늘어난다");
}

// ⓪ 재검 — 실 홈이 그대로인가(테스트가 관측 장치 없이 통과하는 걸 막는 배선 단언).
digest(REAL_CODEX_CFG) === REAL_BEFORE ? ok("⓪ 실 ~/.codex/config.toml 무접촉(지문 동일)") : bad("⓪ 샌드박스 계약", "실 홈이 변경됐다");

rmSync(SANDBOX, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
