// 일을 하다 끊긴 위탁의 기록 읽기(#6830) — 대화의 번호와, 하네스가 판을 실패로 끝내며 한 말. 틀리면: 다른 일로 끝난 판을 계정 탓으로 읽어 이미 한 일을 되풀이하거나, 기록에서 나온 글이 그대로 명령이 된다.
import test from "node:test";
import assert from "node:assert/strict";
import { readTrace, streamEnds, TAIL_CHUNK, type TailResult } from "./tasks.js";

const ID = "0199f0e1-aaaa-7bbb-8ccc-000000000001", lines = (...x: unknown[]): string => x.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join("\n") + "\n";
const read = (text: string, harness = "codex"): ReturnType<typeof readTrace> => readTrace({ head: text, tail: text }, harness);
/** 진짜 tailTask 의 규칙 — 한 번에 TAIL_CHUNK 까지, 파일보다 뒤를 물으면 끝의 자리를 준다. 글자의 가운데에서는 자르지 않는다. */
const file = (text: string): { read: (from: number) => Promise<TailResult>; asked: number[] } => {
  const b = Buffer.from(text), asked: number[] = [];
  return { asked, read: async (from) => { asked.push(from); const at = Math.min(from, b.length); let end = Math.min(b.length, at + TAIL_CHUNK); while (end < b.length && (b[end]! & 0xc0) === 0x80) end--; return { chunk: b.subarray(at, end).toString("utf8"), next: end, done: end >= b.length, exit: 1 }; } };
};

test("T1 ★ Codex — 대화 번호는 thread.started, 끝낸 말은 마지막 turn.failed", () => {
  assert.deepEqual(read(lines({ type: "thread.started", thread_id: ID }, { type: "turn.failed", error: { message: "첫 번째" } }, { type: "turn.failed", error: { message: " 401 Unauthorized " } })), { conversation: ID, stop: "401 Unauthorized" });
});
test("T2 ★ Codex 의 error 줄과 AI 의 말은 끝낸 말이 아니다 — 스스로 되살아난 끊김도 error 로 적힌다", () => {
  assert.equal(read(lines({ type: "error", message: "401 Unauthorized" }, { type: "item.completed", item: { type: "agent_message", text: "401 Unauthorized" } })).stop, "");
});
test("T3 ★ Claude — 끝낸 말은 result 줄이다. 실패로 끝내지 않았다고 적혀 있으면 AI 의 말이다", () => {
  const init = { type: "system", subtype: "init", session_id: ID };
  assert.deepEqual(read(lines(init, { type: "result", is_error: true, result: "You've hit your limit" }), "claude"), { conversation: ID, stop: "You've hit your limit" });
  assert.equal(read(lines(init, { type: "result", result: "Failed to authenticate" }), "claude").stop, "Failed to authenticate", "표시가 없는 옛 판");
  assert.equal(read(lines(init, { type: "result", is_error: false, result: "401 을 고쳤다" }), "claude").stop, "");
  assert.equal(read(lines(init, { type: "result", is_error: true, subtype: "error_max_turns" }), "claude").stop, "", "말이 없다");
});
test("T4 ★ 번호로 쓸 수 없는 글은 버린다 — 그대로 명령에 들어간다", () => {
  for (const id of ["$(touch /tmp/x)", "a b", "../../etc/passwd", "`id`", "short", "x".repeat(65), "", 7, null, "-rf-aaaaaaaa"]) assert.equal(read(lines({ type: "thread.started", thread_id: id })).conversation, null, String(id));
  assert.equal(read(lines({ type: "thread.started", thread_id: "bad id" }, { type: "thread.started", thread_id: ID })).conversation, ID, "쓸 수 있는 첫 번호");
});
test("T5 깨진 줄 · 빈 기록 · 이어 갈 수 없는 하네스는 비운다", () => {
  assert.deepEqual(read("{\"type\":\"thread.sta\nnot json\n\n"), { conversation: null, stop: "" }); assert.deepEqual(read(""), { conversation: null, stop: "" });
  for (const h of ["grok", "antigravity", "action", "없는것"]) assert.deepEqual(read(lines({ type: "thread.started", thread_id: ID, session_id: ID }, { type: "result", is_error: true, result: "x" }), h), { conversation: null, stop: "" }, h);
});
test("T6 끝낸 말은 천 자까지만 싣는다", () => { assert.equal(read(lines({ type: "turn.failed", error: { message: "가".repeat(3000) } })).stop.length, 1000); });

test("S1 한 번에 다 읽히면 한 번만 묻는다", async () => {
  for (const n of [0, 1, TAIL_CHUNK - 5]) { const f = file("x".repeat(n)); assert.deepEqual(await streamEnds(f.read), { head: "x".repeat(n), tail: "x".repeat(n) }); assert.deepEqual(f.asked, [0], String(n)); }
});
test("S2 ★ 한 번에 읽는 양과 같거나 조금 긴 기록도 끝까지 읽는다", async () => {
  for (const n of [TAIL_CHUNK - 4, TAIL_CHUNK, TAIL_CHUNK + 1, TAIL_CHUNK + 10]) { const text = "x".repeat(n - 1) + "끝", f = file(text), { head, tail } = await streamEnds(f.read); assert.ok(tail.endsWith("끝"), String(n)); assert.ok(head.startsWith("x")); assert.ok(f.asked.length <= 3); }
});
test("S3 ★ 긴 기록은 앞과 뒤만 읽는다 — 세 번 묻고, 뒤에서 얼마만 받는다", async () => {
  const text = `앞\n${"중간 줄\n".repeat(400_000)}맨 끝`, f = file(text), { head, tail } = await streamEnds(f.read, 1000);
  assert.ok(Buffer.byteLength(text) > 4 * TAIL_CHUNK); assert.ok(head.startsWith("앞\n")); assert.ok(tail.endsWith("맨 끝")); assert.ok(Buffer.byteLength(tail) <= 1010); assert.equal(f.asked.length, 3);
});
test("S4 읽다 실패하면 던진다 — 부르는 쪽이 «읽지 못했다»로 다룬다", async () => { await assert.rejects(streamEnds(async () => { throw new Error("노드 없음"); })); });
