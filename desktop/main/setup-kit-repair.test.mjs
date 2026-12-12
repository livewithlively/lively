import test from "node:test";
import assert from "node:assert/strict";
import { repairSetupKit } from "./computer-bridge.mjs";

const scope = "hooks/record-scope.mjs";
const scopeHelper = "hooks/stdio-launch.mjs";
const node = "lib/cmd-node.mjs";
const rows = (...ids) => ids.map((id) => ({ id }));

test("설정에 필요한 키트 파일이 이미 있으면 복구를 실행하지 않는다", async () => {
  let calls = 0;
  const missing = await repairSetupKit(rows("workroot", "node"), () => true, async () => { calls++; });
  assert.deepEqual(missing, []);
  assert.equal(calls, 0);
});

test("작업 폴더 파일이 빠졌으면 한 번 복구하고 다시 확인한다", async () => {
  const files = new Set();
  let calls = 0;
  const missing = await repairSetupKit(rows("workroot"), (file) => files.has(file), async () => { calls++; files.add(scope); files.add(scopeHelper); });
  assert.deepEqual(missing, []);
  assert.equal(calls, 1);
});

test("노드 파일이 빠졌으면 한 번 복구하고 다시 확인한다", async () => {
  const files = new Set();
  let calls = 0;
  const missing = await repairSetupKit(rows("node"), (file) => files.has(file), async () => { calls++; files.add(node); });
  assert.deepEqual(missing, []);
  assert.equal(calls, 1);
});

test("둘 다 빠지고 복구가 실패하면 두 파일을 모두 보고한다", async () => {
  let calls = 0;
  const missing = await repairSetupKit(rows("workroot", "node"), () => false, async () => { calls++; throw Error("설치 실패"); });
  assert.deepEqual(missing, ["기록 범위", "기록 범위 보조 파일", "노드"]);
  assert.equal(calls, 1);
});

test("설정하지 않는 단계의 파일은 검사하지 않는다", async () => {
  let calls = 0;
  const missing = await repairSetupKit(rows("workroot"), (file) => file === scope || file === scopeHelper, async () => { calls++; });
  assert.deepEqual(missing, []);
  assert.equal(calls, 0);
});

test("설정할 단계가 비어 있으면 파일을 검사하거나 복구하지 않는다", async () => {
  let checks = 0, calls = 0;
  const missing = await repairSetupKit([], () => { checks++; return false; }, async () => { calls++; });
  assert.deepEqual(missing, []);
  assert.equal(checks, 0);
  assert.equal(calls, 0);
});

test("복구 뒤 한 파일만 남으면 그 파일만 실패로 보고한다", async () => {
  const files = new Set();
  let calls = 0;
  const missing = await repairSetupKit(rows("workroot", "node"), (file) => files.has(file), async () => { calls++; files.add(scope); files.add(scopeHelper); });
  assert.deepEqual(missing, ["노드"]);
  assert.equal(calls, 1);
});

test("기록 범위 보조 파일만 빠져도 키트를 복구한다", async () => {
  const files = new Set([scope]);
  let calls = 0;
  const missing = await repairSetupKit(rows("workroot"), (file) => files.has(file), async () => { calls++; });
  assert.deepEqual(missing, ["기록 범위 보조 파일"]);
  assert.equal(calls, 1);
});
