// 원격 taskdone 보고를 받아 종결해도 되나(#6097) — 사양의 엣지 표를 행마다 하나씩.
//  ★ sessionId 는 **보고에 있을 때만** 대조한다: 옛 번들은 안 싣는데, 그 보고를 버리면 위탁이 timeout 까지 멈춘다.
import { strict as assert } from "node:assert";
import test from "node:test";
import { taskDoneAccepted } from "./task-scheduler.js";

const running = { status: "running" as const, node_id: "n1", session_id: "box-a-1" };

test("[1] running · 같은 노드 · 보고에 sessionId 없음(옛 번들) → 받는다", () => {
  assert.equal(taskDoneAccepted(running, "n1", {}), true);
});

test("[2] running · 같은 노드 · 같은 sessionId → 받는다", () => {
  assert.equal(taskDoneAccepted(running, "n1", { sessionId: "box-a-1" }), true);
});

test("★ [3] running · 같은 노드 · 다른 sessionId(재배정된 앞 판의 늦은 보고) → 버린다", () => {
  assert.equal(taskDoneAccepted(running, "n1", { sessionId: "box-a-OLD" }), false);
});

test("[4] 다른 노드가 보낸 보고 → 버린다", () => {
  assert.equal(taskDoneAccepted(running, "n2", { sessionId: "box-a-1" }), false);
});

test("[5] running 이 아님(재큐·완료·실패·취소) → 버린다", () => {
  for (const status of ["queued", "done", "failed", "canceled"] as const) {
    assert.equal(taskDoneAccepted({ ...running, status }, "n1", {}), false, status);
  }
});

test("[6] 행 없음(undefined·null) → 버린다", () => {
  assert.equal(taskDoneAccepted(undefined, "n1", {}), false);
  assert.equal(taskDoneAccepted(null, "n1", {}), false);
});

test("[7] 위탁에 session_id 가 아직 없음(경합 창) · 보고엔 있음 → 대조할 값이 없으니 받는다", () => {
  assert.equal(taskDoneAccepted({ ...running, session_id: null }, "n1", { sessionId: "box-a-1" }), true);
});

test("[8] 보고 sessionId 가 빈 문자열 → 없는 것과 같다(받는다)", () => {
  assert.equal(taskDoneAccepted(running, "n1", { sessionId: "" }), true);
});
