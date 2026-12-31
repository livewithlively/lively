// #6933. 하네스는 사람이 답변을 멈춘 것을 알려 오지 않는다. 멈춘 요청이 이력에 «실행 중»으로 남아 담당 변경을 막지 않는지, 정말 일하는 요청은 닫지 않는지 본다.
// 가짜 컴퓨터를 실제 접속 경로로 붙여 대화 원문을 읽게 한다. 실제 하네스가 원문에 적는 줄은 transfer-artifacts.test가 본다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocket } from "ws";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const D = new URL("../../dist", import.meta.url).href;
const [{ itemsPool, withTx }, { setupNodeUpgrade, nodeSupports, nodeSessionRow }, { NODE_OPS, NODE_WS_PATH, PROTO_VER }, watch, ledger] = await Promise.all(
  ["/db/client.js", "/node/registry.js", "/node/protocol.js", "/agent-runtime/execution-watch.js", "/agent-runtime/session-ledger.js"].map((f) => import(D + f)));

const P = "stopped-" + process.pid, PC = P + "-pc", sql = async (s, a = []) => (await itemsPool.query(s, a)).rows, wait = (ms) => new Promise((f) => setTimeout(f, ms));
const until = async (what, ok, ms = 8_000) => { for (const end = Date.now() + ms;; await wait(50)) { const v = await ok(); if (v) return v; if (Date.now() > end) throw Error("오지 않는 상태: " + what); } };
const clean = async () => {
  await sql("DELETE FROM session_run WHERE owner=$1", [P]);
  for (const [t, c] of [["session_entry", "owner"], ["org_session_state", "owner"], ["org_node", "owner_member"], ["auth_token", "user_id"], ["org_member", "id"]]) await sql(`DELETE FROM ${t} WHERE ${c}=$1`, [P]);
};
const server = createServer(); setupNodeUpgrade(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
watch.bindExecution();

// 그 컴퓨터의 대화 원문. 세션마다 글을 바꾸면 하네스가 적은 것이 된다. mute에 넣은 세션은 읽지 못한다.
const text = new Map(), mute = new Set(), gone = new Set(), listed = new Map();
let ws;
async function computer() {
  const token = "lvk_" + randomUUID().replaceAll("-", ""), hash = createHash("sha256").update(token).digest("hex");
  await sql("INSERT INTO auth_token(token_hash,user_id,label,scopes) VALUES ($1,$2,$3,'[]')", [hash, P, "node:" + PC]);
  await sql("INSERT INTO org_node(id,name,owner_member,token_hash) VALUES ($1,$1,$2,$3)", [PC, P, hash]);
  ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`, { headers: { authorization: "Bearer " + token } });
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.t !== "req") return;
    const say = (data) => ws.send(JSON.stringify({ t: "res", id: m.id, ok: true, data }));
    if (m.op === "gone") return say(gone.has(m.args.id));
    if (m.op !== "exec") return say({});
    if (m.args.op !== "read") return say({ at: Date.now(), ok: true, marked: false });
    if (mute.has(m.args.session)) return ws.send(JSON.stringify({ t: "res", id: m.id, ok: false, error: "읽지 못했다" }));
    const b = Buffer.from(text.get(m.args.session) ?? "");
    say({ at: Date.now(), size: b.length, data: b.subarray(m.args.offset, m.args.offset + m.args.len).toString("base64") });
  });
  await once(ws, "open");
  ws.send(JSON.stringify({ t: "hello", ver: PROTO_VER, caps: [...NODE_OPS], harnesses: ["claude", "codex"], platform: "darwin" }));
  await until("붙음", () => nodeSupports(PC, "exec"));
}
/** 목록에 오르는 그 세션의 줄. 마지막 보고(phase)와 화면이 말하는 것(working)을 정한다. */
async function snapshot(id, harness, phase, o = {}) {
  listed.set(id, { id, owner: P, invites: [], label: "일", harness, kind: "human", agentState: "offline", working: phase === "busy", awaiting: phase === "waiting",
    lastReport: { phase, at: Math.floor(Date.now() / 1000) - (o.ago ?? 0), ...(phase === "idle" ? { bg: 0, wake: 0, cron: 0 } : {}) }, ...o.row });
  ws.send(JSON.stringify({ t: "state", sessions: [...listed.values()] }));
  await until("목록", () => nodeSessionRow(PC, id)?.lastReport?.phase === phase);
}

const J = (o) => JSON.stringify(o) + "\n";
const cx = (type, o = {}) => J({ type: "event_msg", payload: { type, ...o } });
const cl = (type, said, o = {}) => J({ type, uuid: randomUUID(), timestamp: new Date(Date.now() - (o.ago ?? 0)).toISOString(), message: { role: type, content: [{ type: "text", text: said }], ...(o.stop ? { stop_reason: o.stop } : {}) } });
const CUT = "[Request interrupted by user]";

let n = 0;
async function box(harness, o = {}) {
  const id = `box-${P}-${++n}`, conv = randomUUID();
  await sql("INSERT INTO org_session_state(id,owner,harness,node_id,claude_session_id,root_key,subpath) VALUES ($1,$2,$3,$4,$5,'shared','')", [id, P, harness, PC, o.conv === false ? null : conv]);
  await sql("INSERT INTO session_entry(session_id,owner,source,purpose) VALUES ($1,$2,'web','conversation')", [id, P]);
  const st = { id, owner: P, harness, node_id: PC, invites: [], project_id: null, kind: "human", app_id: null, read_only: false, incognito: false };
  return {
    id,
    ask: (event, link = harness === "codex" ? { request: event } : {}) => ledger.observeInput(st, event, false, undefined, link),
    phase: (phase, event, o2 = {}) => ledger.applyNotice(id, P, { action: "phase", phase, ...(event ? { event, request: event } : {}), ...o2 }),
    runs: () => sql(`SELECT state,settings->>'closed' AS why,ended_at IS NOT NULL AS over,
      (SELECT bool_and(ended_at IS NOT NULL) FROM session_run_segment s WHERE s.run_id=r.id) AS cut FROM session_run r WHERE session_id=$1 ORDER BY id`, [id]),
    states: async function () { return (await this.runs()).map((r) => r.state).join(); },
    free: () => withTx((db) => ledger.lockAgentChange(db, id, P)),
    /** 요청이 그만큼 전에 들어왔다. */
    age: (sec) => sql("UPDATE session_run SET updated_at=now()-make_interval(secs=>$2) WHERE session_id=$1 AND ended_at IS NULL", [id, sec]),
  };
}
let failed = 0, hook = false;
const test = async (name, f) => { try { await f(); console.log("ok " + name); } catch (e) { failed++; console.error("not ok " + name, e); } };

try {
  await clean();
  await sql("INSERT INTO org_member(id,display_name,state,kind) VALUES ($1,$1,'active','human')", [P]);
  // 대화를 기록하는 조직이다. 기록하지 않기로 한 세션의 원문은 읽지 않는다.
  hook = (await sql("INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled) VALUES ('session-log-capture','기록','Stop','all','x','x',true) ON CONFLICT DO NOTHING RETURNING id")).length > 0;
  await computer();
  await Promise.all([
    test("코덱스에서 답변을 멈추면 다음 부탁을 기다리지 않고 그 요청을 중단으로 닫아 담당을 바꿀 수 있다", async () => {
      const s = await box("codex"), asked = cx("task_started") + cx("user_message", { message: "긴 일" });
      text.set(s.id, asked);
      await s.ask("t1");
      assert.equal(await s.free(), false, "답변하는 중에는 바꾸지 않는다");
      text.set(s.id, asked + cx("turn_aborted"));
      await watch.stopPressed(s.id);
      await until("닫힘", async () => (await s.states()) === "interrupted");
      assert.deepEqual(await s.runs(), [{ state: "interrupted", why: "stopped", over: true, cut: true }]);
      assert.equal(await s.free(), true);
    }),
    test("승인을 묻는 턴을 거부해도 같다", async () => {
      const s = await box("claude"), asked = cl("user", "지워 줘", { ago: 20_000 });
      text.set(s.id, asked);
      await s.ask("m1"); await s.phase("waiting");
      text.set(s.id, asked + cl("user", "[Request interrupted by user for tool use]"));
      await watch.stopPressed(s.id);
      await until("닫힘", async () => (await s.states()) === "interrupted");
    }),
    test("다른 뜻으로 친 Esc에는 하던 요청을 닫지 않는다", async () => {
      const s = await box("codex"), t = await box("claude");
      text.set(s.id, cx("task_started") + cx("user_message", { message: "긴 일" })); text.set(t.id, cl("user", "긴 일", { ago: 9_000 }) + cl("assistant", "하는 중", { stop: "tool_use" }));
      await s.ask("t1"); await t.ask("m1");
      await Promise.all([watch.stopPressed(s.id), watch.stopPressed(t.id)]); await wait(6_500);
      assert.deepEqual([await s.states(), await t.states()], ["running", "running"]);
    }),
    test("클로드에서 줄 서 있던 말이 이어서 돌면 하던 요청을 닫지 않는다", async () => {
      const s = await box("claude"), cut = cl("user", "긴 일", { ago: 9_000 }) + cl("user", CUT);
      text.set(s.id, cut);
      await s.ask("m1"); await s.ask("m2");
      void wait(1_200).then(() => text.set(s.id, cut + cl("user", "줄 서 있던 말")));
      await watch.stopPressed(s.id); await wait(6_500);
      assert.equal(await s.states(), "running");
    }),
    test("클로드가 답하기 전에 취소한 말은 취소로 닫는다", async () => {
      const s = await box("claude");
      text.set(s.id, cl("user", "아 잠깐", { ago: 1_000 }));
      await s.ask("m1");
      await watch.stopPressed(s.id);
      await until("닫힘", async () => (await s.states()) === "cancelled");
    }),
    test("턴 번호가 없는 하네스도 멈춘 뒤 보낸 말은 새 요청으로 적는다. 일하는 사이 보낸 말은 하던 요청에 잇는다", async () => {
      const s = await box("claude"), t = await box("claude"), asked = cl("user", "긴 일", { ago: 20_000 });
      text.set(s.id, asked + cl("user", CUT)); text.set(t.id, asked + cl("assistant", "하는 중", { stop: "tool_use" }));
      for (const x of [s, t]) { await x.ask("m1"); assert.equal(await watch.cutBefore(x.id), false, "방금 보낸 말은 아직 원문에 없을 수 있다"); await x.age(10); }
      assert.deepEqual([await watch.cutBefore(s.id), await watch.cutBefore(t.id)], [true, false]);
      await s.ask("m2", { cut: true }); await t.ask("m2", { cut: false });
      assert.deepEqual([await s.states(), await t.states()], ["interrupted,running", "running"]);
    }),
    test("구판이 남긴 요청은 하네스가 쉬는 것이 확인되면 담당을 바꾸기 전에 닫는다. 완료로 적지 않는다", async () => {
      const s = await box("codex"), done = cx("task_started") + cx("user_message", { message: "앞일" }) + cx("turn_aborted") + cx("task_started") + cx("user_message", { message: "뒷일" }) + cx("task_complete");
      text.set(s.id, done);
      await s.ask("t1", { request: "t1", kind: "request" }); await s.ask("t2", { request: "t2", kind: "request" }); await s.phase("idle", "t2");
      await snapshot(s.id, "codex", "idle");
      await watch.settleTurns(s.id, P);
      assert.equal(await s.states(), "running,done", "방금 보낸 요청은 보고가 뒤따를 수 있다");
      await s.age(30);
      await watch.settleTurns(s.id, "다른 사람");
      assert.equal(await s.states(), "running,done", "대화를 연 사람의 요청만 본다");
      await watch.settleTurns(s.id, P);
      assert.deepEqual(await s.runs(), [{ state: "interrupted", why: "quiet", over: true, cut: true }, { state: "done", why: null, over: true, cut: true }]);
      assert.equal(await s.free(), true);
    }),
    test("일하는 중이거나 확인하지 못하면 오래된 요청이라도 그대로 둔다", async () => {
      const [work, silent, fresh, unknown] = await Promise.all([box("codex"), box("codex"), box("codex"), box("codex", { conv: false })]); // 끝은 목록에도 없고 대화 번호도 모른다
      const turn = cx("task_started") + cx("user_message", { message: "긴 일" });
      text.set(work.id, turn); text.set(silent.id, turn + cx("task_complete")); text.set(fresh.id, turn + cx("task_complete")); mute.add(silent.id);
      for (const x of [work, silent, fresh, unknown]) { await x.ask("t1"); await x.age(900); }
      await snapshot(work.id, "codex", "busy", { ago: 900, row: { working: false } }); await snapshot(silent.id, "codex", "busy", { ago: 900, row: { working: false } });
      await snapshot(fresh.id, "codex", "busy", { ago: 5 });
      for (const x of [work, silent, fresh, unknown]) { await watch.settleTurns(x.id, P); assert.equal(await x.states(), "running"); assert.equal(await x.free(), false); }
    }),
    test("끝났다는 보고를 잃었어도 원문의 마지막 턴이 끝났거나 화면이 입력을 기다리거나 하네스가 꺼졌으면 닫는다", async () => {
      const [lost, screen, quit, off, blank] = await Promise.all([box("codex"), box("claude"), box("claude"), box("claude"), box("codex", { conv: false })]);
      text.set(lost.id, cx("task_started") + cx("user_message", { message: "긴 일" }) + cx("task_complete"));
      for (const x of [lost, screen, quit, off, blank]) { await x.ask("t1"); await x.age(900); }
      await snapshot(blank.id, "codex", "idle");
      await snapshot(lost.id, "codex", "busy", { ago: 120 }); await snapshot(screen.id, "claude", "busy", { ago: 60, row: { working: false } });
      await snapshot(quit.id, "claude", "busy", { ago: 900, row: { agentState: "exited" } }); gone.add(off.id);
      for (const [why, x] of [["원문이 끝났다", lost], ["화면이 기다린다", screen], ["AI를 껐다", quit], ["세션이 없다", off], ["대화 번호를 모르지만 쉰다고 알렸다", blank]]) { await watch.settleTurns(x.id, P); assert.equal(await x.states(), "interrupted", why); }
    }),
  ]);
} finally {
  await clean().catch((e) => console.error(e));
  if (hook) await sql("DELETE FROM org_hook WHERE id='session-log-capture'");
  ws?.terminate(); server.close(); await itemsPool.end();
}
if (failed) process.exit(1);
