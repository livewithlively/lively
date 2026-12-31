// #6933. 입력함의 말을 사람의 컴퓨터로 전하다 실패했을 때, 보내지 않은 말은 줄에 남고 갔을 수 있는 말은 다시 보내지 않는지 본다.
// 실제 접속 경로로 붙은 가짜 컴퓨터와 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { WebSocket } from "ws";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const D = new URL("../../dist", import.meta.url).href;
const [{ itemsPool }, { nodeSupports, setupNodeUpgrade }, { NODE_OPS, NODE_WS_PATH, PROTO_VER }, { deliverQueued }, { CHAT_MODE_GONE }] = await Promise.all(
  ["/db/client.js", "/node/registry.js", "/node/protocol.js", "/agent-runtime/box-live.js", "/terminal/legacy-chat-session.js"].map((f) => import(D + f)));

const P = "qdeliver-" + process.pid, NODE = P + "-pc", place = { kind: "node", id: NODE };
const sql = async (text, args = []) => (await itemsPool.query(text, args)).rows;
const told = [], server = createServer();
let socket, answer = "받음", n = 0;

const clean = async () => {
  for (const t of ["org_session_outbox", "org_session_assets"]) await sql(`DELETE FROM ${t} WHERE session_id LIKE $1`, ["box-" + P + "%"]);
  await sql("DELETE FROM org_session_state WHERE owner=$1", [P]);
  await sql("DELETE FROM org_node WHERE owner_member=$1", [P]);
  await sql("DELETE FROM auth_token WHERE user_id=$1", [P]);
  await sql("DELETE FROM org_member WHERE id=$1", [P]);
};
before(async () => {
  await clean();
  await sql("INSERT INTO org_member(id,display_name) VALUES ($1,$1)", [P]);
  const token = "lvk_" + randomUUID().replaceAll("-", ""), hash = createHash("sha256").update(token).digest("hex");
  await sql("INSERT INTO auth_token(token_hash,user_id,label,scopes) VALUES ($1,$2,$3,'[]')", [hash, P, "node:" + NODE]);
  await sql("INSERT INTO org_node(id,name,owner_member,token_hash) VALUES ($1,$1,$2,$3)", [NODE, P, hash]);
  setupNodeUpgrade(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  socket = new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`, { headers: { authorization: "Bearer " + token } });
  socket.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.t !== "req") return;
    if (!m.args?.text) return socket.send(JSON.stringify({ t: "res", id: m.id, ok: true, data: m.op === "gone" ? false : {} }));
    told.push([m.args.id, m.args.text]);
    socket.send(JSON.stringify(answer === "받음" ? { t: "res", id: m.id, ok: true, data: {} } : { t: "res", id: m.id, ok: false, error: answer }));
  });
  await once(socket, "open");
  socket.send(JSON.stringify({ t: "hello", ver: PROTO_VER, caps: [...NODE_OPS], harnesses: ["claude"], platform: "darwin" }));
  for (const end = Date.now() + 8_000; !nodeSupports(NODE, "sendKeys"); await new Promise((ok) => setTimeout(ok, 20))) assert.ok(Date.now() < end, "가짜 컴퓨터가 붙지 않았다");
});
after(async () => { socket?.terminate(); server.close(); await clean(); await itemsPool.end(); });

/** 그 컴퓨터의 대화와 줄에 선 말. stamp는 그 컴퓨터가 알린 실행 방식이다. */
async function talk(texts, { applied = {}, stamp = "terminal" } = {}) {
  const id = `box-${P}-${++n}`;
  await sql("INSERT INTO org_session_state(id,owner,harness,node_id,root_key,subpath) VALUES ($1,$2,'claude',$3,'shared','')", [id, P, NODE]);
  await sql("INSERT INTO org_session_assets(session_id,member_id,run_id,revision,harness,selection,applied) VALUES ($1,$2,'run','1','claude','{}',$3)", [id, P, applied]);
  for (const [i, text] of texts.entries()) await sql("INSERT INTO org_session_outbox(session_id,seq,text) VALUES ($1,$2,$3)", [id, i + 1, text]);
  socket.send(JSON.stringify({ t: "state", sessions: [{ id, owner: P, invites: [], label: "일", harness: "claude", kind: "human", runtimeRaw: stamp }] }));
  await new Promise((ok) => setTimeout(ok, 50));
  return { id, deliver: () => deliverQueued(id, place), told: () => told.filter(([to]) => to === id).map(([, text]) => text),
    line: async () => (await sql("SELECT text,status FROM org_session_outbox WHERE session_id=$1 ORDER BY seq", [id])).map((r) => [r.text, r.status]) };
}
/** 트랜잭션에 쓸 연결을 바꿔 끼운다. 낱개 조회는 콜백으로 연결을 받으므로 그대로 둔다. */
async function withConnection(change, work) {
  const connect = itemsPool.connect;
  itemsPool.connect = function (cb) { return cb ? connect.call(this, cb) : change(() => connect.call(this)); };
  try { return await work(); } finally { itemsPool.connect = connect; }
}

test("보내기 전에 데이터베이스 연결을 얻지 못한 말은 줄에 남고, 다시 전할 때 한 번만 간다", async () => {
  const s = await talk(["첫 말", "둘째 말"]);
  await withConnection(() => Promise.reject(new Error("timeout exceeded when trying to connect")), s.deliver);
  assert.deepEqual([s.told(), await s.line()], [[], [["첫 말", "queued"], ["둘째 말", "queued"]]]);
  await s.deliver();
  assert.deepEqual([s.told(), await s.line()], [["첫 말", "둘째 말"], [["첫 말", "delivered"], ["둘째 말", "delivered"]]]);
});

test("담당이 바뀌어 다시 열어야 하는 대화의 말은 줄에 남고, 다시 연 뒤에 간다", async () => {
  const s = await talk(["담당에게 부탁"], { applied: { agentHandoff: { from: null } } });
  await s.deliver();
  assert.deepEqual([s.told(), await s.line()], [[], [["담당에게 부탁", "queued"]]]);
  await sql("UPDATE org_session_assets SET applied='{}' WHERE session_id=$1", [s.id]);
  await s.deliver();
  assert.deepEqual([s.told(), await s.line()], [["담당에게 부탁"], [["담당에게 부탁", "delivered"]]]);
});

test("보낸 뒤의 실패는 갔을 수 있으므로 다시 보내지 않는다", async () => {
  const closing = await talk(["확정하지 못한 말"]);
  await withConnection(async (take) => {
    const c = await take(), query = c.query;
    c.query = function (text, ...rest) {
      if (text !== "COMMIT") return query.call(this, text, ...rest);
      c.query = query;
      return Promise.reject(new Error("Connection terminated unexpectedly"));
    };
    return c;
  }, closing.deliver);
  assert.deepEqual([closing.told(), await closing.line()], [["확정하지 못한 말"], [["확정하지 못한 말", "sent"]]]);
  await closing.deliver();
  assert.deepEqual(closing.told(), ["확정하지 못한 말"]);

  answer = "입력창에 넣다가 실패";
  try {
    const failed = await talk(["실행하다 실패한 말"]);
    await failed.deliver();
    await failed.deliver();
    assert.deepEqual([failed.told(), await failed.line()], [["실행하다 실패한 말"], [["실행하다 실패한 말", "sent"]]]);
  } finally { answer = "받음"; }
});

test("없앤 대화 모드로 열린 대화의 말은 실패로 알리고, 되풀이해서 시도하지 않는다", async () => {
  const s = await talk(["옛 방식으로 연 대화에 보낸 말", "뒤의 말"], { stamp: "app-server" });
  await s.deliver();
  const line = await sql("SELECT status,last_error AS why FROM org_session_outbox WHERE session_id=$1 ORDER BY seq", [s.id]);
  assert.deepEqual([s.told(), line], [[], [{ status: "failed", why: CHAT_MODE_GONE }, { status: "failed", why: CHAT_MODE_GONE }]]);
});
