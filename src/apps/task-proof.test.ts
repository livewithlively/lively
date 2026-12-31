import assert from "node:assert/strict";
import test from "node:test";
import { checkProof, checklistRule, type Evidence } from "./task-proof.js";

const items = [{ id: 7, name:"증빙 첨부", done: true }, { id: 9, name:"결과 확인", done:true }];
const input: Evidence = {
  state:"done", assigned:true, canComplete:true, visible:true, hasResult:true,
  rule:checklistRule(items), items, unchanged:true, open:true,
};
test("권한이 있는 공동 담당의 증빙과 명시한 완료 기준을 함께 확인한다", () => {
  assert.deepEqual(checkProof(input), { proof:"completed", checks:2, total:2 });
  assert.equal(checkProof({...input,items:[...items].reverse()}).proof,"completed");
  assert.equal(checkProof({...input, open:false}).proof,"recorded");
});
test("단순 성공, 확인 미완, 빈 확인 목록, 항목 삭제·교체와 뒤늦은 설정 변경은 완료로 보지 않는다", () => {
  for (const patch of [{ rule:null }, { hasResult:false }, { unchanged:false }, { items:[] },
    { items:[items[0]] }, { items:[{...items[0], done:false}, items[1]] },
    { items:[{...items[0], name:"다른 요건"}, items[1]] }, { items:[...items, {id:25,name:"추가 확인",done:false}] },
    { rule:checklistRule([]),items:[] }]) {
    assert.equal(checkProof({...input,...patch}).proof,"review");
  }
});
test("공개 범위를 벗어난 실행과 취소, 실패, 배정 해제 및 권한 회수는 완료할 수 없다", () => {
  for (const k of ["visible","canComplete","assigned"] as const) {
    assert.equal(checkProof({...input,[k]:false}).proof,"restricted");
  }
  for (const state of ["cancelled","failed"]) assert.equal(checkProof({...input,state}).proof,"failed");
});
test("완료 권한을 확인하지 못한 결과는 제한이 아니라 검토로 남기고, 다른 까닭의 제한은 가리지 않는다", () => {
  const unknown={...input,canComplete:null};
  assert.deepEqual(checkProof(unknown),{proof:"review",checks:2,total:2});
  assert.equal(checkProof({...unknown,open:false}).proof,"recorded");
  for (const k of ["visible","assigned"] as const) assert.equal(checkProof({...unknown,[k]:false}).proof,"restricted");
});
test("구성원이 맡긴 검토는 맡은 담당이 과업의 담당자여도 결과만 남기고 완료하지 않는다", () => {
  const asked={...input,asked:true};
  for (const assigned of [true,false]) assert.deepEqual(checkProof({...asked,assigned}),{proof:"recorded",checks:2,total:2});
  for (const patch of [{canComplete:null},{canComplete:false},{unchanged:false},{open:false},{rule:null}]) assert.equal(checkProof({...asked,...patch}).proof,"recorded");
  assert.equal(checkProof({...asked,visible:false}).proof,"restricted");
  assert.equal(checkProof({...asked,state:"failed"}).proof,"failed");
});
