import test from "node:test";
import assert from "node:assert/strict";
import { sameDelivery,workDelivery } from "./work-delivery.js";
import type { Audience, Requester } from "./contract.js";

const agent={id:"1",key:"editor",sponsor:"owner"};
const actor={system:"lively",kind:"person" as const,externalId:"p1",memberId:"p1",assurance:"proven" as const,standing:"member" as const};
const request:Requester={actor,trigger:"manual",createdBy:null,appId:null};
const audience:Audience={placeKey:"lively:work:editor",memberId:null,scope:"group",hasExternal:false};
const values={groupBy:"duty",resultTarget:"sponsor",project:"task:54"};
const first=workDelivery(agent,"daily",values,request,audience);

test("실행을 묶는 기준에는 표시 이름 대신 실제 주체·책임·업무·과업과 원본 앱을 쓴다",()=>{
  const other=workDelivery(agent,"daily",values,{...request,actor:{...actor,displayName:"다른 이름"}},audience);
  assert.ok(sameDelivery(first,other));
  assert.equal(first.groupBy,"duty");
  assert.equal(first.resultMember,"owner");
  const changes=[
    workDelivery({...agent,id:"3"},"daily",values,request,audience),
    workDelivery({...agent,sponsor:"new"},"daily",values,request,audience),
    workDelivery(agent,"weekly",values,request,audience),
    workDelivery(agent,"daily",{...values,project:"task:72"},request,audience),
    workDelivery(agent,"daily",{...values,source:"different"},request,audience),
    workDelivery(agent,"daily",values,{...request,actor:{...actor,externalId:"p2"}},audience),
    workDelivery(agent,"daily",values,{...request,actor:{...actor,assurance:"matched"}},audience),
  ];
  for (const entry of changes) {
    assert.notEqual(entry.groupKey,first.groupKey);
    assert.equal(sameDelivery(first,entry),false);
  }
});

test("외부·개인·앱 요청이나 답할 곳이 있는 업무에 새 수신자를 붙이지 않는다",()=>{
  for(const x of [
    workDelivery(agent,"daily",values,{...request,appId:"news"},audience),
    workDelivery(agent,"daily",values,{...request,outside:true},audience),
    workDelivery(agent,"daily",values,request,{...audience,memberId:"owner",scope:"person"}),
    workDelivery(agent,"daily",values,request,{...audience,hasExternal:true}),
    workDelivery(agent,"daily",values,request,{...audience,placeKey:"slack:thread"}),
  ]) assert.deepEqual(x,{resultTarget:"source",groupBy:"request"});
  assert.deepEqual(workDelivery(agent,"daily",{},request,audience),{resultTarget:"record",groupBy:"request"});
});
