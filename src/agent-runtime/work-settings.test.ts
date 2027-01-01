import assert from "node:assert/strict";
import test from "node:test";
import { dutyOptions, triggerOptions, applyWorkSettings, carryChosen, selectedTools, workModelIssue } from "./work-settings.js";
import { PLAIN_SETUP } from "./contract.js";

test("업무에서 선택한 실행 위치와 묶음, 결과 수신자, 호출에서 줄인 메모리 상한을 실제 설정과 거는 제한에 담는다", () => {
  const duty=dutyOptions.parse({node:"node:office",groupBy:"duty",resultTarget:"sponsor"});
  const work=applyWorkSettings({...PLAIN_SETUP,builtin:true},"daily",duty);
  assert.equal(work.setup.node,"office");
  assert.equal(work.effective.values.node,"office");
  assert.equal(work.effective.sources.node,"duty");
  const call=triggerOptions.parse({groupBy:"request",resultTarget:"record",resources:{memoryMb:512}});
  const narrowed=applyWorkSettings(PLAIN_SETUP,"daily",{groupBy:"duty",resultTarget:"sponsor",resources:{memoryMb:1024}},20,call);
  assert.equal(narrowed.setup.memoryMb,512);
  assert.equal(narrowed.scope.memoryMb,512);
  assert.equal(narrowed.effective.values.groupBy,"request");
  assert.equal(narrowed.effective.values.resultTarget,"record");
  assert.throws(()=>applyWorkSettings(PLAIN_SETUP,"daily",{resources:{memoryMb:256}},20,call));
  assert.throws(()=>triggerOptions.parse({node:"node:office"}));
  assert.throws(()=>dutyOptions.parse({resources:{cpu:2}}));
  assert.throws(()=>dutyOptions.parse({resultTarget:"outside"}));
  assert.throws(()=>dutyOptions.parse({node:"node:../wrong"}));
  assert.match(workModelIssue(applyWorkSettings(PLAIN_SETUP,"daily",{...duty,resources:{memoryMb:512}})) ?? "",/메모리/);
});

test("실행기가 허용하지 않는 코덱스 모델 이름은 에이전트 기본값과 업무 지정 모두에서 같은 이유로 거절한다", () => {
  for (const model of ["GPT-5.4", "gpt-5[1m]", "gpt-5.X", "gpt-", "gpt-"+"a".repeat(60)]) {
    const inherited=workModelIssue(applyWorkSettings({...PLAIN_SETUP,model},"job"));
    const selected=workModelIssue(applyWorkSettings(PLAIN_SETUP,"job",{model}));
    assert.match(selected ?? "",/모델 이름/);
    assert.equal(inherited,selected);
  }
  for (const model of ["gpt-5.4","gpt-"+"z".repeat(59),"claude-opus-4-6[1m]"]) {
    assert.equal(workModelIssue(applyWorkSettings(PLAIN_SETUP,"job",{model})),null);
  }
  assert.equal(workModelIssue(applyWorkSettings({...PLAIN_SETUP,model:"GPT-5"},"job",{model:"claude-opus-4-6",readOnly:true})),null);
});

test("독립 업무에서 코덱스를 고르면 직접 지정한 훅을 말없이 뺄 수 없다", () => {
  const base = { ...PLAIN_SETUP, model:"gpt-5" }, hooks = ["check"];
  for (const work of [applyWorkSettings(base,"d",{hooks}),
    applyWorkSettings(PLAIN_SETUP,"d",{model:base.model,hooks}),
    applyWorkSettings(base,"d",{},null,{hooks})]) {
    assert.match(workModelIssue(work) ?? "",/훅/);
    assert.ok(!workModelIssue(work)?.includes("check"));
  }
  assert.equal(workModelIssue(applyWorkSettings(base,"d",{hooks:[]})),null);
  assert.equal(workModelIssue(applyWorkSettings(base,"d",{hooks},null,{hooks:[]})),null);
  assert.equal(workModelIssue(applyWorkSettings(base,"d",{model:"claude-opus-4-6",hooks})),null);
});
test("업무와 호출이 직접 고른 훅만 필수로 바뀌고 원래 배정은 유지된다", () => {
  const assets = [{kind:"hook" as const,id:"check"},{kind:"hook" as const,id:"base",must:true},
    {kind:"skill" as const,id:"check"},{kind:"hook" as const,id:"other"}];
  assert.deepEqual(carryChosen(assets,{hooks:["check","absent"]}),[{...assets[0],must:true},assets[1],assets[2]]);
  assert.ok(!assets[0]!.must);
  assert.deepEqual(carryChosen(assets,{}),assets);
});
test("업무에서 모델, 추론 강도와 완료 기준을 정할 수 있고, 트리거는 업무의 시간·도구만 더 줄인다", () => {
  const a = dutyOptions.parse({model:"m-2", effort:"high", tools:["read","note"], completion:"검산 뒤 제출", purpose:"manual"});
  const b = triggerOptions.parse({timeoutSec:60,tools:["read"],purpose:"event"});
  const r = applyWorkSettings({ ...PLAIN_SETUP, node:"office" }, "daily", a, 2, b);
  assert.equal(r.setup.timeoutMin,1);
  assert.equal(r.setup.effort,"high");
  assert.equal(r.setup.model,"m-2");
  assert.equal(r.setup.node,"office");
  assert.equal(r.effective.values.purpose,"event");
  assert.equal(r.effective.sources.completion,"duty");
  assert.deepEqual(r.scope.tools,["read"]);
  assert.throws(()=>applyWorkSettings(PLAIN_SETUP,"daily",a,2,{timeoutSec:180}));
  assert.throws(()=>applyWorkSettings(PLAIN_SETUP,"daily",a,2,{tools:["admin"]}));
});
test("개인 신원·무단 노드·청구자·결과 전송처를 지정할 수 없다", () => {
  for (const bad of [{model:"--flag"},{effort:"free"},{identity:"member"},{account:"someone"},{node:"personal"},{recipients:["outside"]},{purpose:"root"},{readOnly:false},{hooks:["../../a"]}]) {
    assert.equal(dutyOptions.safeParse(bad).success,false);
  }
  for (const bad of [{timeoutSec:0},{timeoutSec:61},{timeoutSec:10860},{node:"increase"},{model:"x2"},{feedback:true}]) {
    assert.equal(triggerOptions.safeParse(bad).success,false);
  }
});
test("빈 도구·스킬 명시와 미지정은 다르다. 필수 훅을 숨기거나 짝을 떼지 않는다", () => {
  const all = [{kind:"skill" as const,id:"a"},{kind:"hook" as const,id:"base",must:true},
    {kind:"hook" as const,id:"other"},{kind:"hook" as const,id:"h"},{kind:"skill" as const,id:"b",pairedHook:"h"}];
  assert.deepEqual(carryChosen(all,{}),all);
  assert.deepEqual(carryChosen(all,{skills:[],hooks:[]}).map(x=>x.id),["base"]);
  assert.deepEqual(carryChosen(all,{skills:["b"],hooks:[]}).map(x=>x.id),["base","h","b"]);
  assert.deepEqual(selectedTools(["read","write","check"],{},["check"]),["read","write","check"]);
  assert.deepEqual(selectedTools(["read","write","check"],{tools:[]},["check"]),["check"]);
  assert.deepEqual(selectedTools(["read"],{tools:["admin","read"]},["check"]),["read"]);
});
test("읽기 전용이면 일반 도구를 열지 않고, 업무에서 실행 자리도 좁힐 수 있다", () => {
  const { setup,scope }=applyWorkSettings({...PLAIN_SETUP,builtin:true,node:"office"},"job",
    {node:"workspace",readOnly:true,skills:[],feedback:false},null);
  assert.equal(setup.builtin,false);
  assert.equal(setup.node,null);
  assert.equal(scope.readOnly,true);
  assert.equal(scope.dutyId,"job");
  assert.equal(Object.hasOwn(scope,"skills"),true);
  assert.equal(Object.hasOwn(scope,"tools"),false);
  assert.throws(()=>applyWorkSettings(PLAIN_SETUP,"job",{tools:[]},null,{tools:["admin"]}));
});
