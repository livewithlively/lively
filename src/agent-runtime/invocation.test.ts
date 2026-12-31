import { test } from "node:test";
import assert from "node:assert/strict";
import { requesterAtAdmission, scheduleInvocation, withScheduleInvocation } from "./invocation.js";
import type { Requester } from "./contract.js";

const scheduled = {actor:{kind:"automation"},trigger:"schedule",createdBy:"operator",appId:null} as Requester;

test("예약의 지금 실행과 정시 실행이 겹쳐도 서로의 기록이나 실행권을 바꾸지 않는다", async () => {
  const values = await Promise.all([true,false].map(manual => withScheduleInvocation(manual, async () => {
    await new Promise(resolve => setImmediate(resolve));
    return requesterAtAdmission(scheduled, "cron:daily");
  })));
  assert.deepEqual(values.map(v=>v.invocation),["manual","schedule"]);
  assert.deepEqual(values.map(v=>v.trigger),["schedule","schedule"]);
  assert.equal(scheduleInvocation(),null);
});

test("관리자가 등록 업무를 직접 깨웠을 때의 시작 원인은 요청에서 바꿀 수 없다", () => {
  const wake = {...scheduled,asker:"admin",createdBy:null,invocation:"schedule" as const};
  assert.equal(requesterAtAdmission(wake,"wake:1").invocation,"manual");
  assert.equal(requesterAtAdmission(wake,"cron:1").invocation,undefined);
  const direct = {...wake,trigger:"manual" as const};
  assert.deepEqual(requesterAtAdmission(direct,"wake:2"),{...scheduled,trigger:"manual",asker:"admin",createdBy:null});
});
