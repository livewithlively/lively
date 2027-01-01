// #6933. 보낸 예약을 하네스가 받았다는 보고가 없으면 그 요청이 «실행 중»으로 남아 담당 변경을 막는다. 정해진 시간 뒤 까닭과 함께 닫는지,
// 늦게 온 보고가 다시 실행하지 않고 그 이력만 바로잡는지 본다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const D = new URL("../../dist", import.meta.url).href;
const [{ itemsPool, withTx }, watch, ledger, { deliverScheduled, reportScheduled }, { dispatchSweeps }] = await Promise.all(
  ["/db/client.js", "/agent-runtime/execution-watch.js", "/agent-runtime/session-ledger.js", "/agent-runtime/dispatched-turn.js", "/sessions/sweep-targets.js"].map((f) => import(D + f)));
const P = "unheard-" + process.pid, sql = async (s, a = []) => (await itemsPool.query(s, a)).rows;
const clean = async () => {
  await sql("DELETE FROM session_run WHERE owner=$1", [P]);
  for (const t of ["session_entry", "org_session_state"]) await sql(`DELETE FROM ${t} WHERE owner=$1`, [P]);
};
let n = 0;
async function box(harness = "claude") {
  const id = `box-${P}-${++n}`, sent = [];
  await sql("INSERT INTO org_session_state(id,owner,harness,root_key,subpath) VALUES ($1,$2,$3,'shared','')", [id, P, harness]);
  await sql("INSERT INTO session_entry(session_id,owner,source,purpose) VALUES ($1,$2,'web','conversation')", [id, P]);
  const st = { id, owner: P, harness, node_id: null, invites: [], project_id: null, kind: "human", app_id: null, read_only: false, incognito: false };
  return {
    id, sent,
    fire: (send = async (m) => { sent.push(m); }) => deliverScheduled({ id, owner: P, harness, projectId: null, invites: [] }, "예약한 일", send),
    ask: (event, link = {}) => ledger.observeInput(st, event, false, undefined, link),
    told: (request, phase, o = {}) => reportScheduled(id, o.who ?? P, { request, phase, harness: o.harness ?? harness, ...o }),
    runs: () => sql(`SELECT 's'||r.id AS run,r.source,r.state,r.settings->>'closed' AS why,r.settings->>'delivery' AS delivery,r.ended_at IS NOT NULL AS over,
      (SELECT string_agg((s.ended_at IS NOT NULL)::text,',' ORDER BY s.n) FROM session_run_segment s WHERE s.run_id=r.id) AS segments
      FROM session_run r WHERE r.session_id=$1 ORDER BY r.id`, [id]),
    free: () => withTx((db) => ledger.lockAgentChange(db, id, P)),
    age: (minutes) => sql(`UPDATE session_run SET updated_at=now()-make_interval(mins=>$2),started_at=LEAST(started_at,now()-make_interval(mins=>$2))
      WHERE session_id=$1 AND ended_at IS NULL`, [id, minutes]),
  };
}
const closed = { state: "interrupted", why: "no_receipt", delivery: "delivered", over: true, segments: "true" };
const pick = ({ state, why, delivery, over, segments }) => ({ state, why, delivery, over, segments });

let failed = 0;
const test = async (name, run) => { try { await run(); console.log("ok " + name); } catch (e) { failed++; console.log("not ok " + name, e); } };
try {
  await clean();
  await test("원격 컴퓨터를 쓰지 않는 웍스에서도 닫을 요청이나 세지 못한 요청이 있으면 정비가 돈다", async () => {
    // 다른 시험이 남긴 임대와 요청이 있으면 언제나 도는 것으로 보인다. 조회하는 거래 안에서만 지우고 되돌린다.
    const alone = async (text) => { const db = await itemsPool.connect(); try {
      await db.query("BEGIN"); for (const t of ["org_execution_transfer", "org_execution_lease"]) await db.query("DELETE FROM " + t);
      await db.query("DELETE FROM session_run WHERE owner<>$1", [P]); return await db.query(text);
    } finally { await db.query("ROLLBACK").catch(() => {}); db.release(); } };
    const due = async () => { const ran = []; await dispatchSweeps([{ key: "execution-move" }], (job) => ran.push(job.key), alone); return ran.length === 1; };
    const idle = async (what) => assert.equal(await due(), false, what);
    await idle("임대도 요청도 없다"); const x = await box();
    await x.fire(); assert.equal(await due(), true, "받았다는 보고를 기다리는 지시");
    await sql("UPDATE session_run SET started_at=now()-interval '2 days' WHERE session_id=$1", [x.id]); await idle("하루가 지난 지시는 그 대화를 다시 쓸 때 닫는다");
    const [{ id: queued }] = await sql("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES ($1,1,'앱이 보낸 글','queued') RETURNING id", [x.id]);
    await sql("UPDATE session_run SET settings=settings||jsonb_build_object('outbox',$2::bigint) WHERE session_id=$1", [x.id, queued]); await idle("대기열에서 기다리는 글은 하루가 넘어도 그대로 둔다");
    await sql("UPDATE org_session_outbox SET status='failed' WHERE id=$1", [queued]); assert.equal(await due(), true, "하루가 넘어 보내지 못한 것이 된 글");
    await sql("DELETE FROM org_session_outbox WHERE id=$1", [queued]); assert.equal(await due(), true, "하루가 넘어 지운 글");
    await sql("UPDATE session_run SET settings=settings-'outbox' WHERE session_id=$1", [x.id]);
    await sql("UPDATE session_run SET settings=settings||'{\"delivery\":\"received\"}' WHERE session_id=$1", [x.id]); await idle("하고 있는 요청에는 할 일이 없다");
    await sql("UPDATE session_run SET source='local' WHERE session_id=$1", [x.id]); assert.equal(await due(), true, "컴퓨터에서 직접 연 대화의 요청");
    await sql("UPDATE session_run SET state='done',ended_at=now()-interval '1 minute' WHERE session_id=$1", [x.id]); assert.equal(await due(), true, "방금 끝나 아직 세지 못한 요청");
    await sql("UPDATE session_run SET settings=settings||'{\"counted\":true}' WHERE session_id=$1", [x.id]); await idle("다 센 요청");
    await clean();
  });
  await test("받았다는 보고가 없는 예약은 정해진 시간 뒤 까닭과 함께 닫혀 담당을 바꿀 수 있다", async () => {
    const [old, fresh, heard] = [await box(), await box(), await box()];
    for (const x of [old, fresh, heard]) await x.fire();
    const { request_id } = await heard.fire();
    await heard.told(request_id, "busy");
    for (const x of [old, heard]) await x.age(11);
    assert.equal(await old.free(), false);
    await watch.sweepExecution();
    assert.deepEqual((await old.runs()).map(pick), [closed]);
    assert.equal(await old.free(), true);
    assert.deepEqual((await fresh.runs()).map((r) => [r.state, r.delivery]), [["running", "delivered"]], "방금 보낸 예약은 기다린다");
    assert.deepEqual((await heard.runs()).map((r) => [r.state, r.why]), [["interrupted", "no_receipt"], ["running", null]], "받아서 하는 중인 요청은 오래 걸려도 닫지 않는다");
    await watch.sweepExecution();
    assert.deepEqual([old.sent.length, fresh.sent.length, heard.sent.length], [1, 1, 2], "다시 보내지 않는다");
  });
  await test("보내다가 서버가 다시 떠서 접수에 멈춘 요청도 닫는다", async () => {
    const x = await box();
    let arrived; const stuck = new Promise((f) => { arrived = f; });
    const sending = x.fire(() => new Promise((_, no) => arrived(no)));
    const fail = await stuck;
    assert.equal((await x.runs())[0].delivery, "accepted");
    await x.age(11);
    await watch.sweepExecution();
    assert.deepEqual((await x.runs()).map(pick), [{ ...closed, delivery: "accepted" }]);
    fail(new Error("연결이 끊겼습니다")); await assert.rejects(sending, /연결이 끊겼/);
    assert.equal((await x.runs())[0].state, "interrupted", "뒤늦은 실패가 닫힌 이력을 바꾸지 않는다");
  });
  await test("늦게 받은 예약은 다시 보내지 않고 그 이력을 이어서 적는다", async () => {
    const x = await box("codex"), { request_id, run } = await x.fire();
    await x.age(11); await watch.sweepExecution();
    assert.equal(await x.told(request_id, "busy"), true);
    assert.deepEqual((await x.runs()).map((r) => [r.run, ...Object.values(pick(r))]), [[run, "running", null, "received", false, "false"]]);
    assert.equal(await x.free(), false, "이제 하는 중이므로 담당을 바꾸지 못한다");
    await x.told(request_id, "waiting"); assert.equal((await x.runs())[0].state, "waiting");
    await x.told(request_id, "busy"); await x.told(request_id, "idle");
    assert.deepEqual((await x.runs()).map(pick), [{ state: "done", why: null, delivery: "received", over: true, segments: "true" }]);
    assert.equal(x.sent.length, 1);
  });
  await test("끝 보고만 늦게 오면 완료로, 맡긴 작업이 남았으면 마무리 중으로 바로잡는다", async () => {
    for (const [phase, o, want] of [["idle", {}, ["done", null, "received", true, "true"]], ["idle", { bg: 2 }, ["finishing", null, "received", false, "false"]],
      ["idle", { hold: true }, ["running", null, "received", false, "false"]], ["waiting", {}, ["waiting", null, "received", false, "false"]]]) {
      const x = await box(), { request_id } = await x.fire();
      await x.age(11); await watch.sweepExecution();
      await x.told(request_id, phase, o);
      assert.deepEqual(Object.values(pick((await x.runs())[0])), want, JSON.stringify([phase, o]));
    }
  });
  await test("다른 사람이나 다른 하네스의 보고, 이미 실패나 취소로 끝난 예약의 보고는 이력을 되살리지 않는다", async () => {
    const x = await box(), { request_id } = await x.fire();
    await x.age(11); await watch.sweepExecution();
    for (const o of [{ who: "다른 사람" }, { harness: "codex" }]) assert.equal(await x.told(request_id, "busy", o), false);
    assert.deepEqual((await x.runs()).map(pick), [closed]);
    const y = await box(), stopped = await y.fire();
    await ledger.applyNotice(y.id, P, { action: "cancel" });
    await y.told(stopped.request_id, "busy");
    assert.equal((await y.runs())[0].state, "cancelled");
    const z = await box();
    let seen; await assert.rejects(z.fire(async (m) => { seen = m; throw new Error("보내지 못했습니다"); }));
    await z.told(/\[예약 요청 (schedule\.[^\]]+)\]/.exec(seen)[1], "busy");
    assert.equal((await z.runs())[0].state, "failed");
  });
  await test("오래전에 남은 요청은 정비가 고쳐 쓰지 않고, 그 대화를 다시 쓰거나 담당을 바꿀 때 닫는다", async () => {
    const [a, b] = [await box(), await box()];
    for (const x of [a, b]) { await x.fire(); await x.age(3 * 24 * 60); }
    await watch.sweepExecution();
    assert.deepEqual([(await a.runs())[0].state, (await b.runs())[0].state], ["running", "running"]);
    await a.ask("m1");
    assert.deepEqual((await a.runs()).map((r) => [r.source, r.state, r.why]), [["schedule", "interrupted", "no_receipt"], ["web", "running", null]]);
    await watch.settleTurns(b.id, P);
    assert.deepEqual((await b.runs()).map(pick), [closed]); assert.equal(await b.free(), true);
  });
  await test("같은 대화에 새 예약이 오면 받지 않은 앞 예약만 닫고 방금 보낸 것은 그대로 둔다", async () => {
    const x = await box(); await x.fire(); await x.age(11); await x.fire(); await x.fire();
    assert.deepEqual((await x.runs()).map((r) => [r.state, r.why]), [["interrupted", "no_receipt"], ["running", null], ["running", null]]);
    assert.equal(x.sent.length, 3);
  });
} finally {
  await clean().catch((e) => console.error(e));
  await itemsPool.end();
}
if (failed) process.exit(1);
