// 데이터베이스 수집기의 순수 규칙(#6921) — 실제 DB 로 보는 것은 database.pg-test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { matchesTable, parseDatabaseConfig, parseSavedQueries, rowBand, rowsBody, rowsSql, tableAllowed } from "./database.js";
import { mysqlEnumValues, type TableStructure } from "../db/structure.js";

const T = (name: string, primaryKey: string[]): TableStructure => ({ name, primaryKey, view: false, comment: null, rows: null, columns: [], foreignKeys: [] });

test("날짜는 서버 시간대와 상관없이 하루도 밀리지 않고, 시각은 시간대를 밝힌다", () => {
  const before = process.env.TZ;
  try {
    for (const tz of ["Asia/Seoul", "America/New_York", "UTC"]) {
      process.env.TZ = tz;
      //  두 드라이버 모두 DATE 와 시간대 없는 시각을 프로세스 시간대의 Date 로 준다.
      const body = rowsBody("", { columns: ["end", "at"], rows: [[new Date(2027, 5, 30), new Date(2026, 11, 29, 9, 5, 7)]] }, 10, false);
      assert.match(body, /\| 2027-06-30 \| 2026-12-29 09:05:07 \|/, tz);
      assert.ok(body.includes(tz), tz);
      assert.ok(!rowsBody("", { columns: ["end"], rows: [[new Date(2027, 5, 30)]] }, 10, false).includes("시간대"), "날짜뿐이면 시간대를 말하지 않는다");
    }
  } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
});

test("줄을 읽는 문장 — 엔진마다 이름을 감싸고, 가린 기본키로는 정렬하지 않는다", () => {
  assert.equal(rowsSql(T('a"b', ["id"]), "postgres", 5, new Set()), 'SELECT * FROM "a""b" ORDER BY "id" DESC LIMIT 6');
  assert.equal(rowsSql(T("a`b", ["x", "y"]), "mysql", 5, new Set()), "SELECT * FROM `a``b` ORDER BY `x` DESC, `y` DESC LIMIT 6");
  assert.equal(rowsSql(T("p", ["Ssn"]), "postgres", 5, new Set(["ssn"])), 'SELECT * FROM "p" LIMIT 6');
  assert.equal(rowsSql(T("v", []), "postgres", 5, new Set()), 'SELECT * FROM "v" LIMIT 6');
});

test("줄 수는 자릿수 구간이라 조금 늘어도 같은 글이다", () => {
  assert.equal(rowBand(1200), rowBand(9999));
  assert.equal(rowBand(1200), "1,000줄 이상 10,000줄 미만");
  assert.equal(rowBand(0), "10줄 미만"); assert.equal(rowBand(10), "10줄 이상 100줄 미만"); assert.equal(rowBand(null), "알 수 없음");
});

test("표 무늬는 전체 이름과 맞고 * 만 특별하다", () => {
  assert.ok(matchesTable("Order_Items", ["order_*"])); assert.ok(!matchesTable("reorder_x", ["order_*"]));
  assert.ok(!matchesTable("axb", ["a.b"])); assert.ok(!matchesTable("a", []));
});

test("허용 판정 — 정책이 없으면 소스의 기본값, 이름은 대소문자를 가리지 않는다", () => {
  const p = (tableDefault: "allow" | "deny", m: Array<[string, "allow" | "deny"]> = []) => ({ tableDefault, tableMode: new Map(m) });
  assert.ok(tableAllowed("A", p("allow"))); assert.ok(!tableAllowed("A", p("deny")));
  assert.ok(!tableAllowed("Pay", p("allow", [["pay", "deny"]]))); assert.ok(tableAllowed("Pay", p("deny", [["pay", "allow"]])));
});

test("저장한 조회와 상한을 검사한다", () => {
  assert.deepEqual(parseSavedQueries('[{"title":" a ","sql":" SELECT 1 "}]'), [{ title: "a", sql: "SELECT 1" }]);
  for (const bad of ["SELECT 1", "{}", '[{"title":"","sql":"x"}]', '[{"title":"a","sql":"x"},{"title":"a","sql":"y"}]']) assert.throws(() => parseSavedQueries(bad), Error, bad);
  for (const row_limit of ["0", "501", "1.5", "x"]) assert.throws(() => parseDatabaseConfig({ row_limit }), Error, row_limit);
  assert.equal(parseDatabaseConfig({}).rowLimit, 100);
});

test("열거형의 값 — 쉼표와 작은따옴표가 든 값도 그대로", () => {
  assert.deepEqual(mysqlEnumValues("enum('a','b,c','it''s')"), ["a", "b,c", "it's"]);
  assert.equal(mysqlEnumValues("varchar(20)"), null);
});

test("칸의 값 — 빈 값 · 이진 · 긴 글 · 표를 깨는 글자", () => {
  const body = rowsBody("", { columns: ["a", "b", "c", "d"], rows: [[null, Buffer.from("xyz"), "가".repeat(300), "x|y\nz"]] }, 10, true);
  assert.ok(body.includes(`|  | (이진 자료 3바이트) | ${"가".repeat(200)}… | x\\|y z |`)); assert.match(body, /전체가 아닙니다/);
});
