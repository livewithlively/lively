import test from "node:test";
import assert from "node:assert/strict";
import { needsDutyNodeApproval } from "./duty-node.js";

const task = (key:string,node:string) => ({key,execution:{node}});
const before = {
  sponsor_member:"boss",
  run_setup:{node:"upper"},
  routines:[task("read","node:private"),task("report","workspace")],
};

test("같은 업무의 기존 승인과 상위에서 승인한 노드는 유지한다",()=>{
  for (const patch of [
    {routines:[task("read","node:private")]}, {routines:[task("new","node:upper")]},
    {routines:[task("read","workspace")]}, {name:"수정"}, {routines:[]},
  ]) assert.equal(needsDutyNodeApproval(before,patch),false);
});

test("책임자를 바꾸거나 새 업무에 컴퓨터를 추가하면 관리자가 판정한다",()=>{
  for (const patch of [
    {sponsor_member:"other"}, {routines:[task("read","node:other")]},
    {routines:[task("report","node:private")]}, {routines:[task("new","node:private")]},
    {run_setup:{node:"other"},routines:[task("new","node:other")]},
  ]) assert.equal(needsDutyNodeApproval(before,patch),true);
  assert.equal(needsDutyNodeApproval(null,{routines:[task("new","node:upper")]}),true);
  assert.equal(needsDutyNodeApproval(null,{routines:[task("new","workspace")]}),false);
});
