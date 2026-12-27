// 저장하는 길이 던진 것을 가르기(#6128) — 글을 받지 않은 것인가, 데이터베이스나 연결의 오류인가.
//  잘못 가르면 잠깐 끊긴 것 때문에 멀쩡한 글을 버리거나, 받지 않을 글을 끝없이 다시 낸다.
import assert from "node:assert/strict";
import test from "node:test";
import { Lost, refused, rejected } from "./documents.js";

const http = (status: number): Error => Object.assign(new Error("x"), { status });
test("R1 저장하는 길이 거절한 것만 글의 문제다", () => {
  for (const s of [400, 403, 404, 409, 422, 499, 503]) assert.equal(refused(http(s)), true, String(s));
  const pg = Object.assign(new Error("deadlock detected"), { code: "40P01" });
  for (const e of [http(500), http(502), pg, new Error("timeout exceeded when trying to connect"), new Error("Connection terminated unexpectedly"), new Lost(), new TypeError("x"), null, undefined, "글", { status: "409" }]) assert.equal(refused(e), false, String(e));
});
test("R2 데이터베이스가 값을 받지 않은 것 — 다시 해도 같은 것만", () => {
  const pg = (code: unknown): Error => Object.assign(new Error("x"), { code });
  for (const c of ["22001", "22P05", "23505", "23514", "54000", "P0001"]) assert.equal(rejected(pg(c)), true, c);
  for (const c of ["08006", "40P01", "40001", "53300", "55P03", "57014", "57P01", "42P01", "ECONNRESET", 23514, undefined]) assert.equal(rejected(pg(c)), false, String(c));
  for (const e of [new Error("Connection terminated unexpectedly"), http(409), null, undefined]) assert.equal(rejected(e), false);
});
