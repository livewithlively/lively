// «작업을 마쳤어요» 알림을 **정말 끝났을 때만** 민다 (#5964).
//
//  원준 2026-12-06 «요새 알림이 답 다 안나오고 아직 안끝났는데도 중간중간에 알림떠서 들어가보면 아직 계속 AI 세션 돌고있고».
//  데스크톱 앱은 서버가 미는 실행 단계 전이 busy→idle 을 «작업을 마쳤어요» 로 띄운다(desktop/main/notify.mjs phaseEventKind).
//  idle 은 work-flag 훅이 **턴 끝(Stop)마다** 보낸다. 그런데 턴 끝이 일의 끝이 아닌 때가 둘 있다(실측 2026-12-06):
//   ① 백그라운드 작업(셸·에이전트·Monitor)이나 예약 깨움을 남기고 턴을 끝냈다 — 작업 완료 알림이 AI 를 다시 깨운다.
//      한 세션 대화 기록에서 턴 끝 108번 중 64번이 사람 말이 아니라 작업 완료 알림으로 이어졌다.
//   ② 다른 Stop 훅(기록 게이트 · 조직 훅 file-link-guard)이 턴 끝을 막아 AI 가 이어 간다 — work-flag 는 이미 idle 을 보냈다.
//  그래서 이 모듈이 «알림 축의 단계» 를 따로 쥔다. 저장된 단계(사이드바 · 하네스 종료 규칙)는 그대로다 — 바뀌는 것은 **미는 사건**뿐이다.
//   · ① idle 인데 열린 백그라운드 작업(bg>0)이나 앞으로 올 깨움(wake)이 있으면 알림 축에선 아직 busy 다. 작업이 다 끝난 idle 이 오면 그때 끝.
//     단 그 상태가 workMaxMs(30분) 넘게 이어지면 끝으로 민다 — AI 가 띄워 두고 잊은 서버·감시 셸이 끝 알림을 영영 삼키지 않게.
//   ② 끝 사건(busy→idle)은 settleMs(6초) 가라앉힌 뒤 민다. 그 사이 «이어 간다»(hold — 턴 끝을 막은 훅이 보낸다)나 busy·waiting 이
//     오면 그 idle 은 끝이 아니었다. 훅들은 나란히 돌아 hold 가 idle 보다 먼저 올 수도 있다 — 그러면 곧 올 idle 하나(holdMs 안)를 버린다.
//  미는 사건의 모양(prev·phase)은 종전 그대로다 — 이미 깔린 데스크톱 앱이 고칠 것 없이 따라온다(그 앱은 prev=busy · phase=idle 만 끝으로 친다).
//  판정은 순수(시계·타이머 주입)라 turn-done-notify.test.ts 가 표로 잰다. 게이트웨이 전용(노드 번들 밖) — 노드 세션의 보고도 게이트웨이를 지난다.
import type { ReportedPhase, SessionPhaseChange } from "./phase.js";

/** 보고 하나 — 훅이 보낸 단계와 턴 끝의 셈, 그리고 저장된 단계의 전이(있으면). */
export interface TurnReport {
  phase: ReportedPhase | undefined;
  /** 턴 끝에 열린 백그라운드 작업 수(모르면 null — 종전대로 끝으로 본다) */
  bg: number | null;
  /** 다음 예약 깨움(epoch 초 · 0·null = 없음) */
  wake: number | null;
  /** 사건 시각(초) — 사건 열쇠가 된다 */
  at: number;
  /** 저장된 단계의 전이(같은 단계 재보고면 null) — 게이트웨이가 막 켜져 알림 축을 모를 때 prev 로 쓴다 */
  raw: SessionPhaseChange | null;
  /** 턴 끝을 막은 훅이 «이어 간다» 고 알렸다(phase=busy 와 함께 온다) */
  hold?: boolean;
}

/** 사건을 민다 — 부르는 쪽이 주인·이름·워크스페이스를 붙인다. */
export type EmitChange = (change: SessionPhaseChange) => void;

/** (순수) 알림 축의 단계 — idle 인데 열린 백그라운드 작업이나 앞으로 올 깨움이 있으면 아직 «일하는 중»(busy). */
export function notifyLevel(phase: ReportedPhase, bg: number | null, wake: number | null, nowSec: number): ReportedPhase {
  if (phase === "idle" && ((bg ?? 0) > 0 || (wake ?? 0) > nowSec)) return "busy";
  return phase;
}

export interface TurnNotifierOpts {
  /** 끝 사건을 가라앉히는 시간 — 나란히 도는 Stop 훅의 «이어 간다» 가 이 안에 온다 */
  settleMs?: number;
  /** idle 보다 먼저 온 «이어 간다» 가 기다리는 시간 */
  holdMs?: number;
  /** 백그라운드 작업이 남은 idle 을 끝으로 보지 않는 상한 */
  workMaxMs?: number;
  /** 기억하는 세션 수 상한(넘으면 가장 오래 안 본 것부터 잊는다) */
  maxSessions?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

interface SessionTurn {
  /** 알림 축에서 마지막으로 민 단계(모르면 null) */
  level: ReportedPhase | null;
  /** 가라앉히는 중인 끝 사건 */
  pending: unknown | null;
  /** 이 시각(ms)까지 오는 idle 하나는 끝이 아니다(먼저 온 «이어 간다») */
  holdUntil: number;
  /** 백그라운드 작업이 남은 idle 의 상한 타이머 */
  late: unknown | null;
  /** 이번 턴 끝의 idle 이 온 시각(ms · 0 = 아직) — 다시 일하거나 물으면 0. 두 번째 «이어 간다» 가 걸 것이 없음을 안다 */
  idleAt: number;
}

export interface TurnNotifier {
  report(id: string, r: TurnReport, emit: EmitChange): void;
  /** 시험·진단 — 그 세션의 알림 축 단계 */
  levelOf(id: string): ReportedPhase | null;
  size(): number;
}

export function makeTurnNotifier(o: TurnNotifierOpts = {}): TurnNotifier {
  const settleMs = o.settleMs ?? 6_000, holdMs = o.holdMs ?? 15_000, workMaxMs = o.workMaxMs ?? 30 * 60_000;
  const max = o.maxSessions ?? 5_000;
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
  const clearTimer = o.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const turns = new Map<string, SessionTurn>();

  const drop = (s: SessionTurn): void => {
    if (s.pending) { clearTimer(s.pending); s.pending = null; }
    if (s.late) { clearTimer(s.late); s.late = null; }
  };
  //  가장 최근에 본 세션이 맨 뒤에 오게 다시 넣는다 — 넘치면 맨 앞(가장 오래 안 본 것)을 타이머째 잊는다.
  const touch = (id: string): SessionTurn => {
    let s = turns.get(id);
    if (s) turns.delete(id);
    else s = { level: null, pending: null, holdUntil: 0, late: null, idleAt: 0 };
    turns.set(id, s);
    while (turns.size > max) {
      const [oldId, old] = turns.entries().next().value as [string, SessionTurn];
      drop(old);
      turns.delete(oldId);
    }
    return s;
  };

  return {
    levelOf: (id) => turns.get(id)?.level ?? null,
    size: () => turns.size,
    report(id, r, emit) {
      if (!r.phase) return;   // 활동 시각만 — 단계가 없다
      const s = touch(id);
      const t = now();
      if (r.hold) {
        if (s.pending) { clearTimer(s.pending); s.pending = null; }   // 가라앉히던 idle 은 끝이 아니었다
        else if (s.level === "idle") s.level = "busy";                 // 늦게 왔다 — 끝은 이미 나갔다. 다음 끝을 다시 알린다
        //  이 턴 끝의 idle 은 이미 왔고 앞선 «이어 간다» 가 버렸다(막은 훅이 둘 — 나란히 돈다). 여기서 또 걸면 이어 간 턴의 진짜 끝을 삼킨다(리뷰 지적).
        else if (s.idleAt && t - s.idleAt < holdMs) { /* 걸 것이 없다 */ }
        else s.holdUntil = t + holdMs;                                 // idle 보다 먼저 왔다 — 곧 올 idle 하나를 버린다
      } else if (r.phase !== "idle") s.idleAt = 0;                     // 다시 일하거나 묻는다 — 새 턴
      if (r.phase === "idle") s.idleAt = t;
      let lvl = notifyLevel(r.phase, r.bg, r.wake, Math.floor(t / 1000));
      const byWork = r.phase === "idle" && lvl !== "idle";
      if (r.phase === "idle" && s.holdUntil > t) { s.holdUntil = 0; lvl = "busy"; }   // 막힌 턴 끝의 idle — AI 가 이어 간다
      //  사람이나 AI 가 다시 움직였다(일하거나 묻는다) — 남은 작업 상한 타이머는 더 볼 것이 없다.
      if (r.phase !== "idle" && !r.hold && s.late) { clearTimer(s.late); s.late = null; }
      const prev = s.level ?? (r.raw ? r.raw.prev : null);

      if (lvl === "idle") {
        if (s.late) { clearTimer(s.late); s.late = null; }
        if (prev === "busy") {
          //  끝 후보 — 가라앉힌 뒤 민다. 이미 가라앉히는 중이면 첫 시각을 지킨다.
          if (!s.pending) {
            const at = r.at;
            s.pending = setTimer(() => { s.pending = null; s.level = "idle"; emit({ prev: "busy", phase: "idle", at }); }, settleMs);
          }
          return;
        }
        s.level = "idle";
        if (r.raw) emit({ prev, phase: "idle", at: r.at });   // 끝이 아닌 idle(대기→쉼 등) — 화면 목록만 다시 읽게
        return;
      }

      //  busy · waiting(또는 아직 일이 남은 idle) — 가라앉히던 끝은 끝이 아니었다.
      if (s.pending) { clearTimer(s.pending); s.pending = null; }
      const changed = lvl !== prev;
      s.level = lvl;
      //  직전이 묻는 중(waiting)이었거나 게이트웨이가 막 켜져 모를 때도 건다 — 안 걸면 그 작업이 깨움 없이 끝날 때 끝이 영영 안 나간다(리뷰 지적).
      if (byWork && !s.late) {
        s.late = setTimer(() => {
          s.late = null;
          if (s.level !== "busy") return;
          s.level = "idle";
          emit({ prev: "busy", phase: "idle", at: Math.floor(now() / 1000) });
        }, workMaxMs);
      }
      if (changed || r.raw) emit({ prev, phase: lvl, at: r.at });
    },
  };
}
