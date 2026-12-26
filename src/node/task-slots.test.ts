// 한 컴퓨터가 한꺼번에 맡는 위탁의 수(#6830). 틀리면: 정하지 않은 컴퓨터에 위탁이 몰리거나, 받지 않겠다고 한 컴퓨터가 받거나, 배포 중에 모든 위탁이 멈춘다.
import test from "node:test";
import assert from "node:assert/strict";
import { defaultTaskSlots, parseTaskSlots, TASK_SLOTS_MAX, taskSlotsOf } from "./task-slots.js";

test("G1 비워 두었으면 기본값 — 구성원의 컴퓨터 1, 워커 2", () => {
  assert.deepEqual(["member", "worker"].map((kind) => taskSlotsOf({ kind, task_slots: null })), [1, 2]);
  assert.deepEqual([defaultTaskSlots("member"), defaultTaskSlots("worker"), defaultTaskSlots("그 밖")], [1, 2, 1]);
});
test("G2 ★ 정한 수가 그대로 쓰인다. 0 이면 받지 않는다", () => { assert.deepEqual([0, 1, 3, TASK_SLOTS_MAX].map((task_slots) => taskSlotsOf({ kind: "worker", task_slots })), [0, 1, 3, 16]); });
test("G3 ★ 칸이 없거나(배포 중) 값이 이상하면 기본값이다", () => {
  assert.equal(taskSlotsOf({ kind: "member" }), 1);
  for (const v of [-1, TASK_SLOTS_MAX + 1, 1.5, NaN, Infinity, "3"]) assert.equal(taskSlotsOf({ kind: "worker", task_slots: v as number }), 2, String(v));
});
test("G4 ★ 받을 수 있는 값만 받는다 — null 은 기본값으로 되돌리는 것이다", () => {
  assert.deepEqual([null, 0, 1, TASK_SLOTS_MAX].map(parseTaskSlots), [null, 0, 1, TASK_SLOTS_MAX]);
  for (const v of [undefined, -1, TASK_SLOTS_MAX + 1, 2.5, "2", "", true, {}, NaN]) assert.equal(parseTaskSlots(v), undefined, String(v));
});
