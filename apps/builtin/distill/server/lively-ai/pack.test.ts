// 배치에 담을 자료 고르기(#6128) — 상한과 대화.
//  P1 상한 안이면 모두, 대화마다 시간 순서로 · P2 건수와 글자 수의 경계 · P3 다 담지 못하는 대화에서 멈춘다(뒤의 짧은 대화를 먼저 담지 않는다)
//  P7 시각은 그 워크스페이스의 시간대로 — 아침에 온 글의 날짜가 하루 앞당겨지지 않게
//  P4 첫 대화가 상한보다 길면 앞부분만 · P5 자료 하나는 상한을 넘어도 담는다 · P6 같은 번호라도 채널이 다르면 다른 대화다
import assert from "node:assert/strict";
import test from "node:test";
import { fit, localTime } from "./pack.js";

let n = 0;
const src = (tid: string, at: number, chars = 1, ch = "c"): { id: number; ch: string; tid: string; at: Date; body: string } => ({ id: ++n, ch, tid, at: new Date(at), body: "가".repeat(chars) });
const ids = (r: Array<{ id: number }>): number[] => r.map((x) => x.id);

test("P1 대화마다 시간 순서로", () => {
  const [b2, a1, b1, a2] = [src("b", 9), src("a", 3), src("b", 1), src("a", 7)];
  assert.deepEqual(ids(fit([b2, a1, b1, a2])), ids([b1, b2, a1, a2])); assert.deepEqual(fit([]), []);
});
test("P2 경계 — 딱 맞으면 담는다", () => {
  const t = ["a", "b", "c"].map((x) => src(x, 1, 10));
  assert.equal(fit(t, { sources: 3, chars: 30 }).length, 3); assert.equal(fit(t, { sources: 2, chars: 30 }).length, 2); assert.equal(fit(t, { sources: 3, chars: 29 }).length, 2);
});
test("P3 다 담지 못하는 대화에서 멈춘다", () => {
  const a = src("a", 1, 10), long = [src("b", 1, 10), src("b", 2, 10)], small = src("c", 1, 1);
  assert.deepEqual(ids(fit([a, ...long, small], { sources: 9, chars: 25 })), [a.id]); assert.deepEqual(ids(fit([a, ...long, small], { sources: 2, chars: 99 })), [a.id]);
});
test("P4 첫 대화가 길면 앞부분만", () => {
  const t = Array.from({ length: 5 }, (_, i) => src("a", 5 - i, 10)), other = src("b", 1);
  assert.deepEqual(ids(fit([...t, other], { sources: 3, chars: 999 })), ids([t[4], t[3], t[2]])); assert.deepEqual(ids(fit([...t, other], { sources: 99, chars: 25 })), ids([t[4], t[3]]));
});
test("P5 자료 하나는 늘 담는다", () => { const big = src("a", 1, 50); assert.deepEqual(ids(fit([big, src("a", 2)], { sources: 1, chars: 10 })), [big.id]); });
test("P6 채널이 다르면 다른 대화다", () => { const [x, y, z] = [src("1", 5, 1, "가"), src("1", 1, 1, "나"), src("1", 3, 1, "가")]; assert.deepEqual(ids(fit([x, y, z])), ids([z, x, y])); });
test("P7 그 워크스페이스의 시각으로 적는다", () => {
  for (const [at, zone, want] of [
    ["2026-12-22T23:30:00Z", "Asia/Seoul", "2026-12-23T08:30:00+09:00"], ["2026-12-22T14:59:59.999Z", "Asia/Seoul", "2026-12-22T23:59:59+09:00"], ["2026-12-22T15:00:00Z", "Asia/Seoul", "2026-12-23T00:00:00+09:00"],
    ["2026-12-31T23:30:00Z", "UTC", "2026-12-31T23:30:00+00:00"], ["2026-07-01T03:00:00Z", "America/New_York", "2026-06-30T23:00:00-04:00"], ["2026-12-01T03:00:00Z", "America/New_York", "2026-11-30T22:00:00-05:00"], ["2026-12-31T20:00:00Z", "Asia/Kolkata", "2027-01-01T01:30:00+05:30"]]) {
    assert.equal(localTime(new Date(at), zone), want); assert.equal(Date.parse(want), Math.floor(Date.parse(at) / 1000) * 1000, "같은 순간이다");
  }
});
