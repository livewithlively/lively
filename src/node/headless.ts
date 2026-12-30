// 위탁(헤드리스 실행)의 하네스 표 — 띄우는 인자, 마지막 답과 실패의 까닭을 읽는 법(#1710). 순수 — 스트림 글만 받는다.
//  판 안에서 도는 본체(agent-jobs/work-runner.ts)와 중앙 샌드박스(sandbox-task.ts)가 이 인자로 띄운다. 본체는 파일 하나로 묶여 가므로
//  여기에 저장소 · 로그 · 터미널 모듈을 들이지 않는다(scripts/build-work-runner.mjs 가 막는다).
import { saysUsageLimit } from "../scheduler/actions/quota-hold.js";

// ── 위탁 헤드리스 규약(#1710) ────────────────────────────────────────────────────────
// 위탁은 대화형 세션이 아니라 **한 번의 헤드리스 실행**이라, 세션 카탈로그(catalog.ts)의 축과 다른 것이 필요하다:
//  ① 프롬프트를 어떻게 넣나(stdin ↔ argv) ② 진행 스트림을 어떤 형식으로 뱉나 ③ 최종 텍스트를 어디서 뽑나.
// 종전엔 이 셋이 전부 claude 규약으로 스크립트 한 줄에 박혀 있었고, 그래서 `harness.key !== "claude"` 로
// 위탁 자체를 막고 있었다(v1). 아래 값은 전부 실측이다(2026-08-14, 각 하네스 --help + 실제 1회 실행):
//
//  claude       `claude -p … --output-format stream-json --verbose` · stdin ○ · `{type:"result", result:"…"}`
//  codex        `codex exec --json …`                                · stdin ○ · `{type:"item.completed", item:{type:"agent_message", text}}`
//  antigravity  `agy --print "<프롬프트>" --output-format stream-json` · stdin **✗**(flag needs an argument) · `{event:"result", result:{response}}`
//  grok         `grok --prompt-file <p> --output-format streaming-messages-json` · stdin ✗ 대신 **--prompt-file**(argv 상한 무관) · `{type:"result", result:"…"}`
//  opencode     `opencode run --format json "<메시지>"`                · **표에 없다** — 아래 참조
//
// ⚠ opencode 를 넣지 않은 이유(정직 표기): 규약(`run` 서브커맨드 · `--format json`)은 --help 로 알지만,
//  이 머신에서 실제로 돌려 보니 **25분 넘게 stdout·stderr 한 바이트도 없이 매달렸다**(자격·모델 미설정 추정).
//  그 상태로 위탁을 열면 워커가 조용히 매달려 타임아웃(1h)까지 '실행 중'이 된다 — 위탁에서 가장 나쁜 실패다.
//  스키마를 실측하고 응답을 받아 본 뒤에 한 줄 추가하면 열린다(그때 headless.test 도 함께).
//
// ⚠ stdin 을 못 받는 하네스는 프롬프트가 argv 로 간다 → 리눅스 MAX_ARG_STRLEN(131,072B) 상한에 걸린다.
//  그 실패는 **하네스가 실행조차 안 되는** 형태라 조용하다(stream 0줄·배치 무한 재시도, #1289 사고와 동형).
//  그래서 그런 하네스는 라이블리가 덧붙이는 글을 상한 안에서만 싣고(task-scheduler.promptOf), 지시 자체가 넘으면 띄우기 전에 까닭을 말하며 끝낸다(work-runner).
export interface HeadlessSpec {
  /**
   * 하네스를 띄우는 인자(실행 파일 뒤). at = 지시 파일, text = 지시.
   *  사람이 안 보는 배치라 승인을 우회하는 플래그가 늘 들어간다(하네스마다 이름이 다르다) — 빠지면 하네스가 승인을 기다리며 시간 상한까지 매달린다.
   */
  argv: (flags: readonly string[], at: string, text: string) => string[];
  /** 지시를 표준 입력으로 받나. 아니면 파일(grok)이나 인자(antigravity)로 받는다. */
  stdin: boolean;
  /** 진행 스트림(JSONL)에서 최종 응답 텍스트를 뽑는다 — 스키마가 하네스마다 다르다. */
  extract: (jsonl: string) => string;
  /** 하네스가 말한 실패의 까닭 — 최종 응답과 다른 줄에 적는 하네스만 둔다. 없으면 extract 가 까닭까지 준다(claude 의 result 줄). */
  failure?: (jsonl: string) => string;
  /** 도중에 끊긴 위탁을 이을 때 읽는 것(#6830) — 그럴 수 있는 하네스만 둔다. 둘 다 스트림의 한 줄을 받는다. */
  trace?: {
    /** 대화의 번호. 하네스가 그 컴퓨터에 남긴 기록의 파일 이름에 든다. */
    conversation: (ev: Record<string, unknown>) => unknown;
    /** 하네스가 판을 실패로 끝내며 한 말. AI 가 쓴 글이나 스스로 되살아난 끊김은 아니다. */
    stop: (ev: Record<string, unknown>) => unknown;
  };
  /** 프롬프트가 argv 로 가는 하네스인가(=크기 상한이 걸린다). */
  promptViaArgv?: boolean;
}
// 뒤에서부터 첫 매치를 찾는다 — 최종 결과는 항상 스트림 끝에 있고, 중간에 같은 모양이 반복될 수 있다.
const lastMatch = (jsonl: string, pick: (ev: Record<string, unknown>) => string | null): string => {
  const lines = jsonl.split("\n").filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const got = pick(JSON.parse(lines[i]) as Record<string, unknown>);
      if (got != null) return got;
    } catch { /* 부분 줄·비JSON 무시 */ }
  }
  return "";
};
export const HEADLESS: Record<string, HeadlessSpec> = {
  claude: {
    argv: (f) => ["-p", ...f, "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"], stdin: true,
    extract: (j) => lastMatch(j, (ev) => (ev.type === "result" ? (typeof ev.result === "string" ? ev.result : JSON.stringify(ev)) : null)),
    trace: { conversation: (ev) => ev.session_id, stop: (ev) => (ev.type === "result" && ev.is_error !== false ? ev.result : null) },
  },
  codex: {
    // exec = codex 의 헤드리스 서브커맨드. `--json` 이 진행 이벤트를 JSONL 로 뱉고, 프롬프트는 stdin 으로 받는다
    //  ("instructions are read from stdin" — --help). 승인 우회는 대화형 세션 플래그와 별개로 이 플래그다.
    argv: (f) => ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", ...f], stdin: true,
    extract: (j) => lastMatch(j, (ev) => {
      const it = ev.item as { type?: string; text?: string } | undefined;
      if (ev.type === "item.completed" && it?.type === "agent_message" && typeof it.text === "string") return it.text;
      //  한도에 닿으면 답 없이 `turn.failed` 로 끝나고 stderr 에는 «Reading prompt from stdin...» 뿐이다. 이 문장을 안 읽으면 한도인 줄 모르고
      //   10분마다 다시 낸다(2026-12-24 — 증류가 2시간 반에 47번 실패). 한도만 읽는다: 요약은 인증 실패 판정(task-failure.ts)도 보는데,
      //   다른 실패 문장까지 실으면 토큰 갱신이 겹친 잠깐의 401 에도 업무가 꺼진다.
      const failed = ev.type === "turn.failed" ? (ev.error as { message?: unknown } | undefined)?.message : null;
      return typeof failed === "string" && saysUsageLimit(failed) ? failed : null;
    }),
    //  `error` 는 스스로 되살아난 끊김에도 적힌다 — 그것을 마지막 까닭으로 읽으면 다른 일로 끝난 판이 로그인 탓이 된다. 끝을 말하는 turn.failed 를 먼저 본다.
    failure: (j) => {
      const said = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
      return lastMatch(j, (ev) => (ev.type === "turn.failed" ? said((ev.error as { message?: unknown } | undefined)?.message) : null)) || lastMatch(j, (ev) => (ev.type === "error" ? said(ev.message) : null));
    },
    trace: { conversation: (ev) => (ev.type === "thread.started" ? ev.thread_id : null), stop: (ev) => (ev.type === "turn.failed" ? (ev.error as { message?: unknown } | undefined)?.message : null) },
  },
  antigravity: {
    // ⚠ agy 는 `--print` 가 **값을 요구**한다(`--print < file` 은 "flag needs an argument" 로 exit 2). 그래서 지시가 인자로 간다.
    argv: (f, _at, text) => ["--print", text.replace(/\n+$/, ""), ...f, "--output-format", "stream-json", "--dangerously-skip-permissions"], stdin: false,
    extract: (j) => lastMatch(j, (ev) => {
      const r = ev.result as { response?: string } | undefined;
      return ev.event === "result" && typeof r?.response === "string" ? r.response : null;
    }),
    promptViaArgv: true,
  },
  grok: {
    // grok 헤드리스는 **stdin 프롬프트를 읽지 않지만**(문서·#1701 실측) `--prompt-file` 이 있어 argv 상한도
    //  안 걸린다(경로만 argv 로 간다). streaming-messages-json 은 Messages 호환 JSONL 로 진행을 뱉고 마지막 줄이
    //  `{type:"result", subtype:"success", result:"…"}` — claude 의 stream-json 과 같은 추출 스키마다
    //  (실측 2026-08-14, grok 1.0.3 실계정 1회 실행).
    argv: (f, at) => ["--prompt-file", at, ...f, "--output-format", "streaming-messages-json", "--always-approve"], stdin: false,
    extract: (j) => lastMatch(j, (ev) => (ev.type === "result" ? (typeof ev.result === "string" ? ev.result : JSON.stringify(ev)) : null)),
  },
  cursor: {
    // Cursor 공식 print 모드는 stdin 프롬프트와 stream-json 결과를 지원한다.
    argv: (f) => ["-p", "--output-format", "stream-json", "--trust", "--force", ...f], stdin: true,
    extract: (j) => lastMatch(j, (ev) => (ev.type === "result" && typeof ev.result === "string" ? ev.result : null)),
  },
};
// argv 로 프롬프트를 넘기는 하네스의 상한 — 실측 상한(131,072B)에서 인자·환경 몫을 빼고 여유를 둔다.
export const ARGV_PROMPT_MAX = 100_000;

export const SUMMARY_CAP = 8 * 1024;

// 진행 스트림에서 최종 텍스트를 뽑는다 — **하네스별 스키마**(HEADLESS.extract)로(#1710).
//  종전엔 claude 의 `type=result` 하나만 알아서, 다른 하네스로 돌린 위탁은 요약이 통째로 빈 값이 됐다.
//  못 찾으면 마지막 비어있지 않은 줄(진행 중 크래시 등) — 요약 목적이라 근사로 충분.
export function extractResult(streamJsonl: string, harnessKey?: string): string {
  //  #6097 노드 작업(harness "action")은 표에 없어 claude 규칙으로 읽힌다 — 러너의 마지막 `{"type":"result",…}` 줄엔 문자열 result 칸이
  //   없으므로 그 줄 JSON 전체가 요약이 된다(수치만 — markFinished 가 nodeActionFeedback 으로 읽는다). node-action.test [X1~X4] 가 지킨다.
  const spec = HEADLESS[harnessKey || "claude"] ?? HEADLESS.claude;
  const got = spec.extract(streamJsonl);
  if (got) return got;
  const lines = streamJsonl.split("\n").filter((l) => l.trim());
  return lines.length ? lines[lines.length - 1] : "";
}
/** 하네스가 말한 실패의 까닭(한도 초과 · 로그인 거절 …). 따로 적지 않는 하네스면 빈 글. 요약과 오류에 섞지 않는다 — 두 글은 업무를 끄는 자격 실패 판정이 읽는다(#6745). */
export function extractFailure(streamJsonl: string, harnessKey?: string): string {
  return (HEADLESS[harnessKey || "claude"]?.failure?.(streamJsonl) ?? "").slice(0, 1000);
}

/**
 * 끝난 판의 스트림에서 대화의 번호와, 하네스가 실패로 끝내며 한 말(#6830). head = 앞부분(두 하네스 모두 첫 줄에 번호를 적는다) · tail = 끝부분.
 *  번호는 없거나 파일 이름으로 쓸 수 없는 꼴이면 null 이다 — 그대로 명령에 들어가는 글이 된다. 말이 없으면 빈 글이다(강제로 끝난 판).
 */
export function readTrace(ends: { head: string; tail: string }, harnessKey: string): { conversation: string | null; stop: string } {
  const spec = HEADLESS[harnessKey]?.trace;
  const first = (text: string, pick: (ev: Record<string, unknown>) => string | null): string | null => lastMatch(text.split("\n").reverse().join("\n"), pick) || null;
  return {
    conversation: spec ? first(ends.head, (ev) => { const id = spec.conversation(ev); return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/.test(id) ? id : null; }) : null,
    stop: (spec ? lastMatch(ends.tail, (ev) => { const v = spec.stop(ev); return typeof v === "string" && v.trim() ? v.trim() : null; }) : "").slice(0, 1000),
  };
}
