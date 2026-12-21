import assert from "node:assert/strict";
import { test } from "node:test";
import type { CollectPlan } from "../org/collect/collect-plan.js";
import type { CaptureFile } from "../org/collect/connector-parse.js";
import { captureLine, readDirectOutput, summaryLine } from "../org/collect/direct/job.js";
import { directResult, waitForDirectSeat } from "./direct-collect-run.js";

const plan: CollectPlan = { mode: "listing", app: "gmail", provider: "chatgpt" };
const file: CaptureFile = { tool_name: "fixture", tool_response: "sample-private-body" };
const at = new Date("2026-12-15T00:00:00.000Z");
function output(provider: "claude" | "chatgpt", captures = 1) {
  return readDirectOutput([captureLine(file), summaryLine({
    provider, done: true, code: null, apps: [{ app: "gmail", status: "connected", code: null }],
    calls: 1, retried: 0, failed: 0, failures: {}, captures, ms: 21,
  })].join("\n"));
}

test("같은 제공자의 전체 출력만 정상 완료로 기록하고 요약에서 원문을 뺀다", () => {
  const result = directResult(plan, output("chatgpt"), 0, at);
  assert.equal(result.exit.error, null);
  assert.equal(result.exit.endedAt, at.toISOString());
  assert.deepEqual(result.health?.allowed, ["Gmail"]);
  assert.deepEqual(result.captures.files, [file]);
  assert.equal(result.captures.truncated, false);
  assert.doesNotMatch(JSON.stringify({ exit: result.exit, summary: result.summary }), /sample-private-body/);
});

test("제공자가 어긋난 출력은 원문과 건강 판정 모두 버린다", () => {
  const result = directResult(plan, output("claude"), 0, at);
  assert.deepEqual(result.captures, { files: [], summary: null, truncated: true });
  assert.equal(result.health, null);
  assert.notEqual(result.exit.error, null);
});

test("원문 수가 모자라거나 비정상 종료하면 저장 단계가 커서를 옮기지 않게 표시한다", () => {
  for (const result of [directResult(plan, output("chatgpt", 2), 0, at), directResult(plan, output("chatgpt"), 1, at)]) {
    assert.equal(result.captures.truncated, true);
    assert.notEqual(result.exit.error, null);
  }
});

test("출력 상한을 기록한 온전한 요약은 남은 단위의 구간 조정에 사용할 수 있다", () => {
  const out = output("chatgpt");
  const atLimit = { ...out, summary: { ...out.summary!, done: false, code: "output-limit" as const } };
  const partial = directResult(plan, atLimit, 0, at);
  assert.deepEqual(partial.captures.files, [file]);
  assert.equal(partial.captures.truncated, false);
  assert.match(String(partial.exit.error), /출력 상한/);
  assert.equal(directResult(plan, { ...atLimit, truncated: true }, 0, at).captures.truncated, true);
});

test("마감 뒤에도 조회 불명은 재시도하고, 실행 상태를 확인했을 때만 마감을 적용한다", () => {
  assert.equal(waitForDirectSeat("unknown", 100, 200), true);
  assert.equal(waitForDirectSeat("missing", 100, 99), true);
  assert.equal(waitForDirectSeat("missing", 100, 100), false);
  assert.equal(waitForDirectSeat("running", 100, 200), false);
  assert.equal(waitForDirectSeat("done", 100, 200), false);
});
