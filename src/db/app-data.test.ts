import assert from "node:assert/strict";
import { tables as definitions } from "../apps/providers/definitions.js";
import { applyDataSteps, appStorePolicy, dataPolicy, registeredTables, tablePolicies, type DataStep } from "./app-data.js";

assert.equal(new Set(registeredTables().map(t => t.table)).size, Object.values(definitions).flat().length);
assert.equal(dataPolicy("project")?.owner, "projects");
assert.equal(dataPolicy("org_task")?.owner, "agent-record");
assert.equal(dataPolicy("org_app_grant")?.owner, "core:auth");
assert.equal(dataPolicy("org_agent_app_grant")?.owner, "agent-record");
assert.equal(dataPolicy("org_agent_app_grant")?.restore, "original");
assert.equal(dataPolicy("lively_vis_scope")?.storage, "access-scope");
assert.equal(dataPolicy("source")?.files, "original-acl");
assert.equal(dataPolicy("app:browser/bookmarks")?.restore, "prior-columns");
assert.equal(appStorePolicy(false).restore, "snapshot");
assert.equal(appStorePolicy(true).protectColumns, "existing");
assert.equal(dataPolicy("app:browser/bookmarks")?.files, "app-folder");
assert.equal(dataPolicy("app:other/bookmarks"), undefined);
assert.throws(() => tablePolicies({ ...definitions, dashboard: ["project"] }));
assert.throws(() => tablePolicies({ ...definitions, dashboard: [""] }));
assert.throws(() => tablePolicies({ ...definitions, dashboard: ["app:browser/new"] }));

const applied: string[] = [];
const step = (name: string, phase: DataStep["phase"], tables: readonly string[] = ["project"]): DataStep => ({
  phase, name, owner: "projects", tables, apply: async () => { applied.push(name); },
});
const first = step("base", "schema");
const isolate = step("visibility", "isolate");
const last = step("attachments", "migrate");
for (const invalid of [
  [first, first], [last, first], [isolate, first], [first, { ...last, owner: "" }],
  [first, step("wrong-app", "migrate", ["source"])], [first, step("unknown", "migrate", ["missing"])],
  [first, { ...last, owner: "browser", tables: ["app:browser/bookmarks"] }],
]) {
  await assert.rejects(applyDataSteps(invalid));
  assert.deepEqual(applied, []);
}
const reported: string[] = [];
const failure = new Error("중단 시험");
await assert.rejects(applyDataSteps([first, { ...isolate, apply: async () => { throw failure; } }, last],
  event => reported.push(event.name)), e => e === failure);
assert.deepEqual(applied, ["base"]);
assert.deepEqual(reported, ["base"]);
await applyDataSteps([first, isolate, last], event => reported.push(event.name));
assert.deepEqual(applied, ["base", "base", "visibility", "attachments"]);
assert.deepEqual(reported, applied);
console.log("표 담당, 기존 자료 보존과 단계 중단·재실행 확인");
