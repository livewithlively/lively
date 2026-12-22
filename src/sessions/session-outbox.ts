// 세션 아웃박스(#1719 #1753) — 프롬프트 전달을 fire-and-forget send-keys 에서 **큐 + 준비 판정 + 에코 확인**으로.
//
//  ── 왜 ──
//  send-keys 는 원래 ack 가 없는 통로다. 세션이 로그인·신뢰 대화상자에 멈춰 있으면 밀어 넣은 글자가 엉뚱한 화면에
//  흡수돼 **조용히 사라진다**(실측 2026-08-18: 홈에서 연 세션이 로그인 화면이었고, 로그인 후 새 대화로 열리며 그전에
//  보낸 프롬프트가 전부 유실 — 상민님 신고). 화면의 낙관 렌더는 새로고침에 사라져 복구 진입점조차 없었다.
//
//  ── 무엇 ──
//  · 보내기 = **큐에 넣고 끝**(org_session_outbox). 전달은 박스별 배달자가 세션당 seq 순서로 직렬.
//  · 배달자: ⓐ 준비 판정 — firstPromptStep(입력창 표식·신뢰 대화상자, session-first-prompt.ts 의 순수 함수 재사용)
//           ⓑ send-keys ⓒ **에코 확인** — 트랜스크립트(대화 파일)에 그 user 메시지가 나타나야 delivered.
//    '보냄상태'의 정본은 트랜스크립트 에코다 — send-keys 성공은 "tmux 가 받았다"일 뿐 "하네스가 받았다"가 아니다.
//  · 로그인 세션: 큐가 들고 있다가(NOT_READY_TTL 안) 입력창이 뜨면 자동 배달 — "로그인하면 다 날아감"이 없어진다.
//
//  ── 지키는 것 ──
//  · **재전송으로 중복을 만들지 않는다**: 준비 확인 후 보냈는데 에코만 못 봤으면(파일을 못 읽는 격리 홈 등) 'sent'
//    (미확인)로 끝낸다 — 다시 보내면 같은 지시가 두 번 간다. 재시도는 **보내기 전 단계**(준비 안 됨)에서만.
//  · 실패는 조용히 삼키지 않는다 — failed 행이 사유와 함께 남고, 화면이 그 자리에서 재시도·삭제를 준다.
//  · 노드(멤버 PC) 세션은 이 큐를 안 탄다(파일·tmux 가 그 컴퓨터에 있다) — 종전 릴레이 경로 그대로(후속).
//  · **전송수단은 하네스 모드가 정한다**(#2169) — codex app-server 세션의 pane 은 **codex TUI 가 아니다**
//    (#2055: TUI 와 app-server 가 같은 대화를 동시에 쥘 수 없어 pane 을 셸로 둔다). 거기에 글자를 넣으면
//    사람의 지시가 **셸에 타이핑된다**(실측 2026-08-26, 사용자 신고 "첫 프롬프트도 씹히고" — sessions.ts).
//    큐·재시도·화면은 그대로 쓰고 **나르는 수단만** 프로토콜로 바꾼다.
//
//  ── #2154 매니지드 첫 지시 유실 ──
//  실측 2026-08-27(상민님): 홈 컴포저로 세션을 열고 첫 지시만 준 뒤 자리를 비웠는데, 6시간 뒤 대화가 0개였다.
//   아웃박스 40건을 세어 보니 delivered 24 · echo-unreadable 5 · session-gone 6 · not-ready 4 · 채널없음 1.
//   두 갈래가 근본이었다:
//   ① **에코를 게이트웨이 로컬 fs 로 확인했다.** 매니지드(중앙 게이트웨이 1개)에서 대화 파일은 노드의 멤버 홈에
//      있어 늘 못 읽는다 → 실제로는 배달됐는데 `sent/echo-unreadable`(거짓 실패 상태). 복원의 정밀재개가 같은
//      이유로 죽어 있던 것(#1437 ②)과 **같은 클래스**다. → 대화창·복원과 **같은 관문**(transcriptFsFor)으로 읽는다.
//   ② **'세션에 못 닿음'을 '세션이 죽었다'로 단정했다.** waitReady 는 tmux 호출이 던지기만 하면 gone 을 돌려줬고,
//      배달자는 그 세션의 대기분을 **전부 failed** 로 버렸다. 노드 채널이 순간 비어 503 한 번이면(파킹 소켓 좀비)
//      첫 지시가 사라진다. → gone 은 #835 **확답**일 때만이고, 확답이어도 복원 가능한 세션이면 큐가 들고 있는다.
//   교훈은 #2120~#2122 와 같다: **판정 함수의 정확성과 그 함수가 불리는 조건은 별개의 결함 축이다.**
//
//  관련: session-first-prompt.ts(준비 판정의 원조 — 홈 첫 지시도 이제 이 큐를 탄다) · harness-io/locate.ts(에코 확인의
//  파일 찾기) · terminal/routes.ts(웹 보내기 → enqueue · 복원의 큐 승계) · web/session-chat.ts(대기·실패 상태 렌더) ·
//  outbox-exec.ts(한 걸음 — 보기·누르기·치기 — 을 어디서 실행하나: 그 세션의 호스트 또는 게이트웨이, #3773).
import { gatewayCapability } from "./gateway-capabilities.js";
import path from "node:path";
import { itemsPool } from "../db/client.js";
import { firstPromptStep, acceptTrustDialog, dismissUpdatePrompt, UPDATE_ESC_MAX } from "../terminal/session-first-prompt.js";   // #3949 — 신뢰 대화상자는 읽고 누른다(첫 지시와 같은 함수) · #4135 후속 — codex 업데이트 창은 Escape
import { codexChatMode, CODEX_STAMP_UNREAD } from "../terminal/codex-chat-mode.js";
import { confirmRuntimeSwitch } from "../terminal/runtime-switch-confirm.js";   // #4772 — 전환 확인창을 눌러 준다
import { harnessIo } from "../terminal/harness-io/adapter.js";
import { codexComposerState, CODEX_DRAFT_REFUSAL, CODEX_NOT_READY_REFUSAL } from "../terminal/harness-io/codex.js";   // #5332 — codex 설정 명령은 빈 입력칸에만
import { locateTranscript, ownerHomes } from "../terminal/harness-io/locate.js";
import { localTranscriptFs, transcriptFsFor, type TranscriptFs } from "../terminal/harness-io/transcript-fs.js";
import { sessionOsUser } from "../terminal/profiles.js";
import { getSessionState, type SessionState } from "./session-state.js";
import { outboxExecFor, type OutboxExec } from "./outbox-exec.js";   // #3773 — 한 걸음의 실행 자리(세션 호스트 또는 게이트웨이)
import { oneLineOf, pastesFor } from "../terminal/send-keys.js";     // #4818 — 친 한 줄의 정본 · 붙여넣기로 싣는 하네스
import { submitGuard, SUBMIT_PEEK_LINES, type InputHold } from "../terminal/submit-check.js";   // #4818 — Enter 뒤 입력칸에 우리 글이 남았나(화면)
import { logger } from "../log.js";
import { emitSessionEvent, sessionListenerCount } from "../terminal/harness-io/runtime-bus.js";   // #4794 — «다 쳤다» 를 세션 상태 통로로 알린다
import { outboxSettledMeasure, outboxErrorCode, ANSWER_HEAD_CHARS, type OutboxSettledMeasure, type OutboxSettledRow } from "./outbox-measure.js";   // #4697 T7 — 배달 결말 측정 한 줄
import { currentTenant } from "../org/tenant-context.js";   // #4697 — 측정 줄의 워크스페이스(이 모듈과 함께 노드 번들의 알려진 부채 — 새 모듈 유입 없음)
//  #4851 — 에코 판정 한 벌(늦은 에코·화면과 같은 규칙). 순수 판정 + 줄 맞춤 훑기뿐이라 노드 번들 승인 목록에 올렸다(기록 찾기는 안 들인다).
import { alignedSource, echoComparable, findPromptInTranscript, looksLikeSlashCommand, ECHO_HEAD_CHARS, ECHO_SKEW_MS, type EchoMemo, type EchoWindow } from "./outbox-echo-scan.js";
import { healTinyWindow, WINDOW_HEAL_SETTLE_MS } from "../terminal/window-heal.js";

export type OutboxStatus = "queued" | "sending" | "delivered" | "sent" | "failed";
/** prompt=사람이 보낸 말(대화창 말풍선) · control=설정 슬래시 명령(모델·추론강도 바꾸기, #1758 — 말풍선 아님·에코 없음). */
export type OutboxKind = "prompt" | "control";
export interface OutboxRow {
  id: number; session_id: string; seq: number; text: string; status: OutboxStatus; kind: OutboxKind;
  attempts: number; trust_ok: boolean; last_error: string | null;
  created_at: string; updated_at: string; delivered_at: string | null;
  /** #3689 — 못 닿기 시작한 시각(ISO). 닿고 있거나(not-ready 는 세션이 살아 있다) 한 번도 안 막혔으면 null. */
  stalled_since: string | null;
}

// ── 정책(순수 — 테스트가 표로 못박는다) ──────────────────────────────────────────
/** 준비(입력창)를 이 한 번의 시도에서 얼마나 기다리나. 로그인은 분 단위라 한 번에 다 기다리지 않고 짧게 보고 물러난다. */
export const READY_WINDOW_MS = 20_000;
/** 준비 안 됨 재시도 간격 — 시도 횟수에 따라 완만히 늘린다(로그인 화면을 10초마다 두드릴 이유가 없다). */
export function retryDelayMs(attempts: number): number { return Math.min(10_000 + attempts * 5_000, 30_000); }
/** 이 시간까지 입력창이 안 뜨면 포기(failed not-ready) — 로그인·오류 화면에 영영 멈춘 세션.
 *  ⚠ 30분이었다(#2154 로 상향). 큐가 들고 있는 목적이 바로 **사람이 로그인하고 돌아올 때까지**인데(파일 머리말
 *   "로그인하면 다 날아감이 없어진다"), 30분은 그 사람이 돌아오기 전에 지시를 버리는 길이였다.
 *   실측 2026-08-27 의 not-ready 4건은 전부 codex 세션 — app-server 를 못 열어(로그인 전) 아웃박스로 내려온
 *   첫 지시들이고, 로그인 뒤에야 입력창이 뜬다. 그 4건은 30분에 잘렸다.
 *   기다리는 비용은 30초에 한 번 tmux 폴 하나뿐이고, 화면은 60초부터 '터미널 열기'로 사람을 부른다. */
export const NOT_READY_TTL_MS = 2 * 60 * 60_000;
/** 세션에 **닿지 못하는** 동안 큐가 지시를 들고 있는 상한(#2154 ②) — 노드 재기동·복원 대기가 여기 걸린다.
 *  하루를 넘기면 그 세션은 사람이 잊은 것으로 본다(그때는 failed 로 남겨 화면이 재시도·삭제를 준다). */
export const UNREACHABLE_TTL_MS = 24 * 60 * 60_000;
/** 보낸 뒤 에코(트랜스크립트 등장)를 기다리는 첫 창. 바쁘지 않은 하네스가 받았다면 user 줄은 수 초 안에 적힌다. */
export const ECHO_WINDOW_MS = 15_000;
/**
 * 첫 창에서 못 봤을 때(claude — 창 끝 «미제출 방어 Enter» 뒤) 더 기다리는 늦은 창(#4851).
 *  ⚠ 종전엔 15초(합 30초)였다. Claude Code 는 사람 말을 **UserPromptSubmit 훅이 다 끝난 뒤에야** 기록에 적는다(#4819 실측: 훅 22.5초 →
 *   줄이 창 마감 2초 뒤에 적혀 «미확인» · 회수 뒤 다시 열면 경고가 또 보였다). 훅의 기본 시한은 60초이고(우리 훅엔 따로 시한이 없다),
 *   창 끝에 누른 Enter 로 제출됐으면 그때부터 훅이 다시 돈다 — 그래서 늦은 창은 그 60초를 덮는다.
 *  비용: 그 세션의 다음 말이 이 행의 결말을 기다린다(세션당 직렬). 길어지는 것은 **에코가 정말 안 오는 판**뿐이다 — 오면 그 자리에서 끝난다.
 */
export const ECHO_LATE_WINDOW_MS = 60_000;
/** 에코를 찾을 때 처음 거슬러 읽는 창(꼬리) — 중계에선 이 바이트가 그대로 네트워크를 탄다(작게 유지할 이유). 그 뒤엔 자란 만큼만 읽는다. */
export const ECHO_TAIL_BYTES = 256 * 1024;
/** 한 번의 확인에서 읽는 상한(실제로 읽은 바이트) — 폴 사이에 기록이 이보다 많이 자라면 나머지는 다음 폴이 잇는다. */
export const ECHO_SCAN_BYTES = 4 * 1024 * 1024;
/** 에코 폴 간격 — 로컬은 파일 한 번 읽기라 촘촘히, **중계는 폴마다 원격 프로세스 왕복**이라 성기게(#2154 ①).
 *  창(ECHO_WINDOW_MS)은 같으니 중계에서도 확인 기회가 여러 번 있고, 자라지 않은 파일은 아예 안 읽는다(아래 waitEcho). */
export const ECHO_POLL_LOCAL_MS = 700;
export const ECHO_POLL_RELAY_MS = 2_000;
/** #5835 — 에코를 기다리는 동안 «사람이 취소했나»(행이 아직 있나)를 묻는 최소 간격. PK 조회 하나다. */
export const CANCEL_ASK_MS = 1_000;

/** 준비 판정의 결말(#2154 ②) — 종전엔 gone 하나가 '확답으로 죽음'과 '못 닿음'을 겸했다. 그게 유실의 통로였다. */
export type ReadyVerdict = "ready" | "not-ready" | "gone" | "unknown";

/**
 * 배달을 못 한 이 순간, 지시를 **버릴 것인가 들고 있을 것인가**(순수 — 표가 못박는다, #2154 ②).
 *
 *  · unknown(못 닿음: 노드 채널 503·중계 타임아웃·tmux 무응답) — 세션의 생사를 **모른다**. 버리면 살아 있는
 *    세션의 첫 지시를 순간 장애 하나로 잃는다. 상한(UNREACHABLE_TTL)까지 들고 있는다.
 *  · gone + 복원 가능 — tmux 는 확답으로 없다지만 desired-state 가 남아 '이어서 열기'가 가능하다. 그 복원이
 *    큐를 승계하므로(routes.ts), 들고 있으면 되살아난 세션에서 그대로 실행된다.
 *  · gone + 복원 불가 — 되살릴 자리가 없다. 종전대로 failed(화면이 사유와 함께 보여준다).
 *  · not-ready(입력창이 안 뜬다: 로그인·오류 화면) — 세션은 살아 있다. NOT_READY_TTL 까지 기다린다.
 */
export function stallAction(
  verdict: Exclude<ReadyVerdict, "ready">,
  o: { ageMs: number; restorable: boolean },
): { action: "requeue" | "fail"; reason: string } {
  if (verdict === "not-ready") return { action: o.ageMs >= NOT_READY_TTL_MS ? "fail" : "requeue", reason: "not-ready" };
  if (verdict === "gone" && !o.restorable) return { action: "fail", reason: "session-gone" };
  const reason = verdict === "gone" ? "session-gone-restorable" : "unreachable";
  return { action: o.ageMs >= UNREACHABLE_TTL_MS ? "fail" : "requeue", reason };
}

/**
 * 이 세션의 지시를 **무엇으로 나르나**(순수 — 표가 못박는다, #2169).
 *
 *  · `send-keys` — 화면에 글자를 넣고 트랜스크립트 에코로 확인한다(ack 없는 통로의 우회).
 *  · `codex-chat` — codex app-server 의 pane 은 **codex TUI 가 아니다**(#2055). 거기 넣은 글자는 그 대화에
 *    도달하지 못한다 — 프로토콜로 보내고 성공·실패를 **값으로** 받는다(에코 확인 불필요).
 *
 *  종전엔 수단이 하나뿐이라, app-server 폴백으로 큐에 들어온 지시가 **닿을 수 없는 곳으로 갔다.**
 */
export type DeliveryTransport = "send-keys" | "codex-chat";
/**
 * @param stamp 그 세션의 모드 표식(@box_runtime 원시값) — #4135. **반드시 넘긴다.**
 *  안 넘기면 배포 기본으로 추측하게 되고, 기본을 뒤집는 순간 이미 떠 있는 app-server 세션(pane=셸)의 지시가
 *  send-keys 로 나가 **사람의 프롬프트가 셸 명령으로 실행된다**(#3982 — 이 함수가 생긴 이유의 반대편 사고).
 */
export function deliveryTransport(harness: string, stamp?: string, env: NodeJS.ProcessEnv = process.env): DeliveryTransport {
  return codexChatMode({ harness, stamp }, env) === "app-server" ? "codex-chat" : "send-keys";
}

/** 그 세션의 모드 표식을 읽는다(#4135). 못 읽으면 undefined — codex 축이 «표식 없음» 규칙으로 읽는다. */
async function sessionRuntimeStampSafe(sessionId: string): Promise<string | undefined> {
  //  #5332 — 못 읽었으면(세션 없음·중계 끊김) app-server 로 짐작하지 않는다(codex-chat-mode CODEX_STAMP_UNREAD 머리말) —
  //   아래 send-keys 갈래는 화면이 준비됐을 때만 친다. 안 적혔을 때(표식 이전 세션)만 undefined 다.
  const { getOptStrict } = await import("../terminal/tmux-exec.js");
  try {
    const v = String((await getOptStrict(sessionId, "@box_runtime")) || "").trim();
    return v || undefined;
  } catch { return CODEX_STAMP_UNREAD; }
}

/** 못 닿는 동안의 재시도 간격 — 입력창 대기(초 단위)와 달리 **분 단위** 사건이다(노드 재기동·사람의 복원). */
export function unreachableDelayMs(attempts: number): number { return Math.min(30_000 * (attempts + 1), 5 * 60_000); }

/**
 * 다시 큐에 넣을 때의 `stalled_since`(순수, #3689) — «언제부터 못 닿고 있나».
 *  · unreachable · session-gone-restorable(세션에 닿지 못해 들고 있는 두 경우) → 처음 막힌 시각을 **유지**, 없으면 지금.
 *  · not-ready(세션은 살아 있고 입력창만 안 뜬다) → null. 닿는 상태다 — 못 닿는 시계를 돌리지 않는다.
 *  왜 따로 있나: `updated_at` 은 재시도마다 갱신돼 «마지막 시도» 지 «언제부터» 가 아니다. 화면(session-chat.ts)이 이 값으로
 *   «N분째 못 닿고 있어요 — 이 세션은 복원이 필요할 수 있어요 [이어서 열기]» 를 낸다. 종전엔 그 상태를 UNREACHABLE_TTL(24시간)
 *   내내 «닿는 대로 들어갑니다» 로만 들고 있었다(#3675 §5 — 사람은 «응답이 없다» 로 겪는다).
 */
export function stalledSinceNext(prev: string | null | undefined, reason: string, nowIso: string): string | null {
  if (reason !== "unreachable" && reason !== "session-gone-restorable") return null;
  return prev || nowIso;
}

//  tmux 호출이 던졌을 때 «죽었나·못 닿나»(#2154 ②) — 그 판정을 쓰는 곳이 게이트웨이가 직접 치는 칸뿐이라 실행 자리로 옮겼다(#3773).
//   표 시험(session-outbox.test)이 이 이름으로 부르므로 여기서 다시 내보낸다.
export { readyVerdictOnError } from "./outbox-exec.js";

//  같은 말 판정의 머리 길이 — 판정 한 벌(outbox-echo-scan)의 값을 그대로 낸다(«다 쳤다» 알림 머리 typedHead 와 화면 계약 시험이 이 이름으로 읽는다).
//   ⚠ #4851 — 종전 에코 확인은 이 머리를 JSON 으로 이스케이프한 «바늘» 이 기록 꼬리 256KB 에 **글자로 있기만 하면** «전달됨» 이었다(echoNeedle ·
//    tailContains). 보내기 전에 있던 같은 말·last-prompt 줄·AI 답 속 같은 글에 곧바로 걸렸다 — 이제 «친 뒤에 적힌 사람 말 줄» 만 본다(waitEcho).
export { ECHO_HEAD_CHARS };
/** send-keys 가 실제로 넣는 한 줄(send-keys.ts 규약 ① — 줄을 가르는 글자는 공백으로). 에코도 이 형태로 찾아야 한다 — 그래서 같은 함수다. */
export const flatOneLine = (text: string): string => oneLineOf(text);

/**
 * 한 행의 에코 확인 상태(#4851) — 치기 **직전**에 만들어 그 행의 창들(첫 창 · 늦은 창)이 함께 쓴다.
 *  · typedAt — 친 때(게이트웨이 시계). 이 행의 짝은 이보다 (시계 차 ECHO_SKEW_MS 를 빼고) 앞에 제출될 수 없다 — 그 앞의 같은 말은
 *    같은 지시를 전에 보낸 것이다(«진행해» 처럼 짧고 자주 쓰는 말이 종전 확인에서 곧바로 «전달됨» 이 된 자리).
 *  · memo — 그 기록을 어디까지 읽었나. 다음 폴·다음 창은 자란 만큼만 읽는다(중계에선 이 읽기가 네트워크를 탄다).
 */
export interface EchoWatch { typedAt: number; memo: EchoMemo | null }
export const echoWatch = (typedAt: number): EchoWatch => ({ typedAt, memo: null });
/** (순수) 친 직후 판정의 증거 창 — 하한만 있다. 기다리는 동안 적힌 사람 말 줄이 곧 그 말의 짝이다(늦은 에코의 «제때» 상한은 마감 뒤의 일). */
export function typedEchoWindow(watch: Pick<EchoWatch, "typedAt">): EchoWindow {
  return { notBefore: watch.typedAt - ECHO_SKEW_MS, userNotAfter: Infinity, queuedNotAfter: Infinity };
}

/** #4794 «다 쳤다» 알림의 머리 — 편 뒤(echoComparable) 앞 ECHO_HEAD_CHARS 자. 화면은 기다리던 말의 머리를 **같은 함수**
 *  (web/lib/outbox-echo.ts promptHead)로 만들어 글자 그대로 견준다 — 같은 말 판정(samePrompt)과 같은 펴기·같은 길이다.
 *  ⚠ 두 함수가 갈리면 긴 말이 안 맞아 넘김이 유예(8초)로 밀린다 — 계약 시험 scripts/outbox-typed-contract.test.mjs 가 맞춘다.
 *   #4852 — 공백만 접던 서버와 보이지 않는 글자까지 지우는 화면이 그렇게 갈렸다(격리 리뷰 — 계약 시험 C1 «보이지 않는 글자»). */
export const typedHead = (text: string): string => echoComparable(text).slice(0, ECHO_HEAD_CHARS);

/** #4794 아웃박스가 사람의 말을 다 치고 Enter 까지 눌렀다 — 세션 상태 통로로 알린다(화면이 터미널로 넘기는 신호).
 *  듣는 쪽 수를 남긴다 — 그 신호가 운영에서 실제로 닿았는지(아무도 안 들었으면 화면은 에코·유예로 넘겼다)를 여기서 읽는다. */
export function emitTypedNotice(sessionId: string, row: Pick<OutboxRow, "id" | "text">): void {
  const listeners = sessionListenerCount(sessionId);
  emitSessionEvent(sessionId, { t: "outbox.typed", id: row.id, head: typedHead(row.text) });
  logger.info({ sessionId, outboxId: row.id, listeners }, "outbox: 다 쳤다 알림");
}

// ── 저장 ────────────────────────────────────────────────────────────────────────
export async function enqueuePrompt(sessionId: string, text: string, opts?: { trustOk?: boolean; kind?: OutboxKind }): Promise<{ id: number; seq: number }> {
  const r = await itemsPool.query(
    `INSERT INTO org_session_outbox(session_id, seq, text, trust_ok, kind)
     VALUES($1, COALESCE((SELECT MAX(seq) FROM org_session_outbox WHERE session_id=$1), 0) + 1, $2, $3, $4)
     RETURNING id, seq`,
    [sessionId, text, !!opts?.trustOk, opts?.kind ?? "prompt"]);
  kickOutbox(sessionId);
  return { id: Number(r.rows[0].id), seq: Number(r.rows[0].seq) };
}

/** 화면용 — 아직 끝나지 않은 것(queued·sending·failed)만. delivered/sent 는 트랜스크립트가 이미 보여준다.
 *  control(설정 명령)은 뺀다 — 대화창은 **사람이 보낸 말**의 큐이고, 거기 `/model opus` 가 말풍선으로 뜨면
 *  사람이 그렇게 말한 것처럼 보인다. 그 결말은 부른 쪽(POST …/runtime)이 waitOutboxSettled 로 그 자리에서 본다. */
// 화면용 — 미완(queued·sending·failed) + **에코 미확인**(sent·echo-unconfirmed). 후자를 숨기면 "보낸 걸로 떠서 영영
//  대답을 못 받는" 거짓 화면이 된다(antigravity 인증 거부 실측 2026-08-18) — 재시도·지우기를 사람 손에 준다.
//  (echo-unreadable 은 파일을 못 읽는 자리의 정상적 '모름' — 표시하지 않는다.)
//  ⚠ #4819 — 그 «미확인» 은 15초 창의 판정일 뿐이다(Claude Code 는 UserPromptSubmit 훅이 끝난 뒤에야 사람 말을 적는다). 화면은 이 함수가
//   아니라 outbox-late-echo.listOutboxReconciled 로 읽는다 — 기록에 이미 있는 말은 거기서 'delivered·echo-late' 로 바로잡혀 빠진다.
export async function listOutbox(sessionId: string): Promise<OutboxRow[]> {
  const r = await itemsPool.query(
    `SELECT * FROM org_session_outbox WHERE session_id=$1 AND kind='prompt' AND
       (status IN ('queued','sending','failed') OR (status='sent' AND last_error='echo-unconfirmed')) ORDER BY seq`,
    [sessionId]);
  const rows = r.rows.map(rowToOutbox);
  // **덜 끝난 게 보이면** 배달자를 한 번 깨운다(#2244). 매니지드에는 전역 스윕이 없어(recoverStaleSending 머리말)
  //  재기동 뒤 큐가 스스로 되살아나지 못한다 — 사람이 그 대기분을 보고 있는 이 순간이 남은 유일한 자리다.
  //  이 호출은 **요청 안**이라 테넌트 컨텍스트도 있다.
  //  ⚠ 조건 없이 부르면 안 된다: 화면이 이 엔드포인트를 **3초마다** 친다(web/session-chat.ts). 아무것도
  //   안 걸렸을 때도 매번 배달 루프가 떠 UPDATE+SELECT 를 헛돌린다. 위 결과에 이미 답이 있으므로 그걸 본다.
  //  ⓘ 여기 안 걸리는 것: kind='control'(부른 쪽이 waitOutboxSettled 로 그 자리에서 기다린다)과
  //   **대화창을 아무도 안 연 세션**. 후자는 이 축으로는 안 살아난다 — 그건 housekeeping 머리말이 말한 '별도 러너'의 몫이다.
  if (rows.some((x) => x.status === "queued" || x.status === "sending")) kickOutbox(sessionId);
  return rows;
}

/**
 * 이 행들이 **끝날 때까지** 잠깐 기다린다(부른 쪽이 그 자리에서 결말을 말할 수 있게, #1758 모델 바꾸기).
 *  settled=전부 큐를 떠났다(sent·delivered) · failed=사유(하나라도 실패) · 시간 안에 안 끝나면 settled=false
 *  (실패가 아니다 — 로그인 화면에 멈춘 세션은 큐가 들고 있다가 입력창이 뜨면 넣는다).
 */
export async function waitOutboxSettled(ids: number[], maxMs: number): Promise<{ settled: boolean; failed: string | null }> {
  if (!ids.length) return { settled: true, failed: null };
  const t0 = Date.now();
  for (;;) {
    const r = await itemsPool.query(
      `SELECT status, last_error FROM org_session_outbox WHERE id = ANY($1::bigint[])`, [ids]);
    const rows = r.rows as Array<{ status: string; last_error: string | null }>;
    const bad = rows.find((x) => x.status === "failed");
    if (bad) return { settled: true, failed: bad.last_error || "알 수 없는 이유" };
    if (rows.every((x) => x.status === "sent" || x.status === "delivered")) return { settled: true, failed: null };
    if (Date.now() - t0 >= maxMs) return { settled: false, failed: null };
    await sleep(300);
  }
}

export async function retryOutbox(sessionId: string, id: number): Promise<boolean> {
  const r = await itemsPool.query(
    `UPDATE org_session_outbox SET status='queued', attempts=0, last_error=NULL, created_at=now(), updated_at=now(), stalled_since=NULL
     WHERE session_id=$1 AND id=$2 AND (status='failed' OR (status='sent' AND last_error='echo-unconfirmed'))`,
    [sessionId, id]);
  if ((r.rowCount ?? 0) > 0) { kickOutbox(sessionId); return true; }
  return false;
}

/**
 * 복원 승계(#2154 ②) — 옛 세션의 **아직 배달 안 된** 지시를 새 세션 id 로 옮긴다.
 *
 *  왜 필요한가: 복원은 새 id 로 세션을 다시 만든다. 큐의 라우팅 키는 session_id 라, 옮기지 않으면 '보존한' 지시가
 *   죽은 id 에 묶여 **영영 못 나간다** — 그러면 stallAction 의 '복원 가능하면 들고 있는다'가 말만 남는다.
 *   #2122 의 대화 매핑 승계와 같은 자리·같은 이유(옛 행이 유일한 사본이다).
 *
 *  · 옮기는 것: queued·sending·failed = **하네스가 받았다는 증거가 없는** 것들. seq 는 새 세션 뒤에 이어 붙인다.
 *  · 안 옮기는 것: delivered·sent — 이미 갔거나 갔을 수 있다. 옮겨서 다시 넣으면 **같은 지시가 두 번** 실행된다
 *    (이 파일 머리말의 '재전송으로 중복을 만들지 않는다').
 *  · 상태는 **보존한다**: queued 는 queued(배달자가 곧 집는다), failed 는 failed(사람이 화면에서 재시도·삭제를
 *    고른다 — 사람이 이미 결말을 본 것을 복원이 몰래 실행하지 않는다). sending 은 죽은 배달자의 잔재라 queued 로.
 *  반환 = 옮긴 행 수.
 */
export async function carryOutbox(oldId: string, newId: string): Promise<number> {
  const r = await itemsPool.query(
    `UPDATE org_session_outbox o
        SET session_id = $2,
            seq = COALESCE((SELECT MAX(seq) FROM org_session_outbox WHERE session_id=$2), 0) + o.seq,
            status = CASE WHEN o.status='sending' THEN 'queued' ELSE o.status END,
            updated_at = now()
      WHERE o.session_id = $1 AND o.status IN ('queued','sending','failed')`,
    [oldId, newId]);
  const moved = r.rowCount ?? 0;
  if (moved) kickOutbox(newId);
  return moved;
}

/**
 * 늦은 에코(#4819) — 15초 창이 «못 봤다» 고 마감한 행을, 기록에서 그 말을 찾은 뒤 'delivered·echo-late' 로 바로잡는다.
 *  찾는 일은 outbox-late-echo.ts 가 한다(대화 파일 찾기가 그쪽에 있다 — 이 모듈은 노드 번들의 알려진 부채라 그 무게를 들이지 않는다).
 *  조건부 UPDATE — 그새 사람이 [다시 보내기](queued)·[지우기]를 골랐으면 건드리지 않는다.
 *  delivered_at 은 기록에 적힌 그 줄의 시각(하네스가 받은 때)이고, 못 읽으면 지금이다.
 */
export async function settleLateEcho(sessionId: string, id: number, echoedAt: string | null): Promise<boolean> {
  const r = await itemsPool.query(
    `UPDATE org_session_outbox SET status='delivered', last_error='echo-late', updated_at=now(),
       delivered_at=COALESCE($3::timestamptz, now())
     WHERE session_id=$1 AND id=$2 AND kind='prompt'
       AND ((status='sent' AND last_error='echo-unconfirmed') OR (status='failed' AND last_error='send: host-unknown'))`,
    [sessionId, id, echoedAt]);
  return (r.rowCount ?? 0) > 0;
}

export async function discardOutbox(sessionId: string, id: number): Promise<boolean> {
  const r = await itemsPool.query(
    `DELETE FROM org_session_outbox WHERE session_id=$1 AND id=$2 AND (status IN ('queued','failed') OR (status='sent' AND last_error='echo-unconfirmed'))`,
    [sessionId, id]);
  return (r.rowCount ?? 0) > 0;
}

// ── 사람의 취소(#5835) ───────────────────────────────────────────────────────────
//  신고(상민님 2026-11-30): 대화창에서 보낸 말을 Esc 로 거두려 해도 «잘 안 먹고», 터미널로 넘어간 뒤 Esc 를 누르면 «다시 자동 send 가 돼서
//   Esc 를 3~4번 눌러야 멈춘다». 종전엔 [지우기](discardOutbox)가 대기(queued)·끝난 행만 지웠다 — 배달자가 이미 집은 행(sending: 입력창을
//   기다리는 중 · 치는 중 · 에코를 기다리며 입력칸을 지키는 중)은 사람이 멈출 길이 없었고, 화면의 Esc 는 pane 에 Escape 키 하나만 보냈다.
//  규칙: **사람이 명시로 취소한 지시는 그 뒤로 아무것도 더 하지 않는다.** 취소 = 그 행을 지운다(queued·sending). 배달자는 ① 치기 직전
//   ② Enter 를 더 누르기 직전 ③ 에코를 기다리는 박자마다 «내 행이 아직 있나» 를 보고, 없으면 그 자리에서 손을 뗀다(rowCancelled).
//   이미 친 글·이미 제출된 턴을 되돌리지는 않는다 — 그건 부른 쪽이 Escape 를 보낸다(화면의 멈춤 · 사람이 터미널에서 누른 Esc).
//  typedRows — 이 프로세스의 배달자가 **치기를 시작한** 행(글이 입력칸에 닿았을 수 있다). 취소한 쪽이 «돌려줄 글인가 · Escape 가 필요한가» 를
//   이걸로 가른다. 메모리뿐이라 다른 프로세스(롤 교대 중)의 배달은 모른다 — 그때는 «안 쳤다» 로 답하고, 그 배달자는 다음 박자에 행이 없는 것을 보고 멈춘다.
const typedRows = new Set<number>();
export interface CancelledRow { id: number; text: string; typed: boolean }
/**
 * 이 세션의 아직 안 끝난 사람 말(queued·sending)을 취소한다 — 지운 행을 돌려준다.
 *  · ids — 그 행들만(화면이 자기가 그린 대기 말풍선만 거둔다). 없으면 그 세션의 전부.
 *  · typedOnly — **이미 치기 시작한 행만**. 터미널에서 누른 Esc 가 쓴다: 그 Esc 는 입력칸의 글·방금 제출된 턴을 향한 것이다 —
 *    아직 입력창을 기다리는 지시(로그인 화면에서 메뉴를 닫으려 누른 Esc)까지 지우면 사람의 말을 잃는다.
 *  control(설정 명령)은 건드리지 않는다 — 부른 쪽(POST …/runtime)이 그 결말을 기다린다.
 */
export async function cancelOutbox(sessionId: string, opts: { ids?: number[]; typedOnly?: boolean } = {}): Promise<CancelledRow[]> {
  let ids = opts.ids?.filter((n) => Number.isFinite(n) && n > 0) ?? null;
  if (opts.typedOnly) ids = (ids ?? [...typedRows]).filter((n) => typedRows.has(n));
  if (ids && !ids.length) return [];
  const r = await itemsPool.query(
    `DELETE FROM org_session_outbox
      WHERE session_id=$1 AND kind='prompt' AND status IN ('queued','sending') AND ($2::bigint[] IS NULL OR id = ANY($2::bigint[]))
      RETURNING id, text`,
    [sessionId, ids]);
  const rows = (r.rows as Array<{ id: unknown; text: unknown }>).map((x) => ({ id: Number(x.id), text: String(x.text ?? ""), typed: typedRows.has(Number(x.id)) }));
  if (rows.length) logger.info({ sessionId, rows: rows.map((x) => ({ id: x.id, typed: x.typed })), typedOnly: !!opts.typedOnly }, "outbox: 사람이 취소했다(#5835)");
  return rows;
}
/** 배달 중인 내 행이 사라졌나(사람이 취소했다 — cancelOutbox · [지우기]). 조회 실패는 «있다» 로 본다(모른다고 사람의 지시를 버리지 않는다). */
async function rowCancelled(id: number): Promise<boolean> {
  const r = await itemsPool.query(`SELECT 1 FROM org_session_outbox WHERE id=$1`, [id]);
  return (r.rowCount ?? 0) === 0;
}

function rowToOutbox(r: Record<string, any>): OutboxRow {
  return {
    id: Number(r.id), session_id: String(r.session_id), seq: Number(r.seq), text: String(r.text),
    status: r.status as OutboxStatus, kind: (r.kind === "control" ? "control" : "prompt") as OutboxKind,
    attempts: Number(r.attempts || 0), trust_ok: !!r.trust_ok,
    last_error: (r.last_error as string | null) ?? null,
    created_at: new Date(r.created_at).toISOString(), updated_at: new Date(r.updated_at).toISOString(),
    delivered_at: r.delivered_at ? new Date(r.delivered_at).toISOString() : null,
    stalled_since: r.stalled_since ? new Date(r.stalled_since).toISOString() : null,   // #3689
  };
}

// ── 배달자 — 세션당 한 루프(직렬·순서 보장). 인메모리 표식 + DB 상태(재기동은 resumeOutbox 가 잇는다). ──
const running = new Set<string>();
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function kickOutbox(sessionId: string): void {
  if (running.has(sessionId)) return;
  const t = retryTimers.get(sessionId);
  if (t) { clearTimeout(t); retryTimers.delete(sessionId); }
  running.add(sessionId);
  void deliverLoop(sessionId)
    .catch((e) => logger.warn({ err: e, sessionId }, "outbox: 배달 루프 오류(다음 kick 에서 재개)"))
    .finally(() => running.delete(sessionId));
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** #6174 — 줄어든 창 확인(tmux 왕복 하나)은 세션마다 이 간격에 한 번만 한다 — 말을 연달아 보낼 때 행마다 왕복을 더하지 않게. */
export const HEAL_CHECK_EVERY_MS = 30_000;
const healCheckedAt = new Map<string, number>();
/** (시험 seam) 이 세션의 줄어든 창 확인을 지금 할 차례인가 — 참이면 «지금 했다» 로 적는다(확인이 실패해도 간격 뒤에 다시 본다). 오래된 기록은 그때그때 버린다. */
export function healDue(sessionId: string, nowMs: number, seen: Map<string, number> = healCheckedAt): boolean {
  const key = `${currentTenant()?.id ?? ""}\u0000${sessionId}`;
  const last = seen.get(key);
  if (last !== undefined && nowMs - last < HEAL_CHECK_EVERY_MS) return false;
  if (seen.size > 2_000) for (const [k, at] of seen) if (nowMs - at >= HEAL_CHECK_EVERY_MS) seen.delete(k);
  seen.set(key, nowMs);
  return true;
}

async function deliverLoop(sessionId: string): Promise<void> {
  //  #6704 — 사람의 컴퓨터로 옮긴 세션의 말은 이쪽 tmux 에 넣을 수 없다. 여기서 «세션이 없다» 로 읽어 버리지 않고 그 컴퓨터로 보낸다.
  //   옮기는 사이면 그대로 둔다 — 도착하면 이동이 이 줄을 다시 깨운다.
  const tracked = gatewayCapability("trackedSession");
  const at = await tracked?.at(sessionId).catch(() => null);
  if (at === "moving") return;
  //  맡겨 두지 않은 세션(at 이 null)도 옮긴 적이 있으면 그 컴퓨터에 있다 — 옮기는 사이 쌓인 말을 그리로 전한다.
  const node = at ? at.node : await tracked?.movedTo(sessionId).catch(() => null);
  if (tracked && node) return tracked.deliver(sessionId, node);
  // 돌기 전에 **내 세션의** 죽은 잔재부터 되살린다(#2244) — 매니지드에는 전역 스윕이 없다(recoverStaleSending 머리말).
  //  실패는 삼킨다: 회수가 안 돼도 아래 queued 처리는 계속돼야 한다(회수는 보조 축이지 전제가 아니다).
  await recoverStaleSending(sessionId).catch((e) => logger.warn({ err: e, sessionId }, "outbox: 잔재 회수 실패(비치명)"));
  for (;;) {
    const q = await itemsPool.query(
      `SELECT * FROM org_session_outbox WHERE session_id=$1 AND status='queued' ORDER BY seq LIMIT 1`, [sessionId]);
    if (!q.rows[0]) return;
    const row = rowToOutbox(q.rows[0]);
    // ⚠ 조회 실패(DB 순간 장애)와 '행이 없다'를 구별한다 — 아래 복원 가능 판정이 그 차이로 갈린다(#2154 ②).
    let st: SessionState | undefined; let stateKnown = true;
    try { st = await getSessionState(sessionId); } catch { stateKnown = false; }
    const harness = st?.harness || "claude";
    //  '이어서 열기'가 가능한가 = desired-state 행이 남아 있고 좌표를 아는가(#2022 discovered 행은 되살릴 수 없다).
    //  모르면(DB 장애) **보존 쪽**으로 — 판정 불가를 이유로 사람의 지시를 버리지 않는다.
    const restorable = stateKnown ? !!st && !st.discovered : true;

    //  배달을 못 한 순간의 처분을 **한 자로** 재고 실행한다(#2154 ②) — 준비 판정에서 막힌 것이든, 글자를
    //   싣기 전에 못 닿은 것이든 같은 사실(아직 아무것도 안 갔다)이므로 같은 규칙이어야 한다.
    //   반환 true = 루프를 내려놓았다(타이머·전량실패로 끝냈다) · false = 이 행을 실패로 마감했으니 다음 행으로.
    const settleStall = async (verdict: Exclude<ReadyVerdict, "ready">): Promise<boolean> => {
      const { action, reason } = stallAction(verdict, { ageMs: Date.now() - Date.parse(row.created_at), restorable });
      if (action === "fail") {
        if (verdict === "gone" && !restorable) {
          // 확답으로 사라졌고 되살릴 자리도 없다 — 나이와 무관하게 같은 결말이니 대기분 전부 실패로(종전과 같다).
          //  ⚠ 나이로 갈리는 실패(TTL 초과)는 여기 오면 안 된다 — 아직 어린 뒷줄까지 같이 버리게 된다.
          const gone = await itemsPool.query(
            `UPDATE org_session_outbox SET status='failed', last_error=$2, updated_at=now()
             WHERE session_id=$1 AND status IN ('queued','sending')`, [sessionId, reason]);
          //  #4697 T7 — 측정: 되살릴 자리가 없는 세션에 묶여 있던 말(한 줄에 행 수만).
          logger.info({ tenant: currentTenant()?.slug ?? null, sessionId, status: "failed", error: outboxErrorCode(reason), rows: gone.rowCount ?? 0 },
            "outbox: 배달 결말(측정 #4697)");
          return true;
        }
        await mark(row.id, "failed", reason);   // 입력창이 끝내 안 떴다·끝내 못 닿았다 — 화면이 사유와 함께 보여준다
        return false;                           // 다음 행은 다음 준비 판정에서 다시 본다(같은 벽이면 곧 같은 결말)
      }
      await itemsPool.query(
        `UPDATE org_session_outbox SET status='queued', attempts=attempts+1, last_error=$2, updated_at=now(), stalled_since=$3 WHERE id=$1`,
        [row.id, reason, stalledSinceNext(row.stalled_since, reason, new Date().toISOString())]);   // #3689 — «언제부터» 를 남긴다
      const delay = verdict === "not-ready" ? retryDelayMs(row.attempts + 1) : unreachableDelayMs(row.attempts);
      retryTimers.set(sessionId, setTimeout(() => { retryTimers.delete(sessionId); kickOutbox(sessionId); }, delay));
      return true;                              // 루프를 내려놓는다 — 타이머가 다시 kick
    };

    await mark(row.id, "sending");
    //  #6704 — 옮기려고 입력을 막은 판에 치면 글이 사라진다. 옮기는 쪽은 표시를 먼저 하고 «보내는 중» 인 행이 있나 보고, 여기는 행을 먼저 잡고 표시를 본다 —
    //   둘 중 하나는 반드시 상대를 본다. 되돌린 행은 도착하거나 그만둔 이동이 다시 깨운다.
    if (await tracked?.at(sessionId).catch(() => null) === "moving") { await mark(row.id, "queued"); return; }

    // ── 전송수단 갈림(#2169) — codex app-server 는 화면이 아니라 **프로토콜**로 받는다. ──
    //  왜 여기서 갈리나: 그 세션의 pane 은 **codex TUI 가 아니다**(#2055 — TUI 와 app-server 가 같은 대화를
    //  동시에 쥘 수 없어 pane 을 셸로 둔다). 그래서 send-keys 로는 **그 대화에 닿는 길이 아예 없다.**
    //  닿지 못하는 방식이 둘인데 어느 쪽도 배달이 아니다:
    //   · 준비 판정이 send 를 주면 → 사람의 첫 문장이 **셸에 타이핑된다**(명령으로 실행되거나 사라진다).
    //     실측 2026-08-26, 사용자 신고 "첫 프롬프트도 씹히고"(sessions.ts 의 app-server 분기 머리말).
    //   · 준비 판정이 끝내 send 를 안 주면 → TTL 까지 기다렸다 failed/not-ready.
    //  ⚠ 어느 쪽이 나는지는 그때 pane 에 달렸다 — 실측 2026-08-27 의 not-ready 4건이 어느 경로였는지는
    //   **모른다**(그때 pane 이 남아 있지 않다). 고치는 근거는 그 통계가 아니라 **구조**다: 이 전송수단은
    //   이 세션의 대화에 도달할 수 없다.
    //  이 폴백의 의도는 원래 "로그인 전이라 서버를 못 여는 경우에도 지시가 큐에 남는다"(sessions.ts)인데,
    //  나르는 수단이 send-keys 하나뿐이라 그 의도가 성립한 적이 없다. 수단을 하나 더 준다.
    //  ⚠ control(설정 슬래시 명령)은 이 통로로 보내지 않는다 — 아래 분기에서 마감한다(#5332).
    // 갈린 **결과**를 한 줄 남긴다 — 나중에 "이 지시가 왜 저쪽으로 갔나"를 묻게 될 자리다(#2169).
    //  ⚠ 이 로그가 없어서 codex 배달은 **성공 시 무음**이었다: 세션이 열려도 `docker logs` 에 아무것도
    //   안 뜨고, 어디로 갔는지는 DB 를 읽어 추론해야 했다(실측 2026-08-27 — 그 경로를 쓴 내가 몰랐다).
    //  일반화: **경로가 갈리는 자리(분기·폴백·전송수단 선택)에는 갈린 결과를 남긴다.** 산출물이 '행위'인
    //   수정은 스스로를 증명하지 못해 사람이 재현해 줄 때까지 기다리는데, 이 한 줄이 그 성질을 바꾼다.
    //  볼륨: 사람이 친 프롬프트 단위라 핫패스가 아니다(control 포함해도 세션당 수십 건/일).
    //  #4135 — 그 세션의 표식을 읽어 가른다(배포 기본이 아니라). 한 번의 tmux 옵션 조회이고, 이 아래는 어차피
    //   화면을 읽고(capture-pane) 글자를 넣는 경로라 왕복 하나가 더 늘어도 성격이 바뀌지 않는다.
    const stamp = await sessionRuntimeStampSafe(sessionId);
    const transport = deliveryTransport(harness, stamp);
    logger.info({ sessionId, seq: row.seq, harness, transport }, "outbox: 전송수단");
    if (transport === "codex-chat") {
      //  #5332 — 설정 명령(control)은 대화 모드(app-server) codex 에 보낼 수 없다: 그 통로는 **모델에게 보내는 말**이라
      //   `/model …` 이 사람의 메시지로 나간다. 라우트가 409 로 이 문장을 그대로 사람에게 보인다.
      if (row.kind === "control") { await mark(row.id, "failed", "대화 모드로 연 Codex 세션은 여기서 모델·추론강도를 바꿀 수 없어요 — 터미널로 넘긴 뒤 다시 골라 주세요"); continue; }
      //  #5835 — 그새 사람이 거뒀으면 보내지 않는다(화면은 그 글을 입력칸에 돌려줬다 — 보내면 같은 말이 두 번 간다). 이 통로는 보내는
      //   순간 끝이라 «치는 중» 이 없다 — 보내기 직전 한 번만 본다.
      if (await rowCancelled(row.id).catch(() => false)) { logger.info({ sessionId, seq: row.seq, typed: false }, "outbox: 취소된 지시에서 손을 뗐다(#5835)"); continue; }
      if (await deliverViaCodexChat(sessionId, st, row, settleStall)) return;
      continue;
    }

    //  실행 자리(#2600 T2 d6 · #3773) — 이 행의 걸음(보기·누르기·치기)을 그 세션의 호스트가 할까, 게이트웨이가 직접 할까. 행마다 한 번
    //   고른다(새 세션이면 좌표를 잠깐 기다릴 수 있다 — outbox-exec 머리말). 갈린 결과를 남긴다(위 전송수단 로그와 같은 이유):
    //   매니지드에서 «왜 아직 게이트웨이 tmux 를 치나» 를 여기서 읽는다.
    const exec = await outboxExecFor(sessionId);
    logger.info({ sessionId, seq: row.seq, host: exec.host, why: exec.why, waitedMs: exec.waitedMs }, "outbox: 실행 자리");
    //  #6174 — 붙은 클라이언트 없이 못 쓰는 크기로 줄어든 창이면 입력창을 영영 못 찾는다(«준비 안 됨» 30분 뒤 실패). 읽기 전에 되돌린다.
    //   게이트웨이의 tmux 로 한다(매니지드는 그 세션 컨테이너로 중계된다 · 멤버 PC 세션은 닿지 않아 아무 일도 없다 — 던지지 않는다).
    if (healDue(sessionId, Date.now()) && await healTinyWindow(sessionId)) await sleep(WINDOW_HEAL_SETTLE_MS);
    const ready = await waitReady(sessionId, harness, row.trust_ok, exec);
    if (ready !== "ready") {
      if (await settleStall(ready)) return;
      continue;
    }

    //  #5332 — codex 설정 명령은 입력칸이 **비었다고 확인될 때만** 넣는다(codex.ts codexComposerState 머리말 — 치던 글이 있으면
    //   명령이 그 뒤에 붙어 한 메시지로 나가고, 치워 둘 키는 없다). 못 넣으면 그 까닭을 그대로 마감한다(라우트가 409 로 보인다).
    if (row.kind === "control" && harness === "codex") {
      const seen = await exec.peek();
      const comp = seen.ok ? codexComposerState(seen.pane) : "unknown";
      if (comp !== "empty") {
        logger.info({ sessionId, seq: row.seq, comp }, "outbox: codex 설정 명령을 넣지 않음(입력칸이 비어 있지 않다)");
        await mark(row.id, "failed", comp === "draft" ? CODEX_DRAFT_REFUSAL : CODEX_NOT_READY_REFUSAL);
        continue;
      }
    }

    // 준비 확인됨 — 보낸다. 여기서부터는 **재전송하지 않는다**(중복 위험 — 파일 머리말).
    //  #4851 — 치기 **직전**의 시각을 이 행의 에코 하한으로 잡는다(그 앞에 적힌 같은 말은 이 행의 짝이 아니다). 두 창이 같은 기억을 쓴다.
    const watch = echoWatch(Date.now());
    //  #5835 — 사람이 그새 이 지시를 취소했으면(행이 지워졌다) 치지 않고, 친 뒤에 취소하면 Enter 를 더 누르지도 에코를 더 기다리지도 않는다.
    //  typedRows 는 이 행이 «sending» 을 떠날 때까지(아래 결말을 새긴 뒤) 든다 — 그 사이의 취소가 «안 친 말» 로 답하면 화면이 이미
    //   들어간 글을 입력칸에 또 돌려준다(격리 리뷰).
    try {
      const sent = await sendReadyRow(row, harness, exec, (oneLine, tick, windowMs) => waitEcho(sessionId, st, oneLine, watch, windowMs ?? ECHO_WINDOW_MS, tick), undefined, () => emitTypedNotice(sessionId, row),
        { cancelled: () => rowCancelled(row.id), typing: () => { typedRows.add(row.id); } });
      if (sent.kind === "cancelled") {
        logger.info({ sessionId, seq: row.seq, typed: sent.typed }, "outbox: 취소된 지시에서 손을 뗐다(#5835)");
        continue;
      }
      if (sent.kind === "stall") {
        if (await settleStall(sent.verdict)) return;
        continue;
      }
      //  #4772 — 모델·추론강도 전환(control)은 Claude Code 2.1.29x+ 에서 확인창을 띄운다(캐시 따뜻할 때). 제출만 하면
      //   «안 바뀐» 채로 남고 치워 둔 초안이 창 뒤에 숨는다. 다음 행을 넣기 **전에** 이 창을 눌러 준다 — 안 누르면
      //   두 번째 명령(/effort)이 첫 창에 타이핑돼 버린다. 같은 exec(게이트웨이·호스트 공용)으로 화면을 읽고 Enter.
      if (row.kind === "control" && harness === "claude" && sent.status !== "failed") {
        await confirmRuntimeSwitch(exec, { sleep }).catch((e) => logger.warn({ err: e, sessionId }, "outbox: 전환 확인창 처리 실패(비치명)"));
      }
      if (sent.extraEnters) logger.info({ sessionId, seq: row.seq, extraEnters: sent.extraEnters, status: sent.status }, "outbox: 입력칸에 남은 지시에 Enter 를 더 눌렀다(#4818 제출 확인)");
      if (sent.returned) logger.info({ sessionId, seq: row.seq }, "outbox: 사람이 끊어 입력칸에 되돌아온 지시 — 다시 누르지 않고 미확인으로 마감(#5835)");
      await mark(row.id, sent.status, sent.error);
    } finally { typedRows.delete(row.id); }
  }
}

/** 준비가 확인된 한 행의 결말 — 배달 루프가 새긴다(`stall` 은 settleStall · 나머지는 그 상태로 mark). */
export type SendOutcome =
  | { kind: "stall"; verdict: "gone" | "unknown" }
  /** returned(#5835) — 사람이 끊어 입력칸에 되돌아온 글이라 더 누르지 않고 마감했다(submit-check halted "returned"). */
  | { kind: "mark"; status: "delivered" | "sent" | "failed"; error?: string; extraEnters?: number; returned?: true }
  /** #5835 — 사람이 취소했다(행이 지워졌다). 새길 행이 없다. typed = 글이 이미 입력칸에 닿았나. */
  | { kind: "cancelled"; typed: boolean };

/** 한 창 동안 에코를 기다린다 — 창 길이는 sendReadyRow 가 정한다(첫 창 ECHO_WINDOW_MS · 늦은 창 ECHO_LATE_WINDOW_MS). tick = 제출 지킴이 박자. */
/** tick 이 "stop" 을 돌려주면 창을 다 채우지 않고 돌아간다(#5835 — 사람이 그 지시를 거뒀다. 더 기다릴 에코가 없다). */
export type EchoTick = () => Promise<void | "stop">;
export type EchoWait = (oneLine: string, tick?: EchoTick, windowMs?: number) => Promise<"confirmed" | "timeout" | "unreadable">;

/**
 * (순수, #4851) 기록에 친 글이 안 남을 수 있는 말 — 빗금 명령 — 이 **입력칸을 떠났나**. 지킴이의 마지막 관측(InputHold)으로 판단한다.
 *  · true  — 빗금 명령이고 입력칸에 우리 글이 없다(비었음 · 다른 글 · 대화상자 — /resume·/config 같은 명령이 연다 · 입력칸이 사라짐 — /exit 로
 *            하네스가 끝났다). 명령이 돌았다 — 경고 대신 「command-no-echo」 로 마감한다.
 *  · false — 빗금 명령이 아니거나, 우리 글이 입력칸에 그대로 있다(정말 안 들어갔다 — 종전대로 Enter·경고).
 *  · null  — 화면을 아직 못 봤다(못 읽음 · 방금 Enter 를 눌러 그 뒤를 모름). 부르는 쪽이 정한다: 첫 창 끝엔 종전 길로, 마지막엔 마감 쪽으로.
 *  왜: 대화창에서 친 `/exit` 가 늘 «보냈지만 세션 기록에서 확인되지 않았어요 — 다시 보내기» 로 남았다(매니지드 행 131318). 거기서 다시 보내기를
 *   누르면 같은 명령이 한 번 더 간다. 기록에 남는 명령(/model … — `<command-name>` 줄)은 판정 한 벌이 친 꼴로 되돌려 그대로 «전달됨» 이 된다.
 */
export function slashCommandLeftInput(text: string, last: InputHold | null): boolean | null {
  if (!looksLikeSlashCommand(text)) return false;
  if (last === null) return null;
  return last !== "ours";
}

/**
 * 준비가 확인된 한 행을 친다 — 치기 → 에코 확인 → (미제출이면) Enter 한 번 더 (#1753 · #3773).
 *  DB 는 만지지 않는다 — 결말을 값으로 돌려주고 배달 루프가 새긴다. 그래서 시험이 가짜 실행 자리·에코를 끼워 이 함수를 그대로 부른다.
 *
 *  치기의 결말(`OutboxExec.type`) 넷:
 *   · stall — **한 글자도 안 갔다**(세션 확인에서 멈춤). 들고 있을지 버릴지는 settleStall 이 정한다(#2154 ②) — 순간 장애 하나로
 *     사람의 지시를 버리지 않는다(실측 2026-08-27: 진짜 유실 5건 중 하나가 `send: … has-session … node channel unavailable` 였다).
 *   · fail — 치다 멈췄다. 입력칸에 반쪽이 남아 있을 수 있어 다시 치지 않고 failed.
 *   · echo-only — 세션 호스트에 보냈는데 **쳤는지 모른다**(RPC 시간 초과·응답 전 끊김·모양 틀린 답). **다시 치지 않는다** — 에코가 확정해
 *     줄 때만 delivered 이고 아니면 failed `send: host-unknown`(화면이 사람에게 재시도·삭제를 준다). 같은 지시가 두 번 가는 것보다
 *     사람이 한 번 더 누르는 편이 되돌리기 쉽다. 미제출 방어 Enter 도 누르지 않는다 — 입력칸이 어떤 상태인지 모른다.
 *   · echo — 다 쳤다. 아래 확인 경로.
 *
 *  #4818 — claude 는 ① 글을 **붙여넣기로** 싣고(send-keys 규약 ⑤ — 글과 Enter 가 한 덩어리로 읽혀도 Enter 가 제 키로 남는다)
 *   ② 에코를 기다리는 동안 **입력칸을 본다**(submit-check — 우리 글이 그대로 남아 있으면 Enter 를 더 누른다, 행당 SUBMIT_PRESS_MAX)
 *   ③ 창 끝의 «미제출 방어 Enter» 도 화면으로 거른다(비었거나·다른 글·대화상자면 안 누른다 · 입력칸을 모르면 종전대로 누른다).
 *   `echo` 는 폴마다 `tick` 을 불러 준다(waitEcho). 시험은 가짜 시계(`clock`)를 넘긴다.
 *
 *  #4851 — 창은 둘이다: 첫 창(ECHO_WINDOW_MS) → (claude · 못 봤으면) 창 끝 Enter → **늦은 창(ECHO_LATE_WINDOW_MS)**. 늦은 창이 긴 까닭은
 *   ECHO_LATE_WINDOW_MS 머리말(사람 말은 UserPromptSubmit 훅이 끝난 뒤에야 적힌다). 쳤는지 모르는 갈래(echo-only)도 claude 면 두 창을 합친 만큼 본다.
 *   빗금 명령이 기록 없이 입력칸을 떠났으면(slashCommandLeftInput) 경고 대신 「command-no-echo」 로 마감한다 — 첫 창 끝에 이미 떠났으면 늦은 창도 안 기다린다.
 *
 *  onTyped(#4794) — 사람의 말(prompt)이 **실제로 제출된 때** 한 번 부른다. 사람에게 «보냈다» 는 이때다: Claude Code 는 제출 훅을 다 돈 뒤에야
 *   그 말을 대화 기록에 모델 요청과 함께 적어, 에코는 몇 초 늦다(매니지드 실측 2026-10-16: 제출 10.57초 · 기록에 적힘 14.51초).
 *   «제출됐다» 를 어떻게 아나: 입력칸을 볼 수 있으면(claude — 지킴이) **입력칸이 빈 것을 본 때**, 못 보면 다 치고 Enter 를 누른 때,
 *   그보다 에코가 먼저 확인되면 그때. 다 친 때로만 알리면 이르다 — 붙여넣기 뒤 Claude Code 가 실제로 제출하기까지 1.4~2.3초가 걸려,
 *   그동안 화면은 입력칸에 그 말이 그대로 남은 터미널을 보였다(매니지드 실측 2026-10-16 · 1b1b093e).
 *   쳤는지 모르는 갈래(echo-only)·설정 명령(control)·못 친 갈래에선 부르지 않는다.
 *   ⚠ 배달의 확정은 여전히 에코다 — 이 알림으로 delivered 를 매기지 않는다(Enter 가 줄바꿈으로 먹힌 판이 있다).
 *   시계(clock) 뒤 인자다 — #4818 의 시험이 넷째·다섯째 자리를 쓴다.
 *
 *  opts(#5835) — cancelled: 사람이 이 지시를 취소했나(배달 루프는 «내 행이 지워졌나» 를 준다). 치기 직전·Enter 를 더 누르기 직전·에코 박자마다
 *   묻고, 참이면 `cancelled` 로 돌아간다(새길 행이 없다). typing: 치기 직전에 한 번 부른다.
 *   지킴이가 «사람이 Esc 로 끊어 글이 입력칸에 되돌아왔다»(halted "returned")를 보면 취소 신호가 없어도 더 누르지 않고 `sent · echo-unconfirmed`(returned)로 마감한다.
 */
export async function sendReadyRow(
  row: Pick<OutboxRow, "text" | "kind">,
  harness: string,
  exec: Pick<OutboxExec, "type" | "enter" | "peek">,
  echo: EchoWait,
  clock: { now: () => number } = { now: Date.now },
  onTyped?: () => void,
  opts: { cancelled?: () => Promise<boolean>; typing?: () => void } = {},
): Promise<SendOutcome> {
  const oneLine = flatOneLine(row.text);
  //  #5835 — 사람이 이 지시를 취소했나(행이 지워졌다). 한 번 참이면 그대로다. 박자마다 묻되 1초에 한 번을 넘기지 않는다(에코 폴은 0.7초다).
  //   설정 명령(control)은 취소 대상이 아니다(cancelOutbox 머리말) — 묻지 않는다.
  let gone = false; let askedAt = -Infinity;
  const isGone = async (force = false): Promise<boolean> => {
    if (gone || !opts.cancelled || row.kind !== "prompt") return gone;
    if (!force && clock.now() - askedAt < CANCEL_ASK_MS) return false;
    askedAt = clock.now();
    gone = await opts.cancelled().catch(() => false);
    return gone;
  };
  if (await isGone(true)) return { kind: "cancelled", typed: false };   // 입력창을 기다리는 동안 취소됐다 — 한 글자도 치지 않는다
  opts.typing?.();   // 이제 친다 — 이 뒤의 취소는 «글이 입력칸에 닿았을 수 있다»(cancelOutbox typed)
  //  붙여넣는 것은 **사람이 보낸 말**뿐이다. 설정 명령(control)은 앞에 «치던 글 치워 두기» 키(Ctrl+S)가 붙어 있어 키로 쳐야 한다
  //   (send-keys LEADING_KEY 머리말) — #4772 가 실측으로 맞춘 그대로 둔다. 짧아서(64자 미만) 한 덩어리로 읽혀도 Enter 가 키로 남는다.
  //  #6346 매니지드 이미지(Codex 0.172.0 · tmux 3.3a)에서 키로 넣은 ASCII 물음표가 입력칸에서 빠졌다.
  //  물음표가 든 코덱스의 일반 지시는 붙여넣고, /·! 입력의 명령 처리는 키 입력에 맡긴다.
  const codexQuestion = harness === "codex" && oneLine.includes("?") && !oneLine.startsWith("!") && !looksLikeSlashCommand(oneLine);
  const paste = row.kind === "prompt" && (pastesFor(harness) || codexQuestion);
  const typed = await exec.type(row.text, paste ? { paste: true } : undefined);
  if (typed.next === "stall") return { kind: "stall", verdict: typed.verdict };
  if (typed.next === "fail") return { kind: "mark", status: "failed", error: typed.error };
  if (typed.next === "echo-only") {
    //  #4851 — 쳤다면 그 말도 훅 뒤에 적힌다. claude 는 두 창을 합친 만큼 기다린다(다시 치지도 Enter 를 누르지도 않는다 — 위 머리말).
    const windowMs = harness === "claude" ? ECHO_WINDOW_MS + ECHO_LATE_WINDOW_MS : ECHO_WINDOW_MS;
    return (await echo(oneLine, undefined, windowMs)) === "confirmed"
      ? { kind: "mark", status: "delivered" }
      : { kind: "mark", status: "failed", error: "send: host-unknown" };
  }
  // 설정 명령(#1758)은 에코로 확인할 수 없다 — 슬래시 명령은 트랜스크립트에 친 글자 그대로가 아니라
  //  `<command-name>` 형태로 적혀 이 바늘엔 영영 안 걸린다. 15초를 헛되이 기다리고 빈 Enter 를 덧보내는 대신
  //  '보냄(미확인)'으로 마감한다 — 실제 적용 여부는 화면이 다음 턴의 model/effort 관측으로 스스로 안다.
  if (row.kind === "control") return { kind: "mark", status: "sent", error: "control-no-echo" };
  //  claude 만 지킨다 — 다른 하네스의 입력칸 문법은 모른다(needsSubmitRetry 와 같은 경계).
  const guard = harness === "claude"
    ? submitGuard({
      peek: async () => { const seen = await exec.peek(SUBMIT_PEEK_LINES); return seen.ok ? { ok: true, pane: seen.pane } : { ok: false }; },
      enter: () => exec.enter(),
      now: clock.now,
      cancelled: () => isGone(true),   // Enter 를 더 누르기 직전엔 늘 묻는다
    }, oneLine)
    : null;
  //  #4794 «보냈다» 알림(onTyped 머리말) — 한 번만. 지킴이가 없으면 지금(다 쳤다), 있으면 입력칸이 빈 것을 본 박자에, 에코가 먼저면 그때.
  let told = false;
  const tell = (): void => {
    if (told) return;
    told = true;
    try { onTyped?.(); } catch (e) { logger.warn({ err: e }, "outbox: «보냈다» 알림 실패(비치명)"); }
  };
  if (!guard) tell();
  //  #5835 — 박자마다 ① 사람이 취소했나 ② (지킴이) 입력칸. 취소됐거나 사람이 Esc 로 끊어 글이 입력칸에 되돌아왔으면("returned" —
  //   submit-check halted 머리말) 더 누르지 않고 에코도 더 기다리지 않는다.
  const tick: EchoTick | undefined = guard || opts.cancelled ? async (): Promise<void | "stop"> => {
    if (await isGone()) return "stop";
    if (!guard) return;
    await guard.tick();
    if (guard.last() === "empty") tell();
    if (guard.halted()) return "stop";
  } : undefined;
  /** 사람이 거둔 지시의 결말 — 취소(행이 없다)면 새길 것이 없다. 취소 신호 없이 화면만으로 «끊어 되돌아온 글» 로 읽은 판은 **미확인**
   *  (echo-unconfirmed)으로 마감한다 — 대화창에 «안 들어갔을 수 있어요 · 다시 보내기 · 지우기» 가 남는다. 화면 판정이 틀린 판(실은 미제출로
   *  남은 글)에서도 그 말이 조용히 사라지지 않는다. 화면이 터미널의 Esc 를 알려 온 판은 그 전에 행이 지워져 위 갈래로 끝난다. */
  const withdrawn = (): SendOutcome | null =>
    gone ? { kind: "cancelled", typed: true }
      : guard?.halted() === "returned" ? { kind: "mark", status: "sent", error: "echo-unconfirmed", returned: true, ...extra() }
        : null;
  //  #4818 — 지킴이가 더 누른 Enter 수(있을 때만) — 배달 루프가 한 줄 남긴다(«입력칸에 남아 다시 눌렀다» 가 얼마나 나나).
  const extra = (): { extraEnters?: number } => (guard?.presses() ? { extraEnters: guard.presses() } : {});
  //  #4851 — 빗금 명령이 기록 없이 입력칸을 떠났다: 경고 대신 따로 마감한다(그 명령은 제출됐다 — «보냈다» 도 알린다).
  const commandSettled = (): SendOutcome => { tell(); return { kind: "mark", status: "sent", error: "command-no-echo", ...extra() }; };
  let echoed = await echo(oneLine, tick, ECHO_WINDOW_MS);
  if (echoed !== "confirmed") { const w = withdrawn() ?? ((await isGone(true)) ? withdrawn() : null); if (w) return w; }
  if (needsSubmitRetry(echoed, harness)) {
    //  #4851 — 빗금 명령이 이미 입력칸을 떠났다(기록에 안 남는 명령 — /exit 등). 더 누를 것도 더 기다릴 것도 없다.
    if (echoed === "timeout" && slashCommandLeftInput(row.text, guard?.last() ?? null) === true) return commandSettled();
    // 미제출 방어(send-keys 규약 ② — TUI 가 글자를 다 받기 전에 Enter 가 닿으면 입력칸에 글만 남는다, 실측 2026-08-18).
    //  판정 근거는 needsSubmitRetry 머리말 — **에코를 못 읽은 경우(unreadable)도 포함**한다(#1867). 실패는 삼킨다(다음 에코 창에서 판정).
    //  #4818 — 누르기 전에 화면을 본다(지킴이의 마지막 관측). 우리 글이 없는 입력칸에 누르면 **거기 있는 무엇이든** 제출된다.
    if (!guard) await exec.enter();
    else await guard.pressAtWindowEnd();
    echoed = await echo(oneLine, tick, ECHO_LATE_WINDOW_MS);
    if (echoed !== "confirmed") { const w = withdrawn(); if (w) return w; }
  }
  if (echoed === "confirmed") { tell(); return { kind: "mark", status: "delivered", ...extra() }; }
  //  #4851 — 늦은 창도 지났다. 빗금 명령이 입력칸에 그대로 남은 게 아니면(모름 포함) 경고하지 않는다 — 기록에 안 남는 명령이 있다.
  if (echoed === "timeout" && guard && slashCommandLeftInput(row.text, guard.last()) !== false) return commandSettled();
  return { kind: "mark", status: "sent", error: echoed === "unreadable" ? "echo-unreadable" : "echo-unconfirmed", ...extra() };
}

/**
 * codex app-server 배달(#2169) — 화면에 글자를 넣는 대신 **프로토콜로 보낸다**.
 *
 *  에코 확인이 없다: 여기서는 성공·실패가 **값으로 온다**(turn/start 의 응답). 트랜스크립트를 뒤져
 *  "적혔나"를 물을 이유가 없다 — 그건 ack 없는 통로(send-keys)를 쓸 때만 필요한 우회다.
 *
 *  ⚠ **스레드 좌표를 남긴다**(rememberCodexThread). 안 남기면 답은 파일에 멀쩡히 있는데 **화면이 그 파일을
 *   못 찾는다** — sessions.ts 가 같은 함정을 밟고 한 함수로 묶어 둔 자리다.
 *
 *  반환 true = 루프를 내려놓았다(타이머·전량실패) · false = 이 행은 끝났으니 다음 행으로.
 */
async function deliverViaCodexChat(
  sessionId: string,
  st: SessionState | undefined,
  row: OutboxRow,
  settleStall: (v: Exclude<ReadyVerdict, "ready">) => Promise<boolean>,
): Promise<boolean> {
  const osUser = await sessionOsUser(sessionId).catch(() => null);
  try {
    const { sendCodexChat } = await import("../terminal/harness-io/codex-chat-runtime.js");
    const r = await sendCodexChat({
      sessionId, text: row.text, cwd: st?.dir || "", osUser,
      threadId: st?.claude_session_id || null,
    });
    const { rememberCodexThread } = await import("../terminal/codex-chat-thread.js");
    await rememberCodexThread({
      sessionId, threadId: r.threadId, owner: st?.owner || "", osUser,
      knownThreadId: st?.claude_session_id, knownPath: st?.transcript_path,
    }).catch((e) => logger.warn({ err: e, sessionId }, "outbox: codex 스레드 좌표 기록 실패(비치명)"));
    await mark(row.id, "delivered");
    return false;
  } catch (e) {
    // ⚠ **한 글자도 안 갔을 때만 되돌린다**(#2154 SendKeysNotStarted 와 같은 축). app-server 를 못 띄운
    //  경우(로그인 전이 대표)가 그것이고, 그때는 큐가 들고 있다가 로그인되면 그대로 들어간다 —
    //  이 폴백이 원래 하려던 일이 비로소 성립한다. startTurn 이 던진 경우는 이미 갔을 수 있어 안 되돌린다.
    const notStarted = (e as { notStarted?: boolean })?.notStarted !== false;
    if (notStarted) return settleStall("unknown");
    await mark(row.id, "failed", `codex: ${(e as Error)?.message ?? e}`.slice(0, 300));
    return false;
  }
}

async function mark(id: number, status: OutboxStatus, err?: string): Promise<OutboxSettledMeasure | null> {
  //  #4697 T7 — 결말(delivered·sent·failed)이면 측정 한 줄(outbox-measure.ts 머리말). 시간은 DB 의 now() 로 잰다. 글은 머리만 받아 답 문장인지만 본다.
  const r = await itemsPool.query(
    `UPDATE org_session_outbox SET status=$2, last_error=$3, updated_at=now(),
       delivered_at=CASE WHEN $2='delivered' THEN now() ELSE delivered_at END
     WHERE id=$1
     RETURNING session_id, seq, kind, attempts,
       (extract(epoch FROM now() - created_at) * 1000)::bigint AS wait_ms,
       CASE WHEN stalled_since IS NULL THEN NULL ELSE (extract(epoch FROM now() - stalled_since) * 1000)::bigint END AS held_ms,
       left(text, ${ANSWER_HEAD_CHARS}) AS head`,
    [id, status, err ?? null]);
  const row = r.rows?.[0] as OutboxSettledRow | undefined;
  if (!row || (status !== "delivered" && status !== "sent" && status !== "failed")) return null;
  //  측정은 배달을 죽이지 않는다 — 이 함수가 던지면 codex 경로의 catch 가 «못 보냄» 으로 읽어 이미 간 말을 다시 큐에 넣는다(격리 리뷰).
  try {
    const m = outboxSettledMeasure(row, status, err, currentTenant()?.slug ?? null);
    logger.info(m, "outbox: 배달 결말(측정 #4697)");
    return m;
  } catch { return null; }
}
/** #4697 T7 — 실 Postgres 시험(outbox-mark.pg-test.mjs)이 결말 SQL 을 그대로 부른다. 배달 루프 밖에서 부르지 마라. */
export { mark as markOutboxRowForTest };

/** 준비 판정의 폴 간격 — 한 행이 sending 에 머무는 상한의 합(`outbox-exec.test` E15)이 이 값을 센다. */
export const READY_POLL_MS = 500;

/** 준비 판정 — 입력창이 뜰 때까지 READY_WINDOW_MS 안에서 폴링. 신뢰 대화상자는 trust_ok 일 때만 대신 누른다.
 *  ⚠ tmux 가 던졌다고 'gone' 이 아니다(#2154 ② · #835 와 같은 교리): 확답("그런 세션 없음"·중계 tmux 서버 증발)만
 *   gone 이고, 나머지(노드 채널 503·중계 타임아웃·도커 일시장애)는 **모름**이다. 종전엔 둘이 한 값이라, 순간 장애
 *   하나가 그 세션의 대기 지시를 전부 버리게 했다.
 *  #3773 — 화면과 키는 실행 자리(`exec`)가 보고 누른다(그 세션의 호스트 또는 게이트웨이 — 닿았나도 거기서 접혀 온다).
 *   **판정은 여기**, 게이트웨이 번들의 규칙으로 한다 — 호스트 번들은 따로 갱신되므로 판정을 거기 두면 두 판이 갈린다. */
export async function waitReady(
  sessionId: string, harness: string, trustOk: boolean,
  exec: Pick<OutboxExec, "peek" | "trustKeys">,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> } = { now: Date.now, sleep },
): Promise<ReadyVerdict> {
  const t0 = clock.now();
  let acceptedTrust = false;
  let escPressed = 0;        // #4135 후속 — 업데이트 창에 보낸 Escape 횟수
  for (;;) {
    const seen = await exec.peek();
    if (!seen.ok) return seen.verdict;
    const step = firstPromptStep({ pane: seen.pane, paneCmd: seen.paneCmd, harness, elapsedMs: clock.now() - t0, maxMs: READY_WINDOW_MS, trustOk });
    if (step === "send") return "ready";
    if (step === "give-up") return "not-ready";
    if (step === "dismiss-update" && escPressed < UPDATE_ESC_MAX) {
      //  ★ #4135 후속 — codex 시작 «업데이트» 창은 **Escape** 로 닫는다(실측 2026-09-26). Enter 면 «1. Update now»
      //   가 골라지고, 테넌트 이미지에선 `npm install -g` 가 EACCES 로 실패해 **codex 가 그 자리에서 끝난다**
      //   (pane 이 셸이 되고 이 지시는 «준비 안 됨» 으로 떨어진다). 애초에 그 창이 안 뜨게 하는 것은 세션 만들 때
      //   심는 설정 키다(terminal/codex-update-check.ts) — 이 층은 그 키가 없는 홈을 위한 두 번째 겹이다.
      //  ⚠ 원격 호스트 칸엔 Escape 걸음이 없다(키 RPC 모양이 «내리기+Enter» 고정 — TrustKeys.esc 머리말).
      //   그때는 `unsupported` 라 종전대로 기다린다(창이 남으면 NOT_READY_TTL 뒤 사람에게 남는다).
      escPressed++;
      await dismissUpdatePrompt(sessionId, exec.trustKeys());
      await clock.sleep(READY_POLL_MS);
      continue;
    }
    if (step === "accept-trust" && !acceptedTrust) {
      //  #3949 — **화면을 읽고** «Yes» 로 옮긴 뒤 누른다(첫 지시와 같은 함수 — #3626). 종전엔 여기서 맹목 Enter 였고,
      //   현행 Claude Code 는 기본 선택이 «No, exit» 라 그 Enter 가 하네스를 끄고 이 지시를 «준비 안 됨» 으로 떨궜다.
      //   못 읽으면 아무것도 안 누르고 다음 폴에서 다시 본다 — 끝내 못 읽으면 READY_WINDOW_MS 뒤 not-ready 로 사람에게 남는다.
      //  #3773 — 키는 실행 자리가 싣는다(호스트면 «내리기+Enter» 를 한 걸음으로).
      if ((await acceptTrustDialog(sessionId, seen.pane, exec.trustKeys())) === "accepted") acceptedTrust = true;
    }
    await clock.sleep(READY_POLL_MS);
  }
}

/**
 * 에코 확인 — 보낸 한 줄이 트랜스크립트에 user 메시지로 적혔나.
 *  파일 찾기: 훅 보고 경로 → 규약(locateTranscript). 매핑이 아직 없으면(방금 뜬 세션) 그 폴더의 **보낸 뒤 자란 파일**을 훑는다.
 *  파일을 아예 못 읽는 자리(미지원 하네스)는 'unreadable' — 보냈다는 사실만 남긴다(재전송 금지).
 *
 *  ⚠ #2154 ① — 읽는 자리는 **세션 소유자의 실행환경**이다(transcriptFsFor). 종전엔 게이트웨이 로컬 fs 를 직독해,
 *   매니지드(중앙 게이트웨이·마운트 0)에서는 대화 파일이 노드의 멤버 홈에 있어 **늘** unreadable 이었다 —
 *   실제로 배달된 지시가 `sent/echo-unreadable` 로 남아 delivered_at 이 영영 안 찍혔다(거짓 실패 상태 + 진짜
 *   실패와 구별 불가). 대화창(chat-routes)·복원(transcriptResumable)이 이미 지나는 그 관문을 여기서도 쓴다.
 */
/**
 * 순수 — 에코 판정 뒤 **Enter 를 한 번 더 눌러야 하는가**(미제출 방어, send-keys 규약 ②).
 *
 *  ⚠ `timeout` 뿐 아니라 **`unreadable` 에서도 눌러야 한다**(#1867 실측 2026-08-25, dev):
 *   첫 지시로 프로젝트를 만드는 경로가 생기면서 세션이 **방금 만든 빈 폴더**에서 시작한다 → 그 폴더엔 대화 파일이
 *   아직 없어 에코를 읽을 자리 자체가 없다(`unreadable`). 종전 조건(timeout 만)은 그때 Enter 를 안 눌러
 *   **첫 지시가 입력칸에 그대로 남았다**(아웃박스 기록: `sent / echo-unreadable`, 사람이 직접 Enter 를 눌러야 했다).
 *  이미 제출됐다면 빈 입력칸 Enter 라 무해하다 — 텍스트 재전송이 아니므로 중복 발화가 없다.
 *  claude 외 하네스는 입력칸 문법을 모르므로 누르지 않는다(종전과 같다).
 */
export function needsSubmitRetry(echoed: "confirmed" | "timeout" | "unreadable", harness: string): boolean {
  return echoed !== "confirmed" && harness === "claude";
}

/**
 *  한 창(windowMs) 동안 그 말의 에코를 기다린다. 무엇이 에코인가는 판정 한 벌(outbox-echo-scan)이 정한다(#4851):
 *   **친 뒤(watch.typedAt − 시계 차)에 적힌 사람 말 줄**(user 의 text · 도는 중 받은 말의 «대기열에 넣었다» 줄과 끼워 넣은 말 줄 ·
 *   빗금 명령 줄 — user 또는 system local_command)에 같은 말.
 *   ⚠ 종전엔 기록 꼬리 256KB 에 머리 160자가 글자로 있기만 하면 «전달됨» 이었다 — 보내기 전에 있던 같은 말·Claude Code 가 매 턴 지난 말을
 *    되풀이해 적는 last-prompt 줄·AI 답 속 같은 글에 첫 폴에서 걸렸고(«진행해»·«1» 같은 짧은 말은 거의 늘), 그러면 제출 지킴이(tick)가
 *    한 번도 안 돌아 입력칸에 남은 지시가 그대로 «전달됨» 이 됐다.
 *  `tick` — 폴마다 한 번 부른다(#4818 제출 지킴이 — 입력칸을 보고 필요하면 Enter). 창 안에서만 부른다: 창이 끝났으면 부르지 않고 돌아간다.
 *   지킴이는 박자마다 걸음 하나(RPC 하나)라 한 창이 넘치는 것은 마지막 박자의 걸음 하나뿐이다(STALE_SENDING 이 그 수를 센다).
 */
async function waitEcho(sessionId: string, st: SessionState | undefined, oneLine: string, watch: EchoWatch, windowMs: number, tick?: EchoTick): Promise<"confirmed" | "timeout" | "unreadable"> {
  const io = harnessIo(st?.harness || "claude");
  if (!io || !io.parse) return "unreadable";
  const parse = io.parse;
  const tfs = transcriptFsFor(await sessionOsUser(sessionId).catch(() => null));
  const pollMs = tfs === localTranscriptFs ? ECHO_POLL_LOCAL_MS : ECHO_POLL_RELAY_MS;
  const sentAt = Date.now();
  const cwd = st?.dir || "";
  //  같은 바이트를 다시 읽지 않는다 — 파일이 **자랐을 때만** 본다(중계에선 이 읽기가 네트워크를 탄다). 어디까지 읽었나(watch.memo)는 창을 넘어 잇는다.
  let seenFile = ""; let seenSize = -1;
  let cur = st;
  for (let poll = 0; ; poll++) {
    //  #4852 — 대화 id 가 아직 없으면(방금 뜬 세션 — SessionStart 훅의 /claude-uuid 가 치기보다 늦었다) 폴마다 행을 다시 읽는다. 종전엔 보내기 전에
    //   읽은 행을 창 끝까지 써서, 그사이 id 가 와도 «폴더에서 가장 최근 자란 파일» 만 봤다 — 한 프로젝트 폴더에 세션이 여럿이면(라이블리에선 흔하다)
    //   더 바쁜 **다른 세션의 대화**일 수 있고, 거기엔 이 말이 없어 들어간 말이 «미확인» 이 된다.
    if (poll > 0 && cur && !cur.claude_session_id) cur = (await getSessionState(sessionId).catch(() => undefined)) ?? cur;
    let file: string | null = null; let size = -1;
    if (cur) {
      const found = await locateTranscript(io, { cwd, convId: cur.claude_session_id || "", owner: cur.owner || "", reportedPath: cur.transcript_path }, tfs.stat).catch(() => null);
      if (found) { file = found.file; size = found.size; }        // locate 가 이미 stat 했다 — 다시 묻지 않는다
    }
    if (!file && cwd && cur) file = await newestGrownFile(tfs, io, cwd, cur.owner || "", watch.typedAt - 10_000);
    if (file) {
      if (size < 0) size = (await tfs.stat(file).catch(() => null)) ?? -1;
      if (size < 0) return "unreadable";
      if (file !== seenFile || size !== seenSize) {
        seenFile = file; seenSize = size;
        const hit = await echoInTranscript(tfs, file, size, oneLine, watch, (text) => parse(text, {}).lines).catch(() => null);
        if (hit === null) return "unreadable";
        if (hit) return "confirmed";
      }
    }
    if (Date.now() - sentAt >= windowMs) return file ? "timeout" : "unreadable";
    //  #5835 — 박자가 "stop" 이면 사람이 그 지시를 거뒀다 — 창을 다 채우지 않는다(sendReadyRow 가 결말을 정한다).
    if (tick && (await tick().catch(() => { /* 지킴이 실패는 에코 확인을 멈추지 않는다 */ })) === "stop") return file ? "timeout" : "unreadable";
    await sleep(pollMs);
  }
}

/** 매핑이 없을 때의 폴백 — **claude 한정**(대화 폴더 = pathFor 의 dirname 이 conv 무관). 홈 첫 지시의 실제 케이스가 이것이다:
 *  방금 뜬 세션은 훅이 아직 uuid 를 보고하기 전이라 매핑이 없다. 다른 하네스는 폴더 규약에 conv-id 가 끼어 훑을 수 없다 — unreadable. */
const DUMMY_CONV = "00000000-0000-0000-0000-000000000000";
async function newestGrownFile(tfs: TranscriptFs, io: NonNullable<ReturnType<typeof harnessIo>>, cwd: string, owner: string, sinceMs: number): Promise<string | null> {
  if (io.key !== "claude" || !io.pathFor) return null;
  let best: { file: string; m: number } | null = null;
  for (const root of io.roots(ownerHomes(owner), owner)) {
    const sample = io.pathFor(root, { cwd, convId: DUMMY_CONV });
    if (!sample) continue;
    const dir = path.dirname(sample);
    for (const e of await tfs.listDir(dir)) {
      if (!io.filePattern.test(e.name)) continue;
      if (e.mtimeMs >= sinceMs && (!best || e.mtimeMs > best.m)) best = { file: path.join(dir, e.name), m: e.mtimeMs };
    }
  }
  return best?.file ?? null;
}

/**
 * 그 파일에 이 행의 말이 친 뒤의 사람 말 줄로 적혔나(#4851). size 는 부른 쪽이 방금 잰 값. 읽기 실패는 던진다(부른 쪽이 unreadable — 재전송 금지 신호).
 *  처음엔 꼬리(ECHO_TAIL_BYTES 창)부터 거슬러 친 때 앞까지 읽고, 그 뒤엔 지난번 읽은 데 뒤만 읽는다(watch.memo — 파일이 바뀌면 다시 꼬리부터).
 *  파일 끝의 쓰는 중인 반 줄은 세지 않는다 — 다 적힌 뒤 다음 폴이 그 줄부터 다시 읽는다.
 */
export async function echoInTranscript(
  tfs: Pick<TranscriptFs, "read">, file: string, size: number, oneLine: string, watch: EchoWatch, parse: (text: string) => unknown[],
): Promise<boolean> {
  const src = alignedSource(file, size, (fn) => tfs.read(file, size, fn), parse);
  const got = await findPromptInTranscript(src, oneLine, typedEchoWindow(watch), watch.memo, { windowBytes: ECHO_TAIL_BYTES, scanBytes: ECHO_SCAN_BYTES });
  watch.memo = { file, scannedTo: got.scannedTo, aligned: got.aligned };
  return got.found;
}

/** 'sending' 이 이 시간을 넘으면 **죽은 배달자의 잔재**로 본다 — 준비 판정+에코까지 한 행이 이 시간을 넘지 않는다
 *  (READY_WINDOW 20s + 에코 첫 창 15s + 늦은 창 60s + 원격 걸음들 — 상한의 합은 outbox-exec.test E15 가 잰다). resumeOutbox 와 recoverStaleSending 이 같은 자를 쓴다.
 *  #4818 — 2분 → 3분. 제출 지킴이가 에코 창마다 원격 걸음 하나를 더 넘길 수 있다(창 끝에 걸린 보기·누르기). 짧으면 살아 있는 배달이
 *   «죽은 잔재» 로 회수돼 **같은 지시가 다시 보내진다.** 길어지는 것은 정말 죽은 배달의 재개가 1분 늦는 것뿐이다.
 *  #4851 — 3분 → 4분. 늦은 창이 15초 → 60초가 돼 한 행의 상한이 144.5초 → 189.5초다(ECHO_LATE_WINDOW_MS 머리말). */
export const STALE_SENDING = "4 minutes";

/**
 * **이 세션의** 죽은 배달 잔재를 회수한다(#2244) — 배달자가 돌기 직전에 스스로 부른다.
 *
 *  ── 왜 세션 스코프인가 ──
 *  종전엔 회수가 `resumeOutbox`(전 세션 일괄) 하나뿐이었고, 그건 부팅·5분 스윕에서 불린다.
 *  그런데 **매니지드(요청별 테넌시)에서는 그 스윕이 통째로 안 돈다** — 요청 밖이라 테넌트 컨텍스트가
 *  없어서 `boot/housekeeping` 이 `gate:"scheduler"` 스텝을 아예 건너뛴다(그쪽 requestScopedTenancy
 *  머리말이 그 판단의 정본이다: "조용히 넘기지 않고 아예 안 도는 것이 맞다"). 그래서 회수가 없었다.
 *
 *  실측 2026-08-28(프로덕션 c77): 이미지 롤로 게이트웨이가 재생성되며 배달 루프가 죽었고, 첫 지시 한 건이
 *  `sending` 인 채 **13분 넘게** 갇혀 있었다(`updated_at` 고정·attempts=0·세션은 살아 있음). 같은 배포에서
 *  하루 넘은 delivered/sent 행 30건이 안 지워진 것이 그 경로가 **아예 안 돈다**는 대조 증거였다.
 *
 *  ── 왜 이 자리인가 ──
 *  회수는 **테넌트 컨텍스트 안**에서 일어나야 한다. `kickOutbox` 는 요청(enqueue·조회)에서 시작되므로
 *  그 컨텍스트를 물려받는다. 세션 하나로 스코프가 좁아 "누구의 것인지 모르는 정리 작업"도 아니다 —
 *  housekeeping 머리말이 전역 스윕을 거부한 바로 그 이유를 여기서는 피해 간다.
 *
 *  ⚠ 되살린 행은 **다시 보내진다**. `sending` 중 죽었으면 실제로는 이미 전달됐을 수 있어 중복 위험이 있다 —
 *   종전 resumeOutbox 와 같은 판단으로 attempts 를 올려, 반복되면 배달자가 실패로 떨어뜨리게 둔다.
 */
export async function recoverStaleSending(sessionId: string): Promise<number> {
  const r = await itemsPool.query(
    `UPDATE org_session_outbox SET status='queued', attempts=attempts+1, updated_at=now(), stalled_since=NULL
      WHERE session_id=$1 AND status='sending' AND updated_at < now() - interval '${STALE_SENDING}'`,
    [sessionId]);
  const n = r.rowCount ?? 0;
  if (n) logger.info({ sessionId, rows: n }, "outbox: 죽은 배달 잔재 회수");
  return n;
}

/** 부팅 재개 — 죽는 순간 'sending' 이던 행을 queued 로 되돌리고, 대기분이 있는 세션들을 다시 돌린다.
 *  ⚠ sending 중 재기동이면 실제로는 이미 전달됐을 수 있다 — 재전송 중복 위험이 있지만, 재기동은 드물고
 *   에코 확인이 그 창을 좁힌다(이미 적혔으면 배달자가 준비 판정→send 전에 … 아니, 여기선 알 수 없다).
 *   보수적으로 attempts 를 올려 두 번째 재기동에선 failed 로 떨어지게 한다. */
export async function resumeOutbox(): Promise<void> {
  // 끝난 행 청소(하루) — 진행 중(queued·failed)은 남긴다: failed 는 사람이 봐야 할 사실이다.
  await itemsPool.query(`DELETE FROM org_session_outbox WHERE status IN ('delivered','sent') AND updated_at < now() - interval '1 day'`);
  // ⚠ 'sending' 을 무조건 되돌리면 **지금 배달 중인** 행을 건드린다(5분 sweep 에서도 불린다) — 준비 판정+에코까지 한 행이
  //  STALE_SENDING 을 넘지 않으므로(그 머리말), 그보다 오래 sending 인 것만 '죽은 배달자의 잔재'로 본다.
  await itemsPool.query(`UPDATE org_session_outbox SET status='queued', attempts=attempts+1, updated_at=now(), stalled_since=NULL
    WHERE status='sending' AND updated_at < now() - interval '${STALE_SENDING}'`);
  const r = await itemsPool.query(`SELECT DISTINCT session_id FROM org_session_outbox WHERE status='queued'`);
  for (const row of r.rows) kickOutbox(String(row.session_id));
}
