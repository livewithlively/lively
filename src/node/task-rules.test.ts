// #6744 위탁 행에 적힌 규칙을 읽고 거는 자리(task-rules.ts). 행 번호(R)는 사양 엣지 표의 행이다.
//   실제 /mcp · 지식 저장 경로까지 이어지는지는 org/distill 의 pg-test 셋(distill-tools · distill-save · distill-parity)이 본다.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ceilingAlwaysLoad, mergeCeilings, parseTaskRules, resetTaskRuleCache, sessionTaskRules, taskHarnessArgs, taskToolCeiling,
  type Lookups, type RuleRow, type TaskRules,
} from "./task-rules.js";

const OLD: TaskRules = { mcpTools: ["old_tool"], harnessArgs: { claude: ["--old", "a"] }, save: { label: "옛 배치", requireSource: true } };
const NEW = { mcpTools: ["a_get", "b_save"], harnessArgs: { claude: ["--disallowedTools", "Task,Write"] }, save: { label: "새 배치", noReplace: true } };
type Task = RuleRow & { requester: string | null };
const fake = (o: { tasks?: Record<string, Task>; sessions?: Record<string, Array<RuleRow & { since: string | null }>>; fail?: Error; tenant?: () => string; now?: () => number } = {}) => {
  const calls = { task: 0, session: 0, legacy: 0 };
  const d: Lookups = {
    task: async (id) => { calls.task++; if (o.fail) throw o.fail; return o.tasks?.[id] ?? null; },
    sessionTasks: async (sid) => { calls.session++; if (o.fail) throw o.fail; return o.sessions?.[sid] ?? []; },
    legacy: async (marker) => { calls.legacy++; return String(marker ?? "").startsWith("cron:old") ? OLD : null; },
    now: o.now ?? (() => 1_000_000),
    tenant: o.tenant ?? (() => "t1"),
  };
  return { d, calls };
};

test("R1 — 행에 적힌 도구 목록이 상한이다: 머리글이 그 위탁 · 토큰 주인이 그 실행 계정일 때만", async () => {
  resetTaskRuleCache();
  const { d, calls } = fake({ tasks: { "42": { run_rules: NEW, requester_session: "cron:old#x", requester: "me" }, "43": { run_rules: null, requester_session: "delegate", requester: "me" } } });
  for (const h of ["42", ["42"], " 42 "]) assert.deepEqual(await taskToolCeiling(h, "me", d), NEW.mcpTools, JSON.stringify(h));
  assert.equal(calls.legacy, 0, "적힌 규칙이 있으면 옛 표식을 보지 않는다");
  assert.equal(await taskToolCeiling("42", "other", d), null, "다른 사람의 위탁");
  assert.equal(await taskToolCeiling("43", "me", d), null, "규칙 없는 위탁");
  assert.equal(await taskToolCeiling("99", "me", d), null, "없는 위탁");
  assert.equal(await taskToolCeiling("42", undefined, d), null, "토큰 주인을 모름");
  for (const bad of [undefined, "", "0", "-1", "4a", "1".repeat(19), "4 2", 42]) assert.equal(await taskToolCeiling(bad, "me", d), null, `머리글 ${JSON.stringify(bad)}`);
});

test("R2 — 칸이 빈 행은 옛 표식으로 본다(업데이트할 때 대기 중이던 작업)", async () => {
  resetTaskRuleCache();
  const old = { run_rules: null, requester_session: "cron:old#lane", requester: "me" };
  const { d } = fake({ tasks: { "7": old }, sessions: { s: [{ ...old, since: "2026-12-23T00:00:00Z" }] } });
  assert.deepEqual(await taskToolCeiling("7", "me", d), OLD.mcpTools);
  assert.deepEqual(await taskHarnessArgs({ ...old, harness: "claude" }, d), ["--old", "a"]);
  assert.deepEqual((await sessionTaskRules("s", d))?.rules, OLD);
});

test("R3 — 규칙은 적혀 있는데 도구 목록이 없으면 제한이 없다(옛 표식으로 되돌아가지 않는다)", async () => {
  resetTaskRuleCache();
  const { d } = fake({ tasks: { "7": { run_rules: { save: NEW.save }, requester_session: "cron:old", requester: "me" } } });
  assert.equal(await taskToolCeiling("7", "me", d), null);
});

test("R4 — 실행 인자는 그 하네스의 것만 붙는다 · 셸에 그대로 펼치면 안 되는 값이 섞이면 붙이지 않는다", async () => {
  const { d } = fake();
  assert.deepEqual(await taskHarnessArgs({ run_rules: NEW, harness: "claude" }, d), NEW.harnessArgs.claude);
  for (const harness of ["codex", "", null, undefined]) assert.deepEqual(await taskHarnessArgs({ run_rules: NEW, harness }, d), [], String(harness));
  assert.deepEqual(await taskHarnessArgs({ requester_session: "box-1", harness: "claude" }, d), [], "규칙 없는 위탁");
  for (const bad of ["a b", "$(x)", "a;b", "`x`", "a'b", "a\nb", ""]) {
    assert.deepEqual(await taskHarnessArgs({ run_rules: { harnessArgs: { claude: ["--x", bad] } }, harness: "claude" }, d), [], JSON.stringify(bad));
  }
});

test("R5 — 세션의 규칙: 가장 새 위탁 · 시작 시각 · «아니다» 는 담아 두지 않는다 · 찾은 것은 60초", async () => {
  resetTaskRuleCache();
  let now = 1_000_000;
  const at = "2026-12-23T01:02:03.000Z";
  const sessions: Record<string, Array<RuleRow & { since: string | null }>> = { s: [{ run_rules: null, requester_session: "cron:other", since: at }, { run_rules: NEW, since: at }] };
  const { d, calls } = fake({ sessions, now: () => now });
  const hit = await sessionTaskRules("s", d);
  assert.equal(hit?.rules.save?.label, "새 배치", "규칙 없는 새 행은 건너뛴다");
  assert.equal(hit?.since.toISOString(), at);
  await sessionTaskRules("s", d);
  assert.equal(calls.session, 1, "담아 둔다");
  now += 60_001;
  await sessionTaskRules("s", d);
  assert.equal(calls.session, 2, "60초가 지나면 다시 본다");
  assert.equal(await sessionTaskRules("late", d), null);
  sessions.late = [{ run_rules: NEW, since: at }];
  assert.ok(await sessionTaskRules("late", d), "행이 세션보다 늦게 적혀도 다음 호출이 알아본다");
  for (const none of ["", "  ", null, undefined]) assert.equal(await sessionTaskRules(none, d), null);
});

test("R6 — 조회 실패는 «걸지 않음» 이다", async () => {
  resetTaskRuleCache();
  const { d } = fake({ fail: Object.assign(new Error("relation does not exist"), { code: "42P01" }) });
  assert.equal(await taskToolCeiling("42", "me", d), null);
  assert.equal(await sessionTaskRules("s", d), null);
});

test("R7 — 도구 상한은 5분 담아 둔다 · 워크스페이스가 다르면 같은 번호라도 따로 본다", async () => {
  resetTaskRuleCache();
  let now = 1_000_000, tenant = "t1";
  const { d, calls } = fake({ tasks: { "42": { run_rules: NEW, requester: "me" } }, now: () => now, tenant: () => tenant });
  await taskToolCeiling("42", "me", d); await taskToolCeiling("42", "me", d);
  assert.equal(calls.task, 1);
  tenant = "t2"; await taskToolCeiling("42", "me", d);
  assert.equal(calls.task, 2, "다른 워크스페이스");
  tenant = "t1"; now += 5 * 60_000 + 1; await taskToolCeiling("42", "me", d);
  assert.equal(calls.task, 3, "5분이 지남");
});

test("R7b — 세션의 규칙도 워크스페이스마다 따로 담는다", async () => {
  resetTaskRuleCache();
  let tenant = "t1";
  const row = { run_rules: NEW, since: "2026-12-23T00:00:00Z" };
  const { d } = fake({ tenant: () => tenant });
  d.sessionTasks = async () => (tenant === "t1" ? [row] : []);
  assert.ok(await sessionTaskRules("s", d));
  tenant = "t2";
  assert.equal(await sessionTaskRules("s", d), null, "앞 워크스페이스의 규칙이 새지 않는다");
});

test("R8 — 행의 값이 모양과 다르면 그 칸만 없는 것으로 본다", () => {
  for (const v of [null, undefined, "x", 3, [], true]) assert.equal(parseTaskRules(v), null, JSON.stringify(v));
  assert.deepEqual(parseTaskRules({}), {});
  assert.deepEqual(parseTaskRules({ mcpTools: ["a", 1], harnessArgs: [], save: { requireSource: true } }), {}, "섞인 목록 · 배열 · 이름 없는 규약");
  assert.deepEqual(parseTaskRules({ mcpTools: [] }), { mcpTools: [] }, "빈 목록은 «아무것도 못 부름» 이다");
  assert.deepEqual(parseTaskRules({ save: { label: "배치", noReplace: true, shortReply: "yes" } })?.save, { label: "배치", requireSource: false, noReplace: true, shortReply: false, narrowOwnOnly: false });
});

test("R9 — 상한 합치기: 없음 · 하나 · 둘(겹치는 것만, 앞 상한의 순서)", () => {
  assert.equal(mergeCeilings(null, null), null);
  assert.equal(mergeCeilings(undefined, undefined), null);
  assert.deepEqual(mergeCeilings(["a", "b"], null), ["a", "b"]);
  assert.deepEqual(mergeCeilings(null, ["c"]), ["c"]);
  assert.deepEqual(mergeCeilings(["b", "a", "z"], ["a", "b", "c"]), ["b", "a"]);
  assert.deepEqual(mergeCeilings(["a"], []), [], "빈 상한은 아무것도 열지 않는다");
});

test("R10 — 상시 로드 표: 상한에 든 도구는 켠다(조직이 끈 것도) · 다른 설정은 둔다 · 원본은 안 바꾼다", () => {
  const base = new Map([["x", true], ["source_get", false]]);
  const m = ceilingAlwaysLoad(base, ["source_get", "knowledge_save"]);
  assert.deepEqual([...m].sort(), [["knowledge_save", true], ["source_get", true], ["x", true]]);
  assert.deepEqual([...base], [["x", true], ["source_get", false]], "원본이 바뀌었다");
  assert.deepEqual([...ceilingAlwaysLoad(undefined, ["a", "b"])], [["a", true], ["b", true]]);
  const same = ceilingAlwaysLoad(base, []);
  assert.deepEqual([...same], [...base]);
  assert.notEqual(same, base, "새 Map");
});
