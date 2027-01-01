import {deepEqual,equal,ok} from "node:assert/strict";
import test from "node:test";
import { editableSettings, settingsControls } from "./settings-controls.js";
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
test("이미 열린 대화의 이번 요청은 말을 보내는 요청에서 정하고, 새 대화의 입구와 섞지 않는다",()=>{
  const paths=(target:Parameters<typeof settingsControls>[0],key:string)=>settingsControls(target).find(f=>f.key===key)!.changes.filter(c=>c.layer==="request").map(c=>c.operation+"."+c.path);
  const open={workspace:false,session:{editable:true}}, fresh={workspace:false,create:true};
  deepEqual(paths(open,"response"),["run_say.request_settings.response"]);
  deepEqual(paths(open,"prompt"),["run_say.text"]);
  deepEqual(paths(fresh,"response"),["session_create.request_settings.response"]);
  deepEqual(paths({...open,session:{editable:false}},"response"),[]);
  deepEqual(paths({...open,session:{editable:true,say:false}},"response"),[]);
});
test("바꿀 수 있는 항목만 저장 요청별로 묶고, 바꿀 것이 없으면 비운다",()=>{
  const controls=settingsControls({workspace:false,work:{agent:false,duty:true,trigger:true}});
  const groups=editableSettings(controls);
  deepEqual(groups.map(g=>g.operation+":"+g.layer),["agent_duty_set:trigger","agent_duty_set:duty","agent_trigger_set:trigger","agent_duty_set:request","agent_trigger_set:request"]);
  equal(groups.flatMap(g=>g.settings).length,controls.flatMap(f=>f.changes).length);
  deepEqual(groups[0].settings,[{key:"schedule",title:"기존 일정의 실행 시각·반복",path:"patch.cron"}]);
  ok(!groups.some(g=>g.settings.some(s=>["identity","approval","role"].includes(s.key))));
  deepEqual(editableSettings(settingsControls({workspace:false,work:{agent:false,duty:false,trigger:false}})),[]);
});
test("실행 도구가 자산 분리를 지원하지 않는 대화는 실제로 저장할 수 있는 응답과 메모만 편집한다",()=>{
  const target=settingsControls({workspace:false,session:{editable:true,assets:false}});
  const field=(key:string)=>target.find(f=>f.key===key)!;
  for(const key of ["apps","tools","commands","subagents","skills","hooks"]) {
    equal(field(key).availability.session,"restricted");
    equal(field(key).changes.length,0);
  }
  deepEqual(field("response").changes.map(c=>c.path),["session_settings.response","request_settings.response"]);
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
test("웍스의 업무 실행 한도와 시간대는 실제 저장 요청으로 안내하고, 권한이 없거나 대화를 보는 중이면 안내하지 않는다",()=>{
  const paths=(target:Parameters<typeof settingsControls>[0],key:string)=>settingsControls(target).find(f=>f.key===key)!.changes.filter(c=>c.layer==="workspace").map(c=>c.operation+"."+c.path);
  const admin={workspace:true,limits:true,timezone:true};
  deepEqual(paths(admin,"concurrency"),["agent_job_limits_set.max_running"]);
  deepEqual(paths(admin,"timeoutSec"),["agent_job_limits_set.default_timeout_min"]);
  deepEqual(paths(admin,"budget"),["agent_job_limits_set.max_timeout_min"]);
  deepEqual(paths(admin,"resources"),["agent_job_limits_set.memory_max_mb"]);
  deepEqual(paths(admin,"retention"),["agent_job_limits_set.transcript_keep_days"]);
  deepEqual(paths(admin,"timezone"),["org_update_profile.timezone"]);
  const member=settingsControls({workspace:false,limits:false,timezone:false});
  equal(member.find(f=>f.key==="concurrency")!.availability.workspace,"restricted");
  ok(member.every(f=>!f.changes.length));
  // 업무 한도는 사람의 대화에 걸리지 않는다.
  deepEqual(paths({...admin,session:{editable:true}},"timeoutSec"),[]);
});
test("이 요청들로 바꾸지 않는 항목은 정하는 곳을 알려 주고, 지원하지 않으면 그렇게 적는다",()=>{
  const all=settingsControls({workspace:true,limits:true,timezone:true,create:true,work:{agent:true,duty:true,trigger:true}});
  const at=(key:string)=>all.find(f=>f.key===key)!;
  deepEqual(at("startAt").elsewhere?.change,[{operation:"cron_set",path:"run_once"}]);
  equal(at("startAt").reason,at("startAt").elsewhere?.how);
  ok(Object.values(at("startAt").availability).every(a=>a==="none"));
  equal(at("inputSchema").elsewhere?.state,"unsupported");
  equal(at("identity").elsewhere?.state,"server");
  equal(at("response").elsewhere,undefined);
});
