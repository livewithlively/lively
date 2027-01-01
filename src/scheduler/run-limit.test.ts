// 예약한 AI 작업의 시간 상한을 읽는 규칙(#6830).
//    npm run build && node dist/scheduler/run-limit.test.js
//  이게 틀리면: 정한 시간이 말없이 버려져 긴 작업이 60분에서 끊기거나, 받을 수 없는 값이 저장된다.
//  저장과 실행까지 이어지는지는 src/v6/record/task-agent.pg-test.mjs 의 I 가 본다.
import assert from "node:assert/strict";
import test from "node:test";
import { RUN_LIMIT_MAX_MIN, runLimitMin } from "./run-limit.js";
import { CRON_ACTIONS } from "./registry.js";

test("비운 것은 «정하지 않음» 이다", () => {
  for (const v of [undefined, null, "", "  "]) assert.equal(runLimitMin(v), null, JSON.stringify(v));
});

test("1분부터 360분까지 받는다. 화면이 보내는 글자도 같다", () => {
  for (const [v, want] of [[1, 1], [360, 360], [90, 90], ["1", 1], ["360", 360], [" 90 ", 90]] as const) assert.equal(runLimitMin(v), want, JSON.stringify(v));
});

test("범위 밖이거나 정수가 아니면 받을 수 없는 값이다. 가까운 값으로 바꾸지 않는다", () => {
  for (const v of [0, 361, -1, 1.5, NaN, Infinity, "0", "361", "-5", "1.5", "1e2", "0x10", "한 시간", true, [], [90], {}]) assert.equal(runLimitMin(v), undefined, JSON.stringify(v));
});

test("위탁이 받는 상한과 같다. 더 크게 받으면 저장한 값보다 먼저 끊긴다", () => { assert.equal(RUN_LIMIT_MAX_MIN * 60, 6 * 3600); });

test("새 세션에서 돌리는 작업에만 있는 칸이고, 설명에 기본값이 있다. 화면은 거기서 «비우면 60» 을 읽는다", () => {
  const has = CRON_ACTIONS.filter((a) => a.params.some((p) => p.name === "timeout_min"));
  assert.deepEqual(has.map((a) => a.key), ["agent_headless"]);
  assert.equal(/기본 (\d+)/.exec(has[0].params.find((p) => p.name === "timeout_min")!.hint ?? "")?.[1], "60");
});
