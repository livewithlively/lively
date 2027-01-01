import assert from "node:assert/strict";
import test from "node:test";
import { dependingApps } from "./app-contributions.js";
import { sliceGroups } from "./app-access-history.js";
import { addImpact, impactText, isBasicApp } from "./app-impact.js";
import type { Group } from "./property-model.js";

type Dep={app:string;min_version?:string};
const app=(id:string,...deps:Dep[])=>({id,version:"1.0.1",enabled:true,status:"active",manifest:{dependencies:deps}});

test("직접·간접 영향에서 중복과 순환, 꺼진 설치, 맞지 않는 판은 제외한다",()=>{
  const root=app("company-brain",{app:"feedback"});
  const trigger=app("review",{app:root.id,min_version:"1.0.1"});
  const both=app("feedback",{app:trigger.id},{app:root.id});
  const off={...app("unused",{app:root.id}),enabled:false};
  const next=app("next",{app:root.id,min_version:"1.1.0"});
  const last=app("log",{app:both.id});
  const rows=[root,last,off,trigger,both,next];
  assert.deepEqual(dependingApps(root.id,rows).map(r=>r.id),["review","feedback","log"]);
  assert.deepEqual(dependingApps(next.id,rows),[]);
  assert.deepEqual(dependingApps(root.id,rows.slice(1)),[]);
});

test("변경 대상이 한 화면을 넘어가면 전체 개수와 다음 결과를 알린다",()=>{
  const groups:Group[]=["subscriptions","dependents","sessions"].map(kind=>({kind,
    items:Array.from({length:61},(_,i)=>({name:String(i+1)}))}));
  sliceGroups(groups,2);
  for(const group of groups) {
    assert.equal(group.total,61);
    assert.equal(group.more,true);
    assert.equal(group.items[0].name,"31");
    assert.equal(group.items.at(-1)?.name,"60");
  }
});

test("멈추는 것은 종류와 건수로 적고 이름은 다섯 개까지, 볼 수 없는 항목은 건수만 적는다",()=>{
  assert.equal(impactText({label:"예약 작업",names:["주간 정리"],hidden:0}),"주간 정리");
  assert.equal(impactText({label:"예약 작업",names:[],hidden:2}),"볼 권한이 없는 항목 2건");
  assert.equal(impactText({label:"호출 규칙",names:["편집의 요약","편집의 요약","편집의 검토"],hidden:0}),"편집의 요약 2건, 편집의 검토");
  assert.equal(impactText({label:"열린 대화",names:["가","나","다","라","마","바","사"],hidden:1}),"가, 나, 다, 라, 마 외 2건, 볼 권한이 없는 항목 1건");
  const groups:Group[]=[];
  addImpact(groups,[{label:"담당 에이전트",names:["영업 담당"],hidden:1},{label:"열린 대화",names:[],hidden:3}]);
  assert.deepEqual(groups,[{kind:"impact",items:[{name:"담당 에이전트 2건",reason:"영업 담당, 볼 권한이 없는 항목 1건"},
    {name:"열린 대화 3건",reason:"볼 권한이 없는 항목 3건"}]}]);
});

test("기본 앱과 이름이 같아도 웍스에서 만든 앱은 붙인 대화와 배정한 담당만 센다",()=>{
  assert.equal(isBasicApp({id:"connect",source:{kind:"builtin"}} as never),true);
  assert.equal(isBasicApp({id:"connect",source:{kind:"upload"}} as never),false);
  assert.equal(isBasicApp({id:"distill",source:{kind:"builtin"}} as never),false);
});
