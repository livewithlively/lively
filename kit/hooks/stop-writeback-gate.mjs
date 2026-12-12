#!/usr/bin/env node
// Stop 훅 — "파일 작업은 했는데 컨텍스트 스토어 기록이 없는" 세션을 종료 시점에 정확히 1회 붙잡는다.
// 자가 게이팅(D4): user-level 훅이라 모든 레포에서 뜨므로, 'lively work' 세션에서만 게이트가 작동한다.
//   isLivelyWork = (cwd 가 등록 work-root prefix 아래) OR (<sid>.lively 신호 — 이 세션에서 lively MCP 툴 사용).
//   cwd = stdin JSON 의 cwd 필드 우선(하네스 무관), 없으면 process.cwd() 폴백.
//   아니면 exit 0 silent — 개인/타 레포에서 절대 너지하지 않는다(fail-closed for the nag).
//   work-root 레지스트리: ~/.lively/work-roots (줄당 절대경로 prefix; # 주석·빈줄 무시) + env LIVELY_WORK_ROOTS(path-delim).
// 결정표(전부 결정적, LLM/모델 API 호출 0 — 판단은 살아있는 세션이 인-컨텍스트로):
//   LIVELY_OFF                   → exit 0 (incognito — 구 LIVELY_HOOKS_OFF alias)
//   stop_hook_active===true     → exit 0 (필수 루프가드 — 공식 계약)
//   !isLivelyWork                → exit 0 (자가 게이팅 — lively work 세션 아님)
//   <sid>.writeback 존재         → exit 0 (이미 기록함)
//   <sid>.worked 부재            → exit 0 (의미있는 작업 없음)
//   <sid>.blocked 존재           → exit 0 (이미 1회 너지함 — 세션당 1회)
//   기록 fork 진행 중(#4217)     → exit 0, .blocked 안 씀 (fork 가 곧 기록한다 — 막으면 메인이 중복 기록)
//     판정: 하네스가 Stop 에 background_tasks 를 주면(claude 2.1.278 실측) 그게 정본 — 이름 머리 `기록:` 인 서브에이전트가
//      아직 목록에 있나. 필드가 없으면(codex·구버전) <sid>.writeback-pending.<자식 id>(work-flag 가 띄울 때 세우고
//      SubagentStop 이 걷는다) 중 PENDING_TTL_MS 안에 세워진 게 있나. fork 가 기록 없이 끝나면 다음 Stop 에서 아래 줄로
//      평소처럼 1회 넛지한다.
//   그 외                        → .blocked 를 O_EXCL 원자 생성(병렬 중복 등록 대비) + {"decision":"block",…} 출력, exit 0
// 페일오픈: 어떤 실패든 무출력 exit 0. 비활성화(incognito): LIVELY_OFF=1 (구 LIVELY_HOOKS_OFF — alias)
// --peek(#5922): 같은 결정표로 «지금 넛지할 상황인가» 만 답한다 — .blocked 를 보지도 쓰지도 않는다. Cursor 어댑터가 턴 도중
//  숨은 리마인더(postToolUse additional_context)를 붙일지 정하는 데 쓴다. Cursor 의 stop 은 넛지를 사용자 메시지로만 낼 수
//  있어서(followup_message — 공식 문서·번들 실측) 넛지를 종료 시점이 아니라 턴 도중·다음 턴으로 옮겼다.
import { existsSync, mkdirSync, writeFileSync, readFileSync, statSync, readdirSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve, sep, delimiter } from "node:path";
// harness-registry 는 훅과 같은 디렉터리로 설치된다(HOOK_SCRIPTS — sync-harness-assets 의 import 와 같은 계약).
import { isForeignGrokInvocation, isForeignCursorInvocation, isRecordForkLabel, recordPendingPrefix, RECORD_PENDING_TTL_MS } from "./harness-registry.mjs";
import { inScopeNow, workRootsOf, effectiveSettings, sessionModeNow } from "./record-scope.mjs";
import { reportStopHold } from "./stop-hold.mjs";

// grok compat 이중발화 가드(#1701) — grok 이 ~/.claude/settings.json 의 우리 훅을 그대로 실행한 사본이면
//  비켜선다(정본은 grok-adapter 경유 — 사본이 돌면 종료 게이트가 camelCase 페이로드를 오파싱해 오판한다).
// #4927 — Cursor 도 같은 compat 로 이 훅을 돌린다(CLI 는 끌 수 없다). 정본은 cursor-adapter 가 LIVELY_HARNESS=cursor 로 띄우는 경로.
if (isForeignGrokInvocation() || isForeignCursorInvocation()) process.exit(0);

const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PEEK = process.argv.includes("--peek");
const FLAG_DIR = join(tmpdir(), "lively-hooks"); // 전 플랫폼 per-user tmp(work-flag.mjs 와 동일) — 공유 /tmp 미사용
// 기록 fork 표시의 유효기간 — 정본은 harness-registry.RECORD_PENDING_TTL_MS(기록 넛지 #4219 도 같은 값으로 읽는다).
const PENDING_TTL_MS = RECORD_PENDING_TTL_MS;
// background_tasks 의 끝난 상태값 — 스키마는 «진행 중(running/pending + 백그라운드로 돌린 것)»만 싣는다고 하지만 방어로 거른다.
const DONE_STATUS = new Set(["completed", "complete", "done", "failed", "error", "killed", "stopped", "cancelled", "canceled", "interrupted"]);

// 기록 fork 가 아직 도는 중인가(#4217). 하네스 정본(background_tasks)이 있으면 그것만 믿는다 — 표시 파일은 SubagentStop
//  을 놓치면 남을 수 있지만 하네스 목록은 그 순간의 사실이다(fork 가 끝났는데 표시가 남아 넛지를 삼키는 걸 막는다).
//  그래서 이 경로엔 TTL 이 없다 — 하네스가 «아직 돈다»고 하는 동안은 믿는다.
//  type 은 허용목록 "subagent" 다. claude 2.1.278 의 Stop 스키마 원문: type = "Friendly task-type label (e.g. 'shell',
//  'subagent', 'monitor', 'workflow')", agent_type 은 "Only present for 'subagent' tasks" — fork 도 서브에이전트다.
function recordForkInFlight(input, sid) {
  if (Array.isArray(input?.background_tasks)) {
    return input.background_tasks.some((t) => t && typeof t === "object" && t.type === "subagent"
      && isRecordForkLabel(t.description) && !DONE_STATUS.has(String(t.status ?? "").toLowerCase()));
  }
  const prefix = recordPendingPrefix(sid);
  try {
    return readdirSync(FLAG_DIR).some((f) => {
      if (!f.startsWith(prefix)) return false;
      try { return Date.now() - statSync(join(FLAG_DIR, f)).mtimeMs <= PENDING_TTL_MS; } catch { return false; }   // 방금 걷혔으면 없다
    });
  } catch { return false; }
}

// work-root 레지스트리 로드: ~/.lively/work-roots (줄 단위) + env LIVELY_WORK_ROOTS (path-delim 또는 ':').
function loadWorkRoots() {
  const roots = [];
  try {
    const txt = readFileSync(join(homedir(), ".lively", "work-roots"), "utf8");
    for (const line of txt.split(/\r?\n/)) {
      const t = line.trim();
      if (t && !t.startsWith("#")) roots.push(t);
    }
  } catch { /* 없으면 무시 */ }
  const env = (process.env.LIVELY_WORK_ROOTS || "").trim();
  if (env) {
    for (const p of env.split(env.includes(delimiter) ? delimiter : ":")) {
      const t = p.trim();
      if (t) roots.push(t);
    }
  }
  return roots.map((r) => resolve(r));
}

// cwd 가 어느 work-root prefix 아래인가 (경계는 sep 또는 정확히 같은 경로 — /foo 가 /foobar 를 매치 않게).
function cwdUnderRoot(cwd, roots) {
  const c = resolve(cwd);
  return roots.some((r) => c === r || c.startsWith(r.endsWith(sep) ? r : r + sep));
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

// 어드민 런타임 설정(~/.lively/hooks-config.json) — 비활성 토글 + 커스텀 너지 문구. fail-open(못 읽으면 기본).
function readHooksConfig() {
  try { return JSON.parse(readFileSync(join(homedir(), ".lively", "hooks-config.json"), "utf8")); }
  catch { return null; }
}

// REASON = 게이트웨이가 영영 불가(최초 설치 전·완전 오프라인)일 때만 쓰는 짧은 last-resort 스텁(#270).
//  정상 경로의 너지 '전문'은 게이트웨이가 매 세션 서빙해 ~/.lively/hooks-config.json 에 기록되는 writeback_notice
//  (= 어드민 오버라이드 || 서버 DEFAULT_WRITEBACK_NOTICE, src/org/delivery/hook-defaults.ts)에서 온다 — readHooksConfig()?.writeback_notice
//  가 그것이고 거의 항상 존재한다. 그래서 여기 전문을 박지 않는다(DEFAULT_WRITEBACK_NOTICE 가 라이브 단일소스 — 동기화 불요).
const REASON =
  "이 세션에서 파일 작업을 했거나 외부 툴에서 맥락을 끌어왔는데 컨텍스트 스토어 기록이 없습니다. 마무리 전에 한 일을 " +
  "activity_log·knowledge_save 등으로 컨텍스트 스토어에 기록하세요(외부에서 끌어온 원문 중 여기 없는 건 source_save — " +
  "세부 항목은 조직 너지 설정 참조). 기록할 것이 없으면 그대로 다시 종료하면 됩니다(이 알림은 세션당 1회).";

try {
  if (process.env.LIVELY_OFF === "1" || process.env.LIVELY_HOOKS_OFF === "1") process.exit(0);
  // 읽기전용 세션(#1007+) — 컨텍스트 스토어에 '안 쓰는 게 의도'다. "왜 기록 안 했냐" 넛지는 부적절 → 조용히 통과.
  //  세션 pane 에 -e LIVELY_MODE=readonly 로 주입된다(createSession). incognito 는 LIVELY_OFF=1 이라 위에서 이미 exit.
  if ((process.env.LIVELY_MODE || "").trim().toLowerCase() === "readonly") process.exit(0);
  if (readHooksConfig()?.hooks?.stop_writeback_gate === false) process.exit(0); // 어드민이 이 훅 비활성화
  const raw = await readStdin();
  let input;
  try { input = JSON.parse(raw); } catch { process.exit(0); }
  if (input?.stop_hook_active === true) process.exit(0); // 루프가드(필수)
  // 기록 범위(#5016) — 작업 폴더 밖 세션엔 «기록하라» 를 말하지 않는다(기록 자체가 꺼져 있다). 판정은 record-scope.mjs 하나.
  //  아래 자가 게이팅(work-root·lively 툴 사용)은 그대로 둔다 — 범위 안이어도 일을 안 한 세션은 붙잡지 않는다.
  const harnessArg = process.argv.indexOf("--harness") > -1 ? process.argv[process.argv.indexOf("--harness") + 1] : "";
  if (!inScopeNow({ env: process.env, input, cwd: process.cwd(), harness: harnessArg, lively: join(homedir(), ".lively") }).inScope) process.exit(0);
  //  세션 안에서 읽기전용으로 바꾼 세션(record-scope.mjs «세션 모드») — 위 env 판정과 같은 이유로 넛지하지 않는다.
  if (sessionModeNow({ env: process.env, input, lively: join(homedir(), ".lively") }).mode !== "normal") process.exit(0);
  const sid = String(input?.session_id ?? "");
  if (!SID_RE.test(sid)) process.exit(0);

  const flag = (name) => join(FLAG_DIR, `${sid}.${name}`);

  // 자가 게이팅: cwd 가 등록 work-root 아래 OR 이 세션에서 lively MCP 툴 사용(<sid>.lively).
  // 둘 다 아니면 게이트 작동 안 함 — 개인/타 레포에서 너지 금지.
  // cwd 는 stdin JSON 의 cwd 우선(하네스 무관 계약 — Codex R2 가 다른 작업디렉로 spawn 해도 정확).
  //   없으면 process.cwd() 폴백(Claude Code 는 프로젝트 디렉에서 훅 실행).
  const cwd = (typeof input?.cwd === "string" && input.cwd) || process.cwd();
  //  작업 폴더 목록은 기록 범위와 같은 것을 쓴다(#5016 — 이 컴퓨터 설정 ∪ work-roots 파일 ∪ env, `~` 펼침). 종전 work-roots 만 보던
  //   판정은 그 부분집합이라 동작이 넓어질 뿐 좁아지지 않는다.
  const lively = join(homedir(), ".lively");
  const isLivelyWork = cwdUnderRoot(cwd, [...loadWorkRoots(), ...workRootsOf(lively, effectiveSettings(lively))]) || existsSync(flag("lively"));
  if (!isLivelyWork) process.exit(0);

  if (existsSync(flag("writeback"))) process.exit(0); // 이미 기록함
  if (!existsSync(flag("worked"))) process.exit(0);   // 의미있는 작업 없음
  if (!PEEK && existsSync(flag("blocked"))) process.exit(0);   // 이미 1회 너지함(순차 fast-path) — peek 는 세션당 1회와 무관
  // 기록 fork 가 쓰는 중 — 통과하되 .blocked 는 남기지 않는다(fork 가 기록 없이 끝나면 다음 Stop 에서 1회 넛지).
  if (recordForkInFlight(input, sid)) process.exit(0);
  // peek — 판정만 낸다(.blocked 점유 없음 · 세션당 1회는 부르는 쪽이 따로 센다).
  if (PEEK) {
    process.stdout.write(JSON.stringify({ decision: "block", reason: readHooksConfig()?.writeback_notice || REASON }) + "\n");
    process.exit(0);
  }

  mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 });
  // 세션당 1회 '원자적' 점유 — 같은 Stop 이벤트에 이 훅이 여러 settings(유저 ~/.claude + 프로젝트
  //   $CLAUDE_PROJECT_DIR/.claude)에서 병합·중복 등록되면 클코가 이를 '병렬' 실행한다. 위 existsSync
  //   사전체크는 TOCTOU 라 병렬 중복을 못 막는다(둘 다 부재로 보고 둘 다 block → 너지 N회). O_EXCL("wx")
  //   로 .blocked 생성을 원자화하면 동시 N개 중 정확히 1개만 성공, 나머지는 EEXIST → 침묵(세션당 1회 보장).
  try { writeFileSync(flag("blocked"), "", { flag: "wx" }); }
  catch { process.exit(0); } // 이미 누군가 점유(EEXIST) — 중복 너지 금지
  const reason = readHooksConfig()?.writeback_notice || REASON; // 어드민 커스텀 너지 우선
  process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n");
  //  #5964 — 이 턴은 끝나지 않는다(AI 가 기록하러 이어 간다). work-flag 가 같은 Stop 에 보낸 idle 을 게이트웨이가 «작업 끝» 으로 밀지 않게.
  //   #6123 — 안쪽 실행이면 보내지 않는다 — 판정에 이 훅의 페이로드(codex 대화 파일)를 넘긴다(하네스는 env LIVELY_HARNESS).
  await reportStopHold({ input });
} catch { /* fail-open */ }
process.exit(0);
