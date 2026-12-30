import assert from "node:assert/strict";
import test from "node:test";
import { BuildSlots } from "./app-server-build-slots.js";

test("이미 지난 빌드는 빈 자리가 있어도 시작하지 않는다", async () => {
  const slots = new BuildSlots();
  await assert.rejects(slots.take(1, Date.now() - 1), /기한/);
  (await slots.take(1))();
});

test("대기 중 취소와 기한 초과가 뒤의 빌드를 막지 않는다", async () => {
  const slots = new BuildSlots();
  const release = await slots.take(1);
  const abort = new AbortController();
  const cancelled = slots.take(1, undefined, abort.signal);
  const expired = slots.take(1, Date.now() + 10);
  const next = slots.take(1);
  abort.abort();
  await assert.rejects(cancelled, /취소/);
  await assert.rejects(expired, /기한/);
  release();
  const releaseNext = await next;
  release();
  await assert.rejects(slots.take(1, Date.now() + 10), /기한/);
  releaseNext();
  (await slots.take(1))();
});

test("같은 한도를 쓰는 빌드는 기다린 순서대로 실행한다", async () => {
  const slots = new BuildSlots();
  const first = await slots.take(2), second = await slots.take(2);
  const ready: number[] = [];
  const more = [3, 4, 5].map((n) => slots.take(2).then((release) => { ready.push(n); return release; }));
  first();
  const third = await more[0];
  assert.deepEqual(ready, [3]);
  third();
  second();
  (await more[1])();
  (await more[2])();
  assert.deepEqual(ready, [3, 4, 5]);
});
