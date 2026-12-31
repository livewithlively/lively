#!/usr/bin/env node
// 다중 이벤트 훅 — 배선(user-install)에 따라 PostToolUse·SessionStart·SessionEnd·UserPromptSubmit·Notification·Stop
//  (+ #4217 SubagentStop · #4219 PreCompact·SessionStart(compact) · #4821 StopFailure)으로 불린다. #1221 에서 뒤의 셋이 붙어 **세션 실행 단계(작업 중·확인 필요·대기 중)를 하네스가 직접 보고**한다
//  (종전엔 게이트웨이가 tmux 화면을 훔쳐보는 휴리스틱이었다 — reportedPhase 주석 참조). 이벤트별 동작:
//  - SessionEnd (#1059)  → reason 이 **사용자 정상 종료**(prompt_input_exit=/exit·Ctrl-D, logout)면 게이트웨이에
//      POST …/exited 로 보고 → 복원목록에서 '종료됨(대화 이어보기)'으로 구분(재부팅·강제kill 은 훅이 못 떠 미보고=중단됨).
//      여기서 조기 종료(flag·UUID 로직 무관).
//  - SessionStart/PostToolUse → 아래 플래그 기록 + claude UUID 매핑(#1059 정밀복원). SessionStart 에도 매핑을 붙인 건
//      PostToolUse(편집·MCP 툴)만으론 **편집·MCP 없는 대화**가 UUID 를 못 보고해 복원이 picker 로 폴백했기 때문.
// PostToolUse 세션별 작업 플래그를 플래그 디렉토리에 기록한다(차단 불가 이벤트, 판단 없음).
//  - Edit/Write 류 툴       → <session_id>.worked   (이 세션에서 의미있는 파일 작업을 했다)
//  - lively MCP 쓰기 툴     → <session_id>.writeback (이미 컨텍스트 스토어에 기록했다)
//  - lively MCP 아무 툴      → <session_id>.lively    (이 세션은 'lively work' 세션 — 자가 게이팅 신호, 읽기/쓰기 무관)
//  - 기록 fork 백그라운드 띄움 → <session_id>.writeback-pending.<자식 id> (그 자식의 SubagentStop 이 걷는다, #4217)
//  - 기록 넛지(#4219, record-nudge.mjs) → 메인이 인라인 텍스트 기록을 한 턴에 1,000자 이상 쓰면 PostToolUse 교정 문구,
//      압축 때 미기록 작업이 있으면 claude PreCompact 요약 지시문 + 압축 직후 SessionStart(compact) 알림. 막지는 않는다.
// stop-writeback-gate.mjs 가 이 플래그로 종료 시점에 1회 기록 너지를 결정한다(결정적, LLM 호출 0).
//   .lively 는 게이트 자가 게이팅(등록 work-root 밖에서도 lively 세션이면 게이트 작동)에 쓰인다.
// 게이트웨이 호출 없음(경로→도메인 lookup 엔드포인트 부재 — 스코프 fallback 조항대로 플래그만).
// 플래그 디렉토리: os.tmpdir()/lively-hooks (전 플랫폼 동일) — macOS 의 TMPDIR 는 유저별 0700 디렉토리라
// 공유 /tmp 의 심링크 사전심기/스푸핑 표면이 없다. 재부팅 시 자동 소멸, GC 불요.
// 페일오픈: 어떤 실패든 무출력 exit 0. 비활성화(incognito): LIVELY_OFF=1 (구 LIVELY_HOOKS_OFF — alias)
// ⚠ argv 는 거의 안 본다 — session-preload 가 자체설치 MCP 커버용 엔트리를 `work-flag.mjs --ext-pull` 로 배선하는데(#959),
//  그 sentinel 인자는 settings 엔트리를 회수-교체하기 위한 **정체성 discriminator**다. 예외 하나(#6302): `--ext-pull` 로 불렸는데
//  인입 도구(pull_tools)가 아니면 곧바로 나간다 — codex 엔트리는 matcher 를 넓게 고정할 수밖에 없어서다(아래 해당 줄 주석).
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, unlinkSync, openSync, readSync, closeSync, fstatSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
// 툴 이름은 하네스마다 다르다(대소문자·MCP 접두어 형태까지) — 문자열을 여기 박으면 그 하네스에서 판정이
//  **항상 false** 가 되어 세션 상태·기록 인정이 통째로 무음이 된다. 반드시 표에서 파생한다(#1519 §4).
import { resolveHarness, allToolNames, mcpToolName, isForeignGrokInvocation, isForeignCursorInvocation, isShellEdit, isRecordForkTaskName, recordForkLaunch, subagentIdsOf, recordPendingFileName, sessionTokenFromFile } from "./harness-registry.mjs";
import { hostEffects } from "./host-effects-port.mjs";
import { inlineWriteNudge, resetInlineTurn, preCompactInstructions, compactResumeContext, recordModeHint, pendingRecordForkCount } from "./record-nudge.mjs";
import { openWork } from "./bg-jobs.mjs";
import { livelyDirOf, workspaceCreds, allowSessionBackfill, inScopeNow, revokeSessionBackfill, sessionModeNow } from "./record-scope.mjs";
import { nestedRun, unattendedRun, claudeContinuationOf } from "./nested-run.mjs";   // #6123 — 사람 세션 안에서 띄운 비대화 실행(`claude -p` · `codex exec`)은 박스의 본 AI 가 아니다 · #6254 백그라운드로 옮겨 이어 간 대화는 본 AI 다
import { isInjectedPrompt } from "./prompt-origin.mjs";
import { reportCodexUsage } from "./usage-report.mjs";   // #6302 — 코덱스 구독 사용량(5시간·7일)을 턴 끝에 Claude 상태줄과 같은 통로로

const fetch = (...args) => hostEffects.fetch(...args);

// #1750 — 세션 소속 신호: 게이트웨이가 x-lively-session(→ 세션 정본 gw_session_map)·x-lively-workspace 로
//  이 세션의 워크스페이스 컨텍스트를 되찾는다. 안 실으면 primary 로 간주되므로(폴백) secondary 세션의
//  훅 호출이 조용히 primary 데이터를 읽고 쓴다 — dev '다온' 실측이 정확히 그 사고다.
const SCOPE_HDRS = {
  ...(String(process.env.LIVELY_SESSION_ID || "").trim() ? { "x-lively-session": String(process.env.LIVELY_SESSION_ID).trim() } : {}),
  ...(String(process.env.LVLY_TENANT_SLUG || "").trim() ? { "x-lively-workspace": String(process.env.LVLY_TENANT_SLUG).trim() } : {}),
};


// grok compat 이중발화 가드(#1701) — grok 이 ~/.claude/settings.json 의 우리 훅을 그대로 실행한 사본이면
//  비켜선다(정본은 grok-adapter 경유 — 사본이 돌면 camelCase 페이로드 오파싱 + 이중 기록).
// #4927 — Cursor 도 같은 compat 로 이 훅을 돌린다(CLI 는 끌 수 없다). 정본은 cursor-adapter 가 LIVELY_HARNESS=cursor 로 띄우는 경로.
if (isForeignGrokInvocation() || isForeignCursorInvocation()) process.exit(0);

// 어드민 런타임 설정 — ~/.lively/hooks-config.json 의 hooks[name]===false 면 이 훅 비활성(fail-open: 못 읽으면 활성).
function hookDisabled(name) {
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), ".lively", "hooks-config.json"), "utf8"));
    return !!(cfg && cfg.hooks && cfg.hooks[name] === false);
  } catch { return false; }
}

const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/; // 경로조작 차단 화이트리스트
// memory_write 는 의도적 제외 — 현재 no-op 스텁(영속 0)이라 플래그하면 '기록 완료' 오판.
// 실구현되는 커밋에서 여기 + settings-hooks.json matcher 에 동시 추가할 것(런북 §1).
// v6 기록(writeback) 인정 툴 **기본값** — 이 중 하나라도 쓰면 '컨텍스트 스토어에 기록함' 신호(stop 너지 안 함).
//   matcher 는 settings 의 mcp__lively__.* 가 모두 잡으므로 여기 이름만 v6 와 일치시키면 된다.
//   오버라이드: hooks-config.json 의 write_tools(게이트웨이 runtime-config 발, session-preload 가 매 세션 materialize)
//   가 비어있지 않으면 그걸 쓴다 → 온톨로지 변경 시 재배포 없이 웹에서 갱신(writeback_notice 와 동형). effectiveWriteTools() 참고.
const WRITE_TOOLS_DEFAULT = [
  // 지식(맥락의 기록) 저작·갱신
  "knowledge_save", "knowledge_link_category", "knowledge_set_lifecycle", "knowledge_set_wiki",
  // 카테고리(제품=도메인 should/정의) + 도메인 의존(should) 엣지
  "category_create", "category_update", "category_edge_set",
  // 작업(activity) 기록 — 커밋/결정/리뷰 등
  "activity_log",
  // 프로젝트·태스크(맥락의 변화)
  "project_create_v6", "project_set_status_v6", "project_link_knowledge_v6",
  "project_link_category_v6", "project_set_members_v6", "task_create_v6", "task_set_status_v6",
  // 본문 보강·댓글(#4217) — 텍스트를 가장 많이 쓰는 쓰기 툴인데 빠져 있어서, 이것만 부르고 끝낸 세션이
  //  «기록 없음»으로 막혔다(#4201 실측). 호출 수로도 knowledge_save 다음이다(project_update 275·task_update 210·task_comment 88).
  "project_update_v6", "task_update_v6", "task_comment_v6",
  // 외부 원본 회수(#906) — ext MCP 등으로 끌어온 자료를 SoT 에 남긴 것도 '기록함'이다. 이게 없으면
  //  "노션 읽고 → source_save 로 남기고 종료"한 모범 세션이 기록 안 한 것으로 판정돼 너지를 맞는다.
  "source_save", "source_link_knowledge",
];
// 이 세션의 하네스 — MCP 툴 접두어 판정에 쓴다(설치기가 훅 command 에 박아 준다: env LIVELY_HARNESS / --harness).
const HARNESS = resolveHarness(process.argv, process.env);
// 하네스 무관 파일-편집 툴 집합 = **전 하네스 합집합**(표에서 파생).
//   Claude(Edit/Write/MultiEdit/NotebookEdit) + Codex(apply_patch) + OpenCode(edit/write).
//   합집합이 안전한 이유는 종전 주석 그대로다 — 이름 공간이 겹치지 않아 추가가 가산적·무해하다
//   (Claude 는 apply_patch 를 안 내고, Codex 는 Edit/Write 를 안 낸다).
//   ⚠ 손으로 적으면 하네스를 추가할 때 여기가 스테일해져 **그 하네스에서만** 작업 판정이 조용히 빠진다.
const EDIT_TOOLS = allToolNames("edit");
const FLAG_DIR = join(tmpdir(), "lively-hooks"); // 전 플랫폼 per-user tmp — 공유 /tmp 미사용

// 기록 인정 툴의 effective 목록 — hooks-config.json 의 write_tools 가 비어있지 않으면 그걸, 아니면 내장 기본(fail-open).
function effectiveWriteTools() {
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), ".lively", "hooks-config.json"), "utf8"));
    if (cfg && Array.isArray(cfg.write_tools) && cfg.write_tools.length) {
      const o = cfg.write_tools.filter((t) => typeof t === "string");
      if (o.length) return o;
    }
  } catch { /* 못 읽으면 기본 */ }
  return WRITE_TOOLS_DEFAULT;
}

// 외부 맥락을 '인입했다'로 볼 툴 이름 **prefix** 목록(#906) — hooks-config.json 의 pull_tools 가 유일한 출처.
//   write_tools 와 시맨틱이 반대다: **내장 기본값이 없고, 비면 기능 꺼짐**. DB 기본값('mcp__lively__ext__')이 곧 on 이라
//   어드민이 웹에서 비우면 그대로 꺼지고, 항목을 더하면 범위가 넓어진다 — 노브 하나로 on/off + 범위를 잡는다.
//   게이트웨이가 영영 불가해 설정이 없으면 넛지 안 함(fail-safe — 오넛지보다 미넛지가 안전).
//   prefix 매칭인 이유: 프록시 툴이 mcp__lively__ext__<server>__<tool> 라 앞부분만으로 갈린다. substring 이면
//   'context__' 같은 서버명이 오탐된다. 이 함수 자체는 서버 라벨 무관이라, session-preload 가 pull_tools 의 비-lively
//   prefix 로 별도 matcher 엔트리(work-flag.mjs --ext-pull)를 배선하면 자체설치 MCP 도 잡힌다(#959 — 그 경로 열림).
function effectivePullTools() {
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), ".lively", "hooks-config.json"), "utf8"));
    if (cfg && Array.isArray(cfg.pull_tools)) return cfg.pull_tools.filter((t) => typeof t === "string" && t);
  } catch { /* 못 읽으면 끔 */ }
  return [];
}

// ── 실행 단계 보고(#1221) — 이벤트 → busy·waiting·idle (상태와 무관한 이벤트는 null) ───────────────
//  왜 이 이벤트들인가(Claude Code 훅 계약):
//   · UserPromptSubmit = "사용자가 프롬프트를 넣었다, Claude 가 처리하기 직전" → **턴 시작**.
//   · PostToolUse      = 턴 진행 중(종전 활동 보고가 있던 자리 — 긴 턴의 신선도 유지도 겸한다).
//   · Stop             = "Claude 가 응답을 마쳤다" → **턴 종료**. (Stop 게이트가 block 해서 턴이 이어지면 잠깐
//     idle 로 어긋나지만, 게이트웨이 우선순위표가 스피너를 idle 보고 위에 둬서 곧바로 교정된다.)
//   · StopFailure      = API 오류(사용 한도·인증·없는 모델 …)로 턴이 끝났다 — Claude Code 는 이때 Stop 대신 이것만 띄운다(2.1.301 실측:
//     error=model_not_found). 이게 없으면 턴 시작의 busy 만 남아 «작업 중» 으로 10분 서 있다가 «모름» 이 되고, 사용 한도로 막힌 턴이
//     하네스 안에서 자동 이어감을 기다리는 동안 하네스 종료 규칙이 그 대기를 못 본다(#4821 ②). 오류 종류와 무관하게 **턴 종료** 다.
//   · Notification     = 승인 다이얼로그·MCP 입력요청·서브에이전트 입력대기 → **확인 필요**.
//  ⚠ notification_type 은 비교적 최근 Claude Code 만 준다 — 없으면 message 문구로 판별한다(구버전에서도 작동).
//   matcher 를 안 거는 이유도 같다: 타입 matcher 를 모르는 빌드에서 엔트리가 통째로 안 걸리면 조용히 죽는다.
//  ⚠ SessionStart 는 **의도적으로 제외** — 세션이 떴다는 건 작업이 아니다(활동 시각을 부풀리면 회수·'작업 완료'
//   판정이 함께 망가진다). SessionStart 에서 하는 일은 UUID 매핑뿐이다.
//  ⚠ PermissionRequest 는 **코덱스 패리티**용이다 — 코덱스엔 Notification 이 없고 PermissionRequest 가 그 자리다
//   (Claude 도 같은 이벤트를 갖지만 거기선 Notification 하나로 충분해 배선하지 않는다). 판정은 하네스 무관.
function reportedPhase(input, event) {
  if (event === "UserPromptSubmit" || event === "PostToolUse") return "busy";
  if (event === "Stop" || event === "StopFailure") return "idle";
  if (event === "PermissionRequest") return "waiting";
  if (event !== "Notification") return null;
  const type = String(input?.notification_type ?? "");
  if (type) {
    if (type === "permission_prompt" || type === "elicitation_dialog" || type === "agent_needs_input") return "waiting";
    if (type === "idle_prompt") return "idle";
    return null;   // auth_success·agent_completed 등 — 실행 단계와 무관
  }
  const msg = String(input?.message ?? "");
  if (/permission/i.test(msg)) return "waiting";              // "Claude needs your permission to use Bash"
  if (/waiting for your input/i.test(msg)) return "idle";      // "Claude is waiting for your input"
  return null;
}

// ── 코덱스의 승인 요청은 «사람에게 묻는다» 가 아닐 수 있다 (#6014) ─────────────────────────────
//  codex 는 PermissionRequest 훅을 **먼저** 부르고, 그 다음에 답할 쪽을 고른다(0.172.0 core/src/tools/approvals.rs). 자동 검토
//  (approvals_reviewer=auto_review)면 검토 에이전트가 답하고 사람 화면엔 아무것도 안 뜬다. 라이블리가 코덱스에 심는 기본이 그것이다(#5321).
//  실측 2026-12-14: 7분 턴 하나에서 승인 요청 22번, 끝난 검토 21번이 전부 allow(2~5초). 그때마다 «waiting» 을 보내
//  «확인을 기다려요» 알림이 일하는 중에 1분에 한 번꼴로 왔다.
//  판정 재료는 **이 턴의 설정** — 대화 기록의 마지막 turn_context. config.toml 은 세션마다 덮일 수 있어 안 본다.
//  못 읽으면 종전대로 «waiting»(알림이 한 번 더 가는 쪽이 진짜 물음을 놓치는 쪽보다 낫다).
//  ⚠ 자동 검토도 드물게 사람에게 넘긴다(검토 입력이 너무 큼 · 관리자 강제 확인). 그때는 busy 보고가 만료(10분)된 뒤 화면 판정이 잡는다.
const ROLLOUT_CHUNK = 256 * 1024;
const ROLLOUT_MAX = 64 * 1024 * 1024;   // 긴 턴은 turn_context 가 수 MB 뒤에 있다

/** 대화 기록을 끝에서부터 읽어 마지막 turn_context 의 payload(없거나 못 읽으면 null). */
function lastTurnContext(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    let end = fstatSync(fd).size;
    const floor = Math.max(0, end - ROLLOUT_MAX);
    let carry = Buffer.alloc(0);   // 뒤 조각의 첫 줄(앞이 잘린 것) — 앞 조각 뒤에 붙여 한 줄로 만든다
    while (end > floor) {
      const start = Math.max(floor, end - ROLLOUT_CHUNK);
      const buf = Buffer.alloc(end - start);
      readSync(fd, buf, 0, buf.length, start);
      const data = Buffer.concat([buf, carry]);
      end = start;
      const cut = start > 0 ? data.indexOf(10) + 1 : 0;
      if (start > 0 && cut === 0) { carry = data; continue; }   // 이 조각 전체가 한 줄의 가운데다
      carry = data.subarray(0, cut);
      const lines = data.subarray(cut).toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"turn_context"')) continue;
        try { const o = JSON.parse(lines[i]); if (o?.type === "turn_context") return o.payload ?? null; } catch { /* 쓰는 중인 반쪽 줄 */ }
      }
    }
  } catch { /* 못 읽음 — 모른다 */ } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* 무시 */ } }
  return null;
}

/** 코덱스 대화 기록의 마지막 턴이 닫혀 있나 — 끝에서부터 읽어 마지막 턴 표지(task_started · task_complete · turn_aborted)를 본다.
 *  닫힘(task_complete·turn_aborted)이면 true, 열림이면 false, 못 읽거나 표지가 없으면 null(모른다). #6302 의 SubagentStop 갈래가 쓴다. */
function codexTurnClosed(path) {
  if (typeof path !== "string" || !path) return null;
  let fd;
  try {
    fd = openSync(path, "r");
    let end = fstatSync(fd).size;
    const floor = Math.max(0, end - ROLLOUT_MAX);
    let carry = Buffer.alloc(0);
    while (end > floor) {
      const start = Math.max(floor, end - ROLLOUT_CHUNK);
      const buf = Buffer.alloc(end - start);
      readSync(fd, buf, 0, buf.length, start);
      const data = Buffer.concat([buf, carry]);
      end = start;
      const cut = start > 0 ? data.indexOf(10) + 1 : 0;
      if (start > 0 && cut === 0) { carry = data; continue; }
      carry = data.subarray(0, cut);
      const lines = data.subarray(cut).toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const m = /"type"\s*:\s*"(task_started|task_complete|turn_aborted)"/.exec(lines[i]);
        if (!m || !lines[i].includes('"event_msg"')) continue;
        return m[1] !== "task_started";
      }
    }
  } catch { /* 못 읽음 */ } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* 무시 */ } }
  return null;
}

/** 이 턴의 승인 요청이 사람이 아니라 코덱스 검토 에이전트에게 가나 — codex 의 라우팅 조건 그대로(on-request·granular + auto_review). */
function codexAutoReviews(transcriptPath) {
  const c = typeof transcriptPath === "string" && transcriptPath ? lastTurnContext(transcriptPath) : null;
  if (!c) return false;
  const { approvals_reviewer: reviewer, approval_policy: policy } = c;
  return (reviewer === "auto_review" || reviewer === "guardian_subagent")   // 뒤는 옛 이름(codex 의 serde alias)
    && (policy === "on-request" || !!policy?.granular);
}

// ── 사람이 자기 컴퓨터에서 직접 연 대화(#6933) ── 라이블리가 띄우지 않아 세션 번호가 없으므로 하네스의 대화 번호로 부른다.
//  run-custom 의 executionSessionId 와 같은 이름이어야 안내와 이력이 한 대화로 이어진다. 스크립트나 다른 AI 가 띄운 실행은 알리지 않는다.
const readHead = (p) => { const fd = openSync(p, "r"); try { const b = Buffer.alloc(4096); return b.toString("utf8", 0, readSync(fd, b, 0, 4096, 0)); } finally { closeSync(fd); } };
function localIdOf(input) {
  const sid = String(input?.session_id ?? "");
  if (process.env.LIVELY_SESSION_ID || process.env.LIVELY_SESSION_KIND || !["claude", "codex", "cursor"].includes(HARNESS) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,55}$/.test(sid)) return "";
  try { return unattendedRun({ harnessId: HARNESS, payload: input, env: process.env, readHead }) ? "" : `${HARNESS}-${sid}`; } catch { return ""; }
}
/** 마지막으로 알린 단계에 끝나지 않은 일이 있었나. */
const leftWorking = (id) => { try { return /^\S+ (?:busy|waiting)\b| bg=[1-9]/.test(readFileSync(join(FLAG_DIR, `${id}.state`), "utf8")); } catch { return false; } };
const forgetState = (id) => { try { unlinkSync(join(FLAG_DIR, `${id}.state`)); } catch { /* 없음 */ } };
/** 사람이 답변을 멈춘 뒤로 아무 말도 없었나. 클로드는 멈춘 것을 훅으로 알리지 않고 대화 기록의 끝에만 적는다. 읽지 못하면 멈춘 것으로 보지 않는다. */
function stoppedAt(path) {
  if (HARNESS !== "claude" || typeof path !== "string") return false;
  let fd;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size, buf = Buffer.alloc(Math.min(size, ROLLOUT_CHUNK));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    for (const line of buf.toString("utf8").split("\n").reverse()) {
      let row; try { row = JSON.parse(line); } catch { continue; }
      if ((row?.type !== "user" && row?.type !== "assistant") || row.isSidechain || row.isMeta) continue;
      const said = row.message?.content, text = String((typeof said === "string" ? said : said?.find?.((x) => x?.type === "text")?.text) ?? "");
      const halted = row.type === "user" && /^\[Request interrupted by user/.test(text);
      if (!halted && row.type === "user" && isInjectedPrompt(text)) continue;   // 멈춘 뒤에 쓴 /model 같은 명령
      return halted;
    }
  } catch { /* 기록이 아직 없다 */ } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* 무시 */ } }
  return false;
}

function readStdin(ms = 2000) {
  return new Promise((resolve) => {
    let buf = "";
    const t = setTimeout(() => resolve(buf), ms);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { buf += c; });
    process.stdin.on("end", () => { clearTimeout(t); resolve(buf); });
    process.stdin.on("error", () => { clearTimeout(t); resolve(buf); });
  });
}

try {
  const off = process.env.LIVELY_OFF === "1" || process.env.LIVELY_HOOKS_OFF === "1";
  const disabled = hookDisabled("work_flag");
  if ((off || disabled) && HARNESS !== "codex") process.exit(0);
  const raw = await readStdin();
  let input;
  try { input = JSON.parse(raw); } catch { process.exit(0); }
  const sid = String(input?.session_id ?? "");
  const event = String(input?.hook_event_name ?? "");
  const lively = livelyDirOf();
  const route = inScopeNow({ env: process.env, input, cwd: process.cwd(), harness: HARNESS, lively });
  const { inScope } = route;
  const creds = route.link ? workspaceCreds(route, "hook") : null;
  if (HARNESS === "codex" && event === "SessionStart" && !input.agent_id) {
    // 단발성 shell env는 나중에 백필할 때 사라진다. 비공개 모드로 이어 연 세션도 역사적 전송 허용을 회수한다.
    if (off || disabled || !inScope || sessionModeNow({ input, lively }).mode !== "normal") revokeSessionBackfill(sid, lively);
    else if (input.source === "startup") allowSessionBackfill(sid, lively);
  }
  // 기록 범위(#5016) — 작업 폴더 밖이면 인코그니토와 같다(기록 표식·넛지·세션 보고 전부 없음). 판정은 record-scope.mjs 하나.
  if (off || disabled || !inScope) process.exit(0);

  // #1059 — SessionEnd(정상 종료) → 이 box 세션을 '사용자 종료'로 게이트웨이에 표시(복원목록 '종료됨' 구분). reason 이
  //  사용자 종료(prompt_input_exit=/exit·Ctrl-D, logout)일 때만 — clear·compact·resume 등은 세션이 이어지므로 제외.
  //  재부팅·강제kill·reaper 회수는 이 훅이 못 떠서(프로세스 사망) 미보고 → '복원 가능(중단됨)'으로 남는다(의도).
  //  ⚠ 토큰은 env/파일에서만(argv·로그 금지). fail-open·1.2s 타임박스(종료 경로 스톨 방지). flag/UUID 로직과 무관 → 여기서 종료.
  //  ⚠ SID_RE 게이트 **앞**에서 처리한다 — 이 분기는 sid 를 쓰지 않는다(경로=boxId, 인증=토큰, 본문=reason). claude 가
  //   비정형 session_id 를 SessionEnd 에 실어 보내도 정상종료 보고가 막히지 않게(sid 검증은 아래 flag/UUID 경로에만 필요).
  if (event === "SessionEnd") {
    try {
      const reason = String(input?.reason ?? "");
      const local = localIdOf(input);
      const boxId = (process.env.LIVELY_SESSION_ID || "").trim() || local;
      //  직접 연 대화는 하던 요청이 남아 있을 때만 알린다. 대화 번호로 부르므로 /clear 로 새 대화를 열어도 이 대화는 끝난 것이다.
      if (local ? leftWorking(local) && sessionModeNow({ input, lively }).mode === "normal" : (reason === "prompt_input_exit" || reason === "logout") && boxId && /^box-/.test(boxId)) {
        const readCfg = (rel) => { try { return readFileSync(join(livelyDirOf(), rel), "utf8").trim(); } catch { return ""; } };
        // 자격·주소는 **env 가 이긴다** — 이 분기는 라이블리가 띄운 box pane(LIVELY_SESSION_ID=box-*)에서만 돈다. 거기 env 는
        //  띄운 쪽이 그 세션 주인 몫으로 실은 훅 토큰이고, 공유 홈의 파일은 키트를 깐 사람 것이다(#1719 · #959 리뷰).
        //  근거 전문은 hooks/session-preload.mjs 의 «훅의 자격·주소 우선순위» 주석.
        //  #4135 — 세션 토큰 파일이 있으면 그것이 먼저다(게이트웨이가 이 세션 앞으로 나중에 실어 준 정본 — harness-registry sessionTokenFile 머리말).
        const token = creds ? creds.token : local ? readCfg("token") || (process.env.LIVELY_TOKEN || "").trim()
          : sessionTokenFromFile("hook", homedir(), (p) => readFileSync(p, "utf8")) || (process.env.LIVELY_TOKEN || "").trim() || readCfg("token");
        const gw = creds ? creds.gw : ((local ? readCfg("gateway-url") : "") || (process.env.LIVELY_GATEWAY_URL || "").trim() || readCfg("gateway-url") || "http://localhost:8080").replace(/\/$/, "");
        if (token) {
          const ctl = new AbortController();
          const to = setTimeout(() => ctl.abort(), 1200);
          try {
            await fetch(`${gw}/api/ui/terminal/sessions/${encodeURIComponent(boxId)}/exited`, {
              method: "POST", signal: ctl.signal,
              headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...SCOPE_HDRS, ...(local ? { "x-lively-session": local } : {}),
                ...(process.env.LIVELY_SESSION_REPORT_ID ? { "x-lively-session-report": process.env.LIVELY_SESSION_REPORT_ID } : {}) },
              body: JSON.stringify({ reason }),
            });
            if (local) forgetState(local);
          } catch { /* fail-open — 미보고 시 복원목록에 '복원 가능(중단됨)'으로 남을 뿐(무해) */ }
          finally { clearTimeout(to); }
        }
      }
    } catch { /* fail-open */ }
    process.exit(0);
  }

  // 이하 flag 기록 + claude UUID 매핑(SessionStart·PostToolUse) — 여기서부터는 sid 를 쓰므로 형식 검증 후 진행.
  if (!SID_RE.test(sid)) process.exit(0);
  const parentTurnFile = join(FLAG_DIR, `${sid}.codex-parent-turn`);
  const parentTurn = () => { try { return readFileSync(parentTurnFile, "utf8"); } catch { return ""; } };
  if (HARNESS === "codex" && !input.agent_id && ["UserPromptSubmit", "Stop", "StopFailure"].includes(event)) {
    try {
      mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 });
      // Stop runs before task_complete is appended. The child can finish during that interval.
      const id = encodeURIComponent(String(input.turn_id ?? input.turnId ?? ""));
      writeFileSync(parentTurnFile, `${event === "UserPromptSubmit" ? "open" : `idle:${process.pid}:${Date.now()}`}:${id}`);
    } catch { /* The transcript remains available as a fallback. */ }
  }
  const tool = String(input?.tool_name ?? "");
  // #6302 — codex 의 자체설치 MCP 인입 엔트리(`--ext-pull`)는 matcher 가 «라이블리 것 아닌 MCP 전부»로 고정이다(codex 는 훅 신뢰가
  //  matcher 해시라 claude 처럼 pull_tools 따라 matcher 를 매 세션 바꿀 수 없다 — user-install codexManagedBlock 끝). 그래서 이 갈래는
  //  **인입 도구가 아니면 아무것도 하지 않고 곧바로 나간다**(플래그·단계 보고·넛지 전부 없음). claude 의 같은 엔트리는 matcher 가 이미
  //  pull_tools 라 이 줄에 걸리지 않는다(종전 동작 그대로).
  if (process.argv.includes("--ext-pull") && !effectivePullTools().some((p) => tool.startsWith(p))) process.exit(0);

  // 한 PostToolUse 가 여러 플래그를 만들 수 있다(예: lively 쓰기 툴 → .lively + .writeback).
  const flags = new Set();
  // 우리 MCP 서버 툴인가 — 접두어 형태가 하네스마다 다르므로(`mcp__lively__whoami` vs `lively_whoami`)
  //  표에서 파생해 벗긴다. bare = 서버 접두어를 뗀 이름(둘 다 `knowledge_save`·`ext__slack__…` 형태로 수렴).
  const bare = mcpToolName(HARNESS, "lively", tool);
  if (bare !== null) {
    flags.add("lively"); // 자가 게이팅 신호 — 읽기/쓰기 무관, 이 세션은 lively work.
    // writeback = **우리 스토어에 썼다** → 그래서 lively 서버로 스코프한다(.lively 와 같은 기준). suffix 만 보면
    //  남의 MCP 의 `...__knowledge_save` 같은 동명 툴이 우리 스토어엔 아무것도 안 쓰고 게이트를 조용히 끈다 —
    //  실패가 '유실' 방향이라 치명적이다. 구 matcher(mcp__lively__.*)일 땐 tool 이 항상 우리 것이라 안 드러나던
    //  잠재 버그였고, #906 이 matcher 를 mcp__.* 로 넓히며 실재화됐다.
    //  정확일치 + `__` 경계 suffix 둘 다 본다: 전자는 우리 v6 툴(knowledge_save), 후자는 ext 프록시
    //  (ext__slack__send_message)를 덮는다 — 종전 `tool.endsWith("__"+w)` 와 같은 결과다.
    // 코덱스 PostToolUse는 MCP 오류도 CallToolResult.isError와 함께 전달한다. 실패한 저장은 기록으로 세지 않는다.
    if (input?.tool_response?.isError !== true
        && effectiveWriteTools().some((w) => bare === w || bare.endsWith(`__${w}`))) flags.add("writeback");
  } else if (EDIT_TOOLS.has(tool) || isShellEdit(HARNESS, tool, input?.tool_input)) {
    // 두 번째 갈래(#1884): codex 0.149.1+gpt-5.6 은 편집을 `apply_patch` **툴이 아니라 셸 명령**으로 낸다(tool_name=Bash).
    //  툴명만 보면 그 세션의 편집이 전부 셸로 분류돼 .worked 가 안 서고 종료 게이트를 조용히 통과한다. 표의 editShellRe 가 판정.
    flags.add("worked");
  }
  // 외부 맥락 인입(#906) — 파일 편집과 동급의 '의미있는 작업'으로 본다.
  //   .worked 를 쓰는 이유: 종료 게이트 결정표(worked && !writeback)를 그대로 재사용 → 게이트 코드 변경 0.
  //   이 줄이 없으면 "노션만 읽고 논의하고 종료"한 세션은 .worked 가 안 서서 게이트를 조용히 통과한다 —
  //   정작 그 세션이 끌어온 외부 맥락은 프록시가 아무것도 안 남기므로(순수 passthrough) 그대로 증발한다.
  if (effectivePullTools().some((p) => tool.startsWith(p))) flags.add("worked");
  if (flags.size) {
    mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 });
    for (const flag of flags) writeFileSync(join(FLAG_DIR, `${sid}.${flag}`), "");
  }

  // #4217 — 기록 fork 진행 중 표시(<sid>.writeback-pending.<자식 id>, 자식마다 파일 하나). 종료 게이트는 이게 있으면 막지 않는다.
  //  왜: 기록을 fork 에 백그라운드로 맡기면 fork 가 쓰는 중에 메인이 턴을 끝내고, 게이트가 «기록 없음»으로 막아 메인이
  //   같은 내용을 중복 기록했다(#4201 실측). fork 의 쓰기는 부모 세션 id 로 오니 .writeback 은 결국 서지만 **늦게** 선다.
  //  세우기 = 기록 fork 를 백그라운드로 띄운 PostToolUse(이름 머리 `기록:` — harness-registry.recordForkLaunch).
  //  걷기   = 그 자식의 SubagentStop. 기록 없이 끝났으면 다음 Stop 에서 게이트가 평소처럼 1회 넛지한다.
  //  SubagentStop 이 영영 안 오는 경우(자식 중단 — codex 는 abort 에 SubagentStop 을 안 낸다)는 게이트가 mtime TTL 로 무시한다.
  //  자식마다 파일인 이유는 recordPendingFileName 주석(병렬로 띄운 두 fork 의 등록이 서로를 덮지 않게).
  try {
    const fork = recordForkLaunch(HARNESS, tool, input?.tool_input, input?.tool_response);
    const codexRecordPath = (id) => HARNESS === "codex" && id.startsWith("/") && isRecordForkTaskName(id.split("/").at(-1));
    // 진행 중 파일과 다른 접두를 써 Stop의 진행 중 개수에 들어가지 않게 한다.
    const finishedFile = (id) => join(FLAG_DIR, ".finished-" + recordPendingFileName(sid, id));
    if (fork) {
      mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 });
      const id = fork.agentId || String(input?.tool_use_id ?? "");
      const pending = join(FLAG_DIR, recordPendingFileName(sid, id));
      writeFileSync(pending, "");
      // 코덱스 자식이 PostToolUse 보다 먼저 종료될 수 있다. 그 완료 표시를 소비해 이미 끝난 일의 표식을 다시 세우지 않는다.
      if (codexRecordPath(id)) {
        const done = finishedFile(id);
        try {
          const age = Date.now() - statSync(done).mtimeMs;
          unlinkSync(done);
          if (age < 60_000) unlinkSync(pending);
        } catch { /* 아직 끝나지 않았거나 종료 훅이 이미 걷었다 */ }
      }
    } else if (event === "SubagentStop") {
      // 자식 id 가 여럿일 수 있다(codex v2 = 스레드 id + agent_path — 띄울 때 표시에 쓴 건 경로다, #6302). 어느 이름이든 지운다.
      const readHead = (p) => { const fd = openSync(p, "r"); try { const b = Buffer.alloc(4096); return b.toString("utf8", 0, readSync(fd, b, 0, 4096, 0)); } finally { closeSync(fd); } };
      for (const id of subagentIdsOf(HARNESS, input, readHead)) {
        const pending = join(FLAG_DIR, recordPendingFileName(sid, id));
        if (codexRecordPath(id)) {
          mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 });
          const done = finishedFile(id);
          writeFileSync(done, "");
          try { unlinkSync(pending); unlinkSync(done); } catch { /* 부모의 PostToolUse를 기다린다. */ }
        } else {
          try { unlinkSync(pending); } catch { /* 기록 fork 가 아니었다 */ }
        }
      }
    }
  } catch { /* fail-open — 표시를 못 남기면 게이트가 종전대로 동작할 뿐 */ }

  // #4219 기록 넛지(record-nudge.mjs 머리말) — 이 훅이 **말을 하는** 유일한 자리다(나머지는 플래그·보고뿐). 출력은 이벤트별 봉투:
  //  PostToolUse·SessionStart = hookSpecificOutput.additionalContext(claude·codex 공통 JSON), claude PreCompact = 평문(압축 요약 지시문에 붙는다).
  //  교정 넛지가 기존 `mcp__lively__.*` 엔트리에 얹힌 이유: codex 는 훅 신뢰가 (이벤트·matcher·명령) 해시라 스크립트 내용만 바뀌면
  //  멤버가 이미 신뢰한 훅이 그대로 돈다 — 새 엔트리였다면 멤버마다 다시 신뢰해야 켜진다.
  try {
    const ctx = { flagDir: FLAG_DIR, sid, harnessId: HARNESS, payload: input, env: process.env };
    const say = (hookEventName, additionalContext) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } }) + "\n");
    if (event === "UserPromptSubmit") resetInlineTurn(FLAG_DIR, sid, input);
    else if (event === "PostToolUse" && bare !== null) {
      const text = inlineWriteNudge({ ...ctx, bare });
      if (text) say("PostToolUse", text);
    } else if (event === "PreCompact" && HARNESS === "claude") {
      const text = preCompactInstructions(ctx);
      if (text) process.stdout.write(text + "\n");
    } else if (event === "SessionStart") {
      const text = compactResumeContext(ctx) || recordModeHint(ctx);   // 압축 직후 알림 · codex 기록 방식 알림(#6302 — 시작·재개·clear)
      if (text) say("SessionStart", text);
    }
  } catch { /* fail-open — 넛지를 못 내도 툴 흐름·플래그는 그대로 */ }

  // #1059 정밀 복원 — 실행 세션이 돌리는 대화 ID를 게이트웨이에 알려 사이드바와 복원이 같은 대화를 찾게 한다.
  //  (박스, 대화 ID, 하네스)마다 저장 확인 1회. 다른 박스에서 대화를 복원하거나 다른 대화로 옮기면 다시 보고한다.
  //  #6349 — 코덱스 이벤트에 복사된 클로드 훅이 먼저 돌면 같은 대화 ID를 보고한다. 시도와 완료 표식을 하네스별로 둬야
  //  코덱스 훅이 바로 보고할 수 있다. 이전 공용 표식은 미적용 응답에도 기록됐으므로 새 훅은 그 표식을 읽지 않는다.
  //  #6123 — 사람 세션 안에서 띄운 **안쪽 실행**(AI 가 셸로 돌린 `claude -p` · `codex exec`)은 박스의 env 를 물려받았을 뿐 박스의 본 AI 가 아니다.
  //   그 실행이 아래 세 보고(대화 id · 단계 · 마지막 말)를 박스 이름으로 보내면 박스의 정본을 덮는다(실측 2026-12-12: Codex 의 대화 id 가
  //   박스 매핑을 덮어 사이드바에 같은 세션이 두 줄). 게이트웨이도 «박스 하네스와 다른 하네스» 를 거르지만, 같은 하네스의 중첩은 여기서만 가려진다.
  //   판정은 kit/hooks/nested-run.mjs 한 자리 — 긍정 신호(비대화 진입점 · exec 대화 파일)가 없으면 종전대로 보낸다.
  let nested = false;
  try {
    nested = nestedRun({ harnessId: HARNESS, payload: input, env: process.env, readHead });
  } catch { nested = false; }
  const local = localIdOf(input);
  if (!nested) try {
    const boxId = (process.env.LIVELY_SESSION_ID || "").trim() || local;
    const mappedFlag = join(FLAG_DIR, `${boxId}.${sid}.${encodeURIComponent(HARNESS)}.mapped`);
    const isBox = boxId && /^box-/.test(boxId);
    const readCfg = (rel) => { try { return readFileSync(join(livelyDirOf(), rel), "utf8").trim(); } catch { return ""; } };
    // 자격·주소는 **env 가 이긴다** — 보고는 box pane(라이블리가 띄운 세션)에서만 나가고, 거기 env 는 그 세션 주인 몫이다
    //  (#1719 · #959 리뷰 — 위 SessionEnd 분기와 같은 이유).
    //   사람이 연 셸은 반대로 파일이 이긴다(run-custom 의 pickCred 와 같다).
    const token = creds ? (isBox || local ? creds.token : "") : local ? readCfg("token") || (process.env.LIVELY_TOKEN || "").trim() : isBox ? (sessionTokenFromFile("hook", homedir(), (p) => readFileSync(p, "utf8")) || (process.env.LIVELY_TOKEN || "").trim() || readCfg("token")) : "";   // #4135 — 파일이 먼저(위 SessionEnd 분기와 같다)
    const gw = creds ? creds.gw : ((local ? readCfg("gateway-url") : "") || (process.env.LIVELY_GATEWAY_URL || "").trim() || readCfg("gateway-url") || "http://localhost:8080").replace(/\/$/, "");
    // 최근 N ms 안에 시도했나 — 실패를 영구화하지 않으면서 핫패스 스톨도 막는 쿨다운(플래그 mtime).
    const cooling = (flagPath, ms) => { try { return Date.now() - statSync(flagPath).mtimeMs < ms; } catch { return false; } };
    const post = async (path, body, ms = 1200) => {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), ms);
      try {
        const r = await fetch(`${gw}/api/ui/terminal/sessions/${encodeURIComponent(boxId)}${path}`, {
          method: "POST", signal: ctl.signal,
          headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...SCOPE_HDRS, ...(local ? { "x-lively-session": local } : {}) },
          body: JSON.stringify(body),
        });
        // 대화 연결은 서버가 저장을 확인할 때만 완료된다. 다른 하네스의 보고는 HTTP 200으로 미적용을 알린다.
        return !!r?.ok && (path !== "/claude-uuid" || (await r.json())?.ok === true);
      } catch { return false; }          // fail-open — 게이트웨이 다운이 툴 사용을 막지 않는다
      finally { clearTimeout(to); }
    };
    const jobs = [];
    if (token && !local && !existsSync(mappedFlag)) {
      // ⚠ 완료 플래그는 **성공했을 때만** 쓴다. 종전엔 성공·실패 무관하게 먼저 써서, 세션 시작 순간 게이트웨이가
      //  잠깐 다운이면 **그 세션이 영구 무매핑**이 됐다(복원이 늘 후보 picker 로 떨어진다). 실패는 60초 쿨다운
      //  플래그로만 남겨 다음 툴 사용에 다시 시도한다 — 스톨 방지와 재시도를 둘 다 만족한다.
      //  #6827 — 사람이 말을 보낼 때는 그 1분을 기다리지 않는다. 다른 컴퓨터의 세션은 서버가 행을 적기 전에 떠서 첫 보고가 404 를 받는데, 첫 턴에 꺼지면
      //   서버는 어느 대화였는지 몰라 다시 열지 못했다. 사람이 기다리는 길이라 아래 보고들과 나란히 보내고, 도구 뒤의 재시도를 미루지 않게 표식은 두고 간다.
      const tryFlag = `${mappedFlag}.try`, asked = event === "UserPromptSubmit", due = !cooling(tryFlag, 60_000);
      if (due || asked) {
        //  먼 서버는 1.2초 안에 연결하지 못한다(아래 턴 끝 보고와 같다). 한 번 놓친 뒤에는 더 기다려 전한다 — 짧게 끊으면 그만큼 버리기만 하고 끝내 전하지 못한다.
        //   말을 보낼 때도 같다. 그때 나란히 도는 run-custom 도 대개 서버를 이만큼 기다린다(FETCH_MS).
        const ms = existsSync(tryFlag) ? 3000 : undefined;
        if (due) {
          mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 });
          writeFileSync(tryFlag, "");
        }
        // #1746 — 대화 파일 경로도 함께 보고한다(payload 의 transcript_path: claude 원조 · grok/antigravity 어댑터가 transcriptPath 를
        //  이 이름으로 번역). 세션 안에서 보고하므로 어느 홈(공유·프로필·격리)에 있는지 서버가 짐작하지 않아도 된다 — 대화창이 하네스
        //  무관하게 그 파일을 읽는 근거(harness-io/locate.ts). 없으면 안 싣는다(서버가 규약으로 폴백).
        const tpath = typeof input?.transcript_path === "string" && input.transcript_path.trim() ? input.transcript_path.trim() : "";
        //  #6123 — 자기 하네스를 밝힌다. 박스 안에서 띄운 **다른 하네스**(Claude 박스 안의 `codex exec`)도 박스의 env 를 물려받아
        //   이 보고를 보내는데, 게이트웨이는 박스 하네스와 다르면 박스의 대화로 받지 않는다(src/sessions/nested-harness.ts).
        //  #6254 — 이 대화가 박스의 옛 대화를 백그라운드로 옮겨 이어 간 것이면 그 옛 대화 id 를 함께 싣는다(nested-run.mjs 머리말 «예외»).
        //   게이트웨이가 «같은 대화가 새 id 로 이어졌다» 를 적어 두고, 사이드바가 두 기록을 한 줄로 접는다(옛 기록 줄이 따로 서지 않게).
        let continues = null;
        if (HARNESS === "claude") { try { continues = claudeContinuationOf(input); } catch { continues = null; } }
        const body = { uuid: sid, ...(tpath ? { transcript_path: tpath } : {}), harness: HARNESS, ...(continues ? { continues } : {}) };
        const map = async () => { if (await post("/claude-uuid", body, ms)) writeFileSync(mappedFlag, ""); };
        if (asked) jobs.push(map()); else await map();   // 턴 끝 보고는 대화 번호가 적힌 다음이라야 서버가 그 턴을 확정한다
      }
    }
    // #1059/#1221 — **상태 보고**: 이 세션이 지금 어느 단계인지(busy·waiting·idle)와 활동 시각을 알린다.
    //  회수(F)가 이 시각을 보고, 세션 목록이 이 단계를 그대로 쓴다 — 게이트웨이가 tmux 화면을 훔쳐보던 휴리스틱
    //  (pane 제목 스피너 · capture-pane 승인 패턴)을 대체한다. 훅은 추측이 아니라 실제로 그 순간에 실행된다.
    //  전이(busy→idle 등)는 **항상** 보낸다 — 그게 정보의 전부다. 같은 상태의 반복은 60초 스로틀(신선도만 유지하면
    //  되고, 툴마다 실행되는 핫패스에 왕복을 얹지 않는다). 종전 `.active` 플래그를 `.state`(내용=마지막 보고 상태)로
    //  대체 — 전이 판정에 '지난번에 뭐라고 했나'가 필요하기 때문.
    let phase = reportedPhase(input, event);
    //  #6014 — 코덱스 자동 검토 턴의 승인 요청은 일하는 중이다(위 머리말). 다른 하네스의 PermissionRequest(opencode)는 진짜 물음이다.
    if (phase === "waiting" && event === "PermissionRequest" && HARNESS === "codex" && codexAutoReviews(input?.transcript_path)) phase = "busy";
    //  #6302 — codex 기록 fork: 자식이 끝나도 쉬고 있는 부모는 깨어나지 않는다(0.172.0 core/src/agent/control/completion.rs — 자식 결과를
    //   trigger_turn:false 로 부모 큐에만 넣는다). 그 사이 자식의 툴콜(PostToolUse — 부모 session_id 로 온다)이 박스를 «작업 중»으로 올려 둬,
    //   부모의 다음 턴이나 busy 만료(10분)까지 화면이 «작업 중»에 남았다. 자식이 끝났고(SubagentStop — transcript_path 는 부모 대화다)
    //   부모의 마지막 턴이 닫혀 있으면 «쉬는 중»으로 되돌린다. 열려 있거나 모르면 아무것도 안 보낸다(부모의 Stop 이 낸다).
    //   claude 는 fork 가 끝나면 메인이 알림으로 깨어나 턴 끝(Stop)을 스스로 낸다 — 이 갈래가 필요 없다.
    const observedTurn = HARNESS === "codex" ? parentTurn() : "";
    if (!phase && event === "SubagentStop" && HARNESS === "codex"
        && (observedTurn.startsWith("idle:") || (!observedTurn && codexTurnClosed(input?.transcript_path) === true))) phase = "idle";
    //  읽기전용 · 인코그니토인가(env 와 세션 안에서 바꾼 표식). 아래의 단계 보고와 친 말 보고가 함께 본다.
    const quiet = sessionModeNow({ env: process.env, input, lively: livelyDirOf() }).mode !== "normal";
    // 입력과 완료 보고를 잇는 번호. 하네스의 대화·턴 식별자와 프롬프트 원문은 보내지 않는다.
    //  코덱스는 하위 에이전트에도 따로 턴 번호를 붙인다. 부모가 답하는 동안의 단계와, 부모가 끝난 뒤 마지막 하위 에이전트가 끝났다는 보고는 부모 턴의 일이다.
    const child = !!(input?.agent_id ?? input?.agentId);
    const parentId = child && (phase === "idle" || observedTurn.startsWith("open:")) ? /^(?:open|idle:\d+:\d+):(.+)$/.exec(observedTurn)?.[1] : undefined;
    const turn = parentId ? decodeURIComponent(parentId) : input?.turn_id ?? input?.turnId;
    let turnRef = !quiet && typeof turn === "string" && turn
      ? createHash("sha256").update(JSON.stringify([HARNESS, sid, turn])).digest("hex") : undefined;
    const ownTurn = turnRef;
    // 지시를 전한 것과 하네스가 받아 처리한 것을 구별한다. 예약기가 붙인 공개 번호는
    // 실행 중인 시도에만 연결한다. 누구의 어느 실행인지 게이트웨이가 다시 확인한다.
    let scheduled;
    let releaseSchedule=()=>{};
    if (token && !quiet) {
      const name=createHash("sha256").update(JSON.stringify([HARNESS,boxId,sid,turnRef])).digest("hex");
      const tracked=join(FLAG_DIR,name+".schedule");
      if(event==="UserPromptSubmit" && !child) {
        const prompt=String(input?.prompt ?? input?.prompt_text ?? "");
        scheduled=/^\s*\[예약 요청 (schedule\.[a-f0-9-]{36})\](?:\s|$)/.exec(prompt)?.[1];
        try { if(existsSync(tracked)) unlinkSync(tracked); } catch { /* 다른 요청의 결과로 쓰지 않는다. */ }
        if(scheduled) try {writeFileSync(tracked,scheduled,{flag:"wx",mode:0o600});} catch { /* 수신 직후까지만 확인할 수 있다. */ }
      } else if(existsSync(tracked)) {
        try {
          const id=statSync(tracked).size===45 ? readFileSync(tracked,"utf8") : "";
          if(/^schedule\.[a-f0-9-]{36}$/.test(id)) scheduled=id;
        } catch { /* 이미 끝난 실행 */ }
      }
      if(scheduled) {
        turnRef=scheduled;
        releaseSchedule=()=>{
          // 같은 하네스가 그 사이 다음 요청을 받았으면 새 예약을 지우지 않는다.
          try { if(readFileSync(tracked,"utf8")===scheduled) unlinkSync(tracked); } catch { /* 이미 닫혔다. */ }
        };
      }
    }
    // 옮기기 전 기기에서도 같은 입력 번호로 보고할 수 있다. 자리 예약은 전달하지 않는다.
    const attempt = process.env.LIVELY_SESSION_ATTEMPT ?? "";
    const seatRef = /^[A-Za-z0-9_.:-]{1,128}$/.test(attempt) ? { attempt_ref: attempt } : {};
    // 같은 대화에 여러 턴이 열려 있어도 시작·승인·완료가 원래 요청을 가리킨다.
    // 입력 식별자가 따로 있으면 같은 턴의 추가 입력만 구별한다. 본문으로 추측하지 않는다.
    const requestRef = turnRef ? { request_ref: turnRef } : {};
    // 하던 턴에 예약문이 끼어들었으면 그 턴의 번호도 함께 알린다. 예약 번호만 보내면 먼저 받은 요청이 끝난 것을 서버가 모른다.
    const ref = turnRef ? { ...seatRef, ...requestRef, ...(scheduled && ownTurn ? { turn_ref: ownTurn } : {}), input_ref: turnRef } : seatRef;
    //  하네스가 새로 떴다. 하던 요청은 이어지지 않는데 끝났다는 보고를 하지 못했다(창을 닫았거나 컴퓨터가 꺼졌다).
    if (token && local && !quiet && event === "SessionStart" && (input.source === "startup" || input.source === "resume") && leftWorking(local)) {
      jobs.push(post("/exited", { reason: input.source }).then((done) => { if (done) forgetState(local); }));
    }
    if (token && phase && !(local && quiet)) {
      //  #4588 — idle 보고(턴 끝 Stop · 입력창이 오래 논다는 Notification idle_prompt)엔 **이 대화가 띄우고 아직 안 끝난
      //   백그라운드 작업 수**를 함께 싣는다(bg-jobs.mjs 머리말). 화면의 «… · 1 shell still running» 은 AI 가 기다리는 작업과
      //   어긋날 수 있다 — 서버는 이 수가 0 이면 그 화면으로 파란 점을 켜지 않는다. ⚠ Stop 에서만 세면 idle_prompt 의 bg 없는 idle 이
      //   서버의 bg=0 을 덮어 점이 되살아난다(격리 리뷰 지적 — 몇 시간 노는 세션은 반드시 이 알림을 거친다).
      //   대화 기록 문구가 Claude Code 의 것이라 claude 만 센다. 못 세면(null) 안 싣는다(=종전대로 화면을 믿는다).
      //  #4695 T5 — 같은 셈에서 **예약 깨움·반복 예약**도 함께 싣는다(bg-jobs.mjs «예약 깨움» 머리말). 하네스 종료 규칙은 이 둘이 있으면
      //   «완료» 로 보지 않는다(끄면 깨움이 영영 안 온다). wake = 다음 깨움 시각(초, 0 = 없음) — 셈을 믿을 수 있을 때만(sched) 싣는다.
      //   싣지 않은 보고는 서버가 «예약 모름» 으로 읽어 그 세션을 끄지 않는다(옛 훅·못 셈 — 안전한 쪽).
      const work = phase === "idle" && HARNESS === "claude" && typeof input?.transcript_path === "string"
        ? openWork(input.transcript_path, join(FLAG_DIR, `${sid}.bg-jobs.json`)) : null;
      let bg = work ? work.bg : null;
      //  #6302 — codex 는 대화 기록으로 백그라운드 작업을 셀 수 없다(위 — claude 문구 전용). 다만 이 훅이 직접 세운 «기록 fork 진행 중»
      //   표시(TTL 안)는 확실히 «아직 안 끝난 백그라운드 작업»이다 — 메인 턴이 끝난 뒤 fork 가 기록을 쓰는 중이다. 그 수가 0 보다 크면
      //   싣는다(서버가 그 세션을 «완료»로 보고 끄지 않게 — session-stop-rule «background»). 0 이면 종전대로 싣지 않는다(다른 작업은 모른다).
      //   그 자식이 끝나면 위 SubagentStop 갈래가 bg 없는 idle 을 다시 보내 이 값을 걷는다.
      if (bg === null && phase === "idle" && HARNESS === "codex") { const n = pendingRecordForkCount(FLAG_DIR, sid); if (n > 0) bg = n; }
      const sched = work && work.sched ? { wake: work.wakeMs && work.wakeMs > Date.now() ? Math.floor(work.wakeMs / 1000) : 0, cron: work.cron } : null;
      //  #6706 — 남은 것이 전부터 띄워 둔 셸(개발 서버 따위)뿐이면 «기다리지 않는다»를 함께 싣는다. 싣지 않으면 서버는 기다리는 것으로 본다.
      const kept = bg !== null && bg > 0 && work?.waits === false && !!sched && !sched.wake && !sched.cron;
      //  #6123 — harness: 박스 안에서 띄운 다른 하네스의 턴 시작·끝은 박스의 단계가 아니다 — 게이트웨이가 박스 하네스와 대 보고 거른다.
      //  #6706 — 읽기전용으로 바꾼 세션은 이 컴퓨터만 안다. 단계와 함께 알려, 끊기면 이어받으려고 대화를 중앙에 두지 않게 한다.
      const report = { ...ref, state: phase, harness: HARNESS, ...(quiet ? { quiet: true } : {}), ...(local && event === "Notification" && phase === "idle" && stoppedAt(input?.transcript_path) ? { cut: true } : {}), ...(bg === null ? {} : { bg }), ...(sched ? { wake: sched.wake, cron: sched.cron } : {}), ...(kept ? { waits: false } : {}) };
      //  같은 보고의 반복만 스로틀한다 — 작업 수·예약이 바뀐 idle 은 새 보고다.
      //  #6123 — 스로틀 자에 **하네스**를 넣는다. 이 파일은 박스당 하나라, 박스 안에서 띄운 다른 하네스(Claude 박스 안의 `codex exec`)의
      //   보고가 같은 자리에 «보냈다» 를 적는다 — 게이트웨이는 그 보고를 버리는데(nested-harness.ts), 하네스를 안 가르면 그 뒤 60초 안에 온
      //   박스 하네스의 같은 단계(예: 턴 끝 idle)가 «이미 보냈다» 로 삼켜져 박스가 «작업 중» 에 남는다(격리 리뷰 지적).
      const key = [HARNESS, phase, ...(turnRef ? [turnRef] : []), ...(bg === null ? [] : [`bg=${bg}`]), ...(sched ? [`wake=${sched.wake}`, `cron=${sched.cron}`] : []), ...(kept ? ["kept"] : []), ...(quiet ? ["quiet"] : [])].join(" ");
      const stateFile = join(FLAG_DIR, `${boxId}.state`);
      let last = ""; try { last = readFileSync(stateFile, "utf8").trim(); } catch { /* 첫 보고 */ }
      //  #5964 — 다른 훅이 막아 이어 간 턴의 끝(Stop · stop_hook_active)은 스로틀을 뚫는다. 막힌 첫 Stop 이 이미 같은 idle 을 보냈고
      //   (게이트웨이는 그 idle 을 «이어 간다» 로 버렸다), 이어 간 말에 도구가 없으면 사이에 busy 도 없다 — 거르면 진짜 끝이 안 간다.
      const continued = event === "Stop" && (input?.stop_hook_active === true || input?.stopHookActive === true);
      if (last !== key || continued || !cooling(stateFile, 60_000)) {
        mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 });
        writeFileSync(stateFile, key);
        jobs.push((async () => {
          //  #6706 — 턴의 끝은 먼 서버라도 전한다. 중앙이 그 턴을 확정하는 계기라, 놓치면 컴퓨터가 끊겼을 때 그만큼 되감긴다. 답이 이미 나온 뒤라
          //   더 기다려도 된다. 서버까지 0.45초 걸리는 곳에서는 연결하다 1.2초가 지나 늘 놓쳤다(2026-12-23 실측). 그 밖은 사람이 기다리는 길이라 짧게 끊는다.
          if (local && event === "UserPromptSubmit" && !isInjectedPrompt(input?.prompt ?? input?.prompt_text)) return;   // 아래의 요청 보고가 곧 시작이다
          const delivered = await post("/active", report, event === "Stop" ? 5000 : undefined);
          if(delivered && phase==="idle" && !continued && (!bg || kept)) releaseSchedule();
          if (phase !== "idle" || HARNESS !== "codex" || !bg) return;
          // A later completion report may have arrived first. Confirm the count again after this report reaches the server.
          // Only a decrease for the same parent turn belongs to this report.
          for (let count = bg; parentTurn() === observedTurn;) {
            const remaining = pendingRecordForkCount(FLAG_DIR, sid);
            if (remaining >= count) break;
            if (!await post("/active", remaining ? { ...ref, state: phase, harness: HARNESS, bg: remaining } : { ...ref, state: phase, harness: HARNESS })) break;
            if (!remaining && !continued) releaseSchedule();
            count = remaining;
          }
        })());
      }
    }
    // #2197 — 사람이 **방금 친 말**을 그 순간 보고한다(사이드바 세션 행 둘째 줄의 정본 — 종전엔 화면이 대화 꼬리를 뒤졌고,
    //  노드 세션은 기록이 턴 끝에만 중앙에 올라와 '방금 친 말'이 턴이 끝나야 보였다). 스로틀 없음 — 사람 손 속도다.
    //  페이로드 이름: claude 원조 `prompt` · 어댑터/구버전 `prompt_text`. 서버가 다시 다듬으므로(300자) 여긴 상한만 건다.
    //  /active 와 **나란히** 보낸다 — 이 훅은 프롬프트 처리 앞에서 도는 핫패스라 왕복을 직렬로 쌓지 않는다.
    //  #5048 — 읽기전용·인코그니토는 보내지 않는다. 이 줄은 org_session_state.last_prompt 에 **저장**된다(지시 앞 300자) —
    //   «읽기전용은 기록하지 않음» 의 대상이다. /active(단계·시각)는 내용이 없어 그대로 보낸다. 서버도 그 세션의 모드로 거부한다.
    //   세션 안에서 읽기전용으로 바꾼 세션(record-scope.mjs «세션 모드» — 표식)도 같다. 서버는 그 세션의 모드를 모르므로 여기가 유일한 문이다.
    //  하위 에이전트에게 준 지시도 사람이 친 말이 아니다. 새 요청으로 알리면 부모의 요청과 따로 열린 채 남는다.
    if (token && event === "UserPromptSubmit" && !quiet && !child) {
      // 일회 답변 방식은 하네스가 이미 받았다. 최근 지시·실행 이력에 문구를 다시 쓰지 않는다.
      const text=String(input?.prompt ?? input?.prompt_text ?? "");
      const marker="\n\n[이번 요청에만 적용할 답변 방식]\n";
      const at=text.lastIndexOf(marker);
      const once=at>0 ? text.slice(at+marker.length).trim() : "";
      const response=once && once.length<=500 ? createHash("sha256").update(once).digest("hex") : undefined;
      const p=(response ? text.slice(0,at) : text).replace(/\s+/g," ").trim();
      if (p) {
        const msg = input?.input_id ?? input?.message_id;
        const id = scheduled ?? (typeof msg === "string" && msg ? createHash("sha256")
          .update(JSON.stringify([HARNESS,sid,turnRef ?? null,msg])).digest("hex") : turnRef ?? randomUUID());
        const kind = ["request","approval","supplement"].includes(input?.request_kind) ? input.request_kind : undefined;
        //  직접 연 대화는 원문을 보내지 않는다. 서버가 원문으로 가르던 하네스의 알림과 명령은 여기서 거른다.
        if (local) { if (!isInjectedPrompt(p)) jobs.push(post("/last-prompt", { ...requestRef, input_ref: id, ...(stoppedAt(input?.transcript_path) ? { cut: true } : {}), harness: HARNESS })); }
        else jobs.push(post("/last-prompt", { ...seatRef, ...requestRef, input_ref:id, request_kind:kind,response_ref:response,
          // 예약 안내와 역할 문구는 작업자가 쓴 최근 입력이 아니다. 원래 요청 번호로만 확인한다.
          ...(!scheduled ? {prompt:Array.from(p).slice(0,600).join("")} : {}), harness:HARNESS }));
      }
    }
    //  #6302 — 코덱스 구독 사용량(5시간·7일). 코덱스엔 Claude 의 상태줄 같은 통로가 없어 턴 끝 대화 기록의 rate_limits 를 읽는다
    //   (usage-report.mjs «코덱스» 머리말). 자격·스로틀·본문은 그 파일이 정한다 — 위 박스 보고들과 갈래가 다르다(계정 사용량이라 box 가 아니어도 간다).
    //   안쪽 실행(위 nested)은 여기 오지 않는다 — 사람 세션 안의 `codex exec` 가 박스 이름으로 사용량을 보내지 않는다.
    if (event === "Stop" && HARNESS === "codex") jobs.push(reportCodexUsage({ payload: input }).catch(() => {}));
    await Promise.all(jobs);
  } catch { /* fail-open */ }
} catch { /* fail-open */ }
process.exit(0);
