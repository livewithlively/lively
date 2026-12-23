// #6126 기존 지식 후보 고르기 — 순수(candidates.ts). 행 번호(C)는 사양 엣지 표의 행이다.
import "../../core.test.js";
import test from "node:test";
import assert from "node:assert/strict";
import { pickCandidates } from "./candidates.js";

const all = (): boolean => true;

test("C1 — 고정 후보가 맨 앞 · 검색 순위와 무관하고 검색 결과에서 다시 세지 않는다", () => {
  const r = pickCandidates([["a", "pin", "b"]], ["pin"], all);
  assert.deepEqual(r, { pinned: ["pin"], others: ["a", "b"] });
});

test("C2 — 순서는 «어느 검색어에서든 가장 위» 가 먼저 · 같으면 여러 검색어에 걸린 쪽", () => {
  //  x 는 한 검색어의 1위, y 는 두 검색어의 2위 — 순위 합이면 y 가 앞서지만 여기서는 x 가 먼저다(다른 주제의 1위를 밀어내지 않는다).
  const r = pickCandidates([["x", "y", "z"], ["w", "y"]], [], all);
  assert.deepEqual(r.others, ["w", "x", "y", "z"]);
});

test("C3 — 상한: 고정 후보가 자리를 먼저 쓰고 나머지가 채운다", () => {
  const r = pickCandidates([["a", "b", "c", "d", "e", "f", "g"]], ["p1", "p2"], all, 6);
  assert.deepEqual(r.pinned, ["p1", "p2"]);
  assert.deepEqual(r.others, ["a", "b", "c", "d"]);
});

test("C4 — 쓸 수 없는 지식은 고정이어도 빠진다 · 빈 이름 · 겹친 고정도 걷는다", () => {
  const r = pickCandidates([["gone", "a"]], ["", "pin", "pin", "gone"], (n) => n !== "gone");
  assert.deepEqual(r, { pinned: ["pin"], others: ["a"] });
});

test("C5 — 검색 결과도 고정도 없으면 빈 목록", () => {
  assert.deepEqual(pickCandidates([], [], all), { pinned: [], others: [] });
  assert.deepEqual(pickCandidates([[]], [], all), { pinned: [], others: [] });
});
