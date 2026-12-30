import assert from "node:assert/strict";
import test from "node:test";
import { dependingApps } from "./app-contributions.js";
import { sliceGroups } from "./app-access-history.js";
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
