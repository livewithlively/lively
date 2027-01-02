// node scripts/app-ownership/check-pairs.mjs [--json]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { collectHttp } from "./direct-http.mjs";
import { checkPairs } from "./pairing.mjs";
import { classes } from "./pair-reasons.mjs";

const { values } = parseArgs({ options: { json: { type: "boolean" } } });
const root = fileURLToPath(new URL("../../", import.meta.url));
const core = JSON.parse(readFileSync(new URL("../../src/capabilities/surface-snapshot.json", import.meta.url), "utf8"));
const result = checkPairs(core, collectHttp(root));
const c = result.counts;
if (values.json) console.log(JSON.stringify(result, null, 2));
else {
  console.log("기본 정의 %d개 · 상용 선언 %d개 · 양쪽 제공 %d개", c.core, c.enterprise, c.paired);
  console.log("HTTP 전용 %d개(%d개 주소) · 정의표 내 MCP 전용 %d개 · 별도 등록 DB 도구 %d개",
    c.httpOnly, c.httpOnlyPaths, c.mcpOnly, c.dbTools);
  console.log("직접 등록 %d개 주소 · 미설치 안내 %d곳 · 동적 등록 등 별도 확인 %d곳", c.direct, c.fallbacks, c.dynamic);
  console.table(Object.entries(classes).map(([key, label]) => ({
    구분: label, "기능 수": c.reasons[key] ?? 0, "직접 등록 주소 수": c.directReasons[key] ?? 0,
  })).filter(row => row["기능 수"] || row["직접 등록 주소 수"]));
  if (result.issues.length) console.table(result.issues);
}
if (result.issues.length) process.exitCode = 1;
