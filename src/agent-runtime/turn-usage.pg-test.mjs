// #6933. 요청이 끝나면 그 요청이 실제로 쓴 모델과 토큰이 실행 이력에 남아야 한다. 훅이 부르는 실제 경로로 요청을 열고 끝낸 뒤, 하네스가 남긴 대화 원문과
// 이력의 응답을 맞춰 본다. 중앙의 대화 파일과 연결한 컴퓨터의 대화 원문을 모두 본다. tmux는 가짜고 Postgres는 실제다.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { WebSocket } from "ws";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");

const ROOT = mkdtempSync(join(tmpdir(), "turn-usage-"));
process.once("exit", () => rmSync(ROOT, { recursive: true, force: true }));
const CLAUDE = join(ROOT, ".claude/projects/p"), CODEX = join(ROOT, ".codex/sessions/2026/12/31");
for (const d of [CLAUDE, CODEX, join(ROOT, "shared"), join(ROOT, "box")]) mkdirSync(d, { recursive: true });
Object.assign(process.env, { HOME: ROOT, LIVELY_MEMBER_ISOLATION: "off", TERMINAL_ROOT_SHARED: join(ROOT, "shared"), TERMINAL_ROOT_PERSONAL: join(ROOT, "box"), TMUX_BIN: join(ROOT, "tmux") });
writeFileSync(process.env.TMUX_BIN, "#!/bin/sh\nexit 0\n", { mode: 0o700 });

const D = new URL("../../dist", import.meta.url).href;
const { countMissed } = await import(D + "/agent-runtime/turn-usage.js");
const [{ itemsPool }, { registerTerminal }, { visibleSessionRuns }, { deliverScheduled }, { dispatchOwn }, { applyNotice, closeTurns, openTurns }, { setupNodeUpgrade, nodeSupports, nodeSessionRow }, { NODE_OPS, NODE_WS_PATH, PROTO_VER }] =
  await Promise.all(["/db/client.js", "/terminal/routes.js", "/capabilities/session-runs.js", "/agent-runtime/dispatched-turn.js", "/agent-runtime/dispatched-turn.js", "/agent-runtime/session-ledger.js", "/node/registry.js", "/node/protocol.js"].map((f) => import(D + f)));

const P = "usage-" + process.pid, PC = P + "-pc", OFF = P + "-off", sql = async (s, a = []) => (await itemsPool.query(s, a)).rows, wait = (ms) => new Promise((f) => setTimeout(f, ms));
const until = async (what, ok, ms = 12_000) => { for (const end = Date.now() + ms;; await wait(50)) { const v = await ok(); if (v) return v; if (Date.now() > end) throw Error("오지 않는 상태: " + what); } };
const clean = async () => {
  await sql("DELETE FROM session_run WHERE owner=$1", [P]);
  await sql("DELETE FROM org_node_session_map WHERE box_id LIKE $1", [`box-${P}-%`]);
  for (const [t, c] of [["session_entry", "owner"], ["org_session_state", "owner"], ["org_node", "owner_member"], ["auth_token", "user_id"], ["org_member", "id"]]) await sql(`DELETE FROM ${t} WHERE ${c}=$1`, [P]);
};
const app = express(); app.use(express.json());
const server = createServer(app); setupNodeUpgrade(server);
registerTerminal(app, server, { verifyAccessToken: async (t) => ({ token: t, clientId: t, scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600, extra: { userId: t, scopes: [], projects: [] } }) });
server.listen(0, "127.0.0.1"); await once(server, "listening");

const now = (sec = 0) => new Date(Date.now() + sec * 1000).toISOString(), jsonl = (...rows) => rows.map((r) => JSON.stringify(r) + "\n").join("");
const said = (text, sec = 0) => ({ type: "user", timestamp: now(sec), message: { role: "user", content: text } });
const answer = (id, input, output, { model = "claude-opus-5-6", sec = 0 } = {}) => ({ type: "assistant", timestamp: now(sec), message: { id, role: "assistant", model, stop_reason: "end_turn",
  content: [{ type: "text", text: "비공개 답변" }], usage: { input_tokens: input, cache_read_input_tokens: 70_000, output_tokens: output } } });
const codex = (type, payload, sec = 0) => ({ timestamp: now(sec), type, payload });
const total = (input, cached, output, sec = 0) => codex("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output } } }, sec);

/** 대화 하나. 원문은 중앙의 파일이거나, node를 주면 그 컴퓨터가 읽어 주는 글이다. */
async function box({ harness = "claude", node, model = "opus" } = {}) {
  const id = `box-${P}-${randomBytes(4).toString("hex")}`, conv = randomUUID(), file = harness === "codex" ? join(CODEX, `rollout-2026-12-31T00-00-00-${conv}.jsonl`) : join(CLAUDE, conv + ".jsonl");
  await sql(`INSERT INTO org_session_state(id,owner,harness,label,node_id,root_key,subpath,created,kind,flags,claude_session_id,transcript_path) VALUES ($1,$2,$3,'일',$4,'shared','',1,'human',$5::jsonb,$6,$7)`,
    [id, P, harness, node ?? null, JSON.stringify({ "--model": model }), conv, node ? null : file]);
  const post = async (path, body) => assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/ui/terminal/sessions/${id}/${path}`, {
    method: "POST", headers: { authorization: "Bearer " + P, "content-type": "application/json" }, body: JSON.stringify({ harness, ...body }) })).status, 200);
  const runs = async () => (await visibleSessionRuns({ userId: P, email: "", scopes: [], projects: [] }, { session: id })).runs.reverse();
  if (!node) writeFileSync(file, "");
  return { id, conv, file, runs, post, write: (...rows) => appendFileSync(file, jsonl(...rows)),
    ask: async (prompt, o = {}) => { const n = (await runs()).length; await post("last-prompt", { prompt, input_ref: randomUUID(), ...o }); await until("요청", async () => (await runs()).length > n); },
    end: async (o = {}) => { await post("active", { state: "idle", bg: 0, wake: 0, cron: 0, ...o }); await until("끝", async () => (await runs()).every((r) => r.ended_at)); },
    // 세는 것은 끝난 뒤의 일이다. 값이 없어야 하는 경우는 셀 시간을 준 다음에 본다.
    used: async (i, k = "tokensOut") => until("실제 값", async () => { const s = (await runs())[i]?.segments.at(-1)?.settings; return s?.[k] !== undefined && s; }),
    none: async (i) => { await wait(2_500); return (await runs())[i].segments.at(-1).settings; } };
}
const measured = (s) => ({ model: s.reportedModel, in: s.tokensIn, out: s.tokensOut });

let failed = 0;
const only = process.env.ONLY?.split(","), test = async (name, f) => { if (only && !only.includes(name.split(" ")[0])) return; try { await f(); console.log("ok " + name); } catch (e) { failed++; console.error("not ok " + name, e); } };
let ws; const pc = new Map(), asks = [];
try {
  await clean();
  await sql("INSERT INTO org_member(id,display_name,state,kind) VALUES ($1,$1,'active','human')", [P]);
  const token = "lvk_" + randomUUID().replaceAll("-", ""), sha = createHash("sha256").update(token).digest("hex");
  await sql("INSERT INTO auth_token(token_hash,user_id,label,scopes) VALUES ($1,$2,$3,'[]')", [sha, P, "node:" + PC]);
  await sql("INSERT INTO org_node(id,name,owner_member,token_hash) VALUES ($1,$1,$2,$3),($4,$4,$2,$5)", [PC, P, sha, OFF, "off-" + sha]);
  ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`, { headers: { authorization: "Bearer " + token } });
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)); if (m.t !== "req") return;
    const reply = (o) => ws.send(JSON.stringify({ t: "res", id: m.id, ...o }));
    if (m.op === "chatTranscript") {
      asks.push(m.args); const file = pc.get(m.args.id);
      if (!file) return reply({ ok: false, error: "읽지 못했습니다" });
      const data = file.subarray(m.args.offset, m.args.offset + m.args.len);
      return reply({ ok: true, data: { found: true, size: file.length, offset: m.args.offset, data: data.toString("base64"), eof: m.args.offset + data.length >= file.length } });
    }
    reply({ ok: true, data: m.op === "markActive" ? { change: null } : {} });
  });
  await once(ws, "open");
  ws.send(JSON.stringify({ t: "hello", ver: PROTO_VER, caps: [...NODE_OPS], harnesses: ["claude"], platform: "darwin" }));
  await until("붙음", () => nodeSupports(PC, "markActive"));
  const there = async (rows) => {
    const s = await box({ node: PC }); await sql("INSERT INTO org_node_session_map(box_id,node_id,conv_uuid,owner) VALUES ($1,$2,$3,$4)", [s.id, PC, s.conv, P]);
    pc.set(s.id, rows && Buffer.from(jsonl(...rows)));
    ws.send(JSON.stringify({ t: "state", sessions: [...pc.keys()].map((id) => ({ id, owner: P, invites: [], label: "일", harness: "claude", kind: "human", agentState: "running", working: false })) }));
    await until("목록", () => nodeSessionRow(PC, s.id));
    return s;
  };
  await Promise.all([
    test("U1 클로드 요청이 끝나면 지정한 모델과 실제로 답한 모델, 그 요청의 토큰을 나누어 응답하고 원문의 글은 남기지 않는다", async () => {
      const s = await box(); s.write(said("앞서 한 말", -900), answer("앞", 900, 900, { sec: -890 }));
      await s.ask("비공개 요청"); s.write(said("비공개 요청", -1), answer("가", 3, 40), answer("가", 3, 40), answer("나", 5, 60)); await s.end();
      const got = await s.used(0);
      assert.equal(got.configuredModel, "opus"); assert.deepEqual(measured(got), { model: "claude-opus-5-6", in: 8, out: 100 });
      assert.doesNotMatch(JSON.stringify(await sql("SELECT r.*,s.* FROM session_run r JOIN session_run_segment s ON s.run_id=r.id WHERE r.session_id=$1", [s.id])), /비공개/);
      await s.ask("다음 요청"); s.write(said("다음 요청", -1), answer("다", 7, 11, { model: "claude-haiku-5-5" })); await s.end();
      assert.deepEqual(measured(await s.used(1)), { model: "claude-haiku-5-5", in: 7, out: 11 });
      assert.deepEqual(measured((await s.runs())[0].segments[0].settings), { model: "claude-opus-5-6", in: 8, out: 100 }, "앞 요청의 값은 그대로다");
    }),
    test("U2 코덱스 요청은 훅이 보낸 턴 번호로 찾아 요청 전 누적값을 뺀다", async () => {
      const s = await box({ harness: "codex", model: "gpt-5" }), turn = randomUUID(), ref = createHash("sha256").update(JSON.stringify(["codex", s.conv, turn])).digest("hex");
      s.write(codex("session_meta", { id: s.conv }, -900), codex("event_msg", { type: "task_started", turn_id: "앞" }, -800), total(9_000, 8_000, 700, -790));
      await s.ask("코덱스 요청", { request_ref: ref, input_ref: ref });
      s.write(codex("event_msg", { type: "task_started", turn_id: turn }), codex("turn_context", { turn_id: turn, model: "gpt-6.3-astra", effort: "high" }), total(12_000, 10_400, 790));
      await s.end({ request_ref: ref, input_ref: ref });
      const got = await s.used(0); assert.equal(got.configuredModel, "gpt-5"); assert.deepEqual(measured(got), { model: "gpt-6.3-astra", in: 600, out: 90 });
    }),
    test("U3 연결한 컴퓨터의 긴 원문은 요청이 끝난 뒤 한 번, 끝에서 그 요청까지만 읽는다", async () => {
      const old = Array.from({ length: 80 }, () => said("x".repeat(256 * 1024), -900)), s = await there(old);
      await s.ask("컴퓨터에서 한 일"); pc.set(s.id, Buffer.concat([pc.get(s.id), Buffer.from(jsonl(said("컴퓨터에서 한 일", -1), answer("가", 3, 40)))]));
      const mine = () => asks.filter((a) => a.id === s.id);
      assert.equal(mine().filter((a) => a.len).length, 0, "끝나기 전에는 읽지 않는다");
      await s.end(); assert.deepEqual(measured(await s.used(0)), { model: "claude-opus-5-6", in: 3, out: 40 });
      await wait(500); assert.equal(mine().filter((a) => !a.len).length, 1, "길이를 한 번 물었다");
      assert.ok(mine().reduce((n, a) => n + a.len, 0) < 1024 * 1024, "20MB를 다 읽지 않는다");
    }),
    test("U4 원문을 읽지 못해도 요청은 제때 끝나고 값은 비운다", async () => {
      const s = await there(null), lost = await box(); rmSync(lost.file);
      for (const x of [s, lost]) { await x.ask("읽지 못할 일"); await x.end(); assert.equal((await x.runs())[0].state, "done"); }
      for (const x of [s, lost]) assert.deepEqual(measured(await x.none(0)), { model: undefined, in: undefined, out: undefined });
      assert.ok(asks.some((a) => a.id === s.id), "읽어 보았다");
    }),
    test("U5 자리를 옮긴 요청은 구간마다 그때 쓴 모델과 토큰을 적고, 옮긴 때 앞 구간부터 센다", async () => {
      const s = await box(), haiku = { model: "claude-haiku-5-5", in: 3, out: 40 };
      await s.ask("옮길 일"); s.write(said("옮길 일", -3), answer("가", 3, 40, { model: "claude-haiku-5-5", sec: -2 }));
      await until("구간의 설정", async () => (await s.runs())[0].segments[0]?.settings);
      await sql("UPDATE session_run_segment SET applied_settings=applied_settings||'{\"costUsd\":0.5}' WHERE session_id=$1", [s.id]);
      await applyNotice(s.id, P, { action: "retry", event: "restore:" + s.id, harness: "claude", node: null, boundary: { created: Date.now() } });
      const moved = (await s.runs())[0].segments[1].settings;
      assert.deepEqual([moved.carried, moved.configuredModel, moved.costUsd, moved.tokensOut], [true, "opus", undefined, undefined]);
      await until("앞 구간의 값", async () => (await s.runs())[0].segments[0].settings.tokensOut !== undefined);
      assert.deepEqual([measured((await s.runs())[0].segments[0].settings), (await s.runs())[0].ended_at], [haiku, null], "끝나기 전에도 지난 구간은 센다");
      s.write(answer("나", 5, 60, { sec: 2 })); await s.end();
      assert.deepEqual(measured(await s.used(0)), { model: "claude-opus-5-6", in: 5, out: 60 });
      assert.deepEqual(measured((await s.runs())[0].segments[0].settings), haiku, "앞 구간의 값은 그대로다");
    }),
    test("U5a 떠나 온 컴퓨터가 꺼져 있으면 옮긴 자리의 원문에서 두 구간을 센다", async () => {
      const s = await there([]); await s.ask("컴퓨터에서 시작한 일");
      const before = [said("컴퓨터에서 시작한 일", -3), answer("가", 3, 40, { model: "claude-haiku-5-5", sec: -2 })];
      // 옮긴 뒤에도 떠나 온 컴퓨터를 가리키는 행은 남는다. 그 컴퓨터는 연결이 끊겨 있다.
      await sql("UPDATE org_node_session_map SET node_id=$2 WHERE box_id=$1", [s.id, OFF]); await sql("UPDATE session_run_segment SET node_id=$2 WHERE session_id=$1", [s.id, OFF]);
      await sql("UPDATE org_session_state SET node_id=NULL,transcript_path=$2 WHERE id=$1", [s.id, s.file]);
      await applyNotice(s.id, P, { action: "retry", event: "move:" + s.id, harness: "claude", node: null, boundary: { created: Date.now() } });
      writeFileSync(s.file, jsonl(...before, answer("나", 5, 60, { sec: 2 })));
      await s.end();
      assert.deepEqual(measured(await s.used(0)), { model: "claude-opus-5-6", in: 5, out: 60 });
      const [run] = await s.runs(); assert.deepEqual([run.segments.length, measured(run.segments[0].settings)], [2, { model: "claude-haiku-5-5", in: 3, out: 40 }]);
    }),
    test("U5b 끝난 직후 서버가 다시 떠서 세지 못한 요청은 정비가 한 번 센다", async () => {
      const s = await box(), quiet = await box(); await s.ask("세지 못한 일"); await quiet.ask("받지 않은 지시");
      s.write(said("세지 못한 일", -1), answer("가", 3, 40)); quiet.write(said("받지 않은 지시", -1), answer("가", 9, 9));
      const over = (id, more) => sql(`WITH r AS (UPDATE session_run SET state='done',ended_at=now()-interval '1 minute',settings=settings||$2::jsonb WHERE session_id=$1 RETURNING id)
        UPDATE session_run_segment SET ended_at=now()-interval '1 minute' WHERE run_id IN (SELECT id FROM r)`, [id, JSON.stringify(more)]);
      await over(s.id, {}); await over(quiet.id, { closed: "no_receipt" });
      await countMissed();
      const [run] = await s.runs(); assert.deepEqual(measured(run.segments[0].settings), { model: "claude-opus-5-6", in: 3, out: 40 });
      assert.equal(JSON.stringify(run).includes("counted"), false, "세었다는 표시는 응답에 싣지 않는다");
      assert.equal(measured((await quiet.runs())[0].segments[0].settings).out, undefined, "받지 않은 지시는 세지 않는다");
      s.write(answer("나", 5, 60)); await countMissed();
      assert.equal((await s.runs())[0].segments[0].settings.tokensOut, 40, "이미 센 요청은 다시 읽지 않는다");
    }),
    test("U5c 이미 센 요청은 원문을 다시 읽지 못했다고 값을 지우지 않는다", async () => {
      const s = await box(), was = { model: "claude-opus-5-6", in: 3, out: 40 }; await s.ask("이미 센 일"); s.write(said("이미 센 일", -1), answer("가", 3, 40)); await s.end(); assert.deepEqual(measured(await s.used(0)), was);
      // 앞 판이 센 요청에는 세었다는 표시가 없다. 그사이 대화가 새 원문으로 바뀌어 요청한 글은 없고 모델만 읽힌다.
      await until("표시", async () => (await sql("SELECT 1 FROM session_run WHERE session_id=$1 AND settings ? 'counted'", [s.id])).length);
      await sql("UPDATE session_run SET settings=settings-'counted',ended_at=now()-interval '1 minute' WHERE session_id=$1", [s.id]); writeFileSync(s.file, jsonl(answer("다", 9, 9, { model: "claude-haiku-5-5" })));
      await countMissed(); assert.deepEqual(measured((await s.runs())[0].segments[0].settings), was);
    }),
    test("U6 예약문과 서버가 넣은 글은 한참 뒤에 받아도 그 글을 받은 줄부터 센다", async () => {
      const s = await box(), { request_id: ref } = await deliverScheduled({ owner: P, id: s.id, harness: "claude" }, "예약한 일", async () => {});
      await sql("UPDATE session_run SET started_at=now()-interval '20 minutes' WHERE session_id=$1", [s.id]); await sql("UPDATE session_run_segment SET started_at=now()-interval '20 minutes' WHERE session_id=$1", [s.id]);
      s.write(said("사람이 먼저 한 말", -1_190), answer("앞", 900, 900, { sec: -1_180 }));
      await s.post("last-prompt", { request_ref: ref, input_ref: ref }); s.write(said(`[예약 요청 ${ref}]\n\n안내\n\n예약한 일`), answer("가", 3, 40)); await s.end({ request_ref: ref, input_ref: ref });
      assert.deepEqual(measured(await s.used(0)), { model: "claude-opus-5-6", in: 3, out: 40 });
      const text = "[라이블리 자동 확인] 이 일을 이어서 해 주세요."; await dispatchOwn(s.id, text, "system", async () => ({ sent: true }));
      await sql("UPDATE session_run SET started_at=now()-interval '5 minutes' WHERE session_id=$1 AND source='system'", [s.id]); await sql("UPDATE session_run_segment SET started_at=now()-interval '5 minutes' WHERE session_id=$1 AND ended_at IS NULL", [s.id]);
      await s.post("last-prompt", { prompt: text, input_ref: randomUUID() }); await until("받음", async () => (await s.runs())[1].delivery === "received");
      s.write(said(text), answer("나", 5, 60)); await s.end();
      assert.deepEqual(measured(await s.used(1)), { model: "claude-opus-5-6", in: 5, out: 60 });
    }),
    test("U7 끝 보고를 기다리다 닫은 요청의 끝 보고가 늦게 오면 그때까지 적힌 답으로 다시 센다", async () => {
      const s = await box({ harness: "codex" }), turn = randomUUID(), ref = createHash("sha256").update(JSON.stringify(["codex", s.conv, turn])).digest("hex"), link = { request_ref: ref, input_ref: ref };
      await s.ask("오래 걸린 일", link);
      s.write(codex("session_meta", { id: s.conv }), codex("event_msg", { type: "task_started", turn_id: turn }), codex("turn_context", { turn_id: turn, model: "gpt-6.3-astra" }), total(1_000, 800, 40));
      await closeTurns(s.id, await openTurns(s.id), "interrupted", "quiet");
      assert.deepEqual(measured(await s.used(0)), { model: "gpt-6.3-astra", in: 200, out: 40 });
      s.write(total(1_500, 1_000, 90)); await s.end(link);
      await until("다시 센 값", async () => (await s.runs())[0].segments[0].settings.tokensOut === 90);
      const [run] = await s.runs(); assert.equal(run.state, "done"); assert.equal(run.segments[0].settings.tokensIn, 500);
    }),
  ]);
} finally {
  ws?.close(); server.closeAllConnections?.(); server.close(); await clean().catch(() => {}); await itemsPool.end().catch(() => {});
}
console.log(failed ? `${failed}건 실패` : "모두 통과");
process.exit(failed ? 1 : 0);
