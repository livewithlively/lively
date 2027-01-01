import test from "node:test";
import assert from "node:assert/strict";
import { effectiveSettings, type Settings } from "./settings.js";
import { SETTING_FIELDS } from "./setting-fields.js";
import { evaluateSettings, decisionsByNumber, withhold, type Withheld } from "./settings-evaluation.js";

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

test("예약이 부른 실행은 예약의 내용을 모르면 일정을 없다고 적지 않고, 알면 정하지 않은 것만 없다고 적는다",()=>{
  const clock=["timezone","schedule","triggerEnabled","activeWindow","exceptions"];
  const seen=(trigger:Settings,applied:Settings={})=>evaluateSettings(effectiveSettings({trigger}),applied)
    .filter(r=>clock.includes(r.key)).map(r=>r.status);
  for (const called of [{purpose:"schedule"},{purpose:"collect"},{purpose:"collect",trigger:"schedule"},{trigger:"schedule"}]) {
    assert.deepEqual(seen(called),Array(5).fill("separate"),JSON.stringify(called));
  }
  for (const asked of [{},{purpose:"conversation"},{purpose:"delegate"},{purpose:"collect",trigger:"manual"},{purpose:"event",trigger:"event"}]) {
    assert.deepEqual(seen(asked),Array(5).fill("absent"),JSON.stringify(asked));
  }
  assert.deepEqual(seen({trigger:"schedule",schedule:"0 9 * * *",triggerEnabled:false},{timezone:"UTC"}),
    ["enforced","resolved","resolved","absent","absent"]);
});
test("담당에게 있지만 이 글에 넣지 않은 글은 까닭과 함께 적용에서 빼고, 담당에게 없는 글은 없다고 적는다",()=>{
  const seen=(applied:Settings,withheld:Withheld)=>Object.fromEntries(evaluateSettings(effectiveSettings({}),applied,withheld)
    .filter(r=>["role","workingStyle","profile"].includes(r.key)).map(r=>[r.key,[r.status,r.reason]]));
  const none=["absent","적용할 문구를 선택하지 않았습니다."], hidden=["enforced","원문과 식별 정보는 이 표에 표시하지 않습니다."];
  const given={profile:{name:"조사원"},role:"비공개 역할"};
  assert.deepEqual(seen(given,{}),{profile:hidden,role:hidden,workingStyle:none});
  assert.deepEqual(seen(given,withhold("separate","시작할 때 싣습니다.")),{profile:hidden,role:["separate","시작할 때 싣습니다."],workingStyle:none});
  assert.deepEqual(seen(given,withhold("absent","지시가 깁니다.")),{profile:hidden,role:["absent","지시가 깁니다."],workingStyle:none});
  assert.deepEqual(seen({},withhold("separate","시작할 때 싣습니다.")),{profile:["absent","담당 정보에 이 항목이 없습니다."],role:none,workingStyle:none});
  // 이 실행이 일정을 갖고 있지 않은 예약이면 글을 뺀 까닭과 일정의 까닭이 섞이지 않는다.
  const called=evaluateSettings(effectiveSettings({trigger:{purpose:"schedule"}}),given,withhold("separate","시작할 때 싣습니다."));
  assert.deepEqual(called.filter(r=>r.status==="separate" && ["schedule","role"].includes(r.key)).map(r=>r.reason),["이 실행을 부르는 예약이 정합니다.","시작할 때 싣습니다."]);
  assert.doesNotMatch(JSON.stringify(called),/비공개|조사원/);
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
