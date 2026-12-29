// 첫 지시 프로젝트를 만들면서 붙이기 — 다시 불러도 하나, 못 붙이면 남기지 않는다.
import assert from "node:assert/strict";
import { createAutoProject } from "./auto-project.js";
import { withTenant } from "../org/tenant-context.js";

const world = (o: { bound?: number; failBind?: "before" | "after" } = {}) => {
  const log: string[] = []; let bound = o.bound ?? 0; let next = 10;
  return { log, deps: {
    current: async () => (bound ? { id: bound } : null),
    create: async () => { log.push("create"); return { id: next++ }; },
    bind: async (id: number) => { log.push(`bind ${id}`); if (o.failBind === "before") throw new Error("403"); bound = id; if (o.failBind) throw new Error("node offline"); },
    remove: async (id: number) => { log.push(`remove ${id}`); },
  } };
};

{
  const w = world();
  const a = await createAutoProject("claude-x", w.deps), b = await createAutoProject("claude-x", w.deps);
  assert.deepEqual([a.project.id, a.bound, a.created, b.project.id, b.created], [10, true, true, 10, false]);
  assert.deepEqual(w.log, ["create", "bind 10"], "같은 세션이 다시 부르면 만들지 않는다");
}
{
  const w = world({ failBind: "before" });
  await assert.rejects(() => createAutoProject("claude-x", w.deps), /403/);
  assert.deepEqual(w.log, ["create", "bind 10", "remove 10"]);
}
{
  const w = world({ failBind: "after" });
  assert.deepEqual(await createAutoProject("claude-x", w.deps), { project: { id: 10 }, bound: true, created: true });
  assert.deepEqual(w.log, ["create", "bind 10"], "소속이 커밋된 뒤의 실패로 붙은 프로젝트를 지우지 않는다");
}
{
  const w = world();
  const [a, b] = await Promise.all([createAutoProject("claude-x", w.deps), createAutoProject("claude-x", w.deps)]);
  assert.deepEqual([a.project.id, b.project.id, w.log.filter((l) => l === "create").length], [10, 10, 1], "겹친 두 요청도 하나만 만든다");
}
{
  const w = world({ bound: 7 });
  const r = await createAutoProject("", w.deps);
  assert.deepEqual([r.project.id, r.bound, w.log], [10, false, ["create"]], "세션을 모르면 종전처럼 만들기만 한다");
}
{
  const a = world(), b = world();
  const inWorkspace = (id: string, w: typeof a) => withTenant({ id, slug: id }, () => createAutoProject("yoon|claude-x", w.deps));
  await Promise.all([inWorkspace("ws-a", a), inWorkspace("ws-b", b)]);
  assert.deepEqual([a.log, b.log], [["create", "bind 10"], ["create", "bind 10"]], "구성원과 세션의 id 가 같아도 워크스페이스가 다르면 합치지 않는다");
}
console.log("auto-project tests: 6 passed");
