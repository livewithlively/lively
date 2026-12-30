import { test } from "node:test";
import { strict as assert } from "node:assert";
import { choosePurpose, defaultGuide, guideFor, joinGuide, applyGuidePatch, parseGuidePatch, PURPOSES } from "./guidance.js";

test("기존 웍스에 새 문구를 소급하지 않는다. 새 웍스는 공통 안내와 목적별 짧은 안내 하나를 받는다", () => {
  assert.equal(joinGuide(guideFor(defaultGuide(false), "conversation")).length, 0);
  const current = defaultGuide(true);
  for (const purpose of PURPOSES) {
    const out = guideFor(current, purpose);
    assert.equal(out.length, 2);
    assert.equal(out[0].body, current.common);
    assert.equal(out[1].body, current.purposes[purpose]);
    assert.equal(out[1].source, "product");
    assert.ok(out[1].body.length < 180);
  }
});
test("입력 문구가 아닌 실제 시작 경로가 목적을 고른다", () => {
  assert.equal(choosePurpose({ trigger: "message", actor:{ system: "slack" } }), "slack");
  assert.equal(choosePurpose({ trigger: "message", actor:{ system: "lively" } }), "conversation");
  assert.equal(choosePurpose({ trigger: "manual" }), "manual");
  assert.equal(choosePurpose({ trigger: "schedule" }), "schedule");
  assert.equal(choosePurpose({ trigger: "event", actor:{ system: "slack" } }), "event");
  assert.equal(choosePurpose({ trigger: "app_call" }), "app");
  assert.equal(choosePurpose({ trigger: "app_call", appId:"distill" }), "collect");
  assert.equal(choosePurpose({ trigger: "delegate" }), "delegate");
});
test("미지정은 보존하고 비운 안내는 끄며 중복 본문은 한 번만 싣는다", () => {
  const base = defaultGuide(true);
  const changed = applyGuidePatch(base, parseGuidePatch({ revision: "0", common: "작업을 기록한다", purposes: { manual: "", schedule: "작업을 기록한다" } }));
  assert.equal(guideFor(changed,"manual").length, 1);
  assert.equal(guideFor(changed,"schedule").length, 1);
  assert.equal(guideFor(changed,"event")[1].body, base.purposes.event);
  const items = guideFor(changed, "schedule", [{ id: "겹침", body: "작업을 기록한다   " },{ id: "다른 내용", body: "이전 규칙" }]);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map(x => x.source), ["workspace", "opening"]);
  assert.equal(guideFor(changed,"schedule")[0].version, changed.revision);
});
test("검증은 API와 내부 호출에서 같은 범위와 글자 제한을 적용한다", () => {
  for (const patch of [{}, { revision: "0", unknown: "bad" }, { revision: "0", purposes: { other: "" } },
    { revision: "0", purposes: { manual: false } }, { revision: "0", common: "a".repeat(4001) },
    { revision: "0", common: "a\0b" }, { revision: "0", purposes: { manual: "가".repeat(601) } }]) {
    assert.throws(() => parseGuidePatch(patch));
  }
  const base = defaultGuide(true);
  assert.throws(() => applyGuidePatch(base, { revision: "1", common: "가" }));
  assert.equal(applyGuidePatch(base, { revision: "0", common: base.common }).revision, base.revision);
});
