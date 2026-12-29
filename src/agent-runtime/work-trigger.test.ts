import { test } from "node:test";
import { strict as assert } from "node:assert";
import { editTrigger, matchTrigger, selectTargets, signalSchema, type TriggerRow, type TriggerSpec } from "./work-trigger.js";

const mandatory = { kind:"event", app:"news", name:"posted", duty:"collect" } as const;
const m = { provides:{ events:[{key:"posted",title:"등록"}], requests:[{key:"digest",title:"요약"}] } };
const current = { app: { id:"news", installed_at:"today", enabled:true, status:"active", version:"1", manifest:m }, allowed:true,
  duties:[{ key:"collect", enabled:true }, { key:"audit", enabled:true }, { key:"off", enabled:false }] };
const make = (patch = {}) => editTrigger(null, { ...mandatory, ...patch }, current);
const source = (patch = {}) => signalSchema.parse({ kind:"event", name:"posted", event_id:"one", fields:{ channel:"공지", urgent:true }, ...patch });
const row = (spec: TriggerSpec, name: string): TriggerRow => ({ spec, key:name, revision:1, agent_key:"worker", locked:false, archived:false });
test("승인된 앱과 담당의 업무라면 추가 위임 없이 새 호출 규칙을 켤 수 있다", () => {
  const spec = make();
  assert.equal(spec.enabled,true);
  assert.equal(spec.delay_seconds,0);
  assert.equal(editTrigger(spec,{ enabled:false },{ ...current, app:null, allowed:false }).enabled,false);
  assert.equal(editTrigger(spec,{ delay_seconds:45 },current).delay_seconds,45);
  assert.equal(make({kind:"request",name:"digest"}).kind,"request");
});
test("선언과 할당이 있는 호출만 허용한다. 비용·권한·수신자는 설정으로 우회할 수 없다", () => {
  for (const patch of [{ name:"typo" }, { duty:"absent" }, { duty:"off" }, { kind:"request" }, { delay_seconds:-1 }, { delay_seconds:86401 },
    { retries:6 }, { daily_limit: 25 }, { callback:"dm" }, { actor:"other" }, { app:"other" }, { tools:["db"] }, { match:{ bad:[1] } }]) {
    assert.throws(() => make(patch), JSON.stringify(patch));
  }
  for (const c of [{ ...current, allowed:false }, { ...current, app:null }, { ...current, app:{...current.app,enabled:false} }]) {
    assert.throws(() => editTrigger(null, mandatory, c));
  }
});
test("동일 사건은 업무 하나에 한 번만, 다른 업무와 다른 웍스의 사건은 독립 처리한다", () => {
  const r = [row(make(),"a"),row(make({ delay_seconds:10 }),"b"),row(make({ duty:"audit" }),"c")];
  const one = selectTargets("ws1",current.app,source(),r);
  assert.equal(one.length,2);
  assert.equal(one[0].target.key,"a");
  assert.equal(new Set(one.map(x=>x.id)).size,2);
  assert.deepEqual(selectTargets("ws1",current.app,source(),r),one);
  assert.notEqual(selectTargets("ws2",current.app,source(),r)[0].id,one[0].id);
  assert.notEqual(selectTargets("ws1",{ ...current.app,installed_at:"next" },source(),r)[0].id,one[0].id);
  assert.equal(selectTargets("ws1",current.app,source(),r.map(t => ({...t,archived:true}))).length,0);
});
test("값과 자료형이 모두 일치하는 사건만 전달한다", () => {
  const t = make({ match:{channel:"공지",urgent:true} });
  assert.ok(matchTrigger(t,source()));
  assert.ok(!matchTrigger(t,source({ fields:{ channel:"공지",urgent:"true" } })));
  assert.ok(!matchTrigger(t,source({ fields:{} })));
  assert.ok(!matchTrigger({ ...t, enabled:false },source()));
  assert.throws(()=>source({ fields:{constructor:"bad"} }));
  assert.throws(()=>source({ reply:"another" }));
  assert.throws(()=>source({ fields:{ text:"x".repeat(5000) } }));
});
test("답을 요청하는 업무는 담당이 한 명일 때만 시작한다", () => {
  const request = make({ kind:"request",name:"digest" });
  const call = source({ kind:"request",name:"digest" });
  assert.throws(()=>selectTargets("ws1",current.app,call,[]));
  assert.throws(()=>selectTargets("ws1",current.app,call,[row(request,"a"),row({...request,duty:"audit"},"b")]));
  assert.equal(selectTargets("ws1",current.app,call,[row(request,"a")]).length,1);
});
