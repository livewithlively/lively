// #6174 — 노드에 배치되지 않은 위탁의 로그 응답. 종전엔 그 갈래가 늘 done:false 라, 배치 전에 실패·취소된 위탁을 기다리는
//  `lively delegate` 가 영영 안 끝났다(2026-12-13 운영: 그런 위탁 6,303건 — kit/cli/cmd-delegate-wait.test.mjs 가 CLI 쪽).
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { unplacedLogsReply } from "./delegate.js";

test("U1 배치 전에 실패 · 취소된 위탁은 «끝났다» 고 답한다(대기 아님 · 조각 없음 · 읽은 자리 그대로)", () => {
  assert.deepEqual(unplacedLogsReply("failed", 0), { status: "failed", pending: false, chunk: "", next: 0, done: true, exit: null });
  assert.deepEqual(unplacedLogsReply("canceled", 7), { status: "canceled", pending: false, chunk: "", next: 7, done: true, exit: null });
  assert.equal(unplacedLogsReply("done", 0).done, true);
});
test("U2 대기 중(queued)은 대기라고 답한다 — 끝이 아니다", () => {
  assert.deepEqual(unplacedLogsReply("queued", 0), { status: "queued", pending: true, chunk: "", next: 0, done: false, exit: null });
});
test("U3 배정 직후(running 인데 작업 폴더가 아직 없다)는 끝도 대기도 아니다 — CLI 가 계속 묻는다", () => {
  assert.deepEqual(unplacedLogsReply("running", 3), { status: "running", pending: false, chunk: "", next: 3, done: false, exit: null });
});
test("U4 배선 — 로그 핸들러의 «배치 안 됨» 갈래가 이 함수의 답을 그대로 돌려준다(그 줄을 옛 리터럴로 되돌리면 빨강)", () => {
  //  이번 누수는 정확히 그 한 줄(`done: false` 리터럴)이었다 — 함수만 시험하면 핸들러가 안 불러도 초록이다.
  const src = readFileSync(new URL("../../src/capabilities/delegate.ts", import.meta.url), "utf8");
  const handler = src.slice(src.indexOf('name: "delegate_logs"'), src.indexOf('name: "delegate_cancel"'));
  assert.ok(handler.length > 0, "로그 핸들러를 찾았다");
  assert.match(handler, /if \(t\.status === "queued" \|\| !t\.task_dir \|\| !t\.node_id\) return unplacedLogsReply\(t\.status, from\);/);
  assert.doesNotMatch(handler, /done: false, exit: null \};\s*\n\s*\}\s*\n\s*let tail/, "옛 리터럴 응답이 남아 있지 않다");
});
