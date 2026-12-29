import assert from "node:assert/strict";
import test from "node:test";
import { defaultGuide } from "./guidance.js";
import { conversationPlan } from "./admission.js";
import { effectiveSettings } from "./settings.js";
import { settingsReport,settingsRevision } from "./settings-report.js";

test("설정 판은 키 순서에 무관하며 같은 값이어도 출처와 빈 목록을 구분한다",()=>{
  const id=(d:Parameters<typeof effectiveSettings>[0])=>settingsRevision(effectiveSettings(d));
  assert.equal(id({duty:{tools:["a"],model:"m-2"}}),id({duty:{model:"m-2",tools:["a"]}}));
  assert.notEqual(id({duty:{tools:["a"]}}),id({agent:{tools:["a"]}}));
  assert.notEqual(id({duty:{tools:[]}}),id({duty:{}}));
  assert.equal(id({workspace:{resources:{cpu:2,memoryMb:800}}}),id({workspace:{resources:{memoryMb:800,cpu:2}}}));
  assert.notEqual(id({duty:{goals:["초안","완성"]}}),id({duty:{goals:["완성","초안"]}}));
});
test("실행 내역은 목적·적용 개수·출처를 포함하지만 앱 이름과 안내문·계정은 싣지 않는다",()=>{
  const guide={...defaultGuide(true),common:"비공개 업무 규칙",revision:"2"};
  const r=conversationPlan({workspaceId:"w",member:"private-member",sessionId:"private-session",
    source:"project",agentKey:"private-agent",harness:"claude",node:"private-node",guide,revision:guide.revision,
    session:{apps:["private-app"],skills:["private-skill"]}});
  if (!r.ok) assert.fail(JSON.stringify(r));
  const report=settingsReport(r.plan,undefined,{apps:1,skills:1});
  assert.equal(report.purpose,"conversation");
  assert.equal(report.sources.apps,"session");
  assert.equal(report.sources.workspaceGuide,"workspace");
  assert.equal(report.applied?.skills,1);
  assert.doesNotMatch(JSON.stringify(report),/private|비공개|업무 규칙/);
});
