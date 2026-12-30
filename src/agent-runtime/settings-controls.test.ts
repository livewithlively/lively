import {deepEqual,equal,ok} from "node:assert/strict";
import test from "node:test";
import {settingsControls} from "./settings-controls.js";
import {SETTING_LAYERS} from "./setting-fields.js";

test("일곱 층의 각 항목에 실제 변경 입구나 별도 판정 이유를 주고 상위 제한은 편집하지 않는다",()=>{
  const all=settingsControls({workspace:true,create:true});
  equal(all.length,120);
  equal(all.reduce((n,f)=>n+Object.keys(f.availability).length,0),840);
  for(const row of all) {
    ok(row.consumer && (row.changes.length || row.reason));
    for(const layer of SETTING_LAYERS) {
      if(row.availability[layer]==="editable") {
        ok(row.changes.some(c=>c.layer===layer && c.operation && c.path));
        ok(!["none","inherit","fixed"].includes(row.modes[layer]));
      } else ok(!row.changes.some(c=>c.layer===layer));
    }
  }
  const editable=(key:string)=>all.find(f=>f.key===key)!.changes.map(c=>c.path);
  deepEqual(editable("response"),["session_settings.response","request_settings.response"]);
  deepEqual(editable("workspaceGuide"),["common"]);
  deepEqual(editable("identity"),[]);
  deepEqual(editable("credentials"),[]);
});
test("판과 사유는 변경 요청에서만 저장 입구를 알려 주고 책임자·기간·묶음은 실제 필드를 가리킨다",()=>{
  const all=settingsControls({workspace:true,work:{agent:true,duty:true,trigger:true}});
  const paths=(key:string)=>all.find(f=>f.key===key)!.changes.map(c=>c.operation+"."+c.path);
  deepEqual(paths("reviewers"),["agent_define.sponsor_member"]);
  deepEqual(paths("owner"),[]);
  deepEqual(paths("activeWindow"),["agent_trigger_set.patch.active_window"]);
  deepEqual(paths("debounce"),["agent_trigger_set.patch.debounce_seconds"]);
  deepEqual(paths("exceptions"),["agent_trigger_set.patch.exceptions"]);
  deepEqual(paths("description"),["agent_trigger_set.patch.description"]);
  deepEqual(paths("changeReason"),["agent_duty_set.reason","agent_trigger_set.reason"]);
  deepEqual(paths("revision"),["run_settings_set.revision","agent_duty_set.revision","agent_trigger_set.revision"]);
  const session=settingsControls({workspace:false,session:{editable:true}});
  deepEqual(session.find(f=>f.key==="revision")?.changes.map(c=>c.operation),["session_assets_set"]);
  ok(session.filter(f=>Object.values(f.availability).includes("separate")).every(f=>"separate_reason" in f && f.separate_reason));
});
test("기존 대화에서는 그 대화의 설정만 변경하고 권한이 없는 사람에게는 저장을 안내하지 않는다",()=>{
  const target=settingsControls({workspace:false,session:{editable:true}});
  const field=(key:string)=>target.find(f=>f.key===key)!;
  equal(field("hooks").changes[0].operation,"session_assets_set");
  equal(field("notes").changes[0].path,"session_settings.notes");
  equal(field("sessionAgent").changes.length,0);
  equal(field("workspaceGuide").availability.workspace,"restricted");
  ok(settingsControls({workspace:false,session:{editable:false}}).every(f=>!f.changes.length));
});
test("실행 도구가 자산 분리를 지원하지 않는 대화는 실제로 저장할 수 있는 응답과 메모만 편집한다",()=>{
  const target=settingsControls({workspace:false,session:{editable:true,assets:false}});
  const field=(key:string)=>target.find(f=>f.key===key)!;
  for(const key of ["apps","tools","commands","subagents","skills","hooks"]) {
    equal(field(key).availability.session,"restricted");
    equal(field(key).changes.length,0);
  }
  deepEqual(field("response").changes.map(c=>c.path),["session_settings.response"]);
  deepEqual(field("notes").changes.map(c=>c.path),["session_settings.notes"]);
});

test("업무와 앱 호출은 각각의 저장 요청에 허용한 값만 바꾼다",()=>{
  const target=settingsControls({workspace:false,work:{agent:false,duty:true,trigger:true}});
  const editable=(key:string)=>target.find(f=>f.key===key)!.changes.map(c=>c.path);
  deepEqual(editable("timeoutSec"),["patch.timeout_min","patch.execution.timeoutSec"]);
  deepEqual(editable("model"),["patch.execution.model"]);
  deepEqual(editable("delaySeconds"),["patch.delay_seconds"]);
  deepEqual(editable("maxDepth"),["patch.max_depth"]);
  deepEqual(editable("response"),["patch.execution.response","patch.execution.response"]);
  deepEqual(editable("identity"),[]);
  deepEqual(editable("approval"),[]);
});
