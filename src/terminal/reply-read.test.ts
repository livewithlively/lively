import assert from "node:assert/strict";
import { test } from "node:test";
import { waitForReplyRead } from "./reply-read.js";

function example() {
  let time = 0;
  const starts: number[] = [];
  const queries: string[] = [];
  const ingest = { state: "done", mode: "collect", units: 2, partial: false };
  const flow = {
    now: () => time,
    wait: async (ms: number) => { time += ms; },
    busy: async () => time < 2500,
    start: async () => { starts.push(time); return {runId:"my-run", units:2}; },
    read: async (id: string) => {
      queries.push(id);
      return {state:"done" as const, ingest:time < 5100 ? {state:"running"} : ingest};
    },
  };
  return {flow, starts, queries, ingest};
}

test("정기 수집과 겹치면 기다린 뒤 내 요청으로 읽고 저장이 끝나야 답한다", async () => {
  const { flow, starts, queries } = example();
  assert.equal(await waitForReplyRead(flow, 2), true);
  assert.deepEqual(starts, [3000]);
  assert.deepEqual(queries, ["my-run", "my-run"]);
  assert.equal(await waitForReplyRead(example().flow, undefined), true);
});

test("일부 채널만 읽었거나 저장에 실패하면 최신 대화라고 알리지 않는다", async () => {
  for (const patch of [{state:"failed"}, {partial:true}, {mode:"listing"}, {units:1}]) {
    const { flow, ingest } = example();
    assert.equal(await waitForReplyRead({...flow,read:async()=>({state:"done",ingest:{...ingest,...patch}})}, 2),false);
  }
  assert.equal(await waitForReplyRead(example().flow, 3), false);
  assert.equal(await waitForReplyRead({...example().flow,read:async()=>({state:"done",ingest:null})},2),false);
});

test("계속 바쁘거나 응답이 없으면 읽기를 겹쳐 띄우지 않는다", async () => {
  const one = example();
  assert.equal(await waitForReplyRead({...one.flow, busy:async()=>true}, 2),false);
  assert.deepEqual(one.starts,[]);
  const two = example();
  assert.equal(await waitForReplyRead({...two.flow, read:async()=>({state:"running",ingest:null})},2),false);
  assert.equal(two.starts.length,1);
  assert.equal(await waitForReplyRead({...example().flow,start:async()=>{throw Error("example");}},2),false);
});
