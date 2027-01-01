import assert from "node:assert/strict";
import { test } from "node:test";
import { waitForReplyRead } from "./reply-read.js";

function example() {
  let time = 0;
  const starts: number[] = [];
  const queries: string[] = [];
  const per_unit = [1,2].map(id=>({id,complete:true,conflicts:0,failed:0}));
  const ingest = { state: "done", mode: "collect", units: 2, partial: false, proof_held:0, per_unit };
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
  assert.equal(await waitForReplyRead(flow, 2), "updated");
  assert.deepEqual(starts, [3000]);
  assert.deepEqual(queries, ["my-run", "my-run"]);
  assert.equal(await waitForReplyRead(example().flow, undefined), "unconfirmed");
  const fresh = example();
  const per_unit = fresh.ingest.per_unit.map(row=>({...row,originals_confirmed:true}));
  const proposal = {...fresh.flow,read:async()=>({state:"done" as const,ingest:{...fresh.ingest,per_unit}})};
  assert.equal(await waitForReplyRead(proposal, undefined), "updated");
  per_unit[0].originals_confirmed = false;
  assert.equal(await waitForReplyRead(proposal, undefined), "unconfirmed");
});

test("일부 채널만 읽었거나 저장에 실패하면 최신 대화라고 알리지 않는다", async () => {
  for (const patch of [{state:"failed"}, {partial:true}, {mode:"listing"}, {units:1}]) {
    const { flow, ingest } = example();
    assert.equal(await waitForReplyRead({...flow,read:async()=>({state:"done",ingest:{...ingest,...patch}})}, 2), "unconfirmed");
  }
  assert.equal(await waitForReplyRead(example().flow, 3), "unconfirmed");
  assert.equal(await waitForReplyRead({...example().flow,read:async()=>({state:"done",ingest:null})},2), "unconfirmed");
});

test("계속 바쁘거나 응답이 없으면 읽기를 겹쳐 띄우지 않는다", async () => {
  const one = example();
  assert.equal(await waitForReplyRead({...one.flow, busy:async()=>true}, 2), "unconfirmed");
  assert.deepEqual(one.starts,[]);
  const two = example();
  assert.equal(await waitForReplyRead({...two.flow, read:async()=>({state:"running",ingest:null})},2), "unconfirmed");
  assert.equal(two.starts.length,1);
  assert.equal(await waitForReplyRead({...example().flow,start:async()=>{throw Error("example");}},2), "unconfirmed");
});

test("모든 단위에 저장 증거가 있어야 최신으로 본다", async () => {
  const {flow,ingest} = example();
  const [a,b] = ingest.per_unit;
  for (const patch of [{proof_held:1}, {per_unit:[]}, {per_unit:[a]}, {per_unit:[a,a]},
      ...[{conflicts:1}, {reason:"읽기 거부"}, {failed:1}, {complete:false}, {proof:"held"}, {originals_confirmed:false}]
        .map(diff=>({per_unit:[a,{...b,...diff}]}))]) {
    assert.equal(await waitForReplyRead({...flow,read:async()=>({state:"done",ingest:{...ingest,...patch}})}, 2), "unconfirmed",JSON.stringify(patch));
  }
});

test("마지막으로 읽은 결과가 늦으면 완료로 표시하지 않는다", async () => {
  const {flow,ingest}=example();
  assert.equal(await waitForReplyRead({...flow, read:async()=>{
    await flow.wait(90_000);
    return {state:"done",ingest};
  }}, 2), "unconfirmed");
});

test("확인, 실행 준비, 저장 중 어느 단계에서든 시한을 넘기면 다음 작업을 시작하지 않는다", async () => {
  for (const stage of ["direct","busy","start","read"]) {
    let release!: () => void;
    const held = new Promise<void>(r=>{release=r;});
    const {ingest} = example();
    const calls: string[]=[];
    const step = async (name:string) => {calls.push(name); if(stage===name)await held;};
    const result=waitForReplyRead({
      now: Date.now,
      direct: async()=>{await step("direct");return true;},
      busy: async()=>{await step("busy");return false;},
      start: async()=>{await step("start");return {runId:"one",units:2};},
      wait: async()=>{},
      read: async()=>{await step("read");return {state:"done",ingest};},
    },2,25);
    let fallbackFired = false;
    const fallback = setTimeout(()=>{fallbackFired=true;release();}, 400);
    try {
      assert.equal(await result,"unconfirmed",stage);
      assert.equal(fallbackFired,false,stage);
    } finally {clearTimeout(fallback); release();}
    await new Promise(r=>setImmediate(r));
    const order=["direct","busy","start","read"];
    assert.deepEqual(calls,order.slice(0,order.indexOf(stage)+1));
  }
});

test("주기 수집 전용인 계정은 새 실행을 요청하지 않는다", async () => {
  const {flow, starts}=example();
  assert.equal(await waitForReplyRead({...flow,direct:async()=>false},2),"periodic");
  assert.deepEqual(starts,[]);
});
