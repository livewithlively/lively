import { strict as assert } from "node:assert";
import { test } from "node:test";
import { collectJob, newCollectRunId } from "../terminal/collect-run-script.js";
import { collectOpening } from "./collect-opening.js";
import { defaultGuide } from "./guidance.js";

const fresh = defaultGuide(true);
const fixed = collectJob({
  runId: newCollectRunId(new Date(), "c01a7a600abc"),
  home: "/member-home", prompt: "대상 한 건만 읽습니다.", model: "haiku",
  timeoutSec: 1, maxTurns: 120, apps: ["Slack", "Slack", "invalid!"],
});

test("수집은 공통·수집 안내와 원래 지시를 한 번씩 보내며 읽기 제한과 정규화한 한도를 유지한다", () => {
  const {job,report} = collectOpening(fixed, "collect", fresh, true);
  const inputs = [fresh.common, fresh.purposes.collect, fixed.prompt];
  for (const input of inputs) assert.equal(job.prompt.split(input).length, 2);
  assert.ok(job.prompt.endsWith(fixed.prompt));
  assert.deepEqual(job.apps, ["Slack"]);
  assert.equal(report.readOnly, true);
  assert.equal(report.timeoutSec, 60);
  assert.equal(report.maxTurns, 60);
  assert.equal(report.configuredModel, fixed.model);
  assert.equal(report.harness, "claude");
  assert.equal(report.purpose, "collect");
  assert.equal(report.trigger, "schedule");
  assert.equal(report.delivery, "prepared");
  assert.equal(report.settingsRevision, job.settingsRevision);
  assert.match(report.settingsRevision, /^[a-f0-9]{24}$/);
  assert.equal(Object.keys(report.decisions).length, 120);
  assert.deepEqual(report.decisions[84], ["workspace"]);
  assert.deepEqual(report.decisions[92], ["workspace"]);
  assert.deepEqual(report.decisions[96], ["product"]);
  for (const input of [...inputs, fixed.home]) assert.ok(!JSON.stringify(report).includes(input));
});

test("옛 웍스의 점검 지시와 연결 앱 전체 선택은 보존하고 같은 지시는 두 번 넣지 않는다", () => {
  const raw = {...fixed, apps:[]};
  const old = collectOpening(raw, "probe", defaultGuide(false), false);
  assert.equal(old.job.prompt, fixed.prompt);
  assert.equal(old.report.trigger, "manual");
  assert.deepEqual(old.job.apps, []);
  assert.equal(old.report.parts.length, 0);
  assert.deepEqual(old.report.excluded.map(x=>x.reason), ["empty","empty"]);
  const guide = {...fresh, revision:"8", common:raw.prompt};
  const next = collectOpening(raw, "listing", guide, false);
  assert.equal(next.job.prompt.split(fixed.prompt).length, 2);
  assert.equal(next.report.excluded[0]?.reason, "duplicate");
  assert.equal(next.report.sources.workspaceGuide,"workspace");
  assert.notEqual(old.report.settingsRevision, next.report.settingsRevision);
});
