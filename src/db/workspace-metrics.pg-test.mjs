// 지표 아홉 개의 실행 권한만 검증한다. 실제 집계 결과는 verify-transition에서 별도로 비교한다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { TestDatabases } from "../../scripts/app-ownership/test-database.mjs";
import { workspaceMetricsDDL } from "../../dist/db/workspace-metrics.js";

const run = randomUUID().replaceAll("-", "");
const first = "metrics_a_" + run, second = "metrics_b_" + run;
const scratch = new TestDatabases(process.env.ITEMS_DATABASE_URL);
await scratch.connect();
try {
  const db = await scratch.create();
  const client = new pg.Client({ connectionString: scratch.url(db).href });
  await client.connect();
  const check = async (name, allowed) => {
    const { rows } = await client.query(`SELECT p.proname, has_function_privilege($1, p.oid, 'EXECUTE') AS can_run
      FROM pg_proc p WHERE pronamespace='public'::regnamespace AND p.proname ~ '^lively_workspace_.*_v1$'`, [name]);
    assert.equal(rows.length, 9);
    for (const row of rows) assert.equal(row.can_run, allowed, row.proname + " " + name);
  };
  try {
    // 전용 DB의 빈 표 상태에서 권한만 측정한다. 시험용 두 역할도 거래 종료와 함께 사라진다.
    await client.query("BEGIN; SET LOCAL check_function_bodies = off");
    await client.query("CREATE ROLE " + first + " NOLOGIN; CREATE ROLE " + second + " NOLOGIN");
    await client.query(workspaceMetricsDDL(""));
    await client.query(workspaceMetricsDDL(first));
    await check(first, true);
    await check(second, false);
    console.log("ok  지정한 역할만 집계 함수 아홉 개를 부른다");
    await client.query(workspaceMetricsDDL(second));
    await check(first, false);
    await check(second, true);
    console.log("ok  새 역할로 바꾸면 이전 역할의 실행 권한을 회수한다");
    await client.query("SAVEPOINT unknown_role");
    await assert.rejects(client.query(workspaceMetricsDDL("missing_" + run)), { code: "42704" });
    await client.query("ROLLBACK TO SAVEPOINT unknown_role");
    await check(first, false);
    await check(second, true);
    console.log("ok  없는 역할로 바꾸다가 실패하면 이전 상태를 보존한다");
    await client.query(workspaceMetricsDDL(""));
    await client.query(workspaceMetricsDDL(""));
    await check(first, false);
    await check(second, false);
    console.log("ok  명시적으로 해제하고 반복해도 두 역할 모두 집계 권한이 없다");
  } finally {
    try { await client.query("ROLLBACK"); } finally { await client.end(); }
  }
} finally { await scratch.close(); }
