import assert from "node:assert/strict";
import { test } from "node:test";
import type { CollectPlan } from "../org/collect/collect-plan.js";
import type { CaptureFile } from "../org/collect/connector-parse.js";
import { withMailboxTrouble } from "../org/collect/outlook-trouble.js";
import { captureLine, readDirectOutput, summaryLine } from "../org/collect/direct/job.js";
import { HttpError } from "../http-error.js";
import { DirectCollectLoginError } from "./direct-collect-login.js";
import { closeRefusedStart, directResult, waitForDirectSeat } from "./direct-collect-run.js";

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

test("(#6921) 메일함 때문에 아웃룩을 읽지 않은 판은 그 까닭을 저장 결과에 남긴다", () => {
  const run = (code: string | null, app = "outlook") => withMailboxTrouble<Record<string, unknown>>({ state: "failed", error: "맡긴 단위를 하나도 읽지 않았다" }, [{ app, status: "connected", code }]);
  assert.equal(run("mailbox").mailbox, "other");
  assert.match(String(run("mailbox").error), /아웃룩 계정이 라이블리 이메일과 다릅니다/);
  assert.equal(run("mailbox-unknown").mailbox, "unknown");
  assert.match(String(run("mailbox-unknown").error), /이메일 주소를 확인하지 못했습니다/);
  for (const same of [run(null), run("other"), run("mailbox", "gmail"), withMailboxTrouble({ state: "failed", error: "맡긴 단위를 하나도 읽지 않았다" }, undefined)]) {
    assert.deepEqual(same, { state: "failed", error: "맡긴 단위를 하나도 읽지 않았다" });
  }
  assert.deepEqual(withMailboxTrouble({ state: "done", listed: 0 }, [{ app: "outlook", code: "mailbox" }]), { state: "done", listed: 0, mailbox: "other" });
});

test("마감 뒤에도 조회 불명은 재시도하고, 실행 상태를 확인했을 때만 마감을 적용한다", () => {
  assert.equal(waitForDirectSeat("unknown", 100, 200), true);
  assert.equal(waitForDirectSeat("missing", 100, 99), true);
  assert.equal(waitForDirectSeat("missing", 100, 100), false);
  assert.equal(waitForDirectSeat("running", 100, 200), false);
  assert.equal(waitForDirectSeat("done", 100, 200), false);
});

// ── (#6533) 시작도 못 한 판 ───────────────────────────────────────────────────────────
//  CR1 다시 로그인해야 풀리는 거절 → 끝에 «로그인 끊김» 의 재료를 싣고, 그 제공자의 담당 건강에 시작 시각으로 반영한다 · 붙잡은 단위를 놓는다
//  CR2 그 밖의 거절(자리 없음 · 남은 시간이 모자람)은 건강을 건드리지 않는다      CR3 예약을 못 닫았으면 단위도 건강도 그대로(마감 뒤 확인이 이어받는다)
//  CR4 붙잡은 단위가 없으면 놓는 문장도 없다      CR5 갱신하지 못한 것 — 처음이면 «실행 오류» 로만, 앞 판에 이어 두 번째면 «로그인 끊김»
const refused = async (error: unknown, over: { fail?: boolean; leased?: boolean; again?: boolean } = {}) => {
  const seen: Array<[string, unknown]> = [];
  const closed = await closeRefusedStart(
    { runId: "cr-x", member: "m1", mode: "collect", started: at, apps: ["Slack"], provider: "chatgpt", leased: over.leased ?? true }, error, {
      again: async (o) => { seen.push(["again", [o.runId, o.member, o.provider, o.started]]); return over.again ?? false; },
      fail: async (o, end) => { seen.push(["fail", [o.runId, end?.exit.by, end?.summary?.stderrTail ?? null]]); return over.fail ?? true; },
      release: async (id) => { seen.push(["release", id]); return 1; },
      health: async (i) => { seen.push(["health", [i.member, i.runId, i.provider, i.summary?.stderrTail, i.at]]); return { changes: [], notified: 0 }; },
    });
  return { closed, seen };
};
test("CR5 갱신하지 못한 거절은 앞 판에 이어 두 번째일 때만 끊김이다", async () => {
  const asked = ["again", ["cr-x", "m1", "chatgpt", at]];
  assert.deepEqual((await refused(new DirectCollectLoginError("갱신 못 함", "unrenewed"))).seen, [asked, ["fail", ["cr-x", "gateway", null]], ["release", "cr-x"]]);
  assert.deepEqual((await refused(new DirectCollectLoginError("갱신 못 함", "unrenewed"), { again: true })).seen,
    [asked, ["fail", ["cr-x", "gateway", "Not logged in"]], ["release", "cr-x"], ["health", ["m1", "cr-x", "chatgpt", "Not logged in", at]]]);
});
test("CR1 다시 로그인해야 풀리는 거절은 그 제공자의 담당 건강에 «로그인 끊김» 으로 남는다", async () => {
  assert.deepEqual(await refused(new DirectCollectLoginError("다시 로그인해 주세요", "absent")), { closed: true, seen: [
    ["fail", ["cr-x", "gateway", "Not logged in"]], ["release", "cr-x"], ["health", ["m1", "cr-x", "chatgpt", "Not logged in", at]],
  ] });
});
test("CR2·CR4 그 밖의 거절은 건강을 건드리지 않는다 — 같은 409 여도 · 붙잡은 단위가 없으면 놓지 않는다", async () => {
  for (const e of [new HttpError(409, "남은 시간이 부족합니다"), new HttpError(429, "자리가 가득 찼습니다"), new Error("모름")]) {
    assert.deepEqual((await refused(e)).seen, [["fail", ["cr-x", "gateway", null]], ["release", "cr-x"]]);
  }
  assert.deepEqual((await refused(new HttpError(503, "잠시 뒤"), { leased: false })).seen, [["fail", ["cr-x", "gateway", null]]]);
});
test("CR3 예약을 못 닫았으면 단위도 건강도 그대로 둔다", async () => {
  assert.deepEqual(await refused(new DirectCollectLoginError("다시 로그인", "absent"), { fail: false }), { closed: false, seen: [["fail", ["cr-x", "gateway", "Not logged in"]]] });
});
