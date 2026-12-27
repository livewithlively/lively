// 우리 서버와 주고받는 글의 모양(#6128). 예시 파일은 lvly-cloud 의 시험과 같은 파일이다 — 해시가 다르면 한쪽만 고친 것이다.
//  K1 예시 파일이 그대로다 · K2 예시의 답을 모두 읽는다 · K3 이 배치에 없는 자료 번호를 뺀다(앞글 포함) · K4 모양이 어긋난 글은 저장까지 가지 않는다
//  K5 모르는 물음은 other, 상한을 넘는 물음은 자르거나 거절한다 · K6 규약과 다른 답은 BadReply · K7 빈칸과 엉뚱한 값
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BadReply, itemOf, LIMITS, parseReply, type Reply } from "./contract.js";

const FILE = new URL("../../../../../apps/builtin/distill/fixtures/distill-step.v1.json", import.meta.url);
const raw = readFileSync(FILE), ex = JSON.parse(raw.toString("utf8"));
const own = new Set<number>(ex.request.sources.filter((s: { context: boolean }) => !s.context).map((s: { id: number }) => s.id));
const read = (r: unknown): Reply => parseReply(r, own);
const done = (o: object): Extract<Reply, { next: "done" }> => read({ ...ex.replies.done, items: [], skipped: [], left: [], ...o }) as Extract<Reply, { next: "done" }>;

test("K1 예시 파일은 두 저장소가 같은 것을 쓴다", () => {
  assert.equal(createHash("sha256").update(raw).digest("hex"), "94bd7bd48e4c68112961c06e3669ae2527723f549d1bd1799e77ff5f8870342f");
});
test("K2 예시의 답을 모두 읽는다", () => {
  const ask = read(ex.replies.ask) as Extract<Reply, { next: "ask" }>;
  assert.equal(ask.state, "봉한 글");
  assert.deepEqual(ask.asks.map((a) => a.kind), ["search", "read", "file", "check"]); assert.deepEqual(ask.asks[2], { id: "q3", kind: "file", source: 103 });
  assert.deepEqual(ask.asks[0], { id: "q1", kind: "search", queries: ["배포 멈춤 이미지 내보내기"], limit: 8 });
  assert.deepEqual(ask.asks[3], { id: "q4", kind: "check", items: [{ op: "append", name: "deploy-stall-2310", title: null, body: "덧붙일 글", sources: [102], why: "까닭" }] });
  assert.deepEqual(read(ex.replies.go_on), { next: "ask", state: "봉한 글", asks: [] });
  const d = read(ex.replies.done) as Extract<Reply, { next: "done" }>;
  assert.deepEqual(d.items, ex.replies.done.items);
  assert.deepEqual([d.skipped, d.left, d.missed, d.used], [ex.replies.done.skipped, ex.replies.done.left, ex.replies.done.missed, ex.replies.done.used]);
  assert.deepEqual(read(ex.replies.wait), { next: "wait", reason: "daily", until: "2026-12-24T00:00:00+09:00", message: ex.replies.wait.message });
  assert.deepEqual(read(ex.replies.error), { next: "error", code: "model_refused", fault: "source", message: ex.replies.error.message });
});
test("K2-1 뺀 말은 500자까지 받고, 글이 아니거나 비었으면 칸을 두지 않는다", () => {
  const cite = (dropped: unknown): unknown => (itemOf({ op: "cite", name: "a", sources: [102], dropped }, own) as { dropped?: unknown }).dropped;
  assert.equal(cite("금요일에  배포한다"), "금요일에 배포한다"); assert.equal((cite("가".repeat(700)) as string).length, 500);
  for (const v of [undefined, null, "", "  ", 3, ["x"], { a: 1 }]) assert.ok(!("dropped" in itemOf({ op: "cite", name: "a", sources: [102], dropped: v }, own)!), JSON.stringify(v));
});
test("K2-2 쓰지 못한 내용은 20개, 하나에 200자까지 받고, 이 배치의 자료가 아니거나 내용이 없으면 버린다", () => {
  assert.deepEqual(done({ missed: undefined }).missed, []);
  const [m] = done({ missed: [{ sources: [102, 101, 999], why: "cost", points: [...Array(30)].map(() => "가".repeat(300)) }] }).missed;
  assert.deepEqual([m.sources, m.why, m.points.length, m.points[0].length], [[102], "cost", 20, 200]);
  for (const bad of [{ sources: [999], points: ["x"] }, { sources: [102], points: [] }, { sources: [102], points: ["", 3, null] }, { sources: [102] }, "x", null]) assert.deepEqual(done({ missed: [bad] }).missed, [], JSON.stringify(bad));
});
test("K3 이 배치에 없는 자료와 앞글은 근거가 되지 못한다", () => {
  assert.ok(!own.has(101), "101 은 앞글이다");
  const cite = (sources: unknown): unknown => itemOf({ op: "cite", name: "a", sources }, own);
  assert.deepEqual(cite([102, 999, 101, 102, "103", null, -1]), { op: "cite", name: "a", sources: [102, 103], why: null });
  for (const none of [[101], [999], [], undefined, "102", {}]) assert.equal(cite(none), null);
  assert.deepEqual(done({ skipped: [{ sources: [101], why: "x" }, { sources: [104, 7], why: "잡담" }], left: [{ sources: [], why: "cost" }] }).skipped, [{ sources: [104], why: "잡담" }]);
});
test("K4 모양이 어긋난 글은 빠지고 나머지는 남는다", () => {
  const c = ex.replies.done.items[0], e = ex.replies.done.items[2], S = { sources: [102] };
  const bad = [
    null, "글", [], {}, { ...c, op: "replace" }, { ...c, op: undefined }, { ...c, name: "" }, { ...c, name: "가".repeat(65) }, { ...c, title: " " }, { ...c, body: " \n" }, { ...c, type: null },
    { op: "append", name: "a", body: "", ...S }, { op: "append", name: "a", body: 3, ...S },
    { ...e, edits: [] }, { ...e, edits: [{ old: "", new: "x" }] }, { ...e, edits: [{ old: "a" }] }, { ...e, edits: [{ old: "a", new: "b" }, { old: "c", new: 1 }] },
  ];
  for (const b of bad) assert.equal(itemOf(b, own), null, JSON.stringify(b));
  const r = done({ items: [...bad, c, { ...c, name: "제목 없음", title: "", sources: [102, 999] }] }); assert.deepEqual(r.items.map((i) => i.name), [c.name]);
  assert.equal(r.broken.length, bad.length + 1, "버린 글은 저장하지 못한 글로 남는다"); assert.deepEqual([r.broken.at(-1), r.broken[0]], [{ name: "제목 없음", sources: [102] }, { name: "이름 없는 글", sources: [] }]);
  assert.equal(itemOf({ ...c, name: "가".repeat(64) }, own)?.name.length, 64);
});
test("K4 고칠 글의 빈칸과 줄바꿈은 그대로 둔다", () => {
  const it = itemOf({ op: "edit", name: "a", edits: [{ old: "  앞 빈칸\n", new: "" }], sources: [102] }, own);
  assert.deepEqual(it && "edits" in it && it.edits, [{ old: "  앞 빈칸\n", new: "" }]);
  const body = "\n\n  첫 줄\n끝  \n"; assert.equal((itemOf({ op: "append", name: "a", body, sources: [102] }, own) as { body: string }).body, body);
});
test("K4 만들 글의 상태는 active 와 pending 뿐이다", () => {
  const of = (lifecycle: unknown): unknown => (itemOf({ ...ex.replies.done.items[0], lifecycle }, own) as { lifecycle: string }).lifecycle;
  assert.deepEqual(["pending", "active", "archived", null].map(of), ["pending", "active", "active", "active"]);
});
test("K5 물음", () => {
  const ask = (a: object): unknown => (read({ v: 1, next: "ask", state: null, asks: [{ id: "q", ...a }] }) as Extract<Reply, { next: "ask" }>).asks[0];
  assert.deepEqual(ask({ kind: "dream" }), { id: "q", kind: "other" });
  for (const source of [101, 999, undefined, "x"]) assert.deepEqual(ask({ kind: "file", source }), { id: "q", kind: "file", source: null }, "앞글과 남의 자료의 파일은 주지 않는다");
  assert.deepEqual(ask({ kind: "search", queries: ["a", "", " b ", 3, "c", "d", "e", "f"], limit: 99 }), { id: "q", kind: "search", queries: ["a", "b", "c", "d", "e"], limit: LIMITS.hits });
  for (const [limit, want] of [[undefined, 8], [0, 8], [-3, 8], [1, 1], [2.9, 2], ["5", 8]]) assert.equal((ask({ kind: "search", queries: ["a"], limit }) as { limit: number }).limit, want);
  assert.equal(((ask({ kind: "search", queries: ["가".repeat(400)] }) as { queries: string[] }).queries[0]).length, 300);
  assert.deepEqual(ask({ kind: "read", names: ["a", "a", "", "b", ..."cdefghij"] }), { id: "q", kind: "read", names: [..."abcdefgh"] });
  assert.deepEqual(ask({ kind: "check", items: [{ op: "cite", name: "a", sources: [102] }, { op: "?" }] }), { id: "q", kind: "check", items: [{ op: "cite", name: "a", sources: [102], why: null }, null] });
  const many = (n: number): object => ({ v: 1, next: "ask", state: null, asks: Array.from({ length: n }, (_, i) => ({ id: `q${i}`, kind: "read", names: ["a"] })) });
  assert.equal((read(many(LIMITS.asks)) as { asks: unknown[] }).asks.length, LIMITS.asks);
  assert.throws(() => read(many(LIMITS.asks + 1)), BadReply);
  assert.throws(() => read({ v: 1, next: "ask", state: "x".repeat(LIMITS.stateChars + 1), asks: [] }), BadReply);
  assert.throws(() => read({ v: 1, next: "ask", state: null, asks: [{ kind: "read", names: ["a"] }] }), BadReply);
});
test("K6 규약과 다른 답", () => {
  for (const r of [null, "", [], {}, { next: "done" }, { v: 2, next: "done" }, { v: 1 }, { v: 1, next: "later" }]) assert.throws(() => read(r), BadReply, JSON.stringify(r));
});
test("K7 빠진 칸은 안전한 쪽으로 읽는다", () => {
  assert.deepEqual(read({ v: 1, next: "done" }), { next: "done", items: [], broken: [], skipped: [], left: [], missed: [], used: { read_units: 0, items: 0, credits: 0 } });
  assert.deepEqual(done({ used: { credits: -5, read_units: "7", items: NaN } }).used, { read_units: 0, items: 0, credits: 0 });
  assert.equal((read({ v: 1, next: "error", message: "?" }) as { fault: string }).fault, "service", "누구 탓인지 모르면 자료 탓으로 세지 않는다");
  assert.deepEqual(read({ v: 1, next: "wait" }), { next: "wait", reason: "off", until: null, message: "지금은 증류를 쉽니다" });
});
