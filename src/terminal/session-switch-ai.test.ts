// 같은 세션 안에서 AI 바꾸기(#6520) — 순서(옮겨 둔 뒤 멈춘다)와 실패했을 때 세션이 원래대로인가.
import { strict as assert } from "node:assert";
import test from "node:test";
import { canSwitchInPlace, prepareSwitch, readConvertItems, switchFlags, type SwitchIo } from "./session-switch-ai.js";
import type { ForkSource } from "./session-fork-copy.js";

const line = (role: string, text: string): string => JSON.stringify({ type: "response_item", timestamp: "2026-12-24T01:00:00Z", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } }) + "\n";
const src = (text: string): ForkSource => { const b = Buffer.from(text); return { size: b.length, read: async (a, z) => b.subarray(a, z) }; };
const o = { from: "codex", to: "claude", cwd: "/w", labelOf: (h: string) => h };

function world(first: string, afterStop = first, over: Partial<SwitchIo> = {}) {
  const log: string[] = [], files = new Map<string, string>();
  let text = first;
  const io: SwitchIo = {
    open: async () => ({ src: src(text), file: "/src.jsonl", remote: false, close: async () => {} }),
    put: async (body, id) => { log.push("put"); files.set(id, body.toString()); return { file: `/dst/${id}`, undo: async () => { log.push("undo"); files.delete(id); } }; },
    stop: async () => { log.push("stop"); text = afterStop; },
    ...over,
  };
  return { io, log, files };
}

test("S1 ★기록을 먼저 두고 나서 멈춘다", async () => {
  const w = world(line("user", "안녕") + line("assistant", "네"));
  const r = await prepareSwitch(w.io, o);
  assert.deepEqual(w.log, ["put", "stop"]);
  assert.equal(r.file, `/dst/${r.convId}`);
  assert.match(w.files.get(r.convId)!, /안녕/);
});

test("S2 ★멈추는 사이 마지막 답이 적혔으면 다시 옮기고, 먼저 만든 사본은 치운다", async () => {
  const a = line("user", "안녕");
  const w = world(a, a + line("assistant", "마지막 답"));
  const r = await prepareSwitch(w.io, o);
  assert.deepEqual(w.log, ["put", "stop", "put", "undo"]);
  assert.deepEqual([...w.files.keys()], [r.convId]);
  assert.match(w.files.get(r.convId)!, /마지막 답/);
});

test("S3 ★옮길 대화가 없거나 둘 수 없으면 멈추지 않는다 — 세션은 돌던 그대로다", async () => {
  const empty = world(JSON.stringify({ type: "session_meta", payload: {} }) + "\n");
  await assert.rejects(prepareSwitch(empty.io, o), /옮길 대화가 없습니다/);
  assert.deepEqual(empty.log, []);
  const full = world(line("user", "안녕"), undefined, { put: async () => { throw new Error("디스크가 찼습니다"); } });
  await assert.rejects(prepareSwitch(full.io, o), /디스크가 찼습니다/);
  assert.deepEqual(full.log, []);
});

test("S4 멈추지 못하면 만들어 둔 사본을 치우고 던진다", async () => {
  const w = world(line("user", "안녕"), undefined, { stop: async () => { throw new Error("못 멈춤"); } });
  await assert.rejects(prepareSwitch(w.io, o), /못 멈춤/);
  assert.deepEqual(w.log, ["put", "undo"]);
});

test("S5 ★덩어리 경계 — 4MB 를 넘는 기록도 줄이 안 깨지고 다 읽힌다 · 줄바꿈 없이 끝난 마지막 줄도", async () => {
  const text = Array.from({ length: 1200 }, (_, i) => line("user", `말${i} ` + "한".repeat(2500))).join("").trimEnd();
  assert.ok(Buffer.byteLength(text) > 2 * 4 * 1024 * 1024);
  const { items, skipped } = await readConvertItems(src(text), "codex");
  assert.deepEqual(items.map((x) => (x as { text: string }).text.split(" ")[0]), Array.from({ length: 1200 }, (_, i) => `말${i}`));
  assert.equal(skipped, 0);
});

test("S6 다른 컴퓨터의 큰 기록 — 뒤쪽만 읽고 건너뛴 양을 말한다", async () => {
  const text = Array.from({ length: 100 }, (_, i) => line("user", `말${i}`)).join("");
  const max = 1000, { items, skipped } = await readConvertItems(src(text), "codex", max);
  assert.equal(skipped, Buffer.byteLength(text) - max);
  assert.equal((items.at(-1) as { text: string }).text, "말99");
  assert.ok(items.length > 0 && items.length < 10);
});

test("S7 같은 세션 안에서 바꾸는 짝 — claude 와 codex 사이만", () => {
  assert.equal(canSwitchInPlace("claude", "codex"), true);
  assert.equal(canSwitchInPlace("codex", "claude"), true);
  for (const [a, b] of [["claude", "claude"], ["claude", "grok"], ["shell", "claude"], ["codex", ""]]) assert.equal(canSwitchInPlace(a, b), false, `${a}→${b}`);
});

test("S8 ★승인 방식은 따라가고 모델은 옮겨 간 AI 의 마지막 값이다", () => {
  assert.deepEqual(switchFlags({ "--model": "opus", "@auto_mode": "0" }, { "--model": "gpt-5", effort: "" }), { "--model": "gpt-5", "@auto_mode": "0" });
  assert.deepEqual(switchFlags({ "--model": "opus", "@auto_mode": "1" }, undefined), { "@auto_mode": "1" });
  assert.deepEqual(switchFlags({ "--model": "opus" }, undefined), {}, "원래 AI 의 모델 이름은 넘기지 않는다");
});
