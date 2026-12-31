import assert from "node:assert/strict";
import * as logic from "./conversation-agent.js";

const available = async (key:string) => key !== "stopped";
const current = async () => "liv";
const implicit = await logic.conversationAssignment(null,current,available);
const fixed = await logic.conversationAssignment("liv",current,available);
assert.deepEqual(implicit, { key:"liv", usable:true, followsDefault:true });
assert.deepEqual(fixed, { ...implicit, followsDefault:false });
assert.deepEqual(await logic.conversationAssignment("stopped", async () => { throw Error(); },available),
  { key:"stopped", usable:false, followsDefault:false });
assert.deepEqual(await logic.conversationAssignment(null,async () => null,available),
  { key:null, usable:false, followsDefault:true });

// 저장한 담당 × 지금의 담당. 본인의 대화는 이어가고 담당이 달라졌거나 직접 고른 담당을 쓸 수 없을 때만 멈춘다.
for (const [name,stored,now,expected] of [
  ["기본 담당 그대로","liv",implicit,true],
  ["지정한 담당 그대로","liv",fixed,true],
  ["기본 담당을 쓸 수 없음","liv",{...implicit,usable:false},true],
  ["담당 없이 연 뒤 기본 담당이 생김",null,implicit,true],
  ["담당 없이 연 뒤에도 기본 담당이 없음",null,{key:null,usable:false,followsDefault:true},true],
  ["담당 없이 열었지만 다른 담당을 지정함",null,{...fixed,key:"other"},false],
  ["기본 담당이 다른 담당으로 바뀜","old",implicit,false],
  ["바뀐 기본 담당을 쓸 수 없음","old",{...implicit,usable:false},false],
  ["지정한 담당이 멈춤","liv",{...fixed,usable:false,off:false},false],
  ["담당 기능을 끔","liv",{...fixed,usable:false,off:true},true],
  ["기능을 끄기 전에 다른 담당으로 바뀜","old",{...fixed,usable:false,off:true},false],
] as const) assert.equal(logic.keepsSelection(stored,now),expected,name);

const event = { trigger:"event", actor:{ system:"lively", externalId:"agent:liv", kind:"automation" },
  appId:null, signalId:"work:" + "a".repeat(64) };
assert.equal(logic.ownWorkRequest(event,"liv","autonomous","agent"),true);
assert.equal(logic.ownWorkRequest(event,"other","autonomous","agent"),false);
assert.equal(logic.ownWorkRequest({...event,signalId:undefined},"liv","autonomous","agent"),false);
assert.equal(logic.ownWorkRequest({...event,appId:"projects"},"liv","autonomous","agent"),false);
assert.equal(logic.ownWorkRequest(event,"liv","shared","agent"),false);
assert.equal(logic.ownWorkRequest(event,"liv","autonomous","member"),false);
assert.equal(logic.ownWorkRequest({...event,trigger:"app_call"},"liv","autonomous","agent"),false);
assert.equal(logic.ownWorkRequest({...event,trigger:"manual",actor:{system:"slack",assurance:"proven"}},"liv","autonomous","agent"),false);
assert.equal(logic.ownWorkRequest({...event,trigger:"manual",actor:{system:"lively",assurance:"proven"}},"liv","autonomous","agent"),true);
assert.equal(logic.ownWorkRequest({...event,trigger:"schedule",signalId:undefined},"liv","autonomous","agent"),true);
console.log("기본·명시·중지 담당과 앱 사건의 자기 업무 판정 검증을 마쳤습니다.");
