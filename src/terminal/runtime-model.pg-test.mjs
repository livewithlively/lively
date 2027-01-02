// #6830 떠 있는 세션의 모델 바꾸기 — 화면이 부르는 경로를 그대로 부르고, 그 컴퓨터가 실제로 받은 명령과 저장된 설정을 본다. **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=<테스트 DB> node src/terminal/runtime-model.pg-test.mjs
//  떠 있는 AI 는 버전 없는 이름을 모른다. 그 이름이 입력칸에 그대로 들어가면 모델이 바뀌지 않거나, 옛 Codex 에서는 AI 에게 말로 간다.
//   J1 버전 없는 이름 · 없어진 버전 → 그 컴퓨터가 알려 준 목록의 이름으로 친다. 그 이름을 저장한다
//   J2 그 컴퓨터의 목록을 모른다 → 버전 없는 이름은 거절하고 아무것도 치지 않는다. 버전이 있는 이름은 그대로 친다
//   J3 살아 있는 이름 · 스스로 푸는 별칭(Claude)은 그대로 친다. 처음 보는 이름은 거절한다
//   J3-1 강도는 **바뀐 뒤의** 모델이 받는지로 본다 · 옛 Codex 는 다시 열 설정으로 저장한다
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { WebSocket } from "ws";

if (!process.env.ITEMS_DATABASE_URL) throw new Error("테스트 DB가 필요합니다");
// 이 서버의 tmux 는 «그 세션은 여기 없다» 고 답한다 — 그래야 그 컴퓨터의 세션으로 다룬다.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-model-")), tmux = path.join(dir, "tmux");
fs.writeFileSync(tmux, `#!/bin/sh\necho "can't find session: x" >&2; exit 1\n`, { mode: 0o755 }); process.env.TMUX_BIN = tmux;
const { itemsPool } = await import("../../dist/db/client.js");
const { createNode, deleteNode } = await import("../../dist/node/store.js");
const { nodeModelMenus, nodeOfSession, setupNodeUpgrade } = await import("../../dist/node/registry.js");
const { PROTO_VER } = await import("../../dist/node/protocol.js");
const { registerTerminal } = await import("../../dist/terminal/routes.js");
const { getSessionState, upsertSessionState } = await import("../../dist/sessions/session-state.js");
const ME = "pg-runtime-model", node = "pg-runtime-model-mini", ids = { codex: "box-pg-runtime-model-6830aaaa", claude: "box-pg-runtime-model-6830bbbb" }, conv = "11111111-aaaa-4bbb-8ccc-dddddddddddd";
const app = express(); app.use(express.json());
const server = createServer(app), q = (sql, args) => itemsPool.query(sql, args);
registerTerminal(app, server, { verifyAccessToken: async () => ({ token: ME, clientId: ME, expiresAt: Math.floor(Date.now() / 1000) + 600, scopes: [], extra: { userId: ME, scopes: [], projects: [] } }) });
setupNodeUpgrade(server);
let socket, pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.error(`FAIL ${name} — ${e?.stack ?? e}`); } };
try {
  await q("INSERT INTO org_member(id, display_name, updated_by) VALUES($1,$1,'pg-test')", [ME]);
  const mini = await createNode({ id: node, owner: ME });
  for (const [harness, id] of Object.entries(ids)) await upsertSessionState({ id, owner: ME, node_id: node, harness, label: "시험", kind: "human", invites: [], root_key: "shared", subpath: "", created: 1, flags: {} });
  await q("UPDATE org_session_state SET claude_session_id=$2 WHERE id=$1", [ids.codex, conv]);
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const at = `127.0.0.1:${server.address().port}`;
  socket = new WebSocket(`ws://${at}/node/ws`, { headers: { authorization: `Bearer ${mini.token}` } }); await once(socket, "open");
  /** 그 컴퓨터가 받은 글(사람이 치던 글을 치우는 키는 뺀다). */
  let typed = [], version = "0.180.0";
  const codexEmpty = "\n› \n\n  gpt-6-sol medium · 100% left · /tmp\n";
  const sessions = Object.entries(ids).map(([harness, id]) => ({ id, owner: ME, label: "시험", harness, kind: "human", invites: [], dir: "/tmp", created: 1, attached: false }));
  socket.on("message", (raw) => {
    const m = JSON.parse(raw); if (m.t !== "req") return;
    const a = m.args ?? {}, ok = (data) => socket.send(JSON.stringify({ t: "res", id: m.id, ok: true, data }));
    if (m.op === "list") return ok(sessions);
    if (m.op === "gone") return ok(false);
    if (m.op === "outboxStep") return ok({ ok: true, pane: codexEmpty });
    if (m.op === "chatTranscript") return ok({ found: true, data: Buffer.from(JSON.stringify({ type: "session_meta", payload: { cli_version: version } })).toString("base64") });
    if (m.op === "sendKeys") { typed.push(String(a.text).replace(/^[\x00-\x1f]+/, "")); return ok({}); }
    socket.send(JSON.stringify({ t: "res", id: m.id, ok: false, error: `시험이 모르는 부탁: ${m.op}` }));
  });
  /** 그 컴퓨터가 지금 쓸 수 있다고 알린 모델. null 이면 알리지 않은 것(옛 프로그램). */
  const knows = async (models) => {
    const menu = models && { codex: { models, efforts: Object.fromEntries(models.map((x) => [x, ["low", "medium", "high", ...(/luna/.test(x) ? [] : ["ultra"])]])) } };
    socket.send(JSON.stringify({ t: "hello", ver: PROTO_VER, agentVer: "t", platform: "linux", caps: ["list", "gone", "sendKeys", "outboxStep", "chatTranscript"], harnesses: ["codex", "claude"], ...(menu ? { models: menu } : {}) }));
    for (let i = 0; i < 200; i++) { if (JSON.stringify(nodeModelMenus(node)?.codex?.models ?? null) === JSON.stringify(models)) return; await new Promise((r) => setTimeout(r, 20)); }
    throw new Error("알린 목록이 닿지 않았다");
  };
  const set = async (harness, body) => {
    typed = [];
    const res = await fetch(`http://${at}/api/ui/terminal/sessions/${ids[harness]}/runtime`, { method: "POST", headers: { authorization: `Bearer ${ME}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    const out = await res.json(); return { status: res.status, out, typed, saved: (await getSessionState(ids[harness])).flags };
  };
  socket.send(JSON.stringify({ t: "state", sessions }));
  for (let i = 0; i < 200 && nodeOfSession(ids.codex) !== node; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(nodeOfSession(ids.codex), node, "세션이 그 컴퓨터의 것으로 보이지 않는다 — 시험이 헛돈다");
  const reset = (flags) => q("UPDATE org_session_state SET flags=$2::jsonb WHERE id=$1", [ids.codex, JSON.stringify(flags)]);
  const NOW = ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna"];

  await knows(NOW);
  await t("J1 ★ 버전 없는 이름은 그 컴퓨터가 아는 가장 새 것으로 치고, 그 이름을 저장한다", async () => {
    const o = await set("codex", { model: "gpt-terra" });
    assert.equal(o.status, 200, JSON.stringify(o.out)); assert.deepEqual(o.typed, ["/model gpt-6.1-terra"]); assert.deepEqual(o.saved, { "--model": "gpt-6.1-terra" });
  });
  await t("J1 ★ 없어진 버전도 같은 계열의 새 것으로 친다", async () => {
    const o = await set("codex", { model: "gpt-5.6-sol", effort: "high" });
    assert.equal(o.status, 200, JSON.stringify(o.out)); assert.equal(o.typed.length, 1); assert.match(o.typed[0], /^\/model gpt-6\.2-sol .*high/); assert.deepEqual(o.saved, { "--model": "gpt-6.2-sol", "--effort": "high" });
  });
  await t("J3 ★ 살아 있는 버전은 그대로 친다. 처음 보는 이름은 거절한다", async () => {
    const o = await set("codex", { model: "gpt-6-sol" }); assert.deepEqual([o.status, o.typed], [200, ["/model gpt-6-sol"]], JSON.stringify(o.out));
    const no = await set("codex", { model: "gpt-4-nope" }); assert.deepEqual([no.status, no.typed], [400, []]); assert.equal(no.saved["--model"], "gpt-6-sol");
    const cl = await set("claude", { model: "opus" }); assert.deepEqual([cl.status, cl.typed], [200, ["/model opus"]], JSON.stringify(cl.out));
  });
  await t("J3-1 ★ 강도는 바뀐 뒤의 모델이 받는지로 본다", async () => {
    await reset({}); const no = await set("codex", { model: "gpt-luna", effort: "ultra" }); assert.deepEqual([no.status, no.typed, no.saved], [400, [], {}]);
    const yes = await set("codex", { model: "gpt-terra", effort: "ultra" }); assert.equal(yes.status, 200, JSON.stringify(yes.out)); assert.deepEqual(yes.saved, { "--model": "gpt-6.1-terra", "--effort": "ultra" });
  });
  await t("J3-1 ★ 한 줄 명령을 모르는 옛 Codex 는 정한 이름을 저장하고 다시 연다 — 모델이 받지 않는 강도는 뗀다", async () => {
    version = "0.157.1"; await reset({ "--model": "gpt-6.2-sol", "--effort": "ultra" });
    const o = await set("codex", { model: "gpt-luna" }); version = "0.180.0";
    assert.deepEqual([o.status, o.out.relaunch, o.typed], [200, true, []], JSON.stringify(o.out)); assert.deepEqual([o.out.flags, o.saved], [{ "--model": "gpt-6-luna" }, { "--model": "gpt-6-luna" }]);
  });
  await knows(null);
  await t("J2 ★ 그 컴퓨터의 목록을 모르면 버전 없는 이름을 치지 않는다. 버전이 있는 이름은 그대로 친다", async () => {
    await reset({ "--model": "gpt-6-sol" });
    const no = await set("codex", { model: "gpt-terra" }); assert.deepEqual([no.status, no.typed, no.saved], [409, [], { "--model": "gpt-6-sol" }], JSON.stringify(no.out));
    const yes = await set("codex", { model: "gpt-6.1-terra" }); assert.deepEqual([yes.status, yes.typed], [200, ["/model gpt-6.1-terra"]], JSON.stringify(yes.out));
  });
} finally {
  socket?.terminate(); server.close(); fs.rmSync(dir, { recursive: true, force: true });
  await q("DELETE FROM org_session_state WHERE id = ANY($1)", [Object.values(ids)]); await deleteNode(node, ME).catch(() => undefined); await q("DELETE FROM org_member WHERE id=$1", [ME]); await itemsPool.end();
}
console.log(`${pass} pass, ${fail} fail`); process.exit(fail ? 1 : 0);
