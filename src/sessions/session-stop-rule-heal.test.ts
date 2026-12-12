// #6174 — 종료 규칙은 끄기 직전 화면을 다시 읽어 «그새 턴이 도나 · 질문이 떴나 · 쓰다 만 글이 있나» 를 본다. 붙은 클라이언트 없이 창이
//  2칸 × 1줄로 줄어 있으면 그 화면은 «…» 한 글자다 — 재확인이 아무것도 못 보고 통과한다(운영 2026-12-13: 그런 창이 21일 남아 있었다).
//  사양: 화면을 읽기 전에 줄어든 창을 되돌리고(terminal/window-heal.ts), 되돌렸으면 하네스가 다시 그릴 시간을 준 뒤 읽는다.
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { sweepSessionStopRule, resetStopRule, type StopRuleDeps } from "./session-stop-rule.js";
import { WINDOW_HEAL_SETTLE_MS } from "../terminal/window-heal.js";
import { healDue, HEAL_CHECK_EVERY_MS } from "./session-outbox.js";
import type { SessionInfo } from "../terminal/terminal-sessions.js";
import type { SessionState } from "./session-state.js";

const NOW = 1_800_000_000;
const IDLE_SINCE = NOW - 2 * 86_400;
const SCREEN = ["────────────────", "❯ ", "────────────────", "  ? for shortcuts"].join("\n");
const row = (id: string, bg: number): SessionInfo => ({
  id, label: id, harness: "claude", dir: "/w", autoApprove: false, owner: "a", owned: true, created: IDLE_SINCE - 3600,
  attached: false, invites: [], flags: {}, projectId: 0, agentState: "offline", lastActive: IDLE_SINCE,
  lastReport: { phase: "idle", at: IDLE_SINCE, bg, wake: 0, cron: 0 },
} as SessionInfo);

function deps(rows: SessionInfo[], o: { healed?: boolean | Error; jobs?: string[]; heal?: "omit" } = {}): { d: Partial<StopRuleDeps>; events: string[]; reaped: string[]; reminded: string[] } {
  const events: string[] = [], reaped: string[] = [], reminded: string[] = [];
  const d: Partial<StopRuleDeps> = {
    enabled: () => true,
    loadPolicy: async () => ({}),
    listLive: async () => rows,
    listStates: async () => rows.map((r) => ({ id: r.id, owner: "a", kind: "human", claude_session_id: `c-${r.id}` } as unknown as SessionState)),
    listManaged: async () => [],
    view: () => ({ viewing: false, unknown: false, endedAtMs: 0 }),
    jobVerdicts: async () => ({ jobs: new Set(o.jobs ?? []), unknown: new Set() }),
    heal: async (id) => { events.push(`heal:${id}`); if (o.healed instanceof Error) throw o.healed; return o.healed === true; },
    capture: async (id) => { events.push(`capture:${id}`); return SCREEN; },
    quotaWait: async () => null,
    keys: async () => {},
    saveNote: async () => {},
    markLastRun: async () => {},
    reap: async (id) => { events.push(`reap:${id}`); reaped.push(id); },
    remind: async (id) => { events.push(`remind:${id}`); reminded.push(id); },
    sleep: async (ms) => { events.push(`sleep:${ms}`); },
    now: () => NOW * 1000,
    arm: () => {},
  };
  if (o.heal === "omit") d.heal = undefined;
  return { d, events, reaped, reminded };
}
test.beforeEach(() => resetStopRule());

test("H1 끄기 — 창을 되돌렸으면 다시 그릴 시간을 준 뒤에 화면을 읽는다(되돌리기 → 기다리기 → 읽기 → 끄기)", async () => {
  const { d, events, reaped } = deps([row("box-a", 0)], { healed: true });
  await sweepSessionStopRule(d);
  assert.deepEqual(reaped, ["box-a"]);
  const first = events.indexOf("heal:box-a");
  assert.deepEqual(events.slice(first, first + 3), ["heal:box-a", `sleep:${WINDOW_HEAL_SETTLE_MS}`, "capture:box-a"]);
  assert.ok(events.indexOf("capture:box-a") < events.indexOf("reap:box-a"));
});
test("H2 끄기 — 되돌릴 것이 없으면 기다리지 않고 바로 읽는다", async () => {
  const { d, events, reaped } = deps([row("box-a", 0)], { healed: false });
  await sweepSessionStopRule(d);
  assert.deepEqual(reaped, ["box-a"]);
  assert.equal(events.includes(`sleep:${WINDOW_HEAL_SETTLE_MS}`), false);
  assert.ok(events.indexOf("heal:box-a") < events.indexOf("capture:box-a"), "읽기 전에 물었다");
});
test("H3 확인 글 — 보내기 전 화면 읽기 앞에도 같은 걸음이 선다", async () => {
  const { d, events, reminded } = deps([row("box-a", 1)], { healed: true, jobs: ["box-a"] });
  await sweepSessionStopRule(d);
  assert.deepEqual(reminded, ["box-a"]);
  const first = events.indexOf("heal:box-a");
  assert.deepEqual(events.slice(first, first + 3), ["heal:box-a", `sleep:${WINDOW_HEAL_SETTLE_MS}`, "capture:box-a"]);
  assert.ok(events.indexOf("capture:box-a") < events.indexOf("remind:box-a"));
});
test("H4 되돌리기가 던져도 종전대로 읽고 끈다 · 그 걸음이 없는 판(원격 PC)도 종전대로다", async () => {
  const thrown = deps([row("box-a", 0)], { healed: new Error("tmux 가 닿지 않는다") });
  await sweepSessionStopRule(thrown.d);
  assert.deepEqual(thrown.reaped, ["box-a"]);
  assert.equal(thrown.events.includes(`sleep:${WINDOW_HEAL_SETTLE_MS}`), false);
  resetStopRule();
  const omitted = deps([row("box-a", 0)], { heal: "omit" });
  await sweepSessionStopRule(omitted.d);
  assert.deepEqual(omitted.reaped, ["box-a"]);
  assert.equal(omitted.events.some((e) => e.startsWith("heal:")), false);
});
test("H5 배선 — 매니지드 기본 판은 이 걸음을 갖고, 원격 PC 판은 갖지 않는다 · 아웃박스는 입력창을 찾기 전에 되돌린다", () => {
  const rule = readFileSync(new URL("../../src/sessions/session-stop-rule.ts", import.meta.url), "utf8");
  assert.match(rule, /heal: \(id\) => \(currentTenant\(\) \? healTinyWindow\(id\) : Promise\.resolve\(false\)\),/);
  const node = readFileSync(new URL("../../src/sessions/node-stop-rule.ts", import.meta.url), "utf8");
  assert.match(node, /\n\s+heal: undefined,\n/);
  const outbox = readFileSync(new URL("../../src/sessions/session-outbox.ts", import.meta.url), "utf8");
  const heal = outbox.indexOf("await healTinyWindow(sessionId)");
  const ready = outbox.indexOf("const ready = await waitReady(sessionId, harness, row.trust_ok, exec);");
  assert.ok(heal > 0 && ready > heal, "되돌리기가 입력창 확인보다 앞에 있다");
  assert.equal(outbox.slice(heal, ready).includes("await waitReady("), false);
});
test("H6 아웃박스 — 같은 세션의 줄어든 창 확인은 간격에 한 번만 한다 · 세션이 다르면 따로 센다", () => {
  const seen = new Map<string, number>();
  const T0 = 1_000_000;
  assert.equal(healDue("box-a", T0, seen), true);
  assert.equal(healDue("box-a", T0 + HEAL_CHECK_EVERY_MS - 1, seen), false);
  assert.equal(healDue("box-b", T0 + 1, seen), true);
  assert.equal(healDue("box-a", T0 + HEAL_CHECK_EVERY_MS, seen), true, "경계 — 간격이 차면 다시 한다");
  assert.equal(healDue("box-a", T0 + HEAL_CHECK_EVERY_MS + 1, seen), false);
});
