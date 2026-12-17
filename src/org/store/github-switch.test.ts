import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { pauseGithubCollectors } from "./collectors.js";

test("깃허브 같은 설치의 재인증은 기존 수집을 건드리지 않는다", async () => {
  const db = { query: async (sql: string) => {
    assert.match(sql, /^SELECT .*github_installation_id/);
    return { rows: [{ installation: "12" }] };
  } } as unknown as PoolClient;
  assert.deepEqual(await pauseGithubCollectors(db, "member:one", "12", "one"), []);
});

test("다른 설치로 전환하면 그 사람의 깃허브 수집과 예약만 멈춘다", async () => {
  const queries: string[] = [];
  const db = { query: async (sql: string, params: unknown[]) => {
    queries.push(sql);
    if (sql.startsWith("SELECT")) return { rows: [{ installation: "12" }] };
    if (sql.startsWith("UPDATE org_collector")) {
      assert.match(sql, /preset_key='github' AND enabled AND config->>'token_source'=\$1/);
      assert.ok(sql.includes("lower(coalesce(nullif(trim(config->>'host'), ''), 'github.com'))='github.com'"),
        "같은 구성원의 사내 깃허브 수집기는 중지 대상이 아니다");
      assert.deepEqual(params, ["member:one", "one"]);
      return { rows: [{ id: "47" }] };
    }
    if (sql.startsWith("UPDATE org_cron")) assert.deepEqual(params, [["collector-47", "collector-47-full"]]);
    return { rows: [] };
  } } as unknown as PoolClient;
  assert.deepEqual(await pauseGithubCollectors(db, "member:one", "99", "one"), [47]);
  assert.ok(queries.some(sql => sql.startsWith("UPDATE org_cron SET enabled=false")));
  assert.ok(queries.some(sql => sql.includes("INSERT INTO org_content_audit")));
});
