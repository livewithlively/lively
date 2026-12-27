// 같은 세션 안에서 AI 바꾸기(#6520) — 순서(옮겨 둔 뒤 멈춘다)와 실패했을 때 세션이 원래대로인가.
import { strict as assert } from "node:assert";
import test from "node:test";
import { canSwitchInPlace, prepareSwitch, readConvertItems, switchFlags, switchRefusal, usableModel, type SwitchFacts, type SwitchIo } from "./session-switch-ai.js";
import { HARNESSES } from "./catalog.js";
import type { ForkSource } from "./session-fork-copy.js";

const line = (role: string, text: string): string => JSON.stringify({ type: "response_item", timestamp: "2026-12-24T01:00:00Z", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } }) + "\n";
const src = (text: string): ForkSource => { const b = Buffer.from(text); return { size: b.length, read: async (a, z) => b.subarray(a, z) }; };
const o = { from: "codex", to: "claude", cwd: "/w", labelOf: (h: string) => h, settleMs: 0 };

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

test("S8b ★마지막에 쓴 모델을 이 컴퓨터가 받지 않으면 그 AI 의 기본값으로 연다", () => {
  const codex = HARNESSES.find((h) => h.key === "codex")!;
  const inCatalog = codex.flags.find((f) => f.name === "--model")!.choices!.filter(Boolean)[0]!;
  const newer = { "--model": "gpt-99-new", "--effort": "high" }, menu = { models: ["gpt-99-new"], efforts: { "gpt-99-new": ["low", "medium"] } };
  assert.deepEqual(usableModel(newer, codex, null), {}, "목록을 모르면 카탈로그로 본다 — 없는 모델은 넘기지 않는다");
  assert.deepEqual(usableModel(newer, codex, { models: [inCatalog], efforts: {} }), {}, "그 컴퓨터의 목록에도 없다");
  assert.deepEqual(usableModel(newer, codex, menu), { "--model": "gpt-99-new" }, "모델은 알지만 그 강도는 받지 않는다");
  assert.deepEqual(usableModel({ ...newer, "--effort": "low" }, codex, menu), { "--model": "gpt-99-new", "--effort": "low" });
  assert.deepEqual(usableModel({ "--model": inCatalog, "--effort": "medium" }, codex, null), { "--model": inCatalog, "--effort": "medium" });
  assert.deepEqual(usableModel({ "--model": "", "--effort": "high" }, codex, null), { "--effort": "high" }, "모델을 안 고르고 강도만 쓴 사람");
  for (const none of [undefined, {}]) assert.deepEqual(usableModel(none, codex, null), {});
});

test("S9 ★못 바꾸는 까닭은 멈추기 전에 다 잰다", () => {
  const ok: SwitchFacts = { from: "codex", to: "claude", labelOf: (h) => h, mine: true, superseded: false, moving: false, hasConv: true, noRoot: false };
  const node = { online: true, harnesses: ["claude", "codex"], canRead: true, canPlace: true };
  assert.equal(switchRefusal(ok), null);
  assert.equal(switchRefusal({ ...ok, node }), null);
  assert.equal(switchRefusal({ ...ok, node: { ...node, harnesses: null } }), null, "그 컴퓨터가 목록을 안 알려 줬으면 막지 않는다");
  for (const [why, f, status, say] of [
    ["남의 세션", { mine: false }, 403, /본인/],
    ["이미 이어진 세션", { superseded: true }, 409, /이어졌습니다/],
    ["다른 창에서 이미 바꿨다", { to: "codex" }, 409, /이미 codex로/],
    ["형식을 모르는 AI", { to: "cursor" }, 400, /같은 세션 안에서/],
    ["컴퓨터를 옮기는 중", { moving: true }, 409, /컴퓨터를 바꾸고/],
    ["★되살릴 폴더를 모르는 세션 — 멈추면 다시 못 연다", { noRoot: true }, 409, /직접 만들어진/],
    ["그 컴퓨터가 꺼졌다", { node: { ...node, online: false } }, 409, /연결돼 있지/],
    ["그 컴퓨터에 그 AI 가 없다", { node: { ...node, harnesses: ["codex"] } }, 409, /설치돼 있지/],
    ["★멈춘 뒤의 기록을 못 읽는 옛 프로그램", { node: { ...node, canRead: false } }, 409, /아직 이 기능을/],
    ["기록을 둘 줄 모르는 옛 프로그램", { node: { ...node, canPlace: false } }, 409, /아직 이 기능을/],
    ["대화가 아직 없다", { hasConv: false }, 409, /대화 번호/],
  ] as const) {
    const no = switchRefusal({ ...ok, ...f } as SwitchFacts);
    assert.equal(no?.status, status, why); assert.match(no!.message, say, why);
  }
});

test("S10 ★멈춘 AI 가 늦게 적은 마지막 답도 옮긴다", async () => {
  const first = line("user", "안녕"), full = first + line("assistant", "늦게 적힌 답");
  let reads = 0;
  const w = world(first, first, {});
  const open = w.io.open;
  w.io.open = async () => { reads++; const s = await open(); return reads >= 3 ? { ...s, src: src(full) } : s; };   // 1 = 처음 변환 · 2 = 멈춘 직후 · 3 = 조금 뒤
  const r = await prepareSwitch(w.io, o);
  assert.match(w.files.get(r.convId)!, /늦게 적힌 답/);
  assert.equal(w.files.size, 1, "먼저 만든 사본은 치웠다");
});

test("S11 ★말을 빼지 않고 다 담았을 때만 whole", async () => {
  assert.equal((await prepareSwitch(world(line("user", "안녕") + line("assistant", "네")).io, o)).whole, true);
  const long = Array.from({ length: 400 }, (_, i) => line("user", `${i} ${"가".repeat(3000)}`) + line("assistant", `${i} ${"나".repeat(3000)}`)).join("");
  const r = await prepareSwitch(world(long).io, o);
  assert.ok(r.converted.report.saysDropped > 0);
  assert.equal(r.whole, false, "뺀 말이 있으면 화면이 옛 대화도 이어 보여야 한다");
});

test("S12 두 번째로 바꿀 때는 맨 처음 원본의 자리도 알려 준다", async () => {
  const w = world(line("user", "안녕") + line("assistant", "네"));
  const r = await prepareSwitch(w.io, { ...o, earlierFiles: ["/first.jsonl"] });
  assert.match(w.files.get(r.convId)!, /\/src\.jsonl/); assert.match(w.files.get(r.convId)!, /\/first\.jsonl/);
});
