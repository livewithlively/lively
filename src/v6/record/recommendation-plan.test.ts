import test from "node:test";
import assert from "node:assert/strict";
import { recommendedDuties } from "./app-recommendation.js";

test("업무와 호출 제안은 매번 같은 이름을 만들고 도구 권한이나 개인 계정은 넣지 않는다",()=>{
  const offer={key:"editor",app:"publisher",revision:"new",title:"편집",role:"발행",permissions:["knowledge_search"],
    duties:[{key:"report",title:"보고",task:"오늘 요약을 작성한다"}],
    subscriptions:[{kind:"event" as const,name:"post.created",duty:"report"}]};
  const plans=recommendedDuties(offer);
  assert.deepEqual(plans,recommendedDuties({...offer,revision:"next"}));
  assert.equal(plans.length,1);
  assert.deepEqual(plans[0]?.patch,{title:"보고",task_md:"오늘 요약을 작성한다",cron:"",enabled:true});
  assert.deepEqual(plans[0]?.triggers?.[0]?.patch,{duty:"report",app:"publisher",name:"post.created",kind:"event"});
  assert.ok(!JSON.stringify(plans).includes("knowledge_search"));
});
