// 이 앱이 쓰는 lively 손잡이. 앱이 뜰 때 index.ts 가 한 번 채운다. 함수 안에서만 쓴다 — 파일을 읽는 동안에는 아직 비어 있다.
//  워크스페이스마다 다른 것은 담지 않는다. 지금 워크스페이스는 손잡이의 기능을 부를 때 정해진다.
import type { BuiltinLively } from "../../../../src/apps/builtin-contract.js";

type RecordCore = BuiltinLively["record"];

export let lively: BuiltinLively;
/** 기록 도구의 몸통이 함께 쓰는 것 — 줄마다 부르므로 이름 그대로 내놓는다. */
export let fail: RecordCore["fail"], missing: RecordCore["missing"], day: RecordCore["day"], actorOf: RecordCore["actorOf"];
export let agentByKey: RecordCore["agentByKey"], canSeeRecord: RecordCore["canSeeRecord"], steeredBy: RecordCore["steeredBy"];

export const useLively = (l: BuiltinLively): void => {
  lively = l;
  ({ fail, missing, day, actorOf, agentByKey, canSeeRecord, steeredBy } = l.record);
};
