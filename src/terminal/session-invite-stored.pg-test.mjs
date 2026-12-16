// #6444 실제 공유 요청 → 실행 노드의 종료 응답 → 저장한 명단, 프로젝트 참여 및 알림을 함께 확인한다.
// 테스트 DB에만 연결한다. 노드는 실행 상태를 응답하며, 회수된 실행을 수정하려 하면 신고 당시처럼 거절한다.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import express from "express";
import { WebSocket } from "ws";
import { itemsPool } from "../../dist/db/client.js";
import { createNode, deleteNode } from "../../dist/node/store.js";
import { setupNodeUpgrade } from "../../dist/node/registry.js";
import { registerTerminal } from "../../dist/terminal/routes.js";
import { listRestorableSessions } from "../../dist/terminal/sessions.js";
import { getSessionState, markSessionSuperseded, saveStoredSessionInvites, upsertSessionState } from "../../dist/sessions/session-state.js";
import { createProject } from "../../dist/v6/project-store.js";

if (!process.env.ITEMS_DATABASE_URL) throw new Error("테스트 DB가 필요합니다");
const owner = "pg-share-owner", guest = "pg-share-guest", node = "pg-share-mini";
const id = "box-pg-share-owner-6444abcd";
const app = express();
app.use(express.json());
const server = createServer(app);
const actors = new Set([owner, guest]);
registerTerminal(app, server, {
  async verifyAccessToken(actor) {
    assert.ok(actors.has(actor));
    return { token: actor, clientId: actor, expiresAt: Math.floor(Date.now() / 1000) + 60,
      scopes: [], extra: { userId: actor, scopes: [], projects: [] } };
  },
});
setupNodeUpgrade(server);

let socket, project;
const q = (sql, args) => itemsPool.query(sql, args);
try {
  for (const user of actors) await q("INSERT INTO org_member(id, display_name, updated_by) VALUES($1,$1,'pg-test')", [user]);
  project = (await createProject({ name: "PG 회수 세션 공유", invite_only: true, dedupe: false }, { actor: owner, source: "web" })).id;
  const mini = await createNode({ id: node, owner });
  await upsertSessionState({ id, owner, node_id: node, harness: "codex", label: "기존", invites: [], project_id: project,
    project_src: "v6", root_key: "shared", subpath: "project/" + project, created: 1, flags: {} });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = "127.0.0.1:" + server.address().port;
  socket = new WebSocket("ws://" + addr + "/node/ws", { headers: { authorization: "Bearer " + mini.token } });
  await once(socket, "open");
  let gone = true;
  const calls = [];
  socket.on("message", (raw) => {
    const m = JSON.parse(raw);
    if (m.t !== "req") return;
    calls.push(m.op);
    const ok = m.op === "gone" || (!gone && m.op === "edit");
    socket.send(JSON.stringify({ t: "res", id: m.id, ok, data: m.op === "gone" ? gone : {}, error: ok ? undefined : "본인 세션이 아닙니다" }));
  });
  const send = async (user, body, expected) => {
    const res = await fetch("http://" + addr + "/api/ui/terminal/sessions/" + id, {
      method: "POST", headers: { authorization: "Bearer " + user, "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    const result = await res.json();
    assert.equal(res.status, expected, JSON.stringify(result));
    return result;
  };
  const before = await getSessionState(id);
  const visible = async () => (await listRestorableSessions({ userId: guest }, new Set())).some((s) => s.id === id);
  assert.equal(await visible(), false);
  const saved = await send(owner, { node, invites: [guest] }, 200);
  assert.deepEqual(calls, ["gone"]);
  assert.equal(saved.notified, 1);
  assert.deepEqual((await getSessionState(id)).invites, [guest]);
  assert.equal((await getSessionState(id)).label, "기존");
  assert.equal(await visible(), true);
  assert.equal((await q("SELECT 1 FROM project_member WHERE project_id=$1 AND member_id=$2", [project, guest])).rowCount, 1);
  assert.equal((await q("SELECT 1 FROM org_app_notification WHERE member_id=$1 AND kind='invite'", [guest])).rowCount, 1);
  console.log("ok 회수된 노드 세션 최초 초대, 프로젝트 참여, 알림");
  assert.equal(await saveStoredSessionInvites(before, owner, []), false);
  assert.equal(await saveStoredSessionInvites(await getSessionState(id), guest, []), false);
  await send(guest, { node, invites: [], label: "변경" }, 403);
  await send(owner, { node, invites: ["unknown"] }, 400);
  assert.deepEqual((await getSessionState(id)).invites, [guest]);
  const again = await send(owner, { invites: [guest, guest], label: "새 이름" }, 200);
  assert.equal(again.notified, 0);
  assert.equal((await getSessionState(id)).label, "새 이름");
  await send(owner, { invites: [] }, 200);
  assert.deepEqual((await getSessionState(id)).invites, []);
  assert.equal(await visible(), false);
  console.log("ok 이전 명단, 초대받은 사람의 변경, 잘못된 구성원 거절 및 중복 알림 방지, 초대 취소");
  gone = false;
  await send(owner, { node, invites: [guest] }, 200);
  assert.deepEqual(calls.slice(-2), ["gone", "edit"]);
  const live = await getSessionState(id);
  assert.deepEqual(live.invites, [guest]);
  await markSessionSuperseded(id, "box-pg-share-owner-6444ffff");
  await send(owner, { node, invites: [] }, 409);
  assert.equal(await saveStoredSessionInvites(live, owner, []), false);
  console.log("ok 실행 중인 세션은 노드에 반영, 복원 전의 옛 세션 변경 거절");
} finally {
  socket?.terminate();
  server.close();
  await q("DELETE FROM org_app_notification WHERE member_id=$1", [guest]);
  await q("DELETE FROM org_session_state WHERE id=$1", [id]);
  if (project) await q("DELETE FROM project WHERE id=$1", [project]);
  await deleteNode(node, owner);
  await q("DELETE FROM org_member WHERE id = ANY($1)", [[owner, guest]]);
  await itemsPool.end();
}
