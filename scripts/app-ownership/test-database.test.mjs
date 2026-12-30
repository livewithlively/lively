import assert from "node:assert/strict";
import { TestDatabases } from "./test-database.mjs";

for (const url of [
  "postgres://127.0.0.1/team_test",
  "postgresql://localhost:5433/lively_test",
  "postgres://[::1]/tmp_test",
  "postgres://localhost/tmp_test?host=%2Ftmp%2Fdb",
]) {
  const cluster = new TestDatabases(url);
  assert.throws(() => cluster.url("tmp_test"));
  await assert.rejects(cluster.create("tmp_test"));
}
for (const unsafe of [
  "", "://", "http://localhost/tmp_test", "postgres://server.invalid/tmp_test",
  "postgres://localhost/production", "postgres://localhost/lively_test?p=1",
  "postgres://localhost/lively_test?host=server.invalid",
  "postgres://localhost/lively_test?host=/tmp&host=/tmp",
  "postgres://localhost/lively_test?options=-c%20search_path=public",
]) assert.throws(() => new TestDatabases(unsafe));
console.log("시험용 연결과 이번 검증에서 만든 사본만 허용하는지 확인했습니다.");
