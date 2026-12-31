// #6933. 열려 있는 대화에 예약문이 들어가도 그 턴은 여느 턴과 같이 마무리돼야 한다. 훅이 부르는 실제 경로를 그대로 불러 단계 기록, 알림, 종료 쪽지 정리,
// 자료 등록, 실행 이력을 확인한다. tmux는 받은 값을 파일에 적는 가짜다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { WebSocket } from "ws";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");

const ROOT = mkdtempSync(join(tmpdir(), "scheduled-turn-")), MUX = join(ROOT, "mux");
process.once("exit", () => rmSync(ROOT, { recursive: true, force: true }));
for (const d of ["mux", "shared", "box"]) mkdirSync(join(ROOT, d));
process.env.LIVELY_MEMBER_ISOLATION = "off";
process.env.TERMINAL_ROOT_SHARED = join(ROOT, "shared");
process.env.TERMINAL_ROOT_PERSONAL = join(ROOT, "box");
process.env.TMUX_BIN = join(ROOT, "tmux");
writeFileSync(process.env.TMUX_BIN, `#!/bin/sh
while [ "$1" = -L ] || [ "$1" = -S ]; do shift 2; done
case "$1" in
  set-option) [ "$2" = -t ] && printf %s "$5" > "${MUX}/$3.$4" ;;
  show-options) cat "${MUX}/$3.$5" 2>/dev/null ;;
esac
exit 0
`, { mode: 0o700 });

const D = new URL("../../dist", import.meta.url).href;
const [{ itemsPool }, { registerTerminal }, { subscribeNotify }, { hereSlug }, { deliverScheduled }, { setupNodeUpgrade, nodeSupports, nodeSessionRow }, { NODE_OPS, NODE_WS_PATH, PROTO_VER }] =
  await Promise.all(["/db/client.js", "/terminal/routes.js", "/v6/notify-bus.js", "/v6/notify-scope.js", "/agent-runtime/dispatched-turn.js", "/node/registry.js", "/node/protocol.js"].map((f) => import(D + f)));

const P = "scheduled-" + process.pid, PC = P + "-pc", sql = async (s, a = []) => (await itemsPool.query(s, a)).rows, wait = (ms) => new Promise((f) => setTimeout(f, ms));
const until = async (what, ok, ms = 12_000) => { for (const end = Date.now() + ms;; await wait(50)) { const v = await ok(); if (v) return v; if (Date.now() > end) throw Error("오지 않는 상태: " + what); } };
const clean = async () => {
  await sql("DELETE FROM session_run WHERE owner=$1", [P]);
  await sql("DELETE FROM source WHERE fields->>'entry_session' LIKE $1", [`box-${P}-%`]);
  await sql("DELETE FROM org_cron WHERE created_by=$1", [P]);
  await sql("DELETE FROM org_agent_run WHERE requester_member=$1", [P]); await sql("DELETE FROM org_task WHERE requester=$1", [P]);
  for (const [t, c] of [["session_entry", "owner"], ["org_session_state", "owner"], ["project", "folder"], ["org_node", "owner_member"], ["auth_token", "user_id"], ["org_member", "id"]])
    await sql(`DELETE FROM ${t} WHERE ${c}=$1`, [t === "project" ? "project/" + P : P]);
};
const app = express(); app.use(express.json());
const server = createServer(app); setupNodeUpgrade(server);
registerTerminal(app, server, { verifyAccessToken: async (t) => ({ token: t, clientId: t, scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600, extra: { userId: t, scopes: [], projects: [] } }) });
server.listen(0, "127.0.0.1"); await once(server, "listening");
const post = async (id, path, body, who = P) => (await fetch(`http://127.0.0.1:${server.address().port}/api/ui/terminal/sessions/${id}/${path}`, {
  method: "POST", headers: { authorization: "Bearer " + who, "content-type": "application/json" }, body: JSON.stringify({ harness: "claude", ...body }) })).status;

let n = 0;
async function box(o = {}) {
  const id = `box-${P}-${++n}`;
  await sql(`INSERT INTO org_session_state(id,owner,harness,label,node_id,project_id,root_key,subpath,created,stop_note)
    VALUES ($1,$2,$8,'일',$3,$4,'shared',$5,$6,$7::jsonb)`,
  [id, P, o.node ?? null, o.project ?? null, o.project ? "project/" + P : "", Math.floor(Date.now() / 1000) - 3600, o.note ? JSON.stringify(o.note) : null, o.harness ?? "claude"]);
  await sql("INSERT INTO session_entry(session_id,owner,source,purpose) VALUES ($1,$2,'web','conversation')", [id, P]);
  return { id, ...talk(id, o.harness) };
}
const talk = (id, harness = "claude") => ({
  /** 예약기가 이 대화에 예약문을 보낸다. */
  fire: async () => (await deliverScheduled({ owner: P, id, harness }, "예약한 일", async () => {})).request_id,
  /** 훅이 단계를 알린다. ref를 주면 예약문을 받은 턴이다. */
  phase: (state, ref, body = {}) => post(id, "active", { state, ...(ref ? { request_ref: ref, input_ref: ref } : {}), ...(state === "idle" ? { bg: 0, wake: 0, cron: 0 } : {}), ...body }),
  /** 훅이 말을 받았다고 알린다. 예약문이면 원문을 싣지 않는다. */
  said: (body) => post(id, "last-prompt", body.request_ref ? { input_ref: body.request_ref, ...body } : { input_ref: randomUUID(), ...body }),
  runs: () => sql("SELECT source,state,settings->>'delivery' AS delivery,supplements FROM session_run WHERE session_id=$1 ORDER BY id", [id]),
  states: async function () { return (await this.runs()).map((r) => `${r.source}:${r.state}`).join(); },
  reported: () => { const f = join(MUX, id + ".@box_state"); return existsSync(f) ? readFileSync(f, "utf8") : ""; },
});
const heard = [];
subscribeNotify([{ ws: hereSlug(), member: P, label: { slug: hereSlug(), name: "시험" } }], (e) => { if (e.type === "session") heard.push(`${e.id} ${e.prev} ${e.phase}`); });
const told = (id) => heard.filter((h) => h.startsWith(id + " ")).map((h) => h.slice(id.length + 1));

let failed = 0;
const test = async (name, f) => { try { await f(); console.log("ok " + name); } catch (e) { failed++; console.error("not ok " + name, e); } };
let ws;
try {
  await clean();
  await sql("INSERT INTO org_member(id,display_name,state,kind) VALUES ($1,$1,'active','human')", [P]);
  const [{ id: project }] = await sql("INSERT INTO project(name,folder) VALUES ('예약 턴 시험',$1) RETURNING id", ["project/" + P]);
  mkdirSync(join(ROOT, "shared/project", P), { recursive: true });
  await Promise.all([
    test("예약문을 받은 턴의 단계와 남은 일을 그대로 적어, 종료 규칙이 배경 작업을 기다린다", async () => {
      const s = await box({ note: { why: "asking", at: 1, draft: "쓰다 만 글" } }), ref = await s.fire();
      assert.equal(await s.phase("busy", ref), 200);
      assert.match(s.reported(), /^busy /, "활동 시각과 단계가 남지 않는다");
      await until("쪽지 정리", async () => (await sql("SELECT stop_note FROM org_session_state WHERE id=$1", [s.id]))[0].stop_note === null);
      const wake = Math.floor(Date.now() / 1000) + 600;
      assert.equal(await s.phase("idle", ref, { bg: 2, wake, cron: 1 }), 200);
      assert.match(s.reported(), new RegExp(`^idle \\d+ bg=2 wake=${wake} cron=1`), s.reported());
      assert.equal(await s.states(), "schedule:finishing");
      assert.equal(await s.phase("idle", ref), 200);
      assert.match(s.reported(), /^idle \d+ bg=0/);
      assert.equal(await s.states(), "schedule:done");
    }),
    test("승인을 기다리거나 답을 마치면 알린다", async () => {
      const s = await box(), ref = await s.fire();
      await s.phase("busy", ref); await s.phase("waiting", ref);
      await until("승인 대기 알림", () => told(s.id).includes("busy waiting"));
      await s.phase("busy", ref); await s.phase("idle", ref);
      await until("완료 알림", () => told(s.id).includes("busy idle"));
    }),
    test("턴이 끝나면 프로젝트 폴더에 만든 파일을 자료로 올린다", async () => {
      const s = await box({ project }), ref = await s.fire();
      await s.phase("busy", ref);
      writeFileSync(join(ROOT, "shared/project", P, "예약 보고.md"), "# 예약 보고\n");
      await s.phase("idle", ref);
      await until("자료 등록", async () => (await sql("SELECT 1 FROM source WHERE fields->>'entry_session'=$1", [s.id])).length === 1);
    }),
    test("다른 컴퓨터에서 도는 대화도 단계와 남은 일을 그 컴퓨터에 전한다", async () => {
      const token = "lvk_" + randomUUID().replaceAll("-", ""), asked = [];
      await sql("INSERT INTO auth_token(token_hash,user_id,label,scopes) VALUES ($1,$2,$3,'[]')", [createHash("sha256").update(token).digest("hex"), P, "node:" + PC]);
      await sql("INSERT INTO org_node(id,name,owner_member,token_hash) VALUES ($1,$1,$2,$3)", [PC, P, createHash("sha256").update(token).digest("hex")]);
      ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`, { headers: { authorization: "Bearer " + token } });
      ws.on("message", (raw) => {
        const m = JSON.parse(String(raw));
        if (m.t !== "req") return;
        if (m.op === "markActive") asked.push(m.args);
        ws.send(JSON.stringify({ t: "res", id: m.id, ok: true, data: m.op === "markActive" ? { change: { prev: m.args.state === "idle" ? "busy" : "idle", phase: m.args.state, at: Math.floor(Date.now() / 1000) } } : {} }));
      });
      await once(ws, "open");
      ws.send(JSON.stringify({ t: "hello", ver: PROTO_VER, caps: [...NODE_OPS], harnesses: ["claude"], platform: "darwin" }));
      await until("붙음", () => nodeSupports(PC, "markActive"));
      const s = await box({ node: PC }), ref = await s.fire();
      ws.send(JSON.stringify({ t: "state", sessions: [{ id: s.id, owner: P, invites: [], label: "일", harness: "claude", kind: "human", agentState: "running", working: false }] }));
      await until("목록", () => nodeSessionRow(PC, s.id));
      assert.equal(await s.phase("busy", ref), 200);
      assert.equal(await s.phase("idle", ref, { bg: 1 }), 200);
      assert.deepEqual(asked, [{ id: s.id, state: "busy" }, { id: s.id, state: "idle", bg: 1, sched: { wake: 0, cron: 0 } }]);
      assert.equal(await s.phase("idle", ref), 200);
      await until("완료 알림", () => told(s.id).includes("busy idle"));
      assert.equal(await s.states(), "schedule:done");
    }),
    test("복원 표에 없는 상시 대화는 이력만 적고 받았다고 답한다. 남의 대화라고 하면 아무것도 적지 않는다", async () => {
      const id = `box-${P}-always`, s = talk(id), ref = await s.fire();
      assert.equal(await s.phase("busy", ref), 200); assert.equal(await s.phase("idle", ref), 200);
      assert.equal(await s.states(), "schedule:done");
      const mine = await box(), other = await mine.fire();
      assert.equal(await post(mine.id, "active", { state: "idle", request_ref: other, input_ref: other }, P + "-other"), 403);
      assert.deepEqual((await mine.runs()).map((r) => [r.state, r.delivery]), [["running", "delivered"]]);
      assert.equal(mine.reported(), "");
    }),
    test("사람의 턴이 끝나면 아직 받지 않은 예약은 남고, 예약문은 최근에 시킨 말을 바꾸지 않는다", async () => {
      const s = await box();
      assert.equal(await s.said({ prompt: "사람이 시킨 일" }), 200);
      await until("요청", async () => (await s.states()) === "web:running");
      const ref = await s.fire();
      assert.equal(await s.phase("idle"), 200);
      await until("앞 요청 끝", async () => (await s.states()) === "web:done,schedule:running");
      assert.equal(await s.said({ request_ref: ref }), 200);
      assert.equal(await s.phase("idle", ref), 200);
      assert.equal(await s.states(), "web:done,schedule:done");
      assert.equal((await sql("SELECT last_prompt FROM org_session_state WHERE id=$1", [s.id]))[0].last_prompt, "사람이 시킨 일");
    }),
    test("코덱스가 답하던 턴에 예약문을 끼워 받으면 그 턴의 끝으로 두 요청을 함께 끝낸다", async () => {
      const s = await box({ harness: "codex" }), turn = { harness: "codex", turn_ref: "turn-1" };
      await s.said({ harness: "codex", prompt: "하던 일", request_ref: "turn-1" });
      await until("요청", async () => (await s.states()) === "web:running");
      const ref = await s.fire();
      await s.phase("busy", ref, turn); await s.said({ harness: "codex", request_ref: ref });
      assert.equal(await s.states(), "web:running,schedule:running");
      await s.phase("idle", ref, turn);
      await until("모두 끝", async () => (await s.states()) === "web:done,schedule:done");
    }),
    test("보내 둔 예약이 있을 때 사람이 한 말은 새 요청이고, 두 요청이 겹쳐도 끝나면 실행 중으로 남지 않는다", async () => {
      const s = await box(), ref = await s.fire();
      await s.said({ prompt: "먼저 이것부터" });
      await until("새 요청", async () => (await s.states()) === "schedule:running,web:running");
      assert.deepEqual((await s.runs()).map((r) => [r.delivery, r.supplements]), [["delivered", 0], [null, 0]]);
      await s.said({ request_ref: ref });
      await s.said({ prompt: "하나 더" }); // 이때부터 훅은 예약 번호를 보내지 않는다
      await s.phase("busy");
      assert.equal(await s.phase("idle", undefined, { bg: 1 }), 200);
      await until("남은 일을 기다림", async () => (await s.states()) === "schedule:finishing,web:finishing");
      await s.phase("idle");
      await until("모두 끝", async () => (await s.states()) === "schedule:done,web:done");
    }),
  ]);
  // 아래 둘은 시계를 돌리므로 따로 돈다. 다른 예약은 꺼 두어 이 시험이 실행하지 않게 한다.
  await sql("UPDATE org_cron SET enabled=false");
  const { runCronById, runSchedulerTickOnce } = await import(D + "/scheduler/engine.js"), { visibleSessionRuns } = await import(D + "/capabilities/session-runs.js");
  const cron = (id, action, params) => sql("INSERT INTO org_cron(id,label,action,params,interval_sec,enabled,created_by,updated_by) VALUES ($1,'시험',$2,$3::jsonb,86400,true,$4,$4)", [id, action, JSON.stringify(params), P]);
  const history = async (filter) => (await visibleSessionRuns({ userId: P, scopes: [], projects: [] }, filter)).runs.map((r) => [r.source, r.authority, r.invocation]);
  /** [지금 실행]으로 한 번, 정해 둔 때가 되어 한 번 돈다. */
  const both = async (id, source, seen, done) => {
    const now = await runCronById(id); assert.equal(now.status, "ok", JSON.stringify(now));
    assert.deepEqual(await seen(), [[source, "schedule", "manual"]], "단추로 시작한 실행은 직접 실행이다");
    await done?.();
    await sql("UPDATE org_cron SET last_run_at=now()-interval '2 days', next_run_at=now()-interval '1 day' WHERE id=$1", [id]); await runSchedulerTickOnce();
    await until("예약된 때의 실행", async () => (await seen()).length === 2);
    assert.deepEqual(await seen(), [[source, "schedule", "schedule"], [source, "schedule", "manual"]], "정해 둔 때의 실행은 예약이고 앞의 기록은 그대로다");
    await until("일정 마침", async () => (await sql("SELECT claim_id FROM org_cron WHERE id=$1", [id]))[0].claim_id === null);
    await sql("DELETE FROM org_cron WHERE id=$1", [id]);
  };
  await test("대화에 보내는 예약을 [지금 실행]하면 이력의 계기는 직접 실행이고, 정해 둔 때에 돌면 예약이다", async () => {
    const s = await box(), id = P + "-talk";
    await cron(id, "agent_inject", { session: s.id, prompt: "오늘 할 일을 정리해 주세요", requester: P });
    await both(id, "schedule", () => history({ session: s.id }));
  });
  await test("새로 띄워 맡기는 예약도 같다", async () => {
    const id = P + "-task";
    await cron(id, "agent_headless", { prompt: "어제 자료를 정리해 주세요", harness: "claude", requester: P });
    // 앞 차례가 끝나지 않으면 다음 차례는 쉰다. 컴퓨터가 없는 시험이라 끝난 것으로 적는다.
    await both(id, "delegate", () => history({ source: "delegate" }), () => sql("UPDATE org_task SET status='done' WHERE requester=$1", [P]));
  });
} finally {
  ws?.terminate();
  await clean().catch(() => {});
  server.close(); server.closeAllConnections();
}
console.log(failed ? `${failed}건 실패` : "모두 통과");
process.exit(failed ? 1 : 0);
