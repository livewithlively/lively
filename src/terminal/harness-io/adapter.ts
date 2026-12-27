// 하네스 세션 I/O 어댑터 — 세션 대화창이 하네스와 말을 섞는 **모든 자리**를 한 인터페이스 뒤로 (#1719 #1746).
//
//  ── 왜 ──
//  세션 실행·복원·안내는 이미 표(catalog.ts HARNESSES)로 추상화돼 있고, 훅·자산 배선도 표(kit/hooks/harness-registry.mjs)다.
//  그런데 **대화창이 하네스와 닿는 축**(대화 파일이 어디 있나 · 그 파일을 어떻게 읽나 · 승인은 어떤 키냐)은 Claude 하드코딩 3곳
//  (terminal-transcript.ts 의 ~/.claude/projects 규약 · renderTranscript+session-chat.ts 의 claude jsonl 파서 · send-keys 의 Enter/Esc
//  의미)에 흩어져 있었다 — 그래서 비-Claude 세션은 새 화면에서 404→빈 화면이었다([[session-chat-harness-parity-gap-1719]]).
//  이 파일이 그 세 축을 하네스마다 **한 객체**로 답하게 한다. 새 하네스는 여기 한 항목 + 파서 한 파일이면 화면 코드 변경 0.
//
//  ── 축 ──
//   roots(homes, owner)          대화 파일이 사는 뿌리들 — 훅이 보고한 경로는 이 안에 있을 때만 믿는다(권한 상승 방지: 소유자가
//                                아무 경로나 보고해 게이트웨이 권한으로 읽히는 통로를 막는다). 규약 폴백의 탐색 뿌리이기도 하다.
//   filePattern                  대화 파일 이름 규약(보고 경로 검증).
//   pathFor(root, {cwd, convId}) 규약으로 경로를 만들 수 있으면(폴백) — 보고가 없을 때만. null 이면 규약 없음(보고 경로만).
//   parse(text, state)           원문(줄 경계 정렬된 ndjson 창) → 공통 ChatLine. **null = 이 하네스는 아직 화면으로 못 읽는다**(터미널만).
//   answer(action)               approve|deny|interrupt → 키. **null = 화면에서 대신 눌러줄 수 없다**(승인 UI 미실측). 있는 척하지 않는다.
//   term                         **웹 터미널이 이 하네스를 다루는 화면 사실**(#4135 — term-ui.ts). 선택지 키·붙여넣기 접힘·
//                                부팅 대화상자·마우스 소유. 종전엔 이 사실들이 web/standalone/terminal.ts 에 클로드 기준으로 박혀 있었다.
//   run(tail)                    **화면이 말하는 실행 상태**(#4502 — ScreenRun). 목록의 «작업 중» 점이 훅 보고가 끊긴 구간에 기댄다.
//   siblings                     대화 파일 폴더의 **형제**를 알아보는 자(#6302) — 세션 타임라인의 대화 사슬(conv-chain)이 쓴다.
//  ⚠ 축을 하나 늘리면 **모든 하네스가 그 축을 답해야 한다**(null 도 답이다) — 그게 '빠진 자리'를 없애는 방법이다(harness-registry 원칙).
//     계약 테스트(adapter.test.ts)가 catalog.ts HARNESSES 의 모든 key 가 여기 있는지 강제한다.
import type { ChatKey } from "../send-keys.js";
import type { ParseResult, ParseState } from "./chat-line.js";
import { TERM_UI_UNKNOWN, type TermUi } from "./term-ui.js";
import { turnFromScreen } from "./screen-run.js";   // #4502 — 화면 busy → 턴(맨 아래 몇 줄만)
import { claudeIo } from "./claude.js";
import { codexIo } from "./codex.js";
import { grokIo } from "./grok.js";
import { antigravityIo } from "./antigravity.js";
import { cursorIo } from "./cursor.js";

export type ChatAction = "approve" | "deny" | "interrupt";
export const CHAT_ACTIONS: readonly ChatAction[] = ["approve", "deny", "interrupt"];
export const isChatAction = (v: unknown): v is ChatAction => (CHAT_ACTIONS as readonly string[]).includes(String(v));

/**
 * 화면 판정(#1719 계약 축) — pane 하단(라이브 UI)이 지금 어떤 상태인가.
 *  · ready  = 입력창이 떠 있어 **텍스트를 넣어도 되는** 상태(하네스가 도는 중이어도 큐잉을 보장하면 ready)
 *  · busy   = 돌고 있고 **큐잉 보장이 없어** 기다렸다 넣어야 하는 상태
 *  · dialog = 사람의 선택을 기다리는 대화상자(신뢰·승인·질문) — 절대 텍스트를 넣지 않는다
 *  · auth   = 로그인·인증 검증 중 — 넣으면 거부되거나 사라진다(antigravity 실측 2026-08-18)
 *  · null   = 이 화면으로는 판정 불가(부팅·미지의 화면) — 호출자가 보수적으로 기다린다
 *  screen: null = **이 하네스는 화면 판정이 미실측**이라는 명시적 선언(있는 척 금지). 그 하네스는 폴백
 *  휴리스틱(포그라운드 관찰 + 정착 대기)을 타며, 실측이 생기면 여기에 채우고 계약 테스트에 표를 더한다.
 */
export type ScreenState = "ready" | "busy" | "dialog" | "auth";

/**
 * 화면이 말하는 실행 상태(#4502) — screen 과 다른 축이다. screen 은 «지금 글자를 넣어도 되나» 이고(claude 는 돌고 있어도
 *  큐잉하므로 ready), 이건 «이 세션이 아직 일을 안 끝냈나» 다. 목록 행이 이 답을 쓴다(turn → working · background → background
 *  — 둘이 행에 주는 것은 phase.screenRunEffects).
 *  · turn       = 턴이 도는 중(Esc 로 끊을 수 있다). 훅 보고가 끊겨도(도구 하나가 10분 넘게 돈다 · 훅이 안 걸린 도구만 쓴다) 보인다.
 *  · background = 턴은 끝났지만 **하네스가 띄운 백그라운드 작업이 남았다** — 그게 끝나면 AI 가 스스로 이어 간다
 *                 (claude «… · 1 shell still running»). 사람 눈엔 «아직 안 끝난 세션» 이다.
 *  · stopped    = **사람이 턴을 끊었다**(#3870 — claude «⎿ Interrupted · What should Claude do instead?» 가 입력창 바로 위에 있다).
 *                 끊긴 턴에는 Stop 훅이 안 뜬다 — 마지막 보고가 busy 인 채 만료(10분)까지 남아, 아무것도 안 도는 세션이
 *                 «작업 중» 으로 깜빡이고 「지금 볼 것」 에 머문다. 이 답이 그 낡은 보고를 누른다(phase.resolveAgentPhase).
 *  · null       = 이 화면으론 모른다(대기·대화상자·미실측) — 호출자는 다른 신호로 판정한다.
 *  run: null = 이 하네스는 실행 상태를 화면으로 못 읽는다(있는 척 금지).
 *  ⚠ 왜 화면인가: pane 제목의 브라유 스피너는 Claude Code 가 더 이상 안 그린다(제목은 일하든 말든 «✳ …» — 실측 2026-08-20·09-30).
 *   남은 신호는 훅 보고뿐인데 그건 이벤트가 나야 갱신되고 10분이면 만료된다(phase.ts PHASE_TTL_SEC).
 */
export type ScreenRun = "turn" | "background" | "stopped";

//  ⚠ 화면 사실(TermUi)의 정의는 잎 모듈 term-ui.ts 에 있다 — 어댑터들이 그 값을 쓰는데 여기서 정의하면 순환이 된다.
//   쓰는 쪽은 종전대로 adapter.js 한 곳만 보면 되도록 다시 내보낸다.
export { TERM_UI_UNKNOWN, termUiWire, askOnScreen, type TermUi, type TermUiWire, type AskRule } from "./term-ui.js";

export interface HarnessSessionAdapter {
  key: string;
  label: string;
  roots(homes: string[], owner: string): string[];
  filePattern: RegExp;
  pathFor: ((root: string, ctx: { cwd: string; convId: string }) => string | null) | null;
  /** 이 문자열이 **이 하네스의 대화 id 로 그럴듯한가**(#1719 후속). 훅 보고를 받는 쪽이 쓴다 — 세션 안에서 도는
   *  무엇이든 그 경로를 칠 수 있고 저장이 last-write-wins 라, 규약에 안 맞는 값 하나가 정본을 지운다(실측: 테스트가
   *  넣은 "s7" 이 살아 있는 세션 3개의 매핑을 덮었다). null = 규약을 모른다(판단 보류 — 종전대로 통과).
   *  ⚠ 읽기(pathFor·filePattern)는 느슨한 채로 둔다. 여기서 좁히는 건 **쓰기(보고)** 뿐이다. */
  convIdOk: ((id: string) => boolean) | null;
  parse: ((text: string, state: ParseState) => ParseResult) | null;
  answer: ((action: ChatAction) => ChatKey) | null;
  screen: ((tail: string[]) => ScreenState | null) | null;
  /** 화면이 말하는 실행 상태(#4502 — ScreenRun 머리말). tail 은 pane 하단의 빈 줄 뺀 줄들. */
  run: ((tail: string[]) => ScreenRun | null) | null;
  /** 웹 터미널이 이 하네스를 다루는 화면 사실 (#4135 — TermUi 머리말). 모든 하네스가 답한다(모르면 미실측 값). */
  term: TermUi;
  /**
   * (#6302) 대화 파일 폴더의 **형제**를 알아보는 자 — 세션 타임라인이 «이 세션이 돌린 대화 전부» 를 이을 때(conv-chain) 쓴다.
   *  · idOf(name) 폴더 안 파일 이름 → 그 대화 id(이 하네스의 대화 파일 이름이 아니면 null). claude `<id>.jsonl` · codex `rollout-<시각>-<id>.jsonl`.
   *  · perCwd     그 폴더가 **작업 폴더 하나의 것**인가. 참일 때만 «이 작업 폴더를 이 박스만 쓴다» 가 «폴더의 대화가 다 이 박스의 것» 이 된다.
   *               claude 는 `<cwd 인코딩>/` 이라 참. codex 는 **날짜 칸**(`sessions/Y/M/D`)이라 거짓 — 그 칸엔 그날 그 홈의 모든 codex 대화
   *               (다른 프로젝트 세션 · 승인 검토 · 보조 에이전트 · codex exec · 비격리 홈이면 다른 구성원의 대화)가 함께 있다.
   *  null = 형제를 알아보지 못한다(대화마다 폴더가 따로라 형제가 없다 · 규약 미실측). 사슬은 기록된 대화(org_session_conv 의 경로)만 쓴다.
   *  ⚠ 종전엔 이 축이 없어 사슬이 파일 이름에서 확장자만 떼어 대화 id 로 읽었다 — codex 이름(`rollout-…-<id>`)은 기록된 id 와 안 맞아
   *   지난 대화가 빠졌고, 단독 작업 폴더면 날짜 칸의 **남의 대화가 전부** 이 세션 타임라인에 섞였다(배제 목록도 같은 꼴이라 못 걸렀다).
   */
  siblings: { idOf: (name: string) => string | null; perCwd: boolean } | null;
}



// opencode: 단일 파일 계약 미확인(플러그인 event 스트림 → 파일로 떨구는 작업 선행, [[opencode-harness-spec-1519]] ⑤축) —
//  parse·pathFor 는 명시적 null(있는 척 금지). codex 는 codex.ts(rollout 파서 실측, #1759).
const opencodeIo: HarnessSessionAdapter = {
  key: "opencode", label: "OpenCode",
  roots: () => [],
  filePattern: /\.jsonl$/,
  pathFor: null, convIdOk: null, parse: null, answer: null,
  // 실측 2026-08-18(box-yoon-3e231912): 작업 중엔 상태바에 "esc interrupt"(1차 Esc 후엔 "esc again to interrupt"),
  // 준비되면 그 자리가 cwd 로 바뀌고 "ctrl+p commands" 는 늘 있다 — 그래서 busy 를 먼저 보고 ready 를 본다.
  screen: (tail) => {
    const s = tail.join("\n");
    if (/esc (again to )?interrupt/i.test(s)) return "busy";
    if (/ctrl\+p commands/i.test(s)) return "ready";
    return null;
  },
  //  #4502 — 화면의 busy 가 곧 «턴이 돈다» 다(esc interrupt) — 맨 아래 몇 줄만(screen-run.ts). 백그라운드 표시는 미실측.
  run: (tail) => turnFromScreen(opencodeIo.screen, tail),
  term: TERM_UI_UNKNOWN,   // 화면 사실 미실측(#4135) — 선택지·붙여넣기·대화상자를 아직 눈으로 안 봤다
  siblings: null,          // 대화 파일 규약 미확인(위 머리말) — 폴더 형제를 모른다
};
// 셸 세션 — AI 없음. 대화 파일도 승인도 없다.
const shellIo: HarnessSessionAdapter = {
  key: "shell", label: "셸", roots: () => [], filePattern: /$^/, pathFor: null, convIdOk: null, parse: null, answer: null, screen: null, run: null,
  //  셸엔 선택지도 부팅 대화상자도 없다 — 미실측이 아니라 **없음**이다(값이 같아도 이유가 다르다).
  //  #5332 — 단, 셸 pane 에선 무엇이든 돈다(손으로 띄운 claude 포함). ⌘C 다리와 «모드» 단추는 둘 다 **화면에서 본 것**으로만
  //   움직이므로(관측한 앱 드래그 선택 · 상태 줄 글) 종전대로 둔다 — 셸 세션에서 손으로 연 claude 의 복사가 끊기지 않게.
  term: { ...TERM_UI_UNKNOWN, copyBridge: true, permModes: true },
  siblings: null,
};

export const HARNESS_IO: readonly HarnessSessionAdapter[] = [claudeIo, codexIo, opencodeIo, antigravityIo, grokIo, cursorIo, shellIo];

/** 하네스 key → 어댑터. 모르는 key 는 null(호출자가 '못 읽는 하네스'로 다룬다 — claude 로 추측하지 않는다). */
export function harnessIo(key: string | null | undefined): HarnessSessionAdapter | null {
  const k = String(key || "").toLowerCase();
  return HARNESS_IO.find((a) => a.key === k) ?? null;
}

/** 화면이 버튼·안내를 정직하게 그리기 위한 능력 요약 — 세션 행(SessionInfo.chat)에 실린다. */
export interface ChatIoCaps { read: boolean; answer: boolean }
export function chatIoCaps(harnessKey: string | null | undefined): ChatIoCaps {
  const a = harnessIo(harnessKey);
  return { read: !!a?.parse, answer: !!a?.answer };
}

/** 세션 기록(중앙 캡처)을 화면으로 **읽을 수 있는** 하네스 — session-share 의 선택지가 여기서 파생된다(#1695 §3 '못 지킬 켜기 금지'). */
export const READABLE_HARNESSES: readonly string[] = HARNESS_IO.filter((a) => !!a.parse).map((a) => a.key);
