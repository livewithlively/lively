// 앱 통합 시험 준비 중 접속 실패를 감추거나 다음 정리를 건너뛰지 않는다.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { withAppTestDb } from "../src/apps/test-tenant-db.mjs";

function emptySocket(t) {
  const dir = mkdtempSync(join(tmpdir(), "app-test-pg-"));
  const prior = process.env.ITEMS_DATABASE_URL;
  process.env.ITEMS_DATABASE_URL = "postgres:///app_test?host=" + encodeURIComponent(dir);
  t.after(() => {
    if (prior === undefined) delete process.env.ITEMS_DATABASE_URL;
    else process.env.ITEMS_DATABASE_URL = prior;
    rmdirSync(dir);
  });
  return dir;
}

test("잘못된 관리자 접속은 실제 로컬 소켓의 오류로 끝난다", async t => {
  const dir = emptySocket(t);
  const client = new pg.Client({ connectionString: process.env.ITEMS_DATABASE_URL });
  assert.equal(client.host, dir);
  await assert.rejects(withAppTestDb(() => assert.fail("시험을 시작하면 안 됩니다.")),
    error => error.code === "ENOENT" && error.address?.startsWith(dir + "/"));
});

for (const broken of ["admin", "owner"]) {
  test(broken + " 연결의 첫 오류를 유지하고 뒤의 정리도 빠짐없이 시도한다", async t => {
    emptySocket(t);
    const first = new Error("처음 끊긴 연결");
    const cleanup = [];
    const clients = [];
    const original = pg.Client;
    t.after(() => { pg.Client = original; });
    pg.Client = class extends EventEmitter {
      constructor() {
        super();
        this.name = clients.length ? "owner" : "admin";
        clients.push(this);
      }
      async connect() {
        assert.ok(this.listenerCount("error") > 0);
        if (this.name === "admin") return;
        clients.find(c => c.name === broken).emit("error", first);
        throw new Error("후속 실패");
      }
      async query(sql) {
        if (sql.startsWith("DROP DATABASE")) cleanup.push("database");
        if (sql.startsWith("DROP ROLE")) cleanup.push("role");
      }
      async end() {
        cleanup.push(this.name);
        if (this.name === "owner") throw new Error("정리 중 오류");
      }
    };
    await assert.rejects(withAppTestDb(() => assert.fail("시험을 시작하면 안 됩니다.")), error => error === first);
    assert.deepEqual(cleanup, ["owner", "database", "role", "admin"]);
  });
}
