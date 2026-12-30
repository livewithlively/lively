import test from "node:test";
import assert from "node:assert/strict";
import { transferNotice, turnTransition, type RunningTurn, type TurnNotice } from "./turn-life.js";

const active: RunningTurn = { state: "running", event: "01", agent: "liv", harness: "claude", node: "one", audience: "private" };
const submit = { ...active, action: "submit" as const, event: "02" };
const phase = (p: string): TurnNotice => ({ action: "phase", phase: p, event: active.event });

test("한 실행에 보충과 승인 결과를 합치고 같은 사건은 끝난 뒤에도 다시 받지 않는다", () => {
  assert.equal(turnTransition(null,submit), "start");
  assert.equal(turnTransition(active,submit), "supplement");
  assert.equal(turnTransition({ ...active, state: "waiting" },submit), "approval");
  assert.equal(turnTransition(active,{ ...submit, event: "01" }), "ignore");
  assert.equal(turnTransition(null,{ ...submit, repeated: true }), "ignore");
});
test("신규 요청은 서로 독립이고 응답은 앞선 요청의 상태에만 적용한다",()=>{
  const current={...active,request:"r1"};
  assert.equal(turnTransition(current,{...submit,request:"r2",kind:"request"}),"start");
  assert.equal(turnTransition({...current,state:"waiting"},{...submit,request:"r2"}),"start");
  assert.equal(turnTransition({...current,state:"finishing"},{...submit,request:"r2"}),"start");
  assert.equal(turnTransition(current,{...submit,request:"r1",kind:"supplement"}),"supplement");
  assert.equal(turnTransition({...current,state:"waiting"},{...submit,request:"r1",kind:"approval"}),"approval");
  assert.equal(turnTransition(current,{...submit,request:"r2",kind:"supplement"}),"ignore");
  assert.equal(turnTransition(current,{...submit,request:"r1",kind:"approval"}),"ignore");
  assert.equal(turnTransition(null,{...submit,request:"r1",kind:"supplement"}),"ignore");
  assert.equal(turnTransition(current,{action:"phase",request:"r2",phase:"idle"}),"ignore");
});
test("자리를 옮기거나 재시도하면 구간만 바꾼다. 끝난 일을 되살리지 않는다", () => {
  assert.equal(turnTransition(active,{ ...submit, harness: "codex" }), "move");
  for (const action of ["move","retry"] as const) {
    assert.equal(turnTransition(active,{ ...submit, action }), action);
    assert.equal(turnTransition(null,{ ...submit, action }), "ignore");
    assert.equal(turnTransition(active,{ ...submit, action, repeated: true }), "ignore");
  }
});
test("담당·공개 범위가 바뀌면 따로 기록한다", () => {
  assert.equal(turnTransition(active,{ ...submit, agent: null }), "replace");
  assert.equal(turnTransition(active,{ ...submit, audience: "group" }), "replace");
});
test("종료된 구간의 뒤늦은 신호는 현재 구간을 닫지 않는다", () => {
  for (const action of ["cancel","failed","done"] as const) {
    assert.equal(turnTransition(active,{ action, event: "old" }), "ignore");
    assert.equal(turnTransition(active,{ action }), action);
    assert.equal(turnTransition(null,{ action }), "ignore");
  }
  assert.equal(turnTransition(active, { action: "phase", event: "old", phase: "idle" }), "ignore");
  assert.equal(turnTransition(active,phase("waiting")), "waiting");
  assert.equal(turnTransition(active,phase("busy")), "ignore");
  assert.equal(turnTransition(active,phase("idle")), "done");
});
test("입력이 같아도 이동 전 시도의 마감은 옮겨 간 자리에서 그대로 이어지는 실행에 적용하지 않는다", () => {
  const moved = { ...active, attempt: "here" };
  assert.equal(turnTransition(moved,{ action:"phase",phase:"idle",event:active.event,attempt:"earlier" }),"ignore");
  assert.equal(turnTransition(moved,{ action:"phase",phase:"idle",attempt:"earlier" }),"ignore");
  assert.equal(turnTransition(moved,{ action:"phase",phase:"idle",event:active.event }),"ignore");
  assert.equal(turnTransition(moved,{ action:"phase",phase:"idle",event:active.event,attempt:"here" }),"done");
  assert.equal(turnTransition(active,{ action:"phase",phase:"idle",event:active.event }),"done");
});
test("같은 사람과 공개 범위를 유지한 이동만 확정한 다음 기록한다", () => {
  const attempt = {workspace:"workspace",conversation:"box-person-01927384",run:"box-person-01927384",identity:"person",
    audience:"private",harness:"claude",attempt:"first",account:"own",place:{kind:"node",id:"linux"}};
  const move = {id:"unique",stage:"running",created:123,from:attempt,
    to:{...attempt,attempt:"second",place:{kind:"central"}}} as unknown as Parameters<typeof transferNotice>[0];
  const record = transferNotice(move,"workspace");
  assert.ok(record && record.action === "move" && record.node === null && record.event === "move:unique");
  assert.equal(transferNotice({...move,lost:{at:123} as NonNullable<typeof move.lost>},"workspace")?.action,"retry");
  assert.equal(transferNotice({...move,stage:"stopped"},"workspace"),null);
  assert.equal(transferNotice(move,"different"),null);
  for (const changed of [{identity:"other"},{audience:"public"},{workspace:"over"},{conversation:"elsewhere"},{run:"c4"}]) {
    assert.equal(transferNotice({...move,to:{...move.to,...changed}},"workspace"),null);
  }
  assert.equal(transferNotice({...move,from:{...move.from,conversation:"c9"},to:{...move.to,conversation:"c9"}},"workspace"),null);
});

test("뒤에 남은 일과 종료를 막은 훅을 구분한다", () => {
  const idle = { action: "phase" as const, phase: "idle", bg: 1 };
  assert.equal(turnTransition(active,idle), "finishing");
  assert.equal(turnTransition(active,{ ...idle, waits: false }), "done");
  assert.equal(turnTransition(active,{ ...idle, hold: true }), "running");
  assert.equal(turnTransition({ ...active, state: "finishing" }, submit), "replace");
});
