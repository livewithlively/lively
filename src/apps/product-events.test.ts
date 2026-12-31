import test from "node:test";
import assert from "node:assert/strict";
import type { ProjectRow } from "../v6/project-store.js";
import { eventForTask, eventsForAssignees, productSubject, savedKnowledgeEvent } from "./product-events.js";

const task = { id: 46, status: "todo", status_category: "unstarted", name: "비공개 과업",
  description: "원문", updated_at: "2026-12-31T09:00:00Z", level:"task", parent_id:7 } as ProjectRow;

test("새 과업과 실제 수정 사건은 식별자와 상태만 전달하고 같은 판을 다시 보내도 같은 번호다", () => {
  const signal = eventForTask(null, task, 7)!;
  assert.equal(signal.name, "task.created");
  assert.deepEqual(signal.fields, {task_id:46,project_id:7,status:"todo"});
  assert.ok(!JSON.stringify(signal).includes("비공개"));
  assert.deepEqual(eventForTask(null, task, 7), signal);
  const after = { ...task, description: "후속 내용", updated_at: "2027-01-01" };
  assert.equal(eventForTask(task,after,7)?.name, "task.updated");
  assert.equal(eventForTask(task,{ ...task, updated_at:"2027-01-01" },7),null);
  assert.notEqual(eventForTask(task,after,7)?.event_id, eventForTask(task,{...after,updated_at:"2027-01-02"},7)?.event_id);
});
test("완료 전환과 기한 경과는 한 번만 발생하고 보관·삭제된 업무에서는 발생하지 않는다", () => {
  const done = { ...task, status:"done",status_category:"done",completed_at:"2026-12-31" };
  assert.equal(eventForTask(task,done,7)?.name,"task.completed");
  assert.equal(eventForTask(done,done,7),null);
  assert.equal(eventForTask(null,{...task,trashed_at:"now"},7),null);
  assert.equal(eventForTask(null,{...task,archived_at:"now"},7),null);
  assert.equal(eventForTask(null,{...task,level:"project"},7),null);
  const late = { ...task,due_date:"2026-12-31" };
  assert.equal(eventForTask(task,late,7,"2026-12-31"),null);
  assert.equal(eventForTask(task,late,7,"2027-01-01")?.name,"task.overdue");
  assert.equal(eventForTask(task,late,7,"2027-01-01")?.event_id,eventForTask(task,late,7,"2027-01-10")?.event_id);
  assert.equal(eventForTask(task,{...done,due_date:"2026-12-31"},7,"2027-01-10"),null);
});
test("외부에서 취소해 상태 칸이 done이 된 과업은 완료로 알리지 않는다", () => {
  const canceled = { ...task, status:"done",status_category:"canceled",status_raw:"취소" };
  const done = { ...task, status:"done",status_category:"done",status_raw:"완료" };
  assert.equal(eventForTask(task,canceled,7)?.name,"task.updated");
  assert.equal(eventForTask(done,canceled,7)?.name,"task.updated");
  assert.equal(eventForTask(canceled,done,7)?.name,"task.completed");
  assert.equal(eventForTask({...task,status_category:null},{...done,status_category:null},7)?.name,"task.completed");
});
test("담당에 새로 들어온 구성원만 맡은 것으로 만들고 끝난 과업과 그대로인 담당은 만들지 않는다", () => {
  const before = { ...task, assignee:"u1" };
  const after = { ...task, assignee:'["u1","agent-worker"]', assignees:["u1","agent-worker"], updated_at:"2027-01-01" };
  const [signal, ...rest] = eventsForAssignees(before,after,7);
  assert.deepEqual([signal.name,rest.length],["task.assigned",0]);
  assert.deepEqual(signal.fields,{task_id:46,project_id:7,status:"todo",assignee:"agent-worker"});
  assert.deepEqual(eventsForAssignees(before,after,7),[signal]);
  assert.notEqual(eventsForAssignees(before,{...after,updated_at:"2027-01-02"},7)[0].event_id,signal.event_id);
  assert.deepEqual(eventsForAssignees(after,{...after,assignees:["agent-worker","u1"],updated_at:"2027-01-02"},7),[]);
  assert.deepEqual(eventsForAssignees(null,after,7).map(s=>s.fields.assignee),["u1","agent-worker"]);
  for (const closed of [{status:"done",status_category:"done"},{status:"done",status_category:"canceled"},{status:"done",status_category:null},
    {trashed_at:"now"},{archived_at:"now"},{level:"project"}]) assert.deepEqual(eventsForAssignees(before,{...after,...closed} as ProjectRow,7),[]);
});
test("다른 앱, 혼합 식별자, 개인 기억과 잘못된 번호는 업무로 넘길 수 없다", () => {
  assert.deepEqual(productSubject("projects",{task_id:7}),{type:"task",id:7});
  assert.deepEqual(productSubject("company-brain",{knowledge_id:"guide"}),{type:"knowledge",id:"guide"});
  assert.deepEqual(productSubject("company-brain",{source_id:7}),{type:"source",id:7});
  for (const id of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1,"2",true]) assert.equal(productSubject("projects",{task_id:id}),null);
  const invalid: Array<Record<string,string|number>> = [{knowledge_id:"memory:private"},{knowledge_id:""},{source_id:7,knowledge_id:"guide"},{task_id:5},{source_id:-1}];
  for (const fields of invalid)
    assert.equal(productSubject("company-brain",fields),null);
  assert.equal(productSubject("projects",{task_id:5,source_id:2}),null);
  assert.equal(productSubject("manual",{task_id:7}),null);
  assert.equal(savedKnowledgeEvent("memory:private",1),null);
  assert.notEqual(savedKnowledgeEvent("guide",1)?.event_id,savedKnowledgeEvent("guide",2)?.event_id);
});
