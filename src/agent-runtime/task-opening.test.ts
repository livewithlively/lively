import {test} from "node:test";
import {strict as assert} from "node:assert";
import {defaultGuide} from "./guidance.js";
import {taskReport} from "./task-report.js";
import {runnerMeasurements} from "./execution-evidence.js";
import {taskMessage, taskOpening, taskPurpose} from "./task-opening.js";

const task = {id:9, requester:"person", harness:"codex",requester_session:"box-1",agent_key:"jun"};
const guide = defaultGuide(true);
test("위탁·예약·정리 업무는 원래 의뢰자·담당·경로로 공통 설정을 계산한다",()=>{
  for(const [extra, expected] of [[{}, "delegate"], [{requester_session:"cron:watch"}, "schedule"],
    [{requester_session:"cron:periodic#lane",exec_profile:"context"}, "collect"]] as const) {
    const o = taskOpening({...task,...extra},"w",guide,"node1")!;
    assert.equal(o.purpose,expected);
    assert.equal(o.plan.source,expected);
    assert.equal(o.plan.agentKey,"jun");
    assert.deepEqual(o.plan.identity,{kind:"member",memberId:"person"});
    assert.deepEqual(o.parts.map(p=>p.body),[guide.common,guide.purposes[expected]]);
  }
});
test("위탁의 실행 인자와 시간 제한은 적용값에 남고 경로·본문은 결과에 복제되지 않는다",()=>{
  const opened=taskOpening({...task,timeout_sec:60,flags:{"--model":"gpt-6.1-terra","--effort":"medium"}},"w",guide,"n")!;
  const v=opened.plan.settings.values;
  assert.equal(v.timeoutSec,60);
  assert.equal(v.model,"gpt-6.1-terra");
  assert.equal(v.effort,"medium");
  const receipt=taskReport(opened.plan,true,["role"],true);
  assert.equal(receipt.configuredModel,"gpt-6.1-terra");
  assert.equal(receipt.effort,"medium");
  assert.ok(!("reportedModel" in receipt),"모델 실사용량을 보고하지 않은 위탁이다");
  const bad = taskOpening({...task,flags:{"--model":"unsupported-model","--effort":"unsupported-effort"}},"w",guide,null)!;
  assert.equal(bad.plan.settings.values.model,undefined);
  assert.equal(bad.plan.settings.values.effort,undefined);
});
test("이력의 설정 표는 위탁과 예약에 실은 지시와 역할을 «해당 없음» 으로 적지 않는다",()=>{
  const report=(extra:object,texts:readonly ("role"|"workingStyle")[]|null=["role","workingStyle"])=>taskReport(taskOpening({...task,timeout_sec:60,...extra},"w",guide,"n")!.plan,true,texts,true);
  const told=(...args:Parameters<typeof report>)=>report(...args).decisions;
  const asked=told({}), cron=told({requester_session:"cron:watch"}), tidy=told({requester_session:"cron:x#lane",exec_profile:"context"});
  assert.deepEqual([asked[62],cron[62],tidy[62]],[["request"],["enforced"],["enforced"]],"요청문을 정한 쪽");
  // 담당의 글은 지시에 실은 것만 적용이다. 기본 담당을 따르면(null) 역할만 시작 글이 따로 정하고, 그 밖에 싣지 않은 것과 담당이 없는 것은 없다.
  const texts=(...args:Parameters<typeof report>)=>{const {decisions:d,roleIncluded}=report(...args);return [d[55][0],d[56][0],roleIncluded];};
  for (const extra of [{},{requester_session:"cron:watch"},{requester_session:"cron:x#lane",exec_profile:"context"}]) {
    assert.deepEqual(texts(extra),["enforced","enforced",true]);
    assert.deepEqual(texts(extra,["workingStyle"]),["absent","enforced",false]);
    assert.deepEqual(texts(extra,[]),["absent","absent",false]);
    assert.deepEqual(texts(extra,null),["separate","absent",false]);
  }
  assert.deepEqual([34,35,36,55,56].map(n=>told({agent_key:null},null)[n]),Array(5).fill(["absent"]));
  assert.deepEqual([34,35,36].map(n=>asked[n]),Array(3).fill(["separate"]),"담당의 이름과 단계, 책임자는 담당 쪽에서 정한다");
  // 예약과 정리 업무를 언제 부를지는 그 일정이 판정한다. 사람이 시킨 위탁에는 일정이 없다.
  for (const d of [cron,tidy]) assert.deepEqual([1,2,4,5,6].map(n=>d[n]),Array(5).fill(["separate"]));
  assert.deepEqual([1,2,4,5,6].map(n=>asked[n]),Array(5).fill(["absent"]));
  assert.equal(Object.keys(cron).length,120);
});
test("실행기가 보고하지 않은 수량과 주소·비밀값은 실측값으로 기입하지 않는다",()=>{
  assert.deepEqual(runnerMeasurements({model:"file:///private",cost_usd:-1,usage:{input_tokens:null,output_tokens:0}}),{tokensOut:0});
  assert.deepEqual(runnerMeasurements({model:"sonnet",cost_usd:0,usage:{input_tokens:123,output_tokens:4,example:"본문"}}),
    {reportedModel:"sonnet",costUsd:0,tokensIn:123,tokensOut:4});
  assert.deepEqual(runnerMeasurements({model:[],usage:{input_tokens:"123",output_tokens:-1}}),{});
});
test("서버 동작과 앱 프로세스에는 대화 안내문을 보내지 않는다",()=>{
  for(const exec_profile of ["action","app","other"]) assert.equal(taskPurpose({...task,exec_profile}),null);
  assert.equal(taskOpening(task,"w",defaultGuide(false),null)?.body,"");
  assert.throws(()=>taskOpening({...task,requester:""},"w",guide,null));
});
test("재개 지시와 원문을 그대로 남기고, 안내문과 역할은 한 번만 넣는다",()=>{
  const role = {key:"a",md:"담당"}, plain="빠짐 없는 원문", opening="공통\n위탁";
  const message = taskMessage(plain,"계정 전환",role,opening);
  assert.equal(message.prompt,opening+"\n\n담당\n\n계정 전환\n\n"+plain);
  assert.equal(message.as,"a");
  assert.equal(taskMessage(opening+"\n\n"+plain,null,null,opening).prompt,opening+"\n\n"+plain);
  assert.deepEqual(taskMessage(opening+"\n\n"+plain,"계정 전환",role,opening),message);
  assert.equal(taskMessage(plain,null,role,opening,Buffer.byteLength("담당\n\n"+plain)).as,"a");
  assert.deepEqual(taskMessage(plain,null,role,opening,Buffer.byteLength(plain)),{prompt:plain,as:null,guideIncluded:false});
});
