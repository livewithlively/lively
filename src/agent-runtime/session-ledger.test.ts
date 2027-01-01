import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { withTenant } from "../org/tenant-context.js";
import { conversationPlan } from "./admission.js";
import { defaultGuide } from "./guidance.js";
import { currentWorkspaceId } from "./ports.js";
import {
  applyNotice, conversationAgent, eventRef, observeInput, observeRestore,
  observeTransfer, recordEntry, recordNotice, releaseEntry, sessionPurpose,
} from "./session-ledger.js";
import type { Transfer } from "./turn-transfer.js";
import { conversationReport } from "./settings-report.js";

const workspace = currentWorkspaceId(), owner = "lee", session = "chat-1";
const hash = (...v: unknown[]) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const state = {
  id: session, owner, harness: "claude", node_id: null, invites: ["kim", "cho", "kim"],
  project_id: 4, read_only: false, incognito: false,
};
const audience = hash(owner, ["cho", "kim"], 4);
const submit = { action: "submit", event: "msg-2", agent: null, harness: state.harness, node: null, audience } as const;
const running = {
  id: "run-1", agent_key: null, state: "running", current_event: hash(workspace, session, "msg-1"),
  audience, harness: state.harness, node_id: null, n: 2, started: 100,
};
function launch() {
  const result = conversationPlan({
    workspaceId: workspace, member: owner, sessionId: session, agentKey: null, source: "web",
    harness: state.harness, node: null, guide: defaultGuide(true), revision: "1", eventId: submit.event,
  });
  assert.ok(result.ok);
  return result.plan;
}

// 저장소가 돌려줄 행만 지정한다. 실행 판정, 설정 요약, 전이, 트랜잭션은 실제 함수를 거친다.
// 실제 행 잠금과 제약, 조건부 쓰기는 별도 데이터베이스 시험에서 확인한다.
function database(t: TestContext) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const answers = new Map<string, object | false>();
  const sessions = new Map<string, object>();
  const query = async (sql: string, args: unknown[] = []) => {
    sql = sql.trim().replace(/\s+/g, " ");
    calls.push({ sql, args });
    const row = (r?: object | false) => ({ rows: r ? [r] : [], rowCount: r ? 1 : 0 });
    for (const [match, result] of answers) if (sql.includes(match)) {
      if (result instanceof Error) throw result;
      return row(result);
    }
    if (sql.startsWith("SELECT * FROM org_session_state")) return row(sessions.get(String(args[0])));
    if (sql.startsWith("INSERT INTO session_run(")) return row({ id: "run-2" });
    if (sql.startsWith("INSERT INTO session_run_segment")) return row({ id: "seg-2", tracks: true });
    if (sql.startsWith("INSERT INTO session_entry")) return row({ session_id: args[0] });
    if (/^(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory|DELETE FROM session_entry|UPDATE session_run)/.test(sql)) return row();
    if (/FROM (org_session_agent|agent_default|agent_run_settings|org_session_assets|session_entry|session_run|team_member|org_task)\b/.test(sql)
      || /FROM session_run_segment\b|SELECT agent_record FROM org_runtime_config/.test(sql)) return row();
    assert.fail("예상하지 않은 저장소 요청 " + sql);
  };
  t.mock.method(itemsPool, "query", query);
  t.mock.method(itemsPool, "connect", async () => ({ query, release() {} }));
  const all = (match: string) => calls.filter(c => c.sql.includes(match)).map(c => c.args);
  function one(match: string) {
    const rows = all(match);
    assert.equal(rows.length, 1, match);
    return rows[0];
  }
  return {
    answers, sessions, calls, one, all,
    writes: () => calls.filter(c => /^(INSERT|UPDATE|DELETE)/.test(c.sql)).map(c => c.args),
    run: (r: object | false) => answers.set("FROM session_run r JOIN", r),
  };
}

test("접수와 실패 시 해제에 같은 소유자를 전달하고 위탁에는 안내를 중복 전달하지 않는다", async t => {
  const db = database(t);
  await recordEntry(launch(), "parent", "calendar");
  await recordEntry(launch(), null, null, undefined, "copied"); // 문답을 이어받은 대화의 번호
  await releaseEntry(session, owner);
  assert.deepEqual(db.writes(), [[session, owner, "web", "conversation", "parent", "calendar", null],
    [session, owner, "web", "conversation", null, null, "copied"], [session, owner]]);
  for (const [purpose, delegated, expected] of [["app", true, null], ["schedule", false, "schedule"], ["old", false, "conversation"]] as const) {
    db.answers.set("AS delegated", { delegated, purpose });
    assert.equal(await sessionPurpose(session, owner), expected);
  }
  assert.deepEqual(db.all("AS delegated"), Array(3).fill([session, owner]));
});

test("담당이 물러났으면 기본 담당으로 다시 시도하지 않는다. 명시한 담당이 없을 때만 기본값을 쓴다", async t => {
  const db = database(t);
  db.answers.set("FROM org_session_agent", { agent_key: "retired" });
  db.answers.set("FROM agent WHERE", { stage: "retired" });
  db.answers.set("FROM agent_default", { key: "liv" });
  assert.equal(await conversationAgent(session, owner), null);
  assert.deepEqual(db.all("FROM agent_default"), []);
  db.answers.delete("FROM org_session_agent");
  db.answers.set("FROM org_member", {id:owner,state:"active",kind:"human",scopes:["memory"]});
  db.answers.set("FROM agent WHERE", { stage: "working", sponsor_member: owner });
  assert.equal(await conversationAgent(session, owner), "liv");
  assert.deepEqual(db.all("FROM agent WHERE"), [["retired"], ["liv"]]);
});

test("읽기 전용·비공개·셸·로그인과 위탁 실행은 대화 장부에 쓰지 않는다", async t => {
  const db = database(t);
  for (const change of [{ read_only: true }, { incognito: true }, { harness: "shell" }, { kind: "login" }])
    await observeInput({ ...state, ...change }, "msg-1");
  assert.deepEqual(db.calls, []);
  await observeInput({ ...state, kind: "task" }, "msg-1");
  assert.equal(db.calls.length, 1);
  assert.deepEqual(db.one("FROM session_entry"), [session, owner]);
  // 노드가 알려 온 대화에는 종류가 없다. 위탁 기록의 대화 번호나 작업 폴더의 위탁 번호로 알아본다.
  const node = { ...state, node_id: "n1", dir: "/w/delegated/task-31/repo" };
  for (const task of [{ id: 31, session_id: session, requester: "kim" }, { id: 31, session_id: "다음 시도", requester: owner }]) {
    db.calls.length = 0; db.answers.set("FROM org_task", task);
    await observeInput(node, "msg-1");
    assert.deepEqual(db.one("FROM org_task"), [[session], [31]]);
    assert.deepEqual(db.writes(), []);
  }
  db.answers.set("FROM org_task", { id: 31, session_id: "다른 대화", requester: "kim" });
  await observeInput(node, "msg-1");
  assert.equal(db.one("INSERT INTO session_run(")[0], session, "다른 사람의 위탁 번호와 같은 폴더의 대화는 남긴다");
  db.calls.length = 0; db.answers.set("FROM org_task", { id: 31, session_id: session, requester: owner, over: true });
  await observeInput(node, "msg-1");
  assert.equal(db.one("INSERT INTO session_run(")[0], session, "위탁이 끝난 뒤 사람이 이어서 한 말은 남긴다");
  db.calls.length = 0; db.answers.set("SELECT source,parent_run", { source: "web", parent_run: null });
  await observeInput(node, "msg-1");
  assert.deepEqual(db.all("FROM org_task"), [], "접수 기록이 있으면 위탁 기록을 찾지 않는다");
});

test("접수표가 없는 기존 대화는 실행한 곳에서 출처를 고르고 잘못된 사건 값은 본문으로 남기지 않는다", async t => {
  const db = database(t);
  for (const local of [false, true]) {
    await observeInput(state, "전송된 원문", local);
    const run = db.one("INSERT INTO session_run(");
    assert.equal(run[3], local ? "local" : "project");
    assert.match(String(run[6]), /^[a-f0-9]{64}$/);
    assert.notEqual(run[6], hash(workspace, session, "전송된 원문"));
    assert.doesNotMatch(JSON.stringify(db.writes()), /전송된 원문/);
    db.calls.length = 0;
  }
});

test("첫 입력은 사건·참여자·실행 시도를 요약하고 접근을 확인할 수 없는 자산 수는 남기지 않는다", async t => {
  const db = database(t);
  const raw = "msg-2", attempt = "attempt-A";
  assert.equal(eventRef("a".repeat(128)), "a".repeat(128));
  for (const v of ["a".repeat(129), "본문 한 줄", "", {}, 42]) assert.equal(eventRef(v), undefined);
  db.answers.set("SELECT source,parent_run", { source: "project", parent_run: 77 });
  db.answers.set("FROM org_member",false);
  db.answers.set("FROM org_session_assets WHERE session_id", {
    memberId: owner, agentKey: null, ended: false,
    selection: { apps: ["private-app"], skills: [], tools: ["private-tool"] },
    applied: { apps: [{ state: "connected" }, { state: "revoked" }],
      active: ["skill", "skill", "command", "hook", "subagent"].map(kind => ({ kind, id: "private-asset" })) },
  });
  await observeInput(state, raw, false, attempt);
  const row = db.one("INSERT INTO session_run(");
  assert.deepEqual(row.slice(0, 4), [session, owner, null, "project"]);
  const event = hash(workspace, session, raw);
  assert.deepEqual(row.slice(6, 9), [event, audience, "77"]);
  const report = JSON.parse(String(row[9]));
  assert.equal(report.applied, undefined);
  assert.equal(report.sources.tools, "session");
  assert.deepEqual(db.one("INSERT INTO session_run_segment"), ["run-2", 1, session, "claude", null, "fork", event]);
  assert.deepEqual(db.one("SET attempt_ref"), ["seg-2", hash("attempt", workspace, session, attempt)]);
  assert.doesNotMatch(JSON.stringify(db.writes()), /private-|msg-2|attempt-A|kim|cho/);
});

test("담당이 있는 대화의 이력은 담당의 역할과 단계를 «해당 없음» 으로 적지 않는다",()=>{
  const told=(who:{agentKey:string|null;defaultAgent?:string|null})=>{
    const made=conversationPlan({workspaceId:workspace,member:owner,sessionId:session,source:"web",harness:"claude",node:null,
      guide:defaultGuide(true),revision:"1",prompt:"가려야 할 지시",...who});
    assert.ok(made.ok);
    return conversationReport(made.plan,true).decisions;
  };
  const rows=[34,35,36,55,56];
  for (const who of [{agentKey:"jun"},{agentKey:"liv",defaultAgent:"liv"}]) assert.deepEqual(rows.map(n=>told(who)[n]),Array(5).fill(["separate"]),who.agentKey);
  const none=told({agentKey:null});
  assert.deepEqual(rows.map(n=>none[n]),Array(5).fill(["absent"]));
  assert.deepEqual(none[62],["request"]);
});
test("이번 요청의 응답 방식은 그 이력에만 남고 미리보기와 같은 판 번호를 얻는다",async t=>{
  const db=database(t);
  const response="한 문장", responseRef=createHash("sha256").update(response).digest("hex");
  const plan=launch();
  await applyNotice(session,owner,{...submit,responseRef},plan);
  const report=JSON.parse(String(db.one("INSERT INTO session_run(")[9]));
  assert.equal(report.sources.response,"request");
  assert.deepEqual(report.decisions[61],["request"]);
  assert.deepEqual(report.decisions[62],["request"]);
  assert.ok(!JSON.stringify(report).includes(responseRef));
  assert.ok(!JSON.stringify(report).includes(response));
  const preview=conversationPlan({
    workspaceId:workspace,member:owner,sessionId:session,agentKey:null,source:"web",harness:state.harness,
    node:null,guide:defaultGuide(true),revision:"1",eventId:submit.event,prompt:"가려야 할 지시",request:{response},
  });
  assert.ok(preview.ok);
  const {conversationRevision}=await import("./settings-report.js");
  assert.equal(report.settingsRevision,conversationRevision(preview.plan.settings));
  assert.notEqual(report.settingsRevision,conversationRevision(plan.settings));
});

test("다른 웍스·세션·사용자·담당의 판정은 조회 전 거부하고, 오래된 선택은 요약에 넣지 않는다", async t => {
  const db = database(t), plan = launch();
  for (const other of [undefined, { ...plan, workspaceId: "else" }, { ...plan, sessionId: "else" },
    { ...plan, identity: { ...plan.identity, memberId: "else" } }, { ...plan, agentKey: "else" }])
    await assert.rejects(applyNotice(session, owner, submit, other), /다른 실행/);
  assert.deepEqual(db.calls, []);
  for (const diff of [{ memberId: "other" }, { agentKey: "other" }, { ended: true }]) {
    db.answers.set("FROM org_session_assets WHERE session_id", { memberId: owner, agentKey: null, ...diff });
    await applyNotice(session, owner, submit, plan);
    assert.equal(JSON.parse(String(db.one("INSERT INTO session_run(")[9])).applied, undefined);
    assert.equal(db.one("INSERT INTO session_run_segment")[5], "start");
    db.calls.length = 0;
  }
});

test("소유권이 바뀌거나 잠금 대기 중 복원·담당 변경이 일어났거나 이미 처리한 사건이면 다시 쓰지 않는다", async t => {
  const db = database(t);
  for (const [match, row] of [
    ["SELECT origin_id", { owner: "other" }], ["SELECT origin_id", { owner, continued_by: "new" }],
    ["SELECT 1 FROM session_entry", {}], ["FROM org_session_assets a WHERE", {}], ["FROM session_run_segment s JOIN", {}],
  ] as const) {
    db.answers.set(match, row);
    await applyNotice(session, owner, submit, launch());
    db.answers.delete(match);
  }
  assert.deepEqual(db.writes(), []);
  assert.equal(db.all("pg_advisory").length, 3);
  assert.deepEqual(db.one("FROM session_run_segment s JOIN"), [session, hash(workspace, session, submit.event)]);
});

test("대기 중 답과 실행 중 보충은 기존 구간에 쌓고, 수신자가 바뀌면 구간부터 닫는다", async t => {
  const db = database(t), plan = launch(), event = hash(workspace, session, submit.event);
  for (const [phase, approval] of [["waiting", 1], ["running", 0]] as const) {
    db.run({ ...running, state: phase });
    await applyNotice(session, owner, submit, plan);
    assert.deepEqual(db.writes(), [["run-1", event, approval, 1 - approval, false], ["run-1", event]]);
    db.calls.length = 0;
  }
  for (const [phase, ended] of [["running", "interrupted"], ["finishing", "done"]]) {
    db.run({ ...running, state: phase, audience: "other" });
    await applyNotice(session, owner, submit, plan);
    assert.deepEqual(db.writes().slice(0, 2), [["run-1"], ["run-1", ended]]);
    assert.equal(db.one("INSERT INTO session_run_segment")[0], "run-2");
    db.calls.length = 0;
  }
});

test("다른 시도의 보고는 버리고, 대기·마무리·취소·실패·종료를 현재 구간에만 반영한다", async t => {
  const db = database(t);
  db.run({ ...running, attempt_ref: hash("attempt", workspace, session, "seat") });
  const phase = { action: "phase", attempt: "seat", event: "msg-1" } as const;
  await applyNotice(session, owner, { ...phase, phase: "idle", attempt: "old" });
  await applyNotice(session, owner, { ...phase, phase: "idle", event: "late" });
  assert.deepEqual(db.writes(), []);
  await applyNotice(session, owner, { ...phase, phase: "waiting" });
  await applyNotice(session, owner, { ...phase, phase: "idle", bg: 2 });
  assert.deepEqual(db.writes(), [["run-1", "waiting"], ["run-1", "finishing"]]);
  for (const action of ["cancel", "failed", "done"] as const) {
    db.calls.length = 0;
    await applyNotice(session, owner, { action, event: "msg-1" });
    assert.deepEqual(db.writes(), [["run-1"], ["run-1", action === "cancel" ? "cancelled" : action]]);
  }
});

test("이동이 확정될 때만 원래 입력을 유지해 구간을 바꾸고 늦은 이동은 무시한다", async t => {
  const db = database(t);
  const from = {
    workspace, conversation: session, run: session, attempt: "a", place: { kind: "central" },
    identity: owner, account: "sample", audience, harness: "claude",
  } as const;
  const to = { ...from, attempt: "b", place: { kind: "node", id: "remote" } } as const;
  const move: Transfer = {
    id: "m1", from, to, request: { reason: "test", remaining: "", tools: [] }, stage: "running", created: 101,
    seat: { id: "slot", place: to.place, attempt: "b", expiresAt: 200 },
  };
  await observeTransfer({ ...move, stage: "reserved" });
  assert.deepEqual(db.calls, []);
  for (const change of [{ started: 102 }, { attempt_ref: "changed" }, { node_id: "other" }]) {
    db.run({ ...running, ...change });
    await observeTransfer(move);
  }
  assert.deepEqual(db.writes(), []);
  db.run({ ...running, attempt_ref: hash("attempt", workspace, session, "a") });
  await observeTransfer(move);
  assert.deepEqual(db.writes(), [
    ["run-1", running.current_event, 0, 0, true], ["run-1"],
    ["run-1", 3, session, "claude", "remote", "move", hash(workspace, session, "move:m1")],
    ["seg-2", hash("attempt", workspace, session, "b")],
  ]);
});

test("복원 시 소유자·수신자와 기존 대화를 확인하고 빈 세션에만 최초 실행을 잇는다", async t => {
  const db = database(t), next = "chat-2";
  const restore = () => observeRestore(session, next);
  db.sessions.set(session, { ...state, superseded_by: next });
  db.sessions.set(next, { ...state, id: next, owner: "other" });
  await restore();
  assert.deepEqual(db.all("BEGIN"), []);
  db.answers.set("SELECT * FROM session_entry", { source: "web", purpose: "conversation" });
  db.answers.set("SELECT id, agent_key, audience", running);
  db.sessions.set(next, { ...state, id: next, invites: [] });
  await restore();
  assert.deepEqual(db.writes(), [["run-1"], ["run-1", "interrupted"]]);
  db.calls.length = 0;
  db.sessions.set(next, { ...state, id: next, invites: ["kim", "cho"], created: 100 });
  db.answers.set("SELECT 1 FROM session_run WHERE", {});
  await restore();
  assert.deepEqual(db.writes(), []);
  db.calls.length = 0;
  db.answers.delete("SELECT 1 FROM session_run WHERE");
  db.answers.set("SELECT origin_id", { origin_id: session, owner });
  db.run(running);
  await restore();
  assert.deepEqual(db.all("pg_advisory").map(([key]) => JSON.parse(String(key))[2]), [session, next, session]);
  assert.deepEqual(db.all("INSERT INTO session_entry"), [
    [next, owner, "web", "conversation", null, null, null, session], [session, owner, "web", "conversation", next],
  ]);
  assert.deepEqual(db.one("INSERT INTO session_run_segment").slice(0, 6), ["run-1", 3, next, "claude", null, "retry"]);
});

test("구간을 기록하지 못하면 실행도 함께 되돌리고 원래 오류를 전한다", async t => {
  const db = database(t), failure = new Error("구간 쓰기 실패");
  db.answers.set("INSERT INTO session_run_segment", failure);
  await assert.rejects(applyNotice(session, owner, submit, launch()), e => e === failure);
  assert.equal(db.one("INSERT INTO session_run(")[0], session);
  assert.deepEqual(db.all("COMMIT"), []);
  assert.deepEqual(db.all("ROLLBACK"), [[]]);
});

test("같은 웍스·세션에서만 보고가 앞선 기록을 기다린다. 실패한 원문은 다음 보고나 로그에 남지 않는다", async t => {
  const order: string[] = [], warnings: unknown[][] = [];
  t.mock.method(logger, "warn", (...args: unknown[]) => warnings.push(args));
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const first = recordNotice(session, async () => {
    order.push("start");
    await wait;
    throw Object.assign(new Error("비공개 원문"), { code: "TEST" });
  });
  const next = recordNotice(session, async () => { order.push("next"); });
  try {
    await recordNotice("another", async () => { order.push("another"); });
    await withTenant({ id: "else", slug: "else" }, () => recordNotice(session, async () => { order.push("else"); }));
    assert.deepEqual(order, ["start", "another", "else"]);
  } finally {
    release();
    await Promise.all([first, next]);
  }
  assert.deepEqual(order, ["start", "another", "else", "next"]);
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0][0], { session, code: "TEST" });
  assert.doesNotMatch(JSON.stringify(warnings), /비공개 원문/);
});
