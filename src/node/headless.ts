// 위탁(헤드리스 실행)의 하네스 표 — 띄우는 명령, 마지막 답과 실패의 까닭을 읽는 법(#1710). 순수 — 스트림 글만 받는다.
//  셋이 함께 쓴다: 이 컴퓨터에서 띄우고 읽는 곳(tasks.ts), 중앙 샌드박스(sandbox-task.ts), 판 안에서 도는 본체(agent-jobs/work-runner.ts). 본체는 파일 하나로 묶여 가므로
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
//  스키마를 실측하고 응답을 받아 본 뒤에 한 줄 추가하면 열린다(그때 task-script.test 의 S4·S5·S10 도 함께).
//
// ⚠ stdin 을 못 받는 하네스는 프롬프트가 argv 로 간다 → 리눅스 MAX_ARG_STRLEN(131,072B) 상한에 걸린다.
//  그 실패는 **하네스가 실행조차 안 되는** 형태라 조용하다(stream 0줄·배치 무한 재시도, #1289 사고와 동형).
//  그래서 그런 하네스는 접수 시점에 크기를 재서 **미리 거부**한다(spawnTaskSession) — 뒤늦게 죽게 두지 않는다.
export interface HeadlessSpec {
  /** 하네스 실행 부분(리다이렉션 앞까지). promptPath 는 숫자 taskId 로만 구성된 화이트리스트 경로다.
   *  bypass = 승인 우회 플래그 조각(**앞 공백 포함**, 또는 빈 문자열) — taskScript 가 만들어 넣는다. */
  run: (bin: string, flags: string, promptPath: string, bypass: string) => string;
  /** 셸을 거치지 않고 띄울 때의 인자(실행 파일 뒤 · #6830). run 과 같은 명령이다 — headless.test 가 실제 셸로 띄운 인자와 견준다. at = 지시 파일, text = 지시. */
  argv: (flags: readonly string[], at: string, text: string, bypass: readonly string[]) => string[];
  /** 지시를 표준 입력으로 받나. 아니면 파일(grok)이나 인자(antigravity)로 받는다. */
  stdin: boolean;
  /** 사람이 안 보는 배치에서 승인을 우회하는 플래그 — **하네스마다 이름이 다르다.**
   *  종전엔 이 플래그가 각 run 문자열에 박혀 있어 "우회는 항상 켜짐"이 구조였다. 위탁(배치)에는 맞지만
   *  **리브(#1631)처럼 사람이 화면에서 보고 있는 대화형**에는 그대로 쓰면 안 된다 — 승인 없이 셸·파일을
   *  만지는 에이전트를 사람 앞에 앉히는 꼴이다. 그래서 우회 여부를 **호출자가 정하게** 축으로 세웠다
   *  (taskScript 의 bypassPermissions). 우회를 끄는 쪽은 대신 허용 도구를 좁혀서 위험을 줄인다. */
  bypassFlag: string;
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
    run: (bin, f, p, bypass) => `${bin} -p ${f} --output-format stream-json --verbose${bypass} < "${p}"`,
    argv: (f, _at, _text, bypass) => ["-p", ...f, "--output-format", "stream-json", "--verbose", ...bypass], stdin: true,
    bypassFlag: "--dangerously-skip-permissions",
    extract: (j) => lastMatch(j, (ev) => (ev.type === "result" ? (typeof ev.result === "string" ? ev.result : JSON.stringify(ev)) : null)),
    trace: { conversation: (ev) => ev.session_id, stop: (ev) => (ev.type === "result" && ev.is_error !== false ? ev.result : null) },
  },
  codex: {
    // exec = codex 의 헤드리스 서브커맨드. `--json` 이 진행 이벤트를 JSONL 로 뱉고, 프롬프트는 stdin 으로 받는다
    //  ("instructions are read from stdin" — --help). 승인 우회는 대화형 세션 플래그와 별개로 이 플래그다.
    run: (bin, f, p, bypass) => `${bin} exec --json${bypass} ${f} < "${p}"`,
    argv: (f, _at, _text, bypass) => ["exec", "--json", ...bypass, ...f], stdin: true,
    bypassFlag: "--dangerously-bypass-approvals-and-sandbox",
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
    // ⚠ agy 는 `--print` 가 **값을 요구**한다(`--print < file` 은 "flag needs an argument" 로 exit 2). 그래서
    //  프롬프트를 명령치환으로 넣는다 — 큰따옴표 안이라 셸이 내용을 재해석하지 않는다(단어분할·글롭 없음).
    //  ⚠ `[ -s ]` 가드는 장식이 아니다: stdin 리다이렉션(`< file`)은 파일이 없으면 **셸이 그 자리에서 실패**시키는데,
    //   명령치환은 cat 이 실패해도 **빈 프롬프트로 하네스가 그냥 돌아** exit 0 이 된다 → 빈 배치가 '성공'으로 집계된다.
    //   그 무증상 성공은 실패보다 나쁘다(#1289 의 교훈: 실패는 반드시 exit 에 남아야 한다).
    run: (bin, f, p, bypass) => `[ -s "${p}" ] && ${bin} --print "$(cat "${p}")" ${f} --output-format stream-json${bypass}`,
    argv: (f, _at, text, bypass) => ["--print", text.replace(/\n+$/, ""), ...f, "--output-format", "stream-json", ...bypass], stdin: false,   // 명령치환은 끝의 줄바꿈을 뗀다
    bypassFlag: "--dangerously-skip-permissions",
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
    //  (실측 2026-08-14, grok 1.0.3 실계정 1회 실행). `[ -s ]` 가드는 antigravity 와 같은 이유: 빈/부재 프롬프트로
    //  하네스가 그냥 돌아 exit 0 이 되는 무증상 성공을 막는다(실패는 반드시 exit 에 남아야 한다 — #1289).
    run: (bin, f, p, bypass) => `[ -s "${p}" ] && ${bin} --prompt-file "${p}" ${f} --output-format streaming-messages-json${bypass}`,
    argv: (f, at, _text, bypass) => ["--prompt-file", at, ...f, "--output-format", "streaming-messages-json", ...bypass], stdin: false,
    bypassFlag: "--always-approve",
    extract: (j) => lastMatch(j, (ev) => (ev.type === "result" ? (typeof ev.result === "string" ? ev.result : JSON.stringify(ev)) : null)),
  },
  cursor: {
    // Cursor 공식 print 모드는 stdin 프롬프트와 stream-json 결과를 지원한다.
    // --force 는 배치에 사람 승인자가 없을 때만 호출자가 요청한 경우 붙인다.
    run: (bin, f, p, bypass) => `[ -s "${p}" ] && ${bin} -p --output-format stream-json --trust${bypass} ${f} < "${p}"`,
    argv: (f, _at, _text, bypass) => ["-p", "--output-format", "stream-json", "--trust", ...bypass, ...f], stdin: true,
    bypassFlag: "--force",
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
