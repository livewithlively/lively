// 이름을 바꾼 도구(#6744) — 옛 이름으로 부르거나 옛 이름으로 저장한 설정이 지금 도구의 것으로 읽히나.
//  이게 틀리면: 이름을 바꾼 날부터 옛 이름을 부르는 스킬이 «그런 도구가 없다» 를 받고, 관리자가 꺼 둔 도구가 새 이름으로 다시 켜진다.
import assert from "node:assert/strict";
import { appContextUnsafeWhy } from "../apps/app-context.js";
import { toolAllowed } from "../apps/grant.js";
import { mergeCeilings } from "../node/task-rules.js";
import { ceilingWithout, toolsOfLimits } from "../v6/record/denied-tools.js";
import { addFormerNames, allNamesOf, byCurrentName, currentToolName, namesTool, useCurrentNames } from "./tool-names.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
addFormerNames("duty_list", ["maker_list", "maker_all"]);

t("옛 이름은 지금 이름이 되고, 바뀐 적 없는 이름은 그대로다", () => {
  assert.deepEqual(["maker_list", "maker_all", "duty_list", "other"].map(currentToolName), ["duty_list", "duty_list", "duty_list", "other"]);
  for (const n of ["maker_all", "duty_list"]) assert.deepEqual(allNamesOf(n), ["duty_list", "maker_list", "maker_all"]);
  assert.deepEqual(allNamesOf("other"), ["other"]);
});
t("목록에 어느 이름으로 적혔든 그 도구다", () => {
  assert.deepEqual([namesTool(["maker_all"], "duty_list"), namesTool(["duty_list"], "maker_list"), namesTool(["duty"], "duty_list"), namesTool([], "duty_list")], [true, true, false, false]);
});
t("저장된 행은 지금 이름으로 읽고, 새 이름의 행이 있으면 그것이 이긴다", () => {
  const read = (rows: Array<{ name: string; on: boolean }>) => byCurrentName(rows, (r) => r.name, (r, name) => ({ ...r, name }));
  assert.deepEqual(read([{ name: "maker_list", on: false }, { name: "x", on: true }]), [{ name: "duty_list", on: false }, { name: "x", on: true }]);
  assert.deepEqual(read([{ name: "maker_list", on: false }, { name: "duty_list", on: true }]), [{ name: "duty_list", on: true }]);
});
t("MCP 요청은 도구를 부르는 것만, 하나든 묶음이든 바꾼다", () => {
  const call = (method: string, name: unknown) => ({ jsonrpc: "2.0", id: 1, method, params: { name, arguments: { name: "maker_list" } } });
  const one = call("tools/call", "maker_list"), many = [call("tools/call", "maker_all"), call("prompts/get", "maker_list"), call("tools/call", 7), null];
  useCurrentNames(one); useCurrentNames(many); useCurrentNames(undefined); useCurrentNames("글"); useCurrentNames({ method: "tools/call" });
  assert.deepEqual(one, call("tools/call", "duty_list"));
  assert.deepEqual(many, [call("tools/call", "duty_list"), call("prompts/get", "maker_list"), call("tools/call", 7), null]);
});
t("앱의 동의 · 작업의 상한 · 금지한 결정의 도구도 어느 이름으로 적혔든 같다", () => {
  assert.deepEqual([toolAllowed(["maker_*"], "duty_list"), toolAllowed(["duty_list"], "maker_list"), toolAllowed(["make_*"], "duty_list")], [true, true, false]);
  assert.deepEqual(mergeCeilings(["duty_list", "a"], ["maker_list"]), ["duty_list"]);
  assert.deepEqual(ceilingWithout(["maker_list", "a"], toolsOfLimits({ tools: ["maker_all"] })), ["a"]);
});
t("맥락 범위를 못 지켜 막는 도구는 옛 이름으로 불러도 막는다", () => {
  addFormerNames("org_distill_duty_list", ["old_maker_list"]);
  assert.ok(appContextUnsafeWhy("org_distill_duty_list"));
  assert.equal(appContextUnsafeWhy("old_maker_list"), appContextUnsafeWhy("org_distill_duty_list"));
  assert.equal(appContextUnsafeWhy("knowledge_get"), null);
});
console.log(`\ntool-names: ${pass} 통과`);
process.exit(0);
