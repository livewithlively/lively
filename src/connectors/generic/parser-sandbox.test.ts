// 변환 코드를 어디서 돌리나 (#6677) — 매니지드에서는 네트워크가 막힌 수집 판에서만 돈다.
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { GATEWAY_JOB_PROFILE } from "../run-unit.js";
import { parserRunsHere, runCustomParser } from "./parser-sandbox.js";

const KEYS = ["LIVELY_TENANT_HEADER_SECRET", "LVLY_TASK_PROFILE"] as const;
const saved = KEYS.map((k) => process.env[k]);
afterEach(() => KEYS.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }));
const DOUBLE = "function parse(input) { return input.map((x) => x * 2); }";

test("D1~D4 자리 판정표", () => {
  const managed = { LIVELY_TENANT_HEADER_SECRET: "시험용" };
  assert.equal(parserRunsHere({}), true);                                                    // D1 자가호스팅
  assert.equal(parserRunsHere(managed), false);                                              // D2 매니지드 게이트웨이
  assert.equal(parserRunsHere({ ...managed, LVLY_TASK_PROFILE: GATEWAY_JOB_PROFILE }), true); // D3 매니지드 수집 판
  for (const p of ["", "context", "gateway-job ", "GATEWAY-JOB"]) assert.equal(parserRunsHere({ ...managed, LVLY_TASK_PROFILE: p }), false, p); // D4
});
test("D1 자가호스팅에서는 종전대로 돈다", async () => {
  for (const k of KEYS) delete process.env[k];
  assert.deepEqual((await runCustomParser(DOUBLE, [1, 2])).items, [2, 4]);
});
test("D2 ★ 매니지드 게이트웨이에서는 돌리지 않고 까닭을 말한다", async () => {
  process.env.LIVELY_TENANT_HEADER_SECRET = "시험용"; delete process.env.LVLY_TASK_PROFILE;
  const r = await runCustomParser(DOUBLE, [1, 2]);
  assert.deepEqual([r.ok, r.items], [false, []]);
  assert.match(r.error ?? "", /미리보기/);
});
test("D3 매니지드 수집 판에서는 돈다", async () => {
  process.env.LIVELY_TENANT_HEADER_SECRET = "시험용"; process.env.LVLY_TASK_PROFILE = GATEWAY_JOB_PROFILE;
  assert.deepEqual((await runCustomParser(DOUBLE, [3])).items, [6]);
});
