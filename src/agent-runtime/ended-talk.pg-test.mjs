// #6933. 대화가 끝났는데 하네스의 끝 보고가 오지 않으면 그 요청이 «실행 중»이나 «마무리 중»으로 남는다. 끝난 기록이 있고 10분 동안 다시 열지 않았으면
// 정비가 닫는지, 아직 끝나지 않았거나 다시 일하는 대화는 그대로 두는지 본다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const D = new URL("../../dist", import.meta.url).href;
const [{ itemsPool }, watch, ledger, { dispatchSweeps }] = await Promise.all(
  ["/db/client.js", "/agent-runtime/execution-watch.js", "/agent-runtime/session-ledger.js", "/sessions/sweep-targets.js"].map((f) => import(D + f)));
const P = "ended-" + process.pid, sql = async (s, a = []) => (await itemsPool.query(s, a)).rows;
const clean = async () => {
  await sql("DELETE FROM session_run_segment WHERE run_id IN (SELECT id FROM session_run WHERE owner=$1)", [P]); await sql("DELETE FROM session_run WHERE owner=$1", [P]);
  await sql("DELETE FROM org_session_outbox WHERE session_id LIKE $1", [`box-${P}%`]);
  for (const t of ["session_entry", "org_session_state"]) await sql(`DELETE FROM ${t} WHERE owner=$1`, [P]);
};
let n = 0;
/** 요청 하나를 하고 있는 대화. phase는 그 뒤에 온 보고, born은 요청을 받은 때, heard는 마지막 보고가 온 때(분 전)다. */
async function talk({ phase, heard = 12, born = 60, entry = true } = {}) {
  const id = `box-${P}-${++n}`, request = "ask-" + n;
  await sql("INSERT INTO org_session_state(id,owner,harness,root_key,subpath,created) VALUES ($1,$2,'codex','shared','',1)", [id, P]);
  if (entry) await sql("INSERT INTO session_entry(session_id,owner,source,purpose) VALUES ($1,$2,'web','conversation')", [id, P]);
  const st = { id, owner: P, harness: "codex", node_id: null, invites: [], project_id: null, kind: "human", app_id: null, read_only: false, incognito: false };
  const note = (o) => ledger.applyNotice(id, P, { action: "phase", request, event: request, ...o });
  await ledger.observeInput(st, request, false, undefined, { request });
  if (phase) await note(phase);
  await sql("UPDATE session_run SET updated_at=now()-make_interval(secs=>$2::float8*60),started_at=now()-make_interval(secs=>$3::float8*60) WHERE session_id=$1", [id, heard, born]);
  await sql("UPDATE session_run_segment SET started_at=now()-make_interval(secs=>$2::float8*60) WHERE session_id=$1", [id, born]);
  return {
    id, st, note,
    ask: (event) => ledger.observeInput(st, event, false, undefined, { request: event }),
    /** 대화가 끝난 기록. ago는 끝나거나 이어진 뒤 지난 분이다. asking은 답을 기다리던 대화를 시스템이 끄며 남긴 쪽지, last는 정비가 마지막으로 본 상태다. */
    end: async ({ ago = 11, exited = false, next = null, asking = false, last = null, ...why }) => {
      if (last) await sql("UPDATE org_session_state SET last_run_state=$2::jsonb WHERE id=$1", [id, JSON.stringify({ at: Math.floor(Date.now() / 1000) - ago * 60, run: last })]);
      if (asking) await sql("UPDATE org_session_state SET stop_note=$2::jsonb WHERE id=$1", [id, JSON.stringify({ v: 1, at: Math.floor(Date.now() / 1000) - ago * 60, why: "asking", harness: "codex" })]);
      if (why.why) await sql("UPDATE org_session_state SET end_note=$2::jsonb WHERE id=$1", [id, JSON.stringify({ v: 1, at: Math.floor(Date.now() / 1000) - ago * 60, ...why })]);
      if (exited) await sql("UPDATE org_session_state SET exited_at=now()-make_interval(mins=>$2) WHERE id=$1", [id, ago]);
      if (next) await sql("UPDATE org_session_state SET superseded_by=$2,updated_at=now()-make_interval(mins=>$3) WHERE id=$1", [id, next, ago]);
    },
    runs: () => sql(`SELECT r.state,r.settings->>'closed' AS why,r.ended_at IS NOT NULL AS over,
      (SELECT string_agg((s.ended_at IS NOT NULL)::text,',' ORDER BY s.n) FROM session_run_segment s WHERE s.run_id=r.id) AS segments FROM session_run r WHERE r.session_id=$1 ORDER BY r.id`, [id]),
  };
}
const shut = (state, why = "ended") => [{ state, why, over: true, segments: "true" }], still = (state = "running") => [{ state, why: null, over: false, segments: "false" }];
const waiting = { phase: "waiting" }, finishing = { phase: "idle", bg: 1 };

let failed = 0;
const test = async (name, run) => { try { await run(); console.log("ok " + name); } catch (e) { failed++; console.log("not ok " + name, e); } };
try {
  await clean();
  const table = [
    ["D1 사람이 종료한 대화", { why: "stop" }, shut("cancelled")],
    ["D2 시스템이 회수한 대화", { why: "reclaim", seen: false }, shut("interrupted")],
    ["D2 사라진 것을 확인한 대화", { why: "lost" }, shut("interrupted")],
    ["D3 하네스가 오류로 끝난 대화", { why: "harness_crash", code: 1 }, shut("failed")],
    ["D4 하네스가 정상으로 끝난 대화", { why: "harness_exit", code: 0 }, shut("cancelled")],
    ["D4 종료 훅만 알려 온 대화", { exited: true }, shut("cancelled")],
    ["D5 새 번호로 이어진 옛 대화", { next: "box-next" }, shut("interrupted")],
    ["D6 답을 마치고 맡긴 작업만 남은 채 끝난 대화", { why: "reclaim" }, shut("done", null), { phase: finishing }],
    ["D6 답을 마친 뒤 새 번호로 이어진 옛 대화", { next: "box-next" }, shut("done", null), { phase: finishing }],
    ["D7 승인을 기다리다 끝난 대화", { why: "lost" }, shut("interrupted"), { phase: waiting }],
    ["D7 답을 기다리는 채 시스템이 꺼 둔 지 6일인 대화. 답하면 하던 요청에 이어 적는다", { why: "reclaim", asking: true, ago: 6 * 1440 }, still("waiting"), { phase: waiting, heard: 6 * 1440 + 1, born: 7 * 1440 }],
    ["D7 쪽지는 없지만 정비가 마지막으로 본 상태가 답을 기다림인 대화", { why: "reclaim", last: "asking", ago: 6 * 1440 }, still("waiting"), { phase: waiting, heard: 6 * 1440 + 1, born: 7 * 1440 }],
    ["D7 답을 기다리는 대화를 사람이 종료했다", { why: "stop", asking: true, last: "asking" }, shut("cancelled"), { phase: waiting }],
    ["D7 답을 기다리는 채 시스템이 꺼 둔 지 8일인 대화", { why: "reclaim", asking: true, ago: 8 * 1440 }, shut("interrupted"), { phase: waiting, heard: 8 * 1440 + 1, born: 9 * 1440 }],
    ["D7 답을 기다리는 채 꺼 뒀다가 새 번호로 이어진 옛 대화", { why: "reclaim", asking: true, next: "box-next" }, shut("interrupted"), { phase: waiting }],
    ["D8 끝난 지 9분인 대화", { why: "stop", ago: 9 }, still()],
    ["D8 마지막 보고가 9분 전인 옛 대화", { next: "box-next" }, still(), { heard: 9 }],
    ["D21 한참 조용하던 대화를 방금 새 번호로 이었다. 하던 요청을 옮겨 적는 중일 수 있다", { next: "box-next", ago: 1 }, still(), { heard: 40 }],
    ["D9 하네스가 뜨지 못했지만 셸이 남은 대화", { why: "launch_fail", prov: true, code: 1 }, still()],
    ["D9 하네스가 뜨지 못하고 꺼진 대화", { why: "launch_fail", code: 1 }, shut("failed")],
    ["D11 끝난 뒤 같은 창에서 다시 일하는 대화", { why: "harness_exit", code: 0, ago: 30 }, still(), { heard: 12 }],
    ["D12 끝난 기록이 없는 대화", {}, still(), { heard: 600 }],
    ["D17 접수 기록이 없는 대화", { why: "lost" }, shut("interrupted"), { entry: false }],
  ];
  const made = []; for (const [name, end, want, o] of table) { const x = await talk(o); await x.end(end); made.push([name, x, want]); }
  await watch.sweepExecution();
  for (const [name, x, want] of made) await test(name, async () => assert.deepEqual(await x.runs(), want));
  await watch.sweepExecution();
  await test("다시 돌려도 같다", async () => { for (const [name, x, want] of made) assert.deepEqual(await x.runs(), want, name); });

  await test("D10 끝난 기록 뒤에 온 요청은 남기고 그 전의 요청만 닫는다", async () => {
    const x = await talk({ heard: 40 }); await x.end({ why: "harness_exit", code: 0, ago: 30 });
    await sql(`INSERT INTO session_run(session_id,owner,source,revision,event_key,current_event,audience,state,settings,updated_at) VALUES($1,$2,'web','1',$3,'later','a','running','{}',now()-interval '20 minutes')`, [x.id, P, "later-" + x.id]);
    await sql("INSERT INTO session_run_segment(run_id,n,session_id,harness,reason,events) SELECT id,1,session_id,'codex','start','{later}' FROM session_run WHERE event_key=$1", ["later-" + x.id]);
    await watch.sweepExecution();
    assert.deepEqual(await x.runs(), [...shut("cancelled"), ...still()]);
  });
  await test("D20 끝낸 창에서 1분 안에 AI를 다시 띄워 맡긴 일은 오래 조용해도 닫지 않는다", async () => {
    const x = await talk({ born: 20 - 0.5, heard: 20 - 0.5 }); await x.end({ why: "harness_exit", code: 0, ago: 20 });
    await watch.sweepExecution(); assert.deepEqual(await x.runs(), still());
  });
  await test("D19 끝난 시각은 정비가 닫은 때가 아니라 대화가 끝난 때다. 그 기록이 없으면 마지막으로 보고한 때다", async () => {
    const when = async (x) => (await sql(`SELECT round(extract(epoch FROM now()-r.ended_at)/60)::int AS ran,round(extract(epoch FROM now()-s.ended_at)/60)::int AS part
      FROM session_run r JOIN session_run_segment s ON s.run_id=r.id WHERE r.session_id=$1`, [x.id]))[0];
    const long = { heard: 700, born: 1440 }, [a, b, c, d] = [await talk(long), await talk({ ...long, phase: finishing }), await talk(long), await talk(long)];
    await a.end({ why: "reclaim", ago: 600 }); await b.end({ why: "reclaim", ago: 600 }); await c.end({ exited: true, ago: 600 }); await d.end({ next: "box-next" });
    await watch.sweepExecution();
    assert.deepEqual([await when(a), await when(b), await when(c), await when(d)], [[600, 600], [600, 600], [600, 600], [700, 700]].map(([ran, part]) => ({ ran, part })));
  });
  await test("D13 끝난 대화의 대기열에 있는 글은 다시 열면 보낼 것이므로 닫지 않는다", async () => {
    const x = await talk(); await x.end({ why: "reclaim" });
    const [{ id }] = await sql("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES($1,1,'나중에 볼 글','queued') RETURNING id", [x.id]);
    await sql("UPDATE session_run SET settings=settings||jsonb_build_object('delivery','accepted','outbox',$2::bigint) WHERE session_id=$1", [x.id, id]);
    await watch.sweepExecution(); assert.deepEqual(await x.runs(), still());
  });
  await test("D14 닫은 뒤 늦게 온 끝 보고는 완료로 바로잡는다", async () => {
    const x = await talk(); await x.end({ why: "lost" }); await watch.sweepExecution(); assert.deepEqual(await x.runs(), shut("interrupted"));
    await x.note({ phase: "idle" }); assert.deepEqual(await x.runs(), shut("done", null));
  });
  await test("D16 10분 안에 같은 번호로 다시 연 대화는 하던 요청에 이어 적는다", async () => {
    const x = await talk({ heard: 30 }); await x.end({ why: "stop", ago: 9 }); await watch.sweepExecution();
    await sql("UPDATE org_session_state SET end_note='{\"v\":1}' WHERE id=$1", [x.id]); // 다시 열면 끝난 기록을 새로 쓴다
    await ledger.observeRestore(x.id, x.id); await watch.sweepExecution();
    assert.deepEqual(await x.runs(), [{ state: "running", why: null, over: false, segments: "true,false" }]);
  });
  await test("D18 닫으려고 살피는 사이 보고가 온 요청은 닫지 않는다", async () => {
    const x = await talk(), [turn] = await sql("SELECT id::text AS id,session_id AS root,current_event AS event,state,updated_at::text AS at FROM session_run WHERE session_id=$1", [x.id]);
    await sql("UPDATE session_run SET updated_at=now() WHERE session_id=$1", [x.id]);
    await ledger.closeTurns(x.id, [turn], "interrupted", "ended"); assert.deepEqual(await x.runs(), still());
    const [now] = await sql("SELECT updated_at::text AS at FROM session_run WHERE session_id=$1", [x.id]);
    await ledger.closeTurns(x.id, [{ ...turn, at: now.at }], "interrupted", "ended"); assert.deepEqual(await x.runs(), shut("interrupted"));
  });
  await test("D15 끝난 대화에 닫을 요청이 있을 때만 정비가 돈다", async () => {
    await clean();
    const alone = async (text) => { const db = await itemsPool.connect(); try {
      await db.query("BEGIN"); for (const t of ["org_execution_transfer", "org_execution_lease"]) await db.query("DELETE FROM " + t);
      await db.query("DELETE FROM session_run WHERE owner<>$1", [P]); return await db.query(text);
    } finally { await db.query("ROLLBACK").catch(() => {}); db.release(); } };
    const due = async () => { const ran = []; await dispatchSweeps([{ key: "execution-move" }], (job) => ran.push(job.key), alone); return ran.length === 1; };
    const x = await talk(); assert.equal(await due(), false, "살아 있는 대화의 요청");
    await x.end({ why: "stop", ago: 9 }); assert.equal(await due(), false, "끝난 지 9분인 대화의 요청");
    const z = await talk({ phase: waiting, heard: 40 }); await z.end({ why: "reclaim", asking: true, ago: 30 }); assert.equal(await due(), false, "답을 기다리는 채 꺼 둔 대화의 요청");
    await x.end({ why: "stop" }); assert.equal(await due(), true, "끝난 대화의 요청");
    await watch.sweepExecution(); await sql("UPDATE session_run SET settings=settings||'{\"counted\":true}' WHERE session_id=$1", [x.id]); assert.equal(await due(), false, "닫은 뒤");
    const y = await talk(); await y.end({ next: "box-next" }); assert.equal(await due(), true, "이어진 옛 대화의 요청");
  });
  await test("F1 대화가 통째로 닫혀도 아직 보내지 않은 글의 요청은 남는다. 다시 열면 그 글을 받아 같은 요청으로 이어 간다. 완전히 지울 때는 함께 닫는다", async () => {
    const { dispatchOwn, heardOwn } = await import(D + "/agent-runtime/dispatched-turn.js");
    const queue = (x, text, status = "queued") => dispatchOwn(x.id, text, "event", async () => {
      const [{ id }] = await sql("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES($1,$2,$3,$4) RETURNING id", [x.id, ++n, text, status]);
      return { queued: true, outbox_id: Number(id) };
    });
    const list = async (x) => (await sql("SELECT state,settings->>'delivery' AS delivery,ended_at IS NOT NULL AS over,settings->>'closed' AS why FROM session_run WHERE session_id=$1 ORDER BY id", [x.id])).map((r) => [r.state, r.delivery, r.over, r.why].join());
    const waits = "running,accepted,false,", gone = "cancelled,,true,";
    for (const action of ["cancel", "failed"]) {
      const x = await talk(), text = "앱이 보낸 글 " + action; await queue(x, text);
      await ledger.applyNotice(x.id, P, { action });
      assert.deepEqual(await list(x), [action === "cancel" ? gone : "failed,,true,", waits], action);
      assert.equal(await heardOwn(x.id, P, text, { event: "p1", request: "p1", harness: "codex", cut: async () => false }), "event", "서버의 글로 읽는다");
      await ledger.recordNotice(x.id, async () => {}); await x.note({ request: "p1", event: "p1", phase: "idle" });
      assert.deepEqual((await list(x))[1], "done,received,true,", "같은 요청에 이어 적는다");
    }
    // 새 번호로 이어도 같은 요청이다.
    const from = await talk(); await queue(from, "이어서 볼 글"); await ledger.applyNotice(from.id, P, { action: "cancel" });
    const next = `box-${P}-${++n}`; await sql("INSERT INTO org_session_state(id,owner,harness,root_key,subpath,created) VALUES ($1,$2,'codex','shared','',2)", [next, P]);
    await from.end({ next }); await sql("UPDATE org_session_outbox SET session_id=$2 WHERE session_id=$1", [from.id, next]);
    await sql("UPDATE session_run_segment SET started_at=now()-interval '1 minute' WHERE session_id=$1", [from.id]); await ledger.observeRestore(from.id, next); // 두 시계가 조금 달라도 연 뒤에 받은 것으로 보지 않는다
    assert.equal(await heardOwn(next, P, "이어서 볼 글", { event: "p1", request: "p1", harness: "codex", cut: async () => false }), "event");
    // 이미 대화에 넣은 글과 지운 대화의 글은 받을 곳이 없다.
    const sent = await talk(); await queue(sent, "넣은 글", "sent"); await ledger.applyNotice(sent.id, P, { action: "cancel" });
    assert.deepEqual(await list(sent), [gone, "cancelled,accepted,true,"], "이미 넣은 글");
    const wiped = await talk(); await queue(wiped, "지운 대화의 글"); await ledger.applyNotice(wiped.id, P, { action: "cancel", forget: true });
    assert.deepEqual(await list(wiped), [gone, "cancelled,accepted,true,"], "완전히 지운 대화");
  });
  await test("E4 답을 마치고 맡긴 작업만 남은 요청은 대화가 통째로 닫혀도 완료다. 하던 요청은 취소나 실패다", async () => {
    for (const [phase, action, want] of [[finishing, "cancel", "done"], [finishing, "failed", "done"], [undefined, "cancel", "cancelled"], [undefined, "failed", "failed"], [waiting, "cancel", "cancelled"]]) {
      const x = await talk({ phase }); await ledger.applyNotice(x.id, P, { action }); assert.deepEqual(await x.runs(), shut(want, null), JSON.stringify([phase, action]));
    }
  });
} finally {
  await clean().catch((e) => console.error(e));
  await itemsPool.end();
}
if (failed) process.exit(1);
