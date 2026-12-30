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
