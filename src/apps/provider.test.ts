import { test } from "node:test";
import assert from "node:assert/strict";
import { productAssetOwner, productToolOwner, withProvider } from "./provider.js";
import { DEFAULT_HOOKS, DEFAULT_SKILLS } from "../org/delivery/default-content.js";
import { lockedSkillIds } from "../org/delivery/connect-skills.js";
import { selectProducts, type ProductChoice } from "./product-choices.js";
import { createOptionalAppGate } from "./optional-package-gate.js";
import { features } from "./providers/definitions.js";
import { PRODUCT_PACKAGES } from "./product-packages.js";
import { sliceGroups } from "./app-access-history.js";
import type { Group } from "./property-model.js";

test("기본 훅·스킬·서브에이전트 모두 담당을 가지며 보호 훅은 코어에 남는다",()=>{
  for (const h of DEFAULT_HOOKS) assert.ok(productAssetOwner("hook",h.id),h.id);
  for (const a of DEFAULT_SKILLS) assert.ok(productAssetOwner(a.kind,a.id),a.kind+"/"+a.id);
  for (const id of lockedSkillIds()) assert.equal(productAssetOwner("skill",id),"connect",id);
  assert.equal(productAssetOwner("hook","file-link-guard"),"core");
  // 대화에 연결한 모든 앱의 안내를 전하는 훅이다. 담당에서 에이전트 앱을 빼도 다른 앱의 안내는 남아야 한다.
  assert.equal(productAssetOwner("hook","session-apps-inject"),"core");
  assert.equal(productAssetOwner("skill","sensitive-data-filter"),"company-brain");
  assert.equal(productAssetOwner("skill","mcp-vetting"),"agent-record");
  for (const id of ["blind-diff-review","pin-sources","spec-failfirst-test"]) assert.equal(productAssetOwner("skill",id),"core",id);
  assert.equal(productAssetOwner("hook","knowledge-recall"),"company-brain");
  assert.equal(productToolOwner("knowledge_get"),"company-brain");
  assert.equal(productToolOwner("task_set_status_v6"),"projects");
  assert.equal(productAssetOwner("skill","knowledge-recall"),null);
  assert.equal(productAssetOwner("skill","liv-connect-personal-app"),null);
});
test("기본 스킬과 훅에만 제공 앱의 이름을 붙인다",()=>{
  const titles=withProvider([{id:"knowledge-recall"},{id:"source-citation",kind:"skill"},{id:"file-link-guard"},{id:"chrome-ops",kind:"skill",source:"workspace"},
    {id:"our-hook"},{id:"source-citation",kind:"command"},{id:"knowledge-recall",app_id:"crm"},{id:"knowledge-recall",agent_key:"jina"},
    {id:"chrome-ops",kind:"skill",source:"app:crm"}]).map(a=>a.provider_title);
  assert.deepEqual(titles,["컴퍼니 브레인","컴퍼니 브레인","라이블리","웹 브라우저",undefined,undefined,undefined,undefined,undefined]);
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
test("끈 앱의 도구는 관문과 같은 판정으로 닫고, 사람이 뺀 앱은 전부 닫는다",async()=>{
  const names=Object.values(features).flatMap(f=>[...f.features]).filter(name=>productToolOwner(name) && !productToolOwner(name)!.startsWith("core:"));
  assert.ok(names.length>300);
  for (const app of PRODUCT_PACKAGES.filter(p=>p.install!=="required").map(p=>p.key)) {
    const open=new Set((await createOptionalAppGate(async id=>id!==app).visibleTools(names.map(name=>({name})))).map(t=>t.name));
    const stopped=selectProducts([],[app]);
    assert.deepEqual(names.filter(n=>stopped.tool(n)!==open.has(n)),[],app);
    const mine=names.filter(n=>productToolOwner(n)===app);
    assert.ok(mine.length,app);
    const left=selectProducts([{app,live:true,mode:"off",tools:[],assets:[]}],[]);
    assert.deepEqual(mine.filter(n=>left.tool(n)),[],app+" 담당에서 뺀 앱");
  }
  const connect=selectProducts([],["connect"]);
  for (const name of ["bridge_post","org_connect_status","me_oauth_disconnect","me_credential_delete","org_slack_disconnect"]) assert.equal(connect.tool(name),true,name);
  for (const name of ["slack_send_message","google_drive_search","github_get_issue"]) assert.equal(connect.tool(name),false,name);
});
test("앱 속성의 두 번째 쪽은 권한 안에서 전체 건수와 이어 볼 수 있는지 정확히 보여 준다",()=>{
  const group=(kind:string,n:number)=>({kind,items:Array.from({length:n},(_,i)=>({name:String(i+1)}))});
  const groups:Group[]=[group("sessions",61),group("history",33),group("permissions_history",31),group("subscriptions",30),group("mcp",55)];
  sliceGroups(groups,2);
  assert.deepEqual(groups.map(g=>[g.kind,g.total,g.items.length,g.items[0]?.name,g.more]),[
    ["sessions",61,30,"31",true],["history",33,3,"31",false],["permissions_history",31,1,"31",false],
    ["subscriptions",30,0,undefined,false],["mcp",undefined,55,"1",undefined]]);
});
