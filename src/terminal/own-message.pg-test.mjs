// #6933. 서버나 앱이 열린 대화에 넣은 글은 사람이 시킨 말이 아니다. 계기를 붙여 따로 적고, 대기열에 넣은 것과 하네스가 받은 것을 구분하는지 본다.
// 훅이 부르는 실제 경로와 실제 대기열 표를 쓰고, 배달자는 멈춰 둔 채 시험이 직접 «쳤다» 고 적는다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");

const ROOT = mkdtempSync(join(tmpdir(), "own-message-"));
process.once("exit", () => rmSync(ROOT, { recursive: true, force: true }));
for (const d of ["shared", "box"]) mkdirSync(join(ROOT, d));
process.env.LIVELY_MEMBER_ISOLATION = "off";
process.env.TERMINAL_ROOT_SHARED = join(ROOT, "shared");
process.env.TERMINAL_ROOT_PERSONAL = join(ROOT, "box");
process.env.TMUX_BIN = join(ROOT, "tmux");
writeFileSync(process.env.TMUX_BIN, '#!/bin/sh\ncase "$*" in *show-options*@box_runtime*) echo terminal ;; esac\nexit 0\n', { mode: 0o700 });

const D = new URL("../../dist", import.meta.url).href;
const [{ itemsPool }, { registerTerminal }, { deliverPrompt }, { sweepExecution }, { visibleSessionRuns }, { STALE_REMINDER_TEXT }, { registerGatewayCapabilities }] = await Promise.all(
  ["/db/client.js", "/terminal/routes.js", "/terminal/deliver-prompt.js", "/agent-runtime/execution-watch.js", "/capabilities/session-runs.js", "/sessions/session-stop-rule.js", "/sessions/gateway-capabilities.js"].map((f) => import(D + f)));

// 옮기는 중인 대화의 글은 배달자가 건드리지 않는다.
registerGatewayCapabilities({ trackedSession: { at: async () => "moving", movedTo: async () => null, leaving: async () => [], lost: async () => {}, deliver: async () => {} } });

const P = "own-" + process.pid, sql = async (s, a = []) => (await itemsPool.query(s, a)).rows, wait = (ms) => new Promise((f) => setTimeout(f, ms));
const until = async (what, ok, ms = 12_000) => { for (const end = Date.now() + ms;; await wait(50)) { const v = await ok(); if (v) return v; if (Date.now() > end) throw Error("오지 않는 상태: " + what); } };
const clean = async () => {
  await sql("DELETE FROM session_run WHERE owner=$1", [P]);
  await sql("DELETE FROM org_session_outbox WHERE session_id LIKE $1", [`box-${P}-%`]);
  await sql("DELETE FROM org_session_assets WHERE session_id LIKE $1", [`box-${P}-%`]);
  for (const t of ["session_entry", "org_session_state"]) await sql(`DELETE FROM ${t} WHERE owner=$1`, [P]);
};
const app = express(); app.use(express.json());
const server = createServer(app);
registerTerminal(app, server, { verifyAccessToken: async (t) => ({ token: t, clientId: t, scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600, extra: { userId: t, scopes: [], projects: [] } }) });
server.listen(0, "127.0.0.1"); await once(server, "listening");
const post = async (id, path, body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/ui/terminal/sessions/${id}/${path}`, {
  method: "POST", headers: { authorization: "Bearer " + P, "content-type": "application/json" }, body: JSON.stringify(body) })).status;

let n = 0;
async function box(harness = "claude", o = {}) {
  const id = `box-${P}-${++n}`;
  await sql(`INSERT INTO org_session_state(id,owner,harness,label,root_key,subpath,created,read_only,incognito) VALUES ($1,$2,$3,'일','shared','',$4,$5,$6)`,
    [id, P, harness, Math.floor(Date.now() / 1000) - 3600, !!o.readOnly, !!o.incognito]);
  await sql("INSERT INTO session_entry(session_id,owner,source,purpose) VALUES ($1,$2,'web','conversation')", [id, P]);
  const box = {
    id,
    /** 서버가 이 대화에 글을 넣는다. source가 없으면 사람이 보낸 말이다. */
    put: (text, source) => deliverPrompt(id, text, { nodeId: "", ...(source ? { source } : {}) }),
    /** 훅이 말을 받았다고 알린다. 번호를 주는 하네스는 코덱스뿐이다. */
    said: (text, turn) => post(id, "last-prompt", { harness, prompt: text.replace(/\s+/g, " ").trim().slice(0, 600), ...(turn ? { input_ref: turn, request_ref: turn } : { input_ref: randomUUID() }) }),
    phase: (state, turn, body = {}) => post(id, "active", { harness, state, ...(turn ? { request_ref: turn, input_ref: turn } : {}), ...(state === "idle" ? { bg: 0, wake: 0, cron: 0 } : {}), ...body }),
    runs: () => sql(`SELECT 's'||id AS run,source,state,settings->>'delivery' AS delivery,settings->>'closed' AS why,supplements FROM session_run WHERE session_id=$1 ORDER BY id`, [id]),
    now: async () => (await box.runs()).map((r) => [r.source, r.state, r.delivery].filter(Boolean).join(":")).join(),
    prompt: async () => (await sql("SELECT last_prompt FROM org_session_state WHERE id=$1", [id]))[0].last_prompt,
    queue: () => sql("SELECT id::int AS id,text,status FROM org_session_outbox WHERE session_id=$1 ORDER BY seq", [id]),
    /** 대기열이 그 글을 하네스에 쳤다. */
    typed: (status = "sent") => sql("UPDATE org_session_outbox SET status=$2,updated_at=now() WHERE session_id=$1 AND status='queued'", [id, status]),
    age: async (minutes) => {
      await sql("UPDATE session_run SET updated_at=now()-make_interval(mins=>$2),started_at=LEAST(started_at,now()-make_interval(mins=>$2)) WHERE session_id=$1 AND ended_at IS NULL", [id, minutes]);
      await sql("UPDATE org_session_outbox SET updated_at=now()-make_interval(mins=>$2) WHERE session_id=$1", [id, minutes]);
    },
  };
  return box;
}
const DISTILL = "리브, 이제 **증류 작업**을 시작한다.\n\n1. 카테고리를 만든다.\n2. " + "정리 규칙을 세운다. ".repeat(80);

let failed = 0;
const test = async (name, f) => { try { await f(); console.log("ok " + name); } catch (e) { failed++; console.error("not ok " + name, e); } };
try {
  await clean();
  await Promise.all([
    test("시스템이 넣은 글은 계기와 함께 따로 남고, 사람이 시킨 말을 덮지 않는다", async () => {
      for (const [source, text] of [["system", STALE_REMINDER_TEXT], ["event", "(앱 「장부」 서버 빌드 실패 — 3판)\n단계: build"], ["collect", DISTILL]]) {
        const s = await box();
        assert.equal(await s.said("사람이 시킨 일"), 200); await s.phase("busy"); await s.phase("idle");
        await until("사람의 요청", async () => (await s.now()) === "web:done");
        await s.put(text, source);
        assert.equal(await s.now(), `web:done,${source}:running:accepted`, "대기열에 넣은 글은 접수다");
        await s.typed();
        assert.equal(await s.said(text), 200, "받은 글을 거절하지 않는다");
        await until("수신", async () => (await s.now()) === `web:done,${source}:running:received`);
        await s.phase("idle");
        await until("끝", async () => (await s.now()) === `web:done,${source}:done:received`);
        assert.equal(await s.prompt(), "사람이 시킨 일");
        assert.equal(await s.said("다음 일"), 200);
        await until("다음 요청", async () => (await s.now()) === `web:done,${source}:done:received,web:running`);
        assert.equal(await s.prompt(), "다음 일");
      }
    }),
    test("앱 화면에서 보낸 글은 앱의 요청으로 남기되 최근에 시킨 말에는 그대로 둔다", async () => {
      const s = await box(), text = "(앱 「장표 수정」에서 보냄)\n표를 고쳐 줘";
      await s.put(text, "app_call"); await s.typed();
      assert.equal(await s.said(text), 200);
      await until("수신", async () => (await s.now()) === "app_call:running:received");
      assert.equal(await s.prompt(), "(앱 「장표 수정」에서 보냄) 표를 고쳐 줘");
    }),
    test("사람이 보낸 말과 단추로 고른 답은 서버가 대신 넣어도 사람의 요청이다", async () => {
      const s = await box();
      const at = await s.put("2번으로 해 줘");
      assert.deepEqual(Object.keys(at).sort(), ["ok", "outbox_id", "queued", "seq"]);
      assert.equal(await s.now(), "");
      await s.typed(); await s.said("2번으로 해 줘");
      await until("요청", async () => (await s.now()) === "web:running");
      assert.equal(await s.prompt(), "2번으로 해 줘");
    }),
    test("대기열에서 기다리는 글은 오래 걸려도 닫지 않고, 치고 나서 받았다는 보고가 없으면 닫는다. 늦게 받으면 이어서 적는다", async () => {
      const s = await box(); await s.put(DISTILL, "collect");
      await s.age(60); await sweepExecution();
      assert.equal(await s.now(), "collect:running:accepted");
      await s.typed(); await sweepExecution();
      assert.equal(await s.now(), "collect:running:accepted", "방금 쳤다");
      await s.age(11); await sweepExecution();
      assert.deepEqual((await s.runs()).map((r) => [r.state, r.why]), [["interrupted", "no_receipt"]]);
      await s.said(DISTILL);
      await until("늦은 수신", async () => (await s.now()) === "collect:running:received");
      assert.equal((await s.runs())[0].why, null);
      await s.phase("idle"); await until("끝", async () => (await s.now()) === "collect:done:received");
    }),
    test("대기열에서 지웠거나 보내지 못한 글은 대화에 들어가지 않은 것으로 닫는다", async () => {
      const removed = await box(), lost = await box();
      for (const s of [removed, lost]) await s.put(STALE_REMINDER_TEXT, "system");
      await sql("DELETE FROM org_session_outbox WHERE session_id=$1", [removed.id]);
      await lost.typed("failed");
      await sweepExecution();
      assert.deepEqual((await removed.runs()).map((r) => [r.state, r.why]), [["cancelled", "unsent"]]);
      assert.deepEqual((await lost.runs()).map((r) => [r.state, r.why]), [["failed", "unsent"]]);
      await lost.said(STALE_REMINDER_TEXT); // 사람이 [다시 보내기]를 눌렀다
      await until("다시 보낸 글", async () => (await lost.now()) === "system:running:received");
    }),
    test("대기열에서 하루를 넘긴 글도 지우거나 보내지 못한 것이 되면 닫는다. 아직 기다리는 글은 그대로 둔다", async () => {
      const [waits, removed, lost, sent] = [await box(), await box(), await box(), await box()], of = async (s) => (await s.runs()).map((r) => [r.state, r.why]);
      for (const s of [waits, removed, lost, sent]) { await s.put(STALE_REMINDER_TEXT, "system"); await s.age(25 * 60); }
      await sweepExecution();
      for (const s of [waits, removed, lost, sent]) assert.deepEqual(await of(s), [["running", null]]);
      await sql("DELETE FROM org_session_outbox WHERE session_id=$1", [removed.id]); await lost.typed("failed"); await sent.typed(); await sweepExecution();
      assert.deepEqual([await of(waits), await of(removed), await of(lost), await of(sent)], [[["running", null]], [["cancelled", "unsent"]], [["failed", "unsent"]], [["running", null]]]);
      await sql("UPDATE org_session_outbox SET updated_at=now()-interval '11 minutes' WHERE session_id=$1", [sent.id]); await sweepExecution();
      assert.deepEqual([await of(waits), await of(sent)], [[["running", null]], [["interrupted", "no_receipt"]]]);
    }),
    test("대기열에 글이 있는 대화의 AI가 끝나거나 오류로 꺼져도 그 글의 요청은 남는다. 다시 띄워 받으면 이어서 적는다", async () => {
      for (const [path, body, want] of [["exited", { reason: "prompt_input_exit" }, "cancelled"], ["ended", { code: 1, quick: 0, t0: Math.floor(Date.now() / 1000) }, "failed"]]) {
        const s = await box(); await s.said("하던 일"); await until("하던 일", async () => (await s.now()) === "web:running"); await s.put(STALE_REMINDER_TEXT, "system");
        assert.equal(await post(s.id, path, body), 200);
        await until(path, async () => (await s.now()) === `web:${want},system:running:accepted`);
        await s.typed(); await s.said(STALE_REMINDER_TEXT);
        await until("다시 띄운 뒤의 수신", async () => (await s.now()) === `web:${want},system:running:received`);
      }
    }),
    test("같은 글을 두 번 넣으면 받은 순서대로 하나씩 받은 것이 되고, 같은 수신을 두 번 알려도 사람의 말이 되지 않는다", async () => {
      const s = await box("codex");
      await s.put(STALE_REMINDER_TEXT, "system"); await s.put(STALE_REMINDER_TEXT, "system"); await s.typed();
      assert.equal(await s.said(STALE_REMINDER_TEXT, "turn-1"), 200);
      await until("첫 수신", async () => (await s.now()) === "system:running:received,system:running:accepted");
      await s.phase("idle", "turn-1"); await until("첫 끝", async () => (await s.now()) === "system:done:received,system:running:accepted");
      assert.equal(await s.said(STALE_REMINDER_TEXT, "turn-2"), 200);
      await until("둘째 수신", async () => (await s.now()) === "system:done:received,system:running:received");
      assert.equal(await s.said(STALE_REMINDER_TEXT, "turn-2"), 200);
      await wait(200);
      assert.deepEqual((await s.runs()).map((r) => [r.source, r.supplements]), [["system", 0], ["system", 0]]);
      assert.equal(await s.prompt(), null);
    }),
    test("코덱스가 새 턴으로 받으면 그 번호로 끝나고, 그 턴에 사람이 더한 말은 최근에 시킨 말이 된다", async () => {
      const s = await box("codex"); await s.put(DISTILL, "collect"); await s.typed();
      await s.said(DISTILL, "turn-a"); await until("수신", async () => (await s.now()) === "collect:running:received");
      await s.phase("busy", "turn-a");
      assert.equal(await s.said("그건 빼고", "turn-a"), 200);
      await s.phase("idle", "turn-a");
      await until("끝", async () => (await s.now()) === "collect:done:received");
      assert.equal(await s.prompt(), "그건 빼고");
    }),
    test("클로드가 받은 글에 사람이 말을 더하면 그 실행의 추가 요청이다", async () => {
      const s = await box(); await s.put(DISTILL, "collect"); await s.typed();
      await s.said(DISTILL); await until("수신", async () => (await s.now()) === "collect:running:received");
      await s.said("그건 빼고"); await until("추가 요청", async () => (await s.runs())[0].supplements === 1);
      await s.phase("idle"); await until("끝", async () => (await s.now()) === "collect:done:received");
    }),
    test("코덱스가 사람의 턴 도중에 받으면 그 턴과 함께 승인을 기다리고 함께 끝난다", async () => {
      const s = await box("codex");
      await s.said("하던 일", "turn-1"); await until("요청", async () => (await s.now()) === "web:running");
      await s.put(STALE_REMINDER_TEXT, "system"); await s.typed();
      await s.said(STALE_REMINDER_TEXT, "turn-1");
      await until("수신", async () => (await s.now()) === "web:running,system:running:received");
      await s.phase("waiting", "turn-1"); await until("승인 대기", async () => (await s.now()) === "web:waiting,system:waiting:received");
      await s.phase("busy", "turn-1"); await s.phase("idle", "turn-1");
      await until("모두 끝", async () => (await s.now()) === "web:done,system:done:received");
      assert.deepEqual((await s.runs()).map((r) => r.supplements), [0, 0]);
    }),
    test("코덱스가 끝 보고 없이 남긴 앞 턴은 새 턴이 시스템의 글이어도 닫힌다", async () => {
      const s = await box("codex");
      await s.said("끊은 일", "turn-1"); await until("요청", async () => (await s.now()) === "web:running");
      await s.put(STALE_REMINDER_TEXT, "system"); await s.typed(); await s.said(STALE_REMINDER_TEXT, "turn-2");
      await until("수신", async () => (await s.now()) === "web:interrupted,system:running:received");
      assert.equal((await s.runs())[0].why, "next_request");
    }),
    test("번호를 주지 않는 하네스가 일하는 중에 받으면 답을 마칠 때 두 요청이 함께 끝난다", async () => {
      const s = await box();
      await s.said("하던 일"); await until("요청", async () => (await s.now()) === "web:running");
      await s.put(STALE_REMINDER_TEXT, "system"); await s.phase("busy");
      assert.equal(await s.now(), "web:running,system:running:accepted");
      await s.typed(); await s.said(STALE_REMINDER_TEXT);
      await until("수신", async () => (await s.now()) === "web:running,system:running:received");
      await s.phase("idle", undefined, { bg: 1 }); await until("남은 일", async () => (await s.now()) === "web:finishing,system:finishing:received");
      await s.phase("idle"); await until("모두 끝", async () => (await s.now()) === "web:done,system:done:received");
    }),
    test("보내지 못하면 실패로 남기고 오류를 그대로 돌려준다", async () => {
      const s = await box();
      const { dispatchOwn } = await import(D + "/agent-runtime/dispatched-turn.js");
      let sent = 0;
      await assert.rejects(dispatchOwn(s.id, "넣을 글", "event", async () => { sent++; throw new Error("컴퓨터가 꺼져 있습니다"); }), /컴퓨터가 꺼져/);
      assert.equal(sent, 1);
      assert.equal(await s.now(), "event:failed:accepted");
      const at = await dispatchOwn(s.id, "넣을 글", "event", async () => ({ ok: true }));
      assert.match(at.run, /^s[1-9]\d*$/); assert.equal(at.ok, true);
      assert.equal(await s.now(), "event:failed:accepted,event:running:delivered", "바로 친 글은 전달이다");
    }),
    test("기록하지 않는 대화에는 이력 없이 한 번만 넣고, 담당을 바꾸는 중이면 지금처럼 거절한다", async () => {
      for (const o of [{ readOnly: true }, { incognito: true }]) {
        const s = await box("claude", o); await s.put("넣을 글", "event");
        assert.equal(await s.now(), ""); assert.deepEqual((await s.queue()).map((q) => q.text), ["넣을 글"]);
      }
      const s = await box();
      await sql(`INSERT INTO org_session_assets(session_id,member_id,run_id,revision,harness,selection,applied) VALUES ($1,$2,'run-1','1','claude','{}','{"agentHandoff":{"from":null,"to":"someone"}}')`, [s.id, P]);
      await assert.rejects(s.put("넣을 글", "event"), (e) => e.status === 409);
      assert.equal(await s.now(), ""); assert.deepEqual(await s.queue(), []);
    }),
    test("이력 응답에는 계기와 어디까지 갔는지만 싣고 글의 지문과 대기열 번호는 싣지 않는다", async () => {
      const s = await box(); await s.put(STALE_REMINDER_TEXT, "system");
      const read = async () => (await visibleSessionRuns({ userId: P, scopes: [] }, { session: s.id })).runs[0];
      let r = await read();
      assert.deepEqual([r.source, r.state, r.delivery], ["system", "running", "accepted"]);
      assert.doesNotMatch(JSON.stringify(r), /told|outbox|라이블리 자동 확인/);
      await s.typed(); await s.said(STALE_REMINDER_TEXT);
      await until("수신", async () => (await s.now()) === "system:running:received");
      r = await read();
      assert.equal(r.delivery, "received"); assert.doesNotMatch(JSON.stringify(r), /told|outbox/);
    }),
  ]);
} finally {
  await clean().catch(() => {});
  server.close(); server.closeAllConnections();
}
console.log(failed ? `${failed}건 실패` : "모두 통과");
process.exit(failed ? 1 : 0);
