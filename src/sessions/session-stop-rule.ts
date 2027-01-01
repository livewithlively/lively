// 하네스 종료 규칙 (#4695 T5) — «필요할 때만 띄우고, 끝나면 곧 끈다». 정본: 지식 `session-harness-lifecycle-rules-4690`.
//
// ── 무엇을 하나 ───────────────────────────────────────────────────────────────────────────────────
//  매니지드 세션의 하네스를 **사람이 안 보는 채로** 아래 시간이 지나면 끈다(tmux kill-session — 장부 행은 남아 «복원 가능»).
//   · 작업 중 · 백그라운드 작업 · 예약 깨움(ScheduleWakeup·반복 예약) 대기 → **끄지 않는다(상한 없음)**
//     단 «백그라운드» 는 마지막 턴 끝 보고의 수라 작업이 끝난 뒤에도 옛 값으로 굳는다 — 아무도 안 본 지 stop_stale_minutes(기본 24시간)가
//     지나면 다시 본다(#6174 · 상민님 2026-12-13 «매니지드에도 24시간 확인 규칙을 확인 글 보내기까지 포함해 적용»): 그 컨테이너에 실제로
//     도는 작업이 없으면 끄고, 있으면 그 세션에 확인 글을 보낸다(StaleWhy 머리말 — 원격 PC 의 #5623 과 같은 규칙의 «백그라운드» 갈래).
//   · claude 가 한도 자동 이어감을 걸어 두고 기다리는 중(«Usage limit reached · continuing automatically at …») · 막 풀려 이어 가는 중
//     → 끄지 않는다(#4810 — 끄면 그 대기가 사라져 일이 스스로 이어지지 않는다. 걸린 줄에서 24시간 30분까지 — harness-io/quota-wait.ts)
//   · 완료(턴 끝 ∧ 질의 아님 ∧ 기다리는 일 없음) → N분 뒤(기본 3)
//   · 사람에게 질의 중(승인·선택 대기) → M분 뒤(기본 60 — T2 «승인 대기 상한 1시간» 결정을 잇는다)
//   · 하네스가 끝나 셸만 남음(기동 실패 안내 — 런처 ③) → 완료와 같이 N분 뒤
//   · 보는 중이면 어느 상태든 유지. 다시 보거나 프롬프트가 오면 시계가 처음부터다(시계의 시작 = 마지막 활동과 «안 보기 시작» 중 나중).
//  끄기 **전에** 남긴다(저장 → 종료 순서): 하네스 입력창에 쓰다 만 글 · 질의 중이면 그 질문과 선택지(화면에서 읽는다 — claude 는 대화 파일에
//   그 질문이 안 남는다, 실측 3/3). 다음에 열면 대화창이 그 쪽지로 입력칸을 채우고 질문을 다시 보여 준다(web/session-chat.ts).
//  컨테이너 철거는 이 모듈 몫이 아니다 — tmux 가 끝나면 브로커가 걷는다(T6 #4696 이 «즉시» 로 바꾼다).
//
// ── 범위 ──────────────────────────────────────────────────────────────────────────────────────────
//  · 매니지드(세션 컨테이너 배포)만. 셀프호스트는 이 규칙을 안 돌린다(To-Be 의 대상이 매니지드다 — 무회귀).
//  · 사람 세션(kind human)만 — 위탁 워커·앱·로그인·상시 세션은 저마다 수명 관리자가 따로 있다.
//  · 하네스: claude · codex · antigravity(agy). grok·opencode 는 제외(옛 회수 방식 유지 — grok 은 같은 대화 이어 열기 불가, opencode 는 대화
//    파일 없음, T2). codex·agy 는 **대화 id 매핑이 있을 때만**(상민님 2026-10-15 · T2 조건) — 매핑 없이 끄면 다시 열 때 `resume --last`·
//    `--continue` 가 옆 세션 대화를 잡는다. claude 도 매핑이 없으면 빈 피커에 갇힐 수 있어 같은 조건을 건다.
//  · 없앤 대화 모드로 열린 채 남은 세션은 pane 이 셸이라 이 판정의 재료(화면·훅)가 없다 — 제외(terminal/legacy-chat-session.ts).
//
// ── ⚠ 파괴적 갈래다(#2258) ─────────────────────────────────────────────────────────────────────────
//  이 모듈은 tmux 세션을 죽인다. 그래서 **모르면 안 끈다**가 모든 갈래의 기본값이다: 관측 못 한 행 · 보는 중인지 모름(게이트웨이가 막 뜸) ·
//  예약을 못 셌다(옛 훅·옛 세션 호스트) · 프로세스 판정 실패 · 끄기 직전 화면이 그새 바뀜. 판정(순수 `stopVerdict`)과 집행(`sweepSessionStopRule`)을
//  가르고, 집행은 끄기 직전에 화면을 **다시** 읽어 «그새 턴이 시작됐나 · 답이 났나» 를 본다(목록 → 끄기 사이의 경합).
//  죽이는 함수는 `reapCentralSession` 하나다 — 옛 회수기와 같은 자리(행 보존 · restorable). 새 회수 갈래가 생겼다는 사실은
//  `scripts`·회수 가드 시험이 세는 «경로 수» 에 이 모듈이 더해진다는 뜻이다(호출자 감사: 아래 sweepSessionStopRule 한 곳).
import { logger } from "../log.js";
import { listCentralSessions } from "../node/registry.js";
import { reapCentralSession, type SessionInfo } from "../terminal/terminal-sessions.js";
import { tmux, tmuxQuiet } from "../terminal/tmux-exec.js";
import { tenantSlug, STOP_RULE_HARNESSES } from "../terminal/catalog.js";
import { tmuxInSessionContainer } from "../terminal/session-tmux.js";
import { memberSlug, resolveMemberOsUser } from "../terminal/terminal-isolation.js";
import { codexResumeCache } from "../terminal/codex-resume-cache.js";
import { healTinyWindow, WINDOW_HEAL_SETTLE_MS } from "../terminal/window-heal.js";
import { viewState, PRESENCE_TTL_MS, type ViewState } from "../terminal/session-presence.js";
import { openedInChatMode } from "../terminal/legacy-chat-session.js";
import { harnessIo } from "../terminal/harness-io/adapter.js";
import {
  captureOf, draftFromScreen, questionFromScreen, questionItemFromScreen, questionTabs, screenAsks, screenRunning, clampDraft,
  type ScreenCapture,
} from "../terminal/harness-io/stop-capture.js";
import type { ReportedState } from "../terminal/phase.js";
import { listAllSessionStates, getSessionState, setSessionStopNote, markSessionLastRunState, type SessionState, type SessionStopNote, type StopQuestion, type SessionLastRunState } from "./session-state.js";
import { listManagedSessions } from "./managed-sessions.js";
import { getRuntimeConfig } from "../org/store.js";
import { gatewayCapability } from "./gateway-capabilities.js";
import { effectiveSessionReclaimPolicy, normalizeSessionReclaimPolicy, type SessionReclaimPolicy } from "./session-reclaim-policy.js";
import { liveJobVerdicts, type JobVerdicts } from "./session-reaper.js";
import { readQuotaWait } from "./session-quota-wait.js";
import { QUOTA_WAIT_MAX_MS, type QuotaWait } from "../terminal/harness-io/quota-wait.js";
import { currentTenant, withTenant, type TenantContext } from "../org/tenant-context.js";

/** 이 규칙을 따르는 하네스(카탈로그 키) — 런처 ①②③ 과 한 표다(catalog.ts). 그 밖은 옛 회수 방식(유휴·붙음·작업 시계)이 맡는다. */
export { STOP_RULE_HARNESSES };
/** 예약 깨움이 지난 뒤에도 이만큼은 «깨어날 참» 으로 본다 — 깨움은 하네스가 쉬고 있을 때 울려 새 턴을 연다(보통 수 초). */
export const WAKE_GRACE_SEC = 5 * 60;
/** «안 보기 시작» 의 재료 중 tmux 의 마지막 열람 시각(@box_last_seen)에 더하는 값 — 도장 만료(TTL)와 같다. */
const SEEN_TTL_SEC = Math.round(PRESENCE_TTL_MS / 1000);

/** 판정 재료 — 목록 행·장부 행에서 뽑는다(순수 판정이 tmux·DB 를 모르게). */
export interface StopFacts {
  harness: string;
  /** 관측한 행인가(목록이 tmux 를 못 보면 DB 행을 observed:false 로 채운다) */
  observed: boolean;
  /** 상시 세션 */
  managed: boolean;
  /** 장부(desired) 행이 있나 — 꺼도 다시 열 수 있나 */
  hasState: boolean;
  /** 세션 종류(human·task·managed·app·login — 장부 행이 없으면 human) */
  kind: string;
  /** 하네스 대화 id 를 아나(이어 열기 좌표) */
  convMapped: boolean;
  /** 대화가 어디서 도나 — tui(pane 의 하네스) · chat(없앤 대화 모드로 열린 채 남은 세션) */
  runtime: "tui" | "chat";
  agentState: string;
  working: boolean;
  harnessWorking: boolean;
  awaiting: boolean;
  background: boolean;
  lastReport: ReportedState | null;
  /** 마지막 작업 시각(epoch초) */
  lastActive: number;
  /** tmux 에 새겨진 마지막 열람 시각(epoch초) — 게이트웨이를 다시 띄워도 남는다 */
  lastViewed: number;
  created: number;
}

export type StopState = "done" | "asking" | "exited";
/**
 * `net-clock` — #5043 상태 모름 안전망의 시계가 가는 중(StopMinutes.unknownMin). 매니지드는 그 값을 안 주므로 이 이유가 안 나온다.
 */
export type KeepWhy =
  | "unobserved" | "managed" | "no-state" | "kind" | "harness" | "runtime" | "no-conv"
  | "viewing" | "view-unknown" | "working" | "background" | "scheduled" | "sched-unknown" | "off" | "no-clock" | "clock" | "net-clock"
  | "stale-clock";
/** 판정은 끄라는데 집행이 멈춘 이유(stopOne · 집행 상한 · 작업 판별 · 한도 자동 이어감 대기). */
export type HoldWhy =
  | "jobs" | "jobs-unknown" | "turn-now" | "answered" | "asking-now" | "viewing-now" | "capped" | "failed" | "busy-sweep" | "moving"
  | "limit-wait" | "limit-unknown"
  | "reminded" | "remind-wait" | "remind-failed" | "remind-off" | "remind-screen";
/** stop 의 `net` = #5043 상태 모름 안전망이 끈다(StopMinutes.unknownMin) — 그 밖의 끄기에는 이 칸이 아예 없다. */
export type StopVerdict =
  | { act: "keep"; why: KeepWhy; state?: StopState; dueAt?: number }
  | { act: "stop"; state: StopState; since: number; dueAt: number; net?: true; stale?: StaleWhy };
/**
 * #5623 — 오래 남은 세션(staleMin)의 두 갈래. 원격 PC 는 둘 다, 매니지드는 background 갈래만 건다(#6174 — StopMinutes.staleBgOnly). 종전엔 둘 다 시간 제한 없이 남았다(2026-11-19 맥미니 실측: 23일 · 14일째).
 *  · background — 마지막 턴 끝 보고가 «백그라운드 작업 N개» 였다. 그 수는 턴이 끝날 때만 보고되어, 작업이 끝난 뒤에도 옛 값으로 굳는다.
 *  · no-conv    — 장부에 하네스 대화 id 가 없다(복제만 하고 말을 걸지 않은 세션 등). 끄면 그 대화로 다시 열 수 없다.
 *  집행(sweepSessionStopRule): background 는 그 컴퓨터에 실제로 도는 작업이 없으면 끄고, 있으면 그 세션에 확인 글을 보낸다.
 *   no-conv 는 끄지 않고 확인 글만 보낸다 — 세션이 한 번 답하면 대화 id 와 새 보고가 서서 그 뒤로는 평소 규칙이 맡는다.
 */
export type StaleWhy = "background" | "no-conv";

/**
 * 끄는 시각 — 분. 0 이면 그 상태는 끄지 않는다.
 *  unknownMin(#5043 · 원격 PC 전용) — claude 가 턴 끝 보고에 예약 셈을 안 실은 세션(옛 훅 · 마지막 보고가 «작업 중» 에서 멈춘 세션)은
 *   종전대로면 상한 없이 «예약 모름» 으로 남는다. 매니지드는 그런 세션을 옛 회수 시계가 맡지만(sessionsUnderStopRule 머리말) 원격 PC 엔
 *   그 시계가 없어(session-reaper.ts «범위 = 중앙 세션만») 영영 안 꺼진다. 이 값을 주면 마지막 활동·안 보기 시작 뒤 이만큼 지난 그 세션을
 *   «완료» 로 보고 끈다 — 집행 직전 화면 재확인(도는 턴 · 질문)과 작업 판정(살아 있는 셸 작업)은 그대로 지킨다.
 *   없거나 0 이면 종전과 같다(매니지드는 주지 않는다 — 무회귀).
 *  staleMin(#5623) — StaleWhy 머리말. 없거나 0 이면 그 세션은 시간 제한 없이 남는다.
 *  staleBgOnly(#6174 · 매니지드) — staleMin 을 «백그라운드» 갈래에만 건다. 대화 id 없는 세션은 종전대로 `no-conv` 로 남겨 옛 회수 시계가 맡는다
 *   (매니지드엔 그 시계가 있다 — 유휴 120분. 그 세션을 이 규칙이 «맡는다» 고 답하면 옛 시계가 손을 떼어 오히려 오래 남는다).
 */
export interface StopMinutes { doneMin: number; askingMin: number; unknownMin?: number; staleMin?: number; staleBgOnly?: boolean }

/**
 * (순수) 이 세션을 지금 끄나 — 사양 엣지 표 V1~V27(session-stop-rule.test.ts). 위에서부터 먼저 걸리는 것이 답이다.
 *  @param nowSec  지금(epoch초)
 */
export function stopVerdict(f: StopFacts, view: Pick<ViewState, "viewing" | "unknown" | "endedAtMs">, p: StopMinutes, nowSec: number): StopVerdict {
  // ① 범위 — 모르는 것·남의 관리 대상은 건드리지 않는다.
  if (!f.observed) return { act: "keep", why: "unobserved" };
  if (f.managed) return { act: "keep", why: "managed" };
  if (!f.hasState) return { act: "keep", why: "no-state" };
  if ((f.kind || "human") !== "human") return { act: "keep", why: "kind" };
  if (!STOP_RULE_HARNESSES.has(f.harness)) return { act: "keep", why: "harness" };
  if (f.runtime !== "tui") return { act: "keep", why: "runtime" };
  const stale = p.staleMin ?? 0;
  if (!f.convMapped && (!(stale > 0) || p.staleBgOnly)) return { act: "keep", why: "no-conv" };
  // ② 보는 중이면 어느 상태든 유지. 모르면(게이트웨이가 막 떴다) 보는 중으로 본다.
  if (view.viewing) return { act: "keep", why: "viewing" };
  if (view.unknown) return { act: "keep", why: "view-unknown" };
  // ③ 상태 — 작업이 질의·완료보다 앞선다(둘 다 참이면 끄지 않는 쪽).
  let state: StopState;
  const r = f.lastReport;
  if (f.agentState === "exited" && f.convMapped) state = "exited";
  else if (f.agentState === "exited") return { act: "keep", why: "no-conv" };   // #5623 — 하네스가 꺼진 대화 id 없는 세션엔 글을 받을 것이 없다
  else if (f.working || f.harnessWorking || f.agentState === "busy") return { act: "keep", why: "working" };
  else if (!f.convMapped) {
    //  #5623 — 대화 id 없는 세션: 쉬고 있고 아무도 안 본 지 staleMin 이 지났으면 확인 글을 보낼 차례다(끄지 않는다 — StaleWhy 머리말).
    //   질문을 띄운 채면 건드리지 않는다(그 글이 질문의 답으로 들어간다).
    if (f.awaiting || f.agentState === "waiting") return { act: "keep", why: "no-conv" };
    return staleClock(f, view, stale, nowSec, "no-conv");
  }
  else if (f.awaiting || f.agentState === "waiting") state = "asking";
  else {
    if (f.background || (r?.phase === "idle" && (r.bg ?? 0) > 0)) {
      return stale > 0 ? staleClock(f, view, stale, nowSec, "background") : { act: "keep", why: "background" };
    }
    if (r?.phase === "idle" && r.wake !== undefined) {
      if (r.wake > 0 && r.wake > nowSec - WAKE_GRACE_SEC) return { act: "keep", why: "scheduled" };
      if ((r.cron ?? 0) > 0) return { act: "keep", why: "scheduled" };
    }
    //  claude 는 예약(루프·반복 예약)을 갖는다 — 턴 끝 보고가 그걸 셌을 때만 «완료» 다. 옛 훅·옛 세션 호스트가 낸 보고엔 wake 칸이 없다.
    //  codex·agy 는 예약 도구가 없다 — 화면이 대기(idle)면 완료다(살아 있는 셸 작업은 집행 직전 프로세스 판정이 지킨다).
    //  #5043 — 상태 모름 안전망(unknownMin)이 있으면 그 시계로 «완료» 처럼 판정한다(StopMinutes 머리말). 없으면 종전대로 남긴다.
    if (f.harness === "claude" && !(r?.phase === "idle" && r.wake !== undefined)) {
      const net = p.unknownMin ?? 0;
      return net > 0 ? stopClock(f, view, "done", net, nowSec, true) : { act: "keep", why: "sched-unknown" };
    }
    state = "done";
  }
  const min = state === "asking" ? p.askingMin : p.doneMin;
  if (!(min > 0)) return { act: "keep", why: "off", state };
  return stopClock(f, view, state, min, nowSec, false);
}

/**
 * ④ 시계 — 시작 = 마지막 활동(없으면 마지막 보고 → 만든 시각)과 «안 보기 시작» 중 나중. «안 보기 시작» 은 이 게이트웨이가 본 끝과
 *  tmux 에 새겨진 마지막 열람(+ 도장 TTL) 중 나중이다(게이트웨이를 다시 띄워도 끝난 시각을 안다).
 *  상태 모름 안전망(net)도 **같은 시계**를 쓴다 — 다른 것은 분과 이유 이름뿐이다(#5043).
 */
function stopClock(
  f: StopFacts, view: Pick<ViewState, "endedAtMs">, state: StopState, min: number, nowSec: number, net: boolean,
): StopVerdict {
  const base = f.lastActive || (f.lastReport?.at ?? 0) || f.created || 0;
  const viewEnd = Math.max(Math.floor((view.endedAtMs || 0) / 1000), f.lastViewed > 0 ? f.lastViewed + SEEN_TTL_SEC : 0);
  const since = Math.max(base, viewEnd);
  if (!(since > 0)) return { act: "keep", why: "no-clock", state };
  const dueAt = since + min * 60;
  if (nowSec < dueAt) return { act: "keep", why: net ? "net-clock" : "clock", state, dueAt };
  return net ? { act: "stop", state, since, dueAt, net: true } : { act: "stop", state, since, dueAt };
}

/** #5623 — 오래 남은 세션의 시계. stopClock 과 같은 시작점(마지막 활동 · 안 보기 시작 중 나중)에서 staleMin 을 잰다. */
function staleClock(f: StopFacts, view: Pick<ViewState, "endedAtMs">, min: number, nowSec: number, why: StaleWhy): StopVerdict {
  const v = stopClock(f, view, "done", min, nowSec, false);
  if (v.act === "stop") return { ...v, stale: why };
  //  시계가 가는 중이면 원래 이유로 남긴다(로그 · 측정이 «왜 남았나» 를 종전 이름으로 읽게) — 다음 마감만 싣는다.
  return v.why === "clock" ? { act: "keep", why: "stale-clock", state: "done", dueAt: v.dueAt } : { act: "keep", why };
}

// ── 옛 회수 시계와의 경계 (#4697 T7) ─────────────────────────────────────────────────────────────────────────────────
//  매니지드에서 옛 회수 시계(유휴 120 · 붙음 240 · 작업 480분 · 메모리 압박 — session-reaper.ts)는 **이 규칙이 판정하는 세션에서 손을 뗀다.**
//  판정하는 세션 = stopVerdict 가 «범위 안이고 판정할 재료가 있다» 고 답한 세션이다: 끈다 · 보는 중 · 모름(게이트웨이가 막 뜸) · 작업 중 ·
//   백그라운드 · 예약 · 시계가 가는 중. 그 밖은 옛 시계가 그대로 맡는다 — grok·opencode·셸(하네스 밖) · 대화 id 없음 · 위탁·앱·로그인(사람 세션 아님) ·
//   대화창 런타임 · 예약을 모름(옛 훅으로 뜬 claude) · 그 상태의 시계를 관리자가 꺼 둠(0) · 시계 재료 없음.
//  ⚠ 둘이 한 세션을 함께 보면 옛 시계가 이 규칙이 지키는 세션(보는 중 · 예약 깨움 대기 — 상한 없음)을 240·120분에 죽인다. 반대로 이 규칙이
//   판정하지 않는 세션에서까지 옛 시계를 빼면 그 세션은 아무도 끄지 않는다(실측 2026-10-16: 옛 훅으로 뜬 claude 세션 둘이 39시간째 «예약 모름» 으로 남았다).
//  ⚠ 두 분(N·M)을 모두 0 으로 두면 이 규칙이 아무것도 판정하지 않으니 옛 시계가 모든 세션을 다시 맡는다 — 관리자가 쥔 되돌리기 손잡이다.
//  #6174 — «stale-clock» 도 이 규칙이 맡는다: 매니지드에서 그 이유는 «백그라운드» 세션의 24시간 시계가 가는 중이라는 뜻이다(staleBgOnly).
//   빼면 그 세션이 옛 시계로 넘어가, 백그라운드 작업이 도는 세션을 붙음 240분 · 작업 480분 시계가 끈다(종전엔 «background» 로 지켜지던 세션이다).
const RULE_DECIDES: ReadonlySet<KeepWhy> = new Set<KeepWhy>(["viewing", "view-unknown", "working", "background", "scheduled", "clock", "stale-clock"]);

/** (순수) 이 판정이 «이 규칙이 그 세션을 맡는다» 는 뜻인가 — 옛 회수 시계가 손을 떼는 조건(위 머리말). */
export function stopRuleDecides(v: StopVerdict): boolean {
  return v.act === "stop" || RULE_DECIDES.has(v.why);
}

/**
 * 이 판에서 이 규칙이 맡는 세션 id — 옛 회수기(session-reaper.ts)가 후보를 고르기 전에 묻는다. 테넌트 컨텍스트 안에서 부른다.
 *  셀프호스트(규칙이 안 도는 배포)면 늘 빈 집합이다 — 옛 회수기는 종전 그대로 돈다.
 *  @param policy  옛 회수기가 이미 읽은 같은 정책(N·M 을 거기서 읽는다 — 두 모듈이 정책을 따로 읽어 판이 갈리지 않게)
 */
export function sessionsUnderStopRule(
  live: ReadonlyArray<SessionInfo>,
  states: ReadonlyArray<{ id: string } & Partial<Pick<SessionState, "kind" | "claude_session_id">>>,
  managedIds: ReadonlySet<string>,
  policy: Partial<SessionReclaimPolicy>,
  over: Partial<Pick<StopRuleDeps, "enabled" | "view" | "now">> = {},
): ReadonlySet<string> {
  const enabled = over.enabled ?? (() => tmuxInSessionContainer(tenantSlug()));
  if (!enabled()) return new Set();
  const mins = stopMinutesOf(policy);
  if (!(mins.doneMin > 0) && !(mins.askingMin > 0)) return new Set();
  const view = over.view ?? ((id: string) => viewState(id));
  const nowSec = Math.floor((over.now ?? Date.now)() / 1000);
  const byId = new Map(states.map((s) => [s.id, s]));
  const out = new Set<string>();
  for (const s of live) {
    if (stopRuleDecides(stopVerdict(stopFactsOf(s, byId.get(s.id), managedIds), view(s.id), mins, nowSec))) out.add(s.id);
  }
  return out;
}

/** 목록 행 + 장부 행 → 판정 재료. 장부 행은 종류·대화 id 만 본다(옛 회수기는 id 만 든 행을 넘길 수 있다 — 그러면 «대화 id 없음»). */
export function stopFactsOf(s: SessionInfo, st: Partial<Pick<SessionState, "kind" | "claude_session_id">> | undefined, managedIds: ReadonlySet<string>): StopFacts {
  return {
    harness: s.harness || "",
    observed: (s as SessionInfo & { observed?: boolean }).observed !== false,
    managed: !!s.managed || managedIds.has(s.id),
    hasState: !!st,
    kind: st?.kind || "human",
    convMapped: !!st?.claude_session_id,
    runtime: openedInChatMode({ harness: s.harness, stamp: s.runtimeRaw }) ? "chat" : "tui",
    agentState: String(s.agentState || ""),
    working: !!s.working,
    harnessWorking: !!s.harnessWorking,
    awaiting: !!s.awaiting,
    background: !!s.background,
    lastReport: s.lastReport ?? null,
    lastActive: Number(s.lastActive) || 0,
    lastViewed: Number(s.lastViewed) || 0,
    created: Number(s.created) || 0,
  };
}

/**
 * (순수) 지금 관측한 facts 로 본 이 세션의 **실행 상태** — last_run_state 에 적는다(세션이 끝낸 자리를 안 거치고 꺼져도 이 값이 남아
 *  화면이 «꺼질 때 무슨 상태였나» 를 그린다). stopVerdict ③과 **같은 판별**이되 «보는 중/시계» 와 무관하다 — run 은 «끄느냐» 가 아니라
 *  «무슨 상태냐» 다. null = 가릴 수 없음(관측 못 함 · 하네스가 끝나 셸만 남음 — 그건 end_note harness_exit 의 몫).
 */
export function runStateFromFacts(f: StopFacts, nowSec: number): SessionLastRunState["run"] | null {
  if (!f.observed) return null;
  if (f.agentState === "exited") return null;
  if (f.working || f.harnessWorking || f.agentState === "busy") return "working";
  if (f.awaiting || f.agentState === "waiting") return "asking";
  const r = f.lastReport;
  if (f.background) return "bg";
  if (r?.phase === "idle" && (r.bg ?? 0) > 0) return "bg";
  if (r?.phase === "idle" && r.wake !== undefined) {
    if (r.wake > 0 && r.wake > nowSec - WAKE_GRACE_SEC) return "scheduled";
    if ((r.cron ?? 0) > 0) return "scheduled";
  }
  //  claude 는 예약 셈이 턴 끝 보고에 실렸을 때만 «완료» 를 확신한다(옛 훅·옛 호스트 보고엔 wake 칸이 없다) — 그 전엔 예약을 모를 수 있으니
  //   «완료» 로 적지 않는다(working 도 asking 도 아니면 상태를 비워 둔다 → 화면은 종전처럼 사유 모름으로, 거짓 완료를 안 만든다).
  if (f.harness === "claude" && !(r?.phase === "idle" && r.wake !== undefined)) return null;
  return "done";
}

/** 매니지드의 «오래 남은 백그라운드 세션» 을 다시 보는 간격(분)의 기본값 — 원격 PC(node_stop_stale_minutes)와 같은 24시간. */
export const STOP_STALE_MIN_DEFAULT = 1440;

/**
 * 끄는 시각(분)을 정책에서 읽는다 — 정책이 모르는 칸이면 기본값.
 *  #6174 — stop_stale_minutes 가 0 보다 크면 staleMin 을 «백그라운드» 갈래에만 싣는다(staleBgOnly). 0 이면 두 칸을 아예 싣지 않는다
 *   (종전 모양 그대로 — 백그라운드 세션은 시간 제한 없이 남는다).
 */
export function stopMinutesOf(p: Partial<SessionReclaimPolicy>): StopMinutes {
  const n = Number(p.stop_done_minutes), m = Number(p.stop_asking_minutes), st = Number(p.stop_stale_minutes);
  const stale = Number.isFinite(st) && st >= 0 ? st : STOP_STALE_MIN_DEFAULT;
  return {
    doneMin: Number.isFinite(n) && n >= 0 ? n : 3, askingMin: Number.isFinite(m) && m >= 0 ? m : 60,
    ...(stale > 0 ? { staleMin: stale, staleBgOnly: true } : {}),
  };
}

// ── 집행 ─────────────────────────────────────────────────────────────────────────────────────────

/** 시험 seam — 기본값은 전부 프로덕션 경로다. */
export interface StopRuleDeps {
  saveCodexCache?: (row: SessionState) => Promise<void>;
  /** 이 배포(테넌트)에서 이 규칙을 도나 — 기본: 매니지드(세션 컨테이너 안 tmux)만 */
  enabled: () => boolean;
  loadPolicy: () => Promise<Partial<SessionReclaimPolicy>>;
  /** 지금 떠 있는 세션 — recent 면 조금 전에 읽은 목록이어도 된다(끌 것이 있나 거르는 첫 물음). */
  listLive: (o?: { recent?: boolean }) => Promise<SessionInfo[]>;
  listStates: () => Promise<SessionState[]>;
  listManaged: () => Promise<Array<{ session_id: string | null }>>;
  view: (id: string) => ViewState;
  /** ⑥ 하네스가 띄운 작업 — 있음(jobs) · 판정 불가(unknown). 둘 다 이번 판엔 끄지 않는다. */
  jobVerdicts: (ids: ReadonlySet<string>) => Promise<JobVerdicts>;
  capture: (id: string) => Promise<string>;
  /**
   * #6174 — 화면을 읽기 전에, 붙은 클라이언트 없이 못 쓰는 크기로 줄어든 창을 되돌린다(terminal/window-heal.ts). 되돌렸으면 true —
   *  하네스가 화면을 다시 그릴 때까지 잠깐 기다린 뒤 읽는다. 선택 — 안 주면 하지 않는다(원격 PC 판은 게이트웨이의 tmux 가 그 컴퓨터에 닿지 않는다).
   *  ⚠ 이 걸음이 없으면 끄기 직전 화면 재확인(도는 턴 · 질문 · 쓰다 만 글)이 «…» 한 글자를 보고 통과한다.
   */
  heal?: (id: string) => Promise<boolean>;
  /** #4810 — claude 가 한도 자동 이어감을 걸어 두고 기다리는 중인가(대화 기록 끝). 없으면 null · 못 읽으면 던진다(이번 판엔 안 끈다). */
  quotaWait: (s: SessionInfo, nowMs: number) => Promise<QuotaWait | null>;
  keys: (id: string, key: string) => Promise<void>;
  saveNote: (id: string, note: SessionStopNote) => Promise<unknown>;
  /** #4783 후속 — 관측한 실행 상태를 적는다(run 이 바뀌었을 때만 부른다). 선택 — 안 주면 실행 상태를 안 적는다(옛 시험 무회귀). */
  markLastRun?: (id: string, s: SessionLastRunState) => Promise<unknown>;
  reap: (id: string) => Promise<void>;
  /**
   * #5623 — 오래 남은 세션에 확인 글을 보낸다(STALE_REMINDER_TEXT). 선택 — 안 주면 그 세션은 종전대로 남는다(«remind-off»).
   *  보는 사람이 있으면 던져야 한다(그 사람의 입력칸에 글이 끼어든다) — 원격 PC 판은 끄기와 같은 «직전 확인» 을 건다.
   */
  remind?: (id: string, text: string, why: StaleWhy) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** #6704 — 이 가운데 컴퓨터를 옮기기로 한 세션. 이동 장부가 없는 자리면 빈 목록이다. */
  leaving: (ids: string[]) => Promise<string[]>;
  /** 다음 마감에 이 테넌트를 다시 판정하도록 깨움을 건다(시험은 끈다) */
  arm: (dueAtSec: number) => void;
  /**
   * #5043 — 한 판의 자리 이름(겹침 막기 · 작업/한도 대기 보호의 열쇠). 기본은 테넌트. 원격 PC 판은 «테넌트 + 그 컴퓨터» 로 준다 —
   *  같은 테넌트의 매니지드 판과 컴퓨터 판들이 서로를 «이미 도는 중» 으로 막지 않게.
   */
  scopeKey?: () => string;
  /** #5043 — 정책에서 분을 읽는 법. 기본은 stopMinutesOf(매니지드 N·M). 원격 PC 판은 그 컴퓨터의 유효값(상태 모름 안전망 포함)을 준다. */
  minutesOf?: (policy: Partial<SessionReclaimPolicy>) => StopMinutes;
  /** #5043 — 끈 판 로그에 함께 남길 칸(원격 PC 판은 그 컴퓨터 id). */
  logCtx?: Record<string, unknown>;
}

/** 한 판의 결과 — CP 하우스키핑 틱·요청 정비 로그가 이 모양을 그대로 찍는다. */
export interface StopRuleResult {
  enabled: boolean;
  why?: string;
  doneMin?: number;
  askingMin?: number;
  /** #5043 — 상태 모름 안전망(분). 원격 PC 판에만 있다. */
  unknownMin?: number;
  scanned: number;
  /** net = #5043 상태 모름 안전망이 끈 세션(그 밖엔 칸이 없다). */
  stopped: Array<{ id: string; state: StopState; idleSec: number; draft: boolean; question: StopQuestion["kind"] | null; net?: true }>;
  /** #5623 — 이번 판에 확인 글을 보낸 세션. */
  reminded?: Array<{ id: string; why: StaleWhy; idleSec: number }>;
  /** 남겨 둔 이유별 수 */
  kept: Partial<Record<KeepWhy | HoldWhy, number>>;
  /**
   * #4697 — 이유별로 가장 오래 논 세션(마지막 활동 → 지금, 초). 7일 측정이 «같은 세션이 며칠째 그 이유로 남는가» 를 본다 — 규칙이 맡은 세션은
   *  옛 시계가 손을 떼므로(session-reaper.ts), 이 규칙이 못 끄는 채 굳는 세션(보는 중 · 작업 중 · 판정 불가 …)은 여기서만 보인다(격리 리뷰).
   */
  keptOldest?: Partial<Record<KeepWhy | HoldWhy, { id: string; idleSec: number }>>;
  /** 다음 마감까지 남은 초(없으면 없음) */
  nextDueInSec?: number;
}

/** 테넌트마다 한 판씩만 — 요청 정비·CP 틱·마감 깨움이 겹쳐도 같은 세션을 두 번 끄지 않는다. */
const inFlight = new Set<string>();
const tenantKey = (): string => String(currentTenant()?.id ?? "");

/** 질문 탭을 넘길 때 화면이 다시 그려지기를 기다리는 시간 — 실측(2.1.300)에서 0.8초면 넘친다. */
const TAB_SETTLE_MS = 600;
/** claude AskUserQuestion 은 질문을 최대 4개까지 한 번에 묻는다(도구 설명). */
const MAX_TABS = 4;
/**
 * 한 판에 끄는 세션 수 상한(격리 리뷰 — 폭발 반경). 롤 직후 첫 판은 «3분 넘게 놀던» 세션을 한 테넌트에서 한꺼번에 만난다.
 *  판정이 틀렸다면(#2258 — 가드 없는 갈래가 살아 있는 세션 ~24개를 지웠다) 그 판 하나가 전부를 끈다. 넘친 것은 곧 다음 판(5초 뒤 깨움)이 잇는다.
 */
export const MAX_STOPS_PER_SWEEP = 10;
/** 하네스가 띄운 작업이 살아 있던 세션은 이만큼 다시 재지 않는다 — 30초마다 컨테이너 프로브를 맞지 않게(옛 회수기는 5분 간격). */
export const JOB_HOLD_MS = 3 * 60_000;
/** #5623 — 한 판에 보내는 확인 글 수의 상한. 글 하나가 그 세션에서 모델 턴 하나를 돈다(오래 쉰 세션은 대화가 길다). */
export const MAX_REMINDS_PER_SWEEP = 2;
/**
 * #5623 — 확인 글을 보낸(또는 보내려다 실패한) 세션을 다시 건드리지 않는 시간의 바닥. 글이 닿으면 마지막 활동이 지금으로 옮겨져 시계가 스스로
 *  staleMin 을 다시 세지만, 닿지 않았을 때(로그인 화면 · 배달 실패) 매 판(1분)마다 다시 보내지 않게 한다. 실제 대기는 max(이 값, staleMin)다.
 */
export const REMIND_RETRY_MIN_MS = 60 * 60_000;
/**
 * 확인 글의 머리말 — 이 글은 사람이 한 말이 아니라 라이블리가 넣은 글이다. 대화창 · 세션 줄의 «내가 마지막으로 한 말» · 질문 목록 · 대화 검색이
 *  이 머리말로 알아봐 사람 말로 세지 않는다(#6174 — 종전엔 세션 주인의 말풍선으로 섰다). 머리말을 바꾸면 그 잣대들도 함께 바꾼다:
 *   · terminal/terminal-transcript.ts INJECTED_RE — 질문 목록 · 대화 검색 색인
 *   · v6/session-log-store.ts TITLE_INJECTED — 세션 제목(과 그 제목으로 짓는 이름)
 *   · web/lib/ask-text.ts INJECTED_RE — 세션 줄의 «내가 마지막으로 한 말»
 *   · web/session-trail.ts AUTO_CHECK_RE — 대화창(구분선) · 발자취
 *   · kit/hooks/prompt-origin.mjs INJECTED_PROMPT_RE(와 plugins/lively/hooks 사본) — 사람 말에 반응하는 조직 훅
 *  session-stop-rule-auto-say.test 가 이 잣대들을 이 글에 대조한다.
 */
export const STALE_REMINDER_HEAD = "[라이블리 자동 확인]";
/**
 * #5623 — 확인 글. 새 일을 시키지 않는다: 도는 작업이 아직 필요한지 보고, 필요 없으면 끄고, 한 줄로 답하게 한다.
 *  답이 끝나면 턴 끝 보고가 새 백그라운드 수 · 대화 id 를 올리고, 그 뒤는 평소 규칙(완료 + 안 봄 N분)이 맡는다.
 */
export const STALE_REMINDER_TEXT =
  STALE_REMINDER_HEAD + " 이 세션은 오랫동안 아무도 보지 않았습니다. 새 작업을 시작하지 말고 다음만 해 주세요. "
  + "① 이 세션이 띄워 둔 백그라운드 작업(셸 · 서버 · 감시 · 예약)이 아직 필요한지 확인합니다. "
  + "② 필요 없으면 그 작업을 끕니다. ③ 필요하면 그대로 둡니다. "
  + "④ 무엇을 껐고 무엇을 왜 남겼는지 한 줄로 답합니다. 띄워 둔 작업이 없으면 «없음» 이라고만 답합니다.";
/** 테넌트·세션 → 작업 보호가 풀리는 시각(ms). */
const remindHold = new Map<string, number>();
const jobHold = new Map<string, number>();
/**
 * #4810 — 한도 자동 이어감을 기다리던 세션은 이만큼 다시 재지 않는다(대화 기록 끝 1MB 를 30초마다 읽지 않게). 대기는 보통 몇 시간이고
 *  끝나는 길은 셋이다: 풀려서 이어 감(새 턴이 «작업 중» 보고를 낸다 — 다시 잴 일이 없다) · 사람이 접음(Esc) · 늦게 깸(Enter 대기).
 *  뒤의 둘은 이 간격만큼 늦게 알아챈다 — 몇 시간 기다린 세션에서 5분은 작다.
 */
export const QUOTA_RECHECK_MS = 5 * 60_000;
/**
 * 대화 기록을 연달아 이만큼 못 읽고 **그리고** 첫 실패에서 QUOTA_UNKNOWN_FOLD_MS 가 지나면(중계 장애가 길다) 대기 없음으로 보고 종전대로 끈다 —
 *  못 읽는 세션이 영영 남지 않게. 횟수만 세면 판이 30초마다 돌아 1분 만에 접힌다(격리 리뷰) — 그 1~2분짜리 중계 장애가 바로 이번 사고를 다시 낸다.
 *  시간 조건은 T7 판정 불가 보류(유휴 틱 5분 × 3 ≈ 10분)와 같은 크기로 맞췄다. «연달아» 는 실패 사이가 FOLD 안이라는 뜻이다 — 그보다 오래
 *  조용했다가 난 실패는 새로 센다(띄엄띄엄 난 실패 셋을 이어 붙여 곧바로 접지 않게 — 격리 리뷰 2차).
 */
export const QUOTA_UNKNOWN_MAX = 3;
export const QUOTA_UNKNOWN_FOLD_MS = 10 * 60_000;
/** 못 읽은 세션은 이만큼 뒤에 다시 읽는다 — 30초 판마다 DB·중계·작업 판정을 다시 치지 않게(접기 전 약 10번). */
export const QUOTA_UNKNOWN_RETRY_MS = 60_000;
/** 테넌트·세션 → 한도 대기 보호가 풀리는 시각(ms)과 그동안 셀 이유(대기 · 못 읽음). */
const limitHold = new Map<string, { until: number; why: "limit-wait" | "limit-unknown" }>();
/** 테넌트·세션 → 대화 기록을 연달아 못 읽은 횟수·첫 실패·마지막 실패 시각(ms). 판정되면 지운다 · 한 시간 넘게 안 갱신된 것은 판마다 버린다(메모리). */
const quotaUnknown = new Map<string, { n: number; first: number; at: number }>();
/** 테넌트·세션 → 마지막으로 로그에 남긴 대기 사건의 시각(ms) — 같은 대기를 5분마다 다시 찍지 않게. 상한이 지나면 버린다. */
const limitSeen = new Map<string, number>();

/** 하네스를 띄운 시각(ms) = tmux 세션을 만든 시각(#{session_created}, 초) — 그보다 앞선 대기 줄은 그 전 프로세스의 것이다(다시 띄우면 대기가 사라진다). */
export function launchedAtMsOf(s: Pick<SessionInfo, "created">): number {
  return (Number(s.created) || 0) * 1000;
}
/** 기본 «한도 대기» 재료 — 대화 기록 끝을 읽는 함수에 띄운 시각·지금을 넘긴다(읽는 함수는 시험 seam). */
export function defaultQuotaWait(read: typeof readQuotaWait = readQuotaWait): StopRuleDeps["quotaWait"] {
  return (s, nowMs) => read(s.id, { launchedAtMs: launchedAtMsOf(s), nowMs });
}

/**
 * #6174 — 중앙(매니지드) 세션에 확인 글을 보낸다. 사람이 대화창에서 보낸 글과 같은 통로(deliverPrompt → 아웃박스)로 넣는다 — 배달자가 입력창을
 *  확인하고 넣는다. 실행 이력에는 «자동 확인» 으로 따로 남지만, 대화 원문에서는 사람의 말과 같은 모양이고 구분은 본문 머리말 «[라이블리 자동 확인]» 뿐이다.
 *  · 장부에 주인이 없는 세션엔 보내지 않는다(던진다 — 부르는 쪽이 «remind-failed» 로 세고 대기 뒤 다시 본다). 주인은 «장부 행이 있는 세션» 의 가드다.
 *  · 같은 글이 그 세션의 큐에 **아직 남아 있으면**(넣지 못한 채 대기 · 실패) 새로 넣지 않는다. 재전송을 막는 기억(remindHold)은 프로세스 메모리라
 *    게이트웨이를 다시 띄우거나 두 프로세스가 함께 돌면 지워진다 — 로그인 화면에 멈춘 세션에 같은 글이 판마다 쌓이지 않게 큐를 본다.
 */
export async function remindCentralSession(
  id: string, text: string,
  io: {
    owner?: (id: string) => Promise<string | null | undefined>;
    pending?: (id: string, text: string) => Promise<boolean>;
    deliver?: (id: string, text: string) => Promise<unknown>;
  } = {},
): Promise<void> {
  const owner = await (io.owner ?? (async (sid: string) => (await getSessionState(sid))?.owner))(id);
  if (!owner) throw new Error("세션 주인을 모른다 — 확인 글을 보낼 수 없다");
  const pending = io.pending ?? (async (sid: string, t: string) => (await import("./session-outbox.js").then((m) => m.listOutbox(sid))).some((r) => r.text === t));
  if (await pending(id, text)) {
    logger.info({ id }, "하네스 종료 규칙: 같은 확인 글이 이미 큐에 있다 — 새로 넣지 않는다(#6174)");
    return;
  }
  const deliver = io.deliver ?? (async (sid: string, t: string) => (await import("../terminal/deliver-prompt.js")).deliverPrompt(sid, t, { source: "system" }));
  await deliver(id, text);
}

function defaultDeps(): StopRuleDeps {
  return {
    saveCodexCache: async row => {
      if (!tmuxInSessionContainer(tenantSlug()) || !row.owner || !row.claude_session_id) return;
      const slug = memberSlug(row.owner);
      if (!row.id.startsWith(`box-${slug}-`)) return;
      const osUser = await resolveMemberOsUser(slug);
      if (osUser) await codexResumeCache({ osUser, sessionId: row.id }, "save", row.claude_session_id);
    },
    enabled: () => tmuxInSessionContainer(tenantSlug()),
    loadPolicy: async () => (await getRuntimeConfig()).session_reclaim_policy,
    listLive: (o) => listCentralSessions(o),
    listStates: () => listAllSessionStates(),
    listManaged: () => listManagedSessions(),
    view: (id) => viewState(id),
    jobVerdicts: (ids) => liveJobVerdicts(ids),
    capture: (id) => tmux(["capture-pane", "-t", id, "-p", "-e"]),
    //  테넌트 컨텍스트 안에서만(운영의 판은 늘 그 안에서 돈다 — 이 함수 머리말). 밖에서 부른 판(시험)은 실물 tmux 를 건드리지 않는다.
    heal: (id) => (currentTenant() ? healTinyWindow(id) : Promise.resolve(false)),
    quotaWait: defaultQuotaWait(),
    keys: async (id, key) => { await tmuxQuiet(["send-keys", "-t", id, key]); },
    saveNote: (id, note) => setSessionStopNote(id, note),
    markLastRun: (id, s) => markSessionLastRunState(id, s),
    reap: (id) => reapCentralSession(id),
    //  #6174 — 오래 남은 백그라운드 세션에 확인 글을 보낸다(remindCentralSession 머리말).
    remind: (id, text) => remindCentralSession(id, text),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    leaving: async (ids) => (await gatewayCapability("trackedSession")?.leaving(ids)) ?? [],
    arm: (dueAtSec) => armStopTimer(dueAtSec),
  };
}

/**
 * 한 테넌트를 한 판 판정·집행한다. **테넌트 컨텍스트 안에서** 부른다(요청 정비 · CP 하우스키핑 틱 · 마감 깨움).
 *  실패는 던지지 않고 결과에 센다 — 정비 한 판이 다음 판을 막지 않는다.
 */
export async function sweepSessionStopRule(over: Partial<StopRuleDeps> = {}): Promise<StopRuleResult> {
  const d: StopRuleDeps = { ...defaultDeps(), ...over };
  const kept: StopRuleResult["kept"] = {};
  const count = (k: keyof StopRuleResult["kept"]): void => { kept[k] = (kept[k] ?? 0) + 1; };
  const oldest: NonNullable<StopRuleResult["keptOldest"]> = {};
  const noteOldest = (k: keyof StopRuleResult["kept"], id: string, idleSec: number): void => {
    const o = oldest[k];
    if (!o || idleSec > o.idleSec) oldest[k] = { id, idleSec: Math.max(0, Math.round(idleSec)) };
  };
  if (!d.enabled()) return { enabled: false, why: "self-hosted", scanned: 0, stopped: [], kept };
  const key = d.scopeKey ? d.scopeKey() : tenantKey();
  if (inFlight.has(key)) { count("busy-sweep"); return { enabled: true, why: "in-flight", scanned: 0, stopped: [], kept }; }
  inFlight.add(key);
  try {
    //  정책은 회수기와 같은 테넌트별 캐시(30초)로 읽는다. 시험이 읽는 법을 바꿔 끼우면 캐시를 거치지 않는다(시험끼리 값이 새지 않게).
    const policy = over.loadPolicy
      ? normalizeSessionReclaimPolicy(await over.loadPolicy())
      : await effectiveSessionReclaimPolicy(async () => normalizeSessionReclaimPolicy(await d.loadPolicy()));
    const mins = d.minutesOf ? d.minutesOf(policy) : stopMinutesOf(policy);
    if (!(mins.doneMin > 0) && !(mins.askingMin > 0) && !((mins.unknownMin ?? 0) > 0)) return { enabled: false, why: "policy-off", ...mins, scanned: 0, stopped: [], kept };
    const [recent, states, managed] = await Promise.all([d.listLive({ recent: true }), d.listStates(), d.listManaged()]);
    const byId = new Map(states.map((s) => [s.id, s]));
    const managedIds = new Set(managed.map((m) => m.session_id).filter((x): x is string => !!x));
    //  #6820 — 정비가 함께 쓰는 목록으로 먼저 거르고, 끌 것이 보이면 새로 읽은 목록으로 처음부터 다시 판정한다.
    let live = recent, nowSec = Math.floor(d.now() / 1000);
    if (recent.some((s) => stopVerdict(stopFactsOf(s, byId.get(s.id), managedIds), d.view(s.id), mins, nowSec).act !== "keep")) {
      live = await d.listLive(); nowSec = Math.floor(d.now() / 1000);
    }
    const due: Array<{ s: SessionInfo; state: StopState; since: number; net: boolean; stale?: StaleWhy }> = [];
    let nextDue = Infinity;
    //  #4783 후속 — 관측한 실행 상태가 바뀌었으면 적는다(세션이 어떤 길로 꺼져도 이 값이 남는다). run 이 그대로면 안 쓴다(매 틱 전수 UPDATE 를 피한다).
    const runWrites: Array<Promise<unknown>> = [];
    for (const s of live) {
      const f = stopFactsOf(s, byId.get(s.id), managedIds);
      const run = runStateFromFacts(f, nowSec);
      const prevRun = byId.get(s.id)?.last_run_state?.run ?? null;
      if (run && run !== prevRun && d.markLastRun) runWrites.push(d.markLastRun(s.id, { at: nowSec, run }).catch(() => undefined));
      const v = stopVerdict(f, d.view(s.id), mins, nowSec);
      if (v.act === "keep") {
        count(v.why);
        noteOldest(v.why, s.id, nowSec - (f.lastActive || (f.lastReport?.at ?? 0) || f.created || nowSec));
        if ((v.why === "clock" || v.why === "net-clock" || v.why === "stale-clock") && v.dueAt) nextDue = Math.min(nextDue, v.dueAt);
        continue;
      }
      due.push({ s, state: v.state, since: v.since, net: v.net === true, ...(v.stale ? { stale: v.stale } : {}) });
    }
    if (runWrites.length) await Promise.allSettled(runWrites);   // best-effort — 실행 상태 기록이 집행을 막지 않는다
    //  #6704 — 컴퓨터를 옮기기로 한 세션은 옮기는 쪽이 끝낸다. 파일을 담는 사이 여기서 끄면 그 이동이 처음부터 다시 돈다.
    const moving = new Set(await d.leaving(due.map((x) => x.s.id)).catch(() => []));
    for (const x of due) if (moving.has(x.s.id)) { count("moving"); noteOldest("moving", x.s.id, nowSec - x.since); }
    if (moving.size) due.splice(0, due.length, ...due.filter((x) => !moving.has(x.s.id)));
    //  ⑥ 하네스가 띄운 작업(셸·빌드)이 살아 있으면 끄지 않는다 — 회수기와 같은 판별자(#2652). 판정 자체가 실패하면 **이번 판은 아무것도 안 끈다**
    //   (회수기는 «방어를 멈추지 않으려고» 종전대로 진행하지만, 이 규칙은 메모리 압박 방어가 아니라 «끝난 것을 치우는» 일이라 한 판 미뤄도 된다).
    //   세션 하나를 판정하지 못했으면(프로브 실패·타임아웃·빈 표) **그 세션만** 이번 판에 안 끈다(jobs-unknown — 격리 리뷰: 회수기처럼 «작업 없음» 으로
    //   접으면 `nohup … &` 로 띄운 서버가 3분 만에 죽는다). 작업이 살아 있던 세션은 JOB_HOLD_MS 동안 다시 재지 않는다.
    const nowMs = d.now();
    const holdKey = (id: string): string => key + "\u0000" + id;
    for (const [k, until] of jobHold) if (until <= nowMs) jobHold.delete(k);
    for (const [k, until] of remindHold) if (until <= nowMs) remindHold.delete(k);
    for (const [k, h] of limitHold) if (h.until <= nowMs) limitHold.delete(k);
    for (const [k, u] of quotaUnknown) if (nowMs - u.at > 3_600_000) quotaUnknown.delete(k);   // 메모리 정리 — 셈 규칙(공백 재시작)은 judgeQuotaWait 가 맡는다
    for (const [k, atMs] of limitSeen) if (nowMs - atMs > QUOTA_WAIT_MAX_MS) limitSeen.delete(k);
    //  보호 중인 세션은 프로브·화면·대화 기록 어느 것도 다시 재지 않는다 — 작업 보호(3분)가 한도 대기 보호보다 앞선다(둘 다면 작업으로 센다).
    //  #5623 — 확인 글을 보낸 세션은 그 대기 동안 다시 재지 않는다(오래 남은 세션 갈래 한정 · 그 안에서는 작업 보호보다 앞선다 — 도는 작업이 있어 글을 보낸 세션이다).
    //  #6174 — 확인 글 대기는 **오래 남은 세션 갈래의 판정에만** 건다. 글에 답해 평소 상태(완료 · 질의)가 된 세션까지 붙잡으면, 작업을 끄고
    //   «완료» 가 된 세션이 대기(24시간)가 풀릴 때까지 남는다(2026-12-13 운영 실측 — 확인 글 머리말의 «그 뒤는 평소 규칙이 맡는다» 와 어긋났다).
    const heldWhy = (x: { s: SessionInfo; stale?: StaleWhy }): "remind-wait" | "jobs" | "limit-wait" | "limit-unknown" | null =>
      x.stale && remindHold.has(holdKey(x.s.id)) ? "remind-wait" : jobHold.has(holdKey(x.s.id)) ? "jobs" : limitHold.get(holdKey(x.s.id))?.why ?? null;
    for (const x of due) { const w = heldWhy(x); if (w) { count(w); noteOldest(w, x.s.id, nowSec - x.since); } }
    const toJudge = due.filter((x) => !heldWhy(x));
    //  상한은 프로브 **앞**에서도 건다 — 롤 직후처럼 후보가 많을 때 전부를 동시에 컨테이너 프로브하지 않게(격리 리뷰). 오래 논 것부터 본다.
    let capped = false;
    toJudge.sort((a, b) => a.since - b.since);
    for (const x of toJudge.splice(MAX_STOPS_PER_SWEEP * 2)) { count("capped"); noteOldest("capped", x.s.id, nowSec - x.since); capped = true; }
    let verdicts: JobVerdicts = { jobs: new Set(), unknown: new Set() };
    if (toJudge.length) {
      try { verdicts = await d.jobVerdicts(new Set(toJudge.map((x) => x.s.id))); }
      catch (e) {
        logger.warn({ err: e, candidates: toJudge.length, ...(d.logCtx ?? {}) }, "하네스 종료 규칙: 작업 판정 실패 — 이번 판은 끄지 않는다");
        for (const x of toJudge) { count("jobs-unknown"); noteOldest("jobs-unknown", x.s.id, nowSec - x.since); }
        toJudge.length = 0;
      }
    }
    const stopped: StopRuleResult["stopped"] = [];
    const reminded: NonNullable<StopRuleResult["reminded"]> = [];
    //  #5623 — 확인 글 보내기. 보낸 뒤(또는 실패 뒤)엔 max(staleMin, 바닥) 동안 다시 건드리지 않는다. 글이 닿으면 마지막 활동이 지금으로 옮겨진다.
    const remindWaitMs = Math.max(REMIND_RETRY_MIN_MS, (mins.staleMin ?? 0) * 60_000);
    const remindOne = async (s: SessionInfo, why: StaleWhy, since: number): Promise<void> => {
      if (!d.remind) { count("remind-off"); noteOldest("remind-off", s.id, nowSec - since); return; }
      if (reminded.length >= MAX_REMINDS_PER_SWEEP) { count("capped"); noteOldest("capped", s.id, nowSec - since); capped = true; return; }
      const v = d.view(s.id);
      if (v.viewing || v.unknown) { count("viewing-now"); noteOldest("viewing-now", s.id, nowSec - since); return; }
      //  화면을 먼저 본다 — 입력칸에 쓰다 만 글이 있으면 확인 글이 그 뒤에 붙어 **사람의 글과 한 메시지로 나간다**(2026-11-23 실측: 14일 쉰
      //   세션의 입력칸에 쓰다 만 글이 있었다). 도는 턴 · 떠 있는 질문도 같다. 그런 세션은 건드리지 않고 남긴다 — 화면을 못 읽어도 보내지 않는다.
      try {
        await healBeforeRead(d, s.id);
        const cap = captureOf(await d.capture(s.id));
        const blocked = screenRunning(cap, harnessIo(s.harness)?.run ?? null) || screenAsks(cap) || !!clampDraft(draftFromScreen(s.harness, cap));
        if (blocked) { count("remind-screen"); noteOldest("remind-screen", s.id, nowSec - since); remindHold.set(holdKey(s.id), nowMs + REMIND_RETRY_MIN_MS); return; }
      } catch (e) {
        count("remind-failed"); noteOldest("remind-failed", s.id, nowSec - since);
        remindHold.set(holdKey(s.id), nowMs + REMIND_RETRY_MIN_MS);
        logger.warn({ err: e, id: s.id, why, ...(d.logCtx ?? {}) }, "하네스 종료 규칙: 확인 글 보내기 전 화면을 못 읽었다(보내지 않는다)");
        return;
      }
      remindHold.set(holdKey(s.id), nowMs + remindWaitMs);
      try {
        await d.remind(s.id, STALE_REMINDER_TEXT, why);
        reminded.push({ id: s.id, why, idleSec: Math.max(0, nowSec - since) });
        count("reminded");
      } catch (e) {
        count("remind-failed"); noteOldest("remind-failed", s.id, nowSec - since);
        logger.warn({ err: e, id: s.id, why, ...(d.logCtx ?? {}) }, "하네스 종료 규칙: 확인 글 보내기 실패(대기 뒤 다시)");
      }
    };
    for (const { s, state, since, net, stale } of toJudge) {
      //  #5623 — 대화 id 없는 세션은 끄지 않는다(다시 열 수 없다) — 확인 글만. 작업 판정과 무관하다.
      if (stale === "no-conv") { await remindOne(s, stale, since); continue; }
      if (verdicts.jobs.has(s.id)) {
        //  #5623 — 오래 남은 세션에 실제로 도는 작업이 있으면 끄지 않고 그 세션에 묻는다. 그 밖의 세션은 종전대로 작업 보호(3분).
        if (stale === "background") { await remindOne(s, stale, since); continue; }
        count("jobs"); noteOldest("jobs", s.id, nowSec - since); jobHold.set(holdKey(s.id), nowMs + JOB_HOLD_MS); continue;
      }
      if (verdicts.unknown.has(s.id)) { count("jobs-unknown"); noteOldest("jobs-unknown", s.id, nowSec - since); continue; }
      if (stopped.length >= MAX_STOPS_PER_SWEEP) { count("capped"); noteOldest("capped", s.id, nowSec - since); capped = true; continue; }
      try {
        // 백업 중 다시 일을 시작하거나 사람이 돌아올 수 있다. 화면·접속 여부 최종 확인은 반드시 이 뒤에 한다.
        const row = byId.get(s.id);
        if (state === "done" && s.harness === "codex" && row?.harness === "codex" && row.kind === "human"
            && !row.node_id && !row.incognito && !row.read_only && row.claude_session_id && row.owner === s.owner) {
          await d.saveCodexCache?.(row).catch(() => {});
        }
        const out = await stopOne(d, s, state, holdKey(s.id));
        //  낡은 질의 표식으로 «답이 났다(answered)» 에 영영 걸리는 세션도 여기서 보인다(재검토 C).
        if (out.skip) {
          count(out.skip); noteOldest(out.skip, s.id, nowSec - since);
          if (out.skip === "limit-wait" && out.wait) holdQuotaWait(holdKey(s.id), s.id, out.wait, nowMs);
          if (out.skip === "limit-unknown") limitHold.set(holdKey(s.id), { until: nowMs + QUOTA_UNKNOWN_RETRY_MS, why: "limit-unknown" });
          continue;
        }
        stopped.push({ id: s.id, state, idleSec: Math.max(0, nowSec - since), draft: !!out.note.draft, question: out.note.question?.kind ?? null, ...(net ? { net: true as const } : {}) });
      } catch (e) {
        count("failed");
        noteOldest("failed", s.id, nowSec - since);
        logger.warn({ err: e, id: s.id, state, ...(d.logCtx ?? {}) }, "하네스 종료 규칙: 끄기 실패(다음 판에 다시)");
      }
    }
    //  상한에 걸려 남긴 세션은 곧바로 다음 판이 잇는다(깨움 하한 5초).
    if (capped) nextDue = Math.min(nextDue, nowSec);
    const nextDueInSec = Number.isFinite(nextDue) ? Math.max(0, nextDue - nowSec) : undefined;
    if (nextDueInSec !== undefined) d.arm(nextDue);
    const result: StopRuleResult = {
      enabled: true, ...mins, scanned: live.length, stopped, kept,
      ...(reminded.length ? { reminded } : {}),
      ...(Object.keys(oldest).length ? { keptOldest: oldest } : {}),
      ...(nextDueInSec !== undefined ? { nextDueInSec } : {}),
    };
    //  끈 판은 무엇을 왜 껐는지 남긴다(#2652 교훈 — 개수만 남긴 로그는 사후에 아무것도 못 판다). 아무것도 안 끈 판은 조용히(30초마다 돈다).
    //  #4697 — 어느 워크스페이스의 판인지 싣는다(7일 측정이 워크스페이스별로 센다). 결과 모양(CP 가 읽는다)은 그대로 둔다.
    if (reminded.length) logger.info({ tenant: currentTenant()?.slug ?? null, ...(d.logCtx ?? {}), reminded }, "하네스 종료 규칙: 오래 남은 세션에 확인 글을 보냈다(#5623)");
    if (stopped.length) logger.info({ tenant: currentTenant()?.slug ?? null, ...(d.logCtx ?? {}), ...result }, "하네스 종료 규칙: 하네스를 껐다(쪽지를 남기고 tmux 종료 — 행 보존 · 다시 열면 이어진다)");
    return result;
  } finally {
    inFlight.delete(key);
  }
}

/**
 * #4697 T7 — 5분 하우스키핑 틱의 판을 워크스페이스당 한 줄로 남긴다(«왜 안 껐나» 분포 — 7일 측정이 센다: 예약 모름(옛 훅) 세션이 줄어드는가 ·
 *  보는 중·작업 중으로 오래 남는 세션이 있는가). 요청 정비(30초)·마감 깨움 판은 끈 것이 있을 때만 찍는다(위 sweepSessionStopRule) — 그 판까지 매번 찍으면
 *  워크스페이스마다 분당 두 줄이다. 다른 판이 돌던 중이라 이 판이 건너뛰었으면(in-flight) 안 찍는다(빈 표를 «아무것도 없다» 로 읽지 않게).
 */
export function logStopRuleTick(
  r: StopRuleResult,
  log: (o: Record<string, unknown>) => void = (o) => logger.info(o, "하네스 종료 규칙 틱(측정 #4697)"),
): void {
  if (!r.enabled || r.why === "in-flight") return;
  log({ tenant: currentTenant()?.slug ?? null, scanned: r.scanned, stopped: r.stopped.length, kept: r.kept, keptOldest: r.keptOldest, nextDueInSec: r.nextDueInSec });
}

/** #6174 — 화면을 읽기 전 걸음(StopRuleDeps.heal). 되돌렸으면 다시 그릴 시간을 준다. 실패는 삼킨다(못 되돌리면 종전과 같다). */
async function healBeforeRead(d: StopRuleDeps, id: string): Promise<void> {
  if (!d.heal) return;
  if (await d.heal(id).catch(() => false)) await d.sleep(WINDOW_HEAL_SETTLE_MS);
}

/**
 * 한 세션을 끈다 — 저장 → 종료. 끄기 직전 화면을 다시 읽어 그새 바뀌었으면 끄지 않는다.
 *  @returns skip = 안 끈 이유 · note = 남긴 쪽지
 */
async function stopOne(
  d: StopRuleDeps, s: SessionInfo, state: StopState, hk: string,
): Promise<{ skip?: "turn-now" | "answered" | "asking-now" | "viewing-now" | "limit-wait" | "limit-unknown"; note: SessionStopNote; wait?: QuotaWait }> {
  const harness = s.harness;
  const run = harnessIo(harness)?.run ?? null;
  await healBeforeRead(d, s.id);
  let cap = captureOf(await d.capture(s.id));
  //  마지막 확인 — 목록을 본 뒤 그새 턴이 시작됐거나(깨움·알림이 연 턴) 질문에 답이 났으면 이번엔 안 끈다. 다음 판이 새 사실로 다시 판정한다.
  if (screenRunning(cap, run)) return { skip: "turn-now", note: { at: 0, why: state, harness } };
  //  #4810 — 한도 자동 이어감 대기. Claude Code 는 턴 도중 한도에 닿으면 턴을 정리해 **정상 종료**하고(Stop 훅 → «쉼» 보고 → 여기선 완료)
  //   하네스 안에서 풀리는 시각을 기다렸다가 스스로 이어 간다. 그 대기는 화면의 «esc to cancel» 이라 위 «도는 턴» 판정에 안 걸린다.
  //   끄면 대기가 사라져 일이 영영 안 이어진다 — 예약 깨움처럼 지킨다. 판정 재료는 대화 기록의 걸림·이어 감·접힘 줄(harness-io/quota-wait.ts).
  if (state === "done" && harness === "claude") {
    const w = await judgeQuotaWait(d, s, hk);
    if (w === "unknown") return { skip: "limit-unknown", note: { at: 0, why: state, harness } };
    if (w) return { skip: "limit-wait", note: { at: 0, why: state, harness }, wait: w };
    //  대화 기록은 중계로 읽어 수 초가 걸린다 — 그사이 턴이 시작됐을 수 있다(한도가 풀린 순간이면 이어 가기 시작한 하네스). 화면을 한 번 더 본다.
    cap = captureOf(await d.capture(s.id));
    if (screenRunning(cap, run)) return { skip: "turn-now", note: { at: 0, why: state, harness } };
  }
  const asking = screenAsks(cap);
  if (state === "asking" && !asking) return { skip: "answered", note: { at: 0, why: state, harness } };
  if (state === "done" && asking) return { skip: "asking-now", note: { at: 0, why: state, harness } };
  const note: SessionStopNote = { at: Math.floor(d.now() / 1000), why: state, harness };
  const draft = clampDraft(draftFromScreen(harness, cap));
  if (draft) note.draft = draft;
  if (state === "asking") {
    //  질문 탭을 넘기기(→ 키) 전에도 본다 — 그새 사람이 돌아왔으면 그 사람이 보는 대화상자를 움직이지 않는다.
    const v0 = d.view(s.id);
    if (v0.viewing || v0.unknown) return { skip: "viewing-now", note };
    const q = await readQuestion(d, s.id, harness, cap);
    if (q) note.question = q;
  }
  //  마지막 확인 둘째 — 판정 뒤(작업 판별 · 앞 세션들 · 질문 탭 넘기기로 수 초가 지났다) 그새 사람이 돌아왔으면 끄지 않는다(보는 중을 끄는 것이 첫째 금지).
  const v = d.view(s.id);
  if (v.viewing || v.unknown) return { skip: "viewing-now", note };
  //  쪽지를 못 적어도 끈다 — 글이 있다고 끄기를 미루지 않는다(규칙 정본). 대신 실패는 남긴다.
  await Promise.resolve(d.saveNote(s.id, note)).catch((e) => logger.warn({ err: e, id: s.id }, "하네스 종료 규칙: 쪽지 저장 실패(끄기는 계속)"));
  await d.reap(s.id);
  return { note };
}

/**
 * #4810 — 이 세션이 한도 자동 이어감을 기다리는(또는 막 이어 가는) 중인가. 대화 기록을 못 읽으면 «unknown»(이번 판엔 안 끈다 — 모르면 안 끈다 ·
 *  QUOTA_UNKNOWN_RETRY_MS 뒤에 다시 읽는다) · 연달아 QUOTA_UNKNOWN_MAX 번 넘게 못 읽고 첫 실패에서 QUOTA_UNKNOWN_FOLD_MS 가 지났으면 null(대기
 *  없음으로 보고 종전대로 끈다 — 중계가 망가진 세션이 영영 남지 않게). 로그는 첫 실패와 접는 판만 warn(사이는 debug — 세션당 수십 줄이 되지 않게).
 */
async function judgeQuotaWait(d: StopRuleDeps, s: SessionInfo, hk: string): Promise<QuotaWait | null | "unknown"> {
  try {
    const w = await d.quotaWait(s, d.now());
    quotaUnknown.delete(hk);
    return w;
  } catch (e) {
    const now = d.now();
    const prev = quotaUnknown.get(hk);
    const fresh = !prev || now - prev.at > QUOTA_UNKNOWN_FOLD_MS;   // 오래 조용했다가 난 실패는 새로 센다
    const u = fresh ? { n: 1, first: now, at: now } : { n: prev.n + 1, first: prev.first, at: now };
    if (u.n >= QUOTA_UNKNOWN_MAX && now - u.first >= QUOTA_UNKNOWN_FOLD_MS) {
      quotaUnknown.delete(hk);
      logger.warn({ err: e, id: s.id, n: u.n, sinceFirstSec: Math.round((now - u.first) / 1000) }, "하네스 종료 규칙: 한도 대기 판정이 연달아 실패 — 대기 없음으로 보고 종전대로 판정");
      return null;
    }
    quotaUnknown.set(hk, u);
    (u.n === 1 ? logger.warn : logger.debug).call(logger, { err: e, id: s.id, n: u.n }, "하네스 종료 규칙: 한도 대기 판정 실패(대화 기록을 못 읽음) — 이번 판엔 안 끈다");
    return "unknown";
  }
}

/**
 * #4810 — 대기로 남긴 세션을 다시 재기까지 보호한다. 걸려서 기다리는 중이면 QUOTA_RECHECK_MS, 막 이어 가는 중이면 그 유예가 끝날 때까지만
 *  (이어 간 턴이 끝난 세션을 5분 더 붙잡지 않게 — 최소 5초). 같은 대기 사건은 처음 지킬 때 한 번만 로그에 남긴다(7일 측정 · «왜 안 꺼졌나»).
 */
function holdQuotaWait(hk: string, id: string, w: QuotaWait, nowMs: number): void {
  const ms = w.untilMs !== undefined ? Math.max(5_000, Math.min(QUOTA_RECHECK_MS, w.untilMs - nowMs)) : QUOTA_RECHECK_MS;
  limitHold.set(hk, { until: nowMs + ms, why: "limit-wait" });
  if (limitSeen.get(hk) === w.atMs) return;
  limitSeen.set(hk, w.atMs);
  logger.info({ tenant: currentTenant()?.slug ?? null, id, kind: w.kind, at: new Date(w.atMs).toISOString(), text: w.text },
    "하네스 종료 규칙: 한도 자동 이어감 대기 — 끄지 않는다(#4810)");
}

/** 질의 중인 화면의 질문을 읽는다 — claude 의 여러 질문(탭)은 → 키로 넘기며 하나씩 읽는다(Enter 는 안 누른다 — 제출되지 않는다, 실측). */
async function readQuestion(d: StopRuleDeps, id: string, harness: string, first: ScreenCapture): Promise<StopQuestion | null> {
  const q = questionFromScreen(harness, first);
  if (!q) return null;
  const tabs = harness === "claude" ? questionTabs(first).slice(0, MAX_TABS) : [];
  if (tabs.length > 1) {
    if (!q.items[0].header) q.items[0].header = tabs[0];
    for (let i = 1; i < tabs.length; i++) {
      try {
        await d.keys(id, "Right");
        await d.sleep(TAB_SETTLE_MS);
        const item = questionItemFromScreen(captureOf(await d.capture(id)));
        if (!item) break;
        //  못 넘겼으면(키 보내기 실패를 tmuxQuiet 가 삼킨다) 같은 질문이 다시 읽힌다 — 같은 것을 두 번 남기지 않는다.
        const prev = q.items[q.items.length - 1];
        if (prev && prev.text === item.text && JSON.stringify(prev.options) === JSON.stringify(item.options)) break;
        q.items.push({ ...item, header: item.header || tabs[i] });
      } catch { break; }   // 못 넘겼으면 읽은 데까지만 남긴다 — 곧 끈다
    }
  }
  return q;
}

// ── 마감 깨움 ─────────────────────────────────────────────────────────────────────────────────────
//  요청 정비(30초)·CP 틱(5분)은 그 테넌트에 요청이 와야 돈다. 아무도 안 쓰는 워크스페이스에서는 5분 틱만 남아 N=3 이 3~8분이 된다.
//  그래서 한 판이 «다음 마감» 을 알면 그 시각에 이 테넌트를 다시 판정하도록 깨움 하나를 건다(테넌트당 하나 — 더 이른 마감만 갈아 끼운다).
//  게이트웨이가 다시 뜨면 깨움은 사라진다 — 다음 요청·틱이 판정하며 다시 건다(그 사이 45초는 어차피 «모름» 이라 안 끈다).
const timers = new Map<string, { atMs: number; t: NodeJS.Timeout }>();
/** 깨움 하나의 범위 — 너무 이르면 판이 몰리고, 너무 늦으면 CP 틱(5분)보다 못하다. */
const ARM_MIN_MS = 5_000;
const ARM_MAX_MS = 10 * 60_000;
const ARM_SLACK_MS = 2_000;

export function armStopTimer(dueAtSec: number, now = Date.now()): void {
  const tenant: TenantContext | null = currentTenant() ?? null;
  const key = String(tenant?.id ?? "");
  const atMs = dueAtSec * 1000 + ARM_SLACK_MS;
  const prev = timers.get(key);
  if (prev && prev.atMs <= atMs && prev.atMs > now) return;   // 더 이른 깨움이 이미 걸려 있다
  if (prev) clearTimeout(prev.t);
  const delay = Math.min(ARM_MAX_MS, Math.max(ARM_MIN_MS, atMs - now));
  const t = setTimeout(() => {
    timers.delete(key);
    const run = (): Promise<unknown> => sweepSessionStopRule();
    void (tenant ? withTenant(tenant, run) : run())
      .catch((err) => logger.warn({ err, tenant: tenant?.slug }, "하네스 종료 규칙: 마감 깨움 판정 실패(다음 요청·틱이 다시)"));
  }, delay);
  t.unref?.();
  timers.set(key, { atMs: now + delay, t });
}

/** 시험용 — 걸린 깨움을 모두 거둔다. */
export function clearStopTimers(): void {
  for (const { t } of timers.values()) clearTimeout(t);
  timers.clear();
}

/** 시험용 — 모듈 상태(깨움 · 작업 보호 · 한도 대기 보호 · 판정 실패 횟수 · 진행 중 표시)를 비운다. 시나리오끼리 새지 않게. */
export function resetStopRule(): void {
  clearStopTimers();
  jobHold.clear();
  remindHold.clear();
  limitHold.clear();
  quotaUnknown.clear();
  limitSeen.clear();
  inFlight.clear();
}
