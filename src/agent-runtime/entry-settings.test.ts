import test from "node:test";
import assert from "node:assert/strict";
import { conversationPlan, admittedWork, type ConversationStart } from "./admission.js";
import { PLAIN_SETUP } from "./contract.js";
import { defaultGuide } from "./guidance.js";
import { settingsReport } from "./settings-report.js";

const start: ConversationStart = {
  workspaceId:"w", member:"member", agentKey:"liv", sessionId:"s", harness:"codex",
  node:null, guide:defaultGuide(true), revision:"0", source:"web",
};

test("세션 기본값·이번 요청만의 답변 방식과 작업 메모를 분리한다", () => {
  const saved = {response:"세션 기본", notes:"비공개 메모"};
  const once = conversationPlan({ ...start, preferences:saved, request:{ response:"한 번만" }, prompt:"비공개 입력" });
  const next = conversationPlan({ ...start, preferences:saved });
  const legacy = conversationPlan(start);
  assert.ok(once.ok && next.ok && legacy.ok);
  assert.equal(once.plan.settings.values.response,"한 번만");
  assert.equal(once.plan.settings.sources.response,"request");
  assert.equal(once.plan.settings.sources.prompt,"request");
  assert.equal(once.plan.settings.values.notes,"비공개 메모");
  assert.equal(next.plan.settings.values.response,"세션 기본");
  assert.equal(next.plan.settings.sources.response,"session");
  assert.equal(next.plan.settings.values.prompt,undefined);
  assert.equal(legacy.plan.settings.values.response,undefined);
  assert.deepEqual(saved,{ response:"세션 기본", notes:"비공개 메모" });
  const report = settingsReport(once.plan);
  assert.equal(report.sources.response,"request");
  assert.doesNotMatch(JSON.stringify(report),/비공개|한 번만/);
});

test("이번 요청 설정은 요청문 없이 쓸 수 없고 신원·발송처·자료 접근을 고르지 못한다", () => {
  assert.equal(conversationPlan({ ...start, request:{response:"한 번만"} }).ok,false);
  for (const value of [{identity:"agent"},{consent:true},{agent:"a"},{tools:["write"]},{recipients:["u"]},{response:"x".repeat(501)}]) {
    assert.equal(conversationPlan({ ...start, prompt:"입력", request:value as {response:string} }).ok,false);
  }
  const choice = {response:"x".repeat(500),notes:"y".repeat(2000)};
  assert.ok(conversationPlan({ ...start, preferences:choice }).ok);
  assert.equal(conversationPlan({ ...start, preferences:{...choice, notes:"y".repeat(2001)} }).ok,false);
});

test("대화 판정에 실제 모델·추론 강도·프로젝트·요청·읽기 범위를 넣고 민감 항목은 이력에서 가린다", () => {
  const plan = conversationPlan({...start, runtime:{ model:"gpt-5", effort:"high", project:"42", readOnly:true,
    audience:["member","동료"], checkout:"개인 폴더" }, prompt:"읽을 글", attachments:["개인 첨부"]});
  assert.ok(plan.ok);
  const {values, sources} = plan.plan.settings;
  assert.equal(values.model,"gpt-5");
  assert.equal(values.effort,"high");
  assert.equal(values.project,"42");
  assert.equal(values.readOnly,true);
  assert.equal(values.identity,"member");
  assert.equal(sources.attachments,"request");
  assert.equal(sources.checkout,"session");
  assert.doesNotMatch(JSON.stringify(settingsReport(plan.plan)),/동료|개인|읽을 글/);
});

test("등록 업무의 실행 신원을 유지하면서 화면에서 누른 실행과 정기 실행을 구별한다", () => {
  const decision = admittedWork({
    workspaceId:"w", key:"liv", agentMember:"agent:liv", identity:{kind:"agent",memberId:"agent:liv"},
    tools:[], setup:PLAIN_SETUP, guide:defaultGuide(true), revision:"0",
    i:{workspaceId:"w", agentKey:"liv", conversationId:null, runId:"wake",eventId:"wake:manual", mode:"autonomous",
      audience:{scope:"channel",placeKey:"lively:work:liv",memberId:null,hasExternal:false},
      requester:{ actor:{system:"lively",externalId:"agent:liv",memberId:null,kind:"automation",standing:"unknown",assurance:"none"},
        trigger:"schedule",createdBy:null,asker:"admin",appId:null }},
  });
  assert.ok(decision.ok);
  assert.equal(decision.plan.identity.kind,"agent");
  assert.equal(decision.plan.source,"manual");
  assert.equal(decision.plan.settings.values.purpose,"manual");
  assert.equal(decision.plan.settings.values.trigger,"schedule");
});
