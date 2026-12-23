// connect-helper-close.ts — 연결이 끝나면 연결 도우미 세션을 닫는다(#5999 · 2026-12-14 상민 «이거 연결 때 쓴 컨테이너 같은데
//  굳이 회수 기다릴 필요 있냐? 리소스 아깝게? 연결 완료되면 바로 닫으면 안 됨?»).
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────────────────────────────
//  연결 도우미는 사람마다 하나인 AI 세션이다(매니지드에서는 세션 컨테이너 하나 · 예약 메모리 1GB). 연결이 끝나도 종전엔 일반 세션과 같은
//  규칙만 기다렸다 — 매니지드 중앙은 하네스 종료 규칙(session-stop-rule.ts: 완료 + 안 봄 3분)이 맡지만 그 규칙이 «맡지 않는» 세션
//  (대화 id 를 아직 모름 · 예약을 셌는지 모름 · 로그인 화면에 멈춤 · 백그라운드 수가 옛 값으로 굳음)은 옛 회수 시계(유휴 120분)나 24시간
//  확인까지 남는다. 구성원 컴퓨터의 도우미는 그 컴퓨터의 종료 규칙이 기본 꺼짐이라 아예 안 꺼진다. 운영 실측(2026-12-14): 연결이 끝난
//  도우미 컨테이너가 2시간째 «실행 중»(967MB / 예약 1.0GB).
//
// ── 두 길 ────────────────────────────────────────────────────────────────────────────────────────
//  A. 화면이 끝을 알 때 — 가져오기 창의 차례가 다 끝나면 화면이 문(me_connect_close)을 부른다. 시계를 기다리지 않는다(mode "done").
//     (2026-12-15) 차례 없는 연결([ChatGPT 로 연결] · [AI에게 부탁하기])도 부른다 — 도우미가 쉬는 채로 잠깐(30초) 이어졌을 때,
//     그리고 사람이 그 창을 닫았을 때(apps/builtin/connect/ui/app.ts trackQuiet · shutTalk). 일하는 중 · 넘김 대기 · 방금 맡김은 아래 판정이 그대로 물린다.
//  B. 화면이 없을 때 — 정비(sweepConnectHelperIdle)가 «일도 물음도 없이 HELPER_QUIET_MIN 분 조용한» 도우미를 닫는다(mode "idle").
//     앱을 껐거나 · 가져오기 밖에서 시작된 도우미가 여기 걸린다.
//  둘 다 같은 판정(helperCloseVerdict) · 같은 닫기(closeHelperSession)를 쓴다 — 다른 것은 시계 하나다.
//
// ── 닫지 않는 때(모르면 안 닫는다) ────────────────────────────────────────────────────────────────
//  일하는 중 · 로그인 넘김을 기다리는 중(아래) · 백그라운드 작업 · 예약 깨움 · 화면에 질문을 띄움 ·
//  세션 물음(session_ask_*)이 열려 있음 · 넣지 못한 말이 대기 줄에 있음 · 방금 말을 맡김 · 누가 그 세션 화면을 보는 중 · 관측 못 한 행 ·
//  처음 설정의 정리 지시(2턴)가 이 세션으로 올 참(org/liv/second-turn.ts — 닫으면 그 지시가 새 세션을 따로 연다) ·
//  장부 · 물음 · 대기 줄을 못 읽음(unknown) · 목록에 없는데 «없다» 는 확답도 없음(unseen).
//
//  ★ 로그인 넘김(격리 리뷰 2026-12-14) — AI 가 browser_handoff 를 50초마다 다시 부르는 동안은 «일하는 중» 이지만, 다시 부르지 않고 턴을
//   끝내도 단추는 남고 사람이 [완료] 를 누르면 화면이 세션을 깨운다. 그 사이 세션은 일하는 중도 아니고 열린 물음에도 안 잡힌다. 그래서 넘김을
//   중계하는 서버 능력이 «이 세션은 넘김 대기 중» 을 적고(handoff-wait.ts — 호출이 도는 동안 · waiting 으로 돌아온 뒤 · 상한 10분), 이 판정이
//   읽는다. 표시는 프로세스 메모리다(«방금 맡김» 기억과 같은 한계 — 게이트웨이가 다시 뜨면 종전처럼 조용함 시계만 남는다).
//
// ── 범위 ─────────────────────────────────────────────────────────────────────────────────────────
//  **그 사람의 도우미 기록(liv_profile.connect_helper 의 id · ids)에 든 세션만** 닫는다. 이름(«연결 도우미»)으로는 닫지 않는다 —
//  사람이 일반 세션에 같은 이름을 붙일 수 있다. 일반 세션의 회수 규칙은 한 줄도 안 바뀐다.
//  닫기는 «보관» 이다(행 보존 · 끝난 사유 reclaim) — 세션 목록 · 기록 목록의 «도우미» 표시(숨김)와 대화 기록이 그대로 남는다.
//  다음 연결은 가져오기 문(me_connect_open)이 종전대로 새 세션을 연다(멈춘 세션에 넣기는 409 · 404 로 실패한다 — connect-run.ts).
import { logger } from "../log.js";
import { currentTenant } from "../org/tenant-context.js";
import { createKeyedSerializer } from "../terminal/restore-adopt.js";
import type { SessionInfo } from "../terminal/terminal-sessions.js";
import type { ViewState } from "../terminal/session-presence.js";
import { helperIdsOf } from "./connect-helper.js";
import { HANDOFF_WAIT_MAX_MS, handoffWaiting } from "./handoff-wait.js";
import { normalizeSessionKind, type SessionKind } from "./session-kind.js";

/**
 * 이 모듈이 닫아도 되는 세션 종류(장부의 kind). 연결 도우미는 가져오기 문이 리브 세션과 같은 문(org/liv/session.ts openLivSession)으로 열어
 *  장부에 **task** 로 적힌다 — human 은 종류 칸이 생기기 전의 행(빈 값)과 사람이 연 세션이 도우미 기록에 든 경우다.
 *  그 밖(상시 · 앱 · 로그인 · 수집 실행)은 저마다 수명 관리자가 따로 있어 도우미 기록에 들어 있어도 닫지 않는다.
 *  ⚠ 운영 실측(2026-12-14): 처음엔 하네스 종료 규칙을 따라 «human 만» 으로 두었고, 그래서 도우미가 **하나도** 닫히지 않았다
 *   (정비 로그 kept:{kind:1} · 장부의 도우미 두 줄 모두 kind=task). 시험의 가짜 장부가 human 을 돌려줘 초록이었다 —
 *   시험이 openLivSession 의 종류를 소스에서 읽어 이 표와 맞춘다(connect-helper-close.test H4b).
 */
export const HELPER_SESSION_KINDS: ReadonlySet<SessionKind> = new Set<SessionKind>(["task", "human"]);

/** B — 도우미가 일도 물음도 없이 이만큼(분) 조용하면 닫는다. */
export const HELPER_QUIET_MIN = 10;
/** 말을 맡긴 직후 이만큼은 닫지 않는다 — 넣은 말이 «일하는 중» 으로 목록에 보이기까지의 틈(아웃박스 배달 · 스냅샷 지연). */
export const HELPER_SENT_GRACE_MS = 90_000;
//  ⓘ B 정비 주기(1분)의 정본은 outbox-request-sweep.ts CONNECT_HELPER_CLOSE_SWEEP_MS 다 — 요청 정비표가 이 모듈을 정적으로 끌어오지 않게 그쪽에 둔다.
/** 한 판에 닫는 수의 상한 — 판정이 틀렸을 때의 폭발 반경(하네스 종료 규칙 MAX_STOPS_PER_SWEEP 와 같은 뜻). */
export const MAX_HELPER_CLOSES_PER_SWEEP = 5;
/** 사람마다 도우미 기록을 다시 읽는 간격. 조용함 시계보다 짧아야 한다 — 새 도우미는 그 시계가 차기 전에 반드시 다시 읽힌다. */
export const HELPER_IDS_MEMO_MS = 5 * 60_000;
/** 예약 깨움이 지난 뒤에도 이만큼은 «깨어날 참» 으로 본다(session-stop-rule WAKE_GRACE_SEC 와 같은 값). */
const WAKE_GRACE_SEC = 5 * 60;
/** tmux 에 새겨진 마지막 열람 시각에 더하는 값 — 열람 도장의 수명(session-presence PRESENCE_TTL_MS)과 같다. */
const SEEN_TTL_SEC = 45;

/**
 * 같은 사람의 «도우미에 맡기기» 와 «도우미 닫기» 를 한 줄로 세운다(열쇠 = 워크스페이스 | 사람). 가져오기 문(connect-run.ts)이 같은 줄을 쓴다 —
 *  맡기기가 먼저면 닫기는 그 뒤에 «방금 맡김» 을 보고 물러나고, 닫기가 먼저면 맡기기는 멈춘 세션 대신 새로 연다.
 *  ⚠ 프로세스 안 자물쇠다(교대 순간의 두 게이트웨이 사이는 대기 줄 · «일하는 중» 판정이 받는다).
 */
export const helperGate = createKeyedSerializer();

/** 도우미에 마지막으로 말을 맡긴 때(이 프로세스가 본 것) — 열쇠 = 워크스페이스 | 사람. */
const sentAt = new Map<string, { id: string; at: number }>();
/** 가져오기 문이 말을 맡길 때마다 적는다(새로 연 것 포함). */
export function noteHelperSent(key: string, sessionId: string, nowMs: number = Date.now()): void {
  for (const [k, v] of sentAt) if (nowMs - v.at > 60 * 60_000) sentAt.delete(k);
  sentAt.set(key, { id: sessionId, at: nowMs });
}
/** 그 세션에 말을 맡긴 때(ms) — 맡긴 적이 없거나 다른 세션에 맡겼으면 0. */
export function helperSentAt(key: string, sessionId: string): number {
  const v = sentAt.get(key);
  return v && v.id === sessionId ? v.at : 0;
}
/** 실제로 도는 작업이 있던 도우미는 이만큼 다시 묻지 않는다 — 분마다 컨테이너를 두드리지 않게(session-stop-rule JOB_HOLD_MS 와 같은 뜻). */
export const JOB_HOLD_MS = 5 * 60_000;
const jobHold = new Map<string, number>();
/** 시험용 — 맡긴 기억 · 기록 기억 · 작업 보호를 비운다. */
export function resetHelperClose(): void { sentAt.clear(); idsMemo.clear(); jobHold.clear(); }

/** 판정 재료 — 목록 행 · 열린 물음 · 대기 줄에서 뽑는다(순수 판정이 tmux · DB 를 모르게). */
export interface HelperFacts {
  /** 관측한 행인가(중계가 못 본 틱에 장부로 채운 행은 false) */
  observed: boolean;
  /** 턴이 돈다(하네스 보고 · 화면) */
  working: boolean;
  /** 턴은 끝났지만 하네스가 띄운 작업이 남았다(화면 · 턴 끝 보고의 수) */
  background: boolean;
  /** 예약 깨움 · 반복 예약이 걸려 있다(턴 끝 보고가 그렇게 셌을 때만 참) */
  scheduled: boolean;
  /** 화면에 질문(승인 · 선택)을 띄우고 사람을 기다린다 */
  asking: boolean;
  /** 사람의 로그인 넘김을 기다리는 중(browser_handoff — handoff-wait.ts). AI 가 턴을 끝냈어도 단추는 떠 있다 */
  handoffWait: boolean;
  /** 이 세션이 건 열린 물음(session_ask_*) 수 */
  openAsks: number;
  /** 넣지 못한 채 대기 줄에 있는 말 수 */
  queued: number;
  /** 이 세션에 마지막으로 말을 맡긴 때(ms · 없으면 0) */
  sentAtMs: number;
  /** 마지막 작업 · 마지막 열람(tmux 에 새긴 것) · 만든 때(epoch초) */
  lastActive: number;
  lastViewed: number;
  created: number;
}

export type HelperKeepWhy =
  | "unobserved" | "working" | "handoff" | "background" | "scheduled" | "asking" | "ask-open" | "queued" | "just-sent"
  | "viewing" | "view-unknown" | "no-clock" | "quiet-clock";
export type HelperVerdict =
  | { act: "close"; quietSec: number }
  | { act: "keep"; why: HelperKeepWhy; dueAtSec?: number };

/**
 * (순수) 이 도우미를 지금 닫나 — 위에서부터 먼저 걸리는 것이 답이다. 사양 엣지 표는 connect-helper-close.test.ts V1~.
 *  mode "done" — 화면이 «차례가 끝났다» 고 알렸다(시계 없음) · "idle" — 정비가 본다(조용한 지 quietMin 분).
 */
export function helperCloseVerdict(
  f: HelperFacts, view: Pick<ViewState, "viewing" | "unknown" | "endedAtMs">, mode: "done" | "idle", nowMs: number,
  quietMin: number = HELPER_QUIET_MIN, bootMs: number = 0,
): HelperVerdict {
  if (!f.observed) return { act: "keep", why: "unobserved" };
  if (f.working) return { act: "keep", why: "working" };
  //  사람이 로그인 넘김을 하는 중 — AI 가 턴을 끝냈어도 단추는 떠 있고, [완료] 를 누르면 화면이 이 세션을 깨운다(handoff-wait.ts).
  if (f.handoffWait) return { act: "keep", why: "handoff" };
  if (f.background) return { act: "keep", why: "background" };
  if (f.scheduled) return { act: "keep", why: "scheduled" };
  if (f.asking) return { act: "keep", why: "asking" };
  if (f.openAsks > 0) return { act: "keep", why: "ask-open" };
  if (f.queued > 0) return { act: "keep", why: "queued" };
  if (f.sentAtMs > 0 && nowMs - f.sentAtMs < HELPER_SENT_GRACE_MS) return { act: "keep", why: "just-sent" };
  //  누가 그 세션 화면을 열어 보고 있으면 어느 길이든 닫지 않는다(가져오기 창은 열람 도장을 찍지 않는다 — 세션 화면만 찍는다).
  if (view.viewing) return { act: "keep", why: "viewing" };
  if (view.unknown) return { act: "keep", why: "view-unknown" };
  const nowSec = Math.floor(nowMs / 1000);
  const base = f.lastActive || f.created || 0;
  const viewEnd = Math.max(Math.floor((view.endedAtMs || 0) / 1000), f.lastViewed > 0 ? f.lastViewed + SEEN_TTL_SEC : 0);
  const since = Math.max(base, viewEnd, Math.floor(f.sentAtMs / 1000));
  if (mode === "done") return { act: "close", quietSec: since > 0 ? Math.max(0, nowSec - since) : 0 };
  if (!(since > 0)) return { act: "keep", why: "no-clock" };
  const dueAtSec = since + quietMinFor(since, quietMin, bootMs) * 60;
  if (nowSec < dueAtSec) return { act: "keep", why: "quiet-clock", dueAtSec };
  return { act: "close", quietSec: nowSec - since };
}

/**
 * (순수) 이 도우미에 적용할 «조용한 지 N분».
 *
 *  ★ 왜(운영 실측 2026-12-15 01:29Z · lively-46e3): 사람이 연결 도우미의 로그인 넘김을 하는 중에 매니지드 롤로 게이트웨이가 다시 떴다. «넘김 대기 중» 표시
 *   (handoff-wait.ts)는 프로세스 메모리라 그때 사라졌고, 새 프로세스의 정비는 그 도우미를 «표시 없음 · 조용한 지 10분» 으로 보고 닫았다 — 사람은 아직
 *   로그인하는 중이었다. 다시 뜬 프로세스는 **자기가 뜨기 전에 마지막으로 움직인 도우미**가 넘김 대기였는지 알 길이 없다.
 *  그래서 마지막 움직임이 이 프로세스가 뜨기 **전**인 도우미는 넘김 표시의 상한(HANDOFF_WAIT_MAX_MS)만큼 기다린다 — 표시가 살아 있었다면 받았을 대접과 같다.
 *   뜬 뒤에 움직인 도우미는 표시가 정확하니 종전 그대로(quietMin)다. 롤이 잦아도 손해는 «그 도우미가 최대 그만큼 늦게 닫힌다» 뿐이다(닫지 않는 쪽으로 틀린다).
 *  bootMs 가 0 이하이면(모름) 종전 그대로다. 화면이 끝을 알린 닫기(mode done)는 시계를 보지 않으니 영향이 없다.
 *  ★ (2026-12-15 윤상민 «3번은 10분으로») 넘김 표시의 상한이 60분에서 **10분**이 됐다 — 기본 조용함 시계(HELPER_QUIET_MIN 10분)와 같은 크기라,
 *   기본값에서는 뜨기 전 도우미도 뜬 뒤 도우미와 같은 때(마지막 움직임 + 10분)에 닫힌다. 이 함수가 값을 바꾸는 것은 더 짧은 quietMin 을 준 호출뿐이다.
 *   다시 뜬 뒤 10분이 지나 닫힌 도우미는 화면이 받는다 — 가져오기 창이 «도우미가 쉬고 있어요» 로 바뀌고, 사람이 [완료] 나 [이어서 하기] 를 누르면
 *   도우미를 다시 불러 같은 연결을 이어 간다(apps/builtin/connect/ui/app.ts — 막다른 화면을 서버의 긴 기다림이 아니라 화면의 이어 가기로 푼다).
 *  ⚠ 남는 틈(격리 리뷰 2026-12-15 — 근본은 표시를 프로세스 밖에 두는 것이다):
 *   · 교대(blue-green) 중 옛 프로세스가 판정할 때 — 정비는 요청을 받은 프로세스마다 돈다. 새 프로세스가 쥔 표시를 옛 프로세스는 못 보고, 옛 프로세스에게
 *     그 도우미는 «뜬 뒤에 움직인» 도우미라 10분이다. 옛 프로세스가 요청을 받는 교대 구간에만 열린다.
 *   · 넘김 호출이 종료 신호로 끊긴 뒤 AI 가 새 프로세스에서 다시 넘기지 않고 다른 일을 하다 턴을 끝낸 때 — 마지막 움직임이 뜬 뒤라 10분이다.
 *   · 구성원 컴퓨터의 시계가 게이트웨이보다 앞서 있으면 뜨기 직전의 움직임이 «뜬 뒤» 로 보인다(그때는 종전과 같다 — 더 나빠지지는 않는다).
 */
export function quietMinFor(sinceSec: number, quietMin: number, bootMs: number): number {
  if (!(bootMs > 0) || !(sinceSec > 0)) return quietMin;
  return sinceSec * 1000 < bootMs ? Math.max(quietMin, Math.ceil(HANDOFF_WAIT_MAX_MS / 60_000)) : quietMin;
}

/** 목록 행 → 판정 재료(열린 물음 · 대기 줄 · 맡긴 때는 부르는 쪽이 채운다). */
export function helperFactsOf(
  s: SessionInfo, extra: { openAsks: number; queued: number; sentAtMs: number; handoffWait?: boolean }, nowSec: number,
): HelperFacts {
  const r = s.lastReport ?? null;
  const idle = r?.phase === "idle";
  return {
    observed: s.observed !== false,
    working: !!s.working || !!s.harnessWorking || s.agentState === "busy",
    background: !!s.background || (idle && (r?.bg ?? 0) > 0),
    scheduled: idle && r?.wake !== undefined && ((r.wake > 0 && r.wake > nowSec - WAKE_GRACE_SEC) || (r.cron ?? 0) > 0),
    asking: !!s.awaiting || s.agentState === "waiting",
    handoffWait: !!extra.handoffWait,
    openAsks: extra.openAsks, queued: extra.queued, sentAtMs: extra.sentAtMs,
    lastActive: Number(s.lastActive) || 0, lastViewed: Number(s.lastViewed) || 0, created: Number(s.created) || 0,
  };
}

/**
 * 닫기 한 번의 결말. gone — 떠 있는 목록에 없고 «없다» 는 확답도 받았다(이미 멈췄다) · unseen — 목록에 없는데 확답은 못 받았다(목록이 잠깐
 *  비었을 수 있다 — 멈췄다고 말하지 않는다) · not-mine · no-state · kind — 이 문이 닫는 세션이 아니다 · second-turn — 처음 설정의 정리 지시(2턴)가
 *  이 세션으로 올 참이다 · unknown — 판정 재료(장부 · 물음 · 대기 줄 · 목록)를 못 읽었다 · failed — 닫기가 실패했다.
 */
export type HelperCloseWhy = HelperKeepWhy | "gone" | "unseen" | "not-mine" | "no-state" | "kind" | "jobs" | "jobs-unknown" | "second-turn" | "unknown" | "failed";
export interface HelperCloseOutcome { id: string; closed: boolean; why?: HelperCloseWhy; node?: string; quietSec?: number; dueAtSec?: number }

/**
 * (순수) 처음 설정의 정리 지시(2턴)가 이 세션으로 올 참인가 — 처음 설정의 연결 대화로 묶였고(welcome.session_id) 2턴이 아직 안 나갔고 포기도 아니다.
 *  끝낸 지 staleMs(2턴을 쏘는 상한 — second-turn.ts SECOND_TURN_STALE_MS)가 지났으면 더는 오지 않는다(그 판정이 포기한다) — 그 뒤엔 붙들지 않는다.
 *  끝낸 때를 못 읽으면 붙들지 않는다(영영 안 닫히는 도우미를 만들지 않는다).
 */
export function secondTurnBound(
  w: { session_id?: string | null; flow?: string | null; done_at?: string | null; distill_at?: string | null; distill_gave_up_at?: string | null } | null | undefined,
  sessionId: string, nowMs: number, staleMs: number,
): boolean {
  if (!w || w.session_id !== sessionId || w.flow === "join" || w.distill_at || w.distill_gave_up_at) return false;
  const done = Date.parse(String(w.done_at ?? ""));
  return Number.isFinite(done) && nowMs - done <= staleMs;
}

/** 떠 있는 세션 하나와 그 자리 — node 는 그 세션의 tmux 가 있는 구성원 컴퓨터('' = 중앙). */
export interface HelperLive { row: SessionInfo; node: string }

/** 시험 seam — 기본값은 전부 프로덕션 경로다. */
export interface HelperCloseDeps {
  /** 지금 떠 있는 세션 전부(중앙 + 켜져 있고 보고가 신선한 구성원 컴퓨터). */
  list: () => Promise<HelperLive[]>;
  /** 세션 장부 행 — 주인 · 종류. */
  state: (id: string) => Promise<{ owner: string; kind?: string | null } | undefined>;
  /** 이 세션이 건 열린 물음 수. */
  openAsks: (member: string, sessionId: string) => Promise<number>;
  /** 넣지 못한 채 대기 줄에 있는 말 수(중앙 세션). */
  queued: (sessionId: string) => Promise<number>;
  view: (sessionId: string) => ViewState;
  /** 그 세션에 말을 맡긴 때(ms · 없으면 0). */
  sentAt: (key: string, sessionId: string) => number;
  /** 그 세션이 사람의 로그인 넘김을 기다리는 중인가(handoff-wait.ts — 서버의 browser_handoff 가 적는다). */
  handoffWaiting: (sessionId: string, nowMs: number) => boolean;
  /**
   * 목록에 없는 세션이 정말 없나 — true 없다(확답) · false 있다 · null 모른다. 말 넣기 통로의 멈춤 판정(deliver-prompt promptStopDeps)과 같은
   *  재료다: 구성원 컴퓨터면 그 컴퓨터에 직접 묻고, 중앙이면 tmux 에 묻는다. 장부에도 없으면 닫을 것이 없다(true).
   */
  confirmGone: (sessionId: string) => Promise<boolean | null>;
  /** 백그라운드 표시가 있는 중앙 세션에 실제로 도는 작업이 있나(하네스 종료 규칙과 같은 판별자). */
  jobs: (ids: ReadonlySet<string>) => Promise<{ jobs: ReadonlySet<string>; unknown: ReadonlySet<string> }>;
  /** 중앙 세션을 보관으로 끈다(행 보존). */
  reapCentral: (id: string) => Promise<void>;
  /** 구성원 컴퓨터의 세션을 보관으로 끈다(행 보존). */
  reapNode: (nodeId: string, id: string, owner: string) => Promise<void>;
  /** 그 사람의 도우미 기록에 든 세션 id(지금 것 · 지난 것). */
  helperIds: (member: string) => Promise<string[]>;
  /** 처음 설정의 정리 지시(2턴)가 이 세션으로 올 참인가 — 그 세션이 2턴 대상으로 묶였고 아직 안 나갔다(포기도 아니다). */
  secondTurnDue: (member: string, sessionId: string, nowMs: number) => Promise<boolean>;
  now: () => number;
  /** 이 프로세스가 뜬 때(ms) — 그 전에 마지막으로 움직인 도우미는 넘김 대기였는지 모른다(quietMinFor). 0 이면 모름(종전 시계). */
  bootAt: () => number;
}

/** 이 프로세스가 뜬 때 — 모듈을 늦게 불러와도 같은 값이 나오게 가동 시간에서 거꾸로 센다. */
const BOOT_MS = Date.now() - Math.round(process.uptime() * 1000);

function defaultDeps(): HelperCloseDeps {
  return {
    list: liveHelperCandidates,
    state: async (id) => (await import("./session-state.js")).getSessionState(id),
    openAsks: async (member, sid) => (await (await import("../asks/store.js")).listOpenAsks(member, sid)).length,
    queued: async (sid) => (await (await import("./session-outbox.js")).listOutbox(sid)).filter((r) => r.status === "queued" || r.status === "sending").length,
    view: () => ({ viewing: false, unknown: true, endedAtMs: 0 }),   // realDeps 가 갈아 끼운다(열람 도장 모듈은 동적으로 가져온다)
    sentAt: helperSentAt,
    handoffWaiting: (id, nowMs) => handoffWaiting(tenantKey(), id, nowMs),
    confirmGone: async (id) => {
      const st = await (await import("./session-state.js")).getSessionState(id);
      if (!st) return true;
      const [reg, { relayNodeId }] = await Promise.all([import("../node/registry.js"), import("../node/self-node.js")]);
      const n = relayNodeId(st.node_id, reg.isSelfNode);
      const pc = n && !reg.isSessionHostNode(n) ? n : "";
      if (pc) return reg.nodeOnline(pc) ? reg.nodeRpc<boolean>(pc, "gone", { id }).catch(() => null) : null;
      return (await import("../terminal/tmux-exec.js")).sessionGoneVerdict(id);
    },
    jobs: async (ids) => (await import("./session-reaper.js")).liveJobVerdicts(ids),
    //  끝난 사유는 «시스템이 껐다»(reclaim) · 안 본 결과는 없다(seen) — 숨은 세션에 «작업 완료» 점을 남기지 않는다.
    reapCentral: async (id) => (await import("../terminal/terminal-sessions.js")).reapCentralSession(id, { why: "reclaim", seen: true }),
    reapNode: async (nodeId, id, owner) => (await import("./node-stop-rule.js")).reapNodeSession(nodeId, id, owner, { seen: async () => true }),
    helperIds: async (member) => helperIdsOf((await (await import("../org/store.js")).getLivProfile(member))?.connect_helper),
    secondTurnDue: async (member, sid, nowMs) => {
      const [{ getLivProfile }, { SECOND_TURN_STALE_MS }] = await Promise.all([import("../org/store.js"), import("../org/liv/second-turn.js")]);
      return secondTurnBound((await getLivProfile(member))?.welcome, sid, nowMs, SECOND_TURN_STALE_MS);
    },
    now: () => Date.now(),
    bootAt: () => BOOT_MS,
  };
}

/**
 * 떠 있는 세션과 그 자리 — 중앙(`listCentralSessions`: 소유가 넘어간 워크스페이스는 세션 호스트 스냅샷 · 아니면 게이트웨이 tmux)과
 *  구성원 컴퓨터(노드별 스냅샷). 구성원 컴퓨터는 **켜져 있고 보고가 신선한 것만** 본다 — 끊긴 컴퓨터의 «쉬는 중» 은 얼어붙은 과거다.
 *  게이트웨이 자신 · 선언된 세션 호스트의 스냅샷은 중앙 목록과 같은 tmux 라 건너뛴다(#2592 · #2600).
 *  ⚠ 대기 알림의 목록(`nodeSessionsInScope`)을 빌리지 않는다 — 그 안의 사유별 계수는 알림 스윕의 계기라 여기서 부르면 숫자가 섞인다.
 */
async function liveHelperCandidates(): Promise<HelperLive[]> {
  const reg = await import("../node/registry.js");
  const central = await reg.listCentralSessions();
  const out: HelperLive[] = central.map((row) => ({ row, node: "" }));
  const seen = new Set(central.map((r) => r.id));
  for (const n of reg.nodeSnapshotsInScope()) {
    if (n.self || n.declared || !n.online || !(n.stateAgeMs <= reg.NODE_STATE_STALE_MS)) continue;
    for (const row of n.sessions) if (!seen.has(row.id)) { seen.add(row.id); out.push({ row, node: n.nodeId }); }
  }
  return out;
}

/** 기본 의존에 열람 도장을 물린다(동적 import — 이 모듈을 가져오는 가져오기 문의 로드를 굵게 하지 않는다). */
async function realDeps(over: Partial<HelperCloseDeps>): Promise<HelperCloseDeps> {
  const d = { ...defaultDeps(), ...over };
  if (!over.view) {
    const { viewState } = await import("../terminal/session-presence.js");
    d.view = (id) => viewState(id);
  }
  return d;
}

const tenantKey = (): string => String(currentTenant()?.id ?? "");
/** 맡기기 · 닫기의 줄 열쇠 — 가져오기 문(connect-run.ts)의 열쇠와 같은 꼴이어야 한 줄이 된다. */
export const helperKey = (member: string, tenant: string = tenantKey()): string => `${tenant}|${member}`;

/**
 * 도우미 세션 하나를 판정하고 닫는다. **그 사람의 도우미 기록에 든 id 인지는 부르는 쪽이 먼저 가른다**(문 · 정비) — 여기는 그 다음을 본다:
 *  떠 있나 → 값싼 판정(목록 행) → 장부(주인 · 종류) → 열린 물음 · 대기 줄 → 백그라운드면 실제 작업 → 닫기.
 *  ⚠ 종류 가드는 task 도 받는다(HELPER_SESSION_KINDS) — 위탁 워커 · 리브 세션도 task 다. 그것들을 걸러 주는 것은 «도우미 기록에 든 id» 라는
 *   앞단 가드 하나뿐이니, 기록 확인 없이 이 함수를 부르는 길을 만들지 않는다.
 *  던지지 않는다 — 결말을 돌려준다(닫기 실패는 failed · 판정 재료를 못 읽으면 unknown).
 *  @param opts.live 이미 읽은 목록 행과 그 자리(정비가 넘긴다). 안 주면 목록을 읽는다.
 */
export async function closeHelperSession(
  member: string, id: string, mode: "done" | "idle", over: Partial<HelperCloseDeps> = {},
  opts: { live?: HelperLive | null; key?: string; quietMin?: number } = {},
): Promise<HelperCloseOutcome> {
  //  판정 재료를 읽다 던지면(DB · 중계 오류) 닫지 않는다 — 던지지 않고 «모른다» 로 돌려준다(정비가 한 사람의 실패로 남은 후보를 건너뛰지 않게).
  try { return await judgeAndClose(member, id, mode, over, opts); }
  catch (err) {
    logger.warn({ err, id, member, mode }, "연결 도우미 닫기 — 판정 재료를 못 읽음(닫지 않는다 · 다음 판에 다시)");
    return { id, closed: false, why: "unknown" };
  }
}

async function judgeAndClose(
  member: string, id: string, mode: "done" | "idle", over: Partial<HelperCloseDeps>,
  opts: { live?: HelperLive | null; key?: string; quietMin?: number },
): Promise<HelperCloseOutcome> {
  const d = await realDeps(over);
  const key = opts.key ?? helperKey(member);
  const nowMs = d.now();
  const nowSec = Math.floor(nowMs / 1000);
  const sent = d.sentAt(key, id);
  const live = opts.live !== undefined ? opts.live : (await d.list()).find((x) => x.row.id === id) ?? null;
  //  목록에 없다 — 방금 맡긴 세션이면 아직 목록에 안 올라온 것이다(새로 연 세션 · 스냅샷 지연).
  //   그 밖은 «없다» 는 확답을 받았을 때만 이미 멈춘 세션(gone)이다. 목록은 일시 오류로 빌 수 있고(비엄격 읽기) 끊긴 컴퓨터의 세션은 목록에서
  //   빠진다 — 살아 있는 세션을 «이미 멈췄다» 로 돌려주면 화면이 그 세션의 대화 · 브라우저를 걷는다. 확답이 없으면 unseen(닫지 않고 다시).
  if (!live) {
    if (sent > 0 && nowMs - sent < HELPER_SENT_GRACE_MS) return { id, closed: false, why: "just-sent" };
    return { id, closed: false, why: (await d.confirmGone(id).catch(() => null)) === true ? "gone" : "unseen" };
  }
  const { row, node } = live;
  //  주인 가드는 둘이다(일부러 겹친 이중 방어) — 여기는 목록 행의 주인(tmux 표식 · DB 를 읽기 전), 아래는 장부의 주인(정본).
  if (row.owner && row.owner !== member) return { id, closed: false, why: "not-mine" };
  if (row.managed) return { id, closed: false, why: "kind" };
  const facts = helperFactsOf(row, { openAsks: 0, queued: 0, sentAtMs: sent, handoffWait: d.handoffWaiting(id, nowMs) }, nowSec);
  const keep = (v: Extract<HelperVerdict, { act: "keep" }>, node = ""): HelperCloseOutcome =>
    ({ id, closed: false, why: v.why, ...(v.dueAtSec ? { dueAtSec: v.dueAtSec } : {}), ...(node ? { node } : {}) });
  //  값싼 판정 먼저 — 일하는 중 · 시계가 가는 중이면 DB 도 컨테이너도 묻지 않는다(정비는 분마다 돈다).
  //   백그라운드 표시는 여기서 빼고 본다: 그 밖의 조건이 다 찼을 때만 아래에서 실제 작업을 묻는다.
  const cheap = helperCloseVerdict({ ...facts, background: false }, d.view(id), mode, nowMs, opts.quietMin, d.bootAt());
  if (cheap.act === "keep") return keep(cheap);
  const st = await d.state(id);
  if (!st) return { id, closed: false, why: "no-state" };          // 장부에 없는 세션 — 누구 것인지 모른다
  if (st.owner !== member) return { id, closed: false, why: "not-mine" };
  if (!HELPER_SESSION_KINDS.has(normalizeSessionKind(st.kind))) return { id, closed: false, why: "kind" };
  //  백그라운드 표시 — 턴 끝 보고의 수는 작업이 끝난 뒤에도 옛 값으로 굳는다(session-stop-rule #6174). 중앙 세션은 그 컨테이너에 실제로
  //   도는 작업이 있는지 물어 가른다(작업이 있던 세션은 JOB_HOLD_MS 동안 다시 묻지 않는다). 구성원 컴퓨터는 물을 길이 없어 남긴다.
  if (facts.background) {
    if (node) return { id, closed: false, why: "background", node };
    const hk = key + "\u0000" + id;
    for (const [k, until] of jobHold) if (until <= nowMs) jobHold.delete(k);
    if (jobHold.has(hk)) return { id, closed: false, why: "jobs" };
    let jv: { jobs: ReadonlySet<string>; unknown: ReadonlySet<string> };
    try { jv = await d.jobs(new Set([id])); } catch { return { id, closed: false, why: "jobs-unknown" }; }
    if (jv.jobs.has(id)) { jobHold.set(hk, nowMs + JOB_HOLD_MS); return { id, closed: false, why: "jobs" }; }
    if (jv.unknown.has(id)) return { id, closed: false, why: "jobs-unknown" };
  }
  //  처음 설정의 정리 지시(2턴)가 이 세션으로 올 참이면 남긴다 — 닫으면 그 지시가 새 세션을 따로 열고, 이 대화의 맥락을 잃는다.
  //   못 읽으면 남긴다(모르면 안 닫는다).
  if (await d.secondTurnDue(member, id, nowMs).catch(() => true)) return { id, closed: false, why: "second-turn", ...(node ? { node } : {}) };
  const [openAsks, queued] = await Promise.all([d.openAsks(member, id), node ? Promise.resolve(0) : d.queued(id)]);
  //  물음 · 대기 줄을 읽은 뒤 한 번 더 판정한다(그새 지난 시간도 함께 — 시계는 d.now() 로 다시 잰다).
  const v = helperCloseVerdict({ ...facts, background: false, openAsks, queued }, d.view(id), mode, d.now(), opts.quietMin, d.bootAt());
  if (v.act === "keep") return keep(v, node);
  try {
    if (node) await d.reapNode(node, id, member);
    else await d.reapCentral(id);
  } catch (err) {
    logger.warn({ err, id, member, node: node || null, mode }, "연결 도우미 닫기 실패(다음 판에 다시)");
    return { id, closed: false, why: "failed", ...(node ? { node } : {}) };
  }
  logger.info({ tenant: currentTenant()?.slug ?? null, id, member, node: node || null, mode, quietSec: v.quietSec },
    "연결 도우미 세션을 닫았다(보관 — 행 · 대화 기록 보존 · 다음 연결은 새 세션)");
  return { id, closed: true, quietSec: v.quietSec, ...(node ? { node } : {}) };
}

/** 문(me_connect_close)의 결말 — none: 도우미 기록이 없다 · not-helper: 준 세션이 이 사람의 도우미가 아니다(문이 거절한다). */
export type MyHelperClose = HelperCloseOutcome | { id: string; closed: false; why: "none" | "not-helper" };

/**
 * A — 내 연결 도우미를 닫는다(가져오기 창이 차례가 끝났을 때 부른다). sessionId 를 주면 **내 도우미 기록에 든 id 일 때만** 본다.
 *  안 주면 지금 도우미(기록의 맨 앞). 맡기기와 한 줄로 선다(helperGate).
 */
export async function closeMyHelper(member: string, sessionId: string | null, over: Partial<HelperCloseDeps> = {}, key: string = helperKey(member)): Promise<MyHelperClose> {
  const helperIds = over.helperIds ?? defaultDeps().helperIds;
  return helperGate.run(key, async () => {
    const ids = await helperIds(member);
    const id = sessionId || ids[0] || "";
    if (!id) return { id: "", closed: false, why: "none" as const };
    if (!ids.includes(id)) return { id, closed: false, why: "not-helper" as const };
    return closeHelperSession(member, id, "done", over, { key });
  });
}

/** 사람마다 도우미 기록의 기억(열쇠 = 워크스페이스 | 사람) — 분마다 도는 정비가 사람 수만큼 DB 를 읽지 않게. */
const idsMemo = new Map<string, { at: number; ids: string[] }>();

/** 한 판의 결과 — 요청 정비 로그가 이 모양을 그대로 찍는다(작게 둔다 — 분마다 찍힌다). */
export interface HelperSweepResult {
  scanned: number;
  /** 조용함 시계가 찬 후보 세션 수(도우미인지는 그 뒤에 가른다) */
  quiet: number;
  closed: string[];
  kept: Partial<Record<HelperCloseWhy | "capped" | "not-helper", number>>;
}

/**
 * B — 이 워크스페이스에서 조용한 연결 도우미를 닫는다. **테넌트 컨텍스트 안에서** 부른다(요청 정비표 · 하우스키핑).
 *  순서: 떠 있는 세션 → 값싼 거르기(일 · 물음 없음 ∧ 시계가 참) → 그 주인의 도우미 기록에 든 id 만 → 한 줄로 서서 판정 · 닫기.
 *  일반 세션은 도우미 기록에 없어 여기서 걸러진다. 실패는 던지지 않고 센다.
 */
export async function sweepConnectHelperIdle(over: Partial<HelperCloseDeps> = {}): Promise<HelperSweepResult> {
  const d = await realDeps(over);
  const kept: HelperSweepResult["kept"] = {};
  const count = (k: keyof HelperSweepResult["kept"]): void => { kept[k] = (kept[k] ?? 0) + 1; };
  const live = await d.list();
  const nowMs = d.now();
  const nowSec = Math.floor(nowMs / 1000);
  const tenant = tenantKey();
  //  값싼 거르기 — 주인이 있고, 목록 행만으로 «닫을 수 있어 보이는» 세션(백그라운드 표시는 닫기 직전에 실제 작업으로 가른다).
  const quiet = live.filter(({ row: s }) => {
    if (!s.owner || s.managed) return false;
    const f = helperFactsOf(s, { openAsks: 0, queued: 0, sentAtMs: d.sentAt(helperKey(s.owner, tenant), s.id), handoffWait: d.handoffWaiting(s.id, nowMs) }, nowSec);
    return helperCloseVerdict({ ...f, background: false }, d.view(s.id), "idle", nowMs, undefined, d.bootAt()).act === "close";
  });
  if (!quiet.length) return { scanned: live.length, quiet: 0, closed: [], kept };
  for (const [k, m] of idsMemo) if (nowMs - m.at > HELPER_IDS_MEMO_MS) idsMemo.delete(k);
  const idsOf = async (owner: string): Promise<ReadonlySet<string>> => {
    const k = helperKey(owner, tenant);
    const hit = over.helperIds ? undefined : idsMemo.get(k);
    if (hit) return new Set(hit.ids);
    try {
      const ids = await d.helperIds(owner);
      if (!over.helperIds) idsMemo.set(k, { at: nowMs, ids });
      return new Set(ids);
    } catch (err) {
      logger.warn({ err, owner }, "연결 도우미 정비 — 도우미 기록을 못 읽음(이번 판은 그 사람을 건너뛴다)");
      return new Set();
    }
  };
  const closed: string[] = [];
  for (const hit of quiet) {
    const s = hit.row;
    if (!(await idsOf(s.owner)).has(s.id)) { count("not-helper"); continue; }
    if (closed.length >= MAX_HELPER_CLOSES_PER_SWEEP) { count("capped"); continue; }
    const key = helperKey(s.owner, tenant);
    //  맡기기와 한 줄로 — 줄 안에서 «방금 맡김» 을 다시 본다(목록을 읽은 뒤 그새 말이 들어왔을 수 있다).
    //  한 세션의 실패가 이 판의 남은 후보를 막지 않는다(closeHelperSession 은 던지지 않지만 줄 서기까지 포함해 한 번 더 받는다).
    const r = await helperGate.run(key, () => closeHelperSession(s.owner, s.id, "idle", over, { live: hit, key }))
      .catch((err): HelperCloseOutcome => { logger.warn({ err, id: s.id, owner: s.owner }, "연결 도우미 정비 — 한 세션 판정 실패(다음 후보로)"); return { id: s.id, closed: false, why: "unknown" }; });
    if (r.closed) closed.push(s.id);
    else count(r.why ?? "failed");
  }
  return { scanned: live.length, quiet: quiet.length, closed, kept };
}
