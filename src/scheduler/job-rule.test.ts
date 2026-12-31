// 반복 예약의 실행 기간 · 제외일 · 하루 상한(#6933) — 저장할 값과 이번 차례의 판정.
//    npm run build && node dist/scheduler/job-rule.test.js
//  이게 틀리면: 정한 기간과 제외일이 말없이 버려지거나, 사람이 고친 것과 다른 뜻으로 저장된다. 저장과 실행까지는 src/v6/record/task-agent.pg-test.mjs 의 J 가 본다.
import assert from "node:assert/strict";
import test from "node:test";
import { jobHold, JOB_DAILY_MAX, ruledParams } from "./job-rule.js";
import { triggerTimeIssue } from "../agent-runtime/work-trigger.js";
import { CRON_ACTIONS } from "./registry.js";

const WINDOW = { start: "2027-01-04T00:00:00Z", end: "2027-02-01T00:00:00Z" };
const at = (now: string, used = 0) => ({ now: Date.parse(now), timezone: async () => "Asia/Seoul", used: async () => used });

test("받은 값은 서버의 모양으로 저장하고, 비운 칸은 지운다", () => {
  assert.deepEqual(ruledParams({ prompt: "p", active_window: WINDOW, exceptions: ["2027-01-05"], daily_limit: " 3 " }, false), { params: { prompt: "p", active_window: WINDOW, exceptions: ["2027-01-05"], daily_limit: 3 } });
  assert.deepEqual(ruledParams({ prompt: "p", active_window: null, exceptions: "", daily_limit: null }, false), { params: { prompt: "p" } });
  assert.deepEqual(ruledParams({ prompt: "p" }, true), { params: { prompt: "p" } });
});

test("받을 수 없는 값은 까닭을 돌려주고 고치지 않는다", () => {
  const bad: Array<[string, unknown[]]> = [
    ["active_window", [{}, "2027-01-04", { start: WINDOW.end, end: WINDOW.start }, { start: "2027-01-04T09:00:00+09:00" }, { from: WINDOW.start }]],
    ["exceptions", [[], ["2027-02-30"], ["2027-01-05", "2027-01-05"], "2027-01-05", Array.from({ length: 101 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10))]],
    ["daily_limit", [0, JOB_DAILY_MAX + 1, 1.5, "여러 번", true]],
  ];
  for (const [key, values] of bad) for (const v of values) {
    const input = { prompt: "p", [key]: v }, r = ruledParams(input, false);
    assert.match(r.issue ?? "", new RegExp(key), `${key} ${JSON.stringify(v)}`);
    assert.equal(r.params, input);
  }
});

test("한 번만 실행하는 예약에는 정할 수 없다", () => {
  for (const x of [{ active_window: WINDOW }, { exceptions: ["2027-01-05"] }, { daily_limit: 1 }]) assert.match(ruledParams(x, true).issue ?? "", /한 번만 실행하는 예약/);
});

test("앱 호출과 같은 판정이고, 제외일은 워크스페이스 시간대의 날짜다", async () => {
  const rule = { active_window: WINDOW, exceptions: ["2027-01-10"] };
  for (const now of ["2027-01-03T23:59:59Z", "2027-01-04T00:00:00Z", "2027-01-09T14:59:59Z", "2027-01-09T15:00:00Z", "2027-01-10T14:59:59Z", "2027-02-01T00:00:00Z"]) {
    assert.equal(await jobHold(rule, at(now)), triggerTimeIssue(rule, Date.parse(now), "Asia/Seoul"), now);
  }
  assert.equal(await jobHold(rule, at("2027-01-09T14:59:59Z")), null);
  assert.match(await jobHold(rule, at("2027-01-09T15:00:00Z")) ?? "", /제외/);
});

test("하루 상한은 채웠을 때부터 거르고, 정하지 않았으면 세지 않는다", async () => {
  assert.equal(await jobHold({ daily_limit: 2 }, at("2027-01-05T00:00:00Z", 1)), null);
  for (const used of [2, 3]) assert.match(await jobHold({ daily_limit: 2 }, at("2027-01-05T00:00:00Z", used)) ?? "", /한도/);
  const never = async (): Promise<never> => { throw new Error("세지 않아야 한다"); };
  assert.equal(await jobHold({ prompt: "p" }, { now: 0, timezone: never, used: never }), null);
  assert.equal(await jobHold({ exceptions: ["2027-01-10"] }, { now: 0, timezone: async () => "UTC", used: never }), null);
});

test("저장된 값을 읽지 못하면 정한 것이 없는 것처럼 돌지 않는다", async () => {
  assert.match(await jobHold({ exceptions: "2027-01-05" }, at("2027-01-05T00:00:00Z")) ?? "", /읽지 못했습니다/);
});

test("새 세션에서 돌리는 작업에만 있는 칸이다", () => {
  for (const name of ["active_window", "exceptions", "daily_limit"]) assert.deepEqual(CRON_ACTIONS.filter((a) => a.params.some((p) => p.name === name)).map((a) => a.key), ["agent_headless"], name);
});
