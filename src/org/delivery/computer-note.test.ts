import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { jobNote, MEMORY_NOTE } from "./computer-note.js";

test("세션에 싣는 다리의 안내문과 작업에 싣는 안내문은 같은 글이다", () => {
  assert.ok(readFileSync(new URL("../../../kit/cli/lively-mcp-gateway.mjs", import.meta.url), "utf8").includes(MEMORY_NOTE));
});
test("관리자가 끈 도구는 알리지 않는다", () => {
  assert.equal(jobNote({ shell: true, off: false, ceiling: null }), MEMORY_NOTE);
  assert.equal(jobNote({ shell: true, off: true, ceiling: null }), undefined);
});
