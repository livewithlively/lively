import test from "node:test";
import assert from "node:assert/strict";
import { effectiveSettings } from "./settings.js";
import { SETTING_FIELDS } from "./setting-fields.js";
import { evaluateSettings, decisionsByNumber } from "./settings-evaluation.js";

test("120개 모두 출처와 소비자 또는 별도 정책·누락 근거를 알리고 개인 입력은 가린다",()=>{
  const actual = effectiveSettings({
    workspace:{accounts:["개인 계정"],tools:["lookup"],credentials:["비밀 식별자"],budget:{seconds:100}},
    agent:{lifecycle:"working",profile:{name:"개인 표시명"}},
    duty:{timeoutSec:90},trigger:{timeoutSec:60},session:{response:"세션 문구",notes:"개인 메모",hooks:[]},
    request:{response:"오늘만",attachments:["개인 파일"],prompt:"개인 요청문"},
  },{hooks:{supported:false}});
  const evaluation=evaluateSettings(actual);
  assert.equal(evaluation.length,120);
  assert.deepEqual(evaluation.map(row=>row.key),SETTING_FIELDS.map(f=>f.key));
  assert.ok(evaluation.every(row=>row.consumer && row.title && (row.value!==undefined || row.reason)));
  const byKey = (key:string)=>evaluation.find(row=>row.key===key)!;
  assert.equal(byKey("response").source,"request");
  assert.equal(byKey("timeoutSec").value,60);
  assert.equal(byKey("timeoutSec").source,"trigger");
  assert.equal(byKey("hooks").status,"unsupported");
  // 다른 기능이 정하는 항목은 바꾸는 곳을, 아직 지원하지 않는 항목은 그렇다고 말한다.
  assert.equal(byKey("startAt").status,"separate");
  assert.match(byKey("startAt").reason!,/한 번만 실행하는 예약/);
  assert.equal(byKey("inputSchema").status,"absent");
  assert.match(byKey("inputSchema").reason!,/아직 없습니다/);
  assert.equal(byKey("resources").status,"separate");
  assert.doesNotMatch(JSON.stringify(evaluation),/개인 계정|개인 표시명|비밀 식별자|개인 파일|개인 요청문|개인 메모|오늘만/);
  const compact = decisionsByNumber(actual);
  assert.deepEqual(compact[12],["trigger"]);
  assert.deepEqual(compact[89],["unsupported"]);
  assert.equal(Object.keys(compact).length,120);
  assert.doesNotMatch(JSON.stringify(compact),/개인|오늘만|prompt|account|credentials/);
});

test("미선택·실행기에서 추가된 필수 도구·실행 단위의 강제값을 구분한다",()=>{
  const actual=effectiveSettings({duty:{hooks:[],readOnly:true,skills:["old"]}});
  const rows=evaluateSettings(actual,{skills:[],hooks:["guard"]});
  assert.deepEqual(rows.find(row=>row.key==="hooks")?.value,["guard"]);
  assert.deepEqual(rows.find(row=>row.key==="skills")?.value,[]);
  assert.equal(rows.find(row=>row.key==="hooks")?.status,"adjusted");
  assert.equal(rows.find(row=>row.key==="readOnly")?.value,true);
  const defaults=evaluateSettings(effectiveSettings({}),{tools:["required"]});
  assert.deepEqual(defaults.find(row=>row.key==="tools")?.value,["required"]);
  assert.equal(defaults.find(row=>row.key==="tools")?.status,"enforced");
  assert.equal(defaults.find(row=>row.key==="startAt")?.source,undefined);
});
