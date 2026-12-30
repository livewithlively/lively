import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Capability } from "../../capabilities/types.js";
import { registerProducts, type Install } from "./registration.js";

const context = {registry:()=>new Map(),toInputSchema:(input:unknown)=>input};
const read = {name:"read"} as Capability, save = {name:"save"} as Capability;
const owner = (key:string)=>key==="read"?"company-brain":key==="save"?"projects":null;
const shared=({add}:Install)=>add(10,[read,save]);
test("공용 모듈의 구 주소 순서를 보전하고 앱의 등록 절차는 자기 기능만 받는다",()=>{
  assert.deepEqual(registerProducts(context,{projects:shared,"company-brain":shared},owner),[read,save]);
  assert.throws(()=>registerProducts(context,{projects:shared},owner),/다른 앱/);
  assert.throws(()=>registerProducts(context,{projects:({add})=>add(1,[save,save])},owner),/두 번/);
  assert.throws(()=>registerProducts(context,{projects:shared},()=>null),/등록할 앱/);
});
