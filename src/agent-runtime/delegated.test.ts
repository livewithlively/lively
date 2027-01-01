// 위탁의 판이 끝난 모양을 읽는 규칙(#6830) — 순수. 표의 행마다 하나 이상이다. 저장소와 이어진 움직임은 delegated-live.pg-test 가 본다.
//  이게 틀리면: 취소한 위탁이 다시 돌거나, 컴퓨터를 잃은 위탁이 다시 돌지 않거나, 시간 상한에 끊긴 위탁이 되풀이된다.
import assert from "node:assert/strict";
import type { WorkReport } from "../agent-jobs/work-runner.js";
import { parseWorkReport } from "../agent-jobs/plan.js";
import type { SandboxEnd } from "../node/sandbox-task.js";
import { endOf, endedAs, LAUNCH_MAX_MS, nextRelaunch, relaunchOf, sandboxReport } from "./delegated.js";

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
{ const AT = Date.parse("2026-12-28T12:00:00Z"), LINE = '{"type":"system"}\n', J = { harness: "claude", canceled: false, startedAt: AT, timeoutMs: 600_000, stallMs: 180_000 };
  const box = (o: Partial<SandboxEnd> = {}): SandboxEnd => ({ ok: false, exit: null, reason: "exit ? (signal)", stream: LINE, model: null, stderr: "", endedAt: AT + 60_000, ...o });
  const stop = (e: Partial<SandboxEnd>, j: Partial<typeof J> = {}): string | null => sandboxReport(box(e), { ...J, ...j }).stop;
  t("E14 중앙 샌드박스의 판 — 멈춘 까닭. 제때 잘 끝난 판은 취소나 상한을 늦게 봤어도 끝난 것이다. 취소가 상한보다 먼저다", () => {
    assert.equal(stop({ ok: true, exit: 0, endedAt: AT + 700_000 }, { canceled: true }), null);
    assert.equal(stop({ endedAt: AT + 700_000 }, { canceled: true }), "canceled");
    assert.deepEqual([600_000, 600_001].map((ms) => stop({ endedAt: AT + ms })), [null, "timeout"], "정확히 상한이면 아직이다");
    assert.equal(stop({ exit: 1 }), null, "스스로 실패로 끝난 판");
  });
  t("E15 중앙 샌드박스의 판 — 무출력은 한 줄도 내지 않은 판만이다. 상한을 끄면 보지 않는다", () => {
    assert.deepEqual([180_000, 180_001].map((ms) => stop({ stream: "", endedAt: AT + ms })), [null, "stall"]);
    assert.equal(stop({ stream: "\n", endedAt: AT + 180_001 }), "stall", "빈 줄은 낸 것이 아니다");
    assert.equal(stop({ endedAt: AT + 180_001 }), null, "한 줄이라도 냈다");
    assert.equal(stop({ stream: "", endedAt: AT + 500_000 }, { stallMs: 0 }), null);
    assert.equal(stop({ stream: "", endedAt: AT + 700_000 }), "timeout", "시간 상한이 먼저다");
  });
  t("E16 기록 없이 사라진 판 — 언제 끝났는지 모르므로 상한이나 무출력으로 보지 않는다. 다시 돌리지 않고 실패로 닫는다", () => {
    const r = sandboxReport(box({ endedAt: null, stream: "", reason: "샌드박스 판이 종료 줄 없이 사라졌다" }), J);
    assert.deepEqual([r.stop, r.exit, r.summary, r.metrics], [null, null, "", null]);
    const e = end({ status: "failed", result: { work: parseWorkReport({ work: r }) } });
    assert.deepEqual([e.do, (e as { ok: boolean }).ok, (e as { cut: boolean }).cut, (e as { error: string }).error], ["finish", false, false, "샌드박스 판이 종료 줄 없이 사라졌다"]);
  });
  t("E17 중앙 샌드박스의 판 — 요약 · 대화 번호 · 하네스가 끝내며 한 말. 시계는 세계표준시다", () => {
    const why = "context window exceeded", lines = (...x: unknown[]): string => x.map((v) => JSON.stringify(v)).join("\n") + "\n", id = "0199aa00-0000-7000-8000-000000000001";
    const r = sandboxReport(box({ exit: 1, stream: lines({ type: "thread.started", thread_id: id }, { type: "item.completed", item: { type: "agent_message", text: "읽는 중" } }, { type: "turn.failed", error: { message: why } }) }), { ...J, harness: "codex" });
    assert.deepEqual([r.summary, r.conversation, r.said, r.failure, r.tz, r.exit], ["읽는 중", id, why, why, "UTC", 1]);
    const done = sandboxReport(box({ ok: true, exit: 0, reason: null, stream: lines({ type: "system", subtype: "init", session_id: id }, { type: "result", subtype: "success", result: "지식 3건" }) }), J);
    assert.deepEqual([done.summary, done.conversation, done.error, done.stop], ["지식 3건", id, "", null]);
  });
  t("E18 오류 — 까닭을 앞에 두고 stderr 의 끝을 남긴다(보고의 오류는 뒤가 잘린다)", () => {
    const said = parseWorkReport({ work: sandboxReport(box({ exit: 1, reason: "exit 1 (exit-code)", stderr: `${"가".repeat(2030)} 끝까지 읽혀야 한다` }), J) }).error;
    assert.ok(said.startsWith("exit 1 (exit-code) — 가") && said.endsWith("끝까지 읽혀야 한다"), said.slice(-40));
  });
  t("E19 종료 코드가 0 이어도 systemd 가 실패로 본 판은 실패다(메모리가 모자라 멈춤 · 시간이 다 됨)", () => {
    const r = sandboxReport(box({ exit: 0, reason: "oom-kill" }), J), e = end({ status: "failed", result: { work: parseWorkReport({ work: r }) } }) as { do: string; ok: boolean; error: string };
    assert.deepEqual([r.exit, r.stop, e.do, e.ok, e.error], [null, null, "finish", false, "oom-kill"]);
    assert.equal(sandboxReport(box({ ok: true, exit: 0, reason: null }), J).exit, 0);
  });
}
{
  const lost = (o: object): unknown => endOf({ status: "failed", result: { lost: true }, error: "답이 끊겼다", cancel_reason: null }, { attempt: 1, max_attempts: 2, timeout_sec: 600, node_id: "central", exec_profile: null, ...o }, { online: true, stall: "무출력" });
  t("E20 답이 끊긴 정리 업무는 처음부터 다시 돌리지 않는다 — 이미 만든 지식을 또 만든다. 그 밖의 위탁은 시도 수가 남았으면 다시 돌린다", () => {
    assert.deepEqual([lost({ exec_profile: "context" }), lost({}), lost({ exec_profile: undefined }), lost({ attempt: 2 })].map((x) => (x as { do: string }).do), ["finish", "again", "again", "finish"]);
    assert.equal((lost({ exec_profile: "context" }) as { error: string }).error, "node-lost(central)");
  });
}
console.log(`# ${pass} pass`);
