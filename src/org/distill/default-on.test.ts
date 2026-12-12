// 기본 증류기 켜기(#5999) — 순수 판정. 사양: 아직 없을 때만 켠 채로 만든다 · 이미 있으면(꺼져 있어도) 건드리지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import { defaultOnOpts } from "./default-on.js";

test("D1 증류기가 아직 없으면 켠 채로 만든다", () => {
  assert.deepEqual(defaultOnOpts(null), { enable: true, requester: "" });
  assert.deepEqual(defaultOnOpts(undefined), { enable: true, requester: "" });
});
test("D2 이미 있으면 건드리지 않는다 — 사람이 꺼 둔 증류기를 수집을 켤 때마다 되살리지 않는다", () => {
  assert.deepEqual(defaultOnOpts({ key: "issue-threads", enabled: false }), {});
  assert.deepEqual(defaultOnOpts({ key: "issue-threads", enabled: true }), {});
});
