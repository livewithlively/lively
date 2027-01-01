import test from "node:test";
import assert from "node:assert/strict";
import { chooseConnections, connectionRevision, type Connection } from "./handover.js";

const duty:Connection = {kind:"duty", key:"duty:daily", label:"보고서", on:true,
  reason:null, duty:"daily", handover:true, blocks_retirement:false};
const personal:Connection = {kind:"session",key:"session:active",label:"대화 2개",on:true,
  reason:null, handover:false, blocks_retirement:false};

test("확인한 연결만 한 번씩 옮기고 대화나 권한을 후임에게 넘기지 않는다",()=>{
  const connections=[duty,personal];
  assert.deepEqual(chooseConnections(connections,[duty.key]),[duty]);
  for (const selected of [[],[duty.key,duty.key],[duty.key,personal.key],["cron:unknown"],true,{}])
    assert.throws(()=>chooseConnections(connections,selected));
});

test("연결이나 실행 조건이 확인 뒤에 변경되면 같은 판으로 옮기지 않는다",()=>{
  const row={id:5, key:"review", routines:[{key:"daily",task_md:"인사"}]};
  const initial=connectionRevision(row,[duty]);
  assert.equal(initial,connectionRevision({...row},[{...duty}]));
  assert.notEqual(initial,connectionRevision(row,[{...duty,on:false}]));
  assert.notEqual(initial,connectionRevision({...row,routines:[{key:"daily",task_md:"평가"}]},[duty]));
});
