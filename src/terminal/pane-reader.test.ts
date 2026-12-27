import assert from "node:assert/strict";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { createPaneReader } from "./phase.js";

const alice = { id: "a", slug: "one" };
const bob = { id: "b", slug: "two" };
let at = 0;
let active = 0, peak = 0;
const calls: string[] = [];
const reader = createPaneReader(async id => {
  const tenant = currentTenant()?.id;
  calls.push(tenant + "/" + id);
  peak = Math.max(peak, ++active);
  await new Promise<void>(resolve => setImmediate(resolve));
  active--;
  if (id === "fail") throw new Error("gone");
  return tenant === "a" ? "Enter to select" : "? for shortcuts";
}, 8, () => at);

const list = () => Promise.all(Array.from({ length: 40 }, (_, i) => reader.read("id" + i)));
const burst = withTenant(alice, () => Promise.all(Array.from({ length: 10 }, list)));
// 다른 작업공간은 같은 id 로도 자기 화면을 읽는다. 슬롯을 반납한 쪽의 컨텍스트가 새면 안 된다.
const other = withTenant(bob, () => reader.read("id0"));
assert.ok((await burst).flat().every(v => v.waiting));
assert.equal((await other).waiting, false);
assert.equal(peak, 8);
assert.equal(calls.length, 41);
assert.equal(calls.at(-1), "b/id0");
assert.deepEqual(reader.takeStats(), { running: 0, queued: 0, peakQueue: 33, started: 41, joined: 360, failed: 0 });
await withTenant(alice, async () => {
  at = 2499;
  assert.equal((await reader.read("id0")).waiting, true);
  assert.equal(calls.length, 41);
  await reader.read("id0", null, "new");
  assert.equal(calls.length, 42);
  at = 2500;
  await reader.read("id0");
  assert.equal(calls.length, 43);
  assert.deepEqual(await reader.read("fail"), { waiting: false, run: null, answered: false });
  at += 2500;
  await reader.read("fail");
  assert.equal(reader.takeStats().failed, 2);
});
assert.equal(reader.takeStats().running, 0);
console.log("pane-reader: ok");
