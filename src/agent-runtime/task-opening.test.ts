import {test} from "node:test";
import {strict as assert} from "node:assert";
import {defaultGuide} from "./guidance.js";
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
  assert.equal(taskMessage(plain,null,role,opening,Buffer.byteLength("담당\n\n"+plain)).as,"a");
  assert.deepEqual(taskMessage(plain,null,role,opening,Buffer.byteLength(plain)),{prompt:plain,as:null,guideIncluded:false});
});
