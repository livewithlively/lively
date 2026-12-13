#!/usr/bin/env node
// 라이블리 ↔ Cursor(IDE·CLI) 어댑터 (#4927) — claude·codex·opencode·antigravity·grok 과 **같은 거버넌스**를 Cursor 세션에 붙인다.
//
// 왜 어댑터가 필요한가(번들 실측 — cursor-agent 2026.10.19): Cursor 훅은 이벤트 이름이 camelCase 이고(sessionStart·
//  beforeSubmitPrompt·preToolUse…), 툴 이름이 Cursor 것이며(Shell·Write·`MCP:<툴>`), 출력 어휘도 다르다
//  (permission·additional_context·followup_message). 우리 러너(~/.lively/hooks/*.mjs)는 claude 형 계약이므로 이 얇은
//  어댑터가 번역만 한다 — 로직을 여기 복제하면 그 순간 여섯 번째 구현이 생긴다(grok·antigravity 어댑터와 같은 원칙).
//
// 설치: user-install 이 ~/.cursor/hooks.json 에 이 파일을 가리키는 command 를 이벤트별로 넣는다(argv = Cursor 이벤트 이름).
//  파일 자체는 ~/.lively/hooks/ 에 살므로(HOOK_SCRIPTS) 자동 업데이트가 러너와 함께 갱신한다.
//
// Cursor 훅 계약 요점(번들 실측 — 어댑터가 지키는 것):
//  · ⚠⚠ **권한 단계(preToolUse·beforeMCPExecution 등)는 비어 있지 않은 비JSON 출력이면 그 툴을 막는다.** 그래서 이 어댑터는
//    어떤 실패 경로에서도 stdout 에 **정확히 한 번, 유효한 JSON 객체**를 쓴다(antigravity 어댑터와 같은 불변식). 빈 출력·
//    다른 종료코드·타임아웃은 무시되고(fail-open) 툴이 그대로 간다.
//  · 결정 — preToolUse 는 deny 만 강제된다(allow·ask 무시, allow 가 승인 창을 건너뛰게 하지도 않는다) → deny 만 전파한다.
//    beforeMCPExecution 은 검증기가 ask 도 받는다 — CLI 는 deny 만 집행하고(번들 실측) IDE 는 문서상 ask 를 사람에게 묻는다
//    → MCP 는 deny·ask 를 싣는다(CLI 에선 ask 가 그냥 통과 — 종전과 같다). ⚠ 셸 명령의 ask 는 beforeShellExecution 에서만
//    집행되는데(CLI 실측) 셸은 preToolUse 로 받으므로 지금은 빠진다(알려진 공백 — 기본 조직 훅에 ask 를 내는 것은 없다).
//  · MCP 툴은 preToolUse·postToolUse 에 **서버 이름 없이** `MCP:<툴>` 로 온다. 서버 이름은 beforeMCPExecution 의
//    mcp_server_name 에만 있다. 같은 툴 호출의 훅들은 tool_use_id 를 공유하므로, beforeMCPExecution 에서
//    `mcp__<서버>__<툴>`(claude 형)로 정규화해 org 훅을 돌리고 그 서버를 tool_use_id 로 남겨 postToolUse 가 이어 쓴다.
//    (서버를 모르면 우리 MCP 판정이 오탐 방향 — 남의 서버의 동명 툴이 «기록함» 으로 잡힌다 — 이라 추측하지 않는다.)
//  · additional_context 는 beforeSubmitPrompt·postToolUse 에서 **1만 자를 넘으면 통째로 버려진다** — 잘라서 싣는다.
//    sessionStart 는 클라이언트 상한이 없고 첫 턴이 이 훅을 기다린다(맥락 주입의 정본 자리).
//  · Cursor 는 ~/.claude/settings.json 의 우리 훅도 compat 로 돌린다(CLI 는 끌 수 없다). 러너들의 이중발화 가드
//    (harness-registry isForeignCursorInvocation)는 LIVELY_HARNESS=cursor 를 보고 이 경로만 통과시킨다.
//
// ⚠ 이 파일은 ~/.lively/hooks/ 안에서 러너들과 같은 디렉터리에 살지만 grok·antigravity 어댑터와 같은 이유로
//   **자립(상대 import 0)** 을 유지한다 — 툴 이름 상수는 인라인이고, harness-registry 의 cursor.tools 와의
//   일치는 kit/hooks/cursor-adapter.test.mjs 가 고정한다.

import { homedir, tmpdir } from "node:os";
import { join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, readdirSync, statSync } from "node:fs";
import { spawnSync as nodeSpawnSync, spawn as nodeSpawn } from "node:child_process";

const hostEffectGate = (command) => {
  const sandboxNode = process.env.LIVELY_HOST_EFFECTS_TEST_MODE === "sandbox"
    && /(?:^|[\\/])node(?:\.exe)?$/i.test(String(command));
  if (process.env.LIVELY_HOST_EFFECTS === "deny" && !sandboxNode) {
    const e = new Error(`HostEffects denied external-cli: ${command}`);
    e.code = "LIVELY_HOST_EFFECT_DENIED";
    throw e;
  }
};
const spawnSync = (command, args, options) => { hostEffectGate(command); return nodeSpawnSync(command, args, options); };
const spawn = (command, args, options) => { hostEffectGate(command); return nodeSpawn(command, args, options); };
const SELF = fileURLToPath(import.meta.url);

const HARNESS = "cursor";
const EVENT = process.argv[2] || "";
const LIVELY = join(process.env.LIVELY_HOME || homedir(), ".lively");
const HOOKS = join(LIVELY, "hooks");
// hooks.json command 가 이미 번들 node 절대경로로 이 파일을 실행한다(#355) → 자식도 같은 실행자면 충분하다.
const NODE = process.execPath;
// work-flag 와 같은 자리(전 플랫폼 per-user tmp) — MCP 서버 이름을 tool_use_id 로 잇는 메모를 둔다.
const FLAG_DIR = join(tmpdir(), "lively-hooks");
// beforeSubmitPrompt·postToolUse·preToolUse 의 additional_context 상한(번들 실측: 1e4 초과면 throw → 통째로 버림). 여유를 둔다.
const CTX_MAX = 9500;

// Cursor 툴 이름 → 러너가 보는 이름(claude 형). **입력 모양이 claude 와 같은 것만** 옮긴다 — Cursor 의 claude-compat
//  매핑(Bash→Shell·Edit→Write…)의 역방향이다. 그래서 claude 이름으로 쓴 조직 훅(spec-blind 쌍 등 harness=all)이
//  고치지 않고 Cursor 에서도 걸린다. 모르는 이름은 그대로 넘긴다(원래 이름은 cursor_tool_name 에도 싣는다).
//   Shell {command,cwd,timeout} ≈ Bash · Write {file_path,content}(편집도 전문 쓰기로 온다) ≈ Write · Read {file_path}
//   · Grep {pattern,…} · Fetch {url} ≈ WebFetch · Task(백엔드 실행 — 이름은 백엔드가 준다).
//  ⚠ harness-registry.mjs 의 cursor.tools 는 **이 번역 뒤의 이름**을 적는다(antigravity 의 MCP 정규화와 같은 규약).
const TOOL_MAP = { Shell: "Bash", Write: "Write", Read: "Read", Grep: "Grep", Fetch: "WebFetch", Task: "Task" };
// work-flag(세션 상태·기록 인정)를 부를 툴 — claude 의 PostToolUse matcher 와 같은 범위(번역 뒤 이름):
//  ① 우리 MCP 툴(정규화 뒤 mcp__lively__*) ② 파일 편집(Write) ③ 셸(Bash — 셸만 쓰는 긴 턴의 «작업 중» 신선도).
//  ⚠ harness-registry.mjs 의 cursor.tools({mcpMatcher, edit, shell}) 와 일치해야 한다(테스트가 고정).
const WORK_FLAG_TOOLS = /^(?:mcp__lively__.*|Write|Bash)$/;

const tryJson = (s) => { try { const v = JSON.parse(String(s)); return v; } catch { return undefined; } };
const asObj = (v) => (v && typeof v === "object" && !Array.isArray(v)) ? v : null;

// tool_input 은 객체로 오지만(일반 툴) beforeMCPExecution 에선 **JSON 문자열**이다(실측) — 둘 다 객체로 맞춘다.
const argsOf = (ti) => asObj(ti) || asObj(typeof ti === "string" ? tryJson(ti) : null) || {};

// ── 시간 상한 ──────────────────────────────────────────────────────────────
// handle() 은 동기(spawnSync)라 타이머가 돌 수 없다 — 이 어댑터의 상한은 러너마다 건 SIGKILL 타임박스의 **합**이다.
//  이벤트별 합(BUDGET_MS) + stdin 이 hooks.json timeout(user-install CURSOR_HOOK_EVENTS)보다 작아야 Cursor 가 우리를 죽이기
//  전에 유효 출력으로 끝난다 — cursor-adapter 시험(P5)이 `node cursor-adapter.mjs --budget` 으로 읽어 그 표와 대조한다.
// T.runner = harness-registry cursor.runnerCapMs — 러너가 이보다 앞서 끝내도록 예산을 잡는다(#5034). 바꾸면 함께 바꾼다.
const T = { preload: 20000, sync: 20000, runner: 15000, runnerEnd: 10000, gate: 10000, peek: 1000, workFlag: 5000, stdin: 2000, promptCtx: 4000, promptKill: 6000 };
const BUDGET_MS = {
  sessionStart: T.preload + T.sync + T.runner + T.workFlag,
  beforeSubmitPrompt: T.promptKill,       // 맥락 훅만 기다린다(#5675) — 동기화 훅·work-flag 는 뒤에서
  preToolUse: T.runner,
  beforeMCPExecution: T.runner,
  postToolUse: T.runner + T.workFlag + T.peek,   // + 게이트 peek(턴 도중 기록 알림 — #5922). 게이트는 파일만 본다(실측 수십 ms) — 1초로 여유 1초를 남긴다(P5)
  stop: T.gate,                         // 기록 게이트만 기다린다 — 조직 Stop 훅·work-flag 는 뒤에서(#5647). 넛지는 다음 턴으로 넘긴다(#5922)
  sessionEnd: T.runnerEnd + T.workFlag,
  subagentStop: T.runner + T.workFlag,
  preCompact: T.runner + T.workFlag,
};
// 시험 전용 — 러너 타임박스를 줄여 «러너가 멈춰도 제때 유효 출력» 을 몇 초 안에 잰다(제품 경로엔 이 env 가 없다).
const TEST_TIMEBOX_MS = Number(process.env.LIVELY_TEST_CURSOR_TIMEBOX_MS) || 0;
// 시험 전용 — 턴 도중 알림의 게이트 peek 상한(T.peek 1초)을 바꾼다(제품 경로엔 이 env 가 없다). 알림 시험(cursor-adapter-record-remind)은
//  게이트가 **답한 뒤** 의 자리·횟수를 재는데, node 기동이 1초를 넘는 자리(윈도우 CI 병렬)에선 스텁 게이트가 답하기 전에 잘려 알림이
//  통째로 빠졌다([E19] got [false,true] — run 47887454794). 잘린 게이트는 기록도 못 남겨(기동 중에 죽는다) «안 물었다» 와 가를 수 없다.
//  1초 상한 자체는 제품의 선택이라 그대로 둔다(넘으면 그 편집은 알림 없이 지나가고 다음 편집에서 다시 묻는다 — 예산표 BUDGET_MS · P5 도 T.peek).
const TEST_PEEK_MS = Number(process.env.LIVELY_TEST_CURSOR_PEEK_MS) || 0;

// 러너 1회 실행 → stdout(문자열). 어떤 실패든 "" 로 삼킨다(fail-open).
//  killSignal SIGKILL: 러너가 타임아웃을 살아남아 세션을 막는 일이 없게(no-block 불변식, 타 어댑터와 동형).
// 세션 폴더(#5016) — 훅은 이 값으로 기록 범위를 판정한다(record-scope.mjs sessionDirOf). 어댑터가 띄운 훅 프로세스의 cwd 는
//  세션 작업 위치가 아니라서(hooks.json 자리·workspace root·~/.cursor) 시작 훅(session-preload — 빈 입력으로 부른다)이 엉뚱한 폴더를
//  보지 않게 env 로 함께 넘긴다. main 이 입력을 읽자마자 채운다.
let SESSION_DIR = "";
function runScript(script, args, stdin, timeout, env = {}) {
  try {
    const r = spawnSync(NODE, [join(HOOKS, script), ...args], {
      input: stdin, encoding: "utf8", timeout: TEST_TIMEBOX_MS ? Math.min(timeout, TEST_TIMEBOX_MS) : timeout, killSignal: "SIGKILL",
      env: { ...process.env, LIVELY_HARNESS: HARNESS, ...(SESSION_DIR ? { LIVELY_SESSION_DIR: SESSION_DIR } : {}), ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    return (r && typeof r.stdout === "string") ? r.stdout : "";
  } catch { return ""; }   // 러너 부재·spawn 실패 등 — 세션은 그대로 간다
}

// stdin 을 타임박스로 읽는다 — Cursor 는 stdin 으로 페이로드를 쓰고 닫지만 hang 은 원리적으로 차단.
function readStdin(ms = T.stdin) {
  return new Promise((resolve) => {
    let buf = ""; let done = false;
    const finish = () => { if (!done) { done = true; resolve(buf); } };
    try {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { buf += c; if (buf.length > 1024 * 1024) finish(); });
      process.stdin.on("end", finish);
      process.stdin.on("error", finish);
      setTimeout(finish, ms);
    } catch { finish(); }
  });
}

// claude 형 러너 페이로드. session_id 는 Cursor 가 주는 session_id(없으면 conversation_id — 번들이 그렇게 채운다),
//  cwd 는 페이로드 cwd → 워크스페이스 첫 경로 → CURSOR_PROJECT_DIR 순(사용자 훅의 실제 cwd 는 ~/.cursor 라 세션 작업
//  위치가 아니다 — 조직 훅의 작업 폴더 판정이 이 값을 쓴다). transcript_path 는 파일이 있을 때만 온다(없으면 null).
//  ⚠ transcript_path 는 **.jsonl 만** 넘긴다 — 우리가 읽는 형식(harness-io/cursor.ts)은 CLI 가 쓰는 JSONL 뿐이다(번들 실측). 번들의
//   경로 후보엔 .txt(옛 판)도 있고 IDE 의 형식은 미실측이라, 그런 파일을 기록 수집(기본 켬 — #4927 2026-10-22)이 올리면 서버가
//   못 읽는 원본만 쌓이고 화면이 빈다. 서버의 보고 경로 판정(locate reportedPathOk)도 .jsonl 만 받는다.
const sessionIdOf = (input) => String(input?.session_id || input?.conversation_id || "");
const cwdOf = (input) => (typeof input?.cwd === "string" && input.cwd)
  || (Array.isArray(input?.workspace_roots) && typeof input.workspace_roots[0] === "string" && input.workspace_roots[0])
  || process.env.CURSOR_PROJECT_DIR || process.cwd();
const payload = (event, input, extra) => JSON.stringify({
  hook_event_name: event,
  session_id: sessionIdOf(input),
  transcript_path: typeof input?.transcript_path === "string" && /\.jsonl$/i.test(input.transcript_path) ? input.transcript_path : "",
  cwd: cwdOf(input),
  ...extra,
});

const runner = (event, input, extra, timeout = T.runner, env = {}) =>
  runScript("run-custom.mjs", [event, "--harness", HARNESS], payload(event, input, extra), timeout, env);
const workFlag = (event, input, extra) =>
  runScript("work-flag.mjs", ["--harness", HARNESS], payload(event, input, extra), T.workFlag);

// 러너 출력에서 컨텍스트 본문을 꺼낸다 — JSON 봉투(hookSpecificOutput.additionalContext)면 그 본문, 아니면 원문.
//  (cursor 의 contextEnvelope 는 json 이라 러너는 봉투로 낸다. 원문 폴백은 구버전 러너 대비.)
function contextOf(out) {
  const t = String(out || "").trim();
  if (!t) return "";
  const envText = (j) => { const h = asObj(j?.hookSpecificOutput); return h && typeof h.additionalContext === "string" ? h.additionalContext.trim() : ""; };
  const whole = asObj(tryJson(t));
  if (whole) return envText(whole);    // 봉투 한 개(정상 경로) — 결정·systemMessage 등 다른 뜻의 JSON 이면 빈 문자열
  const parsed = t.split(/\r?\n/).filter((l) => l.trim()).map((l) => asObj(tryJson(l.trim())));
  if (parsed.every(Boolean)) return parsed.map(envText).filter(Boolean).join("\n\n");   // 봉투 여러 줄
  return t;                            // 원문(구버전 러너의 raw 봉투) — 서식 그대로
}
const joinCtx = (parts) => parts.map((s) => String(s || "").trim()).filter(Boolean).join("\n\n");
const capCtx = (s) => (s.length > CTX_MAX ? s.slice(0, CTX_MAX) + "\n…(Lively: Cursor 훅 컨텍스트 상한 1만 자 — 나머지는 잘렸습니다)" : s);

// run-custom PreToolUse 출력에서 결정 봉투를 꺼낸다. 비JSON/무출력이면 null(= 아무 결정 없음).
function decisionOf(out) {
  for (const l of String(out || "").split(/\r?\n/)) {
    const h = asObj(asObj(tryJson(l.trim()))?.hookSpecificOutput);
    if (h) return h;
  }
  return null;
}

// org 훅 결정 → Cursor 권한 출력. deny 는 늘, ask 는 그 단계가 받을 때만(ask:true — beforeMCPExecution, 위 머리말).
//  ⚠ ask 를 못 받는 단계에 실으면 검증에서 출력 전체가 틀린 것이 된다 — 그래서 단계별로 연다.
//  컨텍스트는 상한 안에서 함께 싣는다.
function permissionOut(d, { ask = false } = {}) {
  const out = {};
  const pd = d?.permissionDecision;
  if (pd === "deny" || (ask && pd === "ask")) {
    const why = d.permissionDecisionReason || (pd === "deny" ? "관리자 훅이 이 도구 호출을 거부했습니다." : "관리자 훅이 이 도구 호출에 확인을 요청했습니다.");
    const msg = `${pd === "deny" ? "Lively 정책으로 차단됨" : "Lively 정책이 확인을 요청함"}: ${why}`;
    out.permission = pd;
    out.user_message = msg;
    out.agent_message = msg;
  }
  if (typeof d?.additionalContext === "string" && d.additionalContext.trim()) out.additional_context = capCtx(d.additionalContext.trim());
  return out;
}

// ── MCP 서버 이름 잇기(tool_use_id) ─────────────────────────────────────────
const safeId = (id) => String(id || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
const mcpNote = (id) => join(FLAG_DIR, `cursor-mcp.${safeId(id)}`);
function rememberMcpServer(toolUseId, server) {
  if (!toolUseId || !server) return;
  try {
    mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(mcpNote(toolUseId), server);
    // 남은 메모 청소 — 툴이 막히거나 세션이 끊겨 postToolUse 가 안 오면 메모가 남는다. 1시간 넘은 것만.
    const now = Date.now();
    for (const f of readdirSync(FLAG_DIR)) {
      if (!f.startsWith("cursor-mcp.")) continue;
      try { if (now - statSync(join(FLAG_DIR, f)).mtimeMs > 3600_000) unlinkSync(join(FLAG_DIR, f)); } catch { /* 경합 */ }
    }
  } catch { /* 메모를 못 남기면 postToolUse 가 서버를 모를 뿐 — 그 호출은 건너뛴다 */ }
}
function recallMcpServer(toolUseId) {
  if (!toolUseId) return "";
  try { const s = readFileSync(mcpNote(toolUseId), "utf8").trim(); try { unlinkSync(mcpNote(toolUseId)); } catch { /* */ } return s; }
  catch { return ""; }
}
const isMcpName = (name) => /^MCP:/.test(String(name || ""));
const mcpBare = (name) => String(name || "").replace(/^MCP:/, "");
const mcpFull = (server, tool) => `mcp__${server}__${tool}`;

// 비-MCP 툴 → 러너 이름·인자.
function toolOf(input) {
  const raw = String(input?.tool_name || "");
  return { tool_name: TOOL_MAP[raw] || raw, tool_input: argsOf(input?.tool_input), cursor_tool_name: raw };
}

// ── 뒤로 미루는 이벤트(#5647) ─────────────────────────────────────────────
// Cursor 가 우리 출력을 **쓰지 않는** 이벤트는 먼저 답하고 일은 뒤에서 한다. 사람의 턴이 우리 훅을 기다리기 때문이다.
//  · beforeSubmitPrompt — 모델 호출 전에 이 훅을 await 한다. 조직 훅 전부(프로젝트 붙이기·당겨오기·밀어올리기 …)를 기다리면
//    그 시간이 고스란히 «턴마다 지연» 이 된다(실측 4.4~7.5초/턴, #5647). 그래서 **맥락을 내는 훅만 기다려 싣고**(아래 handle 의
//    beforeSubmitPrompt 절) 맥락이 없는 느린 동기화 훅(PROMPT_BG_HOOKS)과 work-flag 는 뒤에서 돌린다(#5675).
//    단 additional_context 를 버리는 옛 앱(2.x — 2.6.13 번들 실측)에선 기다릴 이유가 없어 종전처럼 전부 뒤에서 돈다.
//  · stop — 조직 Stop 훅·work-flag(쉼 보고)는 뒤로 미룬다. 단 **기록 게이트는 여기서 기다린다**(아래 handle 의 stop 절):
//    게이트가 막으면 그 넛지를 다음 질문에 숨겨 실을 CARRY 파일로 남긴다 — 다음 beforeSubmitPrompt 보다 먼저 서 있어야 한다.
//    (#5647 에서 게이트를 껐다가 «재촉이 없으면 남길 지식이 유실된다»(원준 2026-11-23, #5675)로 followup_message 로 되살렸고,
//     그 followup 이 사용자 말풍선으로 끼어들어 고객이 훅을 지운 문제로 #5922 에서 숨은 리마인더로 옮겼다 — 아래 «기록 알림».)
//  · sessionEnd·subagentStop·preCompact — 출력이 없는 부수효과 전용.
//  뒤 작업은 분리된 프로세스(detached)라 Cursor 가 훅을 끝내도 산다. 시간 상한은 종전과 같은 러너 타임박스(BUDGET_MS)다.
//  상태 보고 순서: work-flag 를 먼저 — «작업 중» 이 조직 훅 몇 초 뒤로 밀리면 짧은 턴의 stop(쉼)보다 늦게 도착할 수 있다.
const DEFERRED = new Set(["sessionEnd", "subagentStop", "preCompact"]);

// 프롬프트 맥락(#5675) — 기다리지 않고 뒤로 보내는 조직 훅. 제품 시드 훅 중 **맥락을 내지 않고 느린 것**: 공유 폴더 내려받기
//  (sort 5, 실측 ~1.4초)·올리기(sort 20, ~1.3초). 둘은 맥락 훅(지식 회수·AGENTS.md 주입 — sort 10)과 결과를 주고받지 않는다.
//  맥락 훅은 이 예산(T.promptCtx) 안에서만 기다린다 — run-custom 이 남은 시간으로 훅 상한을 줄이고, 모자라면 다음 묶음을 건너뛴다.
const PROMPT_BG_HOOKS = ["project-pull-turn", "project-push-turn"];
// additional_context 를 버리는 Cursor 판인가 — 앱 2.6.13 은 버리고(번들 실측, #5647) 3.31.15 는 <system_reminder> 로 감싸
//  모델에만 보낸다(번들·실기기 실측, #5675: 숨긴 맥락의 내용을 모델이 답했고, 훅 없는 창은 «모릅니다»). 그 사이 판은 미측정이라
//  주 버전으로 가른다(2 이하 = 버림). CLI 는 날짜형 판(2026.11.22-…)이고 받는다.
const promptCtxDropped = () => {
  const m = /^(\d+)\./.exec(String(process.env.CURSOR_VERSION || ""));
  return !!m && Number(m[1]) < 3;
};

function deferredWork(event, input, opts = {}) {
  if (event === "beforeSubmitPrompt") {
    const extra = { prompt: String(input?.prompt || "") };
    workFlag("UserPromptSubmit", input, extra);
    // only = 맥락 훅은 앞에서 이미 돌았다 — 남은 동기화 훅만. 없으면(옛 앱) 조직 훅 전부.
    runner("UserPromptSubmit", input, extra, T.runner, opts.only ? { LIVELY_HOOK_ONLY: PROMPT_BG_HOOKS.join(",") } : {});
    return;
  }
  if (event === "stop") {
    // 루프가드 신호는 조직 Stop 훅에 그대로 준다(후속 턴이면 loop_count>0 — 다른 출처의 후속일 수 있다).
    const extra = { stop_hook_active: Number(input?.loop_count) > 0 };
    workFlag("Stop", input, extra);
    runner("Stop", input, extra);
    return;
  }
  if (event === "sessionEnd") {
    const extra = { reason: String(input?.reason || input?.final_status || "") };
    workFlag("SessionEnd", input, extra);
    runner("SessionEnd", input, extra, T.runnerEnd);
    return;
  }
  if (event === "subagentStop" || event === "preCompact") {
    const ev = event === "subagentStop" ? "SubagentStop" : "PreCompact";
    workFlag(ev, input, {});
    runner(ev, input, {});
  }
}

// 입력은 파일로 넘긴다(프롬프트가 길 수 있어 argv·env 로는 못 싣고, 부모가 곧 끝나므로 파이프 쓰기를 기다릴 수도 없다).
//  자리는 공유 tmp 가 아니라 ~/.lively/cursor-bg — 프롬프트 원문이 담기므로 남이 미리 만든 디렉터리에 쓰지 않게(리눅스 공유 /tmp).
//  자식이 읽자마자 지운다. 못 띄우면 파일을 지우고 조용히 넘어간다 — 응답(유효 JSON 한 줄)은 이것과 무관하다.
//  ⚠ Windows 실기기 미측정 — Cursor 가 훅을 kill-on-close Job Object 로 감싸면 자식이 함께 죽는다(그땐 부수효과만 빠지고 세션은 그대로).
const BG_DIR = join(LIVELY, "cursor-bg");
const BG_STALE_MS = 3600_000;
// 입력파일 이름이 곧 세션별 차례의 번호표다(아래 «세션별 차례») — job.<띄운 시각 13자리>.<pid>.<난수>.<세션 열쇠>.json.
//  이름 순서 = 띄운 순서. 세션 열쇠(safeId)엔 점이 들 수 있어 자리(다섯째 칸부터)로 읽는다.
const turnKey = (sid) => safeId(sid || "nosession");
const bgFile = (sid) => join(BG_DIR, `job.${String(Date.now()).padStart(13, "0")}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.${turnKey(sid)}.json`);
const jobKeyOf = (name) => { const p = String(name).split("."); return p.length >= 6 && p[0] === "job" && p[p.length - 1] === "json" ? p.slice(4, -1).join(".") : null; };
function sweepBg() {
  const now = Date.now();
  try {
    for (const f of readdirSync(BG_DIR)) {
      try { if (now - statSync(join(BG_DIR, f)).mtimeMs > BG_STALE_MS) unlinkSync(join(BG_DIR, f)); } catch { /* 경합 */ }
    }
  } catch { /* */ }
}
function spawnDeferred(event, input, opts = {}) {
  let f = "";
  try {
    mkdirSync(BG_DIR, { recursive: true, mode: 0o700 });
    sweepBg();
    f = bgFile(sessionIdOf(input));
    writeFileSync(f, JSON.stringify({ input, sessionDir: SESSION_DIR, opts }), { mode: 0o600, flag: "wx" });
    const c = spawn(NODE, [SELF, "--deferred", event, f], { detached: true, stdio: "ignore", windowsHide: true, env: process.env });
    c.on("error", () => { try { unlinkSync(f); } catch { /* */ } });
    c.unref();
  } catch { if (f) { try { unlinkSync(f); } catch { /* */ } } }
}

// 세션별 차례 — 뒤 작업끼리 겹치면 «작업 중»(beforeSubmitPrompt)이 짧은 턴의 «쉼»(stop)보다 늦게 도착하고, 연달은 턴의 조직
//  훅이 겹쳐 돈다(종전엔 Cursor 가 훅을 차례로 기다려 저절로 직렬이었다 — 격리 리뷰). 세션마다 자물쇠 파일 하나로 줄 세운다.
//  차례는 **띄운 순서**다 — 훅 프로세스가 동기로 쓴 입력파일(번호표)의 이름 순서. 같은 세션에 먼저 띄운 번호표가 남아 있으면
//  (그 뒤 작업이 아직 자물쇠를 못 잡았다) 그것부터 보낸다. 번호표는 자물쇠를 잡은 뒤에 걷으므로 그 사이에 끼어들 틈이 없다.
//  ⚠ 자물쇠에 «먼저 닿은 쪽» 이 먼저면 안 된다: 분리된 자식의 node 기동이 늦으면(부하) 짧은 턴의 stop 뒤 작업이 앞질렀다 —
//   앞 작업 기동이 0.2초만 늦어도 «쉼» 뒤에 «작업 중» 이 도착했다(CI 실측, cursor-adapter.test R45 — 받는 쪽은 도착 순서대로 새긴다).
//  자물쇠 주인이 죽어 남은 것은 상한(한 작업의 최대 시간 + 여유) 뒤에 걷는다. 그만큼 묵은 번호표도 죽은 것으로 보고 넘는다(지우지는
//  않는다 — 1시간 청소가 걷는다). 기다림에도 같은 상한을 둔다 — 넘으면 차례를 포기하고 돈다(부수효과를 잃는 것보다 순서가 한 번
//  흔들리는 쪽이 낫다).
const LOCK_MAX_MS = T.runner + T.workFlag + 5000;
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* */ } };
function earlierTicket(key, mine) {
  const live = (f) => { try { return Date.now() - statSync(join(BG_DIR, f)).mtimeMs <= LOCK_MAX_MS; } catch { return false; } };
  try { return readdirSync(BG_DIR).some((f) => f < mine && jobKeyOf(f) === key && live(f)); } catch { return false; }
}
function acquireTurn(sid, mine) {
  const key = turnKey(sid);
  const lock = join(BG_DIR, `lock.${key}`);
  const end = Date.now() + LOCK_MAX_MS;
  for (;;) {
    //  곧바로 다시 하는 것은 묵은 자물쇠를 **걷었거나** 그 사이 **사라졌을 때**뿐이다. 그 밖엔 아래 쉼(0.1초)을 거친다.
    //   상한은 어느 길로 돌든 바퀴마다 본다 — 곧바로 다시 하는 길이 상한을 건너뛰면, 같은 실패가 되풀이될 때 영영 돈다(CPU 하나를 끝없이).
    let again = false;
    if (!earlierTicket(key, mine)) {
      try { writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 }); return lock; }
      catch (e) {
        //  자리가 사라졌으면(ENOENT — 지운 홈 · 걷힌 샌드박스) 줄도 없다 — 기다리지 않고 돈다(cursor-adapter 시험이 샌드박스를 걷은 뒤
        //   줄 서 있던 뒤 작업이 몇 시간씩 돌았다). 권한 등 다른 실패는 상한·쉼으로.
        if (e?.code === "ENOENT") return "";
        if (e?.code === "EEXIST") {
          try { if (Date.now() - statSync(lock).mtimeMs > LOCK_MAX_MS) { unlinkSync(lock); again = true; } }
          //  묵은 자물쇠를 **못 걷으면**(권한 · 읽기 전용이 된 디스크 · 자물쇠 자리에 선 디렉터리) 곧바로 다시 하지 않는다 — 걷기가 매번
          //   같은 까닭으로 실패해 쉬지도 상한도 보지 않고 돌았다(#6174). 상한까지 기다린 뒤 차례 없이 돈다.
          catch (e2) { again = e2?.code === "ENOENT"; }
        }
      }
    }
    if (Date.now() > end) return "";
    if (!again) sleepSync(100);
  }
}
function runDeferred(event, file) {
  let job = null;
  try { job = JSON.parse(readFileSync(file, "utf8")); } catch { try { unlinkSync(file); } catch { /* */ } return; }
  SESSION_DIR = String(job?.sessionDir || "");
  const input = asObj(job?.input) || {};
  let lock = "";
  try { lock = acquireTurn(sessionIdOf(input), basename(file)); }
  finally { try { unlinkSync(file); } catch { /* */ } }   // 번호표는 자물쇠를 잡은 뒤에 걷는다(위 «세션별 차례»)
  try { deferredWork(event, input, asObj(job?.opts) || {}); } catch { /* 뒤 작업 실패는 세션과 무관 */ }
  finally { if (lock) { try { unlinkSync(lock); } catch { /* */ } } }
}

// ── 기록 알림 — 끼어드는 메시지 대신 숨은 리마인더(#5922) ─────────────────────────────
// Cursor 의 stop 은 넛지를 followup_message 로만 낼 수 있고, Cursor 는 그것을 **다음 사용자 메시지로 자동 제출**한다(공식 문서
//  «automatically submit it as the next user message» · 번들 isAutoFollowupFromStopHook). 화면엔 사용자가 보낸 말풍선으로
//  올라가고 기록 턴이 하나 더 돈다 — 한 고객사(커서 앱 사용자)가 그 때문에 훅을 지웠다(#5675). 그래서 stop 은 아무것도 내지
//  않고, 넛지를 **모델에만 가는 두 자리**로 옮긴다. 둘 다 Cursor 가 <system_reminder> 로 감싸 모델에만 보낸다(화면엔 안 보인다 —
//  앱 3.32.25 번들 HOOK_STEPS_SUPPORTING_ADDITIONAL_CONTEXT · CLI 2026.11.22 실측: 숨긴 맥락을 모델이 답했고 대조군은 «모릅니다»).
//   ① 턴 도중(postToolUse) — 편집·셸 뒤에 게이트가 --peek 로 «넛지할 상황»(작업했고·기록 없음·범위 안)이라 하면 «하던 일을
//      마치고 끝내기 전에 기록» 을 붙인다. 턴당 1회 · 세션당 REMIND_MAX 회. 공식 문서에 있는 자리다(postToolUse additional_context).
//      이미 기록한 세션(.writeback)·작업 표시가 없는 세션(.worked 없음)은 게이트를 띄우지 않는다 — 편집마다 node 하나를 더
//      띄우는 핫패스라서(격리 리뷰). 두 칸 모두 게이트가 언제나 통과시키는 칸이라 판정은 같다.
//      CLI 실측: 파일을 만든 턴 안에서 모델이 기록까지 하고 끝났고, 사용자에겐 알림이 보이지 않았다.
//   ② 다음 턴(beforeSubmitPrompt) — ①을 넘기고 기록 없이 끝난 턴은 stop 의 게이트(세션당 1회 그대로)가 막는다. 그 넛지를
//      followup 대신 CARRY 파일로 남겼다가 다음 질문의 맥락에 «이번 답을 마치고 기록» 으로 싣는다. ⚠ 이 자리의 맥락 주입은 공식
//      문서에 없다(번들·실측으로만 확인 — 문서는 continue·user_message 뿐). 그래서 ① 이 주 경로고 ② 는 받침이다. 맥락을 버리는
//      옛 앱(2.x)엔 싣지 않는다(CARRY 도 남기지 않는다).
//  한 세션의 알림은 많아야 셋이다 — ① 두 번 + ② 한 번(종료 게이트의 세션당 1회는 종전 그대로).
//  잃는 것: 마지막 턴에 ①을 넘기고 세션을 닫으면 그 세션은 넛지 없이 끝난다(종전 followup 은 그 자리에서 붙잡았다). 옛 앱(2.x)은
//   ② 가 없다 — 끼어드는 followup 을 되살리지 않고 ① 에만 기댄다(2.x 의 postToolUse 맥락 전달은 미측정).
const SID_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;   // 게이트·work-flag 의 SID_RE 와 같다 — 플래그 파일 이름의 일부가 된다
const REMIND_MAX = 2;
const REMIND_TOOLS = /^(?:Write|Bash)$/;   // 번역 뒤 이름 — 편집·셸(셸 편집은 work-flag 가 .worked 로 센다). 우리 MCP 쓰기는 기록 자체다
const REMIND_TAIL = "이 안내는 사용자 화면에 보이지 않으니 사용자에게 언급하지 마세요. 기록할 것이 없으면 그대로 끝내면 됩니다. "
  + "Cursor 세션에는 기록 전용 fork 가 없으니, 아래에서 fork 를 말하는 문장은 건너뛰고 라이블리 MCP 도구로 직접 기록하세요.";
const REMIND_HEAD = {
  midTurn: "[라이블리 기록 알림 — 사용자에게는 보이지 않는 안내] 이 세션에서 한 작업이 아직 라이블리에 기록되지 않았습니다. "
    + "지금 하던 일을 끝까지 마친 뒤, 답을 끝내기 전에 아래 안내에 따라 기록하세요. " + REMIND_TAIL,
  nextTurn: "[라이블리 기록 알림 — 사용자에게는 보이지 않는 안내] 이 세션의 앞선 턴에서 한 작업이 아직 라이블리에 기록되지 않았습니다. "
    + "이번 요청에 먼저 답한 뒤, 끝내기 전에 아래 안내에 따라 기록하세요. " + REMIND_TAIL,
};
const flagOf = (sid, name) => join(FLAG_DIR, `${sid}.${name}`);
const flagExists = (p) => { try { statSync(p); return true; } catch { return false; } };
// O_EXCL 점유 — 병렬 툴콜의 훅끼리 한 턴에 하나만 낸다(게이트 .blocked 와 같은 방식).
const claimFlag = (p) => { try { mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 }); writeFileSync(p, "", { flag: "wx", mode: 0o600 }); return true; } catch { return false; } };
const dropFlag = (p) => { try { unlinkSync(p); } catch { /* 없었다 */ } };
// 게이트 출력에서 막은 이유(넛지 본문 — 어드민 문구 우선, 게이트가 고른다)를 꺼낸다. 막지 않았으면 "".
function blockReasonOf(out) {
  for (const l of String(out || "").split(/\r?\n/)) {
    const g = asObj(tryJson(l.trim()));
    if (g && g.decision === "block" && String(g.reason || "").trim()) return String(g.reason).trim();
  }
  return "";
}
// 턴 경계 — «이번 턴에 이미 알렸다» 를 걷는다(새 질문 · 턴 끝).
const endRemindTurn = (input) => { const sid = sessionIdOf(input); if (SID_OK.test(sid)) dropFlag(flagOf(sid, "cursor-remind-turn")); };
// ① 턴 도중 알림 — 붙일 본문 또는 "".
function midTurnReminder(input, toolName) {
  const sid = sessionIdOf(input);
  if (!SID_OK.test(sid) || !REMIND_TOOLS.test(toolName)) return "";
  //  게이트 결정표의 값싼 칸(.writeback 있음 · .worked 없음 → 언제나 통과)은 여기서 먼저 본다 — 편집마다 node 를 하나 더 띄우지 않게.
  if (flagExists(flagOf(sid, "cursor-remind-turn")) || flagExists(flagOf(sid, "writeback")) || !flagExists(flagOf(sid, "worked"))) return "";
  let slot = 0;
  for (let n = 1; n <= REMIND_MAX && !slot; n++) if (!flagExists(flagOf(sid, `cursor-remind.${n}`))) slot = n;
  if (!slot) return "";
  const reason = blockReasonOf(runScript("stop-writeback-gate.mjs", ["--peek"], payload("Stop", input, { stop_hook_active: false }), TEST_PEEK_MS || T.peek));
  if (!reason || !claimFlag(flagOf(sid, "cursor-remind-turn"))) return "";
  claimFlag(flagOf(sid, `cursor-remind.${slot}`));
  return `${REMIND_HEAD.midTurn}\n\n${reason}`;
}
// ② 다음 턴으로 넘기기 — stop 에서 남기고, 다음 beforeSubmitPrompt 가 꺼내 싣는다(한 번만). 그 사이 기록했으면 버린다.
function leaveCarry(input, reason) {
  const sid = sessionIdOf(input);
  if (!SID_OK.test(sid)) return;
  try { mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 }); writeFileSync(flagOf(sid, "cursor-carry"), reason, { mode: 0o600 }); } catch { /* 넛지를 잃을 뿐 */ }
}
function takeCarry(input) {
  const sid = sessionIdOf(input);
  if (!SID_OK.test(sid)) return "";
  let reason = "";
  try { reason = readFileSync(flagOf(sid, "cursor-carry"), "utf8").trim(); } catch { return ""; }
  dropFlag(flagOf(sid, "cursor-carry"));
  if (!reason || flagExists(flagOf(sid, "writeback"))) return "";
  return `${REMIND_HEAD.nextTurn}\n\n${reason}`;
}

// 이벤트별 처리 → Cursor 에 낼 출력 객체(stdout 쓰기는 main 이 한 번만).
function handle(input) {
  if (DEFERRED.has(EVENT)) { spawnDeferred(EVENT, input); return fallbackFor(EVENT); }

  if (EVENT === "beforeSubmitPrompt") {
    // 맥락을 내는 조직 훅(지식 회수·AGENTS.md 주입·라우터 …)만 예산 안에서 기다려 싣는다 — Cursor 는 이것을 <system_reminder> 로
    //  감싸 모델에만 보낸다(화면엔 안 보인다 — 3.31.15·CLI 2026.11.22 실기기, #5675). 동기화 훅·work-flag 는 그 **뒤에** 띄운다:
    //  내려받기가 프로젝트 붙이기(첫 지시)보다 앞서지 않게 하려는 것이다(종전 한 러너 안의 sort 순서 0 → 5 와 같은 앞뒤).
    //  옛 앱(2.x)은 맥락을 버리므로 기다리지 않고 종전처럼 전부 뒤로 보낸다(넘겨 둔 기록 알림도 못 싣는다 — 위 «기록 알림» ②).
    endRemindTurn(input);
    if (promptCtxDropped()) { spawnDeferred(EVENT, input); return fallbackFor(EVENT); }
    const extra = { prompt: String(input?.prompt || "") };
    //  넘겨 둔 기록 알림을 맨 앞에 — 맥락이 상한(1만 자)을 넘어 잘려도 알림은 남게.
    const text = joinCtx([takeCarry(input), contextOf(runner("UserPromptSubmit", input, extra, T.promptKill,
      { LIVELY_HOOK_SKIP: PROMPT_BG_HOOKS.join(","), LIVELY_HOOK_EVENT_BUDGET_MS: String(T.promptCtx) }))]);
    spawnDeferred(EVENT, input, { only: true });
    return text ? { continue: true, additional_context: capCtx(text) } : { continue: true };
  }

  if (EVENT === "stop") {
    // 턴 종료. 상태 보고(쉼)·조직 Stop 훅은 뒤에서(위 «뒤로 미루는 이벤트»). 기록 게이트는 **정상 완료(completed)** 일 때만 —
    //  중단·오류로 끝난 턴에 «기록하라» 를 덧붙이면 사람이 멈춘 것을 다시 굴린다(claude StopFailure 에 게이트를 안 거는 것과 같다).
    //  게이트가 막아도 **followup_message 를 내지 않는다** — Cursor 는 그것을 사용자 말풍선으로 자동 제출해 대화에 끼어든다(#5675
    //  녹화 · 고객이 훅을 지운 이유). 넛지는 CARRY 로 남겨 다음 질문에 숨겨 싣는다(위 «기록 알림» ②).
    //  루프가드: 게이트가 <sid>.blocked 로 세션당 1회를 보장하고, 후속 턴이면(loop_count>0) stop_hook_active 로 알린다.
    spawnDeferred("stop", input);
    endRemindTurn(input);
    const extra = { stop_hook_active: Number(input?.loop_count) > 0 };
    if (String(input?.status || "") !== "completed") return {};
    const reason = blockReasonOf(runScript("stop-writeback-gate.mjs", [], payload("Stop", input, extra), T.gate));
    if (reason && !promptCtxDropped()) leaveCarry(input, reason);   // 옛 앱은 다음 질문에 실을 수 없다 — 남기지 않는다
    return {};
  }

  if (EVENT === "sessionStart") {
    // 맥락 주입의 정본 자리 — 첫 턴이 이 훅을 기다리고(실측) additional_context 에 클라이언트 상한이 없다.
    //  session-preload(조직 맥락·라이브 현황 + 런타임설정 갱신·자가 업데이트 트리거) · 자산 sync · 조직 SessionStart 훅 ·
    //  work-flag(압축 직후 재개 넛지)를 차례로 돌리고 본문만 모아 한 번에 싣는다.
    const extra = { source: "startup" };
    const ctx = [];
    ctx.push(contextOf(runScript("session-preload.mjs", ["--harness", HARNESS], "", T.preload)));
    runScript("sync-harness-assets.mjs", ["--harness", HARNESS], "", T.sync);
    ctx.push(contextOf(runner("SessionStart", input, extra)));
    ctx.push(contextOf(workFlag("SessionStart", input, extra)));
    const text = joinCtx(ctx);
    return text ? { additional_context: text } : {};
  }

  if (EVENT === "preToolUse") {
    // MCP 툴은 여기서 서버를 모른다 → beforeMCPExecution 이 org 훅을 돌린다(이중 실행 방지 — 중립값 {}).
    if (isMcpName(input?.tool_name)) return {};
    const { tool_name, tool_input, cursor_tool_name } = toolOf(input);
    return permissionOut(decisionOf(runner("PreToolUse", input, { tool_name, tool_input, cursor_tool_name, tool_use_id: String(input?.tool_use_id || "") })));
  }

  if (EVENT === "beforeMCPExecution") {
    // ── MCP 툴의 조직 거버넌스 자리 — 서버 이름이 여기에만 있다(mcp_server_name). claude 형으로 정규화해 org 훅을 돌린다.
    const server = String(input?.mcp_server_name || "");
    const tool = mcpBare(input?.tool_name);
    const toolUseId = String(input?.tool_use_id || "");
    if (!server || !tool) return {};
    rememberMcpServer(toolUseId, server);
    const d = decisionOf(runner("PreToolUse", input, { tool_name: mcpFull(server, tool), tool_input: argsOf(input?.tool_input), cursor_tool_name: `MCP:${tool}`, tool_use_id: toolUseId }));
    const out = permissionOut(d, { ask: true });
    delete out.additional_context;     // beforeMCPExecution 은 컨텍스트 계약이 없다(결정만) — 실어도 버려진다
    return out;
  }

  if (EVENT === "postToolUse") {
    let tool_name, tool_input, cursor_tool_name;
    const toolUseId = String(input?.tool_use_id || "");
    if (isMcpName(input?.tool_name)) {
      const server = recallMcpServer(toolUseId);
      if (!server) return {};          // 서버를 모른다 — 추측하지 않는다(머리말 MCP 항)
      const tool = mcpBare(input?.tool_name);
      tool_name = mcpFull(server, tool); tool_input = argsOf(input?.tool_input); cursor_tool_name = `MCP:${tool}`;
    } else ({ tool_name, tool_input, cursor_tool_name } = toolOf(input));
    // tool_response: claude 계약의 이름. Cursor 는 tool_output(JSON 문자열)로 준다 — 풀 수 있으면 객체, 아니면 원문.
    const rawOut = input?.tool_output;
    const parsed = typeof rawOut === "string" ? tryJson(rawOut) : rawOut;
    const extra = { tool_name, tool_input, cursor_tool_name, tool_use_id: toolUseId, tool_response: parsed === undefined ? (rawOut ?? null) : parsed };
    const ctx = [contextOf(runner("PostToolUse", input, extra))];
    // work-flag 는 matcher 범위 안에서만(툴콜마다 프로세스를 하나 더 띄우지 않기 위해 — claude 와 같은 이유).
    if (WORK_FLAG_TOOLS.test(tool_name)) ctx.push(contextOf(workFlag("PostToolUse", input, extra)));
    //  기록 알림 ①(위 «기록 알림») — work-flag 가 이번 편집의 .worked 를 세운 **뒤**에 판정한다. 맨 앞에(잘려도 남게).
    const text = joinCtx([midTurnReminder(input, tool_name), ...ctx]);
    return text ? { additional_context: capCtx(text) } : {};
  }

  // 모르는 이벤트(hooks.json 이 더 넓게 배선된 경우) — 아무것도 막지 않는 빈 객체.
  return {};
}

// stdout 은 **정확히 한 번**. 권한 단계에서 비JSON·중복이면 그 툴이 막힌다(머리말 ⚠⚠).
//  ⚠ 끝내기는 쓰기가 다 나간 **뒤**다 — process.exit 는 파이프에 남은 쓰기를 버린다. macOS 의 파이프 쓰기는 비동기라
//   64KB 를 넘는 sessionStart 맥락이 잘린 JSON 으로 나갔다(격리 리뷰 재현 2026-10-20: 65,537바이트에서 끊김 → 맥락 주입
//   통째로 유실). 읽는 쪽이 멈춰 콜백이 영영 안 오면 5초 뒤 끝낸다(그땐 어차피 Cursor 가 우리를 기다리지 않는다).
let wrote = false;
function emitAndExit(obj) {
  if (wrote) return;
  wrote = true;
  setTimeout(() => process.exit(0), 5000);
  try { process.stdout.write(JSON.stringify(obj) + "\n", () => process.exit(0)); }
  catch { process.exit(0); }   // 파이프가 이미 닫혔다
}
const fallbackFor = (ev) => (ev === "beforeSubmitPrompt" ? { continue: true } : {});

async function main() {
  let out = fallbackFor(EVENT);
  try {
    let input = {};
    try { input = JSON.parse((await readStdin()) || "{}"); } catch { /* 비JSON — 빈 입력으로 진행 */ }
    //  범위 판정은 «세션을 연 자리» 여야 흔들리지 않는다 — 이벤트마다 바뀔 수 있는 cwd 보다 작업 공간 첫 폴더를 먼저 본다.
    SESSION_DIR = (Array.isArray(input?.workspace_roots) && typeof input.workspace_roots[0] === "string" && input.workspace_roots[0]) || (typeof input?.cwd === "string" && input.cwd) || process.env.CURSOR_PROJECT_DIR || "";
    out = handle(asObj(input) || {}) || out;
  } catch { /* 어떤 실패도 아래 유효 출력 한 번으로 수렴 */ }
  emitAndExit(out);
}

// `--budget` 은 Cursor 이벤트가 아니다 — 시험이 시간 예산 표를 읽는 입구(위 «시간 상한»).
if (EVENT === "--budget") process.stdout.write(JSON.stringify({ stdinMs: T.stdin, events: BUDGET_MS }) + "\n");
// `--deferred <이벤트> <입력파일>` — spawnDeferred 가 띄운 뒤 작업(위 «뒤로 미루는 이벤트»). stdout 은 아무도 안 읽는다.
else if (EVENT === "--deferred") runDeferred(process.argv[3] || "", process.argv[4] || "");
else main().catch(() => emitAndExit(fallbackFor(EVENT)));   // 최후 방어 — main 이 죽어도 유효 JSON 한 줄(권한 단계 차단 방지)
