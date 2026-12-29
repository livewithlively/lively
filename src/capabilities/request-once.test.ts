import test from "node:test";
import assert from "node:assert/strict";
import { requestOnce, requestKeyFromMcp, parseRequestKey, type RequestLog } from "./request-once.js";
import { HttpError } from "../http-error.js";
import type { LivelyUser } from "../context.js";

const member = { userId:"member" } as LivelyUser;
function mock() {
  const rows = new Map<string,{ hash:string; state:"pending"|"finished"|"unknown" }>();
  const log: RequestLog = {
    async claim(k, hash) {
      const old = rows.get(k);
      if (old) return hash === old.hash ? old.state : "conflict";
      rows.set(k,{hash,state:"pending"});
      return "new";
    },
    async end(k,state) { rows.get(k)!.state = state; },
  };
  return { rows, log };
}
const code = (s:string) => (e:unknown) => e instanceof HttpError && e.status === 409 && e.body?.code === "request_"+s;
test("동시 중복과 입력 변경을 구분하고, 처리한 요청은 키 순서가 달라도 반복하지 않는다",async ()=>{
  const {rows,log} = mock();
  let effects = 0;
  const key = requestKeyFromMcp({_meta:{"lively/idempotencyKey":"test:13"}});
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  const send = (input:unknown) => requestOnce("work",member,input,key,async () => { effects++; await wait; return "ok"; },log);
  const text = "개인 자료 본문";
  const first = send({text,steps:[{a:1,b:2}]});
  await assert.rejects(send({steps:[{b:2,a:1}],text}),code("pending"));
  await assert.rejects(send({text,steps:[{b:2,a:3}]}),code("conflict"));
  open();
  assert.equal(await first,"ok");
  await assert.rejects(send({steps:[{b:2,a:1}],text}),code("finished"));
  assert.equal(effects,1);
  assert.doesNotMatch(JSON.stringify([...rows]),/개인 자료|member|test:13/);
});
test("같은 번호를 다른 사용자·앱·실행·기능과 섞지 않고, 결과를 모르면 다시 보내지 않는다",async ()=>{
  const {log} = mock();
  const send = (u:LivelyUser,name="work") => requestOnce(name,u,{x:1},"k", async() => true,log);
  await assert.rejects(requestOnce("work",member,{x:1},"k",async()=>{ throw Error("중단"); },log),/중단/);
  await assert.rejects(send(member),code("unknown"));
  assert.ok(await send({...member,userId:"another"}));
  assert.ok(await send({...member,appId:"notes"}));
  assert.ok(await send({...member,run:{ws:"w",run:"r2"}}));
  assert.ok(await send(member,"other"));
});
test("요청 번호가 없는 기존 요청과 조회는 기록하지 않고 잘못된 번호는 거절한다",async ()=>{
  const {log,rows} = mock();
  for (let i=0;i<2;i++) assert.equal(await requestOnce("x",member,{},undefined,async()=>i,log),i);
  assert.equal(rows.size,0);
  for (const k of ["", "한 글", "\r\n", "a".repeat(129),["x"],null]) assert.throws(()=>parseRequestKey(k),HttpError);
});
