// #6830 저장해 둔 모델이 그사이 없어진 세션을 다시 연다 — 화면이 부르는 경로와 상시 세션의 점검을 그대로 불러, 실제로 뜨는 명령을 본다. **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=<테스트 DB> node src/terminal/saved-model-reopen.pg-test.mjs
//  회사는 모델을 말없이 없앤다. 그 이름이 저장된 세션을 «없는 값» 이라고 거절하면 그 세션은 다시 열리지 않는다(사람이 고칠 자리도 없다).
//   P1 이 서버의 세션을 다시 연다   → 그 모델 없이 뜬다        P2 다른 컴퓨터의 세션 → 저장해 둔 값이라고 알리고 넘긴다(그 컴퓨터가 제 목록으로 정한다)
//   P3 상시 세션을 다시 띄운다      → 그 모델 없이 뜬다        P4 계열이 살아 있으면 가장 새 버전으로 뜬다
//   P5 새로 고른 값이면 같은 이름도 400 이다(시험이 헛돌지 않는지도 본다)
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { WebSocket } from "ws";

if (!process.env.ITEMS_DATABASE_URL) throw new Error("테스트 DB가 필요합니다");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "saved-model-")), at = (...p) => path.join(root, ...p), argv = at("argv");
const program = (name, body) => { fs.writeFileSync(at("bin", name), `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return at("bin", name); };
for (const d of ["bin", "home", "shared"]) fs.mkdirSync(at(d));
Object.assign(process.env, {
  HOME: at("home"), TERMINAL_ROOT_SHARED: at("shared"), LIVELY_MULTIPROFILE: "0", LIVELY_MEMBER_ISOLATION: "off", PATH: `${at("bin")}:/usr/bin:/bin`,
  //  떠 있는 세션은 없다고 답하고, 새로 띄우라는 명령은 적어 둔다.
  TMUX_BIN: program("tmux", `for a in "$@"; do case "$a" in new-session) printf '%s\\0' "$@" > "${argv}"; exit 0;; has-session) echo "can't find session: x" >&2; exit 1;; esac; done`),
});
for (const k of ["CODEX_HOME", "LIVELY_NODE_TOKEN", "LIVELY_GUEST_MEMBER", "LIVELY_MEMBER_EXEC", "LIVELY_SESSION_ENSURE"]) delete process.env[k];
program("agy", `[ "$*" = models ] && { echo gemini-helium-high; echo gemini-4-hydrogen-high; }`);

const { itemsPool } = await import("../../dist/db/client.js");
const { createNode, deleteNode } = await import("../../dist/node/store.js");
const { nodeSupports, setupNodeUpgrade } = await import("../../dist/node/registry.js");
const { PROTO_VER } = await import("../../dist/node/protocol.js");
const { registerTerminal } = await import("../../dist/terminal/routes.js");
const { upsertSessionState } = await import("../../dist/sessions/session-state.js");
const { ensureManagedSession } = await import("../../dist/sessions/managed-sessions.js");
const ME = "pg-saved-model", node = "pg-saved-model-mini", GONE = { "--model": "gemini-3.8-flash-high" }, id = (n) => `box-${ME}-6830000${n}`;
const app = express(); app.use(express.json());
const server = createServer(app), q = (sql, args) => itemsPool.query(sql, args);
registerTerminal(app, server, { verifyAccessToken: async () => ({ token: ME, clientId: ME, expiresAt: Math.floor(Date.now() / 1000) + 600, scopes: [], extra: { userId: ME, scopes: [], projects: [] } }) });
setupNodeUpgrade(server);
let socket, pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.error(`FAIL ${name} — ${e?.stack ?? e}`); } };
const clean = async () => {
  const mine = [`box-${ME}-%`];
  for (const table of ["org_session_state", "org_node_session_map"]) await q(`DELETE FROM ${table} WHERE ${table === "org_session_state" ? "id" : "box_id"} LIKE $1`, mine);
  await deleteNode(node, ME).catch(() => undefined); await q("DELETE FROM org_member WHERE id=$1", [ME]);
};
try {
  await clean(); await q("INSERT INTO org_member(id, display_name, updated_by) VALUES($1,$1,'pg-test')", [ME]);
  const mini = await createNode({ id: node, owner: ME });
  const saved = (n, flags, node_id = null) => upsertSessionState({ id: id(n), owner: ME, node_id, harness: "antigravity", label: "시험", kind: "human", invites: [], root_key: "shared", subpath: "", created: 1, flags });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const host = `127.0.0.1:${server.address().port}`, post = async (url, body = {}) => {
    fs.rmSync(argv, { force: true });
    const r = await fetch(`http://${host}/api/ui/terminal/${url}`, { method: "POST", headers: { authorization: `Bearer ${ME}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    return { status: r.status, out: await r.json() };
  };
  /** 이 서버에 뜬 판이 받은 모델 — 뜨지 않았으면 null 이다. */
  const launched = () => { if (!fs.existsSync(argv)) return null; const a = fs.readFileSync(argv, "utf8").split("\0"), i = a.findIndex((x) => x === "--model"); assert.ok(a.includes("agy"), `다른 것을 띄웠다 — ${a.join(" ")}`); return i < 0 ? "" : a[i + 1]; };

  await t("P1 ★ 이 서버의 세션 — 저장해 둔 모델이 없어졌으면 모델 없이 다시 연다", async () => {
    await saved(1, GONE); const r = await post(`sessions/${id(1)}/restore`);
    assert.equal(r.status, 200, JSON.stringify(r.out)); assert.equal(launched(), ""); assert.deepEqual(r.out.session.flags, {});
  });
  await t("P4 ★ 계열이 살아 있으면 가장 새 버전으로 뜬다", async () => {
    await saved(2, { "--model": "gemini-3-hydrogen-high" }); const r = await post(`sessions/${id(2)}/restore`);
    assert.equal(r.status, 200, JSON.stringify(r.out)); assert.equal(launched(), "gemini-4-hydrogen-high");
  });
  await t("P3 ★ 상시 세션 — 저장해 둔 모델이 없어졌으면 모델 없이 띄운다", async () => {
    fs.rmSync(argv, { force: true });
    const r = await ensureManagedSession({ id: "pg-saved-model", label: "시험", account: ME, workspace_subpath: null, harness: "antigravity", flags: GONE, auto_approve: false, enabled: true, session_id: null });
    assert.equal(r.action, "created", JSON.stringify(r)); assert.equal(launched(), "");
  });
  await t("P5 ★ 새로 고른 값이면 없는 이름을 거절한다", async () => {
    const r = await post("sessions", { label: "시험", root: "shared", subpath: "", harness: "antigravity", flags: GONE });
    assert.equal(r.status, 400, JSON.stringify(r.out)); assert.match(r.out.error, /모델/); assert.equal(launched(), null);
  });

  socket = new WebSocket(`ws://${host}/node/ws`, { headers: { authorization: `Bearer ${mini.token}` } }); await once(socket, "open");
  const asked = [];
  socket.on("message", (raw) => {
    const m = JSON.parse(raw); if (m.t !== "req") return;
    const data = { list: [], gone: true }[m.op] ?? (m.op === "create" ? { id: m.args.input.preissued.id, label: "시험", harness: "antigravity", kind: "human", dir: "/tmp", owner: ME, invites: [], created: 1, attached: false, flags: {} } : {});
    if (m.op === "create") asked.push(m.args.input);
    socket.send(JSON.stringify({ t: "res", id: m.id, ok: true, data }));
  });
  socket.send(JSON.stringify({ t: "hello", ver: PROTO_VER, agentVer: "t", platform: "linux", caps: ["list", "gone", "create", "kill"], harnesses: ["antigravity"] })); socket.send(JSON.stringify({ t: "state", sessions: [] }));
  for (let i = 0; i < 200 && !nodeSupports(node, "create"); i++) await new Promise((r) => setTimeout(r, 20));
  await t("P2 ★ 다른 컴퓨터의 세션 — 저장해 둔 값이라고 알리고 그대로 넘긴다", async () => {
    await saved(3, GONE, node); const r = await post(`sessions/${id(3)}/restore`);
    assert.equal(r.status, 200, JSON.stringify(r.out)); assert.deepEqual(asked.map((i) => [i.harness, i.flags, i.savedFlags]), [["antigravity", GONE, true]]);
  });
} finally {
  socket?.terminate(); server.close(); await clean(); await itemsPool.end(); fs.rmSync(root, { recursive: true, force: true });
}
console.log(`${pass} pass, ${fail} fail`); process.exit(fail ? 1 : 0);
