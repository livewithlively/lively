// 세션 사건 버스 계약 (#2439 · #3699) — 구독 · 해지 · 한 화면의 오류가 다른 화면을 멈추지 않는다 · 세션끼리 섞이지 않는다.
import assert from "node:assert/strict";
import test from "node:test";
import { emitSessionEvent, onSessionEvent, sessionListenerCount } from "./runtime-bus.js";
import type { SessionEvent } from "./session-event.js";

const grew = (size: number): SessionEvent => ({ t: "transcript.grew", size });

test("구독자가 사건을 받고, 해지하면 안 받는다", () => {
  const got: SessionEvent[] = [];
  const off = onSessionEvent("s1", (e) => got.push(e));
  emitSessionEvent("s1", grew(1));
  off();
  emitSessionEvent("s1", grew(2));
  assert.deepEqual(got, [grew(1)]);
});

test("★ 구독자가 던져도 다른 구독자에게 계속 간다 — 탭 하나의 버그가 남의 화면을 멈추지 않는다", () => {
  const got: string[] = [];
  const offs = [onSessionEvent("s2", () => { throw new Error("이 탭이 터졌다"); }), onSessionEvent("s2", (e) => got.push(e.t))];
  emitSessionEvent("s2", grew(1));
  assert.deepEqual(got, ["transcript.grew"]);
  for (const off of offs) off();
});

test("세션끼리 새지 않는다 · 아무도 안 듣는 세션에 흘려도 던지지 않는다", () => {
  const got: SessionEvent[] = [];
  const off = onSessionEvent("x", (e) => got.push(e));
  emitSessionEvent("y", grew(1));
  assert.deepEqual(got, []);
  off();
});

test("듣는 쪽 수 — 붙으면 늘고, 떠나면 줄고, 두 번 해지해도 음수가 아니다", () => {
  assert.equal(sessionListenerCount("n"), 0);
  const a = onSessionEvent("n", () => {}), b = onSessionEvent("n", () => {});
  assert.equal(sessionListenerCount("n"), 2);
  a(); a();
  assert.equal(sessionListenerCount("n"), 1);
  b();
  assert.equal(sessionListenerCount("n"), 0);
});
