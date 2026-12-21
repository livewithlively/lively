import assert from "node:assert/strict";
import { test } from "node:test";
import { resourceOwner, relayResources } from "./session-resources.js";
import type { LivelyUser } from "../context.js";

const user: LivelyUser = {userId:"me",email:"me@example.invalid",scopes:["memory"],projects:["*"]};
const ctx = {session:"box-me-00112233"};
const version = "c".repeat(32);
test("세션 헤더만으로 다른 사람·다른 실행·종료된 세션의 자원을 바꿀 수 없다",async()=>{
  const mine = async () => ({owner:"me"});
  const local = async () => null;
  assert.equal(await resourceOwner(user,ctx,mine,undefined,local),ctx.session);
  for (const row of [null,{owner:"other"},{owner:"me",kind:"task"},{owner:"me",exited_at:"yesterday"},{owner:"me",superseded_by:"next"}]) {
    await assert.rejects(resourceOwner(user,ctx,async()=>row,undefined,local));
  }
  assert.equal(await resourceOwner(user,ctx,async()=>({owner:"me",node_id:"win"}),undefined,local),null);
  await assert.rejects(resourceOwner(user,{...ctx,nested:true},mine));
  await assert.rejects(resourceOwner({...user,appId:"one"},ctx,mine));
  await assert.rejects(resourceOwner(user,ctx,mine,undefined,async()=>({note:"nested"})));
});
test("실행 토큰은 열린 작업의 세션으로만 연결한다",async()=>{
  const agent = {...user,run:{ws:"org",run:"r47"},tokenHashPrefix:"a".repeat(12)};
  assert.equal(await resourceOwner(agent,ctx,undefined,async (id,prefix)=>{
    assert.equal(id,47);assert.equal(prefix,agent.tokenHashPrefix);
    return "job-1-12341234";
  }),"job-1-12341234");
  await assert.rejects(resourceOwner(agent,ctx,undefined,async()=>null));
  await assert.rejects(resourceOwner({...agent,run:{...agent.run,grant:"g1"}},ctx));
});
test("자원 요청은 세션을 만들 수 없으며 기존 중계기 응답을 성공으로 보지 않는다",async()=>{
  const resize = {action:"resize" as const,memMb:700,version};
  const result = await relayResources([],ctx.session,resize,1024,async (_argv,req) => {
    assert.equal(req.noCreate,true);
    assert.equal(req.sessionId,ctx.session);
    assert.equal(req.resources?.version,version);
    return {container:"legacy",created:false};
  });
  assert.equal(result.status,"unsupported");
  const denied = await relayResources([],ctx.session,resize,512,async()=>{throw Error("not called");});
  assert.equal(denied.status,"limit");
  await assert.rejects(relayResources([],ctx.session,{...resize,version:undefined},1024));
  await assert.rejects(relayResources([],ctx.session,{action:"resize",version},1024));
  await assert.rejects(relayResources([],ctx.session,{action:"release",version,cpus:1},1024));
});
