import {test} from "node:test";
import assert from "node:assert/strict";
import { moveRequest } from "./session-move.js";
import { assessMove, requestTransfer, transferAtBoundary } from "../agent-runtime/transfer-control.js";
import type { Attempt } from "../agent-runtime/turn-transfer.js";

const from:Attempt={place:{kind:"node",id:"mac"},identity:"me",account:"member",workspace:"ws",conversation:"c1",run:"r1",attempt:"a1",audience:"private",harness:"claude"};
const detail={reason:"필요 파일",remaining:"검증을 계속한다"};
test("특정 컴퓨터를 지정하면 증설하거나 다른 노드로 대체하지 않는다",async()=>{
  const host={relayAvailable:async()=>true,resizeAvailable:async()=>true};
  assert.equal(await assessMove(from,moveRequest({...detail,destination:"central",tools:["browser"]}),host),"move");
  assert.equal(await assessMove(from,moveRequest({...detail,destination:"mac"}),host),"already-here");
  assert.equal(await assessMove(from,moveRequest({...detail,destination:"win",memMb:512}),host),"move");
  assert.equal(await assessMove(from,moveRequest({...detail,tools:["browser"]}),host),"use-relay");
  assert.equal(await assessMove(from,moveRequest({...detail,memMb:1024}),host),"use-resize");
  assert.throws(()=>moveRequest(detail));
});
test("지원하는 실행기가 없는 배포에서는 원래 완료 처리를 유지한다",async()=>{
  assert.deepEqual(await requestTransfer("box-own",undefined,"me",moveRequest({...detail,destination:"central"})),{status:"unsupported"});
  assert.equal(await transferAtBoundary({session:"box-own"}),false);
  assert.equal(await transferAtBoundary({job:1}),false);
});
