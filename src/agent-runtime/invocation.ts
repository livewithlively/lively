import { AsyncLocalStorage } from "node:async_hooks";
import { manualWake, type Requester } from "./contract.js";

type ScheduleInvocation = "manual" | "schedule";
const source = new AsyncLocalStorage<ScheduleInvocation>();

/** 서버가 일정을 점유한 경로만 기록한다. 저장된 매개변수로 실행권이나 원인을 바꿀 수 없다. */
export function withScheduleInvocation<T>(manual:boolean, fn:()=>T):T {
  return source.run(manual ? "manual" : "schedule", fn);
}
export function scheduleInvocation() { return source.getStore() ?? null; }

type RecordedRequester = Requester & {invocation?:ScheduleInvocation};
export function requesterAtAdmission(input:Requester, event:string|null):RecordedRequester {
  const {invocation:_ignored,...requester} = input as RecordedRequester;
  if (requester.trigger !== "schedule") return requester;
  const invocation = manualWake(requester,event) ? "manual" : scheduleInvocation();
  return invocation ? {...requester,invocation} : requester;
}
