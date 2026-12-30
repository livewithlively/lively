import {test} from "node:test";
import assert from "node:assert/strict";
import { runSettingsCapabilities } from "../capabilities/run-settings.js";
import { sessionInputFromBody } from "./session-launch.js";
import { requestMessage } from "../agent-runtime/entry-settings.js";
import type { LivelyUser } from "../context.js";
const user:LivelyUser={userId:"alice",email:"",scopes:["memory"],projects:[],tokenSource:"db"};
const input = {harness:"codex",agent_key:"liv",initialPrompt:"검토",session_assets:{tools:["knowledge_get"]},
  session_settings:{notes:"대화 메모"},request_settings:{response:"짧게"}};

test("등록된 생성 도구와 화면이 같은 입력을 받고 신원·원격 자격을 입력에서 지정할 수 없다",async()=>{
  const c=runSettingsCapabilities.find(c=>c.name==="session_create");
  assert.ok(c?.expose.mcp);
  assert.ok(c.expose.rest && c.expose.rest.some(route=>route.method==="POST" && route.paths.includes("/api/ui/sessions/create")));
  const {z}=await import("zod");
  const schema=z.object(c.input).strict();
  assert.equal(schema.safeParse(input).success,true);
  for (const override of [{agent_key:" "},{harness:"shell"},{credentials:{}},{identity:"other"},{preissued:{}},
    {purpose:"auxiliary"},{session_assets:{tools:["x*"]}},{request_settings:{identity:"member"}}]) {
    assert.equal(schema.safeParse({...input,...override}).success,false);
  }
  const first=sessionInputFromBody({},input,{...user,tokenSource:"session"});
  const later=sessionInputFromBody({},{...schema.parse(input),purpose:"work"},user);
  assert.equal(later.kind,first.kind);
  assert.deepEqual(later.sessionAssets,first.sessionAssets);
  assert.equal(later.agentKey,first.agentKey);
  assert.equal(later.initialPrompt,first.initialPrompt);
  const delivered=requestMessage(later.initialPrompt!,later.requestSettings);
  assert.equal(delivered.split("짧게").length,2);
  assert.equal(delivered.split("검토").length,2);
  assert.equal(requestMessage("다음"),"다음");
  assert.throws(()=>requestMessage(" ",later.requestSettings));
});

test("프로젝트·과업 대화는 대상과 공유 범위를 받고 프로젝트 없이 과업을 지정하거나 개인 루트를 덮어쓸 수 없다",async()=>{
  const c=runSettingsCapabilities.find(c=>c.name==="session_create");
  assert.ok(c);
  const {z}=await import("zod");
  const schema=z.object(c.input).strict();
  const project={...input,projectId:12,taskIds:[15,16],invites:["bob"],subpath:"src",restrictRead:true};
  assert.equal(schema.safeParse(project).success,true);
  assert.equal(schema.safeParse({...input,projectId:12,taskId:15}).success,true);
  for(const x of [{taskId:15},{taskIds:[15]},{projectId:12,rootKey:"other"},{projectId:12,taskId:15,taskIds:[16]}]){
    await assert.rejects(c.handler({...input,...x},user),e=>(e as {status?:number}).status===400);
  }
  await assert.rejects(c.handler(project,{...user,appId:"unsafe"}),e=>(e as {status?:number}).status===403);
});

test("앱·독립 업무·위임받은 토큰은 본인 이름으로 새 대화를 만들 수 없다",async()=>{
  const c=runSettingsCapabilities.find(c=>c.name==="session_create");
  assert.ok(c);
  for(const change of [{appId:"builder"},{appServer:true},{entrustedBy:"a"},{toolCeiling:[]},{run:{run:"r"}}]){
    await assert.rejects(c.handler(input,{...user,...change} as LivelyUser),e=>(e as {status?:number}).status===403);
  }
});
