#!/usr/bin/env node
// 라이블리 ↔ Antigravity CLI 어댑터 — claude·codex·opencode 와 **같은 거버넌스**를 antigravity 세션에 붙인다.
//
// 왜 어댑터가 필요한가(#1689 실측): antigravity 의 훅은 hooks.json 에 command 를 등록하는 방식이라 claude 와
//  비슷해 보이지만, **stdin 페이로드(camelCase/protojson)와 stdout 계약(decision 필수)이 다르다.** 우리 러너
//  (~/.lively/hooks/*.mjs)는 claude 형(snake_case) 계약이므로, 이 얇은 어댑터가 양쪽을 번역한다 — 러너 쪽
//  로직은 하네스 공통이고 여기엔 매핑만 있다(로직을 여기 복제하면 그 순간 네 번째 구현이 생긴다).
//
// 설치: user-install 이 hooks.json(플러그인 ~/.gemini/config/plugins/lively/)에 이 파일을 가리키는 command 를
//  등록한다. 파일 자체는 ~/.lively/hooks/ 에 살므로(HOOK_SCRIPTS) 자동 업데이트가 러너와 함께 갱신한다.
//
// ⚠⚠ **유효한 decision 출력이 최우선 불변식이다(#1689 실측).** antigravity 1.5.29 이하는 PreToolUse 훅 출력이 invalid 면
//   (예: `{}` — decision 누락) 그 세션의 **모든 툴 호출을 fail-closed deny** 한다 — 에러 문구에 훅 언급도 없어
//   ("invalid tool call error (invalid_args) tool call denied with reason: ") 원인 추적이 안 된다. 그래서 이
//   어댑터는 어떤 실패 경로에서도 stdout 에 **정확히 한 번, 유효한 JSON** 을 쓴다. 러너가 아예 없어도 통과한다.
//
// ⚠ **중립값(«우리는 의견이 없다»)은 판마다 다르다(#6950 실측 2026-12-28).** 중립이면 승인 여부가 훅이 없을 때와 같아야 한다.
//   · 1.5.4 이상은 `allow` 다. 이름과 달리 승인이 아니라 «통과» 라서 사용자의 승인 정책이 그대로 판정한다(1.5.4~1.6.4 실측,
//     벤더 문서 "a pass-through, not auto-approval"). 승인을 건너뛰는 값은 `auto_approve` 이고 여기서는 내지 않는다.
//     이 판들에서 `ask` 는 중립이 아니다. 1.5.27 부터 승인이 필요 없던 앱 내부 도구(update_focus 등)까지 매번 승인 창을 띄운다.
//   · 그 아래는 `ask` 다. 1.1.13 에서는 `allow` 가 사용자 동의 UI 를 건너뛰었고, `ask` 는 사용자의 승인 상태를 바꾸지 않았다(#1689).
//   입력에 판 번호가 없어, 1.5.4 가 더한 칸(hookEventName · toolCall.id)이 있으면 새 판으로 본다.
//
// ⚠ 이 파일은 ~/.lively/hooks/ 안에서 러너들과 같은 디렉터리에 살지만, opencode-plugin.js 와 같은 이유로
//   **자립(상대 import 0)** 을 유지한다 — 툴 이름 상수는 인라인이고, harness-registry 의 antigravity.tools 와의
//   일치는 kit/hooks/antigravity-adapter.test.mjs 가 고정한다.

import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync as nodeSpawnSync } from "node:child_process";

const spawnSync = (command, args, options) => {
  const sandboxNode = process.env.LIVELY_HOST_EFFECTS_TEST_MODE === "sandbox"
    && /(?:^|[\\/])node(?:\.exe)?$/i.test(String(command));
  if (process.env.LIVELY_HOST_EFFECTS === "deny" && !sandboxNode) {
    const e = new Error(`HostEffects denied external-cli: ${command}`);
    e.code = "LIVELY_HOST_EFFECT_DENIED";
    throw e;
  }
  return nodeSpawnSync(command, args, options);
};

const HARNESS = "antigravity";
const EVENT = process.argv[2] || "";
const LIVELY = join(process.env.LIVELY_HOME || homedir(), ".lively");
const HOOKS = join(LIVELY, "hooks");
// hooks.json command 가 이미 번들 node 절대경로로 이 파일을 실행한다(#355) → 자식도 같은 실행자면 충분하다.
const NODE = process.execPath;

// work-flag(세션 상태·기록 인정)를 부를 툴 — claude 의 PostToolUse matcher 두 개와 **같은 범위**:
//  ① 우리 MCP 툴(어댑터 정규화 후 mcp__lively__* — 아래 normalizeTool) ② 파일 편집 툴(antigravity 실측 이름).
//  ⚠ harness-registry.mjs 의 antigravity.tools({mcpMatcher, edit}) 와 일치해야 한다(테스트가 고정).
const WORK_FLAG_TOOLS = /^(?:mcp__lively__.*|write_to_file|replace_file_content|write_file|edit_file)$/;

// antigravity 의 MCP 호출은 이름이 전부 `call_mcp_tool` 이고 서버·툴은 args 에 온다(#1689 실측) —
//  이름 접두어 파싱이 불가하므로 여기서 claude 형(`mcp__<server>__<tool>`)으로 정규화해 러너에 넘긴다.
//  work-flag 의 mcpToolName()·org 훅의 matcher(mcp__lively__.*)가 전부 이 정규화를 전제로 동작한다.
function normalizeTool(name, args) {
  if (name === "call_mcp_tool") {
    const server = String(args?.ServerName || "");
    const tool = String(args?.ToolName || "");
    return { tool_name: `mcp__${server}__${tool}`, tool_input: (args && typeof args.Arguments === "object") ? args.Arguments : {} };
  }
  return { tool_name: String(name || ""), tool_input: (args && typeof args === "object") ? args : {} };
}

// 러너 1회 실행 → stdout(문자열). 어떤 실패든 "" 로 삼킨다(fail-open).
//  killSignal SIGKILL: 러너가 타임아웃을 살아남아 세션을 막는 일이 없게(no-block 불변식, opencode 어댑터와 동형).
// 세션 폴더(#5016) — 훅은 이 값으로 기록 범위를 판정한다(record-scope.mjs sessionDirOf). 어댑터가 띄운 훅 프로세스의 cwd 는
//  세션 작업 위치가 아니라서(hooks.json 자리·workspace root·~/.cursor) 시작 훅(session-preload — 빈 입력으로 부른다)이 엉뚱한 폴더를
//  보지 않게 env 로 함께 넘긴다. main 이 입력을 읽자마자 채운다.
let SESSION_DIR = "";
function runScript(script, args, stdin, timeout) {
  try {
    const r = spawnSync(NODE, [join(HOOKS, script), ...args], {
      input: stdin, encoding: "utf8", timeout, killSignal: "SIGKILL",
      env: { ...process.env, LIVELY_HARNESS: HARNESS, ...(SESSION_DIR ? { LIVELY_SESSION_DIR: SESSION_DIR } : {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    return (r && typeof r.stdout === "string") ? r.stdout : "";
  } catch { return ""; }   // 러너 부재·spawn 실패 등 — 세션은 그대로 간다
}

// stdin(camelCase 페이로드)을 타임박스로 읽는다 — antigravity 는 stdin 을 바로 닫지만 hang 은 원리적으로 차단.
function readStdin(ms = 2000) {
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

// claude 형 러너 페이로드 — session_id 는 conversationId, cwd 는 워크스페이스 첫 경로(없으면 프로세스 cwd —
//  훅 cwd 는 hooks.json 디렉터리라 세션 작업 위치가 아니다. stop-writeback-gate 의 work-root 판정이 이 값을 쓴다).
const payload = (event, input, extra) => JSON.stringify({
  hook_event_name: event,
  session_id: String(input?.conversationId || ""),
  transcript_path: String(input?.transcriptPath || ""),
  cwd: (Array.isArray(input?.workspacePaths) && input.workspacePaths[0]) || process.cwd(),
  ...extra,
});

// 15000 = harness-registry 의 runnerCapMs — 러너가 이보다 앞서 끝내도록 예산을 잡는다(#5034). 바꾸면 함께 바꾼다.
const runner = (event, input, extra, timeout = 15000) =>
  runScript("run-custom.mjs", [event, "--harness", HARNESS], payload(event, input, extra), timeout);
const workFlag = (event, input, extra) =>
  runScript("work-flag.mjs", ["--harness", HARNESS], payload(event, input, extra), 5000);

// run-custom PreToolUse 출력에서 결정을 꺼낸다. 비JSON/무출력이면 null(= 아무 결정 없음).
function decisionOf(out) {
  try {
    const h = JSON.parse(String(out || "").trim()).hookSpecificOutput;
    return (h && typeof h === "object" && !Array.isArray(h)) ? h : null;
  } catch { return null; }
}

// 중립값 — 판정 기준은 머리말 «중립값은 판마다 다르다». 입력을 못 읽었으면 판을 모르므로 옛 판으로 본다.
const neutral = (input) => ({ decision: input?.hookEventName || input?.toolCall?.id ? "allow" : "ask" });

// 이벤트별 처리 → antigravity 가 요구하는 출력 객체를 반환한다(stdout 쓰기는 main 이 한 번만).
function handle(input) {
  if (EVENT === "PreInvocation") {
    // SessionStart 등가 = invocationNum==0 (매 모델 호출마다 발화하므로 0회차에만 부수효과를 건다).
    //  컨텍스트 주입은 여기서 하지 않는다 — 플러그인 rules/AGENTS.md 를 하네스가 네이티브 로드하고(설치기가
    //  발행·갱신), injectSteps 로 org-context 를 실으면 세션마다/호출마다 중복 주입 위험이 있다(#1689 실측 설계).
    //  그래서 session-preload 는 stdout 을 버리고 **부수효과만** 쓴다(opencode 와 동형): 런타임설정 갱신 ·
    //  context.md write-back · 키트 자가 업데이트 트리거.
    if (Number(input?.invocationNum) === 0) {
      runScript("session-preload.mjs", ["--harness", HARNESS], "", 20000);
      runScript("sync-harness-assets.mjs", ["--harness", HARNESS], "", 20000);
      runner("SessionStart", input, {});
      workFlag("SessionStart", input, {});
    }
    return {};
  }

  if (EVENT === "PreToolUse") {
    // ── 조직 거버넌스가 실제로 걸리는 자리 ──
    //  claude 의 permissionDecision 중 deny 와 ask(defer 도 «사람이 정한다» 라 같다)를 전파하고, 그 외엔 중립값이다.
    //  (run-custom 의 relay 기본값이 deny·ask·defer 라 allow 는 애초에 안 온다 — 와도 중립으로 둔다:
    //   관리자 훅이 멤버의 동의 UI 를 소리 없이 건너뛰게 하지 않는다는 원칙은 하네스가 바뀌어도 같다.)
    const { tool_name, tool_input } = normalizeTool(input?.toolCall?.name, input?.toolCall?.args);
    const d = decisionOf(runner("PreToolUse", input, { tool_name, tool_input }));
    if (d?.permissionDecision === "deny") {
      return { decision: "deny", reason: `Lively 정책으로 차단됨: ${d.permissionDecisionReason || "관리자 훅이 이 도구 호출을 거부했습니다."}` };
    }
    if (d?.permissionDecision === "ask" || d?.permissionDecision === "defer") {
      return { decision: "ask", reason: `Lively 정책으로 확인이 필요함: ${d.permissionDecisionReason || "관리자 훅이 이 도구 호출을 사람에게 묻도록 했습니다."}` };
    }
    return neutral(input);
  }

  if (EVENT === "PostToolUse") {
    const { tool_name, tool_input } = normalizeTool(input?.toolCall?.name, input?.toolCall?.args);
    runner("PostToolUse", input, { tool_name, tool_input });
    // work-flag 는 matcher 범위 안에서만(툴콜마다 프로세스를 하나 더 띄우지 않기 위해 — claude 와 같은 이유).
    if (WORK_FLAG_TOOLS.test(tool_name)) workFlag("PostToolUse", input, { tool_name, tool_input });
    return {};
  }

  if (EVENT === "Stop") {
    // 종료 게이트 — claude 의 {"decision":"block"} 을 antigravity 의 {"decision":"continue"} 로 번역한다.
    //  antigravity 는 Stop 차단을 네이티브 지원하므로(codex·opencode 에선 못 하던) 기록 너지가 실제로 선다.
    //  루프가드: 게이트 자체가 <sid>.blocked 플래그로 세션당 1회를 보장한다(두 번째 Stop 은 무출력 통과).
    const gate = runScript("stop-writeback-gate.mjs", [], payload("Stop", input, {}), 10000);
    runner("Stop", input, {});
    workFlag("Stop", input, {});
    try {
      const g = JSON.parse(String(gate || "").trim());
      if (g && g.decision === "block") return { decision: "continue", reason: String(g.reason || "") };
    } catch { /* 게이트 무출력/비JSON = 차단 없음 */ }
    return {};
  }

  // 모르는 이벤트(hooks.json 이 더 넓게 배선된 경우) — 아무것도 막지 않는 빈 객체.
  return {};
}

// stdout 은 **정확히 한 번**. 이 불변식이 깨지면(무출력·중복·비JSON) 그 세션의 모든 툴이 fail-closed deny 된다.
let wrote = false;
function emitOnce(obj) {
  if (wrote) return;
  wrote = true;
  try { process.stdout.write(JSON.stringify(obj) + "\n"); } catch { /* 파이프가 이미 닫혔다 */ }
}

// 우리 스스로의 마감시각 — 하네스 timeout 에 기대지 않는다.
const DEADLINE_MS = 20 * 1000;

async function main() {
  let out = EVENT === "PreToolUse" ? neutral() : {};   // 실패 시에도 이 값이 나간다(fail-open)
  const watchdog = setTimeout(() => { emitOnce(out); process.exit(0); }, DEADLINE_MS);
  if (typeof watchdog.unref === "function") watchdog.unref();
  try {
    let input = {};
    try { input = JSON.parse((await readStdin()) || "{}"); } catch { /* 비JSON — 빈 입력으로 진행 */ }
    if (EVENT === "PreToolUse") out = neutral(input);
    SESSION_DIR = (Array.isArray(input?.workspacePaths) && typeof input.workspacePaths[0] === "string" && input.workspacePaths[0]) || "";
    out = handle(input) || out;
  } catch { /* 어떤 실패도 아래 유효 출력 한 번으로 수렴 */ }
  clearTimeout(watchdog);
  emitOnce(out);
}

main().then(() => process.exit(0)).catch(() => {
  // 최후 방어 — main 자체가 죽어도 유효 JSON 을 내고 끝낸다(fail-closed deny 방지, 상단 ⚠⚠ 참조).
  emitOnce(EVENT === "PreToolUse" ? neutral() : {});
  process.exit(0);
});
