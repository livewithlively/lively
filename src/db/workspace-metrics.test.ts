import test from "node:test";
import assert from "node:assert/strict";
import { workspaceMetricsDDL } from "./workspace-metrics.js";

test("기본 설치는 관리 역할 없이 기동한다", () => {
  assert.equal(workspaceMetricsDDL(), "");
  const cleared = workspaceMetricsDDL("");
  assert.match(cleared, /REVOKE/);
  assert.doesNotMatch(cleared, /CREATE OR REPLACE FUNCTION|GRANT EXECUTE/);
  for (const role of ["public", 'role"1', "x;select", "a".repeat(64)]) {
    assert.throws(() => workspaceMetricsDDL(role));
  }
});

test("집계와 자원 조회가 호출자의 웍스와 기존 권한을 모두 지킨다", () => {
  const ddl = workspaceMetricsDDL("reporting");
  const definitions = ddl.split("CREATE OR REPLACE FUNCTION ").slice(1);
  assert.equal(definitions.length, 9);
  for (const [index, sql] of definitions.entries()) {
    assert.match(sql, /^public\.lively_workspace_(stock|tools|minutes|signals|visit|session_kinds|runtime|embedding_settings|embedding_counts)_v1\(uuid/);
    assert.match(sql, /STABLE SECURITY INVOKER/);
    assert.match(sql, /SET row_security=on/);
    assert.match(sql, /REVOKE ALL ON FUNCTION [^\n]+ FROM PUBLIC;/);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION [^\n]+ TO "reporting";/);
    assert.match(sql, /tenant_id=\$1/);
    assert.match(sql, /\$1=nullif\(current_setting\('app\.tenant_id',true\),''\)::uuid/);
    if (index > 0 && index <= 3) {
      assert.match(sql, />=\s*\$2/);
      assert.match(sql, /<\$3/);
    }
    if (!sql.startsWith("public.lively_workspace_runtime_v1")) assert.doesNotMatch(sql, /\b(label|exit_reason)\b/);
    assert.doesNotMatch(sql, /\b(args|title|body|body_md|raw|fields|data|result|secrets|prompt_text|last_prompt)\b|SELECT \*/);
  }
});
