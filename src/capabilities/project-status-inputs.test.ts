// #6549 상태 값 통일 — 도구(MCP zod)·REST parse 가 todo | in_progress | done 을 받고, 옛 값 active 는 별칭으로 받는다. DB 없이 순수 검증.
//  실행: node node_modules/typescript-native/bin/tsc -p tsconfig.json && node dist/capabilities/project-status-inputs.test.js
//
//  사양 · 엣지 표(행마다 단언 하나 이상):
//   S1 task_set_status_v6 MCP 입력      todo · in_progress · done · active 를 받는다(종전 active|done 만 → «할 일» 로 못 되돌렸다)
//   S2 task_set_status_v6 REST parse    todo 를 400 없이 받는다 · 모르는 값은 400
//   S3 project_list_v6 상태 필터        todo · in_progress · done · active 를 받는다(종전 active|done 만)
//   S4 project_set_status_v6 MCP 입력   todo · in_progress · done · active 를 받는다 · 모르는 값은 거절
//   S5 normalizeStatus                  active → in_progress, 나머지 그대로
//   S6 statusFilterValues               in_progress · active 필터는 옛 active 행도 잡는다, todo · done 은 그 값만
//  ⚠ REST 경로는 zod 를 안 탄다(project-init-seam.test.ts 머리말) — 그래서 parse 를 따로 본다.
import assert from "node:assert/strict";
import { z } from "zod";
import { projectV6Capabilities } from "./projects-v6.js";
import { normalizeStatus, statusFilterValues } from "../v6/project-status.js";

let pass = 0;
const ok = (name: string) => { pass++; console.log(`ok  ${name}`); };

const cap = (name: string) => {
  const c = projectV6Capabilities.find((x) => x.name === name);
  assert.ok(c, `capability '${name}' 이 등록돼야 함`);
  return c!;
};
const accepts = (name: string, input: Record<string, unknown>): boolean =>
  z.object(cap(name).input as z.ZodRawShape).safeParse(input).success;
const restParse = (name: string, req: any) => ((cap(name).expose as any).rest[0]).parse(req);
const ALL = ["todo", "in_progress", "done", "active"];

// S1
for (const s of ALL) assert.ok(accepts("task_set_status_v6", { id: 1, status: s }), `task_set_status_v6 가 ${s} 를 받아야 함`);
assert.ok(!accepts("task_set_status_v6", { id: 1, status: "bogus" }), "task_set_status_v6 는 모르는 값을 거절");
ok("S1 task_set_status_v6 MCP 입력이 todo · in_progress · done · active 를 받는다");

// S2
assert.equal(restParse("task_set_status_v6", { params: { id: "7" }, body: { status: "todo" } }).status, "todo");
assert.equal(restParse("task_set_status_v6", { params: { id: "7" }, body: { status: "in_progress" } }).status, "in_progress");
assert.throws(() => restParse("task_set_status_v6", { params: { id: "7" }, body: { status: "bogus" } }), (e: any) => e?.status === 400);
ok("S2 task_set_status_v6 REST 가 todo · in_progress 를 받고 모르는 값은 400");

// S3
for (const s of ALL) assert.ok(accepts("project_list_v6", { status: s }), `project_list_v6 필터가 ${s} 를 받아야 함`);
assert.ok(!accepts("project_list_v6", { status: "bogus" }), "project_list_v6 필터는 모르는 값을 거절");
ok("S3 project_list_v6 상태 필터가 todo · in_progress · done · active 를 받는다");

// S4
for (const s of ALL) assert.ok(accepts("project_set_status_v6", { id: 1, status: s }), `project_set_status_v6 가 ${s} 를 받아야 함`);
assert.ok(!accepts("project_set_status_v6", { id: 1, status: "bogus" }), "project_set_status_v6 는 모르는 값을 거절");
ok("S4 project_set_status_v6 MCP 입력이 todo · in_progress · done · active 를 받는다");

// S5
assert.deepEqual(["active", "in_progress", "todo", "done"].map(normalizeStatus), ["in_progress", "in_progress", "todo", "done"]);
ok("S5 normalizeStatus — active 는 in_progress, 나머지는 그대로");

// S6
assert.deepEqual(statusFilterValues("in_progress").slice().sort(), ["active", "in_progress"]);
assert.deepEqual(statusFilterValues("active").slice().sort(), ["active", "in_progress"]);
assert.deepEqual(statusFilterValues("todo"), ["todo"]);
assert.deepEqual(statusFilterValues("done"), ["done"]);
ok("S6 statusFilterValues — 진행 중 필터는 옛 active 행도 잡는다");

console.log(`\n${pass} passed`);
