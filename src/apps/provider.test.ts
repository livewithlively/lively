import { test } from "node:test";
import assert from "node:assert/strict";
import { productAssetOwner, productToolOwner } from "./provider.js";
import { DEFAULT_HOOKS, DEFAULT_SKILLS } from "../org/delivery/default-content.js";
import { lockedSkillIds } from "../org/delivery/connect-skills.js";
import { selectProducts, type ProductChoice } from "./product-choices.js";
import { sliceGroups } from "./app-access-history.js";
import type { Group } from "./property-model.js";

test("기본 훅·스킬·서브에이전트 모두 담당을 가지며 보호 훅은 코어에 남는다",()=>{
  for (const h of DEFAULT_HOOKS) assert.ok(productAssetOwner("hook",h.id),h.id);
  for (const a of DEFAULT_SKILLS) assert.ok(productAssetOwner(a.kind,a.id),a.kind+"/"+a.id);
  for (const id of lockedSkillIds()) assert.equal(productAssetOwner("skill",id),"connect",id);
  assert.equal(productAssetOwner("hook","file-link-guard"),"core");
  assert.equal(productAssetOwner("hook","knowledge-recall"),"company-brain");
  assert.equal(productToolOwner("knowledge_get"),"company-brain");
  assert.equal(productToolOwner("task_set_status_v6"),"projects");
  assert.equal(productAssetOwner("skill","knowledge-recall"),null);
  assert.equal(productAssetOwner("skill","liv-connect-personal-app"),null);
});
test("앱의 상속·세부 선택·회수와 이전 판 거부에 동일한 판정을 쓴다",()=>{
  const row:ProductChoice={app:"company-brain",mode:"limit",live:true,tools:["knowledge_get"],assets:["hook:knowledge-recall"]};
  const choices=selectProducts([row],["connect"]);
  assert.equal(choices.tool("knowledge_get"),true);
  assert.equal(choices.tool("knowledge_save"),false);
  assert.equal(choices.tool("task_create_v6"),true);
  assert.equal(choices.asset("hook","knowledge-recall"),true);
  assert.equal(choices.asset("hook","knowledge-recall-stop"),false);
  assert.equal(choices.asset("hook","connect-turn-guard"),false);
  assert.equal(choices.asset("hook","file-link-guard"),true);
  assert.equal(choices.asset("skill","our-skill"),true);
  for(const r of [{...row,live:false},{...row,mode:"off" as const}]) {
    const pick=selectProducts([r],[]);
    assert.equal(pick.tool("knowledge_get"),false);
    assert.equal(pick.asset("hook","knowledge-recall"),false);
  }
  assert.equal(selectProducts([],[]).tool("knowledge_save"),true);
  assert.equal(selectProducts([],[]).asset("hook","knowledge-recall-stop"),true);
});
test("앱 속성의 두 번째 쪽은 권한 안에서 전체 건수와 이어 볼 수 있는지 정확히 보여 준다",()=>{
  const group=(kind:string,n:number)=>({kind,items:Array.from({length:n},(_,i)=>({name:String(i+1)}))});
  const groups:Group[]=[group("sessions",61),group("history",33),group("permissions_history",31),group("subscriptions",30),group("mcp",55)];
  sliceGroups(groups,2);
  assert.deepEqual(groups.map(g=>[g.kind,g.total,g.items.length,g.items[0]?.name,g.more]),[
    ["sessions",61,30,"31",true],["history",33,3,"31",false],["permissions_history",31,1,"31",false],
    ["subscriptions",30,0,undefined,false],["mcp",undefined,55,"1",undefined]]);
});
