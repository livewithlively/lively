// 위탁의 판이 끝난 모양을 읽는 규칙(#6830) — 순수. 표의 행마다 하나 이상이다. 저장소와 이어진 움직임은 delegated-live.pg-test 가 본다.
//  이게 틀리면: 취소한 위탁이 다시 돌거나, 컴퓨터를 잃은 위탁이 다시 돌지 않거나, 시간 상한에 끊긴 위탁이 되풀이된다.
import assert from "node:assert/strict";
import type { WorkReport } from "../agent-jobs/work-runner.js";
import { endOf, endedAs, LAUNCH_MAX_MS, nextRelaunch, relaunchOf } from "./delegated.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
const METRICS = { v: 1, harness: "claude", tool_calls: 2 } as never;
const work = (o: Partial<WorkReport> = {}): WorkReport => ({ exit: 0, stop: null, summary: "한 일", failure: "", said: "", conversation: null, error: "", metrics: METRICS, tz: null, ...o });
const TASK = { attempt: 1, max_attempts: 2, timeout_sec: 600, node_id: "mini" }, LAST = { ...TASK, attempt: 2 };
const end = (j: Partial<Parameters<typeof endOf>[0]>, task = TASK, online = true): ReturnType<typeof endOf> => endOf({ status: "failed", result: null, error: null, cancel_reason: null, ...j }, task, { online, stall: "무출력" });

t("E1 취소 — 사람이 취소했으면 까닭이 없고, 서버가 멈췄으면 까닭이 있다. 보고가 무엇이든 취소다", () => {
  assert.deepEqual(end({ status: "canceled" }), { do: "stopped", why: null });
  assert.deepEqual(end({ status: "canceled", cancel_reason: "비활성" }), { do: "stopped", why: "비활성" });
  assert.deepEqual(end({ status: "canceled", result: { work: work({ exit: 0, stop: "canceled" }) } }), { do: "stopped", why: null });
  assert.deepEqual(end({ status: "canceled", result: { unlaunched: { code: "spawn_error" } } }), { do: "stopped", why: null }, "뜨기 전에 취소했으면 다시 띄우지 않는다");
});
t("E2 뜨지 못했다 — 다시 띄운다. 마지막 시도여도 같다(시도 수를 쓰지 않는다)", () => {
  assert.deepEqual(end({ result: { unlaunched: { code: "no_credential" } }, error: "계정이 없다" }), { do: "relaunch", code: "no_credential", why: "계정이 없다" });
  assert.equal(end({ result: { unlaunched: { code: "spawn_error" } } }, LAST).do, "relaunch");
  assert.ok((end({ result: { unlaunched: { code: "spawn_error" } } }) as { why: string }).why, "까닭이 비어 있지 않다");
});
t("E3 다시 해도 뜨지 못한다 — 닫는다", () => {
  assert.deepEqual(end({ result: { unlaunched: { code: "spawn_error", fatal: true } }, error: "저장소 401" }), { do: "refuse", why: "저장소 401" });
  assert.deepEqual(end({ result: {}, error: "본체가 멈췄다" }), { do: "refuse", why: "본체가 멈췄다" }, "표시가 없는 실패도 같다");
  assert.equal(end({ result: null }).do, "refuse");
});
t("E4 답이 끊겼다 — 시도가 남았으면 다시, 마지막이면 닫는다", () => {
  assert.deepEqual(end({ result: { lost: true } }), { do: "again" });
  assert.deepEqual(end({ result: { lost: true } }, LAST), { do: "finish", ok: false, exit: null, cut: true, error: "node-lost(mini)" });
});
t("E5 시간 상한 — 시도가 남아도 다시 돌리지 않는다. 판이 알렸으면 그때까지의 요약과 기록을 남긴다", () => {
  assert.deepEqual(end({ status: "timeout" }), { do: "finish", ok: false, exit: null, cut: true, error: "timeout(600s)" });
  assert.deepEqual(end({ status: "timeout", result: { work: work({ exit: 143, stop: "timeout" }) } }), { do: "finish", ok: false, exit: null, cut: true, error: "timeout(600s)", summary: "한 일", metrics: METRICS });
});
t("E6 무출력 — 넘겨받은 문장으로 닫는다", () => {
  const e = end({ result: { work: work({ exit: 143, stop: "stall", summary: "" }) } });
  assert.deepEqual([e.do, (e as { error: string }).error, (e as { cut: boolean }).cut], ["finish", "무출력", true]);
});
t("E7 판이 밖에서 닫혔다 — 그 컴퓨터가 붙어 있으면 사람이 닫은 것이고, 떨어졌으면 컴퓨터를 잃은 것이다", () => {
  const closed = { result: { work: work({ exit: 143, stop: "closed" }) } };
  assert.equal((end(closed) as { error: string }).error, "세션이 닫혀 끝났습니다");
  assert.deepEqual(end(closed, TASK, false), { do: "again" });
  assert.equal((end(closed, LAST, false) as { error: string }).error, "node-lost(mini)");
});
t("E8 하네스가 스스로 끝냈다 — 종료 코드가 0 이면 성공, 아니면 오류와 하네스가 말한 까닭을 싣는다", () => {
  assert.deepEqual(end({ status: "done", result: { work: work() } }), { do: "finish", ok: true, exit: 0, cut: false, summary: "한 일", metrics: METRICS });
  assert.deepEqual(end({ result: { work: work({ exit: 3, error: "망가짐", failure: "한도" }) } }), { do: "finish", ok: false, exit: 3, cut: false, summary: "한 일", metrics: METRICS, error: "망가짐", failure: "한도" });
  assert.equal((end({ result: { work: work({ exit: 3 }) } }) as { error: string }).error, "exit=3", "오류가 비었으면 종료 코드로 적는다");
});
t("E9 접수 기록의 끝 → 실행의 끝. 끝나지 않은 것은 없다", () => {
  assert.deepEqual((["queued", "running", "done", "failed", "canceled"] as const).map(endedAs), [null, null, "done", "failed", "cancelled"]);
});
t("E10 다시 띄울 때 — 적힌 것이 없거나 꼴이 틀리면 없는 것이다", () => {
  const next = "2026-12-28T10:00:00.000Z";
  assert.deepEqual(relaunchOf({ relaunch: { n: 2, next, spent: 700 } }), { n: 2, next, spent: 700 });
  assert.deepEqual(relaunchOf({ relaunch: { n: 2, next, spent: "모름" } }), { n: 2, next, spent: 0 });
  for (const bad of [null, undefined, {}, { relaunch: null }, { relaunch: { n: 0, next } }, { relaunch: { n: 1 } }, { relaunch: { n: 1, next: "언젠가" } }]) assert.equal(relaunchOf(bad), null, JSON.stringify(bad));
});
{ const MIN = 60_000, NOW = Date.parse("2026-12-28T12:00:00Z"), iso = (ms: number): string => new Date(ms).toISOString(), delay = (n: number): number => n * 1000;
  const plan = (was: Parameters<typeof nextRelaunch>[0], took: number): ReturnType<typeof nextRelaunch> => nextRelaunch(was, { queuedAt: NOW - took - 3 * MIN, startedAt: NOW - took }, NOW, delay);
  t("E11 다시 띄우기 — 띄우는 데 쓴 시간은 기다린 시간에 넣지 않는다", () => {
    assert.deepEqual(plan(null, 11 * MIN), { relaunch: { n: 1, next: iso(NOW + 1000), spent: 11 * MIN }, requeued_at: iso(NOW - 3 * MIN) }, "11분을 썼어도 줄에서 기다린 것은 3분이다");
    assert.deepEqual(plan({ n: 1, next: iso(NOW), spent: 5 * MIN }, 2 * MIN), { relaunch: { n: 2, next: iso(NOW + 2000), spent: 7 * MIN }, requeued_at: iso(NOW - 3 * MIN) }, "쓴 시간은 쌓인다");
  });
  t("E12 띄우는 데 쓴 시간이 상한에 닿으면 그만둔다 — 한 번은 다시 띄운다", () => {
    const was = { n: 1, next: iso(NOW), spent: LAUNCH_MAX_MS - 5 * MIN };
    assert.equal(plan(was, 5 * MIN), null);
    assert.equal(plan(was, 5 * MIN - 1)?.relaunch.spent, LAUNCH_MAX_MS - 1);
    assert.equal(plan(null, 2 * LAUNCH_MAX_MS)?.relaunch.n, 1, "첫 번은 오래 걸렸어도 다시 띄운다");
  });
  t("E13 DB 의 시계가 앞서도 기다린 시간이 줄지 않는다", () => { assert.deepEqual(nextRelaunch(null, { queuedAt: NOW - MIN, startedAt: NOW + 500 }, NOW, delay), { relaunch: { n: 1, next: iso(NOW + 1000), spent: 0 }, requeued_at: iso(NOW - MIN) }); });
}
console.log(`# ${pass} pass`);
