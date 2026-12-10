// 에이전트 기록 서비스의 들머리(#5827) — 도구 구현을 등록부에 한 번 올리고, 밖에서 쓰는 것만 내보낸다.
//  능력(capabilities/record.ts) · 정기 작업 · 시험은 여기서 call() 을 받아 쓴다.
import { def } from "./service.js";
import { registerWrites } from "./tools-write.js";
import { registerReads } from "./tools-read.js";
import { registerDraw } from "./draw.js";
import { registerPlan } from "./tools-plan.js";

registerWrites(def);
registerReads(def);
registerDraw(def);
registerPlan(def);

export { call, allowInputs, toolNames, toolMeta, toolSource, traceRecordWrites, resetRecordColTypes, RecordError } from "./service.js";
export { READS_BY_LIST } from "./tools-write.js";
export type { RecordCallCtx, RecordCtx, Row, Surface, TraceRow } from "./service.js";
