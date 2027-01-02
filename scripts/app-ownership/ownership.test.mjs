import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tsImport } from "tsx/esm/api";
import { appWrites, attachTables, checkOwners, nativeWrites, risks } from "./ownership.mjs";
import { compareReference } from "./compare.mjs";
import { scanSource } from "./scan.mjs";
import { collect, report } from "./inventory.mjs";

const owners = {
  K1: { label: "신원", features: ["who"], tables: ["person"] },
  A1: { label: "웍스 관리", packageKey: "works", aliases: ["learn"], routes: ["home"] },
};
const observed = { features: ["who"], tables: ["person"], apps: ["works", "learn"], routes: ["home"] };
assert.deepEqual(checkOwners(owners, observed), []);
for (const [field, name] of [["features", "who"], ["tables", "person"], ["apps", "learn"], ["routes", "home"]]) {
  const rows = observed[field];
  const missing = checkOwners(owners, { ...observed, [field]: [...rows, "new"] });
  assert.deepEqual(missing, [{ field, name: "new", issue: "unassigned" }]);
  const removed = checkOwners(owners, { ...observed, [field]: rows.filter(v => v !== name) });
  assert.deepEqual(removed.map(r => r.issue), ["absent"]);
  const extra = { A2: { label: "추가", [field === "apps" ? "aliases" : field]: [name] } };
  const conflicts = checkOwners({ ...owners, ...extra }, observed);
  assert.deepEqual(conflicts.map(r => [r.issue, r.name]), [["conflict", name]]);
}
assert.equal(checkOwners({ A1: { label: "중복", tables: ["a", "a"] } }, { tables: ["a"] })[0].issue, "conflict");
assert.equal(checkOwners({ X: { label: " ", tables: [] } }, {})[0].issue, "invalid-owner");
assert.equal(checkOwners({ X: { label: "앱", features: [""] } }, {})[0].issue, "invalid");
assert.throws(() => attachTables({ A1: owners.A1 }, {}));
assert.throws(() => attachTables({}, { unknown: ["x"] }));
assert.deepEqual(checkOwners({ A1: { label: "앱", packageKey: "a", routes: ["a"] } }, { apps: ["a"], routes: ["a"] }), []);

// 실제 폴더와 독립적으로, 대장에 넣기만 한 앱은 누락으로 검출해야 한다.
const manifest = id => ({ id, file: "apps/builtin/" + id + "/lively-app.json" });
const reportApps = (declared, installed) => report(declared, {
  registry: [], features: [], sql: [], schedules: [], unresolved: [], routes: [], apps: installed.map(manifest),
}).issues;
const physical = { label: "제공 앱", packageKey: "agent-record", aliases: ["ai-session"] };
const group = { label: "업무 묶음", packageKey: "projects", aliases: ["agile"] };
const expectedApps = { A3: physical, A4: group };
assert.deepEqual(reportApps(expectedApps, ["agent-record","ai-session","projects","agile"]), []);
assert.deepEqual(reportApps(expectedApps, ["agent-record","ai-session","agile"]),
  [{field:"apps", name:"projects",owner:"A4",issue:"absent"}]);
assert.deepEqual(reportApps(expectedApps, ["ai-session","projects","agile"]),
  [{ field: "apps", name: "agent-record", owner: "A3", issue: "absent" }]);
assert.deepEqual(reportApps(expectedApps, ["agent-record","ai-session","projects"]),
  [{ field: "apps", name: "agile", owner: "A4", issue: "absent" }]);
assert.deepEqual(reportApps({ A9: { label: "신규", packageKey: "missing" } }, []),
  [{ field: "apps", name: "missing", owner: "A9", issue: "absent" }]);

assert.deepEqual(reportApps(expectedApps, ["agent-record","agent-record","ai-session","projects","agile"]),
  [{ field: "apps", name: "agent-record", issue: "duplicate-package" }]);
const wrongFolder = report({ A3: physical }, {
  registry: [], features: [], sql: [], schedules: [], unresolved: [], routes: [],
  apps: [{ ...manifest("other"), id: "agent-record" }, manifest("ai-session")],
});
assert.deepEqual(wrongFolder.issues.map(r => r.issue), ["package-folder"]);

const source = [
  "// CREATE TABLE fake (id int);",
  "const TABLE = 'person';",
  "await db.query(\x60CREATE TABLE IF NOT EXISTS",
  '  public."person" (id int);',
  "  ALTER TABLE \x24{TABLE} ADD COLUMN note text;",
  "  -- UPDATE skip SET id=1;",
  "  /* SELECT * FROM skip */",
  "  INSERT INTO person VALUES (1) ON CONFLICT DO UPDATE SET note='a';",
  "  UPDATE person SET note='a';",
  "  DELETE FROM person;",
  "  SELECT * FROM person JOIN team ON true;",
  "  CREATE TABLE \x24{id(name)} (id int);\x60);",
  "const feature = { name: 'who', handler: () => 1 };",
].join("\n");
const found = scanSource("src/capabilities/test-case.ts", source);
assert.deepEqual(found.sql.map(({ kind, table, line }) => [kind, table, line]), [
  ["create", "person", 3], ["alter", "person", 5], ["write", "person", 8], ["write", "person", 9],
  ["write", "person", 10], ["read", "person", 11], ["read", "team", 11], ["create", null, 12],
]);
assert.deepEqual(found.features.map(({ name }) => name), ["who"]);
const conditional = scanSource("src/capabilities/conditional.ts", [
  'const READ = "read_item";',
  'function action(cancel) { return { name: cancel ? "cancel_item" : (READ as const), handler: run }; }',
  'const partial = { name: dynamic ? buildName() : "local", handler: run };',
].join("\n"));
assert.deepEqual(conditional.features.map(({ name, line }) => [name, line]), [
  ["cancel_item", 2], ["read_item", 2], ["local", 3],
]);
assert.deepEqual(conditional.unresolved, [{ kind: "feature", line: 3 }]);
assert.deepEqual(risks([{ file: "a", kind: "write" }, { file: "a", kind: "write" }]), []);
assert.deepEqual(risks([{ file: "a", kind: "write" }, { file: "b", kind: "write" }]), ["multipleWriters"]);
assert.deepEqual(risks([{ file: "a", kind: "create" }, { file: "b", kind: "create" }]), ["multipleCreates", "multipleSchemas"]);
const empty = { features: [], tables: [], routes: [], issues: [] };
const reference = { ...empty, apps: [{ name: "a" }, { name: "b" }] };
const custom = ["a", "b"].map(id => ({ id, tables: ["doc"], enabled: false }));
assert.deepEqual(compareReference(empty, reference, custom).map(c => c.name), ["lively/app:a/doc", "lively/app:b/doc"]);
assert.equal(compareReference(empty, reference, custom.slice(0, 1))[0].change, "absent");

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const { features, tables } = await tsImport("../../src/apps/providers/definitions.ts",import.meta.url);
const all = attachTables(features, tables);
const directCalls = [];
scanSource("src/features/example.ts", [
  'itemsPool.query("INSERT INTO project(name) VALUES($1)");',
  'q(dataStores.brain(db), "UPDATE project SET name=$1");',
  'one(dataStores.projects(tx), "DELETE FROM project WHERE id=$1 RETURNING *");',
  'dataStores.projects(tx).query({text:"WITH x AS (DELETE FROM knowledge RETURNING id) SELECT id FROM x"});',
  'itemsPool.query("SELECT name FROM knowledge FOR UPDATE");',
].join("\n"), row => directCalls.push(row));
assert.equal(directCalls.length,4);
const stores = new Map([["brain","company-brain"],["projects","projects"]]);
assert.deepEqual(nativeWrites(all,stores,directCalls).map(r => [r.line,r.owner,r.actual]), [
  [1,"projects",null],[2,"projects","company-brain"],[4,"company-brain","projects"],
]);
const caller = "apps/builtin/distill/server/example.ts";
const access = (table, kind) => ({ table, kind, file: caller });
const direct = appWrites(all, [
  access("knowledge", "write"), access("project", "read"), access("project", "write"),
  access("project", "alter"), access(null, "write"), access("unowned", "create"),
]);
assert.deepEqual(direct.map(r => [r.table, r.owner, r.known]), [
  ["project", "A4", false], ["project", "A4", false], [null, null, false], ["unowned", null, false],
]);
const concatenated = scanSource(caller, [
  'const FOREIGN = "project";',
  'db.query("UP" + "DATE " + FOREIGN + " SET id=1");',
  'db.query("DELETE FROM " + tableName + " WHERE id=$1", [id]);',
  'db.query("INSERT INTO " + ("project") + " VALUES ($1)", [id]);',
  'db.query("UPDATE project SET id=" + id);',
].join("\n"));
assert.deepEqual(concatenated.sql.map(r => [r.kind, r.table, r.line]), [
  ["write", "project", 2], ["write", null, 3], ["write", "project", 4], ["write", "project", 5],
]);
assert.deepEqual(appWrites(all, concatenated.sql.map(row => ({ file: caller, ...row }))).map(row => row.known),
  [false, false, false, false]);
const computed = scanSource(caller, [
  'ui.post("/api/" + id + "/delete");',
  'db.query("UPDATE " + makeSql(id));',
  'db.query("UPDATE foreign_" + key + " SET id=1");',
].join("\n"));
assert.deepEqual(computed.sql.map(r => [r.kind, r.table, r.line]), [
  ["write", null, 2], ["write", null, 3],
]);
assert.deepEqual(computed.unresolved, []);
const legacy = { file: "apps/builtin/distill/server/lively-ai/wake.ts", kind: "write", table: "org_cron" };
assert.deepEqual(appWrites(all, [legacy, legacy]).map(r => r.known), [false, false]);
assert.equal(appWrites(all, [{ ...legacy, table: "org_task" }])[0].known, false);
const declared = Object.values(all).flatMap(o => o.features);
for (const { name } of read("../../src/capabilities/surface-snapshot.json")) {
  assert.equal(declared.filter(feature => feature === name).length, 1, name);
}
const { PRODUCT_PACKAGES } = await tsImport("../../src/apps/product-packages.ts", import.meta.url);
assert.equal(PRODUCT_PACKAGES.length, Object.values(all).filter(o => o.packageKey).length);
for (const pkg of PRODUCT_PACKAGES) {
  const owner = Object.values(all).find(o => o.packageKey === pkg.key);
  assert.equal(owner.label, pkg.label, pkg.key);
  assert.deepEqual(new Set(owner.aliases), new Set(pkg.aliases), pkg.key);
  assert.deepEqual(new Set(owner.routes), new Set(pkg.routes), pkg.key);
}
// check.mjs 와 같은 검사를 이 저장소에 한다. 담당이 없는 기능 · 표 · 화면과 담당 밖의 직접 쓰기가 없어야 한다.
const repo = report(all, collect(fileURLToPath(new URL("../../", import.meta.url))));
assert.ok(repo.features.length > 800 && repo.tables.length > 300 && repo.apps.length > 15 && repo.routes.length > 20,
  "저장소를 읽었다 " + [repo.features.length, repo.tables.length, repo.apps.length, repo.routes.length]);
assert.deepEqual(repo.issues, []);
console.log("기능·표·앱 담당과 동적 SQL 탐지, 이 저장소의 담당 확인");
