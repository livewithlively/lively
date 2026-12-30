// node scripts/app-ownership/check.mjs [--json]
// --reference <이전표.xlsx> [--cloud <폴더>] [--installed <앱목록.json>] [--observed <도구이름.json>]
// 선택 입력은 로컬 경로뿐이다. 원본·코드·데이터베이스를 변경하지 않는다.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { attachTables } from "./ownership.mjs";
import { collect, report } from "./inventory.mjs";
import { compareReference } from "./compare.mjs";

const { values } = parseArgs({ options: {
  json: { type: "boolean" }, cloud: { type: "string" }, reference: { type: "string" },
  installed: { type: "string" }, observed: { type: "string" },
} });
if ((values.cloud || values.installed || values.observed) && !values.reference)
  throw new Error("관리형·설치·관측 비교에는 --reference 이전표가 필요합니다.");
const here = path => fileURLToPath(new URL(path, import.meta.url));
const json = path => path && JSON.parse(readFileSync(path, "utf8"));
const {tsImport} = await import("tsx/esm/api");
const { features,tables } = await tsImport("../../src/apps/providers/definitions.ts",import.meta.url);
const owners = attachTables(features, tables);
const reference = values.reference && JSON.parse(execFileSync("python3", [here("./reference.py"), values.reference], { encoding: "utf8" }));
const data = collect(here("../../"), values.cloud);
const result = report(owners, data, values.cloud && reference.managed);
if (reference) {
  if (!values.cloud) reference.tables = reference.tables.filter(r => r.repo === "lively");
  result.changes = compareReference(result, reference, json(values.installed), json(values.observed));
}
if (values.json) console.log(JSON.stringify(result, null, 2));
else {
  console.log("기능 %d개 · 표 %d개 · 제품 앱 %d개 · 내부 기능을 포함한 명세 %d개 · 화면 %d개",
    result.features.length, result.tables.length, Object.values(owners).filter(o => o.packageKey).length, result.apps.length, result.routes.length);
  console.log("여러 파일에서 쓰는 표 %d개 · 동적 이름과 별도 검토 %d곳",
    result.tables.filter(row => row.risks.includes("multipleWriters")).length, result.unresolved.length);
  if (result.changes) console.table(result.changes);
  if (result.issues.length) console.table(result.issues);
}
if (result.issues.length) process.exitCode = 1;
