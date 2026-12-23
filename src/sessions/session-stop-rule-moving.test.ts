// #6704 — 쉬는 하네스를 끄는 정비가, 다른 컴퓨터로 옮기는 중인 세션을 끄지 않는다. 파일을 담는 사이 끄면 그 이동이 처음부터 다시 돈다
//  (매니지드 스테이지 2026-12-22: 브로커가 다시 떠 담기가 늦어진 3분 사이 이 정비가 세션을 껐다).
import { strict as assert } from "node:assert";
import test from "node:test";
import { sweepSessionStopRule, resetStopRule, type StopRuleDeps } from "./session-stop-rule.js";
import type { SessionInfo } from "../terminal/terminal-sessions.js";
import type { SessionState } from "./session-state.js";

const NOW = 1_800_000_000, IDLE = NOW - 3600;
const row = (id: string): SessionInfo => ({ id, label: id, harness: "claude", dir: "/w", autoApprove: false, owner: "a", owned: true, created: IDLE - 60, attached: false,
  invites: [], flags: {}, projectId: 0, agentState: "offline", lastActive: IDLE, lastReport: { phase: "idle", at: IDLE, bg: 0, wake: 0, cron: 0 } } as SessionInfo);
async function sweep(leaving: StopRuleDeps["leaving"]): Promise<{ reaped: string[]; asked: string[][]; kept: Record<string, number> }> {
  const rows = [row("box-stay"), row("box-move")], reaped: string[] = [], asked: string[][] = [];
  resetStopRule();
  const r = await sweepSessionStopRule({ enabled: () => true, loadPolicy: async () => ({}), listLive: async () => rows, listManaged: async () => [],
    listStates: async () => rows.map((x) => ({ id: x.id, owner: "a", kind: "human", claude_session_id: "c-" + x.id }) as unknown as SessionState),
    view: () => ({ viewing: false, unknown: false, endedAtMs: 0 }), jobVerdicts: async () => ({ jobs: new Set(), unknown: new Set() }), capture: async () => "❯ ", quotaWait: async () => null,
    keys: async () => {}, saveNote: async () => {}, markLastRun: async () => {}, reap: async (id) => { reaped.push(id); }, sleep: async () => {}, now: () => NOW * 1000, arm: () => {},
    leaving: async (ids) => { asked.push(ids); return leaving(ids); } });
  return { reaped, asked, kept: r.kept as Record<string, number> };
}
test("옮기기로 한 세션만 남기고, 끌 때가 된 세션만 물어본다", async () => {
  const r = await sweep(async () => ["box-move"]);
  assert.deepEqual([r.reaped, r.kept.moving, r.asked], [["box-stay"], 1, [["box-stay", "box-move"]]]);
});
test("이동 장부를 읽지 못하면 평소대로 끈다 — 꺼도 옮기는 쪽이 다시 잰다", async () => {
  const r = await sweep(async () => { throw new Error("DB"); });
  assert.deepEqual([r.reaped.sort(), r.kept.moving], [["box-move", "box-stay"], undefined]);
});
