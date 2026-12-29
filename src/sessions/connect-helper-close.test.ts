// 연결이 끝나면 연결 도우미 세션을 닫는다(#5999 · 2026-12-14 상민 «연결 완료되면 바로 닫으면 안 됨?») — 판정 · 닫기 · 정비.
//  실행: npm run build && node dist/sessions/connect-helper-close.test.js
//  의존을 주입해 **부작용(무엇을 닫았나 · 무엇을 읽었나)** 으로 잰다.
//  red 입증(신규 판정이라 mutation — dist 의 컴파일된 파일을 잠깐 바꿔 돌리고 되돌렸다. 괄호 안이 빨개진 행):
//   · 시계 비교를 뒤집음(nowSec < dueAtSec → >)                → V1 · V5 · V6 · H1 · S1 외
//   · «일하는 중» 가드 제거                                     → V2 · S3 · S5
//   · «열린 물음» 가드 제거                                     → V4 · H5 · S3
//   · «화면 질문» 가드 제거                                     → V4 · S3
//   · «방금 맡김» 가드 제거(판정)                               → V5 · M5
//   · «방금 맡김» 가드 제거(목록에 없는 세션)                    → H3
//   · 정비의 도우미 기록 대조 제거(조용한 세션을 다 닫음)        → S2 · S4 · S5
//   · 문이 기록 대조 없이 받은 id 를 닫음                        → M2
//   · 장부 주인 대조 제거                                       → H4
//   · «보는 중» 가드 제거                                       → V6
//   · 백그라운드의 실제 작업 판정 제거                           → H6
//   · 한 판 상한 제거                                           → S5
//   · 2턴 대기 가드 제거                                        → H8
//   · «넘김 대기» 가드 — 넣기 전(판정에 그 줄이 없는 나무)에 먼저 빨강을 봤다 → V8 · H9 · S10. 넣은 뒤 제거 돌연변이도 같은 행.
//   · 목록에 없으면 확답 없이 gone                              → H3
//   · 판정 재료 던짐을 안 잡음                                  → H10 (S11 은 정비 쪽의 둘째 받기가 한 번 더 지킨다)
//
//  엣지 표(행마다 단언)
//   판정(helperCloseVerdict · helperFactsOf)
//    V1 ★ 조용한 지 N분 — 1초 전엔 안 닫는다(시계 · 마감 시각) · 정확히 N분이면 닫는다 · 화면이 알린 끝(done)은 시계를 안 본다
//    V2 ★ 일하는 중(턴 · 하네스 보고 · 화면 스피너) → 두 길 모두 안 닫는다
//    V3 백그라운드 작업(화면 · 턴 끝 보고의 수) · 예약 깨움(곧 깨어남 · 반복 예약) → 안 닫는다 / 오래 지난 깨움은 예약이 아니다
//    V4 ★ 화면에 질문을 띄움 · 세션 물음이 열려 있음 · 대기 줄에 말이 있음 → 안 닫는다
//    V5 ★ 방금 말을 맡김(유예 안) → 안 닫는다 · 유예가 지나면 닫는다 · 맡긴 때가 조용함 시계를 다시 세운다
//    V6 누가 세션 화면을 보는 중 · 모름(게이트웨이가 막 뜸) → 안 닫는다 · 안 보기 시작한 때부터 시계가 간다
//    V7 관측 못 한 행 → 안 닫는다 · 시계 재료가 없으면 정비는 안 닫는다
//    V8 ★ 사람의 로그인 넘김을 기다리는 중(격리 리뷰 2026-12-14) → 두 길 모두 안 닫는다 — 조용한 지 N분이 지나도
//   닫기(closeHelperSession)
//    H1 ★ 조용한 중앙 도우미 → 중앙 닫기 1회 · 구성원 컴퓨터 닫기 0회
//    H2 ★ 구성원 컴퓨터의 도우미 → 그 컴퓨터에 닫기(노드 · id · 주인) · 대기 줄은 읽지 않는다
//    H3 목록에 없다 — «없다» 는 확답이 있을 때만 gone · 확답이 없으면(모름 · 살아 있음 · 묻다 실패) unseen · 방금 맡긴 세션이면 just-sent(닫기 0)
//    H4 ★ 장부 주인이 다른 사람 · 장부 없음 · 사람 세션이 아님(위탁) · 상시 세션 · 목록 행 주인이 다름 → 안 닫는다
//    H5 ★ 열린 물음 · 대기 줄 → 안 닫는다(닫기 0)
//    H6 백그라운드 표시 — 중앙: 실제 작업이 없으면 닫는다 · 있으면 안 닫고 한동안 다시 묻지 않는다 · 판정 불가면 안 닫는다
//        구성원 컴퓨터: 안 닫는다 · 시계가 안 찼으면 작업을 묻지 않는다
//    H7 닫기가 실패하면 failed(던지지 않는다)
//    H8 ★ 처음 설정의 정리 지시(2턴)가 이 세션으로 올 참이면 안 닫는다 · 못 읽어도 안 닫는다 / 2턴이 나갔거나 · 포기했거나 · 다른 세션에 묶였거나 ·
//        끝낸 지 상한이 지났으면 붙들지 않는다(secondTurnBound)
//    H9 ★ 넘김 대기(실제 기억 handoff-wait) — AI 가 턴을 끝냈어도 «아직 하는 중» 으로 돌아온 세션은 조용한 지 N분이 지나도 안 닫는다 ·
//        done 으로 끝나면 표시가 지워져 닫힌다 · 상한(10분 — 2026-12-15 결정 · 종전 60분)이 지나면 표시가 힘을 잃어 닫힌다 · 다른 세션의 표시로는 안 붙든다
//    H10 판정 재료(장부 · 물음 · 대기 줄 · 목록)를 읽다 던지면 unknown — 던지지 않는다 · 닫기 0
//   내 도우미 닫기(closeMyHelper — 문이 부른다)
//    M1 도우미 기록이 없다 → none · 아무것도 읽지 않는다
//    M2 ★ 준 세션이 내 기록에 없다(남의 세션 · 내 일반 세션) → not-helper · 목록도 장부도 닫기도 0
//    M3 세션을 안 주면 지금 도우미 · M4 지난 도우미(기록의 뒤쪽)도 닫는다
//    M5 ★ 맡기기와 한 줄 — 맡기는 중이면 닫기가 기다렸다가 «방금 맡김» 으로 물러난다
//   정비(sweepConnectHelperIdle)
//    S1 ★ 조용한 지 N분 전엔 안 닫는다 · 지나면 닫는다
//    S2 ★ 일반 세션은 걸리지 않는다 — 조용해도 · 이름이 «연결 도우미» 여도(기록에 없으면)
//    S3 ★ 일하는 중 · 화면에 질문 · 열린 물음이면 안 닫는다
//    S4 사람마다 자기 기록만 — 남의 세션 id 가 내 기록에 있어도 안 닫는다
//    S5 한 판 상한 · S6 방금 맡긴 도우미는 안 닫는다 · S7 기록을 못 읽은 사람은 건너뛴다 · S8 구성원 컴퓨터의 도우미도 닫는다
//    S9 조용한 세션이 없으면 도우미 기록을 읽지 않는다
//    S10 ★ 넘김 대기 중인 도우미는 정비가 닫지 않는다(값싼 거르기에서 빠진다) · 문도 닫지 않는다(handoff)
//    S11 한 세션의 판정이 던져도 그 판의 남은 후보는 닫는다
//   배선(소스)
//    W1 요청 정비표에 올라 있다(테넌트 · 1분 · 하우스키핑 표시) · W2 실제 닫기 = 보관(reclaim · 안 본 결과 없음) · W3 목록 출처 · W4 기록 기억 < 조용함 시계
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HELPER_IDS_MEMO_MS, HELPER_QUIET_MIN, HELPER_SENT_GRACE_MS, HELPER_SESSION_KINDS, JOB_HOLD_MS, MAX_HELPER_CLOSES_PER_SWEEP,
  closeHelperSession, closeMyHelper, helperCloseVerdict, helperFactsOf, helperGate, helperKey, noteHelperSent, quietMinFor, resetHelperClose, secondTurnBound, sweepConnectHelperIdle,
  type HelperCloseDeps, type HelperFacts, type HelperLive,
} from "./connect-helper-close.js";
import { CONNECT_HELPER_CLOSE_SWEEP_MS, SWEEP_JOBS } from "./outbox-request-sweep.js";
import { HANDOFF_WAIT_MAX_MS, beginHandoffCall, resetHandoffWait } from "./handoff-wait.js";
import type { SessionInfo } from "../terminal/terminal-sessions.js";

let pass = 0, fail = 0;
const t = async (name: string, fn: () => void | Promise<void>) => {
  resetHelperClose(); resetHandoffWait();
  try { await fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e as Error).message.split("\n")[0]}`); }
};

const NOW = 1_800_000_000_000;            // ms
const NOW_SEC = NOW / 1000;
const QUIET = HELPER_QUIET_MIN * 60;       // 초
const NOT_VIEWED = { viewing: false, unknown: false, endedAtMs: 0 };

/** 조용한 도우미의 재료 — 마지막 작업이 ago 초 전. */
const facts = (ago: number, over: Partial<HelperFacts> = {}): HelperFacts => ({
  observed: true, working: false, background: false, scheduled: false, asking: false, handoffWait: false, openAsks: 0, queued: 0, sentAtMs: 0,
  lastActive: NOW_SEC - ago, lastViewed: 0, created: NOW_SEC - ago - 600, ...over,
});
/** 목록 행 — 마지막 작업이 ago 초 전인 쉬는 세션. */
const row = (id: string, owner: string, ago: number, over: Partial<SessionInfo> = {}): SessionInfo => ({
  id, label: "연결 도우미", harness: "claude", dir: "/w", autoApprove: true, owner, owned: false, created: NOW_SEC - ago - 600, attached: false,
  invites: [], flags: {}, agentState: "offline", working: false, lastActive: NOW_SEC - ago,
  lastReport: { phase: "idle", at: NOW_SEC - ago, bg: 0, wake: 0, cron: 0 }, ...over,
} as unknown as SessionInfo);

/** 호출 기록이 남는 가짜 의존. */
function fake(o: {
  /** 정비가 함께 쓰는 묵은 목록 — 안 주면 live 와 같다 */ recent?: HelperLive[];
  live?: HelperLive[]; states?: Record<string, { owner: string; kind?: string | null } | undefined>;
  asks?: Record<string, number>; queued?: Record<string, number>; helpers?: Record<string, string[]>; helperThrows?: string[];
  view?: Record<string, { viewing: boolean; unknown: boolean; endedAtMs: number }>;
  jobs?: { jobs?: string[]; unknown?: string[]; throws?: boolean }; reapThrows?: boolean; now?: number; sent?: Record<string, number>;
  secondTurn?: string[]; secondTurnThrows?: boolean; handoff?: string[]; gone?: Record<string, boolean | null>; goneThrows?: boolean;
  stateThrows?: string[]; asksThrows?: boolean; queuedThrows?: boolean; listThrows?: boolean; boot?: number;
} = {}) {
  const log = { list: 0, state: [] as string[], asks: [] as string[], queued: [] as string[], jobs: [] as string[], helperIds: [] as string[],
    central: [] as string[], node: [] as Array<{ node: string; id: string; owner: string }> };
  const deps: HelperCloseDeps = {
    list: async (q) => { log.list++; if (o.listThrows) throw new Error("목록 오류"); return (q?.recent ? o.recent : undefined) ?? o.live ?? []; },
    state: async (id) => { log.state.push(id); if (o.stateThrows?.includes(id)) throw new Error("장부 DB 오류"); return o.states && id in o.states ? o.states[id] : { owner: (o.live ?? []).find((x) => x.row.id === id)?.row.owner ?? "", kind: "task" }; },   // 도우미가 태어나는 종류(openLivSession) — H4b 가 소스와 맞춘다
    openAsks: async (_m, id) => { log.asks.push(id); if (o.asksThrows) throw new Error("물음 DB 오류"); return o.asks?.[id] ?? 0; },
    queued: async (id) => { log.queued.push(id); if (o.queuedThrows) throw new Error("대기 줄 DB 오류"); return o.queued?.[id] ?? 0; },
    handoffWaiting: (id) => !!o.handoff?.includes(id),
    confirmGone: async (id) => { if (o.goneThrows) throw new Error("중계 오류"); return o.gone && id in o.gone ? o.gone[id] : true; },
    view: (id) => o.view?.[id] ?? NOT_VIEWED,
    sentAt: (_k, id) => o.sent?.[id] ?? 0,
    jobs: async (ids) => {
      log.jobs.push(...ids);
      if (o.jobs?.throws) throw new Error("프로브 실패");
      return { jobs: new Set(o.jobs?.jobs ?? []), unknown: new Set(o.jobs?.unknown ?? []) };
    },
    reapCentral: async (id) => { if (o.reapThrows) throw new Error("끄기 실패"); log.central.push(id); },
    reapNode: async (node, id, owner) => { if (o.reapThrows) throw new Error("끄기 실패"); log.node.push({ node, id, owner }); },
    helperIds: async (m) => { log.helperIds.push(m); if (o.helperThrows?.includes(m)) throw new Error("기록 DB 오류"); return o.helpers?.[m] ?? []; },
    secondTurnDue: async (_m, id) => { if (o.secondTurnThrows) throw new Error("기록 DB 오류"); return !!o.secondTurn?.includes(id); },
    now: () => o.now ?? NOW,
    bootAt: () => o.boot ?? 0,   // 0 = 모름(종전 시계) — 다시 뜬 프로세스의 장면은 boot 를 준다(R1~R4)
  };
  return { deps, log };
}
const central = (r: SessionInfo): HelperLive => ({ row: r, node: "" });
const onNode = (r: SessionInfo, node: string): HelperLive => ({ row: r, node });

// ── 판정 ──────────────────────────────────────────────────────────────────────────────────────────

await t("V1 ★ 조용한 지 N분 — 1초 전엔 안 닫는다 · 정확히 N분이면 닫는다 · 화면이 알린 끝은 시계를 안 본다", () => {
  assert.equal(HELPER_QUIET_MIN, 10);
  const early = helperCloseVerdict(facts(QUIET - 1), NOT_VIEWED, "idle", NOW);
  assert.deepEqual(early, { act: "keep", why: "quiet-clock", dueAtSec: NOW_SEC + 1 }, "★ N분이 되기 전에 닫는다");
  assert.deepEqual(helperCloseVerdict(facts(QUIET), NOT_VIEWED, "idle", NOW), { act: "close", quietSec: QUIET });
  assert.equal(helperCloseVerdict(facts(QUIET + 3600), NOT_VIEWED, "idle", NOW).act, "close");
  assert.deepEqual(helperCloseVerdict(facts(5), NOT_VIEWED, "done", NOW), { act: "close", quietSec: 5 }, "화면이 끝을 알렸는데 시계를 기다린다");
});

await t("V2 ★ 일하는 중 → 두 길 모두 안 닫는다(턴 · 하네스 보고 · 화면 스피너)", () => {
  for (const mode of ["done", "idle"] as const) {
    assert.deepEqual(helperCloseVerdict(facts(QUIET * 5, { working: true }), NOT_VIEWED, mode, NOW), { act: "keep", why: "working" }, `★ 일하는 도우미를 닫는다(${mode})`);
  }
  for (const over of [{ working: true }, { harnessWorking: true }, { agentState: "busy" }] as Array<Partial<SessionInfo>>) {
    assert.equal(helperFactsOf(row("b", "u1", 900, over), { openAsks: 0, queued: 0, sentAtMs: 0 }, NOW_SEC).working, true, JSON.stringify(over));
  }
  assert.equal(helperFactsOf(row("b", "u1", 900), { openAsks: 0, queued: 0, sentAtMs: 0 }, NOW_SEC).working, false);
});

await t("V3 백그라운드 작업 · 예약 깨움 → 안 닫는다 / 오래 지난 깨움은 예약이 아니다", () => {
  const f = (over: Partial<SessionInfo>) => helperFactsOf(row("b", "u1", 900, over), { openAsks: 0, queued: 0, sentAtMs: 0 }, NOW_SEC);
  assert.equal(f({ background: true }).background, true);
  assert.equal(f({ lastReport: { phase: "idle", at: NOW_SEC - 900, bg: 2, wake: 0, cron: 0 } }).background, true);
  assert.equal(f({}).background, false);
  assert.equal(f({ lastReport: { phase: "idle", at: NOW_SEC - 900, bg: 0, wake: NOW_SEC + 600, cron: 0 } }).scheduled, true);
  assert.equal(f({ lastReport: { phase: "idle", at: NOW_SEC - 900, bg: 0, wake: 0, cron: 1 } }).scheduled, true);
  assert.equal(f({ lastReport: { phase: "idle", at: NOW_SEC - 900, bg: 0, wake: NOW_SEC - 3600, cron: 0 } }).scheduled, false, "한 시간 전에 지난 깨움을 예약으로 본다");
  assert.equal(f({ lastReport: undefined }).scheduled, false, "보고가 없는 세션(로그인 화면에 멈춤)을 예약으로 본다");
  assert.deepEqual(helperCloseVerdict(facts(QUIET * 2, { background: true }), NOT_VIEWED, "idle", NOW), { act: "keep", why: "background" });
  assert.deepEqual(helperCloseVerdict(facts(QUIET * 2, { scheduled: true }), NOT_VIEWED, "done", NOW), { act: "keep", why: "scheduled" });
});

await t("V4 ★ 화면에 질문 · 열린 물음 · 대기 줄 → 안 닫는다", () => {
  for (const mode of ["done", "idle"] as const) {
    assert.deepEqual(helperCloseVerdict(facts(QUIET * 2, { asking: true }), NOT_VIEWED, mode, NOW), { act: "keep", why: "asking" });
    assert.deepEqual(helperCloseVerdict(facts(QUIET * 2, { openAsks: 1 }), NOT_VIEWED, mode, NOW), { act: "keep", why: "ask-open" }, `★ 답을 기다리는 물음이 있는데 닫는다(${mode})`);
    assert.deepEqual(helperCloseVerdict(facts(QUIET * 2, { queued: 1 }), NOT_VIEWED, mode, NOW), { act: "keep", why: "queued" });
  }
  for (const over of [{ awaiting: true }, { agentState: "waiting" }] as Array<Partial<SessionInfo>>) {
    assert.equal(helperFactsOf(row("b", "u1", 900, over), { openAsks: 0, queued: 0, sentAtMs: 0 }, NOW_SEC).asking, true, JSON.stringify(over));
  }
});

await t("V5 ★ 방금 말을 맡김 → 안 닫는다 · 유예가 지나면 닫는다 · 맡긴 때가 조용함 시계를 다시 세운다", () => {
  const just = NOW - (HELPER_SENT_GRACE_MS - 1);
  for (const mode of ["done", "idle"] as const) {
    assert.deepEqual(helperCloseVerdict(facts(QUIET * 2, { sentAtMs: just }), NOT_VIEWED, mode, NOW), { act: "keep", why: "just-sent" }, `★ 방금 맡긴 도우미를 닫는다(${mode})`);
  }
  assert.equal(helperCloseVerdict(facts(QUIET * 2, { sentAtMs: NOW - HELPER_SENT_GRACE_MS }), NOT_VIEWED, "done", NOW).act, "close");
  //  5분 전에 맡겼다 — 마지막 작업은 한 시간 전이어도 정비의 시계는 맡긴 때부터 다시 센다
  const v = helperCloseVerdict(facts(3600, { sentAtMs: NOW - 300_000 }), NOT_VIEWED, "idle", NOW);
  assert.deepEqual(v, { act: "keep", why: "quiet-clock", dueAtSec: NOW_SEC - 300 + QUIET });
});

await t("V6 보는 중 · 모름 → 안 닫는다 · 안 보기 시작한 때부터 시계가 간다", () => {
  for (const mode of ["done", "idle"] as const) {
    assert.deepEqual(helperCloseVerdict(facts(QUIET * 2), { viewing: true, unknown: false, endedAtMs: 0 }, mode, NOW), { act: "keep", why: "viewing" });
    assert.deepEqual(helperCloseVerdict(facts(QUIET * 2), { viewing: false, unknown: true, endedAtMs: 0 }, mode, NOW), { act: "keep", why: "view-unknown" });
  }
  //  1분 전까지 보고 있었다 — 마지막 작업은 한 시간 전이어도 시계는 «안 보기 시작» 부터
  const v = helperCloseVerdict(facts(3600), { viewing: false, unknown: false, endedAtMs: NOW - 60_000 }, "idle", NOW);
  assert.deepEqual(v, { act: "keep", why: "quiet-clock", dueAtSec: NOW_SEC - 60 + QUIET });
  //  tmux 에 새긴 마지막 열람(+ 도장 수명 45초)도 같은 재료다
  const w = helperCloseVerdict(facts(3600, { lastViewed: NOW_SEC - 100 }), NOT_VIEWED, "idle", NOW);
  assert.deepEqual(w, { act: "keep", why: "quiet-clock", dueAtSec: NOW_SEC - 100 + 45 + QUIET });
});

await t("V7 관측 못 한 행 → 안 닫는다 · 시계 재료가 없으면 정비는 안 닫는다", () => {
  assert.deepEqual(helperCloseVerdict(facts(QUIET * 2, { observed: false }), NOT_VIEWED, "done", NOW), { act: "keep", why: "unobserved" });
  assert.equal(helperFactsOf(row("b", "u1", 900, { observed: false }), { openAsks: 0, queued: 0, sentAtMs: 0 }, NOW_SEC).observed, false);
  assert.deepEqual(helperCloseVerdict(facts(0, { lastActive: 0, created: 0 }), NOT_VIEWED, "idle", NOW), { act: "keep", why: "no-clock" });
});

await t("V8 ★ 사람의 로그인 넘김을 기다리는 중 → 두 길 모두 안 닫는다(조용한 지 N분이 지나도)", () => {
  for (const mode of ["done", "idle"] as const) {
    assert.deepEqual(helperCloseVerdict(facts(QUIET * 3, { handoffWait: true }), NOT_VIEWED, mode, NOW), { act: "keep", why: "handoff" },
      `★ 사람이 로그인하는 중인 도우미를 닫는다(${mode}) — [완료] 를 눌러도 받을 세션이 없다`);
  }
  assert.equal(helperFactsOf(row("b", "u1", 900), { openAsks: 0, queued: 0, sentAtMs: 0, handoffWait: true }, NOW_SEC).handoffWait, true);
  assert.equal(helperFactsOf(row("b", "u1", 900), { openAsks: 0, queued: 0, sentAtMs: 0 }, NOW_SEC).handoffWait, false);
});

// ── 닫기 ──────────────────────────────────────────────────────────────────────────────────────────

await t("H1 ★ 조용한 중앙 도우미 → 중앙 닫기 1회", async () => {
  const { deps, log } = fake({ live: [central(row("box-h", "u1", QUIET + 60))] });
  const r = await closeHelperSession("u1", "box-h", "idle", deps, { key: "t1|u1" });
  assert.deepEqual([r.closed, r.why ?? null, r.node ?? null], [true, null, null]);
  assert.deepEqual([log.central, log.node.length], [["box-h"], 0]);
});

await t("H2 ★ 구성원 컴퓨터의 도우미 → 그 컴퓨터에 닫기 · 대기 줄은 읽지 않는다", async () => {
  const { deps, log } = fake({ live: [onNode(row("box-h", "u1", QUIET + 60), "mac-mini")] });
  const r = await closeHelperSession("u1", "box-h", "done", deps, { key: "t1|u1" });
  assert.deepEqual([r.closed, r.node], [true, "mac-mini"]);
  assert.deepEqual(log.node, [{ node: "mac-mini", id: "box-h", owner: "u1" }]);
  assert.deepEqual([log.central.length, log.queued.length], [0, 0], "구성원 컴퓨터의 세션인데 중앙 대기 줄을 읽거나 중앙에서 껐다");
});

await t("H3 목록에 없다 — 확답이 있을 때만 gone · 확답이 없으면 unseen · 방금 맡긴 세션이면 just-sent", async () => {
  const a = fake({ live: [], gone: { "box-h": true } });
  assert.deepEqual(await closeHelperSession("u1", "box-h", "done", a.deps, { key: "t1|u1" }), { id: "box-h", closed: false, why: "gone" });
  assert.deepEqual([a.log.central.length, a.log.state.length], [0, 0]);
  //  목록이 잠깐 비었을 뿐일 수 있다 — «없다» 는 확답이 없으면 이미 멈췄다고 말하지 않는다
  for (const f of [fake({ live: [], gone: { "box-h": null } }), fake({ live: [], gone: { "box-h": false } }), fake({ live: [], goneThrows: true })]) {
    assert.deepEqual(await closeHelperSession("u1", "box-h", "done", f.deps, { key: "t1|u1" }), { id: "box-h", closed: false, why: "unseen" },
      "★ 목록에 안 보일 뿐인 세션을 «이미 멈췄다» 로 돌려준다");
    assert.equal(f.log.central.length, 0);
  }
  const b = fake({ live: [], sent: { "box-h": NOW - 3_000 } });
  assert.equal((await closeHelperSession("u1", "box-h", "done", b.deps, { key: "t1|u1" })).why, "just-sent", "★ 방금 새로 연 세션을 «이미 멈춘 세션» 으로 읽는다");
});

await t("H4 ★ 장부 주인이 다름 · 장부 없음 · 위탁 세션 · 상시 세션 · 목록 행 주인이 다름 → 안 닫는다", async () => {
  const live = [central(row("box-h", "u1", QUIET + 60))];
  const why = async (f: ReturnType<typeof fake>, member = "u1") => {
    const r = await closeHelperSession(member, "box-h", "done", f.deps, { key: "t1|" + member });
    assert.deepEqual([f.log.central.length, f.log.node.length], [0, 0], "닫으면 안 되는 세션을 닫았다");
    return r.why;
  };
  assert.equal(await why(fake({ live, states: { "box-h": { owner: "u2", kind: "human" } } })), "not-mine", "★ 장부 주인이 다른 세션을 닫는다");
  assert.equal(await why(fake({ live, states: { "box-h": undefined } })), "no-state");
  for (const kind of ["managed", "app", "login", "collect"])
    assert.equal(await why(fake({ live, states: { "box-h": { owner: "u1", kind } } })), "kind", `수명 관리자가 따로 있는 종류(${kind})를 닫는다`);
  assert.equal(await why(fake({ live: [central(row("box-h", "u1", QUIET + 60, { managed: "m1" }))] })), "kind");
  assert.equal(await why(fake({ live }), "u9"), "not-mine", "목록 행의 주인이 다른데 장부까지 갔다");
});

await t("H4b ★ 장부 종류 — 도우미가 태어나는 종류(task)는 닫는다 · 종류 칸이 빈 옛 행 · human 도 · 문(A)과 정비(B) 둘 다 (운영 실측 2026-12-14: human 만 받아 하나도 안 닫혔다)", async () => {
  //  도우미를 여는 문이 장부에 적는 종류를 소스에서 읽는다 — 가짜 장부가 실제와 다른 종류를 돌려줘 초록이던 것이 이 결함의 원인이다.
  const liv = readFileSync(new URL("../../src/org/liv/session.ts", import.meta.url), "utf8");
  const born = /launchSession\(user, \{\s*kind: "([a-z]+)"/.exec(liv)?.[1];
  assert.ok(born, "openLivSession 이 launchSession 에 주는 kind 를 소스에서 못 찾았다(꼴이 바뀌었으면 이 시험을 맞춘다)");
  assert.ok((HELPER_SESSION_KINDS as ReadonlySet<string>).has(born), `★ 도우미가 태어나는 종류(${born})를 닫기 판정이 받지 않는다 — 도우미가 하나도 안 닫힌다`);
  const run = readFileSync(new URL("../../src/capabilities/delivery/connect-run.ts", import.meta.url), "utf8");
  assert.ok(/openLivSession\(user, \{[^}]*recordAsLiv: false/.test(run), "가져오기 문이 도우미를 openLivSession 으로 여는 꼴이 바뀌었다 — 도우미의 종류를 다시 확인한다");
  for (const kind of [born, "human", null, ""]) {
    const live = [central(row("box-h", "u1", QUIET + 60))];
    const a = fake({ live, states: { "box-h": { owner: "u1", kind } } });
    const r = await closeHelperSession("u1", "box-h", "done", a.deps, { key: "t1|u1" });
    assert.deepEqual([r.closed, a.log.central], [true, ["box-h"]], `★ 문(A) — 종류 ${JSON.stringify(kind)} 인 도우미를 안 닫는다(${r.why})`);
    const b = fake({ live, states: { "box-h": { owner: "u1", kind } }, helpers: { u1: ["box-h"] } });
    const sw = await sweepConnectHelperIdle(b.deps);
    assert.deepEqual([sw.closed, b.log.central, sw.kept], [["box-h"], ["box-h"], {}], `★ 정비(B) — 종류 ${JSON.stringify(kind)} 인 조용한 도우미를 안 닫는다`);
  }
  //  구성원 컴퓨터의 도우미도 같다(운영에서 안 닫힌 세션이 이 자리였다).
  const n = fake({ live: [{ row: row("box-n", "u1", QUIET + 60), node: "pc1" }], states: { "box-n": { owner: "u1", kind: born } }, helpers: { u1: ["box-n"] } });
  const sn = await sweepConnectHelperIdle(n.deps);
  assert.deepEqual([sn.closed, n.log.node], [["box-n"], [{ node: "pc1", id: "box-n", owner: "u1" }]]);
});

await t("H5 ★ 열린 물음 · 대기 줄 → 안 닫는다", async () => {
  const live = [central(row("box-h", "u1", QUIET + 60))];
  const a = fake({ live, asks: { "box-h": 1 } });
  assert.equal((await closeHelperSession("u1", "box-h", "done", a.deps, { key: "t1|u1" })).why, "ask-open", "★ 답을 기다리는 물음이 있는데 닫는다");
  const b = fake({ live, queued: { "box-h": 2 } });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", b.deps, { key: "t1|u1" })).why, "queued");
  assert.deepEqual([a.log.central.length, b.log.central.length], [0, 0]);
});

await t("H6 백그라운드 표시 — 실제 작업이 없으면 닫는다 · 있으면 한동안 다시 묻지 않는다 · 판정 불가 · 구성원 컴퓨터 · 시계 전", async () => {
  const bg = (ago: number) => row("box-h", "u1", ago, { lastReport: { phase: "idle", at: NOW_SEC - ago, bg: 1, wake: 0, cron: 0 } });
  const none = fake({ live: [central(bg(QUIET + 60))] });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", none.deps, { key: "t1|u1" })).closed, true, "작업이 끝났는데 옛 백그라운드 수 때문에 남는다");
  assert.deepEqual(none.log.jobs, ["box-h"]);
  const has = fake({ live: [central(bg(QUIET + 60))], jobs: { jobs: ["box-h"] } });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", has.deps, { key: "t1|u1" })).why, "jobs");
  assert.equal((await closeHelperSession("u1", "box-h", "idle", has.deps, { key: "t1|u1" })).why, "jobs");
  assert.equal(has.log.jobs.length, 1, "작업이 있던 도우미를 판마다 다시 묻는다");
  assert.ok(JOB_HOLD_MS >= 60_000);
  resetHelperClose();
  const unk = fake({ live: [central(bg(QUIET + 60))], jobs: { unknown: ["box-h"] } });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", unk.deps, { key: "t1|u1" })).why, "jobs-unknown");
  const thr = fake({ live: [central(bg(QUIET + 60))], jobs: { throws: true } });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", thr.deps, { key: "t1|u1" })).why, "jobs-unknown");
  const pc = fake({ live: [onNode(bg(QUIET + 60), "mac")] });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", pc.deps, { key: "t1|u1" })).why, "background");
  const young = fake({ live: [central(bg(60))] });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", young.deps, { key: "t1|u1" })).why, "quiet-clock");
  assert.deepEqual([young.log.jobs.length, young.log.state.length, pc.log.jobs.length], [0, 0, 0], "시계가 안 찼는데 컨테이너 · 장부를 읽었다");
  assert.deepEqual([has.log.central.length, unk.log.central.length, thr.log.central.length, pc.log.node.length], [0, 0, 0, 0]);
});

await t("H7 닫기가 실패하면 failed(던지지 않는다)", async () => {
  const { deps } = fake({ live: [central(row("box-h", "u1", QUIET + 60))], reapThrows: true });
  const r = await closeHelperSession("u1", "box-h", "idle", deps, { key: "t1|u1" });
  assert.deepEqual([r.closed, r.why], [false, "failed"]);
});

await t("H8 ★ 처음 설정의 정리 지시(2턴)가 이 세션으로 올 참이면 안 닫는다 · 못 읽어도 안 닫는다 / 나갔거나 포기했거나 오래됐으면 붙들지 않는다", async () => {
  const live = [central(row("box-h", "u1", QUIET + 60))];
  const due = fake({ live, secondTurn: ["box-h"] });
  assert.equal((await closeHelperSession("u1", "box-h", "done", due.deps, { key: "t1|u1" })).why, "second-turn", "★ 2턴이 올 세션을 닫았다 — 그 지시가 새 세션을 따로 연다");
  const thr = fake({ live, secondTurnThrows: true });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", thr.deps, { key: "t1|u1" })).why, "second-turn");
  assert.deepEqual([due.log.central.length, thr.log.central.length], [0, 0]);
  const DAY = 24 * 60 * 60_000;
  const w = { session_id: "box-h", flow: "connect", done_at: new Date(NOW - 60_000).toISOString() };
  assert.equal(secondTurnBound(w, "box-h", NOW, DAY), true);
  assert.equal(secondTurnBound(w, "box-other", NOW, DAY), false, "다른 세션에 묶인 2턴으로 이 세션을 붙든다");
  assert.equal(secondTurnBound({ ...w, distill_at: "2026-12-14T00:00:00Z" }, "box-h", NOW, DAY), false, "이미 나간 2턴으로 붙든다");
  assert.equal(secondTurnBound({ ...w, distill_gave_up_at: "2026-12-14T00:00:00Z" }, "box-h", NOW, DAY), false);
  assert.equal(secondTurnBound({ ...w, flow: "join" }, "box-h", NOW, DAY), false);
  assert.equal(secondTurnBound({ ...w, done_at: new Date(NOW - DAY - 1000).toISOString() }, "box-h", NOW, DAY), false, "★ 상한이 지난 2턴으로 영영 붙든다");
  assert.equal(secondTurnBound({ ...w, done_at: new Date(NOW - DAY).toISOString() }, "box-h", NOW, DAY), true);
  assert.equal(secondTurnBound({ ...w, done_at: "언젠가" }, "box-h", NOW, DAY), false, "끝낸 때를 못 읽는데 붙든다");
  assert.deepEqual([secondTurnBound(null, "box-h", NOW, DAY), secondTurnBound(undefined, "box-h", NOW, DAY)], [false, false]);
});

await t("H9 ★ 넘김 대기(실제 기억) — «아직 하는 중» 으로 돌아온 세션은 N분이 지나도 안 닫는다 · done 이면 닫힌다 · 상한이 지나면 닫힌다", async () => {
  //  AI 는 50초 기다린 뒤 다시 부르지 않고 턴을 끝냈다 — 세션은 쉬는 중이고 열린 물음도 없다. 단추는 사람 화면에 떠 있다.
  const live = [central(row("box-h", "u1", QUIET + 600)), central(row("box-other", "u1", QUIET + 600))];
  const real = (f: ReturnType<typeof fake>): Partial<HelperCloseDeps> => { const d: Partial<HelperCloseDeps> = { ...f.deps }; delete d.handoffWaiting; return d; };
  const call = (out: unknown, at: number) => beginHandoffCall("", "box-h", "", at - 50_000)(out, at);
  //  «아직 하는 중» 으로 돌아온 지 9분(상한 10분 안) — 세션은 조용한 지 20분이라 시계만으로는 닫힐 때다.
  call({ tab: "1", done: false, waiting: true }, NOW - 9 * 60_000);
  const a = fake({ live });
  for (const mode of ["idle", "done"] as const) {
    const r = await closeHelperSession("u1", "box-h", mode, real(a), { key: "|u1" });
    assert.deepEqual([r.closed, r.why], [false, "handoff"], `★ 사람이 로그인하는 중인데 닫았다(${mode})`);
  }
  assert.deepEqual([a.log.central.length, a.log.state.length], [0, 0], "넘김 대기 중인데 닫았거나 장부까지 읽었다");
  //  다른 세션에는 표시가 서지 않는다
  assert.equal((await closeHelperSession("u1", "box-other", "idle", real(a), { key: "|u1" })).closed, true, "다른 세션의 넘김 대기로 이 세션을 붙든다");
  //  상한 1ms 전 — 아직 붙든다 / 상한 — 힘을 잃는다
  const waitedAt = NOW - 9 * 60_000;
  const near = fake({ live: [central(row("box-h", "u1", 2 * 3600, { lastActive: Math.floor((waitedAt - 2 * 3600_000) / 1000) }))], now: waitedAt + HANDOFF_WAIT_MAX_MS - 1 });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", real(near), { key: "|u1" })).why, "handoff");
  const late = fake({ live: [central(row("box-h", "u1", 2 * 3600, { lastActive: Math.floor((waitedAt - 2 * 3600_000) / 1000) }))], now: waitedAt + HANDOFF_WAIT_MAX_MS });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", real(late), { key: "|u1" })).closed, true, "★ 상한이 지났는데 넘김 대기 표시가 도우미를 붙든다");
  assert.equal(HANDOFF_WAIT_MAX_MS, 10 * 60_000, "넘김 표시의 상한은 10분이다(2026-12-15 윤상민 — 종전 60분)");
  //  사람이 [완료] 를 눌러 done 으로 끝났다 — 표시가 지워지고 다시 닫힐 수 있다(waiting 표시는 아직 상한 안이다 — 지워지지 않으면 붙든다)
  resetHandoffWait();
  call({ tab: "1", done: false, waiting: true }, NOW - 9 * 60_000);
  call({ tab: "1", done: true }, NOW - 8 * 60_000);
  const b = fake({ live: [central(row("box-h", "u1", QUIET + 5))] });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", real(b), { key: "|u1" })).closed, true, "★ 넘김이 끝났는데 표시가 남아 닫히지 않는다");
});

await t("H10 판정 재료를 읽다 던지면 unknown — 던지지 않는다 · 닫기 0", async () => {
  const live = [central(row("box-h", "u1", QUIET + 60))];
  for (const f of [fake({ live, stateThrows: ["box-h"] }), fake({ live, asksThrows: true }), fake({ live, queuedThrows: true })]) {
    const r = await closeHelperSession("u1", "box-h", "idle", f.deps, { key: "t1|u1" });
    assert.deepEqual([r.closed, r.why, f.log.central.length], [false, "unknown", 0], "★ 재료를 못 읽었는데 던지거나 닫았다");
  }
  //  목록을 직접 읽는 길(문)에서 목록이 던져도 같다
  const l = fake({ listThrows: true });
  assert.deepEqual(await closeHelperSession("u1", "box-h", "done", l.deps, { key: "t1|u1" }), { id: "box-h", closed: false, why: "unknown" });
});

// ── 내 도우미 닫기(문) ────────────────────────────────────────────────────────────────────────────

await t("M1 도우미 기록이 없다 → none · 아무것도 읽지 않는다", async () => {
  const { deps, log } = fake({ live: [central(row("box-x", "u1", 900))], helpers: {} });
  assert.deepEqual(await closeMyHelper("u1", null, deps, "t1|u1"), { id: "", closed: false, why: "none" });
  assert.deepEqual([log.list, log.central.length], [0, 0]);
});

await t("M2 ★ 준 세션이 내 기록에 없다(남의 세션 · 내 일반 세션) → not-helper · 목록 · 장부 · 닫기 0", async () => {
  const live = [central(row("box-mine-normal", "u1", 9000)), central(row("box-theirs", "u2", 9000)), central(row("box-h", "u1", 9000))];
  const { deps, log } = fake({ live, helpers: { u1: ["box-h"], u2: ["box-theirs"] } });
  for (const id of ["box-mine-normal", "box-theirs", "box-nope"]) {
    assert.deepEqual(await closeMyHelper("u1", id, deps, "t1|u1"), { id, closed: false, why: "not-helper" }, `★ 도우미가 아닌 세션(${id})을 이 문으로 닫는다`);
  }
  assert.deepEqual([log.list, log.state.length, log.central.length, log.node.length], [0, 0, 0, 0]);
});

await t("M3 세션을 안 주면 지금 도우미 · M4 지난 도우미도 닫는다", async () => {
  const live = [central(row("box-now", "u1", 30)), central(row("box-old", "u1", 30))];
  const a = fake({ live, helpers: { u1: ["box-now", "box-old"] } });
  const r = await closeMyHelper("u1", null, a.deps, "t1|u1");
  assert.deepEqual([r.closed, r.id, a.log.central], [true, "box-now", ["box-now"]]);
  const b = fake({ live, helpers: { u1: ["box-now", "box-old"] } });
  assert.equal((await closeMyHelper("u1", "box-old", b.deps, "t1|u1")).closed, true);
  assert.deepEqual(b.log.central, ["box-old"]);
});

await t("M5 ★ 맡기기와 한 줄 — 맡기는 중이면 닫기가 기다렸다가 «방금 맡김» 으로 물러난다", async () => {
  const key = helperKey("u1", "t1");
  assert.equal(key, "t1|u1", "가져오기 문의 열쇠 꼴(워크스페이스|사람)과 다르면 한 줄이 안 된다");
  const { deps, log } = fake({ live: [central(row("box-h", "u1", 900))], helpers: { u1: ["box-h"] } });
  const real: Partial<HelperCloseDeps> = { ...deps };
  delete real.sentAt;     // 실제 «맡긴 때» 기억을 쓴다
  let release!: () => void;
  const opening = helperGate.run(key, async () => { await new Promise<void>((r) => { release = r; }); noteHelperSent(key, "box-h", NOW - 1000); });
  const closing = closeMyHelper("u1", "box-h", real, key);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([log.helperIds.length, log.list], [0, 0], "★ 맡기는 사이에 닫기가 끼어들었다");
  release(); await opening;
  const r = await closing;
  assert.deepEqual([r.closed, r.why, log.central.length], [false, "just-sent", 0], "★ 방금 말을 맡긴 도우미를 닫았다");
});

// ── 정비 ──────────────────────────────────────────────────────────────────────────────────────────

await t("S1 ★ 조용한 지 N분 전엔 안 닫는다 · 지나면 닫는다", async () => {
  const live = [central(row("box-h", "u1", QUIET - 30))];
  const a = fake({ live, helpers: { u1: ["box-h"] } });
  const r1 = await sweepConnectHelperIdle(a.deps);
  assert.deepEqual([r1.closed, r1.quiet, a.log.central.length], [[], 0, 0], "★ N분이 되기 전에 닫는다");
  const b = fake({ live, helpers: { u1: ["box-h"] }, now: NOW + 31_000 });
  const r2 = await sweepConnectHelperIdle(b.deps);
  assert.deepEqual([r2.closed, b.log.central], [["box-h"], ["box-h"]], "★ N분이 지났는데 안 닫는다");
});

await t("S2 ★ 일반 세션은 걸리지 않는다 — 조용해도 · 이름이 «연결 도우미» 여도", async () => {
  const live = [central(row("box-normal", "u1", 86_400, { label: "보고서 작성" })), central(row("box-named", "u1", 86_400, { label: "연결 도우미" })), central(row("box-h", "u1", 86_400))];
  const { deps, log } = fake({ live, helpers: { u1: ["box-h"] } });
  const r = await sweepConnectHelperIdle(deps);
  assert.deepEqual(log.central, ["box-h"], "★ 일반 세션이 도우미 규칙으로 닫혔다");
  assert.deepEqual([r.closed, r.kept["not-helper"]], [["box-h"], 2]);
  //  도우미 기록이 아예 없는 사람의 조용한 세션
  const none = fake({ live: [central(row("box-a", "u3", 86_400))], helpers: {} });
  assert.deepEqual([(await sweepConnectHelperIdle(none.deps)).closed, none.log.central.length], [[], 0]);
});

await t("S3 ★ 일하는 중 · 화면에 질문 · 열린 물음이면 안 닫는다", async () => {
  const live = [
    central(row("box-work", "u1", 86_400, { working: true })), central(row("box-hw", "u1", 86_400, { harnessWorking: true })),
    central(row("box-ask", "u1", 86_400, { awaiting: true })), central(row("box-card", "u1", 86_400)),
  ];
  const { deps, log } = fake({ live, helpers: { u1: ["box-work", "box-hw", "box-ask", "box-card"] }, asks: { "box-card": 1 } });
  const r = await sweepConnectHelperIdle(deps);
  assert.deepEqual([r.closed, log.central.length, log.node.length], [[], 0, 0], "★ 일하거나 사람을 기다리는 도우미를 닫았다");
  assert.equal(r.kept["ask-open"], 1);
  assert.equal(r.quiet, 1, "일하는 중 · 질문 중인 세션은 값싼 거르기에서 빠진다(DB 를 읽지 않는다)");
});

await t("S4 사람마다 자기 기록만 — 남의 세션 id 가 내 기록에 있어도 안 닫는다", async () => {
  //  u2 의 세션 id 가 u1 의 기록에 들어 있다(있을 수 없는 일이지만 그래도 닫지 않는다) — 정비는 세션 주인의 기록을 읽는다
  const live = [central(row("box-u2", "u2", 86_400))];
  const { deps, log } = fake({ live, helpers: { u1: ["box-u2"], u2: [] } });
  const r = await sweepConnectHelperIdle(deps);
  assert.deepEqual([r.closed, log.central.length, log.helperIds], [[], 0, ["u2"]]);
});

await t("S5 한 판 상한 · S6 방금 맡긴 도우미 · S7 기록을 못 읽은 사람 · S8 구성원 컴퓨터 · S9 조용한 세션이 없으면 기록을 안 읽는다", async () => {
  const many = Array.from({ length: MAX_HELPER_CLOSES_PER_SWEEP + 2 }, (_, i) => central(row(`box-${i}`, `m${i}`, 86_400)));
  const cap = fake({ live: many, helpers: Object.fromEntries(many.map((x) => [x.row.owner, [x.row.id]])) });
  const rc = await sweepConnectHelperIdle(cap.deps);
  assert.deepEqual([rc.closed.length, rc.kept.capped], [MAX_HELPER_CLOSES_PER_SWEEP, 2]);
  const sent = fake({ live: [central(row("box-h", "u1", 86_400))], helpers: { u1: ["box-h"] }, sent: { "box-h": NOW - 5_000 } });
  assert.deepEqual([(await sweepConnectHelperIdle(sent.deps)).closed, sent.log.central.length], [[], 0], "방금 말을 맡긴 도우미를 닫았다");
  const bad = fake({ live: [central(row("box-a", "u1", 86_400)), central(row("box-b", "u2", 86_400))], helpers: { u2: ["box-b"] }, helperThrows: ["u1"] });
  assert.deepEqual((await sweepConnectHelperIdle(bad.deps)).closed, ["box-b"], "한 사람의 기록 읽기 실패가 다른 사람까지 막는다");
  const pc = fake({ live: [onNode(row("box-pc", "u1", 86_400), "win-pc")], helpers: { u1: ["box-pc"] } });
  assert.deepEqual([(await sweepConnectHelperIdle(pc.deps)).closed, pc.log.node], [["box-pc"], [{ node: "win-pc", id: "box-pc", owner: "u1" }]]);
  const busy = fake({ live: [central(row("box-h", "u1", 30)), central(row("box-w", "u1", 86_400, { working: true }))], helpers: { u1: ["box-h", "box-w"] } });
  await sweepConnectHelperIdle(busy.deps);
  assert.equal(busy.log.helperIds.length, 0, "조용한 세션이 없는데 도우미 기록을 읽었다");
});

await t("S10 ★ 넘김 대기 중인 도우미는 정비가 닫지 않는다 · 문도 닫지 않는다", async () => {
  const live = [central(row("box-wait", "u1", 86_400)), central(row("box-free", "u1", 86_400))];
  const { deps, log } = fake({ live, helpers: { u1: ["box-wait", "box-free"] }, handoff: ["box-wait"] });
  const r = await sweepConnectHelperIdle(deps);
  assert.deepEqual([r.closed, log.central], [["box-free"], ["box-free"]], "★ 사람이 로그인하는 중인 도우미를 정비가 닫았다");
  assert.equal(r.quiet, 1, "넘김 대기 세션은 값싼 거르기에서 빠진다(DB 를 읽지 않는다)");
  const door = fake({ live: [central(row("box-wait", "u1", 86_400))], helpers: { u1: ["box-wait"] }, handoff: ["box-wait"] });
  const m = await closeMyHelper("u1", "box-wait", door.deps, "t1|u1");
  assert.deepEqual([m.closed, m.why, door.log.central.length], [false, "handoff", 0], "★ 문이 넘김 대기 중인 도우미를 닫았다");
});

await t("S10-1 ★ #6820 정비가 함께 쓰는 목록(5초 안)은 거르는 데만 쓴다 — 닫는 판단은 새로 읽은 목록으로 한다", async () => {
  const quiet = [central(row("box-h", "u1", 86_400))];
  const none = fake({ recent: [central(row("box-h", "u1", 30))], live: quiet, helpers: { u1: ["box-h"] } });
  assert.deepEqual([(await sweepConnectHelperIdle(none.deps)).closed, none.log.list], [[], 1], "닫을 것이 없는데 목록을 또 읽었다");
  const working = fake({ recent: quiet, live: [central(row("box-h", "u1", 0, { working: true }))], helpers: { u1: ["box-h"] } });
  const r = await sweepConnectHelperIdle(working.deps);
  assert.deepEqual([r.closed, r.kept, working.log.central, working.log.list], [[], { working: 1 }, [], 2], "★ 묵은 목록만 믿고, 그사이 일을 시작한 도우미를 닫았다");
  const gone = fake({ recent: quiet, live: [], helpers: { u1: ["box-h"] } });
  assert.deepEqual([(await sweepConnectHelperIdle(gone.deps)).kept, gone.log.central], [{ gone: 1 }, []]);
});

await t("S11 한 세션의 판정이 던져도 그 판의 남은 후보는 닫는다", async () => {
  const live = [central(row("box-bad", "u1", 86_400)), central(row("box-ok", "u2", 86_400))];
  const { deps, log } = fake({ live, helpers: { u1: ["box-bad"], u2: ["box-ok"] }, stateThrows: ["box-bad"] });
  const r = await sweepConnectHelperIdle(deps);
  assert.deepEqual([r.closed, log.central, r.kept.unknown], [["box-ok"], ["box-ok"], 1], "★ 한 세션의 실패로 남은 후보를 건너뛰었다");
});

// ── 배선 ──────────────────────────────────────────────────────────────────────────────────────────

await t("W1 요청 정비표에 올라 있다 — 테넌트 · 1분 · 하우스키핑 표시(매니지드는 이 표가, 셀프호스트는 하우스키핑이 같은 정의로 돈다)", () => {
  const job = SWEEP_JOBS.find((j) => j.key === "connect-helper-close");
  assert.ok(job, "★ 정비표에 없다 — 매니지드에서는 이 표 말고 도는 자리가 없다");
  assert.deepEqual([job!.intervalMs, job!.scope ?? "tenant", job!.housekeeping], [CONNECT_HELPER_CLOSE_SWEEP_MS, "tenant", true]);
  assert.equal(CONNECT_HELPER_CLOSE_SWEEP_MS, 60_000);
  const table = readFileSync(new URL("../../src/sessions/outbox-request-sweep.ts", import.meta.url), "utf8");
  assert.match(table, /key: "connect-helper-close"[\s\S]{0,160}?import\("\.\/connect-helper-close\.js"\)\.then\(\(m\) => m\.sweepConnectHelperIdle\(\)\)/, "정비가 다른 함수를 부른다");
});

await t("W2 실제 닫기 = 보관(reclaim · 안 본 결과 없음) · W3 목록 출처 · W4 기록 기억 < 조용함 시계", () => {
  const src = readFileSync(new URL("../../src/sessions/connect-helper-close.ts", import.meta.url), "utf8");
  assert.match(src, /reapCentralSession\(id, \{ why: "reclaim", seen: true \}\)/, "중앙 닫기가 행을 남기는 보관이 아니다");
  assert.match(src, /reapNodeSession\(nodeId, id, owner, \{ seen: async \(\) => true \}\)/, "구성원 컴퓨터 닫기가 보관이 아니다");
  //  2턴 대기의 상한은 2턴 판정의 것 그대로다(두 벌로 적지 않는다)
  assert.match(src, /secondTurnBound\(\(await getLivProfile\(member\)\)\?\.welcome, sid, nowMs, SECOND_TURN_STALE_MS\)/, "2턴 대기 판정이 2턴 판정의 상한을 안 쓴다");
  assert.doesNotMatch(src, /deleteSessionState|killSession\(/, "★ 장부 행을 지우는 길을 쓴다 — «도우미» 표시와 대화 기록이 사라진다");
  //  목록은 중앙 한 곳(listCentralSessions) + 노드별 스냅샷. 대기 알림의 계수가 든 길(nodeSessionsInScope)은 부르지 않는다.
  assert.match(src, /reg\.listCentralSessions\(o\)/);
  assert.match(src, /reg\.nodeSnapshotsInScope\(\)/);
  assert.match(src, /if \(n\.self \|\| n\.declared \|\| !n\.online \|\| !\(n\.stateAgeMs <= reg\.NODE_STATE_STALE_MS\)\) continue;/, "끊겼거나 낡은 컴퓨터의 스냅샷으로 판정한다");
  assert.doesNotMatch(src.replace(/^\s*(\/\/|\*|\/\*).*$/gm, ""), /nodeSessionsInScope\(/);
  //  닫는 대상은 기록의 id 뿐 — 이름으로 가르는 코드가 없다
  assert.doesNotMatch(src.replace(/^\s*(\/\/|\*|\/\*).*$/gm, ""), /CONNECT_HELPER_LABEL|\.label\b/, "이름으로 도우미를 가른다");
  assert.ok(HELPER_IDS_MEMO_MS < HELPER_QUIET_MIN * 60_000, "기록 기억이 조용함 시계보다 길면 새 도우미를 놓친다");
  //  넘김 대기는 서버의 browser_handoff 가 적은 기억을 같은 열쇠(워크스페이스)로 읽는다 · «없다» 확답은 말 넣기 통로와 같은 재료
  assert.match(src, /handoffWaiting: \(id, nowMs\) => handoffWaiting\(tenantKey\(\), id, nowMs\)/, "실제 의존이 넘김 대기 기억을 안 읽는다");
  assert.match(src, /sessionGoneVerdict\(id\)/);
  assert.match(src, /reg\.nodeRpc<boolean>\(pc, "gone", \{ id \}\)/);
  const browser = readFileSync(new URL("../../src/capabilities/browser.ts", import.meta.url), "utf8");
  assert.match(browser, /beginHandoffCall\(String\(currentTenant\(\)\?\.id \?\? ""\), ctx\.session,/, "browser_handoff 가 넘김 대기를 같은 열쇠로 적지 않는다");
});

// ── 게이트웨이가 다시 뜬 뒤(#5999 · 운영 실측 2026-12-15 01:29Z) ─────────────────────────────────────────────
//  사람이 로그인 넘김을 하는 중에 매니지드 롤로 게이트웨이가 다시 떴다. «넘김 대기 중» 표시는 프로세스 메모리라 사라졌고, 새 프로세스의 정비가
//  10분 뒤 그 도우미를 닫았다. 다시 뜬 프로세스는 자기가 뜨기 전에 마지막으로 움직인 도우미가 넘김 대기였는지 모른다 — 그래서 그런 도우미는
//  넘김 표시의 상한(HANDOFF_WAIT_MAX_MS)만큼 기다린다.
//  ★ 2026-12-15 윤상민 «3번은 10분으로» — 그 상한이 60분에서 **10분**이 됐다. 기본 조용함 시계(10분)와 같은 크기라 **기본값에서는 뜨기 전 도우미도
//   마지막 움직임 + 10분에 닫힌다**(종전 이 표는 60분을 고정했다 — 한 시간 붙잡는 것이 결정으로 걷혔다). 닫힌 뒤는 화면이 받는다(가져오기 창의
//   «도우미가 쉬고 있어요» · [이어서 하기] — scripts/connect-hub-runtime.test.mjs C 행). «뜨기 전이면 상한까지» 라는 규칙 자체는 그대로라,
//   더 짧은 시계(quietMin 5분)를 준 호출로 그 규칙을 잰다.
//
//  엣지 표(마지막 움직임 × 뜬 때 × 길 × 시계):
//   | 마지막 움직임        | 시계(quietMin) | 조용한 지       | 길   | 기대                                          | 행 |
//   | 뜨기 전              | 5분            | 7분             | 정비 | 안 닫는다 — 마감 = 마지막 움직임 + 10분(상한)  | R1 |
//   | 뜨기 전              | 5분            | 10분 − 1초      | 정비 | 안 닫는다(경계)                                | R1 |
//   | 뜨기 전              | 5분            | 정확히 10분     | 정비 | 닫는다(경계)                                   | R1 |
//   | 뜨기 전              | 기본(10분)     | 10분 − 1초 / 10분 | 정비 | 안 닫는다 / 닫는다 — 상한 = 기본 시계(60분을 기다리지 않는다) | R1 |
//   | 뜬 뒤                | 5분 · 기본     | 그 시계         | 정비 | 닫는다(종전 — 표시가 정확하다)                 | R2 |
//   | 정확히 뜬 때         | 5분            | 5분             | 정비 | 닫는다(경계 — «전» 이 아니다)                  | R2 |
//   | 뜨기 전 · 그 뒤 맡김 | 5분            | 맡긴 뒤 5분     | 정비 | 닫는다(뜬 뒤에 말을 맡겼다 = 뜬 뒤의 움직임)   | R2 |
//   | 뜨기 전              | —              | 5초             | 문   | 닫는다(화면이 끝을 안다 — 시계를 안 본다)      | R3 |
//   | 뜬 때를 모름(0 · 음수)| 5분           | 5분             | 정비 | 닫는다(종전 그대로)                            | R3 |
//   | 뜨기 전 · 시계를 상한보다 길게 줌 | 90분 | 그 값         | 정비 | 긴 쪽을 따른다                                 | R3 |
//   | (정비 · 문 전체)     | 기본           | 11분 / 10분 − 1초 | 정비 | 뜨기 전 도우미도 10분이 지나면 닫는다 · 그 전엔 남긴다 · 문은 닫는다 | R4 |
//   | (한 세션 닫기)       | 5분            | 7분             | 정비 | 뜨기 전이면 남긴다(장부를 읽지 않는다) · (대조) 뜬 때를 모르면 닫는다 | R4 |
//   | (배선)               | 1분            | 뜨기 2분 전     | 정비 | 실제 의존의 «뜬 때» 가 판정에 닿는다           | R5 |
const CAP = HANDOFF_WAIT_MAX_MS / 1000;   // 넘김 표시의 상한(초) — 다시 뜬 뒤 모르는 도우미가 기다리는 시간과 같다
const SHORT = 5;                           // 상한보다 짧은 시계(분) — «뜨기 전이면 상한까지» 를 드러낸다
await t("R1 ★ 뜨기 전에 마지막으로 움직인 도우미 — 짧은 시계(5분)가 지나도 안 닫는다 · 마감은 마지막 움직임 + 상한 10분(1초 전 keep · 정각 close) · 기본 시계에서는 10분에 닫힌다", () => {
  assert.equal(CAP, 600, "넘김 표시의 상한이 바뀌었다 — 이 표의 10분도 함께 본다");
  assert.ok(SHORT * 60 < CAP, "시험 전제 — 짧은 시계가 상한보다 짧아야 이 표가 무엇을 잰다");
  const BOOT = NOW - 60_000;   // 1분 전에 떴다
  const v = helperCloseVerdict(facts(7 * 60), NOT_VIEWED, "idle", NOW, SHORT, BOOT);   // 7분 전에 마지막으로 움직였다(뜨기 전)
  assert.deepEqual(v, { act: "keep", why: "quiet-clock", dueAtSec: NOW_SEC - 7 * 60 + CAP }, "★ 다시 뜬 게이트웨이가 넘김 대기였을지 모르는 도우미를 짧은 시계로 닫는다");
  const B2 = NOW - 1000;       // 방금 떴다 — 9분 59초 · 10분 전에 움직인 도우미
  assert.equal(helperCloseVerdict(facts(CAP - 1), NOT_VIEWED, "idle", NOW, SHORT, B2).act, "keep", "경계 — 상한 1초 전");
  assert.deepEqual(helperCloseVerdict(facts(CAP), NOT_VIEWED, "idle", NOW, SHORT, B2), { act: "close", quietSec: CAP }, "경계 — 정확히 상한이면 닫는다(영영 남기지 않는다)");
  //  기본 시계(10분)는 상한과 같다 — 뜨기 전 도우미도 10분에 닫힌다(2026-12-15 결정: 60분을 붙잡지 않는다).
  assert.equal(helperCloseVerdict(facts(QUIET - 1), NOT_VIEWED, "idle", NOW, undefined, B2).act, "keep");
  assert.deepEqual(helperCloseVerdict(facts(QUIET), NOT_VIEWED, "idle", NOW, undefined, B2), { act: "close", quietSec: QUIET }, "★ 뜨기 전 도우미를 10분 넘게 붙든다(상한은 10분이다 — 종전 60분)");
});
await t("R2 뜬 뒤에 움직인 도우미는 종전 그대로 N분 — 정확히 뜬 때 · 뜬 뒤에 말을 맡긴 것도 «뜬 뒤»", () => {
  const BOOT = NOW - 3 * 3600_000;   // 3시간 전에 떴다
  assert.deepEqual(helperCloseVerdict(facts(QUIET), NOT_VIEWED, "idle", NOW, undefined, BOOT), { act: "close", quietSec: QUIET });
  assert.equal(helperCloseVerdict(facts(QUIET - 1), NOT_VIEWED, "idle", NOW, undefined, BOOT).act, "keep");
  assert.deepEqual(helperCloseVerdict(facts(SHORT * 60), NOT_VIEWED, "idle", NOW, SHORT, BOOT), { act: "close", quietSec: SHORT * 60 }, "★ 뜬 뒤에 움직인 도우미까지 상한을 기다린다(늘 늦게 닫힌다)");
  assert.equal(helperCloseVerdict(facts(SHORT * 60 - 1), NOT_VIEWED, "idle", NOW, SHORT, BOOT).act, "keep");
  const AT = NOW - SHORT * 60_000;     // 마지막 움직임과 같은 순간에 떴다
  assert.equal(helperCloseVerdict(facts(SHORT * 60), NOT_VIEWED, "idle", NOW, SHORT, AT).act, "close", "경계 — 정확히 뜬 때의 움직임은 «전» 이 아니다");
  assert.equal(helperCloseVerdict(facts(SHORT * 60), NOT_VIEWED, "idle", NOW, SHORT, AT + 1).act, "keep", "경계 — 1ms 라도 먼저 움직였으면 «전» 이다");
  //  마지막 작업은 뜨기 전이지만, 뜬 뒤에 말을 맡겼다(sentAtMs) — 그 맡김이 마지막 움직임이다.
  const B3 = NOW - 20 * 60_000;
  const sent = NOW - SHORT * 60_000;
  assert.deepEqual(helperCloseVerdict(facts(3 * QUIET, { sentAtMs: sent }), NOT_VIEWED, "idle", NOW, SHORT, B3), { act: "close", quietSec: SHORT * 60 });
});
await t("R3 화면이 알린 끝은 뜬 때를 보지 않는다 · 뜬 때를 모르면 종전 그대로 · 더 긴 quietMin 은 그대로 따른다", () => {
  const BOOT = NOW - 60_000;
  assert.deepEqual(helperCloseVerdict(facts(5), NOT_VIEWED, "done", NOW, undefined, BOOT), { act: "close", quietSec: 5 }, "★ 연결이 끝났다고 화면이 알렸는데 시계를 기다린다");
  for (const boot of [0, -1, Number.NaN]) assert.equal(helperCloseVerdict(facts(SHORT * 60), NOT_VIEWED, "idle", NOW, SHORT, boot).act, "close", `뜬 때를 모르는데(${boot}) 종전과 다르다`);
  assert.equal(helperCloseVerdict(facts(CAP + 60), NOT_VIEWED, "idle", NOW, 90, BOOT).act, "keep", "quietMin 90분을 줬는데 상한(10분)에 닫는다");
  assert.equal(helperCloseVerdict(facts(90 * 60), NOT_VIEWED, "idle", NOW, 90, BOOT).act, "close");
  //  뜨기 전 · 뜬 뒤 · 움직임 모름 · 뜬 때 모름 — 뜨기 전일 때만 상한(10분)으로 늘린다. 기본 시계(10분)는 어느 쪽이든 10분이다.
  assert.deepEqual([quietMinFor(NOW_SEC - 900, SHORT, NOW), quietMinFor(NOW_SEC - 900, SHORT, NOW - 3600_000), quietMinFor(0, SHORT, NOW), quietMinFor(NOW_SEC - 900, SHORT, 0)], [10, SHORT, SHORT, SHORT]);
  assert.deepEqual([quietMinFor(NOW_SEC - 900, 10, NOW), quietMinFor(NOW_SEC - 900, 10, NOW - 3600_000), quietMinFor(NOW_SEC - 900, 30, NOW)], [10, 10, 30]);
});
await t("R4 ★ 정비 — 뜨기 전에 움직인 도우미도 10분이 지나면 닫는다(60분을 붙잡지 않는다) · 그 전엔 남긴다 · 문은 바로 닫는다 / 짧은 시계의 한 세션 닫기는 뜨기 전이면 상한까지 남긴다", async () => {
  const BOOT = NOW - 30_000;                                 // 30초 전에 떴다(그 뒤로 움직임이 없다)
  const live = [central(row("box-h", "u1", QUIET + 60))];   // 11분 전에 마지막으로 움직였다(뜨기 전)
  const a = fake({ live, helpers: { u1: ["box-h"] }, boot: BOOT });
  assert.deepEqual((await sweepConnectHelperIdle(a.deps)).closed, ["box-h"], "★ 다시 뜬 뒤 상한(10분)이 지난 도우미를 정비가 안 닫는다(종전 60분 — 2026-12-15 결정으로 10분)");
  //  상한 1초 전 — 남긴다. 값싼 거르기에서 이미 빠진다(분마다 도는 정비가 그 도우미 때문에 도우미 기록 · 장부를 읽지 않는다 · 로그의 quiet 도 0).
  const early = fake({ live: [central(row("box-h", "u1", QUIET - 1))], helpers: { u1: ["box-h"] }, boot: BOOT });
  const r1 = await sweepConnectHelperIdle(early.deps);
  assert.deepEqual([r1.closed, r1.quiet, early.log.helperIds.length, early.log.state.length, early.log.central.length], [[], 0, 0, 0, 0], "상한 전인데 닫았거나 DB 를 읽었다");
  //  한 세션 닫기에 짧은 시계(5분)를 줘도 — 뜨기 전에 움직인 도우미(7분)는 상한까지 남는다. 장부를 읽기 전에 시계에서 멈춘다.
  const seven = [central(row("box-h", "u1", 7 * 60))];
  const one = fake({ live: seven, helpers: { u1: ["box-h"] }, boot: BOOT });
  const o1 = await closeHelperSession("u1", "box-h", "idle", one.deps, { key: "t1|u1", quietMin: SHORT });
  assert.deepEqual([o1.closed, o1.why, one.log.state.length], [false, "quiet-clock", 0], "★ 다시 뜬 게이트웨이가 넘김 대기였을지 모르는 도우미를 짧은 시계로 닫았다(운영 2026-12-15 01:39Z 의 꼴)");
  const c = fake({ live: seven, helpers: { u1: ["box-h"] } });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", c.deps, { key: "t1|u1", quietMin: SHORT })).closed, true, "(대조) 뜬 때를 모르는 장면은 그 시계대로 닫혀야 한다");
  const door = fake({ live: seven, helpers: { u1: ["box-h"] }, boot: BOOT });
  assert.equal((await closeMyHelper("u1", "box-h", door.deps, "t1|u1")).closed, true, "화면이 연결의 끝을 알렸는데 닫지 않는다");
  //  구성원 컴퓨터의 도우미도 같다(운영에서 닫힌 세션이 이 자리였다) — 상한 전엔 남기고, 지나면 그 컴퓨터에 닫기를 보낸다.
  const n0 = fake({ live: [{ row: row("box-n", "u1", QUIET - 1), node: "pc1" }], helpers: { u1: ["box-n"] }, boot: BOOT });
  assert.deepEqual([(await sweepConnectHelperIdle(n0.deps)).closed, n0.log.node.length], [[], 0]);
  const n1 = fake({ live: [{ row: row("box-n", "u1", QUIET + 60), node: "pc1" }], helpers: { u1: ["box-n"] }, boot: BOOT });
  assert.deepEqual([(await sweepConnectHelperIdle(n1.deps)).closed, n1.log.node.map((x) => x.id)], [["box-n"], ["box-n"]]);
});
await t("R5 배선 — 실제 의존의 «뜬 때» 가 판정에 닿는다(이 시험 프로세스가 뜨기 전에 움직인 도우미는 짧은 시계가 지나도 남는다)", async () => {
  //  bootAt 을 주지 않는다 → 모듈의 실제 값(이 프로세스가 뜬 때). 실제 시계로, **이 프로세스가 뜨기 2분 전**에 움직인 도우미에 1분 시계를 준다 —
  //   «뜬 때» 가 판정에 닿으면 상한(10분)까지 남고, 닿지 않으면 1분 시계로 닫힌다. «지금부터 2분 전» 으로 잡으면 이 시험 프로세스가 오래 돌았을 때
  //   (묶어 돌리기 · 느린 러너) 뜬 뒤가 되어 거짓 빨강이 난다(격리 리뷰) — 가동 시간을 더해 잡는다.
  const realNow = Date.now();
  const ago = Math.ceil(process.uptime()) + 120;   // 뜨기 2분 전 — 1분 시계는 넘고 상한(10분)에는 못 미친다(가동 8분까지)
  assert.ok(ago < CAP, "시험 전제 — 이 프로세스가 너무 오래 돌았다(뜨기 전 2분이 상한 10분을 넘는다)");
  const r = row("box-h", "u1", 0, { lastActive: Math.floor(realNow / 1000) - ago, created: Math.floor(realNow / 1000) - 7200, lastReport: { phase: "idle", at: Math.floor(realNow / 1000) - ago, bg: 0, wake: 0, cron: 0 } } as never);
  const f = fake({ live: [central(r)], helpers: { u1: ["box-h"] }, now: realNow });
  const deps = { ...f.deps } as Partial<HelperCloseDeps>;
  delete deps.bootAt;
  const o = await closeHelperSession("u1", "box-h", "idle", deps, { key: "t1|u1", quietMin: 1 });
  assert.deepEqual([o.closed, o.why, f.log.central.length], [false, "quiet-clock", 0], "★ 실제 «뜬 때» 가 판정에 닿지 않는다 — 다시 뜬 뒤 모르는 도우미가 주어진 시계대로 닫힌다");
  //  (대조) 같은 도우미 · 같은 시계인데 뜬 때를 모른다고 주면 닫힌다 — 위 결과가 «뜬 때» 때문임을 보인다.
  const g = fake({ live: [central(r)], helpers: { u1: ["box-h"] }, now: realNow });
  assert.equal((await closeHelperSession("u1", "box-h", "idle", g.deps, { key: "t1|u1", quietMin: 1 })).closed, true);
  const src = readFileSync(new URL("../../src/sessions/connect-helper-close.ts", import.meta.url), "utf8");
  assert.equal((src.match(/d\.bootAt\(\)/g) || []).length, 3, "판정을 부르는 세 자리(값싼 판정 · 다시 판정 · 정비의 거르기) 모두에 뜬 때를 넘긴다");
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
