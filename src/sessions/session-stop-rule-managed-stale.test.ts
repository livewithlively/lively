// #6174 — 매니지드의 오래 남은 «백그라운드» 세션. 마지막 턴 끝 보고가 «백그라운드 작업 있음» 인 세션은 종전엔 시간 제한 없이 남았다
//  (2026-12-13 운영: 그런 claude 세션 5개가 최장 21일 · 프로세스를 본 넷 중 셋은 도는 작업이 없었다 — 보고만 굳었다).
//  사양(윤상민 2026-12-13 «매니지드에도 24시간 확인 규칙을 확인 글 보내기까지 포함해 적용»): 아무도 안 본 지 stop_stale_minutes(기본 1440)가
//   지나면 — 실제로 도는 작업이 없으면 끄고, 있으면 그 세션 주인 이름으로 확인 글을 보낸다. 원격 PC 의 #5623 과 같은 규칙의 «백그라운드» 갈래다.
//   대화 id 없는 세션은 매니지드에선 이 규칙이 다루지 않는다(옛 회수 시계 몫).
//  틀리면 티가 크다:
//   🔴 24시간 전에 건드리면 — 백그라운드로 도는 일이 죽거나 사람이 안 보낸 글이 들어간다.
//   🔴 도는 작업이 있는 세션을 끄면 — 일이 죽는다.
//   🔴 대화 id 없는 세션을 이 규칙이 «맡는다» 고 답하면 — 옛 회수 시계가 손을 떼어 그 세션이 더 오래 남는다.
//   🔴 백그라운드 세션을 24시간 전에 «안 맡는다» 고 답하면 — 옛 시계(붙음 240분 · 작업 480분)가 도는 일을 끈다.
import { strict as assert } from "node:assert";
import test from "node:test";
import {
  stopVerdict, stopMinutesOf, stopRuleDecides, sessionsUnderStopRule, sweepSessionStopRule, resetStopRule, remindCentralSession,
  STALE_REMINDER_TEXT, type StopFacts, type StopRuleDeps,
} from "./session-stop-rule.js";
import { normalizeSessionReclaimPolicy, DEFAULT_SESSION_RECLAIM_POLICY } from "./session-reclaim-policy.js";
import type { SessionInfo } from "../terminal/terminal-sessions.js";
import type { SessionState } from "./session-state.js";

const NOW = 1_800_000_000;
const DAY_SEC = 86_400;
const NOT_VIEWING = { viewing: false, unknown: false, endedAtMs: 0 };
const START = NOW - 600;
const DUE = START + DAY_SEC;
/** 매니지드가 실제로 쓰는 분 — 정책 기본값에서 읽는다(시험이 값을 따로 지어내지 않는다). */
const MANAGED = stopMinutesOf({});

const bg = (o: Partial<StopFacts> = {}): StopFacts => ({
  harness: "claude", observed: true, managed: false, hasState: true, kind: "human", convMapped: true, runtime: "tui",
  agentState: "offline", working: false, harnessWorking: false, awaiting: false, background: false,
  lastReport: { phase: "idle", at: START, bg: 1, wake: 0, cron: 0 },
  lastActive: START, lastViewed: 0, created: NOW - 3600,
  ...o,
});
const verdict = (f: StopFacts, now: number, p = MANAGED, v = NOT_VIEWING) => stopVerdict(f, v, p, now);

// ── M. 판정 ──────────────────────────────────────────────────────────────────────────────────────
test("M1 백그라운드 세션은 24시간이 되기 1초 전까지 남는다 — 마감을 알려 준다", () => {
  assert.deepEqual(verdict(bg(), DUE - 1), { act: "keep", why: "stale-clock", state: "done", dueAt: DUE });
  assert.equal(verdict(bg(), START + 3 * 60 + 1).act, "keep", "완료 분(3)으로는 끄지 않는다");
});
test("M2 경계 — 정확히 24시간이면 «오래 남음 · 백그라운드» 로 넘긴다", () => {
  assert.deepEqual(verdict(bg(), DUE), { act: "stop", state: "done", since: START, dueAt: DUE, stale: "background" });
});
test("M3 화면의 백그라운드 표식만 있는 세션도 같은 갈래다", () => {
  const r = verdict(bg({ background: true, lastReport: null }), DUE);
  assert.equal(r.act === "stop" && r.stale, "background");
});
test("M4 대화 id 없는 세션은 24시간 전에도 60일 뒤에도 no-conv 로 남는다(이 규칙이 다루지 않는다)", () => {
  const noConv = bg({ convMapped: false, lastReport: null });
  assert.deepEqual(verdict(noConv, START + 60), { act: "keep", why: "no-conv" });
  assert.deepEqual(verdict(noConv, START + 60 * DAY_SEC), { act: "keep", why: "no-conv" });
});
test("M5 stop_stale_minutes 0 은 끔 — 백그라운드 세션은 60일 뒤에도 종전대로 남고, 분에 그 칸이 없다", () => {
  const off = stopMinutesOf({ stop_stale_minutes: 0 });
  assert.deepEqual(off, { doneMin: 3, askingMin: 60 });
  assert.deepEqual(verdict(bg(), START + 60 * DAY_SEC, off), { act: "keep", why: "background" });
});
test("M6 칸이 없거나 잡값이면 기본 24시간 · 준 값은 그대로", () => {
  for (const p of [{}, { stop_stale_minutes: -5 }, { stop_stale_minutes: Number.NaN }, { stop_stale_minutes: "x" as unknown as number }]) {
    assert.equal(stopMinutesOf(p).staleMin, 1440, JSON.stringify(p));
    assert.equal(stopMinutesOf(p).staleBgOnly, true);
  }
  assert.equal(stopMinutesOf({ stop_stale_minutes: 60 }).staleMin, 60);
  assert.equal(verdict(bg(), START + 3600, stopMinutesOf({ stop_stale_minutes: 60 })).act, "stop");
});
test("M7 보는 중 · 모름 · 작업 중이면 24시간이 지나도 건드리지 않는다", () => {
  const late = DUE + DAY_SEC;
  assert.deepEqual(verdict(bg(), late, MANAGED, { viewing: true, unknown: false, endedAtMs: 0 }), { act: "keep", why: "viewing" });
  assert.deepEqual(verdict(bg(), late, MANAGED, { viewing: false, unknown: true, endedAtMs: 0 }), { act: "keep", why: "view-unknown" });
  assert.deepEqual(verdict(bg({ working: true }), late), { act: "keep", why: "working" });
});
test("M8 시계는 «안 보기 시작» 에서 잰다 — 활동이 오래됐어도 방금 본 세션은 24시간을 다시 센다", () => {
  const leftAt = DUE + 3600;
  const r = verdict(bg(), leftAt + 60, MANAGED, { viewing: false, unknown: false, endedAtMs: leftAt * 1000 });
  assert.deepEqual(r, { act: "keep", why: "stale-clock", state: "done", dueAt: leftAt + DAY_SEC });
});
test("M9 백그라운드가 없는 완료 세션은 종전대로 3분이다", () => {
  const done = bg({ lastReport: { phase: "idle", at: START, bg: 0, wake: 0, cron: 0 } });
  assert.equal(verdict(done, START + 3 * 60 - 1).act, "keep");
  assert.deepEqual(verdict(done, START + 3 * 60), { act: "stop", state: "done", since: START, dueAt: START + 180 });
});

// ── R. 옛 회수 시계와의 경계 ─────────────────────────────────────────────────────────────────────
const row = (id: string, o: Partial<SessionInfo> = {}): SessionInfo => ({
  id, label: id, harness: "claude", dir: "/w", autoApprove: false, owner: "a", owned: true, created: START - 3600,
  attached: false, invites: [], flags: {}, projectId: 0, agentState: "offline", lastActive: START,
  lastReport: { phase: "idle", at: START, bg: 1, wake: 0, cron: 0 }, ...o,
} as SessionInfo);
const stOf = (id: string, conv: string | null = `c-${id}`) => ({ id, kind: "human", claude_session_id: conv } as unknown as SessionState);

test("M10 백그라운드 세션은 24시간 전에도 후에도 이 규칙이 맡는다(옛 시계가 손을 뗀다)", () => {
  assert.equal(stopRuleDecides(verdict(bg(), DUE - 1)), true);
  assert.equal(stopRuleDecides(verdict(bg(), DUE)), true);
  for (const now of [START + 60, DUE - 1, DUE, DUE + DAY_SEC]) {
    const got = sessionsUnderStopRule([row("box-bg")], [stOf("box-bg")], new Set(), {}, { enabled: () => true, view: () => NOT_VIEWING, now: () => now * 1000 });
    assert.deepEqual([...got], ["box-bg"], `now=${now - START}s`);
  }
});
test("M11 대화 id 없는 세션은 이 규칙이 맡지 않는다(옛 시계 몫) — 24시간 전에도 후에도", () => {
  for (const now of [START + 60, DUE + DAY_SEC]) {
    const got = sessionsUnderStopRule([row("box-nc", { lastReport: undefined })], [stOf("box-nc", null)], new Set(), {},
      { enabled: () => true, view: () => NOT_VIEWING, now: () => now * 1000 });
    assert.deepEqual([...got], [], `now=${now - START}s`);
  }
});

// ── E. 집행 — 부작용으로 단언한다(무엇을 껐나 · 누구에게 무슨 글을 보냈나 · 프로브를 몇 번 쳤나) ─────────────
const SCREEN = ["────────────────", "❯ ", "────────────────", "  ? for shortcuts"].join("\n");
interface Spy { reaped: string[]; reminded: Array<{ id: string; text: string; why: string }>; probes: string[][] }
function deps(rows: SessionInfo[], o: { jobs?: string[]; unknown?: string[]; now?: () => number; remind?: StopRuleDeps["remind"] } = {}): { d: Partial<StopRuleDeps>; spy: Spy } {
  const spy: Spy = { reaped: [], reminded: [], probes: [] };
  const d: Partial<StopRuleDeps> = {
    enabled: () => true,
    loadPolicy: async () => ({}),                    // 정책 기본값 — 매니지드가 실제로 쓰는 분을 스윕이 스스로 읽는다
    listLive: async () => rows,
    listStates: async () => rows.map((r) => ({ id: r.id, owner: "a", kind: "human", claude_session_id: `c-${r.id}` } as unknown as SessionState)),
    listManaged: async () => [],
    view: () => NOT_VIEWING,
    jobVerdicts: async (ids) => { spy.probes.push([...ids]); return { jobs: new Set(o.jobs ?? []), unknown: new Set(o.unknown ?? []) }; },
    capture: async () => SCREEN,
    quotaWait: async () => null,
    keys: async () => {},
    saveNote: async () => {},
    markLastRun: async () => {},
    reap: async (id) => { spy.reaped.push(id); },
    remind: async (id, text, why) => { spy.reminded.push({ id, text, why }); },
    sleep: async () => {},
    now: o.now ?? (() => (DUE + 60) * 1000),
    arm: () => {},
  };
  if (o.remind) d.remind = o.remind;
  return { d, spy };
}
test.beforeEach(() => resetStopRule());

test("M12 24시간 지난 백그라운드 세션 — 도는 작업이 없으면 끈다(글은 안 보낸다) · 24시간 전이면 프로브조차 안 친다", async () => {
  const { d, spy } = deps([row("box-a")]);
  const r = await sweepSessionStopRule(d);
  assert.deepEqual([spy.reaped, spy.reminded], [["box-a"], []]);
  assert.equal(r.stopped.length, 1);
  assert.deepEqual(spy.probes, [["box-a"]], "배선 — 작업 판정을 실제로 물었다");
  resetStopRule();
  const early = deps([row("box-a")], { now: () => (DUE - 60) * 1000 });
  const r2 = await sweepSessionStopRule(early.d);
  assert.deepEqual([early.spy.reaped, early.spy.reminded, early.spy.probes], [[], [], []]);
  assert.equal(r2.kept["stale-clock"], 1);
});
test("M13 도는 작업이 있으면 끄지 않고 확인 글을 한 번 보낸다 — 다음 판에는 다시 보내지 않는다", async () => {
  const { d, spy } = deps([row("box-a")], { jobs: ["box-a"] });
  const r = await sweepSessionStopRule(d);
  assert.deepEqual(spy.reaped, []);
  assert.deepEqual(spy.reminded, [{ id: "box-a", text: STALE_REMINDER_TEXT, why: "background" }]);
  assert.equal(r.kept.reminded, 1);
  const r2 = await sweepSessionStopRule(d);
  assert.equal(spy.reminded.length, 1, "같은 세션에 판마다 글을 보내면 모델 턴이 끝없이 돈다");
  assert.equal(r2.kept["remind-wait"], 1);
  assert.deepEqual(spy.reaped, []);
});
test("M13b 확인 글에 답해 백그라운드가 0 이 된 세션은 평소 규칙(완료 + 3분)이 끈다 — 확인 글 대기가 그 세션을 붙잡지 않는다", async () => {
  //  2026-12-13 운영: 확인 글에 답한 세션(«eTL 팀플 조사»)이 «완료» 가 된 뒤에도 remind-wait 로 남았다 — 대기는 24시간이다.
  let nowMs = (DUE + 60) * 1000;
  const rows = [row("box-a")];
  const jobs = ["box-a"];
  const { d, spy } = deps(rows, { jobs, now: () => nowMs });
  await sweepSessionStopRule(d);
  assert.equal(spy.reminded.length, 1);
  //  세션이 답했다: 작업을 끄고 턴이 끝났다(백그라운드 0 · 마지막 활동 = 답한 때).
  const answeredAt = Math.floor(nowMs / 1000) + 30;
  rows[0] = row("box-a", { lastActive: answeredAt, lastReport: { phase: "idle", at: answeredAt, bg: 0, wake: 0, cron: 0 } });
  jobs.length = 0;
  nowMs = (answeredAt + 3 * 60 - 1) * 1000;
  await sweepSessionStopRule(d);
  assert.deepEqual(spy.reaped, [], "3분 전에는 안 끈다");
  nowMs = (answeredAt + 3 * 60 + 1) * 1000;
  const r = await sweepSessionStopRule(d);
  assert.deepEqual(spy.reaped, ["box-a"]);
  assert.equal(r.kept["remind-wait"], undefined);
  assert.equal(spy.reminded.length, 1, "글은 한 번만 갔다");
});
test("M13d 답해 «완료» 가 됐어도 그 컨테이너에 도는 작업이 남아 있으면 끄지 않는다 — 대기를 풀어도 작업 보호는 그대로다", async () => {
  let nowMs = (DUE + 60) * 1000;
  const rows = [row("box-a")];
  const { d, spy } = deps(rows, { jobs: ["box-a"], now: () => nowMs });
  await sweepSessionStopRule(d);
  const answeredAt = Math.floor(nowMs / 1000) + 30;
  rows[0] = row("box-a", { lastActive: answeredAt, lastReport: { phase: "idle", at: answeredAt, bg: 0, wake: 0, cron: 0 } });
  nowMs = (answeredAt + 3 * 60 + 1) * 1000;
  const r = await sweepSessionStopRule(d);
  assert.deepEqual(spy.reaped, []);
  assert.equal(r.kept.jobs, 1);
  assert.equal(spy.reminded.length, 1, "평소 갈래에서는 확인 글을 보내지 않는다");
});
//  (회귀 방지 — 이 시험은 대기 범위 수정과 무관하게 초록이다: 답으로 마지막 활동이 옮겨지면 24시간 시계가 다시 센다.)
test("M13c 답했지만 작업을 남긴 세션(여전히 백그라운드 · 마지막 활동만 갱신)은 다시 24시간을 센다 — 끄지도 다시 묻지도 않는다", async () => {
  let nowMs = (DUE + 60) * 1000;
  const rows = [row("box-a")];
  const { d, spy } = deps(rows, { jobs: ["box-a"], now: () => nowMs });
  await sweepSessionStopRule(d);
  const answeredAt = Math.floor(nowMs / 1000) + 30;
  rows[0] = row("box-a", { lastActive: answeredAt, lastReport: { phase: "idle", at: answeredAt, bg: 1, wake: 0, cron: 0 } });
  nowMs = (answeredAt + 3600) * 1000;
  const r = await sweepSessionStopRule(d);
  assert.deepEqual([spy.reaped, spy.reminded.length], [[], 1]);
  assert.equal(r.kept["stale-clock"], 1);
});
test("M14 작업 판정을 못 했으면 끄지도 묻지도 않는다", async () => {
  const { d, spy } = deps([row("box-a")], { unknown: ["box-a"] });
  const r = await sweepSessionStopRule(d);
  assert.deepEqual([spy.reaped, spy.reminded], [[], []]);
  assert.equal(r.kept["jobs-unknown"], 1);
});
// ── W. 확인 글 보내기 ────────────────────────────────────────────────────────────────────────────
test("M16 확인 글은 주인이 있는 세션에, 그 세션으로, 받은 글 그대로 한 번 넣는다", async () => {
  const sent: Array<[string, string, { owner: string }]> = [];
  await remindCentralSession("box-a", STALE_REMINDER_TEXT, {
    owner: async (id) => (id === "box-a" ? "member-a" : null), pending: async () => false,
    deliver: async (id, text, opts) => { sent.push([id, text, opts]); },
  });
  assert.deepEqual(sent, [["box-a", STALE_REMINDER_TEXT, { owner: "member-a" }]]);
});
test("M16b 같은 글이 그 세션의 큐에 아직 남아 있으면 새로 넣지 않는다(게이트웨이를 다시 띄워도 쌓이지 않는다)", async () => {
  const sent: unknown[] = [];
  const asked: Array<[string, string]> = [];
  await remindCentralSession("box-a", STALE_REMINDER_TEXT, {
    owner: async () => "member-a", pending: async (id, text) => { asked.push([id, text]); return true; },
    deliver: async (...a) => { sent.push(a); },
  });
  assert.deepEqual(sent, []);
  assert.deepEqual(asked, [["box-a", STALE_REMINDER_TEXT]], "배선 — 그 세션 · 그 글로 물었다");
});
test("M17 주인을 모르는 세션에는 넣지 않는다 — 던진다(큐도 묻지 않는다)", async () => {
  const sent: unknown[] = [];
  let asked = 0;
  for (const owner of [null, undefined, ""]) {
    await assert.rejects(remindCentralSession("box-x", "글", { owner: async () => owner, pending: async () => { asked++; return false; }, deliver: async (...a) => { sent.push(a); } }), /주인/);
  }
  assert.deepEqual([sent, asked], [[], 0]);
});
test("M17b 스윕은 보내기가 던지면 끄지 않고 실패로 센 뒤 다음 판에 곧바로 다시 보내지 않는다", async () => {
  let calls = 0;
  const { d, spy } = deps([row("box-a")], { jobs: ["box-a"], remind: async () => { calls++; throw new Error("세션 주인을 모른다"); } });
  const r = await sweepSessionStopRule(d);
  assert.equal(r.kept["remind-failed"], 1);
  await sweepSessionStopRule(d);
  assert.equal(calls, 1);
  assert.deepEqual(spy.reaped, []);
});

// ── P. 정책 ──────────────────────────────────────────────────────────────────────────────────────
test("M18 정책 — 기본 1440 · 칸 없는 옛 정책 행도 1440 으로 채워진다 · 준 값은 남는다 · 범위 밖은 범위 끝으로 잘린다", () => {
  assert.equal(DEFAULT_SESSION_RECLAIM_POLICY.stop_stale_minutes, 1440);
  assert.equal(normalizeSessionReclaimPolicy({}).stop_stale_minutes, 1440);
  assert.equal(normalizeSessionReclaimPolicy({ stop_stale_minutes: 0 }).stop_stale_minutes, 0);
  assert.equal(normalizeSessionReclaimPolicy({ stop_stale_minutes: 720 }).stop_stale_minutes, 720);
  assert.equal(normalizeSessionReclaimPolicy({ stop_stale_minutes: -1 }).stop_stale_minutes, 0);
  assert.equal(normalizeSessionReclaimPolicy({ stop_stale_minutes: 43_201 }).stop_stale_minutes, 43_200);
});
test("M19 완료 · 질의 분을 둘 다 0 으로 끈 워크스페이스에서는 이 확인도 돌지 않는다 — 끄지도 묻지도 프로브하지도 않는다", async () => {
  const { d, spy } = deps([row("box-a")], { jobs: ["box-a"] });
  d.loadPolicy = async () => ({ stop_done_minutes: 0, stop_asking_minutes: 0 });
  const r = await sweepSessionStopRule(d);
  assert.equal(r.enabled, false);
  assert.deepEqual([spy.reaped, spy.reminded, spy.probes], [[], [], []]);
  const got = sessionsUnderStopRule([row("box-a")], [stOf("box-a")], new Set(), { stop_done_minutes: 0, stop_asking_minutes: 0 },
    { enabled: () => true, view: () => NOT_VIEWING, now: () => (DUE + 60) * 1000 });
  assert.deepEqual([...got], [], "그 워크스페이스는 옛 회수 시계가 모든 세션을 다시 맡는다");
});
