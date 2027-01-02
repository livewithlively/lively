import test from "node:test";
import assert from "node:assert/strict";
import { agentRecommendations } from "../../apps/app-contributions.js";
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

test("추천한 호출에는 앱이 선언한 사건과 요청의 이름을 붙이고 저장할 제안에는 넣지 않는다",()=>{
  const app={id:"publisher",version:"1.0.0",installed_at:"now",manifest:{provides:{
    events:[{key:"post.created",title:"새 글이 올라왔습니다."}],requests:[{key:"post.review",title:"글 검토 요청"}],
    agents:[{key:"editor",title:"편집",role:"발행",duties:[{key:"report",title:"보고",task:"오늘 요약을 작성한다"}],
      subscriptions:[{kind:"event",name:"post.created",duty:"report"},{kind:"request",name:"post.review",duty:"report"}]}]}}};
  const [offer]=agentRecommendations(app);
  assert.deepEqual(offer.subscriptions?.map(s=>s.title),["새 글이 올라왔습니다.","글 검토 요청"]);
  assert.ok(!JSON.stringify(recommendedDuties(offer)).includes("올라왔습니다"));
});
