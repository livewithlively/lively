// 걸음을 주고받는 길(#6128) — 가짜 서버와 가짜 시계로 잰다.
//  T1 물음에 답하며 끝까지 · T2 빈 물음은 이어 간다 · T3 끊기면 같은 걸음을 10·30·90초 쉬고 다시, 네 번째도 안 되면 down · T4 5xx 와 모양이 다른 답도 같다
//  T5 429·409 는 기다렸다 다시, 합쳐 10분을 넘으면 down · T6 403·404·계정 서버 없음은 쉰다 · T7 413 은 나눈다 · T8 400 과 자료 탓은 bad
//  T9 서비스 탓은 다시 보낸다 · T10 bad_state 는 처음부터 한 번만 · T11 wait · T12 끊긴 배치를 잇는다 · T13 걸음 수와 시간의 상한 · T14 멈추라는 신호
import assert from "node:assert/strict";
import test from "node:test";
import type { AccountReply } from "../../../../../src/capabilities/delivery/account-call.js";
import { LIMITS, type Answer, type Ask, type BatchOut } from "./contract.js";
import { talk, type End, type Kept, type TalkDeps } from "./talk.js";

const batch = { run: "d1", purpose: "save", duty: {}, workspace: {}, known: [], sources: [{ id: 1, context: true }, { id: 2, context: false }] } as unknown as BatchOut;
const ok = (body: object): AccountReply => ({ status: 200, body: { v: 1, ...body } });
const ask = (state: string, ...ids: string[]): AccountReply => ok({ next: "ask", state, asks: ids.map((id) => ({ id, kind: "read", names: ["a"] })) });
const fin = ok({ next: "done", items: [{ op: "cite", name: "a", sources: [1, 2] }], skipped: [], left: [], used: { read_units: 1, items: 0, credits: 0 } });
const err = (code: string, fault: string): AccountReply => ok({ next: "error", code, fault, message: `${code} 까닭` });
type Turn = AccountReply | null | Error | ((d: { stop: AbortController }) => AccountReply | null | Error);

/** 정해 둔 답을 차례로 준다. 다 쓰면 마지막 답을 되풀이한다. */
async function play(turns: Turn[], from: Kept | null = null, o: { onSleep?: (stop: AbortController, n: number) => void; stepTakes?: number; keepFails?: Error } = {}) {
  const sent: Array<{ step: number; state: string | null; answers: Answer[] }> = [], slept: number[] = [], kept: number[] = [], asked: Ask[][] = [];
  let clock = 0, i = 0; const stop = new AbortController();
  const d: TalkDeps = {
    send: async (b) => {
      assert.equal(b.run, "d1"); assert.equal(b.v, 1); assert.equal(b.sources.length, 2, "걸음마다 모든 칸을 다시 보낸다");
      sent.push({ step: b.step, state: b.state, answers: b.answers }); clock += o.stepTakes ?? 0;
      const t = turns[Math.min(i++, turns.length - 1)], r = typeof t === "function" ? t({ stop }) : t;
      if (r instanceof Error) throw r; return r;
    },
    answer: async (asks) => { asked.push(asks); return asks.map((a) => ({ id: a.id, unsupported: true })); },
    keep: async (k) => { if (o.keepFails) throw o.keepFails; kept.push(k.step); },
    sleep: async (ms) => { slept.push(ms); clock += ms; o.onSleep?.(stop, slept.length); if (stop.signal.aborted) throw stop.signal.reason; },
    signal: stop.signal, now: () => clock,
  };
  let end: End | null = null, threw: unknown = null;
  try { end = await talk(batch, from, d); } catch (e) { threw = e; }
  return { end, threw, sent, slept, kept, asked, steps: sent.map((s) => s.step) };
}
const cut = new Error("끊김");

test("T1 물음에 답하며 끝까지 간다", async () => {
  const r = await play([ask("s1", "q1", "q2"), ask("s2", "q3"), fin]);
  assert.deepEqual(r.sent, [{ step: 1, state: null, answers: [] }, { step: 2, state: "s1", answers: [{ id: "q1", unsupported: true }, { id: "q2", unsupported: true }] }, { step: 3, state: "s2", answers: [{ id: "q3", unsupported: true }] }]);
  assert.deepEqual(r.kept, [1, 2, 3]); assert.deepEqual(r.slept, []);
  assert.equal(r.end?.end, "done"); assert.deepEqual(r.end?.end === "done" && r.end.reply.items[0].sources, [2], "앞글은 근거에서 빠진다");
});
test("T2 빈 물음은 이어 가자는 뜻이다", async () => { const r = await play([ask("s1"), fin]); assert.deepEqual(r.sent[1], { step: 2, state: "s1", answers: [] }); assert.equal(r.end?.end, "done"); });
test("T3 끊기면 같은 걸음을 다시 보낸다", async () => {
  const r = await play([cut, cut, cut, ask("s1"), cut, fin]);
  assert.deepEqual(r.steps, [1, 1, 1, 1, 2, 2]); assert.deepEqual(r.slept, [10_000, 30_000, 90_000, 10_000], "쉬는 시간은 걸음마다 다시 센다"); assert.equal(r.end?.end, "done");
  const dead = await play([cut]); assert.deepEqual(dead.steps, [1, 1, 1, 1]); assert.deepEqual(dead.end, { end: "down", message: "끊김" }); assert.deepEqual(dead.kept, []);
});
test("T4 5xx 와 규약에 없는 답도 서비스 탓이다", async () => {
  for (const t of [{ status: 502, body: null }, { status: 500, body: {} }, { status: 418, body: {} }, { status: 200, body: {} }, { status: 200, body: { v: 2, next: "done" } }]) {
    const r = await play([t]); assert.equal(r.end?.end, "down", JSON.stringify(t)); assert.equal(r.sent.length, 4);
    assert.equal((await play([t, fin])).end?.end, "done");
  }
});
test("T5 바쁘다는 답은 다시 보낼 횟수를 쓰지 않는다", async () => {
  const busy = (ms?: unknown): AccountReply => ({ status: 429, body: ms === undefined ? null : { retry_after_ms: ms } });
  const r = await play([busy(1_500), { status: 409, body: null }, busy(5), busy(10 * 60_000), busy("x"), cut, fin]);
  assert.deepEqual(r.slept, [1_500, 5_000, 1_000, 60_000, 5_000, 10_000]); assert.deepEqual(new Set(r.steps), new Set([1])); assert.equal(r.end?.end, "done");
  const long = await play([busy(60_000)]); assert.equal(long.end?.end, "down"); assert.equal(long.slept.length, 10, "합쳐 10분까지 기다린다");
});
test("T6 쓸 수 없는 곳이면 쉰다", async () => {
  for (const t of [null, { status: 403, body: null }, { status: 404, body: {} }]) { const r = await play([t]); assert.deepEqual([r.end?.end, r.end?.end === "rest" && r.end.reason, r.sent.length], ["rest", "off", 1]); }
});
test("T7 · T8 크기와 자료 탓은 다시 보내지 않는다", async () => {
  assert.deepEqual((await play([{ status: 413, body: null }])).end, { end: "too_big" });
  const r = await play([ask("s1"), { status: 400, body: { error: "모양" } }]); assert.equal(r.end?.end, "bad"); assert.equal(r.sent.length, 2);
  assert.deepEqual((await play([err("model_refused", "source")])).end, { end: "bad", message: "model_refused 까닭" });
});
test("T9 서비스 탓은 다시 보낸다", async () => {
  const r = await play([err("model_busy", "service"), fin]); assert.deepEqual(r.steps, [1, 1]); assert.equal(r.end?.end, "done");
  assert.deepEqual((await play([err("model_busy", "service")])).end, { end: "down", message: "model_busy 까닭" });
});
test("T10 앞 걸음을 잃었으면 처음부터 한 번만 다시 한다", async () => {
  const r = await play([ask("s1", "q1"), err("bad_state", "service"), ask("n1"), fin]);
  assert.deepEqual(r.sent.map((s) => [s.step, s.state]), [[1, null], [2, "s1"], [1, null], [2, "n1"]]); assert.equal(r.end?.end, "done"); assert.deepEqual(r.slept, []);
  const twice = await play([ask("s1"), err("bad_state", "service"), ask("s2"), err("bad_state", "service")]); assert.equal(twice.end?.end, "down"); assert.equal(twice.sent.length, 4);
});
test("T11 쉬라는 답", async () => {
  assert.deepEqual((await play([ok({ next: "wait", reason: "share", until: "2026-12-28T00:00:00+09:00", message: "다 썼습니다" })])).end, { end: "rest", reason: "share", until: "2026-12-28T00:00:00+09:00", message: "다 썼습니다" });
});
test("T12 끊긴 배치를 잇는다", async () => {
  const first = await play([ask("s1", "q1"), fin]), kept = (reply: unknown, step: number): Kept => ({ step, reply } as Kept);
  const mid = await play([fin], kept({ next: "ask", state: "s4", asks: [{ id: "q9", kind: "read", names: ["a"] }] }, 4));
  assert.deepEqual(mid.sent, [{ step: 5, state: "s4", answers: [{ id: "q9", unsupported: true }] }]); assert.deepEqual(mid.kept, [5]);
  assert.ok(first.end?.end === "done"); const end = await play([cut], kept(first.end.reply, 7)); assert.equal(end.end?.end, "done"); assert.equal(end.sent.length, 0, "받아 둔 결과가 있으면 묻지 않는다");
});
test("T13 걸음과 시간의 상한", async () => {
  const r = await play([ask("s")]); assert.equal(r.end?.end, "down"); assert.equal(r.sent.length, LIMITS.steps); assert.equal(r.steps.at(-1), LIMITS.steps);
  const slow = await play([ask("s")], null, { stepTakes: LIMITS.runMs / 4 }); assert.equal(slow.end?.end, "down"); assert.equal(slow.sent.length, 5);
});
test("T14 내 것이 아니게 되면 멈춘다", async () => {
  const gone = new Error("내 것이 아니다");
  const inSend = await play([({ stop }) => { stop.abort(gone); return cut; }, fin]); assert.equal(inSend.threw, gone); assert.equal(inSend.sent.length, 1);
  const last = await play([cut, cut, cut, ({ stop }) => { stop.abort(gone); return cut; }]); assert.equal(last.threw, gone, "마지막 시도에서 멈춰도 실패로 끝내지 않는다");
  const inSleep = await play([cut, fin], null, { onSleep: (s) => s.abort(gone) }); assert.equal(inSleep.threw, gone); assert.equal(inSleep.sent.length, 1);
  const inKeep = await play([ask("s"), fin], null, { keepFails: gone }); assert.equal(inKeep.threw, gone); assert.equal(inKeep.sent.length, 1);
});
