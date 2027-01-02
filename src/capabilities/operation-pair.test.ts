import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { pairedCapability } from "./operation-pair.js";
import { HttpError } from "../http-error.js";
import type { Capability } from "./types.js";
const cap: Capability = {
  name:"sample", title:"제목", description:"설명", input:{ count:z.number().int().positive() },
  strictInput:true, scope:"memory", expose:{mcp:true,rest:false}, handler:async args=>args,
};
test("도구만 있는 업무도 권한과 쓰기 분류를 유지하고 같은 입력을 받는 API를 제공한다",()=>{
  const paired = pairedCapability(cap);
  assert.ok(paired.expose.rest);
  assert.equal(paired.handler,cap.handler);
  assert.equal(paired.mutates,true);
  assert.equal(paired.scope,cap.scope);
  const mount = paired.expose.rest[0];
  assert.deepEqual(mount.paths,["/api/ui/operations/sample"]);
  const headers = {"idempotency-key":"new.1"};
  assert.deepEqual(mount.parse({headers,body:{count:2}} as never),{count:2});
  for (const body of [{count:"2"},{count:-2},{count:2,scope:"admin"}]) {
    assert.throws(()=>mount.parse({headers,body} as never),HttpError);
  }
  assert.equal(pairedCapability({...cap,mutates:false}).mutates,false);
  assert.equal(pairedCapability(paired),paired);
});
test("새 공통 API의 변경에는 발신자가 정한 번호가 필요하며 조회는 번호 없이 읽는다",()=>{
  const write = pairedCapability(cap), read = pairedCapability({...cap,mutates:false});
  assert.ok(write.expose.rest && read.expose.rest);
  const body={count:2}, mount=write.expose.rest[0];
  for (const key of [undefined, null, "", "a".repeat(129), "한 글", ["x","y"]]) {
    assert.throws(()=>mount.parse({headers:{"idempotency-key":key},body} as never),
      (e:unknown)=>e instanceof HttpError && e.status===400 && e.body?.code==="invalid_request_key");
  }
  for (const key of ["1","A".repeat(128)]) {
    assert.deepEqual(mount.parse({headers:{"idempotency-key":key},body} as never),body);
  }
  assert.deepEqual(read.expose.rest[0].parse({body} as never),body);
});
test("사람 전용이나 내부 전용 기능은 추가로 공개하지 않는다",()=>{
  const privateCap = {...cap,expose:{mcp:false,rest:false as const}};
  assert.equal(pairedCapability(privateCap),privateCap);
});
